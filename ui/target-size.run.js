// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – runs target size jobs one after the other. If the queue is working, it pauses after the current file, lets them pass and goes on.
// Counterpart in Rust: src/target_size.rs. Used by target-size.list.js.
'use strict';
const SizeRun = (() => {
  /** Known upload limits, marked on the scale. Sources: Discord help "File Attachments FAQ" and WhatsApp help, as of 2026-12-24. */
  const TARGETS = [
    { id: 'dc10', name: 'Discord', mb: 10, titel: 'Für Server oder Konten, bei denen noch die alte Grenze gilt' },
    { id: 'dc20', name: 'Discord', mb: 20, titel: 'Grenze ohne Abo' },
    { id: 'dc50', name: 'Nitro Basic', mb: 50, titel: 'Discord mit Nitro Basic' },
    { id: 'dc500', name: 'Nitro', mb: 500, titel: 'Discord mit Nitro' },
    { id: 'wa', name: 'WhatsApp', mb: 64, titel: 'Grenze für Videos' },
  ];
  const VIDEO = /\.(mkv|mp4|mov|webm|m4v|avi|flv|m?ts|m2ts|wmv|mpe?g|3gp|ogv|vob|mxf)$/i;
  /** Can this file be brought to a target size? */
  const works = path => !!path && VIDEO.test(path) && (!state.tools || state.tools.encoders.includes('h264_nvenc'));

  const queue = [];
  let running = null, halt = false, rest = [], later = null;
  /** The area shows the progress itself while it is open. */
  const showsItself = () => currentArea === 'groesse' && document.hasFocus();
  /** Do something once nothing waits here any more. false = nothing is waiting, do it now. */
  function afterAll(fn) { if (!queue.length && !running) return false; later = fn; return true; }
  function failed(a, e) { const text = e?.message || String(e); a.ende({ fehler: text }); if (!a.still) toast(text, true); }
  async function done(a, path) {
    log(a.name, `Gespeichert: ${path}`);
    if (a.kopieren) try { await invoke('copy_files', { paths: [path] }); } catch (e) { return failed(a, e); }
    if (!a.still && !showsItself()) toast(a.kopieren ? 'Liegt in der Zwischenablage. Mit Strg+V einfügen.' : 'Gespeichert.', false, { label: 'Zeigen', fn: () => invoke('reveal', { path: path }) });
    a.ende({ pfad: path });
  }
  async function prepare(a) {
    const r = await callModule('groesse', 'vorschau', a.plan).catch(e => ({ fehler: e }));
    if (r.fehler) return failed(a, r.fehler);
    if (r.art === 'original') return done(a, a.pfad); // nothing to encode, works next to other work
    queue.push(a);
    runNext();
    if (a.still || showsItself()) return;
    const ahead = running === a ? '' : running?.name || state.files.find(f => f.status === 'running')?.info.name || extra.current?.titel;
    toast(running === a ? 'Wird klein gemacht …' : ahead ? `Kommt gleich nach „${ahead}“ dran.` : 'Kommt gleich dran.');
  }
  /** The next one, as soon as nothing else is encoding. */
  async function runNext() {
    if (!queue.length || running || extra.current || state.probe || start.busy) return;
    if (state.running) {
      if (!halt && !state.hold && !state.run?.join) { halt = true; state.hold = 'groesse'; rest = []; render(); }
      return;
    }
    const a = running = queue.shift();
    try {
      const r = await startExtra({ art: 'groesse', titel: `Wunschgröße: ${a.name}`, ausgabe: a.ausgabe, plan: a.plan, still: a.still });
      if (r) await done(a, r.outputs[0]); else a.ende({});
    } catch (e) { failed(a, e); }
    running = null;
    if (queue.length) return runNext();
    const l = rest.map(byId).filter(f => f && f.status === 'ready' && !f.off);
    halt = false; rest = [];
    const act = later;
    later = null;
    if (l.length && !state.running && !extra.current) return start(l, true); // was confirmed when the queue was started
    if (!state.running) act?.(); // if a new queue is running by now, that one decides at its end
  }
  // Goes on only if the pause is still mine: after "stop on errors" or a click on "stop afterwards" that choice counts
  listen('job-done', x => { if (halt && !isExtra(x.id) && state.running) rest = x.cancelled || state.stopAll || state.hold !== 'groesse' ? [] : state.files.filter(f => f.status === 'queued' && !f.off).map(f => f.id); });
  listen('queue-done', () => setTimeout(runNext, 60));
  setInterval(() => { if (queue.length) runNext(); }, 1000);

  /** `a` = { pfad, name, plan, ausgabe: folder ('' = next to the original), kopieren, marke, still } → { pfad } | { fehler } | {} if cancelled */
  const begin = a => new Promise(end => prepare({ ...a, ende: end }));
  return { TARGETS, works, begin, afterAll, get queue() { return queue; }, get running() { return running; } };
})();
