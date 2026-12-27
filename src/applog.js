// The log for the administrator (Settings, Log). It is kept in the database (table app_log), so it survives a restart, and it keeps a
// limited number of lines: the last 10,000, at most 30 days. What is in here is meant to find out why something does not work (for example
// why an IPTV provider refuses), not to keep track of what anyone watches: titles, viewing behaviour and passwords never go in, and for
// users' own sources nothing is stored that points to that user or their provider.
// ⏎ Nothing that is logged may contain a secret. That is why every line passes through redact(): known keys, passwords and user names are
// replaced, an address is reduced to server and port (the path of a stream contains the login), and parameters such as username=, password=
// and token= are removed. The callers do not log those things themselves either.

export const LEVELS = ['debug', 'info', 'warn', 'error'];
export const AREAS = ['iptv', 'sync', 'login', 'settings', 'kodi', 'app', 'server'];

const KEEP_ROWS = 10000;
const KEEP_MS = 30 * 86400e3;
const MAX_MESSAGE = 600;
const MAX_DETAIL = 4000;

const PARAM = /((?:^|[?&;,\s"'(])(?:username|user|usr|password|pass|passwd|pwd|token|access_token|api_?key|apikey|key|secret|sig|signature|auth|code|t)=)[^&\s"'<>,;)]*/gi;
const JSON_SECRET = /("(?:username|user|password|pass|token|api_?key|apikey|key|secret|code)"\s*:\s*)"[^"]*"/gi;

export function createLog({ db, secrets = () => [], echo = true }) {
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)'); // (here too, because the log starts earlier than the settings)
  const put = db.prepare('INSERT INTO app_log(ts, level, area, message, detail) VALUES(?, ?, ?, ?, ?)');
  const getFlag = db.prepare("SELECT value FROM settings WHERE key = 'LOG_VERBOSE'");
  const putFlag = db.prepare("INSERT INTO settings(key, value) VALUES('LOG_VERBOSE', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");

  let known = [];
  let knownAt = 0;
  const secretList = () => {
    if (Date.now() - knownAt > 5000) {
      try {
        known = secrets().map((v) => String(v ?? '')).filter((v) => v.length >= 4).sort((a, b) => b.length - a.length);
      } catch {
        known = [];
      }
      knownAt = Date.now();
    }
    return known;
  };

  function redact(text) {
    let s = String(text ?? '');
    for (const v of secretList()) if (s.includes(v)) s = s.split(v).join('…');
    // An address: only server (and port). The path of a stream contains the login, and so does the query of a list.
    s = s.replace(/\b(https?):\/\/([^\s/"'<>?#]+)[^\s"'<>]*/gi, (_m, scheme, host) => `${scheme.toLowerCase()}://${host.replace(/^[^@]*@/, '')}/…`);
    s = s.replace(PARAM, '$1…').replace(JSON_SECRET, '$1"…"');
    s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 …');
    return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
  }

  let verbose = false;
  try {
    verbose = getFlag.get()?.value === '1';
  } catch { /* the settings table does not exist yet: then verbose is off */ }

  let inserted = 0;
  function prune() {
    try {
      db.prepare('DELETE FROM app_log WHERE ts < ?').run(Date.now() - KEEP_MS);
      db.prepare('DELETE FROM app_log WHERE id <= (SELECT MAX(id) FROM app_log) - ?').run(KEEP_ROWS);
    } catch { /* cleaning up is a bonus */ }
  }
  prune();

  // level: debug, info, warn or error. detail: an object or text with technical details (it goes after the line). Logging must never break
  // anything: an error here is ignored.
  function add(level, area, message, detail) {
    try {
      const lv = LEVELS.indexOf(level);
      if (lv < 0 || (lv === 0 && !verbose)) return;
      const msg = redact(message).slice(0, MAX_MESSAGE);
      let det = null;
      if (detail !== undefined && detail !== null) det = redact(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, MAX_DETAIL);
      put.run(Date.now(), lv, AREAS.includes(area) ? area : 'server', msg, det);
      if (++inserted % 200 === 0) prune();
      // Warnings and errors also go to the server log (journalctl), as always.
      if (echo && lv >= 2) (lv === 3 ? console.error : console.warn)(`[${area}] ${msg}`);
    } catch { /* not being able to log is no reason to make anything else fail */ }
  }

  const parse = (d) => {
    if (d == null) return null;
    try {
      return JSON.parse(d);
    } catch {
      return d;
    }
  };

  // Lines for the screen, newest first. level is the lowest level you see (debug shows everything).
  function list({ area, level = 'info', q, before, limit = 100 } = {}) {
    const min = Math.max(0, LEVELS.indexOf(level));
    const where = ['level >= ?'];
    const args = [min];
    if (area && AREAS.includes(area)) {
      where.push('area = ?');
      args.push(area);
    }
    const b = Number(before);
    if (Number.isInteger(b) && b > 0) {
      where.push('id < ?');
      args.push(b);
    }
    const text = String(q ?? '').trim().slice(0, 100);
    if (text) {
      const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
      where.push("(message LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\' OR area LIKE ? ESCAPE '\\')");
      args.push(like, like, like);
    }
    const n = Math.min(300, Math.max(1, Number(limit) || 100));
    const rows = db.prepare(`SELECT id, ts, level, area, message, detail FROM app_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...args, n + 1);
    const more = rows.length > n;
    const counts = Object.fromEntries(
      db.prepare('SELECT area, COUNT(*) AS n FROM app_log WHERE level >= ? GROUP BY area').all(min).map((r) => [r.area, Number(r.n)]),
    );
    const problems = Number(db.prepare('SELECT COUNT(*) AS n FROM app_log WHERE level >= 2 AND ts > ?').get(Date.now() - 86400e3).n);
    return {
      entries: rows.slice(0, n).map((r) => ({ id: Number(r.id), at: Number(r.ts), level: LEVELS[r.level] || 'info', area: r.area, message: r.message, detail: parse(r.detail) })),
      more,
      counts,
      problems, // warnings and errors in the last 24 hours
      verbose,
    };
  }

  const stamp = (ts) => new Date(ts).toLocaleString('sv-SE', { hour12: false }).replace(',', '');

  // Everything as plain text, oldest to newest, to keep or to send to someone.
  function text({ area, level = 'info', q } = {}) {
    const min = Math.max(0, LEVELS.indexOf(level));
    const rows = db.prepare('SELECT ts, level, area, message, detail FROM app_log WHERE level >= ? ORDER BY id DESC LIMIT 10000').all(min).reverse();
    const needle = String(q ?? '').trim().toLowerCase();
    return rows
      .filter((r) => (!area || r.area === area) && (!needle || `${r.message} ${r.detail || ''} ${r.area}`.toLowerCase().includes(needle)))
      .map((r) => `${stamp(r.ts)} ${(LEVELS[r.level] || 'info').toUpperCase().padEnd(5)} ${r.area.padEnd(12)} ${r.message}${r.detail ? ` | ${r.detail}` : ''}`)
      .join('\n');
  }

  return {
    add,
    redact,
    list,
    text,
    clear() {
      return Number(db.prepare('DELETE FROM app_log').run().changes);
    },
    get verbose() {
      return verbose;
    },
    // Verbose: also every individual request to a provider (level Detail). Many lines, so not the default.
    setVerbose(on) {
      verbose = !!on;
      putFlag.run(verbose ? '1' : '0');
    },
  };
}

// For parts that run without a log (tests of separate modules).
export const NO_LOG = { add() {}, redact: (s) => String(s ?? '') };
