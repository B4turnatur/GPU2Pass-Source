// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Bereich „Einstellungen“: alles, was fürs ganze Programm gilt, und die Updates. Was zu einem Auftrag gehört, steht bei „Verkleinern“ rechts.
// Die Felder (data-k) liegen in index.html und werden wie die rechte Leiste von app.js bedient. Gegenstück der Updates in Rust: src/update.rs
'use strict';

/** Ein Bereich mit Seiten links und einer Suche darüber, die alle Seiten durchsucht: „Einstellungen“ und „KI“.
 *  `wechsel(neu, alt)` läuft nach dem Umschalten, `vorSuche()` füllt Felder, die sonst erst beim Öffnen gefüllt würden. */
function pagedArea({ box, nav, lauf: scroller, feld: field, leer: empty, KEY, erste: firstOne, wechsel: onSwitch = () => {}, vorSuche: beforeSearch = () => {} }) {
  const pages = [...box.querySelectorAll('.ein-teil')], buttons = [...nav.querySelectorAll('button')], knows = id => pages.some(s => s.dataset.seite === id);
  let current = knows(load(KEY)) ? load(KEY) : firstOne;
  const name = id => Language.raw(nav.querySelector(`[data-seite="${id}"] span`));
  function paint() {
    if (pages.find(s => s.dataset.seite === current).hidden) current = firstOne; // dieses Programm kann den Bereich nicht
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

  // ───────── Suche über alle Seiten ─────────
  const matches = (n, q) => !!n && `${n.textContent} ${Language.raw(n)} ${[...n.querySelectorAll('[placeholder]')].map(x => x.placeholder).join(' ')}`.toLowerCase().includes(q);
  const rowsIn = part => [...part.querySelectorAll('.row, .dirlist, .knopfzeile, .up-kopf')].filter(r => !r.parentElement.closest('.row, .up-neu'));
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
  /** Namen der passenden Zeilen, für den Hinweis an anderer Stelle */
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
  /** Strg+F und Esc im Suchfeld; true = erledigt */
  function onKey(ev) {
    if (ev.ctrlKey && ev.key.toLowerCase() === 'f') { field.focus(); field.select(); return true; }
    if (ev.key !== 'Escape' || !field.value) return false;
    field.value = ''; search();
    return true;
  }
  return { kennt: knows, name, male: paint, seite: page, suche: search, treffer: hits, onKey, knoepfe: () => buttons.filter(k => !k.hidden), get jetzt() { return current; } };
}

const SettingsArea = (() => {
  $('#btn-web').onclick = openWebsite;
  $('#btn-author').onclick = () => page('author');
  $('#btn-home').onclick = () => page('home');
  const field = $('#ein-suche'), B = pagedArea({ box: $('#ansicht-einstellungen'), nav: $('#ein-nav'), lauf: $('#ein-lauf'), feld: field, leer: $('#ein-leer'), KEY: 'gpu2pass.einstellungen.v1', erste: 'allgemein' }), { suche: search } = B;
  let before = 'video';
  const page = id => B.seite(id);
  /** Bereich öffnen, wahlweise auf einer bestimmten Seite. */
  function open(id) { if (id) page(id); showArea('einstellungen'); }
  function find(q) { field.value = q; showArea('einstellungen'); search(); field.focus(); }
  addArea({ id: 'einstellungen', name: 'Einstellungen', show: () => { syncForm(); search(); },
    keys: [['Strg + F', 'Einstellung suchen'], ['↑ / ↓', 'Seite wechseln'], ['Esc', 'zurück zum letzten Bereich']],
    onKey(ev) { if (B.onKey(ev)) return true; if (ev.key !== 'Escape') return false; showArea(before); return true; } });
  $('#btn-tasten').onclick = () => showKeys();
  Palette.source(() => B.knoepfe().map(k => ({ group: 'Einstellungen', text: `Einstellungen: ${B.name(k.dataset.seite)}`, hints: 'Optionen Programm', fn: () => open(k.dataset.seite) })));
  return { open, hits: B.treffer, find, name: B.name, set previous(id) { before = id; } };
})();
