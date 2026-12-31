// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – nach Absturz oder Stromausfall: was war fertig, was liegt halb herum, wie geht es weiter.
// Gegenstück in Rust: src/liste/lauf.rs (Merkzettel je Auftrag). Gelöscht wird nur nach einer Frage und nur, was auf dem Zettel steht.
'use strict';
const Rettung = (() => {
  const KEY = 'gpu2pass.lauf.v1';
  const beginne = () => store(KEY, { t: Date.now() }), ende = () => { try { localStorage.removeItem(KEY); } catch { /* egal */ } };
  /** Was der Zettel über eine Datei weiß, auf die Liste übertragen. Fertiges läuft nicht noch einmal. */
  function uebertrage(l, files = state.files) {
    let fertig = 0;
    for (const b of l) {
      const f = files.find(x => pathKey(x.path) === pathKey(b.quelle) && !['done', 'running'].includes(x.status) && (!x.fassung || b.ziele.some(z => pathKey(z).includes(x.custom?.out.suffix?.toLowerCase() || '\0'))));
      if (!f || !b.fertig && !b.ersetzt) continue;
      f.status = 'done';
      f.result = { outputs: b.ersetzt ? [b.ersetzt] : b.ziele, in_bytes: b.bytes, out_bytes: b.ersetzt ? f.info.size : b.out_bytes, seconds: 0, trimmed: !isWhole(f), smart: null, skipped: false, discarded: false, replaced: !!b.ersetzt, deleted: false,
        note: b.ersetzt ? 'Kurz vor der Unterbrechung ersetzt. Bitte einmal ansehen.' : 'Kurz vor der Unterbrechung fertig geworden. Bitte einmal ansehen.' };
      f.job = { mode: cfg(f).mode };
      fertig++;
    }
    return fertig;
  }
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-rettung' });
  d.setAttribute('aria-labelledby', 'rettung-titel');
  document.body.append(d);
  let befund = [];
  /** Arbeitsordner von Smart: damit geht es dort weiter, wo es aufgehört hat. */
  const zumWeitermachen = r => r.ordner && /\.(work|turbo)$/i.test(r.pfad);
  const loesche = async l => { try { const r = await modul('liste', 'unterbrochen_erledigt', { loeschen: l.map(x => x.pfad) }); return r.bytes; } catch (e) { toast(e, true); log('', String(e)); return 0; } };
  async function pruefe() {
    const war = load(KEY);
    ende();
    try { befund = await modul('liste', 'unterbrochen'); } catch (e) { log('', String(e)); befund = []; }
    if (!befund.length && !war) return;
    const fertig = uebertrage(befund), offen = state.files.filter(f => !f.off && f.status !== 'done'), reste = befund.flatMap(b => b.reste).filter((r, i, l) => l.findIndex(x => x.pfad === r.pfad) === i), sicher = befund.flatMap(b => b.sicherungen);
    render();
    saveQueue(true);
    if (!offen.length && !reste.length && !sicher.length) { loesche([]); return; }
    male(fertig, offen, reste, sicher);
    if (!$('dialog[open]')) { d.showModal(); d.querySelector('.primary, [data-spaeter]').focus(); }
  }
  function male(fertig, offen, reste, sicher) {
    const bytes = reste.reduce((a, r) => a + r.bytes, 0), geht = offen.length > 0 && S.mode !== 'join';
    d.innerHTML = `<h2 id="rettung-titel">Die Arbeit wurde unterbrochen</h2><p>GPU2Pass wurde beim letzten Mal mitten in der Warteschlange beendet. ${offen.length ? `${offen.length === 1 ? 'Eine Datei ist' : `${offen.length} Dateien sind`} noch offen.` : 'Alle Dateien sind fertig.'} Fertige laufen nicht noch einmal.${sicher.length ? '' : ' Die Originale sind unberührt.'}</p>` +
      (sicher.length ? `<div class="rt-warn"><b>Ein Original liegt noch unter einem Sicherungsnamen</b>${sicher.map((s, i) => `<div class="hist-row"><div><b translate="no" title="${esc(s.pfad)}">${esc(basename(s.pfad))}</b><span>${s.fehlt ? 'Der richtige Name ist frei.' : 'Unter dem richtigen Namen liegt auch eine Datei. Bitte selbst vergleichen.'}</span></div><button class="btn small" data-zeig="${i}">Zeigen</button>${s.fehlt ? `<button class="btn small" data-zurueck="${i}">Namen zurückgeben</button>` : ''}</div>`).join('')}</div>` : '') +
      (reste.length ? `<h3>Halbfertige Zwischendateien · ${fmtBytes(bytes)}</h3><div class="hist-list">${reste.map(r => `<div class="hist-row"><div><b translate="no" title="${esc(r.pfad)}">${esc(basename(r.pfad))}</b><span>${zumWeitermachen(r) ? 'Arbeitsordner, damit geht es schneller weiter' : r.ordner ? 'Teile eines Videos, allein nicht brauchbar' : 'halbes Video, nicht brauchbar'}</span></div><span class="hist-size">${fmtBytes(r.bytes)}</span></div>`).join('')}</div>` : '') +
      `<div class="dlg-foot"><button class="btn" data-spaeter>Später entscheiden</button>${reste.length ? `<button class="btn" data-weg>Zwischendateien löschen</button>` : ''}${geht ? '<button class="btn primary" data-weiter>Weitermachen</button>' : ''}</div>`;
    d.onclick = async ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.dataset.zeig) return invoke('reveal', { path: sicher[b.dataset.zeig].pfad });
      if (b.dataset.zurueck) try { await modul('liste', 'sicherung_zurueck', { pfad: sicher[b.dataset.zurueck].pfad }); toast('Das Original hat seinen Namen wieder.'); sicher.splice(b.dataset.zurueck, 1); return male(fertig, offen, reste, sicher); } catch (e) { return toast(e, true); }
      d.close();
      if ('weg' in b.dataset) { const n = await loesche(reste); if (n) toast(`${fmtBytes(n)} frei gemacht.`); }
      if ('weiter' in b.dataset) { await loesche(reste.filter(r => !zumWeitermachen(r))); zeigeAnsicht('video'); start(offen.filter(f => state.files.includes(f)), false); }
    };
  }
  if (window.__mock) Object.assign(__mock.module.liste ||= {}, { unterbrochen: () => __mock.unterbrochen || [], unterbrochen_erledigt: a => { __mock.geloescht = a.loeschen; return { bytes: 1e6 }; }, sicherung_zurueck: () => 'x' });
  return { beginne, ende, pruefe, uebertrage };
})();
