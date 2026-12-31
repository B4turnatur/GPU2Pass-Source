// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – all settings of "Target size": encoder, picture, audio, file. Drawn on the right side, used in target-size.js.
// Only what differs from the usual goes to Rust (src/target_size.rs); empty values mean "automatic".
//   SizeControls.html(tab)   fillForm(root)   onInput(ev) → true = something is different   video() / audio() → details for Rust
// Watched folders have a set of their own each: SizeControls.forFolder(values, remember) does the same, only without an open video (watch.js).
'use strict';
const SizeControls = (() => {
  const KEY = 'gpu2pass.groesse.v1';
  const PRESET = { mb: 10, codec: 'h264', seite: 0, fps: 0, reiter: 'fassung',
    enc: { preset: '', tune: '', ten_bit: false, deep_lookahead: false, lookahead: '', aq: '', temporal: true, gop: '', extra: '' },
    ton: { art: '', k: '', spuren: '', gain: 0, norm: false },
    datei: { huelle: 'mp4', ort: 'neben', ordner: '', kopieren: true, angaben: false } };
  /** Belongs to the video, not to the app: starts from scratch with every new video. */
  const PICTURE = { crop: '', lage: 50, rotate: 0, flip: '', speed: 1, denoise: 0, sharpen: 0, deinterlace: false, hdr: false, fade_in: 0, fade_out: 0, name: '' };

  /** One set of controls for the values `W`. `forFolder` = for a folder: no video is open, the folder decides about name and place. */
  function build(W, remember, forFolder = false) {
    let info = null, B = forFolder ? W.bild : { ...PICTURE };

    // ───────── Building blocks ─────────
    const choice = (k, name, small, values, only = '') => `<div class="row" data-nur="${only}"><span>${name}${small ? `<small>${small}</small>` : ''}</span><select data-w="${k}" aria-label="${name}">${values.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></div>`;
    const toggle = (k, name, small, only = '') => `<div class="row" data-nur="${only}"><span>${name}${small ? `<small>${small}</small>` : ''}</span><label class="switch"><input type="checkbox" data-w="${k}" aria-label="${name}"><i></i></label></div>`;
    const slider = (k, name, from, to, step, only = '') => `<div class="row col" data-nur="${only}"><div class="lbl"><span>${name}</span><output data-aus="${k}"></output></div><input type="range" data-w="${k}" min="${from}" max="${to}" step="${step}" aria-label="${name}"></div>`;
    const text = (k, name, small, space) => `<div class="row col"><span>${name}${small ? `<small>${small}</small>` : ''}</span><input type="text" data-w="${k}" placeholder="${space}" spellcheck="false" aria-label="${name}"></div>`;
    const group = (title, ...l) => `<section class="gr-blatt"><h3>${title}</h3>${l.join('')}</section>`;
    const STRENGTH = [[0, 'Aus'], [1, 'Leicht'], [2, 'Mittel'], [3, 'Stark']];
    const TABS = {
      encoder: () => group('Format', `<div class="seg" data-seg-w="codec" role="group" aria-label="Format">${[['h264', 'H.264'], ['hevc', 'HEVC'], ['av1', 'AV1']].map(([v, t]) => `<button type="button" data-v="${v}">${t}</button>`).join('')}</div><p class="hint" data-hinweis="codec"></p>`,
          toggle('enc.ten_bit', '10 Bit', 'glattere Verläufe, etwas kleiner', 'neu')) +
        group('Encoder', choice('enc.preset', 'Gründlichkeit', 'P1 ist am schnellsten, P7 am genauesten', [['', 'Automatik (P4)'], ...['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7'].map(p => [p.toLowerCase(), p])]),
          choice('enc.tune', 'Abstimmung', '', [['', 'Hohe Qualität'], ['uhq', 'Höchste Qualität, langsam']], 'neu'),
          choice('enc.lookahead', 'Vorausschau', 'So viele Bilder sieht der Encoder voraus', [['0', 'Aus'], ['8', '8'], ['16', '16'], ['', 'Automatik (32)'], ['64', '64'], ['128', '128'], ['250', '250']]),
          toggle('enc.deep_lookahead', 'Gründliche Vorausschau', 'rund ein Drittel langsamer', 'neu')) +
        group('Bits verteilen', choice('enc.aq', 'Innerhalb eines Bildes', 'mehr Bits für ruhige Flächen', [['', 'Automatik'], ['0', 'Aus'], ['4', 'Leicht'], ['8', 'Mittel'], ['12', 'Stark'], ['15', 'Am stärksten']]),
          toggle('enc.temporal', 'Zwischen den Bildern', 'mehr Bits für Stellen, die lange stehen bleiben'),
          choice('enc.gop', 'Keyframe alle', 'öfter: genauer spulen, etwas schlechteres Bild', [['1', '1 Sekunde'], ['2', '2 Sekunden'], ['', 'Automatik (5 s)'], ['10', '10 Sekunden'], ['0', 'Encoder entscheidet']])) +
        group('Für Kenner', text('enc.extra', 'Eigene ffmpeg-Angaben', 'hängen hinten an und gelten vor allem anderen', '')),
      bild: () => group('Ausschnitt', choice('b.crop', 'Zuschneiden', '', [['', 'Ganzes Bild'], ['16:9', '16:9'], ['9:16', '9:16 hochkant'], ['1:1', '1:1 quadratisch'], ['4:5', '4:5'], ['4:3', '4:3'], ['21:9', '21:9']]), slider('b.lage', 'Lage', 0, 100, 1, 'crop'),
          choice('b.rotate', 'Drehen', '', [[0, 'Nicht'], [90, '90° nach rechts'], [180, '180°'], [270, '90° nach links']]), choice('b.flip', 'Spiegeln', '', [['', 'Nicht'], ['h', 'Links und rechts'], ['v', 'Oben und unten']])) +
        group('Verbessern', choice('b.denoise', 'Rauschen mindern', 'spart auch Platz', STRENGTH), choice('b.sharpen', 'Nachschärfen', '', STRENGTH), toggle('b.deinterlace', 'Halbbilder zusammensetzen', 'für alte Fernseh- und Kameraaufnahmen'),
          toggle('b.hdr', 'HDR behalten', 'sonst wird das Bild für normale Bildschirme umgerechnet', 'hdr')) +
        group('Zeit', choice('b.speed', 'Tempo', 'der Ton läuft mit', [[.25, '0,25×'], [.5, '0,5×'], [.75, '0,75×'], [1, 'Normal'], [1.25, '1,25×'], [1.5, '1,5×'], [2, '2×'], [4, '4×']]), slider('b.fade_in', 'Einblenden', 0, 5, .1), slider('b.fade_out', 'Ausblenden', 0, 5, .1)),
      ton: () => group('Ton', choice('ton.art', 'Format', '', [['', 'Automatik (AAC)'], ['aac', 'AAC'], ['opus', 'Opus'], ['none', 'Ohne Ton']]),
          choice('ton.k', 'Bitrate', 'weniger lässt mehr Platz fürs Bild', [['', 'Automatik'], ...[48, 64, 96, 128, 160, 192, 256, 320].map(k => [k, `${k} kbit/s`])], 'laut'), choice('ton.spuren', 'Tonspuren', '', [['', 'Alle mischen'], ['erste', 'Nur die erste'], ['alle', 'Einzeln behalten']], 'spuren')) +
        `<div data-nur="laut">${group('Lautstärke', slider('ton.gain', 'Lauter oder leiser', -20, 20, 1), toggle('ton.norm', 'Angleichen', 'überall gleich laut, wie bei Streaming-Diensten'))}</div>`,
      datei: () => forFolder ? group('Ausgabe', choice('datei.huelle', 'Dateityp', '', [['mp4', 'MP4'], ['mkv', 'MKV']]), toggle('datei.angaben', 'Angaben des Originals behalten', 'Titel und Datum, bei Handyvideos auch der Aufnahmeort')) : group('Ausgabe', text('b.name', 'Name', '', 'wie das Original'), choice('datei.huelle', 'Dateityp', '', [['mp4', 'MP4'], ['mkv', 'MKV']]),
          choice('datei.ort', 'Speichern in', '', [['neben', 'Neben dem Original'], ['ordner', 'Eigener Ordner']]), '<div class="row" data-nur="ordner"><span class="gr-pfad" id="gr-ordner" translate="no"></span><button type="button" class="btn small" data-tu="ordner">Ändern …</button></div>') +
        group('Danach', toggle('datei.kopieren', 'In die Zwischenablage', 'dann reicht Strg+V'), toggle('datei.angaben', 'Angaben des Originals behalten', 'Titel und Datum, bei Handyvideos auch der Aufnahmeort')),
    };

    // ───────── Values ─────────
    const locate = k => { const [a, b] = k.split('.'); return b ? [a === 'b' ? B : W[a], b] : [W, a]; };
    const read = k => { const [o, f] = locate(k); return o[f]; };
    function write(k, v) { const [o, f] = locate(k), previous = o[f]; o[f] = typeof previous === 'number' ? +v : typeof previous === 'boolean' ? !!v : String(v); return o[f] !== previous; }
    const OFF = { 'b.lage': v => v === 50 ? 'Mitte' : `${v} %`, 'b.fade_in': v => v ? `${fmtNum(v)} s` : 'Aus', 'b.fade_out': v => v ? `${fmtNum(v)} s` : 'Aus', 'ton.gain': v => v ? `${v > 0 ? '+' : ''}${v} dB` : 'Wie im Original' };
    const FORMAT = { h264: 'Spielt jedes Handy und jeder Browser ab. Von selbst höchstens 1080p.', hevc: 'Besseres Bild bei gleicher Größe. iPhones, Fernseher und neuere PCs können es, manche Browser nicht.', av1: 'Das beste Bild bei gleicher Größe. Ältere Handys und Fernseher spielen es nicht ab.' };
    const can = c => !!state.tools?.encoders.includes(`${c}_nvenc`);
    /** Bring the fields in line with the values and show what has an effect right now. */
    function fillForm(n) {
      const shown = { neu: W.codec !== 'h264', crop: !!B.crop, hdr: (forFolder || !!info?.hdr) && W.codec !== 'h264', laut: W.ton.art !== 'none', spuren: (forFolder || info?.ton > 1) && W.ton.art !== 'none', ordner: W.datei.ort === 'ordner' };
      n.querySelectorAll('[data-nur]').forEach(x => { x.hidden = !!x.dataset.nur && !x.dataset.nur.split(' ').some(k => shown[k]); });
      n.querySelectorAll('[data-w]').forEach(x => {
        const v = read(x.dataset.w);
        if (x.type === 'checkbox') x.checked = v; else if (x !== document.activeElement || x.type !== 'text') x.value = v;
        if (x.type === 'range') x.style.setProperty('--at', `${(v - x.min) / (x.max - x.min) * 100}%`);
      });
      n.querySelectorAll('[data-aus]').forEach(x => { x.textContent = OFF[x.dataset.aus](read(x.dataset.aus)); });
      n.querySelectorAll('[data-seg-w] button').forEach(b => { const on = W.codec === b.dataset.v; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.disabled = !!state.tools && !can(b.dataset.v); if (b.disabled) b.title = 'Das kann deine Grafikkarte nicht.'; });
      const h = n.querySelector('[data-hinweis=codec]'), opus = n.querySelector('[data-w="ton.art"] option[value=opus]'), o = n.querySelector('#gr-ordner');
      if (h) h.textContent = FORMAT[W.codec];
      if (opus) opus.disabled = !state.tools?.encoders.includes('libopus');
      if (o) o.textContent = o.title = W.datei.ordner || 'Noch keiner gewählt';
    }
    /** Input in a field. true = something has changed. */
    function onInput(ev) {
      const x = ev.target.closest?.('[data-w]');
      if (!x) return false;
      const next = write(x.dataset.w, x.type === 'checkbox' ? x.checked : x.value);
      if (next) remember();
      return next;
    }

    // ───────── For Rust ─────────
    /** Largest section with this aspect ratio, `position` moves it from left to right or from top to bottom. */
    function section({ breite: b, hoehe: h }, form, position) {
      const [x, y] = form.split(':').map(Number), r = x / y, w = Math.min(b, Math.round(h * r)) & ~1, hh = Math.min(h, Math.round(b / r)) & ~1;
      return { x: Math.round((b - w) * position / 100) & ~1, y: Math.round((h - hh) * position / 100) & ~1, w, h: hh };
    }
    /** `measure`: only what changes something about the picture. Fades and the like need no new measurement. */
    function video(measure = false) {
      const e = W.enc, v = {}, next = W.codec !== 'h264';
      if (e.preset) v.preset = e.preset;
      if (next && e.tune) v.tune = e.tune;
      if (next && e.ten_bit) v.ten_bit = true;
      if (next && e.deep_lookahead) v.deep_lookahead = true;
      if (e.lookahead !== '') v.lookahead = +e.lookahead;
      if (e.aq !== '') { v.spatial_aq = +e.aq > 0; if (+e.aq) v.aq_strength = +e.aq; }
      if (!e.temporal) v.temporal_aq = false;
      if (e.gop !== '') v.gop_s = +e.gop;
      if (e.extra.trim()) v.extra = e.extra.trim();
      if (B.crop && info) v.crop = section(info, B.crop, B.lage);
      for (const k of ['rotate', 'flip', 'denoise', 'sharpen', 'deinterlace']) if (B[k]) v[k] = B[k];
      if (B.speed !== 1) v.speed = B.speed;
      if (next && B.hdr && info?.hdr) v.tonemap = false;
      if (!measure) for (const k of ['fade_in', 'fade_out']) if (B[k]) v[k] = B[k];
      return v;
    }
    function audio(measure = false) {
      const t = W.ton, o = {};
      if (t.art === 'none') return { mode: 'none' };
      if (t.art === 'opus' && state.tools?.encoders.includes('libopus')) o.mode = 'opus'; else if (t.art) o.mode = 'aac';
      if (t.k !== '') o.bitrate_k = +t.k;
      if (info?.ton > 1 && t.spuren) Object.assign(o, { mix: false }, t.spuren === 'erste' && { tracks: [0] });
      if (measure) { delete o.mode; return o; }
      if (t.gain) o.gain_db = t.gain;
      if (t.norm) o.normalize = true;
      return o;
    }
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    /** The whole job for one particular video, the way Rust expects it (src/target_size.rs). */
    function request(i) {
      const previous = info;
      info = i;
      try { return { mb: W.mb, format: W.codec, seite: W.seite, fps: W.fps, video: video(), ton: audio(), huelle: W.datei.huelle, angaben: W.datei.angaben, tag: S.app.tag }; } finally { info = previous; }
    }
    return { W, remember, fillForm, onInput, video, audio, can, request,
      html: s => TABS[s](), forVideo(i, b = null) { info = i; B = b || { ...PICTURE }; }, get picture() { return B; }, set info(i) { info = i; },
      /** Does the picture look different from the original? Then it cannot be played or measured picture against picture. */
      get altered() { return !!(B.crop || B.rotate || B.flip || B.denoise || B.sharpen || B.deinterlace || B.speed !== 1 || info?.hdr && !(W.codec !== 'h264' && B.hdr)); },
      /** Tabs in which something differs from the usual */
      isOwn(s) { return s === 'fassung' ? !!(W.seite || W.fps) : s === 'encoder' ? W.codec !== 'h264' || !same(W.enc, PRESET.enc) : s === 'bild' ? !same({ ...B, name: '' }, PICTURE) : s === 'ton' ? !same(W.ton, PRESET.ton) : !same(W.datei, PRESET.datei) || !!B.name; },
      reset(s) { if (s === 'fassung') W.seite = W.fps = 0; if (s === 'encoder') { W.codec = 'h264'; W.enc = { ...PRESET.enc }; } if (s === 'bild') { const { name } = B; Object.assign(B, PICTURE, { name }); } if (s === 'ton') W.ton = { ...PRESET.ton }; if (s === 'datei') { W.datei = { ...PRESET.datei }; B.name = ''; } remember(); },
    };
  }

  /** Check saved values, for a folder. */
  const sanitize = g => { const o = merge({ ...PRESET, bild: PICTURE }, isObj(g) ? g : {}); o.mb = clamp(+o.mb || 10, .5, 100000); return o; };
  const W = merge(PRESET, load(KEY));
  W.mb = clamp(+W.mb || 10, .5, 100000);
  // `beforeSave` is set by the list (target-size.list.js): if a single video has its own size, that should not become the default for all
  const R = build(W, () => store(KEY, R.beforeSave ? R.beforeSave() : W));
  return Object.assign(R, { PICTURE, beforeSave: null, sanitize, forFolder: (g, remember = () => {}) => build(g, remember, true) });
})();
