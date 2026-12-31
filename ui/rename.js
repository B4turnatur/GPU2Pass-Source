// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – rename a video file (F2), the same everywhere: queue, Ctrl+K. Counterpart in Rust: src/mediathek/dateien.rs.
// The file itself is renamed. Subtitles next to it come along, existing files are never overwritten, "Undo" is part of the message.
'use strict';
const Rename = (() => {
  const call = (command, a) => callModule('mediathek', command, a), FORBIDDEN = /[\\/:*?"<>|\x00-\x1f]|\.$/;
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-name' });
  d.setAttribute('aria-labelledby', 'dlg-name-titel');
  d.innerHTML = `<form><h2 id="dlg-name-titel">Umbenennen</h2><div class="name-feld"><input type="text" id="name-neu" maxlength="240" spellcheck="false" autocomplete="off" aria-label="Neuer Name" aria-describedby="name-fehler"><span translate="no" id="name-endung"></span></div>
    <p class="hint warnt" id="name-fehler" role="alert"></p><div class="dlg-foot"><span class="spacer"></span><button type="button" class="btn" data-zu>Abbrechen</button><button class="btn primary" id="name-los">Umbenennen</button></div></form>`;
  document.body.append(d);
  const field = d.querySelector('#name-neu'), error = d.querySelector('#name-fehler'), go = d.querySelector('#name-los');
  let path = '', running = false;
  const extension = p => basename(p).slice(stem(p).length);
  const targetPath = (p, name) => `${dirname(p).replace(/\\$/, '')}\\${name}${extension(p)}`;
  /** Why it does not work right now; '' = it works. */
  const blocked = p => state.files.some(f => f.status === 'running' && pathKey(f.path) === pathKey(p)) ? `„${basename(p)}“ wird gerade verarbeitet. Danach geht es.`
    : state.probe || extra.current ? 'Erst wenn der laufende Durchgang fertig ist.' : '';

  function open(p) {
    if (!p || d.open || $('dialog[open]')) return;
    const no = blocked(p);
    if (no) return toast(no, true);
    path = p;
    error.textContent = '';
    field.value = stem(p);
    d.querySelector('#name-endung').textContent = extension(p);
    d.showModal();
    field.select();
  }
  async function rename() {
    const p = path, name = field.value.trim(), to = targetPath(p, name);
    const no = !name ? 'Der Name ist leer.' : FORBIDDEN.test(name) ? 'Dieser Name geht nicht. Verboten sind \\ / : * ? " < > | und ein Punkt am Ende.' : blocked(p);
    if (no) return no;
    if (to === p) return '';
    const { paare: [res] } = await call('pruefe', { art: 'verschieben', paare: [{ von: p, nach: to }] });
    if (res.fehler) return res.fehler;
    const r = await call('ausfuehren', { art: 'verschieben', titel: 'Umbenennen', paare: [{ von: p, nach: to }, ...res.dazu] });
    Library.applyMoves('verschieben', r.ok);
    if (!r.ok.some(x => x.von === p)) return r.fehler[0]?.text || 'Die Datei ließ sich nicht umbenennen.';
    for (const f of r.fehler) log(basename(f.von), f.text);
    d.close(); // otherwise the message hangs in the window
    toast('Datei umbenannt.', false, Files.step('Datei umbenannt', () => Library.undoStep(r.id)));
    return '';
  }
  d.querySelector('form').addEventListener('submit', async ev => {
    ev.preventDefault();
    if (running) return;
    running = go.disabled = true;
    let text;
    try { text = await rename(); } catch (e) { text = String(e); }
    running = go.disabled = false;
    error.textContent = text;
    if (text) field.focus(); else d.close();
  });
  field.addEventListener('input', () => { error.textContent = ''; });
  d.addEventListener('click', ev => { if (ev.target.closest('[data-zu]') && !running) d.close(); });
  d.addEventListener('cancel', ev => { if (running) ev.preventDefault(); });

  /** Files have a different name now ([{ von (from), nach (to) }]): list with cuts and result, preview, all areas, history and "Recent" point to the new name. */
  function followRename(pairs) {
    const next = new Map(pairs.map(x => [pathKey(x.von), x.nach])), by = p => next.get(pathKey(p || '')) ?? p;
    let preview = false, list = false, histChanged = false;
    for (const f of state.files) {
      const to = by(f.path), out = f.result?.outputs;
      if (out?.some(o => by(o) !== o)) { f.result.outputs = out.map(by); list = true; }
      if (to === f.path) continue;
      Object.assign(f, { path: to });
      Object.assign(f.info, { path: to, name: basename(to) });
      if (f.root && !pathKey(to).startsWith(pathKey(f.root))) f.root = '';
      list = true;
      preview ||= f === cur();
    }
    for (const h of hist) if (by(h.p) !== h.p || by(h.o) !== h.o) { if (by(h.p) !== h.p) h.n = basename(by(h.p)); h.p = by(h.p); h.o = by(h.o); histChanged = true; }
    if (histChanged) store(KEY_HIST, hist);
    SizeList.renamed(by);
    FolderVideos.stale();
    if (preview) loadPreview(); // the old address no longer exists; the playhead stays where it is
    if (list) render();
  }

  const fileEntry = f => ({ label: 'Umbenennen …', off: f.status === 'running', fn: () => open(f.path) });
  Palette.source(() => currentArea === 'video' && cur() ? [{ group: 'Warteschlange', text: 'Datei umbenennen …', hints: 'Name ändern', key: Shortcuts.show('umbenennen'), fn: () => open(cur().path) }] : []);
  return { open, fileEntry, followRename, FORBIDDEN };
})();
