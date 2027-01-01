import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUnlinked } from './src/unlinked.js';
import { createFiles } from './src/files.js';
import { cfg, enabled, REGIONS, KODI_IDS, isKodi, kodiOn, kodiIds, kodiList, kodiName, JELLYFIN_IDS, isJellyfin, jellyfinOn, jellyfinIds, jellyfinList, jellyfinName } from './src/config.js';
import { openDb } from './src/db.js';
import { httpError } from './src/http.js';
import { createTmdb } from './src/tmdb.js';
import { createPlex, createJellyfin } from './src/servers.js';
import { createArr } from './src/arr.js';
import { createUsers } from './src/users.js';
import { createQueries } from './src/queries.js';
import { createWriteback } from './src/writeback.js';
import { createUserSync } from './src/usersync.js';
import { createWatch } from './src/watch.js';
import { createSync } from './src/sync.js';
import { createSources, PARTS } from './src/sources.js';
import { createStreamLinks } from './src/streamlinks.js';
import { createSettings } from './src/settings.js';
import { createCalendar, iso } from './src/releases.js';
import { createSuggest, genreList } from './src/suggest.js';
import { cleanTheme, createThemes } from './src/themes.js';
import { createRecap } from './src/recap.js';
import { createExtras } from './src/extras.js';
import { createKodi } from './src/kodi.js';
import { createAuth } from './src/auth.js';
import { createIptv } from './src/iptv.js';
import { createServiceLogos } from './src/servicelogos.js';
import { createIptvWatch } from './src/iptvwatch.js';
import { createLists } from './src/lists.js';
import { createTitleLinks } from './src/titlelinks.js';
import { fetchPoster, imageType } from './src/avatars.js';
import { createAppDist } from './src/appdist.js';
import { createKodiWatch } from './src/kodiwatch.js';
import { createTvLogin } from './src/tvlogin.js';
import { createKodiAddon } from './src/kodiaddon.js';
import { createWhatsNew } from './src/whatsnew.js';
import { createTvs } from './src/tvs.js';
import { createInvites } from './src/invites.js';
import { createPublicShare } from './src/publicshare.js';
import { createShareLinks } from './src/sharelinks.js';
import { createLog } from './src/applog.js';
import brand from './src/brand.js';
import { t, tn, fmtNum, locale, language, dictionary, renderPage } from './src/i18n.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
let VERSION = '';
try {
  VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '';
} catch { /* leaving the version out of the log is fine too */ }

const db = openDb(cfg.dataDir, {
  defaultUser: cfg.defaultUser,
  plexToken: enabled.plex ? cfg.plex.token : null,
  jellyfinUserId: cfg.jellyfin.userId,
  jellyfinUser: cfg.jellyfin.user,
});
// The log for the administrator. Everything that goes into it passes through redact(): the keys, passwords and login names the app knows
// are replaced, including those of users' own IPTV sources.
const log = createLog({
  db,
  secrets: () => {
    const v = [
      cfg.tmdb.key, cfg.plex.token, cfg.radarr.apiKey, cfg.sonarr.apiKey,
      cfg.iptv.user, cfg.iptv.password, cfg.streamlinks.key, cfg.omdb.key,
    ];
    for (const id of JELLYFIN_IDS) v.push(cfg[id].apiKey);
    for (const id of KODI_IDS) v.push(cfg[id].user, cfg[id].password);
    for (const r of db.prepare('SELECT username, password, url FROM iptv_sources').all()) {
      v.push(r.username, r.password);
      try {
        v.push(new URL(r.url).hostname); // the address of a user's provider belongs to that user
      } catch { /* not a valid address */ }
    }
    for (const r of db.prepare('SELECT plex_token FROM users WHERE plex_token IS NOT NULL').all()) v.push(r.plex_token);
    return v;
  },
});
const tmdb = createTmdb({ cfg: cfg.tmdb, db });
const arr = createArr({ cfg });
const plex = createPlex(cfg.plex);
// Every Jellyfin has its own connection ('jellyfin', 'jellyfin2', ...); an unused one has no address and is never called.
const jellyfins = Object.fromEntries(JELLYFIN_IDS.map((id) => [id, createJellyfin(cfg[id])]));
// Every Kodi has its own connection ('kodi', 'kodi2', ...); an unused one has no address and is never called.
const kodis = Object.fromEntries(KODI_IDS.map((id) => [id, createKodi(cfg[id])]));
const iptv = createIptv({ db, conf: cfg.iptv, enabled, log });
// The folders of the file server: checking them, and playing what no server has.
const files = createFiles({
  db,
  cfg,
  tmdb,
  log,
  servers: () => [
    enabled.plex && { id: 'plex', name: 'Plex', read: () => plex.fetchLibrary() },
    ...jellyfinIds().map((id) => ({ id, name: jellyfinName(id), read: () => jellyfins[id].fetchLibrary() })),
    ...kodiIds().map((id) => ({ id, name: kodiName(id), read: () => kodis[id].fetchLibrary() })),
  ].filter(Boolean),
  arrs: () => [
    enabled.radarr && { type: 'movie', name: 'Radarr', read: () => arr.listMovies() },
    enabled.sonarr && { type: 'tv', name: 'Sonarr', read: () => arr.listSeries() },
  ].filter(Boolean),
});
// Afterwards: was it watched to the end? (Only for testing: waiting times in milliseconds.)
const WATCH_TEST_MS = Number(process.env.IPTV_WATCH_TEST_MS) || 0;
const iptvWatch = createIptvWatch({
  iptv: {
    activity: (src, kind, id, user) => (src === 'files' ? files.activity(src, kind, id) : iptv.activity(src, kind, id, user)),
    closeStream: (src, kind, id, user) => (src === 'files' ? files.closeStream(src, kind, id) : iptv.closeStream(src, kind, id, user)),
  },
  // Played to the end: it is Watched, no question needed (watch is made a little further on; this runs long after that).
  finish: (userId, it) => watch.set({ userId, type: it.type, id: it.tmdb_id, season: it.season ?? null, episode: it.episode ?? null, watched: true }),
  // Is nothing playing on that Kodi any more? If it does not answer, we do not know.
  idle: async (id) => {
    const players = await Promise.race([kodis[id].activePlayers(), new Promise((r) => { setTimeout(r, 1500, null).unref(); })]);
    return Array.isArray(players) ? !players.length : null;
  },
  ...(WATCH_TEST_MS
    ? { grace: WATCH_TEST_MS, cutGrace: WATCH_TEST_MS * 4, minMs: WATCH_TEST_MS, startWait: 60e3, unit: WATCH_TEST_MS / 30, minWatch: WATCH_TEST_MS }
    : {}),
});
const appDist = createAppDist({ dir: cfg.appDistDir || path.join(ROOT, 'dist') });
const kodiWatch = createKodiWatch({
  kodis,
  pollMs: Number(process.env.KODI_WATCH_POLL_MS) || 2000, // only for testing
  onStopped: (id) => {
    iptvWatch.stopped(id);
    // Only what this Kodi was playing: somebody else can be watching on another one.
    const playing = iptvWatch.onKodis();
    let ip = null;
    try { ip = new URL(cfg[id].url).hostname; } catch { /* no address */ }
    const n = iptv.dropKodiStreams({ acts: playing.filter((x) => x.kodi === id).map((x) => x.act), others: playing.filter((x) => x.kodi !== id).map((x) => x.act), ip });
    log.add('info', 'kodi', tn(n, 'Stop in Kodi: {n} IPTV stream cut off', 'Stop in Kodi: {n} IPTV streams cut off') + (cfg.kodiQuitOnStop && enabled.kodi ? t(', Kodi is being closed') : ''));
  },
  quit: (id) => cfg.kodiQuitOnStop && kodiOn(id),
  log: (m) => log.add('warn', 'kodi', m), // also goes to the server log
});
const users = createUsers({ db, cfg });
const titleLinks = createTitleLinks({ db });
const auth = createAuth({ db, cfg });
const tvLogin = createTvLogin({ db, auth, users, cfg });
const queries = createQueries(db);
const writeback = createWriteback({ db, enabled, plex, jellyfins, kodis, users });
const userSync = createUserSync({ db, enabled, plex, jellyfins, kodis, writeback, users });
const watch = createWatch({ db, tmdb, queries, writeback });
const calendar = createCalendar(db);
const themes = createThemes({ tmdb });
const suggest = createSuggest({ db, tmdb, themes });
const recap = createRecap({ db, tmdb });
const lists = createLists({ db, tmdb });
// Inviting people to a list and keeping lists the same on two servers. The port for the internet is made further on, with the server.
let publicShare = null;
const invites = createInvites({ db, cfg, tmdb, lists, queries, watch, log, brand, publicBase: () => publicShare?.base() || '' });
const shareLinks = createShareLinks({ db, cfg, tmdb, lists, log, brand, invites });
lists.setExtras((id, mine) => ({ ...shareLinks.info(id, mine), ...invites.info(id, mine) }));
const extras = createExtras({ db, cfg });
const streamlinks = createStreamLinks({ cfg, enabled });
// Just before playing on a Kodi: what do the Kodi's say about this title? What is newer than the app knows goes into the app (and from
// there to the others, in the background).
const pullTitle = async (user, type, id) => {
  await userSync.run(user, undefined, { title: { type, id } });
  writeback.flush({ userId: user.id }).catch(() => {});
};
const serviceLogos = createServiceLogos({ tmdb, enabled, dir: path.join(path.resolve(cfg.dataDir), 'logos', 'service'), off: process.env.SERVICE_ICONS === '0' }); // (off is only for the tests)
const sources = createSources({ serviceLogos, db, cfg, enabled, tmdb, queries, plex, jellyfins, kodis, iptv, files, iptvWatch, users, streamlinks, pull: pullTitle, log, deadlines: process.env.WATCH_DEADLINE_MS ? Object.fromEntries(PARTS.map((n) => [n, Number(process.env.WATCH_DEADLINE_MS)])) : undefined }); // (the variable is only for the tests)
// Opening a title on a TV in the house. (The variables are only for the tests: a fake TV on this machine.)
const TV_TEST = process.env.TV_TEST_PORTS ? process.env.TV_TEST_PORTS.split(',').map(Number) : null;
const whatsNew = createWhatsNew({ tmdb, streamlinks, enabled });
const tvs = createTvs({ db, sources, log, brand, ...(TV_TEST ? { ports: { pair: TV_TEST[0], remote: TV_TEST[1] }, allowAny: true, waitMs: 400 } : {}) });
const unlinked = createUnlinked({ db, tmdb });
const sync = createSync({ db, cfg, enabled, tmdb, arr, iptv, plex, jellyfins, kodis, users, userSync, writeback, unlinked, log, scheduleTickMs: Number(process.env.IPTV_SCHEDULE_TICK_MS) || 60e3 });
const kodiAddon = createKodiAddon({ db, auth, users, cfg, brand, tmdb, queries, lists, invites, sources, watch, resolve: (type, item) => sync.resolve(type, item) });

// Kodi has one watch status. If no user is linked to it yet, it becomes the first user.
function adoptKodi() {
  if (!enabled.kodi || users.all().some((u) => u.kodi)) return;
  const first = users.all()[0];
  if (first) users.update(Number(first.id), { kodi: true });
}

// Addresses and keys entered under Settings. They take precedence over .env and apply immediately, without a restart.
const settings = createSettings({
  db,
  onChange(changed) {
    // Which groups changed, never what is in them.
    log.add('info', 'settings', t('Connections changed: {names}', { names: [...changed].join(', ') }));
    for (const id of JELLYFIN_IDS) jellyfins[id].reset();
    sources.reset();
    extras.reset();
    whatsNew.reset();
    // The Plex token of the server owner is also the token of the first user, as long as that user has none of their own.
    if (changed.has('plex') && enabled.plex) {
      const first = users.all()[0];
      if (first && !first.plex_token) users.update(Number(first.id), { plex_token: cfg.plex.token });
    }
    if ([...changed].some(isKodi)) adoptKodi();
    // A different provider or login: the old list is no longer right. With a complete login, fetch the new list straight away.
    if (changed.has('iptv')) {
      iptv.reset();
      if (enabled.iptv) sync.run(['iptv']);
    }
    sync.start(); // new interval or new connections
  },
});
settings.load();
adoptKodi();

/* ------------------------------ hulpfuncties ------------------------------ */

function ref(type, id) {
  const n = Number(id);
  if ((type !== 'movie' && type !== 'tv') || !Number.isInteger(n) || n <= 0) {
    throw httpError(400, t('Invalid type or id'));
  }
  return { type, id: n };
}

const optInt = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw httpError(400, t('Invalid season or episode number'));
  return n;
};

const intParam = (v, d, max) => Math.min(Math.max(parseInt(v, 10) || d, 0), max);

const dateParam = (v, fallback) => {
  if (!v) return fallback;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw httpError(400, t('Use dates as YYYY-MM-DD'));
  return v;
};

// The first value of a header that a proxy may have added to.
const first = (v) => String(v || '').split(',')[0].trim();

// The address with which this request reached the app, for a player that has to be able to reach the app itself (Kodi).
function originOf(req) {
  const host = first(req.headers['x-forwarded-host']) || first(req.headers.host);
  if (!/^[\w.\-]+(:\d{1,5})?$|^\[[\da-f:]+\](:\d{1,5})?$/i.test(host)) throw httpError(400, t('Invalid Host header'));
  const proto = first(req.headers['x-forwarded-proto']) === 'https' ? 'https' : 'http';
  return `${proto}://${host}`;
}

const reason = (e) =>
  e.status === 401 ? t('access refused (401)') : /fetch failed|ECONN|ENOTFOUND/i.test(e.message) ? t('unreachable') : e.message;

/* --------------------------------- routes --------------------------------- */

const routes = [];
// Every route has an access level, and without a choice it is "user" (logged in). A route is only reachable without logging in if it has {
// access: 'public' } on purpose; { access: 'admin' } is only for the administrator.
const route = (method, re, fn, opts = {}) => routes.push({ method, re, fn, access: opts.access || 'user' });
const RAW = Symbol('raw'); // the route wrote the response itself (a file, for example)

route('GET', /^\/health$/, async () => ({ ok: true }), { access: 'public' });

// Which paired TV each Kodi runs on (the one with the address of that Kodi; see tvs.forKodi), so that the Watch panel can offer "this TV"
// as one choice for both. It asks the name service now and then, so the answer is kept for a moment and is forgotten when a TV changes.
let kodiTvs = { at: 0, map: {} };
async function kodiTvMap() {
  if (Date.now() - kodiTvs.at < 30000) return kodiTvs.map;
  const only = kodiIds().length === 1;
  const map = {};
  for (const id of kodiIds()) map[id] = (await tvs.forKodi(kodiHost(id), only).catch(() => null))?.id ?? null;
  kodiTvs = { at: Date.now(), map };
  return map;
}
const tvChanged = (out) => { kodiTvs.at = 0; return out; };

route('GET', /^\/api\/config$/, async ({ user }) => ({
  ...enabled,
  // the Kodi's that are set up, with their names and the paired TV they run on ({ id, name, tv })
  kodis: await kodiTvMap().then((map) => kodiList().map((k) => ({ ...k, tv: map[k.id] == null ? null : Number(map[k.id]) }))),
  jellyfins: jellyfinList(), // the Jellyfin servers that are set up, with their names ({ id, name })
  images: cfg.tmdb.images,
  language: cfg.tmdb.language,
  regions: REGIONS,
  player_logos: serviceLogos.players(),
  has_files: files.any(), // a title of the file server: then the library gets it as a source to filter on
  trusted_header: !!cfg.trustedUserHeader,
  several_users: users.all().filter((u) => !u.disabled).length > 1, // then your picture opens the list to switch
  tvs: users.pub(user).can_tv ? tvs.list() : [], // the TVs on which this user may open a title
  guide: guideOpen(), // the step-by-step guide after a fresh installation has not been finished or put away yet
}));

// Whether the step-by-step guide still has to open by itself. Only after the first setup; an installation that was there already never gets it.
function guideOpen(on) {
  if (on !== undefined) db.prepare("INSERT INTO settings(key, value) VALUES('guide', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(on ? 'open' : 'done');
  return db.prepare("SELECT value FROM settings WHERE key = 'guide'").get()?.value === 'open';
}
route('POST', /^\/api\/guide\/done$/, async () => ({ guide: guideOpen(false) }), { access: 'admin' });

/* ---- connections (addresses and keys of the servers) ---- */

route('GET', /^\/api\/server-settings$/, async () => settings.view(), { access: 'admin' });
route('PUT', /^\/api\/server-settings$/, async ({ body }) => settings.save(body), { access: 'admin' });

const SERVICE = { tmdb: 'TMDB', plex: 'Plex', radarr: 'Radarr', sonarr: 'Sonarr', iptv: 'IPTV', streamlinks: 'Streaming-links', omdb: 'OMDb' };
for (const id of KODI_IDS) SERVICE[id] = 'Kodi';
for (const id of JELLYFIN_IDS) SERVICE[id] = 'Jellyfin';
// Usual ports, only for a hint when someone forgets the port.
const DEFAULT_PORT = { plex: 32400, radarr: 7878, sonarr: 8989, iptv: 8080 };
for (const id of KODI_IDS) DEFAULT_PORT[id] = 8080;
for (const id of JELLYFIN_IDS) DEFAULT_PORT[id] = 8096;
const portTip = (g) => {
  try {
    if (DEFAULT_PORT[g] && !new URL(cfg[g].url).port) {
      return t('. There is no port in the address; {v1} usually uses port {v2}, for example http://192.168.2.10:{v3}', { v1: SERVICE[g], v2: DEFAULT_PORT[g], v3: DEFAULT_PORT[g] });
    }
  } catch { /* not a valid address: the message of the connection itself is enough */ }
  return '';
};

// Checks one connection with what is set now, without changing anything.
route('POST', /^\/api\/server-settings\/test$/, async ({ body }) => {
  const g = body?.group;
  if (!SERVICE[g]) throw httpError(400, t('Unknown connection'));
  const done = (ok, message) => ({ server: g, ok, message });
  if (isKodi(g) ? !kodiOn(g) : isJellyfin(g) ? !jellyfinOn(g) : !enabled[g]) {
    return done(false, ['tmdb', 'streamlinks', 'omdb'].includes(g)
      ? t('No key entered yet')
      : isKodi(g) ? t('Enter the address of Kodi')
        : g === 'iptv' ? t('Enter the address, username and password of your IPTV provider')
          : t('Enter the address and key of {v1}', { v1: SERVICE[g] }));
  }
  try {
    if (g === 'tmdb') {
      await tmdb.ping();
      return done(true, t('The key is accepted by TMDB'));
    }
    if (g === 'plex') {
      const n = await plex.sectionCount(cfg.plex.token);
      return done(n > 0, n > 0 ? t('Connected, {n} libraries found', { n }) : t('Connected, but this token sees no libraries'));
    }
    if (g === 'streamlinks') {
      const r = await streamlinks.ping();
      return done(r.found, r.found
        ? t('Connected. For a test movie {options} links were found. The free plan allows 100 requests a day; {app} remembers every answer for a day.', { options: r.options })
        : t('Connected, but the test movie was not found'));
    }
    if (isKodi(g)) {
      const r = await kodis[g].ping();
      const owner = users.all().find((u) => u.kodi);
      return done(true, t('Connected{v1}: {movies} movies and {shows} series in the library. {v4}', { v1: r.version ? t(' with Kodi {version}', { version: r.version }) : '', movies: r.movies, shows: r.shows, v4: owner ? t("Kodi's watch status belongs to {name}.", { name: owner.name }) : t('Under Users, choose whose watch status comes from Kodi.') }));
    }
    if (g === 'iptv') {
      const r = await iptv.ping();
      const bits = [];
      if (r.status) bits.push(t('account {status}', { status: r.status.toLowerCase() === 'active' ? t('active') : r.status }));
      if (r.trial) bits.push(t('trial subscription'));
      if (r.expires) bits.push(`${r.expires < Date.now() ? t('expired on') : t('until')} ${new Date(r.expires).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' })}`);
      if (r.maxConnections) bits.push(tn(r.maxConnections, '{n} connection at a time', '{n} connections at a time'));
      const cats = r.movieCategories != null ? t(' {movieCategories} movie categories and {v2} series categories.', { movieCategories: r.movieCategories, v2: r.seriesCategories ?? 0 }) : '';
      const s = iptv.summary();
      const have = s.movies + s.shows ? t(' The catalogue holds {v1} movies and {v2} series.', { v1: fmtNum(s.movies), v2: fmtNum(s.shows) }) : t(' The list will be fetched at the next sync.');
      return done(r.expires == null || r.expires > Date.now(), t('Connected{bits}.{cats}{have}', { bits: bits.length ? ` (${bits.join(', ')})` : '', cats, have }));
    }
    if (g === 'omdb') {
      const r = await extras.pingOmdb();
      return done(!!r, r
        ? t('Connected. For a test movie {app} got IMDb {v1}. The free plan allows 1000 requests a day; {app} remembers every answer for a week.', { v1: r.imdb?.score != null ? fmtNum(r.imdb.score) : '?' })
        : t('Connected, but the test movie was not found'));
    }
    if (isJellyfin(g)) {
      const list = await jellyfins[g].users();
      return done(true, t('Connected, {n} users found', { n: list.length }));
    }
    const info = await arr.info(g);
    const profiles = info.profiles.map((p) => `${p.id} = ${p.name}`).join(', ') || t('none');
    const roots = info.roots.join(', ') || t('none');
    return done(true, t('Connected{v1}. Quality profiles: {profiles}. Root folders: {roots}. If you leave this empty, {app} uses the first profile and the first folder.', { v1: info.version ? t(' with version {version}', { version: info.version }) : '', profiles, roots }));
  } catch (e) {
    // OMDb explains what is wrong itself (key or daily limit); with the other services 401 is simply "access denied".
    return done(false, (e.friendly || (g === 'omdb' && e.status) ? e.message : reason(e)) + portTip(g));
  }
}, { access: 'admin' });

/* ---- logging in ---- */

const AUTH_MODE = cfg.trustedUserHeader ? 'header' : 'accounts';

// Who is making the request? With TRUSTED_USER_HEADER the reverse proxy decides that, otherwise the app's own session cookie.
function identify(req, optional) {
  if (cfg.trustedUserHeader) {
    try {
      return users.fromProxyHeader(req);
    } catch (e) {
      if (optional) return null;
      throw e;
    }
  }
  const u = auth.authenticate(req);
  if (!u && !optional) throw httpError(401, t('Log in first'));
  return u;
}

// As long as nobody has a password, the owner picks the first one with a code from the server log.
function announceSetup() {
  const code = auth.prepareSetup();
  if (code) {
    console.log(t('{app} has not been set up yet. Open {app} in the browser and use the setup code {code} to choose the password of {v2}.', { code, v2: auth.setupUser()?.name || t('the admin') }));
  }
}

route('GET', /^\/api\/session$/, async ({ user, req }) => {
  const out = { mode: AUTH_MODE, authenticated: !!user, tv_profiles: AUTH_MODE === 'accounts' && tvLogin.enabled() };
  if (user) out.user = users.pub(user);
  else if (AUTH_MODE === 'header') {
    try {
      users.fromProxyHeader(req);
    } catch (e) {
      out.error = e.message;
    }
  }
  else if (AUTH_MODE === 'accounts' && auth.setupRequired()) {
    if (!auth.setupCode) announceSetup();
    out.setup_required = true;
    out.setup_user = auth.setupUser()?.name || null;
  }
  return out;
}, { access: 'public' });

const needAccounts = () => {
  if (cfg.trustedUserHeader) throw httpError(400, t("You don't log in to {app} here: your reverse proxy does that."));
};

// What happens when someone logs in goes into the log, with the address it came from. The name someone typed in a failed attempt stays out:
// a password may have been typed in that field.
async function tracked(what, req, fn) {
  try {
    const r = await fn();
    log.add('info', 'login', t('{what}: succeeded for {name} (from {v3})', { what, name: r.user.name, v3: auth.clientIp(req) }));
    return r;
  } catch (e) {
    const where = auth.clientIp(req);
    if (e.status === 429) log.add('warn', 'login', t('{what}: blocked after too many attempts (from {where}): {message}', { what, where, message: e.message }));
    else if (e.status === 401) log.add('warn', 'login', t('{what}: failed, the name or the password/code is wrong (from {where})', { what, where }));
    else log.add('debug', 'login', t('{what}: {message} (from {where})', { what, message: e.message, where }));
    throw e;
  }
}

route('POST', /^\/api\/login$/, async ({ body, req, setCookie }) => {
  needAccounts();
  const { user, token } = await tracked(t('Log in'), req, () => auth.login(body, req));
  auth.logout(req); // whoever was logged in here before
  setCookie(auth.cookieFor(token, req));
  return { user: users.pub(user) };
}, { access: 'public' });

// Redeem an invitation or recovery code for a password of your own.
route('POST', /^\/api\/redeem$/, async ({ body, req, setCookie }) => {
  needAccounts();
  const { user, token, invite } = await tracked(t('Use code and choose password'), req, () => auth.redeem(body, req));
  setCookie(auth.cookieFor(token, req));
  if (invite) users.setSetup(user.id, true); // until they finish "Get started" (PUT /api/me with setup: false)
  return { user: users.pub(user), welcome: invite }; // welcome: it was a new account, so the app walks them through getting started
}, { access: 'public' });

// The very first time: the owner chooses a password with the setup code from the server log.
route('POST', /^\/api\/setup$/, async ({ body, req, setCookie }) => {
  needAccounts();
  const { user, token } = await tracked(t('First-time setup with the setup code'), req, () => auth.setup(body, req));
  guideOpen(true); // a fresh installation: the app now walks the administrator through the connections
  setCookie(auth.cookieFor(token, req));
  return { user: users.pub(user) };
}, { access: 'public' });

// forget: this device also no longer offers this person when switching users.
route('POST', /^\/api\/logout$/, async ({ req, body, setCookie }) => {
  const user = body?.forget === true && AUTH_MODE === 'accounts' ? identify(req, true) : null;
  if (user) tvLogin.forgetHere(user, req);
  auth.logout(req);
  setCookie(auth.clearCookie(req));
  return { ok: true };
}, { access: 'public' });

/* ---- logging in on the TV: "Who is watching?" (src/tvlogin.js) ---- */

// Which profiles are on this TV? Only whoever has the cookie of this device gets to see names.
route('GET', /^\/api\/tv\/profiles$/, async ({ req }) => (AUTH_MODE === 'accounts' ? tvLogin.profiles(req) : { enabled: false, profiles: [] }), { access: 'public' });

// Pick a profile on this TV, without a password (not for the administrator).
route('POST', /^\/api\/tv\/login$/, async ({ body, req, setCookie }) => {
  needAccounts();
  let r;
  try {
    r = await tvLogin.login(body, req);
  } catch (e) {
    log.add('warn', 'login', t('Choosing a profile on a TV failed (from {v1}): {message}', { v1: auth.clientIp(req), message: e.message }));
    throw e;
  }
  const { user, token } = r;
  auth.logout(req);
  log.add('info', 'login', t('Profile chosen on a TV: {name} (from {v2})', { name: user.name, v2: auth.clientIp(req) }));
  setCookie(auth.cookieFor(token, req));
  return { user: users.pub(user) };
}, { access: 'public' });

// Just logged in on the TV with a password: this device remembers you, so next time you only pick your profile.
route('POST', /^\/api\/tv\/remember$/, async ({ user, body, req, setCookie }) => {
  needAccounts();
  const r = tvLogin.remember(user, body, req);
  if (r.cookie) setCookie(r.cookie);
  return { ok: true };
});

// The administrator on the TV: the TV asks for a code, the administrator's phone approves and shows the 6-digit code.
route('POST', /^\/api\/tv\/link$/, async ({ req }) => {
  needAccounts();
  const out = await tvLogin.startLink(req);
  log.add('info', 'login', t('A TV asks to be linked to the admin (from {v1})', { v1: auth.clientIp(req) }));
  return out;
}, { access: 'public' });

route('POST', /^\/api\/tv\/link\/confirm$/, async ({ body, req, setCookie }) => {
  needAccounts();
  let c;
  try {
    c = tvLogin.confirm(body, req);
  } catch (e) {
    log.add('warn', 'login', t("Entering the TV's code failed (from {v1}): {message}", { v1: auth.clientIp(req), message: e.message })); // the code itself is never included
    throw e;
  }
  const { user, token, deviceCookie } = c;
  log.add('info', 'login', t('Admin logged in on a TV with the code (from {v1})', { v1: auth.clientIp(req) }));
  setCookie(deviceCookie ? [auth.cookieFor(token, req), deviceCookie] : auth.cookieFor(token, req));
  return { user: users.pub(user) };
}, { access: 'public' });

// Anybody: the TV shows a code, you enter it on your own phone (where you are logged in) and the TV is then logged in as you.
route('POST', /^\/api\/tv\/code$/, async ({ body, req }) => {
  needAccounts();
  const out = tvLogin.startCode(body, req);
  log.add('info', 'login', t('A TV shows a code to log in with the phone (from {v1})', { v1: auth.clientIp(req) })); // the code itself is never included
  return out;
}, { access: 'public' });

route('POST', /^\/api\/tv\/code\/poll$/, async ({ body, req, setCookie }) => {
  needAccounts();
  const r = tvLogin.pollCode(body, req);
  if (r.state !== 'done') return r;
  auth.logout(req);
  log.add('info', 'login', t('Logged in on a TV with the code: {name} (from {v2})', { name: r.user.name, v2: auth.clientIp(req) }));
  setCookie(r.deviceCookie ? [auth.cookieFor(r.token, req), r.deviceCookie] : auth.cookieFor(r.token, req));
  return { state: 'done', user: users.pub(r.user) };
}, { access: 'public' });

route('POST', /^\/api\/tv\/code\/check$/, async ({ body, user, req }) => {
  needAccounts();
  try {
    return tvLogin.enterCode(user, body, req, false);
  } catch (e) {
    log.add('warn', 'login', t("Entering the TV's code failed (from {v1}): {message}", { v1: auth.clientIp(req), message: e.message })); // the code itself is never included
    throw e;
  }
});
route('POST', /^\/api\/tv\/code\/approve$/, async ({ body, user, req }) => {
  needAccounts();
  const out = tvLogin.enterCode(user, body, req, true);
  log.add('info', 'login', t('{name} linked a TV with a code (from {v1})', { name: user.name, v1: auth.clientIp(req) }));
  return out;
});

// The TVs that the household already uses: whoever belongs to it puts themselves on one without a code.
route('GET', /^\/api\/tv\/household$/, async ({ user }) => ({ tvs: AUTH_MODE === 'accounts' ? tvLogin.household(user) : [] }));
route('POST', /^\/api\/tv\/household\/(\d+)$/, async ({ params, user, req }) => {
  needAccounts();
  const tv = tvLogin.useHousehold(user, params[0], true);
  log.add('info', 'login', t('{name} joined a TV of the household: {tv} (from {v1})', { name: user.name, tv, v1: auth.clientIp(req) }));
  return { tvs: tvLogin.household(user) };
});
route('DELETE', /^\/api\/tv\/household\/(\d+)$/, async ({ params, user }) => {
  needAccounts();
  tvLogin.useHousehold(user, params[0], false);
  return { tvs: tvLogin.household(user) };
});

route('GET', /^\/api\/tv\/requests$/, async () => ({ requests: tvLogin.pending() }), { access: 'admin' });
route('POST', /^\/api\/tv\/requests\/([0-9a-f]{32})\/approve$/, async ({ params, user }) => {
  const out = tvLogin.approve(params[0], user);
  log.add('info', 'login', t('TV request approved by the admin'));
  return out;
}, { access: 'admin' });
route('DELETE', /^\/api\/tv\/requests\/([0-9a-f]{32})$/, async ({ params, user }) => {
  tvLogin.deny(params[0], user);
  log.add('info', 'login', t('TV request declined by the admin'));
  return { ok: true };
}, { access: 'admin' });
route('PUT', /^\/api\/tv\/devices\/(\d+)$/, async ({ params, body }) => {
  tvLogin.renameDevice(Number(params[0]), body?.name);
  return { devices: tvLogin.devices() };
}, { access: 'admin' });
route('GET', /^\/api\/tv\/devices$/, async () => ({ devices: tvLogin.devices() }), { access: 'admin' });
route('DELETE', /^\/api\/tv\/devices\/(\d+)$/, async ({ params }) => {
  tvLogin.removeDevice(Number(params[0]));
  return { ok: true };
}, { access: 'admin' });
route('DELETE', /^\/api\/tv\/devices\/(\d+)\/users\/(\d+)$/, async ({ params }) => {
  tvLogin.removeProfile(Number(params[0]), Number(params[1]));
  return { ok: true };
}, { access: 'admin' });

/* ---- users ---- */

route('GET', /^\/api\/me$/, async ({ user }) => users.pub(user));

// What a user may change themselves: name, own Plex token and write-back. Rights and connections to the servers are up to the
// administrator.
route('PUT', /^\/api\/me$/, async ({ user, body }) => {
  const own = {};
  for (const k of ['name', 'plex_token', 'writeback']) if (body[k] !== undefined) own[k] = body[k];
  users.update(user.id, own);
  if (body.hide_langs !== undefined) users.setHideLangs(user.id, body.hide_langs);
  if (body.suggest !== undefined) users.setSuggest(user.id, body.suggest);
  if (body.iptv_langs !== undefined) users.setIptvLangs(user.id, body.iptv_langs);
  if (body.setup === false) users.setSetup(user.id, false); // "Get started" is done; it never starts again by itself
  return users.pub(users.get(user.id));
});

/* ---- updating the Android app ---- */

// What the server can offer the app. The app compares version_code with its own; downloading only happens on wifi (in the app).
route('GET', /^\/api\/app$/, async () => {
  const i = appDist.info();
  return i ? { available: true, ...i } : { available: false };
});

async function sendApk(res) {
  const f = await appDist.open();
  if (!f) throw httpError(404, t('There is no app update ready on this server'));
  res.writeHead(200, {
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Length': f.info.size,
    'Content-Disposition': `attachment; filename="${brand.name}.apk"`,
    'Cache-Control': 'no-store',
  });
  sendFile(res, f.fh.createReadStream({ autoClose: true }));
  return RAW;
}

route('GET', /^\/api\/app\/download$/, async ({ res }) => sendApk(res));

// Somebody who has just opened the link or the QR code of an invitation on an Android phone, and has no account yet (so no login either), is
// offered the app. The APK stays behind the login, with one exception: whoever shows a valid invitation (name and code, which stays valid)
// gets an address with a ticket that works for 15 minutes. The ticket is only in the memory of the server.
const appTickets = new Map(); // hash of the ticket -> time that it expires
const TICKET_MS = 15 * 60e3;
route('POST', /^\/api\/app\/invited$/, async ({ body, req }) => {
  needAccounts();
  auth.peekInvite(body, req);
  const i = appDist.info();
  if (!i) return { available: false };
  const now = Date.now();
  for (const [k, exp] of appTickets) if (exp < now) appTickets.delete(k);
  while (appTickets.size >= 200) appTickets.delete(appTickets.keys().next().value);
  const ticket = crypto.randomBytes(24).toString('base64url');
  appTickets.set(crypto.createHash('sha256').update(ticket).digest('hex'), now + TICKET_MS);
  return { available: true, version_name: i.version_name, size: i.size, url: `/api/app/invited/${ticket}` };
}, { access: 'public' });

route('GET', /^\/api\/app\/invited\/([A-Za-z0-9_-]{32})$/, async ({ res, params }) => {
  const key = crypto.createHash('sha256').update(params[0]).digest('hex');
  const exp = appTickets.get(key);
  if (!exp || exp < Date.now()) throw httpError(404, t('This download link has expired. Open the invitation again.'));
  return sendApk(res);
}, { access: 'public' });

/* ---- my IPTV (Xtream or m3u). Login details go in and never come out of the API again. ---- */

route('GET', /^\/api\/me\/iptv$/, async ({ user }) => iptv.list(user));
route('POST', /^\/api\/me\/iptv$/, async ({ user, body }) => iptv.add(user, body));
route('PUT', /^\/api\/me\/iptv\/(\d+)$/, async ({ user, params, body }) => iptv.update(user, params[0], body));
route('DELETE', /^\/api\/me\/iptv\/(\d+)$/, async ({ user, params }) => iptv.remove(user, params[0]));
route('POST', /^\/api\/me\/iptv\/(\d+)\/refresh$/, async ({ user, params }) => iptv.refreshNow(user, params[0]));

route('PUT', /^\/api\/me\/password$/, async ({ user, body, req }) => {
  needAccounts();
  await auth.changePassword(user, body, req);
  return { ok: true };
});

route('PUT', /^\/api\/me\/pin$/, async ({ user, body, req }) => {
  needAccounts();
  await auth.setPin(user, body, req);
  return { ok: true };
});

route('POST', /^\/api\/me\/logout-others$/, async ({ user, req }) => {
  auth.logoutOthers(user, req);
  return { ok: true };
});

// Names of the other users, to share lists with. Nothing else.
route('GET', /^\/api\/people$/, async ({ user }) => ({
  people: users.all().filter((u) => !u.disabled && u.id !== user.id).map((u) => ({ id: Number(u.id), name: u.name })),
}));

const adminView = (u) => ({ ...users.pub(u), pending_code: auth.pendingCode(u.id) });

route('GET', /^\/api\/users$/, async () => ({ users: users.all().map(adminView) }), { access: 'admin' });

// A new account gets a one-time code. The administrator passes it on; the user chooses their own password with it.
route('POST', /^\/api\/users$/, async ({ body }) => {
  const created = users.create(body);
  log.add('info', 'login', t('Account created: {name}', { name: created.name }));
  if (created.copied) log.add('info', 'login', t('Account {name} began as a copy of another account', { name: created.name })); // not which one, and not what was in it
  if (cfg.trustedUserHeader) return created;
  const c = auth.issueCode(created.id, 'invite');
  return { ...adminView(users.get(created.id)), code: c.code, code_expires_at: c.expires_at, ...(created.copied ? { copied: created.copied } : {}) };
}, { access: 'admin' });

route('POST', /^\/api\/users\/(\d+)\/code$/, async ({ params }) => {
  needAccounts();
  const target = users.get(Number(params[0]));
  if (!target) throw httpError(404, t('User not found'));
  const c = auth.issueCode(target.id, target.password_hash ? 'reset' : 'invite');
  log.add('info', 'login', t('Code created for {name} ({v2})', { name: target.name, v2: target.password_hash ? t('password reset') : t('invitation') })); // the code is never included
  return { ...adminView(target), code: c.code, code_expires_at: c.expires_at };
}, { access: 'admin' });

route('PUT', /^\/api\/users\/(\d+)$/, async ({ params, body }) => {
  const out = users.update(Number(params[0]), body);
  log.add('info', 'login', t('Account updated: {name} ({fields})', { name: out?.name || t('number {id}', { id: params[0] }), fields: (Object.keys(body || {}).filter((k) => k !== 'plex_token').join(', ') || t('nothing')) + (body?.plex_token !== undefined ? ', plex_token' : '') }));
  return out;
}, { access: 'admin' });
route('DELETE', /^\/api\/users\/(\d+)$/, async ({ params, user }) => {
  if (Number(params[0]) === Number(user.id)) throw httpError(409, t('You cannot delete your own account. Ask another admin to do it.'));
  const gone = users.get(Number(params[0]));
  users.remove(Number(params[0]));
  iptvWatch.forget(Number(params[0]));
  log.add('info', 'login', t('Account deleted: {name}', { name: gone?.name || t('number {id}', { id: params[0] }) }));
  return { ok: true };
}, { access: 'admin' });

// Profile picture: everyone can change their own, the admin everyone's. The picture itself (an upload) is served here too: to whoever is
// logged in, and on a TV to whoever may choose that profile there ("Who is watching?" comes before logging in).
route('PUT', /^\/api\/users\/(\d+)\/avatar$/, async ({ params, body, user }) => {
  const id = Number(params[0]);
  if (id !== Number(user.id) && user.role !== 'admin') throw httpError(403, t('Only the admin may do this.'));
  // A poster that was chosen: the server fetches it once and keeps it like an upload.
  const change = body?.kind === 'poster' ? { kind: 'image', data: (await fetchPoster(cfg.tmdb.images, body.poster)).toString('base64') } : body;
  const avatar = users.setAvatar(id, change);
  log.add('info', 'login', t('Profile picture changed: {name}', { name: users.get(id).name }));
  return { ok: true, avatar };
});

// Posters to choose from as a profile picture (see tmdb.picks): trending, films, series or cartoons.
route('GET', /^\/api\/avatar-picks$/, async ({ query }) => {
  const group = query.get('group') || 'trending';
  if (!['trending', 'films', 'series', 'cartoons'].includes(group)) throw httpError(400, t('Unknown group'));
  const items = await tmdb.picks(group);
  return { items: items.slice(0, 24).map((x) => ({ type: x.type, tmdb_id: x.tmdb_id, title: x.title, year: x.year, poster: x.poster })) };
});

route('GET', /^\/api\/avatar\/(\d+)$/, async ({ params, user, req, res }) => {
  const id = Number(params[0]);
  if (!user && !(AUTH_MODE === 'accounts' && tvLogin.hasProfile(req, id))) throw httpError(401, t('Log in first'));
  const img = users.avatarImage(id);
  if (!img) throw httpError(404, t('Not found'));
  res.writeHead(200, {
    'Content-Type': img.mime,
    'Content-Length': img.data.length,
    // The address carries the number of the upload (?v=), so a new picture is a new address.
    'Cache-Control': 'private, max-age=604800',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  res.end(req.method === 'HEAD' ? undefined : img.data);
  return RAW;
}, { access: 'public' });

route('GET', /^\/api\/jellyfin\/users$/, async ({ query }) => {
  const server = query.get('server') || 'jellyfin';
  if (!isJellyfin(server)) throw httpError(400, t('Unknown server'));
  if (!jellyfinOn(server)) throw httpError(400, t('{name} has not been set up. Enter the details under Settings, Connections.', { name: jellyfinName(server) }));
  return { users: await jellyfins[server].users() };
}, { access: 'admin' });

// Checks whether one user's connections work, without changing anything.
route('POST', /^\/api\/users\/(\d+)\/test$/, async ({ params, user: me }) => {
  if (Number(params[0]) !== Number(me.id) && me.role !== 'admin') throw httpError(403, t('Only the admin may do this'));
  const user = users.get(Number(params[0]));
  if (!user) throw httpError(404, t('User not found'));
  const results = [];
  if (!enabled.plex) results.push({ server: 'plex', ok: false, message: t('Plex has not been set up (see Connections)') });
  else if (!user.plex_token) results.push({ server: 'plex', ok: false, message: t('No Plex token entered yet') });
  else {
    try {
      const n = await plex.sectionCount(user.plex_token);
      results.push({ server: 'plex', ok: n > 0, message: n > 0 ? t('Works: {n} libraries visible', { n }) : t('The token works, but no libraries are visible for this user') });
    } catch (e) {
      results.push({ server: 'plex', ok: false, message: reason(e) });
    }
  }
  for (const server of JELLYFIN_IDS.filter((id) => id === 'jellyfin' || jellyfinOn(id))) {
    const name = jellyfinName(server);
    const link = users.jellyfinLink(user, server);
    if (!jellyfinOn(server)) results.push({ server, name, ok: false, message: t('{name} has not been set up (see Connections)', { name }) });
    else if (!link?.id && !link?.name) results.push({ server, name, ok: false, message: t('No {name} user chosen yet', { name }) });
    else {
      try {
        const list = await jellyfins[server].users();
        const hit = list.find((u) => u.id === link.id) || list.find((u) => u.name.toLowerCase() === (link.name || '').toLowerCase());
        results.push({ server, name, ok: !!hit, message: hit ? t('Works: linked to "{name}"', { name: hit.name }) : t('This {name} user does not exist (any more)', { name }) });
      } catch (e) {
        results.push({ server, name, ok: false, message: reason(e) });
      }
    }
  }
  return { results };
});

/* ---- titles of the servers that could not be linked to TMDB ---- */

const ownServers = () => [enabled.plex && 'plex', ...JELLYFIN_IDS.filter((id) => jellyfinOn(id)), ...KODI_IDS.filter((id) => kodiOn(id))].filter(Boolean);
const unlinkedView = () => {
  const v = unlinked.list(ownServers());
  return { ...v, items: v.items.map((i) => ({ ...i, sources: i.sources.map((s) => (isKodi(s) ? kodiName(s) : isJellyfin(s) ? jellyfinName(s) : SERVICE[s])) })) };
};
const unlinkedKey = (b) => {
  if (!['movie', 'tv'].includes(b?.type) || typeof b.name !== 'string' || !b.name || !(b.year == null || Number.isInteger(b.year))) throw httpError(400, t('Invalid request'));
  return [b.type, b.name, b.year];
};
route('GET', /^\/api\/unlinked$/, async () => unlinkedView(), { access: 'admin' });
route('POST', /^\/api\/unlinked\/link$/, async ({ body }) => {
  const key = unlinkedKey(body);
  if (!Number.isInteger(body.tmdb_id) || body.tmdb_id < 1) throw httpError(400, t('Invalid request'));
  const title = await unlinked.link(...key, body.tmdb_id);
  return { ...unlinkedView(), title };
}, { access: 'admin' });
route('POST', /^\/api\/unlinked\/undo$/, async ({ body }) => {
  unlinked.unlink(...unlinkedKey(body));
  return unlinkedView();
}, { access: 'admin' });

/* ---- checking the folders of the file server ---- */

route('GET', /^\/api\/files$/, async () => files.view(), { access: 'admin' });
route('POST', /^\/api\/files\/check$/, async () => {
  files.start();
  return files.view();
}, { access: 'admin' });
route('POST', /^\/api\/files\/link$/, async ({ body }) => {
  const { type, id } = ref(body.type, body.tmdb_id);
  const season = optInt(body.season);
  if (season > 99) throw httpError(400, t('Invalid request'));
  const title = await files.link(String(body.path || ''), type, id, season);
  return { ...await files.view(), title };
}, { access: 'admin' });
route('POST', /^\/api\/files\/unlink$/, async ({ body }) => {
  files.unlink(body?.id);
  return files.view();
}, { access: 'admin' });
// Playing a file of the file server: on Kodi, or in a player on this device (watch: "I am about to play this").
const fileArgs = (body) => {
  const { type, id } = ref(body.type, body.tmdb_id);
  const season = optInt(body.season);
  const episode = optInt(body.episode);
  if (!!season !== !!episode) throw httpError(400, t('Give season and episode together'));
  return [type, id, Number(body.link_id), String(body.file ?? ''), season ? { season, episode } : null];
};
route('POST', /^\/api\/files\/play$/, async ({ body, user, req }) => {
  const args = fileArgs(body);
  const out = await kodiPlay(t('File playing via Kodi on the TV'), body, () => sources.playFileOnKodi(user, ...args, originOf(req), kodiOf(body)));
  watchAfterStop(body);
  return out;
});
route('POST', /^\/api\/files\/watch$/, async ({ body, user }) => sources.watchFile(user, ...fileArgs(body)));
route('POST', /^\/api\/files\/search$/, async ({ body }) => {
  const id = files.arrIdOf(body?.type, body?.name);
  if (!id) throw httpError(404, t('Radarr or Sonarr does not follow this title'));
  await arr.searchAgain(body.type, id);
  return { ok: true };
}, { access: 'admin' });
route('POST', /^\/api\/files\/jellyfin-scan$/, async () => {
  const on = JELLYFIN_IDS.filter((id) => jellyfinOn(id));
  if (!on.length) throw httpError(400, t('Jellyfin has not been set up'));
  // Every Jellyfin server that is set up reads its folders again; one that does not answer is named, the others still get the command.
  const failed = [];
  for (const id of on) {
    try {
      await jellyfins[id].scan();
    } catch (e) {
      failed.push(t('{name} unreachable ({message})', { name: jellyfinName(id), message: reason(e) }));
    }
  }
  if (failed.length) throw httpError(502, failed.join(' · '));
  return { ok: true };
}, { access: 'admin' });

/* ---- discover, library, details ---- */

route('GET', /^\/api\/search$/, async ({ query, user }) => {
  const q = (query.get('q') || '').trim();
  if (!q) return { results: [], page: 1, total_pages: 1 };
  const page = intParam(query.get('page'), 1, 50) || 1;
  const r = await tmdb.search(q, page);
  // On the first page also the film collections and the actors with that name. If that fails, you simply do not see them.
  const [collections, people] = page === 1 ? await Promise.all([tmdb.searchCollections(q), tmdb.searchPeople(q)].map((x) => x.catch(() => []))) : [[], []];
  return { ...r, results: queries.decorate(user.id, r.results), collections, people };
});

// An actor with their films and series.
route('GET', /^\/api\/person\/(\d{1,9})$/, async ({ params, user }) => {
  const p = await tmdb.person(Number(params[0]));
  return { ...p, items: queries.decorate(user.id, p.items) };
});

/* ---- film collections (James Bond) ---- */

route('GET', /^\/api\/collection\/(\d+)$/, async ({ params, user }) => {
  const c = await tmdb.collection(Number(params[0]));
  return { ...c, parts: queries.decorate(user.id, c.parts) };
});

// Several films of a collection at once: action = watchlist or request. The website sends which ones (after you have seen how many it
// is); only films that really are in the collection count, and what is already on it or already there is skipped.
route('POST', /^\/api\/collection\/(\d+)$/, async ({ params, body, user }) => {
  const action = body.action === 'request' ? 'request' : 'watchlist';
  if (action === 'request') mayRequest(user, 'movie');
  const c = await tmdb.collection(Number(params[0]));
  const asked = new Set((Array.isArray(body.ids) ? body.ids : []).map(Number));
  const todo = queries.decorate(user.id, c.parts.filter((p) => asked.has(p.tmdb_id)))
    .filter((p) => (action === 'request' ? !atHome(p.state) : !p.state.watchlist));
  const { done, failed } = await inTurn(todo, (p) => (action === 'request' ? requestTitle(user, 'movie', p.tmdb_id) : addToWatchlist(user.id, 'movie', p.tmdb_id)));
  return { done, failed };
});

// Does one thing for several titles, a few at a time. What fails does not hold up the rest: { done: [ids], failed: [{ id, title, message }] }.
async function inTurn(items, fn) {
  const queue = [...items];
  const done = [];
  const failed = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let it = queue.shift(); it; it = queue.shift()) {
      try {
        const out = await fn(it);
        done.push({ type: it.type, tmdb_id: it.tmdb_id, out });
      } catch (e) {
        failed.push({ type: it.type, tmdb_id: it.tmdb_id, title: it.title || '', message: e.message });
      }
    }
  }));
  return { done: done.map(({ type, tmdb_id }) => ({ type, tmdb_id })), failed, results: done.map((d) => d.out) };
}

// Already in the library, or with Radarr or Sonarr.
const atHome = (s) => s.in_plex || s.in_jellyfin || s.in_kodi || s.in_files || !!s.arr;

// Discover. Titles this user is "not interested" in are filtered out. kind=dismissed shows exactly those titles.
const DISCOVER_MAX_PAGES = 200; // this many TMDB pages per list, at most
const DISCOVER_AT_ONCE = 20; // and this many for one answer: with a big library whole pages can be left out
const DISCOVER_SHOWN = 30; // this many titles at a time, at every service and in every list

// Handled: the user or the household has already done something with it, so it no longer needs to be discovered.
const isProcessed = (s) => s.status !== 'unseen' || s.wanted || s.watchlist || s.lists > 0
  || atHome(s);

// A title in a language this user does not want to see. TMDB has a code of its own for Cantonese (cn); whoever hides Chinese means that too.
const unwantedLang = (user, x) => users.pub(user).hide_langs[x.type].includes(x.lang === 'cn' ? 'zh' : x.lang);

route('GET', /^\/api\/discover\/services$/, async () => ({ services: await whatsNew.services(), region: REGIONS[0] }));
route('GET', /^\/api\/discover$/, async ({ query, user }) => {
  if (query.get('kind') === 'dismissed') {
    const only = ['movie', 'tv'].includes(query.get('type')) ? query.get('type') : '';
    const rows = queries.listDismissed(user.id, 60, intParam(query.get('offset'), 0, 1e6), only);
    // A title we do not know yet (for example because of a TMDB outage when hiding it) is fetched now.
    await Promise.allSettled(rows.filter((x) => x.title.startsWith(t('Title #{id}', { id: '' }))).map((x) => tmdb.ensureTitle(x.type, x.tmdb_id)));
    return { results: queries.decorate(user.id, queries.listDismissed(user.id, 60, intParam(query.get('offset'), 0, 1e6), only)), more: false };
  }
  const hidden = queries.dismissedKeys(user.id);
  const skip = (x) => hidden.has(`${x.type}:${x.tmdb_id}`) || unwantedLang(user, x);
  if (query.get('kind') === 'new') {
    // New at a streaming service. What you already watched, what is on your watchlist or in a list of your own and what you do not want to see
    // is left out; a new season of a series you follow (watched, on no list) is not.
    const service = String(query.get('service') || '');
    let exact = null;
    const r = await fullPage(query.get('page'), async (page) => {
      const got = await whatsNew.list(service, page);
      exact ??= got.exact;
      return got;
    }, (items) => queries.decorate(user.id, items.filter((x) => !skip(x))).filter((x) => !x.state.watchlist && !(x.state.lists > 0) && (x.type === 'tv' || x.state.status !== 'seen')));
    return { ...r, exact };
  }
  // The recommended lists only show what has not been "handled" yet: nothing that is already in your library (Plex, Jellyfin or Kodi), with
  // Radarr or Sonarr (requested or in), on your watchlist or in a list of your own, nothing you already watched or started, or are not
  // interested in. Searching still shows everything.
  const unhandled = (items) => queries.decorate(user.id, items.filter((x) => !skip(x))).filter((x) => !isProcessed(x.state));
  // A theme: documentaries, true crime, history, and so on (src/themes.js).
  if (query.get('kind') === 'theme') {
    const choice = cleanTheme({ theme: query.get('theme'), type: query.get('type'), doc: query.get('doc') });
    return fullPage(query.get('page'), (page) => themes.page(choice, page), unhandled);
  }
  const kind = ['movies', 'tv'].includes(query.get('kind')) ? query.get('kind') : 'trending';
  return fullPage(query.get('page'), async (page) => {
    const { results: items } = await tmdb.discover(kind, page);
    return { items, more: items.length > 0 };
  }, unhandled);
});

// "What shall I watch?": by genre, theme and language. Left out: what you watched or started, what is on your watchlist or in a list, and what you hid. What the house
// has and you did not watch stays in: that you can watch right away. A language you choose here goes before the ones you hide.
route('GET', /^\/api\/suggest\/genres$/, async () => ({ genres: genreList() }));
route('GET', /^\/api\/suggest$/, async ({ query, user }) => {
  const choice = { type: query.get('type') || '', genre: query.get('genre') ?? 'auto', lang: query.get('lang') || '', theme: query.get('theme') || '' };
  const from = await suggest.reader(user.id, choice, { wide: query.get('wide') === '1' });
  const hidden = queries.dismissedKeys(user.id);
  const r = await fullPage(query.get('page'), (page) => from.page(page), (items) => queries.decorate(user.id,
    items.filter((x) => !hidden.has(`${x.type}:${x.tmdb_id}`) && (choice.lang || !unwantedLang(user, x)))).filter(({ state: s }) => s.status === 'unseen' && !s.watchlist && !(s.lists > 0)));
  return { ...r, because: from.because };
});

// One answer for Discover: always the same number of titles, however many are left out. It reads on through the pages of the source until
// there are enough, and one more: only then is it certain that there is something behind "Load more". `from` = where to start: a page, and
// after a dot how many titles of that page were already looked at. The client passes `next` back.
async function fullPage(from, read, keep) {
  const [, a, b] = /^(\d{1,4})(?:\.(\d{1,4}))?$/.exec(String(from || '')) || [];
  let page = Math.min(Math.max(Number(a) || 1, 1), DISCOVER_MAX_PAGES + 1);
  let done = Number(b) || 0;
  const results = [];
  const have = new Set();
  for (let n = 0; n < DISCOVER_AT_ONCE; n++) {
    if (page > DISCOVER_MAX_PAGES) return { results, more: false, next: page };
    const r = await read(page);
    const byKey = new Map(keep(r.items.slice(done)).map((x) => [`${x.type}:${x.tmdb_id}`, x]));
    for (let i = done; i < r.items.length; i++) {
      const key = `${r.items[i].type}:${r.items[i].tmdb_id}`;
      if (!byKey.has(key) || have.has(key)) continue;
      if (results.length === DISCOVER_SHOWN) return { results, more: true, next: `${page}.${i}` };
      have.add(key);
      results.push(byKey.get(key));
    }
    page++;
    done = 0;
    if (!r.more) return { results, more: false, next: page };
  }
  return { results, more: page <= DISCOVER_MAX_PAGES, next: page };
}

async function setDismissed(userId, type, id, on) {
  if (!on) return void db.prepare('DELETE FROM dismissed WHERE user_id = ? AND type = ? AND tmdb_id = ?').run(userId, type, id);
  // Store the title, so you can see it again later with its poster in the "Not interested" list. If that fails, we hide it anyway.
  await tmdb.ensureTitle(type, id).catch(() => null);
  db.prepare('INSERT OR REPLACE INTO dismissed(user_id, type, tmdb_id, at) VALUES(?, ?, ?, ?)').run(userId, type, id, Date.now());
  // "Not interested" and "on your watchlist" at the same time do not go together.
  db.prepare('DELETE FROM watchlist WHERE user_id = ? AND type = ? AND tmdb_id = ?').run(userId, type, id);
}

route('POST', /^\/api\/dismiss$/, async ({ body, user }) => {
  const { type, id } = ref(body.type, body.tmdb_id);
  await setDismissed(user.id, type, id, body.on !== false);
  return { state: queries.getState(user.id, type, id) };
});

// The state of the titles that are on the screen, asked again when the page comes back to the front: what you watched meanwhile (in a player
// that passes the position on, in Kodi, in Plex or Jellyfin) then shows up in the lists you are looking at, without reloading.
const STATES_MAX = 100;
route('POST', /^\/api\/states$/, async ({ body, user }) => {
  const items = (Array.isArray(body?.items) ? body.items : []).slice(0, STATES_MAX).map((x) => ref(x?.type, x?.tmdb_id));
  return { states: items.map((x) => ({ type: x.type, tmdb_id: x.id, state: queries.getState(user.id, x.type, x.id) })) };
});

// Several titles at once (choosing in Discover): action = watched or dismiss, on = false undoes it.
const BULK_MAX = 100;
route('POST', /^\/api\/bulk$/, async ({ body, user }) => {
  if (!['watched', 'dismiss'].includes(body.action)) throw httpError(400, t('Unknown action'));
  const items = (Array.isArray(body.items) ? body.items : []).map((x) => ref(x?.type, x?.tmdb_id));
  if (!items.length) throw httpError(400, t('Choose one or more titles first.'));
  if (items.length > BULK_MAX) throw httpError(400, t('You can do {n} titles at a time at most.', { n: BULK_MAX }));
  const on = body.on !== false;
  const r = await inTurn(items.map((x) => ({ type: x.type, tmdb_id: x.id })), (x) => (body.action === 'dismiss'
    ? setDismissed(user.id, x.type, x.tmdb_id, on)
    : watch.set({ userId: user.id, type: x.type, id: x.tmdb_id, season: null, episode: null, watched: on })));
  // What could not be written back to Plex or Jellyfin right away, all together in one message.
  const failed = [...new Set(r.results.flatMap((x) => x?.writeback?.failed || []))];
  return { done: r.done, failed: r.failed, writeback: failed.length ? { failed } : null };
});

route('GET', /^\/api\/library$/, async ({ query, user }) =>
  queries.listLibrary({
    userId: user.id,
    type: query.get('type'),
    status: query.get('status'),
    q: (query.get('q') || '').trim(),
    sort: query.get('sort'),
    list: query.get('list'),
    source: query.get('source'),
    seen: query.get('seen'),
    group: query.get('list') === 'watchlist' && query.get('group') === '1',
    limit: intParam(query.get('limit'), 60, 200) || 60,
    offset: intParam(query.get('offset'), 0, 1e6),
  }),
);

// The number of titles in each standard list (Watchlist, In progress, Library, Requested, Watched, Not interested).
route('GET', /^\/api\/library\/counts$/, async ({ user }) => queries.counts(user.id));

route('GET', /^\/api\/history$/, async ({ query, user }) => ({
  items: queries.history(user.id, intParam(query.get('limit'), 40, 200) || 40, intParam(query.get('offset'), 0, 1e6)),
  stats: queries.stats(user.id),
}));

route('GET', /^\/api\/title\/(\w+)\/(\d+)$/, async ({ params, user }) => {
  const { type, id } = ref(params[0], params[1]);
  const d = await tmdb.details(type, id);
  const state = queries.getState(user.id, type, id, d.total_episodes);
  let seasons = null;
  if (type === 'tv') {
    const progress = queries.seasonProgress(user.id, id);
    seasons = d.seasons.filter((s) => s.number > 0).map((s) => ({ ...s, watched: progress.get(s.number) || 0 }));
  }
  // The IPTV provider is not a library, but we do show whether it has the title (the "In IPTV" label).
  return { ...d, seasons, state, in_iptv: iptv.find(iptv.sourcesFor(user), type, id, d).length > 0, own_links: titleLinks.forTitle(user, type, id), shared_lists: invites.togetherLists(user.id, type, id) };
});

// Additional sources for the detail page: ratings (OMDb), broadcast time (TVmaze) and streaming services that TMDB does not know
// (Streaming Availability, when there is a key). Never fails: what does not work is simply missing.
route('GET', /^\/api\/extras\/(\w+)\/(\d+)$/, async ({ params }) => {
  const { type, id } = ref(params[0], params[1]);
  const d = await tmdb.details(type, id);
  const [more, streaming] = await Promise.all([
    extras.forTitle(type, { ...d, tmdb_id: id }),
    sources.moreStreaming(type, id).catch(() => []),
  ]);
  return { ...more, streaming };
});

// Recap: the descriptions of the last episodes you watched, plus a search for a recap video.
route('GET', /^\/api\/recap\/(\d+)$/, async ({ params, user }) => recap.forShow(user.id, ref('tv', params[0]).id));

route('GET', /^\/api\/season\/(\d+)\/(\d+)$/, async ({ params, user }) => {
  const id = Number(params[0]);
  const n = Number(params[1]);
  const eps = await tmdb.seasonEpisodes(id, n);
  const seen = queries.watchedEpisodes(user.id, id, n);
  const partial = queries.progressEpisodes(user.id, id, n);
  const today = new Date().toISOString().slice(0, 10);
  return {
    episodes: eps.map((e) => ({
      ...e,
      watched: seen.has(e.episode_number),
      resume: partial.get(e.episode_number) || null,
      aired: !!e.air_date && e.air_date <= today,
    })),
  };
});

// Where can you watch this? Plex, Jellyfin and streaming services, for a movie or an episode. Without ?season and ?episode the app picks
// the next episode for this user. Starts a movie or episode on Kodi (without season and episode: the next episode).
// Which Kodi does the request mean? body.kodi is the id ('kodi', 'kodi2', ...); without it the first Kodi that is set up.
function kodiOf(body) {
  const id = body?.kodi ? String(body.kodi) : kodiIds()[0];
  if (!id) throw httpError(400, t('Kodi has not been set up. Enter the address under Settings, Kodi and TV.'));
  if (!isKodi(id) || !kodiOn(id)) throw httpError(400, t('This Kodi does not exist (any more).'));
  return id;
}

route('POST', /^\/api\/kodi\/play$/, async ({ body, user }) => {
  if (!users.pub(user).can_kodi) throw httpError(403, t('You may not watch via Kodi. Ask the admin.'));
  const { type, id } = ref(body.type, body.tmdb_id);
  const season = optInt(body.season);
  const episode = optInt(body.episode);
  if (!!season !== !!episode) throw httpError(400, t('Give season and episode together'));
  const out = await kodiPlay(t('Playing via Kodi on the TV'), body, () => sources.playOnKodi(user, type, id, season ? { season, episode } : null, kodiOf(body)));
  watchAfterStop(body);
  return out;
});

// Waits until Kodi answers (at most maxMs) and then until its screen is up and has been quiet for a few seconds, and says in the log how that
// went. A Kodi that has only just started answers before it is ready, and then playing can freeze it (see settle in src/kodi.js).
const KODI_START_WAIT_MS = Number(process.env.KODI_START_WAIT_MS) || 90000; // how long a start of Kodi on the TV may take; only for testing
const KODI_SETTLE_MS = process.env.KODI_SETTLE_MS === undefined ? 5000 : Number(process.env.KODI_SETTLE_MS) || 0; // only for testing
async function kodiWait(id, maxMs = 45000) {
  const t0 = Date.now();
  const seconds = () => fmtNum((Date.now() - t0) / 1000, 1);
  const ok = await kodis[id].ready(maxMs).catch(() => false);
  log.add(ok ? 'info' : 'warn', 'kodi', ok ? t('{name} responds after {seconds} s', { name: kodiName(id), seconds: seconds() }) : t('{name} did not respond within {seconds} seconds', { name: kodiName(id), seconds: Math.round(maxMs / 1000) }));
  if (!ok) return false;
  const screen = await kodis[id].settle({ maxMs: Math.max(15000, maxMs / 3), pauseMs: KODI_SETTLE_MS }).catch(() => false);
  log.add(screen ? 'info' : 'warn', 'kodi', screen ? t('{name} has its screen ready after {seconds} s', { name: kodiName(id), seconds: seconds() }) : t('{name} did not show its home screen in time: playing anyway', { name: kodiName(id) }));
  return true;
}
// The TV app starts Kodi itself before playing and then asks to wait until Kodi answers (wait). With back we watch for Stop, so that the
// IPTV stream is cut and Kodi closes (see src/kodiwatch.js).
async function kodiReady(body) {
  if (body?.wait === true && enabled.kodi) await kodiWait(kodiOf(body));
}
// The address of a Kodi, without the port: the TV that runs it has the same one.
const kodiHost = (id) => {
  try { return new URL(cfg[id].url).hostname; } catch { return ''; }
};
// A phone cannot start Kodi on the TV (the TV app can: that is body.wait). If a TV is paired for "Open on the TV" that is the TV of this Kodi and
// Kodi does not answer, Kodi is started there first and we wait until it answers. Without such a TV nothing changes.
async function kodiStart(body) {
  if (body?.wait === true || !enabled.kodi) return;
  const id = kodiOf(body);
  const only = kodiIds().length === 1;
  if (!await tvs.forKodi(kodiHost(id), only)) return;
  const up = await Promise.race([kodis[id].ready(0).catch(() => false), new Promise((r) => { setTimeout(r, 2500, false).unref(); })]);
  if (up) return;
  log.add('info', 'kodi', t('{name} does not answer: Kodi is started on the TV first', { name: kodiName(id) }));
  try {
    await tvs.startKodi(kodiHost(id), only);
  } catch (e) {
    throw httpError(e.status || 502, t('Kodi is not running, and starting it on the TV failed: {message}', { message: e.message }));
  }
  // A TV that was off first has to start up itself: that takes longer than Kodi alone. (The TV has said in the log whether Kodi is in front.
  // We do not ask for Kodi a second time: by the route of the Play Store that could put the store in front of Kodi.)
  if (!await kodiWait(id, KODI_START_WAIT_MS)) {
    throw httpError(504, t('Kodi did not start on the TV within {seconds} seconds. Open Kodi on the TV yourself and try again.', { seconds: Math.round(KODI_START_WAIT_MS / 1000) }));
  }
}
// What happens when playing through Kodi, without saying what or for whom.
async function kodiPlay(what, body, fn) {
  if (kodiIds().length > 1) what = `${what} (${kodiName(kodiOf(body))})`; // which Kodi, when there are several
  await kodiReady(body);
  await kodiStart(body);
  try {
    const out = await fn();
    log.add('info', 'kodi', body?.wait === true ? t('{what}: started (the TV app started Kodi first)', { what }) : t('{what}: started', { what }));
    return out;
  } catch (e) {
    log.add('warn', 'kodi', t('{what}: failed: {message}', { what, message: e.message }));
    // Kodi does not answer and there is no TV that could start it: say what would make that possible.
    if (e.unreachable && !await tvs.forKodi(kodiHost(kodiOf(body)), kodiIds().length === 1)) {
      e.message += ` ${tvs.count() ? t('None of the paired TVs has the address of this Kodi: pair the TV that runs it under Settings, Kodi and TV.') : t('To let {app} start Kodi for you, pair the TV under Settings, Kodi and TV.')}`;
    }
    throw e;
  }
}
function watchAfterStop(body) {
  if (body?.back === true && enabled.kodi) kodiWatch.start(kodiOf(body));
}

// Plays a movie or episode in the open Jellyfin app (phone or TV). The Jellyfin apps cannot open an item through a link, so the server tells
// the app what to play. body.device = 'tv' or 'phone' (which app we mean); with body.wait the server waits for the app to show up, because
// the TV app started Jellyfin just before. Nothing about the title or who watches goes into the log.
route('POST', /^\/api\/jellyfin\/play$/, async ({ body, user }) => {
  const server = body.server ? String(body.server) : 'jellyfin';
  if (!isJellyfin(server) || !jellyfinOn(server)) throw httpError(400, t('This Jellyfin server does not exist (any more).'));
  const { type, id } = ref(body.type, body.tmdb_id);
  const season = optInt(body.season);
  const episode = optInt(body.episode);
  if (!!season !== !!episode) throw httpError(400, t('Give season and episode together'));
  const device = body.device === 'tv' || body.device === 'phone' ? body.device : '';
  try {
    const out = await sources.playOnJellyfin(user, type, id, season ? { season, episode } : null, { device, waitMs: body.wait === true ? 45000 : 0, server });
    log.add('info', 'app', t('{name}: started playing in the Jellyfin app', { name: jellyfinName(server) }));
    return out;
  } catch (e) {
    log.add('warn', 'app', t('{name}: playing in the Jellyfin app failed: {message}', { name: jellyfinName(server), message: e.message }));
    throw e;
  }
});

// The TV app played something in a video player (Kodi itself, for example, chosen from the list): then we also watch for Stop.
route('POST', /^\/api\/kodi\/watch$/, async ({ body, user }) => {
  if (!enabled.kodi) throw httpError(400, t('Kodi has not been set up.'));
  if (!users.pub(user).can_kodi) throw httpError(403, t('You may not watch via Kodi. Ask the admin.'));
  kodiWatch.start(kodiOf(body));
  return { ok: true };
});

// Start a movie or episode from your IPTV provider on Kodi. ext_id and source_id are the numbers the app showed with the title.
route('POST', /^\/api\/iptv\/play$/, async ({ body, user, req }) => {
  const { type, id } = ref(body.type, body.tmdb_id);
  const extId = optInt(body.ext_id);
  if (!extId) throw httpError(400, t('Give the number at the provider (ext_id)'));
  const season = optInt(body.season);
  const episode = optInt(body.episode);
  if (!!season !== !!episode) throw httpError(400, t('Give season and episode together'));
  const out = await kodiPlay(t('IPTV playing via Kodi on the TV'), body, () => sources.playIptvOnKodi(user, type, id, extId, season ? { season, episode } : null, originOf(req), optInt(body.source_id) || 0, kodiOf(body), body.takeover === true));
  watchAfterStop(body);
  return out;
});

// IPTV is not tracked: WhatshIT only sees that a stream starts and stops. These routes let the website ask afterwards whether it was
// watched to the end. watch (POST): "I am about to play this myself in a player on this device"; (GET): what has stopped and what is
// still running; done: the question was answered or put aside. Nothing leaves the server but the title the user started themselves.
route('POST', /^\/api\/iptv\/watch$/, async ({ body, user }) => {
  const { type, id } = ref(body.type, body.tmdb_id);
  const extId = optInt(body.ext_id);
  if (!extId) throw httpError(400, t('Give the number at the provider (ext_id)'));
  const season = optInt(body.season);
  const episode = optInt(body.episode);
  if (!!season !== !!episode) throw httpError(400, t('Give season and episode together'));
  return sources.watchIptv(user, type, id, extId, season ? { season, episode } : null, optInt(body.source_id) || 0, body.takeover === true);
});
route('GET', /^\/api\/iptv\/watch$/, async ({ user, query }) => {
  // back: what was played on this device, now that somebody looks at the app on it again.
  const out = await iptvWatch.look(user.id, String(query.get('back') || '').split(',').slice(0, 10));
  const by = iptv.stoppedBy(Number(user.id));
  return by.length ? { ...out, stopped_by: by } : out;
});
// Who is watching through the IPTV that this user can use: names and sources, never titles. Stopping is for your own stream, or for who goes first.
route('GET', /^\/api\/iptv\/now$/, ({ user }) => ({ streams: iptv.now(user) }));
route('POST', /^\/api\/iptv\/stop$/, ({ body, user }) => {
  iptv.stop(user, String(body?.id || ''));
  return { streams: iptv.now(user) };
});
route('POST', /^\/api\/iptv\/watch\/done$/, ({ body, user }) => {
  iptvWatch[body?.later === true ? 'later' : 'done'](user.id, String(body?.id || ''));
  return { ok: true };
});

route('GET', /^\/api\/sources\/(\w+)\/(\d+)$/, async ({ params, query, user }) => {
  const { type, id } = ref(params[0], params[1]);
  const season = optInt(query.get('season'));
  const episode = optInt(query.get('episode'));
  if (!!season !== !!episode) throw httpError(400, t('Give season and episode together'));
  const part = query.get('part');
  const found = await sources.forTitle(user, type, id, season ? { season, episode } : null, part && part !== 'all' ? part : 'all');
  // The links that someone added themselves belong to the first answer (they are only data from the database).
  return !part || part === 'base' || part === 'all' ? { ...found, own_links: titleLinks.forTitle(user, type, id) } : found;
});

// Your own watch link for a title: for when no list knows where to watch it. For everybody who uses this installation; the one who added
// it and the administrator can remove it. The server never opens the address.
route('POST', /^\/api\/title-links$/, async ({ body, user }) => {
  const { type, id } = ref(body.type, body.tmdb_id);
  const links = titleLinks.add(user, type, id, body.url, body.label);
  log.add('info', 'app', t('Own watch link added to a title'));
  return { links };
});

route('DELETE', /^\/api\/title-links\/(\d+)$/, async ({ params, user }) => {
  const r = titleLinks.remove(user, Number(params[0]));
  log.add('info', 'app', t('Own watch link removed from a title'));
  return r;
});

/* ---- open on the TV (src/tvs.js) ---- */

// The paired TVs with what the administrator wants to see at a glance: which Kodi's run on it, and whether the app of this server was seen there.
route('GET', /^\/api\/tvs$/, async () => {
  const map = await kodiTvMap();
  return { tvs: tvs.listAdmin().map((x) => ({
    ...x,
    kodis: kodiList().filter((k) => map[k.id] != null && Number(map[k.id]) === x.id).map((k) => ({ id: k.id, name: k.name })),
    app: tvLogin.appOn(x.host),
  })) };
}, { access: 'admin' });
route('POST', /^\/api\/tvs\/pair$/, async ({ body }) => tvChanged(await tvs.pair(body)), { access: 'admin' });
route('POST', /^\/api\/tvs\/pair\/([0-9a-f]{24})$/, async ({ params, body }) => tvChanged(await tvs.finish(params[0], body.code)), { access: 'admin' });
route('PUT', /^\/api\/tvs\/(\d+)$/, async ({ params, body }) => tvChanged(await tvs.rename(params[0], body)), { access: 'admin' });
route('DELETE', /^\/api\/tvs\/(\d+)$/, async ({ params }) => tvChanged(await tvs.remove(params[0])), { access: 'admin' });
route('POST', /^\/api\/tvs\/(\d+)\/open$/, async ({ params, body, user }) => {
  if (!users.pub(user).can_tv) throw httpError(403, t('You may not open titles on the TV. Ask the admin.'));
  const { type, id } = ref(body.type, body.tmdb_id);
  const season = optInt(body.season);
  const episode = optInt(body.episode);
  return tvs.open(user, params[0], { what: body.what, name: String(body.name || ''), type, id, target: season && episode ? { season, episode } : null });
});

/* ---- the add-on for Kodi (src/kodiaddon.js) ---- */

// Linking: Kodi asks, whoever is logged in on their phone allows it and gets to see the code.
route('GET', /^\/api\/kodi-addon$/, async ({ user, req }) => ({ links: kodiAddon.links(user), requests: kodiAddon.pending(user), folder: `${originOf(req)}/kodi/`, file: kodiAddon.fileName }));
route('POST', /^\/api\/kodi-addon\/requests\/([0-9a-f]{32})$/, async ({ params, user }) => {
  const out = kodiAddon.approve(params[0], user);
  log.add('info', 'login', t('Kodi: a request to link an account was allowed'));
  return out;
});
route('DELETE', /^\/api\/kodi-addon\/requests\/([0-9a-f]{32})$/, async ({ params, user }) => {
  kodiAddon.deny(params[0], user);
  return { ok: true };
});
route('PUT', /^\/api\/kodi-addon\/links\/(\d+)$/, async ({ params, body, user }) => {
  kodiAddon.rename(user, Number(params[0]), body);
  return { links: kodiAddon.links(user) };
});
route('DELETE', /^\/api\/kodi-addon\/links\/(\d{1,9})$/, async ({ params, user }) => {
  kodiAddon.remove(user, Number(params[0]));
  return { links: kodiAddon.links(user) };
});
// What the add-on itself uses. These addresses do not need a login on the website; apart from the two for linking they do nothing without the
// key that Kodi got when it was linked.
route('POST', /^\/api\/kodi-addon\/link$/, async ({ body, req }) => kodiAddon.start(body, req), { access: 'public' });
route('POST', /^\/api\/kodi-addon\/link\/confirm$/, async ({ body, req }) => {
  const out = kodiAddon.confirm(body, req);
  log.add('info', 'login', t('Kodi: an account was linked'));
  return out;
}, { access: 'public' });
route('POST', /^\/api\/kodi-addon\/leave$/, async ({ req }) => kodiAddon.leave(req), { access: 'public' });
route('GET', /^\/api\/kodi-addon\/home$/, async ({ req }) => kodiAddon.home(req), { access: 'public' });
route('GET', /^\/api\/kodi-addon\/items$/, async ({ req, query }) => kodiAddon.items(req, query), { access: 'public' });
route('GET', /^\/api\/kodi-addon\/show\/(\d{1,9})$/, async ({ req, params }) => kodiAddon.show(req, params[0]), { access: 'public' });
route('GET', /^\/api\/kodi-addon\/show\/(\d{1,9})\/(\d{1,3})$/, async ({ req, params }) => kodiAddon.season(req, params[0], params[1]), { access: 'public' });
route('GET', /^\/api\/kodi-addon\/play$/, async ({ req, query }) => kodiAddon.play(req, query), { access: 'public' });
route('POST', /^\/api\/kodi-addon\/stream$/, async ({ req, body }) => kodiAddon.stream(req, body, originOf(req)), { access: 'public' });
route('POST', /^\/api\/kodi-addon\/report$/, async ({ req, body }) => kodiAddon.report(req, body), { access: 'public' });
route('POST', /^\/api\/kodi-addon\/mark$/, async ({ req, body }) => kodiAddon.mark(req, body), { access: 'public' });

/* ---- watch status ---- */

route('POST', /^\/api\/watched$/, async ({ body, user }) => {
  const { type, id } = ref(body.type, body.tmdb_id);
  return watch.set({
    userId: user.id,
    type,
    id,
    season: optInt(body.season),
    episode: optInt(body.episode),
    watched: body.watched !== false,
    at: body.watched_at,
  });
});

// Set or clear the resume point ("stopped at"). position_ms or position_seconds; empty or 0 clears it.
route('POST', /^\/api\/progress$/, async ({ body, user }) => {
  const { type, id } = ref(body.type, body.tmdb_id);
  const ms = body.position_ms ?? (body.position_seconds != null ? Number(body.position_seconds) * 1000 : 0);
  if (!Number.isFinite(Number(ms)) || Number(ms) < 0) throw httpError(400, t('Invalid position'));
  return watch.setProgress({
    userId: user.id,
    type,
    id,
    season: optInt(body.season),
    episode: optInt(body.episode),
    positionMs: Number(ms),
    durationMs: body.duration_ms,
  });
});

// Putting a title on your watchlist (again) counts from now on: even a title you already watched is on it again, until you watch it again.
// "Not interested" and "on your watchlist" do not go together.
const putOnWatchlist = (userId, type, id) => {
  db.prepare(
    'INSERT INTO watchlist(user_id, type, tmdb_id, added_at) VALUES(?, ?, ?, ?) ON CONFLICT(user_id, type, tmdb_id) DO UPDATE SET added_at = excluded.added_at',
  ).run(userId, type, id, Date.now());
  db.prepare('DELETE FROM dismissed WHERE user_id = ? AND type = ? AND tmdb_id = ?').run(userId, type, id);
};

async function addToWatchlist(userId, type, id) {
  await tmdb.ensureTitle(type, id);
  putOnWatchlist(userId, type, id);
}

route('POST', /^\/api\/watchlist$/, async ({ body, user }) => {
  const { type, id } = ref(body.type, body.tmdb_id);
  if (body.on === false) {
    db.prepare('DELETE FROM watchlist WHERE user_id = ? AND type = ? AND tmdb_id = ?').run(user.id, type, id);
  } else {
    await addToWatchlist(user.id, type, id);
  }
  return { state: queries.getState(user.id, type, id) };
});

/* ---- own lists (per user) ---- */

const listIdOf = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw httpError(404, t('This list does not exist (any more)'));
  return n;
};

// With ?type=movie&tmdb_id=603 each list says whether that title is in it (has).
route('GET', /^\/api\/lists$/, async ({ query, user }) => {
  const tt = query.get('tmdb_id') ? ref(query.get('type'), query.get('tmdb_id')) : null;
  return { lists: lists.all(user.id, tt?.type, tt?.id) };
});

route('POST', /^\/api\/lists$/, async ({ body, user }) => ({ list: lists.create(user.id, body) }));

route('GET', /^\/api\/lists\/(\d+)$/, async ({ params, query, user }) => {
  const id = listIdOf(params[0]);
  if (!intParam(query.get('offset'), 0, 1e6)) await invites.freshen(id); // the same list on another server: first see what changed there
  const list = lists.get(user.id, id);
  const r = queries.listLibrary({
    userId: user.id,
    listId: id,
    type: query.get('type'),
    status: query.get('status'),
    q: (query.get('q') || '').trim(),
    sort: query.get('sort'),
    limit: intParam(query.get('limit'), 60, 200) || 60,
    offset: intParam(query.get('offset'), 0, 1e6),
  });
  // With a shared list, each title says who added it.
  // and what the others watched of it.
  list.together = invites.others(id, `u${user.id}`);
  list.show_seen = invites.showSeen(id, user.id);
  list.names = list.together || lists.fromOutside(id); // what someone added stays theirs, also after their access has ended
  if (list.names) r.items = lists.annotate(id, r.items);
  if (list.together) r.items = invites.annotate(id, user.id, r.items);
  return { list, ...r };
});

route('PUT', /^\/api\/lists\/(\d+)$/, async ({ params, body, user }) => ({ list: lists.update(user.id, listIdOf(params[0]), body) }));

route('DELETE', /^\/api\/lists\/(\d+)$/, async ({ params, user }) => {
  lists.remove(user.id, listIdOf(params[0]));
  return { ok: true };
});

// Sharing: the whole list of people in one go, [{ user_id, can_edit }]. Owner only.
route('PUT', /^\/api\/lists\/(\d+)\/shares$/, async ({ params, body, user }) => ({ list: lists.setShares(user.id, listIdOf(params[0]), body.shares) }));

// Let go of a list that was shared with you.
route('POST', /^\/api\/lists\/(\d+)\/leave$/, async ({ params, user }) => {
  lists.leave(user.id, listIdOf(params[0]));
  return { ok: true };
});

// Inviting people by name, with a one-time code (src/invites.js). Owner only.
route('GET', /^\/api\/lists\/(\d+)\/invites$/, async ({ params, user }) => invites.status(user.id, listIdOf(params[0])));
route('POST', /^\/api\/lists\/(\d+)\/invites$/, async ({ params, body, user }) => {
  const out = invites.invite(user.id, listIdOf(params[0]), body);
  log.add('info', 'app', t('Someone was invited to a list'));
  return out;
});
route('POST', /^\/api\/lists\/(\d+)\/invites\/(\d+)\/code$/, async ({ params, user }) => invites.renewCode(user.id, listIdOf(params[0]), Number(params[1])));
route('PUT', /^\/api\/lists\/(\d+)\/invites\/(\d+)$/, async ({ params, body, user }) => invites.change(user.id, listIdOf(params[0]), Number(params[1]), body));
route('DELETE', /^\/api\/lists\/(\d+)\/invites\/(\d+)$/, async ({ params, user }) => {
  const out = invites.withdraw(user.id, listIdOf(params[0]), Number(params[1]));
  log.add('info', 'app', t('The access of someone to a list was withdrawn'));
  return out;
});
// Who opened the list since the owner last looked. Asking is looking: the notification is gone after it.
route('POST', /^\/api\/lists\/(\d+)\/opened$/, async ({ params, user }) => ({ names: invites.openedNews(user.id, listIdOf(params[0])) }));
// May the others in this list see what you watched?
route('PUT', /^\/api\/lists\/(\d+)\/prefs$/, async ({ params, body, user }) => invites.setPrefs(user.id, listIdOf(params[0]), body));

// Watched together: marks it for yourself and asks the others. GET = the questions that are open for you.
route('GET', /^\/api\/lists\/(\d+)\/together$/, async ({ params, user }) => {
  lists.get(user.id, listIdOf(params[0]));
  return { questions: invites.questions(user.id, listIdOf(params[0])) };
});
route('POST', /^\/api\/lists\/(\d+)\/together$/, async ({ params, body, user }) => invites.together(user.id, listIdOf(params[0]), body));
route('POST', /^\/api\/lists\/(\d+)\/together\/(\d+)$/, async ({ params, body, user }) => invites.answerLocal(user.id, listIdOf(params[0]), Number(params[1]), body?.yes === true));

// The port for the internet, on which only invitations exist (src/publicshare.js).
route('GET', /^\/api\/public-share$/, async () => publicShare.view(), { access: 'admin' });
route('PUT', /^\/api\/public-share$/, async ({ body }) => publicShare.save(body), { access: 'admin' });
route('POST', /^\/api\/public-share\/check$/, async () => publicShare.check(), { access: 'admin' });

// Sharing a list beyond this installation (src/sharelinks.js). The owner's side: the secret link, and what visitors suggested.
route('GET', /^\/api\/lists\/(\d+)\/link$/, async ({ params, user }) => shareLinks.status(user.id, listIdOf(params[0])));
route('POST', /^\/api\/lists\/(\d+)\/link$/, async ({ params, body, user }) => {
  const out = shareLinks.make(user.id, listIdOf(params[0]), body?.renew === true);
  log.add('info', 'app', t('A list now has a link to share'));
  return out;
});
route('DELETE', /^\/api\/lists\/(\d+)\/link$/, async ({ params, user }) => {
  const out = shareLinks.revoke(user.id, listIdOf(params[0]));
  log.add('info', 'app', t('The link of a list has been switched off'));
  return out;
});
route('POST', /^\/api\/lists\/(\d+)\/suggestions\/(\d+)$/, async ({ params, body, user }) => shareLinks.decide(user.id, listIdOf(params[0]), Number(params[1]), body?.accept === true));

// The recipient's side: a list from a link of someone else, and the updates that wait for approval.
route('POST', /^\/api\/lists\/subscribe$/, async ({ body, user }) => {
  const list = await shareLinks.subscribe(user.id, body?.url, body?.code);
  log.add('info', 'app', t('A list from a link has been added'));
  return { list };
});
route('GET', /^\/api\/lists\/(\d+)\/updates$/, async ({ params, user }) => ({ updates: shareLinks.updates(user.id, listIdOf(params[0])) }));
route('POST', /^\/api\/lists\/(\d+)\/updates$/, async ({ params, body, user }) => shareLinks.resolve(user.id, listIdOf(params[0]), body?.action, body?.ids));
route('POST', /^\/api\/lists\/(\d+)\/refresh$/, async ({ params, user }) => {
  const id = listIdOf(params[0]);
  lists.requireOwner(user.id, id);
  const r = await shareLinks.refresh(id);
  return { list: lists.get(user.id, id), updates: shareLinks.updates(user.id, id), checked: r };
});

// What this user still has to approve, for the number on the Lists tab and the notification of the Android app.
route('GET', /^\/api\/inbox$/, async ({ user }) => shareLinks.inbox(user.id));

// An invitation, also through the address of the app itself (at home, or with the whole app behind a reverse proxy). Whoever has no invitation
// goes on to the link without a code.
const viaInvite = (path) => async (c) => {
  const out = await invites.handle(shareToken(c.params[0]), c.req.method === 'HEAD' ? 'GET' : c.req.method, path ?? c.params[1], {
    req: c.req, query: c.query, read: async () => c.body, ip: auth.clientIp(c.req), secure: auth.isHttps(c.req),
  });
  if (!out) return null;
  c.res.setHeader('Cache-Control', 'no-store');
  if (out.cookie) c.setCookie(out.cookie);
  return out.data;
};
route('POST', /^\/api\/share\/([\w-]{1,100})\/(code|items|seen|answer|sync)$/, async (c) => {
  const out = await viaInvite()(c);
  if (!out) throw httpError(404, t('This link no longer works. Ask the person who sent it for a new one.'));
  return out;
}, { access: 'public' });

// What anyone with a link without a code can do, without an account: look, search and suggest (only the one list of that link, with limits).
const shareToken = (v) => String(v || '');
route('GET', /^\/api\/share\/([\w-]{1,100})$/, async (c) => {
  const { params, req, res } = c;
  const invited = await viaInvite('')(c);
  if (invited) return invited;
  res.setHeader('Cache-Control', 'no-store');
  return shareLinks.view(shareToken(params[0]), auth.clientIp(req));
}, { access: 'public' });
route('GET', /^\/api\/share\/([\w-]{1,100})\/info$/, async (c) => {
  const invited = await viaInvite('info')(c);
  if (invited) return invited;
  c.res.setHeader('Cache-Control', 'no-store');
  return shareLinks.titleInfo(shareToken(c.params[0]), c.query, auth.clientIp(c.req));
}, { access: 'public' });
route('GET', /^\/api\/share\/([\w-]{1,100})\/search$/, async (c) => {
  const { params, query, req, res } = c;
  const invited = await viaInvite('search')(c);
  if (invited) return invited;
  res.setHeader('Cache-Control', 'no-store');
  return shareLinks.search(shareToken(params[0]), query.get('q'), auth.clientIp(req));
}, { access: 'public' });
route('POST', /^\/api\/share\/([\w-]{1,100})\/suggest$/, async ({ params, body, req, res }) => {
  res.setHeader('Cache-Control', 'no-store');
  return shareLinks.suggest(shareToken(params[0]), body, auth.clientIp(req), body?.via === 'app' ? 'app' : 'web');
}, { access: 'public' });

// Put a title in or out of a list: { type, tmdb_id, on }. on:false takes it out. Owner or collaborative.
route('POST', /^\/api\/lists\/(\d+)\/items$/, async ({ params, body, user }) => {
  const { type, id } = ref(body.type, body.tmdb_id);
  const list = await lists.setItem(user.id, listIdOf(params[0]), type, id, body.on);
  shareLinks.afterChange(listIdOf(params[0]), type, id, body.on); // a list that follows a link: what you add goes to the owner as a suggestion
  return { list: lists.get(user.id, listIdOf(params[0])), state: queries.getState(user.id, type, id) };
});

/* ---- requesting: Radarr and Sonarr belong to everyone, not to one user ---- */

// May this user request something, and is Radarr (films) or Sonarr (series) there? Returns its name.
function mayRequest(user, type) {
  if (!users.pub(user).can_request) throw httpError(403, t('You may not request anything from Radarr or Sonarr. Ask the admin.'));
  const name = type === 'movie' ? 'Radarr' : 'Sonarr';
  if (!enabled[name.toLowerCase()]) throw httpError(400, t('{name} has not been set up. Enter the details under Settings, Connections.', { name }));
  return name;
}

async function requestTitle(user, type, id) {
  const name = mayRequest(user, type);
  if (queries.getState(user.id, type, id).arr) throw httpError(409, t('Already in {name}', { name }));
  const d = await tmdb.ensureTitle(type, id);
  let created;
  if (type === 'movie') {
    created = await arr.addMovie({ tmdbId: id, title: d.title, year: d.year });
  } else {
    if (!d.tvdb_id) throw httpError(422, t('This series has no TVDB id at TMDB, so Sonarr cannot find it.'));
    created = await arr.addSeries({ tvdbId: d.tvdb_id, tmdbId: id, title: d.title });
  }
  db.prepare('INSERT OR REPLACE INTO arr(type, tmdb_id, arr_id, monitored, has_file, file_count, episode_count) VALUES(?, ?, ?, 1, 0, 0, 0)')
    .run(type, id, created.id);
  // Whoever requests something wants to watch it: it is on their own watchlist straight away. Requested stays the list for everyone.
  putOnWatchlist(user.id, type, id);
  return name;
}

route('POST', /^\/api\/add$/, async ({ body, user }) => {
  const { type, id } = ref(body.type, body.tmdb_id);
  const name = await requestTitle(user, type, id);
  return { state: queries.getState(user.id, type, id), message: t('Added to {name} and to your watchlist', { name }) };
});

/* ---- calendar ---- */

route('GET', /^\/api\/calendar$/, async ({ query, user }) => {
  const now = Date.now();
  const from = dateParam(query.get('from'), iso(now - 7 * 86400e3));
  const to = dateParam(query.get('to'), iso(now + 180 * 86400e3));
  // The calendar of the house (library, Sonarr, Radarr) is for who may see it; everybody else gets the one of their own lists.
  const house = users.pub(user).house_calendar;
  const asked = query.get('scope');
  const scope = !house || asked === 'lists' ? 'lists' : asked === 'all' ? 'all' : 'mine';
  const type = query.get('type');
  return { today: iso(now), from, to, scope, items: calendar.list({ userId: user.id, scope, from, to, type }) };
});

/* ---- synchronisation and export ---- */

// The details of the synchronisation (addresses, numbers, error messages from the servers) are for the administrator.
const syncView = (user) => {
  const st = sync.status();
  if (user.role === 'admin') return st;
  return { running: st.running, progress: st.progress, step: st.step, steps: st.steps, started_at: st.started_at, finished_at: st.finished_at, restricted: true };
};
route('GET', /^\/api\/sync$/, async ({ user }) => syncView(user));

// Everyone may start a sync, but an ordinary user at most once every two minutes.
let lastUserSync = 0;
route('POST', /^\/api\/sync$/, async ({ body, user }) => {
  const admin = user.role === 'admin';
  if (!admin && Date.now() - lastUserSync < 120e3) return { started: false, status: syncView(user) };
  const only = admin && Array.isArray(body.sources) ? body.sources.map(String) : null;
  const r = sync.run(only);
  if (r.started && !admin) lastUserSync = Date.now();
  return { ...r, status: syncView(user) };
});

/* ---- log (administrator only, see src/applog.js) ---- */

const logFilter = (q) => ({ area: q.get('area') || undefined, level: q.get('level') || 'info', q: q.get('q') || undefined });

route('GET', /^\/api\/log$/, async ({ query }) => log.list({ ...logFilter(query), before: query.get('before'), limit: query.get('limit') }), { access: 'admin' });

// Everything as plain text, to keep or to show someone. The same filters as the screen.
route('GET', /^\/api\/log\/export$/, async ({ query, res }) => {
  const text = log.text(logFilter(query));
  const head = t('{app} log, created on {v1}. Passwords, keys and login names are not in it.\n\n', { v1: new Date().toLocaleString(locale()) });
  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Disposition': `attachment; filename="${t('{slug}-log.txt', { slug: brand.slug })}"`,
    'Cache-Control': 'no-store',
  });
  res.end(head + (text || t('(empty)')) + '\n');
  return RAW;
}, { access: 'admin' });

route('DELETE', /^\/api\/log$/, async () => {
  const n = log.clear();
  log.add('info', 'app', t('Log cleared ({n} lines)', { n }));
  return { ok: true, removed: n };
}, { access: 'admin' });

// Verbose: also every individual request to a provider and every request to the app itself.
route('PUT', /^\/api\/log\/settings$/, async ({ body }) => {
  log.setVerbose(body.verbose === true);
  log.add('info', 'app', log.verbose ? t('Verbose logging on') : t('Verbose logging off'));
  return { verbose: log.verbose };
}, { access: 'admin' });

route('GET', /^\/api\/export$/, async ({ user }) => ({
  exported_at: new Date().toISOString(),
  user: user.name,
  watched: db
    .prepare(
      `SELECT w.type, w.tmdb_id, t.title, t.year, w.season, w.episode,
              strftime('%Y-%m-%dT%H:%M:%SZ', w.watched_at / 1000, 'unixepoch') AS watched_at, w.source
       FROM watched w LEFT JOIN titles t ON t.type = w.type AND t.tmdb_id = w.tmdb_id
       WHERE w.user_id = ? ORDER BY w.watched_at DESC`,
    )
    .all(user.id),
  watchlist: db
    .prepare(
      `SELECT l.type, l.tmdb_id, t.title, t.year FROM watchlist l
       LEFT JOIN titles t ON t.type = l.type AND t.tmdb_id = l.tmdb_id WHERE l.user_id = ? ORDER BY l.added_at DESC`,
    )
    .all(user.id),
  lists: lists.exportAll(user.id),
  progress: db
    .prepare(
      `SELECT p.type, p.tmdb_id, t.title, p.season, p.episode, p.position_ms, p.duration_ms
       FROM progress p LEFT JOIN titles t ON t.type = p.type AND t.tmdb_id = p.tmdb_id
       WHERE p.user_id = ? AND p.position_ms > 0 ORDER BY p.updated_at DESC`,
    )
    .all(user.id),
}));

/*
 * ---------------------------------- logos ---------------------------------- Logos of services (IMDb, Rotten Tomatoes, Metacritic, Kodi)
 * are not part of the app itself: you choose them under Settings, Logos. They are in the data folder (so also in your backup) and do not go
 * into the repository. Without a file the site shows a neutral box with the name of the service.
 */

const LOGO_NAMES = ['imdb', 'rottentomatoes', 'metacritic', 'kodi'];
const LOGO_TYPES = { svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp' };
const LOGO_MAX = 300 * 1024;
const LOGO_DIR = path.join(path.resolve(cfg.dataDir), 'logos');

function logoFile(name) {
  for (const ext of Object.keys(LOGO_TYPES)) {
    const file = path.join(LOGO_DIR, `${name}.${ext}`);
    try {
      const st = fs.statSync(file);
      if (st.isFile()) return { ext, file, mtime: Math.floor(st.mtimeMs) };
    } catch { /* no file with this extension */ }
  }
  return null;
}

const logoList = () => Object.fromEntries(LOGO_NAMES.map((n) => {
  const f = logoFile(n);
  return [n, f ? `/logos/${n}.${f.ext}?v=${f.mtime.toString(36)}` : null];
}));

// Checks that the content really matches the chosen type, so that no arbitrary file ends up in the folder.
function logoLooksValid(ext, buf) {
  return ext === 'svg' ? /<svg[\s>]/i.test(buf.subarray(0, 4096).toString('utf8')) : imageType(buf) === ext;
}

const logoName = (raw) => {
  if (!LOGO_NAMES.includes(raw)) throw httpError(404, t('Unknown logo'));
  return raw;
};

route('GET', /^\/api\/logos$/, async () => ({ names: LOGO_NAMES, logos: logoList() }));

route('PUT', /^\/api\/logos\/(\w+)$/, async ({ params, body }) => {
  const name = logoName(params[0]);
  const ext = String(body.ext || '').toLowerCase();
  if (!LOGO_TYPES[ext]) throw httpError(400, t('Choose an svg, png or webp file'));
  if (typeof body.data !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(body.data)) throw httpError(400, t('The file could not be read'));
  const buf = Buffer.from(body.data, 'base64');
  if (!buf.length) throw httpError(400, t('The file is empty'));
  if (buf.length > LOGO_MAX) throw httpError(413, t('The logo is too large (at most {v1} kB)', { v1: LOGO_MAX / 1024 }));
  if (!logoLooksValid(ext, buf)) throw httpError(400, t('This does not look like a valid {ext} file', { ext }));
  fs.mkdirSync(LOGO_DIR, { recursive: true });
  for (const other of Object.keys(LOGO_TYPES)) fs.rmSync(path.join(LOGO_DIR, `${name}.${other}`), { force: true });
  fs.writeFileSync(path.join(LOGO_DIR, `${name}.${ext}`), buf);
  return { ok: true, logos: logoList() };
}, { access: 'admin' });

route('DELETE', /^\/api\/logos\/(\w+)$/, async ({ params }) => {
  const name = logoName(params[0]);
  for (const ext of Object.keys(LOGO_TYPES)) fs.rmSync(path.join(LOGO_DIR, `${name}.${ext}`), { force: true });
  return { ok: true, logos: logoList() };
}, { access: 'admin' });

// Passes a file on. Whoever breaks off a download also closes the file: otherwise it stays open, and after enough of those the server can no
// longer open anything. A file that has just disappeared ends this one answer, not the server.
function sendFile(res, input) {
  const stream = typeof input === 'string' ? fs.createReadStream(input) : input;
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

function serveLogo(req, res, pathname) {
  if (pathname.startsWith('/logos/service/')) {
    const icon = serviceLogos.file(pathname.slice('/logos/service/'.length));
    if (!icon) return void res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(t('Not found'));
    const buf = fs.readFileSync(icon.file);
    res.writeHead(200, { 'Content-Type': icon.type, 'Content-Length': buf.length, 'Cache-Control': 'max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
    return void res.end(req.method === 'HEAD' ? undefined : buf);
  }
  const m = /^\/logos\/(imdb|rottentomatoes|metacritic|kodi)\.(svg|png|webp)$/.exec(pathname);
  const f = m && logoFile(m[1]);
  if (!f || f.ext !== m[2]) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(t('Not found'));
    return;
  }
  const size = fs.statSync(f.file).size;
  res.writeHead(200, {
    'Content-Type': LOGO_TYPES[f.ext],
    'Content-Length': size,
    'Cache-Control': 'no-cache',
    // An svg may only serve as an image: no scripts if someone opens the address themselves.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  if (req.method === 'HEAD') res.end();
  else sendFile(res, f.file);
}

/* ------------------------------ video from the IPTV provider ------------------------------ */

// /iptv/<source>/<movie|series>/<number>.<type>?e=<expires>&t=<signature>: the video, fetched by the app from the provider. This way a
// player (Kodi, VLC) never gets to see the provider's login. Only addresses the app issued itself (signature) work.
function serveIptv(req, res, url) {
  const m = /^\/iptv\/(\d{1,9})\/(movie|series)\/(\d{1,15})\.([a-z0-9]{2,5})$/.exec(url.pathname);
  const q = url.searchParams;
  const ok = m && iptv.verify(m[1], m[2], m[3], m[4], { e: q.get('e'), t: q.get('t'), u: q.get('u'), w: q.get('w') });
  if (!ok) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(t('Not found'));
    return;
  }
  const { src, user } = ok;
  iptv.stream({
    src, user, kind: m[2], id: m[3], ext: m[4], method: req.method, range: req.headers.range, res, ip: auth.clientIp(req),
    elsewhere: () => sources.iptvElsewhere(user, q.get('w'), { src, kind: m[2], id: m[3] }), // the same title at another source
  }).catch(() => {
    if (!res.writableEnded) res.destroy();
  });
}

/* ------------------------------ static files ------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

// index.html, i18n.js and manifest.webmanifest are filled in once at startup with the name and language of this edition.
const rendered = new Map();
function renderedFile(file, rel) {
  const hit = rendered.get(rel);
  if (hit) return hit;
  let body;
  if (rel === '/index.html' || rel === '/share.html') body = renderPage(fs.readFileSync(file, 'utf8'));
  else if (rel === '/manifest.webmanifest') {
    // The web app manifest (the home-screen icon of an iPhone, iPad or Android phone): the file holds the fixed part, the name comes from brand.json.
    body = JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), name: brand.name, short_name: brand.name, lang: language() }, null, 2);
  } else {
    const boot = `window.__I18N=${JSON.stringify({ lang: language(), app: brand.name, slug: brand.slug, wordmark: brand.wordmark, dict: dictionary() }).replace(/</g, '\\u003c')};\n`;
    body = boot + fs.readFileSync(file, 'utf8');
  }
  const buf = Buffer.from(body, 'utf8');
  const out = { buf, etag: `"${buf.length.toString(16)}-${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12)}"` };
  rendered.set(rel, out);
  return out;
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (rel.includes('\0')) {
    res.writeHead(400).end();
    return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) {
    res.writeHead(404).end(t('Not found'));
    return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(t('Not found'));
      return;
    }
    if (rel === '/index.html' || rel === '/share.html' || rel === '/i18n.js' || rel === '/manifest.webmanifest') {
      const { buf, etag } = renderedFile(file, rel);
      const headers = { 'Content-Type': MIME[path.extname(file)], 'Content-Length': buf.length, ETag: etag, 'Cache-Control': 'no-cache' };
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers).end();
        return;
      }
      res.writeHead(200, headers);
      if (req.method === 'HEAD') res.end();
      else res.end(buf);
      return;
    }
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Content-Length': st.size,
      ETag: etag,
      'Cache-Control': rel.startsWith('/fonts/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers).end();
      return;
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else sendFile(res, file);
  });
}

/* ---------------------------------- server ---------------------------------- */

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1e6) throw httpError(413, t('Request too large'));
    chunks.push(c);
  }
  if (!size) return {};
  if (!String(req.headers['content-type'] || '').includes('application/json')) {
    throw httpError(415, t('Use Content-Type: application/json'));
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return body && typeof body === 'object' ? body : {};
  } catch {
    throw httpError(400, t('Invalid JSON'));
  }
}

function send(res, status, data, extra = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(body);
}

// A request that changes something has to come from the site itself. Another site can have a form or request sent to the app, but the
// browser then always adds the origin (Origin), and that has to match the address of the app.
function sameOrigin(req) {
  if (String(req.headers['sec-fetch-site'] || '') === 'cross-site') return false;
  const origin = req.headers.origin;
  if (!origin) return true; // no browser on another site: scripts and apps send no Origin
  let host;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    return false; // also "null"
  }
  if ([first(req.headers.host), first(req.headers['x-forwarded-host'])].some((h) => h.toLowerCase() === host)) return true;
  return cfg.allowedOrigins.includes(origin.toLowerCase()) || cfg.allowedOrigins.includes(host);
}

// What the browser may load. The website only uses its own scripts and fonts, and pictures from TMDB.
const TMDB_IMG_ORIGIN = (() => {
  try {
    return new URL(cfg.tmdb.images).origin;
  } catch {
    return 'https://image.tmdb.org';
  }
})();
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", `img-src 'self' data: ${TMDB_IMG_ORIGIN}`,
  "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

// Administration from the command line: `node server.js --code [name]` creates a one-time code, for example when the administrator has lost
// their password. After that you choose a new password on the login page under "I have a code".
if (process.argv[2] === '--code') {
  const want = String(process.argv[3] || '').trim().toLowerCase();
  const target = want ? users.all().find((u) => u.name.toLowerCase() === want) : users.all().find((u) => u.role === 'admin');
  if (!target) {
    console.error(t('No user{v1}. Known names: {v2}', { v1: want ? t(' named "{v1}"', { v1: process.argv[3] }) : '', v2: users.all().map((u) => u.name).join(', ') }));
    db.close();
    process.exit(1);
  }
  const c = auth.issueCode(target.id, target.password_hash ? 'reset' : 'invite');
  console.log(t('Code for {name}: {code}', { name: target.name, code: c.code }));
  console.log(t('Valid until {v1}. Open {app}, choose "I have a code" and enter the name, this code and a new password.', { v1: new Date(c.expires_at).toLocaleString(locale()) }));
  db.close();
  process.exit(0);
}

// The headers that every answer gets, on both ports.
function safeHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (auth.isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=15552000'); // only if you already open the app over https
}

async function handle(req, res) {
  safeHeaders(req, res);
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return void res.writeHead(400).end(); // not an address, such as "//"
  }
  const isApi = url.pathname.startsWith('/api/') || url.pathname === '/health';

  if (!isApi) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();
    if (url.pathname.startsWith('/logos/')) return serveLogo(req, res, url.pathname);
    if (url.pathname.startsWith('/iptv/')) return serveIptv(req, res, url);
    if (url.pathname === '/kodi' || url.pathname.startsWith('/kodi/')) {
      try {
        return kodiAddon.serve(req, res, url.pathname, originOf(req));
      } catch {
        return void res.writeHead(400).end(); // an invalid Host header
      }
    }
    if (url.pathname.startsWith('/files/')) return void files.stream(req, res, url).catch(() => res.destroy());
    // The page of a list that someone shared with a link: the same page for every link, it fetches the list itself (public/share.js).
    if (/^\/s\/[\w-]{1,100}\/?$/.test(url.pathname)) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      return serveStatic(req, res, '/share.html');
    }
    return serveStatic(req, res, url.pathname);
  }

  const match = routes
    .map((r) => ({ r, m: r.re.exec(url.pathname) }))
    .find((x) => x.m && x.r.method === req.method);
  if (!match) {
    const pathKnown = routes.some((r) => r.re.test(url.pathname));
    return send(res, pathKnown ? 405 : 404, { error: pathKnown ? t('Method not allowed') : t('Unknown address') });
  }
  const extra = {};
  if (log.verbose && !/^\/api\/(?:log|sync|health)\b/.test(url.pathname) && url.pathname !== '/health') {
    const t0 = Date.now(); // only in Verbose: without a search query and without a user
    res.on('finish', () => log.add('debug', 'server', `${req.method} ${url.pathname.split('/').slice(0, 3).join('/')} → ${res.statusCode} in ${Date.now() - t0} ms`));
  }
  let user = null;
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) throw httpError(403, t('This request does not come from {app} itself and was refused.'));
    const access = match.r.access;
    user = identify(req, access === 'public');
    if (access === 'admin' && user.role !== 'admin') throw httpError(403, t('Only the admin may do this.'));
    const body = req.method === 'POST' || req.method === 'PUT' ? await readJson(req) : {};
    const out = await match.r.fn({
      query: url.searchParams, params: match.m.slice(1), body, user, req, res,
      setCookie: (c) => { extra['Set-Cookie'] = c; },
    });
    if (out === RAW) return;
    send(res, 200, out, extra);
  } catch (e) {
    const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
    if (status >= 500) log.add('error', 'server', `${req.method} ${url.pathname.split('/').slice(0, 3).join('/')}: ${e.message}`, e.stack ? String(e.stack).split('\n').slice(0, 6).join('\n') : undefined);
    // An error that we did not foresee can hold details of the server (a path, a query): those are for the administrator and the log.
    const text = e.status || user?.role === 'admin' ? e.message : t('Something went wrong on the server. The admin can find it in the log.');
    send(res, status, { error: text || t('Unknown error'), ...(e.busy ? { busy: true } : {}), ...(e.needCode ? { needCode: true } : {}) }, e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {});
  }
}

// Whatever goes wrong in one request may never stop the server for everybody (an error nobody catches does, see below).
const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    log.add('error', 'server', t('A request failed: {message}', { message: e.message }), e.stack ? String(e.stack).split('\n').slice(0, 6).join('\n') : undefined);
    if (res.headersSent) res.destroy();
    else res.writeHead(500).end();
  });
});

// The page of an invitation on the port for the internet: everything it needs comes from under its own secret address, and a messenger that
// makes a preview of the link sees a general picture, never the name of the list.
function invitePage(req, res, token, base) {
  const { buf } = renderedFile(path.join(PUBLIC, 'share.html'), '/share.html');
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const meta = {
    'og:type': 'website', 'og:site_name': brand.name, 'og:title': t('You are invited to a list'), 'og:description': t('See what is on it and add movies and series yourself.'),
    'og:image': `${base}/s/${token}/a/share-preview.png`, 'og:image:width': '1200', 'og:image:height': '630',
  };
  const html = buf.toString('utf8')
    .replace(/(href|src)="\/(?!\/)/g, `$1="/s/${token}/a/`)
    .replace('<!--preview-->', Object.entries(meta).map(([k, v]) => `<meta property="${k}" content="${esc(v)}">`).join('\n  ') + '\n  <meta name="twitter:card" content="summary_large_image">');
  res.writeHead(200, { 'Content-Type': MIME['.html'], 'Content-Length': Buffer.byteLength(html), 'Cache-Control': 'no-store' });
  res.end(req.method === 'HEAD' ? '' : html);
}
publicShare = createPublicShare({
  db, invites, log, brand, page: invitePage, asset: serveStatic, headers: safeHeaders, readJson, sameOrigin, isHttps: auth.isHttps, mainPort: cfg.port, defaultPort: Number(process.env.SHARE_PORT) || cfg.port + 1,
});

server.listen(cfg.port, () => {
  publicShare.apply().catch((e) => log.add('error', 'app', e.message));
  const on = Object.entries(enabled).filter(([, v]) => v).map(([k]) => k);
  console.log(t('{app} is running on port {port} (connected: {v2}, users: {length})', { port: cfg.port, v2: on.join(', ') || t('nothing'), length: users.all().length }));
  log.add('info', 'app', t('{app} started{version}: port {port}, connected: {linked}, {users} users', { version: VERSION ? t(' (version {version})', { version: VERSION }) : '', port: cfg.port, linked: on.join(', ') || t('nothing'), users: users.all().length }));
  if (!enabled.tmdb) console.warn(t('Note: TMDB_API_KEY is missing. Searching and syncing only work with a key.'));
  if (cfg.trustedUserHeader) console.log(t('The user is determined by the header {trustedUserHeader}. Make sure {app} can only be reached through your reverse proxy.', { trustedUserHeader: cfg.trustedUserHeader }));
  else if (auth.setupRequired()) announceSetup();
  // Changes that did not reach Plex or Jellyfin last time, try again now.
  writeback.flush().catch(() => {});
  sync.start();
  serviceLogos.warm();
  // A stream that was played to the end is marked as Watched also when nobody has the website open.
  setInterval(() => { try { iptvWatch.sweep(); } catch { /* the next round tries again */ } }, WATCH_TEST_MS ? 200 : 20e3).unref();
  // Lists that follow a link of someone else: look now and then whether something changed (not when automatic syncing is switched off).
  if (cfg.syncMinutes > 0) {
    setTimeout(() => shareLinks.refreshAll().catch(() => {}), 90e3).unref();
    setInterval(() => shareLinks.refreshAll().catch(() => {}), 30 * 60e3).unref();
    setTimeout(() => invites.syncAll().catch(() => {}), 30e3).unref();
    setInterval(() => invites.syncAll().catch(() => {}), 5 * 60e3).unref(); // lists that are the same on two servers
  }
});

// An unexpected error: first into the log (which is synchronous), then stop as always; the service restarts itself.
for (const ev of ['uncaughtException', 'unhandledRejection']) {
  process.on(ev, (err) => {
    log.add('error', 'app', t('Unexpected error ({event}): {message}', { event: ev, message: err?.message || err }), err?.stack ? String(err.stack).split('\n').slice(0, 8).join('\n') : undefined);
    console.error(err);
    process.exit(1);
  });
}

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    log.add('info', 'app', t('{app} is stopping ({signal})', { signal: sig }));
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
