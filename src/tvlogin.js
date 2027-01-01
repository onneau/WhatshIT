import crypto from 'node:crypto';
import { httpError } from './http.js';
import brand from './brand.js';
import { cookieValue, createLimiter, sha256, tsEqual } from './auth.js';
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
//  - the list of profiles is only known to whoever has the cookie of this device: an unknown visitor is not shown a single name;
//  - anybody can also log in on a TV with their phone, the way it works with a streaming service: the TV shows a code of 6 digits, you type it
//    in on your phone (where you are logged in already) and confirm, and the TV is then logged in as you ("a code on the TV", below).
// How the code of the administrator works is in pairing.js.

export const TV_COOKIE = `${brand.cookiePrefix}_tv`;
const DAY = 86400e3;
const DEVICE_TTL = 365 * DAY;
const MAX_DEVICES = 50;
const MAX_PROFILES = 12;
const MAX_PIN_TRIES = 5;
// A device tells its own name. These are not a TV; everything else is (see the column is_tv in db.js).
const NOT_A_TV = ['iPhone', 'iPad', 'Android phone', 'Android-telefoon', 'Computer'];
const CODE_TTL = 5 * 60e3; // a code on the TV is valid for five minutes
const MAX_CODES = 8; // codes on TVs that nobody has entered yet, at the same time

export function createTvLogin({ db, auth, users, cfg, now = () => Date.now() }) {
  const enabled = () => !!cfg.tvProfiles && !cfg.trustedUserHeader;
  const needOn = () => {
    if (!enabled()) throw httpError(404, t('Logging in with profiles on the TV is turned off on this server.'));
  };
  const pairing = createPairing({ auth, now, taken: () => t('This request has already been approved by another admin.') });
  // A code on the TV. It is only kept in memory (never in the database or the log), belongs to one TV, can be used once and is gone after five
  // minutes. Asking for codes is limited per address; wrong codes count against the person who enters them and against their address.
  const codeStarts = createLimiter({ max: 8, windowMs: 10 * 60e3, lockMs: 10 * 60e3 });
  const codeMisses = createLimiter({ max: 8, windowMs: 15 * 60e3, lockMs: 15 * 60e3 });
  const codes = new Map(); // id -> { id, code, ip, name, at, expires, by }
  const purgeCodes = () => {
    const tt = now();
    for (const [k, v] of codes) if (v.expires < tt) codes.delete(k);
  };

  const cookieFor = (token, req) => `${TV_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(DEVICE_TTL / 1000)}${auth.isHttps(req) ? '; Secure' : ''}`;

  function device(req) {
    const tt = cookieValue(req, TV_COOKIE);
    if (!tt || tt.length > 100) return null;
    const d = db.prepare('SELECT * FROM tv_devices WHERE token_hash = ?').get(sha256(tt));
    if (!d) return null;
    if (now() - d.last_seen > DAY) db.prepare('UPDATE tv_devices SET last_seen = ? WHERE id = ?').run(now(), d.id);
    const ip = ipOf(req);
    if (ip && d.last_ip !== ip) {
      db.prepare('UPDATE tv_devices SET last_ip = ? WHERE id = ?').run(ip, d.id);
      d.last_ip = ip;
    }
    return d;
  }

  // The address with which this device talks to us (only to recognise a TV below; it is never given out and never logged).
  const ipOf = (req) => {
    const ip = String(auth.clientIp(req) || '').replace(/^::ffff:/i, '');
    return /^[0-9a-f.:]{3,45}$/i.test(ip) ? ip : null;
  };
  // A TV tells its own name ("Android TV"). If the same TV has also been paired for "Open on the TV" (src/tvs.js), the name that somebody
  // chose there is the name here too, as long as nobody gave this device a name of its own. The address is how we know it is the same TV.
  const PLAIN_NAMES = ['Android TV', 'Tv'];
  const nameOf = (d) => {
    if (d.name && !PLAIN_NAMES.includes(d.name)) return d.name;
    const paired = d.last_ip ? db.prepare('SELECT name FROM open_tvs WHERE host = ?').get(d.last_ip) : null;
    return paired?.name || d.name;
  };

  function newDevice(name, req) {
    const token = crypto.randomBytes(32).toString('base64url');
    const tt = now();
    const r = db.prepare('INSERT INTO tv_devices(token_hash, name, created_at, last_seen, is_tv, last_ip) VALUES(?, ?, ?, ?, ?, ?)').run(sha256(token), cleanName(name), tt, tt, NOT_A_TV.includes(cleanName(name)) ? 0 : 1, ipOf(req));
    // Do not keep endless numbers of devices: the longest unused one goes.
    db.prepare('DELETE FROM tv_devices WHERE id NOT IN (SELECT id FROM tv_devices ORDER BY last_seen DESC LIMIT ?)').run(MAX_DEVICES);
    return { token, id: Number(r.lastInsertRowid) };
  }
  const cleanName = (n) => (typeof n === 'string' && n.trim() ? n.trim().slice(0, 40) : 'Tv');

  const profileRows = (deviceId) => db.prepare(
    'SELECT u.* FROM tv_profiles p JOIN users u ON u.id = p.user_id WHERE p.device_id = ? AND u.disabled = 0 AND u.password_hash IS NOT NULL ORDER BY p.added_at',
  ).all(deviceId);

  // Belongs to the household: an administrator decides that (Users).
  const inHousehold = (u) => !u.disabled && (u.role === 'admin' || !!u.can_iptv);
  // The TVs that somebody of the household already uses.
  const houseTvs = () => db.prepare('SELECT * FROM tv_devices WHERE is_tv = 1 ORDER BY last_seen DESC').all()
    .map((d) => ({ d, people: profileRows(d.id) }))
    .filter((x) => x.people.some(inHousehold));

  function addProfile(deviceId, userId) {
    if (db.prepare('SELECT 1 FROM tv_profiles WHERE device_id = ? AND user_id = ?').get(deviceId, userId)) return;
    if (db.prepare('SELECT COUNT(*) AS n FROM tv_profiles WHERE device_id = ?').get(deviceId).n >= MAX_PROFILES) {
      throw httpError(409, t('There are already too many profiles on this TV. The admin can remove a few under Settings.'));
    }
    db.prepare('INSERT INTO tv_profiles(device_id, user_id, added_at) VALUES(?, ?, ?)').run(deviceId, userId, now());
  }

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
        const n = newDevice(body?.name, req);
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
        const n = newDevice(body?.name, req);
        deviceToken = n.token;
        d = { id: n.id };
      }
      db.prepare('INSERT OR IGNORE INTO tv_profiles(device_id, user_id, added_at) VALUES(?, ?, ?)').run(d.id, admin.id, now());
      return { user: admin, token, deviceCookie: deviceToken ? cookieFor(deviceToken, req) : null };
    },

    /* ---- anybody with a code on the TV, entered on their own phone ---- */

    // The TV asks for a code and shows it. Nobody is logged in yet: the TV only gets to know the number of this request, and that number is
    // not the code.
    startCode(body, req) {
      needOn();
      const ip = auth.clientIp(req);
      if (codeStarts.wait(ip)) throw httpError(429, t('Too many requests from this address. Try again in a few minutes.'));
      codeStarts.fail(ip); // every request counts towards the limit
      purgeCodes();
      while (codes.size >= MAX_CODES) codes.delete(codes.keys().next().value);
      let code;
      do code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      while ([...codes.values()].some((c) => c.code === code));
      const id = crypto.randomBytes(16).toString('hex');
      const tt = now();
      codes.set(id, { id, code, ip, name: cleanName(body?.name), at: tt, expires: tt + CODE_TTL, by: null });
      return { id, code, expires_in: Math.round(CODE_TTL / 1000) };
    },

    // The TV looks whether the code has been entered. Once it has: logged in as that person, and this TV remembers them.
    pollCode(body, req) {
      needOn();
      purgeCodes();
      const r = typeof body?.id === 'string' ? codes.get(body.id) : null;
      if (!r) return { state: 'expired' };
      if (!r.by) return { state: 'waiting', expires_in: Math.max(0, Math.round((r.expires - now()) / 1000)) };
      codes.delete(r.id);
      const u = users.get(r.by);
      if (!u || u.disabled || !u.password_hash) throw httpError(403, t('This person can no longer log in.'));
      let d = device(req);
      let deviceToken = null;
      if (!d) {
        const n = newDevice(body?.name, req);
        deviceToken = n.token;
        d = { id: n.id };
      }
      const known = db.prepare('SELECT 1 FROM tv_profiles WHERE device_id = ? AND user_id = ?').get(d.id, u.id);
      if (!known) {
        if (db.prepare('SELECT COUNT(*) AS n FROM tv_profiles WHERE device_id = ?').get(d.id).n >= MAX_PROFILES) {
          throw httpError(409, t('There are already too many profiles on this TV. The admin can remove a few under Settings.'));
        }
        db.prepare('INSERT INTO tv_profiles(device_id, user_id, added_at) VALUES(?, ?, ?)').run(d.id, u.id, now());
      }
      return { state: 'done', user: u, token: auth.startSession(u.id, req), deviceCookie: deviceToken ? cookieFor(deviceToken, req) : null };
    },

    // Somebody who is logged in enters the code that the TV shows. check = only look which TV it is (so that they can see where they are
    // about to log in); otherwise: approve it, and the TV logs in as this person.
    enterCode(user, body, req, approve) {
      needOn();
      const ip = auth.clientIp(req);
      const keys = [`u${user.id}`, `i${ip}`];
      if (keys.some((k) => codeMisses.wait(k))) throw httpError(429, t('Too many attempts. Try again in a few minutes.'));
      purgeCodes();
      const code = String(body?.code || '').replace(/\D/g, '');
      const r = code.length === 6 ? [...codes.values()].find((c) => !c.by && tsEqual(c.code, code)) : null;
      if (!r) {
        for (const k of keys) codeMisses.fail(k);
        throw httpError(404, t('That code is wrong or has expired. Look at the TV for a new code.'));
      }
      if (!approve) return { name: r.name, ip: r.ip, age_s: Math.round((now() - r.at) / 1000) };
      r.by = Number(user.id);
      r.expires = now() + CODE_TTL;
      for (const k of keys) codeMisses.clear(k);
      return { ok: true };
    },

    /* ---- a TV that the household already uses: no code needed ---- */

    // Somebody of the household sees the TVs of the others and puts themselves on one of them; on the TV they then choose themselves. Nobody
    // is logged in there by this. Whoever does not belong to the household sees nothing and links a TV with the code.
    household(user) {
      if (!enabled() || !inHousehold(user)) return [];
      return houseTvs().map(({ d, people }) => ({
        id: Number(d.id), name: nameOf(d), last_seen: d.last_seen,
        people: people.filter((u) => Number(u.id) !== Number(user.id)).map((u) => u.name),
        mine: people.some((u) => Number(u.id) === Number(user.id)),
      }));
    },
    useHousehold(user, id, on) {
      needOn();
      if (!inHousehold(user)) throw httpError(403, t('Only who belongs to the household can do this. Ask the admin, or link the TV with a code.'));
      if (!user.password_hash) throw httpError(403, t('This person can no longer log in.'));
      const hit = houseTvs().find((x) => Number(x.d.id) === Number(id));
      if (!hit) throw httpError(404, t('This TV does not exist (any more).'));
      if (on) addProfile(hit.d.id, user.id);
      else db.prepare('DELETE FROM tv_profiles WHERE device_id = ? AND user_id = ?').run(hit.d.id, user.id);
      return nameOf(hit.d);
    },

    /* ---- beheer ---- */

    // Whether the app of this server has been seen on the TV with this address (the one that is paired for "Open on the TV"), and by how many
    // people. Only the answer goes out, never the address itself.
    appOn(ip) {
      const d = ip ? db.prepare('SELECT id, last_seen FROM tv_devices WHERE last_ip = ? AND is_tv = 1 ORDER BY last_seen DESC LIMIT 1').get(ip) : null;
      return d ? { seen: d.last_seen, people: profileRows(d.id).length } : null;
    },

    renameDevice(id, name) {
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 40) throw httpError(400, t('Give a name of 1 to 40 characters'));
      if (!db.prepare('UPDATE tv_devices SET name = ? WHERE id = ?').run(name.trim(), id).changes) throw httpError(404, t('This TV does not exist (any more).'));
    },

    devices() {
      return db.prepare('SELECT * FROM tv_devices ORDER BY last_seen DESC').all().map((d) => ({
        id: Number(d.id),
        name: nameOf(d),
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
