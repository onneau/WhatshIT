import { http, httpError } from './http.js';
import { t } from './i18n.js';

// Plex and Jellyfin return the same shape, so the rest of the app does not have to adapt to them.
//
//   fetchLibrary() -> { movies: [{ref, ids, addedAt, title, originalTitle, year}], shows: [the same] } (what is on the server)
//   fetchUser(...) -> { movies: [{ref, watchedAt, offset, duration, ts}],
//                           episodes: [{showRef, ref, season, episode, watchedAt, offset, duration, ts}] }
//                         only titles this user has watched or is in the middle of.
//                         watchedAt is null if the title was only half watched; offset and duration are in ms.
//   episodes(...) -> [{ref, season, episode, watched, offset, duration}] (all episodes of one series)
//   item(...) -> {watched, offset, duration}
//
// ids = { tmdb, tvdb, imdb }, missing values are null.

const num = (v) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/* ---------------------------------- Plex ---------------------------------- */

function plexIds(item) {
  const ids = { tmdb: null, tvdb: null, imdb: null };
  const list = (item.Guid || []).map((g) => g.id || '');
  if (item.guid) list.push(item.guid); // oudere agents: com.plexapp.agents.themoviedb://603
  for (const g of list) {
    let m;
    if ((m = g.match(/tmdb:\/\/(\d+)/) || g.match(/themoviedb:\/\/(\d+)/))) ids.tmdb ??= num(m[1]);
    if ((m = g.match(/tvdb:\/\/(\d+)/) || g.match(/thetvdb:\/\/(\d+)/))) ids.tvdb ??= num(m[1]);
    if ((m = g.match(/imdb:\/\/(tt\d+)/))) ids.imdb ??= m[1];
  }
  return ids;
}

const PLEX_ID = 'com.plexapp.plugins.library';

export function createPlex(conf) {
  // token = the token of the user we are reading or writing for. Without a token we use that of the server itself.
  const call = (path, params = {}, token = conf.token) => {
    const u = new URL(conf.url + path);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
    return http(u.toString(), { headers: { 'X-Plex-Token': token, Accept: 'application/json' }, timeout: 90000 });
  };

  async function pageAll(path, params, token) {
    const out = [];
    let start = 0;
    for (;;) {
      const r = await call(path, { ...params, 'X-Plex-Container-Start': start, 'X-Plex-Container-Size': 500 }, token);
      const mc = r?.MediaContainer || {};
      const items = mc.Metadata || [];
      out.push(...items);
      start += items.length;
      const total = mc.totalSize ?? mc.size ?? out.length;
      if (!items.length || start >= total) break;
    }
    return out;
  }

  const sections = async (token) => (await call('/library/sections', {}, token))?.MediaContainer?.Directory || [];
  const secs = (v) => (v ? v * 1000 : null);

  return {
    async fetchLibrary(progress = () => {}) {
      const data = { movies: [], shows: [], noFile: [] };
      for (const s of await sections()) {
        if (s.type !== 'movie' && s.type !== 'show') continue;
        progress(t('Plex: reading {v1} from "{v2}"', { v1: s.type === 'movie' ? t('movies') : t('series'), v2: s.title || s.key }));
        for (const m of await pageAll(`/library/sections/${s.key}/all`, { includeGuids: 1 })) {
          // A series without a single episode is not something to watch (leafCount is the number of episodes).
          if (s.type === 'show' && m.leafCount === 0) {
            data.noFile.push(m.title || String(m.ratingKey));
            continue;
          }
          const entry = { ref: String(m.ratingKey), ids: plexIds(m), addedAt: secs(m.addedAt), title: m.title || null, originalTitle: m.originalTitle || null, year: num(m.year), path: m.Media?.[0]?.Part?.[0]?.file || null };
          (s.type === 'movie' ? data.movies : data.shows).push(entry);
        }
      }
      return data;
    },

    // Watch status and resume point of one user. Two targeted searches per library (watched, and in progress) instead of the whole library.
    async fetchUser(token, progress = () => {}) {
      const movies = new Map();
      const episodes = new Map();
      for (const s of await sections(token)) {
        if (s.type !== 'movie' && s.type !== 'show') continue;
        progress(t('Plex: reading watch status from "{v1}"', { v1: s.title || s.key }));
        const type = s.type === 'movie' ? 1 : 4;
        for (const filter of [{ unwatched: 0 }, { inProgress: 1 }]) {
          for (const m of await pageAll(`/library/sections/${s.key}/all`, { type, ...filter }, token)) {
            const watched = m.viewCount > 0;
            const offset = m.viewOffset || 0;
            if (!watched && !offset) continue;
            const base = {
              ref: String(m.ratingKey),
              watchedAt: watched ? secs(m.lastViewedAt) || Date.now() : null,
              offset,
              duration: m.duration || null,
              ts: secs(m.lastViewedAt),
            };
            if (s.type === 'movie') {
              movies.set(base.ref, base);
            } else if (m.parentIndex > 0 && m.index) {
              episodes.set(base.ref, { ...base, showRef: String(m.grandparentRatingKey), season: m.parentIndex, episode: m.index });
            }
          }
        }
      }
      return { movies: [...movies.values()], episodes: [...episodes.values()] };
    },

    async episodes(token, showRef) {
      const r = await call(`/library/metadata/${encodeURIComponent(showRef)}/allLeaves`, {}, token);
      return (r?.MediaContainer?.Metadata || [])
        .filter((e) => e.parentIndex > 0 && e.index)
        .map((e) => ({
          ref: String(e.ratingKey),
          season: e.parentIndex,
          episode: e.index,
          watched: e.viewCount > 0,
          offset: e.viewOffset || 0,
          duration: e.duration || null,
        }));
    },

    async item(token, ref) {
      const m = (await call(`/library/metadata/${encodeURIComponent(ref)}`, {}, token))?.MediaContainer?.Metadata?.[0];
      if (!m) {
        const e = new Error(t('Title not found on Plex'));
        e.status = 404;
        throw e;
      }
      return { watched: m.viewCount > 0, offset: m.viewOffset || 0, duration: m.duration || null };
    },

    // Plex has no date for "watched": the title counts as watched from now on.
    markWatched: (token, ref) => call('/:/scrobble', { identifier: PLEX_ID, key: ref }, token),
    // Also sets the resume point back to zero.
    markUnwatched: (token, ref) => call('/:/unscrobble', { identifier: PLEX_ID, key: ref }, token),
    setOffset: (token, ref, ms) =>
      call('/:/progress', { identifier: PLEX_ID, key: ref, time: Math.round(ms), state: 'stopped' }, token),

    // How many libraries this token sees. An answer that does not come from Plex (a web page, a proxy, another service) is not "no libraries":
    // that is an address problem, and the message says so.
    sectionCount: async (token) => {
      const r = await call('/library/sections', {}, token);
      if (!r || typeof r !== 'object' || !r.MediaContainer) {
        throw Object.assign(httpError(502, t('This address answers, but not like Plex. Check the address and the port')), { friendly: true });
      }
      return (r.MediaContainer.Directory || []).length;
    },

    // The ID of the server itself, needed for links to a title. This address asks for no access.
    async machineId() {
      const id = (await call('/identity'))?.MediaContainer?.machineIdentifier;
      if (!id) throw new Error(t('Plex returned no server identity'));
      return String(id);
    },
  };
}

/* -------------------------------- Jellyfin -------------------------------- */

function jfIds(item) {
  const p = Object.fromEntries(Object.entries(item.ProviderIds || {}).map(([k, v]) => [k.toLowerCase(), v]));
  return { tmdb: num(p.tmdb), tvdb: num(p.tvdb), imdb: /^tt\d+$/.test(p.imdb || '') ? p.imdb : null };
}

const ticksToMs = (tt) => (tt > 0 ? Math.round(tt / 10000) : 0);

export function createJellyfin(conf) {
  // The key can be changed in the app, so the headers are built again with every request.
  const authHeaders = () => ({
    'X-Emby-Token': conf.apiKey,
    Authorization: `MediaBrowser Token="${conf.apiKey}"`,
    Accept: 'application/json',
  });
  const call = (path, { method = 'GET', params = {}, body } = {}) => {
    const headers = authHeaders();
    const u = new URL(conf.url + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    return http(u.toString(), { method, headers, body, timeout: 90000 });
  };

  const when = (iso) => {
    const tt = Date.parse(iso || '');
    return Number.isFinite(tt) ? tt : null;
  };

  async function items(userId, params) {
    const out = [];
    let start = 0;
    for (;;) {
      const r = await call('/Items', {
        params: { userId, Recursive: 'true', Fields: 'ProviderIds,DateCreated', StartIndex: start, Limit: 500, ...params },
      });
      const list = r?.Items || [];
      out.push(...list);
      start += list.length;
      if (!list.length || start >= (r.TotalRecordCount ?? out.length)) break;
    }
    return out;
  }

  // Jellyfin 10.9 and newer uses different addresses than older versions. We first try the address that worked last time and switch over if
  // only the other one works (for example after a Jellyfin update).
  let legacy = false;
  async function either(modern, old) {
    const [first, second] = legacy ? [old, modern] : [modern, old];
    try {
      return await first();
    } catch (e) {
      if (e.status !== 404 && e.status !== 405) throw e;
    }
    const r = await second();
    legacy = !legacy;
    return r;
  }

  const users = async () => (await call('/Users')) || [];
  let adminId = null;
  async function libraryUserId() {
    if (adminId) return adminId;
    const list = await users();
    const admin = list.find((u) => u.Policy?.IsAdministrator) || list[0];
    if (!admin) throw new Error(t('Jellyfin has no users'));
    adminId = admin.Id;
    return adminId;
  }

  const state = (it) => ({
    watched: !!it.UserData?.Played,
    offset: ticksToMs(it.UserData?.PlaybackPositionTicks),
    duration: ticksToMs(it.RunTimeTicks) || null,
    ts: when(it.UserData?.LastPlayedDate),
  });

  return {
    // Forget what we remembered about the server, after a change of the address or the key.
    reset() {
      adminId = null;
      legacy = false;
    },
    // Has Jellyfin look for new files itself.
    async scan() {
      await call('/Library/Refresh', { method: 'POST' });
    },
    users: async () => (await users()).map((u) => ({ id: u.Id, name: u.Name, admin: !!u.Policy?.IsAdministrator })),

    // A user we may read the library with, and the ID of the server itself (for links to a title).
    adminUserId: libraryUserId,
    async serverId() {
      const id = (await call('/System/Info/Public'))?.Id;
      if (!id) throw new Error(t('Jellyfin returned no server ID'));
      return String(id);
    },

    async fetchLibrary(progress = () => {}) {
      const uid = await libraryUserId();
      progress(t('Jellyfin: reading movies'));
      const movies = await items(uid, { IncludeItemTypes: 'Movie', Fields: 'ProviderIds,DateCreated,Path' });
      progress(t('Jellyfin: reading series'));
      const shows = await items(uid, { IncludeItemTypes: 'Series', Fields: 'ProviderIds,DateCreated,Path' });
      const entry = (m) => ({ ref: m.Id, ids: jfIds(m), addedAt: when(m.DateCreated), title: m.Name || null, originalTitle: m.OriginalTitle || null, year: num(m.ProductionYear), path: m.Path || null });
      // Virtual items are what Jellyfin knows about but does not have as a file (missing episodes, for example).
      const noFile = [];
      const real = (m) => {
        if (m.LocationType !== 'Virtual') return true;
        noFile.push(m.Name || m.Id);
        return false;
      };
      // A series folder that Sonarr made (with only a tvshow.nfo in it) is a series for Jellyfin, but not a real one: it has no episode as a
      // file. Which series have at least one is read from the episodes that are not virtual. If that cannot be read (an error), every series
      // counts, as before.
      let withEpisodes = null;
      try {
        const ids = new Set();
        for (const e of await items(uid, { IncludeItemTypes: 'Episode', IsVirtualItem: 'false', Fields: '' })) if (e.SeriesId) ids.add(e.SeriesId);
        withEpisodes = ids;
      } catch { /* every series counts */ }
      const hasEpisode = (m) => {
        if (!withEpisodes || withEpisodes.has(m.Id)) return true;
        noFile.push(m.Name || m.Id);
        return false;
      };
      return { movies: movies.filter(real).map(entry), shows: shows.filter(real).filter(hasEpisode).map(entry), noFile };
    },

    async fetchUser(userId, progress = () => {}) {
      progress(t('Jellyfin: reading watch status'));
      const get = async (type) => {
        const byId = new Map();
        for (const Filters of ['IsPlayed', 'IsResumable']) {
          for (const it of await items(userId, { IncludeItemTypes: type, Filters })) byId.set(it.Id, it);
        }
        return [...byId.values()];
      };
      const [movies, eps] = await Promise.all([get('Movie'), get('Episode')]);
      const out = { movies: [], episodes: [] };
      for (const m of movies) {
        const s = state(m);
        if (!s.watched && !s.offset) continue;
        out.movies.push({ ref: m.Id, watchedAt: s.watched ? s.ts || Date.now() : null, offset: s.offset, duration: s.duration, ts: s.ts });
      }
      for (const e of eps) {
        if (!e.SeriesId || !(e.ParentIndexNumber > 0) || !e.IndexNumber) continue;
        const s = state(e);
        if (!s.watched && !s.offset) continue;
        out.episodes.push({
          showRef: e.SeriesId,
          ref: e.Id,
          season: e.ParentIndexNumber,
          episode: e.IndexNumber,
          watchedAt: s.watched ? s.ts || Date.now() : null,
          offset: s.offset,
          duration: s.duration,
          ts: s.ts,
        });
      }
      return out;
    },

    // The Jellyfin apps that are open and can be controlled from here (a phone, a TV). A closed app no longer has a connection, so it drops
    // out by itself. Newest activity first.
    async sessions(userId) {
      const list = (await call('/Sessions')) || [];
      return list
        .filter((s) => s.SupportsRemoteControl && s.IsActive !== false && (!userId || s.UserId === userId))
        .map((s) => ({ id: s.Id, client: String(s.Client || ''), device: String(s.DeviceName || ''), lastActive: when(s.LastActivityDate) }))
        .sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0));
    },

    // Tells an open Jellyfin app to play an item (from a point on, if you give a position). The Jellyfin apps cannot open an item through a link.
    playOn: (sessionId, itemId, positionMs = 0) =>
      call(`/Sessions/${encodeURIComponent(sessionId)}/Playing`, {
        method: 'POST',
        params: { playCommand: 'PlayNow', itemIds: itemId, startPositionTicks: positionMs > 0 ? Math.round(positionMs) * 10000 : undefined },
      }),

    async episodes(userId, seriesId) {
      const r = await call(`/Shows/${encodeURIComponent(seriesId)}/Episodes`, { params: { userId, isMissing: 'false' } });
      return (r?.Items || [])
        .filter((e) => e.ParentIndexNumber > 0 && e.IndexNumber)
        .map((e) => ({ ref: e.Id, season: e.ParentIndexNumber, episode: e.IndexNumber, ...state(e) }));
    },

    async item(userId, id) {
      const r = await call('/Items', { params: { userId, Ids: id } });
      const it = r?.Items?.[0];
      if (!it) {
        const e = new Error(t('Title not found on Jellyfin'));
        e.status = 404;
        throw e;
      }
      return state(it);
    },

    markWatched: (userId, id, atMs) =>
      either(
        () => call(`/UserPlayedItems/${encodeURIComponent(id)}`, { method: 'POST', params: { userId, datePlayed: atMs ? new Date(atMs).toISOString() : undefined } }),
        () => call(`/Users/${encodeURIComponent(userId)}/PlayedItems/${encodeURIComponent(id)}`, { method: 'POST', params: { datePlayed: atMs ? new Date(atMs).toISOString() : undefined } }),
      ),
    markUnwatched: (userId, id) =>
      either(
        () => call(`/UserPlayedItems/${encodeURIComponent(id)}`, { method: 'DELETE', params: { userId } }),
        () => call(`/Users/${encodeURIComponent(userId)}/PlayedItems/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      ),
    setOffset: (userId, id, ms) =>
      either(
        () => call(`/UserItems/${encodeURIComponent(id)}/UserData`, { method: 'POST', params: { userId }, body: { PlaybackPositionTicks: Math.round(ms) * 10000 } }),
        () => call(`/Users/${encodeURIComponent(userId)}/Items/${encodeURIComponent(id)}/UserData`, { method: 'POST', body: { PlaybackPositionTicks: Math.round(ms) * 10000 } }),
      ),
  };
}
