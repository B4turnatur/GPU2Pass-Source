// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – kleines Fenster, wach halten, was nach der Liste passiert, Ergebnisse mit der Maus herausziehen.
// Gegenstück in Rust: main.rs → klein(), finish_action(), drag_files(); win.rs; liste.rs
'use strict';
if (window.__mock) {
  Object.assign(__mock.commands, { klein: a => { __mock.klein = a; }, finish_action: a => { (__mock.nachher ||= []).push(a.kind); }, drag_files: async a => { __mock.gezogen = a.paths; await new Promise(r => setTimeout(r, 300)); return true; } });
  __mock.module.liste = { ...__mock.module.liste, wach: a => { __mock.wach = a.an; }, energie: () => ({ schlaf: true, ruhe: !/ruhelos/.test(location.search) }) };
}

// ───────── Kleines Fenster: nur Fortschritt, Restzeit, Pause und Abbrechen ─────────
const Klein = (() => {
  let an = false, laeuft = false;
  async function setze(soll) {
    if (soll === an || laeuft) return;
    laeuft = true;
    try {
      await invoke('klein', { an: soll, vorn: S.app.klein_vorn });
      an = soll;
      document.body.classList.toggle('klein', an);
      paintVorn();
      if (!an) render();
    } catch (e) { toast(e, true); }
    laeuft = false;
  }
  function auf() {
    if ($('dialog[open]')) return;
    if (cmp.open) closeCompare();
    closeMenu();
    return setze(true);
  }
  const zu = () => setze(false);
  function paintVorn() { const b = $('#klein-vorn'); b.classList.toggle('on', S.app.klein_vorn); b.setAttribute('aria-pressed', S.app.klein_vorn); }
  $('#btn-klein').onclick = auf;
  $('#klein-zu').onclick = zu;
  $('#klein-vorn').onclick = () => {
    S.app.klein_vorn = !S.app.klein_vorn;
    saveSettings();
    paintVorn();
    invoke('klein', { an: true, vorn: S.app.klein_vorn }).catch(e => toast(e, true));
  };
  // Alles andere ist hier nicht zu sehen, also darf auch keine Taste darauf wirken
  window.addEventListener('keydown', ev => {
    if (!an || $('dialog[open]')) return;
    if (ev.key === 'Escape') zu();
    else if (ev.key === 'Tab' || ev.target.closest?.('button') && [' ', 'Enter'].includes(ev.key)) return;
    ev.stopImmediatePropagation();
    if (ev.key !== 'F4' || !ev.altKey) ev.preventDefault();
  }, true);
  Palette.quelle(() => [{ gruppe: 'Fenster', text: 'Kleines Fenster', auch: 'kompakt mini Fortschritt Vordergrund', taste: Kuerzel.zeige('klein'), fn: auf }]);
  return { auf, zu, get an() { return an; } };
})();

// ───────── PC wach halten, solange gearbeitet oder auf einen geplanten Start gewartet wird ─────────
const Wach = (() => {
  let ist = false;
  /** Läuft bei jedem Zeichnen der Fußleiste; gemeldet wird nur eine Änderung. */
  function sync() {
    const soll = S.app.wach && ((state.running || extra.jetzt && !extra.jetzt.still) && (!state.paused || Automatik.wartet));
    if (soll === ist) return;
    ist = soll;
    modul('liste', 'wach', { an: soll }).catch(e => log('', String(e)));
  }
  return { sync, get ist() { return ist; } };
})();

// ───────── Wenn alles fertig ist ─────────
const Danach = (() => {
  const WARTEN = 60e3;
  const ART = {
    shutdown: ['PC wird heruntergefahren', 'Alles ist verarbeitet. Der PC fährt in {} Sekunden herunter.', 'Nicht herunterfahren', 'Herunterfahren abgeblasen.'],
    sleep: ['PC geht schlafen', 'Alles ist verarbeitet. Der PC geht in {} Sekunden schlafen.', 'Nicht schlafen legen', 'Der PC bleibt an.'],
    hibernate: ['PC geht in den Ruhezustand', 'Alles ist verarbeitet. Der PC geht in {} Sekunden in den Ruhezustand.', 'Kein Ruhezustand', 'Der PC bleibt an.'],
  };
  /** Herunterfahren plant Windows selbst mit Frist, Schlafen und Ruhezustand löst nach derselben Frist das Fenster aus. */
  async function tu(kind) {
    if (kind === 'exit') return invoke('finish_action', { kind });
    if (!ART[kind]) return;
    const [titel, satz, nein, abgeblasen] = ART[kind], ende = Date.now() + tu.warten, text = () => satz.replace('{}', Math.max(0, Math.ceil((ende - Date.now()) / 1000)));
    if (kind === 'shutdown') try { await invoke('finish_action', { kind, text: Sprache.t('GPU2Pass ist fertig – der PC wird heruntergefahren.') }); } catch (e) { return toast(e, true); }
    let offen = true, gestoppt = false;
    const uhr = setInterval(() => {
      if (offen) $('#dlg-ask p').textContent = text();
      if (Date.now() < ende) return;
      clearInterval(uhr);
      if (kind === 'shutdown' || gestoppt) return;
      if (offen) { $('#dlg-ask').close('0'); ask.done(false); }
      if (state.running || extra.jetzt) return toast('Es läuft wieder etwas, der PC bleibt an.');
      invoke('finish_action', { kind }).catch(e => toast(e, true));
    }, 500);
    // So lange sichtbar, bis man sich entschieden hat (ein Hinweis unten könnte überdeckt werden)
    gestoppt = await ask({ title: titel, text: text(), ok: nein, cancel: 'Ist gut' });
    offen = false;
    if (!gestoppt) return;
    clearInterval(uhr);
    if (kind === 'shutdown') try { await invoke('finish_action', { kind: 'abort' }); } catch (e) { return toast(e, true); }
    toast(abgeblasen);
  }
  tu.warten = WARTEN;
  /** Was dieser PC nicht kann, ist in der Auswahl gesperrt. */
  modul('liste', 'energie').then(r => {
    for (const [v, geht] of [['sleep', r.schlaf], ['hibernate', r.ruhe]]) { const o = $(`[data-k="app.when_done"] option[value=${v}]`); o.disabled = !geht; if (!geht) o.title = 'Das kann dieser PC nicht oder es ist in Windows ausgeschaltet.'; }
  }).catch(() => {});
  return { tu };
})();

// ───────── Fertige Dateien mit der Maus herausziehen ─────────
const Ziehen = (() => {
  let an = false, zug = null;
  async function los(files) {
    const paths = fertige(files).flatMap(f => f.result.outputs);
    if (an || !paths.length) return false;
    an = true;
    try { if (await invoke('drag_files', { paths })) toast(paths.length === 1 ? 'Datei abgelegt.' : `${paths.length} Dateien abgelegt.`); } catch (e) { toast(e, true); }
    setTimeout(() => { an = false; }, 100); // die Ereignisse vom Ablegen im eigenen Fenster kommen etwas später
    return true;
  }
  // Griff beim Ergebnis
  $('#result').addEventListener('pointerdown', ev => { if (ev.button === 0 && ev.target.closest('[data-act=ziehen]')) zug = { x: ev.clientX, y: ev.clientY }; });
  $('#result').addEventListener('dragstart', ev => ev.preventDefault());
  window.addEventListener('pointermove', ev => {
    if (!zug || Math.hypot(ev.clientX - zug.x, ev.clientY - zug.y) < 6) return;
    zug = null;
    if (ev.buttons & 1 && cur()) los([cur()]);
  });
  window.addEventListener('pointerup', () => { zug = null; });
  /** Zeile der Liste über den Rand des Fensters gezogen: fertige Dateien wandern hinaus statt umzusortieren. */
  const hinaus = (ev, f) => (ev.clientX < 0 || ev.clientY < 0 || ev.clientX >= innerWidth || ev.clientY >= innerHeight) && fertige(dragged(f)).length > 0;
  return { los, hinaus, get an() { return an; } };
})();
