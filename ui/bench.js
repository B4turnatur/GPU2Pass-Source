// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// Test bench: quality series, blind test, graphics card test and quality report. Further parts: bench.view.js, in Rust: src/bench.rs.
// Encoding only happens on the normal way of a job (buildJob → jobs::run_job).
'use strict';
const Bench = (() => {
  const STORAGE = 'gpu2pass.bench.v1', RUNS = 'gpu2pass.cardtest.v1', SERIES = 'gpu2pass.series.v1', CODEC = { av1: 'AV1', hevc: 'HEVC', h264: 'H.264' };
  /** Per method: lowest and highest target, step, and the levels it starts with. */
  const RULER = { cvvdp: [8, 9.95, 0.01, [9.4, 9.55, 9.65, 9.7]], vmaf: [80, 99, 0.5, [90, 93, 95, 97]], ssimu2: [30, 95, 1, [50, 60, 70, 80]] };
  const choice = { formate: ['av1'], metric: 'cvvdp', werte: {}, stelle: 'drei', sek: 6, runden: 10, art: 'bild', teil: 'reihe', ...load(STORAGE) };
  const remember = () => store(STORAGE, choice);

  // ───────── Calculating (no UI, checked in tools/bench_test.mjs) ─────────
  const Calc = {
    /** "90, 93; 95,5" → [90, 93, 95.5], only what lies between `von` and `bis`. A comma can separate or be a decimal one: CVVDP needs two
     *  decimals ("9,55"), the others at most one, so "90,93" are two numbers there. */
    values(text, [from, to, step]) {
      const parts = String(text).match(step < 0.1 ? /\d+(?:[.,]\d{1,3})?/g : /\d+(?:[.,]\d(?!\d))?/g) || [];
      return [...new Set(parts.map(x => Number(x.replace(',', '.'))).filter(v => v >= from && v <= to).map(v => Number((Math.round(v / step) * step).toFixed(2))))].sort((a, b) => a - b);
    },
    /** Size of the whole video from the sample: the picture (bytes) shrinks at the same ratio as in the tested part, the audio is added. */
    size: ({ bild: picture, ton: audio, vorher: before, nachher: after }) => before > 0 && after > 0 && picture > 0 ? picture * after / before + audio : null,
    /** Three parts of about `sek` seconds in total, spread evenly over what stays of the video. */
    spots(segs, seconds, fps, n = 3) {
      const whole = segs.reduce((a, s) => a + s.end - s.start, 0), long = Math.max(2, seconds / n), round = t => Math.round(t * fps) / fps;
      if (whole <= long * n + 1) return segs.map(s => ({ start: s.start, end: s.end }));
      const out = [];
      for (let i = 0; i < n; i++) {
        let t = whole * (2 * i + 1) / (2 * n);
        const s = segs.find(x => { const l = x.end - x.start; if (t < l) return true; t -= l; return false; }) || segs.at(-1);
        const a = round(clamp(s.start + t - long / 2, s.start, Math.max(s.start, s.end - long))), b = Math.min(s.end, a + long), v = out.at(-1);
        if (!v || a >= v.end) out.push({ start: a, end: b });
      }
      return out;
    },
    /** How likely are at least `k` of `n` hits when guessing? */
    chance(k, n) {
      let p = 0;
      for (let i = k, c; i <= n; i++) { c = 1; for (let j = 0; j < i; j++) c = c * (n - j) / (j + 1); p += c; }
      return p / 2 ** n;
    },
    /** 'sicht' = saw the difference, 'andersrum' = saw it but took the result for the original, 'zufall' = not proven. Two-sided, 5%. */
    verdict(k, n) {
      const above = Calc.chance(k, n), below = Calc.chance(n - k, n), p = Math.min(1, 2 * Math.min(above, below));
      let needed = null;
      for (let i = n; i > n / 2 && 2 * Calc.chance(i, n) <= 0.05; i--) needed = i;
      return { art: p > 0.05 ? 'zufall' : k > n / 2 ? 'sicht' : 'andersrum', chance: above, unten: below, noetig: needed };
    },
    /** Random times over the whole length, each in its own section, then shuffled. */
    times(duration, n, random = Math.random) {
      const l = Array.from({ length: n }, (_, i) => duration * (i + 0.05 + 0.9 * random()) / n);
      for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
      return l;
    },
    /** Part of at most `lang` seconds around `t` in which the original runs along without a jump (no cut in between). */
    inOnePiece(map, t, long, lastTime, fps) {
      const same = x => Math.abs(map(x) - map(t) - (x - t)) < 0.02;
      const middle = Math.round(t * fps), n = Math.round(long * fps); // count in whole frames
      let a = middle, b = middle;
      while ((b + 1) / fps <= lastTime && b - a < n && same((b + 1) / fps)) b++;
      while (a > 0 && b - a < n && same((a - 1) / fps)) a--;
      return { von: a / fps, dauer: Math.max(0.3, (b - a) / fps) };
    },
    /** Text for a report on GitHub, always English. Only numbers, name of the card and versions. */
    cardText(l) {
      const have = l.zeilen.filter(z => z.mal > 0), gb = b => (b / 2 ** 30).toFixed(1), all = have.length > 0 && have.every(z => z.turbo);
      const row = z => `- ${CODEC[z.codec]} ${z.hoehe}p60: ${z.fehlt ? 'not supported by this card' : z.fehler ? `failed (${z.fehler})` : z.mal > 0 ? [`${z.mal.toFixed(1)}x real time`, `${z.sekunden.toFixed(1)} s`,
        z.karte?.speicher != null && `video memory in use up to ${gb(z.karte.speicher)} GB`, z.karte?.last != null && `GPU ${Math.round(z.karte.last)}% on average`, z.karte?.encoder != null && `encoder ${Math.round(z.karte.encoder)}%`, !z.turbo && 'without Turbo'].filter(Boolean).join(', ') : 'not run'}`;
      return [`Graphics card and video memory: ${l.karte.name || 'unknown'}${l.karte.speicher_gb ? `, ${l.karte.speicher_gb} GB` : ''}`, `Driver version: ${l.karte.treiber || 'unknown'}`, `GPU2Pass Open version: ${l.karte.version}`,
        `Which formats worked? ${[...new Set(have.map(z => CODEC[z.codec]))].join(', ') || 'Nothing worked'}`, `Did Turbo run? ${all ? 'Yes' : have.some(z => z.turbo) ? 'Partly' : 'No'}`, '',
        'Your result:', 'Built-in card test with generated clips (14 s each, CVVDP 9.55). Real videos give different numbers, and short clips run slower than long ones.', ...l.zeilen.map(row), ''].join('\n');
    },
    /** Bytes of the video track per slice → bitrate around second `t`, averaged over `breit` seconds; null = nothing there. */
    rateAt(d, t, wide) {
      d.summe ||= d.teile.reduce((l, b) => (l.push(l.at(-1) + b), l), [0]);
      const to = x => { const y = Math.min(d.teile.length, Math.max(0, x / d.schritt)), i = Math.min(Math.floor(y), d.teile.length - 1); return d.summe[i] + (d.summe[i + 1] - d.summe[i]) * (y - i); };
      const a = Math.max(0, t - wide / 2), b = Math.min(d.dauer, t + wide / 2);
      return b - a > 1e-6 ? (to(b) - to(a)) * 8 / (b - a) : null;
    },
  };
  /** Bitrate over time and byte counts of a file (src/bench/bitrate.rs). A new request `fuer` the same purpose stops the old one. */
  const bitrate = (path, forWhat) => callModule('bench', 'bitrate', { pfad: path, fuer: forWhat });
  /** Level with the name of its method: "CVVDP 9,55", "VMAF 93". */
  const levelText = (metric, value) => `${METRICS[metric]?.[1] || 'VMAF'} ${metric === 'cvvdp' ? fmtNum(value, 2) : String(value).replace('.', ',')}`;
  const number = v => Language.en ? String(v) : String(v).replace('.', ',');
  const doneFiles = () => state.files.filter(canCompare);

  // ───────── Area ─────────
  const area = Object.assign(document.createElement('main'), { className: 'ansicht', id: 'ansicht-bench', hidden: true });
  $('#ansicht-mediathek').after(area);
  const PARTS = { reihe: 'Qualitätsreihe', blind: 'Blindtest', karte: 'Grafikkarte testen' };
  /** On the left comes the question that a part answers, below it in small print its name. */
  const QUESTIONS = { reihe: 'Welche Qualität reicht mir?', blind: 'Sehe ich den Unterschied?', karte: 'Wie schnell ist meine Grafikkarte?' };
  const signpost = k => `<button data-teil="${k}" title="${PARTS[k]}"><b>${QUESTIONS[k]}</b><span>${PARTS[k]}</span></button>`;
  const head = (part, text) => `<h2>${QUESTIONS[part]}</h2><p class="ps-text">${text}</p>`;
  /** Empty state: says what is missing and leads there. art = video (choose a file) | reihe (make samples first). */
  const empty = (text, kind = 'video') => `<div class="ps-leer"><p>${text}</p><button class="btn" data-leer="${kind}">${kind === 'video' ? 'Video auswählen' : 'Zur Qualitätsreihe'}</button></div>`;
  area.innerHTML = `<div class="ps">
    <nav class="ps-teile" aria-label="Prüfung"><div data-gruppe="proben"><h3>Ausprobieren</h3>${Object.keys(PARTS).map(signpost).join('')}</div><div data-gruppe="genau"><h3>Genauer hinsehen</h3></div></nav>
    <div class="ps-inhalt">
    <section data-ps="reihe">
      ${head('reihe', 'Verkleinert ein kurzes Stück deines Videos in mehreren Qualitätsstufen. Danach siehst du, wie groß das ganze Video damit etwa wird, und kannst die Stufen vergleichen.')}
      <div class="ps-wahl">
        <div class="row"><span>Video</span><select id="ps-datei" aria-label="Video" translate="no"></select><button class="btn small" id="ps-datei-dazu" data-leer="video">Video auswählen</button></div>
        <div class="row"><span>Formate</span><span class="ps-formate">${Object.entries(CODEC).map(([k, n]) => `<label><input type="checkbox" data-format="${k}"> ${n}</label>`).join('')}</span></div>
        <div class="row" title="CVVDP achtet auch auf Farbe und Flackern, SSIMULACRA 2 macht schnelle Spiele viel größer"><span>Qualität messen mit</span><div class="seg tight" id="ps-mess" role="group" aria-label="Qualität messen mit">${Object.keys(RULER).map(k => `<button data-v="${k}">${metricName({ metric: k })}</button>`).join('')}</div></div>
        <div class="row"><span>Qualitätsstufen<small id="ps-werte-text"></small></span><input type="text" id="ps-werte" spellcheck="false" aria-label="Qualitätsstufen"></div>
        <details class="more"><summary>Mehr einstellen</summary><div>
          <div class="row"><span>Stelle<small id="ps-stelle-text"></small></span><div class="seg tight" id="ps-stelle" role="group" aria-label="Stelle"><button data-v="drei">Drei Stellen verteilt</button><button data-v="zeiger">Ab dem Zeiger</button></div></div>
          <div class="row"><span>Länge zusammen</span><span class="unit"><input type="number" id="ps-sek" class="tiny" min="3" max="60" step="1" aria-label="Länge in Sekunden"> s</span></div></div></details>
      </div>
      <div class="ps-los"><button class="btn primary" id="ps-los"></button><span class="hint" id="ps-los-text"></span></div>
      <div id="ps-reihe"></div>
    </section>
    <section data-ps="blind"><div id="ps-blind"></div></section>
    <section data-ps="karte">
      ${head('karte', 'Misst, wie schnell deine Karte Videos verkleinert. Das dauert etwa eine halbe bis eine Minute. Schließe vorher Spiele und Aufnahmen.')}
      <p class="hint" title="Gemessen werden AV1, HEVC und H.264 in 1080p60 und 1440p60 mit dem Turbo.">Das Testvideo ist künstlich. Echte Videos ergeben andere Zahlen, lange laufen meist schneller.</p>
      <div class="ps-los"><button class="btn primary" id="ps-karte-los"></button><span class="hint" id="ps-karte-text"></span></div>
      <div id="ps-karte"></div>
    </section></div></div>`;
  area.addEventListener('click', ev => { const b = ev.target.closest('[data-leer]'); if (b) b.dataset.leer === 'video' ? $('#btn-add').click() : showPart(b.dataset.leer); });
  // Behind the comparison the tab key must not lead here (app.js only blocks its own areas)
  new MutationObserver(() => { area.inert = !$('#cmp').hidden; }).observe($('#cmp'), { attributeFilter: ['hidden'] });
  let pending = false;
  /** Further part (bench.view.js): its own section and what is drawn when it opens. */
  const onShow = {};
  function addPart(id, name, question, paint) {
    PARTS[id] = name;
    QUESTIONS[id] = question;
    onShow[id] = paint;
    const s = document.createElement('section');
    s.dataset.ps = id;
    s.hidden = true;
    area.querySelector('.ps-teile [data-gruppe=genau]').insertAdjacentHTML('beforeend', signpost(id));
    area.querySelector('.ps-inhalt').append(s);
    return s;
  }
  function showPart(part) {
    if (!PARTS[part]) part = 'reihe';
    if (choice.teil !== part && blind.run) endBlind();
    choice.teil = part;
    remember();
    for (const s of area.querySelectorAll('[data-ps]')) s.hidden = s.dataset.ps !== part;
    for (const b of area.querySelectorAll('[data-teil]')) { const on = b.dataset.teil === part; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    ({ reihe: paintSeries, blind: paintBlind, karte: paintCard, ...onShow })[part]();
  }
  const goToKey = part => { if (cmp.open) closeCompare(); showPart(part); showArea('bench'); };
  area.querySelector('.ps-teile').addEventListener('click', ev => { const b = ev.target.closest('[data-teil]'); if (b) showPart(b.dataset.teil); });
  addArea({ id: 'bench', name: 'Prüfstand', icon: 'M4 16a8 8 0 1116 0M12 16l3.5-5M4 20h16', show: () => { pending = true; loadSeries(); showPart(choice.teil); }, leave: () => { pending = false; if (blind.run) endBlind(); }, onKey: ev => blindKey(ev) });

  /** Starts a job of the test bench and reports every step to `neu(fertig)`. true = finished, false = cancelled. */
  async function runTest(title, plan, output, next) {
    const before = (await callModule('bench', 'stand')).nr;
    const fetchNext = async () => { const s = await callModule('bench', 'stand').catch(() => null); if (s && s.nr > before) next(s.fertig); };
    const timer = setInterval(fetchNext, 500);
    try { return !!await startExtra({ art: 'bench', titel: title, ausgabe: output, plan }); } finally { clearInterval(timer); await fetchNext(); }
  }
  const taken = () => state.running || !!extra.current || !!start.busy;

  // ───────── Quality series ─────────
  /** The last series survives a restart: the table always, the samples to compare as long as they exist (three days). */
  function saveSeries() {
    const r = series;
    if (!r?.stufen.some(st => st.erg)) return;
    const { path, name, size, duration, fps, width, height, audio, start, rotation, hdr, codec } = r.info, space = { szenen: 400 };
    store(SERIES, { zeit: r.zeit, path: r.path, info: { path, name, size, duration, fps, width, height, audio, start, rotation, hdr, codec }, segs: r.segs, alles: r.alles, bild: r.bild, ton: r.ton, zuende: r.zuende,
      stufen: r.stufen.map(({ id, codec, metric, wert: value, name, job, erg: res, fehler: error, turbo }) => ({ id, codec, metric, wert: value, name, job, erg: res && slim(res, space), fehler: error, turbo })) });
  }
  function loadSeries() {
    const r = load(SERIES);
    if (series || !r?.info || !Array.isArray(r.stufen) || !Array.isArray(r.segs)) return;
    series = { ...r, f: null, laeuft: false, alt: true };
    for (const st of series.stufen) st.erg?.outputs?.[0] ? invoke('file_exists', { path: st.erg.outputs[0] }).then(have => { st.weg = !have; if (pending && choice.teil === 'reihe') paintSeries(); }).catch(() => {}) : 0;
    invoke('file_exists', { path: r.path }).then(have => { series.originalGone = !have; if (pending && choice.teil === 'reihe') paintSeries(); }).catch(() => {});
  }
  const showable = st => !!st.erg?.smart && !st.weg && !series.originalGone;
  let series = null; // { f, path, info, segs, stufen: [{ id, codec, metric, wert, job, erg, fehler, turbo }], alles, bild, ton (bytes), laeuft, zuende }
  /** Bytes of picture and audio in what stays of the video, the audio as it will be afterwards. First from the header of the file … */
  function bytesOf(f, C) {
    const kept = keptLen(f), sourceRate = f.info.size * kept / (f.info.duration || 1), audio = Math.min(sourceRate * 0.9, f.info.audio.reduce((a, t) => a + (t.bitrate || 0), 0) * kept / 8);
    return { alles: sourceRate, bild: sourceRate - audio, ton: audioAfter(f, C, audio, kept) };
  }
  const audioAfter = (f, C, audio, kept) => ({ copy: audio, none: 0 })[C.audio.mode] ?? C.audio.bitrate_k * 1000 * Math.min(1, f.info.audio.length) * kept / 8;
  /** … then exactly, counted from the packets of the file (MKV often does not state the bitrate of the audio). */
  async function exactBytes(r, f, C) {
    const segs = clone(f.segs), kept = keptLen(f), d = await bitrate(f.path, 'reihe');
    Object.assign(r, { bild: segs.reduce((a, s) => a + (Calc.rateAt(d, (s.start + s.end) / 2, s.end - s.start) || 0) * (s.end - s.start) / 8, 0), ton: audioAfter(f, C, d.ton * kept / (d.dauer || 1), kept) });
    if (pending && choice.teil === 'reihe') paintSeries();
  }
  function piece(f) {
    const fps = f.info.fps || 30, seconds = clamp(choice.sek, 3, 60);
    if (choice.stelle !== 'zeiger') return Calc.spots(f.segs, seconds, fps);
    const a = Math.round(clamp(cur() === f ? state.cursor : 0, 0, Math.max(0, f.info.duration - seconds)) * fps) / fps;
    return [{ start: a, end: Math.min(f.info.duration, a + seconds) }];
  }
  /** What a level changes in the settings. CVVDP and SSIMULACRA 2 only work with Turbo. */
  function tune(C, st) {
    C.mode = 'smart';
    C.video.codec = st.codec;
    Object.assign(C.smart, { target: 'vmaf', metric: st.metric, [st.metric]: st.wert }, st.metric !== 'vmaf' && { turbo: true, adaptive: true });
  }
  /** Why this file cannot be measured like this, otherwise ''. The engine would quietly take VMAF, and the levels would be wrong. */
  function works(f, metric) {
    const C = clone(pickJob(cfg(f)));
    tune(C, { codec: formats()[0] || 'av1', metric, wert: RULER[metric][3][0] });
    return metric === 'ssimu2' && f.info.hdr ? 'SSIMULACRA 2 geht hier nur bei SDR.' : metric === 'cvvdp' && f.info.fps > 245 ? 'CVVDP geht hier nur bis 240 Bilder je Sekunde.'
      : metricOf(C) !== metric ? 'Mit UHQ, eigenen Encoder-Angaben oder fester Regelung geht nur VMAF.' : '';
  }
  /** Job for one level: the current settings of the file, only format and target changed. Output as with a "Probe". */
  function levelJob(f, segs, st, output) {
    const C = clone(pickJob(cfg(f)));
    tune(C, st);
    const job = buildJob({ ...f, custom: C, segs });
    Object.assign(job, { id: 'reihe', output: `${output}.${C.out.container}`, segments: segs, join: true, overwrite: true, on_exists: 'overwrite', replace: false, delete_original: false, original_nach: '', fallback_output: '', only_smaller: false, keep_time: false });
    Object.assign(job.smart, { report: false, keep_work: false });
    // No audio: its pieces are up to 21 ms longer than the picture, so from the second place on, sample and original would be frames apart
    job.audio.mode = 'none';
    job.subs = false;
    return job;
  }
  /** Chosen formats that this card can do. If it can do none of them, the best one it can. */
  const formats = () => { const c = Object.keys(CODEC).filter(k => choice.formate.includes(k)), have = c.filter(codecAvailable); return have.length || !c.length ? have : [codecFor('av1')].filter(codecAvailable); };
  const valuesText = m => choice.werte[m]?.trim() || RULER[m][3].map(number).join('  ');
  const plan = () => { const m = choice.metric, w = Calc.values(valuesText(m), RULER[m]), c = formats(); return c.flatMap(codec => w.map(value => ({ codec, metric: m, wert: value }))); };
  const MAX_JOBS = 12;
  async function startSeries() {
    const f = cur(), levels = plan();
    if (!f || taken() || !levels.length || levels.length > MAX_JOBS || works(f, choice.metric)) return;
    const segs = piece(f), nr = Date.now(), C = cfg(f);
    try {
      const dir = await callModule('bench', 'ordner');
      if (taken()) return;
      levels.forEach((st, k) => { st.id = k; st.name = `${CODEC[st.codec]} · ${levelText(st.metric, st.wert)}`; st.job = levelJob(f, segs, st, `${dir}\\series_${nr}_${k}`); });
      const r = series = { f, zeit: nr, path: f.path, info: f.info, segs, stufen: levels, ...bytesOf(f, C), laeuft: true };
      paintSeries();
      const exact = exactBytes(r, f, clone(pickJob(C))).catch(e => log(f.info.name, `Schätzung ohne genaue Zählung: ${firstLine(e?.message || e)}`));
      const done = await runTest('Qualitätsreihe', { was: 'reihe', jobs: levels.map(({ id, name, job }) => ({ id, name, job })) }, dir, list => {
        for (const e of list) { const st = r.stufen[e.id]; st.erg = e.ergebnis; st.fehler = e.fehler; st.turbo = e.turbo; }
        if (pending && choice.teil === 'reihe') paintSeries();
      });
      await exact;
      r.zuende = done;
      saveSeries();
    } catch (e) { toast(e, true); log('Prüfstand', String(e)); }
    if (series) { series.laeuft = false; saveSeries(); }
    if (pending) showPart(choice.teil);
  }
  const secondOf = r => { const w = r.smart.scenes.map(s => s.vmaf_window); return w.length && w.every(v => v != null) ? Math.min(...w) : null; };
  const approx = (r, st) => st.erg?.smart ? Calc.size({ bild: r.bild, ton: r.ton, vorher: st.erg.smart.video_in_bytes, nachher: st.erg.smart.video_out_bytes }) : null;
  function paintSeries() {
    const f = cur(), levels = plan(), full = taken();
    const d = $('#ps-datei'), files = state.files.map(x => `${x.id}|${x.info.name}`).join('\n');
    if (d.dataset.stand !== files) { d.dataset.stand = files; d.innerHTML = state.files.map(x => `<option value="${x.id}" translate="no">${esc(x.info.name)}</option>`).join(''); } // otherwise the open list would close
    d.value = f?.id ?? '';
    d.title = f?.info.name || '';
    d.hidden = !state.files.length;
    $('#ps-datei-dazu').hidden = !!state.files.length;
    for (const n of area.querySelectorAll('[data-format]')) { n.checked = formats().includes(n.dataset.format); n.disabled = !codecAvailable(n.dataset.format); n.parentElement.title = n.disabled ? 'Das kann diese Grafikkarte nicht.' : ''; }
    const [from, to] = RULER[choice.metric];
    $('#ps-werte-text').textContent = `${number(from)} bis ${number(to)}, mit Leerzeichen trennen. Höher sieht besser aus und wird größer.`;
    for (const b of $('#ps-mess').children) { const on = b.dataset.v === choice.metric; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    const no = f ? works(f, choice.metric) : '';
    for (const [id, v] of [['#ps-werte', valuesText(choice.metric)], ['#ps-sek', choice.sek]]) if (document.activeElement !== $(id)) $(id).value = v;
    for (const b of $('#ps-stelle').children) { const on = b.dataset.v === choice.stelle; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    $('#ps-stelle-text').textContent = choice.stelle === 'zeiger' ? `ab ${fmtTime(state.cursor, 0)}, wo die Vorschau gerade steht` : 'genauer für die Größe, dauert etwas länger';
    const k = $('#ps-los');
    k.textContent = levels.length === 1 ? 'Eine Probe starten' : `${levels.length} Proben starten`;
    k.disabled = !f || !state.tools || full || !!no || !levels.length || levels.length > MAX_JOBS;
    $('#ps-los-text').textContent = !f ? 'Wähle zuerst ein Video aus.' : no ? no : full ? series?.laeuft ? 'Läuft. Abbrechen geht unten in der Leiste.' : 'Gerade läuft etwas anderes.' : !levels.length ? 'Bitte mindestens ein Format und einen Wert wählen.' : levels.length > MAX_JOBS ? `Höchstens ${MAX_JOBS} auf einmal.` : 'Das Original bleibt unverändert.';
    const box = $('#ps-reihe'), r = series;
    if (!r) { box.innerHTML = ''; return; }
    const before = r.alles, g = r.stufen.map(st => approx(r, st)), top = Math.max(before, ...g.map(x => x || 0)), due = r.stufen.findIndex(st => !st.erg && !st.fehler);
    const row = (st, i) => {
      const s = st.erg?.smart, name = `<th scope="row">${esc(st.name)}</th>`;
      if (!s) return `<tr>${name}<td colspan="4" class="ps-leise">${st.fehler ? esc(firstLine(st.fehler)) : r.laeuft ? i === due ? 'läuft …' : 'wartet' : 'nicht gelaufen'}</td><td></td></tr>`;
      const seconds = secondOf(st.erg);
      return `<tr>${name}<td class="ps-gross"><b>${g[i] ? `≈ ${fmtBytes(g[i])}` : '–'}</b><i style="width:${g[i] ? clamp(g[i] / top * 100, 0.5, 100) : 0}%"></i></td><td>${g[i] ? pctChange(g[i], before) : '–'}</td>` +
        `<td>${scoreNumber(s, s.vmaf_mean)}</td><td>${seconds == null ? '–' : scoreNumber(s, seconds)}</td><td class="ps-knoepfe"><button class="btn small" data-zeig="${i}"${showable(st) ? '' : ' disabled title="Die Probe oder das Original gibt es nicht mehr."'}>Vergleichen</button><button class="btn small" data-nimm="${i}">Übernehmen</button></td></tr>`;
    };
    box.innerHTML = `<table class="ps-tab"><caption><b translate="no">${esc(r.info.name)}</b><span>${`${r.segs.length > 1 ? `${r.segs.length} Stellen` : `ab ${fmtTime(r.segs[0].start, 0)}`}, zusammen ${fmtNum(r.segs.reduce((a, s) => a + s.end - s.start, 0), 0)} s`}</span>${r.alt && r.zeit ? `<span>${new Date(r.zeit).toLocaleString(Language.locale, { dateStyle: 'short', timeStyle: 'short' })}</span>` : ''}</caption>
      <thead><tr><th scope="col">Stufe</th><th scope="col">Größe geschätzt</th><th scope="col">Ersparnis</th><th scope="col" title="Gemessen, Mittel über die Probe">${metricName(r.stufen.find(st => st.erg?.smart)?.erg.smart || r.stufen[0])}</th><th scope="col" title="Das schwächste Stück von einer Sekunde. „–“ heißt: In diesem Ablauf wird es nicht gemessen.">schwächste Sekunde</th><th></th></tr></thead>
      <tbody><tr class="ps-leise"><th scope="row">Original</th><td class="ps-gross"><b>${fmtBytes(before)}</b><i style="width:${before / top * 100}%"></i></td><td></td><td></td><td></td><td></td></tr>${r.stufen.map(row).join('')}</tbody></table>
      <p class="hint" title="Sind andere Szenen ruhiger oder unruhiger, weicht das Ergebnis ab. Die Qualität ist an der Probe gemessen.">Die Größe ist fürs ganze Video geschätzt. „Übernehmen“ stellt die Stufe unter „Verkleinern“ ein.</p>
      ${r.stufen.some(showable) ? '<div class="ps-mehr"><button class="btn small" data-blind>Blindtest mit einer Stufe …</button></div>' : ''}`;
  }
  area.querySelector('.ps-wahl').addEventListener('input', ev => {
    const n = ev.target;
    if (n.dataset.format) choice.formate = [...area.querySelectorAll('[data-format]')].filter(x => x.checked).map(x => x.dataset.format);
    else if (n.id === 'ps-werte') choice.werte[choice.metric] = n.value;
    else if (n.id === 'ps-sek' && +n.value >= 3) choice.sek = clamp(Math.round(+n.value), 3, 60);
    remember();
    paintSeries();
  });
  area.querySelector('.ps-wahl').addEventListener('change', ev => { if (ev.target.id === 'ps-sek') ev.target.value = choice.sek; else if (ev.target.id === 'ps-datei') { select(+ev.target.value); paintSeries(); } });
  $('#ps-mess').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) { choice.metric = b.dataset.v; remember(); paintSeries(); } });
  $('#ps-stelle').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) { choice.stelle = b.dataset.v; remember(); paintSeries(); } });
  $('#ps-los').onclick = startSeries;
  $('#ps-reihe').addEventListener('click', ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.dataset.zeig) showLevel(+b.dataset.zeig);
    else if (b.dataset.nimm) applyLevel(+b.dataset.nimm);
    else if ('blind' in b.dataset) { blind.id = `r${series.stufen.findIndex(showable)}`; showPart('blind'); }
  });
  /** What the comparison has to know about a level, on the same way as for a finished result. */
  const levelData = (r, st) => ({ ...compareData({ path: r.path, info: r.info, act: 0, job: jobInfo(st.job), result: st.erg }), title: r.info.name, tagA: 'Original' });
  function showLevel(i, options = {}) {
    const st = series?.stufen[i];
    if (!st || !showable(st)) return;
    const g = approx(series, st);
    openCompare({ ...levelData(series, st), tagB: `${st.name}${g ? ` · etwa ${fmtBytes(g)}` : ''}`, ...options, reihe: i });
  }
  function applyLevel(i) {
    const r = series, st = r?.stufen[i];
    if (!st) return;
    r.f = state.files.includes(r.f) ? r.f : state.files.find(f => pathKey(f.path) === pathKey(r.path));
    if (!r.f) return toast('Die Datei ist nicht mehr in der Liste.', true);
    if (cur() !== r.f) select(r.f.id);
    const C = cfg(r.f);
    tune(C, st);
    settingsChanged(`smart.${st.metric}`);
    if (cmp.open) closeCompare();
    showArea('video');
    toast(`Übernommen: ${st.name}${C === S ? '' : ' – nur für diese Datei'}.`);
  }

  // Switching levels in the open comparison: place, zoom and view stay
  const picker = Object.assign(document.createElement('span'), { className: 'ps-stufen', hidden: true });
  picker.innerHTML = '<select id="ps-stufe" aria-label="Stufe" title="Andere Stufe an derselben Stelle zeigen (↑ ↓)"></select><button class="btn small" id="ps-nimm">Übernehmen</button>';
  $('#cmp-mode').after(picker);
  openCompare = (old => o => {
    cmp.reihe = o.reihe ?? null;
    picker.hidden = cmp.reihe === null;
    if (cmp.reihe !== null) $('#ps-stufe').innerHTML = series.stufen.map((st, i) => showable(st) ? `<option value="${i}"${i === cmp.reihe ? ' selected' : ''}>${esc(st.name)}</option>` : '').join('');
    const have = old(o);
    if (cmp.reihe !== null) $('#cmp-ton [data-v=a]').click(); // samples have no sound
    return have;
  })(openCompare);
  const switchTo = i => showLevel(i, { t: cmp.t, z: cmp.z, x: cmp.x, y: cmp.y });
  $('#ps-stufe').addEventListener('change', ev => { switchTo(+ev.target.value); ev.target.blur(); });
  $('#ps-nimm').onclick = () => applyLevel(cmp.reihe);
  window.addEventListener('keydown', ev => {
    if (!cmp.open || cmp.reihe === null || ev.ctrlKey || ev.altKey || !['ArrowUp', 'ArrowDown'].includes(ev.key) || ev.target.closest('input, select')) return;
    ev.preventDefault();
    const have = series.stufen.map((st, i) => showable(st) ? i : -1).filter(i => i >= 0), n = have[have.indexOf(cmp.reihe) + (ev.key === 'ArrowDown' ? 1 : -1)];
    if (n !== undefined) switchTo(n);
  });

  // ───────── Blind test ─────────
  const blind = { id: '', run: null };
  /** Everything that can be tested right now: finished results of the list and the levels of the last series. */
  const pairs = () => [...doneFiles().map(f => ({ id: `f${f.id}`, text: f.info.name, daten: () => compareData(f) })),
    ...(series?.stufen || []).map((st, i) => showable(st) && { id: `r${i}`, text: `${Language.t('Probe', 'bench')}: ${Language.t(st.name)} · ${series.info.name}`, daten: () => levelData(series, st) }).filter(Boolean)];
  function paintBlind() {
    const box = $('#ps-blind'), l = blind.run;
    if (l) return l.urteil ? paintVerdict() : paintRound();
    const p = pairs();
    if (!p.some(x => x.id === blind.id)) blind.id = p[0]?.id || '';
    box.innerHTML = `${head('blind', 'In jeder Runde siehst du dieselbe Stelle zweimal: als Original und verkleinert, zufällig vertauscht. Du sagst, welches das Original ist.')}
      ${p.length ? `<div class="ps-wahl"><div class="row"><span>Video</span><select id="ps-paar" aria-label="Video">${p.map(x => `<option value="${x.id}" translate="no"${x.id === blind.id ? ' selected' : ''}>${esc(x.text)}</option>`).join('')}</select></div>
      <div class="row"><span>Zeigen</span><div class="seg tight" role="group" aria-label="Zeigen">${[['bild', 'Standbilder'], ['video', 'Laufendes Video']].map(([k, n]) => `<button data-art="${k}"${k === choice.art ? ' class="on"' : ''} aria-pressed="${k === choice.art}">${n}</button>`).join('')}</div></div>
      <div class="row"><span>Runden<small>mit mehr Runden wird das Urteil sicherer</small></span><div class="seg tight" id="ps-runden" role="group" aria-label="Runden">${[5, 10, 20].map(n => `<button data-n="${n}"${n === choice.runden ? ' class="on"' : ''} aria-pressed="${n === choice.runden}">${n}</button>`).join('')}</div></div></div>
      <div class="ps-los"><button class="btn primary" id="ps-blind-los">Blindtest starten</button><span class="hint">${choice.art === 'video' ? 'Drei Sekunden je Runde, in Schleife und ohne Ton.' : 'Geprüft werden Standbilder, keine Bewegung.'}</span></div>`
        : empty('Dafür brauchst du ein fertig verkleinertes Video oder ein paar Proben aus der Qualitätsreihe.', 'reihe')}`;
  }
  $('#ps-blind').addEventListener('change', ev => { if (ev.target.id === 'ps-paar') blind.id = ev.target.value; });
  $('#ps-blind').addEventListener('click', ev => {
    const b = ev.target.closest('button'), l = blind.run;
    if (!b) return;
    if (b.dataset.art) { choice.art = b.dataset.art; remember(); paintBlind(); }
    else if (b.dataset.n) { choice.runden = +b.dataset.n; remember(); paintBlind(); }
    else if (b.id === 'ps-blind-los') startBlind();
    else if (b.dataset.bild) showPicture(+b.dataset.bild);
    else if (b.id === 'ps-ist') decide();
    else if (b.id === 'ps-halt') endBlind();
    else if (b.dataset.runde && l) openCompare({ ...l.daten, t: l.runden[b.dataset.runde].t });
  });
  /** Fetches the pictures of a round. `original` = which one (0 or 1) is the original. */
  async function getRound(l, i) {
    const d = l.daten, tb = Math.round(l.zeiten[i] * l.fpsB) / l.fpsB, ta = await matchingTime(d, tb, Math.max(0, d.map(tb)), l.fpsB);
    if (l.video) return getClips(l, tb, ta);
    const [pa, pb] = await Promise.all([invoke('frame', { path: d.a, t: ta, fps: d.fpsA }), invoke('frame', { path: d.b, t: tb, fps: l.fpsB })]);
    const [a, b] = await Promise.all([cmpSide(pa, d.geo), cmpSide(pb, null)]), original = crypto.getRandomValues(new Uint8Array(1))[0] & 1;
    return { t: tb, original, bilder: original ? [b, a] : [a, b] };
  }
  const CLIP = 3;
  /** Round with moving video: two silent clips that loop together. */
  async function getClips(l, tb, ta) {
    const d = l.daten, s = Calc.inOnePiece(d.map, tb, CLIP, l.laenge, l.fpsB), shiftS = ta - d.map(tb);
    tb = s.von;
    const c = await callModule('bench', 'stuecke', { a: d.a, b: d.b, ta: Math.max(0, d.map(tb) + shiftS), tb, dauer: s.dauer, lage: isNoGeo(d.geo) ? null : d.geo });
    const load = p => new Promise((ok, no) => { const v = Object.assign(document.createElement('video'), { muted: true, preload: 'auto', src: mediaUrl(p) }); v.oncanplaythrough = () => { v.oncanplaythrough = null; ok(v); }; v.onerror = () => no(new Error('Das Fenster kann die Clips nicht abspielen.')); });
    const [a, b] = await Promise.all([load(c.a), load(c.b)]), original = crypto.getRandomValues(new Uint8Array(1))[0] & 1, pictures = original ? [b, a] : [a, b];
    // Both always start over together, otherwise an offset would give away which is which
    const restart = () => { for (const v of pictures) { v.currentTime = 0; v.play().catch(() => {}); } };
    a.onended = b.onended = restart;
    return { t: tb, original, bilder: pictures, video: true, start: restart, halt: () => pictures.forEach(v => { v.onended = null; v.pause(); v.removeAttribute('src'); v.load(); }) };
  }
  function runPicture() {
    const l = blind.run;
    if (!l?.jetzt?.video || l.urteil || !pending) return;
    paintStage();
    requestAnimationFrame(runPicture);
  }
  /** Lets go of the clips of a round. */
  const letGo = r => { if (r?.video) r.halt(); };
  async function startBlind() {
    const p = pairs().find(x => x.id === blind.id);
    if (!p) return paintBlind();
    const l = blind.run = { daten: p.daten(), video: choice.art === 'video', runden: [], jetzt: null, wartet: true, bild: 0, z: 1, x: 0, y: 0 };
    paintRound();
    try {
      if (l.video && (l.daten.speed || 1) !== 1) throw new Error('Bei geändertem Tempo geht nur der Test mit Standbildern.');
      const i = await invoke('probe', { path: l.daten.b }), lastTime = await invoke('video_end', { path: l.daten.b }).catch(() => 0);
      l.fpsB = trueRate(i.fps, l.daten.fpsA);
      const to = lastTime > 0 ? lastTime : Math.max(0, i.duration - 0.2);
      l.laenge = to;
      l.zeiten = Calc.times(l.video ? Math.max(0.05, to - CLIP) : to, choice.runden, () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32);
      l.naechste = getRound(l, 0);
      await nextRound();
    } catch (e) { if (blind.run === l) { blind.run = null; toast(e?.message || e, true); log('Prüfstand', String(e?.message || e)); paintBlind(); } }
  }
  async function nextRound() {
    const l = blind.run, i = l.runden.length;
    l.wartet = true;
    paintRound();
    const r = await l.naechste;
    if (blind.run !== l) return letGo(r);
    l.jetzt = r;
    if (r.video) { r.start(); requestAnimationFrame(runPicture); }
    l.wartet = false;
    l.bild = 0;
    if (i + 1 < l.zeiten.length) { l.naechste = getRound(l, i + 1); l.naechste.catch(() => {}); }
    paintRound();
  }
  function paintRound() {
    const box = $('#ps-blind'), l = blind.run;
    if (!box.querySelector('.ps-buehne')) {
      box.innerHTML = `<div class="ps-runde"><b id="ps-stand"></b><span class="hint">1 und 2 zeigen die Bilder, Leertaste wechselt, Mausrad zoomt, Ziehen verschiebt.</span><button class="btn small" id="ps-halt">Beenden</button></div>
        <div class="ps-buehne"><canvas aria-label="Bild der laufenden Runde" role="img"></canvas><span class="ps-nr" id="ps-nr"></span></div>
        <div class="ps-antwort"><div class="seg" role="group" aria-label="Bild"><button data-bild="0">Bild 1</button><button data-bild="1">Bild 2</button></div><button class="btn primary" id="ps-ist"></button><span class="hint">Nichts zu sehen? Dann rate einfach. Das gehört dazu.</span></div>`;
      stage(box.querySelector('.ps-buehne'));
    }
    $('#ps-stand').textContent = `Runde ${Math.min(l.runden.length + 1, choice.runden)} von ${l.zeiten?.length || choice.runden}`;
    $('#ps-nr').textContent = l.wartet !== false ? 'Bilder werden geholt …' : `Bild ${l.bild + 1}`;
    $('#ps-ist').textContent = `Bild ${l.bild + 1} ist das Original`;
    for (const b of box.querySelectorAll('[data-bild], #ps-ist')) b.disabled = l.wartet !== false;
    for (const b of box.querySelectorAll('[data-bild]')) { const on = +b.dataset.bild === l.bild; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    paintStage();
  }
  function paintStage() {
    const cv = area.querySelector('.ps-buehne canvas'), l = blind.run;
    if (!cv || !l) return;
    const d = devicePixelRatio || 1, W = cv.width = Math.round(cv.clientWidth * d), H = cv.height = Math.round(cv.clientHeight * d), c = cv.getContext('2d'), b = !l.wartet && l.jetzt?.bilder[l.bild], m = l.jetzt?.bilder[l.jetzt.original];
    if (!b) return;
    const mw = m.videoWidth || m.width, mh = m.videoHeight || m.height;
    // Both pictures get the same area, even if the result has a lower resolution; otherwise the size would give it away
    const base = Math.min(W / mw, H / mh), k = base * l.z, w = mw * k, h = mh * k, mx = Math.max(0, (w - W) / 2), my = Math.max(0, (h - H) / 2);
    l.basis = base / d;
    l.x = clamp(l.x, -mx / d, mx / d);
    l.y = clamp(l.y, -my / d, my / d);
    c.imageSmoothingEnabled = k < 2;
    c.imageSmoothingQuality = 'high';
    c.drawImage(b, (W - w) / 2 + l.x * d, (H - h) / 2 + l.y * d, w, h);
  }
  function stage(el) {
    let drag = null;
    el.addEventListener('wheel', ev => {
      const l = blind.run;
      if (!l || l.urteil) return;
      ev.preventDefault();
      const r = el.getBoundingClientRect(), px = ev.clientX - r.left - r.width / 2, py = ev.clientY - r.top - r.height / 2, z = clamp(l.z * (ev.deltaY < 0 ? 1.25 : 0.8), 1, Math.max(1, 8 / (l.basis || 1))), k = z / l.z;
      Object.assign(l, { x: px - (px - l.x) * k, y: py - (py - l.y) * k, z });
      paintStage();
    }, { passive: false });
    el.addEventListener('pointerdown', ev => { const l = blind.run; if (l && ev.button === 0) { el.setPointerCapture(ev.pointerId); drag = [ev.clientX - l.x, ev.clientY - l.y]; } });
    el.addEventListener('pointermove', ev => { const l = blind.run; if (drag && l) { l.x = ev.clientX - drag[0]; l.y = ev.clientY - drag[1]; paintStage(); } });
    for (const n of ['pointerup', 'pointercancel']) el.addEventListener(n, () => { drag = null; });
    new ResizeObserver(() => requestAnimationFrame(paintStage)).observe(el);
  }
  function showPicture(i) { const l = blind.run; if (l && l.wartet === false && !l.urteil) { l.bild = i; paintRound(); } }
  function decide() {
    const l = blind.run;
    if (!l || l.wartet !== false || l.urteil) return;
    l.runden.push({ t: l.jetzt.t, richtig: l.bild === l.jetzt.original });
    letGo(l.jetzt);
    if (l.runden.length < l.zeiten.length) return nextRound().catch(e => { toast(e?.message || e, true); endBlind(); });
    l.jetzt = null;
    l.urteil = Calc.verdict(l.runden.filter(r => r.richtig).length, l.runden.length);
    paintVerdict();
  }
  function endBlind() { const l = blind.run; blind.run = null; letGo(l?.jetzt); l?.naechste?.then(r => { if (r !== l.jetzt) letGo(r); }).catch(() => {}); paintBlind(); }
  const fraction = p => p < 0.001 ? 'unter 0,1 %' : `${fmtNum(p * 100, p < 0.1 ? 1 : 0)} %`;
  function verdictText(k, n, u) {
    if (u.art === 'sicht') return ['Du siehst den Unterschied', `${k} von ${n} richtig. Durch bloßes Raten schafft man das nur in ${fraction(u.chance)} der Fälle.`];
    if (u.art === 'andersrum') return ['Du siehst einen Unterschied, hältst aber das Ergebnis für das Original', `Nur ${k} von ${n} richtig. So oft daneben liegt man beim Raten nur in ${fraction(u.unten)} der Fälle.`];
    return ['Kein Unterschied nachgewiesen', [`${k} von ${n} richtig. So gut oder besser wird man durch bloßes Raten in ${fraction(u.chance)} der Fälle.`,
      u.noetig ? `Für ein klares Urteil wären mindestens ${u.noetig} richtige nötig.` : `Bei nur ${n} Runden reicht es selbst dann nicht für ein klares Urteil, wenn alles stimmt.`,
      n <= 10 ? 'Bei so wenigen Runden kann das Zufall sein.' : 'Das kann Zufall sein.', 'Es beweist auch nicht, dass es keinen Unterschied gibt.'].join(' ')];
  }
  function paintVerdict() {
    const l = blind.run, k = l.runden.filter(r => r.richtig).length, [title, text] = verdictText(k, l.runden.length, l.urteil);
    $('#ps-blind').innerHTML = `<div class="ps-urteil"><h2 tabindex="-1">${title}</h2><p>${text}</p><p class="hint">${l.video ? 'Geprüft wurde laufendes Video. Auf Standbildern sieht man oft mehr.' : 'Geprüft wurden Standbilder. In Bewegung kann es anders aussehen.'}</p></div>
      <div class="ps-runden">${l.runden.map((r, i) => `<button class="btn small" data-runde="${i}" title="Diese Stelle im Vergleich ansehen"><i class="${r.richtig ? 'gut' : 'schlecht'}">${r.richtig ? '✓' : '✗'}</i> ${fmtTime(r.t, 1)}</button>`).join('')}</div>
      <div class="ps-los"><button class="btn primary" id="ps-blind-los">Nochmal</button><button class="btn" id="ps-halt">Andere Auswahl</button></div>`;
    $('#ps-blind h2').focus();
  }
  function blindKey(ev) {
    const l = blind.run;
    if (choice.teil !== 'blind' || !l || l.urteil || ev.ctrlKey || ev.altKey || ev.metaKey) return false;
    if (ev.key === '1' || ev.key === '2') showPicture(ev.key - 1);
    else if (ev.key === ' ' ) showPicture(1 - l.bild);
    else if (ev.key === 'Enter' && !ev.repeat && !ev.target.closest('button:not(#ps-ist)')) decide();
    else if (ev.key === 'Escape') endBlind();
    else return false;
    return true;
  }

  // ───────── Graphics card test ─────────
  let runs = Array.isArray(load(RUNS)) ? load(RUNS) : [], cardRun = null, against = 1, showing = 0, cardMore = false;
  async function testCard() {
    if (taken() || !cardPresent()) return;
    const l = cardRun = { t: Date.now(), karte: null, zeilen: [] };
    paintCard();
    let good = false;
    try {
      l.karte = await callModule('bench', 'karte');
      good = await runTest('Grafikkarte testen', { was: 'karte' }, '', z => { l.zeilen = z; if (pending && choice.teil === 'karte') paintCard(); });
    } catch (e) { toast(e, true); log('Prüfstand', String(e)); }
    cardRun = null;
    if (good && l.zeilen.length) { runs = [l, ...runs].slice(0, 12); store(RUNS, runs); showing = 0; against = 1; }
    if (pending) showPart(choice.teil);
  }
  const when = l => `${new Date(l.t).toLocaleString(Language.locale, { dateStyle: 'short', timeStyle: 'short' })} · ${l.karte?.name || '?'} · ${l.karte?.version || '?'}`;
  function paintCard() {
    const full = taken(), k = $('#ps-karte-los');
    k.textContent = 'Test starten';
    k.disabled = full || !cardPresent() || !state.tools;
    $('#ps-karte-text').textContent = !cardPresent() ? cardMissing({ mode: 'smart' }) : cardRun ? 'Läuft. Abbrechen geht unten in der Leiste.' : full ? 'Gerade läuft etwas anderes.' : '';
    const box = $('#ps-karte'), l = cardRun || runs[showing];
    if (!l) { box.innerHTML = ''; return; }
    if (!cardRun && !runs[against]) against = runs.findIndex((_, i) => i !== showing);
    const old = cardRun ? null : runs[against], top = Math.max(1, ...[l, old].flatMap(x => x?.zeilen.map(z => z.mal || 0) || []));
    const times = v => `${fmtNum(v)}×`, gb = b => `${fmtNum(b / 2 ** 30)} GB`, pz = v => v == null ? '–' : `${fmtNum(v, 0)} %`;
    const select = (id, value, name) => `<label>${name} <select id="${id}" translate="no">${runs.map((x, i) => `<option value="${i}"${i === value ? ' selected' : ''}>${esc(when(x))}</option>`).join('')}</select></label>`;
    const row = z => {
      const a = old?.zeilen.find(x => x.codec === z.codec && x.hoehe === z.hoehe), name = `<th scope="row">${CODEC[z.codec]} ${z.hoehe}p60</th>`;
      if (!(z.mal > 0)) return `<tr>${name}<td colspan="${old ? 6 : 5}" class="ps-leise">${z.fehlt ? 'kann diese Grafikkarte nicht' : esc(z.fehler || 'fehlgeschlagen')}</td></tr>`;
      const g = z.karte || {};
      return `<tr>${name}<td class="ps-gross"><b>${times(z.mal)}</b><i style="width:${z.mal / top * 100}%"></i></td>${old ? `<td>${a?.mal ? `${times(a.mal)} <small>(${pctChange(z.mal, a.mal) || '–'})</small>` : '–'}</td>` : ''}` +
        `<td>${g.speicher == null ? '–' : gb(g.speicher)}</td><td>${pz(g.last)}</td><td>${pz(g.encoder)}</td><td>${z.turbo ? 'ja' : 'nein'}</td></tr>`;
    };
    box.innerHTML = `${cardRun ? '' : `<div class="ps-laeufe">${select('ps-lauf', showing, 'Lauf')}${old ? select('ps-gegen', against, 'Vergleichen mit') : ''}</div>`}
      <table class="ps-tab"><thead><tr><th scope="col">Format</th><th scope="col" title="So viel schneller als Abspielen, mit Start und Abschluss">x-fache Echtzeit</th>${old ? '<th scope="col">anderer Lauf</th>' : ''}<th scope="col" title="Höchster Wert während des Laufs, mit allem, was sonst noch läuft">Grafikspeicher</th><th scope="col" title="Mittel über den Lauf">Rechenlast</th><th scope="col" title="Mittel über den Lauf">Encoder</th><th scope="col">Turbo</th></tr></thead>
      <tbody>${l.zeilen.map(row).join('') || '<tr><td colspan="6" class="ps-leise">Das Testvideo wird erzeugt …</td></tr>'}</tbody></table>
      ${cardRun ? '' : `<details class="more ps-git"${cardMore ? ' open' : ''}><summary>Ergebnis auf GitHub teilen</summary><p>Getestet ist GPU2Pass bisher nur auf wenigen Karten. Kopiere den Text und füge ihn auf GitHub in eine neue Meldung ein. Er enthält Karte, Treiber und Messwerte, keine Namen und keine Ordner. Gesendet wird nichts von allein.</p>
        <textarea id="ps-text" readonly spellcheck="false" translate="no" rows="8" aria-label="Text für GitHub">${esc(Calc.cardText(l))}</textarea><div class="ps-mehr"><button class="btn small" id="ps-kopieren">Text kopieren</button><button class="btn small" id="ps-formular" title="Öffnet die Seite für Meldungen im Browser">Neue Meldung öffnen</button></div></details>`}`;
  }
  $('#ps-karte-los').onclick = testCard;
  $('#ps-karte').addEventListener('toggle', ev => { if (ev.target.matches('.ps-git')) cardMore = ev.target.open; }, true);
  $('#ps-karte').addEventListener('change', ev => {
    if (ev.target.id === 'ps-lauf') { showing = +ev.target.value; if (against === showing) against = runs.findIndex((_, i) => i !== showing); } else if (ev.target.id === 'ps-gegen') against = +ev.target.value;
    paintCard();
  });
  $('#ps-karte').addEventListener('click', ev => {
    if (ev.target.id === 'ps-formular') openPage('issue');
    if (ev.target.id === 'ps-kopieren') navigator.clipboard.writeText($('#ps-text').value).then(() => toast('Text kopiert.')).catch(e => { $('#ps-text').select(); toast(e?.message || e, true); });
  });

  // ───────── Quality report ─────────
  const LIGHT = { '--panel': '#ffffff', '--sunk': '#f4f4f4', '--line': '#dcdcdc', '--text': '#1a1a1a', '--muted': '#474747', '--faint': '#8a8a8a', '--accent': '#387408' };
  const asPicture = (n, kind, quality) => n.toDataURL(kind, quality);
  /** Bitrate of original and result over the time of the result, as a picture. `map` = time in the result → time in the original. */
  function bitratePicture(a, b, map) {
    const W = 1600, H = 420, margin = 28, above = 56, below = 58, w = W - 2 * margin, h = H - above - below, t = Language.t, n = document.createElement('canvas'), c = n.getContext('2d');
    n.width = W; n.height = H;
    const wide = Math.max(1, b.dauer / w), pointsOf = (d, time) => Array.from({ length: w + 1 }, (_, i) => Calc.rateAt(d, time(i / w * b.dauer), wide) ?? 0), la = pointsOf(a, map), lb = pointsOf(b, x => x), top = Math.max(1, ...la, ...lb);
    const rate = r => r >= 999500 ? `${fmtNum(r / 1e6, r >= 99.95e6 ? 0 : 1)} Mbit/s` : `${fmtNum(r / 1000, 0)} kbit/s`;
    c.fillStyle = LIGHT['--panel']; c.fillRect(0, 0, W, H);
    c.fillStyle = LIGHT['--sunk']; c.fillRect(margin, above, w, h);
    c.fillStyle = LIGHT['--line']; c.fillRect(margin, above + h / 2, w, 1);
    for (const [l, color, alpha] of [[la, '--faint', 0.22], [lb, '--accent', 0.34]]) {
      const line = new Path2D();
      l.forEach((r, i) => line[i ? 'lineTo' : 'moveTo'](margin + i, above + h - 1 - r / top * (h - 5)));
      const surface = new Path2D(line);
      surface.lineTo(margin + w, above + h); surface.lineTo(margin, above + h);
      c.fillStyle = c.strokeStyle = LIGHT[color];
      c.globalAlpha = alpha; c.fill(surface);
      c.globalAlpha = 1; c.lineWidth = 1.5; c.lineJoin = 'round'; c.stroke(line);
    }
    c.font = '16px "Segoe UI", sans-serif'; c.textBaseline = 'middle';
    let x = margin;
    for (const [color, text] of [['--faint', t('Original')], ['--accent', t('Ergebnis')], ['', t(`höchstens ${rate(top)}`)]]) {
      if (color) { c.fillStyle = LIGHT[color]; c.fillRect(x, 21, 14, 14); x += 21; }
      c.fillStyle = LIGHT['--muted']; c.fillText(text, x, 29);
      x += c.measureText(text).width + 24;
    }
    c.font = '14px "Segoe UI", sans-serif';
    for (let i = 0; i <= 8; i++) { c.textAlign = i === 0 ? 'left' : i === 8 ? 'right' : 'center'; c.fillText(fmtTime(b.dauer * i / 8, b.dauer < 20 ? 1 : 0), margin + w * i / 8, above + h + 16); }
    c.textAlign = 'left'; c.fillStyle = LIGHT['--faint'];
    c.fillText(t('Bitrate der Bildspur ohne Ton, Mittel über eine Sekunde'), margin, H - 14);
    return n;
  }
  /** Places for the pictures: the three weakest scenes and an average one; without a measurement three spread over the video. */
  function pictureSpots(scenes, duration) {
    const value = s => s.vmaf_window ?? s.vmaf, l = (scenes || []).filter(s => s.vmaf != null).sort((a, b) => value(a) - value(b));
    if (!l.length) return [0.2, 0.5, 0.8].map(x => ({ t: duration * x, s: null }));
    const middle = l[l.length >> 1], take = l.slice(0, 3).map((s, i) => ({ s, art: i ? 'schwach' : 'schwächste' }));
    if (!take.some(x => x.s === middle)) take.push({ s: middle, art: 'typisch' });
    return take.map(x => ({ ...x, t: Math.min(duration, x.s.start_s + x.s.dauer_s / 2) }));
  }
  const EXPLAINED = {
    vmaf: 'VMAF vergleicht das Ergebnis mit dem Original, von 0 bis 100. Ab etwa 94 fällt beim normalen Ansehen kein Unterschied auf.',
    cvvdp: 'CVVDP vergleicht das Ergebnis mit dem Original, Noten bis 10. Es achtet auch auf Farbe und Flackern, Unterschiede zeigen sich erst in den Nachkommastellen.',
    ssimu2: 'SSIMULACRA 2 vergleicht das Ergebnis mit dem Original, Noten bis 100. 70 gilt als hohe, 50 als mittlere Qualität.' };
  async function reportHtml(f) {
    const L = (...a) => esc(Language.t(a.join(''))), r = f.result, s = r.smart, d = compareData(f), i = await invoke('probe', { path: d.b }), lastTime = await invoke('video_end', { path: d.b }).catch(() => 0) || i.duration, fps = i.fps = trueRate(i.fps, d.fpsA);
    const fair = counts(r, f.job?.mode, f.job), before = r.trimmed ? s?.video_in_bytes : fair ? r.in_bytes : 0, after = r.trimmed && s ? s.video_out_bytes : r.out_bytes, version = await T.app.getVersion();
    const spots = [];
    for (const x of pictureSpots(d.scenes, lastTime)) {
      const tb = Math.round(Math.min(x.t, lastTime) * fps) / fps, ta = Math.max(0, d.map(tb));
      const [pa, pb] = [await invoke('frame', { path: d.a, t: ta, fps: d.fpsA }), await invoke('frame', { path: d.b, t: tb, fps })];
      const a = await cmpSide(pa, d.geo), b = await cmpSide(pb, null), w = Math.min(1920, a.width), h = Math.round(a.height * w / a.width);
      const paint = q => { const n = document.createElement('canvas'); n.width = w; n.height = h; const c = n.getContext('2d'); c.imageSmoothingQuality = 'high'; c.drawImage(q, 0, 0, w, h); return asPicture(n, 'image/jpeg', 0.9); };
      spots.push({ ...x, ta, a: paint(a), b: paint(b), w, h });
    }
    let bitrateHtml = '';
    try { bitrateHtml = asPicture(bitratePicture(await bitrate(d.a, 'bericht'), await bitrate(d.b, 'bericht'), d.map), 'image/png'); } catch (e) { log(f.info.name, `Bitratenverlauf im Bericht fehlt: ${firstLine(e?.message || e)}`); }
    const specs = x => [CODEC[x.codec] || String(x.codec).toUpperCase(), `${x.width}×${x.height}`, `${fmtNum(x.fps || 0, x.fps % 1 ? 2 : 0)} fps`, x.duration > 0 && `${fmtNum(x.size * 8 / x.duration / 1e6)} Mbit/s`].filter(Boolean).join(' · ');
    const value = (n, w, small = '') => `<div><b>${w}</b><span>${n}</span>${small ? `<small>${small}</small>` : ''}</div>`;
    const scenes = (d.scenes || []).filter(x => x.vmaf != null).map((x, k) => ({ ...x, k })).sort((a, b) => (a.vmaf_window ?? a.vmaf) - (b.vmaf_window ?? b.vmaf)).slice(0, 8), seconds = s && secondOf(r);
    const TITLES = { schwächste: 'Schwächste Szene', schwach: 'Schwache Szene', typisch: 'Mittlere Szene' };
    return `<!doctype html>
<html lang="${Language.locale.slice(0, 2)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${esc(f.info.name)} – ${L('Qualitätsbericht')}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f0f0f0;color:#1a1a1a;font:15px/1.5 "Segoe UI",system-ui,sans-serif}main{max-width:1100px;margin:0 auto;padding:32px 24px 48px;background:#fff}
h1{margin:0;font-size:24px;overflow-wrap:anywhere}h2{margin:36px 0 10px;font-size:18px}p{margin:6px 0;color:#474747}small,.leise{color:#666;font-size:13px}
.werte{display:flex;flex-wrap:wrap;gap:14px 36px;margin:22px 0}.werte div{display:grid}.werte b{font-size:26px;line-height:1.2}.werte span{color:#474747}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{padding:6px 10px 6px 0;border-bottom:1px solid #dcdcdc;text-align:left}th{font-weight:600}
figure{margin:0 0 28px}figcaption{margin-bottom:6px}.paar{--x:50%;position:relative;overflow:hidden;background:#000;line-height:0}.paar img{display:block;width:100%;height:auto}.paar .a{position:absolute;inset:0;clip-path:inset(0 calc(100% - var(--x)) 0 0)}
.paar::after{content:"";position:absolute;top:0;bottom:0;left:var(--x);width:2px;margin-left:-1px;background:#fff;box-shadow:0 0 3px #000}.paar i{position:absolute;top:10px;padding:3px 9px;border-radius:4px;background:rgba(0,0,0,.7);color:#fff;font:600 13px/1.4 "Segoe UI",sans-serif}.paar .l{left:10px}.paar .r{right:10px}
input[type=range]{width:100%;margin:8px 0 0}.verlauf{width:100%;height:auto;border:1px solid #dcdcdc}
</style></head><body><main>
<h1>${esc(f.info.name)}</h1><p>${L('Qualitätsbericht')} · GPU2Pass Open ${esc(version)} · ${new Date().toLocaleString(Language.locale, { dateStyle: 'medium', timeStyle: 'short' })}</p>
<div class="werte">${before ? value(L(r.trimmed ? 'Bild vorher' : 'vorher'), L(fmtBytes(before))) : ''}${value(L(r.trimmed && s ? 'Bild nachher' : 'nachher'), L(fmtBytes(after)))}${before ? value(L('Unterschied'), L(pctChange(after, before))) : ''}${s
    ? value(L(metricName(s), ' im Schnitt'), L(scoreNumber(s, s.vmaf_mean))) + value(L('schwächste Szene'), L(scoreNumber(s, s.vmaf_worst))) + (seconds != null ? value(L('schwächste Sekunde'), L(scoreNumber(s, seconds))) : '') : value(L('Qualität'), '–', L('bei diesem Ablauf nicht gemessen'))}</div>
<table><tr><th>${L('Original')}</th><td>${L(specs(f.info))}</td></tr><tr><th>${L('Ergebnis')}</th><td>${L(specs(i))}</td></tr>${s ? `<tr><th>${L('Messung')}</th><td>${L(s.measure)}</td></tr>` : ''}</table>
${s ? `<p class="leise">${L(EXPLAINED[s.metric] || EXPLAINED.vmaf)}</p>` : ''}
<h2>${L('Vorher und nachher')}</h2><p class="leise">${L('Links das Original, rechts das Ergebnis. Der Regler verschiebt die Grenze.')} ${L(spots.some(x => x.w === 1920) && f.info.width > 1920 ? 'Die Bilder sind für den Bericht als JPG gespeichert und auf 1920 Bildpunkte Breite verkleinert.' : 'Die Bilder sind für den Bericht als JPG gespeichert.')}</p>
${spots.map(x => `<figure><figcaption><b>${L(x.s ? TITLES[x.art] : 'Stelle')}</b> · ${fmtTime(x.ta, 1)}${x.s ? ` · ${L(scoreText(x.s, x.s.vmaf))}` : ''}</figcaption><div class="paar"><img class="b" width="${x.w}" height="${x.h}" src="${x.b}" alt="${L('Ergebnis')}"><img class="a" width="${x.w}" height="${x.h}" src="${x.a}" alt="${L('Original')}"><i class="l">${L('Original')}</i><i class="r">${L('Ergebnis')}</i></div><input type="range" min="0" max="100" value="50" step="0.1" aria-label="${L('Grenze zwischen Original und Ergebnis')}"></figure>`).join('\n')}
${scenes.length ? `<h2>${L('Schwächste Szenen')}</h2><table><tr><th>${L('Stelle im Ergebnis')}</th><th>${L('Dauer')}</th><th>${esc(metricName(s))}</th><th>${L('schwächste Sekunde')}</th><th>CQ</th></tr>${scenes.map(x => `<tr><td>${fmtTime(x.start_s, 1)}</td><td>${L(fmtNum(x.dauer_s), ' s')}</td><td>${L(scoreNumber(x, x.vmaf))}</td><td>${x.vmaf_window == null ? '–' : L(scoreNumber(x, x.vmaf_window))}</td><td>${L(fmtNum(x.cq, x.cq % 1 ? 1 : 0))}</td></tr>`).join('')}</table>` : ''}
${bitrateHtml ? `<h2>${L('Bitratenverlauf')}</h2><img class="verlauf" src="${bitrateHtml}" alt="${L('Bitratenverlauf')}">` : ''}
</main><script>document.querySelectorAll('input[type=range]').forEach(function(n){n.oninput=function(){n.previousElementSibling.style.setProperty('--x',n.value+'%')}})</script></body></html>
`;
  }
  async function report(f) {
    if (report.busy) return toast('Ein Bericht wird gerade schon gemacht.');
    if (!f || !canCompare(f)) return toast('Dafür braucht es ein fertiges Ergebnis, dessen Original noch da ist.');
    const out = await T.dialog.save({ defaultPath: `${dirname(f.result.outputs[0])}\\${stem(f.path)}_${Language.t('Qualitätsbericht')}.html`, filters: [{ name: 'HTML', extensions: ['html'] }] });
    if (!out) return;
    report.busy = true;
    toast('Der Bericht wird gemacht …');
    try {
      await invoke('write_text', { path: out, text: await reportHtml(f) });
      toast(`Bericht gespeichert: ${basename(out)}`, false, { label: 'Öffnen', fn: () => invoke('open_file', { path: out }) });
    } catch (e) { toast(e?.message || e, true); log(f.info.name, String(e?.message || e)); }
    report.busy = false;
  }

  // ───────── Where to find it ─────────
  const blindFor = f => { if (blind.run) endBlind(); blind.id = `f${f.id}`; goToKey('blind'); };
  const forFile = f => [canCompare(f) && { label: 'Blindtest', fn: () => blindFor(f) }, canCompare(f) && { label: 'Qualitätsbericht speichern …', fn: () => report(f) },
    { label: 'Qualitätsreihe …', off: !cardPresent(), fn: () => { if (cur() !== f) select(f.id); goToKey('reihe'); } }].filter(Boolean);
  fileItems = (old => f => { const l = old(f), i = l.indexOf('-', 2); l.splice(i < 0 ? l.length : i, 0, ...forFile(f)); return l; })(fileItems);
  renderResult = (old => () => {
    old();
    const f = cur(), box = $('#result .res-btns');
    if (!box || !f || !canCompare(f)) return;
    const b = Object.assign(document.createElement('button'), { className: 'btn small', textContent: 'Prüfen', title: 'Blindtest, Qualitätsbericht und Qualitätsreihe' });
    b.dataset.kontext = 'pruefen';
    b.onclick = () => { const r = b.getBoundingClientRect(); menu(r.left, r.bottom + 4, forFile(f), !byMouse); };
    box.querySelector('[data-act="compare"]')?.after(b);
  })(renderResult);
  $('#btn-probe').addEventListener('contextmenu', ev => { ev.preventDefault(); menu(ev.clientX, ev.clientY, [{ label: 'Qualitätsreihe …', fn: () => goToKey('reihe') }]); });
  render = (old => (...a) => { const r = old(...a); if (pending && !blind.run) { if (choice.teil === 'reihe') paintSeries(); else if (choice.teil === 'karte' && !$('#ps-karte').contains(document.activeElement)) paintCard(); else onShow[choice.teil]?.(true); } return r; })(render);
  window.addEventListener('language', () => { if (pending) showPart(choice.teil); });
  Palette.source(() => [
    { group: 'Prüfstand', text: 'Qualitätsreihe: mehrere Stufen vergleichen', hints: 'CVVDP VMAF Probe Größe schätzen', fn: () => goToKey('reihe') },
    { group: 'Prüfstand', text: 'Blindtest: Original oder Ergebnis?', hints: 'ABX Unterschied sehen', fn: () => goToKey('blind') },
    { group: 'Prüfstand', text: 'Grafikkarte testen', hints: 'Benchmark Tempo Geschwindigkeit GitHub', fn: () => goToKey('karte') }]);

  return { addPart, head, empty, pairs, taken, bitrate, goToKey, isOpen: part => pending && choice.teil === part };
})();
