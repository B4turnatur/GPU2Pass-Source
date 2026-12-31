// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – kleines Fenster, wach halten, was nach der Liste passiert, Ergebnisse mit der Maus herausziehen.
// Gegenstück in Rust: main.rs → klein(), finish_action(), drag_files(); win.rs; liste.rs
'use strict';

// ───────── Kleines Fenster: nur Fortschritt, Restzeit, Pause und Abbrechen ─────────
const MiniWindow = (() => {
  let on = false, running = false;
  async function setMini(wanted) {
    if (wanted === on || running) return;
    running = true;
    try {
      await invoke('klein', { an: wanted, vorn: S.app.klein_vorn });
      on = wanted;
      document.body.classList.toggle('klein', on);
      paintFront();
      if (!on) render();
    } catch (e) { toast(e, true); }
    running = false;
  }
  function open() {
    if ($('dialog[open]')) return;
    if (cmp.open) closeCompare();
    closeMenu();
    return setMini(true);
  }
  const closeMini = () => setMini(false);
  function paintFront() { const b = $('#klein-vorn'); b.classList.toggle('on', S.app.klein_vorn); b.setAttribute('aria-pressed', S.app.klein_vorn); }
  $('#btn-klein').onclick = open;
  $('#klein-zu').onclick = closeMini;
  $('#klein-vorn').onclick = () => {
    S.app.klein_vorn = !S.app.klein_vorn;
    saveSettings();
    paintFront();
    invoke('klein', { an: true, vorn: S.app.klein_vorn }).catch(e => toast(e, true));
  };
  // Alles andere ist hier nicht zu sehen, also darf auch keine Taste darauf wirken
  window.addEventListener('keydown', ev => {
    if (!on || $('dialog[open]')) return;
    if (ev.key === 'Escape') closeMini();
    else if (ev.key === 'Tab' || ev.target.closest?.('button') && [' ', 'Enter'].includes(ev.key)) return;
    ev.stopImmediatePropagation();
    if (ev.key !== 'F4' || !ev.altKey) ev.preventDefault();
  }, true);
  Palette.source(() => [{ group: 'Fenster', text: 'Kleines Fenster', hints: 'kompakt mini Fortschritt Vordergrund', key: Shortcuts.show('klein'), fn: open }]);
  return { open, close: closeMini };
})();

// ───────── PC wach halten, solange gearbeitet oder auf einen geplanten Start gewartet wird ─────────
const KeepAwake = (() => {
  let sent = false;
  /** Läuft bei jedem Zeichnen der Fußleiste; gemeldet wird nur eine Änderung. */
  function sync() {
    const wanted = S.app.wach && ((state.running || extra.current && !extra.current.still) && (!state.paused || AutoPause.wartet));
    if (wanted === sent) return;
    sent = wanted;
    callModule('liste', 'wach', { an: wanted }).catch(e => log('', String(e)));
  }
  return { sync };
})();

// ───────── Wenn alles fertig ist ─────────
const AfterRun = (() => {
  const GRACE_MS = 60e3;
  const KIND = {
    shutdown: ['PC wird heruntergefahren', 'Alles ist verarbeitet. Der PC fährt in {} Sekunden herunter.', 'Nicht herunterfahren', 'Herunterfahren abgeblasen.'],
    sleep: ['PC geht schlafen', 'Alles ist verarbeitet. Der PC geht in {} Sekunden schlafen.', 'Nicht schlafen legen', 'Der PC bleibt an.'],
    hibernate: ['PC geht in den Ruhezustand', 'Alles ist verarbeitet. Der PC geht in {} Sekunden in den Ruhezustand.', 'Kein Ruhezustand', 'Der PC bleibt an.'],
  };
  /** Herunterfahren plant Windows selbst mit Frist, Schlafen und Ruhezustand löst nach derselben Frist das Fenster aus. */
  async function act(kind) {
    if (kind === 'exit') return invoke('finish_action', { kind });
    if (!KIND[kind]) return;
    const [title, message, no, calledOff] = KIND[kind], deadline = Date.now() + act.GRACE, text = () => message.replace('{}', Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    if (kind === 'shutdown') try { await invoke('finish_action', { kind, text: Language.t('GPU2Pass ist fertig – der PC wird heruntergefahren.') }); } catch (e) { return toast(e, true); }
    let pending = true, stopped = false;
    const timer = setInterval(() => {
      if (pending) $('#dlg-ask p').textContent = text();
      if (Date.now() < deadline) return;
      clearInterval(timer);
      if (kind === 'shutdown' || stopped) return;
      if (pending) { $('#dlg-ask').close('0'); ask.done(false); }
      if (state.running || extra.current) return toast('Es läuft wieder etwas, der PC bleibt an.');
      invoke('finish_action', { kind }).catch(e => toast(e, true));
    }, 500);
    // So lange sichtbar, bis man sich entschieden hat (ein Hinweis unten könnte überdeckt werden)
    stopped = await ask({ title: title, text: text(), ok: no, cancel: 'Ist gut' });
    pending = false;
    if (!stopped) return;
    clearInterval(timer);
    if (kind === 'shutdown') try { await invoke('finish_action', { kind: 'abort' }); } catch (e) { return toast(e, true); }
    toast(calledOff);
  }
  act.GRACE = GRACE_MS;
  /** Was dieser PC nicht kann, ist in der Auswahl gesperrt. */
  callModule('liste', 'energie').then(r => {
    for (const [v, works] of [['sleep', r.schlaf], ['hibernate', r.ruhe]]) { const o = $(`[data-k="app.when_done"] option[value=${v}]`); o.disabled = !works; if (!works) o.title = 'Das kann dieser PC nicht oder es ist in Windows ausgeschaltet.'; }
  }).catch(() => {});
  return { act };
})();

// ───────── Fertige Dateien mit der Maus herausziehen ─────────
const DragOut = (() => {
  let on = false, drag = null;
  const go = files => dragPaths(finishedFiles(files).flatMap(f => f.result.outputs));
  /** Dateien aus dem Fenster in ein anderes Programm ziehen. Es entsteht immer eine Kopie, das Original bleibt liegen. */
  async function dragPaths(paths) {
    if (on || !paths.length) return false;
    on = true;
    try { if (await invoke('drag_files', { paths })) toast(paths.length === 1 ? 'Datei abgelegt.' : `${paths.length} Dateien abgelegt.`); } catch (e) { toast(e, true); }
    setTimeout(() => { on = false; }, 100); // die Ereignisse vom Ablegen im eigenen Fenster kommen etwas später
    return true;
  }
  // Griff beim Ergebnis
  $('#result').addEventListener('pointerdown', ev => { if (ev.button === 0 && ev.target.closest('[data-act=ziehen]')) drag = { x: ev.clientX, y: ev.clientY }; });
  $('#result').addEventListener('dragstart', ev => ev.preventDefault());
  window.addEventListener('pointermove', ev => {
    if (!drag || Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 6) return;
    drag = null;
    if (ev.buttons & 1 && cur()) go([cur()]);
  });
  window.addEventListener('pointerup', () => { drag = null; });
  /** Zeile der Liste über den Rand des Fensters gezogen: fertige Dateien wandern hinaus statt umzusortieren. */
  const leavesWindow = (ev, f) => (ev.clientX < 0 || ev.clientY < 0 || ev.clientX >= innerWidth || ev.clientY >= innerHeight) && finishedFiles(dragged(f)).length > 0;
  return { go, dragPaths, leavesWindow, get on() { return on; } };
})();
