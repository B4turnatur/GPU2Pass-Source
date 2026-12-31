// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – die Warteschlange so zeigen, wie man sie braucht: Karten, kompakt oder Raster, eigene Angaben, Farbe, Notiz, Vorrang,
// Vorher/Nachher-Bild am Ergebnis und geschätzte Dauer.
'use strict';
const QueueView = (() => {
  const KINDS = { karten: 'Karten', kompakt: 'Kompakt', raster: 'Raster', details: 'Details' };
  /** Die große Ansicht merkt sich ihre eigene Art, die schmale Spalte bleibt, wie sie war. */
  const kindNow = () => { const a = S.app[document.body.classList.contains('liste-gross') ? 'liste_gross_art' : 'liste_ansicht']; return KINDS[a] ? a : 'karten'; };
  /** Bei fertigen vorher → nachher, Einheit nur einmal, damit es in die schmale Spalte passt. */
  function sizeOf(f) {
    const r = f.result;
    if (f.status !== 'done' || !counts(r, f.job?.mode, f.job)) return fmtBytes(f.info.size);
    const short = n => { const t = fmtBytes(n), [z, e] = t.split(' '), w = n / 1048576; return e === 'MB' && w >= 10 ? [fmtNum(w, 0), e] : [z, e]; }, [a, ea] = short(r.in_bytes), [b, eb] = short(r.out_bytes);
    return ea === eb ? `${a} → ${b} ${eb}` : `${a} ${ea} → ${b} ${eb}`;
  }
  /** Angaben unter dem Namen: [Beschriftung, Wert]. '' = hier unbekannt, dann fällt es weg. */
  const INFO = {
    aufloesung: ['Auflösung und Bildrate', f => `${f.info.height}p${Math.round(f.info.fps) || ''}`],
    format: ['Format', f => f.info.codec.toUpperCase()],
    groesse: ['Größe', sizeOf],
    bitrate: ['Bitrate', f => f.info.bitrate > 0 ? `${fmtNum(f.info.bitrate / 1e6)} Mbit/s` : ''],
    dauer: ['Länge', f => f.info.duration > 0.1 ? fmtTime(f.info.duration, 0) : ''],
    ton: ['Ton', f => f.info.audio.length ? f.info.audio.map(a => a.codec.toUpperCase()).join('+') : 'kein Ton'],
    ordner: ['Ordner', f => basename(dirname(f.path))],
  };
  const COLORS = { rot: 'Rot', orange: 'Orange', gelb: 'Gelb', gruen: 'Grün', blau: 'Blau', violett: 'Violett' };
  const PRIORITY = { 1: 'Zuerst', 0: 'Normal', '-1': 'Zuletzt' };
  const FIXED = ['ordner']; // eigene Namen, nicht übersetzen
  const meta = f => S.app.liste_spalten.filter(k => INFO[k]).map(k => { const v = INFO[k][1](f); return v && `<span${FIXED.includes(k) ? ' translate="no"' : ''}>${esc(v)}</span>`; }).filter(Boolean).join(' · ');
  /** Kleine Zeichen in der Zeile: Vorrang und Notiz. */
  const badge = f => (f.vorrang ? `<span class="q-tag" title="${f.vorrang > 0 ? 'Kommt vor allen anderen dran' : 'Kommt nach allen anderen dran'}">${f.vorrang > 0 ? '↑ zuerst' : '↓ zuletzt'}</span>` : '') +
    (f.notiz ? `<span class="q-tag q-notiz" translate="no" title="${esc(f.notiz)}">✎ ${esc(f.notiz)}</span>` : '');
  /** Die nächste Datei: höchster Vorrang, bei gleichem die Reihenfolge der Liste. */
  const nextOf = l => l.reduce((a, f) => !a || (f.vorrang || 0) > (a.vorrang || 0) ? f : a, null);
  function apply() {
    const box = $('#queue-list');
    for (const k of Object.keys(KINDS)) box.classList.toggle(k, kindNow() === k);
  }
  function setKind(kind) { S.app[Groups.large() ? 'liste_gross_art' : 'liste_ansicht'] = kind; saveSettings(); apply(); renderQueue(); }

  // ───────── Details: eine Zeile je Datei, Spalten zum Sortieren ─────────
  /** Schlüssel → [Überschrift, Wert]. Welche Spalten Platz haben, entscheidet style.css. */
  const DETAIL = { name: ['Name'], stand: ['Stand'], groesse: ['Größe', sizeOf], spart: ['Gespart', f => { const r = f.result; return f.status === 'done' && counts(r, f.job?.mode, f.job) ? pctChange(r.out_bytes, r.in_bytes) : ''; }], laenge: ['Länge', INFO.dauer[1]],
    format: ['Format', INFO.format[1]], bild: ['Bild', INFO.aufloesung[1]], datum: ['Aufnahme', f => { const t = Groups.time(f); return t ? dayFormat().format(t) : ''; }] };
  const dayFormat = () => dayFormat[Language.locale] ||= new Intl.DateTimeFormat(Language.locale, { day: '2-digit', month: '2-digit', year: 'numeric' }); // je Zeile neu gebaut kostete es bei 1000 Dateien 40 ms
  /** „1,3 → 0,4 MB“: das Vorher fällt in schmalen Spalten weg. */
  const value = (k, f) => esc(DETAIL[k][1](f)).replace(/^(.* → )/, '<span class="d-vor">$1</span>');
  const row = (f, name, { st, cls, tag: badge, live }) => (st = cls === 'ok' && DETAIL.spart[1](f) ? [f.result.replaced ? 'Ersetzt' : 'Fertig', f.result.smart && `${scoreText(f.result.smart, f.result.smart.vmaf_mean)}`].filter(Boolean).join(' · ') : st, `${f.farbe && COLORS[f.farbe] ? `<i class="q-farbe" data-farbe="${f.farbe}" title="${COLORS[f.farbe]}"></i>` : ''}<div class="q-bild"></div><div class="q-name" translate="no" title="${esc(f.path)}">${name}</div>` +
    `<div class="q-state d-stand ${live ? 'run' : cls}" title="${live ? '' : esc(st)}">${live ? '' : badge + (st === 'Bereit' && Potential.badge(f) || esc(st))}</div>${Object.keys(DETAIL).slice(2).map(k => `<div class="d-${k}">${value(k, f)}</div>`).join('')}` +
    (live ? '<div class="q-bar"><i></i></div>' : '<button class="q-x" tabindex="-1" title="Aus der Liste nehmen" aria-label="Aus der Liste nehmen">×</button>'));
  const columnHead = Object.assign(document.createElement('div'), { className: 'd-kopf' });
  columnHead.setAttribute('role', 'presentation');
  columnHead.innerHTML = Object.entries(DETAIL).map(([k, [t]]) => `<button type="button" class="d-${k}" data-spalte="${k}" tabindex="-1" title="Danach sortieren"><span>${t}</span></button>`).join('');
  columnHead.addEventListener('click', ev => { const k = ev.target.closest('[data-spalte]')?.dataset.spalte; if (k) { ev.stopPropagation(); Groups.byColumn(k); } });
  function paintHead() {
    const s = Groups.sortState();
    for (const b of columnHead.children) { const on = s?.k === b.dataset.spalte; b.classList.toggle('auf', on && s.dir > 0); b.classList.toggle('ab', on && s.dir < 0); }
    if (Groups.large()) setTimeout(() => { if (state.files.some(f => Groups.time(f) === undefined)) Groups.readTimes(); }, 0);
    return columnHead;
  }

  // ───────── Spalten wählen ─────────
  const ds = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-spalten' });
  ds.setAttribute('aria-labelledby', 'spalten-titel');
  document.body.append(ds);
  function paintColumns() {
    const l = [...S.app.liste_spalten.filter(k => INFO[k]), ...Object.keys(INFO).filter(k => !S.app.liste_spalten.includes(k))];
    ds.innerHTML = `<div class="dlg-head"><h2 id="spalten-titel">Angaben in der Liste</h2><button class="btn small" data-close>Schließen</button></div>
      <div class="leiste-liste">${l.map((k, i) => { const on = S.app.liste_spalten.includes(k), n = S.app.liste_spalten.length; return `<div data-k="${k}"><b>${INFO[k][0]}</b>${on ? `<button class="icon mini" data-um="-1" aria-label="Weiter nach vorn" title="Weiter nach vorn"${i ? '' : ' disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6" fill="none"/></svg></button><button class="icon mini" data-um="1" aria-label="Weiter nach hinten" title="Weiter nach hinten"${i < n - 1 ? '' : ' disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none"/></svg></button>` : ''}<label class="switch"><input type="checkbox" aria-label="${INFO[k][0]}"${on ? ' checked' : ''}><i></i></label></div>`; }).join('')}</div>
      <div class="row"><span>Ansicht</span><div class="seg tight" role="group" aria-label="Ansicht">${Object.entries(KINDS).map(([k, t]) => `<button data-art="${k}" class="${kindNow() === k ? 'on' : ''}" aria-pressed="${kindNow() === k}">${t}</button>`).join('')}</div></div>`;
  }
  const done = () => { saveSettings(); renderQueue(); paintColumns(); };
  ds.addEventListener('change', ev => { const k = ev.target.closest('[data-k]')?.dataset.k; if (!k) return; S.app.liste_spalten = ev.target.checked ? [...S.app.liste_spalten, k] : S.app.liste_spalten.filter(x => x !== k); done(); ds.querySelector(`[data-k=${k}] input`).focus(); });
  ds.addEventListener('click', ev => {
    if (ev.target.closest('[data-close]')) return ds.close();
    const by = ev.target.closest('[data-um]')?.dataset.um, k = ev.target.closest('[data-k]')?.dataset.k, kind = ev.target.closest('[data-art]')?.dataset.art;
    if (kind) { setKind(kind); paintColumns(); ds.querySelector(`[data-art=${kind}]`).focus(); }
    if (by) { const l = S.app.liste_spalten, i = l.indexOf(k), j = i + +by; if (l[j] === undefined) return; [l[i], l[j]] = [l[j], l[i]]; done(); (ds.querySelector(`[data-k=${k}] [data-um="${by}"]:not(:disabled)`) || ds.querySelector(`[data-k=${k}] input`)).focus(); }
  });
  const columnsNow = () => { if ($('dialog[open]')) return; paintColumns(); ds.showModal(); };

  // ───────── Notiz, Farbe, Vorrang ─────────
  const dm = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-merk' });
  dm.setAttribute('aria-labelledby', 'merk-titel');
  document.body.append(dm);
  let target = [];
  function remember(files) {
    if ($('dialog[open]') || !files.length) return;
    target = files;
    const same = k => files.every(f => (f[k] || '') === (files[0][k] || '')) ? files[0][k] : undefined, color = same('farbe'), priority = same('vorrang') || 0, note = same('notiz');
    dm.innerHTML = `<h2 id="merk-titel">Notiz, Farbe, Vorrang</h2><p>${files.length === 1 ? `<b translate="no">${esc(files[0].info.name)}</b>` : `Gilt für ${nFiles(files.length)}.`}</p>
      <div class="row col"><span>Notiz</span><textarea id="merk-notiz" rows="2" maxlength="200" placeholder="${note === undefined && files.length > 1 && files.some(f => f.notiz) ? 'Unterschiedlich. Eintippen ersetzt alle.' : 'z. B. für Paul'}">${esc(note || '')}</textarea></div>
      <div class="row"><span>Farbe</span><div class="farben" id="merk-farbe" role="group" aria-label="Farbe"><button data-v="" title="Keine" aria-label="Keine" class="${color ? '' : 'on'}">×</button>${Object.entries(COLORS).map(([k, t]) => `<button data-v="${k}" title="${t}" aria-label="${t}" class="${color === k ? 'on' : ''}"></button>`).join('')}</div></div>
      <div class="row"><span>Reihenfolge beim Verarbeiten</span><div class="seg tight" id="merk-vor" role="group" aria-label="Reihenfolge beim Verarbeiten">${['1', '0', '-1'].map(k => `<button data-v="${k}" class="${String(priority) === k ? 'on' : ''}">${PRIORITY[k]}</button>`).join('')}</div></div>
      <div class="dlg-foot"><button class="btn" data-zu>Abbrechen</button><button class="btn primary" data-los>Übernehmen</button></div>`;
    dm.dataset.n = '';
    dm.showModal();
    $('#merk-notiz').focus();
  }
  dm.addEventListener('input', () => { dm.dataset.n = '1'; });
  dm.addEventListener('click', ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    if ('zu' in b.dataset) return dm.close();
    if ('v' in b.dataset) return [...b.parentElement.children].forEach(x => x.classList.toggle('on', x === b));
    const color = $('#merk-farbe .on')?.dataset.v || '', priority = +$('#merk-vor .on')?.dataset.v || 0, note = $('#merk-notiz').value.trim();
    for (const f of target) { f.farbe = color; f.vorrang = priority; if (dm.dataset.n || target.length === 1) f.notiz = note; }
    dm.close();
    render();
  });
  const chosen = () => many() ? picked() : cur() ? [cur()] : [];

  // ───────── Wie lange dauert es? ─────────
  /** Schätzung in Sekunden aus dem Verlauf: Bildpunkte je Sekunde bei gleicher Art und gleichem Format. null = noch keine Erfahrung. */
  function estimate(files, entries = hist) {
    let sum = 0;
    for (const f of files) {
      const C = cfg(f), l = entries.filter(h => h.w > 0 && h.s > 1 && h.m === C.mode && (h.z === C.video.codec || !['smart', 'simple'].includes(C.mode))).slice(0, 12);
      if (!l.length) return null;
      sum += workOf(f) / (l.reduce((a, h) => a + h.w, 0) / l.reduce((a, h) => a + h.s, 0));
    }
    return sum;
  }

  // ───────── Vorher/Nachher am Ergebnis ─────────
  let pictureFor = '', timer = 0;
  const pictures = new Map(); // Ergebnis → [vorher, nachher]
  function comparisonPicture(f) {
    const box = $('#res-bild');
    clearTimeout(timer);
    if (!box || !f) return;
    const k = `${f.result.outputs[0]}|${f.result.out_bytes}`, show = l => { box.innerHTML = '<i></i><i></i><b>vorher</b><b>nachher</b>'; l.forEach((x, i) => { box.children[i].style.backgroundImage = `url(${x})`; }); box.hidden = false; };
    pictureFor = k;
    if (pictures.has(k)) return show(pictures.get(k));
    if (state.running || extra.current) return; // jetzt braucht die Arbeit die Karte
    timer = setTimeout(async () => {
      try {
        const c = compareData(f), i = await invoke('probe', { path: c.b }), t = Math.max(0, i.duration / 2), fps = i.fps || c.fpsA;
        const [a, b] = await Promise.all([invoke('frame', { path: c.a, t: Math.max(0, c.map(t)), fps: c.fpsA }), invoke('frame', { path: c.b, t, fps })]);
        // Originale mit Zuschnitt oder Drehung gleich mitdrehen, sonst passen die Hälften nicht zusammen
        const small = async (p, geo) => { const s = await cmpSide(p, geo), n = document.createElement('canvas'); n.width = 320; n.height = Math.round(320 * s.height / s.width); n.getContext('2d').drawImage(s, 0, 0, n.width, n.height); return n.toDataURL('image/jpeg', .85); };
        pictures.set(k, await Promise.all([small(a, c.geo), small(b, null)]));
        if (pictures.size > 40) pictures.delete(pictures.keys().next().value);
        if (pictureFor === k && $('#res-bild') === box) show(pictures.get(k));
      } catch { /* ohne Bild geht es auch */ }
    }, 500);
  }
  Palette.source(() => [
    ...Object.entries(KINDS).map(([k, t]) => ({ group: 'Warteschlange', text: `Ansicht: ${t}`, hints: 'Liste Darstellung', info: kindNow() === k ? 'aktiv' : '', fn: () => setKind(k) })),
    { group: 'Warteschlange', text: 'Angaben in der Liste …', hints: 'Spalten Bitrate Ordner Länge', fn: columnsNow },
    chosen().length && { group: 'Warteschlange', text: 'Notiz, Farbe, Vorrang …', hints: 'Priorität markieren', fn: () => remember(chosen()) },
  ].filter(Boolean));
  apply();
  return { COLORS, kindNow, row, paintHead, meta, badge, nextOf, apply, estimate, comparisonPicture,
    fileEntries: f => [{ label: 'Notiz, Farbe, Vorrang …', fn: () => remember([f]) }], selectionEntries: () => [{ label: 'Notiz, Farbe, Vorrang …', fn: () => remember(picked()) }],
    listEntries: () => [...Object.entries(KINDS).map(([k, t]) => ({ label: `${kindNow() === k ? '✓ ' : ''}Ansicht: ${t}`, fn: () => setKind(k) })), Groups.toggleHeight(), { label: 'Angaben in der Liste …', fn: columnsNow }] };
})();
