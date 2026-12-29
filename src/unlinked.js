import { tx } from './db.js';
import { httpError } from './http.js';
import { words } from './match.js';
import { t } from './i18n.js';

// Titles in Plex, Jellyfin or Kodi that could not be linked to TMDB: a film or series that the server itself did not recognise, so that it
// has no number. Without a link such a title is nowhere in the app. The sync keeps them here (table library_unlinked) so that the
// administrator can see which ones are missing and choose the right title. That choice (library_links) goes by name and year, not by the
// number at the server: so it counts for all servers at once, and it stays when a server reads its library again.

const YEAR = /(?:^|[\s.([_-])((?:19|20)\d\d)(?=$|[\s.)\]_-])/g;

// The year that the server gives, otherwise the last one in the name ("Title (1994)").
export function nameAndYear(item) {
  const raw = String(item.title || '').trim();
  const found = [...raw.matchAll(YEAR)].at(-1);
  const year = item.year || (found && found.index > 0 ? Number(found[1]) : null);
  // A name with the year in it: what comes after that is about the file (1080p, BluRay).
  const title = found && found.index > 0 && Number(found[1]) === year ? raw.slice(0, found.index).trim() : raw;
  return { title: title || raw, year: year || null };
}
const keyOf = (name) => words(name).join(' ') || String(name || '').trim().toLowerCase();

export function createUnlinked({ db, tmdb }) {
  const choice = db.prepare('SELECT tmdb_id FROM library_links WHERE type = ? AND name = ? AND year = ?');
  const wipe = db.prepare('DELETE FROM library_unlinked WHERE source = ?');
  const add = db.prepare('INSERT OR REPLACE INTO library_unlinked(source, type, ext_id, name, year, title, added_at) VALUES(?, ?, ?, ?, ?, ?, ?)');
  const same = db.prepare('SELECT source, ext_id, title, added_at FROM library_unlinked WHERE type = ? AND name = ? AND year = ?');

  return {
    // The number that the administrator chose for this title, or null.
    chosen(type, item) {
      if (!item.title) return null;
      const { title, year } = nameAndYear(item);
      return choice.get(type, keyOf(title), year || 0)?.tmdb_id ?? null;
    },

    // Without a usable number: the title with exactly the same name and (at most a year apart) the same year, if there is only one.
    async byName(type, item) {
      if (!item.title) return null;
      const { title, year } = nameAndYear(item);
      if (!year) return null; // a name alone is too little to go by
      const names = [title, item.originalTitle].filter(Boolean);
      const keys = names.map(keyOf);
      const queries = new Set(names.flatMap((n) => [n, n.replace(/[^\p{L}\p{N}']+/gu, ' ').trim()]).filter(Boolean));
      for (const q of queries) {
        const hits = (await tmdb.searchKind(type, q)).filter((r) => r.year && Math.abs(r.year - year) <= 1 && [r.title, r.original_title].some((n) => n && keys.includes(keyOf(n))));
        const exact = hits.filter((r) => r.year === year);
        const best = exact.length ? exact : hits;
        if (best.length === 1) return best[0].tmdb_id;
        if (best.length > 1) return null; // more than one: the administrator chooses
      }
      return null;
    },

    // What this server has without a link now. Call it inside a transaction.
    replace(source, items) {
      wipe.run(source);
      for (const { type, item } of items) {
        const { title, year } = nameAndYear(item);
        add.run(source, type, String(item.ref), keyOf(title), year || 0, title || '?', item.addedAt ?? null);
      }
    },

    // For the administrator: the open titles (one row per title, with the servers that have it) and the choices made earlier.
    list(sources) {
      const rows = new Map();
      for (const r of db.prepare('SELECT * FROM library_unlinked ORDER BY title COLLATE NOCASE').all()) {
        if (!sources.includes(r.source)) continue;
        const k = `${r.type}:${r.name}:${r.year}`;
        const row = rows.get(k) || { type: r.type, name: r.name, year: Number(r.year) || null, title: r.title, sources: [] };
        if (!row.sources.includes(r.source)) row.sources.push(r.source);
        rows.set(k, row);
      }
      const linked = db.prepare(
        `SELECT k.type, k.name, k.year, k.title, k.tmdb_id, t.title AS tmdb_title, t.year AS tmdb_year
         FROM library_links k LEFT JOIN titles t ON t.type = k.type AND t.tmdb_id = k.tmdb_id ORDER BY k.title COLLATE NOCASE`,
      ).all().map((r) => ({ ...r, year: Number(r.year) || null }));
      return { items: [...rows.values()], linked };
    },

    async link(type, name, year, tmdbId) {
      const found = same.all(type, name, year || 0);
      if (!found.length) throw httpError(404, t('This title is no longer in the list. Sync and look again.'));
      const d = await tmdb.ensureTitle(type, tmdbId);
      tx(db, () => {
        const now = Date.now();
        db.prepare('INSERT OR REPLACE INTO library_links(type, name, year, title, tmdb_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
          .run(type, name, year || 0, found[0].title, tmdbId, now);
        const lib = db.prepare(
          `INSERT INTO library(type, tmdb_id, source, ext_id, added_at, seen_at) VALUES(?, ?, ?, ?, ?, ?)
           ON CONFLICT(type, tmdb_id, source) DO NOTHING`,
        );
        for (const r of found) lib.run(type, tmdbId, r.source, r.ext_id, r.added_at ?? now, now);
        db.prepare('DELETE FROM library_unlinked WHERE type = ? AND name = ? AND year = ?').run(type, name, year || 0);
      });
      return { title: d.title, year: d.year };
    },

    // Undoes a choice. The title itself leaves the library with the next sync.
    unlink(type, name, year) {
      const r = db.prepare('DELETE FROM library_links WHERE type = ? AND name = ? AND year = ?').run(type, name, year || 0);
      if (!r.changes) throw httpError(404, t('That link does not exist'));
    },
  };
}
