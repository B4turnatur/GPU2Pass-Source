// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – playing in preview and comparison: volume, full screen, repeating a part; in the comparison also speed, audio source and A/B.
// Both share volume and mute. The controls are in index.html, keeping the two videos in step happens in app.js (cmpTick).
'use strict';
const Playback = (() => {
  const KEY = 'gpu2pass.wiedergabe.v1', SPEEDS_CMP = [0.25, 0.5, 1, 1.5, 2], AROUND_S = 2; // AROUND_S: repeat so many seconds before and after the spot
  const W = merge({ laut: 100, stumm: false }, load(KEY));
  W.laut = clamp(+W.laut || 0, 0, 100);
  let speed_ = 1, source = 'b', previewLoop = false, piece = null, idleTimer = 0;
  const fullscreen = () => document.fullscreenElement;

  // ───────── Volume ─────────
  function applyVolume() {
    const v = (W.laut / 100) ** 2, still = W.stumm || !W.laut; // hearing: half the slider sounds about half as loud
    for (const x of [video, cva, cvb]) x.volume = v;
    video.muted = still;
    $$('video.mit-laut').forEach(x => { x.volume = v; x.muted = still; }); // players of other areas, for example "Target size"
    cva.muted = still || source !== 'a';
    cvb.muted = still || source !== 'b';
    const value = W.stumm ? 0 : W.laut, picture = still ? 'M4 9v6h4l5 4V5L8 9zM17 9.5l5 5M22 9.5l-5 5' : value < 50 ? 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 010 6' : 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11';
    $$('.laut').forEach(n => { n.value = value; n.style.setProperty('--at', `${value}%`); n.title = `${value} %`; });
    $$('.stumm').forEach(b => { b.setAttribute('aria-pressed', still); b.querySelector('path').setAttribute('d', picture); });
  }
  const remember = () => { applyVolume(); store(KEY, W); };
  function setVolume(value) { W.laut = clamp(Math.round(value), 0, 100); W.stumm = false; remember(); }
  const louder = d => setVolume((W.stumm ? 0 : W.laut) + d);
  function muted() { if (!W.laut) W.laut = 50, W.stumm = false; else W.stumm = !W.stumm; remember(); }
  $$('.laut').forEach(n => {
    n.addEventListener('input', () => setVolume(n.value));
    n.addEventListener('wheel', ev => { ev.preventDefault(); ev.stopPropagation(); louder(ev.deltaY < 0 ? 5 : -5); }, { passive: false });
  });
  $$('.stumm').forEach(b => { b.onclick = muted; });

  // ───────── Full screen ─────────
  /** The comparison if it is open, otherwise the preview. */
  async function toggleFull() {
    if (fullscreen()) return document.exitFullscreen();
    const target = cmp.open ? $('#cmp') : cur() && currentArea === 'video' && !crop.on ? $('#viewer') : null;
    if (target) try { await target.requestFullscreen(); } catch { toast('Vollbild ging gerade nicht. Bitte noch einmal versuchen.'); }
  }
  /** Show the controls and hide them again after a short time without movement, but only while playing. */
  function wake() {
    clearTimeout(idleTimer);
    const n = fullscreen();
    $$('.ruhig').forEach(x => x.classList.remove('ruhig'));
    if (n) idleTimer = setTimeout(() => { if (fullscreen() !== n) return; if ((cmp.open ? cmp.playing : !video.paused) && !n.querySelector('input:active, select:focus')) n.classList.add('ruhig'); else wake(); }, 2500);
  }
  document.addEventListener('pointermove', () => { if (fullscreen()) wake(); });
  document.addEventListener('fullscreenchange', () => {
    wake();
    if (!fullscreen() && $('#toast').parentElement !== document.body && !$('dialog[open]')) document.body.append($('#toast'));
    requestAnimationFrame(() => { layoutVideo(); if (cmp.open) cmpLayout(); });
  });
  $$('.voll').forEach(b => { b.onclick = toggleFull; });
  $('#viewer').addEventListener('dblclick', ev => { if (!ev.target.closest('.crop, button, .voll-leiste')) toggleFull(); });
  cmpView.addEventListener('dblclick', toggleFull);

  // bar in the full screen of the preview
  const toolbar = $('#voll-leiste');
  for (const x of ['click', 'dblclick']) toolbar.addEventListener(x, ev => ev.stopPropagation());
  $('#voll-play').onclick = togglePlay;
  $('#voll-t').addEventListener('input', ev => { const f = cur(); if (f) seek(ev.target.value / 1000 * f.info.duration); });
  function paintToolbar() {
    const f = cur();
    if (!f || fullscreen() !== $('#viewer')) return;
    const portion = f.info.duration ? state.cursor / f.info.duration : 0;
    $('#voll-t').value = portion * 1000;
    $('#voll-t').style.setProperty('--at', `${portion * 100}%`);
    $('#voll-tc').textContent = `${fmtTime(state.cursor)} / ${fmtTime(f.info.duration)}`;
    $('#voll-play path').setAttribute('d', video.paused ? 'M8 5l11 7-11 7z' : 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z');
  }
  for (const x of ['play', 'pause', 'seeked', 'timeupdate']) video.addEventListener(x, paintToolbar);
  document.addEventListener('fullscreenchange', paintToolbar);

  // ───────── Repeating ─────────
  const paintLoop = () => {
    $$('.schleife').forEach(b => b.setAttribute('aria-pressed', previewLoop));
    $('#cmp-schleife').setAttribute('aria-pressed', !!piece);
  };
  /** Preview: the chosen range, without cuts the whole video. */
  function loop() { previewLoop = !previewLoop; paintLoop(); toast(previewLoop ? 'Der gewählte Bereich wird wiederholt.' : 'Wiederholen ist aus.'); }
  $$('.schleife').forEach(b => { b.onclick = loop; });
  const grenzen = () => { const f = cur(), s = f?.segs[f.act]; return s && [s.start, Math.min(s.end, video.duration || s.end)]; };
  const check = () => {
    if (video.paused) return;
    const g = previewLoop && !video.seeking && grenzen();
    if (g && g[1] - g[0] > 0.1 && video.currentTime >= g[1] - 0.02) video.currentTime = g[0];
    requestAnimationFrame(check);
  };
  video.addEventListener('play', check);
  video.addEventListener('ended', () => { const g = previewLoop && grenzen(); if (g) { video.currentTime = g[0]; video.play().catch(() => {}); } });

  /** Comparison: a few seconds around the current spot. */
  const by = t => [Math.max(0, t - AROUND_S), Math.min(cmp.dur, t + AROUND_S)];
  function cmpLoop() { piece = piece ? null : by(cmp.t); paintLoop(); toast(piece ? `Diese ${fmtNum(piece[1] - piece[0], 0)} Sekunden werden wiederholt.` : 'Wiederholen ist aus.'); }
  $('#cmp-schleife').onclick = cmpLoop;
  /** From cmpTick: jump back at the end of the piece. true = it goes on. */
  function loopBack() {
    if (!piece || !(cvb.ended || cmp.t >= Math.min(piece[1], cmp.dur) - 0.5 / cmp.fpsB || cmp.t < piece[0] - 0.5)) return false;
    cvb.currentTime = piece[0];
    cva.currentTime = cmpTimeA(piece[0]);
    Object.assign(cmpSync, { drift: 0, fix: false });
    if (cvb.paused) cvb.play().catch(() => {});
    if (cva.paused) cva.play().catch(() => {});
    return true;
  }

  // ───────── Only in the comparison: speed, audio source, A/B ─────────
  $('#cmp-tempo').innerHTML = SPEEDS_CMP.map(x => `<option value="${x}">${String(x).replace('.', ',')}×</option>`).join('');
  function setSpeed(x) { speed_ = x; $('#cmp-tempo').value = x; if (cmp.playing) cvb.playbackRate = x; }
  $('#cmp-tempo').onchange = ev => setSpeed(+ev.target.value);
  const faster = d => setSpeed(SPEEDS_CMP[clamp(SPEEDS_CMP.indexOf(speed_) + d, 0, SPEEDS_CMP.length - 1)]);
  function audio(q = source === 'a' ? 'b' : 'a') { source = q; $$('#cmp-ton button').forEach(b => { b.classList.toggle('on', b.dataset.v === q); b.setAttribute('aria-pressed', b.dataset.v === q); }); applyVolume(); }
  $('#cmp-ton').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) audio(b.dataset.v); });
  /** Show the whole original or the whole result: switching back and forth is the best way to notice differences. */
  function toggleAB() { if (cmp.mode !== 'split') cmpMode('split'); cmp.split = cmp.split > 0.5 ? 0 : 1; cmpLayout(); }
  $('#cmp-ab').onclick = toggleAB;
  openCompare = (old => o => { piece = null; paintLoop(); setSpeed(1); audio('b'); return old(o); })(openCompare);
  closeCompare = (old => () => { if (fullscreen() === $('#cmp')) document.exitFullscreen(); return old(); })(closeCompare);
  $('#cmp-close').onclick = () => closeCompare();
  cmpSeek = (old => t => { old(t); if (piece && (cmp.t < piece[0] || cmp.t > piece[1])) piece = by(cmp.t); })(cmpSeek);

  window.addEventListener('keydown', ev => {
    if (ev.defaultPrevented || ev.ctrlKey || ev.altKey || ev.metaKey || $('dialog[open]') || !$('#menu').hidden) return;
    if (!cmp.open && currentArea !== 'video' || ev.target.closest?.('input:not([type=range]):not([type=checkbox]), select, textarea')) return;
    const inCompare = { f: toggleFull, m: muted, l: cmpLoop, t: () => audio(), x: toggleAB, ',': () => faster(-1), '.': () => faster(1) };
    const fn = { F11: toggleFull, '+': () => louder(5), '-': () => louder(-5), ...(cmp.open ? inCompare : { l: loop }) }[ev.key.length === 1 ? ev.key.toLowerCase() : ev.key];
    if (fn) { ev.preventDefault(); fn(); }
  });
  Palette.source(() => currentArea !== 'video' || !cur() ? [] : [{ group: 'Vorschau', text: 'Vollbild', hints: 'ganzer Bildschirm groß', fn: toggleFull }, { group: 'Vorschau', text: 'Bereich wiederholen', hints: 'Schleife loop', fn: loop }]);
  applyVolume();
  paintLoop();
  return { toggleFull, muted, louder, SPEEDS: SPEEDS_CMP, loopBack, speed: () => speed_ };
})();
