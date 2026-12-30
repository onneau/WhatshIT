import { httpError } from './http.js';
import { t } from './i18n.js';

// Lists per user, for example "Movie night" or "Watching with Anna". The name and the description are free text. The titles are in
// list_items; the list itself shows them through queries.listLibrary (with listId), so that filters and sorting work the same.
//
// A list has one owner. The owner can share it with other users, per person as "view only" or "add together":
//   owner everything: rename, delete, share, add and remove titles
//   add together add and remove titles
//   view only look at the list
// What you have watched of a title stays your own: a shared list shows each visitor their own watch status. A list you have no access to
// does not exist for you (404), so that nobody can see which lists exist.

const MAX_LISTS = 100; // per user
const MAX_ITEMS = 2000; // per list
const MAX_SHARES = 50; // per list
const MAX_NAME = 60;
const MAX_DESC = 500;

// Free text, but tidy: no invisible characters and no double spaces in the name.
const clean = (v) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');

function listName(v) {
  const name = clean(v).replace(/\s+/g, ' ').trim();
  if (!name) throw httpError(400, t('Give the list a name'));
  if ([...name].length > MAX_NAME) throw httpError(400, t('The name may be at most {MAX_NAME} characters', { MAX_NAME }));
  return name;
}

function listDescription(v) {
  const text = clean(v).replace(/\r\n?/g, '\n').trim();
  if ([...text].length > MAX_DESC) throw httpError(400, t('The description may be at most {MAX_DESC} characters', { MAX_DESC }));
  return text;
}

export function createLists({ db, tmdb }) {
  const byIdRow = db.prepare('SELECT * FROM lists WHERE id = ?');
  const shareRow = db.prepare('SELECT can_edit FROM list_shares WHERE list_id = ? AND user_id = ?');
  const countItems = db.prepare('SELECT COUNT(*) AS n FROM list_items WHERE list_id = ?');
  const countLists = db.prepare('SELECT COUNT(*) AS n FROM lists WHERE user_id = ?');
  const sameName = db.prepare('SELECT id FROM lists WHERE user_id = ? AND name = ? COLLATE NOCASE');
  const userRow = db.prepare('SELECT id, name, disabled FROM users WHERE id = ?');
  const sharesOf = db.prepare(
    `SELECT s.user_id, s.can_edit, u.name FROM list_shares s JOIN users u ON u.id = s.user_id
     WHERE s.list_id = ? ORDER BY u.name COLLATE NOCASE`,
  );
  // Own lists first (alphabetically), then the lists that are shared with you.
  const overview = db.prepare(
    `SELECT l.id, l.name, l.description, l.created_at, l.updated_at, l.user_id AS owner_id, o.name AS owner_name,
            CASE WHEN l.user_id = ?3 THEN 'owner' WHEN s.can_edit = 1 THEN 'edit' ELSE 'view' END AS role,
            (SELECT COUNT(*) FROM list_items i WHERE i.list_id = l.id) AS count,
            (SELECT COUNT(*) FROM list_shares x WHERE x.list_id = l.id) AS shared_count,
            EXISTS(SELECT 1 FROM list_items i WHERE i.list_id = l.id AND i.type = ?1 AND i.tmdb_id = ?2) AS has
     FROM lists l JOIN users o ON o.id = l.user_id LEFT JOIN list_shares s ON s.list_id = l.id AND s.user_id = ?3
     WHERE l.user_id = ?3 OR s.user_id = ?3
     ORDER BY (l.user_id != ?3), l.name COLLATE NOCASE`,
  );
  // The posters of the most recently added titles, for the overview.
  const covers = db.prepare(
    `SELECT t.poster FROM list_items i JOIN titles t ON t.type = i.type AND t.tmdb_id = i.tmdb_id
     WHERE i.list_id = ? AND t.poster IS NOT NULL ORDER BY i.added_at DESC LIMIT 3`,
  );
  const hasItem = db.prepare('SELECT 1 FROM list_items WHERE list_id = ? AND type = ? AND tmdb_id = ?');
  const touch = db.prepare('UPDATE lists SET updated_at = ? WHERE id = ?');
  const addedBy = db.prepare(
    `SELECT i.type, i.tmdb_id, CASE WHEN i.added_name IS NOT NULL THEN i.added_name WHEN i.added_by IS NULL THEN ow.name ELSE u.name END AS name
     FROM list_items i JOIN lists l ON l.id = i.list_id JOIN users ow ON ow.id = l.user_id LEFT JOIN users u ON u.id = i.added_by
     WHERE i.list_id = ?`,
  );

  // Extra things that another part adds to every list (see src/sharelinks.js), by list number and whether it is the user's own list.
  let extras = null;

  const shape = (r) => ({
    ...(extras ? extras(r.id, r.role === 'owner') : {}),
    id: r.id,
    name: r.name,
    description: r.description,
    count: r.count,
    covers: covers.all(r.id).map((c) => c.poster),
    created_at: r.created_at,
    updated_at: r.updated_at,
    owner: { id: Number(r.owner_id), name: r.owner_name },
    role: r.role, // owner | edit | view
    mine: r.role === 'owner',
    can_edit: r.role !== 'view',
    shared_count: r.shared_count,
  });

  // The list, provided this user may access it. Otherwise act as if it does not exist.
  function access(userId, id) {
    const l = byIdRow.get(Number(id));
    if (!l) throw httpError(404, t('This list does not exist (any more)'));
    if (l.user_id === Number(userId)) return { l, role: 'owner' };
    const s = shareRow.get(l.id, Number(userId));
    if (!s) throw httpError(404, t('This list does not exist (any more)'));
    return { l, role: s.can_edit ? 'edit' : 'view' };
  }

  function owned(userId, id) {
    const a = access(userId, id);
    if (a.role !== 'owner') throw httpError(403, t("Only the list's owner may do this"));
    return a.l;
  }

  function assertFree(userId, name, exceptId = null) {
    const clash = sameName.get(Number(userId), name);
    if (clash && clash.id !== exceptId) throw httpError(409, t('You already have a list named “{name}”', { name }));
  }

  return {
    setExtras: (fn) => { extras = fn; },
    // The list row for its owner (404 if it is not theirs to see, 403 if it is only shared with them).
    requireOwner: (userId, id) => owned(userId, id),

    // All lists a user sees: own and shared. With type and tmdb_id, each list says whether the title is in it (`has`).
    all(userId, type = null, tmdbId = null) {
      return overview.all(type || '', Number(tmdbId) || 0, Number(userId)).map((r) => ({ ...shape(r), has: !!r.has }));
    },

    // One list. The owner also gets who it is shared with.
    get(userId, id) {
      const { l, role } = access(userId, id);
      const owner = userRow.get(l.user_id);
      const shared = sharesOf.all(l.id);
      const out = shape({ ...l, role, owner_id: l.user_id, owner_name: owner?.name || '', count: countItems.get(l.id).n, shared_count: shared.length });
      if (role === 'owner') out.shares = shared.map((s) => ({ user_id: Number(s.user_id), name: s.name, can_edit: !!s.can_edit }));
      return out;
    },

    // Who added a title to the list, for showing on a shared list. Older titles belong to the owner.
    annotate(listId, items) {
      const who = new Map(addedBy.all(Number(listId)).map((r) => [`${r.type}:${r.tmdb_id}`, r.name]));
      return items.map((i) => ({ ...i, added_by: who.get(`${i.type}:${i.tmdb_id}`) || null }));
    },

    fromOutside: (listId) => !!db.prepare('SELECT 1 FROM list_items WHERE list_id = ? AND added_name IS NOT NULL LIMIT 1').get(Number(listId)),

    create(userId, body) {
      const name = listName(body?.name);
      const description = listDescription(body?.description);
      if (countLists.get(Number(userId)).n >= MAX_LISTS) throw httpError(409, t('You can create at most {MAX_LISTS} lists', { MAX_LISTS }));
      assertFree(userId, name);
      const now = Date.now();
      const r = db
        .prepare('INSERT INTO lists(user_id, name, description, created_at, updated_at) VALUES(?, ?, ?, ?, ?)')
        .run(Number(userId), name, description, now, now);
      return this.get(userId, Number(r.lastInsertRowid));
    },

    update(userId, id, body) {
      const cur = owned(userId, id);
      const name = body?.name !== undefined ? listName(body.name) : cur.name;
      const description = body?.description !== undefined ? listDescription(body.description) : cur.description;
      assertFree(userId, name, cur.id);
      db.prepare('UPDATE lists SET name = ?, description = ?, updated_at = ? WHERE id = ?').run(name, description, Date.now(), cur.id);
      return this.get(userId, cur.id);
    },

    remove(userId, id) {
      owned(userId, id);
      db.prepare('DELETE FROM lists WHERE id = ?').run(Number(id)); // titles and shares go with it, the titles themselves stay
    },

    // Title in or out of a list (owner or add together). A title we do not know yet is fetched first, so that it is in the list with a
    // poster.
    async setItem(userId, id, type, tmdbId, on) {
      const { l, role } = access(userId, id);
      if (role === 'view') throw httpError(403, t('You may only view this list'));
      if (on === false) {
        db.prepare('DELETE FROM list_items WHERE list_id = ? AND type = ? AND tmdb_id = ?').run(l.id, type, tmdbId);
      } else if (!hasItem.get(l.id, type, tmdbId)) {
        if (countItems.get(l.id).n >= MAX_ITEMS) throw httpError(409, t('A list can hold at most {MAX_ITEMS} titles', { MAX_ITEMS }));
        await tmdb.ensureTitle(type, tmdbId);
        // During the fetch the access may have been withdrawn: check again right before writing.
        const again = access(userId, id);
        if (again.role === 'view') throw httpError(403, t('You may only view this list'));
        db.prepare('INSERT OR IGNORE INTO list_items(list_id, type, tmdb_id, added_at, added_by) VALUES(?, ?, ?, ?, ?)').run(l.id, type, tmdbId, Date.now(), Number(userId));
      }
      touch.run(Date.now(), l.id);
      return this.get(userId, l.id);
    },

    // Record sharing (owner only): the whole list of people in one go. { user_id, can_edit }; whoever is missing loses access.
    setShares(userId, id, shares) {
      const l = owned(userId, id);
      if (!Array.isArray(shares)) throw httpError(400, t('Give a list of people'));
      if (shares.length > MAX_SHARES) throw httpError(400, t('You can share a list with at most {MAX_SHARES} people', { MAX_SHARES }));
      const wanted = new Map();
      for (const s of shares) {
        const uid = Number(s?.user_id);
        if (!Number.isInteger(uid) || uid <= 0) throw httpError(400, t('Unknown user'));
        if (uid === l.user_id) continue; // sharing with yourself makes no sense
        const u = userRow.get(uid);
        if (!u || u.disabled) throw httpError(400, t('This user does not exist (any more) or is disabled'));
        wanted.set(uid, s.can_edit === true || s.can_edit === 1 ? 1 : 0);
      }
      const now = Date.now();
      db.exec('BEGIN');
      try {
        for (const cur of sharesOf.all(l.id)) if (!wanted.has(Number(cur.user_id))) db.prepare('DELETE FROM list_shares WHERE list_id = ? AND user_id = ?').run(l.id, cur.user_id);
        const up = db.prepare(
          'INSERT INTO list_shares(list_id, user_id, can_edit, created_at) VALUES(?, ?, ?, ?) ON CONFLICT(list_id, user_id) DO UPDATE SET can_edit = excluded.can_edit',
        );
        for (const [uid, edit] of wanted) up.run(l.id, uid, edit, now);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      return this.get(userId, l.id);
    },

    // Let go of a list that has been shared with you. The owner cannot do that (they delete the list).
    leave(userId, id) {
      const { l, role } = access(userId, id);
      if (role === 'owner') throw httpError(409, t('This is your own list. Delete it, or stop sharing.'));
      db.prepare('DELETE FROM list_shares WHERE list_id = ? AND user_id = ?').run(l.id, Number(userId));
    },

    // For the export: the own lists, with whom they share.
    exportAll(userId) {
      return db
        .prepare('SELECT id, name, description, created_at FROM lists WHERE user_id = ? ORDER BY name COLLATE NOCASE')
        .all(Number(userId))
        .map((l) => ({
          name: l.name,
          description: l.description,
          created_at: new Date(l.created_at).toISOString(),
          shared_with: sharesOf.all(l.id).map((s) => ({ name: s.name, can_edit: !!s.can_edit })),
          items: db
            .prepare(
              `SELECT i.type, i.tmdb_id, t.title, t.year, strftime('%Y-%m-%dT%H:%M:%SZ', i.added_at / 1000, 'unixepoch') AS added_at
               FROM list_items i LEFT JOIN titles t ON t.type = i.type AND t.tmdb_id = i.tmdb_id
               WHERE i.list_id = ? ORDER BY i.added_at DESC`,
            )
            .all(l.id),
        }));
    },
  };
}
