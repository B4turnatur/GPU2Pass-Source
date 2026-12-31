// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – kleine Helfer rund ums Ergebnis: Vergleichsbild speichern, Verlauf als Tabelle.
// Gegenstück in Rust: src/mehr.rs
'use strict';
/** Seite von GPU2Pass im Browser öffnen: 'issue' = Fehler melden (mehr.rs kennt nur feste Adressen). */
const seite = was => invoke('open_page', { what: was }).catch(e => toast(e, true));
const webseite = () => seite('web');
if (window.__mock) Object.assign(__mock.commands, {
  save_image: a => { __mock.bild = a; },
});

// ───────── Vergleichsbild: das, was der Vergleich gerade zeigt, in voller Auflösung ─────────
/** Bild einer Seite, beim Original schon zugeschnitten, gedreht und gespiegelt. Über fetch, sonst sperrt das Fenster das Auslesen. */
async function cmpSeite(pfad, geo) {
  const bild = await createImageBitmap(await (await fetch(fileUrl(pfad))).blob());
  if (!geo || !geo.crop && !geo.rotate && !geo.flip) return bild;
  const [W, H] = [bild.width, bild.height], c = geo.crop || { x: 0, y: 0, w: W, h: H }, quer = geo.rotate % 180 !== 0;
  const n = new OffscreenCanvas(quer ? c.h : c.w, quer ? c.w : c.h), g = n.getContext('2d');
  g.translate(n.width / 2, n.height / 2);
  if (geo.flip) g.scale(geo.flip === 'h' ? -1 : 1, geo.flip === 'v' ? -1 : 1);
  g.rotate(geo.rotate * Math.PI / 180);
  g.drawImage(bild, c.x, c.y, c.w, c.h, -c.w / 2, -c.h / 2, c.w, c.h);
  return n;
}
/** Beschriftung auf dunklem Feld, `rechts` = am rechten Rand. */
function cmpSchild(g, text, x, y, hoch, rechts) {
  g.font = `600 ${hoch}px "Segoe UI", sans-serif`;
  const b = g.measureText(text).width + hoch * 1.2, l = rechts ? x - b : x;
  g.fillStyle = 'rgba(0, 0, 0, .68)';
  g.beginPath();
  g.roundRect(l, y, b, hoch * 1.9, hoch * 0.3);
  g.fill();
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.fillText(text, l + hoch * 0.6, y + hoch);
}
/** Fertiges Bild als Leinwand. Schieber: links Original, rechts Ergebnis; Nebeneinander: beide ganz. */
async function cmpBild() {
  const a = await cmpSeite($('#cmp-a').dataset.p, cmp.geo), b = await cmpSeite($('#cmp-b').dataset.p, null);
  const w = b.width, h = b.height, neben = cmp.mode === 'side', fuge = neben ? Math.max(2, Math.round(w / 400)) : 0;
  const n = document.createElement('canvas'), g = n.getContext('2d');
  n.width = neben ? w * 2 + fuge : w;
  n.height = h;
  g.imageSmoothingQuality = 'high';
  if (neben) { g.drawImage(a, 0, 0, w, h); g.drawImage(b, w + fuge, 0); }
  else {
    const x = Math.round(w * cmp.split);
    g.drawImage(b, 0, 0);
    g.save();
    g.beginPath();
    g.rect(0, 0, x, h);
    g.clip();
    g.drawImage(a, 0, 0, w, h);
    g.restore();
    g.fillStyle = '#fff';
    g.fillRect(x - Math.max(1, w / 1600), 0, Math.max(2, w / 800), h);
  }
  const hoch = Math.max(11, Math.round(h / 48)), rand = hoch;
  cmpSchild(g, $('#cmp-tag-a').textContent, rand, rand, hoch, false);
  cmpSchild(g, $('#cmp-tag-b').textContent, n.width - rand, rand, hoch, true);
  return n;
}
async function cmpSpeichern() {
  const k = $('#cmp-save');
  if (!cmp.open || k.disabled) return;
  if (cmp.playing) cmpPause();
  if (cmp.mode === 'diff') return toast('In der Ansicht „Unterschied“ geht das nicht. Bitte „Schieber“ oder „Nebeneinander“ wählen.');
  if (cmp.loading || !$('#cmp-a').dataset.p || !$('#cmp-b').dataset.p) return toast('Das Bild wird noch geladen – gleich nochmal drücken.');
  const zeit = fmtTime(cmpFrame() / cmp.fpsB).replace(/[:.]/g, '-');
  const out = await T.dialog.save({ defaultPath: `${dirname(cmp.b)}\\${stem(cmp.a)}_${Sprache.t('Vergleich')}_${zeit}.png`, filters: [{ name: 'PNG', extensions: ['png'] }, { name: 'JPG', extensions: ['jpg'] }] });
  if (!out) return;
  k.disabled = true;
  try {
    const n = await cmpBild(), art = /\.jpe?g$/i.test(out) ? 'image/jpeg' : 'image/png';
    const daten = n.toDataURL(art, 0.93);
    await invoke('save_image', { path: out, data: daten.slice(daten.indexOf(',') + 1) });
    toast(`Bild gespeichert: ${basename(out)}`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: out }) });
  } catch (e) { toast(e?.message || e, true); log('Vergleich', String(e?.message || e)); }
  k.disabled = false;
}
$('#cmp-save').onclick = cmpSpeichern;

// ───────── Verlauf als Tabelle ─────────
/** CSV für Excel: Trennzeichen und Komma nach Sprache, mit Kennung am Anfang, damit Umlaute stimmen. */
function verlaufCsv(liste) {
  const en = Sprache.ort.startsWith('en'), trenn = en ? ',' : ';', zahl = (v, n) => v == null || !Number.isFinite(v) ? '' : en ? v.toFixed(n) : v.toFixed(n).replace('.', ',');
  // Ein Name, der mit = + - @ beginnt, wäre in Excel eine Formel
  const feld = v => { let s = String(v ?? ''); if (/^[=+\-@\t]/.test(s) && !/^-?[\d.,]+$/.test(s)) s = `'${s}`; return /["\r\n;,]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const kopf = ['Datum', 'Dateiname', 'Art', 'Vorher (MB)', 'Nachher (MB)', 'Gespart (%)', 'VMAF', 'SSIMULACRA 2', 'CVVDP', 'Dauer (s)', 'Quelle', 'Ergebnis'].map(x => Sprache.t(x));
  const zeilen = liste.map(h => [new Date(h.t).toLocaleString('sv-SE'), h.n, Sprache.t(h.x ? 'verworfen' : KIND[h.m] || ''), zahl(h.i / 1048576, 1), zahl(h.b / 1048576, 1),
    h.f && h.i ? zahl((1 - h.b / h.i) * 100, 1) : '', zahl(h.v, 2), zahl(h.u, 2), zahl(h.j, 3), zahl(h.s, 1), h.p, h.x ? '' : h.o]);
  return '\ufeff' + [kopf, ...zeilen].map(z => z.map(feld).join(trenn)).join('\r\n') + '\r\n';
}
$('#hist-csv').onclick = async () => {
  if (!hist.length) return toast('Der Verlauf ist noch leer.');
  const out = await T.dialog.save({ defaultPath: `GPU2Pass_${Sprache.t('Verlauf')}_${new Date().toLocaleDateString('sv-SE')}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
  if (!out) return;
  try {
    await invoke('write_text', { path: out, text: verlaufCsv(hist) });
    toast(`Tabelle gespeichert: ${basename(out)}`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: out }) });
  } catch (e) { toast(e, true); }
};
