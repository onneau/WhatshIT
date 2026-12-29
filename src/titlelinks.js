import { httpError } from './http.js';
import { t } from './i18n.js';
import { STREAMERS } from './sources.js';

// Your own watch link for a title: the page where you can watch it, typed or pasted by someone who knows it (the page of a documentary at
// NPO Start, say, for a title that no list knows). A link belongs to the title and is shown to everyone who uses this installation, in the
// Watch panel and under "Where to watch". The server only keeps the address: it never opens it. The browser or the app does, when you tap it.
// That is why only http and https addresses are accepted, without a login in them.

export const MAX_LINKS = 8; // per title
const MAX_URL = 500;
const MAX_LABEL = 40;

// No invisible or control characters in free text.
const clean = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');

// A tidy address, or an error that says what is wrong. "npo.nl/start/serie/x" (without https://) is fine too: whoever types an address
// on a phone rarely types the first part.
export function linkAddress(v) {
  let s = clean(v).trim();
  if (!s) throw httpError(400, t('Give the address of the page where you can watch it'));
  if (/\s/.test(s)) throw httpError(400, t('That address has a space in it'));
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    throw httpError(400, t('That is not an address of a web page'));
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw httpError(400, t('Only addresses that start with https:// or http:// work'));
  if (u.username || u.password) throw httpError(400, t('Leave the login out of the address'));
  if (!u.hostname.includes('.') || u.hostname.endsWith('.')) throw httpError(400, t('That is not an address of a web page'));
  const href = u.href;
  if (href.length > MAX_URL) throw httpError(400, t('The address may be at most {MAX_URL} characters', { MAX_URL }));
  return href;
}

// What the link is called: what you typed, otherwise the name of the site (npo.nl/start is NPO Start, kijk.nl is KIJK).
export function linkLabel(label, href) {
  const own = clean(label).replace(/\s+/g, ' ').trim();
  if ([...own].length > MAX_LABEL) throw httpError(400, t('The name may be at most {MAX_LABEL} characters', { MAX_LABEL }));
  if (own) return own;
  const u = new URL(href);
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  if ((host === 'npo.nl' || host.endsWith('.npo.nl')) && u.pathname.startsWith('/start')) return 'NPO Start';
  return STREAMERS.find((s) => s.hosts?.some((x) => host === x || host.endsWith(`.${x}`)))?.name || host;
}

export function createTitleLinks({ db }) {
  const listRows = db.prepare('SELECT id, url, label, user_id FROM title_links WHERE type = ? AND tmdb_id = ? ORDER BY id');
  const count = db.prepare('SELECT COUNT(*) AS n FROM title_links WHERE type = ? AND tmdb_id = ?');
  const insert = db.prepare('INSERT OR IGNORE INTO title_links(type, tmdb_id, url, label, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const byId = db.prepare('SELECT id, user_id FROM title_links WHERE id = ?');
  const remove = db.prepare('DELETE FROM title_links WHERE id = ?');

  // For the screen of one user: "mine" says whether he or she may remove it (the one who added it, and the administrator).
  const forTitle = (user, type, id) => listRows.all(type, id).map((r) => ({
    id: Number(r.id),
    url: r.url,
    label: r.label,
    mine: user.role === 'admin' || (r.user_id != null && Number(r.user_id) === Number(user.id)),
  }));

  return {
    forTitle,

    add(user, type, id, rawUrl, rawLabel) {
      const url = linkAddress(rawUrl);
      const label = linkLabel(rawLabel, url);
      if (Number(count.get(type, id).n) >= MAX_LINKS) throw httpError(400, t('A title can have at most {MAX_LINKS} own links', { MAX_LINKS }));
      insert.run(type, id, url, label, user.id, Date.now());
      return forTitle(user, type, id);
    },

    remove(user, linkId) {
      const row = byId.get(linkId);
      if (!row) throw httpError(404, t('That link does not exist'));
      if (user.role !== 'admin' && Number(row.user_id) !== Number(user.id)) throw httpError(403, t('Only the one who added this link, or the administrator, can remove it'));
      remove.run(linkId);
      return { ok: true };
    },
  };
}
