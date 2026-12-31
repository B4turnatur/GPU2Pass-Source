// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – „Suchen und ausführen“ (Strg+K): alle Aktionen, Profile, Arbeitsbereiche, Einstellungen und Dateien an einer Stelle.
// Andere Module hängen eigene Einträge an: Palette.quelle(() => [{ gruppe: 'Editor', text: 'Neue Spur', taste: 'T', fn: () => … }])
'use strict';
const Palette = (() => {
  const dlg = $('#palette'), field = $('#pal-q'), list = $('#pal-liste'), KEY = 'gpu2pass.palette.v1', sources = [];
  let all = [], hits = [], choice = 0, recent = Array.isArray(load(KEY)) ? load(KEY) : [];
  const plain = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''), short = s => plain(s).replace(/([aou])e/g, '$1'); // „schaerfen“ findet auch „Schärfen“
  /** Aktion, die nur in „Verkleinern“ Sinn ergibt: vorher dorthin wechseln. */
  const inShrink = fn => () => { if (currentArea !== 'video') showArea('video'); fn(); };
  /** Vorhandener Knopf als Eintrag; fehlt, wenn er gerade nichts tun kann. */
  const button = (id, text, key, group = 'Aktionen') => {
    const b = $(id);
    return !b.disabled && !b.closest('[hidden]:not(main)') && { group, text, key, fn: inShrink(() => b.click()) };
  };
  const along = id => { const t = Shortcuts.keyFor(id).replaceAll('+', ' '); return t || undefined; }; // die gerade gültige Taste
  function collect() {
    const f = cur(), fromMenu = (group, items, prefix = '') => items.filter(x => x && x !== '-' && !x.off).map(x => ({ group, text: prefix + x.label, fn: inShrink(x.fn) }));
    const profile = [...Object.keys(profiles), ...Object.keys(BUILTIN), ...Object.keys(SHARE).filter(n => !NEEDS[n] || has(NEEDS[n]))];
    const settingRows = $$('#settings .row, #ansicht-einstellungen .row').filter(r => !r.parentElement.closest('.row') && !(r.closest('[data-feat]') && !has(r.closest('[data-feat]').dataset.feat))).map(r => {
      const name = Language.raw(r.querySelector(':scope > span, :scope > .lbl > span')?.firstChild).trim(), t = r.closest('.set-teil'), app = r.closest('.ein-teil'), unavailable = !!r.closest('[hidden]:not(main)');
      return name && { group: 'Einstellungen', text: name, info: unavailable ? 'gerade ausgeblendet' : app ? SettingsArea.name(app.dataset.seite) : t ? Language.raw($(`#set-reiter [data-teil="${t.dataset.teil}"]`)) : '', weg: unavailable, hints: Language.raw(r.querySelector('small')), fn: (app ? x => x : inShrink)(() => unavailable ? toast(`„${name}“ gehört zu einer anderen Auswahl und ist gerade ausgeblendet.`) : showRow(r)) };
    }).filter((z, i, a) => z && (!z.weg || a.find(x => x?.text === z.text && !x.weg) === undefined && a.findIndex(x => x?.text === z.text) === i));
    return [
      button('#btn-start', Language.raw($('#btn-start')) === 'Start' ? 'Warteschlange starten' : Language.raw($('#btn-start')), along('start')),
      button('#btn-pause', Language.raw($('#btn-pause')), along('pause')),
      button('#btn-hold', state.hold ? 'Doch nicht danach anhalten' : 'Nach dieser Datei anhalten', along('halt')),
      button('#btn-probe', 'Probe ab dem Zeiger', along('probe')),
      { group: 'Aktionen', text: 'Dateien einreihen', key: along('dateien'), fn: inShrink(() => $('#btn-add').click()) },
      { group: 'Aktionen', text: 'Ordner einreihen', key: along('ordner'), fn: inShrink(() => $('#btn-add-dir').click()) },
      steps.undo.length && { group: 'Aktionen', text: `Rückgängig: ${steps.undo.at(-1).label}`, key: 'Strg Z', fn: inShrink(undo) },
      steps.redo.length && { group: 'Aktionen', text: `Wiederholen: ${steps.redo.at(-1).label}`, key: 'Strg Y', fn: inShrink(redo) },
      ...areaOrder(true).map(a => { const nr = areaOrder().includes(a) && areaNumber(a.id); return { group: 'Arbeitsbereiche', text: a.name, key: nr ? `Strg ${nr}` : undefined, fn: () => showArea(a.id) }; }),
      ...[['#t-play', 'Abspielen / Pause', along('play')], ['#c-in', 'Bereich beginnt hier', along('anfang')], ['#c-out', 'Bereich endet hier', along('ende')], ['#c-split', 'Bereich teilen', along('teilen')], ['#c-del', 'Bereich löschen', 'Entf'], ['#c-reset', 'Schnitt zurücksetzen'],
        ['#t-crop', 'Zuschneiden, drehen, spiegeln', along('zuschnitt')], ['#t-shot', 'Bild als Datei speichern', along('bild')], ['#t-mute', 'Ton an / aus', along('ton')], ['#tl-fit', 'Zeitleiste ganz zeigen']].map(([id, t, k]) => button(id, t, k, 'Vorschau und Schnitt')),
      ...Object.entries(MODES).filter(([m]) => !$(`.modes [data-v="${m}"]`).hidden).map(([m, [name, text]]) => ({ group: 'Art', text: name, hints: text, fn: inShrink(() => $(`.modes [data-v="${m}"]`).click()) })),
      ...profile.map(n => ({ group: 'Profile', text: n, own: Object.hasOwn(profiles, n), info: n === state.profile ? 'aktiv' : '', fn: inShrink(() => useProfile(n)) })),
      ...(many() ? [] : f ? fromMenu('Gewählte Datei', fileItems(f)) : []),
      ...fromMenu('Warteschlange', listItems()),
      { group: 'Fenster', text: 'Verlauf', key: along('verlauf'), fn: showHistory },
      { group: 'Fenster', text: 'Tastenkürzel', key: 'F1', fn: showKeys },
      { group: 'Fenster', text: 'Protokoll', fn: () => $('#btn-log').click() },
      { group: 'Fenster', text: 'Spaltenbreiten zurücksetzen', fn: inShrink(resetColumns) },
      ...['auto', 'de', 'en'].map(t => ({ group: 'Aussehen', text: `Sprache: ${{ auto: 'Wie Windows', de: 'Deutsch', en: 'Englisch' }[t]}`, hints: 'Language', fn: () => { S.app.lang = t; applyTheme(); settingsChanged('app.lang'); } })),
      ...['dark', 'black', 'light', 'system'].map(t => ({ group: 'Aussehen', text: `Aussehen: ${{ dark: 'Dunkel', black: 'Ganz schwarz', light: 'Hell', system: 'Wie Windows' }[t]}`, fn: () => { S.app.theme = t; applyTheme(); settingsChanged('app.theme'); } })),
      ...['auto', 'normal', 'hoch'].map(k => ({ group: 'Aussehen', text: `Kontrast: ${{ auto: 'Wie Windows', normal: 'Normal', hoch: 'Hoch' }[k]}`, hints: 'Barrierefreiheit lesbar', fn: () => { S.app.kontrast = k; applyTheme(); settingsChanged('app.kontrast'); } })),
      ...[90, 100, 110, 125, 150].map(n => ({ group: 'Aussehen', text: `Größe: ${n} %`, hints: 'Schriftgröße Zoom', fn: () => { S.app.groesse = n; applyTheme(); settingsChanged('app.groesse'); } })),
      ...$$('.farben button').map(b => ({ group: 'Aussehen', text: `Akzentfarbe: ${Language.rawAttr(b, 'title')}`, fn: () => { S.app.akzent = b.dataset.v; applyTheme(); settingsChanged('app.akzent'); } })),
      ...sources.flatMap(q => { try { return q() || []; } catch (e) { log('Suchen', String(e)); return []; } }),
      ...settingRows,
      ...state.files.map(x => ({ group: 'Dateien', own: true, text: x.info.name, hints: x.path, info: fmtBytes(x.info.size), fn: inShrink(() => { select(x.id); rows.get(x.id)?.el.scrollIntoView({ block: 'nearest' }); }) })),
    ].filter(Boolean).map(e => ({ ...e, id: e.text, text: e.eigen ? e.text : Language.t(e.text) })); // `id` = deutsch, für „Zuletzt benutzt“ und die Suche
  }
  /** Jedes Wort muss vorkommen; Treffer am Anfang des Namens oder eines Wortes zählen mehr. */
  function scoreOf(e, words) {
    let sum = 0;
    e.index ??= { text: plain(e.text), rest: plain([e.group, e.hints, e.info].filter(Boolean).flatMap(x => [Language.t(x), x]).join(' ') + ` ${e.id}`) };
    for (const w of words) {
      const i = Math.max(...w.map(x => e.index.text.indexOf(x)));
      if (i === 0) sum += 5; else if (i > 0) sum += /[\s\-–/(:.]/.test(e.index.text[i - 1]) ? 4 : 2; else if (w.some(x => ` ${e.index.rest}`.includes(` ${x}`))) sum += 1; else return 0;
    }
    return sum - (e.weg ? .5 : 0) + (recent.includes(e.id) ? .5 : 0);
  }
  /** Fundstellen hervorheben – auf dem Originaltext, daher nur bei gleicher Länge (Umlaute bleiben sonst verschoben). */
  function highlight(text, words) {
    const k = plain(text);
    if (k.length !== text.length) return esc(text);
    const on = new Array(text.length).fill(false);
    for (const w of words.flat()) { const i = k.indexOf(w); if (i >= 0) on.fill(true, i, i + w.length); }
    return [...text.matchAll(/[\s\S]/g)].map((m, i) => (on[i] && !on[i - 1] ? '<mark>' : '') + esc(m[0]) + (on[i] && !on[i + 1] ? '</mark>' : '')).join('');
  }
  function paint() {
    const words = field.value.split(/\s+/).filter(Boolean).map(w => [plain(w), short(w)]);
    if (words.length) {
      hits = all.map(e => ({ e, p: scoreOf(e, words) })).filter(x => x.p).sort((a, b) => b.p - a.p).slice(0, 60).map(x => x.e);
    } else { // ohne Eingabe: zuletzt Benutztes, dann das Naheliegende
      const fresh = recent.map(t => all.find(e => e.id === t)).filter(Boolean);
      hits = [...fresh.map(e => ({ ...e, group: 'Zuletzt benutzt' })), ...all.filter(e => !fresh.includes(e) && ['Aktionen', 'Arbeitsbereiche', 'Art', 'Profile'].includes(e.group))];
    }
    choice = 0;
    let html = '', g = '';
    hits.forEach((e, i) => {
      if (!words.length && e.group !== g) { g = e.group; html += `<div class="pal-gruppe" role="presentation">${esc(g)}</div>`; }
      html += `<div class="pal-zeile" role="option" id="pal-${i}" data-i="${i}" aria-selected="false"><span translate="no">${highlight(e.text, words)}</span>${words.length || e.info ? `<em>${esc([words.length && e.group, e.info].filter(Boolean).join(' · '))}</em>` : ''}${e.key ? `<kbd>${esc(e.key)}</kbd>` : ''}</div>`;
    });
    list.innerHTML = html || `<div class="pal-nichts">Nichts gefunden für „${esc(field.value.trim())}“.</div>`;
    list.scrollTop = 0;
    pick(0, false);
  }
  function pick(i, fetchNext = true) {
    list.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    choice = i;
    const el = $(`#pal-${i}`);
    field.setAttribute('aria-activedescendant', el ? el.id : '');
    el?.setAttribute('aria-selected', 'true');
    if (fetchNext) el?.scrollIntoView({ block: 'nearest' });
  }
  function go(i) {
    const e = hits[i];
    if (!e) return;
    dlg.close();
    recent = [e.id, ...recent.filter(t => t !== e.id)].slice(0, 5);
    store(KEY, recent);
    e.fn();
  }
  function open() {
    if (cmp.open || $('dialog[open]')) return;
    closeMenu();
    all = collect();
    field.value = '';
    dlg.showModal();
    paint();
    field.focus();
  }
  field.addEventListener('input', paint);
  field.addEventListener('keydown', ev => {
    const n = hits.length, to = { ArrowDown: (choice + 1) % n, ArrowUp: (choice - 1 + n) % n, PageDown: Math.min(n - 1, choice + 8), PageUp: Math.max(0, choice - 8) }[ev.key];
    if (ev.key === 'Enter') go(choice); else if (to !== undefined && n) pick(to); else return;
    ev.preventDefault();
  });
  list.addEventListener('pointermove', ev => { const z = ev.target.closest('.pal-zeile'); if (z && +z.dataset.i !== choice) pick(+z.dataset.i, false); });
  list.addEventListener('pointerdown', ev => ev.preventDefault()); // Fokus bleibt im Suchfeld
  list.addEventListener('click', ev => { const z = ev.target.closest('.pal-zeile'); if (z) go(+z.dataset.i); });
  $('#btn-palette').onclick = open;
  // Vor allen anderen Kürzeln, damit es in jedem Arbeitsbereich gleich geht
  window.addEventListener('keydown', ev => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey || ev.key.toLowerCase() !== 'k') return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (dlg.open) dlg.close(); else open();
  }, true);
  return { source: fn => { sources.push(fn); } };
})();
