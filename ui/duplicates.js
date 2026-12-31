// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – doppelte Videos in der Liste finden: gleicher Inhalt trotz anderem Namen, Format oder anderer Größe.
// Erst zählt die Länge, dann werden Bilder an denselben Stellen verglichen (16 × 16 Graustufen aus src/liste.rs). Gelöscht wird nichts.
//
'use strict';
const Duplicates = (() => {
  // ───────── Rechnen ─────────
  /** Stellen in Sekunden, anfangs dicht und später weit auseinander. Sie hängen nicht an der genauen Länge, sonst lägen sie bei zwei Fassungen versetzt. */
  function spots(duration) {
    const l = [];
    for (let t = 0.5; t < duration - 0.3 && l.length < 20; t *= 1.6) l.push(Math.round(t * 1000) / 1000);
    return l;
  }
  const tolerance = d => Math.max(0.5, d * 0.003); // so weit dürfen zwei Fassungen in der Länge abweichen
  /** Dateien, die der Länge nach zusammengehören könnten: [[f, f, …], …] */
  function byLength(l) {
    const s = [...l].filter(f => f.info.duration > 1).sort((a, b) => a.info.duration - b.info.duration), out = [];
    let g = [];
    for (const f of s) { if (g.length && f.info.duration - g.at(-1).info.duration > tolerance(f.info.duration)) { if (g.length > 1) out.push(g); g = []; } g.push(f); }
    if (g.length > 1) out.push(g);
    return out;
  }
  const read = new Map(); // jedes Bild wird mit vielen verglichen, aber nur einmal umgerechnet
  /** Bild als Vektor der Länge 1 ohne Mittelwert: Helligkeit und Kontrast zählen dann nicht mehr. null = einfarbig, leer = kein Bild. */
  function parsePicture(h) {
    let b = read.get(h);
    if (b !== undefined) return b;
    const n = h.length / 2;
    b = new Float64Array(n);
    let m = 0, q = 0;
    for (let i = 0; i < n; i++) m += b[i] = parseInt(h.substr(2 * i, 2), 16);
    m /= n;
    for (let i = 0; i < n; i++) q += (b[i] -= m) * b[i];
    if (q / n < 9) b = null; else { q = Math.sqrt(q); for (let i = 0; i < n; i++) b[i] /= q; }
    if (read.size > 60000) read.clear();
    read.set(h, b);
    return b;
  }
  /** Wie ähnlich sind zwei Bilder (1 = gleich)? Unabhängig von Helligkeit und Kontrast. null = beide einfarbig, das sagt nichts. */
  function similarity(x, y) {
    if (!x || !y) return null;
    const a = parsePicture(x), b = parsePicture(y);
    if (!a || !b) return a === b ? null : 0;
    let from = 0;
    for (let i = 0; i < a.length; i++) from += a[i] * b[i];
    return from;
  }
  /** Abdrücke { Stelle: Bild } vergleichen. `mindestens` = so viele aussagekräftige Bilder braucht es. */
  function same(a, b, atLeast = 3) {
    let n = 0, sum = 0;
    for (const t in a) {
      const v = t in b ? similarity(a[t], b[t]) : null;
      if (v === null) continue;
      if (v < 0.88) return false; // ein klar anderes Bild genügt, bei Tausenden Paaren spart das fast alles
      n++; sum += v;
    }
    return n >= atLeast && sum / n >= 0.965;
  }
  /** Gleiche zusammenfassen: [[f, f], …], die beste Fassung vorn (größtes Bild, dann größte Datei). */
  function groups(l, fingerprint, atLeast) {
    l = [...l].sort((a, b) => a.info.duration - b.info.duration);
    const groupOfFile = new Map(l.map(f => [f, [f]]));
    for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) {
      if (l[j].info.duration - l[i].info.duration > tolerance(l[j].info.duration)) break; // ab hier sind alle zu lang
      const a = groupOfFile.get(l[i]), b = groupOfFile.get(l[j]);
      if (a === b || !same(fingerprint(l[i]), fingerprint(l[j]), atLeast)) continue;
      a.push(...b);
      for (const f of b) groupOfFile.set(f, a);
    }
    const pixels = f => f.info.width * f.info.height;
    return [...new Set(groupOfFile.values())].filter(g => g.length > 1).map(g => g.sort((a, b) => pixels(b) - pixels(a) || b.info.size - a.info.size));
  }

  // ───────── Suchen ─────────
  let run = 0;
  const jobKey = f => `${f.path}|${f.info.size}|${f.rev || 0}`;
  async function getFingerprint(f, times) {
    if (f.abdruck?.fuer !== jobKey(f)) f.abdruck = { fuer: jobKey(f), bild: {} };
    const next = times.filter(t => !(t in f.abdruck.bild)), r = next.length ? await callModule('liste', 'abdruck', { pfad: f.path, zeiten: next }) : [];
    next.forEach((t, i) => { f.abdruck.bild[t] = r[i]; });
  }
  async function search() {
    if ($('dialog[open]')) return;
    const mine = ++run, chains = byLength(state.files.filter((f, i, l) => l.findIndex(x => x.path === f.path) === i)); // mehrere Fassungen derselben Datei sind Absicht
    state.files.forEach(f => { f.doppelt = null; });
    if (!chains.length) { render(); return toast('Keine doppelten Videos gefunden. Dafür müssten sie gleich lang sein.'); }
    showRun();
    let out = [];
    try {
      // Erst zwei Stellen je Datei. Nur was da gleich aussieht, wird genau verglichen
      const all = chains.flatMap(g => g.map(f => ({ f, z: spots(Math.min(...g.map(x => x.info.duration))) })));
      const rough = z => z.length < 5 ? z : [z[z.length >> 1], z[Math.floor(z.length * 0.8)]];
      let done = 0;
      for (const { f, z } of all) { await getFingerprint(f, rough(z)).catch(e => unreadable(f, e)); if (mine !== run) return; bar(++done / all.length * 0.5); }
      const atLeast = z => Math.min(3, z.length), narrower = [];
      for (const g of chains) for (const e of groups(g, f => f.abdruck.bild, 1)) narrower.push(e);
      const rest = narrower.flatMap(g => g.map(f => ({ f, z: spots(Math.min(...g.map(x => x.info.duration))) })));
      done = 0;
      for (const { f, z } of rest) { await getFingerprint(f, z).catch(e => unreadable(f, e)); if (mine !== run) return; bar(0.5 + ++done / rest.length * 0.5); }
      out = narrower.flatMap(g => groups(g, f => f.abdruck.bild, atLeast(spots(g[0].info.duration)))).map(g => g.filter(f => state.files.includes(f))).filter(g => g.length > 1);
    } catch (e) { d.close(); return toast(e, true); }
    out.forEach(g => g.forEach(f => { f.doppelt = f === g[0] ? { mit: g[1], beste: true } : { mit: g[0] }; }));
    render();
    if (!out.length) { d.close(); return toast('Keine doppelten Videos gefunden.'); }
    showGroups(out);
  }
  /** Für die Mediathek: Tausende Dateien statt der Liste, ohne Fenster. Bei so vielen gibt es fast zu jeder Länge Nachbarn, darum zählt je Datei
   *  ihre eigene Länge, und zuerst werden nur drei Bilder geholt. `balken(0…1)`, `lebt()` = false hört auf. → [[f, f], …] */
  async function compare(l, bar, alive) {
    const s = l.filter(f => f.info.duration > 1).sort((a, b) => a.info.duration - b.info.duration), near = (a, b) => a && b && Math.abs(a.info.duration - b.info.duration) <= tolerance(Math.max(a.info.duration, b.info.duration));
    const along = s.filter((f, i) => near(f, s[i - 1]) || near(f, s[i + 1])), z = f => spots(f.info.duration);
    const load = async (files, times, from, to) => {
      let next = 0, done = 0;
      await Promise.all(Array.from({ length: 3 }, async () => {
        while (next < files.length && alive()) { const f = files[next++]; await getFingerprint(f, times(f)).catch(e => unreadable(f, e)); bar(from + ++done / files.length * (to - from)); }
      }));
    };
    await load(along, f => z(f).slice(-4, -1), 0, 0.7); // zwei fast gleich lange Fassungen haben davon mindestens zwei gemeinsam
    if (!alive()) return [];
    const narrower = groups(along, f => f.abdruck.bild, 1);
    await load(narrower.flat(), z, 0.7, 1);
    return alive() ? narrower.flatMap(g => groups(g, f => f.abdruck.bild, Math.min(3, ...g.map(f => z(f).length)))) : [];
  }
  function unreadable(f, e) { if (/Abgebrochen/.test(e)) return; f.abdruck = { fuer: jobKey(f), bild: {} }; log(f.info.name, String(e)); }

  // ───────── Fenster ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-doppelt' });
  d.setAttribute('aria-labelledby', 'doppelt-titel');
  document.body.append(d);
  d.addEventListener('close', () => { run++; callModule('liste', 'stopp').catch(() => {}); });
  d.addEventListener('click', ev => { if (ev.target.closest('[data-close]')) d.close(); });
  const head = '<div class="dlg-head"><h2 id="doppelt-titel">Doppelte Videos</h2><button class="btn small" data-close>Schließen</button></div>';
  function showRun() {
    d.innerHTML = `${head}<p>Gleich lange Videos werden Bild für Bild verglichen …</p><div class="bar-prog" role="progressbar" aria-label="Fortschritt" aria-valuemin="0" aria-valuemax="100"><i></i></div>`;
    d.showModal();
  }
  function bar(v) { const b = d.querySelector('.bar-prog'); if (!b) return; b.setAttribute('aria-valuenow', Math.round(v * 100)); b.firstElementChild.style.width = `${v * 100}%`; }
  const free = f => !['running', 'done'].includes(f.status);
  function showGroups(l) {
    const n = l.reduce((a, g) => a + g.length - 1, 0);
    d.innerHTML = `${head}<p>${l.length === 1 ? 'Diese Videos zeigen dasselbe.' : `${l.length} Gruppen von Videos zeigen dasselbe.`} Angekreuzte werden ausgelassen, die Dateien selbst bleiben, wo sie sind.</p><div class="doppelt-liste">` + l.map(g =>
      `<section>${g.map((f, i) => `<label class="doppelt-zeile"><input type="checkbox" data-id="${f.id}"${i && free(f) ? ' checked' : ''}${free(f) ? '' : ' disabled'}><span><b translate="no" title="${esc(f.path)}">${esc(f.info.name)}</b><small translate="no">${esc(dirname(f.path))}</small></span>` +
        `<em>${f.info.width}×${f.info.height} · ${esc(f.info.codec.toUpperCase())} · ${fmtBytes(f.info.size)}</em></label>`).join('')}</section>`).join('') +
      `</div><div class="dlg-foot"><button class="btn" data-close>Alle behalten</button><button class="btn primary" data-los>Angekreuzte auslassen</button></div>`;
    if (!d.open) d.showModal();
    const go = d.querySelector('[data-los]'), on = () => [...d.querySelectorAll('input:checked')].map(x => byId(x.dataset.id)).filter(Boolean);
    d.querySelector('.doppelt-liste').onchange = () => { go.disabled = !on().length; };
    go.onclick = () => { const x = on(); d.close(); setOff(x, true); toast(`${nFiles(x.length)} als doppelt ausgelassen.`, false, { label: 'Rückgängig', fn: undo }); };
    go.focus();
    return n;
  }
  /** Markierung in der Zeile der Datei. */
  function badge(f) {
    const x = f.doppelt;
    if (!x || !state.files.includes(x.mit)) return '';
    return `<span class="q-tag" title="${esc(`Zeigt dasselbe wie „${x.mit.info.name}“`)}">doppelt</span>`;
  }
  Palette.source(() => state.files.length > 1 ? [{ group: 'Warteschlange', text: 'Doppelte Videos finden …', hints: 'Duplikate gleicher Inhalt', fn: search }] : []);
  return { search, compare, badge };
})();
