import fs from 'node:fs/promises';
import path from 'node:path';
import { httpError } from './http.js';
import { words } from './match.js';
import { nameAndYear } from './unlinked.js';
import { t } from './i18n.js';

// Checks the folders of the file server against Plex, Jellyfin, Kodi, Radarr and Sonarr: which folders have no video, which are missing at a
// server, and which are a series between the films. It only reads names (never the contents of a file) and never writes, so the folders can
// be mounted read-only. Everything is read one after the other: a file server that does not answer then holds at most one thread.

const VIDEO = /\.(mkv|mp4|m4v|avi|mov|wmv|mpe?g|ts|m2ts|vob|webm|iso|divx|flv|ogm)$/i;
const EXTRA = /(^|[\s._-])(sample|trailer)([\s._-]|$)/i;
const EPISODE = /(s\d{1,2}[\s._-]*e\d{1,3}|(^|\D)\d{1,2}x\d{2}(\D|$)|(^|[^a-z])(aflevering|afl|episode|ep)[\s._-]*\d{1,3})/i; // i18n-ignore: words in file names
const SKIP = /^([.@#$]|lost\+found$)/; // hidden, @eaDir and #recycle of a Synology
const NAMES = { movie: /^(movies?|films?)$/i, tv: /^(series|tv|tv[\s._-]?shows?|shows)$/i };
const MAX_FILES = 300;

const fold = (s) => String(s || '').normalize('NFC').toLowerCase();
const parts = (p) => String(p || '').split(/[\\/]+/).filter(Boolean).map(fold);
const nameKey = (x) => {
  const { title, year } = nameAndYear(x);
  return year ? `${words(title).join(' ')}|${year}` : null;
};

export function createFiles({ cfg, log, servers, arrs }) {
  const state = { running: false, progress: null, result: null, error: null };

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

  // The video files in a folder, a few levels deep (seasons, BDMV). enough = stop after this many.
  async function videos(dir, enough, depth = 3) {
    const found = [];
    for (const e of await dirsIn(dir)) {
      if (found.length >= enough) break;
      if (await isDir(dir, e)) {
        if (depth > 0) found.push(...await videos(path.join(dir, e.name), enough - found.length, depth - 1));
      } else if (VIDEO.test(e.name) && !EXTRA.test(e.name)) found.push(e.name);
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
        for (const e of list) {
          const folder = await isDir(root, e);
          if (!folder && !(VIDEO.test(e.name) && !EXTRA.test(e.name))) continue;
          total++;
          if (total % 25 === 1) state.progress = t('Checking folders: {n}', { n: total });
          const entry = { type, name: e.name, folder };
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
          const episodes = type === 'movie' ? files.filter((f) => EPISODE.test(f)).length : 0;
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

  return {
    view: async () => ({ ...state, dirs: state.running ? null : await folders(), root: cfg.files.root }),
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
    // Only what the last check found may be searched for again.
    arrIdOf(type, name) {
      return state.result?.items.find((x) => x.type === type && x.name === name && x.status === 'empty')?.arr_id ?? null;
    },
  };
}
