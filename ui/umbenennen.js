// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – eine Videodatei umbenennen (F2), überall gleich: Warteschlange, Editor, Strg+K. Gegenstück in Rust: src/mediathek/dateien.rs.
// Umbenannt wird die Datei selbst. Untertitel daneben kommen mit, Vorhandenes wird nie überschrieben, „Rückgängig“ steht in der Meldung.
'use strict';
const Umbenennen = (() => {
  const ruf = (befehl, a) => modul('mediathek', befehl, a), VERBOTEN = /[\\/:*?"<>|\x00-\x1f]|\.$/;
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-name' });
  d.setAttribute('aria-labelledby', 'dlg-name-titel');
  d.innerHTML = `<form><h2 id="dlg-name-titel">Umbenennen</h2><div class="name-feld"><input type="text" id="name-neu" maxlength="240" spellcheck="false" autocomplete="off" aria-label="Neuer Name" aria-describedby="name-fehler"><span translate="no" id="name-endung"></span></div>
    <p class="hint warnt" id="name-fehler" role="alert"></p><div class="dlg-foot"><span class="spacer"></span><button type="button" class="btn" data-zu>Abbrechen</button><button class="btn primary" id="name-los">Umbenennen</button></div></form>`;
  document.body.append(d);
  const feld = d.querySelector('#name-neu'), fehler = d.querySelector('#name-fehler'), los = d.querySelector('#name-los');
  let pfad = '', laeuft = false;
  const endung = p => basename(p).slice(stem(p).length);
  const zielPfad = (p, name) => `${dirname(p).replace(/\\$/, '')}\\${name}${endung(p)}`;
  /** Warum es gerade nicht geht; '' = geht. */
  const belegt = p => state.files.some(f => f.status === 'running' && pathKey(f.path) === pathKey(p)) ? `„${basename(p)}“ wird gerade verarbeitet. Danach geht es.`
    : state.probe || extra.jetzt ? 'Erst wenn der laufende Durchgang fertig ist.' : '';

  function auf(p) {
    if (!p || d.open || $('dialog[open]')) return;
    const nein = belegt(p);
    if (nein) return toast(nein, true);
    pfad = p;
    fehler.textContent = '';
    feld.value = stem(p);
    d.querySelector('#name-endung').textContent = endung(p);
    d.showModal();
    feld.select();
  }
  async function umbenennen() {
    const p = pfad, name = feld.value.trim(), nach = zielPfad(p, name);
    const nein = !name ? 'Der Name ist leer.' : VERBOTEN.test(name) ? 'Dieser Name geht nicht. Verboten sind \\ / : * ? " < > | und ein Punkt am Ende.' : belegt(p);
    if (nein) return nein;
    if (nach === p) return '';
    const { paare: [erg] } = await ruf('pruefe', { art: 'verschieben', paare: [{ von: p, nach }] });
    if (erg.fehler) return erg.fehler;
    const r = await ruf('ausfuehren', { art: 'verschieben', titel: 'Umbenennen', paare: [{ von: p, nach }, ...erg.dazu] });
    Mediathek.wendeAn('verschieben', r.ok);
    if (!r.ok.some(x => x.von === p)) return r.fehler[0]?.text || 'Die Datei ließ sich nicht umbenennen.';
    for (const f of r.fehler) log(basename(f.von), f.text);
    d.close(); // sonst hängt die Meldung im Fenster
    toast('Datei umbenannt.', false, Dateien.schritt('Datei umbenannt', () => Mediathek.zurueck(r.id)));
    return '';
  }
  d.querySelector('form').addEventListener('submit', async ev => {
    ev.preventDefault();
    if (laeuft) return;
    laeuft = los.disabled = true;
    let text;
    try { text = await umbenennen(); } catch (e) { text = String(e); }
    laeuft = los.disabled = false;
    fehler.textContent = text;
    if (text) feld.focus(); else d.close();
  });
  feld.addEventListener('input', () => { fehler.textContent = ''; });
  d.addEventListener('click', ev => { if (ev.target.closest('[data-zu]') && !laeuft) d.close(); });
  d.addEventListener('cancel', ev => { if (laeuft) ev.preventDefault(); });

  /** Dateien heißen jetzt anders ([{ von, nach }]): Liste mit Schnitt und Ergebnis, Vorschau, alle Bereiche, Verlauf und „Zuletzt“ zeigen auf den neuen Namen. */
  function folge(paare) {
    const neu = new Map(paare.map(x => [pathKey(x.von), x.nach])), um = p => neu.get(pathKey(p || '')) ?? p;
    let vorschau = false, liste = false, verlauf = false;
    for (const f of state.files) {
      const nach = um(f.path), out = f.result?.outputs;
      if (out?.some(o => um(o) !== o)) { f.result.outputs = out.map(um); liste = true; }
      if (nach === f.path) continue;
      Object.assign(f, { path: nach });
      Object.assign(f.info, { path: nach, name: basename(nach) });
      if (f.root && !pathKey(nach).startsWith(pathKey(f.root))) f.root = '';
      liste = true;
      vorschau ||= f === cur();
    }
    for (const h of hist) if (um(h.p) !== h.p || um(h.o) !== h.o) { if (um(h.p) !== h.p) h.n = basename(um(h.p)); h.p = um(h.p); h.o = um(h.o); verlauf = true; }
    if (verlauf) store(KEY_HIST, hist);
    GroesseListe.umbenannt(um);
    Ordnervideos.veraltet();
    if (vorschau) loadPreview(); // die alte Adresse gibt es nicht mehr; der Zeiger bleibt stehen
    if (liste) render();
  }

  const datei = f => ({ label: 'Umbenennen …', off: f.status === 'running', fn: () => auf(f.path) });
  Palette.quelle(() => ansichtJetzt === 'video' && cur() ? [{ gruppe: 'Warteschlange', text: 'Datei umbenennen …', auch: 'Name ändern', taste: Kuerzel.zeige('umbenennen'), fn: () => auf(cur().path) }] : []);
  return { auf, datei, folge, zielPfad, VERBOTEN };
})();
