import { http } from './http.js';
import { t } from './i18n.js';

// Kodi through the JSON-RPC interface (HTTP). In Kodi: Settings > Services > Control > "Allow remote control via HTTP".
//
// Like Plex and Jellyfin, this connection returns the data in the same shape, so the rest of the app does not have to adapt to it (see
// servers.js). A movie has a movieid in Kodi, a series a tvshowid. Episodes get the reference "e<episodeid>" here, so that a reference
// itself says whether it is a movie or an episode.
//
// Kodi has one watch status (no users). In the app that belongs to one user, see "Kodi" when editing a user. If Kodi is set up more than
// once (a Kodi on the TV, one on a tablet), every one of them is a connection of its own, with a library and watch status of its own.

const num = (v) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

// "2026-12-25 20:15:00" is the local time of the Kodi player.
const when = (s) => {
  const tt = Date.parse(String(s || '').replace(' ', 'T'));
  return Number.isFinite(tt) && tt > 0 ? tt : null;
};
const stamp = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

const kindOf = (ref) => (String(ref).startsWith('e') ? 'episode' : 'movie');
const idOf = (ref) => Number(String(ref).replace(/^e/, ''));

// uniqueid is for example { imdb: "tt0133093", tmdb: "603" } or { tvdb: "121361" }.
export function kodiIds(u) {
  const x = u && typeof u === 'object' ? u : {};
  return { tmdb: num(x.tmdb), tvdb: num(x.tvdb), imdb: /^tt\d+$/.test(x.imdb || '') ? x.imdb : null };
}

const STATE_PROPS = ['resume', 'playcount', 'lastplayed', 'runtime'];
const PAGE = 500;

export function createKodi(conf) {
  let seq = 0;

  // The password can be changed in the app, so the headers are built again with every request.
  async function rpc(method, params) {
    const headers = {};
    if (conf.password) headers.Authorization = `Basic ${Buffer.from(`${conf.user || 'kodi'}:${conf.password}`).toString('base64')}`;
    const data = await http(`${conf.url}/jsonrpc`, {
      method: 'POST', headers, body: { jsonrpc: '2.0', id: ++seq, method, params }, timeout: 30000,
    });
    if (data?.error) {
      const e = new Error(t('Kodi reports an error: {v1}', { v1: data.error.message || t('unknown') }));
      e.rpc = data.error;
      throw e;
    }
    return data?.result;
  }

  async function pageAll(method, key, params) {
    const out = [];
    let start = 0;
    for (;;) {
      const r = await rpc(method, { ...params, limits: { start, end: start + PAGE } });
      const items = r?.[key] || [];
      out.push(...items);
      start += items.length;
      if (!items.length || start >= (r?.limits?.total ?? out.length)) break;
    }
    return out;
  }

  const state = (x) => ({
    watched: (x.playcount || 0) > 0,
    offset: Math.round((x.resume?.position || 0) * 1000),
    duration: Math.round((x.resume?.total || x.runtime || 0) * 1000) || null,
    ts: when(x.lastplayed),
  });

  async function details(ref) {
    const kind = kindOf(ref);
    const id = idOf(ref);
    let r;
    try {
      r = kind === 'movie'
        ? (await rpc('VideoLibrary.GetMovieDetails', { movieid: id, properties: STATE_PROPS }))?.moviedetails
        : (await rpc('VideoLibrary.GetEpisodeDetails', { episodeid: id, properties: STATE_PROPS }))?.episodedetails;
    } catch (e) {
      if (e.rpc) r = null; // Kodi does not know this number (any more)
      else throw e;
    }
    if (!r) {
      const e = new Error(t('Title not found in Kodi'));
      e.status = 404;
      throw e;
    }
    return r;
  }

  const setDetails = (ref, fields) =>
    kindOf(ref) === 'movie'
      ? rpc('VideoLibrary.SetMovieDetails', { movieid: idOf(ref), ...fields })
      : rpc('VideoLibrary.SetEpisodeDetails', { episodeid: idOf(ref), ...fields });

  const api = {
    // Checks the connection and counts what is in the library.
    async ping() {
      await rpc('JSONRPC.Ping');
      const v = (await rpc('Application.GetProperties', { properties: ['version'] }))?.version;
      const count = async (method) => (await rpc(method, { limits: { start: 0, end: 1 } }))?.limits?.total ?? 0;
      return {
        version: v ? `${v.major}.${v.minor}` : null,
        movies: await count('VideoLibrary.GetMovies'),
        shows: await count('VideoLibrary.GetTVShows'),
      };
    },

    async fetchLibrary(progress = () => {}) {
      // Title and year are used to check the link to TMDB. If an old Kodi does not know one of those fields, we read without (the numbers
      // from Kodi then count unchecked, as they used to). `extra` is what tells us whether there is anything to watch: the file of a movie
      // and the number of episodes of a series.
      const read = async (method, key, extra) => {
        const base = ['uniqueid', 'dateadded'];
        const tries = [[...base, 'title', 'originaltitle', 'year', ...extra], [...base, 'title', 'originaltitle', 'year'], base];
        for (let i = 0; ; i++) {
          try {
            return await pageAll(method, key, { properties: tries[i] });
          } catch (e) {
            if (!e.rpc || i === tries.length - 1) throw e;
          }
        }
      };
      const named = (x, ref) => ({
        ref: String(ref), ids: kodiIds(x.uniqueid), addedAt: when(x.dateadded),
        title: x.title || x.label || null, originalTitle: x.originaltitle || null, year: num(x.year), path: x.file || null,
      });
      progress(t('Kodi: reading movies'));
      const movies = await read('VideoLibrary.GetMovies', 'movies', ['file']);
      progress(t('Kodi: reading series'));
      const shows = await read('VideoLibrary.GetTVShows', 'tvshows', ['episode', 'file']);
      // The library of Kodi only counts what is there as a file: a movie without a file and a series without a single episode (for example
      // an empty folder that Radarr or Sonarr made, or what is left after the files were deleted) are not in the library. If this Kodi does
      // not tell (an old version), everything counts as it used to.
      const noFile = [];
      const has = (x, ok) => {
        if (ok) return true;
        noFile.push(x.title || x.label || String(x.movieid ?? x.tvshowid));
        return false;
      };
      return {
        movies: movies.filter((m) => has(m, !('file' in m) || !!m.file)).map((m) => named(m, m.movieid)),
        shows: shows.filter((x) => has(x, !(typeof x.episode === 'number') || x.episode > 0)).map((x) => named(x, x.tvshowid)),
        noFile,
      };
    },

    // Watch status and resume point of the Kodi user: only what has been watched or half watched.
    async fetchUser(progress = () => {}) {
      progress(t('Kodi: reading watch status of movies'));
      const movies = await pageAll('VideoLibrary.GetMovies', 'movies', { properties: STATE_PROPS });
      progress(t('Kodi: reading watch status of episodes'));
      const eps = await pageAll('VideoLibrary.GetEpisodes', 'episodes', { properties: [...STATE_PROPS, 'tvshowid', 'season', 'episode'] });
      const out = { movies: [], episodes: [] };
      for (const m of movies) {
        const s = state(m);
        if (!s.watched && !s.offset) continue;
        out.movies.push({ ref: String(m.movieid), watchedAt: s.watched ? s.ts || Date.now() : null, offset: s.offset, duration: s.duration, ts: s.ts });
      }
      for (const e of eps) {
        if (!(e.season > 0) || !(e.episode > 0) || !e.tvshowid) continue;
        const s = state(e);
        if (!s.watched && !s.offset) continue;
        out.episodes.push({
          showRef: String(e.tvshowid), ref: `e${e.episodeid}`, season: e.season, episode: e.episode,
          watchedAt: s.watched ? s.ts || Date.now() : null, offset: s.offset, duration: s.duration, ts: s.ts,
        });
      }
      return out;
    },

    // The same as fetchUser, but for one movie or one series: what this Kodi says about it right now (used just before playing).
    async fetchTitle(type, ref) {
      const out = { movies: [], episodes: [] };
      if (type === 'movie') {
        const m = await details(ref);
        const s = state(m);
        if (s.watched || s.offset) out.movies.push({ ref: String(ref), watchedAt: s.watched ? s.ts || Date.now() : null, offset: s.offset, duration: s.duration, ts: s.ts });
        return out;
      }
      for (const e of await api.episodes(ref)) {
        if (!e.watched && !e.offset) continue;
        out.episodes.push({
          showRef: String(ref), ref: e.ref, season: e.season, episode: e.episode,
          watchedAt: e.watched ? e.ts || Date.now() : null, offset: e.offset, duration: e.duration, ts: e.ts,
        });
      }
      return out;
    },

    async episodes(showRef) {
      const list = await pageAll('VideoLibrary.GetEpisodes', 'episodes', {
        tvshowid: idOf(showRef), properties: [...STATE_PROPS, 'season', 'episode'],
      });
      return list
        .filter((e) => e.season > 0 && e.episode > 0)
        .map((e) => ({ ref: `e${e.episodeid}`, season: e.season, episode: e.episode, ...state(e) }));
    },

    async item(ref) {
      return state(await details(ref));
    },

    markWatched: (ref, atMs) =>
      setDetails(ref, { playcount: 1, lastplayed: stamp(atMs || Date.now()), resume: { position: 0, total: 0 } }),
    // Also sets the resume point back to zero.
    markUnwatched: (ref) => setDetails(ref, { playcount: 0, resume: { position: 0, total: 0 } }),
    async setOffset(ref, ms) {
      if (!(ms > 0)) return setDetails(ref, { resume: { position: 0, total: 0 } });
      const d = await details(ref);
      const total = Math.round(d.resume?.total || d.runtime || 0);
      return setDetails(ref, { resume: { position: Math.round(ms / 1000), total } });
    },

    // Players that are busy now (empty = Kodi is playing nothing).
    async activePlayers() {
      const r = await rpc('Player.GetActivePlayers');
      return Array.isArray(r) ? r : [];
    },

    // Quits Kodi. On Android the system then shows the app Kodi was started from again.
    async quit() {
      await rpc('Application.Quit');
    },

    // Waits until Kodi answers, for example when the app has just started. false = it did not work within maxMs.
    async ready(maxMs = 45000) {
      const end = Date.now() + maxMs;
      for (;;) {
        try {
          await rpc('JSONRPC.Ping');
          return true;
        } catch (e) {
          if (e.status === 401) return true; // Kodi is running; the password is wrong and playback will report that in a moment
          if (Date.now() >= end) return false;
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    },

    // Kodi already answers a ping while it is still starting up: its web server is there before its screen is. Playing at that moment can
    // freeze Kodi (no picture, no remote). So after ready() we wait until Kodi shows a window of its own (normally the home screen; the
    // start-up animation has a number above 12000) and then pauseMs more, because the first moments on screen are busy with add-ons and the
    // library. A Kodi that does not know the question (an old version) or that wants a password counts as ready after the pause. false = Kodi
    // did not get there within maxMs, or stopped answering during the pause.
    async settle({ maxMs = 30000, pauseMs = 5000 } = {}) {
      const end = Date.now() + maxMs;
      const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
      for (;;) {
        let shown = false;
        try {
          const r = await rpc('GUI.GetProperties', { properties: ['currentwindow'] });
          const n = Number(r?.currentwindow?.id);
          shown = n >= 10000 && n < 12000;
        } catch (e) {
          if (e.status === 401 || e.rpc) shown = true; // we cannot ask: go by the pause alone
        }
        if (shown) break;
        if (Date.now() >= end) return false;
        await sleep(1000);
      }
      await sleep(pauseMs);
      return api.ready(10000);
    },

    // Plays an address, for example a movie from an IPTV provider that is not in Kodi's library.
    async playFile(url) {
      await rpc('Player.Open', { item: { file: url } });
    },

    // Starts a movie or episode on Kodi. With resume Kodi continues at the resume point it remembers itself; the app first sets that equal
    // to what the app knows (positionMs), so that you continue where you stopped in Plex or Jellyfin.
    async play(ref, { resume = false, positionMs = 0 } = {}) {
      if (resume && positionMs > 0) await api.setOffset(ref, positionMs);
      await rpc('Player.Open', {
        item: kindOf(ref) === 'movie' ? { movieid: idOf(ref) } : { episodeid: idOf(ref) },
        options: { resume: !!resume },
      });
    },
  };
  return api;
}
