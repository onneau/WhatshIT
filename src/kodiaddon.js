import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { httpError } from './http.js';
import { sha256 } from './auth.js';
import { createPairing } from './pairing.js';
import { zip } from './zip.js';
import { t } from './i18n.js';
import { KODI_IDS } from './kodi-ids.js';
import { kodiOn, REGIONS } from './config.js';

// The add-on for Kodi (the files are in src/kodi-addon): your lists in Kodi, and what you watch there goes straight to your account.
//
//  - The add-on is a zip that this server puts together itself, with the name of this edition and its own address in it, so that nobody has
//    to type an address with a remote control. There is nothing secret in the zip.
//  - Everybody links their own account to a Kodi, with a 6-digit code from their phone (pairing.js). Kodi gets a key of its own for that
//    account; the database only holds its hash. No password ever reaches Kodi.
//  - That key only opens the addresses below (/api/kodi-addon/...), not the rest of the app, and stops working as soon as it is removed or
//    the account is closed.

const DIR = fileURLToPath(new URL('./kodi-addon/', import.meta.url));
const ICON = fileURLToPath(new URL('../public/icon-512.png', import.meta.url));
const DAY = 86400e3;
const PER_USER = 20;
const WATCHED_AT = 0.9; // the same share as Kodi itself uses
const LATE_MS = 2 * 60e3; // a message this old was saved up in Kodi while the server could not be reached

const num = (v, max = 1e9) => (Number.isInteger(v) && v > 0 && v <= max ? v : null);
const text = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

export function createKodiAddon({ db, auth, users, cfg, brand, tmdb, queries, lists, invites, sources, watch, resolve, now = () => Date.now() }) {
  const pairing = createPairing({ auth, now, taken: () => t('Someone else has already allowed this request.') });
  const byToken = db.prepare('SELECT * FROM kodi_links WHERE token_hash = ?');
  const kodiUser = db.prepare('SELECT id FROM users WHERE kodi = 1 AND disabled = 0');
  const progressRow = db.prepare('SELECT position_ms, duration_ms, updated_at FROM progress WHERE user_id = ? AND type = ? AND tmdb_id = ? AND season = ? AND episode = ?');
  const watchedRow = db.prepare('SELECT 1 FROM watched WHERE user_id = ? AND type = ? AND tmdb_id = ? AND season = ? AND episode = ?');

  /* ---- the zip ---- */

  const id = `plugin.video.${brand.slug}`;
  const xml = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('__')).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const version = /<addon [^>]*\bversion="([\d.]+)"/.exec(fs.readFileSync(path.join(DIR, 'addon.xml'), 'utf8'))[1];
  const fileName = `${id}-${version}.zip`;

  function build(origin) {
    const fill = (s, esc = (x) => x) => s.replaceAll('{{id}}', id).replaceAll('{{app}}', esc(brand.name));
    const files = walk(DIR).sort().map((f) => {
      const rel = path.relative(DIR, f).split(path.sep).join('/');
      if (/\.png$/.test(rel)) return [`${id}/${rel}`, fs.readFileSync(f)];
      return [`${id}/${rel}`, fill(fs.readFileSync(f, 'utf8'), rel.endsWith('.xml') ? xml : undefined)];
    });
    files.push([`${id}/resources/server.json`, JSON.stringify({ app: brand.name, url: origin })]);
    files.push([`${id}/resources/icon.png`, fs.readFileSync(ICON)]);
    return zip(files);
  }

  /* ---- who is asking ---- */

  // The person this Kodi belongs to, by the key in "Authorization: Bearer ...".
  function who(req) {
    const token = /^Bearer ([\w-]{40,60})$/.exec(String(req.headers.authorization || ''))?.[1];
    const link = token && byToken.get(sha256(token));
    const user = link && users.get(link.user_id);
    if (!user || user.disabled) throw httpError(401, t('This Kodi is no longer linked. Link it again in the add-on.'));
    if (now() - link.last_seen > DAY) db.prepare('UPDATE kodi_links SET last_seen = ? WHERE id = ?').run(now(), link.id);
    return user;
  }

  // Is the Kodi that asks one of those that this server reads itself (Settings, Connections)?
  async function isOurKodi(ip) {
    const plain = (a) => String(a).replace(/^::ffff:/, '');
    for (const k of KODI_IDS.filter(kodiOn)) {
      try {
        const { address } = await dns.lookup(new URL(cfg[k].url).hostname);
        if (plain(address) === plain(ip)) return true;
      } catch { /* a name that does not exist (any more) */ }
    }
    return false;
  }

  /* ---- what the add-on shows ---- */

  const image = (p, size) => (p ? `${cfg.tmdb.images}/${size}${p}` : null);
  const titleRow = db.prepare('SELECT original_title, overview, backdrop, runtime, genres FROM titles WHERE type = ? AND tmdb_id = ?');
  const streamRows = db.prepare(`SELECT DISTINCT name FROM providers WHERE type = ? AND tmdb_id = ? AND region = ? AND kind IN ('flatrate', 'free', 'ads') ORDER BY priority, name`);
  const people = (cast) => (cast || []).map((c) => ({ name: c.name, role: c.character, photo: image(c.photo, 'w185') }));
  // Where a title is, in the order in which Kodi would play it: at home, IPTV, and then the streaming services (that open on another device).
  function places(user, i, d) {
    const s = i.state || {};
    return [
      s.in_kodi && t('Library of Kodi'), s.in_files && t('File server'), ...sources.iptvNames(user, i.type, i.tmdb_id, d),
      s.in_plex && 'Plex', s.in_jellyfin && 'Jellyfin', ...streamRows.all(i.type, i.tmdb_id, REGIONS[0] || '').slice(0, 4).map((r) => r.name),
    ].filter(Boolean);
  }
  const genresOf = (v) => { try { return JSON.parse(v || '[]'); } catch { return []; } };
  const card = (user) => (i) => {
    const d = titleRow.get(i.type, i.tmdb_id) || {};
    return {
      ...base(i), plot: d.overview || '', genres: genresOf(d.genres), minutes: d.runtime || 0, fanart: image(d.backdrop, 'w1280'),
      sources: places(user, i, { title: i.title, original_title: d.original_title, year: i.year }),
    };
  };
  const base = (i) => ({
    type: i.type, id: i.tmdb_id, title: i.title, year: i.year || null, poster: image(i.poster, 'w500'), rating: i.rating || null,
    watched: i.state?.status === 'seen', position_ms: i.type === 'movie' ? i.state?.resume?.position_ms || 0 : 0, duration_ms: i.state?.resume?.duration_ms || 0,
  });

  const titleRef = (type, tid) => {
    if (!['movie', 'tv'].includes(type) || !num(Number(tid))) throw httpError(400, t('Invalid request'));
    return { type, id: Number(tid) };
  };
  const target = (type, b) => {
    const season = num(Number(b.season), 999);
    const episode = num(Number(b.episode), 9999);
    if (type === 'tv' && !(season && episode)) throw httpError(400, t('Give the season and the episode'));
    return type === 'tv' ? { season, episode } : null;
  };
  const position = (user, { type, id: tid }, ep) => {
    const key = [user.id, type, tid, ep?.season ?? 0, ep?.episode ?? 0];
    const p = progressRow.get(...key);
    return { watched: !!watchedRow.get(...key), position_ms: p?.position_ms || 0, duration_ms: p?.duration_ms || 0 };
  };

  return {
    fileName,
    version,

    /* ---- linking ---- */

    start(body, req) {
      const { id: rid, expires_in } = pairing.start(req, text(body?.name, 40) || 'Kodi');
      return { id: rid, expires_in };
    },
    // Requests that nobody has allowed yet, and your own: someone else's have nothing to do with you.
    pending: (user) => pairing.pending().filter((r) => !r.by || r.by === Number(user.id)).map(({ by, ...r }) => r),
    approve: (rid, user) => pairing.approve(rid, user),
    deny: (rid, user) => pairing.deny(rid, user),
    confirm(body, req) {
      const r = pairing.confirm(body, req);
      const user = users.get(r.by);
      if (!user || user.disabled) throw httpError(403, t('This account can no longer log in.'));
      pairing.clear(req);
      const token = crypto.randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO kodi_links(user_id, token_hash, name, created_at, last_seen) VALUES(?, ?, ?, ?, ?)').run(user.id, sha256(token), r.name, now(), now());
      db.prepare('DELETE FROM kodi_links WHERE user_id = ?1 AND id NOT IN (SELECT id FROM kodi_links WHERE user_id = ?1 ORDER BY last_seen DESC, id DESC LIMIT ?2)').run(user.id, PER_USER);
      return { token, name: user.name };
    },
    links: (user) => db.prepare('SELECT id, name, created_at, last_seen FROM kodi_links WHERE user_id = ? ORDER BY last_seen DESC').all(user.id).map((l) => ({ ...l, id: Number(l.id) })),
    remove(user, lid) {
      db.prepare('DELETE FROM kodi_links WHERE id = ? AND user_id = ?').run(lid, user.id);
    },
    // A name of your own for a linked Kodi: two of them often call themselves just "Kodi".
    rename(user, lid, body) {
      const name = text(body?.name, 40);
      if (!name) throw httpError(400, t('Give a name'));
      db.prepare('UPDATE kodi_links SET name = ? WHERE id = ? AND user_id = ?').run(name, lid, user.id);
    },
    // The add-on lets go of its own key.
    leave(req) {
      who(req);
      db.prepare('DELETE FROM kodi_links WHERE token_hash = ?').run(sha256(String(req.headers.authorization).slice(7)));
      return { ok: true };
    },

    /* ---- browsing ---- */

    home(req) {
      const user = who(req);
      return { name: user.name, version, lists: lists.all(user.id).map((l) => ({ id: l.id, name: l.name, count: l.count, shared: l.shared_count > 0 || l.role !== 'owner' })) };
    },

    async items(req, query) {
      const user = who(req);
      const which = query.get('list') || '';
      const offset = Math.min(1e6, Math.max(0, Number.parseInt(query.get('offset'), 10) || 0));
      const page = { userId: user.id, limit: 100, offset };
      let r;
      if (['busy', 'watchlist'].includes(which)) r = queries.listLibrary({ ...page, list: which });
      else {
        const lid = num(Number(which));
        if (!lid) throw httpError(404, t('This list does not exist (any more)'));
        lists.get(user.id, lid); // only a list that this person may see
        if (!offset) await invites.freshen(lid);
        r = queries.listLibrary({ ...page, listId: lid });
      }
      return { items: r.items.map(card(user)), total: r.total, offset };
    },

    async show(req, tid) {
      const user = who(req);
      const { id: sid } = titleRef('tv', tid);
      const d = await tmdb.details('tv', sid);
      const seen = queries.seasonProgress(user.id, sid);
      const next = await sources.nextEpisode(user, sid);
      const [item] = queries.decorate(user.id, [{ type: 'tv', tmdb_id: sid }]);
      return {
        title: d.title, year: d.year || null, overview: d.overview || '', poster: image(d.poster, 'w500'), fanart: image(d.backdrop, 'w1280'),
        genres: d.genres, rating: d.rating || null, cast: people(d.cast), sources: places(user, item, d),
        next: next && { season: next.season, episode: next.episode },
        seasons: d.seasons.filter((s) => s.number > 0).map((s) => ({ season: s.number, name: s.name || null, episodes: s.episode_count || 0, watched: seen.get(s.number) || 0 })),
      };
    },

    async season(req, tid, n) {
      const user = who(req);
      const { id: sid } = titleRef('tv', tid);
      const [d, eps] = await Promise.all([tmdb.details('tv', sid), tmdb.seasonEpisodes(sid, Number(n))]);
      const seen = queries.watchedEpisodes(user.id, sid, Number(n));
      const partial = queries.progressEpisodes(user.id, sid, Number(n));
      const today = new Date(now()).toISOString().slice(0, 10);
      return {
        title: d.title, genres: d.genres, cast: people(d.cast), poster: image(d.poster, 'w500'), fanart: image(d.backdrop, 'w1280'),
        sources: places(user, queries.decorate(user.id, [{ type: 'tv', tmdb_id: sid }])[0], d),
        episodes: eps.filter((e) => e.air_date && e.air_date <= today).map((e) => ({
          episode: e.episode_number, title: e.name || '', overview: e.overview || '', still: image(e.still_path, 'w500'), rating: e.vote_average ? Math.round(e.vote_average * 10) / 10 : null, aired: e.air_date, minutes: e.runtime || 0,
          watched: seen.has(e.episode_number), position_ms: partial.get(e.episode_number)?.position_ms || 0, duration_ms: partial.get(e.episode_number)?.duration_ms || 0,
        })),
      };
    },

    // Everything Kodi needs to play a title: how far this person is, under which numbers Kodi may have it in its own library, and which files
    // and IPTV streams there are.
    async play(req, query) {
      const user = who(req);
      const r = titleRef(query.get('type'), query.get('id'));
      const ep = target(r.type, { season: query.get('season'), episode: query.get('episode') });
      const found = await sources.forAddon(user, r.type, r.id, ep);
      const { backdrop, cast, ...rest } = found;
      return { ...rest, poster: image(found.poster, 'w500'), fanart: image(backdrop, 'w1280'), cast: people(cast), ...position(user, r, ep) };
    },

    // The address of one of those files or streams. takeover: stop the IPTV stream that is playing elsewhere.
    async stream(req, body, origin) {
      const user = who(req);
      const r = titleRef(body.type, body.id);
      const ep = target(r.type, body);
      return { url: origin + await sources.addonStream(user, r.type, r.id, ep, body.choice, body.takeover === true) };
    },

    /* ---- what is being watched ---- */

    // Kodi reports what it plays. Without our own number (something from Kodi's library that was not started from the add-on) the numbers and
    // the name that Kodi has for it say which title it is. event: start, progress (now and then, and at pause) or stop.
    async report(req, body) {
      const user = who(req);
      if (!['start', 'progress', 'stop'].includes(body.event)) throw httpError(400, t('Invalid request'));
      if (!['movie', 'tv'].includes(body.type)) throw httpError(400, t('Invalid request'));
      let tid = num(body.id);
      if (!tid) {
        const ids = body.ids && typeof body.ids === 'object' ? body.ids : {};
        const imdb = text(ids.imdb, 20);
        const item = {
          ids: { tmdb: num(Number(ids.tmdb)), tvdb: num(Number(ids.tvdb)), imdb: /^tt\d+$/.test(imdb || '') ? imdb : null },
          title: text(body.title), originalTitle: text(body.original_title), year: Number(body.year) === 1970 ? null : num(Number(body.year), 3000), // Kodi says 1970 when it does not know
        };
        if (item.title || Object.values(item.ids).some(Boolean)) tid = (await resolve(body.type, item)).id;
        if (!tid) return { known: false };
      }
      const r = { type: body.type, id: tid };
      const ep = target(r.type, body);
      const at = { userId: user.id, ...r, season: ep?.season, episode: ep?.episode };

      if (body.event === 'start') {
        // Kodi itself has one watch status. If that belongs to someone else, the add-on puts back what Kodi had once this person is done;
        // otherwise what they watched would count for the other one as well.
        const owner = kodiUser.get();
        const foreign = !!owner && Number(owner.id) !== Number(user.id);
        const keep = foreign && (body.shared === true || await isOurKodi(auth.clientIp(req)));
        return { known: true, id: tid, keep, ...position(user, r, ep) };
      }
      const pos = Math.max(0, Number(body.position_ms) || 0);
      const dur = Math.max(0, Number(body.duration_ms) || 0);
      const age = Math.max(0, Number(body.age_ms) || 0);
      const when = now() - Math.min(age, 60 * DAY);
      if (dur > 0 && pos >= dur * WATCHED_AT) {
        if (!position(user, r, ep).watched) await watch.set({ ...at, watched: true, at: new Date(when).toISOString() });
        return { known: true, id: tid, watched: true };
      }
      const old = progressRow.get(user.id, r.type, r.id, ep?.season ?? 0, ep?.episode ?? 0);
      const late = age > LATE_MS && old && old.updated_at > when; // watched further elsewhere in the meantime
      if (pos >= 60e3 && !late && !position(user, r, ep).watched) await watch.setProgress({ ...at, positionMs: pos, durationMs: dur || undefined });
      return { known: true, id: tid, watched: false };
    },

    async mark(req, body) {
      const user = who(req);
      const r = titleRef(body.type, body.id);
      const season = r.type === 'tv' ? num(Number(body.season), 999) : null;
      const episode = season ? num(Number(body.episode), 9999) : null;
      await watch.set({ userId: user.id, ...r, season: season ?? undefined, episode: episode ?? undefined, watched: body.watched !== false });
      return { ok: true };
    },

    /* ---- installing ---- */

    // /kodi/ is a page that Kodi can read as a folder (File manager, Add source) with the zip in it.
    serve(req, res, pathname, origin) {
      if (pathname === '/kodi' || pathname === '/kodi/') {
        if (pathname === '/kodi') return void res.writeHead(302, { Location: '/kodi/' }).end();
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>${xml(brand.name)}</title></head><body><table>\n<tr><td><a href="${fileName}">${fileName}</a></td><td>2026-01-01 00:00</td><td>60K</td></tr>\n</table></body></html>\n`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), 'Cache-Control': 'no-cache' });
        return void res.end(req.method === 'HEAD' ? undefined : html);
      }
      if (pathname !== `/kodi/${fileName}`) return void res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(t('Not found'));
      const buf = build(origin);
      const head = { 'Content-Type': 'application/zip', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'Content-Disposition': `attachment; filename="${fileName}"` };
      // Kodi reads a zip on a server piece by piece.
      const m = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || ''));
      const from = m ? Number(m[1]) : 0;
      const to = m && m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
      if (m && from > to) return void res.writeHead(416, { 'Content-Range': `bytes */${buf.length}` }).end();
      if (m) head['Content-Range'] = `bytes ${from}-${to}/${buf.length}`;
      res.writeHead(m ? 206 : 200, { ...head, 'Content-Length': to - from + 1 });
      res.end(req.method === 'HEAD' ? undefined : buf.subarray(from, to + 1));
    },
  };
}
