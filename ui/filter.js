// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Liste filtern und das Menü dazu. Ein Filter betrifft nur die Anzeige: verarbeitet wird immer die ganze Liste.
// Gruppen, Reihenfolge und was gerade zu sehen ist: gruppen.js.
'use strict';
const Filter = (() => {
  const F = { text: '', status: '', format: '', ordner: '', farbe: '' };
  const STATUS = { laeuft: 'Läuft gerade', offen: 'Offen', fertig: 'Fertig', fehler: 'Fehler', aus: 'Ausgelassen' };
  const ONLY = { offen: 'Nur offene ({})', fertig: 'Nur fertige ({})', fehler: 'Nur mit Fehler ({})', aus: 'Nur ausgelassene ({})' };
  const status = f => f.status === 'running' ? 'laeuft' : f.off ? 'aus' : f.status === 'done' ? 'fertig' : f.status === 'error' ? 'fehler' : 'offen';
  const codec = f => String(f.info.codec || '').toLowerCase();
  const on = () => !!(F.text.trim() || F.status || F.format || F.ordner || F.farbe);
  function matches(f, x = F) {
    if (x === F && !on()) return true;
    if (x.status && status(f) !== x.status && !(x.status === 'offen' && status(f) === 'laeuft')) return false;
    if (x.format && codec(f) !== x.format || x.ordner && pathKey(dirname(f.path)) !== x.ordner) return false;
    const text = `${f.path} ${f.notiz || ''}`.toLowerCase();
    if (x.farbe && f.farbe !== x.farbe) return false;
    return x.text.toLowerCase().split(/\s+/).every(w => text.includes(w));
  }
  const emptyHint = Object.assign(document.createElement('p'), { className: 'q-empty', textContent: 'Dazu passt keine Datei.' });

  // ───────── Umschalter Alle / Offen / Fertig / Fehler ─────────
  const CHOICES = { '': 'Alle', offen: 'Offen', fertig: 'Fertig', fehler: 'Fehler' }, choice = $('#q-wahl');
  choice.innerHTML = Object.entries(CHOICES).map(([k, t]) => `<button type="button" data-v="${k}"><span>${t}</span><b></b></button>`).join('');
  choice.addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) set({ status: b.dataset.v }); });
  function countStatus() {
    const z = { laeuft: 0, offen: 0, fertig: 0, fehler: 0, aus: 0 };
    const h = Groups.here(), l = h.k ? Groups.files(h) : state.files; // im geöffneten Ordner zählt nur, was darin liegt
    for (const f of l) z[status(f)]++;
    return { ...z, '': l.length, offen: z.offen + z.laeuft };
  }
  function paint() {
    // Bei wenigen Dateien nähme die Zeile nur Platz weg; Strg+L holt sie trotzdem
    const few = state.files.length < 5 && !on() && !S.app.gruppe, z = few ? null : countStatus(), grp = Groups.kind();
    $('#q-filter').hidden = few && !$('#q-filter').contains(document.activeElement);
    $('#q-filter-btn').classList.toggle('on', !!(F.status === 'aus' || F.format || F.ordner || F.farbe || S.app.gruppe));
    choice.hidden = few;
    if (z) for (const b of choice.children) {
      const k = b.dataset.v, n = z[k], on = F.status === k;
      if (b.lastElementChild.textContent !== String(n)) b.lastElementChild.textContent = n;
      if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on);
      b.disabled = !n && !on && k !== '';
      b.classList.toggle('schlecht', k === 'fehler' && n > 0);
    }
    const foldButton = $('#q-falten'), allClosed = grp && Groups.nodesOf().every(n => Groups.istZu(n.k)), word = allClosed ? 'Alle ausklappen' : 'Alle einklappen';
    foldButton.hidden = !grp;
    foldButton.classList.toggle('zu', !!allClosed);
    if (foldButton.title !== Language.t(word)) { foldButton.title = word; foldButton.setAttribute('aria-label', word); }
  }
  function set(x) { Object.assign(F, x); if ('text' in x && $('#q-suche').value !== x.text) $('#q-suche').value = x.text; Groups.pruneHidden(); }
  const clear = () => set({ text: '', status: '', format: '', ordner: '', farbe: '' });
  function groupBy(kind) { S.app.gruppe = kind; saveSettings(); Groups.pruneHidden(); }

  $('#q-suche').addEventListener('input', ev => { F.text = ev.target.value; clearTimeout(set.timer); set.timer = setTimeout(Groups.pruneHidden, 60); });
  $('#q-suche').addEventListener('keydown', ev => {
    if (ev.key === 'Escape') { ev.stopPropagation(); if (F.text) set({ text: '' }); else { ev.target.blur(); render(); } }
    if (ev.key === 'ArrowDown' || ev.key === 'Enter') { const f = Groups.visibleFiles()[0]; if (f) { ev.preventDefault(); ev.stopPropagation(); select(f.id); rows.get(f.id)?.el.focus(); } }
  });
  $('#queue-foot').addEventListener('click', ev => { if (ev.target.closest('[data-filter-weg]')) clear(); });
  $('#q-falten').onclick = () => Groups.foldAll(!Groups.nodesOf().every(n => Groups.istZu(n.k)));
  /** `menue` = ohne das, was der Umschalter schon zeigt. */
  function entries(asMenu = false) {
    const tally = fn => { const m = new Map(); for (const f of state.files) { const k = fn(f); m.set(k, (m.get(k) || 0) + 1); } return m; };
    const st = tally(status), co = tally(codec), or = tally(f => dirname(f.path)), fa = tally(f => f.farbe || ''), tick = (on, t) => `${on ? '✓ ' : ''}${t}`;
    st.set('offen', (st.get('offen') || 0) + (st.get('laeuft') || 0));
    const only = (k, value, text, n) => ({ label: tick(F[k] === value, text), off: !n && F[k] !== value, fn: () => set({ [k]: F[k] === value ? '' : value }) });
    return [
      ...Object.entries(Groups.KINDS).map(([k, t]) => ({ label: tick(S.app.gruppe === k, t), fn: () => groupBy(k) })), '-',
      ...(asMenu ? Groups.foldEntries() : []), '-',
      { label: 'Alles zeigen', off: !on(), fn: clear }, '-',
      ...Object.entries(ONLY).filter(([k]) => !asMenu || k === 'aus').map(([k, t]) => only('status', k, t.replace('{}', st.get(k) || 0), st.get(k) || 0)), '-',
      ...(co.size > 1 || F.format ? [...co].sort().map(([c, n]) => only('format', c, `Nur ${c.toUpperCase()} (${n})`, n)) : []), '-',
      ...(or.size > 1 || F.ordner ? [...or].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([o, n]) => only('ordner', pathKey(o), `Nur Ordner „${basename(o) || o}“ (${n})`, n)) : []), '-',
      ...[...fa].filter(([k]) => QueueView.COLORS[k]).map(([k, n]) => only('farbe', k, `Nur Farbe ${QueueView.COLORS[k]} (${n})`, n)),
    ];
  }
  $('#q-filter-btn').onclick = ev => { const r = ev.currentTarget.getBoundingClientRect(); menu(r.left, r.bottom + 4, entries(true), !byMouse); };
  const focusSearch = () => { if (currentArea !== 'video') showArea('video'); $('#q-filter').hidden = false; $('#q-suche').focus(); $('#q-suche').select(); };
  Palette.source(() => state.files.length > 1 ? [{ group: 'Warteschlange', text: 'Liste filtern', hints: 'suchen Name Ordner', key: Shortcuts.show('filter'), fn: focusSearch },
    ...entries().filter(x => x !== '-' && !x.off && !x.label.startsWith('✓')).map(x => ({ group: 'Liste filtern', text: x.label, fn: x.fn }))] : []);
  return { STATUS, on, matches, status, codec, paint, emptyHint, clear, focusSearch };
})();
