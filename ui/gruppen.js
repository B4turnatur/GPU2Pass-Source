// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – die Warteschlange in Gruppen: hineingezogene Ordner mit Unterordnern, Format, Status, Aufnahmetag, Monat, Spiel.
// Baum bauen, Reihenfolge, Ein- und Ausklappen, Überschriften mit Zusammenfassung, Aktionen und Tasten daran.
//
// Verarbeitet wird, was die Anzeige zeigt, von oben nach unten: `folge()` ist die ganze Liste in dieser Reihenfolge (auch Eingeklapptes und
// Gefiltertes), `liste()` nur, was gerade zu sehen ist. Ausgewählt und damit von Sammelaktionen getroffen wird nie etwas außerhalb von `liste()`.
// Die Reihenfolge der Ordner selbst steckt in `state.files`: Es gilt, welcher zuerst vorkommt. So gelten Rückgängig und gemerkte Listen ohne Zutun mit.
'use strict';
const Gruppen = (() => {
  /** Wert von S.app.gruppe → Beschriftung. '' ist die Vorgabe: Ordner, sobald einer hineingezogen wurde, sonst eine einfache Liste. */
  const ARTEN = { '': 'Automatisch gruppieren', ordner: 'Nach Ordner gruppieren', format: 'Nach Format gruppieren', status: 'Nach Status gruppieren', tag: 'Nach Aufnahmetag gruppieren',
    monat: 'Nach Aufnahmemonat gruppieren', spiel: 'Nach Spiel gruppieren', keine: 'Nicht gruppieren' };
  const art = () => { const a = S.app.gruppe; return a === '' ? leer.size || state.files.some(f => f.root) ? 'auto' : '' : a === 'keine' || !Object.hasOwn(ARTEN, a) ? '' : a; };
  const ordnerweise = () => ['auto', 'ordner'].includes(art());
  const EINZELN = 'einzeln';
  /** Ordner, die auch ohne Videos zu sehen sind: gerade angelegt oder leer geworden. Schlüssel → Platzhalter wie eine Datei darin. */
  const leer = new Map();

  // ───────── Aufnahmezeit: aus dem Namen, sonst aus der Datei ─────────
  const ZEIT = /(?:^|\D)((?:19|20)\d\d)([-._ ]?)(0[1-9]|1[0-2])\2(0[1-9]|[12]\d|3[01])(?:[-._ T]+(?:at )?([01]\d|2[0-3])([-._: ]?)([0-5]\d)(?:\6([0-5]\d))?)?(?!\d)/;
  function zeitAusName(name) {
    const m = ZEIT.exec(name);
    if (!m) return null;
    const d = new Date(+m[1], m[3] - 1, +m[4], +(m[5] || 0), +(m[7] || 0), +(m[8] || 0));
    return d.getDate() === +m[4] ? d.getTime() : null; // den 31. Februar gibt es nicht
  }
  /** Millisekunden, null = unbekannt, undefined = noch nicht nachgesehen. Bleibt auch nach dem Ersetzen die Zeit der Aufnahme. */
  const zeit = f => f.zeit !== undefined ? f.zeit : (f.zeit = zeitAusName(stem(f.path)) ?? undefined);
  let liest = null;
  /** Fehlende Aufnahmezeiten nachlesen, vier auf einmal. */
  function liesZeiten() {
    return liest ||= (async () => {
      const offen = state.files.filter(f => zeit(f) === undefined);
      let k = 0, gemalt = performance.now();
      await Promise.all([0, 1, 2, 3].map(async () => {
        while (k < offen.length) {
          const f = offen[k++];
          let t = null;
          try { const r = await modul('liste', 'aufnahme', { pfad: f.path }); t = Date.parse(r.aufnahme) || r.datei || null; } catch (e) { log(f.info.name, String(e)); }
          f.zeit = t;
          if (performance.now() - gemalt > 700) { gemalt = performance.now(); render(); }
        }
      }));
    })().finally(() => { liest = null; render(); });
  }

  // ───────── Baum ─────────
  const ohneStrich = p => p.replace(/[\\/]+$/, '');
  const anzeige = p => /^[a-z]:$/i.test(p) ? `${p}\\` : p;
  const drin = (k, oben) => k === oben || k.startsWith(`${oben}\\`);
  /** Hineingezogene Ordner; liegt einer in einem anderen, gilt der äußere: Schlüssel → [Schlüssel, Pfad]. */
  function wurzeln(files) {
    const roh = new Set(files.map(f => f.root)), da = new Map();
    for (const r of roh) if (r) { const p = ohneStrich(r); if (!da.has(pathKey(p))) da.set(pathKey(p), p); }
    const aussen = new Map();
    for (const e of da) { let a = e; for (const b of da) if (a[0] !== b[0] && drin(a[0], b[0])) a = b; aussen.set(e[0], a); }
    return aussen;
  }
  const merk = new WeakMap(); // Datei → { sig, l }: Ordner und Spiel hängen nur am Pfad, bei 1000 Dateien lohnt das Merken
  function kette(f, a, w, sig) {
    if (a === 'format') { const c = Filter.codec(f); return [{ k: `f|${c}`, titel: c.toUpperCase() || '–', fest: true }]; }
    if (a === 'status') { const s = Filter.stand(f); return [{ k: `s|${s}`, titel: Filter.STAND[s], ordnung: Object.keys(Filter.STAND).indexOf(s) }]; }
    if (a === 'tag' || a === 'monat') {
      const t = zeit(f);
      if (!t) return [t === undefined ? { k: `${a}|?`, titel: 'Datum wird gelesen …', ordnung: 1 } : { k: `${a}|`, titel: 'Ohne Datum', ordnung: 2 }];
      const d = new Date(t), tag = a === 'tag' ? d.getDate() : 1;
      return [{ k: `${a}|${d.getFullYear()}-${d.getMonth()}-${tag}`, fest: true, ordnung: -new Date(d.getFullYear(), d.getMonth(), tag).getTime(),
        titel: d.toLocaleDateString(Sprache.ort, a === 'tag' ? { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' } : { month: 'long', year: 'numeric' }) }];
    }
    sig += `|${f.path}|${f.root}`;
    const alt = merk.get(f);
    if (alt?.sig === sig) return alt.l;
    const l = a === 'spiel' ? spielKette(f, w) : ordnerKette(f, a, w);
    merk.set(f, { sig, l });
    return l;
  }
  function spielKette(f, w) {
    const s = Mediathek.spielVon(stem(f.path), dirname(f.path), new Set(w.keys()));
    return [s ? { k: `g|${s.toLowerCase()}`, titel: s, fest: true, ordnung: 0 } : { k: 'g|', titel: 'Ohne Spiel', ordnung: 1 }];
  }
  function ordnerKette(f, a, w) {
    const o = dirname(f.path), ok = pathKey(o);
    let oben = f.root ? w.get(pathKey(ohneStrich(f.root))) : null;
    if (!oben || !drin(ok, oben[0])) oben = [...w.values()].find(x => drin(ok, x[0])); // auch einzeln Dazugelegtes und Verschobenes zeigt sich dort, wo es liegt
    if (!oben || !drin(ok, oben[0])) return a === 'auto' ? [{ k: EINZELN, titel: 'Einzelne Dateien' }] : [{ k: `o|${ok}`, titel: basename(anzeige(o)) || anzeige(o), pfad: anzeige(o), fest: true }];
    const l = [{ k: `o|${oben[0]}`, titel: basename(oben[1]), pfad: anzeige(oben[1]), fest: true }];
    if (!l[0].titel || l[0].titel === oben[1]) l[0].titel = anzeige(oben[1]);
    let p = oben[1];
    for (const t of o.slice(oben[1].length).split(/[\\/]/).filter(Boolean)) { p += `\\${t}`; l.push({ k: `o|${pathKey(p)}`, titel: t, pfad: p, fest: true }); }
    return l;
  }
  /** Die ganze Liste als Baum: { files, kinder: [{ k, titel, pfad, files, kinder, tiefe, eltern }] }. Ohne Gruppen liegen alle Dateien oben. */
  function baum(files = state.files) {
    const a = art(), oben = { k: '', files: [], kinder: [], tiefe: -1 };
    if (!a) { oben.files = files; return oben; }
    const platz = ['auto', 'ordner'].includes(a) ? [...leer.values()] : [], w = ['auto', 'ordner', 'spiel'].includes(a) ? wurzeln([...files, ...platz]) : null, sig = w ? `${a}|${[...w.keys()].join('|')}` : a, von = new Map();
    for (const f of [...files, ...platz]) {
      let n = oben;
      for (const g of kette(f, a, w, sig)) {
        let c = von.get(g.k);
        if (!c) { c = { ...g, files: [], kinder: [], eltern: n }; von.set(g.k, c); n.kinder.push(c); }
        n = c;
      }
      if (f.platz) n.leer = true; else n.files.push(f);
    }
    if (!w || a === 'spiel') oben.kinder.sort((x, y) => (x.ordnung || 0) - (y.ordnung || 0) || x.titel.localeCompare(y.titel, 'de', { numeric: true }));
    // Zwei Ordner gleichen Namens: der Ordner darüber gehört dazu
    const namen = new Map();
    for (const n of oben.kinder) namen.set(n.titel.toLowerCase(), (namen.get(n.titel.toLowerCase()) || 0) + 1);
    for (const n of oben.kinder) if (n.pfad && namen.get(n.titel.toLowerCase()) > 1) n.titel = n.pfad.split('\\').slice(-2).join('\\');
    const tiefer = (n, t) => {
      n.tiefe = t;
      // Ordner, in denen nur ein einziger Unterordner liegt, stehen zusammen in einer Zeile
      n.kinder = n.kinder.map(c => { while (!c.files.length && !c.leer && c.kinder.length === 1 && t >= 0) { const x = c.kinder[0]; x.titel = `${c.titel}\\${x.titel}`; x.eltern = n; c = x; } return c; });
      n.kinder.forEach(c => tiefer(c, t + 1));
    };
    tiefer(oben, -1);
    return oben;
  }
  const flach = n => n.kinder.length ? [...n.files, ...n.kinder.flatMap(flach)] : n.files;
  const knoten = (n = baum()) => n.kinder.flatMap(c => [c, ...knoten(c)]);
  const finde = k => knoten().find(n => n.k === k);
  /** Alle Dateien in der Reihenfolge, in der sie angezeigt und verarbeitet werden. */
  const folge = () => flach(baum());

  // ───────── In einen Ordner hineingehen ─────────
  let ort = ''; // Schlüssel der Gruppe, deren Inhalt die Liste zeigt; '' = alles
  /** Was die Liste gerade zeigt. Gibt es den Ordner nicht mehr, gilt der nächste darüber. */
  function hier(b = baum()) {
    if (!ort) return b;
    const l = knoten(b);
    for (let k = ort; ; k = k.replace(/\\[^\\]*$/, '')) {
      const n = l.find(x => x.k === k);
      if (n) { ort = k; return n; }
      if (!k.includes('\\')) { ort = ''; return b; }
    }
  }
  function gehe(k, fokus = '') {
    ort = k;
    nachSicht();
    box.scrollTop = 0;
    if (fokus === true) { const r = reihe()[0]; if (r) hin(r); else $('#q-pfad button')?.focus(); }
    else if (fokus) sekt.get(fokus)?.in.firstElementChild.focus();
    if (typeof fokus === 'string' && fokus) sekt.get(fokus)?.el.scrollIntoView({ block: 'nearest' });
  }
  /** Eine Ebene hinauf; der verlassene Ordner bekommt den Fokus. false = war schon oben. */
  function hinauf() {
    const n = hier();
    if (!n.k) return false;
    gehe(n.eltern.k, n.k);
    return true;
  }
  const wurzelVon = p => { const k = pathKey(ohneStrich(p)); return [...wurzeln([...state.files, ...leer.values()]).values()].find(x => drin(k, x[0]))?.[1] || ''; };
  /** Diese Ordner bleiben zu sehen, auch wenn nichts (mehr) darin liegt. Nur innerhalb hineingezogener Ordner. */
  function merkeOrdner(l) { for (const p of new Set(l.map(ohneStrich))) { const w = wurzelVon(p); if (w) leer.set(pathKey(p), { platz: true, path: `${p}\\-`, root: w }); } }
  const vergissOrdner = p => leer.delete(pathKey(ohneStrich(p)));
  /** Ein Ordner heißt jetzt anders oder liegt woanders: Leeres, Eingeklapptes und der geöffnete Ordner ziehen mit. */
  function umgezogen(um) {
    for (const [k, f] of [...leer]) { leer.delete(k); const p = um(dirname(f.path)); leer.set(pathKey(p), { ...f, path: `${p}\\-`, root: um(f.root) }); }
    const neu = k => k.startsWith('o|') ? `o|${pathKey(um(k.slice(2)))}` : k;
    ort = neu(ort);
    zu = new Set([...zu].map(neu));
    merkeZu();
  }
  const warDa = new Set(), warPfad = new WeakMap();
  /** War diese Datei in dieser Sitzung schon in der Liste? */
  const gesehen = p => warDa.has(pathKey(p));
  /** Dasselbe für Vorschautexte, die es in einem Rutsch hundertmal brauchen: gilt nur bis zum Ende des laufenden Durchgangs. */
  const folgeKurz = () => folgeKurz.l ||= (queueMicrotask(() => { folgeKurz.l = null; }), folge());

  // ───────── Ein- und Ausklappen ─────────
  const KEY = 'gpu2pass.liste_zu.v1';
  let zu = new Set((x => Array.isArray(x) ? x.filter(k => typeof k === 'string') : [])(load(KEY)));
  const merkeZu = () => { zu = new Set([...zu].slice(-400)); store(KEY, [...zu]); };
  /** Alles Eingeklappte öffnen, was diese Datei verdeckt. */
  function oeffneZu(f) {
    let auf = false;
    if (ort && !flach(hier()).includes(f)) { ort = ''; auf = true; }
    for (const n of knoten()) if (n.files.includes(f)) for (let x = n; x?.k; x = x.eltern) auf = zu.delete(x.k) || auf;
    if (auf) merkeZu();
    return auf;
  }
  /** Was zu sehen ist: ohne Gefiltertes, ohne den Inhalt eingeklappter Gruppen, im geöffneten Ordner nur dessen Inhalt. */
  function liste() {
    const filter = Filter.an(), geh = n => [...filter ? n.files.filter(f => Filter.passt(f)) : n.files, ...n.kinder.flatMap(c => zu.has(c.k) ? [] : geh(c))], b = hier();
    return !filter && !b.k && !b.kinder.length ? b.files : geh(b);
  }
  /** Zeilen und Überschriften von oben nach unten, wie die Pfeiltasten sie ablaufen: [{ f }] oder [{ n }]. */
  function reihe() {
    const geh = n => [...n.files.filter(f => Filter.passt(f)).map(f => ({ f })), ...n.kinder.filter(zeigt).flatMap(c => [{ n: c }, ...zu.has(c.k) ? [] : geh(c)])];
    return geh(hier());
  }
  const zeigt = n => n.files.some(f => Filter.passt(f)) || n.leer && !Filter.an() || n.kinder.some(zeigt);
  /** Dateien einer Gruppe samt Untergruppen, die der Filter durchlässt. */
  const inhalt = n => flach(n).filter(f => Filter.passt(f));
  function falte(k, an, ganz = false) {
    const n = finde(k);
    if (!n) return;
    for (const x of ganz ? [n, ...knoten(n)] : [n]) if (an) zu.add(x.k); else zu.delete(x.k);
    merkeZu();
    nachSicht();
    sekt.get(k)?.el.scrollIntoView({ block: 'nearest' }); // war die Überschrift oben angeheftet, bliebe man sonst irgendwo weiter unten stehen
  }
  function alleFalten(an) {
    for (const n of knoten()) if (an) zu.add(n.k); else zu.delete(n.k);
    merkeZu();
    nachSicht();
    if (!an) rows.get(state.sel)?.el.scrollIntoView({ block: 'nearest' });
  }
  /** Es ist etwas verschwunden (Filter, Einklappen): Unsichtbares ist nicht mehr gewählt, sonst träfe „Entfernen“ Dateien, die niemand sieht. */
  function nachSicht() {
    if (many()) {
      const v = new Set(liste().map(f => f.id)), ids = [...picks.ids].filter(id => v.has(id));
      picks.ids = new Set(ids);
      if (ids.length && !v.has(state.sel)) return nextSel(state.files.findIndex(f => f.id === state.sel));
      if (!ids.length) pickOnly(state.sel);
    }
    Filter.male();
    renderQueue();
  }
  // Ganz fertige Gruppen klappen auf Wunsch von selbst ein, einmal beim Fertigwerden. Wer sie wieder öffnet, behält sie offen.
  const warFertig = new Map();
  const ganzFertig = n => { const l = flach(n).filter(f => !f.off); return l.length > 0 && l.every(f => f.status === 'done'); };
  function klappeFertige(sofort = false) {
    if (!S.app.fertig_zu) return;
    for (const n of knoten()) {
      const fertig = ganzFertig(n), neu = fertig && (sofort || warFertig.get(n.k) === false);
      if (neu && !zu.has(n.k)) {
        const el = sekt.get(n.k)?.el;
        if (!sofort && (many() && flach(n).some(f => picks.ids.has(f.id)) || el?.querySelector('.q-inhalt')?.contains(document.activeElement))) continue; // hier arbeitet gerade jemand, später
        zu.add(n.k);
        merkeZu();
      }
      warFertig.set(n.k, fertig);
    }
  }
  function schalteFertige() { S.app.fertig_zu = !S.app.fertig_zu; saveSettings(); warFertig.clear(); klappeFertige(true); nachSicht(); }

  // ───────── Reihenfolge ändern ─────────
  /** Dateien einer Gruppe untereinander neu ordnen; sie teilen sich weiter dieselben Plätze in der ganzen Liste. */
  function fuelle(files, alt, neu) {
    const platz = new Map(alt.map((f, i) => [f, neu[i]]));
    return files.map(f => platz.get(f) || f);
  }
  const blaetter = (n = baum()) => [n, ...knoten(n)].filter(x => x.files.length);
  /** Auswahl nach oben (-1), nach unten (1) oder an den Anfang ('top') ihrer Gruppe. Was der Filter versteckt, zählt nicht mit. */
  function schiebe(sel, where) {
    let l = [...state.files];
    for (const b of blaetter()) {
      const v = b.files.filter(f => Filter.passt(f) || sel.has(f)), neu = where === 'top' ? [...v.filter(f => sel.has(f)), ...v.filter(f => !sel.has(f))] : [...v];
      if (where === 1) neu.reverse();
      if (where !== 'top') for (let i = 1; i < neu.length; i++) if (sel.has(neu[i]) && !sel.has(neu[i - 1])) [neu[i - 1], neu[i]] = [neu[i], neu[i - 1]];
      if (where === 1) neu.reverse();
      l = fuelle(l, v, neu);
    }
    return l;
  }
  /** Sortieren: innerhalb jeder Gruppe, die Gruppen selbst bleiben, wo sie sind. `in` = nur diese Gruppe. */
  function sortiere(fn, n = baum()) {
    let l = [...state.files];
    for (const b of blaetter(n)) l = fuelle(l, b.files, [...b.files].sort(fn));
    if (l.every((f, i) => f === state.files[i])) return toast('Ist schon so sortiert.');
    mark('Liste sortiert');
    state.files = l;
    render();
  }
  const nachName = (a, b) => a.info.name.localeCompare(b.info.name, 'de', { numeric: true });
  async function nachZeit(dir, k) {
    if (state.files.some(f => zeit(f) === undefined)) { toast('Aufnahmezeiten werden gelesen …'); await liesZeiten(); }
    sortiere((a, b) => !zeit(a) - !zeit(b) || dir * ((zeit(a) || 0) - (zeit(b) || 0)) || nachName(a, b), k ? finde(k) : undefined);
  }
  /** Gespartes: bei fertigen gemessen, sonst geschätzt. */
  const gespart = f => f.status === 'done' && counts(f.result, f.job?.mode, f.job) ? f.result.in_bytes - f.result.out_bytes : Potenzial.gewinn(f);
  // Spalten der Ansicht „Details“: Vergleich aufsteigend, danach entscheidet der Name
  const FOLGE = { name: nachName, stand: (a, b) => Object.keys(Filter.STAND).indexOf(Filter.stand(a)) - Object.keys(Filter.STAND).indexOf(Filter.stand(b)), groesse: (a, b) => a.info.size - b.info.size, spart: (a, b) => (a.status === 'done' ? gespart(a) : -1) - (b.status === 'done' ? gespart(b) : -1),
    laenge: (a, b) => a.info.duration - b.info.duration, format: (a, b) => a.info.codec.localeCompare(b.info.codec), bild: (a, b) => a.info.height - b.info.height || a.info.fps - b.info.fps, datum: (a, b) => (zeit(a) || 0) - (zeit(b) || 0) };
  const vergleich = (k, dir) => (a, b) => dir * FOLGE[k](a, b) || nachName(a, b);
  let sortiert = null; // { k, dir }
  /** Nach welcher Spalte die gezeigten Dateien wirklich stehen; wer danach etwas verschiebt, sieht keinen Pfeil mehr. */
  function sortStand() {
    if (!sortiert) return null;
    const v = vergleich(sortiert.k, sortiert.dir);
    return blaetter(hier()).every(b => b.files.every((f, i) => !i || v(b.files[i - 1], f) <= 0)) ? sortiert : null;
  }
  async function nachSpalte(k) {
    const s = sortStand(), dir = s?.k === k ? -s.dir : ['name', 'format', 'stand'].includes(k) ? 1 : -1;
    if (k === 'datum' && state.files.some(f => zeit(f) === undefined)) await liesZeiten();
    let l = [...state.files];
    for (const b of blaetter(hier())) l = fuelle(l, b.files, [...b.files].sort(vergleich(k, dir)));
    sortiert = { k, dir };
    if (l.some((f, i) => f !== state.files[i])) { mark('Liste sortiert'); state.files = l; }
    render();
  }
  /** Einträge zum Sortieren, für die ganze Liste oder eine Gruppe. */
  function sortierungen(k) {
    const los = fn => () => sortiere(fn, k ? finde(k) : undefined), l = k ? flach(finde(k)) : state.files;
    return [
      { label: 'Sortieren: Name', fn: los(nachName) },
      { label: 'Sortieren: neueste zuerst', fn: () => nachZeit(-1, k) },
      { label: 'Sortieren: älteste zuerst', fn: () => nachZeit(1, k) },
      { label: 'Sortieren: größte zuerst', fn: los((a, b) => b.info.size - a.info.size) },
      { label: 'Sortieren: kürzeste zuerst', fn: los((a, b) => a.info.duration - b.info.duration) },
      { label: 'Sortieren: höchste Bitrate zuerst', fn: los((a, b) => b.info.bitrate - a.info.bitrate) },
      { label: l.some(f => f.status !== 'done') ? 'Sortieren: größte Ersparnis zuerst (Schätzung)' : 'Sortieren: größte Ersparnis zuerst', off: !l.some(f => gespart(f) > 0), fn: () => { const g = new Map(state.files.map(f => [f, gespart(f)])); los((a, b) => g.get(b) - g.get(a))(); } },
    ];
  }
  /** Ordner unter seinen Nachbarn verschieben: -1, 1, 'top' oder `vor` = Schlüssel der Gruppe, vor die er soll (null = ans Ende). */
  function schiebeGruppe(k, where, vor) {
    if (!ordnerweise()) return;
    const b = baum(), n = knoten(b).find(x => x.k === k);
    if (!n) return;
    const l = n.eltern.kinder, sicht = l.filter(zeigt), i = sicht.indexOf(n), rest = l.filter(x => x !== n);
    const ziel = where === 'top' ? sicht[0] : where === -1 ? sicht[Math.max(0, i - 1)] : where === 1 ? sicht[i + 2] || null : l.find(x => x.k === vor) || null;
    if (ziel === n) return;
    rest.splice(ziel ? rest.indexOf(ziel) : rest.length, 0, n);
    if (rest.every((x, j) => x === l[j])) return;
    mark('Ordner verschoben');
    n.eltern.kinder = rest;
    state.files = flach(b);
    render();
  }

  // ───────── Aktionen für eine ganze Gruppe ─────────
  async function starte(k) {
    if (state.running || !state.tools) return toast(state.running ? 'Erst wenn der laufende Durchgang fertig ist.' : 'ffmpeg fehlt.');
    const n = finde(k), l = n ? inhalt(n).filter(f => !f.off) : [], todo = S.mode === 'join' ? l : l.filter(f => f.status !== 'done');
    if (!todo.length) return toast('Hier ist alles fertig oder ausgelassen.');
    await start(todo);
  }
  function waehle(k, dazu = false) {
    const n = finde(k);
    if (!n) return;
    for (const x of [n, ...knoten(n)]) zu.delete(x.k); // gewählt wird nur, was man sieht
    merkeZu();
    const ids = inhalt(n).map(f => f.id);
    if (ids.length) setPicks(dazu ? [...picks.ids, ...ids] : ids, ids[0]);
  }
  function nimmRaus(files, text = 'Ordner herausgenommen') {
    const gone = new Set(idle(files)), i = state.files.indexOf(cur());
    if (!gone.size) return toast('Was gerade läuft, bleibt drin.');
    mark(text);
    const at = state.files.slice(0, i).filter(f => !gone.has(f)).length;
    state.files = state.files.filter(f => !gone.has(f));
    if (cur()) render(); else nextSel(at);
    toast(`${nFiles(gone.size)} aus der Liste genommen – die Videos selbst bleiben, wo sie sind.`, false, { label: 'Rückgängig', fn: undo });
  }
  const ausProfil = name => { const set = profileOf(name), C = pickJob(S); assign(C, merge(pickJobPart(set), set)); return ohneLoeschen(C); };
  function profile(k, x, y, keyboard) {
    menu(x, y, Profile.gruppen().flatMap((g, i) => [i ? '-' : null, ...g.namen.map(name => ({ label: name, eigen: !Object.hasOwn(BUILTIN, name) && !Object.hasOwn(SHARE, name),
      fn: () => { const n = finde(k), c = ausProfil(name); if (n) setCustom(inhalt(n), c); } }))]), keyboard);
  }
  function eintraege(k, x, y, keyboard) {
    const n = finde(k);
    if (!n) return [];
    const l = inhalt(n), frei = idle(l), o = !!n.pfad, join = S.mode === 'join', fertig = frei.filter(f => f.status === 'done'), kaputt = frei.filter(f => f.status === 'error');
    const offen = l.filter(f => !f.off && (join || f.status !== 'done')).length, nachbarn = n.eltern.kinder.filter(zeigt), i = nachbarn.indexOf(n), jetzt = () => inhalt(finde(k) || { files: [], kinder: [] });
    return [
      { label: 'Öffnen (Eingabe)', fn: () => gehe(k, keyboard) },
      { label: join ? 'Nur diese zusammenfügen' : `${o ? 'Nur diesen Ordner verarbeiten' : 'Nur diese verarbeiten'}${offen ? ` (${offen})` : ''}`, off: state.running || !state.tools || !offen, fn: () => starte(k) },
      { label: 'Auslassen', off: !frei.some(f => !f.off), fn: () => setOff(jetzt(), true) },
      { label: 'Wieder mitmachen lassen', off: !frei.some(f => f.off), fn: () => setOff(jetzt(), false) },
      kaputt.length > 0 && { label: `Fehlgeschlagene nochmal (${kaputt.length})`, fn: () => againAll(jetzt().filter(f => f.status === 'error')) },
      '-',
      { label: `Alle auswählen (${l.length})`, fn: () => waehle(k) },
      { label: 'Profil für alle darin …', off: join || !frei.length, fn: () => profile(k, x, y, keyboard) },
      { label: 'Angezeigte Einstellungen für alle darin festhalten', off: join || !frei.length, fn: () => setCustom(jetzt(), cfg()) },
      { label: 'Eigene Einstellungen verwerfen', off: join || !frei.some(f => f.custom), fn: () => setCustom(jetzt(), null) },
      '-',
      ...ordnerweise() ? [
        { label: 'Ganz nach oben', off: i < 1, fn: () => schiebeGruppe(k, 'top') },
        { label: 'Nach oben', off: i < 1, fn: () => schiebeGruppe(k, -1) },
        { label: 'Nach unten', off: i === nachbarn.length - 1, fn: () => schiebeGruppe(k, 1) }] : [],
      { label: 'Darin sortieren …', off: l.length < 2, fn: () => menu(x, y, sortierungen(k), keyboard) },
      '-',
      o && { label: 'Neuer Unterordner …', fn: () => Dateien.neuerOrdner(n.pfad) },
      o && { label: 'Hier einfügen (Strg+V)', fn: () => Dateien.fuegeEin(n.pfad) },
      o && { label: 'Ordner umbenennen …', off: l.some(f => f.status === 'running'), fn: () => Dateien.benenneOrdner(n) },
      o && { label: 'Ordner verschieben nach …', off: l.some(f => f.status === 'running'), fn: () => Dateien.ordnerZiele(n, x, y, keyboard) },
      o && { label: 'Aktualisieren (F5)', fn: () => Dateien.aktualisiere(finde(k)) },
      o && { label: 'Im Explorer öffnen', fn: () => invoke('open_file', { path: n.pfad }) },
      '-',
      ...falten(),
      '-',
      { label: `Fertige herausnehmen${fertig.length ? ` (${fertig.length})` : ''}`, off: !fertig.length, fn: () => nimmRaus(jetzt().filter(f => f.status === 'done'), 'Liste aufgeräumt') },
      { label: o && l.length === flach(n).length ? `Ordner aus der Liste nehmen (${frei.length})` : `${nFiles(frei.length)} aus der Liste nehmen`, off: !frei.length, danger: true, fn: () => nimmRaus(jetzt()) },
    ];
  }
  const falten = () => {
    const l = knoten();
    return l.length ? [{ label: 'Alle einklappen', off: l.every(n => zu.has(n.k)), fn: () => alleFalten(true) }, { label: 'Alle ausklappen', off: !l.some(n => zu.has(n.k)), fn: () => alleFalten(false) },
      { label: `${S.app.fertig_zu ? '✓ ' : ''}Fertige von selbst einklappen`, fn: schalteFertige }] : [];
  };

  // ───────── Lange Namen: gleicher Anfang darf schrumpfen, der Unterschied bleibt lesbar ─────────
  const DATUM = /(?:19|20)\d\d[-._ ]?(?:0[1-9]|1[0-2])[-._ ]?(?:0[1-9]|[12]\d|3[01])/;
  /** Wie viele Zeichen am Anfang mehrere dieser Namen gemeinsam haben. Geschnitten wird an einer Wortgrenze, nie mitten in einer Zahl, immer vor dem Datum. */
  function gleicherAnfang(namen) {
    const gruppen = new Map(), raus = new Map();
    for (const n of namen) { const s = n.replace(/\.[^.]+$/, ''), k = (/^\D+(?=\d)/.exec(s)?.[0] || s.slice(0, 10)).toLowerCase(); if (!gruppen.has(k)) gruppen.set(k, []); gruppen.get(k).push(s); }
    for (const l of gruppen.values()) {
      if (l.length < 2) continue;
      let p = l[0];
      for (const s of l) { let i = 0; while (i < p.length && p[i] === s[i]) i++; p = p.slice(0, i); }
      const d = DATUM.exec(l[0]);
      if (d && p.length > d.index) p = p.slice(0, d.index); // auch ein gemeinsamer Tag bleibt stehen: ohne ihn wüsste man nicht, von wann der Clip ist
      p = p.replace(/[^\s._\-()[\]]*$/, '');
      if (p.length >= 6) for (const s of l) if (s.length > p.length) raus.set(s, p.length);
    }
    return n => raus.get(n.replace(/\.[^.]+$/, '')) || 0;
  }

  // ───────── Anzeige ─────────
  const sekt = new Map(); // Schlüssel → { el, kopf, falt, lauf, inhalt, html, z }
  const prozent = (nachher, vorher) => pctChange(nachher, vorher);
  /** Zählt eine Gruppe samt Untergruppen; `n.z` steht danach an jeder. */
  function zaehle(n) {
    const z = n.z = { n: 0, fertig: 0, fehler: 0, aus: 0, laeuft: 0, wartet: 0, bytes: 0, vorher: 0, nachher: 0, sicht: 0, leer: n.leer && !Filter.an() ? 1 : 0 };
    for (const f of n.files) {
      const s = Filter.stand(f), r = f.result, spar = f.status === 'done' && counts(r, f.job?.mode, f.job);
      z.n++;
      if (s === 'fertig') z.fertig++; else if (s === 'fehler') z.fehler++; else if (s === 'aus') z.aus++; else if (s === 'laeuft') z.laeuft++; else if (f.status === 'queued') z.wartet++;
      z.bytes += spar ? r.in_bytes : f.info.size;
      if (spar) { z.vorher += r.in_bytes; z.nachher += r.out_bytes; }
      if (Filter.passt(f)) z.sicht++;
    }
    for (const c of n.kinder) { zaehle(c); for (const k in z) z[k] += c.z[k]; }
  }
  /** Zusammenfassung in Worten: [Stand, Fehler, Gespart]. */
  function worte(z) {
    const t = Sprache.t;
    return [!z.n ? t('Leer') : z.aus === z.n ? t(`${nFiles(z.n)} · ausgelassen`) : z.fertig === z.n ? t(z.n === 1 ? '1 Datei fertig' : `Alle ${z.n} fertig`) : z.fertig ? t(`${z.fertig} von ${z.n} fertig`) : t(nFiles(z.n)),
      z.fehler ? t(`${z.fehler} Fehler`) : '', z.vorher > z.nachher ? `−${t(fmtBytes(z.vorher - z.nachher))}` : ''];
  }
  /** Einzeilige Überschrift: Unterordner und Tage (davon gibt es schnell Hunderte). */
  const schmal = n => n.tiefe > basis || n.k.startsWith('tag|');
  let basis = 0; // Tiefe der obersten gezeigten Gruppen
  function kopfHtml(n) {
    const z = n.z, t = Sprache.t, [stand, fehler, spar] = worte(z), titel = n.fest ? n.titel : t(n.titel), p = spar ? t(prozent(z.nachher, z.vorher)) : '';
    const lang = [t(nFiles(z.n)), z.fertig && t(`${z.fertig} fertig`), z.aus && t(`${z.aus} ausgelassen`), fehler, t(fmtBytes(z.bytes)), spar && t(`${fmtBytes(z.vorher - z.nachher)} gespart (${prozent(z.nachher, z.vorher)})`)].filter(Boolean).join(' · ');
    const rechts = schmal(n) ? '' : `<em>${t(fmtBytes(z.bytes))}</em>`, zahl = schmal(n) && z.n ? z.fertig === z.n ? `${z.n} ✓` : z.fertig ? `${z.fertig}/${z.n}` : z.n : stand;
    return `<button class="q-falt" title="${esc(`${n.pfad ? `${n.pfad}\n` : ''}${lang}`)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none"/></svg>${n.pfad ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5h6l2 2.5h10v9.5H3z" fill="none"/></svg>' : ''}` +
      `<b>${esc(titel)}</b>${rechts}<span>${fehler ? `<i class="err">${fehler}</i>` : ''}<i>${zahl}</i>${spar ? `${schmal(n) ? '' : `<i class="ok">${spar}</i>`}<i class="ok">${p}</i>` : ''}</span></button>`;
  }
  function sektion(n, zeile, nurBau) {
    let s = sekt.get(n.k);
    if (!s) {
      const el = document.createElement('section');
      el.setAttribute('role', 'group');
      el.innerHTML = `<div class="q-kopf" translate="no"><div class="q-kopf-in"></div><button class="icon mini q-mehr" tabindex="-1" aria-haspopup="menu"><svg style="stroke-width:3" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" fill="none"/></svg></button><i class="q-lauf" hidden><i></i></i></div><div class="q-inhalt" role="presentation"></div>`;
      el.dataset.k = n.k;
      s = { el, kopf: el.querySelector('.q-kopf'), in: el.querySelector('.q-kopf-in'), lauf: el.querySelector('.q-lauf'), inhalt: el.querySelector('.q-inhalt'), html: '' };
      sekt.set(n.k, s);
    }
    const html = kopfHtml(n), auf = !zu.has(n.k), falt = () => s.in.firstElementChild;
    if (html !== s.html) {
      const hat = s.in.contains(document.activeElement);
      s.in.innerHTML = s.html = html;
      if (hat) falt().focus();
    }
    const mehr = Sprache.t('Aktionen für alle darin');
    if (s.mehr !== mehr) { s.mehr = mehr; const b = s.kopf.querySelector('.q-mehr'); b.title = mehr; b.setAttribute('aria-label', mehr); }
    s.n = n;
    const hatSel = !auf && flach(n).some(f => f.id === state.sel);
    s.el.className = ['q-gr', `t${clamp(n.tiefe - basis, 0, 3)}`, schmal(n) && 'schmal', !auf && 'zu', hatSel && 'hat-sel', n.z.n > 0 && n.z.aus === n.z.n && 'off'].filter(Boolean).join(' ');
    s.el.setAttribute('aria-label', n.fest ? n.titel : Sprache.t(n.titel));
    falt().setAttribute('aria-expanded', auf);
    falt().tabIndex = hatSel ? 0 : -1;
    s.inhalt.hidden = !auf;
    maleLauf(s);
    if (auf) fuelleKasten(s.inhalt, n, zeile, nurBau); else s.inhalt.replaceChildren();
    return s.el;
  }
  /** Schmaler Balken an der Überschrift, solange darin gearbeitet wird. */
  function maleLauf(s) {
    const z = s.n.z, an = state.running && z.laeuft + (s.n.tiefe > basis ? 0 : z.wartet) > 0;
    s.lauf.hidden = !an;
    if (!an) return;
    const live = flach(s.n).reduce((a, f) => a + (f.status === 'running' ? clamp(f.prog?.fraction ?? 0, 0, 1) : 0), 0), teile = z.n - z.aus;
    s.lauf.firstElementChild.style.width = `${teile ? (z.fertig + z.fehler + live) / teile * 100 : 0}%`;
  }
  const laufend = () => { for (const s of sekt.values()) if (s.el.isConnected && s.n.z.laeuft) maleLauf(s); };
  /** Kinder von `box` auf den Stand von `n` bringen. Zeilen und Überschriften bleiben dieselben Elemente, sonst gingen Klicks verloren, die gerade in ein Neuzeichnen fallen. */
  function fuelleKasten(box, n, zeile, genutzt) {
    const l = n.files.filter(f => Filter.passt(f)), hier = gleicherAnfang(n.files.map(f => f.info.name)), vorn = x => Math.max(hier(x), ueberall(x));
    const soll = [...l.map(f => zeile(f, vorn(f.info.name))), ...n.kinder.filter(c => c.z.sicht || c.z.leer).map(c => { genutzt.add(c.k); return sektion(c, zeile, genutzt); })];
    if (!soll.length && (box === liste$ || Filter.an())) soll.push(Filter.an() || !state.files.length ? Filter.nichts : nichtsHier);
    if (box === liste$ && Ansicht.jetzt() === 'details') soll.unshift(Ansicht.kopf());
    const da = new Set(soll);
    for (const el of [...box.children]) if (!da.has(el)) el.remove();
    let at = box.firstElementChild;
    for (const el of soll) if (at === el) at = at.nextElementSibling; else box.insertBefore(el, at);
  }
  /** Zeichnet die Liste; `zeile(f, n)` liefert das Element einer Datei, `n` = Länge des gemeinsamen Namensanfangs. Liefert, wie viele der Filter zeigt. */
  const liste$ = $('#queue-list'), nichtsHier = Object.assign(document.createElement('p'), { className: 'q-empty', textContent: 'Dieser Ordner ist leer.' });
  let ueberall = () => 0; // gemeinsamer Anfang in der ganzen Liste: hilft Gruppen, in denen nur eine Datei liegt
  function zeichne(box, zeile) {
    const kopf = document.activeElement?.closest?.('.q-kopf')?.parentElement.dataset.k, b = baum(), genutzt = new Set();
    zaehle(b);
    ueberall = b.kinder.length ? gleicherAnfang(state.files.map(f => f.info.name)) : () => 0;
    hoehe();
    for (const f of state.files) if (warPfad.get(f) !== f.path) { warPfad.set(f, f.path); warDa.add(pathKey(f.path)); }
    const h = hier(b);
    basis = h.tiefe + 1;
    malePfad(h);
    fuelleKasten(box, h, zeile, genutzt);
    const erster = !box.querySelector('[tabindex="0"]') && box.querySelector('.q-falt, .q-item');
    if (erster) erster.tabIndex = 0;
    if (kopf && !document.activeElement?.closest?.('.q-kopf')) sekt.get(kopf)?.in.firstElementChild.focus();
    for (const k of sekt.keys()) if (!genutzt.has(k) && !sekt.get(k).el.isConnected) sekt.delete(k);
    if (['tag', 'monat'].includes(art()) && !liest && state.files.some(f => zeit(f) === undefined)) setTimeout(liesZeiten, 0);
    return b.z.sicht;
  }
  const leere = () => { sekt.clear(); ort = ''; malePfad(null); hoehe(); };
  // ───────── Pfadleiste ─────────
  const pfad$ = $('#q-pfad'), BILD = { hoch: 'M12 19V6M6 11.5L12 5.5l6 6', neu: 'M12 19H3V5h6l2 3h9v4M18 15v6M15 18h6', lesen: 'M19 12a7 7 0 11-2.2-5.1M19 4.5V8h-3.5' };
  const knopf = (tu, text) => `<button class="icon mini" data-tu="${tu}" title="${text}" aria-label="${text}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${BILD[tu]}" fill="none"/></svg></button>`;
  function malePfad(h) {
    const zeige = h && (h.k || gross() && ordnerweise());
    pfad$.hidden = !zeige;
    if (!zeige) return;
    const weg = [];
    for (let n = h; n?.k; n = n.eltern) weg.unshift(n);
    const html = `${h.k ? knopf('hoch', 'Eine Ebene höher (Rücktaste)') : ''}<ol><li><button data-k="">Alle</button></li>${weg.map((n, i) => `<li><button data-k="${esc(n.k)}"${n.fest ? ' translate="no"' : ''} title="${esc(n.pfad || n.titel)}"${i === weg.length - 1 ? ' aria-current="page"' : ''}>${esc(n.titel)}</button></li>`).join('')}</ol>${h.pfad ? knopf('neu', 'Neuer Ordner') : ''}${ordnerweise() ? knopf('lesen', 'Aktualisieren (F5)') : ''}`;
    if (malePfad.html === html) return;
    const hat = pfad$.contains(document.activeElement);
    pfad$.innerHTML = malePfad.html = html;
    pfad$.querySelector('ol').scrollLeft = 1e5; // das Ende zählt
    if (hat) pfad$.querySelector('button')?.focus();
  }
  pfad$.addEventListener('click', ev => {
    const b = ev.target.closest('button'), tu = b?.dataset.tu, h = hier();
    if (!b) return;
    if (tu === 'hoch') hinauf(); else if (tu === 'neu') Dateien.neuerOrdner(h.pfad); else if (tu === 'lesen') Dateien.aktualisiere(h.k ? h : null); else gehe(b.dataset.k);
  });
  // ───────── Große Ansicht: die Liste liegt über Vorschau und Zeitleiste ─────────
  const gross = () => document.body.classList.contains('liste-gross');
  function grossUm(an = !S.app.liste_gross) { S.app.liste_gross = an; saveSettings(); if (an) video.pause(); hoehe(); renderQueue(); rows.get(state.sel)?.el.scrollIntoView({ block: 'nearest' }); }
  // ───────── Ganze Höhe: mit vielen Dateien reicht die Liste bis nach unten, die Zeitleiste steht dann nur unter der Vorschau ─────────
  const hoch = () => document.body.classList.contains('liste-hoch');
  function hoehe() {
    const w = S.app.liste_hoch, n = state.files.length, an = w === 'an' || w !== 'aus' && n >= (hoch() ? 5 : 8);
    if (an !== hoch()) document.body.classList.toggle('liste-hoch', an);
    const g = S.app.liste_gross && n > 0, b = $('#btn-gross');
    if (g !== gross()) { document.body.classList.toggle('liste-gross', g); Ansicht.wende(); }
    b.hidden = !n;
    b.classList.toggle('on', g);
    if (b.getAttribute('aria-pressed') !== String(g)) b.setAttribute('aria-pressed', g);
  }
  const hoeheUm = () => ({ label: `${hoch() ? '✓ ' : ''}Liste über die ganze Höhe`, fn: () => { S.app.liste_hoch = hoch() ? 'aus' : 'an'; saveSettings(); hoehe(); } });

  $('#btn-gross').onclick = () => grossUm();

  // ───────── Maus und Tasten an der Überschrift ─────────
  const box = $('#queue-list'), schluessel = el => el?.closest?.('.q-kopf')?.parentElement.dataset.k;
  const auf = (k, x, y, keyboard) => menu(x, y, eintraege(k, x, y, keyboard), keyboard);
  box.addEventListener('click', ev => {
    const k = schluessel(ev.target);
    if (k === undefined) return;
    if (ev.target.closest('.q-mehr')) { const r = ev.target.closest('.q-mehr').getBoundingClientRect(); auf(k, r.left, r.bottom + 2, !byMouse); }
    else if (ev.ctrlKey || ev.metaKey) waehle(k, true);
    else if (ev.detail === 2 && !ev.shiftKey) { falte(k, !zu.has(k)); gehe(k); } // Doppelklick geht hinein; der erste Klick hatte geklappt, das kommt zurück
    else if (ev.detail < 2) falte(k, !zu.has(k), ev.shiftKey);
  });
  box.addEventListener('contextmenu', ev => {
    const k = schluessel(ev.target);
    if (k === undefined) return;
    const r = ev.target.getBoundingClientRect(), key = !ev.clientX && !ev.clientY || ev.button !== 2;
    auf(k, ...key ? [r.left + 20, r.bottom, true] : [ev.clientX, ev.clientY]);
  });
  /** Mit den Pfeilen dorthin. Auf einer Überschrift gilt keine Mehrfachauswahl mehr, sonst wäre unklar, wen Entf trifft. */
  const hin = x => { if (x.n) { if (many()) unpick(); sekt.get(x.n.k)?.in.firstElementChild.focus(); } else if (x.f.id === state.sel) { if (many()) unpick(); rows.get(x.f.id)?.el.focus(); } else { select(x.f.id); rows.get(x.f.id)?.el.focus(); } };
  /** Tasten, solange eine Überschrift den Fokus hat, und ← in einer Zeile; true = erledigt. Die Leertaste klappt (Knopf), Eingabe geht hinein. */
  function taste(ev) {
    const k = schluessel(ev.target), zeile = ev.target.closest?.('.q-item');
    if (ev.ctrlKey || ev.metaKey || k === undefined && !zeile) return false;
    if (k === undefined) {
      if (ev.altKey || ev.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(ev.key) || !zeile.closest('.q-gr')) return false;
      ev.preventDefault();
      if (ev.key === 'ArrowLeft') zeile.closest('.q-gr').querySelector('.q-falt').focus();
      return true;
    }
    if (ev.altKey) {
      if (!ordnerweise() || !['ArrowUp', 'ArrowDown'].includes(ev.key)) return false;
      ev.preventDefault();
      schiebeGruppe(k, ev.key === 'ArrowUp' ? -1 : 1);
      sekt.get(k)?.el.scrollIntoView({ block: 'nearest' });
      return true;
    }
    const l = reihe(), i = l.findIndex(x => x.n?.k === k), n = l[i]?.n;
    if (!n) return false;
    const fn = { ArrowUp: () => l[i - 1] && hin(l[i - 1]), ArrowDown: () => l[i + 1] && hin(l[i + 1]), Home: () => hin(l[0]), End: () => hin(l.at(-1)),
      ArrowRight: () => zu.has(k) ? falte(k, false) : l[i + 1] && hin(l[i + 1]), ArrowLeft: () => zu.has(k) || !n.files.length && !n.kinder.length ? n.eltern.k && hin({ n: n.eltern }) : falte(k, true),
      Enter: () => gehe(k, true), Delete: () => { if (ev.repeat) return; nimmRaus(inhalt(n)); const r = reihe(); if (r.length) hin(r[Math.min(i, r.length - 1)]); } }[ev.key];
    if (!fn || ev.shiftKey) return false;
    ev.preventDefault();
    fn();
    return true;
  }
  Palette.quelle(() => knoten().length ? falten().filter(x => !x.off).map(x => ({ gruppe: 'Warteschlange', text: x.label, auch: 'Ordner Gruppen zuklappen aufklappen', fn: x.fn })) : []);
  Palette.quelle(() => { const x = hoeheUm(); return [{ gruppe: 'Warteschlange', text: x.label.replace('✓ ', ''), info: hoch() ? 'aktiv' : '', auch: 'groß lang Platz Layout', fn: x.fn }, state.files.length > 0 && { gruppe: 'Warteschlange', text: 'Große Liste', info: gross() ? 'aktiv' : '', auch: 'Explorer Dateien breit Vorschau ausblenden', fn: () => grossUm() },
    ort && { gruppe: 'Warteschlange', text: 'Eine Ebene höher', auch: 'zurück Ordner verlassen', fn: hinauf }].filter(Boolean); });
  return { ARTEN, art, ordnerweise, baum, hier, gehe, hinauf, gross, grossUm, nachSpalte, sortStand, liesZeiten, dateien: n => flach(n), wurzelVon, umgezogen, merkeOrdner, vergissOrdner, gesehen, baumLeer: () => leer.clear(), folge, folgeKurz, liste, reihe, inhalt, finde, knoten, blaetter, fuelle, schiebe, sortiere, sortierungen, schiebeGruppe, falte, alleFalten, falten, nachSicht, oeffneZu, klappeFertige, nimmRaus,
    zeichne, leere, hoeheUm, laufend, taste, hin, zeit, zeitAusName, gleicherAnfang, zaehle, istZu: k => zu.has(k), sektionVon: k => sekt.get(k)?.el };
})();
