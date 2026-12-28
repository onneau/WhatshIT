import crypto from 'node:crypto';
import { httpError, pool } from './http.js';
import { tx } from './db.js';
import { iptvBase } from './config.js';
import { m3uReader, toRows } from './m3u.js';
import { normTitle, parseName } from './iptv-name.js';
import { arrayReader } from './jsonarray.js';
import { parseSafeUrl, readChunks, readLines, readText, safeRequest } from './safe-net.js';
import { NO_LOG } from './applog.js';
import { t, tn, fmtNum, locale } from './i18n.js';
import brand from './brand.js';

export { parseName, normTitle };

// IPTV sources. A source is an Xtream login (server, user name, password) or an m3u list, and belongs to one user. Source 0 is the provider
// from Settings: it belongs to the administrator. The app does three things with it:
//   1. read the list of movies and series (only names and numbers, no video) into the tables iptv_items and iptv_episodes;
//   2. for a title, look up whether the source has it, by TMDB number or else by title and year;
//   3. hand the movie or episode to Kodi or to a player on your phone, through the app itself. The address with your
//      login details never leaves the server: players get an address of the app (/iptv/...), and the app fetches
//      the video from the provider.
// Users' sources are addresses that someone types in themselves. All connections to them therefore go through safe-net.js, which refuses
// addresses on your own network (see there). Login details never end up in an API response, in the log or in an error message.

const HOUR = 3600e3;
// A provider blocks anyone who asks too often. That is why we check at most once a day whether anything has changed, and after a failed
// attempt just the same: trying again after a refusal only makes it worse.
export const MAX_AGE = 24 * HOUR;
const MIN_GAP = 30 * 60e3; // whoever deliberately wants to read again (button, API) waits this long after the previous attempt
const STREAM_TTL = 24 * 3600; // how long a play address works (seconds)
const MAX_ENTRIES = 400000; // we do not read more entries than this per source
const MAX_JSON = 80 * 1024 * 1024;
const MAX_LIST = 400 * 1024 * 1024; // a whole list in one response: we read it piece by piece, so this is not a memory limit
const WHOLE_TIMEOUT = 5 * 60e3; // how long fetching a whole list may take before we continue per category
const BATCH = 2000; // this many entries per time into the database
const PER_CATEGORY = 2; // requests at the same time when we have to read per category
const GIVE_UP_AFTER = 5; // this many categories failing in a row: the provider does not want it, we stop asking
const MAX_M3U = 250 * 1024 * 1024;
const MAX_PARALLEL = 2; // read this many lists at the same time
const EDIT_LIMIT = { n: 12, per: 10 * 60e3 }; // adding and changing: 12 times per 10 minutes per user

// We skip adult categories: they do not help when looking for a movie or series.
const SKIP_CATEGORY = /\b(adult|adults|xxx|porn|erotic)\b|18\s*\+/i;

const num = (v) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const yearOf = (v) => {
  const m = /^(\d{4})/.exec(String(v ?? '').trim());
  const y = m ? Number(m[1]) : 0;
  return y >= 1900 && y <= 2100 ? y : null;
};
const cleanExt = (v) => (/^[a-z0-9]{2,5}$/i.test(String(v || '')) ? String(v).toLowerCase() : 'mp4');
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const friendly = (status, message) => Object.assign(httpError(status, message), { friendly: true });
// An answer from the provider with "no" (4xx): no access, too many requests, not found. Then do not retry or try differently.
const refused = (e) => e?.status >= 400 && e.status < 500;
const hostOf = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return '';
  }
};

export function createIptv({ db, conf, enabled, log }) {
  const ua = () => conf.userAgent || brand.name;
  // Technical log for the administrator (see applog.js). The provider from Settings gets address and counts; a user's source stays
  // anonymous: no address, no name, no counts, only that and how it went.
  const L = log || NO_LOG;
  // trace(src, level, text, detail, public): the provider from Settings gets everything. A user's source only gets the (anonymous) text
  // given in `public`, and otherwise nothing: no address, no counts, no names of categories.
  const trace = (src, level, msg, detail, anon) => {
    if (src.id === 0) L.add(level, 'iptv', t('Provider {host}: {message}', { host: hostOf(src.url) || 'IPTV', message: msg }), detail);
    else if (anon) L.add(level, 'iptv', t("A user's source: {anon}", { anon }));
  };
  const sec = (ms) => `${fmtNum(ms / 1000, 1)} s`;
  const size = (n) => (n >= 1048576 ? `${fmtNum(n / 1048576, 1)} MB` : `${n > 0 ? Math.max(1, Math.round(n / 1024)) : 0} kB`);
  const live = new Set(); // streams that are running now: { res, kodi, src, key, since }
  // One title that is playing is one playback, however many requests the player makes for it (seeking, reading the end of the file). Several
  // playbacks at once are what a provider counts as connections. An entry that is still there after half a day was lost, not playing.
  const STALE = 12 * HOUR;
  // What happened with each title lately, per source: when it was first opened, when the last stream of it closed and whether the
  // provider cut it (nobody reading for two minutes, for example while paused) or the player closed it. Whoever asks afterwards
  // whether something was watched to the end (iptvwatch.js) reads it here. Only a key and times: no title, no user.
  const activity = new Map(); // "source|kind:id" -> { opened, closed, cut }
  const noteOpen = (e) => {
    const k = `${e.src}|${e.key}`;
    const a = activity.get(k);
    if (a && (a.closed === null || Date.now() - a.closed < 6 * HOUR)) {
      if (a.closed !== null && Date.now() - a.closed > 30e3) Object.assign(a, { pos: null, long: 0 }); // played again (not a player that seeks): what we knew about last time no longer counts
      Object.assign(a, { closed: null, lastOpen: Date.now() });
    } else activity.set(k, { opened: Date.now(), lastOpen: Date.now(), closed: null, cut: false, pos: null, long: 0 });
    if (activity.size > 500) {
      for (const [key, v] of activity) if (v.closed !== null && Date.now() - v.closed > 24 * HOUR) activity.delete(key);
    }
  };
  // How far a player got is not told to us, but it can be seen from how much of the file it was sent. A player makes several requests for
  // one title: a short one for the index at the end of the file, and one long one that it keeps reading while it plays (a new one after
  // every seek). The long one that was opened last is the playing; where it stopped is where the file was read up to.
  const MAIN_BYTES = 2 * 1024 * 1024;
  const noteClose = (e) => {
    const a = activity.get(`${e.src}|${e.key}`);
    if (a && e.total > 0 && e.sent >= Math.min(MAIN_BYTES, e.total * 0.05)) {
      a.long = (a.long || 0) + 1;
      // end: it was sent (nearly) to the end of the file, and a good part of it (not just the index at the end that a player reads first).
      // That is what a player does that plays a video to the end; a player that is stopped halfway has not read the rest.
      const end = e.start + e.sent >= e.total - Math.min(64 * 1024, e.total * 0.001) && e.sent >= e.total * 0.05;
      if (!a.pos || e.since >= a.pos.since) a.pos = { since: e.since, start: e.start, offset: Math.min(e.total, e.start + e.sent), total: e.total, wall: Date.now() - e.since, end };
    }
    if ([...live].some((o) => o !== e && o.src === e.src && o.key === e.key)) return; // another request of the same title is still open
    if (a) Object.assign(a, { closed: Date.now(), cut: !!e.cut });
  };
  const playingKeys = (srcId, exceptKey) => {
    const keys = new Set();
    for (const e of live) if (e.src === srcId && e.key !== exceptKey && Date.now() - e.since < STALE) keys.add(e.key);
    return keys;
  };
  const streaming = (srcId) => [...live].some((e) => e.src === srcId && Date.now() - e.since < STALE);
  // How many titles may play at the same time at this source (0 = not watched). Only the provider from Settings has this setting.
  const limitOf = (src) => (src.id === 0 ? Number(conf.maxStreams) || 0 : 0);
  const episodesCache = new Map(); // "source:series" -> { list, until }

  /* ---- sources ---- */

  // Source 0: the provider from Settings. It follows the settings live, so it is not in the database.
  const settingsSource = () =>
    enabled.iptv ? { id: 0, kind: 'xtream', url: conf.url, user: conf.user, password: conf.password, secret: '', owner: null, label: 'IPTV', trusted: true } : null;
  const fromRow = (r) => ({
    id: Number(r.id),
    kind: r.kind,
    url: r.url,
    user: r.username || '',
    password: r.password || '',
    secret: r.secret,
    owner: Number(r.user_id),
    label: r.label,
    trusted: false,
    row: r,
  });
  const rowById = db.prepare('SELECT s.* FROM iptv_sources s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND u.disabled = 0');
  const rowsOf = db.prepare('SELECT * FROM iptv_sources WHERE user_id = ? ORDER BY id');
  const rowsDue = db.prepare('SELECT s.* FROM iptv_sources s JOIN users u ON u.id = s.user_id WHERE u.disabled = 0 ORDER BY COALESCE(s.refreshed_at, 0), s.id');
  const anyRow = db.prepare('SELECT 1 FROM iptv_sources s JOIN users u ON u.id = s.user_id WHERE u.disabled = 0 LIMIT 1');

  const isAdmin = (user) => user?.role === 'admin';
  // The sources this user may use: their own, and as administrator also the provider from Settings. Other people's sources are never
  // visible, not even to the administrator.
  function sourcesFor(user) {
    const own = rowsOf.all(Number(user.id)).map(fromRow);
    const s0 = isAdmin(user) ? settingsSource() : null;
    return s0 ? [s0, ...own] : own;
  }
  const resolve = (user, id) => sourcesFor(user).find((s) => s.id === Number(id)) || null;
  const byId = (id) => {
    if (Number(id) === 0) return settingsSource();
    const r = rowById.get(Number(id));
    return r ? fromRow(r) : null;
  };

  /* ---- verbinden ---- */

  const allowPrivate = (src) => src.trusted || conf.allowPrivate;
  const open = (src, url, o = {}) =>
    safeRequest(url, {
      method: o.method || 'GET',
      headers: { 'User-Agent': ua(), 'Accept-Encoding': 'identity', ...(o.headers || {}) },
      timeoutMs: o.timeoutMs || 20000,
      idleMs: o.idleMs || o.timeoutMs || 20000,
      signal: o.signal,
      allowPrivate: allowPrivate(src),
    });
  const refuse = (res) => {
    res.stream.destroy();
    if (res.status === 401 || res.status === 403) {
      return friendly(res.status, t('The provider refuses access (HTTP {status}). Check the username, password and subscription, and whether you have been blocked temporarily.', { status: res.status }));
    }
    if (res.status === 429) {
      return friendly(res.status, t('The provider says too many requests have been made (HTTP 429) and is holding {app} back for a while. {app} will only try again in a day.'));
    }
    return Object.assign(httpError(res.status, `HTTP ${res.status}`), {});
  };

  // The requests to an Xtream provider (player_api.php). Error messages never contain the address, because the password is in it.
  async function call(src, action, params = {}) {
    const qs = new URLSearchParams({ username: src.user, password: src.password, ...(action ? { action } : {}), ...params });
    const what = action ? action + (params.category_id != null ? t(' category {id}', { id: params.category_id }) : '') : t('checking login');
    const t0 = Date.now();
    let res;
    try {
      res = await open(src, `${src.url}/player_api.php?${qs}`, { timeoutMs: 60000, idleMs: 60000, signal: AbortSignal.timeout(120000) });
    } catch (e) {
      trace(src, 'warn', t('{what}: no response after {v2} ({message})', { what, v2: sec(Date.now() - t0), message: e.message }), undefined, t('no response after {v1}', { v1: sec(Date.now() - t0) }));
      throw e;
    }
    if (res.status >= 400) {
      trace(src, 'warn', t('{what}: HTTP {status} after {time}', { what, status: res.status, time: sec(Date.now() - t0) }), { status: res.status }, `HTTP ${res.status}`);
      throw refuse(res);
    }
    let text;
    try {
      text = await readText(res, MAX_JSON);
    } catch (e) {
      trace(src, 'warn', t('{what}: reading the response failed after {time} ({message})', { what, time: sec(Date.now() - t0), message: e.message }), undefined, t('reading the response failed after {time}', { time: sec(Date.now() - t0) }));
      throw e;
    }
    trace(src, 'debug', t('{what}: HTTP {status}, {size} in {time}', { what, status: res.status, size: size(text.length), time: sec(Date.now() - t0) }));
    let r = text;
    try {
      r = JSON.parse(text);
    } catch { /* not JSON: the caller judges it */ }
    // With a wrong login an Xtream server simply answers with HTTP 200 and auth: 0.
    if (r && !Array.isArray(r) && typeof r === 'object' && r.user_info && Number(r.user_info.auth) === 0) {
      throw friendly(401, t('The provider does not accept this username or password'));
    }
    return r;
  }

  /* ---- signed addresses ---- */

  // A player gets /iptv/<source>/<kind>/<number>.<type>?e=<expires>&t=<signature>. The signature depends on the source and on the login
  // details: whoever tries to guess another number does not get through, after another password old addresses stop working, and an address
  // works for one day at most. A player cannot send a cookie, so the signature is the key.
  const secretOf = (src) => crypto.createHash('sha256').update([`${brand.slug}-iptv-2`, src.id, src.url, src.user, src.password, src.secret].join('\0')).digest();
  const sign = (src, path, exp) => crypto.createHmac('sha256', secretOf(src)).update(`${path}\0${exp}`).digest('hex').slice(0, 32);
  function streamPath(src, kind, id, ext, now = Date.now()) {
    const exp = Math.floor(now / 1000) + STREAM_TTL;
    const path = `${src.id}/${kind}/${id}.${ext}`;
    return `/iptv/${path}?e=${exp}&t=${sign(src, path, exp)}`;
  }
  // Returns the source if the address is right, not expired and the source still exists; otherwise null.
  function verify(srcId, kind, id, ext, e, tt, now = Date.now()) {
    if (typeof tt !== 'string' || !/^\d{1,12}$/.test(String(e))) return null;
    const exp = Number(e);
    const left = exp - Math.floor(now / 1000);
    if (left <= 0 || left > STREAM_TTL + 60) return null;
    const src = byId(srcId);
    if (!src) return null;
    const want = Buffer.from(sign(src, `${src.id}/${kind}/${id}.${ext}`, exp));
    const got = Buffer.from(tt);
    return want.length === got.length && crypto.timingSafeEqual(want, got) ? src : null;
  }

  /* ---- reading the list ---- */

  const upsert = db.prepare(
    `INSERT INTO iptv_items(source_id, kind, ext_id, name, norm, year, tmdb_id, ext, category, url, seen_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_id, kind, ext_id) DO UPDATE SET name = excluded.name, norm = excluded.norm, year = excluded.year,
       tmdb_id = excluded.tmdb_id, ext = excluded.ext, category = excluded.category, url = excluded.url, seen_at = excluded.seen_at`,
  );
  const upsertEp = db.prepare(
    `INSERT INTO iptv_episodes(source_id, series_id, season, episode, ep_id, ext, title, url, seen_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_id, ep_id) DO UPDATE SET series_id = excluded.series_id, season = excluded.season, episode = excluded.episode,
       ext = excluded.ext, title = excluded.title, url = excluded.url, seen_at = excluded.seen_at`,
  );
  const dropStale = db.prepare('DELETE FROM iptv_items WHERE source_id = ? AND kind = ? AND seen_at < ?');
  const dropStaleAll = db.prepare('DELETE FROM iptv_items WHERE source_id = ? AND seen_at < ?');
  const dropStaleEps = db.prepare('DELETE FROM iptv_episodes WHERE source_id = ? AND seen_at < ?');
  const dropItems = db.prepare('DELETE FROM iptv_items WHERE source_id = ?');
  const dropEps = db.prepare('DELETE FROM iptv_episodes WHERE source_id = ?');
  const counts = db.prepare('SELECT kind, COUNT(*) AS n, MAX(seen_at) AS at FROM iptv_items WHERE source_id = ? GROUP BY kind');
  const byTmdb = db.prepare('SELECT * FROM iptv_items WHERE source_id = ? AND kind = ? AND tmdb_id = ? LIMIT 8');
  const byNorm = db.prepare('SELECT * FROM iptv_items WHERE source_id = ? AND kind = ? AND norm = ? AND (tmdb_id IS NULL OR tmdb_id = ?) LIMIT 8');
  const itemById = db.prepare('SELECT * FROM iptv_items WHERE source_id = ? AND kind = ? AND ext_id = ?');
  const epsOf = db.prepare('SELECT season, episode, ep_id, ext, title FROM iptv_episodes WHERE source_id = ? AND series_id = ? ORDER BY season, episode, ep_id');
  const epUrl = db.prepare('SELECT url FROM iptv_episodes WHERE source_id = ? AND ep_id = ?');
  const markRow = db.prepare('UPDATE iptv_sources SET refreshed_at = ?, status = ?, status_ok = ? WHERE id = ?');
  const startRow = db.prepare('UPDATE iptv_sources SET refreshed_at = ? WHERE id = ?');
  const stillThere = db.prepare('SELECT 1 FROM iptv_sources WHERE id = ?');

  // The last attempt (succeeded or not) to read a source: { at, ok, message }, or null if there never was one. For a user's source that is
  // in its row; for the provider from Settings in iptv_attempts. From before this table existed we only know the last sync: we count that
  // as an attempt, so that an update does not immediately mean a new round at the provider.
  const attemptOf = db.prepare('SELECT attempted_at, ok, message FROM iptv_attempts WHERE source_id = 0');
  const attemptSet = db.prepare(
    `INSERT INTO iptv_attempts(source_id, attempted_at, ok, message) VALUES(0, ?, ?, ?)
     ON CONFLICT(source_id) DO UPDATE SET attempted_at = excluded.attempted_at, ok = excluded.ok, message = excluded.message`,
  );
  const lastSyncOf = db.prepare("SELECT finished_at, ok, message FROM sync_log WHERE source = 'iptv' ORDER BY id DESC LIMIT 1");
  function lastAttempt(src) {
    if (src.id === 0) {
      const r = attemptOf.get();
      if (r) return r.attempted_at ? { at: Number(r.attempted_at), ok: !!r.ok, message: r.message || '' } : null;
      const l = lastSyncOf.get();
      return l?.finished_at && summary(0).at ? { at: Number(l.finished_at), ok: !!l.ok, message: l.message || '' } : null;
    }
    const r = src.row;
    return r?.refreshed_at ? { at: Number(r.refreshed_at), ok: !!r.status_ok, message: r.status || '' } : null;
  }
  function noteStart(src) {
    if (src.id === 0) attemptSet.run(Date.now(), 0, t('The previous attempt was not finished'));
    else startRow.run(Date.now(), src.id);
  }
  function noteEnd(src, ok, message) {
    if (src.id === 0) attemptSet.run(Date.now(), ok ? 1 : 0, String(message).slice(0, 500));
    else markRow.run(Date.now(), message, ok ? 1 : 0, src.id);
  }
  const when = (ms) => new Date(ms).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  function toRow(src, kind, x, category, now) {
    if (!x || typeof x !== 'object') return null;
    const id = num(kind === 'movie' ? x.stream_id : x.series_id);
    const name = typeof x.name === 'string' ? x.name.trim() : '';
    if (!id || !name) return null;
    const p = parseName(name);
    if (!p.norm) return null;
    const year = p.year || (kind === 'tv' ? yearOf(x.releaseDate ?? x.release_date) : null) || yearOf(x.year);
    return [src.id, kind, id, name.slice(0, 200), p.norm, year, num(x.tmdb ?? x.tmdb_id), kind === 'movie' ? cleanExt(x.container_extension) : null, category || null, null, now];
  }

  function summary(sourceId = 0) {
    const rows = counts.all(Number(sourceId));
    const n = (k) => rows.find((r) => r.kind === k)?.n || 0;
    const at = Math.max(0, ...rows.map((r) => r.at || 0));
    return { movies: n('movie'), shows: n('tv'), at: at || null };
  }
  const nf = new Intl.NumberFormat(locale());
  const describe = (s) =>
    t('{v1} movies and {v2} series in the catalogue', { v1: nf.format(s.movies), v2: nf.format(s.shows) }) +
    (s.at ? t(', fetched on {v1}', { v1: new Date(s.at).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) }) : '');

  const KINDS = [
    { kind: 'movie', cats: 'get_vod_categories', list: 'get_vod_streams', label: t('movies') },
    { kind: 'tv', cats: 'get_series_categories', list: 'get_series', label: 'series' },
  ];

  // One request for the whole list of a kind, processed right away while it comes in: the list is never in memory all at once. That is much
  // faster than one request per category, because most of the time goes into waiting for the provider. Returns the number of stored
  // entries; throws an error if the provider cannot do this (properly).
  async function readWhole(src, k, names, skip, state, now, say, mine) {
    const qs = new URLSearchParams({ username: src.user, password: src.password, action: k.list });
    // Compressed (gzip) such a list is a tenth of the size; we unpack it on the way.
    const t0 = Date.now();
    let res;
    try {
      res = await open(src, `${src.url}/player_api.php?${qs}`, { timeoutMs: 120000, idleMs: 60000, signal: AbortSignal.timeout(WHOLE_TIMEOUT), headers: { 'Accept-Encoding': 'gzip' } });
    } catch (e) {
      trace(src, 'warn', t('{label}: whole list: no response after {v2} ({message})', { label: k.label, v2: sec(Date.now() - t0), message: e.message }), undefined, t('list: no response after {v1}', { v1: sec(Date.now() - t0) }));
      throw e;
    }
    const firstByte = Date.now() - t0;
    if (res.status >= 400) {
      trace(src, 'warn', t('{label}: whole list: HTTP {status} after {time}', { label: k.label, status: res.status, time: sec(firstByte) }), { status: res.status }, t('list: HTTP {status}', { status: res.status }));
      throw refuse(res);
    }
    const socket = res.stream.socket;
    let chars = 0;
    let batch = [];
    const flush = () => {
      if (!batch.length) return;
      const rows = batch;
      batch = [];
      tx(db, () => {
        for (const r of rows) upsert.run(...r);
      });
    };
    const reader = arrayReader((x) => {
      if (state.total >= MAX_ENTRIES) return false;
      const cid = x && typeof x === 'object' ? String(x.category_id ?? '') : '';
      if (skip.has(cid)) return true;
      const row = toRow(src, k.kind, x, names.get(cid) || '', now);
      if (!row) return true;
      batch.push(row);
      state.total++;
      mine.n++;
      if (batch.length >= BATCH) {
        flush();
        say(t('IPTV: reading {label} ({n})', { label: k.label, n: nf.format(mine.n) }));
      }
      return true;
    });
    try {
      await readChunks(res, (tt) => { chars += tt.length; return reader.push(tt); }, MAX_LIST);
    } catch (e) {
      trace(src, 'warn', t('{label}: reading the whole list failed after {time} ({message})', { label: k.label, time: sec(Date.now() - t0), message: e.message }), { status: res.status, unpacked_chars: chars, titles_so_far: mine.n }, t('reading the list failed after {time}', { time: sec(Date.now() - t0) }));
      throw e;
    } finally {
      flush(); // what we already had is fine; after a failure we read per category next and that overwrites it again
    }
    if (!reader.started()) {
      trace(src, 'warn', t('{label}: whole list: unexpected response (not a list) after {v2}', { label: k.label, v2: sec(Date.now() - t0) }), { status: res.status, type: String(res.headers['content-type'] || '').slice(0, 60), unpacked_chars: chars });
      throw new Error(t('unexpected response'));
    }
    if (!reader.complete()) {
      trace(src, 'warn', t('{label}: whole list stopped halfway after {v2}', { label: k.label, v2: sec(Date.now() - t0) }), { status: res.status, unpacked_chars: chars, titles_so_far: mine.n });
      throw new Error(t('the list stopped halfway'));
    }
    trace(src, 'info', t('{label}: whole list read in {time}', { label: k.label, time: sec(Date.now() - t0) }), {
      status: res.status,
      encoding: String(res.headers['content-encoding'] || t('not unpacked')),
      received: socket ? size(socket.bytesRead) : null, // including the head of the response
      unpacked: size(chars),
      wait_for_first_response: sec(firstByte),
      titles_stored: mine.n,
      categories: names.size,
      categories_skipped: skip.size,
    });
    return mine.n;
  }

  // The same list per category, for providers that do not give the whole list at once (too big, empty or cut off). If the provider says no
  // (login refused, too many requests) or a few fail in a row, we stop immediately: sending hundreds of requests to a provider that is
  // already holding us back only makes the block longer. halt is shared by movies and series: if one stops, the other does not ask any more
  // either.
  async function readPerCategory(src, k, jobs, state, now, say, problems, halt) {
    const t0 = Date.now();
    trace(src, 'info', t('{label}: reading per category ({length} categories, {PER_CATEGORY} at a time)', { label: k.label, length: jobs.length, PER_CATEGORY }));
    let done = 0;
    let failed = 0;
    let streak = 0; // failures in a row
    await pool(jobs, PER_CATEGORY, async (c) => {
      if (halt.stopped) {
        failed++; // not asked, so not read either
        return;
      }
      try {
        if (state.total >= MAX_ENTRIES) return;
        const list = await call(src, k.list, c.id != null ? { category_id: c.id } : {});
        if (!Array.isArray(list)) throw new Error(t('unexpected response'));
        tx(db, () => {
          for (const x of list) {
            if (state.total >= MAX_ENTRIES) break;
            const row = toRow(src, k.kind, x, c.name, now);
            if (row) {
              upsert.run(...row);
              state.total++;
            }
          }
        });
        streak = 0;
      } catch (e) {
        failed++;
        streak++;
        if (failed <= 2) problems.push(`${k.label}${c.name ? ` (${c.name})` : ''}: ${e.message}`);
        if (!halt.stopped && (refused(e) || streak >= GIVE_UP_AFTER)) {
          halt.stopped = true;
          problems.push(t('{label}: stopped to avoid burdening the provider further', { label: k.label }));
        }
      }
      say(t('IPTV: reading {label} ({done}/{total})', { label: k.label, done: ++done, total: jobs.length }));
    });
    trace(src, failed ? 'warn' : 'info', t('{label}: read per category: {done} of {total} succeeded in {time}{halted}', { label: k.label, done: jobs.length - failed, total: jobs.length, time: sec(Date.now() - t0), halted: halt.stopped ? t(', stopped to avoid burdening the provider') : '' }));
    return failed;
  }

  // Reads the list of an Xtream provider. First the whole list in one request (movies and series together); if that fails or does not add
  // up, per category.
  async function readXtream(src, progress) {
    const now = Date.now();
    const problems = [];
    let skippedCats = 0;
    const state = { total: 0 };
    const say = (m) => progress(src.id === 0 ? m : t("IPTV: reading a user's list"));

    // Step 1 per kind: the categories and then the whole list.
    async function attempt(k) {
      let cats = [];
      try {
        const got = await call(src, k.cats);
        cats = Array.isArray(got) ? got.filter((c) => c && c.category_id != null).slice(0, 1000) : [];
      } catch (e) {
        if (e.friendly) throw e; // wrong login: that is the whole message, not per kind
        trace(src, 'warn', t('{label}: reading categories failed ({message})', { label: k.label, message: e.message }));
        problems.push(t('{label}: reading categories failed ({message})', { label: k.label, message: e.message }));
        return null;
      }
      const wanted = cats.filter((c) => !SKIP_CATEGORY.test(String(c.category_name || '')));
      skippedCats += cats.length - wanted.length;
      const names = new Map(cats.map((c) => [String(c.category_id), String(c.category_name || '')]));
      const skip = new Set(cats.filter((c) => !wanted.includes(c)).map((c) => String(c.category_id)));
      const before = counts.all(src.id).find((r) => r.kind === k.kind)?.n || 0;
      trace(src, 'info', t('{label}: {length} categories{v3}; now asking for the whole list (last time {before} titles)', { label: k.label, length: cats.length, v3: cats.length - wanted.length ? t(', {v1} adult skipped', { v1: cats.length - wanted.length }) : '', before }));
      say(t('IPTV: reading {label}', { label: k.label }));
      const mine = { n: 0 }; // what this attempt brought in
      const out = { k, wanted, failed: 0, ok: false, mine };
      let stored = 0;
      try {
        stored = await readWhole(src, k, names, skip, state, now, say, mine);
      } catch (e) {
        // Continuing per category is for a list that is too big or too slow, or broke off on the way (time-out, disconnected, fault on the
        // provider's side). If the provider says no (no access, too many requests, another 4xx), that would cost hundreds of extra requests
        // for the same no.
        if (refused(e)) {
          trace(src, 'warn', t('{label}: the provider says no (HTTP {status}): {app} does not continue per category and tries again only in a day', { label: k.label, status: e.status }), { status: e.status }, t('the provider says no (HTTP {status})', { status: e.status }));
          throw e;
        }
        trace(src, 'warn', t('{label}: whole list not read ({message}); {v3}', { label: k.label, message: e.message, v3: !wanted.length ? t('no categories to fall back on') : t('continuing per category') }), { status: e.status ?? null, already_stored: mine.n });
        if (!wanted.length) {
          out.failed = 1; // no categories to fall back on
          problems.push(`${k.label}: ${e.message}`);
          out.ok = true;
        }
        return out;
      }
      // A list that is empty while there are categories, or more than a fifth smaller than the previous one, we do not trust: something is
      // probably missing, and what is missing would otherwise be removed as "gone". Then we go per category.
      out.ok = state.total >= MAX_ENTRIES || !wanted.length || (stored > 0 && stored * 5 >= before * 4);
      if (!out.ok) trace(src, 'warn', t('{label}: the whole list seems incomplete, so continuing per category', { label: k.label }), { stored, last_time: before });
      return out;
    }

    // Movies and series one after the other, not at the same time: a provider likes one request at a time best, and after a refusal for the
    // movies we do not ask for the series any more.
    const first = [];
    for (const k of KINDS) first.push(await attempt(k));

    let perCategory = false;
    const halt = { stopped: false };
    for (const out of first) {
      if (!out) continue;
      const { k, wanted } = out;
      if (!out.ok) {
        // What the whole-list attempt already brought in we count again later.
        state.total -= out.mine.n;
        perCategory = true;
        const jobs = wanted.map((c) => ({ id: c.category_id, name: String(c.category_name || '') }));
        out.failed = await readPerCategory(src, k, jobs, state, now, say, problems, halt);
        if (out.failed) problems.push(t('{failed} of {length} {label} categories not read', { failed: out.failed, length: jobs.length, label: k.label }));
      }
      // Only if everything succeeded do we know for sure that what is no longer in the list is really gone.
      if (!out.failed && state.total < MAX_ENTRIES) {
        const gone = Number(dropStale.run(src.id, k.kind, now).changes);
        if (gone) trace(src, 'info', t('{label}: {gone} titles no longer in the list removed', { label: k.label, gone }));
      }
    }
    const s = summary(src.id);
    if (problems.length && s.movies + s.shows === 0) throw new Error(problems.join(' · '));
    if (state.total >= MAX_ENTRIES) problems.push(t('the list is longer than {v1} titles, the rest was skipped', { v1: nf.format(MAX_ENTRIES) }));
    const notes = [skippedCats ? t('{skippedCats} adult categories skipped', { skippedCats }) : '', perCategory ? t('read per category: slower') : ''].filter(Boolean);
    return problems.length
      ? { ok: false, message: t('{v1}. Not everything was read: {v2}', { v1: describe(s), v2: problems.slice(0, 3).join(' · ') }) }
      : { ok: true, message: `${describe(s)}${notes.length ? ` (${notes.join(', ')})` : ''}` };
  }

  // Reads an m3u list line by line. Movies and episodes go into the database, we skip live channels.
  async function readM3u(src, progress) {
    const now = Date.now();
    const res = await open(src, src.url, { timeoutMs: 30000, idleMs: 45000, signal: AbortSignal.timeout(10 * 60e3) });
    if (res.status >= 400) throw refuse(res);
    progress(t("IPTV: reading a user's list"));
    const itemRows = [];
    const epRows = [];
    const seen = new Set();
    let total = 0;
    let truncated = false;
    const flush = () => {
      if (!itemRows.length && !epRows.length) return;
      tx(db, () => {
        for (const r of itemRows) upsert.run(src.id, ...r);
        for (const r of epRows) upsertEp.run(src.id, ...r);
      });
      itemRows.length = 0;
      epRows.length = 0;
    };
    const reader = m3uReader((e) => {
      const rows = toRows(e, now, clean(e.group, 80));
      if (!rows) return;
      const key = `${rows.item[0]}:${rows.item[1]}`;
      if (rows.episode) {
        if (!seen.has(key)) {
          seen.add(key);
          itemRows.push(rows.item);
        }
        epRows.push(rows.episode);
        total++;
      } else if (!seen.has(key)) {
        seen.add(key);
        itemRows.push(rows.item);
        total++;
      }
      if (itemRows.length + epRows.length >= 1000) flush();
    });
    await readLines(
      res,
      (line) => {
        reader(line);
        if (total >= MAX_ENTRIES) {
          truncated = true;
          return false;
        }
        return true;
      },
      MAX_M3U,
    );
    if (!reader.isM3u()) throw friendly(502, t('This is not an m3u list: the file does not start with #EXTM3U. Check the address.'));
    flush();
    // Only if the whole list has been read do we know for sure that what is no longer in the list is really gone.
    if (!truncated) {
      dropStaleAll.run(src.id, now);
      dropStaleEps.run(src.id, now);
    }
    const s = summary(src.id);
    return { ok: true, message: `${describe(s)}${truncated ? t(' (the list is longer than {v1} entries, the rest was skipped)', { v1: nf.format(MAX_ENTRIES) }) : ''}` };
  }

  /* ---- refreshing ---- */

  const running = new Set(); // sources that are being read now
  let busy = 0;
  const waiting = [];
  async function withSlot(fn) {
    if (busy >= MAX_PARALLEL) await new Promise((r) => waiting.push(r));
    else busy++;
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else busy--;
    }
  }

  const problem = (e) => (e?.friendly ? e.message : t('Refresh failed ({reason})', { reason: e?.status ? e.message : t('no response from the provider') }));

  // Reads one source and remembers the outcome (for a user's source in the database, so that they see it themselves). Never throws an
  // error: the outcome is { ok, message, skipped?, error? }. Without force we read a source at most once a day (MAX_AGE after the last
  // attempt, succeeded or not). With force (a button, or a sync with only iptv) it may be sooner, but not within MIN_GAP after the previous
  // attempt.
  async function refreshOne(src, progress, { force = false, since = null } = {}) {
    if (running.has(src.id)) return { ok: true, skipped: true, message: t('already being refreshed') };
    // Reading the list while a title is playing is one more connection at the provider, and with a limit of one that breaks the playing
    // stream. It does not count as an attempt: the next sync (or the button) tries again.
    if (streaming(src.id)) {
      const msg = t('A stream is playing, so the list is not read now. It follows later.');
      trace(src, force ? 'info' : 'debug', msg, undefined, force ? msg : undefined);
      return { ok: true, skipped: true, message: msg };
    }
    const last = lastAttempt(src);
    if (last) {
      // The daily update passes `since` (the time of day at which it should have happened): due as soon as there has been no attempt since
      // then, and still not within half an hour of the previous attempt.
      const wait = since != null
        ? (last.at >= since ? since + MAX_AGE - Date.now() : MIN_GAP - (Date.now() - last.at))
        : (force ? MIN_GAP : MAX_AGE) - (Date.now() - last.at);
      if (wait > 0) {
        if (src.id !== 0) return { ok: true, skipped: true, message: t('still recent') };
        const before = summary(0);
        const next = when(Date.now() + wait);
        // An ordinary sync that does nothing (every hour) is noise; an explicit request that comes too early is worth seeing back.
        trace(src, force ? 'info' : 'debug', force ? t('reading refused: last attempt was {v1}, new attempt not before {next}', { v1: when(last.at), next }) : t('skipped: last attempt {when} ({result}), next after {next}', { when: when(last.at), result: last.ok ? t('succeeded') : t('failed'), next }));
        if (!last.ok) {
          return { ok: false, skipped: true, message: t('Last attempt on {when} failed: {message}. {app} will try again {retry}.', { when: when(last.at), message: last.message, retry: force ? t('not before {next}', { next }) : t('only after {next}', { next }) }) };
        }
        return {
          ok: true,
          skipped: true,
          message: `${describe(before)}. ${force ? t('Just read: wait until {next} for a new attempt', { next }) : t('IPTV is checked at most once a day, the next time after {next}', { next })}`,
        };
      }
    }
    running.add(src.id);
    const t0 = Date.now();
    try {
      const out = await withSlot(() => {
        noteStart(src); // from now on it counts as an attempt, even if it goes wrong or the server stops in between
        const why = `${force ? t('on request') : last ? t('daily check') : t('first time')}, ${src.kind === 'm3u' ? 'm3u' : 'Xtream'}`;
        trace(src, 'info', t('reading started ({why})', { why }), undefined, t('reading started ({why})', { why }));
        return src.kind === 'm3u' ? readM3u(src, progress) : readXtream(src, progress);
      });
      if (src.id === 0 || stillThere.get(src.id)) noteEnd(src, out.ok, out.message);
      // The result of a user's source stays with that user: here only whether it succeeded.
      const took = t('reading {result} after {time}', { result: out.ok ? t('finished') : t('did not (fully) succeed'), time: sec(Date.now() - t0) });
      trace(src, out.ok ? 'info' : 'warn', `${took}: ${out.message}`, undefined, took);
      return out;
    } catch (e) {
      const message = problem(e);
      if (src.id === 0 || stillThere.get(src.id)) noteEnd(src, false, message);
      trace(src, 'error', t('reading aborted after {time}: {message}', { time: sec(Date.now() - t0), message }), undefined, t('reading aborted after {time}', { time: sec(Date.now() - t0) }));
      return { ok: false, message, error: e };
    } finally {
      running.delete(src.id);
      for (const k of [...episodesCache.keys()]) if (k.startsWith(`${src.id}:`)) episodesCache.delete(k);
      // If the source (or its user) was removed while we were reading, we clean up what we had just brought in.
      if (src.id > 0 && !stillThere.get(src.id)) {
        dropItems.run(src.id);
        dropEps.run(src.id);
      }
    }
  }

  /* ---- checking and managing (My account) ---- */

  // Is this address and login right? Throws a clear error if it fails; otherwise returns a summary.
  async function check(src) {
    if (src.kind === 'm3u') {
      const res = await open(src, src.url, { timeoutMs: 20000, idleMs: 20000, signal: AbortSignal.timeout(60000) });
      if (res.status >= 400) throw refuse(res);
      let lines = 0;
      const reader = m3uReader(() => {});
      await readLines(
        res,
        (line) => {
          reader(line);
          return ++lines < 400;
        },
        4 * 1024 * 1024,
      );
      if (!reader.isM3u()) throw friendly(400, t('This is not an m3u list: the file does not start with #EXTM3U. Check the address.'));
      return {};
    }
    return ping(src);
  }

  async function ping(src = settingsSource()) {
    if (!src) throw friendly(400, t('First enter the address, username and password of your IPTV provider'));
    const r = await call(src, null);
    const u = r?.user_info;
    if (!u || typeof u !== 'object') {
      throw friendly(502, t("This is not an Xtream server: the provider's response is not what is expected. Check the address and the port."));
    }
    const exp = num(u.exp_date);
    const [vod, series] = await Promise.all([call(src, 'get_vod_categories').catch(() => null), call(src, 'get_series_categories').catch(() => null)]);
    return {
      status: String(u.status || ''),
      expires: exp ? exp * 1000 : null,
      trial: String(u.is_trial) === '1',
      maxConnections: num(u.max_connections),
      activeConnections: Number(u.active_cons) || 0,
      movieCategories: Array.isArray(vod) ? vod.length : null,
      seriesCategories: Array.isArray(series) ? series.length : null,
    };
  }

  // What a user fills in, cleaned up and checked for address. base = the existing source when changing.
  function normalize(body, base) {
    const b = body && typeof body === 'object' ? body : {};
    const kind = base ? base.kind : b.kind;
    if (kind !== 'xtream' && kind !== 'm3u') throw httpError(400, t('Choose Xtream or m3u'));
    const raw = b.url !== undefined ? String(b.url).trim() : base?.url || '';
    if (!raw) throw httpError(400, kind === 'm3u' ? t('Enter the address of the m3u list') : t('Enter the address of the server'));
    if (raw.length > 2000) throw httpError(400, t('This address is too long'));
    const u = parseSafeUrl(raw.includes('://') ? raw : `http://${raw}`, { allowPrivate: conf.allowPrivate });
    let user = b.username !== undefined && String(b.username).trim() ? clean(b.username, 200) : base?.user || '';
    let password = b.password !== undefined && String(b.password) ? String(b.password).slice(0, 200) : base?.password || '';
    let outKind = kind;
    let url;
    // An m3u link of an Xtream provider (get.php?username=..&password=..) is really an Xtream login.
    const qUser = u.searchParams.get('username');
    const qPass = u.searchParams.get('password');
    if (!base && qUser && qPass && /\/(?:get|player_api|panel_api)\.php$/i.test(u.pathname)) {
      outKind = 'xtream';
      user = user || clean(qUser, 200);
      password = password || qPass.slice(0, 200);
    }
    if (outKind === 'xtream') {
      url = iptvBase(`${u.protocol}//${u.host}${u.pathname}`);
      if (!user || !password) throw httpError(400, t("Enter your provider's username and password"));
      if (/[\u0000-\u001f\u007f]/.test(password)) throw httpError(400, t('The password contains characters that are not allowed'));
      parseSafeUrl(url, { allowPrivate: conf.allowPrivate });
    } else {
      url = u.href;
      user = '';
      password = '';
    }
    const label = clean(b.label, 40) || base?.label || hostOf(url) || 'IPTV';
    return { kind: outKind, url, user, password, label };
  }

  const edits = new Map(); // user -> times of adding and changing
  function throttle(user) {
    const now = Date.now();
    const list = (edits.get(Number(user.id)) || []).filter((tt) => now - tt < EDIT_LIMIT.per);
    if (list.length >= EDIT_LIMIT.n) {
      throw Object.assign(httpError(429, t('You did this too often just now. Try again in a few minutes.')), { friendly: true });
    }
    list.push(now);
    edits.set(Number(user.id), list);
  }

  // How many sources someone may have. The administrator may always have a few, even if users may not.
  const limitFor = (user) => (isAdmin(user) ? Math.max(conf.maxPerUser, 3) : conf.maxPerUser);
  const mayAdd = (user) => limitFor(user) > 0;

  function view(r) {
    const s = summary(r.id);
    return {
      id: Number(r.id),
      kind: r.kind,
      label: r.label,
      host: hostOf(r.url),
      movies: s.movies,
      shows: s.shows,
      refreshed_at: r.refreshed_at || null,
      status: r.status || null,
      ok: r.status_ok == null ? null : !!r.status_ok,
      refreshing: running.has(Number(r.id)),
    };
  }

  const insertRow = db.prepare(
    'INSERT INTO iptv_sources(user_id, kind, label, url, username, password, secret, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const updateRow = db.prepare('UPDATE iptv_sources SET label = ?, url = ?, username = ?, password = ?, secret = ?, refreshed_at = NULL, status = NULL, status_ok = NULL WHERE id = ?');
  const renameRow = db.prepare('UPDATE iptv_sources SET label = ? WHERE id = ?');
  const deleteRow = db.prepare('DELETE FROM iptv_sources WHERE id = ? AND user_id = ?');
  const ownRow = (user, id) => rowsOf.all(Number(user.id)).find((r) => Number(r.id) === Number(id)) || null;

  const background = (src) => {
    refreshOne(src, () => {}, { force: true }).catch(() => {});
  };
  const checked = async (src) => {
    try {
      return await check(src);
    } catch (e) {
      const why = e.friendly ? e.message : e.status ? t('the provider responds with {message}', { message: e.message }) : t('no response from the provider');
      throw httpError(400, t('The connection to the provider failed: {why}', { why }));
    }
  };

  const api = {
    summary,
    sourcesFor,
    resolve,
    hasSources: () => !!anyRow.get(),
    mayAdd,

    // Whoever fills in another provider in Settings has no use for the list of the previous one. Another login also calls for a clean
    // slate: the new details may be read once right away, what happened with the old ones no longer counts.
    reset() {
      tx(db, () => {
        dropItems.run(0);
        dropEps.run(0);
        attemptSet.run(0, 0, '');
      });
      for (const k of [...episodesCache.keys()]) if (k.startsWith('0:')) episodesCache.delete(k);
    },

    // Refresh all sources (for the synchronisation). Each source is read at most once a day, also after a failed attempt. Only the provider
    // from Settings can get "force" (and even then not within half an hour of the previous attempt): users' sources follow their own pace,
    // otherwise anyone with a button can put someone else's provider to work. The outcome only gives counts for users: what someone watches
    // and at whom they watch is none of the administrator's business.
    async refresh(progress = () => {}, { force = false, since = null } = {}) {
      const s0 = settingsSource();
      const own = s0 ? await refreshOne(s0, progress, { force, since }) : null;
      let ok = 0;
      let failed = 0;
      for (const r of rowsDue.all()) {
        const out = await refreshOne(fromRow(r), progress, { force: false, since });
        if (out.skipped) continue;
        if (out.ok) ok++;
        else failed++;
      }
      const others = ok + failed ? tn(ok + failed, '{n} source of users refreshed{failed}', '{n} sources of users refreshed{failed}', { failed: failed ? t(', {n} failed', { n: failed }) : '' }) : '';
      // Only the provider from Settings, and it failed completely: that is an error of the whole step.
      if (own?.error && !others) throw own.error;
      const parts = [own?.message, others].filter(Boolean);
      const okAll = (!own || own.ok) && !failed;
      if (okAll && own?.skipped && !others) return { ok: true, skipped: true, message: parts.join(' · ') }; // there was nothing to do
      return okAll ? parts.join(' · ') : { ok: false, message: parts.join(' · ') };
    },

    // Is a daily update due? slot = the most recent time of day (ms) at which it should have happened. True if some source has had no attempt
    // since then (or never), is not being read or played from right now, and was not tried within the last half hour.
    due(slot) {
      const now = Date.now();
      const needs = (src) => {
        if (running.has(src.id) || streaming(src.id)) return false;
        const last = lastAttempt(src);
        return !last || (last.at < slot && now - last.at >= MIN_GAP);
      };
      const s0 = settingsSource();
      if (s0 && needs(s0)) return true;
      return rowsDue.all().some((r) => needs(fromRow(r)));
    },

    // Test connection of the provider from Settings.
    ping: () => ping(),

    /* ---- My account: own sources ---- */

    list(user) {
      return { sources: rowsOf.all(Number(user.id)).map(view), max: limitFor(user), allowed: mayAdd(user) };
    },

    async add(user, body) {
      if (!mayAdd(user)) throw httpError(403, t('Own IPTV is not enabled on this server'));
      if (rowsOf.all(Number(user.id)).length >= limitFor(user)) {
        throw httpError(409, t('You can have at most {v1} IPTV sources. Remove one first.', { v1: limitFor(user) }));
      }
      const spec = normalize(body, null); // an address that is already rejected on reading costs nothing
      throttle(user); // whatever opens a connection after that counts too: that way the app does not become a way to probe other servers
      await checked({ id: -1, trusted: false, ...spec, user: spec.user });
      const r = insertRow.run(Number(user.id), spec.kind, spec.label, spec.url, spec.user || null, spec.password || null, crypto.randomBytes(24).toString('hex'), Date.now());
      const row = rowById.get(Number(r.lastInsertRowid));
      background(fromRow(row));
      return view(row);
    },

    async update(user, id, body) {
      const row = ownRow(user, id);
      if (!row) throw httpError(404, t('This IPTV source does not exist'));
      const cur = fromRow(row);
      const spec = normalize(body, cur);
      const changed = spec.url !== cur.url || spec.user !== cur.user || spec.password !== cur.password;
      if (!changed) {
        renameRow.run(spec.label, cur.id);
        return view(ownRow(user, id));
      }
      if (running.has(cur.id)) throw httpError(409, t('The list is being fetched now. Try again in a minute.'));
      throttle(user);
      await checked({ id: -1, trusted: false, ...spec });
      if (running.has(cur.id)) throw httpError(409, t('The list is being fetched now. Try again in a minute.'));
      tx(db, () => {
        updateRow.run(spec.label, spec.url, spec.user || null, spec.password || null, crypto.randomBytes(24).toString('hex'), cur.id);
        dropItems.run(cur.id);
        dropEps.run(cur.id);
      });
      background(fromRow(ownRow(user, id)));
      return view(ownRow(user, id));
    },

    remove(user, id) {
      const r = deleteRow.run(Number(id), Number(user.id));
      if (!r.changes) throw httpError(404, t('This IPTV source does not exist'));
      for (const k of [...episodesCache.keys()]) if (k.startsWith(`${Number(id)}:`)) episodesCache.delete(k);
      return { ok: true };
    },

    // "Refresh now": not within half an hour of the previous attempt, for nobody (not even the administrator): a provider that is asked too
    // often blocks the app.
    refreshNow(user, id) {
      const row = ownRow(user, id);
      if (!row) throw httpError(404, t('This IPTV source does not exist'));
      if (running.has(Number(row.id))) return view(row);
      const wait = MIN_GAP - (Date.now() - (row.refreshed_at || 0));
      if (wait > 0) {
        throw Object.assign(httpError(429, t('This list was just refreshed. Try again in {v1} minutes.', { v1: Math.ceil(wait / 60e3) })), { friendly: true });
      }
      background(fromRow(row));
      return { ...view(row), refreshing: true };
    },

    /* ---- searching for a title ---- */

    // Which movies or series in these sources belong to this TMDB title? d = the data from TMDB (title, original_title, year). First by
    // TMDB number (if the provider gives it; a year that is more than 1 off disproves it), then by an equal title, with the same year (or
    // without a year at the provider).
    find(sources, type, id, d) {
      const out = [];
      for (const src of sources || []) {
        const yearOk = (it) => !it.year || !d.year || Math.abs(it.year - d.year) <= 1;
        const seen = new Set();
        let n = 0;
        const take = (it) => {
          if (seen.has(it.ext_id) || n >= 5) return;
          seen.add(it.ext_id);
          n++;
          out.push({ source_id: src.id, source: src.label, ext_id: it.ext_id, name: it.name, category: it.category, ext: it.ext, year: it.year });
        };
        for (const it of byTmdb.all(src.id, type, id)) if (yearOk(it)) take(it);
        const norms = [...new Set([d.title, d.original_title].map(normTitle).filter(Boolean))];
        for (const n2 of norms) {
          for (const it of byNorm.all(src.id, type, n2, id)) {
            if (yearOk(it)) take(it);
          }
          // "Space: 1999": the provider puts the year after the name, and then the year is no longer part of the title.
          const y = /^(.+) ((?:19|20)\d{2})$/.exec(n2);
          if (y) for (const it of byNorm.all(src.id, type, y[1], id)) if (it.year === Number(y[2])) take(it);
        }
      }
      return out.slice(0, 8);
    },

    // A line from the list, or null. When playing, only a number from the provider comes in, never an address.
    item: (src, type, extId) => itemById.get(src.id, type, extId) || null,

    // The episodes of a series at the provider: [{ season, episode, id, ext, title }]. Remembered for ten minutes.
    async episodes(src, seriesId) {
      if (src.kind === 'm3u') {
        return epsOf.all(src.id, Number(seriesId)).map((e) => ({ season: e.season, episode: e.episode, id: e.ep_id, ext: e.ext, title: e.title || '' }));
      }
      const key = `${src.id}:${seriesId}`;
      const hit = episodesCache.get(key);
      if (hit && hit.until > Date.now()) return hit.list;
      const info = await call(src, 'get_series_info', { series_id: seriesId });
      const raw = info?.episodes;
      const groups = Array.isArray(raw) ? raw.map((g, i) => [i + 1, g]) : Object.entries(raw || {});
      const list = [];
      for (const [k, eps] of groups) {
        for (const e of Array.isArray(eps) ? eps : []) {
          const season = num(e?.season) ?? num(k);
          const episode = num(e?.episode_num);
          const id = num(e?.id);
          if (season && episode && id) list.push({ season, episode, id, ext: cleanExt(e.container_extension), title: String(e.title || '') });
        }
      }
      episodesCache.set(key, { list, until: Date.now() + 10 * 60e3 });
      if (episodesCache.size > 200) episodesCache.delete(episodesCache.keys().next().value);
      return list;
    },

    /* ---- playing ---- */

    streamPath,
    verify,

    // Fetches the video from the provider and passes it on, with support for seeking (Range). Only for addresses that the app itself has
    // signed (see verify). The address with the login never ends up in any response.
    async stream({ src, kind, id, ext, method, range, res }) {
      let entry = null; // this playback in `live`, as soon as it is registered
      const text = (status, msg) => {
        if (entry) live.delete(entry); // not playing: do not keep the place taken until the connection closes
        if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(msg);
      };
      let upstream;
      if (src.kind === 'm3u') {
        const row = kind === 'movie' ? itemById.get(src.id, 'movie', Number(id)) : epUrl.get(src.id, Number(id));
        if (!row?.url) return text(404, t('Not found'));
        upstream = row.url;
      } else {
        upstream = `${src.url}/${kind}/${encodeURIComponent(src.user)}/${encodeURIComponent(src.password)}/${id}.${ext}`;
      }
      const ctrl = new AbortController();
      res.on('close', () => ctrl.abort()); // the player stops: also stop at the provider
      const t0 = Date.now();
      // The log says which kind (movie, series) and how it went, never which title or for whom.
      const what = `${kind === 'movie' ? t('movie') : t('episode')}${range ? t(' (seeking)') : ''}`;
      // Does the subscription have room? Another title that is playing already takes the connection. Whoever has the same title open
      // (a player that seeks or reads the end of the file) is the same playback. Probing with HEAD does not play anything.
      const key = `${kind}:${id}`;
      const limit = method === 'HEAD' ? 0 : limitOf(src);
      if (limit > 0 && playingKeys(src.id, key).size >= limit) {
        const msg = tn(limit, 'playing {what}: not started, {n} stream is already playing and the subscription allows only {n}', 'playing {what}: not started, {n} streams are already playing and the subscription allows only {n}', { what, n: limit });
        trace(src, 'warn', msg, undefined, t('playing: not started, the number of streams at the same time has been reached'));
        return text(409, tn(limit, 'IPTV is already in use: your subscription allows {n} stream at the same time. Stop the other one first.', 'IPTV is already in use: your subscription allows {n} streams at the same time. Stop one of them first.', { n: limit }));
      }
      // Registered before the connection to the provider is opened, so that a second request right after it already sees this one.
      entry = { res, kodi: /kodi/i.test(String(res.req?.headers?.['user-agent'] || '')), src: src.id, key, since: Date.now(), start: 0, sent: 0, total: null };
      if (method !== 'HEAD') {
        const mine = entry;
        live.add(mine);
        noteOpen(mine);
        res.on('close', () => {
          live.delete(mine);
          noteClose(mine);
        });
      } else {
        entry = null;
      }
      let r;
      try {
        r = await open(src, upstream, { method: method === 'HEAD' ? 'HEAD' : 'GET', headers: range ? { Range: range } : {}, timeoutMs: 20000, idleMs: 120000, signal: ctrl.signal });
      } catch (e) {
        if (!ctrl.signal.aborted && method !== 'HEAD') trace(src, 'warn', t('playing {what}: provider unreachable after {v2} ({message})', { what, v2: sec(Date.now() - t0), message: e.message }), undefined, t('playing: provider unreachable after {v1}', { v1: sec(Date.now() - t0) }));
        return text(502, t('The IPTV provider is unreachable'));
      }
      if (r.status >= 400 && r.status !== 416) {
        trace(src, 'warn', t('playing {what}: the provider reports HTTP {status} after {v3}', { what, status: r.status, v3: sec(Date.now() - t0) }), { status: r.status }, t('playing: the provider reports HTTP {status}', { status: r.status }));
        r.stream.destroy();
        return text(502, r.status === 401 || r.status === 403 || r.status === 429
          ? t('The IPTV provider refuses this (HTTP {status}). Check your login, the subscription and the number of connections you may have at the same time.', { status: r.status })
          : t('The IPTV provider reports HTTP {status}', { status: r.status }));
      }
      const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' };
      for (const h of ['content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag', 'content-encoding']) {
        const v = r.headers[h];
        if (v) headers[h] = Array.isArray(v) ? v[0] : v;
      }
      // A provider does not decide what the browser does with this response: we only pass on video and audio as what they are.
      const ct = String(r.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      headers['Content-Type'] = /^(?:video|audio)\/[a-z0-9.+-]+$/.test(ct) ? ct : { mkv: 'video/x-matroska', ts: 'video/mp2t', avi: 'video/x-msvideo', webm: 'video/webm' }[ext] || 'video/mp4';
      // Where in the file this answer starts and how big the file is: what the player gets is counted below, to see how far it got.
      if (entry) {
        const cr = /^bytes (\d+)-\d+\/(\d+)$/i.exec(String(headers['content-range'] || ''));
        if (cr) Object.assign(entry, { start: Number(cr[1]), total: Number(cr[2]) });
        else if (r.status === 200 && /^\d+$/.test(String(headers['content-length'] || ''))) entry.total = Number(headers['content-length']);
      }
      res.writeHead(r.status, headers);
      if (method === 'HEAD') {
        r.stream.destroy();
        return void res.end();
      }
      const mineEntry = entry;
      r.stream.on('error', () => {
        if (mineEntry) mineEntry.cut = true;
        res.destroy();
      });
      res.on('close', () => r.stream.destroy());
      // Which streams does Kodi have? After Stop in Kodi we close them ourselves, so that the provider releases the connection right away.
      const firstByte = Date.now() - t0;
      let sent = 0;
      let ended = false;
      r.stream.on('data', (c) => {
        sent += c.length;
        if (mineEntry) mineEntry.sent = sent;
      });
      r.stream.on('end', () => { ended = true; });
      const kodi = !!entry?.kodi;
      res.on('close', () => {
        // Playing is a stream of lines in an app with a lot of seeking: only with Verbose, except if it broke off.
        const how = ended ? t('forwarded to the end') : t('stopped by the player');
        trace(src, 'debug', t('playing {what}: HTTP {status}, first data after {time}, {size} forwarded, {how}', { what, status: r.status, time: sec(firstByte), size: size(sent), how }) + (kodi ? ' (Kodi)' : ''), undefined, t('playing: {size} forwarded, {how}', { size: size(sent), how }));
      });
      r.stream.pipe(res);
    },

    // What this source's title (kind and number) has been doing: { live, opened, lastOpen, closed, cut, pos }, or null if nothing was seen.
    activity(srcId, kind, id) {
      const key = `${kind}:${id}`;
      const a = activity.get(`${srcId}|${key}`);
      if (!a) return null;
      // pos: how far the file was read by the playing request ({ offset, total }, in bytes; start is where it began, end whether it was read
      // to the end of the file) and whether that was the only long one (nothing sought: then the player cannot have got further than the
      // time that has passed), or null if that is not known.
      const pos = a.pos ? { offset: a.pos.offset, total: a.pos.total, plain: a.long === 1 && a.pos.start < a.pos.total * 0.01, wall: a.pos.wall, start: a.pos.start, end: !!a.pos.end } : null;
      return { live: [...live].some((e) => e.src === srcId && e.key === key && Date.now() - e.since < STALE), opened: a.opened, lastOpen: a.lastOpen, closed: a.closed, cut: a.cut, pos };
    },

    // Is another title playing at this source, with no room left for this one (Settings: streams at the same time)?
    busy(src, kind, id) {
      const limit = limitOf(src);
      return limit > 0 && playingKeys(src.id, `${kind}:${id}`).size >= limit;
    },

    // Closes what other titles have open at this source (and with them the connections to the provider), to make room. Returns the number.
    async release(src, kind, id) {
      let n = 0;
      for (const e of [...live]) {
        if (e.src !== src.id || e.key === `${kind}:${id}`) continue;
        n++;
        live.delete(e);
        e.res.destroy();
      }
      // The provider needs a moment to see that the connection is gone. Starting the next title straight away would count as two.
      if (n) await new Promise((done) => setTimeout(done, 1500));
      return n;
    },

    // Closes the streams that Kodi has open (and with them the connection to the provider). Returns the number.
    dropKodiStreams() {
      let n = 0;
      for (const e of [...live]) {
        if (!e.kodi) continue;
        n++;
        e.res.destroy();
      }
      return n;
    },
  };

  return api;
}
