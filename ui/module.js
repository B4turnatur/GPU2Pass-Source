// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Andockstelle für die Arbeitsbereiche und Module ab 4.0 (Gegenstück: src/module.rs).
'use strict';
/** Kurze Anfrage an ein Rust-Modul: await modul('monitor', 'werte', { … }). */
const modul = (name, befehl, angaben = {}) => invoke('modul', { modul: name, befehl, angaben });

// ───────── Arbeitsbereiche ─────────
// neueAnsicht({ id, name, zeigen(), verlassen(), taste(ev) → true = erledigt, ablegen(pfade, position) }); Inhalt gehört in <main id="ansicht-ID">.
// Freiwillig: tasten = [['K', 'nur das Markierte behalten'], …] für die Übersicht (F1), auch als Funktion; symbol = Pfad für <svg viewBox="0 0 24 24"> (sonst aus SYMBOL). Reihenfolge, Gruppen und Ausblenden: leiste.js.
// Solange ein anderer Bereich als „video“ offen ist, kommen dessen Tastenkürzel nicht an.
const ansichten = [];
let ansichtJetzt = 'video';
const ansicht = () => ansichten.find(a => a.id === ansichtJetzt) || ansichten[0];
function neueAnsicht(a) { ansichten.push(a); maleAnsichten(); }
const SYMBOL = {
  start: 'M4 11l8-7 8 7M6 9.5V20h12V9.5M10 20v-6h4v6',
  video: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  groesse: 'M3 8h18v8H3zM7 8v3M11 8v4.5M15 8v3',
  editor: 'M3 6h11v4H3zM8 14h13v4H8zM17.5 3v18',
  ton: 'M4 10v4M8 7v10M12 4v16M16 8v8M20 10.5v3',
  mediathek: 'M4 5h6v6H4zM14 5h6v6h-6zM4 14h6v5H4zM14 14h6v5h-6z',
  ki: 'M12 4l2 5.2L19 11l-5 1.8L12 18l-2-5.2L5 11l5-1.8zM18.5 16v4M16.5 18h4',
  monitor: 'M3 12h4l3-7 4 14 3-7h4',
  einstellungen: 'M12 9a3 3 0 100 6 3 3 0 000-6zM10.3 4h3.4l.5 2.4 1.7 1 2.3-.8 1.7 3-1.8 1.6v1.6l1.8 1.6-1.7 3-2.3-.8-1.7 1-.5 2.4h-3.4l-.5-2.4-1.7-1-2.3.8-1.7-3 1.8-1.6v-1.6L4.1 9.6l1.7-3 2.3.8 1.7-1z',
};
/** Standard-Reihenfolge in Gruppen; was hier fehlt, kommt ans Ende. */
const ANSICHT_GRUPPEN = [['video'], ['mediathek'], ['einstellungen']];
const FESTE_ANSICHT = ['video', 'einstellungen']; // lassen sich nicht ausblenden: dort liegt die Warteschlange bzw. dort stellt man alles ein
/** Startseite (oben) und Einstellungen (unten) haben ihren festen Platz und keine Nummer. */
const beweglich = a => !['einstellungen'].includes(a.id);
const gruppeVon = id => { const i = ANSICHT_GRUPPEN.findIndex(g => g.includes(id)); return i < 0 ? ANSICHT_GRUPPEN.length : i; };
/** Alle Bereiche in der Reihenfolge der Leiste; `alle` = auch die ausgeblendeten. */
function leiste(alle = false) {
  const eigen = S.app.leiste_folge, std = ANSICHT_GRUPPEN.flat(), platz = (l, id) => { const i = l.indexOf(id); return i < 0 ? 99 : i; };
  // Kommt mit einer neuen Fassung ein Bereich dazu, steht er in einer eigenen Reihenfolge hinten
  const l = [...ansichten].sort((a, b) => (a.id === 'einstellungen') - (b.id === 'einstellungen') || platz(eigen, a.id) - platz(eigen, b.id) || platz(std, a.id) - platz(std, b.id));
  return alle ? l : l.filter(a => FESTE_ANSICHT.includes(a.id) || !S.app.leiste_weg.includes(a.id));
}
const mitNummer = () => leiste().filter(a => beweglich(a));
/** Was hinter „Strg+“ steht oder ''. Die Startseite hat Strg+0. */
const ansichtNr = id => { const i = mitNummer().findIndex(a => a.id === id); return i >= 0 && i < 9 ? String(i + 1) : ''; };
const KURZNAME = { ton: 'Ton' }; // „Ton & Format“ passt nicht unter ein Symbol
const ansichtBild = a => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${a.symbol || SYMBOL[a.id] || 'M5 5h14v14H5z'}" fill="none"/></svg>`;
function maleAnsichten() {
  const l = leiste();
  if (!l.includes(ansicht()) && ansicht()) l.push(ansicht()); // ausgeblendet, aber gerade offen
  let g = -1;
  const fokus = document.activeElement?.closest?.('#ansichten [data-ansicht]')?.dataset.ansicht; // Neuzeichnen darf der Tastatur nicht den Platz nehmen
  $('#ansichten').innerHTML = l.map(a => {
    const nr = ansichtNr(a.id), neu = gruppeVon(a.id), strich = a.id !== 'einstellungen' && (g >= 0 && neu !== g && !S.app.leiste_folge.length || g === 0 && neu !== g);
    g = neu;
    return `${strich ? '<hr>' : ''}<button data-ansicht="${esc(a.id)}"${a.id === ansichtJetzt ? ' aria-current="page"' : ''} title="${esc(a.name)}${a.id === 'einstellungen' ? ' (Strg+,)' : nr ? ` (Strg+${nr})` : ''}">${ansichtBild(a)}<span>${esc(KURZNAME[a.id] || a.name)}</span></button>`;
  }).join('');
  if (fokus) $(`#ansichten [data-ansicht="${fokus}"]`)?.focus();
}
/** Ein Fehler in einem Bereich darf die Navigation nicht anhalten: melden und weitermachen. */
function imBereich(a, was, ...angaben) {
  const schief = e => { console.error(`${a.id}.${was}`, e); log(a.name, `Fehler im Bereich (${was}): ${e?.message || e}`); };
  try { const r = a[was]?.(...angaben); r?.catch?.(schief); return r; } catch (e) { schief(e); }
}
function zeigeAnsicht(id) {
  const neu = ansichten.find(a => a.id === id), alt = ansicht();
  if (!neu) return;
  if (alt !== neu) { imBereich(alt, 'verlassen'); if (id === 'einstellungen') Einstellungen.vorher = alt.id; }
  ansichtJetzt = id;
  document.body.dataset.ansicht = id;
  $$('.ansicht').forEach(n => { n.hidden = n.id !== `ansicht-${id}`; });
  maleAnsichten();
  if (alt !== neu) imBereich(neu, 'zeigen');
}
$('#ansichten').addEventListener('click', ev => { const b = ev.target.closest('[data-ansicht]'); if (b) zeigeAnsicht(b.dataset.ansicht); });
/** true = die Taste ist erledigt oder geht den Bereich „video“ nichts an. */
function ansichtTaste(ev) {
  if (ev.ctrlKey && !ev.altKey && !ev.shiftKey && /^[1-9]$/.test(ev.key)) {
    const ziel = mitNummer()[ev.key - 1];
    ev.preventDefault();
    if (document.activeElement?.closest?.('#ansichten')) document.activeElement.blur(); // die Tasten gehören jetzt dem Bereich, nicht der Leiste
    if (ziel) zeigeAnsicht(ziel.id);
    return true;
  }
  if (ev.ctrlKey && !ev.altKey && !ev.shiftKey && ev.key === ',') { ev.preventDefault(); zeigeAnsicht('einstellungen'); return true; }
  if (ansichtJetzt === 'video') return false;
  if (imBereich(ansicht(), 'taste', ev)) ev.preventDefault();
  else if (ev.key === 'F1') { ev.preventDefault(); showKeys(); }
  return true;
}
neueAnsicht({ id: 'video', name: 'Verkleinern', verlassen: () => video.pause(), zeigen: () => { render(); drawTicks(); }, ablegen: p => addPaths(p) });
