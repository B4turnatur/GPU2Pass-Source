// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – small helpers around the result: save a comparison picture, history as a table.
// Counterpart in Rust: src/misc.rs
'use strict';
/** Open a page of GPU2Pass in the browser: 'issue' = report a bug (misc.rs only knows fixed addresses). */
const openPage = what => invoke('open_page', { what: what }).catch(e => toast(e, true));
const openWebsite = () => openPage('web');

// ───────── Comparison picture: what the comparison shows right now, in full resolution ─────────
/** Picture of one side, the original already cropped, rotated and mirrored. Loaded with fetch, otherwise the window does not allow reading the pixels. */
async function cmpSide(path, geo) {
  const picture = await createImageBitmap(await (await fetch(fileUrl(path))).blob());
  if (!geo || !geo.crop && !geo.rotate && !geo.flip) return picture;
  const [W, H] = [picture.width, picture.height], c = geo.crop || { x: 0, y: 0, w: W, h: H }, landscape = geo.rotate % 180 !== 0;
  const n = new OffscreenCanvas(landscape ? c.h : c.w, landscape ? c.w : c.h), g = n.getContext('2d');
  g.translate(n.width / 2, n.height / 2);
  if (geo.flip) g.scale(geo.flip === 'h' ? -1 : 1, geo.flip === 'v' ? -1 : 1);
  g.rotate(geo.rotate * Math.PI / 180);
  g.drawImage(picture, c.x, c.y, c.w, c.h, -c.w / 2, -c.h / 2, c.w, c.h);
  return n;
}
/** Label on a dark field, `right` = at the right edge. */
function cmpLabel(g, text, x, y, height, right) {
  g.font = `600 ${height}px "Segoe UI", sans-serif`;
  const b = g.measureText(text).width + height * 1.2, l = right ? x - b : x;
  g.fillStyle = 'rgba(0, 0, 0, .68)';
  g.beginPath();
  g.roundRect(l, y, b, height * 1.9, height * 0.3);
  g.fill();
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.fillText(text, l + height * 0.6, y + height);
}
/** Finished picture as a canvas. Slider: original on the left, result on the right; side by side: both in full. */
async function cmpPicture() {
  const a = await cmpSide($('#cmp-a').dataset.p, cmp.geo), b = await cmpSide($('#cmp-b').dataset.p, null);
  const w = b.width, h = b.height, beside = cmp.mode === 'side', gap = beside ? Math.max(2, Math.round(w / 400)) : 0;
  const n = document.createElement('canvas'), g = n.getContext('2d');
  n.width = beside ? w * 2 + gap : w;
  n.height = h;
  g.imageSmoothingQuality = 'high';
  if (beside) { g.drawImage(a, 0, 0, w, h); g.drawImage(b, w + gap, 0); }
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
  const height = Math.max(11, Math.round(h / 48)), margin = height;
  cmpLabel(g, $('#cmp-tag-a').textContent, margin, margin, height, false);
  cmpLabel(g, $('#cmp-tag-b').textContent, n.width - margin, margin, height, true);
  return n;
}
async function cmpSave() {
  const k = $('#cmp-save');
  if (!cmp.open || k.disabled) return;
  if (cmp.playing) cmpPause();
  if (cmp.mode === 'diff') return toast('In der Ansicht „Unterschied“ geht das nicht. Bitte „Schieber“ oder „Nebeneinander“ wählen.');
  if (cmp.loading || !$('#cmp-a').dataset.p || !$('#cmp-b').dataset.p) return toast('Das Bild wird noch geladen – gleich nochmal drücken.');
  const time = fmtTime(cmpFrame() / cmp.fpsB).replace(/[:.]/g, '-');
  const out = await T.dialog.save({ defaultPath: `${dirname(cmp.b)}\\${stem(cmp.a)}_${Language.t('Vergleich')}_${time}.png`, filters: [{ name: 'PNG', extensions: ['png'] }, { name: 'JPG', extensions: ['jpg'] }] });
  if (!out) return;
  k.disabled = true;
  try {
    const n = await cmpPicture(), kind = /\.jpe?g$/i.test(out) ? 'image/jpeg' : 'image/png';
    const data = n.toDataURL(kind, 0.93);
    await invoke('save_image', { path: out, data: data.slice(data.indexOf(',') + 1) });
    toast(`Bild gespeichert: ${basename(out)}`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: out }) });
  } catch (e) { toast(e?.message || e, true); log('Vergleich', String(e?.message || e)); }
  k.disabled = false;
}
$('#cmp-save').onclick = cmpSave;

// ───────── History as a table ─────────
/** CSV for Excel: separator and decimal mark by language, with a byte order mark so that umlauts are right. */
function historyCsv(list) {
  const en = Language.locale.startsWith('en'), delimiter = en ? ',' : ';', number = (v, n) => v == null || !Number.isFinite(v) ? '' : en ? v.toFixed(n) : v.toFixed(n).replace('.', ',');
  // A name that starts with = + - @ would be a formula in Excel
  const field = v => { let s = String(v ?? ''); if (/^[=+\-@\t]/.test(s) && !/^-?[\d.,]+$/.test(s)) s = `'${s}`; return /["\r\n;,]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const header = ['Datum', 'Dateiname', 'Art', 'Vorher (MB)', 'Nachher (MB)', 'Gespart (%)', 'VMAF', 'SSIMULACRA 2', 'CVVDP', 'Dauer (s)', 'Quelle', 'Ergebnis'].map(x => Language.t(x));
  const tableRows = list.map(h => [new Date(h.t).toLocaleString('sv-SE'), h.n, Language.t(h.x ? 'verworfen' : KIND[h.m] || ''), number(h.i / 1048576, 1), number(h.b / 1048576, 1),
    h.f && h.i ? number((1 - h.b / h.i) * 100, 1) : '', number(h.v, 2), number(h.u, 2), number(h.j, 3), number(h.s, 1), h.p, h.x ? '' : h.o]);
  return '\ufeff' + [header, ...tableRows].map(z => z.map(field).join(delimiter)).join('\r\n') + '\r\n';
}
$('#hist-csv').onclick = async () => {
  if (!hist.length) return toast('Der Verlauf ist noch leer.');
  const out = await T.dialog.save({ defaultPath: `GPU2Pass_${Language.t('Verlauf')}_${new Date().toLocaleDateString('sv-SE')}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
  if (!out) return;
  try {
    await invoke('write_text', { path: out, text: historyCsv(hist) });
    toast(`Tabelle gespeichert: ${basename(out)}`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: out }) });
  } catch (e) { toast(e, true); }
};
