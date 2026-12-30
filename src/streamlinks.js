import { streamerFor } from './sources.js';
import { t } from './i18n.js';

// The address of a movie, series or episode in the app of a streaming service ("Watch" then opens that page right away).
//
// TMDB only says on which service a title is, not where. For that we use the Streaming Availability API (Movie of the Night, through
// RapidAPI; free subscription with 100 requests per day). A key is optional: without a key, or if the service does not answer, the
// streaming app simply opens on its start page, as before.
//
// Per title and country we make one request and remember the answer for a day, so that the next episode of the same series costs nothing
// extra either.

const MIN = 60e3;
const HOUR = 60 * MIN;

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\+/g, 'plus').replace(/[^a-z0-9]/g, '');

// Same service? "Disney Plus" (TMDB) and "Disney+" (here), "Amazon Prime Video" and "Prime Video".
function sameService(a, b) {
  if (!a || !b) return false;
  const sa = streamerFor(a);
  if (sa && sa === streamerFor(b)) return true;
  return norm(a) === norm(b);
}

// Subscription comes before renting and buying: that is what you can watch at no extra cost.
const TYPE_RANK = { subscription: 0, free: 1, addon: 2, rent: 3, buy: 4 };

// Services that TMDB does not know for a title (NPO Start, for instance) are only added when you can watch there without paying extra for
// this one title. Renting and buying are what TMDB already has, and "addon" is a channel inside another service.
const EXTRA_KIND = { subscription: 'flatrate', free: 'free' };

// Only https, without spaces: this address is passed on to an app or the browser.
const safe = (u) => typeof u === 'string' && /^https:\/\/[^\s]+$/.test(u);

function best(options, providerName) {
  const hits = (Array.isArray(options) ? options : [])
    .filter((o) => safe(o?.link) && (sameService(o.service?.name, providerName) || sameService(o.service?.id, providerName)))
    .sort((a, b) => (TYPE_RANK[a.type] ?? 9) - (TYPE_RANK[b.type] ?? 9));
  return hits[0] || null;
}

// The real response is big (images, all subtitles and audio languages per option, and for a series also per episode). We only keep what we
// need: service, kind and address, for the requested country.
const slimOptions = (list) => (Array.isArray(list)
  ? list.map((o) => ({ service: { id: o?.service?.id, name: o?.service?.name }, type: o?.type, link: o?.link }))
  : []);

function slim(data, country) {
  if (!data || typeof data !== 'object') return null;
  const options = (x) => ({ [country]: slimOptions(x?.streamingOptions?.[country]) });
  return {
    streamingOptions: options(data),
    seasons: Array.isArray(data.seasons)
      ? data.seasons.map((s) => ({
        streamingOptions: options(s),
        episodes: Array.isArray(s?.episodes) ? s.episodes.map((e) => ({ title: e?.title, streamingOptions: options(e) })) : undefined,
      }))
      : undefined,
  };
}

const fail = (message, status) => Object.assign(new Error(message), { status });

export function createStreamLinks({ cfg, enabled }) {
  const cache = new Map(); // key -> { until, value }
  const catalogs = new Map(); // country -> its services at Streaming Availability

  async function request(path) {
    const base = cfg.streamlinks.base;
    let res;
    try {
      res = await fetch(`${base}${path}`, {
        headers: { 'X-RapidAPI-Key': cfg.streamlinks.key, 'X-RapidAPI-Host': new URL(base).host, Accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      });
    } catch (e) {
      throw fail(e.name === 'TimeoutError' ? t('does not respond in time') : t('unreachable'));
    }
    if (res.status === 401 || res.status === 403) {
      // What RapidAPI itself says, so that you see whether the key is unknown or the subscription is missing.
      let said = '';
      try {
        const text = await res.text();
        try {
          const j = JSON.parse(text);
          said = String(j.message || j.error || '');
        } catch {
          said = text;
        }
      } catch { /* no explanation available */ }
      said = said.replace(/\s+/g, ' ').trim().slice(0, 140);
      const hint = /not subscribed/i.test(said)
        ? t('you are not subscribed to Streaming Availability at RapidAPI: choose Subscribe on the free plan, with the same application as this key')
        : /invalid api key|unauthori[sz]ed/i.test(said)
          ? t('RapidAPI does not recognise this key: copy it again, completely, from the very beginning')
          : t('check the key and the subscription at RapidAPI');
      const key = cfg.streamlinks.key;
      // A RapidAPI key always has the form <hex>msh<...>p1<...>jsn<...> (usually 50 characters).
      const looksRight = /^[0-9a-f]{10}msh[0-9a-z]+p1[0-9a-z]+jsn[0-9a-z]+$/i.test(key);
      const len = looksRight ? '' : t(' The key in {app} has {length} characters and does not look like a RapidAPI key: those always contain "msh", "p1" and "jsn" and usually have 50 characters. A character was probably copied wrongly or cut off.', { length: key.length });
      throw fail(t('access refused (HTTP {status}{said}): {hint}.{len}', { status: res.status, said: said ? t(', RapidAPI says: "{said}"', { said }) : '', hint, len }), 403);
    }
    if (res.status === 429) throw fail(t("today's free number of requests is used up"), 429);
    if (res.status === 404) return null; // title unknown
    if (!res.ok) throw fail(t('unexpected response (HTTP {status})', { status: res.status }), res.status);
    return res.json();
  }

  // A title that the service does not know under the TMDB number (a documentary that NPO Start has as a series, say) can still be known
  // under its name. We only accept the same name (or original name) and, when both sides know it, the same year (one year of difference
  // is fine). Anything else is no match: better no address than the wrong one.
  async function byTitle({ title, original, year }, country) {
    const names = [title, original].map(norm).filter(Boolean);
    if (!title || !names.length) return null;
    let list;
    try {
      list = await request(`/shows/search/title?title=${encodeURIComponent(title)}&country=${country}&show_type=all`);
    } catch (e) {
      if (e.status === 429) throw e;
      return null; // a search that does not work is only a pity
    }
    return (Array.isArray(list) ? list : []).find((s) => {
      if (!names.includes(norm(s?.title)) && !names.includes(norm(s?.originalTitle))) return false;
      const y = Number(s?.releaseYear ?? s?.firstAirYear);
      return !year || !y || Math.abs(y - year) <= 1;
    }) || null;
  }

  // The whole response for a title in one country, remembered for a day (a failed request shorter).
  async function show(type, id, country, meta) {
    const key = `${type}/${id}/${country}`;
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) {
      if (hit.error) throw hit.error;
      return hit.value;
    }
    try {
      // For a series we also ask for the seasons and episodes. If the service refuses that parameter, we try once more without: opening the
      // series itself is better than nothing.
      const path = `/shows/${type === 'tv' ? 'tv' : 'movie'}/${id}?country=${country}`;
      let raw;
      if (type === 'tv') {
        try {
          raw = await request(`${path}&series_granularity=episode`);
        } catch (e) {
          if (e.status !== 400 && e.status !== 422) throw e;
          raw = await request(path);
        }
      } else {
        raw = await request(path);
      }
      if (!raw && meta) raw = await byTitle(meta, country);
      const value = slim(raw, country);
      cache.set(key, { value, until: Date.now() + 24 * HOUR });
      if (cache.size > 300) cache.delete(cache.keys().next().value);
      return value;
    } catch (e) {
      cache.set(key, { error: e, until: Date.now() + 2 * MIN });
      throw e;
    }
  }

  // The API gives no season or episode number, only a list in order. We only trust that order if the count matches TMDB, or (for episodes)
  // if the title matches. Otherwise do not guess: better to open the series than the wrong episode.
  function pick(data, { season, episode, seasonNumbers, episodes }) {
    const seasons = Array.isArray(data.seasons) ? data.seasons : [];
    if (!seasonNumbers?.length || seasons.length !== seasonNumbers.length) return {};
    const s = seasons[seasonNumbers.indexOf(season)];
    if (!s) return {};
    const list = Array.isArray(s.episodes) ? s.episodes : [];
    let ep = null;
    if (list.length && episodes?.length) {
      if (list.length === episodes.length) {
        ep = list[episodes.findIndex((e) => e.episode_number === episode)] || null;
      } else {
        const name = episodes.find((e) => e.episode_number === episode)?.name;
        const same = name ? list.filter((e) => norm(e.title) === norm(name)) : [];
        if (same.length === 1) ep = same[0];
      }
    }
    return { season: s, episode: ep };
  }

  return {
    // For one country. Returns a function (name of the service) => { url, level } or null, or null if there is nothing. level: 'episode',
    // 'season' or 'show' (how precise the address is).
    async links({ type, id, region, season, episode, seasonNumbers, episodes, meta }) {
      if (!enabled.streamlinks) return null;
      const country = region.toLowerCase();
      const data = await show(type, id, country, meta);
      if (!data) return null;
      const levels = [];
      if (type === 'tv' && season) {
        const p = pick(data, { season, episode, seasonNumbers, episodes });
        if (p.episode) levels.push(['episode', p.episode.streamingOptions?.[country]]);
        if (p.season) levels.push(['season', p.season.streamingOptions?.[country]]);
      }
      levels.push(['show', data.streamingOptions?.[country]]);
      const find = (providerName) => {
        for (const [level, options] of levels) {
          const o = best(options, providerName);
          if (o) return { url: o.link, level };
        }
        return null;
      };
      // The services that carry the title here (the title itself, not an episode) and that are not among `known` (the names that TMDB gave):
      // [{ id, name, kinds: ['free', 'flatrate'], url }]. One per service; the address of subscription comes before that of free.
      find.others = (known) => {
        const out = new Map();
        const ranked = (data.streamingOptions?.[country] || [])
          .filter((o) => safe(o?.link) && EXTRA_KIND[o.type] && o.service?.name)
          .sort((a, b) => TYPE_RANK[a.type] - TYPE_RANK[b.type]);
        for (const o of ranked) {
          if ((known || []).some((k) => sameService(k, o.service.name))) continue;
          const key = norm(o.service.name);
          const hit = out.get(key) || { id: String(o.service.id || key), name: o.service.name, kinds: [], url: o.link };
          if (!hit.kinds.includes(EXTRA_KIND[o.type])) hit.kinds.push(EXTRA_KIND[o.type]);
          out.set(key, hit);
        }
        return [...out.values()];
      };
      return find;
    },

    // What these services (names) added in a country lately, newest first: [{ type, id, service, at, season }]. Two requests: one for titles
    // and one for new seasons, plus one now and then for which services there are.
    async added(region, names) {
      const country = region.toLowerCase();
      const known = catalogs.get(country) || (await request(`/countries/${country}`))?.services || [];
      catalogs.set(country, known);
      const ids = known.filter((s) => names.some((n) => sameService(n, s.name))).map((s) => s.id);
      if (!ids.length) return [];
      const ask = (item) => request(`/changes?country=${country}&change_type=new&item_type=${item}&order_direction=desc&catalogs=${encodeURIComponent(ids.join(','))}`);
      const out = [];
      for (const r of await Promise.all([ask('show'), ask('season')])) {
        for (const c of r?.changes || []) {
          const m = /^(movie|tv)\/(\d{1,9})$/.exec(r.shows?.[c.showId]?.tmdbId || '');
          if (!m || !EXTRA_KIND[c.streamingOptionType]) continue; // unknown at TMDB, or to rent or buy
          out.push({ type: m[1], id: Number(m[2]), service: c.service?.name || null, at: (c.timestamp || 0) * 1000 || null, season: c.itemType === 'season' ? c.season ?? null : null });
        }
      }
      return out.sort((a, b) => (b.at || 0) - (a.at || 0));
    },

    // A trial request for the "Test connection" button.
    async ping() {
      const data = await request('/shows/movie/603?country=us');
      const n = Object.values(data?.streamingOptions || {}).reduce((tt, a) => tt + (Array.isArray(a) ? a.length : 0), 0);
      return { found: !!data, options: n };
    },

    reset() {
      cache.clear();
      catalogs.clear();
    },
  };
}
