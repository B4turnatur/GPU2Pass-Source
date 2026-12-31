// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – runs target size jobs one after the other. If the queue is working, it pauses after the current file, lets them pass and goes on.
// Counterpart in Rust: src/target_size.rs. Used by target-size.list.js.
'use strict';
const GroesseLauf = (() => {
  /** Known upload limits, marked on the scale. Sources: Discord help "File Attachments FAQ" and WhatsApp help, as of 2026-12-24. */
  const ZIELE = [
    { id: 'dc10', name: 'Discord', mb: 10, titel: 'Für Server oder Konten, bei denen noch die alte Grenze gilt' },
    { id: 'dc20', name: 'Discord', mb: 20, titel: 'Grenze ohne Abo' },
    { id: 'dc50', name: 'Nitro Basic', mb: 50, titel: 'Discord mit Nitro Basic' },
    { id: 'dc500', name: 'Nitro', mb: 500, titel: 'Discord mit Nitro' },
    { id: 'wa', name: 'WhatsApp', mb: 64, titel: 'Grenze für Videos' },
  ];
  const VIDEO = /\.(mkv|mp4|mov|webm|m4v|avi|flv|m?ts|m2ts|wmv|mpe?g|3gp|ogv|vob|mxf)$/i;
  /** Can this file be brought to a target size? */
  const geht = pfad => !!pfad && VIDEO.test(pfad) && (!state.tools || state.tools.encoders.includes('h264_nvenc'));

  const reihe = [];
  let laeuft = null, halt = false, rest = [], spaeter = null;
  /** The area shows the progress itself while it is open. */
  const zeigtSelbst = () => ansichtJetzt === 'groesse' && document.hasFocus();
  /** Do something once nothing waits here any more. false = nothing is waiting, do it now. */
  function danach(fn) { if (!reihe.length && !laeuft) return false; spaeter = fn; return true; }
  function schief(a, e) { const text = e?.message || String(e); a.ende({ fehler: text }); if (!a.still) toast(text, true); }
  async function fertig(a, pfad) {
    log(a.name, `Gespeichert: ${pfad}`);
    if (a.kopieren) try { await invoke('copy_files', { paths: [pfad] }); } catch (e) { return schief(a, e); }
    if (!a.still && !zeigtSelbst()) toast(a.kopieren ? 'Liegt in der Zwischenablage. Mit Strg+V einfügen.' : 'Gespeichert.', false, { label: 'Zeigen', fn: () => invoke('reveal', { path: pfad }) });
    a.ende({ pfad });
  }
  async function gib(a) {
    const r = await modul('groesse', 'vorschau', a.plan).catch(e => ({ fehler: e }));
    if (r.fehler) return schief(a, r.fehler);
    if (r.art === 'original') return fertig(a, a.pfad); // nothing to encode, works next to other work
    reihe.push(a);
    dran();
    if (a.still || zeigtSelbst()) return;
    const vor = laeuft === a ? '' : laeuft?.name || state.files.find(f => f.status === 'running')?.info.name || extra.jetzt?.titel;
    toast(laeuft === a ? 'Wird klein gemacht …' : vor ? `Kommt gleich nach „${vor}“ dran.` : 'Kommt gleich dran.');
  }
  /** The next one, as soon as nothing else is encoding. */
  async function dran() {
    if (!reihe.length || laeuft || extra.jetzt || state.probe || start.busy) return;
    if (state.running) {
      if (!halt && !state.hold && !state.run?.join) { halt = true; state.hold = 'groesse'; rest = []; render(); }
      return;
    }
    const a = laeuft = reihe.shift();
    try {
      const r = await starteExtra({ art: 'groesse', titel: `Wunschgröße: ${a.name}`, ausgabe: a.ausgabe, plan: a.plan, still: a.still });
      if (r) await fertig(a, r.outputs[0]); else a.ende({});
    } catch (e) { schief(a, e); }
    laeuft = null;
    if (reihe.length) return dran();
    const l = rest.map(byId).filter(f => f && f.status === 'ready' && !f.off);
    halt = false; rest = [];
    const tu = spaeter;
    spaeter = null;
    if (l.length && !state.running && !extra.jetzt) return start(l, true); // was confirmed when the queue was started
    if (!state.running) tu?.(); // if a new queue is running by now, that one decides at its end
  }
  // Goes on only if the pause is still mine: after "stop on errors" or a click on "stop afterwards" that choice counts
  listen('job-done', x => { if (halt && !istExtra(x.id) && state.running) rest = x.cancelled || state.stopAll || state.hold !== 'groesse' ? [] : state.files.filter(f => f.status === 'queued' && !f.off).map(f => f.id); });
  listen('queue-done', () => setTimeout(dran, 60));
  setInterval(() => { if (reihe.length) dran(); }, 1000);

  /** `a` = { pfad, name, plan, ausgabe: folder ('' = next to the original), kopieren, marke, still } → { pfad } | { fehler } | {} if cancelled */
  const starte = a => new Promise(ende => gib({ ...a, ende }));
  return { ZIELE, geht, starte, danach, get reihe() { return reihe; }, get laeuft() { return laeuft; } };
})();
