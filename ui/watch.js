// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – the area "Überwachen" (watching): folders from which new videos arrive on their own, each folder with its own settings and log.
// Gefunden werden die Dateien in src/watch.rs, erst wenn sie fertig geschrieben sind. Eingereiht werden sie in app.js → addNow(), gestartet in extras.js → autoStart().
'use strict';
const Watch = (() => {
  const KEY = 'gpu2pass.watch.v1', MAX = 1000;
  const number = (v, max) => Number.isFinite(v) && v > 0 ? Math.min(v, max) : 0, text = v => typeof v === 'string' ? v : '', oneOf = (v, l) => l.includes(v) ? v : l[0];
  /** Einträge prüfen: Unbekanntes und Doppeltes fällt weg. */
  function sanitize(l) {
    const have = new Set();
    return (Array.isArray(l) ? l : []).filter(x => isObj(x) && typeof x.pfad === 'string' && x.pfad && !have.has(pathKey(x.pfad)) && have.add(pathKey(x.pfad)))
      .map(x => ({ wie: oneOf(x.wie, ['', 'profil', 'smart', 'groesse']), job: isObj(x.job) ? ownJob(x.job) : null, gross: isObj(x.gross) ? SizeControls.sanitize(x.gross) : null,
        ab: number(x.ab, 99), abVmaf: number(x.abVmaf, 99), behalte: oneOf(x.behalte, ['', 'immer', 'kleiner', 'ab']), behalteAb: number(x.behalteAb, 99), gibts: oneOf(x.gibts, ['', 'rename', 'skip', 'overwrite', 'error']),
        pfad: x.pfad, an: x.an !== false, unter: x.unter !== false, mb: number(x.mb, 1e6), sek: number(x.sek, 86400), mit: text(x.mit), ohne: text(x.ohne),
        start: oneOf(x.start, ['sofort', 'liste']), warte: Math.round(number(x.warte, 86400)), nach: x.nach !== false, profil: text(x.profil), ziel: text(x.ziel), orig: oneOf(x.orig, ['', 'behalten', 'korb', 'weg', 'loeschen']), weg: text(x.weg), ausser: sanitizeList(x.ausser) }));
  }
  /** Ausgeschlossene Unterordner, vom überwachten Ordner aus („Spiel\\Alt“). Was unter einem anderen liegt, ist schon mit draußen. */
  function sanitizeList(l) {
    const have = new Map();
    for (const x of Array.isArray(l) ? l : []) { const r = text(x).replace(/\//g, '\\').split('\\').filter(Boolean); if (r.length && !r.some(y => y === '.' || y === '..' || y.includes(':'))) have.set(pathKey(r.join('\\')), r.join('\\')); }
    return [...have].filter(([k]) => ![...have.keys()].some(o => o !== k && k.startsWith(`${o}\\`))).map(x => x[1]).slice(0, 500);
  }
  /** Eigene Einstellungen für Smart 2-Pass. Wohin das Ergebnis kommt und was mit dem Original passiert, steht beim Ordner; Spuren und Untertitel gehören zu einer einzelnen Datei. */
  function ownJob(j) {
    const C = dropSmartSize(merge(JOB_DEFAULTS, j));
    C.mode = 'smart';
    Object.assign(C.out, { replace: false, delete_original: false, dir_mode: 'source', dir: '' });
    C.audio.tracks = [];
    C.video.burn_subs = null;
    return C;
  }
  const all = () => S.app.watch_dirs;
  function loadDirs() { S.app.watch_dirs = sanitize(S.app.watch_dirs); }
  /** Was watch.rs wissen muss. */
  const job = () => S.app.watch_on ? all().filter(o => o.an).map(({ pfad: path, unter: subfolders, warte: waitS, nach: to, ausser: excluded }) => ({ pfad: path, unter: subfolders, warte: waitS, nach: to, ausser: excluded })) : [];

  // ───────── Rechnen ─────────
  const noSlash = p => pathKey(p).replace(/\\+$/, ''), inside = (p, folder) => pathKey(p).startsWith(`${noSlash(folder)}\\`);
  /** Zu welchem Ordner gehört die Datei? Der genaueste zählt (wie in watch.rs). */
  const ownerFor = path => all().filter(o => o.an && (o.unter ? inside(path, o.pfad) : noSlash(dirname(path)) === noSlash(o.pfad))).sort((a, b) => b.pfad.length - a.pfad.length)[0] || null;
  /** Liegt die Datei im Ordner für verschobene Originale? Damit ist sie erledigt und zählt hier nicht mehr. */
  const setAside = (o, p) => !!o.weg && inside(p, o.weg) && !inside(`${o.pfad}\\x`, o.weg);
  /** Liegt die Datei in einem ausgeschlossenen Unterordner von `o`? */
  const excluded = (o, p) => !!o?.ausser?.length && o.ausser.some(a => inside(p, `${o.pfad.replace(/[\\/]+$/, '')}\\${a}`));
  /** Dasselbe für den Ordner, der für die Datei zuständig ist. Letzte Prüfung vor dem Einreihen und vor dem Start: Hier wird sonst womöglich ein Original gelöscht. */
  const locked = p => { const o = ownerFor(p); return !!o && excluded(o, p); };
  /** Unterordner ausschließen oder wieder einschließen (`an`). Was daraus noch in der Liste wartet, kommt heraus. */
  function exclude(o, rel, on = false) {
    const k = pathKey(rel), name = basename(rel);
    o.ausser = sanitizeList(on ? o.ausser.filter(a => pathKey(a) !== k) : [...o.ausser, rel]);
    const out = on ? [] : state.files.filter(f => f.wo === o.pfad && ['ready', 'queued'].includes(f.status) && excluded(o, f.path));
    if (out.length) { mark('Ordner ausgeschlossen'); state.files = state.files.filter(f => !out.includes(f)); if (!cur()) nextSel(0); }
    FolderVideos.exclusion(o, on);
    savedAt();
    if (on) return toast(`„${name}“ wird wieder überwacht. Was schon darin liegt, bleibt, wie es ist.`);
    toast(`„${name}“ ist ausgeschlossen.${out.length ? ` ${out.length === 1 ? 'Ein Video daraus' : `${out.length} Videos daraus`} aus der Liste genommen.` : ''}`, false, { label: 'Rückgängig', fn: () => { const x = all().find(y => y.pfad === o.pfad); if (!x) return; if (out.length) undo(); exclude(x, rel, true); } });
  }
  async function pickOut(o) {
    for (const p of [].concat(await T.dialog.open({ directory: true, multiple: true, defaultPath: o.pfad }) || [])) {
      const x = all().find(y => y.pfad === o.pfad);
      if (!x) return;
      if (!inside(p, o.pfad)) { toast(`Der Ordner muss in „${nameOf(o.pfad)}“ liegen.`, true); continue; }
      exclude(x, p.slice(o.pfad.replace(/[\\/]+$/, '').length + 1));
    }
  }
  const knows = path => all().some(o => o.pfad === path);
  const words = t => t.toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
  /** '' = passt, sonst der Grund fürs Auslassen. Ohne `info` zählt nur der Name. */
  function matches(o, name, info = null) {
    const n = name.toLowerCase(), along = words(o.mit), disturbs = words(o.ohne).find(x => n.includes(x));
    if (along.length && !along.some(x => n.includes(x))) return 'Name passt nicht';
    if (disturbs) return `Name enthält „${disturbs}“`;
    if (info && info.size < o.mb * 1048576) return `nur ${fmtBytes(info.size)}`;
    if (info && info.duration < o.sek) return `nur ${fmtNum(info.duration)} s lang`;
    return '';
  }
  /** Wunschgröße in den Worten der Warteschlange: fürs Anzeigen, und falls jemand die Datei dort in mehrere Stücke schneidet. */
  const asFixedSize = g => ({ video: { codec: g.codec, rc: 'size', size_mb: g.mb, scale_h: g.seite, fps: g.fps, speed: g.bild.speed, preset: +g.enc.preset.slice(1) || 4 }, audio: { mode: g.ton.art || 'aac' }, out: { container: g.datei.huelle } });
  /** Einstellungen des Ordners auf eine neue Datei anwenden. Endgültig gelöscht wird nur, wenn der Ordner selbst darauf steht, ein Profil schaltet das nie ein. */
  function apply(f, o) {
    f.wo = o.pfad;
    f.root = o.pfad; // damit Unterordner im Zielordner nachgebaut werden
    const set = o.wie === 'profil' && profileOf(o.profil), own = o.wie === 'smart' && o.job || o.wie === 'groesse' && o.gross;
    let C = f.custom && !set && !own ? f.custom : pickJob(S);
    if (set) assign(C, merge(pickJobPart(set), set));
    if (o.wie === 'smart' && own) C = ownJob(o.job);
    if (o.wie === 'groesse' && own) { C.mode = 'simple'; assign(C, asFixedSize(o.gross)); C.groesse = clone(o.gross); }
    const before = JSON.stringify(C);
    // Ein eigenes Ziel geht vor: Beim Ersetzen läge das Ergebnis sonst doch wieder beim Original
    const orig = o.orig || (own ? 'behalten' : o.ziel && C.out.replace ? 'korb' : ''), removes = ['korb', 'weg', 'loeschen'].includes(orig), deletes = orig === 'loeschen';
    f.danach = orig === 'weg' ? o.weg : !o.ziel ? '' : deletes ? 'loeschen' : orig === 'korb' ? 'papierkorb' : '';
    if (o.ziel) Object.assign(C.out, { dir_mode: 'fixed', dir: o.ziel, keep_tree: true });
    if (orig) Object.assign(C.out, { replace: (deletes || orig === 'korb') && !o.ziel, delete_original: deletes && !o.ziel });
    if (removes) Object.assign(C.out, { replace_min: o.ab, replace_vmaf: o.abVmaf });
    if (o.behalte) Object.assign(C.out, { only_smaller: o.behalte !== 'immer', min_save: o.behalte === 'ab' ? o.behalteAb : 0 });
    if (o.gibts) C.out.on_exists = o.gibts;
    if (!set && !own && JSON.stringify(C) === before) return; // nichts Eigenes: es gelten die normalen Einstellungen
    f.custom = deletes ? C : withoutDeleting(C); // „Direkt löschen“ gilt nur, wenn es für diesen Ordner nach der Warnung eingeschaltet wurde
  }
  /** Löscht dieser Ordner Originale endgültig? Auch, wenn das nur bei „Verkleinern“ eingeschaltet ist und hier mitgilt. */
  function deletesOriginals(o) { const f = { path: `${o.pfad}\\x.mp4`, custom: null }; apply(f, o); return f.danach === 'loeschen' || deletes(f.custom || S); }
  /** Was nach dem Umwandeln mit dem Original passiert, für buildJob(): '' = bleibt, „papierkorb“, „loeschen“ oder ein Ordner (Unterordner werden nachgebaut). */
  const originalTarget = f => !f.danach || ['papierkorb', 'loeschen'].includes(f.danach) ? f.danach || '' : targetDir(f, { out: { dir_mode: 'fixed', dir: f.danach, keep_tree: true } });

  // ───────── Protokoll ─────────
  // { t: Zeit, o: Ordner, n: Name, w: was, x: Text, p: Quelle, z: Ergebnis, i/a: Größe vorher und nachher }.
  let journal = (Array.isArray(load(KEY)) ? load(KEY) : []).filter(isObj).slice(0, MAX);
  const WHAT = { neu: 'gefunden', fertig: 'fertig', fehler: 'Fehler', aus: 'ausgelassen' };
  /** Je Datei bleibt eine Zeile: „gefunden“ wird später zu „fertig“. */
  function jot(o, path, name, what, x = '', more = {}) {
    const i = what === 'neu' ? -1 : journal.findIndex(b => b.w === 'neu' && b.p === path);
    if (i >= 0) journal.splice(i, 1);
    journal.unshift({ t: Date.now(), o, n: name, w: what, x, p: path, ...more });
    journal.length = Math.min(journal.length, MAX);
    store(KEY, journal);
    FolderVideos.stale(o);
    if (isOpen()) { paintList(); paintJournal(); }
  }
  /** Ein Ergebnis hat den Platz seines Originals bekommen: Das Protokoll zeigt ab jetzt dorthin. */
  function replaced(old, next) { let n = 0; for (const b of journal) if (b.z && pathKey(b.z) === pathKey(old)) { b.z = next; n++; } if (n) store(KEY, journal); FolderVideos.stale(); }
  /** Nach jedem Auftrag: Dateien aus überwachten Ordnern eintragen. */
  function done(f, r, error, cancelled) {
    if (!f?.wo || cancelled) return;
    const skipped = !error && (r.discarded || r.skipped);
    jot(f.wo, f.path, f.info.name, error ? 'fehler' : skipped ? 'aus' : 'fertig', error ? firstLine(error) : skipped ? r.note : `${fmtBytes(r.in_bytes)} → ${fmtBytes(r.out_bytes)}`,
      error || skipped ? {} : { z: r.outputs?.[0], i: r.in_bytes, a: r.out_bytes });
  }
  /** Heute gefunden und gespart, für einen Ordner oder alle. */
  function today(o = null, currentPath = new Date()) {
    const from = new Date(currentPath.getFullYear(), currentPath.getMonth(), currentPath.getDate()).getTime(), l = journal.filter(b => b.t >= from && b.w !== 'aus' && (!o || b.o === o.pfad));
    return { n: l.length, spart: l.reduce((n, b) => n + Math.max(0, (b.i || 0) - (b.a || 0)), 0) };
  }

  // ───────── Bereich ─────────
  const m = Object.assign(document.createElement('main'), { className: 'ansicht', id: 'ansicht-ueberwachen', hidden: true });
  $('#ansicht-mediathek').after(m);
  m.innerHTML = `<div class="uw"><aside class="uw-links">
      <div class="pane-head"><h2>Überwachen</h2>${ListKit.buttons({ dateien: false, moreTitle: 'Prüfen, auf- und zuklappen' })}</div>
      <div class="uw-an"><p class="uw-lage" id="uw-lage"></p><label class="switch" title="Alle Ordner überwachen"><input type="checkbox" id="uw-an" aria-label="Alle Ordner überwachen"><i></i></label></div>
      <div class="uw-liste" id="uw-liste"></div></aside>
    <section class="uw-rechts"><div id="uw-kopf"></div><div id="uw-videos" role="tabpanel" aria-label="Videos"></div><div id="uw-ordner"></div><section class="uw-karte uw-buch" id="uw-buch"></section></section></div>`;
  const TABS_RIGHT = [['videos', 'Videos'], ['einstellungen', 'Einstellungen'], ['protokoll', 'Protokoll']];
  let currentPath = '', tab = 'videos', errorsOnly = false, removes = new Set(), timer = 0;
  const isOpen = () => currentArea === 'ueberwachen', current = () => all().find(o => o.pfad === currentPath) || all()[0] || null;
  const set = (n, html, next = false) => { if (next || n.stand !== html) n.innerHTML = n.stand = html; }; // nur bei Änderung, sonst flackert es und der Fokus geht verloren
  const stateText = o => !S.app.watch_on || !o.an ? 'ausgeschaltet' : removes.has(pathKey(o.pfad)) ? 'gerade nicht erreichbar' : 'wird überwacht';
  const nameOf = p => basename(p.replace(/[\\/]+$/, '')) || p;

  // ───────── Unterordner aufklappen ─────────
  const KEY_EXPANDED = 'gpu2pass.watch.open', openBranches = new Set((Array.isArray(load(KEY_EXPANDED)) ? load(KEY_EXPANDED) : []).filter(x => typeof x === 'string').slice(0, 200));
  const branch = (o, k) => `${pathKey(o.pfad)}|${k}`;
  /** Zeilen der Unterordner, wie in jeder Liste (norm.js): grüner Haken mit den fertigen, daneben die offenen. */
  function branchRows(o, l, depth, selected) {
    return l.map(a => {
      const st = `style="--tiefe:${Math.min(4, depth + 1)}"`;
      if (a.aus) return `<div class="q-kopf no-kopf no-unter uw-aus" ${st} data-ast="${esc(o.pfad)}" data-rel="${esc(a.rel)}" data-aus="1"><div class="q-falt fest" title="Ausgeschlossen: Videos darin werden nicht angerührt">${ListKit.svg(ListKit.ICONS.pfeil)}${ListKit.svg(ListKit.ICONS.ordner)}<b translate="no" title="${esc(a.name)}">${esc(a.name)}</b><span><button class="btn small uw-dazu" data-sperre="${esc(o.pfad)}" data-rel="${esc(a.rel)}" data-an="1" aria-label="Wieder einschließen: ${esc(a.name)}" title="Wieder überwachen und mitzählen">Einschließen</button></span></div></div>`;
      const open = a.children.length > 0 && openBranches.has(branch(o, a.k)), z = { n: a.offen + a.fertig + a.fehler, offen: a.offen, fertig: a.fertig, fehler: a.fehler, errorWord: 'nicht lesbar' };
      return `<div class="q-kopf no-kopf no-unter" ${st} data-ast="${esc(o.pfad)}" data-rel="${esc(a.rel || '')}" data-z="${esc(a.k)}">${ListKit.folderRow({ name: a.hier ? 'Direkt im Ordner' : a.name, eigen: !a.hier, pfad: a.rel ? `${o.pfad}\\${a.rel}` : o.pfad, klapp: a.children.length > 0, auf: open, an: selected && FolderVideos.branch === a.k, z, tab: 0, attr: `data-zweig="${esc(o.pfad)}" data-z="${esc(a.k)}"` })}${a.hier ? '' : ListKit.moreButton('data-astmenue="1"')}</div>` + (open ? branchRows(o, a.children, depth + 1, selected) : '');
    }).join('');
  }
  /** Alles in einem überwachten Ordner zusammen, null = noch nicht gelesen. */
  function sum(o) {
    const l = FolderVideos.folder.get(o.pfad);
    if (!l?.r) return null;
    const z = { n: 0, offen: 0, fertig: 0, fehler: 0, bytes: 0, errorWord: 'nicht lesbar' };
    for (const x of l.l) { z.n++; z[FolderVideos.countsAs(x)]++; z.bytes += x.g || 0; }
    return z;
  }

  function paintList() {
    const l = all(), o = current(), h = today(), focused = document.activeElement?.closest?.('#uw-liste button')?.dataset, spot = focused && JSON.stringify({ ...focused });
    $('#uw-an').checked = S.app.watch_on;
    $('#uw-an').disabled = !l.length;
    $('#uw-lage').textContent = !l.length ? 'Neue Videos kommen von selbst in die Liste.' : !S.app.watch_on ? 'Gerade wird nichts überwacht.' : !h.n ? 'Heute noch nichts Neues.'
      : `Heute ${h.n} ${h.n === 1 ? 'Video' : 'Videos'}${h.spart ? `, ${fmtBytes(h.spart)} gespart` : ''}`;
    set($('#uw-liste'), l.map(x => {
      const st = stateText(x), u = x.unter ? FolderVideos.subfolders(x) : [], fold = x.unter && (!u || u.length > 0), open = fold && openBranches.has(branch(x, '')), z = sum(x);
      const small = `<i${st === 'wird überwacht' ? '' : ' class="err"'}>${st}</i>${st === 'wird überwacht' && deletesOriginals(x) ? '<i class="err">löscht Originale</i>' : ''}${z ? ListKit.numbers(z) : ''}`;
      return `<div class="q-kopf no-kopf${st === 'wird überwacht' ? '' : ' ruht'}" data-ast="${esc(x.pfad)}">${ListKit.folderRow({ name: nameOf(x.pfad), pfad: x.pfad, haupt: true, klapp: fold, auf: open, an: x === o && !FolderVideos.branch, z: z || { n: 0 }, klein: small, tab: 0, attr: `data-o="${esc(x.pfad)}"` })}${ListKit.moreButton('data-astmenue="1"')}</div>`
        + (!open ? '' : u ? branchRows(x, u, 0, x === o) : `<p class="uw-liest">${x === o ? 'wird gelesen …' : ''}</p>`);
    }).join(''));
    if (spot && !$('#uw-liste').contains(document.activeElement)) [...m.querySelectorAll('#uw-liste button')].find(n => JSON.stringify({ ...n.dataset }) === spot)?.focus();
  }

  const toggle = (f, on, name) => `<label class="switch"><input type="checkbox" data-f="${f}" aria-label="${name}"${on ? ' checked' : ''}><i></i></label>`;
  const row = (name, small, field) => `<div class="row"><span>${name}${small ? `<small>${small}</small>` : ''}</span>${field}</div>`;
  const numberField = (f, v, unit, name, max) => `<span class="unit"><input type="number" class="tiny" data-f="${f}" value="${v}" min="0" max="${max}" aria-label="${name}"><i>${unit}</i></span>`;
  const textField = (f, v, name) => `<input type="text" data-f="${f}" value="${esc(v)}" placeholder="egal" spellcheck="false" aria-label="${name}">`;
  const pathField = (f, v, empty) => `<span class="uw-pfad"><em class="pfad-ende"${v ? ` translate="no" title="${esc(v)}"` : ''}>${v ? esc(v) : empty}</em><button class="btn small" data-tu="waehle" data-ziel="${f}">Wählen</button>${v ? `<button class="icon mini" data-tu="leere" data-ziel="${f}" title="Zurücksetzen" aria-label="Zurücksetzen">×</button>` : ''}</span>`;
  const option = (v, t, choice) => `<option value="${esc(v)}"${v === choice ? ' selected' : ''}>${t}</option>`;
  const option2 = (l, choice) => l.map(([v, t]) => option(v, t, String(choice))).join('');
  const choiceField = (f, l, v, name) => `<select data-f="${f}" aria-label="${name}">${option2(l, v)}</select>`;
  const WARN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3zM12 10v4.500M12 17.200v.1"/></svg>';
  const warning = o => `<div class="uw-warn" role="note">${WARN_ICON}<div><b>Originale werden hier endgültig gelöscht.</b><p>${o.orig === 'loeschen' ? 'Kein Papierkorb, kein Rückgängig.' : 'Bei „Verkleinern“ ist „Direkt löschen statt Papierkorb“ an, das gilt auch für diesen Ordner.'}${o.wie === 'groesse' ? ' Bei der Wunschgröße prüft GPU2Pass nicht, wie gut das Ergebnis aussieht.' : ''}</p></div><button class="btn small" data-tu="korb">Lieber Papierkorb</button></div>`;
  function profileChoice(o) {
    return `<select data-f="profil" aria-label="Profil"><button><selectedcontent></selectedcontent></button>${option('', 'Bitte wählen', o.profil)}${o.profil && !profileOf(o.profil) ? `<option value="${esc(o.profil)}" selected translate="no">${esc(o.profil)}</option>` : ''}${Profiles.groups().map(g => `<optgroup label="${esc(g.name)}">${g.namen.map(n => `<option value="${esc(n)}"${n === o.profil ? ' selected' : ''}${Object.hasOwn(profiles, n) ? ' translate="no"' : ''}>${esc(n)}</option>`).join('')}</optgroup>`).join('')}</select>`;
  }

  // ───────── Wie: vier Wege ─────────
  const MODES = [['smart', 'Smart 2-Pass', 'viel kleiner, ohne dass man es sieht', AREA_ICONS.video], ['groesse', 'Wunschgröße', 'höchstens so viele MB', AREA_ICONS.groesse],
    ['profil', 'Profil', 'eins aus deiner Sammlung', 'M5 5h14v14H5zM9 5v14M13 9h3M13 13h3'], ['', 'Wie eingestellt', 'wie bei „Verkleinern“', 'M5 7h14M5 12h14M5 17h14M9 5v4M15 10v4M8 15v4']];
  const FORMATS = [['av1', 'AV1'], ['hevc', 'HEVC'], ['h264', 'H.264']], PAGES = [2160, 1440, 1080, 900, 720, 540, 480, 360], GUESSES = [120, 60, 50, 30, 25, 24];
  /** Umschalter für ein Feld in den eigenen Einstellungen (`job.` oder `gross.`). */
  const formats = (k, v) => `<div class="seg tight" role="group" aria-label="Format">${FORMATS.map(([c, t]) => `<button data-tief="${k}" data-v="${c}" class="${v === c ? 'on' : ''}" aria-pressed="${v === c}"${codecAvailable(c) ? '' : ' disabled title="Das kann deine Grafikkarte nicht."'}>${t}</button>`).join('')}</div>`;
  const depth = (k, l, v, name) => `<select data-tief="${k}" aria-label="${name}">${option2(l, v)}</select>`;
  const quality = v => v >= 97 ? 'Archiv' : v >= 94 ? 'Sehr hoch' : v >= 90 ? 'Hoch' : v >= 85 ? 'Mittel' : 'Niedrig';
  function modeHtml(o) {
    const j = o.job, g = o.gross;
    if (o.wie === 'smart' && j) return `<div class="uw-felder">
        ${metricOf(j) === 'ssimu2' ? `<div class="row col uw-breit"><div class="lbl"><span>Zielqualität</span><span class="uw-guete"><b></b> SSIMULACRA 2 <output>${j.smart.ssimu2}</output></span></div><input type="range" data-tief="job.smart.ssimu2" min="30" max="90" step="1" value="${j.smart.ssimu2}" style="--at:${(j.smart.ssimu2 - 30) / 60 * 100}%" aria-label="Zielqualität"></div>`
        : metricOf(j) === 'cvvdp' ? `<div class="row col uw-breit"><div class="lbl"><span>Zielqualität</span><span class="uw-guete"><b>${cvvdpWord(j.smart.cvvdp)}</b> CVVDP <output>${fmtNum(j.smart.cvvdp, 2)}</output></span></div><input type="range" data-tief="job.smart.cvvdp" min="9" max="9.9" step="0.05" value="${j.smart.cvvdp}" style="--at:${(j.smart.cvvdp - 9) / .9 * 100}%" aria-label="Zielqualität"></div>`
        : j.smart.target === 'vmaf' ? `<div class="row col uw-breit"><div class="lbl"><span>Zielqualität</span><span class="uw-guete"><b>${quality(j.smart.vmaf)}</b> VMAF <output>${fmtNum(j.smart.vmaf, j.smart.vmaf % 1 ? 1 : 0)}</output></span></div><input type="range" data-tief="job.smart.vmaf" min="80" max="99" step="0.5" value="${j.smart.vmaf}" style="--at:${(j.smart.vmaf - 80) / 19 * 100}%" aria-label="Zielqualität"></div>`
        : row('Ziel', '', `<span class="uw-fest">${j.smart.target === 'percent' ? `${j.smart.percent} % der Quelle` : `${fmtNum(j.smart.bitrate)} Mbit/s`}</span>`)}
        ${row('Format', '', formats('job.video.codec', j.video.codec))}
        ${!has('smart_scale') ? '' : row('Auflösung', '', depth('job.video.scale_h', [[0, 'Original'], [2160, '2160p (4K)'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], ...[0, 2160, 1440, 1080, 720].includes(j.video.scale_h) ? [] : [[j.video.scale_h, `${j.video.scale_h}p`]]], j.video.scale_h, 'Auflösung'))}</div>`;
    if (o.wie === 'groesse' && g) return `<div class="uw-felder">
        ${row('Fertig höchstens', 'das beste Bild, das hineinpasst', `<span class="unit"><input type="number" class="tiny" data-tief="gross.mb" value="${g.mb}" min="0.5" max="100000" step="any" aria-label="Größe in MB"><i>MB</i></span>`)}
        <div class="row"><span>Passend für</span><div class="uw-marken">${[...SizeRun.TARGETS].sort((a, b) => a.mb - b.mb).map(z => `<button class="btn small${z.mb === g.mb ? ' an' : ''}" data-mb="${z.mb}" title="${z.name}, ${z.mb} MB">${z.mb} MB</button>`).join('')}</div></div>
        ${row('Format', '', formats('gross.codec', g.codec))}
        ${row('Auflösung', '', depth('gross.seite', [[0, 'Automatik'], ...PAGES.map(x => [x, `${x}p`])], g.seite, 'Auflösung'))}
        ${row('Bildrate', '', depth('gross.fps', [[0, 'Automatik'], ...GUESSES.map(x => [x, `${x} fps`])], g.fps, 'Bildrate'))}</div>`;
    if (o.wie === 'profil') return `<div class="uw-felder">${row('Profil', '', profileChoice(o))}</div>${o.profil && !profileOf(o.profil) ? '<p class="hint">Dieses Profil gibt es nicht mehr. Bis du ein anderes wählst, gelten die normalen Einstellungen.</p>' : ''}`;
    return '';
  }
  /** Einen Weg wählen. Beim ersten Mal starten die Werte mit dem, was in „Verkleinern“ bzw. „Wunschgröße“ gerade eingestellt ist. */
  function takeMode(o, mode) {
    o.wie = mode;
    if (mode === 'smart') o.job ||= ownJob(pickJob(S));
    if (mode === 'groesse') o.gross ||= SizeControls.sanitize(clone(SizeControls.W));
  }
  /** Ein Feld in `job` oder `gross` setzen, z. B. „job.video.codec“. */
  function setDeep(o, k, v) {
    const parts = k.split('.'), last = parts.pop(), target = parts.reduce((x, t) => x[t], o);
    target[last] = typeof target[last] === 'number' ? +v : v;
  }

  function paintHead(o) {
    const n = $('#uw-kopf'), focused = n.contains(document.activeElement) ? document.activeElement.dataset : {};
    if (!o) return set(n, '');
    set(n, `<div class="uw-kopf"><div><h2 translate="no">${esc(nameOf(o.pfad))}</h2><p class="pfad-ende" translate="no" title="${esc(o.pfad)}">${esc(o.pfad)}</p></div>
        <button class="btn small" data-tu="pruefen" title="Nachsehen, was GPU2Pass in diesem Ordner schon verkleinert hat">Ordner prüfen</button><button class="btn small" data-tu="zeig">Ordner öffnen</button><button class="btn ghost small" data-tu="weg" title="Nicht mehr überwachen. Deine Videos bleiben, wo sie sind.">Entfernen</button>${toggle('an', o.an, 'Diesen Ordner überwachen')}</div>
      <div class="gr-reiter uw-blaetter" role="tablist">${TABS_RIGHT.map(([k, t]) => `<button role="tab" data-blatt="${k}" aria-selected="${tab === k}" tabindex="${tab === k ? 0 : -1}">${t}</button>`).join('')}</div>`);
    if (focused.blatt || focused.f) n.querySelector(focused.blatt ? `[data-blatt="${tab}"]` : '[data-f=an]')?.focus();
  }
  function showTab(k) { tab = k; m.querySelector('.uw-rechts').scrollTop = 0; paint(); }

  /** `still`: Das Feld zeigt den neuen Wert schon, nur merken. Neu gezeichnet ginge beim Weiterspringen mit Tab der Fokus verloren. */
  function paintFolders(still = false) {
    const o = current(), box = $('#uw-ordner'), focused = box.contains(document.activeElement) ? document.activeElement : null, target = focused?.dataset.f ? `[data-f="${focused.dataset.f}"]` : focused?.dataset.ziel ? `[data-ziel="${focused.dataset.ziel}"]` : focused?.dataset.wie !== undefined ? `[data-wie="${focused.dataset.wie}"]` : focused?.dataset.mb ? `[data-mb="${focused.dataset.mb}"]`
      : focused?.dataset.tief ? `[data-tief="${focused.dataset.tief}"]${focused.dataset.v ? `[data-v="${focused.dataset.v}"]` : ''}` : null;
    $('#uw-videos').hidden = !o || tab !== 'videos';
    $('#uw-buch').hidden = !o || tab !== 'protokoll';
    box.hidden = !!o && tab !== 'einstellungen';
    m.querySelector('.uw-rechts').classList.toggle('leer', !o);
    paintHead(o);
    if (!o) return set(box, `<div class="uw-start"><span class="uw-kreis"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h6l2 3h10v10H3zM12 12v4M10 14h4"/></svg></span><h2>Noch kein Ordner</h2>
      <p>Wähle den Ordner, in dem deine Aufnahmen landen, oder zieh ihn hierher. Neue Videos darin werden dann von selbst kleiner gemacht, solange GPU2Pass offen ist. Was schon darin liegt, bleibt, wie es ist.</p><button class="btn primary" data-tu="neu">Ordner wählen</button></div>`);
    const own = ['smart', 'groesse'].includes(o.wie), removes = ['korb', 'weg', 'loeschen'].includes(o.orig), danger = deletesOriginals(o);
    const html = `<div class="uw-karten${o.an ? '' : ' aus'}">
        <section class="uw-karte uw-wie"><header><h3>Wie</h3>${own ? '<button class="btn small" data-tu="alles">Alle Einstellungen …</button>' : ''}</header><div class="uw-wege" role="radiogroup" aria-label="Wie">${MODES.map(([v, t, k, p]) => `<button role="radio" data-wie="${v}" aria-checked="${o.wie === v}" class="${o.wie === v ? 'on' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${p}"/></svg><b>${t}</b><small>${k}</small></button>`).join('')}</div>${modeHtml(o)}</section>
      <div class="uw-spalte">
        <section class="uw-karte"><h3>Welche Videos</h3>
          ${row('Unterordner mitnehmen', '', toggle('unter', o.unter, 'Unterordner mitnehmen'))}
          ${o.unter ? row('Unterordner ausschließen', 'Videos darin werden nicht angerührt', '<button class="btn small" data-tu="ausser">Wählen</button>') + (o.ausser.length ? `<ul class="uw-ausser">${o.ausser.map(a => `<li><span translate="no" title="${esc(a)}">${esc(a)}</span><button class="icon mini" data-sperre="${esc(o.pfad)}" data-rel="${esc(a)}" data-an="1" title="Wieder überwachen und mitzählen" aria-label="Wieder einschließen: ${esc(a)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg></button></li>`).join('')}</ul>` : '') : ''}
          ${row('Mindestens so groß', '0 = egal', numberField('mb', o.mb, 'MB', 'Mindestens so groß', 1e6))}
          ${row('Mindestens so lang', '0 = egal', numberField('sek', o.sek, 's', 'Mindestens so lang', 86400))}
          ${row('Name enthält', 'mehrere mit Komma', textField('mit', o.mit, 'Name enthält'))}
          ${row('Name enthält nicht', 'mehrere mit Komma', textField('ohne', o.ohne, 'Name enthält nicht'))}</section></div>
      <div class="uw-spalte">
        <section class="uw-karte"><h3>Wann</h3>
          <div class="row"><span>Neue Videos</span><div class="seg tight" role="group" aria-label="Neue Videos">${[['sofort', 'Gleich verarbeiten'], ['liste', 'Nur in die Liste']].map(([v, t]) => `<button data-start="${v}" class="${o.start === v ? 'on' : ''}" aria-pressed="${o.start === v}">${t}</button>`).join('')}</div></div>
          ${row('Nach der Aufnahme warten', 'falls noch etwas dazukommt', numberField('warte', o.warte, 's', 'Nach der Aufnahme warten', 86400))}
          ${row('Verpasstes nachholen', 'was dazukam, als GPU2Pass zu war', toggle('nach', o.nach, 'Verpasstes nachholen'))}</section></div>
        <section class="uw-karte uw-ziel"><h3>Original und Ergebnis</h3>${danger ? warning(o) : ''}<div class="uw-felder">
          ${row('Original danach', o.orig === 'korb' && !o.ziel ? 'altes in den Papierkorb, neues bekommt seinen Namen' : o.orig === 'loeschen' && !o.ziel ? 'das Ergebnis bekommt seinen Namen' : '', choiceField('orig', [...own ? [] : [['', 'Wie eingestellt']], ['behalten', 'Behalten'], ['korb', o.ziel ? 'In den Papierkorb' : 'Ersetzen'], ['weg', 'Verschieben'], ['loeschen', 'Direkt löschen']], own && !o.orig ? 'behalten' : o.orig, 'Original danach'))}
          ${row('Zielordner', '', pathField('ziel', o.ziel, own ? 'Neben dem Original' : 'Wie eingestellt'))}
          ${o.orig === 'weg' ? row('Verschieben nach', o.weg ? '' : 'bis dahin bleibt es liegen', pathField('weg', o.weg, 'Noch kein Ordner')) : ''}
          ${removes ? row('Nur ab dieser Ersparnis', 'sonst bleibt das Original · 0 = immer', numberField('ab', o.ab, '%', 'Nur ab dieser Ersparnis', 99)) : ''}
          ${removes && o.wie !== 'groesse' ? row('Und nur ab dieser Qualität', 'VMAF bei Smart 2-Pass · 0 = egal', numberField('abVmaf', o.abVmaf, '', 'Und nur ab dieser Qualität', 99)) : ''}
          ${o.wie === 'groesse' ? '' : row('Ergebnis behalten', '', choiceField('behalte', [['', 'Wie eingestellt'], ['immer', 'Immer'], ['kleiner', 'Nur, wenn es kleiner ist'], ['ab', 'Nur ab einer Ersparnis']], o.behalte, 'Ergebnis behalten'))}
          ${o.wie !== 'groesse' && o.behalte === 'ab' ? row('Mindestens sparen', 'sonst wird das Ergebnis verworfen', numberField('behalteAb', o.behalteAb, '%', 'Mindestens sparen', 99)) : ''}
          ${['korb', 'loeschen'].includes(o.orig) && !o.ziel ? '' : row('Gibt es die Datei schon', '', choiceField('gibts', [['', 'Wie eingestellt'], ['rename', 'Durchnummerieren'], ['skip', 'Überspringen'], ['overwrite', 'Überschreiben'], ['error', 'Fehler melden']], o.gibts, 'Gibt es die Datei schon'))}</div></section></div>`;
    if (still && box.querySelector('.uw-karten')) { box.stand = html; box.querySelector('.uw-karten').classList.toggle('aus', !o.an); return; }
    set(box, html, paintFolders.next); // `neu`: die Auswahl steht noch auf „Direkt löschen“, obwohl jemand abgebrochen hat
    paintFolders.next = false;
    if (target && !focused.isConnected) box.querySelector(target)?.focus();
  }

  function time(t) {
    const d = new Date(t), dayOf = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), daysAgo = Math.round((dayOf(new Date()) - dayOf(d)) / 864e5), timeOfDay = d.toLocaleTimeString(Language.locale, { timeStyle: 'short' });
    return daysAgo === 0 ? `heute ${timeOfDay}` : daysAgo === 1 ? `gestern ${timeOfDay}` : d.toLocaleString(Language.locale, { dateStyle: 'short', timeStyle: 'short' });
  }
  function paintJournal() {
    const o = current();
    if (!o) return;
    const mine = journal.filter(b => b.o === o.pfad), l = mine.filter(b => !errorsOnly || b.w === 'fehler'), list = new Map(state.files.filter(f => f.wo).map(f => [f.path, f.status]));
    const what = b => b.w !== 'neu' ? WHAT[b.w] || '' : { running: 'läuft gerade', ready: 'in der Liste', queued: 'in der Liste', cancelled: 'abgebrochen' }[list.get(b.p)] || WHAT.neu;
    set($('#uw-buch'), `<header><h3>Protokoll</h3>${mine.length ? '<button class="btn ghost small" data-tu="buch-weg">Leeren</button>' : ''}<div class="seg tight" role="group" aria-label="Protokoll">${[[false, 'Alles'], [true, 'Nur Fehler']].map(([v, t]) => `<button data-nur="${v}" class="${errorsOnly === v ? 'on' : ''}" aria-pressed="${errorsOnly === v}">${t}</button>`).join('')}</div></header>
      ${l.slice(0, 100).map(b => `<button class="uw-zeile" data-b="${journal.indexOf(b)}" title="${b.z || b.p ? 'Im Explorer zeigen' : ''}"><b translate="no" title="${esc(b.n)}">${esc(b.n)}</b><span title="${esc(b.x)}">${esc(b.x)}</span><span>${time(b.t)}</span><span class="uw-was ${b.w}">${what(b)}</span></button>`).join('') || `<p class="uw-nichts">${errorsOnly ? 'Keine Fehler.' : 'Hier steht später, was gefunden und verarbeitet wurde.'}</p>`}`);
  }
  function paint() { paintList(); paintFolders(); paintJournal(); const o = current(); if (o && tab === 'videos') FolderVideos.show($('#uw-videos'), o); }

  // ───────── Bedienen ─────────
  /** Nach einer Änderung merken. `neu` = watch.rs muss davon wissen. */
  function savedAt(next = true) { if (next) watchSync(); settingsChanged('app.watch_dirs'); }
  function add(paths) {
    const before = all().length;
    S.app.watch_dirs = sanitize([...all(), ...paths.map(path => ({ pfad: path }))]);
    if (all().length === before) return toast('Dieser Ordner wird schon überwacht.');
    currentPath = all()[before].pfad;
    tab = 'einstellungen'; // ein neuer Ordner will erst eingerichtet werden
    S.app.watch_on = true;
    savedAt();
  }
  async function pick() { const l = [].concat(await T.dialog.open({ directory: true, multiple: true }) || []); if (l.length) add(l); }
  function removeEntries(o) {
    const i = all().indexOf(o);
    all().splice(i, 1);
    savedAt();
    toast('Wird nicht mehr überwacht.', false, { label: 'Rückgängig', fn: () => { if (knows(o.pfad)) return; all().splice(i, 0, o); currentPath = o.pfad; savedAt(); } });
  }
  async function showFile(b) {
    for (const p of [b.z, b.p]) if (p && await invoke('file_exists', { path: p })) return invoke('reveal', { path: p });
    toast('Die Datei liegt nicht mehr dort.');
  }
  m.addEventListener('change', ev => {
    const n = ev.target, f = n.dataset.f, o = current();
    if (n.id === 'uw-an') { S.app.watch_on = n.checked; return savedAt(); }
    if (n.dataset.tief && o) {
      if (n.type === 'number') n.value = clamp(+n.value || +n.min, +n.min, +n.max);
      setDeep(o, n.dataset.tief, n.value);
      if (n.type === 'number') { paintFolders(true); for (const b of m.querySelectorAll('[data-mb]')) b.classList.toggle('an', +b.dataset.mb === o.gross.mb); }
      return savedAt(false);
    }
    if (!f || !o) return;
    if (f === 'orig' && n.value === 'loeschen') return askDelete(o);
    o[f] = n.type === 'checkbox' ? n.checked : n.type === 'number' ? Math.round(clamp(+n.value || 0, 0, +n.max) * 10) / 10 : n.type === 'text' ? n.value.trim() : n.value;
    if (f === 'warte') o[f] = Math.round(o[f]);
    if (['number', 'text'].includes(n.type)) n.value = o[f];
    if (n.tagName === 'INPUT') paintFolders(true);
    savedAt(['an', 'unter', 'warte', 'nach'].includes(f));
  });
  // Regler: beim Ziehen nur die Anzeige, gemerkt wird beim Loslassen
  m.addEventListener('input', ev => {
    const n = ev.target;
    if (n.type !== 'range') return;
    n.style.setProperty('--at', `${(n.value - n.min) / (n.max - n.min) * 100}%`);
    const skipped = n.closest('.row').querySelector('.uw-guete');
    const cv = n.dataset.tief.endsWith('cvvdp');
    skipped.querySelector('b').textContent = n.dataset.tief.endsWith('ssimu2') ? '' : cv ? cvvdpWord(+n.value) : quality(+n.value);
    skipped.querySelector('output').textContent = fmtNum(+n.value, cv ? 2 : n.value % 1 ? 1 : 0);
  });
  m.addEventListener('keydown', ev => { // Pfeiltasten wechseln zwischen den Reitern und den vier Wegen
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key], l = [...m.querySelectorAll(ev.target.dataset.blatt ? '[data-blatt]' : '[data-wie]')], i = l.indexOf(ev.target);
    if (!by || i < 0) return;
    ev.preventDefault();
    const z = l[(i + by + l.length) % l.length];
    z.focus();
    z.click();
  });
  m.addEventListener('click', async ev => {
    const b = ev.target.closest('button'), o = current(), act = b?.dataset.tu, target = b?.dataset.ziel;
    if (!b) return;
    const n = b.dataset.norm;
    if (n === 'ordner') return pick();
    if (n === 'mehr') { const r = b.getBoundingClientRect(), l = all(); return menu(r.left, r.bottom + 4, [{ label: 'Alle Ordner prüfen', off: !l.length, fn: () => FolderCheck.open(l) }, { label: 'Aktualisieren (F5)', off: !l.length, fn: () => FolderVideos.stale() }, '-', { label: 'Alle einklappen', off: !openBranches.size, fn: () => { openBranches.clear(); store(KEY_EXPANDED, []); paintList(); } }, '-', { label: S.app.watch_on ? 'Alle anhalten' : 'Alle überwachen', off: !l.length, fn: () => $('#uw-an').click() }], !byMouse); }
    if (b.dataset.astmenue) { const r = b.getBoundingClientRect(); return branchMenu(b.closest('[data-ast]'), r.left, r.bottom + 4, !byMouse); }
    if (b.matches('.q-falt') && !b.matches('.fest') && ev.target.closest?.('svg') === b.firstElementChild) return toggleFold(b.dataset.o || b.dataset.zweig, b.dataset.z || '');
    if (b.dataset.sperre) { const x = all().find(y => y.pfad === b.dataset.sperre); if (x) exclude(x, b.dataset.rel, !!b.dataset.an); return; }
    if (b.dataset.zweig) { const next = current()?.pfad !== b.dataset.zweig || tab !== 'videos'; currentPath = b.dataset.zweig; tab = 'videos'; m.querySelector('.uw-rechts').scrollTop = 0; if (next) paint(); FolderVideos.showBranch(b.dataset.z); return paintList(); }
    if (b.dataset.o) { currentPath = b.dataset.o; FolderVideos.showBranch(''); errorsOnly = false; m.querySelector('.uw-rechts').scrollTop = 0; return paint(); }
    if (b.dataset.blatt) return showTab(b.dataset.blatt);
    if (b.dataset.nur) { errorsOnly = b.dataset.nur === 'true'; return paintJournal(); }
    if (b.dataset.b) return showFile(journal[b.dataset.b]);
    if (act === 'neu') return pick();
    if (act === 'alle-pruefen') return FolderCheck.open(all());
    if (!o) return;
    if (b.dataset.wie !== undefined) {
      const next = b.dataset.wie === 'groesse' && o.wie !== 'groesse' && o.orig === 'loeschen'; // dort wird die Qualität nicht geprüft, das war beim Einschalten noch anders
      takeMode(o, b.dataset.wie);
      if (next) { o.orig = 'korb'; savedAt(false); return askDelete(current()); }
      return savedAt(false);
    }
    if (act === 'korb') { o.orig = 'korb'; savedAt(false); return toast('Originale kommen ab jetzt in den Papierkorb.'); }
    if (act === 'pruefen') return FolderCheck.open([o]);
    if (b.dataset.mb) { o.gross.mb = +b.dataset.mb; return savedAt(false); }
    if (b.dataset.tief) { setDeep(o, b.dataset.tief, b.dataset.v); return savedAt(false); }
    if (act === 'alles') return o.wie === 'smart' ? openSmart(o) : openTargetSize(o);
    if (b.dataset.start) { o.start = b.dataset.start; savedAt(false); m.querySelector(`[data-start="${o.start}"]`)?.focus(); }
    if (act === 'weg') removeEntries(o);
    if (act === 'zeig') invoke('open_file', { path: o.pfad });
    if (act === 'ausser') pickOut(o);
    if (act === 'waehle') { const z = await T.dialog.open({ directory: true }), x = current(); if (z && x?.pfad === o.pfad) { x[target] = z; savedAt(false); } }
    if (act === 'leere') { o[target] = ''; savedAt(false); m.querySelector(`[data-ziel="${target}"]`)?.focus(); }
    if (act === 'buch-weg') { journal = journal.filter(x => x.o !== o.pfad); store(KEY, journal); paint(); }
  });

  /** Unterordner zeigen oder verstecken. Gelesen wird nur der Ordner, den man gerade sieht. */
  function toggleFold(path, z, wanted = null) {
    const x = all().find(y => y.pfad === path), k = x && branch(x, z);
    if (!x || wanted !== null && openBranches.has(k) === wanted) return;
    if (openBranches.has(k)) openBranches.delete(k); else openBranches.add(k);
    store(KEY_EXPANDED, [...openBranches].slice(-200));
    if (openBranches.has(k) && !FolderVideos.subfolders(x)) { currentPath = x.pfad; tab = 'videos'; FolderVideos.showBranch(''); return paint(); }
    paintList();
  }
  /** Menü eines überwachten Ordners oder Unterordners: dieselbe Reihenfolge wie überall (norm.js). */
  function branchMenu(n, x, y, viaKey) {
    const o = all().find(y => y.pfad === n?.dataset.ast), rel = n?.dataset.rel || '', root = !rel, z = n?.dataset.z || '';
    if (!o) return;
    const path = root ? o.pfad : `${o.pfad.replace(/[\\/]+$/, '')}\\${rel}`;
    if (n.dataset.aus) return menu(x, y, [{ label: 'Wieder einschließen', fn: () => exclude(o, rel, true) }, { label: 'Im Explorer öffnen', fn: () => invoke('open_file', { path: path }).catch(e => toast(e, true)) }], viaKey);
    const l = (FolderVideos.folder.get(o.pfad)?.l || []).filter(v => FolderVideos.inBranch(v, z, o.pfad)), pendingOnes = l.filter(v => v.art === 'offen' && v.g), files = l.filter(v => !v.fehler).map(v => ({ path: v.p, info: { ...v.i, name: basename(v.p), size: v.g } }));
    menu(x, y, ListKit.folderEntries({ path, name: nameOf(path), files }, { x, y, viaKey, refresh: () => FolderVideos.stale(o.pfad), foldEntries: [{ label: 'Alle einklappen', off: !openBranches.size, fn: () => { openBranches.clear(); store(KEY_EXPANDED, []); paintList(); } }],
      first: [{ label: `Offene verarbeiten${pendingOnes.length ? ` (${fmtNum(pendingOnes.length, 0)})` : ''}`, off: !pendingOnes.length || state.running, fn: () => { currentPath = o.pfad; tab = 'videos'; paint(); FolderVideos.showBranch(z); FolderVideos.process(pendingOnes, true); } }, { label: 'Ordner prüfen', fn: () => FolderCheck.open([o]) }],
      middle: root ? [{ label: o.an ? 'Diesen Ordner anhalten' : 'Diesen Ordner wieder überwachen', fn: () => { o.an = !o.an; savedAt(); } }] : [{ label: 'Ausschließen', fn: () => exclude(o, rel, false) }],
      remove: root ? { label: 'Nicht mehr überwachen', fn: () => removeEntries(o) } : null }), viaKey);
  }
  m.addEventListener('contextmenu', ev => {
    const n = ev.target.closest('[data-ast]');
    if (!n) return;
    ev.preventDefault();
    const r = n.getBoundingClientRect(), viaKey = ev.button !== 2;
    branchMenu(n, viaKey ? r.left + 20 : ev.clientX, viaKey ? r.top + 20 : ev.clientY, viaKey);
  });
  $('#uw-liste').addEventListener('keydown', ev => { // Tasten auf einer Ordnerzeile, wie in jeder Liste
    const b = ev.target.closest('.q-falt'), n = b?.closest('[data-ast]'), rows = [...m.querySelectorAll('#uw-liste .q-falt')], i = rows.indexOf(b), o = n && all().find(y => y.pfad === n.dataset.ast);
    if (!o || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    const rel = n.dataset.rel, fn = { ArrowDown: () => rows[i + 1]?.focus(), ArrowUp: () => rows[i - 1]?.focus(), Home: () => rows[0].focus(), End: () => rows.at(-1).focus(), ArrowRight: () => toggleFold(o.pfad, n.dataset.z || '', true), ArrowLeft: () => toggleFold(o.pfad, n.dataset.z || '', false),
      F2: () => Files.renameFolder({ pfad: rel ? `${o.pfad}\\${rel}` : o.pfad }), Delete: () => rel ? exclude(o, rel, false) : removeEntries(o) }[ev.key];
    if (!fn) return;
    ev.preventDefault(); ev.stopPropagation();
    fn();
  });

  // ───────── Endgültig löschen: erst nach dieser Warnung ─────────
  const dl = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-uw-weg' });
  dl.setAttribute('aria-labelledby', 'uw-weg-titel');
  dl.setAttribute('role', 'alertdialog');
  document.body.append(dl);
  dl.addEventListener('close', () => { if (dl.innerHTML) { dl.innerHTML = ''; paintFolders.next = true; paintFolders(); } });
  function askDelete({ pfad: path }) {
    const o = all().find(x => x.pfad === path);
    dl.innerHTML = `<h2 id="uw-weg-titel">Originale endgültig löschen?</h2>
      <div class="uw-warn">${WARN_ICON}<div><b>Kein Papierkorb, kein Rückgängig.</b><p>Neue Videos aus „<span translate="no">${esc(nameOf(o.pfad))}</span>“ werden von selbst verkleinert. Danach ist das Original sofort und für immer weg.</p></div></div>
      <ul><li>GPU2Pass fragt vor dem Löschen nicht noch einmal, auch nicht bei Videos, die es nachholt.</li>
        <li>Ist eine Einstellung falsch, zum Beispiel die Qualität zu niedrig, merkst du es erst, wenn die Originale schon weg sind.</li>
        ${o.wie === 'groesse' ? '<li>Bei der Wunschgröße prüft GPU2Pass nicht, wie gut das Ergebnis aussieht. Lange Videos können matschig werden.</li>' : ''}
        <li>Gelöscht wird erst, wenn das Ergebnis vollständig ist und deine Grenzen für Ersparnis und Qualität erreicht. Sonst bleibt das Original.</li></ul>
      <p class="uw-rat">Tipp: Lass den Ordner erst ein paar Tage mit „Papierkorb“ laufen und sieh dir die Ergebnisse an.</p>
      <label class="uw-haken"><input type="checkbox"><span>Ich habe verstanden, dass die Originale dann für immer weg sind.</span></label>
      <div class="dlg-foot"><button class="btn" data-weg="korb">Lieber Papierkorb</button><button class="btn primary stop" data-weg="ja" disabled>Direkt löschen einschalten</button></div>`;
    dl.querySelector('input').onchange = ev => { dl.querySelector('[data-weg=ja]').disabled = !ev.target.checked; };
    dl.onclick = ev => {
      const b = ev.target.closest('[data-weg]'), x = all().find(y => y.pfad === path);
      if (!b || !x) return;
      x.orig = b.dataset.weg === 'ja' && dl.querySelector('input').checked ? 'loeschen' : 'korb';
      dl.close();
      savedAt(false);
    };
    dl.showModal();
    dl.querySelector('[data-weg=korb]').focus();
  }

  // ───────── Alle Einstellungen: das Formular von „Verkleinern“ bzw. die Regler von „Wunschgröße“, nur für diesen Ordner ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-uw' });
  d.setAttribute('aria-labelledby', 'uw-dlg-titel');
  document.body.append(d);
  const head = (what, o) => `<div class="dlg-head"><h2 id="uw-dlg-titel">${what} · <span translate="no">${esc(nameOf(o.pfad))}</span></h2><button class="btn small" data-zu>Fertig</button></div>`;
  let onClose = null;
  d.addEventListener('close', () => { onClose?.(); onClose = null; d.innerHTML = ''; });
  d.addEventListener('click', ev => { if (ev.target.closest('[data-zu]')) d.close(); });
  function openSmart({ pfad: path }) {
    const o = all().find(x => x.pfad === path), n = $('#settings'), after = n.nextSibling, parent = n.parentNode, profile = state.profile;
    if (!o?.job || $('dialog[open]')) return;
    d.innerHTML = `${head('Smart 2-Pass', o)}<div class="uw-platz"></div>`;
    editedJob = o.job;
    n.classList.add('im-ordner');
    d.querySelector('.uw-platz').append(n);
    if ($('#set-search').value) { $('#set-search').value = ''; searchSettings(); }
    showSection('auftrag');
    render();
    onClose = () => {
      const x = all().find(y => y.pfad === path);
      if (x) x.job = ownJob(editedJob);
      editedJob = null;
      n.classList.remove('im-ordner');
      parent.insertBefore(n, after);
      state.profile = profile;
      savedAt(false);
    };
    d.showModal();
  }
  const TABS = [['encoder', 'Encoder'], ['bild', 'Bild'], ['ton', 'Ton'], ['datei', 'Ausgabe']];
  function openTargetSize({ pfad: path }) {
    const o = all().find(x => x.pfad === path);
    if (!o?.gross || $('dialog[open]')) return;
    const R = SizeControls.forFolder(o.gross);
    let tab = 'encoder';
    d.innerHTML = `${head('Wunschgröße', o)}<div class="gr-reiter" role="tablist">${TABS.map(([id, t]) => `<button role="tab" data-reiter="${id}">${t}</button>`).join('')}</div><div class="uw-platz uw-regler" data-kontext="groesse"></div>`;
    const n = d.querySelector('.uw-regler'), show = (next = false) => {
      for (const b of d.querySelectorAll('[data-reiter]')) { const on = b.dataset.reiter === tab; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; b.classList.toggle('eigen', R.isOwn(b.dataset.reiter)); }
      if (next) { n.innerHTML = `${R.html(tab)}<button type="button" class="btn ghost small" data-vorgabe>Alles auf Automatik</button>`; n.scrollTop = 0; }
      R.fillForm(n);
      n.querySelector('[data-vorgabe]').hidden = !R.isOwn(tab);
    };
    d.querySelector('.gr-reiter').onclick = ev => { const b = ev.target.closest('button'); if (b) { tab = b.dataset.reiter; show(true); } };
    d.querySelector('.gr-reiter').onkeydown = ev => { const by = { ArrowRight: 1, ArrowLeft: -1 }[ev.key]; if (!by) return; ev.preventDefault(); tab = TABS[(TABS.findIndex(x => x[0] === tab) + by + TABS.length) % TABS.length][0]; show(true); d.querySelector(`[data-reiter=${tab}]`).focus(); };
    n.addEventListener('input', ev => { if (R.onInput(ev)) show(); });
    n.addEventListener('click', ev => {
      const c = ev.target.closest('[data-seg-w] button');
      if (c) { R.W.codec = c.dataset.v; show(); }
      if (ev.target.closest('[data-vorgabe]')) { R.reset(tab); show(true); }
    });
    show(true);
    onClose = () => { const x = all().find(y => y.pfad === path); if (x) x.gross = SizeControls.sanitize(R.W); savedAt(false); };
    d.showModal();
  }

  addArea({
    id: 'ueberwachen', name: 'Überwachen',
    show() { FolderVideos.stale(); paint(); clearInterval(timer); timer = setInterval(() => { paintList(); if (tab === 'protokoll') paintJournal(); if (tab === 'videos') { FolderVideos.paint(); FolderVideos.paintFresh(); } }, 2000); },
    leave() { clearInterval(timer); },
    async drop(paths) { const l = await callModule('mediathek', 'nur_ordner', { pfade: paths }); if (l.length) add(l); else toast('Hier geht ein Ordner hinein.', true); },
  });
  function open(path = '') { if (path) currentPath = path; showArea('ueberwachen'); if (path) paint(); }

  /** Läuft bei jedem Zeichnen der Einstellungen mit. */
  const draw = () => { if (isOpen()) paint(); };
  listen('watch-weg', l => { removes = new Set(l.map(pathKey)); FolderVideos.stale(); if (isOpen()) paintList(); });
  window.addEventListener('profile-renamed', ev => { all().forEach(o => { if (o.profil === ev.detail.old) o.profil = ev.detail.next; }); saveSettings(); });
  loadDirs();
  Palette.source(() => [{ group: 'Warteschlange', text: 'Überwachte Ordner …', hints: 'automatisch neue Videos Profil Ziel Protokoll', fn: () => open() },
    ...all().map(o => ({ group: 'Überwachen', text: nameOf(o.pfad), hints: `Ordner überwachen ${o.pfad}`, fn: () => open(o.pfad) }))]);
  return { paintList: () => { if (isOpen()) paintList(); }, loadDirs, ownJob: job, ownerFor, inExcluded: excluded, isExcluded: locked, knows, matches, apply, nameOf, originalTarget, jot, jobDone: done, paintSettings: draw, setAside, onReplaced: replaced };
})();
