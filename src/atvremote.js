import crypto from 'node:crypto';
import tls from 'node:tls';
import { httpError } from './http.js';
import { t } from './i18n.js';

// Talking to an Android TV or Google TV (a Shield, for example) the way the remote in the Google TV app of your phone does: the "Android TV
// Remote" protocol, version 2. Nothing has to be installed or unlocked on the TV. Two ports, both TLS with a certificate on both sides:
//   6467 pairing: the TV shows a code of six characters; with it both sides prove that they talk to each other and not to somebody in between.
//        From then on the TV knows our certificate.
//   6466 remote: keys and "open this address".
// The messages are protobuf, each with its length in front. We need so few of them that they are written out here by hand instead of with a
// library: field(number, value) makes one field, parse() reads a message into { number: [values] }.

export const PORTS = { pair: 6467, remote: 6466 };
const VERSION = 2;
const OK = 200;
const HEX = 3; // the kind of code: hexadecimal, six characters
const INPUT = 1; // our role: we are the one that enters the code
const POWER = 26; // the power key; direction 3 = a short press
// What we can do: ping 1, keys 2, which app is in front 4, power 32, open an address 512.
const FEATURES = 1 | 2 | 4 | 32 | 512;

/* ---- protobuf ---- */

function varint(n) {
  const out = [];
  let v = BigInt(n);
  do {
    let b = Number(v & 127n);
    v >>= 7n;
    if (v) b |= 128;
    out.push(b);
  } while (v);
  return Buffer.from(out);
}
export const field = (no, value) => {
  if (typeof value === 'number') return Buffer.concat([varint(no << 3), varint(value)]);
  const body = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
  return Buffer.concat([varint((no << 3) | 2), varint(body.length), body]);
};
export const frame = (...fields) => {
  const body = Buffer.concat(fields);
  return Buffer.concat([varint(body.length), body]);
};
function readVarint(buf, at) {
  let v = 0n;
  for (let i = 0; i < 10; i++) {
    if (at + i >= buf.length) return null;
    v |= BigInt(buf[at + i] & 127) << BigInt(7 * i);
    if (!(buf[at + i] & 128)) return [Number(v), at + i + 1];
  }
  throw new Error('bad varint'); // i18n-ignore: internal
}
export function parse(buf) {
  const out = {};
  let at = 0;
  while (at < buf.length) {
    const head = readVarint(buf, at);
    if (!head) throw new Error('short message'); // i18n-ignore: internal
    const no = Math.floor(head[0] / 8);
    const kind = head[0] % 8;
    at = head[1];
    let value;
    if (kind === 0 || kind === 2) {
      const v = readVarint(buf, at);
      if (!v) throw new Error('short message'); // i18n-ignore: internal
      [value, at] = v;
      if (kind === 2) {
        const end = at + value;
        if (end > buf.length) throw new Error('short message'); // i18n-ignore: internal
        value = buf.subarray(at, end);
        at = end;
      }
    } else if (kind === 1 || kind === 5) {
      const n = kind === 1 ? 8 : 4;
      value = buf.subarray(at, at + n);
      at += n;
    } else throw new Error('unknown field'); // i18n-ignore: internal
    (out[no] ||= []).push(value);
  }
  return out;
}
// Cuts a stream of bytes into messages. A message can arrive in pieces, or several at once.
export function splitter(onMessage) {
  let rest = Buffer.alloc(0);
  return (chunk) => {
    rest = Buffer.concat([rest, chunk]);
    for (;;) {
      const len = rest.length ? readVarint(rest, 0) : null;
      if (!len) return;
      if (len[0] > 1e6) throw new Error('message too large'); // i18n-ignore: internal
      if (rest.length < len[1] + len[0]) return;
      const msg = rest.subarray(len[1], len[1] + len[0]);
      rest = rest.subarray(len[1] + len[0]);
      onMessage(parse(msg));
    }
  };
}

/* ---- our own certificate ---- */

// Node can read certificates but not make them, so here is the little bit of DER that a self-signed certificate needs.
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const len = body.length < 128 ? Buffer.from([body.length]) : body.length < 256 ? Buffer.from([0x81, body.length]) : Buffer.from([0x82, body.length >> 8, body.length & 255]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
};
const SHA256_RSA = der(0x30, Buffer.from('06092a864886f70d01010b0500', 'hex'));
export function makeCertificate(name) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const dn = der(0x30, der(0x31, der(0x30, Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from(name)))));
  const when = (y) => der(0x18, Buffer.from(`${y}0101000000Z`));
  const serial = crypto.randomBytes(8);
  serial[0] = (serial[0] & 0x7f) | 1;
  const year = new Date().getUTCFullYear();
  const body = der(0x30,
    der(0xa0, Buffer.from('020102', 'hex')), der(0x02, serial), SHA256_RSA, dn,
    der(0x30, when(year - 1), when(year + 30)), dn, publicKey.export({ type: 'spki', format: 'der' }));
  const cert = der(0x30, body, SHA256_RSA, der(0x03, Buffer.from([0]), crypto.sign('sha256', body, privateKey)));
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

const numbers = (cert) => {
  const { n, e } = new crypto.X509Certificate(cert).publicKey.export({ format: 'jwk' });
  return [Buffer.from(n, 'base64url'), Buffer.from(e, 'base64url')];
};
// What the code proves: a hash over both certificates and the last four characters. The first two are the start of that hash, so a typing
// mistake shows before anything is sent.
export function secretFor(clientCert, serverCert, code) {
  const hash = crypto.createHash('sha256');
  for (const part of [...numbers(clientCert), ...numbers(serverCert), Buffer.from(code.slice(2), 'hex')]) hash.update(part);
  return hash.digest();
}

/* ---- the connection ---- */

const unreachable = () => httpError(502, t('The TV does not answer. Is it on, is the IP address right and is it in the same network?'));

// The certificate of a TV is always one it made itself, so there is nobody who can vouch for it; the pairing code is what makes the
// connection trustworthy.
function connect({ host, port, cert, key, onMessage, onClose, timeoutMs = 6000 }) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host, port, cert, key, rejectUnauthorized: false, timeout: 20e3 });
    let open = false;
    const timer = setTimeout(() => s.destroy(new Error('timeout')), timeoutMs); // i18n-ignore: internal
    const read = splitter((m) => onMessage(m, s));
    s.on('secureConnect', () => {
      clearTimeout(timer);
      open = true;
      resolve(s);
    });
    s.on('data', (d) => {
      try { read(d); } catch (e) { s.destroy(e); }
    });
    s.on('timeout', () => s.destroy());
    s.on('error', () => {});
    s.on('close', () => {
      clearTimeout(timer);
      if (open) onClose?.();
      else reject(unreachable());
    });
  });
}

// A promise that something from outside settles, with a limit.
function waiter(ms, onLate) {
  let settle;
  const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  promise.catch(() => {});
  const timer = setTimeout(() => settle.reject(onLate()), ms);
  return {
    promise,
    resolve: (v) => { clearTimeout(timer); settle.resolve(v); },
    reject: (e) => { clearTimeout(timer); settle.reject(e); },
  };
}

// Starts pairing: from here the TV shows its code. Returns { finish(code), close() }.
export async function startPairing({ host, port = PORTS.pair, cert, key, name }) {
  const outer = (no, body) => frame(field(1, VERSION), field(2, OK), field(no, body));
  const refused = () => httpError(502, t('The TV broke off the pairing. Try again.'));
  const encoding = Buffer.concat([field(1, HEX), field(2, 6)]);
  let step = waiter(8000, unreachable);
  const s = await connect({
    host, port, cert, key,
    onClose: () => step.reject(refused()),
    onMessage: (m, sock) => {
      if (m[2]?.[0] !== OK) return void step.reject(refused());
      if (m[11]) sock.write(outer(20, Buffer.concat([field(1, encoding), field(3, INPUT)]))); // our name was heard: this is the code we can enter
      else if (m[20]) sock.write(outer(30, Buffer.concat([field(1, encoding), field(2, INPUT)])));
      else if (m[31] || m[41]) step.resolve(true); // the code is on the screen, or it was right
    },
  });
  s.write(outer(10, Buffer.concat([field(1, 'atvremote'), field(2, name)]))); // i18n-ignore: name in the protocol
  try {
    await step.promise;
  } catch (e) {
    s.destroy();
    throw e;
  }
  const server = s.getPeerCertificate(true).raw;
  return {
    alive: () => !s.destroyed,
    close: () => s.destroy(),
    async finish(input) {
      const code = String(input ?? '').replace(/[\s-]/g, '').toUpperCase();
      if (!/^[0-9A-F]{6}$/.test(code)) throw httpError(400, t('The code has six characters: digits and the letters A to F.'));
      const secret = secretFor(cert, server, code);
      if (secret[0] !== parseInt(code.slice(0, 2), 16)) throw httpError(400, t('That code is not right. Look at the TV once more.'));
      if (s.destroyed) throw refused();
      step = waiter(8000, refused);
      s.write(outer(40, field(1, secret)));
      try {
        await step.promise;
      } finally {
        s.destroy();
      }
    },
  };
}

// Opens an address on the TV. links = [{ uri, apps, waitMs? }]: the first is tried first; when the TV does not bring one of its apps to the
// front (within waitMs of that link, or of the call), the next one follows. Returns { app, link }: the app that is in front afterwards ('' = the TV did not say) and which link did it (-1 = unknown).
export async function openOnTv({ host, port = PORTS.remote, cert, key, links, waitMs = 3500 }) {
  const ready = waiter(8000, unreachable);
  let front = '';
  let on = true;
  let changed = () => {};
  const s = await connect({
    host, port, cert, key,
    // A TV that does not know us (any more) closes the door right after the greeting.
    onClose: () => ready.reject(httpError(409, t('The TV does not know this server any more. Pair it again under Settings, Kodi and TV.'), { unpaired: true })),
    onMessage: (m, sock) => {
      if (m[1]) {
        const theirs = parse(m[1][0])[1]?.[0] || 0;
        const device = Buffer.concat([field(3, 1), field(4, '1'), field(5, 'atvremote'), field(6, '1.0.0')]); // i18n-ignore: names in the protocol
        sock.write(frame(field(1, Buffer.concat([field(1, FEATURES & theirs), field(2, device)]))));
      } else if (m[2]) sock.write(frame(field(2, field(1, FEATURES))));
      else if (m[8]) sock.write(frame(field(9, field(1, parse(m[8][0])[1]?.[0] || 0))));
      else if (m[20]) { // which app is in front
        const info = parse(m[20][0])[1];
        front = info ? String(parse(info[0])[12]?.[0] || '') : front;
        changed();
      } else if (m[40]) {
        on = !!parse(m[40][0])[1]?.[0];
        ready.resolve(true);
        changed();
      }
    },
  });
  const send = (...f) => s.write(frame(...f));
  const until = (ok, ms) => new Promise((resolve) => {
    const timer = setTimeout(() => { changed = () => {}; resolve(false); }, ms);
    changed = () => {
      if (!ok()) return;
      clearTimeout(timer);
      changed = () => {};
      resolve(true);
    };
    changed();
  });
  try {
    await ready.promise;
    if (!on) {
      send(field(10, Buffer.concat([field(1, POWER), field(2, 3)])));
      if (!await until(() => on, 8000)) throw httpError(502, t('The TV does not wake up. Switch it on yourself and try again.'));
      await new Promise((r) => { setTimeout(r, Math.min(1500, waitMs)); });
    }
    for (let i = 0; i < links.length; i++) {
      send(field(90, field(1, links[i].uri)));
      if (await until(() => links[i].apps.includes(front), links[i].waitMs ?? waitMs)) return { app: front, link: i };
      // A TV that never says which app is in front: then trying on would only throw away what the first address opened.
      if (s.destroyed || !front) break;
    }
    return { app: front, link: -1 };
  } finally {
    s.end();
    setTimeout(() => s.destroy(), 500).unref();
  }
}
