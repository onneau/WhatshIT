import crypto from 'node:crypto';
import { httpError } from './http.js';
import { createLimiter, tsEqual } from './auth.js';
import { t } from './i18n.js';

// A device with only a remote control asks for access: a TV ("Who is watching?", tvlogin.js) or Kodi (kodiaddon.js). Always the same way:
// the device starts a request, someone who is already logged in approves it on their phone, a 6-digit code appears there, and that code is
// entered on the device. The code belongs to that one request, only exists after approval, is only kept in memory (never in the database or
// the log), can be used once, is valid for five minutes and is gone after five wrong attempts.

const REQUEST_TTL = 5 * 60e3;
const MAX_PENDING = 5;
const MAX_TRIES = 5;

// taken: what someone hears when somebody else already approved the request.
export function createPairing({ auth, taken, now = () => Date.now() }) {
  // At most six requests per ten minutes per address, and wrong attempts count per address as well (twenty per quarter of an hour).
  const starts = createLimiter({ max: 6, windowMs: 10 * 60e3, lockMs: 10 * 60e3 });
  const misses = createLimiter({ max: 20, windowMs: 15 * 60e3, lockMs: 15 * 60e3 });
  const requests = new Map(); // id -> { id, ip, name, at, expires, code, by, tries }

  const purge = () => {
    const tt = now();
    for (const [k, v] of requests) if (v.expires < tt) requests.delete(k);
  };
  const left = (r) => Math.max(0, Math.round((r.expires - now()) / 1000));

  const api = {
    // For attempts that have nothing to do with a code but should count as well.
    guard(ip) {
      if (misses.wait(ip)) throw httpError(429, t('Too many attempts. Try again in a few minutes.'));
    },
    miss: (ip) => misses.fail(ip),

    // The device starts a request. There is no code yet.
    start(req, name = null) {
      const ip = auth.clientIp(req);
      if (starts.wait(ip)) throw httpError(429, t('Too many requests from this address. Try again in a few minutes.'));
      starts.fail(ip); // every request counts towards the limit
      purge();
      while (requests.size >= MAX_PENDING) requests.delete(requests.keys().next().value);
      const id = crypto.randomBytes(16).toString('hex');
      const tt = now();
      requests.set(id, { id, ip, name, at: tt, expires: tt + REQUEST_TTL, code: null, by: null, tries: 0 });
      return { id, expires_in: Math.round(REQUEST_TTL / 1000) };
    },

    // What appears on the phone: who is asking? Never the code itself.
    pending() {
      purge();
      return [...requests.values()].map((r) => ({
        id: r.id, ip: r.ip, name: r.name, age_s: Math.round((now() - r.at) / 1000), expires_in: left(r), approved: !!r.code, by: r.by,
      })).sort((a, b) => a.age_s - b.age_s);
    },

    // Approve and get to see the code. Approving again gives the same code.
    approve(id, user) {
      purge();
      const r = requests.get(id);
      if (!r) throw httpError(404, t('This request has expired. Ask for a new code on the TV.'));
      if (!r.code) {
        r.code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        r.by = Number(user.id);
        r.expires = now() + REQUEST_TTL;
      }
      if (r.by !== Number(user.id)) throw httpError(409, taken());
      return { code: r.code, expires_in: left(r) };
    },

    // Someone else's approved request is not yours to throw away.
    deny(id, user) {
      const r = requests.get(id);
      if (r && (!r.by || r.by === Number(user.id))) requests.delete(id);
    },

    // The device passes on the code. If it is right, the request is returned (once): by = who approved it.
    confirm(body, req) {
      const ip = auth.clientIp(req);
      api.guard(ip);
      purge();
      const bad = () => {
        misses.fail(ip);
        return httpError(401, t('That code is wrong or has expired. Ask for a new code on the TV.'));
      };
      const r = typeof body?.id === 'string' ? requests.get(body.id) : null;
      const code = String(body?.code || '').replace(/\D/g, '');
      if (!r || !r.code || code.length !== 6) throw bad();
      r.tries++;
      if (!tsEqual(code, r.code)) {
        if (r.tries >= MAX_TRIES) requests.delete(r.id);
        throw bad();
      }
      requests.delete(r.id); // a code can be used once
      return r;
    },
    clear: (req) => misses.clear(auth.clientIp(req)),
  };
  return api;
}
