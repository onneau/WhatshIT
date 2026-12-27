import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { pipeline } from 'node:stream';
import zlib from 'node:zlib';
import { httpError } from './http.js';
import { t } from './i18n.js';

// Connections to addresses that a user enters themselves (their own IPTV provider). Such an address can point to something on your own
// network (the router, Plex, the Proxmox host, the metadata service of a cloud) and then the app would serve as a relay for someone who has
// no business there. That is why:
//   - only http and https, no user name or password in the address;
//   - the address must point to the public internet: loopback, private, link-local, CGNAT, multicast and reserved
//     addresses are refused, also when they are wrapped as IPv4 inside an IPv6 address;
//   - we look up the name ourselves and the check applies to the address that is really connected to (no second
//     lookup afterwards), so that a name that changes address between check and use (DNS rebinding) achieves nothing;
//   - we follow redirects ourselves, at most three times, and every step is checked again.
// With allowPrivate (only through .env: IPTV_USER_ALLOW_PRIVATE) the check on the address is dropped. That is for whoever deliberately
// wants to let their users use a provider on their own network. allowIp is the rule itself, replaceable separately; the tests use that to
// prove the checks after a redirect. The app never passes it.
const policyOf = (o = {}) => o.allowIp || (o.allowPrivate ? () => true : (ip) => !isBlockedIp(ip));

const REDIRECTS = [301, 302, 303, 307, 308];

function blockedV4(ip) {
  const [a, b, c] = ip.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127) return true; // this network, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local, also the metadata service of clouds
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarks
  if (a === 198 && b === 51 && c === 100) return true; // documentatie
  if (a === 203 && b === 0 && c === 113) return true; // documentatie
  if (a >= 224) return true; // multicast, reserved and broadcast
  return false;
}

// "2001:db8::1", "::ffff:10.0.0.1", "fe80::1%eth0" -> acht getallen
function expandV6(ip) {
  let s = ip.split('%')[0].toLowerCase();
  const dot = s.lastIndexOf('.');
  if (dot !== -1) {
    const i = s.lastIndexOf(':');
    const v4 = s.slice(i + 1);
    if (net.isIP(v4) !== 4) return null;
    const [p, q, r, tt] = v4.split('.').map(Number);
    s = `${s.slice(0, i + 1)}${((p << 8) | q).toString(16)}:${((r << 8) | tt).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let parts;
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null;
    parts = [...head, ...Array(fill).fill('0'), ...tail];
  } else {
    parts = head;
  }
  if (parts.length !== 8) return null;
  const out = parts.map((p) => (/^[0-9a-f]{1,4}$/.test(p) ? parseInt(p, 16) : NaN));
  return out.some(Number.isNaN) ? null : out;
}

function blockedV6(ip) {
  const h = expandV6(ip);
  if (!h) return true;
  const zeros = (n) => h.slice(0, n).every((x) => x === 0);
  const embedded = `${h[6] >> 8}.${h[6] & 255}.${h[7] >> 8}.${h[7] & 255}`;
  if (zeros(6)) return true; // ::, ::1 and the deprecated ::a.b.c.d
  if (zeros(5) && h[5] === 0xffff) return blockedV4(embedded); // IPv4 verpakt in IPv6
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) return blockedV4(embedded); // NAT64
  // Only "global unicast" (2000::/3) is the public internet. That excludes fc00::/7, fe80::/10, ff00::/8 and the rest.
  if ((h[0] & 0xe000) !== 0x2000) return true;
  if (h[0] === 0x2001 && (h[1] === 0 || h[1] === 0x0db8)) return true; // Teredo and documentation
  if (h[0] === 0x2002) return true; // 6to4: contains an IPv4 address that we do not trust
  return false;
}

export function isBlockedIp(ip) {
  const fam = net.isIP(ip);
  if (fam === 4) return blockedV4(ip);
  if (fam === 6) return blockedV6(ip);
  return true;
}

const unsafe = (msg) => Object.assign(httpError(400, msg), { friendly: true });

// Checks an address that a user entered and returns the URL. A name is not looked up here yet: that happens when connecting (see lookup),
// so that check and use concern the same address.
export function parseSafeUrl(input, o = {}) {
  let u;
  try {
    u = new URL(String(input).trim());
  } catch {
    throw unsafe(t('This is not a valid address. Start with http:// or https://'));
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw unsafe(t('Only addresses with http:// or https:// are allowed'));
  if (u.username || u.password) throw unsafe(t('Do not put a username or password in the address. Enter those separately.'));
  if (!u.hostname) throw unsafe(t('The address is missing a server name'));
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !policyOf(o)(host)) {
    throw unsafe(t('This address points to your own network or to a reserved address. Only providers on the public internet are allowed.'));
  }
  return u;
}

function makeLookup(allow) {
  return (hostname, options, callback) => {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    dns.lookup(hostname, { all: true, family: options?.family || 0, verbatim: true }, (err, addrs) => {
      if (err) return callback(err);
      // One unsuitable address in the answer is enough to refuse the whole name.
      if (!addrs.every((a) => allow(a.address))) {
        return callback(Object.assign(new Error(t('This address points to your own network or to a reserved address')), { code: 'EBLOCKED' }));
      }
      if (options?.all) return callback(null, addrs);
      return callback(null, addrs[0].address, addrs[0].family);
    });
  };
}

const MESSAGES = {
  ENOTFOUND: t('The server does not exist (the name cannot be found)'),
  EAI_AGAIN: t("The server's name could not be looked up. Try again later."),
  ECONNREFUSED: t('The server refuses the connection. Check the address and the port.'),
  ECONNRESET: t('The connection to the server was lost'),
  ETIMEDOUT: t('The server does not respond (timeout)'),
  EHOSTUNREACH: t('The server is unreachable'),
  ENETUNREACH: t('The server is unreachable'),
  CERT_HAS_EXPIRED: t("The server's security certificate has expired"),
  DEPTH_ZERO_SELF_SIGNED_CERT: t('The server has a certificate that cannot be trusted. Try the address with http://.'),
  SELF_SIGNED_CERT_IN_CHAIN: t('The server has a certificate that cannot be trusted. Try the address with http://.'),
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: t('The server has a certificate that cannot be trusted. Try the address with http://.'),
  ERR_TLS_CERT_ALTNAME_INVALID: t("The server's certificate does not belong to this address"),
};

// An error message without the address (which can contain a password).
function friendlyError(e) {
  if (e?.friendly) return e;
  if (e?.code === 'EBLOCKED') return unsafe(e.message);
  const msg = MESSAGES[e?.code] || (e?.name === 'AbortError' ? t('Timeout: no response from the server') : t('The server is unreachable'));
  return Object.assign(httpError(502, msg), { friendly: true });
}

function once(url, { method, headers, body, timeoutMs, idleMs, signal, allow }) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    let settled = false;
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(v);
    };
    const req = lib.request(
      {
        method,
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        headers: { ...headers, Host: url.host },
        lookup: makeLookup(allow),
        agent: false,
        timeout: idleMs, // silence on the connection
      },
      (res) => done(resolve, { status: res.statusCode || 0, headers: res.headers, stream: res }),
    );
    const timer = setTimeout(() => req.destroy(Object.assign(new Error(t('timeout')), { code: 'ETIMEDOUT' })), timeoutMs);
    req.on('timeout', () => req.destroy(Object.assign(new Error(t('timeout')), { code: 'ETIMEDOUT' })));
    req.on('error', (e) => done(reject, friendlyError(e)));
    const onAbort = () => req.destroy(Object.assign(new Error(t('aborted')), { name: 'AbortError' }));
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    req.end(body);
  });
}

// Requests an address and follows redirects. Returns { status, headers, stream }; the caller reads or closes the stream. timeoutMs: how
// long we wait for the start of the response. idleMs: how long the connection may be silent while we read (with a video that is paused that
// is long).
export async function safeRequest(input, { method = 'GET', headers = {}, body, timeoutMs = 20000, idleMs = timeoutMs, signal, maxRedirects = 3, allowPrivate = false, allowIp } = {}) {
  const policy = { allowPrivate, allowIp };
  const allow = policyOf(policy);
  let url = parseSafeUrl(input, policy);
  for (let hop = 0; ; hop++) {
    const res = await once(url, { method, headers: body === undefined ? headers : { ...headers, 'Content-Length': Buffer.byteLength(body) }, body, timeoutMs, idleMs, signal, allow });
    if (REDIRECTS.includes(res.status) && res.headers.location) {
      res.stream.destroy();
      if (body !== undefined) throw Object.assign(httpError(502, t('The server redirects to an address that is not allowed')), { friendly: true }); // we do not send a body to another address
      if (hop >= maxRedirects) throw Object.assign(httpError(502, t('The server redirects too often')), { friendly: true });
      try {
        url = parseSafeUrl(new URL(res.headers.location, url).toString(), policy);
      } catch (e) {
        throw Object.assign(httpError(502, t('The server redirects to an address that is not allowed')), { friendly: true, cause: e });
      }
      continue;
    }
    return res;
  }
}

// Some servers send a response compressed, even if we do not ask for that. We unpack it; the maxBytes limit applies to the unpacked size,
// so that a small file that unpacks enormously does not get past the check.
function unpacked(res) {
  const enc = String(res.headers['content-encoding'] || '').toLowerCase().trim();
  const make = enc === 'gzip' || enc === 'x-gzip' ? zlib.createGunzip() : enc === 'deflate' ? zlib.createInflate() : enc === 'br' ? zlib.createBrotliDecompress() : null;
  if (!make) return res.stream;
  return pipeline(res.stream, make, () => {});
}

const readFailed = (e) =>
  e?.friendly ? e : Object.assign(httpError(502, e?.name === 'AbortError' || e?.code === 'ETIMEDOUT' ? t('Timeout: the server stopped responding') : t('The connection to the server was lost')), { friendly: true });

// Read the whole (small) text, with a limit. For an answer from a provider (JSON or a first piece of an m3u).
export async function readText(res, maxBytes) {
  const stream = unpacked(res);
  const chunks = [];
  let n = 0;
  try {
    for await (const c of stream) {
      n += c.length;
      if (n > maxBytes) throw Object.assign(httpError(502, t("The server's response is too large")), { friendly: true });
      chunks.push(c);
    }
  } catch (e) {
    res.stream.destroy();
    stream.destroy();
    throw readFailed(e);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Pass on a response piece by piece (as text) without keeping everything in memory. onText may return false to stop. Returns true if the
// whole response has been read, false if onText stopped earlier.
export async function readChunks(res, onText, maxBytes) {
  const stream = unpacked(res);
  let n = 0;
  const dec = new TextDecoder('utf-8');
  try {
    for await (const c of stream) {
      n += c.length;
      if (n > maxBytes) throw Object.assign(httpError(502, t("The server's response is too large")), { friendly: true });
      if (onText(dec.decode(c, { stream: true })) === false) {
        res.stream.destroy();
        stream.destroy();
        return false;
      }
    }
    const rest = dec.decode();
    if (rest) onText(rest);
    return true;
  } catch (e) {
    res.stream.destroy();
    stream.destroy();
    throw e?.friendly ? e : readFailed(e);
  }
}

// Read line by line without keeping everything in memory. onLine may return false to stop.
export async function readLines(res, onLine, maxBytes) {
  const stream = unpacked(res);
  let n = 0;
  let rest = '';
  const dec = new TextDecoder('utf-8');
  try {
    for await (const c of stream) {
      n += c.length;
      if (n > maxBytes) throw Object.assign(httpError(502, t('The list is too large to read')), { friendly: true });
      rest += dec.decode(c, { stream: true });
      let i;
      while ((i = rest.indexOf('\n')) !== -1) {
        const line = rest.slice(0, i).replace(/\r$/, '');
        rest = rest.slice(i + 1);
        if (onLine(line) === false) {
          res.stream.destroy();
          stream.destroy();
          return;
        }
      }
      if (rest.length > 64 * 1024) throw Object.assign(httpError(502, t('The list contains a line that is far too long')), { friendly: true });
    }
    rest += dec.decode();
    if (rest) onLine(rest.replace(/\r$/, ''));
  } catch (e) {
    res.stream.destroy();
    stream.destroy();
    throw readFailed(e);
  }
}
