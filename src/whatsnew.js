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
const MAX_MAIN = 15;
const MAX_MORE = 40;
const ENOUGH = 10; // a service with fewer titles than this is not worth a button
// Services without an app of their own in STREAMERS that belong to the well-known ones. Every other service that TMDB knows here comes after
// them, as long as you can watch there without paying per title.
const ALSO = [/^apple tv( ?\+| plus)?$/i, /^mubi$/i, /^discovery/i];

export function createWhatsNew({ tmdb, streamlinks, enabled }) {
  const region = REGIONS[0];
  const cache = new Map(); // which services -> { until, items }

  // The services: [{ key, name, logo, ids, main }]. ids = the numbers at TMDB (a service often has several: with ads, for kids). main = one of
  // the well-known ones; whether the others are a shop still has to be looked up.
  async function known() {
    const lists = await Promise.all(['movie', 'tv'].map((kind) => tmdb.providers(kind, region)));
    const out = new Map();
    for (const p of lists.flat().sort((a, b) => a.priority - b.priority)) {
      if (/channel|store/i.test(p.name)) continue; // a channel inside another service, or a shop
      const s = streamerFor(p.name);
      const main = s ? !s.movies && !/^youtube/i.test(p.name) : ALSO.some((re) => re.test(p.name));
      const key = String(s ? s.packages[0] : p.name.toLowerCase());
      const hit = out.get(key);
      if (hit) hit.ids.add(p.id);
      else out.set(key, { key: String(p.id), name: s?.name || p.name, logo: p.logo, ids: new Set([p.id]), main });
    }
    const all = [...out.values()];
    return { main: all.filter((s) => s.main).slice(0, MAX_MAIN), others: all.filter((s) => !s.main).slice(0, 2 * MAX_MORE) };
  }

  // The ones you can choose: the well-known ones first, then every other one with enough to watch. TMDB is asked about those once a week.
  async function services() {
    const { main, others } = await known();
    const counts = await pool(others, 6, async (s) => {
      const n = await Promise.all(['movie', 'tv'].map((kind) => tmdb.countAt(kind, region, [...s.ids].join('|')).catch(() => 0)));
      return { s, n: n[0] + n[1] };
    });
    return [...main, ...counts.filter((x) => x?.n >= ENOUGH).map((x) => x.s).slice(0, MAX_MORE)];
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
    services: async () => (await services()).map(({ ids, main, ...s }) => s),

    // which = the key of one service, or empty for the well-known ones together. page starts at 1. What was really added is one list that
    // ends; after that come the newest titles that the service has, so that you can always go on.
    async list(which, page) {
      const { main, others } = await known();
      const chosen = which ? [...main, ...others].filter((s) => s.key === which) : main;
      let before = []; // what was on the pages before those of TMDB
      if (!chosen.length) throw httpError(404, t('This streaming service is not known here'));
      if (enabled.streamlinks) {
        let hit = cache.get(which);
        if (!hit || hit.until < Date.now()) {
          // Every question counts towards the free number per day, so the answer is kept for a day (a failure an hour).
          hit = await added(chosen).then((items) => ({ until: Date.now() + 24 * HOUR, items }), () => ({ until: Date.now() + HOUR, items: [] }));
          cache.set(which, hit);
        }
        if (hit.items.length > (page - 1) * PER_PAGE) return { exact: true, items: hit.items.slice((page - 1) * PER_PAGE, page * PER_PAGE), more: true };
        before = hit.items;
        page -= Math.ceil(before.length / PER_PAGE);
      }
      const ids = chosen.flatMap((s) => [...s.ids]);
      const [movies, shows] = await Promise.all(['movie', 'tv'].map((kind) => tmdb.newestAt(kind, region, ids, page)));
      const had = new Set(before.map((x) => `${x.type}:${x.tmdb_id}`));
      const items = [...movies, ...shows].filter((x) => !had.has(`${x.type}:${x.tmdb_id}`)).sort((a, b) => String(b.date).localeCompare(String(a.date))).map(({ date, ...x }) => ({ ...x, fresh: { service: null, at: Date.parse(date) || null } }));
      return { exact: false, items, more: movies.length + shows.length > 0 };
    },
    reset: () => cache.clear(),
  };
}
