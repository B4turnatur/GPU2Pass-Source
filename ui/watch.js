// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – the area "Überwachen" (watching): folders from which new videos arrive on their own, each folder with its own settings and log.
// Gefunden werden die Dateien in src/watch.rs, erst wenn sie fertig geschrieben sind. Eingereiht werden sie in app.js → addNow(), gestartet in extras.js → autoStart().
'use strict';
const Ueberwacht = (() => {
  const KEY = 'gpu2pass.watch.v1', MAX = 1000;
  const zahl = (v, max) => Number.isFinite(v) && v > 0 ? Math.min(v, max) : 0, text = v => typeof v === 'string' ? v : '', eins = (v, l) => l.includes(v) ? v : l[0];
  /** Einträge prüfen: Unbekanntes und Doppeltes fällt weg. */
  function saubere(l) {
    const da = new Set();
    return (Array.isArray(l) ? l : []).filter(x => isObj(x) && typeof x.pfad === 'string' && x.pfad && !da.has(pathKey(x.pfad)) && da.add(pathKey(x.pfad)))
      .map(x => ({ wie: eins(x.wie, ['', 'profil', 'smart', 'groesse']), job: isObj(x.job) ? eigenerJob(x.job) : null, gross: isObj(x.gross) ? GroesseRegler.saubere(x.gross) : null,
        ab: zahl(x.ab, 99), abVmaf: zahl(x.abVmaf, 99), behalte: eins(x.behalte, ['', 'immer', 'kleiner', 'ab']), behalteAb: zahl(x.behalteAb, 99), gibts: eins(x.gibts, ['', 'rename', 'skip', 'overwrite', 'error']),
        pfad: x.pfad, an: x.an !== false, unter: x.unter !== false, mb: zahl(x.mb, 1e6), sek: zahl(x.sek, 86400), mit: text(x.mit), ohne: text(x.ohne),
        start: eins(x.start, ['sofort', 'liste']), warte: Math.round(zahl(x.warte, 86400)), nach: x.nach !== false, profil: text(x.profil), ziel: text(x.ziel), orig: eins(x.orig, ['', 'behalten', 'korb', 'weg', 'loeschen']), weg: text(x.weg), ausser: saubereListe(x.ausser) }));
  }
  /** Ausgeschlossene Unterordner, vom überwachten Ordner aus („Spiel\\Alt“). Was unter einem anderen liegt, ist schon mit draußen. */
  function saubereListe(l) {
    const da = new Map();
    for (const x of Array.isArray(l) ? l : []) { const r = text(x).replace(/\//g, '\\').split('\\').filter(Boolean); if (r.length && !r.some(y => y === '.' || y === '..' || y.includes(':'))) da.set(pathKey(r.join('\\')), r.join('\\')); }
    return [...da].filter(([k]) => ![...da.keys()].some(o => o !== k && k.startsWith(`${o}\\`))).map(x => x[1]).slice(0, 500);
  }
  /** Eigene Einstellungen für Smart 2-Pass. Wohin das Ergebnis kommt und was mit dem Original passiert, steht beim Ordner; Spuren und Untertitel gehören zu einer einzelnen Datei. */
  function eigenerJob(j) {
    const C = ohneDateigroesse(merge(JOB_DEFAULTS, j));
    C.mode = 'smart';
    Object.assign(C.out, { replace: false, delete_original: false, dir_mode: 'source', dir: '' });
    C.audio.tracks = [];
    C.video.burn_subs = null;
    return C;
  }
  const alle = () => S.app.watch_dirs;
  function laden() { S.app.watch_dirs = saubere(S.app.watch_dirs); }
  /** Was watch.rs wissen muss. */
  const auftrag = () => S.app.watch_on ? alle().filter(o => o.an).map(({ pfad, unter, warte, nach, ausser }) => ({ pfad, unter, warte, nach, ausser })) : [];

  // ───────── Rechnen ─────────
  const ohneStrich = p => pathKey(p).replace(/\\+$/, ''), drin = (p, ordner) => pathKey(p).startsWith(`${ohneStrich(ordner)}\\`);
  /** Zu welchem Ordner gehört die Datei? Der genaueste zählt (wie in watch.rs). */
  const zu = pfad => alle().filter(o => o.an && (o.unter ? drin(pfad, o.pfad) : ohneStrich(dirname(pfad)) === ohneStrich(o.pfad))).sort((a, b) => b.pfad.length - a.pfad.length)[0] || null;
  /** Liegt die Datei im Ordner für verschobene Originale? Damit ist sie erledigt und zählt hier nicht mehr. */
  const weggelegt = (o, p) => !!o.weg && drin(p, o.weg) && !drin(`${o.pfad}\\x`, o.weg);
  /** Liegt die Datei in einem ausgeschlossenen Unterordner von `o`? */
  const ausgeschlossen = (o, p) => !!o?.ausser?.length && o.ausser.some(a => drin(p, `${o.pfad.replace(/[\\/]+$/, '')}\\${a}`));
  /** Dasselbe für den Ordner, der für die Datei zuständig ist. Letzte Prüfung vor dem Einreihen und vor dem Start: Hier wird sonst womöglich ein Original gelöscht. */
  const gesperrt = p => { const o = zu(p); return !!o && ausgeschlossen(o, p); };
  /** Unterordner ausschließen oder wieder einschließen (`an`). Was daraus noch in der Liste wartet, kommt heraus. */
  function schliesseAus(o, rel, an = false) {
    const k = pathKey(rel), name = basename(rel);
    o.ausser = saubereListe(an ? o.ausser.filter(a => pathKey(a) !== k) : [...o.ausser, rel]);
    const raus = an ? [] : state.files.filter(f => f.wo === o.pfad && ['ready', 'queued'].includes(f.status) && ausgeschlossen(o, f.path));
    if (raus.length) { mark('Ordner ausgeschlossen'); state.files = state.files.filter(f => !raus.includes(f)); if (!cur()) nextSel(0); }
    Ordnervideos.ausschluss(o, an);
    gemerkt();
    if (an) return toast(`„${name}“ wird wieder überwacht. Was schon darin liegt, bleibt, wie es ist.`);
    toast(`„${name}“ ist ausgeschlossen.${raus.length ? ` ${raus.length === 1 ? 'Ein Video daraus' : `${raus.length} Videos daraus`} aus der Liste genommen.` : ''}`, false, { label: 'Rückgängig', fn: () => { const x = alle().find(y => y.pfad === o.pfad); if (!x) return; if (raus.length) undo(); schliesseAus(x, rel, true); } });
  }
  async function waehleAus(o) {
    for (const p of [].concat(await T.dialog.open({ directory: true, multiple: true, defaultPath: o.pfad }) || [])) {
      const x = alle().find(y => y.pfad === o.pfad);
      if (!x) return;
      if (!drin(p, o.pfad)) { toast(`Der Ordner muss in „${nameVon(o.pfad)}“ liegen.`, true); continue; }
      schliesseAus(x, p.slice(o.pfad.replace(/[\\/]+$/, '').length + 1));
    }
  }
  const kennt = pfad => alle().some(o => o.pfad === pfad);
  const worte = t => t.toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
  /** '' = passt, sonst der Grund fürs Auslassen. Ohne `info` zählt nur der Name. */
  function passt(o, name, info = null) {
    const n = name.toLowerCase(), mit = worte(o.mit), stoert = worte(o.ohne).find(x => n.includes(x));
    if (mit.length && !mit.some(x => n.includes(x))) return 'Name passt nicht';
    if (stoert) return `Name enthält „${stoert}“`;
    if (info && info.size < o.mb * 1048576) return `nur ${fmtBytes(info.size)}`;
    if (info && info.duration < o.sek) return `nur ${de(info.duration)} s lang`;
    return '';
  }
  /** Wunschgröße in den Worten der Warteschlange: fürs Anzeigen, und falls jemand die Datei dort in mehrere Stücke schneidet. */
  const alsFesteGroesse = g => ({ video: { codec: g.codec, rc: 'size', size_mb: g.mb, scale_h: g.seite, fps: g.fps, speed: g.bild.speed, preset: +g.enc.preset.slice(1) || 4 }, audio: { mode: g.ton.art || 'aac' }, out: { container: g.datei.huelle } });
  /** Einstellungen des Ordners auf eine neue Datei anwenden. Endgültig gelöscht wird nur, wenn der Ordner selbst darauf steht, ein Profil schaltet das nie ein. */
  function wende(f, o) {
    f.wo = o.pfad;
    f.root = o.pfad; // damit Unterordner im Zielordner nachgebaut werden
    const set = o.wie === 'profil' && profileOf(o.profil), eigen = o.wie === 'smart' && o.job || o.wie === 'groesse' && o.gross;
    let C = f.custom && !set && !eigen ? f.custom : pickJob(S);
    if (set) assign(C, merge(pickJobPart(set), set));
    if (o.wie === 'smart' && eigen) C = eigenerJob(o.job);
    if (o.wie === 'groesse' && eigen) { C.mode = 'simple'; assign(C, alsFesteGroesse(o.gross)); C.groesse = clone(o.gross); }
    const vorher = JSON.stringify(C);
    // Ein eigenes Ziel geht vor: Beim Ersetzen läge das Ergebnis sonst doch wieder beim Original
    const orig = o.orig || (eigen ? 'behalten' : o.ziel && C.out.replace ? 'korb' : ''), weg = ['korb', 'weg', 'loeschen'].includes(orig), loeschen = orig === 'loeschen';
    f.danach = orig === 'weg' ? o.weg : !o.ziel ? '' : loeschen ? 'loeschen' : orig === 'korb' ? 'papierkorb' : '';
    if (o.ziel) Object.assign(C.out, { dir_mode: 'fixed', dir: o.ziel, keep_tree: true });
    if (orig) Object.assign(C.out, { replace: (loeschen || orig === 'korb') && !o.ziel, delete_original: loeschen && !o.ziel });
    if (weg) Object.assign(C.out, { replace_min: o.ab, replace_vmaf: o.abVmaf });
    if (o.behalte) Object.assign(C.out, { only_smaller: o.behalte !== 'immer', min_save: o.behalte === 'ab' ? o.behalteAb : 0 });
    if (o.gibts) C.out.on_exists = o.gibts;
    if (!set && !eigen && JSON.stringify(C) === vorher) return; // nichts Eigenes: es gelten die normalen Einstellungen
    f.custom = loeschen ? C : ohneLoeschen(C); // „Direkt löschen“ gilt nur, wenn es für diesen Ordner nach der Warnung eingeschaltet wurde
  }
  /** Löscht dieser Ordner Originale endgültig? Auch, wenn das nur bei „Verkleinern“ eingeschaltet ist und hier mitgilt. */
  function loescht(o) { const f = { path: `${o.pfad}\\x.mp4`, custom: null }; wende(f, o); return f.danach === 'loeschen' || deletes(f.custom || S); }
  /** Was nach dem Umwandeln mit dem Original passiert, für buildJob(): '' = bleibt, „papierkorb“, „loeschen“ oder ein Ordner (Unterordner werden nachgebaut). */
  const originalNach = f => !f.danach || ['papierkorb', 'loeschen'].includes(f.danach) ? f.danach || '' : zielOrdner(f, { out: { dir_mode: 'fixed', dir: f.danach, keep_tree: true } });

  // ───────── Protokoll ─────────
  // { t: Zeit, o: Ordner, n: Name, w: was, x: Text, p: Quelle, z: Ergebnis, i/a: Größe vorher und nachher }.
  let buch = (Array.isArray(load(KEY)) ? load(KEY) : []).filter(isObj).slice(0, MAX);
  const WAS = { neu: 'gefunden', fertig: 'fertig', fehler: 'Fehler', aus: 'ausgelassen' };
  /** Je Datei bleibt eine Zeile: „gefunden“ wird später zu „fertig“. */
  function notiere(o, pfad, name, was, x = '', mehr = {}) {
    const i = was === 'neu' ? -1 : buch.findIndex(b => b.w === 'neu' && b.p === pfad);
    if (i >= 0) buch.splice(i, 1);
    buch.unshift({ t: Date.now(), o, n: name, w: was, x, p: pfad, ...mehr });
    buch.length = Math.min(buch.length, MAX);
    store(KEY, buch);
    Ordnervideos.veraltet(o);
    if (offen()) { maleListe(); maleBuch(); }
  }
  /** Ein Ergebnis hat den Platz seines Originals bekommen: Das Protokoll zeigt ab jetzt dorthin. */
  function ersetzt(alt, neu) { let n = 0; for (const b of buch) if (b.z && pathKey(b.z) === pathKey(alt)) { b.z = neu; n++; } if (n) store(KEY, buch); Ordnervideos.veraltet(); }
  /** Nach jedem Auftrag: Dateien aus überwachten Ordnern eintragen. */
  function fertig(f, r, fehler, abgebrochen) {
    if (!f?.wo || abgebrochen) return;
    const aus = !fehler && (r.discarded || r.skipped);
    notiere(f.wo, f.path, f.info.name, fehler ? 'fehler' : aus ? 'aus' : 'fertig', fehler ? firstLine(fehler) : aus ? r.note : `${fmtBytes(r.in_bytes)} → ${fmtBytes(r.out_bytes)}`,
      fehler || aus ? {} : { z: r.outputs?.[0], i: r.in_bytes, a: r.out_bytes });
  }
  /** Heute gefunden und gespart, für einen Ordner oder alle. */
  function heute(o = null, jetzt = new Date()) {
    const ab = new Date(jetzt.getFullYear(), jetzt.getMonth(), jetzt.getDate()).getTime(), l = buch.filter(b => b.t >= ab && b.w !== 'aus' && (!o || b.o === o.pfad));
    return { n: l.length, spart: l.reduce((n, b) => n + Math.max(0, (b.i || 0) - (b.a || 0)), 0) };
  }

  // ───────── Bereich ─────────
  const m = Object.assign(document.createElement('main'), { className: 'ansicht', id: 'ansicht-ueberwachen', hidden: true });
  $('#ansicht-mediathek').after(m);
  m.innerHTML = `<div class="uw"><aside class="uw-links">
      <div class="pane-head"><h2>Überwachen</h2>${Norm.knoepfe({ dateien: false, titelMehr: 'Prüfen, auf- und zuklappen' })}</div>
      <div class="uw-an"><p class="uw-lage" id="uw-lage"></p><label class="switch" title="Alle Ordner überwachen"><input type="checkbox" id="uw-an" aria-label="Alle Ordner überwachen"><i></i></label></div>
      <div class="uw-liste" id="uw-liste"></div></aside>
    <section class="uw-rechts"><div id="uw-kopf"></div><div id="uw-videos" role="tabpanel" aria-label="Videos"></div><div id="uw-ordner"></div><section class="uw-karte uw-buch" id="uw-buch"></section></section></div>`;
  const REITER_RECHTS = [['videos', 'Videos'], ['einstellungen', 'Einstellungen'], ['protokoll', 'Protokoll']];
  let jetzt = '', blatt = 'videos', nurFehler = false, weg = new Set(), uhr = 0;
  const offen = () => ansichtJetzt === 'ueberwachen', akt = () => alle().find(o => o.pfad === jetzt) || alle()[0] || null;
  const setze = (n, html, neu = false) => { if (neu || n.stand !== html) n.innerHTML = n.stand = html; }; // nur bei Änderung, sonst flackert es und der Fokus geht verloren
  const lage = o => !S.app.watch_on || !o.an ? 'ausgeschaltet' : weg.has(pathKey(o.pfad)) ? 'gerade nicht erreichbar' : 'wird überwacht';
  const nameVon = p => basename(p.replace(/[\\/]+$/, '')) || p;

  // ───────── Unterordner aufklappen ─────────
  const KEY_AUF = 'gpu2pass.watch.open', offenAst = new Set((Array.isArray(load(KEY_AUF)) ? load(KEY_AUF) : []).filter(x => typeof x === 'string').slice(0, 200));
  const ast = (o, k) => `${pathKey(o.pfad)}|${k}`;
  /** Zeilen der Unterordner, wie in jeder Liste (norm.js): grüner Haken mit den fertigen, daneben die offenen. */
  function aeste(o, l, tiefe, gewaehlt) {
    return l.map(a => {
      const st = `style="--tiefe:${Math.min(4, tiefe + 1)}"`;
      if (a.aus) return `<div class="q-kopf no-kopf no-unter uw-aus" ${st} data-ast="${esc(o.pfad)}" data-rel="${esc(a.rel)}" data-aus="1"><div class="q-falt fest" title="Ausgeschlossen: Videos darin werden nicht angerührt">${Norm.svg(Norm.BILD.pfeil)}${Norm.svg(Norm.BILD.ordner)}<b translate="no" title="${esc(a.name)}">${esc(a.name)}</b><span><button class="btn small uw-dazu" data-sperre="${esc(o.pfad)}" data-rel="${esc(a.rel)}" data-an="1" aria-label="Wieder einschließen: ${esc(a.name)}" title="Wieder überwachen und mitzählen">Einschließen</button></span></div></div>`;
      const auf = a.kinder.length > 0 && offenAst.has(ast(o, a.k)), z = { n: a.offen + a.fertig + a.fehler, offen: a.offen, fertig: a.fertig, fehler: a.fehler, fehlerWort: 'nicht lesbar' };
      return `<div class="q-kopf no-kopf no-unter" ${st} data-ast="${esc(o.pfad)}" data-rel="${esc(a.rel || '')}" data-z="${esc(a.k)}">${Norm.ordnerZeile({ name: a.hier ? 'Direkt im Ordner' : a.name, eigen: !a.hier, pfad: a.rel ? `${o.pfad}\\${a.rel}` : o.pfad, klapp: a.kinder.length > 0, auf, an: gewaehlt && Ordnervideos.zweig === a.k, z, tab: 0, attr: `data-zweig="${esc(o.pfad)}" data-z="${esc(a.k)}"` })}${a.hier ? '' : Norm.mehrKnopf('data-astmenue="1"')}</div>` + (auf ? aeste(o, a.kinder, tiefe + 1, gewaehlt) : '');
    }).join('');
  }
  /** Alles in einem überwachten Ordner zusammen, null = noch nicht gelesen. */
  function summe(o) {
    const l = Ordnervideos.ordner.get(o.pfad);
    if (!l?.r) return null;
    const z = { n: 0, offen: 0, fertig: 0, fehler: 0, bytes: 0, fehlerWort: 'nicht lesbar' };
    for (const x of l.l) { z.n++; z[Ordnervideos.zaehlt(x)]++; z.bytes += x.g || 0; }
    return z;
  }

  function maleListe() {
    const l = alle(), o = akt(), h = heute(), fokus = document.activeElement?.closest?.('#uw-liste button')?.dataset, stelle = fokus && JSON.stringify({ ...fokus });
    $('#uw-an').checked = S.app.watch_on;
    $('#uw-an').disabled = !l.length;
    $('#uw-lage').textContent = !l.length ? 'Neue Videos kommen von selbst in die Liste.' : !S.app.watch_on ? 'Gerade wird nichts überwacht.' : !h.n ? 'Heute noch nichts Neues.'
      : `Heute ${h.n} ${h.n === 1 ? 'Video' : 'Videos'}${h.spart ? `, ${fmtBytes(h.spart)} gespart` : ''}`;
    setze($('#uw-liste'), l.map(x => {
      const st = lage(x), u = x.unter ? Ordnervideos.unterordner(x) : [], klapp = x.unter && (!u || u.length > 0), auf = klapp && offenAst.has(ast(x, '')), z = summe(x);
      const klein = `<i${st === 'wird überwacht' ? '' : ' class="err"'}>${st}</i>${st === 'wird überwacht' && loescht(x) ? '<i class="err">löscht Originale</i>' : ''}${z ? Norm.zahlen(z) : ''}`;
      return `<div class="q-kopf no-kopf${st === 'wird überwacht' ? '' : ' ruht'}" data-ast="${esc(x.pfad)}">${Norm.ordnerZeile({ name: nameVon(x.pfad), pfad: x.pfad, haupt: true, klapp, auf, an: x === o && !Ordnervideos.zweig, z: z || { n: 0 }, klein, tab: 0, attr: `data-o="${esc(x.pfad)}"` })}${Norm.mehrKnopf('data-astmenue="1"')}</div>`
        + (!auf ? '' : u ? aeste(x, u, 0, x === o) : `<p class="uw-liest">${x === o ? 'wird gelesen …' : ''}</p>`);
    }).join(''));
    if (stelle && !$('#uw-liste').contains(document.activeElement)) [...m.querySelectorAll('#uw-liste button')].find(n => JSON.stringify({ ...n.dataset }) === stelle)?.focus();
  }

  const schalter = (f, an, name) => `<label class="switch"><input type="checkbox" data-f="${f}" aria-label="${name}"${an ? ' checked' : ''}><i></i></label>`;
  const zeile = (name, klein, feld) => `<div class="row"><span>${name}${klein ? `<small>${klein}</small>` : ''}</span>${feld}</div>`;
  const feldZahl = (f, v, einheit, name, max) => `<span class="unit"><input type="number" class="tiny" data-f="${f}" value="${v}" min="0" max="${max}" aria-label="${name}"><i>${einheit}</i></span>`;
  const feldText = (f, v, name) => `<input type="text" data-f="${f}" value="${esc(v)}" placeholder="egal" spellcheck="false" aria-label="${name}">`;
  const feldPfad = (f, v, leer) => `<span class="uw-pfad"><em class="pfad-ende"${v ? ` translate="no" title="${esc(v)}"` : ''}>${v ? esc(v) : leer}</em><button class="btn small" data-tu="waehle" data-ziel="${f}">Wählen</button>${v ? `<button class="icon mini" data-tu="leere" data-ziel="${f}" title="Zurücksetzen" aria-label="Zurücksetzen">×</button>` : ''}</span>`;
  const option = (v, t, wahl) => `<option value="${esc(v)}"${v === wahl ? ' selected' : ''}>${t}</option>`;
  const option2 = (l, wahl) => l.map(([v, t]) => option(v, t, String(wahl))).join('');
  const wahlFeld = (f, l, v, name) => `<select data-f="${f}" aria-label="${name}">${option2(l, v)}</select>`;
  const ACHTUNG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3zM12 10v4.500M12 17.200v.1"/></svg>';
  const warnung = o => `<div class="uw-warn" role="note">${ACHTUNG}<div><b>Originale werden hier endgültig gelöscht.</b><p>${o.orig === 'loeschen' ? 'Kein Papierkorb, kein Rückgängig.' : 'Bei „Verkleinern“ ist „Direkt löschen statt Papierkorb“ an, das gilt auch für diesen Ordner.'}${o.wie === 'groesse' ? ' Bei der Wunschgröße prüft GPU2Pass nicht, wie gut das Ergebnis aussieht.' : ''}</p></div><button class="btn small" data-tu="korb">Lieber Papierkorb</button></div>`;
  function profilWahl(o) {
    return `<select data-f="profil" aria-label="Profil"><button><selectedcontent></selectedcontent></button>${option('', 'Bitte wählen', o.profil)}${o.profil && !profileOf(o.profil) ? `<option value="${esc(o.profil)}" selected translate="no">${esc(o.profil)}</option>` : ''}${Profile.gruppen().map(g => `<optgroup label="${esc(g.name)}">${g.namen.map(n => `<option value="${esc(n)}"${n === o.profil ? ' selected' : ''}${Object.hasOwn(profiles, n) ? ' translate="no"' : ''}>${esc(n)}</option>`).join('')}</optgroup>`).join('')}</select>`;
  }

  // ───────── Wie: vier Wege ─────────
  const WIE = [['smart', 'Smart 2-Pass', 'viel kleiner, ohne dass man es sieht', SYMBOL.video], ['groesse', 'Wunschgröße', 'höchstens so viele MB', SYMBOL.groesse],
    ['profil', 'Profil', 'eins aus deiner Sammlung', 'M5 5h14v14H5zM9 5v14M13 9h3M13 13h3'], ['', 'Wie eingestellt', 'wie bei „Verkleinern“', 'M5 7h14M5 12h14M5 17h14M9 5v4M15 10v4M8 15v4']];
  const FORMATE = [['av1', 'AV1'], ['hevc', 'HEVC'], ['h264', 'H.264']], SEITEN = [2160, 1440, 1080, 900, 720, 540, 480, 360], RATEN = [120, 60, 50, 30, 25, 24];
  /** Umschalter für ein Feld in den eigenen Einstellungen (`job.` oder `gross.`). */
  const formate = (k, v) => `<div class="seg tight" role="group" aria-label="Format">${FORMATE.map(([c, t]) => `<button data-tief="${k}" data-v="${c}" class="${v === c ? 'on' : ''}" aria-pressed="${v === c}"${codecDa(c) ? '' : ' disabled title="Das kann deine Grafikkarte nicht."'}>${t}</button>`).join('')}</div>`;
  const tiefe = (k, l, v, name) => `<select data-tief="${k}" aria-label="${name}">${option2(l, v)}</select>`;
  const guete = v => v >= 97 ? 'Archiv' : v >= 94 ? 'Sehr hoch' : v >= 90 ? 'Hoch' : v >= 85 ? 'Mittel' : 'Niedrig';
  function wieHtml(o) {
    const j = o.job, g = o.gross;
    if (o.wie === 'smart' && j) return `<div class="uw-felder">
        ${messart(j) === 'ssimu2' ? `<div class="row col uw-breit"><div class="lbl"><span>Zielqualität</span><span class="uw-guete"><b></b> SSIMULACRA 2 <output>${j.smart.ssimu2}</output></span></div><input type="range" data-tief="job.smart.ssimu2" min="30" max="90" step="1" value="${j.smart.ssimu2}" style="--at:${(j.smart.ssimu2 - 30) / 60 * 100}%" aria-label="Zielqualität"></div>`
        : messart(j) === 'cvvdp' ? `<div class="row col uw-breit"><div class="lbl"><span>Zielqualität</span><span class="uw-guete"><b>${cvvdpWort(j.smart.cvvdp)}</b> CVVDP <output>${de(j.smart.cvvdp, 2)}</output></span></div><input type="range" data-tief="job.smart.cvvdp" min="9" max="9.9" step="0.05" value="${j.smart.cvvdp}" style="--at:${(j.smart.cvvdp - 9) / .9 * 100}%" aria-label="Zielqualität"></div>`
        : j.smart.target === 'vmaf' ? `<div class="row col uw-breit"><div class="lbl"><span>Zielqualität</span><span class="uw-guete"><b>${guete(j.smart.vmaf)}</b> VMAF <output>${de(j.smart.vmaf, j.smart.vmaf % 1 ? 1 : 0)}</output></span></div><input type="range" data-tief="job.smart.vmaf" min="80" max="99" step="0.5" value="${j.smart.vmaf}" style="--at:${(j.smart.vmaf - 80) / 19 * 100}%" aria-label="Zielqualität"></div>`
        : zeile('Ziel', '', `<span class="uw-fest">${j.smart.target === 'percent' ? `${j.smart.percent} % der Quelle` : `${de(j.smart.bitrate)} Mbit/s`}</span>`)}
        ${zeile('Format', '', formate('job.video.codec', j.video.codec))}
        ${!has('smart_scale') ? '' : zeile('Auflösung', '', tiefe('job.video.scale_h', [[0, 'Original'], [2160, '2160p (4K)'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], ...[0, 2160, 1440, 1080, 720].includes(j.video.scale_h) ? [] : [[j.video.scale_h, `${j.video.scale_h}p`]]], j.video.scale_h, 'Auflösung'))}</div>`;
    if (o.wie === 'groesse' && g) return `<div class="uw-felder">
        ${zeile('Fertig höchstens', 'das beste Bild, das hineinpasst', `<span class="unit"><input type="number" class="tiny" data-tief="gross.mb" value="${g.mb}" min="0.5" max="100000" step="any" aria-label="Größe in MB"><i>MB</i></span>`)}
        <div class="row"><span>Passend für</span><div class="uw-marken">${[...GroesseLauf.ZIELE].sort((a, b) => a.mb - b.mb).map(z => `<button class="btn small${z.mb === g.mb ? ' an' : ''}" data-mb="${z.mb}" title="${z.name}, ${z.mb} MB">${z.mb} MB</button>`).join('')}</div></div>
        ${zeile('Format', '', formate('gross.codec', g.codec))}
        ${zeile('Auflösung', '', tiefe('gross.seite', [[0, 'Automatik'], ...SEITEN.map(x => [x, `${x}p`])], g.seite, 'Auflösung'))}
        ${zeile('Bildrate', '', tiefe('gross.fps', [[0, 'Automatik'], ...RATEN.map(x => [x, `${x} fps`])], g.fps, 'Bildrate'))}</div>`;
    if (o.wie === 'profil') return `<div class="uw-felder">${zeile('Profil', '', profilWahl(o))}</div>${o.profil && !profileOf(o.profil) ? '<p class="hint">Dieses Profil gibt es nicht mehr. Bis du ein anderes wählst, gelten die normalen Einstellungen.</p>' : ''}`;
    return '';
  }
  /** Einen Weg wählen. Beim ersten Mal starten die Werte mit dem, was in „Verkleinern“ bzw. „Wunschgröße“ gerade eingestellt ist. */
  function nimmWie(o, wie) {
    o.wie = wie;
    if (wie === 'smart') o.job ||= eigenerJob(pickJob(S));
    if (wie === 'groesse') o.gross ||= GroesseRegler.saubere(clone(GroesseRegler.W));
  }
  /** Ein Feld in `job` oder `gross` setzen, z. B. „job.video.codec“. */
  function setzeTief(o, k, v) {
    const teile = k.split('.'), letzter = teile.pop(), ziel = teile.reduce((x, t) => x[t], o);
    ziel[letzter] = typeof ziel[letzter] === 'number' ? +v : v;
  }

  function maleKopf(o) {
    const n = $('#uw-kopf'), fokus = n.contains(document.activeElement) ? document.activeElement.dataset : {};
    if (!o) return setze(n, '');
    setze(n, `<div class="uw-kopf"><div><h2 translate="no">${esc(nameVon(o.pfad))}</h2><p class="pfad-ende" translate="no" title="${esc(o.pfad)}">${esc(o.pfad)}</p></div>
        <button class="btn small" data-tu="pruefen" title="Nachsehen, was GPU2Pass in diesem Ordner schon verkleinert hat">Ordner prüfen</button><button class="btn small" data-tu="zeig">Ordner öffnen</button><button class="btn ghost small" data-tu="weg" title="Nicht mehr überwachen. Deine Videos bleiben, wo sie sind.">Entfernen</button>${schalter('an', o.an, 'Diesen Ordner überwachen')}</div>
      <div class="gr-reiter uw-blaetter" role="tablist">${REITER_RECHTS.map(([k, t]) => `<button role="tab" data-blatt="${k}" aria-selected="${blatt === k}" tabindex="${blatt === k ? 0 : -1}">${t}</button>`).join('')}</div>`);
    if (fokus.blatt || fokus.f) n.querySelector(fokus.blatt ? `[data-blatt="${blatt}"]` : '[data-f=an]')?.focus();
  }
  function zeigeBlatt(k) { blatt = k; m.querySelector('.uw-rechts').scrollTop = 0; male(); }

  /** `still`: Das Feld zeigt den neuen Wert schon, nur merken. Neu gezeichnet ginge beim Weiterspringen mit Tab der Fokus verloren. */
  function maleOrdner(still = false) {
    const o = akt(), box = $('#uw-ordner'), fokus = box.contains(document.activeElement) ? document.activeElement : null, ziel = fokus?.dataset.f ? `[data-f="${fokus.dataset.f}"]` : fokus?.dataset.ziel ? `[data-ziel="${fokus.dataset.ziel}"]` : fokus?.dataset.wie !== undefined ? `[data-wie="${fokus.dataset.wie}"]` : fokus?.dataset.mb ? `[data-mb="${fokus.dataset.mb}"]`
      : fokus?.dataset.tief ? `[data-tief="${fokus.dataset.tief}"]${fokus.dataset.v ? `[data-v="${fokus.dataset.v}"]` : ''}` : null;
    $('#uw-videos').hidden = !o || blatt !== 'videos';
    $('#uw-buch').hidden = !o || blatt !== 'protokoll';
    box.hidden = !!o && blatt !== 'einstellungen';
    m.querySelector('.uw-rechts').classList.toggle('leer', !o);
    maleKopf(o);
    if (!o) return setze(box, `<div class="uw-start"><span class="uw-kreis"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h6l2 3h10v10H3zM12 12v4M10 14h4"/></svg></span><h2>Noch kein Ordner</h2>
      <p>Wähle den Ordner, in dem deine Aufnahmen landen, oder zieh ihn hierher. Neue Videos darin werden dann von selbst kleiner gemacht, solange GPU2Pass offen ist. Was schon darin liegt, bleibt, wie es ist.</p><button class="btn primary" data-tu="neu">Ordner wählen</button></div>`);
    const eigen = ['smart', 'groesse'].includes(o.wie), weg = ['korb', 'weg', 'loeschen'].includes(o.orig), rot = loescht(o);
    const html = `<div class="uw-karten${o.an ? '' : ' aus'}">
        <section class="uw-karte uw-wie"><header><h3>Wie</h3>${eigen ? '<button class="btn small" data-tu="alles">Alle Einstellungen …</button>' : ''}</header><div class="uw-wege" role="radiogroup" aria-label="Wie">${WIE.map(([v, t, k, p]) => `<button role="radio" data-wie="${v}" aria-checked="${o.wie === v}" class="${o.wie === v ? 'on' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${p}"/></svg><b>${t}</b><small>${k}</small></button>`).join('')}</div>${wieHtml(o)}</section>
      <div class="uw-spalte">
        <section class="uw-karte"><h3>Welche Videos</h3>
          ${zeile('Unterordner mitnehmen', '', schalter('unter', o.unter, 'Unterordner mitnehmen'))}
          ${o.unter ? zeile('Unterordner ausschließen', 'Videos darin werden nicht angerührt', '<button class="btn small" data-tu="ausser">Wählen</button>') + (o.ausser.length ? `<ul class="uw-ausser">${o.ausser.map(a => `<li><span translate="no" title="${esc(a)}">${esc(a)}</span><button class="icon mini" data-sperre="${esc(o.pfad)}" data-rel="${esc(a)}" data-an="1" title="Wieder überwachen und mitzählen" aria-label="Wieder einschließen: ${esc(a)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg></button></li>`).join('')}</ul>` : '') : ''}
          ${zeile('Mindestens so groß', '0 = egal', feldZahl('mb', o.mb, 'MB', 'Mindestens so groß', 1e6))}
          ${zeile('Mindestens so lang', '0 = egal', feldZahl('sek', o.sek, 's', 'Mindestens so lang', 86400))}
          ${zeile('Name enthält', 'mehrere mit Komma', feldText('mit', o.mit, 'Name enthält'))}
          ${zeile('Name enthält nicht', 'mehrere mit Komma', feldText('ohne', o.ohne, 'Name enthält nicht'))}</section></div>
      <div class="uw-spalte">
        <section class="uw-karte"><h3>Wann</h3>
          <div class="row"><span>Neue Videos</span><div class="seg tight" role="group" aria-label="Neue Videos">${[['sofort', 'Gleich verarbeiten'], ['liste', 'Nur in die Liste']].map(([v, t]) => `<button data-start="${v}" class="${o.start === v ? 'on' : ''}" aria-pressed="${o.start === v}">${t}</button>`).join('')}</div></div>
          ${zeile('Nach der Aufnahme warten', 'falls noch etwas dazukommt', feldZahl('warte', o.warte, 's', 'Nach der Aufnahme warten', 86400))}
          ${zeile('Verpasstes nachholen', 'was dazukam, als GPU2Pass zu war', schalter('nach', o.nach, 'Verpasstes nachholen'))}</section></div>
        <section class="uw-karte uw-ziel"><h3>Original und Ergebnis</h3>${rot ? warnung(o) : ''}<div class="uw-felder">
          ${zeile('Original danach', o.orig === 'korb' && !o.ziel ? 'altes in den Papierkorb, neues bekommt seinen Namen' : o.orig === 'loeschen' && !o.ziel ? 'das Ergebnis bekommt seinen Namen' : '', wahlFeld('orig', [...eigen ? [] : [['', 'Wie eingestellt']], ['behalten', 'Behalten'], ['korb', o.ziel ? 'In den Papierkorb' : 'Ersetzen'], ['weg', 'Verschieben'], ['loeschen', 'Direkt löschen']], eigen && !o.orig ? 'behalten' : o.orig, 'Original danach'))}
          ${zeile('Zielordner', '', feldPfad('ziel', o.ziel, eigen ? 'Neben dem Original' : 'Wie eingestellt'))}
          ${o.orig === 'weg' ? zeile('Verschieben nach', o.weg ? '' : 'bis dahin bleibt es liegen', feldPfad('weg', o.weg, 'Noch kein Ordner')) : ''}
          ${weg ? zeile('Nur ab dieser Ersparnis', 'sonst bleibt das Original · 0 = immer', feldZahl('ab', o.ab, '%', 'Nur ab dieser Ersparnis', 99)) : ''}
          ${weg && o.wie !== 'groesse' ? zeile('Und nur ab dieser Qualität', 'VMAF bei Smart 2-Pass · 0 = egal', feldZahl('abVmaf', o.abVmaf, '', 'Und nur ab dieser Qualität', 99)) : ''}
          ${o.wie === 'groesse' ? '' : zeile('Ergebnis behalten', '', wahlFeld('behalte', [['', 'Wie eingestellt'], ['immer', 'Immer'], ['kleiner', 'Nur, wenn es kleiner ist'], ['ab', 'Nur ab einer Ersparnis']], o.behalte, 'Ergebnis behalten'))}
          ${o.wie !== 'groesse' && o.behalte === 'ab' ? zeile('Mindestens sparen', 'sonst wird das Ergebnis verworfen', feldZahl('behalteAb', o.behalteAb, '%', 'Mindestens sparen', 99)) : ''}
          ${['korb', 'loeschen'].includes(o.orig) && !o.ziel ? '' : zeile('Gibt es die Datei schon', '', wahlFeld('gibts', [['', 'Wie eingestellt'], ['rename', 'Durchnummerieren'], ['skip', 'Überspringen'], ['overwrite', 'Überschreiben'], ['error', 'Fehler melden']], o.gibts, 'Gibt es die Datei schon'))}</div></section></div>`;
    if (still && box.querySelector('.uw-karten')) { box.stand = html; box.querySelector('.uw-karten').classList.toggle('aus', !o.an); return; }
    setze(box, html, maleOrdner.neu); // `neu`: die Auswahl steht noch auf „Direkt löschen“, obwohl jemand abgebrochen hat
    maleOrdner.neu = false;
    if (ziel && !fokus.isConnected) box.querySelector(ziel)?.focus();
  }

  function zeit(t) {
    const d = new Date(t), tag = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), vor = Math.round((tag(new Date()) - tag(d)) / 864e5), uhrzeit = d.toLocaleTimeString(Sprache.ort, { timeStyle: 'short' });
    return vor === 0 ? `heute ${uhrzeit}` : vor === 1 ? `gestern ${uhrzeit}` : d.toLocaleString(Sprache.ort, { dateStyle: 'short', timeStyle: 'short' });
  }
  function maleBuch() {
    const o = akt();
    if (!o) return;
    const mein = buch.filter(b => b.o === o.pfad), l = mein.filter(b => !nurFehler || b.w === 'fehler'), liste = new Map(state.files.filter(f => f.wo).map(f => [f.path, f.status]));
    const was = b => b.w !== 'neu' ? WAS[b.w] || '' : { running: 'läuft gerade', ready: 'in der Liste', queued: 'in der Liste', cancelled: 'abgebrochen' }[liste.get(b.p)] || WAS.neu;
    setze($('#uw-buch'), `<header><h3>Protokoll</h3>${mein.length ? '<button class="btn ghost small" data-tu="buch-weg">Leeren</button>' : ''}<div class="seg tight" role="group" aria-label="Protokoll">${[[false, 'Alles'], [true, 'Nur Fehler']].map(([v, t]) => `<button data-nur="${v}" class="${nurFehler === v ? 'on' : ''}" aria-pressed="${nurFehler === v}">${t}</button>`).join('')}</div></header>
      ${l.slice(0, 100).map(b => `<button class="uw-zeile" data-b="${buch.indexOf(b)}" title="${b.z || b.p ? 'Im Explorer zeigen' : ''}"><b translate="no" title="${esc(b.n)}">${esc(b.n)}</b><span title="${esc(b.x)}">${esc(b.x)}</span><span>${zeit(b.t)}</span><span class="uw-was ${b.w}">${was(b)}</span></button>`).join('') || `<p class="uw-nichts">${nurFehler ? 'Keine Fehler.' : 'Hier steht später, was gefunden und verarbeitet wurde.'}</p>`}`);
  }
  function male() { maleListe(); maleOrdner(); maleBuch(); const o = akt(); if (o && blatt === 'videos') Ordnervideos.zeige($('#uw-videos'), o); }

  // ───────── Bedienen ─────────
  /** Nach einer Änderung merken. `neu` = watch.rs muss davon wissen. */
  function gemerkt(neu = true) { if (neu) watchSync(); settingsChanged('app.watch_dirs'); }
  function dazu(pfade) {
    const vorher = alle().length;
    S.app.watch_dirs = saubere([...alle(), ...pfade.map(pfad => ({ pfad }))]);
    if (alle().length === vorher) return toast('Dieser Ordner wird schon überwacht.');
    jetzt = alle()[vorher].pfad;
    blatt = 'einstellungen'; // ein neuer Ordner will erst eingerichtet werden
    S.app.watch_on = true;
    gemerkt();
  }
  async function waehle() { const l = [].concat(await T.dialog.open({ directory: true, multiple: true }) || []); if (l.length) dazu(l); }
  function entferne(o) {
    const i = alle().indexOf(o);
    alle().splice(i, 1);
    gemerkt();
    toast('Wird nicht mehr überwacht.', false, { label: 'Rückgängig', fn: () => { if (kennt(o.pfad)) return; alle().splice(i, 0, o); jetzt = o.pfad; gemerkt(); } });
  }
  async function zeigeDatei(b) {
    for (const p of [b.z, b.p]) if (p && await invoke('file_exists', { path: p })) return invoke('reveal', { path: p });
    toast('Die Datei liegt nicht mehr dort.');
  }
  m.addEventListener('change', ev => {
    const n = ev.target, f = n.dataset.f, o = akt();
    if (n.id === 'uw-an') { S.app.watch_on = n.checked; return gemerkt(); }
    if (n.dataset.tief && o) {
      if (n.type === 'number') n.value = clamp(+n.value || +n.min, +n.min, +n.max);
      setzeTief(o, n.dataset.tief, n.value);
      if (n.type === 'number') { maleOrdner(true); for (const b of m.querySelectorAll('[data-mb]')) b.classList.toggle('an', +b.dataset.mb === o.gross.mb); }
      return gemerkt(false);
    }
    if (!f || !o) return;
    if (f === 'orig' && n.value === 'loeschen') return frageLoeschen(o);
    o[f] = n.type === 'checkbox' ? n.checked : n.type === 'number' ? Math.round(clamp(+n.value || 0, 0, +n.max) * 10) / 10 : n.type === 'text' ? n.value.trim() : n.value;
    if (f === 'warte') o[f] = Math.round(o[f]);
    if (['number', 'text'].includes(n.type)) n.value = o[f];
    if (n.tagName === 'INPUT') maleOrdner(true);
    gemerkt(['an', 'unter', 'warte', 'nach'].includes(f));
  });
  // Regler: beim Ziehen nur die Anzeige, gemerkt wird beim Loslassen
  m.addEventListener('input', ev => {
    const n = ev.target;
    if (n.type !== 'range') return;
    n.style.setProperty('--at', `${(n.value - n.min) / (n.max - n.min) * 100}%`);
    const aus = n.closest('.row').querySelector('.uw-guete');
    const cv = n.dataset.tief.endsWith('cvvdp');
    aus.querySelector('b').textContent = n.dataset.tief.endsWith('ssimu2') ? '' : cv ? cvvdpWort(+n.value) : guete(+n.value);
    aus.querySelector('output').textContent = de(+n.value, cv ? 2 : n.value % 1 ? 1 : 0);
  });
  m.addEventListener('keydown', ev => { // Pfeiltasten wechseln zwischen den Reitern und den vier Wegen
    const um = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key], l = [...m.querySelectorAll(ev.target.dataset.blatt ? '[data-blatt]' : '[data-wie]')], i = l.indexOf(ev.target);
    if (!um || i < 0) return;
    ev.preventDefault();
    const z = l[(i + um + l.length) % l.length];
    z.focus();
    z.click();
  });
  m.addEventListener('click', async ev => {
    const b = ev.target.closest('button'), o = akt(), tu = b?.dataset.tu, ziel = b?.dataset.ziel;
    if (!b) return;
    const n = b.dataset.norm;
    if (n === 'ordner') return waehle();
    if (n === 'mehr') { const r = b.getBoundingClientRect(), l = alle(); return menu(r.left, r.bottom + 4, [{ label: 'Alle Ordner prüfen', off: !l.length, fn: () => Ordnerpruefung.auf(l) }, { label: 'Aktualisieren (F5)', off: !l.length, fn: () => Ordnervideos.veraltet() }, '-', { label: 'Alle einklappen', off: !offenAst.size, fn: () => { offenAst.clear(); store(KEY_AUF, []); maleListe(); } }, '-', { label: S.app.watch_on ? 'Alle anhalten' : 'Alle überwachen', off: !l.length, fn: () => $('#uw-an').click() }], !byMouse); }
    if (b.dataset.astmenue) { const r = b.getBoundingClientRect(); return astMenue(b.closest('[data-ast]'), r.left, r.bottom + 4, !byMouse); }
    if (b.matches('.q-falt') && !b.matches('.fest') && ev.target.closest?.('svg') === b.firstElementChild) return klappeUm(b.dataset.o || b.dataset.zweig, b.dataset.z || '');
    if (b.dataset.sperre) { const x = alle().find(y => y.pfad === b.dataset.sperre); if (x) schliesseAus(x, b.dataset.rel, !!b.dataset.an); return; }
    if (b.dataset.zweig) { const neu = akt()?.pfad !== b.dataset.zweig || blatt !== 'videos'; jetzt = b.dataset.zweig; blatt = 'videos'; m.querySelector('.uw-rechts').scrollTop = 0; if (neu) male(); Ordnervideos.zeigeZweig(b.dataset.z); return maleListe(); }
    if (b.dataset.o) { jetzt = b.dataset.o; Ordnervideos.zeigeZweig(''); nurFehler = false; m.querySelector('.uw-rechts').scrollTop = 0; return male(); }
    if (b.dataset.blatt) return zeigeBlatt(b.dataset.blatt);
    if (b.dataset.nur) { nurFehler = b.dataset.nur === 'true'; return maleBuch(); }
    if (b.dataset.b) return zeigeDatei(buch[b.dataset.b]);
    if (tu === 'neu') return waehle();
    if (tu === 'alle-pruefen') return Ordnerpruefung.auf(alle());
    if (!o) return;
    if (b.dataset.wie !== undefined) {
      const neu = b.dataset.wie === 'groesse' && o.wie !== 'groesse' && o.orig === 'loeschen'; // dort wird die Qualität nicht geprüft, das war beim Einschalten noch anders
      nimmWie(o, b.dataset.wie);
      if (neu) { o.orig = 'korb'; gemerkt(false); return frageLoeschen(akt()); }
      return gemerkt(false);
    }
    if (tu === 'korb') { o.orig = 'korb'; gemerkt(false); return toast('Originale kommen ab jetzt in den Papierkorb.'); }
    if (tu === 'pruefen') return Ordnerpruefung.auf([o]);
    if (b.dataset.mb) { o.gross.mb = +b.dataset.mb; return gemerkt(false); }
    if (b.dataset.tief) { setzeTief(o, b.dataset.tief, b.dataset.v); return gemerkt(false); }
    if (tu === 'alles') return o.wie === 'smart' ? smartAuf(o) : groesseAuf(o);
    if (b.dataset.start) { o.start = b.dataset.start; gemerkt(false); m.querySelector(`[data-start="${o.start}"]`)?.focus(); }
    if (tu === 'weg') entferne(o);
    if (tu === 'zeig') invoke('open_file', { path: o.pfad });
    if (tu === 'ausser') waehleAus(o);
    if (tu === 'waehle') { const z = await T.dialog.open({ directory: true }), x = akt(); if (z && x?.pfad === o.pfad) { x[ziel] = z; gemerkt(false); } }
    if (tu === 'leere') { o[ziel] = ''; gemerkt(false); m.querySelector(`[data-ziel="${ziel}"]`)?.focus(); }
    if (tu === 'buch-weg') { buch = buch.filter(x => x.o !== o.pfad); store(KEY, buch); male(); }
  });

  /** Unterordner zeigen oder verstecken. Gelesen wird nur der Ordner, den man gerade sieht. */
  function klappeUm(pfad, z, soll = null) {
    const x = alle().find(y => y.pfad === pfad), k = x && ast(x, z);
    if (!x || soll !== null && offenAst.has(k) === soll) return;
    if (offenAst.has(k)) offenAst.delete(k); else offenAst.add(k);
    store(KEY_AUF, [...offenAst].slice(-200));
    if (offenAst.has(k) && !Ordnervideos.unterordner(x)) { jetzt = x.pfad; blatt = 'videos'; Ordnervideos.zeigeZweig(''); return male(); }
    maleListe();
  }
  /** Menü eines überwachten Ordners oder Unterordners: dieselbe Reihenfolge wie überall (norm.js). */
  function astMenue(n, x, y, taste) {
    const o = alle().find(y => y.pfad === n?.dataset.ast), rel = n?.dataset.rel || '', wurzel = !rel, z = n?.dataset.z || '';
    if (!o) return;
    const pfad = wurzel ? o.pfad : `${o.pfad.replace(/[\\/]+$/, '')}\\${rel}`;
    if (n.dataset.aus) return menu(x, y, [{ label: 'Wieder einschließen', fn: () => schliesseAus(o, rel, true) }, { label: 'Im Explorer öffnen', fn: () => invoke('open_file', { path: pfad }).catch(e => toast(e, true)) }], taste);
    const l = (Ordnervideos.ordner.get(o.pfad)?.l || []).filter(v => Ordnervideos.imZweig(v, z, o.pfad)), offen_ = l.filter(v => v.art === 'offen' && v.g), dateien = l.filter(v => !v.fehler).map(v => ({ path: v.p, info: { ...v.i, name: basename(v.p), size: v.g } }));
    menu(x, y, Norm.ordner({ pfad, name: nameVon(pfad), dateien }, { x, y, taste, aktualisiere: () => Ordnervideos.veraltet(o.pfad), falten: [{ label: 'Alle einklappen', off: !offenAst.size, fn: () => { offenAst.clear(); store(KEY_AUF, []); maleListe(); } }],
      vorn: [{ label: `Offene verarbeiten${offen_.length ? ` (${de(offen_.length, 0)})` : ''}`, off: !offen_.length || state.running, fn: () => { jetzt = o.pfad; blatt = 'videos'; male(); Ordnervideos.zeigeZweig(z); Ordnervideos.verarbeite(offen_, true); } }, { label: 'Ordner prüfen', fn: () => Ordnerpruefung.auf([o]) }],
      mitte: wurzel ? [{ label: o.an ? 'Diesen Ordner anhalten' : 'Diesen Ordner wieder überwachen', fn: () => { o.an = !o.an; gemerkt(); } }] : [{ label: 'Ausschließen', fn: () => schliesseAus(o, rel, false) }],
      weg: wurzel ? { label: 'Nicht mehr überwachen', fn: () => entferne(o) } : null }), taste);
  }
  m.addEventListener('contextmenu', ev => {
    const n = ev.target.closest('[data-ast]');
    if (!n) return;
    ev.preventDefault();
    const r = n.getBoundingClientRect(), taste = ev.button !== 2;
    astMenue(n, taste ? r.left + 20 : ev.clientX, taste ? r.top + 20 : ev.clientY, taste);
  });
  $('#uw-liste').addEventListener('keydown', ev => { // Tasten auf einer Ordnerzeile, wie in jeder Liste
    const b = ev.target.closest('.q-falt'), n = b?.closest('[data-ast]'), reihe = [...m.querySelectorAll('#uw-liste .q-falt')], i = reihe.indexOf(b), o = n && alle().find(y => y.pfad === n.dataset.ast);
    if (!o || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    const rel = n.dataset.rel, fn = { ArrowDown: () => reihe[i + 1]?.focus(), ArrowUp: () => reihe[i - 1]?.focus(), Home: () => reihe[0].focus(), End: () => reihe.at(-1).focus(), ArrowRight: () => klappeUm(o.pfad, n.dataset.z || '', true), ArrowLeft: () => klappeUm(o.pfad, n.dataset.z || '', false),
      F2: () => Dateien.benenneOrdner({ pfad: rel ? `${o.pfad}\\${rel}` : o.pfad }), Delete: () => rel ? schliesseAus(o, rel, false) : entferne(o) }[ev.key];
    if (!fn) return;
    ev.preventDefault(); ev.stopPropagation();
    fn();
  });

  // ───────── Endgültig löschen: erst nach dieser Warnung ─────────
  const dl = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-uw-weg' });
  dl.setAttribute('aria-labelledby', 'uw-weg-titel');
  dl.setAttribute('role', 'alertdialog');
  document.body.append(dl);
  dl.addEventListener('close', () => { if (dl.innerHTML) { dl.innerHTML = ''; maleOrdner.neu = true; maleOrdner(); } });
  function frageLoeschen({ pfad }) {
    const o = alle().find(x => x.pfad === pfad);
    dl.innerHTML = `<h2 id="uw-weg-titel">Originale endgültig löschen?</h2>
      <div class="uw-warn">${ACHTUNG}<div><b>Kein Papierkorb, kein Rückgängig.</b><p>Neue Videos aus „<span translate="no">${esc(nameVon(o.pfad))}</span>“ werden von selbst verkleinert. Danach ist das Original sofort und für immer weg.</p></div></div>
      <ul><li>GPU2Pass fragt vor dem Löschen nicht noch einmal, auch nicht bei Videos, die es nachholt.</li>
        <li>Ist eine Einstellung falsch, zum Beispiel die Qualität zu niedrig, merkst du es erst, wenn die Originale schon weg sind.</li>
        ${o.wie === 'groesse' ? '<li>Bei der Wunschgröße prüft GPU2Pass nicht, wie gut das Ergebnis aussieht. Lange Videos können matschig werden.</li>' : ''}
        <li>Gelöscht wird erst, wenn das Ergebnis vollständig ist und deine Grenzen für Ersparnis und Qualität erreicht. Sonst bleibt das Original.</li></ul>
      <p class="uw-rat">Tipp: Lass den Ordner erst ein paar Tage mit „Papierkorb“ laufen und sieh dir die Ergebnisse an.</p>
      <label class="uw-haken"><input type="checkbox"><span>Ich habe verstanden, dass die Originale dann für immer weg sind.</span></label>
      <div class="dlg-foot"><button class="btn" data-weg="korb">Lieber Papierkorb</button><button class="btn primary stop" data-weg="ja" disabled>Direkt löschen einschalten</button></div>`;
    dl.querySelector('input').onchange = ev => { dl.querySelector('[data-weg=ja]').disabled = !ev.target.checked; };
    dl.onclick = ev => {
      const b = ev.target.closest('[data-weg]'), x = alle().find(y => y.pfad === pfad);
      if (!b || !x) return;
      x.orig = b.dataset.weg === 'ja' && dl.querySelector('input').checked ? 'loeschen' : 'korb';
      dl.close();
      gemerkt(false);
    };
    dl.showModal();
    dl.querySelector('[data-weg=korb]').focus();
  }

  // ───────── Alle Einstellungen: das Formular von „Verkleinern“ bzw. die Regler von „Wunschgröße“, nur für diesen Ordner ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-uw' });
  d.setAttribute('aria-labelledby', 'uw-dlg-titel');
  document.body.append(d);
  const kopf = (was, o) => `<div class="dlg-head"><h2 id="uw-dlg-titel">${was} · <span translate="no">${esc(nameVon(o.pfad))}</span></h2><button class="btn small" data-zu>Fertig</button></div>`;
  let beimZu = null;
  d.addEventListener('close', () => { beimZu?.(); beimZu = null; d.innerHTML = ''; });
  d.addEventListener('click', ev => { if (ev.target.closest('[data-zu]')) d.close(); });
  function smartAuf({ pfad }) {
    const o = alle().find(x => x.pfad === pfad), n = $('#settings'), danach = n.nextSibling, eltern = n.parentNode, profil = state.profile;
    if (!o?.job || $('dialog[open]')) return;
    d.innerHTML = `${kopf('Smart 2-Pass', o)}<div class="uw-platz"></div>`;
    bearbeitet = o.job;
    n.classList.add('im-ordner');
    d.querySelector('.uw-platz').append(n);
    if ($('#set-search').value) { $('#set-search').value = ''; searchSettings(); }
    zeigeTeil('auftrag');
    render();
    beimZu = () => {
      const x = alle().find(y => y.pfad === pfad);
      if (x) x.job = eigenerJob(bearbeitet);
      bearbeitet = null;
      n.classList.remove('im-ordner');
      eltern.insertBefore(n, danach);
      state.profile = profil;
      gemerkt(false);
    };
    d.showModal();
  }
  const REITER = [['encoder', 'Encoder'], ['bild', 'Bild'], ['ton', 'Ton'], ['datei', 'Ausgabe']];
  function groesseAuf({ pfad }) {
    const o = alle().find(x => x.pfad === pfad);
    if (!o?.gross || $('dialog[open]')) return;
    const R = GroesseRegler.fuer(o.gross);
    let reiter = 'encoder';
    d.innerHTML = `${kopf('Wunschgröße', o)}<div class="gr-reiter" role="tablist">${REITER.map(([id, t]) => `<button role="tab" data-reiter="${id}">${t}</button>`).join('')}</div><div class="uw-platz uw-regler" data-kontext="groesse"></div>`;
    const n = d.querySelector('.uw-regler'), zeige = (neu = false) => {
      for (const b of d.querySelectorAll('[data-reiter]')) { const an = b.dataset.reiter === reiter; b.setAttribute('aria-selected', an); b.tabIndex = an ? 0 : -1; b.classList.toggle('eigen', R.eigen(b.dataset.reiter)); }
      if (neu) { n.innerHTML = `${R.html(reiter)}<button type="button" class="btn ghost small" data-vorgabe>Alles auf Automatik</button>`; n.scrollTop = 0; }
      R.setze(n);
      n.querySelector('[data-vorgabe]').hidden = !R.eigen(reiter);
    };
    d.querySelector('.gr-reiter').onclick = ev => { const b = ev.target.closest('button'); if (b) { reiter = b.dataset.reiter; zeige(true); } };
    d.querySelector('.gr-reiter').onkeydown = ev => { const um = { ArrowRight: 1, ArrowLeft: -1 }[ev.key]; if (!um) return; ev.preventDefault(); reiter = REITER[(REITER.findIndex(x => x[0] === reiter) + um + REITER.length) % REITER.length][0]; zeige(true); d.querySelector(`[data-reiter=${reiter}]`).focus(); };
    n.addEventListener('input', ev => { if (R.gewechselt(ev)) zeige(); });
    n.addEventListener('click', ev => {
      const c = ev.target.closest('[data-seg-w] button');
      if (c) { R.W.codec = c.dataset.v; zeige(); }
      if (ev.target.closest('[data-vorgabe]')) { R.zurueck(reiter); zeige(true); }
    });
    zeige(true);
    beimZu = () => { const x = alle().find(y => y.pfad === pfad); if (x) x.gross = GroesseRegler.saubere(R.W); gemerkt(false); };
    d.showModal();
  }

  neueAnsicht({
    id: 'ueberwachen', name: 'Überwachen',
    zeigen() { Ordnervideos.veraltet(); male(); clearInterval(uhr); uhr = setInterval(() => { maleListe(); if (blatt === 'protokoll') maleBuch(); if (blatt === 'videos') { Ordnervideos.male(); Ordnervideos.frisch(); } }, 2000); },
    verlassen() { clearInterval(uhr); },
    async ablegen(pfade) { const l = await modul('mediathek', 'nur_ordner', { pfade }); if (l.length) dazu(l); else toast('Hier geht ein Ordner hinein.', true); },
  });
  function auf(pfad = '') { if (pfad) jetzt = pfad; zeigeAnsicht('ueberwachen'); if (pfad) male(); }

  /** Läuft bei jedem Zeichnen der Einstellungen mit. */
  const zeichne = () => { if (offen()) male(); };
  listen('watch-weg', l => { weg = new Set(l.map(pathKey)); Ordnervideos.veraltet(); if (offen()) maleListe(); });
  window.addEventListener('profil-name', ev => { alle().forEach(o => { if (o.profil === ev.detail.alt) o.profil = ev.detail.neu; }); saveSettings(); });
  laden();
  Palette.quelle(() => [{ gruppe: 'Warteschlange', text: 'Überwachte Ordner …', auch: 'automatisch neue Videos Profil Ziel Protokoll', fn: () => auf() },
    ...alle().map(o => ({ gruppe: 'Überwachen', text: nameVon(o.pfad), auch: `Ordner überwachen ${o.pfad}`, fn: () => auf(o.pfad) }))]);
  return { maleListe: () => { if (offen()) maleListe(); }, laden, auftrag, zu, ausgeschlossen, gesperrt, kennt, passt, wende, nameVon, originalNach, notiere, fertig, zeichne, weggelegt, ersetzt };
})();
