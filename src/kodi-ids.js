// Kodi can be set up more than once (living room, Shield, tablet, ...). Every Kodi is a source of its own, with the id 'kodi' (the first,
// the one that was always there), 'kodi2', 'kodi3' and so on. Each has its own library (other numbers for the same movie) and its own
// resume points, so the library, the watch status and the queue of changes are kept per id. The ids end up in the database (library.source,
// outbox.server, watched.source and the columns kodi_ms, kodi2_ms, ... of progress), so they must never change.
export const KODI_IDS = ['kodi', 'kodi2', 'kodi3', 'kodi4', 'kodi5', 'kodi6'];

export const isKodi = (id) => KODI_IDS.includes(id);

// 'kodi' -> 'KODI', 'kodi2' -> 'KODI2': the start of the names in .env (KODI_URL, KODI2_URL, ...).
export const kodiEnvPrefix = (id) => id.toUpperCase();

// The name of the column in progress with the resume point that was last seen at this server.
export const seenColumn = (server) => `${server}_ms`;
