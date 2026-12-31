// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Warteschlange als Datei speichern und laden (mit Schnitten, eigenen Einstellungen und Ergebnissen).
'use strict';
const Warteliste = (() => {
  const ART = 'GPU2Pass-Warteschlange';
  /** Inhalt der Datei prüfen → Liste wie in saveQueue(), sonst wird mit einem verständlichen Satz geworfen. */
  function lies(text) {
    let d;
    try { d = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { throw 'Diese Datei ist beschädigt oder keine Warteschlange.'; }
    if (isObj(d) && d.programm === 'GPU2Pass' && d.settings) throw 'Das ist eine Datei mit Einstellungen. Sie lässt sich unter Einstellungen → Sichern und Technik importieren.';
    if (!isObj(d) || d.art !== ART || !Array.isArray(d.dateien)) throw 'Diese Datei ist keine Warteschlange von GPU2Pass.';
    if (d.fassung > 1) throw 'Diese Warteschlange stammt aus einer neueren Fassung von GPU2Pass.';
    return d.dateien.filter(x => isObj(x) && typeof x.path === 'string' && x.path).map(x => ({ ...x, segs: Array.isArray(x.segs) ? x.segs.filter(s => Number.isFinite(s?.start) && Number.isFinite(s?.end)) : [],
      custom: isObj(x.custom) ? ohneLoeschen(merge(JOB_DEFAULTS, x.custom)) : null, geo: isObj(x.geo) ? x.geo : undefined }));
  }
  async function sichern() {
    if (!state.files.length) return toast('Die Liste ist leer.');
    const out = await T.dialog.save({ defaultPath: `${ART}_${new Date().toLocaleDateString('sv-SE')}.json`, filters: [{ name: 'Warteschlange', extensions: ['json'] }] });
    if (!out) return;
    try {
      await invoke('write_text', { path: out, text: JSON.stringify({ programm: 'GPU2Pass', art: ART, fassung: 1, dateien: listeZumMerken() }, null, 1) });
      toast(`Warteschlange gespeichert: ${basename(out)}`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: out }) });
    } catch (e) { toast(e, true); }
  }
  async function laden() {
    const path = await T.dialog.open({ multiple: false, filters: [{ name: 'Warteschlange', extensions: ['json'] }] });
    if (!path) return;
    let l;
    try { l = lies(await invoke('read_text', { path })); } catch (e) { return toast(e, true); }
    if (!l.length) return toast('In dieser Warteschlange stehen keine Dateien.');
    await reihe(l);
  }
  /** Einreihen und danach sagen, was fehlt. */
  async function reihe(l) {
    const alt = new Set(state.files), da = new Set(state.files.map(f => pathKey(f.path))), step = mark('Warteschlange geladen');
    await addPaths(l.map(x => x.path), l);
    const neu = state.files.filter(f => !alt.has(f)), jetzt = new Set(state.files.map(f => pathKey(f.path)));
    neu.forEach(f => step.drop.add(f));
    if (!neu.length) unmark(step);
    const schon = l.filter(x => da.has(pathKey(x.path))).length, weg = l.filter(x => !jetzt.has(pathKey(x.path)));
    toast([`${nFiles(neu.length)} geladen`, schon && `${schon} schon in der Liste`, weg.length && `${weg.length} nicht gefunden`].filter(Boolean).join(' · '), weg.length > 0);
    if (weg.length) zeigeFehlende(weg);
  }

  // ───────── Fehlende Dateien ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-fehlende' });
  d.setAttribute('aria-labelledby', 'fehlende-titel');
  document.body.append(d);
  d.addEventListener('click', ev => { if (ev.target.closest('[data-close]')) d.close(); });
  function zeigeFehlende(weg) {
    d.innerHTML = `<h2 id="fehlende-titel">${weg.length === 1 ? 'Eine Datei wurde nicht gefunden' : `${weg.length} Dateien wurden nicht gefunden`}</h2><p>Sie wurden verschoben, umbenannt oder gelöscht, oder das Laufwerk ist gerade nicht da. Schnitte und Einstellungen gehen nicht verloren: Liegen die Videos jetzt woanders, wähle den Ordner.</p>
      <ul class="fehlende" translate="no">${weg.slice(0, 200).map(x => `<li><b>${esc(basename(x.path))}</b><small>${esc(dirname(x.path))}</small></li>`).join('')}</ul>
      <div class="dlg-foot"><button class="btn" data-close>Ohne sie weitermachen</button><button class="btn primary" data-suche>In einem Ordner suchen …</button></div>`;
    d.querySelector('[data-suche]').onclick = async () => {
      const dir = await T.dialog.open({ directory: true });
      if (!dir) return;
      const da = (await invoke('expand_paths', { paths: [dir], recursive: true })).map(x => x.path ?? x), neu = finde(weg, da);
      if (!neu.length) return toast('In diesem Ordner liegt keine der Dateien.', true);
      d.close();
      const noch = weg.filter(x => !neu.some(n => n.alt === x));
      await reihe(neu.map(n => ({ ...n.alt, path: n.path, root: '' })));
      if (noch.length) zeigeFehlende(noch);
    };
    if (!d.open && !$('dialog[open]')) d.showModal();
  }
  /** Fehlende im Ordner wiederfinden: gleicher Dateiname, bei mehreren der ähnlichste Pfad (von hinten verglichen). */
  function finde(weg, pfade) {
    const teile = p => pathKey(p).split('\\').reverse(), naehe = (a, b) => { const x = teile(a), y = teile(b); let n = 0; while (n < x.length && x[n] === y[n]) n++; return n; };
    return weg.map(alt => { const p = pfade.filter(x => naehe(x, alt.path) > 0).sort((a, b) => naehe(b, alt.path) - naehe(a, alt.path))[0]; return p && { alt, path: p }; }).filter(Boolean);
  }
  Palette.quelle(() => [
    state.files.length && { gruppe: 'Warteschlange', text: 'Warteschlange speichern …', auch: 'Liste exportieren Datei', fn: sichern },
    { gruppe: 'Warteschlange', text: 'Warteschlange laden …', auch: 'Liste importieren öffnen', fn: laden },
  ].filter(Boolean));
  return { lies, sichern, laden, reihe, finde, liste: () => [{ label: 'Warteschlange speichern …', off: !state.files.length, fn: sichern }, { label: 'Warteschlange laden …', fn: laden }] };
})();
