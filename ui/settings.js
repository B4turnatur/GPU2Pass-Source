// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – the area "Settings": everything that applies to the whole app. What belongs to a job is on the right in "Shrink".
// The fields (data-k) are in index.html and are handled by app.js like those on the right side.
'use strict';

/**
 * An area with pages on the left and a search above them that goes through all pages.
 * `onSwitch(next, old)` runs after switching, `beforeSearch()` fills fields that would otherwise only be filled when opened.
 */
function pagedArea({ box, nav, scroller: scroller, field: field, empty: empty, KEY, first: first, onSwitch: onSwitch = () => {}, beforeSearch: beforeSearch = () => {} }) {
  const pages = [...box.querySelectorAll('.ein-teil')], buttons = [...nav.querySelectorAll('button')], knows = id => pages.some(s => s.dataset.seite === id);
  let current = knows(load(KEY)) ? load(KEY) : first;
  const name = id => Language.raw(nav.querySelector(`[data-seite="${id}"] span`));
  function paint() {
    if (pages.find(s => s.dataset.seite === current).hidden) current = first; // this app cannot do that part
    const searching = !!field.value.trim();
    for (const s of pages) s.classList.toggle('on', s.dataset.seite === current);
    for (const k of buttons) if (!searching && k.dataset.seite === current) k.setAttribute('aria-current', 'page'); else k.removeAttribute('aria-current');
  }
  function page(id) {
    if (field.value) { field.value = ''; search(); }
    if (id !== current) scroller.scrollTop = 0;
    const old = current;
    current = id;
    store(KEY, id);
    paint();
    onSwitch(id, old);
  }

  // ───────── Search across all pages ─────────
  const matches = (n, q) => !!n && `${n.textContent} ${Language.raw(n)} ${[...n.querySelectorAll('[placeholder]')].map(x => x.placeholder).join(' ')}`.toLowerCase().includes(q);
  const rowsIn = part => [...part.querySelectorAll('.row')].filter(r => !r.parentElement.closest('.row'));
  function search() {
    const q = field.value.trim().toLowerCase();
    box.classList.toggle('sucht', !!q);
    if (q) beforeSearch(q);
    box.querySelectorAll('.miss').forEach(n => n.classList.remove('miss'));
    let n = 0;
    if (q) for (const s of pages) {
      if (s.hidden) continue;
      const whole = matches(s.querySelector('h2'), q);
      for (const k of s.querySelectorAll('.ein-karte')) {
        const all = whole || matches(k.querySelector(':scope > h3'), q);
        let here = 0;
        for (const r of rowsIn(k)) { if (r.closest('[hidden]:not(main)')) continue; if (all || matches(r, q)) here++; else r.classList.add('miss'); }
        if (!here) k.classList.add('miss');
        n += here;
      }
      if (![...s.querySelectorAll('.ein-karte')].some(k => !k.classList.contains('miss') && !k.hidden)) s.classList.add('miss');
    }
    empty.hidden = !q || n > 0;
    paint();
  }
  /** Names of the matching rows, for the hint in another place */
  const hits = q => pages.filter(s => !s.hidden).flatMap(rowsIn).filter(r => r.matches('.row') && !r.closest('[hidden]:not(main)') && matches(r, q)).map(r => Language.raw(r.querySelector('span')?.firstChild).trim()).filter(Boolean);
  field.addEventListener('input', () => { scroller.scrollTop = 0; search(); });
  nav.addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) page(b.dataset.seite); });
  nav.addEventListener('keydown', ev => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[ev.key], l = buttons.filter(k => !k.hidden), i = l.indexOf(document.activeElement);
    if (!by || i < 0) return;
    ev.preventDefault();
    const z = l[(i + by + l.length) % l.length];
    z.focus();
    page(z.dataset.seite);
  });
  /** Ctrl+F and Esc in the search field; true = done */
  function onKey(ev) {
    if (ev.ctrlKey && ev.key.toLowerCase() === 'f') { field.focus(); field.select(); return true; }
    if (ev.key !== 'Escape' || !field.value) return false;
    field.value = ''; search();
    return true;
  }
  return { knows: knows, name, paint: paint, page: page, search: search, hits: hits, onKey, buttons: () => buttons.filter(k => !k.hidden), get current() { return current; } };
}

const SettingsArea = (() => {
  $('#btn-web').onclick = openWebsite;
  $('#btn-author').onclick = () => page('author');
  $('#btn-home').onclick = () => page('home');
  const field = $('#ein-suche'), B = pagedArea({ box: $('#ansicht-einstellungen'), nav: $('#ein-nav'), scroller: $('#ein-lauf'), field: field, empty: $('#ein-leer'), KEY: 'gpu2pass.einstellungen.v1', first: 'allgemein' }), { search: search } = B;
  let before = 'video';
  const page = id => B.page(id);
  /** Open the area, on a certain page if wanted. */
  function open(id) { if (id) page(id); showArea('einstellungen'); }
  function find(q) { field.value = q; showArea('einstellungen'); search(); field.focus(); }
  addArea({ id: 'einstellungen', name: 'Einstellungen', show: () => { syncForm(); search(); },
    keys: [['Strg + F', 'Einstellung suchen'], ['↑ / ↓', 'Seite wechseln'], ['Esc', 'zurück zum letzten Bereich']],
    onKey(ev) { if (B.onKey(ev)) return true; if (ev.key !== 'Escape') return false; showArea(before); return true; } });
  $('#btn-tasten').onclick = () => showKeys();
  Palette.source(() => B.buttons().map(k => ({ group: 'Einstellungen', text: `Einstellungen: ${B.name(k.dataset.seite)}`, hints: 'Optionen Programm', fn: () => open(k.dataset.seite) })));
  return { open, hits: B.hits, find, name: B.name, set previous(id) { before = id; } };
})();
