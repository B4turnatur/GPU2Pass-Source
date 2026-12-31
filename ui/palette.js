// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – „Suchen und ausführen“ (Strg+K): alle Aktionen, Profile, Arbeitsbereiche, Einstellungen und Dateien an einer Stelle.
// Andere Module hängen eigene Einträge an: Palette.quelle(() => [{ gruppe: 'Editor', text: 'Neue Spur', taste: 'T', fn: () => … }])
'use strict';
const Palette = (() => {
  const dlg = $('#palette'), feld = $('#pal-q'), liste = $('#pal-liste'), KEY = 'gpu2pass.palette.v1', quellen = [];
  let alle = [], treffer = [], wahl = 0, zuletzt = Array.isArray(load(KEY)) ? load(KEY) : [];
  const klein = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''), kurz = s => klein(s).replace(/([aou])e/g, '$1'); // „schaerfen“ findet auch „Schärfen“
  /** Aktion, die nur in „Verkleinern“ Sinn ergibt: vorher dorthin wechseln. */
  const imVideo = fn => () => { if (ansichtJetzt !== 'video') zeigeAnsicht('video'); fn(); };
  /** Vorhandener Knopf als Eintrag; fehlt, wenn er gerade nichts tun kann. */
  const knopf = (id, text, taste, gruppe = 'Aktionen') => {
    const b = $(id);
    return !b.disabled && !b.closest('[hidden]:not(main)') && { gruppe, text, taste, fn: imVideo(() => b.click()) };
  };
  const mit = id => { const t = Kuerzel.taste(id).replaceAll('+', ' '); return t || undefined; }; // die gerade gültige Taste
  function sammle() {
    const f = cur(), menue = (gruppe, items, vor = '') => items.filter(x => x && x !== '-' && !x.off).map(x => ({ gruppe, text: vor + x.label, fn: imVideo(x.fn) }));
    const profil = [...Object.keys(profiles), ...Object.keys(BUILTIN), ...Object.keys(SHARE).filter(n => !NEEDS[n] || has(NEEDS[n]))];
    const zeilen = $$('#settings .row, #ansicht-einstellungen .row').filter(r => !r.parentElement.closest('.row') && !(r.closest('[data-feat]') && !has(r.closest('[data-feat]').dataset.feat))).map(r => {
      const name = Sprache.roh(r.querySelector(':scope > span, :scope > .lbl > span')?.firstChild).trim(), t = r.closest('.set-teil'), app = r.closest('.ein-teil'), weg = !!r.closest('[hidden]:not(main)');
      return name && { gruppe: 'Einstellungen', text: name, info: weg ? 'gerade ausgeblendet' : app ? Einstellungen.name(app.dataset.seite) : t ? Sprache.roh($(`#set-reiter [data-teil="${t.dataset.teil}"]`)) : '', weg, auch: Sprache.roh(r.querySelector('small')), fn: (app ? x => x : imVideo)(() => weg ? toast(`„${name}“ gehört zu einer anderen Auswahl und ist gerade ausgeblendet.`) : zeigeZeile(r)) };
    }).filter((z, i, a) => z && (!z.weg || a.find(x => x?.text === z.text && !x.weg) === undefined && a.findIndex(x => x?.text === z.text) === i));
    return [
      knopf('#btn-start', Sprache.roh($('#btn-start')) === 'Start' ? 'Warteschlange starten' : Sprache.roh($('#btn-start')), mit('start')),
      knopf('#btn-pause', Sprache.roh($('#btn-pause')), mit('pause')),
      knopf('#btn-hold', state.hold ? 'Doch nicht danach anhalten' : 'Nach dieser Datei anhalten', mit('halt')),
      knopf('#btn-probe', 'Probe ab dem Zeiger', mit('probe')),
      { gruppe: 'Aktionen', text: 'Dateien einreihen', taste: mit('dateien'), fn: imVideo(() => $('#btn-add').click()) },
      { gruppe: 'Aktionen', text: 'Ordner einreihen', taste: mit('ordner'), fn: imVideo(() => $('#btn-add-dir').click()) },
      steps.undo.length && { gruppe: 'Aktionen', text: `Rückgängig: ${steps.undo.at(-1).label}`, taste: 'Strg Z', fn: imVideo(undo) },
      steps.redo.length && { gruppe: 'Aktionen', text: `Wiederholen: ${steps.redo.at(-1).label}`, taste: 'Strg Y', fn: imVideo(redo) },
      ...leiste(true).map(a => { const nr = leiste().includes(a) && ansichtNr(a.id); return { gruppe: 'Arbeitsbereiche', text: a.name, taste: nr ? `Strg ${nr}` : undefined, fn: () => zeigeAnsicht(a.id) }; }),
      ...[['#t-play', 'Abspielen / Pause', mit('play')], ['#c-in', 'Bereich beginnt hier', mit('anfang')], ['#c-out', 'Bereich endet hier', mit('ende')], ['#c-split', 'Bereich teilen', mit('teilen')], ['#c-del', 'Bereich löschen', 'Entf'], ['#c-reset', 'Schnitt zurücksetzen'],
        ['#t-crop', 'Zuschneiden, drehen, spiegeln', mit('zuschnitt')], ['#t-shot', 'Bild als Datei speichern', mit('bild')], ['#t-mute', 'Ton an / aus', mit('ton')], ['#tl-fit', 'Zeitleiste ganz zeigen']].map(([id, t, k]) => knopf(id, t, k, 'Vorschau und Schnitt')),
      ...Object.entries(MODES).filter(([m]) => !$(`.modes [data-v="${m}"]`).hidden).map(([m, [name, text]]) => ({ gruppe: 'Art', text: name, auch: text, fn: imVideo(() => $(`.modes [data-v="${m}"]`).click()) })),
      ...profil.map(n => ({ gruppe: 'Profile', text: n, eigen: Object.hasOwn(profiles, n), info: n === state.profile ? 'aktiv' : '', fn: imVideo(() => useProfile(n)) })),
      ...(many() ? [] : f ? menue('Gewählte Datei', fileItems(f)) : []),
      ...menue('Warteschlange', listItems()),
      { gruppe: 'Fenster', text: 'Verlauf', taste: mit('verlauf'), fn: showHistory },
      { gruppe: 'Fenster', text: 'Tastenkürzel', taste: 'F1', fn: showKeys },
      { gruppe: 'Fenster', text: 'Protokoll', fn: () => $('#btn-log').click() },
      { gruppe: 'Fenster', text: 'Spaltenbreiten zurücksetzen', fn: imVideo(spaltenZurueck) },
      ...['auto', 'de', 'en'].map(t => ({ gruppe: 'Aussehen', text: `Sprache: ${{ auto: 'Wie Windows', de: 'Deutsch', en: 'Englisch' }[t]}`, auch: 'Language', fn: () => { S.app.lang = t; applyTheme(); settingsChanged('app.lang'); } })),
      ...['dark', 'black', 'light', 'system'].map(t => ({ gruppe: 'Aussehen', text: `Aussehen: ${{ dark: 'Dunkel', black: 'Ganz schwarz', light: 'Hell', system: 'Wie Windows' }[t]}`, fn: () => { S.app.theme = t; applyTheme(); settingsChanged('app.theme'); } })),
      ...['auto', 'normal', 'hoch'].map(k => ({ gruppe: 'Aussehen', text: `Kontrast: ${{ auto: 'Wie Windows', normal: 'Normal', hoch: 'Hoch' }[k]}`, auch: 'Barrierefreiheit lesbar', fn: () => { S.app.kontrast = k; applyTheme(); settingsChanged('app.kontrast'); } })),
      ...[90, 100, 110, 125, 150].map(n => ({ gruppe: 'Aussehen', text: `Größe: ${n} %`, auch: 'Schriftgröße Zoom', fn: () => { S.app.groesse = n; applyTheme(); settingsChanged('app.groesse'); } })),
      ...$$('.farben button').map(b => ({ gruppe: 'Aussehen', text: `Akzentfarbe: ${Sprache.rohAttr(b, 'title')}`, fn: () => { S.app.akzent = b.dataset.v; applyTheme(); settingsChanged('app.akzent'); } })),
      ...quellen.flatMap(q => { try { return q() || []; } catch (e) { log('Suchen', String(e)); return []; } }),
      ...zeilen,
      ...state.files.map(x => ({ gruppe: 'Dateien', eigen: true, text: x.info.name, auch: x.path, info: fmtBytes(x.info.size), fn: imVideo(() => { select(x.id); rows.get(x.id)?.el.scrollIntoView({ block: 'nearest' }); }) })),
    ].filter(Boolean).map(e => ({ ...e, id: e.text, text: e.eigen ? e.text : Sprache.t(e.text) })); // `id` = deutsch, für „Zuletzt benutzt“ und die Suche
  }
  /** Jedes Wort muss vorkommen; Treffer am Anfang des Namens oder eines Wortes zählen mehr. */
  function punkte(e, worte) {
    let sum = 0;
    e.such ??= { text: klein(e.text), rest: klein([e.gruppe, e.auch, e.info].filter(Boolean).flatMap(x => [Sprache.t(x), x]).join(' ') + ` ${e.id}`) };
    for (const w of worte) {
      const i = Math.max(...w.map(x => e.such.text.indexOf(x)));
      if (i === 0) sum += 5; else if (i > 0) sum += /[\s\-–/(:.]/.test(e.such.text[i - 1]) ? 4 : 2; else if (w.some(x => ` ${e.such.rest}`.includes(` ${x}`))) sum += 1; else return 0;
    }
    return sum - (e.weg ? .5 : 0) + (zuletzt.includes(e.id) ? .5 : 0);
  }
  /** Fundstellen hervorheben – auf dem Originaltext, daher nur bei gleicher Länge (Umlaute bleiben sonst verschoben). */
  function hell(text, worte) {
    const k = klein(text);
    if (k.length !== text.length) return esc(text);
    const an = new Array(text.length).fill(false);
    for (const w of worte.flat()) { const i = k.indexOf(w); if (i >= 0) an.fill(true, i, i + w.length); }
    return [...text.matchAll(/[\s\S]/g)].map((m, i) => (an[i] && !an[i - 1] ? '<mark>' : '') + esc(m[0]) + (an[i] && !an[i + 1] ? '</mark>' : '')).join('');
  }
  function male() {
    const worte = feld.value.split(/\s+/).filter(Boolean).map(w => [klein(w), kurz(w)]);
    if (worte.length) {
      treffer = alle.map(e => ({ e, p: punkte(e, worte) })).filter(x => x.p).sort((a, b) => b.p - a.p).slice(0, 60).map(x => x.e);
    } else { // ohne Eingabe: zuletzt Benutztes, dann das Naheliegende
      const frisch = zuletzt.map(t => alle.find(e => e.id === t)).filter(Boolean);
      treffer = [...frisch.map(e => ({ ...e, gruppe: 'Zuletzt benutzt' })), ...alle.filter(e => !frisch.includes(e) && ['Aktionen', 'Arbeitsbereiche', 'Art', 'Profile'].includes(e.gruppe))];
    }
    wahl = 0;
    let html = '', g = '';
    treffer.forEach((e, i) => {
      if (!worte.length && e.gruppe !== g) { g = e.gruppe; html += `<div class="pal-gruppe" role="presentation">${esc(g)}</div>`; }
      html += `<div class="pal-zeile" role="option" id="pal-${i}" data-i="${i}" aria-selected="false"><span translate="no">${hell(e.text, worte)}</span>${worte.length || e.info ? `<em>${esc([worte.length && e.gruppe, e.info].filter(Boolean).join(' · '))}</em>` : ''}${e.taste ? `<kbd>${esc(e.taste)}</kbd>` : ''}</div>`;
    });
    liste.innerHTML = html || `<div class="pal-nichts">Nichts gefunden für „${esc(feld.value.trim())}“.</div>`;
    liste.scrollTop = 0;
    waehle(0, false);
  }
  function waehle(i, holen = true) {
    liste.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    wahl = i;
    const el = $(`#pal-${i}`);
    feld.setAttribute('aria-activedescendant', el ? el.id : '');
    el?.setAttribute('aria-selected', 'true');
    if (holen) el?.scrollIntoView({ block: 'nearest' });
  }
  function los(i) {
    const e = treffer[i];
    if (!e) return;
    dlg.close();
    zuletzt = [e.id, ...zuletzt.filter(t => t !== e.id)].slice(0, 5);
    store(KEY, zuletzt);
    e.fn();
  }
  function auf() {
    if (cmp.open || $('dialog[open]')) return;
    closeMenu();
    alle = sammle();
    feld.value = '';
    dlg.showModal();
    male();
    feld.focus();
  }
  feld.addEventListener('input', male);
  feld.addEventListener('keydown', ev => {
    const n = treffer.length, to = { ArrowDown: (wahl + 1) % n, ArrowUp: (wahl - 1 + n) % n, PageDown: Math.min(n - 1, wahl + 8), PageUp: Math.max(0, wahl - 8) }[ev.key];
    if (ev.key === 'Enter') los(wahl); else if (to !== undefined && n) waehle(to); else return;
    ev.preventDefault();
  });
  liste.addEventListener('pointermove', ev => { const z = ev.target.closest('.pal-zeile'); if (z && +z.dataset.i !== wahl) waehle(+z.dataset.i, false); });
  liste.addEventListener('pointerdown', ev => ev.preventDefault()); // Fokus bleibt im Suchfeld
  liste.addEventListener('click', ev => { const z = ev.target.closest('.pal-zeile'); if (z) los(+z.dataset.i); });
  $('#btn-palette').onclick = auf;
  // Vor allen anderen Kürzeln, damit es in jedem Arbeitsbereich gleich geht
  window.addEventListener('keydown', ev => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey || ev.key.toLowerCase() !== 'k') return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (dlg.open) dlg.close(); else auf();
  }, true);
  /** Für ki.js: alle Einträge, und die passenden mit den besten zuerst. */
  const suche = q => { const w = q.split(/\s+/).filter(Boolean).map(x => [klein(x), kurz(x)]); return sammle().map(e => ({ e, p: punkte(e, w) })).filter(x => x.p).sort((a, b) => b.p - a.p).map(x => x.e); };
  return { auf, alle: sammle, suche, quelle: fn => { quellen.push(fn); } };
})();
