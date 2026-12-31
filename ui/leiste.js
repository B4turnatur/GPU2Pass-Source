// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Leiste der Arbeitsbereiche anpassen: Reihenfolge, Ausblenden, Namen oder nur Symbole. Rechnen und Zeichnen: module.js.
'use strict';
const Leiste = (() => {
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-leiste' });
  d.setAttribute('aria-labelledby', 'leiste-titel');
  document.body.append(d);
  const pfeil = p => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${p}" fill="none"/></svg>`;
  function neu() { saveSettings(); document.documentElement.dataset.leiste = S.app.leiste_art; maleAnsichten(); }
  /** Bereich um eine Stelle verschieben; ab jetzt gilt die eigene Reihenfolge. Die Startseite bleibt oben. */
  function schiebe(id, um) {
    const l = leiste(true).filter(beweglich).map(a => a.id), i = l.indexOf(id), j = i + um;
    if (i < 0 || j < 0 || j >= l.length) return;
    l.splice(j, 0, l.splice(i, 1)[0]);
    S.app.leiste_folge = l;
    neu();
  }
  function zeige(id, an) {
    if (id === 'start') S.app.startseite = an;
    else if (FESTE_ANSICHT.includes(id)) return;
    else S.app.leiste_weg = an ? S.app.leiste_weg.filter(x => x !== id) : [...new Set([...S.app.leiste_weg, id])];
    if (!an && ansichtJetzt === id) zeigeAnsicht('video');
    neu();
  }
  const da = a => leiste().includes(a);
  function male() {
    const l = leiste(true).filter(a => a.id !== 'einstellungen');
    d.innerHTML = `<div class="dlg-head"><h2 id="leiste-titel">Leiste anpassen</h2><button class="btn small" data-close>Schließen</button></div>
      <div class="leiste-liste">${l.map((a, i) => { const nr = da(a) && ansichtNr(a.id), start = a.id === 'start'; return `<div data-id="${esc(a.id)}" class="${da(a) ? '' : 'weg'}">${ansichtBild(a)}<b>${esc(a.name)}</b>${nr ? `<kbd>Strg ${nr}</kbd>` : ''}
        <button class="icon mini" data-um="-1" title="Weiter nach oben" aria-label="Weiter nach oben"${start || i <= (l[0].id === 'start' ? 1 : 0) ? ' disabled' : ''}>${pfeil('M6 15l6-6 6 6')}</button>
        <button class="icon mini" data-um="1" title="Weiter nach unten" aria-label="Weiter nach unten"${start || i === l.length - 1 ? ' disabled' : ''}>${pfeil('M6 9l6 6 6-6')}</button>
        <label class="switch" title="${FESTE_ANSICHT.includes(a.id) ? 'Hier liegt die Warteschlange, der Bereich bleibt immer da.' : 'In der Leiste zeigen'}"><input type="checkbox" aria-label="In der Leiste zeigen"${da(a) ? ' checked' : ''}${FESTE_ANSICHT.includes(a.id) ? ' disabled' : ''}><i></i></label></div>`; }).join('')}</div>
      <p class="hint">Ausgeblendetes findest du weiter über „Suchen und ausführen“ (Strg+K).</p>
      <div class="row"><span>Anzeige</span><div class="seg tight" id="leiste-art" role="group" aria-label="Anzeige">${[['namen', 'Symbol und Name'], ['symbole', 'Nur Symbol']].map(([v, t]) => `<button data-v="${v}" class="${S.app.leiste_art === v ? 'on' : ''}" aria-pressed="${S.app.leiste_art === v}">${t}</button>`).join('')}</div></div>
      <div class="dlg-foot"><button class="btn" id="leiste-vorgabe">Vorgabe wiederherstellen</button></div>`;
  }
  d.addEventListener('click', ev => {
    if (ev.target.closest('[data-close]')) return d.close();
    const id = ev.target.closest('[data-id]')?.dataset.id, um = ev.target.closest('[data-um]')?.dataset.um, art = ev.target.closest('[data-v]')?.dataset.v;
    if (um) { schiebe(id, +um); male(); const k = d.querySelector(`[data-id="${id}"] [data-um="${um}"]`); (k.disabled ? d.querySelector(`[data-id="${id}"] [data-um="${-um}"]`) : k).focus(); }
    else if (art) { S.app.leiste_art = art; neu(); male(); d.querySelector(`[data-v=${art}]`).focus(); }
    else if (ev.target.id === 'leiste-vorgabe') { Object.assign(S.app, { startseite: true, leiste_art: 'namen', leiste_folge: [], leiste_weg: [] }); neu(); male(); $('#leiste-vorgabe').focus(); }
  });
  d.addEventListener('change', ev => { const id = ev.target.closest('[data-id]')?.dataset.id; if (id) { zeige(id, ev.target.checked); male(); d.querySelector(`[data-id="${id}"] input`).focus(); } });
  function auf() { if ($('dialog[open]')) return; male(); d.showModal(); }
  $('#btn-leiste').onclick = auf;
  $('#ansichten').addEventListener('contextmenu', ev => {
    const id = ev.target.closest('[data-ansicht]')?.dataset.ansicht, l = leiste(true).filter(beweglich).map(a => a.id), i = l.indexOf(id);
    ev.preventDefault();
    const r = $('#ansichten').getBoundingClientRect(), taste = ev.button !== 2;
    menu(taste ? r.right : ev.clientX, taste ? ev.target.getBoundingClientRect().top : ev.clientY, [
      l.includes(id) && { label: 'Weiter nach oben', off: i < 1, fn: () => schiebe(id, -1) },
      l.includes(id) && { label: 'Weiter nach unten', off: i === l.length - 1, fn: () => schiebe(id, 1) },
      id && id !== 'einstellungen' && { label: 'Bereich ausblenden', off: FESTE_ANSICHT.includes(id), fn: () => { zeige(id, false); toast('Ausgeblendet.', false, { label: 'Rückgängig', fn: () => zeige(id, true) }); } },
      '-',
      { label: S.app.leiste_art === 'namen' ? 'Nur Symbole zeigen' : 'Namen zeigen', fn: () => { S.app.leiste_art = S.app.leiste_art === 'namen' ? 'symbole' : 'namen'; neu(); } },
      { label: 'Leiste anpassen …', fn: auf },
    ], taste);
  });
  // Mit den Pfeiltasten durch die Leiste
  $('#ansichten').addEventListener('keydown', ev => {
    const um = { ArrowDown: 1, ArrowUp: -1 }[ev.key], l = [...$('#ansichten').querySelectorAll('button')], i = l.indexOf(document.activeElement);
    if (!um || i < 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    l[(i + um + l.length) % l.length].focus();
  });
  Palette.quelle(() => [{ gruppe: 'Aussehen', text: 'Leiste anpassen …', auch: 'Arbeitsbereiche Reihenfolge ausblenden sortieren Navigation', fn: auf }]);
  document.documentElement.dataset.leiste = S.app.leiste_art;
  return { auf, schiebe, zeige };
})();
