import { http } from './http.js';
import { t } from './i18n.js';

// Additional sources next to TMDB, only for the detail page:
//   OMDb ratings from IMDb, Rotten Tomatoes and Metacritic (free key, 1000 requests a day)
//   TVmaze broadcast time and channel of the next episode of a series (no key needed)
// ⏎ Both are extras: if they do not answer, only that line is missing. The answers are kept in the same cache as TMDB, so a title you open
// again costs nothing.

const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const fail = (message, status) => Object.assign(new Error(message), { status });
const num = (v) => {
  const n = parseFloat(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const IMDB = /^tt\d{5,10}$/;

export function createExtras({ db, cfg }) {
  const getCache = db.prepare('SELECT value, expires FROM cache WHERE key = ?');
  const putCache = db.prepare(
    'INSERT INTO cache(key, value, expires) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires',
  );
  const failed = new Map(); // key -> { until, error }: after an error, do not try again for a few minutes

  async function cached(key, ttl, fn) {
    const now = Date.now();
    const row = getCache.get(key);
    if (row && row.expires > now) return JSON.parse(row.value);
    const f = failed.get(key);
    if (f && f.until > now) throw f.error;
    try {
      const value = await fn();
      putCache.run(key, JSON.stringify(value), now + ttl);
      return value;
    } catch (e) {
      if (row) return JSON.parse(row.value); // expired, but better than nothing
      failed.set(key, { until: now + 2 * MIN, error: e });
      if (failed.size > 200) failed.delete(failed.keys().next().value);
      throw e;
    }
  }

  /* ---- OMDb ---- */

  async function omdbCall(imdb) {
    const u = new URL(`${cfg.omdb.base}/`);
    u.searchParams.set('apikey', cfg.omdb.key);
    u.searchParams.set('i', imdb);
    let data;
    try {
      data = await http(u.toString(), { timeout: 8000 });
    } catch (e) {
      data = e.data;
      if (!data || typeof data !== 'object') throw e;
    }
    if (data?.Response === 'False') {
      const msg = String(data.Error || '');
      if (/invalid api key|no api key/i.test(msg)) throw fail(t('OMDb refuses the key. Check it under Settings, Connections.'), 401);
      if (/limit/i.test(msg)) throw fail(t("today's free number of requests at OMDb is used up"), 429);
      return null; // unknown title
    }
    return data;
  }

  function parseRatings(data) {
    if (!data) return null;
    const imdb = num(data.imdbRating);
    const rtText = (Array.isArray(data.Ratings) ? data.Ratings : []).find((r) => r?.Source === 'Rotten Tomatoes')?.Value;
    const rt = parseInt(rtText, 10);
    const meta = num(data.Metascore);
    const out = {
      imdb: imdb != null ? { score: imdb, votes: parseInt(String(data.imdbVotes || '').replace(/\D/g, ''), 10) || null } : null,
      rotten_tomatoes: Number.isFinite(rt) ? rt : null,
      metacritic: meta,
    };
    return out.imdb || out.rotten_tomatoes != null || out.metacritic != null ? out : null;
  }

  /* ---- TVmaze ---- */

  async function tvmazeShow(d) {
    const lookups = [];
    if (IMDB.test(d.imdb_id || '')) lookups.push(`imdb=${d.imdb_id}`);
    if (d.tvdb_id) lookups.push(`thetvdb=${Number(d.tvdb_id)}`);
    for (const q of lookups) {
      try {
        const s = await http(`${cfg.tvmaze.base}/lookup/shows?${q}`, { timeout: 8000 }); // TVmaze refers to the series
        if (s?.id) return s;
      } catch (e) {
        if (e.status !== 404) throw e;
      }
    }
    return null;
  }

  async function tvmaze(d) {
    const found = await tvmazeShow(d);
    if (!found) return null;
    const s = await http(`${cfg.tvmaze.base}/shows/${Number(found.id)}?embed=nextepisode`, { timeout: 8000 });
    const n = s?._embedded?.nextepisode;
    const at = Number.isFinite(Date.parse(n?.airstamp || '')) ? new Date(n.airstamp).toISOString() : null;
    return {
      network: s.network?.name || s.webChannel?.name || null,
      next: n && Number.isInteger(n.season) && Number.isInteger(n.number)
        ? { season: n.season, episode: n.number, name: n.name || '', at, has_time: !!n.airtime && !!at }
        : null,
    };
  }

  return {
    // Forget reported errors, for example after a new key.
    reset: () => failed.clear(),

    // Checks the OMDb key with a known movie.
    async pingOmdb() {
      const data = await omdbCall('tt0133093');
      return parseRatings(data);
    },

    // Everything the detail page shows extra. Never throws an error: what does not work is missing, with a short explanation in notes.
    async forTitle(type, d) {
      const out = { ratings: null, airtime: null, notes: [] };
      const jobs = [];
      if (cfg.omdb.key && IMDB.test(d.imdb_id || '')) {
        jobs.push(
          cached(`omdb:${d.imdb_id}`, 7 * DAY, async () => parseRatings(await omdbCall(d.imdb_id)))
            .then((r) => { out.ratings = r; })
            .catch((e) => { out.notes.push(t('OMDb: {message}', { message: e.message })); }),
        );
      }
      if (type === 'tv' && cfg.tvmaze.on) {
        jobs.push(
          cached(`tvmaze:${d.tmdb_id}`, 6 * HOUR, () => tvmaze(d))
            .then((r) => { out.airtime = r; })
            .catch(() => { /* only an extra: without TVmaze the date from TMDB stays */ }),
        );
      }
      await Promise.all(jobs);
      return out;
    },
  };
}
