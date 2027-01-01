import { t } from './i18n.js';
import { KODI_IDS, isKodi } from './kodi-ids.js';
import { JELLYFIN_IDS, isJellyfin } from './jellyfin-ids.js';
// All read actions on the local database. This is what makes the interface fast: library, status and history come from SQLite, not from
// TMDB or the media servers. Watched, watchlist and resume point are per user; what is on Plex, Jellyfin, Sonarr and Radarr is the same for
// everyone.

const uid = (userId) => {
  const n = Number(userId);
  if (!Number.isInteger(n) || n <= 0) throw new Error(t('Invalid user'));
  return n; // is put into the SQL as a number, never as text from outside
};

function inner(u) {
  return `
  SELECT t.type, t.tmdb_id, t.title, t.year, t.poster, t.rating, t.total_episodes, t.total_seasons, t.updated_at, t.status AS made,
    t.collection_id, t.collection_name, t.collection_poster,
    (SELECT COUNT(*) FROM watched w WHERE w.user_id = ${u} AND w.type = t.type AND w.tmdb_id = t.tmdb_id
       AND (t.type = 'movie' OR w.season > 0)) AS watched_count,
    (SELECT COUNT(*) FROM watched w WHERE w.user_id = ${u} AND w.type = t.type AND w.tmdb_id = t.tmdb_id) AS watched_any,
    -- "+ 0" is deliberate: a bare MAX(watched_at) walks through all watch rows of the user via idx_watched_user_at, for every title.
    -- With 5000 titles and 40,000 watch rows that makes the library 20 seconds slow instead of a few milliseconds.
    (SELECT MAX(w.watched_at + 0) FROM watched w WHERE w.user_id = ${u} AND w.type = t.type AND w.tmdb_id = t.tmdb_id) AS last_watched,
    (SELECT p.position_ms FROM progress p WHERE p.user_id = ${u} AND p.type = t.type AND p.tmdb_id = t.tmdb_id AND p.position_ms > 0
       ORDER BY p.updated_at DESC LIMIT 1) AS resume_ms,
    (SELECT p.duration_ms FROM progress p WHERE p.user_id = ${u} AND p.type = t.type AND p.tmdb_id = t.tmdb_id AND p.position_ms > 0
       ORDER BY p.updated_at DESC LIMIT 1) AS resume_dur,
    (SELECT MAX(p.updated_at) FROM progress p WHERE p.user_id = ${u} AND p.type = t.type AND p.tmdb_id = t.tmdb_id AND p.position_ms > 0) AS resume_at,
    EXISTS(SELECT 1 FROM library l WHERE l.type = t.type AND l.tmdb_id = t.tmdb_id AND l.source = 'plex') AS in_plex,
    EXISTS(SELECT 1 FROM library l WHERE l.type = t.type AND l.tmdb_id = t.tmdb_id AND l.source IN (${JELLYFIN_IDS.map((k) => `'${k}'`).join(', ')})) AS in_jellyfin,
    EXISTS(SELECT 1 FROM library l WHERE l.type = t.type AND l.tmdb_id = t.tmdb_id AND l.source IN (${KODI_IDS.map((k) => `'${k}'`).join(', ')})) AS in_kodi,
    EXISTS(SELECT 1 FROM library l WHERE l.type = t.type AND l.tmdb_id = t.tmdb_id AND l.source = 'files') AS in_files,
    a.arr_id, a.monitored AS arr_monitored, a.has_file, a.file_count,
    wl.added_at AS watchlist_at,
    (SELECT MIN(l.added_at) FROM library l WHERE l.type = t.type AND l.tmdb_id = t.tmdb_id) AS added_at
  FROM titles t
  LEFT JOIN arr a ON a.type = t.type AND a.tmdb_id = t.tmdb_id
  LEFT JOIN watchlist wl ON wl.user_id = ${u} AND wl.type = t.type AND wl.tmdb_id = t.tmdb_id`;
}

function middle(u) {
  return `
  SELECT *,
    CASE WHEN type = 'movie' THEN CASE WHEN watched_count > 0 THEN 'seen' WHEN resume_ms IS NOT NULL THEN 'partial' ELSE 'unseen' END
         ELSE CASE WHEN COALESCE(total_episodes, 0) > 0 AND watched_count >= total_episodes THEN 'seen'
                   WHEN watched_count > 0 OR resume_ms IS NOT NULL THEN 'partial' ELSE 'unseen' END END AS status,
    CASE WHEN arr_id IS NOT NULL AND NOT in_plex AND NOT in_jellyfin AND NOT in_kodi AND NOT in_files
              AND COALESCE(has_file, 0) = 0 AND COALESCE(file_count, 0) = 0 THEN 1 ELSE 0 END AS wanted,
    NULLIF(MAX(COALESCE(last_watched, 0), COALESCE(resume_at, 0)), 0) AS activity
  FROM (${inner(u)})`;
}

// Your watchlist holds what you put on it yourself and did not (fully) watch afterwards. If you watched a title after putting it on the
// list, it drops off (and comes back if you mark it as not watched); if you put it back on after watching, it is there again. This is
// derived from what is already there: saving the watchlist itself does not change, so what Plex or Jellyfin pass on as watched also updates
// the watchlist by itself.
const ON_LIST = `CASE WHEN watchlist_at IS NOT NULL AND NOT (status = 'seen' AND COALESCE(last_watched, 0) >= watchlist_at) THEN 1 ELSE 0 END`;

// Owned: in Plex, Jellyfin or Kodi, or Radarr/Sonarr has the file ("wanted" holds what is requested but not in yet).
const OWNED = '(in_plex OR in_jellyfin OR in_kodi OR in_files OR (arr_id IS NOT NULL AND wanted = 0))';

function outer(u) {
  return `SELECT *, ${ON_LIST} AS on_list, CASE WHEN ${OWNED} THEN 1 ELSE 0 END AS owned FROM (${middle(u)})`;
}

const SORTS = {
  recent: 'COALESCE(activity, added_at, watchlist_at, updated_at) DESC',
  added: 'COALESCE(added_at, watchlist_at, updated_at) DESC',
  title: 'title COLLATE NOCASE ASC',
  year: 'year DESC, title COLLATE NOCASE ASC',
  rating: 'rating DESC, title COLLATE NOCASE ASC',
};

function statusOf(type, watched, total, started) {
  if (type === 'movie') return watched > 0 ? 'seen' : started ? 'partial' : 'unseen';
  if ((total || 0) > 0 && watched >= total) return 'seen';
  return watched > 0 || started ? 'partial' : 'unseen';
}

// Turns a database row into the shape the interface uses.
function toItem(r) {
  return {
    type: r.type,
    tmdb_id: r.tmdb_id,
    title: r.title,
    year: r.year,
    poster: r.poster,
    rating: r.rating,
    // The first film of a collection stands for all of them (listLibrary with group).
    ...(r.in_group > 1 ? { group: { id: r.collection_id, name: r.collection_name || r.title, poster: r.collection_poster || r.poster, count: r.in_group } } : {}),
    state: {
      status: r.status,
      watched_count: r.watched_count,
      total_episodes: r.total_episodes,
      total_seasons: r.total_seasons,
      last_watched: r.last_watched,
      resume: r.resume_ms ? { position_ms: r.resume_ms, duration_ms: r.resume_dur } : null,
      in_plex: !!r.in_plex,
      in_jellyfin: !!r.in_jellyfin,
      in_kodi: !!r.in_kodi,
      in_files: !!r.in_files,
      arr: r.arr_id != null
        ? { id: r.arr_id, monitored: !!r.arr_monitored, has_file: !!r.has_file, file_count: r.file_count }
        : null,
      wanted: !!r.wanted,
      watchlist: !!r.on_list,
    },
  };
}

export function createQueries(db) {
  const wcount = db.prepare(
    `SELECT COUNT(*) AS c, MAX(watched_at) AS last FROM watched
     WHERE user_id = ? AND type = ? AND tmdb_id = ? AND (type = 'movie' OR season > 0)`,
  );
  const resumeRow = db.prepare(
    `SELECT season, episode, position_ms, duration_ms FROM progress
     WHERE user_id = ? AND type = ? AND tmdb_id = ? AND position_ms > 0 ORDER BY updated_at DESC LIMIT 1`,
  );
  const libSources = db.prepare('SELECT source FROM library WHERE type = ? AND tmdb_id = ?');
  const arrRow = db.prepare('SELECT * FROM arr WHERE type = ? AND tmdb_id = ?');
  const wlRow = db.prepare('SELECT added_at FROM watchlist WHERE user_id = ? AND type = ? AND tmdb_id = ?');
  const dismissedRow = db.prepare('SELECT at FROM dismissed WHERE user_id = ? AND type = ? AND tmdb_id = ?');
  // In how many lists that this user sees (own and shared with them) is the title?
  const listCount = db.prepare(
    `SELECT COUNT(*) AS n FROM list_items i JOIN lists l ON l.id = i.list_id
     WHERE (l.user_id = ?1 OR EXISTS (SELECT 1 FROM list_shares s WHERE s.list_id = l.id AND s.user_id = ?1)) AND i.type = ?2 AND i.tmdb_id = ?3`,
  );
  const dismissedAll = db.prepare('SELECT type, tmdb_id FROM dismissed WHERE user_id = ?');
  const dismissedList = db.prepare(
    `SELECT d.type, d.tmdb_id, t.title, t.year, t.poster, t.rating FROM dismissed d
     LEFT JOIN titles t ON t.type = d.type AND t.tmdb_id = d.tmdb_id
     WHERE d.user_id = ?1 AND (?4 = '' OR d.type = ?4) ORDER BY d.at DESC LIMIT ?2 OFFSET ?3`,
  );
  const titleRow = db.prepare('SELECT total_episodes, total_seasons FROM titles WHERE type = ? AND tmdb_id = ?');
  const seasonRows = db.prepare(
    `SELECT season, COUNT(*) AS c FROM watched WHERE user_id = ? AND type = 'tv' AND tmdb_id = ? AND season > 0 GROUP BY season`,
  );
  const episodeRows = db.prepare(`SELECT episode FROM watched WHERE user_id = ? AND type = 'tv' AND tmdb_id = ? AND season = ?`);
  const progressRows = db.prepare(
    `SELECT episode, position_ms, duration_ms FROM progress WHERE user_id = ? AND type = 'tv' AND tmdb_id = ? AND season = ? AND position_ms > 0`,
  );

  function getState(userId, type, id, totalEpisodes) {
    const u = uid(userId);
    const w = wcount.get(u, type, id);
    const sources = libSources.all(type, id).map((r) => r.source);
    const a = arrRow.get(type, id);
    const tt = titleRow.get(type, id);
    const r = resumeRow.get(u, type, id);
    const total = totalEpisodes ?? tt?.total_episodes ?? null;
    const arr = a
      ? { id: a.arr_id, monitored: !!a.monitored, has_file: !!a.has_file, file_count: a.file_count }
      : null;
    const inPlex = sources.includes('plex');
    const inJellyfin = sources.some(isJellyfin); // in at least one of the Jellyfin servers
    const inKodi = sources.some(isKodi); // in at least one of the Kodi's
    const hasMedia = inPlex || inJellyfin || inKodi || !!(arr && (arr.has_file || arr.file_count > 0));
    const status = statusOf(type, w.c, total, !!r);
    const wl = wlRow.get(u, type, id);
    // The same rule as ON_LIST above: watched after you put it on the list = no longer on your watchlist.
    const onList = !!wl && !(status === 'seen' && (w.last ?? 0) >= wl.added_at);
    return {
      status,
      watched_count: w.c,
      total_episodes: total,
      total_seasons: tt?.total_seasons ?? null,
      last_watched: w.last ?? null,
      resume: r
        ? { season: r.season || null, episode: r.episode || null, position_ms: r.position_ms, duration_ms: r.duration_ms }
        : null,
      in_plex: inPlex,
      in_jellyfin: inJellyfin,
      in_kodi: inKodi,
      in_files: sources.includes('files'),
      arr,
      wanted: !!arr && !hasMedia,
      watchlist: onList,
      dismissed: !!dismissedRow.get(u, type, id),
      lists: listCount.get(u, type, id).n,
    };
  }

  // listId: a list of your own (the caller has already checked that it belongs to this user). Otherwise list: library, watchlist or wanted.
  // list: library (owned, the default), watchlist, busy (in progress), wanted (requested) or seen (watched); or listId for a list of your
  // own. Each list answers one question, so the lists no longer overlap through filters: what you have at home, what you want to watch,
  // what you are in the middle of, what you requested and what you watched. source (plex, jellyfin or kodi) limits to one source.
  function listLibrary({ userId, type, status, q, sort, list, listId, source, seen, group, limit = 60, offset = 0 } = {}) {
    const u = uid(userId);
    const where = [];
    const params = [];
    if (type === 'movie' || type === 'tv') {
      where.push('type = ?');
      params.push(type);
    }
    if (q) {
      where.push("title LIKE ? ESCAPE '\\'");
      params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
    if (['plex', 'jellyfin', 'kodi', 'files'].includes(source)) where.push(`in_${source}`);
    // Requested = at Radarr or Sonarr and not in yet. Those have a list of their own (list=wanted) and are not in the library.
    // status=wanted keeps working.
    const lid = Number.isInteger(Number(listId)) && Number(listId) > 0 ? Number(listId) : null;
    if (lid) where.push(`EXISTS (SELECT 1 FROM list_items li WHERE li.list_id = ${lid} AND li.type = r.type AND li.tmdb_id = r.tmdb_id)`);
    else if (list === 'wanted') where.push('wanted = 1');
    else if (list === 'watchlist') where.push('on_list = 1');
    else if (list === 'busy') where.push("status = 'partial'");
    else if (list === 'seen') where.push("status = 'seen'");
    else if (status !== 'wanted') where.push('owned = 1');
    // What you requested and have already watched: a series that waits for a new season (or that you watched elsewhere), or something that
    // is over. made = what TMDB says about the title itself.
    const over = "(type = 'movie' OR made IN ('Ended', 'Canceled'))";
    if (seen === 'no') where.push("status <> 'seen'");
    else if (seen === 'next') where.push(`status = 'seen' AND NOT ${over}`);
    else if (seen === 'over') where.push(`status = 'seen' AND ${over}`);
    if (status === 'wanted') where.push('wanted = 1');
    // "Not watched" is everything that still has something left to watch: titles of which you saw nothing, and series of which you saw
    // part. A movie you started and did not finish is under "In progress".
    else if (status === 'unseen') where.push("(status = 'unseen' OR (type = 'tv' AND status = 'partial'))");
    else if (['seen', 'partial'].includes(status)) {
      where.push('status = ?');
      params.push(status);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    // In a list of your own, what was added to the list last is at the top.
    const listed = lid
      ? `(SELECT li.added_at FROM list_items li WHERE li.list_id = ${lid} AND li.type = r.type AND li.tmdb_id = r.tmdb_id) DESC`
      : SORTS.recent;
    const order = sort === 'listed' ? listed : SORTS[sort] || (lid ? listed : SORTS[list === 'watchlist' || list === 'wanted' ? 'added' : 'recent']);
    const sql = outer(u);
    const total = db.prepare(`SELECT COUNT(*) AS n FROM (${sql}) AS r ${clause}`).get(...params).n;
    // Films of the same collection as one card: the first one in this order, with how many there are. titles = how many films and series that
    // is in all; total counts the cards, for the pages.
    if (group && !q) {
      const cards = `SELECT * FROM (SELECT *, COUNT(collection_id) OVER same AS in_group, ROW_NUMBER() OVER (same ORDER BY ${order}) AS nth
        FROM (${sql}) AS r ${clause} WINDOW same AS (PARTITION BY collection_id)) WHERE collection_id IS NULL OR nth = 1`;
      const n = db.prepare(`SELECT COUNT(*) AS n FROM (${cards})`).get(...params).n;
      const rows = db.prepare(`${cards} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, limit, offset);
      return { items: rows.map(toItem), total: n, titles: total, offset, limit };
    }
    const rows = db.prepare(`SELECT * FROM (${sql}) AS r ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, limit, offset);
    return { items: rows.map(toItem), total, offset, limit };
  }

  // How many titles are in each default list, for the tabs under Watchlist.
  function counts(userId) {
    const u = uid(userId);
    const r = db.prepare(
      `SELECT COALESCE(SUM(on_list), 0) AS watchlist, COALESCE(SUM(status = 'partial'), 0) AS busy, COALESCE(SUM(owned), 0) AS library,
              COALESCE(SUM(wanted), 0) AS wanted, COALESCE(SUM(status = 'seen'), 0) AS seen
       FROM (${outer(u)}) AS r`,
    ).get();
    return { ...r, dismissed: db.prepare('SELECT COUNT(*) AS n FROM dismissed WHERE user_id = ?').get(u).n };
  }

  function history(userId, limit = 40, offset = 0) {
    return db
      .prepare(
        `SELECT w.type, w.tmdb_id, date(w.watched_at / 1000, 'unixepoch', 'localtime') AS day,
                COUNT(*) AS n, MAX(w.watched_at) AS at,
                MIN(w.season * 1000 + w.episode) AS lo, MAX(w.season * 1000 + w.episode) AS hi,
                t.title, t.poster, t.year
         FROM watched w LEFT JOIN titles t ON t.type = w.type AND t.tmdb_id = w.tmdb_id
         WHERE w.user_id = ?
         GROUP BY w.type, w.tmdb_id, day
         ORDER BY at DESC LIMIT ? OFFSET ?`,
      )
      .all(uid(userId), limit, offset)
      .map((r) => ({
        type: r.type,
        tmdb_id: r.tmdb_id,
        title: r.title || t('Unknown title (#{id})', { id: r.tmdb_id }),
        year: r.year,
        poster: r.poster,
        day: r.day,
        at: r.at,
        count: r.n,
        from: r.type === 'tv' ? { season: Math.floor(r.lo / 1000), episode: r.lo % 1000 } : null,
        to: r.type === 'tv' ? { season: Math.floor(r.hi / 1000), episode: r.hi % 1000 } : null,
      }));
  }

  function stats(userId) {
    const u = uid(userId);
    const n = (sql) => db.prepare(sql).get(u).n;
    return {
      movies: n("SELECT COUNT(*) AS n FROM watched WHERE user_id = ? AND type = 'movie'"),
      episodes: n("SELECT COUNT(*) AS n FROM watched WHERE user_id = ? AND type = 'tv' AND season > 0"),
      shows: n("SELECT COUNT(DISTINCT tmdb_id) AS n FROM watched WHERE user_id = ? AND type = 'tv'"),
      library: db.prepare('SELECT COUNT(DISTINCT type || tmdb_id) AS n FROM library').get().n,
    };
  }

  return {
    getState,
    listLibrary,
    counts,
    history,
    stats,
    decorate: (userId, items) => items.map((i) => ({ ...i, state: getState(userId, i.type, i.tmdb_id) })),
    // Titles this user has "not interested" in: key "type:id".
    dismissedKeys: (userId) => new Set(dismissedAll.all(uid(userId)).map((r) => `${r.type}:${r.tmdb_id}`)),
    listDismissed: (userId, limit = 60, offset = 0, type = '') =>
      dismissedList.all(uid(userId), limit, offset, type).map((r) => ({
        type: r.type, tmdb_id: r.tmdb_id, title: r.title || t('Title #{id}', { id: r.tmdb_id }), year: r.year, poster: r.poster, rating: r.rating,
      })),
    seasonProgress: (userId, id) => new Map(seasonRows.all(uid(userId), id).map((r) => [r.season, r.c])),
    watchedEpisodes: (userId, id, season) => new Set(episodeRows.all(uid(userId), id, season).map((r) => r.episode)),
    progressEpisodes: (userId, id, season) =>
      new Map(progressRows.all(uid(userId), id, season).map((r) => [r.episode, { position_ms: r.position_ms, duration_ms: r.duration_ms }])),
  };
}
