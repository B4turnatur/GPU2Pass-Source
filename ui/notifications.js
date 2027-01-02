// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – notifications per file or at the end, a sound of one's own, icon next to the clock, a program of one's own after the work, and jobs as a batch file.
// Counterpart in Rust: src/queue/tray.rs, command_line.rs and queue.rs
'use strict';
const Notifications = (() => {
  // ───────── Sound ─────────
  let player = null;
  function playSound() {
    if (!S.app.ton_datei) return beep();
    player?.pause();
    player = new Audio(fileUrl(S.app.ton_datei));
    player.play().catch(() => { beep(); log('', `Der eigene Ton ließ sich nicht abspielen: ${S.app.ton_datei}`); });
    setTimeout(() => player?.pause(), 15e3); // it should not turn into a whole song
  }
  function paintSound() { $('#ton-name').textContent = S.app.ton_datei ? basename(S.app.ton_datei) : 'Zweiklang'; $('#ton-name').translate = !S.app.ton_datei; $('#btn-ton-weg').hidden = !S.app.ton_datei; }
  $('#btn-ton').onclick = async () => { const p = await T.dialog.open({ multiple: false, filters: [{ name: 'Tondateien', extensions: ['wav', 'mp3', 'm4a', 'ogg', 'flac', 'opus'] }] }); if (p) { S.app.ton_datei = p; settingsChanged('app.ton_datei'); paintSound(); playSound(); } };
  $('#btn-ton-weg').onclick = () => { S.app.ton_datei = ''; settingsChanged('app.ton_datei'); paintSound(); playSound(); };
  $('#btn-ton-probe').onclick = playSound;

  // ───────── Windows notification ─────────
  const inFront = () => document.hasFocus() && !hidden;
  const windows = (title, text) => { if (S.app.notify && has('notify') && !inFront()) invoke('notify', { title: Language.t(title), body: Language.t(text) }).catch(() => {}); };
  /** After every file; the last one already announces the end of the list. */
  function fileDone(f, r, error) {
    if (S.app.melden_je !== 'datei' || !f || !state.files.some(x => x.status === 'queued' && !x.off)) return;
    windows(error ? 'Eine Datei hat nicht geklappt' : 'Eine Datei ist fertig', `${f.info.name}${r && counts(r, f.job?.mode, f.job) ? ` · ${pctChange(r.out_bytes, r.in_bytes)}` : ''}`);
  }

  // ───────── Icon next to the clock ─────────
  let hidden = false, lastSent = '';
  /** Runs with every redraw of the bar at the bottom, but only reports changes. */
  function trayIcon() {
    const on = S.app.symbol, running = state.running || !!extra.current;
    let text = 'GPU2Pass', fraction = -1;
    if (on && running) {
      const f = state.files.find(x => x.status === 'running'), p = extra.current?.prog ?? state.probe?.prog ?? f?.prog, pending = state.files.filter(x => x.status === 'queued' && !x.off).length;
      fraction = Math.max(0, Math.round((p?.fraction ?? 0) * 50) / 50);
      text = [state.paused ? Language.t('pausiert') : `${Math.round(fraction * 100)} %`, extra.current?.titel || f?.info.name, pending && Language.t(`noch ${pending} ${pending === 1 ? 'Datei' : 'Dateien'}`)].filter(Boolean).join(' · ').slice(0, 120);
    }
    const m = [['zeigen', 'GPU2Pass öffnen'], ['', '']];
    if (running) m.push(state.paused ? ['weiter', 'Weiter'] : ['pause', 'Pause']);
    if (working() && !state.hold) m.push(['halt', 'Nach dieser Datei anhalten']);
    if (!running && state.files.some(f => !f.off && f.status !== 'done') && S.mode !== 'join') m.push(['start', 'Warteschlange starten']);
    if (m.length > 2) m.push(['', '']);
    m.push(['beenden', 'Programm beenden']);
    const plan = { an: on, text, anteil: fraction, pause: state.paused, menue: m.map(([k, t]) => [k, Language.t(t)]) }, k = on ? JSON.stringify(plan) : 'aus';
    if (k === lastSent || k === 'aus' && !lastSent) return;
    lastSent = k;
    callModule('liste', 'symbol', plan).catch(e => { S.app.symbol = false; lastSent = ''; toast(e, true); });
  }
  const syncClose = () => invoke('verstecken', { an: S.app.symbol && S.app.symbol_zu }).catch(e => log('', String(e)));
  listen('symbol', what => {
    if (what === 'zeigen') { hidden = false; render(); }
    if (what === 'pause' && !state.paused || what === 'weiter' && state.paused) togglePause();
    if (what === 'halt') { state.hold = true; renderBar(); }
    if (what === 'start') start(null, true);
  });
  listen('versteckt', () => {
    hidden = true;
    if (load('gpu2pass.versteckt.v1')) return;
    store('gpu2pass.versteckt.v1', true);
    invoke('notify', { title: Language.t('GPU2Pass läuft weiter'), body: Language.t('Es sitzt jetzt neben der Uhr. Ein Klick darauf holt das Fenster zurück, ein Rechtsklick zeigt „Programm beenden“.') }).catch(() => {});
  });

  // ───────── A program of one's own after the work ─────────
  // Not part of the settings `S` on purpose: that way it never comes in with imported settings, profiles or lists.
  const KEY_PROGRAM = 'gpu2pass.eigenes.v1', EMPTY = { an: false, pfad: '', angaben: '', je: 'ende' };
  let prog = { ...EMPTY, ...(isObj(load(KEY_PROGRAM)) ? load(KEY_PROGRAM) : {}) };
  const save = () => { store(KEY_PROGRAM, prog); paint(); };
  /** `-i {datei} "two words"` → single arguments. Placeholders are only filled in after that, so a file name never falls apart. */
  const parts = t => [...String(t).matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]);
  const fill = (t, x) => parts(t).map(a => a.replace(/\{(datei|original|anzahl|ordner)\}/g, (_, k) => String(x[k] ?? '')));
  function paint() {
    $('#eig-pfad').textContent = prog.pfad || 'Kein Programm gewählt';
    $('#eig-pfad').translate = !prog.pfad;
    $('#eig-pfad').title = prog.pfad;
    $('#eig-an').checked = prog.an;
    $('#eig-an').disabled = !prog.pfad;
    if (document.activeElement !== $('#eig-angaben')) $('#eig-angaben').value = prog.angaben;
    $('#eig-je').value = prog.je;
    for (const id of ['#eig-mehr']) $(id).hidden = !prog.pfad;
  }
  async function begin(x) {
    try { await callModule('liste', 'eigenes_programm', { pfad: prog.pfad, angaben: fill(prog.angaben, x) }); log('', `Eigenes Programm gestartet: ${basename(prog.pfad)}`); } catch (e) { toast(e, true); log('', String(e)); }
  }
  const afterFile = (f, r) => { if (prog.an && prog.pfad && prog.je === 'datei' && r?.outputs?.length && !r.skipped) begin({ datei: r.outputs[0], ordner: dirname(r.outputs[0]), original: f.path, anzahl: 1 }); };
  const afterQueue = run => { if (prog.an && prog.pfad && prog.je === 'ende' && run.ok) begin({ datei: run.last || '', ordner: run.last ? dirname(run.last) : '', original: '', anzahl: run.ok }); };
  $('#eig-waehlen').onclick = async () => {
    const p = await T.dialog.open({ multiple: false, filters: [{ name: 'Programme', extensions: ['exe', 'bat', 'cmd', 'com'] }] });
    if (!p || !await ask({ title: 'Dieses Programm von selbst starten?', text: `GPU2Pass startet dann ohne weitere Rückfrage: ${p}. Es darf alles, was auch du darfst. Nimm nur ein Programm, das du kennst.`, ok: 'Ja, starten lassen' })) return;
    prog = { ...prog, pfad: p, an: true };
    save();
  };
  $('#eig-an').onchange = ev => { prog.an = ev.target.checked; save(); };
  $('#eig-angaben').onchange = ev => { prog.angaben = ev.target.value; save(); };
  $('#eig-je').onchange = ev => { prog.je = ev.target.value; save(); };
  $('#eig-weg').onclick = () => { prog = { ...EMPTY }; save(); };

  // ───────── Jobs for the command line ─────────
  const quote = p => `"${p.replace(/"/g, '')}"`;
  const jobs = files => JSON.stringify({ programm: 'GPU2Pass', art: 'GPU2Pass-Auftraege', fassung: 1, auftraege: files.map(f => ({ ...buildJob(f), delete_original: false })) }, null, 1);
  /** Windows only reads batch files in UTF-8 after `chcp 65001`; a % in the path has to be doubled. */
  const batch = (exe, list) => ['@echo off', 'chcp 65001 >nul', 'rem Von GPU2Pass erzeugt. Die Aufträge stehen in der .json-Datei daneben.', `start "" /wait /b ${quote(exe.replace(/%/g, '%%'))} --liste "%~dp0${list.replace(/%/g, '%%')}"`, 'if errorlevel 1 echo Es gab Fehler, siehe oben.', 'pause', ''].join('\r\n');
  const pendingFiles = () => many() ? picked() : state.files.filter(f => !f.off && f.status !== 'done');
  async function asBatch() {
    const l = pendingFiles();
    if (S.mode === 'join') return toast('Beim Zusammenfügen geht das nicht.');
    if (!l.length) return toast('Erst Videos einreihen.');
    const out = await T.dialog.save({ defaultPath: `GPU2Pass_${new Date().toLocaleDateString('sv-SE')}.bat`, filters: [{ name: 'Batch-Datei', extensions: ['bat'] }] });
    if (!out) return;
    try {
      const json = `${stem(out)}.auftraege.json`, exe = await callModule('liste', 'programmpfad');
      await invoke('write_text', { path: `${dirname(out)}\\${json}`, text: jobs(l) });
      await invoke('write_text', { path: out, text: batch(exe, json) });
      toast(`Gespeichert: ${basename(out)} mit ${nFiles(l.length)}. Ein Doppelklick darauf startet die Arbeit.`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: out }) });
    } catch (e) { toast(e, true); }
  }
  /** A file as a short command. It cannot say more than the options of `verkleinern`, otherwise the batch file helps. */
  function command(f, exe) {
    const C = cfg(f), v = C.video, part = [quote(exe), 'verkleinern', quote(f.path)];
    const matches = isWhole(f) && isNoGeo(f.geo) && !replaces(C) && (C.mode === 'smart' && C.smart.target === 'vmaf' || C.mode === 'simple' && v.rc === 'size');
    if (!matches) return '';
    part.push(...(C.mode === 'smart' ? { ssimu2: ['--ssimu2', C.smart.ssimu2], cvvdp: ['--cvvdp', C.smart.cvvdp, ...(canSmaller(C) && C.smart.smaller === false ? ['--schnell'] : canSmaller(C) && C.smart.thorough ? ['--gruendlich'] : [])] }[metricOf(C)] || ['--vmaf', String(C.smart.vmaf).replace(',', '.'), ...(canCalm(C) && C.smart.ruhig ? ['--ruhig'] : [])] : ['--max-mb', v.size_mb]), '--format', v.codec, '--container', C.out.container, '--ton', { copy: 'kopieren', none: 'ohne' }[C.audio.mode] || 'aac');
    if (v.scale_h) part.push('--hoehe', v.scale_h);
    if (C.out.dir_mode === 'fixed' && C.out.dir) part.push('--ziel', quote(C.out.dir.replace(/\\+$/, '')));
    if (!OutputName.isWholeName(C.out.suffix) && !C.out.suffix.includes('{') && C.out.suffix !== '.g2p' && C.out.suffix.trim()) part.push('--zusatz', quote(C.out.suffix));
    if (C.mode === 'smart' && !C.out.only_smaller) part.push('--immer-behalten');
    return part.join(' ');
  }
  async function copyCommand() {
    const f = cur();
    if (!f) return toast('Erst Videos einreihen.');
    try {
      const b = command(f, await callModule('liste', 'programmpfad'));
      if (!b) return toast('Für diese Einstellungen gibt es keinen kurzen Befehl (Schnitt, Zuschnitt oder besondere Art). Die Batch-Datei kann alles.', false, { label: 'Als Batch-Datei speichern', fn: asBatch });
      await navigator.clipboard.writeText(b);
      toast('Befehl kopiert. Mit --hilfe zeigt GPU2Pass.exe alle Möglichkeiten.');
    } catch (e) { toast(e, true); }
  }

  Palette.source(() => [
    { group: 'Warteschlange', text: 'Als Batch-Datei speichern …', hints: 'Kommandozeile automatisieren Skript', fn: asBatch },
    cur() && { group: 'Warteschlange', text: 'Als Befehl kopieren', hints: 'Kommandozeile Konsole', fn: copyCommand },
  ].filter(Boolean));
  paintSound();
  paint();
  return { playSound, windows, fileDone, trayIcon, syncClose, afterFile, afterQueue, listEntries: () => [{ label: 'Als Batch-Datei speichern …', off: !pendingFiles().length || S.mode === 'join', fn: asBatch }], fileEntries: () => [{ label: 'Als Befehl kopieren', fn: copyCommand }] };
})();
