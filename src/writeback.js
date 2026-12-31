import { sleep } from './http.js';
import { t } from './i18n.js';
import { kodiOn, kodiName, jellyfinOn, jellyfinName } from './config.js';
import { KODI_IDS, isKodi, seenColumn } from './kodi-ids.js';
import { JELLYFIN_IDS, isJellyfin } from './jellyfin-ids.js';

// Writing back to Plex, Jellyfin and Kodi (to every Kodi that is set up).
//
// A change in the app first goes into the queue (outbox) and is carried out after that. A row in the queue only says "check this part
// (movie, series, season or episode) again on this server". When carrying it out we compare what the app knows with what the server has and
// write only the difference. That is why you can safely run a row again, and if a server is briefly off the change stays until the next
// attempt.

export const POSITION_TOLERANCE_MS = 5000; // we ignore smaller differences in the resume point
export const SERVERS = ['plex', ...JELLYFIN_IDS, ...KODI_IDS];
const nameOf = (server) => (server === 'plex' ? 'Plex' : isJellyfin(server) ? jellyfinName(server) : kodiName(server));

async function each(items, n, fn) {
  let err = null;
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (!err) {
        const k = i++;
        if (k >= items.length) return;
        try {
          await fn(items[k]);
        } catch (e) {
          err = e;
        }
      }
    }),
  );
  if (err) throw err;
}

function friendly(server, e) {
  let msg = e.message || t('unknown error');
  if (e.status === 401) msg = t('access refused (401)');
  else if (/fetch failed|ECONN|ENOTFOUND|EHOSTUNREACH/i.test(msg)) msg = t('unreachable');
  return `${nameOf(server)}: ${msg}`;
}

// A Kodi that does not answer at all is usually just off. Its changes stay in the queue until it is on again, and that is not a failure.
const offline = (server, e) => isKodi(server) && !e.status && !e.rpc;

export function createWriteback({ db, enabled, plex, jellyfins, kodis, users }) {
  const extOf = db.prepare('SELECT ext_id FROM library WHERE type = ? AND tmdb_id = ? AND source = ?');
  const watchedOne = db.prepare(
    "SELECT watched_at FROM watched WHERE user_id = ? AND type = 'movie' AND tmdb_id = ?",
  );
  const watchedShow = db.prepare(
    "SELECT season, episode, watched_at FROM watched WHERE user_id = ? AND type = 'tv' AND tmdb_id = ?",
  );
  const progressRows = db.prepare(
    'SELECT season, episode, position_ms FROM progress WHERE user_id = ? AND type = ? AND tmdb_id = ?',
  );
  const setSeen = Object.fromEntries(SERVERS.map((s) => [
    s,
    db.prepare(`UPDATE progress SET ${seenColumn(s)} = ? WHERE user_id = ? AND type = ? AND tmdb_id = ? AND season = ? AND episode = ?`),
  ]));

  // May we write to this server for this user?
  function usable(user, server) {
    if (!user || !user.writeback) return false;
    if (server === 'plex') return !!(enabled.plex && user.plex_token);
    if (isJellyfin(server)) return !!(jellyfinOn(server) && users.jellyfinLink(user, server)?.id);
    if (isKodi(server)) return !!(kodiOn(server) && user.kodi);
    return false;
  }

  // The same actions on both servers, on behalf of one user.
  function ops(server, user) {
    if (server === 'plex') {
      const tt = user.plex_token;
      return {
        item: (ref) => plex.item(tt, ref),
        episodes: (ref) => plex.episodes(tt, ref),
        watch: (ref) => plex.markWatched(tt, ref),
        unwatch: (ref) => plex.markUnwatched(tt, ref),
        setOffset: (ref, ms) => plex.setOffset(tt, ref, ms),
        clearOffset: (ref) => plex.markUnwatched(tt, ref), // Plex can only wipe a resume point through "unwatched"
      };
    }
    if (isKodi(server)) {
      const kodi = kodis[server];
      return {
        item: (ref) => kodi.item(ref),
        episodes: (ref) => kodi.episodes(ref),
        watch: (ref, at) => kodi.markWatched(ref, at),
        unwatch: (ref) => kodi.markUnwatched(ref),
        setOffset: (ref, ms) => kodi.setOffset(ref, ms),
        clearOffset: (ref) => kodi.setOffset(ref, 0),
      };
    }
    const jellyfin = jellyfins[server];
    const uid = users.jellyfinLink(user, server)?.id;
    return {
      item: (ref) => jellyfin.item(uid, ref),
      episodes: (ref) => jellyfin.episodes(uid, ref),
      watch: (ref, at) => jellyfin.markWatched(uid, ref, at),
      unwatch: (ref) => jellyfin.markUnwatched(uid, ref),
      setOffset: (ref, ms) => jellyfin.setOffset(uid, ref, ms),
      clearOffset: (ref) => jellyfin.setOffset(uid, ref, 0),
    };
  }

  // Sets one movie or episode on the server equal to the app. Returns the number of write actions.
  async function align(o, ref, cur, want) {
    let writes = 0;
    if (want.watchedAt) {
      if (!cur.watched) {
        await o.watch(ref, want.watchedAt);
        writes++;
      }
      return writes; // the server wipes the resume point itself on "watched"
    }
    let offset = cur.offset;
    if (cur.watched) {
      await o.unwatch(ref);
      writes++;
      offset = 0;
    }
    const target = want.position || 0;
    if (target > 0) {
      if (Math.abs(target - offset) > POSITION_TOLERANCE_MS) {
        await o.setOffset(ref, target);
        writes++;
      }
    } else if (offset > 0) {
      await o.clearOffset(ref);
      writes++;
    }
    return writes;
  }

  async function reconcileMovie(user, server, row, ext) {
    const o = ops(server, user);
    const cur = await o.item(ext);
    const w = watchedOne.get(user.id, row.tmdb_id);
    const p = progressRows.all(user.id, 'movie', row.tmdb_id)[0];
    const writes = await align(o, ext, cur, { watchedAt: w?.watched_at ?? null, position: p?.position_ms ?? 0 });
    if (p) setSeen[server].run(w ? 0 : p.position_ms, user.id, 'movie', row.tmdb_id, 0, 0);
    return writes;
  }

  async function reconcileShow(user, server, row, ext) {
    const o = ops(server, user);
    const list = await o.episodes(ext);
    const inScope = (e) =>
      row.season === -1 || (e.season === row.season && (row.episode === -1 || e.episode === row.episode));
    const watched = new Map(watchedShow.all(user.id, row.tmdb_id).map((r) => [`${r.season}:${r.episode}`, r.watched_at]));
    const prog = new Map(progressRows.all(user.id, 'tv', row.tmdb_id).map((r) => [`${r.season}:${r.episode}`, r.position_ms]));
    let writes = 0;
    await each(list.filter(inScope), 4, async (e) => {
      const key = `${e.season}:${e.episode}`;
      writes += await align(o, e.ref, e, { watchedAt: watched.get(key) ?? null, position: prog.get(key) ?? 0 });
      if (prog.has(key)) setSeen[server].run(watched.has(key) ? 0 : prog.get(key), user.id, 'tv', row.tmdb_id, e.season, e.episode);
    });
    return writes;
  }

  /* ------------------------------- the queue ------------------------------- */

  const outboxFor = db.prepare('SELECT season, episode FROM outbox WHERE user_id = ? AND server = ? AND type = ? AND tmdb_id = ?');

  // Reports that this part has to be checked on all usable servers. season/episode -1 = whole title or whole season.
  function enqueue(userId, type, tmdbId, season = -1, episode = -1, onlyServer = null) {
    const user = users.get(userId);
    let queued = 0;
    for (const server of SERVERS) {
      if (onlyServer && server !== onlyServer) continue;
      if (!usable(user, server) || !extOf.get(type, tmdbId, server)) continue;
      queued++;
      const rows = outboxFor.all(userId, server, type, tmdbId);
      const covered = rows.some(
        (r) => r.season === -1 || (season !== -1 && r.season === season && (r.episode === -1 || (episode !== -1 && r.episode === episode))),
      );
      if (covered) continue;
      if (season === -1) {
        db.prepare('DELETE FROM outbox WHERE user_id = ? AND server = ? AND type = ? AND tmdb_id = ?').run(userId, server, type, tmdbId);
      } else if (episode === -1) {
        db.prepare('DELETE FROM outbox WHERE user_id = ? AND server = ? AND type = ? AND tmdb_id = ? AND season = ?').run(userId, server, type, tmdbId, season);
      }
      db.prepare(
        'INSERT INTO outbox(user_id, server, type, tmdb_id, season, episode, created_at, attempts, last_error) VALUES(?, ?, ?, ?, ?, ?, ?, 0, NULL)',
      ).run(userId, server, type, tmdbId, season, episode, Date.now());
    }
    return queued;
  }

  const pendingCount = (userId) =>
    (userId
      ? db.prepare('SELECT COUNT(*) AS n FROM outbox WHERE user_id = ?').get(userId)
      : db.prepare('SELECT COUNT(*) AS n FROM outbox').get()
    ).n;

  async function doFlush({ userId } = {}) {
    const rows = userId
      ? db.prepare('SELECT * FROM outbox WHERE user_id = ? ORDER BY created_at').all(userId)
      : db.prepare('SELECT * FROM outbox ORDER BY created_at').all();
    const result = { done: 0, writes: 0, failed: [], waiting: new Set() };
    const drop = db.prepare('DELETE FROM outbox WHERE user_id = ? AND server = ? AND type = ? AND tmdb_id = ? AND season = ? AND episode = ?');
    const fail = db.prepare(
      'UPDATE outbox SET attempts = attempts + 1, last_error = ? WHERE user_id = ? AND server = ? AND type = ? AND tmdb_id = ? AND season = ? AND episode = ?',
    );
    await each(rows, 2, async (row) => {
      const key = [row.user_id, row.server, row.type, row.tmdb_id, row.season, row.episode];
      const user = users.get(row.user_id);
      const ext = extOf.get(row.type, row.tmdb_id, row.server)?.ext_id;
      if (!usable(user, row.server) || !ext) return void drop.run(...key); // nothing left to do
      try {
        result.writes += row.type === 'movie' ? await reconcileMovie(user, row.server, row, ext) : await reconcileShow(user, row.server, row, ext);
        result.done++;
        drop.run(...key);
      } catch (e) {
        if (e.status === 404) return void drop.run(...key); // is no longer on the server
        if (offline(row.server, e)) {
          result.waiting.add(nameOf(row.server)); // the row stays; the next round tries again
          return;
        }
        const msg = friendly(row.server, e);
        result.failed.push({ server: row.server, user: user.name, error: msg });
        fail.run(msg, ...key);
      }
    });
    // Resume points that are at zero everywhere do not have to be kept.
    db.exec(`DELETE FROM progress WHERE position_ms = 0 AND ${SERVERS.map((s) => `COALESCE(${seenColumn(s)}, 0) = 0`).join(' AND ')}`);
    result.pending = pendingCount(userId);
    result.waiting = [...result.waiting];
    return result;
  }

  // Carrying out happens one by one, so that two simultaneous rounds do not get in each other's way.
  let chain = Promise.resolve();
  function flush({ userId, budgetMs } = {}) {
    const run = chain.then(() => doFlush({ userId }));
    chain = run.catch(() => {});
    if (!budgetMs) return run;
    // With a big change we do not wait endlessly: the rest continues in the background.
    return Promise.race([run, sleep(budgetMs).then(() => ({ done: 0, writes: 0, failed: [], waiting: [], pending: pendingCount(userId), slow: true }))]);
  }

  return {
    usable,
    enqueue,
    flush,
    // Titles with open changes: the sync may not overwrite their watch status yet.
    pendingTitles: (userId) =>
      new Set(db.prepare('SELECT DISTINCT type, tmdb_id FROM outbox WHERE user_id = ?').all(userId).map((r) => `${r.type}:${r.tmdb_id}`)),
    status() {
      const failing = db.prepare('SELECT COUNT(*) AS n FROM outbox WHERE attempts > 0').get().n;
      const errors = db
        .prepare('SELECT DISTINCT last_error FROM outbox WHERE last_error IS NOT NULL LIMIT 3')
        .all()
        .map((r) => r.last_error);
      return { pending: pendingCount(), failing, errors };
    },
  };
}
