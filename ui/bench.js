// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// Test bench: quality series, blind test, graphics card test and quality report. Further parts: bench.view.js, in Rust: src/bench.rs.
// Encoding only happens on the normal way of a job (buildJob → jobs::run_job).
'use strict';
const Bench = (() => {
  const SPEICHER = 'gpu2pass.bench.v1', LAEUFE = 'gpu2pass.cardtest.v1', REIHE = 'gpu2pass.series.v1', CODEC = { av1: 'AV1', hevc: 'HEVC', h264: 'H.264' };
  /** Per method: lowest and highest target, step, and the levels it starts with. */
  const MASS = { cvvdp: [8, 9.95, 0.01, [9.4, 9.55, 9.65, 9.7]], vmaf: [80, 99, 0.5, [90, 93, 95, 97]], ssimu2: [30, 95, 1, [50, 60, 70, 80]] };
  const wahl = { formate: ['av1'], metric: 'cvvdp', werte: {}, stelle: 'drei', sek: 6, runden: 10, art: 'bild', teil: 'reihe', ...load(SPEICHER) };
  const merke = () => store(SPEICHER, wahl);

  // ───────── Calculating (no UI, checked in tools/bench_test.mjs) ─────────
  const Rechnen = {
    /** "90, 93; 95,5" → [90, 93, 95.5], only what lies between `von` and `bis`. A comma can separate or be a decimal one: CVVDP needs two
     *  decimals ("9,55"), the others at most one, so "90,93" are two numbers there. */
    werte(text, [von, bis, schritt]) {
      const teile = String(text).match(schritt < 0.1 ? /\d+(?:[.,]\d{1,3})?/g : /\d+(?:[.,]\d(?!\d))?/g) || [];
      return [...new Set(teile.map(x => Number(x.replace(',', '.'))).filter(v => v >= von && v <= bis).map(v => Number((Math.round(v / schritt) * schritt).toFixed(2))))].sort((a, b) => a - b);
    },
    /** Size of the whole video from the sample: the picture (bytes) shrinks at the same ratio as in the tested part, the audio is added. */
    groesse: ({ bild, ton, vorher, nachher }) => vorher > 0 && nachher > 0 && bild > 0 ? bild * nachher / vorher + ton : null,
    /** Three parts of about `sek` seconds in total, spread evenly over what stays of the video. */
    stellen(segs, sek, fps, n = 3) {
      const ganz = segs.reduce((a, s) => a + s.end - s.start, 0), lang = Math.max(2, sek / n), rund = t => Math.round(t * fps) / fps;
      if (ganz <= lang * n + 1) return segs.map(s => ({ start: s.start, end: s.end }));
      const raus = [];
      for (let i = 0; i < n; i++) {
        let t = ganz * (2 * i + 1) / (2 * n);
        const s = segs.find(x => { const l = x.end - x.start; if (t < l) return true; t -= l; return false; }) || segs.at(-1);
        const a = rund(clamp(s.start + t - lang / 2, s.start, Math.max(s.start, s.end - lang))), b = Math.min(s.end, a + lang), v = raus.at(-1);
        if (!v || a >= v.end) raus.push({ start: a, end: b });
      }
      return raus;
    },
    /** How likely are at least `k` of `n` hits when guessing? */
    raten(k, n) {
      let p = 0;
      for (let i = k, c; i <= n; i++) { c = 1; for (let j = 0; j < i; j++) c = c * (n - j) / (j + 1); p += c; }
      return p / 2 ** n;
    },
    /** 'sicht' = saw the difference, 'andersrum' = saw it but took the result for the original, 'zufall' = not proven. Two-sided, 5%. */
    urteil(k, n) {
      const oben = Rechnen.raten(k, n), unten = Rechnen.raten(n - k, n), p = Math.min(1, 2 * Math.min(oben, unten));
      let noetig = null;
      for (let i = n; i > n / 2 && 2 * Rechnen.raten(i, n) <= 0.05; i--) noetig = i;
      return { art: p > 0.05 ? 'zufall' : k > n / 2 ? 'sicht' : 'andersrum', chance: oben, unten, noetig };
    },
    /** Random times over the whole length, each in its own section, then shuffled. */
    zeiten(dauer, n, zufall = Math.random) {
      const l = Array.from({ length: n }, (_, i) => dauer * (i + 0.05 + 0.9 * zufall()) / n);
      for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(zufall() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
      return l;
    },
    /** Part of at most `lang` seconds around `t` in which the original runs along without a jump (no cut in between). */
    amStueck(map, t, lang, ende, fps) {
      const gleich = x => Math.abs(map(x) - map(t) - (x - t)) < 0.02;
      const mitte = Math.round(t * fps), n = Math.round(lang * fps); // count in whole frames
      let a = mitte, b = mitte;
      while ((b + 1) / fps <= ende && b - a < n && gleich((b + 1) / fps)) b++;
      while (a > 0 && b - a < n && gleich((a - 1) / fps)) a--;
      return { von: a / fps, dauer: Math.max(0.3, (b - a) / fps) };
    },
    /** Text for a report on GitHub, always English. Only numbers, name of the card and versions. */
    kartentext(l) {
      const da = l.zeilen.filter(z => z.mal > 0), gb = b => (b / 2 ** 30).toFixed(1), alle = da.length > 0 && da.every(z => z.turbo);
      const zeile = z => `- ${CODEC[z.codec]} ${z.hoehe}p60: ${z.fehlt ? 'not supported by this card' : z.fehler ? `failed (${z.fehler})` : z.mal > 0 ? [`${z.mal.toFixed(1)}x real time`, `${z.sekunden.toFixed(1)} s`,
        z.karte?.speicher != null && `video memory in use up to ${gb(z.karte.speicher)} GB`, z.karte?.last != null && `GPU ${Math.round(z.karte.last)}% on average`, z.karte?.encoder != null && `encoder ${Math.round(z.karte.encoder)}%`, !z.turbo && 'without Turbo'].filter(Boolean).join(', ') : 'not run'}`;
      return [`Graphics card and video memory: ${l.karte.name || 'unknown'}${l.karte.speicher_gb ? `, ${l.karte.speicher_gb} GB` : ''}`, `Driver version: ${l.karte.treiber || 'unknown'}`, `GPU2Pass Open version: ${l.karte.version}`,
        `Which formats worked? ${[...new Set(da.map(z => CODEC[z.codec]))].join(', ') || 'Nothing worked'}`, `Did Turbo run? ${alle ? 'Yes' : da.some(z => z.turbo) ? 'Partly' : 'No'}`, '',
        'Your result:', 'Built-in card test with generated clips (14 s each, CVVDP 9.55). Real videos give different numbers, and short clips run slower than long ones.', ...l.zeilen.map(zeile), ''].join('\n');
    },
    /** Bytes of the video track per slice → bitrate around second `t`, averaged over `breit` seconds; null = nothing there. */
    rate(d, t, breit) {
      d.summe ||= d.teile.reduce((l, b) => (l.push(l.at(-1) + b), l), [0]);
      const bis = x => { const y = Math.min(d.teile.length, Math.max(0, x / d.schritt)), i = Math.min(Math.floor(y), d.teile.length - 1); return d.summe[i] + (d.summe[i + 1] - d.summe[i]) * (y - i); };
      const a = Math.max(0, t - breit / 2), b = Math.min(d.dauer, t + breit / 2);
      return b - a > 1e-6 ? (bis(b) - bis(a)) * 8 / (b - a) : null;
    },
  };
  /** Bitrate over time and byte counts of a file (src/bench/bitrate.rs). A new request `fuer` the same purpose stops the old one. */
  const bitrate = (pfad, fuer) => modul('bench', 'bitrate', { pfad, fuer });
  /** Level with the name of its method: "CVVDP 9,55", "VMAF 93". */
  const stufeText = (metric, wert) => `${MESSARTEN[metric]?.[1] || 'VMAF'} ${metric === 'cvvdp' ? de(wert, 2) : String(wert).replace('.', ',')}`;
  const zahl = v => Sprache.en ? String(v) : String(v).replace('.', ',');
  const fertigeDateien = () => state.files.filter(canCompare);

  // ───────── Area ─────────
  const bereich = Object.assign(document.createElement('main'), { className: 'ansicht', id: 'ansicht-bench', hidden: true });
  $('#ansicht-mediathek').after(bereich);
  const TEILE = { reihe: 'Qualitätsreihe', blind: 'Blindtest', karte: 'Grafikkarte testen' };
  /** On the left comes the question that a part answers, below it in small print its name. */
  const FRAGE = { reihe: 'Welche Qualität reicht mir?', blind: 'Sehe ich den Unterschied?', karte: 'Wie schnell ist meine Grafikkarte?' };
  const wegweiser = k => `<button data-teil="${k}" title="${TEILE[k]}"><b>${FRAGE[k]}</b><span>${TEILE[k]}</span></button>`;
  const kopf = (teil, text) => `<h2>${FRAGE[teil]}</h2><p class="ps-text">${text}</p>`;
  /** Empty state: says what is missing and leads there. art = video (choose a file) | reihe (make samples first). */
  const leer = (text, art = 'video') => `<div class="ps-leer"><p>${text}</p><button class="btn" data-leer="${art}">${art === 'video' ? 'Video auswählen' : 'Zur Qualitätsreihe'}</button></div>`;
  bereich.innerHTML = `<div class="ps">
    <nav class="ps-teile" aria-label="Prüfung"><div data-gruppe="proben"><h3>Ausprobieren</h3>${Object.keys(TEILE).map(wegweiser).join('')}</div><div data-gruppe="genau"><h3>Genauer hinsehen</h3></div></nav>
    <div class="ps-inhalt">
    <section data-ps="reihe">
      ${kopf('reihe', 'Verkleinert ein kurzes Stück deines Videos in mehreren Qualitätsstufen. Danach siehst du, wie groß das ganze Video damit etwa wird, und kannst die Stufen vergleichen.')}
      <div class="ps-wahl">
        <div class="row"><span>Video</span><select id="ps-datei" aria-label="Video" translate="no"></select><button class="btn small" id="ps-datei-dazu" data-leer="video">Video auswählen</button></div>
        <div class="row"><span>Formate</span><span class="ps-formate">${Object.entries(CODEC).map(([k, n]) => `<label><input type="checkbox" data-format="${k}"> ${n}</label>`).join('')}</span></div>
        <div class="row" title="CVVDP achtet auch auf Farbe und Flackern, SSIMULACRA 2 macht schnelle Spiele viel größer"><span>Qualität messen mit</span><div class="seg tight" id="ps-mess" role="group" aria-label="Qualität messen mit">${Object.keys(MASS).map(k => `<button data-v="${k}">${verfahren({ metric: k })}</button>`).join('')}</div></div>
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
      ${kopf('karte', 'Misst, wie schnell deine Karte Videos verkleinert. Das dauert etwa eine halbe bis eine Minute. Schließe vorher Spiele und Aufnahmen.')}
      <p class="hint" title="Gemessen werden AV1, HEVC und H.264 in 1080p60 und 1440p60 mit dem Turbo.">Das Testvideo ist künstlich. Echte Videos ergeben andere Zahlen, lange laufen meist schneller.</p>
      <div class="ps-los"><button class="btn primary" id="ps-karte-los"></button><span class="hint" id="ps-karte-text"></span></div>
      <div id="ps-karte"></div>
    </section></div></div>`;
  bereich.addEventListener('click', ev => { const b = ev.target.closest('[data-leer]'); if (b) b.dataset.leer === 'video' ? $('#btn-add').click() : zeigeTeil(b.dataset.leer); });
  // Behind the comparison the tab key must not lead here (app.js only blocks its own areas)
  new MutationObserver(() => { bereich.inert = !$('#cmp').hidden; }).observe($('#cmp'), { attributeFilter: ['hidden'] });
  let offen = false;
  /** Further part (bench.view.js): its own section and what is drawn when it opens. */
  const zusatz = {};
  function neuerTeil(id, name, frage, male) {
    TEILE[id] = name;
    FRAGE[id] = frage;
    zusatz[id] = male;
    const s = document.createElement('section');
    s.dataset.ps = id;
    s.hidden = true;
    bereich.querySelector('.ps-teile [data-gruppe=genau]').insertAdjacentHTML('beforeend', wegweiser(id));
    bereich.querySelector('.ps-inhalt').append(s);
    return s;
  }
  function zeigeTeil(teil) {
    if (!TEILE[teil]) teil = 'reihe';
    if (wahl.teil !== teil && blind.lauf) blindEnde();
    wahl.teil = teil;
    merke();
    for (const s of bereich.querySelectorAll('[data-ps]')) s.hidden = s.dataset.ps !== teil;
    for (const b of bereich.querySelectorAll('[data-teil]')) { const an = b.dataset.teil === teil; b.classList.toggle('on', an); b.setAttribute('aria-pressed', an); }
    ({ reihe: maleReihe, blind: maleBlind, karte: maleKarte, ...zusatz })[teil]();
  }
  const geheZu = teil => { if (cmp.open) closeCompare(); zeigeTeil(teil); zeigeAnsicht('bench'); };
  bereich.querySelector('.ps-teile').addEventListener('click', ev => { const b = ev.target.closest('[data-teil]'); if (b) zeigeTeil(b.dataset.teil); });
  neueAnsicht({ id: 'bench', name: 'Prüfstand', symbol: 'M4 16a8 8 0 1116 0M12 16l3.5-5M4 20h16', zeigen: () => { offen = true; reiheHolen(); zeigeTeil(wahl.teil); }, verlassen: () => { offen = false; if (blind.lauf) blindEnde(); }, taste: ev => blindTaste(ev) });

  /** Starts a job of the test bench and reports every step to `neu(fertig)`. true = finished, false = cancelled. */
  async function laufen(titel, plan, ausgabe, neu) {
    const vorher = (await modul('bench', 'stand')).nr;
    const holen = async () => { const s = await modul('bench', 'stand').catch(() => null); if (s && s.nr > vorher) neu(s.fertig); };
    const uhr = setInterval(holen, 500);
    try { return !!await starteExtra({ art: 'bench', titel, ausgabe, plan }); } finally { clearInterval(uhr); await holen(); }
  }
  const besetzt = () => state.running || !!extra.jetzt || !!start.busy;

  // ───────── Quality series ─────────
  /** The last series survives a restart: the table always, the samples to compare as long as they exist (three days). */
  function reiheMerken() {
    const r = reihe;
    if (!r?.stufen.some(st => st.erg)) return;
    const { path, name, size, duration, fps, width, height, audio, start, rotation, hdr, codec } = r.info, platz = { szenen: 400 };
    store(REIHE, { zeit: r.zeit, path: r.path, info: { path, name, size, duration, fps, width, height, audio, start, rotation, hdr, codec }, segs: r.segs, alles: r.alles, bild: r.bild, ton: r.ton, zuende: r.zuende,
      stufen: r.stufen.map(({ id, codec, metric, wert, name, job, erg, fehler, turbo }) => ({ id, codec, metric, wert, name, job, erg: erg && slim(erg, platz), fehler, turbo })) });
  }
  function reiheHolen() {
    const r = load(REIHE);
    if (reihe || !r?.info || !Array.isArray(r.stufen) || !Array.isArray(r.segs)) return;
    reihe = { ...r, f: null, laeuft: false, alt: true };
    for (const st of reihe.stufen) st.erg?.outputs?.[0] ? invoke('file_exists', { path: st.erg.outputs[0] }).then(da => { st.weg = !da; if (offen && wahl.teil === 'reihe') maleReihe(); }).catch(() => {}) : 0;
    invoke('file_exists', { path: r.path }).then(da => { reihe.originalWeg = !da; if (offen && wahl.teil === 'reihe') maleReihe(); }).catch(() => {});
  }
  const zeigbar = st => !!st.erg?.smart && !st.weg && !reihe.originalWeg;
  let reihe = null; // { f, path, info, segs, stufen: [{ id, codec, metric, wert, job, erg, fehler, turbo }], alles, bild, ton (bytes), laeuft, zuende }
  /** Bytes of picture and audio in what stays of the video, the audio as it will be afterwards. First from the header of the file … */
  function bytesVon(f, C) {
    const bleibt = keptLen(f), alles = f.info.size * bleibt / (f.info.duration || 1), ton = Math.min(alles * 0.9, f.info.audio.reduce((a, t) => a + (t.bitrate || 0), 0) * bleibt / 8);
    return { alles, bild: alles - ton, ton: tonNachher(f, C, ton, bleibt) };
  }
  const tonNachher = (f, C, ton, bleibt) => ({ copy: ton, none: 0 })[C.audio.mode] ?? C.audio.bitrate_k * 1000 * Math.min(1, f.info.audio.length) * bleibt / 8;
  /** … then exactly, counted from the packets of the file (MKV often does not state the bitrate of the audio). */
  async function bytesGenau(r, f, C) {
    const segs = clone(f.segs), bleibt = keptLen(f), d = await bitrate(f.path, 'reihe');
    Object.assign(r, { bild: segs.reduce((a, s) => a + (Rechnen.rate(d, (s.start + s.end) / 2, s.end - s.start) || 0) * (s.end - s.start) / 8, 0), ton: tonNachher(f, C, d.ton * bleibt / (d.dauer || 1), bleibt) });
    if (offen && wahl.teil === 'reihe') maleReihe();
  }
  function stueck(f) {
    const fps = f.info.fps || 30, sek = clamp(wahl.sek, 3, 60);
    if (wahl.stelle !== 'zeiger') return Rechnen.stellen(f.segs, sek, fps);
    const a = Math.round(clamp(cur() === f ? state.cursor : 0, 0, Math.max(0, f.info.duration - sek)) * fps) / fps;
    return [{ start: a, end: Math.min(f.info.duration, a + sek) }];
  }
  /** What a level changes in the settings. CVVDP and SSIMULACRA 2 only work with Turbo. */
  function stelleEin(C, st) {
    C.mode = 'smart';
    C.video.codec = st.codec;
    Object.assign(C.smart, { target: 'vmaf', metric: st.metric, [st.metric]: st.wert }, st.metric !== 'vmaf' && { turbo: true, adaptive: true });
  }
  /** Why this file cannot be measured like this, otherwise ''. The engine would quietly take VMAF, and the levels would be wrong. */
  function geht(f, metric) {
    const C = clone(pickJob(cfg(f)));
    stelleEin(C, { codec: formate()[0] || 'av1', metric, wert: MASS[metric][3][0] });
    return metric === 'ssimu2' && f.info.hdr ? 'SSIMULACRA 2 geht hier nur bei SDR.' : metric === 'cvvdp' && f.info.fps > 245 ? 'CVVDP geht hier nur bis 240 Bilder je Sekunde.'
      : messart(C) !== metric ? 'Mit UHQ, eigenen Encoder-Angaben oder fester Regelung geht nur VMAF.' : '';
  }
  /** Job for one level: the current settings of the file, only format and target changed. Output as with a "Probe". */
  function stufenJob(f, segs, st, ausgabe) {
    const C = clone(pickJob(cfg(f)));
    stelleEin(C, st);
    const job = buildJob({ ...f, custom: C, segs });
    Object.assign(job, { id: 'reihe', output: `${ausgabe}.${C.out.container}`, segments: segs, join: true, overwrite: true, on_exists: 'overwrite', replace: false, delete_original: false, original_nach: '', fallback_output: '', only_smaller: false, keep_time: false });
    Object.assign(job.smart, { report: false, keep_work: false });
    // No audio: its pieces are up to 21 ms longer than the picture, so from the second place on, sample and original would be frames apart
    job.audio.mode = 'none';
    job.subs = false;
    return job;
  }
  /** Chosen formats that this card can do. If it can do none of them, the best one it can. */
  const formate = () => { const c = Object.keys(CODEC).filter(k => wahl.formate.includes(k)), da = c.filter(codecDa); return da.length || !c.length ? da : [codecFuer('av1')].filter(codecDa); };
  const werteText = m => wahl.werte[m]?.trim() || MASS[m][3].map(zahl).join('  ');
  const plan = () => { const m = wahl.metric, w = Rechnen.werte(werteText(m), MASS[m]), c = formate(); return c.flatMap(codec => w.map(wert => ({ codec, metric: m, wert }))); };
  const HOECHSTENS = 12;
  async function reiheStarten() {
    const f = cur(), stufen = plan();
    if (!f || besetzt() || !stufen.length || stufen.length > HOECHSTENS || geht(f, wahl.metric)) return;
    const segs = stueck(f), nr = Date.now(), C = cfg(f);
    try {
      const dir = await modul('bench', 'ordner');
      if (besetzt()) return;
      stufen.forEach((st, k) => { st.id = k; st.name = `${CODEC[st.codec]} · ${stufeText(st.metric, st.wert)}`; st.job = stufenJob(f, segs, st, `${dir}\\series_${nr}_${k}`); });
      const r = reihe = { f, zeit: nr, path: f.path, info: f.info, segs, stufen, ...bytesVon(f, C), laeuft: true };
      maleReihe();
      const genau = bytesGenau(r, f, clone(pickJob(C))).catch(e => log(f.info.name, `Schätzung ohne genaue Zählung: ${firstLine(e?.message || e)}`));
      const fertig = await laufen('Qualitätsreihe', { was: 'reihe', jobs: stufen.map(({ id, name, job }) => ({ id, name, job })) }, dir, liste => {
        for (const e of liste) { const st = r.stufen[e.id]; st.erg = e.ergebnis; st.fehler = e.fehler; st.turbo = e.turbo; }
        if (offen && wahl.teil === 'reihe') maleReihe();
      });
      await genau;
      r.zuende = fertig;
      reiheMerken();
    } catch (e) { toast(e, true); log('Prüfstand', String(e)); }
    if (reihe) { reihe.laeuft = false; reiheMerken(); }
    if (offen) zeigeTeil(wahl.teil);
  }
  const sekundeVon = r => { const w = r.smart.scenes.map(s => s.vmaf_window); return w.length && w.every(v => v != null) ? Math.min(...w) : null; };
  const etwa = (r, st) => st.erg?.smart ? Rechnen.groesse({ bild: r.bild, ton: r.ton, vorher: st.erg.smart.video_in_bytes, nachher: st.erg.smart.video_out_bytes }) : null;
  function maleReihe() {
    const f = cur(), stufen = plan(), voll = besetzt();
    const d = $('#ps-datei'), dateien = state.files.map(x => `${x.id}|${x.info.name}`).join('\n');
    if (d.dataset.stand !== dateien) { d.dataset.stand = dateien; d.innerHTML = state.files.map(x => `<option value="${x.id}" translate="no">${esc(x.info.name)}</option>`).join(''); } // otherwise the open list would close
    d.value = f?.id ?? '';
    d.title = f?.info.name || '';
    d.hidden = !state.files.length;
    $('#ps-datei-dazu').hidden = !!state.files.length;
    for (const n of bereich.querySelectorAll('[data-format]')) { n.checked = formate().includes(n.dataset.format); n.disabled = !codecDa(n.dataset.format); n.parentElement.title = n.disabled ? 'Das kann diese Grafikkarte nicht.' : ''; }
    const [von, bis] = MASS[wahl.metric];
    $('#ps-werte-text').textContent = `${zahl(von)} bis ${zahl(bis)}, mit Leerzeichen trennen. Höher sieht besser aus und wird größer.`;
    for (const b of $('#ps-mess').children) { const an = b.dataset.v === wahl.metric; b.classList.toggle('on', an); b.setAttribute('aria-pressed', an); }
    const nein = f ? geht(f, wahl.metric) : '';
    for (const [id, v] of [['#ps-werte', werteText(wahl.metric)], ['#ps-sek', wahl.sek]]) if (document.activeElement !== $(id)) $(id).value = v;
    for (const b of $('#ps-stelle').children) { const an = b.dataset.v === wahl.stelle; b.classList.toggle('on', an); b.setAttribute('aria-pressed', an); }
    $('#ps-stelle-text').textContent = wahl.stelle === 'zeiger' ? `ab ${fmtTime(state.cursor, 0)}, wo die Vorschau gerade steht` : 'genauer für die Größe, dauert etwas länger';
    const k = $('#ps-los');
    k.textContent = stufen.length === 1 ? 'Eine Probe starten' : `${stufen.length} Proben starten`;
    k.disabled = !f || !state.tools || voll || !!nein || !stufen.length || stufen.length > HOECHSTENS;
    $('#ps-los-text').textContent = !f ? 'Wähle zuerst ein Video aus.' : nein ? nein : voll ? reihe?.laeuft ? 'Läuft. Abbrechen geht unten in der Leiste.' : 'Gerade läuft etwas anderes.' : !stufen.length ? 'Bitte mindestens ein Format und einen Wert wählen.' : stufen.length > HOECHSTENS ? `Höchstens ${HOECHSTENS} auf einmal.` : 'Das Original bleibt unverändert.';
    const box = $('#ps-reihe'), r = reihe;
    if (!r) { box.innerHTML = ''; return; }
    const vorher = r.alles, g = r.stufen.map(st => etwa(r, st)), top = Math.max(vorher, ...g.map(x => x || 0)), dran = r.stufen.findIndex(st => !st.erg && !st.fehler);
    const zeile = (st, i) => {
      const s = st.erg?.smart, name = `<th scope="row">${esc(st.name)}</th>`;
      if (!s) return `<tr>${name}<td colspan="4" class="ps-leise">${st.fehler ? esc(firstLine(st.fehler)) : r.laeuft ? i === dran ? 'läuft …' : 'wartet' : 'nicht gelaufen'}</td><td></td></tr>`;
      const sek = sekundeVon(st.erg);
      return `<tr>${name}<td class="ps-gross"><b>${g[i] ? `≈ ${fmtBytes(g[i])}` : '–'}</b><i style="width:${g[i] ? clamp(g[i] / top * 100, 0.5, 100) : 0}%"></i></td><td>${g[i] ? pctChange(g[i], vorher) : '–'}</td>` +
        `<td>${noteZahl(s, s.vmaf_mean)}</td><td>${sek == null ? '–' : noteZahl(s, sek)}</td><td class="ps-knoepfe"><button class="btn small" data-zeig="${i}"${zeigbar(st) ? '' : ' disabled title="Die Probe oder das Original gibt es nicht mehr."'}>Vergleichen</button><button class="btn small" data-nimm="${i}">Übernehmen</button></td></tr>`;
    };
    box.innerHTML = `<table class="ps-tab"><caption><b translate="no">${esc(r.info.name)}</b><span>${`${r.segs.length > 1 ? `${r.segs.length} Stellen` : `ab ${fmtTime(r.segs[0].start, 0)}`}, zusammen ${de(r.segs.reduce((a, s) => a + s.end - s.start, 0), 0)} s`}</span>${r.alt && r.zeit ? `<span>${new Date(r.zeit).toLocaleString(Sprache.ort, { dateStyle: 'short', timeStyle: 'short' })}</span>` : ''}</caption>
      <thead><tr><th scope="col">Stufe</th><th scope="col">Größe geschätzt</th><th scope="col">Ersparnis</th><th scope="col" title="Gemessen, Mittel über die Probe">${verfahren(r.stufen.find(st => st.erg?.smart)?.erg.smart || r.stufen[0])}</th><th scope="col" title="Das schwächste Stück von einer Sekunde. „–“ heißt: In diesem Ablauf wird es nicht gemessen.">schwächste Sekunde</th><th></th></tr></thead>
      <tbody><tr class="ps-leise"><th scope="row">Original</th><td class="ps-gross"><b>${fmtBytes(vorher)}</b><i style="width:${vorher / top * 100}%"></i></td><td></td><td></td><td></td><td></td></tr>${r.stufen.map(zeile).join('')}</tbody></table>
      <p class="hint" title="Sind andere Szenen ruhiger oder unruhiger, weicht das Ergebnis ab. Die Qualität ist an der Probe gemessen.">Die Größe ist fürs ganze Video geschätzt. „Übernehmen“ stellt die Stufe unter „Verkleinern“ ein.</p>
      ${r.stufen.some(zeigbar) ? '<div class="ps-mehr"><button class="btn small" data-blind>Blindtest mit einer Stufe …</button></div>' : ''}`;
  }
  bereich.querySelector('.ps-wahl').addEventListener('input', ev => {
    const n = ev.target;
    if (n.dataset.format) wahl.formate = [...bereich.querySelectorAll('[data-format]')].filter(x => x.checked).map(x => x.dataset.format);
    else if (n.id === 'ps-werte') wahl.werte[wahl.metric] = n.value;
    else if (n.id === 'ps-sek' && +n.value >= 3) wahl.sek = clamp(Math.round(+n.value), 3, 60);
    merke();
    maleReihe();
  });
  bereich.querySelector('.ps-wahl').addEventListener('change', ev => { if (ev.target.id === 'ps-sek') ev.target.value = wahl.sek; else if (ev.target.id === 'ps-datei') { select(+ev.target.value); maleReihe(); } });
  $('#ps-mess').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) { wahl.metric = b.dataset.v; merke(); maleReihe(); } });
  $('#ps-stelle').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) { wahl.stelle = b.dataset.v; merke(); maleReihe(); } });
  $('#ps-los').onclick = reiheStarten;
  $('#ps-reihe').addEventListener('click', ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.dataset.zeig) zeigeStufe(+b.dataset.zeig);
    else if (b.dataset.nimm) uebernehmen(+b.dataset.nimm);
    else if ('blind' in b.dataset) { blind.id = `r${reihe.stufen.findIndex(zeigbar)}`; zeigeTeil('blind'); }
  });
  /** What the comparison has to know about a level, on the same way as for a finished result. */
  const stufeDaten = (r, st) => ({ ...compareData({ path: r.path, info: r.info, act: 0, job: jobInfo(st.job), result: st.erg }), title: r.info.name, tagA: 'Original' });
  function zeigeStufe(i, lage = {}) {
    const st = reihe?.stufen[i];
    if (!st || !zeigbar(st)) return;
    const g = etwa(reihe, st);
    openCompare({ ...stufeDaten(reihe, st), tagB: `${st.name}${g ? ` · etwa ${fmtBytes(g)}` : ''}`, ...lage, reihe: i });
  }
  function uebernehmen(i) {
    const r = reihe, st = r?.stufen[i];
    if (!st) return;
    r.f = state.files.includes(r.f) ? r.f : state.files.find(f => pathKey(f.path) === pathKey(r.path));
    if (!r.f) return toast('Die Datei ist nicht mehr in der Liste.', true);
    if (cur() !== r.f) select(r.f.id);
    const C = cfg(r.f);
    stelleEin(C, st);
    settingsChanged(`smart.${st.metric}`);
    if (cmp.open) closeCompare();
    zeigeAnsicht('video');
    toast(`Übernommen: ${st.name}${C === S ? '' : ' – nur für diese Datei'}.`);
  }

  // Switching levels in the open comparison: place, zoom and view stay
  const waehler = Object.assign(document.createElement('span'), { className: 'ps-stufen', hidden: true });
  waehler.innerHTML = '<select id="ps-stufe" aria-label="Stufe" title="Andere Stufe an derselben Stelle zeigen (↑ ↓)"></select><button class="btn small" id="ps-nimm">Übernehmen</button>';
  $('#cmp-mode').after(waehler);
  openCompare = (alt => o => {
    cmp.reihe = o.reihe ?? null;
    waehler.hidden = cmp.reihe === null;
    if (cmp.reihe !== null) $('#ps-stufe').innerHTML = reihe.stufen.map((st, i) => zeigbar(st) ? `<option value="${i}"${i === cmp.reihe ? ' selected' : ''}>${esc(st.name)}</option>` : '').join('');
    const da = alt(o);
    if (cmp.reihe !== null) $('#cmp-ton [data-v=a]').click(); // samples have no sound
    return da;
  })(openCompare);
  const wechsle = i => zeigeStufe(i, { t: cmp.t, z: cmp.z, x: cmp.x, y: cmp.y });
  $('#ps-stufe').addEventListener('change', ev => { wechsle(+ev.target.value); ev.target.blur(); });
  $('#ps-nimm').onclick = () => uebernehmen(cmp.reihe);
  window.addEventListener('keydown', ev => {
    if (!cmp.open || cmp.reihe === null || ev.ctrlKey || ev.altKey || !['ArrowUp', 'ArrowDown'].includes(ev.key) || ev.target.closest('input, select')) return;
    ev.preventDefault();
    const da = reihe.stufen.map((st, i) => zeigbar(st) ? i : -1).filter(i => i >= 0), n = da[da.indexOf(cmp.reihe) + (ev.key === 'ArrowDown' ? 1 : -1)];
    if (n !== undefined) wechsle(n);
  });

  // ───────── Blind test ─────────
  const blind = { id: '', lauf: null };
  /** Everything that can be tested right now: finished results of the list and the levels of the last series. */
  const paare = () => [...fertigeDateien().map(f => ({ id: `f${f.id}`, text: f.info.name, daten: () => compareData(f) })),
    ...(reihe?.stufen || []).map((st, i) => zeigbar(st) && { id: `r${i}`, text: `${Sprache.t('Probe', 'bench')}: ${Sprache.t(st.name)} · ${reihe.info.name}`, daten: () => stufeDaten(reihe, st) }).filter(Boolean)];
  function maleBlind() {
    const box = $('#ps-blind'), l = blind.lauf;
    if (l) return l.urteil ? maleUrteil() : maleRunde();
    const p = paare();
    if (!p.some(x => x.id === blind.id)) blind.id = p[0]?.id || '';
    box.innerHTML = `${kopf('blind', 'In jeder Runde siehst du dieselbe Stelle zweimal: als Original und verkleinert, zufällig vertauscht. Du sagst, welches das Original ist.')}
      ${p.length ? `<div class="ps-wahl"><div class="row"><span>Video</span><select id="ps-paar" aria-label="Video">${p.map(x => `<option value="${x.id}" translate="no"${x.id === blind.id ? ' selected' : ''}>${esc(x.text)}</option>`).join('')}</select></div>
      <div class="row"><span>Zeigen</span><div class="seg tight" role="group" aria-label="Zeigen">${[['bild', 'Standbilder'], ['video', 'Laufendes Video']].map(([k, n]) => `<button data-art="${k}"${k === wahl.art ? ' class="on"' : ''} aria-pressed="${k === wahl.art}">${n}</button>`).join('')}</div></div>
      <div class="row"><span>Runden<small>mit mehr Runden wird das Urteil sicherer</small></span><div class="seg tight" id="ps-runden" role="group" aria-label="Runden">${[5, 10, 20].map(n => `<button data-n="${n}"${n === wahl.runden ? ' class="on"' : ''} aria-pressed="${n === wahl.runden}">${n}</button>`).join('')}</div></div></div>
      <div class="ps-los"><button class="btn primary" id="ps-blind-los">Blindtest starten</button><span class="hint">${wahl.art === 'video' ? 'Drei Sekunden je Runde, in Schleife und ohne Ton.' : 'Geprüft werden Standbilder, keine Bewegung.'}</span></div>`
        : leer('Dafür brauchst du ein fertig verkleinertes Video oder ein paar Proben aus der Qualitätsreihe.', 'reihe')}`;
  }
  $('#ps-blind').addEventListener('change', ev => { if (ev.target.id === 'ps-paar') blind.id = ev.target.value; });
  $('#ps-blind').addEventListener('click', ev => {
    const b = ev.target.closest('button'), l = blind.lauf;
    if (!b) return;
    if (b.dataset.art) { wahl.art = b.dataset.art; merke(); maleBlind(); }
    else if (b.dataset.n) { wahl.runden = +b.dataset.n; merke(); maleBlind(); }
    else if (b.id === 'ps-blind-los') blindStarten();
    else if (b.dataset.bild) zeigeBild(+b.dataset.bild);
    else if (b.id === 'ps-ist') entscheide();
    else if (b.id === 'ps-halt') blindEnde();
    else if (b.dataset.runde && l) openCompare({ ...l.daten, t: l.runden[b.dataset.runde].t });
  });
  /** Fetches the pictures of a round. `original` = which one (0 or 1) is the original. */
  async function holeRunde(l, i) {
    const d = l.daten, tb = Math.round(l.zeiten[i] * l.fpsB) / l.fpsB, ta = await passendeZeit(d, tb, Math.max(0, d.map(tb)), l.fpsB);
    if (l.video) return holeClips(l, tb, ta);
    const [pa, pb] = await Promise.all([invoke('frame', { path: d.a, t: ta, fps: d.fpsA }), invoke('frame', { path: d.b, t: tb, fps: l.fpsB })]);
    const [a, b] = await Promise.all([cmpSeite(pa, d.geo), cmpSeite(pb, null)]), original = crypto.getRandomValues(new Uint8Array(1))[0] & 1;
    return { t: tb, original, bilder: original ? [b, a] : [a, b] };
  }
  const CLIP = 3;
  /** Round with moving video: two silent clips that loop together. */
  async function holeClips(l, tb, ta) {
    const d = l.daten, s = Rechnen.amStueck(d.map, tb, CLIP, l.laenge, l.fpsB), versatz = ta - d.map(tb);
    tb = s.von;
    const c = await modul('bench', 'stuecke', { a: d.a, b: d.b, ta: Math.max(0, d.map(tb) + versatz), tb, dauer: s.dauer, lage: isNoGeo(d.geo) ? null : d.geo });
    const lade = p => new Promise((ok, nein) => { const v = Object.assign(document.createElement('video'), { muted: true, preload: 'auto', src: mediaUrl(p) }); v.oncanplaythrough = () => { v.oncanplaythrough = null; ok(v); }; v.onerror = () => nein(new Error('Das Fenster kann die Clips nicht abspielen.')); });
    const [a, b] = await Promise.all([lade(c.a), lade(c.b)]), original = crypto.getRandomValues(new Uint8Array(1))[0] & 1, bilder = original ? [b, a] : [a, b];
    // Both always start over together, otherwise an offset would give away which is which
    const vorn = () => { for (const v of bilder) { v.currentTime = 0; v.play().catch(() => {}); } };
    a.onended = b.onended = vorn;
    return { t: tb, original, bilder, video: true, start: vorn, halt: () => bilder.forEach(v => { v.onended = null; v.pause(); v.removeAttribute('src'); v.load(); }) };
  }
  function laufBild() {
    const l = blind.lauf;
    if (!l?.jetzt?.video || l.urteil || !offen) return;
    maleBuehne();
    requestAnimationFrame(laufBild);
  }
  /** Lets go of the clips of a round. */
  const loslassen = r => { if (r?.video) r.halt(); };
  async function blindStarten() {
    const p = paare().find(x => x.id === blind.id);
    if (!p) return maleBlind();
    const l = blind.lauf = { daten: p.daten(), video: wahl.art === 'video', runden: [], jetzt: null, wartet: true, bild: 0, z: 1, x: 0, y: 0 };
    maleRunde();
    try {
      if (l.video && (l.daten.speed || 1) !== 1) throw new Error('Bei geändertem Tempo geht nur der Test mit Standbildern.');
      const i = await invoke('probe', { path: l.daten.b }), ende = await invoke('video_end', { path: l.daten.b }).catch(() => 0);
      l.fpsB = echteRate(i.fps, l.daten.fpsA);
      const bis = ende > 0 ? ende : Math.max(0, i.duration - 0.2);
      l.laenge = bis;
      l.zeiten = Rechnen.zeiten(l.video ? Math.max(0.05, bis - CLIP) : bis, wahl.runden, () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32);
      l.naechste = holeRunde(l, 0);
      await naechsteRunde();
    } catch (e) { if (blind.lauf === l) { blind.lauf = null; toast(e?.message || e, true); log('Prüfstand', String(e?.message || e)); maleBlind(); } }
  }
  async function naechsteRunde() {
    const l = blind.lauf, i = l.runden.length;
    l.wartet = true;
    maleRunde();
    const r = await l.naechste;
    if (blind.lauf !== l) return loslassen(r);
    l.jetzt = r;
    if (r.video) { r.start(); requestAnimationFrame(laufBild); }
    l.wartet = false;
    l.bild = 0;
    if (i + 1 < l.zeiten.length) { l.naechste = holeRunde(l, i + 1); l.naechste.catch(() => {}); }
    maleRunde();
  }
  function maleRunde() {
    const box = $('#ps-blind'), l = blind.lauf;
    if (!box.querySelector('.ps-buehne')) {
      box.innerHTML = `<div class="ps-runde"><b id="ps-stand"></b><span class="hint">1 und 2 zeigen die Bilder, Leertaste wechselt, Mausrad zoomt, Ziehen verschiebt.</span><button class="btn small" id="ps-halt">Beenden</button></div>
        <div class="ps-buehne"><canvas aria-label="Bild der laufenden Runde" role="img"></canvas><span class="ps-nr" id="ps-nr"></span></div>
        <div class="ps-antwort"><div class="seg" role="group" aria-label="Bild"><button data-bild="0">Bild 1</button><button data-bild="1">Bild 2</button></div><button class="btn primary" id="ps-ist"></button><span class="hint">Nichts zu sehen? Dann rate einfach. Das gehört dazu.</span></div>`;
      buehne(box.querySelector('.ps-buehne'));
    }
    $('#ps-stand').textContent = `Runde ${Math.min(l.runden.length + 1, wahl.runden)} von ${l.zeiten?.length || wahl.runden}`;
    $('#ps-nr').textContent = l.wartet !== false ? 'Bilder werden geholt …' : `Bild ${l.bild + 1}`;
    $('#ps-ist').textContent = `Bild ${l.bild + 1} ist das Original`;
    for (const b of box.querySelectorAll('[data-bild], #ps-ist')) b.disabled = l.wartet !== false;
    for (const b of box.querySelectorAll('[data-bild]')) { const an = +b.dataset.bild === l.bild; b.classList.toggle('on', an); b.setAttribute('aria-pressed', an); }
    maleBuehne();
  }
  function maleBuehne() {
    const cv = bereich.querySelector('.ps-buehne canvas'), l = blind.lauf;
    if (!cv || !l) return;
    const d = devicePixelRatio || 1, W = cv.width = Math.round(cv.clientWidth * d), H = cv.height = Math.round(cv.clientHeight * d), c = cv.getContext('2d'), b = !l.wartet && l.jetzt?.bilder[l.bild], m = l.jetzt?.bilder[l.jetzt.original];
    if (!b) return;
    const mw = m.videoWidth || m.width, mh = m.videoHeight || m.height;
    // Both pictures get the same area, even if the result has a lower resolution; otherwise the size would give it away
    const basis = Math.min(W / mw, H / mh), k = basis * l.z, w = mw * k, h = mh * k, mx = Math.max(0, (w - W) / 2), my = Math.max(0, (h - H) / 2);
    l.basis = basis / d;
    l.x = clamp(l.x, -mx / d, mx / d);
    l.y = clamp(l.y, -my / d, my / d);
    c.imageSmoothingEnabled = k < 2;
    c.imageSmoothingQuality = 'high';
    c.drawImage(b, (W - w) / 2 + l.x * d, (H - h) / 2 + l.y * d, w, h);
  }
  function buehne(el) {
    let zug = null;
    el.addEventListener('wheel', ev => {
      const l = blind.lauf;
      if (!l || l.urteil) return;
      ev.preventDefault();
      const r = el.getBoundingClientRect(), px = ev.clientX - r.left - r.width / 2, py = ev.clientY - r.top - r.height / 2, z = clamp(l.z * (ev.deltaY < 0 ? 1.25 : 0.8), 1, Math.max(1, 8 / (l.basis || 1))), k = z / l.z;
      Object.assign(l, { x: px - (px - l.x) * k, y: py - (py - l.y) * k, z });
      maleBuehne();
    }, { passive: false });
    el.addEventListener('pointerdown', ev => { const l = blind.lauf; if (l && ev.button === 0) { el.setPointerCapture(ev.pointerId); zug = [ev.clientX - l.x, ev.clientY - l.y]; } });
    el.addEventListener('pointermove', ev => { const l = blind.lauf; if (zug && l) { l.x = ev.clientX - zug[0]; l.y = ev.clientY - zug[1]; maleBuehne(); } });
    for (const n of ['pointerup', 'pointercancel']) el.addEventListener(n, () => { zug = null; });
    new ResizeObserver(() => requestAnimationFrame(maleBuehne)).observe(el);
  }
  function zeigeBild(i) { const l = blind.lauf; if (l && l.wartet === false && !l.urteil) { l.bild = i; maleRunde(); } }
  function entscheide() {
    const l = blind.lauf;
    if (!l || l.wartet !== false || l.urteil) return;
    l.runden.push({ t: l.jetzt.t, richtig: l.bild === l.jetzt.original });
    loslassen(l.jetzt);
    if (l.runden.length < l.zeiten.length) return naechsteRunde().catch(e => { toast(e?.message || e, true); blindEnde(); });
    l.jetzt = null;
    l.urteil = Rechnen.urteil(l.runden.filter(r => r.richtig).length, l.runden.length);
    maleUrteil();
  }
  function blindEnde() { const l = blind.lauf; blind.lauf = null; loslassen(l?.jetzt); l?.naechste?.then(r => { if (r !== l.jetzt) loslassen(r); }).catch(() => {}); maleBlind(); }
  const anteil = p => p < 0.001 ? 'unter 0,1 %' : `${de(p * 100, p < 0.1 ? 1 : 0)} %`;
  function urteilText(k, n, u) {
    if (u.art === 'sicht') return ['Du siehst den Unterschied', `${k} von ${n} richtig. Durch bloßes Raten schafft man das nur in ${anteil(u.chance)} der Fälle.`];
    if (u.art === 'andersrum') return ['Du siehst einen Unterschied, hältst aber das Ergebnis für das Original', `Nur ${k} von ${n} richtig. So oft daneben liegt man beim Raten nur in ${anteil(u.unten)} der Fälle.`];
    return ['Kein Unterschied nachgewiesen', [`${k} von ${n} richtig. So gut oder besser wird man durch bloßes Raten in ${anteil(u.chance)} der Fälle.`,
      u.noetig ? `Für ein klares Urteil wären mindestens ${u.noetig} richtige nötig.` : `Bei nur ${n} Runden reicht es selbst dann nicht für ein klares Urteil, wenn alles stimmt.`,
      n <= 10 ? 'Bei so wenigen Runden kann das Zufall sein.' : 'Das kann Zufall sein.', 'Es beweist auch nicht, dass es keinen Unterschied gibt.'].join(' ')];
  }
  function maleUrteil() {
    const l = blind.lauf, k = l.runden.filter(r => r.richtig).length, [titel, text] = urteilText(k, l.runden.length, l.urteil);
    $('#ps-blind').innerHTML = `<div class="ps-urteil"><h2 tabindex="-1">${titel}</h2><p>${text}</p><p class="hint">${l.video ? 'Geprüft wurde laufendes Video. Auf Standbildern sieht man oft mehr.' : 'Geprüft wurden Standbilder. In Bewegung kann es anders aussehen.'}</p></div>
      <div class="ps-runden">${l.runden.map((r, i) => `<button class="btn small" data-runde="${i}" title="Diese Stelle im Vergleich ansehen"><i class="${r.richtig ? 'gut' : 'schlecht'}">${r.richtig ? '✓' : '✗'}</i> ${fmtTime(r.t, 1)}</button>`).join('')}</div>
      <div class="ps-los"><button class="btn primary" id="ps-blind-los">Nochmal</button><button class="btn" id="ps-halt">Andere Auswahl</button></div>`;
    $('#ps-blind h2').focus();
  }
  function blindTaste(ev) {
    const l = blind.lauf;
    if (wahl.teil !== 'blind' || !l || l.urteil || ev.ctrlKey || ev.altKey || ev.metaKey) return false;
    if (ev.key === '1' || ev.key === '2') zeigeBild(ev.key - 1);
    else if (ev.key === ' ' ) zeigeBild(1 - l.bild);
    else if (ev.key === 'Enter' && !ev.repeat && !ev.target.closest('button:not(#ps-ist)')) entscheide();
    else if (ev.key === 'Escape') blindEnde();
    else return false;
    return true;
  }

  // ───────── Graphics card test ─────────
  let laeufe = Array.isArray(load(LAEUFE)) ? load(LAEUFE) : [], kartenlauf = null, gegen = 1, zeigt = 0, kartenMehr = false;
  async function karteTesten() {
    if (besetzt() || !karteDa()) return;
    const l = kartenlauf = { t: Date.now(), karte: null, zeilen: [] };
    maleKarte();
    let gut = false;
    try {
      l.karte = await modul('bench', 'karte');
      gut = await laufen('Grafikkarte testen', { was: 'karte' }, '', z => { l.zeilen = z; if (offen && wahl.teil === 'karte') maleKarte(); });
    } catch (e) { toast(e, true); log('Prüfstand', String(e)); }
    kartenlauf = null;
    if (gut && l.zeilen.length) { laeufe = [l, ...laeufe].slice(0, 12); store(LAEUFE, laeufe); zeigt = 0; gegen = 1; }
    if (offen) zeigeTeil(wahl.teil);
  }
  const wann = l => `${new Date(l.t).toLocaleString(Sprache.ort, { dateStyle: 'short', timeStyle: 'short' })} · ${l.karte?.name || '?'} · ${l.karte?.version || '?'}`;
  function maleKarte() {
    const voll = besetzt(), k = $('#ps-karte-los');
    k.textContent = 'Test starten';
    k.disabled = voll || !karteDa() || !state.tools;
    $('#ps-karte-text').textContent = !karteDa() ? karteFehlt({ mode: 'smart' }) : kartenlauf ? 'Läuft. Abbrechen geht unten in der Leiste.' : voll ? 'Gerade läuft etwas anderes.' : '';
    const box = $('#ps-karte'), l = kartenlauf || laeufe[zeigt];
    if (!l) { box.innerHTML = ''; return; }
    if (!kartenlauf && !laeufe[gegen]) gegen = laeufe.findIndex((_, i) => i !== zeigt);
    const alt = kartenlauf ? null : laeufe[gegen], top = Math.max(1, ...[l, alt].flatMap(x => x?.zeilen.map(z => z.mal || 0) || []));
    const mal = v => `${de(v)}×`, gb = b => `${de(b / 2 ** 30)} GB`, pz = v => v == null ? '–' : `${de(v, 0)} %`;
    const auswahl = (id, wert, name) => `<label>${name} <select id="${id}" translate="no">${laeufe.map((x, i) => `<option value="${i}"${i === wert ? ' selected' : ''}>${esc(wann(x))}</option>`).join('')}</select></label>`;
    const zeile = z => {
      const a = alt?.zeilen.find(x => x.codec === z.codec && x.hoehe === z.hoehe), name = `<th scope="row">${CODEC[z.codec]} ${z.hoehe}p60</th>`;
      if (!(z.mal > 0)) return `<tr>${name}<td colspan="${alt ? 6 : 5}" class="ps-leise">${z.fehlt ? 'kann diese Grafikkarte nicht' : esc(z.fehler || 'fehlgeschlagen')}</td></tr>`;
      const g = z.karte || {};
      return `<tr>${name}<td class="ps-gross"><b>${mal(z.mal)}</b><i style="width:${z.mal / top * 100}%"></i></td>${alt ? `<td>${a?.mal ? `${mal(a.mal)} <small>(${pctChange(z.mal, a.mal) || '–'})</small>` : '–'}</td>` : ''}` +
        `<td>${g.speicher == null ? '–' : gb(g.speicher)}</td><td>${pz(g.last)}</td><td>${pz(g.encoder)}</td><td>${z.turbo ? 'ja' : 'nein'}</td></tr>`;
    };
    box.innerHTML = `${kartenlauf ? '' : `<div class="ps-laeufe">${auswahl('ps-lauf', zeigt, 'Lauf')}${alt ? auswahl('ps-gegen', gegen, 'Vergleichen mit') : ''}</div>`}
      <table class="ps-tab"><thead><tr><th scope="col">Format</th><th scope="col" title="So viel schneller als Abspielen, mit Start und Abschluss">x-fache Echtzeit</th>${alt ? '<th scope="col">anderer Lauf</th>' : ''}<th scope="col" title="Höchster Wert während des Laufs, mit allem, was sonst noch läuft">Grafikspeicher</th><th scope="col" title="Mittel über den Lauf">Rechenlast</th><th scope="col" title="Mittel über den Lauf">Encoder</th><th scope="col">Turbo</th></tr></thead>
      <tbody>${l.zeilen.map(zeile).join('') || '<tr><td colspan="6" class="ps-leise">Das Testvideo wird erzeugt …</td></tr>'}</tbody></table>
      ${kartenlauf ? '' : `<details class="more ps-git"${kartenMehr ? ' open' : ''}><summary>Ergebnis auf GitHub teilen</summary><p>Getestet ist GPU2Pass bisher nur auf wenigen Karten. Kopiere den Text und füge ihn auf GitHub in eine neue Meldung ein. Er enthält Karte, Treiber und Messwerte, keine Namen und keine Ordner. Gesendet wird nichts von allein.</p>
        <textarea id="ps-text" readonly spellcheck="false" translate="no" rows="8" aria-label="Text für GitHub">${esc(Rechnen.kartentext(l))}</textarea><div class="ps-mehr"><button class="btn small" id="ps-kopieren">Text kopieren</button><button class="btn small" id="ps-formular" title="Öffnet die Seite für Meldungen im Browser">Neue Meldung öffnen</button></div></details>`}`;
  }
  $('#ps-karte-los').onclick = karteTesten;
  $('#ps-karte').addEventListener('toggle', ev => { if (ev.target.matches('.ps-git')) kartenMehr = ev.target.open; }, true);
  $('#ps-karte').addEventListener('change', ev => {
    if (ev.target.id === 'ps-lauf') { zeigt = +ev.target.value; if (gegen === zeigt) gegen = laeufe.findIndex((_, i) => i !== zeigt); } else if (ev.target.id === 'ps-gegen') gegen = +ev.target.value;
    maleKarte();
  });
  $('#ps-karte').addEventListener('click', ev => {
    if (ev.target.id === 'ps-formular') seite('issue');
    if (ev.target.id === 'ps-kopieren') navigator.clipboard.writeText($('#ps-text').value).then(() => toast('Text kopiert.')).catch(e => { $('#ps-text').select(); toast(e?.message || e, true); });
  });

  // ───────── Quality report ─────────
  const HELL = { '--panel': '#ffffff', '--sunk': '#f4f4f4', '--line': '#dcdcdc', '--text': '#1a1a1a', '--muted': '#474747', '--faint': '#8a8a8a', '--accent': '#387408' };
  const alsBild = (n, art, guete) => n.toDataURL(art, guete);
  /** Bitrate of original and result over the time of the result, as a picture. `map` = time in the result → time in the original. */
  function bitratenBild(a, b, map) {
    const W = 1600, H = 420, rand = 28, oben = 56, unten = 58, w = W - 2 * rand, h = H - oben - unten, t = Sprache.t, n = document.createElement('canvas'), c = n.getContext('2d');
    n.width = W; n.height = H;
    const breit = Math.max(1, b.dauer / w), punkte = (d, zeit) => Array.from({ length: w + 1 }, (_, i) => Rechnen.rate(d, zeit(i / w * b.dauer), breit) ?? 0), la = punkte(a, map), lb = punkte(b, x => x), top = Math.max(1, ...la, ...lb);
    const rate = r => r >= 999500 ? `${de(r / 1e6, r >= 99.95e6 ? 0 : 1)} Mbit/s` : `${de(r / 1000, 0)} kbit/s`;
    c.fillStyle = HELL['--panel']; c.fillRect(0, 0, W, H);
    c.fillStyle = HELL['--sunk']; c.fillRect(rand, oben, w, h);
    c.fillStyle = HELL['--line']; c.fillRect(rand, oben + h / 2, w, 1);
    for (const [l, farbe, deckt] of [[la, '--faint', 0.22], [lb, '--accent', 0.34]]) {
      const linie = new Path2D();
      l.forEach((r, i) => linie[i ? 'lineTo' : 'moveTo'](rand + i, oben + h - 1 - r / top * (h - 5)));
      const flaeche = new Path2D(linie);
      flaeche.lineTo(rand + w, oben + h); flaeche.lineTo(rand, oben + h);
      c.fillStyle = c.strokeStyle = HELL[farbe];
      c.globalAlpha = deckt; c.fill(flaeche);
      c.globalAlpha = 1; c.lineWidth = 1.5; c.lineJoin = 'round'; c.stroke(linie);
    }
    c.font = '16px "Segoe UI", sans-serif'; c.textBaseline = 'middle';
    let x = rand;
    for (const [farbe, text] of [['--faint', t('Original')], ['--accent', t('Ergebnis')], ['', t(`höchstens ${rate(top)}`)]]) {
      if (farbe) { c.fillStyle = HELL[farbe]; c.fillRect(x, 21, 14, 14); x += 21; }
      c.fillStyle = HELL['--muted']; c.fillText(text, x, 29);
      x += c.measureText(text).width + 24;
    }
    c.font = '14px "Segoe UI", sans-serif';
    for (let i = 0; i <= 8; i++) { c.textAlign = i === 0 ? 'left' : i === 8 ? 'right' : 'center'; c.fillText(fmtTime(b.dauer * i / 8, b.dauer < 20 ? 1 : 0), rand + w * i / 8, oben + h + 16); }
    c.textAlign = 'left'; c.fillStyle = HELL['--faint'];
    c.fillText(t('Bitrate der Bildspur ohne Ton, Mittel über eine Sekunde'), rand, H - 14);
    return n;
  }
  /** Places for the pictures: the three weakest scenes and an average one; without a measurement three spread over the video. */
  function bildstellen(szenen, dauer) {
    const wert = s => s.vmaf_window ?? s.vmaf, l = (szenen || []).filter(s => s.vmaf != null).sort((a, b) => wert(a) - wert(b));
    if (!l.length) return [0.2, 0.5, 0.8].map(x => ({ t: dauer * x, s: null }));
    const mitte = l[l.length >> 1], nimm = l.slice(0, 3).map((s, i) => ({ s, art: i ? 'schwach' : 'schwächste' }));
    if (!nimm.some(x => x.s === mitte)) nimm.push({ s: mitte, art: 'typisch' });
    return nimm.map(x => ({ ...x, t: Math.min(dauer, x.s.start_s + x.s.dauer_s / 2) }));
  }
  const ERKLAERT = {
    vmaf: 'VMAF vergleicht das Ergebnis mit dem Original, von 0 bis 100. Ab etwa 94 fällt beim normalen Ansehen kein Unterschied auf.',
    cvvdp: 'CVVDP vergleicht das Ergebnis mit dem Original, Noten bis 10. Es achtet auch auf Farbe und Flackern, Unterschiede zeigen sich erst in den Nachkommastellen.',
    ssimu2: 'SSIMULACRA 2 vergleicht das Ergebnis mit dem Original, Noten bis 100. 70 gilt als hohe, 50 als mittlere Qualität.' };
  async function berichtHtml(f) {
    const L = (...a) => esc(Sprache.t(a.join(''))), r = f.result, s = r.smart, d = compareData(f), i = await invoke('probe', { path: d.b }), ende = await invoke('video_end', { path: d.b }).catch(() => 0) || i.duration, fps = i.fps = echteRate(i.fps, d.fpsA);
    const fair = counts(r, f.job?.mode, f.job), vorher = r.trimmed ? s?.video_in_bytes : fair ? r.in_bytes : 0, nachher = r.trimmed && s ? s.video_out_bytes : r.out_bytes, version = await T.app.getVersion();
    const stellen = [];
    for (const x of bildstellen(d.scenes, ende)) {
      const tb = Math.round(Math.min(x.t, ende) * fps) / fps, ta = Math.max(0, d.map(tb));
      const [pa, pb] = [await invoke('frame', { path: d.a, t: ta, fps: d.fpsA }), await invoke('frame', { path: d.b, t: tb, fps })];
      const a = await cmpSeite(pa, d.geo), b = await cmpSeite(pb, null), w = Math.min(1920, a.width), h = Math.round(a.height * w / a.width);
      const male = q => { const n = document.createElement('canvas'); n.width = w; n.height = h; const c = n.getContext('2d'); c.imageSmoothingQuality = 'high'; c.drawImage(q, 0, 0, w, h); return alsBild(n, 'image/jpeg', 0.9); };
      stellen.push({ ...x, ta, a: male(a), b: male(b), w, h });
    }
    let verlauf = '';
    try { verlauf = alsBild(bitratenBild(await bitrate(d.a, 'bericht'), await bitrate(d.b, 'bericht'), d.map), 'image/png'); } catch (e) { log(f.info.name, `Bitratenverlauf im Bericht fehlt: ${firstLine(e?.message || e)}`); }
    const technik = x => [CODEC[x.codec] || String(x.codec).toUpperCase(), `${x.width}×${x.height}`, `${de(x.fps || 0, x.fps % 1 ? 2 : 0)} fps`, x.duration > 0 && `${de(x.size * 8 / x.duration / 1e6)} Mbit/s`].filter(Boolean).join(' · ');
    const wert = (n, w, klein = '') => `<div><b>${w}</b><span>${n}</span>${klein ? `<small>${klein}</small>` : ''}</div>`;
    const szenen = (d.scenes || []).filter(x => x.vmaf != null).map((x, k) => ({ ...x, k })).sort((a, b) => (a.vmaf_window ?? a.vmaf) - (b.vmaf_window ?? b.vmaf)).slice(0, 8), sek = s && sekundeVon(r);
    const TITEL = { schwächste: 'Schwächste Szene', schwach: 'Schwache Szene', typisch: 'Mittlere Szene' };
    return `<!doctype html>
<html lang="${Sprache.ort.slice(0, 2)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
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
<h1>${esc(f.info.name)}</h1><p>${L('Qualitätsbericht')} · GPU2Pass Open ${esc(version)} · ${new Date().toLocaleString(Sprache.ort, { dateStyle: 'medium', timeStyle: 'short' })}</p>
<div class="werte">${vorher ? wert(L(r.trimmed ? 'Bild vorher' : 'vorher'), L(fmtBytes(vorher))) : ''}${wert(L(r.trimmed && s ? 'Bild nachher' : 'nachher'), L(fmtBytes(nachher)))}${vorher ? wert(L('Unterschied'), L(pctChange(nachher, vorher))) : ''}${s
    ? wert(L(verfahren(s), ' im Schnitt'), L(noteZahl(s, s.vmaf_mean))) + wert(L('schwächste Szene'), L(noteZahl(s, s.vmaf_worst))) + (sek != null ? wert(L('schwächste Sekunde'), L(noteZahl(s, sek))) : '') : wert(L('Qualität'), '–', L('bei diesem Ablauf nicht gemessen'))}</div>
<table><tr><th>${L('Original')}</th><td>${L(technik(f.info))}</td></tr><tr><th>${L('Ergebnis')}</th><td>${L(technik(i))}</td></tr>${s ? `<tr><th>${L('Messung')}</th><td>${L(s.measure)}</td></tr>` : ''}</table>
${s ? `<p class="leise">${L(ERKLAERT[s.metric] || ERKLAERT.vmaf)}</p>` : ''}
<h2>${L('Vorher und nachher')}</h2><p class="leise">${L('Links das Original, rechts das Ergebnis. Der Regler verschiebt die Grenze.')} ${L(stellen.some(x => x.w === 1920) && f.info.width > 1920 ? 'Die Bilder sind für den Bericht als JPG gespeichert und auf 1920 Bildpunkte Breite verkleinert.' : 'Die Bilder sind für den Bericht als JPG gespeichert.')}</p>
${stellen.map(x => `<figure><figcaption><b>${L(x.s ? TITEL[x.art] : 'Stelle')}</b> · ${fmtTime(x.ta, 1)}${x.s ? ` · ${L(noteText(x.s, x.s.vmaf))}` : ''}</figcaption><div class="paar"><img class="b" width="${x.w}" height="${x.h}" src="${x.b}" alt="${L('Ergebnis')}"><img class="a" width="${x.w}" height="${x.h}" src="${x.a}" alt="${L('Original')}"><i class="l">${L('Original')}</i><i class="r">${L('Ergebnis')}</i></div><input type="range" min="0" max="100" value="50" step="0.1" aria-label="${L('Grenze zwischen Original und Ergebnis')}"></figure>`).join('\n')}
${szenen.length ? `<h2>${L('Schwächste Szenen')}</h2><table><tr><th>${L('Stelle im Ergebnis')}</th><th>${L('Dauer')}</th><th>${esc(verfahren(s))}</th><th>${L('schwächste Sekunde')}</th><th>CQ</th></tr>${szenen.map(x => `<tr><td>${fmtTime(x.start_s, 1)}</td><td>${L(de(x.dauer_s), ' s')}</td><td>${L(noteZahl(x, x.vmaf))}</td><td>${x.vmaf_window == null ? '–' : L(noteZahl(x, x.vmaf_window))}</td><td>${L(de(x.cq, x.cq % 1 ? 1 : 0))}</td></tr>`).join('')}</table>` : ''}
${verlauf ? `<h2>${L('Bitratenverlauf')}</h2><img class="verlauf" src="${verlauf}" alt="${L('Bitratenverlauf')}">` : ''}
</main><script>document.querySelectorAll('input[type=range]').forEach(function(n){n.oninput=function(){n.previousElementSibling.style.setProperty('--x',n.value+'%')}})</script></body></html>
`;
  }
  async function bericht(f) {
    if (bericht.busy) return toast('Ein Bericht wird gerade schon gemacht.');
    if (!f || !canCompare(f)) return toast('Dafür braucht es ein fertiges Ergebnis, dessen Original noch da ist.');
    const out = await T.dialog.save({ defaultPath: `${dirname(f.result.outputs[0])}\\${stem(f.path)}_${Sprache.t('Qualitätsbericht')}.html`, filters: [{ name: 'HTML', extensions: ['html'] }] });
    if (!out) return;
    bericht.busy = true;
    toast('Der Bericht wird gemacht …');
    try {
      await invoke('write_text', { path: out, text: await berichtHtml(f) });
      toast(`Bericht gespeichert: ${basename(out)}`, false, { label: 'Öffnen', fn: () => invoke('open_file', { path: out }) });
    } catch (e) { toast(e?.message || e, true); log(f.info.name, String(e?.message || e)); }
    bericht.busy = false;
  }

  // ───────── Where to find it ─────────
  const blindFuer = f => { if (blind.lauf) blindEnde(); blind.id = `f${f.id}`; geheZu('blind'); };
  const fuerDatei = f => [canCompare(f) && { label: 'Blindtest', fn: () => blindFuer(f) }, canCompare(f) && { label: 'Qualitätsbericht speichern …', fn: () => bericht(f) },
    { label: 'Qualitätsreihe …', off: !karteDa(), fn: () => { if (cur() !== f) select(f.id); geheZu('reihe'); } }].filter(Boolean);
  fileItems = (alt => f => { const l = alt(f), i = l.indexOf('-', 2); l.splice(i < 0 ? l.length : i, 0, ...fuerDatei(f)); return l; })(fileItems);
  renderResult = (alt => () => {
    alt();
    const f = cur(), box = $('#result .res-btns');
    if (!box || !f || !canCompare(f)) return;
    const b = Object.assign(document.createElement('button'), { className: 'btn small', textContent: 'Prüfen', title: 'Blindtest, Qualitätsbericht und Qualitätsreihe' });
    b.dataset.kontext = 'pruefen';
    b.onclick = () => { const r = b.getBoundingClientRect(); menu(r.left, r.bottom + 4, fuerDatei(f), !byMouse); };
    box.querySelector('[data-act="compare"]')?.after(b);
  })(renderResult);
  $('#btn-probe').addEventListener('contextmenu', ev => { ev.preventDefault(); menu(ev.clientX, ev.clientY, [{ label: 'Qualitätsreihe …', fn: () => geheZu('reihe') }]); });
  render = (alt => (...a) => { const r = alt(...a); if (offen && !blind.lauf) { if (wahl.teil === 'reihe') maleReihe(); else if (wahl.teil === 'karte' && !$('#ps-karte').contains(document.activeElement)) maleKarte(); else zusatz[wahl.teil]?.(true); } return r; })(render);
  window.addEventListener('sprache', () => { if (offen) zeigeTeil(wahl.teil); });
  Palette.quelle(() => [
    { gruppe: 'Prüfstand', text: 'Qualitätsreihe: mehrere Stufen vergleichen', auch: 'CVVDP VMAF Probe Größe schätzen', fn: () => geheZu('reihe') },
    { gruppe: 'Prüfstand', text: 'Blindtest: Original oder Ergebnis?', auch: 'ABX Unterschied sehen', fn: () => geheZu('blind') },
    { gruppe: 'Prüfstand', text: 'Grafikkarte testen', auch: 'Benchmark Tempo Geschwindigkeit GitHub', fn: () => geheZu('karte') }]);

  return { neuerTeil, kopf, leer, paare, besetzt, bitrate, geheZu, offen: teil => offen && wahl.teil === teil };
})();
