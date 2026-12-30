import { words } from './match.js';

// Names as an IPTV provider gives them, reduced to title and year. Separate from iptv.js, so the m3u reader can use it too.

const QUALITY = new Set(['4k', 'uhd', 'fhd', 'hd', 'sd', 'hdr', 'hdr10', 'multi', 'nlsub', 'hevc', '1080p', '720p', '2160p']);
const TRAILING_QUALITY = /(?:\s+(?:4k|uhd|fhd|hd|sd|hdr10?|multi|nlsub|hevc|1080p|720p|2160p))+\s*$/i;
const TAG_PAREN = /^(?:nl|en|fr|de|es|it|pt|tr|ar|pl|multi|4k|uhd|fhd|hd|sd|hdr|hdr10|sub|subs|nlsub|dub|dubbed|hevc)(?:[\s+.-][a-z0-9]+)*$/i;

// What a provider uses as a name: "NL - The Matrix (1999)", "|NL| The Matrix", "The Matrix 4K [NL]", "★ Dune (2021)". Returns the name
// without those additions (norm, in lower case and without articles) and the year if it is there.
export function parseName(raw) {
  let s = String(raw ?? '').normalize('NFKC').replace(/[★☆●•▶►]/g, ' ');
  // Country tags at the front: "NL - ", "NL| ", "NL: ", "|NL| ", "[NL] ", "(NL) ". Capitals only, otherwise "Up - ..." loses its title.
  for (let i = 0; i < 3; i++) {
    const next = s.replace(/^\s*(?:\|[A-Za-z0-9+ ]{1,8}\||\[[A-Za-z0-9+ ]{1,8}\]|\([A-Z0-9+ ]{2,8}\)|[A-Z]{2,3}\s*[|:\-–]+\s+|[A-Z]{2,3}\|)\s*/, '');
    if (next === s) break;
    s = next;
  }
  s = s.replace(/\[[^\]]*\]/g, ' ').replace(/\|[^|]{1,12}\|/g, ' ');
  s = s.replace(/\(([^)]{1,16})\)/g, (m, inner) => (TAG_PAREN.test(inner.trim()) ? ' ' : m));
  s = s.replace(TRAILING_QUALITY, '');
  let year = null;
  s = s.replace(/\(\s*((?:19|20)\d{2})\s*\)/, (_, y) => {
    year = Number(y);
    return ' ';
  });
  if (!year) {
    // "Dune 2021": only if a title is left after that (otherwise it is the title, as with "1917"), and not in the future.
    const m = /^(.*\S)\s+((?:19|20)\d{2})\s*$/.exec(s);
    if (m && Number(m[2]) <= new Date().getFullYear() + 1) {
      year = Number(m[2]);
      s = m[1];
    }
  }
  const w = words(s.replace(TRAILING_QUALITY, ''));
  while (w.length > 1 && QUALITY.has(w[w.length - 1])) w.pop();
  return { norm: w.join(' '), year };
}

// What a file or stream says about itself in its name: ["4K", "HDR", "HEVC", "NL"]. Only what is really there; nothing is guessed.
const MARKS = [
  [/\b(?:4k|uhd|2160p)\b/i, '4K'], [/\b(?:fhd|1080[pi])\b/i, '1080p'], [/\b720p\b/i, '720p'],
  [/\b(?:dolby[ .]?vision|dovi|dv)\b/i, 'Dolby Vision'], [/\bhdr(?:10\+?)?(?![a-z0-9])/i, 'HDR'],
  [/\b(?:hevc|[hx][ .]?265)\b/i, 'HEVC'], [/\bav1\b/i, 'AV1'], [/\b(?:avc|[hx][ .]?264)\b/i, 'H.264'],
  [/\bremux\b/i, 'Remux'], [/\bblu-?ray\b/i, 'Blu-ray'], [/\bweb-?(?:dl|rip)\b/i, 'WEB'],
  [/\batmos\b/i, 'Atmos'], [/\btruehd\b/i, 'TrueHD'], [/\bdts\b/i, 'DTS'], [/\b(?:ddp?|e?ac-?3|dd\+)[ .]?5[ .]1\b|\b5\.1\b/i, '5.1'],
  [/\bnl[ .]?subs?\b/i, 'NL subs'], [/\bmulti\b/i, 'Multi'],
];
export function marksOf(raw) {
  const s = String(raw ?? '').replace(/_/g, ' ');
  return MARKS.filter(([re]) => re.test(s)).map(([, label]) => label);
}

export const normTitle = (tt) => words(tt).join(' ');
