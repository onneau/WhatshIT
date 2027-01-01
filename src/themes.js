// Themes in Discover: documentaries, true crime, history, stories that really happened, nature. A theme is a genre and/or keywords of TMDB, and
// not the same ones for films and series (TMDB has no "history" genre for series, so that one goes by a keyword). The number of a keyword that
// is not fixed here is looked up by its name. "Only documentaries" adds the genre documentary to any theme.

// key, TMDB per kind: genre (one number) and keys (keyword numbers, one of them is enough) and words (keywords that are looked up by name)
const THEMES = {
  documentary: { movie: { genre: 99 }, tv: { genre: 99 } },
  truecrime: { movie: { keys: [33722] }, tv: { keys: [33722] } },
  history: { movie: { genre: 36 }, tv: { words: ['history'] } },
  truestory: { movie: { keys: [9672] }, tv: { keys: [9672] } },
  nature: { movie: { keys: [221355, 5647] }, tv: { keys: [221355, 5647] } },
};
const DOCUMENTARY = 99;
const TYPES = ['movie', 'tv'];

export const themeKeys = () => Object.keys(THEMES);

// A choice as the phone sends it, checked: theme, type ('' = both) and doc (only documentaries).
export const cleanTheme = (q) => ({
  theme: Object.hasOwn(THEMES, q?.theme) ? q.theme : 'documentary',
  type: TYPES.includes(q?.type) ? q.type : '',
  doc: q?.doc === '1' || q?.doc === true,
});

export function createThemes({ tmdb }) {
  return {
    // One page of a theme: films and series take turns. { items, more }.
    async page(choice, n) {
      const { theme, type, doc } = cleanTheme(choice);
      const got = await Promise.all((type ? [type] : TYPES).map(async (kind) => {
        const plan = THEMES[theme][kind];
        const keys = [...(plan.keys || [])];
        for (const w of plan.words || []) {
          const id = await tmdb.keywordId(w).catch(() => null);
          if (id) keys.push(id);
        }
        if (plan.words && !keys.length) return { items: [], more: false }; // the keyword is not known (here)
        const genres = [plan.genre, doc ? DOCUMENTARY : null].filter((g, i, all) => g && all.indexOf(g) === i);
        return tmdb.theme(kind, { genres, keys, page: n });
      }));
      const longest = Math.max(0, ...got.map((g) => g.items.length));
      return { items: Array.from({ length: longest }, (_, i) => got.map((g) => g.items[i])).flat().filter(Boolean), more: got.some((g) => g.more) };
    },
  };
}
