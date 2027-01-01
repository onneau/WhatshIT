import { REGIONS, kodiOn, kodiIds, kodiList, kodiName, jellyfinOn, jellyfinName } from './config.js';
import { marksOf, iptvLangs } from './iptv-name.js';
import { KODI_IDS, isKodi } from './kodi-ids.js';
import { JELLYFIN_IDS, isJellyfin } from './jellyfin-ids.js';
import { httpError } from './http.js';
import { PROVIDER_KINDS } from './releases.js';
import { NO_LOG } from './applog.js';
import { t, fmtNum } from './i18n.js';

// "Where can I watch this?" for one movie or episode: your own Plex and Jellyfin, and the streaming services.
//
// The Android app and the website get the same data here. The server says what has to be opened (an address, a package name); the app only
// carries that out. That way you can change the rules below without a new APK.

const MIN = 60e3;
const TOO_SLOW = Symbol(t('too slow'));
// With a capital: the Kodi user name may be "kodi", and the log hides such words.
const SHOWN = { get files() { return t('File server'); }, plex: 'Plex', iptv: 'IPTV', links: 'Streaming-links' };
const shown = (part) => (isKodi(part) ? kodiName(part) : isJellyfin(part) ? jellyfinName(part) : SHOWN[part]);

// Known streaming apps. "packages" are Android package names that we try; the app also looks by itself for an installed app with the same
// name as the service, so a missing or outdated package name here is no disaster. "search" is a search address that the app may open itself
// (it is only offered to that one app).
//
// "tv" is the app of an Android TV when that is another package than the one of a phone. "web" is the website of the service (with {q}
// when it has a search page that takes the title in the address): it is where the title can be looked for when there is no app, or no
// address of the title itself. Without "web" the search address or the front page of a Dutch service is used (webOf below).
//
// The Dutch services also have a name, a website (home) and its host names, because no list knows everything they have (KIJK is in neither
// TMDB nor Streaming Availability): the Watch panel offers to look there yourself (searchAt below). movies: only films.
export const STREAMERS = [
  { re: /^netflix/i, packages: ['com.netflix.mediaclient'], tv: 'com.netflix.ninja', tvUri: 'https://www.netflix.com/title', search: 'https://www.netflix.com/search?q={q}' },
  { re: /prime video|^amazon (prime|video)/i, packages: ['com.amazon.avod.thirdpartyclient'], tv: 'com.amazon.amazonvideo.livingroom', tvUri: 'https://app.primevideo.com', web: 'https://www.primevideo.com/search/?phrase={q}' },
  { re: /disney/i, packages: ['com.disney.disneyplus'], tvUri: 'https://www.disneyplus.com', web: 'https://www.disneyplus.com/' },
  { re: /^(hbo )?max$|^hbo max/i, packages: ['com.wbd.stream', 'com.wbd.hbomax', 'com.hbo.hbonow'], tvUri: 'https://play.hbomax.com', web: 'https://www.hbomax.com/' },
  { re: /paramount/i, packages: ['com.cbs.app'], tv: 'com.cbs.ott', tvUri: 'https://www.paramountplus.com/', web: 'https://www.paramountplus.com/' },
  { re: /^hulu/i, packages: ['com.hulu.plus'], tv: 'com.hulu.livingroomplus', web: 'https://www.hulu.com/search?q={q}' },
  { re: /^peacock/i, packages: ['com.peacocktv.peacockandroid'], web: 'https://www.peacocktv.com/' },
  { re: /^youtube/i, packages: ['com.google.android.youtube'], tv: 'com.google.android.youtube.tv', tvUri: 'https://www.youtube.com', web: 'https://www.youtube.com/results?search_query={q}' },
  { re: /crunchyroll/i, packages: ['com.crunchyroll.crunchyroid'], web: 'https://www.crunchyroll.com/search?q={q}' },
  { re: /bbc iplayer/i, packages: ['air.uk.co.bbc.android.mediaplayer'], web: 'https://www.bbc.co.uk/iplayer/search?q={q}' },
  { re: /^itvx/i, packages: ['air.ITVMobilePlayer'], web: 'https://www.itv.com/watch' },
  // The Apple TV app (Apple TV+, and what you buy or rent there) is one app on a phone and on a TV.
  { re: /^apple tv/i, packages: ['com.apple.atve.androidtv.appletv'], tvUri: 'https://tv.apple.com', web: 'https://tv.apple.com/' },
  { re: /^npo/i, packages: ['nl.uitzendinggemist'], search: 'https://npo.nl/start/zoeken?zoekTerm={q}', name: 'NPO Start', home: 'https://npo.nl/start', hosts: [] },
  { re: /^kijk(\.nl)?$/i, packages: ['nl.sbs.kijk', 'com.talpa.kijk'], name: 'KIJK', home: 'https://www.kijk.nl/', hosts: ['kijk.nl'] },
  { re: /^videoland/i, packages: ['nl.rtl.videoland.v2'], tv: 'nl.rtl.videoland', tvUri: 'videoland-v2://', name: 'Videoland', home: 'https://www.videoland.com/', hosts: ['videoland.com'] },
  { re: /^nlziet/i, packages: ['nl.nlziet'], tvUri: 'nlziet://', name: 'NLZIET', home: 'https://www.nlziet.nl/', hosts: ['nlziet.nl'] },
  { re: /^path[eé][ -]?thuis/i, packages: ['nl.pathe.thuis'], search: 'https://www.pathe-thuis.nl/zoeken?q={q}', name: 'Pathé Thuis', home: 'https://www.pathe-thuis.nl/', hosts: ['pathe-thuis.nl'], movies: true }, // i18n-ignore: a name
  { re: /^skyshowtime/i, packages: ['com.skyshowtime.skyshowtime.google'], name: 'SkyShowtime', home: 'https://www.skyshowtime.com/', hosts: ['skyshowtime.com'] },
  { re: /^viaplay/i, packages: ['com.viaplay.android'], name: 'Viaplay', home: 'https://viaplay.com/', hosts: ['viaplay.com', 'viaplay.nl'] },
  { re: /^ziggo/i, packages: ['com.lgi.ziggotv', 'com.ziggo.tv'], name: 'Ziggo GO', home: 'https://www.ziggogo.tv/', hosts: ['ziggogo.tv'] },
  { re: /^cinemember/i, packages: ['nl.peoplesplayground.audienceplayer.cinemember', 'com.maxxxs.cinemembertv'], name: 'CineMember', home: 'https://www.cinemember.nl/', hosts: ['cinemember.nl'], movies: true },
];

// How a service is opened on an Android TV: the page of the title first, then an address that the app answers to, then the app by its name.
// On a TV an app often has another package name (tv) than on a phone. Unknown services can only be opened with the page of the title.
export function onTv(name, url) {
  const s = streamerFor(name);
  const apps = s ? [...new Set([s.tv, ...s.packages].filter(Boolean))] : []; // the one for a TV first
  return [
    ...(url ? [{ uri: url, apps }] : []),
    ...(s?.tvUri ? [{ uri: s.tvUri, apps }] : []),
    ...apps.map((app) => ({ uri: `market://launch?id=${app}`, apps })),
  ];
}

export const streamerFor = (name) => STREAMERS.find((s) => s.re.test(name)) || null;

// The apps that the Android app may try for a service: the one of a phone and the one of a TV (it only takes what is installed).
const appsFor = (s) => (s ? [...new Set([...s.packages, s.tv].filter(Boolean))] : []);
export const appsOf = (name) => appsFor(streamerFor(name));

// The website of a service, for when there is no app and no address of the title itself: a search for the title where the website has one
// (web or search), otherwise its front page. null = not known.
export const webOf = (name, title) => {
  const s = streamerFor(name);
  const w = s && (s.web || s.search || s.home);
  return w ? w.replace('{q}', encodeURIComponent(title)) : null;
};

// The Dutch services where you can look for a title yourself, without the ones in `known` (names that a list already gave for the
// Netherlands). direct: the address already searches for the title; otherwise it is the front page.
export function searchAt(type, title, known) {
  if (!REGIONS.includes('NL')) return [];
  const have = new Set((known || []).map(streamerFor));
  return STREAMERS.filter((s) => s.home && !have.has(s) && !(s.movies && type === 'tv')).map((s) => ({
    name: s.name, packages: appsFor(s), direct: !!s.search, url: s.search ? s.search.replace('{q}', encodeURIComponent(title)) : s.home,
  }));
}

// What a person sees when a server does not answer: "no response", not the words of the network layer ("fetch failed", ECONNREFUSED, ...).
const plain = (e) => (!e.status && !e.rpc && /fetch failed|ECONN|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|Time-?out|aborted/i.test(String(e.message)) ? t('no response') : e.message);

const ref = (type, season, episode) => (type === 'tv' ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '');

// A small cache with an expiry, so that a press on "Watch" does not search Plex or Jellyfin every time.
function memo(ttl) {
  const m = new Map();
  const run = async (key, fn) => {
    const hit = m.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = await fn();
    m.set(key, { value, until: Date.now() + ttl });
    if (m.size > 500) m.delete(m.keys().next().value);
    return value;
  };
  run.clear = () => m.clear();
  return run;
}

// How long Watch waits for a part. A server that does not answer (Kodi on a TV that is off, a slow provider) no longer holds up the rest:
// after that there is a message, and the request finishes in the background.
const DEADLINE = { plex: 8000, ...Object.fromEntries(JELLYFIN_IDS.map((id) => [id, 8000])), ...Object.fromEntries(KODI_IDS.map((id) => [id, 6000])), files: 8000, iptv: 12000, links: 7000 };
export const PARTS = ['plex', ...JELLYFIN_IDS, ...KODI_IDS, 'files', 'iptv', 'links'];

// How long we wait for the other Kodi's to tell where they are before playing on one of them.
const PULL_MS = 4000;

export function createSources({ serviceLogos = { of: () => ({}) }, db, cfg, enabled, tmdb, queries, plex, jellyfins, kodis, iptv, files, iptvWatch = { start() {}, done() {} }, users, streamlinks, pull = async () => {}, log = NO_LOG, deadlines = DEADLINE }) {
  const extOf = db.prepare('SELECT ext_id FROM library WHERE type = ? AND tmdb_id = ? AND source = ?');
  const atHome = db.prepare('SELECT 1 FROM library WHERE type = ? AND tmdb_id = ? LIMIT 1');
  const lastSeen = db.prepare(
    `SELECT season, episode FROM watched WHERE user_id = ? AND type = 'tv' AND tmdb_id = ? AND season > 0
     ORDER BY season DESC, episode DESC LIMIT 1`,
  );
  const ids = memo(60 * MIN); // machineIdentifier and serverId do not change
  const episodes = memo(10 * MIN);

  /* ---- which episode? ---- */

  const realSeasons = (d) => (d.seasons || []).filter((s) => s.number > 0).sort((a, b) => a.number - b.number);

  // "Next up": where you left off, otherwise the episode after the last one you watched, otherwise episode 1.
  // What a title at the IPTV provider comes down to: the source, the address of the stream in the app, which stream that is at the
  // provider (kind and number, to see whether it is already playing) and what to call it.
  // The same title at the other sources of this person, the one that looks most like it (4K, language) first: for when a source is full.
  // what: m603 or t1399.1.2, asked: { src, kind, id } of the stream that has no room.
  async function iptvElsewhere(user, what, asked) {
    const m = /^([mt])(\d+)(?:\.(\d+)\.(\d+))?$/.exec(what);
    const others = m ? iptv.sourcesFor(user).filter((s) => s.id !== asked.src.id) : [];
    if (!others.length) return [];
    const type = m[1] === 'm' ? 'movie' : 'tv';
    const d = await tmdb.details(type, Number(m[2]));
    const mine = iptv.find([asked.src], type, Number(m[2]), d, { all: true });
    const asking = mine.find((x) => x.ext_id === Number(asked.id)) || mine[0];
    const marks = marksOf(asking?.name);
    // The same language first: another language is not what you were about to watch.
    const like = (x) => { const own = marksOf(x.name); return (asking?.lang && x.lang === asking.lang ? 100 : 0) + marks.filter((v) => own.includes(v)).length * 2 - own.length; };
    const found = iptv.find(others, type, Number(m[2]), d, { prefer: iptvLangs(user) }).sort((a, b) => like(b) - like(a));
    const out = [];
    for (const x of found) {
      const src = others.find((s) => s.id === x.source_id);
      if (type === 'movie') out.push({ src, kind: 'movie', id: x.ext_id, ext: x.ext });
      else {
        const e = (await iptv.episodes(src, x.ext_id).catch(() => [])).find((y) => y.season === Number(m[3]) && y.episode === Number(m[4]));
        if (e) out.push({ src, kind: 'series', id: e.id, ext: e.ext });
      }
    }
    return out;
  }
  const whatOf = (type, id, ep) => (type === 'movie' ? `m${id}` : `t${id}.${ep.season}.${ep.episode}`);

  async function iptvPlan(user, type, id, extId, wanted, sourceId) {
    const src = iptv.resolve(user, sourceId); // only a source of your own or of the household
    if (!src) throw httpError(404, t('This IPTV source does not exist (any more).'));
    const d = await tmdb.details(type, id);
    const item = iptv.find([src], type, id, d, { all: true }).find((x) => x.ext_id === extId);
    if (!item) throw httpError(404, t("This title is no longer in your IPTV provider's list. Sync if you just refreshed the list."));
    if (type === 'movie') {
      return { src, type, id, season: null, episode: null, label: d.title, path: iptv.streamPath(src, 'movie', item.ext_id, item.ext, user, whatOf(type, id)), playing: ['movie', item.ext_id], runtime: d.runtime || null };
    }
    const state = queries.getState(user.id, type, id, d.total_episodes);
    const target = wanted?.season && wanted?.episode ? { ...wanted } : await nextUp(user, id, d, state);
    if (!target) throw httpError(409, t('You have watched all episodes.'));
    let hit;
    try {
      hit = (await iptv.episodes(src, item.ext_id)).find((e) => e.season === target.season && e.episode === target.episode);
    } catch (e) {
      throw httpError(502, t('The IPTV provider is unreachable ({v1})', { v1: e.status ? e.message : t('no response') }));
    }
    if (!hit) throw httpError(404, t('Episode {v1} is not at your IPTV provider.', { v1: ref(type, target.season, target.episode) }));
    // How long the episode is: that of the episode itself, otherwise the usual length of an episode of this series.
    const runtime = await tmdb.seasonEpisodes(id, target.season).then((l) => l.find((e) => e.episode_number === target.episode)?.runtime).catch(() => null);
    return {
      src, type, id, season: target.season, episode: target.episode, label: `${d.title} ${ref(type, target.season, target.episode)}`,
      path: iptv.streamPath(src, 'series', hit.id, hit.ext, user, whatOf(type, id, target)), playing: ['series', hit.id], runtime: runtime || d.runtime || null,
    };
  }

  async function nextUp(user, id, d, state) {
    const seasons = realSeasons(d);
    if (!seasons.length) return null;
    const r = state.resume;
    if (r?.season && r?.episode) return { season: r.season, episode: r.episode, reason: 'resume', position_ms: r.position_ms };

    const last = lastSeen.get(user.id, id);
    if (!last) return { season: seasons[0].number, episode: 1, reason: 'first' };

    const list = await tmdb.seasonEpisodes(id, last.season);
    const same = list.find((e) => e.episode_number > last.episode);
    if (same) return { season: last.season, episode: same.episode_number, reason: 'next' };
    const nextSeason = seasons.find((s) => s.number > last.season);
    if (nextSeason) {
      const first = (await tmdb.seasonEpisodes(id, nextSeason.number))[0];
      return { season: nextSeason.number, episode: first?.episode_number || 1, reason: 'next' };
    }
    return null; // all watched
  }

  /* ---- Plex ---- */

  async function plexSource({ user, type, id, target, resumeMs }) {
    const showRef = extOf.get(type, id, 'plex')?.ext_id;
    if (!enabled.plex || !showRef) return null;
    const token = user.plex_token || cfg.plex.token;
    try {
      const machine = await ids('plex', () => plex.machineId());
      let key = showRef;
      let exact = type === 'movie';
      if (type === 'tv' && target) {
        const eps = await episodes(`plex:${token}:${showRef}`, () => plex.episodes(token, showRef));
        const hit = eps.find((e) => e.season === target.season && e.episode === target.episode);
        if (hit) {
          key = hit.ref;
          exact = true;
        }
      }
      const path = `/library/metadata/${key}`;
      const web = `${cfg.plex.publicUrl}/web/index.html#!/server/${machine}/details?key=${encodeURIComponent(path)}`;
      // plex://server://<serverId>/com.plexapp.plugins.library/library/metadata/<id>. With autoPlay=1 the player starts right away.
      let uri = `plex://server://${machine}/com.plexapp.plugins.library${path}`;
      if (exact) uri += `?autoPlay=1${resumeMs > 0 ? `&viewOffset=${Math.round(resumeMs)}` : ''}`;
      return {
        exact,
        web_url: web,
        app: { package: 'com.plexapp.android', uri, extras: { 'android.intent.extra.START_PLAYBACK': exact } },
      };
    } catch (e) {
      return { error: e.status === 404 ? t('Not in your Plex library') : t('Plex unreachable ({message})', { message: plain(e) }) };
    }
  }

  /* ---- Jellyfin ---- */

  // Which Jellyfin user are we looking through, on this server? The linked user; the admin may use the library user as well. Others are not
  // allowed to control a device of someone else, so they get null for playing.
  const linkedJellyfin = (user, server) => users.jellyfinLink(user, server)?.id || null;
  const jellyfinUser = async (user, server) => linkedJellyfin(user, server) || (await jellyfins[server].adminUserId());
  const canControlJellyfin = (user, server) => !!linkedJellyfin(user, server) || user.role === 'admin';

  // The movie, or the episode (when we know which one and Jellyfin has it), or else the series.
  async function jellyfinItem(user, server, type, showRef, target) {
    if (type === 'movie') return { item: showRef, exact: true };
    if (!target) return { item: showRef, exact: false };
    const uid = await jellyfinUser(user, server);
    const eps = await episodes(`jf:${server}:${uid}:${showRef}`, () => jellyfins[server].episodes(uid, showRef));
    const hit = eps.find((e) => e.season === target.season && e.episode === target.episode);
    return hit ? { item: hit.ref, exact: true } : { item: showRef, exact: false };
  }

  async function jellyfinSource({ server, user, type, id, target }) {
    const showRef = extOf.get(type, id, server)?.ext_id;
    const name = jellyfinName(server);
    if (!jellyfinOn(server) || !showRef) return null;
    try {
      const serverId = await ids(server, () => jellyfins[server].serverId());
      const { item, exact } = await jellyfinItem(user, server, type, showRef, target);
      return {
        name,
        exact,
        // The Jellyfin app for Android cannot open a title through a link; the web page of the title can. What does work: the server tells
        // the open Jellyfin app to play it (play = this account may do that, see playOnJellyfin).
        web_url: `${cfg[server].publicUrl}/web/index.html#/details?id=${encodeURIComponent(item)}&serverId=${encodeURIComponent(serverId)}`,
        app: { package: 'org.jellyfin.mobile', uri: null, extras: {} },
        play: canControlJellyfin(user, server) && (type === 'movie' || (!!target && exact)),
      };
    } catch (e) {
      return { name, error: t('{name} unreachable ({message})', { name, message: plain(e) }) };
    }
  }

  /* ---- Kodi ---- */

  // Kodi is controlled from the server (JSON-RPC): the app tells Kodi what to play. So no app or address is needed on your phone. Kodi
  // remembers one watch position; it belongs to the user who is linked to Kodi in Settings. A Kodi that does not answer stays "unreachable"
  // for a moment, so that a second press on Watch does not wait for the time-out again.
  const kodiDown = new Map(); // id -> { until, error }
  const noteKodiDown = (id, error) => { kodiDown.set(id, { until: Date.now() + 20e3, error }); };
  const downNow = (id) => {
    const d = kodiDown.get(id);
    return d && d.until > Date.now() ? d : null;
  };
  async function kodiSource({ kodiId, user, type, id, target }) {
    const showRef = extOf.get(type, id, kodiId)?.ext_id;
    if (!kodiOn(kodiId) || !showRef || !(user.role === 'admin' || user.can_kodi)) return null;
    const needsKodi = type === 'tv' && !!target;
    const name = kodiName(kodiId);
    const known = needsKodi && downNow(kodiId);
    if (known) return { name, error: known.error, unreachable: true };
    try {
      let exact = type === 'movie';
      if (needsKodi) {
        const eps = await episodes(`${kodiId}:${showRef}`, () => kodis[kodiId].episodes(showRef));
        exact = eps.some((e) => e.season === target.season && e.episode === target.episode);
      }
      kodiDown.delete(kodiId);
      const owner = users.all().find((u) => u.kodi);
      return { name, exact, resumes: !!user.kodi, owner: owner && !user.kodi ? owner.name : null };
    } catch (e) {
      // unreachable: Kodi is not running (or cannot be reached). The TV app can then start Kodi itself and play afterwards.
      const unreachable = !e.status && !e.rpc;
      const error = t('{name} unreachable ({message})', { name, message: plain(e) });
      if (unreachable) noteKodiDown(kodiId, error);
      return { name, error, unreachable };
    }
  }

  /* ---- IPTV provider ---- */

  // Finds the title at your IPTV provider. A movie has one address per version; for a series the app looks up the chosen episode in the
  // provider's list. The addresses belong to the app itself (/iptv/...), never to the provider: your login is in those. Only the sources of
  // this user: their own, and those of the household. With several subscriptions the same file is shown once: when its source is full, the
  // app goes to the other one by itself.
  async function iptvSource({ user, type, id, d, target, resumeMs = 0 }) {
    const srcs = iptv.sourcesFor(user);
    if (!srcs.length) return null;
    const prefer = iptvLangs(user);
    const found = iptv.find(srcs, type, id, d, { prefer });
    if (!found.length) return null;
    // With a preference and a version in that language, the others go behind "Other languages"; without such a version everything stays as it was.
    const fold = prefer.length > 0 && found.some((x) => x.rank >= 0);
    const byId = new Map(srcs.map((s) => [s.id, s]));
    const many = srcs.length > 1;
    try {
      // guarded: ask first whether there is room. in_use: who takes the last connection now.
      const busy = (src, kind, num) => {
        if (!iptv.guarded(src)) return {};
        const who = iptv.inUseBy(src, user, kind, num);
        return { guarded: true, ...(who ? { in_use: who.map((u) => (u === Number(user.id) ? t('you') : iptv.nameOf(u))).join(', ') } : {}) };
      };
      const all = await Promise.all(found.map(async (it) => {
        const src = byId.get(it.source_id);
        const base = { source_id: it.source_id, source: many ? it.source : null, ext_id: it.ext_id, name: it.name, category: it.category, lang: it.lang || null, ...(fold && it.rank < 0 ? { other: true } : {}) };
        if (type === 'movie') return { ...base, exact: true, ...busy(src, 'movie', it.ext_id), stream: iptv.streamPath(src, 'movie', it.ext_id, it.ext, user, whatOf(type, id)) };
        if (!target) return { ...base, exact: false, stream: null };
        const hit = (await iptv.episodes(src, it.ext_id)).find((e) => e.season === target.season && e.episode === target.episode);
        return { ...base, exact: !!hit, ...(hit ? busy(src, 'series', hit.id) : {}), stream: hit ? iptv.streamPath(src, 'series', hit.id, hit.ext, user, whatOf(type, id, target)) : null };
      }));
      const items = [];
      for (const x of all) {
        const twin = items.findIndex((y) => y.guarded && x.guarded && y.source_id !== x.source_id && y.name === x.name && !!y.stream === !!x.stream);
        if (twin < 0) items.push(x);
        else if (items[twin].in_use && !x.in_use) items[twin] = x;
      }
      const mayKodi = user.role === 'admin' || !!user.can_kodi;
      return { items, kodi: enabled.kodi && mayKodi, kodis: mayKodi ? kodiList() : [], resume_ms: resumeMs > 0 ? Math.round(resumeMs) : 0 };
    } catch (e) {
      return { error: t('The IPTV provider is unreachable ({v1})', { v1: e.status ? e.message : t('no response') }) };
    }
  }

  /* ---- a folder of the file server, linked to this title (files.js) ---- */

  async function filesSource({ user, type, id, target, resumeMs = 0 }) {
    if (!files.hasTitle(type, id)) return null;
    const mayKodi = user.role === 'admin' || !!user.can_kodi;
    try {
      const items = (await files.find(type, id, target)).map(({ key, ...x }) => x);
      return { items, kodis: mayKodi ? kodiList() : [], resume_ms: resumeMs > 0 ? Math.round(resumeMs) : 0 };
    } catch (e) {
      return { error: t('The file server cannot be read ({message})', { message: e.code || e.message }) };
    }
  }
  // Does the subscription have room? If not: is the title at another source that is free, then it comes from there. Otherwise whoever plays is
  // asked whether the other stream may be stopped, and comes back with takeover. Stopping somebody else's stream is only for who goes first.
  // Returns { via } with the name of the other source, if it became that one.
  async function makeRoom(user, { src, playing: [kind, num], type, id, season, episode }, takeover) {
    const names = iptv.inUseBy(src, user, kind, num);
    if (!names) {
      iptv.hold(src, user, kind, num);
      return {};
    }
    for (const x of await iptvElsewhere(user, whatOf(type, id, { season, episode }), { src, kind, id: num }).catch(() => [])) {
      if (iptv.inUseBy(x.src, user, x.kind, x.id)) continue;
      iptv.move(user, { src, kind, id: num }, x);
      return { via: x.src.label };
    }
    const list = iptv.victims(src, user, kind, num);
    const others = [...new Set((list || []).map((o) => o.user))].filter((u) => u !== Number(user.id)).map(iptv.nameOf).join(', ');
    if (!list) throw httpError(409, t('No IPTV connection is free: {names} is watching. Try again later.', { names: names.filter((u) => u !== Number(user.id)).map(iptv.nameOf).join(', ') }));
    if (list.length && !takeover) {
      throw httpError(409, others
        ? t('No IPTV connection is free: {names} is watching. Stop that stream and play this one?', { names: others })
        : t('Another IPTV stream is already playing, and your subscription allows only that one. Stop it and play this one?'), { busy: true });
    }
    await iptv.release(src, user, kind, num, list);
    return {};
  }

  // What the website asks to play must be one of the files that belong to this title.
  async function filePlan(user, type, id, linkId, file, wanted) {
    const d = await tmdb.details(type, id);
    const target = type === 'tv' ? wanted || await nextUp(user, id, d, queries.getState(user.id, type, id, d.total_episodes)) : null;
    const hit = (await files.find(type, id, target)).find((x) => x.link_id === linkId && x.file === file);
    if (!hit) throw httpError(404, t('The file is not there (any more)'));
    const runtime = target ? await tmdb.seasonEpisodes(id, target.season).then((l) => l.find((e) => e.episode_number === target.episode)?.runtime).catch(() => null) : null;
    return {
      src: { id: 'files' }, playing: ['file', hit.key], path: hit.stream, type, id, season: target?.season ?? null, episode: target?.episode ?? null,
      label: target ? `${d.title} ${ref(type, target.season, target.episode)}` : d.title, runtime: runtime || d.runtime || null,
    };
  }

  // Why Kodi did not want to play, in plain words.
  const kodiError = (e, kodiId) => httpError(502, e.status === 401
    ? t('{name} refuses the username or password. Check them under Settings, Kodi and TV.', { name: kodiName(kodiId) })
    : /fetch failed|ECONN|ENOTFOUND|EHOSTUNREACH|Time-?out/i.test(e.message)
      ? t('{name} is unreachable. Is Kodi on, and is "Allow remote control via HTTP" turned on in Kodi?', { name: kodiName(kodiId) })
      : e.message, /fetch failed|ECONN|ENOTFOUND|EHOSTUNREACH|Time-?out/i.test(e.message) && e.status !== 401 ? { unreachable: true } : undefined);

  // Which Kodi does a request mean? Without a choice: the first one that is set up.
  const pickKodi = (kodiId) => {
    const id = kodiId || kodiIds()[0];
    if (!id) throw httpError(400, t('Kodi has not been set up. Enter the address under Settings, Kodi and TV.'));
    if (!isKodi(id) || !kodiOn(id)) throw httpError(400, t('This Kodi does not exist (any more).'));
    return id;
  };

  /* ---- streaming services ---- */

  function streaming(d, searchText) {
    const out = [];
    const q = encodeURIComponent(searchText);
    for (const region of REGIONS) {
      const p = d.providers?.[region];
      if (!p) continue;
      const byId = new Map();
      for (const kind of PROVIDER_KINDS) {
        for (const s of p[kind] || []) {
          const row = byId.get(s.id) || {
            id: s.id,
            name: s.name,
            logo: s.logo,
            priority: s.priority,
            kinds: [],
            packages: appsOf(s.name),
            search_url: streamerFor(s.name)?.search?.replace('{q}', q) || null,
            web_url: webOf(s.name, searchText),
          };
          if (!row.kinds.includes(kind)) row.kinds.push(kind);
          byId.set(s.id, row);
        }
      }
      if (!byId.size) continue;
      out.push({
        region,
        // Page with all options (TMDB, with data from JustWatch). This is an ordinary web page, not an app link.
        link: typeof p.link === 'string' && p.link.startsWith('https://') ? p.link : null,
        items: [...byId.values()].sort((a, b) => a.priority - b.priority),
      });
    }
    return out;
  }

  // Services that Streaming Availability knows and TMDB does not (NPO Start for a title that TMDB has no provider for, for example), as rows
  // like those of TMDB, with the address of the title right away. `known` = the names that TMDB gave in this country.
  const extraItems = (find, known, searchText) => {
    const q = encodeURIComponent(searchText);
    return find.others(known).map((o) => ({
      id: `sa-${o.id}`,
      name: o.name,
      logo: null,
      priority: 900,
      kinds: o.kinds,
      packages: appsOf(o.name),
      search_url: streamerFor(o.name)?.search?.replace('{q}', q) || null,
      web_url: webOf(o.name, searchText),
      open_url: o.url,
      open_level: 'show',
      extra: true,
    }));
  };

  // What Streaming Availability needs to find a title under its name if the number is unknown to it.
  const metaOf = (d) => ({ title: d.title, original: d.original_title, year: d.year });

  const inOrder = (rows) => rows.sort((a, b) => REGIONS.indexOf(a.region) - REGIONS.indexOf(b.region));

  // Puts what Streaming Availability knows (find) into the rows of one country: the addresses, and the services that TMDB does not know.
  function enrich(rows, region, find, title, tag = {}) {
    let row = rows.find((r) => r.region === region);
    for (const it of row?.items || []) {
      const hit = find(it.name);
      if (hit) Object.assign(it, { open_url: hit.url, open_level: hit.level });
    }
    const more = extraItems(find, (row?.items || []).map((i) => i.name), title);
    if (!more.length) return;
    if (!row) {
      row = { region, link: null, items: [], ...tag };
      rows.push(row);
    }
    row.items.push(...more);
  }

  // Nothing found in a country? Then we look at the same title as the other kind: a film that a service has as a series, or the other way
  // round. Those rows carry `other` (which title they belong to), so that the website can say so. Returns that title, or null if it does
  // not exist or was not needed. Never fails: what does not work is simply missing.
  async function fillFromOther(rows, { type, d, askLinks }) {
    const empty = REGIONS.filter((region) => !rows.some((r) => r.region === region && r.items.length));
    if (!empty.length) return null;
    try {
      const hit = await tmdb.counterpart(type, d);
      if (!hit) return null;
      const od = await tmdb.details(hit.type, hit.tmdb_id);
      const other = { type: hit.type, tmdb_id: hit.tmdb_id, title: od.title, year: od.year, at_home: !!atHome.get(hit.type, hit.tmdb_id) };
      const found = streaming(od, od.title).filter((r) => empty.includes(r.region)).map((r) => ({ ...r, other }));
      if (askLinks) {
        await Promise.all(empty.map(async (region) => {
          const find = await streamlinks.links({ type: other.type, id: other.tmdb_id, region, meta: metaOf(od) }).catch(() => null);
          if (find) enrich(found, region, find, od.title, { other });
        }));
      }
      rows.push(...found);
      inOrder(rows);
      return other;
    } catch {
      return null;
    }
  }

  // For each service, puts the address of the title or episode in the app of that service (open_url), if the key for Streaming Availability
  // is filled in, and adds the services that TMDB does not know (also in countries where TMDB has no service at all). If anything goes
  // wrong, open_url stays empty and the app opens on its start page. Countries that are still empty after that are filled from the same
  // title as the other kind (fillFromOther). Returns { enabled, note, other }, so that the website can explain why it did not work.
  async function attachLinks(rows, { type, id, target, seasons, episodes, d }) {
    const on = !!enabled.streamlinks;
    if (type === 'tv' && !target) return { enabled: on, note: null, other: null };
    let note = null;
    if (on) {
      await Promise.all(REGIONS.map(async (region) => {
        try {
          const find = await streamlinks.links({
            type, id, region, season: target?.season, episode: target?.episode, seasonNumbers: seasons, episodes, meta: metaOf(d),
          });
          if (find) enrich(rows, region, find, d.title);
        } catch (e) {
          note ||= t('Streaming Availability: {message}. The streaming apps open on their home page.', { message: e.message });
        }
      }));
      inOrder(rows);
    }
    const other = await fillFromOther(rows, { type, d, askLinks: on && !note });
    return { enabled: on, note, other };
  }

  // For the detail page: only what TMDB does not give for this title itself (per country), without the rest of the Watch panel.
  async function moreStreaming(type, id) {
    const d = await tmdb.details(type, id);
    const rows = streaming(d, d.title);
    const known = new Map(rows.map((r) => [r.region, r.items.map((i) => i.name)]));
    const out = [];
    let failure = null;
    if (enabled.streamlinks) {
      await Promise.all(REGIONS.map(async (region) => {
        try {
          const find = await streamlinks.links({ type, id, region, meta: metaOf(d) });
          const items = find ? extraItems(find, known.get(region) || [], d.title) : [];
          if (items.length) out.push({ region, items });
        } catch (e) {
          failure ||= e;
        }
      }));
    }
    const all = [...rows, ...out];
    await fillFromOther(all, { type, d, askLinks: !!enabled.streamlinks && !failure });
    out.push(...all.filter((r) => r.other));
    if (failure && !out.length) throw failure;
    return inOrder(out);
  }

  /* ---- all together ---- */

  return {
    moreStreaming,

    // Forget what we remembered about Plex and Jellyfin, after a change of an address or key.
    reset() {
      ids.clear();
      episodes.clear();
      kodiDown.clear();
      streamlinks?.reset();
    },

    // Starts a movie or episode on Kodi. wanted = { season, episode }, or empty for the next episode.
    async playOnKodi(user, type, id, wanted, kodiId) {
      kodiId = pickKodi(kodiId);
      const showRef = extOf.get(type, id, kodiId)?.ext_id;
      if (!showRef) {
        throw httpError(404, kodiIds().length > 1
          ? t('This title is not in the library of {name}. Sync if you just added it.', { name: kodiName(kodiId) })
          : t('This title is not in your Kodi library. Sync if you just added it.'));
      }
      // Before starting: ask the other Kodi's where they are with this title, so that you continue where you stopped, wherever that was.
      if (user.kodi && kodiIds().length > 1) {
        await Promise.race([pull(user, type, id).catch(() => {}), new Promise((r) => setTimeout(r, PULL_MS).unref?.())]);
      }
      const d = await tmdb.details(type, id);
      const state = queries.getState(user.id, type, id, d.total_episodes);
      let kref = showRef;
      let positionMs = 0;
      let label = d.title;
      if (type === 'tv') {
        const target = wanted?.season && wanted?.episode ? { ...wanted } : await nextUp(user, id, d, state);
        if (!target) throw httpError(409, t('You have watched all episodes.'));
        const eps = await episodes(`${kodiId}:${showRef}`, () => kodis[kodiId].episodes(showRef));
        const hit = eps.find((e) => e.season === target.season && e.episode === target.episode);
        if (!hit) throw httpError(404, t('Episode {v1} is not in Kodi.', { v1: ref(type, target.season, target.episode) }));
        kref = hit.ref;
        label = `${d.title} ${ref(type, target.season, target.episode)}`;
        positionMs = queries.progressEpisodes(user.id, id, target.season).get(target.episode)?.position_ms || 0;
      } else {
        positionMs = state.resume?.position_ms || 0;
      }
      try {
        await kodis[kodiId].play(kref, { resume: !!user.kodi, positionMs });
      } catch (e) {
        throw kodiError(e, kodiId);
      }
      return { ok: true, label, kodi: kodiName(kodiId), resumed: !!user.kodi, position_ms: user.kodi ? positionMs : 0 };
    },

    // Tells the open Jellyfin app to play a movie or episode. The Jellyfin apps cannot open an item through a link, but they can be controlled
    // from the server (the same way a remote does). wanted = { season, episode }, or empty for the next episode. device = 'tv' or 'phone': which
    // kind of app we mean, so that a phone is never started when you press Play on the TV. waitMs: how long we wait for the app to show up
    // (the TV app starts Jellyfin first).
    async playOnJellyfin(user, type, id, wanted, { device = '', waitMs = 0, server = 'jellyfin' } = {}) {
      if (!isJellyfin(server)) throw httpError(400, t('Unknown server'));
      const jellyfin = jellyfins[server];
      const showRef = extOf.get(type, id, server)?.ext_id;
      if (!jellyfinOn(server) || !showRef) throw httpError(404, t('This title is not in your Jellyfin library. Sync if you just added it.'));
      if (!canControlJellyfin(user, server)) throw httpError(403, t('Your account is not linked to a Jellyfin user. Do that under Settings, Connections.'));
      const uid = await jellyfinUser(user, server);
      const d = await tmdb.details(type, id);
      const state = queries.getState(user.id, type, id, d.total_episodes);
      let target = null;
      let positionMs = 0;
      let label = d.title;
      if (type === 'tv') {
        target = wanted?.season && wanted?.episode ? { ...wanted } : await nextUp(user, id, d, state);
        if (!target) throw httpError(409, t('You have watched all episodes.'));
        label = `${d.title} ${ref(type, target.season, target.episode)}`;
        positionMs = queries.progressEpisodes(user.id, id, target.season).get(target.episode)?.position_ms || 0;
      } else {
        positionMs = state.resume?.position_ms || 0;
      }
      const { item, exact } = await jellyfinItem(user, server, type, showRef, target);
      if (!exact) throw httpError(404, t('Episode {v1} is not on Jellyfin.', { v1: ref(type, target.season, target.episode) }));

      const isTvApp = (s) => /android ?tv|androidtv|fire ?tv|apple ?tv|tvos|webos|tizen|roku|\btv\b/i.test(s.client);
      const fits = (s) => (device === 'tv' ? isTvApp(s) : device === 'phone' ? !isTvApp(s) : true);
      const t0 = Date.now();
      let failure = null;
      for (;;) {
        try {
          for (const s of (await jellyfin.sessions(uid)).filter(fits)) {
            try {
              await jellyfin.playOn(s.id, item, positionMs);
              return { ok: true, label, device: s.device || s.client, position_ms: positionMs };
            } catch (e) {
              failure = e; // this app is gone after all; maybe another one, or it is about to come back
            }
          }
        } catch (e) {
          failure = e;
        }
        if (Date.now() - t0 >= waitMs) break;
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (failure && failure.status !== 404) throw httpError(502, t('Jellyfin did not accept the command ({message}).', { message: failure.message }));
      throw httpError(409, device === 'tv'
        ? t('Jellyfin is not open on this TV. Open the Jellyfin app on the TV and try again.')
        : t('Jellyfin is not open on a device. Open the Jellyfin app and try again.'));
    },

    // Starts a movie or episode from the IPTV provider on Kodi. Kodi gets an address of the app (origin), not of the provider, so that the
    // login does not end up at Kodi. extId is the number at the provider, which must have been found for this title.
    async playIptvOnKodi(user, type, id, extId, wanted, origin, sourceId = 0, kodiId, takeover = false) {
      kodiId = pickKodi(kodiId);
      if (!(user.role === 'admin' || user.can_kodi)) throw httpError(403, t('You may not watch via Kodi. Ask the admin.'));
      const plan = await iptvPlan(user, type, id, extId, wanted, sourceId);
      const { path, label } = plan;
      const { via } = await makeRoom(user, plan, takeover);
      const watching = iptvWatch.start(user.id, plan, kodiId); // before Kodi asks for the stream, so that nothing is missed
      try {
        await kodis[kodiId].playFile(`${origin}${path}`);
      } catch (e) {
        iptvWatch.done(user.id, watching);
        iptv.letGo(plan.src, user);
        throw kodiError(e, kodiId);
      }
      return { ok: true, label, kodi: kodiName(kodiId), ...(via ? { via } : {}) };
    },

    // For the add-on in Kodi (kodiaddon.js): the next episode, everything it can play, and the address of one of those.
    async nextEpisode(user, id) {
      const d = await tmdb.details('tv', id);
      return nextUp(user, id, d, queries.getState(user.id, 'tv', id, d.total_episodes));
    },
    // At which IPTV providers of this person a title is: their names, or just "IPTV" when there is only one.
    iptvNames(user, type, id, d) {
      const srcs = iptv.sourcesFor(user);
      if (!srcs.length) return [];
      return [...new Set(iptv.find(srcs, type, id, d).map((x) => (srcs.length > 1 && x.source ? `IPTV (${x.source})` : 'IPTV')))];
    },

    iptvElsewhere,

    async forAddon(user, type, id, target) {
      const d = await tmdb.details(type, id);
      const ep = target && (await tmdb.seasonEpisodes(id, target.season).catch(() => [])).find((e) => e.episode_number === target.episode);
      const [f, i] = await Promise.all([
        filesSource({ user, type, id, target }),
        iptvSource({ user, type, id, d, target }),
      ]);
      const stream = ['flatrate', 'free', 'ads'];
      const info = (x, more = []) => [...marksOf(x.name), ...more].filter(Boolean).join(' · ');
      return {
        type, id, ...target, title: d.title, original_title: d.original_title || null, year: d.year || null, poster: d.poster, backdrop: d.backdrop, episode_title: ep?.name || null,
        overview: ep?.overview || d.overview || '', genres: d.genres, rating: d.rating || null, minutes: ep?.runtime || d.runtime || 0, cast: d.cast, aired: ep?.air_date || d.release_date || null,
        ids: { tmdb: id, imdb: d.imdb_id || null, tvdb: d.tvdb_id || null },
        choices: [
          ...(f?.items || []).map((x) => ({ kind: 'file', label: x.name, source: t('File server'), info: info(x, [x.size ? `${fmtNum(x.size / 1e9, 1)} GB` : null]), link_id: x.link_id, file: x.file })),
          ...(i?.items || []).filter((x) => x.stream).map((x) => ({ kind: 'iptv', label: x.name, source: x.source ? `IPTV (${x.source})` : 'IPTV', info: info(x, [x.category]), ext_id: x.ext_id, source_id: x.source_id || 0 })),
        ],
        problems: [f?.error, i?.error].filter(Boolean),
        streaming: (streaming(d, d.title).find((r) => r.region === REGIONS[0])?.items || []).filter((x) => x.kinds.some((k) => stream.includes(k))).map((x) => x.name),
      };
    },
    async addonStream(user, type, id, target, choice, takeover) {
      if (choice?.kind === 'file') return (await filePlan(user, type, id, Number(choice.link_id), String(choice.file ?? ''), target)).path;
      if (choice?.kind !== 'iptv') throw httpError(400, t('Invalid request'));
      const plan = await iptvPlan(user, type, id, Number(choice.ext_id), target, Number(choice.source_id) || 0);
      await makeRoom(user, plan, takeover);
      return plan.path;
    },

    // The same for a file of the file server.
    async playFileOnKodi(user, type, id, linkId, file, wanted, origin, kodiId) {
      kodiId = pickKodi(kodiId);
      if (!(user.role === 'admin' || user.can_kodi)) throw httpError(403, t('You may not watch via Kodi. Ask the admin.'));
      const plan = await filePlan(user, type, id, linkId, file, wanted);
      const watching = iptvWatch.start(user.id, plan, kodiId);
      try {
        await kodis[kodiId].playFile(`${origin}${plan.path}`);
      } catch (e) {
        iptvWatch.done(user.id, watching);
        throw kodiError(e, kodiId);
      }
      return { ok: true, label: plan.label, kodi: kodiName(kodiId) };
    },
    async watchFile(user, type, id, linkId, file, wanted) {
      const plan = await filePlan(user, type, id, linkId, file, wanted);
      return { ok: true, label: plan.label, id: iptvWatch.start(user.id, plan) };
    },

    // The website is about to play an IPTV stream itself (in a player on this device): note what is being watched, so that afterwards
    // it can ask whether it was watched to the end.
    async watchIptv(user, type, id, extId, wanted, sourceId = 0, takeover = false) {
      const plan = await iptvPlan(user, type, id, extId, wanted, sourceId);
      const { via } = await makeRoom(user, plan, takeover);
      const watching = iptvWatch.start(user.id, plan);
      return { ok: true, label: plan.label, id: watching, ...(via ? { via } : {}) };
    },

    // wanted = { season, episode } of a chosen episode, or null for the next one.
    //
    // part: 'all' gives everything in one response. The website asks for it in parts, so that the options appear as soon as they are there
    // and a slow server does not hold up the rest: 'base' (title, episode, streaming services and which parts are still to come), then each
    // of 'plex', every Jellyfin ('jellyfin', 'jellyfin2', ...), every Kodi ('kodi', 'kodi2', ...), 'iptv' and 'links' separately. Each part has its own time limit (DEADLINE).
    async forTitle(user, type, id, wanted, part = 'all') {
      const d = await tmdb.details(type, id);
      const state = queries.getState(user.id, type, id, d.total_episodes);

      let target = null;
      let epName = null;
      let epOverview = null;
      let note = null;
      let epList = [];
      if (type === 'tv') {
        if (wanted?.season && wanted?.episode) target = { season: wanted.season, episode: wanted.episode, reason: 'chosen' };
        else target = await nextUp(user, id, d, state);
        if (target) {
          const list = await tmdb.seasonEpisodes(id, target.season).catch(() => []);
          epList = list;
          const e = list.find((x) => x.episode_number === target.episode);
          epName = e?.name || null;
          epOverview = e?.overview ? { text: e.overview, lang: e.overview_lang || null } : null;
          const today = new Date().toISOString().slice(0, 10);
          target.aired = !e?.air_date || e.air_date <= today;
          if (!target.aired) note = t('Episode {v1} has not aired yet.', { v1: ref(type, target.season, target.episode) });
        } else {
          note = t('You have watched all episodes.');
        }
      }

      const label = type === 'tv' && target ? `${d.title} ${ref(type, target.season, target.episode)}` : d.title;
      // Where you left off in this movie or episode (0 = start).
      const resumeMs =
        type === 'movie'
          ? state.resume?.position_ms || 0
          : target
            ? queries.progressEpisodes(user.id, id, target.season).get(target.episode)?.position_ms || 0
            : 0;
      const rows = streaming(d, d.title);
      // Without what the lists already gave for the Netherlands; the links part can add services, so it sends this again.
      const searchHere = () => searchAt(type, d.title, rows.find((r) => r.region === 'NL')?.items.map((i) => i.name)).map((s) => ({ ...s, ...serviceLogos.of(s.name) }));
      // A service that did not come from TMDB (Streaming Availability) has no logo with it.
      const withLogos = () => {
        for (const r of rows) for (const i of r.items) if (!i.logo) Object.assign(i, serviceLogos.of(i.name));
        return rows;
      };
      const head = {
        type,
        tmdb_id: id,
        title: d.title,
        search_at: searchHere(),
        label, // what you type in the search bar of a streaming app
        target: target && { ...target, name: epName, overview: epOverview?.text || '', overview_lang: epOverview?.lang || null, code: ref(type, target.season, target.episode) },
        note,
      };

      // Runs a part with its time limit. If it exceeds that, a message follows and it finishes in the background.
      const run = async (name, work, late) => {
        const t0 = Date.now();
        let timer;
        const slow = new Promise((resolve) => {
          timer = setTimeout(() => resolve(TOO_SLOW), deadlines[name]);
          timer.unref?.();
        });
        let out;
        try {
          out = await Promise.race([work(), slow]);
        } finally {
          clearTimeout(timer);
        }
        const ms = Date.now() - t0;
        const sec = fmtNum(ms / 1000, 1);
        if (out === TOO_SLOW) {
          log.add('warn', 'app', t('Watch: {v1} did not respond within {v2} s, the options are shown without it', { v1: shown(name), v2: fmtNum(deadlines[name] / 1000) }));
          return late();
        }
        log.add(ms > 3000 ? 'warn' : 'debug', 'app', (ms > 3000 ? t('Watch: {name} took {sec} s', { name: shown(name), sec }) : t('Watch: {name} in {ms} ms', { name: shown(name), ms })));
        return out;
      };
      const tooSlow = {
        plex: () => ({ error: t('Plex is not responding. Try again in a moment.') }),
        iptv: () => ({ error: t('The IPTV provider is not responding. Try again in a moment.') }),
      };
      tooSlow.files = () => ({ error: t('The file server is not responding. Try again in a moment.') });
      const jellyfinTooSlow = (server) => () => ({ name: jellyfinName(server), error: t('{name} is not responding. Try again in a moment.', { name: jellyfinName(server) }) });
      const kodiTooSlow = (kodiId) => () => {
        const error = t('{name} is not responding', { name: kodiName(kodiId) });
        noteKodiDown(kodiId, error);
        return { name: kodiName(kodiId), error, unreachable: true };
      };
      const jobs = {
        plex: async () => ({ plex: await run('plex', () => plexSource({ user, type, id, target, resumeMs }), tooSlow.plex) }),
        ...Object.fromEntries(JELLYFIN_IDS.map((server) => [server, async () => ({ [server]: await run(server, () => jellyfinSource({ server, user, type, id, target }), jellyfinTooSlow(server)) })])),
        ...Object.fromEntries(KODI_IDS.map((kodiId) => [kodiId, async () => {
          const k = await run(kodiId, () => kodiSource({ kodiId, user, type, id, target }), kodiTooSlow(kodiId));
          return { [kodiId]: k && { ...k, position_ms: k.resumes ? resumeMs : 0 } };
        }])),
        files: async () => ({ files: await run('files', () => filesSource({ user, type, id, target, resumeMs }), tooSlow.files) }),
        iptv: async () => ({ iptv: await run('iptv', () => iptvSource({ user, type, id, d, target, resumeMs }), tooSlow.iptv) }),
        links: async () => {
          const links = await run('links', () => attachLinks(rows, { type, id, target, seasons: realSeasons(d).map((x) => x.number), episodes: epList, d }), () => ({
            enabled: !!enabled.streamlinks,
            note: enabled.streamlinks ? t('Streaming Availability is responding slowly. The streaming apps open on their home page.') : null,
            other: null,
          }));
          return { streaming: withLogos(), links, search_at: searchHere() };
        },
      };

      // Which parts can yield something, without running them (those are only data from the database).
      const showRef = (src) => extOf.get(type, id, src)?.ext_id;
      const relevant = {
        plex: enabled.plex && !!showRef('plex'),
        ...Object.fromEntries(JELLYFIN_IDS.map((server) => [server, jellyfinOn(server) && !!showRef(server)])),
        ...Object.fromEntries(KODI_IDS.map((kodiId) => [kodiId, kodiOn(kodiId) && !!showRef(kodiId) && (user.role === 'admin' || !!user.can_kodi)])),
        files: files.hasTitle(type, id),
        iptv: (() => { // a lookup in the provider's list, not a request to the provider itself
          const srcs = iptv.sourcesFor(user);
          return srcs.length > 0 && iptv.find(srcs, type, id, d).length > 0;
        })(),
        // Also without a key when a country has nothing yet: then we look at the same title as the other kind (film or series).
        links: (enabled.streamlinks || REGIONS.some((region) => !rows.some((r) => r.region === region))) && (type === 'movie' || !!target),
      };

      if (part === 'base') {
        return { ...head, streaming: rows, links: { enabled: !!enabled.streamlinks, note: null }, parts: PARTS.filter((n) => relevant[n]) };
      }
      if (part !== 'all') {
        if (!jobs[part]) throw httpError(400, t('Unknown component'));
        return relevant[part] || part === 'links' ? jobs[part]() : { [part]: null };
      }
      const got = await Promise.all(PARTS.map((n) => jobs[n]()));
      return { ...head, plex: null, ...Object.fromEntries(JELLYFIN_IDS.map((k) => [k, null])), ...Object.fromEntries(KODI_IDS.map((k) => [k, null])), files: null, iptv: null, streaming: rows, links: { enabled: !!enabled.streamlinks, note: null }, ...Object.assign({}, ...got) };
    },
  };
}
