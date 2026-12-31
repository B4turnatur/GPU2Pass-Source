// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – head start: the app already begins with the next files as long as something is free on the graphics card (Rust: head_start.rs).
// While the list is running, that goes for the files after the current one. Before the start it goes for the first ones of the list: when you click start,
// they are far along or done. Until then no result is created and no original is touched.
'use strict';
const HeadStart = (() => {
  const DELAY = 700;        // the list has to rest for this long before it begins
  const LONG_S = 300;        // videos longer than five minutes do not begin before the click: people often still change something then
  const EXPIRY_MS = 10 * 60e3; // not started: clear it away again
  const MAX_JOBS = 6;
  let waitTimer = 0, expiryTimer = 0, announced = '', expired = '';
  let leftOver = new Set(); // left over after a run (cancelled, stopped): does not begin again on its own

  /** The job exactly the way it starts. Only then the head start fits it. */
  function job(f, outs = new Set()) {
    const job = buildJob(f);
    // Two sources with the same output name (a.mp4 and a.mkv, or equal names from different folders): do not overwrite what was just finished
    if (outs.has(pathKey(job.output)) && !job.replace) { job.on_exists = 'rename'; job.overwrite = false; }
    // "Again": its own earlier result is still there. Instead of failing with "exists already", the new one goes next to it
    if (f.nochmal && job.on_exists === 'error' && !job.replace) job.on_exists = 'rename';
    return job;
  }
  const turbo = f => { const C = cfg(f); return C.mode === 'smart' && C.smart.turbo && C.smart.target === 'vmaf' && !OutputName.uses(C.out.suffix, 'nr'); }; // the number is only settled at the start
  /** The first ones of `l` in the order in which they come up. */
  function order(l) {
    const rest = [...l], v = [];
    while (rest.length && v.length < MAX_JOBS) {
      const n = QueueView.nextOf(rest);
      rest.splice(rest.indexOf(n), 1);
      v.push(n);
    }
    return v;
  }
  async function jobList(l, run) {
    const v = [];
    for (const f of order(l)) {
      if (!turbo(f)) break;
      await OutputName.prepare(f, run);
      v.push(job(f, run.outs));
    }
    return v;
  }
  /** `f` has just started with `job`. */
  async function afterStart(f, job) {
    clearTimeout(expiryTimer);
    announced = '';
    const run = state.run, goOn = () => state.running && state.run === run && !state.hold && !state.stopAll;
    if (!run || !goOn()) return;
    const l = S.app.vorarbeiten ? await jobList(Groups.order().filter(x => x !== f && x.status === 'queued' && !x.off), run) : [];
    if (goOn()) await invoke('plane_voraus', { laufend: job, naechste: l }).catch(() => {});
  }
  const standDown = () => { clearTimeout(waitTimer); clearTimeout(expiryTimer); if (!announced) return; announced = ''; invoke('plane_voraus', { laufend: null, naechste: [] }).catch(() => {}); };
  /** The run is over or was stopped. */
  function end() { leftOver = new Set(state.files.map(f => f.id)); announced = 'x'; standDown(); }

  const canRun = () => S.app.vorarbeiten && !state.running && !start.busy && !state.probe && !extra.current && !S.app.zeit_an;
  /** After every change to the list or the settings. */
  function later() {
    if (state.running) return;
    clearTimeout(waitTimer);
    waitTimer = setTimeout(() => calm().catch(e => log('', String(e))), DELAY);
  }
  async function calm() {
    if (state.running || start.busy) return; // from now on the head start belongs to the run
    const l = state.files.filter(f => f.status === 'ready' && !f.off && !leftOver.has(f.id));
    if (!canRun() || !l.length) return standDown();
    const jobs = await jobList(Groups.order().filter(f => l.includes(f)), { outs: new Set() });
    const long = jobs.findIndex(j => !(byId(j.id)?.info.duration <= LONG_S)), short = long < 0 ? jobs : jobs.slice(0, long), tagOf = JSON.stringify(short);
    if (!short.length) return standDown();
    if (tagOf === announced || tagOf === expired) return;
    // Not into a game and not on battery, even if the pauses for that are switched off
    const a = { ...S.app, pause_vollbild: true, pause_akku: true, pause_heiss: false };
    if (AutoPause.check(a, { lage: await callModule('liste', 'lage', { programme: AutoPause.programNames(a.pause_programme) }) }).length) return standDown();
    if (!canRun()) return;
    announced = tagOf;
    expired = '';
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(() => { expired = announced; standDown(); }, EXPIRY_MS);
    await invoke('plane_voraus', { laufend: null, naechste: short }).catch(e => log('', String(e)));
  }
  return { job, afterStart, end, later };
})();
