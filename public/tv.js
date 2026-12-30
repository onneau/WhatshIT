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
  const calm = (() => {
    try { return !window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return true; }
  })();
  function focusOn(el) {
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: calm ? 'smooth' : 'auto' });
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
  // the header down to the current tab. Personal and Settings have a second row of tabs (the sections) under the main tabs: that is a zone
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
      scored.push({ el, score: gap + off * 3 + tie * 0.05 });
    }
    scored.sort((a, b) => a.score - b.score);
    for (let i = 0; i < scored.length && i < 12; i++) if (usable(scored[i].el)) return scored[i].el;
    return null;
  }

  function move(dir) {
    const root = scope();
    const cur = document.activeElement;
    // If the focus is already on something usable, we only look at the candidates in that direction and check at most a few thoroughly.
    // Going through everything with getComputedStyle took noticeable time on a TV, certainly with an arrow key held down.
    const known = cur && cur !== document.body && root.contains(cur) && cur.matches(SELECTOR) && usable(cur);
    if (!known) {
      const list = Array.from(root.querySelectorAll(SELECTOR)).filter(usable);
      if (!list.length) return false;
      focusOn(firstTarget(root, list));
      return true;
    }
    // The sync panel has its buttons at the top and the bottom, with the results in between: first scroll through those.
    const panel = $('#syncpanel');
    if (panel && root !== document.body && panel.contains(cur) && (dir === 'up' || dir === 'down')) {
      const left = dir === 'down' ? panel.scrollHeight - panel.clientHeight - panel.scrollTop : panel.scrollTop;
      if (left > 4) {
        panel.scrollBy({ top: (dir === 'down' ? 1 : -1) * Math.round(panel.clientHeight * 0.5), behavior: calm ? 'smooth' : 'auto' });
        return true;
      }
    }
    const list = Array.from(root.querySelectorAll(SELECTOR));
    let target;
    if (root !== document.body) {
      target = best(list, cur, dir); // in the detail panel or the sync menu everything is one zone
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
      box?.scrollBy?.({ top: (dir === 'down' ? 1 : -1) * Math.round(box.clientHeight * 0.5), behavior: calm ? 'smooth' : 'auto' });
    }
    if (target && usable(target)) {
      const from = cur ? zoneOf(cur) : null;
      focusOn(target);
      // Whoever goes to the sections (second row of tabs) sees the main tabs slide out of view: the page scrolls until the row with the
      // sections is at the top. Going back up (to the tabs) scrolls them back into view by itself.
      if (root === document.body && zoneOf(target) === 'sub' && (from === 'tabs' || from === 'head')) {
        $('#subtabs')?.scrollIntoView?.({ block: 'start', inline: 'nearest', behavior: calm ? 'smooth' : 'auto' });
      }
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
  // The menu has opened and OK is still down. A remote control keeps repeating the key all that time; without this the first repeat would
  // press the first option of the menu (Watched), and the menu would be gone again before you have seen it.
  let held = 0; // the time of the last repeat, 0 = not held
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
      if (move(dir)) e.preventDefault();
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
    if (held) {
      if (e.repeat || Date.now() - held < 250) {
        held = e.repeat ? Date.now() : held;
        e.preventDefault();
        return;
      }
      held = 0; // the release never reached us: this is a new press
    }
    if (!cur || cur === document.body) return;

    // OK on a card: pressing briefly opens the title (on release), holding it down opens the menu for quick processing.
    if (onCard(cur)) {
      e.preventDefault();
      if (e.repeat) return;
      cancelHold();
      if ($('#selbar')) return void cur.click(); // choosing several titles: OK puts a tick on the card or takes it off
      const el = cur;
      hold = { el, fired: false, timer: setTimeout(() => { hold.fired = true; held = Date.now(); openMenuOn(el); }, HOLD_MS) };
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
    // Checkboxes respond by themselves only to the space bar, and own parts with tabindex do not respond to OK.
    const plain = cur.tagName === 'INPUT' && (cur.type === 'checkbox' || cur.type === 'radio');
    if (plain || !NATIVE.has(cur.tagName)) {
      e.preventDefault();
      cur.click();
    }
  }, true);

  document.addEventListener('keyup', (e) => {
    if (!isSelect(e)) return;
    held = 0;
    if (!hold) return;
    const done = hold;
    cancelHold();
    e.preventDefault();
    // If the menu has already opened, this is only the release. Otherwise it was an ordinary press of OK.
    if (!done.fired && done.el.isConnected) done.el.click();
  }, true);
  // Another key or another window while holding down breaks it off, so that nothing stays stuck.
  window.addEventListener('blur', cancelHold);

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
