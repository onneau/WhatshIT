import crypto from 'node:crypto';
import { parseName } from './iptv-name.js';

// An m3u list (#EXTM3U) from an IPTV provider, read line by line. We only use movies and series; live channels are skipped. Each entry has
// an #EXTINF line with the name, followed by the address of the video:
//   #EXTINF:-1 tvg-id="" tvg-name="The Matrix" tvg-logo="..." group-title="Films NL",The Matrix (1999)
//   http://server:8080/movie/user/password/1234.mkv
// An m3u from an Xtream provider has /movie/ and /series/ in the address; other lists have loose files (.mkv, .mp4). We recognise an
// episode by "S01E02" (or "1x02") in the name.

const VIDEO_EXT = new Set(['mp4', 'mkv', 'avi', 'mov', 'm4v', 'wmv', 'webm', 'mpg', 'mpeg', 'flv', 'ogv']);
const SKIP_GROUP = /\b(adult|adults|xxx|porn|erotic)\b|18\s*\+/i;
const EPISODE = [/[\s._-]S(\d{1,3})[\s._-]?E(\d{1,4})(?!\d)/i, /[\s._-](\d{1,2})x(\d{2,3})(?!\d)/i];

// A fixed number from a text (48 bits: fits exactly in a JavaScript number). It stays the same with every refresh, so that an address the
// app has just issued keeps pointing to the same video.
export const stableId = (s) => Number.parseInt(crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 12), 16) || 1;

function splitInf(line) {
  // "#EXTINF:-1 tvg-id="x" group-title="A,B",Name": the comma between quotation marks belongs to the value.
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ',' && !quoted) return [line.slice(0, i), line.slice(i + 1).trim()];
  }
  return [line, ''];
}

function parseInf(line) {
  const [head, name] = splitInf(line.replace(/^#EXTINF:/i, ''));
  const attrs = {};
  for (const m of head.matchAll(/([A-Za-z0-9_-]+)="([^"]*)"/g)) attrs[m[1].toLowerCase()] = m[2];
  return { name: name || attrs['tvg-name'] || '', group: attrs['group-title'] || '', tmdb: attrs['tmdb-id'] || attrs.tmdb || attrs.tvg_tmdb || '' };
}

// Creates a reader that hands out one entry per line: onEntry({ name, group, url, tmdb }).
export function m3uReader(onEntry) {
  let pending = null;
  let first = true;
  let header = false;
  const read = (raw) => {
    let line = raw.trim();
    if (first) {
      first = false;
      line = line.replace(/^\uFEFF/, '');
      header = /^#EXTM3U/i.test(line);
    }
    if (!line) return;
    if (/^#EXTINF:/i.test(line)) {
      pending = parseInf(line);
    } else if (/^#EXTGRP:/i.test(line)) {
      if (pending && !pending.group) pending.group = line.slice(8).trim();
    } else if (line[0] !== '#') {
      if (pending) onEntry({ ...pending, url: line });
      pending = null;
    }
  };
  read.isM3u = () => header;
  return read;
}

const yearOf = (v) => {
  const y = Number(/(\d{4})/.exec(String(v ?? ''))?.[1]);
  return y >= 1900 && y <= 2100 ? y : null;
};

// What is this? { kind: 'movie' } | { kind: 'episode', show, season, episode } | null (live channel or something we cannot use).
export function classify(e) {
  let u;
  try {
    u = new URL(e.url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (SKIP_GROUP.test(e.group || '')) return null;
  const name = String(e.name || '').trim();
  if (!name) return null;
  const ext = (/\.([a-z0-9]{2,5})$/i.exec(u.pathname) || [])[1]?.toLowerCase() || '';
  const xtreamSeries = /\/series\/[^/]+\/[^/]+\/\d+(?:\.[a-z0-9]{2,5})?$/i.test(u.pathname);
  const xtreamMovie = /\/movie\/[^/]+\/[^/]+\/\d+(?:\.[a-z0-9]{2,5})?$/i.test(u.pathname);
  const playable = xtreamSeries || xtreamMovie || VIDEO_EXT.has(ext);
  if (!playable) return null; // m3u8, ts and addresses without a file type are live channels

  let m = null;
  for (const re of EPISODE) {
    m = re.exec(` ${name}`);
    if (m) break;
  }
  if (m || xtreamSeries) {
    if (!m) return null; // a series address without season and episode in the name cannot be placed
    const show = name.slice(0, Math.max(0, m.index - 1)).replace(/[\s._:–-]+$/g, '').trim();
    if (!show) return null;
    return { kind: 'episode', show, season: Number(m[1]), episode: Number(m[2]), ext: ext || 'mp4', url: e.url };
  }
  return { kind: 'movie', ext: ext || 'mp4', url: e.url };
}

// Turns an entry into the row(s) for the database, or null.
//   { item: [...iptv_items], episode?: [...iptv_episodes] }
export function toRows(e, now, category) {
  const c = classify(e);
  if (!c) return null;
  if (c.kind === 'movie') {
    const p = parseName(e.name);
    if (!p.norm) return null;
    const ext = /^[a-z0-9]{2,5}$/.test(c.ext) ? c.ext : 'mp4';
    return {
      item: ['movie', stableId(`movie\0${c.url}`), e.name.slice(0, 200), p.norm, p.year, Number(e.tmdb) > 0 ? Number(e.tmdb) : null, ext, category || null, c.url, now],
    };
  }
  const p = parseName(c.show);
  if (!p.norm) return null;
  const seriesId = stableId(`tv\0${p.norm}\0${p.year || ''}`);
  return {
    item: ['tv', seriesId, c.show.slice(0, 200), p.norm, p.year || yearOf(c.show), null, null, category || null, null, now],
    episode: [seriesId, c.season, c.episode, stableId(`ep\0${c.url}`), /^[a-z0-9]{2,5}$/.test(c.ext) ? c.ext : 'mp4', e.name.slice(0, 200), c.url, now],
  };
}
