// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – replaced originals: overview of what lies in the recycle bin or the backup folder, bring it back, clear away old ones.
// Counterpart in Rust: src/liste/originale.rs. Nothing is deleted or moved on its own, not even after the days are over.
'use strict';
const Originals = (() => {
  const DA = { papierkorb: 'im Papierkorb', gesichert: 'im Sicherungsordner', geloescht: 'endgültig gelöscht', weg: 'nicht mehr da' };
  const DAY_MS = 864e5;
  let l = [];
  const sync = () => callModule('liste', 'sichern_in', { an: S.app.sichern, ordner: S.app.sichern_dir }).catch(e => log('', String(e)));
  const old = (l, days, now = Date.now()) => l.filter(e => e.da === 'gesichert' && now - e.t > days * DAY_MS);
  const sum = l => l.reduce((a, e) => a + e.bytes, 0);
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-originale' });
  d.setAttribute('aria-labelledby', 'originale-titel');
  document.body.append(d);
  async function getList() { l = await callModule('liste', 'originale'); return l; }
  function paint() {
    const g = l.filter(e => e.da === 'gesichert'), p = l.filter(e => e.da === 'papierkorb'), a = old(l, S.app.sichern_tage), list = l.slice(0, 300);
    d.innerHTML = `<div class="dlg-head"><h2 id="originale-titel">Ersetzte Originale</h2><button class="btn small" data-close>Schließen</button></div>
      <p>${l.length ? `Im Papierkorb: ${p.length} (${fmtBytes(sum(p))}) · im Sicherungsordner: ${g.length} (${fmtBytes(sum(g))}). Von selbst wird nichts gelöscht.` : 'Hier steht später jedes Original, das GPU2Pass durch die kleinere Datei ersetzt hat.'}</p>
      ${a.length ? `<div class="rt-warn"><b>${a.length === 1 ? 'Ein gesichertes Original ist' : `${a.length} gesicherte Originale sind`} älter als ${S.app.sichern_tage} Tage (${fmtBytes(sum(a))}).</b><button class="btn small" data-tu="alt">In den Papierkorb</button></div>` : ''}
      <div class="hist-list">${list.map(e => `<div class="hist-row"><div><b translate="no" title="${esc(e.original)}">${esc(basename(e.original))}</b><span>${new Date(e.t).toLocaleString(Language.locale, { dateStyle: 'medium', timeStyle: 'short' })} · <span>${DA[e.da]}</span> · ${fmtBytes(e.bytes)} → ${fmtBytes(e.neu_bytes)}</span></div>
        ${['papierkorb', 'gesichert'].includes(e.da) ? `<button class="btn small" data-tu="zurueck" data-t="${e.t}" title="Legt das Original neben die neue Datei. Beide bleiben.">Zurückholen</button>` : ''}${e.da === 'gesichert' ? `<button class="btn small" data-tu="korb" data-t="${e.t}">In den Papierkorb</button>` : ''}${e.neu_da ? `<button class="btn ghost small" data-tu="zeig" data-t="${e.t}">Neue zeigen</button>` : ''}</div>`).join('')}</div>
      <div class="dlg-foot">${l.some(e => ['weg', 'geloescht'].includes(e.da)) ? '<button class="btn" data-tu="vergiss">Einträge ohne Original entfernen</button>' : ''}</div>`;
  }
  async function tidy(ts) {
    const w = l.filter(e => ts.includes(e.t));
    if (!await ask({ title: 'In den Papierkorb legen?', text: `${w.length === 1 ? 'Ein gesichertes Original kommt' : `${w.length} gesicherte Originale kommen`} in den Papierkorb (${fmtBytes(sum(w))}). Von dort kannst du sie noch zurückholen. Platz wird erst frei, wenn du den Papierkorb leerst.`, ok: 'In den Papierkorb' })) return;
    try { const r = await callModule('liste', 'originale_wegraeumen', { t: ts }); toast(r.fehler || `${r.n} ${r.n === 1 ? 'Original' : 'Originale'} in den Papierkorb gelegt.`, !!r.fehler); } catch (e) { toast(e, true); }
    await getList();
    if (d.open) paint();
  }
  d.addEventListener('click', async ev => {
    const b = ev.target.closest('button'), act = b?.dataset.tu, t = +b?.dataset.t, e = l.find(x => x.t === t);
    if (b && 'close' in b.dataset) return d.close();
    if (!act) return;
    if (act === 'zeig') return invoke('reveal', { path: e.neu });
    if (act === 'zurueck') { b.disabled = true; try { const p = await callModule('liste', 'original_zurueck', { t }); toast(`Zurückgeholt: ${basename(p)}`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: p }) }); } catch (x) { toast(x, true); } }
    if (act === 'vergiss') await callModule('liste', 'originale_vergessen', { t: l.filter(x => ['weg', 'geloescht'].includes(x.da)).map(x => x.t) }).catch(x => toast(x, true));
    if (act === 'korb' || act === 'alt') { d.close(); await tidy(act === 'alt' ? old(l, S.app.sichern_tage).map(x => x.t) : [t]); if (!$('dialog[open]')) d.showModal(); }
    await getList().catch(x => toast(x, true));
    paint();
  });
  async function open() { if ($('dialog[open]')) return; try { await getList(); } catch (e) { return toast(e, true); } paint(); d.showModal(); }
  /** At the start: if something is older than wanted, it asks instead of acting. */
  async function remind() {
    if (!S.app.sichern) return;
    const a = old(await getList().catch(() => []), S.app.sichern_tage);
    if (a.length) toast(`${a.length} gesicherte ${a.length === 1 ? 'Original ist' : 'Originale sind'} älter als ${S.app.sichern_tage} Tage (${fmtBytes(sum(a))}).`, false, { label: 'Ansehen', fn: open });
  }
  $('#btn-originale').onclick = open;
  $('#btn-sichern-dir').onclick = async () => { const p = await T.dialog.open({ directory: true }); if (p) { S.app.sichern_dir = p; settingsChanged('app.sichern_dir'); sync(); } };
  Palette.source(() => [{ group: 'Warteschlange', text: 'Ersetzte Originale …', hints: 'Papierkorb Sicherung zurückholen wiederherstellen', fn: open }]);
  return { sync, open, remind };
})();
