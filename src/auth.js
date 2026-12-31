import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { httpError } from './http.js';
import brand from './brand.js';
import { t, tn } from './i18n.js';

// Logging in with a password of your own. What is here is meant for a server that can be reached over the internet:
//   - passwords are stored with scrypt (never the password itself), and an unknown name takes as much time as a known one;
//   - a session is a random number in a cookie that only the server reads (HttpOnly, SameSite=Strict, Secure over https); the database only
//     holds the hash of that number;
//   - a new account or a forgotten password goes through a one-time code that the administrator passes on, never through a password the
//     administrator chooses;
//   - too many failed attempts (per name and per address) lead to a temporary block.

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 32 };
const MIN_PASSWORD = 10;
const MAX_PASSWORD = 200;

const DAY = 86400e3;
const SESSION_TTL = 30 * DAY; // slides along as long as you use the app
const SESSION_MAX = 90 * DAY; // after that, always log in again
const SESSIONS_PER_USER = 20;
const COOKIE = `${brand.cookiePrefix}_session`;

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // without 0, O, 1, I and L
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
// Compares without giving away by the time it takes how much was right.
export const tsEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// The value of one cookie, or null.
export function cookieValue(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// Hash at most two passwords at the same time: each hash uses about 32 MB of memory.
let busy = 0;
const waiting = [];
async function slot(fn) {
  if (busy >= 2) await new Promise((res) => waiting.push(res));
  busy++;
  try {
    return await fn();
  } finally {
    busy--;
    waiting.shift()?.();
  }
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await slot(() => scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 128 * 1024 * 1024 }));
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  const [kind, N, r, p, salt, key] = String(stored).split('$');
  if (kind !== 'scrypt' || !key) return false;
  const want = Buffer.from(key, 'base64');
  const got = await slot(() => scrypt(password, Buffer.from(salt, 'base64'), want.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: 128 * 1024 * 1024 }));
  return crypto.timingSafeEqual(got, want);
}

let dummy; // for a name that does not exist: still check a password
const dummyHash = () => (dummy ??= hashPassword('geen-echt-wachtwoord')); // i18n-ignore: intern

function passwordProblem(password, name = '') {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) return t('Choose a password of at least {MIN_PASSWORD} characters. A sentence you can remember is better than a short password with digits.', { MIN_PASSWORD });
  if (password.length > MAX_PASSWORD) return t('A password may be at most {MAX_PASSWORD} characters.', { MAX_PASSWORD });
  if (/^(.)\1+$/.test(password)) return t('This password is too simple.');
  if (name && password.toLowerCase() === String(name).toLowerCase()) return t('Your password may not be the same as your name.');
  return null;
}

// One-time codes (invitation, recovery, setup): 12 characters out of 31, shown as XXXX-XXXX-XXXX.
function newCode() {
  let s = '';
  for (let i = 0; i < 12; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Counts failed attempts within a time window. After too many attempts the key is blocked for a while.
export function createLimiter({ max, windowMs, lockMs }) {
  const map = new Map();
  const purge = () => {
    if (map.size < 5000) return;
    const now = Date.now();
    for (const [k, v] of map) if (v.until < now && now - v.first > windowMs) map.delete(k);
    if (map.size >= 5000) map.clear(); // emergency brake against memory growth
  };
  return {
    wait(key) {
      const v = map.get(key);
      return v && v.until > Date.now() ? Math.ceil((v.until - Date.now()) / 1000) : 0;
    },
    fail(key) {
      purge();
      const now = Date.now();
      let v = map.get(key);
      if (!v || now - v.first > windowMs) v = { count: 0, first: now, until: 0 };
      v.count++;
      if (v.count >= max) v.until = now + lockMs;
      map.set(key, v);
    },
    clear: (key) => map.delete(key),
  };
}

export function createAuth({ db, cfg }) {
  const byName = db.prepare('SELECT * FROM users WHERE name = ? COLLATE NOCASE');
  const byId = db.prepare('SELECT * FROM users WHERE id = ?');
  const perName = createLimiter({ max: 8, windowMs: 15 * 60e3, lockMs: 15 * 60e3 });
  const perIp = createLimiter({ max: 30, windowMs: 15 * 60e3, lockMs: 15 * 60e3 });

  // The address of whoever makes the request. Behind a reverse proxy (TRUST_PROXY=1) that is the last address in X-Forwarded-For, which the
  // proxy adds itself; the start of that list can be made up by the visitor.
  const clientIp = (req) => {
    if (cfg.trustProxy) {
      const f = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
      if (f.length) return f[f.length - 1];
    }
    return req.socket?.remoteAddress || t('unknown');
  };

  const isHttps = (req) => !!req.socket?.encrypted || /^https\b/i.test(String(req.headers['x-forwarded-proto'] || ''));

  function cookieFor(token, req) {
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_TTL / 1000)}${isHttps(req) ? '; Secure' : ''}`;
  }
  const clearCookie = (req) => `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${isHttps(req) ? '; Secure' : ''}`;

  const tokenFrom = (req) => cookieValue(req, COOKIE);

  const blocked = (keys) => {
    const w = Math.max(...keys.map((k) => (k.startsWith('u:') ? perName : perIp).wait(k)));
    if (w > 0) {
      const err = httpError(429, tn(Math.ceil(w / 60), 'Too many attempts. Try again in {n} minute.', 'Too many attempts. Try again in {n} minutes.'));
      err.retryAfter = w;
      throw err;
    }
  };
  const failed = (keys) => keys.forEach((k) => (k.startsWith('u:') ? perName : perIp).fail(k));

  function startSession(userId, req) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    db.prepare('INSERT INTO sessions(token_hash, user_id, created_at, last_seen, expires_at, agent) VALUES(?, ?, ?, ?, ?, ?)').run(
      sha256(token), userId, now, now, now + SESSION_TTL, String(req.headers['user-agent'] || '').slice(0, 200),
    );
    // At most 20 sessions per person: the oldest expires.
    db.prepare(
      'DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY last_seen DESC LIMIT ?)',
    ).run(userId, userId, SESSIONS_PER_USER);
    return token;
  }

  // A password that changes or is reset: a TV may then no longer let this person log in without a password.
  const forgetTvProfiles = (userId) => db.prepare('DELETE FROM tv_profiles WHERE user_id = ?').run(userId);

  const api = {
    clientIp,
    startSession,
    cookieFor,
    clearCookie,
    isHttps,

    // Who is logged in? Returns the user (row from users) or null.
    authenticate(req) {
      const token = tokenFrom(req);
      if (!token || token.length > 100) return null;
      const hash = sha256(token);
      const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(hash);
      if (!s) return null;
      const now = Date.now();
      const user = byId.get(s.user_id);
      if (s.expires_at < now || s.created_at + SESSION_MAX < now || !user || user.disabled) {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
        return null;
      }
      if (now - s.last_seen > 3600e3) {
        db.prepare('UPDATE sessions SET last_seen = ?, expires_at = ? WHERE token_hash = ?').run(now, now + SESSION_TTL, hash);
      }
      return user;
    },

    tokenHash: (req) => {
      const tt = tokenFrom(req);
      return tt ? sha256(tt) : null;
    },

    async login(body, req) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!name || name.length > 40 || !password || password.length > MAX_PASSWORD) throw httpError(400, t('Enter your name and password'));
      const keys = [`u:${name.toLowerCase()}`, `i:${clientIp(req)}`];
      blocked(keys);
      const u = byName.get(name);
      const ok = await verifyPassword(password, u?.password_hash || (await dummyHash()));
      if (!u || !u.password_hash || u.disabled || !ok) {
        failed(keys);
        throw httpError(401, t('The name or password is wrong'));
      }
      perName.clear(keys[0]);
      return { user: u, token: startSession(u.id, req) };
    },

    // Redeem an invitation or recovery code for a password of your own.
    async redeem(body, req) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const code = normCode(body.code);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!name || name.length > 40 || code.length !== 12) throw httpError(400, t('Enter your name and the code you received'));
      const keys = [`u:${name.toLowerCase()}`, `i:${clientIp(req)}`];
      blocked(keys);
      const u = byName.get(name);
      const row = u ? db.prepare('SELECT * FROM auth_codes WHERE user_id = ?').get(u.id) : null;
      const good = !!(u && row && !u.disabled && row.expires_at > Date.now() && tsEqual(row.code_hash, sha256(code)));
      if (!good) {
        failed(keys);
        throw httpError(401, t('The name or the code is wrong, or the code has expired. Ask the admin for a new one.'));
      }
      const problem = passwordProblem(password, u.name);
      if (problem) throw httpError(400, problem);
      const hash = await hashPassword(password);
      db.prepare('UPDATE users SET password_hash = ?, pin_hash = NULL WHERE id = ?').run(hash, u.id);
      db.prepare('DELETE FROM auth_codes WHERE user_id = ?').run(u.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id); // a reset logs out all other devices
      forgetTvProfiles(u.id);
      perName.clear(keys[0]);
      return { user: byId.get(u.id), token: startSession(u.id, req), invite: row.purpose === 'invite' }; // invite: a new account (and not a recovery)
    },

    // Is this an invitation that still works? Nothing changes (the code stays valid): it only lets somebody who has just opened the link of an
    // invitation download the app before they have an account. Only invitations (no recovery codes), and a wrong guess counts like at redeem().
    peekInvite(body, req) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const code = normCode(body.code);
      if (!name || name.length > 40 || code.length !== 12) throw httpError(400, t('Enter your name and the code you received'));
      const keys = [`u:${name.toLowerCase()}`, `i:${clientIp(req)}`];
      blocked(keys);
      const u = byName.get(name);
      const row = u ? db.prepare('SELECT * FROM auth_codes WHERE user_id = ?').get(u.id) : null;
      const good = !!(u && row && row.purpose === 'invite' && !u.disabled && row.expires_at > Date.now() && tsEqual(row.code_hash, sha256(code)));
      if (!good) {
        failed(keys);
        throw httpError(401, t('The name or the code is wrong, or the code has expired. Ask the admin for a new one.'));
      }
      return true;
    },

    // Make a code for a user. The code is only stored here in the database as a hash; the administrator sees it once.
    issueCode(userId, purpose) {
      const code = newCode();
      const ttl = purpose === 'invite' ? 7 * DAY : DAY;
      const now = Date.now();
      db.prepare(
        'INSERT INTO auth_codes(user_id, code_hash, purpose, expires_at, created_at) VALUES(?, ?, ?, ?, ?) ' +
        'ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, purpose = excluded.purpose, expires_at = excluded.expires_at, created_at = excluded.created_at',
      ).run(userId, sha256(normCode(code)), purpose, now + ttl, now);
      return { code, expires_at: now + ttl };
    },
    pendingCode: (userId) => db.prepare('SELECT purpose, expires_at FROM auth_codes WHERE user_id = ? AND expires_at > ?').get(userId, Date.now()) || null,

    // A PIN of four digits, only for choosing yourself on a device that already knows you (tvlogin.js). Setting it takes the password: with
    // just an open phone nobody can make one. An empty PIN takes it away.
    async setPin(user, body, req) {
      const current = typeof body.current === 'string' ? body.current : '';
      const pin = String(body.pin ?? '');
      if (pin && !/^\d{4}$/.test(pin)) throw httpError(400, t('A PIN has 4 digits.'));
      if (/^(\d)\1{3}$/.test(pin) || pin === '1234') throw httpError(400, t('This PIN is too easy to guess.'));
      const keys = [`u:${user.name.toLowerCase()}`, `i:${clientIp(req)}`];
      blocked(keys);
      if (!user.password_hash || !(await verifyPassword(current, user.password_hash))) {
        failed(keys);
        throw httpError(403, t('Your current password is wrong'));
      }
      db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(pin ? await hashPassword(pin) : null, user.id);
    },
    checkPin: async (user, pin) => !!user.pin_hash && /^\d{4}$/.test(String(pin)) && verifyPassword(String(pin), user.pin_hash),

    async changePassword(user, body, req) {
      const current = typeof body.current === 'string' ? body.current : '';
      const keys = [`u:${user.name.toLowerCase()}`, `i:${clientIp(req)}`];
      blocked(keys);
      if (!user.password_hash || !(await verifyPassword(current, user.password_hash))) {
        failed(keys);
        throw httpError(403, t('Your current password is wrong'));
      }
      const problem = passwordProblem(body.password, user.name);
      if (problem) throw httpError(400, problem);
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(body.password), user.id);
      forgetTvProfiles(user.id);
      // Other devices have to log in again, this device stays logged in.
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(user.id, api.tokenHash(req) || '');
    },

    logout(req) {
      const h = api.tokenHash(req);
      if (h) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(h);
    },
    logoutOthers(user, req) {
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(user.id, api.tokenHash(req) || '');
    },

    /* ---- first-time setup ---- */

    // As long as nobody has a password, nobody can log in. The owner then chooses the first password with a code from the server log.
    setupRequired: () => !db.prepare('SELECT 1 FROM users WHERE password_hash IS NOT NULL AND disabled = 0 LIMIT 1').get(),
    setupUser: () => db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get() || db.prepare('SELECT * FROM users ORDER BY id LIMIT 1').get(),

    async setup(body, req) {
      if (!api.setupRequired()) throw httpError(409, t('{app} has already been set up. Log in with your name and password.'));
      const keys = [`i:${clientIp(req)}`, 'u:setup']; // i18n-ignore: intern
      blocked(keys);
      if (!api.setupCode || !tsEqual(normCode(body.code), normCode(api.setupCode))) {
        failed(keys);
        throw httpError(401, t('The setup code is wrong. You can find it in the server log: journalctl -u {slug}', { slug: brand.slug }));
      }
      const u = api.setupUser();
      const problem = passwordProblem(body.password, u.name);
      if (problem) throw httpError(400, problem);
      // The name you log in with from now on; without a name it stays what it was.
      const name = String(body.name ?? '').replace(/\s+/g, ' ').trim();
      if (name.length > 40) throw httpError(400, t('Give a name of 1 to 40 characters'));
      if (name && byName.get(name) && Number(byName.get(name).id) !== Number(u.id)) throw httpError(409, t('The name "{name}" is already in use', { name }));
      const hash = await hashPassword(body.password);
      db.prepare('UPDATE users SET password_hash = ?, name = ? WHERE id = ?').run(hash, name || u.name, u.id);
      api.setupCode = null;
      return { user: byId.get(u.id), token: startSession(u.id, req) };
    },
    setupCode: null,
    prepareSetup() {
      if (!api.setupRequired()) return null;
      api.setupCode = newCode();
      return api.setupCode;
    },
  };
  return api;
}
