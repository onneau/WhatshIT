import { httpError } from './http.js';
import { tx } from './db.js';
import { FIELDS, applyOverrides, effective, sourceOf } from './config.js';
import { normalizeSchedule } from './schedule.js';
import { t } from './i18n.js';

// Settings that were filled in in the app, kept in the database. The values take precedence over .env. Keys and tokens never go back to the
// interface: it only hears whether they are set.

const known = new Map(FIELDS.map((f) => [f.name, f]));

// notes: gets a sentence for everything that was changed for the person (the port that was added), for the answer to the website.
function normalize(f, raw, notes = []) {
  if (raw !== undefined && raw !== null && typeof raw !== 'string' && typeof raw !== 'number') {
    throw httpError(400, t('{label}: invalid value', { label: f.label }));
  }
  const v = String(raw ?? '').trim();
  if (!v) return '';
  if (v.length > 600 || /[\u0000-\u001f]/.test(v)) throw httpError(400, t('{label}: invalid value', { label: f.label }));
  if (f.secret) {
    if (/\s/.test(v)) throw httpError(400, t('{label}: a key contains no spaces. Was too much pasted?', { label: f.label }));
    return v;
  }
  if (f.kind === 'url') {
    if (/\s/.test(v)) throw httpError(400, t('{label}: an address contains no spaces', { label: f.label }));
    const full = v.includes('://') ? v : `http://${v}`;
    let u;
    try {
      u = new URL(full);
    } catch {
      throw httpError(400, t('{label}: this is not a valid address. Example: http://192.168.2.10:32400', { label: f.label }));
    }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) {
      throw httpError(400, t('{label}: start the address with http:// or https://', { label: f.label }));
    }
    if (u.username || u.password) throw httpError(400, t('{label}: do not put a username or password in the address', { label: f.label }));
    // An address with ?username=...&password=... (the m3u link of an IPTV provider) would keep the password visible.
    if (u.search || u.hash) {
      throw httpError(400, t('{label}: enter only the address up to and including the port, for example http://192.168.2.10:8080, without a ? and whatever follows it. A username and password have their own fields.', { label: f.label }));
    }
    const out = full.replace(/\/+$/, '');
    // Only an IP address without a port (http://192.168.2.10) is completed: that can only be port 80, and a service on its own machine hardly
    // ever listens there. A name, https or a path may be a reverse proxy and stays as typed, and so does a port typed on purpose (also :80).
    const bare = out.replace(/^http:\/\//i, '');
    if (f.port && u.protocol === 'http:' && u.pathname === '/' && /^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname) && bare === u.hostname) {
      notes.push(t('Saved. Port {port} was added to "{label}", because that is the usual port.', { port: f.port, label: f.label }));
      return `http://${u.hostname}:${f.port}`;
    }
    return out;
  }
  if (f.kind === 'name') {
    if (v.length > 40) throw httpError(400, t('{label}: at most 40 characters', { label: f.label }));
    return v;
  }
  if (f.kind === 'int') {
    if (!/^\d{1,6}$/.test(v)) throw httpError(400, t('{label}: enter a number', { label: f.label }));
    return String(Number(v));
  }
  if (f.kind === 'schedule') {
    const ok = normalizeSchedule(v);
    if (!ok) throw httpError(400, t('{label}: use times such as 16:00, at most four a day', { label: f.label }));
    return ok;
  }
  if (f.kind === 'dirs') {
    if (!v.split(',').every((x) => x.trim().startsWith('/'))) throw httpError(400, t('{label}: a folder starts with /, for example /media/movies', { label: f.label }));
    return v;
  }
  if (f.kind === 'lang') {
    if (!/^[a-z]{2}(-[A-Z]{2})?$/.test(v)) throw httpError(400, t('{label}: use a code such as nl-NL or en-US', { label: f.label }));
    return v;
  }
  return v;
}

export function createSettings({ db, onChange = () => {} }) {
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const all = db.prepare('SELECT key, value FROM settings');
  const put = db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const del = db.prepare('DELETE FROM settings WHERE key = ?');

  const rows = () => Object.fromEntries(all.all().filter((r) => known.has(r.key)).map((r) => [r.key, r.value]));
  const snapshot = () => Object.fromEntries(FIELDS.map((f) => [f.name, effective(f.name)]));

  function view() {
    return {
      fields: FIELDS.map((f) => {
        const v = effective(f.name);
        const o = { name: f.name, group: f.group, label: f.label, secret: !!f.secret, kind: f.kind || 'text', set: !!v, source: sourceOf(f.name) };
        if (f.secret) {
          if (v.length >= 16) o.tail = v.slice(-4); // only the last four characters, to recognise the key
        } else {
          o.value = v;
        }
        return o;
      }),
    };
  }

  return {
    load() {
      applyOverrides(rows());
    },
    view,

    // body: { values: { NAME: value }, clear: [NAME] } An empty value for an ordinary field removes what was filled in in the app (then
    // .env applies again). An empty value for a key leaves the key in place; to wipe it, the name goes in clear.
    save(body) {
      const values = body?.values ?? {};
      const clear = body?.clear ?? [];
      if (typeof values !== 'object' || Array.isArray(values) || !Array.isArray(clear)) throw httpError(400, t('Invalid request'));
      const field = (name) => {
        const f = known.get(name);
        if (!f) throw httpError(400, t('Unknown setting: {name}', { name }));
        return f;
      };
      const next = rows();
      const notes = [];
      for (const [name, raw] of Object.entries(values)) {
        const f = field(name);
        const v = normalize(f, raw, notes);
        if (f.secret && !v) continue;
        if (v) next[name] = v;
        else delete next[name];
      }
      for (const name of clear) {
        field(name);
        delete next[name];
      }
      const before = snapshot();
      const old = rows();
      tx(db, () => {
        for (const k of Object.keys(old)) if (!(k in next)) del.run(k);
        for (const [k, v] of Object.entries(next)) if (old[k] !== v) put.run(k, v);
      });
      applyOverrides(next);
      const after = snapshot();
      const changed = new Set(FIELDS.filter((f) => !f.soft && before[f.name] !== after[f.name]).map((f) => f.group));
      if (changed.size) onChange(changed);
      return notes.length ? { ...view(), notes } : view();
    },
  };
}
