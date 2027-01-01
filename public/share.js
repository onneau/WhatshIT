// The page of a list that someone shared with you (/s/<secret>). With an invitation you first enter the code you received; until then this
// page knows nothing about the list. After that you see it, add titles under the name of your invitation and mark what you watched. With a
// link without a code (only at the owner's home) you look and suggest, and the owner decides.
// Nobody types a name here: an invitation already has one. Nothing is stored on this device except a cookie that says that it is known.
(() => {
  'use strict';
  const token = location.pathname.split('/')[2] || '';
  const root = document.getElementById('share');
  const api = `/api/share/${encodeURIComponent(token)}`;

  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const k of kids.flat(2)) if (k != null && k !== false) e.append(k);
    return e;
  }
  const getJson = async (url, body) => {
    const res = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    let data = null;
    try { data = await res.json(); } catch { /* no JSON */ }
    if (!res.ok) throw Object.assign(new Error(data?.error || t('Something went wrong. Try again later.')), { needCode: !!data?.needCode });
    return data;
  };

  function brand() {
    const word = el('span', { class: 'brand' }, i18n.wordmark[0], i18n.wordmark[1] ? el('b', {}, i18n.wordmark[1]) : null);
    return el('header', { class: 'sharehead' }, word);
  }

  const poster = (src) => (src
    ? el('img', { src, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' })
    : el('span', { class: 'ph2' }));

  const code2 = (s, e) => `S${String(s).padStart(2, '0')}E${String(e || 1).padStart(2, '0')}`;

  /* ---- a box over the page ---- */

  // Back, Escape and a tap beside it close it again, and you are where you were.
  function openBox(label, body, cls = '') {
    const box = el('dialog', { class: `sinfobox ${cls}`.trim(), 'aria-label': label },
      el('div', { class: 'iclose' }, el('button', { class: 'dclose', type: 'button', 'aria-label': t('Close'), onclick: () => box.close() }, '✕')), body);
    const back = () => box.close();
    history.pushState({ info: true }, '');
    window.addEventListener('popstate', back);
    box.addEventListener('click', (e) => { if (e.target === box) box.close(); });
    box.addEventListener('close', () => {
      window.removeEventListener('popstate', back);
      if (history.state?.info) history.back();
      box.remove();
    });
    document.body.append(box);
    box.showModal();
    return box;
  }

  // Thanks for a title, and the question whether that was it. more = on to the next one, done = finished.
  function thankBox(title, text, { more, done }) {
    const pick = (fn) => () => { box.close(); fn(); };
    const next = el('button', { class: 'btn primary', type: 'button', onclick: pick(more) }, t('Another title'));
    const box = openBox(title, el('div', { class: 'ibody' },
      el('div', { class: 'big', 'aria-hidden': 'true' }, '🍿'),
      el('h2', { class: 'h' }, title),
      el('p', {}, text),
      el('p', { class: 'ask' }, t('Was that it, or do you have another suggestion?')),
      el('div', { class: 'uact' }, next, el('button', { class: 'btn', type: 'button', onclick: pick(done) }, t('That was it')))), 'thanks');
    next.focus();
  }

  /* ---- about a title ---- */

  function openInfo(i) {
    const body = el('div', { class: 'ibody' }, el('h2', { class: 'h' }, i.title || '?'), el('p', { class: 'note', role: 'status' }, t('Loading…')));
    openBox(i.title || '?', body);
    getJson(`${api}/info?type=${i.type}&tmdb_id=${i.tmdb_id}`).then((d) => {
      const hours = Math.floor((d.runtime || 0) / 60);
      const facts = [
        d.year, d.type === 'movie' && d.runtime ? (hours ? t('{h} h {m} min', { h: hours, m: d.runtime % 60 }) : t('{m} min', { m: d.runtime })) : null,
        d.seasons ? tn(d.seasons, '{n} season', '{n} seasons') : null, d.rating ? `TMDB ${fmtNum(d.rating)}` : null,
      ].filter(Boolean);
      body.replaceChildren(...[
        d.backdrop ? el('div', { class: 'iback' }, poster(d.backdrop)) : null,
        el('div', { class: 'ihead' }, el('div', { class: 'sposter' }, poster(d.poster)), el('div', {}, el('h2', { class: 'h' }, d.title), el('p', { class: 'note' }, facts.join(' · ')), el('p', {}, d.genres.join(', ')))),
        d.tagline ? el('p', { class: 'tagline' }, d.tagline) : null,
        el('p', { class: d.overview ? 'overview' : 'note' }, d.overview || t('No description available.')),
        d.overview && d.overview_lang === 'en' ? el('p', { class: 'note' }, t('This is the English description: there is none in your language.')) : null,
        d.stream.length ? el('p', { class: 'note' }, el('b', {}, t('Streaming ({region}): ', { region: d.region })), d.stream.join(', ')) : null,
        d.trailer ? el('a', { class: 'btn small', href: d.trailer, target: '_blank', rel: 'noopener noreferrer' }, 'Trailer') : null,
        d.cast.length ? el('div', { class: 'castrow' }, d.cast.map((c) => el('div', { class: 'cm' }, c.photo ? el('img', { class: 'cphoto', src: c.photo, alt: '', loading: 'lazy' }) : el('span', { class: 'cphoto ph' }, c.name.slice(0, 1)), el('b', {}, c.name), c.character ? el('small', {}, c.character) : null))) : null,
        el('p', { class: 'note' }, t('Information from TMDB, streaming services from JustWatch.')),
      ].filter(Boolean));
    }).catch((e) => { body.lastElementChild.textContent = e.message; });
  }

  function tile(i, ...more) {
    return el('li', { class: 'stile' },
      el('button', { class: 'sopen', type: 'button', 'aria-label': t('About {title}', { title: i.title || '?' }), onclick: () => openInfo(i) }, el('span', { class: 'sposter' }, poster(i.poster))),
      el('b', { class: 'stitle' }, i.title || '?'),
      el('small', {}, [i.year, i.type === 'tv' ? t('TV show') : t('Movie')].filter(Boolean).join(' · ')),
      more);
  }

  /* ---- the code ---- */

  function codePage(message) {
    const input = el('input', { class: 'field', id: 'code', maxlength: '20', placeholder: 'XXXX-XXXX', autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': t('Code') });
    const err = el('p', { class: 'formerr', role: 'alert' }, message || '');
    const go = el('button', { class: 'btn primary', type: 'submit' }, t('Open the list'));
    const form = el('form', { class: 'codeform', novalidate: true },
      el('div', { class: 'big', 'aria-hidden': 'true' }, '🍿'),
      el('h1', { class: 'h' }, t('You are invited!')),
      el('p', { class: 'note' }, t('Enter the code you received. It works once; after that this device is remembered.')),
      input, err, go);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      go.disabled = true;
      try {
        await getJson(`${api}/code`, { code: input.value });
        await main(true);
      } catch (x) {
        err.textContent = x.message;
        go.disabled = false;
        input.select();
      }
    });
    root.replaceChildren(brand(), form);
    input.focus();
  }

  /* ---- the list ---- */

  // The buttons under a title for someone who was invited: watched or not, and taking out what you added yourself.
  function ownTile(i, reload) {
    const msg = el('small', { class: 'formerr' });
    const send = async (btn, path, body) => {
      btn.disabled = true;
      msg.textContent = '';
      try {
        await getJson(`${api}/${path}`, { type: i.type, tmdb_id: i.tmdb_id, ...body });
        await reload();
      } catch (e) {
        msg.textContent = e.message;
        btn.disabled = false;
      }
    };
    const all = i.seen_by.filter((w) => w.status === 'seen').map((w) => w.name);
    const part = i.seen_by.filter((w) => w.status !== 'seen').map((w) => (w.season ? `${w.name}: ${code2(w.season, w.episode)}` : w.name));
    const watched = [all.length ? t('Watched by {names}', { names: all.join(', ') }) : null, ...part].filter(Boolean).join(' · ');
    const seen = el('button', { class: 'btn small', type: 'button', 'aria-pressed': String(i.seen), onclick: () => send(seen, 'seen', { watched: !i.seen }) }, i.seen ? t('✓ Watched') : t('Watched?'));
    const out = i.mine ? el('button', { class: 'btn small', type: 'button', onclick: () => send(out, 'items', { on: false }) }, t('Remove')) : null;
    return tile(i, i.by ? el('small', {}, t('by {name}', { name: i.by })) : null, watched ? el('small', {}, watched) : null, seen, out, msg);
  }

  // "Watched together, says Onno. Did you watch it too?"
  function questionBox(list, reload) {
    if (!list.questions?.length) return null;
    return el('section', { class: 'sharebox2' },
      el('h2', {}, t('Did you watch this too?')),
      el('ul', { class: 'suggs' }, list.questions.map((q) => {
        const say = async (yes) => {
          try { await getJson(`${api}/answer`, { id: q.id, yes }); } catch { /* already answered on another device */ }
          await reload();
        };
        const what = q.season == null ? '' : q.episode == null ? ` · ${t('Season {n}', { n: q.season })}` : ` · ${code2(q.season, q.episode)}`;
        return el('li', { class: 'sugg' },
          el('div', { class: 'sposter' }, poster(q.poster)),
          el('div', { class: 'sinfo' }, el('b', {}, q.title + what), el('small', {}, t('Watched together, says {name}', { name: q.by }))),
          el('div', { class: 'uact' },
            el('button', { class: 'btn small primary', type: 'button', onclick: () => say(true) }, t('Yes, watched')),
            el('button', { class: 'btn small', type: 'button', onclick: () => say(false) }, t('No'))));
      })));
  }

  function suggestBox(list, reload) {
    const invited = !!list.invited;
    const q = el('input', { class: 'field', id: 'q', type: 'search', maxlength: '100', placeholder: t('Search a movie or series'), autocomplete: 'off' });
    const out = el('ul', { class: 'sgrid' });
    const msg = el('p', { class: 'note', role: 'status' });
    let timer = null;
    let seq = 0;

    async function suggest(item, btn) {
      btn.disabled = true;
      msg.textContent = '';
      try {
        const r = invited
          ? await getJson(`${api}/items`, { type: item.type, tmdb_id: item.tmdb_id, on: true })
          : await getJson(`${api}/suggest`, { type: item.type, tmdb_id: item.tmdb_id });
        btn.textContent = r.status === 'added' ? t('Added') : r.status === 'already' ? t('Already in the list') : r.status === 'waiting' ? t('Already suggested') : t('Suggested');
        if (r.status === 'added') await reload();
        if (r.status === 'added' || r.status === 'sent') {
          const title = item.title || '?';
          thankBox(invited ? t('Thanks, {name}!', { name: list.me }) : t('Thank you!'),
            r.status === 'added' ? t('{title} is on the list now.', { title }) : t('{title} has been suggested. {by} will look at it.', { title, by: list.by }),
            { more: again, done: finish });
        }
      } catch (e) {
        btn.disabled = false;
        msg.textContent = e.message;
      }
    }
    // The results stay, for a second title from the same search; typing replaces the old search.
    function again() {
      q.focus();
      q.select();
      // Closing the box goes one step back in the history, and the browser then also puts the page back where it was.
      window.addEventListener('popstate', () => requestAnimationFrame(() => q.scrollIntoView({ block: 'center' })), { once: true });
    }
    function finish() {
      clearTimeout(timer);
      seq++;
      q.value = '';
      out.replaceChildren();
      msg.textContent = t('All done. You can close this page, or come back later with the same link.');
    }
    async function run() {
      const text = q.value.trim();
      const mine = ++seq;
      if (text.length < 2) { out.replaceChildren(); return; }
      try {
        const r = await getJson(`${api}/search?q=${encodeURIComponent(text)}`);
        if (mine !== seq) return;
        out.replaceChildren(...r.results.map((x) => {
          const btn = el('button', { class: 'btn small', type: 'button', disabled: x.in_list }, x.in_list ? t('Already in the list') : invited && list.direct ? t('Add') : t('Suggest'));
          btn.addEventListener('click', () => suggest(x, btn));
          return tile(x, btn);
        }));
        if (!r.results.length) out.replaceChildren(el('li', { class: 'note' }, t('Nothing found.')));
      } catch (e) {
        msg.textContent = e.message;
      }
    }
    q.addEventListener('input', () => { msg.textContent = ''; clearTimeout(timer); timer = setTimeout(run, 350); });
    return el('section', { class: 'sharebox2' },
      el('h2', {}, invited && list.direct ? t('Add a title') : t('Suggest a title')),
      invited && list.direct ? null : el('p', { class: 'note' }, t('{by} decides whether it goes in the list.', { by: list.by })),
      el('label', { class: 'lbl', for: 'q' }, t('Search'), q),
      msg, out);
  }

  function ownApp(list) {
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
      el('p', { class: 'note' }, list.invited
        ? t('Then this list can stay the same in your own app: ask {by} for a new code, copy the link and choose Lists, Add a list from a link.', { by: list.by })
        : t('Then add this list to your own app: copy the link and choose Lists, Add a list from a link. You decide yourself which changes you take over.')),
      el('div', { class: 'linkrow' }, el('input', { class: 'field', readonly: true, value: location.href, 'aria-label': t('Link') }), copy));
  }

  // The list itself is drawn again after every change; the search field stays as it is.
  async function main(afterCode) {
    try {
      let list = await getJson(api);
      const body = el('div', {});
      const reload = async () => { list = await getJson(api); draw(); };
      const draw = () => {
        document.title = `${list.name} · ${i18n.app}`;
        body.replaceChildren(...[
          el('p', { class: 'sharefrom' }, list.invited ? t('Hi {name}, {by} shares this list with you', { name: list.me, by: list.by }) : t('{by} shares a list with you', { by: list.by })),
          el('h1', { class: 'h' }, list.name),
          list.description ? el('p', { class: 'ldescfull' }, list.description) : null,
          el('p', { class: 'note' }, tn(list.count, '{n} title', '{n} titles')),
          questionBox(list, reload),
          list.items.length ? el('ul', { class: 'sgrid' }, list.items.map((i) => (list.invited ? ownTile(i, reload) : tile(i)))) : el('p', { class: 'note' }, t('This list is still empty')),
        ].filter(Boolean));
      };
      draw();
      root.replaceChildren(...[brand(), body, list.can_suggest ? suggestBox(list, reload) : null, ownApp(list)].filter(Boolean));
    } catch (e) {
      if (e.needCode) return codePage(afterCode ? t('This device could not be remembered. Allow cookies and ask for a new code.') : '');
      root.replaceChildren(brand(), el('h1', { class: 'h' }, t('This link does not work')), el('p', { class: 'note' }, e.message));
    }
  }
  main();
})();
