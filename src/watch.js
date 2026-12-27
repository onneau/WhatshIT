import { httpError, pool } from './http.js';
import { tx } from './db.js';
import { t } from './i18n.js';

// Mark as watched and set the resume point, per user. Each change then goes through the queue to Plex and Jellyfin.

const WRITEBACK_WAIT_MS = 8000; // this long we wait for Plex and Jellyfin before the rest continues in the background

export function createWatch({ db, tmdb, queries, writeback }) {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO watched(user_id, type, tmdb_id, season, episode, watched_at, source) VALUES(?, ?, ?, ?, ?, ?, ?)',
  );
  const delAll = db.prepare('DELETE FROM watched WHERE user_id = ? AND type = ? AND tmdb_id = ?');
  const delSeason = db.prepare("DELETE FROM watched WHERE user_id = ? AND type = 'tv' AND tmdb_id = ? AND season = ?");
  const delOne = db.prepare('DELETE FROM watched WHERE user_id = ? AND type = ? AND tmdb_id = ? AND season = ? AND episode = ?');
  const delProgAll = db.prepare('DELETE FROM progress WHERE user_id = ? AND type = ? AND tmdb_id = ?');
  const delProgSeason = db.prepare("DELETE FROM progress WHERE user_id = ? AND type = 'tv' AND tmdb_id = ? AND season = ?");
  const delProgOne = db.prepare('DELETE FROM progress WHERE user_id = ? AND type = ? AND tmdb_id = ? AND season = ? AND episode = ?');

  // All aired episodes of a series (or of one season).
  async function airedEpisodes(id, onlySeason) {
    const d = await tmdb.details('tv', id);
    const today = new Date().toISOString().slice(0, 10);
    const seasons = d.seasons.filter((s) => s.number > 0 && (onlySeason == null || s.number === onlySeason));
    const lists = await pool(seasons, 4, async (s) => ({ number: s.number, eps: await tmdb.seasonEpisodes(id, s.number) }));
    const out = [];
    for (const l of lists) {
      if (!l) throw httpError(502, t('Fetching episodes from TMDB failed. Try again in a moment.'));
      for (const e of l.eps) if (e.air_date && e.air_date <= today) out.push([l.number, e.episode_number]);
    }
    return out;
  }

  // Puts the change in the queue and waits briefly for Plex and Jellyfin. On an error the change stays in the queue.
  async function push(userId, type, id, season, episode) {
    const queued = writeback.enqueue(userId, type, id, season ?? -1, episode ?? -1);
    if (!queued) return { queued: 0, failed: [], waiting: [], pending: 0 };
    const r = await writeback.flush({ userId, budgetMs: WRITEBACK_WAIT_MS });
    return { queued, failed: r.failed, waiting: r.waiting ?? [], pending: r.pending, slow: !!r.slow };
  }

  async function set({ userId, type, id, season, episode, watched = true, at }) {
    let when = Date.now();
    if (at) {
      when = Date.parse(at);
      if (!Number.isFinite(when)) throw httpError(400, t('Invalid date'));
    }
    const hasSeason = season != null;
    const hasEpisode = hasSeason && episode != null;

    if (!watched) {
      tx(db, () => {
        if (type === 'movie') {
          delOne.run(userId, 'movie', id, 0, 0);
          delProgAll.run(userId, 'movie', id);
        } else if (hasEpisode) {
          delOne.run(userId, 'tv', id, season, episode);
          delProgOne.run(userId, 'tv', id, season, episode);
        } else if (hasSeason) {
          delSeason.run(userId, id, season);
          delProgSeason.run(userId, id, season);
        } else {
          delAll.run(userId, 'tv', id);
          delProgAll.run(userId, 'tv', id);
        }
      });
    } else {
      await tmdb.ensureTitle(type, id); // keeps title and poster for the library
      if (type === 'movie') {
        tx(db, () => {
          insert.run(userId, 'movie', id, 0, 0, when, 'manual');
          delProgAll.run(userId, 'movie', id);
        });
      } else if (hasEpisode) {
        tx(db, () => {
          insert.run(userId, 'tv', id, season, episode, when, 'manual');
          delProgOne.run(userId, 'tv', id, season, episode);
        });
      } else {
        const eps = await airedEpisodes(id, hasSeason ? season : undefined);
        tx(db, () => {
          for (const [s, e] of eps) {
            insert.run(userId, 'tv', id, s, e, when, 'manual');
            delProgOne.run(userId, 'tv', id, s, e);
          }
        });
      }
    }
    const wb = await push(userId, type, id, hasSeason ? season : -1, hasEpisode ? episode : -1);
    return { state: queries.getState(userId, type, id), writeback: wb };
  }

  // Sets the resume point ("left off at"). An empty or 0 positionMs wipes it.
  async function setProgress({ userId, type, id, season, episode, positionMs, durationMs }) {
    const s = type === 'tv' ? season : 0;
    const e = type === 'tv' ? episode : 0;
    if (type === 'tv' && !(s > 0 && e > 0)) throw httpError(400, t('Give the season and the episode'));
    const pos = Math.max(0, Math.round(Number(positionMs) || 0));
    const watchedNow = db
      .prepare('SELECT 1 FROM watched WHERE user_id = ? AND type = ? AND tmdb_id = ? AND season = ? AND episode = ?')
      .get(userId, type, id, s, e);
    if (watchedNow && pos > 0) throw httpError(409, t('This is already marked as watched. Mark it as unwatched first.'));
    await tmdb.ensureTitle(type, id);
    const known = db
      .prepare('SELECT 1 FROM progress WHERE user_id = ? AND type = ? AND tmdb_id = ? AND season = ? AND episode = ?')
      .get(userId, type, id, s, e);
    if (pos > 0) {
      db.prepare(
        `INSERT INTO progress(user_id, type, tmdb_id, season, episode, position_ms, duration_ms, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, type, tmdb_id, season, episode) DO UPDATE SET
           position_ms = excluded.position_ms, duration_ms = COALESCE(excluded.duration_ms, progress.duration_ms), updated_at = excluded.updated_at`,
      ).run(userId, type, id, s, e, pos, durationMs ? Math.round(durationMs) : null, Date.now());
    } else if (known) {
      // Leave at zero until Plex and Jellyfin have been wiped too; after that the queue cleans it up.
      db.prepare(
        'UPDATE progress SET position_ms = 0, updated_at = ? WHERE user_id = ? AND type = ? AND tmdb_id = ? AND season = ? AND episode = ?',
      ).run(Date.now(), userId, type, id, s, e);
    }
    const wb = await push(userId, type, id, type === 'tv' ? s : -1, type === 'tv' ? e : -1);
    return { state: queries.getState(userId, type, id), writeback: wb };
  }

  return { set, setProgress };
}
