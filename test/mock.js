// Fake servers for TMDB, Plex, Jellyfin, Radarr and Sonarr. They follow the APIs the way the app calls them, check the API keys and keep
// track per user of what has been watched, so that wrong headers, tokens or users stand out in the tests.
import http from 'node:http';
import zlib from 'node:zlib';

export const KEYS = {
  tmdb: 'testkey',
  tmdbBearer: 'x'.repeat(24) + '.' + 'y'.repeat(40),
  plex: 'plextoken', // administrator (Onno)
  plexAnna: 'tok-anna',
  jellyfin: 'jfkey',
  jellyfin2: 'jfkey2',
  radarr: 'radarrkey',
  sonarr: 'sonarrkey',
  streamlinks: 'rapidkey',
  omdb: 'omdbkey',
  kodiUser: 'kodi',
  kodiPassword: 'kodipass',
  iptvUser: 'abonnee1',
  iptvPassword: 'secretword',
  // A second subscription at the same fake provider (of a user), and an access code in the address of an m3u file.
  iptvUser2: 'user2',
  iptvPassword2: 'other-secret',
  m3uToken: 'm3u-toegangscode-9z',
};

// The "video" of the fake provider: 1000 bytes, so that seeking (Range) can be checked.
export const IPTV_VIDEO = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));

const day = (n) => new Date(Date.now() + n * 86400e3).toISOString().slice(0, 10);
export { day };
// 14 actors, deliberately in reverse order and one without a photo: the app has to sort and show at most 12.
const castOf = (x) => ({
  cast: x.cast || Array.from({ length: 14 }, (_, i) => ({
    id: 1000 + i, name: `Actor ${i + 1}`, character: i % 3 ? `Role ${i + 1}` : '', profile_path: i === 2 ? null : `/a${i + 1}.jpg`, order: 13 - i,
  })),
});
const stamp = (n) => `${day(n)}T00:00:00.000Z`;

/* --------------------------------- TMDB data -------------------------------- */

const prov = (id, name) => ({ logo_path: `/l${id}.jpg`, provider_id: id, provider_name: name, display_priority: id });
const MAX = prov(1899, 'Max');
const NETFLIX = prov(8, 'Netflix');
const NOW = prov(39, 'NOW');
const APPLE = prov(2, 'Apple TV');
const SKY = prov(9999, 'German service');

const MOVIES = {
  603: {
    title: 'The Matrix', date: '1999-03-30', runtime: 136, imdb: 'tt0133093',
    // Order and kinds deliberately mixed up: the app has to pick the Dutch trailer on YouTube.
    videos: [
      { site: 'Vimeo', key: 'vimeoKey0001', type: 'Trailer', iso_639_1: 'nl', official: true },
      { site: 'YouTube', key: 'bad key!', type: 'Trailer', iso_639_1: 'nl', official: true },
      { site: 'YouTube', key: 'clipKey00001', type: 'Clip', iso_639_1: 'nl', official: true },
      { site: 'YouTube', key: 'enTrailer001', type: 'Trailer', iso_639_1: 'en', official: true, name: 'Official Trailer', published_at: '2020-01-01T00:00:00.000Z' },
      { site: 'YouTube', key: 'nlTrailer001', type: 'Trailer', iso_639_1: 'nl', official: true, name: 'Official trailer', published_at: '2019-01-01T00:00:00.000Z' },
    ],
    providers: { NL: { link: 'x', flatrate: [NETFLIX] }, GB: { flatrate: [NETFLIX] }, US: { flatrate: [MAX], rent: [APPLE] }, DE: { flatrate: [SKY] } },
  },
  27205: {
    title: 'Inception', date: '2010-07-15', runtime: 148, imdb: 'tt1375666',
    releases: [
      { iso_3166_1: 'NL', release_dates: [{ type: 3, release_date: stamp(-100) }, { type: 4, release_date: stamp(10) }] },
      { iso_3166_1: 'GB', release_dates: [{ type: 4, release_date: stamp(10) }] },
      { iso_3166_1: 'US', release_dates: [{ type: 4, release_date: stamp(9) }, { type: 5, release_date: stamp(30) }] },
      { iso_3166_1: 'DE', release_dates: [{ type: 4, release_date: stamp(1) }] },
    ],
  },
  155: { title: 'The Dark Knight', date: '2008-07-16', runtime: 152, imdb: 'tt0468569', noNl: true, videos: [{ site: 'YouTube', key: 'esTrailer001', type: 'Trailer', iso_639_1: 'es', official: true, name: 'T' }] },
  // A film without any service of its own; the series with the same name (TV 5151) does have services.
  5150: { title: 'Wild Delta', date: '2013-09-26', runtime: 97, imdb: 'tt0005150' },
  4242: { title: 'New Movie', date: '2025-05-05', runtime: 95, imdb: 'tt0004242', lang: 'ko', videos: [{ site: 'YouTube', key: 'esTrailer002', type: 'Trailer', iso_639_1: 'es', official: true, name: 'T' }, { site: 'YouTube', key: 'koTrailer001', type: 'Trailer', iso_639_1: 'ko', official: true, name: 'T' }] },
  9999: { title: 'Kapotte Film', date: '2001-01-01', runtime: 90, imdb: 'tt0000001' },
  7777: {
    title: 'Toekomstfilm', date: day(20), runtime: 100, imdb: 'tt0007777',
    releases: [
      { iso_3166_1: 'NL', release_dates: [{ type: 3, release_date: stamp(3) }, { type: 4, release_date: stamp(20) }] },
      // Cinema outside the Netherlands must be ignored by the app.
      { iso_3166_1: 'GB', release_dates: [{ type: 3, release_date: stamp(2) }, { type: 4, release_date: stamp(21) }] },
      { iso_3166_1: 'US', release_dates: [{ type: 2, release_date: stamp(4) }, { type: 4, release_date: stamp(20) }] },
    ],
  },
};

const TV = {
  5151: {
    name: 'Wild Delta', date: '2014-01-11', tvdb: 5151, status: 'Ended', networks: ['VARA'],
    seasons: [{ n: 1, c: 3, air: '2014-01-11' }],
    last: { season_number: 1, episode_number: 3, air_date: '2014-01-25' },
    providers: { NL: { link: 'https://www.themoviedb.org/tv/5151/watch', free: [prov(360, 'NPO Start')], buy: [APPLE] } },
  },
  // The same name, but years apart: never a match.
  5152: { name: 'Wild Delta', date: '1998-01-01', tvdb: 5152, status: 'Ended', seasons: [{ n: 1, c: 1, air: '1998-01-01' }], last: { season_number: 1, episode_number: 1, air_date: '1998-01-01' }, providers: { US: { flatrate: [SKY] } } },
  1399: {
    name: 'Game of Thrones', date: '2011-04-17', tvdb: 121361, status: 'Returning Series', networks: ['HBO'],
    seasons: [
      { n: 0, c: 1, air: '2010-12-05' }, { n: 1, c: 3, air: '2011-04-17' }, { n: 2, c: 2, air: '2012-04-01' }, { n: 3, c: 2, air: day(40) },
    ],
    last: { season_number: 2, episode_number: 1, air_date: '2012-04-01' },
    next: { season_number: 2, episode_number: 2, air_date: day(5), name: 'Next episode' },
    videos: [{ site: 'YouTube', key: 'teaserKey001', type: 'Teaser', iso_639_1: 'en', official: true, name: 'Teaser' }],
    providers: { NL: { flatrate: [MAX] }, GB: { flatrate: [NOW] }, US: { flatrate: [MAX], ads: [] }, DE: { flatrate: [SKY] } },
  },
  1396: {
    name: 'Breaking Bad', date: '2008-01-20', tvdb: 81189, status: 'Ended', networks: ['AMC'],
    seasons: [{ n: 0, c: 1, air: '2008-01-01' }, { n: 1, c: 2, air: '2008-01-20' }], last: { season_number: 1, episode_number: 2, air_date: '2008-01-27' },
    providers: { NL: { flatrate: [NETFLIX] } }, noNl: true,
  },
  555: {
    name: 'Without TVDB', date: '2020-01-01', tvdb: null, status: 'Ended', networks: [],
    seasons: [{ n: 1, c: 1, air: '2020-01-01' }], last: { season_number: 1, episode_number: 1, air_date: '2020-01-01' },
  },
  // Real example from practice: the TVDB number of Tour of Duty (71373) is the number of another series at TMDB.
  11095: {
    name: 'Tour of Duty', date: '1987-09-24', tvdb: 71373, status: 'Ended', networks: ['CBS'],
    seasons: [{ n: 1, c: 2, air: '1987-09-24' }], last: { season_number: 1, episode_number: 2, air_date: '1987-10-01' },
  },
  71373: {
    name: 'Hot Girls Wanted: Turned On', date: '2017-04-21', tvdb: 321654, status: 'Ended', networks: ['Netflix'],
    seasons: [{ n: 1, c: 6, air: '2017-04-21' }], last: { season_number: 1, episode_number: 6, air_date: '2017-04-21' },
  },
};

const json = (res, data, status = 200) => {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
};

// wait: how many milliseconds this fake server waits before answering (for tests of a slow or unresponsive server).
function listen(handler, wait = () => 0) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      if (wait()) await new Promise((r) => setTimeout(r, wait()));
      const raw = Buffer.concat(chunks).toString();
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { /* leeg */ }
      try {
        handler(req, res, new URL(req.url, 'http://x'), body);
      } catch (e) {
        json(res, { message: e.message }, 500);
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

/* ----------------------------- Plex: fixed library ----------------------------- */

const PLEX_MOVIES = [
  { ref: '10', title: 'The Matrix', guids: ['imdb://tt0133093', 'tmdb://603'], added: 1600000000 },
  { ref: '11', title: 'Inception', guids: ['imdb://tt1375666'], added: 1600000100 },
  { ref: '12', title: 'Unknown movie', guids: ['plex://movie/abc'], added: 1600000200 },
];
const PLEX_SHOW = { ref: '20', title: 'Game of Thrones', guids: ['tmdb://1399', 'tvdb://121361'], added: 1600000300 };
const PLEX_EPS = [['2001', 0, 1], ['2011', 1, 1], ['2012', 1, 2], ['2013', 1, 3], ['2021', 2, 1]];
const MOVIE_MS = 8160000;
const EP_MS = 3300000;

/* ----------------------------- Jellyfin: fixed library ----------------------------- */

const JF_MOVIES = [
  { id: 'jm1', name: 'Inception', tmdb: '27205', imdb: 'tt1375666', created: '2023-05-01T10:00:00.0000000Z' },
  { id: 'jm2', name: 'The Matrix', tmdb: '603', created: '2023-05-02T10:00:00.0000000Z' },
];
// Not recognised by Jellyfin (no numbers): the first can be found by name and year, the second cannot. Only with state.jfNoIds.
const JF_NOIDS = [
  { Id: 'jx1', Name: 'Wild - Delta', Type: 'Movie', ProductionYear: 2013, ProviderIds: {}, UserData: {} },
  { Id: 'jx2', Name: 'Holiday.Film.1994.1080p.BluRay', Type: 'Movie', ProviderIds: {}, UserData: {} },
];
const JF_SHOW = { id: 'js1', name: 'Game of Thrones', tmdb: '1399', tvdb: '121361', created: '2023-05-03T10:00:00.0000000Z' };
const JF_EPS = [['je01', 0, 1], ['je11', 1, 1], ['je12', 1, 2], ['je13', 1, 3], ['je21', 2, 1]];

export async function startMocks() {
  const state = {
    plexWriteDown: false,
    plexIdentityDown: false,
    plexSections: null, // 'html' = an answer that is not from Plex, 'empty' = Plex without libraries
    jellyfinDown: false,
    jfSessions: [], // open Jellyfin apps: { id, user, client, device, remote, last }
    jfPlays: [], // what the server told an app to play
    jfLegacy: false,
    tmdbHits: 0,
    lastAuth: null,
    writes: 0,
    plexCalls: [],
    jfCalls: [],
    jfPlayedDates: {},
    // The second Jellyfin (its own users, watch status, open apps and counters).
    jelly2Down: false, jf2Calls: [], jf2Sessions: [], jf2Plays: [], jf2Scans: 0,
    // Kodi: a small library of its own. resume.position and total are seconds, as in Kodi.
    kodi: {
      movies: {
        1: { title: 'The Matrix', uniqueid: { imdb: 'tt0133093', tmdb: '603' }, playcount: 1, lastplayed: '2023-06-01 20:00:00', resume: { position: 0, total: 0 }, runtime: 8160 },
        2: { title: 'Inception', uniqueid: { imdb: 'tt1375666' }, playcount: 0, lastplayed: '2023-06-02 21:00:00', resume: { position: 1200, total: 8880 }, runtime: 8880 },
        3: { title: 'Unknown', uniqueid: { unknown: 'x' }, playcount: 0, lastplayed: '', resume: { position: 0, total: 0 }, runtime: 100 },
      },
      shows: { 7: { title: 'Game of Thrones', uniqueid: { tvdb: '121361' } } },
      episodes: {
        101: { tvshowid: 7, season: 1, episode: 1, playcount: 1, lastplayed: '2023-06-03 20:00:00', resume: { position: 0, total: 0 }, runtime: 3300 },
        102: { tvshowid: 7, season: 1, episode: 2, playcount: 0, lastplayed: '2023-06-04 20:00:00', resume: { position: 600, total: 3300 }, runtime: 3300 },
        103: { tvshowid: 7, season: 1, episode: 3, playcount: 0, lastplayed: '', resume: { position: 0, total: 0 }, runtime: 3300 },
        104: { tvshowid: 7, season: 0, episode: 1, playcount: 1, lastplayed: '2023-06-05 20:00:00', resume: { position: 0, total: 0 }, runtime: 600 },
      },
      calls: [], // alle JSON-RPC-aanroepen: { method, params }
      opens: [], // Player.Open
      down: false,
    },
    // A second Kodi (a tablet): the same titles, but with its own numbers and its own watch status. Starts empty of watched titles.
    kodi2: {
      movies: {
        11: { title: 'The Matrix', uniqueid: { imdb: 'tt0133093', tmdb: '603' }, playcount: 0, lastplayed: '', resume: { position: 0, total: 0 }, runtime: 8160 },
        12: { title: 'Inception', uniqueid: { imdb: 'tt1375666' }, playcount: 0, lastplayed: '', resume: { position: 0, total: 0 }, runtime: 8880 },
      },
      shows: { 17: { title: 'Game of Thrones', uniqueid: { tvdb: '121361' } } },
      episodes: {
        201: { tvshowid: 17, season: 1, episode: 1, playcount: 0, lastplayed: '', resume: { position: 0, total: 0 }, runtime: 3300 },
        202: { tvshowid: 17, season: 1, episode: 2, playcount: 0, lastplayed: '', resume: { position: 0, total: 0 }, runtime: 3300 },
        203: { tvshowid: 17, season: 1, episode: 3, playcount: 0, lastplayed: '', resume: { position: 0, total: 0 }, runtime: 3300 },
      },
      calls: [],
      opens: [],
      down: false,
      offline: false,
    },
    // IPTV (Xtream): what the provider got to see. down = HTTP 503, noCategories = gives no categories, brokenCategory = one category
    // fails, extraCats = this many empty categories extra, catStatus = every request per category gets this HTTP status.
    iptv: { calls: [], wholeCalls: [], streams: [], m3u: [], down: false, noCategories: false, brokenCategory: null, whole: 'ok', streamStatus: 200, expired: false, extraCats: 0, catStatus: 0 },
    delay: { plex: 0, jellyfin: 0, jellyfin2: 0, kodi: 0, kodi2: 0, iptv: 0, streamlinks: 0 }, // vertraging per nepserver, in ms
    omdbCalls: 0,
    omdbLimit: false,
    tvmazeCalls: [],
    tvmazeDown: false,
    slCalls: [],
    slDown: false,
    slStrict: false, // refuses unknown parameters (series_granularity) with HTTP 400
    slSearchDown: false, // the search by name fails (HTTP 500)
    radarrPosts: [],
    sonarrPosts: [],
    radarrMovies: [{ id: 5, tmdbId: 155, monitored: true, hasFile: false }],
    sonarrSeries: [{ id: 7, tvdbId: 81189, monitored: true, statistics: { episodeFileCount: 0, episodeCount: 2 } }],
    // Per Plex user: ratingKey -> { count, at (seconds), offset (ms) }
    plex: {
      onno: {
        10: { count: 1, at: 1700000000 }, 2011: { count: 1, at: 1700000100 }, 2012: { count: 1, at: 1700000200 },
        2001: { count: 1, at: 1700000300 }, 11: { offset: 1200000, at: 1700000500 }, 2013: { offset: 600000, at: 1700000600 },
      },
      anna: { 11: { count: 1, at: 1700000700 } },
    },
    // Per Jellyfin user: itemId -> { played, pos (ticks), last (ISO) }
    jf: {
      u1: { je21: { played: true, last: '2024-01-05T20:00:00.0000000Z' }, jm1: { pos: 18000000000, last: '2024-01-06T20:00:00.0000000Z' } },
      u2: {},
    },
    jf2: { v1: {}, v2: {} },
  };

  /* ---- TMDB ---- */
  const tmdb = await listen((req, res, url) => {
    state.tmdbHits++;
    state.lastAuth = req.headers.authorization || null;
    const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
    const key = url.searchParams.get('api_key');
    // The picture server (without a key): a poster is a tiny but valid png; /t/p/w185/huge.png is far too big, /t/p/w185/gone.jpg does not exist.
    if (url.pathname.startsWith('/t/p/')) {
      state.posterHits = (state.posterHits || 0) + 1;
      if (url.pathname.endsWith('/gone.jpg')) { res.writeHead(404); return res.end(); }
      if (url.pathname.endsWith('/huge.png')) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(Buffer.alloc(300 * 1024, 1)); }
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64'));
    }
    if (key !== KEYS.tmdb && bearer !== KEYS.tmdbBearer) return json(res, { status_message: 'Invalid API key' }, 401);
    const p = url.pathname;
    if (p === '/configuration') return json(res, { images: { secure_base_url: 'https://image.tmdb.org/t/p/' } });
    const append = (url.searchParams.get('append_to_response') || '').split(',');
    const en = url.searchParams.get('language') === 'en-US';
    if (append.includes('videos')) state.videoLang = url.searchParams.get('include_video_language');
    const movieItem = (id) => ({ id, media_type: 'movie', title: MOVIES[id].title, release_date: MOVIES[id].date, poster_path: `/p${id}.jpg`, vote_average: 8.2, overview: 'x', original_language: id === 4242 ? 'ko' : 'en' });
    const tvItem = (id) => ({ id, media_type: 'tv', name: TV[id].name, first_air_date: TV[id].date, poster_path: `/p${id}.jpg`, vote_average: 8.4, overview: 'x', original_language: id === 1396 ? 'ko' : 'en' });
    let m;
    if (p === '/search/multi') {
      const q = (url.searchParams.get('query') || '').toLowerCase();
      const results = q.includes('matrix') || q.includes('thrones')
        ? [movieItem(603), tvItem(1399), { id: 5, media_type: 'person', name: 'Someone' }]
        : q.includes('breaking') ? [tvItem(1396)] : [];
      return json(res, { page: 1, total_pages: 1, results });
    }
    if (p === '/search/person') {
      const q = (url.searchParams.get('query') || '').toLowerCase();
      return json(res, { page: 1, results: q.includes('reeves') || q.includes('matrix') ? [
        { id: 6384, name: 'Keanu Reeves', known_for_department: 'Acting', profile_path: '/kr.jpg', known_for: [{ title: 'The Matrix' }, { name: 'A series' }] },
        { id: 6385, name: 'Someone Reeves', known_for_department: 'Directing', known_for: [] },
      ] : [] });
    }
    if (p === '/person/6384') {
      const role = (x, character, votes, extra) => ({ ...x, character, vote_count: votes, ...extra });
      return json(res, {
        id: 6384, name: 'Keanu Reeves', birthday: '1964-09-02', deathday: null, place_of_birth: 'Beirut, Lebanon', profile_path: '/kr.jpg',
        combined_credits: { cast: [
          role(tvItem(1399), 'A guest', 9000, { episode_count: 1 }), role(movieItem(155), 'Someone', 800), role(movieItem(603), 'Neo', 5000), role(movieItem(603), 'Thomas Anderson', 5000),
          role(movieItem(27205), 'Self', 9999), role(tvItem(1396), 'Guest', 9999, { genre_ids: [10767] }),
        ] },
      });
    }
    if (p === '/search/collection') {
      const q = (url.searchParams.get('query') || '').toLowerCase();
      return json(res, { page: 1, results: q.includes('matrix') ? [{ id: 2344, name: 'The Matrix Collection', poster_path: '/c1.jpg' }] : [] });
    }
    // Deliberately not in order of date, and one without a date.
    if (p === '/collection/2344') {
      const part = (id, extra) => { const { media_type, ...r } = movieItem(id); return { ...r, ...extra }; };
      return json(res, {
        id: 2344, name: 'The Matrix Collection', overview: 'All of them', poster_path: '/c1.jpg', backdrop_path: null,
        parts: [part(7777, { release_date: '' }), part(4242), part(155), part(603)],
      });
    }
    // Per kind, for the same title as a film or a series.
    if (p === '/search/movie' || p === '/search/tv') {
      state.kindSearches = [...(state.kindSearches || []), url.search];
      const [items, make, name] = p === '/search/tv' ? [TV, tvItem, 'name'] : [MOVIES, movieItem, 'title'];
      const q = (url.searchParams.get('query') || '').toLowerCase();
      const results = q === 'wild delta' ? Object.keys(items).filter((id) => items[id][name].toLowerCase() === q).map((id) => make(Number(id))) : [];
      return json(res, { page: 1, total_pages: 1, results: results.map(({ media_type, ...r }) => r) });
    }
    if (p === '/trending/all/week') return json(res, { page: 1, results: [movieItem(603), tvItem(1399)] });
    // The streaming services of a country, and what they have.
    if (/^\/watch\/providers\/(movie|tv)$/.test(p) && state.providers) return json(res, { results: state.providers });
    if (/^\/discover\/(movie|tv)$/.test(p) && url.searchParams.has('with_watch_providers')) {
      state.newestCalls = [...(state.newestCalls || []), `${p}|${url.searchParams.get('with_watch_providers')}|${url.searchParams.get('watch_region')}`];
      if (!url.searchParams.has('page')) return json(res, { results: [], total_results: { 99: 40, 98: 3 }[url.searchParams.get('with_watch_providers')] || state.providerTitles || 0 });
      if (state.newest) return json(res, { results: state.newest(p.endsWith('movie') ? 'movie' : 'tv', url.searchParams.get('with_watch_providers').split('|'), Number(url.searchParams.get('page'))) });
      if (url.searchParams.get('page') !== '1') return json(res, { results: [] });
      return json(res, { results: p.endsWith('movie') ? [{ ...movieItem(603), release_date: '2026-01-05' }, { ...movieItem(155), release_date: '2026-03-01' }] : [{ ...tvItem(1396), first_air_date: '2026-02-01' }] });
    }
    // Suggestions by genre and language (they ask for a minimum score; the posters to choose from do not).
    if (p === '/genre/movie/list') return json(res, { genres: [{ id: 878, name: 'Sci-Fi' }, { id: 18, name: 'Drama' }] });
    if (p === '/genre/tv/list') return json(res, { genres: [{ id: 18, name: 'Drama' }, { id: 35, name: 'Comedy' }] });
    if (/^\/discover\/(movie|tv)$/.test(p) && !url.searchParams.get('with_watch_providers') && (url.searchParams.get('primary_release_date.lte') || url.searchParams.get('first_air_date.lte'))) {
      const q = (k) => url.searchParams.get(k) || '';
      state.suggestCalls = [...(state.suggestCalls || []), `${p}?${q('with_genres')}|${q('with_original_language')}|${q('vote_count.gte')}${q('vote_average.gte')}${q('with_keywords') ? `|k=${q('with_keywords')}` : ''}`];
      const items = p.endsWith('movie') ? [movieItem(603), movieItem(155), movieItem(4242)] : [tvItem(1399), tvItem(1396)];
      return json(res, { page: 1, total_pages: 1, results: items.map(({ media_type, ...r }) => r) });
    }
    // Themes at "What shall I watch?" (true crime, history, ...). Keywords are found by their name (the first with exactly this name counts); most names are not known here.
    if (p === '/search/keyword') {
      const KEYWORDS = {
        history: [{ id: 2133, name: 'history of something' }, { id: 7777, name: 'History' }],
        'time travel': [{ id: 4379, name: 'time travel' }],
        sport: [{ id: 6075, name: 'sport' }],
        sports: [{ id: 6076, name: 'sports' }],
      };
      return json(res, { page: 1, total_pages: 1, results: KEYWORDS[url.searchParams.get('query')] || [] });
    }
    // Posters to choose from: the most voted films and series; with genre 16 (animation) one of each, plus an entry without a poster.
    if (p === '/discover/movie') {
      state.discoverCalls = [...(state.discoverCalls || []), `${p}?${url.searchParams.get('with_genres') || ''}|${url.searchParams.get('sort_by')}`];
      return json(res, { page: 1, results: [movieItem(603), { ...movieItem(155), poster_path: null }].map(({ media_type, ...r }) => r) });
    }
    if (p === '/discover/tv') {
      state.discoverCalls = [...(state.discoverCalls || []), `${p}?${url.searchParams.get('with_genres') || ''}|${url.searchParams.get('sort_by')}`];
      return json(res, { page: 1, results: [tvItem(1399), tvItem(1396)].map(({ media_type, ...r }) => r) });
    }
    if (p === '/movie/popular') {
      // With popularPaged TMDB gives real pages: first only titles that the app hides, and only then a new one.
      if (state.popularPaged) {
        const page = Number(url.searchParams.get('page') || 1);
        const ids = page === 1 ? [603, 155] : page === 2 ? [27205, 4242] : [];
        return json(res, { page, results: ids.map((i) => movieItem(i)).map(({ media_type, ...r }) => r) });
      }
      return json(res, { page: 1, results: [movieItem(27205), movieItem(4242)].map(({ media_type, ...r }) => r) });
    }
    if (p === '/tv/popular') return json(res, { page: 1, results: [tvItem(1396)].map(({ media_type, ...r }) => r) });
    if ((m = p.match(/^\/find\/(.+)$/))) {
      const id = decodeURIComponent(m[1]);
      const src = url.searchParams.get('external_source');
      if (src === 'tvdb_id' && id === '81189') return json(res, { movie_results: [], tv_results: [{ id: 1396 }] });
      if (src === 'tvdb_id' && id === '121361') return json(res, { movie_results: [], tv_results: [{ id: 1399 }] });
      if (src === 'tvdb_id' && id === '71373') return json(res, { movie_results: [], tv_results: [{ id: 11095 }] });
      if (src === 'imdb_id' && id === 'tt0004242') return json(res, { movie_results: [{ id: 4242 }], tv_results: [] });
      if (src === 'imdb_id' && id === 'tt1375666') return json(res, { movie_results: [{ id: 27205 }], tv_results: [] });
      return json(res, { movie_results: [], tv_results: [] });
    }
    if (p === '/movie/66666') return json(res, { status_message: 'Internal error' }, 500);
    if ((m = p.match(/^\/movie\/(\d+)$/)) && MOVIES[m[1]]) {
      const x = MOVIES[m[1]];
      const out = {
        id: Number(m[1]), title: x.title, original_title: x.title, release_date: x.date, original_language: x.lang || 'en', runtime: x.runtime,
        belongs_to_collection: ['603', ...(state.sameCollection || [])].includes(m[1]) ? { id: 2344, name: 'The Matrix Collection', poster_path: '/c1.jpg' } : null,
        overview: x.noNl && !en ? '' : `${en ? 'About' : 'Over'} ${x.title}`, poster_path: `/p${m[1]}.jpg`, backdrop_path: `/b${m[1]}.jpg`, vote_average: 8.04,
        genres: [{ id: 1, name: 'Sci-Fi' }], tagline: 'Slogan', status: 'Released',
        external_ids: { imdb_id: x.imdb },
      };
      if (append.includes('watch/providers')) out['watch/providers'] = { results: x.providers || {} };
      if (append.includes('release_dates')) out.release_dates = { results: x.releases || [] };
      if (append.includes('videos')) out.videos = { results: x.videos || [] };
      if (append.includes('credits')) out.credits = castOf(x);
      return json(res, out);
    }
    if ((m = p.match(/^\/tv\/(\d+)$/)) && TV[m[1]]) {
      const x = TV[m[1]];
      const out = {
        id: Number(m[1]), name: x.name, original_name: x.name, first_air_date: x.date, overview: x.noNl && !en ? '' : `${en ? 'About' : 'Over'} ${x.name}`,
        poster_path: `/p${m[1]}.jpg`, backdrop_path: `/b${m[1]}.jpg`, vote_average: 8.4, genres: [{ id: 2, name: 'Drama' }],
        status: x.status, episode_run_time: [55], networks: (x.networks || []).map((n, i) => ({ id: i, name: n })),
        number_of_seasons: x.seasons.filter((s) => s.n > 0).length,
        seasons: x.seasons.map((s) => ({ season_number: s.n, episode_count: s.c, name: s.n ? `Season ${s.n}` : 'Specials', air_date: s.air })),
        last_episode_to_air: x.last, next_episode_to_air: x.next || null,
        external_ids: { tvdb_id: x.tvdb, imdb_id: 'tt0000002' },
      };
      if (append.includes('watch/providers')) out['watch/providers'] = { results: x.providers || {} };
      if (append.includes('videos')) out.videos = { results: x.videos || [] };
      if (append.includes('credits')) out.credits = castOf(x);
      return json(res, out);
    }
    if ((m = p.match(/^\/tv\/(\d+)\/season\/(\d+)$/)) && TV[m[1]]) {
      const s = TV[m[1]].seasons.find((x) => x.n === Number(m[2]));
      if (!s) return json(res, { status_message: 'not found' }, 404);
      return json(res, {
        episodes: Array.from({ length: s.c }, (_, i) => {
          const future = m[1] === '1399' && ((s.n === 2 && i === 1) || s.n === 3);
          const nl = TV[m[1]].noNl && !en;
          return { episode_number: i + 1, name: `Episode ${i + 1}`, air_date: future ? day(s.n === 3 ? 40 + i * 7 : 5) : s.air, overview: nl || future ? '' : en ? `Summary of episode ${i + 1}` : `Samenvatting van aflevering ${i + 1}`, runtime: 55 };
        }),
      });
    }
    return json(res, { status_message: 'not found' }, 404);
  });

  /* ---- Plex ---- */
  const plexUser = (token) => ({ [KEYS.plex]: 'onno', [KEYS.plexAnna]: 'anna' })[token] || null;
  const plexPage = (items, url) => {
    const start = Number(url.searchParams.get('X-Plex-Container-Start') || 0);
    const slice = items.slice(start, start + 1); // deliberately 1 per page: tests paging
    return { MediaContainer: { size: slice.length, totalSize: items.length, offset: start, Metadata: slice } };
  };
  const plex = await listen((req, res, url) => {
    if (url.pathname === '/identity') {
      if (state.plexIdentityDown) return json(res, { error: 'kapot' }, 500);
      return json(res, { MediaContainer: { size: 0, machineIdentifier: 'mach123', version: '1.41.0' } });
    }
    const token = req.headers['x-plex-token'];
    const who = plexUser(token);
    if (!who) return json(res, {}, 401);
    const u = state.plex[who];
    const p = url.pathname;
    const q = (k) => url.searchParams.get(k);
    const isWrite = ['/:/scrobble', '/:/unscrobble', '/:/progress'].includes(p);
    state.plexCalls.push({ who, path: p, key: q('key'), time: q('time'), unwatched: q('unwatched'), inProgress: q('inProgress') });

    const withState = (ref, base) => {
      const v = u[ref] || {};
      const out = { ratingKey: ref, ...base };
      if (v.count) out.viewCount = v.count;
      if (v.offset) out.viewOffset = v.offset;
      if (v.at) out.lastViewedAt = v.at;
      return out;
    };
    const movie = (d) => withState(d.ref, { title: d.title, Guid: q('includeGuids') ? d.guids.map((id) => ({ id })) : undefined, duration: MOVIE_MS, addedAt: d.added });
    const episode = ([ref, s, e]) => withState(ref, { grandparentRatingKey: PLEX_SHOW.ref, parentIndex: s, index: e, duration: EP_MS });
    const filter = (list) => list.filter((x) => (q('unwatched') === '0' ? x.viewCount > 0 : true) && (q('inProgress') === '1' ? x.viewOffset > 0 : true));

    if (isWrite) {
      if (state.plexWriteDown) return json(res, { error: 'kapot' }, 500);
      const ref = q('key');
      const known = PLEX_MOVIES.some((d) => d.ref === ref) || PLEX_EPS.some((d) => d[0] === ref);
      if (!known) return json(res, {}, 404);
      state.writes++;
      if (p === '/:/scrobble') u[ref] = { count: ((u[ref] || {}).count || 0) + 1, at: Math.floor(Date.now() / 1000) };
      else if (p === '/:/unscrobble') delete u[ref];
      else u[ref] = { ...(u[ref] || {}), offset: Number(q('time')) };
      res.writeHead(200).end();
      return;
    }
    if (p === '/library/sections') {
      if (state.plexSections === 'html') return void res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html><body>Welcome</body></html>');
      if (state.plexSections === 'empty') return json(res, { MediaContainer: { size: 0, title1: 'Plex Library' } });
      return json(res, { MediaContainer: { Directory: [
        { key: '1', type: 'movie', title: 'Movies' }, { key: '2', type: 'show', title: 'Series' }, { key: '3', type: 'artist', title: 'Muziek' },
      ] } });
    }
    if (p === '/library/sections/1/all') {
      return json(res, plexPage(filter(PLEX_MOVIES.map(movie)), url));
    }
    if (p === '/library/sections/2/all') {
      if (q('type') === '4') return json(res, plexPage(filter(PLEX_EPS.map(episode)), url));
      return json(res, plexPage([withState(PLEX_SHOW.ref, { title: PLEX_SHOW.title, Guid: PLEX_SHOW.guids.map((id) => ({ id })), addedAt: PLEX_SHOW.added, ...(state.plexLeafCount !== undefined ? { leafCount: state.plexLeafCount } : {}) })], url));
    }
    let m;
    if ((m = p.match(/^\/library\/metadata\/(\d+)\/allLeaves$/))) {
      if (m[1] !== PLEX_SHOW.ref) return json(res, {}, 404);
      const list = PLEX_EPS.map(episode);
      return json(res, { MediaContainer: { size: list.length, Metadata: list } });
    }
    if ((m = p.match(/^\/library\/metadata\/(\d+)$/))) {
      const d = PLEX_MOVIES.find((x) => x.ref === m[1]);
      const e = PLEX_EPS.find((x) => x[0] === m[1]);
      if (!d && !e) return json(res, {}, 404);
      return json(res, { MediaContainer: { size: 1, Metadata: [d ? movie(d) : episode(e)] } });
    }
    return json(res, {}, 404);
  }, () => state.delay.plex);

  /* ---- Jellyfin (two servers: the second is a small one of its own, with other user numbers) ---- */
  const ticks = (ms) => ms * 10000;
  // c: key, serverId, users, jf (per user: itemId -> data), movies, down(), calls, sessions(), plays, counts (scans), delay()
  const jellyfinHandler = (c) => (req, res, url, body) => {
    if (c.down()) return json(res, { error: 'kapot' }, 500);
    if (url.pathname === '/System/Info/Public') return json(res, { Id: c.serverId, ServerName: 'Mock', Version: '10.10.0' });
    if (req.headers['x-emby-token'] !== c.key) return json(res, {}, 401);
    const p = url.pathname;
    const q = (k) => url.searchParams.get(k);
    c.calls.push(`${req.method} ${p}${q('userId') ? `?userId=${q('userId')}` : ''}`);

    const udata = (uid, id) => {
      const x = c.jf[uid]?.[id] || {};
      return { Played: !!x.played, PlaybackPositionTicks: x.pos || 0, LastPlayedDate: x.last };
    };
    const movie = (d, uid) => ({ Id: d.id, Name: d.name, Type: 'Movie', ProviderIds: { Tmdb: d.tmdb, ...(d.imdb ? { Imdb: d.imdb } : {}) }, Path: `/srv/films/${d.name} (x)/${d.name}.mkv`, DateCreated: d.created, RunTimeTicks: ticks(MOVIE_MS), UserData: udata(uid, d.id) });
    const series = (uid) => ({ Id: JF_SHOW.id, Name: JF_SHOW.name, Type: 'Series', ProviderIds: { Tmdb: JF_SHOW.tmdb, Tvdb: JF_SHOW.tvdb }, DateCreated: JF_SHOW.created, UserData: {}, ...(state.jfVirtual ? { LocationType: 'Virtual' } : {}) });
    const ep = ([id, s, e], uid) => ({ Id: id, Type: 'Episode', SeriesId: JF_SHOW.id, ParentIndexNumber: s, IndexNumber: e, RunTimeTicks: ticks(EP_MS), UserData: udata(uid, id) });
    const known = (id) => c.movies.some((d) => d.id === id) || JF_EPS.some((d) => d[0] === id);
    const touch = (uid, id) => {
      if (!c.jf[uid] || !known(id)) return null;
      state.writes++;
      return (c.jf[uid][id] ||= {});
    };

    if (p === '/Users') return json(res, c.users);

    if (p === '/Library/Refresh' && req.method === 'POST') { c.counts.scans++; res.writeHead(204).end(); return; }
    if (p === '/Items') {
      const uid = q('userId');
      if (!c.jf[uid]) return json(res, { Items: [], TotalRecordCount: 0 });
      let items = [];
      if (q('Ids')) {
        items = [...c.movies.map((d) => movie(d, uid)), ...JF_EPS.map((d) => ep(d, uid))].filter((x) => q('Ids').split(',').includes(x.Id));
      } else {
        const type = q('IncludeItemTypes');
        items = type === 'Movie' ? [...c.movies.map((d) => movie(d, uid)), ...(state.jfNoIds ? JF_NOIDS.slice(state.jfNoIds === 2 ? 1 : 0) : [])] : type === 'Series' ? [series(uid)] : type === 'Episode' ? JF_EPS.map((d) => ep(d, uid)) : [];
        // A series folder without a single episode as a file (only a tvshow.nfo): the series is there, the real episodes are not.
        if (type === 'Episode' && q('IsVirtualItem') === 'false' && state.jfEmptySeries) items = [];
        const f = q('Filters');
        if (f === 'IsPlayed') items = items.filter((x) => x.UserData.Played);
        if (f === 'IsResumable') items = items.filter((x) => !x.UserData.Played && x.UserData.PlaybackPositionTicks > 0);
      }
      const start = Number(q('StartIndex') || 0);
      return json(res, { Items: items.slice(start, start + 1), TotalRecordCount: items.length, StartIndex: start }); // 1 per page
    }
    let m;
    if ((m = p.match(/^\/Shows\/([^/]+)\/Episodes$/))) {
      if (m[1] !== JF_SHOW.id) return json(res, {}, 404);
      return json(res, { Items: JF_EPS.map((d) => ep(d, q('userId'))) });
    }

    // Open Jellyfin apps, and the command to play something in one of them.
    if (p === '/Sessions' && req.method === 'GET') {
      return json(res, c.sessions().map((x) => ({
        Id: x.id, UserId: x.user, Client: x.client, DeviceName: x.device, SupportsRemoteControl: x.remote !== false, IsActive: true,
        LastActivityDate: new Date(x.last || Date.now()).toISOString(),
      })));
    }
    if ((m = p.match(/^\/Sessions\/([^/]+)\/Playing$/)) && req.method === 'POST') {
      const x = c.sessions().find((z) => z.id === m[1]);
      if (!x) return json(res, { message: 'no session' }, 404);
      c.plays.push({ session: x.id, item: q('itemIds'), command: q('playCommand'), ticks: q('startPositionTicks') });
      res.writeHead(204);
      return res.end();
    }

    // Write actions. New addresses (Jellyfin 10.9 and later) or the old ones, depending on state.jfLegacy.
    const modern = !state.jfLegacy;
    let uid; let id; let kind;
    if (modern && (m = p.match(/^\/UserPlayedItems\/([^/]+)$/))) { uid = q('userId'); id = m[1]; kind = req.method === 'POST' ? 'played' : 'unplayed'; }
    else if (modern && (m = p.match(/^\/UserItems\/([^/]+)\/UserData$/))) { uid = q('userId'); id = m[1]; kind = 'userdata'; }
    else if (!modern && (m = p.match(/^\/Users\/([^/]+)\/PlayedItems\/([^/]+)$/))) { uid = m[1]; id = m[2]; kind = req.method === 'POST' ? 'played' : 'unplayed'; }
    else if (!modern && (m = p.match(/^\/Users\/([^/]+)\/Items\/([^/]+)\/UserData$/))) { uid = m[1]; id = m[2]; kind = 'userdata'; }
    if (kind) {
      const x = touch(uid, id);
      if (!x) return json(res, { message: 'not found' }, 404);
      if (kind === 'played') {
        Object.keys(x).forEach((k) => delete x[k]);
        Object.assign(x, { played: true, last: q('datePlayed') || new Date().toISOString() });
        state.jfPlayedDates[`${uid}:${id}`] = q('datePlayed');
      } else if (kind === 'unplayed') {
        c.jf[uid][id] = {};
      } else {
        x.pos = body?.PlaybackPositionTicks || 0; // LastPlayedDate is left alone, as with Jellyfin
      }
      return json(res, kind === 'userdata' ? udata(uid, id) : { Played: kind === 'played' });
    }
    return json(res, {}, 404);
  };
  const jfUsers1 = [{ Id: 'u2', Name: 'Anna', Policy: { IsAdministrator: false } }, { Id: 'u1', Name: 'Onno', Policy: { IsAdministrator: true } }];
  const jellyfin = await listen(jellyfinHandler({
    key: KEYS.jellyfin, serverId: 'jfserver1', users: jfUsers1, jf: state.jf, movies: JF_MOVIES, down: () => state.jellyfinDown, calls: state.jfCalls,
    sessions: () => state.jfSessions, plays: state.jfPlays, counts: { get scans() { return state.jfScans || 0; }, set scans(v) { state.jfScans = v; } },
  }), () => state.delay.jellyfin);
  // The second Jellyfin: only The Matrix (not Inception), the same series, its own users (v1 = Onno, v2 = Anna) and its own watch status.
  const jellyfin2 = await listen(jellyfinHandler({
    key: KEYS.jellyfin2, serverId: 'jfserver2', users: [{ Id: 'v2', Name: 'Anna', Policy: { IsAdministrator: false } }, { Id: 'v1', Name: 'Onno', Policy: { IsAdministrator: true } }],
    jf: state.jf2, movies: JF_MOVIES.filter((d) => d.id === 'jm2'), down: () => state.jelly2Down, calls: state.jf2Calls,
    sessions: () => state.jf2Sessions, plays: state.jf2Plays, counts: { get scans() { return state.jf2Scans; }, set scans(v) { state.jf2Scans = v; } },
  }), () => state.delay.jellyfin2);

  /* ---- Radarr and Sonarr ---- */
  const arrAuth = (req, key) => req.headers['x-api-key'] === key;
  const radarr = await listen((req, res, url, body) => {
    if (!arrAuth(req, KEYS.radarr)) return json(res, { message: 'Unauthorized' }, 401);
    const p = url.pathname;
    if (p === '/api/v3/movie' && req.method === 'GET') return json(res, state.radarrMovies);
    if (p === '/api/v3/command' && req.method === 'POST') { state.arrCommands = [...(state.arrCommands || []), body]; return json(res, { id: 1 }, 201); }
    if (p === '/api/v3/system/status') return json(res, { appName: 'Radarr', version: '5.2.0' });
    if (p === '/api/v3/qualityprofile') return json(res, [{ id: 4, name: 'HD-1080p' }, { id: 5, name: 'Any' }]);
    if (p === '/api/v3/rootfolder') return json(res, [{ id: 1, path: '/movies' }]);
    if (p === '/api/v3/movie/lookup/tmdb') {
      const id = Number(url.searchParams.get('tmdbId'));
      return json(res, { id: 0, title: MOVIES[id]?.title, year: 2010, tmdbId: id, titleSlug: `slug-${id}`, images: [] });
    }
    if (p === '/api/v3/movie' && req.method === 'POST') {
      state.radarrPosts.push(body);
      if (state.radarrMovies.some((m) => m.tmdbId === body.tmdbId)) return json(res, [{ errorMessage: 'This movie has already been added' }], 400);
      if (body.tmdbId === 9999) return json(res, [{ propertyName: 'RootFolderPath', errorMessage: 'Root folder does not exist' }], 400);
      const created = { id: 6 + state.radarrMovies.length, tmdbId: body.tmdbId, monitored: true, hasFile: false };
      state.radarrMovies.push(created);
      return json(res, created, 201);
    }
    return json(res, {}, 404);
  });
  const sonarr = await listen((req, res, url, body) => {
    if (!arrAuth(req, KEYS.sonarr)) return json(res, { message: 'Unauthorized' }, 401);
    const p = url.pathname;
    if (p === '/api/v3/series' && req.method === 'GET') return json(res, state.sonarrSeries);
    if (p === '/api/v3/system/status') return json(res, { appName: 'Sonarr', version: '4.0.9' });
    if (p === '/api/v3/qualityprofile') return json(res, [{ id: 3, name: 'HD' }]);
    if (p === '/api/v3/rootfolder') return json(res, [{ id: 1, path: '/tv' }]);
    if (p === '/api/v3/languageprofile') return json(res, { message: 'NotFound' }, 404); // Sonarr v4
    if (p === '/api/v3/series/lookup') {
      const term = url.searchParams.get('term');
      return json(res, term === 'tvdb:121361' ? [{ id: 0, title: 'Game of Thrones', tvdbId: 121361, titleSlug: 'game-of-thrones', images: [] }] : []);
    }
    if (p === '/api/v3/series' && req.method === 'POST') {
      state.sonarrPosts.push(body);
      const created = { id: 20 + state.sonarrSeries.length, tvdbId: body.tvdbId, monitored: true, statistics: { episodeFileCount: 0, episodeCount: 0 } };
      state.sonarrSeries.push(created);
      return json(res, created, 201);
    }
    return json(res, {}, 404);
  });

  /* ---- Streaming Availability (RapidAPI) ---- */
  // The order of seasons and episodes is the only clue (no numbers), as with the real API.
  const opt = (id, name, type, link) => ({ service: { id, name }, type, link });
  const slEpisodes = (code, n) => Array.from({ length: n }, (_, i) => ({
    itemType: 'episode', title: `Episode ${i + 1}`,
    streamingOptions: { nl: [opt('hbo', 'HBO Max', 'subscription', `https://play.max.com/${code}/e${i + 1}`)] },
  }));
  const SL = {
    'movie/603': {
      title: 'The Matrix',
      streamingOptions: {
        nl: [opt('netflix', 'Netflix', 'rent', 'https://www.netflix.com/title/111-rent'), opt('netflix', 'Netflix', 'subscription', 'https://www.netflix.com/title/20557937')],
        gb: [opt('netflix', 'Netflix', 'subscription', 'https://www.netflix.com/title/20557937')],
        us: [opt('hbo', 'HBO Max', 'subscription', 'https://play.max.com/movie/matrix'), opt('apple', 'Apple TV', 'rent', 'https://tv.apple.com/movie/matrix'), opt('x', 'Raar', 'buy', 'javascript:alert(1)')],
      },
    },
    'tv/1399': {
      title: 'Game of Thrones',
      streamingOptions: {
        nl: [opt('hbo', 'HBO Max', 'subscription', 'https://play.max.com/show/got')],
        gb: [opt('now', 'Now', 'subscription', 'https://www.nowtv.com/show/got')],
        us: [opt('hbo', 'HBO Max', 'subscription', 'https://play.max.com/show/got-us')],
      },
      seasons: [1, 2, 3].map((n) => ({
        itemType: 'season', title: `Season ${n}`,
        streamingOptions: { nl: [opt('hbo', 'HBO Max', 'subscription', `https://play.max.com/season/${n}`)] },
        episodes: slEpisodes(`s${n}`, [3, 2, 2][n - 1]),
      })),
    },
    // TMDB knows no service for this one, Streaming Availability does (NPO Start, among other things). Only what you can watch without paying
    // extra is added: no renting, no channel inside another service, no address that is not https.
    'movie/155': {
      title: 'The Dark Knight',
      streamingOptions: {
        nl: [
          opt('npostart', 'NPO Start', 'free', 'https://npo.nl/start/film/the-dark-knight'),
          opt('npostart', 'NPO Start', 'subscription', 'https://npo.nl/start/film/the-dark-knight-plus'),
          opt('pathe', 'Pathé Thuis', 'rent', 'https://www.pathe-thuis.nl/film/dark-knight'),
          opt('kanaal', 'Een kanaal', 'addon', 'https://kanaal.example/dark-knight'),
          opt('raar', 'Rare dienst', 'subscription', 'javascript:alert(1)'),
        ],
        gb: [opt('iplayer', 'BBC iPlayer', 'free', 'https://www.bbc.co.uk/iplayer/dark-knight')],
        us: [],
      },
    },
    // Known as a film, but without any service; the series has one in the Netherlands and one in the United Kingdom.
    'movie/5150': { title: 'Wild Delta', streamingOptions: { nl: [], gb: [], us: [] } },
    'tv/5151': {
      title: 'Wild Delta',
      streamingOptions: { nl: [opt('npostart', 'NPO Start', 'free', 'https://npo.nl/start/serie/wild-delta')], gb: [opt('iplayer', 'BBC iPlayer', 'free', 'https://www.bbc.co.uk/iplayer/wild-delta')], us: [] },
    },
    // The number of seasons does not agree with TMDB (which has 1 real season): better to open the series than the wrong episode.
    'tv/1396': {
      title: 'Breaking Bad',
      streamingOptions: { nl: [opt('netflix', 'Netflix', 'subscription', 'https://www.netflix.com/title/70143836')] },
      seasons: [1, 2].map((n) => ({ itemType: 'season', title: `S${n}`, streamingOptions: { nl: [opt('netflix', 'Netflix', 'subscription', `https://www.netflix.com/title/season${n}`)] }, episodes: slEpisodes(`b${n}`, 2) })),
    },
  };
  const streamlinks = await listen((req, res, url) => {
    state.slCalls.push({ path: url.pathname, country: url.searchParams.get('country'), granularity: url.searchParams.get('series_granularity'), query: url.search, host: req.headers['x-rapidapi-host'] });
    if (req.headers['x-rapidapi-key'] !== KEYS.streamlinks) return json(res, { message: 'You are not subscribed to this API.' }, 403);
    if (state.slDown) return json(res, { message: 'Too many requests' }, 429);
    if (state.slStrict && url.searchParams.has('series_granularity')) return json(res, { message: 'Unknown parameter' }, 400);
    // Search by name, for a title that the service does not know under the TMDB number: an answer with a wrong year and one with the right
    // year (and for another title only a wrong year).
    if (url.pathname === '/shows/search/title') {
      const title = url.searchParams.get('title');
      if (state.slSearchDown) return json(res, { message: 'Boom' }, 500);
      const found = {
        Inception: [
          { itemType: 'show', showType: 'movie', title: 'Inception', releaseYear: 1950, streamingOptions: { nl: [opt('wrong', 'Wrong service', 'subscription', 'https://wrong.example/inception')] } },
          { itemType: 'show', showType: 'series', title: 'Inception', firstAirYear: 2011, streamingOptions: { nl: [opt('npostart', 'NPO Start', 'free', 'https://npo.nl/start/serie/inception')], gb: [] } },
        ],
        Toekomstfilm: [{ itemType: 'show', showType: 'movie', title: 'Toekomstfilm', releaseYear: 2005, streamingOptions: { nl: [opt('wrong', 'Wrong service', 'free', 'https://wrong.example/future')] } }],
      }[title] || [];
      return json(res, found);
    }
    if (url.pathname === '/countries/nl') return json(res, { countryCode: 'nl', services: [{ id: 'netflix', name: 'Netflix' }, { id: 'videoland', name: 'Videoland' }, { id: 'apple', name: 'Apple TV' }] });
    if (url.pathname === '/changes') {
      const at = (n) => Math.floor(Date.now() / 1000) - n * 86400;
      const c = (showId, service, days, more = {}) => ({ changeType: 'new', itemType: 'show', showId, service: { id: service.toLowerCase(), name: service }, streamingOptionType: 'subscription', timestamp: at(days), ...more });
      const wanted = url.searchParams.get('catalogs').split(',');
      const all = url.searchParams.get('item_type') === 'season' ? [c('s2', 'Netflix', 1, { itemType: 'season', season: 2 })] : [c('s1', 'Netflix', 2), c('s3', 'Videoland', 3), c('s2', 'Netflix', 9), c('s4', 'Netflix', 4), c('s5', 'Netflix', 5, { streamingOptionType: 'buy' })];
      return json(res, { changes: all.filter((x) => wanted.includes(x.service.id)), shows: { s1: { tmdbId: 'movie/155' }, s2: { tmdbId: 'tv/1399' }, s3: { tmdbId: 'movie/27205' }, s4: { title: 'Not at TMDB' }, s5: { tmdbId: 'movie/603' } }, hasMore: false });
    }
    const m = url.pathname.match(/^\/shows\/(movie|tv)\/(\d+)$/);
    const show = m && SL[`${m[1]}/${m[2]}`];
    if (!show) return json(res, { message: 'Show not found' }, 404);
    return json(res, show);
  }, () => state.delay.streamlinks);

  /* ---- Kodi (JSON-RPC) ---- */
  const kodiList = (items, idKey, url, params, pick) => {
    const all = Object.entries(items).map(([id, x]) => ({ [idKey]: Number(id), ...pick(x) }));
    const lim = params?.limits;
    const slice = lim ? all.slice(lim.start, Math.min(lim.end, lim.start + 2)) : all; // deliberately 2 per page: tests paging
    return { limits: { start: lim?.start ?? 0, end: (lim?.start ?? 0) + slice.length, total: all.length }, slice };
  };
  const makeKodi = (key) => listen((req, res, url, body) => {
    if (url.pathname !== '/jsonrpc') return json(res, {}, 404);
    const K = state[key];
    if (K.offline) return void req.socket.destroy(); // like a Kodi that is switched off: no answer at all
    if (K.down) return json(res, { error: 'kapot' }, 503);
    const want = `Basic ${Buffer.from(`${KEYS.kodiUser}:${KEYS.kodiPassword}`).toString('base64')}`;
    if (req.headers.authorization !== want) return json(res, {}, 401);
    const { method, params = {}, id } = body || {};
    K.calls.push({ method, params });
    const ok = (result) => json(res, { jsonrpc: '2.0', id, result });
    const bad = (message) => json(res, { jsonrpc: '2.0', id, error: { code: -32602, message } });
    const props = (x, list) => Object.fromEntries((list || []).filter((k) => k in x).map((k) => [k, x[k]]));
    if (method === 'JSONRPC.Ping') return ok('pong');
    if (method === 'GUI.GetProperties') return K.noGui ? json(res, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found.' } }) : ok({ currentwindow: { id: K.window ?? 10000, label: K.window >= 12000 ? 'Startup' : 'Home' } });
    if (method === 'Application.GetProperties') return ok({ version: { major: 21, minor: 1 } });
    if (method === 'VideoLibrary.GetMovies') {
      const { limits, slice } = kodiList(K.movies, 'movieid', url, params, (x) => ({ label: x.title, ...props(x, params.properties) }));
      return ok({ limits, movies: slice });
    }
    if (method === 'VideoLibrary.GetTVShows') {
      const { limits, slice } = kodiList(K.shows, 'tvshowid', url, params, (x) => ({ label: x.title, ...props(x, params.properties) }));
      return ok({ limits, tvshows: slice });
    }
    if (method === 'VideoLibrary.GetEpisodes') {
      const items = Object.fromEntries(Object.entries(K.episodes).filter(([, e]) => !params.tvshowid || e.tvshowid === params.tvshowid));
      const { limits, slice } = kodiList(items, 'episodeid', url, params, (x) => ({ label: `S${x.season}E${x.episode}`, ...props(x, params.properties) }));
      return ok({ limits, episodes: slice });
    }
    if (method === 'VideoLibrary.GetMovieDetails') {
      const m = K.movies[params.movieid];
      return m ? ok({ moviedetails: { movieid: params.movieid, label: m.title, ...props(m, params.properties) } }) : bad('Invalid params.');
    }
    if (method === 'VideoLibrary.GetEpisodeDetails') {
      const e = K.episodes[params.episodeid];
      return e ? ok({ episodedetails: { episodeid: params.episodeid, ...props(e, params.properties) } }) : bad('Invalid params.');
    }
    if (method === 'VideoLibrary.SetMovieDetails' || method === 'VideoLibrary.SetEpisodeDetails') {
      const target = method.includes('Movie') ? K.movies[params.movieid] : K.episodes[params.episodeid];
      if (!target) return bad('Invalid params.');
      for (const k of ['playcount', 'lastplayed', 'resume']) if (k in params) target[k] = params[k];
      return ok('OK');
    }
    if (method === 'Player.Open') {
      K.opens.push(params);
      K.players = [{ playerid: 1, type: 'video' }];
      return ok('OK');
    }
    if (method === 'Player.GetActivePlayers') return ok(K.players || []);
    if (method === 'Application.Quit') {
      K.quits = (K.quits || 0) + 1;
      K.players = [];
      return ok('OK');
    }
    return json(res, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found.' } });
  }, () => state.delay[key]);
  const kodi = await makeKodi('kodi');
  const kodi2 = await makeKodi('kodi2');

  /* ---- IPTV: a provider with an Xtream login ---- */
  // Names the way providers really make them: country tag, quality and year mixed up. Every movie also has a number that has nothing to do
  // with TMDB.
  const X = state.iptv;
  const XTREAM = {
    vodCats: [{ category_id: '1', category_name: 'NL | Movies' }, { category_id: '2', category_name: '4K Movies' }, { category_id: '3', category_name: 'Adult XXX 18+' }],
    vod: {
      1: [
        { stream_id: 501, name: 'NL - The Matrix (1999)', container_extension: 'mkv' },
        { stream_id: 502, name: '|NL| Inception FHD', container_extension: 'mp4' },
        { stream_id: 506, name: 'NL - The Matrix (2021)', container_extension: 'mp4' }, // other year: a different movie
        { stream_id: 505, name: 'Dune (2021)', container_extension: 'mp4' },
        { stream_id: 507, name: 'The Dark Knight (2008)', container_extension: 'mp4', tmdb: '99999' }, // number does not agree: not the same movie
      ],
      2: [
        { stream_id: 504, name: 'The Matrix 4K [NL]', container_extension: 'mkv', tmdb: '603' },
        { stream_id: 509, name: 'Kapotte Film', container_extension: 'mp4' },
      ],
      3: [{ stream_id: 599, name: 'XXX Matrix', container_extension: 'mp4' }],
    },
    seriesCats: [{ category_id: '10', category_name: 'NL | Series' }],
    series: {
      10: [
        { series_id: 701, name: 'NL - Game of Thrones (2011)', releaseDate: '2011-04-17' },
        { series_id: 702, name: 'Game of Thrones: The World', releaseDate: '2019-01-01' },
      ],
    },
    seriesInfo: {
      701: {
        1: [
          { id: 9001, episode_num: 1, season: 1, container_extension: 'mkv', title: 'Winter' },
          { id: 9002, episode_num: 2, season: 1, container_extension: 'mkv', title: "The King's Road" },
          { id: 9003, episode_num: 3, season: 1, container_extension: 'mp4', title: 'Lord Snow' },
        ],
        2: [{ id: 9011, episode_num: 1, season: 2, container_extension: 'mkv', title: 'The Northerners' }],
      },
    },
  };
  const iptv = await listen((req, res, url) => {
    X.calls.push(url.pathname + (url.searchParams.get('action') ? `?${url.searchParams.get('action')}` : '') + (url.searchParams.get('category_id') ? `&c=${url.searchParams.get('category_id')}` : ''));
    if (X.down) return json(res, { error: 'kapot' }, 503);
    const goodLogin = (u, p) => (u === KEYS.iptvUser && p === KEYS.iptvPassword) || (u === KEYS.iptvUser2 && p === KEYS.iptvPassword2);
    const stream = url.pathname.match(/^\/(movie|series)\/([^/]+)\/([^/]+)\/(\d+)\.(\w+)$/);
    if (stream) {
      X.streams.push({ kind: stream[1], id: Number(stream[4]), ext: stream[5], range: req.headers.range || null, ua: req.headers['user-agent'] || '', method: req.method, user: stream[2] });
      if (!goodLogin(decodeURIComponent(stream[2]), decodeURIComponent(stream[3]))) return json(res, {}, 403);
      if (X.streamStatus !== 200) return json(res, {}, X.streamStatus);
      if (X.endless) {
        // A stream that keeps running (a live-like connection), so that a test can see whether the app closes it.
        X.endlessOpen = (X.endlessOpen || 0) + 1;
        res.writeHead(200, { 'Content-Type': 'video/x-matroska' });
        const timer = setInterval(() => res.write(Buffer.alloc(512)), 25);
        res.on('close', () => {
          clearInterval(timer);
          X.endlessOpen--;
          X.endlessClosed = (X.endlessClosed || 0) + 1;
        });
        return;
      }
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      const headers = { 'Content-Type': 'video/x-matroska', 'Accept-Ranges': 'bytes' };
      // X.hold (ms): the second half comes later, so that a viewing lasts a while (to see how far a player got).
      const send = (body) => {
        if (req.method === 'HEAD') return res.end();
        if (!X.hold) return res.end(body);
        const half = Math.floor(body.length / 2);
        res.write(body.subarray(0, half));
        setTimeout(() => res.end(body.subarray(half)), X.hold);
      };
      if (m) {
        const start = m[1] === '' ? Math.max(0, IPTV_VIDEO.length - Number(m[2])) : Number(m[1]);
        const end = m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), IPTV_VIDEO.length - 1) : IPTV_VIDEO.length - 1;
        if (start >= IPTV_VIDEO.length) return json(res, {}, 416);
        res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${IPTV_VIDEO.length}`, 'Content-Length': end - start + 1 });
        return send(IPTV_VIDEO.subarray(start, end + 1));
      }
      res.writeHead(200, { ...headers, 'Content-Length': IPTV_VIDEO.length });
      return send(IPTV_VIDEO);
    }
    // m3u lists and loose files, like a provider that delivers without Xtream.
    if (url.pathname === '/list.m3u' || url.pathname === '/list-gz.m3u' || url.pathname === '/list-big.m3u') {
      const base = `http://${req.headers.host}`;
      const U = KEYS.iptvUser2;
      const P = KEYS.iptvPassword2;
      const body = [
        '#EXTM3U',
        '#EXTINF:-1 tvg-id="" tvg-name="The Matrix" tvg-logo="http://x/l.png" group-title="Movies, NL",NL - The Matrix (1999)',
        `${base}/film/matrix.mkv?token=${KEYS.m3uToken}`,
        '#EXTINF:-1 group-title="Movies",Inception FHD',
        `${base}/movie/${U}/${P}/602.mp4`,
        '#EXTINF:-1 group-title="Series NL",Game of Thrones S01E01',
        `${base}/series/${U}/${P}/9101.mkv`,
        '#EXTINF:-1 group-title="Series NL",Game of Thrones S01E02',
        `${base}/series/${U}/${P}/9102.mkv`,
        '#EXTINF:-1 group-title="Series NL",Game of Thrones S02E01',
        `${base}/series/${U}/${P}/9111.mp4`,
        '#EXTINF:-1 group-title="NL | Live",NPO 1 HD',
        `${base}/live/${U}/${P}/1.ts`,
        '#EXTINF:-1 group-title="NL | Live",NPO 2 HD',
        `${base}/${U}/${P}/2`,
        '#EXTINF:-1 group-title="XXX 18+",A movie for adults',
        `${base}/movie/${U}/${P}/99.mp4`,
        '#EXTINF:-1,File on the server itself',
        'file:///etc/passwd',
        '#EXTINF:-1,Without address',
        '#EXTINF:-1 group-title="Movies",Dune 2021',
        `${base}/film/dune.mp4`,
        '',
      ].join('\r\n');
      X.m3u.push(url.pathname);
      if (url.pathname === '/list-gz.m3u') {
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl', 'Content-Encoding': 'gzip' });
        return res.end(zlib.gzipSync(body));
      }
      res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
      return res.end(body);
    }
    if (url.pathname === '/no-list.html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<html><body>Welcome to our provider</body></html>');
    }
    const film = url.pathname.match(/^\/film\/(\w+)\.(\w+)$/);
    if (film) {
      X.streams.push({ kind: 'film', name: film[1], ext: film[2], token: url.searchParams.get('token'), range: req.headers.range || null, ua: req.headers['user-agent'] || '', method: req.method });
      if (film[1] === 'matrix' && url.searchParams.get('token') !== KEYS.m3uToken) return json(res, {}, 403);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': IPTV_VIDEO.length });
      return res.end(req.method === 'HEAD' ? undefined : IPTV_VIDEO);
    }
    if (url.pathname === '/loop') {
      res.writeHead(302, { Location: '/loop' });
      return res.end();
    }
    if (url.pathname === '/redirect') {
      res.writeHead(302, { Location: url.searchParams.get('to') || '/film/dune.mp4' });
      return res.end();
    }
    if (url.pathname !== '/player_api.php') return json(res, {}, 404);
    if (!goodLogin(url.searchParams.get('username'), url.searchParams.get('password'))) {
      return json(res, { user_info: { auth: 0 } });
    }
    const action = url.searchParams.get('action');
    const cat = url.searchParams.get('category_id');
    if (!action) {
      return json(res, {
        user_info: { auth: 1, status: 'Active', exp_date: String(Math.floor((Date.now() + (X.expired ? -5 : 40) * 86400e3) / 1000)), is_trial: '0', max_connections: '2', active_cons: '0' },
        server_info: { url: 'x' },
      });
    }
    const extra = Array.from({ length: X.extraCats }, (_, i) => ({ category_id: String(900 + i), category_name: `Extra ${i + 1}` }));
    if (action === 'get_vod_categories') return X.noCategories ? json(res, []) : json(res, [...XTREAM.vodCats, ...extra]);
    if (action === 'get_series_categories') return X.noCategories ? json(res, []) : json(res, [...XTREAM.seriesCats, ...extra]);
    if (action === 'get_vod_streams' || action === 'get_series') {
      if (cat && X.catStatus) return json(res, { error: 'nee' }, X.catStatus);
      if (cat && cat === X.brokenCategory) return json(res, { error: 'kapot' }, 500);
      const table = action === 'get_vod_streams' ? XTREAM.vod : XTREAM.series;
      if (cat) return json(res, table[cat] || []);
      // The whole list in one go (like a real provider): packed if asked for, and with the category number included. whole: 'ok' = good,
      // 'empty' = empty answer, 'broken' = error (500), 'refused' = 403, 'limited' = 429, 'object' = not a list, 'cut' = breaks off
      // halfway, 'part' = only a part.
      X.wholeCalls.push(action);
      if (X.whole === 'broken') return json(res, { error: 'too big' }, 500);
      if (X.whole === 'refused') return json(res, { error: 'blocked' }, 403);
      if (X.whole === 'limited') return json(res, { error: 'too many requests' }, 429);
      if (X.whole === 'object') return json(res, { error: 'too many' });
      const all = Object.entries(table).flatMap(([c, list]) => list.map((x) => ({ ...x, category_id: c })));
      const pick = X.whole === 'empty' ? [] : X.whole === 'part' ? all.slice(0, 1) : all;
      let body = Buffer.from(JSON.stringify(pick));
      if (X.whole === 'cut') body = body.subarray(0, Math.floor(body.length / 2));
      const gz = String(req.headers['accept-encoding'] || '').includes('gzip');
      res.writeHead(200, { 'Content-Type': 'application/json', ...(gz ? { 'Content-Encoding': 'gzip' } : {}) });
      return res.end(gz ? zlib.gzipSync(body) : body);
    }
    if (action === 'get_series_info') {
      state.seriesInfoCalls = (state.seriesInfoCalls || 0) + 1;
      const eps = XTREAM.seriesInfo[url.searchParams.get('series_id')];
      return eps ? json(res, { episodes: eps, info: {} }) : json(res, { episodes: [] });
    }
    return json(res, [], 200);
  }, () => state.delay.iptv);

  /* ---- OMDb ---- */
  const omdb = await listen((req, res, url) => {
    state.omdbCalls++;
    if (url.searchParams.get('apikey') !== KEYS.omdb) return json(res, { Response: 'False', Error: 'Invalid API key!' }, 401);
    if (state.omdbLimit) return json(res, { Response: 'False', Error: 'Request limit reached!' }, 401);
    const id = url.searchParams.get('i');
    if (id === 'tt0133093') {
      return json(res, {
        Title: 'The Matrix', imdbRating: '8.7', imdbVotes: '2,046,917', Metascore: '73',
        Ratings: [{ Source: 'Internet Movie Database', Value: '8.7/10' }, { Source: 'Rotten Tomatoes', Value: '83%' }, { Source: 'Metacritic', Value: '73/100' }], Response: 'True',
      });
    }
    if (id === 'tt0000002') return json(res, { Title: 'Series', imdbRating: '9.2', imdbVotes: 'N/A', Metascore: 'N/A', Ratings: [], Response: 'True' });
    return json(res, { Response: 'False', Error: 'Incorrect IMDb ID.' });
  });

  /* ---- TVmaze: GoT can only be found through TVDB (IMDb gives 404), and the lookup redirects to the series ---- */
  const tvmaze = await listen((req, res, url) => {
    state.tvmazeCalls.push(url.pathname + url.search);
    if (state.tvmazeDown) return json(res, { message: 'kapot' }, 503);
    if (url.pathname === '/lookup/shows') {
      if (url.searchParams.get('thetvdb') === '121361') {
        res.writeHead(302, { Location: '/shows/82' });
        return res.end();
      }
      return json(res, { name: 'Not Found', status: 404 }, 404);
    }
    if (url.pathname === '/shows/82') {
      const show = { id: 82, name: 'Game of Thrones', network: { name: 'HBO', country: { timezone: 'America/New_York' } }, schedule: { time: '21:00' } };
      if (url.searchParams.get('embed') === 'nextepisode') {
        show._embedded = { nextepisode: { season: 2, number: 2, name: 'Next', airtime: '21:00', airstamp: `${day(5)}T02:00:00+00:00` } };
      }
      return json(res, show);
    }
    return json(res, { name: 'Not Found', status: 404 }, 404);
  });

  return {
    state,
    urls: { tmdb: tmdb.url, plex: plex.url, jellyfin: jellyfin.url, jellyfin2: jellyfin2.url, radarr: radarr.url, sonarr: sonarr.url, streamlinks: streamlinks.url, omdb: omdb.url, tvmaze: tvmaze.url, kodi: kodi.url, kodi2: kodi2.url, iptv: iptv.url },
    close: () => [tmdb, plex, jellyfin, jellyfin2, radarr, sonarr, streamlinks, omdb, tvmaze, kodi, kodi2, iptv].forEach((s) => s.server.close()),
  };
}
