// Translating. The key is the English text itself: t('Nothing requested'). English is the source language and returns the text as it is;
// another language looks the text up in public/locales/<language>.json (Dutch: nl.json) and falls back to English when a translation is missing.
// Parts that change are written as {name}: t('Added to {name}', { name }). {app} is always the name of this edition.
// The language applies to the whole server (LANGUAGE in .env or brand.json). public/i18n.js does the same in the browser; a test checks
// that both give the same answers.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import brand from './brand.js';

export const SOURCE_LANGUAGE = 'en';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'locales');

export function languages() {
  let found = [];
  try {
    found = fs.readdirSync(dir).filter((f) => /^[a-z]{2}\.json$/.test(f)).map((f) => f.slice(0, 2));
  } catch { /* no translations present */ }
  return [SOURCE_LANGUAGE, ...found.filter((l) => l !== SOURCE_LANGUAGE)];
}

let lang = SOURCE_LANGUAGE;
let dict = {};
const missing = new Set();

export function setLanguage(next) {
  const want = String(next || SOURCE_LANGUAGE).toLowerCase().split(/[-_]/)[0];
  lang = languages().includes(want) ? want : SOURCE_LANGUAGE;
  dict = {};
  if (lang !== SOURCE_LANGUAGE) {
    try {
      dict = JSON.parse(fs.readFileSync(path.join(dir, `${lang}.json`), 'utf8'));
    } catch {
      lang = SOURCE_LANGUAGE;
    }
  }
  missing.clear();
}
setLanguage(brand.language);

export const language = () => lang;

// Dates and numbers follow the language (public/i18n.js makes the same agreement in the browser).
const LOCALES = { nl: 'nl-NL', en: 'en-GB' };
export const locale = () => LOCALES[lang] || lang;
export const fmtNum = (x, fraction) => Number(x).toLocaleString(locale(), fraction == null ? undefined : { minimumFractionDigits: fraction, maximumFractionDigits: fraction });
export const dictionary = () => dict;
export const missingKeys = () => [...missing];

const fill = (s, p) => s.replace(/\{(\w+)\}/g, (m, k) => (p && Object.hasOwn(p, k) ? String(p[k]) : k === 'app' ? brand.name : m));

export function t(key, params) {
  let s = dict[key];
  if (typeof s !== 'string') {
    s = key;
    if (lang !== SOURCE_LANGUAGE) missing.add(key);
  }
  return fill(s, params);
}

// Singular or plural: both forms are a key of their own. {n} is the number.
export const tn = (n, one, many, params) => t(n === 1 ? one : many, { n, ...params });

// For a text that is only marked to be translated later (for example in a fixed list at the top of a file).
export const tk = (key) => key;

// index.html is a template: {{app}}, {{lang}}, {{wordmark}} and {{t:Text}} are filled in here.
export function renderPage(html) {
  const [a, b] = brand.wordmark;
  return html.replace(/\{\{(app|lang|wordmark)\}\}|\{\{t:((?:[^{}]|\{\w+\})*)\}\}/g, (m, name, text) => {
    if (text !== undefined) return t(text);
    if (name === 'app') return brand.name;
    if (name === 'lang') return lang;
    return b ? `${a}<b>${b}</b>` : a;
  });
}
