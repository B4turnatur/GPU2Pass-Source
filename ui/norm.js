// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – lists of files and folders in "Wunschgröße" (target size) and "Überwachen" (watching).
// In beiden gleich: Kopf (Dateien, Ordner, ⋯), Suche mit Umschalter, Ordnerzeile, Auswahl, Tasten und die beiden Rechtsklickmenüs.
//
// Wer eine Liste zeigt, sagt nur, was seine eigenen Befehle sind (`vorn`, `mitte`, `weg`). Alles, was Dateien und Ordner selbst betrifft, kommt von hier.
// Die Arbeit an den Dateien macht dateien.js, mit Rückgängig. Eine Datei ist hier immer { path, info: { name, size, duration, … } }, so wie in `state.files`.
'use strict';
const Norm = (() => {
  const BILD = { pfeil: 'M9 6l6 6-6 6', ordner: 'M3 6.5h6l2 2.5h10v9.5H3z', dateien: 'M13 4H5v16h7M13 4l5 5v3M13 4v5h5M18 15v6M15 18h6', ordnerDazu: 'M12 19H3V5h6l2 3h9v4M18 15v6M15 18h6', haken: 'M5 12.5l4.500 4.500L19 7.500',
    filter: 'M4 6h16M7 12h10M10 18h4', falten: 'M7 4l5 5 5-5M7 20l5-5 5 5' };
  const svg = (p, breit = '') => `<svg${breit ? ` style="stroke-width:${breit}"` : ''} viewBox="0 0 24 24" aria-hidden="true"><path d="${p}" fill="none"/></svg>`;
  const punkte = svg('M5 12h.01M12 12h.01M19 12h.01', 3), ohneStrich = p => String(p || '').replace(/[\\/]+$/, '');
  const drin = (k, oben) => k === oben || k.startsWith(`${oben}\\`), zahl = n => de(n, 0);

  // ───────── Kopf: überall dieselben Knöpfe in derselben Reihenfolge ─────────
  /** `n` = was es hier gibt. Ein Klick meldet sich als `data-norm` = dateien | ordner | mehr. */
  const knoepfe = ({ dateien = true, ordner = true, mehr = true, titelMehr = 'Sortieren, aufräumen' } = {}) => `<div class="head-btns">
      ${dateien ? `<button type="button" class="btn small" data-norm="dateien" title="Videodateien auswählen (Strg+O)" aria-label="Dateien dazulegen">${svg(BILD.dateien)}<span>Dateien</span></button>` : ''}
      ${ordner ? `<button type="button" class="btn small" data-norm="ordner" title="Einen ganzen Ordner dazulegen (Strg+Umschalt+O)" aria-label="Ordner dazulegen">${svg(BILD.ordnerDazu)}<span>Ordner</span></button>` : ''}
      ${mehr ? `<button type="button" class="btn ghost small" data-norm="mehr" title="${titelMehr}" aria-label="${titelMehr}" aria-haspopup="menu">${punkte}</button>` : ''}</div>`;

  // ───────── Ordnerzeile ─────────
  /** Grüner Haken mit den fertigen, daneben die offenen. Gibt es nichts Fertiges, genügt die Anzahl. */
  const zahlen = z => `${z.fehler ? `<i class="err">${zahl(z.fehler)}<s>&nbsp;${Sprache.t(z.fehlerWort || 'Fehler')}</s></i>` : ''}${z.fertig ? `<i class="ok">${svg(BILD.haken)}${zahl(z.fertig)}</i>` : ''}${z.fertig && z.offen ? `<i>${zahl(z.offen)}<s>&nbsp;${Sprache.t('offen')}</s></i>` : z.fertig ? '' : `<i>${z.n ? zahl(z.n) : ''}</i>`}`;
  const satz = z => [`${zahl(z.n)} ${z.n === 1 ? 'Datei' : 'Dateien'}`, z.fertig && `${zahl(z.fertig)} fertig`, z.offen && z.fertig && `${zahl(z.offen)} offen`, z.fehler && `${zahl(z.fehler)} ${z.fehlerWort || 'Fehler'}`, z.bytes && fmtBytes(z.bytes)].filter(Boolean).join(' · ');
  /** Inhalt der Zeile. `haupt` = der hineingezogene Ordner selbst: zwei Zeilen, mit Größe. `klapp` = es gibt etwas aufzuklappen. */
  function ordnerZeile({ name, eigen = true, pfad = '', haupt = false, klapp = true, z = { n: 0 }, klein = '', attr = '', auf = false, an = false, tab = -1 }) {
    const t = eigen ? ' translate="no"' : '';
    return `<button type="button" class="q-falt${klapp ? '' : ' fest'}${an ? ' an' : ''}" data-pfad="${esc(pfad)}" ${attr} aria-expanded="${!!auf}"${an ? ' aria-current="true"' : ''} tabindex="${tab}" title="${esc([pfad, satz(z)].filter(Boolean).join('\n'))}">${svg(BILD.pfeil)}${svg(BILD.ordner)}<b${t}>${esc(name)}</b>${haupt && z.bytes ? `<em>${fmtBytes(z.bytes)}</em>` : ''}<span>${klein || (haupt && z.n && !z.fertig && !z.fehler ? `<i>${Sprache.t(nFiles(z.n))}</i>` : zahlen(z))}</span></button>`;
  }
  const mehrKnopf = attr => `<button type="button" class="icon mini q-mehr" ${attr} tabindex="-1" aria-haspopup="menu" title="Aktionen für diesen Ordner" aria-label="Aktionen für diesen Ordner">${punkte}</button>`;

  // ───────── Rechtsklick: Datei ─────────
  const namen = l => l.map(f => f.path);
  const spiele = f => invoke('open_file', { path: f.path }).catch(e => toast(e, true));
  /** „Öffnen in …“: dieselbe Auswahl aus jedem Bereich, nur ohne den, in dem man gerade ist. */
  function oeffnenIn(pfade, x, y, taste) {
    const eins = pfade.length === 1, geh = id => () => { zeigeAnsicht(id); ansicht().ablegen?.(pfade); }, hat = id => id !== ansichtJetzt && ansichten.some(a => a.id === id);
    menu(x, y, [
      ansichtJetzt !== 'video' && { label: 'Verkleinern', fn: () => { zeigeAnsicht('video'); addPaths(pfade); } },
      hat('groesse') && { label: 'Wunschgröße', fn: geh('groesse') },
      '-',
      { label: 'Mit dem Standardprogramm öffnen', off: !eins, fn: () => spiele({ path: pfade[0] }) },
    ], taste);
  }
  /** `l` = Dateien, `c` = was der Bereich dazu sagt: { x, y, taste, vorn, mitte, spiele, vergleiche, gesperrt, weg: { label, fn, off }, ordner = hier darf verschoben werden } */
  function datei(l, c) {
    const eins = l.length === 1, { x, y, taste } = c, fest = !!c.gesperrt;
    return [
      ...(c.vorn || []), '-',
      { label: eins ? 'Abspielen (Eingabe)' : 'Nacheinander abspielen (Eingabe)', off: !eins && !c.spiele, fn: () => (c.spiele || (l => spiele(l[0])))(l) },
      eins && c.vergleiche && { label: 'Mit dem Original vergleichen (V)', fn: () => c.vergleiche(l[0]) },
      { label: 'Öffnen in …', fn: () => oeffnenIn(namen(l), x, y, taste) },
      '-',
      ...(c.mitte || []), '-',
      { label: 'Umbenennen … (F2)', off: fest, fn: () => Dateien.umbenenne(l) },
      { label: 'Verschieben nach …', off: fest, fn: () => Dateien.zielMenu(l, false, x, y, taste) },
      { label: 'Kopieren nach …', fn: () => Dateien.zielMenu(l, true, x, y, taste) },
      { label: 'Ausschneiden (Strg+X)', off: fest, fn: () => Dateien.schneide(l) },
      { label: 'Kopieren (Strg+C)', fn: () => Dateien.kopiere(l) },
      { label: eins ? 'Pfad kopieren' : 'Pfade kopieren', fn: () => navigator.clipboard.writeText(namen(l).join('\r\n')).then(() => toast(eins ? 'Pfad kopiert.' : 'Pfade kopiert.')).catch(e => toast(e, true)) }, '-',
      eins && { label: 'Im Explorer zeigen', fn: () => invoke('reveal', { path: l[0].path }) },
      eins && c.ergebnis?.(l[0]) && { label: 'Ergebnis im Explorer zeigen', fn: () => invoke('reveal', { path: c.ergebnis(l[0]) }) }, '-',
      c.weg && { label: c.weg.label || 'Aus der Liste nehmen (Entf)', off: fest || !!c.weg.off, fn: c.weg.fn },
      { label: 'In den Papierkorb … (Strg+Entf)', off: fest, danger: true, fn: () => Dateien.papierkorb(l) },
    ];
  }

  // ───────── Rechtsklick: Ordner ─────────
  /** `o` = { pfad, name, dateien: alle darin }, `c` wie oben, dazu waehle(), sortiert: Einträge fürs Untermenü, aktualisiere(), falten: Einträge */
  function ordner(o, c) {
    const { x, y, taste } = c, l = o.dateien, p = ohneStrich(o.pfad), k = pathKey(p), fest = !!c.gesperrt, knoten = { pfad: p, titel: o.name };
    const wacht = p && S.app.watch_dirs.some(w => drin(k, pathKey(ohneStrich(w.pfad)))), kennt = p && Mediathek.M.merk.ordner.some(w => drin(k, pathKey(ohneStrich(w))));
    return [
      ...(c.vorn || []), '-',
      c.waehle && { label: `Alle auswählen (${zahl(l.length)})`, off: !l.length, fn: c.waehle },
      { label: 'Öffnen in …', off: !l.length, fn: () => oeffnenIn(namen(l), x, y, taste) },
      c.sortiert && { label: 'Darin sortieren …', off: l.length < 2, fn: () => menu(x, y, c.sortiert(), taste) },
      ...(c.mitte || []), '-',
      p && { label: 'Neuer Unterordner …', fn: () => Dateien.neuerOrdner(p) },
      p && { label: 'Hier einfügen (Strg+V)', fn: () => Dateien.fuegeEin(p) },
      p && { label: 'Ordner umbenennen … (F2)', off: fest, fn: () => Dateien.benenneOrdner(knoten) },
      p && { label: 'Ordner verschieben nach …', off: fest, fn: () => Dateien.ordnerZiele(knoten, x, y, taste) }, '-',
      p && ansichtJetzt !== 'ueberwachen' && { label: wacht ? '✓ Wird überwacht' : 'Ordner überwachen', off: wacht, fn: () => { zeigeAnsicht('ueberwachen'); ansicht().ablegen([p]); } },
      p && ansichtJetzt !== 'mediathek' && { label: kennt ? '✓ Ist in der Mediathek' : 'In die Mediathek aufnehmen', off: kennt, fn: async () => { await Mediathek.lade(); await Mediathek.ordnerDazu([p]); toast('Der Ordner ist jetzt in der Mediathek.', false, { label: 'Zeigen', fn: () => { zeigeAnsicht('mediathek'); Mediathek.zeigeSeite(`ordner:${p}`); } }); } },
      '-',
      c.aktualisiere && { label: 'Aktualisieren (F5)', fn: c.aktualisiere },
      p && { label: 'Im Explorer öffnen', fn: () => invoke('open_file', { path: p }).catch(e => toast(e, true)) }, '-',
      ...(c.falten || []), '-',
      c.weg && { label: c.weg.label || 'Ordner aus der Liste nehmen', off: fest || !!c.weg.off, danger: true, fn: c.weg.fn },
    ];
  }

  // ───────── Tasten: überall dieselben ─────────
  /** Dateibefehle auf `l`. Liefert true, wenn die Taste gegolten hat. `c` = { weg, spiele, vergleiche, alle, suche, aktualisiere, ziel = Ordner fürs Einfügen } */
  function taste(ev, l, c) {
    const strg = ev.ctrlKey && !ev.altKey && !ev.metaKey, k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key, nichts = !strg && !ev.altKey && !ev.metaKey;
    const fn = strg ? { a: c.alle, f: c.suche, l: c.suche, c: String(getSelection()) || !l.length ? null : () => Dateien.kopiere(l), x: l.length && !c.gesperrt ? () => Dateien.schneide(l) : null, v: () => Dateien.fuegeEin(c.ziel?.() || ''), Delete: l.length && !c.gesperrt ? () => Dateien.papierkorb(l) : null, o: ev.shiftKey ? c.ordner : c.dateien, z: !ev.shiftKey && steps.undo.at(-1)?.datei ? () => Dateien.nimmZurueck(steps.undo.at(-1)) : null }[k]
      : !nichts ? null
      : { F2: l.length && !c.gesperrt ? () => Dateien.umbenenne(l) : null, F5: c.aktualisiere, Delete: !l.length || c.gesperrt ? null : () => (c.weg || Dateien.papierkorb)(l), Enter: l.length ? () => (c.spiele || (l => spiele(l[0])))(l) : null, v: l.length === 1 && c.vergleiche ? () => c.vergleiche(l[0]) : null }[k];
    if (!fn) return false;
    ev.preventDefault(); ev.stopPropagation();
    fn();
    return true;
  }

  // ───────── Ziehen mit der Maus: auf einen Ordner verschiebt, mit Strg kopiert, aus dem Fenster hinaus gibt eine Kopie weiter ─────────
  /** `nimm(ziel)` = was gezogen wird: [{ path, raus = Datei fürs Hinausziehen }], [] = hier nicht. `gesperrt()` = darf gerade nicht verschoben werden. */
  function ziehbar(box, nimm, gesperrt = () => false) {
    box.addEventListener('dragstart', ev => ev.preventDefault());
    box.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || ev.shiftKey || ev.target.closest('.q-x, .q-kopf, input, select, video')) return;
      const x0 = ev.clientX, y0 = ev.clientY, an = ev.target;
      let l = null, ziel = '';
      const bewegt = e => {
        if (!l) {
          if (Math.hypot(e.clientX - x0, e.clientY - y0) < 7) return;
          l = nimm(an);
          if (!l.length) return ende(e);
          document.body.classList.add('norm-zieht');
        }
        if (e.clientX < 0 || e.clientY < 0 || e.clientX >= innerWidth || e.clientY >= innerHeight) { const raus = l.map(f => f.raus || f.path); ende({ type: 'pointercancel' }); return void Ziehen.pfade(raus); }
        const lauf = document.elementFromPoint(e.clientX, e.clientY)?.closest('.queue-list, .uw-liste, #mt-rand'), r = lauf?.getBoundingClientRect();
        if (r) { if (e.clientY < r.top + 28) lauf.scrollTop -= 12; else if (e.clientY > r.bottom - 28) lauf.scrollTop += 12; }
        ziel = Dateien.zielUnter(e, l, true);
      };
      const ende = e => {
        removeEventListener('pointermove', bewegt); removeEventListener('pointerup', ende); removeEventListener('pointercancel', ende); removeEventListener('keydown', esc1, true);
        if (!l) return;
        document.body.classList.remove('norm-zieht');
        Dateien.ziehenAus();
        const kein = c => { c.stopPropagation(); c.preventDefault(); };
        addEventListener('click', kein, true); setTimeout(() => removeEventListener('click', kein, true), 0); // das Loslassen ist kein Klick
        if (e.type !== 'pointerup' || !ziel) return;
        if (!e.ctrlKey && gesperrt(l)) return void toast('Erst wenn der laufende Durchgang fertig ist.');
        Dateien.bewege([...new Set(l.map(f => f.path))], ziel, e.ctrlKey);
      };
      const esc1 = e => { if (e.key === 'Escape' && l) { e.preventDefault(); e.stopImmediatePropagation(); ende(e); } };
      addEventListener('pointermove', bewegt); addEventListener('pointerup', ende); addEventListener('pointercancel', ende); addEventListener('keydown', esc1, true);
    });
  }

  // ───────── Suche und Umschalter ─────────
  const WAHL = { '': 'Alle', offen: 'Offen', fertig: 'Fertig', fehler: 'Fehler' };
  const suchleiste = () => `<div class="q-filter"><input type="search" placeholder="Liste filtern …" spellcheck="false" aria-label="Liste filtern" title="Nach Name oder Ordner filtern (Strg+F)"><button type="button" class="icon mini" data-norm="sortieren" title="Sortieren" aria-label="Sortieren" aria-haspopup="menu">${svg(BILD.filter)}</button><button type="button" class="icon mini q-falten" data-norm="falten" title="Alle einklappen" aria-label="Alle einklappen">${svg(BILD.falten)}</button></div>
    <div class="seg q-wahl" role="group" aria-label="Was die Liste zeigt">${Object.entries(WAHL).map(([k, t]) => `<button type="button" data-v="${k}"><span>${t}</span><b></b></button>`).join('')}</div>`;

  // ───────── Liste mit Ordnerbaum ─────────
  /** Baum aus einer flachen Liste. Ein hineingezogener Ordner behält seine Unterordner, einzeln Gewähltes steht oben. Liegt eine Wurzel in einer anderen, gilt die äußere. */
  function baum(l, A) {
    const wurzeln = [...new Map(l.map(e => ohneStrich(A.root(e))).filter(Boolean).map(p => [pathKey(p), p]))], aussen = k => wurzeln.filter(([w]) => drin(k, w)).sort((a, b) => a[0].length - b[0].length)[0];
    const neu = (pfad, name, tiefe) => ({ k: pathKey(pfad), pfad, name, tiefe, dateien: [], kinder: new Map() }), oben = neu('', '', -1), kind = (n, pfad, name) => { const k = pathKey(pfad); if (!n.kinder.has(k)) n.kinder.set(k, neu(pfad, name, n.tiefe + 1)); return n.kinder.get(k); };
    for (const e of l) {
      const dir = dirname(A.pfad(e)), w = A.root(e) ? aussen(pathKey(dir)) : null;
      if (!w) { oben.dateien.push(e); continue; }
      let n = kind(oben, w[1], basename(w[1]) || w[1]);
      for (const teil of dir.slice(w[1].length).split(/[\\/]/).filter(Boolean)) n = kind(n, `${n.pfad}\\${teil}`, teil);
      n.dateien.push(e);
    }
    const ordne = new Intl.Collator('de', { numeric: true });
    (function zaehle(n) {
      const z = n.z = { n: 0, fertig: 0, offen: 0, fehler: 0, bytes: 0 };
      for (const e of n.dateien) { const s = A.stand(e); z.n++; z[s === 'fertig' ? 'fertig' : s === 'fehler' ? 'fehler' : 'offen']++; z.bytes += A.groesse(e) || 0; }
      n.kinder = [...n.kinder.values()].sort((a, b) => n.tiefe < 0 ? 0 : ordne.compare(a.name, b.name)); // die obersten bleiben, wie sie dazukamen
      for (const c of n.kinder) { zaehle(c); for (const k of ['n', 'fertig', 'offen', 'fehler', 'bytes']) z[k] += c.z[k]; }
    })(oben);
    return oben;
  }
  /** Unter welchem hineingezogenen Ordner steht eine Datei nach dem Verschieben oder Umbenennen? Bleibt sie darin, ändert sich nichts. Liegt sie jetzt in einem anderen der Liste (`wurzeln`), steht sie dort. Heißt der Ordner selbst neu, zieht er mit. */
  function wurzelNach(von, nach, root, wurzeln) {
    const k = pathKey(dirname(nach)), in_ = r => !!r && drin(k, pathKey(ohneStrich(r))), alt = ohneStrich(root);
    if (in_(alt)) return root;
    const hier = wurzeln.filter(in_).sort((a, b) => a.length - b.length)[0];
    if (hier || !alt) return hier || '';
    const rest = von.slice(alt.length);
    return pathKey(nach).endsWith(pathKey(rest)) ? nach.slice(0, -rest.length) : '';
  }
  const alleIn = n => [...n.dateien, ...n.kinder.flatMap(alleIn)], alleKnoten = n => n.kinder.flatMap(c => [c, ...alleKnoten(c)]);
  const SORT = [['', 'Wie hinzugefügt'], ['name', 'Name'], ['groesse', 'Größte zuerst'], ['klein', 'Kleinste zuerst'], ['dauer', 'Längste zuerst'], ['kurz', 'Kürzeste zuerst'], ['neu', 'Neueste zuerst'], ['alt', 'Älteste zuerst']];
  /** Aufnahmezeit aus dem Namen, sonst wie hinzugefügt. */
  const zeitVon = p => Gruppen.zeitAusName(stem(p)) || 0;

  /**
   * Eine Liste, die alles kann. `box` = wohin, `A` = der Bereich:
   * { schluessel, alle(), id(e), pfad(e), root(e), stand(e) = offen|laeuft|fertig|fehler, groesse(e), dauer(e), info(e), zeile(e) = HTML, aktiv() = id, nimm(e), weg(l), vorn(l), ordnerVorn(o), vergleiche(e)?, ergebnis(e)?,
   *   gesperrt(l), mehr() = Einträge fürs ⋯, dateien(), ordner(), aktualisiere(), gezeichnet(el, e) }
   */
  function liste(box, A) {
    const KEY = `gpu2pass.norm.${A.schluessel}`, merk = { zu: [], sort: '', ...(isObj(load(KEY)) ? load(KEY) : {}) }, zu = new Set(Array.isArray(merk.zu) ? merk.zu.filter(x => typeof x === 'string') : []);
    let sort = SORT.some(s => s[0] === merk.sort) ? merk.sort : '', text = '', status = '', wahl = new Set(), anker = '', wurzel = baum([], A);
    const zeilen = new Map(), koepfe = new Map(), lauf = box.querySelector('[data-norm-liste]'), kopf = box.querySelector('[data-norm-suche]');
    kopf.innerHTML = suchleiste();
    lauf.classList.add('queue-list'); lauf.setAttribute('role', 'listbox'); lauf.setAttribute('aria-multiselectable', 'true');
    const suche = kopf.querySelector('input'), schalter = kopf.querySelector('.q-wahl'), falten = kopf.querySelector('.q-falten');
    const sichere = () => store(KEY, { zu: [...zu].slice(-400), sort });
    const als = e => ({ path: A.pfad(e), info: A.info(e), e }), finde = id => A.alle().find(e => A.id(e) === id);
    const passt = e => (!status || (A.stand(e) === 'laeuft' ? 'offen' : A.stand(e)) === status) && text.toLowerCase().split(/\s+/).every(w => A.pfad(e).toLowerCase().includes(w));
    const FOLGE = { name: (a, b) => basename(A.pfad(a)).localeCompare(basename(A.pfad(b)), 'de', { numeric: true }), groesse: (a, b) => A.groesse(b) - A.groesse(a), klein: (a, b) => A.groesse(a) - A.groesse(b), dauer: (a, b) => A.dauer(b) - A.dauer(a), kurz: (a, b) => A.dauer(a) - A.dauer(b), neu: (a, b) => zeitVon(A.pfad(b)) - zeitVon(A.pfad(a)), alt: (a, b) => zeitVon(A.pfad(a)) - zeitVon(A.pfad(b)) };
    /** Einträge, wie sie gerade zu sehen sind, von oben nach unten. */
    const sichtbar = (n = wurzel) => [...n.dateien, ...n.kinder.flatMap(c => zu.has(c.k) && !text ? [] : sichtbar(c))];
    const gewaehlt = () => A.alle().filter(e => wahl.has(A.id(e))), knoten = k => alleKnoten(wurzel).find(n => n.k === k);
    /** Was die Befehle meinen: die Auswahl, sonst der Eintrag mit dem Fokus oder der gezeigte. */
    const gemeint = () => { const w = gewaehlt(); if (w.length) return w; const e = finde(document.activeElement?.closest?.('[data-id]')?.dataset.id) || finde(A.aktiv?.()); return e ? [e] : []; };

    function male() {
      const alle = A.alle(), da = new Set(alle.map(A.id)), fokus = lauf.contains(document.activeElement) ? document.activeElement.closest('[data-id], [data-knoten]')?.dataset : null;
      for (const id of wahl) if (!da.has(id)) wahl.delete(id);
      for (const id of [...zeilen.keys()]) if (!da.has(id)) zeilen.delete(id);
      const l = alle.filter(passt);
      wurzel = baum(sort ? [...l].sort(FOLGE[sort]) : l, A);
      const reihe = [], aktiv = A.aktiv?.(), viele = wahl.size > 1;
      const datei = (e, tiefe) => {
        const id = A.id(e), z = zeilen.get(id) || { el: document.createElement('div'), html: '' }, html = A.zeile(e);
        if (z.html !== html) { z.el.innerHTML = z.html = html; z.el.dataset.id = id; z.el.setAttribute('role', 'option'); }
        z.el.className = `q-item${id === aktiv ? ' sel' : ''}${wahl.has(id) && (viele || id !== aktiv) ? ' picked' : ''}`;
        z.el.style.setProperty('--tiefe', Math.min(3, tiefe));
        z.el.setAttribute('aria-selected', wahl.has(id) || id === aktiv);
        z.el.tabIndex = -1;
        if (!zeilen.has(id)) { zeilen.set(id, z); A.gezeichnet?.(z.el, e); }
        reihe.push(z.el);
      };
      const ast = n => {
        const auf = !zu.has(n.k) || !!text, h = koepfe.get(n.k) || { el: document.createElement('div'), html: '' };
        const html = ordnerZeile({ name: n.name, pfad: n.pfad, haupt: !n.tiefe, z: n.z, auf, attr: `data-knoten="${esc(n.k)}"` }) + mehrKnopf(`data-knotenmenue="${esc(n.k)}"`);
        if (h.html !== html) h.el.innerHTML = h.html = html;
        h.el.className = `q-kopf no-kopf${n.tiefe ? ' no-unter' : ''}`;
        h.el.style.setProperty('--tiefe', Math.min(3, n.tiefe));
        koepfe.set(n.k, h); reihe.push(h.el);
        if (!auf) return;
        n.dateien.forEach(e => datei(e, n.tiefe + 1));
        n.kinder.forEach(ast);
      };
      wurzel.dateien.forEach(e => datei(e, 0));
      wurzel.kinder.forEach(ast);
      if (!reihe.length && alle.length) reihe.push(male.nichts ||= Object.assign(document.createElement('p'), { className: 'q-empty', textContent: 'Dazu passt keine Datei.' }));
      if (reihe.length !== lauf.children.length || reihe.some((n, i) => n !== lauf.children[i])) lauf.replaceChildren(...reihe);
      const erste = (aktiv && zeilen.get(aktiv)?.el.isConnected ? zeilen.get(aktiv).el : lauf.querySelector('.q-item, .q-falt'));
      if (erste) erste.tabIndex = 0;
      if (fokus && !lauf.contains(document.activeElement)) lauf.querySelector(fokus.id ? `[data-id="${CSS.escape(fokus.id)}"]` : `[data-knoten="${CSS.escape(fokus.knoten)}"]`)?.focus({ preventScroll: true });
      const n = { '': alle.length, offen: 0, fertig: 0, fehler: 0 };
      for (const e of alle) { const s = A.stand(e); n[s === 'laeuft' ? 'offen' : s]++; }
      const wenig = alle.length < 5 && !text && !status, ordner = wurzel.kinder.length > 0;
      kopf.hidden = wenig && !kopf.contains(document.activeElement) && !ordner;
      for (const b of schalter.children) { const k = b.dataset.v, on = status === k; b.lastElementChild.textContent = zahl(n[k]); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.disabled = !n[k] && !on && k !== ''; b.classList.toggle('schlecht', k === 'fehler' && n[k] > 0); }
      schalter.hidden = wenig;
      falten.hidden = !ordner;
      const alleZu = ordner && alleKnoten(wurzel).every(c => zu.has(c.k)), wort = alleZu ? 'Alle ausklappen' : 'Alle einklappen';
      falten.classList.toggle('zu', alleZu); if (falten.title !== wort) { falten.title = wort; falten.setAttribute('aria-label', wort); }
      kopf.querySelector('[data-norm=sortieren]').classList.toggle('on', !!sort);
    }
    const falteAlle = an => { for (const n of alleKnoten(wurzel)) an ? zu.add(n.k) : zu.delete(n.k); sichere(); male(); };
    const sortiere = k => { sort = k; sichere(); male(); };
    const sortMenu = () => SORT.map(([k, t]) => ({ label: `${sort === k ? '✓ ' : ''}${t}`, fn: () => sortiere(k) }));
    function waehle(e, { strg = false, um = false, nimm = true } = {}) {
      const id = A.id(e), l = sichtbar().map(A.id), a = l.indexOf(anker), b = l.indexOf(id);
      if (um && a >= 0) wahl = new Set([...strg ? wahl : [], ...l.slice(Math.min(a, b), Math.max(a, b) + 1)]);
      else { if (strg) { if (!wahl.size && A.aktiv?.() && A.aktiv() !== id) wahl.add(A.aktiv()); wahl.has(id) ? wahl.delete(id) : wahl.add(id); } else wahl = new Set([id]); anker = id; }
      if (nimm && !strg && !um) A.nimm?.(e);
      male();
    }
    const nimmAlle = l => { wahl = new Set(l.map(A.id)); male(); };
    const zusatz = (x, y, taste) => ({ x, y, taste, vergleiche: A.vergleiche && (f => A.vergleiche(f.e)), ergebnis: A.ergebnis && (f => A.ergebnis(f.e)) });
    function dateiMenue(e, x, y, taste) {
      if (e && !wahl.has(A.id(e))) { wahl = new Set([A.id(e)]); anker = A.id(e); male(); }
      const l = gemeint();
      if (!l.length) return;
      const c = zusatz(x, y, taste);
      if (l.length === 1 && !A.vergleiche?.kann?.(l[0]) && A.vergleiche?.kann) c.vergleiche = null;
      menu(x, y, datei(l.map(als), { ...c, vorn: A.vorn?.(l), gesperrt: A.gesperrt?.(l), weg: { fn: () => A.weg(l) } }), taste);
    }
    function ordnerMenue(k, x, y, taste) {
      const n = knoten(k);
      if (!n) return;
      const l = alleIn(n);
      menu(x, y, ordner({ pfad: n.pfad, name: n.name, dateien: l.map(als) }, { ...zusatz(x, y, taste), vorn: A.ordnerVorn?.(l, n), waehle: () => nimmAlle(l), sortiert: sortMenu, gesperrt: A.gesperrt?.(l), aktualisiere: A.aktualisiere && (() => A.aktualisiere(n.pfad)),
        falten: [{ label: 'Alle einklappen', fn: () => falteAlle(true) }, { label: 'Alle ausklappen', fn: () => falteAlle(false) }], weg: { fn: () => A.weg(l) } }), taste);
    }
    function mehrMenue(b) {
      const r = b.getBoundingClientRect(), l = A.alle(), fertig = l.filter(e => A.stand(e) === 'fertig'), ohne = l.filter(e => A.stand(e) === 'fehler');
      menu(r.left, r.bottom + 4, [{ label: 'Alles auswählen (Strg+A)', off: !l.length, fn: () => nimmAlle(sichtbar()) }, { label: 'Auswahl umkehren', off: l.length < 2, fn: () => nimmAlle(sichtbar().filter(e => !wahl.has(A.id(e)))) }, { label: 'Sortieren …', off: l.length < 2, fn: () => menu(r.left, r.bottom + 4, sortMenu(), !byMouse) }, '-',
        ...(A.mehr?.() || []), '-',
        A.aktualisiere && { label: 'Aktualisieren (F5)', off: !l.length, fn: () => A.aktualisiere('') },
        fertig.length > 0 && { label: `Fertige aus der Liste nehmen (${zahl(fertig.length)})`, fn: () => A.weg(fertig) }, ohne.length > 0 && { label: `Fehlgeschlagene aus der Liste nehmen (${zahl(ohne.length)})`, fn: () => A.weg(ohne) },
        { label: 'Liste leeren', off: !l.length, danger: true, fn: () => A.weg(l) }], !byMouse);
    }
    const hinSuche = () => { kopf.hidden = false; suche.focus(); suche.select(); };

    box.addEventListener('click', ev => {
      const b = ev.target.closest('button'), n = b?.dataset.norm, e = finde(ev.target.closest('[data-id]')?.dataset.id), r = b?.getBoundingClientRect();
      if (n === 'dateien') return A.dateien();
      if (n === 'ordner') return A.ordner();
      if (n === 'mehr') return mehrMenue(b);
      if (n === 'sortieren') return menu(r.left, r.bottom + 4, sortMenu(), !byMouse);
      if (n === 'falten') return falteAlle(!alleKnoten(wurzel).every(c => zu.has(c.k)));
      if (b?.parentElement === schalter) { status = b.dataset.v; return male(); }
      if (b?.dataset.knotenmenue) return ordnerMenue(b.dataset.knotenmenue, r.left, r.bottom + 4, !byMouse);
      if (b?.dataset.knoten !== undefined) { const k = b.dataset.knoten; zu.has(k) ? zu.delete(k) : zu.add(k); sichere(); return male(); }
      if (b?.matches('.q-x') && e) return A.weg([e]);
      if (e) { waehle(e, { strg: ev.ctrlKey, um: ev.shiftKey }); zeilen.get(A.id(e))?.el.focus({ preventScroll: true }); } else if (wahl.size && lauf === ev.target) { wahl.clear(); male(); }
    });
    ziehbar(lauf, an => {
      const e = finde(an.closest('[data-id]')?.dataset.id);
      if (!e) return [];
      if (!wahl.has(A.id(e))) { wahl = new Set([A.id(e)]); anker = A.id(e); male(); }
      return gewaehlt().map(x => ({ path: A.pfad(x), raus: A.ergebnis?.(x), e: x }));
    }, l => A.gesperrt?.(l.map(f => f.e)));
    lauf.addEventListener('dblclick', ev => { const e = finde(ev.target.closest('[data-id]')?.dataset.id); if (e && !ev.target.closest('button')) spiele(als(e)); });
    lauf.addEventListener('contextmenu', ev => {
      const e = finde(ev.target.closest('[data-id]')?.dataset.id), k = ev.target.closest('.no-kopf')?.querySelector('[data-knoten]')?.dataset.knoten, r = ev.target.getBoundingClientRect(), taste = ev.button !== 2, ort = taste ? [r.left + 20, r.top + Math.min(20, r.height)] : [ev.clientX, ev.clientY];
      if (!e && k === undefined) return;
      ev.preventDefault(); ev.stopPropagation();
      e ? dateiMenue(e, ...ort, taste) : ordnerMenue(k, ...ort, taste);
    });
    suche.addEventListener('input', () => { text = suche.value.trim(); clearTimeout(suche.uhr); suche.uhr = setTimeout(male, 60); });
    suche.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (ev.key === 'Escape') { if (suche.value) { suche.value = text = ''; male(); } else { suche.blur(); male(); } }
      if (['ArrowDown', 'Enter'].includes(ev.key)) { ev.preventDefault(); lauf.querySelector('.q-item, .q-falt')?.focus(); }
    });
    lauf.addEventListener('keydown', ev => {
      const el = ev.target.closest('.q-item, .no-kopf'), e = finde(ev.target.closest('[data-id]')?.dataset.id), k = ev.target.closest('.no-kopf')?.querySelector('[data-knoten]')?.dataset.knoten, n = k !== undefined && knoten(k), reihe = [...lauf.querySelectorAll('.q-item, .q-falt')], i = reihe.indexOf(e ? el : el?.querySelector('.q-falt'));
      if (!el || ev.target.matches('.q-mehr, .q-x')) return;
      const nach = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: reihe.length - 1 }[ev.key];
      if (nach !== undefined && !ev.ctrlKey && !ev.altKey) {
        ev.preventDefault(); ev.stopPropagation();
        const z = reihe[nach], ziel = finde(z?.dataset.id);
        if (!z) return;
        if (ziel) { if (ev.shiftKey && !anker && e) anker = A.id(e); waehle(ziel, { um: ev.shiftKey }); zeilen.get(A.id(ziel))?.el.focus(); } else z.focus();
        return;
      }
      if (ev.key === ' ' && e) { ev.preventDefault(); ev.stopPropagation(); return waehle(e, { strg: true }); }
      if (ev.key === 'Escape' && wahl.size > 1) { ev.preventDefault(); ev.stopPropagation(); wahl.clear(); return male(); }
      if (n && ['ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(ev.key)) {
        ev.preventDefault(); ev.stopPropagation();
        const soll = ev.key === 'ArrowLeft' ? true : ev.key === 'ArrowRight' ? false : !zu.has(k);
        soll ? zu.add(k) : zu.delete(k); sichere(); male();
        return lauf.querySelector(`[data-knoten="${CSS.escape(k)}"]`)?.focus();
      }
      if (n && ev.key === 'F2') { ev.preventDefault(); ev.stopPropagation(); return Dateien.benenneOrdner({ pfad: n.pfad, titel: n.name }); }
      const l = n ? [] : gemeint(), kann = !A.vergleiche || !A.vergleiche.kann || l.length === 1 && A.vergleiche.kann(l[0]), c = zusatz(0, 0, true);
      if (n && ev.key === 'Delete') { ev.preventDefault(); ev.stopPropagation(); return A.weg(alleIn(n)); }
      taste(ev, l.map(als), { ...c, vergleiche: kann ? c.vergleiche : null, gesperrt: A.gesperrt?.(l), weg: () => A.weg(l), alle: () => nimmAlle(sichtbar()), suche: hinSuche, dateien: A.dateien, ordner: A.ordner, aktualisiere: A.aktualisiere && (() => A.aktualisiere(n ? n.pfad : '')), ziel: () => n ? n.pfad : l[0] ? dirname(A.pfad(l[0])) : '' });
    });
    return { male, el: id => zeilen.get(id)?.el, baum: () => wurzel };
  }
  return { BILD, svg, knoepfe, ordnerZeile, zahlen, mehrKnopf, datei, ordner, taste, ziehbar, wurzelNach, alleKnoten, liste };
})();
