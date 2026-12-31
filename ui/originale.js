// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – ersetzte Originale: Übersicht, was im Papierkorb oder im Sicherungsordner liegt, zurückholen, alte wegräumen.
// Gegenstück in Rust: src/liste/originale.rs. Von selbst wird nichts gelöscht oder verschoben, auch nicht nach Ablauf der Tage.
'use strict';
const Originale = (() => {
  const DA = { papierkorb: 'im Papierkorb', gesichert: 'im Sicherungsordner', geloescht: 'endgültig gelöscht', weg: 'nicht mehr da' };
  const TAG = 864e5;
  let l = [];
  const sync = () => modul('liste', 'sichern_in', { an: S.app.sichern, ordner: S.app.sichern_dir }).catch(e => log('', String(e)));
  const alt = (l, tage, jetzt = Date.now()) => l.filter(e => e.da === 'gesichert' && jetzt - e.t > tage * TAG);
  const summe = l => l.reduce((a, e) => a + e.bytes, 0);
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-originale' });
  d.setAttribute('aria-labelledby', 'originale-titel');
  document.body.append(d);
  async function hole() { l = await modul('liste', 'originale'); return l; }
  function male() {
    const g = l.filter(e => e.da === 'gesichert'), p = l.filter(e => e.da === 'papierkorb'), a = alt(l, S.app.sichern_tage), liste = l.slice(0, 300);
    d.innerHTML = `<div class="dlg-head"><h2 id="originale-titel">Ersetzte Originale</h2><button class="btn small" data-close>Schließen</button></div>
      <p>${l.length ? `Im Papierkorb: ${p.length} (${fmtBytes(summe(p))}) · im Sicherungsordner: ${g.length} (${fmtBytes(summe(g))}). Von selbst wird nichts gelöscht.` : 'Hier steht später jedes Original, das GPU2Pass durch die kleinere Datei ersetzt hat.'}</p>
      ${a.length ? `<div class="rt-warn"><b>${a.length === 1 ? 'Ein gesichertes Original ist' : `${a.length} gesicherte Originale sind`} älter als ${S.app.sichern_tage} Tage (${fmtBytes(summe(a))}).</b><button class="btn small" data-tu="alt">In den Papierkorb</button></div>` : ''}
      <div class="hist-list">${liste.map(e => `<div class="hist-row"><div><b translate="no" title="${esc(e.original)}">${esc(basename(e.original))}</b><span>${new Date(e.t).toLocaleString(Sprache.ort, { dateStyle: 'medium', timeStyle: 'short' })} · <span>${DA[e.da]}</span> · ${fmtBytes(e.bytes)} → ${fmtBytes(e.neu_bytes)}</span></div>
        ${['papierkorb', 'gesichert'].includes(e.da) ? `<button class="btn small" data-tu="zurueck" data-t="${e.t}" title="Legt das Original neben die neue Datei. Beide bleiben.">Zurückholen</button>` : ''}${e.da === 'gesichert' ? `<button class="btn small" data-tu="korb" data-t="${e.t}">In den Papierkorb</button>` : ''}${e.neu_da ? `<button class="btn ghost small" data-tu="zeig" data-t="${e.t}">Neue zeigen</button>` : ''}</div>`).join('')}</div>
      <div class="dlg-foot">${l.some(e => ['weg', 'geloescht'].includes(e.da)) ? '<button class="btn" data-tu="vergiss">Einträge ohne Original entfernen</button>' : ''}</div>`;
  }
  async function raeume(ts) {
    const w = l.filter(e => ts.includes(e.t));
    if (!await ask({ title: 'In den Papierkorb legen?', text: `${w.length === 1 ? 'Ein gesichertes Original kommt' : `${w.length} gesicherte Originale kommen`} in den Papierkorb (${fmtBytes(summe(w))}). Von dort kannst du sie noch zurückholen. Platz wird erst frei, wenn du den Papierkorb leerst.`, ok: 'In den Papierkorb' })) return;
    try { const r = await modul('liste', 'originale_wegraeumen', { t: ts }); toast(r.fehler || `${r.n} ${r.n === 1 ? 'Original' : 'Originale'} in den Papierkorb gelegt.`, !!r.fehler); } catch (e) { toast(e, true); }
    await hole();
    if (d.open) male();
  }
  d.addEventListener('click', async ev => {
    const b = ev.target.closest('button'), tu = b?.dataset.tu, t = +b?.dataset.t, e = l.find(x => x.t === t);
    if (b && 'close' in b.dataset) return d.close();
    if (!tu) return;
    if (tu === 'zeig') return invoke('reveal', { path: e.neu });
    if (tu === 'zurueck') { b.disabled = true; try { const p = await modul('liste', 'original_zurueck', { t }); toast(`Zurückgeholt: ${basename(p)}`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: p }) }); } catch (x) { toast(x, true); } }
    if (tu === 'vergiss') await modul('liste', 'originale_vergessen', { t: l.filter(x => ['weg', 'geloescht'].includes(x.da)).map(x => x.t) }).catch(x => toast(x, true));
    if (tu === 'korb' || tu === 'alt') { d.close(); await raeume(tu === 'alt' ? alt(l, S.app.sichern_tage).map(x => x.t) : [t]); if (!$('dialog[open]')) d.showModal(); }
    await hole().catch(x => toast(x, true));
    male();
  });
  async function auf() { if ($('dialog[open]')) return; try { await hole(); } catch (e) { return toast(e, true); } male(); d.showModal(); }
  /** Beim Start: Ist etwas älter als gewünscht, wird gefragt, nicht gehandelt. */
  async function erinnere() {
    if (!S.app.sichern) return;
    const a = alt(await hole().catch(() => []), S.app.sichern_tage);
    if (a.length) toast(`${a.length} gesicherte ${a.length === 1 ? 'Original ist' : 'Originale sind'} älter als ${S.app.sichern_tage} Tage (${fmtBytes(summe(a))}).`, false, { label: 'Ansehen', fn: auf });
  }
  $('#btn-originale').onclick = auf;
  $('#btn-sichern-dir').onclick = async () => { const p = await T.dialog.open({ directory: true }); if (p) { S.app.sichern_dir = p; settingsChanged('app.sichern_dir'); sync(); } };
  if (window.__mock) Object.assign(__mock.module.liste ||= {}, { sichern_in: a => { __mock.sichern = a; }, originale: () => __mock.originale || [], original_zurueck: () => 'D:\\Clips\\Runde (Original).mp4', originale_wegraeumen: a => ({ n: a.t.length, bytes: 1, fehler: '' }), originale_vergessen: () => null });
  Palette.quelle(() => [{ gruppe: 'Warteschlange', text: 'Ersetzte Originale …', auch: 'Papierkorb Sicherung zurückholen wiederherstellen', fn: auf }]);
  return { sync, auf, erinnere, alt };
})();
