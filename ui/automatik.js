// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Arbeitszeiten und Pausen: nur in bestimmten Stunden arbeiten, bei Spiel, Akku oder heißer Karte von selbst pausieren.
// Gilt für die Warteschlange, nicht für Aufträge der anderen Bereiche (eine Aufnahme darf nie von selbst anhalten).
// Gegenstück in Rust: src/liste/lage.rs.
'use strict';
const Automatik = (() => {
  const RUHE = 45e3, TAKT = 4000; // so lange muss der Grund weg sein, bevor es weitergeht; sonst ruckelt es bei jedem Alt+Tab
  let gruende = [], frei = 0, selbst = false, busy = false;
  const uebergangen = new Set(); // „Weiter“ gedrückt: dieser Grund zählt erst wieder, wenn er zwischendurch weg war
  const minuten = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null; };
  /** Darf um diese Zeit gearbeitet werden? Über Mitternacht gilt 22:00 bis 06:00 als eine Nacht. */
  function darf(a, d) {
    const von = minuten(a.zeit_von), bis = minuten(a.zeit_bis), m = d.getHours() * 60 + d.getMinutes();
    if (!a.zeit_an || von === null || bis === null || von === bis || a.zeit_we && [0, 6].includes(d.getDay())) return true;
    return von < bis ? m >= von && m < bis : m >= von || m < bis;
  }
  const namen = t => String(t || '').split(/[,;\n]/).map(x => x.trim()).filter(Boolean).slice(0, 30);
  /** Alles, was gerade dagegen spricht: [{ id, text }]. `war` = Kennungen vom letzten Mal, damit die Temperatur nicht um den Grenzwert pendelt. */
  function pruefe(a, { lage = {}, jetzt = new Date(), war = [] } = {}) {
    return [
      !darf(a, jetzt) && { id: 'zeit', text: `wartet bis ${a.zeit_von}` },
      a.pause_vollbild && lage.vollbild && { id: 'vollbild', text: `Pause, weil „${lage.vollbild.replace(/\.exe$/i, '')}“ im Vollbild läuft` },
      lage.programme?.length && { id: 'programm', text: `Pause, weil „${lage.programme[0].replace(/\.exe$/i, '')}“ läuft` },
      a.pause_akku && lage.akku && { id: 'akku', text: 'Pause, weil der PC auf Akku läuft' },
    ].filter(Boolean);
  }
  const an = () => S.app.zeit_an || S.app.pause_vollbild || S.app.pause_akku || S.app.pause_heiss || namen(S.app.pause_programme).length > 0;
  const laeuft = () => state.running && !state.probe && !state.stopAll;
  async function tick() {
    if (busy) return;
    if (!laeuft()) { gruende = []; frei = 0; selbst = false; uebergangen.clear(); return; }
    if (!an() && !gruende.length) return;
    busy = true;
    try {
      const a = S.app, programme = namen(a.pause_programme);
      const lage = a.pause_vollbild || a.pause_akku || programme.length ? await modul('liste', 'lage', { programme }) : {};
      if (!laeuft()) return;
      const alle = pruefe(a, { lage, war: gruende.map(g => g.id) });
      for (const id of uebergangen) if (!alle.some(g => g.id === id)) uebergangen.delete(id);
      const l = alle.filter(g => !uebergangen.has(g.id));
      if (l.length) {
        const neu = l[0].text !== gruende[0]?.text;
        gruende = l;
        frei = 0;
        if (!state.paused) { await pausiere(true); selbst = state.paused; }
        if (neu && selbst) { log('', l[0].text); renderBar(); }
      } else if (gruende.length) {
        frei ||= Date.now();
        if (Date.now() - frei >= (gruende.every(g => g.id === 'zeit') ? 0 : RUHE)) weiter();
      }
    } catch (e) { log('', String(e)); } finally { busy = false; }
  }
  async function weiter() {
    gruende = [];
    frei = 0;
    if (!selbst) return;
    selbst = false;
    if (state.paused) { await pausiere(false); log('', 'Es geht von selbst weiter.'); }
  }
  /** Knopf Pause / Weiter: wer selbst drückt, hat recht. */
  function vonHand(pause) {
    if (!pause) gruende.forEach(g => uebergangen.add(g.id));
    if (!pause && gruende.length) toast('Läuft weiter, obwohl eigentlich Pause wäre. Beim nächsten Mal wird wieder pausiert.');
    gruende = [];
    selbst = false;
  }
  setInterval(tick, TAKT);
  if (window.__mock) Object.assign(__mock.module.liste ||= {}, { lage: () => ({ vollbild: '', akku: false, programme: [], ...__mock.lage }) });
  Palette.quelle(() => [{ gruppe: 'Warteschlange', text: 'Arbeitszeiten und Pausen …', auch: 'nachts Spiel Vollbild Akku Temperatur automatisch pausieren', fn: () => { if (ansichtJetzt !== 'video') zeigeAnsicht('video'); zeigeZeile($('#zeit-zeile')); } }]);
  return { tick, vonHand, pruefe, darf, namen, get text() { return selbst && gruende[0]?.text || ''; }, get wartet() { return selbst; } };
})();
