import crypto from 'node:crypto';
import { httpError } from './http.js';
import { tx } from './db.js';
import { t } from './i18n.js';
import { parseAvatar } from './avatars.js';

const clean = (v) => (typeof v === 'string' ? v.trim() : v);

// What is stored (or sent) as languages to hide, checked: only two-letter codes, each once.
function hideLangs(u) {
  let v = u?.hide_langs;
  try {
    if (typeof v === 'string') v = JSON.parse(v);
  } catch { v = null; }
  const codes = (x) => (Array.isArray(x) ? [...new Set(x.filter((c) => typeof c === 'string' && /^[a-z]{2}$/.test(c)))].slice(0, 60) : []);
  return { movie: codes(v?.movie), tv: codes(v?.tv) };
}

export function createUsers({ db, cfg }) {
  const byId = db.prepare('SELECT * FROM users WHERE id = ?');
  const byName = db.prepare('SELECT * FROM users WHERE name = ? COLLATE NOCASE');
  const all = () => db.prepare('SELECT * FROM users ORDER BY id').all();

  // What the interface gets to see. The Plex token never goes outside.
  const pub = (u) => ({
    id: Number(u.id),
    name: u.name,
    has_plex: !!u.plex_token,
    jellyfin_user_id: u.jellyfin_user_id || null,
    jellyfin_name: u.jellyfin_name || null,
    writeback: !!u.writeback,
    kodi: !!u.kodi, // the watch status of Kodi belongs to this person
    role: u.role === 'admin' ? 'admin' : 'user',
    admin: u.role === 'admin',
    disabled: !!u.disabled,
    has_password: !!u.password_hash,
    has_pin: !!u.pin_hash, // switches with a PIN on a device that knows them
    can_kodi: u.role === 'admin' || !!u.can_kodi, // may watch through the administrator's Kodi
    can_iptv: u.role === 'admin' || !!u.can_iptv, // belongs to the household: may use its IPTV
    iptv_priority: !!u.iptv_priority, // goes first at IPTV: may stop somebody else's stream
    can_tv: u.role === 'admin' || !!u.can_tv, // may open titles on a TV of the house
    can_request: u.role === 'admin' || !!u.can_request, // may request movies and series from Radarr and Sonarr
    hide_langs: hideLangs(u), // languages left out of Discover: { movie: [], tv: [] }
    avatar: u.avatar || null, // 'icon:<name>:<colour>' or 'img:<number>', empty = the standard picture
  });

  // There must always be at least one administrator who can log in.
  const otherActiveAdmins = (id) => db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0 AND id != ?").get(id).n;

  // Copies everything a person has built up from one user to another: lists (with their titles), lists that others shared with them, the
  // watchlist, what they watched and where they stopped, what they hid from Discover, and their own IPTV sources (login included; the key
  // that signs play addresses is new). Not copied: Kodi's watch status (that stays with the original), the queue of changes that still
  // have to go to Plex or Jellyfin, the password, sessions and what the original shared with others. Everything happens in the caller's
  // transaction. Returns the numbers, nothing else.
  function copyData(from, to) {
    const n = (r) => Number(r.changes);
    const out = {};
    out.watched = n(db.prepare('INSERT INTO watched(user_id, type, tmdb_id, season, episode, watched_at, source) SELECT ?, type, tmdb_id, season, episode, watched_at, source FROM watched WHERE user_id = ?').run(to, from));
    out.progress = n(db.prepare(
      `INSERT INTO progress(user_id, type, tmdb_id, season, episode, position_ms, duration_ms, updated_at, plex_ms, jellyfin_ms)
       SELECT ?, type, tmdb_id, season, episode, position_ms, duration_ms, updated_at, plex_ms, jellyfin_ms FROM progress WHERE user_id = ?`).run(to, from));
    out.watchlist = n(db.prepare('INSERT INTO watchlist(user_id, type, tmdb_id, added_at) SELECT ?, type, tmdb_id, added_at FROM watchlist WHERE user_id = ?').run(to, from));
    out.dismissed = n(db.prepare('INSERT INTO dismissed(user_id, type, tmdb_id, at) SELECT ?, type, tmdb_id, at FROM dismissed WHERE user_id = ?').run(to, from));
    // Lists: each one gets a number of its own; the titles go along. A title that the original added is the new owner's own again.
    out.lists = 0;
    const addList = db.prepare('INSERT INTO lists(user_id, name, description, created_at, updated_at) VALUES(?, ?, ?, ?, ?)');
    const addItems = db.prepare(
      'INSERT INTO list_items(list_id, type, tmdb_id, added_at, added_by) SELECT ?, type, tmdb_id, added_at, CASE WHEN added_by = ? THEN NULL ELSE added_by END FROM list_items WHERE list_id = ?');
    for (const l of db.prepare('SELECT * FROM lists WHERE user_id = ? ORDER BY id').all(from)) {
      const id = Number(addList.run(to, l.name, l.description, l.created_at, l.updated_at).lastInsertRowid);
      addItems.run(id, from, l.id);
      out.lists++;
    }
    db.prepare('UPDATE users SET hide_langs = (SELECT hide_langs FROM users WHERE id = ?) WHERE id = ?').run(from, to);
    // The picture goes along too (an icon is just a value; an uploaded picture is a copy of the bytes).
    const pic = db.prepare('SELECT avatar FROM users WHERE id = ?').get(from);
    if (pic?.avatar) {
      db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(pic.avatar.startsWith('img:') ? `img:${Date.now()}` : pic.avatar, to);
      db.prepare('INSERT INTO user_avatars(user_id, mime, data) SELECT ?, mime, data FROM user_avatars WHERE user_id = ?').run(to, from);
    }
    out.shared_with_me = n(db.prepare('INSERT INTO list_shares(list_id, user_id, can_edit, created_at) SELECT list_id, ?, can_edit, created_at FROM list_shares WHERE user_id = ?').run(to, from));
    // IPTV sources of their own: the list we had read goes along, so that the provider is not asked again right away.
    out.iptv = 0;
    const addSource = db.prepare(
      'INSERT INTO iptv_sources(user_id, kind, label, url, username, password, secret, created_at, refreshed_at, status, status_ok) SELECT ?, kind, label, url, username, password, ?, created_at, refreshed_at, status, status_ok FROM iptv_sources WHERE id = ?');
    const addCatalog = db.prepare(
      'INSERT INTO iptv_items(source_id, kind, ext_id, name, norm, year, tmdb_id, ext, category, url, seen_at) SELECT ?, kind, ext_id, name, norm, year, tmdb_id, ext, category, url, seen_at FROM iptv_items WHERE source_id = ?');
    const addEpisodes = db.prepare(
      'INSERT INTO iptv_episodes(source_id, series_id, season, episode, ep_id, ext, title, url, seen_at) SELECT ?, series_id, season, episode, ep_id, ext, title, url, seen_at FROM iptv_episodes WHERE source_id = ?');
    for (const src of db.prepare('SELECT id FROM iptv_sources WHERE user_id = ? ORDER BY id').all(from)) {
      const id = Number(addSource.run(to, crypto.randomBytes(24).toString('hex'), src.id).lastInsertRowid);
      addCatalog.run(id, src.id);
      addEpisodes.run(id, src.id);
      out.iptv++;
    }
    return out;
  }

  function checkName(name, ignoreId) {
    if (!name || name.length > 40) throw httpError(400, t('Give a name of 1 to 40 characters'));
    const dupe = byName.get(name);
    if (dupe && Number(dupe.id) !== Number(ignoreId)) throw httpError(409, t('The name "{name}" is already in use', { name }));
  }

  return {
    all,
    list: () => all().map(pub),
    get: (id) => byId.get(id) || null,
    pub,

    // Only with TRUSTED_USER_HEADER: the reverse proxy (for example Authelia) has already logged in and puts the name in a header. Without
    // that setting, logging in happens in the app itself (src/auth.js).
    fromProxyHeader(req) {
      const name = String(req.headers[cfg.trustedUserHeader] || '').trim();
      if (!name) throw httpError(401, t('The header {trustedUserHeader} is missing. Open {app} through your reverse proxy.', { trustedUserHeader: cfg.trustedUserHeader }));
      const u = byName.get(name);
      if (!u) throw httpError(403, t('There is no {app} user named "{name}". Create one under Settings.', { name }));
      if (u.disabled) throw httpError(403, t('This account is disabled.'));
      return u;
    },

    // body.copy_from = the number of an existing user: the new user begins as a copy of that one (lists, watch status, settings and
    // connections). The new user is an ordinary user unless body.role says otherwise, and Kodi's watch status stays where it was.
    create(body) {
      const name = clean(body.name);
      checkName(name);
      const from = body.copy_from != null && body.copy_from !== '' ? byId.get(Number(body.copy_from)) : null;
      if (body.copy_from != null && body.copy_from !== '' && !from) throw httpError(404, t('The user to copy from does not exist.'));
      const role = body.role === 'admin' ? 'admin' : 'user';
      // What is sent along wins; the rest comes from the user that is copied.
      const jfId = clean(body.jellyfin_user_id) || (from ? from.jellyfin_user_id : null) || null;
      const jfName = clean(body.jellyfin_user_id) ? clean(body.jellyfin_name) || null : clean(body.jellyfin_name) || (from ? from.jellyfin_name : null) || null;
      let copied = null;
      const r = tx(db, () => {
        const ins = db
          .prepare(
            'INSERT INTO users(name, plex_token, jellyfin_user_id, jellyfin_name, writeback, kodi, role, can_kodi, can_request, can_tv, can_iptv, iptv_priority, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            name,
            clean(body.plex_token) || (from ? from.plex_token : null) || null,
            jfId,
            jfName,
            body.writeback === undefined && from ? (from.writeback ? 1 : 0) : body.writeback === false ? 0 : 1,
            from ? 0 : body.kodi ? 1 : 0,
            role,
            body.can_kodi === undefined && from ? (from.can_kodi ? 1 : 0) : body.can_kodi === false ? 0 : 1,
            body.can_request === undefined && from ? (from.can_request ? 1 : 0) : body.can_request ? 1 : 0,
            body.can_tv === undefined && from ? (from.can_tv ? 1 : 0) : body.can_tv ? 1 : 0,
            body.can_iptv === undefined && from ? (from.can_iptv ? 1 : 0) : body.can_iptv ? 1 : 0,
            body.iptv_priority ? 1 : 0, // never copied: going first is something to choose
            Date.now(),
          );
        const id = Number(ins.lastInsertRowid);
        // Kodi has one watch status: it belongs to at most one user.
        if (body.kodi && !from) db.prepare('UPDATE users SET kodi = 0 WHERE id != ?').run(id);
        if (from) copied = copyData(Number(from.id), id);
        return ins;
      });
      const out = pub(byId.get(Number(r.lastInsertRowid)));
      return copied ? { ...out, copied } : out;
    },

    // Only fields that are sent along change. plex_token "" wipes the token, leaving it out leaves it as it is.
    setHideLangs(id, v) {
      db.prepare('UPDATE users SET hide_langs = ? WHERE id = ?').run(JSON.stringify(hideLangs({ hide_langs: v })), id);
    },

    update(id, body) {
      const u = byId.get(id);
      if (!u) throw httpError(404, t('User not found'));
      const next = {
        name: u.name,
        plex_token: u.plex_token,
        jellyfin_user_id: u.jellyfin_user_id,
        jellyfin_name: u.jellyfin_name,
        writeback: u.writeback,
        kodi: u.kodi,
        role: u.role,
        can_kodi: u.can_kodi,
        can_request: u.can_request,
        can_tv: u.can_tv,
        can_iptv: u.can_iptv,
        iptv_priority: u.iptv_priority,
        disabled: u.disabled,
      };
      if (body.role !== undefined) next.role = body.role === 'admin' ? 'admin' : 'user';
      if (body.can_kodi !== undefined) next.can_kodi = body.can_kodi ? 1 : 0;
      if (body.can_request !== undefined) next.can_request = body.can_request ? 1 : 0;
      if (body.can_tv !== undefined) next.can_tv = body.can_tv ? 1 : 0;
      if (body.can_iptv !== undefined) next.can_iptv = body.can_iptv ? 1 : 0;
      if (body.iptv_priority !== undefined) next.iptv_priority = body.iptv_priority ? 1 : 0;
      if (body.disabled !== undefined) next.disabled = body.disabled ? 1 : 0;
      if (u.role === 'admin' && !u.disabled && (next.role !== 'admin' || next.disabled) && !otherActiveAdmins(id)) {
        throw httpError(409, t('At least one admin who can log in must remain.'));
      }
      if (body.name !== undefined) {
        next.name = clean(body.name);
        checkName(next.name, id);
      }
      if (body.plex_token !== undefined) next.plex_token = clean(body.plex_token) || null;
      if (body.jellyfin_user_id !== undefined) {
        next.jellyfin_user_id = clean(body.jellyfin_user_id) || null;
        next.jellyfin_name = next.jellyfin_user_id ? clean(body.jellyfin_name) || u.jellyfin_name : null;
      }
      if (body.writeback !== undefined) next.writeback = body.writeback ? 1 : 0;
      if (body.kodi !== undefined) next.kodi = body.kodi ? 1 : 0;
      tx(db, () => {
        db.prepare(
          'UPDATE users SET name = ?, plex_token = ?, jellyfin_user_id = ?, jellyfin_name = ?, writeback = ?, kodi = ?, role = ?, can_kodi = ?, can_request = ?, can_tv = ?, can_iptv = ?, iptv_priority = ?, disabled = ? WHERE id = ?',
        ).run(next.name, next.plex_token, next.jellyfin_user_id, next.jellyfin_name, next.writeback, next.kodi, next.role, next.can_kodi, next.can_request, next.can_tv, next.can_iptv, next.iptv_priority, next.disabled, id);
        if (next.disabled) {
          db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id); // disabled: logged out everywhere right away
          db.prepare('DELETE FROM tv_profiles WHERE user_id = ?').run(id);
        }
        if (next.kodi) db.prepare('UPDATE users SET kodi = 0 WHERE id != ?').run(id); // Kodi has one watch status
      });
      return pub(byId.get(id));
    },

    // Changes the profile picture (see src/avatars.js for what is allowed). Returns the new value.
    setAvatar(id, body) {
      const u = byId.get(id);
      if (!u) throw httpError(404, t('User not found'));
      const { avatar, image } = parseAvatar(body);
      const value = image ? `img:${Date.now()}` : avatar;
      tx(db, () => {
        db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(value, id);
        if (image) db.prepare('INSERT OR REPLACE INTO user_avatars(user_id, mime, data) VALUES(?, ?, ?)').run(id, image.mime, image.data);
        else db.prepare('DELETE FROM user_avatars WHERE user_id = ?').run(id);
      });
      return value;
    },

    // The picture that someone uploaded: { mime, data } or null.
    avatarImage(id) {
      const r = db.prepare('SELECT mime, data FROM user_avatars WHERE user_id = ?').get(id);
      return r ? { mime: r.mime, data: Buffer.from(r.data) } : null;
    },

    remove(id) {
      const gone = byId.get(id);
      if (!gone) throw httpError(404, t('User not found'));
      if (all().length <= 1) throw httpError(409, t('The last user cannot be deleted'));
      if (gone.role === 'admin' && !gone.disabled && !otherActiveAdmins(id)) throw httpError(409, t('The last admin cannot be deleted.'));
      db.prepare('DELETE FROM users WHERE id = ?').run(id); // watched, watchlist, progress and outbox go with it
    },

    setJellyfinId(id, jellyfinId, name) {
      db.prepare('UPDATE users SET jellyfin_user_id = ?, jellyfin_name = COALESCE(?, jellyfin_name) WHERE id = ?').run(
        jellyfinId,
        name ?? null,
        id,
      );
    },
  };
}
