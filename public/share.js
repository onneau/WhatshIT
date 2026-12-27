// The page of a list that someone shared with a link (/s/<secret>). Anyone with the link may look and suggest titles; the owner decides.
// No account and nothing stored on this device except the name that you typed (so that you do not have to type it again).
(() => {
  'use strict';
  const token = location.pathname.split('/')[2] || '';
  const root = document.getElementById('share');
  const api = `/api/share/${encodeURIComponent(token)}`;
  const NAME_KEY = `${i18n.slug}.sharename`;

  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
    return e;
  }
  const getJson = async (url, body) => {
    const res = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    let data = null;
    try { data = await res.json(); } catch { /* no JSON */ }
    if (!res.ok) throw new Error(data?.error || t('Something went wrong. Try again later.'));
    return data;
  };
  const store = {
    get() { try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; } },
    set(v) { try { localStorage.setItem(NAME_KEY, v); } catch { /* no storage: fine */ } },
  };

  function brand() {
    const word = el('span', { class: 'brand' }, i18n.wordmark[0], i18n.wordmark[1] ? el('b', {}, i18n.wordmark[1]) : null);
    return el('header', { class: 'sharehead' }, word);
  }

  const poster = (src) => (src
    ? el('img', { src, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' })
    : el('span', { class: 'ph2' }));

  function tile(i, action) {
    return el('li', { class: 'stile' },
      el('div', { class: 'sposter' }, poster(i.poster)),
      el('b', { class: 'stitle' }, i.title || '?'),
      el('small', {}, [i.year, i.type === 'tv' ? t('Series') : t('Movie')].filter(Boolean).join(' · ')),
      action || null);
  }

  function suggestBox(list) {
    const name = el('input', { class: 'field', id: 'who', maxlength: '40', autocomplete: 'nickname', placeholder: t('Your name (optional)'), value: store.get() });
    const q = el('input', { class: 'field', id: 'q', type: 'search', maxlength: '100', placeholder: t('Search a movie or series'), autocomplete: 'off' });
    const out = el('ul', { class: 'sgrid' });
    const msg = el('p', { class: 'note', role: 'status' });
    let timer = null;
    let seq = 0;

    async function suggest(item, btn) {
      btn.disabled = true;
      msg.textContent = '';
      try {
        const r = await getJson(`${api}/suggest`, { type: item.type, tmdb_id: item.tmdb_id, who: name.value.trim() });
        store.set(name.value.trim());
        btn.textContent = r.status === 'already' ? t('Already in the list') : r.status === 'waiting' ? t('Already suggested') : t('Suggested');
        msg.textContent = r.status === 'sent' ? t('Thanks! {by} will look at it.', { by: list.by }) : '';
      } catch (e) {
        btn.disabled = false;
        msg.textContent = e.message;
      }
    }
    async function run() {
      const text = q.value.trim();
      const mine = ++seq;
      if (text.length < 2) { out.replaceChildren(); return; }
      try {
        const r = await getJson(`${api}/search?q=${encodeURIComponent(text)}`);
        if (mine !== seq) return;
        out.replaceChildren(...r.results.map((x) => {
          const btn = el('button', { class: 'btn small', type: 'button', disabled: x.in_list }, x.in_list ? t('Already in the list') : t('Suggest'));
          btn.addEventListener('click', () => suggest(x, btn));
          return tile(x, btn);
        }));
        if (!r.results.length) out.replaceChildren(el('li', { class: 'note' }, t('Nothing found.')));
      } catch (e) {
        msg.textContent = e.message;
      }
    }
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 350); });
    return el('section', { class: 'sharebox2' },
      el('h2', {}, t('Suggest a title')),
      el('p', { class: 'note' }, t('{by} decides whether it goes in the list.', { by: list.by })),
      el('label', { class: 'lbl', for: 'who' }, t('Your name'), name),
      el('label', { class: 'lbl', for: 'q' }, t('Search'), q),
      msg, out);
  }

  function ownApp() {
    const copy = el('button', { class: 'btn small', type: 'button' }, t('Copy link'));
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        copy.textContent = t('Copied');
      } catch {
        const field = copy.parentElement.querySelector('input');
        field.select();
        copy.textContent = t('Select and copy the link');
      }
    });
    return el('section', { class: 'sharebox2' },
      el('h2', {}, t('Do you have {app} yourself?', { app: i18n.app })),
      el('p', { class: 'note' }, t('Then add this list to your own app: copy the link and choose Lists, Add a list from a link. You decide yourself which changes you take over.')),
      el('div', { class: 'linkrow' }, el('input', { class: 'field', readonly: true, value: location.href, 'aria-label': t('Link') }), copy));
  }

  async function main() {
    try {
      const list = await getJson(api);
      document.title = `${list.name} · ${i18n.app}`;
      root.replaceChildren(
        brand(),
        el('p', { class: 'sharefrom' }, t('{by} shares a list with you', { by: list.by })),
        el('h1', { class: 'h' }, list.name),
        list.description ? el('p', { class: 'ldescfull' }, list.description) : null,
        el('p', { class: 'note' }, tn(list.count, '{n} title', '{n} titles')),
        list.items.length ? el('ul', { class: 'sgrid' }, list.items.map((i) => tile(i))) : el('p', { class: 'note' }, t('This list is still empty')),
        list.can_suggest ? suggestBox(list) : null,
        ownApp());
    } catch (e) {
      root.replaceChildren(brand(), el('h1', { class: 'h' }, t('This link does not work')), el('p', { class: 'note' }, e.message));
    }
  }
  main();
})();
