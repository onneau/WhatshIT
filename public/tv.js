/*
 * The app on the TV (Android TV).
 *
 * A TV has no mouse and no touch screen: you operate everything with the arrows, the OK button and Back of the remote control. This file
 * does three things for that:
 *   1. it recognises the TV (the Android app says so through window.WhatshITApp.isTv(); in an ordinary browser you can
 *      test it with ?tv=1 after the address, and turn it off again with ?tv=0) and then puts class "tv" on <html>, after which
 *      style.css draws everything bigger and with a clear focus border;
 *   2. it lets the arrow keys jump to the nearest button, card or field in that direction;
 *   3. it gives the Android app a way to let Back close something first (window.whatshitBack).
 * Without TV mode nothing changes, except that last item.
 */
(function () {
  const SLUG = (window.i18n && window.i18n.slug) || 'app'; // storage keys follow the name of the app
  'use strict';

  const $ = (sel) => document.querySelector(sel);

  // Back button of the Android app: first closes whatever is open (detail panel or sync menu). true = something was closed.
  window.whatshitBack = function () {
    const drawer = $('#drawer');
    const panel = $('#syncpanel');
    const open = (drawer && drawer.classList.contains('on')) || (panel && !panel.hidden) || $('#qmenu') || $('#dlg') || $('#selbar');
    if (!open) return false;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return true;
  };

  /* ------------------------------ TV mode on or off ------------------------------ */

  const app = (() => {
    try { return window.WhatshITApp || null; } catch { return null; }
  })();

  let tv = false;
  try {
    tv = !!(app && typeof app.isTv === 'function' && app.isTv());
  } catch { /* no bridge: then ?tv below decides */ }
  try {
    const q = new URLSearchParams(location.search).get('tv');
    if (q === '1') localStorage.setItem(`${SLUG}.tv`, '1');
    else if (q === '0') localStorage.removeItem(`${SLUG}.tv`);
    if (!tv) tv = localStorage.getItem(`${SLUG}.tv`) === '1';
  } catch { /* no storage: only the app can then still turn TV mode on */ }
  if (!tv) return;

  document.documentElement.classList.add('tv');

  /* ------------------------------ arrows: to the nearest ------------------------------ */

  const SELECTOR = 'a[href], button, input, select, textarea, summary, [tabindex]';
  const DIRS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
  const KEYCODE_DIRS = { 38: 'up', 40: 'down', 37: 'left', 39: 'right' };
  const NATIVE = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY']);
  const NO_TEXT = new Set(['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'file', 'color', 'image', 'hidden']);

  const isText = (el) => el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !NO_TEXT.has(el.type));

  /* ------------------------------ input fields: OK first ------------------------------ */

  // An input field that gets the focus while you walk through a page with the arrows opens the on-screen keyboard right away on a TV and
  // holds on to the arrows. That is why every text field is "locked" (readonly) as soon as it has focus: you simply walk past it. Only
  // after OK does the lock come off and the keyboard appear. If you leave the field, the lock goes back on and the keyboard disappears.
  const keyboard = (what) => {
    try {
      if (app && typeof app[what] === 'function') app[what]();
    } catch { /* no keyboard to show or hide */ }
  };
  function lock(el) {
    if (el.dataset.kb === '1' || el.dataset.tvlock) return;
    el.dataset.tvlock = el.readOnly ? 'own' : '1'; // 'own': the field was readonly itself already, that stays so
    el.readOnly = true;
  }
  function unlock(el) {
    if (el.dataset.tvlock === '1') el.readOnly = false;
    delete el.dataset.tvlock;
    el.dataset.kb = '1';
  }
  const lockable = (el) => !!el && !!el.dataset && isText(el);
  document.addEventListener('focusin', (e) => {
    if (lockable(e.target)) lock(e.target);
  }, true);

  // Inside a collapsed part (<details>), of which only the heading can be reached. A browser still gives what is in it a place on the page,
  // but it cannot get the focus: an arrow that chose it did nothing, and the focus seemed to be stuck.
  function folded(el) {
    for (let d = el.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])')) {
      if (!(el.tagName === 'SUMMARY' && el.parentElement === d)) return true;
    }
    return false;
  }

  function usable(el) {
    if (el.disabled || el.tabIndex < 0) return false;
    if (el.tagName === 'INPUT' && el.type === 'hidden') return false;
    if (el.closest('[inert], [hidden]')) return false;
    if (folded(el)) return false;
    if (!el.getClientRects().length) return false;
    return getComputedStyle(el).visibility !== 'hidden';
  }

  // If the detail panel is open, the focus stays in it. If the sync menu is open and the focus is in it (or on the Sync button), the arrows
  // stay there too: otherwise you lose the "Sync now" button behind the tabs. Otherwise the whole page is the playing field.
  function scope() {
    const menu = $('#qmenu') || $('#dlg'); // the long-press menu and the yes/no question (app.js) keep the focus to themselves
    if (menu) return menu;
    const drawer = $('#drawer');
    if (drawer && drawer.classList.contains('on')) return drawer;
    const panel = $('#syncpanel');
    const wrap = panel && !panel.hidden ? panel.closest('.syncwrap') : null;
    if (wrap && wrap.contains(document.activeElement)) return wrap;
    return document.body;
  }

  // Distance between two line segments; 0 if they overlap.
  const apart = (a1, a2, b1, b2) => Math.max(0, Math.max(a1, b1) - Math.min(a2, b2));

  // Scrolls as little as needed and smoothly (the space above and below comes from scroll-margin in style.css). Putting it in the middle of
  // the screen at every step gave big, jerky jumps. Whoever has set "reduced motion" simply gets a direct jump.
  const smooth = (() => {
    try { return !window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return true; }
  })();
  // With an arrow held down the next step comes before a smooth movement is finished. Starting a new one every time makes the picture
  // stutter, so then the page goes straight to its place, and there is at most one step per picture that the TV can draw.
  let hurry = false;
  let lastStep = 0;
  let drawing = false;
  function mayStep() {
    const t = Date.now();
    hurry = t - lastStep < 250;
    if (drawing && hurry) return false;
    lastStep = t;
    drawing = true;
    requestAnimationFrame(() => { drawing = false; });
    return true;
  }
  // In a grid of posters the card above or below is a few places further on: no need to measure the whole page for that.
  function inGrid(cur, dir) {
    const cell = cur.closest('.grid > *');
    if (!cell || (dir !== 'up' && dir !== 'down')) return null;
    const r = cell.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    let row = null; // the top of the next row
    let hit = null;
    for (let el = cell, n = 0; n < 40; n++) {
      el = dir === 'up' ? el.previousElementSibling : el.nextElementSibling;
      if (!el) break;
      const q = el.getBoundingClientRect();
      if (!q.width || Math.abs(q.top - r.top) < 4) continue;
      row ??= q.top;
      if (Math.abs(q.top - row) > 4) break;
      const off = Math.abs(q.left + q.width / 2 - cx);
      if (!hit || off < hit.off) hit = { el, off };
    }
    const target = hit && (hit.el.matches('button.card') ? hit.el : hit.el.querySelector('button.card'));
    return target && usable(target) ? target : null;
  }

  // A page with sections (Watchlist, Settings): the main tabs only come back when you go to them yourself. The room above the focus would
  // otherwise bring them back as soon as you go to another section or to the first row. Tries the end position first (nothing of that is
  // drawn), corrects it if the main tabs would be in view, and only then moves there.
  function keepTabsAway(el) {
    const sub = $('#subtabs');
    const tabs = $('.tabs');
    if (!sub || sub.hidden || !tabs?.getBoundingClientRect || typeof window.scrollTo !== 'function') return false;
    const zone = zoneOf(el);
    if ((zone !== 'sub' && zone !== 'body') || !$('#content')?.contains(el) && zone === 'body') return false;
    const from = window.scrollY;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    if (zone === 'sub' || tabs.getBoundingClientRect().bottom > 1) sub.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
    const to = window.scrollY;
    if (Math.abs(to - from) < 1 || !smooth || hurry) return true;
    window.scrollTo({ top: from, behavior: 'instant' });
    window.scrollTo({ top: to, behavior: 'smooth' });
    return true;
  }
  function focusOn(el) {
    el.focus({ preventScroll: true });
    if (keepTabsAway(el)) return;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: smooth && !hurry ? 'smooth' : 'auto' });
  }

  // The page can be drawn again while you are away (watching in Kodi, answering a question), and then the part that had the focus is gone.
  // The next arrow should go on from there, not from the top. That is why we remember where on the screen the focus was.
  let spot = null; // { root, x, y }
  const rootName = (el) => (el.closest('#drawer') ? 'drawer' : el.closest('#qmenu, #dlg') ? null : 'page');
  function noteSpot(el) {
    if (!el || el === document.body || !el.isConnected || !el.getBoundingClientRect) return;
    const root = rootName(el);
    const r = el.getBoundingClientRect();
    if (root && (r.width || r.height)) spot = { root, x: r.left, y: r.top };
  }
  // A moment later the smooth movement is over and the place is right.
  document.addEventListener('focusin', (e) => { setTimeout(() => { if (document.activeElement === e.target) noteSpot(e.target); }, 450); }, true);
  function nearSpot(root, list) {
    const name = root === document.body ? 'page' : root.id;
    const seen = list.map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ r }) => r.bottom > 0 && r.top < window.innerHeight);
    if (spot?.root === name) {
      const far = ({ r }) => Math.abs(r.top - spot.y) * 2 + Math.abs(r.left - spot.x);
      return seen.sort((a, b) => far(a) - far(b))[0]?.el || null;
    }
    // Never been here, but the panel is not at the top: start with what you see.
    return name === 'drawer' && root.scrollTop > 50 ? seen[0]?.el || null : null;
  }

  // Where the focus goes first, if nothing has focus yet: in the detail panel the close button, otherwise the first card that is in view,
  // and otherwise the current tab.
  function firstTarget(root, list) {
    if (root !== document.body) return list.find((el) => el.classList.contains('dclose')) || list[0];
    const content = $('#content');
    const inView = (el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < window.innerHeight;
    };
    const mine = content ? list.filter((el) => content.contains(el)) : [];
    return mine.find(inView) || mine[0] || list.find((el) => el.matches('.tabs a[aria-current="page"]')) || list[0];
  }

  // The page has three zones: the header (search, Me, Sync), the tabs and the content. The tab bar stays at the top while scrolling, so for
  // "nearest" it always seems close by: whoever presses up in a long page and is some way from the previous part ended up on a tab instead
  // of on the previous part. That is why an arrow first stays within its own zone. Only when nothing lies in that direction any more does
  // the focus go to the next zone: from the content up to the current tab, from the tabs up to the header and down to the content, and from
  // the header down to the current tab. Watchlist and Settings have a second row of tabs (the sections) under the main tabs: that is a zone
  // of its own, between the tabs and the content. Whoever enters a row from outside lands on the chosen tab of that row.
  // The bar for choosing several titles (app.js) stays at the bottom of the screen and is a zone too: Back goes there, up leaves it.
  const zoneOf = (el) => (el.closest('#selbar') ? 'bar' : el.closest('.tabs') ? 'tabs' : el.closest('#subtabs') ? 'sub' : el.closest('.top') ? 'head' : 'body');
  const NEXT_ZONE = { bar: { up: 'body' }, body: { up: 'sub', down: 'bar' }, sub: { up: 'tabs', down: 'body' }, tabs: { up: 'head', down: 'sub' }, head: { down: 'tabs' } };
  const currentTab = () => $('.tabs a[aria-current="page"]') || $('.tabs a');
  const currentSub = () => $('#subtabs a[aria-current="page"]') || $('#subtabs a');

  // The best target in a direction (or null): the nearest, preferably straight ahead rather than diagonal.
  function best(list, cur, dir) {
    const r = cur.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const scored = [];
    for (const el of list) {
      if (el === cur || el.disabled || el.tabIndex < 0) continue;
      const q = el.getBoundingClientRect();
      if (!q.width && !q.height) continue; // not in view (hidden or collapsed)
      const qx = q.left + q.width / 2;
      const qy = q.top + q.height / 2;
      let gap;
      let off;
      let tie;
      if (dir === 'right' || dir === 'left') {
        if (dir === 'right' ? qx <= cx : qx >= cx) continue;
        gap = Math.max(0, dir === 'right' ? q.left - r.right : r.left - q.right);
        off = apart(r.top, r.bottom, q.top, q.bottom);
        tie = Math.abs(qy - cy);
      } else {
        if (dir === 'down' ? qy <= cy : qy >= cy) continue;
        gap = Math.max(0, dir === 'down' ? q.top - r.bottom : r.top - q.bottom);
        off = apart(r.left, r.right, q.left, q.right);
        tie = Math.abs(qx - cx);
      }
      // Preferably straight ahead rather than diagonal: what lies beside the line counts three times as heavily.
      scored.push({ el, off, score: gap + off * 3 + tie * 0.05 });
    }
    scored.sort((a, b) => a.score - b.score);
    // Left and right stay on the same row, also if something above or below is closer by (a poster just under the Filter button). Only in the
    // detail panel, where up and down pass by what is on the right alone (nextRow), they can also go diagonally if the row has nothing more.
    if (dir === 'left' || dir === 'right') {
      const row = scored.filter((x) => x.off === 0);
      const hit = row.slice(0, 12).find((x) => usable(x.el));
      if (hit || scope() === document.body) return hit?.el || null;
    }
    for (let i = 0; i < scored.length && i < 12; i++) if (usable(scored[i].el)) return scored[i].el;
    return null;
  }

  // Up and down in the detail panel: always the next row, and there the part on the left. "Nearest" made the focus swing from left to right on
  // the way down, because a wide button, a row of actors and a row of small buttons each have their middle somewhere else. A row with only
  // something on the right (All options, Show all, Close) is a stop of its own, just as long as it lies before the next row on the left.
  // Within one block of several rows (episodes) you stay in your own column.
  function nextRow(list, cur, dir) {
    const r = cur.getBoundingClientRect();
    const down2 = dir === 'down';
    const rows = [];
    for (const el of list) {
      if (el === cur || el.disabled || el.tabIndex < 0) continue;
      const q = el.getBoundingClientRect();
      if (!q.width && !q.height) continue;
      const shared = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
      if (shared > Math.min(r.height, q.height) / 2) continue; // next to it, not above or below
      if (down2 ? q.top + q.height / 2 <= r.top + r.height / 2 : q.top + q.height / 2 >= r.top + r.height / 2) continue;
      rows.push({ el, q });
    }
    const edge = $('#drawer').getBoundingClientRect();
    const middle = edge.left + edge.width * 0.45;
    rows.sort((a, b) => (down2 ? a.q.top - b.q.top : b.q.bottom - a.q.bottom));
    // What slides sideways is judged by the row, not by where its first part is now.
    const start = (el, q) => el.closest('.castrow, .chips')?.getBoundingClientRect().left ?? q.left;
    // A row with only something on the right (All options, Show all) is a stop of its own, otherwise it cannot be reached with up and down.
    const first = rows.find((x) => start(x.el, x.q) < middle && usable(x.el)) || null;
    const side = rows.find((x) => start(x.el, x.q) >= middle && usable(x.el) && (!first || (down2 ? x.q.top < first.q.top : x.q.bottom > first.q.bottom)));
    if (side) return side.el;
    if (!first) return null;
    const x = r.left + r.width / 2;
    const off = ({ el, q }) => (el.parentElement === cur.parentElement ? Math.max(0, q.left - x, x - q.right) : q.left);
    // A row that slides sideways (actors, posters) starts with what is in view.
    const box = (el) => el.closest('.castrow, .chips')?.getBoundingClientRect();
    const seen = ({ el, q }) => { const b = box(el); return !b || (q.left + q.width / 2 >= b.left && q.left + q.width / 2 <= b.right); };
    const mine = rows.filter(({ el, q }) => el === first.el || (Math.min(first.q.bottom, q.bottom) - Math.max(first.q.top, q.top) > Math.min(first.q.height, q.height) / 2 && usable(el)));
    const pick = (mine.some(seen) ? mine.filter(seen) : mine).sort((a, b) => off(a) - off(b) || a.q.left - b.q.left)[0];
    return pick.el;
  }

  function move(dir) {
    const root = scope();
    const cur = document.activeElement;
    // If the focus is already on something usable, we only look at the candidates in that direction and check at most a few thoroughly.
    // Going through everything with getComputedStyle took noticeable time on a TV, certainly with an arrow key held down.
    const known = cur && cur !== document.body && root.contains(cur) && cur.matches(SELECTOR) && usable(cur);
    if (known) noteSpot(cur);
    else {
      const list = Array.from(root.querySelectorAll(SELECTOR)).filter(usable);
      if (!list.length) return false;
      focusOn(nearSpot(root, list) || firstTarget(root, list));
      return true;
    }
    const near = root === document.body && cur.closest('.grid > *') ? inGrid(cur, dir) : null;
    if (near) {
      focusOn(near);
      return true;
    }
    // The sync panel has its buttons at the top and the bottom, with the results in between: first scroll through those.
    const panel = $('#syncpanel');
    if (panel && root !== document.body && panel.contains(cur) && (dir === 'up' || dir === 'down')) {
      const left = dir === 'down' ? panel.scrollHeight - panel.clientHeight - panel.scrollTop : panel.scrollTop;
      if (left > 4) {
        panel.scrollBy({ top: (dir === 'down' ? 1 : -1) * Math.round(panel.clientHeight * 0.5), behavior: smooth && !hurry ? 'smooth' : 'auto' });
        return true;
      }
    }
    // The text of the tour is a card with its own scroll: up and down read on before the buttons are chosen.
    const tourText = (dir === 'up' || dir === 'down') && cur.closest('.tour')?.querySelector('.tourbody');
    if (tourText) {
      const left = dir === 'down' ? tourText.scrollHeight - tourText.clientHeight - tourText.scrollTop : tourText.scrollTop;
      if (left > 4) {
        tourText.scrollBy({ top: (dir === 'down' ? 1 : -1) * Math.round(tourText.clientHeight * 0.7), behavior: smooth && !hurry ? 'smooth' : 'auto' });
        return true;
      }
    }
    const list = Array.from(root.querySelectorAll(SELECTOR));
    let target;
    if (root !== document.body) {
      const rows = root.id === 'drawer' && (dir === 'up' || dir === 'down');
      target = rows ? nextRow(list, cur, dir) : best(list, cur, dir); // in the detail panel or the sync menu everything is one zone
      if (rows && target) {
        // The next part is far away, with text in between: first scroll through that, so that you do not skip it.
        const q = target.getBoundingClientRect();
        const far = dir === 'down' ? q.top - root.clientHeight : -q.bottom;
        if (far > root.clientHeight * 0.4) {
          root.scrollBy({ top: (dir === 'down' ? 1 : -1) * Math.round(root.clientHeight * 0.6), behavior: smooth && !hurry ? 'smooth' : 'auto' });
          return true;
        }
      }
    } else {
      const zone = zoneOf(cur);
      target = best(list.filter((el) => zoneOf(el) === zone), cur, dir);
      if (!target) {
        let next = NEXT_ZONE[zone]?.[dir];
        if (next === 'sub' && !currentSub()) next = dir === 'up' ? 'tabs' : 'body'; // not every page has a second row
        if (next === 'tabs') target = currentTab();
        else if (next === 'sub') target = currentSub();
        else if (next) target = best(list.filter((el) => zoneOf(el) === next), cur, dir);
      }
    }
    // Nothing left to choose in that direction: then scroll, so that you can still read the text at the bottom (or the top).
    if (!target && root !== document.body && (dir === 'up' || dir === 'down')) {
      const box = root.scrollHeight > root.clientHeight ? root : root.querySelector('.qbody');
      box?.scrollBy?.({ top: (dir === 'down' ? 1 : -1) * Math.round(box.clientHeight * 0.5), behavior: smooth && !hurry ? 'smooth' : 'auto' });
    }
    if (target && usable(target)) {
      focusOn(target); // going to the sections slides the main tabs out of view, going back up to them brings them back (keepTabsAway)
    }
    return true; // even without a target we swallow the key, so that the page does not start scrolling by itself
  }

  // In a text field left and right move the cursor. Only at the end does the focus move on.
  function leavesField(el, dir) {
    if (dir === 'up' || dir === 'down') return true;
    if (el.selectionStart == null || el.selectionEnd == null) return true;
    if (el.selectionStart !== el.selectionEnd) return false;
    return dir === 'left' ? el.selectionStart === 0 : el.selectionStart === el.value.length;
  }

  const isSelect = (e) => e.key === 'Enter' || e.key === 'Select' || e.keyCode === 13 || e.keyCode === 23;

  /* ------------------------------ OK held down on a card ------------------------------ */

  const HOLD_MS = 550;
  let hold = null;
  // While OK is down, a remote control keeps repeating the key. Browsers mark that with e.repeat, but not every Android WebView does: there
  // every repeat looks like a new press. That is why we remember ourselves that OK is down. Without this the half second starts again at
  // every repeat (so the menu never comes), and once the menu is open the first repeat would press its first option (Watched).
  let down = 0; // the time of the last press or repeat of OK, 0 = released
  const REPEAT_MS = 900; // the first repeat comes after about half a second; longer without a sign means that the release was missed
  const onCard = (el) => !!el && typeof el.matches === 'function' && el.matches('button.card');
  const cancelHold = () => {
    if (hold) clearTimeout(hold.timer);
    hold = null;
  };
  // app.js listens for "contextmenu" on a card; the menu comes from there.
  const openMenuOn = (el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

  document.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const cur = document.activeElement;
    const dir = DIRS[e.key] || KEYCODE_DIRS[e.keyCode] || null;
    if (dir) {
      cancelHold();
      // Only when you are really typing (after OK) do left and right move the cursor.
      if (cur && isText(cur) && cur.dataset.kb === '1' && !leavesField(cur, dir)) return;
      if (!mayStep() || move(dir)) e.preventDefault();
      return;
    }
    // The menu key (or "…") of the remote control opens the menu for quick processing on a card.
    const isMenuKey = e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey) || e.keyCode === 82;
    if (isMenuKey && onCard(cur)) {
      e.preventDefault();
      openMenuOn(cur);
      return;
    }
    if (!isSelect(e)) return;
    const again = e.repeat || (down > 0 && Date.now() - down < REPEAT_MS);
    down = Date.now();
    if (again) return void e.preventDefault(); // one press does one thing, however long it lasts
    if (!cur || cur === document.body) return;

    // OK on a card: pressing briefly opens the title (on release), holding it down opens the menu for quick processing.
    if (onCard(cur)) {
      e.preventDefault();
      cancelHold();
      if ($('#selbar')) return void cur.click(); // choosing several titles: OK puts a tick on the card or takes it off
      const el = cur;
      hold = { el, fired: false, timer: setTimeout(() => { hold.fired = true; openMenuOn(el); }, HOLD_MS) };
      return;
    }

    // OK on a text field: first take the lock off and show the on-screen keyboard. If something has already been typed, OK does what it
    // always did (search or save).
    if (cur.tagName === 'INPUT' && isText(cur)) {
      if (cur.dataset.kb === '1' && cur.value.trim()) return;
      e.preventDefault();
      unlock(cur);
      // The field is just becoming editable: Android needs a moment to attach the keyboard to it. That is why we ask a little later, and
      // once more if the field is still active then.
      const field = cur;
      setTimeout(() => { if (document.activeElement === field && field.dataset.kb === '1') keyboard('showKeyboard'); }, 120);
      setTimeout(() => { if (document.activeElement === field && field.dataset.kb === '1') keyboard('showKeyboard'); }, 500);
      return;
    }
    // A button works when OK is released. If it opened another app when pressed, the release would end up in that app: YouTube then chose its
    // first profile by itself, and VLC could pause.
    if (cur.tagName === 'BUTTON' || cur.tagName === 'A') {
      e.preventDefault();
      cancelHold();
      hold = { el: cur, fired: false, timer: 0 };
      return;
    }
    // Checkboxes respond by themselves only to the space bar, and own parts with tabindex do not respond to OK.
    const plain = cur.tagName === 'INPUT' && (cur.type === 'checkbox' || cur.type === 'radio');
    if (plain || !NATIVE.has(cur.tagName)) {
      e.preventDefault();
      cur.click();
    }
  }, true);

  document.addEventListener('keyup', (e) => {
    if (!isSelect(e)) return;
    down = 0;
    if (!hold) return;
    const done = hold;
    cancelHold();
    e.preventDefault();
    // If the menu has already opened, this is only the release. Otherwise it was an ordinary press of OK.
    if (!done.fired && done.el.isConnected) done.el.click();
  }, true);
  // Another key or another window while holding down breaks it off, so that nothing stays stuck.
  window.addEventListener('blur', () => { down = 0; cancelHold(); });

  /* ------------------------------ tabs: always side by side ------------------------------ */

  // Eight tabs do not always fit in the width of a TV screen. A bar that then slides sideways leaves the first tab half out of view. That
  // is why we try from large to small (font size and space around the name) until everything fits; if it still does not fit, it keeps
  // sliding, but the current tab is fully in view.
  const FITS = [[15, 14], [14, 12], [14, 10], [13, 9], [12.5, 8], [12, 7], [11.5, 6]];
  const SUB_FITS = [[14, 14], [13.5, 11], [13, 9], [12.5, 8], [12, 7], [11.5, 6]];
  // Fits one bar: tries from large to small until everything is side by side. If it still does not fit, it keeps sliding and the chosen tab
  // is in view.
  function fitBar(scroller, fits, fsVar, padVar, current) {
    if (!scroller || !scroller.clientWidth) return;
    const root = document.documentElement;
    for (const [size, pad] of fits) {
      root.style.setProperty(fsVar, `${size}px`);
      root.style.setProperty(padVar, `${pad}px`);
      if (scroller.scrollWidth <= scroller.clientWidth + 1) break;
    }
    if (scroller.scrollWidth > scroller.clientWidth + 1) current()?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'auto' });
    else scroller.scrollLeft = 0;
  }
  function fitTabs() {
    fitBar($('.tabs'), FITS, '--tabfs', '--tabpad', currentTab);
    fitBar($('#subtabs'), SUB_FITS, '--subfs', '--subpad', currentSub);
  }
  const refit = () => requestAnimationFrame(fitTabs);
  try {
    window.addEventListener('resize', refit);
    window.addEventListener('hashchange', refit);
    window.addEventListener('load', refit);
    document.fonts?.ready.then(refit); // other letters are wider or narrower: fit again
    for (const bar of [$('.tabs'), $('#subtabs')]) {
      if (bar) new MutationObserver(refit).observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'aria-current'] });
    }
  } catch { /* without these aids the first pass suffices */ }
  refit();

  document.addEventListener('focusout', (e) => {
    const el = e.target;
    if (!lockable(el)) return;
    if (el.dataset.kb === '1') {
      delete el.dataset.kb;
      keyboard('hideKeyboard');
    }
    lock(el);
  });
})();
