// Themes at "What shall I watch?": true crime, history, stories that really happened, nature, and more. A theme is a genre and/or keywords of
// TMDB, and not the same ones for films and series (TMDB has no "history" genre for series, so that one goes by a keyword). The number of a
// keyword that is not fixed here is looked up by its name. Documentaries are not a theme but a type (suggest.js): they go with any theme.

// key, TMDB per kind: genre (one number), keys (keyword numbers, one of them is enough) and words (keywords that are looked up by name; a
// name that TMDB does not have is skipped, and a kind with nothing left gives nothing)
const both = (plan) => ({ movie: plan, tv: plan });
const THEMES = {
  truecrime: both({ keys: [33722] }),
  history: { movie: { genre: 36 }, tv: { words: ['history'] } },
  truestory: both({ keys: [9672] }),
  nature: both({ keys: [221355, 5647] }),
  biography: both({ words: ['biography', 'biopic'] }),
  worldwar2: both({ words: ['world war ii'] }),
  space: both({ words: ['space', 'outer space', 'astronaut'] }),
  sports: both({ words: ['sport', 'sports'] }),
  music: { movie: { genre: 10402 }, tv: { words: ['music', 'musician'] } },
  food: both({ words: ['cooking', 'food', 'chef'] }),
  travel: both({ words: ['travel', 'road trip'] }),
  politics: both({ words: ['politics', 'politician'] }),
  heist: both({ keys: [10051] }),
  mafia: both({ keys: [10291], words: ['mafia'] }),
  timetravel: both({ words: ['time travel'] }),
  dystopia: both({ keys: [4565] }),
  superhero: both({ keys: [9715] }),
  zombie: both({ words: ['zombie'] }),
};
export const themeKeys = () => Object.keys(THEMES);

export function createThemes({ tmdb }) {
  // What to ask TMDB for one theme and one kind: { genre, keys }, or null when there is nothing (a keyword that TMDB does not know).
  async function plan(theme, kind) {
    const p = THEMES[theme]?.[kind];
    if (!p) return null;
    const found = await Promise.all((p.words || []).map((w) => tmdb.keywordId(w).catch(() => null)));
    const keys = [...(p.keys || []), ...found.filter(Boolean)].filter((k, i, all) => all.indexOf(k) === i);
    if (p.words && !keys.length) return null; // the keyword is not known (here)
    return { genre: p.genre || null, keys };
  }
  return {
    plan,
  };
}
