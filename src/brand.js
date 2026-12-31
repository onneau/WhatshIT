// Name and language of this edition. Every edition runs the same code; only brand.json differs.
// Environment variables come first: APP_NAME and LANGUAGE.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let file = {};
try {
  file = JSON.parse(fs.readFileSync(path.join(root, 'brand.json'), 'utf8'));
} catch { /* without brand.json the defaults below apply */ }

const env = process.env;
const pick = (v, d) => (typeof v === 'string' && v.trim() ? v.trim() : d);
const word = Array.isArray(file.wordmark) && file.wordmark.length === 2 ? file.wordmark.map(String) : null;

// LANGUAGE is also a gettext variable of the shell (for example "en_US:en"). Only a plain language code (nl, en, nl-NL) counts.
const envLang = /^[A-Za-z]{2}([-_][A-Za-z]{2})?$/.test((env.LANGUAGE || '').trim()) ? env.LANGUAGE : '';
const name = pick(env.APP_NAME, pick(file.name, 'App'));
// The wordmark belongs to the name: whoever changes APP_NAME without changing brand.json gets the new name as the wordmark.
const wordmark = word && word.join('').toLowerCase() === name.toLowerCase() ? word : [name, ''];

const brand = {
  name,
  // Technical names that depend on the edition: database file, cookies, installation folder.
  slug: pick(file.slug, 'app'),
  cookiePrefix: pick(file.cookiePrefix, 'app'),
  // The wordmark in the header: two parts, the second in the accent colour (the second may be empty).
  wordmark,
  language: pick(envLang, pick(file.language, 'en')).toLowerCase().split(/[-_]/)[0],
  repo: pick(file.repo, ''),
  // Who keeps the calendar of the whole house when an older installation is updated (names of users). Administrators always do.
  houseCalendar: Array.isArray(file.houseCalendar) ? file.houseCalendar.map(String) : [],
};
export default brand;
