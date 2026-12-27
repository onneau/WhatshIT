// Comparing titles, also when they are written differently (capitals, punctuation, articles). Used for Kodi (checking numbers, see sync.js)
// and for the IPTV provider (looking up titles, see iptv.js).

const ARTICLES = new Set(['the', 'de', 'het', 'een', 'a', 'an']);

// "The Lord of the Rings: The Return" -> ["lord", "of", "rings", "return"] (without articles, in lower case)
export const words = (s) =>
  String(s || '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()
    .split(' ').filter((w) => w && !ARTICLES.has(w));

// All words of a are also in b.
export const subset = (a, b) => a.length > 0 && a.every((w) => b.includes(w));
