// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – nach Absturz oder Stromausfall: was war fertig, was liegt halb herum, wie geht es weiter.
// Gegenstück in Rust: src/liste/lauf.rs (Merkzettel je Auftrag). Gelöscht wird nur nach einer Frage und nur, was auf dem Zettel steht.
'use strict';
const Recovery = (() => {
  const KEY = 'gpu2pass.lauf.v1';
  const begin = () => store(KEY, { t: Date.now() }), forget = () => { try { localStorage.removeItem(KEY); } catch { /* egal */ } };
  /** Was der Zettel über eine Datei weiß, auf die Liste übertragen. Fertiges läuft nicht noch einmal. */
  function transfer(l, files = state.files) {
    let done = 0;
    for (const b of l) {
      const f = files.find(x => pathKey(x.path) === pathKey(b.quelle) && !['done', 'running'].includes(x.status) && (!x.fassung || b.ziele.some(z => pathKey(z).includes(x.custom?.out.suffix?.toLowerCase() || '\0'))));
      if (!f || !b.fertig && !b.ersetzt) continue;
      f.status = 'done';
      f.result = { outputs: b.ersetzt ? [b.ersetzt] : b.ziele, in_bytes: b.bytes, out_bytes: b.ersetzt ? f.info.size : b.out_bytes, seconds: 0, trimmed: !isWhole(f), smart: null, skipped: false, discarded: false, replaced: !!b.ersetzt, deleted: false,
        note: b.ersetzt ? 'Kurz vor der Unterbrechung ersetzt. Bitte einmal ansehen.' : 'Kurz vor der Unterbrechung fertig geworden. Bitte einmal ansehen.' };
      f.job = { mode: cfg(f).mode };
      done++;
    }
    return done;
  }
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-rettung' });
  d.setAttribute('aria-labelledby', 'rettung-titel');
  document.body.append(d);
  let findings = [];
  /** Arbeitsordner von Smart: damit geht es dort weiter, wo es aufgehört hat. */
  const resumable = r => r.ordner && /\.(work|turbo)$/i.test(r.pfad);
  const wipe = async l => { try { const r = await callModule('liste', 'unterbrochen_erledigt', { loeschen: l.map(x => x.pfad) }); return r.bytes; } catch (e) { toast(e, true); log('', String(e)); return 0; } };
  async function check() {
    const lastRun = load(KEY);
    forget();
    try { findings = await callModule('liste', 'unterbrochen'); } catch (e) { log('', String(e)); findings = []; }
    if (!findings.length && !lastRun) return;
    const done = transfer(findings), pending = state.files.filter(f => !f.off && f.status !== 'done'), leftovers = findings.flatMap(b => b.reste).filter((r, i, l) => l.findIndex(x => x.pfad === r.pfad) === i), backups = findings.flatMap(b => b.sicherungen);
    render();
    saveQueue(true);
    if (!pending.length && !leftovers.length && !backups.length) { wipe([]); return; }
    paint(done, pending, leftovers, backups);
    if (!$('dialog[open]')) { d.showModal(); d.querySelector('.primary, [data-spaeter]').focus(); }
  }
  function paint(done, pending, leftovers, backups) {
    const bytes = leftovers.reduce((a, r) => a + r.bytes, 0), works = pending.length > 0 && S.mode !== 'join';
    d.innerHTML = `<h2 id="rettung-titel">Die Arbeit wurde unterbrochen</h2><p>GPU2Pass wurde beim letzten Mal mitten in der Warteschlange beendet. ${pending.length ? `${pending.length === 1 ? 'Eine Datei ist' : `${pending.length} Dateien sind`} noch offen.` : 'Alle Dateien sind fertig.'} Fertige laufen nicht noch einmal.${backups.length ? '' : ' Die Originale sind unberührt.'}</p>` +
      (backups.length ? `<div class="rt-warn"><b>Ein Original liegt noch unter einem Sicherungsnamen</b>${backups.map((s, i) => `<div class="hist-row"><div><b translate="no" title="${esc(s.pfad)}">${esc(basename(s.pfad))}</b><span>${s.fehlt ? 'Der richtige Name ist frei.' : 'Unter dem richtigen Namen liegt auch eine Datei. Bitte selbst vergleichen.'}</span></div><button class="btn small" data-zeig="${i}">Zeigen</button>${s.fehlt ? `<button class="btn small" data-zurueck="${i}">Namen zurückgeben</button>` : ''}</div>`).join('')}</div>` : '') +
      (leftovers.length ? `<h3>Halbfertige Zwischendateien · ${fmtBytes(bytes)}</h3><div class="hist-list">${leftovers.map(r => `<div class="hist-row"><div><b translate="no" title="${esc(r.pfad)}">${esc(basename(r.pfad))}</b><span>${resumable(r) ? 'Arbeitsordner, damit geht es schneller weiter' : r.ordner ? 'Teile eines Videos, allein nicht brauchbar' : 'halbes Video, nicht brauchbar'}</span></div><span class="hist-size">${fmtBytes(r.bytes)}</span></div>`).join('')}</div>` : '') +
      `<div class="dlg-foot"><button class="btn" data-spaeter>Später entscheiden</button>${leftovers.length ? `<button class="btn" data-weg>Zwischendateien löschen</button>` : ''}${works ? '<button class="btn primary" data-weiter>Weitermachen</button>' : ''}</div>`;
    d.onclick = async ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.dataset.zeig) return invoke('reveal', { path: backups[b.dataset.zeig].pfad });
      if (b.dataset.zurueck) try { await callModule('liste', 'sicherung_zurueck', { pfad: backups[b.dataset.zurueck].pfad }); toast('Das Original hat seinen Namen wieder.'); backups.splice(b.dataset.zurueck, 1); return paint(done, pending, leftovers, backups); } catch (e) { return toast(e, true); }
      d.close();
      if ('weg' in b.dataset) { const n = await wipe(leftovers); if (n) toast(`${fmtBytes(n)} frei gemacht.`); }
      if ('weiter' in b.dataset) { await wipe(leftovers.filter(r => !resumable(r))); showArea('video'); start(pending.filter(f => state.files.includes(f)), false); }
    };
  }
  return { begin, forget, check };
})();
