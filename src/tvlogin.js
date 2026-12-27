import crypto from 'node:crypto';
import { httpError } from './http.js';
import brand from './brand.js';
import { createLimiter } from './auth.js';
import { t } from './i18n.js';

// Logging in on the TV ("Who is watching?"). Typing a password with a remote control is awkward, so:
//  - a TV is a "device" with its own random number in a cookie (<prefix>_tv); the database only holds its hash;
//  - whoever has logged in once with their password on this device is afterwards listed as a profile on that device and chooses themselves
//    in one go;
//  - the administrator never just chooses themselves: the TV asks for a code, the administrator approves the request on their phone
//    (the app is open there) and a 6-digit code appears there that you enter on the TV;
//  - the list of profiles is only known to whoever has the cookie of this device: an unknown visitor is not shown a single name.
// A code only exists after approval on the phone, is only kept in memory (never in the database or the log), can be used once, is valid for
// five minutes and is gone after five wrong attempts.

export const TV_COOKIE = `${brand.cookiePrefix}_tv`;
const DAY = 86400e3;
const DEVICE_TTL = 365 * DAY;
const REQUEST_TTL = 5 * 60e3;
const MAX_PENDING = 5;
const MAX_TRIES = 5;
const MAX_DEVICES = 50;
const MAX_PROFILES = 12;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function createTvLogin({ db, auth, users, cfg, now = () => Date.now() }) {
  const enabled = () => !!cfg.tvProfiles && !cfg.trustedUserHeader;
  const needOn = () => {
    if (!enabled()) throw httpError(404, t('Logging in with profiles on the TV is turned off on this server.'));
  };
  // Requests from TVs: at most six per ten minutes per address, and wrong attempts count per address as well (twenty per quarter of an
  // hour).
  const starts = createLimiter({ max: 6, windowMs: 10 * 60e3, lockMs: 10 * 60e3 });
  const misses = createLimiter({ max: 20, windowMs: 15 * 60e3, lockMs: 15 * 60e3 });
  const requests = new Map(); // id -> { id, ip, at, expires, code, by, tries }

  function cookieValue(req) {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === TV_COOKIE) return part.slice(i + 1).trim();
    }
    return null;
  }
  const cookieFor = (token, req) => `${TV_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(DEVICE_TTL / 1000)}${auth.isHttps(req) ? '; Secure' : ''}`;

  function device(req) {
    const tt = cookieValue(req);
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

  const purge = () => {
    const tt = now();
    for (const [k, v] of requests) if (v.expires < tt) requests.delete(k);
  };

  const api = {
    enabled,
    cookieFor,

    // The profiles on this device. Without a (valid) cookie: nothing.
    profiles(req) {
      if (!enabled()) return { enabled: false, profiles: [] };
      const d = device(req);
      if (!d) return { enabled: true, profiles: [] };
      return { enabled: true, profiles: profileRows(d.id).map((u) => ({ id: Number(u.id), name: u.name, needs_code: u.role === 'admin', avatar: u.avatar || null })) };
    },

    // Is this user one of the profiles on this device? (Whoever may choose that profile may also see its picture.)
    hasProfile(req, userId) {
      if (!enabled()) return false;
      const d = device(req);
      return !!d && profileRows(d.id).some((u) => Number(u.id) === Number(userId));
    },

    // Choose a profile on this device: no password needed. The administrator cannot do this: they go through a code from the phone.
    login(body, req) {
      needOn();
      const ip = auth.clientIp(req);
      const wait = misses.wait(ip);
      if (wait) throw httpError(429, t('Too many attempts. Try again in a few minutes.'));
      const d = device(req);
      const uid = Number(body?.user_id);
      const u = d && Number.isInteger(uid) ? profileRows(d.id).find((x) => Number(x.id) === uid) : null;
      if (!u) {
        misses.fail(ip);
        throw httpError(403, t('This profile is not on this TV. First log in once with your name and password.'));
      }
      if (u.role === 'admin') throw httpError(403, t('The admin logs in with a code from the phone.'));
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

    /* ---- the administrator with a code from the phone ---- */

    // The TV starts a request. There is no code yet: it only comes into being when the administrator approves the request on their phone.
    startLink(req) {
      needOn();
      const ip = auth.clientIp(req);
      const wait = starts.wait(ip);
      if (wait) throw httpError(429, t('Too many requests from this address. Try again in a few minutes.'));
      starts.fail(ip); // every request counts towards the limit
      purge();
      while (requests.size >= MAX_PENDING) requests.delete(requests.keys().next().value);
      const id = crypto.randomBytes(16).toString('hex');
      const tt = now();
      requests.set(id, { id, ip, at: tt, expires: tt + REQUEST_TTL, code: null, by: null, tries: 0 });
      return { id, expires_in: Math.round(REQUEST_TTL / 1000) };
    },

    // What the administrator sees on their phone: who is asking to log in? Never the code itself.
    pending() {
      purge();
      return [...requests.values()].map((r) => ({
        id: r.id,
        ip: r.ip,
        age_s: Math.round((now() - r.at) / 1000),
        expires_in: Math.max(0, Math.round((r.expires - now()) / 1000)),
        approved: !!r.code,
      })).sort((a, b) => a.age_s - b.age_s);
    },

    // The administrator approves and gets to see the 6-digit code (and enters it on the TV). Approving again gives the same code.
    approve(id, admin) {
      needOn();
      purge();
      const r = requests.get(id);
      if (!r) throw httpError(404, t('This request has expired. Ask for a new code on the TV.'));
      if (!r.code) {
        r.code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        r.by = Number(admin.id);
        r.expires = now() + REQUEST_TTL;
      }
      if (r.by !== Number(admin.id)) throw httpError(409, t('This request has already been approved by another admin.'));
      return { code: r.code, expires_in: Math.max(0, Math.round((r.expires - now()) / 1000)) };
    },

    deny(id) {
      requests.delete(id);
    },

    // The TV passes on the code. If it works: the administrator who approved is logged in on this TV and is listed there as a profile from
    // now on (with code).
    confirm(body, req) {
      needOn();
      const ip = auth.clientIp(req);
      const wait = misses.wait(ip);
      if (wait) throw httpError(429, t('Too many attempts. Try again in a few minutes.'));
      purge();
      const bad = () => {
        misses.fail(ip);
        return httpError(401, t('That code is wrong or has expired. Ask for a new code on the TV.'));
      };
      const r = typeof body?.id === 'string' ? requests.get(body.id) : null;
      const code = String(body?.code || '').replace(/\D/g, '');
      if (!r || !r.code || code.length !== 6) throw bad();
      r.tries++;
      if (!same(code, r.code)) {
        if (r.tries >= MAX_TRIES) requests.delete(r.id);
        throw bad();
      }
      requests.delete(r.id); // a code can be used once
      const admin = users.get(r.by);
      if (!admin || admin.disabled || admin.role !== 'admin') throw httpError(403, t('This admin can no longer log in.'));
      misses.clear(ip);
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
    // Password changed or reset, or account switched off: TVs may no longer let this user log in without a password.
    forgetUser(userId) {
      db.prepare('DELETE FROM tv_profiles WHERE user_id = ?').run(userId);
    },
  };
  return api;
}
