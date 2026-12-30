import crypto from 'node:crypto';
import http from 'node:http';
import { httpError } from './http.js';
import { limiter } from './sharelinks.js';
import { readText, safeRequest } from './safe-net.js';
import { t } from './i18n.js';

// The second port: the only thing meant for the internet. On it exist the pages of invitations and nothing else: no login, no other lists, no
// settings, no IPTV and no Kodi. Without a valid invitation every address gives the same bare "Not found", so that nobody can tell what
// runs here. It is off until the administrator switches it on, and it has code of its own: a new route of the app can never end up here.

const ASSETS = new Set(['style.css', 'i18n.js', 'share.js', 'share-preview.png', 'fonts/bricolage-grotesque-latin-wght-normal.woff2', 'fonts/instrument-sans-latin-wght-normal.woff2']);
const PAGE = /^\/s\/([A-Za-z0-9_-]{43})\/?$/;
const ASSET = /^\/s\/([A-Za-z0-9_-]{43})\/a\/([a-z0-9./-]{1,80})$/;
const API = /^\/api\/share\/([A-Za-z0-9_-]{43})(?:\/([a-z]{1,20}))?$/;
const KEY = 'share_public';

const PRIVATE = /^(?:::ffff:)?(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)|^::1$|^f[cd]/i;

export function createPublicShare({ db, invites, log, brand, page, asset, headers, readJson, sameOrigin, isHttps, mainPort, defaultPort }) {
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const rate = limiter();
  let server = null;
  let error = null;
  let probe = null;

  function read() {
    let v = {};
    try { v = JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY)?.value || '{}') || {}; } catch { /* unreadable: off */ }
    return { on: v.on === true, port: Number.isInteger(v.port) ? v.port : defaultPort, url: typeof v.url === 'string' ? v.url : '' };
  }
  const base = () => { const c = read(); return c.on ? c.url : ''; };
  const view = () => ({ ...read(), running: !!server?.listening, error });

  // The address of the visitor. This port sits behind a reverse proxy on the own network, which says who is calling; from anywhere else that
  // header is worth nothing.
  function ipOf(req) {
    const from = req.socket?.remoteAddress || '';
    const f = PRIVATE.test(from) ? String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean).at(-1) : null;
    return f || from || '?';
  }

  async function handle(req, res) {
    const nothing = () => {
      req.resume();
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(req.method === 'HEAD' ? '' : 'Not found');
    };
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return nothing();
    }
    const get = req.method === 'GET' || req.method === 'HEAD';
    const m = PAGE.exec(url.pathname) || ASSET.exec(url.pathname) || API.exec(url.pathname);
    if (m && probe && m[1] === probe && get) return void res.writeHead(200, { 'Content-Type': 'text/plain' }).end(probe);
    const ip = ipOf(req);
    if (!m || !invites.has(m[1])) return nothing();
    headers(req, res);
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (PAGE.test(url.pathname)) return get ? page(req, res, m[1], base()) : nothing();
    if (ASSET.test(url.pathname)) return get && ASSETS.has(m[2]) ? asset(req, res, `/${m[2]}`) : nothing();

    const answer = (status, data, extra = {}) => {
      const body = JSON.stringify(data);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', ...extra }).end(body);
    };
    try {
      if (!get && req.method !== 'POST') return nothing();
      if (!get && !sameOrigin(req)) throw httpError(403, t('This request does not come from {app} itself and was refused.'));
      const out = await invites.handle(m[1], req.method === 'HEAD' ? 'GET' : req.method, m[2] || '', {
        req, query: url.searchParams, read: () => readJson(req), ip, secure: isHttps(req) || /^https:/.test(base()),
      });
      if (!out) return nothing();
      answer(200, out.data, out.cookie ? { 'Set-Cookie': out.cookie } : {});
    } catch (e) {
      const known = e.status >= 400 && e.status < 600;
      if (!known) log.add('error', 'server', t('A request failed: {message}', { message: e.message }), e.stack ? String(e.stack).split('\n').slice(0, 6).join('\n') : undefined);
      if (res.headersSent) return res.destroy();
      if (!req.complete) res.setHeader('Connection', 'close');
      answer(known ? e.status : 500, { error: known ? e.message : t('Something went wrong. Try again later.'), ...(e.needCode ? { needCode: true } : {}) }, e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {});
    }
  }

  const stop = () => new Promise((resolve) => {
    if (!server) return resolve();
    const s = server;
    server = null;
    s.close(() => resolve());
    s.closeAllConnections?.();
  });

  // Starts or stops the port according to the settings. A port that is taken is a message under Settings, not a reason to stop the app.
  async function apply() {
    const c = read();
    await stop();
    error = null;
    if (!c.on) return;
    const s = http.createServer((req, res) => {
      handle(req, res).catch((e) => {
        log.add('error', 'server', t('A request failed: {message}', { message: e.message }));
        if (res.headersSent) res.destroy();
        else res.writeHead(500).end();
      });
    });
    Object.assign(s, { headersTimeout: 10e3, requestTimeout: 30e3, keepAliveTimeout: 5e3, maxConnections: 200, maxHeadersCount: 60 });
    await new Promise((resolve) => {
      s.once('error', (e) => {
        error = e.code === 'EADDRINUSE' ? t('Port {port} is already in use. Choose another one.', { port: c.port }) : t('Port {port} could not be opened: {message}', { port: c.port, message: e.message });
        log.add('error', 'app', error);
        resolve();
      });
      s.listen(c.port, () => {
        server = s;
        s.on('error', () => {});
        log.add('info', 'app', t('Shared lists are available on port {port}', { port: c.port }));
        resolve();
      });
    });
  }

  async function save(body) {
    const cur = read();
    const next = { on: body?.on === undefined ? cur.on : body.on === true, port: body?.port === undefined ? cur.port : Number(body.port), url: body?.url === undefined ? cur.url : String(body.url).trim() };
    if (!Number.isInteger(next.port) || next.port < 1024 || next.port > 65535) throw httpError(400, t('Choose a port between 1024 and 65535.'));
    if (next.port === mainPort) throw httpError(400, t('{app} itself already uses this port. Choose another one.', { app: brand.name }));
    if (next.url) {
      let u;
      try {
        u = new URL(next.url.includes('://') ? next.url : `https://${next.url}`);
      } catch {
        throw httpError(400, t('This is not a valid address. Example: https://list.yourname.synology.me'));
      }
      if (u.protocol !== 'https:') throw httpError(400, t('The public address has to start with https://'));
      if (u.username || u.password || u.search || u.hash || u.pathname !== '/') throw httpError(400, t('Enter only the address itself, without anything after it.'));
      next.url = u.origin;
    }
    if (next.on && !next.url) throw httpError(400, t('First enter the public address.'));
    db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(next));
    if (next.on !== cur.on || next.port !== cur.port || (next.on && !server)) await apply();
    return view();
  }

  // Looks at the public address from the outside in: does it end up at this port, and (the mistake to avoid) not at the whole app?
  async function check() {
    const c = read();
    if (!c.on || !c.url) throw httpError(400, t('First switch it on and enter the public address.'));
    const ask = async (path) => {
      const r = await safeRequest(`${c.url}${path}`, { timeoutMs: 8000, maxRedirects: 0, allowPrivate: true });
      const text = await readText(r, 200_000).catch(() => '');
      return { status: r.status, text };
    };
    probe = crypto.randomBytes(32).toString('base64url');
    try {
      const whole = await ask('/api/session');
      if (whole.status === 200 && /"authenticated"/.test(whole.text)) {
        return { ok: false, danger: true, message: t('Careful: this address leads to the whole of {app}. In your reverse proxy, change the destination to port {port}.', { app: brand.name, port: c.port }) };
      }
      const own = await ask(`/s/${probe}`);
      if (own.status === 200 && own.text === probe) return { ok: true, message: t('Good: this address leads to the shared lists only.') };
      return { ok: false, message: t('Something else answers at this address ({status}). Check the reverse proxy.', { status: own.status }) };
    } catch (e) {
      return { ok: false, message: t('The address cannot be reached from this server: {message} That can also be your router. Try it on your phone with wifi off.', { message: e.friendly ? `${e.message.replace(/\.?$/, '.')}` : '' }) };
    } finally {
      probe = null;
    }
  }

  return { base, view, save, check, apply, stop };
}
