// Checks that the current version converts a database of every old version correctly, also when intermediate versions were skipped.
//
//   node test/upgrade.js 3.5.1=839e13e,3.4.0=3b73ca8,2.6.0=cfa9496
//
// Per "name=commit": start that old version from the git history on an empty folder, fill every table with a few rows, then start the
// current version on the same folder. After that the schema has to be exactly that of a fresh database (tables, columns, indexes,
// triggers), the integrity check has to pass, and no data may have disappeared. An update always installs the newest complete version and
// the conversion of the database looks at what is there (not at which version it was last time), so a skipped version does not matter; this
// script shows that. It does not belong to the ordinary test suite: it needs the git history.
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.argv[2]) {
  console.log('Usage: node test/upgrade.js name=commit[,name=commit...]');
  process.exit(2);
}
const versions = (process.argv[2] || '').split(',').filter(Boolean).map((x) => x.split('=')); // name=commit
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(codeDir, dataDir) {
  const port = await freePort();
  const out = [];
  const child = spawn(process.execPath, ['server.js'], { cwd: codeDir, env: { ...process.env, NODE_NO_WARNINGS: '1', PORT: String(port), DATA_DIR: dataDir, SYNC_INTERVAL_MINUTES: '0', DEFAULT_USER: 'Onno' } });
  child.stdout.on('data', (d) => out.push(String(d))); child.stderr.on('data', (d) => out.push(String(d)));
  let ok = false; let exited = false;
  child.on('exit', () => { exited = true; });
  for (let i = 0; i < 150 && !exited; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) { ok = true; break; } } catch {} await sleep(100); }
  let extra = {};
  if (ok) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/session`); extra.session = r.status; } catch {}
  }
  child.kill('SIGTERM');
  await new Promise((r) => { if (exited) r(); else child.on('exit', r); setTimeout(r, 3000); });
  return { ok, log: out.join(''), ...extra };
}

const schema = (file) => {
  const db = new DatabaseSync(file);
  const tables = {};
  for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
    tables[t.name] = db.prepare(`PRAGMA table_info(${t.name})`).all().map((c) => `${c.name}:${(c.type || '').toUpperCase()}:${c.notnull}:${c.dflt_value ?? ''}:${c.pk}`);
  }
  const objs = db.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('index','trigger') AND name NOT LIKE 'sqlite_%'").all().map((r) => `${r.type}:${r.name}`);
  const counts = {};
  for (const t of Object.keys(tables)) counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
  const fk = db.prepare('PRAGMA foreign_key_check').all().length;
  const uv = db.prepare('PRAGMA user_version').get().user_version;
  db.close();
  return { tables, objs, counts, integrity, fk, uv };
};

// Fill every table of the old database with a few rows, so that the conversion has to carry along real data.
function seed(file) {
  const db = new DatabaseSync(file);
  const skip = new Set(['sessions', 'cache', 'sync_log', 'settings']);
  for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((x) => x.name)) {
    if (skip.has(t)) continue;
    const cols = db.prepare(`PRAGMA table_info(${t})`).all();
    if (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n > 0) continue; // something is already there (for example the first user)
    for (let i = 1; i <= 3; i++) {
      const names = []; const vals = [];
      for (const c of cols) {
        if (c.pk && /INT/i.test(c.type) && cols.filter((x) => x.pk).length === 1) continue; // let the number run automatically
        names.push(c.name);
        const ty = (c.type || '').toUpperCase();
        if (c.dflt_value != null && !c.notnull) { vals.push(null); continue; }
        if (/INT|REAL|NUM/.test(ty)) vals.push(i + (c.name === 'user_id' ? 0 : 0));
        else vals.push(`${c.name}${i}`);
      }
      try {
        db.prepare(`INSERT OR IGNORE INTO ${t}(${names.join(',')}) VALUES(${names.map(() => '?').join(',')})`).run(...vals);
      } catch (e) { /* a row that does not fit (keys) we skip */ }
    }
  }
  db.close();
}

// The database file is named after the slug in brand.json (the same name in the old versions from git history).
const slug = (() => { try { return JSON.parse(fs.readFileSync(path.join(repo, 'brand.json'), 'utf8')).slug || 'app'; } catch { return 'app'; } })();
const dbOf = (dir) => path.join(dir, `${slug}.db`);
const results = [];

// A fresh database of the current version, to compare with.
const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-fresh-'));
const fresh = await run(repo, freshDir);
if (!fresh.ok) { console.log('Fresh start failed:\n' + fresh.log); process.exit(1); }
const want = schema(dbOf(freshDir));

for (const [name, sha] of versions) {
  const code = fs.mkdtempSync(path.join(os.tmpdir(), `upgrade-code-${name}-`));
  execFileSync('tar', ['-x', '-C', code], { input: execFileSync('git', ['-C', repo, 'archive', sha], { maxBuffer: 256 * 1024 * 1024 }) });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), `upgrade-data-${name}-`));
  const old = await run(code, data);
  if (!old.ok) { results.push({ name, error: 'old version does not start:\n' + old.log.slice(-400) }); continue; }
  seed(dbOf(data));
  const before = schema(dbOf(data));
  const now = await run(repo, data);
  const after = schema(dbOf(data));
  const problems = [];
  if (!now.ok) problems.push('current version does not start: ' + now.log.slice(-500));
  if (after.integrity !== 'ok') problems.push('integrity_check: ' + after.integrity);
  if (after.fk) problems.push(`foreign_key_check: ${after.fk} errors`);
  for (const [t, cols] of Object.entries(want.tables)) {
    if (!after.tables[t]) { problems.push(`table ${t} is missing`); continue; }
    for (const c of cols) if (!after.tables[t].includes(c)) problems.push(`column ${t}.${c} is missing or differs (now: ${after.tables[t].find((x) => x.split(':')[0] === c.split(':')[0]) || 'none'})`);
  }
  for (const o of want.objs) if (!after.objs.includes(o)) problems.push(`${o} is missing`);
  // Data: every table that used to exist and still exists keeps at least as many rows (watched and watchlist get a user added).
  const lost = [];
  for (const [t, n] of Object.entries(before.counts)) {
    if (after.counts[t] === undefined) { if (!/_v1$/.test(t)) lost.push(`${t} (tabel weg, ${n} rijen)`); continue; }
    // What the server cleans up itself at startup (expired codes, queue to Plex/Jellyfin, old log) does not count as loss.
    if (after.counts[t] < n && !['sessions', 'cache', 'sync_log', 'outbox', 'auth_codes', 'app_log'].includes(t)) lost.push(`${t}: ${n} -> ${after.counts[t]}`);
  }
  if (lost.length) problems.push('rows lost: ' + lost.join(', '));
  if (/error|Error|TypeError|SqliteError|no such/.test(now.log.replace(/image\.tmdb/g, ''))) problems.push('error line in the log: ' + now.log.split('\n').filter((l) => /rror|no such/.test(l)).slice(0, 3).join(' | '));
  results.push({ name, from_user_version: before.uv, to_user_version: after.uv, problems });
}
for (const r of results) console.log(JSON.stringify(r));
process.exit(results.some((r) => r.error || r.problems?.length) ? 1 : 0);
