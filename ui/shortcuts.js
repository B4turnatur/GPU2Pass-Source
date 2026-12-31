// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – eigene Tastenkürzel für „Verkleinern“. Vorgaben, Belegung und das Fenster zum Ändern (Tastenkürzel → Anpassen).
// Die eingebauten Tasten in app.js bleiben, wie sie sind; hier wird nur abgefangen, was jemand geändert hat.
'use strict';
const Shortcuts = (() => {
  const KEY = 'gpu2pass.tasten.v1';
  const clicked = s => () => { const b = $(s); if (b && !b.disabled && !b.closest('[hidden]:not(main)')) b.click(); };
  /** [Kennung, Beschriftung, Vorgabe, Knopf mit dem Kürzel im Hinweis, Aktion, neu = hat keine eingebaute Taste in app.js] */
  const ACTIONS = [
    ['start', 'Warteschlange starten', 'Strg+Eingabe', '', () => { if (!state.running && !extra.current && !$('#btn-start').disabled) start(); }, true],
    ['pause', 'Pause / Weiter', 'Strg+P', '#btn-pause', () => { if (state.running || extra.current) togglePause(); }, true],
    ['halt', 'Nach dieser Datei anhalten', '', '#btn-hold', clicked('#btn-hold'), true],
    ['dateien', 'Dateien einreihen', 'Strg+O', '#btn-add', clicked('#btn-add')],
    ['ordner', 'Ordner einreihen', 'Strg+Umschalt+O', '#btn-add-dir', clicked('#btn-add-dir'), true],
    ['filter', 'Liste filtern', 'Strg+L', '#q-suche', () => Filter.focusSearch(), true],
    ['umbenennen', 'Datei umbenennen', 'F2', '', () => { const f = cur(); if (f) Rename.open(f.path); }, true],
    ['einstellung', 'Einstellung suchen', 'Strg+F', '', () => openSettingsSearch()],
    ['verlauf', 'Verlauf', 'Strg+H', '#btn-history', () => showHistory()],
    ['klein', 'Kleines Fenster', 'Strg+M', '#btn-klein', () => MiniWindow.open(), true],
    ['probe', 'Probe ab dem Zeiger', 'P', '#btn-probe', clicked('#btn-probe')],
    ['vergleich', 'Mit dem Original vergleichen', 'V', '', () => { const f = cur(); if (f && canCompare(f)) compareResult(f); }],
    ['play', 'Abspielen / Pause', 'Leertaste', '#t-play', () => togglePlay()],
    ['anfang', 'Bereich beginnt hier', 'I', '#c-in', () => cutEdge('start')],
    ['ende', 'Bereich endet hier', 'O', '#c-out', () => cutEdge('end')],
    ['teilen', 'Bereich teilen', 'S', '#c-split', () => split()],
    ['zuschnitt', 'Zuschneiden und drehen', 'C', '#t-crop', () => cropMode(!crop.on)],
    ['ton', 'Ton an / aus', 'M', '#t-mute', clicked('#t-mute')],
    ['vollbild', 'Vollbild', 'F', '#t-voll', () => Playback.toggleFull(), true],
    ['bild', 'Bild als Datei speichern', '', '#t-shot', clicked('#t-shot'), true],
  ].map(([id, text, standard, button, fn, next]) => ({ id, text, std: standard, knopf: button, fn, neu: !!next }));
  /** Gehört dem Programm oder Windows und lässt sich nicht umbelegen. */
  const FIXED = { F11: 'Vollbild', '+': 'Lauter', '-': 'Leiser', L: 'Bereich wiederholen', Esc: 'Schließen', Tab: 'Weiterspringen', Eingabe: 'Bestätigen', Entf: 'Bereich löschen', '←': 'Bild zurück', '→': 'Bild vor', '↑': 'Nächstes Keyframe', '↓': 'Voriges Keyframe', Pos1: 'Zum Anfang', Ende: 'Zum Ende', B: 'Bild ohne Farbe und Effekte', F1: 'Tastenkürzel', '?': 'Tastenkürzel',
    'Umschalt+←': 'Sekunde zurück', 'Umschalt+→': 'Sekunde vor', 'Umschalt+↑': 'Auswahl erweitern', 'Umschalt+↓': 'Auswahl erweitern', 'Umschalt+Tab': 'Weiterspringen', 'Alt+↑': 'Nach oben', 'Alt+↓': 'Nach unten', 'Alt+F4': 'Fenster schließen', F5: 'Windows', F12: 'Windows',
    'Strg+A': 'Alle auswählen', 'Strg+C': 'Kopieren', 'Strg+X': 'Ausschneiden', 'Strg+V': 'Einfügen', 'Strg+Z': 'Rückgängig', 'Strg+Y': 'Wiederholen', 'Strg+Umschalt+Z': 'Wiederholen', 'Strg+K': 'Suchen und ausführen', 'Strg+R': 'Windows', 'Strg+Umschalt+R': 'Windows', 'Strg+Umschalt+I': 'Windows',
    ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => [`Strg+${n}`, 'Arbeitsbereich wechseln'])), 'Strg+0': 'Windows', 'Strg+,': 'Einstellungen', 'Strg++': 'Windows', 'Strg+-': 'Windows' };
  const KEY_NAMES = { ' ': 'Leertaste', Enter: 'Eingabe', Escape: 'Esc', Delete: 'Entf', Insert: 'Einfg', Backspace: 'Rücktaste', Home: 'Pos1', End: 'Ende', PageUp: 'Bild auf', PageDown: 'Bild ab', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };

  /** Gedrückte Tasten als „Strg+Umschalt+O“; '' = nur eine Zusatztaste oder ein Zeichen mit AltGr. */
  function keyFrom(ev) {
    const k = ev.key;
    if (!k || /^(Control|Shift|Alt|AltGraph|Meta|OS|CapsLock|NumLock|Dead|Unidentified|Process)$/.test(k) || ev.metaKey || ev.ctrlKey && ev.altKey) return '';
    const single = k.length === 1, letter = single && k.toUpperCase() !== k.toLowerCase();
    const shift = ev.shiftKey && (!single || letter || k === ' '); // bei „?“ steckt Umschalt schon im Zeichen
    return [ev.ctrlKey && 'Strg', ev.altKey && 'Alt', shift && 'Umschalt', KEY_NAMES[k] || (single ? k.toUpperCase() : k)].filter(Boolean).join('+');
  }
  let own = {};
  /** Gespeichertes prüfen: Unbekanntes, Festes und Doppeltes fällt weg. */
  function sanitize(o) {
    const out = {}, applies = id => out[id] ?? ACTIONS.find(a => a.id === id).std;
    if (!isObj(o)) return out;
    for (const a of ACTIONS) if (typeof o[a.id] === 'string' && o[a.id] !== a.std && !FIXED[o[a.id]] && o[a.id].length < 40) out[a.id] = o[a.id];
    for (const a of ACTIONS) if (a.id in out && out[a.id] && ACTIONS.some(b => b !== a && applies(b.id) === out[a.id])) delete out[a.id];
    return out;
  }
  const keyFor = id => own[id] ?? ACTIONS.find(a => a.id === id).std;
  const show = id => keyFor(id) || '–';
  const ownerOf = (t, except) => ACTIONS.find(a => a.id !== except && t && keyFor(a.id) === t) || null;
  /** Darf `id` diese Taste bekommen? → { ok }, { fest } oder { wer } */
  function check(id, t) {
    if (!t) return { ok: true };
    if (Object.hasOwn(FIXED, t)) return { fest: FIXED[t] };
    const b = ownerOf(t, id);
    return b ? { wer: b } : { ok: true };
  }
  function set(id, t) {
    if (t === ACTIONS.find(a => a.id === id).std) delete own[id]; else own[id] = t;
    store(KEY, own);
    paintTitles();
  }
  /** Welche Aktion gehört zu diesem Tastendruck? undefined = nichts Eigenes, app.js entscheidet; null = Vorgabe wurde wegbelegt, nichts tun. */
  function action(t) {
    if (!t) return undefined;
    const a = ownerOf(t);
    if (a) return a.neu || t !== a.std ? a : undefined;
    return ACTIONS.some(x => x.std === t) ? null : undefined;
  }
  window.addEventListener('keydown', ev => {
    if (currentArea !== 'video' || cmp.open || !$('#menu').hidden || $('dialog[open]')) return;
    const t = keyFrom(ev), a = action(t), field = ev.target.closest?.('input, select, textarea');
    if (a === undefined) return;
    if (field && !ev.ctrlKey && !/^F\d/.test(t)) return; // Buchstaben gehören dem Feld
    if (ev.target.closest?.('button, summary') && ['Leertaste', 'Eingabe'].includes(t)) return;
    if (t === 'Leertaste' && ev.target.closest?.('.q-item')) return; // dort: auslassen
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (a && !ev.repeat) a.fn();
  }, true);

  // ───────── Hinweise an den Knöpfen ─────────
  const originalText = new Map();
  function paintTitles() {
    for (const a of ACTIONS) {
      const n = a.knopf && $(a.knopf);
      if (!n) continue;
      if (!originalText.has(a.id)) originalText.set(a.id, Language.rawAttr(n, 'title'));
      const old = originalText.get(a.id), t = keyFor(a.id);
      if (a.id in own) n.title = old.replace(/ \([^()]*\)$/, '') + (t ? ` (${t})` : ''); else if (Language.rawAttr(n, 'title') !== old) n.title = old;
    }
  }

  // ───────── Fenster zum Ändern ─────────
  let editing = false, listening = '', message = null;
  const box = $('#keys-body'), button = $('#keys-anpassen');
  function paint() {
    button.textContent = editing ? 'Fertig' : 'Anpassen';
    box.classList.toggle('anpassen', editing);
    if (!editing) return false;
    box.innerHTML = `<div data-kontext="kuerzel"><p class="hint">Klick auf eine Taste und drück dann die neue. Gilt im Bereich „Verkleinern“.</p>` + ACTIONS.map(a => {
      const m = message?.id === a.id ? message : null;
      return `<div class="taste" data-id="${a.id}"><span id="kn-${a.id}">${a.text}</span><button class="btn small taste-feld${listening === a.id ? ' lauscht' : ''}" data-tu="neu" id="kt-${a.id}" aria-labelledby="kn-${a.id} kt-${a.id}">${listening === a.id ? 'Taste drücken …' : esc(show(a.id))}</button>` +
        `<button class="icon mini" data-tu="weg" title="Keine Taste" aria-label="Keine Taste"${keyFor(a.id) ? '' : ' disabled'}>×</button><button class="btn ghost small" data-tu="zurueck"${a.id in own ? '' : ' disabled'} title="Zurück zur Vorgabe">Vorgabe</button>` +
        (m ? `<p class="hint warnt" role="alert">${m.text}${m.nimm ? ' <button class="btn small" data-tu="nimm">Hier benutzen</button>' : ''}</p>` : '') + '</div>';
    }).join('') + `<div class="linkrow"><button class="btn ghost small" data-tu="alle"${Object.keys(own).length ? '' : ' disabled'}>Alle Tasten zurücksetzen</button></div></div>`;
    return true;
  }
  const focused = (id, act = 'neu') => box.querySelector(`[data-id="${id}"] [data-tu="${act}"]`)?.focus();
  function tryKey(id, t) {
    const p = check(id, t);
    listening = '';
    message = p.fest ? { id, text: `${t} ist fest vergeben: ${p.fest}.` } : p.wer ? { id, text: `${t} gehört schon zu „${p.wer.text}“.`, nimm: { t, von: p.wer.id } } : null;
    if (p.ok) set(id, t);
    paint();
    focused(id, p.wer ? 'nimm' : 'neu');
  }
  box.addEventListener('click', ev => {
    const b = ev.target.closest('[data-tu]'), id = b?.closest('[data-id]')?.dataset.id;
    if (!b) return;
    const act = b.dataset.tu;
    if (act === 'neu') { listening = listening === id ? '' : id; message = null; paint(); return focused(id); }
    if (act === 'weg') return tryKey(id, '');
    if (act === 'zurueck') return tryKey(id, ACTIONS.find(a => a.id === id).std);
    if (act === 'nimm') { const m = message.nimm; set(m.von, ''); return tryKey(id, m.t); }
    if (act === 'alle') { own = {}; message = null; listening = ''; store(KEY, own); paintTitles(); paint(); button.focus(); }
  });
  $('#dlg-keys').addEventListener('keydown', ev => {
    if (!listening) return;
    ev.preventDefault();
    ev.stopPropagation();
    const t = keyFrom(ev), id = listening;
    if (t === 'Esc') { listening = ''; paint(); return focused(id); }
    if (t) tryKey(id, t);
  }, true);
  $('#dlg-keys').addEventListener('cancel', ev => { if (listening) ev.preventDefault(); });
  $('#dlg-keys').addEventListener('close', () => { editing = false; listening = ''; message = null; });
  button.onclick = () => { editing = !editing; listening = ''; message = null; paintKeys(); };
  function restoreFrom(o) { own = sanitize(o); store(KEY, own); paintTitles(); }
  own = sanitize(load(KEY));
  paintTitles();
  Palette.source(() => [{ group: 'Fenster', text: 'Tastenkürzel anpassen …', hints: 'eigene Tasten belegen', fn: () => { editing = true; showKeys(); } }]);
  return { keyFor, show, paint, restoreFrom, ACTIONS, get own() { return own; } };
})();
