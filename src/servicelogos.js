import fs from 'node:fs';
import path from 'node:path';
import { STREAMERS } from './sources.js';
import { REGIONS } from './config.js';

// Logos for the Dutch streaming services that you can search yourself (searchAt in sources.js). The app contains no logos itself. TMDB has
// one for most of them; what TMDB does not know (KIJK) comes from the website of the service itself: the icon it gives a phone for the home
// screen. That is fetched once by this server and kept in the data folder, so that no browser has to go there.

const DAY = 24 * 3600e3;
const MAX = 300 * 1024;
export const ICON_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', ico: 'image/x-icon' };

// What it really is, by its first bytes. Never svg: that can hold scripts.
export function iconType(buf) {
  if (buf.length < 16) return null;
  if (buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (buf.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0]))) return 'ico';
  return null;
}

// The icons a page names, the best first: the one for a phone, then an ordinary one, and finally the fixed places.
export function iconLinks(html, base) {
  const found = [];
  for (const [tag] of String(html).slice(0, 500e3).matchAll(/<(?:link|meta)\b[^>]*>/gi)) {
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

export function createServiceLogos({ tmdb, dir, enabled, get = fetch, off = false }) {
  const services = STREAMERS.filter((s) => s.home);
  const known = new Map(); // service -> { logo } (a path at TMDB) or { logo_url } (an address in this app)
  let next = 0; // when to look again
  let busy = null;

  const read = async (url, max) => {
    const res = await get(url, { signal: AbortSignal.timeout(10e3), headers: { Accept: '*/*', 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parts = [];
    let n = 0;
    for await (const chunk of res.body) {
      n += chunk.length;
      if (n > max) throw new Error('too large'); // i18n-ignore: never shown
      parts.push(chunk);
    }
    return { buf: Buffer.concat(parts), url: res.url || url };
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
    for (const url of iconLinks(page ? page.buf.toString('utf8') : '', page?.url || s.home)) {
      try {
        const { buf } = await read(url, MAX);
        const ext = iconType(buf);
        if (!ext) continue;
        fs.mkdirSync(dir, { recursive: true });
        for (const other of Object.keys(ICON_TYPES)) fs.rmSync(path.join(dir, `${slugOf(s)}.${other}`), { force: true });
        fs.writeFileSync(path.join(dir, `${slugOf(s)}.${ext}`), buf);
        return true;
      } catch { /* the next one */ }
    }
    return false;
  }

  async function load() {
    const lists = await Promise.all(['movie', 'tv'].map((kind) => tmdb.providerLogos(kind, 'NL').catch(() => [])));
    const all = lists.flat();
    let missing = false;
    for (const s of services) {
      const hit = all.find((p) => p.name.toLowerCase() === s.name.toLowerCase()) || all.find((p) => s.re.test(p.name));
      if (hit) {
        known.set(s, { logo: hit.logo });
        continue;
      }
      let file = onDisk(s);
      if (!off && (!file || Date.now() - file.at > 90 * DAY) && await fromSite(s)) file = onDisk(s);
      if (file) known.set(s, { logo_url: `/logos/service/${slugOf(s)}.${file.ext}` });
      else missing = true;
    }
    next = Date.now() + (missing || !all.length ? DAY / 4 : 7 * DAY);
  }

  // Fetches what is missing in the background. Nobody has to wait for it: until then the first letter is shown.
  function warm() {
    if (busy || Date.now() < next || !enabled.tmdb || !REGIONS.includes('NL')) return busy;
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
    file(name) {
      const m = /^([a-z0-9]+)\.(png|jpg|webp|ico)$/.exec(name);
      const s = m && services.find((x) => slugOf(x) === m[1]);
      return s && onDisk(s)?.ext === m[2] ? { file: path.join(dir, name), type: ICON_TYPES[m[2]] } : null;
    },
  };
}
