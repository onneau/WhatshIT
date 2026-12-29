import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createActivity } from './activity.js';
import { tx } from './db.js';
import { httpError } from './http.js';
import { words } from './match.js';
import { nameAndYear } from './unlinked.js';
import { t } from './i18n.js';

// Checks the folders of the file server against Plex, Jellyfin, Kodi, Radarr and Sonarr: which folders have no video, which are missing at a
// server, and which are a series between the films. The check only reads names. A folder that no server has can be linked to a title
// (file_links); its files can then be played in Kodi or a player on your device, straight from here (/files/..., with a signed address like
// that of IPTV). Nothing is ever written, so the folders can be mounted read-only. Everything is read one after the other: a file server that does not answer then holds at most one thread.

const VIDEO = /\.(mkv|mp4|m4v|avi|mov|wmv|mpe?g|ts|m2ts|vob|webm|iso|divx|flv|ogm)$/i;
const EXTRA = /(^|[\s._-])(sample|trailer)([\s._-]|$)/i;
const EPISODE = /(s\d{1,2}[\s._-]*e\d{1,3}|(^|\D)\d{1,2}x\d{2}(\D|$)|(^|[^a-z])(aflevering|afl|episode|ep)[\s._-]*\d{1,3})/i; // i18n-ignore: words in file names
const SKIP = /^([.@#$]|lost\+found$)/; // hidden, @eaDir and #recycle of a Synology
const NAMES = { movie: /^(movies?|films?)$/i, tv: /^(series|tv|tv[\s._-]?shows?|shows)$/i };
const MAX_FILES = 300;
const LINK_FILES = 2000;
const TTL = 24 * 3600; // seconds that an address works
const MIME = { mkv: 'video/x-matroska', ts: 'video/mp2t', m2ts: 'video/mp2t', avi: 'video/x-msvideo', webm: 'video/webm', mov: 'video/quicktime', wmv: 'video/x-ms-wmv', mpg: 'video/mpeg', mpeg: 'video/mpeg', vob: 'video/mpeg', flv: 'video/x-flv', ogm: 'video/ogg' };
const natural = new Intl.Collator('en', { numeric: true }).compare;

// Which episode is a file? S01E02 and 1x02 say it all; "Episode 2" has no season: that comes from a folder such as "Season 2" (or Dutch
// "Seizoen 2"), otherwise from the link. Null if the name says nothing.
export function episodeOf(rel, season = 1) {
  const name = path.posix.basename(rel);
  const m = /s(\d{1,2})[\s._-]*e(\d{1,3})/i.exec(name) || /(?:^|\D)(\d{1,2})x(\d{2,3})(?:\D|$)/i.exec(name);
  if (m) return { season: Number(m[1]), episode: Number(m[2]) };
  const e = /(?:^|[^a-z])(?:aflevering|afl|episode|ep)[\s._-]*(\d{1,3})(?:\D|$)/i.exec(name); // i18n-ignore: words in file names
  if (!e) return null;
  const s = /(?:^|\/)(?:season|seizoen|s)[\s._-]*(\d{1,2})(?:\/|$)/i.exec(path.posix.dirname(rel)); // i18n-ignore: words in folder names
  return { season: s ? Number(s[1]) : season, episode: Number(e[1]) };
}

const fold = (s) => String(s || '').normalize('NFC').toLowerCase();
const parts = (p) => String(p || '').split(/[\\/]+/).filter(Boolean).map(fold);
const nameKey = (x) => {
  const { title, year } = nameAndYear(x);
  return year ? `${words(title).join(' ')}|${year}` : null;
};

export function createFiles({ db, cfg, log, tmdb, servers, arrs }) {
  const state = { running: false, progress: null, result: null, error: null };
  const track = createActivity();

  // The key for the signed addresses, kept in the database so that an address survives a restart.
  db.exec('CREATE TABLE IF NOT EXISTS file_secret (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL)');
  db.prepare("INSERT OR IGNORE INTO file_secret(id, value) VALUES(1, ?)").run(crypto.randomBytes(32).toString('hex'));
  const secret = db.prepare("SELECT value FROM file_secret WHERE id = 1").get().value;
  const linksOf = db.prepare('SELECT * FROM file_links WHERE type = ? AND tmdb_id = ? ORDER BY path');
  const linkById = db.prepare('SELECT * FROM file_links WHERE id = ?');
  const allLinks = db.prepare(`SELECT k.*, t.title AS tmdb_title, t.year AS tmdb_year FROM file_links k
    LEFT JOIN titles t ON t.type = k.type AND t.tmdb_id = k.tmdb_id ORDER BY k.title COLLATE NOCASE`);
  const linkedView = () => allLinks.all().map((k) => ({ id: k.id, name: k.title, type: k.type, tmdb_id: k.tmdb_id, tmdb_title: k.tmdb_title, tmdb_year: k.tmdb_year, season: k.type === 'tv' ? k.season : null }));

  // Takes a link away, and the title out of the library if no other folder has it.
  const dropLink = (k) => tx(db, () => {
    db.prepare('DELETE FROM file_links WHERE id = ?').run(k.id);
    const left = linksOf.get(k.type, k.tmdb_id);
    if (left) db.prepare("UPDATE library SET ext_id = ? WHERE type = ? AND tmdb_id = ? AND source = 'files'").run(left.path, k.type, k.tmdb_id);
    else db.prepare("DELETE FROM library WHERE type = ? AND tmdb_id = ? AND source = 'files'").run(k.type, k.tmdb_id);
  });

  const dirsIn = async (dir) => (await fs.readdir(dir, { withFileTypes: true })).filter((e) => !SKIP.test(e.name));
  const isDir = async (dir, e) => e.isDirectory() || (e.isSymbolicLink() && !!(await fs.stat(path.join(dir, e.name)).catch(() => null))?.isDirectory());

  // The folders with films and series: what is filled in under Settings, otherwise the first ones with a usual name below the media folder.
  async function folders() {
    const out = { movie: cfg.files.movies, tv: cfg.files.series };
    if (out.movie.length && out.tv.length) return out;
    let level = [cfg.files.root];
    let seen = 0;
    for (let depth = 0; depth < 4 && level.length; depth++) {
      const next = [];
      for (const dir of level) {
        if (++seen > 500) return out;
        for (const e of await dirsIn(dir).catch(() => [])) {
          if (!(await isDir(dir, e))) continue;
          const full = path.join(dir, e.name);
          const kind = Object.keys(NAMES).find((k) => NAMES[k].test(e.name));
          if (kind && !out[kind].length) out[kind] = [full];
          else if (!kind) next.push(full);
        }
      }
      if (out.movie.length && out.tv.length) break;
      level = next;
    }
    return out;
  }

  // The video files in a folder, a few levels deep (seasons, BDMV), as paths from that folder. enough = stop after this many.
  async function videos(dir, enough, depth = 3, at = '') {
    const found = [];
    for (const e of await dirsIn(dir)) {
      if (found.length >= enough) break;
      if (await isDir(dir, e)) {
        if (depth > 0) found.push(...await videos(path.join(dir, e.name), enough - found.length, depth - 1, `${at}${e.name}/`));
      } else if (VIDEO.test(e.name) && !EXTRA.test(e.name)) found.push(at + e.name);
    }
    return found;
  }

  // What a server has, so that a folder can be looked up in it: by the path, or by name and year if the server does not give a path.
  function index(items) {
    const segments = new Set();
    const names = new Set();
    for (const x of items) {
      if (x.path) for (const p of parts(x.path)) segments.add(p);
      else {
        const k = nameKey(x);
        if (k) names.add(k);
      }
    }
    return (name) => segments.has(fold(name)) || names.has(nameKey({ title: name }) || '-');
  }

  async function scan() {
    const dirs = await folders();
    if (!dirs.movie.length && !dirs.tv.length) {
      throw httpError(409, t('No folder with films or series found below {root}. Is the folder of your file server mounted there?', { root: cfg.files.root }));
    }
    const notes = [];
    const has = []; // [{ id, name, movie(name), tv(name) }]
    for (const s of servers()) {
      state.progress = t('Reading {name}', { name: s.name });
      try {
        const lib = await s.read();
        has.push({ id: s.id, name: s.name, movie: index(lib.movies), tv: index(lib.shows) });
      } catch (e) {
        notes.push(t('{name} did not answer and was left out: {message}', { name: s.name, message: e.message }));
      }
    }
    const follow = { movie: [], tv: [] };
    for (const a of arrs()) {
      state.progress = t('Reading {name}', { name: a.name });
      try {
        follow[a.type] = (await a.read()).map((x) => ({ id: x.id, folder: parts(x.path).at(-1) || null, key: nameKey(x) }));
      } catch (e) {
        notes.push(t('{name} did not answer and was left out: {message}', { name: a.name, message: e.message }));
      }
    }

    const items = [];
    const linked = new Map(allLinks.all().map((k) => [k.path, k]));
    let total = 0;
    for (const type of ['movie', 'tv']) {
      for (const root of dirs[type]) {
        let list;
        try {
          list = await dirsIn(root);
        } catch (e) {
          notes.push(t('The folder {dir} cannot be read ({code})', { dir: root, code: e.code || e.message }));
          continue;
        }
        // A linked folder that is gone (moved or removed): then the link goes too. Not if the whole folder is empty: that is a mount that is down.
        if (list.length) {
          for (const k of linked.values()) {
            if (path.dirname(k.path) !== path.normalize(root) || list.some((e) => e.name === path.basename(k.path))) continue;
            dropLink(k);
            notes.push(t('"{title}" is no longer there, so its link has been removed', { title: k.title }));
          }
        }
        for (const e of list) {
          const folder = await isDir(root, e);
          if (!folder && !(VIDEO.test(e.name) && !EXTRA.test(e.name))) continue;
          total++;
          if (total % 25 === 1) state.progress = t('Checking folders: {n}', { n: total });
          const full = path.join(root, e.name);
          if (linked.has(full)) continue; // linked to a title already
          const entry = { type, name: e.name, folder, path: full };
          let files = [e.name];
          if (folder) {
            try {
              files = await videos(path.join(root, e.name), type === 'movie' ? MAX_FILES : 1);
            } catch (err) {
              items.push({ ...entry, status: 'unreadable', code: err.code || null });
              continue;
            }
          }
          if (!files.length) {
            const key = nameKey({ title: e.name });
            const known = follow[type].find((x) => x.folder === fold(e.name)) || (key && follow[type].find((x) => x.key === key));
            items.push({ ...entry, status: 'empty', arr_id: known?.id ?? null });
            continue;
          }
          const episodes = type === 'movie' ? files.filter((f) => EPISODE.test(path.posix.basename(f))).length : 0;
          if (episodes > 1) {
            items.push({ ...entry, status: 'series', episodes });
            continue;
          }
          const missing = has.filter((s) => !s[type](e.name)).map((s) => ({ id: s.id, name: s.name }));
          if (missing.length) items.push({ ...entry, status: 'missing', missing, everywhere: missing.length === has.length });
        }
      }
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    return { at: Date.now(), total, dirs, notes, servers: has.map((s) => ({ id: s.id, name: s.name })), items };
  }

  // /files/<link>/<path of the file, base64url>/<name>?e=<expires>&t=<signature>. A player cannot log in, so the signature is the key. The
  // name at the end is only there for the player to show.
  const sign = (link, file, exp) => crypto.createHmac('sha256', secret).update(`${link}\0${file}\0${exp}`).digest('hex').slice(0, 32);
  function streamPath(link, rel, name) {
    const exp = Math.floor(Date.now() / 1000) + TTL;
    const file = Buffer.from(rel, 'utf8').toString('base64url') || '-';
    return `/files/${link}/${file}/${encodeURIComponent(name)}?e=${exp}&t=${sign(link, file, exp)}`;
  }

  async function stream(req, res, url) {
    const text = (status, msg) => { res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(msg); };
    const m = /^\/files\/(\d{1,9})\/([\w-]{1,2000})\/[^/]*$/.exec(url.pathname);
    const exp = Number(url.searchParams.get('e'));
    const want = m && Buffer.from(sign(m[1], m[2], exp));
    const got = Buffer.from(String(url.searchParams.get('t') || ''));
    if (!m || !(exp > Date.now() / 1000) || want.length !== got.length || !crypto.timingSafeEqual(want, got)) return text(404, t('Not found'));
    const k = linkById.get(Number(m[1]));
    if (!k) return text(404, t('Not found'));
    const rel = m[2] === '-' ? '' : Buffer.from(m[2], 'base64url').toString('utf8');
    let file;
    let st;
    try {
      // The real place on the disk must be inside the linked folder, also if there is a symbolic link in it.
      const base = await fs.realpath(k.path);
      file = await fs.realpath(path.join(k.path, rel));
      if (file !== base && !file.startsWith(base + path.sep)) return text(404, t('Not found'));
      st = await fs.stat(file);
      if (!st.isFile() || !VIDEO.test(file)) return text(404, t('Not found'));
    } catch {
      return text(404, t('The file is not there (any more)'));
    }
    const size = st.size;
    const headers = {
      'Content-Type': MIME[path.extname(file).slice(1).toLowerCase()] || 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
      'Last-Modified': st.mtime.toUTCString(), 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox',
    };
    let start = 0;
    let end = size - 1;
    let status = 200;
    const r = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
    if (r && (r[1] || r[2])) {
      if (r[1]) {
        start = Number(r[1]);
        if (r[2]) end = Math.min(end, Number(r[2]));
      } else start = Math.max(0, size - Number(r[2]));
      if (start > end || start >= size) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
        return undefined;
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['Content-Length'] = size ? end - start + 1 : 0;
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || !size) return void res.end();
    const entry = { res, src: 'files', key: `file:${k.id}/${rel}`, since: Date.now(), start, sent: 0, total: size };
    track.live.add(entry);
    track.noteOpen(entry);
    const input = createReadStream(file, { start, end, highWaterMark: 256 * 1024 });
    res.on('close', () => {
      input.destroy();
      track.live.delete(entry);
      track.noteClose(entry);
    });
    input.on('data', (c) => { entry.sent += c.length; });
    input.on('error', () => res.destroy());
    input.pipe(res);
    return undefined;
  }

  return {
    view: async () => ({ ...state, linked: linkedView(), dirs: state.running ? null : await folders(), root: cfg.files.root }),
    start() {
      if (state.running) return;
      Object.assign(state, { running: true, progress: null, error: null });
      scan().then(
        (r) => {
          state.result = r;
          log.add('info', 'app', t('Folders checked: {total}, {n} need attention', { total: r.total, n: r.items.length }));
        },
        (e) => { state.error = e.message; },
      ).finally(() => { state.running = false; state.progress = null; });
    },
    // Links a folder that the last check found to a title. The disk decides nothing about film or series: a series between the films is
    // linked to the series.
    async link(p, type, id, season) {
      const item = state.result?.items.find((x) => x.path === p && ['missing', 'series'].includes(x.status));
      if (!item) throw httpError(404, t('This folder is not in the list. Check the folders again.'));
      const d = await tmdb.ensureTitle(type, id);
      const now = Date.now();
      tx(db, () => {
        db.prepare('INSERT OR REPLACE INTO file_links(path, type, tmdb_id, season, title, created_at) VALUES(?, ?, ?, ?, ?, ?)').run(p, type, id, season || 1, item.name, now);
        db.prepare("INSERT INTO library(type, tmdb_id, source, ext_id, added_at, seen_at) VALUES(?, ?, 'files', ?, ?, ?) ON CONFLICT(type, tmdb_id, source) DO NOTHING").run(type, id, p, now, now);
      });
      state.result.items = state.result.items.filter((x) => x !== item);
      return d.title;
    },
    unlink(id) {
      const k = linkById.get(Number(id));
      if (!k) throw httpError(404, t('That link does not exist'));
      dropLink(k);
    },
    any: () => !!db.prepare('SELECT 1 FROM file_links LIMIT 1').get(),
    hasTitle: (type, id) => !!linksOf.get(type, id),

    // The files of a title: of a film every video (the biggest first), of a series only the chosen episode.
    async find(type, id, target) {
      const out = [];
      for (const k of linksOf.all(type, id)) {
        const st = await fs.stat(k.path);
        let rels = st.isDirectory() ? await videos(k.path, LINK_FILES) : [''];
        if (type === 'tv') {
          const eps = rels.map((rel) => ({ rel, ep: episodeOf(rel || path.basename(k.path), k.season) }));
          // Not one name says which episode it is: then the order of the names counts.
          if (eps.every((x) => !x.ep)) eps.sort((a, b) => natural(a.rel, b.rel)).forEach((x, i) => { x.ep = { season: k.season, episode: i + 1 }; });
          rels = eps.filter((x) => target && x.ep?.season === target.season && x.ep.episode === target.episode).map((x) => x.rel);
        }
        for (const rel of rels.slice(0, 50)) {
          const s = rel ? await fs.stat(path.join(k.path, rel)) : st;
          out.push({ link_id: k.id, file: rel, name: path.basename(rel || k.path), size: s.size, stream: streamPath(k.id, rel || '', path.basename(rel || k.path)), key: `${k.id}/${rel}` });
        }
      }
      return out.sort((a, b) => b.size - a.size).slice(0, 5);
    },
    activity: track.activity,
    stream,

    // Only what the last check found may be searched for again.
    arrIdOf(type, name) {
      return state.result?.items.find((x) => x.type === type && x.name === name && x.status === 'empty')?.arr_id ?? null;
    },
  };
}
