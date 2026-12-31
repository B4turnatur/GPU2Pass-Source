// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – everything around the list: undo, dialogs, history, disk space, watched folders,
// searching and saving the settings, look, pictures and waveform in the timeline.
'use strict';

// ───────── Undo / redo (cuts, crop, file list) ─────────
// One step = state of the list before it. `drop` = files that disappear again when going back (because the step brought them);
// everything else that arrived in the meantime (for example from a watched folder) stays.
const steps = { undo: [], redo: [] };
const snap = () => ({ sel: state.sel, pick: [...picks.ids], files: state.files.map(f => ({ f, segs: clone(f.segs), act: f.act, geo: clone(f.geo), off: f.off, rev: f.rev || 0 })) });
function mark(label) {
  const step = { label, snap: snap(), drop: new Set(), redo: steps.redo };
  steps.undo.push(step);
  if (steps.undo.length > 100) steps.undo.shift();
  steps.redo = [];
  return step;
}
/** Nothing has changed after all: take the step away again. */
function unmark(step) {
  if (steps.undo.at(-1) !== step) return;
  steps.undo.pop();
  steps.redo = step.redo;
  paintUndo();
}
function goStep(from, to, word) {
  if (drag || crop.drag) return;
  const step = steps[from].at(-1);
  if (step?.datei) return Files.undoFiles(step); // this one was about the files themselves
  steps[from].pop();
  if (!step) return toast(`Nichts zum ${word === 'Rückgängig' ? 'Rückgängigmachen' : 'Wiederholen'}.`);
  const what = snap(), old = new Set(state.files), inSnap = new Set(step.snap.files.map(x => x.f));
  const extra = state.files.filter(f => !inSnap.has(f) && (!step.drop.has(f) || f.status === 'running'));
  for (const x of step.snap.files) {
    const f = x.f;
    if (!old.has(f) && f.status === 'queued' && !working()) f.status = 'ready';
    if (f.status === 'running' || x.rev !== (f.rev || 0)) continue; // is being processed or was replaced: do not touch
    if (JSON.stringify([f.segs, f.geo]) !== JSON.stringify([x.segs, x.geo])) { f.segs = clone(x.segs); f.geo = clone(x.geo); touched(f); }
    f.act = x.act;
    f.off = x.off;
  }
  const jobs = swapJobs(step.jobs);
  state.files = [...step.snap.files.map(x => x.f), ...extra];
  steps[to].push({ label: step.label, snap: what, jobs, drop: new Set(state.files.filter(f => !old.has(f))) });
  const sel = byId(step.snap.sel) ? step.snap.sel : cur() ? state.sel : state.files[0]?.id ?? null;
  picks.ids = new Set(step.snap.pick);
  if (sel !== state.sel || !cur()) select(sel, true); else render();
  toast(`${word}: ${step.label}`);
}
function undo() { goStep('undo', 'redo', 'Rückgängig'); }
function redo() { goStep('redo', 'undo', 'Wiederholt'); }
function paintUndo() {
  for (const [id, list, word] of [['#c-undo', steps.undo, 'Rückgängig'], ['#c-redo', steps.redo, 'Wiederholen']]) {
    $(id).disabled = !list.length;
    $(id).title = `${word}${list.length ? `: ${list.at(-1).label}` : ''} (Strg+${word === 'Rückgängig' ? 'Z' : 'Y'})`;
  }
}
$('#c-undo').onclick = undo;
$('#c-redo').onclick = redo;

// ───────── Dialogs ─────────
/** Question; returns true if the highlighted button was pressed. */
function ask({ title, text, ok, cancel = 'Abbrechen', bad = false, careful = false }) { // careful = Enter declines (the question came unexpectedly)
  MiniWindow.close(); // in the small window the question would be cut off
  const d = $('#dlg-ask'), [no, yes] = d.querySelectorAll('button');
  if (d.open) { d.close('0'); ask.done(false); }
  d.querySelector('h2').textContent = title;
  d.querySelector('p').textContent = text;
  no.textContent = cancel;
  yes.textContent = ok;
  yes.classList.toggle('stop', bad);
  d.returnValue = '0';
  d.showModal();
  (careful ? no : yes).focus();
  // The event "close" only comes with the next drawn frame (never while the window is covered), so the buttons answer right away
  return new Promise(res => { ask.done = res; d.addEventListener('close', () => res(d.returnValue === '1'), { once: true }); });
}
$('#dlg-ask').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) { $('#dlg-ask').close(b.dataset.r); ask.done(b.dataset.r === '1'); } });
/** A click beside the dialog? On its empty edge `ev.target` is the dialog itself too, so the position decides. */
const isOutside = (d, ev) => { const r = d.getBoundingClientRect(); return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom; };
$$('dialog').forEach(d => d.addEventListener('click', ev => { if (ev.target.closest('[data-close]')) d.close(); }));
/**
 * Every window, also those created later, closes on a click beside it just like with Esc. Two exceptions, then it shakes briefly: it is working
 * right now (the window rejects "cancel"), or somebody typed something that would be lost. Esc and the buttons still work then.
 */
{
  let pressedIn = null; // mouse button pressed beside it as well, otherwise selecting text beyond the edge would close it
  const typed = new WeakSet(), isText = n => n.matches?.('textarea, input:is([type=text], [type=number], [type=time], :not([type]))');
  document.addEventListener('pointerdown', ev => { const d = ev.target; pressedIn = d.localName === 'dialog' && d.open && isOutside(d, ev) ? d : null; }, true);
  document.addEventListener('click', ev => {
    const d = ev.target;
    if (d !== pressedIn || !d.open || !isOutside(d, ev)) return;
    if (!typed.has(d)) d.requestClose();
    if (d.open && !matchMedia('(prefers-reduced-motion: reduce)').matches) d.animate([{ translate: '0' }, { translate: '-6px' }, { translate: '5px' }, { translate: '0' }], 180);
  });
  document.addEventListener('input', ev => { const d = isText(ev.target) && ev.target.closest('dialog'); if (d) typed.add(d); }, true);
  document.addEventListener('close', ev => { // does not bubble, hence the capture phase
    const d = ev.target;
    if (d.localName !== 'dialog') return;
    typed.delete(d);
    if (d.contains($('#toast'))) document.body.append($('#toast')); // the message stays readable when its window closes
  }, true);
}

const KEYS = [
  ['Abspielen', [['{play}', 'Abspielen / Pause'], ['← →', 'ein Bild zurück / vor'], ['Umschalt + ← →', 'eine Sekunde'], ['↑ ↓', 'nächstes / voriges Keyframe'], ['Pos1 / Ende', 'zum Anfang / Ende des Bereichs'], ['{ton}', 'Ton an / aus'], ['+ / -', 'lauter / leiser'], ['{vollbild}', 'Vollbild (auch F11 oder Doppelklick)'], ['L', 'Bereich wiederholen']]],
  ['Schneiden', [['{anfang}/{ende}', 'Bereich beginnt / endet hier'], ['{teilen}', 'Bereich teilen'], ['Entf', 'Bereich löschen'], ['{zuschnitt}', 'Zuschneiden und drehen'], ['B', 'gedrückt halten: Bild ohne Farbe und Effekte'], ['Mausrad', 'Zeitleiste zoomen (Umschalt: verschieben)'], ['Strg + Z / Y', 'Rückgängig / Wiederholen']]],
  ['Liste', [['{start}', 'starten'], ['{pause}', 'Pause / Weiter'], ['{dateien}', 'Dateien auswählen'], ['{ordner}', 'Ordner auswählen'], ['{filter}', 'Liste filtern'], ['{umbenennen}', 'umbenennen: Datei, Auswahl oder Ordner'], ['Strg + Klick', 'einzelne dazu oder weg'], ['Umschalt + Klick', 'von bis auswählen (mit Tasten: Umschalt + ↑ ↓)'], ['Strg + A', 'alle auswählen'], ['Leertaste', 'Auswahl auslassen / mitmachen'], ['Entf', 'Auswahl aus der Liste nehmen'], ['Strg + Entf', 'Datei in den Papierkorb (mit Rückfrage)'], ['Eingabe', 'Datei oder Ordner öffnen'], ['Rücktaste', 'eine Ebene höher'], ['Strg + X / V', 'ausschneiden / einfügen, auch aus dem Windows-Explorer'], ['F5', 'Ordner aktualisieren'], ['Esc', 'Mehrfachauswahl aufheben'], ['Alt + ↑ ↓', 'Auswahl oder Ordner nach oben / unten'], ['← →', 'Ordner zu- / aufklappen'], ['{probe}', 'Probe ab dem Zeiger'], ['{vergleich}', 'mit dem Original vergleichen'], ['Strg + C', 'kopieren (von Fertigen das Ergebnis)'], ['Rechtsklick', 'alles Weitere zur Datei']]],
  ['Fenster', [['Strg + K', 'alles suchen und ausführen'], ['Strg + 1 bis 9', 'Arbeitsbereich wechseln'], ['Strg + ,', 'Einstellungen'], ['{einstellung}', 'Einstellung suchen'], ['{verlauf}', 'Verlauf'], ['{klein}', 'kleines Fenster'], ['F1', 'diese Übersicht'], ['Esc', 'schließen']]],
  ['Im Vergleich', [['1 / 2 / 3', 'Schieber / nebeneinander / Unterschied'], ['0', 'einpassen'], ['Mausrad', 'zoomen'], ['← →', 'Bild für Bild'], ['X', 'Original oder Ergebnis ganz zeigen'], ['T', 'Ton vom Original oder Ergebnis'], ['L', 'Stelle wiederholen'], [', / .', 'langsamer / schneller'], ['M', 'Ton an / aus'], ['+ / -', 'lauter / leiser'], ['F', 'Vollbild']]],
];
/** {id} in KEYS = a key that can be changed (shortcuts.js). */
function paintKeys() {
  if (Shortcuts.paint()) return;
  // Areas announce their keys themselves (addArea → keys); the open area comes first
  const ownOnes = areas.filter(a => a.keys).map(a => [a.name, typeof a.keys === 'function' ? a.keys() : a.keys]), here = area()?.name;
  const all = [...ownOnes, ...KEYS.filter(([n]) => !ownOnes.some(e => e[0] === n))].sort((a, b) => (b[0] === here) - (a[0] === here));
  $('#keys-body').innerHTML = all.map(([name, list]) => `<section><h3>${name}</h3>${list.map(([k, t]) => `<div><kbd>${esc(k.replace('}/{', '} / {').replace(/\{(\w+)\}/g, (_, id) => Shortcuts.show(id).replaceAll('+', ' + ')))}</kbd><span>${t}</span></div>`).join('')}</section>`).join('');
}
function showKeys() { paintKeys(); $('#dlg-keys').showModal(); }

// ───────── History ─────────
const KEY_HIST = 'gpu2pass.history.v1', KEY_SUM = 'gpu2pass.saved.v1', HIST_MAX = 2000;
let hist = load(KEY_HIST), histSum = load(KEY_SUM);
if (!Array.isArray(hist)) hist = [];
if (!isObj(histSum)) histSum = { files: 0, in: 0, out: 0 };
/** Remember a finished job. The sum is kept separately, so that it is still right after the list has been shortened. */
function remember(src, r, mode, job) {
  const fair = counts(r, mode, job);
  hist.unshift({ t: Date.now(), n: src.name, p: src.path, o: r.outputs?.[0] || '', i: r.in_bytes, b: r.out_bytes, s: r.seconds, m: mode, [{ ssimu2: 'u', cvvdp: 'j' }[r.smart?.metric] || 'v']: r.smart?.vmaf_mean, f: fair, x: !!r.discarded, c: src.codec, z: job?.codec, w: Math.round(src.w || 0) || undefined }); // c, z = format before and after; w = effort for the time estimate; u = score in SSIMULACRA 2 instead of v, j = in CVVDP
  if (hist.length > HIST_MAX) hist.length = HIST_MAX;
  if (!r.discarded) histSum.files++;
  if (fair) { histSum.in += r.in_bytes; histSum.out += r.out_bytes; }
  store(KEY_HIST, hist);
  store(KEY_SUM, histSum);
  if ($('#dlg-history').open) paintHistory();
}
const KIND = { smart: 'Smart 2-Pass', simple: 'Encodet', copy: 'Geschnitten', audio: 'Ton', gif: 'GIF / WebP', join: 'Zusammengefügt' };
function paintHistory() {
  const saved = histSum.in - histSum.out, words = $('#hist-q').value.toLowerCase().split(/\s+/).filter(Boolean);
  $('#hist-sum').innerHTML = histSum.files ? `<b>${fmtBytes(Math.max(0, saved))}</b> gespart${histSum.in ? ` · ${fmtBytes(histSum.in)} → ${fmtBytes(histSum.out)}` : ''} · ${histSum.files} ${histSum.files === 1 ? 'Datei' : 'Dateien'}` : 'Hier steht später, was schon verarbeitet wurde und wie viel Platz das gespart hat.';
  const when = h => new Date(h.t).toLocaleString(Language.locale, { dateStyle: 'medium', timeStyle: 'short' });
  const hits = hist.map((h, i) => ({ h, i })).filter(({ h }) => { const t = `${h.n} ${h.p} ${h.o} ${when(h)} ${KIND[h.m] || ''} ${Language.t(KIND[h.m] || '')}`.toLowerCase(); return words.every(w => t.includes(w)); });
  $('#hist-list').innerHTML = hits.slice(0, 300).map(({ h, i }) => `<div class="hist-row"><div><b translate="no" title="${esc(h.p)}">${esc(h.n)}</b><span>${when(h)} · ${KIND[h.m] || ''}${h.s ? ` · ${fmtDur(h.s)}` : ''}${h.v ? ` · VMAF ${fmtNum(h.v)}` : h.u ? ` · SSIMU2 ${fmtNum(h.u)}` : h.j ? ` · CVVDP ${fmtNum(h.j, 2)}` : ''}</span></div>` +
    `<span class="hist-size">${h.x ? 'verworfen – nicht kleiner' : h.f ? `${fmtBytes(h.i)} → ${fmtBytes(h.b)} <b>${pctChange(h.b, h.i)}</b>` : fmtBytes(h.b)}</span>` +
    `${h.o && !h.x ? `<button class="btn small" data-show-i="${i}">Zeigen</button>` : ''}<button class="btn ghost small" data-add-i="${i}" title="Quelle noch einmal in die Liste legen">Einreihen</button></div>`).join('') +
    (hits.length > 300 ? `<p class="hint">… und ${hits.length - 300} weitere. Die Suche grenzt das ein.</p>` : '') || (hist.length ? '<p class="hint">Nichts gefunden.</p>' : '');
  $('#hist-clear').disabled = !hist.length;
}
function showHistory() { if ($('dialog[open]')) return; $('#hist-q').value = ''; paintHistory(); $('#dlg-history').showModal(); $('#hist-q').focus(); }
$('#btn-history').onclick = showHistory;
$('#hist-q').addEventListener('input', paintHistory);
$('#hist-list').addEventListener('click', ev => {
  const d = ev.target.dataset;
  if (d.showI) invoke('reveal', { path: hist[d.showI].o });
  if (d.addI) { $('#dlg-history').close(); addPaths([hist[d.addI].p]); }
});
$('#hist-clear').onclick = async () => {
  if (!await ask({ title: 'Verlauf löschen?', text: 'Die Liste und die Summe des gesparten Platzes werden gelöscht. Deine Videos bleiben unberührt.', ok: 'Löschen', bad: true })) return;
  hist = [];
  histSum = { files: 0, in: 0, out: 0 };
  store(KEY_HIST, hist);
  store(KEY_SUM, histSum);
  paintHistory();
};

// ───────── Is there enough disk space? ─────────
const driveOf = p => /^\\\\/.test(p) ? p.split('\\').slice(0, 4).join('\\') : p.slice(0, 2).toUpperCase();
/** The output gets about this big at most. */
function guessSize(f) {
  const C = cfg(f), len = keptLen(f), src = f.info.size * Math.min(1, len / f.info.duration), at = mbit => len * mbit * 1e6 / 8;
  if (C.mode === 'smart') return { percent: src * C.smart.percent / 100, size: C.smart.size_mb * 1048576, bitrate: at(C.smart.bitrate + 0.3) }[C.smart.target] ?? src;
  if (C.mode === 'simple') return { size: C.video.size_mb * 1048576, bitrate: at(C.video.bitrate + 0.3) / (C.video.speed || 1) }[C.video.rc] ?? src;
  return src;
}
async function enoughSpace(files, join, quiet) {
  if (!has('free_space')) return true;
  const drives = new Map();
  for (const f of join ? files.slice(0, 1) : files) {
    const dir = dirname(buildJob(f).output), need = join ? files.reduce((a, x) => a + x.info.size, 0) : guessSize(f), d = drives.get(driveOf(dir)) || { dir: dirname(f.path), sum: 0 };
    // When replacing, every original is freed right after: only the largest file needs room twice
    if (replaces(cfg(f)) && !join) d.sum = Math.max(d.sum, need); else d.sum += need;
    if (driveOf(f.path) !== driveOf(dir)) d.dir = cfg(f).out.dir;
    drives.set(driveOf(dir), d);
  }
  for (const [name, d] of drives) {
    let free;
    try { free = await invoke('free_space', { path: d.dir }); } catch { continue; } // unknown: do not get in the way
    if (!(free >= 0) || free > d.sum * 1.05) continue;
    const text = `Auf ${name} sind noch ${fmtBytes(free)} frei, gebraucht werden bis zu ${fmtBytes(d.sum)}. Oft wird es weniger, aber wenn der Platz ausgeht, bricht die Datei mit einem Fehler ab.`;
    if (quiet) { log('', text); toast(`Wenig Platz auf ${name}: noch ${fmtBytes(free)} frei.`, true); }
    else if (!await ask({ title: 'Der Speicherplatz könnte knapp werden', text, ok: 'Trotzdem starten' })) return false;
  }
  return true;
}

// ───────── Watching folders ─────────
function watchSync() {
  if (!has('watch')) return;
  Watch.loadDirs();
  invoke('watch_set', { dirs: Watch.ownJob() }).catch(e => { toast(e, true); log('Überwachen', String(e)); });
}
/** Did GPU2Pass write this file itself? Otherwise watching would feed itself forever. */
function isOwnOutput(path) {
  const k = pathKey(path), bare = p => pathKey(p).replace(/\.[^.\\]+$/, '');
  return /\.g2p-neu$/.test(bare(path)) || hist.slice(0, 500).some(h => h.o && pathKey(h.o) === k) || [...state.run?.outs || []].some(o => bare(path).startsWith(bare(o)))
    || state.files.some(f => f.result?.outputs?.some(o => pathKey(o) === k));
}
listen('watch-found', async paths => {
  if (!S.app.watch_on) return;
  paths = paths.filter(p => !isOwnOutput(p));
  if (!paths.length) return;
  const n = await addPaths(paths, null, true);
  if (n && currentArea !== 'ueberwachen') toast(`${n} ${n === 1 ? 'neues Video' : 'neue Videos'} aus dem überwachten Ordner.`);
  autoStart();
});
/** Process what was found: only these files, not what somebody still has in the list. */
function autoStart() {
  const todo = state.files.filter(f => f.auto && f.status === 'ready' && !f.off && !Watch.isExcluded(f.path));
  if (todo.length && state.loaded && !state.running && !start.busy && state.tools && !$('dialog[open]')) start(todo, true);
}
setInterval(autoStart, 3000); // for example when a sample was still running

// ───────── Saving, loading and searching settings ─────────
/** Set everything outside the form that depends on the settings again (after reset or import). */
function reapply() {
  Watch.loadDirs();
  applyTheme();
  document.documentElement.dataset.leiste = S.app.leiste_art;
  paintAreas();
  QueueView.apply();
  Originals.sync();
  Notifications.trayIcon();
  Notifications.syncClose();
  watchSync();
  invoke('set_low_priority', { on: S.app.low_prio });
}
const JSON_FILTER = [{ name: 'GPU2Pass-Einstellungen', extensions: ['json'] }];
$('#btn-export').onclick = async () => {
  const out = await T.dialog.save({ defaultPath: 'GPU2Pass-Einstellungen.json', filters: JSON_FILTER });
  if (!out) return;
  try {
    await invoke('write_text', { path: out, text: JSON.stringify({ programm: 'GPU2Pass', fassung: 1, settings: S, profiles, profilinfo: Profiles.info, tasten: Shortcuts.own }, null, 2) });
    toast(`Gesichert: ${basename(out)}`);
  } catch (e) { toast(e, true); }
};
$('#btn-import').onclick = async () => {
  const path = await T.dialog.open({ multiple: false, filters: JSON_FILTER });
  if (!path) return;
  let d;
  try { d = JSON.parse((await invoke('read_text', { path })).replace(/^\uFEFF/, '')); } catch (e) { return toast(e instanceof SyntaxError ? 'Diese Datei ist keine gültige Einstellungs-Datei.' : e, true); }
  if (!isObj(d) || d.programm !== 'GPU2Pass' || !isObj(d.settings) && !isObj(d.profiles)) return toast('Diese Datei stammt nicht von GPU2Pass.', true);
  const names = Object.keys(isObj(d.profiles) ? d.profiles : {}).filter(n => isObj(d.profiles[n]) && !Object.hasOwn(BUILTIN, n) && !Object.hasOwn(SHARE, n)), clash = names.filter(n => Object.hasOwn(profiles, n));
  const text = `Übernommen werden: ${[isObj(d.settings) && 'alle Einstellungen', names.length && `${names.length} ${names.length === 1 ? 'Profil' : 'Profile'}`].filter(Boolean).join(', ')}.` +
    (clash.length ? ` Diese eigenen Profile werden überschrieben: ${clash.join(', ')}.` : '');
  if (!await ask({ title: 'Einstellungen übernehmen?', text, ok: 'Übernehmen' })) return;
  const here = { dir: S.ffmpeg_dir, app: Object.fromEntries(['watch_dirs', 'sichern_dir', 'ton_datei'].map(k => [k, S.app[k]])) }; // paths of this PC stay
  if (isObj(d.settings)) { S = merge(DEFAULTS, d.settings); S.ffmpeg_dir = here.dir; Object.assign(S.app, here.app); }
  names.forEach(n => Object.defineProperty(profiles, n, { value: merge(JOB_DEFAULTS, d.profiles[n]), enumerable: true, configurable: true, writable: true }));
  store(KEY_PROF, profiles);
  if (isObj(d.profilinfo)) Profiles.info = { ...Profiles.info, ...Object.fromEntries(names.filter(n => isObj(d.profilinfo[n])).map(n => [n, d.profilinfo[n]])) };
  if (isObj(d.tasten)) Shortcuts.restoreFrom(d.tasten);
  saveSettings();
  reapply();
  render();
  toast('Einstellungen übernommen.');
};

/** Search above the settings: shows only matching rows, unfolds hidden ones and names what does not fit the current mode. */
function searchSettings() {
  const q = $('#set-search').value.trim().toLowerCase(), root = $('#settings'), what = root.classList.contains('searching'), here = q ? SettingsArea.hits(q) : [], app = [...new Set(here)];
  $('#set-app').hidden = !app.length;
  if (app.length) { const l = `${app.slice(0, 3).map(x => Language.t(x)).join(', ')}${app.length > 3 ? ' …' : ''}`; $('#set-app').textContent = `In den Einstellungen: ${l}`; }
  if (!q && !what) return;
  root.classList.toggle('searching', !!q);
  root.querySelectorAll('.miss').forEach(n => n.classList.remove('miss'));
  if (!q) {
    root.querySelectorAll('details[data-auto]').forEach(d => { d.open = false; d.removeAttribute('data-auto'); });
    $('#set-found').hidden = true;
    return;
  }
  const hit = n => !!n && `${n.textContent} ${Language.raw(n)}`.toLowerCase().includes(q), // finds the German word too
     elsewhere = new Set();
  let shownRows = 0;
  root.querySelectorAll('.group:not(#ueberblick)').forEach(group => {
    const whole = hit(group.querySelector('h3'));
    let any = false;
    group.querySelectorAll('.row, .modes, .linkrow, .tracks, .group > .seg').forEach(n => {
      if (n.parentElement.closest('.row')) return; // parts of a row count with it
      const more = n.closest('details.more'), ok = whole || hit(more?.querySelector('summary')) || hit(n) || [...n.querySelectorAll('[placeholder]')].some(x => x.placeholder.toLowerCase().includes(q));
      if (n.closest('[hidden]')) {
        const feat = n.closest('[data-feat]');
        if (ok && !whole && n.matches('.row') && !(feat && !has(feat.dataset.feat))) elsewhere.add(Language.t(Language.raw(n.querySelector('span')?.firstChild).trim()));
        return;
      }
      if (!ok) return n.classList.add('miss');
      any = true;
      shownRows++;
      for (const d of [more, n.closest('details.group')]) if (d && !d.open) { d.open = true; d.dataset.auto = ''; }
    });
    group.querySelectorAll('details.more').forEach(d => { if (![...d.querySelectorAll('.row')].some(r => !r.classList.contains('miss') && !r.closest('[hidden]'))) d.classList.add('miss'); });
    if (!any) group.classList.add('miss');
  });
  $('#set-found').hidden = shownRows > 0 && !elsewhere.size;
  $('#set-found').textContent = [!shownRows && 'Hier passt nichts.', elsewhere.size && `Gerade ausgeblendet, weil es zu einer anderen Auswahl gehört: ${[...elsewhere].filter(Boolean).join(', ')}.`].filter(Boolean).join(' ');
}
$('#set-search').addEventListener('input', searchSettings);
/** The search row only appears with the magnifier or Ctrl+F and goes away again when it is empty. */
function openSettingsSearch(on = true) {
  $('#set-suchzeile').hidden = !on;
  $('#set-lupe').setAttribute('aria-expanded', on);
  if (on) { $('#set-search').focus(); $('#set-search').select(); } else { $('#set-search').value = ''; searchSettings(); }
}
$('#set-lupe').onmousedown = ev => ev.preventDefault(); // otherwise the change of focus closes it and the click opens it again
$('#set-lupe').onclick = () => openSettingsSearch($('#set-suchzeile').hidden);
$('#set-app').onclick = () => { const q = $('#set-search').value.trim(); openSettingsSearch(false); SettingsArea.find(q); };
$('#set-search').addEventListener('blur', ev => { if (!ev.target.value.trim()) openSettingsSearch(false); });
$('#set-search').addEventListener('keydown', ev => { if (ev.key === 'Escape') { openSettingsSearch(false); ev.target.blur(); ev.stopPropagation(); } });

// Remember folded and unfolded sections
const KEY_OPEN = 'gpu2pass.open.v1', openGroups = isObj(load(KEY_OPEN)) ? load(KEY_OPEN) : {};
$$('#settings details[id]').forEach(d => {
  d.open = openGroups[d.id] ?? d.open;
  d.addEventListener('toggle', () => { if ('auto' in d.dataset || $('#settings').classList.contains('searching')) return; openGroups[d.id] = d.open; store(KEY_OPEN, openGroups); });
});
// Every row labels its field (for screen readers), and a click on the text flips the switch
$$('#settings .row, #ansicht-einstellungen .row').forEach(r => {
  const span = r.querySelector(':scope > span, :scope > .lbl > span'), name = Language.raw(span?.firstChild).trim();
  if (!name) return;
  r.querySelectorAll('input, select').forEach(n => { if (!n.getAttribute('aria-label')) n.setAttribute('aria-label', name); });
  r.querySelectorAll('.seg, .farben').forEach(n => { n.setAttribute('role', 'group'); n.setAttribute('aria-label', name); });
  const box = r.querySelector(':scope > .switch input');
  if (box) { span.classList.add('tap'); span.addEventListener('click', () => box.click()); }
});

// ───────── Look ─────────
const lightSystem = matchMedia('(prefers-color-scheme: light)'), moreContrast = matchMedia('(prefers-contrast: more)');
const LOOKS = ['app.theme', 'app.akzent', 'app.lang', 'app.kontrast', 'app.groesse', 'app.dichte'];
/** Lighten or darken a colour of one's own or from Windows until text in it is readable on `--raise` (4.5 : 1). */
function readableColor(rgb, light) {
  const lin = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4, luminance = c => .2126 * lin(c[0]) + .7152 * lin(c[1]) + .0722 * lin(c[2]);
  const reason = luminance(light ? [228, 228, 228] : [41, 41, 41]), fits = c => { const a = luminance(c); return (Math.max(a, reason) + .05) / (Math.min(a, reason) + .05) >= 4.5; };
  for (let i = 0; i <= 50; i++) { const c = rgb.map(v => Math.round(light ? v * (1 - i / 50) : v + (255 - v) * i / 50)); if (fits(c)) return c; }
  return light ? [0, 0, 0] : [255, 255, 255];
}
const parseColor = s => { const m = /^#([0-9a-f]{6})$/i.exec(s || ''); return m && [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)); };
let windowsColor = null; // '#rrggbb', only read once somebody chooses "Like Windows"
function setAccent() {
  const css = document.documentElement.style, a = S.app.akzent, rgb = parseColor(a === 'windows' ? windowsColor : a);
  for (const [k, light] of [['--ak-d', false], ['--ak-l', true]]) if (rgb) css.setProperty(k, readableColor(rgb, light).join(', ')); else css.removeProperty(k);
  document.documentElement.dataset.akzent = a;
  if (a === 'windows' && !windowsColor) callModule('liste', 'akzent').then(f => { windowsColor = f; if (parseColor(f)) setAccent(); }).catch(e => log('', String(e)));
}
function applyTheme() {
  Language.set(S.app.lang);
  const t = S.app.theme, light = t === 'light' || t === 'system' && lightSystem.matches, root = document.documentElement.dataset;
  setAccent();
  root.schwarz = t === 'black';
  root.kontrast = S.app.kontrast === 'hoch' || S.app.kontrast === 'auto' && moreContrast.matches ? 'hoch' : 'normal';
  root.dichte = S.app.dichte;
  root.theme = light ? 'light' : 'dark'; // last: canvases of the other areas redraw themselves after this
  if (applyTheme.size !== S.app.groesse) { applyTheme.size = S.app.groesse; invoke('groesse', { prozent: clamp(S.app.groesse, 80, 175) }).catch(e => log('', String(e))); }
  try { T.window?.getCurrentWindow?.().setTheme?.(t === 'system' ? null : t === 'light' ? 'light' : 'dark')?.catch?.(() => {}); } catch { /* the title bar stays as it is */ }
  const customColor = $('#akzent-eigen');
  if (parseColor(S.app.akzent)) customColor.value = S.app.akzent;
  customColor.parentElement.classList.toggle('on', !!parseColor(S.app.akzent));
  customColor.parentElement.style.setProperty('--f', (parseColor(customColor.value) || [150, 150, 150]).join(', '));
  drawTicks();
}
lightSystem.addEventListener('change', () => { if (S.app.theme === 'system') applyTheme(); });
moreContrast.addEventListener('change', () => { if (S.app.kontrast === 'auto') applyTheme(); });
$('#akzent-eigen').addEventListener('input', ev => { S.app.akzent = ev.target.value; applyTheme(); clearTimeout(applyTheme.later); applyTheme.later = setTimeout(() => settingsChanged('app.akzent'), 200); });

// ───────── Pictures and waveform in the timeline ─────────
const THUMBS = 24;
/** Load shortly after the click: whoever moves through the list quickly should not start anything. */
function stripSoon() {
  clearTimeout(stripSoon.timer);
  stripSoon.timer = setTimeout(() => {
    const f = cur();
    if (!f || !S.app.strip || f.info.duration < 0.5) return;
    const get = (key, cmd, args) => {
      if (f[key] || f[`${key}Busy`] || !has(cmd)) return;
      f[`${key}Busy`] = true;
      const rev = f.rev;
      (cmd === 'thumbs' ? getPictures(f, args.n) : invoke(cmd, args)).then(r => { if (f.rev === rev) f[key] = Array.isArray(r) ? r : []; }).catch(e => { f[key] = []; log(f.info.name, `Zeitleiste (${cmd}): ${e}`); })
        .finally(() => { f[`${key}Busy`] = false; if (key === 'thumbs') paintPoster(f); if (cur() === f) { paintThumbs(f); drawTicks(); } });
    };
    get('thumbs', 'thumbs', { path: f.path, n: THUMBS });
    if (f.info.audio.length) get('wave', 'waveform', { path: f.path });
  }, 350);
}
function paintThumbs(f) {
  const box = $('#tl-thumbs'), list = S.app.strip && f?.thumbs?.length ? f.thumbs : null;
  tl.classList.toggle('pics', !!list);
  tl.classList.toggle('ton', !!list && !!f.wave?.length);
  // Skip so many pictures that each one roughly keeps its aspect ratio; zooming in shows more of them
  const n = list?.length || 1, wide = list ? $('#tl-thumbs').clientHeight * clamp((f.info.width || 16) / (f.info.height || 9), .6, 1.8) * .8 : 0, v = f && view(f);
  const cell = list ? tl.clientWidth * f.info.duration / n / (v.b - v.a) : 1, jump = [1, 2, 3, 4, 6, 8, 12].find(k => k * cell >= wide) || 12;
  if (paintThumbs.list !== list || paintThumbs.jump !== jump) {
    paintThumbs.list = list;
    paintThumbs.jump = jump;
    box.innerHTML = '';
    if (list) for (let i = 0; i < n; i += jump) box.append(Object.assign(document.createElement('i'), { style: `background-image:${pictureUrl(list[Math.min(n - 1, i + (jump >> 1))])}` }));
  }
  if (!list) return;
  const dur = f.info.duration;
  [...box.children].forEach((el, i) => {
    const a = pct(f, i * jump / n * dur), b = pct(f, Math.min(n, (i + 1) * jump) / n * dur);
    el.hidden = b < 0 || a > 100;
    el.style.left = `${a}%`;
    el.style.width = `${b - a + 0.1}%`;
  });
}

// ───────── Move a file in the list with the mouse ─────────
let rowDrag = null;
const queueBox = $('#queue-list');
queueBox.addEventListener('mousedown', ev => { if (ev.target.closest('.q-item')) ev.preventDefault(); }); // no focus by clicking: Del and the arrows belong to the preview
queueBox.addEventListener('pointerdown', ev => {
  const el = ev.target.closest('.q-item');
  if (!el || ev.button !== 0 || ev.target.closest('.q-x') || Marquee.takes(ev)) return;
  rowDrag = { el, id: ev.pointerId, y: ev.clientY, on: false, to: -1 };
});
queueBox.addEventListener('pointermove', ev => {
  const d = rowDrag;
  if (!d || !d.on && Math.abs(ev.clientY - d.y) < 7) return;
  if (d.on && DragOut.leavesWindow(ev, byId(d.el.dataset.id))) { const l = dragged(byId(d.el.dataset.id)); queueBox.releasePointerCapture(d.id); rowDrop({ type: 'pointercancel' }); return DragOut.go(l); }
  if (!d.on) { d.on = true; queueBox.setPointerCapture(d.id); const f = byId(d.el.dataset.id); if (f) dragged(f).filter(x => rows.get(x.id)?.el.parentElement === d.el.parentElement).forEach(x => rows.get(x.id).el.classList.add('moving')); }
  const box = queueBox.getBoundingClientRect(), items = [...d.el.parentElement.children].filter(n => n.classList.contains('q-item')); // reordering only happens within its own group
  if (ev.clientY < box.top + 30) queueBox.scrollTop -= 12; else if (ev.clientY > box.bottom - 30) queueBox.scrollTop += 12;
  d.hier = dragged(byId(d.el.dataset.id) || {});
  d.ziel = Files.targetUnder(ev, d.hier); // above another folder: the files themselves move there
  if (d.ziel) { d.to = -1; return items.forEach(n => n.classList.remove('drop-above', 'drop-below')); }
  d.to = items.findIndex(n => { const r = n.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
  if (d.to < 0) d.to = items.length;
  items.forEach((n, i) => { n.classList.toggle('drop-above', i === d.to); n.classList.toggle('drop-below', d.to === items.length && i === items.length - 1); });
});
const rowDrop = ev => {
  const d = rowDrag;
  rowDrag = null;
  if (!d?.on) return;
  queueBox.querySelectorAll('.q-item').forEach(n => n.classList.remove('moving', 'drop-above', 'drop-below'));
  Files.dragOut();
  queueBox.addEventListener('click', e => e.stopPropagation(), { capture: true, once: true });
  setTimeout(() => queueBox.dispatchEvent(new Event('click')), 0); // if no click follows any more, get rid of the catcher
  const f = byId(d.el.dataset.id);
  if (ev.type === 'pointerup' && f && d.ziel) return void Files.move([...new Set(d.hier.map(x => x.path))], d.ziel, ev.ctrlKey);
  if (ev.type !== 'pointerup' || !f || d.to < 0) return;
  dropAt(f, d.to);
};
queueBox.addEventListener('pointerup', rowDrop);
queueBox.addEventListener('pointercancel', rowDrop);
window.addEventListener('keydown', ev => { if (ev.key === 'Escape' && rowDrag?.on) { ev.stopImmediatePropagation(); ev.preventDefault(); queueBox.releasePointerCapture(rowDrag.id); rowDrop({ type: 'pointercancel' }); } }, true); // Esc cancels the dragging

// Drag whole folders by their heading, between their neighbours
let headDrag = null;
queueBox.addEventListener('pointerdown', ev => {
  const el = ev.target.closest('.q-kopf')?.parentElement;
  if (!el || ev.button !== 0 || ev.target.closest('.q-mehr') || !Groups.byFolder()) return;
  headDrag = { el, id: ev.pointerId, y: ev.clientY, on: false, vor: undefined };
});
queueBox.addEventListener('pointermove', ev => {
  const d = headDrag;
  if (!d || !d.on && Math.abs(ev.clientY - d.y) < 7) return;
  if (!d.on) { d.on = true; queueBox.setPointerCapture(d.id); d.el.classList.add('moving'); }
  const box = queueBox.getBoundingClientRect(), l = [...d.el.parentElement.children].filter(n => n.classList.contains('q-gr'));
  if (ev.clientY < box.top + 30) queueBox.scrollTop -= 12; else if (ev.clientY > box.bottom - 30) queueBox.scrollTop += 12;
  const i = l.findIndex(n => { const r = n.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
  d.vor = l[i]?.dataset.k ?? null;
  l.forEach((n, j) => { n.classList.toggle('drop-above', j === i); n.classList.toggle('drop-below', i < 0 && j === l.length - 1); });
});
const headDrop = ev => {
  const d = headDrag;
  headDrag = null;
  if (!d?.on) return;
  document.activeElement?.closest?.('.q-kopf') && document.activeElement.blur(); // after dragging the keys belong to the preview again
  queueBox.querySelectorAll('.q-gr').forEach(n => n.classList.remove('moving', 'drop-above', 'drop-below'));
  queueBox.addEventListener('click', e => e.stopImmediatePropagation(), { capture: true, once: true });
  setTimeout(() => queueBox.dispatchEvent(new Event('click')), 0); // as above: get rid of the catcher if no click follows
  if (ev.type === 'pointerup' && d.vor !== undefined && d.vor !== d.el.dataset.k) Groups.shiftGroup(d.el.dataset.k, 0, d.vor);
};
queueBox.addEventListener('pointerup', headDrop);
queueBox.addEventListener('pointercancel', headDrop);

// ───────── Explorer menu and files the app was opened with ─────────
listen('open-paths', paths => { if (!paths?.length) return; addPaths(paths); });

// ───────── Language changed: redraw everything the observer does not see (canvas, input fields, log) ─────────
window.addEventListener('language', () => {
  if (!state.loaded) return; // when the app starts nothing has been drawn yet
  render();
  area().show?.();
  if (!$('#log').hidden) paintLog(true);
});
