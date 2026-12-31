// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Bedienlogik der Oberfläche. Das Rechnen macht das Rust-Programm (invoke/Ereignisse).
'use strict';
const T = { ...window.__TAURI__, dialog: Sprache.dialoge(window.__TAURI__.dialog) };
const invoke = (cmd, args) => T.core.invoke(cmd, args);
const listen = (ev, fn) => T.event.listen(ev, e => fn(e.payload));
const fileUrl = p => T.core.convertFileSrc(p);
/** Adresse für <video>: mit Kennung `v`, sonst liest das Fenster nach dem Überschreiben einer Datei noch Teile der alten
 *  aus seinem Zwischenspeicher – Abspielen bricht dann mit „data source error“ ab. */
const mediaUrl = (p, v) => `${fileUrl(p)}?v=${encodeURIComponent(v ?? Date.now())}`;
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const clone = o => JSON.parse(JSON.stringify(o));
const firstLine = e => String(e).split('\n')[0];
const basename = p => p.split(/[\\/]/).pop();
const dirname = p => p.replace(/[\\/][^\\/]*$/, '');
const stem = p => basename(p).replace(/\.[^.]+$/, '');
const zahlForm = []; // toLocaleString baut die Form jedes Mal neu, bei 1000 Zeilen kostet das spürbar
const de = (n, d = 1) => (zahlForm[d] ||= new Intl.NumberFormat('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d })).format(n);

// ───────── Einstellungen (werden automatisch gemerkt) ─────────
const DEFAULTS = {
  mode: 'smart',
  // ten_bit: 'auto' | 'an' | 'aus'; was „Automatik“ heißt, entscheidet zehnBit()
  video: { codec: 'av1', preset: 7, uhq: false, ten_bit: 'auto', rc: 'cq', cq: 30, bitrate: 8, size_mb: 50, multipass: false, scale_h: 0, fps: 0,
    lookahead: 32, deep_lookahead: false, spatial_aq: true, temporal_aq: true, aq_strength: 8, gop_s: 0, extra: '',
    aspect: '', speed: 1, fade_in: 0, fade_out: 0, denoise: 0, sharpen: 0, deinterlace: false, tonemap: false, burn_subs: null },
  smart: { target: 'vmaf', vmaf: 93, metric: 'cvvdp', ssimu2: 60, cvvdp: 9.55, ruhig: false, percent: 50, size_mb: 500, bitrate: 6, probes: '26,38', workers: 6, min_scene: 2, max_scene: 10,
    scene_threshold: 8, refine: 1, tol_low: 0.5, tol_high: 1.5, measure: 'auto', subsample: 0, keep_work: false, report: false, cq_min: 0, cq_max: 0,
    rc: 'cq', floor_drop: 0, pilot: false, short_probe: 1, adaptive: true, turbo: true },
  audio: { mode: 'copy', bitrate_k: 160, first_only: false, mix: false, stereo: false, normalize: false, tracks: [], gain_db: 0 },
  out: { container: 'mkv', dir_mode: 'source', dir: '', keep_tree: true, suffix: '.g2p', on_exists: 'error', subs: true, metadata: true, join: true,
    faststart: true, keep_time: true, only_smaller: true, min_save: 0, replace: false, replace_min: 0, replace_vmaf: 0, delete_original: false },
  // gilt fürs ganze Programm, nicht je Datei
  app: { recursive: true, skip_done: true, min_mbit: 0, min_size_mb: 0, auto_clear: false, stop_on_error: false, confirm_delete: true, restore: true, low_prio: false, vorarbeiten: true, sound: true, when_done: 'none', probe_s: 10,
    lang: 'auto', theme: 'dark', akzent: 'limette', poster: true, notify: true, strip: true, wach: true, gruppe: '', liste_hoch: 'auto', klein_vorn: false, watch_on: false, watch_dirs: [],
    zeit_an: false, zeit_von: '22:00', zeit_bis: '06:00', zeit_we: false, pause_vollbild: false, pause_programme: '', pause_akku: false, pause_heiss: false, pause_grad: 83,
    fuehrung: true, sichern: false, sichern_dir: '', sichern_tage: 30, melden_je: 'ende', ton_datei: '', symbol: false, symbol_zu: false,
    liste_ansicht: 'karten', liste_spalten: ['aufloesung', 'format', 'groesse'], kontrast: 'auto', groesse: 100, dichte: 'normal', fertig_zu: false, liste_gross: false, liste_gross_art: 'details', startseite: false, tag: true, leiste_art: 'namen', leiste_folge: [], leiste_weg: [] },
  ffmpeg_dir: '',
};
/** Diese Teile gehören zu einem Auftrag – sie können je Datei abweichen und in Profilen stehen. */
const JOBKEYS = ['mode', 'video', 'smart', 'audio', 'out'];
const KEY = 'gpu2pass-open.settings.v1', KEY_PROF = 'gpu2pass.profiles.v1', KEY_QUEUE = 'gpu2pass.queue.v1';
/** Gespeichertes `over` auf die Vorgaben legen: Unbekanntes fällt weg, Fehlendes und Falsches kommt aus `base`. */
const merge = (base, over) => {
  const out = { ...base };
  for (const k in base) {
    const b = base[k], o = over?.[k];
    if (Array.isArray(b)) out[k] = Array.isArray(o) ? clone(o) : [...b];
    else if (b === null) out[k] = typeof o === 'number' ? o : null; // nur die Nummer der Untertitelspur
    else if (typeof b === 'object') out[k] = merge(b, o);
    else if (typeof o === typeof b) out[k] = o;
    else if (k === 'ten_bit' && typeof o === 'boolean') out[k] = o ? 'an' : 'auto'; // bis 6.8 ein Schalter: „aus“ war nur die Vorgabe
  }
  return out;
};
const load = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* egal */ } };
const pickJob = o => Object.fromEntries(JOBKEYS.map(k => [k, clone(o[k])]));
const JOB_DEFAULTS = pickJob(DEFAULTS);
const rawSettings = load(KEY);
let S = merge(DEFAULTS, rawSettings);
if (rawSettings?.out?.overwrite === true && !rawSettings.out.on_exists) S.out.on_exists = 'overwrite'; // Einstellung aus v0.4
// v0.6: Tempo zuerst – gespeicherte alte Standardwerte (refine 2, Toleranz oben 1) einmalig auf die neuen setzen
if (rawSettings?.smart && rawSettings.smart.pilot === undefined) {
  if (rawSettings.smart.refine === 2) S.smart.refine = 1;
  if (rawSettings.smart.tol_high === 1) S.smart.tol_high = 1.5;
}
const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);
let profiles = isObj(load(KEY_PROF)) ? load(KEY_PROF) : {};
for (const p of Object.values(profiles)) if (typeof p?.video?.ten_bit === 'boolean') p.video.ten_bit = p.video.ten_bit ? 'an' : 'auto'; // wie in merge()
for (const p of Object.values(profiles)) if (p?.smart?.vmaf && !p.smart.metric) p.smart.metric = 'vmaf'; // älter als die Wahl des Messverfahrens
const saveSettings = () => store(KEY, S);

/** „Dateigröße“ gibt es beim Smart 2-Pass seit 7.0 nicht mehr, dafür ist „Wunschgröße“ da. Gespeichertes wird zu „Einfach encoden“ mit derselben Größe. */
function ohneDateigroesse(C) {
  if (C?.smart?.target !== 'size') return C;
  C.smart.target = 'vmaf';
  if (C.mode === 'smart') { C.mode = 'simple'; C.video = Object.assign(C.video || {}, { rc: 'size', size_mb: C.smart.size_mb || DEFAULTS.smart.size_mb, preset: 4 }); }
  return C;
}
Object.values(profiles).forEach(ohneDateigroesse);

/** Turbo ist überall der Standard: jedes Profil mit einer Zielqualität nimmt ihn, außer es sagt etwas anderes. */
const mitTurbo = (cvvdp, video) => ({ mode: 'smart', smart: { target: 'vmaf', cvvdp, metric: 'cvvdp', adaptive: true, turbo: true, rc: 'cq' }, video: { uhq: false, extra: '', ...video } });
/** Mitgelieferte Profile: überschreiben nur, was sie nennen. */
const BUILTIN = {
  'Turbo – CVVDP 9,55, nur kleiner': { mode: 'smart', smart: { adaptive: true, turbo: true, target: 'vmaf', cvvdp: 9.55, metric: 'cvvdp', rc: 'cq', refine: 1, workers: 6, measure: 'auto', floor_drop: 0, tol_low: 0.5, tol_high: 1.5 },
    out: { only_smaller: true, replace: false },
    video: { codec: 'av1', uhq: false, extra: '', lookahead: 32, spatial_aq: true, temporal_aq: true, ten_bit: 'auto' } },
  'Turbo – VMAF 93, nur kleiner': { mode: 'smart', smart: { adaptive: true, turbo: true, target: 'vmaf', vmaf: 93, metric: 'vmaf', rc: 'cq', refine: 1, workers: 6, measure: 'auto', floor_drop: 0, tol_low: 0.5, tol_high: 1.5 },
    out: { only_smaller: true, replace: false },
    video: { codec: 'av1', uhq: false, extra: '', lookahead: 32, spatial_aq: true, temporal_aq: true, ten_bit: 'auto' } },
  'Ausgewogen – CVVDP 9,65, AV1': mitTurbo(9.65, { codec: 'av1' }),
  'Archiv – CVVDP 9,7, 10 Bit': mitTurbo(9.7, { codec: 'av1', ten_bit: 'an' }),
  'Klein – CVVDP 9,4': mitTurbo(9.4, { codec: 'av1' }),
  'Halbe Größe': { mode: 'smart', smart: { target: 'percent', percent: 50 } },
  'Kleinste Datei – langsamer': { mode: 'smart', smart: { adaptive: false, turbo: false, target: 'vmaf', refine: 2, tol_high: 0.5, short_probe: 0 }, video: { codec: 'av1', preset: 7, deep_lookahead: true } },
  'Zum Teilen – H.264, 1080p, MP4': { ...mitTurbo(9.55, { codec: 'h264', scale_h: 1080, ten_bit: 'auto' }),
    audio: { mode: 'aac', bitrate_k: 160 }, out: { container: 'mp4', faststart: true } },
};
/** Fertige Profile zum Verschicken (Grenzen geprüft am 2026-12-23). */
const share = (video, bitrate_k = 128) => ({ mode: 'simple', video: { codec: 'h264', preset: 4, ten_bit: 'auto', aspect: '', scale_h: 0, fps: 0, speed: 1, ...video },
  audio: { mode: 'aac', bitrate_k, first_only: false, mix: true, stereo: true }, out: { container: 'mp4', faststart: true, replace: false } });
/** Für ein Gerät statt für eine Größe: Qualität nach VMAF, Format aus der Angabe des Herstellers. */
const geraet = (video, vmaf, audio) => ({ ...mitTurbo(vmaf, { ten_bit: 'auto', scale_h: 0, ...video }),
  audio: { mode: 'aac', bitrate_k: 192, first_only: false, mix: false, stereo: true, ...audio }, out: { container: 'mp4', faststart: true, replace: false } });
const SHARE = {
  'Discord – bis 20 MB (kostenlos)': share({ rc: 'size', size_mb: 19, scale_h: 720 }),
  'Discord – bis 10 MB': share({ rc: 'size', size_mb: 9, scale_h: 720, fps: 30 }, 96),
  'Discord – bis 50 MB (Nitro Basic)': share({ rc: 'size', size_mb: 48, scale_h: 1080 }),
  'WhatsApp – bis 64 MB': share({ rc: 'size', size_mb: 60, scale_h: 720, fps: 30 }),
  'YouTube – beste Qualität': geraet({ codec: 'h264', aspect: '' }, 96, { bitrate_k: 320, mix: true }),
  'Handy hochkant – 9:16 (Shorts, Reels)': geraet({ codec: 'h264', aspect: '9:16', scale_h: 1920 }, 94, { mix: true }),
  'Fernseher – HEVC, bis 4K, MP4': geraet({ codec: 'hevc', scale_h: 2160 }, 95),
  'iPhone und iPad – HEVC, MP4': geraet({ codec: 'hevc' }, 95),
  'Android – H.264, 1080p, MP4': geraet({ codec: 'h264', scale_h: 1080 }, 93),
  'Plex – ohne Umrechnen am Server': geraet({ codec: 'h264' }, 95),
};
/** Was das Programm dafür können muss (`init_tools` → features). */
const NEEDS = { 'Discord – bis 50 MB (Nitro Basic)': 'size_simple', 'Fernseher – HEVC, bis 4K, MP4': 'smart_scale', 'Android – H.264, 1080p, MP4': 'smart_scale', 'Discord – bis 20 MB (kostenlos)': 'size_simple', 'Discord – bis 10 MB': 'size_simple', 'WhatsApp – bis 64 MB': 'size_simple',
  'Handy hochkant – 9:16 (Shorts, Reels)': 'smart_crop' };
const profileOf = name => Object.hasOwn(BUILTIN, name) ? BUILTIN[name] : Object.hasOwn(SHARE, name) ? SHARE[name] : Object.hasOwn(profiles, name) ? profiles[name] : null;

const state = { tools: null, files: [], sel: null, cursor: 0, running: false, hold: false, stopAll: false, run: null, probe: null, log: [],
  profile: '', loaded: false, paused: false, lost: [] };
/** Kann das Programm `names` („a|b“ = eins davon)? Ein altes Programm meldet keine `features`, dann bleibt alles Neue unsichtbar. */
const has = names => names.split('|').some(n => state.tools?.features?.includes(n));
const cur = () => state.files.find(f => f.id === state.sel) || null;
/** Solange das Fenster „Smart 2-Pass für …“ eines überwachten Ordners offen ist, gehört das Formular ihm (ueberwachen.js). */
let bearbeitet = null;
/** Die Einstellungen, die gerade bearbeitet werden bzw. für eine Datei gelten. */
const cfg = f => f === undefined ? bearbeitet || cfg(cur()) : (S.mode !== 'join' && f?.custom) || S;
const video = $('#video');

// ───────── Zahlen hübsch machen ─────────
function fmtTime(t, d = 2) {
  const p = 10 ** d;
  t = Math.round(Math.max(0, t) * p) / p;
  const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60);
  const s = (t % 60).toFixed(d).padStart(d ? d + 3 : 2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
function parseTime(text) {
  text = text.trim().replace(',', '.');
  if (!/^(\d+:){0,2}\d+(\.\d*)?$/.test(text)) return NaN; // auch leer oder mit Minus
  return text.split(':').map(Number).reduce((a, v) => a * 60 + v, 0);
}
const fmtBytes = n => n >= 1073741824 ? `${de(n / 1073741824, 2)} GB` : n >= 104858 ? `${de(n / 1048576, 1)} MB` : `${de(n / 1024, 0)} KB`;
const fmtDur = s => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : fmtTime(s, 0); };
const pctChange = (after, before) => before > 0 ? `${after <= before ? '−' : '+'}${Math.abs(Math.round((after / before - 1) * 100))} %` : '';

/** Kurzer Hinweis unten. `action` = { label, fn } macht daraus eine Meldung mit Knopf, die stehen bleibt. */
function toast(msg, bad = false, action = null) {
  // Gemerkt statt gesucht: Die Meldung hängt oft in einem Dialog, und wer dessen Inhalt neu schreibt, nimmt sie sonst für immer mit
  const { t, b, text, zu } = toast.teile ||= { t: $('#toast'), b: $('#toast-btn'), text: $('#toast-text'), zu: $('#toast-zu') };
  text.textContent = firstLine(msg);
  t.className = 'toast' + (bad ? ' bad' : '');
  b.hidden = !action;
  zu.hidden = !action && !bad; // was länger stehen bleibt, lässt sich wegklicken
  zu.onclick = () => { clearTimeout(toast.timer); t.hidden = true; };
  if (action) { b.textContent = action.label; b.onclick = () => { t.hidden = true; action.fn(); }; }
  const oben = $('dialog[open]') || document.fullscreenElement || document.body; // hinter einem offenen Dialog wäre er abgedunkelt und sein Knopf gesperrt
  if (t.parentElement !== oben) oben.append(t);
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, action ? 60000 : bad ? 6000 : 3600);
}
function log(name, line) {
  const stamp = new Date().toLocaleTimeString(Sprache.ort);
  state.log.push([`[${stamp}] ${name ? Sprache.t(name) + ': ' : ''}`, String(line)]);
  if (state.log.length > 3000) state.log.splice(0, 500);
  if (!$('#log').hidden && !log.soon) { log.soon = true; requestAnimationFrame(paintLog); }
}
const logText = () => state.log.map(([vor, zeile]) => vor + Sprache.t(zeile)).join('\n');
/** Protokoll zeichnen – nur wenn es offen ist. Wer hochgescrollt hat oder etwas markiert, wird nicht gestört. */
function paintLog(first) {
  log.soon = false;
  const body = $('#log-body'), end = body.scrollHeight - body.scrollTop - body.clientHeight < 30;
  if (first !== true && !end) return;
  if (first !== true && !getSelection().isCollapsed && body.contains(getSelection().anchorNode)) return;
  body.textContent = logText();
  body.scrollTop = body.scrollHeight;
}
function beep() {
  try {
    const ac = new AudioContext();
    [660, 880].forEach((hz, i) => {
      const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * 0.18;
      o.frequency.value = hz;
      o.connect(g); g.connect(ac.destination);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.start(t); o.stop(t + 0.32);
    });
    setTimeout(() => ac.close(), 900);
  } catch { /* kein Ton möglich */ }
}

// ───────── Warteschlange: Dateien und Ordner ─────────
let seq = 0;
const wholeSeg = info => [{ start: 0, end: info.duration }];
const pathKey = p => p.replace(/\//g, '\\').toLowerCase(); // Windows unterscheidet Groß/klein nicht
/** Läuft gerade die Liste (nicht nur eine Probe)? Dann kommen neue Dateien gleich mit dran. */
const working = () => state.running && !state.probe && !state.run?.join;
let addChain = Promise.resolve();
/** Nacheinander, damit dieselbe Datei bei zwei schnellen Aufrufen nicht doppelt landet. */
const addPaths = (...a) => (addChain = addChain.then(() => addNow(...a)).catch(e => { toast(e, true); log('', String(e)); }));
/** `saved` = gemerkte Liste vom letzten Mal (Schnitte, eigene Einstellungen); dann wird nichts ausgelassen.
 *  `watch` = kam aus einem überwachten Ordner: leise, ohne Rückgängig-Schritt. `wurzel` = zu welchem hineingezogenen Ordner ein Pfad gehört.
 *  `fuer` = überwachter Ordner, dessen Einstellungen gelten sollen, obwohl jemand von Hand einreiht. */
async function addNow(paths, saved = null, watch = false, wurzel = null, fuer = null) {
  for (let i = 0; !state.tools && !state.toolsBad && i < 200; i++) await new Promise(r => setTimeout(r, 50)); // gleich nach dem Start wird ffmpeg noch gesucht, vorher wäre keine Datei lesbar
  let list = await invoke('expand_paths', { paths, recursive: S.app.recursive });
  list = list.map(x => typeof x === 'string' ? { path: x, root: '' } : x);
  if (watch) list = list.filter(x => !Ueberwacht.gesperrt(x.path)); // aus ausgeschlossenen Unterordnern kommt nie etwas von selbst
  if (wurzel) for (const x of list) x.root ||= wurzel(x.path);
  if (!list.length && !saved) return watch ? null : toast('Darin sind keine Videodateien.', true);
  const known = new Set(state.files.map(f => pathKey(f.path))), before = list.length;
  list = list.filter(x => { const k = pathKey(x.path); return !known.has(k) && known.add(k); });
  // Gemerkte Listen können dieselbe Datei in mehreren Fassungen enthalten: je Eintrag eine Zeile, in der alten Reihenfolge
  if (saved) { const da = new Map(list.map(x => [pathKey(x.path), x])); list = saved.filter(o => da.has(pathKey(o.path))).map(o => ({ ...da.get(pathKey(o.path)), alt: o })); }
  if (!list.length && !saved) return watch ? null : toast(before > 1 ? 'Die Dateien sind schon alle in der Liste.' : 'Die Datei ist schon in der Liste.');
  if (!saved) { // aus Ordnern so, wie der Explorer sie zeigt: „Runde 13“ vor „Runde 103“
    const ordner = new Map(), wort = new Intl.Collator('de', { numeric: true }), o = x => dirname(x.path);
    for (const x of list) if (!ordner.has(o(x))) ordner.set(o(x), ordner.size);
    list.sort((a, b) => ordner.get(o(a)) - ordner.get(o(b)) || (a.root && b.root ? wort.compare(basename(a.path), basename(b.path)) : 0));
  }
  const suffix = Namen.kennung(S.out.suffix);
  const step = saved || watch ? null : mark(list.length > 1 ? 'Dateien eingereiht' : 'Datei eingereiht');
  const probes = [], probe = i => (probes[i] ??= invoke('probe', { path: list[i].path }).then(info => ({ info }), e => ({ e }))); // acht auf einmal
  let added = 0, skipped = 0, failed = 0, gemalt = 0;
  for (let i = 0; i < list.length; i++) {
    const { path, root } = list[i], ordner = fuer || (watch ? Ueberwacht.zu(path) : null);
    const raus = warum => { skipped++; log(basename(path), `Ausgelassen: ${warum}`); if (watch && ordner) Ueberwacht.notiere(ordner.pfad, path, basename(path), 'aus', warum); };
    for (let j = i; j < Math.min(i + 8, list.length); j++) probe(j);
    if (list.length > 8 && i % 5 === 0) toast(`Dateien werden gelesen … ${i} von ${list.length}`);
    if (!saved && (root || watch) && (S.app.skip_done || watch) && suffix && stem(path).toLowerCase().endsWith(suffix)) { raus('schon verkleinert'); continue; }
    if (ordner && Ueberwacht.passt(ordner, basename(path))) { raus(Ueberwacht.passt(ordner, basename(path))); continue; }
    const { info, e } = await probe(i);
    if (e !== undefined) {
      failed++;
      log(basename(path), String(e));
      if (watch && ordner) Ueberwacht.notiere(ordner.pfad, path, basename(path), 'fehler', firstLine(e));
      if (!saved && list.length === 1) toast(`${basename(path)}: ${firstLine(e)}`, true);
      continue;
    }
    if (!saved && (root || watch) && (S.app.skip_done || watch) && info.by_gpu2pass) { raus('schon verkleinert'); continue; } // also after renaming or replacing the original
    if (!saved && (root || watch) && S.app.min_mbit > 0 && info.bitrate > 0 && info.bitrate < S.app.min_mbit * 1e6) { raus('schon sparsam genug'); continue; }
    if (!saved && (root || watch) && S.app.min_size_mb > 0 && info.size < S.app.min_size_mb * 1048576) { raus(`nur ${fmtBytes(info.size)}`); continue; }
    if (ordner && Ueberwacht.passt(ordner, info.name, info)) { raus(Ueberwacht.passt(ordner, info.name, info)); continue; }
    if (!(info.duration > 0)) info.duration = 0.04; // Länge unbekannt oder Standbild
    const f = { id: 'f' + (++seq), path, root, info, status: working() ? 'queued' : 'ready', segs: wholeSeg(info), act: 0, custom: null, off: false,
      geo: noGeo(), keys: null, proxy: null, prog: null, result: null, error: '', view: null };
    const old = list[i].alt;
    if (old) {
      f.root = old.root || '';
      f.off = !!old.off;
      for (const k of ['fassung', 'farbe', 'notiz', 'wo']) if (typeof old[k] === 'string') f[k] = old[k];
      if (typeof old.danach === 'string' && Ueberwacht.kennt(f.wo)) f.danach = old.danach === 'loeschen' && Ueberwacht.zu(path)?.orig !== 'loeschen' ? 'papierkorb' : old.danach; // eine geladene Liste darf nichts zum Löschen vormerken
      if (old.auto === true && S.app.watch_on) { const o = Ueberwacht.zu(path); f.auto = !!o && o.nach && o.start === 'sofort' && !Ueberwacht.gesperrt(path); } // GPU2Pass ging zu, bevor sie dran war
      if (old.zeit === null || Number.isFinite(old.zeit)) f.zeit = old.zeit;
      if ([1, -1].includes(old.vorrang)) f.vorrang = old.vorrang;
      if (old.custom) f.custom = merge(JOB_DEFAULTS, old.custom);
      if (isObj(old.custom?.groesse)) f.custom.groesse = GroesseRegler.saubere(old.custom.groesse);
      if (old.geo) f.geo = { ...noGeo(), ...old.geo };
      const segs = (old.segs || []).filter(s => s.end - s.start > 0.04 && s.start >= 0 && s.end <= info.duration + 0.05);
      if (segs.length) f.segs = segs;
      if (isObj(old.done?.result)) Object.assign(f, { status: 'done', result: old.done.result, job: old.done.job });
    }
    if (watch && ordner?.start === 'sofort') f.auto = true;
    if (ordner) Ueberwacht.wende(f, ordner);
    if (ordner && watch) Ueberwacht.notiere(ordner.pfad, path, info.name, 'neu', fmtBytes(info.size));
    state.files.push(f);
    step?.drop.add(f);
    added++;
    if (!state.sel) select(f.id, false, true); else if (performance.now() - gemalt > 250) { render(); gemalt = performance.now(); } // bei Hunderten Dateien kostete jedes Neuzeichnen mehr als das Lesen
  }
  if (step && !added) unmark(step);
  if (added) state.fazit = null;
  render();
  if (saved) return;
  if (watch) return added;
  if (failed && list.length === 1) return; // steht schon da, mit Grund
  if (skipped || failed || added > 1) toast(`${added} eingereiht${skipped ? ` · ${skipped} ausgelassen (schon verarbeitet, klein oder sparsam genug)` : ''}${failed ? ` · ${failed} nicht lesbar (siehe Protokoll)` : ''}`, failed > 0);
}
/** Datei in die Vorschau holen. `keep` = eine Mehrfachauswahl bleibt bestehen. Liegt sie in einem eingeklappten Ordner, geht er auf, außer bei `still`. */
function select(id, keep = false, still = keep) {
  if (!keep) pickOnly(id);
  if (!still && byId(id)) Gruppen.oeffneZu(byId(id));
  state.sel = id;
  state.cursor = 0;
  drag = null;
  loadPreview();
  render();
}
function removeFile(id) {
  const i = state.files.findIndex(f => f.id === id);
  if (i < 0 || state.files[i].status === 'running') return;
  mark('Datei herausgenommen');
  state.files.splice(i, 1);
  if (state.sel === id) nextSel(i); else render();
}
function moveFile(f, where) {
  if (Gruppen.art() && where !== 'top') return reorder(Gruppen.schiebe(new Set([f]), where), 1); // in Gruppen: ein Platz innerhalb der eigenen
  const i = state.files.indexOf(f), j = where === 'top' ? 0 : clamp(i + where, 0, state.files.length - 1);
  if (i < 0 || i === j) return;
  mark('Datei verschoben');
  state.files.splice(i, 1);
  state.files.splice(j, 0, f);
  render();
}
const isWhole = f => f.segs.length === 1 && f.segs[0].start <= 0.02 && f.segs[0].end >= f.info.duration - 0.02;
const keptLen = f => f.segs.reduce((a, s) => a + s.end - s.start, 0);
/** Etwas an der Datei wurde geändert: ein fertiges Ergebnis passt dann nicht mehr dazu. */
function touched(f) { if (['done', 'error', 'cancelled'].includes(f.status)) f.status = 'ready'; }
function again(f) { f.status = working() ? 'queued' : 'ready'; f.result = f.prog = null; f.error = ''; f.nochmal = true; render(); }
/** Knopf „Nochmal“ beim Ergebnis: läuft die Liste schon, kommt die Datei wieder hinein, sonst geht es sofort los. */
function gleichNochmal(f) {
  if (working()) return again(f);
  if (state.running || extra.jetzt) return toast('Erst wenn der laufende Durchgang fertig ist.');
  f.nochmal = true;
  start([f]);
}
/** Ergebnis zum Merken: von den Szenen nur, was Vergleich und Bitratenverlauf zeigen, und nur bis `platz.szenen` aufgebraucht ist (der Speicher ist klein). */
function slim(r, platz) {
  if (!r.smart) return r;
  const l = r.smart.scenes || [], rund = v => Math.round(v * 1000) / 1000, passt = l.length <= platz.szenen;
  if (passt) platz.szenen -= l.length;
  return { ...r, smart: { ...r.smart, scenes: passt ? l.map(s => ({ start_s: rund(s.start_s), dauer_s: rund(s.dauer_s), cq: s.cq, vmaf: rund(s.vmaf), ...(s.metric && { metric: s.metric }), ...(s.vmaf_window != null && { vmaf_window: rund(s.vmaf_window) }) })) : [] } };
}
/** Die Liste zum Merken oder Speichern als Datei (warteliste.js). */
function listeZumMerken() {
  const platz = { szenen: 6000 }; // rund 400 KB
  return state.files.map(f => ({ path: f.path, root: f.root, segs: isWhole(f) ? [] : f.segs, custom: f.custom, off: f.off, fassung: f.fassung, farbe: f.farbe || undefined, notiz: f.notiz || undefined, vorrang: f.vorrang || undefined, zeit: f.zeit, wo: f.wo, danach: f.danach || undefined, auto: f.auto || f.wo && ['queued', 'running'].includes(f.status) || undefined,
    geo: isNoGeo(f.geo) ? undefined : f.geo, done: f.status === 'done' && f.result ? { result: slim(f.result, platz), job: f.job } : undefined }));
}
function saveQueue(now) {
  if (!state.loaded) return;
  clearTimeout(saveQueue.timer);
  if (now !== true) { saveQueue.timer = setTimeout(saveQueue, 250, true); return; }
  store(KEY_QUEUE, S.app.restore ? [...listeZumMerken(), ...state.lost] : []);
}
window.addEventListener('pagehide', () => saveQueue(true));
/** Die Datei liegt jetzt woanders bzw. wurde ersetzt: neu einlesen. */
async function adopt(f, path) {
  f.path = path;
  f.proxy = f.keys = f.view = f.vdim = f.thumbs = f.wave = f.poster = null;
  f.aufnahme = undefined;
  f.posterWeg = false;
  f.noPreview = false;
  f.rev = (f.rev || 0) + 1; // ältere Rückgängig-Schritte passen nicht mehr zu dieser Datei
  f.geo = noGeo();
  try { f.info = await invoke('probe', { path }); } catch { /* bleibt bei den alten Angaben */ }
  f.segs = wholeSeg(f.info);
  f.act = 0;
  if (cur() === f) loadPreview();
  render();
}

// ───────── Vorschau ─────────
function busy(text, sub = '', spinner = true) {
  $('#busy').hidden = !text;
  $('#busy-text').textContent = text || '';
  $('#busy-sub').textContent = sub;
  $('#busy .spinner').hidden = !spinner;
}
const proxyBusy = f => busy('Vorschau wird vorbereitet', `${Math.round((f.proxyFrac || 0) * 100)} % – diese Datei kann das Fenster nicht direkt abspielen`);
function loadPreview() {
  const f = cur();
  stripSoon();
  video.pause();
  paintPlay(); // das Ereignis „pause“ geht verloren, wenn gleich danach die Quelle wechselt
  busy(null);
  $('#empty').hidden = !!f;
  $('#filename').textContent = f ? f.info.name : '';
  $('#vstage').hidden = !f;
  if (!f || f.noPreview || f.proxying) {
    video.removeAttribute('src');
    video.load();
    if (f?.proxying) proxyBusy(f);
    else if (f) busy('Keine Vorschau möglich', 'Schneiden geht trotzdem – über die Zeitangaben unten.', false);
    return;
  }
  video.src = mediaUrl(f.proxy || f.path, f.info?.size);
  video.load();
}
function needProxy() {
  const f = cur();
  if (!f || f.proxying || f.noPreview || !video.getAttribute('src')) return;
  if (f.proxy) { f.noPreview = true; return loadPreview(); }
  f.proxying = true;
  f.proxyFrac = 0;
  loadPreview();
  invoke('make_proxy', { path: f.path })
    .then(p => { f.proxy = p; })
    .catch(e => { if (String(e) !== 'Abgebrochen') { f.noPreview = true; log(f.info.name, `Vorschau nicht möglich: ${e}`); } })
    .finally(() => { f.proxying = false; if (cur() === f) loadPreview(); });
}
const SPEEDS = [1, 1.5, 2, 0.25, 0.5];
let speed = 0;
video.addEventListener('error', needProxy);
video.addEventListener('loadedmetadata', () => {
  if (!video.videoWidth) return needProxy();
  const f = cur();
  if (f) { f.vdim = [video.videoWidth, video.videoHeight]; layoutVideo(); }
  video.currentTime = state.cursor;
  video.defaultPlaybackRate = video.playbackRate = SPEEDS[speed];
});
video.addEventListener('timeupdate', () => { if (!drag && !video.seeking && video.getAttribute('src')) { state.cursor = video.currentTime; paintHead(); } });
video.addEventListener('play', () => {
  const tick = () => { if (video.paused) return; state.cursor = video.currentTime; follow(); paintHead(); requestAnimationFrame(tick); };
  tick();
  paintPlay();
});
video.addEventListener('pause', paintPlay);
function paintPlay() { $('#t-play-path').setAttribute('d', video.paused ? 'M8 5l11 7-11 7z' : 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z'); }
function seek(t, keepView = false) {
  const f = cur();
  if (!f) return;
  state.cursor = clamp(t, 0, f.info.duration);
  if (video.readyState >= 1) video.currentTime = state.cursor;
  if (!keepView) follow();
  paintHead();
}
function paintHead() {
  const f = cur(), p = f ? pct(f, state.cursor) : -1;
  $('#tl-head').style.left = `${p}%`;
  $('#tl-head').hidden = p < 0 || p > 100;
  $('#tc-now').textContent = fmtTime(state.cursor);
}
function togglePlay() { if (!cur() || video.readyState < 2) return; video.paused ? video.play() : video.pause(); }
function step(frames) { const f = cur(); if (f) { video.pause(); seek(state.cursor + frames / (f.info.fps || 30)); } }
function jumpKey(dir) {
  const f = cur();
  if (!f) return;
  if (!f.keys) { loadKeys(f); return toast('Keyframes werden gesucht – gleich nochmal drücken.'); }
  const t = state.cursor, k = dir > 0 ? f.keys.find(x => x > t + 0.01) : [...f.keys].reverse().find(x => x < t - 0.01);
  if (k !== undefined) { video.pause(); seek(k); }
}
/** Bild am Zeiger speichern; `q` = { path, t, fps } für andere Bereiche */
async function snapshot(q) {
  const f = q || cur() && { path: cur().path, t: state.cursor, fps: cur().info.fps };
  if (!f) return;
  // PNG kann nicht jedes ffmpeg -> dann JPG; BMP geht immer
  const has = e => state.tools?.encoders.includes(e);
  const kinds = [has('png') && { name: 'PNG-Bild (verlustfrei)', extensions: ['png'] }, has('mjpeg') && { name: 'JPG-Bild', extensions: ['jpg'] },
    { name: 'BMP-Bild (verlustfrei, groß)', extensions: ['bmp'] }].filter(Boolean);
  const name = `${stem(f.path)}_${fmtTime(f.t).replace(/[:.]/g, '-')}.${kinds[0].extensions[0]}`;
  const out = await T.dialog.save({ defaultPath: `${dirname(f.path)}\\${name}`, filters: kinds });
  if (!out) return;
  try {
    await invoke('save_frame', { path: f.path, t: f.t, fps: f.fps || 30, out });
    toast(`Bild gespeichert: ${basename(out)}`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: out }) });
  } catch (e) { toast(e, true); log(basename(f.path), String(e)); }
}

// ───────── Zeitleiste: sichtbarer Ausschnitt (Zoom) ─────────
const view = f => f.view || (f.view = { a: 0, b: f.info.duration });
const pct = (f, t) => { const v = view(f); return (t - v.a) / (v.b - v.a) * 100; };
const zoomed = f => { const v = view(f); return v.b - v.a < f.info.duration - 0.01; };
function setView(f, a, span) {
  const dur = f.info.duration;
  span = clamp(span, Math.min(dur, Math.max(0.5, 30 / (f.info.fps || 30))), dur);
  a = clamp(a, 0, dur - span);
  f.view = { a, b: a + span };
  renderCut();
}
/** Läuft der Zeiger aus dem Ausschnitt, wandert der Ausschnitt mit. */
function follow() {
  const f = cur();
  if (!f || !zoomed(f)) return;
  const v = view(f), span = v.b - v.a, t = state.cursor;
  if (t > v.b) setView(f, t - span * 0.1, span); else if (t < v.a) setView(f, t - span * 0.9, span);
}

// ───────── Schneiden ─────────
function setEdge(f, i, side, t) {
  const s = f.segs[i], min = 0.05;
  if (side === 'start') s.start = clamp(t, i ? f.segs[i - 1].end : 0, s.end - min);
  else s.end = clamp(t, s.start + min, i < f.segs.length - 1 ? f.segs[i + 1].start : f.info.duration);
  touched(f);
}
/** Anfang/Ende an die Stelle `t` legen. Liegt sie außerhalb des markierten Bereichs, passt der andere Rand sich an –
 *  sonst bliebe nur ein Splitter von 0,05 s übrig. */
function placeEdge(f, side, t) {
  t = clamp(t, 0, f.info.duration);
  let s = f.segs[f.act];
  if (side === 'start' ? t >= s.end - 0.05 : t <= s.start + 0.05) {
    const k = f.segs.findIndex(x => t > x.start && t < x.end);
    if (k >= 0) { f.act = k; s = f.segs[k]; }
    else if (side === 'start') s.end = f.segs[f.act + 1]?.start ?? f.info.duration;
    else s.start = f.segs[f.act - 1]?.end ?? 0;
  }
  if (side === 'start' ? t >= s.end - 0.05 : t <= s.start + 0.05) return false;
  setEdge(f, f.act, side, t);
  return true;
}
function cutEdge(side, t = state.cursor) {
  const f = cur();
  if (!f) return;
  const step = mark(side === 'start' ? 'Anfang gesetzt' : 'Ende gesetzt'), was = [f.act, clone(f.segs)];
  if (!placeEdge(f, side, t)) { [f.act, f.segs] = was; unmark(step); toast(side === 'start' ? 'Dahinter bleibt nichts übrig – der Anfang muss weiter vorn liegen.' : 'Davor bleibt nichts übrig – das Ende muss weiter hinten liegen.'); }
  render();
}
function split() {
  const f = cur();
  if (!f) return;
  const t = state.cursor, i = f.segs.findIndex(s => t > s.start + 0.05 && t < s.end - 0.05);
  if (i < 0) return toast('Hier lässt sich nicht teilen – der Zeiger muss in einem Bereich stehen.');
  const s = f.segs[i];
  mark('Bereich geteilt');
  f.segs.splice(i, 1, { start: s.start, end: t }, { start: t, end: s.end });
  f.act = i + 1;
  touched(f);
  render();
}
function delSeg() {
  const f = cur();
  if (!f || drag || isWhole(f)) return;
  mark('Bereich gelöscht');
  if (f.segs.length === 1) f.segs = wholeSeg(f.info);
  else f.segs.splice(f.act, 1);
  f.act = clamp(f.act, 0, f.segs.length - 1);
  touched(f);
  render();
}
function resetSegs() { const f = cur(); if (f && !isWhole(f)) { mark('Schnitt zurückgesetzt'); f.segs = wholeSeg(f.info); f.act = 0; touched(f); render(); } }
function loadKeys(f) {
  if (f.keys || f.keysBusy) return;
  f.keysBusy = true;
  invoke('keyframes', { path: f.path }).then(k => { f.keys = k; }).catch(e => { f.keys = []; log(f.info.name, `Keyframes nicht lesbar: ${e}`); })
    .finally(() => { f.keysBusy = false; if (cur() === f) renderCut(); });
}
/** Letztes Keyframe vor t – dort beginnt ein Schnitt ohne Encoden wirklich. */
function snapKey(f, t) {
  if (!f.keys?.length) return t;
  let lo = 0, hi = f.keys.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (f.keys[m] <= t + 0.002) lo = m; else hi = m - 1; }
  return f.keys[lo] <= t + 0.002 ? f.keys[lo] : t;
}

const tl = $('#timeline');
let drag = null;
const tlTime = ev => { const r = tl.getBoundingClientRect(), v = view(cur()); return v.a + clamp((ev.clientX - r.left) / r.width, 0, 1) * (v.b - v.a); };
tl.addEventListener('pointerdown', ev => {
  const f = cur();
  if (!f || ev.button !== 0) return;
  tl.setPointerCapture(ev.pointerId);
  video.pause();
  const h = ev.target.closest('.tl-h');
  if (h) {
    f.act = +h.parentElement.dataset.i;
    drag = { i: f.act, side: h.classList.contains('l') ? 'start' : 'end', step: mark('Schnitt verschoben') };
  } else {
    const t = tlTime(ev), i = f.segs.findIndex(s => t >= s.start && t <= s.end);
    if (i >= 0) f.act = i;
    drag = { scrub: true };
    seek(t, true);
  }
  renderCut();
});
tl.addEventListener('pointermove', ev => {
  if (!drag) return;
  const f = cur();
  if (!f || !drag.scrub && !f.segs[drag.i]) { drag = null; return; }
  const t = tlTime(ev);
  if (drag.scrub) return seek(t, true);
  drag.moved = true;
  setEdge(f, drag.i, drag.side, t);
  seek(f.segs[drag.i][drag.side], true);
  renderCut();
});
const endDrag = () => { const d = drag; drag = null; if (d && !d.scrub) { if (!d.moved) unmark(d.step); render(); } };
tl.addEventListener('pointerup', endDrag);
tl.addEventListener('pointercancel', endDrag);
tl.addEventListener('wheel', ev => {
  const f = cur();
  if (!f) return;
  ev.preventDefault();
  const v = view(f), span = v.b - v.a;
  if (ev.shiftKey || Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) return setView(f, v.a + Math.sign(ev.deltaX || ev.deltaY) * span * 0.15, span);
  const t = tlTime(ev), k = ev.deltaY < 0 ? 1 / 1.35 : 1.35;
  setView(f, t - (t - v.a) * k, span * k);
}, { passive: false });
// Auch das Lineal lässt sich anklicken und ziehen
for (const type of ['pointerdown', 'pointermove']) $('#tl-ruler').addEventListener(type, ev => {
  if (!cur() || drag || !(ev.buttons & 1)) return;
  if (type === 'pointerdown') { ev.currentTarget.setPointerCapture(ev.pointerId); video.pause(); }
  if (ev.currentTarget.hasPointerCapture(ev.pointerId)) seek(tlTime(ev), true);
});
const zoomBar = $('#tl-zoom');
let zdrag = false;
const zoomPan = ev => {
  if (!cur()) return;
  const f = cur(), r = zoomBar.getBoundingClientRect(), v = view(f), span = v.b - v.a;
  setView(f, clamp((ev.clientX - r.left) / r.width, 0, 1) * f.info.duration - span / 2, span);
};
zoomBar.addEventListener('pointerdown', ev => { if (cur()) { zoomBar.setPointerCapture(ev.pointerId); zdrag = true; zoomPan(ev); } });
zoomBar.addEventListener('pointermove', ev => { if (zdrag) zoomPan(ev); });
zoomBar.addEventListener('pointerup', () => { zdrag = false; });
zoomBar.addEventListener('pointercancel', () => { zdrag = false; });
const fitView = () => { const f = cur(); if (f) { f.view = null; renderCut(); } };
zoomBar.addEventListener('dblclick', fitView);

function fileInfo(f) {
  const i = f.info, bits = /10|12/.test(i.pix_fmt) ? '10 Bit' : '8 Bit';
  const audio = i.audio.length ? `Ton: ${i.audio.map(a => `${a.codec}${a.channels > 2 ? ` ${a.channels}-Kanal` : ''}`).join(' + ')}` : 'kein Ton';
  return [`${i.width}×${i.height}`, `${de(i.fps, i.fps % 1 > 0.01 ? 2 : 0)} fps`, i.codec.toUpperCase(), bits, i.bitrate ? `${de(i.bitrate / 1e6)} Mbit/s` : '', audio,
    i.subs ? `${i.subs} Untertitel` : ''].filter(Boolean).join(' · ');
}
function renderCut() {
  const f = cur();
  const copy = cfg().mode === 'copy';
  $('#tc-dur').textContent = fmtTime(f ? f.info.duration : 0);
  $('#fileinfo').textContent = f ? fileInfo(f) : '';
  $('#fileinfo').title = $('#filename').title = f ? `${f.path}\n${fileInfo(f)}` : '';
  $$('#deck :is(.cutbar button, .cutbar input, .transport button)').forEach(b => { b.disabled = !f; }); // nur hier: Auch der Editor hat eine .transport-Leiste
  paintUndo();
  layoutVideo();
  paintThumbs(f);
  zoomBar.hidden = $('#tl-fit').hidden = !f || !zoomed(f);
  if (!f) {
    $('#tl-segs').innerHTML = $('#tl-ruler').innerHTML = $('#seglist').innerHTML = '';
    $('#c-start').value = $('#c-end').value = '';
    drawTicks();
    return paintHead();
  }
  if (copy) loadKeys(f);
  const dur = f.info.duration, v = view(f), span = v.b - v.a;
  const gaps = [[0, f.segs[0].start], ...f.segs.map((s, i) => [s.end, f.segs[i + 1]?.start ?? dur])].filter(([a, b]) => b - a > 0.02);
  $('#tl-segs').innerHTML = gaps.map(([a, b]) => `<div class="tl-gap" style="left:${pct(f, a)}%;width:${(b - a) / span * 100}%"></div>`).join('') + f.segs.map((s, i) =>
    `<div class="tl-seg${i === f.act ? ' on' : ''}" data-i="${i}" style="left:${pct(f, s.start)}%;width:${(s.end - s.start) / span * 100}%">` +
    `<div class="tl-h l"></div>${f.segs.length > 1 ? `<b>${i + 1}</b>` : ''}<div class="tl-h r"></div></div>`).join('');
  paintRuler(v, span);
  const bar = zoomBar.firstElementChild;
  bar.style.left = `${v.a / dur * 100}%`;
  bar.style.width = `${span / dur * 100}%`;
  const a = f.segs[f.act];
  if (document.activeElement !== $('#c-start')) $('#c-start').value = fmtTime(a.start, 3);
  if (document.activeElement !== $('#c-end')) $('#c-end').value = fmtTime(a.end, 3);
  let html = '';
  if (isWhole(f)) {
    html = `<span class="cut-note hilfe">Ganzes Video. Zum Schneiden die farbigen Griffe ziehen – oder Zeiger setzen und <b>I</b> / <b>O</b> drücken, <b>S</b> teilt.<span class="lang"> Mausrad über der Zeitleiste zoomt.</span></span>`;
  } else {
    html = f.segs.map((s, i) => {
      const k = copy ? snapKey(f, s.start) : s.start;
      const note = copy && s.start - k > 0.5 / (f.info.fps || 30) ? ` <em>startet am Keyframe ${fmtTime(k)}</em>` : '';
      return `<span class="segchip${i === f.act ? ' on' : ''}" data-i="${i}"><b>${i + 1}</b>${fmtTime(s.start)} – ${fmtTime(s.end)} · ${de(s.end - s.start)} s${note}</span>`;
    }).join('') + `<span class="cut-note">behalten: ${fmtTime(keptLen(f), 1)} von ${fmtTime(dur, 1)}</span>`;
  }
  html += geoChip(f);
  if (copy && f.keysBusy) html += `<span class="cut-note">Keyframes werden gesucht …</span>`;
  $('#seglist').innerHTML = html;
  drawTicks();
  paintHead();
}
/** Lineal mit runden Zeiten: große Striche mit Beschriftung, dazwischen je vier kleine. */
const RULER = [.1, .2, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400];
function paintRuler(v, span) {
  const box = $('#tl-ruler'), w = box.clientWidth || 800, unit = RULER.find(s => s / span * w >= 74) || Math.ceil(span / 36000) * 7200, marks = [];
  for (let k = Math.ceil(v.a / unit - 1e-6); k * unit < v.b - 1e-6; k++) {
    const x = (k * unit - v.a) / span * w;
    marks.push(`<span style="left:${x.toFixed(1)}px">${x < w - 40 ? fmtTime(k * unit, unit < 1 ? 1 : 0) : ''}</span>`);
  }
  box.innerHTML = marks.join('');
  const fine = unit / 5;
  box.style.setProperty('--fein', `${(fine / span * w).toFixed(3)}px`);
  box.style.setProperty('--fein-x', `${((Math.ceil(v.a / fine - 1e-6) * fine - v.a) / span * w).toFixed(1)}px`);
}
/** Tonwelle und Striche für Keyframes (nur dort kann "Nur schneiden" ansetzen). */
function drawTicks() {
  const f = cur(), c = $('#tl-ticks'), dpr = window.devicePixelRatio || 1, css = getComputedStyle(c);
  c.width = c.clientWidth * dpr;
  c.height = c.clientHeight * dpr;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  if (!f) return;
  const v = view(f), span = v.b - v.a;
  if (S.app.strip && f.wave?.length) {
    g.fillStyle = css.getPropertyValue('--wave');
    const n = f.wave.length, w = Math.max(1, dpr), loud = f.wave.reduce((a, v) => Math.max(a, v), 0.05), h = c.height * 0.8 / loud; // lauteste Stelle = volle Höhe
    for (let x = 0; x < c.width; x += 2 * w) {
      const a = Math.floor((v.a + x / c.width * span) / f.info.duration * n), b = Math.max(a + 1, Math.floor((v.a + (x + 2 * w) / c.width * span) / f.info.duration * n));
      let top = 0;
      for (let i = a; i < b && i < n; i++) top = Math.max(top, f.wave[i]);
      const y = Math.max(w, top * h);
      g.fillRect(x, (c.height - y) / 2, w, y);
    }
  }
  if (cfg().mode !== 'copy' || !f.keys?.length) return;
  const keys = f.keys.filter(k => k >= v.a && k <= v.b), dense = keys.length > c.clientWidth / 4;
  g.fillStyle = css.getPropertyValue('--tick');
  g.globalAlpha = dense ? .25 : 1;
  if (dense) return g.fillRect(0, c.height - 5 * dpr, c.width, 5 * dpr);
  for (const k of keys) g.fillRect(Math.round((k - v.a) / span * c.width), c.height - 9 * dpr, Math.max(1, dpr), 9 * dpr);
}

// ───────── Einstellungs-Formular ─────────
const scopeOf = k => JOBKEYS.includes(k.split('.')[0]) ? cfg() : S;
/** Abgeleitete Werte für `data-show` im HTML. */
/** Kann hier überhaupt etwas auf der Grafikkarte encoden? */
const karteDa = () => !state.tools || state.tools.encoders.some(e => e.endsWith('_nvenc'));
/** Warum diese Art gerade nicht geht, sonst ''. */
const karteFehlt = C => karteDa() || !['smart', 'simple'].includes(C.mode) ? '' : state.tools.card_problem === 'driver' ? 'Der NVIDIA-Treiber ist zu alt. GPU2Pass braucht Treiber 610 oder neuer, den gibt es ab GTX 16 und RTX 20.'
  : 'Ohne passende NVIDIA-Grafikkarte gehen nur Schneiden ohne Encoden, Ton und GIF.';
const VIRT = {
  hasSegs: () => state.files.some(f => f.segs.length > 1),
  hasTracks: () => (cur()?.info.audio.length || 0) > 1,
  sound: C => C.audio.mode !== 'none',
  recode: C => ['aac', 'opus'].includes(C.audio.mode),
  keepsOrig: C => !replaces(C),
  replaces: C => replaces(C),
  usesSuffix: C => !replaces(C) || C.out.replace_min > 0 || C.out.replace_vmaf > 0,
  scaleOk: C => C.mode === 'simple' || C.mode === 'join' || C.mode === 'smart' && has('smart_scale'),
  cropOk: C => cropOk(C),
  messwahl: C => canTurbo(C) && C.smart.turbo,
  mess: C => messart(C),
  ruhe: C => mitRuhe(C),
};
const getK = k => k in VIRT ? (w => typeof w === 'string' ? w : w ? '1' : '0')(VIRT[k](cfg())) : k.split('.').reduce((a, p) => a?.[p], scopeOf(k));
function setK(k, v) { const ps = k.split('.'), last = ps.pop(); ps.reduce((a, p) => a[p], scopeOf(k))[last] = v; }
const shown = rule => rule.split('&').every(c => {
  const neg = c.includes('!='), [k, vals] = c.split(neg ? '!=' : '=');
  return vals.split(',').includes(String(getK(k))) !== neg;
});
/** Fertig und noch auf der Platte: davon gibt es etwas zu kopieren oder herauszuziehen. */
const fertige = l => l.filter(f => f.status === 'done' && f.result?.outputs?.length && !f.result.discarded);
async function kopiere(l) {
  const paths = fertige(l).flatMap(f => f.result.outputs);
  if (!paths.length) return toast('Hier gibt es noch kein fertiges Ergebnis zum Kopieren.');
  try { await invoke('copy_files', { paths }); toast(paths.length === 1 ? 'Datei kopiert. Einfügen mit Strg+V.' : `${paths.length} Dateien kopiert. Einfügen mit Strg+V.`); } catch (e) { toast(e, true); }
}
/** Gilt auch für geladene Listen (warteliste.js): nur wer selbst „Direkt löschen“ für alle an hat, wurde dazu gefragt. */
function ohneLoeschen(C) {
  if (C?.out.delete_original && !deletes(S)) C.out.delete_original = false;
  return C;
}
/** Nach dem Ersetzen ist das alte Original endgültig weg (statt im Papierkorb). */
const deletes = C => replaces(C) && C.out.delete_original && has('replace_rules');
const replaces = C => C.out.replace;
const cropOk = C => C.mode === 'simple' || C.mode === 'smart' && has('smart_crop');
const MODES = {
  smart: ['Smart 2-Pass', 'Gibt jeder Szene genau so viele Daten, wie sie braucht. Kleinste Datei bei gleicher Qualität.'],
  simple: ['Einfach encoden', 'Ein Durchgang mit fester Qualität, Bitrate oder Größe. Schnell, bildgenauer Schnitt, kann verkleinern, zuschneiden und verbessern.'],
  copy: ['Nur schneiden (ohne Encoden)', 'Ohne Encoden. Verlustfrei und in Sekunden fertig – der Schnitt landet am nächsten Keyframe davor.'],
};
/** Kann die Grafikkarte dieses Format? AV1 geht erst ab RTX 40. */
const codecDa = c => !state.tools || state.tools.encoders.includes(`${c}_nvenc`);
/** Das Format selbst oder das beste, das die Karte statt dessen kann. */
const codecFuer = c => codecDa(c) ? c : ['av1', 'hevc', 'h264'].find(codecDa) || c;
/** Einstellungen, die dieses Programm (ffmpeg, Fassung) nicht kann, auf etwas Mögliches setzen. */
function fixup(C) {
  ohneDateigroesse(C);
  if (!state.tools) return C;
  C.video.codec = codecFuer(C.video.codec);
  const opus = state.tools.encoders.includes('libopus');
  if (!MODES[C.mode]) C.mode = 'smart';
  if (C !== S && C.mode === 'join') C.mode = 'simple';
  if (C.video.rc === 'size' && !has('size_simple')) C.video.rc = 'cq';
  if (C.audio.mode === 'opus' && !opus) C.audio.mode = 'aac';
  return C;
}
const PRESET = ['', 'am schnellsten', 'sehr schnell', 'schnell', 'ausgewogen', 'gründlich', 'sehr gründlich', 'am gründlichsten'];
const OUT = {
  'smart.vmaf': v => String(v).replace('.', ','),
  'smart.ssimu2': v => v,
  'smart.cvvdp': v => de(v, 2),
  'smart.percent': v => `${v} %`,
  'video.cq': v => v,
  'video.preset': v => `P${v} · ${PRESET[v]}`,
};
const extOf = C => C.out.container;
/** Wörter für die Platzhalter {ziel} und {codec} im Namen der Ausgabe (namen.js). */
function zielWort(C) {
  return C.mode === 'copy' ? 'schnitt' : C.mode === 'simple' ? { cq: `cq${C.video.cq}`, bitrate: `${C.video.bitrate}mbit`, size: `${C.video.size_mb}mb` }[C.video.rc]
    : { vmaf: { ssimu2: `ssimu${C.smart.ssimu2}`, cvvdp: `cvvdp${C.smart.cvvdp}` }[messart(C)] || `vmaf${C.smart.vmaf}`, percent: `${C.smart.percent}p`, size: `${C.smart.size_mb}mb`, bitrate: `${C.smart.bitrate}mbit` }[C.smart.target];
}
/** Für das Beispiel in den Einstellungen, solange die Liste leer ist. */
const BEISPIEL = { path: 'C:\\Clips\\video.mp4', info: { width: 2560, height: 1440, fps: 60, rotation: 0, audio: [] }, geo: { crop: null, rotate: 0, flip: '' }, aufnahme: Date.now() };
const formatWort = C => C.mode === 'copy' ? 'kopie' : ['audio', 'gif'].includes(C.mode) ? extOf(C) : C.video.codec;
/** Automatik (Smart 2.5): nur AV1. */
function canAdapt(C) {
  return C.video.codec === 'av1' && canPlain(C);
}
const canPlain = C => C.mode === 'smart' && C.smart.target === 'vmaf' && C.smart.rc === 'cq' && !C.video.uhq && !C.video.extra.trim();
/** Turbo: alle Formate, auch 10 Bit. Bei AV1 gehört er zur Automatik. */
const canTurbo = C => canPlain(C) && (C.video.codec !== 'av1' || C.smart.adaptive);
/** Andere Messverfahren als VMAF: Name, Kurzform vor einer Zahl („SSIMULACRA 2 60“ läse sich wie eine Zahl), Nachkommastellen, beste Note. */
const MESSARTEN = { ssimu2: ['SSIMULACRA 2', 'SSIMU2', 1, 100], cvvdp: ['CVVDP', 'CVVDP', 2, 10] };
/** Wonach regelt dieser Auftrag? Anders als mit VMAF kann das nur der Turbo mit einer Zielqualität. → 'vmaf' | 'ssimu2' | 'cvvdp' */
const messart = C => MESSARTEN[C.smart.metric] && canTurbo(C) && C.smart.turbo ? C.smart.metric : 'vmaf';
/** Kann dieser Auftrag ruhige Stellen bevorzugen? Nur der Turbo mit einer Zielqualität in VMAF. */
const mitRuhe = C => canTurbo(C) && !!C.smart.turbo && messart(C) === 'vmaf';
/** Name des Verfahrens zu einem Ergebnis oder einer Szene. Fehlt die Angabe, ist es VMAF. */
const verfahren = x => MESSARTEN[x?.metric]?.[0] || 'VMAF';
/** Messwert als Zahl: Bei CVVDP liegt fast alles zwischen 9 und 10, eine Stelle hinter dem Komma sagt dort nichts. */
const noteZahl = (x, v) => de(v, MESSARTEN[x?.metric]?.[2] ?? 1);
/** Messwert mit Namen, für Zeilen und Hinweise. */
const noteText = (x, v) => `${MESSARTEN[x?.metric]?.[1] || 'VMAF'} ${noteZahl(x, v)}`;
const cvvdpWort = v => v >= 9.8 ? 'Sehr hoch' : v >= 9.55 ? 'Hoch' : v >= 9.3 ? 'Mittel' : 'Niedrig';
/** 10 Bit im Ergebnis? Automatik: bei AV1 im Turbo ja (kleiner, keine Streifen, kaum langsamer), sonst nein: HEVC mit 10 Bit spielen manche alten Geräte nicht ab. */
const zehnBit = C => C.video.codec !== 'h264' && (C.video.ten_bit === 'an' || C.video.ten_bit === 'auto' && C.video.codec === 'av1' && canTurbo(C) && C.smart.turbo);
/** Ab wann ersetzt wird, in einem Satz. */
function replaceRule(C) {
  if (!has('replace_rules')) return '';
  const rules = [C.out.replace_min > 0 && `mindestens ${de(C.out.replace_min, 0)} % gespart sind`, C.mode === 'smart' && C.out.replace_vmaf > 0 && `VMAF mindestens ${de(C.out.replace_vmaf, 0)} ist`].filter(Boolean);
  return rules.length ? ` Das passiert nur, wenn ${rules.join(' und ')}. Sonst bleiben beide Dateien.` : '';
}
function syncForm() {
  const C = cfg(), f = bearbeitet ? null : cur();
  fixup(C);
  $$('[data-k]').forEach(n => {
    const v = getK(n.dataset.k);
    if ('seg' in n.dataset) n.querySelectorAll('button').forEach(b => { const on = String(v) === b.dataset.v; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    else if (n.type === 'checkbox') n.checked = !!v;
    else if (document.activeElement !== n) n.value = v;
    if (n.type === 'range') n.style.setProperty('--at', `${(v - n.min) / (n.max - n.min) * 100}%`);
  });
  $$('[data-out]').forEach(n => { n.textContent = OUT[n.dataset.out](getK(n.dataset.out)); });
  $$('[data-show], [data-feat]').forEach(n => { n.hidden = !!n.dataset.feat && !has(n.dataset.feat) || !!n.dataset.show && !shown(n.dataset.show); });
  const auto = canAdapt(C) && C.smart.adaptive;
  const turbo = canTurbo(C) && C.smart.turbo;
  $('#adaptive-row').hidden = turbo || canPlain(C) && C.video.codec !== 'av1'; // Turbo braucht sie sowieso
  // Im Normalfall reicht der Text am Schalter; hier steht nur, was nicht geht
  $('#auto-note').textContent = turbo && C.smart.measure === 'cpu' ? 'Turbo misst nur auf der Grafikkarte. Stelle die Messung auf „Automatisch“ oder schalte Turbo aus.'
    : turbo || canAdapt(C) ? '' : 'Klassische Suche aktiv. Für die Automatik AV1 und CQ ohne UHQ oder eigene Encoder-Angaben wählen.';
  for (const key of ['video.preset','video.deep_lookahead','smart.probes','smart.short_probe','smart.pilot','smart.subsample']) {
    $(`[data-k="${key}"]`).closest('.row').hidden = !!(auto || turbo); // auch wieder zeigen, die Zeilen haben kein data-show
  }
  $('#turbo-row').hidden = !canTurbo(C);
  $('#opt-opus').hidden = !state.tools?.encoders.includes('libopus');
  $$('[data-k="video.codec"] option').forEach(o => { o.disabled = !codecDa(o.value); });
  $('#codec-hint').hidden = codecDa('av1') || !codecDa('hevc');
  const q = C.smart.vmaf;
  $('#vmaf-wort').textContent = q >= 97 ? 'Archiv' : q >= 94 ? 'Sehr hoch' : q >= 90 ? 'Hoch' : q >= 85 ? 'Mittel' : 'Niedrig';
  $('#vmaf-hint').textContent = q >= 97 ? 'Auch im Standbild kaum zu unterscheiden.'
    : q >= 94 ? 'Beim normalen Ansehen kein sichtbarer Unterschied.'
    : q >= 90 ? 'Unterschiede nur im direkten Vergleich.'
    : q >= 85 ? 'Gut zum Teilen und fürs Handy.' : 'Sichtbar komprimiert, dafür sehr klein.';
  const u = C.smart.ssimu2, mess = messart(C);
  if (mess === 'ssimu2') {
    $('#ssimu-wort').textContent = u >= 85 ? 'Sehr hoch' : u >= 70 ? 'Hoch' : u >= 50 ? 'Mittel' : 'Niedrig';
    $('#vmaf-hint').textContent = 'Schnelle Spiele werden damit viel größer als mit VMAF 93, bei Ziel 60 etwa doppelt so groß. HDR-Videos werden weiter mit VMAF gemessen.';
  } else if (mess === 'cvvdp') {
    $('#cvvdp-wort').textContent = cvvdpWort(C.smart.cvvdp);
    $('#vmaf-hint').textContent = 'Achtet auch auf Farbe und Flackern und ist auch für HDR gemacht. Mit 9,55 werden die Dateien ungefähr so groß wie mit VMAF 93.';
  }
  $('#turbo-text').textContent = mess !== 'vmaf' ? 'bis zu 10× schneller als Echtzeit, jedes dritte Bild geprüft' : 'bis zu 10× schneller als Echtzeit, jedes Bild geprüft';
  $('#mode-hint').textContent = MODES[C.mode][1];
  $('#smart-hint').textContent = has('smart_scale') ? ''
    : 'Auflösung und Bildrate bleiben beim Smart 2-Pass wie im Original – sonst lässt sich die Qualität nicht ehrlich messen.';
  syncBild(C, f);
  Ueberwacht.zeichne();
  const why = soundNeeds(C);
  $('#audio-hint').hidden = !(C.audio.mode === 'copy' && why && VIRT.sound(C) && C.mode !== 'audio');
  $('#audio-hint').textContent = `${why} geht nicht mit kopiertem Ton – statt „Kopieren“ wird dafür AAC genommen.`;
  const noDir = C.out.dir_mode === 'fixed' && !C.out.dir.trim(), first = C.mode === 'join' ? joinList()[0] : f;
  $('#out-example').textContent = (replaces(C)
    ? `Die neue Datei bekommt den Namen des Originals (als .${C.out.container}); das Original ${deletes(C) ? 'wird danach endgültig gelöscht' : S.app.sichern ? 'liegt danach im Sicherungsordner' : 'liegt danach im Papierkorb'}.` + replaceRule(C)
    : `Wird zu: ${Namen.name(first || BEISPIEL, C)}.${extOf(C)}`) + (noDir ? ' Es ist noch kein Ordner gewählt – bis dahin landet alles neben der Quelle.' : '');
  Namen.male(C, f);
  $('#ff-hint').textContent = state.tools ? `${state.tools.ffmpeg} (${state.tools.version})` : '';
  // Geltungsbereich und Profile
  $$('#scope button').forEach(b => { const on = (b.dataset.v === 'one') === (C !== S); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.disabled = !f || S.mode === 'join'; });
  const own = state.files.filter(x => x.custom).length;
  $('#scope').hidden = !(C !== S || state.files.length > 1); // bei einer einzigen Datei gibt es nichts zu unterscheiden
  $('#scope-hint').textContent = C !== S && f ? `Was du jetzt einstellst, gilt nur für „${f.info.name}“.`
    : own ? `${own} ${own === 1 ? 'Datei hat' : 'Dateien haben'} eigene Einstellungen und ${own === 1 ? 'bleibt' : 'bleiben'} davon unberührt.` : '';
  const name = state.profile = matchProfile(C);
  const opt = n => `<option value="${esc(n)}"${n === name ? ' selected' : ''}${Object.hasOwn(profiles, n) ? ' translate="no"' : ''}>${esc(n)}</option>`, group = (label, names) => names.length ? `<optgroup label="${label}">${names.map(opt).join('')}</optgroup>` : '';
  const html = `<option value="">Eigene Mischung</option>` + Profile.gruppen().map(g => group(g.fest ? `${esc(g.name)}" translate="no` : g.name, g.namen)).join('');
  if (html !== syncForm.profiles) $('#profile').innerHTML = syncForm.profiles = html; // nur bei Änderung, sonst klappt eine offene Auswahl zu
  $('#profile').value = name;
  paintTeile();
  searchSettings();
}
/** Welches Profil gerade gilt: das zuletzt gewählte, solange es noch passt, sonst das genaueste passende. */
function matchProfile(C) {
  const leaves = (part, base) => Object.entries(part || {}).reduce((n, [k, v]) => {
    if (n < 0 || !base || !(k in base)) return n; // gibt es nicht (mehr): zählt nicht
    if (isObj(v)) { const m = leaves(v, base[k]); return m < 0 ? -1 : n + m; }
    return JSON.stringify(k === 'codec' ? codecFuer(v) : v) === JSON.stringify(base[k]) ? n + 1 : -1;
  }, 0);
  if (state.profile && leaves(profileOf(state.profile), C) > 0) return state.profile;
  let best = '', top = 0;
  for (const n of [...Object.keys(profiles), ...Object.keys(BUILTIN), ...Object.keys(SHARE).filter(x => !NEEDS[x] || has(NEEDS[x]))]) {
    const p = profileOf(n), k = leaves(p, C);
    if (k > top && (!p.mode || p.mode === C.mode)) { best = n; top = k; }
  }
  return best;
}
/** `k` = geänderte Einstellung. Bei eigenen Einstellungen einer Datei passt ihr altes Ergebnis danach nicht mehr. */
function settingsChanged(k = 'mode') {
  const f = bearbeitet ? null : cur(), teil = k.split('.')[0];
  if (f?.custom && cfg() !== S && JOBKEYS.includes(teil)) { touched(f); if (teil !== 'out') delete f.custom.groesse; } // ab jetzt gilt, was hier eingestellt ist
  saveSettings();
  render();
}
/** Die rechte Leiste, „Einstellungen“ und „KI“ arbeiten gleich: jedes Feld nennt seine Einstellung in data-k. */
const FORMULARE = [$('#settings'), $('#ansicht-einstellungen')], amFormular = (was, fn) => FORMULARE.forEach(n => n.addEventListener(was, fn));
amFormular('click', ev => {
  const b = ev.target.closest('[data-seg] > button');
  if (!b || !('v' in b.dataset)) return; // Wege in andere Bereiche stehen auch in diesen Reihen
  const box = b.parentElement;
  if (box.dataset.k === 'mode' && b.dataset.v === 'join') S.mode = 'join'; // gilt immer für die ganze Liste
  else setK(box.dataset.k, 'bool' in box.dataset ? b.dataset.v === 'true' : b.dataset.v);
  if (AUSSEHEN.includes(box.dataset.k)) applyTheme();
  settingsChanged(box.dataset.k);
});
amFormular('input', ev => {
  const n = ev.target.closest('[data-k]');
  if (!n || 'seg' in n.dataset) return;
  const numeric = n.type === 'range' || n.type === 'number' || 'num' in n.dataset;
  if (numeric && (n.value === '' || !Number.isFinite(Number(n.value)))) return;
  setK(n.dataset.k, n.type === 'checkbox' ? n.checked : numeric ? Number(n.value) : n.value);
  wirkt(n.dataset.k);
  settingsChanged(n.dataset.k);
});
/** Einstellungen, die außer dem Zeichnen noch etwas auslösen. */
function wirkt(k) {
  if (k === 'app.low_prio') invoke('set_low_priority', { on: S.app.low_prio });
  if (k === 'app.strip') stripSoon();
  if (AUSSEHEN.includes(k)) applyTheme();
  if (k === 'app.startseite' || k.startsWith('app.leiste')) maleAnsichten();
  if (k.startsWith('app.watch')) watchSync();
  if (k === 'app.poster') posterAn();
  if (k.startsWith('app.sichern')) Originale.sync();
  if (k.startsWith('app.symbol')) { Meldungen.symbol(); Meldungen.zuSync(); }
}
amFormular('change', ev => {
  const n = ev.target, k = n.dataset.k;
  if (k === 'ffmpeg_dir') initTools();
  if (k === 'out.delete_original' && n.checked) {
    const C = cfg();
    ask({ title: 'Wirklich ohne Papierkorb?', text: 'Ersetzte Originale sind dann sofort und endgültig weg. Das gilt auch für Videos aus überwachten Ordnern, dort wird nicht noch einmal gefragt.', ok: 'Direkt löschen', bad: true })
      .then(yes => { if (!yes) { C.out.delete_original = false; settingsChanged(k); } });
  }
  if (k === 'smart.probes' && !probesOf(n.value).length) { setK(k, DEFAULTS.smart.probes); n.value = DEFAULTS.smart.probes; settingsChanged(k); }
  if (n.type === 'number' && k) { // leer oder außerhalb der Grenzen: auf einen gültigen Wert setzen und anzeigen
    const v = clamp(n.value === '' ? getK(k) : Number(n.value), n.min === '' ? -Infinity : +n.min, n.max === '' ? Infinity : +n.max);
    n.value = v;
    if (v !== getK(k)) { setK(k, v); settingsChanged(k); }
  }
});
const probesOf = text => text.split(/[,; ]+/).map(Number).filter(n => n > 0 && n <= 63);
async function pickDir(key) {
  const d = await T.dialog.open({ directory: true });
  if (d) { setK(key, d); settingsChanged(key); if (key === 'ffmpeg_dir') initTools(); }
}
$('#btn-outdir').onclick = () => pickDir('out.dir');
$('#btn-ffdir').onclick = () => pickDir('ffmpeg_dir');
$('#btn-defaults').onclick = async () => {
  if (!await ask({ title: 'Einstellungen zurücksetzen?', text: 'Alle Einstellungen gehen auf die Vorgaben zurück. Deine Profile, die Liste und der Verlauf bleiben.', ok: 'Zurücksetzen', bad: true })) return;
  S = merge(DEFAULTS, null);
  neuAnwenden();
  settingsChanged();
  initTools();
};
/** "Nur für diese Datei": die Datei bekommt eine eigene Kopie der Einstellungen. */
$('#scope').addEventListener('click', ev => {
  const b = ev.target.closest('button'), f = cur();
  if (b && f) setOwn(f, b.dataset.v === 'one');
});
function setOwn(f, on) {
  if (on === !!f.custom) return;
  const was = JSON.stringify(pickJob(f.custom || S));
  f.custom = on ? pickJob(S) : null;
  if (JSON.stringify(pickJob(f.custom || S)) !== was) touched(f); // sonst hat sich für die Datei nichts geändert
  render();
}
const assign = (target, part) => { for (const k in part) { if (isObj(part[k])) assign(target[k], part[k]); else target[k] = clone(part[k]); } };
$('#profile').addEventListener('change', ev => useProfile(ev.target.value));
function useProfile(name) {
  const set = profileOf(name);
  if (!set) return syncForm();
  assign(cfg(), merge(pickJobPart(set), set));
  state.profile = name;
  settingsChanged();
  toast(`Profil „${name}“ übernommen${cfg() === S ? '' : ' – nur für diese Datei'}.`);
}
/** Nur die Teile der Vorgaben, die ein Profil nennt (damit fehlende/alte Felder nichts kaputt machen). */
function pickJobPart(set) {
  const walk = (base, part) => Object.fromEntries(Object.keys(part).filter(k => k in base)
    .map(k => [k, isObj(base[k]) ? walk(base[k], part[k] || {}) : base[k]]));
  return walk(JOB_DEFAULTS, set);
}
$('#profile-save').onclick = () => { $('#profile-new').hidden = !$('#profile-new').hidden; if (!$('#profile-new').hidden) $('#profile-name').focus(); };
function saveProfile() {
  const name = $('#profile-name').value.trim();
  if (!name) return toast('Bitte einen Namen fürs Profil eintippen.', true);
  if (Object.hasOwn(BUILTIN, name) || Object.hasOwn(SHARE, name)) return toast('So heißt schon ein mitgeliefertes Profil – bitte anders nennen.', true);
  const had = Object.hasOwn(profiles, name);
  Object.defineProperty(profiles, name, { value: pickJob(cfg()), enumerable: true, configurable: true, writable: true });
  store(KEY_PROF, profiles);
  state.profile = name;
  $('#profile-name').value = '';
  $('#profile-new').hidden = true;
  render();
  toast(`Profil „${name}“ ${had ? 'überschrieben' : 'gesichert'}.`);
}
$('#profile-ok').onclick = saveProfile;
$('#profile-neu-zu').onclick = () => { $('#profile-new').hidden = true; };
$('#profile-name').addEventListener('keydown', ev => { if (ev.key === 'Enter') saveProfile(); else if (ev.key === 'Escape') $('#profile-new').hidden = true; });

// ───────── Aufträge bauen ─────────
function zielOrdner(f, C) {
  if (C.out.dir_mode !== 'fixed' || !C.out.dir.trim()) return dirname(f.path);
  const dir = C.out.dir.trim().replace(/[\\/]+$/, '');
  // Datei kam über einen Ordner herein -> dessen Unterordner im Zielordner nachbauen
  return C.out.keep_tree && f.root && f.path.toLowerCase().startsWith(f.root.toLowerCase()) ? dir + dirname(f.path).slice(f.root.replace(/[\\/]+$/, '').length) : dir;
}
function buildJob(f) {
  // Mehrere Fassungen aus einer Datei: das Original wird noch gebraucht und bleibt deshalb immer
  const C = fixup(cfg(f)), replace = replaces(C) && !Fassungen.geschwister(f).length, simple = C.mode === 'simple', dir = zielOrdner(f, C);
  // Beim Ersetzen bekommt die Datei erst einen Zwischennamen und danach den Namen des Originals
  const name = replace ? `${stem(f.path)}.g2p-neu` : Namen.name(f, C);
  const probes = probesOf(C.smart.probes), rules = has('replace_rules'), pct = v => clamp(Number(v) || 0, 0, 99);
  const geo = geoFor(f, C), subs = f.info.subs_list || [], tracks = has('tracks') && !C.audio.first_only ? C.audio.tracks.filter(n => n < f.info.audio.length) : [];
  // Wunschgröße aus einem überwachten Ordner: rechnet wie der Bereich „Wunschgröße“. Mehrere Stücke kann das nicht, dann bleibt es bei der festen Größe
  const [breite, hoehe] = srcDims(f), wunsch = simple && C.groesse && f.segs.length < 2 ? GroesseRegler.fuer(C.groesse).auftrag({ breite, hoehe, hdr: f.info.hdr, ton: f.info.audio.length }) : null;
  const onExists = replace ? 'overwrite' : C.out.on_exists, danach = replace || Fassungen.geschwister(f).length ? '' : Ueberwacht.originalNach(f);
  const job = {
    id: f.id, input: f.path, output: `${dir}\\${name}.${extOf(C)}`,
    segments: isWhole(f) ? [] : f.segs.map(s => ({ start: s.start, end: s.end })), join: C.out.join, mode: C.mode,
    video: { codec: C.video.codec, preset: `p${C.video.preset}`, tune: C.video.uhq ? 'uhq' : 'hq', ten_bit: zehnBit(C), rc: C.video.rc === 'size' && !simple ? 'cq' : C.video.rc, size_mb: C.video.size_mb,
      cq: C.video.cq, bitrate_k: C.video.bitrate * 1000, multipass: C.video.multipass, scale_h: VIRT.scaleOk(C) ? C.video.scale_h : 0,
      fps: C.video.fps, crop: geo.crop, rotate: geo.rotate, flip: geo.flip,
      speed: simple && has('speed') ? clamp(C.video.speed, 0.25, 4) : 1, fade_in: simple && has('fade') ? Math.max(0, C.video.fade_in) : 0, fade_out: simple && has('fade') ? Math.max(0, C.video.fade_out) : 0,
      denoise: simple && has('denoise') ? C.video.denoise : 0, sharpen: simple && has('sharpen') ? C.video.sharpen : 0,
      deinterlace: simple && has('deinterlace') && C.video.deinterlace, tonemap: simple && has('tonemap') && C.video.tonemap && !!f.info.hdr,
      burn_subs: simple && has('burn_subs') && subs.some(s => s.index === C.video.burn_subs) ? C.video.burn_subs : null,
      lookahead: Math.round(clamp(C.video.lookahead, 0, 250)), spatial_aq: C.video.spatial_aq, temporal_aq: C.video.temporal_aq,
      aq_strength: Math.round(clamp(C.video.aq_strength, 1, 15)), gop_s: Math.max(0, C.video.gop_s), extra: C.video.extra.trim(),
      deep_lookahead: C.video.deep_lookahead },
    smart: { adaptive: canAdapt(C) && C.smart.adaptive, turbo: canTurbo(C) && C.smart.turbo, target: C.smart.target, vmaf: C.smart.vmaf, metric: messart(C), ssimu2: clamp(C.smart.ssimu2, 30, 95), cvvdp: clamp(C.smart.cvvdp, 8, 9.95), ruhig: mitRuhe(C) && !!C.smart.ruhig, percent: C.smart.percent, size_mb: C.smart.size_mb, bitrate_k: C.smart.bitrate * 1000,
      probes, workers: Math.round(clamp(C.smart.workers, 1, 12)), min_scene: C.smart.min_scene, max_scene: C.smart.max_scene,
      scene_threshold: C.smart.scene_threshold, refine: Math.round(clamp(C.smart.refine, 0, 5)), tol_low: C.smart.tol_low, tol_high: C.smart.tol_high,
      measure: C.smart.measure, subsample: Math.round(Math.max(0, C.smart.subsample)), keep_work: C.smart.keep_work, report: C.smart.report,
      cq_min: Math.max(0, C.smart.cq_min), cq_max: Math.max(0, C.smart.cq_max),
      rc: C.smart.rc, floor_drop: Math.max(0, Number(C.smart.floor_drop) || 0), pilot: C.smart.pilot,
      short_probe: Math.max(0, Number(C.smart.short_probe) || 0) },
    audio: { mode: C.audio.mode, bitrate_k: C.audio.bitrate_k, tracks, gain_db: has('gain') ? C.audio.gain_db : 0, first_only: C.audio.first_only, mix: C.audio.mix, stereo: C.audio.stereo,
      normalize: C.audio.normalize },
    subs: C.out.subs, metadata: C.out.metadata, tag: S.app.tag, overwrite: onExists === 'overwrite', on_exists: onExists, faststart: C.out.faststart,
    keep_time: C.out.keep_time, only_smaller: C.out.only_smaller && (C.mode === 'smart' || simple), replace,
    min_save_pct: rules ? pct(C.out.min_save) : 0, replace_min_pct: rules && (replace || danach) ? pct(C.out.replace_min) : 0,
    replace_min_vmaf: rules && (replace || danach) && C.mode === 'smart' ? pct(C.out.replace_vmaf) : 0, delete_original: replace && deletes(C), original_nach: danach,
    // Wird doch nicht ersetzt, bekommt das Ergebnis den üblichen Namen
    fallback_output: replace ? `${dir}\\${Namen.name(f, C, undefined, '.g2p')}.${extOf(C)}` : '',
  };
  if (wunsch) wunsch.format = codecFuer(wunsch.format);
  if (wunsch) Object.assign(job, { mode: 'groesse', groesse: wunsch, only_smaller: false, video: { ...job.video, codec: wunsch.format, speed: wunsch.video.speed || 1, crop: wunsch.video.crop || null, rotate: wunsch.video.rotate || 0, flip: wunsch.video.flip || '' } });
  else if (simple && C.groesse) job.video.size_mb = C.groesse.mb * 1e6 / 1048576; // dort zählt ein MB 1.000.000 Bytes
  return job;
}

/** Alle Dateien der Liste, die zusammengefügt werden, in ihrer Reihenfolge. */
const joinList = () => Gruppen.folge().filter(f => !f.off);
function buildJoin(files) {
  const job = buildJob(files[0]), out = job.output;
  return Object.assign(job, { id: 'join', inputs: files.map(f => f.path), segments: [], join: true, only_smaller: false,
    output: S.out.suffix.trim() ? out : out.replace(/(\.[^.]+)$/, '_zusammen$1') });
}

// ───────── Warteschlange abarbeiten ─────────
// Das Fenster reicht dem Programm immer nur EINE Datei. So lässt sich die Liste auch mittendrin ändern:
// einreihen, umsortieren, herausnehmen, "danach anhalten".
/** Uhr, die während einer Pause steht – für Dauer und Restzeit. */
const clock = () => performance.now() - clock.lost - (clock.since ? performance.now() - clock.since : 0);
clock.lost = 0;
clock.since = 0;
function setPaused(on) {
  if (on === state.paused) return;
  state.paused = on;
  if (on) clock.since = performance.now(); else { clock.lost += performance.now() - clock.since; clock.since = 0; }
}
async function togglePause() {
  if (extra.jetzt) return extraPause();
  if (!state.running || !has('pause') || state.stopAll) return;
  Automatik.vonHand(!state.paused);
  await pausiere(!state.paused);
}
/** Warteschlange anhalten oder weitermachen, von Hand oder von selbst (automatik.js). */
async function pausiere(on) {
  try { await invoke(on ? 'pause_queue' : 'resume_queue'); } catch (e) { return toast(e, true); }
  if (state.running) setPaused(on);
  render();
}
function cancelRun() {
  state.stopAll = true;
  $('#btn-start').disabled = true;
  const paused = state.paused;
  return invoke('cancel_queue').then(() => paused && invoke('resume_queue')).catch(e => toast(e, true)); // eine Pause darf den nächsten Lauf nicht festhalten
}
/** Vor endgültigem Löschen fragen. Bei überwachten Ordnern wurde schon beim Einschalten gefragt. */
async function confirmDelete(files) {
  const n = files.filter(f => deletes(cfg(f)) || f.danach === 'loeschen').length;
  if (!n || !S.app.confirm_delete) return true;
  return ask({ title: 'Originale endgültig löschen?', ok: 'Ja, starten', bad: true,
    text: `${n === 1 ? 'Ein Original wird' : `${n} Originale werden`} nach dem Umwandeln gelöscht, sobald das Ergebnis deine Regeln erfüllt. Das lässt sich nicht rückgängig machen, auch nicht über den Papierkorb.` });
}
/** `only` = nur diese Dateien, sonst alles Offene. `quiet` = von selbst gestartet (überwachter Ordner): keine Rückfragen. */
async function start(only = null, quiet = false) {
  if (state.running) return cancelRun();
  if (start.busy || extra.jetzt) return extraLaeuft();
  const join = S.mode === 'join', todo = only || (join ? joinList() : Gruppen.folge().filter(f => !f.off && f.status !== 'done'));
  if (join && todo.length < 2) return toast('Zum Zusammenfügen braucht es mindestens zwei Videos.');
  if (!todo.length) {
    return toast(!state.files.length ? 'Erst Videos einreihen.' : state.files.every(f => f.off) ? 'Alle Dateien sind auf „auslassen“ gestellt.' : 'Alles ist schon fertig.', false,
      state.files.some(f => f.status === 'done' && !f.off) ? { label: 'Alle nochmal', fn: () => { state.files.forEach(f => { if (f.status === 'done') { f.status = 'ready'; f.nochmal = true; } }); start(); } } : null);
  }
  const ohne = join ? '' : todo.map(f => karteFehlt(cfg(f))).find(Boolean);
  if (ohne) return toast(ohne, true, S.mode === 'copy' ? null : { label: 'Nur schneiden', fn: () => { S.mode = 'copy'; settingsChanged(); } });
  start.busy = true;
  try { if (!quiet && !await confirmDelete(join ? [] : todo) || !await enoughSpace(todo, join, quiet)) return; } finally { start.busy = false; }
  if (state.running) return;
  setPaused(false);
  if (only && !quiet && todo.some(f => f.off)) { mark('Ausgelassene machen wieder mit'); todo.forEach(f => { f.off = false; }); }
  todo.forEach(f => { if (!state.files.includes(f)) return; f.status = join ? 'running' : 'queued'; f.prog = f.result = null; f.error = ''; f.auto = false; });
  state.running = true;
  state.hold = state.stopAll = false;
  state.fazit = null;
  const weiter = quiet && !join && state.weiter; // „Wunschgröße“ hatte sich nur dazwischengeschoben: derselbe Durchgang zählt weiter
  state.weiter = null;
  state.run = weiter || { done: 0, ok: 0, bad: 0, in: 0, out: 0, work: 0, t0: clock(), outs: new Set(), join: join ? todo : null, liste: [] };
  Rettung.beginne();
  render();
  await Automatik.tick(); // spricht schon jetzt etwas dagegen (Uhrzeit, Spiel), wartet gleich die erste Datei
  feed();
}
async function feed() {
  const run = state.run;
  if (run.join && !run.sent) {
    run.sent = true;
    try { await invoke('start_queue', { jobs: [buildJoin(run.join)] }); } catch (e) { joinDone({ ok: false, error: String(e) }); finishRun(); }
    return;
  }
  const f = Ansicht.naechste(Gruppen.folge().filter(x => x.status === 'queued' && !x.off));
  if (!f || run.join || state.hold || state.stopAll) return finishRun();
  try {
    await Namen.bereite(f, run);
    if (state.stopAll || state.hold || f.status !== 'queued' || f.off || !state.files.includes(f)) return feed(); // inzwischen herausgenommen oder abgebrochen
    const job = Vorarbeit.auftrag(f, run.outs);
    f.nochmal = false;
    run.outs.add(pathKey(job.output));
    f.job = jobInfo(job, state.files.filter(x => pathKey(x.path) === pathKey(f.path)).indexOf(f));
    await invoke('start_queue', { jobs: [job] });
    liesVoraus(f);
    Vorarbeit.danach(f, job).catch(e => log('', String(e)));
  } catch (e) {
    f.status = 'error';
    f.error = String(e);
    log(f.info.name, f.error);
    run.done++;
    run.bad++;
    run.liste.push({ f, name: f.info.name, fehler: true });
    if (S.app.stop_on_error) state.hold = true;
    render();
    feed();
  }
}
/** Das nächste Video schon lesen, solange dieses encodiert. Kommt doch ein anderes dran, macht das nichts. */
function liesVoraus(f) {
  const n = Ansicht.naechste(Gruppen.folge().filter(x => x !== f && x.status === 'queued' && !x.off));
  if (n && cfg(n).mode === 'smart' && !state.hold && !state.stopAll) invoke('lies_voraus', { path: n.path }).catch(() => {});
}
/** Was der Vergleich später über den Auftrag wissen muss. */
const jobInfo = (job, nr = 0) => ({ segs: job.segments.length ? job.segments : null, join: job.join, mode: job.mode === 'groesse' ? 'simple' : job.mode, speed: job.video.speed, codec: job.video.codec, fassung: nr > 0 || undefined,
  geo: { crop: job.video.crop, rotate: job.video.rotate, flip: job.video.flip } });
let lastBar = -1;
/** Fortschritt und Zustand nach Liste oder Probe zurücksetzen. */
function endRun() {
  state.running = state.hold = state.stopAll = false;
  setPaused(false);
  $('#btn-start').disabled = false;
  lastBar = -1;
  invoke('taskbar', { fraction: -1, error: false });
}
function finishRun() {
  const r = state.run, stopped = state.stopAll, held = state.hold && state.files.some(f => f.status === 'queued' && !f.off), still = held && !stopped && state.hold === 'groesse'; // target-size.run.js macht gleich mit dem Rest weiter
  endRun();
  Vorarbeit.ende();
  Rettung.ende();
  state.files.forEach(f => { if (f.status === 'queued' || f.status === 'running') f.status = 'ready'; });
  if (still) { state.weiter = r; render(); return saveQueue(true); }
  const saved = r.in > r.out && r.out ? ` · ${fmtBytes(r.in)} → ${fmtBytes(r.out)} (${pctChange(r.out, r.in)})` : '';
  const files = n => `${n} ${n === 1 ? 'Datei' : 'Dateien'}`;
  const text = stopped ? `Abgebrochen${r.ok ? ` – ${files(r.ok)} fertig` : ''}.`
    : r.bad ? `${files(r.bad)} mit Fehler${r.ok ? `, ${r.ok} fertig` : ''} – Details stehen bei der Datei und im Protokoll.`
    : `${held ? 'Angehalten' : 'Fertig'} – ${r.join ? `${r.join.length} Dateien zusammengefügt` : files(r.ok)}${saved} · ${fmtDur((clock() - r.t0) / 1000)}`;
  // Bleibt in der Fußleiste stehen, bis es weitergeht. Der Hinweis kommt nur, wenn die gerade nicht zu sehen ist
  state.fazit = { text: text.replace(/ – Details stehen .*$/, '.'), bad: !!r.bad && !stopped, out: r.last };
  if (ansichtJetzt !== 'video' || cmp.open) toast(text, !!r.bad && !stopped);
  render();
  saveQueue(true);
  if (stopped) return;
  if (S.app.sound) Meldungen.ton();
  Meldungen.windows(r.bad ? 'GPU2Pass – mit Fehlern' : 'GPU2Pass ist fertig', text);
  Meldungen.nachListe(r);
  if (held || !(r.ok + r.bad)) return;
  const danach = () => Danach.tu(S.app.when_done);
  if (!GroesseLauf.danach(danach)) danach(); // wartet noch etwas in „Wunschgröße“, schaltet der PC erst danach ab
}
const byId = id => state.files.find(f => f.id === id);
let paintQueued = false;
// Mit Zeitgeber statt requestAnimationFrame: das ruht bei minimiertem Fenster, und dann bliebe der Balken in der Taskleiste stehen
const renderSoon = () => { if (!paintQueued) { paintQueued = true; setTimeout(() => { paintQueued = false; state.files.forEach(f => { if (f.status === 'running') paintRow(f); }); Gruppen.laufend(); renderBar(); }, 50); } };
listen('job-start', id => {
  if (istExtra(id)) return;
  if (state.stopAll) invoke('cancel_queue').catch(() => {}); // „Abbrechen“ kam, bevor der Auftrag angelaufen war
  const f = byId(id), prog = { phase: 'Start', fraction: 0, detail: '' };
  if (id === 'join') state.run?.join?.forEach(x => { x.t0 = clock(); x.prog = prog; });
  if (f) { f.status = 'running'; f.t0 = clock(); f.prog = prog; log(f.info.name, 'gestartet'); }
  if (f && !$('#queue-list').matches(':hover, :focus-within')) rows.get(f.id)?.el.scrollIntoView({ block: 'nearest' }); // lange Liste: mitwandern, solange dort niemand etwas tut
  if (state.probe) state.probe.t0 = clock();
  render();
});
listen('job-progress', p => {
  if (istExtra(p.id)) return;
  if (p.id === 'probe') { if (state.probe) state.probe.prog = p; }
  else if (p.id === 'join') state.run?.join?.forEach(f => { f.prog = p; });
  else { const f = byId(p.id); if (f) f.prog = p; }
  renderSoon();
});
listen('job-log', p => log(istExtra(p.id) ? extra.jetzt.titel : p.id === 'probe' ? 'Probe' : p.id === 'join' ? 'Zusammenfügen' : byId(p.id)?.info.name, p.line));
function joinDone(d) {
  const run = state.run, r = d.result;
  for (const f of run.join) {
    f.status = d.ok ? 'done' : d.cancelled ? 'cancelled' : 'error';
    f.error = d.error || '';
    f.result = d.ok ? { ...r, joined: true } : null;
    f.job = { mode: 'join' };
  }
  if (d.ok) { run.ok++; run.last = r.outputs[0]; remember({ path: run.join[0].path, name: `${run.join.length} Dateien zusammengefügt` }, r, 'join'); } else if (!d.cancelled) run.bad++;
}
listen('job-done', d => {
  if (istExtra(d.id)) return;
  if (d.id === 'probe') { if (state.probe) state.probe.done = d; return; }
  if (d.id === 'join') { joinDone(d); return render(); }
  const f = byId(d.id), r = d.result, run = state.run;
  if (f) {
    f.status = d.ok ? 'done' : d.cancelled ? 'cancelled' : 'error';
    f.result = r;
    f.error = d.error;
    if (d.ok && !r.skipped) remember({ path: f.path, name: f.info.name, codec: f.info.codec, w: r.discarded ? 0 : workOf(f) }, r, f.job?.mode, f.job);
    Ueberwacht.fertig(f, r, d.ok ? '' : d.error, d.cancelled);
    if (run && d.ok && !r.skipped) run.work += workOf(f);
    if (!d.cancelled) Meldungen.datei(f, r, d.ok ? '' : d.error);
    if (d.ok) Meldungen.nachDatei(f, r);
    if (r?.replaced || r?.moved_to) { f.danach = ''; adopt(f, r.moved_to || r.outputs[0]); }
  }
  if (run) {
    run.done++;
    if (d.ok) {
      run.ok++;
      if (!r.discarded) run.last = r.outputs?.[0] || run.last;
      if (counts(r, f?.job?.mode, f?.job)) { run.in += r.in_bytes; run.out += r.out_bytes; }
    } else if (!d.cancelled) { run.bad++; if (S.app.stop_on_error) state.hold = true; }
  }
  // Fertige gleich herausnehmen – außer es gibt dazu etwas zu lesen (verworfen, nicht ersetzt …)
  if (f && d.ok && S.app.auto_clear && !r.skipped && !r.discarded && (!r.note || /^(Original ersetzt – das alte (liegt im Papierkorb|liegt im Sicherungsordner|wurde endgültig gelöscht)|Das Original (liegt jetzt im (Papierkorb|Sicherungsordner)|wurde endgültig gelöscht)|Original verschoben nach .+)\.$/.test(r.note))) {
    const i = state.files.indexOf(f);
    state.files.splice(i, 1);
    if (state.sel === f.id) return nextSel(i);
  }
  render();
});
/** Von mehreren Fassungen einer Datei zählt nur die erste, sonst wäre dieselbe Quelle doppelt gespart. Zählt dieses Ergebnis als „gespart“? Nicht bei Schnitten, Ton, GIF … – dort ist weniger da, nicht besser gepackt. */
const counts = (r, mode, job) => !!r && !job?.fassung && !r.trimmed && (job?.speed || 1) === 1 && !r.skipped && !r.discarded && !r.joined && !['audio', 'gif', 'join', 'copy'].includes(mode);
listen('queue-done', () => { if (extra.jetzt) extraFertig(); else if (state.probe) probeDone(); else if (state.running) feed(); });
listen('proxy-progress', p => { const f = state.files.find(x => x.path === p.path); if (f) { f.proxyFrac = p.fraction; if (cur() === f && f.proxying) proxyBusy(f); } });

// ───────── Probe: kurzes Stück encoden und gleich vergleichen ─────────
async function probeRun() {
  const f = cur();
  if (!f || state.running || start.busy || !canProbe()) return;
  const C = cfg(f), fps = f.info.fps || 30, len = clamp(S.app.probe_s, 2, 120);
  const a = Math.round(clamp(state.cursor, 0, Math.max(0, f.info.duration - len)) * fps) / fps, b = Math.min(f.info.duration, a + len);
  // Gleich sperren: zwischen Knopfdruck und Start darf kein zweiter Auftrag loslaufen
  state.probe = { f, a, len: b - a, out: '', prog: null, done: null, t0: clock() };
  state.running = true;
  render();
  try {
    const dir = await invoke('probe_dir'), job = buildJob(f);
    if (state.stopAll) return probeDone();
    Object.assign(job, { id: 'probe', output: `${dir}\\probe_${Date.now()}.${C.out.container}`, segments: [{ start: a, end: b }], join: true,
      overwrite: true, on_exists: 'overwrite', replace: false, only_smaller: false, keep_time: false });
    Object.assign(job.smart, { report: false, keep_work: false });
    if (job.smart.target === 'size') job.smart.size_mb = Math.max(0.2, job.smart.size_mb * (b - a) / keptLen(f)); // Anteil der Zielgröße
    if (job.video.rc === 'size') job.video.size_mb = Math.max(0.2, job.video.size_mb * (b - a) / keptLen(f));
    Object.assign(job.video, { fade_in: 0, fade_out: 0 });
    Object.assign(state.probe, { out: job.output, info: jobInfo(job) });
    await invoke('start_queue', { jobs: [job] });
  } catch (e) {
    state.probe = null;
    endRun();
    toast(e, true);
    log('Probe', String(e));
    render();
  }
}
function probeDone() {
  const p = state.probe, d = p.done;
  state.probe = null;
  endRun();
  render();
  if (!d?.ok) { if (d && !d.cancelled) { toast(d.error, true); log('Probe', d.error); } return; }
  const r = d.result, rate = r.out_bytes * 8 / p.len / 1e6;
  log('Probe', `${de(p.len)} s ab ${fmtTime(p.a)} → ${fmtBytes(r.out_bytes)} (${de(rate)} Mbit/s)${r.smart ? ` · ${noteText(r.smart, r.smart.vmaf_mean)}` : ''}`);
  openCompare({ a: p.f.path, b: p.out, fpsA: p.f.info.fps || 30, map: t => p.a + t * p.info.speed, speed: p.info.speed, geo: p.info.geo, scenes: r.smart?.scenes, sizeA: 0, sizeB: r.out_bytes,
    title: `Probe · ${p.f.info.name}`, tagB: `Probe · ${de(rate)} Mbit/s${r.smart ? ` · ${noteText(r.smart, r.smart.vmaf_mean)}` : ''}`,
    tagA: p.f.info.bitrate ? `Original · ${de(p.f.info.bitrate / 1e6)} Mbit/s` : 'Original' });
}

// ───────── Vergleich: Original gegen Ergebnis, Bild für Bild ─────────
const cmp = { open: false, a: '', b: '', fpsA: 30, fpsB: 30, dur: 0, t: 0, off: 0, map: t => t, mode: 'split', split: 0.5, z: 1, x: 0, y: 0,
  iw: 0, ih: 0, base: 1, loading: false, again: false, scenes: null, sizeA: 0, sizeB: 0, title: '', tagA: '', tagB: '', playing: false, speed: 1, geo: null };
const cmpView = $('#cmp-view'), cva = $('#cmp-va'), cvb = $('#cmp-vb');
/** MKV rundet Zeiten auf Millisekunden: Aus 60 Bildern/s liest ffprobe bei HEVC dann 62,5 (1000/16). Gemeint ist die Rate der Quelle. */
const echteRate = (fps, quelle) => !fps || Math.abs(fps - 1000 / Math.floor(1000 / quelle)) < 0.01 ? quelle : fps;
async function openCompare(o) {
  cmpStop();
  cmpUnload();
  // stamp: jedes Öffnen lädt die Videos frisch (eine überschriebene Ergebnis-Datei hat denselben Namen)
  Object.assign(cmp, { off: 0, z: 1, x: 0, y: 0, t: 0, scenes: null, sizeA: 0, sizeB: 0, iw: 0, ih: 0, map: t => t, tagA: '', tagB: '', speed: 1, geo: null, sekunden: false }, o,
    { open: true, stamp: Date.now() });
  video.pause();
  $('#cmp-a').removeAttribute('src');
  $('#cmp-b').removeAttribute('src');
  $('#cmp-a').dataset.p = $('#cmp-b').dataset.p = '';
  if ($('#cmp').hidden) cmp.back = byMouse ? null : document.activeElement;
  $('#cmp').hidden = false;
  $('#cmp-busy').hidden = false;
  modal(true);
  if (!byMouse) $('#cmp-play').focus();
  const stamp = cmp.stamp;
  try {
    const i = await invoke('probe', { path: cmp.b });
    if (!cmp.open || cmp.stamp !== stamp) return; // inzwischen geschlossen oder etwas anderes geöffnet
    cmp.dur = i.duration;
    cmp.fpsB = echteRate(i.fps, cmp.fpsA);
    cmp.sizeB ||= i.size;
  } catch (e) { if (cmp.stamp === stamp) { toast(e, true); closeCompare(); } return; }
  cmp.t = clamp(cmp.t, 0, cmp.dur);
  cmpPaint();
  cmpLoad();
  // Der Ton läuft oft ein paar Bilder länger als das Bild – der Vergleich endet am letzten Bild
  const b = cmp.b;
  invoke('video_end', { path: b }).then(end => {
    if (!cmp.open || cmp.b !== b || !(end > 0) || end + 0.5 / cmp.fpsB >= cmp.dur) return;
    cmp.dur = end + 0.5 / cmp.fpsB;
    if (cmp.t > end) cmpSeek(end); else cmpPaint();
  }).catch(() => { /* dann bleibt es bei der Dauer der Datei */ });
}
function closeCompare() { cmpStop(); cmpUnload(); cmp.open = false; $('#cmp').hidden = true; modal(false); if (cmp.back?.isConnected) cmp.back.focus(); cmp.back = null; }
/** Solange der Vergleich offen ist, darf die Tabulatortaste nicht in das Fenster dahinter. */
const modal = on => $$('.top, .ansichten, .grid, .bar').forEach(n => { n.inert = on; });

// Abspielen: zwei <video> laufen gleichzeitig, das Ergebnis gibt den Takt vor, das Original folgt.
// Angehalten wird wieder auf die bildgenauen Einzelbilder umgeschaltet.
/** Zeit im Original passend zur Zeit `t` im Ergebnis (mit Versatz). */
const cmpTimeA = t => Math.max(0, cmp.map(t) + cmp.off / cmp.fpsA);
function cmpUnload() {
  for (const v of [cva, cvb]) { v.pause(); v.removeAttribute('src'); v.dataset.p = ''; v.load(); }
  cmpView.classList.remove('playing');
}
/** Wartet, bis das Video Metadaten hat, und springt dann auf `t`. Schlägt fehl, wenn das Fenster die Datei nicht abspielen kann. */
const cmpSeekVideo = (v, p, t) => new Promise((res, rej) => {
  const off = () => { v.removeEventListener('loadedmetadata', go); v.removeEventListener('seeked', ok); v.removeEventListener('error', bad); };
  const ok = () => { off(); res(); };
  const bad = () => { off(); rej(v.error); };
  const go = () => { v.removeEventListener('loadedmetadata', go); v.currentTime = t; };
  v.addEventListener('seeked', ok);
  v.addEventListener('error', bad);
  if (v.dataset.p !== p) { v.dataset.p = p; v.src = mediaUrl(p, cmp.stamp); }
  if (v.error) return bad();
  if (v.readyState >= 1) go(); else v.addEventListener('loadedmetadata', go);
});
async function cmpPlay() {
  if (cmp.playing) return cmpPause();
  if (!cmp.dur) return;
  if (cmp.t >= cmp.dur - 1 / cmp.fpsB) cmp.t = 0; // am Ende: von vorn
  cmp.playing = true;
  cmpPaint();
  try {
    await Promise.all([cmpSeekVideo(cvb, cmp.b, cmp.t), cmpSeekVideo(cva, cmp.a, cmpTimeA(cmp.t))]);
    if (!cmp.playing) return;
    if (!cmp.iw) cmpDims(cva.videoWidth, cva.videoHeight);
    cva.playbackRate = cmp.speed * Abspiel.tempo();
    cvb.playbackRate = Abspiel.tempo();
    Object.assign(cmpSync, { drift: 0, fix: false, last: performance.now(), shown: 0 });
    cmpLayout();
    cmpView.classList.add('playing');
    await Promise.all([cvb.play(), cva.play()]);
    requestAnimationFrame(cmpTick);
  } catch (e) {
    if (!cmp.playing) return;
    cmpStop();
    cmpView.classList.remove('playing');
    cmpPaint();
    toast('Diese Datei kann das Fenster nicht abspielen – Bild für Bild (← →) geht weiter.', true);
    log('Vergleich', `Abspielen nicht möglich: ${e?.message || e?.code || e}`);
  }
}
// Gleichlauf: geglättete Abweichung, ob gerade nachgeregelt wird, Zeit der letzten Runde und der letzten Anzeige
const cmpSync = { drift: 0, fix: false, last: 0, shown: 0 };
function cmpTick(now) {
  if (!cmp.playing || !cmp.open) return;
  cmp.t = Math.min(cvb.currentTime, cmp.dur);
  // Original nachführen. Beide Videos laufen von selbst gleich schnell – nachgeregelt wird nur, wenn sie wirklich
  // auseinanderliegen: ständiges Drehen am Tempo lässt das Original ruckeln.
  const dt = Math.min(0.1, Math.max(0, (now - cmpSync.last) / 1000));
  cmpSync.last = now;
  if (!cva.seeking) {
    const d = cmpTimeA(cmp.t) - cva.currentTime;
    if (Math.abs(d) > 0.25) { // große Abweichung (z. B. an Schnittstellen): springen
      cva.currentTime = cmpTimeA(cmp.t);
      cmpSync.drift = 0;
      cmpSync.fix = false;
    } else {
      cmpSync.drift += (d - cmpSync.drift) * (1 - Math.exp(-dt / 0.1)); // die Zeit des Ergebnisses kommt in Stufen -> glätten
      if (Math.abs(cmpSync.drift) > 0.012) cmpSync.fix = true;
      else if (Math.abs(cmpSync.drift) < 0.003) cmpSync.fix = false;
    }
    const rate = cmp.speed * cvb.playbackRate * (cmpSync.fix ? (cmpSync.drift > 0 ? 1.02 : 0.98) : 1);
    if (cva.playbackRate !== rate) cva.playbackRate = rate;
  }
  // Anzeige nur ~10-mal je Sekunde: bei jedem Bild neu zu zeichnen kostet auf schnellen Bildschirmen flüssige Wiedergabe
  if (now - cmpSync.shown > 100) { cmpSync.shown = now; cmpPaint(); }
  if (Abspiel.zurueck()) return void requestAnimationFrame(cmpTick);
  if (cvb.ended || cmp.t >= cmp.dur) return cmpPause();
  requestAnimationFrame(cmpTick);
}
/** Anhalten ohne neues Einzelbild zu laden (für Springen/Schließen). */
function cmpStop() {
  if (!cmp.playing) return;
  cmp.playing = false;
  cva.pause();
  cvb.pause();
  if (cvb.readyState) cmp.t = Math.min(cvb.currentTime, cmp.dur);
}
/** Anhalten und das genaue Bild an dieser Stelle zeigen (Videos bleiben sichtbar, bis es geladen ist). */
function cmpPause() { cmpStop(); cmpPaint(); cmpLoad(); }
/** Zeit des gerade gezeigten Bildes in der Ergebnis-Datei (auf ganze Bilder gerundet). */
const cmpFrame = () => Math.min(Math.round(cmp.t * cmp.fpsB), Math.max(0, Math.ceil(cmp.dur * cmp.fpsB) - 1));
function cmpLoad() {
  if (cmp.loading) { cmp.again = true; return; }
  cmp.loading = true;
  const tb = cmpFrame() / cmp.fpsB, ta = Math.max(0, cmp.map(tb) + cmp.off / cmp.fpsA);
  const spin = setTimeout(() => { $('#cmp-busy').hidden = false; }, 200);
  const show = (img, p) => new Promise(res => {
    if (img.dataset.p === p) return res();
    img.onload = img.onerror = res;
    img.dataset.p = p;
    img.src = fileUrl(p);
  });
  Promise.all([invoke('frame', { path: cmp.a, t: ta, fps: cmp.fpsA }), invoke('frame', { path: cmp.b, t: tb, fps: cmp.fpsB })])
    .then(([pa, pb]) => cmp.open && Promise.all([show($('#cmp-a'), pa), show($('#cmp-b'), pb)]))
    .then(() => { if (cmp.open) { cmpDims($('#cmp-a').naturalWidth, $('#cmp-a').naturalHeight); cmpLayout(); } })
    .catch(e => { if (cmp.open) { toast(e, true); log('Vergleich', String(e)); } })
    .finally(() => {
      clearTimeout(spin);
      $('#cmp-busy').hidden = true;
      cmp.loading = false;
      if (!cmp.playing && !cmp.again) cmpView.classList.remove('playing');
      if (cmp.again && cmp.open) { cmp.again = false; cmpLoad(); }
      cmp.again = false;
    });
}
function cmpPaint() {
  const n = cmpFrame(), tb = n / cmp.fpsB;
  $('#cmp-title').textContent = `Vergleich · ${cmp.title}`;
  $('#cmp-play-path').setAttribute('d', cmp.playing ? 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z' : 'M8 5l11 7-11 7z');
  $('#cmp-tc').innerHTML = `<span>${fmtTime(tb)}</span><i>/</i><span>${fmtTime(cmp.dur)}</span>`;
  if (document.activeElement !== $('#cmp-t') || !cmpScrub) $('#cmp-t').value = cmp.dur ? cmp.t / cmp.dur * 1000 : 0;
  $('#cmp-t').style.setProperty('--at', `${cmp.dur ? cmp.t / cmp.dur * 100 : 0}%`);
  $$('#cmp-mode button').forEach(b => { b.classList.toggle('on', b.dataset.v === cmp.mode); b.setAttribute('aria-pressed', b.dataset.v === cmp.mode); });
  cmpView.classList.toggle('side', cmp.mode === 'side');
  cmpView.classList.toggle('diff', cmp.mode === 'diff');
  $('#cmp-off').textContent = (cmp.off > 0 ? '+' : '') + cmp.off;
  $('#cmp-tag-a').textContent = cmp.tagA || `Original${cmp.sizeA ? ` · ${fmtBytes(cmp.sizeA)}` : ''}`;
  $('#cmp-tag-b').textContent = cmp.mode === 'diff' ? 'Unterschied (verstärkt) – schwarz = gleich'
    : cmp.tagB || `Ergebnis · ${fmtBytes(cmp.sizeB)}${cmp.sizeA ? ` (${pctChange(cmp.sizeB, cmp.sizeA)})` : ''}`;
  const k = cmp.scenes ? cmp.scenes.findIndex(s => tb >= s.start_s - 1e-3 && tb < s.start_s + s.dauer_s) : -1;
  $('#cmp-scene').textContent = k >= 0 && cmp.sekunden ? `Bild ${n + 1} · VMAF ${de(cmp.scenes[k].vmaf)}` : k >= 0 ? `Szene ${k + 1}/${cmp.scenes.length} · CQ ${cmp.scenes[k].cq} · ${noteText(cmp.scenes[k], cmp.scenes[k].vmaf)}` : `Bild ${n + 1}`;
}
/** Größe des Originals; gezeigt wird davon nur, was nach Zuschneiden und Drehen übrig bleibt. */
function cmpDims(w, h) {
  const g = cmp.geo, c = g?.crop;
  cmp.aw = w;
  cmp.ah = h;
  cmp.iw = c ? c.w : w;
  cmp.ih = c ? c.h : h;
  if (g && g.rotate % 180) [cmp.iw, cmp.ih] = [cmp.ih, cmp.iw];
}
function cmpLayout() {
  if (!cmp.iw) return;
  const W = cmpView.clientWidth, H = cmpView.clientHeight, w = cmp.mode === 'side' ? W / 2 : W;
  const base = cmp.base = Math.min(w / cmp.iw, H / cmp.ih);
  const mx = Math.max(0, (cmp.iw * base * cmp.z - w) / 2), my = Math.max(0, (cmp.ih * base * cmp.z - H) / 2);
  cmp.x = clamp(cmp.x, -mx, mx);
  cmp.y = clamp(cmp.y, -my, my);
  for (const img of [$('#cmp-a'), $('#cmp-b'), cva, cvb]) {
    img.style.width = `${cmp.iw * base}px`;
    img.style.height = `${cmp.ih * base}px`;
    img.style.transform = `translate(-50%, -50%) translate(${cmp.x}px, ${cmp.y}px) scale(${cmp.z})`;
    img.style.imageRendering = cmp.z * base >= 2 ? 'pixelated' : 'auto';
  }
  const g = cmp.geo, c = g?.crop || { x: 0, y: 0, w: cmp.aw, h: cmp.ah };
  if (g && (g.crop || g.rotate || g.flip)) for (const el of [$('#cmp-a'), cva]) { // Original genauso zuschneiden und drehen wie das Ergebnis
    el.style.width = `${cmp.aw * base}px`;
    el.style.height = `${cmp.ah * base}px`;
    el.style.transform = `translate(-50%, -50%) translate(${cmp.x}px, ${cmp.y}px) scale(${cmp.z}) ${flipCss(g.flip)} rotate(${g.rotate}deg) ` +
      `translate(${-(c.x + c.w / 2 - cmp.aw / 2) * base}px, ${-(c.y + c.h / 2 - cmp.ah / 2) * base}px)`;
    el.style.clipPath = `inset(${c.y / cmp.ah * 100}% ${(1 - (c.x + c.w) / cmp.aw) * 100}% ${(1 - (c.y + c.h) / cmp.ah) * 100}% ${c.x / cmp.aw * 100}%)`;
  } else $('#cmp-a').style.clipPath = cva.style.clipPath = '';
  cmpView.style.setProperty('--split', `${cmp.split * 100}%`);
  $('#cmp-zoom').textContent = `${Math.round(cmp.z * base * 100)} %`;
}
function cmpZoom(z, px = 0, py = 0) {
  z = clamp(z, Math.min(1, 1 / cmp.base), Math.max(1, 8 / cmp.base));
  const k = z / cmp.z;
  cmp.x = px - (px - cmp.x) * k;
  cmp.y = py - (py - cmp.y) * k;
  cmp.z = z;
  cmpLayout();
}
function cmpSeek(t) { cmpStop(); cmp.t = clamp(t, 0, Math.max(0, cmp.dur - 0.5 / cmp.fpsB)); cmpPaint(); cmpLoad(); }
const cmpStep = n => cmpSeek((cmpFrame() + n) / cmp.fpsB);
function cmpMode(m) { cmp.mode = m; cmpPaint(); cmpLayout(); }
let cdrag = null, cmpScrub = false;
const setSplit = ev => { const r = cmpView.getBoundingClientRect(); cmp.split = clamp((ev.clientX - r.left) / r.width, 0, 1); cmpView.style.setProperty('--split', `${cmp.split * 100}%`); };
cmpView.addEventListener('pointerdown', ev => {
  cmpView.setPointerCapture(ev.pointerId);
  const pan = ev.button !== 0 || cmp.mode !== 'split';
  cdrag = { pan, x0: ev.clientX - cmp.x, y0: ev.clientY - cmp.y };
  cmpView.classList.toggle('pan', pan);
  if (!pan) setSplit(ev);
});
cmpView.addEventListener('pointermove', ev => {
  if (!cdrag) return;
  if (!cdrag.pan) return setSplit(ev);
  cmp.x = ev.clientX - cdrag.x0;
  cmp.y = ev.clientY - cdrag.y0;
  cmpLayout();
});
const cmpDrop = () => { cdrag = null; cmpView.classList.remove('pan'); };
cmpView.addEventListener('pointerup', cmpDrop);
cmpView.addEventListener('pointercancel', cmpDrop);
cmpView.addEventListener('wheel', ev => {
  ev.preventDefault();
  const r = cmpView.getBoundingClientRect(), w = cmp.mode === 'side' ? r.width / 2 : r.width;
  let px = ev.clientX - r.left;
  if (px > w) px -= w;
  cmpZoom(cmp.z * (ev.deltaY < 0 ? 1.25 : 0.8), px - w / 2, ev.clientY - r.top - r.height / 2);
}, { passive: false });
$('#cmp-mode').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) cmpMode(b.dataset.v); });
$('#cmp-fit').onclick = () => { cmp.x = cmp.y = 0; cmpZoom(1); };
$('#cmp-100').onclick = () => cmpZoom(1 / cmp.base);
$('#cmp-close').onclick = closeCompare;
cvb.addEventListener('ended', () => { if (cmp.playing && !Abspiel.zurueck()) cmpPause(); }); // falls die Bildschleife im Hintergrund ruht
$('#cmp-play').onclick = ev => { ev.currentTarget.blur(); cmpPlay(); }; // blur: sonst löst die Leertaste doppelt aus
$('#cmp-prev').onclick = () => cmpStep(-1);
$('#cmp-next').onclick = () => cmpStep(1);
$('#cmp-off-dn').onclick = () => { cmp.off--; cmpPaint(); cmpLoad(); };
$('#cmp-off-up').onclick = () => { cmp.off++; cmpPaint(); cmpLoad(); };
$('#cmp-t').addEventListener('input', ev => { cmpScrub = true; cmpSeek(ev.target.value / 1000 * cmp.dur); });
$('#cmp-t').addEventListener('change', ev => { cmpScrub = false; ev.target.blur(); });
$('#cmp-other').onclick = async () => {
  const p = await T.dialog.open({ multiple: false, filters: [{ name: 'Videos', extensions: VIDEO_EXT }] });
  if (p) openCompare({ a: cmp.a, /* ohne Zuschnitt: die andere Datei hat vielleicht keinen */ fpsA: cmp.fpsA, sizeA: cmp.sizeA, b: p, title: `${basename(cmp.a)} ↔ ${basename(p)}`, t: cmp.t, tagB: basename(p) });
};
window.addEventListener('resize', () => { if (cmp.open) cmpLayout(); });

const canCompare = f => f.status === 'done' && f.result && ['smart', 'simple'].includes(f.job?.mode) && !f.result.skipped && !f.result.discarded && !f.result.replaced && f.result.outputs.length > 0;
const canReplace = f => f.status === 'done' && f.result && !f.result.skipped && !f.result.discarded && !f.result.replaced && !f.result.moved_to && f.result.outputs.length === 1;
/** Alles, was der Vergleich über Original und Ergebnis einer Datei wissen muss (auch für bench.js). */
function compareData(f) {
  const r = f.result, segs = f.job?.segs, speed = f.job?.speed || 1, fps = f.info.fps || 30, snap = s => Math.ceil(s * fps - 1e-3) / fps;
  const single = segs && (!f.job.join || segs.length === 1), k = single && segs.length > 1 ? clamp(f.act, 0, r.outputs.length - 1) : 0;
  // Zeit im Ergebnis -> Zeit im Original (bei Schnitten liegt dazwischen, was herausgefallen ist)
  const map = !segs ? t => t * speed : single ? t => snap(segs[k].start) + t * speed : t => {
    t *= speed;
    let acc = 0;
    for (const s of segs) {
      const len = s.end - s.start;
      if (t < acc + len - 1e-6 || s === segs.at(-1)) return snap(s.start) + (t - acc);
      acc += len;
    }
  };
  return { a: f.path, b: r.outputs[k], fpsA: fps, map, speed, geo: f.job?.geo, scenes: single && segs.length > 1 ? null : r.smart?.scenes, sizeA: r.trimmed ? 0 : r.in_bytes,
    sizeB: r.trimmed && r.outputs.length > 1 ? 0 : r.out_bytes, title: f.info.name, t: segs ? 0 : state.cursor / speed };
}
async function compareResult(f) {
  await openCompare(compareData(f));
  cmpPasst().catch(() => { /* dann bleibt es bei der gerechneten Stelle */ });
}
async function passendeZeit(d, tb, ta, fpsB) {
  const B = 320, H = 180, klein = async (pfad, t, fps, geo) => { const q = await cmpSeite(await invoke('frame', { path: pfad, t, fps }), geo), n = new OffscreenCanvas(B, H), g = n.getContext('2d', { willReadFrequently: true }); g.drawImage(q, 0, 0, B, H); return g.getImageData(0, 0, B, H).data; };
  const b = await klein(d.b, tb, fpsB, null), abstand = async t => { const a = await klein(d.a, t, d.fpsA, d.geo); let s = 0; for (let i = 0; i < a.length; i += 4) s += (a[i] - b[i]) ** 2 + (a[i + 1] - b[i + 1]) ** 2 + (a[i + 2] - b[i + 2]) ** 2; return s; };
  let gut = ta, wert = await abstand(ta);
  if (wert < B * H * 3 * 4) return ta; // schon fast gleich
  const mitte = wert;
  for (const k of [-1, 1]) { const t = ta + k / d.fpsA; if (t < 0) continue; const w = await abstand(t).catch(() => Infinity); if (w < wert && w < mitte * 0.6) { gut = t; wert = w; } }
  return gut;
}
/** Beginnt eine der Dateien nicht genau bei null, liegt das Original im Vergleich ein Bild daneben. An drei Stellen nachsehen;
 *  verschoben wird nur, wenn mindestens zwei dasselbe sagen und noch niemand von Hand verschoben hat. */
async function cmpPasst() {
  const { stamp, dur, fpsB, fpsA, map } = cmp, da = () => cmp.open && cmp.stamp === stamp && !cmp.off, n = [];
  if (!(dur > 0)) return;
  for (const teil of [.25, .5, .75]) {
    const tb = Math.floor(dur * teil * fpsB) / fpsB, ta = Math.max(0, map(tb)), passt = await passendeZeit(cmp, tb, ta, fpsB).catch(() => ta);
    if (!da()) return;
    n.push(Math.round((passt - ta) * fpsA));
  }
  const v = n.find(x => x && n.filter(y => y === x).length > 1);
  if (!v) return;
  cmp.map = t => map(t) + v / fpsA;
  if (!cmp.playing) cmpLoad();
}
/** `gefragt` = der Nutzer hat gerade zugestimmt (ki.js). */
async function replaceNow(f, gefragt = false) {
  const permanent = cfg(f).out.delete_original && has('replace_rules');
  if (permanent && !gefragt && S.app.confirm_delete && !await ask({ title: 'Original endgültig löschen?', text: `„${basename(f.path)}“ wird gelöscht und das Ergebnis bekommt seinen Namen. Das lässt sich nicht rückgängig machen.`, ok: 'Ersetzen und löschen', bad: true })) return;
  try {
    const neu = f.result.outputs[0], p = await invoke('replace_original', { orig: f.path, new: neu, permanent });
    Object.assign(f.result, { outputs: [p], replaced: true, deleted: permanent, note: permanent ? 'Original ersetzt – das alte wurde endgültig gelöscht.' : S.app.sichern ? 'Original ersetzt – das alte liegt im Sicherungsordner.' : 'Original ersetzt – das alte liegt im Papierkorb.' });
    log(f.info.name, f.result.note);
    Ueberwacht.ersetzt(neu, p);
    await adopt(f, p);
    toast(f.result.note);
  } catch (e) {
    toast(e, true);
    log(f.info.name, String(e));
    if (!String(e).startsWith('Original ersetzt, aber')) return;
    // Ersetzt ist es trotzdem, nur das alte liegt noch als Sicherung daneben
    const p = `${dirname(f.path)}\\${stem(f.path)}.${f.result.outputs[0].split('.').pop()}`;
    Object.assign(f.result, { outputs: [p], replaced: true, note: String(e) });
    await adopt(f, p);
  }
}

// ───────── Menüs ─────────
function menu(x, y, items, keyboard = false) {
  const m = $('#menu');
  menu.items = items.filter(Boolean).filter((it, i, a) => it !== '-' || i > 0 && i < a.length - 1 && a[i - 1] !== '-');
  menu.back = document.activeElement;
  m.innerHTML = menu.items.map((it, i) => it === '-' ? '<hr>'
    : `<button role="menuitem" data-i="${i}"${it.off ? ' disabled' : ''}${it.danger ? ' class="danger"' : ''}${it.eigen ? ' translate="no"' : ''}>${esc(it.label)}</button>`).join('');
  m.hidden = false;
  m.style.left = `${Math.max(8, Math.min(x, innerWidth - m.offsetWidth - 8))}px`;
  m.style.top = `${Math.max(8, Math.min(y, innerHeight - m.offsetHeight - 8))}px`;
  if (keyboard) m.querySelector('button:not(:disabled)')?.focus();
}
function closeMenu() {
  if ($('#menu').hidden) return;
  const inside = $('#menu').contains(document.activeElement);
  $('#menu').hidden = true;
  if (inside) menu.back?.focus?.();
}
$('#menu').addEventListener('click', ev => {
  const b = ev.target.closest('button');
  if (!b) return;
  closeMenu();
  menu.items[+b.dataset.i].fn();
});
window.addEventListener('pointerdown', ev => { if (!ev.target.closest('#menu')) closeMenu(); }, true);
window.addEventListener('blur', closeMenu);
/** Pfeiltasten, Eingabe und Esc im offenen Menü. */
function menuKey(ev) {
  const list = [...$('#menu').querySelectorAll('button:not(:disabled)')], i = list.indexOf(document.activeElement);
  if (ev.key === 'Escape' || ev.key === 'Tab') closeMenu();
  else if (ev.key === 'ArrowDown') list[(i + 1) % list.length]?.focus();
  else if (ev.key === 'ArrowUp') list[(i <= 0 ? list.length : i) - 1]?.focus();
  else if (ev.key === 'Enter' || ev.key === ' ') { if (i < 0) return; list[i].click(); }
  else return;
  ev.preventDefault();
}
const fileMenu = (f, x, y, keyboard) => menu(x, y, fileItems(f, x, y, keyboard), keyboard);
function fileItems(f, x = 0, y = 0, keyboard = false) {
  const out = f.result?.outputs?.[0], nachbarn = (Gruppen.blaetter().find(b => b.files.includes(f))?.files || []).filter(x => Filter.passt(x)), i = nachbarn.indexOf(f), live = f.status === 'running';
  return [
    { label: 'Nur diese Datei verarbeiten', off: state.running || !state.tools || S.mode === 'join', fn: () => startPicked() },
    '-',
    canCompare(f) && { label: 'Mit dem Original vergleichen', fn: () => compareResult(f) },
    out && f.status === 'done' && { label: 'Ergebnis abspielen', fn: () => invoke('open_file', { path: out }) },
    { label: 'Im Ordner zeigen', fn: () => invoke('reveal', { path: f.status === 'done' && out ? out : f.path }) },
    canReplace(f) && { label: 'Original durch das Ergebnis ersetzen', fn: () => replaceNow(f) },
    '-',
    Umbenennen.datei(f),
    ...Dateien.eintraege([f], x, y, keyboard),
    '-',
    { label: 'Ganz nach oben', off: i === 0, fn: () => movePicked('top') },
    { label: 'Nach oben', off: i === 0, fn: () => movePicked(-1) },
    { label: 'Nach unten', off: i === nachbarn.length - 1, fn: () => movePicked(1) },
    '-',
    { label: f.custom ? 'Eigene Einstellungen verwerfen' : 'Eigene Einstellungen für diese Datei', off: S.mode === 'join', fn: () => { setOwn(f, !f.custom); if (cur() !== f) select(f.id); } },
    ...Fassungen.datei(f),
    ...Ansicht.datei(f),
    ...Meldungen.einzeln(f),
    !isNoGeo(f.geo) && { label: 'Zuschnitt und Drehung auf alle gleich großen', fn: () => geoToAll(f) },
    !live && { label: f.off ? 'Wieder mitmachen lassen' : 'Diesmal auslassen', fn: () => {
      if (f.status === 'running') return;
      mark(f.off ? 'Datei macht wieder mit' : 'Datei ausgelassen');
      f.off = !f.off;
      if (!f.off && working() && f.status === 'ready') f.status = 'queued';
      render();
    } },
    working() && f.status === 'ready' && !f.off && { label: 'Noch in diesem Durchlauf verarbeiten', fn: () => again(f) },
    ['done', 'error', 'cancelled'].includes(f.status) && { label: 'Nochmal verarbeiten', fn: () => again(f) },
    '-',
    { label: 'Aus der Liste nehmen', off: live, danger: true, fn: () => removeFile(f.id) },
  ];
}
const listMenu = (x, y, keyboard) => menu(x, y, listItems(), keyboard);
function listItems() {
  const drop = keep => () => { mark('Liste aufgeräumt'); state.files = state.files.filter(f => f.status === 'running' || keep(f)); if (!cur()) nextSel(0); else render(); toast('Aus der Liste genommen – die Videos selbst bleiben, wo sie sind.', false, { label: 'Rückgängig', fn: undo }); };
  const none = !state.files.length, failed = state.files.filter(f => f.status === 'error');
  return [
    { label: Gruppen.liste().length < state.files.length ? 'Alles Sichtbare auswählen' : 'Alles auswählen', off: none || !Gruppen.liste().length, fn: pickAll },
    { label: 'Auswahl umkehren', off: state.files.length < 2, fn: pickInvert },
    { label: 'Alle auslassen', off: !idle(state.files).some(f => !f.off), fn: () => setOff(state.files, true) },
    { label: 'Alle wieder mitmachen lassen', off: !idle(state.files).some(f => f.off), fn: () => setOff(state.files, false) },
    Potenzial.zumAuslassen(),
    { label: 'Doppelte Videos finden …', off: state.files.length < 2, fn: Doppelt.suche },
    { label: 'Aus der Zwischenablage einfügen (Strg+V)', fn: () => Dateien.fuegeEin(Gruppen.hier().pfad || '') },
    '-',
    ...Gruppen.falten(),
    '-',
    ...Gruppen.sortierungen(),
    '-',
    ...Warteliste.liste(),
    ...Meldungen.liste(),
    '-',
    ...Ansicht.liste(),
    '-',
    { label: 'Originale durch die Ergebnisse ersetzen …', off: !Ersetzen.bereit().length, fn: () => Ersetzen.ausListe() },
    { label: 'Fertige nochmal verarbeiten', off: !state.files.some(f => f.status === 'done'), fn: () => againAll(state.files.filter(f => f.status === 'done')) },
    { label: 'Fehlgeschlagene nochmal', off: !failed.length, fn: () => againAll(state.files.filter(f => f.status === 'error')) },
    { label: 'Fertige herausnehmen', off: !state.files.some(f => f.status === 'done'), fn: drop(f => f.status !== 'done') },
    { label: 'Liste leeren', off: !state.files.length, danger: true, fn: drop(() => false) },
  ];
}

// ───────── Zeichnen ─────────
/** `groesse` = false: die Größe steht schon in der Zeile darüber. */
function doneText(f, groesse = true) {
  const r = f.result;
  if (!r) return 'Fertig';
  if (r.joined) return 'Zusammengefügt';
  if (r.skipped) return 'Übersprungen – gibt es schon';
  if (r.discarded) return 'Verworfen – zu wenig gespart';
  const change = counts(r, f.job?.mode, f.job) ? pctChange(r.out_bytes, r.in_bytes) : '';
  return `${[r.replaced ? 'Ersetzt' : change && groesse ? '' : 'Fertig', change, (groesse || !change) && fmtBytes(r.out_bytes)].filter(Boolean).join(' · ')}${r.smart ? ` · ${noteText(r.smart, r.smart.vmaf_mean)}` : ''}`;
}
function renderQueue() {
  Gruppen.klappeFertige();
  syncPicks();
  paintPicks();
  const box = $('#queue-list'), n = state.files.length, ort = Gruppen.hier(), hier = ort.k ? Gruppen.dateien(ort) : state.files, nh = hier.length;
  const size = hier.reduce((a, f) => a + f.info.size, 0);
  const saved = hier.reduce((a, f) => { const r = f.result; return a + (f.status === 'done' && counts(r, f.job?.mode, f.job) ? r.in_bytes - r.out_bytes : 0); }, 0);
  const sicht = Filter.an() ? hier.filter(f => Filter.passt(f)).length : nh;
  const fuss = !n ? '' : Filter.an() ? `${sicht} von ${nh} gezeigt <button class="btn ghost small" data-filter-weg>Filter aufheben</button>` : `${nh} ${nh === 1 ? 'Datei' : 'Dateien'} · ${fmtBytes(size)}${saved > 0 ? ` · <b>${fmtBytes(saved)} gespart</b>` : ''}${!ort.k && histSum.in - histSum.out > saved && histSum.in - histSum.out > 1048576 ? ` · insgesamt ${fmtBytes(histSum.in - histSum.out)}` : ''}`;
  if (renderQueue.fuss !== fuss) $('#queue-foot').innerHTML = renderQueue.fuss = fuss; // nur bei Änderung, sonst ginge ein Klick auf den Knopf verloren
  Filter.male();
  if (!n) { rows.forEach(r => posterAuge.unobserve(r.el)); rows.clear(); Gruppen.leere(); box.innerHTML = '<p class="q-empty">Hier sammeln sich deine Videos. Neue kannst du auch noch dazulegen, während schon gearbeitet wird.</p>'; return; }
  box.querySelector('.q-empty:not(.filter-leer)')?.remove();
  // Zeilen bleiben bestehen und werden nur bei Änderungen neu befüllt: sonst gingen Klicks verloren, die gerade in ein Neuzeichnen fallen
  const keep = new Set(state.files.map(f => f.id));
  const had = document.activeElement?.closest('.q-item');
  for (const [id, r] of rows) if (!keep.has(id)) { posterAuge.unobserve(r.el); r.el.remove(); rows.delete(id); }
  Gruppen.zeichne(box, zeile); // was Filter und Einklappen verstecken, bleibt in `rows` und kommt schnell wieder
  if (had && document.activeElement !== had) rows.get(state.sel)?.el.focus(); // beim Umsortieren verliert eine Zeile sonst den Fokus
  function zeile(f, vorn) {
    let r = rows.get(f.id);
    if (!r) {
      r = { el: document.createElement('div'), html: '' };
      r.el.dataset.id = f.id;
      r.el.setAttribute('role', 'option');
      rows.set(f.id, r);
      posterAuge.observe(r.el);
    }
    const html = rowHtml(f, vorn), sel = f.id === state.sel;
    if (html !== r.html) { r.el.innerHTML = r.html = html; paintPoster(f); }
    r.el.className = `q-item${sel ? ' sel' : ''}${many() && picks.ids.has(f.id) ? ' picked' : ''}${f.off ? ' off' : ''}${f.schnitt ? ' schnitt' : ''}`;
    r.el.tabIndex = sel ? 0 : -1;
    r.el.setAttribute('aria-selected', picks.ids.has(f.id));
    if (sel) r.el.setAttribute('aria-current', 'true'); else r.el.removeAttribute('aria-current');
    if (f.status === 'running') paintRow(f);
    return r.el;
  }
}
const rows = new Map();
/** `vorn` = so viele Zeichen am Anfang haben die Nachbarn auch; die werden bei wenig Platz zuerst gekürzt. */
function rowHtml(f, vorn = 0) {
  const i = f.info;
  const meta = Ansicht.meta(f);
  let st = 'Bereit', cls = '';
  if (f.status === 'ready' && !isWhole(f)) st = `Bereit · ${f.segs.length > 1 ? f.segs.length + ' Bereiche, ' : ''}${fmtTime(keptLen(f), 0)} behalten`;
  if (f.status === 'queued') st = 'Wartet';
  if (f.status === 'done') { cls = f.result?.skipped || f.result?.discarded ? '' : 'ok'; st = doneText(f, !S.app.liste_spalten.includes('groesse')); }
  if (f.status === 'error') { cls = 'err'; st = `Fehler – ${firstLine(f.error)}`; }
  if (f.status === 'cancelled') st = 'Abgebrochen';
  if (f.off) { st = 'Wird ausgelassen'; cls = ''; }
  const tag = Ansicht.marke(f) + Doppelt.marke(f) + Fassungen.marke(f) + (f.custom && !f.fassung ? '<span class="q-tag" title="Diese Datei hat eigene Einstellungen">eigene Einst.</span>' : '') +
    (isNoGeo(f.geo) ? '' : `<span class="q-tag" title="Zugeschnitten, gedreht oder gespiegelt">${f.geo.crop ? 'Zuschnitt' : f.geo.rotate ? 'gedreht' : 'gespiegelt'}</span>`) + (i.hdr ? '<span class="q-tag">HDR</span>' : '');
  const live = f.status === 'running', name = vorn ? `<span class="q-vorn">${esc(i.name.slice(0, vorn))}</span><span class="q-kern">${esc(i.name.slice(vorn).replace(/\.[^.]+$/, ''))}</span><span class="q-endung">${esc(i.name.slice(vorn).match(/\.[^.]+$/)?.[0] || '')}</span>` : esc(i.name);
  if (Ansicht.jetzt() === 'details') return Ansicht.zeile(f, name, { st, cls, tag, live });
  return `${f.farbe && Ansicht.FARBEN[f.farbe] ? `<i class="q-farbe" data-farbe="${f.farbe}" title="${Ansicht.FARBEN[f.farbe]}"></i>` : ''}<div class="q-bild">${i.duration > 0.1 ? `<span title="Länge">${fmtTime(i.duration, 0)}</span>` : ''}</div><div><div class="q-name" translate="no" title="${esc(f.path)}">${name}</div><div class="q-meta">${meta}</div>` +
    (live ? '<div class="q-state run"></div></div><div class="q-bar"><i></i></div>' : `<div class="q-state ${cls}" title="${esc(st)}">${tag}${st === 'Bereit' && Potenzial.marke(f) || esc(st)}</div></div><button class="q-x" tabindex="-1" title="Aus der Liste nehmen" aria-label="Aus der Liste nehmen">×</button>`);
}
/** Nur Prozent und Balken der laufenden Datei auffrischen. */
function paintRow(f) {
  const el = rows.get(f.id)?.el, st = el?.querySelector('.q-state'), bar = el?.querySelector('.q-bar');
  if (!bar) return;
  const p = f.prog, known = (p?.fraction ?? 0) >= 0, fr = clamp(p?.fraction ?? 0, 0, 1);
  st.textContent = state.paused ? `Pausiert${known ? ` bei ${Math.round(fr * 100)} %` : ''}` : [known && `${Math.round(fr * 100)} %`, p?.phase].filter(Boolean).join(' · ');
  bar.classList.toggle('open', !known);
  bar.firstElementChild.style.width = known ? `${fr * 100}%` : '';
}
/** Beschriftung in zwei Längen; welche zu sehen ist, entscheidet style.css nach dem Platz. */
const wort = (lang, kurz) => `<span class="lang">${lang}</span><span class="kurz">${kurz}</span>`;
function renderResult() {
  const f = cur(), box = $('#result');
  box.hidden = !f || !(f.status === 'done' && f.result || f.status === 'error');
  if (box.hidden) return;
  if (f.status === 'error') {
    const [kurz, ...rest] = String(f.error || 'Unbekannter Fehler').trim().split('\n'), mehr = rest.join('\n').trim();
    box.innerHTML = `<div class="res-fehler"><div><strong>Das hat nicht geklappt</strong><p>${esc(kurz)}</p></div><div class="res-btns"><button class="btn small vor" data-act="again">Nochmal versuchen</button>` +
      `<button class="btn small" data-act="log">Protokoll</button><button class="btn small" data-act="copy" title="Dateiname und Fehlermeldung in die Zwischenablage">Fehler kopieren</button></div></div>${mehr ? `<div class="res-err" tabindex="0">${esc(mehr)}</div>` : ''}`;
    return;
  }
  const r = f.result, s = r.smart;
  const fair = counts(r, f.job?.mode, f.job), before = r.trimmed ? (s ? s.video_in_bytes : 0) : fair ? r.in_bytes : 0;
  const after = r.trimmed && s ? s.video_out_bytes : r.out_bytes;
  let html = (r.joined ? '<div class="res-cap">Diese Datei steckt jetzt in einer gemeinsamen Datei mit den anderen Videos der Liste.</div>' : '') + (r.note ? `<div class="res-note">${esc(r.note)}</div>` : '');
  html += `<div class="res-row"><div class="res-big">${before ? `<s>${fmtBytes(before)} →</s> ` : ''}${fmtBytes(r.out_bytes)}` +
    `${before ? `<small${after > before ? ' class="more"' : ''}>${pctChange(after, before)}${r.trimmed ? ' (Bild)' : ''}</small>` : ''}</div>`;
  if (s) html += `<div class="res-kv"><b>${noteZahl(s, s.vmaf_mean)}</b>${verfahren(s)} im Schnitt</div><div class="res-kv"><b>${noteZahl(s, s.vmaf_worst)}</b>schwächste Szene</div>${s.scenes?.some(x => x.geregelt) || /ruhige Stellen/.test(s.measure || '') ? '<div class="res-note">Schnelle Szenen dürfen hier schwächer sein, dort fällt es kaum auf.</div>' : ''}` +
    `<div class="res-kv"><b>${[s.cq_min, s.cq_max].map(v => String(v).replace('.', ',')).join('–')}</b>CQ-Stufen</div>`;
  if (r.seconds) html += `<div class="res-kv"><b>${fmtDur(r.seconds)}</b>gebraucht</div>`;
  if (canCompare(f)) html += `<button class="res-bild" id="res-bild" data-act="compare" title="Links vorher, rechts nachher. Klick öffnet den Vergleich." aria-label="Vergleichen" hidden></button>`;
  html += `<div class="spacer"></div><div class="res-btns">` +
    (canCompare(f) ? `<button class="btn small vor" data-act="compare" title="Original und Ergebnis mit Schieberegler nebeneinander (V)">Vergleichen</button>` : '') +
    (r.outputs.length ? `<button class="btn small" data-act="reveal" title="Im Ordner zeigen">${wort('Im Ordner zeigen', 'Ordner')}</button><button class="btn small" data-act="open">Abspielen</button>${fertige([f]).length ? '<button class="btn small nur-breit" data-act="kopieren" title="Die fertige Datei in die Zwischenablage, zum Einfügen in Discord oder einen Ordner (Strg+C)">Kopieren</button><button class="btn small ziehen" data-act="ziehen" title="Mit der Maus festhalten und in einen Ordner oder nach Discord ziehen" aria-label="Datei herausziehen"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01" fill="none"/></svg></button>' : ''}` : '') +
    (r.replaced || r.joined ? '' : `<button class="btn small" data-act="again" title="Mit den jetzigen Einstellungen noch einmal verarbeiten. Das vorige Ergebnis bleibt, wenn „Überschreiben“ nicht an ist.">Nochmal</button>`) +
    (canReplace(f) ? `<button class="btn small" data-act="replace" title="${cfg(f).out.delete_original && has('replace_rules') ? 'Original endgültig löschen' : 'Original in den Papierkorb'}, das Ergebnis bekommt seinen Namen">${wort('Original ersetzen', 'Ersetzen')}</button>` : '') + `</div></div>`;
  if (before) html += `<div class="res-mass${after > before ? ' more' : ''}" title="Ganze Breite = vorher, farbig = was davon übrig ist"><i style="width:${clamp(after / before * 100, 0, 100)}%"></i></div>`;
  box.innerHTML = html;
  if (canCompare(f)) Ansicht.vergleichsbild(f);
}
/** Aufwand einer Datei: behaltene Zeit × Bildpunkte je Sekunde. Damit zählt eine lange 4K-Datei mehr als ein kurzer Clip. */
const workOf = f => Math.max(0.1, keptLen(f)) * f.info.width * f.info.height * (f.info.fps || 30) || 1;
const canProbe = () => !!cur() && !!state.tools && !karteFehlt(cfg()) && ['smart', 'simple'].includes(cfg().mode);
/** Nur bei Änderung setzen, sonst liest ein Vorleseprogramm den Titel bei jedem Fortschritt neu vor. */
const titel = (text, art = '') => { const t = $('#bar-title'); if (t.dataset.t !== text) t.textContent = t.dataset.t = text; for (const k of ['gut', 'schlecht']) t.classList.toggle(k, k === art); };
function renderBar() {
  Wach.sync();
  Meldungen.symbol();
  const fazit = state.running || extra.jetzt || !state.files.length && !state.fazit?.out ? null : state.fazit, kaputt = fazit?.bad && state.files.some(f => f.status === 'error');
  $('#btn-fazit').hidden = !(kaputt || fazit?.out);
  $('#btn-fazit').textContent = kaputt ? 'Fehler zeigen' : 'Im Ordner zeigen';
  const reif = state.running || extra.jetzt ? 0 : Ersetzen.bereit().length; // bei einem einzelnen steht der Knopf schon beim Ergebnis
  $('#btn-ersetzen').hidden = reif < 2;
  $('#btn-ersetzen').textContent = `${reif} Originale ersetzen …`;
  $('#bar-sub').classList.remove('schlecht');
  if (extra.jetzt) delete $('#bar-title').dataset.t; // module.js schreibt den Titel selbst
  document.body.classList.toggle('arbeitet', state.running || !!extra.jetzt);
  if (extra.jetzt) {
    extraLeiste();
    return paintLauf({ frac: extra.jetzt.prog?.fraction ?? 0 });
  }
  if (!state.running) paintLauf(null);
  const btn = $('#btn-start'), n = state.files.length, C = cfg(), p = state.probe, run = state.run;
  btn.textContent = state.running ? 'Abbrechen' : S.mode === 'join' ? 'Zusammenfügen' : 'Start';
  btn.classList.toggle('stop', state.running);
  if (!state.running) btn.disabled = !n || !state.tools;
  $('#bar-prog').hidden = !state.running;
  $('#btn-probe').hidden = state.running;
  $('#btn-probe').disabled = !canProbe() || !!extra.jetzt;
  $('#btn-pause').hidden = !state.running || !has('pause');
  $('#btn-pause').textContent = state.paused ? 'Weiter' : 'Pause';
  $('#btn-pause').disabled = state.stopAll;
  $('#btn-hold').hidden = !working();
  $('#btn-hold').textContent = state.hold ? 'Hält danach an ✓' : 'Danach anhalten';
  if (state.running) {
    const f = p ? null : state.files.find(x => x.status === 'running'), prog = p ? p.prog : f?.prog, known = (prog?.fraction ?? 0) >= 0;
    const fr = clamp(prog?.fraction ?? 0, 0, 1), waiting = p ? [] : state.files.filter(x => x.status === 'queued' && !x.off);
    const total = p ? 1 : run.done + (f ? 1 : 0) + waiting.length;
    const rest = waiting.reduce((a, x) => a + workOf(x), 0), now = f ? workOf(f) : 0, all = p || run.join ? 1 : run.work + now + rest;
    const fill = p || run.join ? fr : (run.work + now * fr) / Math.max(1, all);
    $('#bar-fill').style.width = `${fill * 100}%`;
    $('#bar-prog').classList.toggle('open', !known && total === 1);
    if (Math.round(fill * 100) !== lastBar) { lastBar = Math.round(fill * 100); invoke('taskbar', { fraction: fill, error: false }); }
    titel(p ? `Probe · ${de(p.len, 0)} s aus ${p.f.info.name}` : run.join ? `${run.join.length} Dateien werden zusammengefügt`
      : f ? `Datei ${Math.min(run.done + 1, total)} von ${total} · ${f.info.name}` : 'Einen Moment …');
    $('#bar-title').title = $('#bar-title').textContent;
    const t0 = p ? p.t0 : f?.t0, el = t0 !== undefined ? (clock() - t0) / 1000 : 0, left = fr > 0.05 && el > 4 ? el * (1 - fr) / fr : 0;
    // Restzeit der Liste: Tempo über alles bisher Geschaffte
    const speed = !p && run.work + now * fr > 0 ? (run.work + now * fr) / ((clock() - run.t0) / 1000) : 0;
    const all2 = waiting.length && !state.hold && speed && left ? `ganze Liste ${fmtDur(left + rest / speed)}` : '', eta = state.stopAll ? 'wird abgebrochen …' : state.paused ? Automatik.text || 'pausiert' : '';
    $('#bar-sub').textContent = [state.paused && Automatik.text ? '' : prog?.phase, prog?.detail, eta].filter(Boolean).join(' · ');
    paintLauf({ f: p ? p.f : f || run.join?.[0], frac: prog?.fraction ?? 0, el, left: state.stopAll ? 0 : left, list: all2, n: Math.min((run?.done ?? 0) + 1, total), total, fill, saved: run ? run.in - run.out : 0 });
    return;
  }
  const codec = { av1: 'AV1', hevc: 'HEVC', h264: 'H.264' }[C.video.codec], encodes = ['smart', 'simple', 'join'].includes(C.mode);
  const num = v => String(v).replace('.', ',');
  const goal = C.mode === 'smart'
    ? { vmaf: { ssimu2: `Qualität SSIMU2 ${num(C.smart.ssimu2)}`, cvvdp: `Qualität CVVDP ${de(C.smart.cvvdp, 2)}` }[messart(C)] || `Qualität VMAF ${num(C.smart.vmaf)}${mitRuhe(C) && C.smart.ruhig ? ', ruhige Stellen schöner' : ''}`, percent: `${C.smart.percent} % der Quelle`, size: `${C.smart.size_mb} MB`, bitrate: `${num(C.smart.bitrate)} Mbit/s` }[C.smart.target]
    : ['simple', 'join'].includes(C.mode) ? { cq: `CQ ${C.video.cq}`, bitrate: `${num(C.video.bitrate)} Mbit/s`, size: `höchstens ${C.video.size_mb} MB` }[C.video.rc] : '';
  const audio = ['audio', 'gif'].includes(C.mode) ? '' : { copy: 'Ton kopieren', aac: `Ton AAC ${C.audio.bitrate_k}k`, opus: `Ton Opus ${C.audio.bitrate_k}k`, none: 'ohne Ton' }[C.audio.mode];
  const open = C.mode === 'join' ? joinList().length : state.files.filter(f => !f.off && f.status !== 'done').length, label = MODES[C.mode][0];
  const ohne = n ? karteFehlt(C) : '';
  titel(!state.tools ? 'ffmpeg fehlt' : fazit ? fazit.text : C.mode === 'join' ? `${open} ${open === 1 ? 'Datei' : 'Dateien'} · ${label}`
    : n ? `${open} von ${n} ${n === 1 ? 'Datei' : 'Dateien'} offen · ${label}` : label, state.tools && fazit ? fazit.bad ? 'schlecht' : 'gut' : '');
  $('#bar-title').title = fazit ? fazit.text : '';
  const dauer = n && !ohne && C.mode !== 'join' && state.tools ? Ansicht.schaetze(state.files.filter(f => !f.off && f.status !== 'done')) : null;
  $('#bar-sub').classList.toggle('schlecht', !!ohne);
  $('#bar-sub').textContent = ohne || [encodes && codec, encodes && zehnBit(C) && '10 Bit', goal, audio, extOf(C).toUpperCase(), replaces(C) && (deletes(C) ? 'ersetzt und löscht das Original' : 'ersetzt das Original'),
    C !== S && 'eigene Einstellungen dieser Datei', dauer > 5 && `dauert etwa ${fmtDur(dauer)}`].filter(Boolean).join(' · ');
}
function render() { paintStart(); syncForm(); renderQueue(); renderCut(); renderResult(); renderBar(); saveQueue(); Vorarbeit.spaeter(); }

// ───────── Bedienung ─────────
const VIDEO_EXT = ['mkv', 'mp4', 'mov', 'webm', 'm4v', 'ts', 'avi', 'flv', 'mts', 'm2ts', 'wmv', 'mpg', 'mpeg', '3gp', 'ogv', 'vob', 'mxf', 'divx', 'xvid', 'asf', 'f4v', '3g2', 'm2v', 'm1v', 'm2p', 'm2t', 'mpe', 'mpv', 'tod', 'evo', 'vro', 'qt', 'mk3d', 'ogm', 'rm', 'rmvb', 'dv', 'amv', 'wtv', 'dvr-ms', 'nut', 'y4m', 'ivf', 'obu', 'mjpg', 'mjpeg', 'h264', '264', 'avc', 'h265', '265', 'hevc', 'bik']; // wie ff::VIDEO_EXT
$('#queue-list').addEventListener('click', ev => {
  const item = ev.target.closest('.q-item');
  if (!item) return;
  if (ev.target.closest('.q-x')) removeFile(item.dataset.id);
  else if (ev.detail === 2 && !ev.ctrlKey && !ev.shiftKey) Dateien.oeffne(byId(item.dataset.id));
  else pickClick(item.dataset.id, ev);
});
$('#queue-list').addEventListener('contextmenu', ev => {
  const f = byId(ev.target.closest('.q-item')?.dataset.id);
  if (!f) return;
  const r = ev.target.getBoundingClientRect(), key = !ev.clientX && !ev.clientY || ev.button !== 2; // Menü-Taste
  if (!picks.ids.has(f.id)) select(f.id);
  const at = key ? [r.left + 20, r.bottom, true] : [ev.clientX, ev.clientY];
  if (many()) pickMenu(...at); else fileMenu(f, ...at);
});
$('#seglist').addEventListener('click', ev => {
  const c = ev.target.closest('.segchip'), f = cur();
  if (c?.dataset.geo) return cropMode(true);
  if (c && f) { f.act = +c.dataset.i; seek(f.segs[f.act].start); renderCut(); }
});
$('#result').addEventListener('click', ev => {
  const act = ev.target.closest('[data-act]')?.dataset.act, f = cur(), out = f?.result?.outputs?.[0];
  if (!act || !f) return;
  if (act === 'compare') compareResult(f);
  else if (act === 'replace') replaceNow(f);
  else if (act === 'kopieren') kopiere([f]);
  else if (act === 'ziehen') toast('Zum Herausziehen die Maustaste gedrückt halten. Mit der Tastatur geht Kopieren (Strg+C).');
  else if (act === 'again') gleichNochmal(f);
  else if (act === 'log') { if ($('#log').hidden) $('#btn-log').click(); }
  else if (act === 'copy') navigator.clipboard.writeText(`${f.info.name}\n${Sprache.t(f.error)}`).then(() => toast('Fehlermeldung kopiert.')).catch(e => toast(e, true));
  else if (out) invoke(act === 'reveal' ? 'reveal' : 'open_file', { path: out });
});
$('#btn-add').onclick = async () => {
  const picked = await T.dialog.open({ multiple: true, filters: [{ name: 'Videos', extensions: VIDEO_EXT }] });
  if (picked) addPaths([].concat(picked));
};
$('#btn-add-dir').onclick = async () => {
  const picked = await T.dialog.open({ directory: true, multiple: true });
  if (picked) addPaths([].concat(picked));
};
$('#btn-more').onclick = ev => { const r = ev.currentTarget.getBoundingClientRect(); listMenu(r.left, r.bottom + 4, !byMouse); };
$('#btn-start').onclick = () => extra.jetzt ? extraAbbrechen() : start();
$('#btn-probe').onclick = probeRun;
$('#btn-fazit').onclick = () => {
  const f = state.fazit?.bad && state.files.find(x => x.status === 'error');
  if (!f) return state.fazit?.out && invoke('reveal', { path: state.fazit.out });
  if (!Filter.passt(f)) Filter.weg();
  select(f.id);
  rows.get(f.id)?.el.scrollIntoView({ block: 'nearest' });
};
$('#btn-hold').onclick = () => { state.hold = !state.hold; renderBar(); };
$('#btn-pause').onclick = togglePause;
function zeigeLog(on) { $('#log').hidden = !on; $('#btn-log').setAttribute('aria-expanded', on); if (on) paintLog(true); }
$('#btn-log').onclick = () => zeigeLog($('#log').hidden);
$('#log-close').onclick = () => zeigeLog(false);
$('#log-copy').onclick = () => navigator.clipboard.writeText(logText()).then(() => toast('Protokoll kopiert.')).catch(e => toast(e, true));
$('#t-play').onclick = togglePlay;
$('#t-back').onclick = () => step(-1);
$('#t-fwd').onclick = () => step(1);
$('#t-start').onclick = () => { const f = cur(); if (f) seek(f.segs[f.act].start); };
$('#t-end').onclick = () => { const f = cur(); if (f) seek(f.segs[f.act].end); };
$('#t-shot').onclick = () => snapshot();
$('#t-speed').onclick = () => {
  speed = (speed + 1) % SPEEDS.length;
  video.defaultPlaybackRate = video.playbackRate = SPEEDS[speed];
  $('#t-speed').textContent = `${String(SPEEDS[speed]).replace('.', ',')}×`;
};
$('#tl-fit').onclick = fitView;
$('#c-in').onclick = () => cutEdge('start');
$('#c-out').onclick = () => cutEdge('end');
$('#c-split').onclick = split;
$('#c-del').onclick = delSeg;
$('#c-reset').onclick = resetSegs;
for (const [id, side] of [['#c-start', 'start'], ['#c-end', 'end']]) {
  $(id).addEventListener('change', ev => {
    const f = cur(), t = parseTime(ev.target.value);
    ev.target.blur();
    if (!f) return;
    if (Number.isNaN(t)) { toast('Bitte eine Zeit wie 1:23,5 oder 83,5 eintippen.', true); return render(); }
    cutEdge(side, t);
    seek(f.segs[f.act][side]);
  });
  $(id).addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.target.value = ''; ev.target.defaultValue = ''; ev.target.blur(); renderCut(); } });
}
$('#viewer').addEventListener('click', ev => { if (!ev.target.closest('.crop') && !crop.on) togglePlay(); });
// Breite geändert (Fenster, Spalten, zurück aus einem anderen Bereich): Lineal und Tonwelle neu
let tlWidth = 0;
new ResizeObserver(() => { if (tl.clientWidth && tl.clientWidth !== tlWidth) { tlWidth = tl.clientWidth; requestAnimationFrame(renderCut); } }).observe(tl);
window.addEventListener('resize', drawTicks);
// Nach einem Mausklick den Fokus wieder freigeben, damit Leertaste, I, O, S … sofort der Vorschau gehören.
// Wer mit der Tastatur bedient, behält den Fokus.
let byMouse = false;
window.addEventListener('pointerdown', () => { byMouse = true; }, true);
window.addEventListener('keydown', () => { byMouse = false; }, true);
for (const type of ['click', 'change']) document.addEventListener(type, ev => {
  const a = document.activeElement;
  if (byMouse && ev.target.closest('body') && a?.matches(type === 'click' ? 'button, summary, input[type=checkbox]' : 'select, input[type=range], input[type=checkbox]') && !a.closest('dialog')) a.blur();
});
window.addEventListener('keydown', ev => {
  if (!$('#menu').hidden) return menuKey(ev);
  if ($('dialog[open]')) return; // dort regelt das der Browser (Esc, Tab, Eingabe)
  const typing = ev.target.closest?.('input, select, textarea'), onButton = ev.target.closest?.('button, summary');
  if (cmp.open) {
    if (ev.ctrlKey && !ev.altKey && ev.key.toLowerCase() === 's') { ev.preventDefault(); return cmpSpeichern(); }
    if (ev.target.closest('input[type=text]') || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    if (onButton && (ev.key === ' ' || ev.key === 'Enter')) return;
    const keys = { Escape: () => document.fullscreenElement ? document.exitFullscreen() : closeCompare(), ArrowLeft: () => cmpStep(ev.shiftKey ? -Math.round(cmp.fpsB) : -1), ArrowRight: () => cmpStep(ev.shiftKey ? Math.round(cmp.fpsB) : 1),
      ' ': cmpPlay, 1: () => cmpMode('split'), 2: () => cmpMode('side'), 3: () => cmpMode('diff'), 0: () => $('#cmp-fit').click() };
    if (keys[ev.key]) { ev.preventDefault(); keys[ev.key](); }
    return;
  }
  if (ev.key === 'Escape' && !$('#log').hidden && ansichtJetzt !== 'video' && !typing) { ev.preventDefault(); return zeigeLog(false); } // in „Verkleinern“ kommt vorher der Zuschnitt dran
  if (ansichtTaste(ev)) return;
  if (ev.key === 'F1') { ev.preventDefault(); return showKeys(); }
  if (ev.key === 'F5') { ev.preventDefault(); if (state.files.length && !ev.repeat) { const h = Gruppen.hier(); Dateien.aktualisiere(h.k ? h : null); } return; }
  if (pickKey(ev)) return;
  const textual = typing && !typing.matches('[type=checkbox], [type=range], select');
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
    const k = ev.key.toLowerCase(), f0 = cur();
    if (textual && k !== 'f') return; // im Textfeld gehört Strg+Z dem Text
    const fn = { z: () => ev.shiftKey ? redo() : undo(), y: redo, f: () => sucheAuf(), o: () => $('#btn-add').click(), h: showHistory,
      v: () => Dateien.fuegeEin(Gruppen.hier().pfad || ''), c: String(getSelection()) ? null : () => Dateien.kopiere(many() ? picked() : f0 ? [f0] : []) }[k];
    if (fn) { ev.preventDefault(); fn(); }
    return;
  }
  if (typing) return;
  if (ev.key === 'Escape') {
    if (crop.on) return cropMode(false);
    if (!$('#log').hidden) zeigeLog(false); else if (Gruppen.gross()) Gruppen.grossUm(false);
    return;
  }
  if (onButton && (ev.key === ' ' || ev.key === 'Enter')) return;
  const f = cur(), row = ev.target.closest?.('.q-item');
  if (ev.altKey) { // Alt + Pfeil: Datei in der Warteschlange verschieben
    if (f && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && Gruppen.liste().includes(f)) { ev.preventDefault(); movePicked(ev.key === 'ArrowUp' ? -1 : 1); if (row) rows.get(f.id)?.el.focus(); }
    return;
  }
  if (ev.target.closest?.('.crop') && cropKey(ev)) return ev.preventDefault();
  const keys = {
    ' ': togglePlay, i: () => cutEdge('start'), o: () => cutEdge('end'), s: split, c: () => cropMode(!crop.on), Delete: delSeg, m: () => $('#t-mute').click(),
    ArrowLeft: () => step(ev.shiftKey ? -(f?.info.fps || 30) : -1), ArrowRight: () => step(ev.shiftKey ? (f?.info.fps || 30) : 1),
    ArrowUp: () => jumpKey(1), ArrowDown: () => jumpKey(-1),
    Home: () => f && seek(f.segs[f.act].start), End: () => f && seek(f.segs[f.act].end),
    v: () => f && canCompare(f) && compareResult(f), p: () => $('#btn-probe').disabled || state.running || probeRun(), '?': showKeys,
  };
  const fn = keys[ev.key.length === 1 ? ev.key.toLowerCase() : ev.key];
  if (fn) { ev.preventDefault(); if (!ev.repeat || /^Arrow/.test(ev.key)) fn(); }
});
/** Beim Ziehen über das Fenster: das Startbild antwortet selbst, sonst legt sich der Hinweis darüber. */
function dropHint(on) { const leer = document.body.classList.contains('leer') && ansichtJetzt === 'video'; $('#empty').classList.toggle('zieht', on && leer); $('#drop').hidden = !on || leer; }
listen('tauri://drag-enter', () => { if (!Ziehen.an && !cmp.open && ansicht().ablegen) dropHint(true); });
listen('tauri://drag-leave', () => dropHint(false));
window.addEventListener('pointermove', () => { if (!$('#drop').hidden) dropHint(false); }); // solange von außen gezogen wird, kommt kein Mausereignis – kommt eins, ist es vorbei
listen('tauri://drag-drop', p => { dropHint(false); if (!Ziehen.an && !cmp.open && p.paths?.length) imBereich(ansicht(), 'ablegen', p.paths, p.position); });
window.addEventListener('contextmenu', ev => { if (!ev.target.closest('input, pre, .res-err')) ev.preventDefault(); });
