// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – the area "Wunschgröße" (target size): set a size in MB, compare your own video in several versions, adjust everything, take the best one.
// Rechnen: src/target_size.rs (Befehle „proben“ und „nachmessen“, Auftrag „groesse“). Einstellungen: target-size.controls.js. Reihenfolge und Zwischenablage: target-size.run.js.
// Aufbau: Gerüst · Maßband · Datei · Proben · Bühne · Bewegter Vergleich · Player · Rechte Seite · Zeichnen · Los · Bedienen.
'use strict';
(() => {
  const L = SizeList, R = SizeControls, W = R.W, remember = R.remember, box = $('#ansicht-groesse'), call = (b, a) => callModule('groesse', b, a);
  const { TARGETS, works } = SizeRun, PIECES = [15, 30, 60], BARS = 96, MEASURE_UP_TO = 25000; // so viele Bilder werden am Ende von selbst nachgemessen
  const guess = r => r >= 999500 ? `${fmtNum(r / 1e6, r >= 99.95e6 ? 0 : 1)} Mbit/s` : `${fmtNum(r / 1000, 0)} kbit/s`;
  const mbText = mb => fmtNum(mb, mb % 1 && mb < 100 ? 1 : 0), calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const taken = () => state.running || !!extra.current;
  /** Worte zur gemessenen Güte; die schwächste Sekunde zählt so viel wie der Schnitt */
  const WORDS = [[93, 'Fast wie das Original'], [85, 'Sehr gut'], [75, 'Gut'], [62, 'Etwas weich'], [45, 'Weich'], [0, 'Matschig']];
  const word = g => WORDS.find(([from]) => (g.mittel + g.schwach) / 2 >= from)[1];
  const TABS = [['fassung', 'Fassung'], ['encoder', 'Encoder'], ['bild', 'Bild'], ['ton', 'Ton'], ['datei', 'Ausgabe']];

  // stand: leer → offen → laeuft → fertig
  let j = null; // der gezeigte Eintrag der Liste (target-size.list.js): { pfad, info, von, bis, stueck, t, … }
  let plan = null, samples = null, fresh = false, choice = null, spot = 0; // plan = Vorhersage, proben = letzte Messung, frisch = sie gilt genau für das, was eingestellt ist
  let view = 'film', divider = 50, run = null, result = null, nr = 0, timer1 = 0, timer2 = 0, auto = false;
  let pace = 1, loop = true, moving = false;

  // ───────── Gerüst ─────────
  const icon = (p, full = false) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${p}" class="${full ? '' : 'strich'}"/></svg>`;
  const button = (act, title, p, full) => `<button type="button" class="icon" data-tu="${act}" title="${title}" aria-label="${title.replace(/ \(.*/, '')}">${icon(p, full)}</button>`;
  const GAME = 'M8 5l11 7-11 7z', HALT = 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z';
  box.innerHTML = `<div class="gr" data-stand="leer">
    <header class="gr-kopf"><h2>Wunschgröße</h2><span class="gr-name"><b id="gr-name" translate="no"></b><small id="gr-meta"></small></span>
      <div class="seg tight" id="gr-schau" role="group" aria-label="Ansicht"><button type="button" data-schau="film">Video</button><button type="button" data-schau="bild">Vergleich</button></div>
      <button type="button" class="btn small" data-tu="dazu">Videos dazulegen</button></header>
    <div class="gr-buehne" id="gr-buehne">
      <section class="gr-schau viewer" aria-label="Bild">
        <div class="gr-leer" id="gr-leer"><h1>Wie groß darf dein Video sein?</h1><p>Stell unten die Größe ein und zieh Videos oder ganze Ordner hierher. Du siehst vorher an Bildern aus deinem Video, wie gut es dabei aussieht.</p>
          <div class="gr-leer-knoepfe"><button type="button" class="btn primary" data-tu="dazu">Videos auswählen</button><button type="button" class="btn" data-tu="ordnerdazu">Ordner auswählen</button></div></div>
        <div class="gr-film" id="gr-film"><video id="gr-video" class="mit-laut" playsinline preload="auto"></video><img id="gr-ersatz" alt="" hidden><button type="button" class="tei-play" data-tu="play" title="Abspielen (Leertaste)" aria-label="Abspielen"></button></div>
        <div class="gr-vgl cmp-view" id="gr-vgl" hidden>
          <div class="cmp-layer a"><img id="gr-orig" alt="Original" draggable="false"><video id="gr-va" muted playsinline preload="auto"></video></div><div class="cmp-layer b"><img id="gr-neu" alt="Ergebnis" draggable="false"><video id="gr-vb" muted playsinline preload="auto"></video></div>
          <div class="cmp-div" id="gr-linie" role="slider" tabindex="0" aria-label="Trennlinie zwischen Original und Ergebnis" aria-valuemin="0" aria-valuemax="100"><i></i></div><span class="cmp-tag l">Original</span><span class="cmp-tag r" id="gr-tag"></span></div>
        <p class="gr-misst" id="gr-misst" role="status" hidden><i></i><span></span></p>
      </section>
      <div class="transport gr-spieler" id="gr-spieler">
        <div class="timecode"><span id="gr-tc"></span><i>/</i><span id="gr-tcd"></span></div>
        <div class="transport-mitte">${button('anfang', 'Zum Anfang (Pos1)', 'M6 5v14M19 6l-9 6 9 6z', true)}${button('zurueck1', 'Ein Bild zurück (←)', 'M15 6l-8 6 8 6z', true)}<button type="button" class="icon play" data-tu="play" id="gr-play" title="Abspielen / Pause (Leertaste)" aria-label="Abspielen / Pause"><svg viewBox="0 0 24 24"><path d="${GAME}"/></svg></button>${button('vor1', 'Ein Bild vor (→)', 'M9 6l8 6-8 6z', true)}${button('ende', 'Zum Ende (Ende)', 'M18 5v14M5 6l9 6-9 6z', true)}</div>
        <div class="transport-rechts"><button type="button" class="btn ghost small" id="gr-lupe" data-tu="lupe" title="Lupe: Mausrad zoomt, Ziehen verschiebt das Bild (Z)" aria-pressed="false">1:1</button>
          <button type="button" class="btn ghost small" id="gr-tempo" data-tu="tempo" title="Abspieltempo (, und .)">1×</button>
          ${button('schleife', 'Wiederholen (L)', 'M17 3l3 3-3 3M4 11V9a3 3 0 013-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 01-3 3H4')}${button('foto', 'Dieses Bild als Bilddatei speichern', 'M4 8h3l2-2.500h6L17 8h3v11H4zM12 10.500a3 3 0 100 6 3 3 0 000-6z')}
          <button type="button" class="icon stumm" title="Ton an/aus (M)" aria-label="Ton an/aus" aria-pressed="false">${icon('M4 9v6h4l5 4V5L8 9z')}</button><input type="range" class="laut" min="0" max="100" aria-label="Lautstärke">
          ${button('voll', 'Vollbild (F oder Doppelklick)', 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5')}</div>
      </div>
    </div>
    <div class="gr-band"><div id="gr-streifen"></div>
      <div class="tei-zeile"><div class="seg tight" id="gr-stueck" role="group" aria-label="Bereich">${[0, ...PIECES].map(s => `<button type="button" data-s="${s}">${s ? `Letzte ${s} s` : 'Ganz'}</button>`).join('')}</div><output id="gr-zeit"></output><span class="spacer"></span></div></div>
    <aside class="gr-wahl" id="gr-wahl" aria-label="Einstellungen"><div class="gr-reiter" id="gr-reiter" role="tablist">${TABS.map(([k, t]) => `<button type="button" role="tab" data-reiter="${k}">${t}</button>`).join('')}</div><div class="gr-seite" id="gr-seite"></div></aside>
    <section class="gr-mass" aria-label="Größe">
      <div class="gr-zahl"><label><input type="text" id="gr-mb" inputmode="decimal" autocomplete="off" aria-label="Größe in MB"><span>MB</span></label><small id="gr-statt"></small><div class="seg tight" id="gr-fuer" role="group" aria-label="Größe und Format gelten für" hidden><button type="button" data-fuer="alle">Alle</button><button type="button" data-fuer="eins" title="Größe, Format und Encoder nur für dieses Video ändern">Nur dieses</button></div></div>
      <div class="gr-lineal" id="gr-lineal" role="slider" tabindex="0" aria-label="Größe" aria-valuemin="1"><div class="gr-ziele" id="gr-ziele"></div><div class="gr-balken">${'<i></i>'.repeat(BARS)}</div><i class="gr-nadel"></i><span class="gr-orig" id="gr-marke"></span></div>
      <div class="gr-los"><b id="gr-prozent" hidden></b><button type="button" class="btn primary" id="gr-los" data-tu="los"></button><small id="gr-los-text"></small><button type="button" class="btn ghost small" id="gr-nur" data-tu="nurdieses" hidden>Nur dieses Video</button></div>
    </section></div>`;
  box.firstElementChild.prepend(L.box);
  const gr = box.firstElementChild, film = $('#gr-video'), va = $('#gr-va'), vb = $('#gr-vb'), compareBox = $('#gr-vgl'), ruler = $('#gr-lineal'), bar = [...box.querySelectorAll('.gr-balken i')];
  const strip = Filmstrip($('#gr-streifen'), { halt: () => film.pause(), seekTo: x => { showView('film'); seekTo(x); }, onChange(from, to, what) {
    Object.assign(j, { von: from, bis: to, stueck: null });
    showView('film');
    seekTo(what === 'bis' ? Math.max(from, to - .05) : from);
    changed();
  } });

  // ───────── Maßband ─────────
  /** Größe des gewählten Stücks im Original, in MB */
  const before = () => j ? j.info.groesse / 1e6 * (j.bis - j.von) / j.info.dauer : 0;
  const axisMax = () => j ? Math.max(30, j.info.groesse / 1e6) : 1000;
  const place = mb => clamp(Math.log(Math.max(mb, 1)) / Math.log(axisMax()), 0, 1);
  const round = mb => { const s = mb < 10 ? .5 : mb < 100 ? 1 : mb < 1000 ? 5 : 50; return Math.max(1, Math.round(mb / s) * s); };
  /** kbit/s fürs Bild, die bei dieser Größe übrig bleiben */
  const space = mb => Math.max(20, mb * 7840 / samples.laenge - samples.ton_k);
  /** Güte einer Fassung bei anderer Größe, hochgerechnet aus der Messung. Mehr als der Deckel bringt nichts mehr. */
  function qualityAt(v, mb) {
    const [exponent, top] = samples.abstand, cap = v.deckel_k || Infinity, k = Math.min(space(mb), cap) / Math.min(v.bild_k, cap);
    const by = q => clamp(top - (top - q) * k ** -exponent, 0, 100);
    return { mittel: by(v.mittel), schwach: by(v.schwach) };
  }
  /** Höhe der Balken: wie gut dieses Video bei dieser Größe aussieht. Ohne Messung ein ruhiger Anstieg. */
  function height(mb) {
    if (!j) return .12 + .88 * (1 - Math.exp(-3.4 * place(mb)));
    if (!samples?.varianten.length) return .24 + .3 * place(mb);
    if (mb > before() * 1.02) return .1;
    return .1 + .9 * clamp((Math.max(...samples.varianten.map(v => qualityAt(v, mb).mittel)) - 25) / 75, 0, 1) ** 1.5;
  }
  function paintRuler() {
    const x = place(W.mb), max = axisMax(), v = before(), status = gr.dataset.stand, to = status === 'laeuft' ? x * (run.anteil || 0) : x;
    ruler.style.setProperty('--x', x);
    bar.forEach((b, i) => { const o = (i + .5) / BARS; b.style.setProperty('--h', height(max ** o).toFixed(3)); b.className = o <= to ? 'an' : o <= x ? 'dran' : ''; });
    ruler.setAttribute('aria-valuemax', Math.round(max)); ruler.setAttribute('aria-valuenow', W.mb); ruler.setAttribute('aria-valuetext', `${mbText(W.mb)} MB`);
    const field = $('#gr-mb');
    if (document.activeElement !== field) field.value = mbText(W.mb);
    field.disabled = status === 'laeuft';
    $('#gr-statt').textContent = status === 'fertig' ? `Fertig sind es ${fmtBytes(result.bytes)}` : j ? `statt ${fmtBytes(v * 1e6)}` : 'höchstens';
    const marker = $('#gr-marke');
    marker.hidden = !j;
    // Unter dem Maßband ist nur für eins von beiden Platz
    const wa = box.querySelector('.gr-ziele .unten');
    if (wa) marker.hidden ||= Math.abs(place(v) - place(wa.dataset.mb)) < .24;
    if (j) { marker.style.left = `${place(v) * 100}%`; marker.textContent = j.bis - j.von < j.info.dauer - .06 ? 'dieses Stück im Original' : 'Original'; marker.dataset.rand = place(v) > .85 ? 'r' : place(v) < .1 ? 'l' : ''; }
    for (const b of box.querySelectorAll('.gr-ziele button')) { const on = +b.dataset.mb === W.mb; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
  }
  function paintTargets() {
    const max = axisMax();
    $('#gr-ziele').innerHTML = TARGETS.filter(z => z.mb <= max).map(z => `<button type="button" data-mb="${z.mb}" class="${z.id === 'wa' ? 'unten' : ''}" data-rand="${place(z.mb) > .84 ? 'r' : ''}" style="left:${place(z.mb) * 100}%" title="${z.name}: ${z.titel}"><b>${z.name}</b><span>${z.mb} MB</span></button>`).join('');
  }
  function setMb(mb) {
    mb = clamp(mb, .5, 100000);
    if (mb === W.mb || gr.dataset.stand === 'laeuft') return;
    W.mb = mb;
    remember();
    changed();
  }
  /** Ziehen mit der Maus: `fn(ev)` bei jeder Bewegung, bis losgelassen wird. */
  function drag(n, ev, fn, end = () => {}) {
    n.setPointerCapture(ev.pointerId);
    const release = () => { n.removeEventListener('pointermove', fn); n.removeEventListener('pointerup', release); n.removeEventListener('pointercancel', release); end(); };
    n.addEventListener('pointermove', fn); n.addEventListener('pointerup', release); n.addEventListener('pointercancel', release);
  }
  ruler.addEventListener('pointerdown', ev => {
    if (ev.button || ev.target.closest('button') || gr.dataset.stand === 'laeuft') return;
    const r = ruler.getBoundingClientRect(), onDrag = e => {
      const x = clamp((e.clientX - r.left) / r.width, 0, 1), near = TARGETS.find(z => z.mb <= axisMax() && Math.abs(place(z.mb) - x) * r.width < 7);
      setMb(near ? near.mb : round(axisMax() ** x));
    };
    ruler.classList.add('zieht');
    onDrag(ev);
    drag(ruler, ev, onDrag, () => ruler.classList.remove('zieht'));
  });
  ruler.addEventListener('keydown', ev => {
    if (ev.target !== ruler) return;
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[ev.key], bigStep = { PageUp: 1, PageDown: -1 }[ev.key], l = TARGETS.map(z => z.mb).sort((a, b) => a - b);
    const next = by ? round(W.mb + by * (W.mb + by * .1 < 10 ? .5 : W.mb < 100 ? 1 : W.mb < 1000 ? 5 : 50)) : bigStep > 0 ? l.find(x => x > W.mb) : bigStep < 0 ? l.findLast(x => x < W.mb) : ev.key === 'Home' ? 1 : ev.key === 'End' ? round(axisMax()) : 0;
    if (!by && !bigStep && !/^(Home|End)$/.test(ev.key)) return;
    ev.preventDefault(); ev.stopPropagation();
    if (next) setMb(next);
  });

  // ───────── Datei ─────────
  /** Von außen (Menüs, Mediathek): Video in die Liste legen und zeigen. War es schon fertig, geht es von vorn los. */
  async function open(path, { von: from, bis: to, mb } = {}) {
    if (!path) return;
    if (!works(path)) return toast('Dafür braucht es ein Video und eine NVIDIA-Karte mit H.264.', true);
    if (currentArea !== 'groesse') showArea('groesse');
    const e = L.find(path) || (await L.add([path]))[0];
    if (!e) return;
    if (e.stand === 'fertig' || e.stand === 'fehler') Object.assign(e, { stand: 'offen', ergebnis: null, fehler: '' });
    if (from > 0 || to > 0) { e.von = clamp(+from || 0, 0, e.info.dauer - .5); e.bis = clamp(+to || e.info.dauer, e.von + .5, e.info.dauer); e.stueck = null; }
    show(e);
    if (mb) setMb(mb);
  }
  /** Eintrag der Liste auf die Bühne holen, null = Bühne leeren. */
  async function show(e) {
    if (!e) { L.take(null); close(); return L.paint(); }
    const n = ++nr, info = e.info;
    clearTimeout(timer1); clearTimeout(timer2);
    setMoving(false);
    if (measureNow.on) call('proben_ab').catch(() => {});
    j = e;
    L.take(e);
    run = L.batch?.jetzt?.e === e ? L.batch.jetzt : null;
    R.forVideo(info, e.bild);
    if (!R.can(W.codec) && state.tools) W.codec = 'h264';
    plan = samples = choice = null; fresh = false; spot = 0; auto = false; lensOpen(1);
    result = e.stand === 'fertig' ? e.ergebnis : null;
    gr.dataset.stand = run ? 'laeuft' : result ? 'fertig' : 'offen';
    loadFilm(result ? result.pfad : e.pfad);
    $('#gr-name').textContent = $('#gr-name').title = info.name;
    $('#gr-meta').textContent = [`${info.breite}×${info.hoehe}`, `${fmtNum(info.fps, info.fps % 1 ? 2 : 0)} fps`, info.codec.toUpperCase(), info.hdr && 'HDR', fmtTime(info.dauer, 0), fmtBytes(info.groesse), info.bitrate > 0 && guess(info.bitrate)].filter(Boolean).join(' · ');
    strip.pictures(e.streifen || []);
    paintTargets();
    paintTabs(true);
    showView('film');
    seekTo(e.von);
    L.paint();
    if (result || run) paint(); else changed();
    if (result && !result.text) L.batch || complete(e);
    if (!e.streifen) { const l = await call('bilder', { pfad: e.pfad, n: 14 }).catch(() => []); e.streifen = l; if (n !== nr) return; strip.pictures(l); }
    if (film.hidden) fallback();
  }
  function loadFilm(path) { film.hidden = false; $('#gr-ersatz').hidden = true; film.src = fileUrl(path); film.playbackRate = film.defaultPlaybackRate = pace; }
  function close() { nr++; clearTimeout(timer1); clearTimeout(timer2); call('proben_ab').catch(() => {}); setMoving(false); film.pause(); for (const x of [film, va, vb]) { x.removeAttribute('src'); x.load(); } j = plan = samples = result = null; gr.dataset.stand = 'leer'; paintTargets(); paint(); }
  const pick = () => L.addFiles();

  // ───────── Proben ─────────
  const request = (measure = true) => L.request(j, measure), jobKey = () => L.jobKey(j);
  /** Etwas ist anders eingestellt: sofort neu zeichnen, die Vorhersage gleich holen, neu messen erst, wenn die Hand ruht. */
  function changed() {
    if (j?.ersetzt) { L.save(); L.predict(); return paint(); } // sein Original gibt es nicht mehr, noch einmal rechnen machte es nur schlechter
    if (j && gr.dataset.stand === 'fertig') { gr.dataset.stand = 'offen'; result = null; Object.assign(j, { stand: 'offen', ergebnis: null }); loadFilm(j.pfad); seekTo(j.von); }
    L.save(); L.predict();
    if (j && fresh && samples?.kenn === jobKey()) return paint();
    fresh = false;
    paint();
    clearTimeout(timer1); clearTimeout(timer2);
    if (!j) return;
    const n = nr;
    timer1 = setTimeout(async () => {
      let r;
      try { r = await call('vorschau', request()); } catch (e) { r = { fehler: String(e) }; }
      if (n !== nr || !j || fresh) return;
      plan = r;
      if (r.art !== 'rechnen') { samples = null; call('proben_ab').catch(() => {}); if (view === 'bild') showView('film'); }
      paint();
    }, plan ? 90 : 0);
    timer2 = setTimeout(measureNow, samples ? 650 : 250);
  }
  async function measureNow() {
    if (!j || currentArea !== 'groesse' || run || fresh) return;
    if (taken()) return paint();
    const n = nr, w = request(), k = JSON.stringify(w);
    if (measureNow.on === k) return; // läuft schon
    const same = () => n === nr && j && jobKey() === k;
    measureNow.on = k;
    paint();
    const e = j;
    let r = null;
    try { r = await call('proben', w); } catch (e) { if (same() && !/bgebrochen/.test(e)) { plan = { ...plan, ohne: true }; log(j.info.name, `Wunschgröße: ${e}`); } }
    if (measureNow.on === k) measureNow.on = '';
    if (!same() || run) return;
    if (!r?.varianten.length) { if (r) plan = r; fresh = !!r; samples = null; return paint(); }
    const first = !samples, old = choice !== null && samples?.varianten[choice], wasMoving = moving;
    plan = samples = { ...r, mb: w.mb, kenn: k }; fresh = true;
    // Eine selbst gewählte Fassung bleibt gewählt, solange es sie noch gibt
    const sameAgain = old ? r.varianten.findIndex(v => v.seite === old.seite && v.fps === old.fps) : -1;
    choice = sameAgain >= 0 && auto ? sameAgain : r.beste;
    if (sameAgain < 0) auto = false;
    saveChoice(e);
    spot = clamp(spot, 0, r.stellen.length - 1);
    paint();
    if (wasMoving) setMoving(true);
    if (first && film.paused && !result) { showView('bild'); sweepIn(); }
  }
  /** Die gewählte Fassung gehört zum Video: So nimmt sie auch „Alle auf … bringen“, ohne noch einmal zu messen. */
  function saveChoice(e = j) { const v = currentVersion(); if (v && fresh) e.wahl = { kenn: L.jobKey(e), seite: v.seite, fps: v.fps, stufe: v.stufe }; }
  listen('queue-done', () => setTimeout(() => { if (j && !fresh && !run && gr.dataset.stand !== 'fertig') measureNow(); }, 400));

  // ───────── Bühne ─────────
  function fallback() { const b = strip.pictureAt(j?.t || 0); $('#gr-ersatz').hidden = !b; if (b) $('#gr-ersatz').src = b; }
  /** Zeit im Original zu einer Zeit im fertigen Video und zurück */
  const inOriginal = t => j.von + t * R.picture.speed, inResult = t => clamp((t - j.von) / R.picture.speed, 0, film.duration || 0);
  /** `s` = Zeit im Original */
  function seekTo(s) {
    if (!j) return;
    j.t = clamp(s, 0, j.info.dauer);
    if (film.hidden) fallback(); else film.currentTime = result ? inResult(j.t) : Math.min(j.t, j.info.dauer - .05);
    paintTime();
  }
  film.addEventListener('error', () => { if (!j || !film.getAttribute('src')) return; film.hidden = true; fallback(); paint(); });
  const runsAlong = () => {
    if (film.paused || !j) return;
    j.t = result ? inOriginal(film.currentTime) : film.currentTime;
    if (!result && !film.seeking && (film.currentTime >= j.bis - .02 || film.currentTime < j.von - .3)) { if (loop || film.currentTime < j.von) film.currentTime = j.von; else film.pause(); }
    paintTime();
    requestAnimationFrame(runsAlong);
  };
  film.addEventListener('ended', () => { if (!j || !loop) return; film.currentTime = result ? 0 : j.von; film.play().catch(() => {}); });
  film.addEventListener('seeked', () => { if (j && film.paused) paintTime(); });
  for (const e of ['play', 'pause']) film.addEventListener(e, () => { paintPlay(); if (e === 'play') runsAlong(); });
  function play() {
    if (!j) return;
    if (view === 'bild' && canMove()) return setMoving(!moving);
    if (view === 'bild') showView('film');
    if (film.hidden) return toast('Dieses Format kann das Fenster nicht abspielen.');
    if (!film.paused) return film.pause();
    const [a, b] = result ? [0, film.duration || 1] : [j.von, j.bis];
    if (film.currentTime >= b - .1 || film.currentTime < a - .1) film.currentTime = a;
    film.play().catch(() => {});
  }
  function paintPlay() {
    const on = moving || !film.paused, b = box.querySelector('.tei-play');
    b.classList.toggle('an', on); b.setAttribute('aria-label', on ? 'Pause' : 'Abspielen');
    $('#gr-play path').setAttribute('d', on ? HALT : GAME);
  }
  function showView(s) {
    if (s === 'bild' && (!samples || result)) return;
    if (s === 'bild') film.pause(); else setMoving(false);
    view = s;
    paintView();
  }
  const currentVersion = () => samples?.varianten[choice ?? samples.beste];
  const setPicture = (n, src) => { if (n.getAttribute('src') !== src) n.src = src; };
  function paintView() {
    const run = view === 'bild' && !!samples && !result, v = currentVersion();
    compareBox.hidden = !run; $('#gr-film').hidden = run || !j; $('#gr-leer').hidden = !!j;
    box.querySelector('.tei-play').hidden = film.hidden;
    $('#gr-lupe').disabled = !run;
    for (const b of box.querySelectorAll('#gr-schau button')) { const on = b.dataset.schau === (run ? 'bild' : 'film'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.disabled = b.dataset.schau === 'bild' && (!samples || !!result); }
    if (run) {
      setPicture($('#gr-orig'), fileUrl(v.originale[spot])); setPicture($('#gr-neu'), fileUrl(v.bilder[spot]));
      $('#gr-tag').textContent = `${mbText(samples.mb)} MB · ${v.seite}p · ${Math.round(v.fps)}`;
    }
    if (j) strip.marks(samples && !result ? samples.stellen : [], run ? spot : -1, n => { showView('bild'); toSpot(n); });
    paintTime(); paintPlay();
  }
  function toSpot(n) { spot = (n + samples.stellen.length) % samples.stellen.length; const wasMoving = moving; setMoving(false); paint(); if (wasMoving) setMoving(true); }
  function parts(x) { divider = clamp(x, 0, 100); compareBox.style.setProperty('--split', `${divider}%`); $('#gr-linie').setAttribute('aria-valuenow', Math.round(divider)); }
  /** Beim ersten Mal fährt die Linie von rechts in die Mitte: So sieht man, dass zwei Bilder da sind. */
  function sweepIn() {
    if (calm()) return parts(50);
    const t0 = performance.now(), n = sweepIn.nr = (sweepIn.nr || 0) + 1;
    (function advance(t) { if (n !== sweepIn.nr) return; const k = clamp((t - t0) / 900, 0, 1); parts(100 - 50 * (1 - (1 - k) ** 4)); if (k < 1) requestAnimationFrame(advance); })(t0);
  }
  // Lupe: x, y = Punkt der Bühne (0 bis 1), der beim Vergrößern stehen bleibt
  const lens = { z: 1, x: .5, y: .5 };
  function lensOpen(z, ev) {
    z = clamp(z, 1, 12);
    if (z < 1.04) z = 1;
    if (ev && z > 1) { // die Stelle unter der Maus bleibt unter der Maus
      const r = compareBox.getBoundingClientRect(), s = [(ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height];
      ['x', 'y'].forEach((k, i) => { const p = lens[k] + (s[i] - lens[k]) / lens.z; lens[k] = clamp((s[i] - p * z) / (1 - z), 0, 1); });
    }
    lens.z = z;
    paintLens();
  }
  function paintLens() {
    compareBox.style.setProperty('--lupe', lens.z); compareBox.style.setProperty('--ox', `${lens.x * 100}%`); compareBox.style.setProperty('--oy', `${lens.y * 100}%`);
    compareBox.classList.toggle('nah', lens.z > 1);
    const b = $('#gr-lupe');
    b.setAttribute('aria-pressed', lens.z > 1); b.classList.toggle('an', lens.z > 1);
    b.textContent = lens.z > 1 ? `${fmtNum(lens.z, lens.z % 1 ? 1 : 0)}×` : 'Lupe';
  }
  /** Ein Bildpunkt des Ergebnisses in voller Größe wäre ein Bildpunkt auf dem Schirm */
  const fullSize = () => { const v = $('#gr-orig'), r = compareBox.getBoundingClientRect(); return Math.max(2, v.naturalWidth / Math.max(1, Math.min(r.width, r.height * v.naturalWidth / v.naturalHeight)) / (window.devicePixelRatio || 1)); };
  {
    const line = $('#gr-linie');
    compareBox.addEventListener('pointerdown', ev => {
      if (ev.button) return;
      sweepIn.nr = (sweepIn.nr || 0) + 1;
      const r = compareBox.getBoundingClientRect(), grip = ev.clientX - r.left - divider / 100 * r.width;
      if (lens.z > 1 && Math.abs(grip) > 22) { // vergrößert: neben der Linie wird das Bild verschoben, die Linie bleibt stehen
        const x0 = ev.clientX, y0 = ev.clientY, from = { ...lens };
        compareBox.classList.add('schiebt');
        return drag(compareBox, ev, e => { lens.x = clamp(from.x - (e.clientX - x0) / r.width / (lens.z - 1), 0, 1); lens.y = clamp(from.y - (e.clientY - y0) / r.height / (lens.z - 1), 0, 1); paintLens(); }, () => compareBox.classList.remove('schiebt'));
      }
      const onDrag = e => parts((e.clientX - r.left - (lens.z > 1 ? grip : 0)) / r.width * 100);
      onDrag(ev);
      drag(compareBox, ev, onDrag);
    });
    compareBox.addEventListener('wheel', ev => { ev.preventDefault(); lensOpen(lens.z * (ev.deltaY < 0 ? 1.25 : .8), ev); }, { passive: false });
    line.addEventListener('keydown', ev => { const by = { ArrowLeft: -2, ArrowRight: 2, Home: -100, End: 100 }[ev.key]; if (by) { ev.preventDefault(); ev.stopPropagation(); sweepIn.nr = (sweepIn.nr || 0) + 1; parts(divider + by); } });
  }

  // ───────── Bewegter Vergleich ─────────
  // Links läuft das Original an derselben Stelle mit, rechts die Probe. Beide sind nur eine Sekunde lang und laufen im Kreis.
  const canMove = () => !!samples?.orte && !!currentVersion()?.film && !result && !R.altered;
  const ready = v => new Promise((ok, bad) => {
    if (v.error) return bad();
    if (v.readyState >= 2 && !v.seeking) return ok();
    const timer = setTimeout(() => end(bad), 5000), works = () => { if (v.readyState >= 2 && !v.seeking) end(ok); }, onError = () => end(bad);
    const end = fn => { clearTimeout(timer); for (const e of ['seeked', 'loadeddata', 'canplay']) v.removeEventListener(e, works); v.removeEventListener('error', onError); fn(); };
    for (const e of ['seeked', 'loadeddata', 'canplay']) v.addEventListener(e, works);
    v.addEventListener('error', onError);
  });
  async function setMoving(on) {
    const n = setMoving.nr = (setMoving.nr || 0) + 1;
    if (!on) { if (!moving) return; moving = false; va.pause(); vb.pause(); compareBox.classList.remove('playing'); return paintPlay(); }
    if (!canMove()) return;
    const [from, long, im] = samples.orte[Math.min(spot, samples.orte.length - 1)];
    moving = true;
    paintPlay();
    setPicture(va, fileUrl(j.pfad)); setPicture(vb, fileUrl(currentVersion().film));
    let firstOne = true;
    /** Eine Runde: beide an den Anfang der Stelle, erst loslaufen, wenn beide bereit sind. Sonst hinkt eins die ganze Runde hinterher. */
    (async function round() {
      va.pause(); vb.pause();
      va.currentTime = from; vb.currentTime = im;
      va.playbackRate = vb.playbackRate = pace;
      try { await Promise.all([ready(va), ready(vb)]); } catch { if (n === setMoving.nr) { setMoving(false); toast('Dieses Format kann das Fenster nicht abspielen. Die Standbilder stimmen trotzdem.'); } return; }
      if (n !== setMoving.nr) return;
      if (firstOne) { firstOne = false; compareBox.classList.add('playing'); }
      await Promise.all([va.play(), vb.play()]).catch(() => {});
      (function tick() {
        if (n !== setMoving.nr || !moving) return;
        const t = vb.currentTime - im;
        if (vb.ended || va.ended || t >= long - .03) { if (loop) return void round(); return setMoving(false); }
        const shiftS = t - (va.currentTime - from); // kleine Unterschiede über das Tempo ausgleichen, ein Sprung würde ruckeln
        va.playbackRate = pace * (1 + clamp(shiftS * 3, -.4, .4));
        j.t = from + clamp(t, 0, long);
        paintTime();
        requestAnimationFrame(tick);
      })();
    })();
  }

  // ───────── Player ─────────
  const fps = () => result?.fps || j?.info.fps || 30;
  function paintTime() {
    if (!j) return;
    const t = view === 'bild' && !result && samples && !moving ? samples.stellen[spot] : j.t;
    strip.cursor(t);
    $('#gr-tc').textContent = fmtTime(result ? film.currentTime || 0 : t);
    $('#gr-tcd').textContent = fmtTime(result ? film.duration || 0 : j.info.dauer);
  }
  /** `n` Bilder weiter; im Vergleich zur nächsten Stelle */
  function nextFrame(n) {
    if (view === 'bild' && samples && !result) return toSpot(spot + Math.sign(n));
    film.pause();
    if (result) { film.currentTime = clamp(film.currentTime + n / fps(), 0, film.duration || 0); j.t = inOriginal(film.currentTime); paintTime(); } else seekTo(j.t + n / fps());
  }
  function margin(end) { if (view === 'bild' && samples && !result) return toSpot(end ? samples.stellen.length - 1 : 0); film.pause(); seekTo(end ? j.bis - .05 : j.von); }
  function setSpeed(x) { pace = x; for (const v of [film, va, vb]) v.playbackRate = v.defaultPlaybackRate = x; $('#gr-tempo').textContent = `${String(x).replace('.', ',')}×`; }
  const faster = d => { const T = Playback.SPEEDS; setSpeed(T[clamp(T.indexOf(pace) + d, 0, T.length - 1)]); };
  const paintLoop = () => box.querySelector('[data-tu=schleife]').setAttribute('aria-pressed', loop);
  function photo() { if (j) snapshot(result ? { path: result.pfad, t: film.currentTime, fps: fps() } : { path: j.pfad, t: j.t, fps: fps() }); }
  const stage = $('#gr-buehne'), isFull = () => document.fullscreenElement === stage;
  async function full() { if (document.fullscreenElement) return document.exitFullscreen(); if (j) try { await stage.requestFullscreen(); } catch { toast('Vollbild ging gerade nicht. Bitte noch einmal versuchen.'); } }
  { // im Vollbild verschwindet die Leiste beim Abspielen nach kurzer Zeit
    let timer = 0;
    const wake = () => { clearTimeout(timer); stage.classList.remove('ruhig'); if (isFull()) timer = setTimeout(() => { if (isFull() && (moving || !film.paused) && !stage.querySelector('input:active')) stage.classList.add('ruhig'); }, 2500); };
    stage.addEventListener('pointermove', wake); document.addEventListener('fullscreenchange', wake); film.addEventListener('play', wake);
    box.querySelector('.gr-schau').addEventListener('dblclick', ev => { if (j && !ev.target.closest('.gr-leer, .cmp-div')) full(); });
  }

  // ───────── Rechte Seite ─────────
  const PAGES = [2160, 1440, 1080, 900, 720, 540, 480, 360], GUESSES = [240, 144, 120, 90, 60, 50, 30, 25, 24, 15];
  const picturesText = v => `${v.seite}p · ${Math.round(v.fps)} Bilder/s`;
  function fixedHtml() {
    const short = Math.min(j.info.breite, j.info.hoehe), full = Math.round(j.info.fps * 100) / 100, pages = [short, ...PAGES.filter(s => s < short)], chance = [full, ...GUESSES.filter(r => r < full - .5)];
    const fixed = request(), o = (v, on, t) => `<option value="${v}"${v === on ? ' selected' : ''}>${t}</option>`;
    return `<div class="gr-fest"><label><span>Auflösung</span><select data-fest="seite" aria-label="Auflösung">${o(0, fixed.seite, 'Automatik')}${pages.map(s => o(s, fixed.seite, s === short ? `${s}p (Original)` : `${s}p`)).join('')}</select></label>
      <label><span>Bilder/s</span><select data-fest="fps" aria-label="Bilder je Sekunde">${o(0, fixed.fps, 'Automatik')}${chance.map(f => o(f, fixed.fps, f === full ? `${fmtNum(f, f % 1 ? 2 : 0)} (Original)` : f)).join('')}</select></label></div>`;
  }
  function versionsHtml() {
    const l = samples.varianten, sel = choice ?? samples.beste, highest = Math.max(...l.map(v => qualityAt(v, W.mb).mittel));
    return `<div class="gr-fassungen${fresh ? '' : ' alt'}" role="radiogroup" aria-label="Fassung">${l.map((v, i) => {
      const g = qualityAt(v, W.mb), on = i === sel;
      return `<button type="button" role="radio" data-v="${i}" aria-checked="${on}" tabindex="${on ? 0 : -1}" class="${on ? 'on' : ''}"><i class="gr-aus" style="background-image:url(&quot;${esc(fileUrl(v.bilder[spot]).replace(/"/g, '%22'))}&quot;)"></i>
        <span><b>${picturesText(v)}</b><small>${word(g)}${i === samples.beste && l.length > 1 && v.fps > 45 && highest > g.mittel + 2 ? ', dafür flüssig' : ''}${i === samples.beste && l.length > 1 ? '<em>Empfohlen</em>' : ''}</small></span><output title="Gemessen am Original, 100 ist nicht zu unterscheiden. Schwächste Stelle: ${Math.round(g.schwach)}">${Math.round(g.mittel)}</output></button>`;
    }).join('')}</div>`;
  }
  /** Die nackten Zahlen zur gewählten Fassung */
  function numbersHtml() {
    const v = currentVersion(), g = qualityAt(v, W.mb), k = Math.min(space(W.mb), v.deckel_k || Infinity), total = (k + samples.ton_k) * 125 * samples.laenge;
    const l = [['Bitrate Bild', guess(k * 1000)], ['Bitrate Ton', samples.ton_k ? `${samples.ton_k} kbit/s` : 'kein Ton'], ['Bits je Bildpunkt', fmtNum(k * 1000 / (v.breite * v.hoehe * v.fps), 3)], ['Qualitätsstufe', fresh ? `etwa CQ ${Math.round(v.stufe)}` : '…'],
      ['VMAF im Schnitt', fmtNum(g.mittel)], ['Schwächste Sekunde', fmtNum(g.schwach)], ['Bildgröße', `${v.breite}×${v.hoehe}`], ['Dateigröße', `etwa ${fmtBytes(total)}`]];
    return `<details class="gr-zahlen"${W.zahlen ? ' open' : ''}><summary>Alle Zahlen</summary><dl>${l.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl></details>`;
  }
  const waitingHtml = sentence => `<div class="gr-fassungen wartet" aria-hidden="true">${'<div><i class="gr-aus"></i><span><b></b><small></small></span></div>'.repeat(3)}</div><p class="hint">${sentence}</p>`;
  const adviceHtml = (short, sentence, button = '', kind = '') => `<div class="gr-rat" data-art="${kind}"><b>${short}</b><p>${sentence}</p>${button}</div>`;
  const shorter = s => `<button type="button" class="btn small" data-kurz="${s}">Letzte ${s} s nehmen</button>`;
  function advice() {
    if (!plan || !j) return '';
    const v = currentVersion();
    if (plan.art === 'zu_lang') return adviceHtml(`Zu lang für ${mbText(W.mb)} MB`, 'Nimm ein kürzeres Stück oder schieb die Größe nach rechts.', plan.besser ? shorter(plan.besser) : '', 'matsch');
    if (plan.art === 'original' || plan.art === 'umpacken') return adviceHtml('Passt schon', `Das Video ist mit ${fmtBytes(plan.bytes)} kleiner als deine Größe. Das Bild bleibt, wie es ist.`);
    if (!v) return '';
    const g = qualityAt(v, W.mb), tight = (g.mittel + g.schwach) / 2 < 62, enough = v.deckel_k && space(W.mb) > v.deckel_k * 1.15;
    if (tight) return adviceHtml('Das wird eng', plan.besser ? 'Für so viele Minuten ist die Größe knapp. Ein kürzeres Stück sieht viel besser aus.' : 'Schieb die Größe weiter nach rechts oder nimm ein kürzeres Stück.', plan.besser ? shorter(plan.besser) : '', 'matsch');
    if (enough) return adviceHtml(`Etwa ${mbText(Math.ceil((v.deckel_k + samples.ton_k) * samples.laenge / 7840))} MB reichen`, 'Mehr macht das Bild hier nicht mehr besser. Die Datei wird dann von selbst kleiner.');
    return '';
  }
  function doneHtml() {
    const saves = Math.round((1 - result.bytes / (before() * 1e6)) * 100), m = result.messung;
    const measured = m ? `<p class="gr-gemessen"><b>${fmtNum(m.mittel)}</b><span>${word(m)}. Schwächste Sekunde ${fmtNum(m.schwach)}, jedes Bild geprüft.</span></p>` : result.misst ? '<p>Wird nachgemessen …</p>' : result.messbar ? '<button type="button" class="btn small" data-tu="messen">Bild nachmessen</button>' : '';
    return `<div class="gr-fertig"><h3>Fertig</h3><p class="gr-klein"><b>${fmtBytes(result.bytes)}</b>${saves > 0 ? `<span>${saves} % kleiner</span>` : ''}</p><p>${result.text || ''}</p>${measured}<p>${result.kopiert ? 'Liegt in der Zwischenablage. Mit Strg+V einfügen.' : 'Gespeichert.'}</p>
      ${result.messbar ? '<button type="button" class="btn" data-tu="gross" title="Original und Ergebnis nebeneinander abspielen, mit allen Werkzeugen">Im großen Vergleich ansehen</button>' : ''}<button type="button" class="btn" data-tu="ziehen" title="Maustaste gedrückt halten und zum Beispiel nach Discord ziehen">Herausziehen</button><button type="button" class="btn" data-tu="zeigen">Im Ordner zeigen</button>${L.replaceable([j]).length ? '<button type="button" class="btn" data-tu="ersetzen" title="Das Ergebnis bekommt Namen und Platz des Originals">Original ersetzen …</button>' : ''}<button type="button" class="btn" data-tu="kopieren">In die Zwischenablage</button><button type="button" class="btn ghost" data-tu="zurueck">Zurück zur Auswahl</button></div>`;
  }
  function paintTabs(next = false) {
    const n = $('#gr-seite'), done = gr.dataset.stand === 'fertig';
    $('#gr-reiter').hidden = done;
    for (const b of box.querySelectorAll('#gr-reiter button')) { const on = b.dataset.reiter === W.reiter; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; b.classList.toggle('eigen', R.isOwn(b.dataset.reiter)); }
    const tab = done ? 'fertig' : W.reiter;
    if (next || n.dataset.seite !== tab) { n.dataset.seite = tab; n.dataset.html = ''; n.innerHTML = tab === 'fertig' || tab === 'fassung' ? '' : `${R.html(tab)}<button type="button" class="btn ghost small gr-zurueck" data-tu="vorgabe">Alles auf Automatik</button>`; n.scrollTop = 0; }
    if (tab === 'fertig' || tab === 'fassung') return tab;
    R.fillForm(n);
    n.querySelector('.gr-zurueck').hidden = !R.isOwn(tab);
  }
  function paintRight() {
    const n = $('#gr-seite'), status = gr.dataset.stand;
    if (!j) return;
    $('#gr-wahl').inert = status === 'laeuft';
    const tab = paintTabs();
    if (!tab) return;
    const focused = n.contains(document.activeElement) && document.activeElement.dataset;
    if (focused?.fest && document.activeElement.matches(':open')) return; // eine offene Auswahl nicht wegzeichnen
    let html;
    if (tab === 'fertig') html = doneHtml();
    else {
      html = plan?.fehler ? adviceHtml('Das geht so nicht', plan.fehler, '', 'matsch') : samples ? versionsHtml() + advice() + numbersHtml() : plan && plan.art !== 'rechnen' ? advice()
        : plan && (plan.ohne || fresh) ? adviceHtml(picturesText(plan), 'Vergleichsbilder gehen bei diesem Video nicht. Die beste Fassung wird beim Rechnen gesucht.')
        : waitingHtml(taken() && !run ? 'Die Vergleichsbilder kommen, sobald die laufende Arbeit fertig ist. Starten kannst du schon.' : run ? '' : 'Dein Video wird gerade in mehreren Fassungen ausprobiert.');
      html = fixedHtml() + html;
    }
    if (n.dataset.html === html) return;
    n.dataset.html = html; n.innerHTML = html;
    if (focused) n.querySelector(focused.v !== undefined ? '[role=radio][aria-checked=true]' : focused.fest ? `[data-fest=${focused.fest}]` : focused.tu ? `[data-tu=${focused.tu}]` : 'button, select')?.focus();
  }

  // ───────── Alles zeichnen ─────────
  function paint() {
    const status = gr.dataset.stand, l = j?.info.dauer || 0;
    if (j) {
      strip.show({ duration: l, von: j.von, bis: j.bis });
      for (const b of box.querySelectorAll('#gr-stueck button')) { const s = +b.dataset.s, on = j.stueck === s; b.hidden = s >= l - .5; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
      $('#gr-zeit').textContent = j.bis - j.von > l - .06 ? '' : `${fmtTime(j.von, 1)} – ${fmtTime(j.bis, 1)} · ${fmtNum(j.bis - j.von)} s`;
    }
    box.querySelector('.gr-band').classList.toggle('fest', status === 'laeuft' || status === 'fertig');
    $('#gr-streifen').inert = $('#gr-stueck').inert = status === 'laeuft' || status === 'fertig';
    paintRuler(); paintRight(); paintView();
    const measuring = $('#gr-misst'), on = !!measureNow.on && !!j && !run && !result;
    measuring.hidden = !on;
    if (on) measuring.lastElementChild.textContent = 'Wird ausprobiert …';
    const go = $('#gr-los'), sentence = $('#gr-los-text'), fits = plan && (plan.art === 'original' || plan.art === 'umpacken'), copied = W.datei.kopieren, st = L.batch, pending = L.pending(), several = st ? st.n > 1 : pending.length > 1, where = copied ? 'landet in der Zwischenablage' : W.datei.ort === 'ordner' ? 'wird gespeichert' : 'landet neben dem Original';
    const computing = status === 'laeuft' && run.anteil !== null, percent = $('#gr-prozent');
    percent.hidden = !computing; go.hidden = computing; // Pause und Abbrechen stehen dann unten in der Leiste
    if (computing) percent.textContent = `${Math.round(run.anteil * 100)} %`;
    go.classList.toggle('stop', !!st);
    go.textContent = !j ? 'Videos auswählen' : st ? 'Abbrechen' : several ? pending.some(e => e.eigen) ? `Alle ${pending.length} kleiner machen` : `Alle ${pending.length} auf ${mbText(W.mb)} MB` : status === 'fertig' ? pending.length ? 'Nächstes Video' : 'Weitere Videos' : fits ? 'Kopieren' : `Auf ${mbText(W.mb)} MB bringen`;
    go.disabled = !!j && !st && !several && status === 'offen' && (!!plan?.fehler || plan?.art === 'zu_lang');
    sentence.textContent = !j ? '' : st ? `${st.n > 1 ? `${st.nr} von ${st.n} · ` : ''}${st.stop ? 'wird angehalten' : computing ? run.anteil > .985 ? 'Feinschliff an der Größe' : 'wird gerade gerechnet' : run ? 'wartet, bis die laufende Arbeit fertig ist' : 'wird gerade gerechnet'}` : status === 'fertig' && !several ? '' : several ? copied ? 'landen zusammen in der Zwischenablage' : W.datei.ort === 'ordner' ? 'werden gespeichert' : 'landen neben den Originalen' : where;
    $('#gr-nur').hidden = !j || !!st || !several || status !== 'offen' || !!plan?.fehler || plan?.art === 'zu_lang';
    const scopeRow = $('#gr-fuer');
    scopeRow.hidden = L.all.length < 2 || !j;
    for (const b of scopeRow.children) { const on = (b.dataset.fuer === 'eins') === !!j?.eigen; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.disabled = status === 'laeuft'; }
    gr.classList.toggle('mit-liste', L.all.length > 0);
  }
  // ───────── Los ─────────
  async function go(only = null) {
    if (!j) return pick();
    if (L.batch) return L.halt();
    const pending = L.pending(), l = only ? [only] : pending.length > 1 ? pending : result ? [] : [j];
    if (!l.length) return pending.length ? show(pending[0]) : pick();
    if (W.datei.ort === 'ordner' && !W.datei.ordner && !await folder()) return;
    if (only && only.stand === 'fertig') Object.assign(only, { stand: 'offen', ergebnis: null });
    film.pause(); setMoving(false);
    clearTimeout(timer2);
    if (measureNow.on) call('proben_ab').catch(() => {});
    L.runList(l);
  }
  /** Angaben zum fertigen Video, wie sie rechts stehen. */
  async function resultOf(e, path, planControls) {
    const info = await call('info', { pfad: path }).catch(() => null), R2 = SizeControls.forFolder({ ...L.settingsFor(e), bild: e.bild });
    R2.info = e.info;
    return { pfad: path, bytes: info?.groesse || 0, fps: info?.fps, kopiert: L.batch?.n === 1 && W.datei.kopieren, messbar: !!info && pathKey(path) !== pathKey(e.pfad) && !R2.altered, plan: planControls,
      text: info ? `${Math.min(info.breite, info.hoehe)}p · ${Math.round(info.fps)} Bilder/s · ${{ h264: 'H.264', av1: 'AV1', hevc: 'HEVC' }[info.codec] || info.codec.toUpperCase()}` : '' };
  }
  /** Gemerkte Ergebnisse vom letzten Mal kennen nur Pfad und Größe. Ist die Datei weg, steht das Video wieder offen da. */
  async function complete(e) {
    const fits = await invoke('file_exists', { path: e.ergebnis.pfad }).catch(() => true);
    if (!fits) { Object.assign(e, { stand: 'offen', ergebnis: null }); L.paint(); if (j === e) show(e); return; }
    e.ergebnis = await resultOf(e, e.ergebnis.pfad, { ...L.request(e, false), wahl: null });
    if (j === e) { result = e.ergebnis; paint(); }
  }
  L.connect({
    show, mbText, only: e => go(e), result: resultOf,
    started(e) { if (j !== e) return paint(); film.pause(); setMoving(false); run = L.batch.jetzt; result = null; gr.dataset.stand = 'laeuft'; showView(samples ? 'bild' : 'film'); paint(); },
    progressed(x) { if (run === x || !x.gesehen) { x.gesehen = true; paint(); } }, // einmal auch bei einem anderen Video: Der Hinweis rechts ändert sich
    painted() { if (currentArea === 'groesse' && !L.batch) paint(); }, // „Alle 12 auf 10 MB“ zählt nur, was auch passt
    done(e) {
      if (j !== e) return paint();
      run = null;
      if (!e.ergebnis) { gr.dataset.stand = 'offen'; paint(); if (!fresh && !L.batch) measureNow(); return; }
      result = e.ergebnis;
      gr.dataset.stand = 'fertig';
      view = 'film';
      loadFilm(result.pfad);
      j.t = j.von;
      paint();
      if (L.batch?.n > 1) return;
      if (currentArea === 'groesse') film.play().catch(() => {});
      if (result.messbar && state.tools?.vmaf_cuda !== false && (e.bis - e.von) * (result.fps || 60) <= MEASURE_UP_TO) measure();
    },
    finished() { paint(); if (j && !result && !fresh) measureNow(); },
  });
  /** Das fertige Video Bild für Bild mit dem Original vergleichen. */
  async function measure() {
    const e = result;
    if (!e?.messbar || e.misst || e.messung) return;
    e.misst = true; paint();
    try { e.messung = await call('nachmessen', { ...e.plan, ergebnis: e.pfad }); } catch (x) { e.messbar = false; if (!/bgebrochen/.test(x)) log(j?.info.name || '', `Nachmessen: ${x}`); }
    e.misst = false;
    if (result === e) paint();
  }
  function large() {
    const e = result, from = j.von, s = R.picture.speed, seconds = e.messung?.sekunden || [];
    film.pause();
    openCompare({ a: j.pfad, b: e.pfad, fpsA: j.info.fps || 30, map: t => from + t * s, speed: s, sizeA: 0, sizeB: e.bytes, title: `${j.info.name} · ${Language.t(fmtBytes(e.bytes))}`, t: film.currentTime || 0, tagA: 'Original', tagB: fmtBytes(e.bytes),
      sekunden: true, scenes: seconds.length ? seconds.map((vmaf, k) => ({ start_s: k * e.messung.dauer, dauer_s: e.messung.dauer, vmaf })) : null });
  }
  async function folder() { const p = await T.dialog.open({ directory: true, defaultPath: W.datei.ordner || (j ? dirname(j.pfad) : undefined), title: 'Ordner auswählen' }); if (!p) return false; W.datei.ordner = p; remember(); paint(); return true; }
  // ───────── Bedienen ─────────
  function takePiece(s) { const l = j.info.dauer; j.stueck = s && s < l - .5 ? s : 0; j.von = j.stueck ? l - s : 0; j.bis = l; showView('film'); seekTo(j.von); changed(); }
  function take(i) { choice = i; auto = i !== samples.beste; saveChoice(); const wasMoving = moving; paint(); if (view !== 'bild') showView('bild'); if (wasMoving) setMoving(true); }
  function limit(end) { if (!j || result || run) return; const t = j.t; if (end) j.bis = clamp(t, j.von + .5, j.info.dauer); else j.von = clamp(t, 0, j.bis - .5); j.stueck = null; changed(); }
  const TU = { dazu: pick, ordnerdazu: () => L.addFolder(), nurdieses: () => go(j), ersetzen: () => L.replaceOriginals([j]), play, los: () => go(), messen: measure, gross: large, foto: photo, voll: full, lupe: () => lensOpen(lens.z > 1 ? 1 : fullSize()), zeigen: () => invoke('reveal', { path: result.pfad }), zurueck: () => changed(),
    anfang: () => margin(false), ende: () => margin(true), zurueck1: () => nextFrame(-1), vor1: () => nextFrame(1), schleife: () => { loop = !loop; paintLoop(); },
    vorgabe: () => { R.reset(W.reiter); paintTabs(true); changed(); }, ordner: folder,
    tempo: b => { const r = b.getBoundingClientRect(); menu(r.left, r.bottom + 4, Playback.SPEEDS.map(x => ({ label: `${String(x).replace('.', ',')}×${x === pace ? ' ✓' : ''}`, fn: () => setSpeed(x) })), !byMouse); },
    ziehen: () => toast('Zum Herausziehen die Maustaste gedrückt halten. Mit der Tastatur geht Kopieren (Strg+C).'),
    kopieren: () => invoke('copy_files', { paths: [result.pfad] }).then(() => toast('Liegt in der Zwischenablage. Mit Strg+V einfügen.')).catch(e => toast(e, true)) };
  box.addEventListener('click', ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    const x = b.dataset;
    if (x.fuer) { L.setOwnValues(x.fuer === 'eins'); paintTargets(); paintTabs(true); L.paint(); return changed(); }
    if (x.mb) setMb(+x.mb);
    else if (x.s) takePiece(+x.s);
    else if (x.kurz) takePiece(+x.kurz);
    else if (x.schau) showView(x.schau);
    else if (x.reiter) { W.reiter = x.reiter; remember(); paint(); }
    else if (b.closest('[data-seg-w]')) { if (W.codec !== x.v) { W.codec = x.v; remember(); auto = false; changed(); } }
    else if (x.v) take(+x.v);
    else TU[x.tu]?.(b);
  });
  box.addEventListener('input', ev => { if (R.onInput(ev)) changed(); });
  box.addEventListener('change', ev => {
    const f = ev.target.closest('[data-fest]');
    if (f) { W[f.dataset.fest] = +f.value; remember(); auto = false; choice = null; changed(); } else if (R.onInput(ev)) changed();
  });
  box.addEventListener('toggle', ev => { if (ev.target.matches?.('.gr-zahlen')) W.zahlen = ev.target.open; }, true);
  box.addEventListener('keydown', ev => { // Pfeile in Listen und Reitern, wie bei anderen Auswahlen dieser Art
    const r = ev.target.closest('[role=radio], [role=tab]'), by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[ev.key];
    if (!r || !by) return;
    ev.preventDefault(); ev.stopPropagation();
    if (r.dataset.reiter) { const l = TABS.map(x => x[0]); W.reiter = l[(l.indexOf(r.dataset.reiter) + by + l.length) % l.length]; remember(); paint(); return box.querySelector('[role=tab][aria-selected=true]').focus(); }
    take((+r.dataset.v + by + samples.varianten.length) % samples.varianten.length);
    box.querySelector('[role=radio][aria-checked=true]')?.focus();
  });
  $('#gr-mb').addEventListener('input', ev => { const v = parseFloat(ev.target.value.replace(/\s/g, '').replace(',', '.')); if (v >= .5) setMb(v); });
  $('#gr-mb').addEventListener('focus', ev => ev.target.select());
  $('#gr-mb').addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Enter' || ev.key === 'Escape') { ev.preventDefault(); ev.target.blur(); } });
  $('#gr-mb').addEventListener('blur', paintRuler);
  { // Ergebnis mit der Maus herausziehen
    let drag = null;
    box.addEventListener('pointerdown', ev => { if (ev.button === 0 && ev.target.closest('[data-tu=ziehen]')) drag = [ev.clientX, ev.clientY]; });
    window.addEventListener('pointermove', ev => { if (!drag || Math.hypot(ev.clientX - drag[0], ev.clientY - drag[1]) < 6) return; drag = null; if (ev.buttons & 1 && result) invoke('drag_files', { paths: [result.pfad] }).then(ok => { if (ok) toast('Datei abgelegt.'); }).catch(e => toast(e, true)); });
    window.addEventListener('pointerup', () => { drag = null; });
  }
  function onKey(ev) {
    if (ev.ctrlKey && !ev.altKey && ev.key.toLowerCase() === 'o') { ev.shiftKey ? L.addFolder() : L.addFiles(); return true; }
    if (ev.ctrlKey || ev.altKey || ev.metaKey || !j) return false;
    const n = ev.target.closest?.('button, input, select, summary, [role=slider]'), k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    if (n?.matches('input:not([type=range], [type=checkbox])')) return false;
    if (k === ' ') { if (n?.matches('button:not(.tei-play, .tei-griff, #gr-play), summary, select, [type=checkbox]')) return false; play(); return true; }
    if (/^Arrow(Left|Right)$/.test(k) && !n?.matches('input, select')) { const d = k === 'ArrowRight' ? 1 : -1; nextFrame(ev.shiftKey && view === 'film' ? d * fps() : d); return true; }
    const fn = { v: () => showView(view === 'bild' ? 'film' : 'bild'), z: () => { if (view === 'bild') TU.lupe(); }, x: () => { if (view === 'bild') parts(divider > 50 ? 0 : 100); }, l: TU.schleife, m: Playback.muted, f: full, F11: full, '+': () => Playback.louder(5), '-': () => Playback.louder(-5),
      ',': () => faster(-1), '.': () => faster(1), i: () => limit(false), o: () => limit(true), Home: () => margin(false), End: () => margin(true) }[k];
    if (fn && !(n?.matches('input[type=range], select') && /^(Home|End)$/.test(k))) { fn(); return true; }
    if (/^[1-9]$/.test(k) && samples?.varianten[k - 1] && !run && !result) { take(k - 1); return true; }
    if (k === 'Enter' && !n) { if (!$('#gr-los').disabled && !$('#gr-los').hidden) go(); return true; }
    return false;
  }
  addArea({ id: 'groesse', name: 'Wunschgröße', onKey,
    show() { if (!j && L.all.length) show(L.all.find(e => e.stand !== 'fertig') || L.all[0]); if (gr.dataset.stand === 'leer') paintTargets(); paint(); if (j && !fresh && !run && !result) measureNow(); },
    leave() { film.pause(); setMoving(false); if (measureNow.on) call('proben_ab').catch(() => {}); if (isFull()) document.exitFullscreen(); },
    drop: paths => L.place(paths),
    keys: [['Leertaste', 'Abspielen / Pause, auch im Vergleich'], ['V', 'Video oder Vergleich'], ['← →', 'ein Bild zurück / vor, im Vergleich andere Stelle'], ['Umschalt + ← →', 'eine Sekunde'], ['I / O', 'Bereich beginnt / endet hier'], ['X', 'im Vergleich: ganz Original oder ganz Ergebnis'], ['Z / Mausrad', 'Lupe'], ['1 / 2 / 3', 'Fassung wählen'], [', / .', 'langsamer / schneller'], ['L', 'wiederholen'], ['M, + / -', 'Ton an/aus, lauter / leiser'], ['F', 'Vollbild'], ['Eingabe', 'auf diese Größe bringen']] });
  Palette.source(() => {
    const f = cur(), p = f && (f.status === 'done' && !f.result?.discarded && f.result?.outputs?.[0] || f.path), e = (text, hints, fn) => ({ group: 'Wunschgröße', text, hints, fn });
    return [works(p) && e('Gewähltes Video auf Wunschgröße bringen …', 'MB Dateigröße Discord 10 MB klein passend', () => open(p)), e('Videos für Wunschgröße auswählen …', 'MB Dateigröße Discord 10 MB klein passend mehrere', () => { showArea('groesse'); pick(); }), e('Ordner für Wunschgröße auswählen …', 'MB Dateigröße Discord mehrere alle Videos', () => { showArea('groesse'); L.addFolder(); })].filter(Boolean);
  });
  setSpeed(1); paintLoop(); paintLens();
  $('#mode-groesse').onclick = () => { const f = cur(); if (f) open(f.path); else showArea('groesse'); };
})();
