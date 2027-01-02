import { t } from './i18n.js';
import brand from './brand.js';
import { KODI_IDS, kodiEnvPrefix } from './kodi-ids.js';
import { JELLYFIN_IDS, jellyfinEnvPrefix } from './jellyfin-ids.js';
import { DEFAULT, normalizeSchedule } from './schedule.js';
export { KODI_IDS, isKodi } from './kodi-ids.js';
export { JELLYFIN_IDS, isJellyfin } from './jellyfin-ids.js';
// Settings come from environment variables (see .env.example). What someone fills in in the app, under Settings, Connections, is stored in
// the database and takes precedence over the environment variable. Leaving it empty means: use .env.
const env = process.env;
const trim = (v) => (v ?? '').trim();
const url = (v) => trim(v).replace(/\/+$/, '');
const int = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : d;
};

// A time of day "16:00" (or "9:05") -> "16:00" / "09:05", otherwise ''.

// "http://host:8080/get.php?username=..&password=.." of ".../player_api.php" -> "http://host:8080"
export function iptvBase(v) {
  const s = trim(v);
  if (!s) return '';
  try {
    const u = new URL(s.includes('://') ? s : `http://${s}`);
    const dir = u.pathname.replace(/\/(?:player_api|get|panel_api|xmltv|portal)\.php$/i, '').replace(/\/+$/, '');
    return `${u.protocol}//${u.host}${dir}`;
  } catch {
    return url(s);
  }
}

// Countries for the release calendar and the streaming services (REGIONS in .env: country codes, separated by commas). The default depends
// on the language: Dutch starts at NL, other languages at US.
const countryList = (v) => [...new Set(trim(v).split(',').map((x) => x.trim().toUpperCase()).filter((x) => /^[A-Z]{2}$/.test(x)))];
const NL_LAND = brand.language === 'nl';
export const REGIONS = countryList(env.REGIONS).length ? countryList(env.REGIONS) : NL_LAND ? ['NL', 'GB', 'US'] : ['US', 'GB', 'NL'];
// We show cinema releases for one country (CINEMA_REGION, by default the first country of REGIONS). Digital releases and streaming services
// stay for all REGIONS.
export const CINEMA_REGION = REGIONS.includes(trim(env.CINEMA_REGION).toUpperCase()) ? trim(env.CINEMA_REGION).toUpperCase() : REGIONS[0];
// Language of titles and descriptions when nothing is set.
export const DEFAULT_TMDB_LANGUAGE = NL_LAND ? 'nl-NL' : 'en-US';

// The settings that can be changed in the app. The rest (port, data folder, proxy header) stays in .env only, because a wrong value makes
// the server unreachable or weakens the security.
export const FIELDS = [
  { name: 'TMDB_API_KEY', group: 'tmdb', label: t('TMDB key'), secret: true },
  { name: 'TMDB_LANGUAGE', group: 'tmdb', label: t('Language of titles'), kind: 'lang' },
  { name: 'PLEX_URL', group: 'plex', label: t('Plex address'), kind: 'url', port: 32400 },
  { name: 'PLEX_TOKEN', group: 'plex', label: t('Plex token of the server owner'), secret: true },
  { name: 'PLEX_PUBLIC_URL', group: 'plex', label: t('Plex address for your phone'), kind: 'url' },
  // Jellyfin can be set up several times as well: JELLYFIN_*, JELLYFIN2_*, and so on up to JELLYFIN6_* (see src/jellyfin-ids.js).
  ...JELLYFIN_IDS.flatMap((id) => {
    const p = jellyfinEnvPrefix(id);
    return [
      { name: `${p}_NAME`, group: id, label: t('Jellyfin name'), kind: 'name' },
      { name: `${p}_URL`, group: id, label: t('Jellyfin address'), kind: 'url', port: 8096 },
      { name: `${p}_API_KEY`, group: id, label: t('Jellyfin API key'), secret: true },
      { name: `${p}_PUBLIC_URL`, group: id, label: t('Jellyfin address for your phone'), kind: 'url' },
    ];
  }),
  // Kodi can be set up several times: KODI_*, KODI2_*, and so on up to KODI6_* (see src/kodi-ids.js).
  ...KODI_IDS.flatMap((id) => {
    const p = kodiEnvPrefix(id);
    return [
      { name: `${p}_NAME`, group: id, label: t('Kodi name'), kind: 'name' },
      { name: `${p}_URL`, group: id, label: t('Kodi address'), kind: 'url', port: 8080 },
      { name: `${p}_USER`, group: id, label: t('Kodi username') },
      { name: `${p}_PASSWORD`, group: id, label: t('Kodi password'), secret: true },
    ];
  }),
  { name: 'RADARR_URL', group: 'radarr', label: t('Radarr address'), kind: 'url', port: 7878 },
  { name: 'RADARR_API_KEY', group: 'radarr', label: t('Radarr API key'), secret: true },
  { name: 'RADARR_QUALITY_PROFILE_ID', group: 'radarr', label: t('Radarr quality profile'), kind: 'int' },
  { name: 'RADARR_ROOT_FOLDER', group: 'radarr', label: t('Radarr root folder') },
  { name: 'SONARR_URL', group: 'sonarr', label: t('Sonarr address'), kind: 'url', port: 8989 },
  { name: 'SONARR_API_KEY', group: 'sonarr', label: t('Sonarr API key'), secret: true },
  { name: 'SONARR_QUALITY_PROFILE_ID', group: 'sonarr', label: t('Sonarr quality profile'), kind: 'int' },
  { name: 'SONARR_ROOT_FOLDER', group: 'sonarr', label: t('Sonarr root folder') },
  { name: 'IPTV_URL', group: 'iptv', label: t('Address of your IPTV provider'), kind: 'url' },
  { name: 'IPTV_USER', group: 'iptv', label: t('Username at your IPTV provider') },
  { name: 'IPTV_PASSWORD', group: 'iptv', label: t('Password at your IPTV provider'), secret: true },
  // soft: changing it does not mean another provider, so the list is not cleared and not read again.
  { name: 'IPTV_MAX_STREAMS', group: 'iptv', label: t('Streams at the same time that your IPTV subscription allows'), kind: 'int', soft: true },
  // soft: only the time of the daily update changes, not the provider.
  { name: 'IPTV_REFRESH_AT', group: 'iptv', label: t('Update the IPTV list'), kind: 'schedule', soft: true },
  { name: 'STREAMLINKS_API_KEY', group: 'streamlinks', label: t('RapidAPI key for Streaming Availability'), secret: true },
  { name: 'OMDB_API_KEY', group: 'omdb', label: t('OMDb key for ratings'), secret: true },
  // Folders on the file server, only for the check of the folders (src/files.js).
  { name: 'MEDIA_MOVIES_DIR', group: 'files', label: t('Folder with films'), kind: 'dirs', soft: true },
  { name: 'MEDIA_SERIES_DIR', group: 'files', label: t('Folder with series'), kind: 'dirs', soft: true },
  { name: 'SYNC_INTERVAL_MINUTES', group: 'sync', label: t('Sync automatically'), kind: 'int' },
];

const dirList = (v) => String(v || '').split(',').map((x) => x.trim()).filter((x) => x.startsWith('/'));

// What was filled in in the app: { NAME: value }. An empty value does not count.
let overrides = {};
const get = (name) => trim(overrides[name]) || trim(env[name]);

export const effective = get;
export const sourceOf = (name) => (trim(overrides[name]) ? 'app' : trim(env[name]) ? 'env' : null);

function derive() {
  return {
    syncMinutes: int(get('SYNC_INTERVAL_MINUTES'), 60),
    tmdb: {
      key: get('TMDB_API_KEY'),
      base: url(env.TMDB_BASE_URL) || 'https://api.themoviedb.org/3',
      images: url(env.TMDB_IMAGE_BASE) || 'https://image.tmdb.org/t/p',
      language: get('TMDB_LANGUAGE') || DEFAULT_TMDB_LANGUAGE,
    },
    // The *_PUBLIC_URL is the address with which your phone or browser reaches the server (for "Watch"). Empty = same as the normal URL.
    plex: { url: url(get('PLEX_URL')), publicUrl: url(get('PLEX_PUBLIC_URL')) || url(get('PLEX_URL')), token: get('PLEX_TOKEN') },
    // Jellyfin, one entry per server: jellyfin, jellyfin2, ... (the first also has the user of the first account, only from .env).
    ...Object.fromEntries(JELLYFIN_IDS.map((id) => {
      const p = jellyfinEnvPrefix(id);
      return [id, {
        name: get(`${p}_NAME`),
        url: url(get(`${p}_URL`)),
        publicUrl: url(get(`${p}_PUBLIC_URL`)) || url(get(`${p}_URL`)),
        apiKey: get(`${p}_API_KEY`),
        ...(id === 'jellyfin' ? { user: trim(env.JELLYFIN_USER), userId: trim(env.JELLYFIN_USER_ID) } : {}),
      }];
    })),
    // Kodi through JSON-RPC (one entry per Kodi: kodi, kodi2, ...). Without a password in Kodi the app sends no login details.
    ...Object.fromEntries(KODI_IDS.map((id) => {
      const p = kodiEnvPrefix(id);
      return [id, { name: get(`${p}_NAME`), url: url(get(`${p}_URL`)), user: get(`${p}_USER`) || 'kodi', password: get(`${p}_PASSWORD`) }];
    })),
    radarr: {
      url: url(get('RADARR_URL')),
      apiKey: get('RADARR_API_KEY'),
      qualityProfileId: int(get('RADARR_QUALITY_PROFILE_ID'), 0),
      rootFolder: get('RADARR_ROOT_FOLDER'),
    },
    sonarr: {
      url: url(get('SONARR_URL')),
      apiKey: get('SONARR_API_KEY'),
      qualityProfileId: int(get('SONARR_QUALITY_PROFILE_ID'), 0),
      rootFolder: get('SONARR_ROOT_FOLDER'),
    },
    // An IPTV provider with an Xtream login (server, user name, password). Of the address we only keep the part up to and including the
    // port (and a possible folder), even if someone pastes the whole m3u link or the link to player_api.php.
    iptv: {
      url: iptvBase(get('IPTV_URL')),
      user: get('IPTV_USER'),
      password: get('IPTV_PASSWORD'),
      userAgent: trim(env.IPTV_USER_AGENT),
      // How many titles may play at the provider from Settings at the same time (what the subscription allows). 0 = not watched, null = not
      // filled in: one as soon as more than one person can use it.
      maxStreams: int(get('IPTV_MAX_STREAMS'), null) === null ? null : Math.min(10, Math.max(0, int(get('IPTV_MAX_STREAMS'), 0))),
      // The time of day (server time) at which every IPTV list is read, once a day. The Sync button does not read IPTV.
      refreshAt: normalizeSchedule(get('IPTV_REFRESH_AT')) || DEFAULT, // see schedule.js
      // Users' own IPTV (3.2.0). In .env only: a wrong value lets users reach your own network.
      maxPerUser: Math.min(10, Math.max(0, int(env.IPTV_USER_SOURCES, 3))), // 0 = administrator only
      allowPrivate: /^(1|true|yes|ja|on)$/i.test(trim(env.IPTV_USER_ALLOW_PRIVATE)), // also allow providers on your own network
    },
    // Addresses of titles and episodes in the apps of streaming services (Streaming Availability API, through RapidAPI).
    streamlinks: { key: get('STREAMLINKS_API_KEY'), base: url(env.STREAMLINKS_BASE_URL) || 'https://streaming-availability.p.rapidapi.com' },
    // Folders on the file server, several separated by commas. Empty = look for them below root.
    files: { root: trim(env.MEDIA_ROOT) || '/media', movies: dirList(get('MEDIA_MOVIES_DIR')), series: dirList(get('MEDIA_SERIES_DIR')) },
    // Ratings from IMDb, Rotten Tomatoes and Metacritic (OMDb, free key).
    omdb: { key: get('OMDB_API_KEY'), base: url(env.OMDB_BASE_URL) || 'https://www.omdbapi.com' },
    // Broadcast time and channel of series (TVmaze, no key). TVMAZE=off turns it off.
    tvmaze: { on: trim(env.TVMAZE).toLowerCase() !== 'off', base: url(env.TVMAZE_BASE_URL) || 'https://api.tvmaze.com' },
  };
}

export const cfg = {
  port: int(env.PORT, 8686),
  // Name of the first user (on a new installation, or for the existing data on an update).
  defaultUser: trim(env.DEFAULT_USER) || trim(env.JELLYFIN_USER) || t('Me'),
  // Optional: name of the header with which your reverse proxy (Authelia) passes on the logged-in user.
  trustedUserHeader: trim(env.TRUSTED_USER_HEADER).toLowerCase(),
  // Behind a reverse proxy: take the visitor's address from X-Forwarded-For (for the login limit) and recognise https.
  trustProxy: /^(1|true|yes|ja|on)$/i.test(trim(env.TRUST_PROXY)),
  // Where the Android app (the .apk with its .json) for the app update is. By default the dist/ folder next to the server.
  appDistDir: trim(env.APP_DIST_DIR),
  // After Stop in Kodi (only if the TV app asked for it): close Kodi, so you are back in the app. 0 = do not.
  kodiQuitOnStop: !/^(0|false|no|nee|off)$/i.test(trim(env.KODI_QUIT_ON_STOP)),
  // "Who is watching?" on the TV: remember profiles per TV, the administrator with a code from the phone. 0 = off.
  tvProfiles: !/^(0|false|no|nee|off)$/i.test(trim(env.TV_PROFILES)),
  // Extra allowed origins for requests that write, besides the address with which you open the app (commas).
  // The address under which this app can be reached from outside, for links to share (PUBLIC_URL=https://app.example.nl). Without it the
  // link is made with the address you opened the app with.
  publicUrl: url(env.PUBLIC_URL) || '',
  // Lists from a link of someone else (3.11.0). In .env only: a wrong value lets someone have this server fetch addresses on your own network.
  shareLinks: { allowPrivate: /^(1|true|yes|ja|on)$/i.test(trim(env.SHARE_LINKS_ALLOW_PRIVATE)) },
  allowedOrigins: trim(env.ALLOWED_ORIGINS).split(',').map((x) => x.trim().toLowerCase().replace(/\/+$/, '')).filter(Boolean),
  dataDir: trim(env.DATA_DIR) || './data',
  ...derive(),
};

export const enabled = {};

// The Kodi's that are set up, and what they are called. A Kodi without a name is called Kodi (the first) or Kodi 2, Kodi 3, ...
export const kodiOn = (id) => !!cfg[id]?.url;
export const kodiIds = () => KODI_IDS.filter(kodiOn);
export const kodiName = (id) => cfg[id]?.name || (id === 'kodi' ? 'Kodi' : `Kodi ${KODI_IDS.indexOf(id) + 1}`);
export const kodiList = () => kodiIds().map((id) => ({ id, name: kodiName(id) }));

// The same for the Jellyfin servers. One without a name is called Jellyfin (the first) or Jellyfin 2, Jellyfin 3, ...
export const jellyfinOn = (id) => !!(cfg[id]?.url && cfg[id]?.apiKey);
export const jellyfinIds = () => JELLYFIN_IDS.filter(jellyfinOn);
export const jellyfinName = (id) => cfg[id]?.name || (id === 'jellyfin' ? 'Jellyfin' : `Jellyfin ${JELLYFIN_IDS.indexOf(id) + 1}`);
export const jellyfinList = () => jellyfinIds().map((id) => ({ id, name: jellyfinName(id) }));

function setFlags() {
  enabled.tmdb = !!cfg.tmdb.key;
  enabled.plex = !!(cfg.plex.url && cfg.plex.token);
  enabled.jellyfin = JELLYFIN_IDS.some(jellyfinOn); // at least one Jellyfin (use jellyfinOn(id) for one particular server)
  enabled.kodi = KODI_IDS.some(kodiOn); // at least one Kodi (use kodiOn(id) for one particular Kodi)
  enabled.radarr = !!(cfg.radarr.url && cfg.radarr.apiKey);
  enabled.sonarr = !!(cfg.sonarr.url && cfg.sonarr.apiKey);
  enabled.iptv = !!(cfg.iptv.url && cfg.iptv.user && cfg.iptv.password);
  enabled.streamlinks = !!cfg.streamlinks.key;
  enabled.omdb = !!cfg.omdb.key;
}
setFlags();

// Applies new values from the app without a restart. The objects in cfg and enabled stay the same, so all parts that already hold them see
// the new values at once.
export function applyOverrides(next) {
  overrides = { ...next };
  const d = derive();
  cfg.syncMinutes = d.syncMinutes;
  for (const k of ['tmdb', 'plex', ...JELLYFIN_IDS, ...KODI_IDS, 'radarr', 'sonarr', 'iptv', 'streamlinks', 'omdb', 'files']) Object.assign(cfg[k], d[k]);
  setFlags();
}
