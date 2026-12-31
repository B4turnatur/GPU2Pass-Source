// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – filmstrip with two handles: choose start and end, move the part by its middle, click beside it to set the playhead.
// Used by "Target size". Look: misc.css (.tei-streifen).
//   const s = Filmstrip(element, { onChange(from, to, what), seekTo(t), halt() });   what = 'von' (start) | 'bis' (end) | 'beide' (both)
//   s.show({ duration, von, bis })   s.cursor(t)   s.pictures(['path', …])   s.marks([seconds], active, nr => …)
'use strict';
function Filmstrip(el, { onChange, seekTo, halt = () => {} }) {
  let s = null;
  el.classList.add('tei-streifen');
  el.innerHTML = `<div class="tei-bilder"></div><i class="tei-weg l"></i><i class="tei-weg r"></i>
    <div class="tei-wahl"><button type="button" class="tei-griff l" data-g="von" role="slider" aria-label="Anfang"></button><button type="button" class="tei-griff r" data-g="bis" role="slider" aria-label="Ende"></button></div>
    <i class="tei-zeiger"></i><div class="tei-punkte"></div>`;
  const q = x => el.querySelector(x), p = x => `${x / s.duration * 100}%`;
  function show({ duration, von: from, bis: to }) {
    s = { duration, von: from, bis: to };
    q('.tei-wahl').style.left = q('.tei-weg.l').style.width = p(from);
    q('.tei-wahl').style.right = q('.tei-weg.r').style.width = p(duration - to);
    for (const g of el.querySelectorAll('.tei-griff')) {
      const x = s[g.dataset.g];
      for (const [k, v] of [['valuemin', 0], ['valuemax', Math.round(duration)], ['valuenow', Math.round(x)], ['valuetext', fmtTime(x, 1)]]) g.setAttribute(`aria-${k}`, v);
    }
  }
  function setEdge(k, x) {
    const min = Math.min(1, s.duration);
    if (k === 'von') s.von = clamp(x, 0, s.bis - min); else s.bis = clamp(x, s.von + min, s.duration);
    onChange(s.von, s.bis, k);
  }
  el.addEventListener('keydown', ev => {
    const g = ev.target.closest('.tei-griff'), step = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[ev.key];
    if (g && s && step) { ev.preventDefault(); ev.stopPropagation(); setEdge(g.dataset.g, s[g.dataset.g] + step * (ev.shiftKey ? .1 : 1)); }
  });
  el.addEventListener('pointerdown', ev => {
    if (!s || ev.button || ev.target.closest('.tei-punkte button')) return;
    const r = el.getBoundingClientRect(), time = e => (e.clientX - r.left) / r.width * s.duration, g = ev.target.closest('.tei-griff'), middle = !g && ev.target.closest('.tei-wahl') && s.bis - s.von < s.duration - .06;
    const from = time(ev), v0 = s.von, b0 = s.bis;
    let dragged = false;
    halt();
    el.setPointerCapture(ev.pointerId);
    if (g) g.focus(); else seekTo(clamp(from, 0, s.duration));
    const onDrag = e => {
      const x = time(e);
      if (!dragged && Math.abs(e.clientX - ev.clientX) < 3) return;
      dragged = true;
      if (g) return setEdge(g.dataset.g, (g.dataset.g === 'von' ? v0 : b0) + x - from);
      if (!middle) return seekTo(clamp(x, 0, s.duration));
      s.von = clamp(v0 + x - from, 0, s.duration - (b0 - v0)); s.bis = s.von + (b0 - v0);
      onChange(s.von, s.bis, 'beide');
    };
    const end = () => { el.removeEventListener('pointermove', onDrag); el.removeEventListener('pointerup', end); el.removeEventListener('pointercancel', end); };
    el.addEventListener('pointermove', onDrag); el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  });
  return {
    show, setze: setEdge,
    cursor: t => { q('.tei-zeiger').style.left = s ? p(t) : '0'; },
    pictures: l => { q('.tei-bilder').innerHTML = l.map(x => `<img src="${esc(fileUrl(x))}" alt="" draggable="false">`).join(''); },
    /** Picture for a time, as long as there are pictures */
    pictureAt(t) { const l = el.querySelectorAll('.tei-bilder img'); return l[clamp(Math.floor(t / (s?.duration || 1) * l.length), 0, l.length - 1)]?.src || ''; },
    marks(l, active = -1, clicked = null) {
      const n = q('.tei-punkte');
      n.innerHTML = l.map((t, i) => `<button type="button" data-p="${i}" style="left:${p(t)}" class="${i === active ? 'on' : ''}" aria-pressed="${i === active}" title="Hier vergleichen" aria-label="Vergleichen bei ${fmtTime(t, 0)}"></button>`).join('');
      n.onclick = ev => { const b = ev.target.closest('[data-p]'); if (b) clicked?.(+b.dataset.p); };
    },
  };
}
