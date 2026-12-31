// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Leiste der Arbeitsbereiche anpassen: Reihenfolge, Ausblenden, Namen oder nur Symbole. Rechnen und Zeichnen: module.js.
'use strict';
(() => {
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-leiste' });
  d.setAttribute('aria-labelledby', 'leiste-titel');
  document.body.append(d);
  const arrow = p => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${p}" fill="none"/></svg>`;
  function apply() { saveSettings(); document.documentElement.dataset.leiste = S.app.leiste_art; paintAreas(); }
  /** Bereich um eine Stelle verschieben; ab jetzt gilt die eigene Reihenfolge. Die Startseite bleibt oben. */
  function shift(id, by) {
    const l = areaOrder(true).filter(movable).map(a => a.id), i = l.indexOf(id), j = i + by;
    if (i < 0 || j < 0 || j >= l.length) return;
    l.splice(j, 0, l.splice(i, 1)[0]);
    S.app.leiste_folge = l;
    apply();
  }
  function show(id, on) {
    if (FIXED_AREAS.includes(id)) return;
    else S.app.leiste_weg = on ? S.app.leiste_weg.filter(x => x !== id) : [...new Set([...S.app.leiste_weg, id])];
    if (!on && currentArea === id) showArea('video');
    apply();
  }
  const have = a => areaOrder().includes(a);
  function paint() {
    const l = areaOrder(true).filter(a => a.id !== 'einstellungen');
    d.innerHTML = `<div class="dlg-head"><h2 id="leiste-titel">Leiste anpassen</h2><button class="btn small" data-close>Schließen</button></div>
      <div class="leiste-liste">${l.map((a, i) => { const nr = have(a) && areaNumber(a.id); return `<div data-id="${esc(a.id)}" class="${have(a) ? '' : 'weg'}">${areaIcon(a)}<b>${esc(a.name)}</b>${nr ? `<kbd>Strg ${nr}</kbd>` : ''}
        <button class="icon mini" data-um="-1" title="Weiter nach oben" aria-label="Weiter nach oben"${i ? '' : ' disabled'}>${arrow('M6 15l6-6 6 6')}</button>
        <button class="icon mini" data-um="1" title="Weiter nach unten" aria-label="Weiter nach unten"${i === l.length - 1 ? ' disabled' : ''}>${arrow('M6 9l6 6 6-6')}</button>
        <label class="switch" title="${FIXED_AREAS.includes(a.id) ? 'Hier liegt die Warteschlange, der Bereich bleibt immer da.' : 'In der Leiste zeigen'}"><input type="checkbox" aria-label="In der Leiste zeigen"${have(a) ? ' checked' : ''}${FIXED_AREAS.includes(a.id) ? ' disabled' : ''}><i></i></label></div>`; }).join('')}</div>
      <p class="hint">Ausgeblendetes findest du weiter über „Suchen und ausführen“ (Strg+K).</p>
      <div class="row"><span>Anzeige</span><div class="seg tight" id="leiste-art" role="group" aria-label="Anzeige">${[['namen', 'Symbol und Name'], ['symbole', 'Nur Symbol']].map(([v, t]) => `<button data-v="${v}" class="${S.app.leiste_art === v ? 'on' : ''}" aria-pressed="${S.app.leiste_art === v}">${t}</button>`).join('')}</div></div>
      <div class="dlg-foot"><button class="btn" id="leiste-vorgabe">Vorgabe wiederherstellen</button></div>`;
  }
  d.addEventListener('click', ev => {
    if (ev.target.closest('[data-close]')) return d.close();
    const id = ev.target.closest('[data-id]')?.dataset.id, by = ev.target.closest('[data-um]')?.dataset.um, kind = ev.target.closest('[data-v]')?.dataset.v;
    if (by) { shift(id, +by); paint(); const k = d.querySelector(`[data-id="${id}"] [data-um="${by}"]`); (k.disabled ? d.querySelector(`[data-id="${id}"] [data-um="${-by}"]`) : k).focus(); }
    else if (kind) { S.app.leiste_art = kind; apply(); paint(); d.querySelector(`[data-v=${kind}]`).focus(); }
    else if (ev.target.id === 'leiste-vorgabe') { Object.assign(S.app, { leiste_art: 'namen', leiste_folge: [], leiste_weg: [] }); apply(); paint(); $('#leiste-vorgabe').focus(); }
  });
  d.addEventListener('change', ev => { const id = ev.target.closest('[data-id]')?.dataset.id; if (id) { show(id, ev.target.checked); paint(); d.querySelector(`[data-id="${id}"] input`).focus(); } });
  function open() { if ($('dialog[open]')) return; paint(); d.showModal(); }
  $('#btn-leiste').onclick = open;
  $('#ansichten').addEventListener('contextmenu', ev => {
    const id = ev.target.closest('[data-ansicht]')?.dataset.ansicht, l = areaOrder(true).filter(movable).map(a => a.id), i = l.indexOf(id);
    ev.preventDefault();
    const r = $('#ansichten').getBoundingClientRect(), viaKey = ev.button !== 2;
    menu(viaKey ? r.right : ev.clientX, viaKey ? ev.target.getBoundingClientRect().top : ev.clientY, [
      l.includes(id) && { label: 'Weiter nach oben', off: i < 1, fn: () => shift(id, -1) },
      l.includes(id) && { label: 'Weiter nach unten', off: i === l.length - 1, fn: () => shift(id, 1) },
      id && id !== 'einstellungen' && { label: 'Bereich ausblenden', off: FIXED_AREAS.includes(id), fn: () => { show(id, false); toast('Ausgeblendet.', false, { label: 'Rückgängig', fn: () => show(id, true) }); } },
      '-',
      { label: S.app.leiste_art === 'namen' ? 'Nur Symbole zeigen' : 'Namen zeigen', fn: () => { S.app.leiste_art = S.app.leiste_art === 'namen' ? 'symbole' : 'namen'; apply(); } },
      { label: 'Leiste anpassen …', fn: open },
    ], viaKey);
  });
  // Mit den Pfeiltasten durch die Leiste
  $('#ansichten').addEventListener('keydown', ev => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[ev.key], l = [...$('#ansichten').querySelectorAll('button')], i = l.indexOf(document.activeElement);
    if (!by || i < 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    l[(i + by + l.length) % l.length].focus();
  });
  Palette.source(() => [{ group: 'Aussehen', text: 'Leiste anpassen …', hints: 'Arbeitsbereiche Reihenfolge ausblenden sortieren Navigation', fn: open }]);
  document.documentElement.dataset.leiste = S.app.leiste_art;
})();
