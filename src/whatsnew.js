import { httpError, pool } from './http.js';
import { REGIONS } from './config.js';
import { streamerFor } from './sources.js';
import { t } from './i18n.js';

// What is new at a streaming service (Discover, New on streaming), for the first country of REGIONS.
//
//  - With a key for Streaming Availability: what the service really added, with the date, also new seasons (exact = true).
//  - Without a key, or when that does not answer: TMDB only knows what a service has, not since when. Then the newest titles that the service
//    has, by the date they came out (exact = false). The website says which of the two it is.

const HOUR = 3600e3;
const PER_PAGE = 24;
const MAX_SERVICES = 15;
// Services without an app of their own in STREAMERS that are worth a button as well. Shops (rent and buy only) are not here.
const ALSO = [/^apple tv( ?\+| plus)?$/i, /^mubi$/i, /^discovery/i];

export function createWhatsNew({ tmdb, streamlinks, enabled }) {
  const region = REGIONS[0];
  const cache = new Map(); // which services -> { until, items }

  // The services you can choose: [{ key, name, logo, ids }]. ids = the numbers at TMDB (a service often has several: with ads, for kids).
  async function services() {
    const lists = await Promise.all(['movie', 'tv'].map((kind) => tmdb.providers(kind, region)));
    const out = new Map();
    for (const p of lists.flat().sort((a, b) => a.priority - b.priority)) {
      if (/channel|store/i.test(p.name)) continue; // a channel inside another service, or a shop
      const s = streamerFor(p.name);
      if (s ? s.movies || /^youtube/i.test(p.name) : !ALSO.some((re) => re.test(p.name))) continue;
      const key = String(s ? s.packages[0] : p.name.toLowerCase());
      const hit = out.get(key);
      if (hit) hit.ids.add(p.id);
      else out.set(key, { key: String(p.id), name: s?.name || p.name, logo: p.logo, ids: new Set([p.id]) });
    }
    return [...out.values()].slice(0, MAX_SERVICES);
  }

  // From the changes at Streaming Availability to our own items. The numbers of TMDB are in there; the poster comes from TMDB.
  async function added(chosen) {
    const changes = await streamlinks.added(region, chosen.map((s) => s.name));
    const first = new Map();
    for (const c of changes) {
      const key = `${c.type}:${c.id}`;
      if (!first.has(key)) first.set(key, c); // newest first, so this is the latest news about this title
    }
    const got = await pool([...first.values()], 6, async (c) => ({ ...await tmdb.brief(c.type, c.id), fresh: { service: c.service, at: c.at, season: c.season } }));
    return got.filter((x) => x?.tmdb_id);
  }

  return {
    services: async () => (await services()).map(({ ids, ...s }) => s),

    // which = the key of one service, or empty for all of them. page starts at 1.
    async list(which, page) {
      const all = await services();
      const chosen = which ? all.filter((s) => s.key === which) : all;
      if (!chosen.length) throw httpError(404, t('This streaming service is not known here'));
      if (enabled.streamlinks) {
        let hit = cache.get(which);
        if (!hit || hit.until < Date.now()) {
          // Every question counts towards the free number per day, so the answer is kept for a day (a failure an hour).
          hit = await added(chosen).then((items) => ({ until: Date.now() + 24 * HOUR, items }), () => ({ until: Date.now() + HOUR, items: [] }));
          cache.set(which, hit);
        }
        if (hit.items.length) return { exact: true, items: hit.items.slice((page - 1) * PER_PAGE, page * PER_PAGE), more: hit.items.length > page * PER_PAGE };
      }
      const ids = chosen.flatMap((s) => [...s.ids]);
      const [movies, shows] = await Promise.all(['movie', 'tv'].map((kind) => tmdb.newestAt(kind, region, ids, page)));
      const items = [...movies, ...shows].sort((a, b) => String(b.date).localeCompare(String(a.date))).map(({ date, ...x }) => ({ ...x, fresh: { service: null, at: Date.parse(date) || null } }));
      return { exact: false, items, more: movies.length + shows.length > 0 };
    },
    reset: () => cache.clear(),
  };
}
