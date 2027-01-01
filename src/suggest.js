import { t } from './i18n.js';
import { themeKeys } from './themes.js';

// "What shall I watch?" (Discover): suggestions by type, genre, theme and the language something was made in.
//
//  - The type is films, series, both, or documentaries (films and series with the genre documentary, see DOC).
//  - The genre is one you choose, or "auto": the genres you watched most. TMDB has other genres for series than for films, so a genre here is
//    a name of our own with the number for each of them. A genre that TMDB does not have for series gives films only. Documentary, history
//    and music are not genres here: documentaries are a type, and history and music are themes (themes.js, which also has them for series),
//    so no choice is in two lists. The two lists are complementary: a genre and a theme go together.
//  - Only titles with enough votes count, so that the score means something. For another language than English that is a lot fewer votes.
//  - A theme (true crime, heists, ...; see themes.js) narrows it down: it goes together with the genre you choose. Without a genre choice
//    "what I watch a lot" does not count then, and not with documentaries either: the theme or the type is the choice.
//  - Only well-known titles (a good score, enough votes), or with `wide` the lesser-known ones too.
//  - What you have handled already is left out by the caller, just like in the other lists of Discover.

// key, name, number for films, number for series
const GENRES = [
  ['action', () => t('Action'), 28, 10759], ['adventure', () => t('Adventure'), 12, 10759], ['animation', () => t('Animation'), 16, 16],
  ['comedy', () => t('Comedy'), 35, 35], ['crime', () => t('Crime'), 80, 80],
  ['drama', () => t('Drama'), 18, 18], ['family', () => t('Family'), 10751, 10751], ['fantasy', () => t('Fantasy'), 14, 10765],
  ['horror', () => t('Horror'), 27, null],
  ['mystery', () => t('Mystery'), 9648, 9648], ['romance', () => t('Romance'), 10749, null], ['scifi', () => t('Science fiction'), 878, 10765],
  ['thriller', () => t('Thriller'), 53, null], ['war', () => t('War'), 10752, 10768], ['western', () => t('Western'), 37, 37],
];
const TOP = 3; // this many of your most watched genres count for "auto"
const TYPES = ['movie', 'tv'];
export const DOC = 'doc'; // the type "documentaries": films and series
const DOCUMENTARY = 99; // the genre of TMDB, the same for films and series

// Sorted by name: the list of the website is the same, in the language of the person.
export const genreList = () => GENRES.map(([key, name, movie, tv]) => ({ key, name: name(), movie: movie !== null, tv: tv !== null }))
  .sort((a, b) => a.name.localeCompare(b.name));

// A choice as it is stored and sent, checked. type '' = films and series, 'doc' = documentaries, genre '' = every genre, lang '' = every language,
// theme '' = none, wide = the lesser-known titles too.
export function cleanChoice(v) {
  let x = v;
  try {
    if (typeof x === 'string') x = JSON.parse(x);
  } catch { x = null; }
  let type = TYPES.includes(x?.type) || x?.type === DOC ? x.type : '';
  let genre = x?.genre === '' || GENRES.some(([k]) => k === x?.genre) ? x.genre : 'auto';
  let theme = themeKeys().includes(x?.theme) ? x.theme : '';
  // Saved before documentary, history and music moved: documentaries are the type now, history and music a theme.
  if (x?.genre === 'documentary') [type, genre] = [DOC, '']; // (the genre of a film and the genre of a series are the same: both kinds)
  if ((x?.genre === 'history' || x?.genre === 'music') && !theme) [theme, genre] = [x.genre, ''];
  else if (x?.genre === 'history' || x?.genre === 'music') genre = '';
  if (x?.theme === 'documentary') type = DOC;
  return {
    type,
    genre,
    lang: typeof x?.lang === 'string' && /^[a-z]{2}$/.test(x.lang) ? x.lang : '',
    theme,
    wide: x?.wide === true || x?.wide === '1',
  };
}

export function createSuggest({ db, tmdb, themes }) {
  const watchedGenres = db.prepare(
    `SELECT t.genres FROM titles t WHERE t.type = ?1 AND t.genres IS NOT NULL
       AND EXISTS (SELECT 1 FROM watched w WHERE w.user_id = ?2 AND w.type = t.type AND w.tmdb_id = t.tmdb_id)`,
  );

  // The genres this person watched most, as [{ id, name }]. The titles hold the names, TMDB has the numbers that go with them.
  async function favourites(userId, type) {
    const count = new Map();
    for (const r of watchedGenres.all(type, Number(userId))) {
      let names = [];
      try {
        names = JSON.parse(r.genres) || [];
      } catch { /* unreadable: does not count */ }
      for (const n of names) count.set(n, (count.get(n) || 0) + 1);
    }
    if (!count.size) return [];
    const ids = new Map((await tmdb.genres(type).catch(() => [])).map((g) => [g.name, g.id]));
    return [...count].filter(([n]) => ids.has(n)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, TOP).map(([name]) => ({ id: ids.get(name), name }));
  }

  return {
    // Returns { page(n) -> { items, more }, because }: because = the names of the genres behind "auto".
    // wide: also the lesser-known titles (a lower score, fewer votes), for when what fits your choice well has run out.
    async reader(userId, choice, { wide = false } = {}) {
      const { type, genre, lang, theme } = cleanChoice(choice);
      const doc = type === DOC;
      const row = GENRES.find(([k]) => k === genre);
      const plans = [];
      const because = new Set();
      for (const kind of TYPES.filter((k) => !type || doc || k === type)) {
        const tp = theme ? await themes.plan(theme, kind) : null;
        if (theme && !tp) continue; // this theme has nothing for this kind
        let ids = [];
        if (row) {
          const id = kind === 'movie' ? row[2] : row[3];
          if (id === null) continue; // TMDB does not have this genre for series
          ids = [id];
        } else if (genre === 'auto' && !theme && !doc) {
          const mine = await favourites(userId, kind);
          for (const g of mine) because.add(g.name);
          ids = mine.map((g) => g.id);
        }
        // With a theme or documentaries all of the genres count: the one you chose, the one of the theme and documentary.
        const wanted = [...ids, tp?.genre, doc ? DOCUMENTARY : null].filter((g, i, all) => g && all.indexOf(g) === i);
        plans.push(theme || doc ? { kind, ids: wanted, keys: tp?.keys || [], all: true } : { kind, ids, keys: [], all: false });
      }
      return {
        because: [...because].slice(0, TOP),
        // Films and series take turns.
        async page(n) {
          const got = await Promise.all(plans.map((p) => tmdb.suggest(p.kind, { genres: p.ids, keys: p.keys, all: p.all, lang, page: n, wide })));
          const longest = Math.max(0, ...got.map((g) => g.items.length));
          return { items: Array.from({ length: longest }, (_, i) => got.map((g) => g.items[i])).flat().filter(Boolean), more: got.some((g) => g.more) };
        },
      };
    },
  };
}
