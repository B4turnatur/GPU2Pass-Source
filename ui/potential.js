// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – „Lohnt sich das?“: grobe Einschätzung je Datei, ob das Verkleinern viel, wenig oder kaum etwas bringt.
// Regel: Wie viele Daten braucht so ein Bild (Fläche, Bildrate, Format, Zielqualität), und wie viele hat die Datei?
// Genau misst es nur die Probe.
'use strict';
const Potential = (() => {
  /** Bits je Bildpunkt für AV1 bei VMAF 93 in 1440p60, gemessen an Spielaufnahmen (0,042 bis 0,080). Ruhige Bilder brauchen viel weniger, Rauschen bis zum 2,6-Fachen. */
  const BITS_PER_PIXEL = 0.055, FORMAT = { av1: 1, hevc: 1.3, h264: 1.55 };
  /** Bitrate, die das Bild mit diesen Einstellungen etwa braucht (Bit/s). */
  function need(pixels, fps, codec, vmaf) {
    const surface = (3686400 / pixels) ** 0.4, rateFactor = (60 / Math.min(60, fps)) ** 0.3; // größere und dichtere Bilder brauchen je Punkt weniger
    return BITS_PER_PIXEL * surface * rateFactor * pixels * fps * (FORMAT[codec] || 1) * Math.exp(0.105 * (vmaf - 93));
  }
  /** `q` = erwartete Größe gegenüber vorher. Eine Schätzung aus der Regel streut stark, deshalb gibt es dort „unklar“. */
  const level = (q, measured) => !(q > 0) ? 'unklar' : q <= (measured ? 0.5 : 0.4) ? 'viel' : measured ? q <= 0.9 ? 'wenig' : 'kaum' : q < 1 ? 'wenig' : q < 1.5 ? 'unklar' : 'kaum';

  // ───────── Erfahrung aus dem Verlauf ─────────
  // Seit 4.3 merkt sich jeder Eintrag in `hist` unter `q`, was für ein Video es war: { c Format, a Bildpunkte, r Bildrate, b Bit/s } und womit: { z Format, p Bildpunkte, g Ziel }.
  let known = null, version = 0;
  function experience() {
    const state0 = `${version}|${hist.length}|${hist[0]?.t}`;
    if (known?.jetzt !== state0) {
      known = { jetzt: state0, aus: new Map(), von: new Map(), art: [] };
      for (const h of hist) {
        if (h.o && !known.aus.has(pathKey(h.o))) known.aus.set(pathKey(h.o), h.b);
        if (h.m !== 'smart' || !(h.f || h.x) || !(h.i > 0)) continue;
        const q = h.x ? Math.max(1, h.b / h.i || 1) : h.b / h.i;
        if (!known.von.has(pathKey(h.p))) known.von.set(pathKey(h.p), { q, i: h.i, v: h.v });
        if (h.q && known.art.length < 500) known.art.push({ ...h.q, q });
      }
    }
    return known;
  }
  const near = (a, b, f) => a > 0 && b > 0 && a / b < f && b / a < f;

  /** CVVDP → ungefähr gleich große Datei mit VMAF: 9,55 entspricht 93, ein VMAF-Punkt sind rund 0,042 (gemessen an fünf Clips). */
  const vmafFor = v => Math.round(Math.min(99, Math.max(80, 93 + (v - 9.55) / 0.042)) * 2) / 2;

  /** Was die Schätzung über Datei und Einstellungen wissen muss. null = diese Art verkleinert nicht. */
  function situation(f) {
    const C = cfg(f), i = f.info, simple = C.mode === 'simple';
    if (!simple && C.mode !== 'smart') return null;
    const metric = simple ? 'vmaf' : metricOf(C), kind = simple ? C.video.rc : metric === 'ssimu2' ? metric : C.smart.target, value = simple ? { cq: C.video.cq, bitrate: C.video.bitrate, size: C.video.size_mb }[kind] : { vmaf: metric === 'cvvdp' ? vmafFor(C.smart.cvvdp) : C.smart.vmaf, ssimu2: C.smart.ssimu2, percent: C.smart.percent, size: C.smart.size_mb, bitrate: C.smart.bitrate }[kind];
    const [w, h] = outDims(f, geoFor(f, C)), k = VIRT.scaleOk(C) && C.video.scale_h > 0 ? Math.min(1, C.video.scale_h / h) : 1;
    const audio = i.audio.reduce((a, t) => a + (t.bitrate || 0), 0), sourceRate = i.duration > 0.1 ? i.size * 8 / i.duration : i.bitrate;
    const newAudio = { copy: audio, none: 0 }[C.audio.mode] ?? C.audio.bitrate_k * 1000 * Math.min(1, i.audio.length);
    return { art: kind, wert: value, codec: C.video.codec, punkte: w * h * k * k, fps: i.fps || 30, alles: sourceRate, tonNeu: newAudio, hdr: !!i.hdr, rest: keptLen(f) / (i.duration || 1) };
  }
  const traits = l => JSON.stringify([l.art, l.wert, l.codec, Math.round(l.punkte), Math.round(l.tonNeu)]);

  /** → { q, stufe, grund } oder null. `q` nur zum Sortieren, angezeigt werden nie Prozente. */
  function compute(f, l) {
    if (f.probeValue?.fuer === traits(l)) return { q: f.probeValue.q, stufe: level(f.probeValue.q, true), grund: 'Nach deiner Probe. Andere Stellen im Video können abweichen.' };
    if (l.art === 'percent') return { q: l.wert / 100, stufe: level(l.wert / 100, true), grund: 'Ergibt sich aus deinem Ziel in Prozent.' };
    if (!(l.alles > 0)) return { q: NaN, stufe: 'unklar', grund: 'Die Bitrate dieser Datei ist nicht bekannt.' };
    if (l.art === 'size') { const q = l.wert * 1048576 / (f.info.size * l.rest); return { q, stufe: level(q, true), grund: 'Ergibt sich aus deiner Zielgröße.' }; }
    if (l.art === 'bitrate') { const q = (l.wert * 1e6 + l.tonNeu) / l.alles; return { q, stufe: level(q, true), grund: 'Ergibt sich aus deiner Ziel-Bitrate.' }; }
    if (l.art === 'ssimu2') return { q: NaN, stufe: 'unklar', grund: 'Mit SSIMULACRA 2 hängt die Größe stark vom Inhalt ab und lässt sich nicht vorher abschätzen. Eine Probe zeigt es.' };
    if (l.art !== 'vmaf') return { q: NaN, stufe: 'unklar', grund: 'Bei fester Qualitätsstufe lässt sich die Größe nicht vorher abschätzen. Eine Probe zeigt es.' };
    const v = experience(), path = pathKey(f.path), already = v.von.get(path);
    if (v.aus.get(path) === f.info.size || f.info.by_gpu2pass) return { q: 1, stufe: 'kaum', grund: 'Diese Datei hat GPU2Pass schon verkleinert.' };
    if (already && already.i === f.info.size && Math.abs((already.v ?? l.wert) - l.wert) <= 2) return { q: already.q, stufe: level(already.q, true), grund: 'Diese Datei steht schon im Verlauf, mit ähnlicher Qualität.' };
    const similar = v.art.filter(x => x.c === f.info.codec && x.z === l.codec && Math.abs(x.g - l.wert) <= 1 && near(x.a, f.info.width * f.info.height, 1.15) && near(x.p, l.punkte, 1.15) && near(x.r, l.fps, 1.15) && near(x.b, l.alles, 1.35)).map(x => x.q).sort((a, b) => a - b);
    if (similar.length > 1 && similar.at(-1) - similar[0] <= 0.3) { const q = similar[similar.length >> 1]; return { q, stufe: level(q, true), grund: `Nach ${similar.length} ähnlichen Dateien aus deinem Verlauf.` }; }
    const q = (need(l.punkte, l.fps, l.codec, l.wert + (l.hdr ? 3 : 0)) + l.tonNeu) / l.alles, s = level(q); // HDR: das Programm zielt dort rund 3 Punkte höher
    return { q, stufe: s, grund: {
      viel: 'Die Datei hat viel mehr Daten, als so ein Bild braucht. Oft wird sie weniger als halb so groß.',
      wenig: 'Die Datei ist schon recht sparsam. Meist spart es 10 bis 50 %.',
      kaum: 'Die Datei ist schon sehr sparsam und wird kaum kleiner, manchmal sogar größer. Nur bei sehr ruhigen Bildern kann es sich lohnen, das zeigt eine Probe.',
      unklar: 'Das hängt hier davon ab, wie viel sich im Bild bewegt. Eine Probe zeigt es.' }[s] };
  }
  const cache = new WeakMap();
  function estimate(f) {
    const l = situation(f);
    if (!l) return null;
    const v = experience(), id = `${v.jetzt}|${f.path}|${f.info.size}|${l.rest}|${traits(l)}|${f.probeValue?.q}`, old = cache.get(f);
    if (old?.id === id) return old.wert;
    const value = compute(f, l);
    cache.set(f, { id, wert: value });
    return value;
  }

  // ───────── Dazulernen: Was kam bei Aufträgen und Proben wirklich heraus? ─────────
  let run = null;
  listen('job-start', id => {
    const f = id === 'probe' ? state.probe?.f : byId(id), l = f && situation(f);
    run = l && { id, f, l, pfad: f.path, info: f.info, len: state.probe?.len };
  });
  listen('job-done', d => {
    const x = run, r = d.result;
    if (!x || x.id !== d.id || !d.ok || !r) return;
    run = null;
    if (d.id === 'probe') {
      // Smart nennt, wie groß dasselbe Stück vorher war; sonst zählt der Schnitt der ganzen Datei
      const q = r.smart?.video_in_bytes > 0 ? r.smart.video_out_bytes / r.smart.video_in_bytes : r.out_bytes * 8 / x.len / x.l.alles;
      if (q > 0) { x.f.probeValue = { q, fuer: traits(x.l) }; setTimeout(render, 0); }
      return;
    }
    if (x.l.art !== 'vmaf' || r.trimmed || r.skipped) return;
    setTimeout(() => { // erst trägt app.js den Lauf in den Verlauf ein
      const h = hist.slice(0, 3).find(e => e.p === x.pfad && !e.q && Date.now() - e.t < 5000);
      if (!h) return;
      h.q = { c: x.info.codec, a: x.info.width * x.info.height, r: Math.round(x.l.fps * 100) / 100, b: Math.round(x.l.alles), z: x.l.codec, p: Math.round(x.l.punkte), g: x.l.wert };
      store(KEY_HIST, hist);
      version++;
      render();
    }, 60);
  });

  // ───────── Anzeige und Menü (eingehängt in app.js: rowHtml, listItems) ─────────
  const WORDS = { viel: 'viel kleiner', wenig: 'etwas kleiner', kaum: 'lohnt kaum', unklar: 'unklar' };
  const pending = f => ['ready', 'queued', 'cancelled'].includes(f.status);
  /** Text für die Zeile der Datei; leer, wenn es nichts zu schätzen gibt. */
  function badge(f) {
    const s = pending(f) && !f.off && isWhole(f) ? estimate(f) : null;
    return s ? `<span class="pot" data-pot="${s.stufe}" title="${esc(`Grobe Schätzung. ${s.grund}`)}">Schätzung: ${WORDS[s.stufe]}</span>` : '';
  }
  /** Wie viele Bytes es wohl spart; Unbekanntes und Erledigtes ans Ende. */
  const gain = f => { const s = pending(f) ? estimate(f) : null; return s && s.q > 0 ? f.info.size * (1 - Math.min(1, s.q)) : -1; };
  const hardly = () => state.files.filter(f => pending(f) && !f.off && estimate(f)?.stufe === 'kaum');
  function skipHardly() {
    const n = hardly();
    if (!n.length) return;
    setOff(n, true);
    toast(`${nFiles(n.length)} ausgelassen, weil es sich dort wohl kaum lohnt.`, false, { label: 'Rückgängig', fn: undo });
  }
  return { estimate, badge, gain,
    zumAuslassen: () => { const n = hardly().length; return { label: n ? `Auslassen, was kaum lohnt (${n})` : 'Auslassen, was kaum lohnt', off: !n, fn: skipHardly }; } };
})();
