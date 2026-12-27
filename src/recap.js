// Recap of a series: where you left off, in the descriptions of the last episodes you watched. We only use episodes you have already
// watched, so there is nothing in it that you do not know yet.

const SHOWN = 3; // number of episodes in the recap

export function createRecap({ db, tmdb }) {
  const lastSeen = db.prepare(
    `SELECT season, episode FROM watched WHERE user_id = ? AND type = 'tv' AND tmdb_id = ? AND season > 0
     ORDER BY season DESC, episode DESC LIMIT 1`,
  );
  const code = (s, e) => `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;

  return {
    async forShow(userId, id) {
      const d = await tmdb.details('tv', id);
      const last = lastSeen.get(userId, id);
      const base = { title: d.title, up_to: null, episodes: [], video_url: null };
      if (!last) return base;
      const list = await tmdb.seasonEpisodes(id, last.season);
      const seen = db
        .prepare("SELECT episode FROM watched WHERE user_id = ? AND type = 'tv' AND tmdb_id = ? AND season = ?")
        .all(userId, id, last.season)
        .map((r) => r.episode);
      // The last episodes of this season that you watched, from old to new.
      const picked = list
        .filter((e) => e.episode_number <= last.episode && seen.includes(e.episode_number))
        .slice(-SHOWN)
        .map((e) => ({
          season: last.season,
          episode: e.episode_number,
          code: code(last.season, e.episode_number),
          name: e.name || '',
          overview: e.overview || '',
          overview_lang: e.overview_lang || null,
        }));
      const query = `${d.title} season ${last.season} recap`;
      return {
        ...base,
        up_to: { season: last.season, episode: last.episode, code: code(last.season, last.episode) },
        episodes: picked,
        // Recap videos are not in TMDB. A search on YouTube usually finds them right away.
        video_url: `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
      };
    },
  };
}
