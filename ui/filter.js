// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Liste filtern und das Menü dazu. Ein Filter betrifft nur die Anzeige: verarbeitet wird immer die ganze Liste.
// Gruppen, Reihenfolge und was gerade zu sehen ist: gruppen.js.
'use strict';
const Filter = (() => {
  const F = { text: '', status: '', format: '', ordner: '', farbe: '' };
  const STAND = { laeuft: 'Läuft gerade', offen: 'Offen', fertig: 'Fertig', fehler: 'Fehler', aus: 'Ausgelassen' };
  const NUR = { offen: 'Nur offene ({})', fertig: 'Nur fertige ({})', fehler: 'Nur mit Fehler ({})', aus: 'Nur ausgelassene ({})' };
  const stand = f => f.status === 'running' ? 'laeuft' : f.off ? 'aus' : f.status === 'done' ? 'fertig' : f.status === 'error' ? 'fehler' : 'offen';
  const codec = f => String(f.info.codec || '').toLowerCase();
  const an = () => !!(F.text.trim() || F.status || F.format || F.ordner || F.farbe);
  function passt(f, x = F) {
    if (x === F && !an()) return true;
    if (x.status && stand(f) !== x.status && !(x.status === 'offen' && stand(f) === 'laeuft')) return false;
    if (x.format && codec(f) !== x.format || x.ordner && pathKey(dirname(f.path)) !== x.ordner) return false;
    const text = `${f.path} ${f.notiz || ''}`.toLowerCase();
    if (x.farbe && f.farbe !== x.farbe) return false;
    return x.text.toLowerCase().split(/\s+/).every(w => text.includes(w));
  }
  const nichts = Object.assign(document.createElement('p'), { className: 'q-empty', textContent: 'Dazu passt keine Datei.' });

  // ───────── Umschalter Alle / Offen / Fertig / Fehler ─────────
  const WAHL = { '': 'Alle', offen: 'Offen', fertig: 'Fertig', fehler: 'Fehler' }, wahl = $('#q-wahl');
  wahl.innerHTML = Object.entries(WAHL).map(([k, t]) => `<button type="button" data-v="${k}"><span>${t}</span><b></b></button>`).join('');
  wahl.addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) setze({ status: b.dataset.v }); });
  function zaehleStand() {
    const z = { laeuft: 0, offen: 0, fertig: 0, fehler: 0, aus: 0 };
    const h = Gruppen.hier(), l = h.k ? Gruppen.dateien(h) : state.files; // im geöffneten Ordner zählt nur, was darin liegt
    for (const f of l) z[stand(f)]++;
    return { ...z, '': l.length, offen: z.offen + z.laeuft };
  }
  function male() {
    // Bei wenigen Dateien nähme die Zeile nur Platz weg; Strg+L holt sie trotzdem
    const wenig = state.files.length < 5 && !an() && !S.app.gruppe, z = wenig ? null : zaehleStand(), grp = Gruppen.art();
    $('#q-filter').hidden = wenig && !$('#q-filter').contains(document.activeElement);
    $('#q-filter-btn').classList.toggle('on', !!(F.status === 'aus' || F.format || F.ordner || F.farbe || S.app.gruppe));
    wahl.hidden = wenig;
    if (z) for (const b of wahl.children) {
      const k = b.dataset.v, n = z[k], on = F.status === k;
      if (b.lastElementChild.textContent !== String(n)) b.lastElementChild.textContent = n;
      if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on);
      b.disabled = !n && !on && k !== '';
      b.classList.toggle('schlecht', k === 'fehler' && n > 0);
    }
    const falten = $('#q-falten'), alleZu = grp && Gruppen.knoten().every(n => Gruppen.istZu(n.k)), wort = alleZu ? 'Alle ausklappen' : 'Alle einklappen';
    falten.hidden = !grp;
    falten.classList.toggle('zu', !!alleZu);
    if (falten.title !== Sprache.t(wort)) { falten.title = wort; falten.setAttribute('aria-label', wort); }
  }
  function setze(x) { Object.assign(F, x); if ('text' in x && $('#q-suche').value !== x.text) $('#q-suche').value = x.text; Gruppen.nachSicht(); }
  const weg = () => setze({ text: '', status: '', format: '', ordner: '', farbe: '' });
  function gruppiere(art) { S.app.gruppe = art; saveSettings(); Gruppen.nachSicht(); }

  $('#q-suche').addEventListener('input', ev => { F.text = ev.target.value; clearTimeout(setze.uhr); setze.uhr = setTimeout(Gruppen.nachSicht, 60); });
  $('#q-suche').addEventListener('keydown', ev => {
    if (ev.key === 'Escape') { ev.stopPropagation(); if (F.text) setze({ text: '' }); else { ev.target.blur(); render(); } }
    if (ev.key === 'ArrowDown' || ev.key === 'Enter') { const f = Gruppen.liste()[0]; if (f) { ev.preventDefault(); ev.stopPropagation(); select(f.id); rows.get(f.id)?.el.focus(); } }
  });
  $('#queue-foot').addEventListener('click', ev => { if (ev.target.closest('[data-filter-weg]')) weg(); });
  $('#q-falten').onclick = () => Gruppen.alleFalten(!Gruppen.knoten().every(n => Gruppen.istZu(n.k)));
  /** `menue` = ohne das, was der Umschalter schon zeigt. */
  function eintraege(menue = false) {
    const zaehl = fn => { const m = new Map(); for (const f of state.files) { const k = fn(f); m.set(k, (m.get(k) || 0) + 1); } return m; };
    const st = zaehl(stand), co = zaehl(codec), or = zaehl(f => dirname(f.path)), fa = zaehl(f => f.farbe || ''), haken = (on, t) => `${on ? '✓ ' : ''}${t}`;
    st.set('offen', (st.get('offen') || 0) + (st.get('laeuft') || 0));
    const nur = (k, wert, text, n) => ({ label: haken(F[k] === wert, text), off: !n && F[k] !== wert, fn: () => setze({ [k]: F[k] === wert ? '' : wert }) });
    return [
      ...Object.entries(Gruppen.ARTEN).map(([k, t]) => ({ label: haken(S.app.gruppe === k, t), fn: () => gruppiere(k) })), '-',
      ...(menue ? Gruppen.falten() : []), '-',
      { label: 'Alles zeigen', off: !an(), fn: weg }, '-',
      ...Object.entries(NUR).filter(([k]) => !menue || k === 'aus').map(([k, t]) => nur('status', k, t.replace('{}', st.get(k) || 0), st.get(k) || 0)), '-',
      ...(co.size > 1 || F.format ? [...co].sort().map(([c, n]) => nur('format', c, `Nur ${c.toUpperCase()} (${n})`, n)) : []), '-',
      ...(or.size > 1 || F.ordner ? [...or].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([o, n]) => nur('ordner', pathKey(o), `Nur Ordner „${basename(o) || o}“ (${n})`, n)) : []), '-',
      ...[...fa].filter(([k]) => Ansicht.FARBEN[k]).map(([k, n]) => nur('farbe', k, `Nur Farbe ${Ansicht.FARBEN[k]} (${n})`, n)),
    ];
  }
  $('#q-filter-btn').onclick = ev => { const r = ev.currentTarget.getBoundingClientRect(); menu(r.left, r.bottom + 4, eintraege(true), !byMouse); };
  const hin = () => { if (ansichtJetzt !== 'video') zeigeAnsicht('video'); $('#q-filter').hidden = false; $('#q-suche').focus(); $('#q-suche').select(); };
  Palette.quelle(() => state.files.length > 1 ? [{ gruppe: 'Warteschlange', text: 'Liste filtern', auch: 'suchen Name Ordner', taste: Kuerzel.zeige('filter'), fn: hin },
    ...eintraege().filter(x => x !== '-' && !x.off && !x.label.startsWith('✓')).map(x => ({ gruppe: 'Liste filtern', text: x.label, fn: x.fn }))] : []);
  return { F, STAND, an, passt, stand, codec, male, nichts, setze, weg, gruppiere, hin, zaehleStand };
})();
