import { httpError } from './http.js';
import { tx } from './db.js';
import { t } from './i18n.js';

const clean = (v) => (typeof v === 'string' ? v.trim() : v);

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
    can_kodi: u.role === 'admin' || !!u.can_kodi, // may watch through the administrator's Kodi
    can_request: u.role === 'admin' || !!u.can_request, // may request movies and series from Radarr and Sonarr
  });

  // There must always be at least one administrator who can log in.
  const otherActiveAdmins = (id) => db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0 AND id != ?").get(id).n;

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

    create(body) {
      const name = clean(body.name);
      checkName(name);
      const role = body.role === 'admin' ? 'admin' : 'user';
      const r = tx(db, () => {
        const ins = db
          .prepare(
            'INSERT INTO users(name, plex_token, jellyfin_user_id, jellyfin_name, writeback, kodi, role, can_kodi, can_request, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            name,
            clean(body.plex_token) || null,
            clean(body.jellyfin_user_id) || null,
            clean(body.jellyfin_name) || null,
            body.writeback === false ? 0 : 1,
            body.kodi ? 1 : 0,
            role,
            body.can_kodi === false ? 0 : 1,
            body.can_request ? 1 : 0,
            Date.now(),
          );
        // Kodi has one watch status: it belongs to at most one user.
        if (body.kodi) db.prepare('UPDATE users SET kodi = 0 WHERE id != ?').run(Number(ins.lastInsertRowid));
        return ins;
      });
      return pub(byId.get(Number(r.lastInsertRowid)));
    },

    // Only fields that are sent along change. plex_token "" wipes the token, leaving it out leaves it as it is.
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
        disabled: u.disabled,
      };
      if (body.role !== undefined) next.role = body.role === 'admin' ? 'admin' : 'user';
      if (body.can_kodi !== undefined) next.can_kodi = body.can_kodi ? 1 : 0;
      if (body.can_request !== undefined) next.can_request = body.can_request ? 1 : 0;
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
          'UPDATE users SET name = ?, plex_token = ?, jellyfin_user_id = ?, jellyfin_name = ?, writeback = ?, kodi = ?, role = ?, can_kodi = ?, can_request = ?, disabled = ? WHERE id = ?',
        ).run(next.name, next.plex_token, next.jellyfin_user_id, next.jellyfin_name, next.writeback, next.kodi, next.role, next.can_kodi, next.can_request, next.disabled, id);
        if (next.disabled) {
          db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id); // disabled: logged out everywhere right away
          db.prepare('DELETE FROM tv_profiles WHERE user_id = ?').run(id);
        }
        if (next.kodi) db.prepare('UPDATE users SET kodi = 0 WHERE id != ?').run(id); // Kodi has one watch status
      });
      return pub(byId.get(id));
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
