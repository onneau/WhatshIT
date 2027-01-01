import { http, sleep } from './http.js';
import { REGIONS, CINEMA_REGION, DEFAULT_TMDB_LANGUAGE } from './config.js';
import { PROVIDER_KINDS, storeExtras } from './releases.js';
import { t } from './i18n.js';

const H = 3600e3;
const D = 24 * H;

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]/gu, '');

const year = (d) => (d ? parseInt(String(d).slice(0, 4), 10) || null : null);

// Streaming services per country, only for NL, UK (GB) and US. No service is skipped.
function pickProviders(d) {
  const results = d['watch/providers']?.results || {};
  const out = {};
  for (const region of REGIONS) {
    const x = results[region];
    if (!x) continue;
    out[region] = { link: x.link || null };
    for (const kind of PROVIDER_KINDS) {
      out[region][kind] = (x[kind] || []).map((p) => ({
        id: p.provider_id,
        name: p.provider_name,
        logo: p.logo_path || null,
        priority: p.display_priority ?? 999,
      }));
    }
  }
  return out;
}

// Release dates of movies: cinema (type 2 and 3) and digital (type 4), per country, the earliest date per kind.
function pickReleases(d) {
  const out = [];
  for (const entry of d.release_dates?.results || []) {
    if (!REGIONS.includes(entry.iso_3166_1)) continue;
    const best = {};
    for (const r of entry.release_dates || []) {
      const kind = r.type === 4 ? 'digital' : r.type === 2 || r.type === 3 ? 'cinema' : null;
      const date = String(r.release_date || '').slice(0, 10);
      if (!kind || !date) continue;
      if (kind === 'cinema' && entry.iso_3166_1 !== CINEMA_REGION) continue;
      if (!best[kind] || date < best[kind]) best[kind] = date;
    }
    for (const [kind, date] of Object.entries(best)) out.push({ region: entry.iso_3166_1, kind, date });
  }
  return out;
}

// The lead actors: name, role and photo (path at TMDB), in credit order.
function pickCast(d, limit = 12) {
  return (d.credits?.cast || [])
    .filter((c) => c && c.id && c.name)
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    .slice(0, limit)
    .map((c) => ({ id: c.id, name: c.name, character: c.character || '', photo: c.profile_path || null }));
}

// Languages in which a trailer may be: besides our own and English the one that the title was made in. TMDB only gives the languages that you
// ask for, and we do not know that one beforehand, so we ask for the common ones and leave out the dubbed versions ourselves.
const VIDEO_LANGS = ['de', 'fr', 'es', 'it', 'pt', 'da', 'sv', 'no', 'fi', 'is', 'pl', 'cs', 'hu', 'tr', 'ru', 'uk', 'el', 'he', 'ar', 'hi', 'ta', 'te', 'ja', 'ko', 'zh', 'cn', 'th', 'id']; // i18n-ignore

// The best YouTube video for a title: preferably a trailer, in the language of the titles, in English or in its own language, then a teaser.
function pickTrailer(d, lang = 'nl') {
  const list = (d.videos?.results || []).filter(
    (v) => [lang, 'en', d.original_language, null, undefined, ''].includes(v.iso_639_1) && v.site === 'YouTube' && /^[\w-]{6,20}$/.test(v.key || '') && (v.type === 'Trailer' || v.type === 'Teaser'),
  );
  const rank = (v) => (v.type === 'Trailer' ? 0 : 10) + (v.iso_639_1 === lang ? 0 : v.iso_639_1 === 'en' ? 1 : 2) + (v.official ? 0 : 0.5);
  list.sort((a, b) => rank(a) - rank(b) || String(b.published_at || '').localeCompare(String(a.published_at || '')));
  const v = list[0];
  return v
    ? { key: v.key, name: v.name || '', type: v.type, lang: v.iso_639_1 || null, url: `https://www.youtube.com/watch?v=${v.key}` }
    : null;
}

const episodeRef = (e) =>
  e ? { season: e.season_number, episode: e.episode_number, air_date: e.air_date || null, name: e.name || '' } : null;

export function normalize(raw, typeHint) {
  const type = raw.media_type || typeHint;
  if (type !== 'movie' && type !== 'tv') return null;
  if (!raw.id) return null;
  return {
    type,
    tmdb_id: raw.id,
    title: raw.title || raw.name || '',
    original_title: raw.original_title || raw.original_name || '',
    year: year(raw.release_date || raw.first_air_date),
    overview: raw.overview || '',
    poster: raw.poster_path || null,
    backdrop: raw.backdrop_path || null,
    rating: raw.vote_average ? Math.round(raw.vote_average * 10) / 10 : null,
    lang: raw.original_language || null, // the language it was made in
  };
}

// Number of episodes that have already aired (without specials).
function airedEpisodes(d) {
  const last = d.last_episode_to_air;
  const seasons = (d.seasons || []).filter((s) => s.season_number > 0);
  if (!last) return 0;
  if (last.season_number > 0) {
    let n = last.episode_number || 0;
    for (const s of seasons) if (s.season_number < last.season_number) n += s.episode_count || 0;
    return n;
  }
  const today = new Date().toISOString().slice(0, 10);
  return seasons.filter((s) => s.air_date && s.air_date <= today).reduce((a, s) => a + (s.episode_count || 0), 0);
}

function normalizeDetails(d, type, lang = 'nl') {
  const base = normalize(d, type);
  if (!base) return null;
  const isTv = type === 'tv';
  return {
    ...base,
    status: d.status || null,
    tagline: d.tagline || '',
    genres: (d.genres || []).map((g) => g.name),
    runtime: isTv ? (d.episode_run_time?.[0] ?? null) : (d.runtime ?? null),
    tvdb_id: d.external_ids?.tvdb_id ?? null,
    imdb_id: d.external_ids?.imdb_id || d.imdb_id || null,
    total_episodes: isTv ? airedEpisodes(d) : null,
    total_seasons: isTv ? (d.number_of_seasons ?? null) : null,
    next_air_date: isTv ? d.next_episode_to_air?.air_date || null : null,
    release_date: isTv ? null : d.release_date || null,
    collection: !isTv && d.belongs_to_collection?.id ? { id: d.belongs_to_collection.id, name: d.belongs_to_collection.name || '', poster: d.belongs_to_collection.poster_path || null } : null,
    networks: isTv ? (d.networks || []).map((n) => n.name).filter(Boolean) : [],
    providers: pickProviders(d),
    trailer: pickTrailer(d, lang),
    cast: pickCast(d),
    overview_lang: null,
    release_dates: isTv ? [] : pickReleases(d),
    next_episode: isTv ? episodeRef(d.next_episode_to_air) : null,
    last_episode: isTv ? episodeRef(d.last_episode_to_air) : null,
    seasons: isTv
      ? (d.seasons || []).map((s) => ({
          number: s.season_number,
          name: s.name,
          episode_count: s.episode_count,
          air_date: s.air_date || null,
        }))
      : null,
  };
}

export function createTmdb({ cfg, db }) {
  const getCache = db.prepare('SELECT value, expires FROM cache WHERE key = ?');
  const putCache = db.prepare(
    'INSERT INTO cache(key, value, expires) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires',
  );
  const upsertTitle = db.prepare(`
    INSERT INTO titles(type, tmdb_id, title, original_title, year, overview, poster, backdrop, rating, status,
                       total_episodes, total_seasons, tvdb_id, imdb_id, runtime, genres, updated_at, collection_id, collection_name, collection_poster)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(type, tmdb_id) DO UPDATE SET
      title = excluded.title, original_title = excluded.original_title, year = excluded.year,
      overview = excluded.overview, poster = excluded.poster, backdrop = excluded.backdrop,
      rating = excluded.rating, status = excluded.status, total_episodes = excluded.total_episodes,
      total_seasons = excluded.total_seasons, tvdb_id = excluded.tvdb_id, imdb_id = excluded.imdb_id,
      runtime = excluded.runtime, genres = excluded.genres, updated_at = excluded.updated_at, collection_id = excluded.collection_id,
      collection_name = excluded.collection_name, collection_poster = excluded.collection_poster`);

  const inflight = new Map();
  // The key can be changed in the app, so with every request we look again at whether it is a long (bearer) or a short key.
  async function request(path, params) {
    const bearer = cfg.key.length > 40;
    const q = new URLSearchParams({ language: cfg.language, ...params });
    if (!bearer) q.set('api_key', cfg.key);
    const opts = { headers: bearer ? { Authorization: `Bearer ${cfg.key}` } : {}, timeout: 15000 };
    try {
      return await http(`${cfg.base}${path}?${q}`, opts);
    } catch (e) {
      if (e.status === 429) {
        await sleep(1500);
        return http(`${cfg.base}${path}?${q}`, opts);
      }
      throw e;
    }
  }

  // Cached call. On an error an expired cache row is still used.
  async function api(path, params = {}, ttl = D) {
    if (!cfg.key) {
      const e = new Error(t('TMDB_API_KEY is missing in the settings'));
      e.status = 503;
      throw e;
    }
    const id = `${path}?${Object.entries({ language: cfg.language, ...params })
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('&')}`;
    const row = getCache.get(id);
    const now = Date.now();
    if (row && row.expires > now) return JSON.parse(row.value);
    if (inflight.has(id)) return inflight.get(id);
    const p = (async () => {
      try {
        const data = await request(path, params);
        putCache.run(id, JSON.stringify(data), now + ttl);
        return data;
      } catch (e) {
        if (row) return JSON.parse(row.value);
        if (e.status === 401) {
          const err = new Error(t('TMDB refuses the API key (401). Check the key under Settings.'));
          err.status = 503;
          throw err;
        }
        throw e;
      } finally {
        inflight.delete(id);
      }
    })();
    inflight.set(id, p);
    return p;
  }

  const list = (r, hint) => (r?.results || []).map((x) => normalize(x, hint)).filter(Boolean);

  const lang2 = () => String(cfg.language || DEFAULT_TMDB_LANGUAGE).slice(0, 2).toLowerCase();

  async function details(type, id) {
    const append = type === 'movie' ? 'external_ids,watch/providers,release_dates,videos,credits' : 'external_ids,watch/providers,videos,credits';
    // Without include_video_language TMDB only gives videos in the language of the titles.
    const params = { append_to_response: append, include_video_language: [...new Set([lang2(), 'en', 'null', ...VIDEO_LANGS])].join(',') }; // i18n-ignore: taalcodes
    const d = await api(`/${type}/${id}`, params, 12 * H);
    const out = normalizeDetails({ ...d, id: d.id ?? id }, type, lang2());
    // No description in Dutch? Then the English one, with a label, instead of nothing.
    if (out && !out.overview && lang2() !== 'en') {
      try {
        const en = await api(`/${type}/${id}`, { language: 'en-US' }, 12 * H);
        if (en?.overview) Object.assign(out, { overview: en.overview, overview_lang: 'en' });
      } catch { /* the Dutch (empty) description stays */ }
    }
    return out;
  }

  return {
    // Asks the TMDB settings without cache; a small call to check the key.
    async ping() {
      if (!cfg.key) throw Object.assign(new Error(t('No key entered yet')), { status: 400 });
      await request('/configuration', {});
    },
    async search(query, page = 1) {
      const r = await api('/search/multi', { query, page, include_adult: 'false' }, H);
      return { results: list(r), page: r.page || 1, total_pages: r.total_pages || 1 };
    },
    // Only films or only series. Used for finding a title of your own server under its name.
    async searchKind(type, query) {
      try {
        return list(await api(`/search/${type}`, { query, include_adult: 'false' }, D), type).filter((x) => x.type === type);
      } catch (e) {
        if (e?.status === 404) return [];
        throw e;
      }
    },
    async discover(kind, page = 1) {
      if (kind === 'movies') return { results: list(await api('/movie/popular', { page }, 6 * H), 'movie') };
      if (kind === 'tv') return { results: list(await api('/tv/popular', { page }, 6 * H), 'tv') };
      return { results: list(await api('/trending/all/week', { page }, 6 * H)) };
    },
    // The genres of films or series, with the names in the language of the titles: [{ id, name }].
    async genres(kind) {
      return ((await api(`/genre/${kind}/list`, {}, 7 * D))?.genres || []).filter((g) => g.id && g.name);
    },
    // Everything that is out, the most popular first, by genre (one of these numbers, or all of them with `all`) and by the language they were made in (see suggest.js).
    // With keys (keyword numbers, one of them is enough) it is the theme of a suggestion.
    // No demands on score or number of votes: lesser-known titles and titles without a score count too. Only what still has to come out is left out.
    async suggest(kind, { genres = [], keys = [], all = false, lang = '', page = 1 }) {
      const r = await api(`/discover/${kind}`, {
        include_adult: 'false', sort_by: 'popularity.desc', page,
        [`${kind === 'movie' ? 'primary_release_date' : 'first_air_date'}.lte`]: new Date().toISOString().slice(0, 10),
        ...(genres.length ? { with_genres: genres.join(all ? ',' : '|') } : {}),
        ...(keys.length ? { with_keywords: keys.join('|') } : {}),
        ...(lang ? { with_original_language: lang === 'zh' ? 'zh|cn' : lang } : {}), // TMDB has a code of its own for Cantonese
      }, 12 * H);
      return { items: list(r, kind), more: page < Math.min(r?.total_pages || 1, 500) }; // TMDB itself stops at page 500
    },
    // The number of a keyword by its exact name (the first that fits), or null.
    async keywordId(name) {
      const r = await api('/search/keyword', { query: name }, 30 * D);
      return (r?.results || []).find((x) => String(x.name).toLowerCase() === name)?.id || null;
    },
    // Posters to choose from as a profile picture: what is trending, and what has the most votes ever (films, series, cartoons).
    async picks(group) {
      const withPoster = (items) => items.filter((x) => x.poster);
      if (group === 'trending') return withPoster(list(await api('/trending/all/week', {}, 6 * H)));
      if (group === 'films') return withPoster(list(await api('/discover/movie', { sort_by: 'vote_count.desc' }, D), 'movie'));
      if (group === 'series') return withPoster(list(await api('/discover/tv', { sort_by: 'vote_count.desc' }, D), 'tv'));
      if (group === 'cartoons') {
        // Genre 16 is animation. Films and series take turns, the best known first.
        const [m, s] = await Promise.all([
          api('/discover/movie', { with_genres: 16, sort_by: 'vote_count.desc' }, D),
          api('/discover/tv', { with_genres: 16, sort_by: 'vote_count.desc' }, D),
        ]);
        const a = withPoster(list(m, 'movie'));
        const b = withPoster(list(s, 'tv'));
        return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => [a[i], b[i]]).flat().filter(Boolean);
      }
      return [];
    },
    details,
    // The same title as the other kind: the series that goes with a film, or the film that goes with a series (a documentary that ran in
    // the cinema and on TV, say). Only with the same name (or original name) and at most one year apart; otherwise null.
    async counterpart(type, d) {
      const other = type === 'movie' ? 'tv' : 'movie';
      const names = [d.title, d.original_title].map(norm).filter(Boolean);
      if (!names.length || !d.year) return null;
      const r = await api(`/search/${other}`, { query: d.title || d.original_title, include_adult: 'false' }, D);
      return list(r, other)
        .filter((x) => x.type === other && x.year && Math.abs(x.year - d.year) <= 1 && [x.title, x.original_title].some((n) => names.includes(norm(n))))
        .sort((a, b) => Math.abs(a.year - d.year) - Math.abs(b.year - d.year))[0] || null;
    },
    async seasonEpisodes(id, n) {
      const r = await api(`/tv/${id}/season/${n}`, {}, 12 * H);
      const eps = r.episodes || [];
      // If the description is missing for aired episodes, we fill in with the English one.
      const today = new Date().toISOString().slice(0, 10);
      let en = null;
      if (lang2() !== 'en' && eps.some((e) => !e.overview && e.air_date && e.air_date <= today)) {
        en = await api(`/tv/${id}/season/${n}`, { language: 'en-US' }, 12 * H).catch(() => null);
      }
      return eps.map((e) => {
        const alt = en?.episodes?.find((x) => x.episode_number === e.episode_number)?.overview || '';
        return {
          episode_number: e.episode_number,
          name: e.name || '',
          air_date: e.air_date || null,
          overview: e.overview || alt || '',
          overview_lang: !e.overview && alt ? 'en' : null,
          runtime: e.runtime ?? null,
        };
      });
    },
    async findByTvdb(tvdbId) {
      const r = await api(`/find/${tvdbId}`, { external_source: 'tvdb_id' }, 30 * D);
      return r.tv_results?.[0]?.id ?? null;
    },
    async findByImdb(imdbId, type) {
      const r = await api(`/find/${imdbId}`, { external_source: 'imdb_id' }, 30 * D);
      return (type === 'movie' ? r.movie_results : r.tv_results)?.[0]?.id ?? null;
    },
    // Film collections at TMDB (all James Bond films). Films only: TMDB has nothing like it for series.
    async searchCollections(query) {
      const r = await api('/search/collection', { query, include_adult: 'false' }, D);
      return (r?.results || []).filter((c) => c.id && c.name).slice(0, 6).map((c) => ({ id: c.id, name: c.name, poster: c.poster_path || null }));
    },
    // Actors by name, with what they are best known for (so that you can tell two with the same name apart).
    async searchPeople(query) {
      const r = await api('/search/person', { query, include_adult: 'false' }, D);
      return (r?.results || []).filter((p) => p.id && p.name && p.known_for_department === 'Acting').slice(0, 6)
        .map((p) => ({ id: p.id, name: p.name, photo: p.profile_path || null, known_for: (p.known_for || []).map((x) => x.title || x.name).filter(Boolean).slice(0, 3) }));
    },
    // An actor and every film and series with them, the best known first. Talk shows, news and other appearances as themselves are left out.
    async person(id) {
      const p = await api(`/person/${id}`, { append_to_response: 'combined_credits' }, D);
      const roles = new Map();
      for (const c of p.combined_credits?.cast || []) {
        const x = normalize(c);
        if (!x || c.adult || (c.genre_ids || []).some((g) => g === 10763 || g === 10767) || /^(?:self|himself|herself|themselves)\b/i.test(c.character || '')) continue;
        const key = `${x.type}:${x.tmdb_id}`;
        const old = roles.get(key);
        if (old) { // two roles in the same title
          if (c.character && !old.role.includes(c.character)) old.role = old.role ? `${old.role} / ${c.character}` : c.character;
          continue;
        }
        // A guest in one or two episodes of a famous series is not what somebody is known for.
        const guest = x.type === 'tv' && c.episode_count > 0 && c.episode_count < 3;
        roles.set(key, { ...x, role: c.character || '', date: c.release_date || c.first_air_date || null, known: (c.vote_count || 0) * (guest ? 0.05 : 1) });
      }
      const items = [...roles.values()].sort((a, b) => b.known - a.known).map(({ known, ...x }) => x);
      return { id: p.id ?? id, name: p.name || '', photo: p.profile_path || null, birthday: p.birthday || null, deathday: p.deathday || null, birthplace: p.place_of_birth || null, items };
    },
    async collection(id) {
      const c = await api(`/collection/${id}`, {}, D);
      // In the order in which they came out; what has no date yet comes last.
      const parts = (c.parts || []).map((p) => ({ ...normalize(p, 'movie'), release_date: p.release_date || null })).filter((p) => p.type === 'movie');
      parts.sort((a, b) => String(a.release_date || '9999').localeCompare(String(b.release_date || '9999')) || a.tmdb_id - b.tmdb_id);
      return { id: c.id ?? id, name: c.name || '', overview: c.overview || '', poster: c.poster_path || null, backdrop: c.backdrop_path || null, parts };
    },
    // The streaming services of a country with their logos: [{ name, logo }].
    async providerLogos(kind, region) {
      const r = await api(`/watch/providers/${kind}`, { watch_region: region }, 7 * D);
      return (r?.results || []).filter((p) => p.provider_name && p.logo_path).map((p) => ({ name: p.provider_name, logo: p.logo_path }));
    },

    // The streaming services of a country: [{ id, name, logo, priority }], the best known first.
    async providers(kind, region) {
      const r = await api(`/watch/providers/${kind}`, { watch_region: region }, 7 * D);
      return (r?.results || []).filter((p) => p.provider_id && p.provider_name)
        .map((p) => ({ id: p.provider_id, name: p.provider_name, logo: p.logo_path || null, priority: p.display_priorities?.[region] ?? p.display_priority ?? 999 }));
    },
    // How many films or series a service has here without paying per title. A shop has none.
    async countAt(kind, region, id) {
      const r = await api(`/discover/${kind}`, { with_watch_providers: id, watch_region: region, with_watch_monetization_types: 'flatrate|free|ads' }, 7 * D);
      return r?.total_results ?? (r?.results || []).length;
    },
    // The newest titles that these services have in this country, by the date they came out. date = that date.
    async newestAt(kind, region, ids, page) {
      const field = kind === 'movie' ? 'primary_release_date' : 'first_air_date';
      const r = await api(`/discover/${kind}`, {
        with_watch_providers: ids.join('|'), watch_region: region, with_watch_monetization_types: 'flatrate|free|ads',
        sort_by: `${field}.desc`, [`${field}.lte`]: new Date().toISOString().slice(0, 10), page,
      }, 12 * H);
      return (r?.results || []).map((x) => ({ ...normalize(x, kind), date: x.release_date || x.first_air_date || '' })).filter((x) => x.tmdb_id);
    },
    // A title as it is in a list (poster, year), by its number.
    async brief(type, id) {
      const d = await details(type, id);
      return { type, tmdb_id: id, title: d.title, original_title: d.original_title, year: d.year, overview: d.overview, poster: d.poster, backdrop: d.backdrop, rating: d.rating, lang: d.lang };
    },

    // Fetches details and stores them in the titles table.
    async ensureTitle(type, id) {
      const d = await details(type, id);
      upsertTitle.run(
        type, id, d.title, d.original_title || null, d.year, d.overview || null, d.poster, d.backdrop, d.rating,
        d.status, d.total_episodes, d.total_seasons, d.tvdb_id, d.imdb_id, d.runtime, JSON.stringify(d.genres), Date.now(),
        d.collection?.id ?? null, d.collection?.name ?? null, d.collection?.poster ?? null,
      );
      storeExtras(db, d); // streaming services and release data for the calendar
      return d;
    },
  };
}
