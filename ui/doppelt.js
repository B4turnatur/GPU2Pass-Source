// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – doppelte Videos in der Liste finden: gleicher Inhalt trotz anderem Namen, Format oder anderer Größe.
// Erst zählt die Länge, dann werden Bilder an denselben Stellen verglichen (16 × 16 Graustufen aus src/liste.rs). Gelöscht wird nichts.
//
'use strict';
const Doppelt = (() => {
  // ───────── Rechnen ─────────
  /** Stellen in Sekunden, anfangs dicht und später weit auseinander. Sie hängen nicht an der genauen Länge, sonst lägen sie bei zwei Fassungen versetzt. */
  function stellen(dauer) {
    const l = [];
    for (let t = 0.5; t < dauer - 0.3 && l.length < 20; t *= 1.6) l.push(Math.round(t * 1000) / 1000);
    return l;
  }
  const spiel = d => Math.max(0.5, d * 0.003); // so weit dürfen zwei Fassungen in der Länge abweichen
  /** Dateien, die der Länge nach zusammengehören könnten: [[f, f, …], …] */
  function nachLaenge(l) {
    const s = [...l].filter(f => f.info.duration > 1).sort((a, b) => a.info.duration - b.info.duration), raus = [];
    let g = [];
    for (const f of s) { if (g.length && f.info.duration - g.at(-1).info.duration > spiel(f.info.duration)) { if (g.length > 1) raus.push(g); g = []; } g.push(f); }
    if (g.length > 1) raus.push(g);
    return raus;
  }
  const gelesen = new Map(); // jedes Bild wird mit vielen verglichen, aber nur einmal umgerechnet
  /** Bild als Vektor der Länge 1 ohne Mittelwert: Helligkeit und Kontrast zählen dann nicht mehr. null = einfarbig, leer = kein Bild. */
  function lies(h) {
    let b = gelesen.get(h);
    if (b !== undefined) return b;
    const n = h.length / 2;
    b = new Float64Array(n);
    let m = 0, q = 0;
    for (let i = 0; i < n; i++) m += b[i] = parseInt(h.substr(2 * i, 2), 16);
    m /= n;
    for (let i = 0; i < n; i++) q += (b[i] -= m) * b[i];
    if (q / n < 9) b = null; else { q = Math.sqrt(q); for (let i = 0; i < n; i++) b[i] /= q; }
    if (gelesen.size > 60000) gelesen.clear();
    gelesen.set(h, b);
    return b;
  }
  /** Wie ähnlich sind zwei Bilder (1 = gleich)? Unabhängig von Helligkeit und Kontrast. null = beide einfarbig, das sagt nichts. */
  function gleichheit(x, y) {
    if (!x || !y) return null;
    const a = lies(x), b = lies(y);
    if (!a || !b) return a === b ? null : 0;
    let ab = 0;
    for (let i = 0; i < a.length; i++) ab += a[i] * b[i];
    return ab;
  }
  /** Abdrücke { Stelle: Bild } vergleichen. `mindestens` = so viele aussagekräftige Bilder braucht es. */
  function gleich(a, b, mindestens = 3) {
    let n = 0, summe = 0;
    for (const t in a) {
      const v = t in b ? gleichheit(a[t], b[t]) : null;
      if (v === null) continue;
      if (v < 0.88) return false; // ein klar anderes Bild genügt, bei Tausenden Paaren spart das fast alles
      n++; summe += v;
    }
    return n >= mindestens && summe / n >= 0.965;
  }
  /** Gleiche zusammenfassen: [[f, f], …], die beste Fassung vorn (größtes Bild, dann größte Datei). */
  function gruppen(l, abdruck, mindestens) {
    l = [...l].sort((a, b) => a.info.duration - b.info.duration);
    const wo = new Map(l.map(f => [f, [f]]));
    for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) {
      if (l[j].info.duration - l[i].info.duration > spiel(l[j].info.duration)) break; // ab hier sind alle zu lang
      const a = wo.get(l[i]), b = wo.get(l[j]);
      if (a === b || !gleich(abdruck(l[i]), abdruck(l[j]), mindestens)) continue;
      a.push(...b);
      for (const f of b) wo.set(f, a);
    }
    const punkte = f => f.info.width * f.info.height;
    return [...new Set(wo.values())].filter(g => g.length > 1).map(g => g.sort((a, b) => punkte(b) - punkte(a) || b.info.size - a.info.size));
  }

  // ───────── Suchen ─────────
  let lauf = 0;
  const kenn = f => `${f.path}|${f.info.size}|${f.rev || 0}`;
  async function hole(f, zeiten) {
    if (f.abdruck?.fuer !== kenn(f)) f.abdruck = { fuer: kenn(f), bild: {} };
    const neu = zeiten.filter(t => !(t in f.abdruck.bild)), r = neu.length ? await modul('liste', 'abdruck', { pfad: f.path, zeiten: neu }) : [];
    neu.forEach((t, i) => { f.abdruck.bild[t] = r[i]; });
  }
  async function suche() {
    if ($('dialog[open]')) return;
    const mein = ++lauf, ketten = nachLaenge(state.files.filter((f, i, l) => l.findIndex(x => x.path === f.path) === i)); // mehrere Fassungen derselben Datei sind Absicht
    state.files.forEach(f => { f.doppelt = null; });
    if (!ketten.length) { render(); return toast('Keine doppelten Videos gefunden. Dafür müssten sie gleich lang sein.'); }
    zeigeLauf();
    let raus = [];
    try {
      // Erst zwei Stellen je Datei. Nur was da gleich aussieht, wird genau verglichen
      const alle = ketten.flatMap(g => g.map(f => ({ f, z: stellen(Math.min(...g.map(x => x.info.duration))) })));
      const grob = z => z.length < 5 ? z : [z[z.length >> 1], z[Math.floor(z.length * 0.8)]];
      let fertig = 0;
      for (const { f, z } of alle) { await hole(f, grob(z)).catch(e => nichtLesbar(f, e)); if (mein !== lauf) return; balken(++fertig / alle.length * 0.5); }
      const mindestens = z => Math.min(3, z.length), engere = [];
      for (const g of ketten) for (const e of gruppen(g, f => f.abdruck.bild, 1)) engere.push(e);
      const rest = engere.flatMap(g => g.map(f => ({ f, z: stellen(Math.min(...g.map(x => x.info.duration))) })));
      fertig = 0;
      for (const { f, z } of rest) { await hole(f, z).catch(e => nichtLesbar(f, e)); if (mein !== lauf) return; balken(0.5 + ++fertig / rest.length * 0.5); }
      raus = engere.flatMap(g => gruppen(g, f => f.abdruck.bild, mindestens(stellen(g[0].info.duration)))).map(g => g.filter(f => state.files.includes(f))).filter(g => g.length > 1);
    } catch (e) { d.close(); return toast(e, true); }
    raus.forEach(g => g.forEach(f => { f.doppelt = f === g[0] ? { mit: g[1], beste: true } : { mit: g[0] }; }));
    render();
    if (!raus.length) { d.close(); return toast('Keine doppelten Videos gefunden.'); }
    zeigeGruppen(raus);
  }
  /** Für die Mediathek: Tausende Dateien statt der Liste, ohne Fenster. Bei so vielen gibt es fast zu jeder Länge Nachbarn, darum zählt je Datei
   *  ihre eigene Länge, und zuerst werden nur drei Bilder geholt. `balken(0…1)`, `lebt()` = false hört auf. → [[f, f], …] */
  async function vergleiche(l, balken, lebt) {
    const s = l.filter(f => f.info.duration > 1).sort((a, b) => a.info.duration - b.info.duration), nah = (a, b) => a && b && Math.abs(a.info.duration - b.info.duration) <= spiel(Math.max(a.info.duration, b.info.duration));
    const mit = s.filter((f, i) => nah(f, s[i - 1]) || nah(f, s[i + 1])), z = f => stellen(f.info.duration);
    const lade = async (dateien, zeiten, von, bis) => {
      let next = 0, fertig = 0;
      await Promise.all(Array.from({ length: 3 }, async () => {
        while (next < dateien.length && lebt()) { const f = dateien[next++]; await hole(f, zeiten(f)).catch(e => nichtLesbar(f, e)); balken(von + ++fertig / dateien.length * (bis - von)); }
      }));
    };
    await lade(mit, f => z(f).slice(-4, -1), 0, 0.7); // zwei fast gleich lange Fassungen haben davon mindestens zwei gemeinsam
    if (!lebt()) return [];
    const engere = gruppen(mit, f => f.abdruck.bild, 1);
    await lade(engere.flat(), z, 0.7, 1);
    return lebt() ? engere.flatMap(g => gruppen(g, f => f.abdruck.bild, Math.min(3, ...g.map(f => z(f).length)))) : [];
  }
  function nichtLesbar(f, e) { if (/Abgebrochen/.test(e)) return; f.abdruck = { fuer: kenn(f), bild: {} }; log(f.info.name, String(e)); }

  // ───────── Fenster ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-doppelt' });
  d.setAttribute('aria-labelledby', 'doppelt-titel');
  document.body.append(d);
  d.addEventListener('close', () => { lauf++; modul('liste', 'stopp').catch(() => {}); });
  d.addEventListener('click', ev => { if (ev.target.closest('[data-close]')) d.close(); });
  const kopf = '<div class="dlg-head"><h2 id="doppelt-titel">Doppelte Videos</h2><button class="btn small" data-close>Schließen</button></div>';
  function zeigeLauf() {
    d.innerHTML = `${kopf}<p>Gleich lange Videos werden Bild für Bild verglichen …</p><div class="bar-prog" role="progressbar" aria-label="Fortschritt" aria-valuemin="0" aria-valuemax="100"><i></i></div>`;
    d.showModal();
  }
  function balken(v) { const b = d.querySelector('.bar-prog'); if (!b) return; b.setAttribute('aria-valuenow', Math.round(v * 100)); b.firstElementChild.style.width = `${v * 100}%`; }
  const frei = f => !['running', 'done'].includes(f.status);
  function zeigeGruppen(l) {
    const n = l.reduce((a, g) => a + g.length - 1, 0);
    d.innerHTML = `${kopf}<p>${l.length === 1 ? 'Diese Videos zeigen dasselbe.' : `${l.length} Gruppen von Videos zeigen dasselbe.`} Angekreuzte werden ausgelassen, die Dateien selbst bleiben, wo sie sind.</p><div class="doppelt-liste">` + l.map(g =>
      `<section>${g.map((f, i) => `<label class="doppelt-zeile"><input type="checkbox" data-id="${f.id}"${i && frei(f) ? ' checked' : ''}${frei(f) ? '' : ' disabled'}><span><b translate="no" title="${esc(f.path)}">${esc(f.info.name)}</b><small translate="no">${esc(dirname(f.path))}</small></span>` +
        `<em>${f.info.width}×${f.info.height} · ${esc(f.info.codec.toUpperCase())} · ${fmtBytes(f.info.size)}</em></label>`).join('')}</section>`).join('') +
      `</div><div class="dlg-foot"><button class="btn" data-close>Alle behalten</button><button class="btn primary" data-los>Angekreuzte auslassen</button></div>`;
    if (!d.open) d.showModal();
    const los = d.querySelector('[data-los]'), an = () => [...d.querySelectorAll('input:checked')].map(x => byId(x.dataset.id)).filter(Boolean);
    d.querySelector('.doppelt-liste').onchange = () => { los.disabled = !an().length; };
    los.onclick = () => { const x = an(); d.close(); setOff(x, true); toast(`${nFiles(x.length)} als doppelt ausgelassen.`, false, { label: 'Rückgängig', fn: undo }); };
    los.focus();
    return n;
  }
  /** Markierung in der Zeile der Datei. */
  function marke(f) {
    const x = f.doppelt;
    if (!x || !state.files.includes(x.mit)) return '';
    return `<span class="q-tag" title="${esc(`Zeigt dasselbe wie „${x.mit.info.name}“`)}">doppelt</span>`;
  }
  Palette.quelle(() => state.files.length > 1 ? [{ gruppe: 'Warteschlange', text: 'Doppelte Videos finden …', auch: 'Duplikate gleicher Inhalt', fn: suche }] : []);
  if (window.__mock) __mock.module.liste = { ...__mock.module.liste, stopp: () => null,
    // Im Browser: „Ranked Match“ gibt es zweimal, wenn beide dieselbe Länge haben
    abdruck: async a => { await new Promise(r => setTimeout(r, 40)); const s = /kopie|Ranked/i.test(a.pfad) ? 7 : a.pfad.length; return a.zeiten.map(t => Array.from({ length: 256 }, (_, i) => Math.floor(128 + 120 * Math.sin(i * s + t * 9)).toString(16).padStart(2, '0')).join('')); } };
  return { suche, vergleiche, marke, stellen, nachLaenge, gleichheit, gleich, gruppen };
})();
