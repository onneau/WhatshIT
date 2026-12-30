// Checks the translations. The source language is English: every text a person gets to see is written in the code as t('English text')
// (or tn(), tk()) and has a translation in each file of public/locales/ (nl.json for Dutch). Run: node tools/i18n-scan.mjs [--strict] [--list]
//   - a text in the code without a translation in a locale file   -> "missing"
//   - a key in a locale file that is no longer used in the code   -> "unused"
//   - {placeholders} that differ between key and translation, empty translations, keys that are not English
//   - Dutch text in the code that does not go through t()         -> "untranslated" (put // i18n-ignore on the line if that is on purpose)
// --strict exits with an error code when any of the above is found; the export cannot continue with it.
// --list also shows the untranslated lines. --missing-only leaves the untranslated texts out of consideration.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STOP, dutchHits, isSql, looksDutch } from './dutch.mjs';
import { scan } from './i18n-lexer.mjs';
export { STOP, dutchHits, isSql, looksDutch, scan };

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const strict = args.includes('--strict');
const list = args.includes('--list');
const missingOnly = args.includes('--missing-only');
const only = args.filter((a) => !a.startsWith('--'));

const rel = (f) => path.relative(root, f).split(path.sep).join('/');
const sourceFiles = () => {
  const out = [path.join(root, 'server.js'), path.join(root, 'public/app.js'), path.join(root, 'public/tv.js'), path.join(root, 'public/share.js')];
  for (const f of fs.readdirSync(path.join(root, 'src'))) if (f.endsWith('.js')) out.push(path.join(root, 'src', f));
  return out.filter((f) => fs.existsSync(f));
};

const keyPlaceholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

// English text that is written in the code without t(): a sentence with at least two common English words that is not SQL, a selector or
// markup. In any other language it would still show up in English.
const ENGLISH = new Set('the a an and or to of in is are you your for with on not this that it be from at by can will was has have if no as what when how'.split(' '));
const englishHits = (s) => s.replace(/\{\w+\}/g, ' ').toLowerCase().split(/[^a-z']+/).filter((w) => ENGLISH.has(w)).length;
const looksEnglishSentence = (s) => englishHits(s) >= 2 && !isSql(s) && /\s/.test(s.trim()) && !/[<>=[\]{}?|\\_]/.test(s);

// texts in the code
const used = new Map(); // key -> [file:line]
const raw = []; // untranslated Dutch
const dynamicKeys = [];
for (const f of only.length ? only.map((o) => path.resolve(o)) : sourceFiles()) {
  const src = fs.readFileSync(f, 'utf8');
  const lines = src.split('\n');
  for (const s of scan(src)) {
    const where = `${rel(f)}:${s.line}`;
    if (s.marked) {
      if (s.dynamic) dynamicKeys.push(where);
      else used.set(s.value, [...(used.get(s.value) || []), where]);
    } else if (!/i18n-ignore/.test(lines[s.line - 1] || '')) {
      if (isSql(s.value)) continue;
      const parts = s.chunks || [s.value];
      if (parts.some((x) => looksDutch(x) || looksEnglishSentence(x))) raw.push({ where, text: s.value });
    }
  }
}
// {{t:Text}} in index.html and share.html
for (const name of ['index.html', 'share.html']) {
  const indexFile = path.join(root, 'public', name);
  if (!fs.existsSync(indexFile) || only.length) continue;
  const html = fs.readFileSync(indexFile, 'utf8');
  html.split('\n').forEach((l, n) => {
    for (const m of l.matchAll(/\{\{t:((?:[^{}]|\{\w+\})*)\}\}/g)) used.set(m[1], [...(used.get(m[1]) || []), `public/${name}:${n + 1}`]);
    const plain = l.split('<!--').map((x, i) => (i ? x.split('-->').slice(1).join('-->') : x)).join(''); // without comments
    const bare = plain.replace(/\{\{.*?\}\}/g, '').replace(/<[^>]*>/g, (tag) => (tag.match(/(?:aria-label|title|placeholder|alt)="([^"]*)"/g) || []).join(' '));
    if (looksDutch(bare) && !/i18n-ignore/.test(l)) raw.push({ where: `public/${name}:${n + 1}`, text: bare.trim().slice(0, 100) });
  });
}

// translations: every file in public/locales is a language; the keys are the English texts
const problems = [];
const missing = [];
const unused = [];
const locales = {};
const localeDir = path.join(root, 'public/locales');
for (const f of fs.existsSync(localeDir) ? fs.readdirSync(localeDir).filter((x) => /^[a-z]{2}\.json$/.test(x)).sort() : []) {
  const lang = f.slice(0, 2);
  const dict = JSON.parse(fs.readFileSync(path.join(localeDir, f), 'utf8'));
  locales[lang] = dict;
  for (const k of used.keys()) if (typeof dict[k] !== 'string') missing.push(`${lang}: ${k}   [${used.get(k)[0]}]`);
  if (!only.length) for (const k of Object.keys(dict)) if (!used.has(k)) unused.push(`${lang}: ${k}`);
  for (const [k, v] of Object.entries(dict)) {
    if (typeof v !== 'string' || !v.trim()) problems.push(`${lang}: empty translation: ${k}`);
    else if (keyPlaceholders(k) !== keyPlaceholders(v)) problems.push(`${lang}: different {placeholders}: "${k}" -> "${v}"`);
  }
}
// The keys are English; one that reads as Dutch was probably written in the wrong language.
for (const k of used.keys()) if (dutchHits(k) >= 2 && dutchHits(k) > englishHits(k)) problems.push(`the key looks Dutch: "${k}"   [${used.get(k)[0]}]`);

if (args.includes('--missing-json')) {
  console.log(JSON.stringify(missing, null, 1));
  process.exit(0);
}

const show = (title, items, max = 25) => {
  if (!items.length) return;
  console.log(`\n${title} (${items.length})`);
  for (const it of items.slice(0, list ? items.length : max)) console.log('  ' + it);
  if (!list && items.length > max) console.log(`  … ${items.length - max} more (see --list)`);
};
// Android app: the Java code contains no text for the user, only codes ("@no_player"). The text is in app.js (APP_MSG) and, for the
// screen before the connection, in assets/setup.html (TEXT).
const androidProblems = [];
{
  const dir = path.join(root, 'android/app/src/main/java');
  const javaFiles = [];
  const walkDir = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) { const f = path.join(d, e.name); if (e.isDirectory()) walkDir(f); else if (f.endsWith('.java')) javaFiles.push(f); } };
  walkDir(dir);
  const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  const tableAt = appJs.indexOf('const APP_MSG = {');
  const table = tableAt < 0 ? '' : appJs.slice(tableAt, appJs.indexOf('\n  };', tableAt));
  const known = new Set([...table.matchAll(/^\s+([a-z_]+): \(/gm)].map((m) => m[1]));
  const setupSrc = fs.existsSync(path.join(root, 'android/app/src/main/assets/setup.html')) ? fs.readFileSync(path.join(root, 'android/app/src/main/assets/setup.html'), 'utf8') : '';
  const setupCodes = new Set([...setupSrc.matchAll(/^\s+([a-z_]+): '/gm)].map((m) => m[1]));
  for (const f of javaFiles) {
    for (const x of scan(fs.readFileSync(f, 'utf8'))) {
      const code = /^(?:error:)?@([a-z_]+)(?:\||$)/.exec(x.value);
      if (code) {
        const where = `${path.relative(root, f)}:${x.line}`;
        if (!known.has(code[1]) && !(setupCodes.has(code[1]))) androidProblems.push(`${where}: the code @${code[1]} is not in APP_MSG (public/app.js) or in setup.html`);
      } else if (looksDutch(x.value)) androidProblems.push(`${path.relative(root, f)}:${x.line}: text in Java: ${JSON.stringify(x.value).slice(0, 80)}`);
    }
  }
  for (const code of setupCodes) if (!setupSrc.includes(`${code}:`)) androidProblems.push(`setup.html: ${code} is missing`);
  for (const l of ['nl', 'en']) {
    const block = new RegExp(`${l}: \\{([\\s\\S]*?)\\n      \\}`).exec(setupSrc);
    const keys = block ? [...block[1].matchAll(/^\s+([a-z_]+): /gm)].map((m) => m[1]) : [];
    if (l === 'nl') setupCodes.nl = keys;
    else if (setupCodes.nl && keys.join() !== setupCodes.nl.join()) androidProblems.push('setup.html: nl and en do not have the same texts');
  }
}

console.log(`${used.size} texts through t(), ${Object.keys(locales).length} languages (${Object.keys(locales).join(', ') || 'none'}), ${raw.length} Dutch texts outside t().`);
show('missing from a locale file', missing);
show('unused in a locale file', unused);
show('problems in the locale files', problems);
show('dynamic key (use {name} instead of concatenating)', dynamicKeys);
show('Android', androidProblems);
show('untranslated in the code', raw.map((r) => `${r.where}  ${JSON.stringify(r.text).slice(0, 90)}`));
const bad = missing.length + unused.length + problems.length + dynamicKeys.length + androidProblems.length + (missingOnly ? 0 : raw.length);
if (strict && bad) {
  console.error(`\n${bad} points to fix.`);
  process.exit(1);
}
