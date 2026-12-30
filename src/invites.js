import crypto from 'node:crypto';
import { httpError, pool } from './http.js';
import { clean, limiter, sha256, titleInfo, TOKEN_RE } from './sharelinks.js';
import { readText, safeRequest } from './safe-net.js';
import { tx } from './db.js';
import { t, tn } from './i18n.js';

// Inviting someone to a list by name, and keeping a list the same on two servers.
//
// The owner invites a person: that gives a link of their own (/s/<secret>) and a one-time code that travels another way. The link alone shows
// nothing at all, not even the name of the list. With the code the browser (a cookie) or the person's own server (a key) becomes known; the
// code is then used up. A code works for seven days and is gone after five wrong tries. The owner sees who has access and takes it away
// per person. Of the code and the keys only a hash is kept.
//
// Someone with a server of their own gets a list that stays the same on both sides. The owner's server is the hub: the other server calls it
// (never the other way round), sends what changed and what its user watched, and gets the whole state back. For every title the latest change
// counts, also when a server was off for a while (table list_sync). Only this one list and what was watched of the titles in it cross over.
//
// What someone else watched is only shown ("Watched by Anna"); it never changes your own watch status. "Watched together" asks the others
// whether they saw it too, and only their own yes changes theirs.

const SYNC_FORMAT = 2;
const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_DAYS = 7;
const CODE_TRIES = 5;
const DEVICE_IDLE = 365 * 86400e3;
const MAX_INVITES = 30; // per list
const MAX_ITEMS = 2000; // per list (the same as src/lists.js)
const MAX_PENDING = 50;
const MAX_QUESTIONS = 40; // open "watched together" questions per list and person
const TOMBSTONE = 180 * 86400e3; // this long we remember that a title was taken out
const DAY = 86400e3;

const isType = (v) => v === 'movie' || v === 'tv';
const isId = (v) => Number.isInteger(v) && v > 0 && v < 1e10;
const num = (v) => (Number.isInteger(v) && v >= 0 && v < 100000 ? v : null);
const normCode = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40);

export function createInvites({ db, cfg, tmdb, lists, queries, watch, log, brand, publicBase = () => '' }) {
  const rate = limiter();
  const tooMany = () => Object.assign(httpError(429, t('Too many requests. Try again in a few minutes.')), { retryAfter: 120 });

  /* ---------------------------------- the owner invites ---------------------------------- */

  const inviteRows = db.prepare('SELECT * FROM list_invites WHERE list_id = ? ORDER BY name COLLATE NOCASE, id');
  const byHash = db.prepare(
    `SELECT v.*, l.name AS list_name, l.description, l.user_id AS owner_id, o.name AS owner_name
     FROM list_invites v JOIN lists l ON l.id = v.list_id JOIN users o ON o.id = l.user_id WHERE v.token_hash = ? AND o.disabled = 0`,
  );
  const devicesOf = db.prepare('SELECT kind, COUNT(*) AS n, MAX(last_seen) AS last FROM list_devices WHERE invite_id = ? GROUP BY kind');
  const countInvites = db.prepare('SELECT COUNT(*) AS n FROM list_invites WHERE list_id = ?');
  const subOf = db.prepare('SELECT * FROM list_subscriptions WHERE list_id = ?');

  function shapeInvite(v) {
    const dev = devicesOf.all(v.id);
    const open = !!v.code_hash && v.code_expires > Date.now();
    return {
      id: Number(v.id), name: v.name, direct: !!v.direct, token: v.token, created_at: v.created_at, opened_at: v.opened_at || null,
      last_seen: Math.max(0, ...dev.map((d) => d.last)) || null, browsers: dev.find((d) => d.kind === 'browser')?.n || 0, server: dev.some((d) => d.kind === 'server'),
      code_until: open ? v.code_expires : null,
    };
  }

  function status(userId, listId) {
    const l = lists.requireOwner(userId, listId);
    return { base: publicBase() || cfg.publicUrl || null, on_internet: !!publicBase(), show_seen: showSeen(l.id, userId), invites: inviteRows.all(l.id).map(shapeInvite) };
  }

  const inviteOf = (listId, id) => {
    const v = db.prepare('SELECT * FROM list_invites WHERE id = ? AND list_id = ?').get(Number(id), listId);
    if (!v) throw httpError(404, t('This invitation does not exist any more.'));
    return v;
  };

  function newCode(inviteId) {
    const raw = Array.from({ length: 8 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
    const until = Date.now() + CODE_DAYS * DAY;
    db.prepare('UPDATE list_invites SET code_hash = ?, code_expires = ?, code_tries = 0 WHERE id = ?').run(sha256(`${inviteId}:${raw}`), until, inviteId);
    return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, until };
  }

  function personName(listId, v, exceptId = 0) {
    const name = clean(v, 40);
    if (!name) throw httpError(400, t('Give the name of the person you invite.'));
    const taken = [
      ...inviteRows.all(listId).filter((x) => Number(x.id) !== Number(exceptId)).map((x) => x.name),
      ...localPeople(listId).map((p) => p.name),
    ];
    if (taken.some((x) => x.toLowerCase() === name.toLowerCase())) throw httpError(409, t('There is already someone called "{name}" in this list. Choose another name.', { name }));
    return name;
  }

  // The code is only in this one answer; after that nobody can read it any more, only replace it.
  function invite(userId, listId, body) {
    const l = lists.requireOwner(userId, listId);
    if (subOf.get(l.id)) throw httpError(409, t('This list comes from someone else. Only that person can invite people.'));
    const name = personName(l.id, body?.name);
    if (countInvites.get(l.id).n >= MAX_INVITES) throw httpError(409, t('You can invite at most {n} people to a list.', { n: MAX_INVITES }));
    const token = crypto.randomBytes(32).toString('base64url');
    const id = Number(db.prepare('INSERT INTO list_invites(list_id, token, token_hash, name, direct, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(l.id, token, sha256(token), name, body?.direct === false ? 0 : 1, Date.now()).lastInsertRowid);
    return { ...status(userId, l.id), made: { id, ...newCode(id) } };
  }

  function renewCode(userId, listId, id) {
    const l = lists.requireOwner(userId, listId);
    const v = inviteOf(l.id, id);
    return { made: { id: Number(v.id), ...newCode(v.id) }, ...status(userId, l.id) };
  }

  function change(userId, listId, id, body) {
    const l = lists.requireOwner(userId, listId);
    const v = inviteOf(l.id, id);
    if (body?.direct !== undefined) db.prepare('UPDATE list_invites SET direct = ? WHERE id = ?').run(body.direct ? 1 : 0, v.id);
    return status(userId, l.id);
  }

  // Access ends at once, for every browser and server of this person. What they added stays in the list, with their name.
  function withdraw(userId, listId, id) {
    const l = lists.requireOwner(userId, listId);
    const v = inviteOf(l.id, id);
    db.prepare('DELETE FROM list_seen WHERE list_id = ? AND src = ?').run(l.id, `i${v.id}`);
    db.prepare('DELETE FROM list_together_to WHERE who = ?').run(`i${v.id}`);
    db.prepare('DELETE FROM list_invites WHERE id = ?').run(v.id);
    return status(userId, l.id);
  }

  /* ---------------------------------- the visitor ---------------------------------- */

  const find = (token) => (TOKEN_RE.test(String(token || '')) ? byHash.get(sha256(String(token))) || null : null);
  const cookieName = (token) => `s_${sha256(`cookie:${token}`).slice(0, 12)}`;
  const deviceBy = db.prepare('SELECT * FROM list_devices WHERE key_hash = ? AND invite_id = ?');

  function cookieOf(req, name) {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return '';
  }

  function deviceOf(v, req, token) {
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(String(req.headers.authorization || ''))?.[1];
    const key = bearer || cookieOf(req, cookieName(token));
    if (!TOKEN_RE.test(key)) return null;
    const d = deviceBy.get(sha256(key), v.id);
    if (!d || d.kind !== (bearer ? 'server' : 'browser') || Date.now() - d.last_seen > DEVICE_IDLE) return null;
    if (Date.now() - d.last_seen > 60e3) db.prepare('UPDATE list_devices SET last_seen = ? WHERE id = ?').run(Date.now(), d.id);
    return d;
  }

  // Exchanges the code for a key. Every refusal reads the same, whether the code is wrong, used or too old.
  function redeem(v, body, ip) {
    if (!rate.take(`code:${ip}`, 20, 15 * 60e3)) throw tooMany();
    const no = () => httpError(403, t('This code is not right or no longer valid. Ask for a new one.'));
    const code = normCode(body?.code);
    const cur = db.prepare('SELECT code_hash, code_expires, code_tries FROM list_invites WHERE id = ?').get(v.id);
    if (!code || !cur?.code_hash || cur.code_expires < Date.now()) throw no();
    const good = crypto.timingSafeEqual(Buffer.from(cur.code_hash, 'hex'), Buffer.from(sha256(`${v.id}:${code}`), 'hex'));
    if (!good) {
      const tries = cur.code_tries + 1;
      db.prepare('UPDATE list_invites SET code_tries = ?, code_hash = CASE WHEN ? >= ? THEN NULL ELSE code_hash END WHERE id = ?').run(tries, tries, CODE_TRIES, v.id);
      if (tries >= CODE_TRIES) log.add('warn', 'app', t('Shared list: a code was switched off after {n} wrong tries', { n: CODE_TRIES }));
      throw no();
    }
    const kind = body?.kind === 'server' ? 'server' : 'browser';
    const key = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    tx(db, () => {
      db.prepare('UPDATE list_invites SET code_hash = NULL, code_expires = NULL, code_tries = 0, opened_at = ?, opened_seen = 0 WHERE id = ?').run(now, v.id);
      if (kind === 'server') db.prepare("DELETE FROM list_devices WHERE invite_id = ? AND kind = 'server'").run(v.id); // one server per person
      db.prepare('INSERT INTO list_devices(invite_id, key_hash, kind, created_at, last_seen) VALUES(?, ?, ?, ?, ?)').run(v.id, sha256(key), kind, now, now);
    });
    return { kind, key };
  }

  const itemsFull = db.prepare(
    `SELECT i.type, i.tmdb_id, i.added_at, i.added_invite, t.title, t.year, t.poster,
            CASE WHEN i.added_name IS NOT NULL THEN i.added_name WHEN i.added_by IS NULL THEN ow.name ELSE u.name END AS by_name
     FROM list_items i JOIN lists l ON l.id = i.list_id JOIN users ow ON ow.id = l.user_id LEFT JOIN users u ON u.id = i.added_by
     LEFT JOIN titles t ON t.type = i.type AND t.tmdb_id = i.tmdb_id WHERE i.list_id = ? ORDER BY i.added_at DESC, i.tmdb_id LIMIT 2000`,
  );
  const hasItem = db.prepare('SELECT added_invite FROM list_items WHERE list_id = ? AND type = ? AND tmdb_id = ?');
  const poster = (p) => (p ? `${cfg.tmdb.images}/w185${p}` : null);

  function view(v) {
    const me = `i${v.id}`;
    const seen = seenBy(v.list_id, me);
    const mine = new Set(seenRows.all(v.list_id).filter((r) => r.src === me && r.status === 'seen').map((r) => `${r.type}:${r.tmdb_id}`));
    const items = itemsFull.all(v.list_id).map((i) => {
      const key = `${i.type}:${i.tmdb_id}`;
      return {
        type: i.type, tmdb_id: Number(i.tmdb_id), title: i.title || '', year: i.year || null, poster: poster(i.poster), by: i.by_name || '',
        mine: Number(i.added_invite) === Number(v.id), seen: mine.has(key), seen_by: seen.get(key) || [],
      };
    });
    return {
      format: SYNC_FORMAT, app: brand.name, name: v.list_name, description: v.description, by: v.owner_name, me: v.name, invited: true, direct: !!v.direct,
      count: items.length, can_suggest: true, items, questions: openQuestions(v.list_id, me),
    };
  }

  async function search(v, q, ip) {
    if (!rate.take(`search:${ip}:${v.id}`, 60, 10 * 60e3)) throw tooMany();
    const text = clean(q, 100);
    if (!text) return { results: [] };
    const r = await tmdb.search(text, 1);
    return { results: r.results.slice(0, 12).map((x) => ({ type: x.type, tmdb_id: x.tmdb_id, title: x.title, year: x.year, poster: poster(x.poster), in_list: !!hasItem.get(v.list_id, x.type, x.tmdb_id) })) };
  }

  const titleOf = (body) => {
    const id = Number(body?.tmdb_id);
    if (!isType(body?.type) || !isId(id)) throw httpError(400, t('This title is not valid.'));
    return { type: body.type, id };
  };

  // A visitor adds a title (or suggests it, if the owner wants to approve), or takes out what they added themselves.
  async function setItem(v, body) {
    if (!rate.take(`item:${v.id}`, 120, 60 * 60e3)) throw tooMany();
    const { type, id } = titleOf(body);
    const cur = hasItem.get(v.list_id, type, id);
    if (body.on === false) {
      if (cur && Number(cur.added_invite) !== Number(v.id)) throw httpError(403, t('You can only take out what you added yourself.'));
      db.prepare('DELETE FROM list_items WHERE list_id = ? AND type = ? AND tmdb_id = ?').run(v.list_id, type, id);
      return { status: 'removed' };
    }
    if (cur) return { status: 'already' };
    try {
      await tmdb.ensureTitle(type, id);
    } catch (e) {
      throw httpError(e.status === 404 ? 404 : 502, e.status === 404 ? t('This title does not exist.') : t('The title could not be looked up. Try again later.'));
    }
    return { status: put(v, type, id, Date.now()) };
  }

  // Puts a title of an invited person in the list, or with the suggestions.
  function put(v, type, id, at) {
    if (!v.direct) {
      if (db.prepare('SELECT COUNT(*) AS n FROM list_suggestions WHERE list_id = ?').get(v.list_id).n >= MAX_PENDING) throw httpError(409, t('There are already many suggestions waiting. Try again once the owner has looked at them.'));
      const r = db.prepare('INSERT OR IGNORE INTO list_suggestions(list_id, type, tmdb_id, who, via, created_at) VALUES(?, ?, ?, ?, ?, ?)').run(v.list_id, type, id, v.name, 'web', Date.now());
      return r.changes ? 'sent' : 'waiting';
    }
    if (db.prepare('SELECT COUNT(*) AS n FROM list_items WHERE list_id = ?').get(v.list_id).n >= MAX_ITEMS) throw httpError(409, t('A list can hold at most {MAX_ITEMS} titles', { MAX_ITEMS }));
    db.prepare('INSERT OR IGNORE INTO list_items(list_id, type, tmdb_id, added_at, added_by, added_name, added_invite) VALUES(?, ?, ?, ?, NULL, ?, ?)').run(v.list_id, type, id, at, v.name, v.id);
    db.prepare('UPDATE lists SET updated_at = ? WHERE id = ?').run(Date.now(), v.list_id);
    return 'added';
  }

  // A visitor without a server of their own marks a title as watched, under the name of the invitation.
  function setSeen(v, body) {
    if (!rate.take(`item:${v.id}`, 120, 60 * 60e3)) throw tooMany();
    const { type, id } = titleOf(body);
    if (!hasItem.get(v.list_id, type, id)) throw httpError(404, t('This title is not in the list (any more).'));
    if (body.watched === false) db.prepare('DELETE FROM list_seen WHERE list_id = ? AND src = ? AND type = ? AND tmdb_id = ?').run(v.list_id, `i${v.id}`, type, id);
    else putSeen.run(v.list_id, `i${v.id}`, v.name, type, id, 'seen', null, null);
    return { ok: true };
  }

  function answer(v, body) {
    const q = question(v.list_id, body?.id, `i${v.id}`);
    if (body?.yes === true) {
      if (q.type === 'movie' || q.season == null) putSeen.run(v.list_id, `i${v.id}`, v.name, q.type, q.tmdb_id, 'seen', null, null);
      else putSeen.run(v.list_id, `i${v.id}`, v.name, 'tv', q.tmdb_id, 'partial', q.season, q.episode);
    }
    closeQuestion(q.id, `i${v.id}`);
    return { ok: true };
  }

  /* ---------------------------------- who watched what ---------------------------------- */

  const seenRows = db.prepare('SELECT * FROM list_seen WHERE list_id = ?');
  const putSeen = db.prepare('INSERT OR REPLACE INTO list_seen(list_id, src, who, type, tmdb_id, status, season, episode) VALUES(?, ?, ?, ?, ?, ?, ?, ?)');
  const furthest = db.prepare("SELECT season, episode FROM watched WHERE user_id = ? AND type = 'tv' AND tmdb_id = ? AND season > 0 ORDER BY season DESC, episode DESC LIMIT 1");
  const watchedIn = db.prepare(
    `SELECT DISTINCT i.type, i.tmdb_id FROM list_items i JOIN watched w ON w.type = i.type AND w.tmdb_id = i.tmdb_id AND w.user_id = ?2 WHERE i.list_id = ?1`,
  );
  const localPeople = (listId) => db.prepare(
    `SELECT u.id, u.name FROM lists l JOIN users u ON u.id = l.user_id WHERE l.id = ?1 AND u.disabled = 0
     UNION SELECT u.id, u.name FROM list_shares s JOIN users u ON u.id = s.user_id WHERE s.list_id = ?1 AND u.disabled = 0`,
  ).all(listId);

  // The owner of a list with people from outside shows what they watched, unless they switch it off. Housemates with whom a list was shared
  // never agreed to that: for them (and for a list that is only shared within the house) it is off until they switch it on themselves.
  function showSeen(listId, userId) {
    const p = db.prepare('SELECT show_seen FROM list_prefs WHERE list_id = ? AND user_id = ?').get(listId, Number(userId));
    if (p) return !!p.show_seen;
    const l = db.prepare('SELECT user_id FROM lists WHERE id = ?').get(listId);
    return Number(l?.user_id) === Number(userId) && (countInvites.get(listId).n > 0 || !!subOf.get(listId)?.key);
  }
  function setPrefs(userId, listId, body) {
    lists.get(userId, listId); // 404 without access
    db.prepare('INSERT OR REPLACE INTO list_prefs(list_id, user_id, show_seen) VALUES(?, ?, ?)').run(Number(listId), Number(userId), body?.show_seen ? 1 : 0);
    soon(listId);
    return { show_seen: showSeen(Number(listId), userId) };
  }

  // What one user of this server watched of the titles in a list.
  function seenOf(listId, userId) {
    return watchedIn.all(listId, Number(userId)).map((r) => {
      const st = queries.getState(userId, r.type, Number(r.tmdb_id));
      const far = r.type === 'tv' ? furthest.get(Number(userId), r.tmdb_id) : null;
      return { type: r.type, tmdb_id: Number(r.tmdb_id), status: st.status === 'seen' ? 'seen' : 'partial', season: far?.season ?? null, episode: far?.episode ?? null };
    }).filter((r) => r.type === 'movie' || r.season != null);
  }

  // Per title ("type:id") what the others watched, seen from one person ('u<user>' or 'i<invite>'), who is left out.
  function seenBy(listId, me) {
    const out = new Map();
    const add = (who, r) => {
      const key = `${r.type}:${r.tmdb_id}`;
      if (!out.has(key)) out.set(key, []);
      out.get(key).push({ name: who, status: r.status, season: r.season ?? null, episode: r.episode ?? null });
    };
    for (const p of localPeople(listId)) if (`u${p.id}` !== me && showSeen(listId, p.id)) for (const r of seenOf(listId, p.id)) add(p.name, r);
    for (const r of seenRows.all(listId)) if (r.src !== me) add(r.who, r);
    return out;
  }

  // Is there anybody else in this list?
  const others = (listId, me) => localPeople(listId).filter((p) => `u${p.id}` !== me).length + countInvites.get(listId).n + (subOf.get(listId)?.key ? 1 : 0) > 0;

  function annotate(listId, userId, items) {
    const seen = seenBy(listId, `u${userId}`);
    return items.map((i) => ({ ...i, seen_by: seen.get(`${i.type}:${i.tmdb_id}`) || [] }));
  }

  // The lists with others in which this title is, for the button "Watched together".
  function togetherLists(userId, type, id) {
    return lists.all(userId, type, id).filter((l) => l.has && others(l.id, `u${userId}`)).map((l) => ({ id: l.id, name: l.name }));
  }

  /* ---------------------------------- watched together ---------------------------------- */

  const questionsFor = db.prepare(
    `SELECT q.id, q.type, q.tmdb_id, q.season, q.episode, q.by_name, q.created_at, t.title, t.year, t.poster
     FROM list_together_to o JOIN list_together q ON q.id = o.together_id LEFT JOIN titles t ON t.type = q.type AND t.tmdb_id = q.tmdb_id
     WHERE q.list_id = ? AND o.who = ? ORDER BY q.created_at, q.id`,
  );
  const openQuestions = (listId, who) => questionsFor.all(listId, who).map((q) => ({
    id: Number(q.id), type: q.type, tmdb_id: Number(q.tmdb_id), season: q.season ?? null, episode: q.episode ?? null, by: q.by_name, title: q.title || '?', year: q.year || null,
    poster: who[0] === 'i' ? poster(q.poster) : q.poster || null,
  }));
  function question(listId, id, who) {
    const q = questionsFor.all(Number(listId), who).find((x) => Number(x.id) === Number(id));
    if (!q) throw httpError(404, t('This question has already been answered.'));
    return q;
  }
  const closeQuestion = (id, who) => db.prepare('DELETE FROM list_together_to WHERE together_id = ? AND who = ?').run(id, who);

  // Did this person already watch it? Then there is nothing to ask.
  function alreadySeen(listId, who, q) {
    if (who[0] === 'i') {
      const r = seenRows.all(listId).find((x) => x.src === who && x.type === q.type && Number(x.tmdb_id) === q.tmdb_id);
      return r?.status === 'seen';
    }
    const uid = Number(who.slice(1));
    if (q.type === 'tv' && q.season != null && q.episode != null) return queries.watchedEpisodes(uid, q.tmdb_id, q.season).has(q.episode);
    return queries.getState(uid, q.type, q.tmdb_id).status === 'seen';
  }

  // Stores the question and for whom it is. from = the one who asks. Knows the same question again by its uid.
  function ask(listId, q, from, wire = 0) {
    const r = db.prepare('INSERT OR IGNORE INTO list_together(list_id, uid, type, tmdb_id, season, episode, by_name, created_at, wire) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(listId, q.uid, q.type, q.tmdb_id, q.season, q.episode, q.by, Date.now(), wire);
    if (!r.changes) return;
    const id = Number(r.lastInsertRowid);
    const sub = subOf.get(listId);
    const people = [...localPeople(listId).map((p) => `u${p.id}`), ...(sub ? [] : inviteRows.all(listId).map((v) => `i${v.id}`))];
    for (const who of people) {
      if (who === from || alreadySeen(listId, who, q) || questionsFor.all(listId, who).length >= MAX_QUESTIONS) continue;
      db.prepare('INSERT OR IGNORE INTO list_together_to(together_id, who) VALUES(?, ?)').run(id, who);
    }
  }

  // "Watched together": for yourself it counts at once, the others are asked.
  async function together(userId, listId, body) {
    const list = lists.get(userId, listId);
    const { type, id } = titleOf(body);
    if (!hasItem.get(list.id, type, id)) throw httpError(404, t('This title is not in the list (any more).'));
    const season = type === 'tv' ? num(body.season) : null;
    const episode = season == null ? null : num(body.episode);
    const out = await watch.set({ userId, type, id, season, episode, watched: true });
    const by = db.prepare('SELECT name FROM users WHERE id = ?').get(Number(userId)).name;
    ask(list.id, { uid: crypto.randomUUID(), type, tmdb_id: id, season, episode, by }, `u${userId}`, subOf.get(list.id)?.key ? 1 : 0);
    soon(list.id);
    return out;
  }

  async function answerLocal(userId, listId, id, yes) {
    lists.get(userId, listId);
    const q = question(listId, id, `u${userId}`);
    let out = null;
    if (yes) out = await watch.set({ userId, type: q.type, id: Number(q.tmdb_id), season: q.season ?? undefined, episode: q.episode ?? undefined, watched: true });
    closeQuestion(q.id, `u${userId}`);
    soon(listId);
    return { questions: openQuestions(Number(listId), `u${userId}`), writeback: out?.writeback || null };
  }

  /* ---------------------------------- keeping two servers the same ---------------------------------- */

  const seed = db.prepare('INSERT OR IGNORE INTO list_sync(list_id, type, tmdb_id, on_list, at, dirty) SELECT list_id, type, tmdb_id, 1, added_at, 1 FROM list_items WHERE list_id = ?');
  const reg = db.prepare('SELECT * FROM list_sync WHERE list_id = ? AND type = ? AND tmdb_id = ?');
  const regAll = db.prepare('SELECT * FROM list_sync WHERE list_id = ? ORDER BY at DESC LIMIT 4000');
  const stampReg = db.prepare('UPDATE list_sync SET at = ?, dirty = 0 WHERE list_id = ? AND type = ? AND tmdb_id = ?');
  const dropItem = db.prepare('DELETE FROM list_items WHERE list_id = ? AND type = ? AND tmdb_id = ?');

  // What came from the other side, made safe: the right shape, no doubles, and never more than a list can hold.
  function tidy(rows, max) {
    const seen = new Set();
    const out = [];
    for (const r of Array.isArray(rows) ? rows : []) {
      const id = Number(r?.tmdb_id);
      const key = `${r?.type}:${id}`;
      if (!isType(r?.type) || !isId(id) || seen.has(key)) continue;
      seen.add(key);
      out.push({ ...r, tmdb_id: id, key });
      if (out.length >= max) break;
    }
    return out;
  }
  const tidySeen = (rows, max) => (Array.isArray(rows) ? rows : []).slice(0, max)
    .filter((r) => isType(r?.type) && isId(Number(r?.tmdb_id)) && (r.status === 'seen' || r.status === 'partial'))
    .map((r) => ({ type: r.type, tmdb_id: Number(r.tmdb_id), status: r.status, season: num(r.season), episode: num(r.episode), who: clean(r.who, 40) }));
  const tidyQuestions = (rows) => (Array.isArray(rows) ? rows : []).slice(0, 100)
    .filter((q) => /^[0-9a-f-]{36}$/.test(String(q?.uid)) && isType(q.type) && isId(Number(q.tmdb_id)))
    .map((q) => ({ uid: q.uid, type: q.type, tmdb_id: Number(q.tmdb_id), season: q.type === 'tv' ? num(q.season) : null, episode: q.type === 'tv' && num(q.season) != null ? num(q.episode) : null, by: clean(q.by, 40) }));

  // Which titles really exist, with their poster. If TMDB does not answer we believe the other side; the details come later.
  async function existing(rows) {
    const ok = await pool(rows, 6, async (r) => {
      try {
        await tmdb.ensureTitle(r.type, r.tmdb_id);
        return true;
      } catch (e) {
        return e.status !== 404;
      }
    });
    return rows.filter((_, i) => ok[i]);
  }

  // The owner's side: takes the changes of the other server and gives back how it is now.
  async function serve(v, body) {
    if (Number(body?.format) !== SYNC_FORMAT) throw httpError(400, t('The other server uses another version of the app. Update both.'));
    if (!rate.take(`sync:${v.id}`, 120, 10 * 60e3)) throw tooMany();
    const me = `i${v.id}`;
    const listId = v.list_id;
    seed.run(listId);
    // The clocks of two servers are never exactly the same: we count with ours.
    const theirs = Number(body.now);
    const shift = Number.isFinite(theirs) ? Date.now() - theirs : 0;
    const changes = tidy(body.changes, MAX_ITEMS).map((c) => ({ ...c, on: c.on === true, at: Math.max(0, Math.min(Date.now(), Math.round((Number(c.at) || 0) + shift))) }));
    const known = new Set(await existing(changes.filter((c) => c.on && !hasItem.get(listId, c.type, c.tmdb_id))));
    for (const c of changes) {
      const cur = reg.get(listId, c.type, c.tmdb_id);
      if (!!cur?.on_list === c.on || (cur && cur.at >= c.at)) continue;
      if (c.on) {
        if (!known.has(c)) continue;
        try {
          if (put(v, c.type, c.tmdb_id, c.at) === 'added') stampReg.run(c.at, listId, c.type, c.tmdb_id);
        } catch { /* the list is full, or too many suggestions are waiting */ }
      } else if (v.direct) {
        dropItem.run(listId, c.type, c.tmdb_id);
        stampReg.run(c.at, listId, c.type, c.tmdb_id);
      }
    }
    if (Array.isArray(body.seen)) {
      tx(db, () => {
        db.prepare('DELETE FROM list_seen WHERE list_id = ? AND src = ?').run(listId, me);
        for (const r of tidySeen(body.seen, MAX_ITEMS)) putSeen.run(listId, me, v.name, r.type, r.tmdb_id, r.status, r.season, r.episode);
      });
    }
    for (const q of tidyQuestions(body.together)) if (hasItem.get(listId, q.type, q.tmdb_id)) ask(listId, { ...q, by: v.name }, me);
    for (const uid of (Array.isArray(body.got) ? body.got : []).slice(0, 200)) {
      const q = db.prepare('SELECT id FROM list_together WHERE list_id = ? AND uid = ?').get(listId, String(uid));
      if (q) closeQuestion(q.id, me);
    }

    const full = new Map(itemsFull.all(listId).map((i) => [`${i.type}:${i.tmdb_id}`, i]));
    const now = Date.now();
    const seen = [];
    for (const [key, who] of seenBy(listId, me)) {
      const [type, id] = key.split(':');
      for (const w of who) seen.push({ who: w.name, type, tmdb_id: Number(id), status: w.status, season: w.season, episode: w.episode });
    }
    return {
      format: SYNC_FORMAT, now, name: v.list_name, description: v.description, by: v.owner_name, me: v.name, direct: !!v.direct,
      items: regAll.all(listId).filter((r) => r.on_list || now - r.at < TOMBSTONE).map((r) => {
        const i = full.get(`${r.type}:${r.tmdb_id}`);
        return { type: r.type, tmdb_id: Number(r.tmdb_id), on: !!r.on_list, at: r.at, ...(i ? { by: i.by_name || '', mine: Number(i.added_invite) === Number(v.id) } : {}) };
      }),
      seen: seen.slice(0, 8000),
      together: questionsFor.all(listId, me).map((q) => ({
        uid: db.prepare('SELECT uid FROM list_together WHERE id = ?').get(q.id).uid, type: q.type, tmdb_id: Number(q.tmdb_id), season: q.season ?? null, episode: q.episode ?? null, by: q.by_name,
      })),
    };
  }

  /* ---- the other side: this server follows a list of someone else ---- */

  const policy = () => ({ allowPrivate: !!cfg.shareLinks?.allowPrivate });
  const gone = () => Object.assign(httpError(403, t('You no longer have access to this list at the other side. What you have stays here.')), { gone: true });

  async function call(page, path, body, key) {
    let res;
    try {
      res = await safeRequest(`${page.replace('/s/', '/api/share/')}/${path}`, {
        method: 'POST', body: JSON.stringify(body), timeoutMs: 30000, ...policy(),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': brand.name, ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      });
    } catch (e) {
      throw httpError(502, e.friendly ? e.message : t('The server of the list is unreachable'));
    }
    let data = null;
    try {
      data = JSON.parse(await readText(res, 4_000_000));
    } catch { /* not JSON: see below */ }
    if (res.status === 200 && data && typeof data === 'object') return data;
    if (key && (res.status === 401 || res.status === 404)) throw gone();
    if (res.status === 404) throw httpError(404, t('This link no longer works. Ask the person who sent it for a new one.'));
    if (res.status === 403 || res.status === 429) throw httpError(res.status, t('This code is not right or no longer valid. Ask for a new one.'));
    throw httpError(502, t('The server of the list answered with an error ({status})', { status: res.status }));
  }

  // Couples this server to a list of someone else, with the link and the code.
  async function join(userId, page, code, uniqueName) {
    // The key travels along with every request: only over a secured connection, unless both servers are knowingly in the same network.
    if (!page.startsWith('https://') && !policy().allowPrivate) throw httpError(400, t('This only works with a link that starts with https://'));
    const r = await call(page, 'code', { code: normCode(code), kind: 'server' });
    if (!TOKEN_RE.test(String(r.key || ''))) throw httpError(502, t('The answer of the server is not a list'));
    const list = lists.create(userId, { name: uniqueName(userId, clean(r.name, 60) || t('List')), description: clean(r.description, 500) });
    db.prepare('INSERT INTO list_subscriptions(list_id, url, remote_name, remote_by, can_suggest, checked_at, status, status_ok, key) VALUES(?, ?, ?, ?, 1, ?, ?, 1, ?)')
      .run(list.id, page, clean(r.name, 60) || t('List'), clean(r.by, 40), Date.now(), t('Up to date'), r.key);
    await syncNow(list.id); // if this fails the list stays, empty, and is filled at the next check
    return lists.get(userId, list.id);
  }

  async function syncOnce(sub) {
    const listId = Number(sub.list_id);
    const owner = Number(db.prepare('SELECT user_id FROM lists WHERE id = ?').get(listId).user_id);
    seed.run(listId);
    const dirty = db.prepare('SELECT * FROM list_sync WHERE list_id = ? AND dirty = 1 ORDER BY at DESC LIMIT 2000').all(listId);
    const asked = db.prepare('SELECT * FROM list_together WHERE list_id = ? AND wire = 1 ORDER BY id LIMIT 100').all(listId);
    const got = db.prepare('SELECT id, uid FROM list_together WHERE list_id = ? AND wire = 2 ORDER BY id LIMIT 200').all(listId);
    const r = await call(sub.url, 'sync', {
      format: SYNC_FORMAT, now: Date.now(),
      changes: dirty.map((d) => ({ type: d.type, tmdb_id: Number(d.tmdb_id), on: !!d.on_list, at: d.at })),
      seen: showSeen(listId, owner) ? seenOf(listId, owner) : [],
      together: asked.map((q) => ({ uid: q.uid, type: q.type, tmdb_id: Number(q.tmdb_id), season: q.season, episode: q.episode })),
      got: got.map((q) => q.uid),
    }, sub.key);
    if (r.format !== SYNC_FORMAT || !Array.isArray(r.items)) throw httpError(502, t('The answer of the server is not a list'));
    if (!subOf.get(listId)) return; // deleted in the meantime

    // Sent and not changed since: the owner's server has weighed it, so from here its answer counts.
    for (const d of dirty) db.prepare('UPDATE list_sync SET dirty = 0 WHERE list_id = ? AND type = ? AND tmdb_id = ? AND at = ?').run(listId, d.type, d.tmdb_id, d.at);
    for (const q of [...asked, ...got]) db.prepare('UPDATE list_together SET wire = 0 WHERE id = ?').run(q.id);
    const shift = Number.isFinite(Number(r.now)) ? Date.now() - Number(r.now) : 0;
    const direct = r.direct !== false;
    const differs = tidy(r.items, 4000).map((i) => ({ ...i, on: i.on === true, at: Math.min(Date.now(), Math.round((Number(i.at) || 0) + shift)) }));
    const wins = (i) => {
      const cur = reg.get(listId, i.type, i.tmdb_id);
      if (!!cur?.on_list === i.on) return false;
      return !cur || (!cur.dirty && (direct || cur.at <= i.at));
    };
    const room = MAX_ITEMS - db.prepare('SELECT COUNT(*) AS n FROM list_items WHERE list_id = ?').get(listId).n;
    const add = differs.filter((i) => i.on && wins(i)).slice(0, Math.max(0, room));
    const fits = new Set(add);
    await pool(add, 6, (i) => tmdb.ensureTitle(i.type, i.tmdb_id));
    const nameIt = db.prepare('UPDATE list_items SET added_name = ? WHERE list_id = ? AND type = ? AND tmdb_id = ? AND added_name IS NOT ?');
    tx(db, () => {
      for (const i of differs) {
        const by = clean(i.by, 40) || null;
        if (wins(i)) {
          if (i.on && !fits.has(i)) continue; // more than a list can hold
          if (i.on) db.prepare('INSERT OR IGNORE INTO list_items(list_id, type, tmdb_id, added_at, added_by, added_name) VALUES(?, ?, ?, ?, NULL, ?)').run(listId, i.type, i.tmdb_id, i.at, i.mine === true ? null : by);
          else dropItem.run(listId, i.type, i.tmdb_id);
          stampReg.run(i.at, listId, i.type, i.tmdb_id);
        } else if (i.on && i.mine !== true && by) nameIt.run(by, listId, i.type, i.tmdb_id, by);
      }
      db.prepare("DELETE FROM list_seen WHERE list_id = ? AND src LIKE 'r:%'").run(listId);
      for (const s of tidySeen(r.seen, 8000)) if (s.who) putSeen.run(listId, `r:${s.who}`, s.who, s.type, s.tmdb_id, s.status, s.season, s.episode);
    });
    for (const q of tidyQuestions(r.together)) if (hasItem.get(listId, q.type, q.tmdb_id)) ask(listId, q, '', 2);
    db.prepare('UPDATE list_subscriptions SET remote_name = ?, remote_by = ?, can_suggest = 1 WHERE list_id = ?').run(clean(r.name, 60) || sub.remote_name, clean(r.by, 40), listId);
  }

  const running = new Map(); // list -> { promise, again }
  // Runs one at a time per list; a change during a run is picked up right after it. Never throws: the outcome is kept with the list.
  function syncNow(listId) {
    const id = Number(listId);
    const busy = running.get(id);
    if (busy) {
      busy.again = true;
      return busy.promise;
    }
    const state = { again: false };
    state.promise = (async () => {
      let out;
      do {
        state.again = false;
        const sub = subOf.get(id);
        if (!sub?.key) return null;
        const mark = (ok, text) => db.prepare('UPDATE list_subscriptions SET checked_at = ?, status = ?, status_ok = ? WHERE list_id = ?').run(Date.now(), text, ok ? 1 : 0, id);
        try {
          await syncOnce(sub);
          mark(true, t('Up to date'));
          out = { ok: true, pending: 0 };
        } catch (e) {
          mark(false, e.status ? e.message : t('Something went wrong. Try again later.'));
          if (!e.status) log.add('warn', 'app', t('Lists from a link: checking failed: {message}', { message: e.message }));
          out = { ok: false, message: e.status ? e.message : t('Something went wrong. Try again later.') };
          break;
        }
      } while (state.again);
      return out;
    })().finally(() => running.delete(id));
    running.set(id, state);
    return state.promise;
  }
  const follows = (listId) => !!subOf.get(Number(listId))?.key;
  function soon(listId) {
    if (follows(listId)) syncNow(listId).catch(() => {});
  }
  // Opening the list: first look at the other side, but do not let a slow server hold up the page.
  async function freshen(listId) {
    const sub = subOf.get(Number(listId));
    if (!sub?.key || Date.now() - (sub.checked_at || 0) < 15e3) return;
    await Promise.race([syncNow(listId).catch(() => {}), new Promise((r) => { setTimeout(r, 2000).unref(); })]);
  }
  async function syncAll() {
    for (const s of db.prepare('SELECT list_id FROM list_subscriptions WHERE key IS NOT NULL').all()) await syncNow(s.list_id);
    db.prepare('DELETE FROM list_together WHERE created_at < ?').run(Date.now() - 60 * DAY);
  }

  /* ---------------------------------- what the lists and the inbox show ---------------------------------- */

  const info = (listId, mine) => ({ invites: mine ? countInvites.get(Number(listId)).n : 0, synced: mine && follows(listId) });

  // For the number on the Lists tab and the notification: questions that are open, and invitations that were opened.
  function inbox(userId) {
    const out = [];
    for (const r of db.prepare(
      `SELECT l.id, l.name, COUNT(*) AS n, MAX(q.id) AS mark FROM list_together_to o JOIN list_together q ON q.id = o.together_id JOIN lists l ON l.id = q.list_id
       WHERE o.who = ? GROUP BY l.id ORDER BY mark DESC`).all(`u${userId}`)) {
      const last = openQuestions(r.id, `u${userId}`).at(-1);
      const text = r.n > 1 ? t('{n} titles: did you watch these too?', { n: r.n }) : t('{name} watched {title}. Did you too?', { name: last?.by || '?', title: last?.title || '?' });
      out.push({ key: `t${r.id}`, kind: 'together', list_id: Number(r.id), name: r.name, count: Number(r.n), mark: Number(r.mark), text });
    }
    for (const r of db.prepare(
      `SELECT l.id, l.name, COUNT(*) AS n, MAX(v.opened_at) AS mark, MAX(v.name) AS who FROM list_invites v JOIN lists l ON l.id = v.list_id
       WHERE l.user_id = ? AND v.opened_seen = 0 GROUP BY l.id ORDER BY mark DESC`).all(Number(userId))) {
      out.push({
        key: `o${r.id}`, kind: 'opened', list_id: Number(r.id), name: r.name, count: Number(r.n), mark: Number(r.mark),
        text: r.n > 1 ? tn(r.n, '{n} person opened the list', '{n} people opened the list') : t('{name} opened the list', { name: r.who }),
      });
    }
    return out;
  }
  // The owner looks at the list: then they know who opened it. Returns the names, once.
  function openedNews(userId, listId) {
    lists.requireOwner(userId, listId);
    const names = db.prepare('SELECT name FROM list_invites WHERE list_id = ? AND opened_seen = 0 ORDER BY name').all(Number(listId)).map((r) => r.name);
    if (names.length) db.prepare('UPDATE list_invites SET opened_seen = 1 WHERE list_id = ?').run(Number(listId));
    return names;
  }

  /* ---------------------------------- the addresses for visitors ---------------------------------- */

  // Everything under /api/share/<secret> for an invitation, the same on both ports. read() gives the body; it is only read once we know who it
  // is. Returns { data, cookie }.
  async function handle(token, method, path, { req, query, read, ip, secure }) {
    const v = find(token);
    if (!v) return null;
    if (!rate.take(`any:${ip}`, 600, 60e3)) throw tooMany();
    if (path === 'code' && method === 'POST') {
      const { kind, key } = redeem(v, await read(), ip);
      if (kind === 'server') return { data: { key, name: v.list_name, description: v.description, by: v.owner_name } };
      return { data: { ok: true }, cookie: `${cookieName(token)}=${key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(DEVICE_IDLE / 1000)}${secure ? '; Secure' : ''}` };
    }
    const d = deviceOf(v, req, token);
    if (!d) throw httpError(401, t('Enter the code you received.'), { needCode: true });
    const op = `${method} ${path}`;
    if (d.kind === 'server') {
      if (op === 'POST sync') return { data: await serve(v, await read()) };
      throw httpError(404, t('Not found'));
    }
    if (op === 'GET ') return { data: view(v) };
    if (op === 'GET search') return { data: await search(v, query.get('q'), ip) };
    if (op === 'GET info') {
      if (!rate.take(`info:${v.id}`, 200, 10 * 60e3)) throw tooMany();
      return { data: await titleInfo({ tmdb, images: cfg.tmdb.images, type: query.get('type'), id: Number(query.get('tmdb_id')) }) };
    }
    if (op === 'POST items') return { data: await setItem(v, await read()) };
    if (op === 'POST seen') return { data: setSeen(v, await read()) };
    if (op === 'POST answer') return { data: answer(v, await read()) };
    throw httpError(404, t('Not found'));
  }

  return {
    has: (token) => !!find(token), status, invite, renewCode, change, withdraw, setPrefs, showSeen, annotate, others, togetherLists, together, answerLocal,
    questions: (userId, listId) => openQuestions(Number(listId), `u${userId}`), handle, join, follows, syncNow, soon, freshen, syncAll, info, inbox, openedNews,
  };
}
