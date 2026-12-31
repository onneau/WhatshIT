import { tx } from './db.js';
import { POSITION_TOLERANCE_MS as TOL } from './writeback.js';
import { t } from './i18n.js';
import { kodiOn, kodiName, jellyfinOn, jellyfinName } from './config.js';
import { KODI_IDS, seenColumn } from './kodi-ids.js';
import { JELLYFIN_IDS } from './jellyfin-ids.js';

// Synchronises the watch status of one user with Plex, every Jellyfin and (for the Kodi user) every Kodi that is set up.
//
//   1. Per server, read what this user has watched or half watched.
//   2. Add watched to the app (never remove: a server that reports "unwatched" wipes nothing).
//   3. Merge the resume points: what changed since last time wins, with two changes the newest.
//   4. Put what the other server is still missing in the queue to write back.
//
// Every Kodi is a server of its own ('kodi', 'kodi2', ...), with its own library numbers and its own resume points. This is how the Kodi's
// stay equal to each other: what is watched on one is added to the app, and the next step writes it to the others. The same goes for the
// Jellyfin servers ('jellyfin', 'jellyfin2', ...), where this person has a user of their own on each server.

const msg = (e) =>
  e.status === 401 ? t('access refused (401)') : /fetch failed|ECONN|ENOTFOUND/i.test(e.message) ? t('unreachable') : e.message;

// A Kodi that does not answer at all is usually just off (a tablet, a TV that closed Kodi after Stop). That is not a problem: it is
// read again at the next sync.
export const isOffline = (e) => !e.status && !e.rpc;

const SERVERS = ['plex', ...JELLYFIN_IDS, ...KODI_IDS];
const COLUMNS = SERVERS.map(seenColumn);

export function createUserSync({ db, enabled, plex, jellyfins, kodis, writeback, users }) {
  const libraryRows = db.prepare('SELECT type, tmdb_id, ext_id FROM library WHERE source = ? AND ext_id IS NOT NULL');
  const refOf = db.prepare('SELECT ext_id FROM library WHERE type = ? AND tmdb_id = ? AND source = ?');
  const insWatched = db.prepare(
    'INSERT OR IGNORE INTO watched(user_id, type, tmdb_id, season, episode, watched_at, source) VALUES(?, ?, ?, ?, ?, ?, ?)',
  );
  const upsertProgress = db.prepare(
    `INSERT INTO progress(user_id, type, tmdb_id, season, episode, position_ms, duration_ms, updated_at, ${COLUMNS.join(', ')})
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ${COLUMNS.map(() => '?').join(', ')})
     ON CONFLICT(user_id, type, tmdb_id, season, episode) DO UPDATE SET
       position_ms = excluded.position_ms, duration_ms = COALESCE(excluded.duration_ms, progress.duration_ms),
       updated_at = excluded.updated_at, ${COLUMNS.map((c) => `${c} = excluded.${c}`).join(', ')}`,
  );
  const dropProgress = db.prepare(
    'DELETE FROM progress WHERE user_id = ? AND type = ? AND tmdb_id = ? AND season = ? AND episode = ?',
  );

  function maps(server) {
    const extToTitle = new Map();
    const titles = new Set();
    for (const r of libraryRows.all(server)) {
      extToTitle.set(r.ext_id, { type: r.type, id: r.tmdb_id });
      titles.add(`${r.type}:${r.tmdb_id}`);
    }
    return { extToTitle, titles };
  }

  // only = { title: { type, id } }: look at one movie or series only, at the Kodi's only (just before playing on one of them). What the
  // other servers say about other titles stays as it is.
  async function run(user, say = () => {}, only = null) {
    const errors = [];
    const offline = []; // names of the Kodi's that did not answer
    const fetched = {}; // server -> { movies, episodes }
    if (enabled.plex && user.plex_token && !only) {
      try {
        fetched.plex = await plex.fetchUser(user.plex_token, say);
      } catch (e) {
        errors.push(`Plex: ${msg(e)}`);
      }
    }
    for (const id of JELLYFIN_IDS) {
      const uid = jellyfinOn(id) && !only ? users.jellyfinLink(user, id)?.id : null;
      if (!uid) continue;
      try {
        fetched[id] = await jellyfins[id].fetchUser(uid, say);
      } catch (e) {
        errors.push(`${jellyfinName(id)}: ${msg(e)}`);
      }
    }
    if (user.kodi) {
      // The Kodi's are read one by one: they are small devices, and one that hangs should not hold up the others for long.
      for (const id of KODI_IDS.filter(kodiOn)) {
        try {
          if (only) {
            const ref = refOf.get(only.title.type, only.title.id, id)?.ext_id;
            if (!ref) continue; // this Kodi does not have the title
            fetched[id] = await kodis[id].fetchTitle(only.title.type, ref);
          } else {
            fetched[id] = await kodis[id].fetchUser((m) => say(m));
          }
        } catch (e) {
          if (isOffline(e)) offline.push(kodiName(id));
          else errors.push(`${kodiName(id)}: ${msg(e)}`);
        }
      }
    }
    const servers = Object.keys(fetched);
    if (!servers.length) return { errors, offline, imported: 0, moved: 0, queued: 0 };

    // Make flat lists per server with key "type:tmdb:season:episode".
    const lib = {};
    const items = {}; // server -> [{key, type, id, season, episode, watchedAt, offset, duration, ts}]
    for (const s of servers) {
      lib[s] = maps(s);
      const out = [];
      const add = (title, season, episode, x) => {
        if (title) out.push({ key: `${title.type}:${title.id}:${season}:${episode}`, type: title.type, id: title.id, season, episode, ...x });
      };
      for (const m of fetched[s].movies) {
        const tt = lib[s].extToTitle.get(m.ref);
        if (tt?.type === 'movie') add(tt, 0, 0, m);
      }
      for (const e of fetched[s].episodes) {
        const tt = lib[s].extToTitle.get(e.showRef);
        if (tt?.type === 'tv') add(tt, e.season, e.episode, e);
      }
      items[s] = out;
    }

    const inScope = (type, id) => !only || (type === only.title.type && id === only.title.id);
    const pending = writeback.pendingTitles(user.id);
    const now = Date.now();
    let imported = 0;
    let moved = 0;

    tx(db, () => {
      // 2. Add watched.
      for (const s of servers) {
        for (const it of items[s]) {
          if (!it.watchedAt || pending.has(`${it.type}:${it.id}`)) continue;
          imported += insWatched.run(user.id, it.type, it.id, it.season, it.episode, it.watchedAt, s).changes;
        }
      }
      const watchedSet = new Set(
        db
          .prepare('SELECT type, tmdb_id, season, episode FROM watched WHERE user_id = ?')
          .all(user.id)
          .map((r) => `${r.type}:${r.tmdb_id}:${r.season}:${r.episode}`),
      );

      // 3. Merge resume points.
      const existing = new Map(
        db
          .prepare('SELECT * FROM progress WHERE user_id = ?')
          .all(user.id)
          .map((r) => [`${r.type}:${r.tmdb_id}:${r.season}:${r.episode}`, r]),
      );
      const seenOn = {}; // server -> Map(key -> {offset, duration, ts}) for half-watched titles
      for (const s of servers) {
        seenOn[s] = new Map(items[s].filter((it) => !it.watchedAt && it.offset > 0).map((it) => [it.key, it]));
      }
      const keys = new Set(existing.keys());
      for (const s of servers) for (const k of seenOn[s].keys()) keys.add(k);

      for (const key of keys) {
        const [type, idStr, seasonStr, episodeStr] = key.split(':');
        if (!inScope(type, Number(idStr))) continue;
        const id = Number(idStr);
        const season = Number(seasonStr);
        const episode = Number(episodeStr);
        const row = existing.get(key);
        if (watchedSet.has(key)) {
          if (row) dropProgress.run(user.id, type, id, season, episode); // finished watching: no resume point any more
          continue;
        }
        if (pending.has(`${type}:${id}`)) continue;

        let best = null;
        const observed = {};
        for (const s of servers) {
          if (!lib[s].titles.has(`${type}:${id}`)) continue;
          const o = seenOn[s].get(key);
          const p = o?.offset ?? 0;
          observed[s] = p;
          const last = row ? row[seenColumn(s)] : null;
          const changed = last == null ? p > 0 : Math.abs(p - last) > TOL;
          if (!changed) continue;
          // A change since our previous look is never older than that look, even if the server does not update its timestamp. A server that
          // we see this title on for the first time (a Kodi that was just added, with an old library) has no previous look: what it has only
          // counts if its own timestamp is newer than what the app knows.
          const ts = last == null && row ? (o?.ts ?? 0) : Math.max(o?.ts ?? now, row?.updated_at ?? 0);
          if (!best || ts > best.ts) best = { pos: p, dur: o?.duration ?? null, ts };
        }
        let pos = row?.position_ms ?? 0;
        let dur = row?.duration_ms ?? null;
        let at = row?.updated_at ?? now;
        if (best && (!row || best.ts >= row.updated_at)) {
          if (best.pos !== pos) moved++;
          pos = best.pos;
          dur = best.dur ?? dur;
          at = best.ts;
        }
        if (!row && pos === 0) continue;
        upsertProgress.run(
          user.id, type, id, season, episode, pos, dur, at,
          ...SERVERS.map((s) => (s in observed ? observed[s] : (row?.[seenColumn(s)] ?? null))),
        );
      }
    });

    // 4. Put writing back in the queue.
    let queued = 0;
    if (user.writeback) {
      const dbWatched = db
        .prepare("SELECT type, tmdb_id, season, episode FROM watched WHERE user_id = ? AND NOT (type = 'tv' AND season = 0)")
        .all(user.id)
        .filter((w) => inScope(w.type, w.tmdb_id));
      const progressNow = db.prepare('SELECT * FROM progress WHERE user_id = ?').all(user.id).filter((p) => inScope(p.type, p.tmdb_id));
      for (const s of servers) {
        if (!writeback.usable(user, s)) continue;
        const onServer = new Set(items[s].filter((it) => it.watchedAt).map((it) => it.key));
        const needed = new Set();
        for (const w of dbWatched) {
          if (!lib[s].titles.has(`${w.type}:${w.tmdb_id}`)) continue;
          if (!onServer.has(`${w.type}:${w.tmdb_id}:${w.season}:${w.episode}`)) needed.add(`${w.type}:${w.tmdb_id}`);
        }
        for (const tt of needed) {
          const [type, id] = tt.split(':');
          queued += writeback.enqueue(user.id, type, Number(id), -1, -1, s);
        }
        for (const p of progressNow) {
          if (!lib[s].titles.has(`${p.type}:${p.tmdb_id}`)) continue;
          if (needed.has(`${p.type}:${p.tmdb_id}`)) continue; // the whole title is checked again anyway
          if (Math.abs((p[seenColumn(s)] ?? 0) - p.position_ms) <= TOL) continue;
          queued += p.type === 'movie'
            ? writeback.enqueue(user.id, 'movie', p.tmdb_id, -1, -1, s)
            : writeback.enqueue(user.id, 'tv', p.tmdb_id, p.season, p.episode, s);
        }
      }
    }
    return { errors, offline, imported, moved, queued };
  }

  return { run };
}
