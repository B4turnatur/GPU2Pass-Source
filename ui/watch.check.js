// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – "Ordner prüfen" in the area "Überwachen": which videos has GPU2Pass already made smaller, which not yet?
// Recognised by the entry in the details of the file (credit.rs), then by the history, then by the suffix in the name. Gelesen wird in src/liste.rs → lesen().
'use strict';
const Ordnerpruefung = (() => {
  const STAPEL = 24, FEHLER = { weg: 'nicht mehr da', wolke: 'liegt nur online', unlesbar: 'nicht lesbar' };
  /** Dateien in Gruppen teilen. `l` = [{ p, g: Größe, i: Angaben, fehler, o: Ordner }], `mehr` = Dateien aus dem Zielordner, nur zum Vergleichen, `da` = Ergebnisse aus dem Verlauf, die es noch gibt.
   *  fertig: von GPU2Pass encodiert · original: davon gibt es schon eine fertige Fassung · offen: noch nicht · fehler: nicht lesbar */
  function einordnen(l, mehr = [], da = new Set()) {
    const zusatz = [...new Set([Namen.kennung(S.out.suffix), '.g2p'])].filter(Boolean), ohneZusatz = p => { const n = stem(p).toLowerCase(), z = zusatz.find(x => n.endsWith(x) && n.length > x.length); return z ? n.slice(0, -z.length) : ''; };
    const verlauf = new Map(), ergebnisse = new Map(), namen = new Map(); // Original → Eintrag, Ergebnis → Eintrag, Name ohne Zusatz → Datei
    for (const h of hist) {
      if (!h.p || !h.o || h.x || !['smart', 'simple'].includes(h.m)) continue;
      if (!verlauf.has(pathKey(h.p))) verlauf.set(pathKey(h.p), h);
      if (!ergebnisse.has(pathKey(h.o))) ergebnisse.set(pathKey(h.o), h);
    }
    // Same path and same size as in the history: not replaced by something else since
    const laut = x => { const h = ergebnisse.get(pathKey(x.p)); return h && h.b === x.g ? h : null; }, eigen = x => !x.fehler && !!(x.i.by_gpu2pass || laut(x) || ohneZusatz(x.p));
    const gleichLang = (x, y) => Math.abs(y.i.duration - x.i.duration) <= Math.max(.2, x.i.duration * .002);
    for (const x of [...l, ...mehr]) if (!x.fehler && ohneZusatz(x.p)) namen.set(`${pathKey(dirname(x.p))}|${ohneZusatz(x.p)}`, x);
    const fassung = x => {
      const h = verlauf.get(pathKey(x.p));
      if (h && h.i === x.g && pathKey(h.o) !== pathKey(x.p) && da.has(pathKey(h.o))) return h.o;
      const y = namen.get(`${pathKey(dirname(x.p))}|${stem(x.p).toLowerCase()}`); // liegt daneben, heißt gleich, ist gleich lang und kleiner
      return y && y.g < x.g && gleichLang(x, y) ? y.p : '';
    };
    const raus = { fertig: [], original: [], offen: [], fehler: [] }, groesse = new Map([...l, ...mehr].map(x => [pathKey(x.p), x.g]));
    for (const x of l) {
      if (x.fehler) raus.fehler.push({ ...x, text: FEHLER[x.fehler] || x.fehler });
      else if (eigen(x)) raus.fertig.push({ ...x, vorher: laut(x)?.i || 0, text: x.i.by_gpu2pass ? 'Von GPU2Pass encodiert' : laut(x) ? 'Laut Verlauf von GPU2Pass encodiert' : 'Laut Namen von GPU2Pass encodiert' });
      else {
        const f = fassung(x);
        if (f) raus.original.push({ ...x, text: 'Fertige Fassung', name: basename(f), pfad: f, neu: groesse.get(pathKey(f)) || verlauf.get(pathKey(x.p))?.b || 0 });
        else { const text = Ueberwacht.passt(x.o, basename(x.p), { size: x.g, duration: x.i.duration }); raus.offen.push({ ...x, text, aus: !!text }); }
      }
    }
    raus.spart = raus.fertig.reduce((n, x) => n + Math.max(0, x.vorher - x.g), 0);
    return raus;
  }

  // ───────── Fenster ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-pruefung' });
  d.setAttribute('aria-labelledby', 'pr-titel');
  document.body.append(d);
  let lauf = 0;
  d.addEventListener('close', () => { lauf++; });
  const summe = l => fmtBytes(l.reduce((n, x) => n + x.g, 0)), videos = n => `${de(n, 0)} ${n === 1 ? 'Video' : 'Videos'}`;
  const kopf = l => `<div class="dlg-head"><h2 id="pr-titel">Ordner prüfen${l.length === 1 ? ` · <span translate="no">${esc(Ueberwacht.nameVon(l[0].pfad))}</span>` : ''}</h2><button class="btn small" data-zu>Schließen</button></div>`;
  const ausOrdner = async (pfad, unter) => (await invoke('expand_paths', { paths: [pfad], recursive: unter })).map(x => x.path ?? x);
  /** Alle Videos dieser Ordner lesen. `melde(gelesen, alle, Videos)` zwischendurch, liefert es false, hört es auf → null. */
  async function lies(ordner, melde = () => true) {
    const l = [], mehr = [], schon = new Set(), weg = [];
    const dazu = (raus, pfade, o) => { for (const p of pfade) if (!schon.has(pathKey(p))) { schon.add(pathKey(p)); raus.push({ p, o }); } };
    for (const o of ordner) {
      const pfade = await ausOrdner(o.pfad, o.unter);
      if (!pfade.length && !(await modul('mediathek', 'nur_ordner', { pfade: [o.pfad] })).length) weg.push(o);
      dazu(l, pfade.filter(p => (Ueberwacht.zu(p)?.pfad || o.pfad) === o.pfad && !Ueberwacht.weggelegt(o, p) && !Ueberwacht.ausgeschlossen(o, p)), o);
    }
    for (const o of ordner) if (o.ziel) dazu(mehr, await ausOrdner(o.ziel, true), o);
    const alle = [...l, ...mehr];
    for (let i = 0; i < alle.length; i += STAPEL) {
      if (melde(i, alle.length, l) === false) return null;
      const teil = alle.slice(i, i + STAPEL), r = await modul('liste', 'lesen', { pfade: teil.map(x => x.p) });
      teil.forEach((x, k) => Object.assign(x, { g: r[k].groesse || 0, zeit: r[k].zeit || 0, i: r[k].info, fehler: r[k].fehler }));
    }
    // Ergebnisse, die laut Verlauf woanders liegen: gibt es sie noch?
    const meine = new Set(l.map(x => pathKey(x.p))), da = new Set(alle.filter(x => !x.fehler).map(x => pathKey(x.p)));
    for (const h of hist) if (h.o && h.p && meine.has(pathKey(h.p)) && !da.has(pathKey(h.o)) && await invoke('file_exists', { path: h.o })) da.add(pathKey(h.o));
    return melde(alle.length, alle.length, l) === false ? null : { r: einordnen(l, mehr, da), weg };
  }
  /** Einen oder mehrere überwachte Ordner prüfen. */
  async function auf(ordner) {
    if ($('dialog[open]')) return;
    if (!state.tools?.ffmpeg) return toast('ffmpeg wird noch gesucht.');
    const mein = ++lauf, noch = () => mein === lauf && d.open;
    d.innerHTML = `${kopf(ordner)}<div class="pr-lauf"><p role="status">Die Ordner werden gelesen …</p><div class="bar-prog open"><i></i></div></div>`;
    d.showModal();
    try {
      const x = await lies(ordner, (i, n) => {
        if (!noch()) return false;
        d.querySelector('[role=status]').textContent = `${de(i, 0)} von ${de(n, 0)} Videos gelesen …`;
        d.querySelector('.bar-prog').classList.remove('open');
        d.querySelector('.bar-prog i').style.width = `${i / Math.max(1, n) * 100}%`;
      });
      if (x && noch()) zeige(ordner, x.r, x.weg);
    } catch (e) { if (noch()) { d.close(); toast(e, true); } }
  }
  /** Originale mit fertiger Fassung als Paare fürs Ersetzen (ersetzen.js). */
  const paare = l => l.filter(x => x.pfad).map(x => ({ orig: x.p, neu: x.pfad }));
  const GRUPPEN = [['offen', 'Noch nicht'], ['fertig', 'Von GPU2Pass'], ['original', 'Fertige Fassung da'], ['fehler', 'Nicht lesbar']];
  function zeige(ordner, r, weg) {
    const alle = r.fertig.length + r.original.length + r.offen.length + r.fehler.length, dran = r.offen.filter(x => !x.aus);
    let art = r.offen.length ? 'offen' : r.fertig.length ? 'fertig' : 'original';
    const liste = () => { const l = r[art]; return l.slice(0, 500).map((x, i) => `<button class="uw-zeile pr-zeile" data-i="${i}" title="Im Explorer zeigen"><b translate="no" title="${esc(x.p)}">${esc(basename(x.p))}</b><span title="${esc(x.name ? `${x.text}: ${x.name}` : x.text)}">${esc(x.text)}${x.name ? `: <span translate="no">${esc(x.name)}</span>` : ''}</span><span>${x.g ? fmtBytes(x.g) : ''}</span></button>`).join('') + (l.length > 500 ? `<p class="hint">und ${de(l.length - 500, 0)} weitere</p>` : '') || '<p class="uw-nichts">Hier ist nichts.</p>'; };
    const male = () => {
      d.querySelector('.pr-liste').innerHTML = liste();
      d.querySelectorAll('[data-art]').forEach(b => { b.classList.toggle('on', b.dataset.art === art); b.setAttribute('aria-pressed', b.dataset.art === art); });
    };
    const satz = !alle ? 'In diesem Ordner liegt noch kein Video.' : !r.fertig.length && !r.original.length ? 'Hier hat GPU2Pass noch nichts verkleinert.' : !r.offen.length ? 'Alles erledigt, hier ist nichts mehr offen.' : `${videos(r.offen.length)} ${r.offen.length === 1 ? 'ist' : 'sind'} noch offen.`;
    d.innerHTML = `${kopf(ordner)}
      <div class="pr-zahlen"><div><b>${de(r.fertig.length, 0)}</b><span>von GPU2Pass</span><small>${r.fertig.length ? summe(r.fertig) : '–'}</small></div><div><b>${de(r.original.length, 0)}</b><span>Originale mit fertiger Fassung</span><small>${r.original.length ? summe(r.original) : '–'}</small></div><div class="${r.offen.length ? 'offen' : ''}"><b>${de(r.offen.length, 0)}</b><span>noch nicht</span><small>${r.offen.length ? summe(r.offen) : '–'}</small></div></div>
      <p class="pr-satz"><span>${satz}</span>${r.spart > 0 ? ` <span>GPU2Pass hat hier schon ${fmtBytes(r.spart)} gespart.</span>` : ''}</p>
      ${weg.length ? `<p class="hint">Nicht erreichbar: <span translate="no">${esc(weg.map(o => Ueberwacht.nameVon(o.pfad)).join(', '))}</span></p>` : ''}
      ${alle ? `<div class="seg tight" role="group" aria-label="Anzeige">${GRUPPEN.filter(([k]) => r[k].length).map(([k, t]) => `<button data-art="${k}">${t} <span class="pr-n">${de(r[k].length, 0)}</span></button>`).join('')}</div>` : ''}
      <div class="pr-liste"></div>
      <div class="dlg-foot">${r.offen.length && !dran.length ? '<span class="hint">Was noch offen ist, lassen deine Einstellungen für diesen Ordner aus.</span>' : ''}<button class="btn" data-zu>Schließen</button>${r.original.length ? `<button class="btn" data-ersetzen>${videos(r.original.length)} ersetzen …</button>` : ''}${dran.length ? `<button class="btn primary" data-los>${videos(dran.length)} in die Liste legen</button>` : ''}</div>`;
    male();
    d.querySelector('[data-los]')?.focus();
    d.onclick = async ev => {
      const b = ev.target.closest('button');
      if (!b || b.dataset.zu !== undefined) return;
      if (b.dataset.art) { art = b.dataset.art; d.querySelector('.pr-liste').scrollTop = 0; return male(); }
      if (b.dataset.i) { const x = r[art][b.dataset.i]; return invoke('reveal', { path: x.pfad || x.p }); }
      if (b.dataset.ersetzen !== undefined) { d.close(); return Ersetzen.auf(paare(r.original), { fertig: () => Ordnervideos.veraltet() }); }
      if (b.dataset.los !== undefined) {
        d.close();
        zeigeAnsicht('video');
        for (const o of ordner) { const l = dran.filter(x => x.o === o).map(x => x.p); if (l.length) await addPaths(l, null, false, () => o.pfad, o); }
      }
    };
  }
  d.addEventListener('click', ev => { if (ev.target.closest('[data-zu]')) d.close(); });
  Palette.quelle(() => S.app.watch_dirs.length ? [{ gruppe: 'Überwachen', text: 'Alle überwachten Ordner prüfen', auch: 'schon verkleinert encodiert GPU2Pass erledigt', fn: () => auf(S.app.watch_dirs) }] : []);
  return { einordnen, auf, lies, paare, videos };
})();
