// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Mediathek: Übersicht aller Videos in den gewählten Ordnern. Gegenstück in Rust: src/mediathek.rs.
// Aufbau: Daten · Suche und Filter · virtuelle Liste · Bilder · Auswahl · Randspalten · Abspieler · Seiten · Dateiaktionen · Bereich
// Eine Datei heißt hier `e` (siehe Eintrag in bestand.rs), dazu kommen beim Aufnehmen name, ordner, t (Aufnahmezeit), d (Länge), b/h (Bildmaße), spiel.
'use strict';
// Nachbildung für die Browser-Vorschau; index.html?videos=5000 macht so viele Einträge
if (window.__mock) {
  const n = +new URLSearchParams(location.search).get('videos') || 60, spiele = ['Fortnite', 'Rocket League', 'Forza Horizon', 'Urlaub'], hoehen = [720, 1080, 1440, 2160], codecs = ['h264', 'hevc', 'av1'];
  const farbe = (h, k) => 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="hsl(${h},38%,30%)"/><circle cx="${40 + k * 26}" cy="100" r="34" fill="hsl(${h + 40},60%,60%)"/></svg>`);
  const alle = Array.from({ length: n }, (_, i) => {
    const s = spiele[i % 4], t = new Date(2026, 11, 20, 18, 12, 34) - i * 1.7e7 * (60 / Math.min(60, n) + 1), h = hoehen[i * 7 % 4], d = 30 + i * 137 % 2400, tag = new Date(t).toLocaleString('sv-SE').replace(/:/g, '-'), g2p = i % 9 === 8;
    return { p: `D:\\Clips\\${s}\\${s} ${tag}${g2p ? '.g2p.mkv' : '.mp4'}`, s: i === 5 ? 0 : Math.round(d * (2 + i % 7) * 1e6), m: t, e: t, z: t, k: (i % 23 === 22 ? i - 1 : i).toString(16).padStart(16, '0'), a: '', ...(i === 5 ? { f: 'leer' } : i === 11 ? { f: 'moov atom not found' } : { i: { duration: d, width: Math.round(h * 16 / 9), height: h, fps: [30, 60, 120][i % 3], codec: codecs[i % 3], bitrate: (2 + i % 7) * 8e6, hdr: i % 10 === 3 ? 'hdr10' : '', rotation: 0, signatur: i % 18 === 8 || i === 0 ? { version: '5.5.0', datum: '2026-12-20', art: 'shrink', format: 'av1', ziel: 93, vmaf: 94.12, vorher: Math.round(d * (2 + i % 7) * 2.7e6), stand: i % 36 === 8 ? 'geaendert' : 'echt', echt: i % 36 !== 8 } : null, audio: [{ codec: 'aac', channels: 2, bitrate: 160000 }] } }) };
  });
  let merk = { ordner: ['D:\\Clips'], e: { [alle[2].k]: { s: 4, f: true, w: ['Highlight'], n: 'Letzte Runde' }, [alle[3].k]: { o: 40, g: Date.now() - 1e7 } }, sammlungen: [{ id: 's1', name: 'Best of', l: [alle[2].k] }] };
  if (new URLSearchParams(location.search).has('ohneordner')) merk = {};
  const geh = (befehl, a) => a.paare.map(p => ({ ...p, fehler: '', gleich: p.von === p.nach, dazu: [] }));
  __mock.module.mediathek = {
    merk: () => structuredClone(merk), merke: a => { for (const [k, v] of Object.entries(a.teile)) if (k === 'e') Object.assign(merk.e ||= {}, v); else merk[k] = v; __mock.merk = merk; }, laden: () => ({ eintraege: structuredClone(alle), laeuft: false }),
    einlesen: () => { setTimeout(() => __mock.emit('mediathek-lauf', { phase: 'lesen', fertig: n / 2, gesamt: n, gefunden: n }), 200); setTimeout(() => __mock.emit('mediathek-lauf', { phase: 'fertig', gefunden: n, neu: 0, fehlend: [] }), 900); }, stopp: () => {}, bild: a => farbe(parseInt(a.k, 16) * 47 % 360, 3), streifen: a => Array.from({ length: 10 }, (_, i) => farbe(parseInt(a.k, 16) * 47 % 360, i)),
    platz: a => a.pfade.map(p => ({ pfad: p, da: true, frei: 1.1e11, gesamt: 1.9e12 })), pruefe: a => ({ paare: geh('pruefe', a), voll: null }), ausfuehren: a => ({ id: '1', ok: a.paare, fehler: [], abgebrochen: false }), papierkorb: a => ({ id: '2', ok: a.pfade, fehler: [] }),
    schritte: () => [{ id: '1', t: Date.now(), art: 'verschieben', titel: 'Umbenennen', anzahl: 3, erste: alle[0].p }], rueckgaengig: () => ({ art: 'verschieben', ok: [], fehler: [] }), abbrechen: () => {}, bilder_stand: () => ({ anzahl: 812, bytes: 2.1e7, grenze: 300 * 1048576 }), bilder_leeren: () => ({}), bilder_grenze: () => {}, nur_ordner: a => a.pfade.filter(p => !/\.\w+$/.test(p)),
  };
}
const Mediathek = (groesse0 => {
  const ruf = (befehl, a = {}) => modul('mediathek', befehl, a), haupt = $('#ansicht-mediathek'), t = x => Sprache.t(x);
  const TB = 1099511627776, fmtBytes = n => n >= TB ? `${de(n / TB, 2)} TB` : groesse0(n); // ganze Sammlungen gehen in die Terabyte
  const nVideos = n => `${de(n, 0)} ${n === 1 ? 'Video' : 'Videos'}`;
  const FORMAT = { av1: 'AV1', hevc: 'HEVC', h264: 'H.264', vp9: 'VP9', vp8: 'VP8', mpeg4: 'MPEG-4', mpeg2video: 'MPEG-2', mpeg1video: 'MPEG-1', prores: 'ProRes', mjpeg: 'MJPEG', wmv3: 'WMV', vc1: 'VC-1', dnxhd: 'DNxHD' };
  const wort = c => FORMAT[c] || String(c || '').toUpperCase();
  const SVG = {
    wechsel: 'M19 8a7.5 7.5 0 0 0-13.6 1.6M5 4.5v5h5M5 16a7.5 7.5 0 0 0 13.6-1.6M19 19.5v-5h-5',
    stern: 'M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z', herz: 'M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.8C19.5 15.4 12 20 12 20z',
    raster: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z', liste: 'M4 6h16M4 12h16M4 18h16', filter: 'M4 5h16l-6 7.5V19l-4-2v-4.5z', mehr: 'M5 12h.01M12 12h.01M19 12h.01', plus: 'M12 5v14M5 12h14', angaben: 'M4 5h16v14H4zM14 5v14',
    auf: 'M4 7h3M4 12h6M4 17h9M18 19V5M15 8l3-3 3 3', ab: 'M4 7h9M4 12h6M4 17h3M18 5v14M15 16l3 3 3-3', suche: 'M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l5 5', weg: 'M7 7l10 10M17 7L7 17', klein: 'M8 9h8v6H8z', gross: 'M4 6h16v12H4z', spiel: 'M8 5l11 7-11 7z', pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z', vor: 'M6 5l9 7-9 7zM17 5v14', rueck: 'M18 5l-9 7 9 7zM7 5v14', voll: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', zeit: 'M5 6h14v13H5zM5 10h14M9 4v4M15 4v4', uhr: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2', platz: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 4v8h8', wuerfel: 'M5 5h14v14H5zM9 9h.01M15 9h.01M12 12h.01M9 15h.01M15 15h.01', misch: 'M4 7h3.5l9 10H20M4 17h3.5l2.4-2.7M13.9 9.9L16.5 7H20M17.5 4.5L20 7l-2.5 2.5M17.5 14.5L20 17l-2.5 2.5', kalender: 'M5 6h14v13H5zM5 10h14M9 4v4M15 4v4M12 12.3l.9 1.7 1.9.3-1.4 1.3.3 1.9-1.7-.9-1.7.9.3-1.9-1.4-1.3 1.9-.3z', doppelt: 'M4 4h11v11H4zM9 15v5h11V9h-5', kaputt: 'M12 4.5L21 19H3zM12 10v4M12 16.5v.1', saeulen: 'M5 20v-7M12 20V5M19 20v-10', ordner: 'M3 6h6l2 2h10v11H3z',
    ton: 'M4 9.5h4L13 5v14l-5-4.5H4zM16 9a4 4 0 0 1 0 6', stumm: 'M4 9.5h4L13 5v14l-5-4.5H4zM16.5 9.5l4 5M20.5 9.5l-4 5' };
  const svg = (n, voll = false) => `<svg viewBox="0 0 24 24" aria-hidden="true"${voll ? '' : ' class="linie"'}><path d="${SVG[n]}"/></svg>`;

  // ───────── Daten ─────────
  const M = { stand: 0, da: new Map(), merk: { e: {}, ordner: [], sammlungen: [], suchen: [], wahl: {} }, geladen: false, laufend: null, zuletztGelesen: 0, fehlend: [],
    seite: 'alle', q: '', F: {}, sort: 'aufnahme', ab: true, art: 'raster', gross: 210, filterAuf: false, rechts: true, zu: [], mehr: false, monat: '', horcher: new Set(), /* wollen wissen, wenn sich etwas ändert (mediathek.wahl.js) */ liste: [], zeilen: [], gewaehlt: new Set(), anker: null, fokus: null, bilder: new Map() };
  const LEER = Object.freeze({}), echt = k => /^[0-9a-f]{16}$/.test(k || '');
  const id = e => echt(e.k) ? e.k : `p:${e.key}`;
  /** Was der Nutzer zu dieser Datei notiert hat. Wurde sie verkleinert und ersetzt, gilt weiter, was vorher notiert war. */
  function merkVon(e) { const m = M.merk.e; return m[id(e)] || e.v?.map(k => m[k]).find(Boolean) || LEER; }
  // s Sterne · f Favorit · w Schlagworte · n Notiz · g zuletzt gesehen (ms) · o Stelle (s) · x zu Ende gesehen
  function setzeMerk(l, neu, leise = false) {
    const teile = {};
    for (const e of l) {
      const m = { ...merkVon(e), ...(typeof neu === 'function' ? neu(merkVon(e)) : neu) };
      for (const k in m) if (!m[k] || Array.isArray(m[k]) && !m[k].length) delete m[k];
      teile[id(e)] = Object.keys(m).length ? M.merk.e[id(e)] = m : (delete M.merk.e[id(e)], null);
    }
    schreibe({ e: teile });
    if (!leise) neuRechnen();
  }
  const schreibe = teile => ruf('merke', { teile }).catch(x => toast(x, true));
  function setzeTeil(k, v) { M.merk[k] = v; schreibe({ [k]: v }); }
  const merkeWahl = () => { M.merk.wahl = { sort: M.sort, ab: M.ab, art: M.art, gross: M.gross, rechts: M.rechts, zu: M.zu, mehr: M.mehr, laut: M.merk.wahl?.laut, mb: M.merk.wahl?.mb, auto: M.merk.wahl?.auto, tagAus: M.merk.wahl?.tagAus, tagWeg: M.merk.wahl?.tagWeg }; clearTimeout(merkeWahl.uhr); merkeWahl.uhr = setTimeout(() => schreibe({ wahl: M.merk.wahl }), 500); };

  const DATUM = /(?:19|20)\d\d([-._ ]?)(?:0[1-9]|1[0-2])\1(?:0[1-9]|[12]\d|3[01])(?!\d)/, KEIN_SPIEL = /^(vid|img|pxl|mov|video|videos|clip|clips|aufnahme|aufnahmen|recording|recordings|replay|replays|screen ?recording|bildschirmaufnahme|capture|captures|desktop|downloads?|\d*)$/i;
  /** Das Spiel steht bei Aufnahmeprogrammen vor dem Datum im Namen oder ist der Ordner. Leer, wenn beides nichts hergibt. */
  function spielVon(name, ordner, wurzeln) {
    const i = name.search(DATUM), vorn = i > 0 ? name.slice(0, i).replace(/[\s._-]+$/, '').replace(/[\s._-]+(ingame)?replay$/i, '').trim() : ''; // „Fortnite_replay_2024.07.29“: so hießen Aufnahmen von NVIDIA früher
    if (vorn && !KEIN_SPIEL.test(vorn)) return vorn;
    const o = basename(ordner);
    return wurzeln.has(pathKey(ordner)) || KEIN_SPIEL.test(o) || DATUM.test(o) || /:$/.test(o) ? '' : o;
  }
  /** Den 30. Februar macht Date.parse still zum 2. März. Solche Namen sagen nichts über die Aufnahme, dann gilt das Datum von Windows. */
  function datumVon(a) {
    const t = Date.parse(a);
    return /^\d{4}-\d\d-\d\dT[\d:.]+$/.test(a || '') && new Date(t).getDate() !== +a.slice(8, 10) ? 0 : t;
  }
  function nimmAuf(roh, wurzeln = wurzelSatz()) { const e = ergaenze(roh, wurzeln); M.stand++; M.da.set(e.key, e); return e; }
  function ergaenze(e, wurzeln = wurzelSatz()) {
    const i = e.i;
    e.key = pathKey(e.p); e.name = basename(e.p); e.ordner = dirname(e.p); e.okey = pathKey(e.ordner);
    e.t = datumVon(e.a) || e.e || e.m;
    e.d = i?.duration || 0;
    [e.b, e.h] = i ? i.rotation % 180 ? [i.height, i.width] : [i.width, i.height] : [0, 0];
    e.spiel = spielVon(stem(e.p), e.ordner, wurzeln);
    e.such = glatt(`${e.name} ${e.ordner} ${wort(i?.codec)}`);
    e.fuer = null;
    return e;
  }
  const wurzelSatz = () => new Set(M.merk.ordner.map(pathKey));
  const inOrdner = (e, o) => { const k = pathKey(o).replace(/\\$/, ''); return e.okey === k || e.okey.startsWith(`${k}\\`); };
  const alle = () => [...M.da.values()];
  const lesbar = e => !e.f && !!e.i;
  const fehlt = e => M.fehlend.some(o => inOrdner(e, o)); // das Laufwerk ist gerade nicht da

  /** Auch wer gleichzeitig fragt (Bereich öffnen und Strg+K), wartet auf denselben Lauf. */
  const lade = () => M.geladen ? Promise.resolve() : lade.lauf ||= ladeJetzt().finally(() => { lade.lauf = null; });
  async function ladeJetzt() {
    try {
      const m = await ruf('merk');
      M.merk = { ...M.merk, ...m, e: isObj(m.e) ? m.e : {} };
      for (const k of ['ordner', 'sammlungen', 'suchen']) if (!Array.isArray(M.merk[k])) M.merk[k] = [];
      const w = isObj(M.merk.wahl) ? M.merk.wahl : {};
      if (SORT[w.sort]) M.sort = w.sort;
      if (typeof w.ab === 'boolean') M.ab = w.ab;
      if (['raster', 'liste'].includes(w.art)) M.art = w.art;
      if (w.gross > 0) M.gross = clamp(w.gross, 130, 420);
      if (typeof w.rechts === 'boolean') M.rechts = w.rechts;
      if (Array.isArray(w.zu)) M.zu = w.zu;
      M.mehr = !!w.mehr;
      if (w.mb > 0) ruf('bilder_grenze', { mb: w.mb }).catch(() => {});
      await holeBestand();
      M.geladen = true;
    } catch (x) { toast(x, true); log('Mediathek', String(x)); }
  }
  async function holeBestand() {
    M.da.clear();
    if (!M.merk.ordner.length) return;
    const r = await ruf('laden', { ordner: M.merk.ordner }), w = wurzelSatz();
    for (const e of r.eintraege) nimmAuf(e, w);
    M.stand++;
  }
  async function einlesen(allesNeu = false) {
    if (!M.merk.ordner.length || M.laufend) return;
    if (!state.tools) { if (!einlesen.uhr) einlesen.uhr = setTimeout(() => { einlesen.uhr = 0; einlesen(allesNeu); }, 500); return; } // ffmpeg wird beim Start noch gesucht
    M.laufend = { phase: 'suchen', fertig: 0, gesamt: 0 };
    maleLauf();
    try { await ruf('einlesen', { ordner: M.merk.ordner, alles: allesNeu }); } catch (x) { M.laufend = null; maleLauf(); toast(x, true); }
  }
  listen('mediathek-lauf', l => {
    if (l.phase !== 'fertig') { M.laufend = l; return maleLauf(); }
    const nochmal = M.nochmal;
    M.laufend = M.nochmal = null;
    M.zuletztGelesen = Date.now();
    M.fehlend = l.fehlend || [];
    if (l.fehler) toast(l.fehler, true);
    if (l.gesperrt) log('Mediathek', `${l.gesperrt} Ordner ließen sich nicht lesen.`);
    maleLauf();
    neuRechnen();
    if (nochmal) einlesen();
  });
  listen('mediathek-neu', x => {
    const w = wurzelSatz();
    for (const p of x.weg) { M.da.delete(pathKey(p)); M.stand++; }
    for (const e of x.eintraege) if (M.merk.ordner.some(o => pathKey(e.p).startsWith(pathKey(o)))) nimmAuf(e, w);
    if (x.weg.length || x.eintraege.length) bald();
  });
  /** Beim Einlesen kommen viele Nachrichten: gesammelt neu zeichnen. */
  function bald() { bald.uhr ||= setTimeout(() => { bald.uhr = 0; neuRechnen(); }, M.da.size > 2000 ? 900 : 300); }

  async function ordnerDazu(neu) {
    const l = neu || [].concat(await T.dialog.open({ directory: true, multiple: true }) || []);
    const frisch = l.filter(p => !M.merk.ordner.some(o => pathKey(o) === pathKey(p)));
    if (!frisch.length) return;
    setzeTeil('ordner', [...M.merk.ordner, ...frisch]);
    await holeBestand();
    neuRechnen();
    if (M.laufend) M.nochmal = true; else einlesen();
  }
  async function ordnerWeg(o) {
    if (!await ask({ title: 'Ordner aus der Mediathek nehmen?', text: `„${o}“ wird hier nicht mehr gezeigt. Die Videos bleiben, wo sie sind, auch Sterne und Notizen bleiben gemerkt.`, ok: 'Herausnehmen' })) return;
    setzeTeil('ordner', M.merk.ordner.filter(x => x !== o));
    if (M.seite.startsWith('ordner:')) M.seite = 'alle';
    await holeBestand();
    neuRechnen();
  }

  // ───────── Suche und Filter ─────────
  const MB = 1048576, GB = 1073741824, stufe = (name, von, bis) => ({ name, passt: v => v >= von && v < bis });
  const FILTER = {
    hoehe: { name: 'Auflösung', wert: e => Math.min(e.b, e.h), stufen: { uhd: stufe('4K und mehr', 2000, 1e9), qhd: stufe('1440p', 1300, 2000), fhd: stufe('1080p', 1000, 1300), hd: stufe('720p', 700, 1000), sd: stufe('Kleiner', 1, 700) } },
    fps: { name: 'Bildrate', wert: e => e.i?.fps || 0, stufen: { a: stufe('Bis 30 fps', .1, 31), b: stufe('31 bis 60 fps', 31, 61), c: stufe('Über 60 fps', 61, 1e9) } },
    laenge: { name: 'Länge', wert: e => e.d, stufen: { a: stufe('Unter 1 Minute', .001, 60), b: stufe('1 bis 5 Minuten', 60, 300), c: stufe('5 bis 20 Minuten', 300, 1200), d: stufe('20 bis 60 Minuten', 1200, 3600), e: stufe('Über 1 Stunde', 3600, 1e12) } },
    groesse: { name: 'Größe', wert: e => e.s, stufen: { a: stufe('Unter 100 MB', 0, 100 * MB), b: stufe('100 MB bis 1 GB', 100 * MB, GB), c: stufe('1 bis 5 GB', GB, 5 * GB), d: stufe('Über 5 GB', 5 * GB, 1e18) } },
  };
  // Eigener Filter, weil auch Verlauf und Fassungen mitreden
  const HERKUNFT = { ja: 'Von GPU2Pass', nein: 'Noch nicht verkleinert' };
  /** Aus dem Verlauf: Pfad → Größe von allem, was hier entstanden ist */
  let ausHier = null;
  const vonHier = e => { if (ausHier?.n !== hist.length || ausHier.t !== hist[0]?.t) ausHier = { n: hist.length, t: hist[0]?.t, m: new Map(hist.filter(h => h.o).map(h => [pathKey(h.o), h.b])) }; return ausHier.m.get(e.key) === e.s; };
  const klein = e => vonHier(e) || Fassung.zu(e).length > 1;
  /** Zum Vergleichen: klein, ohne Akzente */
  const glatt = t => String(t).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss');
  const tagKey = ms => new Date(ms).toLocaleDateString('sv-SE'), monatKey = ms => tagKey(ms).slice(0, 7);
  function trifft(e, F) {
    if (F.format && e.i?.codec !== F.format) return false;
    for (const k in FILTER) if (F[k] && !FILTER[k].stufen[F[k]]?.passt(FILTER[k].wert(e))) return false;
    if (F.herkunft && !(F.herkunft === 'ja' ? vonHier(e) : lesbar(e) && !klein(e))) return false;
    if (F.hdr && (!e.i || (F.hdr === 'ja') !== !!e.i.hdr)) return false;
    if (F.sterne && !((merkVon(e).s || 0) >= +F.sterne)) return false;
    return !(F.von && tagKey(e.t) < F.von || F.bis && tagKey(e.t) > F.bis);
  }
  /** Jedes Wort muss vorkommen: in Name, Ordner, Format, Schlagworten oder Notiz. Groß, klein und Akzente sind egal. „Ein Satz“ in Anführungszeichen zählt als Ganzes, ein Minus davor schließt aus. */
  function worteAus(q) { return [...glatt(q).matchAll(/(-?)(?:"([^"]+)"|(\S+))/g)].map(m => ({ nicht: !!m[1] && !!(m[2] || m[3]), w: m[2] || m[3] })); }
  function trifftText(e, worte) {
    if (!worte.length) return true;
    const m = merkVon(e), text = m.w || m.n ? `${e.such} ${glatt(`${(m.w || []).join(' ')} ${m.n || ''}`)}` : e.such;
    return worte.every(x => text.includes(x.w) !== x.nicht);
  }
  const durcheinander = l => { const r = [...l]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };
  /** Original und verkleinerte Fassung sind eine Aufnahme; es bleibt, was zuerst kommt. */
  const einmal = l => { const da = new Set(); return l.filter(e => { const k = id(Fassung.zu(e)[0]); return !da.has(k) && da.add(k); }); };
  const aktiv = F => Object.keys(F).filter(k => F[k]).length;
  const namen = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
  const SORT = { aufnahme: ['Aufnahmezeit', e => e.t], name: ['Name', null], groesse: ['Größe', e => e.s], laenge: ['Länge', e => e.d], datenrate: ['Datenrate', e => e.i?.bitrate || 0], bild: ['Auflösung', e => e.b * e.h], format: ['Format', e => wort(e.i?.codec)], dazu: ['Neu in der Mediathek', e => e.z], sterne: ['Sterne', e => merkVon(e).s || 0], gesehen: ['Zuletzt gesehen', e => merkVon(e).g || 0] };
  const groessteZuerst = k => !['name', 'format'].includes(k); // so herum fängt man meistens an
  /** Was oben und unten in der Liste steht, zum Beispiel „6,4 GB → 57 MB“. Leer, wenn es nichts zu zeigen gibt. */
  function spanne(l, sort, ab) {
    if (!groessteZuerst(sort)) return ab ? 'Z → A' : 'A → Z';
    const w = SORT[sort][1], werte = l.map(w).filter(v => v > 0);
    if (!werte.length) return '';
    let von = werte[0], bis = von;
    for (const v of werte) { if (v < von) von = v; if (v > bis) bis = v; }
    const tag = art => v => new Date(v).toLocaleDateString(Sprache.ort, art);
    const zeig = { groesse: fmtBytes, laenge: v => fmtTime(v, 0), datenrate: v => `${de(v / 1e6, 0)} Mbit/s`, sterne: v => `${v} ★`, beste: v => String(v - 1), bild: v => `${p(l.find(e => w(e) === v))}p` }[sort] ||
      tag(new Date(von).getFullYear() === new Date(bis).getFullYear() ? { day: 'numeric', month: 'short' } : { month: 'short', year: 'numeric' });
    const enden = [zeig(bis), zeig(von)];
    return (enden[0] === enden[1] ? enden.slice(1) : ab ? enden : enden.reverse()).join(' → ');
  }
  function sortiere(l, sort, ab) {
    const w = SORT[sort][1], r = ab ? -1 : 1;
    if (!w) return l.sort((a, b) => r * namen.compare(a.name, b.name));
    const v = new Map(l.map(e => [e, w(e)]));
    return l.sort((a, b) => { const x = v.get(a), y = v.get(b); return x < y ? -r : x > y ? r : namen.compare(a.name, b.name); });
  }
  const angefangen = m => m.o > 0 && !m.x;
  const SEITEN = {
    alle: { name: 'Alle Videos', passt: () => true }, favoriten: { name: 'Favoriten', passt: e => merkVon(e).f, leer: 'Noch keine Favoriten. Ein Klick auf das Herz oder die Taste F merkt ein Video hier.' },
    weiter: { name: 'Weiter ansehen', passt: e => angefangen(merkVon(e)), fest: 'gesehen', leer: 'Hier stehen Videos, die du angefangen, aber nicht zu Ende gesehen hast.' },
    zuletzt: { name: 'Zuletzt gesehen', passt: e => merkVon(e).g, fest: 'gesehen', leer: 'Hier stehen die Videos, die du in der Mediathek abgespielt hast.' },
    zeit: { name: 'Zeitleiste', passt: e => !M.monat || monatKey(e.t).startsWith(M.monat), fest: 'aufnahme', gruppe: e => tagKey(e.t) },
    platz: { name: 'Speicherplatz', eigen: true }, doppelt: { name: 'Doppelte Videos', eigen: true },
    kaputt: { name: 'Kaputt oder leer', passt: e => istKaputt(e), leer: 'Alle Dateien ließen sich lesen.' }, ueberblick: { name: 'In Zahlen', eigen: true },
  };
  const istKaputt = e => !!e.f && !['wolke', 'arbeit'].includes(e.f);
  function seite() {
    const s = M.seite, i = s.indexOf(':'), art = s.slice(0, i), wert = s.slice(i + 1);
    if (i < 0) return SEITEN[s];
    if (art === 'ordner') return { name: basename(wert) || wert, eigenName: true, passt: e => inOrdner(e, wert) };
    if (art === 'wort') return { name: wert, eigenName: true, passt: e => merkVon(e).w?.includes(wert) };
    const x = M.merk.sammlungen.find(c => c.id === wert);
    const drin = new Set(x?.l || []);
    return { name: x?.name || '', eigenName: true, passt: e => drin.has(id(e)) || e.v?.some(k => drin.has(k)), leer: 'Diese Sammlung ist noch leer. Wähle Videos aus und klick rechts auf „In eine Sammlung …“.' };
  }
  function neuRechnen() {
    M.horcher.forEach(f => f());
    if (!M.geladen || ansichtJetzt !== 'mediathek') { M.veraltet = true; return; }
    M.veraltet = false;
    const s = seite();
    maleSeite();
    if (s.eigen) { M.liste = []; maleKopf(); eigeneSeite(); return maleRechts(); }
    const worte = worteAus(M.q);
    M.liste = sortiere(alle().filter(e => s.passt(e) && trifft(e, M.F) && trifftText(e, worte)), s.fest || M.sort, s.fest ? true : M.ab);
    const da = new Set(M.liste.map(e => e.key));
    for (const k of M.gewaehlt) if (!da.has(k)) M.gewaehlt.delete(k);
    if (!da.has(M.fokus)) M.fokus = null;
    maleKopf();
    rahmen();
    maleRechts(); // vor ordne(): ob die rechte Spalte da ist, bestimmt die Breite
    ordne();
  }

  // ───────── Virtuelle Liste: gezeichnet wird nur, was zu sehen ist ─────────
  const LUECKE = 10, ZEILE = 46, KOPF = 36;
  let feld = null, bahn = null, sichtbar = new Map();
  /** Aus der Liste Zeilen machen: { y, h, von, bis } mit Videos oder { y, h, titel }. */
  function ordne() {
    if (!bahn) return;
    M.breite = feld.clientWidth;
    const s = seite(), breit = M.breite - 24, liste = M.art === 'liste', spalten = liste ? 1 : Math.max(1, Math.floor((breit + LUECKE) / (M.gross + LUECKE))), kw = liste ? breit : (breit - LUECKE * (spalten - 1)) / spalten;
    const h = liste ? ZEILE : Math.round(kw * 9 / 16) + 46 + LUECKE;
    M.spalten = spalten;
    M.zeilen = [];
    let y = 0, i = 0;
    while (i < M.liste.length) {
      const g = s.gruppe?.(M.liste[i]);
      let ende = M.liste.length;
      if (s.gruppe) { ende = i; while (ende < M.liste.length && s.gruppe(M.liste[ende]) === g) ende++; M.zeilen.push({ y, h: KOPF, titel: g, von: i, bis: ende }); y += KOPF; }
      for (; i < ende; i += spalten) { M.zeilen.push({ y, h, von: i, bis: Math.min(ende, i + spalten) }); y += h; }
      i = ende;
    }
    bahn.style.height = `${y}px`;
    bahn.style.setProperty('--kw', `${kw}px`);
    bahn.classList.toggle('als-liste', liste);
    sichtbar.forEach(n => n.remove());
    sichtbar.clear();
    zeichne();
    const leer = $('#mt-leer');
    leer.hidden = !!M.liste.length;
    if (!M.liste.length) leer.innerHTML = leerText(s);
  }
  function leerText(s) {
    if (!M.merk.ordner.length) return '';
    if (M.laufend && !M.da.size) return '<p>Die Ordner werden durchsucht …</p>';
    if (M.q || aktiv(M.F)) return '<p>Dazu passt kein Video.</p><button class="btn" data-akt="filterLeeren">Suche und Filter leeren</button>';
    return `<p>${s.leer || 'Hier sind keine Videos.'}</p>`;
  }
  function zeichne() {
    if (!bahn || !feld.clientHeight) return;
    const o = feld.scrollTop - bahn.offsetTop - 300, u = feld.scrollTop - bahn.offsetTop + feld.clientHeight + 300, Z = M.zeilen;
    let a = 0, b = Z.length;
    while (a < b) { const m = a + b >> 1; if (Z[m].y + Z[m].h < o) a = m + 1; else b = m; }
    const soll = new Set();
    for (let k = a; k < Z.length && Z[k].y < u; k++) soll.add(k);
    for (const [k, n] of sichtbar) if (!soll.has(k)) { n.remove(); sichtbar.delete(k); }
    const neu = [...soll].filter(k => !sichtbar.has(k));
    if (neu.length) {
      const halter = document.createElement('div');
      halter.innerHTML = neu.map(k => zeileHtml(Z[k])).join('');
      [...halter.children].forEach((n, j) => { sichtbar.set(neu[j], n); bahn.append(n); });
      bilderHolen();
    }
  }
  const zeileHtml = z => z.titel !== undefined ? `<div class="mt-gruppe" role="presentation" style="top:${z.y}px"><b translate="no">${esc(tagLang(z.titel))}</b><span>${nVideos(z.bis - z.von)}</span></div>`
    : `<div class="mt-zeile" role="presentation" style="top:${z.y}px">${M.liste.slice(z.von, z.bis).map((e, j) => (M.art === 'liste' ? reiheHtml : karteHtml)(e, z.von + j)).join('')}</div>`;
  const tagLang = k => new Date(`${k}T12:00`).toLocaleDateString(Sprache.ort, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const tagKurz = ms => ms ? new Date(ms).toLocaleDateString(Sprache.ort, { day: '2-digit', month: '2-digit', year: 'numeric' }) : '–';
  const p = e => Math.min(e.b, e.h), bildWort = e => e.i ? `${p(e)}p${e.i.fps ? Math.round(e.i.fps) : ''}` : '';
  /** Kurzer Grund, warum es keine Angaben gibt. */
  const zustand = e => fehlt(e) ? 'Laufwerk fehlt' : !e.f ? e.i ? '' : 'Wird gelesen …' : { leer: 'Leere Datei', arbeit: 'Wird noch geschrieben', wolke: 'Nur online' }[e.f] || (/Keine Videospur/.test(e.f) ? 'Kein Bild darin' : 'Nicht lesbar');
  /** Die Fehlermeldung in verständlich; sonst ihre letzte Zeile, davor steht nur der Befehl. */
  const grund = f => /moov atom not found|Invalid data found|EBML header/.test(f) ? 'Die Datei ist beschädigt oder kein Video.' : String(f).trim().split('\n').pop();
  function bildHtml(e) {
    const m = merkVon(e), b = M.bilder.get(e.k), z = zustand(e), n = Fassung.zahl(e);
    return `<div class="mt-bild">${b ? `<img src="${esc(fileUrl(b))}" alt="" draggable="false">` : ''}${z ? `<em class="${istKaputt(e) ? 'schlecht' : ''}">${z}</em>` : ''}${e.d ? `<span class="mt-dauer">${fmtTime(e.d, 0)}</span>` : ''}` +
      `<span class="mt-marken">${vonHier(e) ? '<i title="Laut Verlauf hier verkleinert">GPU2Pass</i>' : ''}${e.i?.hdr ? '<i>HDR</i>' : ''}${n > 1 ? `<i title="Original und verkleinerte Fassung sind beide da">${n} Fassungen</i>` : ''}</span>${angefangen(m) && e.d ? `<u style="width:${clamp(m.o / e.d * 100, 1, 100)}%"></u>` : ''}</div>`;
  }
  const herz = (e, i) => { const an = !!merkVon(e).f; return `<button class="mt-herz${an ? ' an' : ''}" data-herz="${i}" tabindex="-1" aria-pressed="${an}" aria-label="Favorit" title="Favorit (F)">${svg('herz', an)}</button>`; };
  const sterneText = n => n ? `<span class="mt-st" title="${n} von 5 Sternen">${'★'.repeat(n)}</span>` : '';
  const attr = (e, i) => `role="option" id="mt-e${i}" data-i="${i}" aria-selected="${M.gewaehlt.has(e.key)}"`;
  const klasse = e => `${M.gewaehlt.has(e.key) ? ' an' : ''}${M.fokus === e.key ? ' fokus' : ''}`;
  const karteHtml = (e, i) => `<div class="mt-karte${klasse(e)}" ${attr(e, i)}>${bildHtml(e)}<b translate="no" title="${esc(e.p)}">${esc(e.name)}</b><small>${[tagKurz(e.t), fmtBytes(e.s), bildWort(e)].filter(Boolean).join(' · ')}${sterneText(merkVon(e).s)}</small>${herz(e, i)}</div>`;
  const reiheHtml = (e, i) => `<div class="mt-reihe${klasse(e)}" ${attr(e, i)}>${bildHtml(e)}<b translate="no" title="${esc(e.p)}">${esc(e.name)}<small>${esc(e.ordner)}</small></b><span>${tagKurz(e.t)}</span><span>${e.d ? fmtTime(e.d, 0) : '–'}</span><span>${fmtBytes(e.s)}</span><span translate="no">${esc(wort(e.i?.codec)) || '–'}</span><span>${bildWort(e) || '–'}</span><span>${sterneText(merkVon(e).s)}</span>${herz(e, i)}</div>`;
  /** Eine Datei neu zeichnen, ohne die Liste anzufassen. */
  function maleEine(i) {
    const n = $(`#mt-e${i}`), e = M.liste[i];
    if (!n || !e) return;
    const h = document.createElement('div');
    h.innerHTML = (M.art === 'liste' ? reiheHtml : karteHtml)(e, i);
    n.replaceWith(h.firstChild);
  }

  // ───────── Bilder ─────────
  const pumpe = { offen: [], laufen: 0 }, GLEICHZEITIG = clamp(Math.floor((navigator.hardwareConcurrency || 8) / 2), 4, 12);
  function bilderHolen() {
    const jetzt = performance.now(), rollt = jetzt - (pumpe.zuletzt || 0) < 150;
    pumpe.zuletzt = jetzt;
    clearTimeout(pumpe.uhr);
    pumpe.uhr = setTimeout(() => { // wer schnell scrollt, stößt nichts an
      const o = $('#mt-inhalt').getBoundingClientRect(), nah = n => { const r = n.getBoundingClientRect(); return r.bottom > o.top - 200 && r.top < o.bottom + 200; };
      const da = [...feld ? bahn.querySelectorAll('[data-i]') : []].filter(nah).map(n => +n.dataset.i);
      pumpe.offen = [...[...haupt.querySelectorAll('[data-bild]')].filter(nah).map(n => M.da.get(n.dataset.bild)), ...da.map(i => M.liste[i]), ...voraus(M.liste, da[0], da.at(-1))].filter(braucht);
      pumpen();
    }, rollt ? 90 : 0);
  }
  /** Was als Nächstes ins Bild kommt: zwei Seiten weiter, eine zurück. Erst wenn alles Sichtbare da ist. */
  const voraus = (l, von, bis) => { const n = bis - von + 1; return n > 0 ? [...l.slice(bis + 1, bis + 1 + 2 * n), ...l.slice(Math.max(0, von - n), von)] : []; };
  const braucht = e => e && lesbar(e) && echt(e.k) && !M.bilder.has(e.k) && !fehlt(e);
  function pumpen() {
    const hoechstens = state.running || extra.jetzt ? 1 : GLEICHZEITIG; // der laufenden Arbeit nicht in die Quere kommen
    while (pumpe.laufen < hoechstens && pumpe.offen.length) {
      const e = pumpe.offen.shift();
      if (!braucht(e)) continue;
      pumpe.laufen++;
      M.bilder.set(e.k, null);
      ruf('bild', { pfad: e.p, k: e.k, dauer: e.d }).then(b => { M.bilder.set(e.k, b); zeigeBild(e, b); }).catch(x => { if (/Abgebrochen/.test(x)) M.bilder.delete(e.k); else if (e.art === 'bild') { M.bilder.set(e.k, e.p); zeigeBild(e, e.p); } /* WebP und AVIF kann das Fenster selbst */ }).finally(() => { pumpe.laufen--; pumpen(); }); // verlassen() leert die Schlange
    }
  }
  /** Bilder für Karten außerhalb des Bereichs; sie tragen data-bildk="Kennung". */
  function holeBilder(l) { pumpe.offen = l.filter(braucht); pumpen(); }
  function zeigeBild(e, b) {
    for (const n of document.querySelectorAll(`[data-bildk="${e.k}"] .mt-bild`)) if (!n.querySelector('img')) n.insertAdjacentHTML('afterbegin', `<img src="${esc(fileUrl(b))}" alt="" draggable="false">`);
    for (const n of haupt.querySelectorAll('.mt-karte, .mt-reihe')) if (M.liste[+n.dataset.i]?.k === e.k && !n.querySelector('.mt-bild img')) n.querySelector('.mt-bild').insertAdjacentHTML('afterbegin', `<img src="${esc(fileUrl(b))}" alt="" draggable="false">`);
    for (const n of haupt.querySelectorAll('[data-bild]')) if (M.da.get(n.dataset.bild)?.k === e.k && !n.querySelector('img')) n.insertAdjacentHTML('afterbegin', `<img src="${esc(fileUrl(b))}" alt="" draggable="false">`);
    const g = haupt.querySelector('.mt-gross img');
    if (g && g.dataset.k === e.k) g.src = fileUrl(b);
  }
  // Durchs Video blättern: Die Maus über dem Bild wählt die Stelle
  const blatt = { e: null, l: null };
  function blaettere(ev, liste = M.liste) {
    const n = ev.target.closest?.('.mt-bild'), z = n?.closest('[data-i]'), e = z && liste[+z.dataset.i];
    if (!e) return blattZu();
    blatt.x = clamp((ev.clientX - n.getBoundingClientRect().left) / n.offsetWidth, 0, .999);
    if (blatt.n !== n) {
      blattZu();
      if (!lesbar(e) || !echt(e.k) || fehlt(e) || e.d < 2) return;
      Object.assign(blatt, { e, n, l: null });
      blatt.uhr = setTimeout(() => ruf('streifen', { pfad: e.p, k: e.k, dauer: e.d }).then(l => {
        if (blatt.e !== e) return;
        l.forEach(q => { new Image().src = fileUrl(q); });
        blatt.l = l;
        blattMale();
      }).catch(() => {}), 220);
    }
    blattMale();
  }
  function blattMale() {
    if (!blatt.l || !blatt.n?.isConnected) return;
    let b = blatt.n.querySelector('.mt-blatt');
    if (!b) { blatt.n.insertAdjacentHTML('beforeend', '<div class="mt-blatt"><img alt="" draggable="false"><i></i></div>'); b = blatt.n.lastElementChild; }
    const src = fileUrl(blatt.l[Math.floor(blatt.x * blatt.l.length)]);
    if (b.dataset.src !== src) { b.dataset.src = src; b.firstChild.src = src; }
    b.lastChild.style.left = `${blatt.x * 100}%`;
  }
  function blattZu() { clearTimeout(blatt.uhr); blatt.n?.querySelector('.mt-blatt')?.remove(); blatt.n = blatt.e = blatt.l = null; }

  // ───────── Auswahl ─────────
  const gewaehlte = () => M.liste.filter(e => M.gewaehlt.has(e.key));
  function waehle(keys, fokus) {
    M.gewaehlt = new Set(keys);
    if (fokus) M.fokus = fokus;
    for (const n of bahn?.querySelectorAll('[data-i]') || []) {
      const e = M.liste[+n.dataset.i], an = M.gewaehlt.has(e?.key);
      n.classList.toggle('an', an);
      n.classList.toggle('fokus', e?.key === M.fokus);
      n.setAttribute('aria-selected', an);
    }
    const i = M.liste.findIndex(e => e.key === M.fokus);
    if (i >= 0) feld.setAttribute('aria-activedescendant', `mt-e${i}`); else feld.removeAttribute('aria-activedescendant');
    maleRechts();
    maleFuss();
  }
  function klickAuf(i, ev) {
    const e = M.liste[i], strg = ev.ctrlKey || ev.metaKey;
    if (ev.shiftKey) {
      const a = Math.max(0, M.liste.findIndex(x => x.key === (M.anker || M.fokus))), l = M.liste.slice(Math.min(a, i), Math.max(a, i) + 1).map(x => x.key);
      return waehle(strg ? [...M.gewaehlt, ...l] : l, e.key);
    }
    M.anker = e.key;
    if (!strg) return waehle([e.key], e.key);
    const s = new Set(M.gewaehlt);
    if (!s.delete(e.key)) s.add(e.key);
    waehle(s, e.key);
  }
  function gehe(taste, ev) {
    if (!M.liste.length) return false;
    const i = M.liste.findIndex(e => e.key === M.fokus), z = M.zeilen.filter(x => x.titel === undefined), k = z.findIndex(x => i >= x.von && i < x.bis), seiteN = Math.max(1, Math.floor(feld.clientHeight / (z[0]?.h || 100)));
    const zeile = d => { const n = z[clamp(k + d, 0, z.length - 1)]; return Math.min(n.bis - 1, n.von + i - z[k].von); };
    const j = i < 0 ? 0 : { ArrowLeft: () => i - 1, ArrowRight: () => i + 1, ArrowUp: () => zeile(-1), ArrowDown: () => zeile(1), PageUp: () => zeile(-seiteN), PageDown: () => zeile(seiteN), Home: () => 0, End: () => M.liste.length - 1 }[taste]();
    if (!M.liste[j]) return true;
    klickAuf(j, { shiftKey: ev.shiftKey });
    zeigeNr(j);
    return true;
  }
  /** Von außen zu einem Video springen, etwa aus dem Bereich „KI“: markieren und ins Bild holen */
  function springe(key) { const i = M.liste.findIndex(e => e.key === key); if (i < 0) return; waehle([key], key); M.anker = key; requestAnimationFrame(() => zeigeNr(i)); }
  function zeigeNr(i) {
    const z = M.zeilen.find(x => x.titel === undefined && i >= x.von && i < x.bis);
    if (!z) return;
    const y = z.y + bahn.offsetTop, kopf = M.art === 'liste' ? 30 : 0;
    if (y - kopf < feld.scrollTop) feld.scrollTop = y - 8 - kopf; else if (y + z.h > feld.scrollTop + feld.clientHeight) feld.scrollTop = y + z.h - feld.clientHeight + 4;
    zeichne();
  }

  // ───────── Original und verkleinerte Fassung ─────────
  const spielraum = d => Math.max(0.5, d * 0.003), gleichLang = (a, b) => a.d > 0 && Math.abs(a.d - b.d) <= spielraum(a.d);
  const Fassung = (() => {
    let gruppe = new Map(), fuer = '';
    /** Zusammen gehören Dateien, wenn der Verlauf sie als Quelle und Ergebnis kennt oder der Name nur um den Zusatz („.g2p“) länger ist. Die Länge muss immer stimmen. */
    function baue() {
      const jetzt = `${M.stand}|${hist.length}|${hist[0]?.t}|${S.out.suffix}`;
      if (fuer === jetzt) return;
      fuer = jetzt;
      gruppe = new Map();
      const nachStamm = new Map(), zusatz = [...new Set([Namen.kennung(S.out.suffix), '.g2p'])].filter(Boolean), l = alle().filter(e => lesbar(e) && e.d > 0);
      const stamm = new Map(l.map(e => [e, stem(e.p).toLowerCase()]));
      for (const e of l) { const k = stamm.get(e); if (nachStamm.has(k)) nachStamm.get(k).push(e); else nachStamm.set(k, [e]); }
      const verbinde = (gross, klein) => {
        if (gross === klein || gross.k === klein.k || !gleichLang(gross, klein)) return;
        const a = gruppe.get(gross.key) || [gross], b = gruppe.get(klein.key) || [klein];
        if (a === b) return;
        const g = [...a, ...b].sort((x, y) => y.s - x.s);
        for (const x of g) gruppe.set(x.key, g);
      };
      for (const e of l) for (const z of zusatz) {
        const s = stamm.get(e);
        if (!s.endsWith(z) || s.length === z.length) continue;
        const c = (nachStamm.get(s.slice(0, -z.length)) || []).filter(x => gleichLang(x, e)), q = c.find(x => x.okey === e.okey) || c[0];
        if (q) verbinde(q, e);
      }
      for (const h of hist) { const a = h.p && M.da.get(pathKey(h.p)), b = h.o && M.da.get(pathKey(h.o)); if (a && b && lesbar(a) && lesbar(b)) verbinde(a, b); }
    }
    return { zahl: e => { baue(); return gruppe.get(e.key)?.length || 1; }, zu: e => { baue(); return gruppe.get(e.key) || [e]; }, alle: () => { baue(); return [...new Set(gruppe.values())]; } };
  })();

  // ───────── Lohnt sich das Verkleinern? ─────────
  /** So tun, als läge die Datei in der Warteschlange: Dann gilt genau die Schätzung von dort, mit den jetzigen Einstellungen. */
  const alsAuftrag = e => e.fuer ||= { path: e.p, info: { ...e.i, path: e.p, name: e.name, size: e.s }, segs: [{ start: 0, end: e.d }], act: 0, geo: noGeo(), custom: null, off: false, status: 'ready' };
  const schaetze = e => { if (!lesbar(e) || !e.d) return null; try { return Potenzial.schaetzung(alsAuftrag(e)); } catch { return null; } };
  const LOHNT = { viel: 'viel kleiner', wenig: 'etwas kleiner', kaum: 'lohnt kaum', unklar: 'unklar' };

  // ───────── Aufbau, Kopf, linke Spalte ─────────
  function baue() {
    haupt.innerHTML = `<div class="mt">
      <nav class="mt-rand" aria-label="Mediathek"><div class="mt-rand-kopf"><button class="btn small" data-akt="ordnerDazu">${svg('plus')}<span>Ordner hinzufügen</span></button><span class="spacer"></span><button class="icon" data-akt="mehr" aria-label="Mehr" title="Mehr" aria-haspopup="menu">${svg('mehr')}</button></div><div class="mt-rand-liste" id="mt-rand"></div></nav>
      <section class="mt-mitte"><header class="mt-kopf"><h2 id="mt-titel"></h2>
        <span class="rb-los" id="mt-los"><button class="btn small mt-knopf" data-akt="alleSpielen" title="Alles hier nacheinander abspielen">${svg('spiel', true)}<span>Alle abspielen</span></button><button class="btn small mt-knopf" data-akt="ueberrasche" title="Ein zufälliger Clip, am liebsten einer, den du lange nicht gesehen hast (U)">${svg('wuerfel')}<span>Überrasch mich</span></button></span>
        <span class="mt-suche">${svg('suche')}<input type="search" id="mt-q" placeholder="Suchen" spellcheck="false" aria-label="Mediathek durchsuchen" title="Sucht in Name, Ordner, Schlagwort und Notiz. Mehrere Wörter grenzen ein, ein Minus davor schließt aus (Strg+F)."></span>
        <button class="btn small mt-knopf" id="mt-filterknopf" data-akt="filter" aria-expanded="false" title="Filter">${svg('filter')}<span>Filter</span></button>
        <button class="icon" data-akt="rechts" id="mt-angaben" title="Angaben zeigen (I)" aria-label="Angaben zeigen">${svg('angaben')}</button></header>
        <div class="mt-filter" id="mt-filter" hidden></div>
        <div class="mt-ordnung" id="mt-ordnung"><span class="mt-sort"><span class="mt-sort-wort">Sortieren nach</span><select id="mt-sort" aria-label="Sortieren nach">${Object.entries(SORT).map(([k, [n]]) => `<option value="${k}">${n}</option>`).join('')}</select><button class="btn" data-akt="richtung" id="mt-richtung"></button></span><span class="spacer"></span>
        <label class="mt-groesse" id="mt-groesse" title="Größe der Bilder">${svg('klein')}<input type="range" id="mt-gross" min="130" max="420" step="10" aria-label="Größe der Bilder">${svg('gross')}</label>
        <div class="seg tight" id="mt-art" role="group" aria-label="Darstellung"><button data-art="raster" title="Raster" aria-label="Raster">${svg('raster')}</button><button data-art="liste" title="Liste" aria-label="Liste">${svg('liste')}</button></div></div>
        <div class="mt-aktiv" id="mt-aktiv" hidden></div><div class="mt-lauf" id="mt-lauf" role="status" hidden></div><div class="mt-inhalt" id="mt-inhalt"></div><footer class="mt-fuss"><div id="mt-fuss"></div></footer></section>
      <aside class="mt-rechts" id="mt-rechts" aria-label="Angaben"></aside><div class="mt-spieler" id="mt-spieler" role="dialog" aria-label="Abspieler" hidden></div></div>`;
    $('#mt-q').addEventListener('input', ev => { M.q = ev.target.value; clearTimeout(baue.uhr); baue.uhr = setTimeout(neuRechnen, M.da.size > 3000 ? 160 : 60); });
    $('#mt-gross').addEventListener('input', ev => { M.gross = +ev.target.value; merkeWahl(); maleKopf(); if (feld) ordne(); });
    $('#mt-sort').addEventListener('change', ev => { M.sort = ev.target.value; M.ab = groessteZuerst(M.sort); merkeWahl(); neuRechnen(); });
    new ResizeObserver(() => { if (feld?.isConnected && feld.clientWidth && feld.clientWidth !== M.breite) ordne(); else zeichne(); if (M.seite === 'platz') Platz.karte(); }).observe($('#mt-inhalt'));
  }
  const reiter = (s, name, n, mehr = '', bild = '') => `<button class="mt-tab${M.seite === s ? ' an' : ''}" data-seite="${esc(s)}"${M.seite === s ? ' aria-current="page"' : ''}${mehr}>${bild ? svg(bild) : ''}${name[0] === '<' ? name : `<span>${name}</span>`}${n ? `<i>${de(n, 0)}</i>` : ''}</button>`;
  const eigen = x => `<span translate="no">${esc(x)}</span>`;
  /** Ordner als Baum: gezeigt werden die Unterordner auf dem Weg zum gewählten. */
  function baum(wurzel) {
    const jetzt = M.seite.startsWith('ordner:') ? pathKey(M.seite.slice(7)) : '', raus = [];
    const zahl = new Map();
    for (const e of M.da.values()) if (inOrdner(e, wurzel)) {
      let o = e.ordner;
      const kurz = wurzel.replace(/\\$/, '').length;
      for (;;) { const k = pathKey(o), z = zahl.get(k); if (z) z.n++; else zahl.set(k, { o, n: 1 }); if (o.length <= kurz) break; o = dirname(o); }
    }
    const geh = (o, tiefe) => {
      const k = pathKey(o).replace(/\\$/, '');
      raus.push(reiter(`ordner:${o}`, eigen(tiefe ? basename(o) : basename(o) || o), zahl.get(k)?.n, ` style="--tiefe:${tiefe}" title="${esc(o)}"${tiefe ? '' : ' data-wurzel="1"'}${M.fehlend.includes(o) ? ' data-weg="1"' : ''}`, tiefe ? '' : 'ordner'));
      if (jetzt !== k && !jetzt.startsWith(`${k}\\`)) return;
      [...zahl].filter(([x]) => x.startsWith(`${k}\\`) && !x.slice(k.length + 1).includes('\\')).sort((a, b) => namen.compare(a[1].o, b[1].o)).forEach(([, z]) => geh(z.o, tiefe + 1));
    };
    geh(wurzel, 0);
    return raus.join('');
  }
  function maleSeite() {
    const l = alle(), n = f => l.reduce((a, e) => a + (f(e) ? 1 : 0), 0), worte = new Map(), hatte = $('#mt-rand').contains(document.activeElement) && document.activeElement.dataset.seite;
    for (const e of l) for (const w of merkVon(e).w || []) worte.set(w, (worte.get(w) || 0) + 1);
    const m = M.merk, teil = (id, titel, html) => { if (!html) return ''; const zu = M.zu.includes(id); return `<div class="mt-block"><h3><button data-klapp="${id}" aria-expanded="${!zu}">${titel}</button></h3>${zu ? '' : html}</div>`; };
    const f = $('#mt-rand'), oben = f.scrollTop;
    f.innerHTML = '<div class="mt-block">' + reiter('alle', 'Alle Videos', l.length, '', 'raster') + reiter('favoriten', 'Favoriten', n(SEITEN.favoriten.passt), '', 'herz') + reiter('weiter', 'Weiter ansehen', n(SEITEN.weiter.passt), '', 'spiel') + reiter('zuletzt', 'Zuletzt gesehen', 0, '', 'uhr') + reiter('zeit', 'Zeitleiste', 0, '', 'zeit') + '</div>' +
      teil('ordner', 'Deine Ordner', m.ordner.map(baum).join('')) +
      teil('sammlung', 'Sammlungen', m.sammlungen.map(c => reiter(`sammlung:${c.id}`, eigen(c.name), c.l.length)).join('')) +
      teil('auf', 'Aufräumen', reiter('platz', 'Speicherplatz', 0, '', 'platz') + reiter('doppelt', 'Doppelte Videos', 0, '', 'doppelt') + reiter('kaputt', 'Kaputt oder leer', n(istKaputt), '', 'kaputt') + reiter('ueberblick', 'In Zahlen', 0, '', 'saeulen')) +
      teil('wort', 'Schlagworte', [...worte].sort((a, b) => namen.compare(a[0], b[0])).map(([w, z]) => reiter(`wort:${w}`, eigen(w), z)).join('')) +
      teil('suche', 'Gespeicherte Suchen', m.suchen.map((s, i) => `<button class="mt-tab" data-suche="${i}">${eigen(s.name)}</button>`).join(''));
    f.scrollTop = oben;
    if (hatte) f.querySelector(`[data-seite="${CSS.escape(hatte)}"]`)?.focus();
  }
  function klapp(id) {
    M.zu = M.zu.includes(id) ? M.zu.filter(x => x !== id) : [...M.zu, id];
    merkeWahl(); maleSeite();
    $(`#mt-rand [data-klapp="${id}"]`)?.focus();
  }
  function zeigeSeite(s) {
    const teil = s.includes(':') ? s.slice(0, s.indexOf(':')) : ['platz', 'doppelt', 'kaputt', 'ueberblick'].includes(s) ? 'auf' : '';
    if (M.zu.includes(teil)) { M.zu = M.zu.filter(x => x !== teil); merkeWahl(); } // was offen ist, muss links zu sehen sein
    if (s !== M.seite) { M.seite = s; M.gewaehlt.clear(); M.fokus = M.anker = null; if (feld) feld.scrollTop = 0; }
    neuRechnen();
  }
  function maleKopf() {
    const s = seite(), h = $('#mt-titel'), liste = !s.eigen && M.merk.ordner.length > 0, n = aktiv(M.F);
    h.innerHTML = s.eigenName ? eigen(s.name) : s.name;
    for (const x of ['#mt-q', '#mt-filterknopf', '#mt-ordnung', '#mt-angaben', '#mt-los']) $(x).hidden = !liste;
    haupt.querySelector('[data-akt=alleSpielen]').disabled = !M.liste.length;
    haupt.querySelector('.mt-sort').hidden = !liste || !!s.fest;
    $('#mt-gross').value = M.gross;
    $('#mt-gross').style.setProperty('--at', `${(M.gross - 130) / 290 * 100}%`);
    if ($('#mt-q').value !== M.q) $('#mt-q').value = M.q;
    $('#mt-sort').value = M.sort;
    const r = $('#mt-richtung'), text = M.ab ? 'Absteigend, umkehren' : 'Aufsteigend, umkehren';
    const enden = liste && !s.fest ? spanne(M.liste, M.sort, M.ab) : '';
    r.innerHTML = `${svg(M.ab ? 'ab' : 'auf')}${enden && `<span translate="no">${enden}</span>`}`; r.title = text; r.setAttribute('aria-label', text);
    $('#mt-filterknopf').querySelector('span').textContent = n ? `Filter (${n})` : 'Filter';
    $('#mt-filterknopf').classList.toggle('an', n > 0);
    $('#mt-filterknopf').setAttribute('aria-expanded', M.filterAuf);
    for (const b of $$('#mt-art button')) { b.classList.toggle('on', b.dataset.art === M.art); b.setAttribute('aria-pressed', b.dataset.art === M.art); }
    $('#mt-angaben').classList.toggle('on', M.rechts);
    $('#mt-angaben').setAttribute('aria-pressed', M.rechts);
    maleFilter();
    maleAktiv();
    maleFuss();
  }
  function maleFilter() {
    const f = $('#mt-filter');
    f.hidden = !M.filterAuf || !!seite().eigen;
    if (f.hidden || f.contains(document.activeElement) && document.activeElement.type === 'date') return;
    const hatte = f.contains(document.activeElement) ? document.activeElement.dataset.f : '', formate = [...new Set(alle().map(e => e.i?.codec).filter(Boolean))].sort();
    const w = (k, name, l) => `<label${M.F[k] ? ' class="an"' : ''}><span>${name}</span><select data-f="${k}"><option value="">Alle</option>${l.map(([v, n]) => `<option value="${esc(v)}"${M.F[k] === v ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
    f.innerHTML = w('format', 'Format', formate.map(c => [c, wort(c)])) + Object.entries(FILTER).map(([k, x]) => w(k, x.name, Object.entries(x.stufen).map(([v, s]) => [v, s.name]))).join('') + w('hdr', 'Bild', [['ja', 'Nur HDR'], ['nein', 'Ohne HDR']]) + w('herkunft', 'Verkleinert', Object.entries(HERKUNFT)) +
      w('sterne', 'Sterne', [1, 2, 3, 4, 5].map(n => [String(n), n === 5 ? '5' : `Ab ${n}`])) + `<label${M.F.von ? ' class="an"' : ''}><span>Aufgenommen ab</span><input type="date" data-f="von" value="${esc(M.F.von || '')}"></label><label${M.F.bis ? ' class="an"' : ''}><span>Aufgenommen bis</span><input type="date" data-f="bis" value="${esc(M.F.bis || '')}"></label>
      <span class="mt-filter-knoepfe"><button class="btn small" data-akt="filterLeeren"${aktiv(M.F) || M.q ? '' : ' disabled'}>Leeren</button><button class="btn small" data-akt="sucheMerken"${aktiv(M.F) || M.q ? '' : ' disabled'}>Suche speichern …</button></span>`;
    if (hatte) f.querySelector(`[data-f="${hatte}"]`)?.focus();
  }
  /** Gesetzte Filter als Marken, solange die Filterfelder zu sind. */
  function maleAktiv() {
    const n = $('#mt-aktiv'), F = M.F, tag = x => new Date(`${x}T12:00`).toLocaleDateString(Sprache.ort, { day: '2-digit', month: '2-digit', year: 'numeric' });
    const wort1 = { herkunft: v => HERKUNFT[v] || '', format: v => eigen(wort(v)), hdr: v => v === 'ja' ? 'Nur HDR' : 'Ohne HDR', sterne: v => `<span>${+v === 5 ? '5' : `Ab ${v}`}</span>${svg('stern', true)}`, von: v => `<span>Aufgenommen ab</span> <span translate="no">${tag(v)}</span>`, bis: v => `<span>Aufgenommen bis</span> <span translate="no">${tag(v)}</span>` };
    n.hidden = M.filterAuf || !!seite().eigen || !aktiv(F);
    n.innerHTML = n.hidden ? '' : Object.keys(F).filter(k => F[k]).map(k => `<button class="mt-marke" data-fweg="${k}" title="Filter entfernen"><span>${(wort1[k] || (v => FILTER[k]?.stufen[v]?.name || ''))(F[k])}</span>${svg('weg')}</button>`).join('');
  }
  function maleLauf() {
    const n = $('#mt-lauf'), l = M.laufend;
    if (!n) return;
    n.hidden = !l && !M.fehlend.length;
    if (l) n.innerHTML = `<span>${l.phase === 'suchen' ? 'Ordner werden durchsucht …' : l.gesamt ? `${de(l.fertig, 0)} von ${de(l.gesamt, 0)} Dateien gelesen` : 'Fast fertig …'}</span><div class="bar-prog${l.gesamt ? '' : ' open'}" role="progressbar" aria-label="Fortschritt" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(100 * l.fertig / (l.gesamt || 1))}"><i style="width:${100 * l.fertig / (l.gesamt || 1)}%"></i></div><button class="btn small" data-akt="stopp">Anhalten</button>`;
    else if (M.fehlend.length) n.innerHTML = `<span>Gerade nicht erreichbar: <b translate="no">${esc(M.fehlend.join(', '))}</b></span><span class="spacer"></span><button class="btn small" data-akt="neuLesen">Nochmal versuchen</button>`;
  }
  function maleFuss() {
    const f = $('#mt-fuss'), l = gewaehlte();
    const viele = l.length > 1 && !M.rechts; // dann stehen hier Knöpfe
    f.parentElement.hidden = !!seite().eigen || !M.merk.ordner.length;
    $('#mt-groesse').hidden = M.art === 'liste';
    if (f.parentElement.hidden) return;
    const summe = x => `${fmtBytes(x.reduce((a, e) => a + e.s, 0))} · ${fmtDur(x.reduce((a, e) => a + e.d, 0))}`;
    f.innerHTML = l.length > 1 ? `<b>${nVideos(l.length)} ausgewählt</b><span>${summe(l)}</span><span class="spacer"></span>${viele ? knoepfe(l, true) : ''}` : `<span>${nVideos(M.liste.length)}</span>${M.liste.length ? `<span>${summe(M.liste)}</span>` : ''}`;
  }
  function rahmen() {
    const f = $('#mt-inhalt');
    if (!M.merk.ordner.length) {
      feld = bahn = null;
      f.innerHTML = `<div class="mt-start"><h2>Alle deine Videos an einem Ort</h2><p>Wähle die Ordner, in denen deine Aufnahmen liegen. Die Dateien bleiben, wo sie sind, und werden nur gelesen.</p><button class="btn primary" data-akt="ordnerDazu">Ordner wählen</button></div>`;
      return;
    }
    if (!feld?.isConnected) {
      f.innerHTML = '<div class="mt-feld" id="mt-feld" tabindex="0" role="listbox" aria-multiselectable="true" aria-label="Videos"><div id="mt-vor"></div><div class="mt-spalten" id="mt-spalten" role="presentation"></div><div class="mt-bahn" id="mt-bahn" role="presentation"></div><div class="mt-leer" id="mt-leer" hidden></div></div>';
      feld = $('#mt-feld'); bahn = $('#mt-bahn');
      sichtbar.clear();
      feld.addEventListener('scroll', () => { blattZu(); zeichne(); bilderHolen(); }, { passive: true });
      feld.addEventListener('pointermove', blaettere);
      feld.addEventListener('pointerleave', blattZu);
    }
    $('#mt-vor').innerHTML = M.seite === 'zeit' ? Zeit.html() : '';
    const sp = $('#mt-spalten'), fest = !!seite().fest;
    sp.hidden = M.art !== 'liste';
    sp.innerHTML = [['', ''], ['name', 'Name'], ['aufnahme', 'Aufnahme'], ['laenge', 'Länge'], ['groesse', 'Größe'], ['format', 'Format'], ['bild', 'Bild'], ['sterne', 'Sterne']].map(([k, n]) => !k ? '<span></span>' : `<button data-sort="${k}" tabindex="-1"${fest ? ' disabled' : M.sort === k ? ' class="an"' : ''}><span>${n}</span>${!fest && M.sort === k ? `<i translate="no">${M.ab ? '↓' : '↑'}</i>` : ''}</button>`).join('');
  }

  // ───────── Zeitleiste ─────────
  const Zeit = {
    /** Jahre als Zeilen, Monate als Spalten; je dunkler, desto mehr Videos. */
    html() {
      const n = new Map();
      for (const e of alle()) { const k = monatKey(e.t); n.set(k, (n.get(k) || 0) + 1); }
      const jahre = [...new Set([...n.keys()].map(k => k.slice(0, 4)))].sort().reverse(), max = Math.max(1, ...n.values());
      if (!jahre.length) return '';
      const mon = i => new Date(2024, i, 15).toLocaleDateString(Sprache.ort, { month: 'short' });
      return `<div class="mt-kalender"><div class="mt-kal-zeile kopf"><span></span>${Array.from({ length: 12 }, (_, i) => `<span translate="no">${mon(i)}</span>`).join('')}</div>${jahre.map(j => `<div class="mt-kal-zeile"><button data-monat="${j}" class="${M.monat === j ? 'an' : ''}" aria-pressed="${M.monat === j}" translate="no">${j}</button>` +
        Array.from({ length: 12 }, (_, i) => { const k = `${j}-${String(i + 1).padStart(2, '0')}`, z = n.get(k) || 0; return z ? `<button data-monat="${k}" class="${M.monat === k ? 'an' : ''}" aria-pressed="${M.monat === k}" style="--viel:${Math.round(8 + 36 * Math.sqrt(z / max))}%" title="${nVideos(z)}">${z}</button>` : '<span class="nichts"></span>'; }).join('') + '</div>').join('')}</div>` +
        (M.monat ? `<p class="mt-kal-wahl"><b translate="no">${esc(M.monat.length === 4 ? M.monat : new Date(`${M.monat}-15`).toLocaleDateString(Sprache.ort, { month: 'long', year: 'numeric' }))}</b><button class="btn small" data-akt="monatWeg">Alle Monate zeigen</button></p>` : '');
    },
  };

  // ───────── Rechte Spalte: Angaben, Sterne, Schlagworte, Notiz ─────────
  const sterneHtml = n => `<div class="mt-sterne" role="group" aria-label="Sterne">${[1, 2, 3, 4, 5].map(k => `<button data-stern="${k}" class="${k <= n ? 'an' : ''}" aria-pressed="${k === n}" aria-label="${k === 1 ? '1 Stern' : `${k} Sterne`}" title="${k === n ? 'Nochmal klicken nimmt die Sterne weg' : `Taste ${k}`}">${svg('stern', true)}</button>`).join('')}</div>`;
  const knoepfe = (l, kurz = false) => {
    const da = l.some(e => lesbar(e) && !fehlt(e)), ok = l.some(e => !fehlt(e)), k = (akt, text, an = true, mehr = '', art = '') => `<button class="btn small${art}" data-akt="${akt}"${an ? '' : ' disabled'}${mehr}>${text}</button>`;
    return `<div class="mt-knoepfe">${k('verkleinern', 'Verkleinern', da, '', kurz ? ' vor' : ' mt-los')}${kurz ? '' : k('spielen', 'Abspielen', da)}${k('weitergeben', 'Öffnen in …', da, ' aria-haspopup="menu"')}${k('ordnen', 'Datei …', ok, ' aria-haspopup="menu"')}${kurz ? k('sammeln', 'Sammlung …', true, ' aria-haspopup="menu"') : ''}</div>`;
  };
  const sammelKnopf = '<button class="btn small" data-akt="sammeln" aria-haspopup="menu">In eine Sammlung …</button>';
  function maleRechts() {
    const n = $('#mt-rechts'), s = seite(), l = gewaehlte();
    const zu = !M.rechts || !!s.eigen || !M.merk.ordner.length;
    haupt.querySelector('.mt').classList.toggle('ohne-rechts', zu);
    if (zu) return;
    const e = l[0], wen = l.map(x => x.key).join('|');
    if (n.dataset.wen === wen && n.contains(document.activeElement) && document.activeElement.matches('input, textarea')) return; // beim Tippen nicht dazwischenfunken
    n.dataset.wen = wen;
    if (!l.length) { n.innerHTML = `<div class="mt-nichts">${svg('raster')}<b>Kein Video ausgewählt</b><p>Klick ein Video an, um es zu verkleinern, zu bewerten oder weiterzugeben. Ein Doppelklick spielt es ab.</p></div>`; return; }
    const worte = [...new Set(l.flatMap(x => merkVon(x).w || []))].filter(w => l.every(x => merkVon(x).w?.includes(w)));
    const wahl = `<div class="mt-worte">${worte.map(w => `<span class="mt-wort"><span translate="no">${esc(w)}</span><button data-wortweg="${esc(w)}" aria-label="Schlagwort entfernen" title="Entfernen">×</button></span>`).join('')}<input type="text" id="mt-wort" placeholder="Schlagwort dazu" list="mt-wortliste" spellcheck="false" maxlength="40" aria-label="Schlagwort dazu"></div><datalist id="mt-wortliste">${[...new Set(alle().flatMap(x => merkVon(x).w || []))].map(w => `<option value="${esc(w)}">`).join('')}</datalist>`;
    if (l.length > 1) {
      const st = l.every(x => merkVon(x).s === merkVon(e).s) ? merkVon(e).s || 0 : 0;
      n.innerHTML = `<section class="mt-block"><h3>${nVideos(l.length)}</h3><p class="hint">${fmtBytes(l.reduce((a, x) => a + x.s, 0))} · ${fmtDur(l.reduce((a, x) => a + x.d, 0))}</p>${knoepfe(l)}</section><section class="mt-block"><h3>Bewerten und merken</h3>${sterneHtml(st)}${wahl}<div>${sammelKnopf}</div></section>`;
      return;
    }
    const m = merkVon(e), i = e.i, b = M.bilder.get(e.k), pot = schaetze(e), fs = Fassung.zu(e);
    const reihe = (name, wert, roh = false) => wert ? `<div><dt>${name}</dt><dd${roh ? ' translate="no"' : ''}>${roh ? esc(wert) : wert}</dd></div>` : '';
    const ton = i?.audio?.length ? i.audio.map(a => wort(a.codec)).join(', ') : '';
    n.innerHTML = `<section class="mt-block mit-bild"><button class="mt-gross" data-akt="spielen"${lesbar(e) && !fehlt(e) ? '' : ' disabled'} aria-label="Abspielen">${b ? `<img src="${esc(fileUrl(b))}" alt="" data-k="${e.k}">` : `<img alt="" data-k="${e.k}">`}${svg('spiel', true)}</button>
      <div><h3 translate="no" class="mt-name">${esc(e.name)}</h3><p class="mt-kurz">${[tagKurz(e.t), e.d ? fmtTime(e.d, 0) : '', fmtBytes(e.s), bildWort(e)].filter(Boolean).join(' · ')}</p></div>
      ${e.f && !['wolke', 'arbeit'].includes(e.f) ? `<p class="mt-fehler">${zustand(e)}${e.f === 'leer' ? '' : `<small>${esc(grund(e.f))}</small>`}</p>` : ''}
      ${knoepfe(l)}${pot ? `<p class="mt-kurz" title="${esc(`Grobe Schätzung. ${pot.grund}`)}">Geschätzt: <span class="pot" data-pot="${pot.stufe}">${LOHNT[pot.stufe]}</span></p>` : ''}</section>
      ${fs.length > 1 ? `<section class="mt-block"><h3>Fassungen</h3><div class="mt-fassungen">${fs.map((x, j) => `<button data-geh="${esc(x.key)}"${x === e ? ' disabled' : ''}><span>${j ? 'Verkleinert' : 'Original'}</span><b>${fmtBytes(x.s)}</b><i translate="no">${esc(wort(x.i.codec))}</i></button>`).join('')}</div><button class="btn small" data-akt="vergleichen">Vergleichen</button></section>` : ''}
      <section class="mt-block"><h3>Bewerten und merken</h3><div class="mt-reihe2">${sterneHtml(m.s || 0)}<button class="icon mt-herz2${m.f ? ' an' : ''}" data-akt="favorit" aria-pressed="${!!m.f}" aria-label="Favorit" title="Favorit (F)">${svg('herz', !!m.f)}</button></div>${wahl}
      <textarea id="mt-notiz" rows="2" placeholder="${t('Notiz')}" spellcheck="false" aria-label="${t('Notiz')}" maxlength="2000">${esc(m.n || '')}</textarea><div>${sammelKnopf}</div></section>
      <details class="more mt-block mt-mehr"${M.mehr ? ' open' : ''}><summary>Alle Angaben</summary><dl>${reihe('Aufnahme', new Date(e.t).toLocaleString(Sprache.ort, { dateStyle: 'medium', timeStyle: 'short' }), true)}${reihe('Länge', e.d ? fmtTime(e.d, 0) : '')}${reihe('Größe', fmtBytes(e.s))}${i ? reihe('Bild', `${e.b} × ${e.h} · ${de(i.fps, i.fps % 1 ? 2 : 0)} fps${i.hdr ? ' · HDR' : ''}`) + reihe('Format', `${wort(i.codec)}${ton ? ` · ${ton}` : ''}`, true) + reihe('Datenrate', i.bitrate ? `${de(i.bitrate / 1e6)} Mbit/s` : '') : ''}
      ${reihe('Ordner', e.ordner, true)}${reihe('Gesehen', m.g ? tagKurz(m.g) : '')}</dl></details>`;
  }

  // ───────── Kleine Fenster ─────────
  const dlg = (nr, breit = false) => { const d = Object.assign(document.createElement('dialog'), { className: `dlg${breit ? ' wide' : ''}`, id: nr }); d.setAttribute('aria-labelledby', `${nr}-titel`); document.body.append(d); d.addEventListener('click', ev => { if (ev.target.closest('[data-close]')) d.close(); }); return d; };
  const dText = dlg('dlg-mt-text');
  /** Ein Wort oder Name erfragen; null = abgebrochen. */
  function frageText({ titel, name, wert = '', ok = 'Speichern' }) {
    dText.innerHTML = `<form method="dialog"><h2 id="dlg-mt-text-titel">${titel}</h2><input type="text" class="mt-textfeld" maxlength="60" spellcheck="false" aria-label="${name}" placeholder="${name}"><div class="dlg-foot"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn primary" value="ok">${ok}</button></div></form>`;
    const f = dText.querySelector('input');
    f.value = wert;
    dText.returnValue = '';
    dText.showModal();
    f.select();
    return new Promise(r => dText.addEventListener('close', () => r(dText.returnValue === 'ok' && f.value.trim() ? f.value.trim() : null), { once: true }));
  }

  // ───────── Übergaben an andere Bereiche ─────────
  const brauchbar = l => l.filter(e => lesbar(e) && !fehlt(e));
  async function verkleinern(l) {
    l = brauchbar(l);
    if (!l.length) return;
    await addPaths(l.map(e => e.p));
    toast(l.length === 1 ? 'Das Video steht in der Warteschlange.' : `${de(l.length, 0)} Videos stehen in der Warteschlange.`, false, { label: 'Zur Warteschlange', fn: () => zeigeAnsicht('video') });
  }
  function weitergeben(l, x, y, taste) {
    const gut = brauchbar(l), viele = gut.length > 1;
    menu(x, y, [
      { label: 'Wunschgröße', off: !gut.length, fn: () => { zeigeAnsicht('groesse'); ansicht().ablegen(gut.map(e => e.p)); } }, '-',
      { label: 'Im Explorer zeigen', off: viele, fn: () => invoke('reveal', { path: l[0].p }) }, { label: 'Mit dem Standardprogramm öffnen', off: viele, fn: () => invoke('open_file', { path: l[0].p }) },
      { label: 'Kopieren (Strg+C)', fn: () => inAblage(l) }, viele ? null : { label: 'Pfad kopieren', fn: () => navigator.clipboard.writeText(l[0].p).then(() => toast('Pfad kopiert.')).catch(e => toast(e, true)) }], taste);
  }
  const inAblage = l => invoke('copy_files', { paths: l.map(e => e.p) }).then(() => toast(`${nVideos(l.length)} kopiert. Einfügen geht mit Strg+V, zum Beispiel im Explorer.`)).catch(e => toast(e, true));
  const vergleiche = (a, b) => openCompare({ a: a.p, b: b.p, fpsA: a.i.fps || 30, sizeA: a.s, sizeB: b.s, title: `${a.name} ↔ ${b.name}`, t: a.d * 0.3 });

  // ───────── Sammlungen ─────────
  function sammeln(l, x, y, taste) {
    const ids = l.map(id), jetzt = M.seite.startsWith('sammlung:') ? M.seite.slice(9) : '';
    const dazu = c => { setzeTeil('sammlungen', M.merk.sammlungen.map(s => s.id === c ? { ...s, l: [...new Set([...s.l, ...ids])] } : s)); neuRechnen(); toast(`In „${M.merk.sammlungen.find(s => s.id === c).name}“ aufgenommen.`); };
    menu(x, y, [...M.merk.sammlungen.filter(c => c.id !== jetzt).map(c => ({ label: c.name, fn: () => dazu(c.id) })), '-', { label: 'Neue Sammlung …', fn: async () => {
      const name = await frageText({ titel: 'Neue Sammlung', name: 'Name der Sammlung', ok: 'Anlegen' });
      if (!name) return;
      const neu = { id: `s${Date.now().toString(36)}`, name, l: ids };
      setzeTeil('sammlungen', [...M.merk.sammlungen, neu]);
      neuRechnen();
      toast(`Sammlung „${name}“ angelegt.`);
    } }, jetzt && { label: 'Aus dieser Sammlung nehmen', fn: () => { const weg = new Set(l.flatMap(e => [id(e), ...(e.v || [])])); setzeTeil('sammlungen', M.merk.sammlungen.map(s => s.id === jetzt ? { ...s, l: s.l.filter(k => !weg.has(k)) } : s)); neuRechnen(); } }], taste);
  }
  async function sucheMerken() {
    const name = await frageText({ titel: 'Suche speichern', name: 'Name der Suche', wert: M.q });
    if (!name) return;
    setzeTeil('suchen', [...M.merk.suchen.filter(s => s.name !== name), { name, q: M.q, F: { ...M.F }, sort: M.sort, ab: M.ab, seite: M.seite }]);
    neuRechnen();
    toast(`Suche „${name}“ gespeichert.`);
  }
  function nimmSuche(s) {
    Object.assign(M, { q: String(s.q || ''), F: isObj(s.F) ? { ...s.F } : {}, sort: SORT[s.sort] ? s.sort : M.sort, ab: !!s.ab, filterAuf: aktiv(isObj(s.F) ? s.F : {}) > 0 });
    zeigeSeite(gibtEs(s.seite) ? s.seite : 'alle');
  }
  const gibtEs = s => typeof s === 'string' && (Object.hasOwn(SEITEN, s) || s.startsWith('ordner:') && M.merk.ordner.some(o => pathKey(s.slice(7)).startsWith(pathKey(o))) || s.startsWith('wort:') || M.merk.sammlungen.some(c => s === `sammlung:${c.id}`));

  // ───────── Abspieler ─────────
  const Spieler = (() => {
    const kiste = () => $('#mt-spieler'), TEMPO = [0.5, 1, 1.25, 1.5, 2];
    let v = null, l = [], i = -1, e = null, gemerkt = 0, kopie = null, anteil = 0, start = 0, leiser = 0;
    let pegel = 1; // eingestellte Lautstärke; beim Überblenden ist v.volume kurz etwas anderes
    let ab = null; // nur für den nächsten Clip: ab dieser Sekunde statt der gemerkten Stelle
    let lauf = null, quelle = null; // lauf = { folge, misch } beim Durchlaufen; quelle() liefert den nächsten Clip bei „Überrasch mich“
    let wart = null, blende = null; // wart = { e, n, da }: der nächste Clip liegt schon im zweiten Bild bereit
    const BLENDE = .8, ruhig = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    function baue() {
      kiste().innerHTML = `<div class="mt-buehne"><video playsinline></video><video playsinline class="wartet"></video><div class="mt-sp-text" hidden></div></div><div class="mt-sp-leiste">
        <input type="range" id="mt-sp-t" min="0" max="1000" step="1" value="0" aria-label="Stelle im Video"><div class="mt-sp-zeile">
        <button class="icon" data-sp="rueck" title="Voriges Video (P)" aria-label="Voriges Video">${svg('rueck', true)}</button><button class="icon play" data-sp="los" title="Abspielen / Pause (Leertaste)" aria-label="Abspielen / Pause"></button><button class="icon" data-sp="vor" title="Nächstes Video (N)" aria-label="Nächstes Video">${svg('vor', true)}</button>
        <button class="icon" data-sp="wuerfel" title="Überrasch mich (U)" aria-label="Überrasch mich">${svg('wuerfel')}</button><button class="icon" data-sp="misch" title="Mischen (S)" aria-label="Mischen" hidden>${svg('misch')}</button>
        <span class="mt-sp-zeit"></span><span class="mt-sp-lauf" hidden></span><b class="mt-sp-name" translate="no"></b><span class="mt-sp-sterne"></span>
        <label class="mt-sp-weiter" title="Am Ende gleich das nächste Video der Liste abspielen"><input type="checkbox" id="mt-sp-auto"><span>Danach das nächste</span></label>
        <select id="mt-sp-tempo" aria-label="Tempo">${TEMPO.map(x => `<option value="${x}">${de(x, x % 1 ? (x * 10 % 1 ? 2 : 1) : 0)}×</option>`).join('')}</select>
        <button class="icon" data-sp="stumm" title="Ton an / aus (M)" aria-label="Ton an / aus"></button><input type="range" id="mt-sp-laut" min="0" max="100" aria-label="Lautstärke">
        <button class="icon" data-sp="voll" title="Vollbild (F)" aria-label="Vollbild">${svg('voll')}</button><button class="btn small" data-sp="zu" title="Esc">Schließen</button></div></div>`;
      v = kiste().querySelector('video');
      const w = M.merk.wahl || {};
      v.volume = pegel = clamp(w.laut ?? 1, 0, 1);
      $('#mt-sp-tempo').value = '1';
      for (const n of kiste().querySelectorAll('video')) haenge(n);
      $('#mt-sp-t').addEventListener('input', ev => { v.currentTime = ev.target.value / 1000 * dauer(); });
      $('#mt-sp-laut').addEventListener('input', ev => { v.muted = false; lautAuf(ev.target.value / 100); });
      $('#mt-sp-laut').addEventListener('change', () => { M.merk.wahl.laut = pegel; merkeWahl(); });
      $('#mt-sp-auto').addEventListener('change', ev => { if (!ev.target.checked) wartWeg(); if (lauf) return; M.merk.wahl.auto = ev.target.checked; merkeWahl(); });
      $('#mt-sp-tempo').addEventListener('change', ev => { v.playbackRate = +ev.target.value; });
      kiste().querySelector('.mt-buehne').addEventListener('click', ev => { if (ev.detail === 1) los(); });
      kiste().querySelector('.mt-buehne').addEventListener('dblclick', () => { los(); voll(); });
      kiste().addEventListener('click', ev => { const b = ev.target.closest('[data-sp]'), s = ev.target.closest('[data-stern]'); if (b) ({ rueck: () => zu(i - 1), vor: () => zu(i + 1), los, stumm, voll, zu: schliesse, wuerfel, misch: mische })[b.dataset.sp](); else if (s) sterne(+s.dataset.stern); });
      kiste().addEventListener('pointermove', regt);
    }
    /** Beide Bilder bekommen dieselben Ohren; gehört wird nur auf das, was gerade läuft. */
    function haenge(n) {
      const an = (x, fn) => n.addEventListener(x, () => { if (n === v) fn(); });
      an('error', ersatz);
      an('loadedmetadata', () => { if (!v.videoWidth) return ersatz(); text(''); if (start > 0) v.currentTime = start; start = 0; v.playbackRate = +$('#mt-sp-tempo').value; v.play().catch(() => {}); male(); });
      for (const x of ['play', 'pause', 'volumechange', 'seeked']) an(x, () => { male(); if (x === 'pause') merke(); });
      an('timeupdate', () => { male(); if (Date.now() - gemerkt > 10000) merke(); uebergang(); });
      an('ended', () => { setzeMerk([e], { o: 0, x: true }, true); if ($('#mt-sp-auto').checked) zu(i + 1) || male(); });
      n.addEventListener('canplay', () => { if (wart?.n === n) wart.da = n.videoWidth > 0; });
    }
    const lautAuf = x => { pegel = clamp(x, 0, 1); if (!blende) v.volume = pegel; male(); };
    // ── Weicher Übergang: Kurz vor dem Ende lädt das zweite Bild den nächsten Clip und wird über das erste geblendet.
    // Klappt das nicht (Format, zu kurz, wenig Bewegung gewünscht), folgt der nächste Clip einfach ohne Blende.
    function leere(n) { n.pause(); n.removeAttribute('src'); n.load(); n.style.opacity = ''; n.className = 'wartet'; }
    function wartWeg() { if (wart) leere(wart.n); wart = null; }
    function uebergang() {
      if (!e || blende || v.paused || ruhig() || !$('#mt-sp-auto').checked) return;
      const rest = (dauer() - v.currentTime) / v.playbackRate;
      if (rest > 6) return;
      const x = naechster();
      if (wart && wart.e !== x) wartWeg();
      if (!wart && x && x.d >= 3 && dauer() >= 3) {
        const n = [...kiste().querySelectorAll('video')].find(q => q !== v);
        wart = { e: x, n, da: false };
        n.preload = 'auto'; n.volume = 0; n.src = mediaUrl(x.p, `${x.s}-${x.m}`);
      }
      if (wart?.da && rest <= BLENDE) blendeUeber(Math.max(.25, rest));
    }
    function blendeUeber(s) {
      const alt = v, n = wart.n, laut0 = alt.volume, t0 = performance.now();
      setzeMerk([e], { o: 0, x: true }, true);
      v = n; n.className = 'oben'; n.style.opacity = 0; n.muted = alt.muted; n.playbackRate = alt.playbackRate;
      i++; e = wart.e; kopie = null; start = 0; wart = null;
      setzeMerk([e], { g: Date.now() }, true);
      const schritt = () => { const k = clamp((performance.now() - t0) / s / 1000, 0, 1); n.style.opacity = k; n.volume = pegel * k; alt.volume = laut0 * (1 - k); if (k === 1) blende.fertig(); };
      blende = { uhr: setInterval(schritt, 30), fertig() { clearInterval(blende.uhr); blende = null; n.style.opacity = ''; n.className = ''; n.volume = pegel; leere(alt); } };
      n.play().catch(() => {});
      male();
    }
    /** Der Clip nach diesem. Bei „Überrasch mich“ wird er erst jetzt gezogen und an die Liste gehängt. */
    function naechster() { if (!l[i + 1] && quelle) { const x = quelle(); if (x) l.push(x); } return l[i + 1]; }
    /** Von hier an Zufall: Was schon lief, bleibt mit P erreichbar. */
    function wuerfel() {
      const q = quelle || zieher(), x = q();
      if (!x) return toast('Mehr Clips zum Überraschen gibt es hier nicht.');
      if (lauf) laufEnde();
      l = l.slice(0, i + 1);
      quelle = q;
      l.push(x);
      zu(l.length - 1);
    }
    function laufEnde() { lauf = null; $('#mt-sp-auto').checked = !!M.merk.wahl?.auto; }
    /** Mischt, was noch kommt. Ausgeschaltet geht es in der alten Reihenfolge weiter. */
    function mische() {
      if (!lauf) return;
      lauf.misch = !lauf.misch;
      wartWeg();
      if (lauf.misch) l = [...l.slice(0, i + 1), ...durcheinander(l.slice(i + 1))]; else { l = lauf.folge; i = l.indexOf(e); }
      male();
    }
    const dauer = () => Number.isFinite(v.duration) && v.duration > 0 ? v.duration : e?.d || 1;
    /** Im Vollbild verschwinden Leiste und Zeiger nach zwei Sekunden Ruhe. */
    function regt() { kiste().classList.remove('ruht'); clearTimeout(regt.uhr); regt.uhr = setTimeout(() => { if (document.fullscreenElement && !v.paused) kiste().classList.add('ruht'); }, 2000); }
    function text(x) { const n = kiste().querySelector('.mt-sp-text'); n.hidden = !x; n.innerHTML = x; }
    /** `alle`: nacheinander durchlaufen, auf Wunsch gemischt. `von`: Quelle für „Überrasch mich“, dann ist die Liste nur der Anfang. */
    function auf(liste, nr, { alle = false, misch = false, von = null, stelle = null } = {}) {
      if (!v) baue();
      l = liste.filter(x => lesbar(x) && !fehlt(x));
      const k = alle ? l.length ? 0 : -1 : l.indexOf(liste[nr]);
      if (k < 0) return toast(liste[nr] ? `Das lässt sich nicht abspielen: ${zustand(liste[nr])}` : 'Hier ist kein Video zum Abspielen.', true);
      if (blende) blende.fertig();
      quelle = von; lauf = null;
      $('#mt-sp-auto').checked = alle || !!M.merk.wahl?.auto;
      if (alle) { lauf = { folge: l, misch }; if (misch) l = durcheinander(l); }
      kiste().hidden = false;
      haupt.querySelector('.mt').classList.add('spielt');
      i = -1; e = null; ab = stelle;
      zu(k);
      kiste().querySelector('[data-sp=los]').focus({ preventScroll: true });
    }
    /** Zum k-ten Video der Liste; false = da ist keins. */
    function zu(k) {
      if (k === i + 1 && k > 0) naechster();
      if (!l[k]) return false;
      merke();
      if (blende) blende.fertig();
      wartWeg();
      i = k; e = l[k]; kopie = null;
      const m = merkVon(e);
      const genau = ab !== null;
      start = genau ? Math.min(ab, Math.max(0, e.d - .5)) : !lauf && angefangen(m) && m.o < e.d - 5 ? m.o : 0;
      ab = null;
      setzeMerk([e], { g: Date.now() }, true);
      text('<div class="spinner"></div>');
      v.src = mediaUrl(e.p, `${e.s}-${e.m}`);
      if (start && !genau) toast(`Weiter bei ${fmtTime(start, 0)}`, false, { label: 'Von vorn', fn: () => { v.currentTime = 0; } });
      male();
      return true;
    }
    /** Kann das Fenster die Datei nicht zeigen, baut das Programm eine kleine Kopie zum Ansehen (wie in „Verkleinern“). */
    function ersatz() {
      if (!e || !v.getAttribute('src')) return;
      const x = e;
      if (kopie) { v.removeAttribute('src'); return gehtNicht(x); }
      kopie = 'baut'; anteil = 0;
      v.removeAttribute('src');
      fortschritt();
      invoke('make_proxy', { path: x.p }).then(q => { if (e !== x) return; kopie = q; v.src = mediaUrl(q, x.s); })
        .catch(f => { if (e !== x || /Abgebrochen/.test(f)) return; kopie = null; log(x.name, `Vorschau nicht möglich: ${f}`); gehtNicht(x); });
    }
    /** Beim Durchlaufen hält ein Clip, der nicht geht, die anderen nicht auf. */
    function gehtNicht(x) {
      text('<strong>Dieses Video lässt sich hier nicht abspielen.</strong>');
      if (lauf && $('#mt-sp-auto').checked) setTimeout(() => { if (e === x && lauf) zu(i + 1); }, 1500);
    }
    const fortschritt = () => text(`<div class="spinner"></div><strong>Vorschau wird vorbereitet</strong><span>${Math.round(anteil * 100)} % – diese Datei kann das Fenster nicht direkt abspielen</span>`);
    listen('proxy-progress', q => { if (kopie === 'baut' && e?.p === q.path) { anteil = q.fraction; fortschritt(); } });
    function merke() {
      if (!e || !v?.getAttribute('src') || v.ended || !(v.currentTime > 0)) return;
      gemerkt = Date.now();
      const z = v.currentTime, d = dauer();
      if (d < 20) return; // Kurzes sieht man von vorn
      const m = z > d - Math.max(3, d * .03) ? { o: 0, x: true } : { o: Math.round(z), x: false };
      if (z > 3 && merkVon(e).o !== m.o) setzeMerk([e], m, true);
    }
    function male() {
      if (!e) return; // „pause“ kommt erst nach dem Schließen
      const b = kiste().querySelector('[data-sp=los]'), d = dauer(), r = $('#mt-sp-t');
      const zeichen = v.paused ? 'spiel' : 'pause';
      if (b.dataset.z !== zeichen) { b.dataset.z = zeichen; b.innerHTML = svg(zeichen, true); }
      if (document.activeElement !== r || !r.matches(':active')) r.value = v.currentTime / d * 1000;
      r.style.setProperty('--at', `${v.currentTime / d * 100}%`);
      r.setAttribute('aria-valuetext', fmtTime(v.currentTime, 0));
      kiste().querySelector('.mt-sp-zeit').textContent = `${fmtTime(v.currentTime, 0)} / ${fmtTime(d, 0)}`;
      const n = kiste().querySelector('.mt-sp-name');
      if (n.textContent !== e.name) { n.textContent = e.name; n.title = e.p; }
      const s = kiste().querySelector('.mt-sp-sterne'), z = `${e.key}|${merkVon(e).s || 0}`;
      if (s.dataset.z !== z) { s.dataset.z = z; s.innerHTML = sterneHtml(merkVon(e).s || 0); }
      const t = kiste().querySelector('[data-sp=stumm]'), leise = v.muted || !pegel, tz = leise ? 'stumm' : 'ton';
      if (t.dataset.z !== tz) { t.dataset.z = tz; t.innerHTML = svg(tz); }
      $('#mt-sp-laut').value = v.muted ? 0 : pegel * 100;
      $('#mt-sp-laut').style.setProperty('--at', `${v.muted ? 0 : pegel * 100}%`);
      kiste().querySelector('[data-sp=rueck]').disabled = !l[i - 1];
      kiste().querySelector('[data-sp=vor]').disabled = !l[i + 1] && !quelle;
      const w = kiste().querySelector('.mt-sp-lauf'), wo = lauf && l.length > 1 ? `${i + 1} von ${l.length}` : '';
      if (w.textContent !== Sprache.t(wo)) { w.textContent = wo; w.hidden = !wo; }
      const mi = kiste().querySelector('[data-sp=misch]');
      mi.hidden = !lauf || l.length < 3; mi.classList.toggle('on', !!lauf?.misch); mi.setAttribute('aria-pressed', !!lauf?.misch);
    }
    function los() { if (!v.getAttribute('src')) return; if (v.paused) v.play().catch(() => {}); else v.pause(); }
    function stumm() { v.muted = !v.muted; }
    function laut(d) { v.muted = false; lautAuf(pegel + d); clearTimeout(leiser); leiser = setTimeout(() => { M.merk.wahl.laut = pegel; merkeWahl(); }, 400); }
    function sterne(k) { setzeMerk([e], { s: merkVon(e).s === k ? 0 : k }, true); male(); }
    const voll = () => document.fullscreenElement ? document.exitFullscreen() : kiste().requestFullscreen().catch(x => toast(x, true));
    function schliesse() {
      if (!offen()) return;
      merke();
      if (document.fullscreenElement) document.exitFullscreen();
      const war = e;
      if (blende) blende.fertig();
      wartWeg();
      leere(v); v.className = '';
      e = lauf = quelle = null;
      kiste().hidden = true;
      haupt.querySelector('.mt').classList.remove('spielt');
      neuRechnen();
      const k = M.liste.indexOf(war);
      if (k >= 0) { waehle([war.key], war.key); zeigeNr(k); }
      feld?.focus({ preventScroll: true });
    }
    const offen = () => !!v && !kiste().hidden;
    function taste(ev) {
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return false;
      const spring = d => { v.currentTime = clamp(v.currentTime + d, 0, dauer()); }, k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key, bild = 1 / (e?.i?.fps || 30);
      if (k === 'Enter' && ev.target.closest('button')) return false;
      const f = { ' ': los, k: los, ArrowLeft: () => spring(ev.shiftKey ? -30 : -5), ArrowRight: () => spring(ev.shiftKey ? 30 : 5), j: () => spring(-10), l: () => spring(10), ArrowUp: () => laut(.05), ArrowDown: () => laut(-.05), ',': () => { v.pause(); spring(-bild); }, '.': () => { v.pause(); spring(bild); },
        Home: () => { v.currentTime = 0; }, End: () => { v.currentTime = dauer() - 1; }, m: stumm, u: wuerfel, s: mische, f: voll, F11: voll, n: () => zu(i + 1), p: () => zu(i - 1), PageDown: () => zu(i + 1), PageUp: () => zu(i - 1), Escape: schliesse }[k] || (/^[1-5]$/.test(k) && (() => sterne(+k)));
      if (!f) return false;
      f();
      regt();
      return true;
    }
    return { auf, wuerfel, schliesse, offen, taste, ruhe: () => { if (offen()) v.pause(); }, get video() { return v; }, get datei() { return e; }, get stand() { return { i, l, lauf, quelle, blende: !!blende, wart, pegel }; } };
  })();

  // ───────── Seite „Speicherplatz“ ─────────
  /** Rechtecke, deren Fläche zur Größe passt, möglichst quadratisch (Treemap). `l` absteigend sortiert, mit `s`. → [{ x, y, w, h, z }] */
  function flaechen(l, W, H) {
    const summe = l.reduce((a, z) => a + z.s, 0), raus = [];
    if (!(summe > 0) || !(W > 0) || !(H > 0)) return raus;
    const f = W * H / summe;
    let x = 0, y = 0, w = W, h = H, i = 0;
    while (i < l.length) {
      const kante = Math.min(w, h);
      let a = 0, n = 0, bester = Infinity;
      while (i + n < l.length) { // Reihe verlängern, solange die Rechtecke dadurch quadratischer werden
        const s = a + l[i + n].s * f, dicke = s / kante, schlimm = Math.max(...[l[i].s * f, l[i + n].s * f].map(q => { const lang = q / dicke; return Math.max(lang / dicke, dicke / lang); }));
        if (schlimm > bester) break;
        bester = schlimm; a = s; n++;
      }
      const dicke = a / kante;
      let q = 0;
      for (const z of l.slice(i, i + n)) { const lang = z.s * f / dicke; raus.push(w >= h ? { x, y: y + q, w: dicke, h: lang, z } : { x: x + q, y, w: lang, h: dicke, z }); q += lang; }
      if (w >= h) { x += dicke; w -= dicke; } else { y += dicke; h -= dicke; }
      i += n;
    }
    return raus;
  }
  const Platz = (() => {
    const KURZ = 8; // so viele Zeilen, bis man „Alle zeigen“ klickt
    let zoom = '', tab = 'lohnt', ganz = false, wahl = new Set(), laufwerke = [];
    const wurzeln = () => M.merk.ordner.filter(o => !M.merk.ordner.some(x => x !== o && pathKey(o).startsWith(`${pathKey(x).replace(/\\$/, '')}\\`)));
    function teile() {
      const m = new Map(), dazu = (k, name, pfad, e) => { const z = m.get(k) || { name, pfad, s: 0, n: 0 }; z.s += e.s; z.n++; m.set(k, z); };
      if (!zoom) for (const o of wurzeln()) { for (const e of M.da.values()) if (inOrdner(e, o)) dazu(o, basename(o) || o, o, e); }
      else {
        const kurz = zoom.replace(/\\$/, '').length;
        for (const e of M.da.values()) if (inOrdner(e, zoom)) { const u = e.ordner.slice(kurz + 1).split('\\')[0]; dazu(u, u || '', u ? `${zoom.replace(/\\$/, '')}\\${u}` : '', e); }
      }
      return [...m.values()].filter(z => z.s > 0).sort((a, b) => b.s - a.s);
    }
    const inListe = () => new Set(state.files.map(f => pathKey(f.path)));
    function lohnt() {
      const da = inListe();
      return alle().filter(e => lesbar(e) && !fehlt(e) && !da.has(e.key) && ['viel', 'wenig'].includes(schaetze(e)?.stufe) && !klein(e)).sort((a, b) => Potenzial.gewinn(alsAuftrag(b)) - Potenzial.gewinn(alsAuftrag(a)));
    }
    async function male() {
      const w = wurzeln();
      if (zoom && !w.some(o => pathKey(zoom).startsWith(pathKey(o)))) zoom = '';
      if (!zoom && w.length === 1) zoom = w[0];
      const alt = $('#mt-platz')?.scrollTop || 0;
      $('#mt-inhalt').innerHTML = `<div class="mt-eigen" id="mt-platz"><section><h3>Laufwerke</h3><div class="mt-laufwerke" id="mt-laufwerke">${laufwerkeHtml()}</div></section><section id="mt-platz-liste"></section><section><div class="mt-karte-kopf"><h3>Wo liegt am meisten?</h3><div class="mt-pfad" id="mt-pfad"></div></div><div class="mt-flaechen" id="mt-flaechen"></div></section></div>`;
      karte(); maleListe();
      $('#mt-platz').scrollTop = alt;
      const l = [...new Set(alle().map(e => driveOf(e.p)))].sort();
      try { laufwerke = await ruf('platz', { pfade: l }); } catch (x) { return log('Mediathek', String(x)); }
      if ($('#mt-laufwerke')) $('#mt-laufwerke').innerHTML = laufwerkeHtml();
    }
    const laufwerkeHtml = () => laufwerke.map(d => {
      const hier = alle().reduce((a, e) => a + (driveOf(e.p) === d.pfad ? e.s : 0), 0);
      if (!d.da) return `<div><b translate="no">${esc(d.pfad)}</b><span>Gerade nicht erreichbar</span></div>`;
      const voll = d.gesamt - d.frei, eng = d.frei < d.gesamt * .1;
      return `<div><b translate="no">${esc(d.pfad)}</b><span class="${eng ? 'eng' : ''}">${fmtBytes(d.frei)} frei von ${fmtBytes(d.gesamt)}</span><div class="mt-balken"><i class="rest" style="width:${voll / d.gesamt * 100}%"></i><i style="width:${Math.min(voll, hier) / d.gesamt * 100}%"></i></div><small>Videos der Mediathek: ${fmtBytes(hier)}</small></div>`;
    }).join('');
    function karte() {
      const n = $('#mt-flaechen');
      if (!n) return;
      const l = teile(), summe = l.reduce((a, z) => a + z.s, 0), gross = l.filter((z, i) => i < 60 && z.s > summe * .002), rest = l.slice(gross.length);
      if (rest.length) gross.push({ name: `${rest.length} kleinere Ordner`, pfad: '', rest: true, s: rest.reduce((a, z) => a + z.s, 0), n: rest.reduce((a, z) => a + z.n, 0) });
      gross.sort((a, b) => b.s - a.s);
      const W = n.clientWidth, H = n.clientHeight;
      n.innerHTML = flaechen(gross, W, H).map(({ x, y, w, h, z }) => {
        const name = z.rest ? z.name : z.name ? eigen(z.name) : 'Dateien direkt hier', stark = Math.round(6 + 32 * Math.sqrt(z.s / gross[0].s));
        return `<button style="left:${x}px;top:${y}px;width:${Math.max(0, w - 2)}px;height:${Math.max(0, h - 2)}px;--stark:${stark}%"${z.pfad ? ` data-zoom="${esc(z.pfad)}"` : ' class="fest" disabled'} title="${esc(z.name || t('Dateien direkt hier'))}\n${fmtBytes(z.s)} · ${nVideos(z.n)}">${w > 64 && h > 36 ? `<b>${name}</b><span>${fmtBytes(z.s)}</span>` : ''}</button>`;
      }).join('') || '<p class="hint">Hier liegt noch nichts.</p>';
      const w = wurzeln().find(o => zoom && pathKey(zoom).startsWith(pathKey(o))), teil = [];
      if (w) { teil.push([w, basename(w) || w]); let p0 = w.replace(/\\$/, ''); for (const x of zoom.slice(p0.length + 1).split('\\').filter(Boolean)) { p0 += `\\${x}`; teil.push([p0, x]); } }
      $('#mt-pfad').innerHTML = (wurzeln().length > 1 ? `<button data-zoom=""${zoom ? '' : ' disabled'}>Alle Ordner</button>` : '') + teil.map(([pf, name]) => `<button data-zoom="${esc(pf)}"${pf === zoom ? ' disabled' : ''}>${eigen(name)}</button>`).join('') + (zoom ? `<span class="spacer"></span><button class="btn small" data-seite="${esc(`ordner:${zoom}`)}">Videos zeigen</button>` : '');
    }
    function maleListe() {
      const n = $('#mt-platz-liste');
      if (!n) return;
      const gross = tab === 'gross', l = gross ? alle().sort((a, b) => b.s - a.s) : lohnt(), zeigen = l.slice(0, ganz ? 100 : KURZ), geht = ['smart', 'simple'].includes(S.mode);
      for (const k of wahl) if (!l.some(e => e.key === k)) wahl.delete(k);
      const an = l.filter(e => wahl.has(e.key));
      n.innerHTML = `<div class="mt-karte-kopf"><div class="seg tight" role="group" aria-label="Liste"><button data-platztab="lohnt" class="${gross ? '' : 'on'}" aria-pressed="${!gross}">Lohnt sich zu verkleinern</button><button data-platztab="gross" class="${gross ? 'on' : ''}" aria-pressed="${gross}">Größte Dateien</button></div><span class="spacer"></span>
        ${l.length ? `<button class="btn small" data-akt="platzAlle">${an.length ? 'Auswahl aufheben' : 'Alle auswählen'}</button><button class="btn small vor" data-akt="platzLos"${an.length ? '' : ' disabled'}>${an.length ? `${nVideos(an.length)} verkleinern (${fmtBytes(an.reduce((a, e) => a + e.s, 0))})` : 'Verkleinern'}</button>` : ''}</div>
        <p class="hint">${gross ? `Die größten von ${nVideos(l.length)}.` : !geht ? 'Geschätzt wird nur, wenn bei „Verkleinern“ als Art „Smart 2-Pass“ oder „Encoden“ eingestellt ist.' : l.length ? `Grobe Schätzung mit den Einstellungen aus „Verkleinern“, die größte Ersparnis zuerst. ${nVideos(l.length)}, zusammen ${fmtBytes(l.reduce((a, e) => a + e.s, 0))}.` : 'Gerade gibt es nichts, was sich nach der Schätzung lohnt.'}</p>
        <div class="mt-tabelle">${zeigen.map(e => { const s = schaetze(e); return `<label class="mt-tz"><input type="checkbox" data-platzwahl="${esc(e.key)}"${wahl.has(e.key) ? ' checked' : ''}><span class="mt-tz-name"><b translate="no" title="${esc(e.p)}">${esc(e.name)}</b><small translate="no">${esc(e.ordner)}</small></span><span>${bildWort(e)} ${eigen(wort(e.i?.codec))}</span><span>${e.d ? fmtTime(e.d, 0) : '–'}</span><b>${fmtBytes(e.s)}</b>${s ? `<span class="pot" data-pot="${s.stufe}" title="${esc(`Grobe Schätzung. ${s.grund}`)}">${LOHNT[s.stufe]}</span>` : '<span></span>'}</label>`; }).join('')}</div>${l.length > zeigen.length && !ganz ? `<button class="btn small mt-mehr-zeilen" data-akt="platzGanz">Mehr zeigen</button>` : ''}${l.length > 100 && ganz ? `<p class="hint">Gezeigt sind die ersten 100. „Alle auswählen“ gilt für alle ${de(l.length, 0)}.</p>` : ''}`;
    }
    return { male, karte, zoome(z) { zoom = z; karte(); }, reiter(x) { tab = x; ganz = false; wahl.clear(); maleListe(); }, ganz() { ganz = true; maleListe(); }, waehle(k, an) { an ? wahl.add(k) : wahl.delete(k); maleListe(); $(`[data-platzwahl="${CSS.escape(k)}"]`)?.focus(); },
      alle() { if (wahl.size) wahl.clear(); else (tab === 'gross' ? alle().filter(lesbar) : lohnt()).forEach(e => wahl.add(e.key)); maleListe(); }, async los() { const l = [...wahl].map(k => M.da.get(k)).filter(Boolean); wahl.clear(); await verkleinern(l); maleListe(); } };
  })();

  // ───────── Seite „Doppelte Videos“ (dazu Original und verkleinerte Fassung) ─────────
  const Gleiche = (() => {
    let inhalt = null, lauf = 0, wahl = new Set(), stand = 0;
    const genau = () => { const m = new Map(); for (const e of alle()) if (echt(e.k) && !fehlt(e)) { const g = m.get(e.k); if (g) g.push(e); else m.set(e.k, [e]); } return [...m.values()].filter(g => g.length > 1).map(g => g.sort((a, b) => a.t - b.t || a.p.length - b.p.length)); };
    const belegt = g => g.slice(1).reduce((a, e) => a + e.s, 0);
    const gruppeHtml = (g, art) => `<div class="mt-paar">${g.map((e, j) => `<label class="mt-tz"><input type="checkbox" data-gleich="${esc(e.key)}"${wahl.has(e.key) ? ' checked' : ''}><span class="mt-tz-name"><b translate="no" title="${esc(e.p)}">${esc(e.name)}</b><small translate="no">${esc(e.ordner)}</small></span><span>${art === 'fassung' ? (j ? 'Verkleinert' : 'Original') : ''}</span><span>${bildWort(e)} ${eigen(wort(e.i?.codec))}</span><b>${fmtBytes(e.s)}</b></label>`).join('')}${g[0].k === g[1].k ? '' : `<button class="btn small" data-paar="${esc(g[0].key)}|${esc(g[1].key)}">Vergleichen</button>`}</div>`;
    const block = (titel, text, l, art, knopf = '') => `<section><div class="mt-karte-kopf"><h3>${titel}</h3><span class="spacer"></span>${knopf}</div><p class="hint">${text}</p>${l.slice(0, 100).map(g => gruppeHtml(g, art)).join('')}${l.length > 100 ? `<p class="hint">Gezeigt sind die ersten 100 von ${de(l.length, 0)}.</p>` : ''}</section>`;
    function male() {
      const a = genau().sort((x, y) => belegt(y) - belegt(x)), b = Fassung.alle().filter(g => g.every(e => !fehlt(e))), alt = $('#mt-gleich')?.scrollTop || 0;
      inhalt = inhalt?.map(g => g.filter(e => M.da.get(e.key) === e)).filter(g => g.length > 1) || null;
      for (const k of wahl) if (!M.da.has(k)) wahl.delete(k);
      const an = [...wahl].map(k => M.da.get(k)), doppelt = a.reduce((x, g) => x + belegt(g), 0);
      $('#mt-inhalt').innerHTML = `<div class="mt-eigen" id="mt-gleich"><div class="mt-leiste"><span>${an.length ? `${nVideos(an.length)} angekreuzt, ${fmtBytes(an.reduce((x, e) => x + e.s, 0))}` : 'Kreuze an, was weg kann. Gelöscht wird nichts endgültig.'}</span><span class="spacer"></span><button class="btn small" data-akt="gleichKorb"${an.length ? '' : ' disabled'}>In den Papierkorb …</button></div>` +
        block('Genau dieselbe Datei', a.length ? `${de(a.length, 0)} ${a.length === 1 ? 'Gruppe' : 'Gruppen'}, die Kopien belegen ${fmtBytes(doppelt)}. Verglichen werden Größe und Stichproben am Anfang, in der Mitte und am Ende.` : 'Keine Datei gibt es doppelt.', a, 'genau', a.length ? '<button class="btn small" data-akt="gleichKopien">Alle Kopien ankreuzen</button>' : '') +
        block('Original und verkleinerte Fassung', b.length ? `${de(b.length, 0)} ${b.length === 1 ? 'Paar' : 'Paare'}. Schau dir den Vergleich an, bevor du dich von einer Fassung trennst.` : 'Von keinem Video liegen beide Fassungen in der Mediathek.', b, 'fassung') +
        `<section id="mt-inhaltlich">${lauf ? laufHtml() : block('Gleicher Inhalt trotz anderem Namen oder Format', inhalt ? inhalt.length ? `${de(inhalt.length, 0)} ${inhalt.length === 1 ? 'Gruppe' : 'Gruppen'} zeigen dieselben Bilder.` : 'Nichts weiter gefunden.' : 'Vergleicht Bilder aus allen gleich langen Videos. Das dauert bei vielen Dateien einige Minuten.', inhalt || [], 'inhalt', `<button class="btn small" data-akt="gleichSuche">${inhalt ? 'Nochmal suchen' : 'Suchen'}</button>`)}</section></div>`;
      $('#mt-gleich').scrollTop = alt;
    }
    const laufHtml = () => `<div class="mt-karte-kopf"><h3>Gleicher Inhalt trotz anderem Namen oder Format</h3></div><div class="mt-lauf"><span>Bilder werden verglichen …</span><div class="bar-prog" role="progressbar" aria-label="Fortschritt" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(stand * 100)}"><i style="width:${stand * 100}%"></i></div><button class="btn small" data-akt="gleichStopp">Anhalten</button></div>`;
    async function suche() {
      const mein = ++suche.nr; lauf = mein; stand = 0;
      male();
      // Von genau gleichen Dateien reicht eine
      const l = [...new Map(alle().filter(e => lesbar(e) && !fehlt(e) && echt(e.k)).map(e => [e.k, e])).values()], f = new Map(l.map(e => [alsAuftrag(e), e]));
      try {
        const r = await Doppelt.vergleiche([...f.keys()], v => { stand = v; const n = lauf === mein && M.seite === 'doppelt' && $('#mt-inhaltlich'); if (n) n.innerHTML = laufHtml(); }, () => lauf === mein);
        if (lauf !== mein) return;
        inhalt = r.map(g => g.map(x => f.get(x))).filter(g => { const z = Fassung.zu(g[0]); return !g.every(e => z.includes(e)); }); // Fassungen stehen schon oben
      } catch (x) { if (lauf === mein) toast(x, true); }
      if (lauf === mein) { lauf = 0; if (M.seite === 'doppelt' && ansichtJetzt === 'mediathek') male(); }
    }
    suche.nr = 0;
    function stopp() { if (!lauf) return; lauf = 0; modul('liste', 'stopp').catch(() => {}); if (M.seite === 'doppelt' && ansichtJetzt === 'mediathek') male(); }
    return { male, suche, stopp, genau, waehle(k, an) { an ? wahl.add(k) : wahl.delete(k); male(); $(`[data-gleich="${CSS.escape(k)}"]`)?.focus(); }, kopien() { genau().forEach(g => g.slice(1).forEach(e => wahl.add(e.key))); male(); },
      korb() { const l = [...wahl].map(k => M.da.get(k)).filter(Boolean), nichts = [...genau(), ...Fassung.alle(), ...(inhalt || [])].filter(g => g.every(e => wahl.has(e.key))).length; return papierkorb(l, nichts ? nichts === 1 ? 'Achtung: Von einem Video bleibt dann keine Fassung übrig.' : `Achtung: Von ${nichts} Videos bleibt dann keine Fassung übrig.` : ''); } };
  })();

  // ───────── Seite „In Zahlen“ ─────────
  const Ueberblick = {
    male() {
      const l = alle(), gut = l.filter(e => lesbar(e)), S0 = l.reduce((a, e) => a + e.s, 0), D = gut.reduce((a, e) => a + e.d, 0), bits = gut.reduce((a, e) => a + e.s * 8, 0);
      const kachel = (wert, text) => `<div class="res-kv"><b>${wert}</b>${text}</div>`;
      const nach = (f, name = x => esc(x)) => { const m = new Map(); for (const e of gut) { const k = f(e); if (!k) continue; const z = m.get(k) || { k, n: 0, s: 0, d: 0 }; z.n++; z.s += e.s; z.d += e.d; m.set(k, z); } return [...m.values()].sort((a, b) => b.s - a.s).map(z => ({ ...z, name: name(z.k) })); };
      const tab = (titel, spalte, z) => { if (!z.length) return ''; const max = z[0].s || 1, rest = z.slice(8), zeigen = z.slice(0, 8); if (rest.length) zeigen.push({ name: `${rest.length} weitere`, n: rest.reduce((a, x) => a + x.n, 0), s: rest.reduce((a, x) => a + x.s, 0), d: rest.reduce((a, x) => a + x.d, 0) }); return `<section><h3>${titel}</h3><table class="stat-tab"><thead><tr><th>${spalte}</th><th>Videos</th><th>Länge</th><th>Größe</th></tr></thead><tbody>${zeigen.map(x => `<tr><td>${x.name}<i style="width:${clamp(x.s / max * 100, 0, 100)}%"></i></td><td>${de(x.n, 0)}</td><td>${fmtDur(x.d)}</td><td>${fmtBytes(x.s)}</td></tr>`).join('')}</tbody></table></section>`; };
      const stufenName = e => Object.values(FILTER.hoehe.stufen).find(s => s.passt(FILTER.hoehe.wert(e)))?.name;
      $('#mt-inhalt').innerHTML = `<div class="mt-eigen" id="mt-ueberblick"><div class="mt-karte-kopf"><div class="mt-kacheln">${kachel(de(l.length, 0), l.length === 1 ? 'Video' : 'Videos')}${kachel(D ? fmtDur(D) : '–', 'Gesamtlänge')}${kachel(fmtBytes(S0), 'Gesamtgröße')}${kachel(D ? `${de(bits / D / 1e6)} Mbit/s` : '–', 'Datenrate im Schnitt')}${kachel(gut.length ? fmtBytes(S0 / l.length) : '–', 'Größe im Schnitt')}</div><span class="spacer"></span><button class="btn small" data-akt="csv">Als CSV speichern …</button></div>
        ${this.monate(l)}<div class="stat-paar">${tab('Formate', 'Format', nach(e => e.i.codec, c => eigen(wort(c))))}${tab('Auflösungen', 'Auflösung', nach(stufenName))}</div><div class="stat-paar">${tab('Spiele und Ordner', 'Name', nach(e => e.spiel, eigen))}${tab('Laufwerke', 'Laufwerk', nach(e => driveOf(e.p), eigen))}</div></div>`;
    },
    /** Die letzten 24 Monate bis zur neuesten Aufnahme, auch leere. */
    monate(l) {
      if (!l.length) return '';
      const n = new Map(), neu = new Date(Math.min(Date.now(), Math.max(...l.map(e => e.t))));
      for (const e of l) { const k = monatKey(e.t), z = n.get(k) || { n: 0, s: 0 }; z.n++; z.s += e.s; n.set(k, z); }
      const m = Array.from({ length: 24 }, (_, i) => { const d = new Date(neu.getFullYear(), neu.getMonth() - 23 + i, 15), k = monatKey(+d); return { d, k, ...(n.get(k) || { n: 0, s: 0 }) }; }), max = Math.max(1, ...m.map(x => x.s));
      const lang = x => x.d.toLocaleDateString(Sprache.ort, { month: 'long', year: 'numeric' });
      return `<section><h3>Neue Aufnahmen je Monat</h3><div class="mt-saeulen">${m.map(x => `<button data-monat="${x.k}" data-zeit="1"${x.n ? '' : ' disabled'} title="${esc(lang(x))}: ${nVideos(x.n)} · ${fmtBytes(x.s)}" aria-label="${esc(lang(x))}: ${nVideos(x.n)} · ${fmtBytes(x.s)}"><i style="height:${x.s ? Math.max(2, x.s / max * 100) : 0}%"></i></button>`).join('')}</div><div class="mt-saeulen-fuss" translate="no">${m.map((x, i) => `<span>${i === 0 || x.d.getMonth() === 0 ? x.d.getFullYear() : i % 3 === 0 && m[i - 1]?.d.getMonth() !== 0 && m[i + 1]?.d.getMonth() !== 0 ? x.d.toLocaleDateString(Sprache.ort, { month: 'short' }) : ''}</span>`).join('')}</div><p class="hint">Die Höhe zeigt die Größe, die höchste Säule sind ${fmtBytes(max)}. Ein Klick öffnet den Monat in der Zeitleiste.</p></section>`;
    },
  };
  function csv(l) {
    const en = Sprache.ort.startsWith('en'), trenn = en ? ',' : ';', zahl = (v, n) => !Number.isFinite(v) || !v ? '' : en ? v.toFixed(n) : v.toFixed(n).replace('.', ',');
    // Ein Name, der mit = + - @ beginnt, wäre in Excel eine Formel
    const zelle = v => { let s = String(v ?? ''); if (/^[=+\-@\t]/.test(s) && !/^-?[\d.,]+$/.test(s)) s = `'${s}`; return /["\r\n]/.test(s) || s.includes(trenn) ? `"${s.replace(/"/g, '""')}"` : s; };
    const kopf = ['Name', 'Ordner', 'Aufnahme', 'Größe (MB)', 'Länge (s)', 'Format', 'Breite', 'Höhe', 'Bildrate', 'Datenrate (Mbit/s)', 'HDR', 'Spiel', 'Sterne', 'Favorit', 'Schlagworte', 'Notiz', 'Zustand'].map(t);
    const zeilen = l.map(e => { const m = merkVon(e), i = e.i; return [e.name, e.ordner, new Date(e.t).toLocaleString('sv-SE'), zahl(e.s / MB, 1), zahl(e.d, 1), wort(i?.codec), e.b || '', e.h || '', zahl(i?.fps, 2), zahl(i?.bitrate / 1e6, 1), i?.hdr ? t('ja') : '', e.spiel, m.s || '', m.f ? t('ja') : '', (m.w || []).join(', '), m.n || '', t(zustand(e))]; });
    return `\ufeff${[kopf, ...zeilen].map(z => z.map(zelle).join(trenn)).join('\r\n')}\r\n`;
  }
  async function csvSpeichern() {
    const s = seite(), l = !s.eigen && M.liste.length ? M.liste : sortiere(alle(), 'aufnahme', true);
    if (!l.length) return toast('Die Mediathek ist noch leer.');
    const out = await T.dialog.save({ defaultPath: `GPU2Pass_${t('Mediathek')}_${new Date().toLocaleDateString('sv-SE')}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!out) return;
    try { await invoke('write_text', { path: out, text: csv(l) }); toast(`Tabelle mit ${nVideos(l.length)} gespeichert: ${basename(out)}`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: out }) }); } catch (x) { toast(x, true); }
  }
  function eigeneSeite() {
    feld = bahn = null;
    if (!M.merk.ordner.length) return rahmen();
    ({ platz: Platz, doppelt: Gleiche, ueberblick: Ueberblick })[M.seite].male();
  }

  // ───────── Dateiaktionen: umbenennen, sortieren, verschieben, kopieren ─────────
  /** Platzhalter fürs Umbenennen und Sortieren: [deutsch, englisch, Erklärung, Wert] */
  const FELDER = [['name', 'name', 'Bisheriger Name', e => stem(e.p)], ['datum', 'date', 'Tag der Aufnahme: 2026-11-08', e => tagKey(e.t)], ['zeit', 'time', 'Uhrzeit der Aufnahme: 18-12-34', e => new Date(e.t).toLocaleTimeString('sv-SE').replace(/:/g, '-')], ['jahr', 'year', 'Jahr der Aufnahme', e => tagKey(e.t).slice(0, 4)], ['monat', 'month', 'Monat der Aufnahme: 2026-11', e => monatKey(e.t)],
    ['spiel', 'game', 'Name des Spiels, soweit er im Dateinamen oder Ordner steht', e => e.spiel || t('Ohne Spiel')], ['ordner', 'folder', 'Name des jetzigen Ordners', e => basename(e.ordner)], ['aufloesung', 'resolution', 'Auflösung: 1440p', e => e.i ? `${Math.min(e.b, e.h)}p` : t('Unbekannt')], ['bildrate', 'fps', 'Bilder je Sekunde', e => e.i?.fps ? String(Math.round(e.i.fps)) : t('Unbekannt')], ['format', 'format', 'Videoformat: AV1', e => wort(e.i?.codec) || t('Unbekannt')], ['nr', 'no', 'Fortlaufende Nummer: 001, 002 …', (e, n) => String(n).padStart(3, '0')]];
  const fuelle = (muster, e, n) => muster.replace(/\{(\w+)\}/g, (ganz, k) => { const f = FELDER.find(([a, b]) => a === k.toLowerCase() || b === k.toLowerCase()); return f ? f[3](e, n) : ganz; });
  const endung = e => /\.[^.\\]+$/.exec(e.p)?.[0] || '';
  const SCHEMA = [['{jahr}\\{monat}', 'Jahr und Monat'], ['{monat}', 'Monat'], ['{spiel}', 'Spiel'], ['{spiel}\\{monat}', 'Spiel und Monat'], ['{aufloesung}', 'Auflösung'], ['', 'Eigenes Muster']];
  /** Die neuen Pfade nach Muster. `o` = { art, muster, suche, ersatz, ziel, start } */
  function neuePfade(l, o) {
    return l.map((e, i) => {
      if (o.art === 'umbenennen') {
        let n = fuelle(o.muster || '{name}', e, o.start + i);
        if (o.suche) n = n.split(o.suche).join(o.ersatz);
        return { von: e.p, nach: `${e.ordner.replace(/\\$/, '')}\\${Namen.sauber(n.trim())}${endung(e)}` };
      }
      const unter = o.art === 'sortieren' ? fuelle(o.muster, e, o.start + i).split(/[\\/]/).map(x => Namen.sauber(x.trim())).filter(Boolean).join('\\') : '';
      return { von: e.p, nach: `${[o.ziel.replace(/\\$/, ''), unter].filter(Boolean).join('\\')}\\${e.name}` };
    });
  }
  const DOPPELT = /gibt es schon eine Datei|denselben Namen/;
  /** Neue Pfade prüfen lassen und auf Wunsch „(2)“ anhängen. null = `gilt()` sagt, dass es niemand mehr braucht. */
  async function plane(l, o, gilt = () => true) {
    const art = o.art === 'kopieren' ? 'kopieren' : 'verschieben', paare = neuePfade(l, o), stamm = paare.map(p => p.nach), n = paare.map(() => 1);
    for (let runde = 0; ; runde++) {
      const r = await ruf('pruefe', { art, paare });
      if (!gilt()) return null;
      if (o.gleich !== 'nummer' || runde >= 40) return r;
      // Der erste mit einem Namen darf ihn behalten, die anderen bekommen „(2)“, „(3)“ …
      const schon = new Set();
      let neu = false;
      r.paare.forEach((p, i) => {
        const k = pathKey(p.nach), zweiter = schon.has(k);
        schon.add(k);
        if (!DOPPELT.test(p.fehler) || /denselben/.test(p.fehler) && !zweiter) return;
        const e = /\.[^.\\]+$/.exec(stamm[i])?.[0] || '';
        paare[i].nach = `${stamm[i].slice(0, stamm[i].length - e.length)} (${++n[i]})${e}`;
        neu = true;
      });
      if (!neu) return r;
    }
  }
  const dPlan = dlg('dlg-mt-plan', true);
  const Plan = (() => {
    let l = [], o = {}, plan = null, nr = 0, uhr = 0, laeuft = false, dann = null;
    const TITEL = { umbenennen: 'Umbenennen', sortieren: 'In Ordner sortieren', verschieben: 'Verschieben', kopieren: 'Kopieren' };
    /** Auch für die Warteschlange: Ein Eintrag braucht p, key, name, ordner, okey, t, b, h, i, s und spiel. `danach(r, text)` übernimmt dann die Meldung am Ende. */
    async function auf(art, liste, danach = null, vorgabe = {}) {
      if (laeuft) return toast('Es werden gerade schon Dateien verschoben oder kopiert.', true);
      l = liste.filter(e => !fehlt(e));
      const belegt = l.find(e => state.files.some(f => f.status === 'running' && pathKey(f.path) === e.key));
      if (belegt) return toast(`„${belegt.name}“ wird gerade verarbeitet. Danach geht es.`, true);
      if (!l.length) return;
      const wurzel = M.merk.ordner.find(x => inOrdner(l[0], x)) || l[0].ordner;
      o = { art, muster: art === 'sortieren' ? SCHEMA[0][0] : l.length > 1 ? '{spiel} {datum} {zeit}' : '{name}', suche: '', ersatz: '', start: 1, ziel: wurzel, gleich: 'lassen', ...vorgabe };
      if (art === 'verschieben' || art === 'kopieren') { const z = await T.dialog.open({ directory: true, defaultPath: M.merk.wahl?.ziel }); if (!z) return; o.ziel = z; M.merk.wahl.ziel = z; }
      plan = null;
      dann = danach;
      baue();
      dPlan.showModal();
      dPlan.querySelector('[data-o]')?.select?.();
      rechne();
    }
    function baue() {
      const um = o.art === 'umbenennen', so = o.art === 'sortieren', chips = FELDER.filter(([k]) => um || !['name', 'titel'].includes(k)).map(([d, e, x]) => `<button type="button" class="btn small" data-feld="${d}" title="${esc(x)}" translate="no">{${Sprache.en ? e : d}}</button>`).join('');
      dPlan.innerHTML = `<div class="dlg-head"><h2 id="dlg-mt-plan-titel">${TITEL[o.art]}</h2><span>${nVideos(l.length)}</span></div><div class="mt-plan-felder">` +
        (um ? `<label class="mt-pf breit"><span>Neuer Name</span><input type="text" data-o="muster" value="${esc(o.muster)}" spellcheck="false"></label><div class="mt-chips">${chips}</div><label class="mt-pf"><span>Suchen</span><input type="text" data-o="suche" spellcheck="false"></label><label class="mt-pf"><span>Ersetzen durch</span><input type="text" data-o="ersatz" spellcheck="false"></label><label class="mt-pf kurz"><span>Nummer ab</span><input type="number" data-o="start" min="0" max="99999" value="1"></label>` :
          `<div class="mt-pf breit"><span>${so ? 'Sortieren in' : 'Zielordner'}</span><div class="pathpick"><input type="text" data-o="ziel" value="${esc(o.ziel)}" spellcheck="false" aria-label="Zielordner"><button class="btn small" data-plan="ziel">Wählen</button></div></div>` +
          (so ? `<label class="mt-pf"><span>Unterordner nach</span><select data-schema>${SCHEMA.map(([m, n], i) => `<option value="${i}">${n}</option>`).join('')}</select></label><label class="mt-pf breit" id="mt-plan-muster" hidden><span>Muster</span><input type="text" data-o="muster" value="${esc(o.muster)}" spellcheck="false"></label><div class="mt-chips" id="mt-plan-chips" hidden>${chips}</div>` : '')) +
        `<label class="mt-pf"><span>Gibt es den Namen schon</span><select data-o="gleich"><option value="lassen">Datei auslassen</option><option value="nummer"${o.gleich === 'nummer' ? ' selected' : ''}>„(2)“ anhängen</option></select></label></div>
        <p class="mt-plan-stand" role="status"></p><div class="mt-plan-liste" tabindex="0" role="region" aria-label="Vorschau"></div><div class="dlg-foot"><button class="btn" data-close>Abbrechen</button><button class="btn primary" data-plan="los" disabled>${TITEL[o.art]}</button></div>`;
    }
    const bald = () => { clearTimeout(uhr); dPlan.querySelector('[data-plan=los]').disabled = true; uhr = setTimeout(rechne, 200); };
    async function rechne() {
      const mein = ++nr;
      let r;
      try { r = await plane(l, o, () => mein === nr && dPlan.open); } catch (x) { return toast(x, true); }
      if (!r) return;
      plan = r;
      male();
    }
    const von = p => l.find(e => e.p === p.von);
    const gut = () => plan.paare.filter(p => !p.fehler && !p.gleich);
    function male() {
      const g = gut(), schlecht = plan.paare.filter(p => p.fehler), gleich = plan.paare.filter(p => p.gleich).length, unter = g.reduce((a, p) => a + p.dazu.length, 0), v = plan.voll;
      dPlan.querySelector('.mt-plan-stand').innerHTML = [`${nVideos(g.length)} bereit`, unter && `${unter} ${unter === 1 ? 'Untertiteldatei kommt' : 'Untertiteldateien kommen'} mit`, gleich && `${gleich} unverändert`, schlecht.length && `<b class="schlecht">${schlecht.length === 1 ? '1 wird' : `${schlecht.length} werden`} ausgelassen</b>`].filter(Boolean).map(x => `<span>${x}</span>`).join(' · ') + (v ? `<br><b class="schlecht">Auf ${esc(v.laufwerk.toUpperCase())} fehlt Platz: gebraucht werden ${fmtBytes(v.braucht)}, frei sind ${fmtBytes(v.frei)}.</b>` : '');
      // Probleme zuerst; bei Tausenden reicht der Anfang
      const kurz = p => { const a = dirname(p.von), b = dirname(p.nach); return o.art === 'umbenennen' ? basename(p.nach) : pathKey(b).startsWith(pathKey(o.ziel)) ? `${b.slice(o.ziel.replace(/\\$/, '').length + 1)}${b.length > o.ziel.length ? '\\' : ''}${basename(p.nach)}` : a === b ? basename(p.nach) : p.nach; };
      const alleP = [...schlecht, ...g, ...plan.paare.filter(p => p.gleich)];
      dPlan.querySelector('.mt-plan-liste').innerHTML = alleP.slice(0, 200).map(p => `<div class="${p.fehler ? 'schlecht' : p.gleich ? 'gleich' : ''}"><span translate="no" title="${esc(p.von)}">${esc(basename(p.von))}</span><i aria-hidden="true">→</i><span translate="no" title="${esc(p.nach)}">${esc(kurz(p))}</span>${p.fehler ? `<em>${esc(p.fehler)}</em>` : p.gleich ? '<em>Bleibt so</em>' : ''}</div>`).join('') + (alleP.length > 200 ? `<p class="hint">und ${de(alleP.length - 200, 0)} weitere</p>` : '');
      dPlan.querySelector('[data-plan=los]').disabled = !g.length || !!v;
    }
    async function los() {
      const g = gut(), paare = g.flatMap(p => [{ von: p.von, nach: p.nach }, ...p.dazu]), art = o.art === 'kopieren' ? 'kopieren' : 'verschieben';
      if (Spieler.offen()) Spieler.schliesse();
      laeuft = true;
      dPlan.innerHTML = `<div class="dlg-head"><h2 id="dlg-mt-plan-titel">${TITEL[o.art]}</h2></div><p id="mt-plan-lauf" role="status">Es geht los …</p><div class="bar-prog" role="progressbar" aria-label="Fortschritt" aria-valuemin="0" aria-valuemax="100"><i></i></div><div class="dlg-foot"><button class="btn" data-plan="halt">Anhalten</button></div>`;
      try {
        const r = await ruf('ausfuehren', { art, titel: TITEL[o.art], paare });
        wendeAn(art, r.ok);
        const n = r.ok.filter(p => M.da.has(pathKey(p.nach)) || g.some(x => x.nach === p.nach)).length;
        const text = `${nVideos(n)} ${{ umbenennen: 'umbenannt', sortieren: 'einsortiert', verschieben: 'verschoben', kopieren: 'kopiert' }[o.art]}${r.abgebrochen ? ', dann angehalten' : ''}.`;
        if (dann) dann(r, text); else meldung(text, r);
      } catch (x) { toast(x, true); }
      laeuft = false;
      if (dPlan.open) dPlan.close();
      neuRechnen();
    }
    listen('mediathek-aktion', a => { const n = $('#mt-plan-lauf'); if (!n || !laeuft) return; n.textContent = `${de(a.fertig + 1, 0)} von ${de(a.gesamt, 0)}`; const b = dPlan.querySelector('.bar-prog'); b.setAttribute('aria-valuenow', Math.round(a.anteil * 100)); b.firstElementChild.style.width = `${a.anteil * 100}%`; });
    dPlan.addEventListener('cancel', ev => { if (laeuft) ev.preventDefault(); });
    dPlan.addEventListener('close', () => { nr++; clearTimeout(uhr); });
    dPlan.addEventListener('input', ev => { const k = ev.target.dataset.o; if (!k || laeuft) return; o[k] = k === 'start' ? clamp(Math.round(+ev.target.value) || 0, 0, 99999) : ev.target.value; bald(); });
    dPlan.addEventListener('change', ev => { if (!ev.target.matches('[data-schema]')) return; const m = SCHEMA[ev.target.value][0]; $('#mt-plan-muster').hidden = $('#mt-plan-chips').hidden = !!m; if (m) { o.muster = m; dPlan.querySelector('[data-o=muster]').value = m; } else dPlan.querySelector('[data-o=muster]').focus(); bald(); });
    dPlan.addEventListener('mousedown', ev => { if (ev.target.closest('[data-feld]')) ev.preventDefault(); }); // Schreibmarke im Feld behalten
    dPlan.addEventListener('click', async ev => {
      const b = ev.target.closest('button');
      if (b?.dataset.feld) { const n = dPlan.querySelector('[data-o=muster]'), [a, e] = document.activeElement === n ? [n.selectionStart, n.selectionEnd] : [n.value.length, n.value.length]; n.focus(); n.setRangeText(b.textContent, a, e, 'end'); o.muster = n.value; bald(); }
      if (b?.dataset.plan === 'los') los();
      if (b?.dataset.plan === 'halt') { b.disabled = true; ruf('abbrechen'); }
      if (b?.dataset.plan === 'ziel') { const z = await T.dialog.open({ directory: true, defaultPath: o.ziel }); if (z) { o.ziel = z; dPlan.querySelector('[data-o=ziel]').value = z; bald(); } }
    });
    return { auf };
  })();
  /** Die Oberfläche nachziehen, ohne neu einzulesen. Auch Dateien in der Warteschlange behalten so ihren Schnitt. */
  function wendeAn(art, ok, leise = false) {
    const w = wurzelSatz(), neu = [];
    for (const { von, nach } of ok) {
      const e = M.da.get(pathKey(von));
      if (e) { if (art !== 'kopieren') M.da.delete(e.key); neu.push(Object.assign(art === 'kopieren' ? { ...e } : e, { p: nach })); }
    }
    for (const e of neu) if (M.merk.ordner.some(x => pathKey(e.p).startsWith(`${pathKey(x).replace(/\\$/, '')}\\`))) nimmAuf(e, w);
    M.stand++;
    if (art === 'kopieren') return;
    if (leise) { // niemand hat etwas angeklickt: Die Auswahl bleibt, wie sie war
      const um = new Map(ok.map(x => [pathKey(x.von), pathKey(x.nach)]));
      M.gewaehlt = new Set([...M.gewaehlt].map(k => um.get(k) || k)); M.fokus = um.get(M.fokus) || M.fokus;
    } else if (neu.length) { M.gewaehlt = new Set(neu.map(e => e.key)); M.fokus = neu[0].key; }
    Umbenennen.folge(ok);
  }
  function meldung(text, r) {
    for (const f of r.fehler || []) log(basename(f.von), f.text);
    if (r.fehler?.length) text += ` ${r.fehler.length === 1 ? 'Eine Datei' : `${r.fehler.length} Dateien`} nicht: ${r.fehler[0].text}`;
    toast(text, !!r.fehler?.length, r.ok?.length && r.id ? { label: 'Rückgängig', fn: () => zurueck(r.id) } : null);
  }
  async function papierkorb(l, warnung = '') {
    l = l.filter(e => !fehlt(e));
    if (!l.length) return;
    const belegt = l.find(e => state.files.some(f => f.status === 'running' && pathKey(f.path) === e.key));
    if (belegt) return toast(`„${belegt.name}“ wird gerade verarbeitet. Danach geht es.`, true);
    const summe = fmtBytes(l.reduce((a, e) => a + e.s, 0));
    if (!await ask({ title: 'In den Papierkorb legen?', text: `${l.length === 1 ? `„${l[0].name}“ (${summe}) kommt in den Papierkorb von Windows.` : `${de(l.length, 0)} Videos (${summe}) kommen in den Papierkorb von Windows.`} Zurückholen geht jederzeit. Platz wird erst frei, wenn du den Papierkorb leerst.${warnung ? ` ${warnung}` : ''}`, ok: 'In den Papierkorb', bad: true })) return;
    if (Spieler.offen()) Spieler.schliesse();
    try {
      const r = await ruf('papierkorb', { pfade: l.map(e => e.p) }), weg = new Set(r.ok.map(pathKey));
      for (const k of weg) M.da.delete(k);
      M.stand++;
      meldung(r.ok.length === 1 ? 'Ein Video liegt im Papierkorb.' : `${de(r.ok.length, 0)} Videos liegen im Papierkorb.`, r);
    } catch (x) { toast(x, true); }
    neuRechnen();
  }
  async function zurueck(schritt) {
    try {
      const nr = schritt || (await ruf('schritte'))[0]?.id;
      if (!nr) return toast('Es gibt nichts zurückzunehmen.');
      const r = await ruf('rueckgaengig', { id: nr });
      if (r.art === 'verschieben') {
        wendeAn('verschieben', r.ok);
        if (M.geladen && r.ok.some(x => !M.da.has(pathKey(x.nach)))) await holeBestand(); // sie lagen außerhalb der Mediathek und kommen jetzt wieder herein
      }
      else if (r.art === 'kopieren') { for (const x of r.ok) M.da.delete(pathKey(x.von)); M.stand++; }
      else einlesen();
      meldung(`Rückgängig gemacht: ${de(r.ok.length, 0)} ${r.ok.length === 1 ? 'Datei' : 'Dateien'}.`, { fehler: r.fehler });
    } catch (x) { toast(x, true); }
    neuRechnen();
  }
  const dSchritte = dlg('dlg-mt-schritte', true);
  async function zeigeSchritte() {
    const l = await ruf('schritte').catch(x => { toast(x, true); return null; });
    if (!l) return;
    dSchritte.innerHTML = `<div class="dlg-head"><h2 id="dlg-mt-schritte-titel">Letzte Dateiaktionen</h2><span class="spacer"></span><button class="btn small" data-close>Schließen</button></div><div class="mt-schritte">${l.map(s => `<div class="hist-row"><div><b>${s.art === 'papierkorb' ? 'Papierkorb' : esc(s.titel || 'Verschieben')}</b><span>${new Date(s.t).toLocaleString(Sprache.ort, { dateStyle: 'short', timeStyle: 'short' })} · ${s.anzahl} ${s.anzahl === 1 ? 'Datei' : 'Dateien'} · <span translate="no">${esc(basename(s.erste || ''))}</span></span></div><button class="btn small" data-schritt="${esc(s.id)}">Rückgängig</button></div>`).join('') || '<p class="hint">Hier stehen Umbenennen, Verschieben, Kopieren und Papierkorb, sobald du sie benutzt hast.</p>'}</div>`;
    if (!dSchritte.open) dSchritte.showModal();
  }
  dSchritte.addEventListener('click', async ev => { const b = ev.target.closest('[data-schritt]'); if (!b) return; dSchritte.querySelectorAll('button').forEach(x => { x.disabled = true; }); await zurueck(b.dataset.schritt); zeigeSchritte(); });
  const dBilder = dlg('dlg-mt-bilder');
  async function zeigeBilder() {
    const s = await ruf('bilder_stand').catch(x => { toast(x, true); return null; });
    if (!s) return;
    dBilder.innerHTML = `<h2 id="dlg-mt-bilder-titel">Vorschaubilder</h2><p>${de(s.anzahl, 0)} Bilder belegen ${fmtBytes(s.bytes)}. Wird es mehr als erlaubt, verschwinden die am längsten nicht gebrauchten.</p><label class="row"><span>Höchstens</span><select id="mt-bilder-mb">${[100, 300, 1000, 3000].map(m => `<option value="${m}"${Math.round(s.grenze / MB) === m ? ' selected' : ''}>${m >= 1000 ? `${m / 1000} GB` : `${m} MB`}</option>`).join('')}</select></label><div class="dlg-foot"><button class="btn" id="mt-bilder-leer"${s.anzahl ? '' : ' disabled'}>Alle löschen</button><button class="btn" data-close>Schließen</button></div>`;
    if (!dBilder.open) dBilder.showModal();
    $('#mt-bilder-mb').onchange = ev => { M.merk.wahl.mb = +ev.target.value; merkeWahl(); ruf('bilder_grenze', { mb: +ev.target.value }).catch(x => toast(x, true)); };
    $('#mt-bilder-leer').onclick = async () => { try { await ruf('bilder_leeren'); M.bilder.clear(); } catch (x) { toast(x, true); } zeigeBilder(); };
  }

  // ───────── Bereich: Klicks, Tasten, Anmeldung ─────────
  const unter = b => { const r = b.getBoundingClientRect(); return [r.left, r.bottom + 4, !byMouse]; };
  function dateiMenue(l, x, y, taste) {
    const eine = l.length === 1;
    menu(x, y, [{ label: 'Umbenennen … (F2)', fn: () => Plan.auf('umbenennen', l) }, { label: 'In Ordner sortieren …', fn: () => Plan.auf('sortieren', l) }, { label: 'Verschieben …', fn: () => Plan.auf('verschieben', l) }, { label: 'Kopieren nach …', fn: () => Plan.auf('kopieren', l) }, '-',
      { label: 'In den Papierkorb … (Entf)', danger: true, fn: () => papierkorb(l) }], taste);
  }
  /** Zieht Clips aus dem, was gerade zu sehen ist, sonst aus der ganzen Mediathek. */
  const zieher = () => {
    const hier = seite().eigen ? [] : brauchbar(M.liste), topf = hier.length > 1 ? hier : brauchbar(alle());
    return () => topf[Math.floor(Math.random() * topf.length)];
  };
  function ueberrasche() {
    if (Spieler.offen()) return Spieler.wuerfel();
    const von = zieher(), e = von() || brauchbar(M.liste)[0]; // der einzige darf auch zweimal
    if (e) Spieler.auf([e], 0, { von }); else toast('Hier ist kein Video zum Abspielen.', true);
  }
  /** Alles nacheinander. Von mehreren Fassungen läuft nur eine, außer der Nutzer hat selbst ausgewählt. */
  const laufen = (l, misch = false, genau = false) => Spieler.auf(genau ? l : einmal(brauchbar(l)), 0, { alle: true, misch });
  function kontext(l, x, y, taste) {
    const eine = l.length === 1, gut = brauchbar(l);
    menu(x, y, [{ label: eine ? 'Abspielen (Eingabe)' : 'Nacheinander abspielen (Eingabe)', off: !gut.length, fn: () => spieleAlle(l) }, !eine && { label: 'Gemischt abspielen', off: gut.length < 2, fn: () => laufen(l, true, true) }, { label: 'Verkleinern', off: !gut.length, fn: () => verkleinern(l) }, { label: 'Öffnen in …', fn: () => weitergeben(l, x, y, taste) }, '-',
      { label: l.every(e => merkVon(e).f) ? 'Kein Favorit mehr' : 'Favorit (F)', fn: () => favorit(l) }, { label: 'Sammlung …', fn: () => sammeln(l, x, y, taste) }, eine && merkVon(l[0]).g && { label: 'Als nicht gesehen merken', fn: () => setzeMerk(l, { g: 0, o: 0, x: false }) }, '-',
      { label: 'Datei …', fn: () => dateiMenue(l, x, y, taste) }, eine && { label: 'Im Explorer zeigen', fn: () => invoke('reveal', { path: l[0].p }) }], taste);
  }
  const favorit = l => { const an = !l.every(e => merkVon(e).f); setzeMerk(l, { f: an }); };
  const spiele = e => Spieler.auf(M.liste, M.liste.indexOf(e));
  /** Ab einer Stelle, die die Suche oder die KI gefunden hat */
  const spieleAb = (e, von) => e && Spieler.auf(M.liste.includes(e) ? M.liste : [e], Math.max(0, M.liste.indexOf(e)), { stelle: von >= 0 ? von : null });
  const spieleAlle = l => l.length > 1 ? laufen(l, false, true) : l[0] && spiele(l[0]);
  const akte = {
    ordnerDazu: () => ordnerDazu(), mehr: b => menu(...unter(b).slice(0, 2), [{ label: 'Neu einlesen (F5)', off: !M.merk.ordner.length || !!M.laufend, fn: () => einlesen() }, { label: 'Alles neu lesen, auch Unverändertes', off: !M.merk.ordner.length || !!M.laufend, fn: () => einlesen(true) },
      { label: 'Ordner herausnehmen …', off: !M.merk.ordner.length, fn: () => M.merk.ordner.length === 1 ? ordnerWeg(M.merk.ordner[0]) : menu(...unter(b).slice(0, 2), M.merk.ordner.map(o => ({ label: o, fn: () => ordnerWeg(o) })), !byMouse) }, '-',
      { label: 'Letzte Dateiaktionen …', fn: zeigeSchritte }, { label: 'Liste als CSV speichern …', off: !M.da.size, fn: csvSpeichern }, { label: 'Vorschaubilder …', fn: zeigeBilder }], !byMouse),
    filter: () => { M.filterAuf = !M.filterAuf; maleKopf(); }, filterLeeren: () => { M.F = {}; M.q = ''; neuRechnen(); }, sucheMerken, richtung: () => { M.ab = !M.ab; merkeWahl(); neuRechnen(); $('#mt-richtung').focus(); }, rechts: () => { M.rechts = !M.rechts; merkeWahl(); maleKopf(); maleRechts(); if (feld) ordne(); },
    stopp: () => ruf('stopp'), neuLesen: () => einlesen(), monatWeg: () => { M.monat = ''; neuRechnen(); }, spielen: () => spieleAlle(gewaehlte()), alleSpielen: () => laufen(M.liste), ueberrasche: () => ueberrasche(), verkleinern: () => verkleinern(gewaehlte()), favorit: () => favorit(gewaehlte()),
    weitergeben: b => weitergeben(gewaehlte(), ...unter(b)), ordnen: b => dateiMenue(gewaehlte(), ...unter(b)), sammeln: b => sammeln(gewaehlte(), ...unter(b)), vergleichen: () => { const g = Fassung.zu(gewaehlte()[0]); if (g.length > 1) vergleiche(g[0], g.at(-1)); },
    platzAlle: () => Platz.alle(), platzLos: () => Platz.los(), platzGanz: () => Platz.ganz(), gleichSuche: () => Gleiche.suche(), gleichStopp: () => Gleiche.stopp(), gleichKopien: () => Gleiche.kopien(), gleichKorb: () => Gleiche.korb(), csv: csvSpeichern,
  };
  function geheZu(key) {
    const e = M.da.get(key);
    if (!e) return;
    let i = M.liste.indexOf(e);
    if (i < 0) { Object.assign(M, { seite: 'alle', q: '', F: {} }); neuRechnen(); i = M.liste.indexOf(e); }
    waehle([key], key);
    zeigeNr(i);
  }
  haupt.addEventListener('click', ev => {
    const b = ev.target.closest('button, [data-i]');
    if (!b || $('#mt-spieler').contains(b)) return;
    const d = b.dataset;
    if (d.herz) return favorit([M.liste[+d.herz]]);
    if (d.i) { feld.focus({ preventScroll: true }); return klickAuf(+d.i, ev); }
    if (d.fund) return spieleAb(M.liste[+d.fund], +d.von);
    if (d.ab) return spieleAb(gewaehlte()[0], +d.ab);
    if (d.akt) return akte[d.akt]?.(b);
    if (d.stern) { const l = gewaehlte(), k = +d.stern, weg = l.every(e => merkVon(e).s === k); return setzeMerk(l, { s: weg ? 0 : k }); }
    if (d.klapp) return klapp(d.klapp);
    if (d.fweg) { delete M.F[d.fweg]; neuRechnen(); return ($('#mt-aktiv button') || $('#mt-filterknopf')).focus(); }
    if (d.seite) return zeigeSeite(d.seite);
    if (d.suche) return nimmSuche(M.merk.suchen[+d.suche]);
    if (d.art) { M.art = d.art; merkeWahl(); return neuRechnen(); }
    if (d.sort) { if (M.sort === d.sort) M.ab = !M.ab; else { M.sort = d.sort; M.ab = groessteZuerst(d.sort); } merkeWahl(); return neuRechnen(); }
    if (d.monat) { M.monat = M.monat === d.monat && !d.zeit ? '' : d.monat; if (feld) feld.scrollTop = 0; return zeigeSeite('zeit'); }
    if (d.wortweg) return setzeMerk(gewaehlte(), m => ({ w: (m.w || []).filter(w => w !== d.wortweg) }));
    if (d.geh) return geheZu(d.geh);
    if (d.zoom !== undefined) return Platz.zoome(d.zoom);
    if (d.platztab) return Platz.reiter(d.platztab);
    if (d.paar) { const [x, y] = d.paar.split('|').map(k => M.da.get(k)); if (x && y) vergleiche(x, y); }
  });
  haupt.addEventListener('toggle', ev => { if (ev.target.matches('.mt-mehr') && M.mehr !== ev.target.open) { M.mehr = ev.target.open; merkeWahl(); } }, true);
  haupt.addEventListener('dblclick', ev => { const n = ev.target.closest('[data-i]'); if (n && !ev.target.closest('button')) spiele(M.liste[+n.dataset.i]); });
  haupt.addEventListener('change', ev => {
    const n = ev.target, d = n.dataset;
    if (d.f) { M.F[d.f] = n.value; if (!n.value) delete M.F[d.f]; return neuRechnen(); }
    if (d.platzwahl) return Platz.waehle(d.platzwahl, n.checked);
    if (d.gleich) return Gleiche.waehle(d.gleich, n.checked);
    if (n.id === 'mt-notiz') return setzeMerk(gewaehlte(), { n: n.value.trim() }, true);
    if (n.id === 'mt-wort') wortDazu(n);
  });
  function wortDazu(n) {
    const neu = n.value.split(',').map(w => w.trim()).filter(Boolean);
    n.value = '';
    if (!neu.length) return;
    n.blur();
    setzeMerk(gewaehlte(), m => ({ w: [...new Set([...(m.w || []), ...neu])] }));
    $('#mt-wort')?.focus();
  }
  haupt.addEventListener('contextmenu', ev => {
    const n = ev.target.closest('[data-i]'), r = ev.target.closest('.mt-tab'), taste = !ev.clientX && !ev.clientY || ev.button !== 2;
    const ort = el => { const q = el.getBoundingClientRect(); return taste ? [q.left + 20, q.top + Math.min(q.height, 60), true] : [ev.clientX, ev.clientY, false]; };
    if (n || ev.target === feld && M.gewaehlt.size) {
      if (n && !M.gewaehlt.has(M.liste[+n.dataset.i].key)) klickAuf(+n.dataset.i, {});
      return kontext(gewaehlte(), ...ort(n || $(`#mt-e${M.liste.findIndex(e => e.key === M.fokus)}`) || feld));
    }
    if (!r) return;
    const s = r.dataset.seite || '', wert = s.slice(s.indexOf(':') + 1);
    if (r.dataset.suche) { const x = M.merk.suchen[+r.dataset.suche]; return menu(...ort(r).slice(0, 2), [{ label: 'Suche löschen', danger: true, fn: () => { setzeTeil('suchen', M.merk.suchen.filter(q => q !== x)); neuRechnen(); } }], taste); }
    if (s.startsWith('ordner:')) return menu(...ort(r).slice(0, 2), [{ label: 'Im Explorer zeigen', fn: () => invoke('open_file', { path: wert }) }, r.dataset.wurzel && { label: 'Aus der Mediathek nehmen …', fn: () => ordnerWeg(wert) }], taste);
    if (s.startsWith('sammlung:')) return menu(...ort(r).slice(0, 2), [...[['Abspielen', false], ['Gemischt abspielen', true]].map(([label, misch]) => ({ label, off: !inSammlung(wert).length, fn: () => laufen(inSammlung(wert), misch) })), '-', { label: 'Umbenennen …', fn: async () => { const c = M.merk.sammlungen.find(x => x.id === wert), name = await frageText({ titel: 'Sammlung umbenennen', name: 'Name der Sammlung', wert: c.name }); if (name) { setzeTeil('sammlungen', M.merk.sammlungen.map(x => x.id === wert ? { ...x, name } : x)); neuRechnen(); } } },
      { label: 'Sammlung löschen', danger: true, fn: async () => { const c = M.merk.sammlungen.find(x => x.id === wert); if (!await ask({ title: 'Sammlung löschen?', text: `„${c.name}“ wird gelöscht. Die Videos selbst bleiben, wo sie sind.`, ok: 'Löschen', bad: true })) return; setzeTeil('sammlungen', M.merk.sammlungen.filter(x => x.id !== wert)); zeigeSeite('alle'); } }], taste);
    if (s.startsWith('wort:')) { const l = alle().filter(e => merkVon(e).w?.includes(wert)); return menu(...ort(r).slice(0, 2), [{ label: 'Umbenennen …', fn: async () => { const name = await frageText({ titel: 'Schlagwort umbenennen', name: 'Schlagwort', wert }); if (name && name !== wert) { if (M.seite === s) M.seite = `wort:${name}`; setzeMerk(l, m => ({ w: [...new Set(m.w.map(w => w === wert ? name : w))] })); } } },
      { label: 'Überall entfernen', danger: true, fn: async () => { if (!await ask({ title: 'Schlagwort entfernen?', text: `„${wert}“ wird bei ${nVideos(l.length)} entfernt.`, ok: 'Entfernen', bad: true })) return; if (M.seite === s) M.seite = 'alle'; setzeMerk(l, m => ({ w: m.w.filter(w => w !== wert) })); } }], taste); }
  });
  const inSammlung = nr => { const drin = new Set(M.merk.sammlungen.find(c => c.id === nr)?.l || []); return sortiere(brauchbar(alle()).filter(e => drin.has(id(e)) || e.v?.some(k => drin.has(k))), M.sort, M.ab); };
  function taste(ev) {
    const n = ev.target, tippt = n.matches?.('input:not([type=checkbox]):not([type=range]), textarea, select'), strg = ev.ctrlKey || ev.metaKey, k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    if (Spieler.offen()) return !(tippt && k !== 'Escape') && Spieler.taste(ev);
    if (n.id === 'mt-wort' && k === 'Enter') { wortDazu(n); return true; }
    if (strg && k === 'f') { const q = $('#mt-q'); if (q.hidden) zeigeSeite('alle'); q.focus(); q.select(); return true; }
    if (k === 'F5') { einlesen(); return true; }
    if (n.id === 'mt-q' && (k === 'ArrowDown' || k === 'Enter') && feld) { feld.focus({ preventScroll: true }); if (!M.fokus) gehe('Home', {}); return true; }
    if (tippt) { if (k !== 'Escape') return false; if (n.id === 'mt-q' && n.value) { M.q = ''; neuRechnen(); } else n.blur(); return true; }
    if (strg && k === 'z') { zurueck(); return true; }
    if (k === 'u' && !strg && !ev.altKey) { if (!ev.repeat) ueberrasche(); return true; }
    if (seite().eigen || !feld) return false;
    if (n.closest?.('button') && ['Enter', ' '].includes(k)) return false;
    const l = gewaehlte(), rand = n.closest?.('.mt-rand');
    if (rand && /^(Arrow|Home|End|Page)/.test(k)) { const t0 = [...rand.querySelectorAll('.mt-tab')], j = t0.indexOf(n) + { ArrowDown: 1, ArrowUp: -1 }[k]; if (!t0[j]) return false; t0[j].focus(); return true; }
    if (strg) {
      if (k === 'a') { waehle(M.liste.map(e => e.key), M.fokus || M.liste[0]?.key); return true; }
      if (k === 'c' && l.length && !String(getSelection())) { inAblage(l); return true; }
      return false;
    }
    if (ev.altKey) return false;
    if (/^(Arrow(Left|Right|Up|Down)|Home|End|Page(Up|Down))$/.test(k)) return gehe(k, ev);
    if (k === 'i') { akte.rechts(); return true; }
    if (k === 'Escape') { if (!M.gewaehlt.size) return false; waehle([]); return true; }
    if (!l.length) return false;
    const f = { Enter: () => spieleAlle(l), ' ': () => spieleAlle(l), f: () => favorit(l), Delete: () => papierkorb(l), F2: () => Plan.auf('umbenennen', l) }[k] || (/^[0-5]$/.test(k) && (() => setzeMerk(l, { s: +k })));
    if (!f) return false;
    if (!ev.repeat) f();
    return true;
  }
  neueAnsicht({
    id: 'mediathek', name: 'Mediathek', taste,
    tasten: [['Leertaste', 'Abspielen / Pause'], ['← →', 'im Abspieler: fünf Sekunden (Umschalt: dreißig)'], ['0 bis 5', 'Sterne vergeben'], ['F', 'Favorit, im Abspieler: Vollbild'], ['U', 'Überrasch mich, im Abspieler: der nächste Zufall'], ['S', 'im Abspieler: mischen, wenn mehrere laufen'], ['F2', 'umbenennen'], ['F5', 'neu einlesen'], ['Entf', 'in den Papierkorb, mit Rückfrage'], ['Strg + F', 'suchen'], ['Strg + Z', 'letzte Dateiaktion zurücknehmen']],
    async zeigen() {
      if (!haupt.firstElementChild) baue();
      const erstes = !M.geladen;
      await lade();
      if (ansichtJetzt !== 'mediathek') return;
      neuRechnen();
      maleLauf();
      if (erstes || Date.now() - M.zuletztGelesen > 5 * 60000) einlesen(); // Unverändertes kostet fast nichts
      if (!Spieler.offen()) feld?.focus({ preventScroll: true });
    },
    verlassen() { Spieler.ruhe(); blattZu(); clearTimeout(pumpe.uhr); pumpe.offen = []; },
    async ablegen(pfade) {
      const l = await ruf('nur_ordner', { pfade }).catch(() => []);
      if (l.length) return ordnerDazu(l);
      const e = M.da.get(pathKey(pfade[0]));
      if (e) return geheZu(e.key);
      toast('Zieh den ganzen Ordner hierher, dann stehen seine Videos in der Mediathek.');
    },
  });
  window.addEventListener('sprache', () => { if (haupt.firstElementChild) neuRechnen(); });
  window.addEventListener('pagehide', () => { if (Spieler.offen()) Spieler.schliesse(); });
  const hin = fn => async () => { if (ansichtJetzt !== 'mediathek') zeigeAnsicht('mediathek'); await lade(); fn(); };
  Palette.quelle(() => [
    ...Object.entries(SEITEN).map(([k, s]) => ({ gruppe: 'Mediathek', text: `Mediathek: ${s.name}`, auch: { platz: 'Treemap größte Dateien aufräumen frei', doppelt: 'Duplikate Kopien', ueberblick: 'Statistik Formate', zeit: 'Kalender Monate Datum', kaputt: 'defekt beschädigt' }[k], fn: hin(() => zeigeSeite(k)) })),
    { gruppe: 'Mediathek', text: 'Mediathek: Überrasch mich', auch: 'Zufall zufällig Shuffle Random', taste: 'U', fn: hin(ueberrasche) }, { gruppe: 'Mediathek', text: 'Mediathek: Alles hier nacheinander abspielen', auch: 'Playlist Durchlauf', fn: hin(() => laufen(seite().eigen ? alle() : M.liste)) }, { gruppe: 'Mediathek', text: 'Mediathek: Alles hier gemischt abspielen', auch: 'Playlist Shuffle Zufall', fn: hin(() => laufen(seite().eigen ? alle() : M.liste, true)) },
    { gruppe: 'Mediathek', text: 'Mediathek: Ordner hinzufügen …', fn: hin(() => ordnerDazu()) }, { gruppe: 'Mediathek', text: 'Mediathek: Neu einlesen', fn: hin(() => einlesen()) }, { gruppe: 'Mediathek', text: 'Mediathek: Liste als CSV speichern …', auch: 'Export Tabelle Excel', fn: hin(csvSpeichern) },
    { gruppe: 'Mediathek', text: 'Mediathek: Letzte Dateiaktionen …', auch: 'Rückgängig umbenannt verschoben', fn: hin(zeigeSchritte) }, { gruppe: 'Mediathek', text: 'Mediathek: Vorschaubilder …', auch: 'Speicher Zwischenspeicher', fn: hin(zeigeBilder) },
    ...(ansichtJetzt === 'mediathek' && M.gewaehlt.size ? [['Umbenennen …', 'umbenennen'], ['In Ordner sortieren …', 'sortieren'], ['Verschieben …', 'verschieben'], ['Kopieren nach …', 'kopieren']].map(([n, a]) => ({ gruppe: 'Mediathek', text: `Auswahl: ${n}`, fn: () => Plan.auf(a, gewaehlte()) })) : []),
    ...M.merk.sammlungen.map(c => ({ gruppe: 'Sammlungen', eigen: true, text: c.name, fn: hin(() => zeigeSeite(`sammlung:${c.id}`)) })), ...M.merk.suchen.map(s => ({ gruppe: 'Gespeicherte Suchen', eigen: true, text: s.name, fn: hin(() => nimmSuche(s)) })),
  ]);
  const zeigeHerkunft = v => hin(() => { M.F = { herkunft: v }; M.q = ''; $('#mt-q').value = ''; zeigeSeite('alle'); })();
  return { springe, nVideos, zeigeHerkunft, M, trifft, trifftText, worteAus, sortiere, spielVon, flaechen, neuePfade, csv, nimmAuf, merkVon, FILTER, Fassung, Spieler, zeigeSeite, einlesen, wendeAn, zurueck, lade, setzeMerk, ordnerDazu, plan: Plan.auf,
    alle, id, lesbar, brauchbar, merkeWahl, neuRechnen, maleRechts, spieleAb, bilderHolen, laufen, tagKey, tagLang, tagKurz, nVideos, svg,
    frageText, ergaenze, fehlt, voraus, bildHtml, bildWort, istKaputt, holeBilder, blaettere, blattZu, SORT, groessteZuerst, fmtBytes, monatKey, inOrdner };
})(fmtBytes);
