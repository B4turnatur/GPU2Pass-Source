// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Vorarbeiten: Das Programm fängt mit den nächsten Dateien schon an, solange auf der Grafikkarte etwas frei ist (Rust: vorlauf.rs).
// Während der Liste gilt das für die Dateien nach der laufenden. Vor dem Start gilt es für die ersten der Liste: Klickst du dann auf Start, sind sie
// schon weit oder fertig. Bis zum Start entsteht kein Ergebnis und kein Original wird angefasst.
'use strict';
const HeadStart = (() => {
  const DELAY = 700;        // so lange muss die Liste stehen, bevor es losgeht
  const LONG_S = 300;        // Videos über fünf Minuten fangen vor dem Klick nicht an: Dann ändert man oft noch etwas
  const EXPIRY_MS = 10 * 60e3; // nicht gestartet: wieder wegräumen
  const MAX_JOBS = 6;
  let waitTimer = 0, expiryTimer = 0, announced = '', expired = '';
  let leftOver = new Set(); // blieb nach einem Durchgang übrig (abgebrochen, angehalten): fängt nicht von selbst wieder an

  /** Der Auftrag genau so, wie er startet. Nur dann passt die Vorarbeit dazu. */
  function job(f, outs = new Set()) {
    const job = buildJob(f);
    // Zwei Quellen mit demselben Ausgabenamen (a.mp4 und a.mkv, oder gleiche Namen aus verschiedenen Ordnern): nicht das eben Fertige überschreiben
    if (outs.has(pathKey(job.output)) && !job.replace) { job.on_exists = 'rename'; job.overwrite = false; }
    // „Nochmal“: das eigene Ergebnis von vorhin liegt noch da. Statt mit „gibt es schon“ zu scheitern, kommt das neue daneben
    if (f.nochmal && job.on_exists === 'error' && !job.replace) job.on_exists = 'rename';
    return job;
  }
  const turbo = f => { const C = cfg(f); return C.mode === 'smart' && C.smart.turbo && C.smart.target === 'vmaf' && !OutputName.uses(C.out.suffix, 'nr'); }; // die Nummer steht erst beim Start fest
  /** Die ersten aus `l` in der Reihenfolge, in der sie drankommen. */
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
  /** Gerade ist `f` mit `job` gestartet. */
  async function afterStart(f, job) {
    clearTimeout(expiryTimer);
    announced = '';
    const run = state.run, goOn = () => state.running && state.run === run && !state.hold && !state.stopAll;
    if (!run || !goOn()) return;
    const l = S.app.vorarbeiten ? await jobList(Groups.order().filter(x => x !== f && x.status === 'queued' && !x.off), run) : [];
    if (goOn()) await invoke('plane_voraus', { laufend: job, naechste: l }).catch(() => {});
  }
  const standDown = () => { clearTimeout(waitTimer); clearTimeout(expiryTimer); if (!announced) return; announced = ''; invoke('plane_voraus', { laufend: null, naechste: [] }).catch(() => {}); };
  /** Durchgang zu Ende oder angehalten. */
  function end() { leftOver = new Set(state.files.map(f => f.id)); announced = 'x'; standDown(); }

  const canRun = () => S.app.vorarbeiten && !state.running && !start.busy && !state.probe && !extra.current && !S.app.zeit_an;
  /** Nach jeder Änderung an Liste oder Einstellungen. */
  function later() {
    if (state.running) return;
    clearTimeout(waitTimer);
    waitTimer = setTimeout(() => calm().catch(e => log('', String(e))), DELAY);
  }
  async function calm() {
    if (state.running || start.busy) return; // ab jetzt gehören die Vorarbeiten zum Durchgang
    const l = state.files.filter(f => f.status === 'ready' && !f.off && !leftOver.has(f.id));
    if (!canRun() || !l.length) return standDown();
    const jobs = await jobList(Groups.order().filter(f => l.includes(f)), { outs: new Set() });
    const long = jobs.findIndex(j => !(byId(j.id)?.info.duration <= LONG_S)), short = long < 0 ? jobs : jobs.slice(0, long), tagOf = JSON.stringify(short);
    if (!short.length) return standDown();
    if (tagOf === announced || tagOf === expired) return;
    // Nicht in ein Spiel hinein und nicht auf Akku, auch wenn die Pausen dafür ausgeschaltet sind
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
