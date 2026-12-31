// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Abspielen in Vorschau und Vergleich: Lautstärke, Vollbild, Stelle wiederholen; im Vergleich dazu Tempo, Tonquelle und A/B.
// Beide teilen sich Lautstärke und Stumm. Die Bedienelemente stehen in index.html, der Gleichlauf der zwei Videos in app.js (cmpTick).
'use strict';
const Abspiel = (() => {
  const KEY = 'gpu2pass.wiedergabe.v1', TEMPI = [0.25, 0.5, 1, 1.5, 2], RUND = 2; // RUND: so viele Sekunden vor und nach der Stelle wiederholen
  const W = merge({ laut: 100, stumm: false }, load(KEY));
  W.laut = clamp(+W.laut || 0, 0, 100);
  let tempo = 1, quelle = 'b', schleifeV = false, stueck = null, ruhe = 0;
  const vollbild = () => document.fullscreenElement;

  // ───────── Lautstärke ─────────
  function stelle() {
    const v = (W.laut / 100) ** 2, still = W.stumm || !W.laut; // Gehör: halber Regler klingt etwa halb so laut
    for (const x of [video, cva, cvb]) x.volume = v;
    video.muted = still;
    $$('video.mit-laut').forEach(x => { x.volume = v; x.muted = still; }); // Player anderer Bereiche, zum Beispiel „Wunschgröße“
    cva.muted = still || quelle !== 'a';
    cvb.muted = still || quelle !== 'b';
    const wert = W.stumm ? 0 : W.laut, bild = still ? 'M4 9v6h4l5 4V5L8 9zM17 9.5l5 5M22 9.5l-5 5' : wert < 50 ? 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 010 6' : 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11';
    $$('.laut').forEach(n => { n.value = wert; n.style.setProperty('--at', `${wert}%`); n.title = `${wert} %`; });
    $$('.stumm').forEach(b => { b.setAttribute('aria-pressed', still); b.querySelector('path').setAttribute('d', bild); });
  }
  const merken = () => { stelle(); store(KEY, W); };
  function laut(wert) { W.laut = clamp(Math.round(wert), 0, 100); W.stumm = false; merken(); }
  const lauter = d => laut((W.stumm ? 0 : W.laut) + d);
  function stumm() { if (!W.laut) W.laut = 50, W.stumm = false; else W.stumm = !W.stumm; merken(); }
  $$('.laut').forEach(n => {
    n.addEventListener('input', () => laut(n.value));
    n.addEventListener('wheel', ev => { ev.preventDefault(); ev.stopPropagation(); lauter(ev.deltaY < 0 ? 5 : -5); }, { passive: false });
  });
  $$('.stumm').forEach(b => { b.onclick = stumm; });

  // ───────── Vollbild ─────────
  /** Vergleich, wenn er offen ist, sonst die Vorschau. */
  async function voll() {
    if (vollbild()) return document.exitFullscreen();
    const ziel = cmp.open ? $('#cmp') : cur() && ansichtJetzt === 'video' && !crop.on ? $('#viewer') : null;
    if (ziel) try { await ziel.requestFullscreen(); } catch { toast('Vollbild ging gerade nicht. Bitte noch einmal versuchen.'); }
  }
  /** Bedienung zeigen und nach kurzer Zeit ohne Bewegung wieder ausblenden, aber nur beim Abspielen. */
  function wach() {
    clearTimeout(ruhe);
    const n = vollbild();
    $$('.ruhig').forEach(x => x.classList.remove('ruhig'));
    if (n) ruhe = setTimeout(() => { if (vollbild() !== n) return; if ((cmp.open ? cmp.playing : !video.paused) && !n.querySelector('input:active, select:focus')) n.classList.add('ruhig'); else wach(); }, 2500);
  }
  document.addEventListener('pointermove', () => { if (vollbild()) wach(); });
  document.addEventListener('fullscreenchange', () => {
    wach();
    if (!vollbild() && $('#toast').parentElement !== document.body && !$('dialog[open]')) document.body.append($('#toast'));
    requestAnimationFrame(() => { layoutVideo(); if (cmp.open) cmpLayout(); });
  });
  $$('.voll').forEach(b => { b.onclick = voll; });
  $('#viewer').addEventListener('dblclick', ev => { if (!ev.target.closest('.crop, button, .voll-leiste')) voll(); });
  cmpView.addEventListener('dblclick', voll);

  // Leiste im Vollbild der Vorschau
  const leiste = $('#voll-leiste');
  for (const x of ['click', 'dblclick']) leiste.addEventListener(x, ev => ev.stopPropagation());
  $('#voll-play').onclick = togglePlay;
  $('#voll-t').addEventListener('input', ev => { const f = cur(); if (f) seek(ev.target.value / 1000 * f.info.duration); });
  function maleLeiste() {
    const f = cur();
    if (!f || vollbild() !== $('#viewer')) return;
    const teil = f.info.duration ? state.cursor / f.info.duration : 0;
    $('#voll-t').value = teil * 1000;
    $('#voll-t').style.setProperty('--at', `${teil * 100}%`);
    $('#voll-tc').textContent = `${fmtTime(state.cursor)} / ${fmtTime(f.info.duration)}`;
    $('#voll-play path').setAttribute('d', video.paused ? 'M8 5l11 7-11 7z' : 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z');
  }
  for (const x of ['play', 'pause', 'seeked', 'timeupdate']) video.addEventListener(x, maleLeiste);
  document.addEventListener('fullscreenchange', maleLeiste);

  // ───────── Wiederholen ─────────
  const maleSchleife = () => {
    $$('.schleife').forEach(b => b.setAttribute('aria-pressed', schleifeV));
    $('#cmp-schleife').setAttribute('aria-pressed', !!stueck);
  };
  /** Vorschau: der gewählte Bereich, ohne Schnitt das ganze Video. */
  function schleife() { schleifeV = !schleifeV; maleSchleife(); toast(schleifeV ? 'Der gewählte Bereich wird wiederholt.' : 'Wiederholen ist aus.'); }
  $$('.schleife').forEach(b => { b.onclick = schleife; });
  const grenzen = () => { const f = cur(), s = f?.segs[f.act]; return s && [s.start, Math.min(s.end, video.duration || s.end)]; };
  const pruefe = () => {
    if (video.paused) return;
    const g = schleifeV && !video.seeking && grenzen();
    if (g && g[1] - g[0] > 0.1 && video.currentTime >= g[1] - 0.02) video.currentTime = g[0];
    requestAnimationFrame(pruefe);
  };
  video.addEventListener('play', pruefe);
  video.addEventListener('ended', () => { const g = schleifeV && grenzen(); if (g) { video.currentTime = g[0]; video.play().catch(() => {}); } });

  /** Vergleich: ein paar Sekunden um die jetzige Stelle. */
  const um = t => [Math.max(0, t - RUND), Math.min(cmp.dur, t + RUND)];
  function cmpSchleife() { stueck = stueck ? null : um(cmp.t); maleSchleife(); toast(stueck ? `Diese ${de(stueck[1] - stueck[0], 0)} Sekunden werden wiederholt.` : 'Wiederholen ist aus.'); }
  $('#cmp-schleife').onclick = cmpSchleife;
  /** Aus cmpTick: am Ende des Stücks zurückspringen. true = es geht weiter. */
  function zurueck() {
    if (!stueck || !(cvb.ended || cmp.t >= Math.min(stueck[1], cmp.dur) - 0.5 / cmp.fpsB || cmp.t < stueck[0] - 0.5)) return false;
    cvb.currentTime = stueck[0];
    cva.currentTime = cmpTimeA(stueck[0]);
    Object.assign(cmpSync, { drift: 0, fix: false });
    if (cvb.paused) cvb.play().catch(() => {});
    if (cva.paused) cva.play().catch(() => {});
    return true;
  }

  // ───────── Nur im Vergleich: Tempo, Tonquelle, A/B ─────────
  $('#cmp-tempo').innerHTML = TEMPI.map(x => `<option value="${x}">${String(x).replace('.', ',')}×</option>`).join('');
  function setzeTempo(x) { tempo = x; $('#cmp-tempo').value = x; if (cmp.playing) cvb.playbackRate = x; }
  $('#cmp-tempo').onchange = ev => setzeTempo(+ev.target.value);
  const schneller = d => setzeTempo(TEMPI[clamp(TEMPI.indexOf(tempo) + d, 0, TEMPI.length - 1)]);
  function ton(q = quelle === 'a' ? 'b' : 'a') { quelle = q; $$('#cmp-ton button').forEach(b => { b.classList.toggle('on', b.dataset.v === q); b.setAttribute('aria-pressed', b.dataset.v === q); }); stelle(); }
  $('#cmp-ton').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) ton(b.dataset.v); });
  /** Ganz Original oder ganz Ergebnis zeigen: beim Hin- und Herschalten fallen Unterschiede am ehesten auf. */
  function ab() { if (cmp.mode !== 'split') cmpMode('split'); cmp.split = cmp.split > 0.5 ? 0 : 1; cmpLayout(); }
  $('#cmp-ab').onclick = ab;
  openCompare = (alt => o => { stueck = null; maleSchleife(); setzeTempo(1); ton('b'); return alt(o); })(openCompare);
  closeCompare = (alt => () => { if (vollbild() === $('#cmp')) document.exitFullscreen(); return alt(); })(closeCompare);
  $('#cmp-close').onclick = () => closeCompare();
  cmpSeek = (alt => t => { alt(t); if (stueck && (cmp.t < stueck[0] || cmp.t > stueck[1])) stueck = um(cmp.t); })(cmpSeek);

  window.addEventListener('keydown', ev => {
    if (ev.defaultPrevented || ev.ctrlKey || ev.altKey || ev.metaKey || $('dialog[open]') || !$('#menu').hidden) return;
    if (!cmp.open && ansichtJetzt !== 'video' || ev.target.closest?.('input:not([type=range]):not([type=checkbox]), select, textarea')) return;
    const imVergleich = { f: voll, m: stumm, l: cmpSchleife, t: () => ton(), x: ab, ',': () => schneller(-1), '.': () => schneller(1) };
    const fn = { F11: voll, '+': () => lauter(5), '-': () => lauter(-5), ...(cmp.open ? imVergleich : { l: schleife }) }[ev.key.length === 1 ? ev.key.toLowerCase() : ev.key];
    if (fn) { ev.preventDefault(); fn(); }
  });
  Palette.quelle(() => ansichtJetzt !== 'video' || !cur() ? [] : [{ gruppe: 'Vorschau', text: 'Vollbild', auch: 'ganzer Bildschirm groß', fn: voll }, { gruppe: 'Vorschau', text: 'Bereich wiederholen', auch: 'Schleife loop', fn: schleife }]);
  stelle();
  maleSchleife();
  return { voll, stumm, lauter, TEMPI, zurueck, tempo: () => tempo };
})();
