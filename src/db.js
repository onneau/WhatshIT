import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import brand from './brand.js';
import { t } from './i18n.js';
import { KODI_IDS, seenColumn } from './kodi-ids.js';
import { JELLYFIN_IDS } from './jellyfin-ids.js';

// The IPTV tables are separate, because an update from version 3.1 and older has to rebuild the table iptv_items (see rebuildIptvItems).
const IPTV_SCHEMA = `
-- IPTV sources of users (3.2.0): an Xtream login or an m3u list. Login details are only kept here and are never
-- returned by the API. The source from Settings (the administrator's) is not in this table; its number is 0.
CREATE TABLE IF NOT EXISTS iptv_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,        -- 'xtream' or 'm3u'
  label TEXT NOT NULL,
  url TEXT NOT NULL,         -- xtream: the address up to and including the port; m3u: the address of the list
  username TEXT,
  password TEXT,
  secret TEXT NOT NULL,      -- random: signs the play addresses of this source
  created_at INTEGER NOT NULL,
  refreshed_at INTEGER,
  status TEXT,               -- outcome of the last refresh, without address or password
  status_ok INTEGER
);
CREATE INDEX IF NOT EXISTS idx_iptv_sources_user ON iptv_sources (user_id);

-- The movie and series list of an IPTV provider (only the list, no video). See iptv.js.
CREATE TABLE IF NOT EXISTS iptv_items (
  source_id INTEGER NOT NULL DEFAULT 0,  -- 0 = the provider from Settings, otherwise iptv_sources.id
  kind TEXT NOT NULL,        -- 'movie' or 'tv'
  ext_id INTEGER NOT NULL,   -- stream_id (movie) or series_id (series) at the provider
  name TEXT NOT NULL,        -- the name as the provider calls it
  norm TEXT NOT NULL,        -- that name without country tags, quality tags, year and articles, in lower case
  year INTEGER,
  tmdb_id INTEGER,           -- if the provider gives the TMDB number
  ext TEXT,                  -- file type of a movie (mp4, mkv, ...)
  category TEXT,
  url TEXT,                  -- only with an m3u list: the address of the video
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (source_id, kind, ext_id)
);
CREATE INDEX IF NOT EXISTS idx_iptv_tmdb ON iptv_items (source_id, kind, tmdb_id);
CREATE INDEX IF NOT EXISTS idx_iptv_norm ON iptv_items (source_id, kind, norm);

-- Episodes of a series from an m3u list. (With Xtream we ask for them per series at the provider.)
CREATE TABLE IF NOT EXISTS iptv_episodes (
  source_id INTEGER NOT NULL,
  series_id INTEGER NOT NULL,
  season INTEGER NOT NULL,
  episode INTEGER NOT NULL,
  ep_id INTEGER NOT NULL,
  ext TEXT NOT NULL,
  title TEXT,
  url TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (source_id, ep_id)
);
CREATE INDEX IF NOT EXISTS idx_iptv_ep_series ON iptv_episodes (source_id, series_id, season, episode);

-- When we last tried to read the provider from Settings (source 0), even if that failed. This keeps "at most
-- once a day" true after an error and after a restart; otherwise a provider that refuses would be hit again every hour.
-- attempted_at 0 means: never tried yet (after another login). Users' sources keep this in iptv_sources.refreshed_at.
CREATE TABLE IF NOT EXISTS iptv_attempts (
  source_id INTEGER PRIMARY KEY,
  attempted_at INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  message TEXT
);

-- If a source (or the user) disappears, so does what we had read from it.
CREATE TRIGGER IF NOT EXISTS iptv_sources_gone AFTER DELETE ON iptv_sources
BEGIN
  DELETE FROM iptv_items WHERE source_id = OLD.id;
  DELETE FROM iptv_episodes WHERE source_id = OLD.id;
END;
`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  plex_token TEXT,
  jellyfin_user_id TEXT,
  jellyfin_name TEXT,
  writeback INTEGER NOT NULL DEFAULT 1,
  kodi INTEGER NOT NULL DEFAULT 0, -- the watch status of Kodi belongs to this user (at most one)
  created_at INTEGER NOT NULL
);

-- Sharing a list beyond this installation (src/sharelinks.js).
-- The owner's side: the secret link of a list (the token is kept so that the owner can see it again; lookups go by its hash), and titles
-- that a visitor suggested and that wait for the owner's approval.
CREATE TABLE IF NOT EXISTS list_links (
  list_id INTEGER PRIMARY KEY REFERENCES lists(id) ON DELETE CASCADE,
  token TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS list_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  who TEXT NOT NULL DEFAULT '',     -- the name the visitor gave (free text)
  via TEXT NOT NULL DEFAULT 'web',  -- 'web' (the page of the link) or 'app' (an installation of their own)
  created_at INTEGER NOT NULL,
  UNIQUE (list_id, type, tmdb_id)
);
-- The recipient's side: a list that follows a link of someone else. url holds the secret: it never goes into an answer or the log.
CREATE TABLE IF NOT EXISTS list_subscriptions (
  list_id INTEGER PRIMARY KEY REFERENCES lists(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  remote_name TEXT NOT NULL,
  remote_by TEXT NOT NULL DEFAULT '',
  can_suggest INTEGER NOT NULL DEFAULT 1,
  checked_at INTEGER,
  status TEXT,
  status_ok INTEGER
);
-- What the other side had when we last looked and the recipient decided about it, to see what is new.
CREATE TABLE IF NOT EXISTS list_remote_items (
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  PRIMARY KEY (list_id, type, tmdb_id)
);
-- Changes at the other side that wait for the recipient's approval.
CREATE TABLE IF NOT EXISTS list_pending (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  op TEXT NOT NULL,                 -- 'add' or 'remove'
  found_at INTEGER NOT NULL,
  UNIQUE (list_id, type, tmdb_id)
);
-- Titles that the recipient put in such a list and that still have to go to the owner as a suggestion.
CREATE TABLE IF NOT EXISTS list_outbound (
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (list_id, type, tmdb_id)
);

-- Inviting someone to a list by name (src/invites.js): a link of their own plus a one-time code. Only hashes of the code and of the keys.
CREATE TABLE IF NOT EXISTS list_invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  token TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  direct INTEGER NOT NULL DEFAULT 1,   -- 1 = what they add is in the list at once, 0 = the owner approves it first
  code_hash TEXT,
  code_expires INTEGER,
  code_tries INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  opened_at INTEGER,                   -- the last time a code was exchanged
  opened_seen INTEGER NOT NULL DEFAULT 1 -- 0 = the owner has not seen yet that it was opened
);
CREATE INDEX IF NOT EXISTS list_invites_list ON list_invites(list_id);
-- The browsers and servers that exchanged a code.
CREATE TABLE IF NOT EXISTS list_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invite_id INTEGER NOT NULL REFERENCES list_invites(id) ON DELETE CASCADE,
  key_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,                  -- 'browser' or 'server'
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
-- The last change of every title in a list, also of what was taken out: that is how two servers know which change is the latest. Filled by
-- the triggers at the end, so that no change can be forgotten. dirty = still has to go to the server of the owner.
CREATE TABLE IF NOT EXISTS list_sync (
  list_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  on_list INTEGER NOT NULL,
  at INTEGER NOT NULL,
  dirty INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (list_id, type, tmdb_id)
);
-- What people from outside (src 'i<invite>') or at the other server (src 'r:<name>') watched of the titles in a list.
CREATE TABLE IF NOT EXISTS list_seen (
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  src TEXT NOT NULL,
  who TEXT NOT NULL,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  status TEXT NOT NULL,                -- 'seen' or 'partial'
  season INTEGER,
  episode INTEGER,                     -- for a series: how far
  PRIMARY KEY (list_id, src, type, tmdb_id)
);
CREATE TABLE IF NOT EXISTS list_prefs (
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  show_seen INTEGER NOT NULL,          -- may the others in the list see what this person watched?
  PRIMARY KEY (list_id, user_id)
);
-- "Watched together": the question to the others whether they saw it too, and for whom it is still open ('u<user>' or 'i<invite>').
CREATE TABLE IF NOT EXISTS list_together (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,                   -- the same on both servers
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  season INTEGER,
  episode INTEGER,
  by_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  wire INTEGER NOT NULL DEFAULT 0,     -- 1 = still has to go to the owner's server, 2 = came from there, not confirmed yet
  UNIQUE (list_id, uid)
);
CREATE TABLE IF NOT EXISTS list_together_to (
  together_id INTEGER NOT NULL REFERENCES list_together(id) ON DELETE CASCADE,
  who TEXT NOT NULL,
  PRIMARY KEY (together_id, who)
);

-- The TVs on which a title can be opened from the phone (src/tvs.js).
CREATE TABLE IF NOT EXISTS open_tvs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  host TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
-- The certificate with which this server is known to those TVs, made at the first pairing.
CREATE TABLE IF NOT EXISTS open_tv_cert (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cert TEXT NOT NULL,
  key TEXT NOT NULL
);

-- Every Kodi in which someone linked their account through the add-on (src/kodiaddon.js). Only the hash of the key is kept.
CREATE TABLE IF NOT EXISTS kodi_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

-- The picture that someone uploaded as their profile picture (users.avatar = 'img:<number>'). See src/avatars.js.
CREATE TABLE IF NOT EXISTS user_avatars (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data BLOB NOT NULL
);

-- A watch link that someone added to a title themselves (see src/titlelinks.js). For everybody who uses this installation.
CREATE TABLE IF NOT EXISTS title_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  label TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (type, tmdb_id, url)
);

CREATE TABLE IF NOT EXISTS titles (
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  original_title TEXT,
  year INTEGER,
  overview TEXT,
  poster TEXT,
  backdrop TEXT,
  rating REAL,
  status TEXT,
  total_episodes INTEGER,
  total_seasons INTEGER,
  tvdb_id INTEGER,
  imdb_id TEXT,
  runtime INTEGER,
  genres TEXT,
  networks TEXT,
  refresh_after INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (type, tmdb_id)
);

CREATE TABLE IF NOT EXISTS watched (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  season INTEGER NOT NULL DEFAULT 0,
  episode INTEGER NOT NULL DEFAULT 0,
  watched_at INTEGER NOT NULL,
  source TEXT NOT NULL,
  PRIMARY KEY (user_id, type, tmdb_id, season, episode)
);
CREATE INDEX IF NOT EXISTS idx_watched_user_at ON watched (user_id, watched_at DESC);

-- "Not interested": hidden per user in Discover.
CREATE TABLE IF NOT EXISTS dismissed (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, type, tmdb_id)
);

-- Lists of your own per user ("Movie night", "Watching with Anna"): name and description are free text.
CREATE TABLE IF NOT EXISTS lists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS lists_user_name ON lists(user_id, name COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS list_items (
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (list_id, type, tmdb_id)
);
CREATE INDEX IF NOT EXISTS list_items_title ON list_items(type, tmdb_id);
-- Sharing a list with another user: view only (can_edit = 0) or add together (can_edit = 1).
CREATE TABLE IF NOT EXISTS list_shares (
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  can_edit INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (list_id, user_id)
);
CREATE INDEX IF NOT EXISTS list_shares_user ON list_shares(user_id);

CREATE TABLE IF NOT EXISTS watchlist (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, type, tmdb_id)
);

-- Resume point ("left off at"). position_ms is the truth in the app; plex_ms and jellyfin_ms are
-- the values we last saw or wrote there, so that we know which side something changed on.
CREATE TABLE IF NOT EXISTS progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  season INTEGER NOT NULL DEFAULT 0,
  episode INTEGER NOT NULL DEFAULT 0,
  position_ms INTEGER NOT NULL,
  duration_ms INTEGER,
  updated_at INTEGER NOT NULL,
  plex_ms INTEGER,
  jellyfin_ms INTEGER,
  jellyfin2_ms INTEGER,
  jellyfin3_ms INTEGER,
  jellyfin4_ms INTEGER,
  jellyfin5_ms INTEGER,
  jellyfin6_ms INTEGER,
  kodi_ms INTEGER,
  kodi2_ms INTEGER,
  kodi3_ms INTEGER,
  kodi4_ms INTEGER,
  kodi5_ms INTEGER,
  kodi6_ms INTEGER,
  PRIMARY KEY (user_id, type, tmdb_id, season, episode)
);

-- Which user of a Jellyfin server is this person, for the servers after the first one (3.34.0). The first Jellyfin keeps its link in
-- users.jellyfin_user_id and users.jellyfin_name. Every Jellyfin has users of its own, so this is kept per server.
CREATE TABLE IF NOT EXISTS user_jellyfin (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  server TEXT NOT NULL,
  jellyfin_user_id TEXT,
  jellyfin_name TEXT,
  PRIMARY KEY (user_id, server)
);

-- Queue of changes that still have to go to Plex or Jellyfin. season/episode -1 = whole title / whole season.
CREATE TABLE IF NOT EXISTS outbox (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  server TEXT NOT NULL,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  season INTEGER NOT NULL DEFAULT -1,
  episode INTEGER NOT NULL DEFAULT -1,
  created_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  PRIMARY KEY (user_id, server, type, tmdb_id, season, episode)
);

CREATE TABLE IF NOT EXISTS library (
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  source TEXT NOT NULL,
  ext_id TEXT,
  added_at INTEGER,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (type, tmdb_id, source)
);
CREATE INDEX IF NOT EXISTS idx_library_ext ON library (source, ext_id);

-- Titles at a server without a link to TMDB, and the choice of the administrator (3.19.0), see unlinked.js. year 0 = unknown.
CREATE TABLE IF NOT EXISTS library_unlinked (
  source TEXT NOT NULL,
  type TEXT NOT NULL,
  ext_id TEXT NOT NULL,
  name TEXT NOT NULL,
  year INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  added_at INTEGER,
  PRIMARY KEY (source, type, ext_id)
);
-- A folder (or loose file) of the file server that belongs to a title (3.21.0), see files.js. season: for files with only an episode number.
CREATE TABLE IF NOT EXISTS file_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  season INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS library_links (
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  year INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (type, name, year)
);

CREATE TABLE IF NOT EXISTS arr (
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  arr_id INTEGER,
  monitored INTEGER NOT NULL DEFAULT 0,
  has_file INTEGER NOT NULL DEFAULT 0,
  file_count INTEGER NOT NULL DEFAULT 0,
  episode_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (type, tmdb_id)
);

-- Streaming services per country (TMDB, data from JustWatch). kind: flatrate, free, ads, rent or buy.
CREATE TABLE IF NOT EXISTS providers (
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  region TEXT NOT NULL,
  kind TEXT NOT NULL,
  provider_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  logo TEXT,
  priority INTEGER,
  PRIMARY KEY (type, tmdb_id, region, kind, provider_id)
);

-- Release calendar. kind: season, episode, digital or cinema. region is empty for series.
CREATE TABLE IF NOT EXISTS releases (
  type TEXT NOT NULL,
  tmdb_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '',
  season INTEGER NOT NULL DEFAULT 0,
  episode INTEGER NOT NULL DEFAULT 0,
  date TEXT NOT NULL,
  PRIMARY KEY (type, tmdb_id, kind, region, season, episode)
);
CREATE INDEX IF NOT EXISTS idx_releases_date ON releases (date);

CREATE TABLE IF NOT EXISTS cache (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires INTEGER NOT NULL
);

CREATE TRIGGER IF NOT EXISTS list_items_in AFTER INSERT ON list_items BEGIN
  DELETE FROM list_sync WHERE list_id = NEW.list_id AND type = NEW.type AND tmdb_id = NEW.tmdb_id;
  INSERT INTO list_sync(list_id, type, tmdb_id, on_list, at, dirty) VALUES(NEW.list_id, NEW.type, NEW.tmdb_id, 1, NEW.added_at, 1);
END;
CREATE TRIGGER IF NOT EXISTS list_items_out AFTER DELETE ON list_items WHEN EXISTS (SELECT 1 FROM lists WHERE id = OLD.list_id) BEGIN
  DELETE FROM list_sync WHERE list_id = OLD.list_id AND type = OLD.type AND tmdb_id = OLD.tmdb_id;
  INSERT INTO list_sync(list_id, type, tmdb_id, on_list, at, dirty)
    VALUES(OLD.list_id, OLD.type, OLD.tmdb_id, 0, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), 1);
END;
CREATE TRIGGER IF NOT EXISTS lists_out AFTER DELETE ON lists BEGIN
  DELETE FROM list_sync WHERE list_id = OLD.id;
END;
${IPTV_SCHEMA}
-- Logging in (3.0.0). A session is a random number in a cookie; only its hash is kept here.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
-- One-time code to choose a password (invitation or recovery). Here too only a hash.
CREATE TABLE IF NOT EXISTS auth_codes (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  purpose TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- Logging in on the TV (3.4.0): a device has a cookie of its own (only the hash is kept here) and remembers who has logged in before.
CREATE TABLE IF NOT EXISTS tv_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tv_profiles (
  device_id INTEGER NOT NULL REFERENCES tv_devices(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, user_id)
);

CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  message TEXT
);

-- The log for the administrator (3.6.0), see applog.js. level: 0 detail, 1 info, 2 warning, 3 error.
CREATE TABLE IF NOT EXISTS app_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  level INTEGER NOT NULL,
  area TEXT NOT NULL,
  message TEXT NOT NULL,
  detail TEXT
);
`;

const tableExists = (db, name) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
const hasColumn = (db, table, col) =>
  db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);

// Columns that were added later, for databases that already existed.
function ensureColumns(db) {
  if (!hasColumn(db, 'users', 'kodi')) db.exec('ALTER TABLE users ADD COLUMN kodi INTEGER NOT NULL DEFAULT 0');
  if (!hasColumn(db, 'progress', 'kodi_ms')) db.exec('ALTER TABLE progress ADD COLUMN kodi_ms INTEGER');
  // More than one Kodi (3.10.0): the resume point last seen at each Kodi, in kodi2_ms to kodi6_ms.
  for (const id of KODI_IDS.slice(1)) {
    if (!hasColumn(db, 'progress', seenColumn(id))) db.exec(`ALTER TABLE progress ADD COLUMN ${seenColumn(id)} INTEGER`);
  }
  // More than one Jellyfin (3.34.0): the resume point last seen at each server, in jellyfin2_ms to jellyfin6_ms.
  for (const id of JELLYFIN_IDS.slice(1)) {
    if (!hasColumn(db, 'progress', `${id}_ms`)) db.exec(`ALTER TABLE progress ADD COLUMN ${id}_ms INTEGER`);
  }
  // Sharing lists (3.1.0): who added a title to a shared list (empty = the owner, also for older titles).
  if (!hasColumn(db, 'list_items', 'added_by')) db.exec('ALTER TABLE list_items ADD COLUMN added_by INTEGER');
  // Accounts (3.0.0)
  if (!hasColumn(db, 'users', 'password_hash')) db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT');
  if (!hasColumn(db, 'users', 'role')) db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
  if (!hasColumn(db, 'users', 'disabled')) db.exec('ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0');
  // Profile picture (3.11.0): empty, 'icon:<name>:<colour>' or 'img:<number>' (src/avatars.js).
  if (!hasColumn(db, 'users', 'avatar')) db.exec('ALTER TABLE users ADD COLUMN avatar TEXT');
  // Someone from outside who put a title in a list (3.25.0): their name, and their invitation as long as it exists.
  if (!hasColumn(db, 'list_items', 'added_name')) db.exec('ALTER TABLE list_items ADD COLUMN added_name TEXT');
  if (!hasColumn(db, 'list_items', 'added_invite')) db.exec('ALTER TABLE list_items ADD COLUMN added_invite INTEGER');
  // The key with which this server keeps a list in sync with the owner's server (3.25.0). Empty = a list from a link without a code.
  if (!hasColumn(db, 'list_subscriptions', 'key')) db.exec('ALTER TABLE list_subscriptions ADD COLUMN key TEXT');
  // Languages this user does not want to see in Discover (3.24.0): JSON, { movie: ['ko'], tv: [] }.
  if (!hasColumn(db, 'users', 'hide_langs')) db.exec('ALTER TABLE users ADD COLUMN hide_langs TEXT');
  // When the list of this source is read (3.28.0, see schedule.js). Empty = at the times from Settings.
  // One household, several IPTV subscriptions (3.32.0). shared: the administrator lets the household use this source. max_streams: how many
  // may play at the same time, empty = one as soon as more people can use it, 0 = not watched.
  if (!hasColumn(db, 'iptv_sources', 'shared')) db.exec('ALTER TABLE iptv_sources ADD COLUMN shared INTEGER NOT NULL DEFAULT 0');
  if (!hasColumn(db, 'iptv_sources', 'max_streams')) db.exec('ALTER TABLE iptv_sources ADD COLUMN max_streams INTEGER');
  // can_iptv: belongs to the household, so may use its IPTV. iptv_priority: may stop somebody else's stream when nothing is free.
  // A PIN to switch users on a device that knows you (3.33.0), and how often it was wrong there.
  if (!hasColumn(db, 'users', 'pin_hash')) db.exec('ALTER TABLE users ADD COLUMN pin_hash TEXT');
  if (!hasColumn(db, 'tv_profiles', 'fails')) db.exec('ALTER TABLE tv_profiles ADD COLUMN fails INTEGER NOT NULL DEFAULT 0');
  if (!hasColumn(db, 'users', 'can_iptv')) db.exec('ALTER TABLE users ADD COLUMN can_iptv INTEGER NOT NULL DEFAULT 0');
  if (!hasColumn(db, 'users', 'iptv_priority')) {
    db.exec("ALTER TABLE users ADD COLUMN iptv_priority INTEGER NOT NULL DEFAULT 0; UPDATE users SET iptv_priority = 1 WHERE role = 'admin'");
  }
  if (!hasColumn(db, 'iptv_sources', 'schedule')) db.exec('ALTER TABLE iptv_sources ADD COLUMN schedule TEXT');
  // May open titles on a TV of the house (3.27.0). Off until the administrator allows it.
  if (!hasColumn(db, 'users', 'can_tv')) db.exec('ALTER TABLE users ADD COLUMN can_tv INTEGER NOT NULL DEFAULT 0');
  // Which film collection a film belongs to (3.33.0), to keep those together on the watchlist. What is on a list now is looked up again.
  if (!hasColumn(db, 'titles', 'collection_id')) {
    db.exec('ALTER TABLE titles ADD COLUMN collection_id INTEGER; ALTER TABLE titles ADD COLUMN collection_name TEXT; ALTER TABLE titles ADD COLUMN collection_poster TEXT;');
    if (hasColumn(db, 'titles', 'refresh_after')) db.exec("UPDATE titles SET refresh_after = 0 WHERE type = 'movie' AND tmdb_id IN (SELECT tmdb_id FROM watchlist WHERE type = 'movie')");
  }
  // The calendar of the house (3.36.0): with what is in the library and with Sonarr and Radarr. Everybody else has one of their own lists.
  if (!hasColumn(db, 'users', 'house_calendar')) {
    db.exec('ALTER TABLE users ADD COLUMN house_calendar INTEGER NOT NULL DEFAULT 0');
    const keep = db.prepare('UPDATE users SET house_calendar = 1 WHERE name = ? COLLATE NOCASE');
    for (const name of brand.houseCalendar) keep.run(name);
  }
  // The languages whose versions come first at IPTV (3.41.0): JSON, ['nl', 'en']. Empty = not chosen yet: then the language of the edition counts.
  if (!hasColumn(db, 'users', 'iptv_langs')) db.exec('ALTER TABLE users ADD COLUMN iptv_langs TEXT');
  // What somebody chose at "What shall I watch?" (3.36.0): JSON, { type, genre, lang } and since 3.40.0 theme. See suggest.js.
  if (!hasColumn(db, 'users', 'suggest')) db.exec('ALTER TABLE users ADD COLUMN suggest TEXT');
  // 1 = a new account that still has to go through "Get started" (3.36.0).
  if (!hasColumn(db, 'users', 'setup')) db.exec('ALTER TABLE users ADD COLUMN setup INTEGER NOT NULL DEFAULT 0');
  // A TV, or a phone or computer that several people share (3.36.0)? Until then only the name told them apart, in one of two languages.
  if (!hasColumn(db, 'tv_devices', 'is_tv')) {
    db.exec("ALTER TABLE tv_devices ADD COLUMN is_tv INTEGER NOT NULL DEFAULT 1; UPDATE tv_devices SET is_tv = 0 WHERE name IN ('iPhone', 'iPad', 'Android phone', 'Android-telefoon', 'Computer')");
  }
  // The address with which a TV last talked to us: how a TV is recognised as one that was also paired for "Open on the TV" (3.36.1).
  if (!hasColumn(db, 'tv_devices', 'last_ip')) db.exec('ALTER TABLE tv_devices ADD COLUMN last_ip TEXT');
  if (!hasColumn(db, 'users', 'can_kodi')) db.exec('ALTER TABLE users ADD COLUMN can_kodi INTEGER NOT NULL DEFAULT 1');
  if (!hasColumn(db, 'users', 'can_request')) {
    db.exec('ALTER TABLE users ADD COLUMN can_request INTEGER NOT NULL DEFAULT 0');
    // Whoever was already there could already request from Radarr and Sonarr: that stays. New accounts start without that right.
    db.exec('UPDATE users SET can_request = 1');
  }
}

// There is always an administrator: if there is none, the first user becomes one (the owner of this installation).
function ensureAdmin(db) {
  if (db.prepare("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").get()) return;
  db.prepare("UPDATE users SET role = 'admin', can_kodi = 1, can_request = 1, disabled = 0 WHERE id = (SELECT MIN(id) FROM users)").run();
}

function ensureDefaultUser(db, o = {}) {
  const existing = db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get();
  if (existing) return Number(existing.id);
  const r = db
    .prepare(
      'INSERT INTO users(name, plex_token, jellyfin_user_id, jellyfin_name, writeback, iptv_priority, created_at) VALUES(?, ?, ?, ?, 1, 1, ?)',
    )
    .run(o.defaultUser || t('Me'), o.plexToken || null, o.jellyfinUserId || null, o.jellyfinUser || null, Date.now());
  return Number(r.lastInsertRowid);
}

// Up to and including 3.1, iptv_items had no source_id (there was one provider). That list stays as source 0, the provider from Settings.
function rebuildIptvItems(db) {
  if (!tableExists(db, 'iptv_items') || hasColumn(db, 'iptv_items', 'source_id')) return;
  db.exec('BEGIN');
  try {
    db.exec('DROP INDEX IF EXISTS idx_iptv_tmdb; DROP INDEX IF EXISTS idx_iptv_norm; ALTER TABLE iptv_items RENAME TO iptv_items_v1;');
    db.exec(IPTV_SCHEMA);
    db.exec(
      `INSERT INTO iptv_items(source_id, kind, ext_id, name, norm, year, tmdb_id, ext, category, seen_at)
       SELECT 0, kind, ext_id, name, norm, year, tmdb_id, ext, category, seen_at FROM iptv_items_v1;
       DROP TABLE iptv_items_v1;`,
    );
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// Converts a v1 database (without users) to v2. Existing watch history and watchlist go to the first user.
function migrate(db, opts) {
  rebuildIptvItems(db);
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version >= 2) {
    db.exec(SCHEMA);
    ensureColumns(db);
    // The log area Settings was called 'instellingen' until version 3.9.0.
    db.exec("UPDATE app_log SET area = 'settings' WHERE area = 'instellingen'");
    ensureDefaultUser(db, opts);
    return;
  }
  const legacyWatched = tableExists(db, 'watched') && !hasColumn(db, 'watched', 'user_id');
  const legacyWatchlist = tableExists(db, 'watchlist') && !hasColumn(db, 'watchlist', 'user_id');
  db.exec('BEGIN');
  try {
    if (legacyWatched) db.exec('DROP INDEX IF EXISTS idx_watched_at; ALTER TABLE watched RENAME TO watched_v1;');
    if (legacyWatchlist) db.exec('ALTER TABLE watchlist RENAME TO watchlist_v1;');
    db.exec(SCHEMA);
    ensureColumns(db);
    if (!hasColumn(db, 'titles', 'networks')) db.exec('ALTER TABLE titles ADD COLUMN networks TEXT');
    if (!hasColumn(db, 'titles', 'refresh_after')) {
      db.exec('ALTER TABLE titles ADD COLUMN refresh_after INTEGER NOT NULL DEFAULT 0');
    }
    const uid = ensureDefaultUser(db, opts);
    if (legacyWatched) {
      db.prepare(
        `INSERT OR IGNORE INTO watched(user_id, type, tmdb_id, season, episode, watched_at, source)
         SELECT ?, type, tmdb_id, season, episode, watched_at, source FROM watched_v1`,
      ).run(uid);
      db.exec('DROP TABLE watched_v1');
    }
    if (legacyWatchlist) {
      db.prepare(
        'INSERT OR IGNORE INTO watchlist(user_id, type, tmdb_id, added_at) SELECT ?, type, tmdb_id, added_at FROM watchlist_v1',
      ).run(uid);
      db.exec('DROP TABLE watchlist_v1');
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  db.exec('PRAGMA user_version = 2');
}

export function openDb(dir, opts = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, `${brand.slug}.db`));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  migrate(db, opts);
  ensureAdmin(db);
  // Clean up expired sessions and codes, like the cache.
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('DELETE FROM auth_codes WHERE expires_at < ?').run(Date.now());
  // Clean up expired cache rows at startup.
  db.prepare('DELETE FROM cache WHERE expires < ?').run(Date.now() - 7 * 86400e3);
  return db;
}

// The random key of this installation for signing the addresses that a player gets (a player cannot send a cookie). Made once and kept in
// the database, so that an address survives a restart.
export function signingSecret(db) {
  db.exec('CREATE TABLE IF NOT EXISTS file_secret (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL)');
  db.prepare('INSERT OR IGNORE INTO file_secret(id, value) VALUES(1, ?)').run(crypto.randomBytes(32).toString('hex'));
  return db.prepare('SELECT value FROM file_secret WHERE id = 1').get().value;
}

// Synchronous transaction. fn must not contain an await.
export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
