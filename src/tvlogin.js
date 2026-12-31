import crypto from 'node:crypto';
import { httpError } from './http.js';
import brand from './brand.js';
import { cookieValue, sha256 } from './auth.js';
import { createPairing } from './pairing.js';
import { t } from './i18n.js';

// Logging in on the TV ("Who is watching?"). Typing a password with a remote control is awkward, so:
//  - a TV is a "device" with its own random number in a cookie (<prefix>_tv); the database only holds its hash;
//  - whoever has logged in once with their password on this device is afterwards listed as a profile on that device and chooses themselves
//    in one go;
//  - a phone or computer that several people share works the same way, once somebody chose to add a user there;
//  - whoever has a PIN chooses themselves with that. Five wrong ones and the device no longer knows them: then with the password again;
//  - the administrator without a PIN never just chooses themselves: on a phone or computer it takes the password, and a TV asks for a code, the administrator approves the request on their phone
//    (the app is open there) and a 6-digit code appears there that you enter on the TV;
//  - the list of profiles is only known to whoever has the cookie of this device: an unknown visitor is not shown a single name.
// How the code works is in pairing.js.

export const TV_COOKIE = `${brand.cookiePrefix}_tv`;
const DAY = 86400e3;
const DEVICE_TTL = 365 * DAY;
const MAX_DEVICES = 50;
const MAX_PROFILES = 12;
const MAX_PIN_TRIES = 5;

export function createTvLogin({ db, auth, users, cfg, now = () => Date.now() }) {
  const enabled = () => !!cfg.tvProfiles && !cfg.trustedUserHeader;
  const needOn = () => {
    if (!enabled()) throw httpError(404, t('Logging in with profiles on the TV is turned off on this server.'));
  };
  const pairing = createPairing({ auth, now, taken: () => t('This request has already been approved by another admin.') });

  const cookieFor = (token, req) => `${TV_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(DEVICE_TTL / 1000)}${auth.isHttps(req) ? '; Secure' : ''}`;

  function device(req) {
    const tt = cookieValue(req, TV_COOKIE);
    if (!tt || tt.length > 100) return null;
    const d = db.prepare('SELECT * FROM tv_devices WHERE token_hash = ?').get(sha256(tt));
    if (!d) return null;
    if (now() - d.last_seen > DAY) db.prepare('UPDATE tv_devices SET last_seen = ? WHERE id = ?').run(now(), d.id);
    return d;
  }

  function newDevice(name) {
    const token = crypto.randomBytes(32).toString('base64url');
    const tt = now();
    const r = db.prepare('INSERT INTO tv_devices(token_hash, name, created_at, last_seen) VALUES(?, ?, ?, ?)').run(sha256(token), cleanName(name), tt, tt);
    // Do not keep endless numbers of devices: the longest unused one goes.
    db.prepare('DELETE FROM tv_devices WHERE id NOT IN (SELECT id FROM tv_devices ORDER BY last_seen DESC LIMIT ?)').run(MAX_DEVICES);
    return { token, id: Number(r.lastInsertRowid) };
  }
  const cleanName = (n) => (typeof n === 'string' && n.trim() ? n.trim().slice(0, 40) : 'Tv');

  const profileRows = (deviceId) => db.prepare(
    'SELECT u.* FROM tv_profiles p JOIN users u ON u.id = p.user_id WHERE p.device_id = ? AND u.disabled = 0 AND u.password_hash IS NOT NULL ORDER BY p.added_at',
  ).all(deviceId);

  const api = {
    enabled,
    cookieFor,

    // The profiles on this device. Without a (valid) cookie: nothing.
    profiles(req) {
      if (!enabled()) return { enabled: false, profiles: [] };
      const d = device(req);
      if (!d) return { enabled: true, profiles: [] };
      return { enabled: true, profiles: profileRows(d.id).map((u) => ({ id: Number(u.id), name: u.name, needs_code: u.role === 'admin' && !u.pin_hash, needs_pin: !!u.pin_hash, avatar: u.avatar || null })) };
    },

    // Is this user one of the profiles on this device? (Whoever may choose that profile may also see its picture.)
    hasProfile(req, userId) {
      if (!enabled()) return false;
      const d = device(req);
      return !!d && profileRows(d.id).some((u) => Number(u.id) === Number(userId));
    },

    // Choose a profile on this device: no password needed, a PIN if they have one. The administrator without a PIN cannot do this.
    async login(body, req) {
      needOn();
      const ip = auth.clientIp(req);
      pairing.guard(ip);
      const d = device(req);
      const uid = Number(body?.user_id);
      const u = d && Number.isInteger(uid) ? profileRows(d.id).find((x) => Number(x.id) === uid) : null;
      if (!u) {
        pairing.miss(ip);
        throw httpError(403, t('This profile is not on this TV. First log in once with your name and password.'));
      }
      if (u.pin_hash) {
        // Counted before it is checked, so that many at the same time do not give more tries.
        const row = db.prepare('UPDATE tv_profiles SET fails = fails + 1 WHERE device_id = ? AND user_id = ? AND fails < ? RETURNING fails').get(d.id, u.id, MAX_PIN_TRIES);
        if (!row || !(await auth.checkPin(u, body?.pin))) {
          pairing.miss(ip);
          if (row && row.fails < MAX_PIN_TRIES) throw httpError(403, t('This PIN is wrong.'));
          db.prepare('DELETE FROM tv_profiles WHERE device_id = ? AND user_id = ?').run(d.id, u.id);
          throw httpError(403, t('The PIN was wrong too often. Log in once with your name and password.'));
        }
        db.prepare('UPDATE tv_profiles SET fails = 0 WHERE device_id = ? AND user_id = ?').run(d.id, u.id);
      } else if (u.role === 'admin') throw httpError(403, t('The admin logs in with a code from the phone.'));
      return { user: u, token: auth.startSession(u.id, req) };
    },

    // After an ordinary login on the TV: this device remembers the user. Without a device cookie of its own the TV now gets one.
    remember(user, body, req) {
      needOn();
      let d = device(req);
      let token = null;
      if (!d) {
        const n = newDevice(body?.name);
        token = n.token;
        d = { id: n.id };
      }
      const have = db.prepare('SELECT COUNT(*) AS n FROM tv_profiles WHERE device_id = ?').get(d.id).n;
      const known = db.prepare('SELECT 1 FROM tv_profiles WHERE device_id = ? AND user_id = ?').get(d.id, user.id);
      if (!known) {
        if (have >= MAX_PROFILES) throw httpError(409, t('There are already too many profiles on this TV. The admin can remove a few under Settings.'));
        db.prepare('INSERT INTO tv_profiles(device_id, user_id, added_at) VALUES(?, ?, ?)').run(d.id, user.id, now());
      }
      return { cookie: token ? cookieFor(token, req) : null };
    },

    // Logging out for real: this device no longer knows this person.
    forgetHere(user, req) {
      const d = device(req);
      if (d) db.prepare('DELETE FROM tv_profiles WHERE device_id = ? AND user_id = ?').run(d.id, user.id);
    },

    /* ---- the administrator with a code from the phone ---- */

    // The TV starts a request. There is no code yet: it only comes into being when the administrator approves the request on their phone.
    startLink(req) {
      needOn();
      const { id, expires_in } = pairing.start(req);
      return { id, expires_in };
    },
    pending: () => pairing.pending().map(({ name, by, ...r }) => r),
    approve(id, admin) {
      needOn();
      return pairing.approve(id, admin);
    },
    deny: (id, admin) => pairing.deny(id, admin),

    // The TV passes on the code. If it works: the administrator who approved is logged in on this TV and is listed there as a profile from
    // now on (with code).
    confirm(body, req) {
      needOn();
      const r = pairing.confirm(body, req);
      const admin = users.get(r.by);
      if (!admin || admin.disabled || admin.role !== 'admin') throw httpError(403, t('This admin can no longer log in.'));
      pairing.clear(req);
      const token = auth.startSession(admin.id, req);
      let d = device(req);
      let deviceToken = null;
      if (!d) {
        const n = newDevice(body?.name);
        deviceToken = n.token;
        d = { id: n.id };
      }
      db.prepare('INSERT OR IGNORE INTO tv_profiles(device_id, user_id, added_at) VALUES(?, ?, ?)').run(d.id, admin.id, now());
      return { user: admin, token, deviceCookie: deviceToken ? cookieFor(deviceToken, req) : null };
    },

    /* ---- beheer ---- */

    devices() {
      return db.prepare('SELECT * FROM tv_devices ORDER BY last_seen DESC').all().map((d) => ({
        id: Number(d.id),
        name: d.name,
        created_at: d.created_at,
        last_seen: d.last_seen,
        profiles: db.prepare('SELECT u.id AS id, u.name AS name FROM tv_profiles p JOIN users u ON u.id = p.user_id WHERE p.device_id = ? ORDER BY p.added_at').all(d.id).map((x) => ({ id: Number(x.id), name: x.name })),
      }));
    },
    removeDevice(id) {
      db.prepare('DELETE FROM tv_devices WHERE id = ?').run(id);
    },
    removeProfile(deviceId, userId) {
      db.prepare('DELETE FROM tv_profiles WHERE device_id = ? AND user_id = ?').run(deviceId, userId);
    },
  };
  return api;
}
