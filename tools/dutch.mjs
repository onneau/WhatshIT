// Recognises Dutch text. Shared by the translation scanner (tools/i18n-scan.mjs) and the export (tools/export-whatshit.mjs).
export const STOP = new Set('de het een en van voor met op te zijn wordt naar bij als ook dit die deze geen kan maar niet je jouw jij wat waar nog dan om uit aan er over door ik ze hij zij heeft hebben worden wel nu zo kun kunt moet mag staat staan zie zet geef maak kies vul'.split(' '));
// How many Dutch stopwords (de, het, een, ...) does it contain? For English texts we only count from two.
export const dutchHits = (s) => s.replace(/\{\w+\}/g, ' ').toLowerCase().split(/[^a-zà-ÿ']+/).filter((w) => STOP.has(w)).length;
// SQL (possibly with comment lines before it) is not text for the user
export const isSql = (s) => /^\s*(--[^\n]*\n\s*)*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|PRAGMA|WITH|BEGIN|COMMIT)\b/.test(s);
export function looksDutch(s) {
  if (!/[a-zA-Z]{3}/.test(s)) return false;
  if (isSql(s)) return false;
  const words = s.toLowerCase().split(/[^a-zà-ÿ']+/).filter(Boolean);
  const hits = words.filter((w) => STOP.has(w)).length;
  return (hits >= 1 && words.length >= 2) || (/[ëïéèüö]/.test(s) && words.length >= 1);
}


// Stricter for documents: a line without a stopword also counts as Dutch when it contains a word that occurs in the Dutch translations
// (public/locales/nl.json) but in none of the English keys, or when it is a heading that contains such a word.
let dutchOnly = null;
export function dutchVocabulary(nlJson) {
  const words = (x) => x.replace(/\{\w+\}/g, ' ').toLowerCase().split(/[^a-zà-ÿ]+/).filter((w) => w.length >= 5);
  const nl = new Set();
  const eng = new Set();
  for (const [k, v] of Object.entries(nlJson)) { words(k).forEach((w) => eng.add(w)); words(String(v)).forEach((w) => nl.add(w)); }
  // The brand name is not a Dutch word: the export replaces it itself.
  dutchOnly = new Set([...nl].filter((w) => !eng.has(w) && !/^kijklijst/.test(w)));
  return dutchOnly;
}
export function looksDutchStrict(s) {
  if (looksDutch(s)) return true;
  if (!dutchOnly) return false;
  return s.toLowerCase().split(/[^a-zà-ÿ]+/).some((w) => dutchOnly.has(w));
}
