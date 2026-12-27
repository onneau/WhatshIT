// Speed test with a big library: 5000 titles, 3 users, over 40,000 watch rows and 90,000 streaming rows. Every read action has to stay well
// under the limit. Run with: node test/perf.js (Earlier a MAX() per title was 1000x too slow. Small test data does not show something like
// that, this test does.)
const LIMIT_MS = 250;
let slowest = 0;
const slow = [];
import { openDb, tx } from '../src/db.js';
import { createQueries } from '../src/queries.js';
import { createCalendar, iso } from '../src/releases.js';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-perf-'));
const db = openDb(dir);
const q = createQueries(db);
const cal = createCalendar(db);
const now = Date.now();
const day = (n) => iso(now + n * 86400000);
tx(db, () => {
  const u = db.prepare('INSERT INTO users(name, writeback, created_at) VALUES(?, 1, ?)');
  const have = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  for (let i = have; i < 3; i++) u.run(`User ${i + 1}`, now);
  const t = db.prepare('INSERT INTO titles(type,tmdb_id,title,year,poster,rating,total_episodes,total_seasons,updated_at) VALUES(?,?,?,?,?,?,?,?,?)');
  const w = db.prepare('INSERT INTO watched(user_id,type,tmdb_id,season,episode,watched_at,source) VALUES(?,?,?,?,?,?,?)');
  const l = db.prepare('INSERT INTO library(type,tmdb_id,source,ext_id,added_at,seen_at) VALUES(?,?,?,?,?,?)');
  const a = db.prepare('INSERT INTO arr(type,tmdb_id,arr_id,monitored,has_file,file_count,episode_count) VALUES(?,?,?,?,?,?,?)');
  const p = db.prepare('INSERT INTO progress(user_id,type,tmdb_id,season,episode,position_ms,duration_ms,updated_at) VALUES(?,?,?,?,?,?,?,?)');
  const rel = db.prepare('INSERT INTO releases(type,tmdb_id,kind,region,season,episode,date) VALUES(?,?,?,?,?,?,?)');
  const pr = db.prepare('INSERT INTO providers(type,tmdb_id,region,kind,provider_id,name,logo,priority) VALUES(?,?,?,?,?,?,?,?)');
  const uids = db.prepare('SELECT id FROM users ORDER BY id').all().map((r) => r.id);
  for (let i = 1; i <= 3500; i++) {
    t.run('movie', i, `Film ${i}`, 1980 + (i % 45), `/p${i}.jpg`, 5 + (i % 5), null, null, now);
    l.run('movie', i, 'plex', String(i), now - i * 1000, now);
    if (i % 2) l.run('movie', i, 'jellyfin', String(i), now, now);
    for (const [k, uid] of uids.entries()) {
      if (i % (3 + k) === 0) w.run(uid, 'movie', i, 0, 0, now - i * 60000, 'plex');
      else if (i % (40 + k) === 1) p.run(uid, 'movie', i, 0, 0, 1000000, 6000000, now - i * 1000);
    }
    if (i % 5 === 0) a.run('movie', i, i, 1, i % 10 ? 1 : 0, 1, 1);
    if (i % 6 === 0) { rel.run('movie', i, 'digital', 'NL', 0, 0, day((i % 120) - 10)); rel.run('movie', i, 'digital', 'US', 0, 0, day((i % 120) - 11)); }
  }
  for (let i = 1; i <= 1500; i++) {
    const id = 100000 + i;
    t.run('tv', id, `Series ${i}`, 1990 + (i % 35), `/s${i}.jpg`, 6, 40, 4, now);
    l.run('tv', id, 'plex', String(id), now, now);
    if (i % 4 === 0) a.run('tv', id, i, 1, 1, 30, 40);
    for (const [k, uid] of uids.entries()) {
      if (i % (2 + k) === 0) for (let e = 1; e <= 25; e++) w.run(uid, 'tv', id, 1 + (e > 12 ? 1 : 0), e > 12 ? e - 12 : e, now - e * 1000, 'plex');
    }
    if (i % 3 === 0) { rel.run('tv', id, 'season', '', 5, 1, day((i % 150) - 5)); rel.run('tv', id, 'episode', '', 5, 2, day((i % 150) - 3)); }
  }
  for (let i = 1; i <= 5000; i++) {
    const type = i <= 3500 ? 'movie' : 'tv';
    const id = i <= 3500 ? i : 100000 + (i - 3500);
    for (const rg of ['NL', 'GB', 'US']) for (let k = 0; k < 6; k++) pr.run(type, id, rg, 'flatrate', 8 + k, `Service ${k}`, `/l${k}.jpg`, k);
  }
});
const time = (name, fn) => {
  const t0 = performance.now();
  const r = fn();
  const ms = performance.now() - t0;
  slowest = Math.max(slowest, ms);
  if (ms > LIMIT_MS) slow.push(name);
  console.log(`${name.padEnd(52)} ${ms.toFixed(1).padStart(7)} ms`);
  return r;
};
const c = (t) => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
console.log(`titles: ${c('titles')}, watch rows: ${c('watched')}, resume points: ${c('progress')}, releases: ${c('releases')}, streaming rows: ${c('providers')}\n`);
const U = 1;
time('library, first page (60)', () => q.listLibrary({ userId: U }));
time('library, filter In progress (movies and series)', () => q.listLibrary({ userId: U, status: 'partial' }));
time('library, filter Watched + series', () => q.listLibrary({ userId: U, status: 'seen', type: 'tv' }));
time('library, searching "Series 12"', () => q.listLibrary({ userId: U, q: 'Series 12' }));
time('library, sorting by title', () => q.listLibrary({ userId: U, sort: 'title' }));
time('library of user 3', () => q.listLibrary({ userId: 3 }));
time('history (40)', () => q.history(U, 40, 0));
time('statistics', () => q.stats(U));
time('status of 1 title', () => q.getState(U, 'tv', 100002));
const from = day(-7), to = day(180);
const r1 = time('calendar "for me", 187 days', () => cal.list({ userId: U, scope: 'mine', from, to }));
const r2 = time('calendar "all", 187 days', () => cal.list({ userId: U, scope: 'all', from, to }));
time('calendar "for me", movies only', () => cal.list({ userId: U, scope: 'mine', from, to, type: 'movie' }));
console.log(`\ncalendar rows: for me ${r1.length}, all ${r2.length}`);

fs.rmSync(dir, { recursive: true, force: true });
if (slow.length) {
  console.error(`\nToo slow (more than ${LIMIT_MS} ms): ${slow.join(', ')}`);
  process.exit(1);
}
console.log(`\nPassed: the slowest action took ${slowest.toFixed(0)} ms (limit ${LIMIT_MS} ms)`);
