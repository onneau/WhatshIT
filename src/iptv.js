import { createActivity } from './activity.js';
import crypto from 'node:crypto';
import { httpError, pool } from './http.js';
import { signingSecret, tx } from './db.js';
import { iptvBase } from './config.js';
import { m3uReader, toRows } from './m3u.js';
import { normTitle, parseName, langOf } from './iptv-name.js';
import { lastSlot, nextSlot, normalizeSchedule } from './schedule.js';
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
const MAX_AGE = 24 * HOUR;
const MIN_GAP = 30 * 60e3; // whoever deliberately wants to read again (button, API) waits this long after the previous attempt
const STREAM_TTL = 24 * 3600; // how long a play address works (seconds)
// The same title gets the same address for one half of that time (for the same person): a player such as VLC remembers where you stopped by
// the address, so it must not be new at every tap. An address still never works longer than STREAM_TTL, and not shorter than half of it.
const STREAM_WINDOW = STREAM_TTL / 2;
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
  const { noteOpen, noteClose, activity, close: closeStream } = createActivity(live, STALE); // what happened with each title lately (activity.js)
  // A provider counts per login, not per source: the same login under two names is one account.
  const accountOf = (src) => (src.kind === 'xtream' ? `x|${src.url}|${src.user}` : `m|${src.url}`).toLowerCase();
  // Who has just been told that they can start keeps that place until their player asks for the video: account|user -> { key, until, at }.
  const RESERVE = 60e3;
  const reserved = new Map();
  const reserve = (src, userId, key) => reserved.set(`${accountOf(src)}|${userId}`, { account: accountOf(src), user: userId, key, src: src.id, at: Date.now(), until: Date.now() + RESERVE });
  // Everything that takes a connection of this account now, except this person's own playback of this title: [{ user, key, src, at, live: [] }].
  function occupants(src, userId, key) {
    const account = accountOf(src);
    const now = Date.now();
    const out = new Map();
    const add = (o) => {
      if (o.user === userId && o.key === key) return null;
      const id = `${o.user}|${o.key}`;
      if (!out.has(id)) out.set(id, { user: o.user, key: o.key, src: o.src, at: o.at, live: [] });
      return out.get(id);
    };
    for (const e of live) if (e.account === account && now - e.since < STALE) add({ user: e.user, key: e.key, src: e.src, at: e.since })?.live.push(e);
    for (const [k, r] of reserved) {
      if (r.until < now) reserved.delete(k);
      else if (r.account === account && r.user !== userId) add(r); // your own is only about what you start next
    }
    return [...out.values()];
  }
  // Which title of whom comes from another source than the one that was asked for, because that one was full: act -> { to, at }.
  const moved = new Map();
  const actOf = (srcId, userId, kind, id) => `${srcId}|${userId}|${kind}:${id}`;
  // Whose stream was stopped by somebody else: the player tries to go on where it was, and that must not take the place again.
  const kicked = new Map(); // act -> until
  const stoppedFor = new Map(); // user id -> the names of who stopped their stream, until the website has said so
  const streaming = (srcId) => [...live].some((e) => e.src === srcId && Date.now() - e.since < STALE);
  const episodesCache = new Map(); // "source:series" -> { list, until }
  // A list of episodes that is being fetched right now. Whoever asks for the same one meanwhile (the time limit of Watch has passed and someone
  // tries again) waits for that one instead of asking the provider a second time.
  const episodesPending = new Map(); // "source:series" -> promise of the list
  const dropEpisodes = (prefix) => {
    for (const m of [episodesCache, episodesPending]) for (const k of [...m.keys()]) if (k.startsWith(prefix)) m.delete(k);
  };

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
    shared: !!r.shared,
    trusted: false,
    row: r,
  });
  const scheduleOf = (src) => src.row?.schedule || conf.refreshAt;
  const rowById = db.prepare('SELECT s.* FROM iptv_sources s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND u.disabled = 0');
  const rowsOf = db.prepare('SELECT * FROM iptv_sources WHERE user_id = ? ORDER BY id');
  const rowsDue = db.prepare('SELECT s.* FROM iptv_sources s JOIN users u ON u.id = s.user_id WHERE u.disabled = 0 ORDER BY COALESCE(s.refreshed_at, 0), s.id');
  const anyRow = db.prepare('SELECT 1 FROM iptv_sources s JOIN users u ON u.id = s.user_id WHERE u.disabled = 0 LIMIT 1');

  const isAdmin = (user) => user?.role === 'admin';
  const activeUser = db.prepare('SELECT * FROM users WHERE id = ? AND disabled = 0');
  const nameOf = (id) => activeUser.get(id)?.name || t('Somebody');
  // Who belongs to the household may use the provider from Settings and the sources that an administrator shares.
  const inHousehold = (user) => isAdmin(user) || !!user?.can_iptv;
  const householdSize = db.prepare("SELECT COUNT(*) AS n FROM users WHERE disabled = 0 AND (role = 'admin' OR can_iptv = 1)");
  const rowsShared = db.prepare("SELECT s.* FROM iptv_sources s JOIN users u ON u.id = s.user_id WHERE s.shared = 1 AND u.role = 'admin' AND u.disabled = 0 ORDER BY s.id");
  // How many titles may play at the same time at this source (0 = not watched). Not filled in: one, as soon as more people can use it.
  function limitOf(src) {
    const set = src.id === 0 ? conf.maxStreams : src.row?.max_streams;
    if (set !== null && set !== undefined) return Number(set) || 0;
    return (src.id === 0 || src.shared) && householdSize.get().n > 1 ? 1 : 0;
  }
  // The sources this user may use: their own, and those of the household (the provider from Settings and what an administrator shares).
  // Other people's own sources are never visible, not even to the administrator.
  function sourcesFor(user) {
    const own = rowsOf.all(Number(user.id)).map(fromRow);
    if (!inHousehold(user)) return own;
    const s0 = settingsSource();
    return [...(s0 ? [s0] : []), ...own, ...rowsShared.all().map(fromRow).filter((s) => s.owner !== Number(user.id))];
  }
  const resolve = (user, id) => sourcesFor(user).find((s) => s.id === Number(id)) || null;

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

  // A player gets /iptv/<source>/<kind>/<number>.<type>?e=<expires>&t=<signature>&u=<user>&w=<title>. u is for whom it is, so that the app knows
  // who is watching; w the title (m603, t1399.1.2), to find it at another source when this one is full. The signature depends on the source and on the login
  // details: whoever tries to guess another number does not get through, after another password old addresses stop working, and an address
  // works for one day at most. A player cannot send a cookie, so the signature is the key. The random key of this installation goes into it:
  // without that, whoever has one address could try passwords of the provider against it until the signature fits.
  const installKey = signingSecret(db);
  const secretOf = (src) => crypto.createHmac('sha256', installKey).update([`${brand.slug}-iptv-3`, src.id, src.url, src.user, src.password, src.secret].join('\0')).digest();
  const sign = (src, path, exp, userId, what) => crypto.createHmac('sha256', secretOf(src)).update(`${path}\0${exp}\0${userId}\0${what}`).digest('hex').slice(0, 32);
  function streamPath(src, kind, id, ext, user, what, now = Date.now()) {
    const exp = (Math.floor(now / 1000 / STREAM_WINDOW) + 2) * STREAM_WINDOW; // the end of the next window: between half and all of STREAM_TTL from now
    const path = `${src.id}/${kind}/${id}.${ext}`;
    return `/iptv/${path}?e=${exp}&t=${sign(src, path, exp, user.id, what)}&u=${user.id}&w=${what}`;
  }
  // Returns { src, user } if the address is right and not expired, and this user may (still) use the source; otherwise null.
  function verify(srcId, kind, id, ext, { e, t: tt, u, w }, now = Date.now()) {
    if (typeof tt !== 'string' || !/^\d{1,12}$/.test(String(e)) || !/^\d{1,9}$/.test(String(u)) || !/^(?:m\d{1,9}|t\d{1,9}\.\d{1,5}\.\d{1,5})$/.test(String(w))) return null;
    const exp = Number(e);
    const left = exp - Math.floor(now / 1000);
    if (left <= 0 || left > STREAM_TTL + 60) return null;
    const user = activeUser.get(Number(u));
    const src = user && resolve(user, srcId);
    if (!src) return null;
    const want = Buffer.from(sign(src, `${src.id}/${kind}/${id}.${ext}`, exp, u, w));
    const got = Buffer.from(tt);
    return want.length === got.length && crypto.timingSafeEqual(want, got) ? { src, user } : null;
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
  // The preferred languages first (in the order chosen), then the others; what is equally good keeps its place.
  const byPreference = (list) => list.map((x, i) => [x, i]).sort(([a, i], [b, j]) => (a.rank < 0 ? 99 : a.rank) - (b.rank < 0 ? 99 : b.rank) || i - j).map(([x]) => x);
  // A popular title has a version in every language: that is many lines, and which of them come first is decided in find().
  const byTmdb = db.prepare('SELECT * FROM iptv_items WHERE source_id = ? AND kind = ? AND tmdb_id = ? LIMIT 80');
  const byNorm = db.prepare('SELECT * FROM iptv_items WHERE source_id = ? AND kind = ? AND norm = ? AND (tmdb_id IS NULL OR tmdb_id = ?) LIMIT 80');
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
  async function refreshOne(src, progress, { force = false, planned = false } = {}) {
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
      // The update at the set times: due as soon as there has been no attempt since the last of those, and still not within half an hour of
      // the previous attempt.
      const slot = planned ? lastSlot(scheduleOf(src)) : null;
      const wait = planned
        ? (slot === null || last.at >= slot ? (nextSlot(scheduleOf(src)) ?? Infinity) - Date.now() : MIN_GAP - (Date.now() - last.at))
        : (force ? MIN_GAP : MAX_AGE) - (Date.now() - last.at);
      if (wait > 0) {
        if (src.id !== 0) return { ok: true, skipped: true, message: t('still recent') };
        const before = summary(0);
        const next = Number.isFinite(wait) ? when(Date.now() + wait) : '-';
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
      dropEpisodes(`${src.id}:`);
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
  const limitFor = (user) => (isAdmin(user) ? Math.max(conf.maxPerUser, 10) : conf.maxPerUser);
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
      shared: !!r.shared, // the household may use it
      max_streams: r.max_streams ?? null, // null = not filled in
      schedule: r.schedule || '', // empty = the times from Settings
      next: nextSlot(r.schedule || conf.refreshAt),
    };
  }

  const insertRow = db.prepare(
    'INSERT INTO iptv_sources(user_id, kind, label, url, username, password, secret, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const updateRow = db.prepare('UPDATE iptv_sources SET label = ?, url = ?, username = ?, password = ?, secret = ?, refreshed_at = NULL, status = NULL, status_ok = NULL WHERE id = ?');
  const renameRow = db.prepare('UPDATE iptv_sources SET label = ? WHERE id = ?');
  const deleteRow = db.prepare('DELETE FROM iptv_sources WHERE id = ? AND user_id = ?');
  // The times of one source: undefined = not mentioned, null = those from Settings.
  const scheduleFrom = (body) => {
    if (body?.schedule === undefined) return undefined;
    if (!body.schedule) return null;
    const s = normalizeSchedule(body.schedule);
    if (!s) throw httpError(400, t('Use times such as 16:00, at most four a day'));
    return s;
  };
  const scheduleRow = db.prepare('UPDATE iptv_sources SET schedule = ? WHERE id = ?');
  const sharingRow = db.prepare('UPDATE iptv_sources SET shared = ?, max_streams = ? WHERE id = ?');
  const streamsFrom = (body, old = null) => {
    if (body?.max_streams === undefined) return old;
    if (body.max_streams === null || body.max_streams === '') return null;
    const n = Number(body.max_streams);
    if (!Number.isInteger(n) || n < 0 || n > 10) throw httpError(400, t('Enter how many streams may play at the same time: 0 to 10'));
    return n;
  };
  // What does not need the provider: the times, whether the household may use it (only an administrator decides that) and how many at once.
  const setExtras = (user, id, body) => {
    const s = scheduleFrom(body);
    if (s !== undefined) scheduleRow.run(s, id);
    const r = rowById.get(id);
    sharingRow.run(body?.shared === undefined || !isAdmin(user) ? r.shared : body.shared ? 1 : 0, streamsFrom(body, r.max_streams), id);
  };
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

  /* ---- one household, several subscriptions: who gets which connection ---- */

  const viewId = (act) => crypto.createHmac('sha256', installKey).update(`view\0${act}`).digest('hex').slice(0, 16);
  const STICKY = 5 * 60e3;
  const hasRoom = (x, userId) => {
    const limit = limitOf(x.src);
    return !limit || occupants(x.src, userId, `${x.kind}:${x.id}`).length < limit;
  };
  // Where does this request get its video? asked = what the address says. Normally that one; when its account is full, the same title at
  // another source. That is another file, so it can only be chosen when a player starts at the beginning (fresh): whoever seeks stays where
  // they are. Returns null when there is no room.
  async function place(asked, user, act, fresh, elsewhere) {
    const me = Number(user.id);
    if ((kicked.get(act) || 0) > Date.now()) {
      if (!fresh) return null;
      kicked.delete(act);
    }
    const m = moved.get(act);
    const playing = m && ([...live].some((e) => e.act === act) || Date.now() - m.at < STICKY);
    if (m && (playing || !fresh)) {
      const to = { ...m.to, src: resolve(user, m.to.src.id) }; // it can have been changed or taken away since
      return to.src && hasRoom(to, me) ? to : null;
    }
    if (hasRoom(asked, me)) {
      moved.delete(act);
      return asked;
    }
    if (!fresh || [...live].some((e) => e.act === act)) return null;
    for (const x of await elsewhere().catch(() => [])) {
      if (!hasRoom(x, me)) continue;
      api.move(user, asked, x);
      trace(x.src, 'info', t('playing: the other source is in use, so this one is used'), undefined, t('playing: the other source is in use, so this one is used'));
      return x;
    }
    return hasRoom(asked, me) ? asked : null;
  }
  // Whose streams have to stop to make room for this title: a person's own first, then those of who does not go first, the newest first.
  // null = this person may not stop enough of them.
  function victims(src, user, kind, id) {
    const me = Number(user.id);
    const limit = limitOf(src);
    const all = occupants(src, me, `${kind}:${id}`);
    const rank = (o) => (o.user === me ? 0 : activeUser.get(o.user)?.iptv_priority ? 2 : 1);
    const list = all.filter((o) => o.user === me || user.iptv_priority).sort((a, b) => rank(a) - rank(b) || b.at - a.at);
    const need = all.length - limit + 1;
    return !limit || need <= 0 ? [] : list.length >= need ? list.slice(0, need) : null;
  }
  function kick(o, by) {
    for (const [k, r] of reserved) if (r.user === o.user && r.key === o.key) reserved.delete(k);
    for (const e of o.live) {
      live.delete(e);
      kicked.set(e.act, Date.now() + 60e3);
      e.res.destroy();
    }
    if (kicked.size > 100) for (const [k, until] of kicked) if (until < Date.now()) kicked.delete(k);
    if (o.user !== Number(by.id) && o.live.length) stoppedFor.set(o.user, [...new Set([...(stoppedFor.get(o.user) || []), by.name])]);
    return o.live.length;
  }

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
      dropEpisodes('0:');
    },

    // Refresh all sources (for the synchronisation). Each source is read at most once a day, also after a failed attempt. Only the provider
    // from Settings can get "force" (and even then not within half an hour of the previous attempt): users' sources follow their own pace,
    // otherwise anyone with a button can put someone else's provider to work. The outcome only gives counts for users: what someone watches
    // and at whom they watch is none of the administrator's business.
    async refresh(progress = () => {}, { force = false, planned = false } = {}) {
      const s0 = settingsSource();
      const own = s0 ? await refreshOne(s0, progress, { force, planned }) : null;
      let ok = 0;
      let failed = 0;
      for (const r of rowsDue.all()) {
        const out = await refreshOne(fromRow(r), progress, { force: false, planned });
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

    // Is it time to read a list? True if some source has had no attempt since the last of its set times (or never at all), is not being read or played from right now, and was not tried within the last half hour.
    due() {
      const now = Date.now();
      const needs = (src) => {
        if (running.has(src.id) || streaming(src.id)) return false;
        const last = lastAttempt(src);
        const slot = lastSlot(scheduleOf(src), now);
        return slot !== null && (!last || (last.at < slot && now - last.at >= MIN_GAP));
      };
      const s0 = settingsSource();
      if (s0 && needs(s0)) return true;
      return rowsDue.all().some((r) => needs(fromRow(r)));
    },

    // Test connection of the provider from Settings.
    ping: () => ping(),

    /* ---- My account: own sources ---- */

    list(user) {
      return { sources: rowsOf.all(Number(user.id)).map(view), max: limitFor(user), allowed: mayAdd(user), schedule: conf.refreshAt, household: sourcesFor(user).filter((s) => s.owner !== Number(user.id)).map((s) => s.label) };
    },

    async add(user, body) {
      if (!mayAdd(user)) throw httpError(403, t('Own IPTV is not enabled on this server'));
      if (rowsOf.all(Number(user.id)).length >= limitFor(user)) {
        throw httpError(409, t('You can have at most {v1} IPTV sources. Remove one first.', { v1: limitFor(user) }));
      }
      scheduleFrom(body);
      streamsFrom(body);
      const spec = normalize(body, null); // an address that is already rejected on reading costs nothing
      throttle(user); // whatever opens a connection after that counts too: that way the app does not become a way to probe other servers
      await checked({ id: -1, trusted: false, ...spec, user: spec.user });
      const r = insertRow.run(Number(user.id), spec.kind, spec.label, spec.url, spec.user || null, spec.password || null, crypto.randomBytes(24).toString('hex'), Date.now());
      setExtras(user, Number(r.lastInsertRowid), body);
      const row = rowById.get(Number(r.lastInsertRowid));
      background(fromRow(row));
      return view(row);
    },

    async update(user, id, body) {
      const row = ownRow(user, id);
      if (!row) throw httpError(404, t('This IPTV source does not exist'));
      const cur = fromRow(row);
      scheduleFrom(body);
      streamsFrom(body);
      const spec = normalize(body, cur);
      const changed = spec.url !== cur.url || spec.user !== cur.user || spec.password !== cur.password;
      if (!changed) {
        renameRow.run(spec.label, cur.id);
        setExtras(user, cur.id, body);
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
      setExtras(user, cur.id, body);
      background(fromRow(ownRow(user, id)));
      return view(ownRow(user, id));
    },

    remove(user, id) {
      const r = deleteRow.run(Number(id), Number(user.id));
      if (!r.changes) throw httpError(404, t('This IPTV source does not exist'));
      dropEpisodes(`${Number(id)}:`);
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
    // A provider often has one version per language. `prefer` = the languages that come first, for example ['nl', 'en']: those versions
    // are put before the rest, and without that only the first few would show, in the order of the provider. Every one has `lang` ('nl',
    // 'en' or '' when unknown) and `rank` (its place in `prefer`, -1 = not in it). `all` = no limit on the number: to check that a chosen
    // file belongs to this title. For a series every version costs a question to the provider, so there are fewer of them.
    find(sources, type, id, d, { prefer = [], all = false } = {}) {
      const per = all ? 200 : type === 'movie' ? 8 : 5;
      const total = all ? 400 : type === 'movie' ? 12 : 8;
      const rankOf = (lang) => prefer.indexOf(lang);
      const out = [];
      for (const src of sources || []) {
        const yearOk = (it) => !it.year || !d.year || Math.abs(it.year - d.year) <= 1;
        const seen = new Set();
        const cands = [];
        const take = (it) => {
          if (seen.has(it.ext_id)) return;
          seen.add(it.ext_id);
          const lang = langOf(it.name, it.category);
          cands.push({ source_id: src.id, source: src.label, ext_id: it.ext_id, name: it.name, category: it.category, ext: it.ext, year: it.year, lang, rank: rankOf(lang) });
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
        out.push(...byPreference(cands).slice(0, per));
      }
      return byPreference(out).slice(0, total);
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
      const busy = episodesPending.get(key);
      if (busy) return busy;
      const job = (async () => {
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
        // Not kept if the source was changed or removed while we were waiting (then this job is no longer the one that is registered).
        if (episodesPending.get(key) === job) {
          episodesCache.set(key, { list, until: Date.now() + 10 * 60e3 });
          if (episodesCache.size > 200) episodesCache.delete(episodesCache.keys().next().value);
        }
        return list;
      })();
      episodesPending.set(key, job);
      try {
        return await job;
      } finally {
        if (episodesPending.get(key) === job) episodesPending.delete(key);
      }
    },

    /* ---- playing ---- */

    streamPath,
    verify,

    // Fetches the video from the provider and passes it on, with support for seeking (Range). Only for addresses that the app itself has
    // signed (see verify). The address with the login never ends up in any response.
    // elsewhere: async () => the same title at other sources, [{ src, kind, id, ext }], for when this one is full.
    async stream({ src, kind, id, ext, method, range, res, user, ip = '', elsewhere = async () => [] }) {
      let entry = null; // this playback in `live`, as soon as it is registered
      const text = (status, msg) => {
        if (entry) live.delete(entry); // not playing: do not keep the place taken until the connection closes
        if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(msg);
      };
      const act = actOf(src.id, user.id, kind, id);
      if (method !== 'HEAD') {
        const go = await place({ src, kind, id, ext }, user, act, !range || /^bytes=0-/i.test(range), elsewhere);
        if (!go) {
          const limit = limitOf(src);
          trace(src, 'warn', tn(limit, 'playing {what}: not started, {n} stream is already playing and the subscription allows only {n}', 'playing {what}: not started, {n} streams are already playing and the subscription allows only {n}', { what: kind === 'movie' ? t('movie') : t('episode'), n: limit }), undefined, t('playing: not started, the number of streams at the same time has been reached'));
          return text(409, tn(limit, 'IPTV is already in use: your subscription allows {n} stream at the same time. Stop the other one first.', 'IPTV is already in use: your subscription allows {n} streams at the same time. Stop one of them first.', { n: limit }));
        }
        ({ src, kind, id, ext } = go);
        // Registered before the connection to the provider is opened, so that a second request right after it already sees this one.
        entry = { res, kodi: /kodi/i.test(String(res.req?.headers?.['user-agent'] || '')), ip, src: src.id, account: accountOf(src), user: Number(user.id), key: `${kind}:${id}`, act, since: Date.now(), start: 0, sent: 0, total: null };
        live.add(entry);
      }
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
      if (entry) {
        const mine = entry;
        noteOpen(mine);
        res.on('close', () => {
          live.delete(mine);
          noteClose(mine);
          const m = moved.get(act);
          if (m) m.at = Date.now();
        });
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
        if (mineEntry) Object.assign(mineEntry, { sent, last: Date.now() });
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

    activity,
    closeStream,

    // How many at once is watched at this source (then whoever plays asks first whether there is room).
    guarded: (src) => limitOf(src) > 0,
    // The names of who takes the last connection of this source, or null if this person can start the title.
    inUseBy(src, user, kind, id) {
      const limit = limitOf(src);
      const list = limit ? occupants(src, Number(user.id), `${kind}:${id}`) : [];
      return limit && list.length >= limit ? [...new Set(list.map((o) => o.user))] : null;
    },
    nameOf,
    // Keeps the place for this person's player, that will ask for the video in a moment.
    hold: (src, user, kind, id) => reserve(src, Number(user.id), `${kind}:${id}`),
    letGo(src, user) {
      reserved.delete(`${accountOf(src)}|${user.id}`);
    },
    // From now on this title comes from another source for this person: from = what the address says, to = { src, kind, id, ext }.
    move(user, from, to) {
      moved.set(actOf(from.src.id, user.id, from.kind, from.id), { to, at: Date.now() });
      reserve(to.src, Number(user.id), `${to.kind}:${to.id}`);
      if (moved.size > 200) moved.delete(moved.keys().next().value);
    },
    victims,
    // Stops what victims() gave, and with it the connections to the provider, and keeps the place for this title.
    async release(src, user, kind, id, list) {
      reserve(src, Number(user.id), `${kind}:${id}`);
      const n = list.reduce((sum, o) => sum + kick(o, user), 0);
      // The provider needs a moment to see that the connection is gone. Starting the next title straight away would count as two.
      if (n) await new Promise((done) => setTimeout(done, 1500));
    },

    // Who is watching through IPTV now, at the sources this user can use: [{ id, name, source, since, mine, may_stop }]. No titles.
    now(user) {
      const mine = new Map(sourcesFor(user).map((s) => [s.id, s]));
      const out = new Map();
      for (const e of live) {
        if (!mine.has(e.src) || Date.now() - e.since >= STALE) continue;
        const own = e.user === Number(user.id);
        const was = out.get(e.act);
        if (was) was.since = Math.min(was.since, e.since);
        else out.set(e.act, { id: viewId(e.act), name: nameOf(e.user), source: mine.get(e.src).label, since: e.since, mine: own, may_stop: own || !!user.iptv_priority });
      }
      return [...out.values()].sort((a, b) => a.since - b.since);
    },
    stop(user, id) {
      const list = this.now(user).filter((x) => x.id === id);
      if (!list.length) throw httpError(404, t('This stream has already stopped.'));
      if (!list[0].may_stop) throw httpError(403, t("You may not stop somebody else's stream."));
      const mine = [...live].filter((e) => viewId(e.act) === id);
      kick({ user: mine[0].user, key: mine[0].key, live: mine }, user);
    },
    // Who stopped this person's stream since the last time the website asked.
    stoppedBy(userId) {
      const names = stoppedFor.get(userId) || [];
      stoppedFor.delete(userId);
      return names;
    },

    // Closes the streams that one Kodi has open (and with them the connection to the provider): what was started on it (acts), and what comes
    // from its address and was not started on another one. Returns the number.
    dropKodiStreams({ acts = [], others = [], ip = null } = {}) {
      let n = 0;
      for (const e of [...live]) {
        if (!e.kodi || !(acts.includes(e.act) || (ip && e.ip === ip && !others.includes(e.act)))) continue;
        n++;
        e.res.destroy();
      }
      return n;
    },
  };

  return api;
}
