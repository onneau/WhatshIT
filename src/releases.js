import { REGIONS, CINEMA_REGION } from './config.js';
import { tx } from './db.js';

// Release calendar and streaming services.
//
// What TMDB does and does not know:
//  - Series: the date of the next episode and the start of a new season. That is the first broadcast, not
//    per country or per service. That is why for series we show the channel or service where it originally appears
//    (networks) and the services where the series can now be seen in NL, UK and US.
//  - Movies: per country the date of the cinema and the digital release (rent, buy or stream).
//  - Streaming services per country come from JustWatch, through TMDB. Mentioning JustWatch is required.

const DAY = 86400e3;
export const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
export const PROVIDER_KINDS = ['flatrate', 'free', 'ads', 'rent', 'buy'];
const STREAM_KINDS = ['flatrate', 'free', 'ads'];

// d = normalised details from tmdb.js. Replaces the stored services and release dates of this title.
export function storeExtras(db, d, now = Date.now()) {
  const today = iso(now);
  const cutoff = iso(now - 14 * DAY); // two weeks back stays visible as "just released"
  const rel = []; // [kind, region, season, episode, date]

  if (d.type === 'tv') {
    const seasons = new Map();
    for (const s of d.seasons || []) if (s.number > 0 && s.air_date && s.air_date >= cutoff) seasons.set(s.number, s.air_date);
    const consider = (e) => {
      if (!e?.air_date || e.air_date < cutoff || !(e.season > 0)) return;
      if (e.episode === 1) seasons.set(e.season, e.air_date); // episode date is more precise than the season date
      else rel.push(['episode', '', e.season, e.episode, e.air_date]);
    };
    consider(d.next_episode);
    consider(d.last_episode);
    for (const [season, date] of seasons) rel.push(['season', '', season, 1, date]);
  } else {
    for (const r of d.release_dates || []) {
      if (r.kind === 'cinema' && r.region !== CINEMA_REGION) continue;
      if (r.date >= cutoff) rel.push([r.kind, r.region, 0, 0, r.date]);
    }
  }

  // When this title has to be refreshed again.
  let hours;
  if (d.type === 'tv') {
    const soon = d.next_episode?.air_date && d.next_episode.air_date <= iso(now + 2 * DAY);
    hours = ['Ended', 'Canceled'].includes(d.status) ? 14 * 24 : soon ? 6 : 24;
  } else {
    const upcoming = (d.release_dates || []).some((r) => r.date >= today) || (d.release_date && d.release_date > today);
    const recent = d.release_date && d.release_date >= iso(now - 90 * DAY);
    hours = upcoming ? 24 : recent ? 72 : 14 * 24;
  }

  tx(db, () => {
    db.prepare('DELETE FROM providers WHERE type = ? AND tmdb_id = ?').run(d.type, d.tmdb_id);
    const ins = db.prepare(
      'INSERT OR IGNORE INTO providers(type, tmdb_id, region, kind, provider_id, name, logo, priority) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const region of REGIONS) {
      for (const kind of PROVIDER_KINDS) {
        for (const p of d.providers?.[region]?.[kind] || []) ins.run(d.type, d.tmdb_id, region, kind, p.id, p.name, p.logo, p.priority);
      }
    }
    db.prepare('DELETE FROM releases WHERE type = ? AND tmdb_id = ?').run(d.type, d.tmdb_id);
    const insRel = db.prepare(
      'INSERT OR REPLACE INTO releases(type, tmdb_id, kind, region, season, episode, date) VALUES(?, ?, ?, ?, ?, ?, ?)',
    );
    for (const [kind, region, season, episode, date] of rel) insRel.run(d.type, d.tmdb_id, kind, region, season, episode, date);
    db.prepare('UPDATE titles SET networks = ?, refresh_after = ? WHERE type = ? AND tmdb_id = ?').run(
      JSON.stringify(d.networks || []),
      now + hours * 3600e3,
      d.type,
      d.tmdb_id,
    );
  });
}

// Merges the services per country into one line per service: "Netflix, NL and US".
function mergeServices(rows, onlyRegions) {
  const rank = { flatrate: 0, free: 1, ads: 2 };
  const by = new Map();
  for (const r of rows) {
    if (onlyRegions && !onlyRegions.includes(r.region)) continue;
    const cur = by.get(r.provider_id) || { id: r.provider_id, name: r.name, logo: r.logo, kind: r.kind, priority: r.priority ?? 999, regions: new Set() };
    cur.regions.add(r.region);
    if (rank[r.kind] < rank[cur.kind]) cur.kind = r.kind;
    by.set(r.provider_id, cur);
  }
  return [...by.values()]
    .map((x) => ({ id: x.id, name: x.name, logo: x.logo, kind: x.kind, priority: x.priority, regions: REGIONS.filter((g) => x.regions.has(g)) }))
    .sort((a, b) => b.regions.length - a.regions.length || a.priority - b.priority || a.name.localeCompare(b.name));
}

export function createCalendar(db) {
  const providerRows = db.prepare(
    `SELECT region, kind, provider_id, name, logo, priority FROM providers
     WHERE type = ? AND tmdb_id = ? AND kind IN (${STREAM_KINDS.map((k) => `'${k}'`).join(',')})`,
  );

  // scope "lists": only what this person put on a list: their watchlist, their own lists, lists shared with them, and what they are in the
  // middle of (In progress). Nothing of the library, Sonarr or Radarr. A film they have already watched is left out.
  // scope "mine": watchlist, series of which you have watched something, titles you are halfway through and what Sonarr/Radarr wants. scope
  // "all": everything that is in the library, in Sonarr/Radarr or on a watchlist.
  function scopeClause(userId, scope) {
    if (scope === 'all') {
      return `(EXISTS (SELECT 1 FROM library l WHERE l.type = r.type AND l.tmdb_id = r.tmdb_id)
            OR EXISTS (SELECT 1 FROM arr a WHERE a.type = r.type AND a.tmdb_id = r.tmdb_id)
            OR EXISTS (SELECT 1 FROM watchlist w WHERE w.type = r.type AND w.tmdb_id = r.tmdb_id))`;
    }
    const u = Number(userId);
    if (scope === 'lists') {
      return `(EXISTS (SELECT 1 FROM watchlist w WHERE w.user_id = ${u} AND w.type = r.type AND w.tmdb_id = r.tmdb_id)
            OR EXISTS (SELECT 1 FROM list_items i JOIN lists l ON l.id = i.list_id WHERE i.type = r.type AND i.tmdb_id = r.tmdb_id
                       AND (l.user_id = ${u} OR EXISTS (SELECT 1 FROM list_shares s WHERE s.list_id = l.id AND s.user_id = ${u})))
            OR EXISTS (SELECT 1 FROM progress p WHERE p.user_id = ${u} AND p.type = r.type AND p.tmdb_id = r.tmdb_id)
            OR (r.type = 'tv' AND (SELECT COUNT(*) FROM watched w WHERE w.user_id = ${u} AND w.type = 'tv' AND w.tmdb_id = r.tmdb_id AND w.season > 0)
                BETWEEN 1 AND COALESCE(t.total_episodes, 0) - 1))
          AND NOT (r.type = 'movie' AND EXISTS (SELECT 1 FROM watched w WHERE w.user_id = ${u} AND w.type = 'movie' AND w.tmdb_id = r.tmdb_id))`;
    }
    return `(EXISTS (SELECT 1 FROM watchlist w WHERE w.user_id = ${u} AND w.type = r.type AND w.tmdb_id = r.tmdb_id)
          OR (r.type = 'tv' AND EXISTS (SELECT 1 FROM watched w WHERE w.user_id = ${u} AND w.type = 'tv' AND w.tmdb_id = r.tmdb_id))
          OR EXISTS (SELECT 1 FROM progress p WHERE p.user_id = ${u} AND p.type = r.type AND p.tmdb_id = r.tmdb_id)
          OR EXISTS (SELECT 1 FROM arr a WHERE a.type = r.type AND a.tmdb_id = r.tmdb_id AND a.monitored = 1
                     AND (r.type = 'tv' OR a.has_file = 0)))`;
  }

  return {
    list({ userId, scope = 'mine', from, to, type }) {
      // Cinema only for the Netherlands; older rows of other countries in the database do not count.
      const where = ['r.date >= ?', 'r.date <= ?', scopeClause(userId, scope), `NOT (r.kind = 'cinema' AND r.region <> ?)`];
      const params = [from, to, CINEMA_REGION];
      if (type === 'movie' || type === 'tv') {
        where.push('r.type = ?');
        params.push(type);
      }
      const rows = db
        .prepare(
          `SELECT r.type, r.tmdb_id, r.kind, r.season, r.episode, r.date, group_concat(DISTINCT r.region) AS regions,
                  t.title, t.poster, t.year, t.networks
           FROM releases r JOIN titles t ON t.type = r.type AND t.tmdb_id = r.tmdb_id
           WHERE ${where.join(' AND ')}
           GROUP BY r.type, r.tmdb_id, r.kind, r.season, r.episode, r.date
           ORDER BY r.date, t.title COLLATE NOCASE LIMIT 600`,
        )
        .all(...params);
      const cache = new Map();
      return rows.map((r) => {
        const key = `${r.type}:${r.tmdb_id}`;
        if (!cache.has(key)) cache.set(key, providerRows.all(r.type, r.tmdb_id));
        const regions = r.regions ? r.regions.split(',').filter(Boolean) : [];
        let networks = [];
        try {
          networks = JSON.parse(r.networks || '[]');
        } catch {
          /* leave empty */
        }
        return {
          type: r.type,
          tmdb_id: r.tmdb_id,
          title: r.title,
          year: r.year,
          poster: r.poster,
          kind: r.kind,
          season: r.season || null,
          episode: r.episode || null,
          date: r.date,
          regions,
          networks,
          // For movies only the services in the countries of this release date.
          services: mergeServices(cache.get(key), r.type === 'movie' && regions.length ? regions : null),
        };
      });
    },
  };
}
