import { tx } from './db.js';
import { pool } from './http.js';
import { words, subset } from './match.js';
import { NO_LOG } from './applog.js';
import { t, tn, fmtNum } from './i18n.js';
import { kodiOn, kodiName, jellyfinOn, jellyfinName } from './config.js';
import { KODI_IDS, isKodi, seenColumn } from './kodi-ids.js';
import { JELLYFIN_IDS, isJellyfin } from './jellyfin-ids.js';
import { isOffline } from './usersync.js';
import { nextSlot } from './schedule.js';

const ORDER = ['plex', ...JELLYFIN_IDS, ...KODI_IDS, 'radarr', 'sonarr', 'iptv', 'watch', 'writeback'];
const LABELS = { plex: 'Plex', radarr: 'Radarr', sonarr: 'Sonarr', iptv: 'IPTV', watch: t('Watch status'), writeback: t('Write back'), tmdb: 'TMDB' };
// The name of a source as the person gave it (a Kodi can be called Living room, a Jellyfin Parents).
const nameOf = (k) => (isKodi(k) ? kodiName(k) : isJellyfin(k) ? jellyfinName(k) : LABELS[k]);

export function createSync({ db, cfg, enabled, tmdb, arr, iptv, plex, jellyfins, kodis, users, userSync, writeback, unlinked, log = NO_LOG, scheduleTickMs = 60e3 }) {
  const status = { running: false, progress: '', started_at: null, sources: {}, queue: [], current: null };
  let planned = false; // true while the IPTV update at the set time runs
  // With getters, so that a connection that is switched on or off in Settings counts right away.
  const available = {
    get plex() { return enabled.plex; },
    get radarr() { return enabled.radarr; },
    get sonarr() { return enabled.sonarr; },
    get iptv() { return enabled.iptv || iptv.hasSources(); }, // the provider from Settings and/or users' sources
    get watch() { return enabled.plex || enabled.jellyfin || enabled.kodi; }, // watch status and resume points of all users
    get writeback() { return enabled.plex || enabled.jellyfin || enabled.kodi; }, // write changes to Plex, Jellyfin and Kodi
  };
  for (const id of KODI_IDS) Object.defineProperty(available, id, { get: () => kodiOn(id), enumerable: true });
  for (const id of JELLYFIN_IDS) Object.defineProperty(available, id, { get: () => jellyfinOn(id), enumerable: true });

  const insLib = db.prepare(
    `INSERT INTO library(type, tmdb_id, source, ext_id, added_at, seen_at) VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(type, tmdb_id, source) DO UPDATE SET ext_id = excluded.ext_id, seen_at = excluded.seen_at,
       added_at = COALESCE(library.added_at, excluded.added_at)`,
  );
  const delStale = db.prepare('DELETE FROM library WHERE source = ? AND seen_at < ?');
  const insArr = db.prepare(
    'INSERT OR REPLACE INTO arr(type, tmdb_id, arr_id, monitored, has_file, file_count, episode_count) VALUES(?, ?, ?, ?, ?, ?, ?)',
  );
  const logRow = db.prepare('INSERT INTO sync_log(source, started_at, finished_at, ok, message) VALUES(?, ?, ?, ?, ?)');

  // Last outcome per source from earlier runs.
  for (const r of db
    .prepare('SELECT source, finished_at, ok, message FROM sync_log WHERE id IN (SELECT MAX(id) FROM sync_log GROUP BY source)')
    .all()) {
    status.sources[r.source] = { ok: !!r.ok, message: r.message, at: r.finished_at };
  }

  const progress = (msg) => {
    status.progress = msg;
  };

  async function resolveTmdb(type, ids) {
    if (ids.tmdb) return ids.tmdb;
    if (type === 'tv' && ids.tvdb) {
      const id = await tmdb.findByTvdb(ids.tvdb);
      if (id) return id;
    }
    if (ids.imdb) return tmdb.findByImdb(ids.imdb, type);
    return null;
  }

  // Kodi fills in the numbers through its scraper and that sometimes goes wrong: a TVDB number stored as a TMDB number points at a
  // completely different title at TMDB (for example Tour of Duty, TVDB 71373, is "Hot Girls Wanted: Turned On" at TMDB). That is why for
  // Kodi we compare the title (and the year) with what TMDB has under that number.
  const sameTitle = (mine, theirs) => {
    const a = [mine.title, mine.originalTitle].map(words).filter((w) => w.length);
    const b = [theirs.title, theirs.original_title].map(words).filter((w) => w.length);
    return a.some((x) => b.some((y) => subset(x, y) || subset(y, x)));
  };
  const sameYear = (mine, theirs) => !mine.year || !theirs.year || Math.abs(mine.year - theirs.year) <= 1;

  const knownTitle = db.prepare('SELECT title, original_title, year FROM titles WHERE type = ? AND tmdb_id = ?');
  const FROM = { tmdb: t('TMDB number'), tvdb: t('TVDB number'), imdb: t('IMDb number') };

  // Returns { id, wrong }: the checked TMDB number (or null) and, if a number from Kodi was wrong, which one and for which title.
  async function resolveChecked(type, item) {
    const ids = item.ids;
    if (!item.title) return { id: await resolveTmdb(type, ids), wrong: null }; // no title to compare with
    const candidates = [];
    // If two numbers of different kinds point to the same title, that is more certain than a deviating name in Kodi.
    const add = (id, from) => {
      if (!id) return;
      const known = candidates.find((c) => c.id === id);
      if (known) known.votes++;
      else candidates.push({ id, from, value: ids[from], votes: 1 });
    };
    add(ids.tmdb, 'tmdb');
    if (type === 'tv' && ids.tvdb) add(await tmdb.findByTvdb(ids.tvdb).catch(() => null), 'tvdb');
    if (ids.imdb) add(await tmdb.findByImdb(ids.imdb, type).catch(() => null), 'imdb');
    const tried = [];
    for (const c of candidates) {
      let d = knownTitle.get(type, c.id); // already known from an earlier sync: no request needed
      if (!d) {
        try {
          d = await tmdb.details(type, c.id);
        } catch (e) {
          if (e?.status === 404) { tried.push({ ...c, title: null }); continue; } // does not exist at TMDB
          return { id: candidates[0].id, wrong: null }; // fault at TMDB: do not check, the next sync does it again
        }
      }
      if (c.votes >= 2 || (sameTitle(item, d) && sameYear(item, d))) return { id: c.id, wrong: tried[0] || null };
      tried.push({ ...c, title: d.title });
    }
    // None of the numbers is right: search by title and year, and only take a hit that really matches.
    try {
      for (const q of [item.title, item.originalTitle].filter(Boolean)) {
        const hit = (await tmdb.search(q)).results.find((r) => r.type === type && sameTitle(item, r) && sameYear(item, r));
        if (hit) return { id: hit.tmdb_id, wrong: tried[0] || null };
      }
    } catch { /* searching fails: then no link rather than a wrong one */ }
    return { id: null, wrong: tried[0] || null };
  }

  // Writes what is on Plex or Jellyfin to the library. Who watched what happens in the "watch" step.
  async function applyLibrary(source, data) {
    progress(t('{v1}: linking to TMDB', { v1: nameOf(source) }));
    // Only Kodi is checked; Plex and Jellyfin give reliable numbers.
    const check = isKodi(source);
    const byName = []; // titles without a usable number, found by name and year
    const resolve = async (type, item) => {
      const chosen = unlinked.chosen(type, item); // what the administrator chose comes first
      if (chosen) return { id: chosen, wrong: null };
      const res = check ? await resolveChecked(type, item) : { id: await resolveTmdb(type, item.ids), wrong: null };
      if (res.id) return res;
      const id = await unlinked.byName(type, item);
      if (id) byName.push(`"${item.title}"`);
      return { ...res, id };
    };
    const movieRes = await pool(data.movies, 8, (m) => resolve('movie', m));
    const showRes = await pool(data.shows, 8, (s) => resolve('tv', s));
    const t0 = Date.now();
    let unmatched = 0;
    const fixed = []; // titles of which the number from Kodi was wrong
    const skipped = []; // titles for which no right number could be found
    const noIds = []; // titles without a usable number in Kodi
    const oldMap = new Map(
      db.prepare('SELECT type, tmdb_id, ext_id FROM library WHERE source = ?').all(source).map((r) => [`${r.type}:${r.ext_id}`, r.tmdb_id]),
    );
    const staleIds = new Map(); // `${type}:${tmdb_id}` -> earlier (wrongly) linked, no longer now
    const note = (type, item, res) => {
      if (!res?.id && !res?.wrong && item.title) noIds.push(`"${item.title}"`);
      if (!res?.wrong) return;
      const w = res.wrong;
      const was = t('Kodi gave {from} {value}', { from: FROM[w.from], value: w.value }) + (w.title ? t(', at TMDB that is "{title}"', { title: w.title }) : t(', that does not exist at TMDB'));
      (res.id ? fixed : skipped).push(`"${item.title}" (${was})`);
    };
    tx(db, () => {
      data.movies.forEach((m, i) => {
        const res = movieRes[i];
        note('movie', m, res);
        const old = oldMap.get(`movie:${m.ref}`);
        if (old && old !== res?.id) staleIds.set(`movie:${old}`, ['movie', old]);
        if (!res?.id) return unmatched++;
        insLib.run('movie', res.id, source, m.ref, m.addedAt ?? t0, t0);
      });
      data.shows.forEach((s, i) => {
        const res = showRes[i];
        note('tv', s, res);
        const old = oldMap.get(`tv:${s.ref}`);
        if (old && old !== res?.id) staleIds.set(`tv:${old}`, ['tv', old]);
        if (!res?.id) return unmatched++;
        insLib.run('tv', res.id, source, s.ref, s.addedAt ?? t0, t0);
      });
      delStale.run(source, t0);
      // What is left without a link: the administrator can choose the right title (Settings, Connections).
      unlinked.replace(source, [
        ...data.movies.filter((m, i) => !movieRes[i]?.id).map((item) => ({ type: 'movie', item })),
        ...data.shows.filter((s, i) => !showRes[i]?.id).map((item) => ({ type: 'tv', item })),
      ]);
      // What was earlier taken over from Kodi for a title that Kodi is no longer linked to belonged to another title (the episodes of Tour
      // of Duty were for example marked as watched at Turned On). We remove that. What the user marked themselves or what came from Plex or
      // Jellyfin stays.
      if (check) {
        for (const [type, id] of staleIds.values()) {
          if (db.prepare('SELECT 1 FROM library WHERE type = ? AND tmdb_id = ? AND source = ?').get(type, id, source)) continue;
          db.prepare('DELETE FROM watched WHERE type = ? AND tmdb_id = ? AND source = ?').run(type, id, source);
          // Resume points that only came from this Kodi (no other server has seen this title).
          const others = ['plex', ...JELLYFIN_IDS, ...KODI_IDS].filter((x) => x !== source).map((x) => `${seenColumn(x)} IS NULL`).join(' AND ');
          db.prepare(`DELETE FROM progress WHERE type = ? AND tmdb_id = ? AND ${seenColumn(source)} IS NOT NULL AND ${others}`).run(type, id);
        }
      }
    });
    const total = data.movies.length + data.shows.length;
    const list = (a) => `${a.slice(0, 3).join('; ')}${a.length > 3 ? t(' and more') : ''}`;
    // The message only names a few; the server log (journalctl for the app's service) has them all.
    if (fixed.length || skipped.length || noIds.length) {
      console.log(t('[sync] {name}: {fixed} numbers fixed, {skipped} skipped', { name: nameOf(source), fixed: fixed.length, skipped: skipped.length + noIds.length }));
      for (const x of fixed) console.log(t('[sync] {name} fixed: {x}', { name: nameOf(source), x }));
      for (const x of skipped) console.log(t('[sync] {name} skipped: {x}', { name: nameOf(source), x }));
      for (const x of noIds) console.log(t('[sync] {name} without number: {x}', { name: nameOf(source), x }));
      // These are titles from the administrator's own library (no viewing behaviour): handy for seeing why a title is wrong.
      log.add('info', 'sync', t('{v1}: {length} numbers fixed, {length2} skipped because the number belongs to another title, {length3} without number', { v1: nameOf(source), length: fixed.length, length2: skipped.length, length3: noIds.length }), {
        fixed: fixed.slice(0, 40), skipped: skipped.slice(0, 40), no_number: noIds.slice(0, 40),
      });
    }
    if (byName.length) log.add('info', 'sync', t('{v1}: {n} titles without a number linked by name and year', { v1: nameOf(source), n: byName.length }), { names: byName.slice(0, 40) });
    // Titles that are in the library of the server but are not there as a file are left out: a request that has not been downloaded yet
    // belongs under Requested, not in the library.
    const noFile = data.noFile || [];
    if (noFile.length) {
      log.add('info', 'sync', tn(noFile.length, '{v1}: {n} title without a file is not counted in the library', '{v1}: {n} titles without a file are not counted in the library', { v1: nameOf(source) }), { names: noFile.slice(0, 40) });
    }
    return t('{matched} of {total} titles linked', { matched: total - unmatched, total })
      + (noFile.length ? tn(noFile.length, '. {n} title without a file is not counted: {list}', '. {n} titles without a file are not counted: {list}', { list: list(noFile.map((x) => `"${x}"`)) }) : '')
      + (unmatched ? t(', {unmatched} without TMDB link skipped{names}', { unmatched, names: noIds.length ? ` (${list(noIds)})` : '' }) : '')
      + (fixed.length ? tn(fixed.length, '. {n} wrong number fixed from Kodi: {list}', '. {n} wrong numbers fixed from Kodi: {list}', { list: list(fixed) }) : '')
      + (skipped.length ? t('. Skipped because the number from Kodi belongs to another title: {v1}', { v1: list(skipped) }) : '');
  }

  // A user who is linked by name to a Jellyfin user (for example from the old .env) now gets their id. Per Jellyfin server.
  async function adoptJellyfinNames() {
    for (const server of JELLYFIN_IDS.filter(jellyfinOn)) {
      const todo = users.all().map((u) => ({ u, link: users.jellyfinLink(u, server) })).filter((x) => x.link && !x.link.id && x.link.name);
      if (!todo.length) continue;
      const list = await jellyfins[server].users();
      for (const { u, link } of todo) {
        const hit = list.find((x) => x.name.toLowerCase() === link.name.toLowerCase());
        if (hit) users.setJellyfinId(u.id, hit.id, hit.name, server);
      }
    }
  }

  let forced = new Set(); // sources that were requested on purpose (and so may not be skipped)
  // The library of one Kodi. A Kodi that does not answer (a tablet that is off) is not a failure: its titles stay as they were.
  const kodiJob = (id) => async () => {
    try {
      return await applyLibrary(id, await kodis[id].fetchLibrary(progress));
    } catch (e) {
      if (!isOffline(e)) throw e;
      return { ok: true, message: t('{name} does not answer (is Kodi on?). Its library is read again at the next sync.', { name: kodiName(id) }) };
    }
  };
  const jobs = {
    ...Object.fromEntries(KODI_IDS.map((id) => [id, kodiJob(id)])),
    ...Object.fromEntries(JELLYFIN_IDS.map((id) => [id, async () => applyLibrary(id, await jellyfins[id].fetchLibrary(progress))])),
    async plex() {
      return applyLibrary('plex', await plex.fetchLibrary(progress));
    },
    async radarr() {
      progress(t('Radarr: reading movies'));
      const list = await arr.listMovies();
      tx(db, () => {
        db.exec("DELETE FROM arr WHERE type = 'movie'");
        for (const m of list) insArr.run('movie', m.tmdb, m.id, m.monitored ? 1 : 0, m.hasFile ? 1 : 0, m.hasFile ? 1 : 0, 1);
      });
      return tn(list.length, '{n} movie', '{n} movies');
    },
    async sonarr() {
      progress(t('Sonarr: reading series'));
      const list = await arr.listSeries();
      const ids = await pool(list, 6, (s) => s.tmdb || (s.tvdb ? tmdb.findByTvdb(s.tvdb) : null));
      let skipped = 0;
      tx(db, () => {
        db.exec("DELETE FROM arr WHERE type = 'tv'");
        list.forEach((s, i) => {
          if (!ids[i]) return skipped++;
          insArr.run('tv', ids[i], s.id, s.monitored ? 1 : 0, s.files > 0 ? 1 : 0, s.files, s.episodes);
        });
      });
      return t('{n} series', { n: list.length - skipped }) + (skipped ? t(', {skipped} without TMDB link skipped', { skipped }) : '');
    },

    // The movie and series list of the IPTV provider. That list is big and changes slowly, and a provider blocks whoever asks too often:
    // an ordinary sync (the Sync button, the hourly timer) does not read it at all. It is read once a day at a fixed time (see
    // `dailyIptv`), or when someone asks for "iptv" on purpose (the button in Settings, the API), and then never within half an hour of
    // the previous attempt.
    async iptv() {
      return iptv.refresh(progress, planned ? { planned } : { force: forced.has('iptv') });
    },

    // Watch status and resume point of each user, merged from Plex and Jellyfin.
    async watch() {
      // First what is still open from a previous round. Otherwise this round would undo a failed change again.
      await writeback.flush();
      const notes = [];
      const problems = [];
      try {
        await adoptJellyfinNames();
      } catch (e) {
        problems.push(t('Jellyfin users: {message}', { message: e.message }));
      }
      for (const u of users.all()) {
        progress(t('Watch status of {name}', { name: u.name }));
        const user = users.get(u.id);
        if (!(enabled.plex && user.plex_token) && !JELLYFIN_IDS.some((id) => jellyfinOn(id) && users.jellyfinLink(user, id)?.id) && !(enabled.kodi && user.kodi)) {
          notes.push(t('{name}: not linked to Plex, Jellyfin or Kodi', { name: user.name }));
          continue;
        }
        const r = await userSync.run(user, progress);
        notes.push(t('{name}: {imported} newly watched, {moved} resume points updated', { name: user.name, imported: r.imported, moved: r.moved })
          + (r.offline?.length ? t(' ({names} did not answer, read again next time)', { names: r.offline.join(', ') }) : ''));
        for (const e of r.errors) problems.push(`${user.name}: ${e}`);
      }
      const text = notes.join(' · ');
      return problems.length ? { ok: false, message: `${problems.join(' · ')} (${text})` } : text;
    },

    async writeback() {
      progress(t('Writing changes to Plex, Jellyfin and Kodi'));
      const r = await writeback.flush();
      const wait = r.waiting?.length ? t(' ({names} did not answer, the changes wait there)', { names: r.waiting.join(', ') }) : '';
      const base = (r.done ? t('{done} titles updated ({writes} changes)', { done: r.done, writes: r.writes }) : t('Nothing to update')) + wait;
      if (!r.failed.length) return base;
      const errors = [...new Set(r.failed.map((f) => `${f.user}, ${f.error}`))].slice(0, 3);
      return { ok: false, message: t('{base}. Failed, will be retried: {v2}', { base, v2: errors.join(' · ') }) };
    },
  };

  // Fetch TMDB details for what has no title yet, and refresh what is due (streaming services, release data).
  async function hydrate() {
    const missing = db
      .prepare(
        `SELECT type, tmdb_id FROM (
           SELECT type, tmdb_id FROM library UNION SELECT type, tmdb_id FROM arr
           UNION SELECT type, tmdb_id FROM watched UNION SELECT type, tmdb_id FROM watchlist
           UNION SELECT type, tmdb_id FROM progress
         ) k WHERE NOT EXISTS (SELECT 1 FROM titles t WHERE t.type = k.type AND t.tmdb_id = k.tmdb_id)`,
      )
      .all();
    // Only titles that someone follows need to stay fresh: watchlist, a list of their own, Sonarr/Radarr, halfway, or a series of which something was watched.
    const stale = db
      .prepare(
        `SELECT t.type, t.tmdb_id FROM titles t
         WHERE t.refresh_after < ? AND (
              EXISTS (SELECT 1 FROM watchlist w WHERE w.type = t.type AND w.tmdb_id = t.tmdb_id)
           OR EXISTS (SELECT 1 FROM list_items i WHERE i.type = t.type AND i.tmdb_id = t.tmdb_id)
           OR EXISTS (SELECT 1 FROM arr a WHERE a.type = t.type AND a.tmdb_id = t.tmdb_id)
           OR EXISTS (SELECT 1 FROM progress p WHERE p.type = t.type AND p.tmdb_id = t.tmdb_id)
           OR (t.type = 'tv' AND EXISTS (SELECT 1 FROM watched w WHERE w.type = 'tv' AND w.tmdb_id = t.tmdb_id)))
         ORDER BY t.refresh_after LIMIT 400`,
      )
      .all(Date.now());
    const todo = [...missing, ...stale];
    let done = 0;
    let failed = 0;
    const reasons = new Map(); // reason -> { n, example }
    const notFound = []; // titles that TMDB does not (any more) know
    await pool(todo, 6, async (tt) => {
      try {
        await tmdb.ensureTitle(tt.type, tt.tmdb_id);
      } catch (e) {
        // A 404 means: this number does not exist at TMDB (often a wrong number in Radarr, Sonarr or Kodi). That is not a fault.
        if (e?.status === 404) notFound.push(`${tt.type === 'movie' ? t('movie') : t('show')} ${tt.tmdb_id}`);
        else {
          failed++;
          const why = String(e?.message || t('unknown error')).replace(/\s+/g, ' ').slice(0, 160);
          const cur = reasons.get(why) || { n: 0, example: `${tt.type === 'movie' ? t('movie') : t('show')} ${tt.tmdb_id}` };
          cur.n++;
          reasons.set(why, cur);
        }
      }
      progress(t('Fetching titles ({done}/{total})', { done: ++done, total: todo.length }));
    });
    const errors = [...reasons].sort((a, b) => b[1].n - a[1].n).slice(0, 3).map(([why, v]) => t('{n}× {why} (for example {example})', { n: v.n, why, example: v.example }));
    return { total: todo.length, failed, errors, notFound };
  }

  function record(name, ok, message, started, quiet = false) {
    const finished = Date.now();
    status.sources[name] = { ok, message, at: finished };
    logRow.run(name, started, finished, ok ? 1 : 0, message);
    // IPTV logs more extensively itself (see iptv.js). Here only the outcome; a check that did nothing (at most once a day) is noise.
    log.add(ok ? (quiet ? 'debug' : 'info') : 'warn', 'sync', (ok ? t('{name}: done after {seconds} s: {message}', { name: nameOf(name) || name, seconds: fmtNum((finished - started) / 1000, 1), message }) : t('{name}: failed after {seconds} s: {message}', { name: nameOf(name) || name, seconds: fmtNum((finished - started) / 1000, 1), message })));
  }

  async function job(only, atSetTime = false) {
    forced = new Set(only || []);
    planned = atSetTime;
    try {
      // IPTV is only read when it is asked for by name (the update button, the daily time), never as part of "everything".
      const wanted = (n) => (n === 'iptv' ? !!only?.includes('iptv') : !only || only.includes(n) || (n === 'writeback' && only.includes('watch')));
      status.queue = [...ORDER.filter((n) => available[n] && wanted(n)), ...(enabled.tmdb ? ['tmdb'] : [])];
      // A Jellyfin or Kodi that is no longer set up (the address was removed) takes its titles with it: otherwise they would stay in the
      // library for good. Set up again, the next sync reads them back.
      if (!only) {
        for (const id of [...JELLYFIN_IDS, ...KODI_IDS].filter((x) => !available[x])) {
          if (db.prepare('DELETE FROM library WHERE source = ?').run(id).changes) unlinked.replace(id, []);
        }
      }
      for (const name of status.queue.filter((n) => n !== 'tmdb')) {
        status.current = name;
        status.progress = '';
        const started = Date.now();
        if (!enabled.tmdb) {
          record(name, false, t('TMDB_API_KEY is missing'), started);
          continue;
        }
        try {
          const out = await jobs[name]();
          if (typeof out === 'string') record(name, true, out, started);
          else record(name, out.ok, out.message, started, !!out.skipped);
        } catch (e) {
          record(name, false, e.message || t('Unknown error'), started);
        }
      }
      if (enabled.tmdb) {
        status.current = 'tmdb';
        status.progress = '';
        const started = Date.now();
        try {
          const r = await hydrate();
          const nf = r.notFound.length
            ? tn(r.notFound.length, '. {n} title no longer exists at TMDB (404), look that number up on themoviedb.org: {ids}{more}', '. {n} titles no longer exist at TMDB (404), look those numbers up on themoviedb.org: {ids}{more}', { ids: r.notFound.slice(0, 5).join(', '), more: r.notFound.length > 5 ? t(' and more') : '' })
            : '';
          if (r.failed) {
            const message = t('{failed} of {total} titles not fetched: {v3}{nf}', { failed: r.failed, total: r.total, v3: r.errors.join(' · '), nf });
            record('tmdb', false, message, started); // also reaches the server log through the log
          } else if (r.total) {
            record('tmdb', true, t('{n} titles updated{rest}', { n: r.total - r.notFound.length, rest: nf }), started);
          }
        } catch (e) {
          record('tmdb', false, e.message, started);
        }
      }
    } finally {
      status.running = false;
      status.current = null;
      status.progress = '';
    }
  }

  function run(only, { planned: atSetTime = false } = {}) {
    if (status.running) return { started: false };
    status.running = true;
    status.started_at = Date.now();
    status.progress = t('Starting');
    status.queue = [];
    status.current = null;
    log.add('info', 'sync', t('Sync started ({what})', { what: only ? only.join(', ') : t('everything') }));
    job(only, atSetTime).then(() => log.add('debug', 'sync', t('Synchronisation finished')));
    return { started: true };
  }

  // Every IPTV list is read at its own times (and if the server was off then: as soon as it runs again), once each time. A list that was read
  // since then (also by hand) is not read again; a failed attempt counts as an attempt, so it is not repeated until the next time.
  function dailyIptv() {
    if (status.running || !available.iptv || !enabled.tmdb || !iptv.due()) return;
    log.add('info', 'sync', t('IPTV update at the set time'));
    run(['iptv'], { planned: true });
  }
  let daily = null;
  function startDaily() {
    if (daily) return;
    daily = setInterval(dailyIptv, scheduleTickMs);
    daily.unref();
  }

  // Schedules the automatic sync. Can be called again after a change of the interval or the connections.
  let timer = null;
  function start() {
    startDaily();
    clearTimeout(timer);
    timer = null;
    if (!ORDER.some((n) => available[n])) return;
    const last = Math.max(0, ...Object.values(status.sources).map((s) => s.at || 0));
    const interval = cfg.syncMinutes * 60e3;
    if (!interval) return;
    const wait = Math.max(3000, last + interval - Date.now());
    const tick = () => {
      run();
      timer = setTimeout(tick, interval);
      timer.unref();
    };
    timer = setTimeout(tick, wait);
    timer.unref();
  }

  return {
    run,
    start,
    resolve: resolveChecked, // which title is this, going by what Kodi knows about it
    status: () => ({
      running: status.running,
      progress: status.progress,
      started_at: status.started_at,
      sources: status.sources,
      queue: status.running ? status.queue : [], // what is read in this run, in this order
      current: status.current,
      step: status.running ? status.queue.indexOf(status.current) + 1 : 0,
      steps: status.running ? status.queue.length : 0,
      configured: ORDER.filter((n) => available[n]),
      iptv_schedule: available.iptv ? { at: cfg.iptv.refreshAt, next: nextSlot(cfg.iptv.refreshAt) } : null,
      writeback: writeback.status(),
    }),
  };
}
