import fs from 'node:fs';
import path from 'node:path';
import { STREAMERS } from './sources.js';
import { REGIONS } from './config.js';
import { imageType, readAtMost } from './avatars.js';
import { safeRequest } from './safe-net.js';

// Logos for the Dutch streaming services that you can search yourself (searchAt in sources.js). The app contains no logos itself. TMDB has
// one for most of them; what TMDB does not know (KIJK) comes from the website of the service itself: the icon it gives a phone for the home
// screen. That is fetched once by this server and kept in the data folder, so that no browser has to go there. The logos of the
// players and of your own servers come from their websites in the same way.

// The players that have a button of their own when you watch something, and the servers a title can be on. needs = only when that is connected.
const PLAYERS = [
  { name: 'Kodi', home: 'https://kodi.tv/' }, { name: 'VLC', home: 'https://www.videolan.org/vlc/' },
  { name: 'Plex', home: 'https://www.plex.tv/', needs: 'plex' }, { name: 'Jellyfin', home: 'https://jellyfin.org/', needs: 'jellyfin' },
  { name: 'Sonarr', home: 'https://sonarr.tv/', needs: 'sonarr' }, { name: 'Radarr', home: 'https://radarr.video/', needs: 'radarr' },
];

const DAY = 24 * 3600e3;
const MAX = 300 * 1024;
const ICON_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', ico: 'image/x-icon' };

// The icons a page names, the best first: the one for a phone, then an ordinary one, and finally the fixed places.
export function iconLinks(html, base) {
  const found = [];
  for (const [tag] of String(html).slice(0, 500e3).matchAll(/<(?:link|meta)\b[^>]{0,2000}>/gi)) {
    const attr = (n) => new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find((x) => x != null);
    const rel = attr('rel') || '';
    const href = /^<link/i.test(tag) ? attr('href') : (attr('property') || attr('name')) === 'og:logo' ? attr('content') : null;
    const rank = /apple-touch-icon/i.test(rel) ? 0 : /^<meta/i.test(tag) ? 1 : /\bicon\b/i.test(rel) && !/mask/i.test(rel) ? 2 : -1;
    if (href && rank >= 0) found.push({ rank, href: href.replace(/&amp;/g, '&') });
  }
  found.sort((a, b) => a.rank - b.rank);
  const out = [];
  for (const href of [...found.map((f) => f.href), '/apple-touch-icon.png', '/favicon.ico']) {
    try {
      const u = new URL(href, base);
      if (u.protocol === 'https:' && !out.includes(u.href)) out.push(u.href);
    } catch { /* not an address */ }
  }
  return out.slice(0, 6);
}

const slugOf = (s) => s.name.normalize('NFD').toLowerCase().replace(/[^a-z0-9]+/g, '');

export function createServiceLogos({ tmdb, dir, enabled, get = safeRequest, off = false }) {
  const services = REGIONS.includes('NL') ? STREAMERS.filter((s) => s.home) : [];
  const known = new Map(); // service -> { logo } (a path at TMDB) or { logo_url } (an address in this app)
  let next = 0; // when to look again
  let busy = null;

  // The page of a service names the address of its icon. That address may only be on the public internet, never something in your own network
  // (safe-net.js checks that, also after a redirect).
  const read = async (url, max) => {
    const res = await get(url, { headers: { Accept: '*/*', 'User-Agent': 'Mozilla/5.0' }, timeoutMs: 10e3 });
    try {
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      return await readAtMost(res.stream, max);
    } finally {
      res.stream.destroy();
    }
  };

  function onDisk(s) {
    for (const ext of Object.keys(ICON_TYPES)) {
      try {
        const st = fs.statSync(path.join(dir, `${slugOf(s)}.${ext}`));
        if (st.isFile()) return { ext, at: st.mtimeMs };
      } catch { /* not this type */ }
    }
    return null;
  }

  async function fromSite(s) {
    const page = await read(s.home, 3e6).catch(() => null);
    for (const url of iconLinks(page ? page.toString('utf8') : '', s.home)) {
      try {
        const buf = await read(url, MAX);
        const ext = imageType(buf);
        if (!ext) continue;
        fs.mkdirSync(dir, { recursive: true });
        for (const other of Object.keys(ICON_TYPES)) fs.rmSync(path.join(dir, `${slugOf(s)}.${other}`), { force: true });
        fs.writeFileSync(path.join(dir, `${slugOf(s)}.${ext}`), buf);
        return true;
      } catch { /* the next one */ }
    }
    return false;
  }

  // The icon of its own website, renewed every ninety days. Until it is there (or if it cannot be had) there is nothing.
  async function own(s) {
    let file = onDisk(s);
    if (!off && (!file || Date.now() - file.at > 90 * DAY) && await fromSite(s)) file = onDisk(s);
    if (file) known.set(s, { logo_url: `/logos/service/${slugOf(s)}.${file.ext}` });
    return !!file;
  }

  async function load() {
    let missing = false;
    for (const s of PLAYERS) if ((!s.needs || enabled[s.needs]) && !await own(s)) missing = true;
    const lists = await Promise.all(['movie', 'tv'].map((kind) => tmdb.providerLogos(kind, 'NL').catch(() => [])));
    const all = lists.flat();
    for (const s of services) {
      const hit = all.find((p) => p.name.toLowerCase() === s.name.toLowerCase()) || all.find((p) => s.re.test(p.name));
      if (hit) {
        known.set(s, { logo: hit.logo });
        continue;
      }
      if (!await own(s)) missing = true;
    }
    next = Date.now() + (missing || (services.length && !all.length) ? DAY / 4 : 7 * DAY);
  }

  // Fetches what is missing in the background. Nobody has to wait for it: until then the first letter is shown.
  function warm() {
    if (busy || Date.now() < next || !enabled.tmdb) return busy;
    next = Date.now() + 5 * 60e3; // if it fails altogether: not again with every title
    busy = load().catch(() => {}).finally(() => { busy = null; });
    return busy;
  }

  return {
    warm,
    // { logo } or { logo_url } for a service by its name, or nothing.
    of(name) {
      warm();
      const s = services.find((x) => x.re.test(name));
      return (s && known.get(s)) || {};
    },
    // { kodi, vlc, plex, ... }: the address of their logo in this app, or null.
    players() {
      warm();
      return Object.fromEntries(PLAYERS.map((s) => [slugOf(s), known.get(s)?.logo_url || null]));
    },
    file(name) {
      const m = /^([a-z0-9]+)\.(png|jpg|webp|ico)$/.exec(name);
      const s = m && [...PLAYERS, ...services].find((x) => slugOf(x) === m[1]);
      return s && onDisk(s)?.ext === m[2] ? { file: path.join(dir, name), type: ICON_TYPES[m[2]] } : null;
    },
  };
}
