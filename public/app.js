(() => {
  'use strict';

  const VIEWS = ['discover', 'mine', 'lists', 'calendar', 'settings'];
  // Watchlist (the main tab, address #mine): the default lists, each with one question. The first one is called Personal. [address, name, list at the server (/api/library?list=), key in
  // /api/library/counts]
  const MINE = [
    ['watchlist', t('Personal'), 'watchlist', 'watchlist'],
    ['in-progress', t('In progress'), 'busy', 'busy'],
    ['library', t('Library'), 'library', 'library'],
    ['requested', t('Requested'), 'wanted', 'wanted'],
    ['watched', t('Watched'), 'seen', 'seen'],
    ['not-interested', t('Not interested'), 'dismissed', 'dismissed'],
  ];
  // The old tabs (saved links and an app that comes back to an old page) go to their place under Watchlist.
  const LEGACY_VIEWS = { library: ['mine', 'library'], watchlist: ['mine', 'watchlist'], wanted: ['mine', 'requested'], history: ['mine', 'watched'] };
  // Up to version 3.9.0 every section had a Dutch address (#mine/kijklijst, #settings/koppelingen). Those links, also in a saved page of
  // the app, go to the English address.
  const LEGACY_IDS = {
    mine: { kijklijst: 'watchlist', bezig: 'in-progress', bibliotheek: 'library', aangevraagd: 'requested', gewenst: 'requested', gezien: 'watched', 'geen-interesse': 'not-interested' }, // i18n-ignore
    settings: { weergave: 'display', gebruikers: 'users', koppelingen: 'connections', logboek: 'log', over: 'about' },
  };
  // The submenus of Settings (the address is #settings/<name>).
  const SETTINGS_SUBS = ['account', 'display', 'iptv', 'kodi', 'app', 'users', 'connections', 'log', 'about', 'start', 'welcome'];
  const $ = (sel, el = document) => el.querySelector(sel);

  /* ------------------------------- hulpjes ------------------------------- */

  function append(el, kids) {
    for (const k of kids.flat(Infinity)) {
      if (k == null || k === false) continue;
      el.append(k instanceof Node ? k : document.createTextNode(String(k)));
    }
  }

  // Replaces the content of el; lists are unpacked and empty values skipped.
  function fill(el, ...kids) {
    el.replaceChildren();
    append(el, kids);
    return el;
  }

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    append(el, kids);
    return el;
  }

  const ICONS = {
    check: '<path d="M4 12.5l5 5L20 6.5"/>',
    bookmark: '<path d="M6 4h12v17l-6-4-6 4z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    sync: '<path d="M20 11a8 8 0 0 0-14.5-4.5M4 13a8 8 0 0 0 14.5 4.5M5 3v4h4M19 21v-4h-4"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    chevron: '<path d="M9 6l6 6-6 6"/>',
    up: '<path d="M6 15l6-6 6 6"/>',
    play: '<path d="M8 5l11 7-11 7z"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    rewind: '<path d="M11 6l-7 6 7 6zM20 6l-7 6 7 6z"/>',
    eyeoff: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path d="M3 3l18 18"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
    back: '<path d="M15 6l-6 6 6 6"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/>',
    filter: '<path d="M4 7h16M7 12h10M10 17h4"/>',
    more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
    edit: '<path d="M4 20l1-4L16 5l3 3L8 19z"/>',
    trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',
    home: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
    compass: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
    calendar: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
    tv: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8"/>',
    phone: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
    spark: '<path d="M12 3l2.2 6.3L20.5 12l-6.3 2.7L12 21l-2.2-6.3L3.5 12l6.3-2.7z"/>',
    folder: '<path d="M3 6h6l2 2h10v11H3z"/>',
    power: '<path d="M12 3v8"/><path d="M6.6 6.6a8 8 0 1 0 10.8 0"/>',
  };
  // The logo: a bookmark with a play button as a cut-out (the same as in the header, the tab icon and the app).
  const LOGO = '<svg class="logo" viewBox="12 7 40 51" width="22" height="28" aria-hidden="true"><path fill-rule="evenodd" d="M16 7h32a4 4 0 0 1 4 4v47L32 45 12 58V11a4 4 0 0 1 4-4zM25.2 19.4Q25.2 16.2 27.91 17.9L39.69 25.3Q42.4 27 39.69 28.7L27.91 36.1Q25.2 37.8 25.2 34.6Z"/></svg>';
  function logoBrand(cls) {
    const el = document.createElement('div');
    el.className = cls;
    el.innerHTML = LOGO;
    const word = document.createElement('span');
    word.className = 'word';
    word.append(i18n.wordmark[0]);
    if (i18n.wordmark[1]) word.append(h('b', {}, i18n.wordmark[1]));
    el.append(word);
    return el;
  }
  function icon(name, size = 18) {
    const s = document.createElement('span');
    s.className = 'ico';
    s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
    return s;
  }

  // The Android app has a bridge to the phone (window.WhatshITApp). With it we open Plex, Jellyfin and streaming apps. In an ordinary
  // browser it does not exist and we show ordinary links.
  const APP = (() => {
    try {
      return typeof window.WhatshITApp?.open === 'function' ? window.WhatshITApp : null;
    } catch {
      return null;
    }
  })();

  // Is there a VLC on this device that the app can start and ask where it stopped? Only from app version 1.6.0, and with VLC installed.
  const vlcOk = () => {
    try {
      return !!APP && typeof APP.vlcPlay === 'function' && APP.vlcReady() === true;
    } catch {
      return false;
    }
  };

  // The Android app gives its messages as a code ("@no_player", with any values after it: "@install_failed|3"). The text is here, so that
  // it follows the language of the server. An older app still gives plain text: we show that as it is.
  const APP_MSG = {
    checking: () => t('Checking whether a new version is available…'),
    update_failed: () => t('Updating failed. Try again later.'),
    no_update_info: () => t('The server gave no update information. Are you still logged in?'),
    unexpected_response: () => t('Unexpected response from the server.'),
    no_new_version: () => t('There is no new version ready on the server.'),
    up_to_date: () => t('You already have the latest version.'),
    bad_update_info: () => t('The server gave unusable update information.'),
    downloading: () => t('The new version is being downloaded…'),
    download_refused: () => t('The server did not release the file.'),
    file_changed: () => t('The file on the server has changed. Try again in a moment.'),
    file_too_big: () => t('The file is larger than expected.'),
    download_aborted: () => t('The download was interrupted. Try again later.'),
    checksum_mismatch: () => t("The file's checksum does not match. Nothing was installed."),
    installing: () => t('Installing…'),
    no_network: () => t('There is no internet connection.'),
    wifi_only: () => t('You\'re not on wifi. The update waits until you are, or turn off "Wifi only" under Settings, Android app.'),
    confirm_cant_show: () => t('Android asked for a confirmation, but it could not be shown.'),
    confirm: () => t('Confirm the installation on the Android screen.'),
    confirm_cant_open: () => t("Android's confirmation screen could not be opened."),
    installed: () => t('The new version has been installed.'),
    install_cancelled: () => t('Installation was cancelled.'),
    install_blocked: () => t('Android blocked the installation. Check that {app} is allowed to install apps.'),
    signature_mismatch: () => t('The new version does not match the installed app (different signature, or an Android version that is too old).'),
    invalid_apk: () => t('The downloaded file is not a valid app.'),
    no_storage: () => t('There is not enough storage space on the phone.'),
    install_failed: (code) => t('Installation failed (code {code}).', { code }),
    no_video_url: () => t('this is not a valid video address'),
    no_player: () => t('no video player on this device. Install one, for example VLC or Kodi.'),
    no_app_for_link: () => t('no app to open this link'),
    no_server_url: () => t('no server address'),
    no_install_screen: () => t('Android has no screen to give {app} permission. Turn this on yourself under Settings, Apps, Special access, Install unknown apps.'),
    permission_failed: () => t('asking for permission failed'),
  };
  function appText(m) {
    const s = String(m ?? '');
    if (s[0] !== '@') return s;
    const [code, ...args] = s.slice(1).split('|');
    return APP_MSG[code] ? APP_MSG[code](...args) : s;
  }

  // Storage in the browser is only a convenience (last chosen user). Without storage everything simply works.
  const store = {
    get(k) {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, v);
      } catch { /* no storage available */ }
    },
    del(k) {
      try {
        localStorage.removeItem(k);
      } catch { /* no storage available */ }
    },
  };

  // The filters you chose are kept on this device, per user, so that they are still there after closing the app. Not the text you typed to
  // filter by title: a list that seems empty because of an old search is only confusing.
  const filterKey = () => `${i18n.slug}.filters.${S.userId}`;
  function saveFilters() {
    if (!S.userId) return;
    const lists = Object.fromEntries(Object.entries(S.filters).map(([k, { q, ...f }]) => [k, f]));
    store.set(filterKey(), JSON.stringify({ lists, kind: S.kind, service: S.service, theme: S.theme, themeType: S.themeType, themeDoc: S.themeDoc, seenMode: S.seenMode, cal: S.cal }));
  }
  function loadFilters() {
    let d = null;
    try {
      d = JSON.parse(store.get(filterKey()) || 'null');
    } catch { /* unreadable: start without */ }
    if (!d || typeof d !== 'object') return;
    const take = (to, from) => {
      for (const k of Object.keys(to)) if (k !== 'q' && typeof from?.[k] === 'string') to[k] = from[k];
      return to;
    };
    for (const [k, f] of Object.entries(d.lists || {})) {
      if (S.filters[k]) take(S.filters[k], f);
      else if (/^list:\d+$/.test(k)) S.filters[k] = take({ type: '', status: '', sort: 'listed', q: '' }, f);
    }
    take(S.cal, d.cal);
    if (typeof d.kind === 'string') S.kind = d.kind;
    if (typeof d.service === 'string') S.service = d.service;
    if (THEMES.some(([k]) => k === d.theme)) S.theme = d.theme;
    if (['', 'movie', 'tv'].includes(d.themeType)) S.themeType = d.themeType;
    if (['', '1'].includes(d.themeDoc)) S.themeDoc = d.themeDoc;
    if (['titles', 'days'].includes(d.seenMode)) S.seenMode = d.seenMode;
  }

  // The themes of Discover (the server knows the same keys, src/themes.js).
  const THEMES = [['documentary', t('Documentaries')], ['truecrime', t('True crime')], ['history', t('History')], ['truestory', t('Based on a true story')], ['nature', t('Nature')],
    ['biography', t('Biographies')], ['worldwar2', t('World War II')], ['space', t('Space')], ['sports', t('Sports')], ['music', t('Music')], ['food', t('Food and cooking')],
    ['travel', t('Travel')], ['politics', t('Politics')], ['heist', t('Heists')], ['mafia', t('Mafia')], ['timetravel', t('Time travel')], ['dystopia', t('Dystopia')],
    ['superhero', t('Superheroes')], ['zombie', t('Zombies')]];

  // Number of cards side by side: a choice for this device (Settings, Display). Empty = automatic, by screen width.
  const COLS = [3, 4, 5, 6, 7, 8];
  function setCols(n) {
    const root = document.documentElement;
    if (COLS.includes(n)) {
      root.dataset.cols = String(n);
      root.style.setProperty('--cols', String(n));
      store.set(`${i18n.slug}.cols`, String(n));
    } else {
      delete root.dataset.cols;
      root.style.removeProperty('--cols');
      store.del(`${i18n.slug}.cols`);
    }
  }
  setCols(Number(store.get(`${i18n.slug}.cols`)));

  // body === undefined and no method: GET. With body: POST. For PUT and DELETE you pass method.
  // keepalive: for a request that has to get through even if the page goes out of sight right after it (an iPhone puts Safari aside as soon
  // as a player opens).
  async function api(path, body, method, { keepalive = false } = {}) {
    const headers = {};
    const init = { headers };
    if (keepalive) init.keepalive = true;
    if (body !== undefined || method) {
      init.method = method || 'POST';
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
    }
    const res = await fetch(path, init);
    let data = null;
    try {
      data = await res.json();
    } catch { /* not JSON */ }
    // Session expired or logged out (on another device): back to the login screen.
    if (res.status === 401 && S.session?.mode === 'accounts' && !/^\/api\/(login|redeem|setup|session|logout|app\/invited|tv\/(login|link))\b/.test(path)) {
      loggedOut();
      throw new Error(t("You've been logged out. Please log in again."));
    }
    if (!res.ok) {
      const err = new Error(data?.error || t('Something went wrong ({status})', { status: res.status }));
      err.status = res.status;
      err.data = data; // for the ones who want to know more than the text, such as { busy: true }
      throw err;
    }
    return data;
  }

  // action = { label, run }: a button in the message, for example "Undo".
  // Every message (added, removed, failed) looks and behaves the same: one at a time, the same text only once, and as long as you need to read
  // it. 4 seconds for a short one, up to 8 for a long one; an error stays at least 6 and one with a button (Undo) 8. If the next message is
  // already waiting, 2 seconds is enough. While the page is out of sight the time stands still.
  const TOAST = { now: null, queue: [], timer: null };
  function toast(msg, kind, action) {
    const text = String(msg);
    const same = (x) => x && x.text === text && x.kind === kind;
    if (same(TOAST.now)) { // it is there already: read it again from the start, with the newest button
      Object.assign(TOAST.now, { seen: 0, action });
      return;
    }
    if (TOAST.queue.some(same)) return;
    TOAST.queue = [...TOAST.queue, { text, kind, action }].slice(-4);
    if (!TOAST.now) nextToast();
  }
  function nextToast() {
    clearInterval(TOAST.timer);
    TOAST.now?.el.remove();
    const x = TOAST.now = TOAST.queue.shift() || null;
    if (!x) return;
    const error = x.kind === 'error';
    x.el = h('div', { class: `toast${error ? ' err' : ''}`, role: error ? 'alert' : null }, icon(error ? 'close' : 'check', 16), h('span', {}, x.text),
      x.action ? h('button', { class: 'toastbtn', type: 'button', onclick: () => { const { run } = x.action; nextToast(); run(); } }, x.action.label) : null);
    $('#toasts').append(x.el);
    const long = Math.max(4000, Math.min(8000, 1500 + x.text.length * 60), error ? 6000 : 0, x.action ? 8000 : 0);
    x.seen = 0; // how long it has been in sight
    TOAST.timer = setInterval(() => {
      if (document.hidden || x.el.matches(':focus-within')) return;
      x.seen += 250;
      if (x.seen >= (TOAST.queue.length ? 2000 : long)) nextToast();
    }, 250);
  }

  // In the Android app heavy things (refreshing data, playing a stream, updating the app) go over wifi only by default. Returns true if it
  // is allowed. Otherwise you get a message and we do nothing. Outside the app (or in an older app) everything is allowed.
  function dataOk(what) {
    if (!APP || typeof APP.dataAllowed !== 'function') return true;
    let ok = true;
    try {
      ok = APP.dataAllowed() !== false;
    } catch {
      ok = true;
    }
    if (ok) return true;
    let offline = false;
    try {
      offline = APP.network() === 'none';
    } catch { /* unknown */ }
    toast(offline ? t('There is no internet connection.') : t('You\'re not on wifi, so {what} is waiting. Want it now anyway? Turn off "Wifi only" under Settings, Android app.', { what }), 'error');
    return false;
  }

  // Are we on a TV? tv.js only puts the class on <html> after this script, so here we also look at the app and at ?tv=1 ourselves.
  function onTv() {
    if (document.documentElement.classList.contains('tv')) return true;
    if (/[?&]tv=0\b/.test(location.search)) return false;
    try {
      if (window.WhatshITApp?.isTv?.()) return true;
    } catch { /* no bridge */ }
    return /[?&]tv=1\b/.test(location.search) || store.get(`${i18n.slug}.tv`) === '1';
  }

  // Has the app really just been restarted, and not come back from Kodi? Then the TV first asks "Who's watching?". The new app knows this
  // itself; an older app or an ordinary browser (?tv=1) remembers per start of the window that it has already been asked.
  function tvColdStart() {
    try {
      if (APP && typeof APP.coldStart === 'function') return !!APP.coldStart();
    } catch { /* oudere app */ }
    try {
      if (sessionStorage.getItem(`${i18n.slug}.picked`)) return false;
      sessionStorage.setItem(`${i18n.slug}.picked`, '1');
      return true;
    } catch {
      return false;
    }
  }

  function ago(ms) {
    const s = Math.round((Date.now() - ms) / 1000);
    if (s < 45) return t('just now');
    const m = Math.round(s / 60);
    if (m < 60) return t('{m} min ago', { m });
    const hrs = Math.round(m / 60);
    if (hrs < 24) return t('{hrs} h ago', { hrs });
    const d = Math.round(hrs / 24);
    return tn(d, '{n} day ago', '{n} days ago');
  }

  // 1:23:45 of 23:45
  function hms(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const p = (n) => String(n).padStart(2, '0');
    const hh = Math.floor(s / 3600);
    const mm = Math.floor((s % 3600) / 60);
    return hh ? `${hh}:${p(mm)}:${p(s % 60)}` : `${mm}:${p(s % 60)}`;
  }

  const epCode = (s, e) => `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;

  // day is "2026-11-15" (without time zone, as the calendar keeps it)
  function niceDate(day, withWeekday = true) {
    const [y, m, d] = day.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    return new Intl.DateTimeFormat(i18n.locale, {
      weekday: withWeekday ? 'short' : undefined, day: 'numeric', month: 'long',
      year: y === new Date().getFullYear() ? undefined : 'numeric',
    }).format(date);
  }

  const todayIso = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const nf = new Intl.NumberFormat(i18n.locale);
  const TYPE_LABEL = { movie: t('Movie'), tv: t('TV show') };
  const SOURCE_LABEL = {
    plex: 'Plex', jellyfin: 'Jellyfin', radarr: 'Radarr', sonarr: 'Sonarr', tmdb: 'TMDB', watch: t('Watch status'), writeback: t('Write back'),
    streamlinks: t('Streaming links'), omdb: 'OMDb', kodi: 'Kodi', iptv: 'IPTV',
  };
  // Kodi can be set up more than once (living room, Shield, tablet): 'kodi', 'kodi2', ... Each has a name that someone gave it.
  const KODI_IDS = ['kodi', 'kodi2', 'kodi3', 'kodi4', 'kodi5', 'kodi6'];
  const isKodiId = (id) => KODI_IDS.includes(id);
  const kodiList = () => S.cfg?.kodis || [];
  const manyKodis = () => kodiList().length > 1;
  const kodiLabel = (id) => kodiList().find((k) => k.id === id)?.name || (id === 'kodi' ? 'Kodi' : `Kodi ${KODI_IDS.indexOf(id) + 1}`);
  // Jellyfin too: 'jellyfin', 'jellyfin2', ... each with a name someone gave it (Parents, Holiday house).
  const JELLYFIN_IDS = ['jellyfin', 'jellyfin2', 'jellyfin3', 'jellyfin4', 'jellyfin5', 'jellyfin6'];
  const isJellyfinId = (id) => JELLYFIN_IDS.includes(id);
  const jellyfinList = () => S.cfg?.jellyfins || [];
  const manyJellyfins = () => jellyfinList().length > 1;
  const jellyfinLabel = (id) => jellyfinList().find((k) => k.id === id)?.name || (id === 'jellyfin' ? 'Jellyfin' : `Jellyfin ${JELLYFIN_IDS.indexOf(id) + 1}`);
  const srcLabel = (name) => (isKodiId(name) ? kodiLabel(name) : isJellyfinId(name) ? jellyfinLabel(name) : SOURCE_LABEL[name] || name);
  // Is this connection set up? (Kodi and Jellyfin have a list of the servers that are.)
  const serverOn = (id) => (isKodiId(id) ? kodiList().some((k) => k.id === id) : isJellyfinId(id) ? jellyfinList().some((k) => k.id === id) : !!S.cfg?.[id]);
  const REGION_NAME = { NL: t('Netherlands'), GB: t('United Kingdom'), US: t('United States') };
  const REGION_SHORT = i18n.lang === 'nl' ? { NL: 'NL', GB: 'VK', US: 'VS' } : { GB: 'UK' };
  const regionShort = (r) => REGION_SHORT[r] || r;
  // Name of a country in the language of the page; the three fixed countries have a translation of their own, the rest comes from the
  // browser.
  const regionName = (r) => {
    if (REGION_NAME[r]) return REGION_NAME[r];
    try { return new Intl.DisplayNames([i18n.locale], { type: 'region' }).of(r) || r; } catch { return r; }
  };
  const KIND_LABEL = { flatrate: t('Stream'), free: t('Free'), ads: t('With ads'), rentbuy: t('Rent or buy') };

  const S = {
    cfg: { images: 'https://image.tmdb.org/t/p', tmdb: true, regions: ['NL', 'GB', 'US'] },
    session: null, // { mode: 'accounts' | 'header', authenticated, ... } from /api/session
    users: [], // the administrator sees all users, others only themselves
    userId: null,
    me: null,
    meError: null,
    loggedOut: false,
    logos: {},
    view: 'discover',
    listId: null, // the opened list of your own (only with view 'lists')
    sub: '', // the chosen submenu in Settings (empty = the first)
    q: '',
    kind: 'trending',
    service: '', // New on streaming: the chosen service, empty = all
    theme: 'documentary', // Themes: the chosen theme, whether films or series (empty = both) and whether only documentaries ('1')
    themeType: '',
    themeDoc: '',
    mine: 'watchlist', // the chosen list in Personal
    seenMode: 'titles', // for Watched: 'titles' or 'days' (the timeline per day)
    counts: null, // counts per default list, for the tabs under Personal
    filters: {
      library: { type: '', status: '', source: '', sort: 'recent', q: '' },
      watchlist: { type: '', status: '', sort: 'added', q: '', apart: '' },
      busy: { type: '', status: '', sort: 'recent', q: '' },
      wanted: { type: '', status: '', seen: '', sort: 'added', q: '' },
      seen: { type: '', status: '', sort: 'recent', q: '' },
      dismissed: { type: '' },
      lists: { whose: '', sort: '' },
    },
    cal: { scope: 'mine', type: '', service: '' },
    sync: null,
    dirty: false,
  };

  const imgUrl = (path, size) => (path ? `${S.cfg.images}/${size}${path}` : null);

  /* ----------------------------- cards and grid ----------------------------- */

  // An image that disappears on an error or is replaced by a placeholder, so that there is never a broken icon.
  function img(props, placeholder) {
    const el = h('img', props);
    el.addEventListener('error', () => (placeholder ? el.replaceWith(placeholder()) : el.remove()), { once: true });
    return el;
  }

  // Logos of services are not in the code: the user chooses them under Settings, Logos (S.logos).
  const BRANDS = { imdb: 'IMDb', rottentomatoes: 'Rotten Tomatoes', metacritic: 'Metacritic', kodi: 'Kodi' };

  function brandLogo(name, size = 18) {
    const url = S.logos?.[name];
    if (!url) return null;
    return img({ class: 'brand', src: url, alt: BRANDS[name], width: String(size), height: String(size), decoding: 'async' }, () => h('span', { class: 'brandtxt' }, BRANDS[name]));
  }

  const thumbEl = (src) => (src
    ? img({ src, alt: '', loading: 'lazy', decoding: 'async' }, () => h('span', { class: 'ph2' }))
    : h('span', { class: 'ph2' }));

  function posterEl(item, size) {
    const placeholder = () => h('div', { class: 'poster ph' }, item.title);
    const src = imgUrl(item.poster, size);
    if (!src) return placeholder();
    const img = h('img', { class: 'poster', src, alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => img.replaceWith(placeholder()));
    return img;
  }

  function progressOf(st) {
    if (st.status === 'seen') return 100;
    if (st.status === 'partial') {
      if (st.total_episodes) return Math.max(5, Math.round((st.watched_count / st.total_episodes) * 100));
      // Movie you are halfway through: the bar shows how far you were.
      if (st.resume?.duration_ms) return Math.min(97, Math.max(4, Math.round((st.resume.position_ms / st.resume.duration_ms) * 100)));
      return 50;
    }
    return 0;
  }

  // Which title belongs to which card: the long-press menu (below) reads it from here.
  const CARD_ITEMS = new WeakMap();

  // New on streaming: "Netflix · season 3 · 28 Dec".
  const freshText = (f) => [f.service, f.season ? t('season {n}', { n: f.season }) : null, f.at ? new Date(f.at).toLocaleDateString(i18n.locale, { day: 'numeric', month: 'short' }) : null].filter(Boolean).join(' · ');

  function card(item) {
    const st = item.state;
    const src = [];
    if (st.in_plex) src.push(h('b', { class: 'plex', title: t('In Plex') }, 'P'));
    if (st.in_jellyfin) src.push(h('b', { class: 'jf', title: t('In Jellyfin') }, 'J'));
    if (st.in_kodi) src.push(h('b', { class: 'kodi', title: t('In Kodi') }, 'K'));
    if (st.in_files) src.push(h('b', { class: 'files', title: t('On your file server') }, 'F'));
    if (st.arr) {
      const name = item.type === 'movie' ? 'Radarr' : 'Sonarr';
      src.push(h('b', { class: 'arr', title: `In ${name}` }, name[0]));
    }
    let tag = null;
    if (st.status === 'seen') tag = h('span', { class: 'tag seen', title: t('Watched') }, icon('check', 14));
    else if (st.wanted) tag = h('span', { class: 'tag wanted' }, t('Requested'));
    else if (st.watchlist) tag = h('span', { class: 'tag list', title: t('On your watchlist') }, icon('bookmark', 14));
    else if (st.dismissed) tag = h('span', { class: 'tag dim', title: t("You said you're not interested") }, t('Not interested'));

    const pct = progressOf(st);
    const btn = h('button', {
      class: 'card',
      type: 'button',
      'data-type': item.type,
      'data-id': item.tmdb_id,
      onclick: () => (SEL.bar && btn.closest('.cwrap') ? pickCard(btn) : navigateToTitle(item.type, item.tmdb_id)),
    },
    h('span', { class: 'frame' }, posterEl(item, 'w342'), tag, src.length ? h('span', { class: 'src' }, src) : null),
    h('span', { class: 'bar' }, pct ? h('i', { class: st.status === 'seen' ? 'seen' : 'partial', style: `width:${pct}%` }) : null),
    h('span', { class: 't' }, item.title),
    h('span', { class: 'm' }, h('span', {}, item.year || t('Unknown')), h('span', {}, TYPE_LABEL[item.type])),
    item.fresh ? h('span', { class: 'm' }, freshText(item.fresh)) : null,
    item.role ? h('span', { class: 'm' }, item.role) : null); // on the page of an actor
    CARD_ITEMS.set(btn, item);
    return btn;
  }

  // The films of one collection on your watchlist as one card. It opens the page of the collection.
  function groupCard(item) {
    if (!item.group) return card(item);
    const g = item.group;
    return h('button', { class: 'card colset', type: 'button', onclick: () => { S.colFrom = '#mine/watchlist'; location.hash = `#discover/collection/${g.id}`; } },
      h('span', { class: 'frame' }, posterEl({ title: g.name, poster: g.poster }, 'w342'), h('span', { class: 'tag list', title: t('On your watchlist') }, String(g.count))),
      h('span', { class: 'bar' }),
      h('span', { class: 't' }, g.name),
      h('span', { class: 'm' }, h('span', {}, tn(g.count, '{n} movie', '{n} movies'))));
  }

  // A card with a cross for "not interested" (or a plus to put it back). The button sits next to the card, because a button in a button is
  // not allowed. The same goes for the tick (left, under the cross): "I have already watched this". The card disappears right away and the
  // request runs in the background. If it fails, the card comes back with a message.
  function dismissCard(item, restore) {
    const wrap = h('div', { class: 'cwrap' }, card(item));
    const label = restore ? t('Put back in Discover') : t('Not interested');
    const x = h('button', {
      class: 'xbtn', type: 'button', title: label, 'aria-label': `${label}: ${item.title}`,
      onclick: () => {
        const send = (on) => api('/api/dismiss', { type: item.type, tmdb_id: item.tmdb_id, on });
        wrap.hidden = true;
        send(!restore).then(() => {
          if (restore) return toast(t('{title} is back in Discover', { title: item.title }));
          toast(t('{title} is hidden from Discover', { title: item.title }), null, {
            label: t('Undo'),
            run: async () => {
              wrap.hidden = false;
              try {
                await send(false);
              } catch (e) {
                wrap.hidden = true;
                toast(e.message, 'error');
              }
            },
          });
        }, (e) => {
          wrap.hidden = false;
          toast(e.message, 'error');
        });
      },
    }, icon(restore ? 'plus' : 'close', 14));
    wrap.append(x);

    // Only for titles of which you have not seen anything yet: for a partly watched series "Undo" would wipe your progress.
    if (!restore && (!item.state || item.state.status === 'unseen')) {
      const seenLabel = item.type === 'tv' ? t('Mark all as watched') : t('Mark as watched');
      wrap.append(h('button', {
        class: 'xbtn vbtn', type: 'button', title: seenLabel, 'aria-label': `${seenLabel}: ${item.title}`,
        onclick: () => {
          const mark = (watched) => api('/api/watched', { type: item.type, tmdb_id: item.tmdb_id, watched });
          wrap.hidden = true;
          mark(true).then((res) => {
            noteWriteback(res?.writeback);
            toast(t('{title} is marked as watched', { title: item.title }), null, {
              label: t('Undo'),
              run: async () => {
                wrap.hidden = false;
                try {
                  noteWriteback((await mark(false))?.writeback);
                } catch (e) {
                  wrap.hidden = true;
                  toast(e.message, 'error');
                }
              },
            });
          }, (e) => {
            wrap.hidden = false;
            toast(e.message, 'error');
          });
        },
      }, icon('check', 14)));
    }
    return wrap;
  }

  /* ------------------------- choosing several titles in Discover ------------------------- */

  // Holding a card and choosing Select: a tap on a card puts a tick on it instead of opening it, and a bar at the bottom does the same thing with everything you
  // chose. On a TV: OK puts the tick, Back jumps to the bar, and Back once more stops.
  const SEL = { bar: null, picked: new Map(), last: null };
  const SEL_MAX = 100; // the same limit as on the server

  function startSelecting(first) {
    if (SEL.bar) return;
    SEL.picked.clear();
    SEL.last = null;
    SEL.bar = h('div', { id: 'selbar', role: 'region', 'aria-label': t('Choose several titles') });
    $('#shell').append(SEL.bar);
    document.body.classList.add('selecting');
    if (first) pickCard(first);
    drawSelBar();
    if (isTvMode()) ($('#content button.card[aria-pressed="true"]') || $('#content button.card'))?.focus();
  }

  function stopSelecting() {
    if (!SEL.bar) return;
    const inBar = SEL.bar.contains(document.activeElement);
    SEL.bar.remove();
    SEL.bar = null;
    SEL.picked.clear();
    document.body.classList.remove('selecting');
    for (const c of document.querySelectorAll('button.card[aria-pressed]')) c.removeAttribute('aria-pressed');
    if (inBar) (SEL.last?.isConnected && !SEL.last.closest('[hidden]') ? SEL.last : $('#content .fbtn-open'))?.focus({ preventScroll: true });
  }

  function pickCard(btn) {
    SEL.last = btn;
    if (SEL.picked.has(btn)) SEL.picked.delete(btn);
    else if (SEL.picked.size >= SEL_MAX) return toast(t('You can do {n} titles at a time at most.', { n: SEL_MAX }), 'error');
    else SEL.picked.set(btn, CARD_ITEMS.get(btn));
    btn.setAttribute('aria-pressed', String(SEL.picked.has(btn)));
    drawSelBar();
  }

  // Escape or Back: first to the bar (only useful with the arrows), then stop.
  function selBack() {
    const first = SEL.bar.querySelector('button:not(:disabled)');
    if (isTvMode() && SEL.picked.size && !SEL.bar.contains(document.activeElement)) first?.focus();
    else stopSelecting();
  }

  function drawSelBar() {
    const n = SEL.picked.size;
    const key = SEL.bar.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    const btn = (k, name, text, run, off) => h('button', { class: 'btn', type: 'button', 'data-k': k, disabled: off, onclick: run }, icon(name, 16), h('span', {}, text));
    fill(SEL.bar,
      h('p', { role: 'status' }, n ? tn(n, '{n} title chosen', '{n} titles chosen') : t('Choose titles'),
        isTvMode() ? h('small', {}, t('OK: put a tick. Back: to these buttons.')) : null),
      btn('watched', 'eye', t('Watched'), () => runSelection('watched'), !n),
      btn('dismiss', 'close', t('Not interested'), () => runSelection('dismiss'), !n),
      btn('stop', 'back', t('Stop choosing'), stopSelecting));
    if (key) SEL.bar.querySelector(`[data-k="${key}"]`)?.focus({ preventScroll: true });
  }

  // The cards disappear right away and the work runs in the background; what fails comes back, and Undo brings everything back.
  function runSelection(action) {
    const chosen = [...SEL.picked].map(([btn, item]) => ({ wrap: btn.closest('.cwrap'), type: item.type, tmdb_id: item.tmdb_id }));
    if (!chosen.length) return;
    const hide = (list, on) => { for (const c of list) c.wrap.hidden = on; };
    const send = (list, on) => api('/api/bulk', { action, on, items: list.map(({ type, tmdb_id }) => ({ type, tmdb_id })) });
    const same = (list) => (c) => list.some((x) => x.type === c.type && x.tmdb_id === c.tmdb_id);
    hide(chosen, true);
    stopSelecting();
    // Everything on the page handled: fetch the next titles by itself.
    if (!$('#content .cwrap:not([hidden])')) $('#content .btn.more:not([hidden])')?.click();
    if (isTvMode()) ($('#content .cwrap:not([hidden]) button.card') || $('#content .fbtn-open'))?.focus();
    send(chosen, true).then((r) => {
      noteWriteback(r.writeback);
      const failed = chosen.filter(same(r.failed));
      const done = chosen.filter((c) => !failed.includes(c));
      hide(failed, false);
      if (failed.length) toast(tn(failed.length, '{n} title did not work: {message}', '{n} titles did not work: {message}', { message: r.failed[0].message }), 'error');
      if (!done.length) return;
      toast(action === 'watched' ? tn(done.length, '{n} title marked as watched', '{n} titles marked as watched') : tn(done.length, '{n} title hidden from Discover', '{n} titles hidden from Discover'), null, {
        label: t('Undo'),
        run: async () => {
          hide(done, false);
          try {
            noteWriteback((await send(done, false)).writeback);
          } catch (e) {
            hide(done, true);
            toast(e.message, 'error');
          }
        },
      });
    }, (e) => {
      hide(chosen, false);
      toast(e.message, 'error');
    });
  }

  /* ------------------------- languages you do not want in Discover ------------------------- */

  const langName = (code) => {
    try {
      const n = new Intl.DisplayNames([i18n.locale], { type: 'language' }).of(code);
      return n ? n[0].toUpperCase() + n.slice(1) : code;
    } catch { return code; }
  };
  const langKey = (item) => (item.lang === 'cn' ? 'zh' : item.lang); // TMDB has a code of its own for Cantonese
  const hiddenLangs = () => ({ movie: [...(S.me?.hide_langs?.movie || [])], tv: [...(S.me?.hide_langs?.tv || [])] });
  async function saveLang(type, code, on) {
    const v = hiddenLangs();
    for (const k of [].concat(type)) v[k] = on ? [...new Set([...v[k], code])] : v[k].filter((c) => c !== code);
    S.me = await api('/api/me', { hide_langs: v }, 'PUT');
  }

  /* ------------------------- long press: process a title quickly ------------------------- */

  // Long-pressing a card opens a menu with everything you do with a title to process it: watched, watchlist, a list, not interested and
  // request. That way you do not have to open the detail screen for it. You get the same menu with a right click, the menu key of the
  // keyboard or the remote control, and on a TV by holding OK down (public/tv.js then sends "contextmenu").
  const QM = { el: null, item: null, view: 'main', busy: false, confirm: null, lists: null, at: 0, token: 0, blockClick: 0 };
  const PRESS_MS = 500; // this is how long "long press" takes
  const PRESS_SLOP = 10; // if your finger moves more than this (px), you are scrolling and it is not a press

  // The same rule as on the server (isProcessed in server.js): what has been processed no longer belongs to Discover.
  const isProcessedState = (s) => s.status !== 'unseen' || s.wanted || s.watchlist || s.lists > 0
    || s.in_plex || s.in_jellyfin || s.in_kodi || s.in_files || !!s.arr;

  // Does this title still belong in the view you are in after a change? If not, the card disappears (with Undo it comes back), just like
  // when you reload the page.
  function quickShown(state, item) {
    const v = S.view;
    if (v === 'discover') {
      if (S.q) return true;
      return !state.dismissed && !isProcessedState(state);
    }
    if (v === 'mine') {
      switch (S.mine) {
        case 'watchlist': return !!state.watchlist;
        case 'in-progress': return state.status === 'partial';
        case 'requested': {
          const { seen } = S.filters.wanted;
          return !!state.wanted && (!seen || (seen === 'no') === (state.status !== 'seen'));
        }
        case 'watched': return state.status === 'seen';
        case 'not-interested': return !!state.dismissed;
        default: { // library: what you have at home, with the filter "Still to watch" and the source
          const f = S.filters.library;
          if (!(state.in_plex || state.in_jellyfin || state.in_kodi || state.in_files || (state.arr && !state.wanted))) return false;
          // The same rule as on the server: still to watch = nothing watched, or a series of which you watched part.
          if (f.status === 'unseen' && state.status !== 'unseen' && !(state.status === 'partial' && item.type === 'tv')) return false;
          return !f.source || !!state[`in_${f.source}`];
        }
      }
    }
    const f = v === 'lists' ? S.filters[`list:${S.listId}`] : null;
    return !f?.status || f.status === state.status;
  }

  // Puts the new state of a title in all cards of that title on the screen. hide: true or false forces hiding or showing.
  function quickApply(item, state, hide) {
    item.state = state;
    const cards = Array.from(document.querySelectorAll('#content button.card'))
      .filter((b) => b.dataset.type === item.type && b.dataset.id === String(item.tmdb_id));
    const shown = hide == null ? quickShown(state, item) : !hide;
    for (const b of cards) {
      const it = CARD_ITEMS.get(b) || item;
      it.state = state;
      const nb = card(it);
      b.replaceWith(nb);
      (nb.closest('.cwrap') || nb).hidden = !shown;
    }
    if (S.view === 'mine') refreshCounts(); // the counts at the buttons are right after every change
  }

  // A position or "watched" that was saved outside the screen of the title (VLC, "Finished watching?", something that you watched in another
  // app): the cards on the screen follow at once. A title from Discover that you started goes to In progress and leaves the list, just like
  // after a reload. If the title itself is open, it shows the new state too and the list under it is drawn again when you close it.
  function stateSeen(type, tmdbId, state) {
    if (!state) return;
    quickApply({ type, tmdb_id: Number(tmdbId) }, state);
    if (isOpen() && T.type === type && Number(T.id) === Number(tmdbId) && T.data) {
      T.data.state = state;
      S.dirty = true;
      renderDrawer();
    }
  }

  // Asks the server again for the titles that are on the screen (and the one that is open) and changes the ones that are different now. Used
  // when the page comes back to the front: you may have watched something meanwhile, and the player or Kodi, Plex or Jellyfin passed on where
  // you stopped. Nothing is touched while you are choosing titles or have a menu open.
  const REFRESH = { busy: false, at: 0 };
  async function refreshShown() {
    if (REFRESH.busy || S.loggedOut || !S.me || SEL.bar || QM.el || $('#dlg')) return;
    const cards = Array.from(document.querySelectorAll('#content button.card'));
    const seen = new Map();
    for (const b of cards) {
      const it = CARD_ITEMS.get(b);
      if (it && it.state && !seen.has(`${it.type}:${it.tmdb_id}`)) seen.set(`${it.type}:${it.tmdb_id}`, it);
    }
    if (isOpen() && T.data?.state && !seen.has(`${T.type}:${T.id}`)) seen.set(`${T.type}:${T.id}`, { type: T.type, tmdb_id: Number(T.id), state: T.data.state });
    if (!seen.size) return;
    REFRESH.busy = true;
    const view = S.view;
    try {
      const r = await api('/api/states', { items: Array.from(seen.values()).slice(0, 100).map((x) => ({ type: x.type, tmdb_id: x.tmdb_id })) });
      if (view !== S.view || SEL.bar || QM.el) return; // you went somewhere else meanwhile: the next view asks the server itself
      const focused = CARD_ITEMS.get(document.activeElement); // on a TV the focus must not get lost when that card is replaced
      let changed = false;
      for (const x of r.states) {
        const before = isOpen() && T.type === x.type && Number(T.id) === x.tmdb_id && T.data ? T.data.state : seen.get(`${x.type}:${x.tmdb_id}`)?.state;
        if (before && JSON.stringify(before) !== JSON.stringify(x.state)) {
          stateSeen(x.type, x.tmdb_id, x.state);
          changed = true;
        }
      }
      if (changed && focused && !isOpen()) quickFocusCard(focused);
    } catch { /* the next time */ } finally {
      REFRESH.busy = false;
      REFRESH.at = Date.now();
    }
  }

  // The focus back to the card (or, if that is now hidden, the nearest visible one).
  function quickFocusCard(item) {
    const b = Array.from(document.querySelectorAll('#content button.card'))
      .find((c) => c.dataset.type === item.type && c.dataset.id === String(item.tmdb_id));
    if (!b) return;
    const box = b.closest('.cwrap') || b;
    if (!box.hidden) return void b.focus({ preventScroll: true });
    for (const dir of ['nextElementSibling', 'previousElementSibling']) {
      for (let n = box[dir]; n; n = n[dir]) {
        const target = n.matches('button.card') ? n : n.querySelector?.('button.card');
        if (target && !n.hidden) return void target.focus({ preventScroll: true });
      }
    }
  }

  function quickStatus(item) {
    const st = item.state;
    const bits = [];
    if (st.status === 'seen') bits.push(item.type === 'tv' ? t('All watched') : t('Watched'));
    else if (st.status === 'partial') bits.push(item.type === 'tv' && st.total_episodes ? t('In progress: {done} of {total}', { done: st.watched_count, total: st.total_episodes }) : t('In progress'));
    if (st.watchlist) bits.push(t('On your watchlist'));
    if (st.wanted) bits.push(t('Requested'));
    if (st.dismissed) bits.push(t('Not interested'));
    if (st.lists) bits.push(tn(st.lists, 'In {n} list', 'In {n} lists'));
    return bits.join(' · ') || t('Nothing done with it yet');
  }

  // fromTouch: the finger is still on the screen. The menu then often appears exactly under that finger, so tapping on the menu only counts
  // once the finger has been lifted (QM.blockClick); otherwise releasing immediately chooses the first option.
  function openQuick(b, fromTouch) {
    const item = CARD_ITEMS.get(b);
    if (!item || QM.el || SEL.bar || isOpen()) return;
    Object.assign(QM, { item, view: 'main', busy: false, confirm: null, lists: null, at: Date.now(), token: QM.token + 1 });
    if (fromTouch) QM.blockClick = Date.now() + 5000;
    QM.el = h('div', { id: 'qmenu', class: 'qwrap' },
      h('div', { class: 'qscrim', onclick: () => { if (Date.now() >= QM.blockClick) closeQuick(); } }),
      h('div', { class: 'qmenu', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'qtitle' }));
    document.body.append(QM.el);
    $('#shell').inert = true;
    drawQuick();
    try { navigator.vibrate?.(12); } catch { /* no vibration possible */ }
  }

  function closeQuick() {
    if (!QM.el) return;
    const { item } = QM;
    QM.el.remove();
    QM.el = null;
    QM.token++;
    $('#shell').inert = false;
    quickFocusCard(item);
  }

  // Back from the list choice to the menu, and otherwise close the menu.
  function quickBack() {
    if (!QM.el) return;
    if (QM.view === 'lists') {
      QM.view = 'main';
      QM.token++;
      drawQuick('lists');
    } else {
      closeQuick();
    }
  }

  // Does one change, closes the menu and reports what happened, with Undo where that is safe. { call, undo, done }: call and undo return {
  // state }.
  async function quickAct({ call, undo, done }) {
    if (QM.busy) return;
    const item = QM.item;
    QM.busy = true;
    drawQuick();
    try {
      const res = await call();
      noteWriteback(res?.writeback);
      if (res?.state) quickApply(item, res.state);
      QM.busy = false;
      closeQuick();
      toast(res?.message || done, null, undo ? {
        label: t('Undo'),
        run: async () => {
          try {
            const r = await undo();
            noteWriteback(r?.writeback);
            if (r?.state) quickApply(item, r.state);
          } catch (e) {
            toast(e.message, 'error');
          }
        },
      } : null);
    } catch (e) {
      QM.busy = false;
      if (QM.el) drawQuick();
      toast(e.message, 'error');
    }
  }

  async function quickLists() {
    const item = QM.item;
    const token = ++QM.token;
    QM.view = 'lists';
    QM.lists = { loading: true };
    drawQuick();
    try {
      const r = await api(`/api/lists?type=${item.type}&tmdb_id=${item.tmdb_id}`);
      if (token !== QM.token) return;
      // Only lists you may add titles to (your own and add-together).
      QM.lists = { data: r.lists.filter((l) => l.can_edit) };
    } catch (e) {
      if (token !== QM.token) return;
      QM.lists = { error: e.message };
    }
    drawQuick();
  }

  async function quickToggleList(l) {
    if (QM.busy) return;
    const item = QM.item;
    const token = QM.token;
    const on = !l.has;
    QM.busy = true;
    drawQuick();
    try {
      const r = await api(`/api/lists/${l.id}/items`, { type: item.type, tmdb_id: item.tmdb_id, on });
      l.has = on;
      l.count = r.list.count;
      // If you remove it from the list you are looking at now, the card disappears.
      const here = S.view === 'lists' && String(S.listId) === String(l.id);
      quickApply(item, r.state, here && !on ? true : here && on ? false : undefined);
    } catch (e) {
      toast(e.message, 'error');
    }
    QM.busy = false;
    if (QM.el && token === QM.token) drawQuick();
  }

  // The options of the main menu, based on what has already been done with the title. The same rules as the buttons in the detail screen.
  function quickOptions() {
    const item = QM.item;
    const st = item.state;
    const tv = item.type === 'tv';
    const ref = { type: item.type, tmdb_id: item.tmdb_id };
    const arrName = tv ? 'Sonarr' : 'Radarr';
    const seen = st.status === 'seen';
    const partial = st.status === 'partial';
    const out = [];

    const mark = (watched) => () => api('/api/watched', { ...ref, watched });
    out.push({
      key: 'watched',
      icon: seen ? 'eyeoff' : 'eye',
      label: seen ? (tv ? t('Mark all as unwatched') : t('Mark as unwatched')) : (tv ? t('Mark all as watched') : t('Mark as watched')),
      // For a title you were already halfway through, undo wipes your progress. So confirm once more first, without undo.
      sure: partial,
      run: () => quickAct({
        call: mark(!seen),
        undo: partial ? null : mark(seen),
        done: seen ? t('{title} is marked as unwatched', { title: item.title }) : t('{title} is marked as watched', { title: item.title }),
      }),
    });

    const wl = !st.watchlist;
    out.push({
      key: 'watchlist',
      icon: 'bookmark',
      on: st.watchlist,
      label: st.watchlist ? t('Remove from your watchlist') : t('Add to your watchlist'),
      run: () => quickAct({
        call: () => api('/api/watchlist', { ...ref, on: wl }),
        // Putting it on the watchlist removes "not interested"; we put that back on undo.
        undo: async () => {
          let r = await api('/api/watchlist', { ...ref, on: !wl });
          if (wl && st.dismissed) r = await api('/api/dismiss', { ...ref, on: true });
          return r;
        },
        done: wl ? t('{title} is on your watchlist', { title: item.title }) : t('{title} is no longer on your watchlist', { title: item.title }),
      }),
    });

    out.push({
      key: 'lists',
      icon: 'list',
      label: t('Add to a list…'),
      hint: st.lists ? String(st.lists) : null,
      more: true,
      run: quickLists,
    });

    if (!tv && S.view === 'lists' && S.listId && Array.isArray(item.seen_by)) {
      out.push({
        key: 'together',
        icon: 'eye',
        label: t('Watched together'),
        run: () => quickAct({ call: () => api(`/api/lists/${S.listId}/together`, ref), done: t('Watched. The others are asked whether they watched it too.') }),
      });
    }

    if (st.dismissed || (!st.watchlist && st.status === 'unseen')) {
      const hide = !st.dismissed;
      out.push({
        key: 'dismiss',
        icon: hide ? 'close' : 'plus',
        label: hide ? t('Not interested (hide from Discover)') : t('Interested after all (back in Discover)'),
        run: () => quickAct({
          call: () => api('/api/dismiss', { ...ref, on: hide }),
          undo: async () => {
            let r = await api('/api/dismiss', { ...ref, on: !hide });
            if (hide && st.watchlist) r = await api('/api/watchlist', { ...ref, on: true });
            return r;
          },
          done: hide ? t('{title} is hidden from Discover', { title: item.title }) : t('{title} is back in Discover', { title: item.title }),
        }),
      });
    }

    if (S.cfg[tv ? 'sonarr' : 'radarr'] && S.me?.can_request && !st.arr) {
      out.push({
        key: 'add',
        icon: 'plus',
        label: t('Request in {arrName}', { arrName }),
        run: () => quickAct({ call: () => api('/api/add', ref), done: t('Added to {arrName} and to your watchlist', { arrName }) }),
      });
    }

    if (S.view === 'discover' && !S.q && !S.colId && !S.personId) {
      const lang = langKey(item);
      if (/^[a-z]{2}$/.test(lang || '') && lang !== 'en' && lang !== i18n.lang) { // hiding your own language or English: only under Settings
        const words = { language: langName(lang) };
        out.push({
          key: 'lang',
          icon: 'eyeoff',
          label: tv ? t('Hide all series in: {language}', words) : t('Hide all movies in: {language}', words),
          sure: true,
          run: () => quickAct({
            call: async () => { await saveLang(item.type, lang, true); renderView(); },
            undo: async () => { await saveLang(item.type, lang, false); renderView(); },
            done: tv ? t('Series in {language} are hidden from Discover', words) : t('Movies in {language} are hidden from Discover', words),
          }),
        });
      }
      out.push({
        key: 'select',
        icon: 'check',
        label: t('Select'),
        run: () => {
          closeQuick();
          startSelecting(Array.from(document.querySelectorAll('#content button.card')).find((c) => CARD_ITEMS.get(c) === item));
        },
      });
    }

    out.push({
      key: 'details',
      icon: 'chevron',
      label: t('Open details'),
      run: () => {
        closeQuick();
        navigateToTitle(item.type, item.tmdb_id);
      },
    });
    return out;
  }

  // Draws the menu again. The focus stays on the same button (focusKey, otherwise the first).
  function drawQuick(focusKey) {
    if (!QM.el) return;
    const sheet = QM.el.querySelector('.qmenu');
    const item = QM.item;
    const keep = focusKey || (sheet.contains(document.activeElement) ? document.activeElement.dataset.k : null);

    const opt = (o) => {
      const sure = o.sure && QM.confirm === o.key;
      return h('button', {
        class: `qopt${o.on ? ' on' : ''}${sure ? ' sure' : ''}`,
        type: 'button',
        'data-k': o.key,
        'aria-disabled': QM.busy ? 'true' : null,
        'aria-pressed': o.on == null ? null : String(!!o.on),
        onclick: () => {
          if (QM.busy || Date.now() < QM.blockClick) return;
          if (o.sure && QM.confirm !== o.key) {
            QM.confirm = o.key;
            return drawQuick(o.key);
          }
          o.run();
        },
      }, icon(o.icon, 20), h('span', { class: 'ql' }, sure ? t('Sure? {label}', { label: o.label }) : o.label),
      o.hint ? h('small', {}, o.hint) : null, o.more ? icon('chevron', 16) : null);
    };

    let body;
    if (QM.view === 'lists') {
      const L = QM.lists || {};
      const rows = L.loading ? [h('p', { class: 'note qnote', 'aria-busy': 'true' }, t('Fetching lists…'))]
        : L.error ? [h('p', { class: 'note warn qnote' }, L.error)]
          : !L.data.length ? [h('p', { class: 'note qnote' }, t("You don't have any lists to add things to yet. Create one under Lists."))]
            : L.data.map((l) => opt({
              key: `list-${l.id}`,
              icon: l.has ? 'check' : 'plus',
              on: l.has,
              label: l.mine ? l.name : t('{name} (from {owner})', { name: l.name, owner: l.owner.name }),
              hint: nf.format(l.count),
              run: () => quickToggleList(l),
            }));
      body = [opt({ key: 'back', icon: 'back', label: t('Back'), run: quickBack }), h('div', { class: 'qsep' }), ...rows];
    } else {
      body = quickOptions().map(opt);
    }

    const close = h('button', { class: 'qclose', type: 'button', 'data-k': 'close', 'aria-label': t('Close'), onclick: () => { if (Date.now() >= QM.blockClick) closeQuick(); } }, icon('close', 18));
    fill(sheet,
      h('div', { class: 'qhead' },
        h('span', { class: 'qthumb' }, thumbEl(imgUrl(item.poster, 'w92'))),
        h('div', { class: 'qinfo' },
          h('p', { class: 'qt', id: 'qtitle' }, item.title),
          h('p', { class: 'qs' }, `${TYPE_LABEL[item.type]}${item.year ? ` · ${item.year}` : ''}`),
          h('p', { class: 'qs' }, quickStatus(item))),
        close),
      h('div', { class: 'qbody' }, body));
    const target = (keep && sheet.querySelector(`[data-k="${keep}"]`)) || sheet.querySelector('.qopt');
    target?.focus({ preventScroll: true });
  }

  function wireQuick() {
    let hold = null; // the card that is being pressed now
    let start = null;
    let t1 = 0;
    let t2 = 0;
    let opened = false;
    const stop = () => {
      clearTimeout(t1);
      clearTimeout(t2);
      hold?.classList.remove('pressing');
      hold = null;
      start = null;
    };
    const cardAt = (el) => {
      const b = el?.closest?.('button.card');
      return b && CARD_ITEMS.has(b) ? b : null;
    };

    // Touch: only finger or pen. A mouse uses right click.
    document.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' || e.isPrimary === false) return;
      const b = cardAt(e.target);
      if (!b || QM.el || SEL.bar || isOpen()) return;
      stop();
      opened = false;
      hold = b;
      start = { x: e.clientX, y: e.clientY };
      t2 = setTimeout(() => b.classList.add('pressing'), 160);
      t1 = setTimeout(() => {
        if (hold !== b) return;
        opened = true;
        stop();
        openQuick(b, true);
      }, PRESS_MS);
    }, { passive: true });
    document.addEventListener('pointermove', (e) => {
      if (hold && start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > PRESS_SLOP) stop();
    }, { passive: true });
    for (const type of ['pointerup', 'pointercancel']) {
      document.addEventListener(type, () => {
        if (opened) QM.blockClick = Date.now() + 150;
        opened = false;
        stop();
      }, { passive: true });
    }

    // Right click, the menu key, and on a touch the device's own menu that we do not want to see.
    document.addEventListener('contextmenu', (e) => {
      const b = cardAt(e.target);
      if (!b) return;
      e.preventDefault();
      // If a finger is still on the screen, this is the long press itself: releasing must then not open anything.
      const touching = !!hold;
      if (touching) opened = true;
      stop();
      openQuick(b, touching);
    });

    // After the long press you let go: that must not open the card as well.
    document.addEventListener('click', (e) => {
      if (Date.now() < QM.blockClick && cardAt(e.target)) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
  }

  function empty(title, text) {
    return h('div', { class: 'empty' }, h('h2', {}, title), h('p', {}, text));
  }

  // Grid with "Load more". fetchPage(index) returns { items, hasMore, total? }.
  function pagedGrid(fetchPage, emptyNode, onTotal, makeCard = card) {
    const wrap = h('div');
    const grid = h('div', { class: 'grid' });
    const msg = h('p', { class: 'note' });
    const more = h('button', { class: 'btn more', type: 'button', hidden: true }, t('Load more'));
    wrap.append(grid, msg, more);
    let page = 0;
    let loading = false;

    async function next() {
      if (loading) return;
      loading = true;
      more.disabled = true;
      if (!page) msg.textContent = t('Loading…');
      try {
        const first = !page;
        let r = await fetchPage(page);
        // A page of which everything is left out (watched, hidden) while there is more: go on by itself, otherwise it looks like the end.
        for (let n = 0; !r.items.length && r.hasMore && n < 5; n++) r = await fetchPage(++page);
        msg.textContent = '';
        if (first && onTotal) onTotal(r.total ?? r.items.length);
        if (!grid.childElementCount) wrap.replaceChildren(...(r.items.length ? [grid, msg] : [emptyNode]), more);
        page++;
        append(grid, r.items.map((it) => makeCard(it)));
        more.hidden = !r.hasMore;
      } catch (e) {
        msg.textContent = '';
        wrap.append(h('div', { class: 'empty' },
          h('h2', {}, t('Loading failed')),
          h('p', {}, e.message),
          h('button', { class: 'btn', type: 'button', style: 'margin-top:12px', onclick: () => { wrap.replaceChildren(grid, msg, more); next(); } }, t('Try again'))));
      } finally {
        loading = false;
        more.disabled = false;
      }
    }
    more.addEventListener('click', next);
    next();
    return wrap;
  }

  /* ---- when an IPTV list is read: "07:00,19:00/67" (see src/schedule.js) ---- */

  // 1 = Monday ... 7 = Sunday, in the language of the app.
  const dayName = (d, style) => new Date(2024, 0, d).toLocaleDateString(i18n.locale, { weekday: style }); // 1 January 2024 was a Monday
  function scheduleText(v) {
    if (v === 'off') return t('only with the button');
    const [times, days] = String(v).split('/');
    const at = times.split(',').join(', ');
    return days ? t('{days} at {times}', { days: [...days].map((d) => dayName(Number(d), 'short')).join(', '), times: at }) : t('every day at {times}', { times: at });
  }

  // The field in which you choose those times. Its value is that text; with `standard` (the times from Settings) it can also be empty.
  function scheduleField(id, value, standard) {
    const box = h('div', { class: 'schedule' });
    const first = value || standard || '16:00';
    const [t0, d0] = first === 'off' ? ['16:00'] : first.split('/');
    const st = { mode: !value ? '' : value === 'off' ? 'off' : 'own', times: t0.split(','), days: new Set(d0 || '1234567') };
    const mode = h('select', { class: 'field', id },
      standard ? h('option', { value: '' }, t('As set on the server ({times})', { times: scheduleText(standard) })) : null,
      h('option', { value: 'own' }, t('At times of your choice')),
      h('option', { value: 'off' }, t('Only with the button')));
    mode.value = st.mode;
    mode.addEventListener('change', () => { st.mode = mode.value; draw(); });
    const rest = h('div', { class: 'schedrest' });
    const draw = () => {
      if (st.mode !== 'own') return void fill(rest);
      const days = h('div', { class: 'chips mini', role: 'group', 'aria-label': t('Days') });
      for (let d = 1; d <= 7; d++) {
        const k = String(d);
        days.append(h('button', { class: 'chip', type: 'button', 'aria-pressed': String(st.days.has(k)), 'aria-label': dayName(d, 'long'), onclick: () => {
          if (st.days.has(k) && st.days.size > 1) st.days.delete(k); // no day at all is what "Only with the button" is for
          else st.days.add(k);
          draw();
        } }, dayName(d, 'short')));
      }
      const times = st.times.map((v, i) => h('span', { class: 'schedtime' },
        h('input', { class: 'field', type: 'time', value: v, required: true, 'aria-label': t('Time {n}', { n: i + 1 }), onchange: (e) => { if (e.target.value) st.times[i] = e.target.value.slice(0, 5); } }),
        st.times.length > 1 ? h('button', { class: 'btn small', type: 'button', onclick: () => { st.times.splice(i, 1); draw(); } }, t('Remove')) : null));
      fill(rest, days, times, st.times.length < 4 ? h('button', { class: 'btn small', type: 'button', onclick: () => { st.times.push('07:00'); draw(); } }, t('Add a time')) : null);
    };
    draw();
    box.append(mode, rest);
    Object.defineProperty(box, 'value', { get: () => (st.mode !== 'own' ? st.mode : `${st.times.join(',')}/${[...st.days].sort().join('')}`) });
    return box;
  }

  function chipGroup(label, options, current, onPick, mini = false) {
    const group = h('div', { class: `chips${mini ? ' mini' : ''}`, role: 'group', 'aria-label': label });
    for (const [value, text] of options) {
      group.append(h('button', {
        class: 'chip',
        type: 'button',
        'aria-pressed': String(current === value),
        onclick: () => onPick(value),
      }, text));
    }
    return group;
  }

  /* ---- a sheet: slides up from the bottom on a phone, in the middle on a wide screen ---- */

  // draw(close) gives what is in it. Returns { redraw, close }. redraw keeps the focus on the same choice (data-k), for the arrows on a TV.
  let SHEET = null; // the one that is open
  function openSheet({ title, draw, onClose }) {
    if ($('#dlg')) return null;
    const opener = document.activeElement;
    const shell = $('#shell');
    const was = shell.inert; // from the detail screen the page behind it already is
    const head = h('div', { class: 'synchead' }, h('h2', { id: 'dlgt', class: 'qt' }, title),
      h('button', { class: 'qclose', type: 'button', 'aria-label': t('Close'), onclick: () => close() }, icon('close', 18)));
    const body = h('div', { class: 'sheetbody' });
    const wrap = h('div', { id: 'dlg', class: 'qwrap' },
      h('div', { class: 'qscrim', onclick: () => close() }),
      h('div', { class: 'qmenu sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dlgt' }, head, body));
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    function close() {
      document.removeEventListener('keydown', onKey, true);
      SHEET = null;
      wrap.remove();
      shell.inert = was;
      try { (opener?.isConnected ? opener : $('#content .fbtn-open'))?.focus?.({ preventScroll: true }); } catch { /* the button is gone */ }
      onClose?.();
    }
    function redraw() {
      const key = body.contains(document.activeElement) ? document.activeElement.dataset.k : null;
      fill(body, draw(close));
      if (key) [...body.querySelectorAll('[data-k]')].find((el) => el.dataset.k === key)?.focus({ preventScroll: true });
    }
    document.body.append(wrap);
    shell.inert = true;
    document.addEventListener('keydown', onKey, true);
    redraw();
    (body.querySelector('[aria-pressed="true"], button, input') || head.lastChild).focus({ preventScroll: true });
    SHEET = { redraw, close };
    return SHEET;
  }

  // A menu in a sheet: items = [{ label, icon, note, on, danger, run }] (empty ones are skipped). The menu closes before run.
  const openMenu = (title, items) => openSheet({
    title,
    draw: (close) => h('div', { class: 'qbody' }, items.filter(Boolean).map((x) => h('button', {
      class: `qopt${x.on ? ' on' : ''}`, type: 'button', disabled: x.disabled, 'aria-pressed': x.on == null ? null : String(x.on), onclick: () => { close(); x.run(); },
    }, icon(x.icon), h('span', { class: 'ql' }, x.label, x.note ? h('small', { class: 'qsub' }, x.note) : null)))),
  });

  // Every screen with choices has this one row: the button Filter with everything behind it, what is chosen (with a cross to take it off) and
  // the number of titles.
  // groups() = [{ label, options: [[value, text]], value, standard, set, pill }]. pill: a choice that always applies (the order), shown as text
  // instead of as a filter. note = an explanation at the bottom of the sheet. q = { value, set, text, label }: looking for a title or text.
  // more = () => something else that belongs in the sheet.
  function filterBar({ groups, note, q, more, onClose }) {
    const el = h('div', { class: 'toolbar' });
    const row = h('div', { class: 'fbar' });
    const chosen = h('div', { class: 'fchosen' });
    const count = h('span', { class: 'count' });
    let sheet = null;
    let shown = '';
    const textOf = (g) => g.options.find(([v]) => v === g.value)?.[1] || '';
    const active = () => groups().filter((g) => !g.pill && g.value !== g.standard);
    // A long row of choices starts with the first ones, and the one you chose.
    const unfolded = new Set();
    const folded = (g) => (!g.fold || unfolded.has(g.label) || g.options.length <= g.fold + 2 ? g.options : g.options.filter(([v], n) => n < g.fold || v === g.value));
    const change = (g, v) => { g.set(v); draw(); sheet?.redraw(); };
    // Searching is a filter like the others, so it is in the same place. The field itself stays while you type.
    let query = q?.value || '';
    const search = (v) => {
      query = v;
      q.set(v);
      draw();
      const clear = $('#dlg [data-k="clear"]');
      if (clear) clear.disabled = !active().length && !query;
    };
    const makeField = () => {
      const field = h('input', { class: 'field', type: 'search', id: 'f-q', autocomplete: 'off', maxlength: '100', placeholder: q.text || t('Filter by title'), value: query, enterkeyhint: 'search' });
      let timer;
      field.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => search(field.value.trim()), 250); });
      field.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !onTv()) { e.preventDefault(); clearTimeout(timer); search(field.value.trim()); sheet?.close(); } });
      return field;
    };
    const open = () => {
      let field = q ? makeField() : null;
      const extraPart = more?.();
      sheet = openSheet({
        title: t('Filter'),
        onClose: () => { sheet = null; onClose?.(); },
        draw: (close) => [
          groups().map((g) => h('div', { class: 'fgroup' }, h('p', {}, g.label), h('div', { class: 'fopts', role: 'group', 'aria-label': g.label },
            folded(g).map(([v, text, logo]) => h('button', { class: 'chip', type: 'button', 'data-k': `${g.label}:${v}`, 'aria-pressed': String(v === g.value), onclick: () => change(g, v) }, logo || null, text)),
            folded(g).length < g.options.length ? h('button', { class: 'chip', type: 'button', 'data-k': `${g.label}:more`, onclick: (e) => {
              const row2 = e.currentTarget.parentElement.getAttribute('aria-label');
              const at = folded(g).length;
              unfolded.add(g.label);
              sheet.redraw();
              [...document.querySelectorAll('#dlg .fopts')].find((x) => x.getAttribute('aria-label') === row2)?.children[at - 1]?.focus();
            } }, t('Show all {n}', { n: g.options.length - 1 })) : null))),
          field ? h('div', { class: 'fgroup' }, h('label', { for: 'f-q' }, q.label || t('Title')), field) : null,
          extraPart || null,
          note ? h('p', { class: 'note' }, note) : null,
          h('div', { class: 'dlgbtns' },
            h('button', { class: 'btn', type: 'button', 'data-k': 'clear', disabled: !active().length && !query, onclick: () => {
              for (const g of active()) g.set(g.standard);
              if (query) search('');
              if (q) field = makeField();
              draw();
              sheet.redraw();
            } }, t('Clear filters')),
            h('button', { class: 'btn primary fshow', type: 'button', 'data-k': 'show', onclick: close }, shown ? t('Show {titles}', { titles: shown }) : t('Done'))),
        ],
      });
    };
    const button = h('button', { class: 'btn small fbtn-open', type: 'button', 'aria-haspopup': 'dialog', onclick: open }, icon('filter', 16), t('Filter'));
    // Next to the button only what is chosen: how the list is ordered in plain text, and every filter with a cross to take it away.
    function draw() {
      const on = active();
      row.classList.toggle('has', on.length > 0 || !!query);
      const off = (text, run) => h('button', { class: 'chip fon', type: 'button', 'aria-pressed': 'true', 'aria-label': t('Remove filter {name}', { name: text }), onclick: () => { run(); button.focus({ preventScroll: true }); } }, text, icon('close', 12));
      fill(chosen,
        h('span', { class: groups().some((g) => g.pill && g.keep) ? 'fsum keep' : 'fsum' }, groups().filter((g) => g.pill).map(textOf).filter(Boolean).join(' · ')), // keep: also visible next to the chips on a phone
        on.map((g) => off(textOf(g), () => change(g, g.standard))),
        query ? off(`“${query}”`, () => search('')) : null);
    }
    draw();
    fill(row, button, chosen, count);
    fill(el, row);
    return {
      el,
      draw,
      setCount(text) {
        shown = text;
        count.textContent = text;
        const b = $('#dlg .fshow');
        if (b) b.textContent = text ? t('Show {titles}', { titles: text }) : t('Done');
      },
    };
  }

  /* --------------------------------- weergaven --------------------------------- */

  // A collection in the search results: poster, name and that it is a collection.
  const collectionLink = (c) => h('a', { class: 'colcard', href: `#discover/collection/${c.id}` },
    h('span', { class: 'qthumb' }, thumbEl(imgUrl(c.poster, 'w92'))),
    h('span', {}, h('b', {}, c.name), h('small', {}, t('Film collection'))), icon('chevron', 16));

  // An actor in the search results: photo, name and what they are known for.
  const personLink = (p) => h('a', { class: 'colcard', href: `#discover/person/${p.id}` },
    h('span', { class: 'qthumb' }, thumbEl(imgUrl(p.photo, 'w185'))),
    h('span', {}, h('b', {}, p.name), h('small', {}, p.known_for.join(', ') || t('Actor'))), icon('chevron', 16));

  const inHouse = (s) => s.in_plex || s.in_jellyfin || s.in_kodi || s.in_files;
  const seenOf = (parts) => t('{done} of {total} watched', { done: parts.filter((p) => p.state.status === 'seen').length, total: parts.length });

  // An actor: every film and series with them, with the role. Everything is already there, so the filters work without asking the server.
  function personView(id) {
    const root = h('section', { class: 'colview' });
    const back = h('a', { class: 'back', href: '#discover' }, t('← Discover'));
    fill(root, back, h('p', { class: 'note' }, t('Loading…')));
    const f = { type: '', sort: '', seen: '' };
    const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(i18n.locale, { day: 'numeric', month: 'long', year: 'numeric' });
    api(`/api/person/${id}`).then((p) => {
      const results = h('div');
      const draw = () => {
        const list = p.items.filter((x) => (!f.type || x.type === f.type) && (!f.seen || (f.seen === 'yes') === (x.state.status === 'seen')));
        if (f.sort === 'new') list.sort((a, b) => String(b.date || '9999').localeCompare(String(a.date || '9999')));
        if (f.sort === 'old') list.sort((a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999')));
        if (f.sort === 'rating') list.sort((a, b) => (b.rating || 0) - (a.rating || 0));
        bar.setCount(tn(list.length, '{n} title', '{n} titles'));
        fill(results, pagedGrid(async (i) => ({ items: list.slice(i * 48, (i + 1) * 48), hasMore: list.length > (i + 1) * 48 }), empty(t('Nothing found'), t('Choose another filter.'))));
      };
      const set = (key) => (v) => { f[key] = v; draw(); };
      const bar = filterBar({
        groups: () => [
          { label: t('Type'), options: [['', t('All')], ['movie', t('Movies')], ['tv', t('Series')]], value: f.type, standard: '', set: set('type') },
          { label: t('Status'), options: [['', t('All')], ['no', t('Still to watch')], ['yes', t('Watched')]], value: f.seen, standard: '', set: set('seen') },
          { label: t('Order'), options: [['', t('Best known')], ['new', t('Newest first')], ['old', t('Oldest first')], ['rating', t('Rating')]], value: f.sort, standard: '', set: set('sort'), pill: true },
        ],
      });
      const born = p.birthday ? [t('Born on {date}', { date: day(p.birthday) }), p.birthplace, p.deathday ? t('died on {date}', { date: day(p.deathday) }) : null].filter(Boolean).join(', ') : null;
      fill(root, back,
        h('div', { class: 'phead' }, p.photo ? img({ class: 'cphoto', src: imgUrl(p.photo, 'w185'), alt: '' }, () => h('span', { class: 'cphoto ph' }, p.name.slice(0, 1))) : h('span', { class: 'cphoto ph' }, p.name.slice(0, 1)),
          h('div', {}, h('h1', { class: 'h' }, p.name), h('p', { class: 'colsum' }, seenOf(p.items)), born ? h('p', { class: 'colsum' }, born) : null)),
        bar.el, results);
      draw();
    }, (e) => fill(root, back, empty(t('Loading failed'), e.message)));
    return root;
  }

  // All films of one collection (James Bond), in the order in which they came out.
  function collectionView(id) {
    const root = h('section', { class: 'colview' });
    const back = S.colFrom ? h('a', { class: 'back', href: S.colFrom }, t('← Watchlist')) : h('a', { class: 'back', href: '#discover' }, t('← Discover'));
    fill(root, back, h('p', { class: 'note' }, t('Loading…')));
    const load = async () => {
      let c;
      try {
        c = await api(`/api/collection/${id}`);
      } catch (e) {
        return void fill(root, back, empty(t('Loading failed'), e.message));
      }
      const home = c.parts.filter((p) => inHouse(p.state)).length;
      const asked = c.parts.filter((p) => !inHouse(p.state) && p.state.arr).length;
      const missing = (p) => !inHouse(p.state) && !p.state.arr;
      const send = async (e, action, parts, ask) => {
        const btn = e.currentTarget;
        if (!await askYesNo({ title: c.name, text: ask, yes: t('Yes'), no: t('No') })) return;
        btn.disabled = true;
        try {
          const r = await api(`/api/collection/${id}`, { action, ids: parts.map((p) => p.tmdb_id) });
          if (r.done.length) toast(action === 'request' ? tn(r.done.length, '{n} movie requested from Radarr', '{n} movies requested from Radarr') : tn(r.done.length, '{n} movie put on your watchlist', '{n} movies put on your watchlist'));
          if (r.failed.length) toast(tn(r.failed.length, '{n} title did not work: {message}', '{n} titles did not work: {message}', { message: `${r.failed[0].title}: ${r.failed[0].message}` }), 'error');
        } catch (err) {
          toast(err.message, 'error');
        }
        await load();
        root.querySelector('.colacts .btn:not(:disabled), button.card')?.focus({ preventScroll: true });
      };
      const all = c.parts.filter((p) => !p.state.watchlist);
      const gaps = all.filter(missing);
      const toAsk = S.cfg.radarr && S.me?.can_request ? c.parts.filter(missing) : [];
      const act = (name, label, action, parts, ask) => (parts.length
        ? h('button', { class: 'btn small', type: 'button', onclick: (e) => send(e, action, parts, ask) }, icon(name, 14), h('span', {}, label), h('small', {}, String(parts.length)))
        : null);
      const n = (parts) => tn(parts.length, '{n} movie', '{n} movies');
      fill(root, back,
        h('h1', { class: 'h' }, c.name),
        h('p', { class: 'colsum' }, [seenOf(c.parts), home ? t('{n} at home', { n: home }) : null, asked ? t('{n} requested', { n: asked }) : null].filter(Boolean).join(' · ')),
        c.overview ? h('p', { class: 'note' }, c.overview) : null,
        h('div', { class: 'colacts' },
          act('bookmark', t('All on my watchlist'), 'watchlist', all, t('This puts {movies} on your watchlist.', { movies: n(all) })),
          gaps.length < all.length ? act('bookmark', t('Only what is missing on my watchlist'), 'watchlist', gaps, t('This puts {movies} on your watchlist: the ones that are not at home and not requested.', { movies: n(gaps) })) : null,
          act('plus', t('Request what is missing from Radarr'), 'request', toAsk, t('This requests {movies} from Radarr. They are downloaded as soon as they are found, and they come on your watchlist.', { movies: n(toAsk) }))),
        h('div', { class: 'grid' }, c.parts.map((p) => card(p))));
    };
    load();
    return root;
  }

  // "What shall I watch?": one title at a time, large, with the next ones as cards below it. Type, genre and language are kept with your
  // account, so they are the same on the phone and the TV.
  function suggestView() {
    const root = h('div', { class: 'suggest' });
    const st = { type: '', genre: 'auto', lang: '', theme: '', ...(S.me?.suggest || {}) };
    const chips = h('div', { class: 'suggpick' });
    const why = h('p', { class: 'note' });
    const big = h('div');
    const rest = h('div');
    let genres = [];
    let items = [];
    let at = 0;
    let next = 1;
    let more = false;
    let seq = 0;
    let shownLater = 0;
    let wide = false; // "More" at the end: also the lesser-known titles (a lower score, fewer votes). Not kept: the next time it starts strict again.
    const SUGG_LATER = 12;

    const LANG_FIRST = ['nl', 'en', 'de', 'fr', 'es', 'it', 'da', 'sv', 'no', 'ko', 'ja'];
    const select = (id, label, options, value, set) => {
      const s = h('select', { class: 'field', id }, options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
      s.addEventListener('change', () => { set(s.value); save(); load(); });
      return h('label', { class: 'lbl', for: id }, label, s);
    };
    function drawChoices() {
      const langs = [...LANG_FIRST, ...LANGS.filter((c) => !LANG_FIRST.includes(c)).sort((a, b) => langName(a).localeCompare(langName(b)))];
      if (st.lang && !langs.includes(st.lang)) langs.push(st.lang);
      fill(chips,
        select('sg-type', t('Type'), [['', t('Movies and series')], ['movie', t('Movies')], ['tv', t('Series')]], st.type, (v) => { st.type = v; }),
        // A theme is the choice already, so "what I watch a lot" is not offered with one (the server leaves it out then as well).
        select('sg-theme', t('Theme'), [['', t('No theme')], ...THEMES], st.theme, (v) => { st.theme = v; drawChoices(); }),
        select('sg-genre', t('Genre'), [...(st.theme ? [] : [['auto', t('What I watch a lot')]]), ['', t('All genres')], ...genres.filter((g) => st.type !== 'tv' || g.tv || g.key === st.genre).map((g) => [g.key, g.name]).sort((a, b) => a[1].localeCompare(b[1], i18n.lang))], st.theme && st.genre === 'auto' ? '' : st.genre, (v) => { st.genre = v; }),
        select('sg-lang', t('Language it was made in'), [['', t('Every language')], ...langs.map((c) => [c, langName(c)])], st.lang, (v) => { st.lang = v; }));
    }
    const save = () => api('/api/me', { suggest: { type: st.type, genre: st.genre, lang: st.lang, theme: st.theme } }, 'PUT').then((me) => { S.me = me; }, () => {});

    async function fetchMore(my) {
      const p = new URLSearchParams({ type: st.type, genre: st.genre, lang: st.lang, theme: st.theme, page: next, ...(wide ? { wide: '1' } : {}) });
      const r = await api(`/api/suggest?${p}`);
      if (my !== seq) return false;
      const have = new Set(items.map((x) => `${x.type}:${x.tmdb_id}`));
      items.push(...r.results.filter((x) => !have.has(`${x.type}:${x.tmdb_id}`)));
      next = r.next;
      more = r.more;
      why.textContent = st.genre !== 'auto' || st.theme ? '' : r.because.length ? t('Because you often watch {genres}.', { genres: r.because.join(', ') }) : t('You have not watched much here yet, so these are well-liked titles. Choose a genre for something more to your taste.');
      why.hidden = !why.textContent;
      return true;
    }

    async function show(focus) {
      const my = seq;
      while (at + 1 + SUGG_LATER >= items.length && more) if (!(await fetchMore(my))) return; // also enough for the cards below it
      const x = items[at];
      if (!x) {
        return fill(big, empty(items.length ? t('Those were all of them') : t('No suggestion found'), t('Choose another genre, theme or language.')),
          items.length ? h('button', { class: 'btn', type: 'button', onclick: () => { at = 0; show(true); } }, t('Start again')) : null), fill(rest, widenBlock());
      }
      const leave = () => { S.kind = 'trending'; saveFilters(); renderView(); };
      const other = h('button', { class: 'btn', type: 'button', onclick: () => step() }, t('Something else'));
      fill(big, h('article', { class: 'suggcard' },
        // The cross leaves "What shall I watch?" and goes back to the lists of Discover.
        h('button', { class: 'qclose suggx', type: 'button', title: t('Close'), 'aria-label': t('Close'), onclick: leave }, icon('close', 18)),
        h('div', { class: 'frame' }, posterEl(x, 'w342')),
        h('div', { class: 'suggtext' },
          h('h2', {}, x.title),
          h('p', { class: 'meta' }, [TYPE_LABEL[x.type], x.year, x.rating ? t('score {n}', { n: x.rating.toLocaleString(i18n.locale) }) : null, x.lang ? langName(langKey(x)) : null].filter(Boolean).join(' · ')),
          x.overview ? h('p', { class: 'plot' }, x.overview) : null,
          h('div', { class: 'fbtn' },
            h('button', { class: 'btn primary', type: 'button', onclick: () => navigateToTitle(x.type, x.tmdb_id) }, t('Open details')),
            other,
            h('button', { class: 'btn suggclose', type: 'button', onclick: leave }, t('Close')), // the cross is for touch; on the TV this is where the arrow keys get to it
            h('button', { class: 'btn', type: 'button', onclick: async (e) => {
              e.currentTarget.disabled = true;
              try {
                await api('/api/dismiss', { type: x.type, tmdb_id: x.tmdb_id });
                items.splice(at, 1);
                show(true);
              } catch (err) { toast(err.message, 'error'); show(); }
            } }, t('Not interested'))))));
      shownLater = SUGG_LATER;
      drawRest();
      if (focus) other.focus({ preventScroll: true });
    }
    // At the end of what fits your choice: say so, and offer "More": the same choice with a lower score and fewer votes. Once that is done too,
    // that was really all.
    function widenBlock() {
      return h('div', { class: 'suggend' },
        h('p', { class: 'note' }, wide ? t('That was everything for this choice.') : t('That was everything that fits your choice well.')),
        wide ? null : h('button', { class: 'btn widen', type: 'button', onclick: async (e) => {
          const b = e.currentTarget;
          b.disabled = true;
          const my = seq;
          try {
            wide = true;
            next = 1;
            more = true;
            await show();
          } catch (err) {
            wide = false;
            if (my === seq) { b.disabled = false; toast(err.message, 'error'); }
          }
        } }, t('More')));
    }
    // The cards below the big one: twelve at a time, and "Load more" for the next twelve.
    function drawRest() {
      const later = items.slice(at + 1, at + 1 + shownLater);
      const end = !(items.length > at + 1 + shownLater || more);
      const moreBtn = !end
        ? h('button', { class: 'btn more', type: 'button', onclick: async (e) => {
          const b = e.currentTarget;
          b.disabled = true;
          const my = seq;
          try {
            shownLater += SUGG_LATER;
            while (at + 1 + shownLater >= items.length && more) if (!(await fetchMore(my))) return;
            drawRest();
          } catch (err) { b.disabled = false; toast(err.message, 'error'); }
        } }, t('Load more')) : null;
      fill(rest, later.length ? [h('h2', { class: 'part-h' }, t('Also something for you')), h('div', { class: 'grid' }, later.map((it) => card(it))), moreBtn] : null, end ? widenBlock() : null);
    }
    const step = () => { at++; show(true).catch(failed); };
    const failed = (e) => fill(big, h('div', { class: 'empty' }, h('h2', {}, t('Loading failed')), h('p', {}, e.message),
      h('button', { class: 'btn', type: 'button', style: 'margin-top:12px', onclick: load }, t('Try again'))));

    async function load() {
      seq++;
      wide = false;
      items = [];
      at = 0;
      next = 1;
      more = true;
      why.hidden = true;
      fill(rest);
      fill(big, h('p', { class: 'note' }, t('Loading…')));
      try {
        await show();
      } catch (e) { failed(e); }
    }

    root.append(h('h1', { class: 'h' }, t('What shall I watch?')), chips, why, big, rest);
    drawChoices();
    api('/api/suggest/genres').then((r) => { genres = r.genres; drawChoices(); }, () => {});
    load();
    return root;
  }

  function discoverView() {
    if (S.colId) return collectionView(S.colId);
    if (S.personId) return personView(S.personId);
    const root = h('section');
    if (S.q) {
      let type = '';
      const cols = h('div', { class: 'colcards' });
      const none = empty(t('Nothing found'), t('Try another spelling or the original title.'));
      root.append(h('h1', { class: 'h' }, t('Results for “{q}”', { q: S.q })));
      const found = h('div');
      const bar = filterBar({ groups: () => [{ label: t('Type'), options: [['', t('All')], ['movie', t('Movies')], ['tv', t('Series')]], value: type, standard: '', set: (v) => { type = v; show(); } }] });
      const show = () => fill(found, pagedGrid(
        async (i) => {
          const r = await api(`/api/search?q=${encodeURIComponent(S.q)}&page=${i + 1}`);
          if (!i) {
            fill(cols, (r.people || []).map(personLink), (r.collections || []).map(collectionLink));
            if (r.people?.length) fill(none, h('p', {}, t('No movie or series with this name. Choose an actor above.')));
          }
          return { items: r.results.filter((x) => !type || x.type === type), hasMore: r.page < r.total_pages };
        },
        none,
      ));
      root.append(bar.el, cols, found);
      show();
      return root;
    }
    const kinds = [['trending', t('Trending this week')], ['movies', t('Popular movies')], ['tv', t('Popular series')], ['new', t('New on streaming')], ['theme', t('Themes')], ['suggest', t('What shall I watch?')]];
    if (!kinds.some(([k]) => k === S.kind)) S.kind = 'trending';
    const hint = h('p', { class: 'note' });
    const pick = (key) => (v) => { S[key] = v; saveFilters(); renderView(); };
    let langs = null; // languages were changed: save them and look again when the sheet closes
    const bar = filterBar({
      more: () => {
        const cur = hiddenLangs();
        const head = h('summary', {});
        const title = (n) => { head.textContent = n ? t('Hide languages ({n})', { n }) : t('Hide languages'); };
        title(new Set([...cur.movie, ...cur.tv]).size);
        langs = null;
        const box = langsBox((n) => { langs = box; title(n); });
        return h('details', { class: 'fmore' }, head,
          h('p', { class: 'note' }, t('Tap every language you do not want to see in Discover, also at the streaming services. Searching still finds everything. This applies to you, on all your devices.')), box.el);
      },
      onClose: () => { langs?.flush().then(() => renderView()); },
      groups: () => [
        { label: t('Show'), options: kinds, value: S.kind, standard: 'trending', set: pick('kind'), pill: true },
        ...(S.kind === 'theme' ? [
          { label: t('Theme'), fold: 8, options: THEMES, value: S.theme, standard: 'documentary', set: pick('theme'), pill: true, keep: true },
          { label: t('Type'), options: [['', t('Movies and series')], ['movie', t('Movies')], ['tv', t('Series')]], value: S.themeType, standard: '', set: pick('themeType') },
          ...(S.theme !== 'documentary' ? [{ label: t('Format'), options: [['', t('All')], ['1', t('Documentaries only')]], value: S.themeDoc, standard: '', set: pick('themeDoc') }] : []),
        ] : []),
        ...(S.kind === 'new' ? [{ label: t('Streaming service'), fold: 13, options: [['', t('Well-known services')], ...(S.services || []).map((x) => [x.key, x.name, serviceLogo(x)])], value: S.service, standard: '', set: pick('service') }] : []),
      ],
    });
    root.append(bar.el);
    if (S.kind === 'suggest') {
      root.append(suggestView());
      return root;
    }
    root.append(h('button', { class: 'suggbtn', type: 'button', onclick: () => pick('kind')('suggest') }, icon('spark', 20),
      h('span', {}, h('b', {}, t('What shall I watch?')), h('small', {}, t('A suggestion by genre, theme and language')))));
    if (S.kind === 'new') {
      root.append(hint);
      if (!S.services) {
        api('/api/discover/services').then((r) => {
          S.services = r.services;
          if (S.service && !r.services.some((x) => x.key === S.service)) { S.service = ''; renderView(); } else bar.draw();
          SHEET?.redraw();
        }, () => {});
      }
    }
    // The server skips watched, requested and hidden titles and says at which TMDB page it continues next time.
    let cursor = 1;
    const have = new Set(); // what is popular moves while you look: the same title can come by on the next page
    root.append(pagedGrid(
      async () => {
        const r = await api(`/api/discover?kind=${S.kind}&page=${cursor}${S.kind === 'new' ? `&service=${encodeURIComponent(S.service)}` : ''}${S.kind === 'theme' ? `&theme=${S.theme}&type=${S.themeType}&doc=${S.themeDoc}` : ''}`);
        if (S.kind === 'new' && cursor === 1) {
          hint.textContent = r.exact ? t('First what the services added last, also new seasons. After that the newest titles that they have.')
            : t('The newest titles that these services have, by the date they came out. With a key for Streaming links (Settings, Connections) you see what was really added.');
        }
        cursor = r.next ?? cursor + 1;
        const items = r.results.filter((x) => !have.has(`${x.type}:${x.tmdb_id}`));
        for (const x of items) have.add(`${x.type}:${x.tmdb_id}`);
        return { items, hasMore: !!r.more };
      },
      empty(t('Nothing new to see'), t('What is already handled is left out by {app}: what is in your library, with Radarr or Sonarr, on your watchlist or in a list of your own, and what you watched, started or hid (you can find those under Watchlist). Search for a title to find something anyway. If this stays empty, check your TMDB key under Settings, Connections.')),
      null,
      (it) => dismissCard(it, false),
    ));
    return root;
  }

  /* --------------------------------- Watchlist: the default lists --------------------------------- */

  // Each list answers one question, so they no longer show the same with another filter:
  //   Watchlist = what I want to watch (what you put on it yourself and did not watch afterwards), In progress = what I am in the middle
  //   of,
  //   Library = what I have at home (Plex, Jellyfin, Kodi, Radarr, Sonarr), Requested = requested at Radarr or Sonarr and not in yet,
  //   Watched = what I watched, Not interested = what I hid. Lists of your own are separate under Lists.
  function mineView() {
    const [id, , key] = MINE.find((m) => m[0] === S.mine) || MINE[0];
    const root = h('section');
    const nav = h('nav', { class: 'subnav mine', 'aria-label': t('Personal lists') });
    const drawNav = () => fill(nav, MINE.map(([sid, label, , ckey]) => h('a', { href: `#mine/${sid}`, 'aria-current': sid === id ? 'page' : null },
      label, S.counts && S.counts[ckey] != null ? h('small', {}, nf.format(S.counts[ckey])) : null)));
    drawNav();
    S.drawMine = () => { if (nav.isConnected) drawNav(); };
    refreshCounts();

    let body;
    if (key === 'dismissed') body = dismissedView(MINE_HINTS[id]);
    else if (key === 'seen') body = seenView(MINE_HINTS[id]);
    else body = libraryView(key, { note: MINE_HINTS[id] });
    // The buttons are the second row of tabs under the main tabs (renderView hangs them there), the explanation is in the sheet with the filters.
    root.subnav = nav;
    root.append(body);
    return root;
  }

  // A line of explanation for each list: what is here, and why it is here.
  const MINE_HINTS = {
    watchlist: t("What you want to watch. A title drops off as soon as you've watched it (you'll find it under Watched). What you request is added here too."),
    'in-progress': t("Movies and series you've started, so you can keep watching."),
    library: t('What you have at home: in Plex, Jellyfin or Kodi, or already in with Radarr or Sonarr.'),
    requested: t("Requested from Radarr or Sonarr and not in yet: it's being downloaded. As soon as it's in, it shows up in the Library."),
    watched: t("What you've watched."),
    'not-interested': t('Titles you hid in Discover. Use the plus to put them back.'),
  };

  // Fetches the counts again and redraws the buttons if they changed. After every change to a title.
  async function refreshCounts() {
    try {
      const c = await api('/api/library/counts');
      if (JSON.stringify(c) === JSON.stringify(S.counts)) return;
      S.counts = c;
      S.drawMine?.();
    } catch { /* the counts are a convenience */ }
  }

  // Titles you are not interested in: the plus puts them back in Discover.
  function dismissedView(note) {
    const f = S.filters.dismissed;
    const root = h('section');
    const results = h('div');
    const load = () => {
      saveFilters();
      fill(results, pagedGrid(
        async (i) => {
          const r = await api(`/api/discover?kind=dismissed&offset=${i * 60}${f.type ? `&type=${f.type}` : ''}`);
          return { items: r.results, hasMore: r.results.length >= 60 };
        },
        f.type ? empty(t('No titles with these filters'), t('Remove a filter to see more.'))
          : empty(t('Nothing hidden'), t("Titles you're not interested in are listed here. Use the plus to put them back in Discover.")),
        null,
        (it) => dismissCard(it, true),
      ));
    };
    const bar = filterBar({ note, groups: () => [{ label: t('Type'), options: [['', t('All')], ['movie', t('Movies')], ['tv', t('Series')]], value: f.type, standard: '', set: (v) => { f.type = v; load(); } }] });
    root.append(bar.el, results);
    load();
    return root;
  }

  // Watched: the titles you watched, or the timeline per day (the former History).
  function seenView(note) {
    const root = h('section');
    const modes = [['titles', t('Titles')], ['days', t('By day')]];
    const groups = [{ label: t('View'), options: modes, value: S.seenMode, standard: 'titles', set: (v) => { S.seenMode = v; saveFilters(); SHEET?.close(); renderView(); } }];
    if (S.seenMode === 'days') root.append(filterBar({ groups: () => groups, note }).el, historyView());
    else root.append(libraryView('seen', { groups, note }));
    return root;
  }

  // x (only for a list of your own): { listId, filters, header, sortOptions, makeCard, onList, emptyNode }. For every list: groups (more choices for the sheet) and note.
  function libraryView(list, x = {}) {
    const f = x.filters || S.filters[list];
    const root = h('section');
    const results = h('div');

    const load = () => {
      saveFilters();
      const params = new URLSearchParams({ sort: f.sort, limit: '60' });
      if (!x.listId) params.set('list', list);
      if (f.type) params.set('type', f.type);
      // The default lists have no status filter (that is what the lists themselves are); only the library has "Still to watch".
      if (f.status && (x.listId || list === 'library')) params.set('status', f.status);
      if (f.source && list === 'library') params.set('source', f.source);
      if (f.seen && list === 'wanted') params.set('seen', f.seen);
      if (f.q) params.set('q', f.q);
      if (list === 'watchlist' && !f.apart) params.set('group', '1');
      bar.setCount('');
      results.replaceChildren(pagedGrid(
        async (i) => {
          params.set('offset', String(i * 60));
          const r = await api(`${x.listId ? `/api/lists/${x.listId}` : '/api/library'}?${params}`);
          if (r.list && x.onList) x.onList(r.list);
          return { items: r.items, total: r.titles ?? r.total, hasMore: r.offset + r.items.length < r.total };
        },
        x.listId
          ? ((f.type || f.status || f.q) ? empty(t('No titles with these filters'), t('Remove a filter to see more.')) : x.emptyNode)
          : (f.type || f.q || (list === 'library' && (f.status || f.source)) || (list === 'wanted' && f.seen))
            ? empty(t('No titles with these filters'), t('Remove a filter to see more.'))
            : list === 'watchlist'
              ? empty(t('Your watchlist is empty'), t("Press and hold a title (or open it) and choose “Add to your watchlist”. What you've watched drops off automatically."))
              : list === 'busy'
                ? empty(t("You're not watching anything right now"), t("Series you've partly watched and movies you started are listed here so you can keep watching."))
                : list === 'wanted'
                  ? empty(t('Nothing requested'), t("Titles you requested from Radarr or Sonarr that aren't in yet are listed here. As soon as they're in Plex, Jellyfin or Kodi, they move to the library."))
                  : list === 'seen'
                    ? empty(t('Nothing seen yet'), t('Whatever you watch, from any source, ends up here. Sync with Plex, Jellyfin or Kodi, or mark a title as watched yourself.'))
                    : empty(t('Your library is still empty'), t("The library is what you have at home: what's in Plex, Jellyfin, Kodi, Radarr or Sonarr. Enter those under Settings, Connections and choose Sync. Or search for a title in Discover.")),
        (n) => bar.setCount(tn(n, '{n} title', '{n} titles', { n: nf.format(n) })),
        x.makeCard || (list === 'watchlist' ? groupCard : undefined),
      ));
    };

    // Only the sources you have set up, and only if there is more than one.
    const sources = [['plex', 'Plex'], ['jellyfin', 'Jellyfin'], ['kodi', 'Kodi']].filter(([k]) => S.cfg?.[k]);
    if (S.cfg?.has_files) sources.push(['files', t('File server')]);
    if (!sources.some(([k]) => k === f.source)) f.source = '';
    if (list === 'library' && !['', 'unseen'].includes(f.status)) f.status = '';
    const sorts = x.sortOptions || [['recent', t('Last active')], ['added', t('Last added')], ['title', t('Title')], ['year', t('Year')], ['rating', t('Rating')]];
    const group = (label, key, options, more) => ({ label, options, value: f[key], standard: '', set: (v) => { f[key] = v; load(); }, ...more });
    // A list of your own filters on status. The default lists do not: each list is already a status itself. Only the library can still tell
    // apart what is still to watch, and by source.
    const bar = filterBar({
      note: x.note,
      q: { value: f.q, set: (v) => { f.q = v; load(); } },
      groups: () => [
        ...(x.groups || []),
        group(t('Type'), 'type', [['', t('All')], ['movie', t('Movies')], ['tv', t('Series')]]),
        x.listId ? group(t('Status'), 'status', [['', t('Any')], ['unseen', t('Unwatched')], ['partial', t('In progress')], ['seen', t('Watched')]]) : null,
        list === 'watchlist' ? group(t('Film collections'), 'apart', [['', t('Together')], ['1', t('Separately')]]) : null,
        list === 'wanted' ? group(t('Already watched?'), 'seen', [['', t('All')], ['no', t('Still to watch')], ['next', t('Watched, waiting for more')], ['over', t('Watched, and it has ended')]]) : null,
        list === 'library' ? group(t('Status'), 'status', [['', t('All')], ['unseen', t('Still to watch')]]) : null,
        list === 'library' && sources.length > 1 ? group(t('Source'), 'source', [['', t('All sources')], ...sources]) : null,
        group(t('Order'), 'sort', sorts, { pill: true }),
      ].filter(Boolean),
    });

    // Why is a title of my server not here? The administrator gets the way to the titles that were not recognised.
    const missing = h('p', { class: 'note', hidden: true });
    if (list === 'library' && !x.listId && S.me?.admin) {
      api('/api/unlinked').then((d) => {
        if (!d.items.length) return;
        fill(missing, `${tn(d.items.length, '{n} title on your servers was not recognised.', '{n} titles on your servers were not recognised.')} `, h('a', { href: '#settings/connections' }, t('Have a look')));
        missing.hidden = false;
      }).catch(() => {});
    }

    root.append(...[x.header, missing, bar.el, results].filter(Boolean));
    load();
    root.reload = load;
    return root;
  }

  /* --------------------------------- own lists --------------------------------- */

  // Name and description are free text. One form for creating and changing.
  function listForm(list, done, cancel) {
    const err = h('p', { class: 'formerr', role: 'alert' });
    const name = h('input', {
      class: 'field', id: 'l-name', value: list?.name || '', maxlength: '60', required: true, autocomplete: 'off',
      placeholder: t('For example Movie night or Watching with Anna'),
    });
    const desc = h('textarea', {
      class: 'field', id: 'l-desc', rows: '3', maxlength: '500', placeholder: t('What is the list for? (optional)'),
    }, list?.description || '');
    const submit = h('button', { class: 'btn primary', type: 'submit' }, list ? t('Save') : t('Create list'));
    const form = h('form', { class: 'uform lform', novalidate: true }, 
      h('label', { class: 'lbl', for: 'l-name' }, t('Name'), name),
      h('label', { class: 'lbl', for: 'l-desc' }, t('Description'), desc),
      err,
      h('div', { class: 'uact' }, submit, h('button', { class: 'btn', type: 'button', onclick: cancel }, t('Cancel'))));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (!name.value.trim()) { err.textContent = t('Give the list a name.'); name.focus(); return; }
      submit.disabled = true;
      try {
        const body = { name: name.value, description: desc.value };
        const r = list ? await api(`/api/lists/${list.id}`, body, 'PUT') : await api('/api/lists', body);
        done(r.list);
      } catch (e2) {
        err.textContent = e2.message;
        submit.disabled = false;
      }
    });
    queueMicrotask(() => name.focus());
    return form;
  }

  // One line under the name of a list: whose it is and what you may do with it, or how many people you share it with.
  function shareLine(l) {
    if (!l.mine) return h('span', { class: 'lshare' }, t('From {owner} · {rights}', { owner: l.owner.name, rights: l.can_edit ? t('add to it together') : t('view only') }));
    const bits = [];
    if (l.subscribed) bits.push(l.synced ? t('The same as at {name}', { name: l.subscribed.by || l.subscribed.host }) : t('From a link on {host}', { host: l.subscribed.host }));
    if (l.shared_count > 0) bits.push(tn(l.shared_count, 'Shared with {n} person', 'Shared with {n} people'));
    if (l.invites > 0) bits.push(tn(l.invites, '{n} person invited', '{n} people invited'));
    if (l.link) bits.push(t('Link to share'));
    return bits.length ? h('span', { class: 'lshare' }, bits.join(' · ')) : null;
  }

  // What still has to be approved in a list, as a filled label: stands out between the other lists.
  function waitPill(l) {
    if (l.suggestions > 0) return h('span', { class: 'waitpill' }, tn(l.suggestions, '{n} suggestion waiting', '{n} suggestions waiting'));
    if (l.subscribed?.pending > 0) return h('span', { class: 'waitpill' }, tn(l.subscribed.pending, '{n} update waiting', '{n} updates waiting'));
    return null;
  }

  // The suggestions for a list, right under its name: who suggests what, with Add and Decline. known = what we already have of it, so that
  // the box does not flash when the page is redrawn.
  function suggestionBox(list, known, changed) {
    const box = h('section', { class: 'pendbox', 'aria-label': t('Suggestions') });
    const err = h('p', { class: 'formerr', role: 'alert' });
    let busy = false;
    const decide = async (x, accept) => {
      if (busy) return;
      busy = true;
      err.textContent = '';
      try {
        const d = await api(`/api/lists/${list.id}/suggestions/${x.id}`, { accept });
        toast(accept ? t('{title} is now in the list', { title: x.title || '?' }) : t('Suggestion declined'));
        draw(d.suggestions);
        changed(d);
      } catch (e) {
        err.textContent = e.message;
      }
      busy = false;
    };
    function draw(suggestions) {
      box.hidden = !suggestions.length;
      fill(box,
        h('h2', { class: 'fh' }, tn(suggestions.length, '{n} suggestion is waiting for you', '{n} suggestions are waiting for you')),
        err,
        h('ul', { class: 'suggs' }, suggestions.map((x) => h('li', { class: 'sugg' },
          h('div', { class: 'sposter' }, x.poster ? img({ src: imgUrl(x.poster, 'w92'), alt: '', loading: 'lazy', decoding: 'async' }, () => h('span', { class: 'ph2' })) : h('span', { class: 'ph2' })),
          h('div', { class: 'sinfo' },
            h('b', {}, x.title || '?'),
            h('small', {}, [x.year, TYPE_LABEL[x.type], x.who ? t('suggested by {name}', { name: x.who }) : t('suggested by someone'), x.via === 'app' ? t('(from their own app)') : null].filter(Boolean).join(' · '))),
          h('div', { class: 'uact' },
            h('button', { class: 'btn small primary', type: 'button', onclick: () => decide(x, true) }, t('Add')),
            h('button', { class: 'btn small', type: 'button', onclick: () => decide(x, false) }, t('Decline')))))));
    }
    if (known) draw(known);
    else box.append(h('p', { class: 'note' }, t('Loading…')));
    api(`/api/lists/${list.id}/link`).then((d) => { if (!busy) { draw(d.suggestions); changed(d, true); } }).catch((e) => { box.append(err); err.textContent = e.message; });
    return box;
  }

  /* ---- inviting someone by name, with a link and a one-time code ---- */

  const dayText = (ms) => new Date(ms).toLocaleDateString(i18n.locale, { day: 'numeric', month: 'long' });

  // One of the two messages, ready to send. You can change the text first; "Share" opens the messengers of your phone.
  function messageBox(title, text, note) {
    const area = h('textarea', { class: 'field msgtext', rows: String(text.split('\n').length + 2), 'aria-label': title }, text);
    const wa = h('span', { class: 'lbtns' });
    const drawWa = () => fill(wa, sourceLink('WhatsApp', `https://wa.me/?text=${encodeURIComponent(area.value)}`, 'btn small'));
    area.addEventListener('input', drawWa);
    drawWa();
    const send = h('button', { class: 'btn small primary', type: 'button', onclick: async () => {
      if (typeof navigator.share === 'function') {
        try {
          return await navigator.share({ text: area.value });
        } catch (e) {
          if (e?.name === 'AbortError') return;
        }
      }
      toast((await copyText(area.value)) ? t('Copied. Paste it into a message.') : t("Copying doesn't work here. Select the text and copy it yourself."));
    } }, t('Share'));
    return h('div', { class: 'msgbox' }, h('h3', { class: 'fh' }, title), area, h('div', { class: 'uact' }, send, wa), note ? h('p', { class: 'note' }, note) : null);
  }

  const inviteText = (list, v, url) => [
    `🍿 *${t('Hi {name}, you are invited!', { name: v.name })}*`, '',
    t('{owner} shares the list {list} with you on {app}.', { owner: list.owner.name, list: `*${list.name}*` }), '',
    `🎬 ${t('See what is on it')}`,
    `💡 ${v.direct ? t('Add movies and series yourself') : t('Suggest movies and series yourself')}`, '',
    `👉 ${url}`, '',
    `🔐 ${t('You need a code. {owner} sends it to you separately.', { owner: list.owner.name })}`,
  ].join('\n');
  // Without the link and without the name of the list: whoever only sees this message can do nothing with it.
  const codeText = (made) => [
    `🔐 *${t('Your code for {app}')}*`, '', `*${made.code}*`, '',
    `⏳ ${t('Valid until {date}, for one device', { date: dayText(made.until) })}`,
    `🤫 ${t('For you only, do not pass it on')}`,
  ].join('\n');

  // Who is invited to a list: invite, send the link and the code, see who has access and take it away.
  function inviteEditor(list, changed, close) {
    const box = h('div', { class: 'sharebox' }, h('p', { class: 'note' }, t('Loading…')));
    const err = h('p', { class: 'formerr', role: 'alert' });
    let data = null;
    let made = null; // the code that was just made: the only moment that anyone can read it
    let showing = null; // the invitation whose link is being sent again

    const urlOf = (v) => `${data.base || location.origin}/s/${v.token}`;
    async function call(path, body, method) {
      err.textContent = '';
      try {
        const r = await api(`/api/lists/${list.id}/invites${path}`, body, method);
        data = r;
        made = r.made || null;
        showing = null;
        draw();
        changed(r);
        if (made) box.querySelector('.msgbox')?.scrollIntoView({ block: 'nearest' });
        return true;
      } catch (e) {
        err.textContent = e.message;
        return false;
      }
    }

    function row(v) {
      const state = v.server ? t('Own server') : v.browsers ? tn(v.browsers, '{n} device', '{n} devices') : t('Not opened yet');
      const bits = [state, v.last_seen ? t('last seen {date}', { date: dayText(v.last_seen) }) : null, v.code_until ? t('code valid until {date}', { date: dayText(v.code_until) }) : v.browsers || v.server ? null : t('the code is no longer valid')];
      const direct = h('input', { type: 'checkbox', id: `iv-${v.id}`, checked: v.direct, onchange: () => call(`/${v.id}`, { direct: direct.checked }, 'PUT') });
      return h('li', { class: 'sugg invite' },
        h('div', { class: 'sinfo' }, h('b', {}, v.name), h('small', {}, bits.filter(Boolean).join(' · '))),
        h('span', { class: 'check' }, direct, h('label', { for: `iv-${v.id}` }, t('Changes go straight into the list'))),
        h('div', { class: 'uact' },
          h('button', { class: 'btn small', type: 'button', onclick: () => { made = null; showing = showing === v.id ? null : v.id; draw(); } }, t('Invitation')),
          h('button', { class: 'btn small', type: 'button', onclick: async () => {
            if (v.code_until && !await askYesNo({ title: t('Make a new code?'), text: t('The code that {name} may already have stops working.', { name: v.name }), yes: t('New code'), no: t('Cancel') })) return;
            call(`/${v.id}/code`, {});
          } }, t('New code')),
          h('button', { class: 'btn small', type: 'button', onclick: async () => {
            if (await askYesNo({ title: t('Withdraw the access of {name}?', { name: v.name }), text: t('{name} can no longer open the list, on any device. What {name} added stays.', { name: v.name }), yes: t('Withdraw'), no: t('Cancel') })) call(`/${v.id}`, undefined, 'DELETE');
          } }, t('Withdraw'))),
        showing === v.id ? messageBox(t('The invitation'), inviteText(list, v, urlOf(v)), t('A new device needs a new code.')) : null);
    }

    function draw() {
      const name = h('input', { class: 'field', id: 'iv-name', maxlength: '40', autocomplete: 'off', placeholder: t('For example Anna') });
      const direct = h('input', { type: 'checkbox', id: 'iv-direct', checked: true });
      const go = h('button', { class: 'btn small primary', type: 'submit' }, t('Invite'));
      const form = h('form', { class: 'lform', novalidate: true },
        h('label', { class: 'lbl', for: 'iv-name' }, t('Who do you invite?'), name),
        h('span', { class: 'check' }, direct, h('label', { for: 'iv-direct' }, t('Changes go straight into the list'))),
        err,
        h('div', { class: 'uact' }, go, h('button', { class: 'btn small', type: 'button', onclick: close }, t('Close'))));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        go.disabled = true;
        if (!await call('', { name: name.value, direct: direct.checked })) go.disabled = false;
      });
      const who = made && data.invites.find((v) => v.id === made.id);
      const old = h('details', { class: 'oldlink', open: !!list.link }, h('summary', {}, t('Link without a code (only at home)')));
      const fillOld = () => { if (old.open && !old.querySelector('.sharebox')) old.append(linkEditor(list, changed, close)); };
      old.addEventListener('toggle', fillOld);
      fillOld();
      fill(box,
        h('p', { class: 'lead' }, t('Everyone you invite gets a link of their own and a one-time code. Without the code nobody sees anything, not even the name of the list.')),
        data.on_internet ? null : h('p', { class: 'note warn' }, t('Sharing over the internet is off, so the link only works where {app} itself can be reached.'), ' ',
          S.me?.admin ? h('a', { href: '#settings/connections' }, t('Switch it on')) : null),
        who ? h('div', { class: 'msgs' },
          who.opened_at ? null : messageBox(t('1. The invitation'), inviteText(list, who, urlOf(who))),
          messageBox(who.opened_at ? t('The new code') : t('2. The code'), codeText(made), t('Send the code another way than the invitation, for example by text message or phone. You see this code only now.'))) : null,
        data.invites.length ? h('ul', { class: 'suggs' }, data.invites.map(row)) : null,
        form, old);
    }
    api(`/api/lists/${list.id}/invites`).then((d) => { data = d; draw(); }).catch((e) => fill(box, h('p', { class: 'formerr' }, e.message), h('button', { class: 'btn small', type: 'button', onclick: close }, t('Close'))));
    return box;
  }

  // What the others watched of a title: "Watched by Anna", or how far they are in a series.
  function seenText(who) {
    const all = (who || []).filter((w) => w.status === 'seen').map((w) => w.name);
    const part = (who || []).filter((w) => w.status !== 'seen').map((w) => (w.season ? `${w.name}: ${epCode(w.season, w.episode || 1)}` : w.name));
    return [all.length ? t('Watched by {names}', { names: all.join(', ') }) : null, ...part].filter(Boolean).join(' · ');
  }

  const questionTitle = (q) => `${q.title}${q.season == null ? '' : q.episode == null ? ` · ${t('Season {n}', { n: q.season })}` : ` · ${epCode(q.season, q.episode)}`}`;

  // "Anna watched this. Did you too?" Only your own yes changes your watch status.
  function togetherBox(list, changed) {
    const box = h('section', { class: 'pendbox', hidden: true, 'aria-label': t('Watched together') });
    const draw = (questions) => {
      box.hidden = !questions.length;
      fill(box, h('h2', { class: 'fh' }, t('Did you watch this too?')),
        h('ul', { class: 'suggs' }, questions.map((q) => {
          const say = async (yes) => {
            for (const b of box.querySelectorAll('button')) b.disabled = true;
            try {
              const r = await api(`/api/lists/${list.id}/together/${q.id}`, { yes });
              noteWriteback(r.writeback);
              if (yes) toast(t('{title} is marked as watched', { title: questionTitle(q) }));
              draw(r.questions);
              if (yes) changed();
              inboxCheck();
            } catch (e) {
              for (const b of box.querySelectorAll('button')) b.disabled = false;
              toast(e.message, 'error');
            }
          };
          return h('li', { class: 'sugg' },
            h('div', { class: 'sposter' }, thumbEl(imgUrl(q.poster, 'w92'))),
            h('div', { class: 'sinfo' }, h('b', {}, questionTitle(q)), h('small', {}, t('Watched together, says {name}', { name: q.by }))),
            h('div', { class: 'uact' },
              h('button', { class: 'btn small primary', type: 'button', onclick: () => say(true) }, t('Yes, watched')),
              h('button', { class: 'btn small', type: 'button', onclick: () => say(false) }, t('No'))));
        })));
    };
    api(`/api/lists/${list.id}/together`).then((r) => draw(r.questions)).catch(() => {});
    return box;
  }

  // The link of a list: for sending through Signal, WhatsApp or another messenger. Whoever has it sees the list and may suggest titles;
  // the owner approves them here. Someone with an app of their own can add the list to it and then decides themselves what they take over.
  function linkEditor(list, changed, close) {
    const box = h('div', { class: 'sharebox' }, h('p', { class: 'note' }, t('Loading…')));
    const err = h('p', { class: 'formerr', role: 'alert' });
    let data = null;

    const urlOf = () => `${data.base || location.origin}/s/${data.link.token}`;
    const reload = (d) => { data = d; draw(); changed(d); };
    const call = async (path, body, method) => {
      err.textContent = '';
      try {
        reload(await api(`/api/lists/${list.id}/${path}`, body, method));
      } catch (e) {
        err.textContent = e.message;
      }
    };

    function draw() {
      if (!data.link) {
        return fill(box,
          h('p', { class: 'lead' }, t('Make a link that you send to someone through Signal, WhatsApp or another messenger. They see this list and can suggest titles; you decide what goes in. The link works for this list only and you can switch it off at any moment.')),
          err,
          h('div', { class: 'uact' },
            h('button', { class: 'btn small primary', type: 'button', onclick: () => call('link', {}) }, t('Make a link')),
            h('button', { class: 'btn small', type: 'button', onclick: close }, t('Close'))));
      }
      const field = h('input', { class: 'field', readonly: true, value: urlOf(), 'aria-label': t('Link'), onfocus: (e) => e.target.select() });
      const copy = h('button', { class: 'btn small primary', type: 'button', onclick: async () => toast((await copyText(urlOf())) ? t('Link copied') : t("Copying doesn't work here. Select the link and copy it yourself."), null) }, t('Copy link'));
      const send = navigator.share
        ? h('button', { class: 'btn small', type: 'button', onclick: () => navigator.share({ title: list.name, text: t('A list for you: {name}', { name: list.name }), url: urlOf() }).catch(() => {}) }, t('Send…'))
        : null;
      const local = !data.base && /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|.*\.local$)/.test(location.hostname);
      fill(box,
        h('p', { class: 'lead' }, t('Anyone who has this link sees this list and can suggest titles. Only send it to people you trust, and switch it off when you no longer need it.')),
        local ? h('p', { class: 'note warn' }, t('You opened {app} with an address on your own network. People elsewhere cannot reach that. Open {app} through your public address, or set PUBLIC_URL in .env.')) : null,
        h('div', { class: 'linkrow' }, field, copy, send),
        h('div', { class: 'uact' },
          h('button', { class: 'btn small', type: 'button', onclick: async () => {
            if (await askYesNo({ title: t('Make a new link?'), text: t('The old link stops working at once. Send the new link to the people who should keep access.'), yes: t('New link'), no: t('Cancel') })) call('link', { renew: true });
          } }, t('New link')),
          h('button', { class: 'btn small', type: 'button', onclick: async () => {
            if (await askYesNo({ title: t('Switch off the link?'), text: t('Nobody can use it any more, and suggestions that were waiting are gone.'), yes: t('Switch off'), no: t('Cancel') })) call('link', undefined, 'DELETE');
          } }, t('Switch off the link')),
          h('button', { class: 'btn small', type: 'button', onclick: close }, t('Close'))),
        err,
        h('p', { class: 'note' }, t('Suggestions appear at the top of this list, and as a number on the Lists tab.')));
    }
    api(`/api/lists/${list.id}/link`).then((d) => { data = d; draw(); }).catch((e) => fill(box, h('p', { class: 'formerr' }, e.message), h('button', { class: 'btn small', type: 'button', onclick: close }, t('Close'))));
    return box;
  }

  // A list that is the same here and on the server of someone else.
  function syncedBox(list, changed) {
    const sub = list.subscribed;
    const err = h('p', { class: 'formerr', role: 'alert' });
    const btn = h('button', { class: 'btn small', type: 'button', onclick: async () => {
      btn.disabled = true;
      try {
        const r = await api(`/api/lists/${list.id}/refresh`, {});
        if (r.checked && !r.checked.ok) err.textContent = r.checked.message;
        else changed();
      } catch (e) {
        err.textContent = e.message;
      }
      btn.disabled = false;
    } }, t('Check now'));
    const when = sub.checked_at ? new Date(sub.checked_at).toLocaleString(i18n.locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
    return h('div', { class: 'followbox' },
      h('p', { class: 'note' }, t('This list stays the same as the one of {name} ({host}). What you add or remove here also changes there, and the other way round.', { name: sub.by || '?', host: sub.host })),
      h('p', { class: `note${sub.ok === false ? ' warn' : ''}` }, [sub.status, when ? t('Checked {when}', { when }) : null].filter(Boolean).join(' · ')),
      err, h('div', { class: 'uact' }, btn));
  }

  // A list that follows a link: where it comes from, and what changed at the other side. Nothing changes here until you accept it.
  function followBox(list, changed) {
    const sub = list.subscribed;
    if (sub.synced) return syncedBox(list, changed);
    const box = h('div', { class: `followbox${sub.pending > 0 ? ' pendbox' : ''}` });
    const err = h('p', { class: 'formerr', role: 'alert' });
    let updates = [];
    const when = sub.checked_at ? new Date(sub.checked_at).toLocaleString(i18n.locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;

    async function act(action, ids) {
      err.textContent = '';
      try {
        const r = await api(`/api/lists/${list.id}/updates`, { action, ...(ids ? { ids } : {}) });
        updates = r.updates;
        changed();
      } catch (e) {
        err.textContent = e.message;
      }
    }
    async function check(btn) {
      btn.disabled = true;
      err.textContent = '';
      try {
        const r = await api(`/api/lists/${list.id}/refresh`, {});
        updates = r.updates;
        if (r.checked && !r.checked.ok) err.textContent = r.checked.message;
        changed();
      } catch (e) {
        err.textContent = e.message;
        btn.disabled = false;
      }
    }
    function draw() {
      const check1 = h('button', { class: 'btn small', type: 'button' }, t('Check now'));
      check1.addEventListener('click', () => check(check1));
      const rows = updates.map((u) => h('li', { class: 'sugg' },
        h('div', { class: 'sposter' }, u.poster ? img({ src: imgUrl(u.poster, 'w92'), alt: '', loading: 'lazy', decoding: 'async' }, () => h('span', { class: 'ph2' })) : h('span', { class: 'ph2' })),
        h('div', { class: 'sinfo' }, h('b', {}, u.title || '?'),
          h('small', {}, [u.year, u.op === 'add' ? t('added there') : t('removed there')].filter(Boolean).join(' · '))),
        h('div', { class: 'uact' },
          h('button', { class: 'btn small primary', type: 'button', onclick: () => act('accept', [u.id]) }, u.op === 'add' ? t('Add') : t('Remove')),
          h('button', { class: 'btn small', type: 'button', onclick: () => act('ignore', [u.id]) }, t('Ignore')))));
      fill(box,
        h('p', { class: 'note' }, t('This list follows a link on {host}{by}. Changes over there only arrive here once you accept them. {suggest}', {
          host: sub.host, by: sub.by ? ` (${sub.by})` : '',
          suggest: sub.can_suggest ? t('What you add here is suggested to them.') : '',
        })),
        h('p', { class: `note${sub.ok === false ? ' warn' : ''}` }, [rows.length ? null : sub.status, when ? t('Checked {when}', { when }) : null].filter(Boolean).join(' · ')),
        err,
        rows.length ? h('div', {}, h('h3', { class: 'fh' }, tn(rows.length, '{n} update waiting', '{n} updates waiting')),
          h('div', { class: 'uact' },
            h('button', { class: 'btn small primary', type: 'button', onclick: () => act('accept') }, t('Accept all')),
            h('button', { class: 'btn small', type: 'button', onclick: () => act('ignore') }, t('Ignore all'))),
          h('ul', { class: 'suggs' }, rows)) : null,
        h('div', { class: 'uact' }, check1));
    }
    const redraw = draw;
    api(`/api/lists/${list.id}/updates`).then((r) => { updates = r.updates; redraw(); }).catch(() => redraw());
    const oldChanged = changed;
    changed = () => { redraw(); oldChanged(); };
    draw();
    return box;
  }

  // Add a list from a link of someone else.
  function followForm(done, cancel) {
    const err = h('p', { class: 'formerr', role: 'alert' });
    const url = h('input', { class: 'field', id: 'f-url', type: 'url', placeholder: 'https://…/s/…', required: true, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' });
    const code = h('input', { class: 'field', id: 'f-code', maxlength: '20', placeholder: 'XXXX-XXXX', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'characters' });
    const go = h('button', { class: 'btn small primary', type: 'submit' }, t('Add list'));
    const form = h('form', { class: 'lform' },
      h('p', { class: 'lead' }, t('Paste the link that someone sent you, and the code that came with it. The list then stays the same on both sides. With a link without a code you get a copy, and changes over there only arrive once you accept them.')),
      h('label', { class: 'lbl', for: 'f-url' }, t('Link'), url),
      h('label', { class: 'lbl', for: 'f-code' }, t('Code'), code), err,
      h('div', { class: 'uact' }, go, h('button', { class: 'btn small', type: 'button', onclick: cancel }, t('Cancel'))));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      go.disabled = true;
      go.textContent = t('Fetching…');
      try {
        const r = await api('/api/lists/subscribe', { url: url.value.trim(), code: code.value.trim() });
        done(r.list);
      } catch (x) {
        err.textContent = x.message;
        go.disabled = false;
        go.textContent = t('Add list');
      }
    });
    queueMicrotask(() => url.focus());
    return form;
  }

  // The owner chooses whom they share a list with, and whether that person only looks or adds together.
  function shareEditor(list, saved, cancel) {
    const box = h('div', { class: 'sharebox' }, h('p', { class: 'note' }, t('Fetching people…')));
    const err = h('p', { class: 'formerr', role: 'alert' });
    api('/api/people').then(({ people }) => {
      const cur = new Map((list.shares || []).map((s) => [s.user_id, s.can_edit]));
      const rows = people.map((p) => {
        const on = h('input', { type: 'checkbox', id: `sh-${p.id}`, checked: cur.has(p.id) });
        const mode = h('select', { class: 'field mini', 'aria-label': t('Permissions for {name}', { name: p.name }), disabled: !cur.has(p.id) },
          h('option', { value: 'view', selected: !cur.get(p.id) }, t('View only')),
          h('option', { value: 'edit', selected: !!cur.get(p.id) }, t('Add together')));
        on.addEventListener('change', () => { mode.disabled = !on.checked; });
        return { id: p.id, on, mode, row: h('div', { class: 'prow' }, h('span', { class: 'check' }, on, h('label', { for: `sh-${p.id}` }, p.name)), mode) };
      });
      const save = h('button', { class: 'btn small primary', type: 'button' }, t('Save'));
      save.addEventListener('click', async () => {
        err.textContent = '';
        save.disabled = true;
        try {
          const shares = rows.filter((r) => r.on.checked).map((r) => ({ user_id: r.id, can_edit: r.mode.value === 'edit' }));
          const r = await api(`/api/lists/${list.id}/shares`, { shares }, 'PUT');
          saved(r.list, shares.length);
        } catch (e) {
          err.textContent = e.message;
          save.disabled = false;
        }
      });
      fill(box,
        h('p', { class: 'lead' }, t('Who may see this list? What someone has watched stays their own. Adding together means that person can add and remove titles.')),
        rows.length ? rows.map((r) => r.row) : h('p', { class: 'note' }, t('There are no other users yet. Ask the admin to create an account for someone.')),
        err,
        h('div', { class: 'uact' }, rows.length ? save : null, h('button', { class: 'btn small', type: 'button', onclick: cancel }, rows.length ? t('Cancel') : t('Close'))));
    }).catch((e) => fill(box, h('p', { class: 'formerr' }, e.message), h('button', { class: 'btn small', type: 'button', onclick: cancel }, t('Close'))));
    return box;
  }

  function listsView() {
    const root = h('section');
    const slot = h('div');
    const tiles = h('div', { class: 'ltiles' });
    const msg = h('p', { class: 'note' }, t('Loading…'));
    const newBtn = h('button', { class: 'btn small', type: 'button', onclick: () => showForm() }, icon('plus', 14), t('New list'));
    const followBtn = h('button', { class: 'btn small', type: 'button', onclick: () => showFollow() }, t('Add from a link'));
    root.append(h('div', { class: 'lhead' }, h('h1', { class: 'h' }, t('Lists')), h('span', { class: 'lbtns' }, followBtn, newBtn)), slot, msg, tiles);
    let lists = [];
    const f = S.filters.lists;
    const set = (key) => (v) => { f[key] = v; saveFilters(); draw(); };
    const bar = filterBar({
      groups: () => [
        { label: t('Whose'), options: [['', t('All')], ['mine', t('Mine')], ['others', t('Shared with me')]], value: f.whose, standard: '', set: set('whose') },
        { label: t('Order'), options: [['', t('Name')], ['count', t('Most titles')]], value: f.sort, standard: '', set: set('sort'), pill: true },
      ],
    });
    slot.after(bar.el);

    function showFollow() {
      newBtn.hidden = true;
      followBtn.hidden = true;
      const close = () => { slot.replaceChildren(); newBtn.hidden = false; followBtn.hidden = false; draw(); };
      slot.replaceChildren(followForm((l) => {
        toast(t('List “{name}” added', { name: l.name }));
        location.hash = `lists/${l.id}`;
      }, close));
    }

    function showForm() {
      newBtn.hidden = true;
      followBtn.hidden = true;
      slot.replaceChildren(listForm(null, (l) => {
        slot.replaceChildren();
        newBtn.hidden = false;
        followBtn.hidden = false;
        toast(t('List “{name}” created', { name: l.name }));
        load();
      }, () => { slot.replaceChildren(); newBtn.hidden = false; followBtn.hidden = false; draw(); }));
    }

    const tile = (l) => h('a', { class: 'ltile', href: `#lists/${l.id}` },
      h('div', { class: 'lcovers' }, [0, 1, 2].map((i) => (l.covers[i]
        ? img({ src: imgUrl(l.covers[i], 'w154'), alt: '', loading: 'lazy', decoding: 'async' }, () => h('span', { class: 'ph2' }))
        : h('span', { class: 'ph2' })))),
      h('div', { class: 'lbody' },
        h('b', { class: 'lname' }, l.name),
        h('span', { class: 'lcount' }, tn(l.count, '{n} title', '{n} titles', { n: nf.format(l.count) })),
        waitPill(l),
        shareLine(l),
        l.description ? h('span', { class: 'ldesc' }, l.description) : null));

    function draw() {
      msg.textContent = '';
      bar.el.hidden = !lists.length;
      bar.draw();
      if (!lists.length && !slot.firstChild) {
        tiles.replaceChildren(empty(t('No lists yet'), t('Make a list for a movie night, for example, or to watch with someone. Then open a movie or series and choose Lists to add it.')));
        return;
      }
      // With shared lists included, the two groups get a heading.
      const shown = f.sort === 'count' ? [...lists].sort((a, b) => b.count - a.count) : lists;
      const own = f.whose === 'others' ? [] : shown.filter((l) => l.mine);
      const others = f.whose === 'mine' ? [] : shown.filter((l) => !l.mine);
      bar.setCount(tn(own.length + others.length, '{n} list', '{n} lists'));
      if (f.whose === 'others' && !others.length) return void tiles.replaceChildren(empty(t('Nobody has shared a list with you'), t('Remove a filter to see more.')));
      if (f.whose === 'others') return void tiles.replaceChildren(...others.map(tile));
      if (!others.length) return void tiles.replaceChildren(...own.map(tile));
      tiles.replaceChildren(
        h('h2', { class: 'lsec' }, t('My lists')),
        ...(own.length ? own.map(tile) : [h('p', { class: 'note lfull' }, t("You don't have any lists of your own yet."))]),
        h('h2', { class: 'lsec' }, t('Shared with me')),
        ...others.map(tile));
    }

    async function load() {
      try {
        lists = (await api('/api/lists')).lists;
        draw();
      } catch (e) {
        msg.textContent = e.message;
      }
    }
    load();
    root.reload = load;
    return root;
  }

  // Removing a title from the list, with "Undo". perm = { canEdit, shared }: is filled as soon as the list has been loaded (the cards are
  // only made after that).
  function listCard(listId, perm) {
    return (item) => {
      const wrap = h('div', { class: 'cwrap' }, card(item));
      if (perm.shared && item.added_by) wrap.append(h('small', { class: 'cby' }, t('by {name}', { name: item.added_by })));
      const seen = seenText(item.seen_by);
      if (seen) wrap.append(h('small', { class: 'cby' }, icon('eye', 12), ' ', seen));
      if (!perm.canEdit) return wrap; // view only: no cross
      wrap.classList.add('hasx');
      const x = h('button', {
        class: 'xbtn', type: 'button', title: t('Remove from this list'), 'aria-label': t('Remove from this list: {title}', { title: item.title }),
        onclick: async () => {
          x.disabled = true;
          const send = (on) => api(`/api/lists/${listId}/items`, { type: item.type, tmdb_id: item.tmdb_id, on });
          try {
            await send(false);
          } catch (e) {
            x.disabled = false;
            return toast(e.message, 'error');
          }
          wrap.hidden = true;
          toast(t('{title} is no longer in this list', { title: item.title }), null, {
            label: t('Undo'),
            run: async () => {
              try {
                await send(true);
                wrap.hidden = false;
                x.disabled = false;
              } catch (e) {
                toast(e.message, 'error');
              }
            },
          });
        },
      }, icon('close', 14));
      wrap.append(x);
      return wrap;
    };
  }

  function listDetailView(id) {
    const key = `list:${id}`;
    const filters = (S.filters[key] ||= { type: '', status: '', sort: 'listed', q: '' });
    const header = h('div', { class: 'lhead lone' });
    const perm = { canEdit: true, shared: false };
    let sharing = false;
    let linking = false;
    let known = null; // the suggestions as we last saw them
    let greeted = false;

    function drawHeader(l) {
      const back = h('a', { class: 'back', href: '#lists' }, t('← All lists'));
      if (!l) return header.replaceChildren(back, h('h1', { class: 'h' }, t('List')));
      perm.canEdit = l.can_edit;
      perm.shared = l.names ?? (!l.mine || l.shared_count > 0);
      const by = shareLine(l);
      const linkBox = linking && l.mine && !l.subscribed ? inviteEditor(l, (d) => {
        if (d.suggestions) { l.link = !!d.link; l.suggestions = d.suggestions.length; known = d.suggestions; }
        if (d.invites) l.invites = d.invites.length;
        refreshCards();
        inboxCheck();
      }, () => { linking = false; drawHeader(l); }) : null;
      const followed = l.subscribed ? followBox(l, () => { refreshCards(); inboxCheck(); }) : null;
      const waiting = l.mine && !l.subscribed && l.suggestions > 0 ? suggestionBox(l, known, (d, first) => {
        known = d.suggestions;
        l.suggestions = d.suggestions.length;
        if (!first) { refreshCards(); inboxCheck(); }
      }) : null;
      const sharedBox = sharing ? shareEditor(l, (u, n) => {
        sharing = false;
        drawHeader(u);
        toast(n ? tn(n, 'Shared with {n} person', 'Shared with {n} people') : t('You no longer share this list with anyone'));
        refreshCards();
      }, () => { sharing = false; drawHeader(l); }) : null;

      // On the page itself only the thing you do most (Invite), the rest is behind the dots.
      const gone = async (path, method, body, text) => {
        try {
          await api(path, body, method);
          delete S.filters[key];
          toast(text);
          location.hash = 'lists';
        } catch (e) {
          toast(e.message, 'error');
        }
      };
      const link = l.mine && !l.subscribed ? h('button', { class: 'btn small', type: 'button', 'aria-expanded': String(linking), onclick: () => { linking = !linking; sharing = false; drawHeader(l); } }, icon('plus', 14), t('Invite')) : null;
      const menu = () => openMenu(l.name, [
        l.mine && { label: t('Share at home'), icon: 'home', note: t('With people who use this server too'), run: () => { sharing = true; linking = false; drawHeader(l); header.querySelector('.sharebox')?.scrollIntoView({ block: 'nearest' }); } },
        l.mine && { label: t('Edit name and description'), icon: 'edit', run: () => header.replaceChildren(back, listForm(l, (u) => { drawHeader(u); toast(t('Saved')); }, () => drawHeader(l))) },
        l.together && { label: t('The others see what I watched of this list'), icon: l.show_seen ? 'check' : 'eyeoff', on: l.show_seen, run: async () => {
          try {
            l.show_seen = (await api(`/api/lists/${l.id}/prefs`, { show_seen: !l.show_seen }, 'PUT')).show_seen;
            toast(l.show_seen ? t('The others see what you watched of this list') : t('The others no longer see what you watched of this list'));
          } catch (e) {
            toast(e.message, 'error');
          }
        } },
        l.mine && { label: t('Delete list'), icon: 'trash', run: async () => {
          if (await askYesNo({ title: t('Delete “{name}”?', { name: l.name }), text: t('The titles themselves remain.'), yes: t('Delete'), no: t('Cancel') })) gone(`/api/lists/${l.id}`, 'DELETE', undefined, t('List “{name}” deleted. The titles themselves remain.', { name: l.name }));
        } },
        !l.mine && { label: t('Leave list'), icon: 'close', run: async () => {
          if (await askYesNo({ title: t('Leave “{name}”?', { name: l.name }), text: t('{name} keeps the list.', { name: l.owner.name }), yes: t('Leave list'), no: t('Cancel') })) gone(`/api/lists/${l.id}/leave`, 'POST', {}, t('You no longer see “{name}”. {name2} keeps the list.', { name: l.name, name2: l.owner.name }));
        } },
      ]);
      const dots = h('button', { class: 'btn small dots', type: 'button', 'aria-label': t('More'), title: t('More'), 'aria-haspopup': 'dialog', onclick: menu }, icon('more', 18));
      fill(header, back,
        h('div', { class: 'lhtop' }, h('h1', { class: 'h' }, l.name), h('div', { class: 'lactions' }, link, dots)),
        by,
        l.description ? h('p', { class: 'ldescfull' }, l.description) : null,
        l.together ? togetherBox(l, () => refreshCards()) : null,
        waiting, l.subscribed?.pending > 0 ? followed : null, // what waits for you comes first
        sharedBox, linkBox, l.subscribed?.pending > 0 ? null : followed);
      // Looking at the list is enough to know who opened it: the notification is gone after this.
      if (l.invites > 0 && !greeted) {
        greeted = true;
        api(`/api/lists/${l.id}/opened`, {}).then(({ names }) => {
          if (!names.length) return;
          toast(t('{name} opened the list', { name: names.join(', ') }));
          inboxCheck();
        }).catch(() => {});
      }
    }
    drawHeader(null);

    // After sharing the cards have to be redrawn (the "by …" lines appear or disappear).
    let refreshCards = () => {};
    const view = libraryView('list', {
      listId: id,
      filters,
      header,
      onList: (l) => { if (!header.querySelector('form') && !header.querySelector('.sharebox')) drawHeader(l); else { perm.canEdit = l.can_edit; perm.shared = l.names ?? (!l.mine || l.shared_count > 0); } },
      sortOptions: [['listed', t('Last added to the list')], ['title', t('Title')], ['year', t('Year')], ['rating', t('Rating')]],
      makeCard: listCard(id, perm),
      emptyNode: empty(t('This list is still empty'), t('Open a movie or series and choose Lists to add it here.')),
    });
    refreshCards = () => { if (view.reload) view.reload(); };
    return view;
  }

  function dayLabel(day) {
    const [y, m, d] = day.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diff = Math.round((today - date) / 86400000);
    if (diff === 0) return t('Today');
    if (diff === 1) return t('Yesterday');
    return new Intl.DateTimeFormat(i18n.locale, {
      weekday: 'long', day: 'numeric', month: 'long', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
    }).format(date);
  }

  function historyDetail(e) {
    if (e.type === 'movie') return t('Movie');
    const code = (x) => `S${String(x.season).padStart(2, '0')}E${String(x.episode).padStart(2, '0')}`;
    if (e.count === 1) return t('Episode {code}', { code: code(e.from) });
    return t('{count} episodes, {from} to {to}', { count: nf.format(e.count), from: code(e.from), to: code(e.to) });
  }

  function historyView() {
    const root = h('section');
    const summary = h('p', { class: 'summary' });
    const list = h('div');
    const msg = h('p', { class: 'note' }, t('Loading…'));
    const more = h('button', { class: 'btn more', type: 'button', hidden: true }, t('Load more'));
    root.append(summary, list, msg, more);
    let offset = 0;
    let lastDay = null;
    const size = 60;

    async function next() {
      more.disabled = true;
      try {
        const r = await api(`/api/history?limit=${size}&offset=${offset}`);
        msg.textContent = '';
        if (!offset) {
          const s = r.stats;
          summary.textContent = s.movies || s.episodes
            ? t("You've watched {movies} and {episodes} of {shows}.", { movies: tn(s.movies, '{n} movie', '{n} movies', { n: nf.format(s.movies) }), episodes: tn(s.episodes, '{n} episode', '{n} episodes', { n: nf.format(s.episodes) }), shows: tn(s.shows, '{n} show', '{n} shows', { n: nf.format(s.shows) }) })
            : '';
          if (!r.items.length) {
            root.replaceChildren(empty(t('Nothing watched yet'), t('Sync with Plex or Jellyfin, or mark a title as watched.')));
            return;
          }
        }
        for (const e of r.items) {
          if (e.day !== lastDay) {
            lastDay = e.day;
            list.append(h('h2', { class: 'day' }, dayLabel(e.day)));
          }
          list.append(h('button', { class: 'entry', type: 'button', onclick: () => navigateToTitle(e.type, e.tmdb_id) },
            thumbEl(imgUrl(e.poster, 'w92')),
            h('span', {}, h('span', { class: 'n' }, e.title), h('span', { class: 'd' }, historyDetail(e))),
            h('time', {}, new Date(e.at).toLocaleTimeString(i18n.locale, { hour: '2-digit', minute: '2-digit' }))));
        }
        offset += r.items.length;
        more.hidden = r.items.length < size;
      } catch (e) {
        msg.textContent = e.message;
      } finally {
        more.disabled = false;
      }
    }
    more.addEventListener('click', next);
    next();
    return root;
  }

  /* --------------------------- streaming services and calendar --------------------------- */

  // The logo of a streaming service: from TMDB (logo), or its own icon that the server keeps (logo_url). Without one: its first letter.
  function serviceLogo(s) {
    const letter = () => h('span', { class: 'svcph', 'aria-hidden': 'true' }, s.name.slice(0, 1).toUpperCase());
    const src = s.logo ? imgUrl(s.logo, 'w45') : s.logo_url;
    return src ? img({ src, alt: '', loading: 'lazy', width: '20', height: '20' }, letter) : letter();
  }

  function serviceChip(s, withRegions = true) {
    const logo = serviceLogo(s);
    const regions = withRegions && s.regions?.length ? s.regions.map(regionShort).join(' · ') : null;
    return h('span', { class: 'svc', title: regions ? `${s.name}: ${s.regions.map((r) => regionName(r)).join(', ')}` : s.name },
      logo, h('span', {}, s.name), regions ? ' ' : null, regions ? h('small', {}, regions) : null);
  }

  function entryLabel(e) {
    if (e.kind === 'season') return t('Season {season} starts', { season: e.season });
    if (e.kind === 'episode') return t('Episode {code}', { code: epCode(e.season, e.episode) });
    const where = e.regions.map(regionShort).join(', ');
    return e.kind === 'cinema' ? t('In cinemas ({where})', { where }) : t('Movie digital release ({where})', { where });
  }

  function relRow(e) {
    return h('button', { class: 'rel', type: 'button', onclick: () => navigateToTitle(e.type, e.tmdb_id) },
      thumbEl(imgUrl(e.poster, 'w92')),
      h('span', { class: 'rbody' },
        h('span', { class: 'n' }, e.title),
        h('span', { class: 'd' }, entryLabel(e), e.networks?.length ? h('span', { class: 'net' }, t('Originally on: {networks}', { networks: e.networks.join(', ') })) : null),
        h('span', { class: 'svcs' },
          e.services.length ? e.services.map((s) => serviceChip(s)) : h('span', { class: 'none' }, t('No streaming service known yet')))));
  }

  function calLabel(day) {
    const [y, m, d] = day.split('-').map(Number);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diff = Math.round((new Date(y, m - 1, d) - today) / 86400000);
    if (diff === 0) return t('Today');
    if (diff === 1) return t('Tomorrow');
    if (diff === -1) return t('Yesterday');
    return niceDate(day).replace(/^./, (c) => c.toUpperCase());
  }

  function groupByDay(list) {
    const out = [];
    for (const e of list) {
      const last = out[out.length - 1];
      if (last && last.day === e.date) last.items.push(e);
      else out.push({ day: e.date, items: [e] });
    }
    return out;
  }

  function calendarView() {
    const c = S.cal;
    // The calendar of the house is for who may see it. Everybody else has one of their own lists, and nothing to choose.
    const house = !!S.me?.house_calendar;
    if (!house) c.scope = 'lists';
    const root = h('section');
    const list = h('div');
    let items = [];
    let seq = 0;

    const serviceNames = () => {
      const names = new Set();
      for (const e of items) for (const s of e.services) names.add(s.name);
      return [...names].sort((a, b) => a.localeCompare(b, i18n.lang));
    };

    const dayGroup = (g) => h('div', { class: 'dgroup' }, h('h2', { class: 'day' }, calLabel(g.day)), g.items.map(relRow));

    function drawList() {
      const shown = items
        .filter((e) => !c.service || e.services.some((s) => s.name === c.service))
        .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, i18n.lang));
      if (!shown.length) {
        fill(list, c.service
          ? empty(t('Nothing on this service'), t('Choose another service or “All services”.'))
          : c.scope === 'lists'
            ? empty(t('Nothing scheduled yet'), t('Here you see when something from your own lists comes out: your watchlist, your lists, lists shared with you and what you are in the middle of. Put a title on your watchlist and it shows up here by itself.'))
          : c.scope === 'mine'
            ? empty(t('Nothing scheduled yet'), t("New seasons, episodes and movies from your watchlist, from series you're watching and from what Sonarr or Radarr follows will show up here. Add a title to your watchlist, or choose “All in library”."))
            : empty(t('Nothing scheduled yet'), t("TMDB knows of no upcoming releases for your library. After a sync you'll see what's coming here.")));
        return;
      }
      const today = todayIso();
      const soon = shown.filter((e) => e.date >= today);
      const recent = shown.filter((e) => e.date < today);
      fill(list,
        soon.length ? groupByDay(soon).map(dayGroup) : h('p', { class: 'note' }, t('Nothing is scheduled for the coming time.')),
        recent.length ? h('h2', { class: 'part-h' }, t('Just released')) : null,
        groupByDay(recent).reverse().map(dayGroup),
        h('p', { class: 'credit' }, t('For series the date is the first broadcast. On a streaming service a new season may appear on a different day.')));
    }

    const bar = filterBar({
      groups: () => [
        ...(house ? [{ label: t('Whose'), options: [['mine', t('For me')], ['lists', t('Only my lists')], ['all', t('All in library')]], value: c.scope, standard: 'mine', set: (v) => { c.scope = v; c.service = ''; load(); }, pill: true }] : []),
        { label: t('Type'), options: [['', t('All')], ['movie', t('Movies')], ['tv', t('Series')]], value: c.type, standard: '', set: (v) => { c.type = v; load(); } },
        { label: t('Streaming service'), options: [['', t('All services')], ...serviceNames().map((n) => [n, n])], value: c.service, standard: '', set: (v) => { c.service = v; saveFilters(); drawList(); } },
      ],
    });

    async function load() {
      const my = ++seq;
      saveFilters();
      bar.draw();
      fill(list, h('p', { class: 'note' }, t('Loading…')));
      try {
        const p = new URLSearchParams({ scope: c.scope });
        if (c.type) p.set('type', c.type);
        const r = await api(`/api/calendar?${p}`);
        if (my !== seq) return;
        items = r.items;
        if (c.service && !serviceNames().includes(c.service)) c.service = '';
        bar.draw();
        SHEET?.redraw();
        drawList();
      } catch (e) {
        if (my !== seq) return;
        fill(list, h('div', { class: 'empty' }, h('h2', {}, t('Loading the calendar failed')), h('p', {}, e.message),
          h('button', { class: 'btn', type: 'button', style: 'margin-top:12px', onclick: load }, t('Try again'))));
      }
    }

    root.append(h('h1', { class: 'h' }, house ? t('Release calendar') : t('My calendar')),
      ...(house ? [] : [h('p', { class: 'note' }, t('When something from your lists comes out.'))]), bar.el, list);
    load();
    return root;
  }

  /* --------------------------------- settings --------------------------------- */

  const ST = {
    editing: null, jf: undefined, jfError: null, results: new Map(), codes: new Map(),
    srv: null, srvError: null, srvEditing: null, srvResults: new Map(),
  };

  // One Kodi: a name (what you choose it by under Watch), an address and a login. Kodi 2 and further are the same as the first one.
  function kodiService(id, i) {
    const P = id.toUpperCase();
    const first = i === 0;
    return {
      id, name: first ? 'Kodi' : `Kodi ${i + 1}`,
      what: first
        ? t('library, watch status and playing on the TV (Kodi central, via the web connection)')
        : t('another Kodi, for example on a tablet or a second TV: library, watch status and playing'),
      fields: [
        [`${P}_NAME`, { ph: t('For example Living room'), hint: t('The name you see under Watch, to choose where it plays. Empty = {name}.', { name: first ? 'Kodi' : `Kodi ${i + 1}` }) }],
        [`${P}_URL`, { ph: `http://192.168.2.${20 + i}:8080`, hint: t('The IP address and port of the device Kodi runs on, not localhost. Give that device a fixed IP address in your router.') }],
        [`${P}_USER`, { ph: 'kodi', hint: t('Empty = kodi. Only needed if you set a password in Kodi.') }],
        [`${P}_PASSWORD`, { ph: t('Password from Kodi'), hint: t('Leave empty if you have no password in Kodi. A password is wise: otherwise anyone on your network can control Kodi.') }],
      ],
      help: first
        ? [t('In Kodi, open Settings, Services, Control.'),
          t('Turn on “Allow remote control via HTTP”. The port is 8080 by default.'),
          t('Choose a username and password yourself and enter them here.'),
          t('Kodi remembers only one watch status. Under Users you choose whose it is; that person resumes via {app} where they left off.'),
          t('Is Kodi on more than one device? Set up each one as its own Kodi: the next one appears below as soon as this one is filled in. {app} then keeps what you watched on all of them equal, and under Watch you choose which Kodi plays.')]
        : [t('Set this Kodi up in the same way as the first one. A Kodi on a phone or tablet only answers while the Kodi app is open; {app} skips it while it is off and catches up at the next sync.')],
    };
  }

  // One Jellyfin: a name, an address and a key. Jellyfin 2 and further are the same as the first one; each server has its own users.
  function jellyfinService(id, i) {
    const P = id.toUpperCase();
    const first = i === 0;
    const plain = first ? 'Jellyfin' : `Jellyfin ${i + 1}`;
    return {
      id, name: plain,
      what: first
        ? t('library, watch status and resume points')
        : t('another Jellyfin, for example at your parents or in a holiday house: library, watch status and playing'),
      fields: [
        [`${P}_NAME`, { ph: t('For example Parents'), hint: t('The name you see in the library, under Watch and under Users. Empty = {name}.', { name: plain }) }],
        [`${P}_URL`, { ph: `http://192.168.2.${11 + i}:8096`, hint: t('Every service has its own IP address and port. Use the IP address, not localhost.') }],
        [`${P}_API_KEY`, { ph: t('API key'), hint: t('{app} uses this key to read and write for every user. Which Jellyfin user belongs to whom is set above, per person.') }],
        [`${P}_PUBLIC_URL`, { ph: t('Empty = same address'), hint: t('Only fill this in if your phone reaches Jellyfin at a different address than {app} does.') }],
      ],
      help: first
        ? [t('In Jellyfin, open the Dashboard and choose API Keys.'), t('Create a new key, give it a name such as {app} and copy it.'),
          t('Do you have more than one Jellyfin server? Set up each one as its own Jellyfin: the next one appears below as soon as this one is filled in. Every server has its own users, so under Users you choose per person who they are on each server.')]
        : [t('Set this Jellyfin up in the same way as the first one: Dashboard, API Keys, create a key for {app}.')],
    };
  }

  // The connections that are filled in under Settings. The names (TMDB_API_KEY and so on) are those of .env; labels and kind of field come
  // from the server.
  const SERVICES = [
    {
      id: 'tmdb', name: 'TMDB', what: t('search, details, streaming services and release dates'),
      fields: [
        ['TMDB_API_KEY', { ph: t('API Read Access Token or API Key') }],
        ['TMDB_LANGUAGE', { ph: i18n.lang === 'nl' ? 'nl-NL' : 'en-US', hint: t('The language of titles and descriptions, for example nl-NL or en-US.') }],
      ],
      help: [t('Create a free account at themoviedb.org and go to Settings, API.'),
        t('Copy the “API Read Access Token” (long text) or the “API Key” (short text). Both work.')],
    },
    {
      id: 'plex', name: 'Plex', what: t('library, watch status and resume points'),
      fields: [
        ['PLEX_URL', { ph: 'http://192.168.2.10:32400', hint: t('Every service has its own IP address and port. Use the IP address, not localhost.') }],
        ['PLEX_TOKEN', { ph: t('Token of the owner of the Plex server'), hint: t("This token also applies to the first user. Enter every other person's token above, under that person.") }],
        ['PLEX_PUBLIC_URL', { ph: t('Empty = same address'), hint: t('Only fill this in if your phone reaches Plex at a different address than {app} does (for the Watch button).') }],
      ],
      help: [t('Log in to Plex Web as the server owner and open a movie or episode.'),
        t('Choose ⋯ and then “Get Info”, then “View XML”.'),
        t('The address bar ends with X-Plex-Token=…. Everything after the = sign is the token.')],
    },
    ...JELLYFIN_IDS.map(jellyfinService),
    ...KODI_IDS.map(kodiService),
    {
      id: 'iptv', name: 'IPTV', what: t('movies and series from your provider, to play'),
      fields: [
        ['IPTV_URL', { ph: 'http://voorbeeld.nl:8080', hint: t("The address of your provider's server, including the port. Without a ? and whatever follows it: you enter your username and password separately below.") }],
        ['IPTV_USER', { ph: t("Your provider's username") }],
        ['IPTV_PASSWORD', { ph: t("Your provider's password"), hint: t("The password stays on {app}'s server. A player or Kodi only gets an address from {app}, never your provider's.") }],
        ['IPTV_REFRESH_AT', { soft: true, hint: t('Times are server time. The Sync button does not update IPTV: use the Update button here for that.') }],
        ['IPTV_MAX_STREAMS', { ph: '1', soft: true, hint: t("How many titles your subscription lets you watch at the same time. {app} then refuses a title while that many are playing through it, offers to stop the other one, and does not read the list while something is playing. Empty = one as soon as more people of the household use it, 0 = not watched. Only what plays through {app} is counted, not other apps.") }],
      ],
      help: [t('Your provider gives you an “Xtream” login: a server, a username and a password. If you only have an m3u link, they are in the link: the part after username= and password=.'),
        t('{app} reads the list of movies and series from your provider (no live TV) and shows on a title that it is available.'),
        t('Under Watch you can then play it on the TV (Kodi central, via the web connection) or on this device in a video player. {app} cannot see by itself what you watch from IPTV: it asks afterwards whether you finished it, or you mark a title as Watched yourself.'),
        t('If your provider only allows one connection at a time, close any other stream first before you start a new one.')],
    },
    {
      id: 'radarr', name: 'Radarr', what: t('add and follow movies'),
      fields: [
        ['RADARR_URL', { ph: 'http://192.168.2.10:7878', hint: t('Every service has its own IP address and port. Use the IP address, not localhost.') }],
        ['RADARR_API_KEY', { ph: t('API key') }],
        ['RADARR_QUALITY_PROFILE_ID', { ph: t('Empty = the first profile'), hint: t("A number. After Save and test you'll see which numbers Radarr knows.") }],
        ['RADARR_ROOT_FOLDER', { ph: t('Empty = the first folder, for example /movies') }],
      ],
      help: [t('Open Radarr and go to Settings, General.'), t('The API key is under Security.')],
    },
    {
      id: 'sonarr', name: 'Sonarr', what: t('add and follow series'),
      fields: [
        ['SONARR_URL', { ph: 'http://192.168.2.10:8989', hint: t('Every service has its own IP address and port. Use the IP address, not localhost.') }],
        ['SONARR_API_KEY', { ph: t('API key') }],
        ['SONARR_QUALITY_PROFILE_ID', { ph: t('Empty = the first profile'), hint: t("A number. After Save and test you'll see which numbers Sonarr knows.") }],
        ['SONARR_ROOT_FOLDER', { ph: t('Empty = the first folder, for example /tv') }],
      ],
      help: [t('Open Sonarr and go to Settings, General.'), t('The API key is under Security.')],
    },
    {
      id: 'streamlinks', name: t('Streaming links'), what: t('opens a streaming app right on the movie or episode (optional)'),
      fields: [
        ['STREAMLINKS_API_KEY', { ph: t('RapidAPI key'), hint: t("Without a key a streaming app opens on its home page. {app} only sends the title's TMDB number and the country to this service.") }],
      ],
      help: [t('Create a free account at rapidapi.com.'),
        t('Search for “Streaming Availability” (by Movie of the Night) and choose Subscribe on the free plan: 100 requests a day, no credit card needed.'),
        t('Under Endpoints, copy the value of X-RapidAPI-Key and paste it here. {app} remembers every answer for a day, so 100 a day is plenty.')],
    },
    {
      id: 'omdb', name: t('Ratings (OMDb)'), what: t('the IMDb, Rotten Tomatoes and Metacritic scores on a title (optional)'),
      fields: [
        ['OMDB_API_KEY', { ph: t('OMDb key'), hint: t("Without a key {app} only shows the TMDB score. {app} only sends the title's IMDb number to OMDb.") }],
      ],
      help: [t('Request a free key at omdbapi.com/apikey.aspx. Choose FREE: 1000 requests a day.'),
        t("OMDb emails you a key and an activation link. Click that link first, otherwise the key won't work."),
        t('Paste the key here. {app} remembers every answer for a week.')],
    },
    {
      id: 'files', name: t('Folders on your file server'), what: t('only for the check of your folders, read-only (optional)'), test: false,
      fields: [
        ['MEDIA_MOVIES_DIR', { ph: '/media/movies', hint: t('Empty = {app} looks for a folder such as movies or films below /media.') }],
        ['MEDIA_SERIES_DIR', { ph: '/media/series', hint: t('Empty = {app} looks for a folder such as series or tv below /media.') }],
      ],
      help: [t('These are folders as the server of {app} sees them. Mount the folder of your file server there first; read-only is enough.')],
    },
    {
      id: 'sync', name: t('Sync automatically'), test: false,
      fields: [['SYNC_INTERVAL_MINUTES', { ph: '60', hint: t('Minutes between two syncs. 0 = manual only, with the Sync button. Empty = every hour.') }]],
    },
  ];

  // The guide after a fresh installation (#settings/start), in the order that makes sense: first what everything depends on.
  const GUIDE = [
    { id: 'tmdb', services: ['tmdb'], need: () => t('Needed'), title: () => t('Where movies and series come from'), lead: () => t('{app} gets titles, posters, release dates and streaming services from TMDB. The key is free and takes two minutes.') },
    { id: 'media', services: ['plex', ...JELLYFIN_IDS, ...KODI_IDS], title: () => t('What you have at home'), lead: () => t('Do you use Plex, Jellyfin or Kodi? Then {app} shows what you have, and what you watch stays the same everywhere. Set up what you use and skip the rest.') },
    { id: 'me', title: () => t('Which one are you?'), lead: () => t('This way {app} knows whose watch status it is.') },
    { id: 'arr', services: ['radarr', 'sonarr'], title: () => t('Requesting movies and series'), lead: () => t('With Radarr and Sonarr you request a title with one tap and see when it has arrived.') },
    { id: 'more', services: ['omdb', 'streamlinks', 'iptv'], title: () => t('Extras'), lead: () => t('Nice to have: ratings from IMDb and Rotten Tomatoes, streaming apps that open right on the title, and your own IPTV subscription.') },
    { id: 'done', title: () => t('{app} is ready'), lead: () => t('From here it works by itself. You can always add more later.') },
  ];

  // The users of every Jellyfin server that is set up: ST.jf = { jellyfin: [...], jellyfin2: [...] }, errors per server in ST.jfError.
  async function ensureJellyfinUsers() {
    if (!jellyfinList().length || ST.jf || !S.me?.admin) return;
    const lists = {};
    const errors = {};
    await Promise.all(jellyfinList().map(async ({ id }) => {
      try {
        lists[id] = (await api(`/api/jellyfin/users?server=${id}`)).users;
      } catch (e) {
        lists[id] = [];
        errors[id] = e.message;
      }
    }));
    ST.jf = lists;
    ST.jfError = errors;
  }

  /* ---- profile pictures ---- */

  // Our own icons for a profile picture, 24 x 24, drawn in the ink colour on a coloured circle. "cut" is the colour of the circle itself
  // (used for eyes and windows). The names are the same as in src/avatars.js.
  const AV_ICONS = {
    star: '<path d="M12 2.8l2.7 5.9 6.4.7-4.8 4.3 1.4 6.3L12 16.7 6.3 20l1.4-6.3L2.9 9.4l6.4-.7z"/>',
    moon: '<path d="M20 14.6A8.6 8.6 0 0 1 9.4 4a8.6 8.6 0 1 0 10.6 10.6z"/>',
    sun: '<circle cx="12" cy="12" r="4.4"/><path class="ln" d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1"/>',
    heart: '<path d="M12 20.6s-8.2-4.9-8.2-10.6A4.7 4.7 0 0 1 12 7.2a4.7 4.7 0 0 1 8.2 2.8c0 5.7-8.2 10.6-8.2 10.6z"/>',
    bolt: '<path d="M13.6 2.4L5 13.6h6l-1 8 8.6-11.2h-6z"/>',
    leaf: '<path d="M4.5 19.5C3.4 11 8.6 4.4 20 4c.6 10.6-5 16.7-13 15.5z"/><path class="cut" d="M5 19.2C8.5 13.5 12 10.5 16 8.4"/>',
    cloud: '<path d="M7.2 18.6a4.6 4.6 0 0 1-.7-9.1A6 6 0 0 1 18.2 9.7a4.5 4.5 0 0 1-.6 8.9z"/>',
    flame: '<path d="M12 2.4c.5 3.3 5.9 6.1 5.9 11.4a5.9 5.9 0 0 1-11.8 0c0-2 1-3.5 2-4.5.2 1.4.9 2.3 1.7 2.7C9.6 8.4 10.4 5 12 2.4z"/>',
    mountain: '<path d="M2.4 19.6L9.4 6.8l4.2 7.4 2.6-3.6 5.4 9z"/>',
    wave: '<path class="ln" d="M3 9.2c2.2-2.2 4.3-2.2 6 0s3.8 2.2 6 0 4.3-2.2 6 0M3 15.2c2.2-2.2 4.3-2.2 6 0s3.8 2.2 6 0 4.3-2.2 6 0"/>',
    clapper: '<path d="M4 10.2h16v9.6H4z"/><path d="M3.8 4.6L19.4 2.8l.8 4.8-15.6 1.8z"/><path class="cut" d="M8.8 4.1l1.6 3.6M13.6 3.6l1.6 3.6"/>',
    ticket: '<path d="M3 7.4h18v3.3a1.75 1.75 0 0 0 0 3.6v3.3H3v-3.3a1.75 1.75 0 0 0 0-3.6z"/><path class="cut" d="M14.5 8.5v1.6M14.5 11.2v1.6M14.5 13.9v1.6"/>',
    cat: '<path d="M4.4 4.2l5.2 3.3h4.8l5.2-3.3v8.6a7.6 7.6 0 0 1-15.2 0z"/><circle class="eye" cx="9" cy="12.6" r="1.4"/><circle class="eye" cx="15" cy="12.6" r="1.4"/><path class="eye" d="M11 15.4h2l-1 1.2z"/>',
    owl: '<path d="M4.8 5.6l3.6 2.2h7.2l3.6-2.2v9.6a7.2 7.2 0 0 1-14.4 0z"/><circle class="eye" cx="8.9" cy="11.6" r="2.7"/><circle class="eye" cx="15.1" cy="11.6" r="2.7"/><circle cx="8.9" cy="11.6" r="1.1"/><circle cx="15.1" cy="11.6" r="1.1"/><path class="eye" d="M12 13.6l-1.4 2.3h2.8z"/>',
    fish: '<path d="M2.6 12c3.2-5 8.4-6.2 12.4-3.4L21 5.8v12.4l-6-2.8C11 18.2 5.8 17 2.6 12z"/><circle class="eye" cx="8" cy="11.2" r="1.2"/>',
    rocket: '<path d="M12 2.4c3.8 2.7 5.2 6.7 4.6 11.3H7.4C6.8 9.1 8.2 5.1 12 2.4z"/><path d="M7.4 11.6L4.4 15.4l.4 3.8 3.8-1.6zM16.6 11.6l3 3.8-.4 3.8-3.8-1.6z"/><circle class="eye" cx="12" cy="9" r="1.9"/><path d="M10.4 15.6h3.2L12 21.4z"/>',
    planet: '<circle cx="12" cy="12" r="6"/><ellipse class="cut wide" cx="12" cy="12" rx="10" ry="3.6" transform="rotate(-20 12 12)"/><ellipse class="ln thin" cx="12" cy="12" rx="10" ry="3.6" transform="rotate(-20 12 12)"/>',
    headphones: '<path class="ln" d="M5 15v-3a7 7 0 0 1 14 0v3"/><rect x="3.4" y="13.6" width="4.8" height="7.2" rx="2"/><rect x="15.8" y="13.6" width="4.8" height="7.2" rx="2"/>',
    tv: '<rect x="3" y="6.6" width="18" height="12.4" rx="2.4"/><rect class="eye" x="5.4" y="9" width="13.2" height="7.6" rx="1.2"/><path class="ln" d="M8 3l4 3.4L16 3"/>',
    crown: '<path d="M3.4 18.6l-1.2-11 5.2 4.2L12 4.2l4.6 7.6 5.2-4.2-1.2 11z"/>',
  };
  const AV_NAMES = Object.keys(AV_ICONS);
  const AV_COLORS = 6; // the same six as .av.c0 to .av.c5 in style.css
  const hueOf = (name) => [...String(name || '')].reduce((n, c) => n + c.charCodeAt(0), 0) % AV_COLORS;
  const avSvg = (key) => `<svg viewBox="0 0 24 24" aria-hidden="true">${AV_ICONS[key]}</svg>`;

  // The round picture of a user: an uploaded picture, one of our icons, or the first letter on a colour that comes from the name.
  function avatarEl(u, size = 40, extra = '') {
    const el = h('span', { class: `av${extra ? ` ${extra}` : ''}`, 'aria-hidden': 'true' });
    el.style.setProperty('--s', `${size}px`);
    paintAvatar(el, u);
    return el;
  }
  function paintAvatar(el, u) {
    const a = String(u?.avatar || '');
    let color = hueOf(u?.name);
    el.textContent = '';
    if (a.startsWith('img:') && u?.id) {
      el.append(h('img', { src: `/api/avatar/${u.id}?v=${encodeURIComponent(a.slice(4))}`, alt: '', draggable: 'false' }));
    } else if (a.startsWith('icon:') && AV_ICONS[a.split(':')[1]]) {
      const [, key, c] = a.split(':');
      color = Math.min(AV_COLORS - 1, Math.max(0, Number(c) || 0));
      el.innerHTML = avSvg(key); // our own fixed drawings, never text from someone else
    } else {
      el.textContent = String(u?.name || '?').trim().slice(0, 1).toUpperCase() || '?';
    }
    el.className = el.className.replace(/\bc\d\b/g, '').trim();
    el.classList.add(`c${color}`);
  }

  // Choosing a profile picture: an icon with a colour, the standard picture, or (not on a TV) a picture of your own.
  // plain: without the picture as it is now (when that is already shown next to it).
  function avatarPicker(u, onChange = () => {}, plain = false) {
    const cur = { avatar: u.avatar || '' };
    const preview = avatarEl({ ...u, avatar: cur.avatar }, 64);
    const err = h('p', { class: 'formerr', role: 'alert' });
    let color = cur.avatar.startsWith('icon:') ? Number(cur.avatar.split(':')[2]) || 0 : hueOf(u.name);
    const grid = h('div', { class: 'avgrid', role: 'group', 'aria-label': t('Icons') });
    const swatches = h('div', { class: 'avcolors', role: 'group', 'aria-label': t('Colour') });

    const repaint = () => {
      paintAvatar(preview, { ...u, avatar: cur.avatar });
      const key = cur.avatar.startsWith('icon:') ? cur.avatar.split(':')[1] : null;
      for (const b of grid.children) {
        b.setAttribute('aria-pressed', String(b.dataset.key === key));
        b.className = `avopt c${color}`;
      }
      for (const b of swatches.children) b.setAttribute('aria-pressed', String(Number(b.dataset.c) === color && !!key));
      standard.setAttribute('aria-pressed', String(!cur.avatar));
    };
    async function save(body) {
      err.textContent = '';
      try {
        const r = await api(`/api/users/${u.id}/avatar`, body, 'PUT');
        cur.avatar = r.avatar || '';
        u.avatar = cur.avatar;
        repaint();
        await refreshUsers();
        onChange(r.avatar);
      } catch (e) {
        err.textContent = e.message;
      }
    }
    for (const key of AV_NAMES) {
      const b = h('button', { class: 'avopt', type: 'button', 'data-key': key, 'aria-label': key, 'aria-pressed': 'false' });
      b.innerHTML = avSvg(key);
      b.addEventListener('click', () => save({ kind: 'icon', icon: key, color }));
      grid.append(b);
    }
    for (let c = 0; c < AV_COLORS; c++) {
      const b = h('button', { class: `avsw c${c}`, type: 'button', 'data-c': String(c), 'aria-label': t('Colour {n}', { n: c + 1 }), 'aria-pressed': 'false' });
      b.addEventListener('click', () => {
        color = c;
        if (cur.avatar.startsWith('icon:')) save({ kind: 'icon', icon: cur.avatar.split(':')[1], color });
        else repaint();
      });
      swatches.append(b);
    }
    const standard = h('button', { class: 'avround', type: 'button', 'aria-pressed': 'false', 'aria-label': t('The first letter of the name'), onclick: () => save({ kind: 'default' }) }, avatarEl({ ...u, avatar: '' }, 60));

    // Your own picture: the browser makes it a square of 256 x 256 first, so that it stays small. Not on a TV (no file picker there).
    let upload = null;
    if (!isTvMode()) {
      const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true });
      file.addEventListener('change', async () => {
        const f = file.files?.[0];
        file.value = '';
        if (!f) return;
        err.textContent = '';
        try {
          if (f.size > 15 * 1024 * 1024) throw new Error(t('This file is too large to use.'));
          const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error(t('The file could not be read'))); r.readAsDataURL(f); });
          const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(t('Choose a png, jpeg or webp picture'))); i.src = dataUrl; });
          const side = Math.min(img.naturalWidth, img.naturalHeight);
          if (!side) throw new Error(t('Choose a png, jpeg or webp picture'));
          const cv = document.createElement('canvas');
          cv.width = 256;
          cv.height = 256;
          cv.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
          let out = cv.toDataURL('image/webp', 0.85);
          if (!out.startsWith('data:image/webp')) out = cv.toDataURL('image/jpeg', 0.85); // an older browser cannot make webp
          await save({ kind: 'image', data: out.slice(out.indexOf(',') + 1) });
        } catch (e) {
          err.textContent = e.message;
        }
      });
      upload = [h('button', { class: 'avround plus', type: 'button', 'aria-label': t('Choose a picture on this device'), onclick: () => file.click() }, '+'), file, h('p', { class: 'note' }, t('Choose a picture on this device. The middle of it is used.'))];
    }

    // Posters of trending, much-watched and animated titles, or a title that you look for: the server fetches the chosen poster once and keeps
    // it as your picture. Works on a TV too (nothing to type, only to choose).
    const posters = h('div', { class: 'avposters', role: 'group', 'aria-label': t('Posters') });
    const pgrid = h('div', { class: 'avpgrid' });
    const GROUPS = [['trending', t('Trending')], ['films', t('Films')], ['series', t('Series')], ['cartoons', t('Cartoons')]];
    let seq = 0;
    const showPicks = (items) => {
      pgrid.replaceChildren(...(items.length
        ? items.map((x) => {
          const b = h('button', { class: 'avpick-poster', type: 'button', title: x.title, 'aria-label': t('Use the poster of {title} as your picture', { title: x.title }) },
            h('img', { src: imgUrl(x.poster, 'w154'), alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' }));
          b.addEventListener('click', async () => {
            b.disabled = true;
            await save({ kind: 'poster', poster: x.poster });
            b.disabled = false;
          });
          return b;
        })
        : [h('p', { class: 'note' }, t('Nothing found.'))]));
    };
    const load = async (what, mine) => {
      err.textContent = '';
      pgrid.replaceChildren(h('p', { class: 'note' }, t('Loading…')));
      try {
        const r = what.group ? await api(`/api/avatar-picks?group=${what.group}`) : await api(`/api/search?q=${encodeURIComponent(what.q)}`);
        if (mine !== seq) return;
        showPicks((r.items || r.results || []).filter((x) => x.poster).slice(0, 24));
      } catch (e) {
        if (mine !== seq) return;
        pgrid.replaceChildren(h('p', { class: 'formerr', role: 'alert' }, e.message));
      }
    };
    const chips = h('div', { class: 'avgroups' });
    const setGroup = (g) => {
      for (const c of chips.children) c.setAttribute('aria-pressed', String(c.dataset.g === g));
      load({ group: g }, ++seq);
    };
    for (const [g, label] of GROUPS) chips.append(h('button', { class: 'chip', type: 'button', 'data-g': g, 'aria-pressed': 'false', onclick: () => setGroup(g) }, label));
    const find = h('input', { class: 'field', type: 'search', maxlength: '80', autocomplete: 'off', placeholder: t('Look for a title…'), 'aria-label': t('Look for a title for your picture') });
    const findForm = h('form', { class: 'avfind', novalidate: true }, find, h('button', { class: 'btn small', type: 'submit' }, t('Search')));
    findForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = find.value.trim();
      if (!q) return;
      for (const c of chips.children) c.setAttribute('aria-pressed', 'false');
      load({ q }, ++seq);
    });
    posters.append(chips, findForm, pgrid);

    // Four kinds of pictures, all chosen in the same way: a row to pick the kind, and below it only the pictures of that kind.
    const KINDS = [
      ['letter', t('Letter'), h('div', { class: 'avpgrid' }, standard)],
      ['icon', t('Icon'), h('div', { class: 'avkind' }, swatches, grid)],
      ['poster', t('Poster'), posters],
      ...(upload ? [['photo', t('Photo'), h('div', { class: 'avpgrid' }, upload)]] : []),
    ];
    const kinds = h('div', { class: 'avgroups', role: 'group', 'aria-label': t('Kind of picture') });
    const panel = h('div');
    let first = true;
    const show = (kind) => {
      for (const c of kinds.children) c.setAttribute('aria-pressed', String(c.dataset.g === kind));
      fill(panel, KINDS.find(([k]) => k === kind)[2]);
      if (kind === 'poster' && first) { // only fetched when somebody looks at the posters
        first = false;
        setGroup('trending');
      }
    };
    for (const [k, label] of KINDS) kinds.append(h('button', { class: 'chip', type: 'button', 'data-g': k, 'aria-pressed': 'false', onclick: () => show(k) }, label));

    repaint();
    show(!cur.avatar ? 'letter' : cur.avatar.startsWith('icon:') ? 'icon' : 'poster');
    return h('div', { class: 'avpick' }, plain ? null : preview, kinds, panel, err);
  }

  function renderUser() {
    const lbl = $('#userlabel');
    const name = S.me?.name || '';
    lbl.hidden = !name;
    lbl.replaceChildren(...(name ? [avatarEl(S.me, 30), h('span', { class: 'wname' }, name)] : []));
    const label = S.cfg?.several_users && S.session?.mode === 'accounts' ? t('Switch users') : t('My account');
    lbl.title = label;
    lbl.setAttribute('aria-label', name ? `${label}: ${name}` : label);
  }

  // Who am I? The server determines that from the session (or the proxy header). The administrator also sees all users.
  async function refreshUsers() {
    S.me = await api('/api/me');
    S.userId = S.me.id;
    S.meError = null;
    S.users = S.me.admin ? (await api('/api/users')).users : [S.me];
    renderUser();
  }

  // Choosing logos for IMDb, Rotten Tomatoes, Metacritic and Kodi. The file goes to the server (data folder).
  function logosBox() {
    const box = h('div');
    const readBase64 = (file) => new Promise((ok, no) => {
      const fr = new FileReader();
      fr.onload = () => ok(String(fr.result).split(',')[1] || '');
      fr.onerror = () => no(new Error(t('The file could not be read')));
      fr.readAsDataURL(file);
    });
    const draw = () => {
      box.replaceChildren(h('ul', { class: 'ulist' }, Object.keys(BRANDS).map((name) => {
        const url = S.logos?.[name];
        const input = h('input', { type: 'file', accept: '.svg,.png,.webp,image/svg+xml,image/png,image/webp', hidden: true });
        input.addEventListener('change', async () => {
          const file = input.files?.[0];
          input.value = '';
          if (!file) return;
          if (file.size > 300 * 1024) return void toast(t('This file is too large (300 kB at most).'), 'error');
          try {
            const ext = (file.name.split('.').pop() || '').toLowerCase();
            const r = await api(`/api/logos/${name}`, { ext, data: await readBase64(file) }, 'PUT');
            S.logos = r.logos;
            toast(t('Logo of {v1} saved', { v1: BRANDS[name] }));
            draw();
          } catch (e) {
            toast(e.message, 'error');
          }
        });
        return h('li', { class: 'urow lgrow' },
          h('span', { class: 'lgprev' }, url ? img({ src: url, alt: '' }, () => h('span', {}, '?')) : h('span', { class: 'svcph', 'aria-hidden': 'true' }, BRANDS[name].slice(0, 1))),
          h('div', { class: 'uname' }, h('b', {}, BRANDS[name]), h('small', {}, url ? t('Own logo') : t('No logo: the name is shown'))),
          h('div', { class: 'uact' },
            h('label', { class: 'btn small' }, url ? t('Replace') : t('Choose file'), input),
            url ? h('button', {
              class: 'btn small', type: 'button',
              onclick: async () => {
                try {
                  S.logos = (await api(`/api/logos/${name}`, undefined, 'DELETE')).logos;
                  draw();
                } catch (e) {
                  toast(e.message, 'error');
                }
              },
            }, t('Delete')) : null));
      })));
    };
    draw();
    return box;
  }

  /* ------------------ invitations, QR codes, linking a TV and getting started ------------------ */

  // A QR code of a text, drawn right here (public/qr.js): nothing is sent anywhere. null if it cannot be drawn.
  function qrEl(text, label) {
    try {
      const box = h('div', { class: 'qrbox', role: 'img', 'aria-label': label });
      box.innerHTML = window.QR.svg(text, { level: 'M', border: 2 }); // one path of numbers, made by qr.js
      return box;
    } catch {
      return null;
    }
  }
  // The link of an invitation. Name and code are behind the #, which never goes to the server and never ends up in a log.
  const joinLink = (name, code) => `${location.origin}/#join?${new URLSearchParams({ name, code })}`;
  // The same for the Android app: it takes over the address of this server and shows the login screen with the name filled in.
  const appLink = (name, code) => `${i18n.slug}://join?${new URLSearchParams({ server: location.origin, name, ...(code ? { code } : {}) })}`;
  // The button "Open the app". A phone does not say whether the app opened. If this page is still in front after a moment, nothing happened
  // (the app is not there, or an older one that does not know the address), and a note says what to do.
  function openAppButton(href, note) {
    const a = h('a', { class: 'btn', href }, t('Open the app'));
    a.addEventListener('click', () => {
      note.hidden = true;
      const timer = setTimeout(() => { if (!document.hidden) note.hidden = false; }, 3000);
      document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(timer); }, { once: true });
    });
    return a;
  }
  const appNote = () => h('p', { class: 'note appnote', role: 'status', hidden: true }, t('Nothing happened? Then the app is not installed yet, or it is an older version that does not know this button. Install the app with the download button, and tap Open the app again. Or choose a password and use the website: you can log in to the app later with your name and password.'));
  // The arguments behind "#word?" in the address, or null.
  function hashArgs(word) {
    const m = new RegExp(`^#${word}\\?(.*)$`).exec(location.hash);
    return m ? new URLSearchParams(m[1]) : null;
  }
  const WELCOME_KEY = `${i18n.slug}.welcome`; // set after choosing a password from an invitation: then "Get started" opens by itself, once

  // On the screen of an invitation, on an Android phone that has no app yet: offer to download it first (the invitation itself is the proof
  // that this person may: the server hands out a ticket for the APK, see /api/app/invited). Not in the app, not on a TV, and nothing if the
  // server has no APK ready or the code is wrong (then the form below simply works as it always did).
  async function offerApp(box, join) {
    if (APP || onTv() || !join?.name || !join?.code) return;
    // An iPhone or iPad has no app of ours and needs none: the website does everything (Safari can put it on the home screen).
    if (window.Players?.isIos()) {
      fill(box,
        h('h2', {}, t('Using an iPhone or iPad?')),
        h('p', { class: 'lead' }, t('Then you can use {app} in Safari: there is no app to install. Choose a password below. Afterwards tap the Share button of Safari and choose Add to Home Screen, and {app} opens like an app.')));
      box.hidden = false;
      return;
    }
    if (!/Android/.test(navigator.userAgent)) return;
    try {
      const r = await api('/api/app/invited', { name: join.name, code: join.code });
      if (!r.available || !box.isConnected) return;
      const mb = (r.size / 1048576).toLocaleString(i18n.locale, { maximumFractionDigits: 1 });
      const note = appNote();
      fill(box,
        h('h2', {}, t('Install the {app} app first')),
        h('p', { class: 'lead' }, t('The app (version {version}, {mb} MB) works best on Android. Download it and install it (Android asks once for permission). Then come back to this page and tap Open the app: it connects to your server by itself. Or skip this and choose a password below to use the website.', { version: r.version_name, mb })),
        h('div', { class: 'fbtn' },
          h('a', { class: 'btn primary', href: r.url, download: `${i18n.app}.apk` }, t('Download the Android app')),
          openAppButton(appLink(join.name, join.code), note)),
        note);
      box.hidden = false;
    } catch { /* no offer: the form below works anyway */ }
  }

  // Somebody who is logged in has typed the code that a TV shows: first show which TV it is, then ask, and only then link it.
  async function confirmTv(raw) {
    const code = String(raw || '').replace(/\D/g, '');
    const tv = await api('/api/tv/code/check', { code });
    const when = tv.age_s < 45 ? t('just now') : t('{n} min ago', { n: Math.round(tv.age_s / 60) });
    const yes = await askYesNo({
      title: t('Log in on this TV?'),
      text: t('“{tv}” at {ip} asked {when}. If you say yes, the TV logs in as {name}. Only do this if you are looking at that TV and it shows the code that you entered.', { tv: tv.name, ip: tv.ip, when, name: S.me.name }),
      yes: t('Yes, log in on the TV'),
      no: t('No'),
    });
    if (!yes) return false;
    await api('/api/tv/code/approve', { code });
    toast(t('The TV is logged in as {name}.', { name: S.me.name }));
    return true;
  }

  // The field for that code (in the account and in "Get started").
  function tvCodeBox() {
    const code = inputRow('tv-code', t('Code on the TV'), { auto: 'off', max: '7', ph: '123 456' });
    code.input.inputMode = 'numeric';
    const form = actionForm([code], t('Link the TV'), async () => {
      try {
        if (await confirmTv(code.input.value)) code.input.value = '';
      } finally {
        form.querySelector('button[type=submit]').disabled = false;
      }
    });
    return form;
  }

  // Apps that are good to have next to this one. A phone says which ones it has; elsewhere there is a link to where you get them.
  const VLC = { name: 'VLC', pkgs: ['org.videolan.vlc'], web: 'https://www.videolan.org/vlc/', ios: 'https://apps.apple.com/app/vlc-media-player/id650377962' };
  const installed = (a) => {
    try {
      return !!APP && !!String(APP.installed(JSON.stringify({ name: a.name, packages: a.pkgs })) || '');
    } catch { return false; } // an older app that cannot look
  };
  // VLC is needed: streams of the IPTV and the file server play in it. The app sees whether it is there; a browser cannot, so there you say so
  // yourself (kept on this device).
  const OWN_VLC_KEY = `${i18n.slug}.vlc`;
  const canLook = () => !!APP && typeof APP.installed === 'function';
  const hasVlc = () => (canLook() ? installed(VLC) : store.get(OWN_VLC_KEY) === '1');

  // The TVs that the household already uses: one tap and you are on it, without a code. Empty for whoever does not belong to the household.
  // onLoad gets the list, also after every change.
  function houseTvBox(onLoad = () => {}) {
    const box = h('div', { hidden: true });
    const act = async (btn, tv, method) => {
      btn.disabled = true;
      try {
        draw((await api(`/api/tv/household/${tv.id}`, method === 'POST' ? {} : undefined, method)).tvs);
        toast(method === 'POST' ? t('You are now on {tv}. Choose yourself there at “Who’s watching?”.', { tv: tv.name }) : t('You are no longer on {tv}.', { tv: tv.name }));
      } catch (e) {
        btn.disabled = false;
        toast(e.message, 'error');
      }
    };
    function draw(tvs) {
      box.hidden = !tvs.length;
      onLoad(tvs);
      if (!tvs.length) return;
      fill(box,
        h('p', { class: 'note' }, t('These TVs are already used in your household. Choose the one you want to use as well: no code needed.')),
        h('ul', { class: 'wlist wapps' }, tvs.map((tv) => h('li', { class: tv.mine ? 'ok' : '' },
          h('div', {}, h('b', {}, tv.name), ' ', h('small', {}, [tv.people.length ? t('with {names}', { names: tv.people.join(', ') }) : null, t('last used {when}', { when: ago(tv.last_seen) })].filter(Boolean).join(' · '))),
          tv.mine
            ? h('button', { class: 'btn small', type: 'button', onclick: (e) => act(e.currentTarget, tv, 'DELETE') }, t('Remove me'))
            : h('button', { class: 'btn small primary', type: 'button', onclick: (e) => act(e.currentTarget, tv, 'POST') }, t('Use this TV'))))),
        !S.me.has_pin && !S.me.admin ? h('p', { class: 'note' }, t('Everybody who uses that TV can then choose you there. You prevent that with a PIN (Settings, Account).')) : null,
        S.me.admin && !S.me.has_pin ? h('p', { class: 'note' }, t('As an admin you still need a code on the TV, unless you set a PIN (Settings, Account).')) : null);
    }
    api('/api/tv/household').then((r) => draw(r.tvs), () => {});
    return box;
  }

  function basicApps() {
    const ios = !!(window.Players && window.Players.isIos());
    return [
      S.cfg.plex ? { id: 'plex', name: 'Plex', why: t('To play what is on the Plex server.'), pkgs: ['com.plexapp.android'], web: 'https://www.plex.tv/media-server-downloads/#plex-app' } : null,
      jellyfinList().length ? { id: 'jellyfin', name: 'Jellyfin', why: t('To play what is on the Jellyfin server.'), pkgs: [onTv() ? 'org.jellyfin.androidtv' : 'org.jellyfin.mobile'], web: 'https://jellyfin.org/downloads/clients/' } : null,
      S.cfg.kodi && !ios ? { id: 'kodi', name: 'Kodi', why: t('For the films and series that Kodi plays.'), pkgs: ['org.xbmc.kodi'], web: 'https://kodi.tv/download/' } : null, // (not for sale on an iPhone)
    ].filter(Boolean);
  }

  // "Get started": the things that make it work on the phone and the TV, one by one. Everything can be skipped and the page can be opened
  // again at any time (Settings, Account).
  // For a new account (me.setup) VLC is needed first: until it is there, the rest of the app stays closed (see onRoute).
  function welcomeBox() {
    const me = S.me;
    const box = h('div', { class: 'welcome' });
    const tvs = h('div'); // made once, so that it is not asked again every time the steps are drawn
    let tvDone = false;
    const more = h('div');
    if (S.session?.tv_profiles) {
      const code = h('div', {}, h('p', { class: 'lead' }, t('Install the app on the TV once (Settings, App, shows how). Then choose Log in with your phone on the TV: it shows a code, and you enter it here.')), tvCodeBox());
      fill(more, code);
      append(tvs, [houseTvBox((list) => {
        // With a TV of the household to choose from, the code is only for another TV.
        if (list.length && code.parentElement === more) fill(more, h('details', { class: 'help' }, h('summary', {}, t('Another TV? Link it with a code')), code));
        const done = list.some((x) => x.mine);
        if (done !== tvDone) { tvDone = done; if (box.childElementCount) draw(); }
      }), more]);
    }
    const android = /Android/.test(navigator.userAgent);
    const ios = !!(window.Players && window.Players.isIos());
    const step = (done, title, lead, ...kids) => h('section', { class: `wstep${done ? ' done' : ''}` },
      h('div', { class: 'wtick', 'aria-hidden': 'true' }, done ? icon('check', 16) : null),
      h('div', { class: 'wbody' }, h('h2', {}, title), lead ? h('p', { class: 'lead' }, lead) : null, ...kids));

    function draw() {
      const info = appInfo.data;
      const steps = [];

      // 1. The phone
      if (APP) {
        steps.push(step(true, t('{app} on your phone'), t('You are using the app. That is all there is to do here.')));
      } else if (android && info?.available) {
        const note = appNote();
        steps.push(step(false, t('{app} on your phone'),
          t('Download the app, install it (Android asks once for permission) and then tap Open the app. It connects to this server by itself; you only have to log in.'),
          h('div', { class: 'fbtn' },
            h('a', { class: 'btn primary', href: '/api/app/download', download: `${i18n.app}.apk` }, t('Download the Android app')),
            openAppButton(appLink(me.name), note)),
          note));
      } else if (ios) {
        steps.push(step(false, t('{app} on your phone'), t('Tap the Share button of Safari and choose Add to Home Screen. {app} then opens like an app.')));
      } else {
        const qr = qrEl(location.origin, t('QR code with the address of {app}'));
        steps.push(step(false, t('{app} on your phone'), t('Open this address on your phone and add it to the home screen (in the browser menu). Scanning this code does that for you:'),
          qr ? h('div', { class: 'qrline' }, qr, h('code', {}, location.origin)) : h('p', {}, h('code', {}, location.origin))));
      }

      // VLC: the only one that is needed
      const vlc = hasVlc();
      const store1 = ios ? VLC.ios : android || APP ? `https://play.google.com/store/apps/details?id=${VLC.pkgs[0]}` : VLC.web;
      steps.push(step(vlc, ['VLC', h('span', { class: 'pill need' }, t('Needed'))],
        vlc ? t('VLC is installed. {app} plays streams in it and remembers where you stopped.')
          : t('{app} plays films and series in VLC, a free video player. You need it to go on.'),
        vlc ? null : h('div', { class: 'fbtn' },
          canLook() ? h('button', { class: 'btn primary', type: 'button', onclick: () => APP.open(JSON.stringify({ url: store1 })) }, t('Install VLC'))
            : h('a', { class: 'btn primary', href: store1, target: '_blank', rel: 'noopener' }, t('Install VLC')),
          h('button', { class: 'btn', type: 'button', onclick: () => {
            if (!canLook()) store.set(OWN_VLC_KEY, '1');
            else if (!hasVlc()) toast(t('VLC is not on this device yet. Install it and come back here.'), 'error');
            draw();
          } }, canLook() ? t('Check again') : t('VLC is installed')))));

      // 2. Who you are in Plex and Jellyfin
      const rows = [];
      if (S.cfg.plex) rows.push([me.has_plex, 'Plex', me.has_plex ? t('linked') : t('not linked yet')]);
      for (const { id, name } of jellyfinList()) rows.push([!!me.jellyfin_links?.[id], name, me.jellyfin_links?.[id] ? t('linked as {name}', { name: me.jellyfin_links[id].name || '?' }) : t('not linked yet')]);
      if (rows.length) {
        const all = rows.every((r) => r[0]);
        steps.push(step(all, t('Who you are in Plex and Jellyfin'),
          t('So that {app} knows what you have watched, it has to know who you are there. The admin can fill this in for you; for Plex you can also enter your token yourself.'),
          h('ul', { class: 'wlist' }, rows.map(([ok, name, text]) => h('li', { class: ok ? 'ok' : '' }, h('b', {}, name), ' ', text))),
          all ? null : h('div', { class: 'fbtn' }, h('a', { class: 'btn', href: '#settings/account' }, t('Open my account')))));
      }

      // 3. Apps
      const apps = basicApps();
      const listing = apps.map((a) => {
        const found = APP ? String(APP.installed(JSON.stringify({ name: a.name, packages: a.pkgs })) || '') : '';
        const url = android || APP ? `https://play.google.com/store/apps/details?id=${a.pkgs[0]}` : a.web;
        const open = () => { if (APP) APP.open(JSON.stringify({ url })); };
        return h('li', { class: found ? 'ok' : '' },
          h('div', {}, h('b', {}, a.name), ' ', h('small', {}, a.why)),
          found ? h('span', { class: 'pill' }, t('installed'))
            : APP ? h('button', { class: 'btn small', type: 'button', onclick: open }, t('Install'))
              : h('a', { class: 'btn small', href: url, target: '_blank', rel: 'noopener' }, t('Get')));
      });
      steps.push(step(APP ? apps.every((a) => String(APP.installed(JSON.stringify({ name: a.name, packages: a.pkgs })) || '')) : false,
        t('Apps that are good to have'),
        t('{app} opens these for you and picks up where you stopped. Install what you want to use; you can skip the rest.'),
        h('ul', { class: 'wlist wapps' }, listing)));

      // 4. The TV
      if (S.session?.tv_profiles) {
        steps.push(step(tvDone, t('Your TV'), null, tvs));
      }

      fill(box, steps,
        h('div', { class: 'fbtn wfoot' },
          me.setup
            ? h('button', { class: 'btn primary', type: 'button', disabled: !vlc, onclick: finish }, t('Done, show me around'))
            : h('a', { class: 'btn primary', href: '#discover' }, t('Go to Discover')),
          h('span', { class: 'hint' }, me.setup && !vlc ? t('Install VLC first, then you can go on.') : t('You can open this page again under Settings, Account.'))));
    }
    async function finish(e) {
      e.currentTarget.disabled = true;
      try {
        S.me = await api('/api/me', { setup: false }, 'PUT');
      } catch (x) {
        toast(x.message, 'error');
        return draw();
      }
      location.hash = 'discover';
      openTour();
    }
    // Back from the Play Store: look again whether VLC is there now.
    let had = hasVlc();
    const back = () => {
      if (!box.isConnected) return document.removeEventListener('visibilitychange', back);
      if (!document.hidden && hasVlc() !== had) { had = !had; draw(); }
    };
    document.addEventListener('visibilitychange', back);
    draw();
    if (!APP && !appInfo.data) loadAppInfo().then(() => { if (box.isConnected) draw(); });
    return box;
  }

  /* ----------------------------------- a tour of the menus ----------------------------------- */

  // What every menu is for, one at a time: the page itself is behind it and the button you press for it is lit. After "Get started" it opens by
  // itself; later it is under Settings (Android app, and Account).
  function tourSteps() {
    const me = S.me;
    const phone = matchMedia('(max-width: 719px)').matches && !onTv();
    // One short line for each part of Watchlist, in the order of the bar.
    const PART = {
      watchlist: t('what you still want to watch; it drops off by itself once you have watched it'),
      'in-progress': t('what you are in the middle of, so that you go on where you stopped'),
      library: t('what you have at home, in Plex, Jellyfin, Kodi or with Radarr and Sonarr'),
      requested: t('asked for at Radarr or Sonarr and not in yet: it is being downloaded'),
      watched: t('what you have seen'),
      'not-interested': t('what you hid in Discover; the plus puts it back'),
    };
    return [
      { at: 'discover', mark: '.tabs a[data-view="discover"]', title: t('Discover'), text: t('Here you find something new: what is popular and what is new at the streaming services. What you have already watched or put on a list is left out. Tap a title to see what it is about and where you can watch it.') },
      {
        at: 'discover', mark: ['.cwrap .xbtn:not(.vbtn)', '.cwrap .vbtn'], title: t('The cross and the tick'), text: t('Every poster in Discover has two small buttons.'),
        list: [
          { badge: icon('close', 14), name: t('Not interested'), text: t('hides the title from Discover. Changed your mind? Under Watchlist, Not interested, the plus puts it back.') },
          { badge: icon('check', 14), name: t('Already watched'), text: t('marks it as watched (a series: all episodes) and takes it out of Discover. You find it under Watchlist, Watched. The tick only shows for titles that you have not started.') },
        ],
        foot: t('Press and hold a poster for more choices, such as the watchlist or a list of your own.'),
      },
      { at: 'discover', mark: '.suggbtn', title: t('What shall I watch?'), text: t('No idea? Choose a genre and the language you like to watch in, and {app} suggests something. Your choice is remembered.') },
      { at: 'discover', mark: phone ? '#searchbtn' : '#q', title: t('Search'), text: t('Looking for something in particular? Search for a movie, a series or an actor.') },
      {
        at: 'mine/watchlist', mark: ['.tabs a[data-view="mine"]', '#subtabs'], title: t('Watchlist'),
        text: t('Your own overview, in six parts. They are in the bar that is lit under the tabs: swipe it sideways to see them all. What is in here is yours alone; nobody else changes it.'),
        list: MINE.map(([id, label]) => ({ name: label, text: PART[id] })),
      },
      {
        at: 'lists', mark: '.tabs a[data-view="lists"]', title: t('Lists: choose together'),
        text: t('This is what makes {app} special. Make a list for a movie night, for the children or for what a friend still has to see, and share it.'),
        list: [
          { name: t('Share'), text: t('with your household, or with a link for anybody, also for people without an account') },
          { name: t('Choose together'), text: t('others suggest titles and you decide what goes on the list') },
          { name: t('Follow'), text: t('add a list that somebody sent you and see what changes in it') },
        ],
        foot: t('Everybody keeps their own “watched”. A number on this tab means that something is waiting for your approval.'),
      },
      { at: 'calendar', mark: '.tabs a[data-view="calendar"]', title: t('Calendar'), text: me?.house_calendar
        ? t('When new seasons, episodes and movies come out, for you or for everything in the library.')
        : t('When something from your own lists comes out: a new season, the next episode or a movie. Put a title on your watchlist and it appears here by itself.') },
      { at: 'settings/account', mark: '#userlabel', title: t('Settings'), text: t('Tap your picture for your own settings: your picture, password and PIN, and linking a TV.') },
      APP && !onTv() ? { at: 'settings/app', mark: '.subnav a[aria-current="page"]', title: t('Android app'), text: t('Here you choose whether the app may only use wifi, and whether you get a notification when somebody suggests a title for your list. You can also start this tour again here.') } : null,
    ].filter(Boolean);
  }
  function openTour() {
    if ($('#dlg')) return;
    SHEET?.close();
    const steps = tourSteps();
    let n = 0;
    let lit = [];
    let seq = 0;
    const unlight = () => { for (const el of lit) el.classList.remove('tourmark'); lit = []; };
    const panel = h('div', { class: 'tour', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dlgt', 'aria-describedby': 'dlgd' });
    const wrap = h('div', { id: 'dlg', class: 'tourwrap' }, panel);
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    const onHash = () => light();
    function close() {
      seq = -1; // nothing lights up any more after closing
      document.body.style.paddingBottom = '';
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('resize', fade);
      unlight();
      wrap.remove();
      $('#shell').inert = false;
      location.hash = 'discover';
      $('.tabs a[data-view="discover"]')?.focus({ preventScroll: true });
    }
    // The page is drawn after the address changes, and the posters of Discover come in a moment later: only then is the button there, so
    // we look again for a while.
    function light(tries = 0, mine = ++seq) {
      setTimeout(() => {
        if (!wrap.isConnected || mine !== seq) return;
        unlight();
        lit = [].concat(steps[n].mark).map((m) => $(m)).filter(Boolean);
        if (!lit.length && tries < 16) return light(tries + 1, mine);
        for (const el of lit) el.classList.add('tourmark');
        lit[0]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        // On a small screen the card can sit right over what is lit: then the page goes up a little, until it is above the card.
        // The page gets room under it as high as the card, otherwise a short page cannot go up far enough.
        document.body.style.paddingBottom = `${panel.offsetHeight}px`;
        fade();
        const card = panel.getBoundingClientRect();
        const under = lit.map((el) => el.getBoundingClientRect()).filter((r) => r.bottom > card.top && r.top < card.bottom);
        if (under.length) window.scrollBy(0, Math.ceil(Math.max(...under.map((r) => r.bottom)) - card.top) + 16);
      }, tries ? 150 : 60);
    }
    // Whether there is more to read below: then the text fades out at the bottom and can be reached with the keys.
    function fade() {
      const body = panel.querySelector('.tourbody');
      if (!body) return;
      const more = body.scrollHeight - body.scrollTop - body.clientHeight > 4;
      panel.classList.toggle('scrolls', more);
      body.tabIndex = !onTv() && body.scrollHeight > body.clientHeight + 4 ? 0 : -1; // on the TV the arrow keys scroll it (tv.js)
    }
    function go(i) {
      n = i;
      const s = steps[n];
      const last = n === steps.length - 1;
      const nextBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => (last ? close() : go(n + 1)) }, last ? t('Done') : t('Next'));
      // The text scrolls inside the card, the buttons stay in view. A fade at the bottom shows that there is more to read.
      const body = h('div', { class: 'tourbody' },
        h('p', { class: 'tourn' }, t('{n} of {total}', { n: n + 1, total: steps.length })),
        h('h2', { id: 'dlgt', class: 'qt' }, s.title), h('p', { id: 'dlgd', class: 'qs' }, s.text),
        s.list ? h('ul', { class: 'tourlist' }, s.list.map((x) => h('li', {},
          x.badge ? h('span', { class: 'tourbadge', 'aria-hidden': 'true' }, x.badge) : null,
          h('span', {}, h('b', {}, `${x.name}:`), ' ', x.text)))) : null,
        s.foot ? h('p', { class: 'qs tourfoot' }, s.foot) : null);
      body.addEventListener('scroll', fade, { passive: true });
      fill(panel, body,
        h('div', { class: 'dlgbtns' },
          last ? null : h('button', { class: 'btn quiet', type: 'button', onclick: close }, t('Skip')),
          n ? h('button', { class: 'btn', type: 'button', onclick: () => go(n - 1) }, t('Back')) : null, nextBtn));
      if (location.hash.replace(/^#/, '') !== s.at) location.hash = s.at;
      light();
      nextBtn.focus({ preventScroll: true });
    }
    document.body.append(wrap);
    $('#shell').inert = true;
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('hashchange', onHash);
    window.addEventListener('resize', fade);
    if (S.kind !== 'trending') S.kind = 'trending'; // the button for a suggestion is not there while you are looking at one
    if (S.q) { S.q = ''; $('#q').value = ''; }
    if (S.view === 'discover') renderView();
    go(0);
  }
  const tourBlock = () => h('div', {},
    h('h2', {}, t('Tour of the menus')),
    h('p', { class: 'lead' }, t('In a minute you see what every menu is for.')),
    h('button', { class: 'btn', type: 'button', onclick: () => openTour() }, t('Start the tour')));

  /* ----------------------------------- logging in and own account ----------------------------------- */

  // An input field with a label. For passwords: autocomplete 'current-password' or 'new-password', so that a password manager helps.
  function inputRow(id, label, o = {}) {
    const input = h('input', {
      class: 'field', id, type: o.type || 'text', value: o.value || '', autocomplete: o.auto || 'off', required: o.required !== false,
      spellcheck: 'false', autocapitalize: o.caps || 'off', autocorrect: 'off', maxlength: o.max || null, placeholder: o.ph || null,
    });
    return { input, row: h('div', { class: 'lbl' }, h('label', { for: id }, label), input, o.hint ? h('span', { class: 'hint' }, o.hint) : null) };
  }

  // A form that runs an async action and shows the error message below it.
  function actionForm(fields, submitLabel, run, extra = []) {
    const err = h('p', { class: 'formerr', role: 'alert' });
    const btn = h('button', { class: 'btn primary', type: 'submit' }, submitLabel);
    const form = h('form', { class: 'uform' }, fields.map((f) => f.row), err, h('div', { class: 'fbtn' }, btn, extra));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      btn.disabled = true;
      try {
        await run();
      } catch (x) {
        err.textContent = x.message;
        btn.disabled = false;
      }
    });
    return form;
  }

  const PW_HINT = t('At least 10 characters. A sentence you can remember is better than a short password with digits.');
  function checkSame(a, b) {
    if (a.input.value !== b.input.value) throw new Error(t('The two passwords are not the same.'));
  }

  // The login screen replaces the whole page. After a successful login we reload the page: that way every user starts with a clean state.
  // go = { screen, person, back }: switching users from inside the app: begin at that screen, and back() returns to where you were.
  const deviceName = () => (onTv() ? 'Android TV' : /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? t('Android phone') : t('Computer'));
  function showLogin(ses, go = {}) {
    const root = $('#login');
    $('#shell').hidden = true;
    root.hidden = false;
    document.title = i18n.app;
    let screen = ses?.setup_required ? 'setup' : 'login';
    // On a TV it begins with "Who's watching?": the profiles that have already logged in on this TV once, or an ordinary login screen if
    // there is nobody yet.
    const tvp = { on: !!ses?.tv_profiles && ses?.mode === 'accounts' && !ses?.setup_required && (onTv() || !!go.screen), list: [], err: '', code: null, person: go.person || null };
    if (tvp.on) screen = go.screen || 'pick';
    // Somebody who opened an invitation link: straight to choosing a password, with the name and the code filled in.
    if (go.join && ses?.mode === 'accounts' && !ses?.setup_required) {
      tvp.on = false;
      screen = 'redeem';
    } else if (go.name && ses?.mode === 'accounts' && !ses?.setup_required && !onTv()) {
      tvp.on = false; // from the app (#login?name=…): the login screen with the name filled in
      screen = 'login';
    }

    const card = (title, lead, ...kids) => fill(root, h('div', { class: 'logincard' },
      logoBrand('loginbrand'), h('h1', {}, title), lead ? h('p', { class: 'lead' }, lead) : null, kids));
    const link = (text, to) => h('button', { class: 'linkbtn', type: 'button', onclick: () => { screen = to; draw(); } }, text);
    const done = () => {
      if (S.afterLogin) history.replaceState(null, '', S.afterLogin);
      location.reload();
    };
    // Just logged in with a password on the TV: let the TV remember you, so that next time you only choose your profile.
    const remember = async () => {
      if (!tvp.on) return;
      try {
        await api('/api/tv/remember', { name: deviceName() });
      } catch { /* not a problem: the TV then asks for your password again next time */ }
    };
    let codeKeys = null;
    const stopCodeKeys = () => {
      if (codeKeys) document.removeEventListener('keydown', codeKeys);
      codeKeys = null;
    };
    const stopPhone = () => {
      if (tvp.phone?.timer) clearInterval(tvp.phone.timer);
      tvp.phone = null;
    };

    async function choose(p) {
      tvp.err = '';
      if (p.needs_pin || p.needs_code) {
        tvp.code = null;
        tvp.person = p;
        screen = p.needs_pin ? 'pin' : onTv() ? 'code' : 'login';
        return draw();
      }
      try {
        await api('/api/tv/login', { user_id: p.id });
        done();
      } catch (e) {
        tvp.err = e.message;
        try {
          tvp.list = (await api('/api/tv/profiles')).profiles || [];
        } catch { /* the list stays as it was */ }
        draw();
      }
    }

    // On a TV the list grows by itself when somebody of the household puts themselves on it with their phone.
    let pickTimer = null;
    function watchPick() {
      clearInterval(pickTimer);
      if (!onTv() || !tvp.on) return;
      pickTimer = setInterval(async () => {
        if (screen !== 'pick' || !root.isConnected || root.hidden) return clearInterval(pickTimer);
        if (document.hidden) return;
        const list = (await api('/api/tv/profiles').catch(() => null))?.profiles;
        if (!list || screen !== 'pick' || list.map((p) => p.id).join() === tvp.list.map((p) => p.id).join()) return;
        tvp.list = list;
        draw();
      }, 6000);
    }

    function drawPick() {
      watchPick();
      const tile = (name, sub, letter, onclick, cls, who) => h('button', { class: `ptile${cls ? ` ${cls}` : ''}`, type: 'button', onclick },
        cls === 'more' ? h('span', { class: 'pavatar', 'aria-hidden': 'true' }, letter) : avatarEl(who || { name }, 76),
        h('span', { class: 'pname' }, name), sub ? h('small', {}, sub) : null);
      card(t("Who's watching?"), tvp.list.length ? null : t('Log in once with your name and password. After that you only choose your profile here.'),
        h('div', { class: 'pickgrid' },
          tvp.list.map((p) => tile(p.name, needsText(p), p.name.trim().charAt(0).toUpperCase(), () => choose(p), '', p)),
          tile(t('Other user'), null, '+', () => { screen = 'login'; draw(); }, 'more'),
          onTv() && ses?.tv_profiles ? tile(t('Use your phone'), null, icon('phone', 38), () => { screen = 'phone'; draw(); }, 'more') : null),
        h('p', { class: 'formerr', role: 'alert' }, tvp.err));
    }

    // The boxes for digits with keys on the screen (a remote control has no digits). full(digits) is called when all boxes are filled; what
    // it throws is shown and the boxes are emptied. ready() = may something be typed already?
    function codePad({ title, lead, n, full, st, extra, under, ready = () => true }) {
      const boxes = Array.from({ length: n }, () => h('span', { class: 'cbox' }));
      const msg = h('p', { class: 'formerr', role: 'alert' });
      const paint = () => {
        boxes.forEach((b, i) => {
          b.textContent = st.digits[i] ? (st.hide ? '•' : st.digits[i]) : '';
          b.classList.toggle('on', i === st.digits.length);
        });
        msg.textContent = st.msg;
      };
      const press = async (d) => {
        if (st.busy || !ready()) return;
        st.msg = '';
        if (d === 'del') st.digits = st.digits.slice(0, -1);
        else if (st.digits.length < n) st.digits += d;
        paint();
        if (st.digits.length < n) return;
        st.busy = true;
        try {
          return void await full(st.digits);
        } catch (e) {
          st.msg = e.message;
          st.digits = '';
        }
        st.busy = false;
        paint();
      };
      const key = (label, run) => h('button', { class: 'btn', type: 'button', onclick: run }, label);
      card(title, lead,
        h('div', { class: 'cboxes', 'aria-live': 'polite' }, boxes),
        msg,
        h('div', { class: 'keypad' },
          ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d, () => press(d))),
          key(t('Clear'), () => press('del')), key('0', () => press('0')), extra ? key(...extra) : h('span')),
        under);
      root.firstElementChild?.classList.add('codecard'); // on the TV: text on the left, keys on the right
      codeKeys = (e) => {
        if (/^[0-9]$/.test(e.key)) press(e.key);
        else if (e.key === 'Backspace') press('del');
      };
      document.addEventListener('keydown', codeKeys);
      paint();
      return paint;
    }

    // The administrator logs in on the TV with a 6-digit code that appears on their phone.
    function drawCode() {
      const st = (tvp.code ||= { id: null, digits: '', msg: '', busy: false });
      const fresh = async () => {
        st.digits = '';
        st.msg = '';
        st.id = null;
        paint();
        try {
          st.id = (await api('/api/tv/link', {})).id;
        } catch (e) {
          st.msg = e.message;
        }
        paint();
      };
      const paint = codePad({
        title: t('Log in with a code'), lead: t('Open {app} on your phone. A “A TV wants to log in” message appears there. Tap Show code and enter the 6 digits here.'),
        n: 6, st, ready: () => !!st.id, extra: [t('New code'), () => fresh()],
        full: async (code) => { await api('/api/tv/link/confirm', { id: st.id, code, name: 'Android TV' }); done(); },
        under: link(t("Back to Who's watching?"), 'pick'),
      });
      if (!st.id) fresh();
    }

    // Log in with the phone: the TV shows a code (and a QR code that opens the right page), whoever enters it on their phone logs the TV in as
    // themselves. The TV looks every two seconds whether that has happened.
    function drawPhone() {
      const st = (tvp.phone = { id: null, code: '', msg: '', timer: null });
      const codeEl = h('div', { class: 'tvbig', 'aria-live': 'polite' });
      const qrHold = h('div', { class: 'qrhold' });
      const msg = h('p', { class: 'formerr', role: 'alert' });
      const paint = () => {
        codeEl.textContent = st.code ? `${st.code.slice(0, 3)} ${st.code.slice(3)}` : '…';
        fill(qrHold, st.code ? qrEl(`${location.origin}/#tv?code=${st.code}`, t('QR code to link this TV')) : null);
        msg.textContent = st.msg;
      };
      const fresh = async () => {
        st.id = null;
        st.code = '';
        st.msg = '';
        paint();
        try {
          const r = await api('/api/tv/code', { name: deviceName() });
          st.id = r.id;
          st.code = r.code;
        } catch (e) {
          st.msg = e.message;
        }
        paint();
      };
      const poll = async () => {
        if (!st.id) return;
        try {
          const r = await api('/api/tv/code/poll', { id: st.id, name: deviceName() });
          if (r.state === 'done') {
            stopPhone();
            done();
          } else if (r.state === 'expired') fresh();
        } catch (e) {
          st.id = null;
          st.msg = e.message;
          paint();
        }
      };
      card(t('Log in with your phone'), t('Open {app} on your phone and log in there. Choose Settings, Account, Link a TV and enter this code. Or scan the QR code with the camera of your phone.'),
        h('div', { class: 'phonegrid' },
          h('div', { class: 'phoneleft' }, codeEl, msg, h('div', { class: 'fbtn' }, h('button', { class: 'btn', type: 'button', onclick: () => fresh() }, t('New code')))),
          qrHold),
        backLink());
      root.firstElementChild?.classList.add('phonecard');
      st.timer = setInterval(poll, 2000);
      paint();
      fresh();
    }

    // Whoever set a PIN chooses themselves with it.
    function drawPin() {
      const p = tvp.person;
      codePad({
        title: t('PIN of {name}', { name: p.name }), lead: null, n: 4, st: { digits: '', msg: '', busy: false, hide: true },
        full: async (pin) => { await api('/api/tv/login', { user_id: p.id, pin }); done(); },
        under: [link(t('Log in with your password'), 'login'), backLink()],
      });
    }
    const backLink = () => (go.back ? h('button', { class: 'linkbtn', type: 'button', onclick: () => { stopCodeKeys(); fill(root); go.back(); } }, t('Back')) : link(t("Back to Who's watching?"), 'pick'));

    function draw() {
      stopCodeKeys();
      stopPhone();
      if (ses?.mode === 'header') {
        card(t('You were not recognised'),
          ses.error || t('Your reverse proxy did not pass you on as a user of {app}.'),
          h('p', { class: 'hint' }, t('Ask the admin for an account with exactly your login name.')),
          h('button', { class: 'btn', type: 'button', onclick: () => location.reload() }, t('Try again')));
      } else if (screen === 'pick') {
        drawPick();
      } else if (screen === 'pin' && tvp.person) {
        drawPin();
      } else if (screen === 'code') {
        drawCode();
      } else if (screen === 'phone') {
        drawPhone();
      } else if (screen === 'setup') {
        const name = inputRow('l-name', t('Your name'), { auto: 'username', max: '40', value: /^(Ik|Me)$/.test(ses.setup_user || '') ? '' : ses.setup_user || '', ph: t('For example Anna') });
        const code = inputRow('l-code', t('Setup code'), { auto: 'off', caps: 'characters', ph: 'XXXX-XXXX-XXXX', max: '20' });
        const pw = inputRow('l-pw', t('Choose a password'), { type: 'password', auto: 'new-password', hint: PW_HINT, max: '200' });
        const pw2 = inputRow('l-pw2', t('Once more'), { type: 'password', auto: 'new-password', max: '200' });
        card(t('Welcome to {app}'),
          h('span', {}, t("Create the admin account here. The setup code is in the server's log."), h('br'), 'Docker: ', h('code', {}, `docker logs ${i18n.slug}`), h('br'), 'Proxmox: ', h('code', {}, `journalctl -u ${i18n.slug} -n 30`)),
          actionForm([name, code, pw, pw2], t('Choose a password and get started'), async () => {
            checkSame(pw, pw2);
            await api('/api/setup', { code: code.input.value, password: pw.input.value, name: name.input.value });
            store.set(`${i18n.slug}.name`, name.input.value.trim());
            done();
          }));
      } else if (screen === 'redeem') {
        const j = go.join;
        const name = inputRow('l-name', t('Your name'), { auto: 'username', max: '40', value: j?.name || store.get(`${i18n.slug}.name`) || '' });
        const code = inputRow('l-code', t('Code from the admin'), { caps: 'characters', ph: 'XXXX-XXXX-XXXX', max: '20', value: j?.code || '' });
        const pw = inputRow('l-pw', t('Choose a password'), { type: 'password', auto: 'new-password', hint: PW_HINT, max: '200' });
        const pw2 = inputRow('l-pw2', t('Once more'), { type: 'password', auto: 'new-password', max: '200' });
        const offer = h('div', { class: 'appoffer', hidden: true });
        offerApp(offer, j);
        card(j?.name ? t('Welcome, {name}!', { name: j.name }) : t('I received a code'),
          j?.name ? t('Your name and code are filled in already. Choose a password and you are in.') : t('The admin gave you a code for a new account, or because you forgot your password. Choose your own password here.'),
          offer,
          actionForm([name, code, pw, pw2], t('Choose a password and log in'), async () => {
            checkSame(pw, pw2);
            const r = await api('/api/redeem', { name: name.input.value, code: code.input.value, password: pw.input.value });
            store.set(`${i18n.slug}.name`, name.input.value.trim());
            if (r?.welcome && !onTv()) store.set(WELCOME_KEY, '1'); // a new account: "Get started" opens after logging in
            await remember();
            done();
          }),
          link(t('Back to log in'), 'login'));
      } else {
        const name = inputRow('l-name', t('Name'), { auto: 'username', max: '40', value: tvp.person ? tvp.person.name : go.name || (go.screen ? '' : store.get(`${i18n.slug}.name`) || '') });
        const pw = inputRow('l-pw', t('Password'), { type: 'password', auto: 'current-password', max: '200' });
        card(t('Log in'), ses?.setup_required ? null : t('Log in to open your watchlist.'),
          actionForm([name, pw], t('Log in'), async () => {
            await api('/api/login', { name: name.input.value, password: pw.input.value });
            store.set(`${i18n.slug}.name`, name.input.value.trim());
            await remember();
            done();
          }),
          link(t('I received a code'), 'redeem'),
          tvp.on && onTv() && ses?.tv_profiles ? link(t('Log in with your phone'), 'phone') : null,
          tvp.on && onTv() ? link(t('Admin: log in with a code from my phone'), 'code') : null,
          tvp.on ? backLink() : null);
      }
      const inputs = [...root.querySelectorAll('input')];
      // On a TV the focus first chooses a button (a field only opens the keyboard after OK), otherwise the first empty field.
      const target = tvp.on && !inputs.length ? root.querySelector('.ptile, .keypad .btn, .phonecard .btn') : (inputs.find((i) => !i.value) || inputs[0]);
      target?.focus({ preventScroll: true });
    }

    if (go.screen || !ses?.tv_profiles || ses?.mode !== 'accounts' || ses?.setup_required) return draw();
    // Fetch the profiles of this TV and only then draw, so that the tiles are there right away. A phone or computer only has them when
    // somebody added a user there.
    api('/api/tv/profiles').then((r) => { tvp.list = r.profiles || []; }).catch(() => { tvp.list = []; }).then(() => {
      if (!tvp.on && tvp.list.length) {
        tvp.on = true;
        screen = 'pick';
      }
      draw();
    });
  }

  // What it takes to choose somebody on this device, in words (nothing = one tap).
  const needsText = (p) => (p.needs_pin ? t('with PIN') : !p.needs_code ? null : onTv() ? t('with a code from your phone') : t('with password'));

  /* ---- switching users: your own picture opens this ---- */

  async function openSwitch() {
    let list = [];
    if (S.session?.tv_profiles) {
      try {
        list = (await api('/api/tv/profiles')).profiles || [];
      } catch { /* then only the buttons below */ }
    }
    const others = list.filter((p) => p.id !== S.me.id);
    const again = () => {
      // Lists and settings are personal; a title or Discover you can go on looking at.
      if (!/^#discover\b/.test(location.hash)) history.replaceState(null, '', '#discover');
      location.reload();
    };
    const go = (screen, person) => {
      const back = () => {
        $('#login').hidden = true;
        $('#shell').hidden = false;
        $('#userlabel').focus();
      };
      if (!/^#discover\b/.test(location.hash)) S.afterLogin = '#discover';
      showLogin(S.session, { screen, person, back });
    };
    const choose = async (p, btn, close) => {
      if (p.needs_pin || p.needs_code) {
        close();
        return go(p.needs_pin ? 'pin' : onTv() ? 'code' : 'login', p);
      }
      btn.disabled = true;
      try {
        await api('/api/tv/login', { user_id: p.id });
        again();
      } catch (e) {
        btn.disabled = false;
        toast(e.message, 'error');
      }
    };
    // Adding somebody: from then on this device knows both, so that switching goes without a password. That is said first.
    const add = async (close) => {
      close();
      if (!onTv() && !list.some((p) => p.id === S.me.id) && !(await askYesNo({
        title: t('Switch without a password on this device?'),
        text: t('You and whoever logs in now are then listed here. Only do this on a device of your household. With a PIN (Settings, Account) nobody else can choose you.'),
        yes: t('Yes, go on'), no: t('Cancel'),
      }))) return;
      try {
        await api('/api/tv/remember', { name: deviceName() });
      } catch (e) {
        return void toast(e.message, 'error');
      }
      go('login', null);
    };
    const tile = (p, sub, onclick, extra = {}) => h('button', { class: 'ptile', type: 'button', onclick, ...extra }, avatarEl(p, 60), h('span', { class: 'pname' }, p.name), sub ? h('small', {}, sub) : null);
    openSheet({
      title: others.length || S.cfg.several_users ? t("Who's watching?") : S.me.name,
      draw: (close) => [
        h('div', { class: 'pickgrid' },
          others.map((p) => tile(p, needsText(p), (e) => choose(p, e.currentTarget, close))),
          tile(S.me, t('now'), close, { 'aria-current': 'true' }),
          S.session?.tv_profiles ? h('button', { class: 'ptile more', type: 'button', onclick: () => add(close) },
            h('span', { class: 'pavatar', 'aria-hidden': 'true' }, '+'), h('span', { class: 'pname' }, t('Other user'))) : null),
        S.me.admin && !S.me.has_pin && S.session?.tv_profiles && others.length
          ? h('p', { class: 'note' }, t('Set a PIN under Settings, Account. Then you can also switch back to yourself without a password or code.')) : null,
        h('div', { class: 'fbtn' },
          h('button', { class: 'btn', type: 'button', onclick: () => { close(); location.hash = 'settings'; } }, t('Settings')),
          S.session?.mode === 'accounts' ? h('button', { class: 'btn', type: 'button', onclick: logOut }, t('Log out')) : null),
      ],
    });
  }
  // On a phone or computer logging out also takes you off the list to switch to; a TV always asks who is watching.
  async function logOut() {
    try {
      await api('/api/logout', { forget: !onTv() });
      location.hash = '';
      location.reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  // The session is no longer valid: fetch the state of affairs and show the login screen.
  function loggedOut() {
    if (S.loggedOut) return;
    S.loggedOut = true;
    clearTimeout(pollTimer);
    api('/api/session').then((s) => showLogin(s)).catch(() => showLogin({ mode: 'accounts' }));
  }

  function showFatal(message) {
    const root = $('#login');
    $('#shell').hidden = true;
    root.hidden = false;
    fill(root, h('div', { class: 'logincard' },
      logoBrand('loginbrand'), h('h1', {}, t('{app} is unreachable')), h('p', { class: 'lead' }, message),
      h('button', { class: 'btn primary', type: 'button', onclick: () => location.reload() }, t('Try again'))));
  }

  // "My account": for everyone. Own name, password, Plex token and logging out.
  function accountBox() {
    const me = S.me;
    const accounts = S.session?.mode === 'accounts';
    const box = h('div');

    const name = inputRow('a-name', t('Name'), { value: me.name, max: '40', auto: 'off' });
    const token = inputRow('a-token', t('Plex token'), {
      type: 'password', auto: 'new-password', required: false,
      ph: me.has_plex ? t('Set, leave empty to keep it') : t('Your Plex token (not needed if the admin does it)'),
    });
    const clear = me.has_plex ? h('input', { type: 'checkbox', id: 'a-clear' }) : null;
    const wb = h('input', { type: 'checkbox', id: 'a-wb', checked: me.writeback });
    const profile = actionForm([name, token], t('Save'), async () => {
      const body = { name: name.input.value.trim(), writeback: wb.checked };
      if (token.input.value.trim()) body.plex_token = token.input.value.trim();
      else if (clear?.checked) body.plex_token = '';
      await api('/api/me', body, 'PUT');
      await refreshUsers();
      toast(t('Saved'));
      renderView();
    });
    profile.insertBefore(h('span', { class: 'check' }, wb, h('label', { for: 'a-wb' }, t('Write watch status and resume points back to Plex, Jellyfin and Kodi'))), profile.querySelector('.formerr'));
    if (clear) profile.insertBefore(h('span', { class: 'check' }, clear, h('label', { for: 'a-clear' }, t('Clear my Plex token'))), profile.querySelector('.formerr'));

    const rights = [];
    if (me.admin) rights.push(h('span', { class: 'pill role' }, t('Admin')));
    if (S.cfg.kodi) rights.push(h('span', { class: 'pill kodi' }, me.can_kodi ? t('May watch via Kodi') : t('No Kodi')));
    if (S.cfg.radarr || S.cfg.sonarr) rights.push(h('span', { class: 'pill arr' }, me.can_request ? t('May request') : t('May not request')));

    const current = inputRow('p-cur', t('Current password'), { type: 'password', auto: 'current-password', max: '200' });
    const pw = inputRow('p-new', t('New password'), { type: 'password', auto: 'new-password', hint: PW_HINT, max: '200' });
    const pw2 = inputRow('p-new2', t('Once more'), { type: 'password', auto: 'new-password', max: '200' });
    const change = actionForm([current, pw, pw2], t('Change password'), async () => {
      checkSame(pw, pw2);
      await api('/api/me/password', { current: current.input.value, password: pw.input.value }, 'PUT');
      for (const f of [current, pw, pw2]) f.input.value = '';
      toast(t('Password changed. Other devices have been logged out.'));
      change.querySelector('button[type=submit]').disabled = false;
    });

    // A PIN: to choose yourself on a device that knows you.
    const pinPw = inputRow('n-cur', t('Current password'), { type: 'password', auto: 'current-password', max: '200' });
    const pinIn = inputRow('n-pin', t('New PIN (4 digits)'), { type: 'password', auto: 'off', max: '4' });
    pinIn.input.inputMode = 'numeric';
    const savePin = async (pin) => {
      await api('/api/me/pin', { current: pinPw.input.value, pin }, 'PUT');
      await refreshUsers();
      toast(pin ? t('PIN saved') : t('PIN removed'));
      renderView();
    };
    const pinForm = actionForm([pinPw, pinIn], t('Save PIN'), () => savePin(pinIn.input.value.trim()), me.has_pin ? [h('button', { class: 'btn', type: 'button', onclick: async () => {
      try {
        await savePin('');
      } catch (e) {
        toast(e.message, 'error');
      }
    } }, t('Remove PIN'))] : []);

    // Every part looks the same: what it is, how it is now, and a button to change it. Only one is open at a time.
    const rows = h('div', { class: 'arows' });
    const part = (title, now, content) => {
      const body = h('div', { class: 'abody', hidden: true });
      const btn = h('button', { class: 'btn small', type: 'button', 'aria-expanded': 'false', 'aria-label': `${title}: ${t('Change')}` }, t('Change'));
      const open = (on) => {
        body.hidden = !on;
        btn.textContent = on ? t('Close') : t('Change');
        btn.setAttribute('aria-expanded', String(on));
        if (on && !body.childElementCount) append(body, [content()]);
      };
      btn.addEventListener('click', () => {
        const on = body.hidden;
        for (const x of rows.children) x.close();
        open(on);
      });
      const row = h('div', { class: 'urow' }, h('div', { class: 'ahead' }, h('div', { class: 'sinfo' }, h('b', {}, title), h('small', {}, now)), btn), body);
      row.close = () => open(false);
      rows.append(row);
    };
    const picNow = h('span');
    const drawPic = () => fill(picNow, avatarEl(S.me, 36));
    drawPic();
    part(t('Profile picture'), picNow, () => avatarPicker(me, drawPic, true));
    part(t('My details'), me.name, () => profile);
    if (accounts) part(t('Password'), t('Set'), () => change);
    if (accounts && S.session?.tv_profiles) {
      part(t('Link a TV'), t('Log in on a TV with your phone'), () => h('div', {},
        h('p', { class: 'note' }, t('Linking a TV is now under Kodi and TV, together with everything else about TVs and Kodi.')),
        h('a', { class: 'btn small', href: '#settings/kodi' }, t('Open Kodi and TV'))));
    }
    if (accounts && S.session?.tv_profiles) {
      part(t('PIN to switch users'), me.has_pin ? t('Set') : t('Not set'), () => h('div', {},
        h('p', { class: 'note' }, me.has_pin ? t('You have a PIN. On a device that knows you, you choose yourself with it.') : t('With a PIN you choose yourself on a TV or a shared device, without a password or a code. Without one, everybody who uses that device can choose you there (except an admin).')), pinForm));
    }

    append(box, [
      rights.length ? h('div', { class: 'pills' }, rights) : null,
      rows,
      h('div', { class: 'fbtn' }, h('a', { class: 'btn small', href: '#settings/welcome' }, t('Get started: app, apps and TV')),
        h('button', { class: 'btn small', type: 'button', onclick: () => openTour() }, t('Tour of the menus'))),
      accounts ? h('div', { class: 'fbtn' },
        h('button', {
          class: 'btn', type: 'button',
          onclick: logOut,
        }, t('Log out')),
        h('button', {
          class: 'btn', type: 'button',
          onclick: async () => {
            try {
              await api('/api/me/logout-others', {});
              toast(t('All other devices have been logged out'));
            } catch (e) {
              toast(e.message, 'error');
            }
          },
        }, t('Log out on other devices'))) : null,
    ]);
    box.className = 'acct';
    return box;
  }

  // What to fill in at "Add network location" in Kodi, with the names that Kodi has for the fields.
  function kodiSource(folder) {
    const u = new URL(folder);
    const https = u.protocol === 'https:';
    return [
      [t('Protocol'), https ? t('Web server directory (HTTPS)') : t('Web server directory (HTTP)')],
      [t('Server address'), u.hostname],
      [t('Remote path'), u.pathname.replace(/^\/|\/$/g, '')],
      [t('Port'), u.port || (https ? '443' : '80')],
      [t('Username and password'), t('leave empty')],
    ];
  }

  // The add-on for Kodi: how to install it, the code when a Kodi asks to be linked, and which ones are linked. Everybody links their own account.
  // full = with how to install it, for the administrator. Somebody else sees nothing at all until a Kodi asks something or is linked.
  function kodiAddonBox(full = true) {
    const outer = h('div', { hidden: !full });
    const box = h('div', { class: 'appbox pubbox' }, h('p', { class: 'note' }, t('Loading…')));
    const codes = new Map(); // request -> code, only kept on this screen
    let last = '';
    let naming = null; // the linked Kodi that is getting another name
    const nameForm = (l, d) => {
      const field = h('input', { class: 'field', id: 'kodi-name', maxlength: '40', autocomplete: 'off', value: l.name, placeholder: t('For example Living room') });
      const go = h('button', { class: 'btn small primary', type: 'submit' }, t('Save'));
      return h('li', { class: 'sugg invite' }, h('form', { class: 'lform', novalidate: true, onsubmit: (e) => {
        e.preventDefault();
        act(go, async () => { await api(`/api/kodi-addon/links/${l.id}`, { name: field.value }, 'PUT'); naming = null; });
      } },
      h('label', { class: 'lbl', for: 'kodi-name' }, t('Name'), field),
      h('div', { class: 'uact' }, go, h('button', { class: 'btn small', type: 'button', onclick: () => { naming = null; draw(d); } }, t('Cancel')))));
    };
    const act = async (btn, fn) => {
      btn.disabled = true;
      try {
        await fn();
        last = '';
        await look();
      } catch (e) {
        toast(e.message, 'error');
      }
      btn.disabled = false;
    };
    const button = (text, fn, cls = '') => h('button', { class: `btn small ${cls}`, type: 'button', onclick: (e) => act(e.currentTarget, fn) }, text);
    function draw(d) {
      const requests = d.requests.map((r) => {
        const code = codes.get(r.id);
        return h('li', { class: 'sugg invite' },
          h('div', { class: 'sinfo' }, h('b', {}, t('{name} wants to link your account', { name: r.name })), h('small', {}, r.ip)),
          code ? h('p', {}, h('span', { class: 'tvcode' }, `${code.slice(0, 3)} ${code.slice(3)}`), ' ', t('Enter this code in Kodi.')) : null,
          h('div', { class: 'uact' },
            code ? null : button(t('Show code'), async () => { codes.set(r.id, (await api(`/api/kodi-addon/requests/${r.id}`, {})).code); }, 'primary'),
            button(t('Decline'), () => api(`/api/kodi-addon/requests/${r.id}`, undefined, 'DELETE'))));
      });
      const links = d.links.map((l) => (naming === l.id ? nameForm(l, d) : h('li', { class: 'sugg invite' },
        h('div', { class: 'sinfo' }, h('b', {}, l.name), h('small', {}, t('Linked on {date}', { date: new Date(l.created_at).toLocaleDateString(i18n.locale, { day: 'numeric', month: 'long', year: 'numeric' }) }))),
        h('div', { class: 'uact' },
          h('button', { class: 'btn small', type: 'button', onclick: () => { naming = l.id; draw(d); $('#kodi-name', box)?.focus(); } }, t('Change name')),
          button(t('Unlink'), () => api(`/api/kodi-addon/links/${l.id}`, undefined, 'DELETE'))))));
      outer.hidden = !full && !requests.length && !links.length;
      fill(box,
        requests.length ? h('ul', { class: 'suggs' }, requests) : null,
        links.length ? h('ul', { class: 'suggs' }, links) : null,
        !full ? null : h('details', { class: 'help', open: !links.length && !requests.length },
          h('summary', {}, t('Install the add-on in Kodi 21')),
          h('ol', {},
            h('li', {}, t('In Kodi: Settings, System, Add-ons. Switch on Unknown sources.')),
            h('li', {}, t('In Kodi: Settings, File manager, Add source. Choose Browse and then Add network location. Fill in:'),
              h('dl', { class: 'kv' }, kodiSource(d.folder).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
              t('Choose OK, select the new address in the list and choose OK again. Give the source a name, for example {app}.')),
            h('li', {}, t('In Kodi: Settings, Add-ons, Install from zip file. Choose the source you added and the file {file}.', { file: d.file })),
            h('li', {}, t('Open {app} under Add-ons, Video add-ons. Kodi then asks for a code, and it appears here.'))),
          // A TV has nothing to download a file with: there Kodi always gets it from the address.
          onTv() ? null : h('p', { class: 'note' }, t('Kodi on this device? Then you can also download the file and choose it there.')),
          onTv() ? null : h('p', {}, h('a', { class: 'btn small', href: `/kodi/${d.file}`, download: d.file }, t('Download the add-on')))),
        onTv() && APP ? h('p', {}, h('button', { class: 'btn small', type: 'button', onclick: () => openNative(KODI_APP, '') }, t('Open Kodi'))) : null);
    }
    // As long as this screen is open, look every few seconds whether a Kodi asks something.
    async function look() {
      try {
        const d = await api('/api/kodi-addon');
        const now = JSON.stringify([d, [...codes.keys()]].map((x) => (x.requests ? { ...x, requests: x.requests.map((r) => r.id) } : x)));
        if (naming !== null && last) return; // do not take away what is being typed
        if (now !== last) draw(d);
        last = now;
      } catch (e) {
        if (!last) fill(box, h('p', { class: 'formerr' }, e.message));
      }
    }
    look();
    const timer = setInterval(() => {
      if (!box.isConnected) clearInterval(timer);
      else if (document.visibilityState === 'visible') look();
    }, 3000);
    return append(outer, [h('h2', {}, full ? t('Add-on for Kodi') : t('Kodi on the TV'), roleBadge(false)),
      h('p', { class: 'lead' }, !full ? t('What you watch in this Kodi is kept up to date for your own account.') : t('With the add-on for Kodi you open your lists on the TV with the remote control, and what you watch in Kodi is kept up to date for your own account. Each person links their own account.')), box]), outer;
  }

  // Cards per row: Automatic or 3 up to and including 8. Works right away, without saving.
  function colsBox() {
    const box = h('div', { class: 'colpick', role: 'group', 'aria-label': t('Cards per row') });
    const cur = Number(document.documentElement.dataset.cols) || 0;
    const mk = (n, label) => {
      const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(cur === n) }, label);
      b.addEventListener('click', () => {
        setCols(n);
        for (const x of box.children) x.setAttribute('aria-pressed', String(x === b));
      });
      return b;
    };
    box.append(mk(0, t('Automatic')), ...COLS.map((n) => mk(n, String(n))));
    return box;
  }

  // Languages you do not want in Discover, for films and series together or separately. Belongs to the person, so it applies on every device.
  // You tap as many as you like; they are saved together a moment later (flush() = right now, for when the sheet closes).
  const LANGS = ['ar', 'bn', 'cs', 'da', 'de', 'el', 'en', 'es', 'fa', 'fi', 'fr', 'he', 'hi', 'hu', 'id', 'it', 'ja', 'kn', 'ko', 'ml', 'ms', 'nl', 'no', 'pa', 'pl', 'pt', 'ro', 'ru', 'sv', 'ta', 'te', 'th', 'tl', 'tr', 'uk', 'ur', 'vi', 'zh'];
  function langsBox(onChange = () => {}) {
    const cur = hiddenLangs();
    let scope = ['movie', 'tv'];
    let timer = 0;
    let saving = Promise.resolve();
    const flush = () => {
      if (timer) {
        clearTimeout(timer);
        timer = 0;
        const v = { movie: [...cur.movie], tv: [...cur.tv] };
        saving = saving.then(() => api('/api/me', { hide_langs: v }, 'PUT')).then((me) => { S.me = me; }, (e) => toast(e.message, 'error'));
      }
      return saving;
    };
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(flush, 700);
      onChange(new Set([...cur.movie, ...cur.tv]).size);
      draw();
    };
    const all = [...new Set([...LANGS, ...cur.movie, ...cur.tv])].map((c) => [c, langName(c)]).sort((x, y) => x[1].localeCompare(y[1]));
    const scopes = [[['movie', 'tv'], t('Movies and series')], [['movie'], t('Movies only')], [['tv'], t('Series only')]].map(([types, label]) => {
      const b = h('button', { class: 'chip', type: 'button', onclick: () => { scope = types; draw(); } }, label);
      return [b, types];
    });
    const chips = all.map(([code, name]) => {
      const part = h('small', {});
      const b = h('button', { class: 'chip', type: 'button', onclick: () => {
        const on = !scope.every((k) => cur[k].includes(code));
        for (const k of scope) cur[k] = on ? [...new Set([...cur[k], code])] : cur[k].filter((c) => c !== code);
        changed();
      } }, name, part);
      return [b, code, part];
    });
    const none = h('button', { class: 'btn small', type: 'button', onclick: () => { cur.movie = []; cur.tv = []; changed(); } }, t('Show all languages'));
    // Only what is pressed changes, so that the focus and the place on the screen stay as they were.
    function draw() {
      for (const [b, types] of scopes) b.setAttribute('aria-pressed', String(types.join() === scope.join()));
      for (const [b, code, part] of chips) {
        const [m, s] = [cur.movie.includes(code), cur.tv.includes(code)];
        b.setAttribute('aria-pressed', String(scope.every((k) => cur[k].includes(code))));
        part.textContent = m !== s && scope.length === 2 ? (m ? t('Movies') : t('Series')) : '';
      }
      none.disabled = !cur.movie.length && !cur.tv.length;
    }
    draw();
    const el = h('div', { class: 'langbox' },
      h('div', { class: 'fopts', role: 'group', 'aria-label': t('Applies to') }, scopes.map(([b]) => b)),
      h('div', { class: 'fopts', role: 'group', 'aria-label': t('Hide languages') }, chips.map(([b]) => b)), none);
    return { el, flush };
  }

  // The TVs on which titles can be opened: pair one (the TV shows a code), rename or remove it.
  function openTvBox() {
    const box = h('div', { class: 'appbox pubbox' }, h('p', { class: 'note' }, t('Loading…')));
    let state = null; // null = the list, { pairing, name } = waiting for the code
    let list = [];
    const err = h('p', { class: 'formerr', role: 'alert' });
    const done = async (r, text) => {
      list = (await api('/api/tvs').catch(() => r)).tvs; // (the answer of a change has no status per TV)
      state = null;
      draw();
      if (text) toast(text);
      S.cfg = await api('/api/config').catch(() => S.cfg);
    };
    const run = async (btn, fn) => {
      err.textContent = '';
      btn.disabled = true;
      try {
        await fn();
      } catch (e) {
        err.textContent = e.message;
        if (e.status === 410) { state = null; draw(); }
      }
      btn.disabled = false;
    };
    function draw() {
      if (state) {
        const code = h('input', { class: 'field', id: 'tv-code', maxlength: '8', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'A1B2C3' });
        const go = h('button', { class: 'btn small primary', type: 'submit' }, t('Pair'));
        const form = h('form', { class: 'lform', novalidate: true },
          h('label', { class: 'lbl', for: 'tv-code' }, t('The code on {name}', { name: state.name }), code),
          h('p', { class: 'note' }, t('The TV shows six characters: digits and the letters A to F.')), err,
          h('div', { class: 'uact' }, go, h('button', { class: 'btn small', type: 'button', onclick: () => { state = null; err.textContent = ''; draw(); } }, t('Cancel'))));
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          run(go, async () => done(await api(`/api/tvs/pair/${state.pairing}`, { code: code.value }), t('The TV is paired.')));
        });
        fill(box, form);
        return code.focus();
      }
      const name = h('input', { class: 'field', id: 'tv-name', maxlength: '40', autocomplete: 'off', placeholder: t('For example Living room') });
      const host = h('input', { class: 'field', id: 'tv-host', inputmode: 'decimal', autocomplete: 'off', placeholder: '192.168.1.40' });
      const go = h('button', { class: 'btn small primary', type: 'submit' }, t('Pair a TV'));
      const form = h('form', { class: 'lform', novalidate: true },
        h('label', { class: 'lbl', for: 'tv-name' }, t('Name'), name),
        h('label', { class: 'lbl', for: 'tv-host' }, t('IP address of the TV'), host),
        h('p', { class: 'note' }, t('On the TV under Settings, Network. Reserve the address in your router, so that it stays the same.')), err,
        h('div', { class: 'uact' }, go));
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        run(go, async () => {
          const r = await api('/api/tvs/pair', { name: name.value, host: host.value });
          state = { pairing: r.pairing, name: name.value.trim() };
          draw();
        });
      });
      fill(box,
        list.length ? h('ul', { class: 'suggs' }, list.map((x) => h('li', { class: 'sugg invite tvcard' },
          h('div', { class: 'sinfo' }, h('b', {}, x.name), h('small', {}, x.host)),
          h('ul', { class: 'tvfacts' }, tvFacts(x)),
          h('div', { class: 'uact' },
            (x.kodis || []).map((k) => h('button', { class: 'btn small', type: 'button', onclick: (e) => testKodi(e.currentTarget, k) }, (x.kodis.length > 1 ? t('Test {name}', { name: k.name }) : t('Test Kodi')))),
            h('button', { class: 'btn small', type: 'button', onclick: async (e) => {
              const btn = e.currentTarget;
              if (await askYesNo({ title: t('Remove {name}?', { name: x.name }), text: t('Titles can no longer be opened on this TV until you pair it again.'), yes: t('Remove'), no: t('Cancel') })) run(btn, async () => done(await api(`/api/tvs/${x.id}`, undefined, 'DELETE')));
            } }, t('Remove')))))) : h('p', { class: 'note' }, t('No TV is paired yet.')),
        h('p', { class: 'note tvresult', role: 'status' }),
        form);
    }
    api('/api/tvs').then((r) => { list = r.tvs; draw(); }).catch((e) => fill(box, h('p', { class: 'formerr' }, e.message)));
    return box;
  }

  // What the administrator wants to know about a paired TV at a glance: is it paired, does a Kodi run on it, has the app of this server been seen there.
  function tvFacts(x) {
    const facts = [h('li', { class: 'ok' }, t('Paired: {app} can switch it on and open titles on it.'))];
    if (S.cfg.kodi) {
      facts.push(x.kodis?.length
        ? h('li', { class: 'ok' }, t('Kodi on this TV: {names}', { names: x.kodis.map((k) => k.name).join(', ') }))
        : h('li', {}, t('No Kodi runs on this TV, as far as {app} can tell. Give your Kodi the address of this TV and {app} sees that they belong together.')));
    }
    facts.push(x.app
      ? h('li', { class: 'ok' }, t('{app} app on the TV: last used {when}', { when: ago(x.app.seen) }))
      : h('li', { class: x.kodis?.length ? 'warn' : '' }, x.kodis?.length
        ? t('The {app} app has not been seen on this TV. Without it, Kodi is started through the Play Store, and since a Play Store update that no longer works on many TVs. Install the app on the TV (Settings, App).')
        : t('The {app} app has not been seen on this TV.')));
    return facts;
  }

  // Tests one Kodi and says what came out next to the TV.
  async function testKodi(btn, k) {
    const out = btn.closest('.appbox')?.querySelector('.tvresult');
    btn.disabled = true;
    if (out) out.textContent = t('Testing connection…');
    try {
      const r = await api('/api/server-settings/test', { group: k.id });
      if (out) { out.textContent = `${k.name}: ${r.ok ? t('works') : t('does not work')}. ${r.message || ''}`; out.className = `note tvresult${r.ok ? '' : ' warn'}`; }
    } catch (e) {
      if (out) { out.textContent = e.message; out.className = 'note tvresult warn'; }
    }
    btn.disabled = false;
  }

  // The badge next to a heading: who this part is for.
  const roleBadge = (admin) => (admin ? h('span', { class: 'pill role' }, t('Admin')) : h('span', { class: 'pill' }, t('Everyone')));

  // "Kodi and TV": everything about TVs and Kodi in one place, in the order in which it is set up, with for each part who it is for.
  function tvHub(admin, connBox) {
    const accounts = S.session?.mode === 'accounts';
    const login = accounts && !!S.session?.tv_profiles;
    const block = (title, forAdmin, lead, ...body) => h('div', { class: 'hubblock' },
      h('h2', {}, title, roleBadge(forAdmin)),
      lead ? h('p', { class: 'lead' }, lead) : null,
      ...body);
    return [
      h('div', { class: 'hubintro' },
        h('h2', {}, t('How TVs and Kodi work together')),
        admin ? h('ol', { class: 'hubsteps' },
          h('li', {}, h('b', {}, t('Pair the TV.')), ' ', t('Then {app} can switch it on and open a title on it.')),
          h('li', {}, h('b', {}, t('Set up Kodi.')), ' ', t('When Kodi has the address of a paired TV, {app} sees that they belong together, and can start Kodi on that TV itself.')),
          h('li', {}, h('b', {}, t('Put the {app} app on the TV.')), ' ', t('It starts Kodi for you, and everybody can log in on the TV with their phone.'))) : null,
        h('p', { class: 'lead' }, admin
          ? t('Each part below says who it is for: you as the administrator, or everybody. Everybody else only needs to link their own account to a TV.')
          : t('Here you link your own account to a TV: on the TV choose Log in with your phone, and enter the code that appears. Pairing TVs and setting up Kodi is done by the administrator.'))),
      admin ? block(t('Your TVs'), true,
        t('Choose a title on your phone and open it on a Shield or another TV with Android TV or Google TV. Nothing has to be installed on the TV for that. Under Users you decide who may do this.'),
        openTvBox()) : null,
      admin ? block(t("Your Kodi's"), true,
        t('Give every Kodi in the house a name of its own, such as Living room or Bedroom. Under Watch you then choose where it plays.'),
        connBox) : null,
      APP && manyKodis() ? block(t('Kodi on this device'), false,
        t("You have set up several Kodi's. Which of them runs on this device itself? On a TV, {app} then starts that Kodi for you and brings you back after Stop. This only applies to this device."),
        kodiHereBox()) : null,
      accounts ? kodiAddonBox(admin) : null,
      login ? block(t('Log in on a TV with your phone'), false,
        t('On the TV choose Log in with your phone: it shows a code. Enter that code here, and the TV is logged in as you.'),
        houseTvBox(), tvCodeBox()) : null,
      login && admin ? block(t('Devices that know you'), true,
        [t("On a TV, and on a phone or computer where somebody added a user, you switch by choosing your profile. With a PIN that takes 4 digits; an admin without a PIN uses the password, or on a TV a code from the phone. "),
          t('Here you take somebody off a device, or forget a whole device.')],
        tvDevicesBox()) : null,
    ];
  }

  // Sharing lists over the internet: a port of its own on which nothing but invitations exists.
  function publicBox() {
    const box = h('div', { class: 'appbox pubbox' }, h('p', { class: 'note' }, t('Loading…')));
    const draw = (c, said) => {
      const on = h('input', { type: 'checkbox', id: 'pub-on', checked: c.on });
      const url = h('input', { class: 'field', id: 'pub-url', type: 'text', inputmode: 'url', value: c.url, placeholder: 'https://lijst.jouwnaam.synology.me', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' }); // i18n-ignore: example address
      const port = h('input', { class: 'field', id: 'pub-port', type: 'number', min: '1024', max: '65535', value: c.port });
      const out = h('p', { class: `note${said && !said.ok ? ' warn' : ''}`, role: 'status' }, said?.message || (c.error || (c.running ? t('On: port {port} is open for shared lists.', { port: c.port }) : t('Off: nothing can be reached from the internet through this port.'))));
      const busy = (v) => { for (const b of box.querySelectorAll('button')) b.disabled = v; };
      const run = async (fn) => {
        busy(true);
        try {
          await fn();
        } catch (e) {
          out.className = 'note warn';
          out.textContent = e.message;
          busy(false);
        }
      };
      fill(box,
        h('span', { class: 'check' }, on, h('label', { for: 'pub-on' }, t('Shared lists can be reached from the internet'))),
        h('label', { class: 'lbl', for: 'pub-url' }, t('Public address'), url),
        h('label', { class: 'lbl', for: 'pub-port' }, t('Port'), port),
        out,
        h('div', { class: 'uact' },
          h('button', { class: 'btn small primary', type: 'button', onclick: () => run(async () => draw(await api('/api/public-share', { on: on.checked, url: url.value, port: Number(port.value) }, 'PUT'))) }, t('Save')),
          c.on ? h('button', { class: 'btn small', type: 'button', onclick: () => run(async () => { out.textContent = t('Checking…'); draw(c, await api('/api/public-share/check', {})); }) }, t('Check the address')) : null));
    };
    api('/api/public-share').then((c) => draw(c)).catch((e) => fill(box, h('p', { class: 'formerr' }, e.message)));
    return h('div', {},
      h('h2', {}, t('Sharing lists over the internet')),
      h('p', { class: 'lead' }, t('On this port only the lists exist to which you invited someone, and only with a link and a code. Logging in, your other lists, settings, IPTV and Kodi are not there. Point your reverse proxy at this port, never at the port of {app} itself.')),
      box);
  }

  // With several Kodi's: which of them runs on this device itself (this choice only applies to this device, like the number of cards).
  function kodiHereBox() {
    const box = h('div', { class: 'colpick', role: 'group', 'aria-label': t('Kodi on this device') });
    const cur = kodiHere();
    const mk = (id, label) => {
      const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(cur === id) }, label);
      b.addEventListener('click', () => {
        if (id) store.set(`${i18n.slug}.kodihere`, id);
        else store.del(`${i18n.slug}.kodihere`);
        for (const x of box.children) x.setAttribute('aria-pressed', String(x === b));
      });
      return b;
    };
    box.append(mk(null, t('None')), ...kodiList().map((k) => mk(k.id, k.name)));
    return box;
  }

  // Android app: in the app the wifi switch and updating, in an ordinary browser a download link for the APK.
  const appInfo = { at: 0, data: null };
  async function loadAppInfo(force) {
    if (!force && appInfo.data && Date.now() - appInfo.at < 60000) return appInfo.data;
    try {
      appInfo.data = await api('/api/app');
    } catch {
      appInfo.data = { available: false };
    }
    appInfo.at = Date.now();
    return appInfo.data;
  }

  function appCapable() {
    try {
      return !!APP && typeof APP.network === 'function' && typeof APP.versionCode === 'function';
    } catch {
      return false;
    }
  }

  function appNewer(info) {
    try {
      return !!info?.available && info.version_code > APP.versionCode();
    } catch {
      return false;
    }
  }

  const mb = (bytes) => `${fmtNum(bytes / 1048576, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;

  function appBox() {
    const box = h('div', { class: 'appbox' });
    const native = appCapable();
    let timer = null;
    let upd = { state: 'idle', percent: 0, message: '' };
    let info = null;

    function netText() {
      try {
        const n = APP.network();
        return n === 'wifi' ? 'wifi' : n === 'none' ? t('no connection') : t('mobile data');
      } catch {
        return t('unknown');
      }
    }

    function stopPoll() {
      if (timer) clearInterval(timer);
      timer = null;
    }

    function poll() {
      stopPoll();
      const t0 = Date.now();
      timer = setInterval(() => {
        if (!box.isConnected || Date.now() - t0 > 15 * 60000) return stopPoll();
        try {
          upd = JSON.parse(APP.updateState());
        } catch {
          return stopPoll();
        }
        if (!['checking', 'downloading', 'installing'].includes(upd.state)) stopPoll();
        draw();
      }, 700);
    }

    async function start() {
      if (!dataOk(t('the update'))) return;
      let r;
      try {
        r = String(APP.updateApp());
      } catch (e) {
        r = `error:${e.message}`;
      }
      if (r === 'started') {
        upd = { state: 'checking', percent: 0, message: t('Checking whether a new version is available…') };
        poll();
      } else if (r === 'permission') {
        toast(t('On the screen that opens, turn on "Allow" for {app} and then tap Update again.'));
      } else if (r === 'busy') {
        poll();
      } else if (r === 'wifi') {
        dataOk(t('the update'));
      } else {
        toast(appText(r.replace(/^error:/, '')), 'error');
      }
      draw();
    }

    function draw() {
      if (!box.isConnected && box.dataset.drawn) return;
      box.dataset.drawn = '1';
      const kids = [];
      if (native) {
        let wifiOnly = true;
        let ver = '';
        try {
          wifiOnly = APP.wifiOnly() !== false;
          ver = `${APP.version()} (${APP.versionCode()})`;
        } catch { /* oudere app */ }
        const cb = h('input', { type: 'checkbox', id: 'a-wifi', checked: wifiOnly });
        cb.addEventListener('change', () => {
          try {
            APP.setWifiOnly(cb.checked);
            toast(cb.checked ? t('Wifi only is on') : t('{app} may now use mobile data too'));
          } catch { /* oudere app */ }
          draw();
        });
        kids.push(
          h('p', { class: 'note' }, t('Connection now: {v1}. Version of this app: {ver}.', { v1: netText(), ver })),
          h('span', { class: 'check' }, cb, h('label', { for: 'a-wifi' }, t('Wifi only: fetching a new app version, refreshing data and playing streams'))),
          h('p', { class: 'note' }, t('Simply browsing {app} always works, also on mobile data. Playing on a TV also works without wifi, because that goes through your server at home. Playing on this device does wait for wifi.')));
        let ns = 'none'; // 'none': an older app, or a TV
        try {
          ns = canNotify() ? APP.notifyState() : 'none';
        } catch { /* oudere app */ }
        if (ns !== 'none') {
          const nb = h('input', { type: 'checkbox', id: 'a-notify', checked: ns === 'on' });
          nb.addEventListener('change', () => { APP.setNotify(nb.checked); setTimeout(draw, 300); });
          kids.push(
            h('span', { class: 'check' }, nb, h('label', { for: 'a-notify' }, t('Notification when something in a list is waiting for your approval'))),
            h('p', { class: `note${ns === 'blocked' ? ' warn' : ''}` }, ns === 'blocked'
              ? t('Android is blocking the notifications of {app}. Tick the box to allow them in the settings of your phone.')
              : t('The app checks about every 15 minutes, also when it is closed. To save battery Android sometimes waits longer.')),
            h('details', { class: 'help' }, h('summary', {}, t('What is the use of this?')),
              h('p', {}, t('Do you share a list with friends or family? They can suggest titles for it. A suggestion is only in your list after you approve it, so until then nobody sees it there.')),
              h('p', {}, t('With this notification you hear that somebody suggested something without opening the app, for example “Anna suggests a movie”. You tap it, look at the title and approve or decline it. Without it you only see the number at Lists the next time you open the app.')),
              h('p', {}, t('You also get it when a list that you follow from somebody else has changed. Do you share or follow no lists? Then nothing ever comes in and you can leave it off.'))));
        }
        if (info && appNewer(info)) {
          const busy = ['checking', 'downloading', 'installing'].includes(upd.state);
          kids.push(h('div', { class: 'upd' },
            h('p', { class: 'note' }, h('b', {}, t('New version {version_name} is ready', { version_name: info.version_name })), ` (${mb(info.size)}).`),
            busy
              ? h('div', { class: 'updbar', role: 'progressbar', 'aria-valuenow': String(upd.percent) }, h('i', { style: `width:${upd.percent}%` }))
              : null,
            upd.message ? h('p', { class: `note${upd.state === 'error' ? ' bad' : ''}`, role: upd.state === 'error' ? 'alert' : null }, appText(upd.message)) : null,
            h('button', { class: 'btn primary', type: 'button', disabled: busy, onclick: start }, busy ? t('Working…') : t('Update'))));
        } else if (info) {
          kids.push(h('p', { class: 'note' }, info.available ? t('You have the latest version of the app.') : t('There is no app update ready on the server.')));
        }
      } else if (APP) {
        // An older app: it cannot update itself yet, and a download from the app does not go through your login.
        if (info?.available) {
          kids.push(h('p', { class: 'note' }, t("This version of the app cannot update itself yet. Open {app} once in your phone's browser, choose Settings, Android app and download version {version_name} there. Install it over the old one. After that the app updates itself.", { version_name: info.version_name })));
        }
      } else if (info?.available) {
        kids.push(
          h('p', { class: 'note' }, t('{app} for Android (version {version_name}, {v2}). Open this page on your phone or Android TV, download the file and install it. After that the app updates itself from your own server.', { version_name: info.version_name, v2: mb(info.size) })),
          h('a', { class: 'btn', href: '/api/app/download', download: `${i18n.app}.apk` }, t('Download the Android app')));
      }
      fill(box, ...kids);
      box.parentElement?.toggleAttribute('hidden', kids.length === 0);
    }

    draw();
    // Back from Android's question or settings about notifications.
    const again = () => { if (box.isConnected) draw(); else window.removeEventListener('notifychange', again); };
    window.addEventListener('notifychange', again);
    loadAppInfo(true).then((i) => {
      info = i;
      draw();
    });
    return box;
  }

  // Which language of a movie or series comes first at IPTV. Kept with your account, so it is the same on every device.
  function iptvLangBox() {
    const options = [['nl,en', t('Dutch, then English')], ['nl', t('Dutch')], ['en,nl', t('English, then Dutch')], ['en', t('English')], ['', t('No preference')]];
    const current = (S.me?.iptv_langs || []).join(',');
    const sel = h('select', { class: 'field', id: 'iptv-langs', 'aria-label': t('Language that comes first') },
      options.map(([v, label]) => h('option', { value: v, selected: v === current }, label)));
    sel.addEventListener('change', async () => {
      try {
        S.me = await api('/api/me', { iptv_langs: sel.value ? sel.value.split(',') : [] }, 'PUT');
        toast(t('Saved'));
      } catch (e) {
        toast(e.message, 'error');
      }
    });
    return h('div', { class: 'langpick' }, sel);
  }

  // My IPTV: an Xtream login of your own or m3u list. The login goes to the server and never comes back in the screen.
  // Who is watching through IPTV now (names and sources, no titles), with a button to stop a stream for who may do that.
  function iptvNowBox() {
    const box = h('div', { class: 'appbox pubbox' }, h('p', { class: 'note' }, t('Loading…')));
    let last = '';
    const draw = (list) => {
      const now = JSON.stringify(list);
      if (now === last) return;
      last = now;
      fill(box, list.length ? h('ul', { class: 'suggs' }, list.map((s) => h('li', { class: 'sugg invite' },
        h('div', { class: 'sinfo' }, h('b', {}, s.mine ? t('You') : s.name),
          h('small', {}, t('{source}, since {time}', { source: s.source, time: new Date(s.since).toLocaleTimeString(i18n.locale, { hour: '2-digit', minute: '2-digit' }) }))),
        s.may_stop ? h('div', { class: 'uact' }, h('button', { class: 'btn small', type: 'button', onclick: async (e) => {
          const btn = e.currentTarget;
          if (!s.mine && !(await askYesNo({ title: t('Stop the stream of {name}?', { name: s.name }), text: t('What they are watching stops at once.'), yes: t('Stop'), no: t('Cancel') }))) return;
          btn.disabled = true;
          try {
            draw((await api('/api/iptv/stop', { id: s.id })).streams);
          } catch (x) {
            toast(x.message, 'error');
            look();
          }
        } }, t('Stop'))) : null))) : h('p', { class: 'note' }, t('Nobody is watching through IPTV.')));
    };
    async function look() {
      try {
        draw((await api('/api/iptv/now')).streams);
      } catch (e) {
        if (!last) fill(box, h('p', { class: 'formerr' }, e.message));
      }
    }
    look();
    const timer = setInterval(() => {
      if (!box.isConnected) clearInterval(timer);
      else if (document.visibilityState === 'visible') look();
    }, 5000);
    return box;
  }

  function iptvBox() {
    const box = h('div', { class: 'iptvbox' });
    let data = null;
    let timer = 0;
    let editing = null; // id of the source you are changing, or 'new'
    let removing = null; // id for which "Are you sure?" is shown

    const when = (tt) => new Date(tt).toLocaleString(i18n.locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const num = (n) => Number(n).toLocaleString(i18n.locale);

    async function load() {
      clearTimeout(timer);
      try {
        data = await api('/api/me/iptv');
      } catch (e) {
        fill(box, h('p', { class: 'formerr' }, e.message));
        return;
      }
      draw();
      // While a list is being fetched we check every few seconds whether it is done, as long as this screen is open.
      if (data.sources.some((s) => s.refreshing)) timer = setTimeout(() => { if (box.isConnected) load(); }, 2500);
    }

    function form(src) {
      const isNew = !src;
      const kind = h('select', { class: 'field', id: 'i-kind' },
        h('option', { value: 'xtream' }, t('Xtream: server, username and password')),
        h('option', { value: 'm3u' }, t('m3u: a link to a list')));
      kind.value = src?.kind || 'xtream';
      kind.disabled = !isNew;
      const label = inputRow('i-label', t('Name (so you can tell your sources apart)'), { value: src?.label || '', max: '40', required: false, ph: t('For example: My provider') });
      const url = inputRow('i-url', t('Address'), { max: '2000', required: isNew, auto: 'off' });
      const user = inputRow('i-user', t('Username'), { max: '200', required: false, auto: 'off', ph: isNew ? '' : t('Leave empty to keep it') });
      const pass = inputRow('i-pass', t('Password'), { type: 'password', max: '200', required: false, auto: 'new-password', ph: isNew ? '' : t('Leave empty to keep it') });
      const kindRow = { input: kind, row: h('div', { class: 'lbl' }, h('label', { for: 'i-kind' }, t('Type')), kind) };
      const hint = h('span', { class: 'hint' });
      url.row.append(hint);
      const sync = () => {
        const m3u = kind.value === 'm3u';
        user.row.hidden = m3u;
        pass.row.hidden = m3u;
        url.input.placeholder = isNew ? (m3u ? t('https://example.com/list.m3u') : 'http://voorbeeld.nl:8080') : t('Leave empty to keep it');
        hint.textContent = m3u
          ? t('The link to your m3u list. If your login is in it (username= and password=), {app} extracts it itself.')
          : t('The server address, with the port. If you paste a link with get.php?username=...&password=..., {app} extracts the login itself.');
      };
      kind.addEventListener('change', sync);
      sync();
      const streams = inputRow('i-streams', t('Streams at the same time'), { value: src?.max_streams ?? '', max: '2', required: false, auto: 'off', ph: '1' });
      streams.input.inputMode = 'numeric';
      streams.row.append(h('span', { class: 'hint' }, t('What this subscription allows. Empty = one as soon as more people use it, 0 = do not watch it.')));
      const share = h('input', { type: 'checkbox', id: 'i-share', checked: src ? src.shared : true });
      const shareRow = { input: share, row: h('div', { class: 'check' }, share, h('label', { for: 'i-share' }, t('The whole household may use this source'))) };
      const plan = scheduleField('i-plan', src?.schedule || '', data.schedule);
      const planRow = { input: plan, row: h('div', { class: 'lbl' }, h('label', { for: 'i-plan' }, t('When is the list read?')), plan) };
      return actionForm([kindRow, label, url, user, pass, streams, ...(S.me.admin ? [shareRow] : []), planRow], isNew ? t('Add and test') : t('Save'), async () => {
        const body = { label: label.input.value.trim(), schedule: plan.value, max_streams: streams.input.value.trim() };
        if (S.me.admin) body.shared = share.checked;
        if (isNew) body.kind = kind.value;
        if (url.input.value.trim()) body.url = url.input.value.trim();
        if (user.input.value.trim()) body.username = user.input.value.trim();
        if (pass.input.value) body.password = pass.input.value;
        if (isNew) await api('/api/me/iptv', body);
        else await api(`/api/me/iptv/${src.id}`, body, 'PUT');
        editing = null;
        toast(isNew ? t('Added. The list is being fetched, this may take a moment.') : t('Saved'));
        await load();
      }, [h('button', { class: 'btn', type: 'button', onclick: () => { editing = null; draw(); } }, t('Cancel'))]);
    }

    function row(s) {
      const status = s.refreshing ? t('The list is being fetched…') : s.status || t('The list has not been fetched yet.');
      const counts = s.movies + s.shows ? t('{movies} and {shows}', { movies: tn(s.movies, '{n} movie', '{n} movies', { n: num(s.movies) }), shows: tn(s.shows, '{n} show', '{n} shows', { n: num(s.shows) }) }) : null;
      const refresh = h('button', { class: 'btn', type: 'button', disabled: s.refreshing }, t('Refresh now'));
      refresh.addEventListener('click', async () => {
        if (!dataOk(t('refreshing'))) return;
        refresh.disabled = true;
        try {
          await api(`/api/me/iptv/${s.id}/refresh`, {});
          toast(t('The list is being fetched'));
        } catch (e) {
          toast(e.message, 'error');
        }
        await load();
      });
      const del = h('button', { class: `btn danger`, type: 'button' }, removing === s.id ? t('Sure?') : t('Delete'));
      del.addEventListener('click', async () => {
        if (removing !== s.id) {
          removing = s.id;
          draw();
          setTimeout(() => { if (removing === s.id) { removing = null; if (box.isConnected) draw(); } }, 5000);
          return;
        }
        del.disabled = true;
        try {
          await api(`/api/me/iptv/${s.id}`, undefined, 'DELETE');
          removing = null;
          toast(t('“{label}” deleted', { label: s.label }));
        } catch (e) {
          toast(e.message, 'error');
        }
        await load();
      });
      return h('li', { class: 'urow' },
        h('div', { class: 'isrchead' }, h('b', {}, s.label), h('span', { class: 'pill iptv' }, s.kind === 'm3u' ? 'm3u' : 'Xtream'), s.shared ? h('span', { class: 'pill' }, t('Household')) : null),
        h('small', { class: 'isrcmeta' }, [s.host, counts, s.refreshed_at ? t('updated {when}', { when: when(s.refreshed_at) }) : null].filter(Boolean).join(' · ')),
        h('p', { class: s.ok === false && !s.refreshing ? 'formerr' : 'note' }, status),
        h('p', { class: 'note' }, t('Reading the list: {times}', { times: scheduleText(s.schedule || data.schedule) })),
        h('div', { class: 'uact' }, refresh, h('button', { class: 'btn', type: 'button', onclick: () => { editing = s.id; draw(); } }, t('Change')), del));
    }

    function draw() {
      const kids = [];
      if (data.household.length) kids.push(h('p', { class: 'note' }, t('From the household you can use: {names}.', { names: data.household.join(', ') })));
      if (!data.allowed) return void fill(box, kids, h('p', { class: 'note' }, t('Own IPTV is not enabled on this server. Ask the admin.')));
      kids.push(data.sources.length
        ? h('ul', { class: 'ulist' }, data.sources.map((s) => (editing === s.id
          ? h('li', { class: 'urow' }, h('h3', { class: 'fh' }, t('Edit {label}', { label: s.label })), form(s))
          : row(s))))
        : h('p', { class: 'note' }, t("You haven't added any IPTV of your own yet.")));
      if (editing === 'new') kids.push(h('div', { class: 'urow' }, h('h3', { class: 'fh' }, t('Add IPTV')), form(null)));
      else if (data.sources.length < data.max) {
        kids.push(h('div', { class: 'fbtn' }, h('button', { class: 'btn', type: 'button', onclick: () => { editing = 'new'; draw(); $('#i-url')?.focus(); } }, t('Add IPTV'))));
      } else kids.push(h('p', { class: 'note' }, t('You have reached the maximum of {max} sources. Remove one to add another.', { max: data.max })));
      fill(box, kids);
    }

    load();
    return box;
  }

  // Settings is divided into submenus. What you see depends on who you are (administrator or not) and on where you open the app (the
  // Android app, or a browser where the app can be downloaded).
  function settingsSubs(admin) {
    const subs = [{ id: 'account', label: t('Account') }, { id: 'display', label: t('View') }, { id: 'iptv', label: 'IPTV' }];
    // Everything about TVs and Kodi. The administrator pairs and sets up; everybody else links their own account to a TV (when a TV can log in
    // with an account) or, on a device with several Kodi's, chooses the one that runs there.
    if (admin || S.session?.tv_profiles || (APP && manyKodis())) subs.push({ id: 'kodi', label: t('Kodi and TV') });
    if (APP || appInfo.data?.available) subs.push({ id: 'app', label: isTvMode() ? 'App' : t('Android app') }); // on the TV it does not fit on one row otherwise
    if (admin) subs.push({ id: 'users', label: t('Users') }, { id: 'connections', label: t('Connections') }, { id: 'log', label: t('Log') });
    subs.push({ id: 'about', label: t('About') });
    return subs;
  }

  function settingsView() {
    const admin = !!S.me?.admin;
    const subs = settingsSubs(admin);
    const guide = admin && S.sub === 'start'; // the step-by-step guide: the same forms, a few at a time
    const welcome = S.sub === 'welcome'; // "Get started" for everybody (a new account lands here)
    const sub = guide ? 'connections' : welcome ? 'account' : subs.some((x) => x.id === S.sub) ? S.sub : subs[0].id;
    ST.jf = undefined;
    ST.editing = null;
    if (sub === 'users') ensureJellyfinUsers();
    const root = h('section', { class: 'settings' });
    const box = h('div');
    const outs = new Map();

    function renderResult(id) {
      const out = outs.get(id);
      const r = ST.results.get(id);
      if (!out) return;
      if (!r) return fill(out);
      if (r.busy) return fill(out, h('p', { class: 'note' }, t('Testing connection…')));
      if (r.error) return fill(out, h('p', { class: 'formerr' }, r.error));
      fill(out, r.results.map((x) => h('div', { class: x.ok ? 'ok' : 'bad' },
        h('b', {}, `${srcLabel(x.server)} ${x.ok ? t('works') : t('does not work')}`), h('span', {}, x.message || ''))));
    }

    async function test(u) {
      ST.results.set(u.id, { busy: true });
      renderResult(u.id);
      try {
        ST.results.set(u.id, { results: (await api(`/api/users/${u.id}/test`, {})).results });
      } catch (e) {
        ST.results.set(u.id, { error: e.message });
      }
      renderResult(u.id);
    }

    async function openForm(id) {
      await ensureJellyfinUsers();
      ST.editing = id;
      draw();
      const f = $('#f-name');
      if (f) f.focus();
    }

    function userForm(u) {
      const err = h('p', { class: 'formerr', role: 'alert' });
      const name = h('input', { class: 'field', id: 'f-name', value: u?.name || '', maxlength: '40', required: true, autocomplete: 'off' });
      const token = h('input', {
        class: 'field', id: 'f-token', type: 'password', autocomplete: 'new-password', spellcheck: 'false', autocapitalize: 'off',
        placeholder: u?.has_plex ? t('Set, leave empty to keep it') : t("This person's Plex token"),
      });
      const clear = u?.has_plex ? h('input', { type: 'checkbox', id: 'f-clear' }) : null;

      // One list per Jellyfin server: who is this person there?
      const jfs = jellyfinList().map(({ id: server, name: srvName }) => {
        const list = ST.jf?.[server] || [];
        const link = u?.jellyfin_links?.[server] || null;
        const byName = link && !link.id && link.name ? list.find((x) => x.name.toLowerCase() === link.name.toLowerCase()) : null;
        const initial = link?.id || byName?.id || '';
        const opts = [['', t('Do not link')]];
        if (link?.id && !list.some((x) => x.id === link.id)) opts.push([link.id, link.name || link.id]);
        for (const x of list) opts.push([x.id, x.name]);
        const sel = h('select', { class: 'field', id: `f-jf-${server}` }, opts.map(([v, tt]) => h('option', { value: v, selected: v === initial }, tt)));
        let note = null;
        if (ST.jfError?.[server]) note = t('Loading the users of {name} failed: {error}', { name: srvName, error: ST.jfError[server] });
        else if (link?.name && !link.id && !byName) note = t('Linked by name “{jellyfin_name}”, but that user is not on {name}.', { jellyfin_name: link.name, name: srvName });
        return { server, sel, initial, note, name: srvName };
      });
      const wb = h('input', { type: 'checkbox', id: 'f-wb', checked: u ? u.writeback : true });
      const kodi = S.cfg.kodi ? h('input', { type: 'checkbox', id: 'f-kodi', checked: !!u?.kodi }) : null;

      // Rights. You cannot demote or switch off yourself here: that would lock you out.
      const isMe = !!u && u.id === S.me?.id;
      const adminBox = h('input', { type: 'checkbox', id: 'f-admin', checked: !!u?.admin, disabled: isMe });
      const canKodi = S.cfg.kodi ? h('input', { type: 'checkbox', id: 'f-ckodi', checked: u ? u.can_kodi : true }) : null;
      const canReq = (S.cfg.radarr || S.cfg.sonarr) ? h('input', { type: 'checkbox', id: 'f-creq', checked: u ? u.can_request : false }) : null;
      const canIptv = h('input', { type: 'checkbox', id: 'f-iptv', checked: !!u?.can_iptv });
      const iptvFirst = h('input', { type: 'checkbox', id: 'f-iptvfirst', checked: !!u?.iptv_priority });
      const houseCal = h('input', { type: 'checkbox', id: 'f-cal', checked: !!u?.house_calendar });
      const canTv = S.cfg.tvs?.length ? h('input', { type: 'checkbox', id: 'f-ctv', checked: !!u?.can_tv }) : null;
      const offBox = u ? h('input', { type: 'checkbox', id: 'f-off', checked: !!u.disabled, disabled: isMe }) : null;

      // A new user can begin as a copy of someone: lists, watch status, settings and connections (also the IPTV of their own). The fields
      // for the connections below then stay empty unless you fill them in.
      const copy = !u && S.users.length
        ? h('select', { class: 'field', id: 'f-copy' },
          [h('option', { value: '' }, t('Nobody, start empty')), ...S.users.map((x) => h('option', { value: String(x.id) }, x.name))])
        : null;
      const copyNote = copy ? h('span', { class: 'hint', hidden: true }, t('Lists, watch status, settings and connections are copied (Plex, Jellyfin and your own IPTV). Kodi\'s watch status stays with the original, and the new user is an ordinary user unless you tick Admin below.')) : null;
      if (copy) {
        copy.addEventListener('change', () => {
          copyNote.hidden = !copy.value;
          // Write back, Kodi and rights come from the original: those boxes do nothing while you copy.
          for (const box of [wb, kodi, canKodi, canReq, canTv, canIptv, iptvFirst, houseCal]) if (box) box.disabled = !!copy.value;
        });
      }

      const submit = h('button', { class: 'btn primary', type: 'submit' }, u ? t('Save') : t('Add'));
      const cancel = h('button', { class: 'btn', type: 'button', onclick: () => { ST.editing = null; draw(); } }, t('Cancel'));

      let del = null;
      if (u && S.users.length > 1 && !isMe) {
        let armed = false;
        let timer;
        del = h('button', { class: 'btn danger', type: 'button' }, t('Delete'));
        del.addEventListener('click', async () => {
          if (!armed) {
            armed = true;
            del.textContent = t('Sure? Everything of {name} will disappear', { name: u.name });
            timer = setTimeout(() => { armed = false; del.textContent = t('Delete'); }, 6000);
            return;
          }
          clearTimeout(timer);
          del.disabled = true;
          try {
            await api(`/api/users/${u.id}`, undefined, 'DELETE');
            await refreshUsers();
            ST.editing = null;
            ST.results.delete(u.id);
            draw();
            toast(t('{name} has been removed', { name: u.name }));
            renderView();
          } catch (e) {
            err.textContent = e.message;
            del.disabled = false;
          }
        });
      }

      const form = h('form', { class: 'uform' },
        h('label', { class: 'lbl', for: 'f-name' }, t('Name'), name),
        copy ? h('label', { class: 'lbl', for: 'f-copy' }, t('Begin with a copy of'), copy, copyNote) : null,
        u ? h('div', { class: 'lbl' }, h('span', {}, t('Profile picture')), avatarPicker(u)) : null,
        h('div', { class: 'lbl' },
          h('label', { for: 'f-token' }, t('Plex token')),
          token,
          clear ? h('span', { class: 'check' }, clear, h('label', { for: 'f-clear' }, t('Clear token'))) : null),
        h('details', { class: 'help' },
          h('summary', {}, t('Where do I find that token?')),
          h('ol', {},
            h('li', {}, t('Log in to Plex Web as this person and open a movie or episode.')),
            h('li', {}, t('Choose ⋯ and then “Get Info”, then “View XML”.')),
            h('li', {}, t('The address bar ends with '), h('code', {}, 'X-Plex-Token=…'), t('. Everything after the = sign is the token.')))),
        jfs.map((x) => h('label', { class: 'lbl', for: `f-jf-${x.server}` }, manyJellyfins() ? t('User on {name}', { name: x.name }) : t('Jellyfin user'), x.sel, x.note ? h('span', { class: 'hint' }, x.note) : null)),
        h('span', { class: 'check' }, wb,
          h('label', { for: 'f-wb' }, t('Write watch status and resume points back to Plex, Jellyfin and Kodi'))),
        kodi ? h('span', { class: 'check' }, kodi, h('label', { for: 'f-kodi' }, t("Kodi's watch status belongs to this person"))) : null,
        kodi ? h('span', { class: 'hint' }, t('Kodi remembers only one watch status, so this works for one person. Another person will then be unlinked.')) : null,
        h('h4', { class: 'sh' }, t('Permissions')),
        h('span', { class: 'check' }, adminBox, h('label', { for: 'f-admin' }, t('Admin: sees and changes users, connections and logos'))),
        canKodi ? h('span', { class: 'check' }, canKodi, h('label', { for: 'f-ckodi' }, t('May watch via my Kodi'))) : null,
        canReq ? h('span', { class: 'check' }, canReq, h('label', { for: 'f-creq' }, t('May request movies and series from Radarr and Sonarr'))) : null,
        canTv ? h('span', { class: 'check' }, canTv, h('label', { for: 'f-ctv' }, t('May open titles on the TV'))) : null,
        h('span', { class: 'check' }, canIptv, h('label', { for: 'f-iptv' }, t('Belongs to the household: may use its IPTV and its TVs'))),
        h('span', { class: 'check' }, houseCal, h('label', { for: 'f-cal' }, t('Sees the calendar of the house (library, Sonarr and Radarr), not only that of their own lists'))),
        h('span', { class: 'check' }, iptvFirst, h('label', { for: 'f-iptvfirst' }, t("Goes first at IPTV: may stop somebody else's stream when nothing is free"))),
        offBox ? h('span', { class: 'check' }, offBox, h('label', { for: 'f-off' }, t('Disable account (logged out immediately, nothing is deleted)'))) : null,
        h('span', { class: 'hint' }, t('An admin may always do everything, but only goes first at IPTV if that is ticked.')),
        err,
        h('div', { class: 'fbtn' }, submit, cancel, del));

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        err.textContent = '';
        const copying = !!copy?.value;
        const body = { name: name.value.trim() };
        if (copying) body.copy_from = Number(copy.value); // writeback, Kodi and rights then come from the original
        else {
          body.writeback = wb.checked;
          if (kodi) body.kodi = kodi.checked;
          if (canKodi) body.can_kodi = canKodi.checked;
          if (canReq) body.can_request = canReq.checked;
          if (canTv) body.can_tv = canTv.checked;
          body.can_iptv = canIptv.checked;
          body.iptv_priority = iptvFirst.checked;
          body.house_calendar = houseCal.checked;
        }
        if (!isMe) body.role = adminBox.checked ? 'admin' : 'user';
        if (offBox && !isMe) body.disabled = offBox.checked;
        if (token.value.trim()) body.plex_token = token.value.trim();
        else if (clear?.checked) body.plex_token = '';
        const links = {};
        for (const x of jfs) if (x.sel.value !== x.initial) links[x.server] = { id: x.sel.value, name: x.sel.value ? x.sel.selectedOptions[0].textContent : '' };
        if (Object.keys(links).length) body.jellyfin_links = links;
        submit.disabled = true;
        try {
          const saved = u ? await api(`/api/users/${u.id}`, body, 'PUT') : await api('/api/users', body);
          await refreshUsers();
          ST.editing = null;
          if (u) ST.results.delete(u.id);
          if (!u && saved.code) ST.codes.set(saved.id, { code: saved.code, expires_at: saved.code_expires_at });
          draw();
          toast(u ? t('Saved') : saved.code ? t('{name} has been added. Pass on the code below.', { name: saved.name }) : t('{name} has been added. Sync to fetch the watch status.', { name: saved.name }));
        } catch (x) {
          err.textContent = x.message;
          submit.disabled = false;
        }
      });
      return form;
    }

    function codeBox(u) {
      const c = ST.codes.get(u.id);
      if (!c) return null;
      const until = new Date(c.expires_at).toLocaleString(i18n.locale, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
      const link = joinLink(u.name, c.code);
      const text = t('{app}: open this link and choose a password:\n{link}\n\nName: {name}\nCode: {code}\nThe code is valid until {until}. If the link does not open: open {origin}, choose “I received a code” and enter the name and the code.', { link, origin: location.origin, name: u.name, code: c.code, until });
      const qr = qrEl(link, t('QR code of the invitation for {name}', { name: u.name }));
      return h('div', { class: 'codebox', role: 'status' },
        h('p', {}, t('Pass this code on to {name}. You see it only once and it works only once.', { name: u.name })),
        h('div', { class: 'thecode' }, c.code),
        qr ? h('div', { class: 'qrline' }, qr, h('p', { class: 'hint' }, t('{name} can scan this with the camera of their phone. The link then opens with the name and the code filled in: only a password still has to be chosen.', { name: u.name }))) : null,
        h('p', { class: 'hint' }, t('Valid until {until}. {name} chooses a password of their own; you never see it.', { until, name: u.name })),
        h('div', { class: 'fbtn' },
          h('button', { class: 'btn', type: 'button', onclick: async () => toast((await copyText(text)) ? t('Copied, with instructions') : t("Copying doesn't work here. Select the code and copy it yourself."), null) }, t('Copy with instructions')),
          h('button', { class: 'btn', type: 'button', onclick: () => { ST.codes.delete(u.id); draw(); } }, t('Done, hide the code'))));
    }

    async function newCode(u) {
      try {
        const r = await api(`/api/users/${u.id}/code`, {});
        ST.codes.set(u.id, { code: r.code, expires_at: r.code_expires_at });
        await refreshUsers();
        draw();
      } catch (e) {
        toast(e.message, 'error');
      }
    }

    function userRow(u) {
      const me = u.id === S.me?.id;
      const accounts = S.session?.mode === 'accounts';
      const links = [];
      if (u.admin) links.push(h('span', { class: 'pill role' }, t('Admin')));
      if (u.disabled) links.push(h('span', { class: 'pill off' }, t('Disabled')));
      if (accounts && !u.disabled) {
        if (u.pending_code) links.push(h('span', { class: 'pill wait' }, u.has_password ? t('Recovery code open') : t('Waiting for invitation')));
        else if (!u.has_password) links.push(h('span', { class: 'pill off' }, t('Cannot log in yet')));
      }
      if (!u.admin && S.cfg.kodi && u.can_kodi) links.push(h('span', { class: 'pill' }, t('May use Kodi')));
      if (!u.admin && (S.cfg.radarr || S.cfg.sonarr) && u.can_request) links.push(h('span', { class: 'pill' }, t('May request')));
      if (u.has_plex) links.push(h('span', { class: 'pill plex' }, 'Plex'));
      for (const [server, link] of Object.entries(u.jellyfin_links || {})) links.push(h('span', { class: 'pill jf' }, `${jellyfinLabel(server)}: ${link.name || t('linked')}`));
      if (u.kodi) links.push(h('span', { class: 'pill kodi' }, 'Kodi'));
      const linked = u.has_plex || Object.keys(u.jellyfin_links || {}).length || u.kodi;
      if (linked) links.push(h('span', { class: 'pill' }, u.writeback ? t('Write back on') : t('Write back off')));
      const out = h('div', { class: 'tres', 'aria-live': 'polite' });
      outs.set(u.id, out);
      renderResult(u.id);
      return h('li', { class: 'urow' },
        h('div', { class: 'uhead' },
          avatarEl(u, 40),
          h('div', { class: 'uname' },
            h('div', {}, h('b', {}, u.name), me ? h('span', { class: 'you' }, t('active')) : null),
            links.length ? h('div', { class: 'pills' }, links) : h('small', {}, t('Not linked to Plex or Jellyfin, track manually only.'))),
          h('div', { class: 'uact' },
            h('button', { class: 'btn', type: 'button', onclick: () => openForm(u.id) }, t('Edit')),
            accounts && !u.disabled ? h('button', { class: 'btn', type: 'button', onclick: () => newCode(u) }, u.has_password ? t('New code (forgot password)') : t('New invitation code')) : null,
            linked ? h('button', { class: 'btn', type: 'button', onclick: () => test(u) }, t('Test connection')) : null)),
        codeBox(u),
        out,
        ST.editing === u.id ? userForm(u) : null);
    }

    function draw() {
      outs.clear();
      fill(box,
        h('ul', { class: 'ulist' },
          S.users.map(userRow),
          ST.editing === 'new' ? h('li', { class: 'urow' }, h('h3', { class: 'fh' }, t('New user')), userForm(null)) : null),
        ST.editing === 'new' ? null : h('button', { class: 'btn', type: 'button', onclick: () => openForm('new') }, icon('plus'), t('Add user')));
    }
    if (sub === 'users') draw();

    /* ---- connections: addresses and keys of the servers ---- */

    const connBox = h('div');
    const missBox = h('div');
    const filesBox = h('div');
    const souts = new Map();
    const sfield = (name) => ST.srv.fields.find((f) => f.name === name);

    function renderSrvResult(id) {
      const out = souts.get(id);
      const r = ST.srvResults.get(id);
      if (!out) return;
      if (!r) return fill(out);
      if (r.busy) return fill(out, h('p', { class: 'note' }, t('Testing connection…')));
      if (r.error) return fill(out, h('p', { class: 'formerr' }, r.error));
      fill(out, h('div', { class: `one ${r.result.ok ? 'ok' : 'bad'}` },
        h('b', {}, r.result.ok ? t('Works') : t('Does not work')), h('span', {}, r.result.message || '')));
    }

    async function testService(id) {
      ST.srvResults.set(id, { busy: true });
      renderSrvResult(id);
      try {
        ST.srvResults.set(id, { result: await api('/api/server-settings/test', { group: id }) });
      } catch (e) {
        ST.srvResults.set(id, { error: e.message });
      }
      renderSrvResult(id);
    }

    // After a change: refresh what the rest of the page knows about the connections.
    async function afterSave() {
      S.cfg = await api('/api/config');
      if (S.cfg.tmdb) $('#nokey')?.remove();
      ST.jf = undefined;
      ST.jfError = null;
      await refreshUsers().catch(() => {});
      ensureJellyfinUsers().then(draw);
      draw();
      api('/api/sync').then((st) => { S.sync = st; renderSync(); }).catch(() => {});
    }

    function serviceForm(svc) {
      const err = h('p', { class: 'formerr', role: 'alert' });
      const inputs = [];
      const rows = svc.fields.map(([name, o]) => {
        const f = sfield(name);
        const id = `s-${name}`;
        const hints = [];
        if (o.hint) hints.push(o.hint);
        if (f.source === 'env') {
          hints.push(f.secret
            ? t('Currently in the .env file. Enter a different one here to replace it.')
            : t('Currently comes from the .env file. What you enter here takes precedence.'));
        }
        let el;
        let clear = null;
        if (f.secret) {
          el = h('input', {
            class: 'field', id, type: 'password', autocomplete: 'new-password', spellcheck: 'false', autocapitalize: 'off',
            placeholder: f.set ? (f.tail ? t('Set, ends in …{tail}. Leave empty to keep it', { tail: f.tail }) : t('Set. Leave empty to keep it')) : o.ph,
          });
          if (f.set && f.source === 'app') clear = h('input', { type: 'checkbox', id: `${id}-clear` });
        } else if (f.kind === 'schedule') {
          el = scheduleField(id, f.value || '16:00');
        } else {
          el = h('input', {
            class: 'field', id, value: f.value || '', placeholder: o.ph, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off',
            inputmode: f.kind === 'url' ? 'url' : f.kind === 'int' ? 'numeric' : null,
          });
        }
        inputs.push({ f, el, clear });
        return h('div', { class: 'lbl' },
          h('label', { for: id }, f.label),
          el,
          clear ? h('span', { class: 'check' }, clear, h('label', { for: `${id}-clear` }, t('Clear key'))) : null,
          hints.length ? h('span', { class: 'hint' }, hints.join(' ')) : null);
      });

      const submit = h('button', { class: 'btn primary', type: 'submit' }, svc.test === false ? t('Save') : t('Save and test'));
      const cancel = h('button', { class: 'btn', type: 'button', onclick: () => { ST.srvEditing = null; drawConns(); } }, t('Cancel'));
      const form = h('form', { class: 'uform' },
        rows,
        svc.help ? h('details', { class: 'help' }, h('summary', {}, t('Where do I find that?')), h('ol', {}, svc.help.map((tt) => h('li', {}, tt)))) : null,
        err,
        h('div', { class: 'fbtn' }, submit, cancel));

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        err.textContent = '';
        const values = {};
        const clear = [];
        for (const { f, el, clear: c } of inputs) {
          const v = el.value.trim();
          if (f.secret) {
            if (c?.checked) clear.push(f.name);
            else if (v) values[f.name] = v;
          } else if (v !== (f.value || '')) {
            values[f.name] = v;
          }
        }
        submit.disabled = true;
        try {
          if (Object.keys(values).length || clear.length) {
            ST.srv = await api('/api/server-settings', { values, clear }, 'PUT');
            ST.srvResults.delete(svc.id);
            await afterSave();
          }
          ST.srvEditing = null;
          drawConns();
          toast(t('Saved'));
          // A setting that changes nothing at the service itself (soft) is no reason to knock on the provider's door.
          const changed = [...Object.keys(values), ...clear];
          const soft = changed.length > 0 && changed.every((n) => svc.fields.some(([fn, fo]) => fn === n && fo.soft));
          if (svc.test !== false && S.cfg[svc.id] && !soft) testService(svc.id);
        } catch (x) {
          err.textContent = x.message;
          submit.disabled = false;
        }
      });
      return form;
    }

    function syncText() {
      const v = sfield('SYNC_INTERVAL_MINUTES').value;
      const m = v === '' ? 60 : Number(v);
      if (m === 0) return t('Manual only, with the Sync button');
      if (m === 60) return t('Every hour');
      return m % 60 === 0 ? t('Every {hours} hours', { hours: m / 60 }) : t('Every {minutes} minutes', { minutes: m });
    }

    function serviceRow(svc) {
      const isSync = svc.id === 'sync';
      const on = isSync || svc.id === 'files' ? null : serverOn(svc.id);
      const editing = ST.srvEditing === svc.id;
      const out = h('div', { class: 'tres', 'aria-live': 'polite' });
      souts.set(svc.id, out);
      renderSrvResult(svc.id);
      return h('li', { class: 'urow', 'data-svc': svc.id },
        h('div', { class: 'shead' },
          h('div', { class: 'uname' },
            h('div', {}, h('b', {}, (isKodiId(svc.id) || isJellyfinId(svc.id)) && on && srcLabel(svc.id) !== svc.name ? `${svc.name}: ${srcLabel(svc.id)}` : svc.name), on === null ? null : ' ', on === null ? null : h('span', { class: `sstate ${on ? 'on' : 'off'}` }, on ? t('On') : t('Not set'))),
            h('small', {}, isSync ? syncText() : svc.what)),
          h('div', { class: 'uact' },
            on ? h('button', { class: 'btn', type: 'button', onclick: () => testService(svc.id) }, t('Test connection')) : null,
            on && svc.id === 'iptv' ? h('button', { class: 'btn', type: 'button', title: t('{app} updates the list by itself: {times}. This updates it now, at most once every half hour.', { times: scheduleText(sfield('IPTV_REFRESH_AT')?.value || '16:00') }), onclick: () => startSync(['iptv']) }, t('Update IPTV now')) : null,
            h('button', { class: 'btn', type: 'button', onclick: () => { ST.srvEditing = editing ? null : svc.id; drawConns(); } },
              editing ? t('Close') : on === false ? t('Set up') : t('Edit')))),
        out,
        editing ? serviceForm(svc) : null);
    }

    const guideHead = h('div', { class: 'ghead' });
    const guideFoot = h('div', { class: 'gfoot' });
    const connected = (ids) => SERVICES.filter((s) => ids.includes(s.id) && serverOn(s.id));

    // Everything around the forms: which step this is, what it is for, and the way on. Nothing but TMDB is required.
    function drawGuide() {
      if (!guide) return;
      const step = GUIDE[ST.step];
      const last = ST.step === GUIDE.length - 1;
      const go = (n) => {
        ST.step = n;
        ST.srvEditing = GUIDE[n].services?.length === 1 && !connected(GUIDE[n].services).length ? GUIDE[n].services[0] : null;
        drawConns();
        window.scrollTo(0, 0);
        guideHead.querySelector('h1')?.focus({ preventScroll: true });
      };
      const leave = async (hash) => {
        try {
          await api('/api/guide/done', {});
          S.cfg.guide = false;
        } catch { /* then it opens once more next time */ }
        location.hash = hash;
      };
      fill(guideHead,
        h('div', { class: 'gbar', role: 'img', 'aria-label': t('Step {n} of {total}', { n: ST.step + 1, total: GUIDE.length }) }, GUIDE.map((_, i) => h('i', { class: i <= ST.step ? 'on' : null }))),
        h('small', {}, t('Step {n} of {total}', { n: ST.step + 1, total: GUIDE.length }), step.need ? h('b', {}, step.need()) : null),
        h('h1', { class: 'h', tabindex: '-1' }, step.title()),
        h('p', { class: 'lead' }, step.lead()));
      const media = connected(['plex', ...JELLYFIN_IDS, ...KODI_IDS]);
      const extra = step.id === 'me' ? meForm() : last ? h('div', { class: 'gdone' },
        h('p', {}, h('b', {}, t('Connected: ')), connected(SERVICES.map((s) => s.id)).map((s) => s.name).join(', ') || t('nothing yet')),
        h('div', { class: 'gnext' },
          media.length && S.cfg.tmdb ? h('button', { class: 'btn primary', type: 'button', onclick: () => { startSync(); toast(t('Syncing has started. With a large library the first time takes a few minutes.')); leave('discover'); } }, icon('sync', 16), t('Fetch my library')) : null,
          h('button', { class: `btn${media.length && S.cfg.tmdb ? '' : ' primary'}`, type: 'button', onclick: () => leave('discover') }, t('Go to Discover')),
          h('button', { class: 'btn', type: 'button', onclick: () => leave('settings/users') }, icon('plus'), t('Add housemates'))),
        S.cfg.tmdb ? null : h('p', { class: 'note warn' }, t('The TMDB key is still missing. Without it {app} cannot find anything.'))) : null;
      const done = step.services && connected(step.services).length > 0;
      fill(guideFoot, extra,
        last ? null : h('div', { class: 'uact' },
          ST.step ? h('button', { class: 'btn', type: 'button', onclick: () => go(ST.step - 1) }, t('Back')) : null,
          h('button', { class: `btn${done || !step.services ? ' primary' : ''}`, type: 'button', onclick: () => go(ST.step + 1) }, done || !step.services ? t('Next') : t('Skip')),
          h('button', { class: 'linkbtn', type: 'button', onclick: () => leave('discover') }, t('Do this later'))),
        last ? h('div', { class: 'uact' }, h('button', { class: 'linkbtn', type: 'button', onclick: () => go(ST.step - 1) }, t('Back'))) : null,
        last ? null : h('p', { class: 'note' }, t('You can change everything later under Settings.')));
    }

    // Whose watch status is it? The administrator links themselves here; housemates come later, under Users.
    function meForm() {
      const box2 = h('div', { class: 'uform gme' });
      const me = () => S.users.find((u) => u.id === S.me?.id) || S.me;
      const save = async (body) => {
        try {
          await api(`/api/users/${S.me.id}`, body, 'PUT');
          await refreshUsers();
          toast(t('Saved'));
        } catch (e) {
          toast(e.message, 'error');
        }
        drawMe();
      };
      const drawMe = () => {
        const u = me();
        const kids = [];
        if (S.cfg.plex) kids.push(h('p', {}, h('b', {}, 'Plex: '), u.has_plex ? t('linked to you, with the token of the owner.') : t('not linked yet. Enter your token under Settings, Users.')));
        for (const { id: server, name: srvName } of jellyfinList()) {
          const jf = ST.jf?.[server] || [];
          const link = u.jellyfin_links?.[server] || null;
          const cur = link?.id || jf.find((x) => x.name.toLowerCase() === (link?.name || '').toLowerCase())?.id || '';
          const sel = h('select', { class: 'field', id: `g-jf-${server}`, onchange: () => save({ jellyfin_links: { [server]: { id: sel.value, name: sel.value ? sel.selectedOptions[0].textContent : '' } } }) },
            h('option', { value: '' }, t('Choose your name on {name}', { name: srvName })), jf.map((x) => h('option', { value: x.id, selected: x.id === cur }, x.name)));
          kids.push(h('label', { class: 'lbl', for: `g-jf-${server}` }, t('Who are you on {name}?', { name: srvName }), sel), ST.jfError?.[server] ? h('p', { class: 'formerr' }, ST.jfError[server]) : null);
        }
        if (S.cfg.kodi) {
          const k = h('input', { type: 'checkbox', id: 'g-kodi', checked: !!u.kodi, onchange: () => save({ kodi: k.checked }) });
          kids.push(h('span', { class: 'check' }, k, h('label', { for: 'g-kodi' }, t('What was watched on Kodi counts for me'))));
        }
        if (!kids.length) kids.push(h('p', { class: 'note' }, t('You have not connected Plex, Jellyfin or Kodi, so there is nothing to choose here. You then keep track yourself what you watched.')));
        fill(box2, kids);
      };
      drawMe();
      if (jellyfinList().length && !ST.jf) ensureJellyfinUsers().then(drawMe);
      return box2;
    }

    // Kodi and IPTV have a tab of their own; the rest is under Connections. (The guide shows them all, a few at a time.)
    const tabOf = (id) => (isKodiId(id) ? 'kodi' : id === 'iptv' ? 'iptv' : 'connections');
    function drawConns() {
      souts.clear();
      if (ST.srvError) return void fill(connBox, h('p', { class: 'formerr' }, ST.srvError));
      if (!ST.srv) return void fill(connBox, h('p', { class: 'note' }, t('Loading…')));
      // The next Kodi only appears once the one before it is filled in (or you are busy with it), so that the list does not grow by itself.
      const shown = (svc) => {
        const ids = isKodiId(svc.id) ? KODI_IDS : isJellyfinId(svc.id) ? JELLYFIN_IDS : null;
        const i = ids ? ids.indexOf(svc.id) : -1;
        return i < 1 || ST.srvEditing === svc.id || serverOn(svc.id) || serverOn(ids[i - 1]);
      };
      fill(connBox, h('ul', { class: 'ulist' }, SERVICES.filter((svc) => shown(svc) && (guide ? (GUIDE[ST.step]?.services || []).includes(svc.id) : tabOf(svc.id) === sub)).map(serviceRow)));
      drawGuide();
    }
    if (guide) {
      ST.step = 0;
      ST.srvEditing = S.cfg.tmdb ? null : 'tmdb';
    }
    if (admin && ['connections', 'kodi', 'iptv'].includes(sub)) {
      drawConns();
      if (sub === 'connections' && !guide) {
        loadUnlinked();
        loadFiles();
      }
      {
        api('/api/server-settings')
          .then((v) => { ST.srv = v; ST.srvError = null; })
          .catch((e) => { ST.srvError = e.message; })
          .then(drawConns);
      }
    }

    // Titles of Plex, Jellyfin and Kodi that are not linked to TMDB, and so are nowhere in the app: choose the right title.
    async function loadUnlinked() {
      try {
        drawUnlinked(await api('/api/unlinked'));
      } catch (e) {
        fill(missBox, h('p', { class: 'formerr' }, e.message));
      }
    }
    function drawUnlinked(d) {
      const kind = (x) => [x.year, TYPE_LABEL[x.type], x.sources?.join(', ')].filter(Boolean).join(' · ');
      const send = async (path, x, extra) => {
        const r = await api(`/api/unlinked/${path}`, { type: x.type, name: x.name, year: x.year, ...extra });
        drawUnlinked(r);
        return r;
      };
      const open = d.items.map((x) => {
        const err = h('p', { class: 'formerr', role: 'alert' });
        const hits = h('ul', { class: 'suggs' });
        const q = h('input', { class: 'field', type: 'search', value: x.title, 'aria-label': t('Search TMDB'), autocomplete: 'off' });
        const go = h('button', { class: 'btn small primary', type: 'submit' }, t('Search'));
        const form = h('form', { class: 'missform', hidden: true, onsubmit: async (e) => {
          e.preventDefault();
          err.textContent = '';
          go.disabled = true;
          try {
            const r = (await api(`/api/search?q=${encodeURIComponent(q.value.trim())}`)).results.filter((y) => y.type === x.type);
            if (!r.length) err.textContent = x.type === 'movie' ? t('No film found. Try a shorter name.') : t('No series found. Try a shorter name.');
            fill(hits, r.slice(0, 10).map((y) => h('li', { class: 'sugg' },
              h('div', { class: 'sposter' }, y.poster ? img({ src: imgUrl(y.poster, 'w92'), alt: '', loading: 'lazy', decoding: 'async' }, () => h('span', { class: 'ph2' })) : h('span', { class: 'ph2' })),
              h('div', { class: 'sinfo' }, h('b', {}, y.title), h('small', {}, y.year || '')),
              h('div', { class: 'uact' }, h('button', { class: 'btn small', type: 'button', onclick: async (ev) => {
                ev.target.disabled = true;
                try {
                  await send('link', x, { tmdb_id: y.tmdb_id });
                  toast(t('{title} is now in your library', { title: y.title }));
                } catch (e2) {
                  err.textContent = e2.message;
                  ev.target.disabled = false;
                }
              } }, t('This is it'))))));
          } catch (e2) {
            err.textContent = e2.message;
          }
          go.disabled = false;
        } }, q, go);
        const more = h('button', { class: 'btn small', type: 'button', onclick: () => {
          form.hidden = !form.hidden;
          hits.hidden = form.hidden;
          if (!form.hidden && !hits.firstChild) form.requestSubmit();
        } }, t('Choose title'));
        return h('li', { class: 'urow' },
          h('div', { class: 'shead' }, h('div', { class: 'uname' }, h('div', {}, h('b', {}, x.title)), h('small', {}, kind(x))), h('div', { class: 'uact' }, more)),
          form, err, hits);
      });
      fill(missBox,
        h('h2', {}, t('Not recognised')),
        h('p', { class: 'lead' }, d.items.length
          ? t('Your servers have these titles, but {app} does not know which film or series it is, so they are nowhere in the app. Choose the right title; that then counts for all your servers.')
          : t('Every title that your servers reported at the last sync has been recognised.')),
        h('ul', { class: 'ulist' }, open),
        d.linked.length ? h('details', { class: 'ownadd' },
          h('summary', {}, tn(d.linked.length, '{n} title that you linked yourself', '{n} titles that you linked yourself')),
          h('ul', { class: 'ulist' }, d.linked.map((x) => h('li', { class: 'urow' }, h('div', { class: 'shead' },
            h('div', { class: 'uname' }, h('div', {}, h('b', {}, x.title)), h('small', {}, `→ ${x.tmdb_title || x.tmdb_id}${x.tmdb_year ? ` (${x.tmdb_year})` : ''}`)),
            h('div', { class: 'uact' }, h('button', { class: 'btn small', type: 'button', onclick: () => send('undo', x).then(() => toast(t('Undone. The title goes away with the next sync.')), (e) => toast(e.message, 'error')) }, t('Undo')))))))) : null);
    }

    // The folders of the file server next to what Plex, Jellyfin and Kodi have.
    async function loadFiles(path, body = {}) {
      try {
        const d = path ? await api(path, body) : await api('/api/files');
        drawFiles(d);
        if (d.running) setTimeout(() => { if (filesBox.isConnected) loadFiles(); }, 1200);
      } catch (e) {
        fill(filesBox, h('p', { class: 'formerr' }, e.message));
      }
    }
    function drawFiles(d) {
      const r = d.result;
      const found = d.dirs ? [...d.dirs.movie, ...d.dirs.tv] : [];
      const press = (label, path, body, done) => {
        const b = h('button', { class: 'btn small', type: 'button', onclick: async () => {
          b.disabled = true;
          try {
            await api(path, body);
            toast(done);
          } catch (e) {
            toast(e.message, 'error');
            b.disabled = false;
          }
        } }, label);
        return b;
      };
      const group = (title, text, items, side, extra) => (items.length ? h('details', { class: 'ownadd' },
        h('summary', {}, `${title} (${items.length})`),
        h('p', { class: 'note' }, text),
        extra || null,
        h('ul', { class: 'ulist' }, items.map((x) => h('li', { class: 'urow' }, h('div', { class: 'shead' },
          h('div', { class: 'uname' }, h('div', { class: 'fname' }, h('b', {}, x.name)), h('small', {}, [TYPE_LABEL[x.type], side?.(x)].filter(Boolean).join(' · '))),
          ['missing', 'series'].includes(x.status) ? h('div', { class: 'uact' }, chooser(x)[0]) : null,
          x.status === 'empty' && x.arr_id ? h('div', { class: 'uact' }, press(x.type === 'movie' ? t('Search again in Radarr') : t('Search again in Sonarr'), '/api/files/search', { type: x.type, name: x.name }, t('Search started'))) : null), ['missing', 'series'].includes(x.status) ? chooser(x)[1] : null)))) : null);
      // Which title is this folder? Searches films and series; for a series also which season, for files with only an episode number.
      const choosers = new Map();
      const chooser = (x) => {
        if (choosers.has(x)) return choosers.get(x);
        const err = h('p', { class: 'formerr', role: 'alert' });
        const hits = h('ul', { class: 'suggs' });
        const guess = x.name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[\s._([-]+(19|20)\d\d(?!\d).*$/, '').replace(/[._]+/g, ' ').trim() || x.name;
        const q = h('input', { class: 'field', type: 'search', value: guess, 'aria-label': t('Search TMDB'), autocomplete: 'off' });
        const go = h('button', { class: 'btn small primary', type: 'submit' }, t('Search'));
        const pick = async (y, season, b) => {
          b.disabled = true;
          try {
            drawFiles(await api('/api/files/link', { path: x.path, type: y.type, tmdb_id: y.tmdb_id, season }));
            toast(t('{title} is now in your library', { title: y.title }));
            refreshCounts?.();
          } catch (e) {
            err.textContent = e.message;
            b.disabled = false;
          }
        };
        const form = h('form', { class: 'missform', onsubmit: async (e) => {
          e.preventDefault();
          err.textContent = '';
          go.disabled = true;
          try {
            const found = (await api(`/api/search?q=${encodeURIComponent(q.value.trim())}`)).results;
            if (!found.length) err.textContent = t('Nothing found. Try a shorter name.');
            fill(hits, found.slice(0, 10).map((y) => {
              const season = y.type === 'tv' ? h('input', { class: 'field', type: 'number', min: '1', max: '99', value: '1', inputmode: 'numeric', 'aria-label': t('Season') }) : null;
              const b = h('button', { class: 'btn small', type: 'button', onclick: () => pick(y, season ? Number(season.value) || 1 : null, b) }, t('This is it'));
              return h('li', { class: 'sugg' },
                h('div', { class: 'sposter' }, y.poster ? img({ src: imgUrl(y.poster, 'w92'), alt: '', loading: 'lazy', decoding: 'async' }, () => h('span', { class: 'ph2' })) : h('span', { class: 'ph2' })),
                h('div', { class: 'sinfo' }, h('b', {}, y.title), h('small', {}, [y.year, TYPE_LABEL[y.type]].filter(Boolean).join(' · '))),
                h('div', { class: 'uact' }, season ? h('label', { class: 'seasonpick' }, t('Season'), season) : null, b));
            }));
          } catch (e2) {
            err.textContent = e2.message;
          }
          go.disabled = false;
        } }, q, go);
        const panel = h('div', { hidden: true }, form, err, hits);
        const more = h('button', { class: 'btn small', type: 'button', onclick: () => {
          panel.hidden = !panel.hidden;
          if (!panel.hidden && !hits.firstChild) form.requestSubmit();
        } }, t('Choose title'));
        choosers.set(x, [more, panel]);
        return choosers.get(x);
      };
      const of = (s) => r.items.filter((x) => x.status === s);
      const names = (x) => t('not in {names}', { names: x.missing.map((m) => m.name).join(', ') });
      const jf = r?.items.some((x) => x.missing?.some((m) => isJellyfinId(m.id)));
      fill(filesBox,
        h('h2', {}, t('Check your folders')),
        h('p', { class: 'lead' }, t('Compares the folders on your file server with Plex, Jellyfin and Kodi. {app} only reads the names and changes nothing.')),
        d.dirs && !found.length ? h('p', { class: 'note' }, t('No folder with films or series found below {root} yet. Mount the folder of your file server there, or enter the folders above under Folders on your file server.', { root: d.root })) : null,
        found.length ? h('p', { class: 'note' }, t('Folders: {list}', { list: found.join(', ') })) : null,
        d.error ? h('p', { class: 'formerr' }, d.error) : null,
        d.running ? h('p', { class: 'note', 'aria-live': 'polite' }, d.progress || t('Loading…')) : null,
        found.length || d.running ? h('div', { class: 'uact' }, h('button', { class: 'btn primary', type: 'button', disabled: d.running, onclick: () => loadFiles('/api/files/check') }, t('Check folders'))) : null,
        r && !d.running ? [
          h('p', { class: 'note' }, `${tn(r.total, '{n} folder checked', '{n} folders checked')}. ${r.items.length ? tn(r.items.length, '{n} needs attention.', '{n} need attention.') : t('Everything is in order.')}`),
          r.notes.map((n) => h('p', { class: 'note warn' }, n)),
          group(t('No video in it'), t('The folder is there, but there is no film or episode in it. Often a download that failed or was not moved properly.'), of('empty'), (x) => (x.arr_id ? null : x.type === 'movie' ? t('Radarr does not follow this one') : t('Sonarr does not follow this one'))),
          group(t('A series between the films'), t('There are several episodes in this folder. Choose the series to play them from here, or move the folder to your folder with series for Jellyfin, Plex and Kodi.'), of('series'), (x) => tn(x.episodes, '{n} episode', '{n} episodes')),
          group(t('Missing on every server'), t('There is a video, but no server has it. Have the library scanned, or choose the title to play the file from here in VLC or Kodi.'), of('missing').filter((x) => x.everywhere), names,
            jf ? h('div', { class: 'uact' }, press(t('Have Jellyfin scan'), '/api/files/jellyfin-scan', {}, t('Jellyfin is scanning. Check again in a few minutes.'))) : null),
          group(t('Missing on some servers'), t('At least one server has it, but not all of them.'), of('missing').filter((x) => !x.everywhere), names),
          group(t('Not readable'), t('{app} is not allowed to look in this folder. Check the rights on your file server.'), of('unreadable'), (x) => x.code),
        ] : null,
        d.linked?.length ? h('details', { class: 'ownadd' },
          h('summary', {}, `${t('Played from your file server')} (${d.linked.length})`),
          h('ul', { class: 'ulist' }, d.linked.map((k) => h('li', { class: 'urow' }, h('div', { class: 'shead' },
            h('div', { class: 'uname' }, h('div', { class: 'fname' }, h('b', {}, k.name)), h('small', {}, `→ ${k.tmdb_title || k.tmdb_id}${k.tmdb_year ? ` (${k.tmdb_year})` : ''} · ${TYPE_LABEL[k.type]}`)),
            h('div', { class: 'uact' }, h('button', { class: 'btn small', type: 'button', onclick: () => loadFiles('/api/files/unlink', { id: k.id }) }, t('Undo')))))))) : null);
    }

    // The bar with submenus. Ordinary links, so they work with the arrows and OK on a TV and with Back in the browser.
    const nav = h('nav', { class: 'subnav', 'aria-label': t('Sections of Settings') });
    const drawNav = () => fill(nav, settingsSubs(admin).map((x) => h('a', { href: `#settings/${x.id}`, 'aria-current': x.id === sub ? 'page' : null }, x.label)));
    drawNav();
    // In an ordinary browser we only know after a request to the server whether there is an app to download.
    if (!APP && !appInfo.data) loadAppInfo().then(() => { if (nav.isConnected) drawNav(); });

    // Per submenu only build what belongs to it: that way connections, users and IPTV do not all load at the same time.
    const sections = {
      display: () => [
        h('div', {},
          h('h2', {}, t('Cards per row')),
          h('p', { class: 'lead' }, t('How many cards sit side by side. This only applies to this device: pick something different on your TV than on your phone.')),
          colsBox()),
        admin ? h('div', {},
          h('h2', {}, t("Logos")),
          h('p', { class: 'lead' }, t("Choose a logo yourself (svg, png or webp, 300 kB at most) for the IMDb, Rotten Tomatoes and Metacritic scores and for Kodi. {app} contains no logos itself. Without a logo the service's name is shown. Choosing files works in your phone's browser, not in the Android app.")),
          logosBox()) : null,
      ],
      account: () => [
        h('div', {},
          h('h2', {}, t('My account')),
          h('p', { class: 'lead' }, t('You are logged in as {name}. Your watchlist, watch history, resume points and lists are yours.', { name: S.me.name })),
          accountBox()),
      ],
      kodi: () => tvHub(admin, connBox),
      iptv: () => [
        h('div', {},
          h('h2', {}, t('Language of the versions')),
          h('p', { class: 'lead' }, t('A provider often has a version of a movie or series in every language. The language you choose comes first at Watch, and the other languages are folded away behind it. Without a version in that language you see all of them.')),
          iptvLangBox()),
        admin ? h('div', {},
          h('h2', {}, t('IPTV of the household')),
          h('p', { class: 'lead' }, t('The provider that everybody of the household may use. Under Users you decide who belongs to it.')),
          connBox) : null,
        h('div', {},
          h('h2', {}, admin ? t('More IPTV') : t('My IPTV')),
          h('p', { class: 'lead' },
            t("Do you have an IPTV subscription of your own? Add it here as an Xtream login or as an m3u list, and you'll see on a movie or series whether it's in there and you can play it. "),
            t('Only you see your own list, unless an admin shares it with the household. Your login stays on the server and never reaches Kodi or your phone. {app} does not use live channels.')),
          iptvBox()),
        h('div', {},
          h('h2', {}, t('Watching now')),
          h('p', { class: 'lead' }, t('Who is using an IPTV connection. When a source is full, {app} goes to another one that has the title.')),
          iptvNowBox()),
      ],
      app: () => [
        tourBlock(),
        h('div', { hidden: true },
          h('h2', {}, t('Updates and wifi')),
          appBox()),
        APP && typeof APP.changeServer === 'function' ? h('div', {},
          h('h2', {}, 'Server'),
          h('p', { class: 'lead' }, t('This app is connected to {server}. Has the server moved, or do you use a different address at home and on the road (for example via a VPN)? Change it here.', { server: String(APP.getServerUrl?.() || t('your server')) })),
          h('button', { class: 'btn', type: 'button', onclick: () => APP.changeServer() }, t('Change server address'))) : null,
      ],
      users: () => [
        h('div', {},
          h('h2', {}, t('Users')),
          h('p', { class: 'lead' },
            t('Everyone has their own watchlist, watch history and resume points. The library, Sonarr and Radarr are shared. '),
            t('At the first sync after linking, what someone watched on Plex and Jellyfin is merged and written back to the other.')),
          S.cfg.trusted_header
            ? h('p', { class: 'lead' }, t('Your reverse proxy (for example Authelia) determines who you are. The name below must match your login name.'))
            : h('p', { class: 'lead' }, t('A new account gets a one-time code. You pass it on; the user chooses a password with it. You never see a password.')),
          box),
        S.session?.tv_profiles ? h('p', { class: 'note' }, t('Which TVs and devices know people: see Kodi and TV.'), ' ', h('a', { href: '#settings/kodi' }, t('Open Kodi and TV'))) : null,
      ],
      connections: () => [
        h('div', {},
          h('h2', {}, t('Connections')),
          h('p', { class: 'lead' },
            t('Here you enter the addresses and keys of your services. It works immediately, without a restart, and takes precedence over the .env file on the server. '),
            t('Keys and tokens are never shown again. Only admins see and change these settings.')),
          h('p', {}, h('a', { class: 'btn small', href: '#settings/start' }, t('Go through it step by step'))),
          connBox),
        admin ? publicBox() : null,
        admin ? missBox : null,
        admin ? filesBox : null,
      ],
      log: () => [
        h('div', {},
          h('h2', {}, t('Log')),
          h('p', { class: 'lead' },
            t('What {app} did and what went wrong: syncing, reading your IPTV provider, logging in, Kodi and errors. '),
            t("Passwords, keys and login names never end up in it, nor what anyone watches. For a user's IPTV source it only says that, and how it went, without an address or counts. "),
            t('Lines older than 30 days or beyond the last 10,000 disappear automatically.')),
          logBox()),
      ],
      about: () => [
        h('div', {},
          h('h2', {}, t('About')),
          h('p', { class: 'lead' }, t('{app} keeps track of what you watch, from any source: Plex, Jellyfin, Kodi, IPTV, a streaming service or the cinema. What it can see itself it keeps up to date; the rest you mark as watched with one tap.')),
          h('p', { class: 'lead' }, t('This product uses the TMDB API but is not endorsed or certified by TMDB. Streaming service information comes from JustWatch.'))),
      ],
    };

    // append (and not root.append): empty parts are skipped instead of being shown as the text "null".
    root.subnav = nav; // is the second row of tabs under the main tabs (renderView)
    const section = Object.hasOwn(sections, sub) ? sections[sub] : sections.display;
    if (guide || welcome) root.subnav = null;
    append(root, [guide ? h('div', { class: 'guide' }, guideHead, connBox, guideFoot)
      : welcome ? h('div', { class: 'guide' }, h('div', { class: 'ghead' }, h('h1', { class: 'h' }, t('Welcome, {name}!', { name: S.me.name })), h('p', { class: 'lead' }, t('{app} keeps track of what you watch, from any source: Plex, Jellyfin, Kodi, IPTV, a streaming service or the cinema. What it can see itself it keeps up to date; the rest you mark as watched with one tap.')), h('p', { class: 'lead' }, S.me.setup ? t('A few things so that everything works on your phone and on the TV. You need VLC; the rest you can skip.') : t('A few things so that everything works on your phone and on the TV.'))), welcomeBox())
        : section()]);
    return root;
  }

  // If a bar does not fit in the width (phone), let the chosen tab stay in view. The height of both bars together determines where sticky
  // headings (Watched, By day) stay under.
  function keepTabsInView() {
    const tab = $('.tabs a[aria-current="page"]');
    if (tab && tab.parentElement.scrollWidth > tab.parentElement.clientWidth) tab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
    const sub = $('.subnav a[aria-current="page"]');
    const box = $('#subtabs');
    if (sub && box.scrollWidth > box.clientWidth) sub.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
    syncTabsHeight();
  }
  function syncTabsHeight() {
    const wrap = $('#tabwrap');
    // With a second row the main tabs scroll away: only that row stays at the top, so sticky headings stay under it.
    const bar = wrap && wrap.classList.contains('has-sub') ? $('#subtabs') : wrap;
    if (bar) document.documentElement.style.setProperty('--tabs-h', `${bar.offsetHeight}px`);
  }

  function renderView() {
    stopSelecting();
    const main = $('#content');
    for (const a of document.querySelectorAll('.tabs a')) {
      if (a.dataset.view === S.view) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    // During "Get started" there is nowhere to go yet, so the menus are not there either.
    document.documentElement.classList.toggle('insetup', !!S.me?.setup && !onTv());
    $('#userlabel').classList.toggle('here', S.view === 'settings'); // on a phone your picture is the way to Settings
    let node;
    if (S.view === 'settings') node = settingsView();
    else if (S.meError) node = empty(t('You were not recognised'), S.meError);
    else if (S.view === 'mine') node = mineView();
    else if (S.view === 'lists') node = S.listId ? listDetailView(S.listId) : listsView();
    else if (S.view === 'calendar') node = calendarView();
    else node = discoverView();
    // Whoever chose a section (Settings, Watchlist) on a TV keeps the focus on that section (the old button has now been replaced).
    const onSub = !!document.activeElement?.closest?.('.subnav');
    main.replaceChildren(node);
    // Watchlist and Settings have a second row of tabs, directly under the main tabs.
    const bar = $('#subtabs');
    bar.replaceChildren(...(node.subnav ? [node.subnav] : []));
    bar.hidden = !node.subnav;
    $('#tabwrap').classList.toggle('has-sub', !!node.subnav);
    keepTabsInView();
    if (onSub && node.subnav) node.subnav.querySelector('a[aria-current="page"]')?.focus({ preventScroll: true });
  }

  /* --------------------------------- detailpaneel --------------------------------- */

  const T = { type: null, id: null, data: null, open: new Set(), eps: new Map(), sel: new Map(), busy: false, token: 0, pushed: false, from: null, src: null, panel: null, extras: null };

  const isOpen = () => $('#drawer').classList.contains('on');

  function showDrawer() {
    const dr = $('#drawer');
    if (!isOpen()) T.from = document.activeElement;
    dr.classList.add('on');
    dr.setAttribute('aria-hidden', 'false');
    $('#scrim').classList.add('on');
    $('#shell').inert = true;
    document.body.style.overflow = 'hidden';
  }

  function hideDrawer() {
    const dr = $('#drawer');
    dr.classList.remove('on');
    dr.setAttribute('aria-hidden', 'true');
    $('#scrim').classList.remove('on');
    $('#shell').inert = false;
    document.body.style.overflow = '';
    T.token++;
    const from = T.from;
    T.from = null;
    // The card you came from: on a TV with the arrows the focus has to come back there, even if the list is rebuilt because something
    // changed (then the old card no longer exists, but a card with the same address does).
    const mark = from && from.isConnected && from.matches?.('button.card') ? { type: from.dataset.type, id: from.dataset.id } : null;
    if (from && from.isConnected) from.focus();
    if (S.dirty) {
      S.dirty = false;
      renderView();
      if (mark && isTvMode()) {
        const again = Array.from(document.querySelectorAll('button.card')).find((c) => c.dataset.type === mark.type && c.dataset.id === mark.id);
        if (again) again.focus({ preventScroll: true });
      }
    }
  }

  // The address of the current view, also when a list of your own is open.
  const viewHash = () => (S.view === 'discover' && S.colId ? `discover/collection/${S.colId}` : S.view === 'discover' && S.personId ? `discover/person/${S.personId}` : S.view === 'lists' && S.listId ? `lists/${S.listId}` : S.view === 'settings' && S.sub ? `settings/${S.sub}` : S.view === 'mine' ? `mine/${S.mine}` : S.view);

  function navigateToTitle(type, id) {
    T.pushed = true;
    location.hash = `${viewHash()}/${type}/${id}`;
  }

  function closeDrawer() {
    if (!isOpen()) return;
    if (T.pushed) {
      T.pushed = false;
      history.back();
    } else {
      history.replaceState(null, '', `#${viewHash()}`);
      hideDrawer();
    }
  }

  const STATUS_NL = { Ended: t('Ended'), 'Returning Series': t('Still running'), Canceled: t('Cancelled'), 'In Production': t('In production') };

  function runtimeText(min) {
    if (!min) return null;
    return min >= 60 ? t('{h} h {m} min', { h: Math.floor(min / 60), m: min % 60 }) : t('{m} min', { m: min });
  }

  async function openTitle(type, id) {
    const token = ++T.token;
    Object.assign(T, { type, id, data: null, open: new Set(), eps: new Map(), sel: new Map(), busy: false, src: null, panel: null, extras: null, lastFocus: null, opener: null, hadPanel: false, focusPanel: false, col: null });
    showDrawer();
    renderDrawer();
    try {
      const data = await api(`/api/title/${type}/${id}`);
      if (token !== T.token) return;
      T.data = data;
      loadExtras(token);
      if (data.collection) loadCollection(token);
      if (type === 'tv') {
        const s = data.seasons.find((x) => x.watched < x.episode_count) || null;
        if (s) {
          T.open.add(s.number);
          const r = await api(`/api/season/${id}/${s.number}`);
          if (token !== T.token) return;
          T.eps.set(s.number, r.episodes);
        }
      }
      renderDrawer();
    } catch (e) {
      if (token === T.token) renderDrawer(e);
    }
  }

  // The other films of the same collection. Just like the ratings: they appear when they are there.
  async function loadCollection(token) {
    try {
      const c = await api(`/api/collection/${T.data.collection.id}`);
      if (token !== T.token || c.parts.length < 2) return;
      T.col = c;
      renderDrawer();
    } catch { /* the page works without */ }
  }

  // Ratings and broadcast time come from other sources and must not hold up the page: they appear when they are there.
  async function loadExtras(token) {
    try {
      const x = await api(`/api/extras/${T.type}/${T.id}`);
      if (token !== T.token) return;
      T.extras = x;
      renderDrawer();
    } catch { /* additions are missing: the page works without */ }
  }

  async function reloadTitle(token) {
    const data = await api(`/api/title/${T.type}/${T.id}`);
    if (token !== T.token) return;
    T.data = data;
    await Promise.all([...T.open].map(async (n) => {
      const r = await api(`/api/season/${T.id}/${n}`);
      T.eps.set(n, r.episodes);
    }));
  }

  // The change is always kept in the app. If writing to Plex or Jellyfin fails, we say so right away.
  function noteWriteback(w) {
    if (!w) return;
    if (w.failed?.length) {
      const errors = [...new Set(w.failed.map((f) => f.error))].join(' · ');
      toast(t('Saved, but not updated everywhere. {errors}. {app} will try again at the next sync.', { errors }), 'error');
    } else if (w.waiting?.length) {
      toast(t('Saved. {names} did not answer (is it on?); the change waits there until the next sync.', { names: w.waiting.join(', ') }));
    } else if (w.slow) {
      toast(t('Saved. Plex and Jellyfin are being updated in the background.'));
    }
  }

  async function act(fn, { reload = false } = {}) {
    const token = T.token;
    T.busy = true;
    renderDrawer();
    try {
      const res = await fn();
      noteWriteback(res?.writeback);
      if (token !== T.token) return;
      S.dirty = true;
      if (res?.state) T.data.state = res.state;
      if (reload) await reloadTitle(token);
      if (res?.message) toast(res.message);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      if (token === T.token) {
        T.busy = false;
        renderDrawer();
      }
    }
  }

  async function toggleEpisode(season, ep) {
    const list = T.eps.get(season);
    const e = list.find((x) => x.episode_number === ep);
    const s = T.data.seasons.find((x) => x.number === season);
    const next = !e.watched;
    const token = T.token;
    // A finished (or marked-unwatched) episode no longer has a resume point. On an error we put it back.
    const prevEp = e.resume;
    const prevState = T.data.state.resume;
    e.watched = next;
    e.resume = null;
    if (prevState && prevState.season === season && prevState.episode === ep) T.data.state.resume = null;
    if (s) s.watched += next ? 1 : -1;
    T.sel.set(season, ep);
    renderDrawer();
    try {
      const res = await api('/api/watched', { type: 'tv', tmdb_id: T.id, season, episode: ep, watched: next });
      noteWriteback(res.writeback);
      if (token !== T.token) return;
      T.data.state = res.state;
      S.dirty = true;
    } catch (err) {
      e.watched = !next;
      e.resume = prevEp;
      if (token === T.token) T.data.state.resume = prevState;
      if (s) s.watched += next ? -1 : 1;
      toast(err.message, 'error');
    }
    if (token === T.token) renderDrawer();
  }

  async function toggleSeason(n) {
    if (T.open.has(n)) {
      T.open.delete(n);
      renderDrawer();
      return;
    }
    T.open.add(n);
    renderDrawer();
    if (!T.eps.has(n)) {
      const token = T.token;
      try {
        const r = await api(`/api/season/${T.id}/${n}`);
        if (token !== T.token) return;
        T.eps.set(n, r.episodes);
      } catch (e) {
        T.open.delete(n);
        toast(e.message, 'error');
      }
      renderDrawer();
    }
  }

  function seasonSection(s) {
    const open = T.open.has(s.number);
    const eps = T.eps.get(s.number);
    const pct = s.episode_count ? Math.min(100, Math.round((s.watched / s.episode_count) * 100)) : 0;
    const head = h('button', {
      class: 'shead', type: 'button', 'aria-expanded': String(open), onclick: () => toggleSeason(s.number),
    }, h('span', { class: 'nm' }, s.name || t('Season {number}', { number: s.number })), h('span', { class: 'ct' }, t('{watched} of {total}', { watched: s.watched, total: s.episode_count })), h('span', { class: 'chev' }, icon('chevron', 18)));
    const meter = h('div', { class: 'smeter', 'aria-hidden': 'true' }, pct ? h('i', { class: pct >= 100 ? 'full' : '', style: `width:${pct}%` }) : null);
    const parts = [head, meter];
    if (open) {
      if (!eps) {
        parts.push(h('p', { class: 'note' }, t('Loading…')));
      } else {
        const sel = eps.find((x) => x.episode_number === T.sel.get(s.number));
        const info = h('p', { class: 'epinfo', 'aria-live': 'polite' });
        const ov = h('p', { class: 'epov' });
        const partOf = (e) => (!e.watched && e.resume?.position_ms ? e.resume : null);
        const show = (e) => {
          const p = partOf(e);
          fill(ov, e.overview || '', e.overview && e.overview_lang === 'en' ? h('small', {}, t(' (English)')) : null);
          fill(info, `${e.episode_number}. ${e.name || t('Untitled')}`,
            e.air_date ? h('span', {}, e.aired ? niceDate(e.air_date, false) : t('appears {date}', { date: niceDate(e.air_date, false) })) : null,
            p ? h('span', { class: 'resumed' }, t('resume at {v1}', { v1: hms(p.position_ms) })) : null,
            e.aired ? h('button', { class: 'btn play', type: 'button', onclick: () => loadSources(s.number, e.episode_number) }, icon('play', 12), t('Watch')) : null);
        };
        if (sel) show(sel);
        const frames = h('div', { class: 'frames', role: 'group', 'aria-label': t('Episodes of {v1}', { v1: s.name || t('season {n}', { n: s.number }) }) },
          eps.map((e) => {
            const p = partOf(e);
            const pct = p?.duration_ms ? Math.min(95, Math.max(10, Math.round((p.position_ms / p.duration_ms) * 100))) : 50;
            const b = h('button', {
              class: `fr${e.watched ? ' on' : ''}${p ? ' part' : ''}`, type: 'button', 'aria-pressed': String(e.watched), disabled: !e.aired || T.busy,
              style: p ? `--p:${pct}%` : null,
              'aria-label': t('Episode {number}: {name}', { number: e.episode_number, name: e.name || t('untitled') }) + (e.aired ? '' : t(', not aired yet')) + (p ? t(', in progress, resume at {time}', { time: hms(p.position_ms) }) : ''),
              onclick: () => toggleEpisode(s.number, e.episode_number),
            }, e.episode_number);
            b.addEventListener('mouseenter', () => show(e));
            b.addEventListener('focus', () => show(e));
            return b;
          }));
        const allSeen = eps.filter((e) => e.aired).every((e) => e.watched);
        parts.push(h('div', { class: 'sbody' }, frames, info, ov,
          h('div', { class: 'sact' },
            h('button', {
              class: 'btn', type: 'button', disabled: T.busy,
              onclick: () => act(() => api('/api/watched', { type: 'tv', tmdb_id: T.id, season: s.number, watched: !allSeen }), { reload: true }),
            }, allSeen ? t('Mark season as unwatched') : t('Mark season as watched')))));
      }
    }
    return h('div', { class: 'season' }, ...parts);
  }

  function resumeBlock(d) {
    const r = d.state.resume;
    if (!r) return null;
    const pct = r.duration_ms ? Math.min(100, Math.round((r.position_ms / r.duration_ms) * 100)) : 0;
    const where = d.type === 'tv' && r.season ? `${epCode(r.season, r.episode)} ` : '';
    return h('div', { class: 'resume' },
      h('div', {},
        h('b', {}, t('Keep watching')),
        h('span', {}, `${where}${r.duration_ms ? t('at {time} of {total}', { time: hms(r.position_ms), total: hms(r.duration_ms) }) : t('at {time}', { time: hms(r.position_ms) })}`)),
      pct ? h('div', { class: 'smeter', 'aria-hidden': 'true' }, h('i', { style: `width:${pct}%` })) : null,
      // Clearing the resume point is under More: here you only want to go on.
      h('button', { class: 'btn primary', type: 'button', onclick: () => (d.type === 'tv' && r.season ? loadSources(r.season, r.episode) : loadSources(null, null)) },
        icon('play', 14), h('span', {}, t('Watch from {time}', { time: hms(r.position_ms) }))));
  }
  async function clearResume(d) {
    const r = d.state.resume;
    if (!r || !await askYesNo({ title: t('Clear resume point?'), text: t('{title} then starts at the beginning again, also in Plex, Jellyfin and Kodi.', { title: d.type === 'tv' && r.season ? `${d.title} ${epCode(r.season, r.episode)}` : d.title }), yes: t('Clear'), no: t('Cancel') })) return;
    act(() => api('/api/progress', { type: d.type, tmdb_id: d.tmdb_id, position_ms: 0, ...(d.type === 'tv' ? { season: r.season, episode: r.episode } : {}) }), { reload: d.type === 'tv' });
  }
  // More, Episodes: to the season you are in, opened.
  function goToEpisodes(d) {
    const s = d.seasons.find((x) => x.number === d.state.resume?.season) || d.seasons.find((x) => x.watched < x.episode_count) || d.seasons[0];
    if (!T.open.has(s.number)) toggleSeason(s.number);
    // After the menu has given the focus back.
    setTimeout(() => {
      const head = document.querySelectorAll('#drawer .seasons .shead')[d.seasons.indexOf(s)];
      head?.focus({ preventScroll: true });
      (head?.closest('.season') || head)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }, 80);
  }

  /* ----------------------------- Watch: opening sources ----------------------------- */

  const HOW = { flatrate: t('subscription'), free: t('free'), ads: t('with ads'), rent: t('rent'), buy: t('buy') };

  // Asks the server where this movie or episode can be found. Without numbers: the next episode.
  async function loadSources(season, episode) {
    const token = T.token;
    aboutToOpenPanel();
    T.panel = null;
    T.src = { loading: true };
    T.jump = true; // jump to the panel right away
    renderDrawer();
    // In parts: first what is known right away (title, episode and streaming services), then each source separately. A server that answers
    // slowly does not hold up the other options this way: what is there is shown right away, the rest appears as soon as it is in.
    const url = (part) => `/api/sources/${T.type}/${T.id}?${season ? `season=${season}&episode=${episode}&` : ''}part=${part}`;
    let holder;
    try {
      const base = await api(url('base'));
      if (token !== T.token) return;
      const wanted = base.parts || [];
      holder = { data: { ...base, pending: new Set(wanted) } };
      T.src = holder;
      renderDrawer();
      wanted.forEach((part) => {
        api(url(part))
          .then((r) => Object.assign(holder.data, r))
          .catch((e) => {
            if (part === 'links') holder.data.links = { enabled: true, note: t('Fetching the direct links failed ({message}). The streaming apps open on their home page.', { message: e.message }) };
            else holder.data[part] = { error: e.message };
          })
          .finally(() => {
            holder.data.pending.delete(part);
            if (token === T.token && T.src === holder) renderDrawer();
          });
      });
    } catch (e) {
      if (token !== T.token) return;
      T.src = { error: e.message };
      renderDrawer();
    }
  }

  // What you have to look up in an app: the title, and for a series also which episode.
  const looking = (x) => (x.target ? t('"{title}" and choose {code}', { title: x.title, code: x.target.code }) : `"${x.title}"`);

  const webUrl = (u) => (typeof u === 'string' && /^https?:\/\//.test(u) ? u : null);

  // Carries out a command through the Android app. spec = { name, packages, deep_link, fallback_url } or { url }. Returns the answer of the
  // app ("ok", "launched", "web", "missing", "wifi" or "error:...").
  function openNative(spec, label, call = 'open') {
    let res;
    try {
      res = String(APP[call](JSON.stringify(spec)));
    } catch (e) {
      res = `error:${e.message}`;
    }
    if (res === 'launched') toast(t('{name} has been opened. Search for {label}.', { name: spec.name, label }));
    else if (res === 'web') toast(t('Opened in the browser.'));
    else if (res === 'missing') toast(t('{name} is not on this phone.', { name: spec.name }), 'error');
    else if (res === 'wifi') toast(t('You\'re not on wifi, so the stream is waiting. Turn off "Wifi only" under Settings, Android app if you want it anyway.'), 'error');
    else if (res.startsWith('error:')) toast(t('Opening failed: {v1}', { v1: appText(res.slice(6)) }), 'error');
    return res;
  }

  // Is the app running on the TV that Kodi is also on? Then the app starts Kodi itself if needed, and makes sure that after Stop in Kodi
  // you are back in the app (the server closes the stream and Kodi quits, see src/kodiwatch.js).
  const KODI_APP = { name: 'Kodi', packages: ['org.xbmc.kodi'], deep_link: null, fallback_url: null };
  // With more than one Kodi, what a device is is a choice for that device (Settings, Kodi and TV): which of the Kodi's runs on this device itself.
  // With one Kodi there is nothing to choose.
  function kodiHere() {
    const list = kodiList();
    if (list.length === 1) return list[0].id;
    const v = store.get(`${i18n.slug}.kodihere`);
    return list.some((k) => k.id === v) ? v : null;
  }
  const kodiOnThisTv = (id) => !!APP && isTvMode() && !!id && kodiHere() === id;

  // Plays something on Kodi. On the TV: first bring Kodi to the front (or start it), and let the server wait until Kodi answers.
  async function playOnKodi(path, body) {
    if (!kodiOnThisTv(body.kodi)) {
      // The server may have to start Kodi on the TV first (a TV that is paired for opening titles): that takes a while.
      // A TV that was off, or a Kodi that is slow, can take more than a minute: say that it is still busy, so that it does not look stuck.
      const slow = setTimeout(() => toast(t('One moment, Kodi may have to start on the TV first…')), 3500);
      const slower = setTimeout(() => toast(t('Kodi is still starting on the TV. Playing starts as soon as its screen is ready, this can take up to a minute.')), 18000);
      try {
        return await api(path, body);
      } finally {
        clearTimeout(slow);
        clearTimeout(slower);
      }
    }
    try {
      APP.open(JSON.stringify(KODI_APP));
    } catch { /* no Kodi app to open: the server then reports that Kodi cannot be reached */ }
    return api(path, { ...body, back: true, wait: true });
  }

  function sourceLink(text, url, cls = 'btn', label = '') {
    const u = webUrl(url);
    if (!u) return null;
    if (APP) return h('button', { class: cls, type: 'button', onclick: () => (isYoutube(u) ? openYoutube(u, label || text) : openNative({ url: u }, '')) }, text);
    return h('a', { class: cls, href: u, target: '_blank', rel: 'noopener noreferrer' }, text);
  }

  // YouTube on a TV plays a link with the profile that was used last, without asking. Nothing outside that app can make it ask, but it does so
  // itself when it is opened without a video. So on a TV you can choose the profile first; back here the video is one press away.
  const YT_KEY = `${i18n.slug}.youtube`;
  const YT_APP = { name: 'YouTube', packages: ['com.google.android.youtube.tv', 'com.google.android.youtube'], deep_link: null, fallback_url: null };
  const isYoutube = (url) => /^https?:\/\/((www|m)\.)?(youtube\.com|youtu\.be)\//i.test(url);
  // x = the title, if this is the title itself (and not a trailer): then we ask afterwards whether it was finished.
  async function openYoutube(url, label, x = null) {
    const play = () => {
      const res = openNative({ url }, '');
      if (x && !res.startsWith('error')) noteAway(x);
    };
    if (!isTvMode()) return play();
    const first = await askYesNo({
      title: t('Which YouTube profile?'),
      text: t('YouTube plays this with the profile that was used last. To use another one: choose an account in YouTube first and come back here with Back. The video is then ready for you. As a guest YouTube asks you to log in.'),
      yes: t('Choose a profile first'),
      no: t('Play right away'),
      later: true,
    });
    if (first === null) return;
    if (!first) return play();
    store.set(YT_KEY, JSON.stringify({ url, label, at: Date.now(), x: x && { type: x.type, tmdb_id: x.tmdb_id, title: x.title, target: x.target || null } }));
    let res = 'missing';
    try { res = String(APP.open(JSON.stringify(YT_APP))); } catch { /* an old app */ }
    if (res !== 'launched' && res !== 'ok') { // no YouTube app: then there is no profile to choose either
      store.del(YT_KEY);
      play();
    }
  }
  async function youtubeCheck() {
    let note = null;
    try { note = JSON.parse(store.get(YT_KEY) || 'null'); } catch { /* unreadable */ }
    if (!note) return;
    if (Date.now() - note.at < 3000 || S.loggedOut || !S.me) return;
    if (Date.now() - note.at > 15 * 60e3 || !isYoutube(note.url || '')) return void store.del(YT_KEY);
    if ($('#dlg')) return;
    store.del(YT_KEY); // once
    if (await askYesNo({ title: t('Profile chosen?'), text: note.label, yes: t('Play on YouTube'), no: t('Cancel') })) {
      const res = openNative({ url: note.url }, '');
      if (note.x && !res.startsWith('error')) noteAway(note.x);
    }
  }

  function sourceRow(name, hint, ...buttons) {
    return h('div', { class: 'wrow' },
      h('div', { class: 'wname' }, h('b', {}, name), hint ? h('small', {}, hint) : null),
      h('div', { class: 'kbtns' }, buttons));
  }

  /* ---- open on the TV ---- */

  // Where the Watch panel plays things. One choice at the top, and every source below shows only what belongs to it:
  //  - here: on the device you are holding (or, on the TV app, this TV itself), in VLC, Kodi or another player;
  //  - a TV that is paired (Settings, Kodi and TV): streaming apps, Plex and Jellyfin open there, and IPTV and the Kodi library play in the Kodi
  //    that runs on it;
  //  - a Kodi that is not on a paired TV (a tablet, or a TV that is not paired): only what Kodi can play, through its web connection.
  // Remembered per device. Without a TV or Kodi there is nothing to choose.
  const tvList = () => (isTvMode() ? [] : S.cfg.tvs || []);
  const TV_KEY = `${i18n.slug}.opentv`;
  function playTargets() {
    const kodis = kodiList();
    const taken = new Set();
    // On the TV app, the Kodi on this TV belongs to "this TV"; on a phone, Kodi is never "here" (that is another Kodi, with its own library).
    const mine = isTvMode() ? kodis.filter((k) => kodiOnThisTv(k.id)).map((k) => k.id) : [];
    mine.forEach((id) => taken.add(id));
    const out = [{ key: '', here: true, name: isTvMode() ? t('This TV') : t('This device'), kodis: mine }];
    for (const tv of tvList()) {
      const ids = kodis.filter((k) => k.tv === tv.id && !taken.has(k.id)).map((k) => k.id);
      ids.forEach((id) => taken.add(id));
      out.push({ key: `tv:${tv.id}`, name: tv.name, tv, kodis: ids });
    }
    for (const k of kodis) if (!taken.has(k.id)) out.push({ key: `kodi:${k.id}`, name: manyKodis() ? k.name : t('TV'), kodis: [k.id] });
    return out;
  }
  function playTarget() {
    const list = playTargets();
    const v = store.get(TV_KEY);
    return list.find((g) => g.key === v) || list.find((g) => g.key === `tv:${v}`) || list[0]; // (a number alone is what older versions saved)
  }
  const tvTarget = () => playTarget().tv || null; // the paired TV that is chosen
  const awayOnly = () => { const g = playTarget(); return !g.here && !g.tv; }; // a Kodi without a TV that can be opened
  function tvPicker() {
    const list = playTargets();
    if (list.length < 2) return null;
    const cur = playTarget();
    return h('div', { class: 'tvpick' }, h('span', { class: 'kgl' }, t('Watch on')),
      chipGroup(t('Watch on'), list.map((g) => [g.key, g.name]), cur.key, (v) => {
        if (v) store.set(TV_KEY, v);
        else store.del(TV_KEY);
        renderDrawer();
      }),
      h('small', { class: 'tvwhat' }, cur.here ? (isTvMode() ? t('Everything below plays on this TV.') : t('Everything below plays on this device.')) : t('Everything below plays on {name}.', { name: cur.name })));
  }
  async function sendToTv(tv, x, what, name, btn) {
    if (btn) btn.disabled = true;
    try {
      const r = await api(`/api/tvs/${tv.id}/open`, { what, name, type: x.type, tmdb_id: x.tmdb_id, ...(x.target ? { season: x.target.season, episode: x.target.episode } : {}) });
      const words = { name: r.name, tv: r.tv };
      if (!r.sure) toast(t('{name} was sent to {tv}. The TV does not say whether it opened.', words));
      else if (r.direct) toast(t('{name} is open on {tv}.', words));
      else toast(t('{name} is open on {tv}. Search there for {label}.', { ...words, label: looking(x) }));
      return r;
    } catch (e) {
      toast(e.message, 'error');
      return null;
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  // A button in a row of the Watch panel that opens an app on the chosen TV.
  function tvButton(tv, x, what, name, after) {
    const app = /^jellyfin/.test(what) ? 'Jellyfin' : /^kodi/.test(what) ? 'Kodi' : /^plex/.test(what) ? 'Plex' : null;
    const logo = app ? playerLogo(app) : pillIcon('play');
    const b = h('button', { class: `svc svcbtn has${bare(logo)}`, type: 'button' }, logo, h('span', {}, t('Watch on TV')));
    b.title = t('Open on {tv}', { tv: tv.name });
    b.addEventListener('click', async () => {
      const r = await sendToTv(tv, x, what, name, b);
      if (r && after) after(r, b);
    });
    return b;
  }

  function plexRow(x) {
    const p = x.plex;
    if (!p) return null;
    if (p.error) return sourceRow('Plex', p.error);
    if (awayOnly()) return sourceRow('Plex', t('{source} cannot be opened on {name} from here.', { source: 'Plex', name: playTarget().name }));
    const tv = tvTarget();
    if (tv) return sourceRow('Plex', p.exact ? null : t('This episode is not on Plex; this opens the series.'), tvButton(tv, x, 'plex', 'Plex'));
    const logo = playerLogo('Plex');
    const open = APP
      ? h('button', {
        class: `svc svcbtn has${bare(logo)}`, type: 'button',
        onclick: () => openNative({ name: 'Plex', packages: [p.app.package], deep_link: { uri: p.app.uri, extras: p.app.extras }, fallback_url: p.web_url }, looking(x)),
      }, logo, h('span', {}, t('Open in Plex')))
      : null;
    return sourceRow('Plex', p.exact ? null : t('This episode is not on Plex; this opens the series.'), open, pillLink(playerLogo('Plex'), 'Plex Web', p.web_url));
  }

  // The Jellyfin apps cannot open a title through a link. What does work: the server tells the open app what to play (like a remote
  // does). On the phone or TV app we first bring Jellyfin to the front, and the server waits until the app shows up.
  const JELLYFIN_APPS = {
    tv: { name: 'Jellyfin', packages: ['org.jellyfin.androidtv', 'org.jellyfin.mobile'], deep_link: null, fallback_url: null },
    phone: { name: 'Jellyfin', packages: ['org.jellyfin.mobile', 'org.jellyfin.androidtv'], deep_link: null, fallback_url: null },
  };
  async function playOnJellyfin(x, server = 'jellyfin') {
    const device = APP ? (isTvMode() ? 'tv' : 'phone') : '';
    const body = { type: x.type, tmdb_id: x.tmdb_id, device, server, ...(x.target ? { season: x.target.season, episode: x.target.episode } : {}) };
    if (APP) {
      let res = '';
      try {
        res = String(APP.open(JSON.stringify(JELLYFIN_APPS[device])));
      } catch (e) {
        res = `error:${e.message}`;
      }
      if (res === 'missing') throw new Error(isTvMode() ? t('Jellyfin is not on this TV.') : t('Jellyfin is not on this phone.'));
      body.wait = true;
    }
    return api('/api/jellyfin/play', body);
  }

  // One row per Jellyfin server that has this title (id = 'jellyfin', 'jellyfin2', ...), with the name that someone gave the server.
  function jellyfinRow(x, id = 'jellyfin') {
    const j = x[id];
    if (!j) return null;
    const name = j.name || jellyfinLabel(id);
    if (j.error) return sourceRow(name, j.error);
    if (awayOnly()) return sourceRow(name, t('{source} cannot be opened on {name} from here.', { source: 'Jellyfin', name: playTarget().name }));
    const tv = tvTarget();
    // Jellyfin on the TV: first the app, then the server tells it what to play (it waits until the app has started).
    if (tv) {
      return sourceRow(name, j.exact ? null : t('This episode is not on Jellyfin; this opens the series.'), tvButton(tv, x, id, name, !j.play ? null : async (r, b) => {
        b.disabled = true;
        try {
          const p = await api('/api/jellyfin/play', { type: x.type, tmdb_id: x.tmdb_id, device: 'tv', wait: true, server: id, ...(x.target ? { season: x.target.season, episode: x.target.episode } : {}) });
          toast(t('{label} is playing in Jellyfin on {device}', { label: p.label, device: p.device }));
        } catch (e) {
          toast(e.message, 'error');
        }
        b.disabled = false;
      }));
    }
    const hint = [!j.exact && t('This episode is not on Jellyfin; this opens the series.'), APP && !j.play && t('The Jellyfin app cannot open a title. Search for {v1}.', { v1: looking(x) })].filter(Boolean).join(' ');
    const jlogo = playerLogo('Jellyfin');
    const open = APP && !j.play
      ? h('button', {
        class: `svc svcbtn has${bare(jlogo)}`, type: 'button',
        onclick: () => openNative({ name: 'Jellyfin', packages: [j.app.package], deep_link: null, fallback_url: j.web_url }, looking(x)),
      }, jlogo, h('span', {}, t('Jellyfin app')))
      : null;
    let play = null;
    if (j.play) {
      const label = !APP ? t('Play in Jellyfin') : isTvMode() ? t('Play on this TV in Jellyfin') : t('Play in the Jellyfin app');
      const plogo = playerLogo('Jellyfin');
      play = h('button', { class: `svc svcbtn has${bare(plogo)}`, type: 'button', title: t('Tells the open Jellyfin app what to play') }, plogo, h('span', {}, label));
      play.addEventListener('click', async () => {
        play.disabled = true;
        try {
          const r = await playOnJellyfin(x, id);
          toast(r.position_ms > 0
            ? t('{label} is playing in Jellyfin on {device}, resuming at {time}', { label: r.label, device: r.device, time: hms(r.position_ms) })
            : t('{label} is playing in Jellyfin on {device}', { label: r.label, device: r.device }));
        } catch (e) {
          toast(e.message, 'error');
        } finally {
          play.disabled = false;
        }
      });
    }
    return sourceRow(name, hint || null, play, pillLink(playerLogo('Jellyfin'), manyJellyfins() ? t('{name} Web', { name }) : 'Jellyfin Web', j.web_url), open);
  }

  // The logo in the button of a player: the one you chose yourself (Kodi), otherwise the one of its own website, otherwise the first letter.
  const playerLogo = (name) => (name === 'Kodi' && brandLogo('kodi', 20)) || serviceLogo({ name, logo_url: S.cfg.player_logos?.[name.toLowerCase()] });
  const bare = (logo) => (logo.tagName === 'IMG' ? '' : ' nologo'); // a letter needs a little more room
  // Every button of a source has the look of a streaming service: a little picture (the logo of the app, or an icon), the name, and a green
  // border because it is there and it works. `pillIcon` is the picture for a button without a logo.
  const pillIcon = (name) => h('span', { class: 'svcph', 'aria-hidden': 'true' }, icon(name, 12));
  const PILL = 'svc svcbtn has nologo';
  function pillLink(logo, text, url) {
    const u = webUrl(url);
    if (!u) return null;
    const cls = `svc svcbtn has${bare(logo)}`;
    if (APP) return h('button', { class: cls, type: 'button', onclick: () => openNative({ url: u }, '') }, logo, h('span', {}, text));
    return h('a', { class: cls, href: u, target: '_blank', rel: 'noopener noreferrer' }, logo, h('span', {}, text));
  }

  // Kodi is controlled from the server: the app tells Kodi what to play. One row per Kodi that is set up (id = 'kodi', 'kodi2', ...).
  function kodiRow(x, id) {
    const k = x[id];
    if (!k) return null;
    const multi = manyKodis();
    const name = k.name || kodiLabel(id);
    const g = playTarget();
    const mine = g.kodis.includes(id); // this Kodi plays what was chosen at the top
    const here = kodiOnThisTv(id);
    // If Kodi is also on this device itself, you can open that app here. That is another Kodi, with a library of its own: the app cannot
    // play or keep track of anything in it. (With several Kodi's it is only offered at the Kodi that is on this device.)
    const spec = { name: 'Kodi', packages: ['org.xbmc.kodi'], deep_link: null, fallback_url: null };
    let onPhone = false;
    try {
      onPhone = !!(APP && String(APP.installed(JSON.stringify({ name: spec.name, packages: spec.packages })) || ''));
    } catch { /* no app */ }
    const applogo = playerLogo('Kodi');
    const app = g.here && !k.error && onPhone && (!multi || kodiHere() === id)
      ? h('button', { class: `svc svcbtn has${bare(applogo)}`, type: 'button', title: t('Opens the Kodi app on this device itself (it has its own library)'), onclick: () => { try { APP.open(JSON.stringify(spec)); } catch { /* nothing to open */ } } }, applogo, h('span', {}, t('Open Kodi here')))
      : null;
    // The title is in this Kodi, but you chose to play somewhere else: say where this one plays, and leave the buttons out.
    if (!mine) {
      const where = playTargets().find((g2) => g2.kodis.includes(id));
      // (A Kodi on a TV is often off: that is nothing to report here, when you are not playing there.)
      return sourceRow(name, where ? t('This Kodi plays on {name}. Choose that above to play it there.', { name: where.name }) : k.error || null, app);
    }
    // Kodi did not answer when we looked (on a TV it quits after Stop, or it is just slow): that does not mean it cannot play. The button is
    // there anyway (the server starts Kodi on a TV that is paired, and otherwise tries and says what went wrong), like the one for IPTV.
    // Any other error (for example a refused password) is only a message.
    if (k.error && !k.unreachable) return sourceRow(name, k.error);
    const canStart = here || !!g.tv; // the server can start Kodi on this TV
    if (!k.error && !k.exact) return sourceRow(name, multi ? t('This episode is not in {name}.', { name }) : t('This episode is not in Kodi.'));
    const hint = k.resumes
      ? null
      : k.owner ? t("Kodi's watch position is {owner}'s. Here you start from the beginning.", { owner: k.owner }) : t('Under Users, choose whose watch status comes from Kodi, to keep your place.');
    // The same shape as the streaming services: logo, name and what happens.
    const logo = playerLogo('Kodi');
    const play = h('button', { class: `svc svcbtn has${bare(logo)}`, type: 'button', title: t('Tells {name} what to play, through its web connection', { name }) },
      logo,
      h('span', {}, t('Watch on TV')),
      // (With several Kodi's on one TV the name tells them apart; a Kodi that is off is started first.)
      multi && g.kodis.length > 1 ? h('small', {}, name) : null,
      k.error && canStart ? h('small', {}, t('starts Kodi first')) : null,
      !k.error && k.resumes && k.position_ms > 0 ? h('small', {}, t('resume at {v1}', { v1: hms(k.position_ms) })) : null);
    play.addEventListener('click', async () => {
      play.disabled = true;
      try {
        const tt = x.target;
        const r = await playOnKodi('/api/kodi/play', { kodi: id, type: x.type, tmdb_id: x.tmdb_id, ...(tt ? { season: tt.season, episode: tt.episode } : {}) });
        const resuming = r.resumed && r.position_ms > 0;
        toast(multi
          ? (resuming ? t('{label} is playing on {name}, resuming at {time}', { label: r.label, name, time: hms(r.position_ms) }) : t('{label} is playing on {name}', { label: r.label, name }))
          : (resuming ? t('{label} is playing on the TV, resuming at {time}', { label: r.label, time: hms(r.position_ms) }) : t('{label} is playing on the TV', { label: r.label })));
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        play.disabled = false;
      }
    });
    return sourceRow(name, k.error ? (canStart ? t('Kodi is not running. {app} starts it for you.') : t('{name} does not answer right now. Press the button to try anyway.', { name })) : hint, play, app);
  }

  // IPTV: the title is at your provider. Playing goes through the app, so that your provider's login stays on the server.
  function iptvRow(x) {
    return streamRow(x, x.iptv, {
      name: 'IPTV', play: '/api/iptv/play', watch: '/api/iptv/watch',
      body: (it) => ({ ext_id: it.ext_id, source_id: it.source_id }),
      hint: (it, many) => [it.source, many ? it.name : null, many ? it.category : null],
      vlcFirst: true, // VLC says where it stopped, Kodi has to be asked
      noEpisode: t('The series is with your IPTV provider, but not this episode.'), nothing: t('Available from your IPTV provider.'),
    });
  }
  // A folder of the file server that is linked to this title: the file itself, played as it is.
  function filesRow(x) {
    return streamRow(x, x.files, {
      name: t('File server'), play: '/api/files/play', watch: '/api/files/watch',
      body: (it) => ({ link_id: it.link_id, file: it.file }),
      hint: (it) => [it.name, it.size >= 1e9 ? `${fmtNum(it.size / 1e9, { maximumFractionDigits: 1 })} GB` : `${Math.max(1, Math.round(it.size / 1e6))} MB`],
      noEpisode: t('The series is on your file server, but this episode was not found.'), nothing: t('No video was found in the folder on your file server.'),
    });
  }
  // Starts something that can need an IPTV connection. When none is free the server says who has it, and whether that stream may be stopped:
  // then we ask first. Returns the answer, or null if the answer was no. The server can also have found the title at another source.
  async function claimStream(path, body, send = api) {
    let r;
    try {
      r = await send(path, body);
    } catch (e) {
      if (!e.data?.busy) throw e;
      if (!(await askYesNo({ title: t('IPTV is already in use'), text: e.message, yes: t('Stop it and play this'), no: t('Cancel') }))) return null;
      r = await send(path, { ...body, takeover: true });
    }
    if (r.via) toast(t('The other IPTV source is in use, so this plays through {name}.', { name: r.via }));
    return r;
  }

  function streamRow(x, p, o) {
    if (!p) return null;
    if (p.error) return sourceRow(o.name, p.error);
    const playable = p.items.filter((it) => it.stream);
    if (!playable.length) {
      return sourceRow(o.name, x.type === 'tv' && x.target ? o.noEpisode : o.nothing);
    }
    const many = playable.length > 1;
    const rows = playable.map((it) => {
      // VLC on an iPhone cannot be told where to start (the link only carries the address of the stream): it starts at the beginning. So it says
      // where you were, and you go there yourself.
      const iosResume = !APP && !!window.Players?.isIos() && p.resume_ms > 0;
      // A browser on Android tells VLC where to start, but cannot see whether VLC did it: so it shows where you were, for when VLC begins at the
      // start anyway.
      const androidResume = !APP && /Android/.test(navigator.userAgent) && p.resume_ms > 0;
      const hint = [...o.hint(it, many), it.in_use ? t('in use by {names}', { names: it.in_use }) : null,
        iosResume ? t('VLC on an iPhone starts at the beginning. Go to {time} yourself.', { time: hms(p.resume_ms) }) : null,
        androidResume ? t('If VLC starts at the beginning anyway, go to {time} yourself.', { time: hms(p.resume_ms) }) : null].filter(Boolean).join(' · ') || null;
      const absolute = new URL(it.stream, location.origin).href;
      const watchBody = { type: x.type, tmdb_id: x.tmdb_id, ...o.body(it), ...(x.type === 'tv' && x.target ? { season: x.target.season, episode: x.target.episode } : {}) };
      // Playing it ourselves (in a player on this device): note that it is about to start, so that afterwards we can ask whether it was finished.
      const noteWatch = () => { api(o.watch, watchBody, undefined, { keepalive: true }).then((r) => { playedHere(r.id); iptvWatchCheck(); }).catch(() => {}); };
      // With a limited number of connections: first ask for one, and only then open the player.
      const askThen = async (open) => {
        try {
          const r = await claimStream(o.watch, watchBody);
          if (!r) return;
          playedHere(r.id);
        } catch (e) {
          return void toast(e.message, 'error');
        }
        open();
        iptvWatchCheck();
      };
      const linkClick = (e) => {
        if (!it.guarded) return noteWatch();
        e.preventDefault();
        const a = e.currentTarget;
        // The browser may refuse a new tab after the waiting: then it opens in this one.
        askThen(() => { if (a.target !== '_blank' || !window.open(a.href, '_blank')) location.href = a.href; });
      };
      // What you chose at the top of the panel decides: on this device the players here, on a TV (or a Kodi) the Kodi that belongs to it.
      const g = playTarget();
      const here = [];
      for (const kd of p.kodis || []) {
        if (!g.kodis.includes(kd.id)) continue;
        const multi = manyKodis();
        const logo = playerLogo('Kodi');
        const play = h('button', { class: `svc svcbtn has${bare(logo)}`, type: 'button', title: t('Tells {name} what to play, through its web connection', { name: kd.name }) },
          logo, h('span', {}, t('Watch on TV')), multi && g.kodis.length > 1 ? h('small', {}, kd.name) : null);
        play.addEventListener('click', async () => {
          play.disabled = true;
          try {
            const r = await claimStream(o.play, { kodi: kd.id, ...watchBody }, playOnKodi);
            if (!r) return;
            toast(multi ? t('{label} is playing on {name}', { label: r.label, name: kd.name }) : t('{label} is playing on the TV', { label: r.label }));
            iptvWatchCheck(); // from now on we look at when it stops
          } catch (e) {
            toast(e.message, 'error');
          } finally {
            play.disabled = false;
          }
        });
        here.push(play);
      }
      if (!g.here) {
        // Away from this device only Kodi can play it, and only a Kodi that belongs to the chosen TV.
        const none = here.length ? null : t('{name} can only play this through Kodi, and no Kodi is set up for it. See Settings, Kodi and TV.', { name: g.name });
        return sourceRow(o.name, [hint, none].filter(Boolean).join(' · ') || null, here);
      }
      if (APP) here.push(h('button', { class: PILL, type: 'button', title: t('Choose a player on this device (Kodi, VLC, ...); the stream comes from {app}'), onclick: async () => {
        if (!dataOk(t('the stream'))) return;
        if (it.guarded) return askThen(() => openNative({ video_url: absolute, chooser_title: t('Play with') }, ''));
        const res = openNative({ video_url: absolute, chooser_title: t('Play with') }, '');
        if (res === 'ok') noteWatch();
        // On the TV Kodi can be chosen from the list: then too we pay attention to Stop (see playOnKodi).
        const mine = kodiHere();
        if (res === 'ok' && mine && kodiOnThisTv(mine)) api('/api/kodi/watch', { kodi: mine }).catch(() => {});
      } }, pillIcon('list'), h('span', {}, t('Choose a player…'))));
      // (Not on an iPhone or iPad: Safari cannot play what a provider sends, so there is VLC.)
      else if (!window.Players?.isIos()) here.push(h('a', { class: PILL, href: absolute, target: '_blank', rel: 'noopener noreferrer', onclick: linkClick, title: t('Open the stream on this device or in a player you have there') }, pillIcon('play'), h('span', {}, t('Open stream here'))));
      // VLC tells the app where it stopped, so afterwards nothing needs to be asked. It also starts where you left off.
      if (vlcOk()) {
        const logo = playerLogo('VLC');
        here[o.vlcFirst ? 'unshift' : 'push'](h('button', {
          class: `svc svcbtn has${bare(logo)}`, type: 'button', title: t('Play in VLC on this device. {app} then knows where you stopped.'),
          onclick: () => playInVlc(x, absolute, watchBody, p.resume_ms, o.watch, it.guarded),
        }, logo, h('span', {}, t('Play in VLC'))));
      }
      // An iPhone or iPad cannot play every format in the browser (no MKV): there VLC takes over.
      if (!APP && window.Players?.isIos()) {
        // After closing VLC you are back on this page (VLC opens the address), not in the main menu of VLC. The address is taken again at the
        // moment of the tap: the page may have moved on since it was drawn.
        const links = window.Players.links(absolute, location.href).map((p) => {
          const logo = playerLogo(p.name);
          const click = (e) => {
            e.currentTarget.href = window.Players.links(absolute, location.href)[0].href;
            linkClick(e);
          };
          return h('a', { class: `svc svcbtn has${bare(logo)}`, href: p.href, onclick: click, title: t('Opens the stream in {name}. You need that app on your iPhone or iPad.', { name: p.name }) }, logo, h('span', {}, t('Open in {name}', { name: p.name })),
            iosResume ? h('small', {}, t('resume at {v1}', { v1: hms(p.resume_ms) })) : null);
        });
        here[o.vlcFirst ? 'unshift' : 'push'](...links);
      }
      // A browser on Android often cannot play what an IPTV provider sends (MKV): then it only shows an empty player. VLC can; Chrome starts it
      // (or offers it in the Play Store). We do not hear back from it, so afterwards we ask whether it was finished, like with any player.
      if (!APP && /Android/.test(navigator.userAgent)) {
        const href = window.Players?.vlcIntent(absolute, { title: x.title, position: p.resume_ms });
        if (href) {
          const logo = playerLogo('VLC');
          here.unshift(h('a', {
            class: `svc svcbtn has${bare(logo)}`, href, onclick: linkClick,
            title: t('Opens the stream in VLC on this device. {app} asks afterwards whether you have finished it.'),
          }, logo, h('span', {}, t('Open in {name}', { name: 'VLC' })),
          androidResume ? h('small', {}, t('resume at {v1}', { v1: hms(p.resume_ms) })) : null));
        }
      }
      return sourceRow(o.name, hint, here);
    });
    // The versions in a language that you did not choose (see Settings, IPTV) are folded away behind the ones you did.
    const later = rows.filter((_, i) => playable[i].other);
    if (!later.length || later.length === rows.length) return rows;
    return [...rows.filter((_, i) => !playable[i].other),
      h('details', { class: 'otherlangs' }, h('summary', {}, tn(later.length, 'Other language ({n})', 'Other languages ({n})')), ...later)];
  }

  // The services of one country. Your own country (the first one) is what you want to see; the others are one line, until you open them.
  const OPEN_REGIONS = new Set(); // which ones are open: what is around it is drawn again with every source that answers
  function regionBox(region, n, all, ...rest) {
    if (region === (S.cfg.regions || [])[0]) return h('div', { class: 'region' }, h('h4', {}, regionName(region), all), rest);
    const box = h('details', { class: 'region fold', open: OPEN_REGIONS.has(region) },
      h('summary', {}, h('b', {}, regionName(region)), h('small', {}, tn(n, '{n} service', '{n} services'))), rest, all);
    box.addEventListener('toggle', () => { if (box.open) OPEN_REGIONS.add(region); else OPEN_REGIONS.delete(region); });
    return box;
  }

  function streamingRows(x) {
    return x.streaming.map((reg) => {
      const items = reg.items.map((it) => ({
        ...it,
        found: APP ? String(APP.installed(JSON.stringify({ name: it.name, packages: it.packages })) || '') : '',
      }));
      if (APP) items.sort((a, b) => Number(!!b.found) - Number(!!a.found));
      const chips = items.map((it) => {
        const how = it.kinds.map((k) => HOW[k] || k).join(', ');
        const chip = serviceChip(it, false);
        // open_url: the page of this movie or episode at the service (if the key for Streaming links is filled in).
        const direct = webUrl(it.open_url);
        const site = webUrl(it.web_url); // the website of the service: there you look for the title yourself
        const where = direct ? t(" Opens the title's page right away.") : site ? t(' Opens the website of the service.') : '';
        const tv = tvTarget();
        if (awayOnly()) return h('span', { class: 'svc', title: t('{source} cannot be opened on {name} from here.', { source: it.name, name: playTarget().name }) }, ...chip.childNodes, h('small', {}, how));
        if (tv) {
          const b = h('button', { class: 'svc svcbtn has', type: 'button', title: t('Open on {tv}', { tv: tv.name }) }, ...chip.childNodes, h('small', {}, how));
          b.addEventListener('click', () => sendToTv(tv, x, 'service', it.name, b));
          return b;
        }
        if (!APP) {
          if (direct || site) {
            return h('a', { class: 'svc svclink', href: direct || site, target: '_blank', rel: 'noopener noreferrer', onclick: () => noteAway(x), title: `${it.name}: ${how}.${where}` },
              ...chip.childNodes, h('small', {}, how));
          }
          chip.title = `${it.name}: ${how}`;
          return chip;
        }
        const target = direct || it.search_url;
        const b = h('button', {
          class: `svc svcbtn${it.found ? ' has' : ''}`, type: 'button',
          title: (it.found ? t('{name} is on this phone ({how})', { name: it.name, how }) : t('{name} ({how}), not found on this phone', { name: it.name, how })) + (direct || (!it.found && site) ? where : ''),
          onclick: () => {
            const spec = {
              name: it.name, packages: it.packages,
              deep_link: target ? { uri: target, extras: {} } : null,
              fallback_url: direct || site || webUrl(reg.link), // the page of the title, else the website of the service, else the list of TMDB
            };
            const res = openNative(spec, looking(x));
            if (res === 'ok' || res === 'launched' || res === 'web') noteAway(x, res === 'ok' ? spec : null);
          },
        }, ...chip.childNodes, h('small', {}, how));
        return b;
      });
      return regionBox(reg.region, items.length, sourceLink(t('All options'), reg.link, 'lnk'), otherKind(reg.other), h('div', { class: 'svcs' }, chips));
    });
  }

  // Why the Watch panel has nothing to offer, so that "nothing" is not a riddle: which lists were asked and what is missing.
  function whyNothing(x) {
    if (!x.links?.enabled) {
      return t('Only TMDB was asked about streaming services, and it knows none for this title. A key for Streaming links (Settings, Connections) also finds services that TMDB lacks, such as NPO Start.');
    }
    if (x.links.note) return x.links.note;
    return t('TMDB and Streaming Availability were both asked, also for a film or series with the same name, and know no service.');
  }

  // A film that a service has as a series (or the other way round): says so, with a button to that title.
  function otherKind(o, found = true) {
    if (!o) return null;
    const name = o.year ? `${o.title} (${o.year})` : o.title;
    return h('p', { class: 'note' },
      o.at_home ? (o.type === 'tv' ? t('You have this at home as a series:') : t('You have this at home as a film:'))
        : found ? (o.type === 'tv' ? t('Offered as a series:') : t('Offered as a film:')) : (o.type === 'tv' ? t('There is also a series:') : t('There is also a film:')),
      ' ', h('button', { class: 'linkbtn', type: 'button', onclick: () => navigateToTitle(o.type, o.tmdb_id) }, name));
  }

  // Your own watch links for this title: for when no list knows where to watch it (a documentary at NPO Start, say). Everybody who uses
  // this installation sees them; the one who added a link and the administrator can remove it. `where` says which answer holds the list,
  // so that the Watch panel and Where to watch both show the change right away.
  function ownLinks(list, { collapsed = false } = {}) {
    const links = list || [];
    const set = (next) => {
      if (T.data) T.data.own_links = next;
      if (T.src?.data) T.src.data.own_links = next;
      renderDrawer();
    };
    // What is opened here is the title itself, so afterwards we ask whether it was finished, and how far you got. A YouTube video then starts
    // there the next time (the app of a TV does not take a time along, so there we say where you were).
    const x = T.src?.data || T.data;
    const r = T.data?.state?.resume;
    const at = r?.position_ms >= 60e3 && (T.data.type === 'movie' || (x.target && x.target.season === r.season && x.target.episode === r.episode)) ? r.position_ms : 0;
    const timed = (url) => {
      if (!at || !isYoutube(url)) return url;
      const u = new URL(url);
      u.searchParams.set('t', `${Math.floor(at / 1000)}s`);
      return u.href;
    };
    const open = (l) => {
      const label = t('Open {name}', { name: l.label });
      if (APP) return h('button', { class: 'svc svcbtn ownlink', type: 'button', title: l.url, onclick: () => {
        if (isYoutube(l.url)) return openYoutube(timed(l.url), [x.title, at ? t('resume at {v1}', { v1: hms(at) }) : null].filter(Boolean).join(' · '), x);
        if (!openNative({ url: l.url }, '').startsWith('error')) noteAway(x);
      } }, h('span', { class: 'ownname' }, label));
      return h('a', { class: 'svc svclink ownlink', href: timed(l.url), target: '_blank', rel: 'noopener noreferrer', onclick: () => noteAway(x), title: l.url }, h('span', { class: 'ownname' }, label));
    };
    const rows = links.map((l) => h('div', { class: 'ownrow' }, open(l),
      l.mine ? h('button', {
        class: 'btn small ghost', type: 'button', title: t('Remove this link'), 'aria-label': t('Remove the link {name}', { name: l.label }),
        onclick: async () => {
          const token = T.token;
          try {
            await api(`/api/title-links/${l.id}`, undefined, 'DELETE');
            if (token === T.token) set(links.filter((x) => x.id !== l.id));
          } catch (e) {
            toast(e.message, 'error');
          }
        },
      }, '×') : null));
    const url = h('input', { class: 'field', type: 'text', inputmode: 'url', maxlength: '500', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: t('E.g. npo.nl/start/…'), 'aria-label': t('Address of the page where you can watch it') });
    const name = h('input', { class: 'field', maxlength: '40', autocomplete: 'off', placeholder: t('Name (optional)'), 'aria-label': t('Name of the link (optional)') });
    const err = h('p', { class: 'formerr', role: 'alert' });
    const form = h('form', { class: 'lnew ownform', novalidate: true }, url, name, h('button', { class: 'btn small primary', type: 'submit' }, t('Add link')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (!url.value.trim()) return void (err.textContent = t('Give the address of the page where you can watch it.'));
      const token = T.token;
      try {
        const r = await api('/api/title-links', { type: T.type, tmdb_id: T.id, url: url.value, label: name.value });
        if (token === T.token) set(r.links);
      } catch (e2) {
        err.textContent = e2.message;
      }
    });
    const add = h('details', { class: 'ownadd', open: !links.length && !collapsed },
      h('summary', {}, links.length ? t('Add another link') : t('Add your own link')),
      h('p', { class: 'note' }, t('Know where to watch it? Paste the page here, and it opens from here with one tap. Everybody who uses {app} sees it.')),
      form, err);
    return h('div', { class: 'ownlinks' }, links.length ? h('div', { class: 'ownrows' }, rows) : null, add);
  }

  // Dutch services where you can look for the title yourself: no list knows everything they have. Closed when there is already something to
  // choose from. On a phone the apps that are installed come first.
  function searchAtBlock(x, found) {
    if (!x.search_at?.length || x.pending?.has('links')) return null;
    const list = x.search_at.map((s) => ({ ...s, app: APP ? String(APP.installed(JSON.stringify({ name: s.name, packages: s.packages })) || '') : '' }));
    list.sort((a, b) => Number(!!b.app) - Number(!!a.app));
    const chips = list.map((s) => {
      const inner = [serviceLogo(s), h('span', {}, s.name), s.direct ? h('small', {}, t('searches right away')) : null];
      const title = s.direct ? t('Searches for {v1} at {name}', { v1: `"${x.title}"`, name: s.name }) : t('Opens {name}. Search there for {v1}.', { v1: `"${x.title}"`, name: s.name });
      const tv = tvTarget();
      if (awayOnly()) return h('span', { class: 'svc', title: t('{source} cannot be opened on {name} from here.', { source: s.name, name: playTarget().name }) }, ...inner);
      if (tv) {
        const b = h('button', { class: 'svc svcbtn has', type: 'button', title: t('Open on {tv}', { tv: tv.name }) }, serviceLogo(s), h('span', {}, s.name));
        b.addEventListener('click', () => sendToTv(tv, x, 'service', s.name, b));
        return b;
      }
      if (!APP) return h('a', { class: 'svc svclink', href: s.url, target: '_blank', rel: 'noopener noreferrer', title, onclick: () => noteAway(x) }, ...inner);
      return h('button', {
        class: `svc svcbtn${s.app ? ' has' : ''}`, type: 'button', title,
        onclick: () => {
          const spec = { name: s.name, packages: s.packages, deep_link: s.direct ? { uri: s.url, extras: {} } : null, fallback_url: s.url };
          const res = openNative(spec, looking(x));
          if (res === 'ok' || res === 'launched' || res === 'web') noteAway(x, res === 'ok' ? spec : null);
        },
      }, ...inner);
    });
    return h('details', { class: 'ownadd', open: !found },
      h('summary', {}, t('Search Dutch services yourself')),
      h('p', { class: 'note' }, t('{app} does not know whether the title is there: not every service passes on what it has.')),
      h('div', { class: 'svcs' }, chips));
  }

  // Explanation under the streaming services: what opens where, and how you get the address of the title yourself.
  function streamNote(x, any) {
    if (!any) return x.links?.note ? h('p', { class: 'note warn' }, x.links.note) : null;
    const items = x.streaming.flatMap((r) => r.items);
    const direct = items.filter((i) => i.open_url).length;
    const lines = [];
    if (x.pending?.has('links')) lines.push(h('p', { class: 'note' }, t('The direct links to this title are still being looked up…')));
    if (x.links?.note) lines.push(h('p', { class: 'note warn' }, x.links.note));
    if (APP && !x.pending?.has('links')) {
      if (!direct) lines.push(h('p', { class: 'note' }, t('A streaming app opens on its home page. Search in it for {v1}.', { v1: looking(x) })));
      else if (direct < items.length) lines.push(h('p', { class: 'note' }, t('Where the address is known, the app opens right on the title. The other services open on their home page: search in it for {v1}.', { v1: looking(x) })));
    }
    if (items.some((i) => i.extra)) {
      lines.push(h('p', { class: 'credit' }, t('Extra streaming services: '), h('a', { href: 'https://www.movieofthenight.com/', target: '_blank', rel: 'noopener noreferrer' }, 'Streaming Availability'), '.'));
    }
    if (x.links && !x.links.enabled && !x.pending?.has('links')) {
      lines.push(h('p', { class: 'note' }, t('Want a streaming app to open right on the movie or episode? Enter a key for Streaming links under Settings, Connections.')));
    }
    return lines.length ? h('div', {}, ...lines) : null;
  }

  function sourcesBlock() {
    const s = T.src;
    if (!s) return null;
    const close = h('button', { class: 'btn small', type: 'button', onclick: () => { T.src = null; renderDrawer(); } }, t('Close'));
    if (s.loading) return h('div', { class: 'wpanel', 'aria-busy': 'true' }, h('h3', {}, t('Watch')), h('p', { class: 'note' }, t('Looking for sources…')));
    if (s.error) return h('div', { class: 'wpanel' }, h('h3', {}, t('Watch')), h('p', { class: 'note warn' }, s.error), close);

    const x = s.data;
    const tt = x.target;
    const WHY = { resume: tt && t('Resume at {v1}', { v1: hms(tt.position_ms || 0) }), first: t('Start of the series'), next: t('Next episode'), chosen: null };
    // What is still coming in is already there as a line, so that the rest does not shift when something is added.
    const wait = (part, name) => (x.pending?.has(part) ? sourceRow(name, t('One moment…')) : null);
    const kodiRows = KODI_IDS.map((id) => wait(id, kodiLabel(id)) || kodiRow(x, id));
    // The order: the official streaming apps of your own country, then what is at home, then IPTV. Other countries come last, folded.
    const jellyfinRows = JELLYFIN_IDS.map((id) => wait(id, jellyfinLabel(id)) || jellyfinRow(x, id));
    const rows = [...kodiRows, ...jellyfinRows, wait('plex', 'Plex') || plexRow(x), wait('files', t('File server')) || filesRow(x), wait('iptv', 'IPTV') || iptvRow(x)].flat().filter(Boolean);
    const stream = streamingRows(x);
    const mine = x.streaming.findIndex((reg) => reg.region === (S.cfg.regions || [])[0]);
    return h('div', { class: 'wpanel' },
      h('div', { class: 'whead' },
        h('div', {}, h('h3', {}, tt ? `${x.title} ${tt.code}` : x.title),
          tt ? h('p', { class: 'wwhat' }, [tt.name, WHY[tt.reason]].filter(Boolean).join(' · ')) : null),
        close),
      tt?.overview ? h('div', { class: 'kdesc' }, h('p', { class: 'overview' }, tt.overview), tt.overview_lang === 'en' ? h('small', {}, t('English description')) : null) : null,
      x.note ? h('p', { class: 'note' }, x.note) : null,
      tvPicker(),
      mine >= 0 ? stream[mine] : null,
      rows,
      stream.filter((_, i) => i !== mine),
      streamNote(x, stream.length > 0),
      !rows.length && !stream.length && !x.own_links?.length
        ? h('p', { class: 'note' }, x.pending?.has('links')
          ? t('Looking for sources…')
          : t('This title is not in Plex, Jellyfin or Kodi and no streaming service is known ({countries}).', { countries: (S.cfg.regions || []).map(regionName).join(', ') }))
        : null,
      !x.pending?.has('links') && !rows.length && !stream.length ? h('p', { class: 'note' }, whyNothing(x)) : null,
      !x.pending?.has('links') && !stream.length ? otherKind(x.links?.other, false) : null,
      searchAtBlock(x, rows.length > 0 || stream.length > 0 || x.own_links?.length > 0),
      ownLinks(x.own_links, { collapsed: rows.length > 0 || stream.length > 0 || x.search_at?.length > 0 }));
  }

  // The services in your own country where you can watch this without paying for the title: from TMDB and from Streaming Availability.
  function servicesHere(d) {
    const home = (S.cfg.regions || [])[0];
    const p = d.providers?.[home] || {};
    const found = [...(p.flatrate || []), ...(p.free || []), ...(p.ads || []),
      ...((T.extras?.streaming || []).find((r) => r.region === home)?.items || []).filter((i) => i.kinds.some((k) => ['flatrate', 'free', 'ads'].includes(k)))];
    const out = [];
    // "Netflix Standard with Ads" is Netflix as well: the shortest name stays. A channel inside another service ("Sky Showtime Amazon Channel")
    // is only worth telling when the service itself is not there.
    const plain = (n) => n.toLowerCase().replace(/ (amazon|apple tv) channel$/, '').replace(/[^a-z0-9]/g, '');
    for (const s of found.sort((a, b) => a.name.length - b.name.length)) if (!out.some((o) => plain(s.name) === plain(o.name)) && !out.some((o) => s.name.toLowerCase().startsWith(o.name.toLowerCase()))) out.push(s);
    return found.filter((s) => out.includes(s)).slice(0, 5);
  }

  // Streaming services per country, release dates and the original channel.
  function whereToWatch(d) {
    const regions = S.cfg.regions || ['NL', 'GB', 'US'];
    const notes = [];
    if (d.type === 'tv' && d.next_episode?.air_date) {
      const n = d.next_episode;
      notes.push(t('Next episode {code} on {date}', { code: epCode(n.season, n.episode), date: niceDate(n.air_date) }));
    }
    if (d.type === 'movie' && d.release_dates?.length) {
      const KIND = { cinema: t('Cinema'), digital: t('Digital') };
      for (const r of [...d.release_dates].sort((a, b) => a.date.localeCompare(b.date))) {
        notes.push(`${KIND[r.kind] || r.kind} ${regionShort(r.region)}: ${niceDate(r.date, false)}`);
      }
    }
    const next = d.type === 'tv' ? T.extras?.airtime?.next : null;
    if (next?.has_time && next.at) {
      const when = new Date(next.at).toLocaleString(i18n.locale, { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
      notes.push(t('Broadcast {v1}: {when} (your time){v3}', { v1: epCode(next.season, next.episode), when, v3: T.extras.airtime.network ? `, ${T.extras.airtime.network}` : '' }));
    }
    if (d.networks?.length) notes.push(t('Originally on {v1}', { v1: d.networks.join(', ') }));

    const blocks = [];
    // Services that TMDB does not know but Streaming Availability does (NPO Start, for example): they join the right kind per country.
    // The same goes for the services of the same title as the other kind (film or series), in a country where this one has nothing.
    const extraRow = (rg) => (T.extras?.streaming || []).find((r) => r.region === rg);
    const more = (rg, kind) => extraRow(rg)?.items.filter((i) => (kind === 'rentbuy' ? i.kinds.includes('rent') || i.kinds.includes('buy') : i.kinds.includes(kind))) || [];
    // A chip that opens the title itself at that service (a link, as the address comes from the service).
    const moreChip = (it) => {
      const chip = serviceChip(it, false);
      const href = webUrl(it.open_url);
      return href
        ? h('a', { class: 'svc svclink', href, target: '_blank', rel: 'noopener noreferrer', title: `${it.name}. ${t(" Opens the title's page right away.").trim()}` }, ...chip.childNodes)
        : chip;
    };
    for (const rg of regions) {
      const p = d.providers?.[rg] || {};
      const rentBuy = [];
      for (const x of [...(p.rent || []), ...(p.buy || [])]) if (!rentBuy.some((y) => y.id === x.id)) rentBuy.push(x);
      const rows = [
        ['flatrate', p.flatrate], ['free', p.free], ['ads', p.ads], ['rentbuy', rentBuy],
      ].map(([kind, list]) => [kind, [...(list || []).map((s) => serviceChip(s, false)), ...more(rg, kind).map(moreChip)]])
        .filter(([, list]) => list.length);
      if (!rows.length) continue;
      const other = extraRow(rg)?.other;
      const all = other ? extraRow(rg).link : p.link;
      const safe = typeof all === 'string' && all.startsWith('https://');
      const names = new Set(rows.flatMap(([, list]) => list.map((c) => c.textContent)));
      blocks.push(regionBox(rg, names.size, safe ? h('a', { class: 'lnk', href: all, target: '_blank', rel: 'noopener noreferrer' }, t('All options')) : null,
        otherKind(other),
        rows.map(([kind, list]) => h('div', { class: 'kindrow' },
          h('span', {}, KIND_LABEL[kind]),
          h('span', { class: 'svcs' }, list)))));
    }

    // The panel Watch already shows every service, with a button: then only the dates are left here.
    const twice = !!T.src?.data;
    if (twice && !notes.length) return null;
    return h('div', { class: 'watch' },
      h('h3', {}, twice ? t('Release') : t('Where to watch')),
      notes.map((n) => h('p', { class: 'relnote' }, n)),
      twice ? null : blocks.length ? blocks : h('p', { class: 'note' }, t('No streaming service known yet ({countries}).', { countries: regions.map(regionName).join(', ') })),
      !twice && d.own_links?.length ? ownLinks(d.own_links, { collapsed: true }) : null,
      !twice && T.extras?.streaming?.some((r) => r.items.some((i) => i.extra)) ? h('p', { class: 'credit' }, t('Extra streaming services: '), h('a', { href: 'https://www.movieofthenight.com/', target: '_blank', rel: 'noopener noreferrer' }, 'Streaming Availability'), '.') : null,
      T.extras?.airtime ? h('p', { class: 'credit' }, t('Broadcast times: '), h('a', { href: 'https://www.tvmaze.com', target: '_blank', rel: 'noopener noreferrer' }, 'TVmaze'), '.') : null,
      T.extras?.ratings ? h('p', { class: 'credit' }, t('Scores: '), h('a', { href: 'https://www.omdbapi.com', target: '_blank', rel: 'noopener noreferrer' }, 'OMDb'), t(' (IMDb, Rotten Tomatoes, Metacritic).')) : null);
  }

  function ratingFacts(r) {
    if (!r) return [];
    const out = [];
    // With a chosen logo: logo + number. Without a logo: the name of the service + number.
    const rate = (name, score, title, short) => {
      const logo = brandLogo(name, 16);
      return h('span', { class: `rate${logo ? ' withlogo' : ''}`, title }, logo, logo ? score : `${short || BRANDS[name]} ${score}`);
    };
    if (r.imdb) out.push(rate('imdb', fmtNum(r.imdb.score, { maximumFractionDigits: 2 }), r.imdb.votes ? t('{votes} votes on IMDb', { votes: r.imdb.votes.toLocaleString(i18n.locale) }) : 'IMDb'));
    if (r.rotten_tomatoes != null) out.push(rate('rottentomatoes', `${r.rotten_tomatoes}%`, 'Rotten Tomatoes', 'RT'));
    if (r.metacritic != null) out.push(rate('metacritic', String(r.metacritic), 'Metacritic'));
    return out;
  }

  // All parts of the collection this film belongs to, in the order in which they came out. A part replaces the film in the panel, so that
  // closing still goes back to where you came from.
  function collectionBlock(d) {
    const c = T.col;
    if (!c) return null;
    const go = (id) => {
      history.replaceState(history.state, '', `#${viewHash()}/movie/${id}`);
      onRoute();
    };
    return h('section', { class: 'cast', 'aria-label': c.name },
      h('div', { class: 'colhead' },
        h('h3', {}, c.name),
        h('small', {}, seenOf(c.parts)),
        h('a', { class: 'btn small', href: `#discover/collection/${c.id}` }, t('Show all'))),
      h('div', { class: 'castrow colrow' }, c.parts.map((p) => {
        const st = p.tmdb_id === d.tmdb_id ? d.state : p.state;
        const mark = st.status === 'seen' ? t('Watched') : inHouse(st) ? t('At home') : st.arr ? t('Requested') : null;
        return h('button', { class: 'cp', type: 'button', 'aria-current': p.tmdb_id === d.tmdb_id ? 'true' : null, onclick: () => { if (p.tmdb_id !== d.tmdb_id) go(p.tmdb_id); } },
          h('span', { class: 'cpf' }, posterEl(p, 'w185'), st.status === 'seen' ? h('span', { class: 'tag seen' }, icon('check', 12)) : null),
          h('b', {}, p.title),
          h('small', {}, [p.year || t('Unknown'), mark].filter(Boolean).join(' · ')));
      })));
  }

  // The lead actors, as a row that you can slide sideways.
  function castBlock(d) {
    if (!d.cast?.length) return null;
    return h('section', { class: 'cast', 'aria-label': t('Cast') },
      h('h3', {}, t('Cast')),
      h('div', { class: 'castrow' }, d.cast.map((c) => h('a', { class: 'cm', href: `#discover/person/${c.id}`, title: t('Everything with {name}', { name: c.name }) },
        c.photo
          ? img({ class: 'cphoto', src: imgUrl(c.photo, 'w185'), alt: '', loading: 'lazy', decoding: 'async' }, () => h('span', { class: 'cphoto ph' }, c.name.slice(0, 1)))
          : h('span', { class: 'cphoto ph' }, c.name.slice(0, 1)),
        h('b', {}, c.name),
        c.character ? h('small', {}, c.character) : null))));
  }

  // Description and tagline. It is above the watch options, so that you first read what it is about.
  function aboutBlock(d) {
    return h('div', { class: 'about' },
      d.tagline ? h('p', { class: 'tagline' }, d.tagline) : null,
      d.overview ? h('p', { class: 'overview' }, d.overview) : h('p', { class: 'note' }, t('No description available.')),
      d.overview && d.overview_lang === 'en' ? h('p', { class: 'note' }, t('This is the English description: there is none in your language.')) : null,
      (T.extras?.notes || []).map((n) => h('p', { class: 'note warn' }, n)));
  }

  // Copies text, also on an ordinary http address in your home network (navigator.clipboard does not exist there).
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* below we try it the old-fashioned way */ }
    const ta = h('textarea', { 'aria-hidden': 'true', readonly: '', style: 'position:fixed;left:-9999px;top:0;opacity:0' }, text);
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch { /* no access to the clipboard */ }
    ta.remove();
    return ok;
  }

  // Shares a link: the share menu of the phone if there is one, otherwise to the clipboard.
  async function shareLink(title, url) {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, text: title, url });
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }
    if (await copyText(`${title}: ${url}`)) toast(t('Link copied. Paste it into a message.'));
    else toast(t('Copying failed. This is the link: {url}', { url }), 'error');
  }

  function togglePanel(kind) {
    T.src = null;
    T.panel = T.panel?.kind === kind ? null : { kind };
    T.jump = !!T.panel;
    if (T.panel) aboutToOpenPanel();
    renderDrawer();
  }

  // "Watched together": in which list, and for a series what exactly. Counts for you at once; the others get the question.
  function togetherPanel(d, close) {
    const which = h('select', { class: 'field', 'aria-label': t('List') }, d.shared_lists.map((l) => h('option', { value: l.id, selected: l.id === S.listId }, l.name)));
    const seasons = (d.seasons || []).filter((s) => s.episode_count > 0);
    let season = null;
    let episode = null;
    if (seasons.length) {
      const first = seasons.find((s) => s.watched < s.episode_count) || seasons.at(-1);
      episode = h('select', { class: 'field', 'aria-label': t('Episode') });
      const drawEp = (pick) => {
        const s = seasons.find((x) => x.number === Number(season.value));
        fill(episode, h('option', { value: '' }, t('Whole season')), Array.from({ length: s?.episode_count || 0 }, (_, i) => h('option', { value: i + 1, selected: i + 1 === pick }, t('Episode {n}', { n: i + 1 }))));
        episode.hidden = !s;
      };
      season = h('select', { class: 'field', 'aria-label': t('Season'), onchange: () => drawEp(0) },
        h('option', { value: '' }, t('Whole series')), seasons.map((s) => h('option', { value: s.number, selected: s === first }, t('Season {n}', { n: s.number }))));
      drawEp(Math.min(first.watched + 1, first.episode_count));
    }
    const go = h('button', { class: 'btn primary', type: 'button', disabled: T.busy, onclick: () => {
      const body = { type: d.type, tmdb_id: d.tmdb_id };
      if (season?.value) {
        body.season = Number(season.value);
        if (episode.value) body.episode = Number(episode.value);
      }
      const id = which.value;
      T.panel = null;
      act(async () => ({ message: t('Watched. The others are asked whether they watched it too.'), ...await api(`/api/lists/${id}/together`, body) }), { reload: d.type === 'tv' });
    } }, icon('check', 14), t('Watched together'));
    return h('div', { class: 'wpanel p-together' },
      h('div', { class: 'whead' }, h('h3', {}, t('Watched together')), close),
      h('p', { class: 'note' }, t('For you it counts at once. The others in the list get the question whether they watched it too.')),
      h('div', { class: 'linkrow' }, d.shared_lists.length > 1 ? which : null, season, episode),
      h('div', { class: 'uact' }, go));
  }

  // Own lists for a title: choose which lists it is in, or create a new one right away.
  async function openListsPanel() {
    if (T.panel?.kind === 'lists') return togglePanel('lists');
    const token = T.token;
    const { type, id } = T;
    T.src = null;
    aboutToOpenPanel();
    T.panel = { kind: 'lists', loading: true };
    T.jump = true;
    renderDrawer();
    try {
      const r = await api(`/api/lists?type=${type}&tmdb_id=${id}`);
      if (token !== T.token || T.panel?.kind !== 'lists') return;
      // Only lists you may add titles to (your own and add-together). View-only lists do count in the number.
      T.panel = { kind: 'lists', data: r.lists.filter((l) => l.can_edit) };
    } catch (e) {
      if (token !== T.token || T.panel?.kind !== 'lists') return;
      T.panel = { kind: 'lists', error: e.message };
    }
    renderDrawer();
  }

  async function setInList(l, on) {
    const token = T.token;
    const p = T.panel;
    p.busy = true;
    renderDrawer();
    try {
      const r = await api(`/api/lists/${l.id}/items`, { type: T.type, tmdb_id: T.id, on });
      if (token !== T.token) return;
      l.has = on;
      l.count = r.list.count;
      T.data.state = r.state;
      S.dirty = true;
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      if (T.panel === p) {
        p.busy = false;
        renderDrawer();
      }
    }
  }

  function listsPanel(close) {
    const p = T.panel;
    if (p.loading) return h('div', { class: 'wpanel p-lists', 'aria-busy': 'true' }, h('h3', {}, t('Lists')), h('p', { class: 'note' }, t('Fetching lists…')));
    if (p.error) return h('div', { class: 'wpanel p-lists' }, h('h3', {}, t('Lists')), h('p', { class: 'note warn' }, p.error), close);
    const rows = p.data.map((l) => {
      const cb = h('input', { type: 'checkbox', id: `lp-${l.id}`, checked: l.has, disabled: p.busy });
      cb.addEventListener('change', () => setInList(l, cb.checked));
      return h('label', { class: 'lpick', for: `lp-${l.id}` }, cb,
        h('span', { class: 'lpname' }, l.name, l.mine ? null : h('small', { class: 'lpby' }, ` · ${t('from {name}', { name: l.owner.name })}`)), h('span', { class: 'lpcount' }, `${nf.format(l.count)}`));
    });
    const input = h('input', { class: 'field', maxlength: '60', placeholder: t('New list, for example Movie night'), 'aria-label': t('Name of a new list'), autocomplete: 'off' });
    const err = h('p', { class: 'formerr', role: 'alert' });
    const make = h('form', { class: 'lnew', novalidate: true }, input, h('button', { class: 'btn small primary', type: 'submit', disabled: p.busy }, t('Create and add')));
    make.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (!input.value.trim()) return void (err.textContent = t('Give the list a name.'));
      const token = T.token;
      try {
        const created = (await api('/api/lists', { name: input.value })).list;
        if (token !== T.token) return;
        p.data.push({ ...created, has: false });
        p.data.sort((a, b) => Number(!a.mine) - Number(!b.mine) || a.name.localeCompare(b.name, i18n.lang, { sensitivity: 'base' }));
        await setInList(p.data.find((x) => x.id === created.id), true);
      } catch (e2) {
        err.textContent = e2.message;
      }
    });
    return h('div', { class: 'wpanel p-lists' },
      h('div', { class: 'whead' }, h('div', {}, h('h3', {}, t('Lists')), h('p', { class: 'wwhat' }, t('Choose the lists this title belongs to.'))), close),
      rows.length ? h('div', { class: 'lpicks' }, rows) : h('p', { class: 'note' }, t("You don't have any lists yet. Create your first below.")),
      make, err,
      h('p', { class: 'note' }, h('a', { href: '#lists' }, t('View all your lists'))));
  }

  async function openRecap() {
    if (T.panel?.kind === 'recap') return togglePanel('recap');
    const token = T.token;
    T.src = null;
    aboutToOpenPanel();
    T.panel = { kind: 'recap', loading: true };
    T.jump = true;
    renderDrawer();
    try {
      const data = await api(`/api/recap/${T.id}`);
      if (token !== T.token) return;
      T.panel = { kind: 'recap', data };
    } catch (e) {
      if (token !== T.token) return;
      T.panel = { kind: 'recap', error: e.message };
    }
    renderDrawer();
  }

  // Panel for the trailer and the recap. The Watch panel (T.src) and this panel are never open at the same time.
  function panelBlock(d) {
    const p = T.panel;
    if (!p) return null;
    const close = h('button', { class: 'btn small', type: 'button', onclick: () => { T.panel = null; renderDrawer(); } }, t('Close'));
    if (p.kind === 'trailer') {
      const tr = d.trailer;
      if (!tr) return null;
      const label = d.year ? t('{title} ({year}), trailer', { title: d.title, year: d.year }) : t('{title}, trailer', { title: d.title });
      return h('div', { class: 'wpanel p-trailer' },
        h('div', { class: 'whead' },
          h('div', {}, h('h3', {}, 'Trailer'), h('p', { class: 'wwhat' }, [tr.name, tr.type === 'Teaser' ? 'teaser' : null].filter(Boolean).join(' · '))),
          close),
        h('div', { class: 'kbtns' },
          sourceLink(t('Watch on YouTube'), tr.url, 'btn primary', label),
          h('button', { class: 'btn', type: 'button', onclick: () => shareLink(label, tr.url) }, t('Share link')),
          sourceLink(t('Share via WhatsApp'), `https://wa.me/?text=${encodeURIComponent(`${label}: ${tr.url}`)}`, 'btn')),
        h('p', { class: 'note' }, t("The trailer opens on YouTube, in the app if it's on your phone.")));
    }
    if (p.kind === 'lists') return listsPanel(close);
    if (p.kind === 'together') return togetherPanel(d, close);
    if (p.loading) return h('div', { class: 'wpanel p-recap', 'aria-busy': 'true' }, h('h3', {}, 'Recap'), h('p', { class: 'note' }, t('Fetching recap…')));
    if (p.error) return h('div', { class: 'wpanel p-recap' }, h('h3', {}, 'Recap'), h('p', { class: 'note warn' }, p.error), close);
    const r = p.data;
    if (!r.up_to) {
      return h('div', { class: 'wpanel p-recap' }, h('div', { class: 'whead' }, h('h3', {}, 'Recap'), close),
        h('p', { class: 'note' }, t("You haven't watched an episode yet, so there is nothing to summarise.")));
    }
    return h('div', { class: 'wpanel p-recap' },
      h('div', { class: 'whead' },
        h('div', {}, h('h3', {}, 'Recap'), h('p', { class: 'wwhat' }, t('Up to and including {code}. Only episodes you watched, so no spoilers.', { code: r.up_to.code }))),
        close),
      r.episodes.map((e) => h('div', { class: 'recapep' },
        h('b', {}, `${e.code}${e.name ? ` · ${e.name}` : ''}`),
        h('p', { class: 'overview' }, e.overview || t('No overview available.')),
        e.overview && e.overview_lang === 'en' ? h('small', {}, t('English description')) : null)),
      r.video_url ? h('div', { class: 'kbtns' }, sourceLink(t('Search for a recap video on YouTube'), r.video_url, 'btn')) : null);
  }

  // On a TV you move with the arrows. The drawer is rebuilt with every change (marking an episode as watched, ratings coming in, opening a
  // panel). Without care the focus then drops out and jumps to the close cross at the top or back to the Watch button. That is why we
  // remember where the focus was and put it back there after building.
  const isTvMode = () => document.documentElement.classList.contains('tv');
  const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
  const focusLabel = (el) => el.getAttribute('aria-label') || el.textContent.trim().slice(0, 40);

  function focusMark(dr, el) {
    const all = Array.from(dr.querySelectorAll(FOCUSABLE));
    const idx = all.indexOf(el);
    if (idx < 0) return null;
    const label = focusLabel(el);
    const first = el.classList[0] || '';
    const same = all.filter((x) => focusLabel(x) === label && (x.classList[0] || '') === first);
    return { idx, label, first, nth: same.indexOf(el) };
  }

  // Same button (by name and order), otherwise the same place in the list.
  function focusFind(dr, m) {
    if (!m) return null;
    const all = Array.from(dr.querySelectorAll(FOCUSABLE));
    const same = all.filter((x) => focusLabel(x) === m.label && (x.classList[0] || '') === m.first);
    return same[m.nth] || same[0] || all[Math.min(m.idx, all.length - 1)] || null;
  }

  // After building the drawer: where does the focus belong now? Only on a TV; elsewhere the close cross stays the default.
  function placeFocus(dr, close) {
    if (!isTvMode()) {
      if (!dr.contains(document.activeElement)) close.focus({ preventScroll: true });
      return;
    }
    // In the panel first the first real choice (a source to play), and only then "Close". If more sources are still coming in (Watch loads
    // per source), we wait for the first one.
    const filling = !!T.src?.data?.pending?.size;
    // Not something in a collapsed part (that cannot get the focus), and "All options" only when there is no service to choose.
    const pick = (sel) => Array.from(dr.querySelectorAll(sel)).find((el) => !el.closest('details:not([open])')) || null;
    // From top to bottom: the streaming services of your own country come first, then what is at home, then IPTV.
    const panel = pick('.wpanel .region:not(.fold) .svc:is(button, a), .wpanel .wrow button:not([disabled]), .wpanel .wrow a[href]')
      || (filling ? null : pick('.wpanel button.svc, .wpanel a.svc')
      || pick('.wpanel input:not([disabled]), .wpanel select, .wpanel textarea')
      || pick('.wpanel button:not(.small):not([disabled]), .wpanel a[href]')
      || pick('.wpanel button:not([disabled])'));
    const panelNow = !!$('.wpanel', dr);
    // A panel that has just opened (Watch, Lists, Trailer, Recap): the focus goes there as soon as there is something in it to choose.
    if (T.focusPanel && panel) {
      panel.focus({ preventScroll: true });
      T.focusPanel = false;
    } else if (T.hadPanel && !panelNow && T.opener) {
      // Panel closed: back to the button you opened it with.
      const back = focusFind(dr, T.opener);
      if (back && !back.disabled) back.focus({ preventScroll: true });
    } else if (!dr.contains(document.activeElement) || document.activeElement === dr) {
      const back = focusFind(dr, T.lastFocus);
      if (!back) close.focus({ preventScroll: true });
      else if (!back.disabled) back.focus({ preventScroll: true }); // disabled (busy): the next build tries again
    }
    T.hadPanel = panelNow;
  }

  // A panel opens: remember the button it was opened with, and put the focus in the panel as soon as possible.
  function aboutToOpenPanel() {
    if (!T.hadPanel) T.opener = T.lastFocus;
    T.focusPanel = true;
  }

  function renderDrawer(error) {
    const dr = $('#drawer');
    if (!dr.dataset.focusTrack) {
      dr.dataset.focusTrack = '1';
      dr.addEventListener('focusin', (e) => {
        if (e.target !== dr && !e.target.disabled) T.lastFocus = focusMark(dr, e.target);
        // If the focus is already in the panel (chosen by yourself), it no longer jumps to a source that comes in later.
        if (e.target.closest?.('.wpanel')) T.focusPanel = false;
      });
    }
    const top = dr.scrollTop;
    const close = h('button', { class: 'dclose', type: 'button', 'aria-label': t('Close'), onclick: closeDrawer }, icon('close', 20));
    const d = T.data;

    if (error || !d) {
      dr.replaceChildren(
        h('div', { class: 'dback' }, close),
        h('div', { class: 'dbody' },
          h('h2', { id: 'dtitle', class: 'h' }, error ? t('Loading details failed') : t('Loading…')),
          error ? h('p', { class: 'note' }, error.message) : null));
      close.focus({ preventScroll: true });
      return;
    }

    const st = d.state;
    const isTv = d.type === 'tv';
    const arrName = isTv ? 'Sonarr' : 'Radarr';
    const arrOn = S.cfg[isTv ? 'sonarr' : 'radarr'] && S.me?.can_request;
    const backdrop = imgUrl(d.backdrop, 'w780');

    const facts = [
      d.year && h('span', {}, d.year),
      !isTv && runtimeText(d.runtime) && h('span', {}, runtimeText(d.runtime)),
      isTv && d.total_seasons && h('span', {}, tn(d.total_seasons, '{n} season', '{n} seasons')),
      isTv && d.status && h('span', {}, STATUS_NL[d.status] || d.status),
      d.rating && h('span', {}, `TMDB ${fmtNum(d.rating, { maximumFractionDigits: 2 })}`),
      ...ratingFacts(T.extras?.ratings),
    ];

    // Where it is, in the order in which Watch offers it: the streaming services of your own country, your own servers, IPTV.
    const pills = servicesHere(d).map((s) => h('span', { class: 'pill serv' }, serviceLogo(s), t('On {name}', { name: s.name })));
    // Each with its own logo; what has none (your file server, IPTV, watched) gets a small picture of the same size.
    const pill = (kind, logo, text) => pills.push(h('span', { class: `pill serv ${kind}` }, typeof logo === 'string' ? h('span', { class: 'svcph', 'aria-hidden': 'true' }, icon(logo, 12)) : logo, text));
    if (st.in_kodi) pill('kodi', playerLogo('Kodi'), t('In Kodi'));
    if (st.in_jellyfin) pill('jf', playerLogo('Jellyfin'), t('In Jellyfin'));
    if (st.in_plex) pill('plex', playerLogo('Plex'), t('In Plex'));
    if (st.in_files) pill('files', 'folder', t('On your file server'));
    if (d.in_iptv) pill('iptv', 'tv', t('In IPTV'));
    if (st.arr) {
      const got = st.arr.has_file || st.arr.file_count > 0;
      pill(got ? 'arr' : 'wanted', playerLogo(arrName), got ? t('In {name}', { name: arrName }) : t('Requested in {name}', { name: arrName }));
    }
    if (!pills.length) pills.push(h('span', { class: 'note' }, t('Not in your library yet')));

    const seen = st.status === 'seen';
    const partial = isTv && !seen && st.watched_count > 0;
    if (seen) pill('seen', 'check', isTv ? t('All watched') : t('Watched'));
    else if (partial) pill('seen', 'eye', t('Watched: {done} of {total}', { done: st.watched_count, total: st.total_episodes ?? '?' }));
    const watchTitle = isTv ? (seen ? t('Mark all as unwatched') : t('Mark all as watched')) : (seen ? t('Mark as unwatched') : t('Mark as watched'));
    const rs = st.resume;
    const resumeHint = rs ? (isTv && rs.season ? `${epCode(rs.season, rs.episode)} · ${hms(rs.position_ms)}` : hms(rs.position_ms)) : null;
    const watchBtn = h('button', { class: 'btn primary watch-btn', type: 'button', onclick: () => loadSources(null, null) },
      icon('play', 14), h('span', {}, t('Watch')), resumeHint ? h('small', {}, t('resume at {resumeHint}', { resumeHint })) : null);
    const actions = [
      h('button', {
        class: 'actb', type: 'button', title: watchTitle, 'aria-label': watchTitle, 'aria-pressed': String(seen), disabled: T.busy,
        onclick: () => act(() => api('/api/watched', { type: d.type, tmdb_id: d.tmdb_id, watched: !seen }), { reload: isTv }),
      }, icon(seen ? 'check' : 'eye', 21), h('span', {}, t('Watched')), partial ? h('small', {}, `${st.watched_count}/${st.total_episodes ?? '?'}`) : null),
      h('button', {
        class: 'actb', type: 'button', 'aria-pressed': String(st.watchlist), disabled: T.busy,
        title: st.watchlist ? t('Remove from your watchlist') : t('Add to your watchlist'),
        onclick: () => act(() => api('/api/watchlist', { type: d.type, tmdb_id: d.tmdb_id, on: !st.watchlist })),
      }, icon('bookmark', 21), h('span', {}, t('Watchlist'))),
    ];

    // What you do less often is behind More: the trailer, a recap (only for a series of which you watched something), requesting, and so on.
    const rest = [
      isTv && d.seasons?.length > 0 && { label: t('Episodes'), icon: 'list', note: tn(d.seasons.length, '{n} season', '{n} seasons'), run: () => goToEpisodes(d) },
      d.trailer && { label: 'Trailer', icon: 'play', run: () => togglePanel('trailer') },
      isTv && st.watched_count > 0 && { label: 'Recap', icon: 'rewind', note: t('What happened in the episodes you watched'), run: openRecap },
      arrOn && !st.arr && { label: t('Request in {name}', { name: arrName }), icon: 'plus', disabled: T.busy, run: () => act(() => api('/api/add', { type: d.type, tmdb_id: d.tmdb_id })) },
      rs && { label: t('Clear resume point'), icon: 'rewind', note: resumeHint, disabled: T.busy, run: () => clearResume(d) },
      d.shared_lists?.length > 0 && { label: t('Watched together'), icon: 'eye', run: () => togglePanel('together') },
      (st.dismissed || (!st.watchlist && st.status === 'unseen')) && {
        label: st.dismissed ? t('Put this title back in Discover') : t('Not interested'), icon: st.dismissed ? 'plus' : 'close', note: st.dismissed ? null : t('Hide this title from Discover'), disabled: T.busy,
        run: () => act(() => api('/api/dismiss', { type: d.type, tmdb_id: d.tmdb_id, on: !st.dismissed })),
      },
    ].filter(Boolean);
    const lists = h('button', { class: 'actb', type: 'button', 'aria-expanded': String(T.panel?.kind === 'lists'), onclick: openListsPanel },
      icon('plus', 21), h('span', {}, t('List')), st.lists ? h('small', {}, tn(st.lists, 'In {n} list', 'In {n} lists')) : null);
    const more = rest.length ? h('button', { class: 'actb', type: 'button', 'aria-haspopup': 'dialog', onclick: () => openMenu(d.title, rest) }, icon('more', 21), h('span', {}, t('More'))) : null;

    dr.replaceChildren(
      h('div', { class: 'dback' }, backdrop ? img({ src: backdrop, alt: '' }) : null, close),
      h('div', { class: 'dhead' },
        d.poster ? img({ class: 'dposter', src: imgUrl(d.poster, 'w185'), alt: '' }, () => h('div', { class: 'dposter' })) : h('div', { class: 'dposter' }),
        h('div', { class: 'dtitle' }, h('h2', { id: 'dtitle' }, d.title), h('p', { class: 'facts' }, facts))),
      h('div', { class: 'dbody' },
        d.genres?.length ? h('p', { class: 'genres' }, d.genres.join(', ')) : null,
        h('div', { class: 'where' }, pills),
        aboutBlock(d),
        h('div', { class: 'actions main' }, watchBtn, h('div', { class: 'actrow' }, [...actions, lists, more])),
        castBlock(d),
        sourcesBlock(),
        panelBlock(d),
        resumeBlock(d),
        whereToWatch(d),
        collectionBlock(d),
        isTv && d.seasons?.length ? h('div', { class: 'seasons' }, h('h3', {}, t('Episodes')), d.seasons.map(seasonSection)) : null));
    dr.scrollTop = top;
    if (T.jump) {
      T.jump = false;
      $('#drawer .wpanel')?.scrollIntoView({ block: 'start' });
    }
    // Without preventScroll the drawer jumps back to the close cross at the top.
    placeFocus(dr, close);
  }

  /* ----------------------------------- sync ----------------------------------- */

  let pollTimer = null;

  function renderSync() {
    const s = S.sync;
    const btn = $('#syncbtn');
    const running = !!s?.running;
    btn.classList.toggle('spin', running);
    // The icon is drawn once. On a phone it is what you tap (the text is hidden); drawing it again during the tap would take the tapped
    // element out of the page before the click reaches the document, and the panel would close at once.
    if (!$('#syncico').firstChild) $('#syncico').replaceChildren(icon('sync', 18));
    $('#synclabel').textContent = running ? t('Working…') : 'Sync';

    const panel = $('#syncpanel');
    if (panel.hidden || !s) return;
    // The button is not "disabled" during synchronising: a disabled button cannot hold focus on a TV, so the focus jumped away with every
    // refresh. Now it stays focusable and simply does nothing as long as something is running.
    const close = (key, cls, ...kids) => h('button', {
      class: cls, type: 'button', 'data-k': key, onclick: () => { toggleSyncPanel(false); btn.focus({ preventScroll: true }); },
    }, ...kids);
    const cross = close('x', 'qclose', icon('close', 18));
    cross.setAttribute('aria-label', t('Close'));
    const head = h('div', { class: 'synchead' }, h('h3', {}, t('Synchronisation')), cross);
    const again = h('button', {
      class: 'btn', type: 'button', 'data-k': 'sync', 'aria-disabled': running ? 'true' : null, onclick: () => { if (!running) startSync(); },
    }, running ? t('Syncing…') : t('Sync now'));
    // Once it is done, "Close" is the button that you need; before that it is "Sync now".
    const done = S.syncDone && !running;
    if (!done) again.classList.add('primary');
    const buttons = (sync = true) => h('div', { class: 'syncbtns' }, sync ? again : null, close('close', `btn${done || !sync ? ' primary' : ''}`, t('Close')));
    const focus = panel.contains(document.activeElement) ? document.activeElement.dataset.k || 'sync' : null;
    const draw = (...kids) => {
      fill(panel, ...kids);
      if (focus) (panel.querySelector(`[data-k="${S.syncFocus || focus}"]`) || panel.querySelector('.syncbtns .btn'))?.focus({ preventScroll: true });
      if (focus) S.syncFocus = null;
    };
    const bar = running && s.steps ? h('progress', { class: 'syncbar', max: String(s.steps), value: String(Math.max(0, s.step - 1)), 'aria-label': t('Step {n} of {total}', { n: s.step, total: s.steps }) }) : null;
    const now = running ? h('p', { class: 'note' }, s.steps ? `${t('Step {n} of {total}', { n: s.step, total: s.steps })}${s.progress ? ` · ${s.progress}` : ''}` : s.progress || t('Working…')) : null;
    const ready = done ? h('p', { class: 'note syncok' }, t('Finished.')) : null;
    if (s.restricted) {
      // Ordinary users do not see addresses or error messages of the servers, only whether something is running.
      return draw(head, bar, now || ready || h('p', { class: 'note' }, t('Fetches your watch status and new titles.')), buttons());
    }
    // While it runs: every part of this run, also the ones that are still waiting, so that you see it move. Otherwise the last results.
    const queue = running ? s.queue || [] : [];
    const names = queue.length ? queue : Object.keys(s.sources).filter((name) => name === 'tmdb' || s.configured.includes(name));
    const rows = names.map((name) => {
      const v = s.sources[name];
      const fresh = v && (!queue.length || v.at >= s.started_at);
      if (fresh) {
        return h('div', { class: 'srcrow' },
          h('b', {}, srcLabel(name)),
          h('span', { class: v.ok ? 'ok' : 'bad' }, v.ok ? t('Succeeded') : t('Failed')),
          h('small', {}, `${v.message || ''} (${ago(v.at)})`));
      }
      const busy = name === s.current;
      return h('div', { class: `srcrow${busy ? ' now' : ' wait'}` },
        h('b', {}, srcLabel(name)),
        h('span', {}, busy ? t('Working on it…') : queue.indexOf(name) < queue.indexOf(s.current) ? t('Nothing new') : t('Waiting its turn')),
        busy && s.progress ? h('small', {}, s.progress) : null);
    });
    const wb = s.writeback;
    draw(
      head, bar, queue.length ? h('p', { class: 'note' }, t('Step {n} of {total}', { n: s.step, total: s.steps })) : now, ready,
      wb?.pending
        ? h('p', { class: 'note warn' }, tn(wb.pending, '{n} change is still waiting for Plex or Jellyfin', '{n} changes are still waiting for Plex or Jellyfin'), wb.errors?.length ? `: ${wb.errors.join(' · ')}` : '')
        : null,
      !s.configured.length ? h('p', { class: 'note' }, t('No source has been set up. Fill in Plex, Jellyfin, Sonarr or Radarr under Settings, Connections.')) : null,
      s.iptv_schedule && !running
        ? h('p', { class: 'note' }, t('IPTV is not part of Sync. When the list is updated: {times}. You change that under Settings, IPTV.', { times: scheduleText(s.iptv_schedule.at) }))
        : null,
      s.configured.length && !rows.length && !running ? h('p', { class: 'note' }, t('Not synced yet.')) : null,
      h('div', { class: 'syncrows' }, rows),
      buttons(!!s.configured.length));
  }

  function pollSync() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      if (S.loggedOut) return;
      try {
        const next = await api('/api/sync');
        S.sync = next;
        if (!next.running) {
          S.syncDone = true; // the panel says so, and "Close" becomes the main button
          S.syncFocus = 'close';
        }
        renderSync();
        if (next.running) return pollSync();
        const failed = Object.entries(S.sync.sources || {}).filter(([, v]) => !v.ok && Date.now() - v.at < 120000);
        if (failed.length) {
          // The reason is shown right there; the full text is also under Sync.
          const short = (tt) => (String(tt || '').length > 150 ? `${String(tt).slice(0, 150)}…` : String(tt || ''));
          toast(t('Sync finished, but {errors}', { errors: failed.map(([n, v]) => t('{name} reported an error: {error}', { name: srcLabel(n), error: short(v.message) })).join(' | ') }), 'error');
        }
        else toast(t('Sync finished'));
        if (S.view !== 'settings') renderView(); // an open form in Settings we leave alone
      } catch {
        pollSync();
      }
    }, 1000);
  }

  // only = sources that are read on purpose (administrator only), such as ['iptv']; without: everything, as with Sync now.
  async function startSync(only) {
    if (!dataOk(t('syncing'))) return;
    try {
      const r = await api('/api/sync', only ? { sources: only } : {});
      S.sync = r.status;
      S.syncDone = false;
      renderSync();
      if (S.sync.running) pollSync();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function toggleSyncPanel(force) {
    const panel = $('#syncpanel');
    const open = force ?? panel.hidden;
    panel.hidden = !open;
    $('#syncbtn').setAttribute('aria-expanded', String(open));
    if (!open) {
      if (!S.sync?.running) S.syncDone = false;
      return;
    }
    // As high as fits below the header, so that the buttons at the bottom are always in view (the list scrolls).
    // On a TV the page is enlarged (zoom); newer browsers count that in getBoundingClientRect, older ones do not.
    const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const box = panel.getBoundingClientRect();
    const scale = panel.offsetHeight ? box.height / panel.offsetHeight : 1;
    panel.style.maxHeight = `${Math.max(200, Math.floor(window.innerHeight / zoom - box.top / (scale || 1) - 12))}px`;
    renderSync();
    // On a TV you do not get into the menu by yourself with the arrows: the focus goes there right away.
    if (isTvMode()) $('#syncpanel .syncbtns .btn')?.focus({ preventScroll: true });
    // What we have may be old: the server also starts by itself. Then this panel has to move along as well.
    api('/api/sync').then((st) => {
      S.sync = st;
      renderSync();
      if (st.running) pollSync();
    }).catch(() => {});
  }

  /* ---------------------------------- routing ---------------------------------- */

  let shownView = null;

  function onRoute() {
    SHEET?.close(); // another address: what was open belonged to the previous one
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    let view = parts.shift();
    let daysFromHistory = false;
    // An old tab (Library, Watchlist, Requested, History) is now a list under Watchlist; the link is replaced right away.
    if (LEGACY_VIEWS[view]) {
      const [to, sub] = LEGACY_VIEWS[view];
      if (view === 'history') daysFromHistory = true;
      parts.unshift(sub);
      view = to;
      history.replaceState(null, '', `#${[view, ...parts].join('/')}`);
    }
    // A new account first finishes "Get started" (VLC is needed). Its own account page is open, because a step of it leads there.
    if (S.me?.setup && !onTv() && !(view === 'settings' && ['welcome', 'account'].includes(parts[0]))) {
      history.replaceState(null, '', '#settings/welcome');
      view = 'settings';
      parts.splice(0, parts.length, 'welcome');
    }
    const v = VIEWS.includes(view) ? view : 'discover';
    let listId = null;
    if (v === 'lists' && /^\d+$/.test(parts[0] || '')) listId = Number(parts.shift());
    let colId = null;
    if (v === 'discover' && parts[0] === 'collection' && /^\d+$/.test(parts[1] || '')) colId = Number(parts.splice(0, 2)[1]);
    if (!colId) S.colFrom = null; // where the way back goes, see groupCard
    let personId = null;
    if (v === 'discover' && parts[0] === 'person' && /^\d+$/.test(parts[1] || '')) personId = Number(parts.splice(0, 2)[1]);
    let sub = '';
    const legacyId = LEGACY_IDS[v]?.[parts[0]];
    if (legacyId) { // a Dutch address from version 3.9.0 or earlier (the list Requested was already called that since 3.8.0)
      parts[0] = legacyId;
      history.replaceState(null, '', `#${[view, ...parts].join('/')}`);
    }
    if (v === 'settings' && SETTINGS_SUBS.includes(parts[0])) sub = parts.shift();
    if (v === 'mine') {
      if (MINE.some((m) => m[0] === parts[0])) {
        S.mine = parts.shift();
      }
      if (daysFromHistory) S.seenMode = 'days';
      sub = S.mine;
    }
    const [type, id] = parts;
    const key = `${v}:${colId ?? ''}:${personId ?? ''}:${listId ?? ''}:${sub}:${v === 'mine' ? S.seenMode : ''}`;
    if (key !== shownView) {
      S.view = v;
      S.listId = listId;
      S.colId = colId;
      S.personId = personId;
      S.sub = v === 'settings' ? sub : '';
      shownView = key;
      renderView();
    }
    if ((type === 'movie' || type === 'tv') && /^\d+$/.test(id || '')) {
      if (!isOpen() || T.type !== type || T.id !== Number(id)) openTitle(type, Number(id));
    } else if (isOpen()) {
      T.pushed = false;
      hideDrawer();
    }
  }

  /* ----------------------------------- start ----------------------------------- */

  // On a phone the search field is a button in the header that unfolds the field (see style.css); from 720 px wide the field is always
  // there.
  // A question with two buttons that stays until it is answered. Resolves to true for "yes". Escape and Back mean "no". Focus starts on
  // "yes" (an OK on the remote control is the natural second press), but a press that is still on its way (key repeat) is ignored for a
  // moment so that it can never answer by accident.
  // later: when given, closing with Escape or beside the window is not "no" but null ("not now"; nothing was answered).
  function askYesNo({ title, text, yes, no, later }) {
    return new Promise((resolve) => {
      if ($('#dlg')) return resolve(later ? null : false);
      const opener = document.activeElement;
      const since = Date.now();
      const onKey = (e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        close(later ? null : false);
      };
      function close(answer) {
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        $('#shell').inert = false;
        try { opener?.focus?.({ preventScroll: true }); } catch { /* the button is gone */ }
        resolve(answer);
      }
      const yesBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => { if (Date.now() - since > 450) close(true); } }, yes);
      const noBtn = h('button', { class: 'btn', type: 'button', onclick: () => close(false) }, no);
      const wrap = h('div', { id: 'dlg', class: 'qwrap' },
        h('div', { class: 'qscrim', onclick: () => close(later ? null : false) }),
        h('div', { class: 'qmenu dlgbox', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'dlgt', 'aria-describedby': text ? 'dlgd' : null },
          h('h2', { id: 'dlgt', class: 'qt' }, title),
          text ? h('p', { id: 'dlgd', class: 'qs' }, text) : null,
          h('div', { class: 'dlgbtns' }, noBtn, yesBtn)));
      document.body.append(wrap);
      $('#shell').inert = true;
      document.addEventListener('keydown', onKey, true);
      yesBtn.focus({ preventScroll: true });
    });
  }

  // A window with one number to enter (minutes). Gives the number, or null for Skip, Escape or an empty field.
  function askMinutes({ title, text, label, value, note, ok, skip }) {
    return new Promise((resolve) => {
      if ($('#dlg')) return resolve(null);
      const opener = document.activeElement;
      const since = Date.now();
      const onKey = (e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        close(null);
      };
      function close(answer) {
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        $('#shell').inert = false;
        try { opener?.focus?.({ preventScroll: true }); } catch { /* the button is gone */ }
        resolve(answer);
      }
      const err = h('p', { class: 'formerr', role: 'alert' });
      const input = h('input', { class: 'field', id: 'dlgn', type: 'text', inputmode: 'numeric', autocomplete: 'off', 'aria-label': label, value: value ? String(value) : '' });
      const submit = () => {
        const v = input.value.trim();
        if (!v) return close(null);
        const n = Number(v);
        if (!/^\d{1,4}$/.test(v) || n < 1) {
          err.textContent = t('Enter a number of minutes, for example 45.');
          return;
        }
        close(n);
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (Date.now() - since > 450) submit();
        }
      });
      const wrap = h('div', { id: 'dlg', class: 'qwrap' },
        h('div', { class: 'qscrim', onclick: () => close(null) }),
        h('div', { class: 'qmenu dlgbox', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'dlgt', 'aria-describedby': text ? 'dlgd' : null },
          h('h2', { id: 'dlgt', class: 'qt' }, title),
          text ? h('p', { id: 'dlgd', class: 'qs' }, text) : null,
          h('div', { class: 'lbl' }, h('label', { for: 'dlgn' }, label), input, err),
          note ? h('p', { class: 'qs' }, note) : null,
          h('div', { class: 'dlgbtns' },
            h('button', { class: 'btn', type: 'button', onclick: () => close(null) }, skip),
            h('button', { class: 'btn primary', type: 'button', onclick: () => { if (Date.now() - since > 450) submit(); } }, ok))));
      document.body.append(wrap);
      $('#shell').inert = true;
      document.addEventListener('keydown', onKey, true);
      // A time that is known only has to be confirmed.
      (value ? wrap.querySelector('.btn.primary') : input).focus({ preventScroll: true });
    });
  }

  /* ------------------ VLC: it says where it stopped ------------------ */

  // VLC for Android gives the app, when it is closed, how far it got and how long the video is. Then nothing needs to be asked: from 90% (as
  // in Kodi) it is watched, otherwise the point where you stopped is kept. What was started is noted in this browser or app, so that it also
  // works when the app was closed in between (Android may do that while VLC is open). If VLC says nothing, the question afterwards follows.
  const VLC_KEY = `${i18n.slug}.vlc`;
  async function playInVlc(x, absolute, watchBody, resumeMs, watchPath, guarded) {
    if (!dataOk(t('the stream'))) return;
    let w = null;
    try {
      w = await claimStream(watchPath, watchBody); // noted first: that is what the question afterwards (if VLC says nothing) is based on
      if (!w) return;
      playedHere(w.id);
    } catch (e) {
      if (guarded) return void toast(e.message, 'error'); // no connection free
      /* otherwise playing still works, only the question afterwards is missing */
    }
    const note = { type: x.type, tmdb_id: x.tmdb_id, label: w?.label || x.title, watch: w?.id || null, at: Date.now(), ...(x.type === 'tv' && x.target ? { season: x.target.season, episode: x.target.episode } : {}) };
    store.set(VLC_KEY, JSON.stringify(note));
    const res = openNative({ name: 'VLC', video_url: absolute, title: note.label, position_ms: resumeMs > 0 ? resumeMs : 0 }, '', 'vlcPlay');
    if (res !== 'ok') {
      store.del(VLC_KEY);
      if (w?.id) api('/api/iptv/watch/done', { id: w.id }).catch(() => {});
      return;
    }
    iptvWatchCheck();
  }
  async function vlcResultCheck() {
    if (!vlcOk() || S.loggedOut || !S.me) return;
    let res = null;
    try {
      const raw = String(APP.vlcResult() || '');
      res = raw ? JSON.parse(raw) : null;
    } catch { /* unreadable: forget it */ }
    if (!res) return;
    let note = null;
    try {
      note = JSON.parse(store.get(VLC_KEY) || 'null');
    } catch { /* unreadable */ }
    store.del(VLC_KEY);
    if (!note?.tmdb_id || Date.now() - note.at > 12 * 3600e3) return;
    const pos = Number(res.position);
    const dur = Number(res.duration);
    if (!(pos > 0 && dur > 0)) return; // VLC did not say where it stopped (it failed, or it does not do this): the question afterwards follows
    const body = { type: note.type, tmdb_id: note.tmdb_id, ...(note.season ? { season: note.season, episode: note.episode } : {}) };
    try {
      if (pos / dur >= 0.9) {
        stateSeen(note.type, note.tmdb_id, (await api('/api/watched', { ...body, watched: true }))?.state);
        toast(t('{label} is marked as watched', { label: note.label }));
      } else if (pos >= 60e3) {
        stateSeen(note.type, note.tmdb_id, (await api('/api/progress', { ...body, position_seconds: Math.round(pos / 1000) }))?.state);
        toast(t('Saved: {label} stopped at minute {n}', { label: note.label, n: Math.round(pos / 60e3) }));
      }
      refreshCounts?.();
    } catch (e) {
      if (e.status !== 409) toast(e.message, 'error'); // 409: it already was on Watched, so there is no resume point to keep
    } finally {
      if (note.watch) await api('/api/iptv/watch/done', { id: note.watch }).catch(() => {});
    }
  }
  // The app calls this when VLC has been closed (and the page is there to hear it); otherwise the page asks itself on starting and on returning.
  window.whatshitVlcResult = () => { vlcResultCheck(); };

  /* ------------------ IPTV: afterwards ask whether it was watched to the end ------------------ */

  // {app} does not know what you watched of an IPTV stream, only that it started and stopped. So after a stream has stopped it asks one
  // thing: finished watching? Yes: watched. No: you can enter how many minutes you got, or skip. The server keeps what is pending (also
  // when this page was closed in between), and this page only asks while something is pending or running.
  // back: until when a look says that somebody came back to this device (then what was played here has ended: ask at once).
  const IW = { timer: null, busy: false, back: 0, hidden: 0 };
  const HERE_KEY = `${i18n.slug}.here`;
  const hereIds = () => String(store.get(HERE_KEY) || '').split(',').filter(Boolean);
  const playedHere = (id) => { if (id) store.set(HERE_KEY, [...hereIds().filter((x) => x !== id), id].slice(-5).join(',')); };
  async function iptvWatchCheck() {
    clearTimeout(IW.timer);
    if (S.loggedOut || !S.me) return;
    if (IW.busy || $('#dlg')) { // another question or window is open: not now
      IW.timer = setTimeout(iptvWatchCheck, 5000);
      return;
    }
    let r;
    try {
      // A request that was under way when a TV put the app aside sometimes never gets an answer: do not wait for that forever.
      const late = new Promise((_, no) => { setTimeout(() => no(new Error('late')), 15e3); });
      r = await Promise.race([late, api(`/api/iptv/watch${Date.now() < IW.back && hereIds().length ? `?back=${hereIds().join(',')}` : ''}`)]);
    } catch {
      IW.timer = setTimeout(iptvWatchCheck, 10000); // no connection: try again later
      return;
    }
    if (r.stopped_by?.length) toast(t('{names} needed the IPTV connection, so your stream was stopped.', { names: r.stopped_by.join(', ') }));
    // Played to the end: the server has marked it as Watched itself, no question needed.
    if (r.marked?.length) {
      for (const m of r.marked) toast(t('{label} is marked as watched', { label: m.label }));
      refreshCounts?.();
    }
    if (r.ask?.length) {
      IW.busy = true;
      try {
        for (const it of r.ask) await askWatched(it);
      } finally {
        IW.busy = false;
      }
      IW.timer = setTimeout(iptvWatchCheck, 1000); // then look again: there may be more
      return;
    }
    if (r.waiting) IW.timer = setTimeout(iptvWatchCheck, document.hidden ? 60000 : r.soon ? 1500 : 3000);
  }
  async function askWatched(it) {
    let aside = false;
    const body = { type: it.type, tmdb_id: it.tmdb_id, ...(it.season ? { season: it.season, episode: it.episode } : {}) };
    // A player on a TV does not say where it stopped, but it can be seen from the stream. That is kept at once, so that it is not lost if
    // nobody answers. (If it is on Watched already, the server refuses: then there is nothing to keep.)
    const kept = it.id && it.estimate ? await api('/api/progress', { ...body, position_seconds: it.estimate * 60 }).then((res) => { stateSeen(it.type, it.tmdb_id, res?.state); return true; }, () => false) : false;
    try {
      const done = await askYesNo({
        title: t('Finished watching?'),
        text: kept ? t('{label}. Stopped around minute {n}, that is saved.', { label: it.label, n: it.estimate }) : it.label,
        yes: t('Yes, finished'),
        no: t('No'),
        later: true,
      });
      if (done === true) {
        stateSeen(it.type, it.tmdb_id, (await api('/api/watched', { ...body, watched: true }))?.state);
        toast(t('{label} is marked as watched', { label: it.label }));
      } else if (done === false && kept) {
        toast(t('Saved: {label} stopped at minute {n}', { label: it.label, n: it.estimate }), null, { label: t('Change'), run: () => changeMinutes(it, body) });
      } else if (done === false) {
        await changeMinutes(it, body);
      }
      aside = done === null;
      if (done !== null) refreshCounts?.();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      // Put aside (perhaps it is only paused): it comes back after it has been played further.
      if (it.id) await api('/api/iptv/watch/done', { id: it.id, ...(aside ? { later: true } : {}) }).catch(() => {});
    }
  }
  async function changeMinutes(it, body) {
    try {
      const min = await askMinutes({
        title: t('How far did you get?'),
        text: it.label,
        label: t('Minutes watched'),
        // A guess: from how much of the video the player was sent, or otherwise from how long you were away.
        value: it.estimate || it.minutes || null,
        note: it.estimate ? t('Estimated from how much of the video was played. Change it if it is not right.') : it.minutes ? t('That is how long you were away. Change it if it is not right.') : '',
        ok: t('Save'),
        skip: t('Skip'),
      });
      if (!min) return;
      stateSeen(it.type, it.tmdb_id, (await api('/api/progress', { ...body, position_seconds: min * 60 }))?.state);
      toast(t('Saved: {label} stopped at minute {n}', { label: it.label, n: min }));
    } catch (e) {
      toast(e.message, 'error');
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') cameBack();
    else IW.hidden = AWAY.hiddenAt = Date.now();
  });
  // Safari (iPhone) may bring the page back from its memory without saying that it was out of sight: then the questions are asked now too.
  window.addEventListener('pageshow', (e) => { if (e.persisted) cameBack(); });
  // Not every TV tells the page that it was out of sight. The Android app says so itself each time it comes to the front (it sends
  // "notifychange"), so the questions do not have to wait for the next start of the app.
  if (APP) window.addEventListener('notifychange', () => cameBack());
  function cameBack() {
    const away = Date.now() - IW.hidden;
    if (away > 3000) IW.back = Date.now() + 45e3;
    vlcResultCheck();
    iptvWatchCheck();
    youtubeCheck();
    awayCheck();
    // Whoever was away for a while may have watched something: the titles on the screen are looked at again (not too often).
    if (away > 20e3 && Date.now() - REFRESH.at > 10e3) refreshShown();
  }

  // Streaming apps (HBO Max, Videoland, Netflix, ...) do not go through {app} at all: it cannot see when you stop. All it knows is that you
  // opened such an app from the Watch list and, later, came back. So it notes what you opened and, once you have been away for a few
  // minutes, asks the same thing: finished watching? (Kept in this browser or app, so it survives the app being closed in between.)
  const AWAY_KEY = `${i18n.slug}.away`;
  const AWAY = { hiddenAt: null, timer: null, boot: Date.now() };
  const AWAY_MIN = 3 * 60e3; // away for less than this: you probably did not watch anything
  const AWAY_MAX = 12 * 3600e3;
  // The NPO Start app on a TV first asks which profile is watching, and then forgets which title it was opened for: you end up on its front
  // page. Nothing outside that app can change that, but a second time (with the profile chosen) there is nothing to ask. So whoever comes
  // back quickly gets the offer to open the title again. spec = what was opened, to do it once more.
  const ASKS_PROFILE = /^npo/i;
  function noteAway(x, spec = null) {
    const again = spec?.deep_link && isTvMode() && ASKS_PROFILE.test(spec.name) ? spec : null;
    if (x.type === 'tv' && !x.target && !again) return; // a series without an episode: nothing to mark
    const note = { again, silent: x.type === 'tv' && !x.target, type: x.type, tmdb_id: x.tmdb_id, label: x.target ? `${x.title} ${x.target.code}` : x.title, at: Date.now(), ...(x.type === 'tv' ? { season: x.target.season, episode: x.target.episode } : {}) };
    store.set(AWAY_KEY, JSON.stringify(note));
    AWAY.hiddenAt = null;
  }
  async function awayCheck() {
    clearTimeout(AWAY.timer);
    let note = null;
    try {
      note = JSON.parse(store.get(AWAY_KEY) || 'null');
    } catch { /* unreadable: forget it */ }
    if (!note || !note.tmdb_id || Date.now() - note.at > AWAY_MAX) {
      if (note) store.del(AWAY_KEY);
      return;
    }
    if (S.loggedOut || !S.me) return;
    // Away since the page went out of sight (or, if the app was closed in the meantime, since the app was opened).
    const since = AWAY.hiddenAt && AWAY.hiddenAt >= note.at ? AWAY.hiddenAt : note.at;
    const away = Date.now() - since;
    if (away < AWAY_MIN) {
      if (!note.again || away < 3000 || $('#dlg') || IW.busy) return;
      const spec = note.again;
      store.set(AWAY_KEY, JSON.stringify({ ...note, again: null })); // offered once
      IW.busy = true;
      try {
        if (await askYesNo({
          title: t('Did {name} open on its front page?', { name: spec.name }),
          text: t('That happens when it asks for a profile first. Now that the profile has been chosen, it can go straight to {title}.', { title: note.label }),
          yes: t('Open again'),
          no: t('Not needed'),
        })) {
          store.set(AWAY_KEY, JSON.stringify({ ...note, again: null, at: Date.now() }));
          AWAY.hiddenAt = null;
          openNative(spec, note.label);
        }
      } finally {
        IW.busy = false;
      }
      return;
    }
    if (note.silent) return void store.del(AWAY_KEY);
    if ($('#dlg') || IW.busy) {
      AWAY.timer = setTimeout(awayCheck, 5000);
      return;
    }
    store.del(AWAY_KEY); // once
    IW.busy = true;
    try {
      await askWatched({ type: note.type, tmdb_id: note.tmdb_id, season: note.season || null, episode: note.episode || null, label: note.label, minutes: AWAY.hiddenAt || note.at > AWAY.boot ? Math.round(away / 60e3) : 0 }); // after a new start it is not known when you stopped
    } finally {
      IW.busy = false;
    }
  }

  /* ------------------ lists: something waits for your approval ------------------ */

  // A suggestion for your list, or an update of a list that follows a link: a number on the Lists tab, and once a message with a button to
  // the list. While the page is visible it looks every minute. The Android app looks by itself when it is closed (Notifier.java) and hears
  // from here what you have already seen.
  const INBOX = { timer: null, busy: false };
  const canNotify = () => !!APP && typeof APP.notifyState === 'function';
  async function inboxCheck() {
    clearTimeout(INBOX.timer);
    if (S.loggedOut || !S.me || document.hidden) return; // coming back starts it again
    INBOX.timer = setTimeout(inboxCheck, 60e3);
    if (INBOX.busy) return;
    INBOX.busy = true;
    try {
      const r = await api('/api/inbox');
      const num = $('#listsnum');
      num.hidden = !r.count;
      num.textContent = r.count ? String(r.count) : '';
      num.title = r.count ? t('{n} waiting for your approval', { n: r.count }) : '';

      const key = `${i18n.slug}.inbox.${S.me.id}`;
      let seen = {};
      try {
        seen = JSON.parse(store.get(key) || '{}') || {};
      } catch { /* unreadable: start again */ }
      const fresh = r.items.filter((i) => i.mark > (seen[i.key] || 0));
      if (fresh.length) {
        for (const i of fresh) seen[i.key] = i.mark;
        store.set(key, JSON.stringify(seen));
        const view = S.view === 'lists' ? $('#content').firstElementChild : null;
        const here = (i) => S.view === 'lists' && Number(S.listId) === i.list_id;
        if (view?.reload && (!S.listId || fresh.some(here))) view.reload();
        const tell = fresh.filter((i) => !here(i));
        if (tell.length === 1) toast(`${tell[0].name}: ${tell[0].text}`, null, { label: t('Have a look'), run: () => { location.hash = `lists/${tell[0].list_id}`; } });
        else if (tell.length) toast(t('{n} lists are waiting for your approval', { n: tell.length }), null, { label: t('Have a look'), run: () => { location.hash = 'lists'; } });
      }
      if (canNotify()) {
        APP.inboxSeen(JSON.stringify({ channel: r.channel, items: r.items.map((i) => ({ key: i.key, mark: i.mark })) }));
        // The first time there is a list that something can come in for: Android asks whether the app may show notifications.
        if (r.watch && APP.notifyState() === 'ask') APP.setNotify(true);
      }
    } catch { /* no connection: next time again */ } finally {
      INBOX.busy = false;
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) inboxCheck();
    if (!document.hidden && S.sync?.running) pollSync(); // timers stand still in the background: catch up
  });

  function wireSearchAndExit() {
    $('#searchico').replaceChildren(icon('search', 20));
    $('#exitico').replaceChildren(icon('power', 20));
    const top = $('#top');
    const input = $('#q');
    const btn = $('#searchbtn');
    const setOpen = (open) => {
      top.classList.toggle('searching', open);
      btn.setAttribute('aria-expanded', String(open));
      btn.replaceChildren(icon(open ? 'close' : 'search', 20));
      if (open) input.focus();
      syncTabsHeight();
    };
    btn.replaceChildren(icon('search', 20));
    btn.addEventListener('click', () => {
      const open = !top.classList.contains('searching');
      if (!open && (input.value || S.q)) { // closing the field also wipes the search
        input.value = '';
        S.q = '';
        if (S.view === 'discover' && !S.colId && !S.personId) renderView();
      }
      setOpen(open);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && top.classList.contains('searching') && window.matchMedia('(max-width: 719px)').matches) {
        e.preventDefault();
        btn.click();
        btn.focus();
      }
    });
    // Quit: only in the Android app (from 1.5.0). The button asks first, in a question that stays until you answer it (a timed second tap
    // was too easy to miss, on the TV above all). If the app is still there a moment after the command, we say so.
    const exit = $('#exitbtn');
    if (APP && typeof APP.exit === 'function') {
      exit.hidden = false;
      exit.addEventListener('click', async () => {
        const yes = await askYesNo({
          title: t('Quit {app}?'),
          text: t('The app closes completely. You can start it again from your apps.'),
          yes: t('Quit'),
          no: t('Cancel'),
        });
        if (!yes) return;
        try {
          APP.exit();
        } catch (e) {
          toast(t('Quitting failed: {v1}', { v1: appText(e.message) }), 'error');
          return;
        }
        setTimeout(() => {
          if (!document.hidden) toast(t('The app did not close. Close it with the Home button or from the list of recent apps.'), 'error');
        }, 2500);
      });
    }
    try {
      const ro = new ResizeObserver(syncTabsHeight);
      for (const el of [$('#tabwrap'), $('.tabs'), $('#subtabs')]) ro.observe(el);
    } catch { /* without ResizeObserver the pass at every view suffices */ }
  }

  // The tabs with an icon: on a phone they are at the bottom of the screen (style.css).
  const TAB_ICONS = { discover: 'compass', mine: 'bookmark', lists: 'list', calendar: 'calendar' };

  // A round button at the bottom right that takes you to the top in one tap. It shows once you have scrolled a good way down. Not on the TV.
  function wireToTop() {
    if (onTv()) return;
    const btn = h('button', { id: 'totop', class: 'totop', type: 'button', hidden: true, title: t('Back to top'), 'aria-label': t('Back to top') }, icon('up', 24));
    btn.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      document.querySelector('.tabs a[aria-current="page"]')?.focus?.({ preventScroll: true });
    });
    document.body.append(btn);
    const sync = () => { btn.hidden = window.scrollY < Math.max(500, innerHeight * 0.8); };
    window.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
  }

  function wire() {
    wireToTop();
    for (const a of document.querySelectorAll('.tabs a')) if (TAB_ICONS[a.dataset.view]) a.prepend(icon(TAB_ICONS[a.dataset.view], 23));
    wireSearchAndExit();
    $('#scrim').addEventListener('click', closeDrawer);
    $('#syncbtn').addEventListener('click', () => toggleSyncPanel());
    document.addEventListener('click', (e) => {
      // composedPath() is fixed when the click starts, so a button that is redrawn on the way (such as in the panel) still counts as inside.
      const inside = e.composedPath().some((el) => el.classList?.contains('syncwrap'));
      if (!$('#syncpanel').hidden && !inside) toggleSyncPanel(false);
    });
    wireQuick();
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (QM.el) {
        e.preventDefault();
        return quickBack();
      }
      if (isOpen()) closeDrawer();
      else if (SEL.bar && $('#syncpanel').hidden && !$('#dlg')) selBack();
      else if (!$('#syncpanel').hidden) {
        toggleSyncPanel(false);
        $('#syncbtn').focus();
      }
    });
    let timer;
    const input = $('#q');
    // The cross that a browser draws in the field cannot be reached with a remote control: on a TV this button takes its place.
    const clear = $('#qclear');
    clear.append(icon('close', 16));
    const showClear = () => { clear.hidden = !input.value; };
    setInterval(showClear, 400); // the field is also emptied from other places
    clear.addEventListener('click', () => {
      input.value = '';
      input.focus({ preventScroll: true });
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    input.addEventListener('input', () => {
      showClear();
      clearTimeout(timer);
      timer = setTimeout(() => {
        S.q = input.value.trim();
        if (S.view !== 'discover' || S.colId || S.personId) location.hash = 'discover';
        else renderView();
      }, 350);
    });
    $('#searchform').addEventListener('submit', (e) => {
      e.preventDefault();
      clearTimeout(timer);
      S.q = input.value.trim();
      if (S.view !== 'discover' || S.colId || S.personId) location.hash = 'discover';
      else renderView();
      input.blur();
    });
    window.addEventListener('hashchange', onRoute);
    // Your picture: with more people in the house (or on this device) the list to switch, otherwise straight to Settings.
    $('#userlabel').addEventListener('click', (e) => {
      if (!S.me || S.session?.mode !== 'accounts' || !(S.cfg?.several_users) || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      openSwitch();
    });
  }

  async function boot() {
    wire();
    try {
      S.session = await api('/api/session');
    } catch (e) {
      return showFatal(t('{message}. Check that the server is running and try again.', { message: e.message }));
    }
    // After a real start of the TV app the app first asks who is watching. That is why we log the TV out first: the choice screen is then a
    // real gate and not a picture for a session that is already open. Coming back from Kodi does not count as a start.
    const cold = S.session.tv_profiles && onTv() ? tvColdStart() : false; // always ask: the first time the start is "used"
    if (S.session.authenticated && cold) {
      try {
        await api('/api/logout', {});
      } catch { /* then the session is still there; the choice screen comes next time */ }
      S.session = { ...S.session, authenticated: false };
      delete S.session.user;
    }
    // An invitation link (#join?name=…&code=…): take the name and code out of the address, so that they do not stay in the history.
    const join = hashArgs('join');
    const asked = hashArgs('login'); // the app opens this: only the name is filled in
    if (join || asked) history.replaceState(null, '', location.pathname + location.search);
    if (!S.session.authenticated) {
      return showLogin(S.session, join ? { join: { name: (join.get('name') || '').slice(0, 40), code: (join.get('code') || '').slice(0, 20) } }
        : asked ? { name: (asked.get('name') || '').slice(0, 40) } : {});
    }
    if (join) toast(t('You are already logged in as {name}. Log out first if you want to use this invitation.', { name: S.session.user?.name || '' }));
    try {
      S.cfg = await api('/api/config');
    } catch (e) {
      if (S.loggedOut) return;
      toast(e.message, 'error');
    }
    try {
      S.logos = (await api('/api/logos')).logos || {};
    } catch { /* without logos we show the names */ }
    try {
      await refreshUsers();
    } catch (e) {
      if (S.loggedOut) return;
      toast(e.message, 'error');
    }
    loadFilters();
    if (!S.cfg.tmdb) {
      $('#banner').append(h('div', { class: 'banner', id: 'nokey' },
        h('strong', {}, t('The TMDB key is missing. ')),
        S.me?.admin
          ? [t('Without a key {app} cannot search or fetch anything. Create a free key at themoviedb.org and enter it under '), h('a', { href: '#settings/connections' }, t('Settings, Connections')), '.']
          : t('Without a key {app} cannot search or fetch anything. Ask the admin to enter it.')));
    }
    if (appCapable()) {
      loadAppInfo().then((i) => {
        if (appNewer(i)) {
          $('#banner').append(h('div', { class: 'banner' },
            h('strong', {}, t('There is a new version of the app. ')),
            t('Version {version_name} is ready. ', { version_name: i.version_name }), h('a', { href: '#settings/app' }, t('Update')), t(' (wifi only).')));
        }
      });
    }
    if (S.meError) {
      $('#banner').append(h('div', { class: 'banner' }, h('strong', {}, t('You were not recognised. ')), S.meError));
      if (!location.hash) location.hash = 'settings';
    }
    try {
      S.sync = await api('/api/sync');
      if (S.sync.running) pollSync();
    } catch { /* sync status is not critical */ }
    renderSync();
    if (S.cfg.guide && S.me?.admin && !onTv() && /^#?(discover)?$/.test(location.hash)) location.replace('#settings/start');
    // A new account that has just chosen its password: first "Get started". And a QR code of a TV (#tv?code=…): link that TV.
    const tvArgs = hashArgs('tv');
    if (store.get(WELCOME_KEY)) {
      store.del(WELCOME_KEY);
      if (!onTv()) history.replaceState(null, '', '#settings/welcome');
    } else if (tvArgs) history.replaceState(null, '', '#settings/account');
    onRoute();
    if (tvArgs) confirmTv(tvArgs.get('code')).catch((e) => toast(e.message, 'error'));
    if (S.me?.admin && S.session.tv_profiles && !onTv()) startTvRequests();
    vlcResultCheck(); // VLC that was closed while the page was gone
    IW.back = Date.now() + 45e3; // starting the app is coming back to this device too
    iptvWatchCheck(); // something that stopped while the page was closed
    inboxCheck(); // and suggestions for your lists
    youtubeCheck();
    awayCheck(); // and a streaming app that was opened before the app was closed
  }

  /* ------------------ a TV asks to log in (on the administrator's phone) ------------------ */

  // The administrator gets the 6-digit code on their phone: as long as the app is open they check every few seconds whether a TV is asking
  // for one. The code only exists once they tap "Show code"; that way nobody from outside can make a code appear just like that.
  const TVR = { timer: null, codes: new Map(), last: '', box: null };

  function startTvRequests() {
    if (TVR.box) return;
    TVR.box = h('div', { id: 'tvreq' });
    $('#banner').prepend(TVR.box);
    const draw = (list) => {
      const stamp = JSON.stringify([list.map((r) => [r.id, r.approved]), [...TVR.codes.keys()]]);
      if (stamp === TVR.last) return;
      TVR.last = stamp;
      for (const id of [...TVR.codes.keys()]) if (!list.some((r) => r.id === id)) TVR.codes.delete(id);
      fill(TVR.box, list.map((r) => {
        const code = TVR.codes.get(r.id);
        const when = r.age_s < 45 ? t('just now') : t('{n} min ago', { n: Math.round(r.age_s / 60) });
        return h('div', { class: 'banner tvbanner' },
          h('strong', {}, t('A TV wants to log in. ')),
          h('span', {}, t('Request from {ip}, {when}.', { ip: r.ip, when })),
          code
            ? [h('span', { class: 'tvcode' }, `${code.slice(0, 3)} ${code.slice(3)}`), h('span', {}, t('Enter this code on the TV.'))]
            : h('button', {
              class: 'btn primary small',
              type: 'button',
              onclick: async () => {
                try {
                  TVR.codes.set(r.id, (await api(`/api/tv/requests/${r.id}/approve`, {})).code);
                  TVR.last = '';
                  tick();
                } catch (e) {
                  toast(e.message, 'error');
                }
              },
            }, t('Show code')),
          h('button', {
            class: 'btn small',
            type: 'button',
            onclick: async () => {
              try {
                await api(`/api/tv/requests/${r.id}`, undefined, 'DELETE');
                TVR.last = '';
                tick();
              } catch (e) {
                toast(e.message, 'error');
              }
            },
          }, t('Decline')));
      }));
    };
    const tick = async () => {
      clearTimeout(TVR.timer);
      if (S.loggedOut) return;
      if (document.visibilityState === 'visible') {
        let ok = true;
        try {
          ok = !APP || typeof APP.dataAllowed !== 'function' || APP.dataAllowed() !== false; // quiet: only look, no message
        } catch { /* unknown: carry on */ }
        if (ok) {
          try {
            draw((await api('/api/tv/requests')).requests || []);
          } catch { /* no connection: next time again */ }
        }
      }
      TVR.timer = setTimeout(tick, 5000);
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') tick();
    });
    tick();
  }

  // Settings (administrator): which TVs know profiles, and forget them. The log for the administrator (Settings, Log). Filters per part and
  // level, search, copy and save.
  const LOG_AREAS = [['', t('All')], ['iptv', 'IPTV'], ['sync', 'Sync'], ['login', t('Accounts')], ['settings', t('Settings')], ['kodi', 'Kodi'], ['app', 'App'], ['server', 'Server']];
  const LOG_LEVELS = [['info', t('Normal')], ['warn', t('Problems')], ['debug', t('Detail')]];
  const LOG_NAME = { debug: t('DETAIL'), info: 'INFO', warn: t('WARNING'), error: t('ERROR') };

  function logBox() {
    const f = { area: '', level: 'info', q: '' };
    let entries = [];
    let more = false;
    let counts = {};
    let problems = 0;
    let verbose = false;
    let error = null;
    let busy = false;
    let confirmClear = false;
    const open = new Set(); // expanded lines stay open when the list refreshes
    const box = h('div', { class: 'logbox' });
    const list = h('div', { class: 'loglist', role: 'log', 'aria-live': 'off' });
    const stamp = (tt) => new Date(tt).toLocaleString('sv-SE', { hour12: false }).replace(',', '');
    const query = (extra = {}) => new URLSearchParams({ level: f.level, ...(f.area ? { area: f.area } : {}), ...(f.q ? { q: f.q } : {}), ...extra }).toString();
    const detailText = (d) => (d == null ? '' : typeof d === 'string' ? d : Object.entries(d).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('\n'));
    const line = (e) => `${stamp(e.at)} ${e.level.toUpperCase().padEnd(5)} ${e.area.padEnd(12)} ${e.message}${e.detail != null ? ` | ${typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail)}` : ''}`;

    const head = h('div', { class: 'logtools' });
    const warn = h('p', { class: 'note warn', hidden: true });
    const loud = h('input', { type: 'checkbox', id: 'log-verbose', onchange: async (e) => {
      try {
        verbose = (await api('/api/log/settings', { verbose: e.target.checked }, 'PUT')).verbose;
      } catch (err) {
        e.target.checked = verbose;
        toast(err.message, 'error');
      }
      load();
    } });
    const bar = filterBar({
      q: { value: f.q, text: t('Search the log'), label: t('Text'), set: (v) => { f.q = v; load(); } },
      extra: h('button', { class: 'btn small', type: 'button', onclick: () => load() }, t('Refresh')),
      groups: () => {
        const total = Object.values(counts).reduce((a, b) => a + b, 0);
        return [
          { label: t('Section'), options: LOG_AREAS.map(([id, label]) => { const n = id ? counts[id] : total; return [id, n ? `${label} ${n}` : label]; }), value: f.area, standard: '', set: (v) => { f.area = v; load(); } },
          { label: t('Level'), options: LOG_LEVELS, value: f.level, standard: 'info', set: (v) => { f.level = v; load(); } },
        ];
      },
      more: () => h('span', { class: 'check' }, loud, h('label', { for: 'log-verbose' }, t("Verbose logging: also every individual request to your IPTV provider and to {app} itself (many lines; turn it off when you're done)"))),
    });
    fill(head, bar.el, warn);

    function drawHead() {
      loud.checked = verbose;
      warn.hidden = !problems;
      warn.textContent = problems ? tn(problems, '{n} warning or error in the last 24 hours.', '{n} warnings and errors in the last 24 hours.') : '';
    }

    function drawList() {
      if (error) return fill(list, h('p', { class: 'formerr', role: 'alert' }, error));
      if (!entries.length) return fill(list, h('p', { class: 'note' }, busy ? t('Loading…') : t('No lines match.')));
      fill(list, entries.map((e) => {
        const detail = detailText(e.detail);
        const main = [
          h('time', { datetime: new Date(e.at).toISOString() }, stamp(e.at).slice(5)),
          h('span', { class: `lvl ${e.level}`, title: LOG_NAME[e.level] }, LOG_NAME[e.level][0]),
          h('span', { class: 'area' }, e.area),
          h('span', { class: 'msg' }, e.message),
        ];
        if (!detail) return h('div', { class: `logrow ${e.level}` }, ...main);
        return h('details', { class: `logrow ${e.level}`, open: open.has(e.id), ontoggle: (ev) => { if (ev.target.open) open.add(e.id); else open.delete(e.id); } },
          h('summary', {}, ...main), h('pre', {}, detail));
      }), more ? h('button', { class: 'btn small', type: 'button', disabled: busy, onclick: loadMore }, t('Load more')) : null);
    }

    const foot = h('div', { class: 'logfoot' });
    function drawFoot() {
      fill(foot,
        h('button', { class: 'btn small', type: 'button', onclick: async () => toast((await copyText(entries.map(line).reverse().join('\n'))) ? t('Copied') : t('Copying failed'), 'info') }, t('Copy these lines')),
        // Saving a file works in the browser; the Android app cannot download files, there you copy.
        APP ? null : h('a', { class: 'btn small', href: `/api/log/export?${query()}`, download: t('{slug}-log.txt', { slug: i18n.slug }) }, t('Save as file')),
        h('button', {
          class: 'btn small danger',
          type: 'button',
          onclick: async () => {
            if (!confirmClear) {
              confirmClear = true;
              drawFoot();
              setTimeout(() => { confirmClear = false; if (box.isConnected) drawFoot(); }, 5000);
              return;
            }
            confirmClear = false;
            try {
              await api('/api/log', undefined, 'DELETE');
            } catch (e) {
              toast(e.message, 'error');
            }
            open.clear();
            load();
          },
        }, confirmClear ? t('Really clear everything?') : t('Clear log')));
    }

    async function fetchPage(extra) {
      return api(`/api/log?${query({ limit: '100', ...extra })}`);
    }
    async function load() {
      busy = true;
      try {
        const r = await fetchPage();
        ({ entries, more, counts, problems, verbose } = r);
        error = null;
      } catch (e) {
        error = e.message;
      }
      busy = false;
      drawHead();
      drawList();
      drawFoot();
    }
    async function loadMore() {
      if (busy || !entries.length) return;
      busy = true;
      try {
        const r = await fetchPage({ before: String(entries[entries.length - 1].id) });
        entries = entries.concat(r.entries);
        more = r.more;
      } catch (e) {
        toast(e.message, 'error');
      }
      busy = false;
      drawList();
    }

    append(box, [head, list, foot]);
    load();
    // A running sync or IPTV reading can be watched as it happens: refresh every 8 seconds, but only if you are at the top and are not
    // searching.
    const timer = setInterval(() => {
      if (!box.isConnected) return clearInterval(timer);
      if (!busy && !document.hidden && entries.length <= 100 && !box.contains(document.activeElement)) load(); // with the focus in the log (reading, searching) we do not refresh
    }, 8000);
    return box;
  }

  function tvDevicesBox() {
    const box = h('div', { class: 'tvdev' });
    // A name such as Living room, so that the household knows which TV is meant.
    const rename = (d) => openSheet({
      title: t('Change name'),
      draw: (close) => {
        const name = inputRow('tvd-name', t('Name'), { max: '40', value: d.name || '', ph: t('For example Living room') });
        return actionForm([name], t('Save'), async () => {
          await api(`/api/tv/devices/${d.id}`, { name: name.input.value }, 'PUT');
          close();
          load();
        });
      },
    });
    async function load() {
      let list;
      try {
        list = (await api('/api/tv/devices')).devices;
      } catch (e) {
        return fill(box, h('p', { class: 'formerr', role: 'alert' }, e.message));
      }
      if (!list.length) return fill(box, h('p', { class: 'note' }, t('No device yet. As soon as somebody logs in on a TV, or adds a user on a phone or computer, it shows up here.')));
      fill(box, list.map((d) => h('div', { class: 'tvrow' },
        h('div', {}, h('b', {}, d.name || t('TV')), h('small', {}, ` ${t('last used {when}', { when: ago(d.last_seen) })}`)),
        h('div', { class: 'tvprof' }, d.profiles.map((p) => h('button', {
          class: 'chip',
          type: 'button',
          'aria-label': t('Remove {name} from this device', { name: p.name }),
          onclick: async () => {
            await api(`/api/tv/devices/${d.id}/users/${p.id}`, undefined, 'DELETE').catch((e) => toast(e.message, 'error'));
            load();
          },
        }, `${p.name} ×`))),
        h('div', { class: 'fbtn' }, h('button', { class: 'btn small', type: 'button', onclick: () => rename(d) }, t('Change name')),
        h('button', {
          class: 'btn small',
          type: 'button',
          onclick: async () => {
            await api(`/api/tv/devices/${d.id}`, undefined, 'DELETE').catch((e) => toast(e.message, 'error'));
            load();
          },
        }, t('Forget this device'))))));
    }
    load();
    return box;
  }

  boot();
})();
