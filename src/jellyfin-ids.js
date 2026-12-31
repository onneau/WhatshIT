// Jellyfin can be set up more than once (your own server, one of a friend, ...). Every Jellyfin is a source of its own, with the id
// 'jellyfin' (the first, the one that was always there), 'jellyfin2', 'jellyfin3' and so on. Each has its own library (other numbers for the
// same movie), its own users and its own resume points, so the library, the watch status and the queue of changes are kept per id. The ids
// end up in the database (library.source, outbox.server, watched.source, user_jellyfin.server and the columns jellyfin_ms, jellyfin2_ms, ...
// of progress), so they must never change.
export const JELLYFIN_IDS = ['jellyfin', 'jellyfin2', 'jellyfin3', 'jellyfin4', 'jellyfin5', 'jellyfin6'];

export const isJellyfin = (id) => JELLYFIN_IDS.includes(id);

// 'jellyfin' -> 'JELLYFIN', 'jellyfin2' -> 'JELLYFIN2': the start of the names in .env (JELLYFIN_URL, JELLYFIN2_URL, ...).
export const jellyfinEnvPrefix = (id) => id.toUpperCase();
