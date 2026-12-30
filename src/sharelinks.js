import crypto from 'node:crypto';
import { httpError } from './http.js';
import { parseSafeUrl, readText, safeRequest } from './safe-net.js';
import { REGIONS } from './config.js';
import { t } from './i18n.js';

// Sharing a list beyond this installation, with a secret link that can be sent through Signal, WhatsApp or any other messenger.
//
// The owner makes a link for one of their lists (/s/<secret>). Whoever has the link:
//   - without an installation of their own opens the page on the owner's server, sees the list and suggests titles. A suggestion waits
//     until the owner has approved it. Nobody logs in, so the page is protected by the secret in the link and by limits on what a visitor may do.
//   - with an installation of their own adds the link under "Lists, Add a list from a link". Their server then fetches the list from
//     the owner's server and keeps it as a list of their own. What is added or removed at the owner's side after that is only shown to them
//     as an update that they accept or ignore. What they add themselves to such a list goes back to the owner as a suggestion.
// Nothing changes in the other person's lists without their approval, on both sides. The link works for this one list only and can be
// switched off at any moment.
//
// This is the link without a code: whoever has it can use it, so it only works through the address of the app itself and never on the port for
// the internet. Inviting someone by name, with a one-time code, and keeping two servers the same is in src/invites.js.

const SHARE_FORMAT = 1; // the version of what a link serves, so that a newer app can recognise an older server and the other way round
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_PENDING = 50; // suggestions that may be waiting for approval per list
const MAX_REMOTE_ITEMS = 500; // titles that we take over from someone else's list
const REFRESH_TITLES = 20; // new titles per check of which we fetch the details (for the poster) straight away
const MAX_BODY = 2_000_000;

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

// A simple limiter: at most `limit` actions per key in `windowMs`. In memory; that is enough, a restart only gives a visitor a fresh start.
export function limiter() {
  const hits = new Map();
  return {
    take(key, limit, windowMs) {
      const now = Date.now();
      const list = (hits.get(key) || []).filter((x) => now - x < windowMs);
      if (list.length >= limit) {
        hits.set(key, list);
        return false;
      }
      list.push(now);
      hits.set(key, list);
      if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => now - x < windowMs)) hits.delete(k);
      return true;
    },
  };
}

// What a visitor may read about a title: only what TMDB tells everybody. Nothing about this house: not whether it is in the library, in IPTV
// or requested, and not who watched it.
export async function titleInfo({ tmdb, images, type, id }) {
  if ((type !== 'movie' && type !== 'tv') || !Number.isInteger(id) || id <= 0) throw httpError(400, t('This title is not valid.'));
  let d;
  try {
    d = await tmdb.details(type, id);
  } catch (e) {
    throw httpError(e.status === 404 ? 404 : 502, e.status === 404 ? t('This title does not exist.') : t('The title could not be looked up. Try again later.'));
  }
  const pic = (p, size) => (p ? `${images}/${size}${p}` : null);
  const region = REGIONS[0];
  const stream = d.providers?.[region] || {};
  return {
    type, tmdb_id: id, title: d.title, year: d.year, runtime: d.runtime, seasons: d.total_seasons, rating: d.rating, genres: d.genres, tagline: d.tagline,
    overview: d.overview, overview_lang: d.overview_lang, poster: pic(d.poster, 'w342'), backdrop: pic(d.backdrop, 'w780'),
    cast: (d.cast || []).slice(0, 8).map((c) => ({ name: c.name, character: c.character, photo: pic(c.photo, 'w185') })),
    trailer: d.trailer?.url || null, region, stream: [...new Set(['flatrate', 'free', 'ads'].flatMap((k) => (stream[k] || []).map((p) => p.name)))],
  };
}

export function createShareLinks({ db, cfg, tmdb, lists, log, brand, invites }) {
  const rate = limiter();
  const tooMany = () => Object.assign(httpError(429, t('Too many requests. Try again in a few minutes.')), { retryAfter: 120 });

  /* ------------------------------ the owner's side ------------------------------ */

  const linkOf = db.prepare('SELECT * FROM list_links WHERE list_id = ?');
  const byHash = db.prepare(
    `SELECT l.*, o.name AS owner_name FROM list_links k JOIN lists l ON l.id = k.list_id JOIN users o ON o.id = l.user_id WHERE k.token_hash = ?`,
  );
  const itemsOf = db.prepare(
    `SELECT i.type, i.tmdb_id, t.title, t.year, t.poster FROM list_items i LEFT JOIN titles t ON t.type = i.type AND t.tmdb_id = i.tmdb_id
     WHERE i.list_id = ? ORDER BY i.added_at DESC, i.tmdb_id LIMIT 2000`,
  );
  const hasItem = db.prepare('SELECT 1 FROM list_items WHERE list_id = ? AND type = ? AND tmdb_id = ?');
  const pendingOf = db.prepare(
    `SELECT s.id, s.type, s.tmdb_id, s.who, s.via, s.created_at, t.title, t.year, t.poster
     FROM list_suggestions s LEFT JOIN titles t ON t.type = s.type AND t.tmdb_id = s.tmdb_id WHERE s.list_id = ? ORDER BY s.created_at, s.id`,
  );
  const countPending = db.prepare('SELECT COUNT(*) AS n FROM list_suggestions WHERE list_id = ?');
  const subOf = db.prepare('SELECT * FROM list_subscriptions WHERE list_id = ?');

  const poster = (p) => (p ? `${cfg.tmdb.images}/w185${p}` : null);
  const newToken = () => crypto.randomBytes(32).toString('base64url'); // 43 characters, 256 bits

  // The link of a list, if there is one, and what is waiting for approval. Owner only.
  function status(userId, listId) {
    const l = lists.requireOwner(userId, listId);
    const k = linkOf.get(l.id);
    return {
      link: k ? { token: k.token, created_at: k.created_at } : null,
      base: cfg.publicUrl || null,
      suggestions: pendingOf.all(l.id).map((s) => ({
        id: Number(s.id), type: s.type, tmdb_id: Number(s.tmdb_id), title: s.title || null, year: s.year || null, poster: s.poster || null,
        who: s.who, via: s.via, created_at: s.created_at,
      })),
    };
  }

  // Makes the link (or, with renew, a new one: the old link stops working at once).
  function make(userId, listId, renew = false) {
    const l = lists.requireOwner(userId, listId);
    if (subOf.get(l.id)) throw httpError(409, t('This list comes from a link of someone else. You cannot make a link of it yourself.'));
    const cur = linkOf.get(l.id);
    if (cur && !renew) return status(userId, listId);
    const token = newToken();
    db.prepare('INSERT OR REPLACE INTO list_links(list_id, token, token_hash, created_at) VALUES(?, ?, ?, ?)').run(l.id, token, sha256(token), Date.now());
    return status(userId, listId);
  }

  function revoke(userId, listId) {
    const l = lists.requireOwner(userId, listId);
    db.prepare('DELETE FROM list_links WHERE list_id = ?').run(l.id);
    db.prepare('DELETE FROM list_suggestions WHERE list_id = ?').run(l.id); // nobody can still see what they were about to add to
    return status(userId, listId);
  }

  // Approve or reject a suggestion. Approving puts the title in the list as the owner's own.
  async function decide(userId, listId, suggestionId, accept) {
    const l = lists.requireOwner(userId, listId);
    const s = db.prepare('SELECT * FROM list_suggestions WHERE id = ? AND list_id = ?').get(Number(suggestionId), l.id);
    if (!s) throw httpError(404, t('This suggestion no longer exists.'));
    if (accept) {
      await lists.setItem(userId, l.id, s.type, Number(s.tmdb_id), true);
      if (s.who) db.prepare('UPDATE list_items SET added_name = ? WHERE list_id = ? AND type = ? AND tmdb_id = ?').run(s.who, l.id, s.type, s.tmdb_id); // whose idea it was
    }
    db.prepare('DELETE FROM list_suggestions WHERE id = ?').run(s.id);
    return status(userId, listId);
  }

  /* ------------------------- what a visitor with only the link sees ------------------------- */

  function listFor(token) {
    if (!TOKEN_RE.test(String(token || ''))) return null;
    return byHash.get(sha256(token)) || null;
  }

  // Looks the link up; too many wrong tries from one address are stopped.
  function open(token, ip) {
    if (!rate.take(`view:${ip}`, 240, 60e3)) throw tooMany();
    const l = listFor(token);
    if (!l) {
      if (!rate.take(`miss:${ip}`, 30, 10 * 60e3)) throw tooMany();
      throw httpError(404, t('This link no longer works. Ask the person who sent it for a new one.'));
    }
    return l;
  }

  function view(token, ip) {
    const l = open(token, ip);
    const items = itemsOf.all(l.id).map((i) => ({ type: i.type, tmdb_id: Number(i.tmdb_id), title: i.title || '', year: i.year || null, poster: poster(i.poster) }));
    return { format: SHARE_FORMAT, app: brand.name, name: l.name, description: l.description, by: l.owner_name, count: items.length, can_suggest: true, items };
  }

  async function search(token, q, ip) {
    const l = open(token, ip);
    if (!rate.take(`search:${ip}`, 40, 10 * 60e3)) throw tooMany();
    const text = clean(q, 100);
    if (!text) return { results: [] };
    const r = await tmdb.search(text, 1);
    return {
      results: r.results.slice(0, 12).map((x) => ({
        type: x.type, tmdb_id: x.tmdb_id, title: x.title, year: x.year, poster: poster(x.poster), in_list: !!hasItem.get(l.id, x.type, x.tmdb_id),
      })),
    };
  }

  async function about(token, q, ip) {
    open(token, ip);
    if (!rate.take(`info:${ip}`, 90, 10 * 60e3)) throw tooMany();
    return titleInfo({ tmdb, images: cfg.tmdb.images, type: q.get('type'), id: Number(q.get('tmdb_id')) });
  }

  // A visitor (or a recipient with an installation of their own) suggests a title.
  async function suggest(token, body, ip, via = 'web') {
    const l = open(token, ip);
    if (!rate.take(`suggest:${ip}`, 30, 60 * 60e3)) throw tooMany();
    const type = body?.type;
    const id = Number(body?.tmdb_id);
    if ((type !== 'movie' && type !== 'tv') || !Number.isInteger(id) || id <= 0) throw httpError(400, t('This title is not valid.'));
    if (hasItem.get(l.id, type, id)) return { status: 'already' };
    if (db.prepare('SELECT 1 FROM list_suggestions WHERE list_id = ? AND type = ? AND tmdb_id = ?').get(l.id, type, id)) return { status: 'waiting' };
    if (countPending.get(l.id).n >= MAX_PENDING) throw httpError(409, t('There are already many suggestions waiting. Try again once the owner has looked at them.'));
    try {
      await tmdb.ensureTitle(type, id); // proves that it exists and gives the owner a poster to look at
    } catch (e) {
      throw httpError(e.status === 404 ? 404 : 502, e.status === 404 ? t('This title does not exist.') : t('The title could not be looked up. Try again later.'));
    }
    db.prepare('INSERT OR IGNORE INTO list_suggestions(list_id, type, tmdb_id, who, via, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(l.id, type, id, clean(body?.who, 40), via === 'app' ? 'app' : 'web', Date.now());
    return { status: 'sent' };
  }

  /* -------------------------- the recipient's side: a list from a link -------------------------- */

  const policy = () => ({ allowPrivate: !!cfg.shareLinks?.allowPrivate });
  const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };

  // "https://host/s/<secret>" (or the address of its data) -> the address that serves the data.
  function parseLink(input) {
    let u;
    try {
      u = parseSafeUrl(String(input || '').trim(), policy());
    } catch (e) {
      // The general text speaks of providers; here two installations may sit in the same network, and that has to be switched on.
      if (e.status === 400 && /own network or to a reserved address/.test(e.message)) {
        throw httpError(400, t('This address points to your own network or to a reserved address. If both installations are in the same network, switch on SHARE_LINKS_ALLOW_PRIVATE in .env.'));
      }
      throw e;
    }
    const m = /^\/(?:s|api\/share)\/([A-Za-z0-9_-]{43})\/?$/.exec(u.pathname);
    if (!m || u.search || u.hash) throw httpError(400, t('This does not look like a link to a list. It ends with /s/ and a long code.'));
    return { page: `${u.origin}/s/${m[1]}`, data: `${u.origin}/api/share/${m[1]}`, post: `${u.origin}/api/share/${m[1]}` };
  }

  // Fetches the list at the other side. Errors are made into messages that tell the person what to do.
  async function fetchRemote(dataUrl) {
    let res;
    try {
      res = await safeRequest(dataUrl, { headers: { Accept: 'application/json', 'User-Agent': brand.name }, timeoutMs: 15000, ...policy() });
    } catch (e) {
      throw httpError(502, e.friendly ? e.message : t('The server of the list is unreachable'));
    }
    if (res.status === 404) {
      res.stream.destroy();
      throw Object.assign(httpError(404, t('This link no longer works. Ask the person who sent it for a new one.')), { gone: true });
    }
    if (res.status === 401) {
      res.stream.destroy();
      throw httpError(400, t('This link comes with a code. Enter the code you received as well.'));
    }
    if (res.status !== 200) {
      res.stream.destroy();
      throw httpError(502, t('The server of the list answered with an error ({status})', { status: res.status }));
    }
    let data;
    try {
      data = JSON.parse(await readText(res, MAX_BODY));
    } catch (e) {
      throw httpError(502, e.friendly ? e.message : t('The answer of the server is not a list'));
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data.items) || typeof data.name !== 'string') throw httpError(502, t('The answer of the server is not a list'));
    if (Number(data.format) > SHARE_FORMAT) throw httpError(502, t('This list comes from a newer version of the app. Update this app first.'));
    const seen = new Set();
    const items = [];
    for (const i of data.items) {
      const type = i?.type;
      const id = Number(i?.tmdb_id);
      if ((type !== 'movie' && type !== 'tv') || !Number.isInteger(id) || id <= 0 || seen.has(`${type}:${id}`)) continue;
      seen.add(`${type}:${id}`);
      items.push({ type, id });
      if (items.length >= MAX_REMOTE_ITEMS) break;
    }
    return {
      name: clean(data.name, 60) || t('List'), description: clean(data.description, 500), by: clean(data.by, 40), items, canSuggest: data.can_suggest !== false,
      truncated: data.items.length > MAX_REMOTE_ITEMS, // we only follow the first part: then we cannot tell what has disappeared
    };
  }

  // Fetches the details of titles (poster and so on) a few at a time.
  async function ensureMany(items, max = Infinity) {
    const ok = [];
    let next = 0;
    const take = items.slice(0, max);
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (next < take.length) {
        const it = take[next++];
        try {
          await tmdb.ensureTitle(it.type, it.id);
          ok.push(it);
        } catch { /* TMDB does not know it or does not answer: it comes along with a next check */ }
      }
    }));
    return ok;
  }

  const uniqueName = (userId, base) => {
    const taken = db.prepare('SELECT name FROM lists WHERE user_id = ?').all(Number(userId)).map((r) => r.name.toLowerCase());
    let name = base.slice(0, 60);
    for (let n = 2; taken.includes(name.toLowerCase()); n++) name = `${base.slice(0, 54)} (${n})`;
    return name;
  };

  // Adds a list from a link: it becomes a list of their own, filled with what is in it now.
  async function subscribe(userId, input, code) {
    const link = parseLink(input);
    const dup = db.prepare('SELECT s.list_id FROM list_subscriptions s JOIN lists l ON l.id = s.list_id WHERE l.user_id = ? AND s.url = ?').get(Number(userId), link.page);
    if (dup) throw httpError(409, t('You already have this list.'));
    // A link to a list on this very server is of no use: that is something to share with people, not to copy.
    const mine = listFor(link.page.slice(link.page.lastIndexOf('/') + 1));
    if (mine || invites.has(link.page.slice(link.page.lastIndexOf('/') + 1))) throw httpError(409, t('This link belongs to a list of this app itself. Open the list under Lists.'));
    if (clean(code, 40)) return invites.join(userId, link.page, code, uniqueName);
    const remote = await fetchRemote(link.data);
    const list = lists.create(userId, { name: uniqueName(userId, remote.name), description: remote.description });
    try {
      db.prepare('INSERT INTO list_subscriptions(list_id, url, remote_name, remote_by, can_suggest, checked_at, status, status_ok) VALUES(?, ?, ?, ?, ?, ?, ?, 1)')
        .run(list.id, link.page, remote.name, remote.by, remote.canSuggest ? 1 : 0, Date.now(), t('Up to date'));
      const got = await ensureMany(remote.items);
      const add = db.prepare('INSERT OR IGNORE INTO list_items(list_id, type, tmdb_id, added_at, added_by) VALUES(?, ?, ?, ?, NULL)');
      const snap = db.prepare('INSERT OR IGNORE INTO list_remote_items(list_id, type, tmdb_id) VALUES(?, ?, ?)');
      const now = Date.now();
      got.forEach((i, n) => { add.run(list.id, i.type, i.id, now - n); snap.run(list.id, i.type, i.id); });
    } catch (e) {
      db.prepare('DELETE FROM lists WHERE id = ?').run(list.id); // nothing half-finished stays behind
      throw e;
    }
    return lists.get(userId, list.id);
  }

  const diffLocal = db.prepare('SELECT type, tmdb_id FROM list_items WHERE list_id = ?');

  // Checks one list that follows a link: what is new or gone at the owner's side becomes an update to approve. Never throws: the outcome
  // is kept with the list ("checked_at", "status").
  async function refresh(listId) {
    const sub = subOf.get(Number(listId));
    if (!sub) return null;
    if (sub.key) return invites.syncNow(sub.list_id);
    const mark = (ok, text) => db.prepare('UPDATE list_subscriptions SET checked_at = ?, status = ?, status_ok = ? WHERE list_id = ?').run(Date.now(), text, ok ? 1 : 0, sub.list_id);
    let remote;
    try {
      remote = await fetchRemote(`${sub.url.replace('/s/', '/api/share/')}`);
    } catch (e) {
      mark(false, e.message);
      await flushOutbound(sub).catch(() => {});
      return { ok: false, message: e.message };
    }
    const have = new Set(diffLocal.all(sub.list_id).map((r) => `${r.type}:${r.tmdb_id}`));
    const known = new Set(db.prepare('SELECT type, tmdb_id FROM list_remote_items WHERE list_id = ?').all(sub.list_id).map((r) => `${r.type}:${r.tmdb_id}`));
    const now = new Set(remote.items.map((i) => `${i.type}:${i.id}`));
    const snapAdd = db.prepare('INSERT OR IGNORE INTO list_remote_items(list_id, type, tmdb_id) VALUES(?, ?, ?)');
    const snapDel = db.prepare('DELETE FROM list_remote_items WHERE list_id = ? AND type = ? AND tmdb_id = ?');
    const pendAdd = db.prepare('INSERT OR IGNORE INTO list_pending(list_id, type, tmdb_id, op, found_at) VALUES(?, ?, ?, ?, ?)');
    const toFetch = [];
    for (const i of remote.items) {
      const key = `${i.type}:${i.id}`;
      if (known.has(key)) continue;
      if (have.has(key)) snapAdd.run(sub.list_id, i.type, i.id); // they already have it themselves (maybe they suggested it)
      else {
        pendAdd.run(sub.list_id, i.type, i.id, 'add', Date.now());
        toFetch.push(i);
      }
    }
    for (const key of known) {
      if (now.has(key) || remote.truncated) continue;
      const [type, id] = [key.split(':')[0], Number(key.split(':')[1])];
      if (have.has(key)) pendAdd.run(sub.list_id, type, id, 'remove', Date.now());
      else snapDel.run(sub.list_id, type, id);
    }
    // Updates that no longer apply (it was added and removed again at the other side before they looked at it).
    for (const p of db.prepare('SELECT id, type, tmdb_id, op FROM list_pending WHERE list_id = ?').all(sub.list_id)) {
      const key = `${p.type}:${p.tmdb_id}`;
      if ((p.op === 'add' && (!now.has(key) || have.has(key))) || (p.op === 'remove' && (now.has(key) || !have.has(key)))) {
        db.prepare('DELETE FROM list_pending WHERE id = ?').run(p.id);
      }
    }
    await ensureMany(toFetch, REFRESH_TITLES); // posters for what we are going to show
    db.prepare('UPDATE list_subscriptions SET remote_name = ?, remote_by = ?, can_suggest = ? WHERE list_id = ?').run(remote.name, remote.by, remote.canSuggest ? 1 : 0, sub.list_id);
    const n = db.prepare('SELECT COUNT(*) AS n FROM list_pending WHERE list_id = ?').get(sub.list_id).n;
    mark(true, n ? t('There are updates waiting for you') : t('Up to date'));
    await flushOutbound(sub).catch(() => {});
    return { ok: true, pending: n };
  }

  async function refreshAll() {
    for (const s of db.prepare('SELECT list_id FROM list_subscriptions WHERE key IS NULL').all()) {
      try {
        await refresh(s.list_id);
      } catch (e) {
        log.add('warn', 'app', t('Lists from a link: checking failed: {message}', { message: e.message }));
      }
    }
  }

  // The updates of a list that follows a link.
  function updates(userId, listId) {
    const l = lists.requireOwner(userId, listId);
    return db.prepare(
      `SELECT p.id, p.type, p.tmdb_id, p.op, p.found_at, t.title, t.year, t.poster FROM list_pending p
       LEFT JOIN titles t ON t.type = p.type AND t.tmdb_id = p.tmdb_id WHERE p.list_id = ? ORDER BY p.op, p.found_at, p.id`,
    ).all(l.id).map((p) => ({ id: Number(p.id), type: p.type, tmdb_id: Number(p.tmdb_id), op: p.op, title: p.title || null, year: p.year || null, poster: p.poster || null }));
  }

  // action 'accept' or 'ignore', for the chosen updates (ids) or all of them (ids missing). Both leave the "known" state as it is at the other
  // side, so that an ignored update does not come back.
  async function resolve(userId, listId, action, ids) {
    const l = lists.requireOwner(userId, listId);
    if (action !== 'accept' && action !== 'ignore') throw httpError(400, t('Choose accept or ignore'));
    const all = db.prepare('SELECT * FROM list_pending WHERE list_id = ?').all(l.id);
    const wanted = Array.isArray(ids) ? new Set(ids.map(Number)) : null;
    const snapAdd = db.prepare('INSERT OR IGNORE INTO list_remote_items(list_id, type, tmdb_id) VALUES(?, ?, ?)');
    const snapDel = db.prepare('DELETE FROM list_remote_items WHERE list_id = ? AND type = ? AND tmdb_id = ?');
    for (const p of all) {
      if (wanted && !wanted.has(Number(p.id))) continue;
      if (action === 'accept') {
        if (p.op === 'add') {
          await tmdb.ensureTitle(p.type, Number(p.tmdb_id)).catch(() => null);
          db.prepare('INSERT OR IGNORE INTO list_items(list_id, type, tmdb_id, added_at, added_by) VALUES(?, ?, ?, ?, NULL)').run(l.id, p.type, p.tmdb_id, Date.now());
        } else {
          db.prepare('DELETE FROM list_items WHERE list_id = ? AND type = ? AND tmdb_id = ?').run(l.id, p.type, p.tmdb_id);
        }
      }
      if (p.op === 'add') snapAdd.run(l.id, p.type, p.tmdb_id);
      else snapDel.run(l.id, p.type, p.tmdb_id);
      db.prepare('DELETE FROM list_pending WHERE id = ?').run(p.id);
    }
    db.prepare('UPDATE lists SET updated_at = ? WHERE id = ?').run(Date.now(), l.id);
    return { updates: updates(userId, l.id) };
  }

  /* ------------- what someone adds to a list that follows a link goes back as a suggestion ------------- */

  const queue = db.prepare('INSERT OR IGNORE INTO list_outbound(list_id, type, tmdb_id, attempts) VALUES(?, ?, ?, 0)');

  // Call this after a title has been put in a list or taken out. Only for a list that follows a link and only a title that was added.
  function afterChange(listId, type, tmdbId, on) {
    const sub = subOf.get(Number(listId));
    if (!sub) return;
    if (sub.key) return invites.soon(listId);
    if (on === false) {
      db.prepare('DELETE FROM list_outbound WHERE list_id = ? AND type = ? AND tmdb_id = ?').run(Number(listId), type, tmdbId);
      return;
    }
    if (!sub.can_suggest || db.prepare('SELECT 1 FROM list_remote_items WHERE list_id = ? AND type = ? AND tmdb_id = ?').get(Number(listId), type, tmdbId)) return;
    queue.run(Number(listId), type, tmdbId);
    flushOutbound(sub).catch(() => {}); // in the background; if it fails it is tried again at the next check
  }

  const flushing = new Set();
  async function flushOutbound(sub) {
    if (flushing.has(sub.list_id)) return;
    flushing.add(sub.list_id);
    try {
      const owner = db.prepare('SELECT u.name FROM lists l JOIN users u ON u.id = l.user_id WHERE l.id = ?').get(sub.list_id);
      for (const o of db.prepare('SELECT * FROM list_outbound WHERE list_id = ? AND attempts < 5').all(sub.list_id)) {
        try {
          const res = await safeRequest(sub.url.replace('/s/', '/api/share/') + '/suggest', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': brand.name }, body: JSON.stringify({ type: o.type, tmdb_id: Number(o.tmdb_id), who: owner?.name || '', via: 'app' }), timeoutMs: 15000, ...policy(),
          });
          res.stream.destroy();
          if (res.status === 200 || res.status === 404 || res.status === 409 || res.status === 400) db.prepare('DELETE FROM list_outbound WHERE list_id = ? AND type = ? AND tmdb_id = ?').run(o.list_id, o.type, o.tmdb_id);
          else db.prepare('UPDATE list_outbound SET attempts = attempts + 1 WHERE list_id = ? AND type = ? AND tmdb_id = ?').run(o.list_id, o.type, o.tmdb_id);
        } catch {
          db.prepare('UPDATE list_outbound SET attempts = attempts + 1 WHERE list_id = ? AND type = ? AND tmdb_id = ?').run(o.list_id, o.type, o.tmdb_id);
        }
      }
    } finally {
      flushing.delete(sub.list_id);
    }
  }

  // What the list shows about it: the owner sees whether a link exists and how many suggestions are waiting, the recipient where it
  // comes from and what is waiting. Without the address of the link: that is a secret.
  function info(listId, mine) {
    if (mine) {
      const sub = subOf.get(Number(listId));
      if (sub) return { subscribed: shapeSub(sub), link: false, suggestions: 0 };
      return { subscribed: null, link: !!linkOf.get(Number(listId)), suggestions: countPending.get(Number(listId)).n };
    }
    return { subscribed: null, link: false, suggestions: 0 };
  }
  function shapeSub(sub) {
    return {
      host: hostOf(sub.url), synced: !!sub.key, name: sub.remote_name, by: sub.remote_by, can_suggest: !!sub.can_suggest,
      checked_at: sub.checked_at || null, ok: sub.status_ok == null ? null : !!sub.status_ok, status: sub.status || null,
      pending: db.prepare('SELECT COUNT(*) AS n FROM list_pending WHERE list_id = ?').get(sub.list_id).n,
    };
  }

  /* ------------------------------ what waits for this user ------------------------------ */

  // Everything that this user still has to approve, per list: suggestions for a list of their own, and updates of a list that follows a link.
  // `mark` goes up with every new one, so that an app knows whether it has already told about it. The sentences are made here, so that the
  // Android app can show them without knowing the language. `watch`: there is a list that something can come in for.
  function inbox(userId) {
    const uid = Number(userId);
    const rows = (table, order) => db.prepare(
      `SELECT l.id, l.name, COUNT(*) AS n, MAX(p.id) AS mark FROM ${table} p JOIN lists l ON l.id = p.list_id WHERE l.user_id = ? GROUP BY l.id ORDER BY ${order}`,
    ).all(uid);
    const items = [];
    for (const r of rows('list_suggestions', 'mark DESC')) {
      const n = Number(r.n);
      const last = pendingOf.all(r.id).at(-1);
      const title = last?.title || '?';
      const text = n > 1
        ? t('{n} suggestions are waiting for you', { n })
        : last?.who ? t('{who} suggests {title}', { who: last.who, title }) : t('Someone suggests {title}', { title });
      items.push({ key: `s${r.id}`, kind: 'suggestions', list_id: Number(r.id), name: r.name, count: n, mark: Number(r.mark), text });
    }
    for (const r of rows('list_pending', 'mark DESC')) {
      const n = Number(r.n);
      const text = n > 1 ? t('{n} updates are waiting for you', { n }) : t('1 update is waiting for you');
      items.push({ key: `u${r.id}`, kind: 'updates', list_id: Number(r.id), name: r.name, count: n, mark: Number(r.mark), text });
    }
    items.push(...invites.inbox(uid));
    const watch = !!db.prepare(
      `SELECT 1 FROM lists l WHERE l.user_id = ? AND (EXISTS (SELECT 1 FROM list_links k WHERE k.list_id = l.id) OR EXISTS (SELECT 1 FROM list_subscriptions s WHERE s.list_id = l.id) OR EXISTS (SELECT 1 FROM list_invites v WHERE v.list_id = l.id)) LIMIT 1`,
    ).get(uid);
    return { items, count: items.reduce((a, i) => a + i.count, 0), watch, channel: t('Lists: something to approve') };
  }

  return { titleInfo: about, inbox, status, make, revoke, decide, view, search, suggest, subscribe, refresh, refreshAll, updates, resolve, afterChange, info };
}
