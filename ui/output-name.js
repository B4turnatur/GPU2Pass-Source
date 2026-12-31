// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – name of the output: suffix (".g2p") or a whole pattern ("{ordner} {nr}") with placeholders. Stored in the setting `out.suffix`.
// Texts without the newer placeholders stay a suffix behind the old name (see isWholeName()).
'use strict';
const OutputName = (() => {
  /** Placeholders: [German, English, explanation, value]. `x` = { f, C, nr } */
  const FIELDS = [
    ['name', 'name', 'Name der Quelle', x => stem(x.f.path)],
    ['ordner', 'folder', 'Name des Ordners, in dem die Quelle liegt', x => basename(dirname(x.f.path))],
    ['aufnahme', 'recorded', 'Datum der Aufnahme, sonst das der Datei', x => x.f.aufnahme === undefined ? '…' : dayOf(x.f.aufnahme)],
    ['datum', 'date', 'Datum von heute', () => dayOf(Date.now())],
    ['aufloesung', 'resolution', 'Auflösung des Ergebnisses, z. B. 1080p', x => { const h = height(x.f, x.C); return h ? `${h}p` : ''; }],
    ['bildrate', 'fps', 'Bilder je Sekunde des Ergebnisses', x => String(Math.round(frameRate(x.f, x.C)) || '')],
    ['nr', 'no', 'Fortlaufende Nummer: 001, 002 …', x => String(x.nr).padStart(3, '0')],
    ['codec', 'codec', 'Videoformat, z. B. av1', x => formatWord(x.C)],
    ['ziel', 'goal', 'Dein Ziel, z. B. vmaf93', x => targetWord(x.C)],
  ];
  const MAX = 200; // Windows allows 255 characters, on top come the extension, "(2)" and the names of temporary files
  const dayOf = t => t > 0 ? new Date(t).toLocaleDateString('sv-SE') : '';
  const field = n => FIELDS.find(([de, en]) => de === n.toLowerCase() || en === n.toLowerCase());
  const uses = (pattern, name) => [...pattern.matchAll(/\{(\w+)\}/g)].some(m => field(m[1])?.[0] === name);
  /** Is the text the whole name? Yes with {name}, or if it contains one of the newer placeholders and does not start like a suffix ("_{nr}"). */
  const isWholeName = pattern => uses(pattern, 'name') || /^[^\s._\-(\[+~]/.test(pattern) && ['ordner', 'aufnahme', 'aufloesung', 'bildrate', 'nr'].some(n => uses(pattern, n));

  function height(f, C) {
    const [w, h] = outDims(f, geoFor(f, C)), will = VIRT.scaleOk(C) ? C.video.scale_h : 0;
    const next = will > 0 && will < h ? will : h;
    return next > 0 ? Math.round(Math.min(next, w * next / h)) : 0; // a portrait video is called "1080p" too
  }
  const frameRate = (f, C) => ['simple', 'join'].includes(C.mode) && C.video.fps || f.info.fps;

  /** What Windows does not allow in names: special characters, a dot or space at the end, device names like CON. */
  function clean(name) {
    let s = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = `_${s}`;
    return s;
  }
  /** Fill in placeholders. Unknown ones stay the way they are. */
  const fill = (pattern, x) => pattern.replace(/\{(\w+)\}/g, (whole, n) => { const e = field(n); return e ? e[3](x) : whole; });
  /** Name of the output without extension. `fallback` = suffix in case none is set. */
  function name(f, C, nr = f.nr || (uses(C.out.suffix, 'nr') ? previewNumber(f) : 1), fallback = '') {
    const old = stem(f.path), text = clean(fill(C.out.suffix, { f, C, nr }));
    if (!isWholeName(C.out.suffix)) return old + (text || fallback);
    const s = clean(text.replace(/\s{2,}/g, ' ').trimStart().slice(0, MAX));
    return /[^_\s.-]/.test(s) ? s : old + (fallback || '.g2p'); // nothing readable left
  }
  /** Only for the display: which number among the open files it is. When processing, nextNumber() assigns the real one. */
  function previewNumber(f) {
    const l = Groups.orderCached().filter(x => !x.off && x.status !== 'done'), i = l.indexOf(f);
    return i < 0 ? 1 : i + 1 + (state.running ? state.run?.nr || 0 : 0);
  }

  /** How results of GPU2Pass can be recognised: the fixed text behind the name, up to the next placeholder. */
  function tagOf(pattern) {
    const m = uses(pattern, 'name') ? pattern.split(/\{name\}/i).slice(1).join('') : pattern;
    return isWholeName(pattern) && !uses(pattern, 'name') ? '' : m.replace(/\{[^}]*\}.*$/, '').toLowerCase();
  }

  // ───────── Before a file starts ─────────
  /** Only read the date of the recording if the pattern needs it. */
  async function fetchDate(f) {
    if (f.aufnahme !== undefined || f.dateBusy) return;
    f.dateBusy = true;
    const rev = f.rev;
    let t = null;
    try { const r = await callModule('liste', 'aufnahme', { pfad: f.path }); t = Date.parse(r.aufnahme) || r.datei || null; } catch (e) { log(f.info.name, String(e)); }
    f.dateBusy = false;
    if (f.rev === rev) f.aufnahme = t;
  }
  /** Get everything ready that the name needs. Numbers that already exist in the target folder are skipped. */
  async function prepare(f, run) {
    const C = cfg(f), pattern = C.out.suffix;
    if (uses(pattern, 'aufnahme')) { while (f.dateBusy) await sleep(30); await fetchDate(f); }
    if (!uses(pattern, 'nr')) return;
    for (let i = 0; i < 5000; i++) {
      f.nr = run.nr = (run.nr || 0) + 1;
      const job = buildJob(f), target = job.replace ? job.fallback_output : job.output;
      if (!['error', 'rename'].includes(C.out.on_exists) || run.outs.has(pathKey(target)) || !await invoke('file_exists', { path: target })) return;
    }
  }

  // ───────── Display in the settings ─────────
  const box = $('#name-felder');
  box.innerHTML = FIELDS.map(([de, en, text]) => `<button type="button" class="btn small" data-feld="${de}" data-en="${en}" title="${esc(text)}"><span translate="no"></span></button>`).join('');
  function paintFields() { for (const b of box.children) b.firstElementChild.textContent = `{${Language.en ? b.dataset.en : b.dataset.feld}}`; }
  box.addEventListener('mousedown', ev => ev.preventDefault()); // keep the caret in the field
  box.addEventListener('click', ev => {
    const b = ev.target.closest('button'), n = $('#name-muster');
    if (!b) return;
    const [a, e] = document.activeElement === n ? [n.selectionStart, n.selectionEnd] : [n.value.length, n.value.length], text = b.textContent;
    n.value = n.value.slice(0, a) + text + n.value.slice(e);
    n.dispatchEvent(new Event('input', { bubbles: true }));
    n.focus();
    n.setSelectionRange(a + text.length, a + text.length);
  });
  window.addEventListener('language', paintFields);
  paintFields();

  /** Notes below the example: what is wrong with the pattern. */
  function warning(C) {
    const pattern = C.out.suffix, out = [], foreign = [...pattern.matchAll(/\{([^{}]*)\}/g)].map(m => m[0]).filter(m => !field(m.slice(1, -1)));
    if (/[<>:"/\\|?*]/.test(pattern)) out.push('Zeichen wie : / ? * sind in Dateinamen nicht erlaubt und werden zu _.');
    if (foreign.length) out.push(`Unbekannter Platzhalter: ${foreign.join(', ')}`);
    if (C.mode === 'join' || replaces(C)) return out;
    const l = state.files.filter(f => !f.off && f.status !== 'done' && cfg(f) === C).slice(0, 300), names = new Map();
    for (const f of l) { const j = targetOf(f, C); names.set(j, (names.get(j) || 0) + 1); }
    const same = [...names.values()].reduce((a, n) => a + (n > 1 ? n : 0), 0);
    if (same) out.push(`${same} Dateien bekämen denselben Namen. Ab der zweiten kommt „(2)“, „(3)“ … dahinter.`);
    if (l.some(f => targetOf(f, C) === pathKey(f.path))) out.push('So hieße die neue Datei wie das Original. Bitte ergänze etwas oder wähle einen anderen Ordner.');
    return out;
  }
  const targetOf = (f, C) => pathKey(`${targetDir(f, C)}\\${name(f, C)}.${extOf(C)}`);
  function paint(C, f) {
    const l = warning(C), n = $('#name-warnung');
    n.hidden = !l.length;
    const text = l.join('\n');
    if (n.dataset.t !== text) { n.dataset.t = text; n.textContent = text; }
    if (f && uses(C.out.suffix, 'aufnahme') && f.aufnahme === undefined && !f.dateBusy) fetchDate(f).then(syncForm);
  }
  return { name, tagOf, uses, isWholeName, clean, prepare, paint };
})();
