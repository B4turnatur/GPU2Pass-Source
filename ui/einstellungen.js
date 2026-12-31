// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Bereich „Einstellungen“: alles, was fürs ganze Programm gilt, und die Updates. Was zu einem Auftrag gehört, steht bei „Verkleinern“ rechts.
// Die Felder (data-k) liegen in index.html und werden wie die rechte Leiste von app.js bedient. Gegenstück der Updates in Rust: src/update.rs
'use strict';
if (window.__mock) { // Browser-Vorschau: index.html?update=neu|fehler|haendisch
  const art = new URLSearchParams(location.search).get('update'), wart = ms => new Promise(r => setTimeout(r, ms));
  let weg = false;
  Object.assign(__mock.commands, {
    open_page: a => { __mock.seite = a.what; },
    update_suchen: async () => { await wart(500); if (art === 'fehler') throw 'GitHub ist gerade nicht erreichbar.'; return { version: art ? '9.9.9' : '5.0.0', datum: '2026-12-24', groesse: 49548288, neu: !!art, selbst: art !== 'haendisch',
      notizen: '**Download `GPU2Pass-Setup.exe` and run it.**\n\n**New in preview and comparison**\n- Volume slider, the setting is kept\n- Full screen with F, F11 or a double-click\n\n**Fixed**\n- Turbo stopped with "The process cannot access the file". See [5.0.0](https://example.org)\n\n**SHA-256**\n```\nabc\n```' }; },
    update_laden: async () => { weg = false; for (let i = 0; i <= 20; i++) { if (weg) throw 'Abgebrochen'; __mock.emit('update-fortschritt', i / 20); await wart(80); } return { version: '9.9.9' }; },
    update_abbrechen: () => { weg = true; }, update_am_ende: a => { __mock.amEnde = a.an; }, update_einspielen: () => { __mock.eingespielt = true; }, update_ergebnis: () => __mock.ergebnis || null,
  });
}

/** Ein Bereich mit Seiten links und einer Suche darüber, die alle Seiten durchsucht: „Einstellungen“ und „KI“.
 *  `wechsel(neu, alt)` läuft nach dem Umschalten, `vorSuche()` füllt Felder, die sonst erst beim Öffnen gefüllt würden. */
function seitenBereich({ box, nav, lauf, feld, leer, KEY, erste, wechsel = () => {}, vorSuche = () => {} }) {
  const seiten = [...box.querySelectorAll('.ein-teil')], knoepfe = [...nav.querySelectorAll('button')], kennt = id => seiten.some(s => s.dataset.seite === id);
  let jetzt = kennt(load(KEY)) ? load(KEY) : erste;
  const name = id => Sprache.roh(nav.querySelector(`[data-seite="${id}"] span`));
  function male() {
    if (seiten.find(s => s.dataset.seite === jetzt).hidden) jetzt = erste; // dieses Programm kann den Bereich nicht
    const sucht = !!feld.value.trim();
    for (const s of seiten) s.classList.toggle('on', s.dataset.seite === jetzt);
    for (const k of knoepfe) if (!sucht && k.dataset.seite === jetzt) k.setAttribute('aria-current', 'page'); else k.removeAttribute('aria-current');
  }
  function seite(id) {
    if (feld.value) { feld.value = ''; suche(); }
    if (id !== jetzt) lauf.scrollTop = 0;
    const alt = jetzt;
    jetzt = id;
    store(KEY, id);
    male();
    wechsel(id, alt);
  }

  // ───────── Suche über alle Seiten ─────────
  const passt = (n, q) => !!n && `${n.textContent} ${Sprache.roh(n)} ${[...n.querySelectorAll('[placeholder]')].map(x => x.placeholder).join(' ')}`.toLowerCase().includes(q);
  const zeilen = teil => [...teil.querySelectorAll('.row, .dirlist, .knopfzeile, .up-kopf')].filter(r => !r.parentElement.closest('.row, .up-neu'));
  function suche() {
    const q = feld.value.trim().toLowerCase();
    box.classList.toggle('sucht', !!q);
    if (q) vorSuche(q);
    box.querySelectorAll('.miss').forEach(n => n.classList.remove('miss'));
    let n = 0;
    if (q) for (const s of seiten) {
      if (s.hidden) continue;
      const ganz = passt(s.querySelector('h2'), q);
      for (const k of s.querySelectorAll('.ein-karte')) {
        const alle = ganz || passt(k.querySelector(':scope > h3'), q);
        let hier = 0;
        for (const r of zeilen(k)) { if (r.closest('[hidden]:not(main)')) continue; if (alle || passt(r, q)) hier++; else r.classList.add('miss'); }
        if (!hier) k.classList.add('miss');
        n += hier;
      }
      if (![...s.querySelectorAll('.ein-karte')].some(k => !k.classList.contains('miss') && !k.hidden)) s.classList.add('miss');
    }
    leer.hidden = !q || n > 0;
    male();
  }
  /** Namen der passenden Zeilen, für den Hinweis an anderer Stelle */
  const treffer = q => seiten.filter(s => !s.hidden).flatMap(zeilen).filter(r => r.matches('.row') && !r.closest('[hidden]:not(main)') && passt(r, q)).map(r => Sprache.roh(r.querySelector('span')?.firstChild).trim()).filter(Boolean);
  feld.addEventListener('input', () => { lauf.scrollTop = 0; suche(); });
  nav.addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) seite(b.dataset.seite); });
  nav.addEventListener('keydown', ev => {
    const um = { ArrowDown: 1, ArrowUp: -1 }[ev.key], l = knoepfe.filter(k => !k.hidden), i = l.indexOf(document.activeElement);
    if (!um || i < 0) return;
    ev.preventDefault();
    const z = l[(i + um + l.length) % l.length];
    z.focus();
    seite(z.dataset.seite);
  });
  /** Strg+F und Esc im Suchfeld; true = erledigt */
  function taste(ev) {
    if (ev.ctrlKey && ev.key.toLowerCase() === 'f') { feld.focus(); feld.select(); return true; }
    if (ev.key !== 'Escape' || !feld.value) return false;
    feld.value = ''; suche();
    return true;
  }
  return { kennt, name, male, seite, suche, treffer, taste, knoepfe: () => knoepfe.filter(k => !k.hidden), get jetzt() { return jetzt; } };
}

const Einstellungen = (() => {
  $('#btn-web').onclick = webseite;
  $('#btn-author').onclick = () => seite('author');
  $('#btn-home').onclick = () => seite('home');
  const feld = $('#ein-suche'), B = seitenBereich({ box: $('#ansicht-einstellungen'), nav: $('#ein-nav'), lauf: $('#ein-lauf'), feld, leer: $('#ein-leer'), KEY: 'gpu2pass.einstellungen.v1', erste: 'allgemein' }), { suche } = B;
  let vorher = 'video';
  const seite = id => B.seite(id);
  /** Bereich öffnen, wahlweise auf einer bestimmten Seite. */
  function auf(id) { if (id) seite(id); zeigeAnsicht('einstellungen'); }
  function finde(q) { feld.value = q; zeigeAnsicht('einstellungen'); suche(); feld.focus(); }
  neueAnsicht({ id: 'einstellungen', name: 'Einstellungen', zeigen: () => { syncForm(); suche(); },
    tasten: [['Strg + F', 'Einstellung suchen'], ['↑ / ↓', 'Seite wechseln'], ['Esc', 'zurück zum letzten Bereich']],
    taste(ev) { if (B.taste(ev)) return true; if (ev.key !== 'Escape') return false; zeigeAnsicht(vorher); return true; } });
  $('#btn-tasten').onclick = () => showKeys();
  Palette.quelle(() => B.knoepfe().map(k => ({ gruppe: 'Einstellungen', text: `Einstellungen: ${B.name(k.dataset.seite)}`, auch: 'Optionen Programm', fn: () => auf(k.dataset.seite) })));
  return { auf, seite, suche, treffer: B.treffer, finde, name: B.name, get jetzt() { return B.jetzt; }, set vorher(id) { vorher = id; } };
})();
