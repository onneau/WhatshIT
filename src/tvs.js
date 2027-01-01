import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { httpError } from './http.js';
import { PORTS, makeCertificate, openOnTv, startPairing } from './atvremote.js';
import { onTv } from './sources.js';
import { t } from './i18n.js';

// "Open on the TV": choose a title on your phone (also an iPhone) and it opens on the Shield or another Android TV in the house. The
// administrator couples a TV once; who may use it is a right per user. A phone only ever says which title and which service: the address that
// goes to the TV is made here, so that nobody can send a TV to just any page. Only addresses on the own network are accepted.

const MAX_TVS = 10;
const PAIR_MS = 3 * 60e3;
const PRIVATE = /^(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
const isPrivate = (ip) => PRIVATE.test(ip) && ip.split('.').every((n) => Number(n) < 256);
const clean = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();

export function createTvs({ db, sources, log, brand, ports = PORTS, allowAny = false, waitMs = 3500 }) {
  const all = db.prepare('SELECT * FROM open_tvs ORDER BY name COLLATE NOCASE, id');
  const pairings = new Map(); // id -> { host, name, session, tries, timer }

  function identity() {
    const have = db.prepare('SELECT cert, key FROM open_tv_cert WHERE id = 1').get();
    if (have) return have;
    const made = makeCertificate(brand.name);
    db.prepare('INSERT OR IGNORE INTO open_tv_cert(id, cert, key) VALUES(1, ?, ?)').run(made.cert, made.key);
    return db.prepare('SELECT cert, key FROM open_tv_cert WHERE id = 1').get();
  }

  const list = () => all.all().map((x) => ({ id: Number(x.id), name: x.name }));
  const listAdmin = () => all.all().map((x) => ({ id: Number(x.id), name: x.name, host: x.host }));
  const get = (id) => {
    const x = db.prepare('SELECT * FROM open_tvs WHERE id = ?').get(Number(id));
    if (!x) throw httpError(404, t('This TV does not exist (any more).'));
    return x;
  };
  const tvName = (v) => {
    const name = clean(v);
    if (!name || name.length > 40) throw httpError(400, t('Give a name of 1 to 40 characters'));
    return name;
  };

  function drop(id) {
    const p = pairings.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    p.session.close();
    pairings.delete(id);
  }

  // Step 1: the TV shows a code. Step 2 (finish): the code comes back from the administrator.
  async function pair(body) {
    const name = tvName(body?.name);
    const host = clean(body?.host);
    if (!allowAny && !isPrivate(host)) throw httpError(400, t('Enter the IP address of the TV in your own network, for example 192.168.1.40.'));
    if (all.all().length >= MAX_TVS && !all.all().some((x) => x.host === host)) throw httpError(409, t('You can pair at most {n} TVs.', { n: MAX_TVS }));
    for (const id of [...pairings.keys()]) drop(id); // one at a time
    const session = await startPairing({ host, port: ports.pair, ...identity(), name: brand.name });
    const id = crypto.randomBytes(12).toString('hex');
    pairings.set(id, { host, name, session, timer: setTimeout(() => drop(id), PAIR_MS).unref() });
    return { pairing: id };
  }

  async function finish(id, code) {
    const p = pairings.get(String(id));
    if (!p || !p.session.alive()) {
      drop(String(id));
      throw httpError(410, t('The TV no longer waits for the code. Start again.'));
    }
    try {
      await p.session.finish(code);
    } catch (e) {
      if (e.status !== 400) drop(String(id)); // a typing mistake may be corrected
      throw e;
    }
    drop(String(id));
    db.prepare('INSERT INTO open_tvs(name, host, created_at) VALUES(?, ?, ?) ON CONFLICT(host) DO UPDATE SET name = excluded.name').run(p.name, p.host, Date.now());
    log.add('info', 'app', t('A TV was paired for opening titles'));
    return { tvs: listAdmin() };
  }

  function rename(id, body) {
    db.prepare('UPDATE open_tvs SET name = ? WHERE id = ?').run(tvName(body?.name), Number(get(id).id));
    return { tvs: listAdmin() };
  }
  function remove(id) {
    db.prepare('DELETE FROM open_tvs WHERE id = ?').run(Number(get(id).id));
    return { tvs: listAdmin() };
  }

  // what = 'service' (name = the streaming service), 'plex', 'jellyfin' or 'kodi'. Where the title is comes from the same place as for Watch.
  async function linksFor(user, { what, name, type, id, target }) {
    const app = (...ids) => ids.map((x) => ({ uri: `market://launch?id=${x}`, apps: ids }));
    if (what === 'kodi') return { links: app('org.xbmc.kodi'), name: 'Kodi', direct: false };
    if (what === 'jellyfin' || /^jellyfin[2-6]$/.test(what)) return { links: app('org.jellyfin.androidtv'), name: 'Jellyfin', direct: false };
    if (what === 'plex') {
      const { plex } = await sources.forTitle(user, type, id, target, 'plex');
      if (!plex || plex.error) throw httpError(404, plex?.error || t('Not in your Plex library'));
      return { links: [{ uri: plex.app.uri, apps: ['com.plexapp.android'] }, { uri: 'plex://', apps: ['com.plexapp.android'] }, ...app('com.plexapp.android')], name: 'Plex', direct: true };
    }
    if (what !== 'service') throw httpError(400, t('Unknown action'));
    const same = (it) => it.name === name;
    const base = await sources.forTitle(user, type, id, target, 'base');
    const rows = [...base.streaming];
    const linked = await sources.forTitle(user, type, id, target, 'links').catch(() => null);
    if (linked?.streaming) rows.unshift(...linked.streaming);
    const hits = rows.flatMap((r) => r.items).filter(same);
    const local = (linked?.search_at || base.search_at || []).filter(same);
    if (!hits.length && !local.length) throw httpError(404, t('This title is not known at this service.'));
    const page = hits.map((h) => h.open_url).find((u) => /^https:\/\//.test(u || '')) || null;
    return { links: onTv(name, page), name, direct: !!page };
  }

  async function open(user, tvId, body) {
    const tv = get(tvId);
    const { links, name, direct } = await linksFor(user, body);
    if (!links.length) throw httpError(422, t('{name} cannot be opened on a TV from here.', { name }));
    let r;
    try {
      r = await openOnTv({ host: tv.host, port: ports.remote, ...identity(), links, waitMs });
    } catch (e) {
      log.add('warn', 'app', t('Open on the TV failed: {message}', { message: e.message }));
      throw e;
    }
    // sure = the TV said that the app is in front. direct = it was the page of the title itself that opened it.
    return { tv: tv.name, name, sure: r.link >= 0, direct: direct && (r.link === 0 || r.link === -1) };
  }

  // The TV where a Kodi runs: the one with the same address as Kodi (also when Kodi is reached by a name that leads to the address of the TV),
  // or the only TV when there is just one Kodi. null: no such TV.
  const forKodi = async (kodiHost, onlyKodi) => {
    const rows = all.all();
    let found = rows.find((x) => x.host === kodiHost);
    if (!found && kodiHost && rows.length) {
      const ips = await dns.lookup(kodiHost, { all: true, family: 4 }).then((r) => r.map((x) => x.address), () => []);
      found = rows.find((x) => ips.includes(x.host));
    }
    return found || (onlyKodi && rows.length === 1 ? rows[0] : null);
  };
  const count = () => all.all().length;

  // Starts Kodi on that TV (and wakes the TV if it is off). Whether Kodi then answers is for the caller to wait for. Says in the log whether
  // the TV confirmed that Kodi is in front.
  // Two ways: (1) the app of this server on the TV opens (<slug>://kodi) and starts Kodi itself, and (2) market://launch, which asks the Play
  // Store to start Kodi. Since a Play Store update (August 2026) the second one often only shows the page of the app in the store, so the
  // app comes first when we know that it runs on that TV (a device that came from that address), and second otherwise.
  const KODI = ['org.xbmc.kodi'];
  const STORE = 'com.android.vending';
  async function startKodi(kodiHost, onlyKodi) {
    const tv = await forKodi(kodiHost, onlyKodi);
    if (!tv) return null;
    const viaApp = { uri: `${brand.slug}://kodi`, apps: KODI, waitMs: waitMs * 2 }; // the app opens first and then starts Kodi: that takes longer
    const viaStore = { uri: 'market://launch?id=org.xbmc.kodi', apps: KODI };
    const known = !!db.prepare('SELECT 1 FROM tv_devices WHERE last_ip = ? AND is_tv = 1').get(tv.host);
    const links = known ? [viaApp, viaStore] : [viaStore, viaApp];
    let r;
    try {
      r = await openOnTv({ host: tv.host, port: ports.remote, ...identity(), links, waitMs });
    } catch (e) {
      log.add('warn', 'kodi', t('Starting Kodi on the TV failed: {message}', { message: e.message }));
      throw e;
    }
    if (r.link >= 0) log.add('info', 'kodi', r.link === (known ? 0 : 1) ? t('The TV says that Kodi is open (started by the app)') : t('The TV says that Kodi is open'));
    else if (r.app === STORE) log.add('warn', 'kodi', t('The TV opened the Play Store instead of Kodi. Since a Play Store update apps cannot be started that way: update the {app} app on the TV, that one can start Kodi itself.', { app: brand.name }));
    else if (r.app) log.add('warn', 'kodi', t('The TV did not open Kodi (it shows {package}): is Kodi installed on the TV?', { package: r.app }));
    else log.add('warn', 'kodi', t('The TV did not say whether Kodi opened; waiting for Kodi to answer'));
    return tv.name;
  }

  return { list, listAdmin, pair, finish, rename, remove, open, forKodi, startKodi, count };
}
