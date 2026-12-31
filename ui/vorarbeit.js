// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Vorarbeiten: Das Programm fängt mit den nächsten Dateien schon an, solange auf der Grafikkarte etwas frei ist (Rust: vorlauf.rs).
// Während der Liste gilt das für die Dateien nach der laufenden. Vor dem Start gilt es für die ersten der Liste: Klickst du dann auf Start, sind sie
// schon weit oder fertig. Bis zum Start entsteht kein Ergebnis und kein Original wird angefasst.
'use strict';
const Vorarbeit = (() => {
  const NACH = 700;        // so lange muss die Liste stehen, bevor es losgeht
  const LANG = 300;        // Videos über fünf Minuten fangen vor dem Klick nicht an: Dann ändert man oft noch etwas
  const VERFALL = 10 * 60e3; // nicht gestartet: wieder wegräumen
  const HOECHSTENS = 6;
  let warten = 0, verfall = 0, angemeldet = '', abgelaufen = '';
  let liegen = new Set(); // blieb nach einem Durchgang übrig (abgebrochen, angehalten): fängt nicht von selbst wieder an

  /** Der Auftrag genau so, wie er startet. Nur dann passt die Vorarbeit dazu. */
  function auftrag(f, outs = new Set()) {
    const job = buildJob(f);
    // Zwei Quellen mit demselben Ausgabenamen (a.mp4 und a.mkv, oder gleiche Namen aus verschiedenen Ordnern): nicht das eben Fertige überschreiben
    if (outs.has(pathKey(job.output)) && !job.replace) { job.on_exists = 'rename'; job.overwrite = false; }
    // „Nochmal“: das eigene Ergebnis von vorhin liegt noch da. Statt mit „gibt es schon“ zu scheitern, kommt das neue daneben
    if (f.nochmal && job.on_exists === 'error' && !job.replace) job.on_exists = 'rename';
    return job;
  }
  const turbo = f => { const C = cfg(f); return C.mode === 'smart' && C.smart.turbo && C.smart.target === 'vmaf' && !Namen.benutzt(C.out.suffix, 'nr'); }; // die Nummer steht erst beim Start fest
  /** Die ersten aus `l` in der Reihenfolge, in der sie drankommen. */
  function folge(l) {
    const rest = [...l], v = [];
    while (rest.length && v.length < HOECHSTENS) {
      const n = Ansicht.naechste(rest);
      rest.splice(rest.indexOf(n), 1);
      v.push(n);
    }
    return v;
  }
  async function auftraege(l, run) {
    const v = [];
    for (const f of folge(l)) {
      if (!turbo(f)) break;
      await Namen.bereite(f, run);
      v.push(auftrag(f, run.outs));
    }
    return v;
  }
  /** Gerade ist `f` mit `job` gestartet. */
  async function danach(f, job) {
    clearTimeout(verfall);
    angemeldet = '';
    const run = state.run, weiter = () => state.running && state.run === run && !state.hold && !state.stopAll;
    if (!run || !weiter()) return;
    const l = S.app.vorarbeiten ? await auftraege(Gruppen.folge().filter(x => x !== f && x.status === 'queued' && !x.off), run) : [];
    if (weiter()) await invoke('plane_voraus', { laufend: job, naechste: l }).catch(() => {});
  }
  const nichts = () => { clearTimeout(warten); clearTimeout(verfall); if (!angemeldet) return; angemeldet = ''; invoke('plane_voraus', { laufend: null, naechste: [] }).catch(() => {}); };
  /** Durchgang zu Ende oder angehalten. */
  function ende() { liegen = new Set(state.files.map(f => f.id)); angemeldet = 'x'; nichts(); }

  const frei = () => S.app.vorarbeiten && !state.running && !start.busy && !state.probe && !extra.jetzt && !S.app.zeit_an;
  /** Nach jeder Änderung an Liste oder Einstellungen. */
  function spaeter() {
    if (state.running) return;
    clearTimeout(warten);
    warten = setTimeout(() => ruhig().catch(e => log('', String(e))), NACH);
  }
  async function ruhig() {
    if (state.running || start.busy) return; // ab jetzt gehören die Vorarbeiten zum Durchgang
    const l = state.files.filter(f => f.status === 'ready' && !f.off && !liegen.has(f.id));
    if (!frei() || !l.length) return nichts();
    const jobs = await auftraege(Gruppen.folge().filter(f => l.includes(f)), { outs: new Set() });
    const lang = jobs.findIndex(j => !(byId(j.id)?.info.duration <= LANG)), kurz = lang < 0 ? jobs : jobs.slice(0, lang), kennung = JSON.stringify(kurz);
    if (!kurz.length) return nichts();
    if (kennung === angemeldet || kennung === abgelaufen) return;
    // Nicht in ein Spiel hinein und nicht auf Akku, auch wenn die Pausen dafür ausgeschaltet sind
    const a = { ...S.app, pause_vollbild: true, pause_akku: true, pause_heiss: false };
    if (Automatik.pruefe(a, { lage: await modul('liste', 'lage', { programme: Automatik.namen(a.pause_programme) }) }).length) return nichts();
    if (!frei()) return;
    angemeldet = kennung;
    abgelaufen = '';
    clearTimeout(verfall);
    verfall = setTimeout(() => { abgelaufen = angemeldet; nichts(); }, VERFALL);
    await invoke('plane_voraus', { laufend: null, naechste: kurz }).catch(e => log('', String(e)));
  }
  return { auftrag, danach, ende, spaeter, ruhig, folge };
})();
