// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – alles rund um die Liste: Rückgängig, Dialoge, Verlauf, Speicherplatz, Ordner überwachen,
// Einstellungen suchen/sichern, Aussehen, Bilder und Tonwelle in der Zeitleiste.
'use strict';

// ───────── Rückgängig / Wiederholen (Schnitt, Zuschnitt, Dateiliste) ─────────
// Ein Schritt = Zustand der Liste davor. `drop` = Dateien, die beim Zurückgehen wieder verschwinden (weil der Schritt sie gebracht hat);
// alles andere, was inzwischen dazukam (z. B. aus einem überwachten Ordner), bleibt.
const steps = { undo: [], redo: [] };
const snap = () => ({ sel: state.sel, pick: [...picks.ids], files: state.files.map(f => ({ f, segs: clone(f.segs), act: f.act, geo: clone(f.geo), off: f.off, rev: f.rev || 0 })) });
function mark(label) {
  const step = { label, snap: snap(), drop: new Set(), redo: steps.redo };
  steps.undo.push(step);
  if (steps.undo.length > 100) steps.undo.shift();
  steps.redo = [];
  return step;
}
/** Es hat sich doch nichts geändert: Schritt wieder wegnehmen. */
function unmark(step) {
  if (steps.undo.at(-1) !== step) return;
  steps.undo.pop();
  steps.redo = step.redo;
  paintUndo();
}
function goStep(from, to, word) {
  if (drag || crop.drag) return;
  const step = steps[from].at(-1);
  if (step?.datei) return Dateien.nimmZurueck(step); // hier ging es um die Dateien selbst
  steps[from].pop();
  if (!step) return toast(`Nichts zum ${word === 'Rückgängig' ? 'Rückgängigmachen' : 'Wiederholen'}.`);
  const was = snap(), old = new Set(state.files), inSnap = new Set(step.snap.files.map(x => x.f));
  const extra = state.files.filter(f => !inSnap.has(f) && (!step.drop.has(f) || f.status === 'running'));
  for (const x of step.snap.files) {
    const f = x.f;
    if (!old.has(f) && f.status === 'queued' && !working()) f.status = 'ready';
    if (f.status === 'running' || x.rev !== (f.rev || 0)) continue; // wird gerade verarbeitet bzw. wurde ersetzt: nicht anfassen
    if (JSON.stringify([f.segs, f.geo]) !== JSON.stringify([x.segs, x.geo])) { f.segs = clone(x.segs); f.geo = clone(x.geo); touched(f); }
    f.act = x.act;
    f.off = x.off;
  }
  const jobs = swapJobs(step.jobs);
  state.files = [...step.snap.files.map(x => x.f), ...extra];
  steps[to].push({ label: step.label, snap: was, jobs, drop: new Set(state.files.filter(f => !old.has(f))) });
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

// ───────── Dialoge ─────────
/** Rückfrage; liefert true, wenn der hervorgehobene Knopf gedrückt wurde. */
function ask({ title, text, ok, cancel = 'Abbrechen', bad = false, vorsicht = false }) { // vorsicht = Eingabetaste lehnt ab (die Frage kam unerwartet, z. B. von der KI)
  Klein.zu(); // im kleinen Fenster wäre die Frage abgeschnitten
  const d = $('#dlg-ask'), [no, yes] = d.querySelectorAll('button');
  if (d.open) { d.close('0'); ask.done(false); }
  d.querySelector('h2').textContent = title;
  d.querySelector('p').textContent = text;
  no.textContent = cancel;
  yes.textContent = ok;
  yes.classList.toggle('stop', bad);
  d.returnValue = '0';
  d.showModal();
  (vorsicht ? no : yes).focus();
  // Das Ereignis „close“ kommt erst mit dem nächsten gezeichneten Bild (bei verdecktem Fenster nie) -> Knöpfe antworten sofort
  return new Promise(res => { ask.done = res; d.addEventListener('close', () => res(d.returnValue === '1'), { once: true }); });
}
$('#dlg-ask').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) { $('#dlg-ask').close(b.dataset.r); ask.done(b.dataset.r === '1'); } });
/** Klick neben den Dialog? `ev.target` ist auch am leeren Rand im Dialog der Dialog selbst, darum zählt die Stelle. */
const daneben = (d, ev) => { const r = d.getBoundingClientRect(); return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom; };
$$('dialog').forEach(d => d.addEventListener('click', ev => { if (ev.target.closest('[data-close]')) d.close(); }));
/** Jedes Fenster, auch später angelegte, schließt beim Klick daneben genauso wie mit Esc. Zwei Ausnahmen, dann ruckt es kurz: Es arbeitet gerade
    (das Fenster lehnt „cancel“ ab), oder jemand hat etwas hineingetippt, das sonst weg wäre. Esc und die Knöpfe gehen dann weiterhin. */
{
  let unten = null; // Maustaste auch daneben gedrückt – sonst schließt schon das Markieren von Text, das über den Rand hinausgeht
  const getippt = new WeakSet(), istText = n => n.matches?.('textarea, input:is([type=text], [type=number], [type=time], :not([type]))');
  document.addEventListener('pointerdown', ev => { const d = ev.target; unten = d.localName === 'dialog' && d.open && daneben(d, ev) ? d : null; }, true);
  document.addEventListener('click', ev => {
    const d = ev.target;
    if (d !== unten || !d.open || !daneben(d, ev)) return;
    if (!getippt.has(d)) d.requestClose();
    if (d.open && !matchMedia('(prefers-reduced-motion: reduce)').matches) d.animate([{ translate: '0' }, { translate: '-6px' }, { translate: '5px' }, { translate: '0' }], 180);
  });
  document.addEventListener('input', ev => { const d = istText(ev.target) && ev.target.closest('dialog'); if (d) getippt.add(d); }, true);
  document.addEventListener('close', ev => { // kommt nicht nach oben, deshalb in der Fangphase
    const d = ev.target;
    if (d.localName !== 'dialog') return;
    getippt.delete(d);
    if (d.contains($('#toast'))) document.body.append($('#toast')); // die Meldung bleibt lesbar, wenn ihr Fenster zugeht
  }, true);
}

const KEYS = [
  ['Abspielen', [['{play}', 'Abspielen / Pause'], ['← →', 'ein Bild zurück / vor'], ['Umschalt + ← →', 'eine Sekunde'], ['↑ ↓', 'nächstes / voriges Keyframe'], ['Pos1 / Ende', 'zum Anfang / Ende des Bereichs'], ['{ton}', 'Ton an / aus'], ['+ / -', 'lauter / leiser'], ['{vollbild}', 'Vollbild (auch F11 oder Doppelklick)'], ['L', 'Bereich wiederholen']]],
  ['Schneiden', [['{anfang}/{ende}', 'Bereich beginnt / endet hier'], ['{teilen}', 'Bereich teilen'], ['Entf', 'Bereich löschen'], ['{zuschnitt}', 'Zuschneiden und drehen'], ['B', 'gedrückt halten: Bild ohne Farbe und Effekte'], ['Mausrad', 'Zeitleiste zoomen (Umschalt: verschieben)'], ['Strg + Z / Y', 'Rückgängig / Wiederholen']]],
  ['Liste', [['{start}', 'starten'], ['{pause}', 'Pause / Weiter'], ['{dateien}', 'Dateien auswählen'], ['{ordner}', 'Ordner auswählen'], ['{filter}', 'Liste filtern'], ['{umbenennen}', 'umbenennen: Datei, Auswahl oder Ordner'], ['Strg + Klick', 'einzelne dazu oder weg'], ['Umschalt + Klick', 'von bis auswählen (mit Tasten: Umschalt + ↑ ↓)'], ['Strg + A', 'alle auswählen'], ['Leertaste', 'Auswahl auslassen / mitmachen'], ['Entf', 'Auswahl aus der Liste nehmen'], ['Strg + Entf', 'Datei in den Papierkorb (mit Rückfrage)'], ['Eingabe', 'Datei oder Ordner öffnen'], ['Rücktaste', 'eine Ebene höher'], ['Strg + X / V', 'ausschneiden / einfügen, auch aus dem Windows-Explorer'], ['F5', 'Ordner aktualisieren'], ['Esc', 'Mehrfachauswahl aufheben'], ['Alt + ↑ ↓', 'Auswahl oder Ordner nach oben / unten'], ['← →', 'Ordner zu- / aufklappen'], ['{probe}', 'Probe ab dem Zeiger'], ['{vergleich}', 'mit dem Original vergleichen'], ['Strg + C', 'kopieren (von Fertigen das Ergebnis)'], ['Rechtsklick', 'alles Weitere zur Datei']]],
  ['Fenster', [['Strg + K', 'alles suchen und ausführen'], ['Strg + 1 bis 9', 'Arbeitsbereich wechseln'], ['Strg + ,', 'Einstellungen'], ['{einstellung}', 'Einstellung suchen'], ['{verlauf}', 'Verlauf'], ['{klein}', 'kleines Fenster'], ['F1', 'diese Übersicht'], ['Esc', 'schließen']]],
  ['Im Vergleich', [['1 / 2 / 3', 'Schieber / nebeneinander / Unterschied'], ['0', 'einpassen'], ['Mausrad', 'zoomen'], ['← →', 'Bild für Bild'], ['X', 'Original oder Ergebnis ganz zeigen'], ['T', 'Ton vom Original oder Ergebnis'], ['L', 'Stelle wiederholen'], [', / .', 'langsamer / schneller'], ['M', 'Ton an / aus'], ['+ / -', 'lauter / leiser'], ['F', 'Vollbild']]],
];
/** {id} in KEYS = Taste, die sich ändern lässt (kuerzel.js). */
function paintKeys() {
  if (Kuerzel.male()) return;
  // Bereiche melden ihre Tasten selbst an (neueAnsicht → tasten); der offene Bereich steht vorn
  const eigene = ansichten.filter(a => a.tasten).map(a => [a.name, typeof a.tasten === 'function' ? a.tasten() : a.tasten]), hier = ansicht()?.name;
  const alle = [...eigene, ...KEYS.filter(([n]) => !eigene.some(e => e[0] === n))].sort((a, b) => (b[0] === hier) - (a[0] === hier));
  $('#keys-body').innerHTML = alle.map(([name, list]) => `<section><h3>${name}</h3>${list.map(([k, t]) => `<div><kbd>${esc(k.replace('}/{', '} / {').replace(/\{(\w+)\}/g, (_, id) => Kuerzel.zeige(id).replaceAll('+', ' + ')))}</kbd><span>${t}</span></div>`).join('')}</section>`).join('');
}
function showKeys() { paintKeys(); $('#dlg-keys').showModal(); }

// ───────── Verlauf ─────────
const KEY_HIST = 'gpu2pass.history.v1', KEY_SUM = 'gpu2pass.saved.v1', HIST_MAX = 2000;
let hist = load(KEY_HIST), histSum = load(KEY_SUM);
if (!Array.isArray(hist)) hist = [];
if (!isObj(histSum)) histSum = { files: 0, in: 0, out: 0 };
/** Fertigen Auftrag merken. Die Summe läuft getrennt mit, damit sie auch nach dem Kürzen der Liste stimmt. */
function remember(src, r, mode, job) {
  const fair = counts(r, mode, job);
  hist.unshift({ t: Date.now(), n: src.name, p: src.path, o: r.outputs?.[0] || '', i: r.in_bytes, b: r.out_bytes, s: r.seconds, m: mode, [{ ssimu2: 'u', cvvdp: 'j' }[r.smart?.metric] || 'v']: r.smart?.vmaf_mean, f: fair, x: !!r.discarded, c: src.codec, z: job?.codec, w: Math.round(src.w || 0) || undefined }); // c, z = Format vorher und nachher, seit 4.5; w = Aufwand für die Zeitschätzung, seit 5.0; u = Note in SSIMULACRA 2 statt v, j = in CVVDP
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
  const when = h => new Date(h.t).toLocaleString(Sprache.ort, { dateStyle: 'medium', timeStyle: 'short' });
  const hits = hist.map((h, i) => ({ h, i })).filter(({ h }) => { const t = `${h.n} ${h.p} ${h.o} ${when(h)} ${KIND[h.m] || ''} ${Sprache.t(KIND[h.m] || '')}`.toLowerCase(); return words.every(w => t.includes(w)); });
  $('#hist-list').innerHTML = hits.slice(0, 300).map(({ h, i }) => `<div class="hist-row"><div><b translate="no" title="${esc(h.p)}">${esc(h.n)}</b><span>${when(h)} · ${KIND[h.m] || ''}${h.s ? ` · ${fmtDur(h.s)}` : ''}${h.v ? ` · VMAF ${de(h.v)}` : h.u ? ` · SSIMU2 ${de(h.u)}` : h.j ? ` · CVVDP ${de(h.j, 2)}` : ''}</span></div>` +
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

// ───────── Reicht der Speicherplatz? ─────────
const driveOf = p => /^\\\\/.test(p) ? p.split('\\').slice(0, 4).join('\\') : p.slice(0, 2).toUpperCase();
/** So groß wird die Ausgabe höchstens ungefähr. */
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
    // Beim Ersetzen wird jedes Original gleich danach frei: es muss nur die größte Datei doppelt Platz haben
    if (replaces(cfg(f)) && !join) d.sum = Math.max(d.sum, need); else d.sum += need;
    if (driveOf(f.path) !== driveOf(dir)) d.dir = cfg(f).out.dir;
    drives.set(driveOf(dir), d);
  }
  for (const [name, d] of drives) {
    let free;
    try { free = await invoke('free_space', { path: d.dir }); } catch { continue; } // unbekannt: nicht im Weg stehen
    if (!(free >= 0) || free > d.sum * 1.05) continue;
    const text = `Auf ${name} sind noch ${fmtBytes(free)} frei, gebraucht werden bis zu ${fmtBytes(d.sum)}. Oft wird es weniger, aber wenn der Platz ausgeht, bricht die Datei mit einem Fehler ab.`;
    if (quiet) { log('', text); toast(`Wenig Platz auf ${name}: noch ${fmtBytes(free)} frei.`, true); }
    else if (!await ask({ title: 'Der Speicherplatz könnte knapp werden', text, ok: 'Trotzdem starten' })) return false;
  }
  return true;
}

// ───────── Ordner überwachen ─────────
function watchSync() {
  if (!has('watch')) return;
  Ueberwacht.laden();
  invoke('watch_set', { dirs: Ueberwacht.auftrag() }).catch(e => { toast(e, true); log('Überwachen', String(e)); });
}
/** Hat GPU2Pass diese Datei selbst geschrieben? Sonst würde sich das Überwachen endlos selbst füttern. */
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
  if (n && ansichtJetzt !== 'ueberwachen') toast(`${n} ${n === 1 ? 'neues Video' : 'neue Videos'} aus dem überwachten Ordner.`);
  autoStart();
});
/** Gefundenes verarbeiten – nur diese Dateien, nicht was der Nutzer selbst noch in der Liste stehen hat. */
function autoStart() {
  const todo = state.files.filter(f => f.auto && f.status === 'ready' && !f.off && !Ueberwacht.gesperrt(f.path));
  if (todo.length && state.loaded && !state.running && !start.busy && state.tools && !$('dialog[open]')) start(todo, true);
}
setInterval(autoStart, 3000); // z. B. wenn gerade noch eine Probe lief

// ───────── Einstellungen sichern, holen, suchen ─────────
/** Alles, was außerhalb der Oberfläche von den Einstellungen abhängt, neu setzen (nach Zurücksetzen oder Importieren). */
function neuAnwenden() {
  Ueberwacht.laden();
  applyTheme();
  document.documentElement.dataset.leiste = S.app.leiste_art;
  maleAnsichten();
  Ansicht.wende();
  Originale.sync();
  Meldungen.symbol();
  Meldungen.zuSync();
  watchSync();
  invoke('set_low_priority', { on: S.app.low_prio });
}
const JSON_FILTER = [{ name: 'GPU2Pass-Einstellungen', extensions: ['json'] }];
$('#btn-export').onclick = async () => {
  const out = await T.dialog.save({ defaultPath: 'GPU2Pass-Einstellungen.json', filters: JSON_FILTER });
  if (!out) return;
  try {
    await invoke('write_text', { path: out, text: JSON.stringify({ programm: 'GPU2Pass', fassung: 1, settings: S, profiles, profilinfo: Profile.info, tasten: Kuerzel.eigene }, null, 2) });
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
  const here = { dir: S.ffmpeg_dir, app: Object.fromEntries(['watch_dirs', 'sichern_dir', 'ton_datei'].map(k => [k, S.app[k]])) }; // Pfade dieses PCs bleiben
  if (isObj(d.settings)) { S = merge(DEFAULTS, d.settings); S.ffmpeg_dir = here.dir; Object.assign(S.app, here.app); }
  names.forEach(n => Object.defineProperty(profiles, n, { value: merge(JOB_DEFAULTS, d.profiles[n]), enumerable: true, configurable: true, writable: true }));
  store(KEY_PROF, profiles);
  if (isObj(d.profilinfo)) Profile.info = { ...Profile.info, ...Object.fromEntries(names.filter(n => isObj(d.profilinfo[n])).map(n => [n, d.profilinfo[n]])) };
  if (isObj(d.tasten)) Kuerzel.laden(d.tasten);
  saveSettings();
  neuAnwenden();
  render();
  toast('Einstellungen übernommen.');
};

/** Suche über den Einstellungen: zeigt nur passende Zeilen, klappt Verstecktes auf und nennt, was gerade nicht zur Art passt. */
function searchSettings() {
  const q = $('#set-search').value.trim().toLowerCase(), root = $('#settings'), was = root.classList.contains('searching'), hier = q ? Einstellungen.treffer(q) : [], app = [...new Set(hier)];
  $('#set-app').hidden = !app.length;
  if (app.length) { const l = `${app.slice(0, 3).map(x => Sprache.t(x)).join(', ')}${app.length > 3 ? ' …' : ''}`; $('#set-app').textContent = `In den Einstellungen: ${l}`; }
  if (!q && !was) return;
  root.classList.toggle('searching', !!q);
  root.querySelectorAll('.miss').forEach(n => n.classList.remove('miss'));
  if (!q) {
    root.querySelectorAll('details[data-auto]').forEach(d => { d.open = false; d.removeAttribute('data-auto'); });
    $('#set-found').hidden = true;
    return;
  }
  const hit = n => !!n && `${n.textContent} ${Sprache.roh(n)}`.toLowerCase().includes(q), // findet auch das deutsche Wort
     elsewhere = new Set();
  let shownRows = 0;
  root.querySelectorAll('.group:not(#ueberblick)').forEach(group => {
    const whole = hit(group.querySelector('h3'));
    let any = false;
    group.querySelectorAll('.row, .modes, .linkrow, .tracks, .dirlist, .group > .seg').forEach(n => {
      if (n.parentElement.closest('.row')) return; // Teile einer Zeile zählen mit ihr
      const more = n.closest('details.more'), ok = whole || hit(more?.querySelector('summary')) || hit(n) || [...n.querySelectorAll('[placeholder]')].some(x => x.placeholder.toLowerCase().includes(q));
      if (n.closest('[hidden]')) {
        const feat = n.closest('[data-feat]');
        if (ok && !whole && n.matches('.row') && !(feat && !has(feat.dataset.feat))) elsewhere.add(Sprache.t(Sprache.roh(n.querySelector('span')?.firstChild).trim()));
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
/** Die Suchzeile kommt erst mit der Lupe oder Strg+F und geht wieder, wenn sie leer ist. */
function sucheAuf(an = true) {
  $('#set-suchzeile').hidden = !an;
  $('#set-lupe').setAttribute('aria-expanded', an);
  if (an) { $('#set-search').focus(); $('#set-search').select(); } else { $('#set-search').value = ''; searchSettings(); }
}
$('#set-lupe').onmousedown = ev => ev.preventDefault(); // sonst schließt schon der Fokuswechsel und der Klick öffnet sie wieder
$('#set-lupe').onclick = () => sucheAuf($('#set-suchzeile').hidden);
$('#set-app').onclick = () => { const q = $('#set-search').value.trim(); sucheAuf(false); Einstellungen.finde(q); };
$('#set-search').addEventListener('blur', ev => { if (!ev.target.value.trim()) sucheAuf(false); });
$('#set-search').addEventListener('keydown', ev => { if (ev.key === 'Escape') { sucheAuf(false); ev.target.blur(); ev.stopPropagation(); } });

// Auf- und zugeklappte Bereiche merken
const KEY_OPEN = 'gpu2pass.open.v1', openGroups = isObj(load(KEY_OPEN)) ? load(KEY_OPEN) : {};
$$('#settings details[id]').forEach(d => {
  d.open = openGroups[d.id] ?? d.open;
  d.addEventListener('toggle', () => { if ('auto' in d.dataset || $('#settings').classList.contains('searching')) return; openGroups[d.id] = d.open; store(KEY_OPEN, openGroups); });
});
// Jede Zeile beschriftet ihr Feld (Vorlesen), und ein Klick auf den Text schaltet den Schalter
$$('#settings .row, #ansicht-einstellungen .row, #ansicht-ki .row').forEach(r => {
  const span = r.querySelector(':scope > span, :scope > .lbl > span'), name = Sprache.roh(span?.firstChild).trim();
  if (!name) return;
  r.querySelectorAll('input, select').forEach(n => { if (!n.getAttribute('aria-label')) n.setAttribute('aria-label', name); });
  r.querySelectorAll('.seg, .farben').forEach(n => { n.setAttribute('role', 'group'); n.setAttribute('aria-label', name); });
  const box = r.querySelector(':scope > .switch input');
  if (box) { span.classList.add('tap'); span.addEventListener('click', () => box.click()); }
});

// ───────── Aussehen ─────────
const lightSystem = matchMedia('(prefers-color-scheme: light)'), mehrKontrast = matchMedia('(prefers-contrast: more)');
const AUSSEHEN = ['app.theme', 'app.akzent', 'app.lang', 'app.kontrast', 'app.groesse', 'app.dichte'];
/** Eigene oder von Windows gewählte Farbe so weit aufhellen oder abdunkeln, dass Text darin auf `--raise` lesbar bleibt (4,5 : 1). */
function lesbar(rgb, hell) {
  const lin = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4, leucht = c => .2126 * lin(c[0]) + .7152 * lin(c[1]) + .0722 * lin(c[2]);
  const grund = leucht(hell ? [228, 228, 228] : [41, 41, 41]), passt = c => { const a = leucht(c); return (Math.max(a, grund) + .05) / (Math.min(a, grund) + .05) >= 4.5; };
  for (let i = 0; i <= 50; i++) { const c = rgb.map(v => Math.round(hell ? v * (1 - i / 50) : v + (255 - v) * i / 50)); if (passt(c)) return c; }
  return hell ? [0, 0, 0] : [255, 255, 255];
}
const farbeAus = s => { const m = /^#([0-9a-f]{6})$/i.exec(s || ''); return m && [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)); };
let windowsFarbe = null; // '#rrggbb', wird erst gelesen, wenn jemand „Wie Windows“ wählt
function akzentSetzen() {
  const css = document.documentElement.style, a = S.app.akzent, rgb = farbeAus(a === 'windows' ? windowsFarbe : a);
  for (const [k, hell] of [['--ak-d', false], ['--ak-l', true]]) if (rgb) css.setProperty(k, lesbar(rgb, hell).join(', ')); else css.removeProperty(k);
  document.documentElement.dataset.akzent = a;
  if (a === 'windows' && !windowsFarbe) modul('liste', 'akzent').then(f => { windowsFarbe = f; if (farbeAus(f)) akzentSetzen(); }).catch(e => log('', String(e)));
}
function applyTheme() {
  Sprache.setze(S.app.lang);
  const t = S.app.theme, light = t === 'light' || t === 'system' && lightSystem.matches, wurzel = document.documentElement.dataset;
  akzentSetzen();
  wurzel.schwarz = t === 'black';
  wurzel.kontrast = S.app.kontrast === 'hoch' || S.app.kontrast === 'auto' && mehrKontrast.matches ? 'hoch' : 'normal';
  wurzel.dichte = S.app.dichte;
  wurzel.theme = light ? 'light' : 'dark'; // zuletzt: Leinwände der anderen Bereiche zeichnen sich daraufhin neu
  if (applyTheme.groesse !== S.app.groesse) { applyTheme.groesse = S.app.groesse; invoke('groesse', { prozent: clamp(S.app.groesse, 80, 175) }).catch(e => log('', String(e))); }
  try { T.window?.getCurrentWindow?.().setTheme?.(t === 'system' ? null : t === 'light' ? 'light' : 'dark')?.catch?.(() => {}); } catch { /* Titelleiste bleibt, wie sie ist */ }
  const eigen = $('#akzent-eigen');
  if (farbeAus(S.app.akzent)) eigen.value = S.app.akzent;
  eigen.parentElement.classList.toggle('on', !!farbeAus(S.app.akzent));
  eigen.parentElement.style.setProperty('--f', (farbeAus(eigen.value) || [150, 150, 150]).join(', '));
  drawTicks();
}
lightSystem.addEventListener('change', () => { if (S.app.theme === 'system') applyTheme(); });
mehrKontrast.addEventListener('change', () => { if (S.app.kontrast === 'auto') applyTheme(); });
$('#akzent-eigen').addEventListener('input', ev => { S.app.akzent = ev.target.value; applyTheme(); clearTimeout(applyTheme.spaeter); applyTheme.spaeter = setTimeout(() => settingsChanged('app.akzent'), 200); });
if (window.__mock) { __mock.commands.groesse = a => { document.documentElement.style.zoom = a.prozent / 100; }; (__mock.module.liste ||= {}).akzent = () => '#0078d4'; }

// ───────── Bilder und Tonwelle in der Zeitleiste ─────────
const THUMBS = 24;
/** Kurz nach dem Anklicken laden – wer schnell durch die Liste geht, soll nichts anstoßen. */
function stripSoon() {
  clearTimeout(stripSoon.timer);
  stripSoon.timer = setTimeout(() => {
    const f = cur();
    if (!f || !S.app.strip || f.info.duration < 0.5) return;
    const get = (key, cmd, args) => {
      if (f[key] || f[`${key}Busy`] || !has(cmd)) return;
      f[`${key}Busy`] = true;
      const rev = f.rev;
      (cmd === 'thumbs' ? holeBilder(f, args.n) : invoke(cmd, args)).then(r => { if (f.rev === rev) f[key] = Array.isArray(r) ? r : []; }).catch(e => { f[key] = []; log(f.info.name, `Zeitleiste (${cmd}): ${e}`); })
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
  // So viele Bilder auslassen, dass jedes ungefähr sein Seitenverhältnis behält; beim Hineinzoomen werden es mehr
  const n = list?.length || 1, wide = list ? $('#tl-thumbs').clientHeight * clamp((f.info.width || 16) / (f.info.height || 9), .6, 1.8) * .8 : 0, v = f && view(f);
  const cell = list ? tl.clientWidth * f.info.duration / n / (v.b - v.a) : 1, jump = [1, 2, 3, 4, 6, 8, 12].find(k => k * cell >= wide) || 12;
  if (paintThumbs.list !== list || paintThumbs.jump !== jump) {
    paintThumbs.list = list;
    paintThumbs.jump = jump;
    box.innerHTML = '';
    if (list) for (let i = 0; i < n; i += jump) box.append(Object.assign(document.createElement('i'), { style: `background-image:${bildUrl(list[Math.min(n - 1, i + (jump >> 1))])}` }));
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

// ───────── Datei in der Liste mit der Maus verschieben ─────────
let rowDrag = null;
const queueBox = $('#queue-list');
queueBox.addEventListener('mousedown', ev => { if (ev.target.closest('.q-item')) ev.preventDefault(); }); // kein Fokus durch Klick: Entf und Pfeile gehören der Vorschau
queueBox.addEventListener('pointerdown', ev => {
  const el = ev.target.closest('.q-item');
  if (!el || ev.button !== 0 || ev.target.closest('.q-x') || Rahmen.nimmt(ev)) return;
  rowDrag = { el, id: ev.pointerId, y: ev.clientY, on: false, to: -1 };
});
queueBox.addEventListener('pointermove', ev => {
  const d = rowDrag;
  if (!d || !d.on && Math.abs(ev.clientY - d.y) < 7) return;
  if (d.on && Ziehen.hinaus(ev, byId(d.el.dataset.id))) { const l = dragged(byId(d.el.dataset.id)); queueBox.releasePointerCapture(d.id); rowDrop({ type: 'pointercancel' }); return Ziehen.los(l); }
  if (!d.on) { d.on = true; queueBox.setPointerCapture(d.id); const f = byId(d.el.dataset.id); if (f) dragged(f).filter(x => rows.get(x.id)?.el.parentElement === d.el.parentElement).forEach(x => rows.get(x.id).el.classList.add('moving')); }
  const box = queueBox.getBoundingClientRect(), items = [...d.el.parentElement.children].filter(n => n.classList.contains('q-item')); // umsortiert wird nur innerhalb der eigenen Gruppe
  if (ev.clientY < box.top + 30) queueBox.scrollTop -= 12; else if (ev.clientY > box.bottom - 30) queueBox.scrollTop += 12;
  d.hier = dragged(byId(d.el.dataset.id) || {});
  d.ziel = Dateien.zielUnter(ev, d.hier); // über einem anderen Ordner: die Dateien selbst wandern dorthin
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
  Dateien.ziehenAus();
  queueBox.addEventListener('click', e => e.stopPropagation(), { capture: true, once: true });
  setTimeout(() => queueBox.dispatchEvent(new Event('click')), 0); // falls kein Klick mehr folgt, den Fänger wieder loswerden
  const f = byId(d.el.dataset.id);
  if (ev.type === 'pointerup' && f && d.ziel) return void Dateien.bewege([...new Set(d.hier.map(x => x.path))], d.ziel, ev.ctrlKey);
  if (ev.type !== 'pointerup' || !f || d.to < 0) return;
  dropAt(f, d.to);
};
queueBox.addEventListener('pointerup', rowDrop);
queueBox.addEventListener('pointercancel', rowDrop);
window.addEventListener('keydown', ev => { if (ev.key === 'Escape' && rowDrag?.on) { ev.stopImmediatePropagation(); ev.preventDefault(); queueBox.releasePointerCapture(rowDrag.id); rowDrop({ type: 'pointercancel' }); } }, true); // Esc bricht das Ziehen ab

// Ganze Ordner an der Überschrift ziehen, zwischen ihre Nachbarn
let kopfDrag = null;
queueBox.addEventListener('pointerdown', ev => {
  const el = ev.target.closest('.q-kopf')?.parentElement;
  if (!el || ev.button !== 0 || ev.target.closest('.q-mehr') || !Gruppen.ordnerweise()) return;
  kopfDrag = { el, id: ev.pointerId, y: ev.clientY, on: false, vor: undefined };
});
queueBox.addEventListener('pointermove', ev => {
  const d = kopfDrag;
  if (!d || !d.on && Math.abs(ev.clientY - d.y) < 7) return;
  if (!d.on) { d.on = true; queueBox.setPointerCapture(d.id); d.el.classList.add('moving'); }
  const box = queueBox.getBoundingClientRect(), l = [...d.el.parentElement.children].filter(n => n.classList.contains('q-gr'));
  if (ev.clientY < box.top + 30) queueBox.scrollTop -= 12; else if (ev.clientY > box.bottom - 30) queueBox.scrollTop += 12;
  const i = l.findIndex(n => { const r = n.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
  d.vor = l[i]?.dataset.k ?? null;
  l.forEach((n, j) => { n.classList.toggle('drop-above', j === i); n.classList.toggle('drop-below', i < 0 && j === l.length - 1); });
});
const kopfDrop = ev => {
  const d = kopfDrag;
  kopfDrag = null;
  if (!d?.on) return;
  document.activeElement?.closest?.('.q-kopf') && document.activeElement.blur(); // die Tasten gehören nach dem Ziehen wieder der Vorschau
  queueBox.querySelectorAll('.q-gr').forEach(n => n.classList.remove('moving', 'drop-above', 'drop-below'));
  queueBox.addEventListener('click', e => e.stopImmediatePropagation(), { capture: true, once: true });
  setTimeout(() => queueBox.dispatchEvent(new Event('click')), 0); // wie oben: ohne folgenden Klick den Fänger loswerden
  if (ev.type === 'pointerup' && d.vor !== undefined && d.vor !== d.el.dataset.k) Gruppen.schiebeGruppe(d.el.dataset.k, 0, d.vor);
};
queueBox.addEventListener('pointerup', kopfDrop);
queueBox.addEventListener('pointercancel', kopfDrop);

// ───────── Explorer-Menü und Dateien, mit denen das Programm geöffnet wurde ─────────
listen('open-paths', paths => { if (!paths?.length) return; addPaths(paths); });

// ───────── Sprache gewechselt: alles neu zeichnen, was der Beobachter nicht sieht (Leinwand, Eingabefelder, Protokoll) ─────────
window.addEventListener('sprache', () => {
  if (!state.loaded) return; // beim Programmstart ist noch nichts gezeichnet
  render();
  ansicht().zeigen?.();
  if (!$('#log').hidden) paintLog(true);
});
