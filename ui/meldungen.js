// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Meldungen je Datei oder am Ende, eigener Ton, Symbol neben der Uhr, eigenes Programm nach der Arbeit und Aufträge als Batch-Datei.
// Gegenstück in Rust: src/liste/symbol.rs, befehlszeile.rs, liste.rs → eigenes_programm()
'use strict';
const Meldungen = (() => {
  // ───────── Ton ─────────
  let player = null;
  function ton() {
    if (!S.app.ton_datei) return beep();
    player?.pause();
    player = new Audio(fileUrl(S.app.ton_datei));
    player.play().catch(() => { beep(); log('', `Der eigene Ton ließ sich nicht abspielen: ${S.app.ton_datei}`); });
    setTimeout(() => player?.pause(), 15e3); // ein ganzes Lied soll es nicht werden
  }
  function maleTon() { $('#ton-name').textContent = S.app.ton_datei ? basename(S.app.ton_datei) : 'Zweiklang'; $('#ton-name').translate = !S.app.ton_datei; $('#btn-ton-weg').hidden = !S.app.ton_datei; }
  $('#btn-ton').onclick = async () => { const p = await T.dialog.open({ multiple: false, filters: [{ name: 'Tondateien', extensions: ['wav', 'mp3', 'm4a', 'ogg', 'flac', 'opus'] }] }); if (p) { S.app.ton_datei = p; settingsChanged('app.ton_datei'); maleTon(); ton(); } };
  $('#btn-ton-weg').onclick = () => { S.app.ton_datei = ''; settingsChanged('app.ton_datei'); maleTon(); ton(); };
  $('#btn-ton-probe').onclick = ton;

  // ───────── Windows-Meldung ─────────
  const vorn = () => document.hasFocus() && !versteckt;
  const windows = (titel, text) => { if (S.app.notify && has('notify') && !vorn()) invoke('notify', { title: Sprache.t(titel), body: Sprache.t(text) }).catch(() => {}); };
  /** Nach jeder Datei; die letzte meldet schon das Ende der Liste. */
  function datei(f, r, fehler) {
    if (S.app.melden_je !== 'datei' || !f || !state.files.some(x => x.status === 'queued' && !x.off)) return;
    windows(fehler ? 'Eine Datei hat nicht geklappt' : 'Eine Datei ist fertig', `${f.info.name}${r && counts(r, f.job?.mode, f.job) ? ` · ${pctChange(r.out_bytes, r.in_bytes)}` : ''}`);
  }

  // ───────── Symbol neben der Uhr ─────────
  let versteckt = false, letztes = '';
  /** Läuft bei jedem Zeichnen der Fußleiste, meldet aber nur Änderungen. */
  function symbol() {
    const an = S.app.symbol, laeuft = state.running || !!extra.jetzt;
    let text = 'GPU2Pass', anteil = -1;
    if (an && laeuft) {
      const f = state.files.find(x => x.status === 'running'), p = extra.jetzt?.prog ?? state.probe?.prog ?? f?.prog, offen = state.files.filter(x => x.status === 'queued' && !x.off).length;
      anteil = Math.max(0, Math.round((p?.fraction ?? 0) * 50) / 50);
      text = [state.paused ? Sprache.t('pausiert') : `${Math.round(anteil * 100)} %`, extra.jetzt?.titel || f?.info.name, offen && Sprache.t(`noch ${offen} ${offen === 1 ? 'Datei' : 'Dateien'}`)].filter(Boolean).join(' · ').slice(0, 120);
    }
    const m = [['zeigen', 'GPU2Pass öffnen'], ['', '']];
    if (laeuft) m.push(state.paused ? ['weiter', 'Weiter'] : ['pause', 'Pause']);
    if (working() && !state.hold) m.push(['halt', 'Nach dieser Datei anhalten']);
    if (!laeuft && state.files.some(f => !f.off && f.status !== 'done') && S.mode !== 'join') m.push(['start', 'Warteschlange starten']);
    if (m.length > 2) m.push(['', '']);
    m.push(['beenden', 'Programm beenden']);
    const plan = { an, text, anteil, pause: state.paused, menue: m.map(([k, t]) => [k, Sprache.t(t)]) }, k = an ? JSON.stringify(plan) : 'aus';
    if (k === letztes || k === 'aus' && !letztes) return;
    letztes = k;
    modul('liste', 'symbol', plan).catch(e => { S.app.symbol = false; letztes = ''; toast(e, true); });
  }
  const zuSync = () => invoke('verstecken', { an: S.app.symbol && S.app.symbol_zu }).catch(e => log('', String(e)));
  listen('symbol', was => {
    if (was === 'zeigen') { versteckt = false; render(); }
    if (was === 'pause' && !state.paused || was === 'weiter' && state.paused) togglePause();
    if (was === 'halt') { state.hold = true; renderBar(); }
    if (was === 'start') start(null, true);
  });
  listen('versteckt', () => {
    versteckt = true;
    if (load('gpu2pass.versteckt.v1')) return;
    store('gpu2pass.versteckt.v1', true);
    invoke('notify', { title: Sprache.t('GPU2Pass läuft weiter'), body: Sprache.t('Es sitzt jetzt neben der Uhr. Ein Klick darauf holt das Fenster zurück, ein Rechtsklick zeigt „Programm beenden“.') }).catch(() => {});
  });

  // ───────── Eigenes Programm nach der Arbeit ─────────
  // Steht mit Absicht nicht in den Einstellungen `S`: So kommt es nie über importierte Einstellungen, Profile oder Listen herein.
  const KEY_P = 'gpu2pass.eigenes.v1', LEER = { an: false, pfad: '', angaben: '', je: 'ende' };
  let prog = { ...LEER, ...(isObj(load(KEY_P)) ? load(KEY_P) : {}) };
  const sichern = () => { store(KEY_P, prog); male(); };
  /** „-i {datei} "zwei Wörter"“ → einzelne Angaben. Platzhalter werden erst danach gefüllt, ein Dateiname zerfällt also nie. */
  const teile = t => [...String(t).matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]);
  const fuelle = (t, x) => teile(t).map(a => a.replace(/\{(datei|original|anzahl|ordner)\}/g, (_, k) => String(x[k] ?? '')));
  function male() {
    $('#eig-pfad').textContent = prog.pfad || 'Kein Programm gewählt';
    $('#eig-pfad').translate = !prog.pfad;
    $('#eig-pfad').title = prog.pfad;
    $('#eig-an').checked = prog.an;
    $('#eig-an').disabled = !prog.pfad;
    if (document.activeElement !== $('#eig-angaben')) $('#eig-angaben').value = prog.angaben;
    $('#eig-je').value = prog.je;
    for (const id of ['#eig-mehr']) $(id).hidden = !prog.pfad;
  }
  async function starte(x) {
    try { await modul('liste', 'eigenes_programm', { pfad: prog.pfad, angaben: fuelle(prog.angaben, x) }); log('', `Eigenes Programm gestartet: ${basename(prog.pfad)}`); } catch (e) { toast(e, true); log('', String(e)); }
  }
  const nachDatei = (f, r) => { if (prog.an && prog.pfad && prog.je === 'datei' && r?.outputs?.length && !r.skipped) starte({ datei: r.outputs[0], ordner: dirname(r.outputs[0]), original: f.path, anzahl: 1 }); };
  const nachListe = run => { if (prog.an && prog.pfad && prog.je === 'ende' && run.ok) starte({ datei: run.last || '', ordner: run.last ? dirname(run.last) : '', original: '', anzahl: run.ok }); };
  $('#eig-waehlen').onclick = async () => {
    const p = await T.dialog.open({ multiple: false, filters: [{ name: 'Programme', extensions: ['exe', 'bat', 'cmd', 'com'] }] });
    if (!p || !await ask({ title: 'Dieses Programm von selbst starten?', text: `GPU2Pass startet dann ohne weitere Rückfrage: ${p}. Es darf alles, was auch du darfst. Nimm nur ein Programm, das du kennst.`, ok: 'Ja, starten lassen' })) return;
    prog = { ...prog, pfad: p, an: true };
    sichern();
  };
  $('#eig-an').onchange = ev => { prog.an = ev.target.checked; sichern(); };
  $('#eig-angaben').onchange = ev => { prog.angaben = ev.target.value; sichern(); };
  $('#eig-je').onchange = ev => { prog.je = ev.target.value; sichern(); };
  $('#eig-weg').onclick = () => { prog = { ...LEER }; sichern(); };

  // ───────── Aufträge für die Kommandozeile ─────────
  const zitat = p => `"${p.replace(/"/g, '')}"`;
  const auftraege = files => JSON.stringify({ programm: 'GPU2Pass', art: 'GPU2Pass-Auftraege', fassung: 1, auftraege: files.map(f => ({ ...buildJob(f), delete_original: false })) }, null, 1);
  /** Batch-Dateien liest Windows in UTF-8 nur nach `chcp 65001`; ein % im Pfad muss doppelt stehen. */
  const batch = (exe, liste) => ['@echo off', 'chcp 65001 >nul', 'rem Von GPU2Pass erzeugt. Die Aufträge stehen in der .json-Datei daneben.', `start "" /wait /b ${zitat(exe.replace(/%/g, '%%'))} --liste "%~dp0${liste.replace(/%/g, '%%')}"`, 'if errorlevel 1 echo Es gab Fehler, siehe oben.', 'pause', ''].join('\r\n');
  const offene = () => many() ? picked() : state.files.filter(f => !f.off && f.status !== 'done');
  async function alsBatch() {
    const l = offene();
    if (S.mode === 'join') return toast('Beim Zusammenfügen geht das nicht.');
    if (!l.length) return toast('Erst Videos einreihen.');
    const out = await T.dialog.save({ defaultPath: `GPU2Pass_${new Date().toLocaleDateString('sv-SE')}.bat`, filters: [{ name: 'Batch-Datei', extensions: ['bat'] }] });
    if (!out) return;
    try {
      const json = `${stem(out)}.auftraege.json`, exe = await modul('liste', 'programmpfad');
      await invoke('write_text', { path: `${dirname(out)}\\${json}`, text: auftraege(l) });
      await invoke('write_text', { path: out, text: batch(exe, json) });
      toast(`Gespeichert: ${basename(out)} mit ${nFiles(l.length)}. Ein Doppelklick darauf startet die Arbeit.`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: out }) });
    } catch (e) { toast(e, true); }
  }
  /** Eine Datei als kurzer Befehl. Mehr als die Optionen von `verkleinern` lässt sich so nicht sagen, sonst hilft die Batch-Datei. */
  function befehl(f, exe) {
    const C = cfg(f), v = C.video, teil = [zitat(exe), 'verkleinern', zitat(f.path)];
    const passt = isWhole(f) && isNoGeo(f.geo) && !replaces(C) && (C.mode === 'smart' && C.smart.target === 'vmaf' || C.mode === 'simple' && v.rc === 'size');
    if (!passt) return '';
    teil.push(...(C.mode === 'smart' ? { ssimu2: ['--ssimu2', C.smart.ssimu2], cvvdp: ['--cvvdp', C.smart.cvvdp] }[messart(C)] || ['--vmaf', String(C.smart.vmaf).replace(',', '.'), ...(mitRuhe(C) && C.smart.ruhig ? ['--ruhig'] : [])] : ['--max-mb', v.size_mb]), '--format', v.codec, '--container', C.out.container, '--ton', { copy: 'kopieren', none: 'ohne' }[C.audio.mode] || 'aac');
    if (v.scale_h) teil.push('--hoehe', v.scale_h);
    if (C.out.dir_mode === 'fixed' && C.out.dir) teil.push('--ziel', zitat(C.out.dir.replace(/\\+$/, '')));
    if (!Namen.ganz(C.out.suffix) && !C.out.suffix.includes('{') && C.out.suffix !== '.g2p' && C.out.suffix.trim()) teil.push('--zusatz', zitat(C.out.suffix));
    if (C.mode === 'smart' && !C.out.only_smaller) teil.push('--immer-behalten');
    return teil.join(' ');
  }
  async function kopiereBefehl() {
    const f = cur();
    if (!f) return toast('Erst Videos einreihen.');
    try {
      const b = befehl(f, await modul('liste', 'programmpfad'));
      if (!b) return toast('Für diese Einstellungen gibt es keinen kurzen Befehl (Schnitt, Zuschnitt oder besondere Art). Die Batch-Datei kann alles.', false, { label: 'Als Batch-Datei speichern', fn: alsBatch });
      await navigator.clipboard.writeText(b);
      toast('Befehl kopiert. Mit --hilfe zeigt GPU2Pass.exe alle Möglichkeiten.');
    } catch (e) { toast(e, true); }
  }

  if (window.__mock) { Object.assign(__mock.module.liste ||= {}, { symbol: a => { __mock.symbol = a; return a.an; }, eigenes_programm: a => { (__mock.eigenes ||= []).push(a); return 1; }, programmpfad: () => 'C:\\Programme\\GPU2Pass\\GPU2Pass.exe' }); __mock.commands.verstecken = a => { __mock.verstecken = a.an; }; }
  Palette.quelle(() => [
    { gruppe: 'Warteschlange', text: 'Als Batch-Datei speichern …', auch: 'Kommandozeile automatisieren Skript', fn: alsBatch },
    cur() && { gruppe: 'Warteschlange', text: 'Als Befehl kopieren', auch: 'Kommandozeile Konsole', fn: kopiereBefehl },
  ].filter(Boolean));
  maleTon();
  male();
  return { ton, windows, datei, symbol, zuSync, nachDatei, nachListe, teile, fuelle, batch, befehl, auftraege,
    liste: () => [{ label: 'Als Batch-Datei speichern …', off: !offene().length || S.mode === 'join', fn: alsBatch }], einzeln: () => [{ label: 'Als Befehl kopieren', fn: kopiereBefehl }] };
})();
