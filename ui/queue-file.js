// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Warteschlange als Datei speichern und laden (mit Schnitten, eigenen Einstellungen und Ergebnissen).
'use strict';
const QueueFile = (() => {
  const KIND = 'GPU2Pass-Warteschlange';
  /** Inhalt der Datei prüfen → Liste wie in saveQueue(), sonst wird mit einem verständlichen Satz geworfen. */
  function parseQueue(text) {
    let d;
    try { d = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { throw 'Diese Datei ist beschädigt oder keine Warteschlange.'; }
    if (isObj(d) && d.programm === 'GPU2Pass' && d.settings) throw 'Das ist eine Datei mit Einstellungen. Sie lässt sich unter Einstellungen → Sichern und Technik importieren.';
    if (!isObj(d) || d.art !== KIND || !Array.isArray(d.dateien)) throw 'Diese Datei ist keine Warteschlange von GPU2Pass.';
    if (d.fassung > 1) throw 'Diese Warteschlange stammt aus einer neueren Fassung von GPU2Pass.';
    return d.dateien.filter(x => isObj(x) && typeof x.path === 'string' && x.path).map(x => ({ ...x, segs: Array.isArray(x.segs) ? x.segs.filter(s => Number.isFinite(s?.start) && Number.isFinite(s?.end)) : [],
      custom: isObj(x.custom) ? withoutDeleting(merge(JOB_DEFAULTS, x.custom)) : null, geo: isObj(x.geo) ? x.geo : undefined }));
  }
  async function saveFile() {
    if (!state.files.length) return toast('Die Liste ist leer.');
    const out = await T.dialog.save({ defaultPath: `${KIND}_${new Date().toLocaleDateString('sv-SE')}.json`, filters: [{ name: 'Warteschlange', extensions: ['json'] }] });
    if (!out) return;
    try {
      await invoke('write_text', { path: out, text: JSON.stringify({ programm: 'GPU2Pass', art: KIND, fassung: 1, dateien: queueToSave() }, null, 1) });
      toast(`Warteschlange gespeichert: ${basename(out)}`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: out }) });
    } catch (e) { toast(e, true); }
  }
  async function load() {
    const path = await T.dialog.open({ multiple: false, filters: [{ name: 'Warteschlange', extensions: ['json'] }] });
    if (!path) return;
    let l;
    try { l = parseQueue(await invoke('read_text', { path })); } catch (e) { return toast(e, true); }
    if (!l.length) return toast('In dieser Warteschlange stehen keine Dateien.');
    await enqueue(l);
  }
  /** Einreihen und danach sagen, was fehlt. */
  async function enqueue(l) {
    const old = new Set(state.files), have = new Set(state.files.map(f => pathKey(f.path))), step = mark('Warteschlange geladen');
    await addPaths(l.map(x => x.path), l);
    const next = state.files.filter(f => !old.has(f)), now = new Set(state.files.map(f => pathKey(f.path)));
    next.forEach(f => step.drop.add(f));
    if (!next.length) unmark(step);
    const already = l.filter(x => have.has(pathKey(x.path))).length, gone = l.filter(x => !now.has(pathKey(x.path)));
    toast([`${nFiles(next.length)} geladen`, already && `${already} schon in der Liste`, gone.length && `${gone.length} nicht gefunden`].filter(Boolean).join(' · '), gone.length > 0);
    if (gone.length) showMissing(gone);
  }

  // ───────── Fehlende Dateien ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-fehlende' });
  d.setAttribute('aria-labelledby', 'fehlende-titel');
  document.body.append(d);
  d.addEventListener('click', ev => { if (ev.target.closest('[data-close]')) d.close(); });
  function showMissing(gone) {
    d.innerHTML = `<h2 id="fehlende-titel">${gone.length === 1 ? 'Eine Datei wurde nicht gefunden' : `${gone.length} Dateien wurden nicht gefunden`}</h2><p>Sie wurden verschoben, umbenannt oder gelöscht, oder das Laufwerk ist gerade nicht da. Schnitte und Einstellungen gehen nicht verloren: Liegen die Videos jetzt woanders, wähle den Ordner.</p>
      <ul class="fehlende" translate="no">${gone.slice(0, 200).map(x => `<li><b>${esc(basename(x.path))}</b><small>${esc(dirname(x.path))}</small></li>`).join('')}</ul>
      <div class="dlg-foot"><button class="btn" data-close>Ohne sie weitermachen</button><button class="btn primary" data-suche>In einem Ordner suchen …</button></div>`;
    d.querySelector('[data-suche]').onclick = async () => {
      const dir = await T.dialog.open({ directory: true });
      if (!dir) return;
      const have = (await invoke('expand_paths', { paths: [dir], recursive: true })).map(x => x.path ?? x), next = find(gone, have);
      if (!next.length) return toast('In diesem Ordner liegt keine der Dateien.', true);
      d.close();
      const still = gone.filter(x => !next.some(n => n.alt === x));
      await enqueue(next.map(n => ({ ...n.alt, path: n.path, root: '' })));
      if (still.length) showMissing(still);
    };
    if (!d.open && !$('dialog[open]')) d.showModal();
  }
  /** Fehlende im Ordner wiederfinden: gleicher Dateiname, bei mehreren der ähnlichste Pfad (von hinten verglichen). */
  function find(gone, paths) {
    const parts = p => pathKey(p).split('\\').reverse(), closeness = (a, b) => { const x = parts(a), y = parts(b); let n = 0; while (n < x.length && x[n] === y[n]) n++; return n; };
    return gone.map(old => { const p = paths.filter(x => closeness(x, old.path) > 0).sort((a, b) => closeness(b, old.path) - closeness(a, old.path))[0]; return p && { alt: old, path: p }; }).filter(Boolean);
  }
  Palette.source(() => [
    state.files.length && { group: 'Warteschlange', text: 'Warteschlange speichern …', hints: 'Liste exportieren Datei', fn: saveFile },
    { group: 'Warteschlange', text: 'Warteschlange laden …', hints: 'Liste importieren öffnen', fn: load },
  ].filter(Boolean));
  return { listEntries: () => [{ label: 'Warteschlange speichern …', off: !state.files.length, fn: saveFile }, { label: 'Warteschlange laden …', fn: load }] };
})();
