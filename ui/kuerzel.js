// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – eigene Tastenkürzel für „Verkleinern“. Vorgaben, Belegung und das Fenster zum Ändern (Tastenkürzel → Anpassen).
// Die eingebauten Tasten in app.js bleiben, wie sie sind; hier wird nur abgefangen, was jemand geändert hat.
'use strict';
const Kuerzel = (() => {
  const KEY = 'gpu2pass.tasten.v1';
  const klick = s => () => { const b = $(s); if (b && !b.disabled && !b.closest('[hidden]:not(main)')) b.click(); };
  /** [Kennung, Beschriftung, Vorgabe, Knopf mit dem Kürzel im Hinweis, Aktion, neu = hat keine eingebaute Taste in app.js] */
  const AKTIONEN = [
    ['start', 'Warteschlange starten', 'Strg+Eingabe', '', () => { if (!state.running && !extra.jetzt && !$('#btn-start').disabled) start(); }, true],
    ['pause', 'Pause / Weiter', 'Strg+P', '#btn-pause', () => { if (state.running || extra.jetzt) togglePause(); }, true],
    ['halt', 'Nach dieser Datei anhalten', '', '#btn-hold', klick('#btn-hold'), true],
    ['dateien', 'Dateien einreihen', 'Strg+O', '#btn-add', klick('#btn-add')],
    ['ordner', 'Ordner einreihen', 'Strg+Umschalt+O', '#btn-add-dir', klick('#btn-add-dir'), true],
    ['filter', 'Liste filtern', 'Strg+L', '#q-suche', () => Filter.hin(), true],
    ['umbenennen', 'Datei umbenennen', 'F2', '', () => { const f = cur(); if (f) Umbenennen.auf(f.path); }, true],
    ['einstellung', 'Einstellung suchen', 'Strg+F', '', () => sucheAuf()],
    ['verlauf', 'Verlauf', 'Strg+H', '#btn-history', () => showHistory()],
    ['klein', 'Kleines Fenster', 'Strg+M', '#btn-klein', () => Klein.auf(), true],
    ['probe', 'Probe ab dem Zeiger', 'P', '#btn-probe', klick('#btn-probe')],
    ['vergleich', 'Mit dem Original vergleichen', 'V', '', () => { const f = cur(); if (f && canCompare(f)) compareResult(f); }],
    ['play', 'Abspielen / Pause', 'Leertaste', '#t-play', () => togglePlay()],
    ['anfang', 'Bereich beginnt hier', 'I', '#c-in', () => cutEdge('start')],
    ['ende', 'Bereich endet hier', 'O', '#c-out', () => cutEdge('end')],
    ['teilen', 'Bereich teilen', 'S', '#c-split', () => split()],
    ['zuschnitt', 'Zuschneiden und drehen', 'C', '#t-crop', () => cropMode(!crop.on)],
    ['ton', 'Ton an / aus', 'M', '#t-mute', klick('#t-mute')],
    ['vollbild', 'Vollbild', 'F', '#t-voll', () => Abspiel.voll(), true],
    ['bild', 'Bild als Datei speichern', '', '#t-shot', klick('#t-shot'), true],
  ].map(([id, text, std, knopf, fn, neu]) => ({ id, text, std, knopf, fn, neu: !!neu }));
  /** Gehört dem Programm oder Windows und lässt sich nicht umbelegen. */
  const FEST = { F11: 'Vollbild', '+': 'Lauter', '-': 'Leiser', L: 'Bereich wiederholen', Esc: 'Schließen', Tab: 'Weiterspringen', Eingabe: 'Bestätigen', Entf: 'Bereich löschen', '←': 'Bild zurück', '→': 'Bild vor', '↑': 'Nächstes Keyframe', '↓': 'Voriges Keyframe', Pos1: 'Zum Anfang', Ende: 'Zum Ende', B: 'Bild ohne Farbe und Effekte', F1: 'Tastenkürzel', '?': 'Tastenkürzel',
    'Umschalt+←': 'Sekunde zurück', 'Umschalt+→': 'Sekunde vor', 'Umschalt+↑': 'Auswahl erweitern', 'Umschalt+↓': 'Auswahl erweitern', 'Umschalt+Tab': 'Weiterspringen', 'Alt+↑': 'Nach oben', 'Alt+↓': 'Nach unten', 'Alt+F4': 'Fenster schließen', F5: 'Windows', F12: 'Windows',
    'Strg+A': 'Alle auswählen', 'Strg+C': 'Kopieren', 'Strg+X': 'Ausschneiden', 'Strg+V': 'Einfügen', 'Strg+Z': 'Rückgängig', 'Strg+Y': 'Wiederholen', 'Strg+Umschalt+Z': 'Wiederholen', 'Strg+K': 'Suchen und ausführen', 'Strg+R': 'Windows', 'Strg+Umschalt+R': 'Windows', 'Strg+Umschalt+I': 'Windows',
    ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => [`Strg+${n}`, 'Arbeitsbereich wechseln'])), 'Strg+0': 'Windows', 'Strg+,': 'Einstellungen', 'Strg++': 'Windows', 'Strg+-': 'Windows' };
  const NAME = { ' ': 'Leertaste', Enter: 'Eingabe', Escape: 'Esc', Delete: 'Entf', Insert: 'Einfg', Backspace: 'Rücktaste', Home: 'Pos1', End: 'Ende', PageUp: 'Bild auf', PageDown: 'Bild ab', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };

  /** Gedrückte Tasten als „Strg+Umschalt+O“; '' = nur eine Zusatztaste oder ein Zeichen mit AltGr. */
  function aus(ev) {
    const k = ev.key;
    if (!k || /^(Control|Shift|Alt|AltGraph|Meta|OS|CapsLock|NumLock|Dead|Unidentified|Process)$/.test(k) || ev.metaKey || ev.ctrlKey && ev.altKey) return '';
    const einzeln = k.length === 1, buchstabe = einzeln && k.toUpperCase() !== k.toLowerCase();
    const shift = ev.shiftKey && (!einzeln || buchstabe || k === ' '); // bei „?“ steckt Umschalt schon im Zeichen
    return [ev.ctrlKey && 'Strg', ev.altKey && 'Alt', shift && 'Umschalt', NAME[k] || (einzeln ? k.toUpperCase() : k)].filter(Boolean).join('+');
  }
  let eigen = {};
  /** Gespeichertes prüfen: Unbekanntes, Festes und Doppeltes fällt weg. */
  function saubere(o) {
    const raus = {}, gilt = id => raus[id] ?? AKTIONEN.find(a => a.id === id).std;
    if (!isObj(o)) return raus;
    for (const a of AKTIONEN) if (typeof o[a.id] === 'string' && o[a.id] !== a.std && !FEST[o[a.id]] && o[a.id].length < 40) raus[a.id] = o[a.id];
    for (const a of AKTIONEN) if (a.id in raus && raus[a.id] && AKTIONEN.some(b => b !== a && gilt(b.id) === raus[a.id])) delete raus[a.id];
    return raus;
  }
  const taste = id => eigen[id] ?? AKTIONEN.find(a => a.id === id).std;
  const zeige = id => taste(id) || '–';
  const wer = (t, ausser) => AKTIONEN.find(a => a.id !== ausser && t && taste(a.id) === t) || null;
  /** Darf `id` diese Taste bekommen? → { ok }, { fest } oder { wer } */
  function pruefe(id, t) {
    if (!t) return { ok: true };
    if (Object.hasOwn(FEST, t)) return { fest: FEST[t] };
    const b = wer(t, id);
    return b ? { wer: b } : { ok: true };
  }
  function setze(id, t) {
    if (t === AKTIONEN.find(a => a.id === id).std) delete eigen[id]; else eigen[id] = t;
    store(KEY, eigen);
    maleTitel();
  }
  /** Welche Aktion gehört zu diesem Tastendruck? undefined = nichts Eigenes, app.js entscheidet; null = Vorgabe wurde wegbelegt, nichts tun. */
  function aktion(t) {
    if (!t) return undefined;
    const a = wer(t);
    if (a) return a.neu || t !== a.std ? a : undefined;
    return AKTIONEN.some(x => x.std === t) ? null : undefined;
  }
  window.addEventListener('keydown', ev => {
    if (ansichtJetzt !== 'video' || cmp.open || !$('#menu').hidden || $('dialog[open]')) return;
    const t = aus(ev), a = aktion(t), feld = ev.target.closest?.('input, select, textarea');
    if (a === undefined) return;
    if (feld && !ev.ctrlKey && !/^F\d/.test(t)) return; // Buchstaben gehören dem Feld
    if (ev.target.closest?.('button, summary') && ['Leertaste', 'Eingabe'].includes(t)) return;
    if (t === 'Leertaste' && ev.target.closest?.('.q-item')) return; // dort: auslassen
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (a && !ev.repeat) a.fn();
  }, true);

  // ───────── Hinweise an den Knöpfen ─────────
  const urtext = new Map();
  function maleTitel() {
    for (const a of AKTIONEN) {
      const n = a.knopf && $(a.knopf);
      if (!n) continue;
      if (!urtext.has(a.id)) urtext.set(a.id, Sprache.rohAttr(n, 'title'));
      const alt = urtext.get(a.id), t = taste(a.id);
      if (a.id in eigen) n.title = alt.replace(/ \([^()]*\)$/, '') + (t ? ` (${t})` : ''); else if (Sprache.rohAttr(n, 'title') !== alt) n.title = alt;
    }
  }

  // ───────── Fenster zum Ändern ─────────
  let bearbeiten = false, lauscht = '', meldung = null;
  const box = $('#keys-body'), knopf = $('#keys-anpassen');
  function male() {
    knopf.textContent = bearbeiten ? 'Fertig' : 'Anpassen';
    box.classList.toggle('anpassen', bearbeiten);
    if (!bearbeiten) return false;
    box.innerHTML = `<div data-kontext="kuerzel"><p class="hint">Klick auf eine Taste und drück dann die neue. Gilt im Bereich „Verkleinern“.</p>` + AKTIONEN.map(a => {
      const m = meldung?.id === a.id ? meldung : null;
      return `<div class="taste" data-id="${a.id}"><span id="kn-${a.id}">${a.text}</span><button class="btn small taste-feld${lauscht === a.id ? ' lauscht' : ''}" data-tu="neu" id="kt-${a.id}" aria-labelledby="kn-${a.id} kt-${a.id}">${lauscht === a.id ? 'Taste drücken …' : esc(zeige(a.id))}</button>` +
        `<button class="icon mini" data-tu="weg" title="Keine Taste" aria-label="Keine Taste"${taste(a.id) ? '' : ' disabled'}>×</button><button class="btn ghost small" data-tu="zurueck"${a.id in eigen ? '' : ' disabled'} title="Zurück zur Vorgabe">Vorgabe</button>` +
        (m ? `<p class="hint warnt" role="alert">${m.text}${m.nimm ? ' <button class="btn small" data-tu="nimm">Hier benutzen</button>' : ''}</p>` : '') + '</div>';
    }).join('') + `<div class="linkrow"><button class="btn ghost small" data-tu="alle"${Object.keys(eigen).length ? '' : ' disabled'}>Alle Tasten zurücksetzen</button></div></div>`;
    return true;
  }
  const fokus = (id, tu = 'neu') => box.querySelector(`[data-id="${id}"] [data-tu="${tu}"]`)?.focus();
  function versuche(id, t) {
    const p = pruefe(id, t);
    lauscht = '';
    meldung = p.fest ? { id, text: `${t} ist fest vergeben: ${p.fest}.` } : p.wer ? { id, text: `${t} gehört schon zu „${p.wer.text}“.`, nimm: { t, von: p.wer.id } } : null;
    if (p.ok) setze(id, t);
    male();
    fokus(id, p.wer ? 'nimm' : 'neu');
  }
  box.addEventListener('click', ev => {
    const b = ev.target.closest('[data-tu]'), id = b?.closest('[data-id]')?.dataset.id;
    if (!b) return;
    const tu = b.dataset.tu;
    if (tu === 'neu') { lauscht = lauscht === id ? '' : id; meldung = null; male(); return fokus(id); }
    if (tu === 'weg') return versuche(id, '');
    if (tu === 'zurueck') return versuche(id, AKTIONEN.find(a => a.id === id).std);
    if (tu === 'nimm') { const m = meldung.nimm; setze(m.von, ''); return versuche(id, m.t); }
    if (tu === 'alle') { eigen = {}; meldung = null; lauscht = ''; store(KEY, eigen); maleTitel(); male(); knopf.focus(); }
  });
  $('#dlg-keys').addEventListener('keydown', ev => {
    if (!lauscht) return;
    ev.preventDefault();
    ev.stopPropagation();
    const t = aus(ev), id = lauscht;
    if (t === 'Esc') { lauscht = ''; male(); return fokus(id); }
    if (t) versuche(id, t);
  }, true);
  $('#dlg-keys').addEventListener('cancel', ev => { if (lauscht) ev.preventDefault(); });
  $('#dlg-keys').addEventListener('close', () => { bearbeiten = false; lauscht = ''; meldung = null; });
  knopf.onclick = () => { bearbeiten = !bearbeiten; lauscht = ''; meldung = null; paintKeys(); };
  function laden(o) { eigen = saubere(o); store(KEY, eigen); maleTitel(); }
  eigen = saubere(load(KEY));
  maleTitel();
  Palette.quelle(() => [{ gruppe: 'Fenster', text: 'Tastenkürzel anpassen …', auch: 'eigene Tasten belegen', fn: () => { bearbeiten = true; showKeys(); } }]);
  return { aus, pruefe, setze, aktion, saubere, taste, zeige, male, laden, AKTIONEN, FEST, get eigene() { return eigen; } };
})();
