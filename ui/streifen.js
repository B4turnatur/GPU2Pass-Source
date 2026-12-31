// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Filmstreifen mit zwei Griffen: Anfang und Ende wählen, in der Mitte das Stück verschieben, daneben klicken setzt den Zeiger.
// Benutzt von „Teilen“ und „Wunschgröße“. Aussehen: teilen.css (.tei-streifen).
//   const s = Streifen(element, { aendern(von, bis, was), springe(t), halt() });   was = 'von' | 'bis' | 'beide'
//   s.zeige({ dauer, von, bis })   s.zeiger(t)   s.bilder(['pfad', …])   s.punkte([Sekunden], aktiv, nr => …)
'use strict';
function Streifen(el, { aendern, springe, halt = () => {} }) {
  let s = null;
  el.classList.add('tei-streifen');
  el.innerHTML = `<div class="tei-bilder"></div><i class="tei-weg l"></i><i class="tei-weg r"></i>
    <div class="tei-wahl"><button type="button" class="tei-griff l" data-g="von" role="slider" aria-label="Anfang"></button><button type="button" class="tei-griff r" data-g="bis" role="slider" aria-label="Ende"></button></div>
    <i class="tei-zeiger"></i><div class="tei-punkte"></div>`;
  const q = x => el.querySelector(x), p = x => `${x / s.dauer * 100}%`;
  function zeige({ dauer, von, bis }) {
    s = { dauer, von, bis };
    q('.tei-wahl').style.left = q('.tei-weg.l').style.width = p(von);
    q('.tei-wahl').style.right = q('.tei-weg.r').style.width = p(dauer - bis);
    for (const g of el.querySelectorAll('.tei-griff')) {
      const x = s[g.dataset.g];
      for (const [k, v] of [['valuemin', 0], ['valuemax', Math.round(dauer)], ['valuenow', Math.round(x)], ['valuetext', fmtTime(x, 1)]]) g.setAttribute(`aria-${k}`, v);
    }
  }
  function setze(k, x) {
    const min = Math.min(1, s.dauer);
    if (k === 'von') s.von = clamp(x, 0, s.bis - min); else s.bis = clamp(x, s.von + min, s.dauer);
    aendern(s.von, s.bis, k);
  }
  el.addEventListener('keydown', ev => {
    const g = ev.target.closest('.tei-griff'), schritt = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[ev.key];
    if (g && s && schritt) { ev.preventDefault(); ev.stopPropagation(); setze(g.dataset.g, s[g.dataset.g] + schritt * (ev.shiftKey ? .1 : 1)); }
  });
  el.addEventListener('pointerdown', ev => {
    if (!s || ev.button || ev.target.closest('.tei-punkte button')) return;
    const r = el.getBoundingClientRect(), zeit = e => (e.clientX - r.left) / r.width * s.dauer, g = ev.target.closest('.tei-griff'), mitte = !g && ev.target.closest('.tei-wahl') && s.bis - s.von < s.dauer - .06;
    const ab = zeit(ev), v0 = s.von, b0 = s.bis;
    let zog = false;
    halt();
    el.setPointerCapture(ev.pointerId);
    if (g) g.focus(); else springe(clamp(ab, 0, s.dauer));
    const zieh = e => {
      const x = zeit(e);
      if (!zog && Math.abs(e.clientX - ev.clientX) < 3) return;
      zog = true;
      if (g) return setze(g.dataset.g, (g.dataset.g === 'von' ? v0 : b0) + x - ab);
      if (!mitte) return springe(clamp(x, 0, s.dauer));
      s.von = clamp(v0 + x - ab, 0, s.dauer - (b0 - v0)); s.bis = s.von + (b0 - v0);
      aendern(s.von, s.bis, 'beide');
    };
    const ende = () => { el.removeEventListener('pointermove', zieh); el.removeEventListener('pointerup', ende); el.removeEventListener('pointercancel', ende); };
    el.addEventListener('pointermove', zieh); el.addEventListener('pointerup', ende); el.addEventListener('pointercancel', ende);
  });
  return {
    zeige, setze,
    zeiger: t => { q('.tei-zeiger').style.left = s ? p(t) : '0'; },
    bilder: l => { q('.tei-bilder').innerHTML = l.map(x => `<img src="${esc(fileUrl(x))}" alt="" draggable="false">`).join(''); },
    /** Bild zu einer Zeit, solange es Bilder gibt */
    bildBei(t) { const l = el.querySelectorAll('.tei-bilder img'); return l[clamp(Math.floor(t / (s?.dauer || 1) * l.length), 0, l.length - 1)]?.src || ''; },
    punkte(l, aktiv = -1, klick = null) {
      const n = q('.tei-punkte');
      n.innerHTML = l.map((t, i) => `<button type="button" data-p="${i}" style="left:${p(t)}" class="${i === aktiv ? 'on' : ''}" aria-pressed="${i === aktiv}" title="Hier vergleichen" aria-label="Vergleichen bei ${fmtTime(t, 0)}"></button>`).join('');
      n.onclick = ev => { const b = ev.target.closest('[data-p]'); if (b) klick?.(+b.dataset.p); };
    },
  };
}
