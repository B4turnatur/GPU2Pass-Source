// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Arbeitszeiten und Pausen: nur in bestimmten Stunden arbeiten, bei Spiel, Akku oder heißer Karte von selbst pausieren.
// Gilt für die Warteschlange, nicht für Aufträge der anderen Bereiche (eine Aufnahme darf nie von selbst anhalten).
// Gegenstück in Rust: src/liste/lage.rs.
'use strict';
const AutoPause = (() => {
  const QUIET_MS = 45e3, TICK_MS = 4000; // so lange muss der Grund weg sein, bevor es weitergeht; sonst ruckelt es bei jedem Alt+Tab
  let reasons = [], free = 0, auto = false, busy = false;
  const overridden = new Set(); // „Weiter“ gedrückt: dieser Grund zählt erst wieder, wenn er zwischendurch weg war
  const minutes = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null; };
  /** Darf um diese Zeit gearbeitet werden? Über Mitternacht gilt 22:00 bis 06:00 als eine Nacht. */
  function mayWork(a, d) {
    const from = minutes(a.zeit_von), to = minutes(a.zeit_bis), m = d.getHours() * 60 + d.getMinutes();
    if (!a.zeit_an || from === null || to === null || from === to || a.zeit_we && [0, 6].includes(d.getDay())) return true;
    return from < to ? m >= from && m < to : m >= from || m < to;
  }
  const programNames = t => String(t || '').split(/[,;\n]/).map(x => x.trim()).filter(Boolean).slice(0, 30);
  /** Alles, was gerade dagegen spricht: [{ id, text }]. `war` = Kennungen vom letzten Mal, damit die Temperatur nicht um den Grenzwert pendelt. */
  function check(a, { lage: situation = {}, jetzt: now = new Date(), war: previous = [] } = {}) {
    return [
      !mayWork(a, now) && { id: 'zeit', text: `wartet bis ${a.zeit_von}` },
      a.pause_vollbild && situation.vollbild && { id: 'vollbild', text: `Pause, weil „${situation.vollbild.replace(/\.exe$/i, '')}“ im Vollbild läuft` },
      situation.programme?.length && { id: 'programm', text: `Pause, weil „${situation.programme[0].replace(/\.exe$/i, '')}“ läuft` },
      a.pause_akku && situation.akku && { id: 'akku', text: 'Pause, weil der PC auf Akku läuft' },
    ].filter(Boolean);
  }
  const on = () => S.app.zeit_an || S.app.pause_vollbild || S.app.pause_akku || S.app.pause_heiss || programNames(S.app.pause_programme).length > 0;
  const running = () => state.running && !state.probe && !state.stopAll;
  async function tick() {
    if (busy) return;
    if (!running()) { reasons = []; free = 0; auto = false; overridden.clear(); return; }
    if (!on() && !reasons.length) return;
    busy = true;
    try {
      const a = S.app, programs = programNames(a.pause_programme);
      const situation = a.pause_vollbild || a.pause_akku || programs.length ? await callModule('liste', 'lage', { programme: programs }) : {};
      if (!running()) return;
      const all = check(a, { lage: situation, war: reasons.map(g => g.id) });
      for (const id of overridden) if (!all.some(g => g.id === id)) overridden.delete(id);
      const l = all.filter(g => !overridden.has(g.id));
      if (l.length) {
        const next = l[0].text !== reasons[0]?.text;
        reasons = l;
        free = 0;
        if (!state.paused) { await pauseQueue(true); auto = state.paused; }
        if (next && auto) { log('', l[0].text); renderBar(); }
      } else if (reasons.length) {
        free ||= Date.now();
        if (Date.now() - free >= (reasons.every(g => g.id === 'zeit') ? 0 : QUIET_MS)) resume();
      }
    } catch (e) { log('', String(e)); } finally { busy = false; }
  }
  async function resume() {
    reasons = [];
    free = 0;
    if (!auto) return;
    auto = false;
    if (state.paused) { await pauseQueue(false); log('', 'Es geht von selbst weiter.'); }
  }
  /** Knopf Pause / Weiter: wer selbst drückt, hat recht. */
  function byHand(pause) {
    if (!pause) reasons.forEach(g => overridden.add(g.id));
    if (!pause && reasons.length) toast('Läuft weiter, obwohl eigentlich Pause wäre. Beim nächsten Mal wird wieder pausiert.');
    reasons = [];
    auto = false;
  }
  setInterval(tick, TICK_MS);
  Palette.source(() => [{ group: 'Warteschlange', text: 'Arbeitszeiten und Pausen …', hints: 'nachts Spiel Vollbild Akku Temperatur automatisch pausieren', fn: () => { if (currentArea !== 'video') showArea('video'); showRow($('#zeit-zeile')); } }]);
  return { tick, byHand, check, programNames, get text() { return auto && reasons[0]?.text || ''; }, get wartet() { return auto; } };
})();
