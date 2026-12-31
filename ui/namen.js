// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Name der Ausgabe: Zusatz („.g2p“) oder ganzes Muster („{ordner} {nr}“) mit Platzhaltern. Steht in der Einstellung `out.suffix`.
// Texte aus der Zeit vor 4.5 bleiben ein Zusatz hinter dem alten Namen (siehe ganz()).
'use strict';
const Namen = (() => {
  /** Platzhalter: [deutsch, englisch, Erklärung, Wert]. `x` = { f, C, nr } */
  const FELDER = [
    ['name', 'name', 'Name der Quelle', x => stem(x.f.path)],
    ['ordner', 'folder', 'Name des Ordners, in dem die Quelle liegt', x => basename(dirname(x.f.path))],
    ['aufnahme', 'recorded', 'Datum der Aufnahme, sonst das der Datei', x => x.f.aufnahme === undefined ? '…' : tag(x.f.aufnahme)],
    ['datum', 'date', 'Datum von heute', () => tag(Date.now())],
    ['aufloesung', 'resolution', 'Auflösung des Ergebnisses, z. B. 1080p', x => { const h = hoehe(x.f, x.C); return h ? `${h}p` : ''; }],
    ['bildrate', 'fps', 'Bilder je Sekunde des Ergebnisses', x => String(Math.round(bildrate(x.f, x.C)) || '')],
    ['nr', 'no', 'Fortlaufende Nummer: 001, 002 …', x => String(x.nr).padStart(3, '0')],
    ['codec', 'codec', 'Videoformat, z. B. av1', x => formatWort(x.C)],
    ['ziel', 'goal', 'Dein Ziel, z. B. vmaf93', x => zielWort(x.C)],
  ];
  const MAX = 200; // Windows erlaubt 255 Zeichen, dazu kommen Endung, „(2)“ und die Namen der Zwischendateien
  const tag = t => t > 0 ? new Date(t).toLocaleDateString('sv-SE') : '';
  const feld = n => FELDER.find(([de, en]) => de === n.toLowerCase() || en === n.toLowerCase());
  const benutzt = (muster, name) => [...muster.matchAll(/\{(\w+)\}/g)].some(m => feld(m[1])?.[0] === name);
  /** Ist der Text der ganze Name? Ja mit {name}, oder wenn er einen der neuen Platzhalter enthält und nicht wie ein Zusatz („_{nr}“) beginnt. */
  const ganz = muster => benutzt(muster, 'name') || /^[^\s._\-(\[+~]/.test(muster) && ['ordner', 'aufnahme', 'aufloesung', 'bildrate', 'nr'].some(n => benutzt(muster, n));

  function hoehe(f, C) {
    const [w, h] = outDims(f, geoFor(f, C)), will = VIRT.scaleOk(C) ? C.video.scale_h : 0;
    const neu = will > 0 && will < h ? will : h;
    return neu > 0 ? Math.round(Math.min(neu, w * neu / h)) : 0; // hochkant heißt auch „1080p“
  }
  const bildrate = (f, C) => ['simple', 'join'].includes(C.mode) && C.video.fps || f.info.fps;

  /** Was Windows in Namen nicht erlaubt: Sonderzeichen, Punkt und Leerzeichen am Ende, Gerätenamen wie CON. */
  function sauber(name) {
    let s = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = `_${s}`;
    return s;
  }
  /** Platzhalter ausfüllen. Unbekannte bleiben stehen, wie sie sind. */
  const fuelle = (muster, x) => muster.replace(/\{(\w+)\}/g, (alles, n) => { const e = feld(n); return e ? e[3](x) : alles; });
  /** Name der Ausgabe ohne Endung. `ersatz` = Zusatz, falls keiner eingestellt ist. */
  function name(f, C, nr = f.nr || (benutzt(C.out.suffix, 'nr') ? vorschauNr(f) : 1), ersatz = '') {
    const alt = stem(f.path), text = sauber(fuelle(C.out.suffix, { f, C, nr }));
    if (!ganz(C.out.suffix)) return alt + (text || ersatz);
    const s = sauber(text.replace(/\s{2,}/g, ' ').trimStart().slice(0, MAX));
    return /[^_\s.-]/.test(s) ? s : alt + (ersatz || '.g2p'); // nichts Lesbares übrig
  }
  /** Nur für die Anzeige: die wievielte offene Datei es ist. Beim Verarbeiten vergibt nummer() die echte. */
  function vorschauNr(f) {
    const l = Gruppen.folgeKurz().filter(x => !x.off && x.status !== 'done'), i = l.indexOf(f);
    return i < 0 ? 1 : i + 1 + (state.running ? state.run?.nr || 0 : 0);
  }

  /** Woran man Ergebnisse von GPU2Pass wiedererkennt: der feste Text hinter dem Namen, bis zum nächsten Platzhalter. */
  function kennung(muster) {
    const m = benutzt(muster, 'name') ? muster.split(/\{name\}/i).slice(1).join('') : muster;
    return ganz(muster) && !benutzt(muster, 'name') ? '' : m.replace(/\{[^}]*\}.*$/, '').toLowerCase();
  }

  // ───────── Vor dem Start einer Datei ─────────
  /** Datum der Aufnahme nur lesen, wenn das Muster es braucht. */
  async function hole(f) {
    if (f.aufnahme !== undefined || f.aufnahmeBusy) return;
    f.aufnahmeBusy = true;
    const rev = f.rev;
    let t = null;
    try { const r = await modul('liste', 'aufnahme', { pfad: f.path }); t = Date.parse(r.aufnahme) || r.datei || null; } catch (e) { log(f.info.name, String(e)); }
    f.aufnahmeBusy = false;
    if (f.rev === rev) f.aufnahme = t;
  }
  /** Alles bereitlegen, was der Name braucht. Nummern, die es im Zielordner schon gibt, werden übersprungen. */
  async function bereite(f, run) {
    const C = cfg(f), muster = C.out.suffix;
    if (benutzt(muster, 'aufnahme')) { while (f.aufnahmeBusy) await warte(30); await hole(f); }
    if (!benutzt(muster, 'nr')) return;
    for (let i = 0; i < 5000; i++) {
      f.nr = run.nr = (run.nr || 0) + 1;
      const job = buildJob(f), ziel = job.replace ? job.fallback_output : job.output;
      if (!['error', 'rename'].includes(C.out.on_exists) || run.outs.has(pathKey(ziel)) || !await invoke('file_exists', { path: ziel })) return;
    }
  }

  // ───────── Anzeige in den Einstellungen ─────────
  const box = $('#name-felder');
  box.innerHTML = FELDER.map(([de, en, text]) => `<button type="button" class="btn small" data-feld="${de}" data-en="${en}" title="${esc(text)}"><span translate="no"></span></button>`).join('');
  function maleFelder() { for (const b of box.children) b.firstElementChild.textContent = `{${Sprache.en ? b.dataset.en : b.dataset.feld}}`; }
  box.addEventListener('mousedown', ev => ev.preventDefault()); // Schreibmarke im Feld behalten
  box.addEventListener('click', ev => {
    const b = ev.target.closest('button'), n = $('#name-muster');
    if (!b) return;
    const [a, e] = document.activeElement === n ? [n.selectionStart, n.selectionEnd] : [n.value.length, n.value.length], text = b.textContent;
    n.value = n.value.slice(0, a) + text + n.value.slice(e);
    n.dispatchEvent(new Event('input', { bubbles: true }));
    n.focus();
    n.setSelectionRange(a + text.length, a + text.length);
  });
  window.addEventListener('sprache', maleFelder);
  maleFelder();

  /** Hinweise unter dem Beispiel: was am Muster nicht stimmt. */
  function warnung(C) {
    const muster = C.out.suffix, raus = [], fremd = [...muster.matchAll(/\{([^{}]*)\}/g)].map(m => m[0]).filter(m => !feld(m.slice(1, -1)));
    if (/[<>:"/\\|?*]/.test(muster)) raus.push('Zeichen wie : / ? * sind in Dateinamen nicht erlaubt und werden zu _.');
    if (fremd.length) raus.push(`Unbekannter Platzhalter: ${fremd.join(', ')}`);
    if (C.mode === 'join' || replaces(C)) return raus;
    const l = state.files.filter(f => !f.off && f.status !== 'done' && cfg(f) === C).slice(0, 300), namen = new Map();
    for (const f of l) { const j = zielVon(f, C); namen.set(j, (namen.get(j) || 0) + 1); }
    const gleich = [...namen.values()].reduce((a, n) => a + (n > 1 ? n : 0), 0);
    if (gleich) raus.push(`${gleich} Dateien bekämen denselben Namen. Ab der zweiten kommt „(2)“, „(3)“ … dahinter.`);
    if (l.some(f => zielVon(f, C) === pathKey(f.path))) raus.push('So hieße die neue Datei wie das Original. Bitte ergänze etwas oder wähle einen anderen Ordner.');
    return raus;
  }
  const zielVon = (f, C) => pathKey(`${zielOrdner(f, C)}\\${name(f, C)}.${extOf(C)}`);
  function male(C, f) {
    const l = warnung(C), n = $('#name-warnung');
    n.hidden = !l.length;
    const text = l.join('\n');
    if (n.dataset.t !== text) { n.dataset.t = text; n.textContent = text; }
    if (f && benutzt(C.out.suffix, 'aufnahme') && f.aufnahme === undefined && !f.aufnahmeBusy) hole(f).then(syncForm);
  }
  if (window.__mock) __mock.module.liste = { ...__mock.module.liste, aufnahme: () => ({ aufnahme: '2026-11-08T17:12:00Z', datei: 0 }) };
  return { name, kennung, benutzt, ganz, sauber, fuelle, bereite, warnung, male, FELDER };
})();
