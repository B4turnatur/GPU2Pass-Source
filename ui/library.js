// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – library: overview of all videos in the chosen folders. Counterpart in Rust: src/library.rs.
// Structure: data · search and filters · virtual list · pictures · selection · side columns · player · pages · file actions · area
// A file is called `e` here (see the entry in src/library/inventory.rs); added on arrival: name, ordner (folder), t (time of recording), d (length), b/h (dimensions), spiel (game).
'use strict';
const Library = (baseFmtBytes => {
  const call = (command, a = {}) => callModule('mediathek', command, a), main = $('#ansicht-mediathek'), t = x => Language.t(x);
  const TB = 1099511627776, fmtBytes = n => n >= TB ? `${fmtNum(n / TB, 2)} TB` : baseFmtBytes(n); // whole collections run into terabytes
  const nVideos = n => `${fmtNum(n, 0)} ${n === 1 ? 'Video' : 'Videos'}`;
  const FORMAT = { av1: 'AV1', hevc: 'HEVC', h264: 'H.264', vp9: 'VP9', vp8: 'VP8', mpeg4: 'MPEG-4', mpeg2video: 'MPEG-2', mpeg1video: 'MPEG-1', prores: 'ProRes', mjpeg: 'MJPEG', wmv3: 'WMV', vc1: 'VC-1', dnxhd: 'DNxHD' };
  const word = c => FORMAT[c] || String(c || '').toUpperCase();
  const SVG = {
    wechsel: 'M19 8a7.5 7.5 0 0 0-13.6 1.6M5 4.5v5h5M5 16a7.5 7.5 0 0 0 13.6-1.6M19 19.5v-5h-5',
    stern: 'M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z', herz: 'M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.8C19.5 15.4 12 20 12 20z',
    raster: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z', liste: 'M4 6h16M4 12h16M4 18h16', filter: 'M4 5h16l-6 7.5V19l-4-2v-4.5z', mehr: 'M5 12h.01M12 12h.01M19 12h.01', plus: 'M12 5v14M5 12h14', angaben: 'M4 5h16v14H4zM14 5v14',
    auf: 'M4 7h3M4 12h6M4 17h9M18 19V5M15 8l3-3 3 3', ab: 'M4 7h9M4 12h6M4 17h3M18 5v14M15 16l3 3 3-3', suche: 'M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l5 5', weg: 'M7 7l10 10M17 7L7 17', klein: 'M8 9h8v6H8z', gross: 'M4 6h16v12H4z', spiel: 'M8 5l11 7-11 7z', pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z', vor: 'M6 5l9 7-9 7zM17 5v14', rueck: 'M18 5l-9 7 9 7zM7 5v14', voll: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', zeit: 'M5 6h14v13H5zM5 10h14M9 4v4M15 4v4', uhr: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2', platz: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 4v8h8', wuerfel: 'M5 5h14v14H5zM9 9h.01M15 9h.01M12 12h.01M9 15h.01M15 15h.01', misch: 'M4 7h3.5l9 10H20M4 17h3.5l2.4-2.7M13.9 9.9L16.5 7H20M17.5 4.5L20 7l-2.5 2.5M17.5 14.5L20 17l-2.5 2.5', kalender: 'M5 6h14v13H5zM5 10h14M9 4v4M15 4v4M12 12.3l.9 1.7 1.9.3-1.4 1.3.3 1.9-1.7-.9-1.7.9.3-1.9-1.4-1.3 1.9-.3z', doppelt: 'M4 4h11v11H4zM9 15v5h11V9h-5', kaputt: 'M12 4.5L21 19H3zM12 10v4M12 16.5v.1', saeulen: 'M5 20v-7M12 20V5M19 20v-10', ordner: 'M3 6h6l2 2h10v11H3z',
    ton: 'M4 9.5h4L13 5v14l-5-4.5H4zM16 9a4 4 0 0 1 0 6', stumm: 'M4 9.5h4L13 5v14l-5-4.5H4zM16.5 9.5l4 5M20.5 9.5l-4 5' };
  const svg = (n, full = false) => `<svg viewBox="0 0 24 24" aria-hidden="true"${full ? '' : ' class="linie"'}><path d="${SVG[n]}"/></svg>`;

  // ───────── Data ─────────
  const M = { version: 0, byKey: new Map(), memo: { e: {}, ordner: [], sammlungen: [], suchen: [], wahl: {} }, loaded: false, running: null, lastScan: 0, missing: [],
    page: 'alle', q: '', F: {}, sort: 'aufnahme', descending: true, kind: 'raster', size: 210, filterOpen: false, showRight: true, folded: [], more: false, month: '', list: [], rows: [], selected: new Set(), anchor: null, focused: null, pictures: new Map() };
  const EMPTY = Object.freeze({}), real = k => /^[0-9a-f]{16}$/.test(k || '');
  const id = e => real(e.k) ? e.k : `p:${e.key}`;
  /** What somebody noted about this file. If it was shrunk and replaced, what was noted before still applies. */
  function memoOf(e) { const m = M.memo.e; return m[id(e)] || e.v?.map(k => m[k]).find(Boolean) || EMPTY; }
  // s stars · f favourite · w keywords · n note · g last seen (ms) · o spot (s) · x watched to the end
  function setMemo(l, next, quiet = false) {
    const parts = {};
    for (const e of l) {
      const m = { ...memoOf(e), ...(typeof next === 'function' ? next(memoOf(e)) : next) };
      for (const k in m) if (!m[k] || Array.isArray(m[k]) && !m[k].length) delete m[k];
      parts[id(e)] = Object.keys(m).length ? M.memo.e[id(e)] = m : (delete M.memo.e[id(e)], null);
    }
    write({ e: parts });
    if (!quiet) recompute();
  }
  const write = parts => call('merke', { teile: parts }).catch(x => toast(x, true));
  function setPart(k, v) { M.memo[k] = v; write({ [k]: v }); }
  const saveView = () => { M.memo.wahl = { sort: M.sort, ab: M.descending, art: M.kind, gross: M.size, rechts: M.showRight, zu: M.folded, mehr: M.more, laut: M.memo.wahl?.laut, mb: M.memo.wahl?.mb, auto: M.memo.wahl?.auto, tagAus: M.memo.wahl?.tagAus, tagWeg: M.memo.wahl?.tagWeg }; clearTimeout(saveView.timer); saveView.timer = setTimeout(() => write({ wahl: M.memo.wahl }), 500); };

  const DATE = /(?:19|20)\d\d([-._ ]?)(?:0[1-9]|1[0-2])\1(?:0[1-9]|[12]\d|3[01])(?!\d)/, NO_GAME = /^(vid|img|pxl|mov|video|videos|clip|clips|aufnahme|aufnahmen|recording|recordings|replay|replays|screen ?recording|bildschirmaufnahme|capture|captures|desktop|downloads?|\d*)$/i;
  /** Recording programs put the game in front of the date in the name, or it is the folder. Empty if neither says anything. */
  function gameOf(name, folder, roots) {
    const i = name.search(DATE), front = i > 0 ? name.slice(0, i).replace(/[\s._-]+$/, '').replace(/[\s._-]+(ingame)?replay$/i, '').trim() : ''; // "Fortnite_replay_2024.07.29": older recordings from NVIDIA were named like that
    if (front && !NO_GAME.test(front)) return front;
    const o = basename(folder);
    return roots.has(pathKey(folder)) || NO_GAME.test(o) || DATE.test(o) || /:$/.test(o) ? '' : o;
  }
  /** Date.parse silently turns 30 February into 2 March. Such names say nothing about the recording, then the date from Windows applies. */
  function dateOf(a) {
    const t = Date.parse(a);
    return /^\d{4}-\d\d-\d\dT[\d:.]+$/.test(a || '') && new Date(t).getDate() !== +a.slice(8, 10) ? 0 : t;
  }
  function absorb(raw, roots = rootSet()) { const e = complete(raw, roots); M.version++; M.byKey.set(e.key, e); return e; }
  function complete(e, roots = rootSet()) {
    const i = e.i;
    e.key = pathKey(e.p); e.name = basename(e.p); e.ordner = dirname(e.p); e.okey = pathKey(e.ordner);
    e.t = dateOf(e.a) || e.e || e.m;
    e.d = i?.duration || 0;
    [e.b, e.h] = i ? i.rotation % 180 ? [i.height, i.width] : [i.width, i.height] : [0, 0];
    e.spiel = gameOf(stem(e.p), e.ordner, roots);
    e.such = plain(`${e.name} ${e.ordner} ${word(i?.codec)}`);
    e.fuer = null;
    return e;
  }
  const rootSet = () => new Set(M.memo.ordner.map(pathKey));
  const inFolder = (e, o) => { const k = pathKey(o).replace(/\\$/, ''); return e.okey === k || e.okey.startsWith(`${k}\\`); };
  const all = () => [...M.byKey.values()];
  const readable = e => !e.f && !!e.i;
  const missing = e => M.missing.some(o => inFolder(e, o)); // the drive is not there right now

  /** Whoever asks at the same time (opening the area and Ctrl+K) waits for the same run too. */
  const load = () => M.loaded ? Promise.resolve() : load.pending ||= loadNow().finally(() => { load.pending = null; });
  async function loadNow() {
    try {
      const m = await call('merk');
      M.memo = { ...M.memo, ...m, e: isObj(m.e) ? m.e : {} };
      for (const k of ['ordner', 'sammlungen', 'suchen']) if (!Array.isArray(M.memo[k])) M.memo[k] = [];
      const w = isObj(M.memo.wahl) ? M.memo.wahl : {};
      if (SORT[w.sort]) M.sort = w.sort;
      if (typeof w.ab === 'boolean') M.descending = w.ab;
      if (['raster', 'liste'].includes(w.art)) M.kind = w.art;
      if (w.gross > 0) M.size = clamp(w.gross, 130, 420);
      if (typeof w.rechts === 'boolean') M.showRight = w.rechts;
      if (Array.isArray(w.zu)) M.folded = w.zu;
      M.more = !!w.mehr;
      if (w.mb > 0) call('bilder_grenze', { mb: w.mb }).catch(() => {});
      await loadIndex();
      M.loaded = true;
    } catch (x) { toast(x, true); log('Mediathek', String(x)); }
  }
  async function loadIndex() {
    M.byKey.clear();
    if (!M.memo.ordner.length) return;
    const r = await call('laden', { ordner: M.memo.ordner }), w = rootSet();
    for (const e of r.eintraege) absorb(e, w);
    M.version++;
  }
  async function scan(rereadAll = false) {
    if (!M.memo.ordner.length || M.running) return;
    if (!state.tools) { if (!scan.timer) scan.timer = setTimeout(() => { scan.timer = 0; scan(rereadAll); }, 500); return; } // right after the start ffmpeg is still being looked for
    M.running = { phase: 'suchen', fertig: 0, gesamt: 0 };
    paintRunBar();
    try { await call('einlesen', { ordner: M.memo.ordner, alles: rereadAll }); } catch (x) { M.running = null; paintRunBar(); toast(x, true); }
  }
  listen('mediathek-lauf', l => {
    if (l.phase !== 'fertig') { M.running = l; return paintRunBar(); }
    const again = M.again;
    M.running = M.again = null;
    M.lastScan = Date.now();
    M.missing = l.fehlend || [];
    if (l.fehler) toast(l.fehler, true);
    if (l.gesperrt) log('Mediathek', `${l.gesperrt} Ordner ließen sich nicht lesen.`);
    paintRunBar();
    recompute();
    if (again) scan();
  });
  listen('mediathek-neu', x => {
    const w = rootSet();
    for (const p of x.weg) { M.byKey.delete(pathKey(p)); M.version++; }
    for (const e of x.eintraege) if (M.memo.ordner.some(o => pathKey(e.p).startsWith(pathKey(o)))) absorb(e, w);
    if (x.weg.length || x.eintraege.length) soon();
  });
  /** Many messages arrive while scanning: redraw them together. */
  function soon() { soon.timer ||= setTimeout(() => { soon.timer = 0; recompute(); }, M.byKey.size > 2000 ? 900 : 300); }

  async function addFolders(next) {
    const l = next || [].concat(await T.dialog.open({ directory: true, multiple: true }) || []);
    const fresh = l.filter(p => !M.memo.ordner.some(o => pathKey(o) === pathKey(p)));
    if (!fresh.length) return;
    setPart('ordner', [...M.memo.ordner, ...fresh]);
    await loadIndex();
    recompute();
    if (M.running) M.again = true; else scan();
  }
  async function dropFolder(o) {
    if (!await ask({ title: 'Ordner aus der Mediathek nehmen?', text: `„${o}“ wird hier nicht mehr gezeigt. Die Videos bleiben, wo sie sind, auch Sterne und Notizen bleiben gemerkt.`, ok: 'Herausnehmen' })) return;
    setPart('ordner', M.memo.ordner.filter(x => x !== o));
    if (M.page.startsWith('ordner:')) M.page = 'alle';
    await loadIndex();
    recompute();
  }

  // ───────── Search and filters ─────────
  const MB = 1048576, GB = 1073741824, level = (name, from, to) => ({ name, matches: v => v >= from && v < to });
  const FILTER = {
    hoehe: { name: 'Auflösung', wert: e => Math.min(e.b, e.h), stufen: { uhd: level('4K und mehr', 2000, 1e9), qhd: level('1440p', 1300, 2000), fhd: level('1080p', 1000, 1300), hd: level('720p', 700, 1000), sd: level('Kleiner', 1, 700) } },
    fps: { name: 'Bildrate', wert: e => e.i?.fps || 0, stufen: { a: level('Bis 30 fps', .1, 31), b: level('31 bis 60 fps', 31, 61), c: level('Über 60 fps', 61, 1e9) } },
    laenge: { name: 'Länge', wert: e => e.d, stufen: { a: level('Unter 1 Minute', .001, 60), b: level('1 bis 5 Minuten', 60, 300), c: level('5 bis 20 Minuten', 300, 1200), d: level('20 bis 60 Minuten', 1200, 3600), e: level('Über 1 Stunde', 3600, 1e12) } },
    groesse: { name: 'Größe', wert: e => e.s, stufen: { a: level('Unter 100 MB', 0, 100 * MB), b: level('100 MB bis 1 GB', 100 * MB, GB), c: level('1 bis 5 GB', GB, 5 * GB), d: level('Über 5 GB', 5 * GB, 1e18) } },
  };
  // A filter of its own, because history and versions have a say too
  const ORIGIN = { ja: 'Von GPU2Pass', nein: 'Noch nicht verkleinert' };
  /** From the history: path → size of everything that was made here */
  let madeHereMap = null;
  const madeHere = e => { if (madeHereMap?.n !== hist.length || madeHereMap.t !== hist[0]?.t) madeHereMap = { n: hist.length, t: hist[0]?.t, m: new Map(hist.filter(h => h.o).map(h => [pathKey(h.o), h.b])) }; return madeHereMap.m.get(e.key) === e.s; };
  const isShrunk = e => madeHere(e) || Variants.variantsOf(e).length > 1;
  /** For comparing: lower case, without accents */
  const plain = t => String(t).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss');
  const dayKey = ms => new Date(ms).toLocaleDateString('sv-SE'), monatKey = ms => dayKey(ms).slice(0, 7);
  function matches(e, F) {
    if (F.format && e.i?.codec !== F.format) return false;
    for (const k in FILTER) if (F[k] && !FILTER[k].stufen[F[k]]?.matches(FILTER[k].wert(e))) return false;
    if (F.herkunft && !(F.herkunft === 'ja' ? madeHere(e) : readable(e) && !isShrunk(e))) return false;
    if (F.hdr && (!e.i || (F.hdr === 'ja') !== !!e.i.hdr)) return false;
    if (F.sterne && !((memoOf(e).s || 0) >= +F.sterne)) return false;
    return !(F.von && dayKey(e.t) < F.von || F.bis && dayKey(e.t) > F.bis);
  }
  /** Every word has to occur: in name, folder, format, keywords or note. Upper case, lower case and accents do not matter. "A sentence" in quotation marks counts as a whole, a minus in front excludes. */
  function wordsFrom(q) { return [...plain(q).matchAll(/(-?)(?:"([^"]+)"|(\S+))/g)].map(m => ({ nicht: !!m[1] && !!(m[2] || m[3]), w: m[2] || m[3] })); }
  function matchesText(e, words) {
    if (!words.length) return true;
    const m = memoOf(e), text = m.w || m.n ? `${e.such} ${plain(`${(m.w || []).join(' ')} ${m.n || ''}`)}` : e.such;
    return words.every(x => text.includes(x.w) !== x.nicht);
  }
  const shuffled = l => { const r = [...l]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };
  /** Original and shrunk version are one recording; what comes first stays. */
  const dedupe = l => { const have = new Set(); return l.filter(e => { const k = id(Variants.variantsOf(e)[0]); return !have.has(k) && have.add(k); }); };
  const active = F => Object.keys(F).filter(k => F[k]).length;
  const names = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
  const SORT = { aufnahme: ['Aufnahmezeit', e => e.t], name: ['Name', null], groesse: ['Größe', e => e.s], laenge: ['Länge', e => e.d], datenrate: ['Datenrate', e => e.i?.bitrate || 0], bild: ['Auflösung', e => e.b * e.h], format: ['Format', e => word(e.i?.codec)], dazu: ['Neu in der Mediathek', e => e.z], sterne: ['Sterne', e => memoOf(e).s || 0], gesehen: ['Zuletzt gesehen', e => memoOf(e).g || 0] };
  const biggestFirst = k => !['name', 'format'].includes(k); // that is the way round people usually start with
  /** What is at the top and the bottom of the list, for example "6.4 GB → 57 MB". Empty if there is nothing to show. */
  function rangeText(l, sort, reversed) {
    if (!biggestFirst(sort)) return reversed ? 'Z → A' : 'A → Z';
    const w = SORT[sort][1], values = l.map(w).filter(v => v > 0);
    if (!values.length) return '';
    let from = values[0], to = from;
    for (const v of values) { if (v < from) from = v; if (v > to) to = v; }
    const dayOf = kind => v => new Date(v).toLocaleDateString(Language.locale, kind);
    const display = { groesse: fmtBytes, laenge: v => fmtTime(v, 0), datenrate: v => `${fmtNum(v / 1e6, 0)} Mbit/s`, sterne: v => `${v} ★`, beste: v => String(v - 1), bild: v => `${p(l.find(e => w(e) === v))}p` }[sort] ||
      dayOf(new Date(from).getFullYear() === new Date(to).getFullYear() ? { day: 'numeric', month: 'short' } : { month: 'short', year: 'numeric' });
    const ends = [display(to), display(from)];
    return (ends[0] === ends[1] ? ends.slice(1) : reversed ? ends : ends.reverse()).join(' → ');
  }
  function sortBy(l, sort, reversed) {
    const w = SORT[sort][1], r = reversed ? -1 : 1;
    if (!w) return l.sort((a, b) => r * names.compare(a.name, b.name));
    const v = new Map(l.map(e => [e, w(e)]));
    return l.sort((a, b) => { const x = v.get(a), y = v.get(b); return x < y ? -r : x > y ? r : names.compare(a.name, b.name); });
  }
  const started = m => m.o > 0 && !m.x;
  const PAGES = {
    alle: { name: 'Alle Videos', matches: () => true }, favoriten: { name: 'Favoriten', matches: e => memoOf(e).f, leer: 'Noch keine Favoriten. Ein Klick auf das Herz oder die Taste F merkt ein Video hier.' },
    weiter: { name: 'Weiter ansehen', matches: e => started(memoOf(e)), fest: 'gesehen', leer: 'Hier stehen Videos, die du angefangen, aber nicht zu Ende gesehen hast.' },
    zuletzt: { name: 'Zuletzt gesehen', matches: e => memoOf(e).g, fest: 'gesehen', leer: 'Hier stehen die Videos, die du in der Mediathek abgespielt hast.' },
    zeit: { name: 'Zeitleiste', matches: e => !M.month || monatKey(e.t).startsWith(M.month), fest: 'aufnahme', gruppe: e => dayKey(e.t) },
    platz: { name: 'Speicherplatz', eigen: true }, doppelt: { name: 'Doppelte Videos', eigen: true },
    kaputt: { name: 'Kaputt oder leer', matches: e => isBroken(e), leer: 'Alle Dateien ließen sich lesen.' }, ueberblick: { name: 'In Zahlen', eigen: true },
  };
  const isBroken = e => !!e.f && !['wolke', 'arbeit'].includes(e.f);
  function page() {
    const s = M.page, i = s.indexOf(':'), kind = s.slice(0, i), value = s.slice(i + 1);
    if (i < 0) return PAGES[s];
    if (kind === 'ordner') return { name: basename(value) || value, ownName: true, matches: e => inFolder(e, value) };
    if (kind === 'wort') return { name: value, ownName: true, matches: e => memoOf(e).w?.includes(value) };
    const x = M.memo.sammlungen.find(c => c.id === value);
    const inside = new Set(x?.l || []);
    return { name: x?.name || '', ownName: true, matches: e => inside.has(id(e)) || e.v?.some(k => inside.has(k)), leer: 'Diese Sammlung ist noch leer. Wähle Videos aus und klick rechts auf „In eine Sammlung …“.' };
  }
  function recompute() {
    if (!M.loaded || currentArea !== 'mediathek') { M.stale = true; return; }
    M.stale = false;
    const s = page();
    paintPage();
    if (s.eigen) { M.list = []; paintHead(); ownPage(); return paintRight(); }
    const words = wordsFrom(M.q);
    M.list = sortBy(all().filter(e => s.matches(e) && matches(e, M.F) && matchesText(e, words)), s.fest || M.sort, s.fest ? true : M.descending);
    const have = new Set(M.list.map(e => e.key));
    for (const k of M.selected) if (!have.has(k)) M.selected.delete(k);
    if (!have.has(M.focused)) M.focused = null;
    paintHead();
    frame();
    paintRight(); // before arrange(): whether the right column is there decides the width
    arrange();
  }

  // ───────── Virtual list: only what is visible gets drawn ─────────
  const GAP = 10, ROW_H = 46, HEAD_H = 36;
  let viewport = null, track = null, shown = new Map();
  /** Turn the list into rows: { y, h, von (from), bis (to) } with videos or { y, h, titel (title) }. */
  function arrange() {
    if (!track) return;
    M.width = viewport.clientWidth;
    const s = page(), wide = M.width - 24, list = M.kind === 'liste', columnsNow = list ? 1 : Math.max(1, Math.floor((wide + GAP) / (M.size + GAP))), kw = list ? wide : (wide - GAP * (columnsNow - 1)) / columnsNow;
    const h = list ? ROW_H : Math.round(kw * 9 / 16) + 46 + GAP;
    M.columns = columnsNow;
    M.rows = [];
    let y = 0, i = 0;
    while (i < M.list.length) {
      const g = s.gruppe?.(M.list[i]);
      let end = M.list.length;
      if (s.gruppe) { end = i; while (end < M.list.length && s.gruppe(M.list[end]) === g) end++; M.rows.push({ y, h: HEAD_H, titel: g, von: i, bis: end }); y += HEAD_H; }
      for (; i < end; i += columnsNow) { M.rows.push({ y, h, von: i, bis: Math.min(end, i + columnsNow) }); y += h; }
      i = end;
    }
    track.style.height = `${y}px`;
    track.style.setProperty('--kw', `${kw}px`);
    track.classList.toggle('als-liste', list);
    shown.forEach(n => n.remove());
    shown.clear();
    draw();
    const empty = $('#mt-leer');
    empty.hidden = !!M.list.length;
    if (!M.list.length) empty.innerHTML = emptyText(s);
  }
  function emptyText(s) {
    if (!M.memo.ordner.length) return '';
    if (M.running && !M.byKey.size) return '<p>Die Ordner werden durchsucht …</p>';
    if (M.q || active(M.F)) return '<p>Dazu passt kein Video.</p><button class="btn" data-akt="filterLeeren">Suche und Filter leeren</button>';
    return `<p>${s.leer || 'Hier sind keine Videos.'}</p>`;
  }
  function draw() {
    if (!track || !viewport.clientHeight) return;
    const o = viewport.scrollTop - track.offsetTop - 300, u = viewport.scrollTop - track.offsetTop + viewport.clientHeight + 300, Z = M.rows;
    let a = 0, b = Z.length;
    while (a < b) { const m = a + b >> 1; if (Z[m].y + Z[m].h < o) a = m + 1; else b = m; }
    const wanted = new Set();
    for (let k = a; k < Z.length && Z[k].y < u; k++) wanted.add(k);
    for (const [k, n] of shown) if (!wanted.has(k)) { n.remove(); shown.delete(k); }
    const next = [...wanted].filter(k => !shown.has(k));
    if (next.length) {
      const holder = document.createElement('div');
      holder.innerHTML = next.map(k => rowOf(Z[k])).join('');
      [...holder.children].forEach((n, j) => { shown.set(next[j], n); track.append(n); });
      fetchPictures();
    }
  }
  const rowOf = z => z.titel !== undefined ? `<div class="mt-gruppe" role="presentation" style="top:${z.y}px"><b translate="no">${esc(dayLong(z.titel))}</b><span>${nVideos(z.bis - z.von)}</span></div>`
    : `<div class="mt-zeile" role="presentation" style="top:${z.y}px">${M.list.slice(z.von, z.bis).map((e, j) => (M.kind === 'liste' ? rowLine : cardHtml)(e, z.von + j)).join('')}</div>`;
  const dayLong = k => new Date(`${k}T12:00`).toLocaleDateString(Language.locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const dayShort = ms => ms ? new Date(ms).toLocaleDateString(Language.locale, { day: '2-digit', month: '2-digit', year: 'numeric' }) : '–';
  const p = e => Math.min(e.b, e.h), dimsText = e => e.i ? `${p(e)}p${e.i.fps ? Math.round(e.i.fps) : ''}` : '';
  /** Short reason why there are no details. */
  const stateText = e => missing(e) ? 'Laufwerk fehlt' : !e.f ? e.i ? '' : 'Wird gelesen …' : { leer: 'Leere Datei', arbeit: 'Wird noch geschrieben', wolke: 'Nur online' }[e.f] || (/Keine Videospur/.test(e.f) ? 'Kein Bild darin' : 'Nicht lesbar');
  /** The error message in plain words; otherwise its last line, before that is only the command. */
  const reason = f => /moov atom not found|Invalid data found|EBML header/.test(f) ? 'Die Datei ist beschädigt oder kein Video.' : String(f).trim().split('\n').pop();
  function pictureHtml(e) {
    const m = memoOf(e), b = M.pictures.get(e.k), z = stateText(e), n = Variants.count(e);
    return `<div class="mt-bild">${b ? `<img src="${esc(fileUrl(b))}" alt="" draggable="false">` : ''}${z ? `<em class="${isBroken(e) ? 'schlecht' : ''}">${z}</em>` : ''}${e.d ? `<span class="mt-dauer">${fmtTime(e.d, 0)}</span>` : ''}` +
      `<span class="mt-marken">${madeHere(e) ? '<i title="Laut Verlauf hier verkleinert">GPU2Pass</i>' : ''}${e.i?.hdr ? '<i>HDR</i>' : ''}${n > 1 ? `<i title="Original und verkleinerte Fassung sind beide da">${n} Fassungen</i>` : ''}</span>${started(m) && e.d ? `<u style="width:${clamp(m.o / e.d * 100, 1, 100)}%"></u>` : ''}</div>`;
  }
  const heart = (e, i) => { const on = !!memoOf(e).f; return `<button class="mt-herz${on ? ' an' : ''}" data-herz="${i}" tabindex="-1" aria-pressed="${on}" aria-label="Favorit" title="Favorit (F)">${svg('herz', on)}</button>`; };
  const starsText = n => n ? `<span class="mt-st" title="${n} von 5 Sternen">${'★'.repeat(n)}</span>` : '';
  const attr = (e, i) => `role="option" id="mt-e${i}" data-i="${i}" aria-selected="${M.selected.has(e.key)}"`;
  const classOf = e => `${M.selected.has(e.key) ? ' an' : ''}${M.focused === e.key ? ' fokus' : ''}`;
  const cardHtml = (e, i) => `<div class="mt-karte${classOf(e)}" ${attr(e, i)}>${pictureHtml(e)}<b translate="no" title="${esc(e.p)}">${esc(e.name)}</b><small>${[dayShort(e.t), fmtBytes(e.s), dimsText(e)].filter(Boolean).join(' · ')}${starsText(memoOf(e).s)}</small>${heart(e, i)}</div>`;
  const rowLine = (e, i) => `<div class="mt-reihe${classOf(e)}" ${attr(e, i)}>${pictureHtml(e)}<b translate="no" title="${esc(e.p)}">${esc(e.name)}<small>${esc(e.ordner)}</small></b><span>${dayShort(e.t)}</span><span>${e.d ? fmtTime(e.d, 0) : '–'}</span><span>${fmtBytes(e.s)}</span><span translate="no">${esc(word(e.i?.codec)) || '–'}</span><span>${dimsText(e) || '–'}</span><span>${starsText(memoOf(e).s)}</span>${heart(e, i)}</div>`;
  // ───────── Pictures ─────────
  const pump = { pending: [], running: 0 }, AT_ONCE = clamp(Math.floor((navigator.hardwareConcurrency || 8) / 2), 4, 12);
  function fetchPictures() {
    const now = performance.now(), scrolling = now - (pump.recent || 0) < 150;
    pump.recent = now;
    clearTimeout(pump.timer);
    pump.timer = setTimeout(() => { // scrolling quickly does not start anything
      const o = $('#mt-inhalt').getBoundingClientRect(), near = n => { const r = n.getBoundingClientRect(); return r.bottom > o.top - 200 && r.top < o.bottom + 200; };
      const have = [...viewport ? track.querySelectorAll('[data-i]') : []].filter(near).map(n => +n.dataset.i);
      pump.pending = [...[...main.querySelectorAll('[data-bild]')].filter(near).map(n => M.byKey.get(n.dataset.bild)), ...have.map(i => M.list[i]), ...ahead(M.list, have[0], have.at(-1))].filter(needs);
      runPump();
    }, scrolling ? 90 : 0);
  }
  /** What comes into view next: two pages ahead, one back. Only once everything visible is there. */
  const ahead = (l, from, to) => { const n = to - from + 1; return n > 0 ? [...l.slice(to + 1, to + 1 + 2 * n), ...l.slice(Math.max(0, from - n), from)] : []; };
  const needs = e => e && readable(e) && real(e.k) && !M.pictures.has(e.k) && !missing(e);
  function runPump() {
    const atMost = state.running || extra.current ? 1 : AT_ONCE; // do not get in the way of running work
    while (pump.running < atMost && pump.pending.length) {
      const e = pump.pending.shift();
      if (!needs(e)) continue;
      pump.running++;
      M.pictures.set(e.k, null);
      call('bild', { pfad: e.p, k: e.k, dauer: e.d }).then(b => { M.pictures.set(e.k, b); showPicture(e, b); }).catch(x => { if (/Abgebrochen/.test(x)) M.pictures.delete(e.k); else if (e.art === 'bild') { M.pictures.set(e.k, e.p); showPicture(e, e.p); } /* the window can show WebP and AVIF itself */ }).finally(() => { pump.running--; runPump(); }); // leave() empties the queue
    }
  }
  function showPicture(e, b) {
    for (const n of main.querySelectorAll('.mt-karte, .mt-reihe')) if (M.list[+n.dataset.i]?.k === e.k && !n.querySelector('.mt-bild img')) n.querySelector('.mt-bild').insertAdjacentHTML('afterbegin', `<img src="${esc(fileUrl(b))}" alt="" draggable="false">`);
    for (const n of main.querySelectorAll('[data-bild]')) if (M.byKey.get(n.dataset.bild)?.k === e.k && !n.querySelector('img')) n.insertAdjacentHTML('afterbegin', `<img src="${esc(fileUrl(b))}" alt="" draggable="false">`);
    const g = main.querySelector('.mt-gross img');
    if (g && g.dataset.k === e.k) g.src = fileUrl(b);
  }
  // Scrub through the video: the mouse above the picture chooses the spot
  const scrubbing = { e: null, l: null };
  function scrub(ev, list = M.list) {
    const n = ev.target.closest?.('.mt-bild'), z = n?.closest('[data-i]'), e = z && list[+z.dataset.i];
    if (!e) return endScrub();
    scrubbing.x = clamp((ev.clientX - n.getBoundingClientRect().left) / n.offsetWidth, 0, .999);
    if (scrubbing.n !== n) {
      endScrub();
      if (!readable(e) || !real(e.k) || missing(e) || e.d < 2) return;
      Object.assign(scrubbing, { e, n, l: null });
      scrubbing.timer = setTimeout(() => call('streifen', { pfad: e.p, k: e.k, dauer: e.d }).then(l => {
        if (scrubbing.e !== e) return;
        l.forEach(q => { new Image().src = fileUrl(q); });
        scrubbing.l = l;
        paintScrub();
      }).catch(() => {}), 220);
    }
    paintScrub();
  }
  function paintScrub() {
    if (!scrubbing.l || !scrubbing.n?.isConnected) return;
    let b = scrubbing.n.querySelector('.mt-blatt');
    if (!b) { scrubbing.n.insertAdjacentHTML('beforeend', '<div class="mt-blatt"><img alt="" draggable="false"><i></i></div>'); b = scrubbing.n.lastElementChild; }
    const src = fileUrl(scrubbing.l[Math.floor(scrubbing.x * scrubbing.l.length)]);
    if (b.dataset.src !== src) { b.dataset.src = src; b.firstChild.src = src; }
    b.lastChild.style.left = `${scrubbing.x * 100}%`;
  }
  function endScrub() { clearTimeout(scrubbing.timer); scrubbing.n?.querySelector('.mt-blatt')?.remove(); scrubbing.n = scrubbing.e = scrubbing.l = null; }

  // ───────── Selection ─────────
  const selectedEntries = () => M.list.filter(e => M.selected.has(e.key));
  function pick(keys, focused) {
    M.selected = new Set(keys);
    if (focused) M.focused = focused;
    for (const n of track?.querySelectorAll('[data-i]') || []) {
      const e = M.list[+n.dataset.i], on = M.selected.has(e?.key);
      n.classList.toggle('an', on);
      n.classList.toggle('fokus', e?.key === M.focused);
      n.setAttribute('aria-selected', on);
    }
    const i = M.list.findIndex(e => e.key === M.focused);
    if (i >= 0) viewport.setAttribute('aria-activedescendant', `mt-e${i}`); else viewport.removeAttribute('aria-activedescendant');
    paintRight();
    paintFoot();
  }
  function clickOn(i, ev) {
    const e = M.list[i], ctrl = ev.ctrlKey || ev.metaKey;
    if (ev.shiftKey) {
      const a = Math.max(0, M.list.findIndex(x => x.key === (M.anchor || M.focused))), l = M.list.slice(Math.min(a, i), Math.max(a, i) + 1).map(x => x.key);
      return pick(ctrl ? [...M.selected, ...l] : l, e.key);
    }
    M.anchor = e.key;
    if (!ctrl) return pick([e.key], e.key);
    const s = new Set(M.selected);
    if (!s.delete(e.key)) s.add(e.key);
    pick(s, e.key);
  }
  function goTo(key, ev) {
    if (!M.list.length) return false;
    const i = M.list.findIndex(e => e.key === M.focused), z = M.rows.filter(x => x.titel === undefined), k = z.findIndex(x => i >= x.von && i < x.bis), pageSize = Math.max(1, Math.floor(viewport.clientHeight / (z[0]?.h || 100)));
    const rowEl = d => { const n = z[clamp(k + d, 0, z.length - 1)]; return Math.min(n.bis - 1, n.von + i - z[k].von); };
    const j = i < 0 ? 0 : { ArrowLeft: () => i - 1, ArrowRight: () => i + 1, ArrowUp: () => rowEl(-1), ArrowDown: () => rowEl(1), PageUp: () => rowEl(-pageSize), PageDown: () => rowEl(pageSize), Home: () => 0, End: () => M.list.length - 1 }[key]();
    if (!M.list[j]) return true;
    clickOn(j, { shiftKey: ev.shiftKey });
    showIndex(j);
    return true;
  }
  function showIndex(i) {
    const z = M.rows.find(x => x.titel === undefined && i >= x.von && i < x.bis);
    if (!z) return;
    const y = z.y + track.offsetTop, headHeight = M.kind === 'liste' ? 30 : 0;
    if (y - headHeight < viewport.scrollTop) viewport.scrollTop = y - 8 - headHeight; else if (y + z.h > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = y + z.h - viewport.clientHeight + 4;
    draw();
  }

  // ───────── Original and shrunk version ─────────
  const tolerance = d => Math.max(0.5, d * 0.003), sameLength = (a, b) => a.d > 0 && Math.abs(a.d - b.d) <= tolerance(a.d);
  const Variants = (() => {
    let group = new Map(), forWhat = '';
    /** Files belong together if the history knows them as source and result, or if the name is only longer by the suffix (".g2p"). The length always has to match. */
    function build() {
      const now = `${M.version}|${hist.length}|${hist[0]?.t}|${S.out.suffix}`;
      if (forWhat === now) return;
      forWhat = now;
      group = new Map();
      const byStem = new Map(), suffix = [...new Set([OutputName.tagOf(S.out.suffix), '.g2p'])].filter(Boolean), l = all().filter(e => readable(e) && e.d > 0);
      const base = new Map(l.map(e => [e, stem(e.p).toLowerCase()]));
      for (const e of l) { const k = base.get(e); if (byStem.has(k)) byStem.get(k).push(e); else byStem.set(k, [e]); }
      const link = (large, isShrunk) => {
        if (large === isShrunk || large.k === isShrunk.k || !sameLength(large, isShrunk)) return;
        const a = group.get(large.key) || [large], b = group.get(isShrunk.key) || [isShrunk];
        if (a === b) return;
        const g = [...a, ...b].sort((x, y) => y.s - x.s);
        for (const x of g) group.set(x.key, g);
      };
      for (const e of l) for (const z of suffix) {
        const s = base.get(e);
        if (!s.endsWith(z) || s.length === z.length) continue;
        const c = (byStem.get(s.slice(0, -z.length)) || []).filter(x => sameLength(x, e)), q = c.find(x => x.okey === e.okey) || c[0];
        if (q) link(q, e);
      }
      for (const h of hist) { const a = h.p && M.byKey.get(pathKey(h.p)), b = h.o && M.byKey.get(pathKey(h.o)); if (a && b && readable(a) && readable(b)) link(a, b); }
    }
    return { count: e => { build(); return group.get(e.key)?.length || 1; }, variantsOf: e => { build(); return group.get(e.key) || [e]; }, all: () => { build(); return [...new Set(group.values())]; } };
  })();

  // ───────── Is shrinking worth it? ─────────
  /** Pretend that the file is in the queue: then exactly the estimate from there applies, with the current settings. */
  const asJob = e => e.fuer ||= { path: e.p, info: { ...e.i, path: e.p, name: e.name, size: e.s }, segs: [{ start: 0, end: e.d }], act: 0, geo: noGeo(), custom: null, off: false, status: 'ready' };
  const estimate = e => { if (!readable(e) || !e.d) return null; try { return Potential.estimate(asJob(e)); } catch { return null; } };
  const WORTH_IT = { viel: 'viel kleiner', wenig: 'etwas kleiner', kaum: 'lohnt kaum', unklar: 'unklar' };

  // ───────── Structure, head, left column ─────────
  function build() {
    main.innerHTML = `<div class="mt">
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
    $('#mt-q').addEventListener('input', ev => { M.q = ev.target.value; clearTimeout(build.timer); build.timer = setTimeout(recompute, M.byKey.size > 3000 ? 160 : 60); });
    $('#mt-gross').addEventListener('input', ev => { M.size = +ev.target.value; saveView(); paintHead(); if (viewport) arrange(); });
    $('#mt-sort').addEventListener('change', ev => { M.sort = ev.target.value; M.descending = biggestFirst(M.sort); saveView(); recompute(); });
    new ResizeObserver(() => { if (viewport?.isConnected && viewport.clientWidth && viewport.clientWidth !== M.width) arrange(); else draw(); if (M.page === 'platz') StoragePage.card(); }).observe($('#mt-inhalt'));
  }
  const pageTab = (s, name, n, more = '', picture = '') => `<button class="mt-tab${M.page === s ? ' an' : ''}" data-seite="${esc(s)}"${M.page === s ? ' aria-current="page"' : ''}${more}>${picture ? svg(picture) : ''}${name[0] === '<' ? name : `<span>${name}</span>`}${n ? `<i>${fmtNum(n, 0)}</i>` : ''}</button>`;
  const verbatim = x => `<span translate="no">${esc(x)}</span>`;
  /** Folders as a tree: the subfolders on the way to the chosen one are shown. */
  function tree(root) {
    const now = M.page.startsWith('ordner:') ? pathKey(M.page.slice(7)) : '', out = [];
    const number = new Map();
    for (const e of M.byKey.values()) if (inFolder(e, root)) {
      let o = e.ordner;
      const short = root.replace(/\\$/, '').length;
      for (;;) { const k = pathKey(o), z = number.get(k); if (z) z.n++; else number.set(k, { o, n: 1 }); if (o.length <= short) break; o = dirname(o); }
    }
    const walk = (o, depth) => {
      const k = pathKey(o).replace(/\\$/, '');
      out.push(pageTab(`ordner:${o}`, verbatim(depth ? basename(o) : basename(o) || o), number.get(k)?.n, ` style="--tiefe:${depth}" title="${esc(o)}"${depth ? '' : ' data-wurzel="1"'}${M.missing.includes(o) ? ' data-weg="1"' : ''}`, depth ? '' : 'ordner'));
      if (now !== k && !now.startsWith(`${k}\\`)) return;
      [...number].filter(([x]) => x.startsWith(`${k}\\`) && !x.slice(k.length + 1).includes('\\')).sort((a, b) => names.compare(a[1].o, b[1].o)).forEach(([, z]) => walk(z.o, depth + 1));
    };
    walk(root, 0);
    return out.join('');
  }
  function paintPage() {
    const l = all(), n = f => l.reduce((a, e) => a + (f(e) ? 1 : 0), 0), words = new Map(), had = $('#mt-rand').contains(document.activeElement) && document.activeElement.dataset.seite;
    for (const e of l) for (const w of memoOf(e).w || []) words.set(w, (words.get(w) || 0) + 1);
    const m = M.memo, part = (id, title, html) => { if (!html) return ''; const folded = M.folded.includes(id); return `<div class="mt-block"><h3><button data-klapp="${id}" aria-expanded="${!folded}">${title}</button></h3>${folded ? '' : html}</div>`; };
    const f = $('#mt-rand'), top = f.scrollTop;
    f.innerHTML = '<div class="mt-block">' + pageTab('alle', 'Alle Videos', l.length, '', 'raster') + pageTab('favoriten', 'Favoriten', n(PAGES.favoriten.matches), '', 'herz') + pageTab('weiter', 'Weiter ansehen', n(PAGES.weiter.matches), '', 'spiel') + pageTab('zuletzt', 'Zuletzt gesehen', 0, '', 'uhr') + pageTab('zeit', 'Zeitleiste', 0, '', 'zeit') + '</div>' +
      part('ordner', 'Deine Ordner', m.ordner.map(tree).join('')) +
      part('sammlung', 'Sammlungen', m.sammlungen.map(c => pageTab(`sammlung:${c.id}`, verbatim(c.name), c.l.length)).join('')) +
      part('auf', 'Aufräumen', pageTab('platz', 'Speicherplatz', 0, '', 'platz') + pageTab('doppelt', 'Doppelte Videos', 0, '', 'doppelt') + pageTab('kaputt', 'Kaputt oder leer', n(isBroken), '', 'kaputt') + pageTab('ueberblick', 'In Zahlen', 0, '', 'saeulen')) +
      part('wort', 'Schlagworte', [...words].sort((a, b) => names.compare(a[0], b[0])).map(([w, z]) => pageTab(`wort:${w}`, verbatim(w), z)).join('')) +
      part('suche', 'Gespeicherte Suchen', m.suchen.map((s, i) => `<button class="mt-tab" data-suche="${i}">${verbatim(s.name)}</button>`).join(''));
    f.scrollTop = top;
    if (had) f.querySelector(`[data-seite="${CSS.escape(had)}"]`)?.focus();
  }
  function fold(id) {
    M.folded = M.folded.includes(id) ? M.folded.filter(x => x !== id) : [...M.folded, id];
    saveView(); paintPage();
    $(`#mt-rand [data-klapp="${id}"]`)?.focus();
  }
  function showPage(s) {
    const part = s.includes(':') ? s.slice(0, s.indexOf(':')) : ['platz', 'doppelt', 'kaputt', 'ueberblick'].includes(s) ? 'auf' : '';
    if (M.folded.includes(part)) { M.folded = M.folded.filter(x => x !== part); saveView(); } // what is open has to be visible on the left
    if (s !== M.page) { M.page = s; M.selected.clear(); M.focused = M.anchor = null; if (viewport) viewport.scrollTop = 0; }
    recompute();
  }
  function paintHead() {
    const s = page(), h = $('#mt-titel'), list = !s.eigen && M.memo.ordner.length > 0, n = active(M.F);
    h.innerHTML = s.ownName ? verbatim(s.name) : s.name;
    for (const x of ['#mt-q', '#mt-filterknopf', '#mt-ordnung', '#mt-angaben', '#mt-los']) $(x).hidden = !list;
    main.querySelector('[data-akt=alleSpielen]').disabled = !M.list.length;
    main.querySelector('.mt-sort').hidden = !list || !!s.fest;
    $('#mt-gross').value = M.size;
    $('#mt-gross').style.setProperty('--at', `${(M.size - 130) / 290 * 100}%`);
    if ($('#mt-q').value !== M.q) $('#mt-q').value = M.q;
    $('#mt-sort').value = M.sort;
    const r = $('#mt-richtung'), text = M.descending ? 'Absteigend, umkehren' : 'Aufsteigend, umkehren';
    const ends = list && !s.fest ? rangeText(M.list, M.sort, M.descending) : '';
    r.innerHTML = `${svg(M.descending ? 'ab' : 'auf')}${ends && `<span translate="no">${ends}</span>`}`; r.title = text; r.setAttribute('aria-label', text);
    $('#mt-filterknopf').querySelector('span').textContent = n ? `Filter (${n})` : 'Filter';
    $('#mt-filterknopf').classList.toggle('an', n > 0);
    $('#mt-filterknopf').setAttribute('aria-expanded', M.filterOpen);
    for (const b of $$('#mt-art button')) { b.classList.toggle('on', b.dataset.art === M.kind); b.setAttribute('aria-pressed', b.dataset.art === M.kind); }
    $('#mt-angaben').classList.toggle('on', M.showRight);
    $('#mt-angaben').setAttribute('aria-pressed', M.showRight);
    paintFilter();
    paintActive();
    paintFoot();
  }
  function paintFilter() {
    const f = $('#mt-filter');
    f.hidden = !M.filterOpen || !!page().eigen;
    if (f.hidden || f.contains(document.activeElement) && document.activeElement.type === 'date') return;
    const had = f.contains(document.activeElement) ? document.activeElement.dataset.f : '', formats = [...new Set(all().map(e => e.i?.codec).filter(Boolean))].sort();
    const w = (k, name, l) => `<label${M.F[k] ? ' class="an"' : ''}><span>${name}</span><select data-f="${k}"><option value="">Alle</option>${l.map(([v, n]) => `<option value="${esc(v)}"${M.F[k] === v ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
    f.innerHTML = w('format', 'Format', formats.map(c => [c, word(c)])) + Object.entries(FILTER).map(([k, x]) => w(k, x.name, Object.entries(x.stufen).map(([v, s]) => [v, s.name]))).join('') + w('hdr', 'Bild', [['ja', 'Nur HDR'], ['nein', 'Ohne HDR']]) + w('herkunft', 'Verkleinert', Object.entries(ORIGIN)) +
      w('sterne', 'Sterne', [1, 2, 3, 4, 5].map(n => [String(n), n === 5 ? '5' : `Ab ${n}`])) + `<label${M.F.von ? ' class="an"' : ''}><span>Aufgenommen ab</span><input type="date" data-f="von" value="${esc(M.F.von || '')}"></label><label${M.F.bis ? ' class="an"' : ''}><span>Aufgenommen bis</span><input type="date" data-f="bis" value="${esc(M.F.bis || '')}"></label>
      <span class="mt-filter-knoepfe"><button class="btn small" data-akt="filterLeeren"${active(M.F) || M.q ? '' : ' disabled'}>Leeren</button><button class="btn small" data-akt="sucheMerken"${active(M.F) || M.q ? '' : ' disabled'}>Suche speichern …</button></span>`;
    if (had) f.querySelector(`[data-f="${had}"]`)?.focus();
  }
  /** Filters that are set, as tags, as long as the filter fields are closed. */
  function paintActive() {
    const n = $('#mt-aktiv'), F = M.F, dayOf = x => new Date(`${x}T12:00`).toLocaleDateString(Language.locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
    const describe = { herkunft: v => ORIGIN[v] || '', format: v => verbatim(word(v)), hdr: v => v === 'ja' ? 'Nur HDR' : 'Ohne HDR', sterne: v => `<span>${+v === 5 ? '5' : `Ab ${v}`}</span>${svg('stern', true)}`, von: v => `<span>Aufgenommen ab</span> <span translate="no">${dayOf(v)}</span>`, bis: v => `<span>Aufgenommen bis</span> <span translate="no">${dayOf(v)}</span>` };
    n.hidden = M.filterOpen || !!page().eigen || !active(F);
    n.innerHTML = n.hidden ? '' : Object.keys(F).filter(k => F[k]).map(k => `<button class="mt-marke" data-fweg="${k}" title="Filter entfernen"><span>${(describe[k] || (v => FILTER[k]?.stufen[v]?.name || ''))(F[k])}</span>${svg('weg')}</button>`).join('');
  }
  function paintRunBar() {
    const n = $('#mt-lauf'), l = M.running;
    if (!n) return;
    n.hidden = !l && !M.missing.length;
    if (l) n.innerHTML = `<span>${l.phase === 'suchen' ? 'Ordner werden durchsucht …' : l.gesamt ? `${fmtNum(l.fertig, 0)} von ${fmtNum(l.gesamt, 0)} Dateien gelesen` : 'Fast fertig …'}</span><div class="bar-prog${l.gesamt ? '' : ' open'}" role="progressbar" aria-label="Fortschritt" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(100 * l.fertig / (l.gesamt || 1))}"><i style="width:${100 * l.fertig / (l.gesamt || 1)}%"></i></div><button class="btn small" data-akt="stopp">Anhalten</button>`;
    else if (M.missing.length) n.innerHTML = `<span>Gerade nicht erreichbar: <b translate="no">${esc(M.missing.join(', '))}</b></span><span class="spacer"></span><button class="btn small" data-akt="neuLesen">Nochmal versuchen</button>`;
  }
  function paintFoot() {
    const f = $('#mt-fuss'), l = selectedEntries();
    const several = l.length > 1 && !M.showRight; // then there are buttons here
    f.parentElement.hidden = !!page().eigen || !M.memo.ordner.length;
    $('#mt-groesse').hidden = M.kind === 'liste';
    if (f.parentElement.hidden) return;
    const sum = x => `${fmtBytes(x.reduce((a, e) => a + e.s, 0))} · ${fmtDur(x.reduce((a, e) => a + e.d, 0))}`;
    f.innerHTML = l.length > 1 ? `<b>${nVideos(l.length)} ausgewählt</b><span>${sum(l)}</span><span class="spacer"></span>${several ? buttons(l, true) : ''}` : `<span>${nVideos(M.list.length)}</span>${M.list.length ? `<span>${sum(M.list)}</span>` : ''}`;
  }
  function frame() {
    const f = $('#mt-inhalt');
    if (!M.memo.ordner.length) {
      viewport = track = null;
      f.innerHTML = `<div class="mt-start"><h2>Alle deine Videos an einem Ort</h2><p>Wähle die Ordner, in denen deine Aufnahmen liegen. Die Dateien bleiben, wo sie sind, und werden nur gelesen.</p><button class="btn primary" data-akt="ordnerDazu">Ordner wählen</button></div>`;
      return;
    }
    if (!viewport?.isConnected) {
      f.innerHTML = '<div class="mt-feld" id="mt-feld" tabindex="0" role="listbox" aria-multiselectable="true" aria-label="Videos"><div id="mt-vor"></div><div class="mt-spalten" id="mt-spalten" role="presentation"></div><div class="mt-bahn" id="mt-bahn" role="presentation"></div><div class="mt-leer" id="mt-leer" hidden></div></div>';
      viewport = $('#mt-feld'); track = $('#mt-bahn');
      shown.clear();
      viewport.addEventListener('scroll', () => { endScrub(); draw(); fetchPictures(); }, { passive: true });
      viewport.addEventListener('pointermove', scrub);
      viewport.addEventListener('pointerleave', endScrub);
    }
    $('#mt-vor').innerHTML = M.page === 'zeit' ? Timeline.html() : '';
    const sp = $('#mt-spalten'), fixed = !!page().fest;
    sp.hidden = M.kind !== 'liste';
    sp.innerHTML = [['', ''], ['name', 'Name'], ['aufnahme', 'Aufnahme'], ['laenge', 'Länge'], ['groesse', 'Größe'], ['format', 'Format'], ['bild', 'Bild'], ['sterne', 'Sterne']].map(([k, n]) => !k ? '<span></span>' : `<button data-sort="${k}" tabindex="-1"${fixed ? ' disabled' : M.sort === k ? ' class="an"' : ''}><span>${n}</span>${!fixed && M.sort === k ? `<i translate="no">${M.descending ? '↓' : '↑'}</i>` : ''}</button>`).join('');
  }

  // ───────── Timeline ─────────
  const Timeline = {
    /** Years as rows, months as columns; the darker, the more videos. */
    html() {
      const n = new Map();
      for (const e of all()) { const k = monatKey(e.t); n.set(k, (n.get(k) || 0) + 1); }
      const years = [...new Set([...n.keys()].map(k => k.slice(0, 4)))].sort().reverse(), max = Math.max(1, ...n.values());
      if (!years.length) return '';
      const monthName = i => new Date(2024, i, 15).toLocaleDateString(Language.locale, { month: 'short' });
      return `<div class="mt-kalender"><div class="mt-kal-zeile kopf"><span></span>${Array.from({ length: 12 }, (_, i) => `<span translate="no">${monthName(i)}</span>`).join('')}</div>${years.map(j => `<div class="mt-kal-zeile"><button data-monat="${j}" class="${M.month === j ? 'an' : ''}" aria-pressed="${M.month === j}" translate="no">${j}</button>` +
        Array.from({ length: 12 }, (_, i) => { const k = `${j}-${String(i + 1).padStart(2, '0')}`, z = n.get(k) || 0; return z ? `<button data-monat="${k}" class="${M.month === k ? 'an' : ''}" aria-pressed="${M.month === k}" style="--viel:${Math.round(8 + 36 * Math.sqrt(z / max))}%" title="${nVideos(z)}">${z}</button>` : '<span class="nichts"></span>'; }).join('') + '</div>').join('')}</div>` +
        (M.month ? `<p class="mt-kal-wahl"><b translate="no">${esc(M.month.length === 4 ? M.month : new Date(`${M.month}-15`).toLocaleDateString(Language.locale, { month: 'long', year: 'numeric' }))}</b><button class="btn small" data-akt="monatWeg">Alle Monate zeigen</button></p>` : '');
    },
  };

  // ───────── Right column: details, stars, keywords, note ─────────
  const starsHtml = n => `<div class="mt-sterne" role="group" aria-label="Sterne">${[1, 2, 3, 4, 5].map(k => `<button data-stern="${k}" class="${k <= n ? 'an' : ''}" aria-pressed="${k === n}" aria-label="${k === 1 ? '1 Stern' : `${k} Sterne`}" title="${k === n ? 'Nochmal klicken nimmt die Sterne weg' : `Taste ${k}`}">${svg('stern', true)}</button>`).join('')}</div>`;
  const buttons = (l, short = false) => {
    const have = l.some(e => readable(e) && !missing(e)), ok = l.some(e => !missing(e)), k = (action, text, on = true, more = '', kind = '') => `<button class="btn small${kind}" data-akt="${action}"${on ? '' : ' disabled'}${more}>${text}</button>`;
    return `<div class="mt-knoepfe">${k('verkleinern', 'Verkleinern', have, '', short ? ' vor' : ' mt-los')}${short ? '' : k('spielen', 'Abspielen', have)}${k('weitergeben', 'Öffnen in …', have, ' aria-haspopup="menu"')}${k('ordnen', 'Datei …', ok, ' aria-haspopup="menu"')}${short ? k('sammeln', 'Sammlung …', true, ' aria-haspopup="menu"') : ''}</div>`;
  };
  const collectButton = '<button class="btn small" data-akt="sammeln" aria-haspopup="menu">In eine Sammlung …</button>';
  function paintRight() {
    const n = $('#mt-rechts'), s = page(), l = selectedEntries();
    const hide = !M.showRight || !!s.eigen || !M.memo.ordner.length;
    main.querySelector('.mt').classList.toggle('ohne-rechts', hide);
    if (hide) return;
    const e = l[0], ids = l.map(x => x.key).join('|');
    if (n.dataset.wen === ids && n.contains(document.activeElement) && document.activeElement.matches('input, textarea')) return; // do not interfere while somebody is typing
    n.dataset.wen = ids;
    if (!l.length) { n.innerHTML = `<div class="mt-nichts">${svg('raster')}<b>Kein Video ausgewählt</b><p>Klick ein Video an, um es zu verkleinern, zu bewerten oder weiterzugeben. Ein Doppelklick spielt es ab.</p></div>`; return; }
    const words = [...new Set(l.flatMap(x => memoOf(x).w || []))].filter(w => l.every(x => memoOf(x).w?.includes(w)));
    const keywords = `<div class="mt-worte">${words.map(w => `<span class="mt-wort"><span translate="no">${esc(w)}</span><button data-wortweg="${esc(w)}" aria-label="Schlagwort entfernen" title="Entfernen">×</button></span>`).join('')}<input type="text" id="mt-wort" placeholder="Schlagwort dazu" list="mt-wortliste" spellcheck="false" maxlength="40" aria-label="Schlagwort dazu"></div><datalist id="mt-wortliste">${[...new Set(all().flatMap(x => memoOf(x).w || []))].map(w => `<option value="${esc(w)}">`).join('')}</datalist>`;
    if (l.length > 1) {
      const st = l.every(x => memoOf(x).s === memoOf(e).s) ? memoOf(e).s || 0 : 0;
      n.innerHTML = `<section class="mt-block"><h3>${nVideos(l.length)}</h3><p class="hint">${fmtBytes(l.reduce((a, x) => a + x.s, 0))} · ${fmtDur(l.reduce((a, x) => a + x.d, 0))}</p>${buttons(l)}</section><section class="mt-block"><h3>Bewerten und merken</h3>${starsHtml(st)}${keywords}<div>${collectButton}</div></section>`;
      return;
    }
    const m = memoOf(e), i = e.i, b = M.pictures.get(e.k), pot = estimate(e), fs = Variants.variantsOf(e);
    const row = (name, value, raw = false) => value ? `<div><dt>${name}</dt><dd${raw ? ' translate="no"' : ''}>${raw ? esc(value) : value}</dd></div>` : '';
    const audioText = i?.audio?.length ? i.audio.map(a => word(a.codec)).join(', ') : '';
    n.innerHTML = `<section class="mt-block mit-bild"><button class="mt-gross" data-akt="spielen"${readable(e) && !missing(e) ? '' : ' disabled'} aria-label="Abspielen">${b ? `<img src="${esc(fileUrl(b))}" alt="" data-k="${e.k}">` : `<img alt="" data-k="${e.k}">`}${svg('spiel', true)}</button>
      <div><h3 translate="no" class="mt-name">${esc(e.name)}</h3><p class="mt-kurz">${[dayShort(e.t), e.d ? fmtTime(e.d, 0) : '', fmtBytes(e.s), dimsText(e)].filter(Boolean).join(' · ')}</p></div>
      ${e.f && !['wolke', 'arbeit'].includes(e.f) ? `<p class="mt-fehler">${stateText(e)}${e.f === 'leer' ? '' : `<small>${esc(reason(e.f))}</small>`}</p>` : ''}
      ${buttons(l)}${pot ? `<p class="mt-kurz" title="${esc(`Grobe Schätzung. ${pot.grund}`)}">Geschätzt: <span class="pot" data-pot="${pot.stufe}">${WORTH_IT[pot.stufe]}</span></p>` : ''}</section>
      ${fs.length > 1 ? `<section class="mt-block"><h3>Fassungen</h3><div class="mt-fassungen">${fs.map((x, j) => `<button data-geh="${esc(x.key)}"${x === e ? ' disabled' : ''}><span>${j ? 'Verkleinert' : 'Original'}</span><b>${fmtBytes(x.s)}</b><i translate="no">${esc(word(x.i.codec))}</i></button>`).join('')}</div><button class="btn small" data-akt="vergleichen">Vergleichen</button></section>` : ''}
      <section class="mt-block"><h3>Bewerten und merken</h3><div class="mt-reihe2">${starsHtml(m.s || 0)}<button class="icon mt-herz2${m.f ? ' an' : ''}" data-akt="favorit" aria-pressed="${!!m.f}" aria-label="Favorit" title="Favorit (F)">${svg('herz', !!m.f)}</button></div>${keywords}
      <textarea id="mt-notiz" rows="2" placeholder="${t('Notiz')}" spellcheck="false" aria-label="${t('Notiz')}" maxlength="2000">${esc(m.n || '')}</textarea><div>${collectButton}</div></section>
      <details class="more mt-block mt-mehr"${M.more ? ' open' : ''}><summary>Alle Angaben</summary><dl>${row('Aufnahme', new Date(e.t).toLocaleString(Language.locale, { dateStyle: 'medium', timeStyle: 'short' }), true)}${row('Länge', e.d ? fmtTime(e.d, 0) : '')}${row('Größe', fmtBytes(e.s))}${i ? row('Bild', `${e.b} × ${e.h} · ${fmtNum(i.fps, i.fps % 1 ? 2 : 0)} fps${i.hdr ? ' · HDR' : ''}`) + row('Format', `${word(i.codec)}${audioText ? ` · ${audioText}` : ''}`, true) + row('Datenrate', i.bitrate ? `${fmtNum(i.bitrate / 1e6)} Mbit/s` : '') : ''}
      ${row('Ordner', e.ordner, true)}${row('Gesehen', m.g ? dayShort(m.g) : '')}</dl></details>`;
  }

  // ───────── Small windows ─────────
  const dlg = (nr, wide = false) => { const d = Object.assign(document.createElement('dialog'), { className: `dlg${wide ? ' wide' : ''}`, id: nr }); d.setAttribute('aria-labelledby', `${nr}-titel`); document.body.append(d); d.addEventListener('click', ev => { if (ev.target.closest('[data-close]')) d.close(); }); return d; };
  const textDlg = dlg('dlg-mt-text');
  /** Ask for a word or name; null = cancelled. */
  function askText({ title: title, name, value: value = '', ok = 'Speichern' }) {
    textDlg.innerHTML = `<form method="dialog"><h2 id="dlg-mt-text-titel">${title}</h2><input type="text" class="mt-textfeld" maxlength="60" spellcheck="false" aria-label="${name}" placeholder="${name}"><div class="dlg-foot"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn primary" value="ok">${ok}</button></div></form>`;
    const f = textDlg.querySelector('input');
    f.value = value;
    textDlg.returnValue = '';
    textDlg.showModal();
    f.select();
    return new Promise(r => textDlg.addEventListener('close', () => r(textDlg.returnValue === 'ok' && f.value.trim() ? f.value.trim() : null), { once: true }));
  }

  // ───────── Handing over to other areas ─────────
  const usable = l => l.filter(e => readable(e) && !missing(e));
  async function shrink(l) {
    l = usable(l);
    if (!l.length) return;
    await addPaths(l.map(e => e.p));
    toast(l.length === 1 ? 'Das Video steht in der Warteschlange.' : `${fmtNum(l.length, 0)} Videos stehen in der Warteschlange.`, false, { label: 'Zur Warteschlange', fn: () => showArea('video') });
  }
  function passOn(l, x, y, viaKey) {
    const good = usable(l), several = good.length > 1;
    menu(x, y, [
      { label: 'Wunschgröße', off: !good.length, fn: () => { showArea('groesse'); area().drop(good.map(e => e.p)); } }, '-',
      { label: 'Im Explorer zeigen', off: several, fn: () => invoke('reveal', { path: l[0].p }) }, { label: 'Mit dem Standardprogramm öffnen', off: several, fn: () => invoke('open_file', { path: l[0].p }) },
      { label: 'Kopieren (Strg+C)', fn: () => toClipboard(l) }, several ? null : { label: 'Pfad kopieren', fn: () => navigator.clipboard.writeText(l[0].p).then(() => toast('Pfad kopiert.')).catch(e => toast(e, true)) }], viaKey);
  }
  const toClipboard = l => invoke('copy_files', { paths: l.map(e => e.p) }).then(() => toast(`${nVideos(l.length)} kopiert. Einfügen geht mit Strg+V, zum Beispiel im Explorer.`)).catch(e => toast(e, true));
  const compare = (a, b) => openCompare({ a: a.p, b: b.p, fpsA: a.i.fps || 30, sizeA: a.s, sizeB: b.s, title: `${a.name} ↔ ${b.name}`, t: a.d * 0.3 });

  // ───────── Collections ─────────
  function collect(l, x, y, viaKey) {
    const ids = l.map(id), now = M.page.startsWith('sammlung:') ? M.page.slice(9) : '';
    const add = c => { setPart('sammlungen', M.memo.sammlungen.map(s => s.id === c ? { ...s, l: [...new Set([...s.l, ...ids])] } : s)); recompute(); toast(`In „${M.memo.sammlungen.find(s => s.id === c).name}“ aufgenommen.`); };
    menu(x, y, [...M.memo.sammlungen.filter(c => c.id !== now).map(c => ({ label: c.name, fn: () => add(c.id) })), '-', { label: 'Neue Sammlung …', fn: async () => {
      const name = await askText({ title: 'Neue Sammlung', name: 'Name der Sammlung', ok: 'Anlegen' });
      if (!name) return;
      const next = { id: `s${Date.now().toString(36)}`, name, l: ids };
      setPart('sammlungen', [...M.memo.sammlungen, next]);
      recompute();
      toast(`Sammlung „${name}“ angelegt.`);
    } }, now && { label: 'Aus dieser Sammlung nehmen', fn: () => { const gone = new Set(l.flatMap(e => [id(e), ...(e.v || [])])); setPart('sammlungen', M.memo.sammlungen.map(s => s.id === now ? { ...s, l: s.l.filter(k => !gone.has(k)) } : s)); recompute(); } }], viaKey);
  }
  async function saveSearch() {
    const name = await askText({ title: 'Suche speichern', name: 'Name der Suche', value: M.q });
    if (!name) return;
    setPart('suchen', [...M.memo.suchen.filter(s => s.name !== name), { name, q: M.q, F: { ...M.F }, sort: M.sort, ab: M.descending, seite: M.page }]);
    recompute();
    toast(`Suche „${name}“ gespeichert.`);
  }
  function applySearch(s) {
    Object.assign(M, { q: String(s.q || ''), F: isObj(s.F) ? { ...s.F } : {}, sort: SORT[s.sort] ? s.sort : M.sort, descending: !!s.ab, filterOpen: active(isObj(s.F) ? s.F : {}) > 0 });
    showPage(exists(s.seite) ? s.seite : 'alle');
  }
  const exists = s => typeof s === 'string' && (Object.hasOwn(PAGES, s) || s.startsWith('ordner:') && M.memo.ordner.some(o => pathKey(s.slice(7)).startsWith(pathKey(o))) || s.startsWith('wort:') || M.memo.sammlungen.some(c => s === `sammlung:${c.id}`));

  // ───────── Player ─────────
  const Player = (() => {
    const playerBox = () => $('#mt-spieler'), PACE = [0.5, 1, 1.25, 1.5, 2];
    let v = null, l = [], i = -1, e = null, savedAt = 0, copy = null, fraction = 0, start = 0, volumeTimer = 0;
    let level = 1; // the volume that is set; while fading, v.volume is briefly something else
    let run = null, source = null; // run = { folge (order), misch (shuffle) } while playing through; source() provides the next clip for "Surprise me"
    let upcoming = null, fade = null; // upcoming = { e, n, da }: the next clip is ready in the second <video> already
    const FADE_S = .8, calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    function build() {
      playerBox().innerHTML = `<div class="mt-buehne"><video playsinline></video><video playsinline class="wartet"></video><div class="mt-sp-text" hidden></div></div><div class="mt-sp-leiste">
        <input type="range" id="mt-sp-t" min="0" max="1000" step="1" value="0" aria-label="Stelle im Video"><div class="mt-sp-zeile">
        <button class="icon" data-sp="rueck" title="Voriges Video (P)" aria-label="Voriges Video">${svg('rueck', true)}</button><button class="icon play" data-sp="los" title="Abspielen / Pause (Leertaste)" aria-label="Abspielen / Pause"></button><button class="icon" data-sp="vor" title="Nächstes Video (N)" aria-label="Nächstes Video">${svg('vor', true)}</button>
        <button class="icon" data-sp="wuerfel" title="Überrasch mich (U)" aria-label="Überrasch mich">${svg('wuerfel')}</button><button class="icon" data-sp="misch" title="Mischen (S)" aria-label="Mischen" hidden>${svg('misch')}</button>
        <span class="mt-sp-zeit"></span><span class="mt-sp-lauf" hidden></span><b class="mt-sp-name" translate="no"></b><span class="mt-sp-sterne"></span>
        <label class="mt-sp-weiter" title="Am Ende gleich das nächste Video der Liste abspielen"><input type="checkbox" id="mt-sp-auto"><span>Danach das nächste</span></label>
        <select id="mt-sp-tempo" aria-label="Tempo">${PACE.map(x => `<option value="${x}">${fmtNum(x, x % 1 ? (x * 10 % 1 ? 2 : 1) : 0)}×</option>`).join('')}</select>
        <button class="icon" data-sp="stumm" title="Ton an / aus (M)" aria-label="Ton an / aus"></button><input type="range" id="mt-sp-laut" min="0" max="100" aria-label="Lautstärke">
        <button class="icon" data-sp="voll" title="Vollbild (F)" aria-label="Vollbild">${svg('voll')}</button><button class="btn small" data-sp="zu" title="Esc">Schließen</button></div></div>`;
      v = playerBox().querySelector('video');
      const w = M.memo.wahl || {};
      v.volume = level = clamp(w.laut ?? 1, 0, 1);
      $('#mt-sp-tempo').value = '1';
      for (const n of playerBox().querySelectorAll('video')) hook(n);
      $('#mt-sp-t').addEventListener('input', ev => { v.currentTime = ev.target.value / 1000 * duration(); });
      $('#mt-sp-laut').addEventListener('input', ev => { v.muted = false; volumeTo(ev.target.value / 100); });
      $('#mt-sp-laut').addEventListener('change', () => { M.memo.wahl.laut = level; saveView(); });
      $('#mt-sp-auto').addEventListener('change', ev => { if (!ev.target.checked) dropUpcoming(); if (run) return; M.memo.wahl.auto = ev.target.checked; saveView(); });
      $('#mt-sp-tempo').addEventListener('change', ev => { v.playbackRate = +ev.target.value; });
      playerBox().querySelector('.mt-buehne').addEventListener('click', ev => { if (ev.detail === 1) go(); });
      playerBox().querySelector('.mt-buehne').addEventListener('dblclick', () => { go(); full(); });
      playerBox().addEventListener('click', ev => { const b = ev.target.closest('[data-sp]'), s = ev.target.closest('[data-stern]'); if (b) ({ rueck: () => goTo(i - 1), vor: () => goTo(i + 1), los: go, stumm: muted, voll: full, zu: close, wuerfel: rollDice, misch: reshuffle })[b.dataset.sp](); else if (s) stars(+s.dataset.stern); });
      playerBox().addEventListener('pointermove', stir);
    }
    /** Both <video> get the same listeners; only the one playing right now is listened to. */
    function hook(n) {
      const on = (x, fn) => n.addEventListener(x, () => { if (n === v) fn(); });
      on('error', fallback);
      on('loadedmetadata', () => { if (!v.videoWidth) return fallback(); text(''); if (start > 0) v.currentTime = start; start = 0; v.playbackRate = +$('#mt-sp-tempo').value; v.play().catch(() => {}); paint(); });
      for (const x of ['play', 'pause', 'volumechange', 'seeked']) on(x, () => { paint(); if (x === 'pause') savePosition(); });
      on('timeupdate', () => { paint(); if (Date.now() - savedAt > 10000) savePosition(); transition(); });
      on('ended', () => { setMemo([e], { o: 0, x: true }, true); if ($('#mt-sp-auto').checked) goTo(i + 1) || paint(); });
      n.addEventListener('canplay', () => { if (upcoming?.n === n) upcoming.da = n.videoWidth > 0; });
    }
    const volumeTo = x => { level = clamp(x, 0, 1); if (!fade) v.volume = level; paint(); };
    // ───────── Soft transition: shortly before the end the second <video> loads the next clip and fades in above the first. ─────────
    // If that does not work (format, too short, less motion wanted), the next clip simply follows without a fade.
    function clear(n) { n.pause(); n.removeAttribute('src'); n.load(); n.style.opacity = ''; n.className = 'wartet'; }
    function dropUpcoming() { if (upcoming) clear(upcoming.n); upcoming = null; }
    function transition() {
      if (!e || fade || v.paused || calm() || !$('#mt-sp-auto').checked) return;
      const rest = (duration() - v.currentTime) / v.playbackRate;
      if (rest > 6) return;
      const x = nextUp();
      if (upcoming && upcoming.e !== x) dropUpcoming();
      if (!upcoming && x && x.d >= 3 && duration() >= 3) {
        const n = [...playerBox().querySelectorAll('video')].find(q => q !== v);
        upcoming = { e: x, n, da: false };
        n.preload = 'auto'; n.volume = 0; n.src = mediaUrl(x.p, `${x.s}-${x.m}`);
      }
      if (upcoming?.da && rest <= FADE_S) fadeOver(Math.max(.25, rest));
    }
    function fadeOver(s) {
      const old = v, n = upcoming.n, volume0 = old.volume, t0 = performance.now();
      setMemo([e], { o: 0, x: true }, true);
      v = n; n.className = 'oben'; n.style.opacity = 0; n.muted = old.muted; n.playbackRate = old.playbackRate;
      i++; e = upcoming.e; copy = null; start = 0; upcoming = null;
      setMemo([e], { g: Date.now() }, true);
      const step = () => { const k = clamp((performance.now() - t0) / s / 1000, 0, 1); n.style.opacity = k; n.volume = level * k; old.volume = volume0 * (1 - k); if (k === 1) fade.fertig(); };
      fade = { uhr: setInterval(step, 30), fertig() { clearInterval(fade.uhr); fade = null; n.style.opacity = ''; n.className = ''; n.volume = level; clear(old); } };
      n.play().catch(() => {});
      paint();
    }
    /** The clip after this one. With "Surprise me" it is only drawn now and appended to the list. */
    function nextUp() { if (!l[i + 1] && source) { const x = source(); if (x) l.push(x); } return l[i + 1]; }
    /** Random from here on: what has already played can still be reached with P. */
    function rollDice() {
      const q = source || picker(), x = q();
      if (!x) return toast('Mehr Clips zum Überraschen gibt es hier nicht.');
      if (run) endRunner();
      l = l.slice(0, i + 1);
      source = q;
      l.push(x);
      goTo(l.length - 1);
    }
    function endRunner() { run = null; $('#mt-sp-auto').checked = !!M.memo.wahl?.auto; }
    /** Shuffles what is still to come. Switched off, it goes on in the old order. */
    function reshuffle() {
      if (!run) return;
      run.misch = !run.misch;
      dropUpcoming();
      if (run.misch) l = [...l.slice(0, i + 1), ...shuffled(l.slice(i + 1))]; else { l = run.folge; i = l.indexOf(e); }
      paint();
    }
    const duration = () => Number.isFinite(v.duration) && v.duration > 0 ? v.duration : e?.d || 1;
    /** In full screen, bar and pointer disappear after two seconds of rest. */
    function stir() { playerBox().classList.remove('ruht'); clearTimeout(stir.timer); stir.timer = setTimeout(() => { if (document.fullscreenElement && !v.paused) playerBox().classList.add('ruht'); }, 2000); }
    function text(x) { const n = playerBox().querySelector('.mt-sp-text'); n.hidden = !x; n.innerHTML = x; }
    /** `all`: play through one after the other, shuffled if wanted. `from`: source for "Surprise me", then the list is only the beginning. */
    function open(list, nr, { alle: all = false, misch: shuffle = false, von: from = null } = {}) {
      if (!v) build();
      l = list.filter(x => readable(x) && !missing(x));
      const k = all ? l.length ? 0 : -1 : l.indexOf(list[nr]);
      if (k < 0) return toast(list[nr] ? `Das lässt sich nicht abspielen: ${stateText(list[nr])}` : 'Hier ist kein Video zum Abspielen.', true);
      if (fade) fade.fertig();
      source = from; run = null;
      $('#mt-sp-auto').checked = all || !!M.memo.wahl?.auto;
      if (all) { run = { folge: l, misch: shuffle }; if (shuffle) l = shuffled(l); }
      playerBox().hidden = false;
      main.querySelector('.mt').classList.add('spielt');
      i = -1; e = null;
      goTo(k);
      playerBox().querySelector('[data-sp=los]').focus({ preventScroll: true });
    }
    /** To the k-th video of the list; false = there is none. */
    function goTo(k) {
      if (k === i + 1 && k > 0) nextUp();
      if (!l[k]) return false;
      savePosition();
      if (fade) fade.fertig();
      dropUpcoming();
      i = k; e = l[k]; copy = null;
      const m = memoOf(e);
      start = !run && started(m) && m.o < e.d - 5 ? m.o : 0;
      setMemo([e], { g: Date.now() }, true);
      text('<div class="spinner"></div>');
      v.src = mediaUrl(e.p, `${e.s}-${e.m}`);
      if (start) toast(`Weiter bei ${fmtTime(start, 0)}`, false, { label: 'Von vorn', fn: () => { v.currentTime = 0; } });
      paint();
      return true;
    }
    /** If the window cannot show the file, the app builds a small copy for watching (as in "Shrink"). */
    function fallback() {
      if (!e || !v.getAttribute('src')) return;
      const x = e;
      if (copy) { v.removeAttribute('src'); return cannotPlay(x); }
      copy = 'baut'; fraction = 0;
      v.removeAttribute('src');
      paintProgress();
      invoke('make_proxy', { path: x.p }).then(q => { if (e !== x) return; copy = q; v.src = mediaUrl(q, x.s); })
        .catch(f => { if (e !== x || /Abgebrochen/.test(f)) return; copy = null; log(x.name, `Vorschau nicht möglich: ${f}`); cannotPlay(x); });
    }
    /** While playing through, a clip that does not work does not hold up the others. */
    function cannotPlay(x) {
      text('<strong>Dieses Video lässt sich hier nicht abspielen.</strong>');
      if (run && $('#mt-sp-auto').checked) setTimeout(() => { if (e === x && run) goTo(i + 1); }, 1500);
    }
    const paintProgress = () => text(`<div class="spinner"></div><strong>Vorschau wird vorbereitet</strong><span>${Math.round(fraction * 100)} % – diese Datei kann das Fenster nicht direkt abspielen</span>`);
    listen('proxy-progress', q => { if (copy === 'baut' && e?.p === q.path) { fraction = q.fraction; paintProgress(); } });
    function savePosition() {
      if (!e || !v?.getAttribute('src') || v.ended || !(v.currentTime > 0)) return;
      savedAt = Date.now();
      const z = v.currentTime, d = duration();
      if (d < 20) return; // short ones are watched from the start
      const m = z > d - Math.max(3, d * .03) ? { o: 0, x: true } : { o: Math.round(z), x: false };
      if (z > 3 && memoOf(e).o !== m.o) setMemo([e], m, true);
    }
    function paint() {
      if (!e) return; // "pause" only arrives after closing
      const b = playerBox().querySelector('[data-sp=los]'), d = duration(), r = $('#mt-sp-t');
      const sign = v.paused ? 'spiel' : 'pause';
      if (b.dataset.z !== sign) { b.dataset.z = sign; b.innerHTML = svg(sign, true); }
      if (document.activeElement !== r || !r.matches(':active')) r.value = v.currentTime / d * 1000;
      r.style.setProperty('--at', `${v.currentTime / d * 100}%`);
      r.setAttribute('aria-valuetext', fmtTime(v.currentTime, 0));
      playerBox().querySelector('.mt-sp-zeit').textContent = `${fmtTime(v.currentTime, 0)} / ${fmtTime(d, 0)}`;
      const n = playerBox().querySelector('.mt-sp-name');
      if (n.textContent !== e.name) { n.textContent = e.name; n.title = e.p; }
      const s = playerBox().querySelector('.mt-sp-sterne'), z = `${e.key}|${memoOf(e).s || 0}`;
      if (s.dataset.z !== z) { s.dataset.z = z; s.innerHTML = starsHtml(memoOf(e).s || 0); }
      const t = playerBox().querySelector('[data-sp=stumm]'), quiet = v.muted || !level, tz = quiet ? 'stumm' : 'ton';
      if (t.dataset.z !== tz) { t.dataset.z = tz; t.innerHTML = svg(tz); }
      $('#mt-sp-laut').value = v.muted ? 0 : level * 100;
      $('#mt-sp-laut').style.setProperty('--at', `${v.muted ? 0 : level * 100}%`);
      playerBox().querySelector('[data-sp=rueck]').disabled = !l[i - 1];
      playerBox().querySelector('[data-sp=vor]').disabled = !l[i + 1] && !source;
      const w = playerBox().querySelector('.mt-sp-lauf'), where = run && l.length > 1 ? `${i + 1} von ${l.length}` : '';
      if (w.textContent !== Language.t(where)) { w.textContent = where; w.hidden = !where; }
      const mi = playerBox().querySelector('[data-sp=misch]');
      mi.hidden = !run || l.length < 3; mi.classList.toggle('on', !!run?.misch); mi.setAttribute('aria-pressed', !!run?.misch);
    }
    function go() { if (!v.getAttribute('src')) return; if (v.paused) v.play().catch(() => {}); else v.pause(); }
    function muted() { v.muted = !v.muted; }
    function changeVolume(d) { v.muted = false; volumeTo(level + d); clearTimeout(volumeTimer); volumeTimer = setTimeout(() => { M.memo.wahl.laut = level; saveView(); }, 400); }
    function stars(k) { setMemo([e], { s: memoOf(e).s === k ? 0 : k }, true); paint(); }
    const full = () => document.fullscreenElement ? document.exitFullscreen() : playerBox().requestFullscreen().catch(x => toast(x, true));
    function close() {
      if (!isOpen()) return;
      savePosition();
      if (document.fullscreenElement) document.exitFullscreen();
      const closing = e;
      if (fade) fade.fertig();
      dropUpcoming();
      clear(v); v.className = '';
      e = run = source = null;
      playerBox().hidden = true;
      main.querySelector('.mt').classList.remove('spielt');
      recompute();
      const k = M.list.indexOf(closing);
      if (k >= 0) { pick([closing.key], closing.key); showIndex(k); }
      viewport?.focus({ preventScroll: true });
    }
    const isOpen = () => !!v && !playerBox().hidden;
    function onKey(ev) {
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return false;
      const jumpBy = d => { v.currentTime = clamp(v.currentTime + d, 0, duration()); }, k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key, picture = 1 / (e?.i?.fps || 30);
      if (k === 'Enter' && ev.target.closest('button')) return false;
      const f = { ' ': go, k: go, ArrowLeft: () => jumpBy(ev.shiftKey ? -30 : -5), ArrowRight: () => jumpBy(ev.shiftKey ? 30 : 5), j: () => jumpBy(-10), l: () => jumpBy(10), ArrowUp: () => changeVolume(.05), ArrowDown: () => changeVolume(-.05), ',': () => { v.pause(); jumpBy(-picture); }, '.': () => { v.pause(); jumpBy(picture); },
        Home: () => { v.currentTime = 0; }, End: () => { v.currentTime = duration() - 1; }, m: muted, u: rollDice, s: reshuffle, f: full, F11: full, n: () => goTo(i + 1), p: () => goTo(i - 1), PageDown: () => goTo(i + 1), PageUp: () => goTo(i - 1), Escape: close }[k] || (/^[1-5]$/.test(k) && (() => stars(+k)));
      if (!f) return false;
      f();
      stir();
      return true;
    }
    return { open, rollDice, close, isOpen, onKey, pause: () => { if (isOpen()) v.pause(); } };
  })();

  // ───────── Page "Disk space" ─────────
  /** Rectangles whose area matches the size, as square as possible (treemap). `l` sorted in descending order, with `s`. → [{ x, y, w, h, z }] */
  function treemap(l, W, H) {
    const sum = l.reduce((a, z) => a + z.s, 0), out = [];
    if (!(sum > 0) || !(W > 0) || !(H > 0)) return out;
    const f = W * H / sum;
    let x = 0, y = 0, w = W, h = H, i = 0;
    while (i < l.length) {
      const edge = Math.min(w, h);
      let a = 0, n = 0, bestSoFar = Infinity;
      while (i + n < l.length) { // make the row longer as long as that makes the rectangles more square
        const s = a + l[i + n].s * f, thickness = s / edge, worst = Math.max(...[l[i].s * f, l[i + n].s * f].map(q => { const long = q / thickness; return Math.max(long / thickness, thickness / long); }));
        if (worst > bestSoFar) break;
        bestSoFar = worst; a = s; n++;
      }
      const thickness = a / edge;
      let q = 0;
      for (const z of l.slice(i, i + n)) { const long = z.s * f / thickness; out.push(w >= h ? { x, y: y + q, w: thickness, h: long, z } : { x: x + q, y, w: long, h: thickness, z }); q += long; }
      if (w >= h) { x += thickness; w -= thickness; } else { y += thickness; h -= thickness; }
      i += n;
    }
    return out;
  }
  const StoragePage = (() => {
    const SHORT = 8; // so many rows until somebody clicks "Show all"
    let zoom = '', tab = 'lohnt', whole = false, selection = new Set(), drives = [];
    const roots = () => M.memo.ordner.filter(o => !M.memo.ordner.some(x => x !== o && pathKey(o).startsWith(`${pathKey(x).replace(/\\$/, '')}\\`)));
    function parts() {
      const m = new Map(), add = (k, name, path, e) => { const z = m.get(k) || { name, pfad: path, s: 0, n: 0 }; z.s += e.s; z.n++; m.set(k, z); };
      if (!zoom) for (const o of roots()) { for (const e of M.byKey.values()) if (inFolder(e, o)) add(o, basename(o) || o, o, e); }
      else {
        const short = zoom.replace(/\\$/, '').length;
        for (const e of M.byKey.values()) if (inFolder(e, zoom)) { const u = e.ordner.slice(short + 1).split('\\')[0]; add(u, u || '', u ? `${zoom.replace(/\\$/, '')}\\${u}` : '', e); }
      }
      return [...m.values()].filter(z => z.s > 0).sort((a, b) => b.s - a.s);
    }
    const inQueue = () => new Set(state.files.map(f => pathKey(f.path)));
    function worthIt() {
      const have = inQueue();
      return all().filter(e => readable(e) && !missing(e) && !have.has(e.key) && ['viel', 'wenig'].includes(estimate(e)?.stufe) && !isShrunk(e)).sort((a, b) => Potential.gain(asJob(b)) - Potential.gain(asJob(a)));
    }
    async function paint() {
      const w = roots();
      if (zoom && !w.some(o => pathKey(zoom).startsWith(pathKey(o)))) zoom = '';
      if (!zoom && w.length === 1) zoom = w[0];
      const old = $('#mt-platz')?.scrollTop || 0;
      $('#mt-inhalt').innerHTML = `<div class="mt-eigen" id="mt-platz"><section><h3>Laufwerke</h3><div class="mt-laufwerke" id="mt-laufwerke">${drivesHtml()}</div></section><section id="mt-platz-liste"></section><section><div class="mt-karte-kopf"><h3>Wo liegt am meisten?</h3><div class="mt-pfad" id="mt-pfad"></div></div><div class="mt-flaechen" id="mt-flaechen"></div></section></div>`;
      card(); paintList();
      $('#mt-platz').scrollTop = old;
      const l = [...new Set(all().map(e => driveOf(e.p)))].sort();
      try { drives = await call('platz', { pfade: l }); } catch (x) { return log('Mediathek', String(x)); }
      if ($('#mt-laufwerke')) $('#mt-laufwerke').innerHTML = drivesHtml();
    }
    const drivesHtml = () => drives.map(d => {
      const here = all().reduce((a, e) => a + (driveOf(e.p) === d.pfad ? e.s : 0), 0);
      if (!d.da) return `<div><b translate="no">${esc(d.pfad)}</b><span>Gerade nicht erreichbar</span></div>`;
      const full = d.gesamt - d.frei, narrow = d.frei < d.gesamt * .1;
      return `<div><b translate="no">${esc(d.pfad)}</b><span class="${narrow ? 'eng' : ''}">${fmtBytes(d.frei)} frei von ${fmtBytes(d.gesamt)}</span><div class="mt-balken"><i class="rest" style="width:${full / d.gesamt * 100}%"></i><i style="width:${Math.min(full, here) / d.gesamt * 100}%"></i></div><small>Videos der Mediathek: ${fmtBytes(here)}</small></div>`;
    }).join('');
    function card() {
      const n = $('#mt-flaechen');
      if (!n) return;
      const l = parts(), sum = l.reduce((a, z) => a + z.s, 0), large = l.filter((z, i) => i < 60 && z.s > sum * .002), rest = l.slice(large.length);
      if (rest.length) large.push({ name: `${rest.length} kleinere Ordner`, pfad: '', rest: true, s: rest.reduce((a, z) => a + z.s, 0), n: rest.reduce((a, z) => a + z.n, 0) });
      large.sort((a, b) => b.s - a.s);
      const W = n.clientWidth, H = n.clientHeight;
      n.innerHTML = treemap(large, W, H).map(({ x, y, w, h, z }) => {
        const name = z.rest ? z.name : z.name ? verbatim(z.name) : 'Dateien direkt hier', strength = Math.round(6 + 32 * Math.sqrt(z.s / large[0].s));
        return `<button style="left:${x}px;top:${y}px;width:${Math.max(0, w - 2)}px;height:${Math.max(0, h - 2)}px;--stark:${strength}%"${z.pfad ? ` data-zoom="${esc(z.pfad)}"` : ' class="fest" disabled'} title="${esc(z.name || t('Dateien direkt hier'))}\n${fmtBytes(z.s)} · ${nVideos(z.n)}">${w > 64 && h > 36 ? `<b>${name}</b><span>${fmtBytes(z.s)}</span>` : ''}</button>`;
      }).join('') || '<p class="hint">Hier liegt noch nichts.</p>';
      const w = roots().find(o => zoom && pathKey(zoom).startsWith(pathKey(o))), part = [];
      if (w) { part.push([w, basename(w) || w]); let p0 = w.replace(/\\$/, ''); for (const x of zoom.slice(p0.length + 1).split('\\').filter(Boolean)) { p0 += `\\${x}`; part.push([p0, x]); } }
      $('#mt-pfad').innerHTML = (roots().length > 1 ? `<button data-zoom=""${zoom ? '' : ' disabled'}>Alle Ordner</button>` : '') + part.map(([pf, name]) => `<button data-zoom="${esc(pf)}"${pf === zoom ? ' disabled' : ''}>${verbatim(name)}</button>`).join('') + (zoom ? `<span class="spacer"></span><button class="btn small" data-seite="${esc(`ordner:${zoom}`)}">Videos zeigen</button>` : '');
    }
    function paintList() {
      const n = $('#mt-platz-liste');
      if (!n) return;
      const large = tab === 'gross', l = large ? all().sort((a, b) => b.s - a.s) : worthIt(), show = l.slice(0, whole ? 100 : SHORT), canShrink = ['smart', 'simple'].includes(S.mode);
      for (const k of selection) if (!l.some(e => e.key === k)) selection.delete(k);
      const on = l.filter(e => selection.has(e.key));
      n.innerHTML = `<div class="mt-karte-kopf"><div class="seg tight" role="group" aria-label="Liste"><button data-platztab="lohnt" class="${large ? '' : 'on'}" aria-pressed="${!large}">Lohnt sich zu verkleinern</button><button data-platztab="gross" class="${large ? 'on' : ''}" aria-pressed="${large}">Größte Dateien</button></div><span class="spacer"></span>
        ${l.length ? `<button class="btn small" data-akt="platzAlle">${on.length ? 'Auswahl aufheben' : 'Alle auswählen'}</button><button class="btn small vor" data-akt="platzLos"${on.length ? '' : ' disabled'}>${on.length ? `${nVideos(on.length)} verkleinern (${fmtBytes(on.reduce((a, e) => a + e.s, 0))})` : 'Verkleinern'}</button>` : ''}</div>
        <p class="hint">${large ? `Die größten von ${nVideos(l.length)}.` : !canShrink ? 'Geschätzt wird nur, wenn bei „Verkleinern“ als Art „Smart 2-Pass“ oder „Encoden“ eingestellt ist.' : l.length ? `Grobe Schätzung mit den Einstellungen aus „Verkleinern“, die größte Ersparnis zuerst. ${nVideos(l.length)}, zusammen ${fmtBytes(l.reduce((a, e) => a + e.s, 0))}.` : 'Gerade gibt es nichts, was sich nach der Schätzung lohnt.'}</p>
        <div class="mt-tabelle">${show.map(e => { const s = estimate(e); return `<label class="mt-tz"><input type="checkbox" data-platzwahl="${esc(e.key)}"${selection.has(e.key) ? ' checked' : ''}><span class="mt-tz-name"><b translate="no" title="${esc(e.p)}">${esc(e.name)}</b><small translate="no">${esc(e.ordner)}</small></span><span>${dimsText(e)} ${verbatim(word(e.i?.codec))}</span><span>${e.d ? fmtTime(e.d, 0) : '–'}</span><b>${fmtBytes(e.s)}</b>${s ? `<span class="pot" data-pot="${s.stufe}" title="${esc(`Grobe Schätzung. ${s.grund}`)}">${WORTH_IT[s.stufe]}</span>` : '<span></span>'}</label>`; }).join('')}</div>${l.length > show.length && !whole ? `<button class="btn small mt-mehr-zeilen" data-akt="platzGanz">Mehr zeigen</button>` : ''}${l.length > 100 && whole ? `<p class="hint">Gezeigt sind die ersten 100. „Alle auswählen“ gilt für alle ${fmtNum(l.length, 0)}.</p>` : ''}`;
    }
    return { paint, card, zoomTo(z) { zoom = z; card(); }, showTab(x) { tab = x; whole = false; selection.clear(); paintList(); }, showAll() { whole = true; paintList(); }, pick(k, on) { on ? selection.add(k) : selection.delete(k); paintList(); $(`[data-platzwahl="${CSS.escape(k)}"]`)?.focus(); },
      pickAll() { if (selection.size) selection.clear(); else (tab === 'gross' ? all().filter(readable) : worthIt()).forEach(e => selection.add(e.key)); paintList(); }, async go() { const l = [...selection].map(k => M.byKey.get(k)).filter(Boolean); selection.clear(); await shrink(l); paintList(); } };
  })();

  // ───────── Page "Duplicate videos" (plus original and shrunk version) ─────────
  const SameVideos = (() => {
    let content = null, run = 0, selection = new Set(), progress = 0;
    const exact = () => { const m = new Map(); for (const e of all()) if (real(e.k) && !missing(e)) { const g = m.get(e.k); if (g) g.push(e); else m.set(e.k, [e]); } return [...m.values()].filter(g => g.length > 1).map(g => g.sort((a, b) => a.t - b.t || a.p.length - b.p.length)); };
    const blocked = g => g.slice(1).reduce((a, e) => a + e.s, 0);
    const groupHtml = (g, kind) => `<div class="mt-paar">${g.map((e, j) => `<label class="mt-tz"><input type="checkbox" data-gleich="${esc(e.key)}"${selection.has(e.key) ? ' checked' : ''}><span class="mt-tz-name"><b translate="no" title="${esc(e.p)}">${esc(e.name)}</b><small translate="no">${esc(e.ordner)}</small></span><span>${kind === 'fassung' ? (j ? 'Verkleinert' : 'Original') : ''}</span><span>${dimsText(e)} ${verbatim(word(e.i?.codec))}</span><b>${fmtBytes(e.s)}</b></label>`).join('')}${g[0].k === g[1].k ? '' : `<button class="btn small" data-paar="${esc(g[0].key)}|${esc(g[1].key)}">Vergleichen</button>`}</div>`;
    const block = (title, text, l, kind, button = '') => `<section><div class="mt-karte-kopf"><h3>${title}</h3><span class="spacer"></span>${button}</div><p class="hint">${text}</p>${l.slice(0, 100).map(g => groupHtml(g, kind)).join('')}${l.length > 100 ? `<p class="hint">Gezeigt sind die ersten 100 von ${fmtNum(l.length, 0)}.</p>` : ''}</section>`;
    function paint() {
      const a = exact().sort((x, y) => blocked(y) - blocked(x)), b = Variants.all().filter(g => g.every(e => !missing(e))), old = $('#mt-gleich')?.scrollTop || 0;
      content = content?.map(g => g.filter(e => M.byKey.get(e.key) === e)).filter(g => g.length > 1) || null;
      for (const k of selection) if (!M.byKey.has(k)) selection.delete(k);
      const on = [...selection].map(k => M.byKey.get(k)), twice = a.reduce((x, g) => x + blocked(g), 0);
      $('#mt-inhalt').innerHTML = `<div class="mt-eigen" id="mt-gleich"><div class="mt-leiste"><span>${on.length ? `${nVideos(on.length)} angekreuzt, ${fmtBytes(on.reduce((x, e) => x + e.s, 0))}` : 'Kreuze an, was weg kann. Gelöscht wird nichts endgültig.'}</span><span class="spacer"></span><button class="btn small" data-akt="gleichKorb"${on.length ? '' : ' disabled'}>In den Papierkorb …</button></div>` +
        block('Genau dieselbe Datei', a.length ? `${fmtNum(a.length, 0)} ${a.length === 1 ? 'Gruppe' : 'Gruppen'}, die Kopien belegen ${fmtBytes(twice)}. Verglichen werden Größe und Stichproben am Anfang, in der Mitte und am Ende.` : 'Keine Datei gibt es doppelt.', a, 'genau', a.length ? '<button class="btn small" data-akt="gleichKopien">Alle Kopien ankreuzen</button>' : '') +
        block('Original und verkleinerte Fassung', b.length ? `${fmtNum(b.length, 0)} ${b.length === 1 ? 'Paar' : 'Paare'}. Schau dir den Vergleich an, bevor du dich von einer Fassung trennst.` : 'Von keinem Video liegen beide Fassungen in der Mediathek.', b, 'fassung') +
        `<section id="mt-inhaltlich">${run ? runHtml() : block('Gleicher Inhalt trotz anderem Namen oder Format', content ? content.length ? `${fmtNum(content.length, 0)} ${content.length === 1 ? 'Gruppe' : 'Gruppen'} zeigen dieselben Bilder.` : 'Nichts weiter gefunden.' : 'Vergleicht Bilder aus allen gleich langen Videos. Das dauert bei vielen Dateien einige Minuten.', content || [], 'inhalt', `<button class="btn small" data-akt="gleichSuche">${content ? 'Nochmal suchen' : 'Suchen'}</button>`)}</section></div>`;
      $('#mt-gleich').scrollTop = old;
    }
    const runHtml = () => `<div class="mt-karte-kopf"><h3>Gleicher Inhalt trotz anderem Namen oder Format</h3></div><div class="mt-lauf"><span>Bilder werden verglichen …</span><div class="bar-prog" role="progressbar" aria-label="Fortschritt" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(progress * 100)}"><i style="width:${progress * 100}%"></i></div><button class="btn small" data-akt="gleichStopp">Anhalten</button></div>`;
    async function find() {
      const mine = ++find.nr; run = mine; progress = 0;
      paint();
      // Of exactly equal files one is enough
      const l = [...new Map(all().filter(e => readable(e) && !missing(e) && real(e.k)).map(e => [e.k, e])).values()], f = new Map(l.map(e => [asJob(e), e]));
      try {
        const r = await Duplicates.compare([...f.keys()], v => { progress = v; const n = run === mine && M.page === 'doppelt' && $('#mt-inhaltlich'); if (n) n.innerHTML = runHtml(); }, () => run === mine);
        if (run !== mine) return;
        content = r.map(g => g.map(x => f.get(x))).filter(g => { const z = Variants.variantsOf(g[0]); return !g.every(e => z.includes(e)); }); // versions are already listed above
      } catch (x) { if (run === mine) toast(x, true); }
      if (run === mine) { run = 0; if (M.page === 'doppelt' && currentArea === 'mediathek') paint(); }
    }
    find.nr = 0;
    function stop() { if (!run) return; run = 0; callModule('liste', 'stopp').catch(() => {}); if (M.page === 'doppelt' && currentArea === 'mediathek') paint(); }
    return { paint, find, stop, exact, pick(k, on) { on ? selection.add(k) : selection.delete(k); paint(); $(`[data-gleich="${CSS.escape(k)}"]`)?.focus(); }, pickCopies() { exact().forEach(g => g.slice(1).forEach(e => selection.add(e.key))); paint(); },
      trashPicked() { const l = [...selection].map(k => M.byKey.get(k)).filter(Boolean), nothing = [...exact(), ...Variants.all(), ...(content || [])].filter(g => g.every(e => selection.has(e.key))).length; return toTrash(l, nothing ? nothing === 1 ? 'Achtung: Von einem Video bleibt dann keine Fassung übrig.' : `Achtung: Von ${nothing} Videos bleibt dann keine Fassung übrig.` : ''); } };
  })();

  // ───────── Page "In numbers" ─────────
  const Overview = {
    paint() {
      const l = all(), good = l.filter(e => readable(e)), S0 = l.reduce((a, e) => a + e.s, 0), D = good.reduce((a, e) => a + e.d, 0), bits = good.reduce((a, e) => a + e.s * 8, 0);
      const tile = (value, text) => `<div class="res-kv"><b>${value}</b>${text}</div>`;
      const to = (f, name = x => esc(x)) => { const m = new Map(); for (const e of good) { const k = f(e); if (!k) continue; const z = m.get(k) || { k, n: 0, s: 0, d: 0 }; z.n++; z.s += e.s; z.d += e.d; m.set(k, z); } return [...m.values()].sort((a, b) => b.s - a.s).map(z => ({ ...z, name: name(z.k) })); };
      const tab = (title, column, z) => { if (!z.length) return ''; const max = z[0].s || 1, rest = z.slice(8), show = z.slice(0, 8); if (rest.length) show.push({ name: `${rest.length} weitere`, n: rest.reduce((a, x) => a + x.n, 0), s: rest.reduce((a, x) => a + x.s, 0), d: rest.reduce((a, x) => a + x.d, 0) }); return `<section><h3>${title}</h3><table class="stat-tab"><thead><tr><th>${column}</th><th>Videos</th><th>Länge</th><th>Größe</th></tr></thead><tbody>${show.map(x => `<tr><td>${x.name}<i style="width:${clamp(x.s / max * 100, 0, 100)}%"></i></td><td>${fmtNum(x.n, 0)}</td><td>${fmtDur(x.d)}</td><td>${fmtBytes(x.s)}</td></tr>`).join('')}</tbody></table></section>`; };
      const levelName = e => Object.values(FILTER.hoehe.stufen).find(s => s.matches(FILTER.hoehe.wert(e)))?.name;
      $('#mt-inhalt').innerHTML = `<div class="mt-eigen" id="mt-ueberblick"><div class="mt-karte-kopf"><div class="mt-kacheln">${tile(fmtNum(l.length, 0), l.length === 1 ? 'Video' : 'Videos')}${tile(D ? fmtDur(D) : '–', 'Gesamtlänge')}${tile(fmtBytes(S0), 'Gesamtgröße')}${tile(D ? `${fmtNum(bits / D / 1e6)} Mbit/s` : '–', 'Datenrate im Schnitt')}${tile(good.length ? fmtBytes(S0 / l.length) : '–', 'Größe im Schnitt')}</div><span class="spacer"></span><button class="btn small" data-akt="csv">Als CSV speichern …</button></div>
        ${this.months(l)}<div class="stat-paar">${tab('Formate', 'Format', to(e => e.i.codec, c => verbatim(word(c))))}${tab('Auflösungen', 'Auflösung', to(levelName))}</div><div class="stat-paar">${tab('Spiele und Ordner', 'Name', to(e => e.spiel, verbatim))}${tab('Laufwerke', 'Laufwerk', to(e => driveOf(e.p), verbatim))}</div></div>`;
    },
    /** The last 24 months up to the newest recording, empty ones too. */
    months(l) {
      if (!l.length) return '';
      const n = new Map(), next = new Date(Math.min(Date.now(), Math.max(...l.map(e => e.t))));
      for (const e of l) { const k = monatKey(e.t), z = n.get(k) || { n: 0, s: 0 }; z.n++; z.s += e.s; n.set(k, z); }
      const m = Array.from({ length: 24 }, (_, i) => { const d = new Date(next.getFullYear(), next.getMonth() - 23 + i, 15), k = monatKey(+d); return { d, k, ...(n.get(k) || { n: 0, s: 0 }) }; }), max = Math.max(1, ...m.map(x => x.s));
      const long = x => x.d.toLocaleDateString(Language.locale, { month: 'long', year: 'numeric' });
      return `<section><h3>Neue Aufnahmen je Monat</h3><div class="mt-saeulen">${m.map(x => `<button data-monat="${x.k}" data-zeit="1"${x.n ? '' : ' disabled'} title="${esc(long(x))}: ${nVideos(x.n)} · ${fmtBytes(x.s)}" aria-label="${esc(long(x))}: ${nVideos(x.n)} · ${fmtBytes(x.s)}"><i style="height:${x.s ? Math.max(2, x.s / max * 100) : 0}%"></i></button>`).join('')}</div><div class="mt-saeulen-fuss" translate="no">${m.map((x, i) => `<span>${i === 0 || x.d.getMonth() === 0 ? x.d.getFullYear() : i % 3 === 0 && m[i - 1]?.d.getMonth() !== 0 && m[i + 1]?.d.getMonth() !== 0 ? x.d.toLocaleDateString(Language.locale, { month: 'short' }) : ''}</span>`).join('')}</div><p class="hint">Die Höhe zeigt die Größe, die höchste Säule sind ${fmtBytes(max)}. Ein Klick öffnet den Monat in der Zeitleiste.</p></section>`;
    },
  };
  function csv(l) {
    const en = Language.locale.startsWith('en'), delimiter = en ? ',' : ';', number = (v, n) => !Number.isFinite(v) || !v ? '' : en ? v.toFixed(n) : v.toFixed(n).replace('.', ',');
    // A name that starts with = + - @ would be a formula in Excel
    const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t]/.test(s) && !/^-?[\d.,]+$/.test(s)) s = `'${s}`; return /["\r\n]/.test(s) || s.includes(delimiter) ? `"${s.replace(/"/g, '""')}"` : s; };
    const header = ['Name', 'Ordner', 'Aufnahme', 'Größe (MB)', 'Länge (s)', 'Format', 'Breite', 'Höhe', 'Bildrate', 'Datenrate (Mbit/s)', 'HDR', 'Spiel', 'Sterne', 'Favorit', 'Schlagworte', 'Notiz', 'Zustand'].map(t);
    const tableRows = l.map(e => { const m = memoOf(e), i = e.i; return [e.name, e.ordner, new Date(e.t).toLocaleString('sv-SE'), number(e.s / MB, 1), number(e.d, 1), word(i?.codec), e.b || '', e.h || '', number(i?.fps, 2), number(i?.bitrate / 1e6, 1), i?.hdr ? t('ja') : '', e.spiel, m.s || '', m.f ? t('ja') : '', (m.w || []).join(', '), m.n || '', t(stateText(e))]; });
    return `\ufeff${[header, ...tableRows].map(z => z.map(cell).join(delimiter)).join('\r\n')}\r\n`;
  }
  async function saveCsv() {
    const s = page(), l = !s.eigen && M.list.length ? M.list : sortBy(all(), 'aufnahme', true);
    if (!l.length) return toast('Die Mediathek ist noch leer.');
    const out = await T.dialog.save({ defaultPath: `GPU2Pass_${t('Mediathek')}_${new Date().toLocaleDateString('sv-SE')}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!out) return;
    try { await invoke('write_text', { path: out, text: csv(l) }); toast(`Tabelle mit ${nVideos(l.length)} gespeichert: ${basename(out)}`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: out }) }); } catch (x) { toast(x, true); }
  }
  function ownPage() {
    viewport = track = null;
    if (!M.memo.ordner.length) return frame();
    ({ platz: StoragePage, doppelt: SameVideos, ueberblick: Overview })[M.page].paint();
  }

  // ───────── File actions: rename, sort, move, copy ─────────
  /** Placeholders for renaming and sorting: [German, English, explanation, value] */
  const FIELDS = [['name', 'name', 'Bisheriger Name', e => stem(e.p)], ['datum', 'date', 'Tag der Aufnahme: 2026-11-08', e => dayKey(e.t)], ['zeit', 'time', 'Uhrzeit der Aufnahme: 18-12-34', e => new Date(e.t).toLocaleTimeString('sv-SE').replace(/:/g, '-')], ['jahr', 'year', 'Jahr der Aufnahme', e => dayKey(e.t).slice(0, 4)], ['monat', 'month', 'Monat der Aufnahme: 2026-11', e => monatKey(e.t)],
    ['spiel', 'game', 'Name des Spiels, soweit er im Dateinamen oder Ordner steht', e => e.spiel || t('Ohne Spiel')], ['ordner', 'folder', 'Name des jetzigen Ordners', e => basename(e.ordner)], ['aufloesung', 'resolution', 'Auflösung: 1440p', e => e.i ? `${Math.min(e.b, e.h)}p` : t('Unbekannt')], ['bildrate', 'fps', 'Bilder je Sekunde', e => e.i?.fps ? String(Math.round(e.i.fps)) : t('Unbekannt')], ['format', 'format', 'Videoformat: AV1', e => word(e.i?.codec) || t('Unbekannt')], ['nr', 'no', 'Fortlaufende Nummer: 001, 002 …', (e, n) => String(n).padStart(3, '0')]];
  const fill = (pattern, e, n) => pattern.replace(/\{(\w+)\}/g, (whole, k) => { const f = FIELDS.find(([a, b]) => a === k.toLowerCase() || b === k.toLowerCase()); return f ? f[3](e, n) : whole; });
  const extension = e => /\.[^.\\]+$/.exec(e.p)?.[0] || '';
  const SCHEMES = [['{jahr}\\{monat}', 'Jahr und Monat'], ['{monat}', 'Monat'], ['{spiel}', 'Spiel'], ['{spiel}\\{monat}', 'Spiel und Monat'], ['{aufloesung}', 'Auflösung'], ['', 'Eigenes Muster']];
  /** The new paths by pattern. `o` = { art (kind), muster (pattern), suche (search), ersatz (replacement), ziel (target), start } */
  function newPaths(l, o) {
    return l.map((e, i) => {
      if (o.art === 'umbenennen') {
        let n = fill(o.muster || '{name}', e, o.start + i);
        if (o.suche) n = n.split(o.suche).join(o.ersatz);
        return { von: e.p, nach: `${e.ordner.replace(/\\$/, '')}\\${OutputName.clean(n.trim())}${extension(e)}` };
      }
      const subfolder = o.art === 'sortieren' ? fill(o.muster, e, o.start + i).split(/[\\/]/).map(x => OutputName.clean(x.trim())).filter(Boolean).join('\\') : '';
      return { von: e.p, nach: `${[o.ziel.replace(/\\$/, ''), subfolder].filter(Boolean).join('\\')}\\${e.name}` };
    });
  }
  const NAME_TAKEN = /gibt es schon eine Datei|denselben Namen/;
  /** Have the new paths checked and append "(2)" if wanted. null = `applies()` says that nobody needs it any more. */
  async function makePlan(l, o, applies = () => true) {
    const kind = o.art === 'kopieren' ? 'kopieren' : 'verschieben', pairs = newPaths(l, o), base = pairs.map(p => p.nach), n = pairs.map(() => 1);
    for (let round = 0; ; round++) {
      const r = await call('pruefe', { art: kind, paare: pairs });
      if (!applies()) return null;
      if (o.gleich !== 'nummer' || round >= 40) return r;
      // The first one with a name may keep it, the others get "(2)", "(3)" …
      const already = new Set();
      let next = false;
      r.paare.forEach((p, i) => {
        const k = pathKey(p.nach), second = already.has(k);
        already.add(k);
        if (!NAME_TAKEN.test(p.fehler) || /denselben/.test(p.fehler) && !second) return;
        const e = /\.[^.\\]+$/.exec(base[i])?.[0] || '';
        pairs[i].nach = `${base[i].slice(0, base[i].length - e.length)} (${++n[i]})${e}`;
        next = true;
      });
      if (!next) return r;
    }
  }
  const planDlg = dlg('dlg-mt-plan', true);
  const RenamePlan = (() => {
    let l = [], o = {}, plan = null, nr = 0, timer = 0, running = false, andThen = null;
    const TITLES = { umbenennen: 'Umbenennen', sortieren: 'In Ordner sortieren', verschieben: 'Verschieben', kopieren: 'Kopieren' };
    /** For the queue as well: an entry needs p, key, name, ordner, okey, t, b, h, i, s and spiel. `after(r, text)` then takes over the message at the end. */
    async function open(kind, list, after = null, preset = {}) {
      if (running) return toast('Es werden gerade schon Dateien verschoben oder kopiert.', true);
      l = list.filter(e => !missing(e));
      const blocked = l.find(e => state.files.some(f => f.status === 'running' && pathKey(f.path) === e.key));
      if (blocked) return toast(`„${blocked.name}“ wird gerade verarbeitet. Danach geht es.`, true);
      if (!l.length) return;
      const root = M.memo.ordner.find(x => inFolder(l[0], x)) || l[0].ordner;
      o = { art: kind, muster: kind === 'sortieren' ? SCHEMES[0][0] : l.length > 1 ? '{spiel} {datum} {zeit}' : '{name}', suche: '', ersatz: '', start: 1, ziel: root, gleich: 'lassen', ...preset };
      if (kind === 'verschieben' || kind === 'kopieren') { const z = await T.dialog.open({ directory: true, defaultPath: M.memo.wahl?.ziel }); if (!z) return; o.ziel = z; M.memo.wahl.ziel = z; }
      plan = null;
      andThen = after;
      build();
      planDlg.showModal();
      planDlg.querySelector('[data-o]')?.select?.();
      compute();
    }
    function build() {
      const by = o.art === 'umbenennen', so = o.art === 'sortieren', chips = FIELDS.filter(([k]) => by || !['name', 'titel'].includes(k)).map(([d, e, x]) => `<button type="button" class="btn small" data-feld="${d}" title="${esc(x)}" translate="no">{${Language.en ? e : d}}</button>`).join('');
      planDlg.innerHTML = `<div class="dlg-head"><h2 id="dlg-mt-plan-titel">${TITLES[o.art]}</h2><span>${nVideos(l.length)}</span></div><div class="mt-plan-felder">` +
        (by ? `<label class="mt-pf breit"><span>Neuer Name</span><input type="text" data-o="muster" value="${esc(o.muster)}" spellcheck="false"></label><div class="mt-chips">${chips}</div><label class="mt-pf"><span>Suchen</span><input type="text" data-o="suche" spellcheck="false"></label><label class="mt-pf"><span>Ersetzen durch</span><input type="text" data-o="ersatz" spellcheck="false"></label><label class="mt-pf kurz"><span>Nummer ab</span><input type="number" data-o="start" min="0" max="99999" value="1"></label>` :
          `<div class="mt-pf breit"><span>${so ? 'Sortieren in' : 'Zielordner'}</span><div class="pathpick"><input type="text" data-o="ziel" value="${esc(o.ziel)}" spellcheck="false" aria-label="Zielordner"><button class="btn small" data-plan="ziel">Wählen</button></div></div>` +
          (so ? `<label class="mt-pf"><span>Unterordner nach</span><select data-schema>${SCHEMES.map(([m, n], i) => `<option value="${i}">${n}</option>`).join('')}</select></label><label class="mt-pf breit" id="mt-plan-muster" hidden><span>Muster</span><input type="text" data-o="muster" value="${esc(o.muster)}" spellcheck="false"></label><div class="mt-chips" id="mt-plan-chips" hidden>${chips}</div>` : '')) +
        `<label class="mt-pf"><span>Gibt es den Namen schon</span><select data-o="gleich"><option value="lassen">Datei auslassen</option><option value="nummer"${o.gleich === 'nummer' ? ' selected' : ''}>„(2)“ anhängen</option></select></label></div>
        <p class="mt-plan-stand" role="status"></p><div class="mt-plan-liste" tabindex="0" role="region" aria-label="Vorschau"></div><div class="dlg-foot"><button class="btn" data-close>Abbrechen</button><button class="btn primary" data-plan="los" disabled>${TITLES[o.art]}</button></div>`;
    }
    const soon = () => { clearTimeout(timer); planDlg.querySelector('[data-plan=los]').disabled = true; timer = setTimeout(compute, 200); };
    async function compute() {
      const mine = ++nr;
      let r;
      try { r = await makePlan(l, o, () => mine === nr && planDlg.open); } catch (x) { return toast(x, true); }
      if (!r) return;
      plan = r;
      paint();
    }
    const good = () => plan.paare.filter(p => !p.fehler && !p.gleich);
    function paint() {
      const g = good(), bad = plan.paare.filter(p => p.fehler), same = plan.paare.filter(p => p.gleich).length, subtitles = g.reduce((a, p) => a + p.dazu.length, 0), v = plan.voll;
      planDlg.querySelector('.mt-plan-stand').innerHTML = [`${nVideos(g.length)} bereit`, subtitles && `${subtitles} ${subtitles === 1 ? 'Untertiteldatei kommt' : 'Untertiteldateien kommen'} mit`, same && `${same} unverändert`, bad.length && `<b class="schlecht">${bad.length === 1 ? '1 wird' : `${bad.length} werden`} ausgelassen</b>`].filter(Boolean).map(x => `<span>${x}</span>`).join(' · ') + (v ? `<br><b class="schlecht">Auf ${esc(v.laufwerk.toUpperCase())} fehlt Platz: gebraucht werden ${fmtBytes(v.braucht)}, frei sind ${fmtBytes(v.frei)}.</b>` : '');
      // problems first; with thousands the beginning is enough
      const short = p => { const a = dirname(p.von), b = dirname(p.nach); return o.art === 'umbenennen' ? basename(p.nach) : pathKey(b).startsWith(pathKey(o.ziel)) ? `${b.slice(o.ziel.replace(/\\$/, '').length + 1)}${b.length > o.ziel.length ? '\\' : ''}${basename(p.nach)}` : a === b ? basename(p.nach) : p.nach; };
      const allPaths = [...bad, ...g, ...plan.paare.filter(p => p.gleich)];
      planDlg.querySelector('.mt-plan-liste').innerHTML = allPaths.slice(0, 200).map(p => `<div class="${p.fehler ? 'schlecht' : p.gleich ? 'gleich' : ''}"><span translate="no" title="${esc(p.von)}">${esc(basename(p.von))}</span><i aria-hidden="true">→</i><span translate="no" title="${esc(p.nach)}">${esc(short(p))}</span>${p.fehler ? `<em>${esc(p.fehler)}</em>` : p.gleich ? '<em>Bleibt so</em>' : ''}</div>`).join('') + (allPaths.length > 200 ? `<p class="hint">und ${fmtNum(allPaths.length - 200, 0)} weitere</p>` : '');
      planDlg.querySelector('[data-plan=los]').disabled = !g.length || !!v;
    }
    async function go() {
      const g = good(), pairs = g.flatMap(p => [{ von: p.von, nach: p.nach }, ...p.dazu]), kind = o.art === 'kopieren' ? 'kopieren' : 'verschieben';
      if (Player.isOpen()) Player.close();
      running = true;
      planDlg.innerHTML = `<div class="dlg-head"><h2 id="dlg-mt-plan-titel">${TITLES[o.art]}</h2></div><p id="mt-plan-lauf" role="status">Es geht los …</p><div class="bar-prog" role="progressbar" aria-label="Fortschritt" aria-valuemin="0" aria-valuemax="100"><i></i></div><div class="dlg-foot"><button class="btn" data-plan="halt">Anhalten</button></div>`;
      try {
        const r = await call('ausfuehren', { art: kind, titel: TITLES[o.art], paare: pairs });
        applyMoves(kind, r.ok);
        const n = r.ok.filter(p => M.byKey.has(pathKey(p.nach)) || g.some(x => x.nach === p.nach)).length;
        const text = `${nVideos(n)} ${{ umbenennen: 'umbenannt', sortieren: 'einsortiert', verschieben: 'verschoben', kopieren: 'kopiert' }[o.art]}${r.abgebrochen ? ', dann angehalten' : ''}.`;
        if (andThen) andThen(r, text); else message(text, r);
      } catch (x) { toast(x, true); }
      running = false;
      if (planDlg.open) planDlg.close();
      recompute();
    }
    listen('mediathek-aktion', a => { const n = $('#mt-plan-lauf'); if (!n || !running) return; n.textContent = `${fmtNum(a.fertig + 1, 0)} von ${fmtNum(a.gesamt, 0)}`; const b = planDlg.querySelector('.bar-prog'); b.setAttribute('aria-valuenow', Math.round(a.anteil * 100)); b.firstElementChild.style.width = `${a.anteil * 100}%`; });
    planDlg.addEventListener('cancel', ev => { if (running) ev.preventDefault(); });
    planDlg.addEventListener('close', () => { nr++; clearTimeout(timer); });
    planDlg.addEventListener('input', ev => { const k = ev.target.dataset.o; if (!k || running) return; o[k] = k === 'start' ? clamp(Math.round(+ev.target.value) || 0, 0, 99999) : ev.target.value; soon(); });
    planDlg.addEventListener('change', ev => { if (!ev.target.matches('[data-schema]')) return; const m = SCHEMES[ev.target.value][0]; $('#mt-plan-muster').hidden = $('#mt-plan-chips').hidden = !!m; if (m) { o.muster = m; planDlg.querySelector('[data-o=muster]').value = m; } else planDlg.querySelector('[data-o=muster]').focus(); soon(); });
    planDlg.addEventListener('mousedown', ev => { if (ev.target.closest('[data-feld]')) ev.preventDefault(); }); // keep the caret in the field
    planDlg.addEventListener('click', async ev => {
      const b = ev.target.closest('button');
      if (b?.dataset.feld) { const n = planDlg.querySelector('[data-o=muster]'), [a, e] = document.activeElement === n ? [n.selectionStart, n.selectionEnd] : [n.value.length, n.value.length]; n.focus(); n.setRangeText(b.textContent, a, e, 'end'); o.muster = n.value; soon(); }
      if (b?.dataset.plan === 'los') go();
      if (b?.dataset.plan === 'halt') { b.disabled = true; call('abbrechen'); }
      if (b?.dataset.plan === 'ziel') { const z = await T.dialog.open({ directory: true, defaultPath: o.ziel }); if (z) { o.ziel = z; planDlg.querySelector('[data-o=ziel]').value = z; soon(); } }
    });
    return { open };
  })();
  /** Bring the window up to date without scanning again. Files in the queue keep their cuts that way too. */
  function applyMoves(kind, ok, quiet = false) {
    const w = rootSet(), next = [];
    for (const { von: from, nach: to } of ok) {
      const e = M.byKey.get(pathKey(from));
      if (e) { if (kind !== 'kopieren') M.byKey.delete(e.key); next.push(Object.assign(kind === 'kopieren' ? { ...e } : e, { p: to })); }
    }
    for (const e of next) if (M.memo.ordner.some(x => pathKey(e.p).startsWith(`${pathKey(x).replace(/\\$/, '')}\\`))) absorb(e, w);
    M.version++;
    if (kind === 'kopieren') return;
    if (quiet) { // nobody clicked anything: the selection stays the way it was
      const by = new Map(ok.map(x => [pathKey(x.von), pathKey(x.nach)]));
      M.selected = new Set([...M.selected].map(k => by.get(k) || k)); M.focused = by.get(M.focused) || M.focused;
    } else if (next.length) { M.selected = new Set(next.map(e => e.key)); M.focused = next[0].key; }
    Rename.followRename(ok);
  }
  function message(text, r) {
    for (const f of r.fehler || []) log(basename(f.von), f.text);
    if (r.fehler?.length) text += ` ${r.fehler.length === 1 ? 'Eine Datei' : `${r.fehler.length} Dateien`} nicht: ${r.fehler[0].text}`;
    toast(text, !!r.fehler?.length, r.ok?.length && r.id ? { label: 'Rückgängig', fn: () => undoStep(r.id) } : null);
  }
  async function toTrash(l, warning = '') {
    l = l.filter(e => !missing(e));
    if (!l.length) return;
    const blocked = l.find(e => state.files.some(f => f.status === 'running' && pathKey(f.path) === e.key));
    if (blocked) return toast(`„${blocked.name}“ wird gerade verarbeitet. Danach geht es.`, true);
    const sum = fmtBytes(l.reduce((a, e) => a + e.s, 0));
    if (!await ask({ title: 'In den Papierkorb legen?', text: `${l.length === 1 ? `„${l[0].name}“ (${sum}) kommt in den Papierkorb von Windows.` : `${fmtNum(l.length, 0)} Videos (${sum}) kommen in den Papierkorb von Windows.`} Zurückholen geht jederzeit. Platz wird erst frei, wenn du den Papierkorb leerst.${warning ? ` ${warning}` : ''}`, ok: 'In den Papierkorb', bad: true })) return;
    if (Player.isOpen()) Player.close();
    try {
      const r = await call('papierkorb', { pfade: l.map(e => e.p) }), gone = new Set(r.ok.map(pathKey));
      for (const k of gone) M.byKey.delete(k);
      M.version++;
      message(r.ok.length === 1 ? 'Ein Video liegt im Papierkorb.' : `${fmtNum(r.ok.length, 0)} Videos liegen im Papierkorb.`, r);
    } catch (x) { toast(x, true); }
    recompute();
  }
  async function undoStep(step) {
    try {
      const nr = step || (await call('schritte'))[0]?.id;
      if (!nr) return toast('Es gibt nichts zurückzunehmen.');
      const r = await call('rueckgaengig', { id: nr });
      if (r.art === 'verschieben') {
        applyMoves('verschieben', r.ok);
        if (M.loaded && r.ok.some(x => !M.byKey.has(pathKey(x.nach)))) await loadIndex(); // they were outside the library and come back in now
      }
      else if (r.art === 'kopieren') { for (const x of r.ok) M.byKey.delete(pathKey(x.von)); M.version++; }
      else scan();
      message(`Rückgängig gemacht: ${fmtNum(r.ok.length, 0)} ${r.ok.length === 1 ? 'Datei' : 'Dateien'}.`, { fehler: r.fehler });
    } catch (x) { toast(x, true); }
    recompute();
  }
  const stepsDlg = dlg('dlg-mt-schritte', true);
  async function showSteps() {
    const l = await call('schritte').catch(x => { toast(x, true); return null; });
    if (!l) return;
    stepsDlg.innerHTML = `<div class="dlg-head"><h2 id="dlg-mt-schritte-titel">Letzte Dateiaktionen</h2><span class="spacer"></span><button class="btn small" data-close>Schließen</button></div><div class="mt-schritte">${l.map(s => `<div class="hist-row"><div><b>${s.art === 'papierkorb' ? 'Papierkorb' : esc(s.titel || 'Verschieben')}</b><span>${new Date(s.t).toLocaleString(Language.locale, { dateStyle: 'short', timeStyle: 'short' })} · ${s.anzahl} ${s.anzahl === 1 ? 'Datei' : 'Dateien'} · <span translate="no">${esc(basename(s.erste || ''))}</span></span></div><button class="btn small" data-schritt="${esc(s.id)}">Rückgängig</button></div>`).join('') || '<p class="hint">Hier stehen Umbenennen, Verschieben, Kopieren und Papierkorb, sobald du sie benutzt hast.</p>'}</div>`;
    if (!stepsDlg.open) stepsDlg.showModal();
  }
  stepsDlg.addEventListener('click', async ev => { const b = ev.target.closest('[data-schritt]'); if (!b) return; stepsDlg.querySelectorAll('button').forEach(x => { x.disabled = true; }); await undoStep(b.dataset.schritt); showSteps(); });
  const picturesDlg = dlg('dlg-mt-bilder');
  async function showPictures() {
    const s = await call('bilder_stand').catch(x => { toast(x, true); return null; });
    if (!s) return;
    picturesDlg.innerHTML = `<h2 id="dlg-mt-bilder-titel">Vorschaubilder</h2><p>${fmtNum(s.anzahl, 0)} Bilder belegen ${fmtBytes(s.bytes)}. Wird es mehr als erlaubt, verschwinden die am längsten nicht gebrauchten.</p><label class="row"><span>Höchstens</span><select id="mt-bilder-mb">${[100, 300, 1000, 3000].map(m => `<option value="${m}"${Math.round(s.grenze / MB) === m ? ' selected' : ''}>${m >= 1000 ? `${m / 1000} GB` : `${m} MB`}</option>`).join('')}</select></label><div class="dlg-foot"><button class="btn" id="mt-bilder-leer"${s.anzahl ? '' : ' disabled'}>Alle löschen</button><button class="btn" data-close>Schließen</button></div>`;
    if (!picturesDlg.open) picturesDlg.showModal();
    $('#mt-bilder-mb').onchange = ev => { M.memo.wahl.mb = +ev.target.value; saveView(); call('bilder_grenze', { mb: +ev.target.value }).catch(x => toast(x, true)); };
    $('#mt-bilder-leer').onclick = async () => { try { await call('bilder_leeren'); M.pictures.clear(); } catch (x) { toast(x, true); } showPictures(); };
  }

  // ───────── Area: clicks, keys, registration ─────────
  const below = b => { const r = b.getBoundingClientRect(); return [r.left, r.bottom + 4, !byMouse]; };
  function fileMenu(l, x, y, viaKey) {
    menu(x, y, [{ label: 'Umbenennen … (F2)', fn: () => RenamePlan.open('umbenennen', l) }, { label: 'In Ordner sortieren …', fn: () => RenamePlan.open('sortieren', l) }, { label: 'Verschieben …', fn: () => RenamePlan.open('verschieben', l) }, { label: 'Kopieren nach …', fn: () => RenamePlan.open('kopieren', l) }, '-',
      { label: 'In den Papierkorb … (Entf)', danger: true, fn: () => toTrash(l) }], viaKey);
  }
  /** Draws clips from what is visible right now, otherwise from the whole library. */
  const picker = () => {
    const here = page().eigen ? [] : usable(M.list), pool = here.length > 1 ? here : usable(all());
    return () => pool[Math.floor(Math.random() * pool.length)];
  };
  function surprise() {
    if (Player.isOpen()) return Player.rollDice();
    const from = picker(), e = from() || usable(M.list)[0]; // the only one may come twice
    if (e) Player.open([e], 0, { von: from }); else toast('Hier ist kein Video zum Abspielen.', true);
  }
  /** Everything one after the other. Of several versions only one plays, unless somebody selected them. */
  const playThrough = (l, shuffle = false, exact = false) => Player.open(exact ? l : dedupe(usable(l)), 0, { alle: true, misch: shuffle });
  function contextMenu(l, x, y, viaKey) {
    const single = l.length === 1, good = usable(l);
    menu(x, y, [{ label: single ? 'Abspielen (Eingabe)' : 'Nacheinander abspielen (Eingabe)', off: !good.length, fn: () => playAll(l) }, !single && { label: 'Gemischt abspielen', off: good.length < 2, fn: () => playThrough(l, true, true) }, { label: 'Verkleinern', off: !good.length, fn: () => shrink(l) }, { label: 'Öffnen in …', fn: () => passOn(l, x, y, viaKey) }, '-',
      { label: l.every(e => memoOf(e).f) ? 'Kein Favorit mehr' : 'Favorit (F)', fn: () => favorite(l) }, { label: 'Sammlung …', fn: () => collect(l, x, y, viaKey) }, single && memoOf(l[0]).g && { label: 'Als nicht gesehen merken', fn: () => setMemo(l, { g: 0, o: 0, x: false }) }, '-',
      { label: 'Datei …', fn: () => fileMenu(l, x, y, viaKey) }, single && { label: 'Im Explorer zeigen', fn: () => invoke('reveal', { path: l[0].p }) }], viaKey);
  }
  const favorite = l => { const on = !l.every(e => memoOf(e).f); setMemo(l, { f: on }); };
  const playEntry = e => Player.open(M.list, M.list.indexOf(e));
  const playAll = l => l.length > 1 ? playThrough(l, false, true) : l[0] && playEntry(l[0]);
  const actions = {
    ordnerDazu: () => addFolders(), mehr: b => menu(...below(b).slice(0, 2), [{ label: 'Neu einlesen (F5)', off: !M.memo.ordner.length || !!M.running, fn: () => scan() }, { label: 'Alles neu lesen, auch Unverändertes', off: !M.memo.ordner.length || !!M.running, fn: () => scan(true) },
      { label: 'Ordner herausnehmen …', off: !M.memo.ordner.length, fn: () => M.memo.ordner.length === 1 ? dropFolder(M.memo.ordner[0]) : menu(...below(b).slice(0, 2), M.memo.ordner.map(o => ({ label: o, fn: () => dropFolder(o) })), !byMouse) }, '-',
      { label: 'Letzte Dateiaktionen …', fn: showSteps }, { label: 'Liste als CSV speichern …', off: !M.byKey.size, fn: saveCsv }, { label: 'Vorschaubilder …', fn: showPictures }], !byMouse),
    filter: () => { M.filterOpen = !M.filterOpen; paintHead(); }, filterLeeren: () => { M.F = {}; M.q = ''; recompute(); }, sucheMerken: saveSearch, richtung: () => { M.descending = !M.descending; saveView(); recompute(); $('#mt-richtung').focus(); }, rechts: () => { M.showRight = !M.showRight; saveView(); paintHead(); paintRight(); if (viewport) arrange(); },
    stopp: () => call('stopp'), neuLesen: () => scan(), monatWeg: () => { M.month = ''; recompute(); }, spielen: () => playAll(selectedEntries()), alleSpielen: () => playThrough(M.list), ueberrasche: () => surprise(), verkleinern: () => shrink(selectedEntries()), favorit: () => favorite(selectedEntries()),
    weitergeben: b => passOn(selectedEntries(), ...below(b)), ordnen: b => fileMenu(selectedEntries(), ...below(b)), sammeln: b => collect(selectedEntries(), ...below(b)), vergleichen: () => { const g = Variants.variantsOf(selectedEntries()[0]); if (g.length > 1) compare(g[0], g.at(-1)); },
    platzAlle: () => StoragePage.pickAll(), platzLos: () => StoragePage.go(), platzGanz: () => StoragePage.showAll(), gleichSuche: () => SameVideos.find(), gleichStopp: () => SameVideos.stop(), gleichKopien: () => SameVideos.pickCopies(), gleichKorb: () => SameVideos.trashPicked(), csv: saveCsv,
  };
  function goToKey(key) {
    const e = M.byKey.get(key);
    if (!e) return;
    let i = M.list.indexOf(e);
    if (i < 0) { Object.assign(M, { page: 'alle', q: '', F: {} }); recompute(); i = M.list.indexOf(e); }
    pick([key], key);
    showIndex(i);
  }
  main.addEventListener('click', ev => {
    const b = ev.target.closest('button, [data-i]');
    if (!b || $('#mt-spieler').contains(b)) return;
    const d = b.dataset;
    if (d.herz) return favorite([M.list[+d.herz]]);
    if (d.i) { viewport.focus({ preventScroll: true }); return clickOn(+d.i, ev); }
    if (d.akt) return actions[d.akt]?.(b);
    if (d.stern) { const l = selectedEntries(), k = +d.stern, gone = l.every(e => memoOf(e).s === k); return setMemo(l, { s: gone ? 0 : k }); }
    if (d.klapp) return fold(d.klapp);
    if (d.fweg) { delete M.F[d.fweg]; recompute(); return ($('#mt-aktiv button') || $('#mt-filterknopf')).focus(); }
    if (d.seite) return showPage(d.seite);
    if (d.suche) return applySearch(M.memo.suchen[+d.suche]);
    if (d.art) { M.kind = d.art; saveView(); return recompute(); }
    if (d.sort) { if (M.sort === d.sort) M.descending = !M.descending; else { M.sort = d.sort; M.descending = biggestFirst(d.sort); } saveView(); return recompute(); }
    if (d.monat) { M.month = M.month === d.monat && !d.zeit ? '' : d.monat; if (viewport) viewport.scrollTop = 0; return showPage('zeit'); }
    if (d.wortweg) return setMemo(selectedEntries(), m => ({ w: (m.w || []).filter(w => w !== d.wortweg) }));
    if (d.geh) return goToKey(d.geh);
    if (d.zoom !== undefined) return StoragePage.zoomTo(d.zoom);
    if (d.platztab) return StoragePage.showTab(d.platztab);
    if (d.paar) { const [x, y] = d.paar.split('|').map(k => M.byKey.get(k)); if (x && y) compare(x, y); }
  });
  main.addEventListener('toggle', ev => { if (ev.target.matches('.mt-mehr') && M.more !== ev.target.open) { M.more = ev.target.open; saveView(); } }, true);
  main.addEventListener('dblclick', ev => { const n = ev.target.closest('[data-i]'); if (n && !ev.target.closest('button')) playEntry(M.list[+n.dataset.i]); });
  main.addEventListener('change', ev => {
    const n = ev.target, d = n.dataset;
    if (d.f) { M.F[d.f] = n.value; if (!n.value) delete M.F[d.f]; return recompute(); }
    if (d.platzwahl) return StoragePage.pick(d.platzwahl, n.checked);
    if (d.gleich) return SameVideos.pick(d.gleich, n.checked);
    if (n.id === 'mt-notiz') return setMemo(selectedEntries(), { n: n.value.trim() }, true);
    if (n.id === 'mt-wort') addWord(n);
  });
  function addWord(n) {
    const next = n.value.split(',').map(w => w.trim()).filter(Boolean);
    n.value = '';
    if (!next.length) return;
    n.blur();
    setMemo(selectedEntries(), m => ({ w: [...new Set([...(m.w || []), ...next])] }));
    $('#mt-wort')?.focus();
  }
  main.addEventListener('contextmenu', ev => {
    const n = ev.target.closest('[data-i]'), r = ev.target.closest('.mt-tab'), viaKey = !ev.clientX && !ev.clientY || ev.button !== 2;
    const place = el => { const q = el.getBoundingClientRect(); return viaKey ? [q.left + 20, q.top + Math.min(q.height, 60), true] : [ev.clientX, ev.clientY, false]; };
    if (n || ev.target === viewport && M.selected.size) {
      if (n && !M.selected.has(M.list[+n.dataset.i].key)) clickOn(+n.dataset.i, {});
      return contextMenu(selectedEntries(), ...place(n || $(`#mt-e${M.list.findIndex(e => e.key === M.focused)}`) || viewport));
    }
    if (!r) return;
    const s = r.dataset.seite || '', value = s.slice(s.indexOf(':') + 1);
    if (r.dataset.suche) { const x = M.memo.suchen[+r.dataset.suche]; return menu(...place(r).slice(0, 2), [{ label: 'Suche löschen', danger: true, fn: () => { setPart('suchen', M.memo.suchen.filter(q => q !== x)); recompute(); } }], viaKey); }
    if (s.startsWith('ordner:')) return menu(...place(r).slice(0, 2), [{ label: 'Im Explorer zeigen', fn: () => invoke('open_file', { path: value }) }, r.dataset.wurzel && { label: 'Aus der Mediathek nehmen …', fn: () => dropFolder(value) }], viaKey);
    if (s.startsWith('sammlung:')) return menu(...place(r).slice(0, 2), [...[['Abspielen', false], ['Gemischt abspielen', true]].map(([label, shuffle]) => ({ label, off: !inCollection(value).length, fn: () => playThrough(inCollection(value), shuffle) })), '-', { label: 'Umbenennen …', fn: async () => { const c = M.memo.sammlungen.find(x => x.id === value), name = await askText({ title: 'Sammlung umbenennen', name: 'Name der Sammlung', value: c.name }); if (name) { setPart('sammlungen', M.memo.sammlungen.map(x => x.id === value ? { ...x, name } : x)); recompute(); } } },
      { label: 'Sammlung löschen', danger: true, fn: async () => { const c = M.memo.sammlungen.find(x => x.id === value); if (!await ask({ title: 'Sammlung löschen?', text: `„${c.name}“ wird gelöscht. Die Videos selbst bleiben, wo sie sind.`, ok: 'Löschen', bad: true })) return; setPart('sammlungen', M.memo.sammlungen.filter(x => x.id !== value)); showPage('alle'); } }], viaKey);
    if (s.startsWith('wort:')) { const l = all().filter(e => memoOf(e).w?.includes(value)); return menu(...place(r).slice(0, 2), [{ label: 'Umbenennen …', fn: async () => { const name = await askText({ title: 'Schlagwort umbenennen', name: 'Schlagwort', value: value }); if (name && name !== value) { if (M.page === s) M.page = `wort:${name}`; setMemo(l, m => ({ w: [...new Set(m.w.map(w => w === value ? name : w))] })); } } },
      { label: 'Überall entfernen', danger: true, fn: async () => { if (!await ask({ title: 'Schlagwort entfernen?', text: `„${value}“ wird bei ${nVideos(l.length)} entfernt.`, ok: 'Entfernen', bad: true })) return; if (M.page === s) M.page = 'alle'; setMemo(l, m => ({ w: m.w.filter(w => w !== value) })); } }], viaKey); }
  });
  const inCollection = nr => { const inside = new Set(M.memo.sammlungen.find(c => c.id === nr)?.l || []); return sortBy(usable(all()).filter(e => inside.has(id(e)) || e.v?.some(k => inside.has(k))), M.sort, M.descending); };
  function onKey(ev) {
    const n = ev.target, typing = n.matches?.('input:not([type=checkbox]):not([type=range]), textarea, select'), ctrl = ev.ctrlKey || ev.metaKey, k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    if (Player.isOpen()) return !(typing && k !== 'Escape') && Player.onKey(ev);
    if (n.id === 'mt-wort' && k === 'Enter') { addWord(n); return true; }
    if (ctrl && k === 'f') { const q = $('#mt-q'); if (q.hidden) showPage('alle'); q.focus(); q.select(); return true; }
    if (k === 'F5') { scan(); return true; }
    if (n.id === 'mt-q' && (k === 'ArrowDown' || k === 'Enter') && viewport) { viewport.focus({ preventScroll: true }); if (!M.focused) goTo('Home', {}); return true; }
    if (typing) { if (k !== 'Escape') return false; if (n.id === 'mt-q' && n.value) { M.q = ''; recompute(); } else n.blur(); return true; }
    if (ctrl && k === 'z') { undoStep(); return true; }
    if (k === 'u' && !ctrl && !ev.altKey) { if (!ev.repeat) surprise(); return true; }
    if (page().eigen || !viewport) return false;
    if (n.closest?.('button') && ['Enter', ' '].includes(k)) return false;
    const l = selectedEntries(), margin = n.closest?.('.mt-rand');
    if (margin && /^(Arrow|Home|End|Page)/.test(k)) { const t0 = [...margin.querySelectorAll('.mt-tab')], j = t0.indexOf(n) + { ArrowDown: 1, ArrowUp: -1 }[k]; if (!t0[j]) return false; t0[j].focus(); return true; }
    if (ctrl) {
      if (k === 'a') { pick(M.list.map(e => e.key), M.focused || M.list[0]?.key); return true; }
      if (k === 'c' && l.length && !String(getSelection())) { toClipboard(l); return true; }
      return false;
    }
    if (ev.altKey) return false;
    if (/^(Arrow(Left|Right|Up|Down)|Home|End|Page(Up|Down))$/.test(k)) return goTo(k, ev);
    if (k === 'i') { actions.rechts(); return true; }
    if (k === 'Escape') { if (!M.selected.size) return false; pick([]); return true; }
    if (!l.length) return false;
    const f = { Enter: () => playAll(l), ' ': () => playAll(l), f: () => favorite(l), Delete: () => toTrash(l), F2: () => RenamePlan.open('umbenennen', l) }[k] || (/^[0-5]$/.test(k) && (() => setMemo(l, { s: +k })));
    if (!f) return false;
    if (!ev.repeat) f();
    return true;
  }
  addArea({
    id: 'mediathek', name: 'Mediathek', onKey,
    keys: [['Leertaste', 'Abspielen / Pause'], ['← →', 'im Abspieler: fünf Sekunden (Umschalt: dreißig)'], ['0 bis 5', 'Sterne vergeben'], ['F', 'Favorit, im Abspieler: Vollbild'], ['U', 'Überrasch mich, im Abspieler: der nächste Zufall'], ['S', 'im Abspieler: mischen, wenn mehrere laufen'], ['F2', 'umbenennen'], ['F5', 'neu einlesen'], ['Entf', 'in den Papierkorb, mit Rückfrage'], ['Strg + F', 'suchen'], ['Strg + Z', 'letzte Dateiaktion zurücknehmen']],
    async show() {
      if (!main.firstElementChild) build();
      const firstOne = !M.loaded;
      await load();
      if (currentArea !== 'mediathek') return;
      recompute();
      paintRunBar();
      if (firstOne || Date.now() - M.lastScan > 5 * 60000) scan(); // unchanged files cost next to nothing
      if (!Player.isOpen()) viewport?.focus({ preventScroll: true });
    },
    leave() { Player.pause(); endScrub(); clearTimeout(pump.timer); pump.pending = []; },
    async drop(paths) {
      const l = await call('nur_ordner', { pfade: paths }).catch(() => []);
      if (l.length) return addFolders(l);
      const e = M.byKey.get(pathKey(paths[0]));
      if (e) return goToKey(e.key);
      toast('Zieh den ganzen Ordner hierher, dann stehen seine Videos in der Mediathek.');
    },
  });
  window.addEventListener('language', () => { if (main.firstElementChild) recompute(); });
  window.addEventListener('pagehide', () => { if (Player.isOpen()) Player.close(); });
  const jumpTo = fn => async () => { if (currentArea !== 'mediathek') showArea('mediathek'); await load(); fn(); };
  Palette.source(() => [
    ...Object.entries(PAGES).map(([k, s]) => ({ group: 'Mediathek', text: `Mediathek: ${s.name}`, hints: { platz: 'Treemap größte Dateien aufräumen frei', doppelt: 'Duplikate Kopien', ueberblick: 'Statistik Formate', zeit: 'Kalender Monate Datum', kaputt: 'defekt beschädigt' }[k], fn: jumpTo(() => showPage(k)) })),
    { group: 'Mediathek', text: 'Mediathek: Überrasch mich', hints: 'Zufall zufällig Shuffle Random', key: 'U', fn: jumpTo(surprise) }, { group: 'Mediathek', text: 'Mediathek: Alles hier nacheinander abspielen', hints: 'Playlist Durchlauf', fn: jumpTo(() => playThrough(page().eigen ? all() : M.list)) }, { group: 'Mediathek', text: 'Mediathek: Alles hier gemischt abspielen', hints: 'Playlist Shuffle Zufall', fn: jumpTo(() => playThrough(page().eigen ? all() : M.list, true)) },
    { group: 'Mediathek', text: 'Mediathek: Ordner hinzufügen …', fn: jumpTo(() => addFolders()) }, { group: 'Mediathek', text: 'Mediathek: Neu einlesen', fn: jumpTo(() => scan()) }, { group: 'Mediathek', text: 'Mediathek: Liste als CSV speichern …', hints: 'Export Tabelle Excel', fn: jumpTo(saveCsv) },
    { group: 'Mediathek', text: 'Mediathek: Letzte Dateiaktionen …', hints: 'Rückgängig umbenannt verschoben', fn: jumpTo(showSteps) }, { group: 'Mediathek', text: 'Mediathek: Vorschaubilder …', hints: 'Speicher Zwischenspeicher', fn: jumpTo(showPictures) },
    ...(currentArea === 'mediathek' && M.selected.size ? [['Umbenennen …', 'umbenennen'], ['In Ordner sortieren …', 'sortieren'], ['Verschieben …', 'verschieben'], ['Kopieren nach …', 'kopieren']].map(([n, a]) => ({ group: 'Mediathek', text: `Auswahl: ${n}`, fn: () => RenamePlan.open(a, selectedEntries()) })) : []),
    ...M.memo.sammlungen.map(c => ({ group: 'Sammlungen', own: true, text: c.name, fn: jumpTo(() => showPage(`sammlung:${c.id}`)) })), ...M.memo.suchen.map(s => ({ group: 'Gespeicherte Suchen', own: true, text: s.name, fn: jumpTo(() => applySearch(s)) })),
  ]);
  return { M, gameOf, showPage, scan, applyMoves, undoStep, load, addFolders, plan: RenamePlan.open };
})(fmtBytes);
