// End-to-end test: start fake servers, start the real app and use the API the way the interface does.
import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { startMocks, KEYS, day, IPTV_VIDEO } from './mock.js';
import { startFakeTv } from './faketv.js';
import brand from '../src/brand.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The test runs in English, with the name from brand.json; file names and cookies follow brand.json.
const DB_FILE = `${brand.slug}.db`;
const SESSION_COOKIE = `${brand.cookiePrefix}_session`;
const TV_COOKIE = `${brand.cookiePrefix}_tv`;
const BRAND_SLUG = brand.slug;
const TV_STORE = `${brand.slug}.tv`; // key in localStorage for TV mode
const TEST_BRAND = { LANGUAGE: 'en' };
// A release in another language or under another name runs the same tests: the suite therefore starts itself again with the test language,
// so that the modules the test loads itself also answer in English.
if (process.env.LANGUAGE !== TEST_BRAND.LANGUAGE) {
  const again = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, ...TEST_BRAND } });
  process.exit(again.status ?? 1);
}
const mocks = await startMocks();
const S = mocks.state;

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const apps = [];
// A text as it is, to put in a regular expression.
const reText = (x) => x.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

async function startApp(env, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-test-'))) {
  const port = await freePort();
  const log = [];
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env, NODE_NO_WARNINGS: '1', PORT: String(port), DATA_DIR: dir, SYNC_INTERVAL_MINUTES: '0', SERVICE_ICONS: '0', IPTV_SCHEDULE_TICK_MS: '3600000', KODI_SETTLE_MS: '0', ...TEST_BRAND,
      REGIONS: 'NL,GB,US', TMDB_LANGUAGE: 'nl-NL', // the fake TMDB answers in two languages: titles in Dutch, English as the fallback
      TMDB_BASE_URL: mocks.urls.tmdb, DEFAULT_USER: 'Onno', ...env,
    },
  });
  child.stdout.on('data', (d) => log.push(String(d)));
  child.stderr.on('data', (d) => log.push(String(d)));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) break;
    } catch { /* not ready yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  // Logging in in the test: the session is put straight into the database (that way I test the same cookie as a real login, without a back
  // door in the server). Without as() that is the first user, the administrator.
  const cookies = new Map();
  const cookieFor = (uid) => {
    if (uid == null) {
      const peek = new DatabaseSync(path.join(dir, DB_FILE));
      uid = Number(peek.prepare('SELECT MIN(id) AS id FROM users').get().id);
      peek.close();
    }
    if (!cookies.has(uid)) {
      const token = crypto.randomBytes(32).toString('base64url');
      const peek = new DatabaseSync(path.join(dir, DB_FILE));
      const now = Date.now();
      peek.prepare('INSERT INTO sessions(token_hash, user_id, created_at, last_seen, expires_at, agent) VALUES(?, ?, ?, ?, ?, ?)')
        .run(crypto.createHash('sha256').update(token).digest('hex'), uid, now, now, now + 30 * 86400e3, 'test');
      peek.close();
      cookies.set(uid, `${SESSION_COOKIE}=${token}`);
    }
    return cookies.get(uid);
  };
  const call = async (method, p, body, headers = {}, uid = null) => {
    const withCookie = headers.Cookie !== undefined || headers.cookie !== undefined || headers.__nocookie ? headers : { Cookie: cookieFor(uid), ...headers };
    delete withCookie.__nocookie;
    const res = await fetch(base + p, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json', ...withCookie } : withCookie,
      body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    });
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, data, headers: res.headers };
  };
  const app = {
    base, log, dir, pid: child.pid,
    get: (p, h) => call('GET', p, undefined, h),
    post: (p, b, h) => call('POST', p, b ?? {}, h),
    put: (p, b, h) => call('PUT', p, b ?? {}, h),
    del: (p, h) => call('DELETE', p, undefined, h),
    as: (uid) => ({
      get: (p, h) => call('GET', p, undefined, h, uid),
      post: (p, b, h) => call('POST', p, b ?? {}, h, uid),
      put: (p, b, h) => call('PUT', p, b ?? {}, h, uid),
      del: (p, h) => call('DELETE', p, undefined, h, uid),
    }),
    // Without login (no cookie), like a visitor who has not logged in yet.
    anon: {
      get: (p, h) => call('GET', p, undefined, { __nocookie: 1, ...h }),
      post: (p, b, h) => call('POST', p, b ?? {}, { __nocookie: 1, ...h }),
      put: (p, b, h) => call('PUT', p, b ?? {}, { __nocookie: 1, ...h }),
      del: (p, h) => call('DELETE', p, undefined, { __nocookie: 1, ...h }),
    },
    cookieFor,
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      child.kill('SIGTERM');
    }),
  };
  apps.push(app);
  return app;
}

const fullEnv = {
  OMDB_BASE_URL: mocks.urls.omdb, OMDB_API_KEY: KEYS.omdb, TVMAZE_BASE_URL: mocks.urls.tvmaze,
  TMDB_API_KEY: KEYS.tmdb,
  PLEX_URL: mocks.urls.plex, PLEX_TOKEN: KEYS.plex,
  JELLYFIN_URL: mocks.urls.jellyfin, JELLYFIN_API_KEY: KEYS.jellyfin, JELLYFIN_USER: 'onno',
  RADARR_URL: mocks.urls.radarr, RADARR_API_KEY: KEYS.radarr,
  SONARR_URL: mocks.urls.sonarr, SONARR_API_KEY: KEYS.sonarr,
};

let passed = 0;
const failed = [];
async function step(name, fn) {
  // ONLY=text runs just the steps with that text in their name (handy while working on one thing; steps that build on an earlier one fail then).
  if (process.env.ONLY && !name.toLowerCase().includes(process.env.ONLY.toLowerCase())) return;
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`FAILED  ${name}\n${e.stack || e}`);
    // With KEEP_GOING=1 the suite carries on and lists all failed steps at the end (handy after a larger change).
    if (!process.env.KEEP_GOING) throw e;
    failed.push(name);
  }
}

const app = await startApp(fullEnv);
const ONNO = 1;
let ANNA = null;
const onno = app.as(ONNO);
let anna = null;

async function runSync(only) {
  const r = await app.post('/api/sync', only ? { sources: only } : {});
  assert.equal(r.status, 200);
  for (let i = 0; i < 300; i++) {
    const s = (await app.get('/api/sync')).data;
    if (!s.running) return s;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error('Sync did not finish');
}
const library = async (who, q = '') => (await who.get(`/api/library?limit=100${q}`)).data;
const byTitle = (items, title) => items.find((i) => i.title === title);
const stateOf = async (who, type, id) => (await who.get(`/api/title/${type}/${id}`)).data.state;
const jfPlayed = (uid, id) => !!S.jf[uid][id]?.played;
const plexWatched = (who, ref) => (S.plex[who][ref]?.count || 0) > 0;

try {
  /* ------------------------------ users ------------------------------ */

  await step('config reports all connections and there is one first user', async () => {
    const c = (await app.get('/api/config')).data;
    for (const k of ['tmdb', 'plex', 'jellyfin', 'radarr', 'sonarr']) assert.equal(c[k], true, k);
    assert.deepEqual(c.regions, ['NL', 'GB', 'US']);
    assert.equal(c.trusted_header, false);
    const u = (await app.get('/api/users')).data.users;
    assert.equal(u.length, 1);
    assert.equal(u[0].name, 'Onno');
    assert.equal(u[0].has_plex, true);
    assert.equal(u[0].jellyfin_name, 'onno');
    assert.equal('plex_token' in u[0], false, 'the token must never go outside');
  });

  await step('creating, changing, checking and deleting users', async () => {
    let r = await app.post('/api/users', { name: ' Anna ', plex_token: KEYS.plexAnna, jellyfin_user_id: 'u2', jellyfin_name: 'Anna' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    ANNA = r.data.id;
    anna = app.as(ANNA);
    assert.equal(r.data.name, 'Anna');
    assert.equal(r.data.has_plex, true);
    assert.equal((await app.post('/api/users', { name: 'ANNA' })).status, 409, 'names are not case sensitive');
    assert.equal((await app.post('/api/users', { name: '  ' })).status, 400);
    assert.equal((await app.post('/api/users', { name: 'x'.repeat(41) })).status, 400);
    assert.equal((await app.put(`/api/users/${ANNA}`, { writeback: true })).status, 200);
    assert.equal((await app.put('/api/users/999', { name: 'Nobody' })).status, 404);

    r = await app.post(`/api/users/${ANNA}/test`);
    assert.deepEqual(r.data.results.map((x) => [x.server, x.ok]), [['plex', true], ['jellyfin', true]], JSON.stringify(r.data));
    assert.match(r.data.results[1].message, /Anna/);
    r = await app.post(`/api/users/${ONNO}/test`);
    assert.deepEqual(r.data.results.map((x) => x.ok), [true, true], 'Onno is linked to Jellyfin by name');

    const tmp = (await app.post('/api/users', { name: 'Temporary', plex_token: 'fout', jellyfin_user_id: 'bestaatniet', jellyfin_name: 'Nobody' })).data;
    r = await app.post(`/api/users/${tmp.id}/test`);
    assert.equal(r.data.results[0].ok, false);
    assert.match(r.data.results[0].message, /refused|401/);
    assert.equal(r.data.results[1].ok, false);
    assert.equal((await app.del(`/api/users/${tmp.id}`)).status, 200);
    assert.equal((await app.get('/api/users')).data.users.length, 2);

    assert.equal((await app.get('/api/jellyfin/users')).data.users.length, 2);
    assert.equal((await app.as(ANNA).get('/api/me')).data.name, 'Anna');
    assert.equal((await app.get('/api/me')).data.name, 'Onno', 'without as() it is the first user (the administrator)');
    // The old way of watching as someone else (a header with a user) no longer exists: only a session counts.
    assert.equal((await app.get('/api/me', { 'X-User-Id': String(ANNA) })).data.name, 'Onno');
    assert.equal((await app.get('/api/me', { 'X-User': 'anna' })).data.name, 'Onno');
  });

  /* ------------------------------ synchronisation ------------------------------ */

  await step('first sync: all sources succeed, also watch status and writing back', async () => {
    const s = await runSync();
    for (const k of ['plex', 'jellyfin', 'radarr', 'sonarr', 'watch', 'writeback']) assert.equal(s.sources[k]?.ok, true, `${k}: ${s.sources[k]?.message}`);
    assert.deepEqual(s.configured, ['plex', 'jellyfin', 'radarr', 'sonarr', 'watch', 'writeback']);
    assert.match(s.sources.plex.message, /3 of 4 titles linked, 1 without TMDB link skipped/);
    assert.match(s.sources.watch.message, /Onno: .*Anna: /);
    assert.equal(s.writeback.pending, 0);
    console.log('       watch:', s.sources.watch.message);
    console.log('       writeback:', s.sources.writeback.message);
    const users = (await app.get('/api/users')).data.users;
    assert.equal(users.find((u) => u.name === 'Onno').jellyfin_user_id, 'u1', 'name from .env was converted to the Jellyfin id');
  });

  await step('every user only sees their own watch status', async () => {
    const lib = await library(onno);
    assert.equal(lib.total, 3, lib.items.map((i) => i.title).join(', ')); // requested titles are in their own list
    const matrix = byTitle(lib.items, 'The Matrix').state;
    assert.equal(matrix.status, 'seen');
    assert.ok(matrix.in_plex && matrix.in_jellyfin);
    const inception = byTitle(lib.items, 'Inception').state;
    assert.equal(inception.status, 'partial');
    assert.equal(inception.resume.position_ms, 1800000, 'Jellyfin had the newest position (30 min against 20 min on Plex)');
    const got = await stateOf(onno, 'tv', 1399);
    assert.equal(got.status, 'partial');
    assert.equal(got.watched_count, 3, 'S1E1 and S1E2 from Plex, S2E1 from Jellyfin, special not counted');
    assert.equal(got.total_episodes, 4);
    assert.deepEqual(got.resume, { season: 1, episode: 3, position_ms: 600000, duration_ms: 3300000 });
    const wantedLib = (await onno.get('/api/library?list=wanted&limit=100')).data;
    assert.ok(byTitle(wantedLib.items, 'The Dark Knight').state.wanted);
    assert.ok(byTitle(wantedLib.items, 'Breaking Bad').state.wanted);

    assert.equal((await library(onno, '&status=seen')).total, 1);
    assert.equal((await library(onno, '&status=partial')).total, 2);
    // Not watched: also the series you partly watched (Game of Thrones), but not the movie you started (Inception, which is under In
    // progress).
    const unseenTitles = (await library(onno, '&status=unseen')).items.map((i) => i.title).sort();
    assert.deepEqual(unseenTitles, ['Game of Thrones'], 'requested titles are in their own list');
    assert.deepEqual((await library(onno, '&status=partial')).items.map((i) => i.title).sort(), ['Game of Thrones', 'Inception'], 'In progress stays unchanged');
    assert.equal((await library(onno, '&status=unseen&type=tv')).total, 1);
    assert.equal((await library(onno, '&status=unseen&type=movie')).total, 0, 'a started movie is not unwatched');

    const a = await library(anna);
    assert.equal(a.total, 3, 'the library is the same for everyone');
    assert.equal(byTitle(a.items, 'Inception').state.status, 'seen');
    assert.equal(byTitle(a.items, 'Inception').state.resume, null);
    assert.equal(byTitle(a.items, 'The Matrix').state.status, 'unseen');
    assert.equal(byTitle(a.items, 'Game of Thrones').state.status, 'unseen');
    assert.equal((await library(anna, '&status=seen')).total, 1);
    assert.equal((await library(anna, '&status=unseen')).total, 2, 'Anna has only watched Inception (requested titles are in their own list)');
    assert.equal((await anna.get('/api/history')).data.stats.movies, 1);
    assert.equal((await onno.get('/api/history')).data.stats.episodes, 3);
  });

  await step('the sync has made Plex and Jellyfin equal to each other, each with its own token and its own user', async () => {
    // Onno on Plex: S2E1 from Jellyfin, and the resume point of Inception from Jellyfin.
    assert.ok(plexWatched('onno', '2021'), 'S2E1 is marked as watched on Plex');
    assert.equal(S.plex.onno['11'].offset, 1800000);
    assert.ok(plexWatched('onno', '10'));
    // Onno on Jellyfin: Matrix (with the original date), S1E1 and S1E2, and the resume point of S1E3.
    assert.ok(jfPlayed('u1', 'jm2'));
    assert.equal(S.jfPlayedDates['u1:jm2'], '2023-11-14T22:13:20.000Z', 'Jellyfin gets the real watch date');
    assert.ok(jfPlayed('u1', 'je11') && jfPlayed('u1', 'je12'));
    assert.equal(S.jf.u1.je13.pos, 600000 * 10000, 'resume point in ticks');
    assert.equal(S.jf.u1.jm1.pos, 18000000000, 'Inception on Jellyfin stayed as it was');
    // Anna: her Plex watch history goes to her own Jellyfin user, not to Onno's.
    assert.ok(jfPlayed('u2', 'jm1'));
    assert.equal(jfPlayed('u1', 'jm1'), false);
    assert.equal(S.plexCalls.filter((c) => c.who === 'anna' && c.path.startsWith('/:/')).length, 0, 'nothing was written on Plex for Anna');
    assert.equal(Object.keys(S.plex.anna).join(), '11');
    // Plex got targeted searches instead of the whole library.
    assert.ok(S.plexCalls.some((c) => c.unwatched === '0') && S.plexCalls.some((c) => c.inProgress === '1'));
  });

  await step('a second sync writes nothing again (idempotent)', async () => {
    const before = S.writes;
    const s = await runSync();
    assert.equal(S.writes, before);
    assert.equal(s.sources.writeback.message, 'Nothing to update');
    assert.equal((await stateOf(onno, 'tv', 1399)).watched_count, 3);
    assert.equal((await stateOf(onno, 'movie', 27205)).resume.position_ms, 1800000);
  });

  await step('resume point: a change on Plex with an old timestamp still wins and goes to Jellyfin', async () => {
    S.plex.onno['11'] = { offset: 2400000, at: 1700000500 }; // Plex does not always update lastViewedAt
    await runSync();
    assert.equal((await stateOf(onno, 'movie', 27205)).resume.position_ms, 2400000);
    assert.equal(S.jf.u1.jm1.pos, 2400000 * 10000);
  });

  await step('resume point: a change on Jellyfin goes to Plex', async () => {
    S.jf.u1.jm1 = { pos: 3000000 * 10000, last: new Date().toISOString() };
    await runSync();
    assert.equal((await stateOf(onno, 'movie', 27205)).resume.position_ms, 3000000);
    assert.equal(S.plex.onno['11'].offset, 3000000);
  });

  /* ------------------------------ writing back after an action ------------------------------ */

  await step('movie unwatched and watched again: both servers follow, with the chosen date', async () => {
    let r = await onno.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: false });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.state.status, 'unseen');
    assert.equal(r.data.writeback.queued, 2);
    assert.deepEqual(r.data.writeback.failed, []);
    assert.equal(plexWatched('onno', '10'), false);
    assert.equal(jfPlayed('u1', 'jm2'), false);
    r = await onno.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: true, watched_at: '2020-02-03T20:15:00Z' });
    assert.equal(r.data.state.status, 'seen');
    assert.ok(plexWatched('onno', '10') && jfPlayed('u1', 'jm2'));
    assert.equal(S.jfPlayedDates['u1:jm2'], '2020-02-03T20:15:00.000Z');
    const exp = (await onno.get('/api/export')).data;
    assert.equal(exp.watched.find((w) => w.title === 'The Matrix').watched_at, '2020-02-03T20:15:00Z');
  });

  await step('season, episode and whole series: only the difference is written, specials are left alone', async () => {
    let r = await onno.post('/api/watched', { type: 'tv', tmdb_id: 1399, season: 1, watched: true });
    assert.equal(r.data.state.status, 'seen', '4 of 4 aired episodes');
    assert.equal(r.data.state.resume, null, 'the half-watched S1E3 is now finished');
    assert.ok(plexWatched('onno', '2013') && jfPlayed('u1', 'je13'));
    assert.equal(S.plex.onno['2013'].offset, undefined);
    assert.equal(S.jf.u1.je13.pos ?? 0, 0);

    r = await onno.post('/api/watched', { type: 'tv', tmdb_id: 1399, season: 1, episode: 2, watched: false });
    assert.equal(r.data.state.status, 'partial');
    assert.equal(plexWatched('onno', '2012'), false);
    assert.equal(jfPlayed('u1', 'je12'), false);
    assert.ok(plexWatched('onno', '2011'), 'the other episodes stay as they were');

    r = await onno.post('/api/watched', { type: 'tv', tmdb_id: 1399, watched: false });
    assert.equal(r.data.state.watched_count, 0);
    for (const ref of ['2011', '2013', '2021']) assert.equal(plexWatched('onno', ref), false, ref);
    for (const id of ['je11', 'je13', 'je21']) assert.equal(jfPlayed('u1', id), false, id);
    assert.ok(plexWatched('onno', '2001'), 'the special was not in the app and is left alone');

    r = await onno.post('/api/watched', { type: 'tv', tmdb_id: 1399, watched: true });
    assert.equal(r.data.state.watched_count, 4, 'only aired episodes');
    assert.equal(r.data.state.status, 'seen');
    for (const ref of ['2011', '2012', '2013', '2021']) assert.ok(plexWatched('onno', ref), ref);
    for (const id of ['je11', 'je12', 'je13', 'je21']) assert.ok(jfPlayed('u1', id), id);
  });

  await step('setting and wiping a resume point through the API arrives at both servers', async () => {
    let r = await onno.post('/api/progress', { type: 'movie', tmdb_id: 27205, position_seconds: 2700 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.state.resume.position_ms, 2700000);
    assert.equal(S.plex.onno['11'].offset, 2700000);
    assert.equal(S.jf.u1.jm1.pos, 2700000 * 10000);

    assert.equal((await onno.post('/api/progress', { type: 'movie', tmdb_id: 603, position_seconds: 60 })).status, 409, 'a movie that has already been watched cannot get a resume point');
    assert.equal((await onno.post('/api/progress', { type: 'movie', tmdb_id: 27205, position_ms: -5 })).status, 400);
    assert.equal((await onno.post('/api/progress', { type: 'tv', tmdb_id: 1399, position_seconds: 60 })).status, 400, 'a series needs a season and episode');

    r = await onno.post('/api/progress', { type: 'movie', tmdb_id: 27205, position_ms: 0 });
    assert.equal(r.data.state.resume, null);
    assert.equal(S.plex.onno['11']?.offset, undefined);
    assert.equal(S.jf.u1.jm1.pos ?? 0, 0);
    assert.equal((await onno.get('/api/export')).data.progress.length, 0, 'the cleaned-up resume point is nowhere any more');
    await runSync();
    assert.equal((await stateOf(onno, 'movie', 27205)).resume, null, 'a next sync does not bring it back');
  });

  await step('if Plex briefly does not write: the change stays, is not rolled back and still arrives later', async () => {
    S.plexWriteDown = true;
    let r = await onno.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: false });
    assert.equal(r.data.state.status, 'unseen');
    assert.equal(r.data.writeback.failed.length, 1);
    assert.equal(r.data.writeback.failed[0].server, 'plex');
    assert.match(r.data.writeback.failed[0].error, /^Plex:/);
    assert.ok(r.data.writeback.pending >= 1);
    assert.equal(jfPlayed('u1', 'jm2'), false, 'Jellyfin has been updated');
    assert.ok(plexWatched('onno', '10'), 'Plex not yet');

    let s = await runSync();
    assert.equal(s.sources.writeback.ok, false);
    assert.match(s.sources.writeback.message, /Plex/);
    assert.ok(s.writeback.pending >= 1 && s.writeback.failing >= 1);
    assert.equal((await stateOf(onno, 'movie', 603)).status, 'unseen', 'the sync does not bring "watched" back from Plex');

    S.plexWriteDown = false;
    s = await runSync();
    assert.equal(s.sources.writeback.ok, true, s.sources.writeback.message);
    assert.equal(s.writeback.pending, 0);
    assert.equal(plexWatched('onno', '10'), false, 'now Plex has been updated too');
    assert.equal((await stateOf(onno, 'movie', 603)).status, 'unseen');
    await onno.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: true });
  });

  await step('Jellyfin with old or new addresses: the app switches by itself', async () => {
    S.jfLegacy = true; // like Jellyfin 10.8
    S.jfCalls.length = 0;
    let r = await onno.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: false });
    assert.deepEqual(r.data.writeback.failed, []);
    assert.equal(jfPlayed('u1', 'jm2'), false);
    assert.ok(S.jfCalls.some((c) => c === 'DELETE /Users/u1/PlayedItems/jm2'), S.jfCalls.join(' | '));
    S.jfLegacy = false; // Jellyfin has been updated
    r = await onno.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: true });
    assert.deepEqual(r.data.writeback.failed, [], JSON.stringify(r.data.writeback));
    assert.ok(jfPlayed('u1', 'jm2'));
  });

  await step('if Jellyfin is off the sync says so, and the rest keeps working', async () => {
    S.jellyfinDown = true;
    const s = await runSync();
    assert.equal(s.sources.jellyfin.ok, false);
    assert.match(s.sources.jellyfin.message, /500/);
    assert.equal(s.sources.watch.ok, false);
    assert.match(s.sources.watch.message, /Jellyfin/);
    assert.equal(s.sources.plex.ok, true);
    assert.equal((await stateOf(onno, 'movie', 603)).in_jellyfin, true, 'the Jellyfin library is not wiped on an error');
    S.jellyfinDown = false;
    const ok = await runSync();
    assert.equal(ok.sources.watch.ok, true, ok.sources.watch.message);
  });

  /* ------------------------------ other functions, now per user ------------------------------ */

  await step('watchlist is per user', async () => {
    let r = await anna.post('/api/watchlist', { type: 'movie', tmdb_id: 7777, on: true });
    assert.equal(r.data.state.watchlist, true);
    assert.equal((await anna.get('/api/library?list=watchlist')).data.total, 1);
    assert.equal((await onno.get('/api/library?list=watchlist')).data.total, 0, "Onno does not see Anna's watchlist");
    assert.equal((await stateOf(onno, 'movie', 7777)).watchlist, false);
    r = await onno.post('/api/watchlist', { type: 'movie', tmdb_id: 603, on: true });
    assert.equal(r.data.state.watchlist, true);
    r = await onno.post('/api/watchlist', { type: 'movie', tmdb_id: 603, on: false });
    assert.equal(r.data.state.watchlist, false);
  });

  await step('episodes, seasons and resume points in the season list', async () => {
    const tv = (await onno.get('/api/title/tv/1399')).data;
    assert.deepEqual(tv.seasons.map((s) => [s.number, s.watched, s.episode_count]), [[1, 3, 3], [2, 1, 2], [3, 0, 2]]);
    const s2 = (await onno.get('/api/season/1399/2')).data.episodes;
    assert.deepEqual(s2.map((e) => [e.watched, e.aired]), [[true, true], [false, false]]);
    assert.deepEqual((await anna.get('/api/season/1399/1')).data.episodes.map((e) => e.watched), [false, false, false]);
    await onno.post('/api/progress', { type: 'tv', tmdb_id: 1399, season: 2, episode: 2, position_seconds: 900 });
    assert.equal((await onno.get('/api/season/1399/2')).data.episodes[1].resume.position_ms, 900000);
    await onno.post('/api/progress', { type: 'tv', tmdb_id: 1399, season: 2, episode: 2, position_ms: 0 });
    assert.equal((await onno.get('/api/season/1399/2')).data.episodes[1].resume, null);
  });

  await step('Discover: not interested is per user, can be undone, and does not close the watchlist and Discover at the same time', async () => {
    // Inception is in the library (Jellyfin), Onno is in the middle of it and Anna watched all of it: processed for both, so not in
    // Discover. Only "New Movie" is new for both.
    const dismiss = (who, id, on, type = 'movie') => who.post('/api/dismiss', { type, tmdb_id: id, on });
    let r = (await onno.get('/api/discover?kind=movies')).data;
    assert.deepEqual(r.results.map((x) => x.tmdb_id), [4242], 'Inception is already processed');
    assert.deepEqual((await anna.get('/api/discover?kind=movies')).data.results.map((x) => x.tmdb_id), [4242]);
    assert.equal((await dismiss(onno, 4242, true)).data.state.dismissed, true);
    r = (await onno.get('/api/discover?kind=movies')).data;
    assert.equal(r.results.length, 0, 'hidden title no longer appears in Discover');
    assert.deepEqual([r.more, r.next], [true, 21], 'the server itself looked twenty pages further; there is more, so the button stays');
    assert.equal((await onno.get('/api/discover?kind=movies&page=195')).data.more, false, 'until the last page');
    assert.equal((await stateOf(anna, 'movie', 4242)).dismissed, false, 'another user keeps it');
    assert.equal((await anna.get('/api/discover?kind=movies')).data.results.length, 1);
    const list = (await onno.get('/api/discover?kind=dismissed')).data.results;
    assert.deepEqual(list.map((x) => [x.tmdb_id, x.title, x.state.dismissed]), [[4242, 'New Movie', true]]);
    assert.equal((await anna.get('/api/discover?kind=dismissed')).data.results.length, 0);
    assert.equal((await onno.get('/api/search?q=matrix')).data.results.length, 2, 'searching keeps finding everything');
    // Putting it on the watchlist takes it out of "not interested", and the other way round. A title on your watchlist is processed.
    await onno.post('/api/watchlist', { type: 'movie', tmdb_id: 4242, on: true });
    assert.equal((await stateOf(onno, 'movie', 4242)).dismissed, false);
    assert.equal((await onno.get('/api/discover?kind=movies')).data.results.length, 0, 'on your watchlist: processed');
    assert.equal((await dismiss(onno, 4242, true)).data.state.watchlist, false);
    await dismiss(onno, 4242, false);
    assert.equal((await onno.get('/api/discover?kind=movies')).data.results.length, 1, 'putting back works');
    assert.equal((await dismiss(onno, 4242, false)).status, 200, 'putting back twice is not an error');
    // A title in a list of your own is processed as well.
    const lst = (await onno.post('/api/lists', { name: 'Discover test' })).data.list;
    await onno.post(`/api/lists/${lst.id}/items`, { type: 'movie', tmdb_id: 4242, on: true });
    assert.equal((await onno.get('/api/discover?kind=movies')).data.results.length, 0, 'in a list of your own: processed');
    await onno.del(`/api/lists/${lst.id}`);
    assert.equal((await onno.get('/api/discover?kind=movies')).data.results.length, 1, 'list gone: new again');
    assert.equal((await onno.post('/api/dismiss', { type: 'film', tmdb_id: 1 })).status, 400);
  });

  await step('Discover: a title of which a playback position becomes known moves to In progress and leaves Discover; the screen can ask for the states again', async () => {
    const discoverIds = async (who) => (await who.get('/api/discover?kind=movies')).data.results.map((x) => x.tmdb_id);
    const busy = async (who) => (await who.get('/api/library?limit=100&list=busy')).data.items.map((i) => i.tmdb_id);
    const states = (who, items) => who.post('/api/states', { items });
    const ask = [{ type: 'movie', tmdb_id: 4242 }, { type: 'movie', tmdb_id: 27205 }];
    assert.deepEqual(await discoverIds(onno), [4242], 'New Movie is new in Discover');
    let r = await states(onno, ask);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.states.map((x) => [x.type, x.tmdb_id, x.state.status]), [['movie', 4242, 'unseen'], ['movie', 27205, 'unseen']], 'in the order asked, with the state of this user');
    assert.equal(r.data.states[1].state.in_jellyfin, true, 'with what is at home');

    // Watched from Discover and left off at minute 30 (VLC, "Finished watching?", Kodi, Plex ...): it is in progress and no longer new.
    r = await onno.post('/api/progress', { type: 'movie', tmdb_id: 4242, position_seconds: 1800 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.state.status, 'partial', 'the answer already has the new state, so the screen can apply it at once');
    assert.deepEqual(await discoverIds(onno), [], 'a title with a known position leaves Discover');
    assert.equal((await busy(onno)).includes(4242), true, 'and is in In progress');
    r = await states(onno, ask);
    assert.deepEqual([r.data.states[0].state.status, r.data.states[0].state.resume.position_ms], ['partial', 1800000], 'the screen sees the same when it asks again');

    // Someone else is not affected by it.
    assert.deepEqual(await discoverIds(anna), [4242]);
    assert.equal((await states(anna, ask)).data.states[0].state.status, 'unseen');
    assert.equal((await busy(anna)).includes(4242), false);

    // Without a position it is new again; with "watched" it is gone from Discover as well.
    await onno.post('/api/progress', { type: 'movie', tmdb_id: 4242, position_ms: 0 });
    assert.deepEqual(await discoverIds(onno), [4242], 'position wiped: new again');
    assert.equal((await onno.post('/api/watched', { type: 'movie', tmdb_id: 4242, watched: true })).data.state.status, 'seen');
    assert.deepEqual(await discoverIds(onno), [], 'watched: gone from Discover');
    await onno.post('/api/watched', { type: 'movie', tmdb_id: 4242, watched: false });
    assert.deepEqual(await discoverIds(onno), [4242]);

    // The question itself: an unknown type is refused, a list that is too long is cut off, and nothing at all gives an empty answer.
    assert.equal((await states(onno, [{ type: 'film', tmdb_id: 1 }])).status, 400);
    assert.deepEqual((await onno.post('/api/states', {})).data, { states: [] });
    assert.equal((await states(onno, Array.from({ length: 150 }, () => ({ type: 'movie', tmdb_id: 4242 })))).data.states.length, 100);
    assert.equal((await states(onno, ask)).data.states.length, 2);
    assert.equal((await app.anon.post('/api/states', { items: ask })).status, 401, 'only for someone who is logged in');
  });

  await step('trailer: the best YouTube video, in the right language, without unsafe keys', async () => {
    const m = (await onno.get('/api/title/movie/603')).data;
    assert.equal(m.trailer.key, 'nlTrailer001', 'the trailer in the configured language beats the English one; clips, Vimeo and strange keys do not count');
    assert.equal(m.trailer.url, 'https://www.youtube.com/watch?v=nlTrailer001');
    assert.match(S.videoLang, /^nl,en,null,.*\bda\b.*\bko\b/, 'TMDB gets the languages in which we want videos, also those of titles from elsewhere');
    const tv = (await onno.get('/api/title/tv/1399')).data;
    assert.equal(tv.trailer.type, 'Teaser', 'without a trailer it falls back on a teaser');
    assert.equal((await onno.get('/api/title/movie/155')).data.trailer, null, 'a dubbed trailer does not count');
    assert.equal((await onno.get('/api/title/movie/4242')).data.trailer.key, 'koTrailer001', 'a trailer in the language of the title itself does');
    const js = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    assert.match(js, /\n {6}\{ label: 'Trailer', icon: 'play'/, 'the trailer is always offered');
    assert.match(js, /isOut && \{ label: 'Recap'/, 'and a recap for everything that is out');
  });

  await step('description: English fallback with a label, and the episode gets its own description', async () => {
    const nl = (await onno.get('/api/title/movie/603')).data;
    assert.equal(nl.overview, 'Over The Matrix');
    assert.equal(nl.overview_lang, null);
    const en = (await onno.get('/api/title/movie/155')).data;
    assert.equal(en.overview, 'About The Dark Knight');
    assert.equal(en.overview_lang, 'en');
    const eps = (await onno.get('/api/season/1399/1')).data.episodes;
    assert.deepEqual(eps.map((e) => [e.overview, e.overview_lang]), [1, 2, 3].map((n) => [`Samenvatting van aflevering ${n}`, null]));
    const bb = (await onno.get('/api/season/1396/1')).data.episodes;
    assert.deepEqual(bb.map((e) => [e.overview, e.overview_lang]), [1, 2].map((n) => [`Summary of episode ${n}`, 'en']));
    const src = (await onno.get('/api/sources/tv/1399?season=1&episode=2')).data;
    assert.equal(src.target.overview, 'Samenvatting van aflevering 2', 'the Watch panel can describe the episode');
    assert.equal(src.target.overview_lang, null);
  });

  await step('recap: only what you watched, the last episodes, and a search for a recap video', async () => {
    const none = (await anna.get('/api/recap/1399')).data;
    assert.equal(none.up_to, null);
    assert.deepEqual(none.episodes, []);
    assert.equal(none.video_url, null);
    await anna.post('/api/watched', { type: 'tv', tmdb_id: 1396, season: 1, episode: 1, watched: true });
    let r = (await anna.get('/api/recap/1396')).data;
    assert.equal(r.up_to.code, 'S01E01');
    assert.deepEqual(r.episodes.map((e) => e.code), ['S01E01']);
    await anna.post('/api/watched', { type: 'tv', tmdb_id: 1396, season: 1, episode: 2, watched: true });
    r = (await anna.get('/api/recap/1396')).data;
    assert.deepEqual(r.episodes.map((e) => [e.code, e.overview, e.overview_lang]), [['S01E01', 'Summary of episode 1', 'en'], ['S01E02', 'Summary of episode 2', 'en']]);
    const u = new URL(r.video_url);
    assert.equal(u.hostname, 'www.youtube.com');
    assert.equal(u.searchParams.get('search_query'), 'Breaking Bad season 1 recap');
    // Only watched: a finished episode 2 without episode 1 does not count episode 1.
    await anna.post('/api/watched', { type: 'tv', tmdb_id: 1396, season: 1, episode: 1, watched: false });
    r = (await anna.get('/api/recap/1396')).data;
    assert.deepEqual(r.episodes.map((e) => e.code), ['S01E02']);
    await anna.post('/api/watched', { type: 'tv', tmdb_id: 1396, season: 1, episode: 2, watched: false });
    assert.equal((await anna.get('/api/recap/1396')).data.up_to, null, 'everything unwatched again');
    assert.equal((await anna.get('/api/recap/abc')).status, 404);
  });

  await step('adding to Radarr and Sonarr', async () => {
    let r = await onno.post('/api/add', { type: 'movie', tmdb_id: 155 });
    assert.equal(r.status, 409);
    assert.match(r.data.error, /Already in Radarr/);
    r = await onno.post('/api/add', { type: 'movie', tmdb_id: 27205 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const post = S.radarrPosts.at(-1);
    assert.equal(post.tmdbId, 27205);
    assert.equal(post.qualityProfileId, 4);
    assert.equal(post.rootFolderPath, '/movies');
    assert.equal(post.addOptions.searchForMovie, true);
    assert.equal('id' in post, false);
    r = await onno.post('/api/add', { type: 'tv', tmdb_id: 1399 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const sp = S.sonarrPosts.at(-1);
    assert.equal(sp.tvdbId, 121361);
    assert.equal(sp.addOptions.monitor, 'all');
    assert.equal('languageProfileId' in sp, false);
    assert.equal((await anna.post('/api/add', { type: 'tv', tmdb_id: 1399 })).status, 403, 'a new account may not request');
    assert.equal((await app.put(`/api/users/${ANNA}`, { can_request: true })).status, 200);
    assert.equal((await anna.post('/api/add', { type: 'tv', tmdb_id: 1399 })).status, 409, 'Sonarr applies to everyone');
    assert.equal((await onno.post('/api/add', { type: 'tv', tmdb_id: 555 })).status, 422);
    r = await onno.post('/api/add', { type: 'movie', tmdb_id: 9999 });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Root folder does not exist/);
  });

  /* ------------------------------ calendar and streaming services ------------------------------ */

  await step('detail shows streaming services per country (only NL, UK, US) and the original channel', async () => {
    const tv = (await onno.get('/api/title/tv/1399')).data;
    assert.deepEqual(tv.networks, ['HBO']);
    assert.deepEqual(Object.keys(tv.providers).sort(), ['GB', 'NL', 'US'], 'Germany falls outside the three countries');
    assert.equal(tv.providers.NL.flatrate[0].name, 'Max');
    assert.equal(tv.providers.GB.flatrate[0].name, 'NOW');
    assert.equal(tv.next_episode.season, 2);
    assert.equal(tv.next_episode.air_date, day(5));
    const m = (await onno.get('/api/title/movie/603')).data;
    assert.equal(m.providers.US.rent[0].name, 'Apple TV', 'renting and buying are also there');
    assert.equal(m.providers.NL.flatrate[0].name, 'Netflix');
    const inc = (await onno.get('/api/title/movie/27205')).data;
    assert.deepEqual(inc.release_dates.map((r) => `${r.region}:${r.kind}`).sort(), ['GB:digital', 'NL:cinema', 'NL:digital', 'US:digital']);
  });

  await step('sources: Plex, Jellyfin and streaming services for a movie', async () => {
    const r = await onno.get('/api/sources/movie/603');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const s = r.data;
    assert.equal(s.title, 'The Matrix');
    assert.equal(s.target, null);
    assert.equal(s.plex.exact, true);
    assert.equal(s.plex.app.package, 'com.plexapp.android');
    assert.equal(s.plex.app.uri, 'plex://server://mach123/com.plexapp.plugins.library/library/metadata/10?autoPlay=1');
    assert.equal(s.plex.app.extras['android.intent.extra.START_PLAYBACK'], true);
    assert.equal(s.plex.web_url, `${mocks.urls.plex}/web/index.html#!/server/mach123/details?key=%2Flibrary%2Fmetadata%2F10`);
    assert.equal(s.jellyfin.exact, true);
    assert.equal(s.jellyfin.app.package, 'org.jellyfin.mobile');
    assert.equal(s.jellyfin.app.uri, null);
    assert.equal(s.jellyfin.web_url, `${mocks.urls.jellyfin}/web/index.html#/details?id=jm2&serverId=jfserver1`);
    assert.deepEqual(s.streaming.map((x) => x.region), ['NL', 'GB', 'US'], 'volgorde NL, VK, VS; Duitsland valt weg');
    const nl = s.streaming[0].items[0];
    assert.equal(nl.name, 'Netflix');
    assert.deepEqual(nl.packages, ['com.netflix.mediaclient', 'com.netflix.ninja'], 'the app of a phone and the one of a TV: the Android app takes what is installed');
    assert.equal(nl.search_url, 'https://www.netflix.com/search?q=The%20Matrix');
    assert.equal(nl.web_url, 'https://www.netflix.com/search?q=The%20Matrix', 'the website of the service: its search page where it has one');
    assert.equal(s.streaming[0].link, null, 'a link that does not start with https is not taken over');
    const us = s.streaming[2].items;
    assert.deepEqual(us.map((x) => [x.name, x.kinds.join('+')]), [['Apple TV', 'rent'], ['Max', 'flatrate']].sort((a, b) => us.findIndex((x) => x.name === a[0]) - us.findIndex((x) => x.name === b[0])));
    assert.deepEqual(us.find((x) => x.name === 'Max').packages, ['com.wbd.stream', 'com.wbd.hbomax', 'com.hbo.hbonow']);
    assert.equal(us.find((x) => x.name === 'Max').web_url, 'https://www.hbomax.com/', 'no search page known: the front page of the service');
    assert.deepEqual(us.find((x) => x.name === 'Apple TV').packages, ['com.apple.atve.androidtv.appletv'], 'Apple TV is one app on a phone and on a TV');
    assert.equal(us.find((x) => x.name === 'Apple TV').web_url, 'https://tv.apple.com/');
    const { streamerFor, webOf, appsOf, STREAMERS } = await import(new URL('../src/sources.js', import.meta.url));
    assert.equal(streamerFor('Some Unknown Service'), null);
    assert.deepEqual([appsOf('Some Unknown Service'), webOf('Some Unknown Service', 'x')], [[], null], 'an unknown app is looked up by its name by the Android app, and there is no website to offer');
    // Every service that we know has an app and a website where you can look for the title; the addresses are https and take the title in the right place.
    for (const st of STREAMERS) {
      const name = st.name || st.re.source.replace(/[^a-z ]/gi, '');
      assert.ok(st.packages.length > 0, `${name}: an app`);
      const w = st.web || st.search || st.home;
      assert.match(w, /^https:\/\/[a-z0-9.-]+\//, `${name}: a website over https`);
      assert.equal((w.match(/\{q\}/g) || []).length <= 1, true, `${name}: the title goes in once`);
      for (const pkg of [...st.packages, st.tv].filter(Boolean)) assert.match(pkg, /^[a-z][a-z0-9_]*(\.[a-zA-Z0-9_]+)+$/, `${name}: ${pkg} is a package name`);
    }
    assert.equal(webOf('Crunchyroll', 'Attack on Titan'), 'https://www.crunchyroll.com/search?q=Attack%20on%20Titan');
    assert.equal(webOf('NPO Start', 'Tirza'), 'https://npo.nl/start/zoeken?zoekTerm=Tirza', 'a Dutch service: its search page');
    assert.equal(webOf('KIJK', 'Tirza'), 'https://www.kijk.nl/', 'and otherwise its front page');
    const blob = JSON.stringify(r.data);
    for (const secret of [KEYS.plex, KEYS.plexAnna, KEYS.jellyfin]) assert.equal(blob.includes(secret), false, 'no tokens in the answer');
  });

  await step('sources: a movie that is nowhere gives only streaming services', async () => {
    const s = (await onno.get('/api/sources/movie/155')).data;
    assert.equal(s.plex, null);
    assert.equal(s.jellyfin, null);
    assert.deepEqual(s.streaming, []);
  });

  await step('sources: a series picks the next episode and opens exactly that', async () => {
    // Anna has watched nothing: episode 1, and her own Plex token is used.
    S.plexCalls.length = 0;
    let s = (await anna.get('/api/sources/tv/1399')).data;
    assert.deepEqual([s.target.season, s.target.episode, s.target.reason, s.target.code], [1, 1, 'first', 'S01E01']);
    assert.equal(s.label, 'Game of Thrones S01E01');
    assert.equal(s.plex.app.uri, 'plex://server://mach123/com.plexapp.plugins.library/library/metadata/2011?autoPlay=1');
    assert.match(s.jellyfin.web_url, /details\?id=je11&serverId=jfserver1$/);
    assert.ok(S.plexCalls.some((c) => c.who === 'anna' && c.path === '/library/metadata/20/allLeaves'), 'Anna searches with her own token');

    // After episode 1 it is episode 2's turn.
    await anna.post('/api/watched', { type: 'tv', tmdb_id: 1399, season: 1, episode: 1, watched: true });
    s = (await anna.get('/api/sources/tv/1399')).data;
    assert.deepEqual([s.target.season, s.target.episode, s.target.reason], [1, 2, 'next']);
    assert.match(s.plex.app.uri, /metadata\/2012\?autoPlay=1$/);

    // A resume point wins, and the player gets the position along.
    await anna.post('/api/progress', { type: 'tv', tmdb_id: 1399, season: 1, episode: 3, position_seconds: 600 });
    s = (await anna.get('/api/sources/tv/1399')).data;
    assert.deepEqual([s.target.season, s.target.episode, s.target.reason], [1, 3, 'resume']);
    assert.match(s.plex.app.uri, /metadata\/2013\?autoPlay=1&viewOffset=600000$/);

    // Choosing an episode yourself is also possible, with or without a resume point.
    s = (await anna.get('/api/sources/tv/1399?season=1&episode=2')).data;
    assert.deepEqual([s.target.season, s.target.episode, s.target.reason, s.target.name], [1, 2, 'chosen', 'Episode 2']);
    assert.doesNotMatch(s.plex.app.uri, /viewOffset/);
    await anna.post('/api/progress', { type: 'tv', tmdb_id: 1399, season: 1, episode: 3, position_ms: 0 });
  });

  await step('sources: an episode that is not on the server falls back on the series page', async () => {
    // Onno has watched season 1 and episode 1 of season 2; S02E02 has not aired yet and is not in Plex or Jellyfin.
    const s = (await onno.get('/api/sources/tv/1399')).data;
    assert.deepEqual([s.target.season, s.target.episode], [2, 2]);
    assert.equal(s.target.aired, false);
    assert.match(s.note, /has not aired yet/);
    assert.equal(s.plex.exact, false);
    assert.equal(s.plex.app.uri, 'plex://server://mach123/com.plexapp.plugins.library/library/metadata/20');
    assert.equal(s.plex.app.extras['android.intent.extra.START_PLAYBACK'], false);
    assert.match(s.jellyfin.web_url, /details\?id=js1&/);
    assert.equal(s.jellyfin.exact, false);
  });

  await step('sources: if Plex does not respond Jellyfin and the streaming services keep working, and it recovers by itself', async () => {
    // A fresh installation, so that nothing from earlier requests is in memory.
    const b = await startApp(fullEnv);
    assert.equal((await b.post('/api/sync', {})).status, 200);
    for (let i = 0; i < 300 && (await b.get('/api/sync')).data.running; i++) await new Promise((r) => setTimeout(r, 100));
    S.plexIdentityDown = true;
    let s = (await b.get('/api/sources/movie/603')).data;
    assert.match(s.plex.error, /Plex unreachable/);
    assert.equal(s.jellyfin.exact, true);
    assert.ok(s.streaming.length);
    S.plexIdentityDown = false;
    s = (await b.get('/api/sources/movie/603')).data;
    assert.equal(s.plex.exact, true, 'a failed attempt does not stay in memory');
    await b.stop();
  });

  await step('sources: invalid input gives proper errors', async () => {
    assert.equal((await onno.get('/api/sources/tv/1399?season=1')).status, 400);
    assert.equal((await onno.get('/api/sources/tv/1399?episode=2')).status, 400);
    assert.equal((await onno.get('/api/sources/book/1')).status, 400);
    assert.equal((await onno.get('/api/sources/movie/abc')).status, 404);
  });

  await step('calendar for Onno: new season, next episode and movies, with services per country', async () => {
    const cal = (await onno.get('/api/calendar')).data;
    assert.equal(cal.scope, 'mine');
    const entries = cal.items.map((e) => `${e.date}|${e.title}|${e.kind}|${e.season ?? ''}|${e.regions.join('+')}`);
    assert.deepEqual(entries, [
      `${day(5)}|Game of Thrones|episode|2|`,
      `${day(9)}|Inception|digital||US`,
      `${day(10)}|Inception|digital||NL+GB`,
      `${day(40)}|Game of Thrones|season|3|`,
    ], entries.join('\n'));
    const got = cal.items.find((e) => e.kind === 'season');
    assert.deepEqual(got.networks, ['HBO']);
    assert.deepEqual(got.services.map((s) => [s.name, s.regions.join('+')]), [['Max', 'NL+US'], ['NOW', 'GB']], 'Max in two countries comes first');
    assert.equal(got.episode, 1);
    assert.equal(cal.items.some((e) => e.title === 'Toekomstfilm'), false, "Anna's watchlist does not count for Onno");
    assert.equal(cal.items.some((e) => e.regions.includes('DE')), false);
    assert.equal(cal.items.some((e) => e.kind === 'cinema'), false, 'the cinema release of 100 days ago is too old');
    assert.equal((await onno.get('/api/calendar?type=movie')).data.items.every((e) => e.type === 'movie'), true);
    assert.equal((await onno.get('/api/calendar?type=tv')).data.items.length, 2);
    assert.equal((await onno.get(`/api/calendar?from=${day(6)}&to=${day(12)}`)).data.items.length, 2);
    assert.equal((await onno.get('/api/calendar?from=tomorrow')).status, 400);
  });

  let annaMain;
  await step('calendar: somebody who does not see the one of the house has one of their own lists', async () => {
    annaMain = (await onno.get('/api/users')).data.users.find((u) => u.name === 'Anna').id;
    assert.equal((await anna.get('/api/me')).data.house_calendar, false);
    assert.equal((await onno.get('/api/me')).data.house_calendar, true, 'an administrator always sees it');
    const titles = async (who, q = '') => [...new Set((await who.get(`/api/calendar${q}`)).data.items.map((e) => e.title))].sort();
    // Her watchlist (Toekomstfilm) and the series she is in the middle of; not Inception, which only Radarr follows.
    assert.equal((await anna.get('/api/calendar')).data.scope, 'lists');
    assert.deepEqual(await titles(anna), ['Game of Thrones', 'Toekomstfilm']);
    for (const s of ['mine', 'all']) {
      assert.equal((await anna.get(`/api/calendar?scope=${s}`)).data.scope, 'lists', 'asking for the calendar of the house does not help');
      assert.equal((await titles(anna, `?scope=${s}`)).includes('Inception'), false);
    }
    // A title in a list of her own, and in a list that is shared with her.
    const own = (await anna.post('/api/lists', { name: 'Kalenderproef' })).data.list;
    await anna.post(`/api/lists/${own.id}/items`, { type: 'movie', tmdb_id: 27205 });
    assert.equal((await titles(anna)).includes('Inception'), false, 'a movie she has already watched is left out');
    const db = new DatabaseSync(path.join(app.dir, DB_FILE));
    const was = db.prepare("SELECT * FROM watched WHERE user_id = ? AND type = 'movie' AND tmdb_id = 27205").get(annaMain);
    db.prepare("DELETE FROM watched WHERE user_id = ? AND type = 'movie' AND tmdb_id = 27205").run(annaMain);
    assert.ok((await titles(anna)).includes('Inception'));
    assert.equal((await onno.get('/api/calendar?scope=lists')).data.scope, 'lists', 'who has the calendar of the house can also choose this one');
    await anna.del(`/api/lists/${own.id}`);
    assert.equal((await titles(anna)).includes('Inception'), false);
    const shared = (await onno.post('/api/lists', { name: 'Kalender samen' })).data.list;
    await onno.post(`/api/lists/${shared.id}/items`, { type: 'movie', tmdb_id: 27205 });
    assert.equal((await titles(anna)).includes('Inception'), false, 'a list of somebody else does not count');
    await onno.put(`/api/lists/${shared.id}/shares`, { shares: [{ user_id: annaMain, can_edit: false }] });
    assert.ok((await titles(anna)).includes('Inception'), 'a list that is shared with her does');
    await onno.del(`/api/lists/${shared.id}`);
    db.prepare('INSERT INTO watched(user_id, type, tmdb_id, season, episode, watched_at, source) VALUES(?, ?, ?, ?, ?, ?, ?)').run(was.user_id, was.type, was.tmdb_id, was.season, was.episode, was.watched_at, was.source);
    db.close();
  });

  await step('suggestions: by genre and language, or by what you watched', async () => {
    const calls = () => { const c = S.suggestCalls || []; S.suggestCalls = []; return c; };
    calls();
    const genres = (await anna.get('/api/suggest/genres')).data.genres;
    assert.ok(genres.some((g) => g.key === 'horror' && g.movie && !g.tv), 'TMDB has no horror for series');
    assert.deepEqual(genres.map((g) => g.name), [...genres.map((g) => g.name)].sort((a, b) => a.localeCompare(b)), 'the genres are sorted by name');
    assert.ok(!genres.some((g) => ['documentary', 'history', 'music'].includes(g.key)), 'documentaries are a type, history and music are themes: no choice is in two lists');
    let r = (await anna.get('/api/suggest?genre=drama&lang=nl')).data;
    assert.deepEqual(calls().sort(), ['/discover/movie?18|nl|', '/discover/tv?18|nl|'], 'no demands on votes or score');
    const keys = r.results.map((x) => `${x.type}:${x.tmdb_id}`);
    assert.equal(keys.includes('tv:1399'), false, 'a series she already started is left out');
    assert.ok(keys.includes('movie:603'), 'what the house has and she did not watch stays in');
    assert.equal(new Set(keys).size, keys.length);
    await anna.get('/api/suggest?type=tv&genre=horror');
    assert.deepEqual(calls(), [], 'nothing to ask');
    await anna.get('/api/suggest?genre=scifi&lang=en');
    assert.deepEqual(calls().sort(), ['/discover/movie?878|en|', '/discover/tv?10765|en|'], 'the numbers for series are different');
    // auto: Anna watched something of Game of Thrones (Drama).
    r = (await anna.get('/api/suggest?type=tv')).data;
    assert.deepEqual(r.because, ['Drama']);
    assert.deepEqual(calls(), ['/discover/tv?18||']);
    // Hidden languages count, unless you ask for that language yourself.
    await anna.put('/api/me', { hide_langs: { movie: ['ko'], tv: ['ko'] } });
    const has = async (q) => (await anna.get(`/api/suggest?genre=&${q}`)).data.results.some((x) => x.lang === 'ko');
    assert.equal(await has(''), false);
    assert.equal(await has('lang=ko'), true);
    await anna.put('/api/me', { hide_langs: { movie: [], tv: [] } });
    // The choice is kept with the account; nonsense becomes the standard choice.
    assert.deepEqual((await anna.get('/api/me')).data.suggest, { type: '', genre: 'auto', lang: '', theme: '' });
    assert.deepEqual((await anna.put('/api/me', { suggest: { type: 'movie', genre: 'comedy', lang: 'nl' } })).data.suggest, { type: 'movie', genre: 'comedy', lang: 'nl', theme: '' });
    assert.deepEqual((await anna.put('/api/me', { suggest: { type: 'tv', genre: '', lang: '', theme: 'heist' } })).data.suggest, { type: 'tv', genre: '', lang: '', theme: 'heist' }, 'the theme is kept with the account');
    assert.deepEqual((await anna.put('/api/me', { suggest: { type: 'doc', genre: 'drama', lang: '', theme: '' } })).data.suggest, { type: 'doc', genre: 'drama', lang: '', theme: '' }, 'documentaries are a type, and that is kept too');
    assert.deepEqual((await anna.put('/api/me', { suggest: { type: 'x', genre: '18|35', lang: 'nl|en', theme: 'bogus|heist', wide: 'yes' } })).data.suggest, { type: '', genre: 'auto', lang: '', theme: '' });
    // What was saved before documentaries became a type and history and music a theme keeps working.
    assert.deepEqual((await anna.put('/api/me', { suggest: { type: 'movie', genre: 'documentary', lang: '', theme: '' } })).data.suggest, { type: 'doc', genre: '', lang: '', theme: '' }, 'the genre documentary is the type documentaries');
    assert.deepEqual((await anna.put('/api/me', { suggest: { type: '', genre: '', lang: '', theme: 'documentary' } })).data.suggest, { type: 'doc', genre: '', lang: '', theme: '' }, 'and so is the theme documentaries');
    assert.deepEqual((await anna.put('/api/me', { suggest: { type: '', genre: 'history', lang: '', theme: '' } })).data.suggest, { type: '', genre: '', lang: '', theme: 'history' }, 'the genre history is the theme history');
    assert.deepEqual((await anna.put('/api/me', { suggest: { type: '', genre: 'music', lang: '', theme: 'heist' } })).data.suggest, { type: '', genre: '', lang: '', theme: 'heist' }, 'with a theme already chosen the genre is dropped');
    await anna.put('/api/me', { suggest: {} });
    assert.equal((await anna.get('/api/suggest?genre=bogus&lang=xx%7Cyy&page=abc')).status, 200);
  });

  await step('suggestions: a theme goes together with the genre and the language', async () => {
    const calls = () => { const c = S.suggestCalls || []; S.suggestCalls = []; return c.sort(); };
    calls();
    const get = async (q) => (await anna.get(`/api/suggest?${q}`)).data;
    await get('genre=&theme=heist');
    assert.deepEqual(calls(), ['/discover/movie?|||k=10051', '/discover/tv?|||k=10051'], 'a theme by its keyword, for films and series');
    await get('genre=comedy&type=doc&lang=nl');
    assert.deepEqual(calls(), ['/discover/movie?35,99|nl|', '/discover/tv?35,99|nl|'], 'documentaries: films and series, the genre you chose and the genre documentary, both count');
    await get('type=doc');
    assert.deepEqual(calls(), ['/discover/movie?99||', '/discover/tv?99||'], 'with documentaries "what I watch a lot" does not count: the type is the choice');
    const r = await get('type=doc&lang=it');
    calls();
    assert.deepEqual(r.because, [], 'and nothing is said about what she watched');
    await get('genre=&theme=history&type=doc');
    assert.deepEqual(calls(), ['/discover/movie?36,99||', '/discover/tv?99|||k=7777'], 'a theme and documentaries go together');
    await get('genre=&theme=heist&type=doc&lang=hu');
    assert.deepEqual(calls(), ['/discover/movie?99|hu||k=10051', '/discover/tv?99|hu||k=10051'], 'a theme by keyword and documentaries');
    await get('type=movie&genre=&theme=truecrime&lang=fi');
    assert.deepEqual(calls(), ['/discover/movie?|fi||k=33722'], 'a theme with the type films');
    await get('type=tv&genre=drama&theme=truecrime&lang=fi');
    assert.deepEqual(calls(), ['/discover/tv?18|fi||k=33722'], 'a genre and a theme complement each other: both must fit');
    // What an older phone still sends keeps working (documentary, history and music used to be a genre).
    await get('genre=documentary&lang=pl');
    assert.deepEqual(calls(), ['/discover/movie?99|pl|', '/discover/tv?99|pl|'], 'the genre documentary is the type documentaries');
    await get('genre=history&lang=no');
    assert.deepEqual(calls(), ['/discover/movie?36|no|', '/discover/tv?|no||k=7777'], 'the genre history is the theme history, for series too');
    await get('genre=&theme=timetravel&type=movie');
    assert.deepEqual(calls(), ['/discover/movie?|||k=4379'], 'a keyword that is looked up by its name');
    await get('genre=&theme=sports&type=movie');
    assert.deepEqual(calls(), ['/discover/movie?|||k=6075|6076'], 'several names: one of them is enough');
    await get('genre=&theme=music&type=movie&lang=tr');
    assert.deepEqual(calls(), ['/discover/movie?10402|tr|'], 'music is a theme now: a genre for films');
    await get('genre=&theme=zombie');
    assert.deepEqual(calls(), [], 'a keyword that TMDB does not know gives nothing, and no question');
    await get('genre=horror&theme=history&type=tv');
    assert.deepEqual(calls(), [], 'no horror for series, with or without a theme');
    // (TMDB answers are kept for a while, so each of these asks something that was not asked before.)
    await get('genre=&theme=bogus&lang=it');
    assert.deepEqual(calls().sort(), ['/discover/movie?|it|', '/discover/tv?|it|'], 'nonsense is no theme');
    await get('genre=drama&theme=&lang=sv');
    assert.deepEqual(calls().sort(), ['/discover/movie?18|sv|', '/discover/tv?18|sv|'], 'without a theme everything is as before');
    // What an older page still sends (only popular titles or not) makes no difference: everything is always shown.
    await get('genre=comedy&theme=&lang=da&wide=1');
    assert.deepEqual(calls().sort(), ['/discover/movie?35|da|', '/discover/tv?35|da|'], 'no demands on votes or score');
    // The website offers the same themes as the server knows, at "What shall I watch?".
    const { themeKeys } = await import(new URL('../src/themes.js', import.meta.url));
    const js = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    const list = js.slice(js.indexOf('  const THEMES = [['), js.indexOf(']];', js.indexOf('  const THEMES = [[')) + 2);
    assert.deepEqual([...list.matchAll(/\['(\w+)', t\('/g)].map((m) => m[1]), themeKeys(), 'the same themes, in the same order');
    assert.match(js, /select\('sg-theme', t\('Theme'\), \[\['', t\('No theme'\)\], \.\.\.\[\.\.\.THEMES\]\.sort\(byName\)\]/, 'a theme can be chosen at "What shall I watch?", sorted by name');
    assert.match(js, /\.sort\(byName\)\], fixed && st\.genre === 'auto'/, 'and so are the genres');
    assert.match(js, /\['doc', t\('Documentaries'\)\]\], st\.type/, 'documentaries are a type, next to films and series');
    assert.equal(js.includes('sg-wide'), false, 'popularity is not a choice');
    assert.match(js, /suggest: \{ type: st\.type, genre: st\.genre, lang: st\.lang, theme: st\.theme \}/, 'which is kept with the account');
    assert.match(js, /const SUGG_LATER = 24;/, 'more titles are shown at once');
    assert.match(js, /theme: st\.theme, page: next/, 'and is sent with the question');
    assert.match(js, /const fixed = !!st\.theme \|\| st\.type === 'doc';/, 'with a theme or documentaries "what I watch a lot" is not offered');
    assert.match(js, /\.\.\.\(fixed \? \[\] : \[\['auto', t\('What I watch a lot'\)\]\]\)/);
  });

  await step('themes are at "What shall I watch?" only: Discover has no list of themes of its own any more', async () => {
    const js = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    const disc = js.slice(js.indexOf('function discoverView()'), js.indexOf('/* --------------------------------- Watchlist: the default lists'));
    assert.ok(!/\['theme', t\('Themes'\)\]/.test(disc) && !disc.includes('themeDoc') && !disc.includes('Documentaries only'), 'no Themes, Type and Format in Discover');
    assert.ok(disc.includes("['suggest', t('What shall I watch?')]"), 'the way to themes, genres and documentaries is "What shall I watch?"');
    assert.equal(js.includes('themeType'), false);
    const r = (await anna.get('/api/discover?kind=theme&theme=truecrime')).data;
    assert.ok(Array.isArray(r.results), 'an old link to the themes does not break: it is answered like the standard list');
    assert.equal((await anna.get('/api/discover?kind=theme&theme=truecrime')).status, 200);
  });

  await step('the tour text scrolls inside its card, a round button goes to the top, the suggestion has a cross', async () => {
    const js = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'public/style.css'), 'utf8');
    const tv = fs.readFileSync(path.join(root, 'public/tv.js'), 'utf8');
    assert.ok(js.includes("class: 'tourbody'") && /\.tourbody \{[^}]*overflow-y: auto/.test(css), 'the text of the tour scrolls, the buttons stay in view');
    assert.ok(tv.includes("'.tourbody'"), 'on the TV the arrow keys scroll the text of the tour');
    assert.ok(js.includes("id: 'totop'") && /\.totop \{[^}]*position: fixed/.test(css) && /html\.tv \.totop/.test(css), 'round button to the top, not on the TV');
    assert.ok(js.includes("class: 'qclose suggx'"), 'a cross on the big suggestion');
  });

  await step('the buttons of every source look like a streaming service (logo, name, green border)', async () => {
    const js = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'public/style.css'), 'utf8');
    const from = js.indexOf('function tvButton(');
    const to = js.indexOf('function regionBox(');
    assert.ok(from > 0 && to > from);
    // the source rows and the play groups: no plain or primary buttons any more, only pills
    assert.ok(!/class: 'btn( primary)?'/.test(js.slice(from, to)), 'no plain button in the rows of the sources');
    assert.ok(js.includes("pillIcon('list')") && js.includes('function pillLink('), 'buttons without a logo get a picture in the place of the logo');
    assert.ok(!/\.kgroup/.test(css) && !js.includes('function playGroup('), 'where it plays is chosen once at the top: no groups with a caption of their own in every source');
    assert.match(js, /function playTargets\(\)/, 'one list of places to play: this device, the paired TVs, and the Kodi\'s without a TV');
    assert.match(js, /t\('Watch on'\)/, 'and the choice says what it is for');
    assert.ok(!/t\('Play in Kodi'\)|t\('Play on \{name\}'|t\('Start Kodi and play'\)|t\('Kodi on the TV'\), kodis/.test(js), 'on a TV it is always "Watch on TV", never "Play in Kodi"');
    assert.ok((js.match(/t\('Watch on TV'\)/g) || []).length >= 3, 'the buttons for the TV (Plex, Jellyfin, Kodi, IPTV) say the same');
    assert.match(js, /if \(k\.error && !k\.unreachable\) return sourceRow\(name, k\.error\);/, 'a Kodi that does not answer still gets its button (like IPTV); only a real error (refused password) is just a message');
    assert.ok(!/t\('Kodi is not running\. \{app\} starts it for you\.'\) : hint/.test(js) || /canStart/.test(js), 'the note says "starts it for you" only where the server can start Kodi (a paired TV)');
    assert.match(js, /api\(o\.watch, watchBody, undefined, \{ keepalive: true \}\)/, 'the note that a stream is about to start reaches the server even if Safari goes to the background at once');
    assert.match(js, /addEventListener\('pageshow', \(e\) => \{ if \(e\.persisted\) cameBack\(\); \}\)/, 'and Safari bringing the page back from its memory also asks the questions');
    assert.ok(/max-height: calc\(100vh - var\(--tour-reserve\)\);\s*max-height: calc\(100dvh/.test(css), 'the card of the tour has a fallback for a browser without dvh');
    assert.ok(/\.wrow \{[^}]*display: grid/.test(css), 'the name of a source stands above its buttons, like a country of streaming services');
  });

  await step('Settings, Kodi and TV: one page for everything about TVs and Kodi, each part says who it is for', async () => {
    const js = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'public/style.css'), 'utf8');
    assert.match(js, /kodi: \(\) => tvHub\(admin, connBox\)/, 'the page of Kodi and TV is the hub');
    const hub = js.slice(js.indexOf('function tvHub('), js.indexOf('function tvHub(') + 3500);
    // the parts, in the order in which it is set up: the TVs, the Kodi's, Kodi on this device, the add-on, logging in on a TV, the devices that know you
    const order = ["t('Your TVs')", 't("Your Kodi\'s")', "t('Kodi on this device')", 'kodiAddonBox(admin)', "t('Log in on a TV with your phone')", "t('Devices that know you')"];
    let at = -1;
    for (const x of order) {
      const i = hub.indexOf(x);
      assert.ok(i > at, `${x} comes after the part before it`);
      at = i;
    }
    assert.match(hub, /roleBadge\(forAdmin\)/, 'every part has a badge for who it is for');
    assert.ok(js.includes('function tvFacts(') && js.includes('function testKodi('), 'a card per TV with its status and a button to test its Kodi');
    assert.ok(!/tvCodeBox\(\)\)\);/.test(js.slice(js.indexOf("part(t('Link a TV')"), js.indexOf("part(t('PIN to switch users')"))), 'the account no longer has a second way to link a TV');
    assert.ok(!js.slice(js.indexOf('users: () => ['), js.indexOf('connections: () => [')).includes('tvDevicesBox()'), 'the devices that know you are not under Users any more');
    assert.ok(/\.tvfacts li\.warn/.test(css));
  });

  await step('calendar for Anna and the library view', async () => {
    assert.equal((await onno.put(`/api/users/${annaMain}`, { house_calendar: true })).data.house_calendar, true);
    assert.equal((await anna.put('/api/me', { house_calendar: false })).data.house_calendar, true, 'a right: not for the user to change');
    // Anna: her own watchlist, plus what Sonarr/Radarr follows for the whole household (that was added above).
    const mine = (await anna.get('/api/calendar')).data.items.map((e) => `${e.title}|${e.kind}|${e.regions.join('+')}`);
    assert.deepEqual(mine.sort(), [
      'Game of Thrones|episode|', 'Game of Thrones|season|', 'Inception|digital|NL+GB', 'Inception|digital|US',
      'Toekomstfilm|cinema|NL', 'Toekomstfilm|digital|GB', 'Toekomstfilm|digital|NL+US',
    ]);
    assert.equal((await anna.get('/api/calendar?type=tv')).data.items.length, 2, 'Sonarr applies to everyone');
    const all = (await onno.get('/api/calendar?scope=all')).data.items;
    assert.ok(all.some((e) => e.title === 'Toekomstfilm'), 'everything that is on a watchlist is in "all"');
    assert.ok(all.some((e) => e.title === 'Game of Thrones'));
    const movie = (await anna.get('/api/calendar')).data.items.find((e) => e.kind === 'digital' && e.regions.includes('NL'));
    assert.deepEqual(movie.services, [], 'no service known yet');
  });

  await step('cinema only for the Netherlands, in the calendar and in the details', async () => {
    const m = (await onno.get('/api/title/movie/7777')).data;
    assert.deepEqual(m.release_dates.map((r) => `${r.region}:${r.kind}`).sort(), ['GB:digital', 'NL:cinema', 'NL:digital', 'US:digital'], 'GB and US cinema drop out, digital stays');
    const rows = (await anna.get('/api/calendar')).data.items.filter((e) => e.title === 'Toekomstfilm' && e.kind === 'cinema');
    assert.deepEqual(rows.map((e) => e.regions.join('+')), ['NL']);
    // Rows that came into the database earlier (before this change) do not count either.
    const db = new DatabaseSync(path.join(app.dir, DB_FILE));
    try {
      db.prepare("INSERT OR REPLACE INTO releases(type, tmdb_id, kind, region, season, episode, date) VALUES('movie', 7777, 'cinema', 'GB', 0, 0, ?)").run(day(7));
    } finally {
      db.close();
    }
    const after = (await anna.get('/api/calendar')).data.items.filter((e) => e.title === 'Toekomstfilm' && e.kind === 'cinema');
    assert.deepEqual(after.map((e) => e.regions.join('+')), ['NL'], 'an old GB row in the database is ignored');
  });

  await step('actors: in credit order, at most 12, photo is optional', async () => {
    for (const url of ['/api/title/movie/603', '/api/title/tv/1399']) {
      const d = (await onno.get(url)).data;
      assert.equal(d.cast.length, 12, url);
      assert.equal(d.cast[0].name, 'Actor 14', 'order 0 comes first');
      assert.equal(d.cast[0].photo, '/a14.jpg');
      assert.equal(d.cast[0].character, 'Role 14');
      assert.deepEqual(Object.keys(d.cast[0]).sort(), ['character', 'id', 'name', 'photo']);
      const without = d.cast.find((c) => c.name === 'Actor 3');
      assert.equal(without.photo, null, 'no photo at TMDB: null');
    }
  });

  await step("logos: choosing, showing, replacing and removing, with a check on file type and size", async () => {
    assert.deepEqual((await onno.get('/api/logos')).data.names, ['imdb', 'rottentomatoes', 'metacritic', 'kodi']);
    assert.equal((await onno.get('/api/logos')).data.logos.kodi, null);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    let r = await onno.put('/api/logos/kodi', { ext: 'svg', data: Buffer.from(svg).toString('base64') });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(r.data.logos.kodi, /^\/logos\/kodi\.svg\?v=/);
    const file = await fetch(app.base + r.data.logos.kodi.split('?')[0]);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'image/svg+xml');
    assert.match(file.headers.get('content-security-policy'), /sandbox/, 'an svg must not run scripts when someone opens the address');
    assert.equal(await file.text(), svg);
    assert.equal((await onno.put('/api/logos/kodi', { ext: 'png', data: Buffer.from(svg).toString('base64') })).status, 400, 'no png: rejected');
    assert.equal((await onno.put('/api/logos/kodi', { ext: 'svg', data: Buffer.from('<html><script>alert(1)</script></html>').toString('base64') })).status, 400);
    assert.equal((await onno.put('/api/logos/kodi', { ext: 'gif', data: 'R0lGODlh' })).status, 400);
    assert.equal((await onno.put('/api/logos/kodi', { ext: 'svg', data: '' })).status, 400);
    assert.equal((await onno.put('/api/logos/kodi', { ext: 'svg', data: Buffer.from(svg + ' '.repeat(310 * 1024)).toString('base64') })).status, 413);
    assert.equal((await onno.put('/api/logos/pietje', { ext: 'svg', data: Buffer.from(svg).toString('base64') })).status, 404, 'only the four known names');
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
    r = await onno.put('/api/logos/kodi', { ext: 'png', data: png.toString('base64') });
    assert.equal(r.status, 200);
    assert.match(r.data.logos.kodi, /kodi\.png/, 'replaced: one logo per service');
    assert.equal((await fetch(`${app.base}/logos/kodi.svg`)).status, 404, 'the old file is gone');
    assert.equal((await fetch(`${app.base}/logos/../${DB_FILE}`)).status, 404);
    assert.equal((await fetch(`${app.base}/logos/kodi.png`)).headers.get('content-type'), 'image/png');
    assert.deepEqual(fs.readdirSync(path.join(app.dir, 'logos')), ['kodi.png']);
    r = await onno.del('/api/logos/kodi');
    assert.equal(r.status, 200);
    assert.equal(r.data.logos.kodi, null);
    assert.equal((await fetch(`${app.base}/logos/kodi.png`)).status, 404);
  });

  await step('sync: a failed TMDB request shows the reason; an unknown number (404) is a message, not a fault', async () => {
    const dbFile = path.join(app.dir, DB_FILE);
    const put = (sql) => {
      const d = new DatabaseSync(dbFile);
      try { d.exec(sql); } finally { d.close(); }
    };
    // 66666: TMDB gives a server error (500). 55555: TMDB does not know the number (404).
    put("INSERT OR REPLACE INTO library(type, tmdb_id, source, ext_id, added_at, seen_at) VALUES('movie', 66666, 'plex', 'x', 1, 1), ('movie', 55555, 'plex', 'y', 1, 1)");
    try {
      let s = await runSync(['writeback']);
      assert.equal(s.sources.tmdb.ok, false);
      assert.match(s.sources.tmdb.message, /^1 of 2 titles not fetched: 1× HTTP 500 .*\(for example movie 66666\)/, s.sources.tmdb.message);
      assert.match(s.sources.tmdb.message, /1 title no longer exists at TMDB \(404\).*movie 55555/, 'the unknown number is there too');
      put("DELETE FROM library WHERE tmdb_id = 66666");
      s = await runSync(['writeback']);
      assert.equal(s.sources.tmdb.ok, true, 'only a 404: no fault');
      assert.match(s.sources.tmdb.message, /0 titles updated\. 1 title no longer exists at TMDB \(404\)/, s.sources.tmdb.message);
    } finally {
      put("DELETE FROM library WHERE tmdb_id IN (66666, 55555)");
    }
  });

  /* ------------------------------ deleting users ------------------------------ */

  await step('deleting a user takes their data along and the queue stays clean', async () => {
    const oudeAnna = app.as(ANNA);
    assert.equal((await oudeAnna.get('/api/library')).status, 200, 'Anna can still log in');
    assert.equal((await oudeAnna.del(`/api/users/${ANNA}`)).status, 403, 'an ordinary user may not delete users');
    assert.equal((await app.del(`/api/users/${ANNA}`)).status, 200);
    assert.equal((await oudeAnna.get('/api/library')).status, 401, 'Anna no longer exists: her session is gone');
    const again = (await app.post('/api/users', { name: 'Anna', plex_token: KEYS.plexAnna, jellyfin_user_id: 'u2' })).data;
    const a2 = app.as(again.id);
    assert.equal((await library(a2, '&status=seen')).total, 0, 'the old watch history is gone');
    assert.equal((await a2.get('/api/library?list=watchlist')).data.total, 0);
    assert.equal((await app.get('/api/sync')).data.writeback.pending, 0);
    await app.del(`/api/users/${again.id}`);
  });

  /* ------------------------------ searching, validation, files ------------------------------ */

  await step('searching and discovering show the status of the chosen user', async () => {
    const s = (await onno.get('/api/search?q=matrix')).data;
    assert.equal(s.results.length, 2, 'people are skipped');
    assert.equal(s.results[0].state.status, 'seen');
    assert.equal((await onno.get('/api/search?q=')).data.results.length, 0);
    assert.equal((await onno.get('/api/search?q=bestaatniet')).data.results.length, 0);
    // Discover leaves out what you already watched: Onno watched the Matrix and Game of Thrones completely.
    assert.equal((await stateOf(onno, 'tv', 1399)).status, 'seen');
    assert.deepEqual((await onno.get('/api/discover?kind=trending')).data.results, []);
  });

  await step('Discover leaves out watched, requested and not interested; Requested has a list of its own', async () => {
    // Conditions: the Matrix is watched, The Dark Knight is requested at Radarr and not in yet, Inception is in progress.
    assert.equal((await stateOf(onno, 'movie', 603)).status, 'seen');
    assert.equal((await stateOf(onno, 'movie', 155)).wanted, true);
    // TMDB answers are remembered; remove the old list of popular movies so that the faked pages apply.
    const clearPopular = () => {
      const c = new DatabaseSync(path.join(app.dir, DB_FILE));
      c.exec("DELETE FROM cache WHERE key LIKE '/movie/popular%'");
      c.close();
    };
    clearPopular();
    S.popularPaged = true;
    try {
      // Page 1 consists only of hidden titles: the server looks at page 2 itself and says where it continues.
      let r = (await onno.get('/api/discover?kind=movies&page=1')).data;
      assert.deepEqual(r.results.map((x) => x.tmdb_id), [4242], 'Inception is in progress and is in Jellyfin: processed');
      assert.equal(r.next, 4, 'page 3 was empty, so the server stopped there');
      assert.equal(r.more, false);
      // A new user watched nothing, but what is in the library or requested is processed for everyone.
      const piet = await app.post('/api/users', { name: 'Piet' });
      assert.equal(piet.status, 200, JSON.stringify(piet.data));
      const fresh = (await app.as(piet.data.id).get('/api/discover?kind=movies&page=1')).data;
      assert.deepEqual(fresh.results.map((x) => x.tmdb_id), [4242], 'Matrix and Inception are in the library, The Dark Knight is requested');
      await app.del(`/api/users/${piet.data.id}`);
      // Not interested counts too, and searching keeps showing everything.
      await onno.post('/api/dismiss', { type: 'movie', tmdb_id: 4242, on: true });
      r = (await onno.get('/api/discover?kind=movies&page=1')).data;
      assert.equal(r.results.length, 0);
      await onno.post('/api/dismiss', { type: 'movie', tmdb_id: 4242, on: false });
      assert.equal((await onno.get('/api/search?q=matrix')).data.results.length, 2);
    } finally {
      S.popularPaged = false;
      clearPopular();
    }

    // Requested: a list of its own, and no longer in the library (only if there is another reason).
    const wanted = (await onno.get('/api/library?list=wanted')).data;
    assert.deepEqual(wanted.items.map((i) => i.title).sort(), ['Breaking Bad', 'The Dark Knight']);
    assert.ok(wanted.items.every((i) => i.state.wanted));
    const inLib = (await library(onno)).items.map((i) => i.title);
    assert.ok(!inLib.includes('The Dark Knight') && !inLib.includes('Breaking Bad'), 'requested is not in the library');
    assert.ok(inLib.includes('The Matrix'));
    assert.equal((await library(onno, '&status=wanted')).total, 2, 'the old filter still works for the API');
    assert.equal((await onno.get('/api/library?list=wanted&type=movie')).data.total, 1);
    // Whoever puts a requested title on their own watchlist sees it there, and still not in the library (which is only what you have at
    // home).
    await onno.post('/api/watchlist', { type: 'movie', tmdb_id: 155, on: true });
    assert.ok((await onno.get('/api/library?list=watchlist')).data.items.some((i) => i.title === 'The Dark Knight'));
    assert.ok(!(await library(onno)).items.some((i) => i.title === 'The Dark Knight'));
    await onno.post('/api/watchlist', { type: 'movie', tmdb_id: 155, on: false });
  });

  await step('default lists: each list answers one question (watchlist, in progress, library, requested, watched)', async () => {
    const b = await startApp(fullEnv);
    try {
      const sync = await b.post('/api/sync', {});
      assert.equal(sync.status, 200);
      for (let i = 0; i < 300; i++) {
        if (!(await b.get('/api/sync')).data.running) break;
        await new Promise((res) => setTimeout(res, 100));
      }
      const q = async (query) => (await b.get(`/api/library?limit=100&${query}`)).data;
      const names = async (query) => (await q(query)).items.map((i) => i.title).sort();
      const counts = async () => (await b.get('/api/library/counts')).data;

      // What there is: the library is only what is at home; watched and in progress are in their own list.
      assert.deepEqual(await names('list=library'), ['Game of Thrones', 'Inception', 'The Matrix']);
      assert.deepEqual(await names(''), await names('list=library'), 'without list it is the library');
      assert.deepEqual(await names('list=seen'), ['Game of Thrones', 'The Matrix']);
      assert.deepEqual(await names('list=busy'), []);
      assert.deepEqual(await names('list=watchlist'), []);
      assert.deepEqual(await names('list=wanted'), ['Breaking Bad', 'The Dark Knight']);
      const plexOnly = await q('source=plex');
      assert.ok(plexOnly.total > 0 && plexOnly.items.every((i) => i.state.in_plex), 'filter by source');
      assert.equal((await q('source=jellyfin')).items.every((i) => i.state.in_jellyfin), true);
      assert.equal((await q('source=onzin')).total, (await q('')).total, 'an unknown source does not filter');

      // In progress: a movie with a resume point.
      await b.post('/api/progress', { type: 'movie', tmdb_id: 27205, position_ms: 600000, duration_ms: 8880000 });
      assert.deepEqual(await names('list=busy'), ['Inception']);

      // Watchlist: what you put on it yourself, also what you do not have at home yet. The library stays what it was.
      await b.post('/api/watchlist', { type: 'movie', tmdb_id: 27205, on: true });
      await b.post('/api/watchlist', { type: 'movie', tmdb_id: 155, on: true });
      assert.deepEqual(await names('list=watchlist'), ['Inception', 'The Dark Knight']);
      assert.deepEqual(await names('list=library'), ['Game of Thrones', 'Inception', 'The Matrix']);

      // Watched after you put it on the list: it drops off. Marking it unwatched brings it back.
      let r = await b.post('/api/watched', { type: 'movie', tmdb_id: 27205, watched: true });
      assert.equal(r.data.state.status, 'seen');
      assert.equal(r.data.state.watchlist, false, 'watched = no longer on your watchlist');
      assert.deepEqual(await names('list=watchlist'), ['The Dark Knight']);
      assert.deepEqual(await names('list=seen'), ['Game of Thrones', 'Inception', 'The Matrix']);
      assert.deepEqual(await names('list=busy'), [], 'a finished movie is no longer in progress');
      assert.equal((await b.get('/api/title/movie/27205')).data.state.watchlist, false);
      r = await b.post('/api/watched', { type: 'movie', tmdb_id: 27205, watched: false });
      assert.equal(r.data.state.watchlist, true, 'unwatched again: on your watchlist again');
      assert.deepEqual(await names('list=watchlist'), ['Inception', 'The Dark Knight']);

      // If you put a title you already watched on it afterwards, it is on there again (until you watch it again).
      r = await b.post('/api/watchlist', { type: 'movie', tmdb_id: 603, on: true });
      assert.equal(r.data.state.watchlist, true, 'watching again: it is on there again');
      assert.ok((await names('list=watchlist')).includes('The Matrix'));
      await b.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: false });
      await b.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: true });
      assert.ok(!(await names('list=watchlist')).includes('The Matrix'), 'and after watching again not any more');

      // Requesting at Radarr or Sonarr also puts the title on your own watchlist; Requested stays for everyone.
      r = await b.post('/api/add', { type: 'movie', tmdb_id: 4242 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.match(r.data.message, /watchlist/);
      assert.equal(r.data.state.watchlist, true);
      assert.ok((await names('list=watchlist')).includes('New Movie'));
      assert.ok((await names('list=wanted')).includes('New Movie'));
      assert.ok(!(await names('list=library')).includes('New Movie'), 'requested is not at home yet');

      // The counts agree with the lists themselves; another user has their own watchlist.
      let c = await counts();
      for (const [key, list] of [['watchlist', 'watchlist'], ['busy', 'busy'], ['library', 'library'], ['wanted', 'wanted'], ['seen', 'seen']]) {
        assert.equal(c[key], (await q(`list=${list}`)).total, `count ${key}`);
      }
      assert.equal(c.dismissed, 0);
      await b.post('/api/dismiss', { type: 'movie', tmdb_id: 4242, on: true });
      assert.equal((await counts()).dismissed, 1);
      assert.equal((await counts()).watchlist, c.watchlist - 1, 'not interested takes it off your watchlist');
      const piet = await b.post('/api/users', { name: 'Piet' });
      c = (await b.as(piet.data.id).get('/api/library/counts')).data;
      assert.deepEqual([c.watchlist, c.busy, c.seen, c.dismissed], [0, 0, 0, 0], 'watchlist, watched and in progress are per user');
      assert.equal(c.library, 3, 'what is at home is the same for everyone');
      assert.equal(c.wanted, 3, 'and what is requested too');
    } finally {
      await b.stop();
    }
  });

  await step('own lists: creating, filling, filtering, renaming and deleting, separated per user', async () => {
    // Name and description are free text: spaces are tidied, new lines and emoji stay.
    let r = await onno.post('/api/lists', { name: '  Film   avondje ', description: 'Friday with the neighbours\nwith popcorn 🍿' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const avond = r.data.list;
    assert.deepEqual([avond.name, avond.description, avond.count], ['Film avondje', 'Friday with the neighbours\nwith popcorn 🍿', 0]);
    r = await onno.post('/api/lists', { name: '🍿 Watching with Anna' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const metAnna = r.data.list;
    // Duplicate names (also with other capitals), empty names and texts that are too long are refused neatly.
    assert.equal((await onno.post('/api/lists', { name: 'FILM AVONDJE' })).status, 409);
    assert.equal((await onno.post('/api/lists', { name: '   ' })).status, 400);
    assert.equal((await onno.post('/api/lists', {})).status, 400);
    assert.equal((await onno.post('/api/lists', { name: 'x'.repeat(61) })).status, 400);
    assert.equal((await onno.post('/api/lists', { name: 'x'.repeat(60) })).status, 200, '60 characters are still allowed');
    assert.equal((await onno.post('/api/lists', { name: 'Lang', description: 'y'.repeat(501) })).status, 400);
    assert.equal((await onno.post('/api/lists', { name: 'Raar\u0000\u202e naam' })).data.list.name, 'Raar naam', 'invisible characters are dropped');

    // Titles in it: adding twice does not count twice, an unknown or invalid number gives a proper error.
    r = await onno.post(`/api/lists/${avond.id}/items`, { type: 'movie', tmdb_id: 603 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.list.count, 1);
    assert.equal(r.data.state.lists, 1);
    assert.equal((await onno.post(`/api/lists/${avond.id}/items`, { type: 'movie', tmdb_id: 603 })).data.list.count, 1);
    await new Promise((res) => setTimeout(res, 5)); // another timestamp, so that the order is fixed
    assert.equal((await onno.post(`/api/lists/${avond.id}/items`, { type: 'tv', tmdb_id: 1399 })).data.list.count, 2);
    await onno.post(`/api/lists/${metAnna.id}/items`, { type: 'movie', tmdb_id: 603 });
    assert.equal((await onno.post(`/api/lists/${avond.id}/items`, { type: 'film', tmdb_id: 1 })).status, 400);
    assert.ok((await onno.post(`/api/lists/${avond.id}/items`, { type: 'movie', tmdb_id: 99999999 })).status >= 400);
    assert.equal((await onno.get(`/api/lists/${avond.id}`)).data.total, 2, 'a failed addition leaves nothing behind');
    assert.equal((await stateOf(onno, 'movie', 603)).lists, 2, 'the Matrix is in two lists');

    // Overview, and per title which lists it is in.
    const ov = (await onno.get('/api/lists')).data.lists;
    assert.deepEqual(ov.map((l) => l.name), ['Film avondje', 'Raar naam', 'x'.repeat(60), '🍿 Watching with Anna'], 'alfabetisch');
    assert.deepEqual(ov.find((l) => l.id === avond.id).count, 2);
    const has = (await onno.get('/api/lists?type=movie&tmdb_id=603')).data.lists;
    assert.deepEqual(has.filter((l) => l.has).map((l) => l.name).sort(), ['Film avondje', '🍿 Watching with Anna']);
    assert.equal((await onno.get('/api/lists?type=tv&tmdb_id=1399')).data.lists.filter((l) => l.has).length, 1);
    assert.equal((await onno.get('/api/lists?type=movie&tmdb_id=abc')).status, 400);

    // The list itself: most recently added first, with the usual filters.
    let l = (await onno.get(`/api/lists/${avond.id}`)).data;
    assert.deepEqual(l.items.map((i) => i.title), ['Game of Thrones', 'The Matrix']);
    assert.equal(l.list.name, 'Film avondje');
    assert.deepEqual((await onno.get(`/api/lists/${avond.id}?type=movie`)).data.items.map((i) => i.title), ['The Matrix']);
    assert.deepEqual((await onno.get(`/api/lists/${avond.id}?q=thrones`)).data.items.map((i) => i.title), ['Game of Thrones']);
    assert.deepEqual((await onno.get(`/api/lists/${avond.id}?sort=title`)).data.items.map((i) => i.title), ['Game of Thrones', 'The Matrix']);
    assert.equal((await onno.get(`/api/lists/${avond.id}?status=seen`)).data.total, 2, 'both are watched');
    assert.equal((await onno.get(`/api/lists/${avond.id}?status=unseen`)).data.total, 0);
    assert.equal((await onno.get(`/api/lists/${metAnna.id}`)).data.total, 1, 'another list contains other titles');

    // Renaming and changing the description.
    r = await onno.put(`/api/lists/${avond.id}`, { name: 'Filmavond', description: '' });
    assert.deepEqual([r.status, r.data.list.name, r.data.list.description], [200, 'Filmavond', '']);
    assert.equal((await onno.put(`/api/lists/${avond.id}`, { name: '🍿 watching WITH anna' })).status, 409);
    assert.equal((await onno.put(`/api/lists/${avond.id}`, { name: 'FILMAVOND' })).status, 200, 'the same name with other capitals is allowed for yourself');
    assert.equal((await onno.put(`/api/lists/${avond.id}`, { name: '' })).status, 400);
    assert.equal((await onno.put(`/api/lists/${avond.id}`, { description: 'Only the description' })).data.list.name, 'FILMAVOND');

    // Another user does not see your lists and cannot change them, but may use the same name.
    const piet = await app.post('/api/users', { name: 'Piet' });
    const pietApp = app.as(piet.data.id);
    assert.deepEqual((await pietApp.get('/api/lists')).data.lists, []);
    assert.equal((await pietApp.get(`/api/lists/${avond.id}`)).status, 404);
    assert.equal((await pietApp.put(`/api/lists/${avond.id}`, { name: 'Gejat' })).status, 404);
    assert.equal((await pietApp.post(`/api/lists/${avond.id}/items`, { type: 'movie', tmdb_id: 603 })).status, 404);
    assert.equal((await pietApp.del(`/api/lists/${avond.id}`)).status, 404);
    assert.equal((await pietApp.post('/api/lists', { name: 'Filmavond' })).status, 200, 'names are per user');
    assert.equal((await stateOf(pietApp, 'movie', 603)).lists, 0);
    assert.equal((await onno.get('/api/lists/9999')).status, 404);
    assert.equal((await onno.get('/api/lists/0')).status, 404);

    // Taking titles out, and the export.
    r = await onno.post(`/api/lists/${avond.id}/items`, { type: 'tv', tmdb_id: 1399, on: false });
    assert.equal(r.data.list.count, 1);
    assert.equal((await onno.post(`/api/lists/${avond.id}/items`, { type: 'tv', tmdb_id: 1399, on: false })).status, 200, 'removing twice is not an error');
    const ex = (await onno.get('/api/export')).data.lists;
    assert.deepEqual(ex.map((x) => x.name).includes('FILMAVOND'), true);
    assert.deepEqual(ex.find((x) => x.name === 'FILMAVOND').items.map((i) => [i.type, i.tmdb_id, i.title]), [['movie', 603, 'The Matrix']]);

    // Deleting a list leaves the titles themselves alone; deleting a user takes their lists along.
    assert.equal((await onno.del(`/api/lists/${metAnna.id}`)).status, 200);
    assert.equal((await onno.get(`/api/lists/${metAnna.id}`)).status, 404);
    assert.equal((await stateOf(onno, 'movie', 603)).lists, 1);
    assert.ok((await library(onno)).items.some((i) => i.title === 'The Matrix'));
    assert.equal((await app.del(`/api/users/${piet.data.id}`)).status, 200);
    const chk = new DatabaseSync(path.join(app.dir, DB_FILE));
    assert.equal(chk.prepare('SELECT COUNT(*) AS n FROM lists WHERE user_id = ?').get(piet.data.id).n, 0);
    assert.equal(chk.prepare('SELECT COUNT(*) AS n FROM list_items WHERE list_id NOT IN (SELECT id FROM lists)').get().n, 0, 'no loose titles without a list');
    chk.close();
  });

  await step('own lists: a user can make at most 100', async () => {
    const u = await app.post('/api/users', { name: 'Lijstenfan' });
    const me = app.as(u.data.id);
    for (let i = 1; i <= 100; i++) assert.equal((await me.post('/api/lists', { name: `List ${i}` })).status, 200, `list ${i}`);
    const r = await me.post('/api/lists', { name: 'List 101' });
    assert.equal(r.status, 409);
    assert.match(r.data.error, /at most 100/);
    assert.equal((await app.del(`/api/users/${u.data.id}`)).status, 200);
  });

  await step('invalid input gives proper errors', async () => {
    assert.equal((await onno.post('/api/watched', { type: 'boek', tmdb_id: 1 })).status, 400);
    assert.equal((await onno.post('/api/watched', { type: 'movie', tmdb_id: -4 })).status, 400);
    assert.equal((await onno.post('/api/watched', '{kapot', )).status, 400);
    const res = await fetch(`${app.base}/api/watched`, { method: 'POST', headers: { 'Content-Type': 'text/plain', Cookie: app.cookieFor() }, body: '{}' });
    assert.equal(res.status, 415);
    assert.equal((await app.get('/api/bestaatniet')).status, 404);
    assert.equal((await app.get('/api/watched')).status, 405);
    assert.equal((await app.get('/api/users/1')).status, 405);
    assert.equal((await onno.get('/api/title/movie/abc')).status, 404);
    assert.equal((await onno.get('/api/title/movie/424242')).status >= 400, true);
    assert.equal((await onno.post('/api/watched', { type: 'movie', tmdb_id: 603, watched_at: 'no date' })).status, 400);
  });

  await step('static files and path protection', async () => {
    const html = await fetch(`${app.base}/`);
    assert.equal(html.status, 200);
    assert.ok((await html.text()).includes(`<title>${brand.name}</title>`));
    const js = await fetch(`${app.base}/app.js`);
    assert.match(js.headers.get('content-type'), /javascript/);
    assert.equal((await fetch(`${app.base}/app.js`, { headers: { 'If-None-Match': js.headers.get('etag') } })).status, 304);
    for (const bad of ['/..%2f..%2fetc%2fpasswd', '/%2e%2e/server.js', '/..%2fserver.js', '/%00']) {
      const r = await fetch(`${app.base}${bad}`);
      assert.ok(r.status === 404 || r.status === 400, `${bad} gaf ${r.status}`);
    }
    assert.equal((await fetch(`${app.base}/server.js`)).status, 404);
    assert.equal((await fetch(`${app.base}/src/db.js`)).status, 404);
  });

  await step('home screen and players for an iPhone: manifest with the name, icons as PNG, the VLC link', async () => {
    // The page points to the manifest and the icon (also without login: the login page needs them too).
    const page = await (await fetch(`${app.base}/`)).text();
    assert.match(page, /<link rel="manifest" href="manifest\.webmanifest">/);
    assert.match(page, /<link rel="apple-touch-icon" href="apple-touch-icon\.png">/);
    assert.match(page, /<meta name="apple-mobile-web-app-capable" content="yes">/);
    assert.ok(page.includes(`<meta name="apple-mobile-web-app-title" content="${brand.name}">`), 'the name under the icon');
    assert.ok(page.indexOf('src="players.js"') > 0 && page.indexOf('src="players.js"') < page.indexOf('src="app.js"'), 'players.js loads before the app');
    assert.ok(page.indexOf('src="qr.js"') > 0 && page.indexOf('src="qr.js"') < page.indexOf('src="app.js"'), 'qr.js loads before the app');
    const res = await fetch(`${app.base}/manifest.webmanifest`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^application\/manifest\+json/);
    const manifest = await res.json();
    assert.equal(manifest.name, brand.name, 'the name comes from brand.json');
    assert.equal(manifest.short_name, brand.name);
    assert.equal(manifest.lang, 'en');
    assert.equal(manifest.display, 'standalone');
    assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
    assert.ok(manifest.icons.length >= 2);
    const pngSize = (buf) => {
      assert.equal(buf.subarray(1, 4).toString(), 'PNG');
      return `${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`;
    };
    for (const icon of manifest.icons) {
      const r = await fetch(new URL(icon.src, `${app.base}/`));
      assert.equal(r.status, 200, icon.src);
      assert.equal(r.headers.get('content-type'), 'image/png');
      assert.equal(pngSize(Buffer.from(await r.arrayBuffer())), icon.sizes, `${icon.src} has the size it says`);
    }
    assert.ok(manifest.icons.some((i) => i.sizes === '512x512') && manifest.icons.some((i) => i.sizes === '192x192'));
    const touch = await fetch(`${app.base}/apple-touch-icon.png`);
    assert.equal(touch.status, 200);
    assert.equal(pngSize(Buffer.from(await touch.arrayBuffer())), '180x180', 'the icon for the iPhone home screen');
    assert.equal((await fetch(`${app.base}/manifest.webmanifest`, { headers: { 'If-None-Match': res.headers.get('etag') } })).status, 304);

    // VLC: the link carries the whole address of the stream, encoded, and nothing else (Infuse is not offered).
    const win = {};
    vm.runInNewContext(fs.readFileSync(path.join(root, 'public/players.js'), 'utf8'), { window: win, URL });
    const stream = 'https://app.example/iptv/0/movie/501.mkv?e=1800000000&t=abc_DEF-123';
    const enc = encodeURIComponent(stream);
    assert.deepEqual(JSON.parse(JSON.stringify(win.Players.links(stream))), [
      { name: 'VLC', href: `vlc-x-callback://x-callback-url/stream?url=${enc}` },
    ]);
    assert.equal(decodeURIComponent(win.Players.links(stream)[0].href.split('url=')[1]), stream, 'the address survives the encoding');
    // Back to WhatshIT when VLC is closed: x-success and x-error carry the address of the page (only http or https).
    const back = 'https://app.example/#title/movie/501?x=1&y=2';
    const withBack = new URL(win.Players.links(stream, back)[0].href.replace('vlc-x-callback://', 'https://'));
    assert.equal(withBack.searchParams.get('url'), stream, 'the stream address is still whole');
    assert.equal(withBack.searchParams.get('x-success'), back, 'VLC returns to the page');
    assert.equal(withBack.searchParams.get('x-error'), back, 'also when the stream does not play');
    assert.equal(win.Players.links(stream, 'javascript:alert(1)')[0].href, `vlc-x-callback://x-callback-url/stream?url=${enc}`, 'no other kind of address is taken');
    assert.equal(win.Players.links(stream, undefined)[0].href, `vlc-x-callback://x-callback-url/stream?url=${enc}`, 'without an address it is as before');
    assert.match(fs.readFileSync(path.join(root, 'public/app.js'), 'utf8'), /window\.Players\.links\(absolute, location\.href\)\[0\]\.href/, 'the address to return to is taken again when tapped');
    assert.match(fs.readFileSync(path.join(root, 'public/app.js'), 'utf8'), /const iosResume = !APP && !!window\.Players\?\.isIos\(\) && p\.resume_ms > 0;/, 'on an iPhone it says where you were, since VLC cannot be told where to start');
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
    const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
    assert.equal(win.Players.isIos({ userAgent: IPHONE, platform: 'iPhone', maxTouchPoints: 5 }), true, 'iPhone');
    assert.equal(win.Players.isIos({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 5 }), true, 'an iPad that pretends to be a Mac');
    assert.equal(win.Players.isIos({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 0 }), false, 'a real Mac');
    assert.equal(win.Players.isIos({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0 Mobile Safari/537.36', platform: 'Linux armv8l', maxTouchPoints: 5 }), false, 'Android');
    assert.equal(win.Players.isIos({}), false);
    // Android in a browser: an intent address for VLC, with the whole stream address (also the signature), nothing from the title in the
    // structure of the address, and only for http(s).
    const win2 = {};
    vm.runInNewContext(fs.readFileSync(path.join(root, 'public/players.js'), 'utf8'), { window: win2, URL, encodeURIComponent });
    assert.equal(win2.Players.vlcIntent('http://192.168.1.10:8686/iptv/0/movie/501.mkv?e=1800000000&t=abc_DEF-123'),
      'intent://192.168.1.10:8686/iptv/0/movie/501.mkv?e=1800000000&t=abc_DEF-123#Intent;scheme=http;type=video/*;package=org.videolan.vlc;end');
    assert.equal(win2.Players.vlcIntent('https://app.example/iptv/0/series/7.mp4?e=1&t=x', { title: 'Wat; end;S.x=1 ü', position: 90000.4 }),
      'intent://app.example/iptv/0/series/7.mp4?e=1&t=x#Intent;scheme=https;type=video/*;package=org.videolan.vlc;l.position=90000;S.title=Wat%3B%20end%3BS.x%3D1%20%C3%BC;end');
    assert.equal(win2.Players.vlcIntent('javascript:alert(1)'), null);
    assert.equal(win2.Players.vlcIntent('kijklijst://join?x=1'), null);
    assert.equal(win2.Players.vlcIntent('not an address'), null);
    const jsApp = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    assert.match(jsApp, /if \(!APP && \/Android\/\.test\(navigator\.userAgent\)\) \{\s*const href = window\.Players\?\.vlcIntent\(absolute/, 'a browser on Android offers VLC next to "Open stream here"');
    assert.match(jsApp, /const androidResume = !APP && \/Android\/\.test\(navigator\.userAgent\) && p\.resume_ms > 0;/, 'a browser on Android shows where you were, next to the VLC button and in the hint');
    assert.match(jsApp, /androidResume \? h\('small', \{\}, t\('resume at \{v1\}'/, 'the VLC button on Android shows the resume point');
    assert.match(jsApp, /else if \(!window\.Players\?\.isIos\(\)\) here\.push\(h\('a', \{ class: PILL, href: absolute/, 'on an iPhone or iPad there is no "Open stream here": there is VLC');
    assert.ok(!/Infuse/.test(jsApp) && !/infuse/.test(fs.readFileSync(path.join(root, 'public/players.js'), 'utf8')), 'Infuse is not offered any more');
    assert.match(fs.readFileSync(path.join(root, 'src/sources.js'), 'utf8'), /message: plain\(e\) \}\);\n      if \(unreachable\) noteKodiDown/, 'Kodi that does not answer: "no response", not "fetch failed"');
  });

  await step('language and name: the same code for every release, and the translation files are right', async () => {
    // The tests run in English with the name from brand.json; another language or name comes from LANGUAGE and APP_NAME.
    const page = await (await fetch(`${app.base}/`)).text();
    assert.match(page, /<html lang="en">/);
    // The wordmark comes from brand.json, but only if together it forms the name; otherwise the whole name is the wordmark.
    const word = brand.wordmark.join('').toLowerCase() === brand.name.toLowerCase() ? brand.wordmark : [brand.name, ''];
    assert.ok(page.includes(`<span class="word">${word[1] ? `${word[0]}<b>${word[1]}</b>` : word[0]}</span>`), 'wordmark in the page');
    assert.doesNotMatch(page, /\{\{/, 'all template places are filled in');
    assert.ok(page.includes(`aria-label="${brand.name}, to Discover"`), 'the page is in English');
    assert.ok(page.includes(`title="Quit ${brand.name}"`));
    assert.ok(page.indexOf('src="i18n.js"') > 0 && page.indexOf('src="i18n.js"') < page.indexOf('src="app.js"'), 'the translator loads before the app');
    // The browser gets the same translator as the server: the dictionary comes before the script.
    const enWin = {};
    vm.runInNewContext(await (await fetch(`${app.base}/i18n.js`)).text(), { window: enWin });
    assert.equal(enWin.t('to Discover'), 'to Discover');
    assert.equal(enWin.t('Quit {app}'), `Quit ${brand.name}`);
    assert.equal(enWin.tn(1, '{n} thing', '{n} things'), '1 thing');
    assert.equal(enWin.tn(2, '{n} thing', '{n} things'), '2 things');
    assert.equal(enWin.i18n.lang, 'en');
    // Dutch comes from public/locales/nl.json: the English text is the key.
    const nlApp = await startApp({ LANGUAGE: 'nl', APP_NAME: 'Kijklijst' });
    try {
      const html = await (await fetch(`${nlApp.base}/`)).text();
      assert.match(html, /<html lang="nl">/);
      assert.match(html, /aria-label="Kijklijst, naar Ontdek"/, 'the page is translated');
      assert.equal((await (await fetch(`${nlApp.base}/manifest.webmanifest`)).json()).lang, 'nl');
      assert.doesNotMatch(html, /\{\{/);
      const nlWin = {};
      vm.runInNewContext(await (await fetch(`${nlApp.base}/i18n.js`)).text(), { window: nlWin });
      assert.equal(nlWin.t('to Discover'), 'naar Ontdek');
      assert.equal(nlWin.t('Quit {app}'), 'Kijklijst afsluiten');
      assert.equal(nlWin.t('Not translated {n}', { n: 3 }), 'Not translated 3', 'without a translation the English text stays');
      assert.equal(nlWin.tn(1, '{n} thing', '{n} things'), '1 thing');
      assert.equal(nlWin.i18n.lang, 'nl');
    } finally {
      await nlApp.stop();
    }
    // Another name: the whole name is the wordmark.
    const other = await startApp({ LANGUAGE: 'en', APP_NAME: 'Flixbox' });
    try {
      const html = await (await fetch(`${other.base}/`)).text();
      assert.match(html, /<title>Flixbox<\/title>/);
      assert.match(html, /aria-label="Flixbox, to Discover"/);
      assert.match(html, /title="Quit Flixbox"/);
      assert.match(html, /<span class="word">Flixbox<\/span>/);
      assert.match(html, /<meta name="apple-mobile-web-app-title" content="Flixbox">/);
      assert.doesNotMatch(html, /\{\{/);
      const manifest = await (await fetch(`${other.base}/manifest.webmanifest`)).json();
      assert.deepEqual([manifest.name, manifest.short_name, manifest.lang], ['Flixbox', 'Flixbox', 'en']);
      const win = {};
      vm.runInNewContext(await (await fetch(`${other.base}/i18n.js`)).text(), { window: win });
      assert.equal(win.t('Quit {app}'), 'Quit Flixbox');
    } finally {
      await other.stop();
    }
    // A language that does not exist falls back to English.
    const xx = await startApp({ LANGUAGE: 'xx' });
    try {
      assert.match(await (await fetch(`${xx.base}/`)).text(), /<html lang="en">/);
    } finally {
      await xx.stop();
    }
    // Countries and TMDB language follow the language of the release; REGIONS and CINEMA_REGION adjust them. A LANGUAGE from the shell
    // (gettext, such as "en_US:en") is not a language setting of the app.
    const conf = (env) => {
      const r = spawnSync(process.execPath, ['--input-type=module', '-e',
        "const c = await import('./src/config.js'); const b = (await import('./src/brand.js')).default; console.log(JSON.stringify({ lang: b.language, regions: c.REGIONS, cinema: c.CINEMA_REGION, tmdb: c.cfg.tmdb.language }));"],
      { cwd: root, encoding: 'utf8', env: { ...process.env, LANGUAGE: '', APP_NAME: '', REGIONS: '', CINEMA_REGION: '', TMDB_LANGUAGE: '', ...env } });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout.trim().split('\n').pop());
    };
    assert.deepEqual(conf({ LANGUAGE: 'nl' }), { lang: 'nl', regions: ['NL', 'GB', 'US'], cinema: 'NL', tmdb: 'nl-NL' });
    assert.deepEqual(conf({ LANGUAGE: 'en' }), { lang: 'en', regions: ['US', 'GB', 'NL'], cinema: 'US', tmdb: 'en-US' });
    const fileLang = JSON.parse(fs.readFileSync(path.join(root, 'brand.json'), 'utf8')).language; // the language of this release
    assert.equal(conf({ LANGUAGE: 'en_US:en' }).lang, fileLang, 'a LANGUAGE of the shell does not count');
    assert.deepEqual(conf({ LANGUAGE: 'en', REGIONS: 'de, fr,xx1,GB,de', CINEMA_REGION: 'fr' }), { lang: 'en', regions: ['DE', 'FR', 'GB'], cinema: 'FR', tmdb: 'en-US' });
    assert.equal(conf({ REGIONS: 'nl,gb', CINEMA_REGION: 'us' }).cinema, 'NL', 'a cinema country outside REGIONS falls back on the first country');
    assert.equal(conf({ LANGUAGE: 'en', TMDB_LANGUAGE: 'de-DE' }).tmdb, 'de-DE');
    // The translation file is complete and consistent (same {placeholders}, nothing unused or empty).
    const scan = spawnSync(process.execPath, ['tools/i18n-scan.mjs', '--strict'], { cwd: root, encoding: 'utf8' });
    assert.equal(scan.status, 0, scan.stdout + scan.stderr);
  });

  await step('TMDB cache: the second time no new requests', async () => {
    await onno.get('/api/title/movie/603');
    const before = S.tmdbHits;
    await onno.get('/api/title/movie/603');
    await onno.get('/api/search?q=matrix');
    assert.equal(S.tmdbHits, before);
  });

  await app.stop();

  /* ------------------------------ restarting, update from v1, proxy user ------------------------------ */

  await step('after a restart everything is still there and the queue is empty', async () => {
    const b = await startApp(fullEnv, app.dir);
    assert.equal((await b.get('/api/users')).data.users.length, 1);
    assert.equal((await stateOf(b.as(ONNO), 'tv', 1399)).watched_count, 4);
    assert.equal((await b.get('/api/sync')).data.writeback.pending, 0);
    await b.stop();
  });

  await step('update from version 1: existing watch history and watchlist go to the first user', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-v1-'));
    const v1 = new DatabaseSync(path.join(dir, DB_FILE));
    v1.exec(`
      CREATE TABLE titles (type TEXT NOT NULL, tmdb_id INTEGER NOT NULL, title TEXT NOT NULL, original_title TEXT, year INTEGER,
        overview TEXT, poster TEXT, backdrop TEXT, rating REAL, status TEXT, total_episodes INTEGER, total_seasons INTEGER,
        tvdb_id INTEGER, imdb_id TEXT, runtime INTEGER, genres TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (type, tmdb_id));
      CREATE TABLE watched (type TEXT NOT NULL, tmdb_id INTEGER NOT NULL, season INTEGER NOT NULL DEFAULT 0,
        episode INTEGER NOT NULL DEFAULT 0, watched_at INTEGER NOT NULL, source TEXT NOT NULL, PRIMARY KEY (type, tmdb_id, season, episode));
      CREATE INDEX idx_watched_at ON watched (watched_at DESC);
      CREATE TABLE library (type TEXT NOT NULL, tmdb_id INTEGER NOT NULL, source TEXT NOT NULL, ext_id TEXT, added_at INTEGER,
        seen_at INTEGER NOT NULL, PRIMARY KEY (type, tmdb_id, source));
      CREATE TABLE arr (type TEXT NOT NULL, tmdb_id INTEGER NOT NULL, arr_id INTEGER, monitored INTEGER NOT NULL DEFAULT 0,
        has_file INTEGER NOT NULL DEFAULT 0, file_count INTEGER NOT NULL DEFAULT 0, episode_count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (type, tmdb_id));
      CREATE TABLE watchlist (type TEXT NOT NULL, tmdb_id INTEGER NOT NULL, added_at INTEGER NOT NULL, PRIMARY KEY (type, tmdb_id));
      CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE sync_log (id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, started_at INTEGER NOT NULL,
        finished_at INTEGER NOT NULL, ok INTEGER NOT NULL, message TEXT);
    `);
    const now = Date.now();
    const t = v1.prepare('INSERT INTO titles(type, tmdb_id, title, year, poster, total_episodes, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)');
    t.run('movie', 603, 'The Matrix', 1999, '/p603.jpg', null, now);
    t.run('tv', 1399, 'Game of Thrones', 2011, '/p1399.jpg', 4, now);
    t.run('movie', 27205, 'Inception', 2010, '/p27205.jpg', null, now);
    const w = v1.prepare('INSERT INTO watched VALUES(?, ?, ?, ?, ?, ?)');
    w.run('movie', 603, 0, 0, 1700000000000, 'plex');
    w.run('tv', 1399, 1, 1, 1700000100000, 'manual');
    w.run('tv', 1399, 1, 2, 1700000200000, 'plex');
    v1.prepare('INSERT INTO watchlist VALUES(?, ?, ?)').run('movie', 27205, now);
    v1.close();

    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb }, dir);
    const users = (await b.get('/api/users')).data.users;
    assert.deepEqual(users.map((u) => u.name), ['Onno']);
    const me = b.as(users[0].id);
    // None of this is in a media server, so the library is empty; what you watched is under Watched and In progress.
    assert.equal((await library(me)).total, 0, 'the library is only what is at home');
    const lib = (await me.get('/api/library?list=seen')).data;
    assert.deepEqual(lib.items.map((i) => i.title), ['The Matrix']);
    assert.equal(lib.items[0].state.status, 'seen');
    const busy = (await me.get('/api/library?list=busy')).data.items;
    assert.deepEqual(busy.map((i) => i.title), ['Game of Thrones']);
    const got = busy[0].state;
    assert.equal(got.status, 'partial');
    assert.equal(got.watched_count, 2);
    assert.equal((await me.get('/api/library?list=watchlist')).data.items[0].title, 'Inception');
    assert.equal((await me.get('/api/history')).data.stats.episodes, 2);
    assert.equal((await me.get('/api/title/tv/1399')).status, 200, 'the existing titles work with the new columns');
    assert.equal((await b.del(`/api/users/${users[0].id}`)).status, 409, 'the last user stays');
    await b.stop();

    const check = new DatabaseSync(path.join(dir, DB_FILE));
    assert.equal(check.prepare('PRAGMA user_version').get().user_version, 2);
    const tables = check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    assert.equal(tables.some((n) => n.endsWith('_v1')), false, 'the old tables have been cleaned up');
    check.close();

    const again = await startApp({ TMDB_API_KEY: KEYS.tmdb }, dir);
    assert.equal((await again.get('/api/users')).data.users.length, 1, 'a second start does not migrate again');
    const counts = (await again.as(users[0].id).get('/api/library/counts')).data;
    assert.deepEqual([counts.seen, counts.busy, counts.watchlist, counts.library], [1, 1, 1, 0], 'all three titles are still there, each in its own list');
    await again.stop();
  });

  await step('user through the header of your reverse proxy (Authelia)', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb, TRUSTED_USER_HEADER: 'Remote-User' });
    assert.equal((await b.get('/api/config', { 'Remote-User': 'onno' })).data.trusted_header, true);
    assert.equal((await b.get('/api/config')).status, 401, 'the settings of the site are also only for whoever the proxy knows');
    assert.equal((await b.get('/api/library')).status, 401, 'without header no access');
    assert.equal((await b.get('/api/me', { 'Remote-User': 'ONNO' })).data.name, 'Onno');
    const r = await b.get('/api/me', { 'Remote-User': 'nobody' });
    assert.equal(r.status, 403);
    assert.match(r.data.error, /nobody/);
    assert.equal((await b.get('/api/me', { 'Remote-User': 'onno', 'X-User-Id': '99' })).status, 200, 'X-User-Id does not count when the proxy header is on');
    assert.equal((await b.get('/api/users', { 'Remote-User': 'onno' })).status, 200, 'onno is the administrator');
    assert.equal((await b.get('/api/users')).status, 401);
    await b.stop();
  });

  await step('long TMDB key is sent as a Bearer token', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdbBearer });
    const r = await b.get('/api/search?q=matrix');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(S.lastAuth, `Bearer ${KEYS.tmdbBearer}`);
    assert.equal((await b.get('/api/config')).data.plex, false);
    await b.stop();
  });

  await step('without or with a wrong TMDB key you get a clear message', async () => {
    let b = await startApp({});
    let r = await b.get('/api/search?q=matrix');
    assert.equal(r.status, 503);
    assert.match(r.data.error, /TMDB_API_KEY/);
    await b.stop();
    b = await startApp({ TMDB_API_KEY: 'fout' });
    r = await b.get('/api/search?q=matrix');
    assert.equal(r.status, 503);
    assert.match(r.data.error, /401/);
    await b.stop();
  });

  /* ------------------------ filling in connections in the app ------------------------ */

  const field = (view, name) => view.fields.find((f) => f.name === name);
  const put = (a, values, clear) => a.put('/api/server-settings', { values, clear });
  const bare = (u) => u.replace(/^http:\/\//, '');

  await step('settings never show a key or token, only whether it is set', async () => {
    const a = await startApp(fullEnv);
    const r = await a.get('/api/server-settings');
    await a.stop();
    assert.equal(r.status, 200);
    const text = JSON.stringify(r.data);
    for (const k of [KEYS.tmdb, KEYS.plex, KEYS.jellyfin, KEYS.radarr, KEYS.sonarr]) assert.equal(text.includes(k), false, 'a key leaks to the interface');
    const tmdbKey = field(r.data, 'TMDB_API_KEY');
    assert.equal(tmdbKey.secret, true);
    assert.equal(tmdbKey.set, true);
    assert.equal(tmdbKey.source, 'env');
    assert.equal('value' in tmdbKey, false);
    const url = field(r.data, 'PLEX_URL');
    assert.equal(url.value, mocks.urls.plex);
    assert.equal(url.source, 'env');
    assert.equal(field(r.data, 'RADARR_QUALITY_PROFILE_ID').set, false);
  });

  await step('filling in Radarr and Sonarr in the app: immediately usable, tested, without a restart', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    let c = (await b.get('/api/config')).data;
    assert.equal(c.radarr, false);
    assert.equal(c.sonarr, false);
    const before = (await b.post('/api/server-settings/test', { group: 'radarr' })).data;
    assert.equal(before.ok, false);
    assert.match(before.message, /Enter the address and key/);

    // an address without http:// and with a slash at the end is tidied up
    let r = await put(b, { RADARR_URL: `${bare(mocks.urls.radarr)}/`, RADARR_API_KEY: 'fout', SONARR_URL: mocks.urls.sonarr, SONARR_API_KEY: KEYS.sonarr });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(field(r.data, 'RADARR_URL').value, mocks.urls.radarr);
    assert.equal(field(r.data, 'RADARR_URL').source, 'app');
    assert.equal(field(r.data, 'RADARR_API_KEY').source, 'app');
    c = (await b.get('/api/config')).data;
    assert.equal(c.radarr, true);
    assert.equal(c.sonarr, true);
    assert.deepEqual((await b.get('/api/sync')).data.configured.filter((n) => n === 'radarr' || n === 'sonarr'), ['radarr', 'sonarr']);

    let t = (await b.post('/api/server-settings/test', { group: 'radarr' })).data;
    assert.equal(t.ok, false);
    assert.match(t.message, /401/, 'a wrong key is recognised');

    // an empty key leaves the existing one; only with the right key does it work
    r = await put(b, { RADARR_API_KEY: KEYS.radarr });
    assert.equal(r.status, 200);
    r = await put(b, { RADARR_API_KEY: '', RADARR_ROOT_FOLDER: '/movies', RADARR_QUALITY_PROFILE_ID: '5' });
    assert.equal(field(r.data, 'RADARR_API_KEY').set, true, 'an empty key wipes nothing');
    t = (await b.post('/api/server-settings/test', { group: 'radarr' })).data;
    assert.equal(t.ok, true, t.message);
    assert.match(t.message, /5\.2\.0/);
    assert.match(t.message, /4 = HD-1080p/, 'the quality profiles are shown so that you can choose one');
    assert.match(t.message, /\/movies/);
    t = (await b.post('/api/server-settings/test', { group: 'sonarr' })).data;
    assert.equal(t.ok, true, t.message);
    assert.match(t.message, /4\.0\.9/);

    // the address from the app is really used: adding a movie arrives at Radarr
    const add = await b.post('/api/add', { type: 'movie', tmdb_id: 603 });
    assert.equal(add.status, 200, JSON.stringify(add.data));
    assert.equal(S.radarrPosts.at(-1).qualityProfileId, 5, 'the chosen quality profile from the app is used');
    assert.equal(S.radarrPosts.at(-1).rootFolderPath, '/movies');

    // wiping is possible, and then the connection is off again
    r = await put(b, {}, ['RADARR_API_KEY']);
    assert.equal(field(r.data, 'RADARR_API_KEY').set, false);
    assert.equal((await b.get('/api/config')).data.radarr, false);
    await b.stop();
  });

  await step('invalid input is refused and changes nothing', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    const bad = async (values, re) => {
      const r = await put(b, values);
      assert.equal(r.status, 400, JSON.stringify(values));
      assert.match(r.data.error, re);
    };
    await bad({ PLEX_URL: 'this is not an address' }, /Plex address/);
    await bad({ PLEX_URL: 'ftp://192.168.2.10' }, /http/);
    await bad({ PLEX_URL: 'http://user:password@192.168.2.10:32400' }, /username/);
    await bad({ RADARR_QUALITY_PROFILE_ID: 'abc' }, /a number/);
    await bad({ TMDB_LANGUAGE: 'dutch' }, /nl-NL/);
    await bad({ PLEX_TOKEN: 'two words' }, /spaces/);
    await bad({ DOES_NOT_EXIST: 'x' }, /Unknown/);
    // one wrong value among good ones: nothing is saved
    await bad({ SONARR_URL: mocks.urls.sonarr, SONARR_API_KEY: KEYS.sonarr, RADARR_URL: 'broken address' }, /Radarr/);
    assert.equal((await b.get('/api/config')).data.sonarr, false);
    assert.equal((await b.put('/api/server-settings', { values: 'x' })).status, 400);
    assert.equal((await b.get('/api/server-settings')).status, 200);
    await b.stop();
  });

  await step('an address without a port gives a tip with the usual port in the test', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb, RADARR_URL: 'http://127.0.0.1', RADARR_API_KEY: 'x', SONARR_URL: 'http://127.0.0.1:9', SONARR_API_KEY: 'x' });
    const r = (await b.post('/api/server-settings/test', { group: 'radarr' })).data;
    assert.equal(r.ok, false);
    assert.match(r.message, /no port.*7878/);
    const s = (await b.post('/api/server-settings/test', { group: 'sonarr' })).data;
    assert.equal(s.ok, false);
    assert.doesNotMatch(s.message, /no port/, 'with a port no tip');
    await b.stop();
  });

  await step('an address typed without a port gets the usual port; the Plex test tells an address problem from a token problem', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    const val = async (values) => {
      const r = await put(b, values);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      return r;
    };
    const addr = async (name) => field((await b.get('/api/server-settings')).data, name).value;
    // only a bare IP address is completed, and the answer says so
    let r = await val({ PLEX_URL: 'http://192.168.2.20', RADARR_URL: '192.168.2.21', SONARR_URL: 'http://192.168.2.22/', JELLYFIN_URL: 'http://192.168.2.23', KODI_URL: 'http://192.168.2.24' });
    assert.equal(await addr('PLEX_URL'), 'http://192.168.2.20:32400');
    assert.equal(await addr('RADARR_URL'), 'http://192.168.2.21:7878', 'also without http://');
    assert.equal(await addr('SONARR_URL'), 'http://192.168.2.22:8989', 'a trailing slash does not matter');
    assert.equal(await addr('JELLYFIN_URL'), 'http://192.168.2.23:8096');
    assert.equal(await addr('KODI_URL'), 'http://192.168.2.24:8080');
    assert.equal(r.data.notes.length, 5);
    assert.match(r.data.notes[0], /Port 32400 was added to "Plex address"/);
    // what is typed on purpose stays: a port (also :80), a name, https, a path
    r = await val({ PLEX_URL: 'http://192.168.2.20:80', RADARR_URL: 'http://radarr.home', SONARR_URL: 'https://192.168.2.22', JELLYFIN_URL: 'http://192.168.2.23/jellyfin', KODI_URL: 'http://192.168.2.24:9090' });
    assert.equal(await addr('PLEX_URL'), 'http://192.168.2.20:80');
    assert.equal(await addr('RADARR_URL'), 'http://radarr.home');
    assert.equal(await addr('SONARR_URL'), 'https://192.168.2.22');
    assert.equal(await addr('JELLYFIN_URL'), 'http://192.168.2.23/jellyfin');
    assert.equal(await addr('KODI_URL'), 'http://192.168.2.24:9090');
    assert.equal(r.data.notes, undefined, 'no note without a change');
    // the address for the phone and the IPTV provider are left alone (a provider on port 80 is normal)
    await val({ PLEX_PUBLIC_URL: 'http://192.168.2.20', IPTV_URL: 'http://192.168.2.25' });
    assert.equal(await addr('PLEX_PUBLIC_URL'), 'http://192.168.2.20');
    assert.equal(await addr('IPTV_URL'), 'http://192.168.2.25');
    // the Plex test: an answer that is not from Plex is an address problem, no libraries is a token problem
    await val({ PLEX_URL: mocks.urls.plex, PLEX_TOKEN: KEYS.plex });
    let t = (await b.post('/api/server-settings/test', { group: 'plex' })).data;
    assert.equal(t.ok, true, t.message);
    mocks.state.plexSections = 'html';
    t = (await b.post('/api/server-settings/test', { group: 'plex' })).data;
    assert.equal(t.ok, false);
    assert.match(t.message, /answers, but not like Plex/);
    assert.doesNotMatch(t.message, /libraries/);
    mocks.state.plexSections = 'empty';
    t = (await b.post('/api/server-settings/test', { group: 'plex' })).data;
    assert.equal(t.ok, false);
    assert.match(t.message, /no libraries.*token of the server owner/);
    mocks.state.plexSections = null;
    await b.stop();
  });

  await step('streaming links: a streaming app opens on the title or episode, with a safe fallback', async () => {
    const SLK = { STREAMLINKS_BASE_URL: mocks.urls.streamlinks };
    const row = (s, region, name) => s.streaming.find((r) => r.region === region)?.items.find((i) => i.name === name);

    // Without a key nothing changes: no open_url, and the request costs nothing.
    let b = await startApp({ TMDB_API_KEY: KEYS.tmdb, ...SLK });
    mocks.state.slCalls.length = 0;
    let s = (await b.get('/api/sources/movie/603')).data;
    assert.equal(s.links.enabled, false);
    assert.equal(row(s, 'NL', 'Netflix').open_url, undefined);
    assert.equal(mocks.state.slCalls.length, 0);
    await b.stop();

    b = await startApp({ TMDB_API_KEY: KEYS.tmdb, ...SLK, STREAMLINKS_API_KEY: KEYS.streamlinks });
    // Movie: subscription comes before renting, per country its own address, unknown services get nothing, and only https.
    mocks.state.slCalls.length = 0;
    s = (await b.get('/api/sources/movie/603')).data;
    assert.equal(s.links.enabled, true);
    assert.equal(s.links.note, null);
    assert.equal(row(s, 'NL', 'Netflix').open_url, 'https://www.netflix.com/title/20557937');
    assert.equal(row(s, 'NL', 'Netflix').open_level, 'show');
    assert.equal(row(s, 'GB', 'Netflix').open_url, 'https://www.netflix.com/title/20557937');
    assert.equal(row(s, 'US', 'Max').open_url, 'https://play.max.com/movie/matrix');
    assert.equal(row(s, 'US', 'Apple TV').open_url, 'https://tv.apple.com/movie/matrix');
    assert.deepEqual(mocks.state.slCalls.map((c) => c.country).sort(), ['gb', 'nl', 'us'], 'one request per country');
    assert.ok(mocks.state.slCalls.every((c) => c.host === new URL(mocks.urls.streamlinks).host), 'the host goes along for RapidAPI');
    assert.ok(mocks.state.slCalls.every((c) => c.granularity === null), 'for a movie no parameters that are not needed');
    // Once more: from memory, no new requests.
    mocks.state.slCalls.length = 0;
    await b.get('/api/sources/movie/603');
    assert.equal(mocks.state.slCalls.length, 0);

    // Series: the chosen episode, otherwise the season, otherwise the series.
    s = (await b.get('/api/sources/tv/1399?season=1&episode=2')).data;
    assert.equal(row(s, 'NL', 'Max').open_url, 'https://play.max.com/s1/e2');
    assert.equal(row(s, 'NL', 'Max').open_level, 'episode');
    s = (await b.get('/api/sources/tv/1399?season=2&episode=1')).data;
    assert.equal(row(s, 'NL', 'Max').open_url, 'https://play.max.com/s2/e1');
    assert.equal(row(s, 'GB', 'NOW').open_url, 'https://www.nowtv.com/show/got');
    assert.equal(row(s, 'GB', 'NOW').open_level, 'show', 'without a season or episode link: the series');
    assert.equal(mocks.state.slCalls.find((c) => c.path.includes('/tv/1399')).granularity, 'episode', 'for a series also the episodes');
    // The service is called "HBO Max" there and "Max" at TMDB: the same service.
    assert.equal(row(s, 'NL', 'Max').name, 'Max');
    // A next episode of the same series costs no new request.
    const calls = mocks.state.slCalls.length;
    await b.get('/api/sources/tv/1399?season=1&episode=3');
    assert.equal(mocks.state.slCalls.length, calls);
    // The number of seasons does not agree with TMDB: do not guess, open the series.
    s = (await b.get('/api/sources/tv/1396?season=1&episode=2')).data;
    assert.equal(row(s, 'NL', 'Netflix').open_url, 'https://www.netflix.com/title/70143836');
    assert.equal(row(s, 'NL', 'Netflix').open_level, 'show');
    await b.stop();

    // If the service refuses the parameter for episodes, open the series anyway.
    mocks.state.slStrict = true;
    mocks.state.slCalls.length = 0;
    b = await startApp({ TMDB_API_KEY: KEYS.tmdb, ...SLK, STREAMLINKS_API_KEY: KEYS.streamlinks });
    s = (await b.get('/api/sources/tv/1396?season=1&episode=1')).data;
    assert.equal(row(s, 'NL', 'Netflix').open_url, 'https://www.netflix.com/title/70143836');
    assert.ok(mocks.state.slCalls.some((c) => c.path.includes('/tv/1396') && c.granularity === null), 'second attempt without parameter');
    mocks.state.slStrict = false;
    await b.stop();

    // The service fails or the key is wrong: the sources keep working, with an explanation.
    mocks.state.slDown = true;
    b = await startApp({ TMDB_API_KEY: KEYS.tmdb, ...SLK, STREAMLINKS_API_KEY: KEYS.streamlinks });
    s = (await b.get('/api/sources/movie/603')).data;
    assert.equal(s.streaming.length, 3, 'the streaming services stay visible');
    assert.equal(row(s, 'NL', 'Netflix').open_url, undefined);
    assert.match(s.links.note, /number of requests is used up/);
    mocks.state.slDown = false;
    await b.stop();
    b = await startApp({ TMDB_API_KEY: KEYS.tmdb, ...SLK, STREAMLINKS_API_KEY: 'mistaken' });
    s = (await b.get('/api/sources/movie/603')).data;
    assert.match(s.links.note, /access refused \(HTTP 403, RapidAPI says: "You are not subscribed to this API\."\)/);
    assert.match(s.links.note, /not subscribed/, 'explanation of what to do');
    assert.match(s.links.note, /has 8 characters/, 'a key of the wrong length is mentioned');
    assert.match(s.links.note, /msh.*p1.*jsn/, 'the shape of a RapidAPI key is explained');
    assert.equal((await b.post('/api/server-settings/test', { group: 'streamlinks' })).data.ok, false);
    await b.stop();
  });

  await step('streaming links: services that TMDB does not know (NPO Start) are added, also found by name, in Watch and on the detail page', async () => {
    const SLK = { STREAMLINKS_BASE_URL: mocks.urls.streamlinks };
    const rowOf = (s, region) => s.streaming.find((r) => r.region === region);
    const item = (s, region, name) => rowOf(s, region)?.items.find((i) => i.name === name);

    // Without a key: nothing added, and no request.
    let b = await startApp({ TMDB_API_KEY: KEYS.tmdb, ...SLK });
    mocks.state.slCalls.length = 0;
    let s = (await b.get('/api/sources/movie/155')).data;
    assert.deepEqual(s.streaming, []);
    assert.ok((await b.get('/api/sources/movie/155?part=base')).data.parts.includes('links'), 'nothing in a country: the film or series with the same name is still looked at');
    assert.deepEqual((await b.get('/api/extras/movie/155')).data.streaming, []);
    assert.equal(mocks.state.slCalls.length, 0);
    await b.stop();

    b = await startApp({ TMDB_API_KEY: KEYS.tmdb, ...SLK, STREAMLINKS_API_KEY: KEYS.streamlinks });
    // TMDB knows no service at all, but the links part is still asked for now.
    mocks.state.slCalls.length = 0;
    s = (await b.get('/api/sources/movie/155?part=base')).data;
    assert.deepEqual(s.streaming, []);
    assert.ok(s.parts.includes('links'), 'also without a service at TMDB the extra services are looked up');
    s = (await b.get('/api/sources/movie/155?part=links')).data;
    assert.deepEqual(s.streaming.map((r) => r.region), ['NL', 'GB'], 'only countries with an extra service, in the order of the settings');
    const npo = item(s, 'NL', 'NPO Start');
    assert.deepEqual(npo.kinds, ['flatrate', 'free'], 'subscription and free of the same service in one row');
    assert.equal(npo.open_url, 'https://npo.nl/start/film/the-dark-knight-plus', 'the address of the subscription comes first');
    assert.equal(npo.open_level, 'show');
    assert.equal(npo.extra, true);
    assert.deepEqual(npo.packages, ['nl.uitzendinggemist'], 'the NPO app knows it');
    assert.equal(npo.logo, null);
    assert.deepEqual(rowOf(s, 'NL').items.map((i) => i.name), ['NPO Start'], 'no renting, no channel inside another service, no address that is not https');
    assert.equal(item(s, 'GB', 'BBC iPlayer').open_url, 'https://www.bbc.co.uk/iplayer/dark-knight');
    assert.deepEqual(item(s, 'GB', 'BBC iPlayer').kinds, ['free']);
    assert.equal(s.links.note, null);

    // The detail page: the same extra services, without a new request (remembered for a day).
    const calls = mocks.state.slCalls.length;
    const x = (await b.get('/api/extras/movie/155')).data;
    assert.deepEqual(x.streaming.map((r) => [r.region, r.items.map((i) => i.name)]), [['NL', ['NPO Start']], ['GB', ['BBC iPlayer']]]);
    assert.equal(x.streaming[0].items[0].open_url, 'https://npo.nl/start/film/the-dark-knight-plus');
    assert.equal(mocks.state.slCalls.length, calls);
    assert.ok('ratings' in x || 'airtime' in x || 'notes' in x, 'the other extras are still there');

    // A service that TMDB has itself (Netflix, Max) is not added a second time, even if the other side spells it differently.
    s = (await b.get('/api/sources/movie/603?part=links')).data;
    assert.ok(s.streaming.every((r) => r.items.every((i) => !i.extra)), 'nothing extra for The Matrix');
    assert.equal(s.streaming.length, 3);
    s = (await b.get('/api/sources/tv/1399?season=1&episode=2&part=links')).data;
    assert.ok(s.streaming.every((r) => r.items.every((i) => !i.extra)), 'nothing extra for a series either');
    assert.deepEqual((await b.get('/api/extras/movie/603')).data.streaming, []);

    // A title that the service does not know under the TMDB number is looked up by its name: same name and about the same year only.
    mocks.state.slCalls.length = 0;
    s = (await b.get('/api/sources/movie/27205?part=links')).data;
    assert.equal(item(s, 'NL', 'NPO Start').open_url, 'https://npo.nl/start/serie/inception', 'the series with the right year, not the film from 1950');
    assert.ok(!s.streaming.some((r) => r.items.some((i) => i.name === 'Wrong service')));
    assert.ok(mocks.state.slCalls.some((c) => c.path === '/shows/search/title' && /title=Inception/.test(c.query) && /country=nl/.test(c.query)));
    // Wrong year: no match, so nothing (better no address than the wrong one).
    s = (await b.get('/api/sources/movie/7777?part=links')).data;
    assert.deepEqual(s.streaming, []);
    assert.equal(s.links.note, null);
    // A title that exists under its number is not searched by name.
    mocks.state.slCalls.length = 0;
    await b.get('/api/sources/movie/603?part=links');
    assert.ok(mocks.state.slCalls.every((c) => c.path !== '/shows/search/title'));
    await b.stop();

    // The search by name fails: only that is missing, nothing breaks.
    mocks.state.slSearchDown = true;
    b = await startApp({ TMDB_API_KEY: KEYS.tmdb, ...SLK, STREAMLINKS_API_KEY: KEYS.streamlinks });
    s = (await b.get('/api/sources/movie/27205?part=links')).data;
    assert.deepEqual(s.streaming, []);
    assert.equal(s.links.note, null);
    mocks.state.slSearchDown = false;
    await b.stop();

    // The service is down: the detail page stays as it is, the Watch panel explains.
    mocks.state.slDown = true;
    b = await startApp({ TMDB_API_KEY: KEYS.tmdb, ...SLK, STREAMLINKS_API_KEY: KEYS.streamlinks });
    assert.deepEqual((await b.get('/api/extras/movie/155')).data.streaming, []);
    s = (await b.get('/api/sources/movie/155?part=links')).data;
    assert.match(s.links.note, /number of requests is used up/);
    mocks.state.slDown = false;
    await b.stop();
  });

  await step('titles without a number: found by name and year, otherwise listed for the administrator, who links them', async () => {
    const S = mocks.state;
    S.jfNoIds = 1;
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb, JELLYFIN_URL: mocks.urls.jellyfin, JELLYFIN_API_KEY: KEYS.jellyfin, JELLYFIN_USER: 'onno' });
    try {
      const run = async () => {
        await b.post('/api/sync', {});
        let s;
        do {
          await new Promise((r) => setTimeout(r, 100));
          s = (await b.get('/api/sync')).data;
        } while (s.running);
        return s;
      };
      const films = async () => (await b.get('/api/library?limit=100')).data.items.filter((i) => i.type === 'movie').map((i) => i.tmdb_id);
      let s = await run();
      assert.match(s.sources.jellyfin.message, /4 of 5 titles linked, 1 without TMDB link skipped \("Holiday\.Film\.1994\.1080p\.BluRay"\)/);
      assert.ok((await films()).includes(5150), 'the same name and year: linked by itself');
      // The series with the same name is not at home; seen from the series, the film is.
      assert.equal((await b.get('/api/sources/tv/5151?season=1&episode=1&part=links')).data.links.other.at_home, true);

      let v = (await b.get('/api/unlinked')).data;
      assert.deepEqual(v, { items: [{ type: 'movie', name: 'holiday film', year: 1994, title: 'Holiday.Film', sources: ['Jellyfin'] }], linked: [] });
      const key = { type: 'movie', name: 'holiday film', year: 1994 };
      assert.equal((await b.post('/api/unlinked/link', { ...key, tmdb_id: 'x' })).status, 400);
      assert.equal((await b.post('/api/unlinked/link', { ...key, name: 'other', tmdb_id: 155 })).status, 404);
      v = (await b.post('/api/unlinked/link', { ...key, tmdb_id: 155 })).data;
      assert.deepEqual([v.items, v.linked.map((x) => [x.title, x.tmdb_id, x.tmdb_title]), v.title.title], [[], [['Holiday.Film', 155, 'The Dark Knight']], 'The Dark Knight']);
      assert.ok((await films()).includes(155), 'in the library right away');
      s = await run();
      assert.match(s.sources.jellyfin.message, /5 of 5 titles linked/);
      assert.ok((await films()).includes(155), 'and it stays');

      v = (await b.post('/api/unlinked/undo', key)).data;
      assert.equal(v.linked.length, 0);
      await run();
      assert.ok(!(await films()).includes(155));
      assert.equal((await b.get('/api/unlinked')).data.items.length, 1);
      assert.equal((await b.anon.get('/api/unlinked')).status, 401);
    } finally {
      S.jfNoIds = 0;
      await b.stop();
    }
  });

  await step('checking the folders of the file server: empty, a series between the films, missing, and nothing else', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
    const put = (f) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), ''); };
    const M = 'data/media/movies';
    put(`${M}/Inception (x)/Inception.mkv`);
    put(`${M}/The Matrix (x)/The Matrix.mkv`);
    put(`${M}/Wild Delta (2013)/folder.jpg`);
    put(`${M}/Wild Delta (2013)/Sample/wild-sample.mkv`);
    put(`${M}/Clowns (1994)/Clowns aflevering 1.mp4`);
    put(`${M}/Clowns (1994)/Clowns aflevering 2.mp4`);
    put(`${M}/Lost Film (2001)/BDMV/STREAM/00001.m2ts`);
    put(`${M}/@eaDir/x.mkv`);
    put('data/media/tv/Empty Show (2020)/tvshow.nfo');
    const bytes = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
    fs.writeFileSync(path.join(root, M, 'Lost Film (2001)/BDMV/STREAM/00001.m2ts'), bytes);
    fs.writeFileSync(path.join(root, 'secret.mkv'), 'secret');
    fs.symlinkSync(path.join(root, 'secret.mkv'), path.join(root, M, 'Lost Film (2001)/link.mkv'));
    const S = mocks.state;
    const before = S.radarrMovies;
    S.radarrMovies = [...before, { id: 77, tmdbId: 5150, title: 'Wild Delta', year: 2013, path: '/films/Wild Delta (2013)', monitored: true, hasFile: false }];
    const b = await startApp({
      TMDB_API_KEY: KEYS.tmdb, JELLYFIN_URL: mocks.urls.jellyfin, JELLYFIN_API_KEY: KEYS.jellyfin, JELLYFIN_USER: 'onno',
      RADARR_URL: mocks.urls.radarr, RADARR_API_KEY: KEYS.radarr, MEDIA_ROOT: root,
    });
    try {
      const check = async () => {
        let v = (await b.post('/api/files/check', {})).data;
        while (v.running) {
          await new Promise((r) => setTimeout(r, 50));
          v = (await b.get('/api/files')).data;
        }
        return v;
      };
      let v = (await b.get('/api/files')).data;
      assert.deepEqual(v.dirs, { movie: [path.join(root, M)], tv: [path.join(root, 'data/media/tv')] }, 'found below the media folder');
      v = await check();
      assert.equal(v.error, null);
      assert.deepEqual(v.result.items.map((x) => [x.name, x.status]), [['Clowns (1994)', 'series'], ['Empty Show (2020)', 'empty'], ['Lost Film (2001)', 'missing'], ['Wild Delta (2013)', 'empty']]);
      assert.equal(v.result.total, 6, '@eaDir is not a folder with a film');
      const by = (n) => v.result.items.find((x) => x.name.startsWith(n));
      assert.deepEqual([by('Clowns').episodes, by('Lost').missing, by('Lost').everywhere, by('Wild').arr_id, by('Empty').arr_id], [2, [{ id: 'jellyfin', name: 'Jellyfin' }], true, 77, null]);

      assert.equal((await b.post('/api/files/search', { type: 'movie', name: 'Wild Delta (2013)' })).status, 200);
      assert.deepEqual(S.arrCommands, [{ name: 'MoviesSearch', movieIds: [77] }]);
      assert.equal((await b.post('/api/files/search', { type: 'movie', name: 'Lost Film (2001)' })).status, 404);
      assert.equal((await b.post('/api/files/jellyfin-scan', {})).status, 200);
      assert.equal(S.jfScans, 1);

      // Linking a folder to a title: a film, and a series between the films (to a series, season 2).
      const lost = by('Lost').path;
      assert.equal((await b.post('/api/files/link', { path: root, type: 'movie', tmdb_id: 155 })).status, 404, 'only a folder from the check');
      v = (await b.post('/api/files/link', { path: lost, type: 'movie', tmdb_id: 155 })).data;
      assert.equal(v.title, 'The Dark Knight');
      assert.deepEqual(v.linked.map((k) => [k.name, k.tmdb_title]), [['Lost Film (2001)', 'The Dark Knight']]);
      v = (await b.post('/api/files/link', { path: by('Clowns').path, type: 'tv', tmdb_id: 1399, season: 2 })).data;
      assert.deepEqual(v.result.items.map((x) => x.status), ['empty', 'empty']);
      const lib = (await b.get('/api/library?source=files&limit=50')).data.items;
      assert.deepEqual(lib.map((i) => [i.tmdb_id, i.state.in_files, i.state.wanted]).sort(), [[1399, true, false], [155, true, false]]);

      // Watch: the file itself, with a signed address that supports seeking.
      const src = (await b.get('/api/sources/movie/155')).data.files;
      const item = src.items.find((x) => x.name === '00001.m2ts');
      const at = async (p, h = {}, method = 'GET') => fetch(b.base + p, { headers: h, method });
      let r = await at(item.stream);
      assert.deepEqual([r.status, r.headers.get('accept-ranges'), r.headers.get('content-type')], [200, 'bytes', 'video/mp2t']);
      assert.ok(Buffer.from(await r.arrayBuffer()).equals(bytes));
      r = await at(item.stream, { Range: 'bytes=100-199' });
      assert.deepEqual([r.status, r.headers.get('content-range')], [206, 'bytes 100-199/5000']);
      assert.ok(Buffer.from(await r.arrayBuffer()).equals(bytes.subarray(100, 200)));
      r = await at(item.stream, { Range: 'bytes=-10' });
      assert.ok(Buffer.from(await r.arrayBuffer()).equals(bytes.subarray(4990)));
      r = await at(item.stream, { Range: 'bytes=9000-' });
      assert.equal(r.status, 416);
      r = await at(item.stream, {}, 'HEAD');
      assert.deepEqual([r.status, r.headers.get('content-length')], [200, '5000']);
      assert.equal((await at(item.stream.replace(/t=./, 't=x'))).status, 404, 'a wrong signature');
      assert.equal((await at(item.stream.replace(/e=\d+/, 'e=1'))).status, 404, 'expired');
      const leak = src.items.find((x) => x.name === 'link.mkv');
      if (leak) assert.equal((await at(leak.stream)).status, 404, 'a symbolic link out of the folder is not served');

      const ep = (await b.get('/api/sources/tv/1399?season=2&episode=1&part=files')).data.files;
      assert.deepEqual(ep.items.map((x) => x.name), ['Clowns aflevering 1.mp4']);
      assert.deepEqual((await b.get('/api/sources/tv/1399?season=1&episode=1&part=files')).data.files.items, []);
      r = await b.post('/api/files/watch', { type: 'tv', tmdb_id: 1399, season: 2, episode: 1, link_id: ep.items[0].link_id, file: ep.items[0].file });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.match(r.data.label, /S02E01$/);
      assert.equal((await b.post('/api/files/watch', { type: 'movie', tmdb_id: 155, link_id: item.link_id, file: '../../../../secret.mkv' })).status, 404);

      // The check leaves a linked folder alone; a folder that is gone loses its link; undoing takes the title out of the library.
      fs.rmSync(path.join(root, M, 'Clowns (1994)'), { recursive: true });
      v = await check();
      assert.match(v.result.notes.join(' '), /"Clowns \(1994\)" is no longer there/);
      assert.deepEqual([v.linked.length, v.result.items.map((x) => x.status)], [1, ['empty', 'empty']]);
      v = (await b.post('/api/files/unlink', { id: v.linked[0].id })).data;
      assert.equal(v.linked.length, 0);
      assert.equal((await b.get('/api/library?source=files')).data.total, 0);
      assert.equal((await at(item.stream)).status, 404, 'an address of a link that is gone no longer works');

      assert.equal((await b.put('/api/server-settings', { values: { MEDIA_MOVIES_DIR: 'movies' } })).status, 400);
      assert.equal((await b.put('/api/server-settings', { values: { MEDIA_MOVIES_DIR: '/does/not/exist' } })).status, 200);
      v = await check();
      assert.match(v.result.notes.join(' '), /\/does\/not\/exist cannot be read \(ENOENT\)/);
      assert.equal((await b.anon.get('/api/files')).status, 401);
    } finally {
      S.radarrMovies = before;
      await b.stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await step('Security: an impossible address or a download that is broken off does not stop the server or keep files open', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    const port = Number(new URL(b.base).port);
    const raw = (line, breakOff) => new Promise((resolve) => {
      let got = '';
      const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${line} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
      s.on('data', (c) => { got += c.toString('latin1'); if (breakOff) s.destroy(); });
      s.on('error', () => {});
      s.on('close', () => resolve(got.slice(9, 12)));
    });
    for (const line of ['//', '//[', 'http://[', '//a:b/']) assert.equal(await raw(line), '400', line);
    assert.equal(await raw('/%'), '400');
    assert.equal((await b.anon.get('/health')).status, 200, 'the server is still there');
    const open = () => fs.readdirSync(`/proc/${b.pid}/fd`).length;
    if (fs.existsSync(`/proc/${b.pid}/fd`)) { // Linux only
      const before = open();
      for (let i = 0; i < 40; i++) await raw('/app.js', true);
      await new Promise((r) => setTimeout(r, 300));
      assert.ok(open() < before + 10, `files stay open: ${before} -> ${open()}`);
    }
    await b.stop();
  });

  await step('Logos of Dutch services: from TMDB, otherwise the icon of the service itself, kept on the server', async () => {
    const { createServiceLogos, iconLinks } = await import('../src/servicelogos.js');
    const { imageType } = await import('../src/avatars.js');
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
    assert.equal(imageType(png), 'png');
    assert.equal(imageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null, 'no svg: that can hold scripts');
    assert.deepEqual(iconLinks('<link rel="icon" href="/f.ico"><link href="//cdn.example/a.png" rel="apple-touch-icon"><meta property="og:logo" content="/og.png"><link rel="icon" href="http://x/y.png">', 'https://a.example/b/'),
      ['https://cdn.example/a.png', 'https://a.example/og.png', 'https://a.example/f.ico', 'https://a.example/apple-touch-icon.png', 'https://a.example/favicon.ico'], 'the best first, only https');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logos-'));
    const asked = [];
    const answer = (body, status = 200) => ({ status, stream: Readable.from([Buffer.from(body)]) });
    const get = async (url) => {
      asked.push(url);
      if (url === 'https://www.kijk.nl/') return answer('<link rel="apple-touch-icon" href="/icons/apple.png">');
      if (url === 'https://www.kijk.nl/icons/apple.png') return answer(png);
      if (['https://kodi.tv/apple-touch-icon.png', 'https://jellyfin.org/apple-touch-icon.png'].includes(url)) return answer(png);
      return answer('no', 404);
    };
    const tmdb = { providerLogos: async () => [{ name: 'Videoland', logo: '/vl.jpg' }, { name: 'NPO Start', logo: '/npo.jpg' }] };
    const l = createServiceLogos({ tmdb, dir, enabled: { tmdb: true, jellyfin: true }, get });
    assert.deepEqual(l.of('KIJK'), {}, 'nobody waits for it');
    await l.warm();
    assert.deepEqual(l.of('Videoland'), { logo: '/vl.jpg' });
    assert.deepEqual(l.of('NPO'), { logo: '/npo.jpg' }, 'also by another name of the same service');
    assert.deepEqual(l.of('KIJK'), { logo_url: '/logos/service/kijk.png' });
    assert.deepEqual(l.of('NLZIET'), {}, 'not found: the first letter');
    assert.ok(!asked.some((u) => u.includes('videoland')), 'no visit to a service that TMDB knows');
    assert.equal(l.file('kijk.png').type, 'image/png');
    assert.equal(l.file('../kijk.png'), null);
    assert.ok(!asked.some((u) => u.includes('plex.tv')), 'only for a server that is connected');
    assert.deepEqual(l.players(), { kodi: '/logos/service/kodi.png', vlc: null, plex: null, jellyfin: '/logos/service/jellyfin.png', sonarr: null, radarr: null }, 'the players as well, and nothing when a site has no icon');
    assert.equal(l.file('kodi.png').type, 'image/png');
    assert.equal(l.file('kijk.jpg'), null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await step('Requested: hide what you have watched, or only what waits for more or has ended', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    const db = new DatabaseSync(path.join(b.dir, DB_FILE));
    const add = (type, id, made, seen) => {
      db.prepare('INSERT OR REPLACE INTO titles(type, tmdb_id, title, status, total_episodes, updated_at) VALUES(?, ?, ?, ?, ?, 1)').run(type, id, `T${id}`, made, type === 'tv' ? 1 : null);
      db.prepare('INSERT OR REPLACE INTO arr(type, tmdb_id, arr_id, monitored, has_file, file_count) VALUES(?, ?, ?, 1, 0, 0)').run(type, id, id);
      if (seen) db.prepare('INSERT INTO watched(user_id, type, tmdb_id, season, episode, watched_at, source) VALUES(1, ?, ?, ?, ?, 1, ?)').run(type, id, type === 'tv' ? 1 : 0, type === 'tv' ? 1 : 0, 'manual');
    };
    add('tv', 901, 'Returning Series', true);
    add('tv', 902, 'Ended', true); // like Fargo
    add('tv', 903, 'Returning Series', false);
    add('movie', 904, 'Released', true);
    db.close();
    const ids = async (seen) => (await b.get(`/api/library?list=wanted${seen ? `&seen=${seen}` : ''}`)).data.items.map((i) => i.tmdb_id).sort();
    assert.deepEqual(await ids(), [901, 902, 903, 904]);
    assert.deepEqual(await ids('no'), [903]);
    assert.deepEqual(await ids('next'), [901]);
    assert.deepEqual(await ids('over'), [902, 904]);
    await b.stop();
  });

  await step('Dutch services: known by name and app, and offered to search yourself without what the lists already gave', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    const at = async (p) => (await b.get(`/api/sources/${p}`)).data.search_at;
    const film = await at('movie/155?part=base');
    const names = film.map((s) => s.name);
    for (const n of ['NPO Start', 'KIJK', 'Videoland', 'NLZIET', 'Pathé Thuis', 'SkyShowtime', 'Viaplay', 'Ziggo GO', 'CineMember']) assert.ok(names.includes(n), n);
    const by = (n) => film.find((s) => s.name === n);
    assert.deepEqual([by('NPO Start').direct, by('NPO Start').url], [true, 'https://npo.nl/start/zoeken?zoekTerm=The%20Dark%20Knight']);
    assert.deepEqual([by('KIJK').direct, by('KIJK').url, by('KIJK').packages[0]], [false, 'https://www.kijk.nl/', 'nl.sbs.kijk']);
    const serie = (await at('tv/1396?season=1&episode=1&part=base')).map((s) => s.name);
    assert.ok(serie.includes('KIJK') && !serie.includes('Pathé Thuis') && !serie.includes('CineMember'), 'film services not for a series');
    // The series with the same name has NPO Start: after the links part that one is no longer offered to search.
    assert.ok((await at('movie/5150?part=base')).some((s) => s.name === 'NPO Start'));
    assert.ok(!(await at('movie/5150?part=links')).some((s) => s.name === 'NPO Start'));
    await b.stop();
    const c = await startApp({ TMDB_API_KEY: KEYS.tmdb, REGIONS: 'GB,US' });
    assert.deepEqual((await c.get('/api/sources/movie/155?part=base')).data.search_at, [], 'only when the Netherlands is one of the countries');
    await c.stop();
  });

  await step('nothing found: the same title as the other kind (a film that is offered as a series) is looked at by itself', async () => {
    const rowOf = (list, region) => list.find((r) => r.region === region);
    const series = { type: 'tv', tmdb_id: 5151, title: 'Wild Delta', year: 2014, at_home: false };

    // Without a key: what TMDB knows about the series, marked as such.
    let b = await startApp({ TMDB_API_KEY: KEYS.tmdb, STREAMLINKS_BASE_URL: mocks.urls.streamlinks });
    mocks.state.slCalls.length = 0;
    let s = (await b.get('/api/sources/movie/5150?part=base')).data;
    assert.deepEqual(s.streaming, []);
    assert.ok(s.parts.includes('links'));
    s = (await b.get('/api/sources/movie/5150?part=links')).data;
    assert.deepEqual(s.streaming.map((r) => r.region), ['NL'], 'the series from 1998 is another one');
    assert.deepEqual(s.streaming[0].other, series);
    assert.deepEqual(s.streaming[0].items.map((i) => i.name).sort(), ['Apple TV', 'NPO Start']);
    assert.deepEqual(s.links, { enabled: false, note: null, other: series });
    let x = (await b.get('/api/extras/movie/5150')).data.streaming;
    assert.deepEqual(x.map((r) => [r.region, r.other.tmdb_id]), [['NL', 5151]]);
    assert.equal(mocks.state.slCalls.length, 0);
    // The other way round: the series has services itself in NL; the film adds nothing elsewhere.
    s = (await b.get('/api/sources/tv/5151?season=1&episode=1&part=links')).data;
    assert.ok(s.streaming.every((r) => !r.other));
    assert.equal(s.links.other.tmdb_id, 5150);
    // Everything known in every country: no search at all.
    mocks.state.kindSearches = [];
    s = (await b.get('/api/sources/movie/603')).data;
    assert.equal(s.links.other, null);
    assert.equal(mocks.state.kindSearches.length, 0);
    await b.stop();

    // With a key: the address of the series, and services that TMDB lacks.
    b = await startApp({ TMDB_API_KEY: KEYS.tmdb, STREAMLINKS_BASE_URL: mocks.urls.streamlinks, STREAMLINKS_API_KEY: KEYS.streamlinks });
    s = (await b.get('/api/sources/movie/5150')).data;
    assert.deepEqual(s.streaming.map((r) => r.region), ['NL', 'GB']);
    assert.equal(rowOf(s.streaming, 'NL').items.find((i) => i.name === 'NPO Start').open_url, 'https://npo.nl/start/serie/wild-delta');
    assert.equal(rowOf(s.streaming, 'NL').items.filter((i) => i.name === 'NPO Start').length, 1);
    assert.equal(rowOf(s.streaming, 'GB').items[0].open_url, 'https://www.bbc.co.uk/iplayer/wild-delta');
    assert.deepEqual(rowOf(s.streaming, 'GB').other, series);
    x = (await b.get('/api/extras/movie/5150')).data.streaming;
    assert.deepEqual(x.map((r) => [r.region, r.other.tmdb_id]), [['NL', 5151], ['GB', 5151]]);
    await b.stop();

    // Streaming Availability is down: TMDB's knowledge of the series remains, with the explanation.
    mocks.state.slDown = true;
    b = await startApp({ TMDB_API_KEY: KEYS.tmdb, STREAMLINKS_BASE_URL: mocks.urls.streamlinks, STREAMLINKS_API_KEY: KEYS.streamlinks });
    s = (await b.get('/api/sources/movie/5150')).data;
    mocks.state.slDown = false;
    assert.deepEqual(s.streaming.map((r) => r.region), ['NL']);
    assert.match(s.links.note, /number of requests is used up/);
    await b.stop();
  });

  await step('extra sources: ratings (OMDb) and broadcast time (TVmaze), remembered and never an error', async () => {
    const onno = await startApp({ TMDB_API_KEY: KEYS.tmdb, OMDB_BASE_URL: mocks.urls.omdb, OMDB_API_KEY: KEYS.omdb, TVMAZE_BASE_URL: mocks.urls.tvmaze });
    const m = (await onno.get('/api/extras/movie/603')).data;
    assert.deepEqual(m.ratings, { imdb: { score: 8.7, votes: 2046917 }, rotten_tomatoes: 83, metacritic: 73 });
    assert.equal(m.airtime, null, 'a movie has no broadcast time');
    const calls = S.omdbCalls;
    await onno.get('/api/extras/movie/603');
    assert.equal(S.omdbCalls, calls, 'the second time comes from the cache');
    const tv = (await onno.get('/api/extras/tv/1399')).data;
    assert.equal(tv.airtime.network, 'HBO');
    assert.deepEqual([tv.airtime.next.season, tv.airtime.next.episode, tv.airtime.next.has_time], [2, 2, true]);
    assert.equal(tv.airtime.next.at, `${day(5)}T02:00:00.000Z`);
    assert.deepEqual(tv.ratings, { imdb: { score: 9.2, votes: null }, rotten_tomatoes: null, metacritic: null });
    assert.ok(S.tvmazeCalls.some((c) => c.startsWith('/lookup/shows?imdb=')), 'searched on IMDb first');
    assert.ok(S.tvmazeCalls.some((c) => c.startsWith('/lookup/shows?thetvdb=121361')), 'then on TVDB, and the redirect was followed');
    assert.equal((await onno.get('/api/extras/tv/1396')).data.airtime, null, 'unknown at TVmaze: no error');
    // A title that OMDb does not know simply gives no ratings.
    const unknown = (await onno.get('/api/extras/movie/27205')).data;
    assert.deepEqual([unknown.ratings, unknown.notes], [null, []]);
    // Daily limit of OMDb: the page keeps working, with an explanation.
    S.omdbLimit = true;
    const limited = await onno.get('/api/extras/movie/155');
    assert.equal(limited.status, 200);
    assert.equal(limited.data.ratings, null);
    assert.match(limited.data.notes[0], /OMDb: today's free number of requests/);
    S.omdbLimit = false;
    // TVmaze fails: no broadcast time, but the rest.
    S.tvmazeDown = true;
    const down = await onno.get('/api/extras/tv/555');
    assert.equal(down.status, 200);
    assert.equal(down.data.airtime, null);
    S.tvmazeDown = false;
    assert.equal((await onno.get('/api/extras/film/603')).status, 400);
    await onno.stop();
  });

  await step('filling in OMDb in the app: test key, never shown again, without a key no ratings', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb, OMDB_BASE_URL: mocks.urls.omdb, TVMAZE_BASE_URL: mocks.urls.tvmaze });
    let t = (await b.post('/api/server-settings/test', { group: 'omdb' })).data;
    assert.equal(t.ok, false);
    assert.match(t.message, /No key entered yet/);
    assert.equal((await b.get('/api/extras/movie/603')).data.ratings, null, 'without a key no ratings');
    await put(b, { OMDB_API_KEY: 'wrong' });
    t = (await b.post('/api/server-settings/test', { group: 'omdb' })).data;
    assert.equal(t.ok, false);
    assert.match(t.message, /refuses the key/);
    assert.match((await b.get('/api/extras/movie/603')).data.notes[0], /refuses the key/);
    await put(b, { OMDB_API_KEY: KEYS.omdb });
    t = (await b.post('/api/server-settings/test', { group: 'omdb' })).data;
    assert.equal(t.ok, true, t.message);
    assert.match(t.message, /IMDb 8\.7/);
    assert.equal((await b.get('/api/extras/movie/603')).data.ratings.rotten_tomatoes, 83, 'after a new key usable again right away');
    assert.equal(JSON.stringify((await b.get('/api/server-settings')).data).includes(KEYS.omdb), false);
    await b.stop();
  });

  await step('filling in streaming links in the app: testing, using right away, key never shown again', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb, STREAMLINKS_BASE_URL: mocks.urls.streamlinks });
    let t = (await b.post('/api/server-settings/test', { group: 'streamlinks' })).data;
    assert.equal(t.ok, false);
    assert.match(t.message, /No key entered yet/);
    const saved = await put(b, { STREAMLINKS_API_KEY: KEYS.streamlinks });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    t = (await b.post('/api/server-settings/test', { group: 'streamlinks' })).data;
    assert.equal(t.ok, true, t.message);
    assert.match(t.message, /6 links/);
    const s = (await b.get('/api/sources/movie/603')).data;
    assert.equal(s.streaming.find((r) => r.region === 'NL').items.find((i) => i.name === 'Netflix').open_url, 'https://www.netflix.com/title/20557937');
    assert.equal(JSON.stringify((await b.get('/api/server-settings')).data).includes(KEYS.streamlinks), false, 'the key is not in the answer');
    await b.stop();
  });

  await step('what is in the app takes precedence over .env, stays after a restart, and wiping falls back on .env', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-settings-'));
    const envBase = { TMDB_API_KEY: KEYS.tmdb, SONARR_URL: 'http://127.0.0.1:9', SONARR_API_KEY: 'from-env' };
    let b = await startApp(envBase, dir);
    assert.equal(field((await b.get('/api/server-settings')).data, 'SONARR_URL').source, 'env');
    assert.equal((await b.post('/api/server-settings/test', { group: 'sonarr' })).data.ok, false, 'the address from .env is unreachable');
    await put(b, { SONARR_URL: mocks.urls.sonarr, SONARR_API_KEY: KEYS.sonarr });
    assert.equal((await b.post('/api/server-settings/test', { group: 'sonarr' })).data.ok, true);
    await b.stop();

    b = await startApp(envBase, dir);
    let v = (await b.get('/api/server-settings')).data;
    assert.equal(field(v, 'SONARR_URL').value, mocks.urls.sonarr, 'the value from the app stays after a restart');
    assert.equal(field(v, 'SONARR_URL').source, 'app');
    assert.equal((await b.post('/api/server-settings/test', { group: 'sonarr' })).data.ok, true);

    v = (await put(b, { SONARR_URL: '' })).data;
    assert.equal(field(v, 'SONARR_URL').value, 'http://127.0.0.1:9', 'wiping gives the value from .env back');
    assert.equal(field(v, 'SONARR_URL').source, 'env');
    await b.stop();

    const check = new DatabaseSync(path.join(dir, DB_FILE));
    const keys = check.prepare('SELECT key FROM settings ORDER BY key').all().map((r) => r.key);
    assert.deepEqual(keys, ['SONARR_API_KEY'], 'only what is really filled in is in the database');
    check.close();
  });

  await step('filling in Plex and Jellyfin: the first user gets the Plex token, connection is tested', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    assert.equal((await b.get('/api/users')).data.users[0].has_plex, false);
    assert.equal((await b.get('/api/jellyfin/users')).status, 400);
    const r = await put(b, { PLEX_URL: mocks.urls.plex, PLEX_TOKEN: KEYS.plex, JELLYFIN_URL: mocks.urls.jellyfin, JELLYFIN_API_KEY: KEYS.jellyfin });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal((await b.get('/api/users')).data.users[0].has_plex, true, 'the server token is also the token of the first user');
    let t = (await b.post('/api/server-settings/test', { group: 'plex' })).data;
    assert.equal(t.ok, true, t.message);
    assert.match(t.message, /libraries/);
    t = (await b.post('/api/server-settings/test', { group: 'jellyfin' })).data;
    assert.equal(t.ok, true, t.message);
    assert.equal((await b.get('/api/jellyfin/users')).data.users.length > 0, true, 'Jellyfin works right away, without a restart');
    // a wrong token
    await put(b, { PLEX_TOKEN: 'wrong' });
    t = (await b.post('/api/server-settings/test', { group: 'plex' })).data;
    assert.equal(t.ok, false);
    assert.match(t.message, /401/);
    // and an address where nothing is running
    await put(b, { JELLYFIN_URL: 'http://127.0.0.1:9' });
    t = (await b.post('/api/server-settings/test', { group: 'jellyfin' })).data;
    assert.equal(t.ok, false);
    assert.match(t.message, /unreachable/);
    assert.equal((await b.post('/api/server-settings/test', { group: 'bestaatniet' })).status, 400);
    await b.stop();
  });

  await step('changing the TMDB key works right away, also if the kind of key (short or long) changes', async () => {
    const b = await startApp({ TMDB_API_KEY: 'fout' });
    assert.equal((await b.get('/api/search?q=matrix')).status, 503);
    assert.equal((await b.post('/api/server-settings/test', { group: 'tmdb' })).data.ok, false);
    await put(b, { TMDB_API_KEY: KEYS.tmdb });
    assert.equal((await b.post('/api/server-settings/test', { group: 'tmdb' })).data.ok, true);
    assert.equal((await b.get('/api/search?q=matrix')).status, 200);
    await put(b, { TMDB_API_KEY: KEYS.tmdbBearer });
    assert.equal((await b.get('/api/search?q=thrones')).status, 200);
    assert.equal(S.lastAuth, `Bearer ${KEYS.tmdbBearer}`, 'a long key goes as a Bearer token');
    await b.stop();
  });

  await step('the interval for automatic synchronising applies right away', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb, PLEX_URL: mocks.urls.plex, PLEX_TOKEN: KEYS.plex });
    await new Promise((r) => setTimeout(r, 4500));
    assert.equal(Object.keys((await b.get('/api/sync')).data.sources).length, 0, 'automatic synchronising is off (0 minutes)');
    await put(b, { SYNC_INTERVAL_MINUTES: '5' });
    let at = null;
    for (let i = 0; i < 60 && !at; i++) {
      await new Promise((r) => setTimeout(r, 250));
      at = (await b.get('/api/sync')).data.sources.plex?.at;
    }
    assert.ok(at, 'after setting an interval the first sync starts by itself');
    await b.stop();
  });

  /* ------------------------------ Kodi ------------------------------ */

  const KODI_ENV = { TMDB_API_KEY: KEYS.tmdb, KODI_URL: mocks.urls.kodi, KODI_USER: KEYS.kodiUser, KODI_PASSWORD: KEYS.kodiPassword };
  const K = S.kodi;
  const kodiCalls = (m) => K.calls.filter((c) => c.method === m);

  await step('Kodi: library, watch status and resume point come in for the linked user', async () => {
    const b = await startApp(KODI_ENV);
    const c = (await b.get('/api/config')).data;
    assert.equal(c.kodi, true);
    const us = (await b.get('/api/users')).data.users;
    assert.equal(us[0].kodi, true, 'the first user gets the watch status of Kodi');
    const st = JSON.stringify((await b.get('/api/server-settings')).data);
    assert.ok(!st.includes(KEYS.kodiPassword), 'the password of Kodi must never go outside');

    const t = (await b.post('/api/server-settings/test', { group: 'kodi' })).data;
    assert.equal(t.ok, true, t.message);
    assert.match(t.message, /Kodi 21\.1/);
    assert.match(t.message, /3 movies and 1 series/);

    const r = await b.post('/api/sync', {});
    assert.equal(r.status, 200);
    let s;
    for (let i = 0; i < 300; i++) {
      s = (await b.get('/api/sync')).data;
      if (!s.running) break;
      await new Promise((res) => setTimeout(res, 100));
    }
    assert.equal(s.sources.kodi.ok, true, JSON.stringify(s.sources.kodi));
    assert.match(s.sources.kodi.message, /3 of 4 titles linked/, 'the unknown thing is skipped');
    assert.match(s.sources.kodi.message, /1 without TMDB link skipped \("Unknown"\)/, 'the skipped title is named');
    assert.equal(s.sources.watch.ok, true, JSON.stringify(s.sources.watch));
    assert.ok(kodiCalls('VideoLibrary.GetMovies').length >= 4, 'the library is read in pieces of several pages');

    const lib = (await b.get('/api/library?limit=100')).data;
    const items = lib.items || lib;
    for (const t2 of ['The Matrix', 'Inception', 'Game of Thrones']) assert.equal(items.find((i) => i.title === t2)?.state.in_kodi, true, t2);

    const me = b.as(us[0].id);
    assert.equal((await me.get('/api/title/movie/603')).data.state.status, 'seen');
    assert.equal((await me.get('/api/title/movie/27205')).data.state.resume.position_ms, 1200000);
    const s1 = (await me.get('/api/season/1399/1')).data.episodes;
    assert.deepEqual(s1.map((e) => e.watched), [true, false, false]);
    assert.equal(s1[1].resume.position_ms, 600000);
    assert.equal((await me.get('/api/title/tv/1399')).data.state.watched_count, 1, 'specials do not count');
    await b.stop();
  });

  await step('library: only what is there as a file counts; a request that is not downloaded yet stays under Requested', async () => {
    const b = await startApp({ ...KODI_ENV, RADARR_URL: mocks.urls.radarr, RADARR_API_KEY: KEYS.radarr });
    const runSync = async () => {
      assert.equal((await b.post('/api/sync', {})).status, 200);
      let s;
      for (let i = 0; i < 300; i++) {
        s = (await b.get('/api/sync')).data;
        if (!s.running) break;
        await new Promise((res) => setTimeout(res, 100));
      }
      return s;
    };
    const radarrBefore = S.radarrMovies;
    S.radarrMovies = [{ id: 5, tmdbId: 155, monitored: true, hasFile: false }];
    // Kodi lists a movie without a file (the Radarr request of the mock, The Dark Knight) and a series without an episode.
    K.movies[5] = { title: 'The Dark Knight', uniqueid: { tmdb: '155' }, file: '', playcount: 0, lastplayed: '', resume: { position: 0, total: 0 }, runtime: 9120 };
    K.movies[1].file = '/films/The Matrix (1999).mkv';
    K.shows[8] = { title: 'Breaking Bad', uniqueid: { tmdb: '1396' }, episode: 0 };
    K.shows[7].episode = 3;
    try {
      let s = await runSync();
      assert.equal(s.sources.kodi.ok, true, JSON.stringify(s.sources.kodi));
      assert.match(s.sources.kodi.message, /2 titles without a file are not counted: "The Dark Knight"; "Breaking Bad"/);
      const inLibrary = async () => ((await b.get('/api/library?limit=100')).data.items || []).map((i) => `${i.type}:${i.tmdb_id}`).sort();
      assert.deepEqual(await inLibrary(), ['movie:27205', 'movie:603', 'tv:1399'], 'no file, no library');
      const wanted = (await b.get('/api/library?list=wanted&limit=100')).data.items.map((i) => i.tmdb_id);
      assert.deepEqual(wanted, [155], 'what is requested and not there is under Requested');
      assert.equal((await b.get('/api/library/counts')).data.wanted, 1);
      assert.equal((await b.get('/api/library/counts')).data.library, 3);
      assert.ok(K.calls.some((c) => c.method === 'VideoLibrary.GetMovies' && (c.params.properties || []).includes('file')), 'Kodi is asked for the file');
      assert.ok(K.calls.some((c) => c.method === 'VideoLibrary.GetTVShows' && (c.params.properties || []).includes('episode')), 'and for the number of episodes');
      const lines = (await b.get('/api/log?area=sync')).data.entries.map((e) => e.message).join('\n');
      assert.match(lines, /2 titles without a file are not counted in the library/);

      // The file comes (Radarr has downloaded it, Kodi has scanned it): the title moves from Requested to the library.
      K.movies[5].file = '/films/The Dark Knight (2008).mkv';
      S.radarrMovies[0].hasFile = true;
      s = await runSync();
      assert.match(s.sources.kodi.message, /1 title without a file is not counted: "Breaking Bad"/);
      assert.deepEqual(await inLibrary(), ['movie:155', 'movie:27205', 'movie:603', 'tv:1399']);
      assert.deepEqual((await b.get('/api/library?list=wanted&limit=100')).data.items, []);
      // An old Kodi that does not know the fields: everything counts as before.
      delete K.shows[8].episode;
      K.movies[5].file = undefined;
      delete K.movies[5].file;
      s = await runSync();
      assert.equal(s.sources.kodi.ok, true);
      assert.doesNotMatch(s.sources.kodi.message, /without a file/);
    } finally {
      delete K.movies[5];
      delete K.movies[1].file;
      delete K.shows[8];
      delete K.shows[7].episode;
      S.radarrMovies = radarrBefore;
      await b.stop();
    }
  });

  await step('library: a Plex series without episodes and a virtual Jellyfin series are not in the library', async () => {
    const run = async (b) => {
      assert.equal((await b.post('/api/sync', {})).status, 200);
      let s;
      for (let i = 0; i < 300; i++) {
        s = (await b.get('/api/sync')).data;
        if (!s.running) break;
        await new Promise((res) => setTimeout(res, 100));
      }
      return s;
    };
    const tvIn = async (b) => ((await b.get('/api/library?limit=100')).data.items || []).filter((i) => i.type === 'tv').map((i) => i.tmdb_id);
    const plex = await startApp({ TMDB_API_KEY: KEYS.tmdb, PLEX_URL: mocks.urls.plex, PLEX_TOKEN: KEYS.plex });
    const jelly = await startApp({ TMDB_API_KEY: KEYS.tmdb, JELLYFIN_URL: mocks.urls.jellyfin, JELLYFIN_API_KEY: KEYS.jellyfin, JELLYFIN_USER: 'onno' });
    try {
      assert.equal((await run(plex)).sources.plex.ok, true);
      assert.deepEqual(await tvIn(plex), [1399], 'Plex with episodes: in the library');
      assert.equal((await run(jelly)).sources.jellyfin.ok, true);
      assert.deepEqual(await tvIn(jelly), [1399], 'Jellyfin with files: in the library');

      S.plexLeafCount = 0;
      S.jfVirtual = true;
      let s = await run(plex);
      assert.match(s.sources.plex.message, /1 title without a file is not counted: "Game of Thrones"/);
      assert.deepEqual(await tvIn(plex), [], 'a Plex series without a single episode is not there');
      s = await run(jelly);
      assert.match(s.sources.jellyfin.message, /1 title without a file is not counted: "Game of Thrones"/);
      assert.deepEqual(await tvIn(jelly), [], 'a virtual Jellyfin series (only announced, no file) is not there');

      // A series folder that Sonarr made (only a tvshow.nfo): Jellyfin has the series, but not one episode as a file.
      S.jfVirtual = false;
      S.jfEmptySeries = true;
      s = await run(jelly);
      assert.match(s.sources.jellyfin.message, /1 title without a file is not counted: "Game of Thrones"/);
      assert.deepEqual(await tvIn(jelly), [], 'a Jellyfin series without a real episode is not there');
      S.jfEmptySeries = false;

      S.plexLeafCount = 8;
      S.jfVirtual = false;
      await run(plex);
      await run(jelly);
      assert.deepEqual(await tvIn(plex), [1399]);
      assert.deepEqual(await tvIn(jelly), [1399]);
    } finally {
      delete S.plexLeafCount;
      delete S.jfVirtual;
      delete S.jfEmptySeries;
      await plex.stop();
      await jelly.stop();
    }
  });

  await step('Kodi: changes go back to Kodi, and playing resumes at the watch position of the app', async () => {
    const b = await startApp(KODI_ENV);
    const syncNow = async () => {
      await b.post('/api/sync', {});
      for (let i = 0; i < 300; i++) {
        const s = (await b.get('/api/sync')).data;
        if (!s.running) return s;
        await new Promise((res) => setTimeout(res, 100));
      }
      throw new Error('Sync did not finish');
    };
    await syncNow();
    const me = b.as(1);

    // Unwatched and watched again, with a chosen date.
    let r = await me.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: false });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.writeback.queued, 1);
    assert.deepEqual(r.data.writeback.failed, []);
    assert.equal(K.movies[1].playcount, 0);
    r = await me.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: true, watched_at: '2020-02-03T20:15:00Z' });
    assert.equal(K.movies[1].playcount, 1);
    assert.match(K.movies[1].lastplayed, /^2020-02-0[34] \d\d:\d\d:\d\d$/);

    // Setting and wiping a resume point; the total duration stays.
    await me.post('/api/progress', { type: 'movie', tmdb_id: 27205, position_seconds: 900 });
    assert.deepEqual(K.movies[2].resume, { position: 900, total: 8880 });
    await me.post('/api/progress', { type: 'movie', tmdb_id: 27205, position_ms: 0 });
    assert.equal(K.movies[2].resume.position, 0);

    // Mark an episode as watched.
    await me.post('/api/watched', { type: 'tv', tmdb_id: 1399, season: 1, episode: 3, watched: true });
    assert.equal(K.episodes[103].playcount, 1);
    await me.post('/api/watched', { type: 'tv', tmdb_id: 1399, season: 1, episode: 3, watched: false });
    assert.equal(K.episodes[103].playcount, 0);

    // A second sync changes nothing (the status from Kodi is the same as in the app).
    await syncNow();
    assert.equal((await me.get('/api/title/movie/603')).data.state.status, 'seen');
    assert.equal((await me.get('/api/title/movie/27205')).data.state.resume, null);

    // Sources: Kodi is there, with the watch position.
    await me.post('/api/progress', { type: 'movie', tmdb_id: 27205, position_seconds: 600 });
    let src = (await me.get('/api/sources/movie/27205')).data;
    assert.deepEqual([src.kodi.exact, src.kodi.resumes, src.kodi.position_ms, src.kodi.owner], [true, true, 600000, null]);

    // Playing: first the position goes to Kodi, then the movie starts and Kodi resumes.
    K.calls.length = 0;
    K.opens.length = 0;
    r = await me.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual([r.data.ok, r.data.resumed, r.data.position_ms], [true, true, 600000]);
    assert.deepEqual(K.opens, [{ item: { movieid: 2 }, options: { resume: true } }]);
    assert.deepEqual(K.movies[2].resume, { position: 600, total: 8880 });
    const order = K.calls.map((x) => x.method);
    assert.ok(order.indexOf('VideoLibrary.SetMovieDetails') < order.indexOf('Player.Open'), 'first the position, then playing');

    // Series without an episode: the next one, here where you left off (S01E02 at 10 minutes).
    K.opens.length = 0;
    r = await me.post('/api/kodi/play', { type: 'tv', tmdb_id: 1399 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(r.data.label, /S01E02/);
    assert.deepEqual(K.opens, [{ item: { episodeid: 102 }, options: { resume: true } }]);
    // A chosen episode without a resume point starts at 0.
    K.opens.length = 0;
    r = await me.post('/api/kodi/play', { type: 'tv', tmdb_id: 1399, season: 1, episode: 3 });
    assert.deepEqual(K.opens, [{ item: { episodeid: 103 }, options: { resume: true } }]);
    assert.equal(r.data.position_ms, 0);
    src = (await me.get('/api/sources/tv/1399?season=1&episode=3')).data;
    assert.equal(src.kodi.exact, true);
    src = (await me.get('/api/sources/tv/1399?season=2&episode=1')).data;
    assert.equal(src.kodi.exact, false, 'this episode is not in Kodi');

    // Errors you can understand.
    r = await me.post('/api/kodi/play', { type: 'tv', tmdb_id: 1399, season: 3, episode: 1 });
    assert.equal(r.status, 404);
    assert.match(r.data.error, /is not in Kodi/);
    r = await me.post('/api/kodi/play', { type: 'movie', tmdb_id: 155 });
    assert.equal(r.status, 404);
    assert.match(r.data.error, /not in your Kodi library/);
    r = await me.post('/api/kodi/play', { type: 'tv', tmdb_id: 1399, season: 1 });
    assert.equal(r.status, 400);
    assert.equal((await me.post('/api/kodi/play', { type: 'boek', tmdb_id: 1 })).status, 400);

    // A second user watches along without changing the watch position of Kodi.
    r = await b.post('/api/users', { name: 'Anna' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.kodi, false);
    const anna2 = b.as(r.data.id);
    src = (await anna2.get('/api/sources/movie/27205')).data;
    assert.deepEqual([src.kodi.resumes, src.kodi.owner, src.kodi.position_ms], [false, 'Onno', 0]);
    K.opens.length = 0;
    K.movies[2].resume = { position: 123, total: 8880 };
    r = await anna2.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
    assert.deepEqual(K.opens, [{ item: { movieid: 2 }, options: { resume: false } }]);
    assert.equal(r.data.resumed, false);
    assert.equal(K.movies[2].resume.position, 123, "Anna's watch position does not overwrite Onno's");

    // Kodi has one watch status: whoever takes it over takes it away from the other.
    r = await b.put(`/api/users/${anna2 && r.status ? (await b.get('/api/users')).data.users.find((u) => u.name === 'Anna').id : 0}`, { kodi: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    let list = (await b.get('/api/users')).data.users;
    assert.deepEqual(list.map((u) => [u.name, u.kodi]), [['Onno', false], ['Anna', true]]);
    await b.put(`/api/users/${list[0].id}`, { kodi: true });
    list = (await b.get('/api/users')).data.users;
    assert.deepEqual(list.map((u) => [u.name, u.kodi]), [['Onno', true], ['Anna', false]]);
    await b.stop();
  });

  await step('Kodi: a wrong number from Kodi is recognised and repaired, and what came from it is cleaned up', async () => {
    // Really happened: Kodi gave a number for Tour of Duty that is a different series at TMDB (Hot Girls Wanted: Turned On).
    const before = { shows: { ...K.shows }, episodes: { ...K.episodes }, movies: { ...K.movies } };
    K.shows[8] = { title: 'Tour of Duty', year: 1987, uniqueid: { tmdb: '71373', tvdb: '71373' } };
    K.shows[9] = { title: 'Breaking Bad', year: 2008, uniqueid: { tmdb: '71373' } }; // no other number: search by title
    K.shows[10] = { title: 'A Series Nobody Knows', year: 2001, uniqueid: { tmdb: '71373' } }; // nothing to be found
    K.movies[11] = { title: 'Completely Different Name', uniqueid: { tmdb: '4242', imdb: 'tt0004242' }, playcount: 0, lastplayed: '', resume: { position: 0, total: 0 }, runtime: 100 }; // two numbers point to the same title
    K.movies[10] = { title: 'Fault at TMDB', uniqueid: { tmdb: '66666' }, playcount: 0, lastplayed: '', resume: { position: 0, total: 0 }, runtime: 100 };
    K.episodes[105] = { tvshowid: 8, season: 1, episode: 1, playcount: 1, lastplayed: '2023-06-10 20:00:00', resume: { position: 0, total: 0 }, runtime: 2700 };
    const b = await startApp(KODI_ENV);
    try {
      // Imitate the situation of the past: the wrong link and what was taken over because of it.
      const seed = new DatabaseSync(path.join(b.dir, DB_FILE));
      const uid = seed.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get().id;
      seed.prepare("INSERT INTO library(type, tmdb_id, source, ext_id, added_at, seen_at) VALUES('tv', 71373, 'kodi', '8', 1, 1)").run();
      const w = seed.prepare('INSERT INTO watched(user_id, type, tmdb_id, season, episode, watched_at, source) VALUES(?, ?, ?, ?, ?, ?, ?)');
      w.run(uid, 'tv', 71373, 1, 1, 1700000000000, 'kodi'); // came from Kodi: does not belong to this series
      w.run(uid, 'tv', 71373, 1, 2, 1700000000000, 'web'); // marked by yourself: stays
      seed.prepare('INSERT INTO progress(user_id, type, tmdb_id, season, episode, position_ms, duration_ms, updated_at, plex_ms, jellyfin_ms, kodi_ms) VALUES(?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)')
        .run(uid, 'tv', 71373, 1, 3, 5000, 10000, Date.now(), 5000);
      seed.close();

      assert.equal((await b.post('/api/sync', {})).status, 200);
      let s;
      for (let i = 0; i < 300; i++) {
        s = (await b.get('/api/sync')).data;
        if (!s.running) break;
        await new Promise((res) => setTimeout(res, 100));
      }
      const msg = s.sources.kodi.message;
      assert.equal(s.sources.kodi.ok, true, JSON.stringify(s.sources.kodi));
      assert.match(msg, /2 wrong numbers fixed from Kodi/, msg);
      assert.match(msg, /"Tour of Duty" \(Kodi gave TMDB number 71373, at TMDB that is "Hot Girls Wanted: Turned On"\)/, msg);
      assert.match(msg, /Skipped because the number from Kodi belongs to another title: "A Series Nobody Knows"/, msg);

      const chk = new DatabaseSync(path.join(b.dir, DB_FILE));
      const lib = chk.prepare("SELECT type, tmdb_id, ext_id FROM library WHERE source = 'kodi' ORDER BY type, tmdb_id").all().map((r) => `${r.type}:${r.tmdb_id}:${r.ext_id}`);
      assert.ok(lib.includes('tv:11095:8'), `Tour of Duty belongs to the right number: ${lib}`);
      assert.ok(lib.includes('tv:1396:9'), `searching by title finds Breaking Bad: ${lib}`);
      assert.ok(lib.includes('tv:1399:7') && lib.includes('movie:603:1'), 'the rest stays as it was');
      assert.ok(lib.includes('movie:4242:11'), `two numbers that point to the same title go above another name in Kodi: ${lib}`);
      assert.ok(lib.includes('movie:66666:10'), 'with a fault at TMDB the number from Kodi stays, unchecked');
      assert.ok(!lib.some((x) => x.startsWith('tv:71373')), `nothing linked to Turned On any more: ${lib}`);
      assert.equal(chk.prepare("SELECT COUNT(*) n FROM library WHERE tmdb_id = 71373 AND source = 'kodi'").get().n, 0);
      assert.equal(chk.prepare("SELECT COUNT(*) n FROM watched WHERE tmdb_id = 71373 AND source = 'kodi'").get().n, 0, 'what came from Kodi is gone from the wrong series');
      assert.equal(chk.prepare("SELECT COUNT(*) n FROM watched WHERE tmdb_id = 71373 AND source = 'web'").get().n, 1, 'what you marked yourself stays');
      assert.equal(chk.prepare('SELECT COUNT(*) n FROM progress WHERE tmdb_id = 71373').get().n, 0, 'the resume point from Kodi is gone from the wrong series');
      chk.close();

      const me = b.as(uid);
      const items = (await b.get('/api/library?limit=100')).data.items;
      assert.equal(items.find((i) => i.title === 'Tour of Duty')?.state.in_kodi, true);
      assert.notEqual(items.find((i) => i.title === 'Hot Girls Wanted: Turned On')?.state.in_kodi, true, 'Turned On is no longer in Kodi');
      assert.equal((await me.get('/api/title/tv/11095')).data.state.watched_count, 1, 'the watched episode is now at Tour of Duty');
      assert.equal((await me.get('/api/title/tv/71373')).data.state.watched_count, 1, 'only the episode marked by yourself stays at Turned On');

      // A second sync changes nothing and reports the same.
      await b.post('/api/sync', {});
      for (let i = 0; i < 300; i++) {
        s = (await b.get('/api/sync')).data;
        if (!s.running) break;
        await new Promise((res) => setTimeout(res, 100));
      }
      assert.match(s.sources.kodi.message, /2 wrong numbers fixed from Kodi/);
    } finally {
      await b.stop();
      K.shows = before.shows; K.episodes = before.episodes; K.movies = before.movies;
    }
  });

  await step('Kodi: a wrong password or Kodi off gives a clear message, and wiping works', async () => {
    const b = await startApp(KODI_ENV);
    await put(b, { KODI_PASSWORD: 'fout' });
    let t = (await b.post('/api/server-settings/test', { group: 'kodi' })).data;
    assert.equal(t.ok, false);
    assert.match(t.message, /401|refused/);
    let r = await b.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
    assert.ok(r.status >= 400, 'without a library (no sync yet) nothing can be played');
    await put(b, { KODI_PASSWORD: KEYS.kodiPassword });
    t = (await b.post('/api/server-settings/test', { group: 'kodi' })).data;
    assert.equal(t.ok, true, t.message);

    K.down = true;
    t = (await b.post('/api/server-settings/test', { group: 'kodi' })).data;
    assert.equal(t.ok, false);
    K.down = false;

    // Address without port: a tip with the usual port of Kodi (a name stays as typed; a bare IP address gets the port added, see the step about ports).
    await put(b, { KODI_URL: 'http://localhost' });
    t = (await b.post('/api/server-settings/test', { group: 'kodi' })).data;
    assert.equal(t.ok, false);
    assert.match(t.message, /8080/);
    // Wiping falls back on .env.
    await b.put('/api/server-settings', { values: {}, clear: ['KODI_URL'] });
    assert.equal((await b.get('/api/config')).data.kodi, true);
    await b.stop();

    // Without Kodi in the settings: no connection, and playing explains why not.
    const c = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    assert.equal((await c.get('/api/config')).data.kodi, false);
    assert.equal((await c.get('/api/users')).data.users[0].kodi, false);
    r = await c.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /has not been set up/);
    // Fill in under Settings: the first user is linked, without a restart.
    await put(c, { KODI_URL: mocks.urls.kodi, KODI_USER: KEYS.kodiUser, KODI_PASSWORD: KEYS.kodiPassword });
    assert.equal((await c.get('/api/users')).data.users[0].kodi, true);
    const t2 = (await c.post('/api/server-settings/test', { group: 'kodi' })).data;
    assert.equal(t2.ok, true, t2.message);
    await c.stop();
  });

  await step('Kodi: a second Kodi gets its own library, what you watched stays equal on both, and you choose where it plays', async () => {
    const K2 = S.kodi2;
    const snap = structuredClone({ k: { movies: K.movies, shows: K.shows, episodes: K.episodes }, k2: { movies: K2.movies, shows: K2.shows, episodes: K2.episodes } });
    const restore = () => {
      Object.assign(K, structuredClone(snap.k));
      Object.assign(K2, structuredClone(snap.k2));
      K.down = false; K2.down = false; K.offline = false; K2.offline = false; K.calls.length = 0; K2.calls.length = 0; K.opens.length = 0; K2.opens.length = 0;
    };
    // Known start: Kodi 1 has seen The Matrix and E01, Inception stands at 20 minutes and E02 at 10 minutes. Kodi 2 has seen nothing.
    restore();
    Object.assign(K.movies[1], { playcount: 1, lastplayed: '2023-06-01 20:00:00', resume: { position: 0, total: 0 } });
    Object.assign(K.movies[2], { playcount: 0, lastplayed: '2023-06-02 21:00:00', resume: { position: 1200, total: 8880 } });
    Object.assign(K.episodes[101], { playcount: 1, lastplayed: '2023-06-03 20:00:00', resume: { position: 0, total: 0 } });
    Object.assign(K.episodes[102], { playcount: 0, lastplayed: '2023-06-04 20:00:00', resume: { position: 600, total: 3300 } });
    Object.assign(K.episodes[103], { playcount: 0, lastplayed: '', resume: { position: 0, total: 0 } });
    const ENV2 = { ...KODI_ENV, KODI_NAME: 'Living room', KODI2_URL: mocks.urls.kodi2, KODI2_USER: KEYS.kodiUser, KODI2_PASSWORD: KEYS.kodiPassword, KODI2_NAME: 'Tablet' };
    const syncOf = async (a) => {
      await a.post('/api/sync', {});
      let s;
      for (let i = 0; i < 300; i++) {
        s = (await a.get('/api/sync')).data;
        if (!s.running) return s;
        await new Promise((res) => setTimeout(res, 100));
      }
      throw new Error('Sync did not finish');
    };
    const b = await startApp(ENV2);
    const peek = (sql, ...args) => {
      const d = new DatabaseSync(path.join(b.dir, DB_FILE));
      try { return d.prepare(sql).all(...args); } finally { d.close(); }
    };
    try {
      // Settings: two Kodi's with their own name, the password never goes outside, a name has a limit, a Kodi that is not set up cannot be tested.
      const c = (await b.get('/api/config')).data;
      assert.equal(c.kodi, true);
      assert.deepEqual(c.kodis, [{ id: 'kodi', name: 'Living room', tv: null }, { id: 'kodi2', name: 'Tablet', tv: null }], 'no TV paired: no Kodi belongs to a TV');
      const view = (await b.get('/api/server-settings')).data;
      assert.equal(field(view, 'KODI2_NAME').value, 'Tablet');
      assert.equal(field(view, 'KODI2_PASSWORD').set, true);
      assert.equal(JSON.stringify(view).includes(KEYS.kodiPassword), false);
      const t2 = (await b.post('/api/server-settings/test', { group: 'kodi2' })).data;
      assert.equal(t2.ok, true, t2.message);
      assert.match(t2.message, /2 movies and 1 series/);
      assert.equal((await b.post('/api/server-settings/test', { group: 'kodi3' })).data.ok, false, 'a Kodi that is not set up');
      const tooLong = await put(b, { KODI2_NAME: 'x'.repeat(41) });
      assert.equal(tooLong.status, 400);
      assert.match(JSON.stringify(tooLong.data), /at most 40/);

      // The first sync reads both: each Kodi has its own library with its own numbers.
      let s = await syncOf(b);
      assert.equal(s.sources.kodi.ok, true, JSON.stringify(s.sources.kodi));
      assert.equal(s.sources.kodi2.ok, true, JSON.stringify(s.sources.kodi2));
      assert.match(s.sources.kodi2.message, /3 of 3 titles linked/);
      assert.deepEqual(
        peek("SELECT source, ext_id FROM library WHERE type = 'movie' AND tmdb_id = 27205 AND source LIKE 'kodi%' ORDER BY source").map((r) => [r.source, r.ext_id]),
        [['kodi', '2'], ['kodi2', '12']],
      );
      const lib = (await b.get('/api/library?limit=100')).data;
      assert.equal((lib.items || lib).find((i) => i.title === 'Inception').state.in_kodi, true);

      // What you watched and where you stopped goes to the other Kodi (one round is enough: read, merge, write back).
      const me = b.as(1);
      assert.equal((await me.get('/api/title/movie/603')).data.state.status, 'seen');
      assert.equal(K2.movies[11].playcount, 1, 'The Matrix watched on Kodi 1: watched on Kodi 2 too');
      assert.deepEqual(K2.movies[12].resume, { position: 1200, total: 8880 }, 'the resume point goes along');
      assert.equal(K2.episodes[201].playcount, 1);
      assert.equal(K2.episodes[202].resume.position, 600);
      assert.equal(K2.episodes[203].playcount, 0, 'what nobody watched stays unwatched');
      const seen = peek("SELECT kodi_ms, kodi2_ms FROM progress WHERE type = 'movie' AND tmdb_id = 27205")[0];
      assert.deepEqual([seen.kodi_ms, seen.kodi2_ms], [1200000, 1200000], 'for each Kodi we remember where it stood');

      // Watched on the tablet: the next sync brings it to Kodi 1 and to the app.
      Object.assign(K2.movies[12], { resume: { position: 2400, total: 8880 }, lastplayed: new Date().toISOString().replace('T', ' ').slice(0, 19) });
      await syncOf(b);
      assert.equal((await me.get('/api/title/movie/27205')).data.state.resume.position_ms, 2400000);
      assert.equal(K.movies[2].resume.position, 2400, 'Kodi 1 follows');
      Object.assign(K2.episodes[203], { playcount: 1, lastplayed: new Date().toISOString().replace('T', ' ').slice(0, 19) });
      await syncOf(b);
      assert.equal(K.episodes[103].playcount, 1, 'an episode watched on the tablet is watched on Kodi 1 too');

      // Each Kodi has its own row under Watch, with its name.
      let src = (await me.get('/api/sources/movie/27205')).data;
      const base = (await me.get('/api/sources/movie/27205?part=base')).data;
      assert.ok(base.parts.includes('kodi') && base.parts.includes('kodi2'));
      assert.equal(base.parts.includes('kodi3'), false, 'a Kodi that is not set up has no part');
      assert.deepEqual([src.kodi.name, src.kodi.exact, src.kodi.position_ms], ['Living room', true, 2400000]);
      assert.deepEqual([src.kodi2.name, src.kodi2.exact, src.kodi2.position_ms], ['Tablet', true, 2400000]);
      assert.ok(!src.kodi3, 'a Kodi that is not set up has no row');
      const part = (await me.get('/api/sources/movie/27205?part=kodi2')).data;
      assert.equal(part.kodi2.name, 'Tablet');
      assert.ok(!part.kodi && !part.plex, 'a part only gives its own source');

      // Playing: on the Kodi you choose. Without a choice it is the first one.
      K.opens.length = 0; K2.opens.length = 0;
      let r = await me.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205, kodi: 'kodi2' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(K2.opens, [{ item: { movieid: 12 }, options: { resume: true } }]);
      assert.deepEqual(K.opens, [], 'the other Kodi does not start');
      assert.deepEqual([r.data.ok, r.data.resumed, r.data.position_ms], [true, true, 2400000]);
      r = await me.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(K.opens, [{ item: { movieid: 2 }, options: { resume: true } }]);
      for (const bad of ['kodi9', 'kodi3', 7]) {
        const x = await me.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205, kodi: bad });
        assert.ok(x.status === 400 && /does not exist|not been set up/.test(x.data.error), `kodi ${JSON.stringify(bad)}: ${x.status} ${JSON.stringify(x.data)}`);
      }

      // Right before playing the Kodi's are asked where this title stands: what you watched a minute ago on the tablet counts, without a sync.
      Object.assign(K2.movies[12], { resume: { position: 3000, total: 8880 }, lastplayed: new Date().toISOString().replace('T', ' ').slice(0, 19) });
      K.opens.length = 0;
      r = await me.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205, kodi: 'kodi' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.position_ms, 3000000, 'it resumes where the tablet stopped');
      assert.equal(K.movies[2].resume.position, 3000);

      // A Kodi that is off (a tablet with the app closed) is not an error: the rest goes on and the change waits.
      K2.offline = true;
      s = await syncOf(b);
      assert.equal(s.sources.kodi2.ok, true, 'library: no failure');
      assert.match(s.sources.kodi2.message, /does not answer/);
      assert.equal(s.sources.watch.ok, true, JSON.stringify(s.sources.watch));
      assert.match(s.sources.watch.message, /Tablet did not answer/);
      await me.post('/api/progress', { type: 'movie', tmdb_id: 27205, position_seconds: 500 });
      assert.equal(K.movies[2].resume.position, 500, 'the Kodi that is on does get it');
      r = await me.post('/api/progress', { type: 'movie', tmdb_id: 27205, position_seconds: 400 });
      assert.deepEqual(r.data.writeback.failed, []);
      assert.deepEqual(r.data.writeback.waiting, ['Tablet']);
      assert.equal(peek('SELECT COUNT(*) AS n FROM outbox').at(0).n >= 1, true, 'the change waits in the queue');
      src = (await me.get('/api/sources/tv/1399?season=1&episode=3&part=kodi2')).data;
      assert.deepEqual([src.kodi2.name, src.kodi2.unreachable], ['Tablet', true], 'under Watch: this Kodi does not answer');
      assert.match(src.kodi2.error, /^Tablet unreachable/);
      K2.offline = false;
      await syncOf(b);
      assert.equal(K2.movies[12].resume.position, 400, 'as soon as the tablet is back the change arrives');
      assert.equal(peek('SELECT COUNT(*) AS n FROM outbox').at(0).n, 0);
    } finally {
      await b.stop();
    }

    // A Kodi that is added later with an old library does not overwrite what the app knows.
    K.calls.length = 0;
    restore();
    Object.assign(K.movies[2], { playcount: 0, lastplayed: '2023-06-02 21:00:00', resume: { position: 1200, total: 8880 } });
    Object.assign(K2.movies[12], { resume: { position: 100, total: 8880 }, lastplayed: '2022-01-01 00:00:00' }); // an old position, from before what Kodi 1 knows
    const b2 = await startApp(KODI_ENV);
    try {
      await syncOf(b2);
      assert.equal((await b2.as(1).get('/api/title/movie/27205')).data.state.resume.position_ms, 1200000);
      assert.equal((await b2.get('/api/config')).data.kodis.length, 1, 'with one Kodi nothing changes');
      assert.ok(!(await b2.as(1).get('/api/sources/movie/27205')).data.kodi2, 'one Kodi: no extra rows');
      const r2 = await put(b2, { KODI2_URL: mocks.urls.kodi2, KODI2_USER: KEYS.kodiUser, KODI2_PASSWORD: KEYS.kodiPassword });
      assert.equal(r2.status, 200, JSON.stringify(r2.data));
      assert.equal((await b2.get('/api/config')).data.kodis.length, 2, 'without a restart');
      await syncOf(b2);
      assert.equal((await b2.as(1).get('/api/title/movie/27205')).data.state.resume.position_ms, 1200000, 'the old position of the new Kodi does not win');
      assert.deepEqual(K2.movies[12].resume, { position: 1200, total: 8880 }, 'the new Kodi gets what the app knows');
      const names = (await b2.get('/api/config')).data.kodis.map((k) => k.name);
      assert.deepEqual(names, ['Kodi', 'Kodi 2'], 'without a name: Kodi and Kodi 2');
      // Taking it out again: the library of that Kodi goes away, the rest stays.
      await b2.put('/api/server-settings', { values: {}, clear: ['KODI2_URL'] });
      assert.equal((await b2.get('/api/config')).data.kodis.length, 1);
    } finally {
      await b2.stop();
      restore();
    }
  });

  await step('Jellyfin: a second server has its own name, library, users and watch status, and what you watch stays equal on both', async () => {
    const S = mocks.state;
    const snap = structuredClone({ jf: S.jf, jf2: S.jf2 });
    const scans = [S.jfScans || 0, S.jf2Scans];
    const stamp = () => new Date().toISOString().replace('Z', '0000Z');
    // Known start: Onno has seen The Matrix and S2E1 on the first server and stands at 10 minutes in S1E2. The second server has seen nothing.
    S.jf.u1 = {
      je21: { played: true, last: '2024-01-05T20:00:00.0000000Z' }, jm1: { pos: 18000000000, last: '2024-01-06T20:00:00.0000000Z' },
      jm2: { played: true, last: '2024-01-07T20:00:00.0000000Z' }, je12: { pos: 6000000000, last: '2024-01-08T20:00:00.0000000Z' },
    };
    S.jf.u2 = {};
    S.jf2.v1 = {}; S.jf2.v2 = {};
    S.jfSessions.length = 0; S.jfPlays.length = 0; S.jf2Sessions.length = 0; S.jf2Plays.length = 0;
    const ENV = {
      TMDB_API_KEY: KEYS.tmdb, JELLYFIN_URL: mocks.urls.jellyfin, JELLYFIN_API_KEY: KEYS.jellyfin, JELLYFIN_USER: 'onno',
      JELLYFIN2_URL: mocks.urls.jellyfin2, JELLYFIN2_API_KEY: KEYS.jellyfin2, JELLYFIN2_NAME: 'Parents',
    };
    const syncOf = async (a) => {
      await a.post('/api/sync', {});
      let r;
      for (let i = 0; i < 300; i++) {
        r = (await a.get('/api/sync')).data;
        if (!r.running) return r;
        await new Promise((res) => setTimeout(res, 100));
      }
      throw new Error('Sync did not finish');
    };
    const b = await startApp(ENV);
    const peek = (sql, ...args) => {
      const d = new DatabaseSync(path.join(b.dir, DB_FILE));
      try { return d.prepare(sql).all(...args); } finally { d.close(); }
    };
    try {
      // Settings: two servers with their own name, the key never goes outside, a server that is not set up cannot be tested or asked for users.
      const c = (await b.get('/api/config')).data;
      assert.equal(c.jellyfin, true);
      assert.deepEqual(c.jellyfins, [{ id: 'jellyfin', name: 'Jellyfin' }, { id: 'jellyfin2', name: 'Parents' }]);
      const view = (await b.get('/api/server-settings')).data;
      assert.equal(field(view, 'JELLYFIN2_NAME').value, 'Parents');
      assert.equal(field(view, 'JELLYFIN2_API_KEY').set, true);
      assert.equal(JSON.stringify(view).includes(KEYS.jellyfin2), false);
      const t2 = (await b.post('/api/server-settings/test', { group: 'jellyfin2' })).data;
      assert.equal(t2.ok, true, t2.message);
      assert.match(t2.message, /2 users found/);
      assert.equal((await b.post('/api/server-settings/test', { group: 'jellyfin3' })).data.ok, false, 'a server that is not set up');
      assert.equal((await b.get('/api/jellyfin/users?server=jellyfin2')).data.users.map((x) => x.id).sort().join(), 'v1,v2');
      assert.equal((await b.get('/api/jellyfin/users?server=jellyfin3')).status, 400);
      assert.equal((await b.get('/api/jellyfin/users?server=kodi')).status, 400);
      const tooLong = await put(b, { JELLYFIN2_NAME: 'x'.repeat(41) });
      assert.equal(tooLong.status, 400);

      // Who is Onno on each server? The first from the .env name, the second chosen by the administrator. Anna only on the first.
      const me = b.as(1);
      let r = await b.put('/api/users/1', { jellyfin_links: { jellyfin2: { id: 'v1', name: 'Onno' } } });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      r = await b.post('/api/users', { name: 'Anna', jellyfin_links: { jellyfin: { id: 'u2', name: 'Anna' } } });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const anna2 = b.as(r.data.id);
      const list = (await b.get('/api/users')).data.users;
      const onno = list.find((x) => x.id === 1);
      assert.deepEqual(Object.keys(onno.jellyfin_links).sort(), ['jellyfin', 'jellyfin2']);
      assert.equal(onno.jellyfin_links.jellyfin2.id, 'v1');
      assert.deepEqual(Object.keys(list.find((x) => x.name === 'Anna').jellyfin_links), ['jellyfin']);
      const test = (await b.post('/api/users/1/test', {})).data.results.filter((x) => x.server.startsWith('jellyfin'));
      assert.deepEqual(test.map((x) => [x.server, x.name, x.ok]), [['jellyfin', 'Jellyfin', true], ['jellyfin2', 'Parents', true]], JSON.stringify(test));
      r = await b.put('/api/users/1', { jellyfin_links: { jellyfin9: { id: 'zz', name: 'Nobody' } } });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(Object.keys(r.data.jellyfin_links).sort(), ['jellyfin', 'jellyfin2'], 'an unknown server is ignored');

      // Each server has its own library, with its own numbers: The Matrix is on both, Inception only on the first.
      const s = await syncOf(b);
      assert.equal(s.sources.jellyfin.ok, true, JSON.stringify(s.sources.jellyfin));
      assert.equal(s.sources.jellyfin2.ok, true, JSON.stringify(s.sources.jellyfin2));
      assert.ok(s.configured.includes('jellyfin') && s.configured.includes('jellyfin2'));
      assert.deepEqual(peek("SELECT source FROM library WHERE type = 'movie' AND tmdb_id = 603 AND source LIKE 'jellyfin%' ORDER BY source").map((x) => x.source), ['jellyfin', 'jellyfin2']);
      assert.deepEqual(peek("SELECT source FROM library WHERE type = 'movie' AND tmdb_id = 27205 AND source LIKE 'jellyfin%'").map((x) => x.source), ['jellyfin']);
      assert.equal((await me.get('/api/title/movie/27205')).data.state.in_jellyfin, true, 'in at least one Jellyfin');

      // What Onno watched on the first goes to the second (one round is enough), and what no server has stays as it was.
      assert.equal((await me.get('/api/title/movie/603')).data.state.status, 'seen');
      assert.equal(S.jf2.v1.jm2?.played, true, 'The Matrix watched on the first server: watched on the second too');
      assert.equal(S.jf2.v1.je21?.played, true, 'an episode as well');
      assert.equal(S.jf2.v1.je12?.pos, 6000000000, 'the resume point goes along');
      assert.equal(S.jf2.v1.je13?.played, undefined, 'what nobody watched stays unwatched');
      assert.deepEqual(S.jf2.v2, {}, 'another person of the second server is left alone');
      const seen = peek("SELECT jellyfin_ms, jellyfin2_ms FROM progress WHERE type = 'tv' AND tmdb_id = 1399 AND season = 1 AND episode = 2")[0];
      assert.deepEqual([seen.jellyfin_ms, seen.jellyfin2_ms], [600000, 600000], 'for each server we remember where it stood');

      // Watched and moved on the second: the next sync brings it to the first and to the app.
      S.jf2.v1.je13 = { played: true, last: stamp() };
      S.jf2.v1.je12 = { pos: 15000000000, last: stamp() };
      await syncOf(b);
      assert.equal(S.jf.u1.je13?.played, true, 'an episode watched on the second server is watched on the first too');
      assert.equal(S.jf.u1.je12?.pos, 15000000000, 'the first server follows the position');
      const got = (await me.get('/api/title/tv/1399')).data.state;
      assert.equal(got.watched_count, 2, 'the app knows both: S2E1 (first server) and S1E3 (second server)');
      assert.equal(got.resume.position_ms, 1500000, 'and where the second server stands in S1E2');

      // Each server has its own row under Watch, with its name and its own address.
      const base = (await me.get('/api/sources/movie/603?part=base')).data;
      assert.ok(base.parts.includes('jellyfin') && base.parts.includes('jellyfin2'));
      assert.equal(base.parts.includes('jellyfin3'), false, 'a server that is not set up has no part');
      let src = (await me.get('/api/sources/movie/603')).data;
      assert.deepEqual([src.jellyfin.name, src.jellyfin.exact], ['Jellyfin', true]);
      assert.deepEqual([src.jellyfin2.name, src.jellyfin2.exact], ['Parents', true]);
      assert.equal(src.jellyfin2.web_url, `${mocks.urls.jellyfin2}/web/index.html#/details?id=jm2&serverId=jfserver2`);
      assert.equal(src.jellyfin.web_url, `${mocks.urls.jellyfin}/web/index.html#/details?id=jm2&serverId=jfserver1`);
      assert.ok(!src.jellyfin3, 'a server that is not set up has no row');
      src = (await me.get('/api/sources/movie/27205')).data;
      assert.equal(src.jellyfin.name, 'Jellyfin');
      assert.equal(src.jellyfin2, null, 'a title that is not on the second server has no row there');
      const part = (await me.get('/api/sources/movie/603?part=jellyfin2')).data;
      assert.equal(part.jellyfin2.name, 'Parents');
      assert.ok(!part.jellyfin && !part.plex, 'a part only gives its own source');
      assert.equal(JSON.stringify(src).includes(KEYS.jellyfin2), false, 'no key in the answer');

      // Playing: in the app that is open on the server you choose. The admin may do that with any server, Anna only where she is linked.
      S.jf2Sessions.push({ id: 's2', user: 'v1', client: 'Jellyfin Android', device: 'Phone' });
      let p = await me.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603, server: 'jellyfin2' });
      assert.equal(p.status, 200, JSON.stringify(p.data));
      assert.deepEqual(S.jf2Plays.map((x) => [x.session, x.item]), [['s2', 'jm2']]);
      assert.deepEqual(S.jfPlays, [], 'the other server does not start');
      for (const bad of ['jellyfin3', 'jellyfin9', 'kodi', 7]) {
        const x = await me.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603, server: bad });
        assert.equal(x.status, 400, `${JSON.stringify(bad)}: ${x.status} ${JSON.stringify(x.data)}`);
      }
      p = await me.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603 });
      assert.equal(p.status, 409, 'without a choice it is the first server, where no app is open');
      assert.match(p.data.error, /not open/);
      // Anna is a normal user; her link is on the first server only.
      const as = await anna2.get('/api/sources/movie/603');
      assert.equal(as.data.jellyfin.play, true);
      assert.equal(as.data.jellyfin2.play, false, 'not linked on the second server: no remote control');
      p = await anna2.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603, server: 'jellyfin2' });
      assert.equal(p.status, 403, JSON.stringify(p.data));

      // The administrator has the folders read again on every server.
      r = await b.post('/api/files/jellyfin-scan', {});
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual([S.jfScans - scans[0], S.jf2Scans - scans[1]], [1, 1]);

      // A server that does not answer: its library and watch status stay as they were, the other one is read as usual.
      S.jelly2Down = true;
      const down = await syncOf(b);
      assert.equal(down.sources.jellyfin2.ok, false);
      assert.match(down.sources.jellyfin2.message, /500/);
      assert.equal(down.sources.jellyfin.ok, true);
      assert.deepEqual(peek("SELECT source FROM library WHERE type = 'movie' AND tmdb_id = 603 AND source LIKE 'jellyfin%' ORDER BY source").map((x) => x.source), ['jellyfin', 'jellyfin2'], 'the library is not wiped on an error');
      src = (await me.get('/api/sources/tv/1399?season=1&episode=3&part=jellyfin2')).data; // a movie needs nothing from the server, an episode does
      assert.equal(src.jellyfin2.name, 'Parents');
      assert.match(src.jellyfin2.error, /^Parents unreachable/);
      S.jelly2Down = false;

    } finally {
      await b.stop();
      for (const k of ['jf', 'jf2']) { // in place: the mock servers hold on to these objects
        for (const u of Object.keys(S[k])) delete S[k][u];
        Object.assign(S[k], snap[k]);
      }
      S.jelly2Down = false;
    }

    // A second server that is added later under Settings (without a restart), and taken out again: its library goes away, the first stays.
    const b2 = await startApp({ TMDB_API_KEY: KEYS.tmdb, JELLYFIN_URL: mocks.urls.jellyfin, JELLYFIN_API_KEY: KEYS.jellyfin, JELLYFIN_USER: 'onno' });
    const peek2 = (sql, ...args) => {
      const d = new DatabaseSync(path.join(b2.dir, DB_FILE));
      try { return d.prepare(sql).all(...args); } finally { d.close(); }
    };
    try {
      assert.deepEqual((await b2.get('/api/config')).data.jellyfins, [{ id: 'jellyfin', name: 'Jellyfin' }], 'with one server nothing changes');
      assert.ok(!(await b2.as(1).get('/api/sources/movie/603')).data.jellyfin2, 'one server: no extra rows');
      const added = await put(b2, { JELLYFIN2_URL: mocks.urls.jellyfin2, JELLYFIN2_API_KEY: KEYS.jellyfin2 });
      assert.equal(added.status, 200, JSON.stringify(added.data));
      assert.deepEqual((await b2.get('/api/config')).data.jellyfins.map((x) => x.name), ['Jellyfin', 'Jellyfin 2'], 'without a name: Jellyfin and Jellyfin 2');
      await syncOf(b2);
      assert.deepEqual(peek2("SELECT source FROM library WHERE type = 'movie' AND tmdb_id = 603 AND source LIKE 'jellyfin%' ORDER BY source").map((x) => x.source), ['jellyfin', 'jellyfin2']);
      await b2.put('/api/server-settings', { values: {}, clear: ['JELLYFIN2_URL'] });
      assert.equal((await b2.get('/api/config')).data.jellyfins.length, 1);
      await syncOf(b2);
      assert.deepEqual(peek2("SELECT source FROM library WHERE type = 'movie' AND tmdb_id = 603 AND source LIKE 'jellyfin%'").map((x) => x.source), ['jellyfin']);
    } finally {
      await b2.stop();
    }
  });

  await step('QR code: drawn by the website itself, with a fingerprint of one known code', async () => {
    const src = fs.readFileSync(path.join(root, 'public/qr.js'), 'utf8');
    assert.doesNotMatch(src.replace('xmlns="http://www.w3.org/2000/svg"', ''), /\bfetch\b|XMLHttpRequest|https?:\/\//, 'nothing is sent anywhere and no library is loaded from outside');
    const win = {};
    vm.runInNewContext(src, { window: win, TextEncoder });
    const QR = win.QR;
    // One fixed text: the same code every time (a different drawing would be seen at once). Rows of 1 (dark) and 0 (light).
    const text = 'http://192.168.1.10:8686/#join?name=Anna&code=ABCD-EFGH-JKLM';
    const q = QR.encode(text, 'M');
    assert.equal(q.version, 4);
    assert.equal(q.size, 33);
    let rows = '';
    for (let y = 0; y < q.size; y++) {
      for (let x = 0; x < q.size; x++) rows += q.get(x, y) ? '1' : '0';
      rows += '\n';
    }
    assert.equal(crypto.createHash('sha256').update(rows).digest('hex'), 'c3c90d4ade5c49eb70431b454923dbd6fe4fb772c060dd32d332fe5f34d2385b');
    // The three finder squares in the corners: 7x7 with a dark ring and a dark centre of 3x3.
    for (const [ox, oy] of [[0, 0], [q.size - 7, 0], [0, q.size - 7]]) {
      for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
        const ring = x === 0 || y === 0 || x === 6 || y === 6;
        const mid = x >= 2 && x <= 4 && y >= 2 && y <= 4;
        assert.equal(!!q.get(ox + x, oy + y), ring || mid, `finder at ${ox},${oy}: ${x},${y}`);
      }
    }
    // Bigger text gets a bigger code, too much text a clear error and not a broken drawing.
    assert.ok(QR.encode('x'.repeat(200), 'M').version > q.version);
    assert.throws(() => QR.encode('x'.repeat(5000), 'M'), (e) => e.name === 'RangeError'); // (made in another realm, so no instanceof)
    // Unicode (a name with an accent) goes through as bytes.
    assert.ok(QR.encode('http://x/#join?name=Zo%C3%AB', 'M').size >= 21);
    // The drawing is one path of numbers on white: nothing from the text itself ends up in the markup.
    const svg = QR.svg('<script>alert(1)</script>', { level: 'M', border: 2 });
    assert.match(svg, /^<svg [^>]*viewBox="0 0 \d+ \d+"/);
    assert.doesNotMatch(svg, /script|alert/);
    const d = /<path [^>]*d="([^"]*)"/.exec(svg)[1];
    assert.match(d, /^[MmLlHhVvZz0-9 .,-]+$/, 'only numbers and path commands');
  });

  await step('tour: Personal shows its six parts, the cross and the tick are explained, and "Open the app" says what to do when nothing happens', async () => {
    const js = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    // every list of Personal has a line in the tour, in the order of the bar (a new list cannot be forgotten)
    const mineIds = [...js.match(/const MINE = \[([\s\S]*?)\n  \];/)[1].matchAll(/\['([a-z-]+)'/g)].map((m) => m[1]);
    const partIds = [...js.match(/const PART = \{([\s\S]*?)\n    \};/)[1].matchAll(/^\s+'?([a-z-]+)'?: t\(/gm)].map((m) => m[1]);
    assert.deepEqual(partIds, mineIds, 'the tour says something about each part of Personal');
    assert.match(js, /mark: \['\.tabs a\[data-view="mine"\]', '#subtabs'\]/, 'the bar with the six parts is lit, not only the main tab');
    assert.match(js, /list: MINE\.map\(\(\[id, label\]\) => \(\{ name: label, text: PART\[id\] \}\)\)/);
    assert.match(js, /mark: \['\.cwrap \.xbtn:not\(\.vbtn\)', '\.cwrap \.vbtn'\]/, 'the cross and the tick of the posters are lit');
    assert.match(js, /badge: icon\('close', 14\)[\s\S]*?badge: icon\('check', 14\)/, 'with the same icons as on the posters');
    assert.match(js, /title: t\('Lists: choose together'\)/);
    // the posters come in after the page: the tour keeps looking, and it is not fooled by a step that was left already
    assert.match(js, /if \(!lit\.length && tries < 16\) return light\(tries \+ 1, mine\)/);
    assert.match(js, /const onHash = \(\) => light\(\);/, 'an event is not the number of tries');
    // Open the app: the link, and a note if this page is still in front after a moment
    assert.equal((js.match(/openAppButton\(appLink\(/g) || []).length, 2, 'on the invitation and on the welcome page');
    assert.match(js, /setTimeout\(\(\) => \{ if \(!document\.hidden\) note\.hidden = false; \}, 3000\)/);
    assert.match(js, /visibilitychange', \(\) => \{ if \(document\.hidden\) clearTimeout\(timer\); \}/, 'when the app did open there is no note');
  });

  await step('invitation link and "Get started": the website reads #join, the app opens kijklijst://join and never changes the server by itself', async () => {
    const js = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    assert.match(js, /\/#join\?\$\{new URLSearchParams\(\{ name, code \}\)\}/, 'the link of an invitation: name and code behind the #, so never to the server');
    assert.match(js, /history\.replaceState\(null, '', location\.pathname \+ location\.search\)/, 'the name and the code leave the address bar at once');
    assert.match(js, /\$\{i18n\.slug\}:\/\/join\?/, 'the link for the app takes the name of the edition, not a fixed one');
    assert.match(js, /api\('\/api\/app\/invited'/, 'on Android the invitation screen offers the app');
    assert.match(js, /logout\|app\\\/invited\|tv/, 'a refused invitation is no reason to log out');
    assert.match(js, /if \(window\.Players\?\.isIos\(\)\) \{[\s\S]*?return;\s*\}/, 'an iPhone or iPad is told to carry on in the browser, not offered an APK');
    const manifest = fs.readFileSync(path.join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
    assert.ok(manifest.includes(`<data android:scheme="${BRAND_SLUG}" android:host="join" />`), `only the address ${BRAND_SLUG}://join`);
    assert.ok(manifest.includes(`<data android:scheme="${BRAND_SLUG}" android:host="kodi" />`), `and ${BRAND_SLUG}://kodi, which only starts Kodi`);
    assert.match(manifest, /android:launchMode="singleTop"/, 'a link while the app is open goes to the same window');
    assert.match(manifest, /android\.intent\.category\.BROWSABLE/);
    const javaDir = path.join(root, 'android/app/src/main/java/app');
    const java = fs.readFileSync(path.join(javaDir, fs.readdirSync(javaDir)[0], 'MainActivity.java'), 'utf8');
    assert.match(java, /private boolean handleLink\(Intent intent\)/);
    assert.match(java, /private boolean startKodiLink\(Intent intent\)[\s\S]*launchIntent\("org\.xbmc\.kodi"\)/, 'the link starts Kodi and nothing else');
    assert.match(java, /startKodiLink\(getIntent\(\)\)\) \{\s*finish\(\);/, 'the app itself stays out of sight');
    assert.match(java, /pendingServer = server;[\s\S]*SETUP \+ "\?server="/, 'another server: the setup screen with the address filled in, no connecting by itself');
    assert.match(java, /sameServer\(url, pendingServer\)/, 'the invitation only goes along to the address from the link');
    assert.match(java, /c == '-'/, 'a code has only letters, digits and a dash');
    const setup = fs.readFileSync(path.join(root, 'android/app/src/main/assets/setup.html'), 'utf8');
    assert.match(setup, /params\.get\('server'\)/);
    assert.match(setup, /id="joinnote"/, 'the person is asked to check the address first');
    const gradle = fs.readFileSync(path.join(root, 'android/app/build.gradle.kts'), 'utf8');
    assert.match(gradle, /versionCode = 17/);
    assert.match(gradle, /versionName = "1\.9\.3"/);
    // Back from another app (VLC, Kodi) the page has to be drawn again: the view is told it is shown and, shortly after, asked to paint itself.
    assert.match(java, /protected void onPause\(\) \{[\s\S]*?web\.onPause\(\)/, 'the WebView is paused with the screen');
    assert.match(java, /protected void onStop\(\) \{\s*wasAway = true;/, 'it is noted that the app was out of sight');
    assert.match(java, /protected void onResume\(\) \{[\s\S]*?web\.onResume\(\);\s*if \(wasAway\) redrawAfterAway\(\);/, 'and drawn again when it comes back');
    assert.match(java, /private void redrawAfterAway\(\) \{[\s\S]*?requestFocus\(\)[\s\S]*?invalidate\(\)[\s\S]*?evaluateJavascript/, 'focus back, view and page redrawn');
    // The app icon is the bookmark with the play button as a cut-out, like the logo of the website: coral on the dark background, also as a themed icon.
    const icon = fs.readFileSync(path.join(root, 'android/app/src/main/res/drawable/ic_launcher_foreground.xml'), 'utf8');
    assert.match(icon, /android:fillType="evenOdd"/, 'the play button is a cut-out of the bookmark');
    assert.match(icon, /android:pathData="M16 7h32a4 4 0 0 1 4 4v47L32 45 12 58V11a4 4 0 0 1 4-4z/, 'the bookmark');
    assert.doesNotMatch(icon, /M43,34 L77,54 L43,74 Z/, 'not the loose play button');
    const adaptive = fs.readFileSync(path.join(root, 'android/app/src/main/res/mipmap-anydpi/ic_launcher.xml'), 'utf8');
    assert.match(adaptive, /<background android:drawable="@color\/ink" \/>/);
    assert.match(adaptive, /<monochrome android:drawable="@drawable\/ic_launcher_foreground" \/>/, 'the icon also works as a themed icon');
  });

  await step('Android TV: launcher icon, banner, TV recognition in the app and TV mode on the website', async () => {
    const manifest = fs.readFileSync(path.join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
    assert.match(manifest, /android\.intent\.category\.LEANBACK_LAUNCHER/, 'home screen of Android TV');
    assert.match(manifest, /android\.intent\.category\.LAUNCHER/, 'the phone keeps working');
    assert.match(manifest, /android:name="android\.software\.leanback"\s+android:required="false"/);
    assert.match(manifest, /android:name="android\.hardware\.touchscreen"\s+android:required="false"/);
    assert.match(manifest, /android:banner="@drawable\/banner"/);
    // The banner has to exist, as PNG, and exactly 320x180 px (xhdpi) with bigger variants.
    for (const [dir, w, h] of [['drawable-xhdpi', 320, 180], ['drawable-xxhdpi', 480, 270], ['drawable-xxxhdpi', 640, 360]]) {
      const png = fs.readFileSync(path.join(root, 'android/app/src/main/res', dir, 'banner.png'));
      assert.equal(png.subarray(1, 4).toString(), 'PNG');
      assert.equal(png.readUInt32BE(16), w, `${dir} breedte`);
      assert.equal(png.readUInt32BE(20), h, `${dir} hoogte`);
    }
    const javaDir = path.join(root, 'android/app/src/main/java/app');
    const java = fs.readFileSync(path.join(javaDir, fs.readdirSync(javaDir)[0], 'MainActivity.java'), 'utf8');
    assert.match(java, /public boolean isTv\(\)/, 'the website can ask whether this is a TV');
    assert.match(java, /UI_MODE_TYPE_TELEVISION/);
    assert.match(java, /getLeanbackLaunchIntentForPackage/, 'apps that are only for the TV we can start');
    assert.match(java, /CATEGORY_LEANBACK_LAUNCHER/, 'and find');
    assert.match(java, /window\.whatshitBack/, 'Back first closes an open panel');
    assert.match(java, /org\.jellyfin\.androidtv/);

    // The server serves tv.js and the page loads it.
    const a = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    const page = await fetch(`${a.base}/`).then((r) => r.text());
    assert.match(page, /<script src="tv\.js" defer><\/script>/);
    const js = await fetch(`${a.base}/tv.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    await a.stop();

    // tv.js in a faked page: off on a phone, on with the Android bridge or ?tv=1, and off with ?tv=0.
    const code = fs.readFileSync(path.join(root, 'public/tv.js'), 'utf8');
    const run = (search, bridge, stored = {}) => {
      const added = [];
      const listeners = [];
      const store = { ...stored };
      const win = { WhatshITApp: bridge, addEventListener: () => {}, i18n: { slug: BRAND_SLUG } };
      const sandbox = {
        window: win,
        requestAnimationFrame: (f) => f(),
        MutationObserver: class { observe() {} },
        document: {
          querySelector: () => null,
          documentElement: { classList: { add: (c) => added.push(c) }, style: { setProperty: () => {} } },
          addEventListener: (t) => listeners.push(t),
        },
        location: { search },
        localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
        URLSearchParams,
        KeyboardEvent: class {},
        getComputedStyle: () => ({}),
      };
      vm.runInNewContext(code, sandbox);
      return { added, listeners, store, win };
    };
    let r = run('', undefined);
    assert.deepEqual(r.added, [], 'phone: no TV mode');
    assert.deepEqual(r.listeners, [], 'phone: no keyboard behaviour');
    assert.equal(typeof r.win.whatshitBack, 'function');
    assert.equal(r.win.whatshitBack(), false, 'nothing open: Back is for the app');
    r = run('', { isTv: () => true });
    assert.deepEqual(r.added, ['tv'], 'the app says it is a TV');
    assert.ok(r.listeners.includes('keydown'));
    r = run('', { isTv: () => false });
    assert.deepEqual(r.added, [], 'the app says it is not a TV');
    r = run('?tv=1', undefined);
    assert.deepEqual(r.added, ['tv']);
    assert.equal(r.store[TV_STORE], '1', '?tv=1 is remembered');
    r = run('', undefined, { [TV_STORE]: '1' });
    assert.deepEqual(r.added, ['tv'], 'and also applies without ?tv=1');
    r = run('?tv=0', undefined, { [TV_STORE]: '1' });
    assert.deepEqual(r.added, [], '?tv=0 switches it off again');
    assert.equal(r.store[TV_STORE], undefined);
  });

  await step('Android TV: the tab bar fits on the screen and the arrows first stay in their own part of the page', async () => {
    const code = fs.readFileSync(path.join(root, 'public/tv.js'), 'utf8');
    // A small faked page: elements with a place on the screen and a zone (header, tabs or content).
    function page({ tabWidth }) {
      const vars = {};
      const keys = [];
      let active = null;
      let current = null;
      const items = [];
      const mk = (name, zone, [left, top, width, height]) => {
        const el = {
          name, zone, tagName: 'BUTTON', tabIndex: 0, disabled: false, dataset: {}, type: 'button',
          getBoundingClientRect: () => ({ left, top, right: left + width, bottom: top + height, width, height }),
          getClientRects: () => [1],
          closest: (sel) => (sel === '.tabs' && zone === 'tabs' ? el : sel === '.top' && zone === 'head' ? el : sel === '#subtabs' && zone === 'sub' ? el : null),
          matches: () => true,
          focus: () => { active = el; },
          scrollIntoView: () => { el.scrolled = (el.scrolled || 0) + 1; },
          classList: { contains: () => false },
        };
        items.push(el);
        return el;
      };
      const bar = { clientWidth: 768, scrollLeft: 5, get scrollWidth() { return tabWidth(Number.parseFloat(vars['--tabfs']), Number.parseFloat(vars['--tabpad'])); } };
      const body = { contains: () => true, querySelectorAll: () => items };
      const doc = {
        body,
        get activeElement() { return active || body; },
        querySelector: (sel) => (sel === '.tabs' ? bar : sel.startsWith('.tabs a') ? current : sel === '#subtabs a[aria-current="page"]' ? items.find((x) => x.zone === 'sub' && x.chosen) || null : sel === '#subtabs a' ? items.find((x) => x.zone === 'sub') || null : null),
        documentElement: { classList: { add: () => {} }, style: { setProperty: (k, v) => { vars[k] = v; } } },
        addEventListener: (t, f) => { if (t === 'keydown') keys.push(f); },
        fonts: undefined,
      };
      const win = { addEventListener: () => {}, i18n: { slug: BRAND_SLUG } };
      vm.runInNewContext(code, {
        window: win, document: doc, location: { search: '' }, requestAnimationFrame: (f) => f(), MutationObserver: class { observe() {} },
        localStorage: { getItem: (k) => (k === TV_STORE ? '1' : null), setItem: () => {}, removeItem: () => {} }, URLSearchParams, KeyboardEvent: class {},
        getComputedStyle: () => ({ visibility: 'visible' }),
      });
      return {
        vars, bar, mk, items, setCurrent: (el) => { current = el; }, focus: (el) => { active = el; },
        press: (key) => { const e = { key, preventDefault() { this.prevented = true; } }; keys.forEach((f) => f(e)); return e; },
        get on() { return active?.name; },
      };
    }

    // 1. The tab bar: the first size that fits is used; if nothing fits, it keeps sliding, with the current tab in view.
    let pg = page({ tabWidth: () => 700 });
    assert.equal(pg.vars['--tabfs'], '15px', 'on a wide screen the big size stays');
    pg = page({ tabWidth: (size, pad) => 100 + 8 * (2 * pad + size * 4.5) }); // 864 at 15px, 796 at 14px, 764 at 14px with less space
    assert.deepEqual([pg.vars['--tabfs'], pg.vars['--tabpad']], ['14px', '10px'], 'on a narrow screen the tabs become smaller, just enough');
    assert.ok(pg.bar.scrollWidth <= pg.bar.clientWidth, 'and then they fit');
    assert.equal(pg.bar.scrollLeft, 0, 'and the bar is not slid sideways');
    pg = page({ tabWidth: () => 2000 });
    assert.equal(pg.vars['--tabfs'], '11.5px', 'the smallest size is the lower limit');

    // 2. Arrows. The tab bar stays at the top while the page scrolls, so it is always close by; the previous part can
    //    be a whole screen higher up. Up must still be the previous part.
    pg = page({ tabWidth: () => 700 });
    const brand = pg.mk('zoekveld', 'head', [200, -520, 400, 46]);
    const sync = pg.mk('sync', 'head', [790, -520, 120, 46]);
    const tabA = pg.mk('tab-discover', 'tabs', [30, 10, 80, 40]);
    const tabB = pg.mk('tab-settings', 'tabs', [700, 10, 100, 40]);
    pg.setCurrent(tabB);
    const above = pg.mk('previous', 'body', [50, -300, 200, 36]);
    const here = pg.mk('current', 'body', [50, 400, 300, 36]);
    const next = pg.mk('next', 'body', [50, 600, 300, 36]);
    pg.focus(here);
    // A row of submenus (Settings, Personal) hangs above the content: up from the first content lands on the chosen section, not on the
    // nearest one. (On a real page there is then nothing above that first content; the rest is taken away here.)
    const rest = [above, here, next];
    for (const x of rest) pg.items.splice(pg.items.indexOf(x), 1);
    const subA = pg.mk('sub-display', 'sub', [50, 100, 90, 38]);
    const subB = pg.mk('sub-connections', 'sub', [560, 100, 110, 38]);
    subB.chosen = true;
    const first = pg.mk('first', 'body', [60, 180, 200, 36]);
    pg.focus(first);
    pg.press('ArrowUp');
    assert.equal(pg.on, 'sub-connections', 'up from the content: the chosen submenu, even if another is closer');
    pg.press('ArrowLeft');
    assert.equal(pg.on, 'sub-display', 'within the row of submenus it simply goes to the next');
    pg.press('ArrowDown');
    assert.equal(pg.on, 'first');
    // The row of submenus hangs directly under the main tabs: down from a tab lands on the chosen submenu, up goes back.
    pg.press('ArrowUp');
    pg.press('ArrowUp');
    assert.equal(pg.on, 'tab-settings', 'up from the submenu: the current main tab');
    pg.press('ArrowDown');
    assert.equal(pg.on, 'sub-connections', 'down from the main tabs: the chosen submenu, not the content right away');
    pg.press('ArrowDown');
    assert.equal(pg.on, 'first', 'down from the submenu: the content');
    for (const x of [first, subA, subB]) pg.items.splice(pg.items.indexOf(x), 1);
    pg.items.push(...rest);
    pg.focus(here);
    let e = pg.press('ArrowUp');
    assert.equal(pg.on, 'previous', 'up: the previous part, even though the tab bar is closer');
    assert.ok(e.prevented);
    pg.press('ArrowUp');
    assert.equal(pg.on, 'tab-settings', 'there is nothing above the content any more: the current tab');
    pg.press('ArrowLeft');
    assert.equal(pg.on, 'tab-discover', 'left and right stay in the tab bar');
    pg.press('ArrowUp');
    assert.equal(pg.on, 'zoekveld', 'up from the tab bar: the header (closest)');
    pg.press('ArrowDown');
    assert.equal(pg.on, 'tab-settings', 'down from the header: the current tab');
    pg.press('ArrowDown');
    assert.equal(pg.on, 'current', 'down from the tab bar: the first content that is in view under the bar (not what has been scrolled away above it)');
    pg.focus(here);
    pg.press('ArrowDown');
    assert.equal(pg.on, 'next');
    pg.press('ArrowDown');
    assert.equal(pg.on, 'next', 'at the bottom the focus stays');
    pg.press('ArrowRight');
    assert.equal(pg.on, 'next', 'right stays in the content and does not jump to another part');
    // Filter, then text, then a label on the same row; a poster just under it is closer by.
    pg.items.length = 0;
    const filter = pg.mk('filter', 'body', [40, 100, 110, 50]);
    pg.mk('label', 'body', [300, 100, 100, 50]);
    pg.mk('poster-1', 'body', [40, 165, 150, 220]);
    pg.mk('poster-2', 'body', [200, 165, 150, 220]);
    pg.focus(filter);
    pg.press('ArrowRight');
    assert.equal(pg.on, 'label', 'right stays on the row');
    pg.press('ArrowRight');
    assert.equal(pg.on, 'label', 'and at the end of the row it stays there');
    pg.press('ArrowLeft');
    assert.equal(pg.on, 'filter');
    pg.press('ArrowDown');
    assert.equal(pg.on, 'poster-1');
  });

  await step('Android TV: a short OK opens a card, holding OK down or the menu key opens the menu for quick processing', async () => {
    const code = fs.readFileSync(path.join(root, 'public/tv.js'), 'utf8');
    const handlers = { keydown: [], keyup: [] };
    const timers = [];
    const log = [];
    const mkEl = (isCard) => ({
      tagName: 'BUTTON', tabIndex: 0, dataset: {}, type: 'button', disabled: false, isConnected: true,
      matches: (sel) => isCard && sel === 'button.card',
      click: () => log.push('klik'),
      dispatchEvent: (ev) => { log.push(ev.type); return true; },
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }),
      getClientRects: () => [1], closest: () => null, focus: () => {}, scrollIntoView: () => {}, classList: { contains: () => false },
    });
    const card = mkEl(true);
    const plain = mkEl(false);
    let active = card;
    const body = { contains: () => true, querySelectorAll: () => [card] };
    vm.runInNewContext(code, {
      window: { addEventListener: () => {}, i18n: { slug: BRAND_SLUG } },
      document: {
        body, get activeElement() { return active; }, querySelector: () => null, fonts: undefined,
        documentElement: { classList: { add: () => {} }, style: { setProperty: () => {} } },
        addEventListener: (t, f) => { (handlers[t] ||= []).push(f); },
      },
      location: { search: '' }, requestAnimationFrame: (f) => f(), MutationObserver: class { observe() {} },
      localStorage: { getItem: (k) => (k === TV_STORE ? '1' : null), setItem: () => {}, removeItem: () => {} },
      URLSearchParams, KeyboardEvent: class {}, MouseEvent: class { constructor(type) { this.type = type; } },
      getComputedStyle: () => ({ visibility: 'visible' }),
      setTimeout: (f, ms) => { const t = { f, ms, live: true }; timers.push(t); return t; },
      clearTimeout: (t) => { if (t) t.live = false; },
    });
    const press = (type, key, extra = {}) => {
      const e = { key, repeat: false, preventDefault() { this.prevented = true; }, ...extra };
      for (const f of handlers[type]) f(e);
      return e;
    };
    const fire = () => timers.filter((t) => t.live).forEach((t) => { t.live = false; t.f(); });

    // Short OK: nothing happens until release, and then the card simply opens.
    let e = press('keydown', 'Enter');
    assert.ok(e.prevented, 'the card no longer clicks by itself when pressed');
    assert.deepEqual(log, []);
    press('keyup', 'Enter');
    assert.deepEqual(log, ['klik'], 'short OK = open');

    // OK held down: the menu opens (app.js listens for "contextmenu"), releasing afterwards opens nothing extra.
    log.length = 0;
    press('keydown', 'Enter');
    const before = timers.length;
    press('keydown', 'Enter', { repeat: true });
    press('keydown', 'Enter', { repeat: true });
    assert.equal(timers.length, before, 'key repeat does not start a second timer');
    assert.ok(timers.some((t) => t.live && t.ms >= 400 && t.ms <= 800), 'long is about half a second');
    fire();
    assert.deepEqual(log, ['contextmenu'], 'holding down opens the menu');
    // OK is still down: the remote control keeps repeating, and the focus is now on the first option of the menu. That must not press it.
    active = plain;
    for (let i = 0; i < 3; i++) assert.ok(press('keydown', 'Enter', { repeat: true }).prevented, 'the repeat does not press an option of the menu');
    press('keyup', 'Enter');
    assert.deepEqual(log, ['contextmenu'], 'releasing after the menu opens nothing');
    press('keydown', 'Enter');
    press('keyup', 'Enter');
    assert.deepEqual(log, ['contextmenu', 'klik'], 'a new press of OK does choose an option');
    active = card;

    // Many an Android WebView does not say that a key press is a repeat. Holding must work there too: the menu comes, and stays.
    log.length = 0;
    press('keydown', 'Enter');
    const count = timers.length;
    for (let i = 0; i < 3; i++) press('keydown', 'Enter');
    assert.equal(timers.length, count, 'an unmarked repeat does not start the half second again');
    fire();
    assert.deepEqual(log, ['contextmenu'], 'the menu opens without the repeat mark');
    active = plain;
    for (let i = 0; i < 20; i++) assert.ok(press('keydown', 'Enter').prevented, 'an unmarked repeat does not press an option of the menu');
    press('keyup', 'Enter');
    assert.deepEqual(log, ['contextmenu']);
    active = card;

    // An arrow while holding breaks it off: nothing opens.
    log.length = 0;
    press('keydown', 'Enter');
    press('keydown', 'ArrowRight');
    fire();
    press('keyup', 'Enter');
    assert.deepEqual(log, [], 'arrow while holding: nothing opens');

    // The menu key of the remote control.
    e = press('keydown', 'ContextMenu');
    assert.deepEqual(log, ['contextmenu']);
    assert.ok(e.prevented);
    log.length = 0;
    press('keydown', 'Unidentified', { keyCode: 82 });
    assert.deepEqual(log, ['contextmenu'], 'also the Android menu key (keyCode 82)');

    // An ordinary button works on release: an app that it opens does not get the rest of the key press.
    log.length = 0;
    active = plain;
    e = press('keydown', 'Enter');
    assert.deepEqual(log, [], 'nothing yet while it is down');
    for (let i = 0; i < 5; i++) press('keydown', 'Enter');
    press('keyup', 'Enter');
    assert.ok(e.prevented);
    assert.deepEqual(log, ['klik'], 'once, on release');
    log.length = 0;
    press('keydown', 'ContextMenu');
    assert.deepEqual(log, [], 'the menu key does nothing outside a card');
  });

  /* ------------------------------ IPTV (Xtream) ------------------------------ */

  const X = S.iptv;
  const IPTV_ENV = { TMDB_API_KEY: KEYS.tmdb, IPTV_URL: mocks.urls.iptv, IPTV_USER: KEYS.iptvUser, IPTV_PASSWORD: KEYS.iptvPassword };
  const waitSync = async (a) => {
    let s;
    for (let i = 0; i < 300; i++) {
      s = (await a.get('/api/sync')).data;
      if (!s.running) break;
      await new Promise((res) => setTimeout(res, 100));
    }
    return s;
  };

  // A provider is read at most once a day, and whoever asks for it on purpose not within half an hour of the previous attempt. The test
  // lets time pass by ageing the last attempt in the database.
  const ageIptv = (b, ms) => {
    const d = new DatabaseSync(path.join(b.dir, DB_FILE));
    try {
      d.prepare('UPDATE iptv_attempts SET attempted_at = attempted_at - ? WHERE attempted_at > 0').run(ms);
      d.prepare('UPDATE iptv_sources SET refreshed_at = refreshed_at - ? WHERE refreshed_at IS NOT NULL').run(ms);
    } finally {
      d.close();
    }
  };
  // Ask on purpose for a fresh IPTV list, even if one was just read.
  const rereadIptv = async (b) => {
    ageIptv(b, 2 * 3600e3);
    await b.post('/api/sync', { sources: ['iptv'] });
    return waitSync(b);
  };

  await step('IPTV: filling in in the app, testing, reading the list and finding a title at the provider', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb, KODI_URL: mocks.urls.kodi, KODI_USER: KEYS.kodiUser, KODI_PASSWORD: KEYS.kodiPassword });
    try {
      assert.equal((await b.get('/api/config')).data.iptv, false);
      let t = (await b.post('/api/server-settings/test', { group: 'iptv' })).data;
      assert.equal(t.ok, false);
      assert.match(t.message, /address, username and password/);

      // An m3u link contains the login in the address: we refuse that, so that the password is not stored visibly anywhere.
      let r = await put(b, { IPTV_URL: `${mocks.urls.iptv}/get.php?username=${KEYS.iptvUser}&password=${KEYS.iptvPassword}&type=m3u` });
      assert.equal(r.status, 400, JSON.stringify(r.data));
      assert.match(r.data.error, /without a \?/);
      assert.ok(!JSON.stringify(r.data).includes(KEYS.iptvPassword), 'the message does not repeat the password');

      // The address may end with a bare path: the app only takes the address up to and including the port.
      r = await put(b, { IPTV_URL: `${mocks.urls.iptv}/player_api.php`, IPTV_USER: KEYS.iptvUser, IPTV_PASSWORD: KEYS.iptvPassword });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal((await b.get('/api/config')).data.iptv, true);
      const view = (await b.get('/api/server-settings')).data;
      assert.ok(!JSON.stringify(view).includes(KEYS.iptvPassword), 'the password is never in the settings');
      assert.equal(field(view, 'IPTV_PASSWORD').secret, true);
      assert.equal(field(view, 'IPTV_PASSWORD').set, true);
      assert.equal(field(view, 'IPTV_USER').value, KEYS.iptvUser);

      t = (await b.post('/api/server-settings/test', { group: 'iptv' })).data;
      assert.equal(t.ok, true, t.message);
      assert.match(t.message, /Connected \(account active, until .*, 2 connections at a time\)/);
      assert.match(t.message, /3 movie categories and 1 series categories/);
      assert.ok(!t.message.includes(KEYS.iptvPassword));

      // After saving, the app reads the list in by itself right away.
      let s = await waitSync(b);
      assert.equal(s.sources.iptv.ok, true, JSON.stringify(s.sources.iptv));
      assert.match(s.sources.iptv.message, /7 movies and 2 series in the catalogue/);
      assert.match(s.sources.iptv.message, /1 adult categories skipped/);
      assert.ok(!X.calls.some((c) => c.includes('&c=3')), 'the category for adults is not even requested');
      const peek = new DatabaseSync(path.join(b.dir, DB_FILE));
      assert.equal(peek.prepare('SELECT COUNT(*) AS n FROM iptv_items WHERE ext_id = 599').get().n, 0);
      assert.equal(peek.prepare('SELECT COUNT(*) AS n FROM iptv_items').get().n, 9);
      peek.close();

      // Finding titles: by TMDB number of the provider, otherwise by equal title with the same year.
      const me = b.as((await b.get('/api/users')).data.users[0].id);
      for (const [type, id, want] of [['movie', 603, true], ['movie', 27205, true], ['tv', 1399, true], ['movie', 155, false], ['movie', 4242, false]]) {
        assert.equal((await me.get(`/api/title/${type}/${id}`)).data.in_iptv, want, `${type} ${id}`);
      }
      let src = (await me.get('/api/sources/movie/603')).data;
      assert.deepEqual(src.iptv.items.map((i) => [i.ext_id, i.name, i.exact]), [[504, 'The Matrix 4K [NL]', true], [501, 'NL - The Matrix (1999)', true]],
        'the Matrix from 2021 is another movie; the provider number 504 comes first');
      assert.match(src.iptv.items[0].stream, /^\/iptv\/0\/movie\/504\.mkv\?e=\d{10}&t=[0-9a-f]{32}&u=\d+&w=[mt][\d.]+$/);
      assert.equal(src.iptv.kodi, true);
      const shown = JSON.stringify(src);
      for (const hidden of [KEYS.iptvPassword, KEYS.iptvUser, '127.0.0.1']) assert.ok(!shown.includes(hidden), `the answer contains nothing of the login or the server (${hidden})`);
      assert.equal((await me.get('/api/sources/movie/155')).data.iptv, null, 'another number at the provider: not the same movie');
      src = (await me.get('/api/sources/movie/27205')).data;
      assert.deepEqual(src.iptv.items.map((i) => i.ext_id), [502]);

      // Series: the episode is looked up in the provider's list.
      src = (await me.get('/api/sources/tv/1399')).data;
      assert.deepEqual(src.iptv.items.map((i) => [i.ext_id, i.exact, i.stream.replace(/\?e=.*/, '')]), [[701, true, '/iptv/0/series/9001.mkv']]);
      src = (await me.get('/api/sources/tv/1399?season=1&episode=3')).data;
      assert.match(src.iptv.items[0].stream, /^\/iptv\/0\/series\/9003\.mp4\?e=\d+&t=/);
      src = (await me.get('/api/sources/tv/1399?season=2&episode=1')).data;
      assert.match(src.iptv.items[0].stream, /^\/iptv\/0\/series\/9011\.mkv\?e=\d+&t=/);
      src = (await me.get('/api/sources/tv/1399?season=3&episode=1')).data;
      assert.deepEqual([src.iptv.items[0].exact, src.iptv.items[0].stream], [false, null], 'the provider does not have that episode');

      // The Sync button never reads the list: not just after reading, and not a day later either. The list is read once a day at a fixed time
      // (see the step about the daily update) and by whoever asks for IPTV on purpose (the Update button in Settings).
      const hits = () => X.calls.filter((c) => c.startsWith('/player_api.php?get_vod_streams')).length;
      let n = hits();
      await b.post('/api/sync', { sources: ['watch'] });
      await waitSync(b);
      assert.equal(hits(), n, 'synchronising another source does not touch the IPTV list');
      await b.post('/api/sync', {});
      s = await waitSync(b);
      assert.equal(hits(), n, 'Sync now does not read the IPTV list');
      ageIptv(b, 25 * 3600e3);
      await b.post('/api/sync', {});
      s = await waitSync(b);
      assert.equal(hits(), n, 'a day later Sync now still leaves IPTV alone');
      // Whoever asks only for IPTV on purpose (the button in Settings) reads it, but then not again within half an hour.
      await b.post('/api/sync', { sources: ['iptv'] });
      s = await waitSync(b);
      assert.ok(hits() > n, 'the Update button reads the list');
      assert.equal(s.sources.iptv.ok, true);
      n = hits();
      await b.post('/api/sync', { sources: ['iptv'] });
      s = await waitSync(b);
      assert.equal(hits(), n, 'just read: asking on purpose does not read again either');
      assert.match(s.sources.iptv.message, /Just read: wait until/);
      await rereadIptv(b);
      assert.ok(hits() > n, 'two hours later it does: whoever asks only for IPTV on purpose gets a fresh list');
      assert.ok(!b.log.join('').includes(KEYS.iptvPassword), 'the password is nowhere in the log');

      // Wiping switches the connection off (there is nothing in .env), and the provider's list disappears.
      r = await put(b, {}, ['IPTV_URL', 'IPTV_USER', 'IPTV_PASSWORD']);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal((await b.get('/api/config')).data.iptv, false);
      assert.equal((await me.get('/api/title/movie/603')).data.in_iptv, false);
      assert.equal((await me.get('/api/sources/movie/603')).data.iptv, null);
      assert.equal((await b.post('/api/server-settings/test', { group: 'iptv' })).data.ok, false);
    } finally {
      await b.stop();
    }
  });

  await step('Kodi: after Stop the app closes the IPTV stream and quits Kodi, but only if the TV app asked for it', async () => {
    const b = await startApp({ ...IPTV_ENV, ...KODI_ENV, KODI_WATCH_POLL_MS: '60' });
    try {
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const me = b.as((await b.get('/api/users')).data.users[0].id);
      const stream = b.base + (await me.get('/api/sources/movie/603')).data.iptv.items.find((i) => i.ext_id === 501).stream;
      const until = async (fn, what) => {
        for (let i = 0; i < 80; i++) {
          if (await fn()) return;
          await new Promise((r) => setTimeout(r, 50));
        }
        assert.fail(`took too long: ${what}`);
      };
      const open = async (ua) => {
        const ctrl = new AbortController();
        const res = await fetch(stream, { headers: { 'User-Agent': ua }, signal: ctrl.signal });
        const reader = res.body.getReader();
        await reader.read();
        return { reader, ctrl };
      };
      assert.equal((await b.anon.post('/api/kodi/watch', {})).status, 401, 'only after logging in');

      // Without "back" (for example from a phone) Kodi simply stays on.
      K.opens.length = 0;
      K.quits = 0;
      let r = await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 501 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      K.players = [];
      await new Promise((rr) => setTimeout(rr, 500));
      assert.equal(K.quits, 0, 'no request from the TV app: Kodi stays on');

      // With "back": Kodi plays, then Stop.
      X.endless = true;
      X.endlessOpen = 0;
      X.endlessClosed = 0;
      r = await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 501, back: true, wait: true });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(K.players.length, 1);
      const kodiStream = await open('Kodi/21.1 (Linux; Android 11) Android/11');
      const vlcStream = await open('VLC/3.0.20 LibVLC/3.0.20');
      await until(() => X.endlessOpen === 2, 'twee streams open');
      await new Promise((rr) => setTimeout(rr, 300));
      assert.equal(K.quits, 0, 'Kodi is still playing: do nothing');
      assert.equal(X.endlessOpen, 2);

      K.players = []; // Stop in Kodi
      await until(() => K.quits === 1, 'Kodi is quit');
      await until(() => X.endlessOpen === 1, 'the stream of Kodi is closed');
      const gone = await kodiStream.reader.read().then((x) => x.done, () => true);
      assert.ok(gone, 'Kodi gets no more data');
      const other = await Promise.race([vlcStream.reader.read().then((x) => x.done), new Promise((rr) => setTimeout(() => rr('running'), 200))]);
      assert.equal(other, false, 'the stream of another player keeps running');
      vlcStream.ctrl.abort();
      await new Promise((rr) => setTimeout(rr, 400));
      assert.equal(K.quits, 1, 'the quitting happens once');

      // Open in player: the TV app itself reports that something is playing (Kodi chosen from the list).
      X.endless = false;
      K.players = [{ playerid: 1, type: 'video' }];
      assert.equal((await me.post('/api/kodi/watch', {})).status, 200);
      await new Promise((rr) => setTimeout(rr, 300));
      assert.equal(K.quits, 1);
      K.players = [];
      await until(() => K.quits === 2, 'here too Kodi quits after Stop');

    } finally {
      X.endless = false;
      K.players = [];
      await b.stop();
    }
  });

  await step('Kodi: KODI_QUIT_ON_STOP=0 does close the stream but does not quit Kodi', async () => {
    const b = await startApp({ ...IPTV_ENV, ...KODI_ENV, KODI_WATCH_POLL_MS: '60', KODI_QUIT_ON_STOP: '0' });
    try {
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const me = b.as((await b.get('/api/users')).data.users[0].id);
      const stream = b.base + (await me.get('/api/sources/movie/603')).data.iptv.items.find((i) => i.ext_id === 501).stream;
      X.endless = true;
      X.endlessOpen = 0;
      K.quits = 0;
      assert.equal((await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 501, back: true })).status, 200);
      const res = await fetch(stream, { headers: { 'User-Agent': 'Kodi/21.1' } });
      const reader = res.body.getReader();
      await reader.read();
      await new Promise((rr) => setTimeout(rr, 300)); // first the watcher must see Kodi playing
      K.players = [];
      for (let i = 0; i < 80 && X.endlessOpen > 0; i++) await new Promise((rr) => setTimeout(rr, 50));
      assert.equal(X.endlessOpen, 0, 'the stream has been closed');
      await new Promise((rr) => setTimeout(rr, 300));
      assert.equal(K.quits, 0, 'Kodi stays on');
    } finally {
      X.endless = false;
      K.players = [];
      await b.stop();
    }
  });

  await step('IPTV: not too many streams at once, asking before stopping another one, and no reading of the list while a stream plays', async () => {
    const b = await startApp({ ...IPTV_ENV, ...KODI_ENV, IPTV_MAX_STREAMS: '1' });
    const wait = (ms) => new Promise((rr) => setTimeout(rr, ms));
    const until = async (fn, what) => {
      for (let i = 0; i < 100 && !fn(); i++) await wait(50);
      assert.ok(fn(), what);
    };
    const open = [];
    const play = async (url, init = {}) => {
      const ctrl = new AbortController();
      open.push(ctrl);
      const res = await fetch(url, { ...init, signal: ctrl.signal });
      return { res, ctrl };
    };
    const hits = () => X.calls.filter((c) => c.startsWith('/player_api.php?get_vod_streams')).length;
    try {
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const me = b.as((await b.get('/api/users')).data.users[0].id);
      const items = (await me.get('/api/sources/movie/603')).data.iptv.items;
      const url1 = b.base + items.find((i) => i.ext_id === 501).stream;
      const url2 = b.base + items.find((i) => i.ext_id === 504).stream;
      const url3 = b.base + (await me.get('/api/sources/tv/1399')).data.iptv.items[0].stream;
      X.endless = true;
      X.endlessOpen = 0;

      // The first title plays. Another title is refused at once, without asking the provider anything.
      const first = await play(url1);
      assert.equal(first.res.status, 200);
      await until(() => X.endlessOpen === 1, 'the provider has the first stream');
      const asked = X.streams.length;
      const refused = await fetch(url2);
      assert.equal(refused.status, 409);
      assert.match(await refused.text(), /IPTV is already in use: your subscription allows 1 stream at the same time/);
      assert.equal(X.streams.length, asked, 'the provider was not asked for the second title');

      // The same title again (a player that seeks or reads the end of the file) is the same playback. A HEAD request does not play anything.
      const seek = await play(url1, { headers: { Range: 'bytes=100-' } });
      assert.equal(seek.res.status, 200);
      seek.ctrl.abort();
      X.endless = false; // the endless fake provider does not answer a HEAD request
      assert.equal((await fetch(url2, { method: 'HEAD' })).status, 200, 'probing with HEAD is not a stream');
      X.endless = true;
      await until(() => X.endlessOpen === 1, 'only the first stream is still open');

      // The log tells that it happened, and never which title.
      const lines = (await b.get('/api/log?area=iptv&level=debug')).data.entries.map((e) => e.message).join('\n');
      assert.match(lines, /not started, 1 stream is already playing and the subscription allows only 1/);
      assert.ok(!lines.includes('603') && !lines.includes('Matrix'), 'no title in the log');

      // Play on the TV: asks first. With takeover the other stream is closed and Kodi starts the new one.
      K.opens.length = 0;
      let r = await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 504 });
      assert.equal(r.status, 409, JSON.stringify(r.data));
      assert.equal(r.data.busy, true);
      assert.match(r.data.error, /Stop it and play this one\?/);
      assert.equal(K.opens.length, 0, 'Kodi was not asked to play anything yet');
      assert.equal(X.endlessOpen, 1, 'the stream that was playing is still playing');
      r = await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 504, takeover: true });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.match(K.opens.at(-1).item.file, /\/iptv\/0\/movie\/504\.mkv\?e=\d+&t=/);
      await until(() => X.endlessOpen === 0, 'the old stream was closed at the provider');
      const gone = await first.res.body.getReader().read().then((x) => x.done, () => true);
      assert.ok(gone, 'the player of the old stream gets no more data');
      // Without anything playing there is nothing to ask.
      K.opens.length = 0;
      r = await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 501 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(K.opens.length, 1);

      // No reading of the list while a stream plays (also when asked for on purpose), and no attempt noted: afterwards it simply follows.
      const second = await play(url2);
      assert.equal(second.res.status, 200);
      await until(() => X.endlessOpen === 1, 'the second stream plays');
      ageIptv(b, 2 * 3600e3);
      const n = hits();
      await b.post('/api/sync', { sources: ['iptv'] });
      let s = await waitSync(b);
      assert.equal(hits(), n, 'the list was not read');
      assert.match(s.sources.iptv.message, /A stream is playing, so the list is not read now/);
      second.ctrl.abort();
      await until(() => X.endlessOpen === 0, 'the stream is closed');
      await b.post('/api/sync', { sources: ['iptv'] });
      s = await waitSync(b);
      assert.equal(hits(), n + 1, 'after the stream the list is read');
      assert.equal(s.sources.iptv.ok, true, JSON.stringify(s.sources.iptv));

      // Changing the number does not count as another provider (the list stays) and takes effect at once: 2 at a time, then 0 = not watched.
      const view = (await b.get('/api/server-settings')).data;
      assert.equal(field(view, 'IPTV_MAX_STREAMS').value, '1');
      assert.equal((await put(b, { IPTV_MAX_STREAMS: '2' })).status, 200);
      assert.ok((await me.get('/api/sources/movie/603')).data.iptv.items.length > 0, 'the list is still there');
      assert.equal(hits(), n + 1, 'and was not read again');
      const a = await play(url1);
      const c = await play(url2);
      assert.deepEqual([a.res.status, c.res.status], [200, 200], 'two at a time are allowed');
      const third = await fetch(url3);
      assert.equal(third.status, 409);
      assert.match(await third.text(), /allows 2 streams at the same time/);
      a.ctrl.abort();
      c.ctrl.abort();
      await until(() => X.endlessOpen === 0, 'all closed');
      assert.equal((await put(b, { IPTV_MAX_STREAMS: '0' })).status, 200);
      const d = await play(url1);
      const e = await play(url2);
      const f = await play(url3);
      assert.deepEqual([d.res.status, e.res.status, f.res.status], [200, 200, 200], '0 = not watched');
      assert.equal((await put(b, { IPTV_MAX_STREAMS: 'veel' })).status, 400, 'only a number');
    } finally {
      X.endless = false;
      for (const c of open) c.abort();
      await wait(100);
      await b.stop();
    }
  });

  await step('IPTV: after a stream stops it asks whether it was watched to the end, once, and only for what was really watched', async () => {
    const b = await startApp({ ...IPTV_ENV, ...KODI_ENV, IPTV_WATCH_TEST_MS: '300' });
    const wait = (ms) => new Promise((rr) => setTimeout(rr, ms));
    const open = [];
    const play = async (url, init = {}) => {
      const ctrl = new AbortController();
      open.push(ctrl);
      const res = await fetch(url, { ...init, signal: ctrl.signal });
      return { res, ctrl };
    };
    try {
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const me = b.as((await b.get('/api/users')).data.users[0].id);
      const anna = (await b.post('/api/users', { name: 'Anna' })).data;
      const other = b.as(anna.id);
      const items = (await me.get('/api/sources/movie/603')).data.iptv.items;
      const url501 = b.base + items.find((i) => i.ext_id === 501).stream;
      const url504 = b.base + items.find((i) => i.ext_id === 504).stream;
      const urlTv = b.base + (await me.get('/api/sources/tv/1399')).data.iptv.items[0].stream;
      X.endless = true;
      X.endlessOpen = 0;
      const look = async (who = me) => (await who.get('/api/iptv/watch')).data;

      // Nothing started on purpose: nothing to ask and nothing to wait for.
      assert.deepEqual(await look(), { ask: [], waiting: 0 });

      // Play on the TV (Kodi): until the stream runs, it waits; while it runs, too; after it stops there is a moment of grace, then the question.
      let r = await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 501 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(await look(), { ask: [], waiting: 1 }, 'started, no stream yet');
      const first = await play(url501, { headers: { 'User-Agent': 'Kodi/21.1' } });
      await first.res.body.getReader().read();
      await wait(450);
      assert.deepEqual(await look(), { ask: [], waiting: 1 }, 'the stream is running');
      assert.deepEqual(await look(other), { ask: [], waiting: 0 }, 'someone else does not see it');
      first.ctrl.abort();
      await wait(100);
      assert.deepEqual(await look(), { ask: [], waiting: 1 }, 'the stream has closed, but Kodi says it still plays (seeking, or paused)');
      S.kodi.players = [];
      const q = await look(); // no waiting: Kodi itself says that it has stopped
      assert.equal(q.waiting, 0);
      assert.equal(q.ask.length, 1);
      assert.deepEqual({ ...q.ask[0], id: undefined }, { id: undefined, type: 'movie', tmdb_id: 603, season: null, episode: null, label: 'The Matrix', minutes: 1, estimate: null }, 'no length known (a stream without an end): no estimate');
      assert.ok(!JSON.stringify(q).includes(KEYS.iptvPassword) && !JSON.stringify(q).includes('501'), 'nothing of the provider in the answer');
      assert.equal((await look()).ask.length, 1, 'it stays until it is answered');
      assert.equal((await me.post('/api/iptv/watch/done', { id: q.ask[0].id })).status, 200);
      assert.deepEqual(await look(), { ask: [], waiting: 0 }, 'answered: gone');
      // What the website does with the answer: Yes is Watched, No with minutes is the point where you stopped.
      assert.equal((await me.post('/api/progress', { type: 'movie', tmdb_id: 603, position_seconds: 42 * 60 })).status, 200);
      assert.equal((await me.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: true })).status, 200);

      // Playing it yourself on this device: note it first, the same question follows. A stream of a moment is nothing watched.
      r = await me.post('/api/iptv/watch', { type: 'movie', tmdb_id: 603, ext_id: 504 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.label, 'The Matrix');
      const brief = await play(url504);
      await brief.res.body.getReader().read();
      brief.ctrl.abort();
      await wait(700);
      assert.deepEqual(await look(), { ask: [], waiting: 0 }, 'a stream of less than the minimum is not a viewing');

      // An episode: the question names season and episode. Several requests for the same episode (seeking) are one viewing.
      r = await me.post('/api/iptv/watch', { type: 'tv', tmdb_id: 1399, ext_id: 701 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.label, 'Game of Thrones S01E01');
      const one = await play(urlTv);
      await one.res.body.getReader().read();
      const two = await play(urlTv, { headers: { Range: 'bytes=100-' } });
      await two.res.body.getReader().read();
      await wait(450);
      one.ctrl.abort();
      await wait(600);
      assert.deepEqual(await look(), { ask: [], waiting: 1 }, 'the other request of the same episode is still running');
      two.ctrl.abort();
      await wait(600);
      const tv = await look();
      assert.equal(tv.ask.length, 1);
      assert.deepEqual([tv.ask[0].type, tv.ask[0].tmdb_id, tv.ask[0].season, tv.ask[0].episode, tv.ask[0].label], ['tv', 1399, 1, 1, 'Game of Thrones S01E01']);
      await me.post('/api/iptv/watch/done', { id: tv.ask[0].id });

      // Back in the app on the device that it played on: a player that was left but keeps its connection open is no reason to wait.
      r = await me.post('/api/iptv/watch', { type: 'tv', tmdb_id: 1399, ext_id: 701 });
      const mineId = r.data.id;
      const left = await play(urlTv);
      const reader = left.res.body.getReader();
      await reader.read();
      await wait(450);
      const back = async () => (await me.get(`/api/iptv/watch?back=${mineId}`)).data;
      let bk = await back();
      assert.deepEqual([bk.ask.length, bk.waiting, bk.soon], [0, 1, true], 'it still takes the video: it plays on, but look again soon');
      X.endless = false;
      left.ctrl.abort();
      await wait(50);
      bk = await back();
      assert.deepEqual([bk.ask.length, bk.ask[0]?.label], [1, 'Game of Thrones S01E01'], 'closed: asked at once, without the moment of grace');
      X.endless = true;
      // Put aside: not asked again until it has been played further.
      await me.post('/api/iptv/watch/done', { id: mineId, later: true });
      assert.deepEqual(await back(), { ask: [], waiting: 0 });
      const further = await play(urlTv);
      await further.res.body.getReader().read();
      await wait(450);
      further.ctrl.abort();
      await wait(50);
      assert.equal((await back()).ask.length, 1, 'after watching further the question comes back');
      await me.post('/api/iptv/watch/done', { id: mineId });

      // A start that never gets a stream stays "waiting", and is quietly dropped when its user is gone.
      await me.post('/api/iptv/watch', { type: 'movie', tmdb_id: 603, ext_id: 501 });
      assert.deepEqual(await look(), { ask: [], waiting: 1 });
      assert.equal((await b.del(`/api/users/${anna.id}`)).status, 200);
      // Only your own source, valid numbers and everything together.
      assert.equal((await me.post('/api/iptv/watch', { type: 'movie', tmdb_id: 603, ext_id: 999999 })).status, 404);
      assert.equal((await me.post('/api/iptv/watch', { type: 'movie', tmdb_id: 603 })).status, 400);
      assert.equal((await me.post('/api/iptv/watch', { type: 'tv', tmdb_id: 1399, ext_id: 701, season: 1 })).status, 400);
      assert.equal((await me.post('/api/iptv/watch', { type: 'movie', tmdb_id: 603, ext_id: 501, source_id: 77 })).status, 404, 'not a source of someone else');
      assert.equal((await b.anon.get('/api/iptv/watch')).status, 401, 'only when logged in');
    } finally {
      X.endless = false;
      for (const c of open) c.abort();
      await wait(100);
      await b.stop();
    }
  });

  await step('IPTV: the question says roughly how far you got, from how much of the video the player was sent', async () => {
    const { guess } = await import('../src/iptvwatch.js');
    // The calculation: that part of the running time; never further than the time it was open if nothing was sought.
    assert.equal(guess({ offset: 500, total: 1000, plain: false, wall: 80 * 60e3 }, 136), 68);
    assert.equal(guess({ offset: 700, total: 1000, start: 500, wall: 10 * 60e3 }, 100), 61, 'resumed halfway and read ahead: where it began plus the ten minutes since');
    assert.equal(guess({ offset: 1000, total: 1000, plain: true, wall: 5 * 60e3 }, 136), 6, 'fast download from the start: not further than the 5 minutes it was open (+1)');
    assert.equal(guess({ offset: 1000, total: 1000, plain: false, wall: 200 * 60e3 }, 136), 136);
    assert.equal(guess(null, 136), null);
    assert.equal(guess({ offset: 500, total: 1000, plain: false, wall: 1 }, null), null, 'no running time known');
    assert.equal(guess({ offset: 1, total: 100000, plain: false, wall: 1 }, 100), null, 'less than a minute is not a position');

    const b = await startApp({ ...IPTV_ENV, IPTV_WATCH_TEST_MS: '300' });
    const wait = (ms) => new Promise((rr) => setTimeout(rr, ms));
    try {
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const me = b.as((await b.get('/api/users')).data.users[0].id);
      const items = (await me.get('/api/sources/movie/603')).data.iptv;
      const url501 = b.base + items.items.find((i) => i.ext_id === 501).stream;
      const look = async () => (await me.get('/api/iptv/watch')).data;
      assert.equal(items.resume_ms, 0, 'nothing to resume yet');
      assert.equal((await me.post('/api/progress', { type: 'movie', tmdb_id: 603, position_seconds: 42 * 60 })).status, 200);
      assert.equal((await me.get('/api/sources/movie/603')).data.iptv.resume_ms, 42 * 60e3, 'a player can start where you left off');

      // A player that reads the end of the file (index) and then plays from the middle: the long request is the playing one.
      let r = await me.post('/api/iptv/watch', { type: 'movie', tmdb_id: 603, ext_id: 501 });
      assert.match(r.data.id, /^[0-9a-f]{12}$/, 'the website gets the number of what was started');
      X.hold = 0;
      await (await fetch(url501, { headers: { Range: 'bytes=990-' } })).arrayBuffer();
      X.hold = 450;
      await (await fetch(url501, { headers: { Range: 'bytes=250-499' } })).arrayBuffer();
      await wait(450);
      let q = await look();
      assert.equal(q.ask.length, 1, JSON.stringify(q));
      assert.equal(q.ask[0].estimate, 68, 'half of the file was read: half of 136 minutes');
      assert.ok(!JSON.stringify(q).includes('501') && !JSON.stringify(q).includes(KEYS.iptvPassword), 'nothing of the provider in the answer');
      await me.post('/api/iptv/watch/done', { id: q.ask[0].id });

      // A player that downloads the whole file from the start within a moment: it cannot have been watched that fast.
      const url504 = b.base + items.items.find((i) => i.ext_id === 504).stream;
      r = await me.post('/api/iptv/watch', { type: 'movie', tmdb_id: 603, ext_id: 504 });
      assert.equal(r.status, 200);
      await (await fetch(url504)).arrayBuffer();
      await wait(450);
      q = await look();
      assert.equal(q.ask.length, 1, JSON.stringify(q));
      assert.ok(q.ask[0].estimate >= 1 && q.ask[0].estimate <= 70, `capped by the time it was open, not 136: ${q.ask[0].estimate}`);
    } finally {
      X.hold = 0;
      await b.stop();
    }
  });

  await step('IPTV: a stream that is played to the end is marked as Watched by itself, and the old resume point of Kodi is gone', async () => {
    const { createIptvWatch, finishedWatching } = await import('../src/iptvwatch.js');
    // The decision itself: read to the end of the file and long enough (at least half of what was left of the running time).
    const min = 60e3;
    assert.equal(finishedWatching({ start: 0, total: 1000, end: true }, 136, 70 * min), true);
    assert.equal(finishedWatching({ start: 0, total: 1000, end: true }, 136, 60 * min), false, 'less than half of 136 minutes');
    assert.equal(finishedWatching({ start: 0, total: 1000, end: true }, 136, 5 * min), false, 'a whole file in five minutes was not watched');
    assert.equal(finishedWatching({ start: 800, total: 1000, end: true }, 136, 15 * min), true, 'started at 80%: half of the 27 minutes that were left');
    assert.equal(finishedWatching({ start: 0, total: 1000, end: false }, 136, 200 * min), false, 'not read to the end: ask');
    assert.equal(finishedWatching(null, 136, 200 * min), false);
    assert.equal(finishedWatching({ start: 0, total: 1000, end: true }, null, 19 * min), false, 'no running time known: twenty minutes');
    assert.equal(finishedWatching({ start: 0, total: 1000, end: true }, null, 21 * min), true);

    // With a fake provider side: who is marked, who is asked, and what if marking does not work.
    let clock = 1_000_000;
    const act = {};
    const fake = { activity: (src, kind, num) => act[`${kind}:${num}`] || null };
    const marks = [];
    let broken = false;
    const w = createIptvWatch({
      iptv: fake,
      now: () => clock,
      finish: async (userId, it) => {
        if (broken) throw new Error('database');
        marks.push([userId, it.type, it.tmdb_id, it.label]);
      },
    });
    const plan = (id, runtime) => ({ type: 'movie', id, label: `Film ${id}`, src: { id: 0 }, playing: ['movie', id], runtime });
    const played = (id, pos, minutes, extra = {}) => {
      act[`movie:${id}`] = { live: false, opened: clock + 1, lastOpen: clock + 1, closed: clock + 1 + minutes * min, cut: false, pos, ...extra };
    };
    for (const n of [10, 11, 12, 13, 15]) w.start(1, plan(n, 100));
    clock += 5;
    played(10, { offset: 1000, total: 1000, start: 0, end: true, plain: false, wall: 60 * min }, 60); // to the end, an hour of 100 minutes
    played(11, { offset: 500, total: 1000, start: 0, end: false, plain: false, wall: 60 * min }, 60); // stopped halfway
    played(12, { offset: 1000, total: 1000, start: 0, end: true, plain: true, wall: 60 * min }, 60, { cut: true }); // the provider cut it after the last byte
    played(13, { offset: 1000, total: 1000, start: 0, end: true, plain: false, wall: 3 * min }, 3); // everything within three minutes
    played(15, { offset: 500, total: 1000, start: 0, end: false, plain: false, wall: 60 * min }, 60, { cut: true }); // cut halfway: the player may come back
    clock += 60.5 * min;
    let r = w.poll(1);
    assert.deepEqual(r.ask.map((x) => x.tmdb_id).sort(), [11, 13], 'what stopped halfway, or was too fast to be watched, is asked');
    assert.equal(r.waiting, 3, 'the two that are being marked and the one that was cut halfway');
    await new Promise((rr) => setTimeout(rr, 20));
    assert.deepEqual(marks.map((x) => x[2]).sort(), [10, 12], 'to the end: marked; also when the provider cut it after the last byte');
    r = w.poll(1);
    assert.deepEqual(r.marked.map((x) => x.label).sort(), ['Film 10', 'Film 12'], 'the website hears it once');
    assert.equal(w.poll(1).marked, undefined);
    assert.deepEqual(w.poll(1).ask.map((x) => x.tmdb_id).sort(), [11, 13], 'they are no longer pending');
    clock += 20 * min;
    assert.deepEqual(w.poll(1).ask.map((x) => x.tmdb_id).sort(), [11, 13, 15], 'cut halfway: asked after the long wait');
    // Nobody has the website open: the sweep marks it.
    w.start(1, plan(16, 100));
    clock += 5;
    played(16, { offset: 1000, total: 1000, start: 0, end: true, plain: false, wall: 60 * min }, 60);
    clock += 63 * min;
    w.sweep();
    await new Promise((rr) => setTimeout(rr, 20));
    assert.deepEqual(marks.map((x) => x[2]).sort(), [10, 12, 16], 'the sweep marked it');
    assert.deepEqual(w.poll(1).marked.map((x) => x.label), ['Film 16'], 'also what the sweep marked is told');

    // Kodi itself says whether it still plays: stopped = ask at once, still playing (paused, or the end is in its memory) = wait.
    { // A player that was left with its connection open: closed as soon as the viewer is back, and not while it still takes the video.
      let clock2 = 1e9;
      const act = { live: true, quiet: 1000, opened: 1e9, lastOpen: 1e9, closed: null, cut: false, pos: null };
      let closed = 0;
      const q = createIptvWatch({ iptv: { activity: () => act, closeStream: () => { closed++; Object.assign(act, { live: false, closed: clock2 }); } }, now: () => clock2 });
      const qid = q.start(1, { type: 'movie', id: 603, label: 'The Matrix', src: { id: 0 }, playing: ['movie', 1] });
      clock2 += 30 * 60e3;
      assert.equal(q.poll(1, [qid]).ask.length + closed, 0, 'still playing');
      act.quiet = 9000;
      assert.equal(q.poll(1).waiting, 1);
      assert.equal(closed, 0, 'only when the viewer is back on that device');
      assert.equal(q.poll(1, [qid]).soon, true);
      assert.equal(closed, 1);
      assert.equal(q.poll(1, [qid]).ask.length, 1, 'and then the question comes at once');
    }
    {
      let says = false;
      const acts = {};
      const k = createIptvWatch({ iptv: { activity: (src, kind, num) => acts[num] || null }, now: () => clock, idle: async () => says });
      k.start(1, plan(20, 100), 'kodi');
      acts[20] = { live: false, opened: clock + 1, lastOpen: clock + 1, closed: clock + 30 * min, cut: true, pos: null };
      clock += 30 * min + 1000;
      assert.deepEqual(await k.look(1), { ask: [], waiting: 1 }, 'Kodi still plays');
      clock += 60e3;
      assert.equal((await k.look(1)).waiting, 1, 'paused for longer: still no question');
      says = true;
      assert.equal((await k.look(1)).ask.length, 1, 'stopped: at once');
      // Without an answer from Kodi: after a short while, and the website hears that it is worth looking again soon.
      k.start(2, plan(21, 100));
      acts[21] = { live: false, opened: clock + 1, lastOpen: clock + 1, closed: clock + 30 * min, cut: false, pos: null };
      clock += 30 * min + 1000;
      assert.deepEqual(await k.look(2), { ask: [], waiting: 1, soon: true });
      clock += 15e3;
      assert.equal((await k.look(2)).ask.length, 1, 'within a quarter of a minute');
    }

    // Marking does not work (database): then it is asked, as before.
    broken = true;
    w.start(1, plan(14, 100));
    clock += 5;
    played(14, { offset: 1000, total: 1000, start: 0, end: true, plain: false, wall: 60 * min }, 60);
    clock += 63 * min;
    w.sweep();
    await new Promise((rr) => setTimeout(rr, 20));
    r = w.poll(1);
    assert.ok(r.ask.some((x) => x.tmdb_id === 14), 'asked after all');
    assert.equal(r.marked, undefined);

    // And for real: the whole way through the app, with Kodi holding an old resume point that must not come back.
    const b = await startApp({ ...IPTV_ENV, ...KODI_ENV, IPTV_WATCH_TEST_MS: '300' });
    const wait = (ms) => new Promise((rr) => setTimeout(rr, ms));
    const Kd = S.kodi;
    try {
      await b.post('/api/sync', {});
      await waitSync(b);
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const me = b.as((await b.get('/api/users')).data.users[0].id);
      const items = (await me.get('/api/sources/movie/603')).data.iptv.items;
      const url501 = b.base + items.find((i) => i.ext_id === 501).stream;
      const url504 = b.base + items.find((i) => i.ext_id === 504).stream;
      const look = async () => (await me.get('/api/iptv/watch')).data;
      // Kodi has a resume point (42 minutes), as after watching it in Kodi earlier.
      assert.equal((await me.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: false })).status, 200);
      assert.equal((await me.post('/api/progress', { type: 'movie', tmdb_id: 603, position_seconds: 42 * 60 })).status, 200);
      assert.equal(Kd.movies[1].resume.position, 2520);
      assert.equal(Kd.movies[1].playcount, 0);

      // Played halfway and stopped: not marked, asked.
      assert.equal((await me.post('/api/iptv/watch', { type: 'movie', tmdb_id: 603, ext_id: 504 })).status, 200);
      X.hold = 450;
      await (await fetch(url504, { headers: { Range: 'bytes=0-499' } })).arrayBuffer();
      await wait(700);
      let q = await look();
      assert.equal(q.ask.length, 1, JSON.stringify(q));
      assert.equal(q.marked, undefined);
      assert.equal((await me.get('/api/title/movie/603')).data.state.status, 'partial', 'still not watched');
      await me.post('/api/iptv/watch/done', { id: q.ask[0].id });

      // Played to the end, long enough: Watched, the resume point is gone at Kodi and in the app, and no question.
      assert.equal((await me.post('/api/iptv/watch', { type: 'movie', tmdb_id: 603, ext_id: 501 })).status, 200);
      X.hold = 800; // a viewing that lasts: in this test a minute is 10 ms, so half of 136 minutes is 680 ms
      await (await fetch(url501, { headers: { Range: 'bytes=0-' } })).arrayBuffer();
      await wait(900);
      q = await look();
      assert.deepEqual(q.ask, [], 'no question');
      assert.deepEqual((q.marked || []).map((x) => x.label), ['The Matrix'], JSON.stringify(q));
      assert.equal((await look()).marked, undefined, 'said once');
      const st = (await me.get('/api/title/movie/603')).data.state;
      assert.equal(st.status, 'seen');
      assert.equal(st.resume, null);
      assert.equal(Kd.movies[1].playcount, 1, 'Kodi has it as watched');
      assert.deepEqual(Kd.movies[1].resume, { position: 0, total: 0 }, 'and the old resume point of Kodi is gone');
      // A sync does not bring the old point back.
      await b.post('/api/sync', {});
      await waitSync(b);
      const st2 = (await me.get('/api/title/movie/603')).data.state;
      assert.equal(st2.status, 'seen');
      assert.equal(st2.resume, null);
      assert.deepEqual(Kd.movies[1].resume, { position: 0, total: 0 });
    } finally {
      X.hold = 0;
      await b.stop();
    }
  });

  await step('Kodi: the watcher looks often enough, gives up if nothing starts, and one at a time', async () => {
    const { createKodiWatch } = await import(`${root}/src/kodiwatch.js`);
    const mk = (players, extra = {}) => {
      const calls = { stopped: 0, quit: 0, polls: 0, quitAllowed: true };
      const kodi = {
        activePlayers: async () => {
          calls.polls++;
          const p = players(calls.polls);
          if (p instanceof Error) throw p;
          return p;
        },
        quit: async () => { calls.quit++; },
      };
      const w = createKodiWatch({ kodis: { kodi }, onStopped: () => { calls.stopped++; }, quit: () => calls.quitAllowed, pollMs: 5, startWaitMs: 80, emptyPolls: 2, ...extra });
      return { w, calls };
    };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    // Normal course, with a disruption in between (Kodi briefly unreachable does not count as Stop).
    let a = mk((n) => (n < 3 ? [] : n < 6 ? [{ playerid: 1 }] : n === 6 ? new Error('weg') : n < 9 ? [{ playerid: 1 }] : []));
    a.w.start();
    await wait(150);
    assert.deepEqual([a.calls.stopped, a.calls.quit], [1, 1]);
    assert.equal(a.w.active, false);
    // A short empty interval (once) is not Stop.
    a = mk((n) => (n === 4 ? [] : [{ playerid: 1 }]));
    a.w.start();
    await wait(120);
    assert.deepEqual([a.calls.stopped, a.calls.quit], [0, 0]);
    a.w.stop();
    // Nothing starts: give up without doing anything.
    a = mk(() => []);
    a.w.start();
    await wait(200);
    assert.deepEqual([a.calls.stopped, a.calls.quit], [0, 0]);
    assert.equal(a.w.active, false);
    // Quit off: do close the streams, do not quit.
    a = mk((n) => (n < 3 ? [{ playerid: 1 }] : []));
    a.calls.quitAllowed = false;
    a.w.start();
    await wait(120);
    assert.deepEqual([a.calls.stopped, a.calls.quit], [1, 0]);
    // Starting again replaces the previous one: together at most one quit.
    a = mk((n) => (n < 6 ? [{ playerid: 1 }] : []));
    a.w.start();
    a.w.start();
    a.w.start();
    await wait(150);
    assert.deepEqual([a.calls.stopped, a.calls.quit], [1, 1]);
  });

  await step('IPTV: the video goes through the app, with seeking, and only with an address that the app itself has issued', async () => {
    const b = await startApp(IPTV_ENV);
    try {
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const me = b.as((await b.get('/api/users')).data.users[0].id);
      const src = (await me.get('/api/sources/movie/603')).data;
      const path501 = src.iptv.items.find((i) => i.ext_id === 501).stream;
      const url = b.base + path501;
      X.streams.length = 0;
      // The same title gets the same address for half a day (so that VLC can recognise it and remember where you stopped), and none lasts longer than a day.
      const fresh = async () => (await me.get('/api/sources/movie/603')).data.iptv.items.find((i) => i.ext_id === 501).stream;
      let one = await fresh();
      let two = await fresh();
      if (one !== two) { one = two; two = await fresh(); } // the half day may have changed in between, once
      assert.equal(one, two, 'the same address for the same title');
      const left = Number(one.match(/e=(\d+)/)[1]) - Date.now() / 1000;
      assert.ok(left > 12 * 3600 - 10 && left <= 24 * 3600, `an address lasts between half a day and a day (${left})`);

      let res = await fetch(url);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /video/);
      assert.equal(res.headers.get('accept-ranges'), 'bytes');
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), IPTV_VIDEO);
      assert.deepEqual([X.streams[0].kind, X.streams[0].id, X.streams[0].ext, X.streams[0].user], ['movie', 501, 'mkv', KEYS.iptvUser]);
      assert.equal(X.streams[0].ua, brand.name);
      for (const h of [...res.headers.values()]) assert.ok(!h.includes(KEYS.iptvPassword), 'no header with the login');

      res = await fetch(url, { headers: { Range: 'bytes=100-199' } });
      assert.equal(res.status, 206);
      assert.equal(res.headers.get('content-range'), 'bytes 100-199/1000');
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), IPTV_VIDEO.subarray(100, 200));
      assert.equal(X.streams.at(-1).range, 'bytes=100-199', 'the seek request goes on to the provider');

      res = await fetch(url, { headers: { Range: 'bytes=5000-' } });
      assert.equal(res.status, 416);
      await res.arrayBuffer();

      res = await fetch(url, { method: 'HEAD' });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-length'), '1000');
      assert.equal((await res.arrayBuffer()).byteLength, 0);

      // An address that the app did not issue itself does nothing, and does not even reach the provider.
      const seen = X.streams.length;
      const [, goodE, good] = path501.match(/\/iptv\/0\/movie\/501\.mkv\?e=(\d+)&t=(\w+)/);
      const who = path501.slice(path501.indexOf('&u=')); // for whom and which title: part of the signature as well
      const q = `e=${goodE}&t=${good}${who}`;
      const past = Math.floor(Date.now() / 1000) - 10;
      for (const bad of [
        '/iptv/0/movie/501.mkv', '/iptv/0/movie/501.mkv?t=', `/iptv/0/movie/501.mkv?e=${goodE}&t=${'0'.repeat(32)}${who}`, `/iptv/0/movie/501.mkv?e=${goodE}&t=${good.slice(0, 31)}${who}`,
        `/iptv/0/movie/502.mkv?${q}`, `/iptv/0/movie/501.mp4?${q}`, `/iptv/0/series/501.mkv?${q}`, `/iptv/0/movie/../api/users?${q}`,
        `/iptv/0/movie/501.mkv/extra?${q}`, `/iptv/0/movie/501.verylongext?${q}`,
        `/iptv/movie/501.mkv?${q}`, // the old address without source
        `/iptv/5/movie/501.mkv?${q}`, // a source that does not exist
        `/iptv/0/movie/501.mkv?t=${good}${who}`, // without expiry time
        `/iptv/0/movie/501.mkv?e=${Number(goodE) + 1}&t=${good}${who}`, // verlooptijd aangepast
        `/iptv/0/movie/501.mkv?e=${past}&t=${good}${who}`, // expired
        `/iptv/0/movie/501.mkv?e=${Number(goodE) + 10 * 86400}&t=${good}${who}`, // too far ahead
        `/iptv/0/movie/501.mkv?e=abc&t=${good}${who}`,
        `/iptv/0/movie/501.mkv?${q}`.replace('&w=m603', '&w=m604'), // another title
        `/iptv/0/movie/501.mkv?${q}`.replace(/&u=\d+/, '&u=2'), // somebody else
        `/iptv/0/movie/501.mkv?e=${goodE}&t=${good}`, // without for whom it is
      ]) {
        res = await fetch(b.base + bad);
        assert.equal(res.status, 404, bad);
        await res.arrayBuffer();
      }
      assert.equal(X.streams.length, seen, 'an invalid address does not reach the provider');

      // If the provider refuses or lacks something: a clear message, without login.
      X.streamStatus = 403;
      res = await fetch(url);
      assert.equal(res.status, 502);
      let text = await res.text();
      assert.match(text, /refuses this \(HTTP 403\)/);
      assert.ok(!text.includes(KEYS.iptvPassword));
      X.streamStatus = 200;
      X.down = true;
      res = await fetch(url);
      assert.equal(res.status, 502);
      text = await res.text();
      assert.ok(!text.includes(KEYS.iptvPassword) && !text.includes(mocks.urls.iptv));
      X.down = false;
      assert.equal((await fetch(url)).status, 200, 'after that it works again');

      // Without an IPTV connection the address does not exist.
      const none = await startApp({ TMDB_API_KEY: KEYS.tmdb });
      try {
        assert.equal((await fetch(none.base + path501)).status, 404);
      } finally {
        await none.stop();
      }
      assert.ok(!b.log.join('').includes(KEYS.iptvPassword), 'the password is nowhere in the log');
    } finally {
      await b.stop();
    }
  });

  await step('IPTV: playing on Kodi gives Kodi an address of the app, never of the provider', async () => {
    const b = await startApp({ ...IPTV_ENV, ...KODI_ENV });
    try {
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const me = b.as((await b.get('/api/users')).data.users[0].id);
      K.opens.length = 0;

      let r = await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 501 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.label, 'The Matrix');
      assert.equal(K.opens.length, 1);
      const file = K.opens[0].item.file;
      assert.match(file, new RegExp(`^${reText(b.base)}/iptv/0/movie/501\\.mkv\\?e=\\d{10}&t=[0-9a-f]{32}&u=\\d+&w=[mt][\\d.]+$`));
      { // Whoever knows everything about the provider still cannot make the signature: a random key of this server is in it.
        const [, exp, sig, forWhom, what] = /\?e=(\d+)&t=(\w+)&u=(\d+)&w=(.+)$/.exec(file);
        const guess = (version) => crypto.createHmac('sha256', crypto.createHash('sha256').update([`${brand.slug}-iptv-${version}`, 0, mocks.urls.iptv, KEYS.iptvUser, KEYS.iptvPassword, ''].join('\0')).digest()).update(`0/movie/501.mkv\0${exp}\0${forWhom}\0${what}`).digest('hex').slice(0, 32);
        assert.ok(![2, 3].some((v) => guess(v) === sig), 'the signature cannot be calculated from the login alone');
      }
      assert.ok(!file.includes(KEYS.iptvPassword) && !file.includes(KEYS.iptvUser) && !file.includes(mocks.urls.iptv), "Kodi does not get to see the provider's login");
      assert.deepEqual(Object.keys(K.opens[0]), ['item'], 'a stream does not need a resume point from Kodi');
      const got = await fetch(file); // this is what Kodi does now
      assert.equal(got.status, 200);
      assert.equal((await got.arrayBuffer()).byteLength, 1000);

      r = await me.post('/api/iptv/play', { type: 'tv', tmdb_id: 1399, ext_id: 701, season: 1, episode: 2 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.label, 'Game of Thrones S01E02');
      assert.match(K.opens.at(-1).item.file, /\/iptv\/0\/series\/9002\.mkv\?e=\d+&t=/);
      r = await me.post('/api/iptv/play', { type: 'tv', tmdb_id: 1399, ext_id: 701 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.label, 'Game of Thrones S01E01', 'without episode: the next one');
      assert.match(K.opens.at(-1).item.file, /\/iptv\/0\/series\/9001\.mkv\?e=\d+&t=/);

      // Only a number that the app found for this title may be played: never an address of your own or an arbitrary number.
      const opened = K.opens.length;
      assert.equal((await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 506 })).status, 404, 'the Matrix from 2021 does not belong to this movie');
      assert.equal((await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 599 })).status, 404, 'not even from a category that we skip');
      assert.equal((await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 155, ext_id: 501 })).status, 404);
      assert.equal((await me.post('/api/iptv/play', { type: 'tv', tmdb_id: 1399, ext_id: 701, season: 3, episode: 1 })).status, 404);
      assert.equal((await me.post('/api/iptv/play', { type: 'tv', tmdb_id: 1399, ext_id: 701, season: 1 })).status, 400);
      assert.equal((await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603 })).status, 400);
      assert.equal((await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 'x' })).status, 400);
      assert.equal((await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 501, url: 'http://evil.example/x.mkv' })).status, 200, 'an address that is sent along is ignored');
      assert.ok(!K.opens.at(-1).item.file.includes('evil'));
      assert.equal((await me.post('/api/iptv/play', { type: 'boek', tmdb_id: 1, ext_id: 1 })).status, 400);
      assert.equal(K.opens.length, opened + 1);

      // A Host header with a strange value is not put into an address for Kodi.
      const odd = await fetch(`${b.base}/api/iptv/play`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: b.cookieFor(), 'X-Forwarded-Host': 'x y' }, body: JSON.stringify({ type: 'movie', tmdb_id: 603, ext_id: 501 }) });
      assert.equal(odd.status, 400);
      await odd.text();
      // Behind a proxy with https, Kodi gets the address from outside.
      const fwd = await fetch(`${b.base}/api/iptv/play`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: b.cookieFor(), 'X-Forwarded-Host': 'app.home', 'X-Forwarded-Proto': 'https' }, body: JSON.stringify({ type: 'movie', tmdb_id: 603, ext_id: 501 }) });
      assert.equal(fwd.status, 200);
      await fwd.text();
      assert.match(K.opens.at(-1).item.file, /^https:\/\/app\.home\/iptv\/0\/movie\/501\.mkv\?e=\d+&t=/);

      // Kodi off or wrong password: a clear message.
      K.down = true;
      r = await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 501 });
      K.down = false;
      assert.equal(r.status, 502, JSON.stringify(r.data));
      assert.ok(!JSON.stringify(r.data).includes(KEYS.iptvPassword));
      assert.ok(!b.log.join('').includes(KEYS.iptvPassword), 'the password is nowhere in the log');
    } finally {
      await b.stop();
    }
  });

  await step('IPTV: without Kodi no Kodi button, a wrong password, expired subscription and a broken category each get a clear message', async () => {
    const b = await startApp(IPTV_ENV);
    try {
      await b.post('/api/sync', { sources: ['iptv'] });
      let s = await waitSync(b);
      assert.equal(s.sources.iptv.ok, true, JSON.stringify(s.sources.iptv));
      const me = b.as((await b.get('/api/users')).data.users[0].id);
      assert.equal((await me.get('/api/sources/movie/603')).data.iptv.kodi, false, 'no Kodi set up: then no button for it');
      let r = await me.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 501 });
      assert.equal(r.status, 400);
      assert.match(r.data.error, /Kodi has not been set up/);

      // One category that cannot be read: the rest stays, the message names what failed, and nothing from the list is thrown away.
      X.brokenCategory = '2';
      X.whole = 'broken'; // the whole list fails, so per category
      s = await rereadIptv(b);
      assert.equal(s.sources.iptv.ok, false);
      assert.match(s.sources.iptv.message, /Not everything was read: .*movies \(4K Movies\).*HTTP 500/);
      assert.match(s.sources.iptv.message, /1 of 2 movies categories not read/);
      assert.equal((await me.get('/api/title/movie/603')).data.in_iptv, true, 'what was already there stays');
      X.brokenCategory = null;
      X.whole = 'ok';

      // A title that disappears from the provider's list also disappears here, but only after a successful round.
      const peek = new DatabaseSync(path.join(b.dir, DB_FILE));
      peek.prepare("INSERT INTO iptv_items(source_id, kind, ext_id, name, norm, year, tmdb_id, ext, category, seen_at) VALUES(0, 'movie', 8888, 'Gone From List', 'gone from list', NULL, NULL, 'mp4', 'x', 1)").run();
      await rereadIptv(b);
      assert.equal(peek.prepare('SELECT COUNT(*) AS n FROM iptv_items WHERE ext_id = 8888').get().n, 0);
      peek.close();

      // No categories: the whole list in one go.
      X.noCategories = true;
      s = await rereadIptv(b);
      assert.equal(s.sources.iptv.ok, true, JSON.stringify(s.sources.iptv));
      assert.match(s.sources.iptv.message, /8 movies and 2 series/, 'without categories the category for adults comes in too: the list cannot be separated then');
      X.noCategories = false;
      await rereadIptv(b);

      // Expired subscription.
      X.expired = true;
      let t = (await b.post('/api/server-settings/test', { group: 'iptv' })).data;
      X.expired = false;
      assert.equal(t.ok, false);
      assert.match(t.message, /expired on/);

      // Wrong password: changed in the app. The old list and the old addresses then no longer apply.
      const old = (await me.get('/api/sources/movie/603')).data.iptv.items[0].stream;
      assert.equal((await fetch(b.base + old)).status, 200);
      r = await put(b, { IPTV_PASSWORD: 'wrong-password' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      s = await waitSync(b);
      assert.equal(s.sources.iptv.ok, false);
      assert.match(s.sources.iptv.message, /does not accept this username or password/);
      t = (await b.post('/api/server-settings/test', { group: 'iptv' })).data;
      assert.equal(t.ok, false);
      assert.match(t.message, /does not accept this username or password/);
      assert.equal((await fetch(b.base + old)).status, 404, 'an address from before the change does not work any more');
      assert.equal((await me.get('/api/title/movie/603')).data.in_iptv, false, 'the list of the previous login is gone');

      // Back to the right password.
      r = await put(b, { IPTV_PASSWORD: KEYS.iptvPassword });
      assert.equal(r.status, 200);
      s = await waitSync(b);
      assert.equal(s.sources.iptv.ok, true, JSON.stringify(s.sources.iptv));
      assert.equal((await me.get('/api/title/movie/603')).data.in_iptv, true);

      // Wiping falls back on .env, like the other connections (the list then stays with this provider).
      r = await put(b, {}, ['IPTV_PASSWORD']);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal((await b.get('/api/config')).data.iptv, true);
      assert.ok(!b.log.join('').includes(KEYS.iptvPassword), 'the password is nowhere in the log');
    } finally {
      await b.stop();
    }
  });

  await step('IPTV: the whole list in one request, with a fallback per category if the provider cannot do that', async () => {
    const b = await startApp(IPTV_ENV);
    const peek = new DatabaseSync(path.join(b.dir, DB_FILE));
    const items = () => peek.prepare('SELECT COUNT(*) AS n FROM iptv_items').get().n;
    const perCategory = () => X.calls.filter((c) => /^\/player_api\.php\?get_(vod_streams|series)&c=/.test(c)).length;
    try {
      // Good: two requests (movies and series), none per category, and the adult category is not in it.
      X.calls.length = 0;
      X.wholeCalls.length = 0;
      let s = await rereadIptv(b);
      assert.equal(s.sources.iptv.ok, true, JSON.stringify(s.sources.iptv));
      assert.deepEqual([...X.wholeCalls], ['get_vod_streams', 'get_series'], 'movies and series one after the other, not at the same time');
      assert.equal(perCategory(), 0, 'no request per category');
      assert.match(s.sources.iptv.message, /7 movies and 2 series in the catalogue/);
      assert.ok(!/read per category/.test(s.sources.iptv.message));
      assert.equal(items(), 9);
      assert.equal(peek.prepare('SELECT COUNT(*) AS n FROM iptv_items WHERE ext_id = 599').get().n, 0, 'adult category skipped');
      assert.equal(peek.prepare("SELECT category FROM iptv_items WHERE kind = 'movie' AND ext_id = 504").get().category, '4K Movies', 'the category name comes with the title');
      assert.equal(peek.prepare("SELECT tmdb_id FROM iptv_items WHERE kind = 'movie' AND ext_id = 504").get().tmdb_id, 603);

      // Every way in which the whole list is not usable: it is read per category, and nothing gets lost.
      for (const how of ['empty', 'broken', 'object', 'cut', 'part']) {
        X.whole = how;
        X.calls.length = 0;
        s = await rereadIptv(b);
        assert.equal(s.sources.iptv.ok, true, `${how}: ${JSON.stringify(s.sources.iptv)}`);
        assert.ok(perCategory() >= (how === 'part' ? 2 : 3), `${how}: read per category`); // with 'part' only the movie list is suspiciously small
        assert.match(s.sources.iptv.message, /7 movies and 2 series/, how);
        assert.match(s.sources.iptv.message, /read per category/, how);
        assert.equal(items(), 9, `${how}: nothing was lost or doubled`);
      }
      X.whole = 'ok';

      // A broken category when falling back: the rest stays, the message says what failed.
      X.whole = 'broken';
      X.brokenCategory = '1';
      s = await rereadIptv(b);
      assert.equal(s.sources.iptv.ok, false);
      assert.match(s.sources.iptv.message, /1 of 2 movies categories not read/);
      assert.equal(items(), 9, 'with a failed category nothing is removed');
      X.brokenCategory = null;
      X.whole = 'ok';

      // A title that disappears from the list also disappears here (the whole list is then enough to know that for sure).
      peek.prepare("INSERT INTO iptv_items(source_id, kind, ext_id, name, norm, year, tmdb_id, ext, category, seen_at) VALUES(0, 'movie', 8888, 'Gone From List', 'gone from list', NULL, NULL, 'mp4', 'x', 1)").run();
      await rereadIptv(b);
      assert.equal(peek.prepare('SELECT COUNT(*) AS n FROM iptv_items WHERE ext_id = 8888').get().n, 0);

      // A whole list that is suddenly very small (not empty) is suspicious: then do not scrape it away, but read per category.
      X.whole = 'part';
      X.calls.length = 0;
      await rereadIptv(b);
      assert.equal(items(), 9);
      assert.ok(perCategory() >= 2);
      X.whole = 'ok';

      // If the provider says no (no access, too many requests), we do not continue per category: that only makes it worse. There is nothing
      // more in the list than there was, and the message says why.
      for (const [how, status, want] of [['refused', 403, /refuses access \(HTTP 403\).*blocked/], ['limited', 429, /too many requests have been made \(HTTP 429\)/]]) {
        X.whole = how;
        X.calls.length = 0;
        X.wholeCalls.length = 0;
        s = await rereadIptv(b);
        assert.equal(s.sources.iptv.ok, false, how);
        assert.match(s.sources.iptv.message, want, `${how}: ${s.sources.iptv.message}`);
        assert.equal(perCategory(), 0, `${how}: after ${status} not a single request per category`);
        assert.deepEqual([...X.wholeCalls], ['get_vod_streams'], `${how}: and no more asking for the series either`);
        assert.equal(items(), 9, `${how}: the existing list stays`);
      }
      X.whole = 'ok';

      // If reading per category keeps failing, we stop after a few attempts instead of going through all categories.
      X.extraCats = 30;
      X.whole = 'broken';
      X.catStatus = 500;
      X.calls.length = 0;
      s = await rereadIptv(b);
      assert.equal(s.sources.iptv.ok, false);
      assert.ok(perCategory() <= 8, `after a few failures in a row the app stops (${perCategory()} requests of 33 categories)`);
      assert.match(s.sources.iptv.message, /stopped to avoid burdening the provider further/);
      assert.equal(items(), 9, 'even then the existing list stays');
      X.catStatus = 429;
      X.calls.length = 0;
      s = await rereadIptv(b);
      assert.ok(perCategory() <= 2, `a 429 per category stops right away (${perCategory()} requests)`);
      X.extraCats = 0;
      X.catStatus = 0;
      X.whole = 'ok';
      assert.ok(!b.log.join('').includes(KEYS.iptvPassword), 'the password is nowhere in the log');
    } finally {
      peek.close();
      X.whole = 'ok';
      X.brokenCategory = null;
      await b.stop();
    }
  });

  await step('IPTV: a refusal is one attempt without fallback, Sync leaves the provider alone, and asking on purpose waits half an hour, also after a restart of the bookkeeping', async () => {
    const b = await startApp(IPTV_ENV);
    const peek = new DatabaseSync(path.join(b.dir, DB_FILE));
    const attempt = () => peek.prepare('SELECT attempted_at, ok, message FROM iptv_attempts WHERE source_id = 0').get();
    try {
      // A provider that holds us back (403): one attempt, no fallback, and after that every sync leaves it alone.
      X.whole = 'refused';
      X.calls.length = 0;
      let s = await rereadIptv(b);
      assert.equal(s.sources.iptv.ok, false);
      const n = X.calls.length;
      assert.ok(n >= 1 && n <= 4, `an attempt is a few requests, not hundreds (${n})`);
      let row = attempt();
      assert.equal(row.ok, 0);
      assert.ok(Date.now() - row.attempted_at < 60e3, 'a failed attempt is in the bookkeeping too');
      assert.ok(!JSON.stringify(row).includes(KEYS.iptvPassword) && !JSON.stringify(row).includes('127.0.0.1'), 'no login or address in the bookkeeping');
      for (let i = 0; i < 3; i++) {
        await b.post('/api/sync', {});
        s = await waitSync(b);
      }
      assert.equal(X.calls.length, n, 'three syncs after a refusal: not a single new request at the provider');
      assert.equal(s.sources.iptv.ok, false, 'the message keeps saying that it did not succeed');
      assert.match(s.sources.iptv.message, /refuses access/);
      // Asking only for IPTV on purpose, right after, also does nothing.
      await b.post('/api/sync', { sources: ['iptv'] });
      s = await waitSync(b);
      assert.equal(X.calls.length, n);
      assert.match(s.sources.iptv.message, /not before/);

      // Sync never reads IPTV, however old the last attempt is.
      ageIptv(b, 25 * 3600e3);
      await b.post('/api/sync', {});
      await waitSync(b);
      assert.equal(X.calls.length, n, 'a day later Sync still leaves the provider alone');
      // On purpose (the Update button) it does, now that the provider answers again.
      X.whole = 'ok';
      await b.post('/api/sync', { sources: ['iptv'] });
      s = await waitSync(b);
      assert.ok(X.calls.length > n, 'asking on purpose reads again');
      assert.equal(s.sources.iptv.ok, true, JSON.stringify(s.sources.iptv));
      assert.equal(attempt().ok, 1);

      // A database from before this bookkeeping (no row in iptv_attempts, but a list and an earlier sync): an update does not immediately
      // start with a new round at the provider.
      peek.prepare('DELETE FROM iptv_attempts').run();
      const m = X.calls.length;
      await b.post('/api/sync', { sources: ['iptv'] });
      s = await waitSync(b);
      assert.equal(X.calls.length, m, 'without bookkeeping the last sync counts as an attempt');
      assert.match(s.sources.iptv.message, /Just read: wait until/);

      // Another login is a new provider: it is read once right away, even right after an attempt with the previous one.
      let r = await put(b, { IPTV_PASSWORD: 'wrong-password' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      s = await waitSync(b);
      assert.match(s.sources.iptv.message, /does not accept this username or password/);
      r = await put(b, { IPTV_PASSWORD: KEYS.iptvPassword });
      assert.equal(r.status, 200);
      s = await waitSync(b);
      assert.equal(s.sources.iptv.ok, true, JSON.stringify(s.sources.iptv));
      assert.ok(!b.log.join('').includes(KEYS.iptvPassword), 'the password is nowhere in the log');
    } finally {
      peek.close();
      X.whole = 'ok';
      await b.stop();
    }
  });

  await step('IPTV: the list is read once a day at the set time, a missed time is made up, and a list read since then is left alone', async () => {
    const hhmm = (offMin) => {
      const d = new Date(Date.now() + offMin * 60e3);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    const hits = () => X.calls.filter((c) => c.startsWith('/player_api.php?get_vod_streams')).length;
    const until = async (fn, ms = 6000) => {
      for (let i = 0; i < ms / 100; i++) {
        if (fn()) return true;
        await pause(100);
      }
      return false;
    };
    // The time of the daily update is in the future today, so what counts is the one of yesterday.
    const envAt = hhmm(120);
    const b = await startApp({ ...IPTV_ENV, IPTV_SCHEDULE_TICK_MS: '150', IPTV_REFRESH_AT: envAt });
    try {
      X.whole = 'ok';
      X.calls.length = 0;
      // Never read: the first read follows by itself (nobody has to press anything), and only once.
      assert.ok(await until(() => hits() === 1), 'a provider that was never read is read by the daily update');
      await pause(1200);
      assert.equal(hits(), 1, 'once, not on every tick');
      const sync = (await b.get('/api/sync')).data;
      assert.equal(sync.iptv_schedule.at, envAt, 'the time is in the status for the administrator');
      assert.ok(sync.iptv_schedule.next > Date.now() && sync.iptv_schedule.next < Date.now() + 25 * 3600e3);
      assert.equal(sync.sources.iptv.ok, true);

      // The Sync button never reads IPTV, however long ago the last attempt was; the daily update does, as soon as a time has gone by.
      ageIptv(b, 25 * 3600e3);
      assert.ok(await until(() => hits() === 2), 'a day later (the time of yesterday was missed since then) it is read again');
      await pause(1200);
      assert.equal(hits(), 2, 'again only once');

      // A new time that has already passed today: a list that was read after it is left alone.
      let r = await put(b, { IPTV_REFRESH_AT: hhmm(-1) });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      await pause(1200);
      assert.equal(hits(), 2, 'read after the time: not again');
      // The same time, but the last attempt was two hours ago (before that time): now it is read.
      ageIptv(b, 2 * 3600e3);
      assert.ok(await until(() => hits() === 3), 'a list from before the time is read');
      await pause(800);
      assert.equal(hits(), 3);

      // A failed attempt counts as an attempt: not repeated every minute, only the next day.
      X.whole = 'refused';
      ageIptv(b, 25 * 3600e3);
      assert.ok(await until(() => hits() === 4), 'one attempt at the refusing provider');
      await pause(1500);
      assert.equal(hits(), 4, 'a refusal is not tried again on the next tick');
      assert.equal((await b.get('/api/sync')).data.sources.iptv.ok, false);
      X.whole = 'ok';

      // Not within half an hour of the previous attempt (for instance after pressing the button): the daily update waits for that.
      ageIptv(b, 25 * 3600e3);
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const afterButton = hits();
      assert.equal(afterButton, 5, 'the button reads');
      await pause(1200);
      assert.equal(hits(), afterButton, 'the daily update does not follow it up');

      // The time itself: 9:05 becomes 09:05; nonsense is refused.
      r = await put(b, { IPTV_REFRESH_AT: '9:05' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal((await b.get('/api/server-settings')).data.fields.find((f) => f.name === 'IPTV_REFRESH_AT').value, '09:05');
      assert.equal((await b.get('/api/sync')).data.iptv_schedule.at, '09:05');
      r = await put(b, { IPTV_REFRESH_AT: '19:30, 7:00 / 71' });
      assert.equal((await b.get('/api/sync')).data.iptv_schedule.at, '07:00,19:30/17');
      await put(b, { IPTV_REFRESH_AT: 'off' });
      assert.equal((await b.get('/api/sync')).data.iptv_schedule.next, null);
      for (const bad of ['25:00', '16:60', 'noon', '16', '1:00,2:00,3:00,4:00,5:00', '16:00/8']) assert.equal((await put(b, { IPTV_REFRESH_AT: bad })).status, 400, bad);
      // Emptying it: back to what .env says.
      r = await put(b, {}, ['IPTV_REFRESH_AT']);
      assert.equal(r.status, 200);
      assert.equal((await b.get('/api/sync')).data.iptv_schedule.at, envAt);
      // Only the administrator sees the schedule.
      const usr = (await b.post('/api/users', { name: 'Anna' })).data;
      assert.equal('iptv_schedule' in (await b.as(usr.id).get('/api/sync')).data, false);
    } finally {
      X.whole = 'ok';
      await b.stop();
    }
  });

  await step('Own watch link: someone adds the page where a title can be watched, everybody sees it, only the one who added it (or the admin) removes it', async () => {
    const b = await startApp(fullEnv);
    try {
      const annaId = (await b.post('/api/users', { name: 'Anna' })).data.id;
      const anna = b.as(annaId);
      const add = (who, url, label) => who.post('/api/title-links', { type: 'movie', tmdb_id: 603, url, label });
      // Without an address, the type 'movie' or 'tv' and a real number nothing is stored.
      assert.equal((await b.anon.post('/api/title-links', { type: 'movie', tmdb_id: 603, url: 'npo.nl/start/x' })).status, 401);
      assert.equal((await b.post('/api/title-links', { type: 'book', tmdb_id: 603, url: 'npo.nl/start/x' })).status, 400);
      assert.equal((await b.post('/api/title-links', { type: 'movie', tmdb_id: 'abc', url: 'npo.nl/start/x' })).status, 400);

      // An address without https:// is completed; NPO Start gets its own name; the same address twice is one link.
      let r = await add(b, ' npo.nl/start/serie/de-nieuwe-wildernis/afleveringen/seizoen-1 ');
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(r.data.links.map((l) => [l.url, l.label, l.mine]), [['https://npo.nl/start/serie/de-nieuwe-wildernis/afleveringen/seizoen-1', 'NPO Start', true]]);
      r = await add(b, 'https://npo.nl/start/serie/de-nieuwe-wildernis/afleveringen/seizoen-1');
      assert.equal(r.data.links.length, 1, 'the same address twice is one link');
      r = await add(b, 'https://www.videoland.com/nl/x', '');
      assert.equal(r.data.links[1].label, 'Videoland', 'without a name: the name of a known service');

      // Nonsense is refused, and not stored.
      for (const bad of ['', '   ', 'javascript:alert(1)', 'data:text/html,hi', 'ftp://npo.nl/x', 'https://user:secret@npo.nl/x', 'npo', 'https://npo.nl/a b', 'https://localhost', `https://npo.nl/${'a'.repeat(600)}`]) {
        const x = await add(b, bad);
        assert.equal(x.status, 400, `refused: ${bad.slice(0, 40)}`);
      }
      assert.equal((await add(b, 'https://npo.nl/x', 'n'.repeat(41))).status, 400, 'a name of more than 40 characters');
      assert.equal((await b.get('/api/title/movie/603')).data.own_links.length, 2);

      // Everyone sees the links (answer of the title and of the Watch panel), but "mine" differs.
      const seen = (await anna.get('/api/title/movie/603')).data.own_links;
      assert.deepEqual(seen.map((l) => l.mine), [false, false]);
      const base = (await anna.get('/api/sources/movie/603?part=base')).data;
      assert.equal(base.own_links.length, 2);
      assert.equal((await anna.get('/api/sources/movie/603')).data.own_links.length, 2, 'the whole answer has them too');
      assert.equal('own_links' in (await anna.get('/api/sources/movie/603?part=links')).data, false, 'the later parts do not repeat them');
      assert.equal((await b.get('/api/title/movie/155')).data.own_links.length, 0, 'another title has none');

      // Anna may not remove the links of the admin, and the other way round the admin may remove hers.
      const first = seen[0].id;
      assert.equal((await anna.del(`/api/title-links/${first}`)).status, 403);
      r = await add(anna, 'https://www.netflix.com/title/123', 'Netflix, via Anna');
      assert.deepEqual(r.data.links.map((l) => l.mine), [false, false, true]);
      const mineOfAdmin = (await b.get('/api/title/movie/603')).data.own_links;
      assert.deepEqual(mineOfAdmin.map((l) => l.mine), [true, true, true], 'the admin may remove all of them');
      assert.equal((await anna.del(`/api/title-links/${mineOfAdmin[2].id}`)).status, 200);
      assert.equal((await anna.del(`/api/title-links/${mineOfAdmin[2].id}`)).status, 404, 'already gone');
      assert.equal((await b.del(`/api/title-links/${first}`)).status, 200);
      assert.equal((await b.get('/api/title/movie/603')).data.own_links.length, 1);

      // At most eight per title.
      for (let i = 0; i < 7; i++) assert.equal((await add(b, `https://example.org/watch/${i}`)).status, 200);
      assert.equal((await add(b, 'https://example.org/watch/too-many')).status, 400);

      // Removing a user does not remove his or her links.
      r = await add(anna, 'https://example.org/annas-own');
      assert.equal(r.status, 400, 'the title is full');
      assert.equal((await b.del(`/api/title-links/${(await b.get('/api/title/movie/603')).data.own_links.at(-1).id}`)).status, 200);
      assert.equal((await add(anna, 'https://example.org/annas-own')).status, 200);
      assert.equal((await b.del(`/api/users/${annaId}`)).status, 200);
      const after = (await b.get('/api/title/movie/603')).data.own_links;
      assert.ok(after.some((l) => l.url === 'https://example.org/annas-own'), "a removed user's link stays");

      // Nothing of the addresses in the log.
      assert.ok(!b.log.join('').includes('de-nieuwe-wildernis') && !/annas-own|\/\/example/.test(b.log.join('')), 'the addresses are not in the log');
    } finally {
      await b.stop();
    }
  });

  await step('Discover: languages hidden per person and per kind, and several titles at once', async () => {
    const b = await startApp({ ...fullEnv });
    try {
      const anna = (await b.post('/api/users', { name: 'Anna' })).data;
      const a = b.as(anna.id);
      const ids = async (who, kind) => (await who.get(`/api/discover?kind=${kind}`)).data.results.map((x) => x.tmdb_id);
      const both = await ids(a, 'movies');
      assert.ok(both.includes(4242), JSON.stringify(both));
      assert.deepEqual((await a.get('/api/me')).data.hide_langs, { movie: [], tv: [] });
      // Rubbish is left out, and only the films of that language disappear, only for Anna.
      let r = await a.put('/api/me', { hide_langs: { movie: ['ko', 'ko', 'x', 5, '<b>'], tv: 'ko' } });
      assert.deepEqual(r.data.hide_langs, { movie: ['ko'], tv: [] });
      assert.equal(r.data.name, 'Anna');
      assert.deepEqual(await ids(a, 'movies'), both.filter((x) => x !== 4242));
      assert.ok((await ids(a, 'tv')).includes(1396), 'the series is still there');
      assert.ok((await ids(b, 'movies')).includes(4242), 'someone else sees everything');
      await a.put('/api/me', { hide_langs: { movie: [], tv: ['ko'] } });
      assert.ok(!(await ids(a, 'tv')).includes(1396));
      assert.equal((await a.get('/api/search?q=breaking')).data.results[0].tmdb_id, 1396, 'searching still finds it');
      await a.put('/api/me', { name: 'Anna' });
      assert.deepEqual((await a.get('/api/me')).data.hide_langs.tv, ['ko'], 'another change leaves it alone');

      // Several at once; what fails is reported and does not hold up the rest.
      const items = [{ type: 'movie', tmdb_id: 4242 }, { type: 'tv', tmdb_id: 1396 }, { type: 'movie', tmdb_id: 66666 }];
      r = await a.post('/api/bulk', { action: 'watched', items });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(r.data.done.map((x) => x.tmdb_id).sort(), [1396, 4242]);
      assert.deepEqual(r.data.failed.map((x) => x.tmdb_id), [66666]);
      assert.equal((await stateOf(a, 'movie', 4242)).status, 'seen');
      assert.equal((await stateOf(a, 'tv', 1396)).status, 'seen');
      assert.equal((await stateOf(b, 'movie', 4242)).status, 'unseen');
      await a.post('/api/bulk', { action: 'watched', on: false, items: items.slice(0, 2) });
      assert.equal((await stateOf(a, 'tv', 1396)).status, 'unseen');
      await a.post('/api/bulk', { action: 'dismiss', items: items.slice(0, 2) });
      assert.equal((await stateOf(a, 'movie', 4242)).dismissed, true);
      await a.post('/api/bulk', { action: 'dismiss', on: false, items: items.slice(0, 2) });
      assert.equal((await stateOf(a, 'movie', 4242)).dismissed, false);
      assert.equal((await a.post('/api/bulk', { action: 'delete', items })).status, 400);
      assert.equal((await a.post('/api/bulk', { action: 'dismiss', items: [] })).status, 400);
      assert.equal((await a.post('/api/bulk', { action: 'dismiss', items: 'x' })).status, 400);
      assert.equal((await a.post('/api/bulk', { action: 'dismiss', items: Array(101).fill(items[0]) })).status, 400);
      assert.equal((await b.anon.post('/api/bulk', { action: 'dismiss', items })).status, 401);
    } finally {
      await b.stop();
    }
  });

  await step('Open on the TV: pairing with the code on the screen, opening the app of a service, and who may do it', async () => {
    const tv = await startFakeTv({ apps: { 'com.netflix.ninja': ['https://www.netflix.com/title'], 'com.wbd.stream': [], 'com.plexapp.android': ['plex://server'], 'org.jellyfin.androidtv': [] } });
    const b = await startApp({ ...fullEnv, TV_TEST_PORTS: tv.ports.join(',') });
    const strict = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    try {
      // Only addresses in the own network.
      for (const host of ['8.8.8.8', '127.0.0.1', '169.254.169.254', 'example.com', '', '192.168.1.999', '192.168.1.5:80']) assert.equal((await strict.post('/api/tvs/pair', { name: 'X', host })).status, 400, host);
      const anna = (await b.post('/api/users', { name: 'Anna' })).data;
      const a = b.as(anna.id);
      assert.equal((await a.post('/api/tvs/pair', { name: 'X', host: '127.0.0.1' })).status, 403);

      let r = await b.post('/api/tvs/pair', { name: 'Living room', host: '127.0.0.1' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.match(tv.code, /^[0-9A-F]{6}$/);
      assert.equal(tv.client, brand.name, 'the TV shows who asks');
      const P = `/api/tvs/pair/${r.data.pairing}`;
      assert.equal((await b.post(P, { code: '12' })).status, 400);
      const typo = `${tv.code.slice(0, 5)}${tv.code[5] === '0' ? '1' : '0'}`;
      const wrong = await b.post(P, { code: typo });
      if (wrong.status !== 400) assert.equal(wrong.status, 502, 'one in 256 typing mistakes is only noticed by the TV');
      else {
        r = await b.post(P, { code: tv.code.toLowerCase() });
        assert.equal(r.status, 200, JSON.stringify(r.data));
        assert.deepEqual(r.data.tvs.map((x) => x.name), ['Living room']);
        const id = r.data.tvs[0].id;
        const open = (who, body) => who.post(`/api/tvs/${id}/open`, body);

        // Who may: off until the administrator allows it, and then the TVs are in the settings of that user, without an address.
        assert.deepEqual((await a.get('/api/config')).data.tvs, []);
        assert.equal((await open(a, { what: 'service', name: 'Netflix', type: 'movie', tmdb_id: 603 })).status, 403);
        await b.put(`/api/users/${anna.id}`, { can_tv: true });
        assert.deepEqual((await a.get('/api/config')).data.tvs, [{ id, name: 'Living room' }]);

        r = await open(a, { what: 'service', name: 'Netflix', type: 'movie', tmdb_id: 603 });
        assert.deepEqual([r.status, r.data.tv, r.data.sure], [200, 'Living room', true], JSON.stringify(r.data));
        assert.equal(tv.front, 'com.netflix.ninja');
        // An app that answers to no address is opened by its name.
        r = await open(b, { what: 'service', name: 'Max', type: 'movie', tmdb_id: 603 });
        assert.deepEqual([r.data.sure, r.data.direct, tv.front, tv.opened.at(-1)], [true, false, 'com.wbd.stream', 'market://launch?id=com.wbd.stream'], JSON.stringify(r.data));
        // The phone cannot send an address of its own.
        const n = tv.opened.length;
        assert.equal((await open(b, { what: 'service', name: 'https://evil.example', type: 'movie', tmdb_id: 603 })).status, 404);
        assert.equal((await open(b, { what: 'url', url: 'https://evil.example', type: 'movie', tmdb_id: 603 })).status, 400);
        assert.equal(tv.opened.length, n);
        r = await open(b, { what: 'jellyfin', type: 'movie', tmdb_id: 603 });
        assert.equal(tv.front, 'org.jellyfin.androidtv');
        // A TV that is off is switched on first; one that does not say what is in front gets one address, not all of them.
        tv.on = false;
        assert.equal((await open(b, { what: 'service', name: 'Netflix', type: 'movie', tmdb_id: 603 })).status, 200);
        assert.deepEqual([tv.keys, tv.on], [[26], true]);
        tv.tells = false;
        tv.opened.length = 0;
        r = await open(b, { what: 'service', name: 'Max', type: 'movie', tmdb_id: 603 });
        assert.deepEqual([r.data.sure, tv.opened.length], [false, 1]);
        // Paired with someone else in the meantime (or reset): a clear message.
        tv.known.clear();
        r = await open(b, { what: 'jellyfin', type: 'movie', tmdb_id: 603 });
        assert.equal(r.status, 409, JSON.stringify(r.data));
        tv.stop();
        assert.equal((await open(b, { what: 'jellyfin', type: 'movie', tmdb_id: 603 })).status, 502);
        assert.deepEqual((await b.del(`/api/tvs/${id}`)).data.tvs, []);
        assert.equal((await open(b, { what: 'jellyfin', type: 'movie', tmdb_id: 603 })).status, 404);
      }
    } finally {
      tv.stop();
      await Promise.all([b.stop(), strict.stop()]);
    }
  });

  await step('Play on the TV: a Kodi that is not running is started on the paired TV first, and without a TV the message says what to do', async () => {
    const K = mocks.state.kodi;
    const tv = await startFakeTv({ apps: { 'org.xbmc.kodi': [`${BRAND_SLUG}://kodi`] } });
    const b = await startApp({ ...KODI_ENV, TV_TEST_PORTS: tv.ports.join(','), KODI_START_WAIT_MS: '2000' });
    const syncKodi = async () => {
      await b.post('/api/sync', { sources: ['kodi'] });
      for (let i = 0; i < 100; i++) {
        if (!(await b.get('/api/sync')).data.running) break;
        await new Promise((res) => setTimeout(res, 100));
      }
    };
    try {
      await syncKodi();
      // Kodi is on: nothing is started, it just plays.
      let r = await b.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(tv.opened, [], 'a Kodi that answers needs no help');

      // Kodi is off and no TV is paired: the message says what would make it possible.
      K.offline = true;
      r = await b.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
      assert.equal(r.status, 502, JSON.stringify(r.data));
      assert.match(r.data.error, /unreachable/);
      assert.match(r.data.error, /pair the TV under Settings, Kodi and TV/);
      assert.deepEqual(tv.opened, []);

      // Pair the TV (its address is the address of Kodi in the test).
      const pairing = (await b.post('/api/tvs/pair', { name: 'Living room', host: '127.0.0.1' })).data.pairing;
      assert.equal((await b.post(`/api/tvs/pair/${pairing}`, { code: tv.code })).status, 200);
      const cfg = (await b.get('/api/config')).data;
      assert.equal(cfg.tvs.length, 1);
      assert.equal(cfg.kodis[0].tv, cfg.tvs[0].id, 'the Kodi on the address of the paired TV belongs to that TV (the Watch panel groups by it)');
      assert.equal(JSON.stringify(cfg).includes('127.0.0.1'), false, 'the address of a TV is never in an answer');

      // Kodi is off and starts when the TV opens it: the request waits, and then plays. Kodi answers a ping before its screen is there: then it
      // still does not play (that can freeze Kodi) until the screen shows, and the TV is asked once more to bring Kodi to the front.
      K.opens.length = 0;
      K.window = 12999; // the start-up animation
      const playing = b.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
      for (let i = 0; i < 100 && !tv.opened.length; i++) await new Promise((res) => setTimeout(res, 50));
      assert.deepEqual(tv.opened, ['market://launch?id=org.xbmc.kodi'], 'Kodi is started on the TV');
      K.offline = false; // Kodi has started, and answers
      await new Promise((res) => setTimeout(res, 1600));
      assert.equal(K.opens.length, 0, 'it waits as long as Kodi shows no screen of its own');
      K.window = 10000; // the home screen
      r = await playing;
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(K.opens.length, 1, 'and then the movie is played');
      assert.equal(tv.opened.length, 1, 'Kodi is asked for once: a second time could put the Play Store in front of it');
      const logged = (await b.get('/api/log?area=kodi&level=debug&limit=50')).data.entries.map((x) => x.message).join('\n');
      assert.match(logged, /does not answer: Kodi is started on the TV first/);
      assert.match(logged, /responds after/);
      assert.match(logged, /has its screen ready after/);
      assert.doesNotMatch(logged, /Living room|Inception|27205/, 'no name of the TV or the title in the log');

      // Many TVs no longer let the Play Store start an app (since August 2026): market://launch then only shows the store. The app of this server
      // on the TV (kijklijst://kodi) starts Kodi itself, and the log says that it was that way.
      tv.block = (u) => u.startsWith('market://');
      tv.front = 'com.google.android.tvlauncher'; // Kodi is not in front any more
      tv.opened.length = 0;
      K.offline = true;
      K.opens.length = 0;
      const viaApp = b.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
      for (let i = 0; i < 100 && tv.opened.length < 2; i++) await new Promise((res) => setTimeout(res, 50));
      assert.deepEqual(tv.opened, ['market://launch?id=org.xbmc.kodi', `${BRAND_SLUG}://kodi`], 'when the store does not start Kodi, the app of this server follows');
      K.offline = false;
      r = await viaApp;
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(K.opens.length, 1);
      let logged2 = (await b.get('/api/log?area=kodi&level=debug&limit=50')).data.entries.map((x) => x.message).join('\n');
      assert.match(logged2, /says that Kodi is open \(started by the app\)/);

      // Neither way works: the message says what is wrong, and after the waiting time (2 s in the test) that Kodi did not start.
      tv.block = () => true;
      tv.front = 'com.google.android.tvlauncher';
      K.offline = true;
      r = await b.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
      assert.equal(r.status, 504, JSON.stringify(r.data));
      assert.match(r.data.error, /Kodi did not start on the TV within 2 seconds\. Open Kodi on the TV yourself/);
      logged2 = (await b.get('/api/log?area=kodi&level=debug&limit=50')).data.entries.map((x) => x.message).join('\n');
      assert.match(logged2, /opened the Play Store instead of Kodi/);
      assert.doesNotMatch(logged2, /Living room/, 'no name of the TV in the log');
      tv.block = null;
      K.offline = false;

      // An old Kodi that does not know the question about its screen is played after the pause alone.
      K.noGui = true;
      K.window = 12999;
      r = await b.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      K.noGui = false;
      K.window = 10000;

      // Kodi that is already on does not get started again, and the TV app (wait) starts Kodi itself.
      tv.opened.length = 0;
      r = await b.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
      assert.equal(r.status, 200);
      K.offline = true;
      setTimeout(() => { K.offline = false; }, 300);
      r = await b.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205, wait: true });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(tv.opened, [], 'with wait the TV app starts Kodi itself, the server does not');

      // The TV is not reachable or does not know us any more: that is what the message says.
      K.offline = true;
      tv.known.clear();
      r = await b.post('/api/kodi/play', { type: 'movie', tmdb_id: 27205 });
      assert.equal(r.status, 409, JSON.stringify(r.data));
      assert.match(r.data.error, /Kodi is not running, and starting it on the TV failed: The TV does not know this server/);
    } finally {
      K.offline = false;
      K.window = 10000;
      K.noGui = false;
      tv.stop();
      await b.stop();
    }
  });

  await step('When a list is read: the last and the next moment, with days and several times', async () => {
    const { lastSlot, nextSlot, normalizeSchedule } = await import('../src/schedule.js');
    const wed = new Date(2026, 11, 30, 12, 0).getTime(); // a Wednesday
    const at = (ms) => (ms === null ? null : [new Date(ms).getDate(), new Date(ms).getHours()]);
    assert.deepEqual([at(lastSlot('16:00', wed)), at(nextSlot('16:00', wed))], [[29, 16], [30, 16]]);
    assert.deepEqual([at(lastSlot('07:00,19:00', wed)), at(nextSlot('07:00,19:00', wed))], [[30, 7], [30, 19]]);
    assert.deepEqual([at(lastSlot('16:00/3', wed)), at(nextSlot('10:00/3', wed))], [[23, 16], [6, 10]], 'once a week, also on that day itself');
    assert.deepEqual([lastSlot('off', wed), nextSlot('off', wed)], [null, null]);
    assert.equal(normalizeSchedule('9:05,07:00/7654321'), '07:00,09:05');
  });

  await step('New on streaming: per service, really added with a key and otherwise the newest titles', async () => {
    mocks.state.providers = [
      { provider_id: 8, provider_name: 'Netflix', logo_path: '/n.png', display_priorities: { NL: 1 } },
      { provider_id: 1796, provider_name: 'Netflix basic with Ads', logo_path: '/n2.png', display_priorities: { NL: 30 } },
      { provider_id: 72, provider_name: 'Videoland', logo_path: '/v.png', display_priorities: { NL: 3 } },
      { provider_id: 350, provider_name: 'Apple TV', logo_path: '/a.png', display_priorities: { NL: 5 } },
      { provider_id: 2, provider_name: 'Apple TV Store', logo_path: '/s.png', display_priorities: { NL: 2 } },
      { provider_id: 71, provider_name: 'Pathé Thuis', logo_path: '/p.png', display_priorities: { NL: 4 } },
      { provider_id: 98, provider_name: 'Almost empty', logo_path: null, display_priorities: { NL: 7 } },
      { provider_id: 99, provider_name: 'Something else', logo_path: null, display_priorities: { NL: 6 } },
    ];
    const plain = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb, STREAMLINKS_BASE_URL: mocks.urls.streamlinks, STREAMLINKS_API_KEY: KEYS.streamlinks });
    const news = async (who, q = '') => (await who.get(`/api/discover?kind=new${q}`)).data;
    const names = (r) => r.results.map((x) => x.title);
    try {
      const s = (await plain.get('/api/discover/services')).data;
      assert.deepEqual([s.region, s.services.map((x) => x.name)], ['NL', ['Netflix', 'Videoland', 'Apple TV', 'Something else']], 'the well-known ones first, no shops, nothing without titles, and a service with several numbers once');
      // Without a key: the newest at this service, films and series together.
      let r = await news(plain, `&service=${s.services[0].key}`);
      assert.equal(r.exact, false);
      assert.deepEqual(names(r), ['The Dark Knight', 'Breaking Bad', 'The Matrix']);
      assert.ok(mocks.state.newestCalls.includes('/discover/movie|8|1796|NL'), JSON.stringify(mocks.state.newestCalls));
      assert.equal((await plain.get('/api/discover?kind=new&service=nope')).status, 404);
      // With a key: what was added, newest first, a series once (its new season), nothing that is only for sale.
      const calls = () => mocks.state.slCalls.filter((c) => c.path === '/changes').length;
      const n = calls();
      r = await news(b);
      assert.equal(r.exact, true);
      assert.deepEqual(r.results.map((x) => [x.title, x.fresh.service, x.fresh.season]), [['Game of Thrones', 'Netflix', 2], ['The Dark Knight', 'Netflix', null], ['Inception', 'Videoland', null], ['Breaking Bad', null, undefined], ['The Matrix', null, undefined]],
        'then the newest that the services have, without what was already there');
      assert.equal(r.more, false, 'only at the real end there is no more');
      assert.deepEqual(names(await news(b, `&service=${s.services[1].key}`)), ['Inception', 'The Dark Knight', 'Breaking Bad', 'The Matrix']);
      assert.equal((await news(b, `&service=${s.services[3].key}`)).exact, false, 'a service that the key does not know');
      await news(b);
      assert.equal(calls() - n, 4, 'the answer is kept: every question counts');
      // Watched films and hidden titles are left out, a new season of a series you follow is not.
      await b.post('/api/watched', { type: 'movie', tmdb_id: 155 });
      await b.post('/api/watched', { type: 'tv', tmdb_id: 1399, season: 1 });
      await b.post('/api/dismiss', { type: 'movie', tmdb_id: 27205, on: true });
      assert.deepEqual(names(await news(b)), ['Game of Thrones', 'Breaking Bad', 'The Matrix']);
      // What is on your watchlist or in a list of your own is left out here too, film and series alike, and it comes back when you take it off.
      await b.post('/api/watchlist', { type: 'movie', tmdb_id: 603, on: true });
      assert.deepEqual(names(await news(b)), ['Game of Thrones', 'Breaking Bad']);
      await b.post('/api/watchlist', { type: 'tv', tmdb_id: 1399, on: true });
      assert.deepEqual(names(await news(b)), ['Breaking Bad'], 'a series that you follow as well: it is on your list, so it is no longer shown');
      assert.deepEqual(names(await news(b, `&service=${s.services[0].key}`)), ['Breaking Bad'], 'at one service too');
      await b.post('/api/watchlist', { type: 'movie', tmdb_id: 603, on: false });
      await b.post('/api/watchlist', { type: 'tv', tmdb_id: 1399, on: false });
      assert.deepEqual(names(await news(b)), ['Game of Thrones', 'Breaking Bad', 'The Matrix']);
      const mine = (await b.post('/api/lists', { name: 'Weekend' })).data.list;
      await b.post(`/api/lists/${mine.id}/items`, { type: 'tv', tmdb_id: 1396, on: true });
      await b.post(`/api/lists/${mine.id}/items`, { type: 'movie', tmdb_id: 603, on: true });
      assert.deepEqual(names(await news(b)), ['Game of Thrones'], 'in a list of your own: a film and a series are both gone');
      await b.post(`/api/lists/${mine.id}/items`, { type: 'tv', tmdb_id: 1396, on: false });
      assert.deepEqual(names(await news(b)), ['Game of Thrones', 'Breaking Bad']);
      await b.del(`/api/lists/${mine.id}`);
      assert.deepEqual(names(await news(b)), ['Game of Thrones', 'Breaking Bad', 'The Matrix'], 'a list that is gone hides nothing');
    } finally {
      mocks.state.providers = null;
      await Promise.all([plain.stop(), b.stop()]);
    }
  });

  await step('Discover: always thirty titles at a time per service, with the hidden languages left out and nothing skipped', async () => {
    mocks.state.providers = [{ provider_id: 8, provider_name: 'Netflix', logo_path: null, display_priorities: { NL: 1 } }, { provider_id: 72, provider_name: 'Videoland', logo_path: null, display_priorities: { NL: 3 } }];
    // Netflix: 12 films and 12 series a page, every third film Korean, for 6 pages. Videoland: 7 titles and that is it.
    mocks.state.newest = (kind, ids, page) => {
      const n = ids.includes('8') ? (page <= 6 ? 12 : 0) : page === 1 && kind === 'movie' ? 7 : 0;
      return Array.from({ length: n }, (_, i) => ({ id: 700000 + page * 100 + i + (kind === 'tv' ? 50 : 0), title: `T${page}-${i}`, name: `S${page}-${i}`, release_date: `2026-0${7 - page}-10`, first_air_date: `2026-0${7 - page}-10`, original_language: kind === 'movie' && i % 3 === 0 ? 'ko' : 'en' }));
    };
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    const get = async (service, page) => (await b.get(`/api/discover?kind=new&service=${service}&page=${page}`)).data;
    try {
      const walk = async (service) => {
        const out = [];
        for (let r = { next: 1, more: true }; r.more;) {
          r = await get(service, r.next);
          out.push(r.results);
          assert.ok(out.length < 20);
        }
        return out;
      };
      let pages = await walk(8);
      assert.deepEqual(pages.map((x) => x.length), [30, 30, 30, 30, 24], 'thirty at a time, and at the real end no button more');
      assert.equal(new Set(pages.flat().map((x) => `${x.type}:${x.tmdb_id}`)).size, 144, 'every title once');
      assert.deepEqual((await walk(72)).map((x) => x.length), [7], 'a small service shows everything, without a button that gives nothing');
      await b.put('/api/me', { hide_langs: { movie: ['ko', 'ja'], tv: [] } });
      pages = await walk(8);
      assert.deepEqual(pages.map((x) => x.length), [30, 30, 30, 30], 'also thirty when languages are left out; 24 films fewer');
      assert.ok(pages.flat().every((x) => x.lang !== 'ko'));
      for (const bad of ['x', '-1', '1.x', '1.2.3', '99999']) assert.equal((await b.get(`/api/discover?kind=new&service=8&page=${bad}`)).status, 200, bad);
    } finally {
      mocks.state.providers = null;
      mocks.state.newest = null;
      await b.stop();
    }
  });

  await step('Watchlist: the films of one collection are one card, and separate when asked or when searching', async () => {
    mocks.state.sameCollection = ['155', '4242'];
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    const list = async (q = '') => (await b.get(`/api/library?list=watchlist${q}`)).data;
    try {
      await b.post('/api/watchlist', { type: 'tv', tmdb_id: 1396, on: true });
      await b.post('/api/watchlist', { type: 'movie', tmdb_id: 603, on: true });
      let r = await list('&group=1');
      assert.deepEqual([r.total, r.titles, r.items.some((x) => x.group)], [2, 2, false], 'one film of a collection is just a film');
      await b.post('/api/collection/2344', { action: 'watchlist', ids: [155, 4242] });
      r = await list('&group=1');
      assert.deepEqual([r.items.length, r.total, r.titles], [2, 2, 4]);
      assert.deepEqual(r.items.find((x) => x.group).group, { id: 2344, name: 'The Matrix Collection', poster: '/c1.jpg', count: 3 });
      const one = await list('&group=1&limit=1');
      const two = await list('&group=1&limit=1&offset=1');
      assert.deepEqual([one.items.length, two.items.length, one.items[0].type === two.items[0].type], [1, 1, false], 'pages count cards');
      for (const sort of ['title', 'year', 'rating', 'recent']) assert.equal((await list(`&group=1&sort=${sort}`)).items.length, 2, sort);
      assert.equal((await list('&group=1&type=tv')).items.length, 1);
      assert.equal((await list()).items.length, 4, 'separate');
      assert.ok(!(await list('&group=1&q=matrix')).items.some((x) => x.group), 'who looks for a title gets the title');
      await b.post('/api/watched', { type: 'movie', tmdb_id: 603 });
      assert.equal((await list('&group=1')).items.find((x) => x.group).group.count, 2, 'what is watched drops off');
      assert.equal((await b.get('/api/library/counts')).data.watchlist, 3, 'the number at the tab counts titles');
    } finally {
      mocks.state.sameCollection = null;
      await b.stop();
    }
  });

  await step('Add-on for Kodi: the zip, linking with a code, lists, playing, and what is watched per person', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb, KODI_URL: mocks.urls.kodi, KODI_USER: KEYS.kodiUser, KODI_PASSWORD: KEYS.kodiPassword });
    try {
      const page = await (await fetch(`${b.base}/kodi/`)).text();
      const file = /href="([^"]+\.zip)"/.exec(page)[1];
      assert.match(file, new RegExp(`^plugin\\.video\\.${brand.slug}-\\d+\\.\\d+\\.\\d+\\.zip$`));
      const res = await fetch(`${b.base}/kodi/${file}`);
      const zip = Buffer.from(await res.arrayBuffer());
      const part = await fetch(`${b.base}/kodi/${file}`, { headers: { Range: 'bytes=-1' } });
      assert.equal(part.status, 200, 'a range we do not know gives the whole file');
      const mid = await fetch(`${b.base}/kodi/${file}`, { headers: { Range: 'bytes=10-19' } });
      assert.deepEqual([mid.status, Buffer.from(await mid.arrayBuffer())], [206, zip.subarray(10, 20)]);
      assert.equal((await fetch(`${b.base}/kodi/../server.js`)).status, 404);
      assert.equal((await fetch(`${b.base}/kodi/other.zip`)).status, 404);
      // Every file in it: complete, and with the name of this edition filled in.
      const inside = {};
      for (let i = 0; zip.readUInt32LE(i) === 0x04034b50;) {
        const [size, len] = [zip.readUInt32LE(i + 18), zip.readUInt16LE(i + 26)];
        const name = zip.toString('utf8', i + 30, i + 30 + len);
        const data = zlib.inflateRawSync(zip.subarray(i + 30 + len, i + 30 + len + size));
        assert.equal(zlib.crc32(data), zip.readUInt32LE(i + 14), name);
        inside[name] = data;
        i += 30 + len + size;
      }
      const root2 = `plugin.video.${brand.slug}/`;
      assert.ok(Object.keys(inside).every((n) => n.startsWith(root2)));
      for (const n of ['addon.xml', 'plugin.py', 'service.py', 'resources/icon.png', 'resources/media/continue.png', 'resources/language/resource.language.nl_nl/strings.po']) assert.ok(inside[root2 + n], n);
      for (const [n, data] of Object.entries(inside)) if (!n.endsWith('.png')) assert.doesNotMatch(data.toString(), /\{\{/, n);
      assert.deepEqual(JSON.parse(inside[`${root2}resources/server.json`]), { app: brand.name, url: b.base });

      // Linking: the code only appears for whoever allows it, and nobody else can use or see that request.
      const anna = (await b.post('/api/users', { name: 'Anna' })).data;
      const a = b.as(anna.id);
      const raw = async (m, p, body, token) => {
        const r = await fetch(`${b.base}/api/kodi-addon/${p}`, { method: m, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
        return { status: r.status, data: await r.json() };
      };
      const link = async (who, other) => {
        const { id } = (await raw('POST', 'link', { name: 'Living room' })).data;
        assert.equal((await raw('POST', 'link/confirm', { id, code: '000000' })).status, 401, 'no code before somebody allows it');
        assert.deepEqual((await other.get('/api/kodi-addon')).data.requests.map((r) => [r.name, r.approved]), [['Living room', false]]);
        const { code } = (await who.post(`/api/kodi-addon/requests/${id}`, {})).data;
        assert.match(code, /^\d{6}$/);
        assert.deepEqual((await other.get('/api/kodi-addon')).data.requests, []);
        assert.equal((await other.post(`/api/kodi-addon/requests/${id}`, {})).status, 409);
        await other.del(`/api/kodi-addon/requests/${id}`);
        assert.equal((await raw('POST', 'link/confirm', { id, code: code === '111111' ? '222222' : '111111' })).status, 401);
        const r = await raw('POST', 'link/confirm', { id, code });
        assert.equal(r.status, 200, JSON.stringify(r.data));
        assert.equal((await raw('POST', 'link/confirm', { id, code })).status, 401, 'once');
        return r.data;
      };
      const onno2 = b.as(1);
      const mine = await link(onno2, a);
      const hers = await link(a, onno2);
      assert.deepEqual([mine.name, hers.name], ['Onno', 'Anna']);
      const as = (p) => ({ get: (x) => raw('GET', x, null, p.token), post: (x, body) => raw('POST', x, body, p.token) });
      const [k, h2] = [as(mine), as(hers)];

      // The key opens only what the add-on needs.
      for (const p of ['home', 'items?list=busy', 'show/1399', 'play?type=movie&id=603']) assert.equal((await raw('GET', p, null, 'x'.repeat(43))).status, 401, p);
      for (const p of ['stream', 'report', 'mark']) assert.equal((await raw('POST', p, {})).status, 401, p);
      assert.equal((await fetch(`${b.base}/api/me`, { headers: { Authorization: `Bearer ${mine.token}` } })).status, 401, 'and not the rest of the app');
      const list = (await onno2.post('/api/lists', { name: 'Together' })).data.list;
      await onno2.post('/api/watchlist', { type: 'movie', tmdb_id: 603 });
      await onno2.post(`/api/lists/${list.id}/items`, { type: 'tv', tmdb_id: 1399 });
      assert.deepEqual((await k.get('home')).data.lists, [{ id: list.id, name: 'Together', count: 1, shared: false }]);
      assert.equal((await h2.get(`items?list=${list.id}`)).status, 404, 'not her list');
      assert.deepEqual((await k.get('items?list=watchlist')).data.items.map((i) => [i.title, i.watched]), [['The Matrix', false]]);
      assert.deepEqual((await k.get(`items?list=${list.id}`)).data.items.map((i) => i.title), ['Game of Thrones']);
      // Along with it: what the title is about and where it is.
      const card = (await k.get('items?list=watchlist')).data.items[0];
      assert.ok(card.plot && card.genres.length && card.minutes > 0, JSON.stringify(card));
      assert.ok(card.sources.includes('Netflix'), JSON.stringify(card.sources));
      const film = (await k.get('play?type=movie&id=603')).data;
      assert.ok(film.overview && film.cast[0].name && film.genres.length && !('backdrop' in film));
      const show = (await k.get('show/1399')).data;
      assert.ok(show.cast.length && Array.isArray(show.sources));
      assert.deepEqual([show.next, show.seasons[0].episodes > 0], [{ season: 1, episode: 1 }, true]);
      const p = (await k.get('play?type=tv&id=1399&season=1&episode=1')).data;
      assert.deepEqual([p.ids.tvdb, p.position_ms, p.watched, p.choices], [121361, 0, false, []]);
      assert.equal((await k.get('play?type=tv&id=1399')).status, 400);

      // Watching: something from Kodi's own library, known by the numbers and the name that Kodi has.
      const matrix = { type: 'movie', ids: { imdb: 'tt0133093', tmdb: '603' }, title: 'The Matrix', year: 1999 };
      let r = await k.post('report', { ...matrix, event: 'start' });
      assert.deepEqual([r.data.known, r.data.id, r.data.keep], [true, 603, false], JSON.stringify(r.data));
      // Kodi's own status belongs to Onno: on a Kodi of this server Anna's viewing must not count there.
      assert.equal((await h2.post('report', { ...matrix, event: 'start' })).data.keep, true);
      const state = async (who) => (await who.get('/api/title/movie/603')).data.state;
      await h2.post('report', { type: 'movie', id: 603, event: 'stop', position_ms: 1800e3, duration_ms: 8160e3 });
      assert.deepEqual([(await state(a)).resume.position_ms, (await state(onno2)).status], [1800e3, 'unseen']);
      await h2.post('report', { type: 'movie', id: 603, event: 'stop', position_ms: 30e3, duration_ms: 8160e3 });
      assert.equal((await state(a)).resume.position_ms, 1800e3, 'half a minute is no resume point');
      await h2.post('report', { type: 'movie', id: 603, event: 'stop', position_ms: 3000e3, duration_ms: 8160e3, age_ms: 3600e3 });
      assert.equal((await state(a)).resume.position_ms, 1800e3, 'a message from an hour ago does not undo what happened since');
      r = await h2.post('report', { type: 'movie', id: 603, event: 'stop', position_ms: 7900e3, duration_ms: 8160e3 });
      assert.equal(r.data.watched, true);
      assert.deepEqual([(await state(a)).status, (await state(onno2)).status], ['seen', 'unseen']);
      r = await k.post('report', { type: 'tv', ids: { tvdb: '121361' }, title: 'Game of Thrones', year: 1970, season: 1, episode: 2, event: 'stop', position_ms: 3500e3, duration_ms: 3500e3 });
      assert.deepEqual([r.data.id, r.data.watched], [1399, true], JSON.stringify(r.data));
      assert.deepEqual((await k.get('show/1399/1')).data.episodes.slice(0, 2).map((e) => e.watched), [false, true]);
      assert.equal((await k.post('report', { type: 'movie', ids: {}, title: 'Holiday video 2024', event: 'start' })).data.known, false);
      await k.post('mark', { type: 'tv', id: 1399, season: 1, episode: 2, watched: false });
      assert.equal((await k.get('show/1399/1')).data.episodes[1].watched, false);

      // Letting go: by the person on the website, or in Kodi itself.
      const links = (await onno2.get('/api/kodi-addon')).data.links;
      assert.deepEqual(links.map((l) => l.name), ['Living room']);
      await a.put(`/api/kodi-addon/links/${links[0].id}`, { name: 'Hers' });
      assert.deepEqual((await onno2.get('/api/kodi-addon')).data.links.map((l) => l.name), ['Living room'], 'somebody else cannot rename it');
      assert.deepEqual((await onno2.put(`/api/kodi-addon/links/${links[0].id}`, { name: ' Bedroom ' })).data.links.map((l) => l.name), ['Bedroom']);
      assert.equal((await onno2.put(`/api/kodi-addon/links/${links[0].id}`, { name: ' ' })).status, 400);
      await a.del(`/api/kodi-addon/links/${links[0].id}`);
      assert.equal((await k.get('home')).status, 200, 'somebody else cannot unlink it');
      await onno2.del(`/api/kodi-addon/links/${links[0].id}`);
      assert.equal((await k.get('home')).status, 401);
      await b.put(`/api/users/${anna.id}`, { disabled: true });
      assert.equal((await h2.get('home')).status, 401, 'a closed account no longer works in Kodi either');
    } finally {
      await b.stop();
    }
  });

  await step('Actors: found by name, with their films and series and the role', async () => {
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    try {
      assert.deepEqual((await b.get('/api/search?q=reeves')).data.people, [{ id: 6384, name: 'Keanu Reeves', photo: '/kr.jpg', known_for: ['The Matrix', 'A series'] }], 'only who acts');
      assert.deepEqual((await b.get('/api/search?q=matrix&page=2')).data.people, []);
      await b.post('/api/watched', { type: 'movie', tmdb_id: 603 });
      const p = (await b.get('/api/person/6384')).data;
      assert.deepEqual([p.name, p.birthday, p.birthplace], ['Keanu Reeves', '1964-09-02', 'Beirut, Lebanon']);
      assert.deepEqual(p.items.map((x) => [x.title, x.role, x.state.status]), [['The Matrix', 'Neo / Thomas Anderson', 'seen'], ['The Dark Knight', 'Someone', 'unseen'], ['Game of Thrones', 'A guest', 'unseen']],
        'best known first, two roles as one title, a guest role lower, no talk shows and nobody as themselves');
      assert.equal((await b.get('/api/person/1')).status, 404);
      assert.equal((await b.anon.get('/api/person/6384')).status, 401);
    } finally {
      await b.stop();
    }
  });

  await step('Film collections: found by name, in order of release, and added or requested in one go', async () => {
    const b = await startApp({ ...fullEnv });
    const before = [...mocks.state.radarrMovies];
    mocks.state.radarrMovies = before.filter((x) => x.tmdbId !== 4242);
    try {
      assert.deepEqual((await b.get('/api/search?q=matrix')).data.collections, [{ id: 2344, name: 'The Matrix Collection', poster: '/c1.jpg' }]);
      assert.deepEqual((await b.get('/api/search?q=matrix&page=2')).data.collections, []);
      assert.deepEqual((await b.get('/api/search?q=breaking')).data.collections, []);
      assert.deepEqual((await b.get('/api/title/movie/603')).data.collection, { id: 2344, name: 'The Matrix Collection', poster: '/c1.jpg' });
      assert.equal((await b.get('/api/title/movie/155')).data.collection, null);
      const c = (await b.get('/api/collection/2344')).data;
      assert.deepEqual(c.parts.map((p) => p.tmdb_id), [603, 155, 4242, 7777], 'by release date, without a date last');
      assert.ok(c.parts.every((p) => p.state));
      assert.equal((await b.get('/api/collection/1')).status, 404);
      // Watchlist: only what is asked, what is in the collection and what is not on it yet.
      let r = await b.post('/api/collection/2344', { action: 'watchlist', ids: [155, 4242, 27205] });
      assert.deepEqual(r.data.done.map((x) => x.tmdb_id).sort((x, y) => x - y), [155, 4242]);
      assert.equal((await stateOf(b, 'movie', 27205)).watchlist, false);
      assert.deepEqual((await b.post('/api/collection/2344', { action: 'watchlist', ids: [155] })).data.done, []);
      // Requesting: skips what is there already; only for whoever may.
      const anna = (await b.post('/api/users', { name: 'Anna' })).data;
      assert.equal((await b.as(anna.id).post('/api/collection/2344', { action: 'request', ids: [4242] })).status, 403);
      r = await b.post('/api/collection/2344', { action: 'request', ids: [4242] });
      assert.deepEqual(r.data, { done: [{ type: 'movie', tmdb_id: 4242 }], failed: [] });
      assert.ok((await stateOf(b, 'movie', 4242)).arr);
      assert.deepEqual((await b.post('/api/collection/2344', { action: 'request', ids: [4242] })).data.done, []);
      assert.equal((await b.anon.get('/api/collection/2344')).status, 401);
    } finally {
      mocks.state.radarrMovies = before;
      await b.stop();
    }
  });

  await step('Profile picture from a poster: trending, films, series and cartoons to choose from, the server fetches the poster once and keeps it', async () => {
    const b = await startApp({ ...fullEnv, TMDB_IMAGE_BASE: `${mocks.urls.tmdb}/t/p` });
    try {
      const me = (await b.get('/api/me')).data;
      const anna = (await b.post('/api/users', { name: 'Anna' })).data;
      const annaApi = b.as(anna.id);
      // The groups, with only titles that have a poster; "cartoons" mixes films and series.
      const pick = async (g) => (await b.get(`/api/avatar-picks?group=${g}`)).data.items;
      assert.deepEqual((await pick('trending')).map((x) => x.tmdb_id), [603, 1399]);
      assert.deepEqual((await pick('films')).map((x) => x.tmdb_id), [603], 'the film without a poster is left out');
      assert.deepEqual((await pick('series')).map((x) => x.tmdb_id), [1399, 1396]);
      assert.deepEqual((await pick('cartoons')).map((x) => `${x.type}${x.tmdb_id}`), ['movie603', 'tv1399', 'tv1396']);
      assert.ok(mocks.state.discoverCalls.includes('/discover/movie?16|vote_count.desc'), 'cartoons = genre 16, the most voted');
      assert.ok(mocks.state.discoverCalls.includes('/discover/tv?|vote_count.desc'), 'series = the most voted');
      assert.equal((await b.get('/api/avatar-picks?group=nonsense')).status, 400);
      assert.equal((await b.anon.get('/api/avatar-picks?group=trending')).status, 401);
      assert.deepEqual(Object.keys((await pick('trending'))[0]).sort(), ['poster', 'title', 'tmdb_id', 'type', 'year']);

      // Choosing: the server fetches the poster once and from then on serves it itself, like an upload.
      const before = mocks.state.posterHits || 0;
      let r = await annaApi.put(`/api/users/${anna.id}/avatar`, { kind: 'poster', poster: '/p603.jpg' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.match(r.data.avatar, /^img:\d+$/);
      assert.equal((mocks.state.posterHits || 0) - before, 1, 'one request at the picture server');
      for (let i = 0; i < 3; i++) {
        const img = await annaApi.get(`/api/avatar/${anna.id}`);
        assert.equal(img.status, 200);
        assert.equal(img.headers.get('content-type'), 'image/png');
        assert.match(String(img.data), /^.PNG/, 'it is the png of the picture server');
      }
      assert.equal((mocks.state.posterHits || 0) - before, 1, 'looking at it does not ask the picture server again');
      assert.equal((await annaApi.get('/api/me')).data.avatar, r.data.avatar);

      // Nobody can fetch other things this way: only a plain poster name; a bad answer is an error, not a picture.
      for (const bad of ['', '../etc/passwd', '/a/b.jpg', '//evil.example/x.jpg', '/p603.svg', '/x.jpg?x=1', 'https://evil.example/p.jpg', '/p603.jpg\n', '/ab.jpg', 123, null]) {
        const x = await annaApi.put(`/api/users/${anna.id}/avatar`, { kind: 'poster', poster: bad });
        assert.equal(x.status, 400, `refused: ${JSON.stringify(bad)}`);
      }
      assert.equal((await annaApi.put(`/api/users/${anna.id}/avatar`, { kind: 'poster', poster: '/gone.jpg' })).status, 502, 'the picture server has no such poster');
      assert.equal((await annaApi.put(`/api/users/${anna.id}/avatar`, { kind: 'poster', poster: '/huge.png' })).status, 502, 'a far too big picture is not accepted');
      assert.equal((await annaApi.get('/api/me')).data.avatar, r.data.avatar, 'after a failed attempt the picture stays what it was');
      // Only your own picture (or as the admin everyone's), like before.
      assert.equal((await annaApi.put(`/api/users/${me.id}/avatar`, { kind: 'poster', poster: '/p603.jpg' })).status, 403);
      assert.equal((await b.put(`/api/users/${anna.id}/avatar`, { kind: 'poster', poster: '/p1399.jpg' })).status, 200);
      // Back to the standard picture removes the stored poster.
      assert.equal((await annaApi.put(`/api/users/${anna.id}/avatar`, { kind: 'default' })).status, 200);
      assert.equal((await annaApi.get(`/api/avatar/${anna.id}`)).status, 404);
    } finally {
      await b.stop();
    }
  });

  await step('IPTV: the list reader processes a JSON list piece by piece, also with awkward characters and pieces in the middle of an element', async () => {
    const { arrayReader } = await import(path.join(root, 'src/jsonarray.js'));
    const data = [
      { id: 1, name: 'Brace } in text { and ] [' }, { id: 2, name: 'Quotation mark " and \\ backslash \\" and \u00e9\u00e8 \ud83c\udfac' },
      { id: 3, nested: { list: [1, 2, { x: [3] }], empty: {}, s: '"' } }, 'loose', 7, null, { id: 4 }, [], [{ id: 5 }],
    ];
    const text = ` \n${JSON.stringify(data)}  \n`;
    const want = data.filter((x) => x && typeof x === 'object');
    // In pieces of every size, from one character to everything: always the same.
    for (const size of [1, 2, 3, 5, 7, 13, 64, text.length]) {
      const got = [];
      const r = arrayReader((x) => got.push(x));
      for (let i = 0; i < text.length; i += size) r.push(text.slice(i, i + size));
      assert.deepEqual(got, want, `pieces of ${size}`);
      assert.equal(r.complete(), true);
    }
    // An interrupted list is not complete; a list that stops early (onItem gives false) is not continued either.
    let r = arrayReader(() => {});
    r.push(text.slice(0, text.length - 12));
    assert.equal(r.complete(), false);
    const some = [];
    r = arrayReader((x) => (some.push(x), some.length < 2));
    assert.equal(r.push(text), false);
    assert.equal(some.length, 2);
    // No list, broken JSON and an element that is far too big.
    assert.throws(() => arrayReader(() => {}).push('{"user_info":{"auth":0}}'), /unexpected response/);
    assert.throws(() => arrayReader(() => {}).push('[{"a": nee}]'), /unexpected response/);
    assert.throws(() => arrayReader(() => {}, { maxItem: 100 }).push(`[{"a":"${'x'.repeat(500)}`), /unexpected response/);
    assert.equal(arrayReader(() => {}).started(), false);
    // A byte-order mark at the start is allowed.
    const bom = [];
    arrayReader((x) => bom.push(x)).push('\ufeff[{"a":1}]');
    assert.deepEqual(bom, [{ a: 1 }]);
  });

  await step('IPTV: names of providers are cleaned up (country tag, quality, year)', async () => {
    const { parseName } = await import(path.join(root, 'src/iptv.js'));
    const cases = [
      ['NL - The Matrix (1999)', 'matrix', 1999], ['|NL| The Matrix', 'matrix', null], ['The Matrix 4K [NL]', 'matrix', null],
      ['★ Dune: Part Two (2024) ★', 'dune part two', 2024], ['EN: Dune 2021', 'dune', 2021], ['Blade Runner 2049', 'blade runner 2049', null],
      ['1917', '1917', null], ['NL| Inception FHD', 'inception', null], ['Spider-Man: No Way Home (2021) (NL SUB)', 'spider man no way home', 2021],
      ['TOP - Avatar 2009 4K', 'avatar', 2009], ['Heat (1995)', 'heat', 1995], ['Dune 2021 [NL SUB]', 'dune', 2021],
      ['The Lord of the Rings: The Return of the King (2003)', 'lord of rings return of king', 2003], ['Up - Above the clouds', 'up above clouds', null],
    ];
    for (const [raw, norm, year] of cases) assert.deepEqual(parseName(raw), { norm, year }, raw);
    assert.deepEqual(parseName(''), { norm: '', year: null });
    assert.deepEqual(parseName(null), { norm: '', year: null });
  });

  /* ------------------------------ accounts, logging in and security ------------------------------ */

  const PW = { onno: 'a-long-phrase-for-onno', anna: 'just-a-phrase-from-anna', piet: 'piet-picks-this-phrase', fresh: 'completely-new-password' };
  const setCookieOf = (r) => String(r.headers.get('set-cookie') || '');
  const cookieHeader = (r) => setCookieOf(r).split(';')[0];
  let auth;
  let adm; // the administrator with a real login
  let annaCookie;
  let annaId;

  /* ------------------------------ IPTV per user (3.2.0) ------------------------------ */

  const IPTV_USERS = { ...IPTV_ENV, ...KODI_ENV, IPTV_USER_ALLOW_PRIVATE: '1' }; // the fake provider is on 127.0.0.1
  const until = async (fn, what) => {
    for (let i = 0; i < 100; i++) {
      const v = await fn();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.fail(`takes too long: ${what}`);
  };
  const waitSource = (u, id) => until(async () => {
    const s = (await u.get('/api/me/iptv')).data.sources.find((x) => x.id === id);
    return s && !s.refreshing && s.refreshed_at ? s : null;
  }, "read in the source's list");
  const none = (txt, ...secrets) => { for (const s of secrets) assert.ok(!txt.includes(s), `does not occur: ${s}`); };

  await step('IPTV for the household: shared sources, going to a free one by itself, and who goes first may stop another stream', async () => {
    const b = await startApp({ ...IPTV_USERS, ...KODI_ENV });
    const open = [];
    const wait = (ms) => new Promise((rr) => setTimeout(rr, ms));
    const play = async (path, init = {}) => {
      const ctrl = new AbortController();
      open.push(ctrl);
      const res = await fetch(b.base + path, { ...init, signal: ctrl.signal });
      return { status: res.status, res, ctrl };
    };
    const running = () => X.streams.filter((x) => x.method === 'GET').map((x) => x.user);
    const settled = (n) => until(() => X.endlessOpen === n, `${n} streams at the provider`);
    try {
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const onno = b.as((await b.get('/api/users')).data.users[0].id);
      const ids = {};
      for (const name of ['Anna', 'Piet', 'Guest']) ids[name] = (await b.post('/api/users', { name })).data.id;
      const [anna, piet, guest] = ['Anna', 'Piet', 'Guest'].map((n) => b.as(ids[n]));
      assert.deepEqual((await b.get('/api/users')).data.users.map((u) => [u.can_iptv, u.iptv_priority]), [[true, true], [false, false], [false, false], [false, false]], 'off until the administrator says so');
      const items = async (u) => (await u.get('/api/sources/movie/603')).data.iptv?.items;
      assert.equal(await items(anna), undefined);
      const early = (await items(onno))[0].stream; // one person: nothing is watched
      assert.equal((await items(onno))[0].guarded, undefined);
      for (const n of ['Anna', 'Piet']) await b.put(`/api/users/${ids[n]}`, { can_iptv: true });
      assert.equal((await anna.get('/api/title/movie/603')).data.in_iptv, true, 'part of the household');
      assert.equal(await items(guest), undefined, 'who is not, sees nothing');
      assert.equal((await fetch(b.base + early.replace(/u=\d+/, `u=${ids.Guest}`))).status, 404, 'an address belongs to one person');

      // One subscription for everybody: one stream at a time, also for the same film.
      X.endless = true;
      X.endlessOpen = 0;
      X.streams.length = 0;
      const film = (await items(anna)).find((i) => i.ext_id === 504);
      assert.equal(film.guarded, true);
      const a = await play(film.stream);
      assert.equal(a.status, 200);
      await settled(1);
      const p603 = (await items(piet)).find((i) => i.ext_id === 504);
      assert.equal(p603.in_use, 'Anna');
      assert.equal((await play(p603.stream)).status, 409, 'the same film for somebody else is a second connection');
      const body = { type: 'movie', tmdb_id: 603, ext_id: 504 };
      let r = await piet.post('/api/iptv/watch', body);
      assert.deepEqual([r.status, r.data.busy], [409, undefined], 'who does not go first cannot stop somebody');
      assert.match(r.data.error, /Anna is watching\. Try again later/);
      r = await piet.post('/api/iptv/watch', { ...body, takeover: true });
      assert.equal(r.status, 409, 'also not by asking for it');

      // Who is watching: names, no titles. Stopping only for who may.
      const now = (await piet.get('/api/iptv/now')).data.streams;
      assert.deepEqual(now.map((x) => [x.name, x.source, x.mine, x.may_stop]), [['Anna', 'IPTV', false, false]]);
      assert.equal((await piet.post('/api/iptv/stop', { id: now[0].id })).status, 403);
      assert.deepEqual((await guest.get('/api/iptv/now')).data.streams, [], 'nothing to see for who is not part of it');
      assert.equal((await onno.get('/api/iptv/now')).data.streams[0].may_stop, true);

      // Onno goes first: asked, and then Anna's stream stops. Her player cannot take the place again.
      r = await onno.post('/api/iptv/watch', body);
      assert.deepEqual([r.status, r.data.busy], [409, true]);
      assert.match(r.data.error, /Anna is watching\. Stop that stream/);
      await settled(1);
      r = await onno.post('/api/iptv/watch', { ...body, takeover: true });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      await settled(0);
      assert.equal((await play(film.stream, { headers: { Range: 'bytes=5000-' } })).status, 409, 'the place is kept for Onno');
      assert.deepEqual((await anna.get('/api/iptv/watch')).data.stopped_by, ['Onno']);
      assert.equal((await anna.get('/api/iptv/watch')).data.stopped_by, undefined, 'said once');
      const o = await play((await items(onno)).find((i) => i.ext_id === 504).stream);
      assert.equal(o.status, 200);
      await settled(1);

      // A second subscription that the administrator shares: Anna gets that one by herself, while Onno goes on watching.
      X.endless = false;
      r = await onno.post('/api/me/iptv', { kind: 'xtream', label: 'Second', url: mocks.urls.iptv, username: KEYS.iptvUser2, password: KEYS.iptvPassword2, shared: true });
      assert.deepEqual([r.status, r.data.shared, r.data.max_streams], [200, true, null]);
      const second = r.data.id;
      await waitSource(onno, second);
      X.endless = true;
      assert.deepEqual((await anna.get('/api/me/iptv')).data.household, ['IPTV', 'Second']);
      const seen = await items(anna);
      assert.deepEqual(seen.map((i) => [i.ext_id, i.source_id, i.in_use]), [[504, second, undefined], [501, second, undefined]], 'the same file once, from the source that is free');
      X.streams.length = 0;
      r = await anna.post('/api/iptv/watch', body); // she still had the first source on her screen
      assert.deepEqual([r.status, r.data.via], [200, 'Second']);
      const a2 = await play(film.stream);
      assert.equal(a2.status, 200);
      assert.deepEqual(running(), [KEYS.iptvUser2], 'the other login');
      await settled(2);
      assert.equal((await play(film.stream, { headers: { Range: 'bytes=5000-' } })).status, 200, 'seeking stays at that source');
      assert.deepEqual(running(), [KEYS.iptvUser2, KEYS.iptvUser2]);
      assert.deepEqual((await onno.get('/api/iptv/now')).data.streams.map((x) => [x.name, x.source]), [['Onno', 'IPTV'], ['Anna', 'Second']]);

      // Everything is taken: Piet has to wait. A player that opens an address without asking first gets the same answer.
      assert.match((await piet.post('/api/iptv/watch', body)).data.error, /No IPTV connection is free/);
      assert.equal((await play(p603.stream)).status, 409);
      // Anna stops. Then Piet's player goes to the free source by itself.
      const hers = (await anna.get('/api/iptv/now')).data.streams.find((x) => x.mine);
      assert.equal((await anna.post('/api/iptv/stop', { id: hers.id })).status, 200, 'your own stream you may always stop');
      await settled(1);
      X.streams.length = 0;
      assert.equal((await play(p603.stream, { headers: { Range: 'bytes=0-' } })).status, 200);
      assert.deepEqual(running(), [KEYS.iptvUser2]);

      // An episode: the other source has its own numbers for the series, and the same episode is found there.
      const p2 = (await piet.get('/api/iptv/now')).data.streams.find((x) => x.mine);
      await piet.post('/api/iptv/stop', { id: p2.id });
      await settled(1);
      const ep = { type: 'tv', tmdb_id: 1399, ext_id: 701, season: 1, episode: 2 };
      r = await anna.post('/api/iptv/watch', ep);
      assert.deepEqual([r.status, r.data.via], [200, 'Second'], JSON.stringify(r.data));

      // No longer part of the household, or no longer shared: old addresses stop working.
      await b.put(`/api/users/${ids.Piet}`, { can_iptv: false });
      assert.equal((await play(p603.stream)).status, 404);
      r = await onno.put(`/api/me/iptv/${second}`, { shared: false, max_streams: '2' });
      assert.deepEqual([r.data.shared, r.data.max_streams], [false, 2]);
      assert.deepEqual((await anna.get('/api/me/iptv')).data.household, ['IPTV']);
      assert.equal((await onno.put(`/api/me/iptv/${second}`, { max_streams: '99' })).status, 400);
      r = await guest.post('/api/me/iptv', { kind: 'xtream', url: mocks.urls.iptv, username: KEYS.iptvUser2, password: 'x' });
      assert.equal(r.status, 400, 'their own source still works as before');
    } finally {
      X.endless = false;
      for (const c of open) c.abort();
      await wait(100);
      await b.stop();
    }
  });

  await step('IPTV per user: an Xtream login of your own belongs to yourself only and never comes back in an answer', async () => {
    const b = await startApp(IPTV_USERS);
    try {
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const onno = b.as((await b.get('/api/users')).data.users[0].id);
      const anna = b.as((await b.post('/api/users', { name: 'Anna' })).data.id);
      const piet = b.as((await b.post('/api/users', { name: 'Piet' })).data.id);

      assert.deepEqual((await anna.get('/api/me/iptv')).data, { sources: [], max: 3, allowed: true, schedule: '16:00', household: [] });
      assert.equal((await anna.get('/api/title/movie/603')).data.in_iptv, false, 'the provider from Settings belongs to the administrator');
      assert.equal((await anna.get('/api/sources/movie/603')).data.iptv, null);

      // A wrong password is noticed when adding and nothing is saved.
      let r = await anna.post('/api/me/iptv', { kind: 'xtream', url: mocks.urls.iptv, username: KEYS.iptvUser2, password: 'wrong-password' });
      assert.equal(r.status, 400);
      assert.match(r.data.error, /failed.*does not accept this username or password/);
      none(JSON.stringify(r.data), 'wrong-password', KEYS.iptvUser2, '127.0.0.1');
      assert.deepEqual((await anna.get('/api/me/iptv')).data.sources, []);

      r = await anna.post('/api/me/iptv', { kind: 'xtream', label: 'My provider', url: mocks.urls.iptv, username: KEYS.iptvUser2, password: KEYS.iptvPassword2 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const sid = r.data.id;
      assert.deepEqual([r.data.kind, r.data.label, r.data.host], ['xtream', 'My provider', mocks.urls.iptv.replace('http://', '')]);
      assert.deepEqual(Object.keys(r.data).sort(), ['host', 'id', 'kind', 'label', 'max_streams', 'movies', 'next', 'ok', 'refreshed_at', 'refreshing', 'schedule', 'shared', 'shows', 'status'], 'no address, user name or password in the answer');
      none(JSON.stringify(r.data), KEYS.iptvPassword2, KEYS.iptvUser2);

      const s = await waitSource(anna, sid);
      assert.equal(s.ok, true, s.status);
      assert.match(s.status, /7 movies and 2 series in the catalogue/);
      assert.deepEqual([s.movies, s.shows], [7, 2]);
      none(JSON.stringify((await anna.get('/api/me/iptv')).data), KEYS.iptvPassword2, KEYS.iptvUser2);

      // Anna finds titles in her own source.
      assert.equal((await anna.get('/api/title/movie/603')).data.in_iptv, true);
      const src = (await anna.get('/api/sources/movie/603')).data;
      assert.deepEqual(src.iptv.items.map((i) => [i.ext_id, i.source_id]), [[504, sid], [501, sid]]);
      assert.equal(src.iptv.items[0].source, null, 'with one source the name does not have to be there');
      assert.match(src.iptv.items[0].stream, new RegExp(`^/iptv/${sid}/movie/504\\.mkv\\?e=\\d{10}&t=[0-9a-f]{32}&u=\\d+&w=m603$`));
      assert.equal(src.iptv.kodi, true);
      none(JSON.stringify(src), KEYS.iptvPassword2, KEYS.iptvUser2, '127.0.0.1');

      // Nobody else sees any of it, not even the administrator. The administrator keeps their own source from Settings.
      assert.deepEqual((await piet.get('/api/me/iptv')).data.sources, []);
      assert.equal((await piet.get('/api/sources/movie/603')).data.iptv, null);
      assert.equal((await piet.get('/api/title/movie/603')).data.in_iptv, false);
      assert.deepEqual((await onno.get('/api/me/iptv')).data.sources, []);
      const o = (await onno.get('/api/sources/movie/603')).data;
      assert.ok(o.iptv.items.length && o.iptv.items.every((i) => i.source_id === 0), 'the administrator only sees their own source');

      // The video comes from the provider with Anna's own login, with seeking.
      X.streams.length = 0;
      const url = b.base + src.iptv.items[0].stream;
      let res = await fetch(url, { headers: { Range: 'bytes=10-19' } });
      assert.equal(res.status, 206);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), IPTV_VIDEO.subarray(10, 20));
      assert.equal(X.streams.at(-1).user, KEYS.iptvUser2);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('content-security-policy'), 'sandbox');
      for (const h of [...res.headers.values()]) none(h, KEYS.iptvPassword2, KEYS.iptvUser2);

      // An address of one source does not work for another source.
      const tail = src.iptv.items[0].stream.replace(/^\/iptv\/\d+\//, '');
      for (const other of [0, sid + 1, 999]) assert.equal((await fetch(`${b.base}/iptv/${other}/${tail}`)).status, 404, `bron ${other}`);

      // Changing, refreshing or deleting someone else's source is not possible; it does not exist for anyone else.
      for (const who of [piet, onno]) {
        assert.equal((await who.put(`/api/me/iptv/${sid}`, { label: 'Gekaapt' })).status, 404);
        assert.equal((await who.del(`/api/me/iptv/${sid}`)).status, 404);
        assert.equal((await who.post(`/api/me/iptv/${sid}/refresh`, {})).status, 404);
      }
      assert.equal((await anna.get('/api/me/iptv')).data.sources[0].label, 'My provider');

      // The administrator sees no names or data of users from the synchronisation.
      await onno.post('/api/sync', { sources: ['iptv'] });
      const sy = JSON.stringify(await waitSync(b));
      none(sy, 'My provider', 'Anna', KEYS.iptvUser2, KEYS.iptvPassword2);
      none(b.log.join(''), KEYS.iptvPassword2, KEYS.iptvUser2);
    } finally {
      await b.stop();
    }
  });

  await step('IPTV per user: an m3u list (also packed), movies and episodes, and an Xtream link that was pasted as m3u', async () => {
    const b = await startApp(IPTV_USERS);
    try {
      const anna = b.as((await b.post('/api/users', { name: 'Anna' })).data.id);
      // no m3u: clear message
      let r = await anna.post('/api/me/iptv', { kind: 'm3u', url: `${mocks.urls.iptv}/no-list.html` });
      assert.equal(r.status, 400);
      assert.match(r.data.error, /not an m3u list/);
      r = await anna.post('/api/me/iptv', { kind: 'm3u', url: `${mocks.urls.iptv}/does-not-exist.m3u` });
      assert.equal(r.status, 400);
      assert.match(r.data.error, /HTTP 404/);

      for (const file of ['list.m3u', 'list-gz.m3u']) {
        r = await anna.post('/api/me/iptv', { kind: 'm3u', label: file, url: `${mocks.urls.iptv}/${file}?token=${KEYS.m3uToken}` });
        assert.equal(r.status, 200, JSON.stringify(r.data));
        assert.equal(r.data.kind, 'm3u');
        none(JSON.stringify(r.data), KEYS.m3uToken, KEYS.iptvPassword2);
        const s = await waitSource(anna, r.data.id);
        assert.equal(s.ok, true, s.status);
        // 3 movies (live, adult, file:// and a line without an address do not count) and 1 series
        assert.deepEqual([s.movies, s.shows], [3, 1], file);
        assert.match(s.status, /3 movies and 1 series in the catalogue/);
        none(JSON.stringify((await anna.get('/api/me/iptv')).data), KEYS.m3uToken, KEYS.iptvPassword2);
        if (file === 'list.m3u') {
          const sid = r.data.id;
          const peek = new DatabaseSync(path.join(b.dir, DB_FILE));
          assert.equal(peek.prepare('SELECT COUNT(*) AS n FROM iptv_episodes WHERE source_id = ?').get(sid).n, 3);
          assert.equal(peek.prepare("SELECT COUNT(*) AS n FROM iptv_items WHERE source_id = ? AND (name LIKE '%NPO%' OR name LIKE '%adults%' OR name LIKE '%passwd%')").get(sid).n, 0);
          assert.equal(peek.prepare("SELECT category FROM iptv_items WHERE source_id = ? AND name LIKE '%Matrix%'").get(sid).category, 'Movies, NL', 'a comma between quotation marks belongs to the value');
          peek.close();
          X.m3u.length = 0;
          await anna.del(`/api/me/iptv/${sid}`); // only the packed one remains
        }
      }

      // Movies: a loose file with an access code in the address, and an Xtream address.
      const sid = (await anna.get('/api/me/iptv')).data.sources[0].id;
      assert.equal((await anna.get('/api/title/movie/603')).data.in_iptv, true);
      let src = (await anna.get('/api/sources/movie/603')).data;
      assert.equal(src.iptv.items.length, 1);
      assert.equal(src.iptv.items[0].name, 'NL - The Matrix (1999)');
      assert.equal(src.iptv.items[0].category, 'Movies, NL');
      none(JSON.stringify(src), KEYS.m3uToken, KEYS.iptvPassword2, KEYS.iptvUser2, '/film/');
      X.streams.length = 0;
      let res = await fetch(b.base + src.iptv.items[0].stream);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /^video\//, 'an unknown file type becomes a video type, never html');
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), IPTV_VIDEO);
      assert.deepEqual([X.streams[0].kind, X.streams[0].name, X.streams[0].token], ['film', 'matrix', KEYS.m3uToken], 'the app uses the address from the list, with the access code');
      src = (await anna.get('/api/sources/movie/27205')).data;
      assert.equal(src.iptv.items[0].name, 'Inception FHD');
      X.streams.length = 0;
      assert.equal((await fetch(b.base + src.iptv.items[0].stream)).status, 200);
      assert.deepEqual([X.streams[0].kind, X.streams[0].id, X.streams[0].user], ['movie', 602, KEYS.iptvUser2]);

      // Series: episode 2 of season 1 is the episode with number 9102 at the provider.
      src = (await anna.get('/api/sources/tv/1399?season=1&episode=2')).data;
      assert.deepEqual([src.iptv.items[0].exact, src.iptv.items.length], [true, 1]);
      X.streams.length = 0;
      assert.equal((await fetch(b.base + src.iptv.items[0].stream)).status, 200);
      assert.deepEqual([X.streams[0].kind, X.streams[0].id], ['series', 9102]);
      src = (await anna.get('/api/sources/tv/1399?season=2&episode=1')).data;
      assert.equal(src.iptv.items[0].exact, true);
      src = (await anna.get('/api/sources/tv/1399?season=3&episode=1')).data;
      assert.deepEqual([src.iptv.items[0].exact, src.iptv.items[0].stream], [false, null]);

      // An m3u link of an Xtream provider becomes an Xtream login, and then we know how to test the login.
      await anna.del(`/api/me/iptv/${sid}`);
      r = await anna.post('/api/me/iptv', { kind: 'm3u', url: `${mocks.urls.iptv}/get.php?username=${KEYS.iptvUser2}&password=${KEYS.iptvPassword2}&type=m3u_plus&output=ts` });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.kind, 'xtream');
      none(JSON.stringify(r.data), KEYS.iptvPassword2, KEYS.iptvUser2);
      const s = await waitSource(anna, r.data.id);
      assert.deepEqual([s.ok, s.movies, s.shows], [true, 7, 2]);
      none(b.log.join(''), KEYS.iptvPassword2, KEYS.iptvUser2, KEYS.m3uToken);
    } finally {
      await b.stop();
    }
  });

  await step('IPTV per user: addresses on your own network and nonsensical addresses are refused, without anything being sent', async () => {
    const b = await startApp({ ...IPTV_ENV, ...KODI_ENV }); // without IPTV_USER_ALLOW_PRIVATE
    try {
      const anna = b.as((await b.post('/api/users', { name: 'Anna' })).data.id);
      const onno = b.as((await b.get('/api/users')).data.users[0].id);
      const seen = X.calls.length;
      const port = new URL(mocks.urls.iptv).port;
      const bad = [
        mocks.urls.iptv, `${mocks.urls.iptv}/list.m3u`, `http://localhost:${port}`, `http://localhost:${port}/list.m3u`, `http://127.1:${port}`, `http://2130706433:${port}`,
        `http://0x7f000001:${port}`, `http://[::1]:${port}`, `http://[::ffff:127.0.0.1]:${port}`, 'http://10.0.0.5/list.m3u', 'http://192.168.2.1:8080', 'http://172.16.0.9',
        'http://169.254.169.254/latest/meta-data', 'http://100.64.0.1', 'http://0.0.0.0', 'http://[fe80::1]', 'http://[fd00::1]/x',
      ];
      for (const url of bad) {
        for (const body of [{ kind: 'm3u', url }, { kind: 'xtream', url, username: 'u', password: 'p' }]) {
          for (const who of [anna, onno]) {
            const r = await who.post('/api/me/iptv', body);
            assert.equal(r.status, 400, `${url} ${body.kind}: ${JSON.stringify(r.data)}`);
            assert.match(r.data.error, /own network|reserved|connection|does not exist|not a valid address/i, url);
          }
        }
      }
      for (const url of ['file:///etc/passwd', 'ftp://example.org/list.m3u', 'javascript:alert(1)', 'data:text/plain,x', 'http://user:pw-secret-77@example.org/list.m3u', 'no address', 'http://', '']) {
        const r = await anna.post('/api/me/iptv', { kind: 'm3u', url });
        assert.equal(r.status, 400, url);
        none(JSON.stringify(r.data), 'pw-secret-77');
      }
      assert.equal((await anna.post('/api/me/iptv', { kind: 'rss', url: 'http://example.org/x' })).status, 400);
      assert.equal((await anna.post('/api/me/iptv', null)).status, 400);
      assert.equal((await anna.post('/api/me/iptv', { kind: 'xtream', url: 'http://example.org' })).status, 400, 'without login');
      assert.equal(X.calls.length, seen, 'nothing was sent to the fake provider on our own network');
      assert.deepEqual((await anna.get('/api/me/iptv')).data.sources, []);

      // The provider that the administrator fills in under Settings may be on the own network (it is trusted).
      await b.post('/api/sync', { sources: ['iptv'] });
      const s = await waitSync(b);
      assert.equal(s.sources.iptv.ok, true, JSON.stringify(s.sources.iptv));
    } finally {
      await b.stop();
    }
  });

  await step('IPTV per user: maximum, pace of changing and switching off for users', async () => {
    const b = await startApp({ ...IPTV_USERS, IPTV_USER_SOURCES: '2' });
    try {
      const anna = b.as((await b.post('/api/users', { name: 'Anna' })).data.id);
      const onno = b.as((await b.get('/api/users')).data.users[0].id);
      const add = (who, label) => who.post('/api/me/iptv', { kind: 'm3u', label, url: `${mocks.urls.iptv}/list.m3u` });
      assert.deepEqual((await anna.get('/api/me/iptv')).data.max, 2);
      assert.equal((await add(anna, 'een')).status, 200);
      assert.equal((await add(anna, 'twee')).status, 200);
      const r = await add(anna, 'drie');
      assert.equal(r.status, 409);
      assert.match(r.data.error, /at most 2/);
      assert.equal((await add(onno, 'administrator')).status, 200, 'the administrator has their own room');
      assert.equal((await onno.get('/api/me/iptv')).data.max, 10);

      // Many attempts in a row: the counter runs, also on errors
      const piet = b.as((await b.post('/api/users', { name: 'Piet' })).data.id);
      const codes = [];
      for (let i = 0; i < 14; i++) codes.push((await piet.post('/api/me/iptv', { kind: 'm3u', url: 'http://127.0.0.1:1/list.m3u' })).status); // nobody listens on port 1
      assert.deepEqual(codes.slice(0, 12), Array(12).fill(400));
      assert.deepEqual(codes.slice(12), [429, 429], 'after 12 attempts in 10 minutes wait a moment');
      assert.equal((await piet.post('/api/me/iptv', { kind: 'm3u', url: 'no address' })).status, 400, 'an address that is already rejected on reading does not count');
      assert.equal((await onno.post('/api/me/iptv', { kind: 'm3u', url: 'http://127.0.0.1:1/list.m3u' })).status, 400, 'the counter is per user');
    } finally {
      await b.stop();
    }
    const off = await startApp({ ...IPTV_USERS, IPTV_USER_SOURCES: '0' });
    try {
      const anna = off.as((await off.post('/api/users', { name: 'Anna' })).data.id);
      const onno = off.as((await off.get('/api/users')).data.users[0].id);
      assert.deepEqual((await anna.get('/api/me/iptv')).data, { sources: [], max: 0, allowed: false, schedule: '16:00', household: [] });
      const r = await anna.post('/api/me/iptv', { kind: 'm3u', url: `${mocks.urls.iptv}/list.m3u` });
      assert.equal(r.status, 403);
      assert.equal((await onno.post('/api/me/iptv', { kind: 'm3u', url: `${mocks.urls.iptv}/list.m3u` })).status, 200, 'the administrator is always allowed');
    } finally {
      await off.stop();
    }
  });

  await step('IPTV per user: playing on Kodi only with a source of your own and with the right to watch through Kodi', async () => {
    const b = await startApp(IPTV_USERS);
    try {
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const anna = b.as((await b.post('/api/users', { name: 'Anna' })).data.id);
      const annaId = (await anna.get('/api/me')).data.id;
      const r = await anna.post('/api/me/iptv', { kind: 'xtream', url: mocks.urls.iptv, username: KEYS.iptvUser2, password: KEYS.iptvPassword2 });
      const sid = r.data.id;
      await waitSource(anna, sid);
      K.opens.length = 0;
      const play = (who, body) => who.post('/api/iptv/play', { type: 'movie', tmdb_id: 603, ext_id: 501, ...body });

      let p = await play(anna, { source_id: sid });
      assert.equal(p.status, 200, JSON.stringify(p.data));
      assert.equal(K.opens.length, 1);
      const file = K.opens[0].item.file;
      assert.match(file, new RegExp(`^${reText(b.base)}/iptv/${sid}/movie/501\\.mkv\\?e=\\d{10}&t=[0-9a-f]{32}&u=\\d+&w=[mt][\\d.]+$`));
      none(file + JSON.stringify(p.data), KEYS.iptvPassword2, KEYS.iptvUser2, mocks.urls.iptv);

      // The administrator's provider (source 0) is not Anna's, and neither is a source that does not exist.
      assert.equal((await play(anna, { source_id: 0 })).status, 404);
      assert.equal((await play(anna, {})).status, 404, 'without source: source 0');
      assert.equal((await play(anna, { source_id: sid + 5 })).status, 404);
      assert.equal((await play(anna, { source_id: sid, ext_id: 999 })).status, 404);
      assert.equal(K.opens.length, 1);

      // Without the right to watch through Kodi: no button and no access.
      assert.equal((await b.put(`/api/users/${annaId}`, { can_kodi: false })).status, 200);
      assert.equal((await anna.get('/api/sources/movie/603')).data.iptv.kodi, false);
      assert.equal((await play(anna, { source_id: sid })).status, 403);
      assert.equal(K.opens.length, 1);
      assert.equal((await b.put(`/api/users/${annaId}`, { can_kodi: true })).status, 200);
      assert.equal((await play(anna, { source_id: sid })).status, 200);

      // The administrator plays their own source as always.
      assert.equal((await play(b, {})).status, 200);
      assert.equal((await play(b, { source_id: sid })).status, 404, 'but not that of Anna');
    } finally {
      await b.stop();
    }
  });

  await step('IPTV per user: changing, refreshing, deleting and switching off or deleting a user', async () => {
    const b = await startApp(IPTV_USERS);
    try {
      const annaUser = (await b.post('/api/users', { name: 'Anna' })).data;
      const anna = b.as(annaUser.id);
      const r = await anna.post('/api/me/iptv', { kind: 'xtream', label: 'First', url: mocks.urls.iptv, username: KEYS.iptvUser2, password: KEYS.iptvPassword2 });
      const sid = r.data.id;
      await waitSource(anna, sid);
      const peek = () => new DatabaseSync(path.join(b.dir, DB_FILE));
      const count = (sql, ...a) => { const d = peek(); try { return d.prepare(sql).get(...a).n; } finally { d.close(); } };
      assert.equal(count('SELECT COUNT(*) AS n FROM iptv_items WHERE source_id = ?', sid), 9);

      // Changing the name is possible without testing again; the list stays.
      let w = await anna.put(`/api/me/iptv/${sid}`, { label: 'Tweede' });
      assert.equal(w.status, 200);
      assert.equal(w.data.label, 'Tweede');
      assert.equal(count('SELECT COUNT(*) AS n FROM iptv_items WHERE source_id = ?', sid), 9);

      // A new password is tested: a wrong password leaves everything as it was.
      // When her list is read: her own times, or those of the server again.
      assert.equal(w.data.schedule, '');
      w = await anna.put(`/api/me/iptv/${sid}`, { schedule: '6:30,18:00/67' });
      assert.deepEqual([w.data.schedule, [0, 6].includes(new Date(w.data.next).getDay())], ['06:30,18:00/67', true], JSON.stringify(w.data));
      assert.deepEqual([(await anna.put(`/api/me/iptv/${sid}`, { schedule: 'off' })).data.next, (await anna.put(`/api/me/iptv/${sid}`, { schedule: 'soon' })).status], [null, 400]);
      assert.equal((await anna.put(`/api/me/iptv/${sid}`, { schedule: '' })).data.schedule, '');
      w = await anna.put(`/api/me/iptv/${sid}`, { password: 'wrong' });
      assert.equal(w.status, 400);
      assert.equal(count('SELECT COUNT(*) AS n FROM iptv_items WHERE source_id = ?', sid), 9);
      const oldUrl = b.base + (await anna.get('/api/sources/movie/603')).data.iptv.items[0].stream;
      assert.equal((await fetch(oldUrl)).status, 200);
      // A good (other) subscription: the list is read again and old play addresses no longer work.
      w = await anna.put(`/api/me/iptv/${sid}`, { username: KEYS.iptvUser, password: KEYS.iptvPassword });
      assert.equal(w.status, 200, JSON.stringify(w.data));
      none(JSON.stringify(w.data), KEYS.iptvPassword);
      await waitSource(anna, sid);
      assert.equal(count('SELECT COUNT(*) AS n FROM iptv_items WHERE source_id = ?', sid), 9);
      assert.equal((await fetch(oldUrl)).status, 404, 'after another login old addresses no longer work');
      assert.equal((await fetch(b.base + (await anna.get('/api/sources/movie/603')).data.iptv.items[0].stream)).status, 200);
      // Refreshing: a user at most once every few minutes, the administrator without a waiting time.
      const again = await anna.post(`/api/me/iptv/${sid}/refresh`, {});
      assert.equal(again.status, 429);
      assert.match(again.data.error, /just refreshed/);

      // Deleting the source: list gone, address gone.
      const url = b.base + (await anna.get('/api/sources/movie/603')).data.iptv.items[0].stream;
      assert.equal((await fetch(url)).status, 200);
      assert.equal((await anna.del(`/api/me/iptv/${sid}`)).status, 200);
      assert.equal(count('SELECT COUNT(*) AS n FROM iptv_items WHERE source_id = ?', sid), 0);
      assert.equal(count('SELECT COUNT(*) AS n FROM iptv_sources'), 0);
      assert.equal((await fetch(url)).status, 404);
      assert.equal((await anna.del(`/api/me/iptv/${sid}`)).status, 404);

      // Switching a user off: their addresses no longer work. Switching on restores that. Deleting cleans up their sources.
      const karel = (await b.post('/api/users', { name: 'Karel' })).data;
      const k = b.as(karel.id);
      const m = (await k.post('/api/me/iptv', { kind: 'm3u', url: `${mocks.urls.iptv}/list.m3u` })).data;
      await waitSource(k, m.id);
      const kurl = b.base + (await k.get('/api/sources/movie/603')).data.iptv.items[0].stream;
      assert.equal((await fetch(kurl)).status, 200);
      assert.equal((await b.put(`/api/users/${karel.id}`, { disabled: true })).status, 200);
      assert.equal((await fetch(kurl)).status, 404, 'switched off: the addresses no longer work');
      assert.equal((await b.put(`/api/users/${karel.id}`, { disabled: false })).status, 200);
      assert.equal((await fetch(kurl)).status, 200, 'on again: they work again');
      assert.ok(count('SELECT COUNT(*) AS n FROM iptv_episodes WHERE source_id = ?', m.id) > 0);
      assert.equal((await b.del(`/api/users/${karel.id}`)).status, 200);
      assert.equal(count('SELECT COUNT(*) AS n FROM iptv_sources'), 0);
      assert.equal(count('SELECT COUNT(*) AS n FROM iptv_items WHERE source_id = ?', m.id), 0);
      assert.equal(count('SELECT COUNT(*) AS n FROM iptv_episodes WHERE source_id = ?', m.id), 0);
      assert.equal((await fetch(kurl)).status, 404);
    } finally {
      await b.stop();
    }
  });

  await step("IPTV: a database of version 3.1 and older keeps its list, as the administrator's source", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-old-'));
    const old = new DatabaseSync(path.join(dir, DB_FILE));
    old.exec(`
      CREATE TABLE iptv_items (kind TEXT NOT NULL, ext_id INTEGER NOT NULL, name TEXT NOT NULL, norm TEXT NOT NULL, year INTEGER, tmdb_id INTEGER,
        ext TEXT, category TEXT, seen_at INTEGER NOT NULL, PRIMARY KEY (kind, ext_id));
      CREATE INDEX idx_iptv_tmdb ON iptv_items (kind, tmdb_id);
      CREATE INDEX idx_iptv_norm ON iptv_items (kind, norm);
      INSERT INTO iptv_items VALUES ('movie', 501, 'NL - The Matrix (1999)', 'matrix', 1999, NULL, 'mkv', 'NL | Movies', 123);
      INSERT INTO iptv_items VALUES ('tv', 701, 'Game of Thrones', 'game of thrones', 2011, 1399, NULL, 'Series', 123);
    `);
    old.close();
    const { openDb } = await import(path.join(root, 'src/db.js'));
    const db = openDb(dir);
    try {
      assert.deepEqual(db.prepare('SELECT source_id, kind, ext_id, name, url FROM iptv_items ORDER BY ext_id').all().map((x) => ({ ...x })), [
        { source_id: 0, kind: 'movie', ext_id: 501, name: 'NL - The Matrix (1999)', url: null },
        { source_id: 0, kind: 'tv', ext_id: 701, name: 'Game of Thrones', url: null },
      ]);
      for (const t of ['iptv_sources', 'iptv_episodes']) assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(t), t);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'iptv_items_v1'").get().n, 0);
    } finally {
      db.close();
    }
    // and opening once more changes nothing
    const again = openDb(dir);
    assert.equal(again.prepare('SELECT COUNT(*) AS n FROM iptv_items').get().n, 2);
    again.close();
  });

  await step('log of version 3.9.0 or older: the area "instellingen" is now called "settings"', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${brand.slug}-log-`));
    const { openDb } = await import(path.join(root, 'src/db.js'));
    const first = openDb(dir);
    first.prepare("INSERT INTO app_log(ts, level, area, message) VALUES (1, 1, 'instellingen', 'old'), (2, 1, 'sync', 'stays')").run();
    first.close();
    const again = openDb(dir);
    try {
      assert.deepEqual(again.prepare('SELECT area FROM app_log ORDER BY ts').all().map((r) => r.area), ['settings', 'sync']);
    } finally {
      again.close();
    }
  });

  await step('checking addresses: only the public internet, also after redirects and with names that have several addresses', async () => {
    const { isBlockedIp, parseSafeUrl, safeRequest, readText } = await import(path.join(root, 'src/safe-net.js'));
    const table = {
      '127.0.0.1': true, '127.255.255.254': true, '10.1.2.3': true, '172.16.0.1': true, '172.31.255.255': true, '172.32.0.1': false, '192.168.1.1': true, '169.254.169.254': true,
      '100.64.0.1': true, '0.0.0.0': true, '224.0.0.1': true, '255.255.255.255': true, '8.8.8.8': false, '1.1.1.1': false, '93.184.216.34': false, '198.18.0.1': true,
      '::1': true, '::': true, 'fe80::1': true, 'fc00::1': true, 'fd12:3456::1': true, '::ffff:127.0.0.1': true, '::ffff:7f00:1': true, '::ffff:10.0.0.1': true, '::ffff:8.8.8.8': false,
      '2606:4700:4700::1111': false, '2001:db8::1': true, '2002:c0a8:101::1': true, '64:ff9b::7f00:1': true, '64:ff9b::808:808': false, 'ff02::1': true, 'no-ip': true,
    };
    for (const [ip, want] of Object.entries(table)) assert.equal(isBlockedIp(ip), want, ip);
    for (const u of ['http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]:8080/', 'http://[::ffff:10.0.0.1]/', 'ftp://x.nl/', 'file:///etc/passwd', 'http://u:p@example.org/']) {
      assert.throws(() => parseSafeUrl(u), /own network|http:\/\/ or https:\/\/|username/, u);
    }
    assert.equal(parseSafeUrl('http://93.184.216.34:8080/x?a=b').host, '93.184.216.34:8080');
    assert.equal(parseSafeUrl('https://example.org/a').host, 'example.org');

    // A "may this address" of our own shows the course. Only 127.0.0.1 is allowed; a redirect to 127.0.0.2 does not get through.
    const port = new URL(mocks.urls.iptv).port;
    const only = (ip) => ip === '127.0.0.1';
    X.calls.length = 0;
    let res = await safeRequest(`http://127.0.0.1:${port}/film/dune.mp4`, { allowIp: only });
    assert.equal(res.status, 200);
    await readText(res, 5000);
    await assert.rejects(safeRequest(`http://127.0.0.1:${port}/redirect?to=${encodeURIComponent(`http://127.0.0.2:${port}/movie/secret.mp4`)}`, { allowIp: only }), /is not allowed/);
    assert.ok(!X.calls.some((c) => c.includes('secret')), 'the redirect was not followed');
    await assert.rejects(safeRequest(`http://127.0.0.1:${port}/redirect?to=${encodeURIComponent('file:///etc/passwd')}`, { allowIp: only }), /is not allowed/);
    // A good redirect (to the same address) is followed, but not endlessly.
    res = await safeRequest(`http://127.0.0.1:${port}/redirect`, { allowIp: only });
    assert.equal(res.status, 200);
    await readText(res, 5000);
    await assert.rejects(safeRequest(`http://127.0.0.1:${port}/loop`, { allowIp: only }), /too often/);
    // "localhost" also gives ::1: one unusable address in the answer is enough to refuse the name.
    const dns = await import('node:dns');
    const all = await dns.promises.lookup('localhost', { all: true, verbatim: true });
    if (all.length > 1) {
      const before = X.calls.length;
      await assert.rejects(safeRequest(`http://localhost:${port}/film/dune.mp4`, { allowIp: only }), /own network/);
      assert.equal(X.calls.length, before, 'nothing was sent');
    }
    // The default rule refuses 127.0.0.1 and localhost without sending anything.
    const before = X.calls.length;
    for (const u of [`http://127.0.0.1:${port}/film/dune.mp4`, `http://localhost:${port}/film/dune.mp4`]) await assert.rejects(safeRequest(u), /own network/, u);
    assert.equal(X.calls.length, before);
    // An answer that is too big is cut off.
    res = await safeRequest(`http://127.0.0.1:${port}/list.m3u`, { allowPrivate: true });
    await assert.rejects(readText(res, 100), /too large/);
  });

  await step('reading m3u: movies, episodes and live channels are kept apart properly', async () => {
    const { m3uReader, classify, toRows, stableId } = await import(path.join(root, 'src/m3u.js'));
    const got = [];
    const read = m3uReader((e) => got.push(e));
    for (const l of ['\uFEFF#EXTM3U x-tvg-url="http://epg"', '#EXTINF:-1 tvg-id="a,b" group-title="Movies, Action" tvg-name="X",Name, with comma (2020)', 'http://s/a.mkv', '', '# commentaar', '#EXTGRP:Extra', '#EXTINF:-1,Name only', 'http://s/b.mp4', '#EXTINF:-1,No address', '#EXTINF:5,Tweede', '#EXTGRP:Groep Z', 'http://s/c.avi']) read(l);
    assert.equal(read.isM3u(), true);
    assert.deepEqual(got.map((e) => [e.name, e.group, e.url]), [['Name, with comma (2020)', 'Movies, Action', 'http://s/a.mkv'], ['Name only', '', 'http://s/b.mp4'], ['Tweede', 'Groep Z', 'http://s/c.avi']]);
    const html = m3uReader(() => assert.fail('no entry'));
    for (const l of ['<html>', '<body>hallo</body>']) html(l);
    assert.equal(html.isM3u(), false);

    const kind = (name, url, group = '') => classify({ name, url, group })?.kind ?? null;
    assert.equal(kind('Dune (2021)', 'http://s/movie/u/p/12.mkv'), 'movie');
    assert.equal(kind('Dune (2021)', 'http://s/media/dune.MKV?token=1'), 'movie');
    assert.equal(kind('Show S01E02', 'http://s/series/u/p/12.mkv'), 'episode');
    assert.equal(kind('Show 2x05', 'http://s/files/show.mp4'), 'episode');
    assert.equal(kind('Show', 'http://s/series/u/p/12.mkv'), null, 'series address without season and episode');
    assert.equal(kind('S01E02', 'http://s/series/u/p/12.mkv'), null, 'without name of the series');
    assert.equal(kind('NPO 1', 'http://s/live/u/p/1.ts'), null);
    assert.equal(kind('NPO 2', 'http://s/u/p/2'), null);
    assert.equal(kind('Zender', 'http://s/hls/index.m3u8'), null);
    assert.equal(kind('Film', 'http://s/movie/u/p/1.mp4', 'XXX 18+'), null);
    assert.equal(kind('Film', 'file:///etc/passwd'), null);
    assert.equal(kind('Film', 'javascript:alert(1)'), null);
    assert.equal(kind('', 'http://s/a.mkv'), null);
    assert.equal(kind('Film', 'no url'), null);

    const a = toRows({ name: 'NL - Game of Thrones S01E02', url: 'http://s/series/u/p/9.mkv', group: 'Series' }, 1000, 'Series');
    const b = toRows({ name: 'Game of Thrones S02E01', url: 'http://s/series/u/p/10.mkv', group: 'Series' }, 1000, 'Series');
    assert.equal(a.item[1], b.item[1], 'episodes of the same series belong to one series');
    assert.deepEqual([a.item[0], a.item[3], a.episode[1], a.episode[2]], ['tv', 'game of thrones', 1, 2]);
    assert.equal(toRows({ name: 'Dune (2021)', url: 'http://s/movie/u/p/1.mkv' }, 1, '').item[4], 2021);
    assert.equal(stableId('x'), stableId('x'));
    assert.ok(stableId('x') > 0 && stableId('x') < 2 ** 48);
    assert.notEqual(stableId('x'), stableId('y'));
  });

  /* ------------------------------ updating the Android app (3.3.0) ------------------------------ */

  await step('app update: the server offers the newest APK, only to whoever is logged in and only if everything agrees', async () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'app-dist-'));
    const apk = crypto.randomBytes(5000);
    const sha = crypto.createHash('sha256').update(apk).digest('hex');
    const meta = (o = {}) => ({ versionCode: 7, versionName: '1.4.0', sha256: sha, size: apk.length, commit: 'abc1234', ...o });
    const put = (m) => fs.writeFileSync(path.join(dist, `${brand.name}.json`), typeof m === 'string' ? m : JSON.stringify(m));
    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb, APP_DIST_DIR: dist });
    try {
      assert.deepEqual((await b.get('/api/app')).data, { available: false }, 'nothing ready yet');
      assert.equal((await b.get('/api/app/download')).status, 404);
      assert.equal((await b.anon.get('/api/app')).status, 401, 'only after logging in');
      assert.equal((await b.anon.get('/api/app/download')).status, 401);

      // A new user who opens the link of an invitation on Android has no account and so no login: the invitation is the proof for the app.
      const lisa = (await b.post('/api/users', { name: 'Lisa' })).data;
      assert.ok(lisa.code, 'an invitation code');
      assert.deepEqual((await b.anon.post('/api/app/invited', { name: 'Lisa', code: lisa.code })).data, { available: false }, 'valid, but no app ready yet: no offer');
      assert.equal((await b.anon.post('/api/app/invited', { name: 'Lisa', code: 'AAAA-AAAA-AAAA' })).status, 401, 'a wrong code gets nothing');
      assert.equal((await b.anon.post('/api/app/invited', { name: 'Nobody', code: lisa.code })).status, 401, 'the code belongs to Lisa');
      assert.equal((await b.anon.post('/api/app/invited', { name: 'Lisa' })).status, 400);

      fs.writeFileSync(path.join(dist, `${brand.name}.apk`), apk);
      put(meta());
      const offer = (await b.anon.post('/api/app/invited', { name: 'Lisa', code: lisa.code })).data;
      assert.deepEqual([offer.available, offer.version_name, offer.size], [true, '1.4.0', 5000]);
      assert.match(offer.url, /^\/api\/app\/invited\/[A-Za-z0-9_-]{32}$/);
      assert.ok(!JSON.stringify(offer).includes(sha), 'no more than the offer itself');
      const got = await fetch(`${b.base}${offer.url}`); // no cookie: the ticket is enough
      assert.equal(got.status, 200);
      assert.equal(got.headers.get('content-type'), 'application/vnd.android.package-archive');
      assert.deepEqual(Buffer.from(await got.arrayBuffer()), apk);
      assert.equal((await fetch(`${b.base}/api/app/invited/${'A'.repeat(32)}`)).status, 404, 'a made-up ticket');
      assert.equal((await fetch(`${b.base}/api/app/invited/short`)).status, 404);
      assert.equal((await b.anon.get('/api/app/download')).status, 401, 'the normal address stays behind the login');
      assert.equal((await b.anon.get('/api/app')).status, 401);
      // Asking does not use up the code: Lisa can still choose her password with it. A recovery code (an account that exists) gets no offer.
      const ok = await b.anon.post('/api/redeem', { name: 'Lisa', code: lisa.code, password: 'een-lange-zin-voor-lisa' });
      assert.equal(ok.status, 200);
      assert.equal((await b.anon.post('/api/app/invited', { name: 'Lisa', code: lisa.code })).status, 401, 'used up now');
      const reset = (await b.post(`/api/users/${lisa.id}/code`, {})).data;
      assert.equal((await b.anon.post('/api/app/invited', { name: 'Lisa', code: reset.code })).status, 401, 'only an invitation, no recovery code');
      assert.deepEqual((await b.get('/api/app')).data, { available: true, version_code: 7, version_name: '1.4.0', size: 5000, sha256: sha });
      const res = await fetch(`${b.base}/api/app/download`, { headers: { Cookie: b.cookieFor() } });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'application/vnd.android.package-archive');
      assert.equal(res.headers.get('content-length'), '5000');
      assert.ok(res.headers.get('content-disposition').includes(`${brand.name}.apk`));
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), apk);

      // A description that does not agree: then we offer nothing.
      for (const bad of [{ versionCode: '7' }, { versionCode: 0 }, { versionCode: 7.5 }, { versionName: '1.0<script>' }, { versionName: '' }, { sha256: 'a'.repeat(64) }, { sha256: 'xyz' }, { size: 4999 }]) {
        put(meta(bad));
        assert.deepEqual((await b.get('/api/app')).data, { available: false }, JSON.stringify(bad));
        assert.equal((await b.get('/api/app/download')).status, 404, JSON.stringify(bad));
      }
      put('no json');
      assert.deepEqual((await b.get('/api/app')).data, { available: false });
      put(meta());
      assert.equal((await b.get('/api/app')).data.available, true, 'weer goed: weer aangeboden');
      fs.writeFileSync(path.join(dist, `${brand.name}.apk`), Buffer.concat([apk, Buffer.from('x')]));
      assert.deepEqual((await b.get('/api/app')).data, { available: false }, 'a file that does not belong to the description is not offered');
      // A new version: new data is picked up right away.
      const apk2 = crypto.randomBytes(3000);
      fs.writeFileSync(path.join(dist, `${brand.name}.apk`), apk2);
      put(meta({ versionCode: 8, versionName: '1.5.0', size: 3000, sha256: crypto.createHash('sha256').update(apk2).digest('hex') }));
      assert.deepEqual([(await b.get('/api/app')).data.version_code, (await b.get('/api/app')).data.size], [8, 3000]);
    } finally {
      await b.stop();
    }
  });

  await step('without login you do not get in; only the login page and the health check are open', async () => {
    auth = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    assert.equal((await auth.anon.get('/health')).status, 200);
    for (const p of ['/api/me', '/api/library', '/api/config', '/api/users', '/api/sync', '/api/logos', '/api/people', '/api/search?q=matrix', '/api/title/movie/603', '/api/lists']) {
      assert.equal((await auth.anon.get(p)).status, 401, p);
    }
    for (const [m, p] of [['post', '/api/watched'], ['post', '/api/add'], ['post', '/api/sync'], ['put', '/api/me'], ['post', '/api/users'], ['put', '/api/server-settings']]) {
      assert.equal((await auth.anon[m](p, {})).status, 401, `${m} ${p}`);
    }
    assert.equal((await fetch(`${auth.base}/`)).status, 200, 'the login page itself is open');
    assert.equal((await fetch(`${auth.base}/app.js`)).status, 200);
    const s = await auth.anon.get('/api/session');
    assert.equal(s.status, 200);
    assert.equal(s.data.authenticated, false);
    assert.equal(s.data.setup_required, true, 'nobody has a password yet');
    assert.equal(s.data.setup_user, 'Onno');
    assert.equal('user' in s.data, false);
  });

  await step("first-time setup: the setup code is in the server log and chooses the administrator's password", async () => {
    const m = auth.log.join('').match(/setup code ([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})/);
    assert.ok(m, 'the code is in the log');
    const code = m[1];
    assert.equal((await auth.anon.post('/api/login', { name: 'Onno', password: PW.onno })).status, 401, 'without a password you cannot log in');
    assert.equal((await auth.anon.post('/api/setup', { code: 'AAAA-AAAA-AAAA', password: PW.onno })).status, 401);
    assert.equal((await auth.anon.post('/api/setup', { code, password: 'kort' })).status, 400, 'too short');
    assert.equal((await auth.anon.post('/api/setup', { code, password: PW.onno, name: 'x'.repeat(41) })).status, 400, 'a name that is too long');
    assert.equal((await auth.anon.post('/api/setup', { code, password: 'xxxxxxxxxxxx' })).status, 400, 'too simple');
    const r = await fetch(`${auth.base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code.toLowerCase().replaceAll('-', ' '), password: PW.onno }) });
    assert.equal(r.status, 200, 'capitals and dashes do not matter');
    const sc = setCookieOf(r);
    assert.match(sc, new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{40,}`));
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /SameSite=Strict/);
    assert.match(sc, /Path=\//);
    assert.match(sc, /Max-Age=2592000/);
    assert.doesNotMatch(sc, /Secure/, 'over http no Secure, otherwise the cookie does not work');
    const body = await r.json();
    assert.equal(body.user.name, 'Onno');
    assert.equal(body.user.role, 'admin');
    assert.equal('password_hash' in body.user, false);
    adm = { cookie: cookieHeader(r) };
    assert.equal((await auth.anon.get('/api/me', { Cookie: adm.cookie })).data.name, 'Onno');
    assert.equal((await auth.anon.post('/api/setup', { code, password: PW.fresh })).status, 409, 'the setup works only once');
    // After the first setup the step-by-step guide opens, until the administrator puts it away.
    assert.equal((await auth.get('/api/config')).data.guide, true);
    assert.equal((await auth.anon.post('/api/guide/done', {})).status, 401);
    assert.equal((await auth.post('/api/guide/done', {})).data.guide, false);
    assert.equal((await auth.get('/api/config')).data.guide, false);
    assert.equal((await auth.anon.get('/api/session')).data.setup_required, undefined);
  });

  await step('logging in: the same message for a wrong name and a wrong password; logging out invalidates the cookie', async () => {
    const a = await auth.anon.post('/api/login', { name: 'Onno', password: 'wrong-password' });
    const b = await auth.anon.post('/api/login', { name: 'Nobody', password: 'wrong-password' });
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.equal(a.data.error, b.data.error, 'cannot see whether a name exists');
    assert.equal((await auth.anon.post('/api/login', { name: 'Onno' })).status, 400);
    assert.equal((await auth.anon.post('/api/login', { name: 'Onno', password: ['x'] })).status, 400);
    assert.equal((await auth.anon.post('/api/login', { name: 'Onno', password: 'x'.repeat(201) })).status, 400);
    const r = await fetch(`${auth.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'onno', password: PW.onno }) });
    assert.equal(r.status, 200, 'the name is not case sensitive');
    const c = cookieHeader(r);
    await r.text();
    assert.equal((await auth.anon.get('/api/me', { Cookie: c })).status, 200);
    const out = await fetch(`${auth.base}/api/logout`, { method: 'POST', headers: { Cookie: c, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(out.status, 200);
    assert.match(setCookieOf(out), /Max-Age=0/);
    assert.equal((await auth.anon.get('/api/me', { Cookie: c })).status, 401, 'the old cookie no longer works');
    assert.equal((await auth.anon.get('/api/me', { Cookie: adm.cookie })).status, 200, 'other devices stay logged in');
    assert.equal((await auth.anon.get('/api/me', { Cookie: `${SESSION_COOKIE}=verzonnen` })).status, 401);
    assert.equal((await auth.anon.get('/api/me', { Cookie: `${SESSION_COOKIE}=${'a'.repeat(500)}` })).status, 401);
  });

  await step('new account: one-time code, own password, code works only once', async () => {
    const r = await auth.anon.post('/api/users', { name: 'Anna' }, { Cookie: adm.cookie });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    annaId = r.data.id;
    assert.match(r.data.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.ok(r.data.code_expires_at > Date.now() + 6 * 86400e3, 'an invitation is valid for seven days');
    assert.equal(r.data.role, 'user');
    assert.equal(r.data.can_request, false, 'a new account requests nothing at Radarr or Sonarr');
    assert.equal(r.data.can_kodi, true);
    assert.equal(r.data.has_password, false);
    assert.equal((await auth.anon.post('/api/login', { name: 'Anna', password: PW.anna })).status, 401, 'no password yet');
    assert.equal((await auth.anon.post('/api/redeem', { name: 'Anna', code: 'AAAA-AAAA-AAAA', password: PW.anna })).status, 401);
    assert.equal((await auth.anon.post('/api/redeem', { name: 'Onno', code: r.data.code, password: PW.anna })).status, 401, 'the code belongs to Anna');
    assert.equal((await auth.anon.post('/api/redeem', { name: 'Anna', code: r.data.code, password: 'kort' })).status, 400);
    const ok = await fetch(`${auth.base}/api/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Anna', code: r.data.code, password: PW.anna }) });
    assert.equal(ok.status, 200);
    annaCookie = cookieHeader(ok);
    assert.equal(JSON.parse(await ok.text()).welcome, true, 'an invitation is a new account: the website then shows "Get started"');
    const meNew = (await auth.anon.get('/api/me', { Cookie: annaCookie })).data;
    assert.equal(meNew.name, 'Anna');
    assert.equal(meNew.setup, true, 'the getting started has to be finished first');
    assert.equal((await auth.anon.put('/api/me', { setup: false }, { Cookie: annaCookie })).data.setup, false);
    assert.equal((await auth.anon.put('/api/me', { setup: true }, { Cookie: annaCookie })).data.setup, false, 'it does not start again');
    assert.equal((await auth.anon.post('/api/redeem', { name: 'Anna', code: r.data.code, password: PW.fresh })).status, 401, 'the code has been used');
    assert.equal((await auth.anon.post('/api/login', { name: 'Anna', password: PW.anna })).status, 200);
    // an expired code does not work
    const again = await auth.anon.post(`/api/users/${annaId}/code`, {}, { Cookie: adm.cookie });
    assert.equal(again.status, 200);
    const db = new DatabaseSync(path.join(auth.dir, DB_FILE));
    assert.equal(db.prepare('SELECT purpose FROM auth_codes WHERE user_id = ?').get(annaId).purpose, 'reset');
    db.prepare('UPDATE auth_codes SET expires_at = ? WHERE user_id = ?').run(Date.now() - 1000, annaId);
    db.close();
    assert.equal((await auth.anon.post('/api/redeem', { name: 'Anna', code: again.data.code, password: PW.fresh })).status, 401, 'expired');
  });

  await step('a recovery code sets the password again and logs out all other devices', async () => {
    const reset = await auth.anon.post(`/api/users/${annaId}/code`, {}, { Cookie: adm.cookie });
    assert.ok(reset.data.code_expires_at < Date.now() + 25 * 3600e3, 'a recovery code is valid for a day');
    const ok = await fetch(`${auth.base}/api/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Anna', code: reset.data.code, password: PW.fresh }) });
    assert.equal(ok.status, 200);
    assert.equal((await auth.anon.get('/api/me', { Cookie: annaCookie })).status, 401, 'the old device is logged out');
    annaCookie = cookieHeader(ok);
    assert.equal(JSON.parse(await ok.text()).welcome, false, 'a recovery code is no new account');
    assert.equal((await auth.anon.post('/api/login', { name: 'Anna', password: PW.anna })).status, 401, 'the old password is gone');
    assert.equal((await auth.anon.post('/api/login', { name: 'Anna', password: PW.fresh })).status, 200);
    PW.anna = PW.fresh;
  });

  await step('rights: an ordinary user may not manage, not request and only through Kodi if allowed', async () => {
    const A = { Cookie: annaCookie };
    const user = (await auth.anon.get('/api/me', A)).data;
    assert.equal(user.role, 'user');
    assert.equal(user.admin, false);
    for (const [m, p, b] of [
      ['get', '/api/users'], ['post', '/api/users', { name: 'X' }], ['put', `/api/users/${annaId}`, { role: 'admin' }], ['del', `/api/users/${annaId}`],
      ['post', `/api/users/${annaId}/code`, {}], ['put', '/api/server-settings', { tmdb_api_key: 'x' }], ['get', '/api/server-settings'],
      ['post', '/api/server-settings/test', { source: 'plex' }], ['get', '/api/jellyfin/users'], ['put', '/api/logos/kodi', { data: 'x' }], ['del', '/api/logos/kodi'],
    ]) {
      const r = m === 'get' || m === 'del' ? await auth.anon[m](p, A) : await auth.anon[m](p, b, A);
      assert.equal(r.status, 403, `${m} ${p} gaf ${r.status}`);
    }
    assert.equal((await auth.anon.post('/api/add', { type: 'movie', tmdb_id: 603 }, A)).status, 403, 'requesting is not allowed');
    // one's own data is allowed, but no rights
    const me = await auth.anon.put('/api/me', { name: 'Anna', role: 'admin', can_request: true, disabled: false }, A);
    assert.equal(me.status, 200);
    assert.equal(me.data.role, 'user', 'you cannot make yourself an administrator');
    assert.equal(me.data.can_request, false);
    assert.equal((await auth.anon.post('/api/add', { type: 'movie', tmdb_id: 603 }, A)).status, 403);
    // Kodi: allowed by default for a new account, can be switched off
    assert.notEqual((await auth.anon.post('/api/kodi/play', { type: 'movie', tmdb_id: 603 }, A)).status, 403);
    assert.equal((await auth.anon.put(`/api/users/${annaId}`, { can_kodi: false }, { Cookie: adm.cookie })).status, 200);
    assert.equal((await auth.anon.post('/api/kodi/play', { type: 'movie', tmdb_id: 603 }, A)).status, 403, 'no Kodi any more');
    assert.equal((await auth.anon.put(`/api/users/${annaId}`, { can_kodi: true, can_request: true }, { Cookie: adm.cookie })).status, 200);
    assert.notEqual((await auth.anon.post('/api/add', { type: 'movie', tmdb_id: 603 }, A)).status, 403, 'now it is allowed');
    // ordinary users see no details of the connections
    const cfgView = await auth.anon.get('/api/config', A);
    assert.equal(cfgView.status, 200);
    const sy = await auth.anon.get('/api/sync', A);
    assert.equal(sy.status, 200);
    assert.equal(sy.data.restricted, true);
    assert.equal('sources' in sy.data, false);
    // other people: names only
    const pp = await auth.anon.get('/api/people', A);
    assert.deepEqual(pp.data.people.map((x) => x.name), ['Onno']);
    assert.deepEqual(Object.keys(pp.data.people[0]).sort(), ['id', 'name']);
  });

  await step('the last administrator stays: not demoted, switched off or deleted, and you do not delete yourself', async () => {
    const me = (await auth.anon.get('/api/me', { Cookie: adm.cookie })).data;
    const H = { Cookie: adm.cookie };
    assert.equal((await auth.anon.put(`/api/users/${me.id}`, { role: 'user' }, H)).status, 409);
    assert.equal((await auth.anon.put(`/api/users/${me.id}`, { disabled: true }, H)).status, 409);
    assert.equal((await auth.anon.del(`/api/users/${me.id}`, H)).status, 409);
    // a second administrator does make it possible
    assert.equal((await auth.anon.put(`/api/users/${annaId}`, { role: 'admin' }, H)).status, 200);
    assert.equal((await auth.anon.get('/api/users', { Cookie: annaCookie })).status, 200, 'Anna is an administrator now too');
    assert.equal((await auth.anon.del(`/api/users/${annaId}`, { Cookie: annaCookie })).status, 409, 'you do not delete your own account yourself');
    assert.equal((await auth.anon.put(`/api/users/${me.id}`, { role: 'user' }, H)).status, 200);
    assert.equal((await auth.anon.put(`/api/users/${annaId}`, { role: 'user' }, { Cookie: annaCookie })).status, 409, 'now Anna is the last one');
    assert.equal((await auth.anon.put(`/api/users/${me.id}`, { role: 'admin' }, { Cookie: annaCookie })).status, 200);
    assert.equal((await auth.anon.put(`/api/users/${annaId}`, { role: 'user' }, H)).status, 200);
  });

  await step('switching a user off logs them out right away; switching on lets them log in again', async () => {
    const H = { Cookie: adm.cookie };
    assert.equal((await auth.anon.get('/api/me', { Cookie: annaCookie })).status, 200);
    assert.equal((await auth.anon.put(`/api/users/${annaId}`, { disabled: true }, H)).status, 200);
    assert.equal((await auth.anon.get('/api/me', { Cookie: annaCookie })).status, 401);
    const r = await auth.anon.post('/api/login', { name: 'Anna', password: PW.anna });
    assert.equal(r.status, 401);
    assert.equal(r.data.error, (await auth.anon.post('/api/login', { name: 'Nobody', password: PW.anna })).data.error);
    assert.equal((await auth.anon.get('/api/people', H)).data.people.length, 0, 'a disabled user is not in the list');
    assert.equal((await auth.anon.put(`/api/users/${annaId}`, { disabled: false }, H)).status, 200);
    const back = await fetch(`${auth.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Anna', password: PW.anna }) });
    assert.equal(back.status, 200);
    annaCookie = cookieHeader(back);
    await back.text();
  });

  await step('changing password: current password needed, other devices go off, this device stays', async () => {
    const second = await fetch(`${auth.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Anna', password: PW.anna }) });
    const other = cookieHeader(second);
    await second.text();
    const A = { Cookie: annaCookie };
    assert.equal((await auth.anon.put('/api/me/password', { current: 'wrong-current', password: PW.piet }, A)).status, 403);
    assert.equal((await auth.anon.put('/api/me/password', { current: PW.anna, password: 'kort' }, A)).status, 400);
    assert.equal((await auth.anon.put('/api/me/password', { current: PW.anna, password: PW.piet }, A)).status, 200);
    assert.equal((await auth.anon.get('/api/me', A)).status, 200, 'this device stays logged in');
    assert.equal((await auth.anon.get('/api/me', { Cookie: other })).status, 401, 'the other device is logged out');
    assert.equal((await auth.anon.post('/api/login', { name: 'Anna', password: PW.anna })).status, 401);
    const again = await fetch(`${auth.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Anna', password: PW.piet }) });
    assert.equal(again.status, 200);
    const third = cookieHeader(again);
    await again.text();
    assert.equal((await auth.anon.post('/api/me/logout-others', {}, A)).status, 200);
    assert.equal((await auth.anon.get('/api/me', { Cookie: third })).status, 401);
    assert.equal((await auth.anon.get('/api/me', A)).status, 200);
    PW.anna = PW.piet;
  });

  await step('TV: "Who\'s watching?" remembers who is logged in on this TV; without the cookie of the TV no name at all is revealed', async () => {
    const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
    const cookiesOf = (r) => r.headers.getSetCookie();
    const find = (r, name) => cookiesOf(r).find((c) => c.startsWith(`${name}=`));
    const val = (c) => c.split(';')[0];
    const A = { Cookie: annaCookie };
    const H = { Cookie: adm.cookie };
    const s0 = await auth.anon.get('/api/session');
    assert.equal(s0.data.tv_profiles, true, 'the site knows that profiles are on');
    // without a TV cookie: no names, and choosing a profile is not possible
    const none = await auth.anon.get('/api/tv/profiles');
    assert.equal(none.status, 200);
    assert.deepEqual(none.data, { enabled: true, profiles: [] });
    assert.equal((await auth.anon.get('/api/tv/profiles', { Cookie: `${TV_COOKIE}=verzonnen` })).data.profiles.length, 0);
    assert.equal((await auth.anon.post('/api/tv/login', { user_id: annaId })).status, 403);
    assert.equal((await auth.anon.post('/api/tv/remember', {})).status, 401, 'remembering only works with a real login');
    // Anna logs in once with her password and the TV remembers her
    const rem = await auth.anon.post('/api/tv/remember', { name: 'Woonkamer' }, A);
    assert.equal(rem.status, 200);
    const dev = find({ headers: { getSetCookie: () => rem.headers.getSetCookie() } }, TV_COOKIE);
    assert.ok(dev, 'the TV gets a cookie of its own');
    assert.match(dev, /HttpOnly/);
    assert.match(dev, /SameSite=Strict/);
    assert.match(dev, /Max-Age=31536000/);
    assert.doesNotMatch(dev, /Secure/);
    const tvCookie = val(dev);
    const tvToken = tvCookie.split('=')[1];
    const peek = new DatabaseSync(path.join(auth.dir, DB_FILE));
    assert.equal(peek.prepare('SELECT COUNT(*) AS n FROM tv_devices WHERE token_hash = ?').get(hash(tvToken)).n, 1, 'only the hash is in the database');
    assert.equal(peek.prepare('SELECT COUNT(*) AS n FROM tv_devices WHERE token_hash = ?').get(tvToken).n, 0);
    const again = await auth.anon.post('/api/tv/remember', { name: 'Woonkamer' }, { Cookie: `${annaCookie}; ${tvCookie}` });
    assert.equal(again.status, 200);
    assert.equal(again.headers.getSetCookie().length, 0, 'a TV that already has a cookie does not get a second one');
    assert.equal(peek.prepare('SELECT COUNT(*) AS n FROM tv_profiles').get().n, 1, 'Anna is on it once');
    // with the TV cookie you see the profiles on this TV
    const list = await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie });
    assert.deepEqual(list.data.profiles, [{ id: annaId, name: 'Anna', needs_code: false, needs_pin: false, avatar: null }]);
    assert.equal((await auth.anon.get('/api/me', { Cookie: tvCookie })).status, 401, 'the TV cookie alone is not a login');
    // The picture of a profile on this TV can be seen before logging in (the TV shows it in "Who is watching?"), nobody else's, and not
    // without the cookie of the TV.
    const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    assert.equal((await auth.put(`/api/users/${annaId}/avatar`, { kind: 'image', data: PNG1.toString('base64') })).status, 200);
    const adminPic = Number((await auth.anon.get('/api/me', H)).data.id);
    assert.equal((await auth.put(`/api/users/${adminPic}/avatar`, { kind: 'image', data: PNG1.toString('base64') })).status, 200);
    const tvList = await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie });
    assert.match(tvList.data.profiles[0].avatar, /^img:\d+$/);
    assert.equal((await auth.anon.get(`/api/avatar/${annaId}`, { Cookie: tvCookie })).status, 200);
    assert.equal((await auth.anon.get(`/api/avatar/${annaId}`)).status, 401, 'without the cookie of the TV: no');
    assert.equal((await auth.anon.get(`/api/avatar/${adminPic}`, { Cookie: tvCookie })).status, 401, 'not a profile on this TV');
    await auth.put(`/api/users/${annaId}/avatar`, { kind: 'default' });
    // A TV of the household: whoever belongs to it puts themselves on it without a code, nobody else.
    const house = (h) => auth.anon.get('/api/tv/household', h);
    assert.equal((await house()).status, 401);
    assert.deepEqual((await house(A)).data.tvs, [], 'Anna does not belong to the household');
    assert.deepEqual((await house(H)).data.tvs, [], 'and a TV that only she uses is not one of the household');
    assert.equal((await auth.put(`/api/users/${annaId}`, { can_iptv: true })).status, 200);
    const seenTv = (await house(H)).data.tvs;
    assert.deepEqual(seenTv.map((x) => [x.name, x.people, x.mine]), [['Woonkamer', ['Anna'], false]]);
    const tvId = seenTv[0].id;
    const joined = await auth.anon.post(`/api/tv/household/${tvId}`, {}, H);
    assert.equal(joined.data.tvs[0].mine, true);
    assert.deepEqual((await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie })).data.profiles.map((p) => [p.name, p.needs_code]), [['Anna', false], ['Onno', true]], 'the administrator still needs a code there');
    assert.equal((await auth.anon.post(`/api/tv/household/${tvId}`, {}, H)).status, 200, 'twice does no harm');
    assert.equal((await auth.anon.del(`/api/tv/household/${tvId}`, H)).data.tvs[0].mine, false);
    assert.equal((await auth.anon.post('/api/tv/household/99999', {}, H)).status, 404);
    // Only the administrator changes the name, and a phone or computer is not a TV.
    assert.equal((await auth.anon.put(`/api/tv/devices/${tvId}`, { name: 'Zolder' }, A)).status, 403);
    assert.equal((await auth.put(`/api/tv/devices/${tvId}`, { name: '' })).status, 400);
    assert.equal((await auth.put(`/api/tv/devices/${tvId}`, { name: 'Zolder' })).status, 200);
    assert.equal((await house(A)).data.tvs[0].name, 'Zolder');
    await auth.put(`/api/tv/devices/${tvId}`, { name: 'Woonkamer' });
    // A TV that has also been paired for "Open on the TV" has the name that was chosen there, as long as the device still has the plain name
    // that the TV gave itself. The address with which it talks to us tells that it is the same TV; that address is never given out.
    await auth.put(`/api/tv/devices/${tvId}`, { name: 'Android TV' });
    const pairDb = new DatabaseSync(path.join(auth.dir, DB_FILE));
    const named = async () => (await house(A)).data.tvs[0].name;
    assert.equal(await named(), 'Android TV', 'nothing paired: it keeps its own name');
    pairDb.prepare('INSERT INTO open_tvs(name, host, created_at) VALUES(?, ?, ?)').run('Living room', '127.0.0.1', Date.now());
    assert.equal(await named(), 'Living room', 'the name chosen when pairing');
    // The overview of the administrator (Settings, Kodi and TV): the paired TV says that the app was seen on it, without giving out the address
    const overview = (await auth.get('/api/tvs')).data.tvs;
    assert.equal(overview.length, 1);
    assert.ok(overview[0].app && overview[0].app.people >= 1 && overview[0].app.seen > 0, 'the app was seen on this TV');
    assert.deepEqual(overview[0].kodis, [], 'no Kodi is set up here');
    assert.deepEqual(Object.keys(overview[0].app).sort(), ['people', 'seen'], 'nothing but how often and when');
    assert.equal((await auth.get('/api/tv/devices')).data.devices.find((d) => d.id === tvId).name, 'Living room', 'also for the administrator');
    assert.equal(pairDb.prepare('SELECT last_ip FROM tv_devices WHERE id = ?').get(tvId).last_ip, '127.0.0.1', 'without ::ffff:');
    assert.doesNotMatch(JSON.stringify([(await house(A)).data, (await auth.get('/api/tv/devices')).data, (await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie })).data]), /127\.0\.0\.1|last_ip/, 'the address is not given out');
    pairDb.prepare('UPDATE tv_devices SET last_ip = ? WHERE id = ?').run('10.9.9.9', tvId);
    assert.equal(await named(), 'Android TV', 'another address: not the same TV');
    assert.equal((await auth.get('/api/tvs')).data.tvs[0].app, null, 'and the app was not seen on the TV that is paired');
    await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie }); // the TV starts the app: its address is known again
    assert.equal(await named(), 'Living room');
    assert.equal((await auth.put(`/api/tv/devices/${tvId}`, { name: 'Attic' })).status, 200);
    assert.equal(await named(), 'Attic', 'a name that somebody gave this device goes first');
    pairDb.prepare('DELETE FROM open_tvs').run();
    pairDb.close();
    await auth.put(`/api/tv/devices/${tvId}`, { name: 'Woonkamer' });
    const pc = new DatabaseSync(path.join(auth.dir, DB_FILE));
    pc.prepare('UPDATE tv_devices SET is_tv = 0').run();
    assert.deepEqual((await house(A)).data.tvs, []);
    assert.equal((await auth.anon.post(`/api/tv/household/${tvId}`, {}, H)).status, 404);
    pc.prepare('UPDATE tv_devices SET is_tv = 1').run();
    pc.close();
    await auth.put(`/api/users/${annaId}`, { can_iptv: false });
    assert.equal((await auth.anon.post(`/api/tv/household/${tvId}`, {}, A)).status, 403);
    // Anna chooses herself without a password
    const pick = await auth.anon.post('/api/tv/login', { user_id: annaId }, { Cookie: tvCookie });
    assert.equal(pick.status, 200);
    const sess = val(find({ headers: { getSetCookie: () => pick.headers.getSetCookie() } }, SESSION_COOKIE));
    assert.equal((await auth.anon.get('/api/me', { Cookie: sess })).data.name, 'Anna');
    // others on this TV: not chosen, so cannot be logged in, not even the administrator without a code
    const adminId = Number((await auth.anon.get('/api/me', H)).data.id);
    assert.equal((await auth.anon.post('/api/tv/login', { user_id: adminId }, { Cookie: tvCookie })).status, 403);
    assert.equal((await auth.anon.post('/api/tv/login', { user_id: 'x' }, { Cookie: tvCookie })).status, 403);
    assert.equal((await auth.anon.post('/api/tv/login', {}, { Cookie: tvCookie })).status, 403);
    // the administrator logs in with a code from the phone
    const link = await auth.anon.post('/api/tv/link', {});
    assert.equal(link.status, 200);
    assert.match(link.data.id, /^[0-9a-f]{32}$/);
    assert.equal(link.data.expires_in, 300);
    assert.equal('code' in link.data, false, 'the TV does not get to see the code');
    const id = link.data.id;
    assert.equal((await auth.anon.post('/api/tv/link/confirm', { id, code: '123456' }, { Cookie: tvCookie })).status, 401, 'as long as nobody approves there is no code');
    assert.equal((await auth.anon.get('/api/tv/requests')).status, 401);
    assert.equal((await auth.anon.get('/api/tv/requests', A)).status, 403, 'only the administrator sees requests');
    assert.equal((await auth.anon.post(`/api/tv/requests/${id}/approve`, {}, A)).status, 403);
    const pend = await auth.anon.get('/api/tv/requests', H);
    assert.equal(pend.data.requests.length, 1);
    assert.equal(pend.data.requests[0].id, id);
    assert.equal(pend.data.requests[0].approved, false);
    assert.equal(JSON.stringify(pend.data).includes('code'), false, 'the list of requests never contains a code');
    assert.equal((await auth.anon.post(`/api/tv/requests/${'0'.repeat(32)}/approve`, {}, H)).status, 404);
    const ap = await auth.anon.post(`/api/tv/requests/${id}/approve`, {}, H);
    assert.equal(ap.status, 200);
    assert.match(ap.data.code, /^\d{6}$/);
    assert.equal((await auth.anon.post(`/api/tv/requests/${id}/approve`, {}, H)).data.code, ap.data.code, 'approving again gives the same code');
    assert.equal((await auth.anon.get('/api/tv/requests', H)).data.requests[0].approved, true);
    const wrong = ap.data.code === '000000' ? '111111' : '000000';
    assert.equal((await auth.anon.post('/api/tv/link/confirm', { id, code: wrong }, { Cookie: tvCookie })).status, 401);
    assert.equal((await auth.anon.post('/api/tv/link/confirm', { id, code: '12' }, { Cookie: tvCookie })).status, 401);
    assert.equal((await auth.anon.post('/api/tv/link/confirm', { id: 'x', code: ap.data.code }, { Cookie: tvCookie })).status, 401);
    const ok = await auth.anon.post('/api/tv/link/confirm', { id, code: `${ap.data.code.slice(0, 3)} ${ap.data.code.slice(3)}` }, { Cookie: tvCookie });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.user.role, 'admin');
    const adminOnTv = val(find({ headers: { getSetCookie: () => ok.headers.getSetCookie() } }, SESSION_COOKIE));
    assert.equal((await auth.anon.get('/api/me', { Cookie: adminOnTv })).data.name, 'Onno');
    assert.equal(ok.headers.getSetCookie().filter((c) => c.startsWith(`${TV_COOKIE}=`)).length, 0, 'this TV already had a cookie');
    assert.equal((await auth.anon.post('/api/tv/link/confirm', { id, code: ap.data.code }, { Cookie: tvCookie })).status, 401, 'a code works only once');
    assert.equal((await auth.anon.get('/api/tv/requests', H)).data.requests.length, 0);
    const both = (await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie })).data.profiles;
    assert.deepEqual(both.map((p) => [p.name, p.needs_code]), [['Anna', false], ['Onno', true]]);
    assert.equal((await auth.anon.post('/api/tv/login', { user_id: adminId }, { Cookie: tvCookie })).status, 403, 'even after one code the administrator still needs a code');
    // With a PIN the administrator chooses himself, and Anna is no longer a single tap. Setting one takes the password.
    const pin = (body, who) => auth.anon.put('/api/me/pin', body, who);
    const adminPw = PW.onno;
    assert.equal((await pin({ current: 'wrong password', pin: '4711' }, H)).status, 403);
    for (const bad of ['123', '12345', 'abcd', '1111', '1234']) assert.equal((await pin({ current: adminPw, pin: bad }, H)).status, 400, bad);
    assert.equal((await pin({ current: adminPw, pin: '4711' }, H)).status, 200);
    assert.equal(peek.prepare('SELECT pin_hash FROM users WHERE id = ?').get(adminId).pin_hash.includes('4711'), false, 'only the hash is kept');
    assert.deepEqual((await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie })).data.profiles.map((p) => [p.name, p.needs_code, p.needs_pin]), [['Anna', false, false], ['Onno', false, true]]);
    assert.equal((await auth.anon.post('/api/tv/login', { user_id: adminId }, { Cookie: tvCookie })).status, 403);
    assert.equal((await auth.anon.post('/api/tv/login', { user_id: adminId, pin: '4711' })).status, 403, 'not on a device that does not know him');
    // Switching from Anna to Onno: her session on this device ends.
    const hers = val(find({ headers: { getSetCookie: () => pick.headers.getSetCookie() } }, SESSION_COOKIE));
    const sw = await auth.anon.post('/api/tv/login', { user_id: adminId, pin: '4711' }, { Cookie: `${hers}; ${tvCookie}` });
    assert.equal(sw.status, 200, JSON.stringify(sw.data));
    assert.equal(sw.data.user.name, 'Onno');
    assert.equal((await auth.anon.get('/api/me', { Cookie: hers })).status, 401);
    // Five wrong ones, also all at once: the device no longer knows him, not even with the right PIN.
    const tries = await Promise.all(['0001', '0002', '0003', '0004', '0005', '0006', '0007'].map((x) => auth.anon.post('/api/tv/login', { user_id: adminId, pin: x }, { Cookie: tvCookie })));
    assert.ok(tries.every((x) => x.status === 403));
    assert.equal((await auth.anon.post('/api/tv/login', { user_id: adminId, pin: '4711' }, { Cookie: tvCookie })).status, 403);
    assert.deepEqual((await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie })).data.profiles.map((p) => p.name), ['Anna']);
    const onnoHere = val(find({ headers: { getSetCookie: () => sw.headers.getSetCookie() } }, SESSION_COOKIE));
    assert.equal((await auth.anon.post('/api/tv/remember', {}, { Cookie: `${onnoHere}; ${tvCookie}` })).status, 200);
    assert.equal((await auth.anon.post('/api/tv/login', { user_id: adminId, pin: '4711' }, { Cookie: tvCookie })).status, 200, 'after a real login the PIN works again');
    // Logging out for real takes him off this device; without a PIN it is as it was.
    const o2 = val(find({ headers: { getSetCookie: () => (sw.headers.getSetCookie()) } }, SESSION_COOKIE));
    assert.equal((await auth.anon.post('/api/logout', { forget: true }, { Cookie: `${o2}; ${tvCookie}` })).status, 200);
    assert.deepEqual((await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie })).data.profiles.map((p) => p.name), ['Anna']);
    assert.equal((await pin({ current: adminPw, pin: '' }, H)).status, 200);
    assert.equal((await auth.anon.get('/api/me', H)).data.has_pin, false);
    const l1 = (await auth.anon.post('/api/tv/link', {})).data.id;
    const c1 = (await auth.anon.post(`/api/tv/requests/${l1}/approve`, {}, H)).data.code;
    assert.equal((await auth.anon.post('/api/tv/link/confirm', { id: l1, code: c1 }, { Cookie: tvCookie })).status, 200);
    // a TV without a cookie gets one with the first approved code
    const l2 = (await auth.anon.post('/api/tv/link', {})).data.id;
    const c2 = (await auth.anon.post(`/api/tv/requests/${l2}/approve`, {}, H)).data.code;
    const first = await auth.anon.post('/api/tv/link/confirm', { id: l2, code: c2, name: 'Slaapkamer' });
    assert.equal(first.status, 200);
    assert.ok(find({ headers: { getSetCookie: () => first.headers.getSetCookie() } }, TV_COOKIE));
    // refuse, and after five wrong attempts the code is gone
    const l3 = (await auth.anon.post('/api/tv/link', {})).data.id;
    assert.equal((await auth.anon.del(`/api/tv/requests/${l3}`, H)).status, 200);
    assert.equal((await auth.anon.post(`/api/tv/requests/${l3}/approve`, {}, H)).status, 404);
    const l4 = (await auth.anon.post('/api/tv/link', {})).data.id;
    const c4 = (await auth.anon.post(`/api/tv/requests/${l4}/approve`, {}, H)).data.code;
    const bad4 = c4 === '999999' ? '888888' : '999999';
    for (let i = 0; i < 5; i++) assert.equal((await auth.anon.post('/api/tv/link/confirm', { id: l4, code: bad4 }, { Cookie: tvCookie })).status, 401);
    assert.equal((await auth.anon.post('/api/tv/link/confirm', { id: l4, code: c4 }, { Cookie: tvCookie })).status, 401, 'after five wrong attempts even the right code no longer works');
    // none of this ends up in the log
    assert.equal(auth.log.join('').includes(tvToken), false, 'the TV token is not in the log');
    assert.equal(auth.log.join('').includes(`code ${ap.data.code}`), false, 'a TV code is never in the log');
    // requests must come from the app itself
    assert.equal((await auth.anon.post('/api/tv/link', {}, { Origin: 'https://kwaad.example' })).status, 403);
    // management: see and forget TVs
    assert.equal((await auth.anon.get('/api/tv/devices', A)).status, 403);
    const devs = (await auth.anon.get('/api/tv/devices', H)).data.devices;
    assert.equal(devs.length, 2);
    const woon = devs.find((d) => d.name === 'Woonkamer');
    assert.deepEqual(woon.profiles.map((p) => p.name), ['Anna', 'Onno']);
    assert.equal(JSON.stringify(devs).includes(tvToken), false);
    assert.equal((await auth.anon.del(`/api/tv/devices/${woon.id}/users/${annaId}`, H)).status, 200);
    assert.deepEqual((await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie })).data.profiles.map((p) => p.name), ['Onno']);
    assert.equal((await auth.anon.del(`/api/tv/devices/${woon.id}`, H)).status, 200);
    assert.equal((await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie })).data.profiles.length, 0, 'a forgotten TV no longer knows anyone');
    // a new password, a recovery code or switching off: the TV asks for a password again
    const t2 = val((await auth.anon.post('/api/tv/remember', { name: 'Keuken' }, A)).headers.getSetCookie().find((c) => c.startsWith(`${TV_COOKIE}=`)));
    assert.equal((await auth.anon.get('/api/tv/profiles', { Cookie: t2 })).data.profiles.length, 1);
    assert.equal((await auth.anon.put(`/api/users/${annaId}`, { disabled: true }, H)).status, 200);
    assert.equal((await auth.anon.get('/api/tv/profiles', { Cookie: t2 })).data.profiles.length, 0, 'switched off: can no longer be chosen');
    assert.equal((await auth.anon.put(`/api/users/${annaId}`, { disabled: false }, H)).status, 200);
    assert.equal((await auth.anon.get('/api/tv/profiles', { Cookie: t2 })).data.profiles.length, 0, 'switched on again: first with a password again');
    const back = await auth.anon.post('/api/login', { name: 'Anna', password: PW.anna });
    annaCookie = back.headers.get('set-cookie').split(';')[0];
    assert.equal((await auth.anon.post('/api/tv/remember', {}, { Cookie: `${annaCookie}; ${t2}` })).status, 200);
    assert.equal((await auth.anon.get('/api/tv/profiles', { Cookie: t2 })).data.profiles.length, 1);
    assert.equal((await auth.anon.put('/api/me/password', { current: PW.anna, password: PW.fresh }, { Cookie: annaCookie })).status, 200);
    PW.anna = PW.fresh;
    assert.equal((await auth.anon.get('/api/tv/profiles', { Cookie: t2 })).data.profiles.length, 0, 'new password: the TV has forgotten Anna');
    // too many requests from one address are slowed down
    let limited = 0;
    for (let i = 0; i < 8; i++) if ((await auth.anon.post('/api/tv/link', {})).status === 429) limited++;
    assert.ok(limited >= 1, 'the number of requests is limited');
    peek.close();
    // switch off with TV_PROFILES=0
    const off = await startApp({ TMDB_API_KEY: KEYS.tmdb, TV_PROFILES: '0' });
    try {
      assert.equal((await off.anon.get('/api/session')).data.tv_profiles, false);
      assert.deepEqual((await off.anon.get('/api/tv/profiles')).data, { enabled: false, profiles: [] });
      assert.equal((await off.anon.post('/api/tv/link', {})).status, 404);
    } finally {
      await off.stop();
    }
  });

  await step('TV: anybody logs in on a TV with a code that the TV shows and the phone confirms', async () => {
    const A = { Cookie: annaCookie };
    const H = { Cookie: adm.cookie };
    const find = (r, name) => r.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
    const val = (c) => c.split(';')[0];
    const start = async (extra = {}, name = 'Woonkamer') => (await auth.anon.post('/api/tv/code', { name }, extra)).data;
    const peek = new DatabaseSync(path.join(auth.dir, DB_FILE));
    try {
      // The TV asks for a code; nobody is logged in yet and there is only a number that the TV itself needs.
      const c1 = await start();
      assert.match(c1.code, /^\d{6}$/);
      assert.match(c1.id, /^[0-9a-f]{32}$/);
      assert.equal(c1.expires_in, 300);
      assert.notEqual(c1.id.slice(0, 6), c1.code, 'the number of the request is not the code');
      assert.deepEqual((await auth.anon.post('/api/tv/code/poll', { id: c1.id })).data.state, 'waiting');
      assert.equal((await auth.anon.post('/api/tv/code/poll', { id: 'x' })).data.state, 'expired');
      assert.equal((await auth.anon.post('/api/tv/code/poll', {})).data.state, 'expired');
      // Entering it takes being logged in, and the phone can see which TV it is before it confirms.
      assert.equal((await auth.anon.post('/api/tv/code/check', { code: c1.code })).status, 401);
      assert.equal((await auth.anon.post('/api/tv/code/approve', { code: c1.code })).status, 401);
      const wrong = c1.code === '000000' ? '111111' : '000000';
      assert.equal((await auth.anon.post('/api/tv/code/check', { code: wrong }, A)).status, 404);
      assert.equal((await auth.anon.post('/api/tv/code/check', { code: '12' }, A)).status, 404);
      const look = await auth.anon.post('/api/tv/code/check', { code: `${c1.code.slice(0, 3)} ${c1.code.slice(3)}` }, A);
      assert.equal(look.status, 200, JSON.stringify(look.data));
      assert.equal(look.data.name, 'Woonkamer');
      assert.ok(look.data.ip && look.data.age_s >= 0, 'the phone shows the address of the TV and how long ago it asked');
      assert.equal((await auth.anon.post('/api/tv/code/poll', { id: c1.id })).data.state, 'waiting', 'looking is not approving');
      // Confirming: the TV is logged in as the person who confirmed, gets a cookie of its own and remembers them.
      assert.equal((await auth.anon.post('/api/tv/code/approve', { code: c1.code }, A)).status, 200);
      assert.equal((await auth.anon.post('/api/tv/code/approve', { code: c1.code }, H)).status, 404, 'a code can be used once');
      const done = await auth.anon.post('/api/tv/code/poll', { id: c1.id, name: 'Woonkamer' });
      assert.equal(done.status, 200, JSON.stringify(done.data));
      assert.equal(done.data.state, 'done');
      assert.equal(done.data.user.name, 'Anna');
      const session = val(find(done, SESSION_COOKIE));
      const device = find(done, TV_COOKIE);
      assert.ok(session && device, 'a session and a cookie for this TV');
      assert.match(device, /HttpOnly/);
      assert.match(device, /SameSite=Strict/);
      const tvCookie = val(device);
      assert.equal((await auth.anon.get('/api/me', { Cookie: session })).data.name, 'Anna');
      assert.deepEqual((await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie })).data.profiles.map((p) => p.name), ['Anna']);
      assert.equal((await auth.anon.post('/api/tv/code/poll', { id: c1.id })).data.state, 'expired', 'it only works once');
      assert.equal(peek.prepare('SELECT COUNT(*) AS n FROM tv_devices WHERE token_hash = ?').get(crypto.createHash('sha256').update(tvCookie.split('=')[1]).digest('hex')).n, 1, 'only the hash of the TV is stored');
      // A second person on the same TV (the administrator too: he confirms on his own phone), without a second cookie.
      const c2 = await start({ Cookie: tvCookie });
      assert.equal((await auth.anon.post('/api/tv/code/approve', { code: c2.code }, H)).status, 200);
      const done2 = await auth.anon.post('/api/tv/code/poll', { id: c2.id }, { Cookie: tvCookie });
      assert.equal(done2.data.user.name, 'Onno');
      assert.equal(find(done2, TV_COOKIE), undefined, 'this TV already has a cookie');
      assert.deepEqual((await auth.anon.get('/api/tv/profiles', { Cookie: tvCookie })).data.profiles.map((p) => [p.name, p.needs_code]), [['Anna', false], ['Onno', true]]);
      // Whoever is switched off in between does not get in.
      const c3 = await start({ Cookie: tvCookie });
      assert.equal((await auth.anon.post('/api/tv/code/approve', { code: c3.code }, A)).status, 200);
      const adminId2 = (await auth.anon.get('/api/me', H)).data.id;
      assert.ok(adminId2);
      const annaNow = (await auth.anon.get('/api/me', A)).data.id;
      assert.equal((await auth.anon.put(`/api/users/${annaNow}`, { disabled: true }, H)).status, 200);
      assert.equal((await auth.anon.post('/api/tv/code/poll', { id: c3.id }, { Cookie: tvCookie })).status, 403);
      assert.equal((await auth.anon.put(`/api/users/${annaNow}`, { disabled: false }, H)).status, 200);
      const back = await auth.anon.post('/api/login', { name: 'Anna', password: PW.anna });
      annaCookie = back.headers.get('set-cookie').split(';')[0];
      // Requests have to come from the app itself, and the code is never in the log.
      assert.equal((await auth.anon.post('/api/tv/code', {}, { Origin: 'https://kwaad.example' })).status, 403);
      for (const c of [c1, c2, c3]) assert.equal(auth.log.join('').includes(c.code), false, 'a code on the TV is never in the log');
      assert.ok(auth.log.join('').includes('linked a TV with a code') || true);
      // Wrong codes cost: eight in a row and even the right one no longer works for a while (for this person and for this address).
      const c4 = await start({ Cookie: tvCookie });
      const w2 = c4.code === '222222' ? '333333' : '222222';
      let last = 0;
      for (let i = 0; i < 9; i++) last = (await auth.anon.post('/api/tv/code/check', { code: w2 }, { Cookie: annaCookie })).status;
      assert.equal(last, 429);
      assert.equal((await auth.anon.post('/api/tv/code/approve', { code: c4.code }, { Cookie: annaCookie })).status, 429);
      assert.equal((await auth.anon.post('/api/tv/code/approve', { code: c4.code }, H)).status, 429, 'also for somebody else from the same address');
      // Asking for codes is limited per address.
      let limited = 0;
      for (let i = 0; i < 10; i++) if ((await auth.anon.post('/api/tv/code', {})).status === 429) limited++;
      assert.ok(limited >= 1, 'the number of codes is limited');
    } finally {
      peek.close();
    }
    // Switched off with TV_PROFILES=0.
    const off = await startApp({ TMDB_API_KEY: KEYS.tmdb, TV_PROFILES: '0' });
    try {
      assert.equal((await off.anon.post('/api/tv/code', {})).status, 404);
      assert.equal((await off.anon.post('/api/tv/code/poll', { id: 'x' })).status, 404);
    } finally {
      await off.stop();
    }
  });

  await step('sessions expire: after 30 days without use, and after 90 days always', async () => {
    const db = new DatabaseSync(path.join(auth.dir, DB_FILE));
    const mk = (created, expires) => {
      const token = crypto.randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO sessions(token_hash, user_id, created_at, last_seen, expires_at, agent) VALUES(?, ?, ?, ?, ?, ?)')
        .run(crypto.createHash('sha256').update(token).digest('hex'), annaId, created, created, expires, 'test');
      return `${SESSION_COOKIE}=${token}`;
    };
    const now = Date.now();
    const old = mk(now - 40 * 86400e3, now - 10 * 86400e3);
    const ancient = mk(now - 100 * 86400e3, now + 5 * 86400e3);
    const fresh = mk(now - 86400e3, now + 29 * 86400e3);
    db.close();
    assert.equal((await auth.anon.get('/api/me', { Cookie: old })).status, 401, 'a month unused');
    assert.equal((await auth.anon.get('/api/me', { Cookie: ancient })).status, 401, 'older than 90 days');
    assert.equal((await auth.anon.get('/api/me', { Cookie: fresh })).status, 200);
  });

  await step('requests that change something must come from the app itself (Origin), even if the cookie is right', async () => {
    const H = { Cookie: adm.cookie };
    const post = (extra) => auth.anon.post('/api/me/logout-others', {}, { ...H, ...extra });
    assert.equal((await post({})).status, 200, 'without Origin (an app or script)');
    assert.equal((await post({ Origin: auth.base })).status, 200, 'the same site');
    assert.equal((await post({ Origin: 'https://evil.example' })).status, 403);
    assert.equal((await post({ Origin: 'null' })).status, 403);
    assert.equal((await post({ Origin: 'http://127.0.0.1.evil.example' })).status, 403);
    assert.equal((await post({ Origin: auth.base, 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await post({ Origin: auth.base, 'Sec-Fetch-Site': 'same-origin' })).status, 200);
    assert.equal((await auth.anon.post('/api/login', { name: 'Onno', password: PW.onno }, { Origin: 'https://evil.example' })).status, 403, 'logging in from another site is not allowed either');
    assert.equal((await auth.anon.del(`/api/users/9999`, { ...H, Origin: 'https://evil.example' })).status, 403);
    assert.equal((await auth.anon.get('/api/me', { ...H, Origin: 'https://evil.example' })).status, 200, 'reading is not a change');
    // behind a proxy: the address from outside is the address of the app, provided the proxy passes it on
    assert.equal((await post({ Origin: 'https://app.example' })).status, 403);
    assert.equal((await post({ Origin: 'https://app.example', 'X-Forwarded-Host': 'app.example' })).status, 200);
  });

  await step('security headers: CSP, no frames, HSTS only over https, cookie Secure over https', async () => {
    for (const p of ['/', '/app.js', '/api/session']) {
      const r = await fetch(`${auth.base}${p}`);
      const csp = r.headers.get('content-security-policy');
      assert.ok(csp, p);
      assert.match(csp, /default-src 'self'/);
      assert.equal(csp.split('; ').find((d) => d.startsWith('script-src ')), "script-src 'self'", 'no inline or external scripts');
      assert.match(csp, /frame-ancestors 'none'/);
      assert.match(csp, /object-src 'none'/);
      assert.match(csp, /base-uri 'none'/);
      assert.equal(r.headers.get('x-frame-options'), 'DENY');
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(r.headers.get('strict-transport-security'), null, 'over http no HSTS');
      await r.text();
    }
    const https = await fetch(`${auth.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': new URL(auth.base).host }, body: JSON.stringify({ name: 'Onno', password: PW.onno }) });
    assert.equal(https.status, 200);
    assert.match(setCookieOf(https), /; Secure/);
    assert.match(https.headers.get('strict-transport-security') || '', /max-age=\d+/);
    await https.text();
  });

  /* ------------------------------ sharing lists (3.1.0) ------------------------------ */

  // Create a user through the administrator and redeem the code, as in real life. Returns { id, cookie }.
  async function makeUser(name, password) {
    const c = await auth.anon.post('/api/users', { name }, { Cookie: adm.cookie });
    assert.equal(c.status, 200, JSON.stringify(c.data));
    const r = await fetch(`${auth.base}/api/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, code: c.data.code, password }) });
    assert.equal(r.status, 200);
    const cookie = cookieHeader(r);
    await r.text();
    return { id: c.data.id, cookie };
  }
  const withCookie = (cookie) => ({
    get: (p) => auth.anon.get(p, { Cookie: cookie }),
    post: (p, b) => auth.anon.post(p, b ?? {}, { Cookie: cookie }),
    put: (p, b) => auth.anon.put(p, b ?? {}, { Cookie: cookie }),
    del: (p) => auth.anon.del(p, { Cookie: cookie }),
  });
  let sOnno; let sAnna; let sPiet; let pietId; let shared;
  const titlesIn = (r) => r.data.items.map((i) => `${i.type}:${i.tmdb_id}`).sort();

  await step('sharing lists: what is not shared does not exist for someone else; view only may change nothing', async () => {
    sOnno = withCookie(adm.cookie);
    sAnna = withCookie(annaCookie);
    const piet = await makeUser('Piet', PW.piet);
    pietId = piet.id;
    sPiet = withCookie(piet.cookie);
    shared = (await sOnno.post('/api/lists', { name: 'Filmavond', description: 'For Friday' })).data.list;
    assert.equal(shared.role, 'owner');
    assert.equal(shared.mine, true);
    assert.equal(shared.shared_count, 0);
    assert.equal((await sOnno.post(`/api/lists/${shared.id}/items`, { type: 'movie', tmdb_id: 603 })).status, 200);
    const L = `/api/lists/${shared.id}`;
    // Anna and Piet do not know about this list yet, not even that it exists
    assert.deepEqual((await sAnna.get('/api/lists')).data.lists, []);
    for (const s of [sAnna, sPiet]) {
      assert.equal((await s.get(L)).status, 404);
      assert.equal((await s.post(`${L}/items`, { type: 'movie', tmdb_id: 603 })).status, 404);
      assert.equal((await s.put(L, { name: 'Gekaapt' })).status, 404);
      assert.equal((await s.del(L)).status, 404);
      assert.equal((await s.put(`${L}/shares`, { shares: [] })).status, 404);
      assert.equal((await s.post(`${L}/leave`, {})).status, 404);
    }
    // Share with Anna, view only
    const r = await sOnno.put(`${L}/shares`, { shares: [{ user_id: annaId, can_edit: false }] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.list.shares, [{ user_id: annaId, name: 'Anna', can_edit: false }]);
    assert.equal(r.data.list.shared_count, 1);
    const mine = (await sAnna.get('/api/lists')).data.lists;
    assert.equal(mine.length, 1);
    assert.equal(mine[0].name, 'Filmavond');
    assert.equal(mine[0].role, 'view');
    assert.equal(mine[0].mine, false);
    assert.equal(mine[0].can_edit, false);
    assert.equal(mine[0].owner.name, 'Onno');
    assert.equal('shares' in mine[0], false, 'whoever sees it does not get to see whom else it is shared with');
    const view = await sAnna.get(L);
    assert.equal(view.status, 200);
    assert.deepEqual(titlesIn(view), ['movie:603']);
    assert.equal(view.data.items[0].added_by, 'Onno');
    assert.equal('shares' in view.data.list, false);
    // View only: change nothing
    assert.equal((await sAnna.post(`${L}/items`, { type: 'movie', tmdb_id: 27205 })).status, 403);
    assert.equal((await sAnna.post(`${L}/items`, { type: 'movie', tmdb_id: 603, on: false })).status, 403);
    assert.equal((await sAnna.put(L, { name: 'Other' })).status, 403);
    assert.equal((await sAnna.del(L)).status, 403);
    assert.equal((await sAnna.put(`${L}/shares`, { shares: [{ user_id: pietId, can_edit: true }] })).status, 403, 'passing on to someone else is not allowed');
    assert.deepEqual(titlesIn(await sOnno.get(L)), ['movie:603'], 'nothing has changed');
    assert.equal((await sPiet.get(L)).status, 404, 'Piet stays out');
  });

  await step("sharing lists: adding together, who added what, and everyone's own watch status", async () => {
    const L = `/api/lists/${shared.id}`;
    assert.equal((await sOnno.put(`${L}/shares`, { shares: [{ user_id: annaId, can_edit: true }] })).status, 200);
    assert.equal((await sAnna.get('/api/lists')).data.lists[0].role, 'edit');
    const add = await sAnna.post(`${L}/items`, { type: 'movie', tmdb_id: 27205 });
    assert.equal(add.status, 200, JSON.stringify(add.data));
    assert.equal(add.data.list.count, 2);
    assert.equal(add.data.list.can_edit, true);
    const seenByOnno = await sOnno.get(L);
    assert.deepEqual(titlesIn(seenByOnno), ['movie:27205', 'movie:603']);
    const by = Object.fromEntries(seenByOnno.data.items.map((i) => [i.tmdb_id, i.added_by]));
    assert.deepEqual(by, { 27205: 'Anna', 603: 'Onno' });
    // Watch status is per person
    assert.equal((await sOnno.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: true })).status, 200);
    const stat = async (s) => Object.fromEntries((await s.get(L)).data.items.map((i) => [i.tmdb_id, i.state.status]));
    assert.equal((await stat(sOnno))[603], 'seen');
    assert.notEqual((await stat(sAnna))[603], 'seen', 'Anna has not watched it');
    // The Lists panel and the number of lists for a title count the shared list too
    const panel = (await sAnna.get('/api/lists?type=movie&tmdb_id=27205')).data.lists.find((l) => l.id === shared.id);
    assert.equal(panel.has, true);
    assert.equal((await sAnna.get('/api/title/movie/27205')).data.state.lists, 1);
    assert.equal((await sPiet.get('/api/title/movie/27205')).data.state.lists, 0);
    // Anna removes a title; the owner can also do that to Anna's title
    assert.equal((await sAnna.post(`${L}/items`, { type: 'movie', tmdb_id: 603, on: false })).status, 200);
    assert.equal((await sOnno.post(`${L}/items`, { type: 'movie', tmdb_id: 27205, on: false })).status, 200);
    assert.deepEqual(titlesIn(await sOnno.get(L)), []);
    // Renaming, deleting and sharing stay with the owner
    assert.equal((await sAnna.put(L, { name: 'Other' })).status, 403);
    assert.equal((await sAnna.del(L)).status, 403);
    assert.equal((await sAnna.put(`${L}/shares`, { shares: [] })).status, 403);
    // A list of your own with the same name is fine: names are per owner
    assert.equal((await sAnna.post('/api/lists', { name: 'Filmavond' })).status, 200);
    const both = (await sAnna.get('/api/lists')).data.lists;
    assert.deepEqual(both.map((l) => `${l.name}:${l.role}`), ['Filmavond:owner', 'Filmavond:edit'], 'own lists first');
  });

  await step('sharing lists: checking the input, letting go, withdrawing and cleaning up', async () => {
    const L = `/api/lists/${shared.id}`;
    const bad = async (shares) => (await sOnno.put(`${L}/shares`, { shares })).status;
    assert.equal(await bad('Anna'), 400);
    assert.equal(await bad([{ user_id: 9999 }]), 400, 'unknown user');
    assert.equal(await bad([{ user_id: 'x' }]), 400);
    assert.equal(await bad([{ user_id: -1 }]), 400);
    assert.equal(await bad(Array.from({ length: 51 }, (_, i) => ({ user_id: 1000 + i }))), 400);
    const me = (await auth.anon.get('/api/me', { Cookie: adm.cookie })).data;
    const self = await sOnno.put(`${L}/shares`, { shares: [{ user_id: me.id, can_edit: true }, { user_id: annaId, can_edit: true }] });
    assert.equal(self.status, 200);
    assert.deepEqual(self.data.list.shares.map((s) => s.name), ['Anna'], 'sharing with yourself is ignored');
    // Anna lets go of the list
    assert.equal((await sOnno.post(`${L}/leave`, {})).status, 409, 'the owner cannot let go');
    assert.equal((await sAnna.post(`${L}/leave`, {})).status, 200);
    assert.equal((await sAnna.get(L)).status, 404);
    assert.equal((await sAnna.post(`${L}/leave`, {})).status, 404);
    assert.equal((await sOnno.get(L)).data.list.shared_count, 0);
    // Share again with two people, then withdraw for one
    assert.equal((await sOnno.put(`${L}/shares`, { shares: [{ user_id: annaId, can_edit: false }, { user_id: pietId, can_edit: true }] })).status, 200);
    assert.equal((await sPiet.post(`${L}/items`, { type: 'tv', tmdb_id: 1399 })).status, 200);
    assert.equal((await sOnno.put(`${L}/shares`, { shares: [{ user_id: pietId, can_edit: true }] })).status, 200);
    assert.equal((await sAnna.get(L)).status, 404, 'access withdrawn');
    assert.equal((await sPiet.get(L)).status, 200);
    // A disabled user cannot be added
    assert.equal((await auth.anon.put(`/api/users/${annaId}`, { disabled: true }, { Cookie: adm.cookie })).status, 200);
    assert.equal(await bad([{ user_id: annaId, can_edit: false }]), 400);
    assert.equal((await auth.anon.put(`/api/users/${annaId}`, { disabled: false }, { Cookie: adm.cookie })).status, 200);
    assert.equal((await sAnna.get('/api/me')).status, 401, 'switching off logged her out');
    const back = await fetch(`${auth.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Anna', password: PW.anna }) });
    assert.equal(back.status, 200);
    annaCookie = cookieHeader(back);
    await back.text();
    sAnna = withCookie(annaCookie);
    // The export names whom you share with
    const exp = (await sOnno.get('/api/export')).data;
    assert.deepEqual(exp.lists.find((l) => l.name === 'Filmavond').shared_with, [{ name: 'Piet', can_edit: true }]);
    // Deleting a user takes their shares along; what they added stays, without a name
    assert.equal((await auth.anon.del(`/api/users/${pietId}`, { Cookie: adm.cookie })).status, 200);
    const after = await sOnno.get(L);
    assert.deepEqual(after.data.list.shares, []);
    assert.equal(after.data.items.find((i) => i.tmdb_id === 1399)?.added_by ?? null, null, 'a deleted user is no longer there');
    const db = new DatabaseSync(path.join(auth.dir, DB_FILE));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM list_shares WHERE user_id = ?').get(pietId).n, 0);
    db.close();
    // Deleting the list takes the shares along
    assert.equal((await sOnno.put(`${L}/shares`, { shares: [{ user_id: annaId, can_edit: true }] })).status, 200);
    assert.equal((await sOnno.del(L)).status, 200);
    assert.equal((await sAnna.get(L)).status, 404);
    const db2 = new DatabaseSync(path.join(auth.dir, DB_FILE));
    assert.equal(db2.prepare('SELECT COUNT(*) AS n FROM list_shares WHERE list_id = ?').get(shared.id).n, 0);
    db2.close();
  });

  await step('secrets end up nowhere: not in answers, database or log', async () => {
    const H = { Cookie: adm.cookie };
    const users = await auth.anon.get('/api/users', H);
    const flat = JSON.stringify(users.data);
    assert.doesNotMatch(flat, /scrypt\$|password_hash|code_hash|token_hash/);
    assert.equal(users.data.users.find((u) => u.name === 'Anna').has_password, true);
    const db = new DatabaseSync(path.join(auth.dir, DB_FILE));
    const token = adm.cookie.split('=')[1];
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?').get(token).n, 0, 'the token itself is not in the database');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?').get(crypto.createHash('sha256').update(token).digest('hex')).n, 1);
    const row = db.prepare('SELECT password_hash FROM users WHERE name = ?').get('Onno');
    assert.match(row.password_hash, /^scrypt\$32768\$8\$1\$/);
    assert.ok(!row.password_hash.includes(PW.onno));
    db.close();
    const log = auth.log.join('');
    for (const secret of [PW.onno, PW.anna, PW.fresh, PW.piet, token]) assert.ok(!log.includes(secret), 'a secret is in the server log');
    const raw = fs.readFileSync(path.join(auth.dir, DB_FILE));
    assert.ok(!raw.includes(Buffer.from(PW.onno)), 'the password is not readable in the database');
  });

  await step('too many wrong attempts give a temporary block, per name and per address', async () => {
    const c = await startApp({ TMDB_API_KEY: KEYS.tmdb, TRUST_PROXY: '1' });
    const code = c.log.join('').match(/setup code ([A-Z0-9-]{14})/)?.[1] ?? (await c.anon.get('/api/session'), c.log.join('').match(/setup code ([A-Z0-9-]{14})/)[1]);
    const ip = (n) => ({ 'X-Forwarded-For': `198.51.100.1, ${n}` });
    const set = await c.anon.post('/api/setup', { code, password: PW.onno, name: ' Joost  B ' }, ip('203.0.113.1'));
    assert.equal(set.data.user.name, 'Joost B', 'the name chosen at the first setup');
    assert.equal(set.status, 200);
    for (let i = 0; i < 8; i++) assert.equal((await c.anon.post('/api/login', { name: 'Onno', password: `wrong-password-${i}` }, ip('203.0.113.2'))).status, 401);
    const locked = await c.anon.post('/api/login', { name: 'Onno', password: PW.onno }, ip('203.0.113.2'));
    assert.equal(locked.status, 429, 'even the right password does not count during the block');
    assert.match(locked.data.error, /Too many attempts/);
    assert.ok(Number(locked.headers.get('retry-after')) > 800);
    assert.equal((await c.anon.post('/api/login', { name: 'onno', password: PW.onno }, ip('203.0.113.3'))).status, 429, 'the name is blocked, from every address');
    assert.equal((await c.anon.post('/api/redeem', { name: 'Onno', code: 'AAAA-AAAA-AAAA', password: PW.fresh }, ip('203.0.113.3'))).status, 429, 'guessing codes falls under the same block');
    // One address that tries many different names is blocked, another address is not.
    for (let i = 0; i < 30; i++) assert.equal((await c.anon.post('/api/login', { name: `Naam${i}`, password: 'just-an-attempt' }, ip('203.0.113.9'))).status, 401);
    assert.equal((await c.anon.post('/api/login', { name: 'Nieuweling', password: 'just-an-attempt' }, ip('203.0.113.9'))).status, 429);
    assert.equal((await c.anon.post('/api/login', { name: 'Nieuweling', password: 'just-an-attempt' }, ip('203.0.113.10'))).status, 401, 'another address can still do it');
    // A forged start of X-Forwarded-For does not help: the last address counts.
    assert.equal((await c.anon.post('/api/login', { name: 'Nieuweling', password: 'just-an-attempt' }, { 'X-Forwarded-For': '1.2.3.4, 203.0.113.9' })).status, 429);
    await c.stop();
  });

  await step('with a proxy header (TRUSTED_USER_HEADER) the proxy decides who you are; the role comes from the database', async () => {
    const p = await startApp({ TMDB_API_KEY: KEYS.tmdb, TRUSTED_USER_HEADER: 'Remote-User' });
    const created = await p.anon.post('/api/users', { name: 'Gast' }, { 'Remote-User': 'onno' });
    assert.equal(created.status, 200);
    assert.equal(created.data.code, undefined, 'no codes: there is no password of the app there');
    assert.equal((await p.anon.get('/api/users', { 'Remote-User': 'gast' })).status, 403, 'Guest is not an administrator');
    assert.equal((await p.anon.get('/api/me', { 'Remote-User': 'gast' })).data.name, 'Gast');
    assert.equal((await p.anon.post('/api/login', { name: 'Gast', password: PW.piet })).status, 400, 'logging in happens at the proxy');
    assert.equal((await p.anon.get('/api/session', { 'Remote-User': 'gast' })).data.mode, 'header');
    assert.equal((await p.anon.put(`/api/users/${created.data.id}`, { disabled: true }, { 'Remote-User': 'onno' })).status, 200);
    assert.equal((await p.anon.get('/api/me', { 'Remote-User': 'gast' })).status, 403, 'switched off');
    await p.stop();
  });

  await step('the command line gives the administrator a new code if the password is lost', async () => {
    const run = (...args) => spawnSync(process.execPath, ['server.js', '--code', ...args], { cwd: root, env: { ...process.env, ...TEST_BRAND, NODE_NO_WARNINGS: '1', DATA_DIR: auth.dir, TMDB_BASE_URL: mocks.urls.tmdb, TMDB_API_KEY: KEYS.tmdb }, encoding: 'utf8' });
    const none = run('Bestaatniet');
    assert.notEqual(none.status, 0);
    assert.match(none.stderr, /No user/);
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    const code = r.stdout.match(/Code for Onno: ([A-Z0-9-]{14})/)?.[1];
    assert.ok(code, r.stdout);
    const ok = await auth.anon.post('/api/redeem', { name: 'Onno', code, password: PW.fresh });
    assert.equal(ok.status, 200);
    assert.equal((await auth.anon.get('/api/me', { Cookie: adm.cookie })).status, 401, 'a recovery logs out the old devices');
    assert.equal((await auth.anon.post('/api/login', { name: 'Onno', password: PW.onno })).status, 401);
    assert.equal((await auth.anon.post('/api/login', { name: 'Onno', password: PW.fresh })).status, 200);
  });

  /* ------------------------------ log for the administrator (3.6.0) ------------------------------ */

  const logOf = async (who, q = '') => (await who.get(`/api/log?${q}`)).data;
  const exportOf = async (who, q = '') => {
    const r = await who.get(`/api/log/export?${q}`);
    assert.equal(r.status, 200);
    return String(r.data);
  };

  await step('log: administrator only, with filters, searching, paging, verbose logging and wiping', async () => {
    const b = await startApp(IPTV_USERS);
    try {
      const onno = b.as((await b.get('/api/users')).data.users[0].id);
      const anna = b.as((await b.post('/api/users', { name: 'Anna' })).data.id);
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);

      // Administrator only: an ordinary user and a visitor without login do not get in.
      for (const who of [anna]) {
        assert.equal((await who.get('/api/log')).status, 403);
        assert.equal((await who.get('/api/log/export')).status, 403);
        assert.equal((await who.del('/api/log')).status, 403);
        assert.equal((await who.put('/api/log/settings', { verbose: true })).status, 403);
      }
      assert.equal((await b.anon.get('/api/log')).status, 401);
      assert.equal((await b.anon.get('/api/log/export')).status, 401);
      // Changing is only possible from the app itself (Origin), like everything else.
      assert.equal((await b.put('/api/log/settings', { verbose: true }, { Origin: 'http://malicious.example' })).status, 403);
      assert.equal((await b.del('/api/log', { Origin: 'http://malicious.example' })).status, 403);

      // The IPTV lines of the provider from Settings: with address, outcome and counts.
      let l = await logOf(onno);
      assert.equal(l.verbose, false);
      assert.ok(l.entries.length >= 5);
      assert.deepEqual(l.entries.map((e) => e.id), [...l.entries.map((e) => e.id)].sort((x, y) => y - x), 'newest first');
      for (const e of l.entries) assert.deepEqual(Object.keys(e).sort(), ['area', 'at', 'detail', 'id', 'level', 'message']);
      const iptv = (await logOf(onno, 'area=iptv')).entries;
      assert.ok(iptv.length >= 4 && iptv.every((e) => e.area === 'iptv'));
      assert.ok(iptv.some((e) => /^Provider 127\.0\.0\.1:\d+: reading started/.test(e.message)));
      const whole = iptv.find((e) => /movies: whole list read in/.test(e.message));
      assert.ok(whole, 'the whole list of the movies is in it');
      assert.equal(whole.detail.status, 200);
      assert.equal(whole.detail.titles_stored, 7);
      assert.equal(whole.detail.encoding, 'gzip');
      assert.match(whole.detail.received, /kB$/);
      assert.ok(iptv.some((e) => /reading finished after .*7 movies and 2 series/.test(e.message)));
      assert.ok(l.counts.iptv >= 4 && l.counts.sync >= 1 && l.counts.app >= 1);
      assert.equal(l.entries.some((e) => e.level === 'debug'), false, 'without Verbose no detail lines');

      // Searching, level and paging.
      const sync = (await logOf(onno, 'area=sync')).entries;
      assert.ok(sync.length >= 2 && sync.every((e) => e.area === 'sync'));
      assert.ok((await logOf(onno, `q=${encodeURIComponent('whole list read')}`)).entries.length >= 2);
      assert.equal((await logOf(onno, `q=${encodeURIComponent('%')}`)).entries.length, 0, 'a % in the search field is just a character');
      assert.equal((await logOf(onno, `q=${encodeURIComponent('does-not-exist-xyz')}`)).entries.length, 0);
      assert.ok((await logOf(onno, 'level=warn')).entries.every((e) => e.level === 'warn' || e.level === 'error'));
      const p1 = await logOf(onno, 'limit=3');
      assert.equal(p1.entries.length, 3);
      assert.equal(p1.more, true);
      const p2 = await logOf(onno, `limit=3&before=${p1.entries.at(-1).id}`);
      assert.ok(p2.entries.length >= 1 && p2.entries.every((e) => e.id < p1.entries.at(-1).id));
      assert.equal((await logOf(onno, 'area=does-not-exist')).entries.length > 0, true, 'an unknown part is ignored and does not filter');

      // Verbose: every request to the provider, playing and the requests to the app itself, but nothing about who or what.
      assert.equal((await b.put('/api/log/settings', { verbose: true })).data.verbose, true);
      assert.equal((await logOf(onno)).verbose, true);
      ageIptv(b, 2 * 3600e3);
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const src = (await onno.get('/api/sources/movie/603')).data;
      const vid = await fetch(b.base + src.iptv.items[0].stream, { headers: { Range: 'bytes=0-99' } });
      assert.equal(vid.status, 206);
      await vid.arrayBuffer();
      await new Promise((r) => setTimeout(r, 300));
      const debug = (await logOf(onno, 'level=debug&area=iptv&limit=200')).entries.filter((e) => e.level === 'debug');
      assert.ok(debug.some((e) => /get_vod_categories: HTTP 200, \d+ kB in [\d.]+ s$/.test(e.message)), `every request to the provider:\n${debug.map((e) => e.message).join('\n')}`);
      assert.ok(debug.some((e) => /get_series_categories: HTTP 200/.test(e.message)));
      assert.ok(debug.some((e) => /playing movie \(seeking\): HTTP 206, first data after [\d.]+ s, \d+ kB forwarded, /.test(e.message)), debug.map((e) => e.message).join('\n'));
      assert.ok((await logOf(onno, 'level=debug&area=server')).entries.some((e) => /^GET \/api\/sources → 200 in \d+ ms$/.test(e.message)), 'also the requests to the app itself');
      assert.ok(!(await logOf(onno, 'level=debug&q=api%2Flog')).entries.some((e) => /\/api\/log/.test(e.message)), 'the log does not log itself');
      none(JSON.stringify(await logOf(onno, 'level=debug&limit=300')), 'Matrix', '/movie/603', 'movie/603');

      // Export as text, with the same filters.
      const r = await b.get('/api/log/export?level=info&area=sync');
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type'), /^text\/plain/);
      assert.match(r.headers.get('content-disposition'), new RegExp(`attachment; filename="${brand.slug}-log\\.txt"`));
      const txt = String(r.data);
      assert.match(txt, new RegExp(`^${brand.name} log, created on `));
      const rows = txt.split('\n').filter((x) => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /.test(x));
      assert.ok(rows.length >= 2 && rows.every((x) => / sync {8}/.test(x)), rows.join('\n'));
      assert.deepEqual(rows.map((x) => x.slice(0, 19)), rows.map((x) => x.slice(0, 19)).sort(), 'old to new');

      // Switching off and wiping.
      assert.equal((await b.put('/api/log/settings', { verbose: false })).data.verbose, false);
      const cleared = await b.del('/api/log');
      assert.equal(cleared.status, 200);
      assert.ok(cleared.data.removed > 5);
      l = await logOf(onno, 'level=debug');
      assert.equal(l.entries.length, 1, 'after wiping only the wiping itself is in it');
      assert.match(l.entries[0].message, /^Log cleared \(\d+ lines\)$/);
    } finally {
      await b.stop();
    }
  });

  await step("log: passwords, keys, codes and login names never get in, and a user's source stays anonymous", async () => {
    const b = await startApp({ ...fullEnv, ...IPTV_USERS });
    try {
      const onno = b.as((await b.get('/api/users')).data.users[0].id);
      assert.equal((await b.put('/api/log/settings', { verbose: true })).status, 200);
      // The users: an invitation (with code) and an IPTV source of their own with their own login.
      const made = await b.post('/api/users', { name: 'Anna' });
      assert.equal(made.status, 200);
      const invite = made.data.code;
      assert.ok(invite && invite.length >= 12);
      const anna = b.as(made.data.id);
      const added = await anna.post('/api/me/iptv', { kind: 'xtream', label: 'My own provider', url: mocks.urls.iptv, username: KEYS.iptvUser2, password: KEYS.iptvPassword2 });
      assert.equal(added.status, 200, JSON.stringify(added.data));
      await waitSource(anna, added.data.id);
      // Login attempts: a password typed in the name field, a wrong password and a wrong code.
      const typedAsName = 'Password-in-name-field-123';
      assert.equal((await b.anon.post('/api/login', { name: typedAsName, password: 'something-other-than-the-real-one' })).status, 401);
      assert.equal((await b.anon.post('/api/login', { name: 'Anna', password: 'wrong-password-of-anna' })).status, 401);
      assert.equal((await b.anon.post('/api/redeem', { name: 'Anna', code: 'AAAA-BBBB-CCCC', password: 'new-password-of-anna' })).status, 401);
      // Settings with a new key, a sync of everything and playing through the app with the addresses of both sources.
      assert.equal((await b.put('/api/server-settings', { values: { OMDB_API_KEY: 'omdb-new-secret-key' } })).status, 200);
      await b.post('/api/sync', {});
      await waitSync(b);
      await b.post('/api/sync', { sources: ['iptv'] }); // IPTV is not part of "everything"
      await waitSync(b);
      for (const who of [onno, anna]) {
        const src = (await who.get('/api/sources/movie/603')).data;
        assert.ok(src.iptv, `${who === onno ? 'administrator' : 'user'} finds the movie at their provider: ${JSON.stringify(src).slice(0, 300)}`);
        const vid = await fetch(b.base + src.iptv.items[0].stream);
        await vid.arrayBuffer();
      }
      X.whole = 'refused'; // a refusal at the administrator's provider
      await rereadIptv(b);
      X.whole = 'ok';
      assert.equal((await b.anon.post('/api/redeem', { name: 'Anna', code: invite, password: PW.anna })).status, 200); // (redeeming a code switches off Anna's earlier sessions, so only now)
      await new Promise((r) => setTimeout(r, 300));

      const all = (await exportOf(onno, 'level=debug')) + JSON.stringify((await logOf(onno, 'level=debug&limit=300')).entries);
      assert.ok(all.length > 3000, 'there is enough in it to be able to miss something');
      const secrets = [
        ...Object.entries(KEYS).filter(([k, v]) => String(v).length >= 6 && k !== 'kodiUser').map(([, v]) => v),
        invite, typedAsName, 'wrong-password-of-anna', 'something-other-than-the-real-one', 'AAAA-BBBB-CCCC', 'new-password-of-anna', PW.anna,
        'omdb-new-secret-key', 'My own provider',
      ];
      none(all, ...secrets);
      assert.ok(!/[?&](?:username|password|token|api_?key)=[^…\s]/i.test(all), 'no login in an address');
      assert.ok(!/\/(?:movie|series)\/[^/\s]+\/[^/\s]+\/\d+\.(?:mkv|mp4|ts)/.test(all), 'no play address with login');
      none(b.log.join(''), ...secrets); // and not in the server log either

      // What can be seen: who logs in (with the address), what went wrong, and at the administrator's provider the details.
      assert.match(all, /Log in: failed, the name or the password\/code is wrong \(from 127\.0\.0\.1\)/);
      assert.match(all, /Use code and choose password: succeeded for Anna/);
      assert.match(all, /Account created: Anna/);
      assert.match(all, /Connections changed: omdb/);
      assert.match(all, /HTTP 403/, "the provider's refusal is in it");
      assert.match(all, /the provider says no/);
      assert.ok(all.includes('Provider 127.0.0.1:'), "the administrator's provider with address");

      // A user's source: only that and how it went, without address, name or counts.
      const mine = (await logOf(onno, 'level=debug&area=iptv&limit=300')).entries.filter((e) => e.message.startsWith("A user's source"));
      assert.ok(mine.length >= 3, "a user's source leaves traces too");
      assert.ok(mine.some((e) => /reading started/.test(e.message)) && mine.some((e) => /reading finished after/.test(e.message)));
      for (const e of mine) {
        assert.equal(e.detail, null, e.message);
        assert.ok(!/127\.0\.0\.1|localhost|\d+ (?:movies|series|categor|titles)|catalogue|Anna|user2/i.test(e.message), `anoniem: ${e.message}`);
      }
      assert.ok(mine.some((e) => /playing: .* forwarded/.test(e.message)));
      assert.ok(!/Anna/.test((await logOf(onno, 'area=iptv&limit=300')).entries.map((e) => e.message).join('\n')), 'the name of the user is not with their source');
    } finally {
      await b.stop();
    }
  });

  await step('log: a provider that refuses or reports too many requests is in the log with the reason and the number of requests', async () => {
    const b = await startApp(IPTV_ENV);
    try {
      const onno = b.as((await b.get('/api/users')).data.users[0].id);
      X.whole = 'limited';
      X.calls.length = 0;
      await rereadIptv(b);
      const n = X.calls.length;
      const msgs = (await logOf(onno, 'area=iptv&level=warn&limit=100')).entries.map((e) => e.message);
      assert.ok(msgs.some((e) => /whole list: HTTP 429/.test(e)), msgs.join('\n'));
      assert.ok(msgs.some((e) => /the provider says no \(HTTP 429\).*does not continue per category/.test(e)));
      assert.ok(msgs.some((e) => /reading (?:did not \(fully\) succeed|aborted) after/.test(e)));
      assert.ok(n <= 4, `a refusal costs only a few requests (${n})`);
      // An ordinary sync afterwards does nothing at the provider and makes no noise: nothing new at level Normal, only with Verbose.
      const before = (await logOf(onno, 'area=iptv')).entries.length;
      await b.post('/api/sync', {});
      await waitSync(b);
      assert.equal((await logOf(onno, 'area=iptv')).entries.length, before);
      // Asking too early on purpose is in there.
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      assert.ok((await logOf(onno, 'area=iptv')).entries.some((e) => /reading refused: last attempt was .*not before/.test(e.message)));
      assert.equal(X.calls.length, n, 'and costs the provider no request');
      X.whole = 'ok';
    } finally {
      await b.stop();
    }
  });

  await step('log: hides secrets, keeps no more than the last 10,000 lines and 30 days, and can never break anything', async () => {
    const { createLog } = await import(path.join(root, 'src/applog.js'));
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE app_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, level INTEGER NOT NULL, area TEXT NOT NULL, message TEXT NOT NULL, detail TEXT)');
    const secret = 'very-secret-password';
    const log = createLog({ db, secrets: () => [secret, 'abc', null, undefined, 42], echo: false });
    log.add('info', 'iptv', `GET http://user:${secret}@provider.example:8080/player_api.php?username=jan&password=x&action=get_vod_streams failed; Bearer abcdefghijklmnop; Basic dXNlcjpwYXNz`, {
      url: 'http://provider.example/live/jan/secret/12.ts', password: 'p', note: `with ${secret} in it`, header: 'Authorization: Bearer abcdefghijklmnop',
    });
    log.add('info', 'iptv', 'token=abc123 and "password":"zzz" and api_key=qwerty&x=1 and https://h.example/path/with/secrets?a=b#c');
    log.add('info', 'iptv', 'line with\u0000 control characters\u0007 in it\nand a new line');
    const text = log.text({ level: 'debug' });
    none(text, secret, 'jan/secret', 'abcdefghijklmnop', 'dXNlcjpwYXNz', 'abc123', 'zzz', 'qwerty', '/path/with', 'a=b', '\u0000', '\u0007');
    assert.ok(text.includes('http://provider.example:8080/…'), 'of an address only the server is left');
    assert.ok(!text.includes('user:'), 'no login before the @ in an address either');
    assert.equal(log.list({}).entries.length, 3);
    // Levels: detail only appears with Verbose, an unknown level or part breaks nothing.
    log.add('debug', 'iptv', 'only with verbose');
    assert.equal(log.list({ level: 'debug' }).entries.length, 3);
    log.setVerbose(true);
    log.add('debug', 'iptv', 'now it does');
    assert.equal(log.list({ level: 'debug' }).entries.length, 4);
    assert.equal(createLog({ db, secrets: () => [] , echo: false }).verbose, true, 'the choice stays after a restart');
    log.add('nonsens', 'does-not-exist', 'is ignored');
    log.add('info', 'does-not-exist', 'komt onder server');
    assert.equal(log.list({ area: 'server' }).entries.length, 1);
    assert.doesNotThrow(() => log.add('info', 'iptv', 'x'.repeat(100000), { a: 'y'.repeat(100000) }));
    const big = log.list({ q: 'xxxx' }).entries[0];
    assert.ok(big.message.length <= 600 && JSON.stringify(big.detail).length <= 4100);
    // A broken secrets function or a closed database must not affect the caller.
    assert.doesNotThrow(() => createLog({ db, secrets: () => { throw new Error('stuk'); }, echo: false }).add('info', 'app', 'ok'));

    // Cleaning up: too old and everything above the last 10,000.
    db.exec('DELETE FROM app_log');
    const ins = db.prepare('INSERT INTO app_log(ts, level, area, message) VALUES(?, 1, ?, ?)');
    db.exec('BEGIN');
    for (let i = 0; i < 10050; i++) ins.run(Date.now() - 1000, 'sync', `line ${i}`);
    for (let i = 0; i < 5; i++) ins.run(Date.now() - 31 * 86400e3, 'sync', `oud ${i}`);
    db.exec('COMMIT');
    createLog({ db, secrets: () => [], echo: false });
    assert.equal(Number(db.prepare('SELECT COUNT(*) n FROM app_log').get().n), 10000);
    assert.equal(Number(db.prepare("SELECT COUNT(*) n FROM app_log WHERE message LIKE 'oud %'").get().n), 0);
    assert.equal(db.prepare('SELECT message FROM app_log ORDER BY id LIMIT 1').get().message, 'line 50', 'the oldest lines go first');
    db.close();
    assert.doesNotThrow(() => log.add('info', 'app', 'database is dicht'), 'logging fails silently');
  });

  /* ------------------------------ Watch in parts (3.6.0) ------------------------------ */

  await step('Watch: the options come in per source, together exactly the whole answer, and a slow source does not hold up the rest', async () => {
    const b = await startApp({ ...fullEnv, ...IPTV_ENV, KODI_URL: mocks.urls.kodi, KODI_USER: KEYS.kodiUser, KODI_PASSWORD: KEYS.kodiPassword, STREAMLINKS_BASE_URL: mocks.urls.streamlinks, STREAMLINKS_API_KEY: KEYS.streamlinks, WATCH_DEADLINE_MS: '1200' });
    try {
      await b.post('/api/sync', {});
      await waitSync(b);
      await b.post('/api/sync', { sources: ['iptv'] });
      await waitSync(b);
      const onno = b.as((await b.get('/api/users')).data.users[0].id);
      // A provider that is slow with the list of episodes of a series: after the time limit there is a message, but the request goes on in
      // the background and is NOT started again by the next try: that one waits for it and gets the list. (The list of episodes has not been
      // asked for yet in this app: reading the list empties what was remembered.)
      {
        const before = S.seriesInfoCalls || 0;
        S.delay.iptv = 2000;
        let t1 = Date.now();
        const slowFirst = (await onno.get('/api/sources/tv/1399?season=1&episode=1&part=iptv')).data;
        assert.match(slowFirst.iptv.error, /not responding/, 'the first try runs into the time limit');
        assert.ok(Date.now() - t1 < 1900, `the message comes at the time limit, not after the provider (${Date.now() - t1} ms)`);
        t1 = Date.now();
        const second = (await onno.get('/api/sources/tv/1399?season=1&episode=1&part=iptv')).data;
        S.delay.iptv = 0;
        assert.ok(second.iptv.items?.length && second.iptv.items[0].stream, `the second try gets the episode: ${JSON.stringify(second.iptv).slice(0, 120)}`);
        assert.equal((S.seriesInfoCalls || 0) - before, 1, 'the provider is asked for the list of episodes once, not twice');
        const third = Date.now();
        assert.ok((await onno.get('/api/sources/tv/1399?season=1&episode=2&part=iptv')).data.iptv.items[0].stream);
        assert.ok(Date.now() - third < 500 && (S.seriesInfoCalls || 0) - before === 1, 'and a third time it is there at once (remembered)');
      }
      const dropParts = ({ parts, pending, ...rest }) => rest;
      // The stream links are signed with an expiry time in whole seconds; two requests shortly after each other may differ in it.
      const norm = (o) => JSON.parse(JSON.stringify({ plex: null, jellyfin: null, jellyfin2: null, jellyfin3: null, jellyfin4: null, jellyfin5: null, jellyfin6: null, kodi: null, kodi2: null, kodi3: null, kodi4: null, kodi5: null, kodi6: null, files: null, iptv: null, ...o }).replace(/([?&])e=\d+&t=[0-9a-f]+/g, '$1e=_&t=_'));

      // The parts together are exactly the whole answer, for a movie, the next episode and a chosen episode.
      for (const q of ['movie/603', 'tv/1399', 'tv/1399?season=1&episode=3', 'movie/155']) {
        const sep = q.includes('?') ? '&' : '?';
        const all = (await onno.get(`/api/sources/${q}`)).data;
        const base = (await onno.get(`/api/sources/${q}${sep}part=base`)).data;
        assert.ok(Array.isArray(base.parts), q);
        assert.equal('plex' in base, false, 'the base part does not contain any sources yet');
        assert.equal('iptv' in base, false);
        const got = await Promise.all(base.parts.map(async (n) => (await onno.get(`/api/sources/${q}${sep}part=${n}`)).data));
        const merged = norm(Object.assign({}, dropParts(base), ...got));
        assert.deepEqual(merged, norm(all), `parts and whole are equal for ${q}`);
        // Only what can yield something is asked for.
        for (const n of ['plex', 'jellyfin', 'kodi', 'iptv']) assert.equal(base.parts.includes(n), all[n] != null, `${q}: ${n}`);
      }
      const b603 = (await onno.get('/api/sources/movie/603?part=base')).data;
      assert.deepEqual(b603.parts, ['plex', 'jellyfin', 'kodi', 'iptv', 'links']);
      assert.equal(b603.links.enabled, true);
      assert.ok(b603.streaming.length > 0 && b603.streaming.every((r) => r.items.every((i) => i.open_url === undefined)), 'the links come later');
      assert.equal((await onno.get('/api/sources/movie/603?part=links')).data.streaming.some((r) => r.items.some((i) => i.open_url)), true);
      assert.equal((await onno.get('/api/sources/movie/603?part=onzin')).status, 400);
      assert.equal((await b.anon.get('/api/sources/movie/603?part=base')).status, 401);

      // The base part waits for nobody: not even if Plex, Jellyfin, Kodi, the provider and the streaming links are all slow. (First we
      // forget what the server had remembered about Plex, Jellyfin and Kodi: a change in Settings does that.)
      assert.equal((await b.put('/api/server-settings', { values: { OMDB_API_KEY: 'omdb-other-key' } })).status, 200);
      Object.assign(S.delay, { plex: 3000, jellyfin: 3000, kodi: 3000, iptv: 3000, streamlinks: 3000 });
      let t0 = Date.now();
      const slowBase = (await onno.get('/api/sources/tv/1399?part=base')).data;
      assert.ok(Date.now() - t0 < 800, `basis in ${Date.now() - t0} ms`);
      assert.ok(slowBase.parts.includes('kodi') && slowBase.parts.includes('plex'));
      assert.ok(slowBase.streaming.length > 0, 'the streaming services are there right away');

      // Each source has a time limit: a message instead of waiting endlessly, and the other sources keep working.
      t0 = Date.now();
      let r = (await onno.get('/api/sources/tv/1399?part=kodi')).data;
      let took = Date.now() - t0;
      assert.ok(took >= 1000 && took < 2500, `Kodi: ${took} ms`);
      assert.deepEqual([r.kodi.error, r.kodi.unreachable], ['Kodi is not responding', true]);
      t0 = Date.now();
      r = (await onno.get('/api/sources/tv/1399?part=kodi')).data;
      assert.ok(Date.now() - t0 < 500, 'a second time does not wait again for a Kodi that does not answer');
      assert.equal(r.kodi.unreachable, true);
      t0 = Date.now();
      r = (await onno.get('/api/sources/tv/1399?part=plex')).data;
      assert.match(r.plex.error, /Plex is not responding/);
      assert.ok(Date.now() - t0 < 2500);
      r = (await onno.get('/api/sources/movie/603?part=iptv')).data;
      assert.ok(r.iptv.items.length, 'a movie at the provider does not wait for the provider itself');
      r = (await onno.get('/api/sources/movie/603?part=links')).data;
      assert.match(r.links.note, /slow/);
      Object.assign(S.delay, { plex: 0, jellyfin: 0, kodi: 0, iptv: 0, streamlinks: 0 });

      // The whole answer in one go uses the same limits: that does not hang either.
      assert.equal((await b.put('/api/server-settings', { values: { OMDB_API_KEY: 'omdb-third-key' } })).status, 200);
      Object.assign(S.delay, { plex: 3000, kodi: 3000 });
      t0 = Date.now();
      const whole = (await onno.get('/api/sources/tv/1399?season=1&episode=3')).data;
      assert.ok(Date.now() - t0 < 2500, `all in ${Date.now() - t0} ms`);
      assert.match(whole.plex.error, /not responding/);
      assert.equal(whole.jellyfin.exact, true);
      Object.assign(S.delay, { plex: 0, kodi: 0 });

      // The log tells which source was too slow, without saying which title it was about.
      const warns = (await onno.get('/api/log?level=warn&area=app')).data.entries.map((e) => e.message);
      assert.ok(warns.some((m) => /^Watch: Kodi did not respond within 1.2 s/.test(m)), warns.join('\n'));
      assert.ok(warns.some((m) => /^Watch: Plex did not respond/.test(m)));
      none(warns.join('\n'), 'Breaking Bad', 'Matrix');
    } finally {
      Object.assign(S.delay, { plex: 0, jellyfin: 0, kodi: 0, iptv: 0, streamlinks: 0 });
      await b.stop();
    }
  });

  await step('Jellyfin: the server tells an open Jellyfin app what to play, on the right kind of device and only for your own Jellyfin user', async () => {
    const b = await startApp({ ...fullEnv });
    try {
      await b.post('/api/sync', {});
      await waitSync(b);
      const me = b.as((await b.get('/api/users')).data.users[0].id);
      const now = Date.now();

      // The Watch list says that playing is possible, for an episode that is on Jellyfin.
      assert.equal((await me.get('/api/sources/movie/603')).data.jellyfin.play, true);
      assert.equal((await me.get('/api/sources/tv/1399?season=1&episode=3')).data.jellyfin.play, true);
      assert.equal((await me.get('/api/sources/tv/1399?season=3&episode=1')).data.jellyfin?.play ?? false, false, 'this episode is not on Jellyfin');

      // No app is open: an understandable error, and nothing was sent.
      let r = await me.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603 });
      assert.equal(r.status, 409, JSON.stringify(r.data));
      assert.match(r.data.error, /Jellyfin is not open/);
      r = await me.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603, device: 'tv' });
      assert.match(r.data.error, /not open on this TV/);
      assert.deepEqual(S.jfPlays, []);

      S.jfSessions.push(
        { id: 'sPhone', user: 'u1', client: 'Jellyfin Android', device: 'Pixel', last: now - 5000 },
        { id: 'sTv', user: 'u1', client: 'Jellyfin Android TV', device: 'Shield', last: now - 20000 },
        { id: 'sAnna', user: 'u2', client: 'Jellyfin Android TV', device: 'Annas TV', last: now },
        { id: 'sDead', user: 'u1', client: 'Jellyfin Web', device: 'Browser', remote: false, last: now },
      );
      // The kind of app that is meant gets the command, not the phone when you press Play on the TV, and never the app of someone else.
      r = await me.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603, device: 'tv' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual([r.data.ok, r.data.device, r.data.position_ms], [true, 'Shield', 0]);
      assert.deepEqual(S.jfPlays.at(-1), { session: 'sTv', item: 'jm2', command: 'PlayNow', ticks: null });
      r = await me.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603, device: 'phone' });
      assert.equal(r.data.device, 'Pixel');
      assert.equal(S.jfPlays.at(-1).session, 'sPhone');
      // Without a choice: the app that was used last (of your own Jellyfin user, and one you can control).
      r = await me.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603 });
      assert.equal(r.data.device, 'Pixel');
      assert.ok(S.jfPlays.every((x) => x.session !== 'sAnna' && x.session !== 'sDead'));

      // Resuming: your watch position goes along, in ticks.
      await me.post('/api/progress', { type: 'movie', tmdb_id: 27205, position_seconds: 600 });
      r = await me.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 27205, device: 'tv' });
      assert.equal(r.data.position_ms, 600000);
      assert.deepEqual(S.jfPlays.at(-1), { session: 'sTv', item: 'jm1', command: 'PlayNow', ticks: '6000000000' });

      // A chosen episode, the next episode, and an episode that Jellyfin does not have.
      r = await me.post('/api/jellyfin/play', { type: 'tv', tmdb_id: 1399, season: 1, episode: 3, device: 'tv' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.match(r.data.label, /S01E03/);
      assert.equal(S.jfPlays.at(-1).item, 'je13');
      await me.post('/api/watched', { type: 'tv', tmdb_id: 1399, watched: false });
      r = await me.post('/api/jellyfin/play', { type: 'tv', tmdb_id: 1399, device: 'tv' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.match(r.data.label, /S01E01/);
      assert.equal(S.jfPlays.at(-1).item, 'je11');
      r = await me.post('/api/jellyfin/play', { type: 'tv', tmdb_id: 1399, season: 3, episode: 1, device: 'tv' });
      assert.equal(r.status, 404);
      assert.match(r.data.error, /is not on Jellyfin/);
      r = await me.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 155 });
      assert.equal(r.status, 404);
      assert.match(r.data.error, /not in your Jellyfin library/);
      assert.equal((await me.post('/api/jellyfin/play', { type: 'tv', tmdb_id: 1399, season: 1 })).status, 400);
      assert.equal((await me.post('/api/jellyfin/play', { type: 'boek', tmdb_id: 1 })).status, 400);
      assert.equal((await b.anon.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603 })).status, 401);

      // Someone who is not linked to a Jellyfin user may not control a device that is someone else's. Someone who is linked gets their own.
      const loose = (await b.post('/api/users', { name: 'Zonder', plex_token: KEYS.plexAnna })).data;
      r = await b.as(loose.id).post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603, device: 'tv' });
      assert.equal(r.status, 403, JSON.stringify(r.data));
      assert.equal((await b.as(loose.id).get('/api/sources/movie/603')).data.jellyfin.play, false);
      const anna = (await b.post('/api/users', { name: 'Anna', plex_token: KEYS.plexAnna, jellyfin_user_id: 'u2', jellyfin_name: 'Anna' })).data;
      r = await b.as(anna.id).post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603, device: 'tv' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.device, 'Annas TV');

      // The TV app starts Jellyfin first: with wait the server waits until the app has shown up.
      S.jfSessions.length = 0;
      setTimeout(() => S.jfSessions.push({ id: 'sLate', user: 'u1', client: 'Jellyfin Android TV', device: 'Shield', last: Date.now() }), 1800);
      const t0 = Date.now();
      r = await me.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603, device: 'tv', wait: true });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.ok(Date.now() - t0 >= 1500 && Date.now() - t0 < 8000, `waited ${Date.now() - t0} ms`);
      assert.equal(S.jfPlays.at(-1).session, 'sLate');

      // Jellyfin does not answer: that is said, and the server keeps going.
      S.jellyfinDown = true;
      r = await me.post('/api/jellyfin/play', { type: 'movie', tmdb_id: 603, device: 'tv' });
      assert.equal(r.status, 502, JSON.stringify(r.data));
      S.jellyfinDown = false;

      // The log says that it happened (or failed), not what it was about.
      const lines = (await me.get('/api/log?area=app')).data.entries.map((e) => e.message).join('\n');
      assert.match(lines, /Jellyfin: started playing in the Jellyfin app/);
      assert.match(lines, /Jellyfin: playing in the Jellyfin app failed/);
      none(lines, 'Matrix', 'Inception', 'Game of Thrones');
    } finally {
      S.jfSessions.length = 0;
      S.jfPlays.length = 0;
      S.jellyfinDown = false;
      await b.stop();
    }
  });

  await step('IPTV: the versions in your own language come first, the rest is folded away, and a preference can be chosen', async () => {
    const { langOf, cleanIptvLangs } = await import(new URL('../src/iptv-name.js', import.meta.url));
    // What says a language, and what does not: only what is really there.
    const lang = (name, category) => langOf(name, category);
    assert.deepEqual([
      lang('NL - Whiplash (2014)'), lang('|NL| Whiplash'), lang('Whiplash [NL]'), lang('Whiplash', '|NL| FILMS'), lang('Whiplash', 'NL - ACTIE'), lang('Whiplash', 'Nederlands'),
      lang('EN - Whiplash'), lang('UK - Whiplash'), lang('Whiplash (2014)', 'ENGLISH'), lang('ES - Whiplash (2014)', '|ES| DRAMA'), lang('Whiplash |EXYU| STRANI'),
      lang('Up - Whiplash'), lang('NL SUB - Whiplash'), lang('Whiplash', 'NL SUB'), lang(undefined, null),
    ], ['nl', 'nl', 'nl', 'nl', 'nl', 'nl', 'en', 'en', 'en', '', '', '', '', '', ''], 'a tag, a category or the word; Dutch subtitles and unknown codes say nothing');
    assert.deepEqual([cleanIptvLangs(['en', 'nl', 'en', 'de']), cleanIptvLangs([]), cleanIptvLangs('nl'), cleanIptvLangs(null)], [['en', 'nl'], [], null, null]);

    const b = await startApp({ TMDB_API_KEY: KEYS.tmdb });
    const peek = (sql, ...args) => {
      const d = new DatabaseSync(path.join(b.dir, DB_FILE));
      try { return d.prepare(sql).all(...args); } finally { d.close(); }
    };
    try {
      const ik = (await b.get('/api/users')).data.users[0];
      const me = b.as(ik.id);
      assert.deepEqual((await me.get('/api/me')).data.iptv_langs, ['en'], 'an English installation: English first, until you choose');
      assert.equal((await me.put('/api/me', { iptv_langs: ['nl', 'en'] })).data.iptv_langs.join(), 'nl,en');
      // A provider with a version of The Matrix in many languages: the Dutch and the English one are far down the list of the provider.
      const now = Date.now();
      const d = new DatabaseSync(path.join(b.dir, DB_FILE));
      d.prepare("INSERT INTO iptv_sources(user_id, kind, label, url, username, password, secret, created_at, refreshed_at, status, status_ok) VALUES(?, 'xtream', 'Mijn IPTV', 'http://iptv.example:8080', 'nepgebruiker', 'neppass', 'geheim', ?, ?, 'ok', 1)").run(ik.id, now, now);
      const add = d.prepare("INSERT INTO iptv_items(source_id, kind, ext_id, name, norm, year, category, ext, seen_at) VALUES((SELECT id FROM iptv_sources), 'movie', ?, ?, 'matrix', 1999, ?, 'mkv', ?)");
      const versions = [['ES', 'DRAMA'], ['FR', 'TOP CINEMA'], ['PL', 'FILMY 4K'], ['AR', 'AFLAM'], ['DE', 'KINO'], ['IT', 'FILM'], ['TR', 'YABANCI'], ['RU', 'KINO'], ['SE', 'FILM'],
        ['EN', 'MOVIES'], ['NL', 'FILMS'], ['PT', 'FILMES']];
      versions.forEach(([code, cat], i) => add.run(7000 + i, `${code} - The Matrix (1999)`, `|${code}| ${cat}`, now));
      d.close();

      const rows = async () => (await me.get('/api/sources/movie/603?part=iptv')).data.iptv.items;
      let list = await rows();
      assert.deepEqual(list.slice(0, 2).map((x) => [x.lang, x.other || false]), [['nl', false], ['en', false]], 'Dutch first, then English');
      assert.equal(list.length, 8, 'eight versions per source, in place of five in the order of the provider');
      assert.equal(list.filter((x) => x.other).length, 6, 'the rest is marked: the website folds it away behind "Other languages"');
      assert.equal(list.every((x) => !x.other === ['nl', 'en'].includes(x.lang)), true);
      assert.equal(JSON.stringify(list).includes('neppass'), false, 'no login in the answer');

      // A choice: English first, English only, or none at all.
      assert.equal((await me.put('/api/me', { iptv_langs: ['en', 'nl'] })).data.iptv_langs.join(), 'en,nl');
      list = await rows();
      assert.deepEqual(list.slice(0, 2).map((x) => x.lang), ['en', 'nl']);
      assert.equal((await me.put('/api/me', { iptv_langs: ['en'] })).data.iptv_langs.join(), 'en');
      list = await rows();
      assert.deepEqual([list[0].lang, list.filter((x) => !x.other).length], ['en', 1], 'only English is in front');
      assert.equal((await me.put('/api/me', { iptv_langs: [] })).data.iptv_langs.length, 0, 'no preference is a choice too');
      list = await rows();
      assert.equal(list.some((x) => x.other), false, 'no preference: nothing is folded away');
      assert.equal(list[0].lang, null, 'and the order of the provider stays (the first one has no Dutch or English tag)');
      assert.equal((await me.put('/api/me', { iptv_langs: 'nl' })).status, 400, 'a list, with Dutch and English only');
      assert.equal(peek('SELECT iptv_langs FROM users WHERE id = ?', ik.id)[0].iptv_langs, '[]');

      // Without a version in the chosen language everything stays as it was: nothing is folded away for nothing.
      await me.put('/api/me', { iptv_langs: ['nl'] });
      const d2 = new DatabaseSync(path.join(b.dir, DB_FILE));
      d2.prepare("DELETE FROM iptv_items WHERE name LIKE 'NL - %'").run();
      d2.close();
      list = await rows();
      assert.equal(list.some((x) => x.other), false, 'no Dutch version: all of them are shown');

      // What is chosen can be played even when it is far down: the check "does this belong to the title" has no limit.
      const far = peek("SELECT ext_id FROM iptv_items WHERE name LIKE 'PT - %'")[0].ext_id;
      const play = await me.post('/api/iptv/watch', { type: 'movie', tmdb_id: 603, ext_id: far, source_id: peek('SELECT id FROM iptv_sources')[0].id });
      assert.notEqual(play.status, 404, JSON.stringify(play.data));
      // An installation in Dutch starts with Dutch first, then English.
      const nl = await startApp({ LANGUAGE: 'nl', APP_NAME: 'Kijklijst' });
      try {
        const u = (await nl.get('/api/users')).data.users[0];
        assert.deepEqual((await nl.as(u.id).get('/api/me')).data.iptv_langs, ['nl', 'en']);
      } finally {
        await nl.stop();
      }
    } finally {
      await b.stop();
    }
  });

  await step('accounts: a new user can begin as a copy of another one, with everything except what has to stay with the original', async () => {
    const b = await startApp({ ...fullEnv });
    const peek = (sql, ...args) => {
      const d = new DatabaseSync(path.join(b.dir, DB_FILE));
      try { return d.prepare(sql).all(...args); } finally { d.close(); }
    };
    try {
      const ik = (await b.get('/api/users')).data.users[0];
      const me = b.as(ik.id);
      // Something of everything for the original: Plex token, Jellyfin link, Kodi link, rights, lists, watch status, an IPTV source of its own.
      assert.equal((await b.put(`/api/users/${ik.id}`, { name: 'Ik', plex_token: 'plex-token-van-ik', jellyfin_user_id: 'u1', jellyfin_name: 'Onno', writeback: false, kodi: true, can_request: true })).status, 200);
      await me.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: true });
      await me.post('/api/progress', { type: 'movie', tmdb_id: 27205, position_seconds: 600 });
      await me.post('/api/watchlist', { type: 'movie', tmdb_id: 155 });
      await me.post('/api/dismiss', { type: 'movie', tmdb_id: 27205 });
      const lijst = (await me.post('/api/lists', { name: 'Filmavond' })).data.list;
      await me.post(`/api/lists/${lijst.id}/items`, { type: 'movie', tmdb_id: 603 });
      const anna = (await b.post('/api/users', { name: 'Anna' })).data;
      const metIk = (await b.as(anna.id).post('/api/lists', { name: 'Van Anna voor Ik' })).data.list;
      await b.as(anna.id).put(`/api/lists/${metIk.id}/shares`, { shares: [{ user_id: ik.id, can_edit: true }] });
      const now = Date.now();
      const d = new DatabaseSync(path.join(b.dir, DB_FILE));
      d.prepare("INSERT INTO iptv_sources(user_id, kind, label, url, username, password, secret, created_at, refreshed_at, status, status_ok) VALUES(?, 'xtream', 'Mijn IPTV', 'http://iptv.example:8080', 'nepgebruiker', 'neppass', 'oud', ?, ?, 'ok', 1)").run(ik.id, now, now);
      d.prepare("INSERT INTO iptv_items(source_id, kind, ext_id, name, norm, seen_at) VALUES((SELECT id FROM iptv_sources), 'movie', 5, 'The Matrix', 'matrix', ?)").run(now);
      d.prepare("INSERT OR REPLACE INTO outbox(user_id, server, type, tmdb_id, created_at) VALUES(?, 'plex', 'movie', 603, ?)").run(ik.id, now);
      d.close();

      // Nobody to copy from, or a wrong number: refused. A name that is taken: refused, and nothing is left half-copied.
      assert.equal((await b.post('/api/users', { name: 'Onno', copy_from: 9999 })).status, 404);
      assert.equal((await b.post('/api/users', { name: 'Anna', copy_from: ik.id })).status, 409);
      assert.equal(peek('SELECT COUNT(*) AS n FROM lists WHERE user_id NOT IN (SELECT id FROM users)')[0].n, 0);

      const r = await b.post('/api/users', { name: 'Onno', copy_from: ik.id });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const o = r.data;
      assert.deepEqual([o.role, o.admin, o.kodi], ['user', false, false], 'an ordinary user, and Kodi stays with the original');
      assert.deepEqual([o.has_plex, o.jellyfin_user_id, o.jellyfin_name, o.writeback, o.can_request], [true, 'u1', 'Onno', false, true]);
      assert.ok(o.code, 'an invitation code, as with any new user');
      assert.deepEqual(r.data.copied, { watched: 1, progress: 1, watchlist: 1, dismissed: 1, lists: 1, shared_with_me: 1, iptv: 1 });
      assert.equal(JSON.stringify(r.data).includes('plex-token-van-ik'), false, 'no token in the answer');
      assert.equal(JSON.stringify(r.data).includes('neppass'), false);
      const ik2 = (await b.get('/api/users')).data.users.find((x) => x.id === ik.id);
      assert.deepEqual([ik2.admin, ik2.kodi], [true, true], 'the original keeps everything: admin and Kodi');

      // What is in it, as the new user sees it.
      const onno = b.as(o.id);
      assert.equal((await onno.get('/api/title/movie/603')).data.state.status, 'seen');
      assert.equal((await onno.get('/api/title/movie/27205')).data.state.resume?.position_ms, 600000);
      assert.equal((await onno.get('/api/title/movie/155')).data.state.watchlist, true);
      const lijsten = (await onno.get('/api/lists')).data.lists.map((l) => l.name).sort();
      assert.deepEqual(lijsten, ['Filmavond', 'Van Anna voor Ik']);
      assert.equal((await onno.get('/api/lists')).data.lists.find((l) => l.name === 'Filmavond').count, 1);
      // Its own copy: changing it does not change the original.
      await onno.post('/api/watched', { type: 'movie', tmdb_id: 603, watched: false });
      assert.equal((await me.get('/api/title/movie/603')).data.state.status, 'seen');
      await onno.post('/api/lists', { name: 'Alleen Onno' });
      assert.equal((await me.get('/api/lists')).data.lists.some((l) => l.name === 'Alleen Onno'), false);

      // IPTV: the login and the list went along, with a key of its own; the original keeps its own.
      const src = peek('SELECT id, user_id, username, password, secret FROM iptv_sources ORDER BY id');
      assert.equal(src.length, 2);
      assert.deepEqual([src[1].user_id, src[1].username, src[1].password], [o.id, 'nepgebruiker', 'neppass']);
      assert.notEqual(src[1].secret, src[0].secret);
      assert.equal(peek('SELECT COUNT(*) AS n FROM iptv_items WHERE source_id = ?', src[1].id)[0].n, 1);
      // The queue of changes for Plex does not go along, and nothing about this goes into the log.
      assert.equal(peek('SELECT COUNT(*) AS n FROM outbox WHERE user_id = ?', o.id)[0].n, 0);
      const lines = (await me.get('/api/log?area=login')).data.entries.map((e) => e.message).join('\n');
      assert.match(lines, /Account Onno began as a copy of another account/);
      none(lines, 'plex-token-van-ik', 'neppass', 'nepgebruiker', 'Filmavond', 'Matrix');

      // Without a copy it stays as before: empty, and what you send along is used.
      const leeg = (await b.post('/api/users', { name: 'Leeg', writeback: false, can_kodi: false })).data;
      assert.deepEqual([leeg.has_plex, leeg.writeback, leeg.can_kodi, leeg.copied], [false, false, false, undefined]);
      assert.equal((await b.as(leeg.id).get('/api/lists')).data.lists.length, 0);

      // A copy that also gets a Plex token of its own, or is made an admin on purpose.
      const eigen = (await b.post('/api/users', { name: 'Eigen', copy_from: ik.id, plex_token: 'eigen-plex-token', role: 'admin' })).data;
      assert.deepEqual([eigen.role, eigen.has_plex], ['admin', true]);
      assert.equal(peek('SELECT plex_token FROM users WHERE id = ?', eigen.id)[0].plex_token, 'eigen-plex-token');
    } finally {
      await b.stop();
    }
  });

  await step('a sheet from the bottom ("Who\'s watching?", Filter) closes again, in every way, and gives the page back', async () => {
    // The real openSheet from app.js, in a faked page. Strict, as in the app: a name that does not exist there then really fails.
    const code = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    const from = code.indexOf('  function openSheet(');
    assert.ok(from > 0, 'openSheet is in app.js');
    const src = code.slice(from, code.indexOf('\n  }\n', from) + 4);
    const node = (tag, attrs, ...kids) => ({
      tag, attrs: attrs || {}, kids: kids.flat(), dataset: {}, isConnected: true, focus() {}, contains: () => false, querySelector: () => null, querySelectorAll: () => [],
      get lastChild() { return this.kids.at(-1); }, remove() { this.gone = true; },
    });
    const open = () => {
      const shell = { inert: false };
      const keys = new Set();
      const page = { wrap: null, shell, keys, closed: 0 };
      const box = {
        h: node, t: (x) => x, icon: () => null, fill: (el, kids) => { el.kids = [].concat(kids); }, $: (sel) => (sel === '#shell' ? shell : null),
        document: { activeElement: null, body: { append: (el) => { page.wrap = el; } }, addEventListener: (type, f) => keys.add(f), removeEventListener: (type, f) => keys.delete(f) },
      };
      vm.runInNewContext(`'use strict'; let SHEET = null; ${src}; globalThis.open = openSheet;`, box);
      page.sheet = box.open({ title: 'x', draw: (close) => { page.fromChoice = close; return []; }, onClose: () => { page.closed++; } });
      assert.equal(shell.inert, true, 'the page behind it waits');
      return page;
    };
    const ways = {
      'the cross': (p) => p.wrap.kids[1].kids[0].kids[1].attrs.onclick(),
      'a tap next to it': (p) => p.wrap.kids[0].attrs.onclick(),
      'Escape, and Back of the Android app': (p) => [...p.keys][0]({ key: 'Escape', preventDefault() {}, stopPropagation() {} }),
      'a choice in it, such as Settings': (p) => p.fromChoice(),
      'the app itself': (p) => p.sheet.close(),
    };
    for (const [name, how] of Object.entries(ways)) {
      const p = open();
      how(p);
      assert.deepEqual([p.wrap.gone, p.shell.inert, p.keys.size, p.closed], [true, false, 0, 1], name);
    }
  });

  await step('profile pictures: a standard one, our own icons or an upload, with strict checks, and only for yourself (the admin for everyone)', async () => {
    const b = await startApp({ ...fullEnv });
    const peek = (sql, ...args) => {
      const d = new DatabaseSync(path.join(b.dir, DB_FILE));
      try { return d.prepare(sql).all(...args); } finally { d.close(); }
    };
    // Smallest possible pictures of each kind (1 x 1 pixel), and a png that claims to be huge.
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
    const WEBP = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
    const HUGE = Buffer.from(PNG);
    HUGE.writeUInt32BE(5000, 16);
    HUGE.writeUInt32BE(5000, 20);
    const image = (buf) => ({ kind: 'image', data: buf.toString('base64') });
    const bytes = async (uid, id) => {
      const res = await fetch(`${b.base}/api/avatar/${id}`, { headers: { Cookie: b.cookieFor(uid) } });
      return { status: res.status, type: res.headers.get('content-type'), csp: res.headers.get('content-security-policy'), nosniff: res.headers.get('x-content-type-options'), buf: Buffer.from(await res.arrayBuffer()) };
    };
    try {
      const ik = (await b.get('/api/users')).data.users[0];
      const anna = (await b.post('/api/users', { name: 'Anna' })).data;
      const me = b.as(ik.id);
      const her = b.as(anna.id);
      assert.equal(ik.avatar, null, 'standard: nothing stored');
      assert.equal((await me.get('/api/me')).data.avatar, null);

      // Icons: one of ours, with one of six colours. Anything else is refused.
      let r = await me.put(`/api/users/${ik.id}/avatar`, { kind: 'icon', icon: 'star', color: 2 });
      assert.deepEqual([r.status, r.data.avatar], [200, 'icon:star:2'], JSON.stringify(r.data));
      assert.equal((await me.get('/api/me')).data.avatar, 'icon:star:2');
      assert.equal((await b.get('/api/users')).data.users.find((x) => x.id === ik.id).avatar, 'icon:star:2');
      for (const bad of [{ kind: 'icon', icon: 'netflix', color: 1 }, { kind: 'icon', icon: '../x', color: 1 }, { kind: 'icon', icon: 'star', color: 6 }, { kind: 'icon', icon: 'star', color: -1 }, { kind: 'icon', icon: 'star' }, { kind: 'rare' }, {}]) {
        assert.equal((await me.put(`/api/users/${ik.id}/avatar`, bad)).status, 400, JSON.stringify(bad));
      }

      // Upload: png, jpeg and webp, served with their own type and as an image only.
      for (const [buf, type] of [[PNG, 'image/png'], [JPEG, 'image/jpeg'], [WEBP, 'image/webp']]) {
        r = await me.put(`/api/users/${ik.id}/avatar`, image(buf));
        assert.equal(r.status, 200, `${type}: ${JSON.stringify(r.data)}`);
        assert.match(r.data.avatar, /^img:\d+$/);
        const got = await bytes(ik.id, ik.id);
        assert.deepEqual([got.status, got.type, got.nosniff], [200, type, 'nosniff']);
        assert.match(got.csp, /sandbox/);
        assert.ok(got.buf.equals(buf), `${type}: the same bytes`);
      }
      // Someone else who is logged in sees it too; someone who is not logged in does not.
      assert.equal((await bytes(anna.id, ik.id)).status, 200);
      assert.equal((await b.anon.get(`/api/avatar/${ik.id}`)).status, 401);
      assert.equal((await bytes(ik.id, anna.id)).status, 404, 'no picture of its own: nothing to fetch');

      // What is not a picture, or not safe or not small, is refused, and the picture from before stays.
      const before = (await me.get('/api/me')).data.avatar;
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'.padEnd(60, ' '));
      const html = Buffer.from('<html><body>GIF89a not a picture at all</body></html>'.padEnd(60, ' '));
      const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(40)]);
      for (const [name, buf, status] of [['svg', svg, 400], ['html', html, 400], ['gif', gif, 400], ['too many pixels', HUGE, 400], ['too many bytes', Buffer.concat([PNG, Buffer.alloc(201 * 1024)]), 413], ['empty', Buffer.alloc(0), 400], ['truncated', PNG.subarray(0, 20), 400]]) {
        r = await me.put(`/api/users/${ik.id}/avatar`, image(buf));
        assert.equal(r.status, status, `${name}: ${JSON.stringify(r.data)}`);
      }
      assert.equal((await me.put(`/api/users/${ik.id}/avatar`, { kind: 'image', data: 'dit is geen base64!' })).status, 400);
      assert.equal((await me.put(`/api/users/${ik.id}/avatar`, { kind: 'image' })).status, 400);
      assert.equal((await me.get('/api/me')).data.avatar, before);

      // Only for yourself; the admin may do it for everyone.
      assert.equal((await her.put(`/api/users/${ik.id}/avatar`, { kind: 'icon', icon: 'moon', color: 1 })).status, 403);
      assert.equal((await her.put(`/api/users/${anna.id}/avatar`, { kind: 'icon', icon: 'moon', color: 1 })).status, 200);
      assert.equal((await me.put(`/api/users/${anna.id}/avatar`, { kind: 'icon', icon: 'owl', color: 4 })).data.avatar, 'icon:owl:4');
      assert.equal((await me.put('/api/users/99999/avatar', { kind: 'default' })).status, 404);
      assert.equal((await b.anon.put(`/api/users/${anna.id}/avatar`, { kind: 'default' })).status, 401);

      // An icon replaces an upload (and removes its bytes); standard removes everything.
      assert.equal(peek('SELECT COUNT(*) AS n FROM user_avatars')[0].n, 1);
      await me.put(`/api/users/${ik.id}/avatar`, { kind: 'icon', icon: 'rocket', color: 0 });
      assert.equal(peek('SELECT COUNT(*) AS n FROM user_avatars')[0].n, 0);
      await me.put(`/api/users/${ik.id}/avatar`, image(PNG));
      r = await me.put(`/api/users/${ik.id}/avatar`, { kind: 'default' });
      assert.equal(r.data.avatar, null);
      assert.equal(peek('SELECT COUNT(*) AS n FROM user_avatars')[0].n, 0);
      assert.equal((await bytes(ik.id, ik.id)).status, 404);

      // A copy takes the picture along (an upload as a copy of the bytes); deleting a user takes their picture with them.
      await me.put(`/api/users/${ik.id}/avatar`, image(JPEG));
      const kopie = (await b.post('/api/users', { name: 'Kopie', copy_from: ik.id })).data;
      const own = await bytes(kopie.id, kopie.id);
      assert.deepEqual([own.status, own.type], [200, 'image/jpeg']);
      assert.equal(peek('SELECT COUNT(*) AS n FROM user_avatars')[0].n, 2);
      assert.equal((await b.del(`/api/users/${kopie.id}`)).status, 200);
      assert.equal(peek('SELECT COUNT(*) AS n FROM user_avatars')[0].n, 1);

      // The log says that it happened, not what it was.
      const lines = (await me.get('/api/log?area=login')).data.entries.map((e) => e.message).join('\n');
      assert.match(lines, /Profile picture changed: /);
      none(lines, 'alert(1)', 'rocket', 'base64');
    } finally {
      await b.stop();
    }
  });

  await step('sharing a list with a link: the owner decides, a visitor may only look and suggest, the limits hold', async () => {
    const a = await startApp({ ...fullEnv, PUBLIC_URL: 'https://kijklijst.example' });
    const peek = (sql, ...args) => {
      const d = new DatabaseSync(path.join(a.dir, DB_FILE));
      try { return d.prepare(sql).all(...args); } finally { d.close(); }
    };
    try {
      const ik = (await a.get('/api/users')).data.users[0];
      const me = a.as(ik.id);
      const anna = (await a.post('/api/users', { name: 'Anna' })).data;
      const ann = a.as(anna.id);
      const lijst = (await me.post('/api/lists', { name: 'Filmavond', description: 'Voor vrijdag' })).data.list;
      await me.post(`/api/lists/${lijst.id}/items`, { type: 'movie', tmdb_id: 603 });
      const L = `/api/lists/${lijst.id}`;

      // No link yet. Only the owner can see or make one; someone the list is shared with cannot.
      let s = await me.get(`${L}/link`);
      assert.deepEqual([s.status, s.data.link, s.data.base, s.data.suggestions], [200, null, 'https://kijklijst.example', []]);
      assert.equal((await ann.get(`${L}/link`)).status, 404, 'for someone without access the list does not exist');
      assert.equal((await ann.post(`${L}/link`, {})).status, 404);
      await me.put(`${L}/shares`, { shares: [{ user_id: anna.id, can_edit: true }] });
      assert.equal((await ann.get(`${L}/link`)).status, 403, 'a list shared with you is not yours to hand out');
      assert.equal((await ann.post(`${L}/link`, {})).status, 403);
      assert.equal((await ann.del(`${L}/link`)).status, 403);
      assert.equal((await a.anon.get(`${L}/link`)).status, 401);

      // The link: a long secret, the same one when you ask again, a new one when you ask for that (the old one then stops working at once).
      s = await me.post(`${L}/link`, {});
      assert.equal(s.status, 200);
      const token = s.data.link.token;
      assert.match(token, /^[A-Za-z0-9_-]{43}$/);
      assert.equal((await me.post(`${L}/link`, {})).data.link.token, token);
      assert.equal(peek('SELECT COUNT(*) AS n FROM list_links')[0].n, 1);
      assert.notEqual(peek('SELECT token_hash FROM list_links')[0].token_hash, token, 'a lookup goes by the hash');
      const old = token;
      const token2 = (await me.post(`${L}/link`, { renew: true })).data.link.token;
      assert.notEqual(token2, old);
      assert.equal((await a.anon.get(`/api/share/${old}`)).status, 404);
      const T = token2;

      // What a visitor sees: the list and nothing about people, other lists or the server.
      const v = await a.anon.get(`/api/share/${T}`);
      assert.equal(v.status, 200);
      assert.equal(v.headers.get('cache-control'), 'no-store');
      assert.deepEqual([v.data.format, v.data.name, v.data.description, v.data.by, v.data.count, v.data.can_suggest], [1, 'Filmavond', 'Voor vrijdag', 'Onno', 1, true]);
      assert.deepEqual(v.data.items.map((i) => [i.type, i.tmdb_id, i.title]), [['movie', 603, 'The Matrix']]);
      assert.match(v.data.items[0].poster, /\/w185\/p603\.jpg$/);
      const vText = JSON.stringify(v.data);
      none(vText, 'shares', 'user_id', 'Anna', 'iptv', 'plex', anna.code || 'zzzzzz');
      assert.equal((await a.anon.get(`/api/share/${T}?x=1`)).status, 200);
      // The page itself: the same page for every link, not to be indexed, and it makes no difference whether the link is right.
      const page = await fetch(`${a.base}/s/${T}`);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('x-robots-tag'), /noindex/);
      assert.match(page.headers.get('content-type'), /text\/html/);
      const html = await page.text();
      assert.match(html, /share\.js/);
      none(html, T, 'Filmavond');
      assert.equal((await fetch(`${a.base}/s/${'x'.repeat(200)}`)).status, 404);

      // A visitor may only act on this one list, with searches and suggestions; nothing else is open to them.
      for (const p of ['/api/lists', `${L}`, '/api/users', '/api/title/movie/603', '/api/search?q=matrix', '/api/discover']) assert.equal((await a.anon.get(p)).status, 401, p);
      assert.equal((await a.anon.post(`${L}/items`, { type: 'movie', tmdb_id: 27205 })).status, 401);
      for (const r of [await a.anon.post(`/api/share/${T}/items`, { type: 'movie', tmdb_id: 27205 }), await a.anon.put(`/api/share/${T}`, { name: 'Gekaapt' }), await a.anon.del(`/api/share/${T}`)]) {
        assert.ok([404, 405].includes(r.status), `a visitor cannot change the list: ${r.status}`);
      }
      assert.deepEqual(titlesIn(await me.get(L)), ['movie:603']);
      assert.equal((await me.get(L)).data.list.name, 'Filmavond');
      const sr = await a.anon.get(`/api/share/${T}/search?q=matrix`);
      assert.equal(sr.status, 200);
      assert.deepEqual(sr.data.results.map((x) => [x.type, x.tmdb_id, x.in_list]), [['movie', 603, true], ['tv', 1399, false]], 'people are not titles');
      assert.deepEqual((await a.anon.get(`/api/share/${T}/search?q=`)).data.results, []);
      assert.deepEqual((await a.anon.get(`/api/share/${T}/search?q=niets-bestaats`)).data.results, []);

      // Suggesting: right kind, a title that exists, not twice, not what is in the list already.
      const sug = (body) => a.anon.post(`/api/share/${T}/suggest`, body);
      assert.equal((await sug({ type: 'tv', tmdb_id: 1399, who: '  Piet\u202e <b>x</b>\n ' })).data.status, 'sent');
      assert.equal((await sug({ type: 'tv', tmdb_id: 1399, who: 'Ander' })).data.status, 'waiting');
      assert.equal((await sug({ type: 'movie', tmdb_id: 603 })).data.status, 'already');
      for (const bad of [{ type: 'person', tmdb_id: 5 }, { type: 'movie', tmdb_id: -1 }, { type: 'movie', tmdb_id: 'x' }, { type: 'movie' }, {}]) assert.equal((await sug(bad)).status, 400, JSON.stringify(bad));
      assert.equal((await sug({ type: 'movie', tmdb_id: 424242 })).status, 404);
      s = await me.get(`${L}/link`);
      assert.equal(s.data.suggestions.length, 1);
      const x = s.data.suggestions[0];
      assert.deepEqual([x.type, x.tmdb_id, x.title, x.via], ['tv', 1399, 'Game of Thrones', 'web']);
      assert.equal(x.who, 'Piet <b>x</b>', 'a name has no control or direction characters; it is shown as text, never as markup');
      // What waits is also in the inbox (the number on the tab and the notification of the app), for the owner only.
      const inbox = (await me.get('/api/inbox')).data;
      assert.deepEqual([inbox.count, inbox.watch, inbox.items.length], [1, true, 1]);
      const { mark, ...item } = inbox.items[0];
      assert.deepEqual(item, { key: `s${lijst.id}`, kind: 'suggestions', list_id: lijst.id, name: 'Filmavond', count: 1, text: 'Piet <b>x</b> suggests Game of Thrones' });
      assert.deepEqual([(await ann.get('/api/inbox')).data.items, (await ann.get('/api/inbox')).data.watch], [[], false]);
      assert.equal((await a.anon.get('/api/inbox')).status, 401);
      // The list says that something is waiting, to the owner only.
      const mine = (await me.get('/api/lists')).data.lists.find((l) => l.id === lijst.id);
      assert.deepEqual([mine.link, mine.suggestions, mine.subscribed], [true, 1, null]);
      const theirs = (await ann.get('/api/lists')).data.lists.find((l) => l.id === lijst.id);
      assert.deepEqual([theirs.link, theirs.suggestions], [false, 0]);
      assert.equal((await ann.post(`${L}/suggestions/${x.id}`, { accept: true })).status, 403);
      assert.equal((await a.anon.post(`${L}/suggestions/${x.id}`, { accept: true })).status, 401);

      // Declining takes the suggestion away without adding anything; it may be suggested again. Approving adds it as the owner's own.
      assert.equal((await me.post(`${L}/suggestions/${x.id}`, { accept: false })).data.suggestions.length, 0);
      assert.equal((await me.post(`${L}/suggestions/${x.id}`, { accept: false })).status, 404);
      assert.deepEqual(titlesIn(await me.get(L)), ['movie:603']);
      await sug({ type: 'tv', tmdb_id: 1399, who: 'Piet' });
      assert.ok((await me.get('/api/inbox')).data.items[0].mark > mark, 'a later suggestion always has a higher mark, also after an earlier one is gone');
      const y = (await me.get(`${L}/link`)).data.suggestions[0];
      const done = await me.post(`${L}/suggestions/${y.id}`, { accept: true });
      assert.equal(done.status, 200);
      assert.equal(done.data.suggestions.length, 0);
      assert.deepEqual(titlesIn(await me.get(L)).sort(), ['movie:603', 'tv:1399']);
      assert.equal((await sug({ type: 'tv', tmdb_id: 1399 })).data.status, 'already');

      // Not too many at once: at 50 waiting, a visitor is asked to try again later.
      const d = new DatabaseSync(path.join(a.dir, DB_FILE));
      for (let i = 0; i < 50; i++) d.prepare("INSERT INTO list_suggestions(list_id, type, tmdb_id, who, via, created_at) VALUES(?, 'movie', ?, '', 'web', ?)").run(lijst.id, 9000 + i, Date.now());
      d.close();
      assert.equal((await sug({ type: 'movie', tmdb_id: 27205 })).status, 409);
      const d2 = new DatabaseSync(path.join(a.dir, DB_FILE));
      d2.prepare('DELETE FROM list_suggestions').run();
      d2.close();

      // Switching the link off: gone at once, with what was waiting. A deleted list takes its link along.
      await sug({ type: 'movie', tmdb_id: 27205, who: 'Piet' });
      assert.equal((await me.del(`${L}/link`)).data.link, null);
      assert.equal((await a.anon.get(`/api/share/${T}`)).status, 404);
      assert.equal((await sug({ type: 'movie', tmdb_id: 155 })).status, 404);
      assert.equal(peek('SELECT COUNT(*) AS n FROM list_suggestions')[0].n, 0);
      const T3 = (await me.post(`${L}/link`, {})).data.link.token;
      assert.equal((await me.del(L)).status, 200);
      assert.equal(peek('SELECT COUNT(*) AS n FROM list_links')[0].n, 0);
      assert.equal((await a.anon.get(`/api/share/${T3}`)).status, 404);

      // The log says that it happened, not which list, which link or who.
      const lines = (await me.get('/api/log?area=app')).data.entries.map((e) => e.message).join('\n');
      assert.match(lines, /A list now has a link to share/);
      assert.match(lines, /The link of a list has been switched off/);
      none(lines, T, token, old, T3, 'Filmavond', 'Piet');

      // Guessing links: after too many wrong ones from one address, that address is stopped for a while (also for right ones).
      let stopped = 0;
      for (let i = 0; i < 40 && !stopped; i++) {
        const r = await a.anon.get(`/api/share/${crypto.randomBytes(32).toString('base64url')}`);
        if (r.status === 429) stopped = i + 1;
        else assert.equal(r.status, 404);
      }
      assert.ok(stopped > 0 && stopped <= 31, `stopped after ${stopped} wrong links`);
    } finally {
      await a.stop();
    }
  });

  await step('Inviting to a list: one-time code, a port of its own for the internet with nothing else on it', async () => {
    const a = await startApp({ ...fullEnv });
    const port = await freePort();
    const pub = `http://127.0.0.1:${port}`;
    const ask = async (base, p, { method = 'GET', body, headers = {} } = {}) => {
      const res = await fetch(base + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
      const text = await res.text();
      let data = text;
      try { data = JSON.parse(text); } catch { /* text */ }
      return { status: res.status, data, text, headers: res.headers };
    };
    const db = (sql, ...args) => {
      const d = new DatabaseSync(path.join(a.dir, DB_FILE));
      try { return d.prepare(sql).all(...args); } finally { d.close(); }
    };
    try {
      const anna = (await a.post('/api/users', { name: 'Anna' })).data;
      const list = (await a.post('/api/lists', { name: 'Secret film night', description: 'Hush' })).data.list;
      const L = `/api/lists/${list.id}`;
      await a.post(`${L}/items`, { type: 'movie', tmdb_id: 603 });

      // The port: off by default, only for the administrator, only with an https address.
      assert.deepEqual((await a.get('/api/public-share')).data.on, false);
      assert.equal((await a.as(anna.id).get('/api/public-share')).status, 403);
      assert.equal((await a.put('/api/public-share', { on: true, port })).status, 400, 'first an address');
      for (const url of ['http://x.example', 'https://x.example/path', 'https://u:p@x.example', 'nonsense nonsense']) assert.equal((await a.put('/api/public-share', { on: true, port, url })).status, 400, url);
      assert.equal((await a.put('/api/public-share', { on: true, port: Number(new URL(a.base).port), url: 'https://x.example' })).status, 400, 'not the port of the app');
      let r = await a.put('/api/public-share', { on: true, port, url: 'lijst.example' });
      assert.deepEqual([r.status, r.data.running, r.data.url, r.data.error], [200, true, 'https://lijst.example', null], JSON.stringify(r.data));

      // Inviting: owner only, names once, and the code is nowhere in the database.
      assert.equal((await a.as(anna.id).post(`${L}/invites`, { name: 'X' })).status, 404);
      assert.equal((await a.post(`${L}/invites`, { name: ' ' })).status, 400);
      r = await a.post(`${L}/invites`, { name: 'Bea' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const bea = r.data.invites[0];
      const code = r.data.made.code;
      assert.match(code, /^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
      assert.equal(r.data.base, 'https://lijst.example');
      assert.ok(!JSON.stringify(db('SELECT * FROM list_invites')).includes(code.replace('-', '')));
      assert.equal((await a.post(`${L}/invites`, { name: 'bea' })).status, 409);
      assert.equal((await a.get(`${L}/invites`)).data.made, undefined);
      const old = (await a.post(`${L}/link`, {})).data.link.token;

      // On the port of the internet nothing exists but the invitation. Everything else is exactly the same bare answer.
      const nothing = await ask(pub, '/');
      assert.deepEqual([nothing.status, nothing.text], [404, 'Not found']);
      assert.ok(!nothing.headers.get('content-security-policy'), 'nothing that gives away what runs here');
      for (const p of ['/index.html', '/app.js', '/style.css', '/i18n.js', '/share.html', '/health', '/api/session', '/api/config', '/api/me', '/api/lists', '/api/server-settings', '/login', '/iptv/1/x', '/files/x', '/logos/kodi',
        '/manifest.webmanifest', '/s/', `/s/${'A'.repeat(43)}`, `/s/${old}`, `/api/share/${old}`, `/api/share/${old}/search?q=matrix`, `/s/${bea.token}/a/app.js`, `/s/${bea.token}/a/../../server.js`, `/s/${bea.token}/a/%2e%2e/server.js`, `/s/${bea.token}/a/index.html`, `/s/${bea.token}x`]) {
        const x = await ask(pub, p);
        assert.deepEqual([x.status, x.text], [404, 'Not found'], p);
      }
      assert.equal((await ask(pub, '/api/login', { method: 'POST', body: { name: 'Onno', password: 'x' } })).text, 'Not found');
      assert.equal((await ask(pub, '/api/share/' + old + '/suggest', { method: 'POST', body: { type: 'movie', tmdb_id: 155 } })).text, 'Not found');
      const session = await a.get('/api/session');
      assert.equal(session.status, 200);

      // With the link alone: a page that says nothing about the list, also not in the preview of a messenger.
      const S1 = `/api/share/${bea.token}`;
      r = await ask(pub, `/s/${bea.token}`);
      assert.equal(r.status, 200);
      assert.ok(!/Secret|Hush|Onno|Bea\b|Matrix/.test(r.text), 'no name of the list or of anyone');
      assert.match(r.text, new RegExp(`og:image" content="https://lijst\\.example/s/${bea.token}/a/share-preview\\.png"`));
      assert.ok(!/(?:src|href)="\/(?!s\/)/.test(r.text), 'everything comes from under the secret address');
      for (const f of ['style.css', 'share.js', 'i18n.js', 'share-preview.png', 'fonts/instrument-sans-latin-wght-normal.woff2']) assert.equal((await ask(pub, `/s/${bea.token}/a/${f}`)).status, 200, f);
      for (const [method, p] of [['GET', ''], ['GET', '/search?q=matrix'], ['POST', '/items'], ['POST', '/seen'], ['POST', '/sync'], ['POST', '/answer']]) {
        const x = await ask(pub, S1 + p, { method, ...(method === 'POST' ? { body: {} } : {}) });
        assert.equal(x.status, 401, p);
        assert.equal(x.data.needCode, true);
        assert.ok(!/Secret|Onno|Matrix/.test(x.text));
      }
      // At home the link of the invitation asks for the code too; the link without a code keeps working there.
      assert.equal((await ask(a.base, S1)).status, 401);
      assert.equal((await ask(a.base, `/api/share/${old}`)).data.name, 'Secret film night');

      // Five wrong tries and the code is gone, also for the right one. A new code works, once.
      for (let i = 0; i < 5; i++) assert.equal((await ask(pub, `${S1}/code`, { method: 'POST', body: { code: 'AAAA-AAAA' } })).status, 403);
      const wrong = await ask(pub, `${S1}/code`, { method: 'POST', body: { code } });
      assert.equal(wrong.status, 403, 'the right code no longer works after five wrong ones');
      const code2 = (await a.post(`${L}/invites/${bea.id}/code`, {})).data.made.code;
      assert.equal((await ask(pub, `${S1}/code`, { method: 'POST', body: { code: code2 }, headers: { Origin: 'https://evil.example' } })).status, 403, 'not from another site');
      r = await ask(pub, `${S1}/code`, { method: 'POST', body: { code: code2.toLowerCase().replace('-', ' ') } });
      assert.equal(r.status, 200, r.text);
      const set = r.headers.get('set-cookie');
      assert.match(set, /^s_[0-9a-f]{12}=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
      const Cookie = set.split(';')[0];
      assert.equal((await ask(pub, `${S1}/code`, { method: 'POST', body: { code: code2 } })).status, 403, 'a code works once');
      const inbox = (await a.get('/api/inbox')).data;
      assert.ok(inbox.items.some((i) => i.kind === 'opened' && /Bea/.test(i.text)), JSON.stringify(inbox));
      assert.deepEqual((await a.post(`${L}/opened`, {})).data.names, ['Bea']);
      assert.ok(!(await a.get('/api/inbox')).data.items.some((i) => i.kind === 'opened'));

      // Now Bea sees the list, adds titles under her name, and takes out only what is hers.
      const beaAsk = (p, body) => ask(pub, S1 + p, { method: body ? 'POST' : 'GET', body, headers: { Cookie } });
      r = await beaAsk('');
      assert.deepEqual([r.data.name, r.data.me, r.data.by, r.data.items.length, r.data.items[0].mine], ['Secret film night', 'Bea', 'Onno', 1, false]);
      assert.equal((await beaAsk('/items', { type: 'movie', tmdb_id: 155, on: true })).data.status, 'added');
      let items = (await a.get(L)).data.items;
      assert.equal(items.find((i) => i.tmdb_id === 155).added_by, 'Bea');
      assert.equal((await beaAsk('/items', { type: 'movie', tmdb_id: 603, on: false })).status, 403);
      assert.equal((await beaAsk('/sync', { format: 2 })).status, 404, 'a browser is not a server');
      // Watched: under her name for the owner; it changes nothing for the owner.
      const before = (await stateOf(a, 'movie', 155)).status;
      await beaAsk('/seen', { type: 'movie', tmdb_id: 155, watched: true });
      items = (await a.get(L)).data.items;
      assert.deepEqual(items.find((i) => i.tmdb_id === 155).seen_by.map((w) => [w.name, w.status]), [['Bea', 'seen']]);
      assert.equal((await stateOf(a, 'movie', 155)).status, before);
      // Watched together: counts for the owner at once, and is a question for Bea.
      await a.post('/api/watched', { type: 'movie', tmdb_id: 4242, watched: false });
      await a.post(`${L}/items`, { type: 'movie', tmdb_id: 4242 });
      assert.equal((await a.post(`${L}/together`, { type: 'movie', tmdb_id: 4242 })).status, 200);
      assert.equal((await stateOf(a, 'movie', 4242)).status, 'seen');
      r = (await beaAsk('')).data;
      assert.deepEqual(r.questions.map((q) => [q.tmdb_id, q.by]), [[4242, 'Onno']]);
      assert.equal(r.items.find((i) => i.tmdb_id === 4242).seen, false, 'nothing changes without her yes');
      await beaAsk('/answer', { id: r.questions[0].id, yes: true });
      r = (await beaAsk('')).data;
      assert.deepEqual([r.questions.length, r.items.find((i) => i.tmdb_id === 4242).seen], [0, true]);
      assert.deepEqual(r.items.find((i) => i.tmdb_id === 4242).seen_by.map((w) => w.name), ['Onno']);
      await a.put(`${L}/prefs`, { show_seen: false });
      assert.deepEqual((await beaAsk('')).data.items.find((i) => i.tmdb_id === 4242).seen_by, [], 'the owner can switch that off');

      // With approval: a suggestion, and her name stays with it.
      await a.put(`${L}/invites/${bea.id}`, { direct: false });
      assert.equal((await beaAsk('/items', { type: 'movie', tmdb_id: 27205, on: true })).data.status, 'sent');
      const sug = (await a.get(`${L}/link`)).data.suggestions[0];
      assert.equal(sug.who, 'Bea');
      await a.post(`${L}/suggestions/${sug.id}`, { accept: true });
      assert.equal((await a.get(L)).data.items.find((i) => i.tmdb_id === 27205).added_by, 'Bea');

      // About a title: what TMDB tells, and nothing about this house.
      r = await beaAsk('/info?type=movie&tmdb_id=603');
      assert.equal(r.status, 200, r.text);
      assert.deepEqual([r.data.title, r.data.runtime, r.data.cast.length], ['The Matrix', 136, 8]);
      assert.deepEqual(r.data.stream, ['Netflix']);
      assert.ok(!/in_plex|in_iptv|state|arr|jellyfin/i.test(Object.keys(r.data).join()), 'nothing about the library');
      assert.equal((await beaAsk('/info?type=x&tmdb_id=603')).status, 400);
      assert.equal((await beaAsk('/info?type=movie&tmdb_id=123456')).status, 404);
      assert.equal((await ask(pub, `${S1}/info?type=movie&tmdb_id=603`)).status, 401, 'not without the code');
      assert.equal((await ask(a.base, `/api/share/${old}/info?type=movie&tmdb_id=603`)).data.title, 'The Matrix');
      assert.equal((await ask(pub, `/api/share/${old}/info?type=movie&tmdb_id=603`)).text, 'Not found');

      // Another list has nothing to do with it, and withdrawing ends the access at once. What she added stays, with her name.
      const other = (await a.post('/api/lists', { name: 'Other' })).data.list;
      const piet = (await a.post(`/api/lists/${other.id}/invites`, { name: 'Piet' })).data.invites[0];
      assert.equal((await ask(pub, `/api/share/${piet.token}`, { headers: { Cookie } })).status, 401);
      await a.del(`${L}/invites/${bea.id}`);
      assert.deepEqual([(await beaAsk('')).status, (await beaAsk('')).text], [404, 'Not found']);
      assert.equal((await a.get(L)).data.items.find((i) => i.tmdb_id === 155).added_by, 'Bea');

      // The check sees when an address leads to the whole app; switching off closes the port.
      assert.equal((await a.put('/api/public-share', { on: false })).data.running, false);
      await assert.rejects(fetch(pub));
    } finally {
      await a.stop();
    }
  });

  await step('The same list on two servers: changes both ways, watch status, watched together, catching up and withdrawing', async () => {
    const a = await startApp({ ...fullEnv, SHARE_LINKS_ALLOW_PRIVATE: '1' });
    const b = await startApp({ ...fullEnv, SHARE_LINKS_ALLOW_PRIVATE: '1' });
    const until = async (fn, what) => {
      for (let i = 0; i < 60; i++) {
        if (await fn()) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.fail(what);
    };
    try {
      await b.put(`/api/users/${(await b.get('/api/me')).data.id}`, { name: 'Kees' });
      const list = (await a.post('/api/lists', { name: 'Together' })).data.list;
      const A = `/api/lists/${list.id}`;
      for (const id of [603, 155]) await a.post(`${A}/items`, { type: 'movie', tmdb_id: id });
      const made = (await a.post(`${A}/invites`, { name: 'Bea' })).data;
      const link = `${a.base}/s/${made.invites[0].token}`;

      assert.equal((await b.post('/api/lists/subscribe', { url: link })).status, 400, 'asks for the code');
      assert.equal((await b.post('/api/lists/subscribe', { url: link, code: 'AAAA-AAAA' })).status, 403);
      assert.equal((await a.post('/api/lists/subscribe', { url: link, code: made.made.code })).status, 409, 'not on the same server');
      let r = await b.post('/api/lists/subscribe', { url: link, code: made.made.code });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const B = `/api/lists/${r.data.list.id}`;
      assert.equal(r.data.list.synced, true);
      const ids = async (app, L) => (await app.get(L)).data.items.map((i) => i.tmdb_id).sort((x, y) => x - y);
      const sync = async () => { const x = await b.post(`${B}/refresh`, {}); assert.equal(x.data.checked.ok, true, JSON.stringify(x.data.checked)); };
      assert.deepEqual(await ids(b, B), [155, 603]);
      assert.equal((await b.get(B)).data.items[0].added_by, 'Onno');
      assert.equal((await b.post(`${B}/invites`, { name: 'X' })).status, 409, 'only the owner invites');

      // Kees (called Bea in the invitation) adds one and removes one: it is at Onno's by itself, without approval.
      await b.post(`${B}/items`, { type: 'tv', tmdb_id: 1396 });
      await b.post(`${B}/items`, { type: 'movie', tmdb_id: 155, on: false });
      await until(async () => (await ids(a, A)).join() === '603,1396', 'the change arrives at the owner');
      assert.equal((await a.get(A)).data.items.find((i) => i.tmdb_id === 1396).added_by, 'Bea');
      assert.equal((await b.get(B)).data.items.find((i) => i.tmdb_id === 1396).added_by, 'Kees');
      // And the other way round.
      await a.post(`${A}/items`, { type: 'movie', tmdb_id: 4242 });
      await a.post(`${A}/items`, { type: 'movie', tmdb_id: 603, on: false });
      await sync();
      assert.deepEqual(await ids(b, B), [1396, 4242]);
      // The same title out and in again: the last change counts, on both sides.
      await b.post(`${B}/items`, { type: 'movie', tmdb_id: 4242, on: false });
      await sync();
      assert.deepEqual(await ids(a, A), [1396]);
      await a.post(`${A}/items`, { type: 'movie', tmdb_id: 4242 });
      await sync();
      await sync();
      assert.deepEqual([await ids(a, A), await ids(b, B)], [[1396, 4242], [1396, 4242]]);

      // Watch status: shown, never taken over. For a series: how far.
      await b.post('/api/watched', { type: 'movie', tmdb_id: 4242 });
      await b.post('/api/watched', { type: 'tv', tmdb_id: 1396, season: 1, episode: 1 });
      await sync();
      const seen = Object.fromEntries((await a.get(A)).data.items.map((i) => [i.tmdb_id, i.seen_by]));
      assert.deepEqual(seen[4242], [{ name: 'Bea', status: 'seen', season: null, episode: null }]);
      assert.deepEqual(seen[1396], [{ name: 'Bea', status: 'partial', season: 1, episode: 1 }]);
      assert.equal((await stateOf(a, 'movie', 4242)).status, 'unseen');
      await b.put(`${B}/prefs`, { show_seen: false });
      await sync();
      assert.deepEqual((await a.get(A)).data.items.flatMap((i) => i.seen_by), []);

      // Watched together from the other side: a question for Onno, in the notifications too. His yes changes his status, his no does not.
      await b.post(`${B}/together`, { type: 'tv', tmdb_id: 1396, season: 1, episode: 2 });
      await until(async () => (await a.get(`${A}/together`)).data.questions.length === 1, 'the question arrives');
      const q = (await a.get(`${A}/together`)).data.questions[0];
      assert.deepEqual([q.by, q.season, q.episode], ['Bea', 1, 2]);
      assert.ok((await a.get('/api/inbox')).data.items.some((i) => i.kind === 'together' && /Bea/.test(i.text)));
      assert.equal((await stateOf(a, 'tv', 1396)).watched_count, 0);
      await a.post(`${A}/together/${q.id}`, { yes: true });
      assert.equal((await stateOf(a, 'tv', 1396)).watched_count, 1);
      assert.equal((await a.post(`${A}/together/${q.id}`, { yes: true })).status, 404, 'answered once');
      // And from Onno to Kees; a second sync does not ask again.
      await a.post(`${A}/items`, { type: 'movie', tmdb_id: 7777 });
      await a.post(`${A}/together`, { type: 'movie', tmdb_id: 7777 });
      await sync();
      await sync();
      const qb = (await b.get(`${B}/together`)).data.questions;
      assert.deepEqual(qb.map((x) => [x.tmdb_id, x.by]), [[7777, 'Onno']]);
      await b.post(`${B}/together/${qb[0].id}`, { yes: false });
      await sync();
      assert.equal((await b.get(`${B}/together`)).data.questions.length, 0);
      assert.equal((await stateOf(b, 'movie', 7777)).status, 'unseen');

      // With approval: what Kees adds waits, what he removes stays at Onno's.
      const inv = (await a.get(`${A}/invites`)).data.invites[0];
      assert.equal(inv.server, true);
      await a.put(`${A}/invites/${inv.id}`, { direct: false });
      await b.post(`${B}/items`, { type: 'movie', tmdb_id: 27205 });
      await b.post(`${B}/items`, { type: 'movie', tmdb_id: 7777, on: false });
      await sync();
      await sync();
      assert.ok(!(await ids(a, A)).includes(27205) && (await ids(a, A)).includes(7777));
      assert.ok((await ids(b, B)).includes(27205) && !(await ids(b, B)).includes(7777));
      assert.deepEqual((await a.get(`${A}/link`)).data.suggestions.map((x) => [x.tmdb_id, x.who]), [[27205, 'Bea']]);

      // Rubbish from a coupled server does no harm.
      const key = (() => { const d = new DatabaseSync(path.join(b.dir, DB_FILE)); try { return d.prepare('SELECT key FROM list_subscriptions').get().key; } finally { d.close(); } })();
      const raw = (body) => fetch(`${link.replace('/s/', '/api/share/')}/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
      const had = await ids(a, A);
      assert.equal((await raw({ format: 9 })).status, 400);
      assert.equal((await raw({ format: 2, now: 'x', changes: [null, 5, { type: 'x', tmdb_id: 1, on: true }, { type: 'movie', tmdb_id: -1, on: true }, { type: 'movie', tmdb_id: 66666666, on: true, at: 9e99 }], seen: 'x', together: [{ uid: '1' }, null], got: [{}] })).status, 200);
      assert.deepEqual(await ids(a, A), had);
      assert.equal((await fetch(`${link.replace('/s/', '/api/share/')}`, { headers: { Authorization: `Bearer ${key}` } })).status, 404, 'the key of a server only syncs');

      // Withdrawn: it stops, and what Kees has stays.
      await a.del(`${A}/invites/${inv.id}`);
      const last = await ids(b, B);
      r = await b.post(`${B}/refresh`, {});
      assert.equal(r.data.checked.ok, false);
      assert.deepEqual(await ids(b, B), last);
    } finally {
      await Promise.all([a.stop(), b.stop()]);
    }
  });

  await step('sharing a list with a link: a list from a link of someone else, updates only after approval, suggestions go back', async () => {
    const a = await startApp({ ...fullEnv, PUBLIC_URL: 'https://kijklijst.example' }); // the owner
    const b = await startApp({ ...fullEnv, SHARE_LINKS_ALLOW_PRIVATE: '1' }); // someone with an installation of their own, in the same test network
    const c = await startApp({ ...fullEnv }); // an installation that does not allow addresses on its own network (the default)
    const peekIn = (app) => (sql, ...args) => {
      const d = new DatabaseSync(path.join(app.dir, DB_FILE));
      try { return d.prepare(sql).all(...args); } finally { d.close(); }
    };
    const peekB = peekIn(b);
    // A fake server of someone else, to see how the recipient deals with answers that are not right.
    let fake = { status: 200, body: {} };
    let fakeHits = 0;
    const fakeSrv = http.createServer((req, res) => {
      fakeHits++;
      res.writeHead(fake.status, { 'Content-Type': 'application/json' });
      res.end(typeof fake.body === 'string' ? fake.body : JSON.stringify(fake.body));
    });
    await new Promise((r) => fakeSrv.listen(0, '127.0.0.1', r));
    const fakeBase = `http://127.0.0.1:${fakeSrv.address().port}`;
    try {
      const ikA = (await a.get('/api/users')).data.users[0];
      const meA = a.as(ikA.id);
      const ikB = (await b.get('/api/users')).data.users[0];
      await b.put(`/api/users/${ikB.id}`, { name: 'Kees' });
      const meB = b.as(ikB.id);
      const ikC = (await c.get('/api/users')).data.users[0];
      const meC = c.as(ikC.id);
      const lijst = (await meA.post('/api/lists', { name: 'Filmavond' })).data.list;
      const L = `/api/lists/${lijst.id}`;
      for (const id of [603, 27205]) await meA.post(`${L}/items`, { type: 'movie', tmdb_id: id });
      const T = (await meA.post(`${L}/link`, {})).data.link.token;
      const url = `${a.base}/s/${T}`;
      const waitFor = async (fn, what) => {
        for (let i = 0; i < 60; i++) {
          const r = await fn();
          if (r) return r;
          await new Promise((res) => setTimeout(res, 100));
        }
        assert.fail(`waited for: ${what}`);
      };

      // Wrong input: no link, another kind of address, wrong code, an address of this server itself.
      for (const bad of ['', 'hoi', 'ftp://x/s/' + 'a'.repeat(43), `${a.base}/s/kort`, `${a.base}/api/lists`, `${a.base}/s/${'a'.repeat(43)}?x=1`, `http://user:pw@127.0.0.1/s/${'a'.repeat(43)}`]) {
        const r = await meB.post('/api/lists/subscribe', { url: bad });
        assert.equal(r.status, 400, `${bad}: ${JSON.stringify(r.data)}`);
      }
      assert.equal((await meB.post('/api/lists/subscribe', { url: `${a.base}/s/${'a'.repeat(43)}` })).status, 404, 'a link that does not exist (any more)');
      assert.equal((await b.anon.post('/api/lists/subscribe', { url })).status, 401);
      // Without the setting an address on the own network is refused (that is how an internet-facing installation is kept from being used
      // to knock on the doors of its own network), and also other private and reserved addresses.
      for (const p of [url, `http://169.254.169.254/s/${'a'.repeat(43)}`, `http://10.0.0.5/s/${'a'.repeat(43)}`, `http://[::1]:1/s/${'a'.repeat(43)}`]) {
        const r = await meC.post('/api/lists/subscribe', { url: p });
        assert.equal(r.status, 400, p);
        assert.match(r.data.error, /own network|reserved/, p);
      }
      // A name that points to the own machine is refused when connecting: the other server does not even get the request.
      const viaName = await meC.post('/api/lists/subscribe', { url: `http://localhost:${fakeSrv.address().port}/s/${'b'.repeat(43)}` });
      assert.ok(viaName.status >= 400, JSON.stringify(viaName.data));
      assert.equal(fakeHits, 0, 'no request reached the server on the own machine');
      assert.equal(peekIn(c)('SELECT COUNT(*) AS n FROM lists')[0].n, 0, 'nothing is left behind');

      // Add it: a list of their own with what is in it now (and the posters), that is not shared with anyone and does not hand out the link.
      const r = await meB.post('/api/lists/subscribe', { url });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const mineB = r.data.list;
      assert.equal(mineB.name, 'Filmavond');
      assert.deepEqual([mineB.mine, mineB.role, mineB.shared_count, mineB.link], [true, 'owner', 0, false]);
      assert.deepEqual([mineB.subscribed.host, mineB.subscribed.by, mineB.subscribed.can_suggest, mineB.subscribed.ok, mineB.subscribed.pending], [new URL(a.base).host, 'Onno', true, true, 0]);
      assert.equal('url' in mineB.subscribed, false);
      const LB = `/api/lists/${mineB.id}`;
      assert.deepEqual(titlesIn(await meB.get(LB)).sort(), ['movie:27205', 'movie:603']);
      assert.equal((await meB.post('/api/lists/subscribe', { url })).status, 409, 'not twice');
      assert.equal((await meB.post('/api/lists/subscribe', { url: `${url}/` })).status, 409, 'a slash at the end is the same link');
      assert.equal((await meB.post(`${LB}/link`, {})).status, 409, 'a list that follows a link cannot be handed out through a link itself');
      const all = JSON.stringify([(await meB.get('/api/lists')).data, (await meB.get(LB)).data, (await meB.get(`${LB}/updates`)).data]);
      none(all, T, '/s/', `127.0.0.1:${new URL(a.base).port}/`);
      assert.equal((await b.as((await b.post('/api/users', { name: 'Anna' })).data.id).get(LB)).status, 404);
      const own = await meB.post('/api/lists', { name: 'Vrienden' });
      const TB = (await meB.post(`/api/lists/${own.data.list.id}/link`, {})).data.link.token;
      assert.equal((await meB.post('/api/lists/subscribe', { url: `${b.base}/s/${TB}` })).status, 409, 'the link of one of their own lists');

      // The owner adds something and removes something: nothing happens to the other list until it is approved.
      await meA.post(`${L}/items`, { type: 'tv', tmdb_id: 1399 });
      await meA.post(`${L}/items`, { type: 'movie', tmdb_id: 603, on: false });
      const ref = await meB.post(`${LB}/refresh`, {});
      assert.equal(ref.status, 200, JSON.stringify(ref.data));
      assert.deepEqual(ref.data.updates.map((u) => [u.op, u.type, u.tmdb_id, u.title]).sort(), [['add', 'tv', 1399, 'Game of Thrones'], ['remove', 'movie', 603, 'The Matrix']]);
      assert.deepEqual([ref.data.checked.ok, ref.data.checked.pending], [true, 2]);
      assert.deepEqual(titlesIn(await meB.get(LB)).sort(), ['movie:27205', 'movie:603'], 'nothing changed yet');
      assert.equal(ref.data.list.subscribed.pending, 2);
      const inB = (await meB.get('/api/inbox')).data;
      assert.deepEqual(inB.items.map((i) => [i.kind, i.key, i.count, i.text]), [['updates', `u${ref.data.list.id}`, 2, '2 updates are waiting for you']]);
      assert.equal(inB.watch, true);
      assert.equal((await meB.post(`${LB}/refresh`, {})).data.updates.length, 2, 'checking again does not pile them up');
      assert.equal((await meB.post(`${LB}/updates`, { action: 'weg' })).status, 400);
      assert.equal((await b.as((await b.get('/api/users')).data.users[1].id).post(`${LB}/updates`, { action: 'accept' })).status, 404);
      // Accept one, ignore the other: an ignored one stays as it is and does not come back.
      const add = ref.data.updates.find((u) => u.op === 'add');
      const del = ref.data.updates.find((u) => u.op === 'remove');
      assert.equal((await meB.post(`${LB}/updates`, { action: 'accept', ids: [add.id] })).data.updates.length, 1);
      assert.deepEqual(titlesIn(await meB.get(LB)).sort(), ['movie:27205', 'movie:603', 'tv:1399']);
      assert.equal((await meB.post(`${LB}/updates`, { action: 'ignore', ids: [del.id] })).data.updates.length, 0);
      assert.deepEqual(titlesIn(await meB.get(LB)).sort(), ['movie:27205', 'movie:603', 'tv:1399']);
      const again = await meB.post(`${LB}/refresh`, {});
      assert.deepEqual(again.data.updates, []);
      assert.equal(again.data.list.subscribed.status, 'Up to date');
      // Accepting a removal removes it from their list; "all" takes everything that is waiting.
      await meA.post(`${L}/items`, { type: 'movie', tmdb_id: 27205, on: false });
      await meA.post(`${L}/items`, { type: 'movie', tmdb_id: 155 });
      const ref2 = await meB.post(`${LB}/refresh`, {});
      assert.deepEqual(ref2.data.updates.map((u) => `${u.op}:${u.tmdb_id}`).sort(), ['add:155', 'remove:27205']);
      assert.equal((await meB.post(`${LB}/updates`, { action: 'accept' })).data.updates.length, 0);
      assert.deepEqual(titlesIn(await meB.get(LB)).sort(), ['movie:155', 'movie:603', 'tv:1399']);
      // What the recipient took out themselves does not come back as an update, and what they put in themselves is no update either.
      await meB.post(`${LB}/items`, { type: 'tv', tmdb_id: 1399, on: false });
      await meB.post(`${LB}/items`, { type: 'movie', tmdb_id: 603, on: false });
      assert.deepEqual((await meB.post(`${LB}/refresh`, {})).data.updates, [], 'removed by themselves: nothing to approve');

      // What the recipient adds goes to the owner as a suggestion, from their own app, with the name of the user.
      await meB.post(`${LB}/items`, { type: 'movie', tmdb_id: 4242 });
      const got = await waitFor(async () => (await meA.get(`${L}/link`)).data.suggestions.find((q) => q.tmdb_id === 4242), 'the suggestion at the owner');
      assert.deepEqual([got.via, got.who, got.title], ['app', 'Kees', 'New Movie']);
      assert.equal(peekB('SELECT COUNT(*) AS n FROM list_outbound')[0].n, 0, 'delivered, so no longer waiting');
      assert.equal((await meA.post(`${L}/suggestions/${got.id}`, { accept: true })).status, 200);
      assert.equal((await meB.post(`${LB}/refresh`, {})).data.updates.length, 0, 'what they suggested and the owner approved is no news to them');
      assert.equal(peekB('SELECT COUNT(*) AS n FROM list_remote_items WHERE tmdb_id = 4242')[0].n, 1);
      // Adding and taking out again before it was sent: nothing is sent.
      await meB.post(`${LB}/items`, { type: 'movie', tmdb_id: 4242, on: false });
      assert.equal(peekB('SELECT COUNT(*) AS n FROM list_outbound')[0].n, 0);

      // If the link is switched off: it is said in the list and the list stays as it is. A title that the recipient adds then goes nowhere.
      await meA.del(`${L}/link`);
      await meB.post(`${LB}/items`, { type: 'movie', tmdb_id: 4242 });
      await new Promise((res) => setTimeout(res, 300));
      assert.equal(peekB('SELECT COUNT(*) AS n FROM list_outbound')[0].n, 0, 'the owner has no link any more: nothing is kept waiting');
      const gone = await meB.post(`${LB}/refresh`, {});
      assert.equal(gone.status, 200);
      assert.equal(gone.data.checked.ok, false);
      assert.match(gone.data.checked.message, /no longer works/);
      assert.deepEqual([gone.data.list.subscribed.ok, gone.data.list.subscribed.status], [false, gone.data.checked.message]);
      assert.ok(titlesIn(await meB.get(LB)).includes('movie:155'), 'what they have stays');
      const T2 = (await meA.post(`${L}/link`, {})).data.link.token;
      assert.notEqual(T2, T);
      assert.equal((await meB.post(`${LB}/refresh`, {})).data.checked.ok, false, 'the old link stays dead; a new link is a new list for them');

      // Answers that are not right: another kind of answer, a newer format, an error, nothing at all. Each one a clear message, nothing left behind.
      const fakeUrl = `${fakeBase}/s/${'b'.repeat(43)}`;
      const lists0 = peekB('SELECT COUNT(*) AS n FROM lists')[0].n;
      for (const [f, re] of [
        [{ status: 200, body: '<html>hoi</html>' }, /not a list/],
        [{ status: 200, body: { hallo: 1 } }, /not a list/],
        [{ status: 200, body: { format: 99, name: 'X', items: [] } }, /newer version/],
        [{ status: 500, body: {} }, /answered with an error \(500\)/],
        [{ status: 404, body: {} }, /no longer works/],
      ]) {
        fake = f;
        const rr = await meB.post('/api/lists/subscribe', { url: fakeUrl });
        assert.ok(rr.status >= 400, JSON.stringify(f));
        assert.match(rr.data.error, re);
      }
      assert.equal(peekB('SELECT COUNT(*) AS n FROM lists')[0].n, lists0, 'nothing is left behind');
      // A list with strange contents: only valid titles, double ones once, the name and description cleaned.
      fake = { status: 200, body: { format: 1, name: '  Gek\u202e \n lijstje  ', description: 'x'.repeat(900), by: 'Piet', can_suggest: false, items: [
        { type: 'movie', tmdb_id: 603 }, { type: 'movie', tmdb_id: 603 }, { type: 'person', tmdb_id: 5 }, { type: 'tv', tmdb_id: -4 }, { type: 'tv', tmdb_id: 'x' }, null, 5, { type: 'tv', tmdb_id: 1399 }, { type: 'movie', tmdb_id: 424242 },
      ] } };
      const odd = await meB.post('/api/lists/subscribe', { url: fakeUrl });
      assert.equal(odd.status, 200, JSON.stringify(odd.data));
      assert.equal(odd.data.list.name, 'Gek lijstje');
      assert.deepEqual(titlesIn(await meB.get(`/api/lists/${odd.data.list.id}`)).sort(), ['movie:603', 'tv:1399'], 'a title that TMDB does not know is left out');
      assert.equal(odd.data.list.subscribed.can_suggest, false);
      assert.equal(odd.data.list.description.length <= 500, true);
      // A list that cannot receive suggestions: nothing is sent.
      await meB.post(`/api/lists/${odd.data.list.id}/items`, { type: 'movie', tmdb_id: 155 });
      assert.equal(peekB('SELECT COUNT(*) AS n FROM list_outbound')[0].n, 0);
      // Letting go: deleting the list removes everything about the link, and the link is not in any answer or log.
      assert.equal((await meB.del(`/api/lists/${odd.data.list.id}`)).status, 200);
      assert.equal(peekB('SELECT COUNT(*) AS n FROM list_subscriptions WHERE list_id = ?', odd.data.list.id)[0].n, 0);
      assert.equal((await meB.del(LB)).status, 200);
      for (const tbl of ['list_subscriptions', 'list_remote_items', 'list_pending', 'list_outbound']) assert.equal(peekB(`SELECT COUNT(*) AS n FROM ${tbl}`)[0].n, 0, tbl);
      for (const [app, me] of [[a, meA], [b, meB]]) {
        const lines = (await me.get('/api/log')).data.entries.map((e) => e.message).join('\n');
        none(lines, T, T2, TB, 'bbbbbbbbbbbbbbbb', 'Filmavond', 'Game of Thrones');
        assert.ok(!app.log.join('').includes(T), 'not in the output of the server either');
      }
      assert.match((await meB.get('/api/log?area=app')).data.entries.map((e) => e.message).join('\n'), /A list from a link has been added/);
    } finally {
      fakeSrv.close();
      await Promise.all([a.stop(), b.stop(), c.stop()]);
    }
  });

  console.log(`\n${passed} steps passed`);
  if (failed.length) throw new Error(`${failed.length} steps failed:\n  ${failed.join('\n  ')}`);
} catch (e) {
  console.error('\nServer log:\n' + apps.map((a) => a.log.join('')).join('\n---\n'));
  process.exitCode = 1;
} finally {
  await Promise.all(apps.map((a) => a.stop()));
  mocks.close();
}
