// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – the area "Wunschgröße" (target size): set a size in MB, compare your own video in several versions, adjust everything, take the best one.
// Rechnen: src/target_size.rs (Befehle „proben“ und „nachmessen“, Auftrag „groesse“). Einstellungen: target-size.controls.js. Reihenfolge und Zwischenablage: target-size.run.js.
// Aufbau: Gerüst · Maßband · Datei · Proben · Bühne · Bewegter Vergleich · Player · Rechte Seite · Zeichnen · Los · Bedienen.
'use strict';
(() => {
  const L = GroesseListe, R = GroesseRegler, W = R.W, merke = R.merke, box = $('#ansicht-groesse'), ruf = (b, a) => modul('groesse', b, a);
  const { ZIELE, geht } = GroesseLauf, STUECKE = [15, 30, 60], BALKEN = 96, MESSEN_BIS = 25000; // so viele Bilder werden am Ende von selbst nachgemessen
  const rate = r => r >= 999500 ? `${de(r / 1e6, r >= 99.95e6 ? 0 : 1)} Mbit/s` : `${de(r / 1000, 0)} kbit/s`;
  const mbText = mb => de(mb, mb % 1 && mb < 100 ? 1 : 0), ruhig = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const besetzt = () => state.running || !!extra.jetzt;
  /** Worte zur gemessenen Güte; die schwächste Sekunde zählt so viel wie der Schnitt */
  const WORTE = [[93, 'Fast wie das Original'], [85, 'Sehr gut'], [75, 'Gut'], [62, 'Etwas weich'], [45, 'Weich'], [0, 'Matschig']];
  const wort = g => WORTE.find(([ab]) => (g.mittel + g.schwach) / 2 >= ab)[1];
  const REITER = [['fassung', 'Fassung'], ['encoder', 'Encoder'], ['bild', 'Bild'], ['ton', 'Ton'], ['datei', 'Ausgabe']];

  // stand: leer → offen → laeuft → fertig
  let j = null; // der gezeigte Eintrag der Liste (target-size.list.js): { pfad, info, von, bis, stueck, t, … }
  let plan = null, proben = null, frisch = false, wahl = null, stelle = 0; // plan = Vorhersage, proben = letzte Messung, frisch = sie gilt genau für das, was eingestellt ist
  let schau = 'film', teiler = 50, lauf = null, ergebnis = null, nr = 0, uhr1 = 0, uhr2 = 0, selbst = false;
  let tempo = 1, schleife = true, bewegt = false;

  // ───────── Gerüst ─────────
  const bild = (p, voll = false) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${p}" class="${voll ? '' : 'strich'}"/></svg>`;
  const knopf = (tu, titel, p, voll) => `<button type="button" class="icon" data-tu="${tu}" title="${titel}" aria-label="${titel.replace(/ \(.*/, '')}">${bild(p, voll)}</button>`;
  const SPIEL = 'M8 5l11 7-11 7z', HALT = 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z';
  box.innerHTML = `<div class="gr" data-stand="leer">
    <header class="gr-kopf"><h2>Wunschgröße</h2><span class="gr-name"><b id="gr-name" translate="no"></b><small id="gr-meta"></small></span>
      <div class="seg tight" id="gr-schau" role="group" aria-label="Ansicht"><button type="button" data-schau="film">Video</button><button type="button" data-schau="bild">Vergleich</button></div>
      <button type="button" class="btn small" data-tu="dazu">Videos dazulegen</button></header>
    <div class="gr-buehne" id="gr-buehne">
      <section class="gr-schau viewer" aria-label="Bild">
        <div class="gr-leer" id="gr-leer"><h1>Wie groß darf dein Video sein?</h1><p>Stell unten die Größe ein und zieh Videos oder ganze Ordner hierher. Du siehst vorher an Bildern aus deinem Video, wie gut es dabei aussieht.</p>
          <div class="gr-leer-knoepfe"><button type="button" class="btn primary" data-tu="dazu">Videos auswählen</button><button type="button" class="btn" data-tu="ordnerdazu">Ordner auswählen</button></div></div>
        <div class="gr-film" id="gr-film"><video id="gr-video" class="mit-laut" playsinline preload="auto"></video><img id="gr-ersatz" alt="" hidden><button type="button" class="tei-play" data-tu="play" title="Abspielen (Leertaste)" aria-label="Abspielen"></button></div>
        <div class="gr-vgl cmp-view" id="gr-vgl" hidden>
          <div class="cmp-layer a"><img id="gr-orig" alt="Original" draggable="false"><video id="gr-va" muted playsinline preload="auto"></video></div><div class="cmp-layer b"><img id="gr-neu" alt="Ergebnis" draggable="false"><video id="gr-vb" muted playsinline preload="auto"></video></div>
          <div class="cmp-div" id="gr-linie" role="slider" tabindex="0" aria-label="Trennlinie zwischen Original und Ergebnis" aria-valuemin="0" aria-valuemax="100"><i></i></div><span class="cmp-tag l">Original</span><span class="cmp-tag r" id="gr-tag"></span></div>
        <p class="gr-misst" id="gr-misst" role="status" hidden><i></i><span></span></p>
      </section>
      <div class="transport gr-spieler" id="gr-spieler">
        <div class="timecode"><span id="gr-tc"></span><i>/</i><span id="gr-tcd"></span></div>
        <div class="transport-mitte">${knopf('anfang', 'Zum Anfang (Pos1)', 'M6 5v14M19 6l-9 6 9 6z', true)}${knopf('zurueck1', 'Ein Bild zurück (←)', 'M15 6l-8 6 8 6z', true)}<button type="button" class="icon play" data-tu="play" id="gr-play" title="Abspielen / Pause (Leertaste)" aria-label="Abspielen / Pause"><svg viewBox="0 0 24 24"><path d="${SPIEL}"/></svg></button>${knopf('vor1', 'Ein Bild vor (→)', 'M9 6l8 6-8 6z', true)}${knopf('ende', 'Zum Ende (Ende)', 'M18 5v14M5 6l9 6-9 6z', true)}</div>
        <div class="transport-rechts"><button type="button" class="btn ghost small" id="gr-lupe" data-tu="lupe" title="Lupe: Mausrad zoomt, Ziehen verschiebt das Bild (Z)" aria-pressed="false">1:1</button>
          <button type="button" class="btn ghost small" id="gr-tempo" data-tu="tempo" title="Abspieltempo (, und .)">1×</button>
          ${knopf('schleife', 'Wiederholen (L)', 'M17 3l3 3-3 3M4 11V9a3 3 0 013-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 01-3 3H4')}${knopf('foto', 'Dieses Bild als Bilddatei speichern', 'M4 8h3l2-2.500h6L17 8h3v11H4zM12 10.500a3 3 0 100 6 3 3 0 000-6z')}
          <button type="button" class="icon stumm" title="Ton an/aus (M)" aria-label="Ton an/aus" aria-pressed="false">${bild('M4 9v6h4l5 4V5L8 9z')}</button><input type="range" class="laut" min="0" max="100" aria-label="Lautstärke">
          ${knopf('voll', 'Vollbild (F oder Doppelklick)', 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5')}</div>
      </div>
    </div>
    <div class="gr-band"><div id="gr-streifen"></div>
      <div class="tei-zeile"><div class="seg tight" id="gr-stueck" role="group" aria-label="Bereich">${[0, ...STUECKE].map(s => `<button type="button" data-s="${s}">${s ? `Letzte ${s} s` : 'Ganz'}</button>`).join('')}</div><output id="gr-zeit"></output><span class="spacer"></span></div></div>
    <aside class="gr-wahl" id="gr-wahl" aria-label="Einstellungen"><div class="gr-reiter" id="gr-reiter" role="tablist">${REITER.map(([k, t]) => `<button type="button" role="tab" data-reiter="${k}">${t}</button>`).join('')}</div><div class="gr-seite" id="gr-seite"></div></aside>
    <section class="gr-mass" aria-label="Größe">
      <div class="gr-zahl"><label><input type="text" id="gr-mb" inputmode="decimal" autocomplete="off" aria-label="Größe in MB"><span>MB</span></label><small id="gr-statt"></small><div class="seg tight" id="gr-fuer" role="group" aria-label="Größe und Format gelten für" hidden><button type="button" data-fuer="alle">Alle</button><button type="button" data-fuer="eins" title="Größe, Format und Encoder nur für dieses Video ändern">Nur dieses</button></div></div>
      <div class="gr-lineal" id="gr-lineal" role="slider" tabindex="0" aria-label="Größe" aria-valuemin="1"><div class="gr-ziele" id="gr-ziele"></div><div class="gr-balken">${'<i></i>'.repeat(BALKEN)}</div><i class="gr-nadel"></i><span class="gr-orig" id="gr-marke"></span></div>
      <div class="gr-los"><b id="gr-prozent" hidden></b><button type="button" class="btn primary" id="gr-los" data-tu="los"></button><small id="gr-los-text"></small><button type="button" class="btn ghost small" id="gr-nur" data-tu="nurdieses" hidden>Nur dieses Video</button></div>
    </section></div>`;
  box.firstElementChild.prepend(L.box);
  const gr = box.firstElementChild, film = $('#gr-video'), va = $('#gr-va'), vb = $('#gr-vb'), vgl = $('#gr-vgl'), lineal = $('#gr-lineal'), balken = [...box.querySelectorAll('.gr-balken i')];
  const band = Streifen($('#gr-streifen'), { halt: () => film.pause(), springe: x => { zeigSchau('film'); springe(x); }, aendern(von, bis, was) {
    Object.assign(j, { von, bis, stueck: null });
    zeigSchau('film');
    springe(was === 'bis' ? Math.max(von, bis - .05) : von);
    geaendert();
  } });

  // ───────── Maßband ─────────
  /** Größe des gewählten Stücks im Original, in MB */
  const vorher = () => j ? j.info.groesse / 1e6 * (j.bis - j.von) / j.info.dauer : 0;
  const achse = () => j ? Math.max(30, j.info.groesse / 1e6) : 1000;
  const ort = mb => clamp(Math.log(Math.max(mb, 1)) / Math.log(achse()), 0, 1);
  const runde = mb => { const s = mb < 10 ? .5 : mb < 100 ? 1 : mb < 1000 ? 5 : 50; return Math.max(1, Math.round(mb / s) * s); };
  /** kbit/s fürs Bild, die bei dieser Größe übrig bleiben */
  const platz = mb => Math.max(20, mb * 7840 / proben.laenge - proben.ton_k);
  /** Güte einer Fassung bei anderer Größe, hochgerechnet aus der Messung. Mehr als der Deckel bringt nichts mehr. */
  function bei(v, mb) {
    const [hoch, oben] = proben.abstand, deckel = v.deckel_k || Infinity, k = Math.min(platz(mb), deckel) / Math.min(v.bild_k, deckel);
    const um = q => clamp(oben - (oben - q) * k ** -hoch, 0, 100);
    return { mittel: um(v.mittel), schwach: um(v.schwach) };
  }
  /** Höhe der Balken: wie gut dieses Video bei dieser Größe aussieht. Ohne Messung ein ruhiger Anstieg. */
  function hoehe(mb) {
    if (!j) return .12 + .88 * (1 - Math.exp(-3.4 * ort(mb)));
    if (!proben?.varianten.length) return .24 + .3 * ort(mb);
    if (mb > vorher() * 1.02) return .1;
    return .1 + .9 * clamp((Math.max(...proben.varianten.map(v => bei(v, mb).mittel)) - 25) / 75, 0, 1) ** 1.5;
  }
  function maleMass() {
    const x = ort(W.mb), max = achse(), v = vorher(), stand = gr.dataset.stand, bis = stand === 'laeuft' ? x * (lauf.anteil || 0) : x;
    lineal.style.setProperty('--x', x);
    balken.forEach((b, i) => { const o = (i + .5) / BALKEN; b.style.setProperty('--h', hoehe(max ** o).toFixed(3)); b.className = o <= bis ? 'an' : o <= x ? 'dran' : ''; });
    lineal.setAttribute('aria-valuemax', Math.round(max)); lineal.setAttribute('aria-valuenow', W.mb); lineal.setAttribute('aria-valuetext', `${mbText(W.mb)} MB`);
    const feld = $('#gr-mb');
    if (document.activeElement !== feld) feld.value = mbText(W.mb);
    feld.disabled = stand === 'laeuft';
    $('#gr-statt').textContent = stand === 'fertig' ? `Fertig sind es ${fmtBytes(ergebnis.bytes)}` : j ? `statt ${fmtBytes(v * 1e6)}` : 'höchstens';
    const marke = $('#gr-marke');
    marke.hidden = !j;
    // Unter dem Maßband ist nur für eins von beiden Platz
    const wa = box.querySelector('.gr-ziele .unten');
    if (wa) marke.hidden ||= Math.abs(ort(v) - ort(wa.dataset.mb)) < .24;
    if (j) { marke.style.left = `${ort(v) * 100}%`; marke.textContent = j.bis - j.von < j.info.dauer - .06 ? 'dieses Stück im Original' : 'Original'; marke.dataset.rand = ort(v) > .85 ? 'r' : ort(v) < .1 ? 'l' : ''; }
    for (const b of box.querySelectorAll('.gr-ziele button')) { const an = +b.dataset.mb === W.mb; b.classList.toggle('on', an); b.setAttribute('aria-pressed', an); }
  }
  function maleZiele() {
    const max = achse();
    $('#gr-ziele').innerHTML = ZIELE.filter(z => z.mb <= max).map(z => `<button type="button" data-mb="${z.mb}" class="${z.id === 'wa' ? 'unten' : ''}" data-rand="${ort(z.mb) > .84 ? 'r' : ''}" style="left:${ort(z.mb) * 100}%" title="${z.name}: ${z.titel}"><b>${z.name}</b><span>${z.mb} MB</span></button>`).join('');
  }
  function stelleMb(mb) {
    mb = clamp(mb, .5, 100000);
    if (mb === W.mb || gr.dataset.stand === 'laeuft') return;
    W.mb = mb;
    merke();
    geaendert();
  }
  /** Ziehen mit der Maus: `fn(ev)` bei jeder Bewegung, bis losgelassen wird. */
  function ziehe(n, ev, fn, ende = () => {}) {
    n.setPointerCapture(ev.pointerId);
    const aus = () => { n.removeEventListener('pointermove', fn); n.removeEventListener('pointerup', aus); n.removeEventListener('pointercancel', aus); ende(); };
    n.addEventListener('pointermove', fn); n.addEventListener('pointerup', aus); n.addEventListener('pointercancel', aus);
  }
  lineal.addEventListener('pointerdown', ev => {
    if (ev.button || ev.target.closest('button') || gr.dataset.stand === 'laeuft') return;
    const r = lineal.getBoundingClientRect(), zieh = e => {
      const x = clamp((e.clientX - r.left) / r.width, 0, 1), nah = ZIELE.find(z => z.mb <= achse() && Math.abs(ort(z.mb) - x) * r.width < 7);
      stelleMb(nah ? nah.mb : runde(achse() ** x));
    };
    lineal.classList.add('zieht');
    zieh(ev);
    ziehe(lineal, ev, zieh, () => lineal.classList.remove('zieht'));
  });
  lineal.addEventListener('keydown', ev => {
    if (ev.target !== lineal) return;
    const um = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[ev.key], sprung = { PageUp: 1, PageDown: -1 }[ev.key], l = ZIELE.map(z => z.mb).sort((a, b) => a - b);
    const neu = um ? runde(W.mb + um * (W.mb + um * .1 < 10 ? .5 : W.mb < 100 ? 1 : W.mb < 1000 ? 5 : 50)) : sprung > 0 ? l.find(x => x > W.mb) : sprung < 0 ? l.findLast(x => x < W.mb) : ev.key === 'Home' ? 1 : ev.key === 'End' ? runde(achse()) : 0;
    if (!um && !sprung && !/^(Home|End)$/.test(ev.key)) return;
    ev.preventDefault(); ev.stopPropagation();
    if (neu) stelleMb(neu);
  });

  // ───────── Datei ─────────
  /** Von außen (Menüs, Mediathek): Video in die Liste legen und zeigen. War es schon fertig, geht es von vorn los. */
  async function oeffne(pfad, { von, bis, mb } = {}) {
    if (!pfad) return;
    if (!geht(pfad)) return toast('Dafür braucht es ein Video und eine NVIDIA-Karte mit H.264.', true);
    if (ansichtJetzt !== 'groesse') zeigeAnsicht('groesse');
    const e = L.finde(pfad) || (await L.dazu([pfad]))[0];
    if (!e) return;
    if (e.stand === 'fertig' || e.stand === 'fehler') Object.assign(e, { stand: 'offen', ergebnis: null, fehler: '' });
    if (von > 0 || bis > 0) { e.von = clamp(+von || 0, 0, e.info.dauer - .5); e.bis = clamp(+bis || e.info.dauer, e.von + .5, e.info.dauer); e.stueck = null; }
    zeige(e);
    if (mb) stelleMb(mb);
  }
  /** Eintrag der Liste auf die Bühne holen, null = Bühne leeren. */
  async function zeige(e) {
    if (!e) { L.nimm(null); schliesse(); return L.male(); }
    const n = ++nr, info = e.info;
    clearTimeout(uhr1); clearTimeout(uhr2);
    bewege(false);
    if (miss.an) ruf('proben_ab').catch(() => {});
    j = e;
    L.nimm(e);
    lauf = L.stapel?.jetzt?.e === e ? L.stapel.jetzt : null;
    R.neu(info, e.bild);
    if (!R.kann(W.codec) && state.tools) W.codec = 'h264';
    plan = proben = wahl = null; frisch = false; stelle = 0; selbst = false; lupeAuf(1);
    ergebnis = e.stand === 'fertig' ? e.ergebnis : null;
    gr.dataset.stand = lauf ? 'laeuft' : ergebnis ? 'fertig' : 'offen';
    ladeFilm(ergebnis ? ergebnis.pfad : e.pfad);
    $('#gr-name').textContent = $('#gr-name').title = info.name;
    $('#gr-meta').textContent = [`${info.breite}×${info.hoehe}`, `${de(info.fps, info.fps % 1 ? 2 : 0)} fps`, info.codec.toUpperCase(), info.hdr && 'HDR', fmtTime(info.dauer, 0), fmtBytes(info.groesse), info.bitrate > 0 && rate(info.bitrate)].filter(Boolean).join(' · ');
    band.bilder(e.streifen || []);
    maleZiele();
    maleReiter(true);
    zeigSchau('film');
    springe(e.von);
    L.male();
    if (ergebnis || lauf) male(); else geaendert();
    if (ergebnis && !ergebnis.text) L.stapel || vervollstaendige(e);
    if (!e.streifen) { const l = await ruf('bilder', { pfad: e.pfad, n: 14 }).catch(() => []); e.streifen = l; if (n !== nr) return; band.bilder(l); }
    if (film.hidden) ersatz();
  }
  function ladeFilm(pfad) { film.hidden = false; $('#gr-ersatz').hidden = true; film.src = fileUrl(pfad); film.playbackRate = film.defaultPlaybackRate = tempo; }
  function schliesse() { nr++; clearTimeout(uhr1); clearTimeout(uhr2); ruf('proben_ab').catch(() => {}); bewege(false); film.pause(); for (const x of [film, va, vb]) { x.removeAttribute('src'); x.load(); } j = plan = proben = ergebnis = null; gr.dataset.stand = 'leer'; maleZiele(); male(); }
  const waehle = () => L.dateien();

  // ───────── Proben ─────────
  const wunsch = (messen = true) => L.wunsch(j, messen), kenn = () => L.kenn(j);
  /** Etwas ist anders eingestellt: sofort neu zeichnen, die Vorhersage gleich holen, neu messen erst, wenn die Hand ruht. */
  function geaendert() {
    if (j?.ersetzt) { L.sichere(); L.vorhersage(); return male(); } // sein Original gibt es nicht mehr, noch einmal rechnen machte es nur schlechter
    if (j && gr.dataset.stand === 'fertig') { gr.dataset.stand = 'offen'; ergebnis = null; Object.assign(j, { stand: 'offen', ergebnis: null }); ladeFilm(j.pfad); springe(j.von); }
    L.sichere(); L.vorhersage();
    if (j && frisch && proben?.kenn === kenn()) return male();
    frisch = false;
    male();
    clearTimeout(uhr1); clearTimeout(uhr2);
    if (!j) return;
    const n = nr;
    uhr1 = setTimeout(async () => {
      let r;
      try { r = await ruf('vorschau', wunsch()); } catch (e) { r = { fehler: String(e) }; }
      if (n !== nr || !j || frisch) return;
      plan = r;
      if (r.art !== 'rechnen') { proben = null; ruf('proben_ab').catch(() => {}); if (schau === 'bild') zeigSchau('film'); }
      male();
    }, plan ? 90 : 0);
    uhr2 = setTimeout(miss, proben ? 650 : 250);
  }
  async function miss() {
    if (!j || ansichtJetzt !== 'groesse' || lauf || frisch) return;
    if (besetzt()) return male();
    const n = nr, w = wunsch(), k = JSON.stringify(w);
    if (miss.an === k) return; // läuft schon
    const gleich = () => n === nr && j && kenn() === k;
    miss.an = k;
    male();
    const e = j;
    let r = null;
    try { r = await ruf('proben', w); } catch (e) { if (gleich() && !/bgebrochen/.test(e)) { plan = { ...plan, ohne: true }; log(j.info.name, `Wunschgröße: ${e}`); } }
    if (miss.an === k) miss.an = '';
    if (!gleich() || lauf) return;
    if (!r?.varianten.length) { if (r) plan = r; frisch = !!r; proben = null; return male(); }
    const zuerst = !proben, alt = wahl !== null && proben?.varianten[wahl], lief = bewegt;
    plan = proben = { ...r, mb: w.mb, kenn: k }; frisch = true;
    // Eine selbst gewählte Fassung bleibt gewählt, solange es sie noch gibt
    const wieder = alt ? r.varianten.findIndex(v => v.seite === alt.seite && v.fps === alt.fps) : -1;
    wahl = wieder >= 0 && selbst ? wieder : r.beste;
    if (wieder < 0) selbst = false;
    merkeWahl(e);
    stelle = clamp(stelle, 0, r.stellen.length - 1);
    male();
    if (lief) bewege(true);
    if (zuerst && film.paused && !ergebnis) { zeigSchau('bild'); fahrAuf(); }
  }
  /** Die gewählte Fassung gehört zum Video: So nimmt sie auch „Alle auf … bringen“, ohne noch einmal zu messen. */
  function merkeWahl(e = j) { const v = aktuell(); if (v && frisch) e.wahl = { kenn: L.kenn(e), seite: v.seite, fps: v.fps, stufe: v.stufe }; }
  listen('queue-done', () => setTimeout(() => { if (j && !frisch && !lauf && gr.dataset.stand !== 'fertig') miss(); }, 400));

  // ───────── Bühne ─────────
  function ersatz() { const b = band.bildBei(j?.t || 0); $('#gr-ersatz').hidden = !b; if (b) $('#gr-ersatz').src = b; }
  /** Zeit im Original zu einer Zeit im fertigen Video und zurück */
  const imOriginal = t => j.von + t * R.bild.speed, imErgebnis = t => clamp((t - j.von) / R.bild.speed, 0, film.duration || 0);
  /** `s` = Zeit im Original */
  function springe(s) {
    if (!j) return;
    j.t = clamp(s, 0, j.info.dauer);
    if (film.hidden) ersatz(); else film.currentTime = ergebnis ? imErgebnis(j.t) : Math.min(j.t, j.info.dauer - .05);
    maleZeit();
  }
  film.addEventListener('error', () => { if (!j || !film.getAttribute('src')) return; film.hidden = true; ersatz(); male(); });
  const laeuftMit = () => {
    if (film.paused || !j) return;
    j.t = ergebnis ? imOriginal(film.currentTime) : film.currentTime;
    if (!ergebnis && !film.seeking && (film.currentTime >= j.bis - .02 || film.currentTime < j.von - .3)) { if (schleife || film.currentTime < j.von) film.currentTime = j.von; else film.pause(); }
    maleZeit();
    requestAnimationFrame(laeuftMit);
  };
  film.addEventListener('ended', () => { if (!j || !schleife) return; film.currentTime = ergebnis ? 0 : j.von; film.play().catch(() => {}); });
  film.addEventListener('seeked', () => { if (j && film.paused) maleZeit(); });
  for (const e of ['play', 'pause']) film.addEventListener(e, () => { malePlay(); if (e === 'play') laeuftMit(); });
  function play() {
    if (!j) return;
    if (schau === 'bild' && kannBewegen()) return bewege(!bewegt);
    if (schau === 'bild') zeigSchau('film');
    if (film.hidden) return toast('Dieses Format kann das Fenster nicht abspielen.');
    if (!film.paused) return film.pause();
    const [a, b] = ergebnis ? [0, film.duration || 1] : [j.von, j.bis];
    if (film.currentTime >= b - .1 || film.currentTime < a - .1) film.currentTime = a;
    film.play().catch(() => {});
  }
  function malePlay() {
    const an = bewegt || !film.paused, b = box.querySelector('.tei-play');
    b.classList.toggle('an', an); b.setAttribute('aria-label', an ? 'Pause' : 'Abspielen');
    $('#gr-play path').setAttribute('d', an ? HALT : SPIEL);
  }
  function zeigSchau(s) {
    if (s === 'bild' && (!proben || ergebnis)) return;
    if (s === 'bild') film.pause(); else bewege(false);
    schau = s;
    maleSchau();
  }
  const aktuell = () => proben?.varianten[wahl ?? proben.beste];
  const setzBild = (n, src) => { if (n.getAttribute('src') !== src) n.src = src; };
  function maleSchau() {
    const an = schau === 'bild' && !!proben && !ergebnis, v = aktuell();
    vgl.hidden = !an; $('#gr-film').hidden = an || !j; $('#gr-leer').hidden = !!j;
    box.querySelector('.tei-play').hidden = film.hidden;
    $('#gr-lupe').disabled = !an;
    for (const b of box.querySelectorAll('#gr-schau button')) { const on = b.dataset.schau === (an ? 'bild' : 'film'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.disabled = b.dataset.schau === 'bild' && (!proben || !!ergebnis); }
    if (an) {
      setzBild($('#gr-orig'), fileUrl(v.originale[stelle])); setzBild($('#gr-neu'), fileUrl(v.bilder[stelle]));
      $('#gr-tag').textContent = `${mbText(proben.mb)} MB · ${v.seite}p · ${Math.round(v.fps)}`;
    }
    if (j) band.punkte(proben && !ergebnis ? proben.stellen : [], an ? stelle : -1, n => { zeigSchau('bild'); zurStelle(n); });
    maleZeit(); malePlay();
  }
  function zurStelle(n) { stelle = (n + proben.stellen.length) % proben.stellen.length; const lief = bewegt; bewege(false); male(); if (lief) bewege(true); }
  function teile(x) { teiler = clamp(x, 0, 100); vgl.style.setProperty('--split', `${teiler}%`); $('#gr-linie').setAttribute('aria-valuenow', Math.round(teiler)); }
  /** Beim ersten Mal fährt die Linie von rechts in die Mitte: So sieht man, dass zwei Bilder da sind. */
  function fahrAuf() {
    if (ruhig()) return teile(50);
    const t0 = performance.now(), n = fahrAuf.nr = (fahrAuf.nr || 0) + 1;
    (function weiter(t) { if (n !== fahrAuf.nr) return; const k = clamp((t - t0) / 900, 0, 1); teile(100 - 50 * (1 - (1 - k) ** 4)); if (k < 1) requestAnimationFrame(weiter); })(t0);
  }
  // Lupe: x, y = Punkt der Bühne (0 bis 1), der beim Vergrößern stehen bleibt
  const lupe = { z: 1, x: .5, y: .5 };
  function lupeAuf(z, ev) {
    z = clamp(z, 1, 12);
    if (z < 1.04) z = 1;
    if (ev && z > 1) { // die Stelle unter der Maus bleibt unter der Maus
      const r = vgl.getBoundingClientRect(), s = [(ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height];
      ['x', 'y'].forEach((k, i) => { const p = lupe[k] + (s[i] - lupe[k]) / lupe.z; lupe[k] = clamp((s[i] - p * z) / (1 - z), 0, 1); });
    }
    lupe.z = z;
    maleLupe();
  }
  function maleLupe() {
    vgl.style.setProperty('--lupe', lupe.z); vgl.style.setProperty('--ox', `${lupe.x * 100}%`); vgl.style.setProperty('--oy', `${lupe.y * 100}%`);
    vgl.classList.toggle('nah', lupe.z > 1);
    const b = $('#gr-lupe');
    b.setAttribute('aria-pressed', lupe.z > 1); b.classList.toggle('an', lupe.z > 1);
    b.textContent = lupe.z > 1 ? `${de(lupe.z, lupe.z % 1 ? 1 : 0)}×` : 'Lupe';
  }
  /** Ein Bildpunkt des Ergebnisses in voller Größe wäre ein Bildpunkt auf dem Schirm */
  const vollGross = () => { const v = $('#gr-orig'), r = vgl.getBoundingClientRect(); return Math.max(2, v.naturalWidth / Math.max(1, Math.min(r.width, r.height * v.naturalWidth / v.naturalHeight)) / (window.devicePixelRatio || 1)); };
  {
    const linie = $('#gr-linie');
    vgl.addEventListener('pointerdown', ev => {
      if (ev.button) return;
      fahrAuf.nr = (fahrAuf.nr || 0) + 1;
      const r = vgl.getBoundingClientRect(), griff = ev.clientX - r.left - teiler / 100 * r.width;
      if (lupe.z > 1 && Math.abs(griff) > 22) { // vergrößert: neben der Linie wird das Bild verschoben, die Linie bleibt stehen
        const x0 = ev.clientX, y0 = ev.clientY, von = { ...lupe };
        vgl.classList.add('schiebt');
        return ziehe(vgl, ev, e => { lupe.x = clamp(von.x - (e.clientX - x0) / r.width / (lupe.z - 1), 0, 1); lupe.y = clamp(von.y - (e.clientY - y0) / r.height / (lupe.z - 1), 0, 1); maleLupe(); }, () => vgl.classList.remove('schiebt'));
      }
      const zieh = e => teile((e.clientX - r.left - (lupe.z > 1 ? griff : 0)) / r.width * 100);
      zieh(ev);
      ziehe(vgl, ev, zieh);
    });
    vgl.addEventListener('wheel', ev => { ev.preventDefault(); lupeAuf(lupe.z * (ev.deltaY < 0 ? 1.25 : .8), ev); }, { passive: false });
    linie.addEventListener('keydown', ev => { const um = { ArrowLeft: -2, ArrowRight: 2, Home: -100, End: 100 }[ev.key]; if (um) { ev.preventDefault(); ev.stopPropagation(); fahrAuf.nr = (fahrAuf.nr || 0) + 1; teile(teiler + um); } });
  }

  // ───────── Bewegter Vergleich ─────────
  // Links läuft das Original an derselben Stelle mit, rechts die Probe. Beide sind nur eine Sekunde lang und laufen im Kreis.
  const kannBewegen = () => !!proben?.orte && !!aktuell()?.film && !ergebnis && !R.veraendert;
  const bereit = v => new Promise((ok, bad) => {
    if (v.error) return bad();
    if (v.readyState >= 2 && !v.seeking) return ok();
    const uhr = setTimeout(() => ende(bad), 5000), geht = () => { if (v.readyState >= 2 && !v.seeking) ende(ok); }, schief = () => ende(bad);
    const ende = fn => { clearTimeout(uhr); for (const e of ['seeked', 'loadeddata', 'canplay']) v.removeEventListener(e, geht); v.removeEventListener('error', schief); fn(); };
    for (const e of ['seeked', 'loadeddata', 'canplay']) v.addEventListener(e, geht);
    v.addEventListener('error', schief);
  });
  async function bewege(an) {
    const n = bewege.nr = (bewege.nr || 0) + 1;
    if (!an) { if (!bewegt) return; bewegt = false; va.pause(); vb.pause(); vgl.classList.remove('playing'); return malePlay(); }
    if (!kannBewegen()) return;
    const [ab, lang, im] = proben.orte[Math.min(stelle, proben.orte.length - 1)];
    bewegt = true;
    malePlay();
    setzBild(va, fileUrl(j.pfad)); setzBild(vb, fileUrl(aktuell().film));
    let erste = true;
    /** Eine Runde: beide an den Anfang der Stelle, erst loslaufen, wenn beide bereit sind. Sonst hinkt eins die ganze Runde hinterher. */
    (async function runde() {
      va.pause(); vb.pause();
      va.currentTime = ab; vb.currentTime = im;
      va.playbackRate = vb.playbackRate = tempo;
      try { await Promise.all([bereit(va), bereit(vb)]); } catch { if (n === bewege.nr) { bewege(false); toast('Dieses Format kann das Fenster nicht abspielen. Die Standbilder stimmen trotzdem.'); } return; }
      if (n !== bewege.nr) return;
      if (erste) { erste = false; vgl.classList.add('playing'); }
      await Promise.all([va.play(), vb.play()]).catch(() => {});
      (function takt() {
        if (n !== bewege.nr || !bewegt) return;
        const t = vb.currentTime - im;
        if (vb.ended || va.ended || t >= lang - .03) { if (schleife) return void runde(); return bewege(false); }
        const versatz = t - (va.currentTime - ab); // kleine Unterschiede über das Tempo ausgleichen, ein Sprung würde ruckeln
        va.playbackRate = tempo * (1 + clamp(versatz * 3, -.4, .4));
        j.t = ab + clamp(t, 0, lang);
        maleZeit();
        requestAnimationFrame(takt);
      })();
    })();
  }

  // ───────── Player ─────────
  const fps = () => ergebnis?.fps || j?.info.fps || 30;
  function maleZeit() {
    if (!j) return;
    const t = schau === 'bild' && !ergebnis && proben && !bewegt ? proben.stellen[stelle] : j.t;
    band.zeiger(t);
    $('#gr-tc').textContent = fmtTime(ergebnis ? film.currentTime || 0 : t);
    $('#gr-tcd').textContent = fmtTime(ergebnis ? film.duration || 0 : j.info.dauer);
  }
  /** `n` Bilder weiter; im Vergleich zur nächsten Stelle */
  function bildWeiter(n) {
    if (schau === 'bild' && proben && !ergebnis) return zurStelle(stelle + Math.sign(n));
    film.pause();
    if (ergebnis) { film.currentTime = clamp(film.currentTime + n / fps(), 0, film.duration || 0); j.t = imOriginal(film.currentTime); maleZeit(); } else springe(j.t + n / fps());
  }
  function rand(ende) { if (schau === 'bild' && proben && !ergebnis) return zurStelle(ende ? proben.stellen.length - 1 : 0); film.pause(); springe(ende ? j.bis - .05 : j.von); }
  function setzeTempo(x) { tempo = x; for (const v of [film, va, vb]) v.playbackRate = v.defaultPlaybackRate = x; $('#gr-tempo').textContent = `${String(x).replace('.', ',')}×`; }
  const schneller = d => { const T = Abspiel.TEMPI; setzeTempo(T[clamp(T.indexOf(tempo) + d, 0, T.length - 1)]); };
  const maleSchleife = () => box.querySelector('[data-tu=schleife]').setAttribute('aria-pressed', schleife);
  function foto() { if (j) snapshot(ergebnis ? { path: ergebnis.pfad, t: film.currentTime, fps: fps() } : { path: j.pfad, t: j.t, fps: fps() }); }
  const buehne = $('#gr-buehne'), istVoll = () => document.fullscreenElement === buehne;
  async function voll() { if (document.fullscreenElement) return document.exitFullscreen(); if (j) try { await buehne.requestFullscreen(); } catch { toast('Vollbild ging gerade nicht. Bitte noch einmal versuchen.'); } }
  { // im Vollbild verschwindet die Leiste beim Abspielen nach kurzer Zeit
    let uhr = 0;
    const wach = () => { clearTimeout(uhr); buehne.classList.remove('ruhig'); if (istVoll()) uhr = setTimeout(() => { if (istVoll() && (bewegt || !film.paused) && !buehne.querySelector('input:active')) buehne.classList.add('ruhig'); }, 2500); };
    buehne.addEventListener('pointermove', wach); document.addEventListener('fullscreenchange', wach); film.addEventListener('play', wach);
    box.querySelector('.gr-schau').addEventListener('dblclick', ev => { if (j && !ev.target.closest('.gr-leer, .cmp-div')) voll(); });
  }

  // ───────── Rechte Seite ─────────
  const SEITEN = [2160, 1440, 1080, 900, 720, 540, 480, 360], RATEN = [240, 144, 120, 90, 60, 50, 30, 25, 24, 15];
  const bilderText = v => `${v.seite}p · ${Math.round(v.fps)} Bilder/s`;
  function festHtml() {
    const kurz = Math.min(j.info.breite, j.info.hoehe), voll = Math.round(j.info.fps * 100) / 100, seiten = [kurz, ...SEITEN.filter(s => s < kurz)], raten = [voll, ...RATEN.filter(r => r < voll - .5)];
    const fest = wunsch(), o = (v, an, t) => `<option value="${v}"${v === an ? ' selected' : ''}>${t}</option>`;
    return `<div class="gr-fest"><label><span>Auflösung</span><select data-fest="seite" aria-label="Auflösung">${o(0, fest.seite, 'Automatik')}${seiten.map(s => o(s, fest.seite, s === kurz ? `${s}p (Original)` : `${s}p`)).join('')}</select></label>
      <label><span>Bilder/s</span><select data-fest="fps" aria-label="Bilder je Sekunde">${o(0, fest.fps, 'Automatik')}${raten.map(f => o(f, fest.fps, f === voll ? `${de(f, f % 1 ? 2 : 0)} (Original)` : f)).join('')}</select></label></div>`;
  }
  function fassungenHtml() {
    const l = proben.varianten, sel = wahl ?? proben.beste, hoechste = Math.max(...l.map(v => bei(v, W.mb).mittel));
    return `<div class="gr-fassungen${frisch ? '' : ' alt'}" role="radiogroup" aria-label="Fassung">${l.map((v, i) => {
      const g = bei(v, W.mb), an = i === sel;
      return `<button type="button" role="radio" data-v="${i}" aria-checked="${an}" tabindex="${an ? 0 : -1}" class="${an ? 'on' : ''}"><i class="gr-aus" style="background-image:url(&quot;${esc(fileUrl(v.bilder[stelle]).replace(/"/g, '%22'))}&quot;)"></i>
        <span><b>${bilderText(v)}</b><small>${wort(g)}${i === proben.beste && l.length > 1 && v.fps > 45 && hoechste > g.mittel + 2 ? ', dafür flüssig' : ''}${i === proben.beste && l.length > 1 ? '<em>Empfohlen</em>' : ''}</small></span><output title="Gemessen am Original, 100 ist nicht zu unterscheiden. Schwächste Stelle: ${Math.round(g.schwach)}">${Math.round(g.mittel)}</output></button>`;
    }).join('')}</div>`;
  }
  /** Die nackten Zahlen zur gewählten Fassung */
  function zahlenHtml() {
    const v = aktuell(), g = bei(v, W.mb), k = Math.min(platz(W.mb), v.deckel_k || Infinity), gesamt = (k + proben.ton_k) * 125 * proben.laenge;
    const l = [['Bitrate Bild', rate(k * 1000)], ['Bitrate Ton', proben.ton_k ? `${proben.ton_k} kbit/s` : 'kein Ton'], ['Bits je Bildpunkt', de(k * 1000 / (v.breite * v.hoehe * v.fps), 3)], ['Qualitätsstufe', frisch ? `etwa CQ ${Math.round(v.stufe)}` : '…'],
      ['VMAF im Schnitt', de(g.mittel)], ['Schwächste Sekunde', de(g.schwach)], ['Bildgröße', `${v.breite}×${v.hoehe}`], ['Dateigröße', `etwa ${fmtBytes(gesamt)}`]];
    return `<details class="gr-zahlen"${W.zahlen ? ' open' : ''}><summary>Alle Zahlen</summary><dl>${l.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl></details>`;
  }
  const warteHtml = satz => `<div class="gr-fassungen wartet" aria-hidden="true">${'<div><i class="gr-aus"></i><span><b></b><small></small></span></div>'.repeat(3)}</div><p class="hint">${satz}</p>`;
  const ratHtml = (kurz, satz, knopf = '', art = '') => `<div class="gr-rat" data-art="${art}"><b>${kurz}</b><p>${satz}</p>${knopf}</div>`;
  const kuerzer = s => `<button type="button" class="btn small" data-kurz="${s}">Letzte ${s} s nehmen</button>`;
  function rat() {
    if (!plan || !j) return '';
    const v = aktuell();
    if (plan.art === 'zu_lang') return ratHtml(`Zu lang für ${mbText(W.mb)} MB`, 'Nimm ein kürzeres Stück oder schieb die Größe nach rechts.', plan.besser ? kuerzer(plan.besser) : '', 'matsch');
    if (plan.art === 'original' || plan.art === 'umpacken') return ratHtml('Passt schon', `Das Video ist mit ${fmtBytes(plan.bytes)} kleiner als deine Größe. Das Bild bleibt, wie es ist.`);
    if (!v) return '';
    const g = bei(v, W.mb), knapp = (g.mittel + g.schwach) / 2 < 62, reicht = v.deckel_k && platz(W.mb) > v.deckel_k * 1.15;
    if (knapp) return ratHtml('Das wird eng', plan.besser ? 'Für so viele Minuten ist die Größe knapp. Ein kürzeres Stück sieht viel besser aus.' : 'Schieb die Größe weiter nach rechts oder nimm ein kürzeres Stück.', plan.besser ? kuerzer(plan.besser) : '', 'matsch');
    if (reicht) return ratHtml(`Etwa ${mbText(Math.ceil((v.deckel_k + proben.ton_k) * proben.laenge / 7840))} MB reichen`, 'Mehr macht das Bild hier nicht mehr besser. Die Datei wird dann von selbst kleiner.');
    return '';
  }
  function fertigHtml() {
    const spart = Math.round((1 - ergebnis.bytes / (vorher() * 1e6)) * 100), m = ergebnis.messung;
    const gemessen = m ? `<p class="gr-gemessen"><b>${de(m.mittel)}</b><span>${wort(m)}. Schwächste Sekunde ${de(m.schwach)}, jedes Bild geprüft.</span></p>` : ergebnis.misst ? '<p>Wird nachgemessen …</p>' : ergebnis.messbar ? '<button type="button" class="btn small" data-tu="messen">Bild nachmessen</button>' : '';
    return `<div class="gr-fertig"><h3>Fertig</h3><p class="gr-klein"><b>${fmtBytes(ergebnis.bytes)}</b>${spart > 0 ? `<span>${spart} % kleiner</span>` : ''}</p><p>${ergebnis.text || ''}</p>${gemessen}<p>${ergebnis.kopiert ? 'Liegt in der Zwischenablage. Mit Strg+V einfügen.' : 'Gespeichert.'}</p>
      ${ergebnis.messbar ? '<button type="button" class="btn" data-tu="gross" title="Original und Ergebnis nebeneinander abspielen, mit allen Werkzeugen">Im großen Vergleich ansehen</button>' : ''}<button type="button" class="btn" data-tu="ziehen" title="Maustaste gedrückt halten und zum Beispiel nach Discord ziehen">Herausziehen</button><button type="button" class="btn" data-tu="zeigen">Im Ordner zeigen</button>${L.ersetzbar([j]).length ? '<button type="button" class="btn" data-tu="ersetzen" title="Das Ergebnis bekommt Namen und Platz des Originals">Original ersetzen …</button>' : ''}<button type="button" class="btn" data-tu="kopieren">In die Zwischenablage</button><button type="button" class="btn ghost" data-tu="zurueck">Zurück zur Auswahl</button></div>`;
  }
  function maleReiter(neu = false) {
    const n = $('#gr-seite'), fertig = gr.dataset.stand === 'fertig';
    $('#gr-reiter').hidden = fertig;
    for (const b of box.querySelectorAll('#gr-reiter button')) { const an = b.dataset.reiter === W.reiter; b.setAttribute('aria-selected', an); b.tabIndex = an ? 0 : -1; b.classList.toggle('eigen', R.eigen(b.dataset.reiter)); }
    const seite = fertig ? 'fertig' : W.reiter;
    if (neu || n.dataset.seite !== seite) { n.dataset.seite = seite; n.dataset.html = ''; n.innerHTML = seite === 'fertig' || seite === 'fassung' ? '' : `${R.html(seite)}<button type="button" class="btn ghost small gr-zurueck" data-tu="vorgabe">Alles auf Automatik</button>`; n.scrollTop = 0; }
    if (seite === 'fertig' || seite === 'fassung') return seite;
    R.setze(n);
    n.querySelector('.gr-zurueck').hidden = !R.eigen(seite);
  }
  function maleRechts() {
    const n = $('#gr-seite'), stand = gr.dataset.stand;
    if (!j) return;
    $('#gr-wahl').inert = stand === 'laeuft';
    const seite = maleReiter();
    if (!seite) return;
    const fokus = n.contains(document.activeElement) && document.activeElement.dataset;
    if (fokus?.fest && document.activeElement.matches(':open')) return; // eine offene Auswahl nicht wegzeichnen
    let html;
    if (seite === 'fertig') html = fertigHtml();
    else {
      html = plan?.fehler ? ratHtml('Das geht so nicht', plan.fehler, '', 'matsch') : proben ? fassungenHtml() + rat() + zahlenHtml() : plan && plan.art !== 'rechnen' ? rat()
        : plan && (plan.ohne || frisch) ? ratHtml(bilderText(plan), 'Vergleichsbilder gehen bei diesem Video nicht. Die beste Fassung wird beim Rechnen gesucht.')
        : warteHtml(besetzt() && !lauf ? 'Die Vergleichsbilder kommen, sobald die laufende Arbeit fertig ist. Starten kannst du schon.' : lauf ? '' : 'Dein Video wird gerade in mehreren Fassungen ausprobiert.');
      html = festHtml() + html;
    }
    if (n.dataset.html === html) return;
    n.dataset.html = html; n.innerHTML = html;
    if (fokus) n.querySelector(fokus.v !== undefined ? '[role=radio][aria-checked=true]' : fokus.fest ? `[data-fest=${fokus.fest}]` : fokus.tu ? `[data-tu=${fokus.tu}]` : 'button, select')?.focus();
  }

  // ───────── Alles zeichnen ─────────
  function male() {
    const stand = gr.dataset.stand, l = j?.info.dauer || 0;
    if (j) {
      band.zeige({ dauer: l, von: j.von, bis: j.bis });
      for (const b of box.querySelectorAll('#gr-stueck button')) { const s = +b.dataset.s, an = j.stueck === s; b.hidden = s >= l - .5; b.classList.toggle('on', an); b.setAttribute('aria-pressed', an); }
      $('#gr-zeit').textContent = j.bis - j.von > l - .06 ? '' : `${fmtTime(j.von, 1)} – ${fmtTime(j.bis, 1)} · ${de(j.bis - j.von)} s`;
    }
    box.querySelector('.gr-band').classList.toggle('fest', stand === 'laeuft' || stand === 'fertig');
    $('#gr-streifen').inert = $('#gr-stueck').inert = stand === 'laeuft' || stand === 'fertig';
    maleMass(); maleRechts(); maleSchau();
    const misst = $('#gr-misst'), an = !!miss.an && !!j && !lauf && !ergebnis;
    misst.hidden = !an;
    if (an) misst.lastElementChild.textContent = 'Wird ausprobiert …';
    const los = $('#gr-los'), satz = $('#gr-los-text'), da = plan && (plan.art === 'original' || plan.art === 'umpacken'), kopiert = W.datei.kopieren, st = L.stapel, offen = L.offen(), mehrere = st ? st.n > 1 : offen.length > 1, wo = kopiert ? 'landet in der Zwischenablage' : W.datei.ort === 'ordner' ? 'wird gespeichert' : 'landet neben dem Original';
    const rechnet = stand === 'laeuft' && lauf.anteil !== null, prozent = $('#gr-prozent');
    prozent.hidden = !rechnet; los.hidden = rechnet; // Pause und Abbrechen stehen dann unten in der Leiste
    if (rechnet) prozent.textContent = `${Math.round(lauf.anteil * 100)} %`;
    los.classList.toggle('stop', !!st);
    los.textContent = !j ? 'Videos auswählen' : st ? 'Abbrechen' : mehrere ? offen.some(e => e.eigen) ? `Alle ${offen.length} kleiner machen` : `Alle ${offen.length} auf ${mbText(W.mb)} MB` : stand === 'fertig' ? offen.length ? 'Nächstes Video' : 'Weitere Videos' : da ? 'Kopieren' : `Auf ${mbText(W.mb)} MB bringen`;
    los.disabled = !!j && !st && !mehrere && stand === 'offen' && (!!plan?.fehler || plan?.art === 'zu_lang');
    satz.textContent = !j ? '' : st ? `${st.n > 1 ? `${st.nr} von ${st.n} · ` : ''}${st.stop ? 'wird angehalten' : rechnet ? lauf.anteil > .985 ? 'Feinschliff an der Größe' : 'wird gerade gerechnet' : lauf ? 'wartet, bis die laufende Arbeit fertig ist' : 'wird gerade gerechnet'}` : stand === 'fertig' && !mehrere ? '' : mehrere ? kopiert ? 'landen zusammen in der Zwischenablage' : W.datei.ort === 'ordner' ? 'werden gespeichert' : 'landen neben den Originalen' : wo;
    $('#gr-nur').hidden = !j || !!st || !mehrere || stand !== 'offen' || !!plan?.fehler || plan?.art === 'zu_lang';
    const fuer = $('#gr-fuer');
    fuer.hidden = L.alle.length < 2 || !j;
    for (const b of fuer.children) { const an = (b.dataset.fuer === 'eins') === !!j?.eigen; b.classList.toggle('on', an); b.setAttribute('aria-pressed', an); b.disabled = stand === 'laeuft'; }
    gr.classList.toggle('mit-liste', L.alle.length > 0);
  }
  // ───────── Los ─────────
  async function los(nur = null) {
    if (!j) return waehle();
    if (L.stapel) return L.halt();
    const offen = L.offen(), l = nur ? [nur] : offen.length > 1 ? offen : ergebnis ? [] : [j];
    if (!l.length) return offen.length ? zeige(offen[0]) : waehle();
    if (W.datei.ort === 'ordner' && !W.datei.ordner && !await ordner()) return;
    if (nur && nur.stand === 'fertig') Object.assign(nur, { stand: 'offen', ergebnis: null });
    film.pause(); bewege(false);
    clearTimeout(uhr2);
    if (miss.an) ruf('proben_ab').catch(() => {});
    L.laufe(l);
  }
  /** Angaben zum fertigen Video, wie sie rechts stehen. */
  async function ergebnisVon(e, pfad, planR) {
    const info = await ruf('info', { pfad }).catch(() => null), R2 = GroesseRegler.fuer({ ...L.satz(e), bild: e.bild });
    R2.info = e.info;
    return { pfad, bytes: info?.groesse || 0, fps: info?.fps, kopiert: L.stapel?.n === 1 && W.datei.kopieren, messbar: !!info && pathKey(pfad) !== pathKey(e.pfad) && !R2.veraendert, plan: planR,
      text: info ? `${Math.min(info.breite, info.hoehe)}p · ${Math.round(info.fps)} Bilder/s · ${{ h264: 'H.264', av1: 'AV1', hevc: 'HEVC' }[info.codec] || info.codec.toUpperCase()}` : '' };
  }
  /** Gemerkte Ergebnisse vom letzten Mal kennen nur Pfad und Größe. Ist die Datei weg, steht das Video wieder offen da. */
  async function vervollstaendige(e) {
    const da = await invoke('file_exists', { path: e.ergebnis.pfad }).catch(() => true);
    if (!da) { Object.assign(e, { stand: 'offen', ergebnis: null }); L.male(); if (j === e) zeige(e); return; }
    e.ergebnis = await ergebnisVon(e, e.ergebnis.pfad, { ...L.wunsch(e, false), wahl: null });
    if (j === e) { ergebnis = e.ergebnis; male(); }
  }
  L.verbinde({
    zeige, mbText, nur: e => los(e), ergebnis: ergebnisVon,
    gestartet(e) { if (j !== e) return male(); film.pause(); bewege(false); lauf = L.stapel.jetzt; ergebnis = null; gr.dataset.stand = 'laeuft'; zeigSchau(proben ? 'bild' : 'film'); male(); },
    weiter(x) { if (lauf === x || !x.gesehen) { x.gesehen = true; male(); } }, // einmal auch bei einem anderen Video: Der Hinweis rechts ändert sich
    gezeichnet() { if (ansichtJetzt === 'groesse' && !L.stapel) male(); }, // „Alle 12 auf 10 MB“ zählt nur, was auch passt
    fertig(e) {
      if (j !== e) return male();
      lauf = null;
      if (!e.ergebnis) { gr.dataset.stand = 'offen'; male(); if (!frisch && !L.stapel) miss(); return; }
      ergebnis = e.ergebnis;
      gr.dataset.stand = 'fertig';
      schau = 'film';
      ladeFilm(ergebnis.pfad);
      j.t = j.von;
      male();
      if (L.stapel?.n > 1) return;
      if (ansichtJetzt === 'groesse') film.play().catch(() => {});
      if (ergebnis.messbar && state.tools?.vmaf_cuda !== false && (e.bis - e.von) * (ergebnis.fps || 60) <= MESSEN_BIS) messen();
    },
    ende() { male(); if (j && !ergebnis && !frisch) miss(); },
  });
  /** Das fertige Video Bild für Bild mit dem Original vergleichen. */
  async function messen() {
    const e = ergebnis;
    if (!e?.messbar || e.misst || e.messung) return;
    e.misst = true; male();
    try { e.messung = await ruf('nachmessen', { ...e.plan, ergebnis: e.pfad }); } catch (x) { e.messbar = false; if (!/bgebrochen/.test(x)) log(j?.info.name || '', `Nachmessen: ${x}`); }
    e.misst = false;
    if (ergebnis === e) male();
  }
  function gross() {
    const e = ergebnis, von = j.von, s = R.bild.speed, sek = e.messung?.sekunden || [];
    film.pause();
    openCompare({ a: j.pfad, b: e.pfad, fpsA: j.info.fps || 30, map: t => von + t * s, speed: s, sizeA: 0, sizeB: e.bytes, title: `${j.info.name} · ${Sprache.t(fmtBytes(e.bytes))}`, t: film.currentTime || 0, tagA: 'Original', tagB: fmtBytes(e.bytes),
      sekunden: true, scenes: sek.length ? sek.map((vmaf, k) => ({ start_s: k * e.messung.dauer, dauer_s: e.messung.dauer, vmaf })) : null });
  }
  async function ordner() { const p = await T.dialog.open({ directory: true, defaultPath: W.datei.ordner || (j ? dirname(j.pfad) : undefined), title: 'Ordner auswählen' }); if (!p) return false; W.datei.ordner = p; merke(); male(); return true; }
  // ───────── Bedienen ─────────
  function nimmStueck(s) { const l = j.info.dauer; j.stueck = s && s < l - .5 ? s : 0; j.von = j.stueck ? l - s : 0; j.bis = l; zeigSchau('film'); springe(j.von); geaendert(); }
  function nimm(i) { wahl = i; selbst = i !== proben.beste; merkeWahl(); const lief = bewegt; male(); if (schau !== 'bild') zeigSchau('bild'); if (lief) bewege(true); }
  function grenze(ende) { if (!j || ergebnis || lauf) return; const t = j.t; if (ende) j.bis = clamp(t, j.von + .5, j.info.dauer); else j.von = clamp(t, 0, j.bis - .5); j.stueck = null; geaendert(); }
  const TU = { dazu: waehle, ordnerdazu: () => L.ordner(), nurdieses: () => los(j), ersetzen: () => L.ersetze([j]), play, los: () => los(), messen, gross, foto, voll, lupe: () => lupeAuf(lupe.z > 1 ? 1 : vollGross()), zeigen: () => invoke('reveal', { path: ergebnis.pfad }), zurueck: () => geaendert(),
    anfang: () => rand(false), ende: () => rand(true), zurueck1: () => bildWeiter(-1), vor1: () => bildWeiter(1), schleife: () => { schleife = !schleife; maleSchleife(); },
    vorgabe: () => { R.zurueck(W.reiter); maleReiter(true); geaendert(); }, ordner,
    tempo: b => { const r = b.getBoundingClientRect(); menu(r.left, r.bottom + 4, Abspiel.TEMPI.map(x => ({ label: `${String(x).replace('.', ',')}×${x === tempo ? ' ✓' : ''}`, fn: () => setzeTempo(x) })), !byMouse); },
    ziehen: () => toast('Zum Herausziehen die Maustaste gedrückt halten. Mit der Tastatur geht Kopieren (Strg+C).'),
    kopieren: () => invoke('copy_files', { paths: [ergebnis.pfad] }).then(() => toast('Liegt in der Zwischenablage. Mit Strg+V einfügen.')).catch(e => toast(e, true)) };
  box.addEventListener('click', ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    const x = b.dataset;
    if (x.fuer) { L.setzeEigen(x.fuer === 'eins'); maleZiele(); maleReiter(true); L.male(); return geaendert(); }
    if (x.mb) stelleMb(+x.mb);
    else if (x.s) nimmStueck(+x.s);
    else if (x.kurz) nimmStueck(+x.kurz);
    else if (x.schau) zeigSchau(x.schau);
    else if (x.reiter) { W.reiter = x.reiter; merke(); male(); }
    else if (b.closest('[data-seg-w]')) { if (W.codec !== x.v) { W.codec = x.v; merke(); selbst = false; geaendert(); } }
    else if (x.v) nimm(+x.v);
    else TU[x.tu]?.(b);
  });
  box.addEventListener('input', ev => { if (R.gewechselt(ev)) geaendert(); });
  box.addEventListener('change', ev => {
    const f = ev.target.closest('[data-fest]');
    if (f) { W[f.dataset.fest] = +f.value; merke(); selbst = false; wahl = null; geaendert(); } else if (R.gewechselt(ev)) geaendert();
  });
  box.addEventListener('toggle', ev => { if (ev.target.matches?.('.gr-zahlen')) W.zahlen = ev.target.open; }, true);
  box.addEventListener('keydown', ev => { // Pfeile in Listen und Reitern, wie bei anderen Auswahlen dieser Art
    const r = ev.target.closest('[role=radio], [role=tab]'), um = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[ev.key];
    if (!r || !um) return;
    ev.preventDefault(); ev.stopPropagation();
    if (r.dataset.reiter) { const l = REITER.map(x => x[0]); W.reiter = l[(l.indexOf(r.dataset.reiter) + um + l.length) % l.length]; merke(); male(); return box.querySelector('[role=tab][aria-selected=true]').focus(); }
    nimm((+r.dataset.v + um + proben.varianten.length) % proben.varianten.length);
    box.querySelector('[role=radio][aria-checked=true]')?.focus();
  });
  $('#gr-mb').addEventListener('input', ev => { const v = parseFloat(ev.target.value.replace(/\s/g, '').replace(',', '.')); if (v >= .5) stelleMb(v); });
  $('#gr-mb').addEventListener('focus', ev => ev.target.select());
  $('#gr-mb').addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Enter' || ev.key === 'Escape') { ev.preventDefault(); ev.target.blur(); } });
  $('#gr-mb').addEventListener('blur', maleMass);
  { // Ergebnis mit der Maus herausziehen
    let zug = null;
    box.addEventListener('pointerdown', ev => { if (ev.button === 0 && ev.target.closest('[data-tu=ziehen]')) zug = [ev.clientX, ev.clientY]; });
    window.addEventListener('pointermove', ev => { if (!zug || Math.hypot(ev.clientX - zug[0], ev.clientY - zug[1]) < 6) return; zug = null; if (ev.buttons & 1 && ergebnis) invoke('drag_files', { paths: [ergebnis.pfad] }).then(ok => { if (ok) toast('Datei abgelegt.'); }).catch(e => toast(e, true)); });
    window.addEventListener('pointerup', () => { zug = null; });
  }
  function taste(ev) {
    if (ev.ctrlKey && !ev.altKey && ev.key.toLowerCase() === 'o') { ev.shiftKey ? L.ordner() : L.dateien(); return true; }
    if (ev.ctrlKey || ev.altKey || ev.metaKey || !j) return false;
    const n = ev.target.closest?.('button, input, select, summary, [role=slider]'), k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    if (n?.matches('input:not([type=range], [type=checkbox])')) return false;
    if (k === ' ') { if (n?.matches('button:not(.tei-play, .tei-griff, #gr-play), summary, select, [type=checkbox]')) return false; play(); return true; }
    if (/^Arrow(Left|Right)$/.test(k) && !n?.matches('input, select')) { const d = k === 'ArrowRight' ? 1 : -1; bildWeiter(ev.shiftKey && schau === 'film' ? d * fps() : d); return true; }
    const fn = { v: () => zeigSchau(schau === 'bild' ? 'film' : 'bild'), z: () => { if (schau === 'bild') TU.lupe(); }, x: () => { if (schau === 'bild') teile(teiler > 50 ? 0 : 100); }, l: TU.schleife, m: Abspiel.stumm, f: voll, F11: voll, '+': () => Abspiel.lauter(5), '-': () => Abspiel.lauter(-5),
      ',': () => schneller(-1), '.': () => schneller(1), i: () => grenze(false), o: () => grenze(true), Home: () => rand(false), End: () => rand(true) }[k];
    if (fn && !(n?.matches('input[type=range], select') && /^(Home|End)$/.test(k))) { fn(); return true; }
    if (/^[1-9]$/.test(k) && proben?.varianten[k - 1] && !lauf && !ergebnis) { nimm(k - 1); return true; }
    if (k === 'Enter' && !n) { if (!$('#gr-los').disabled && !$('#gr-los').hidden) los(); return true; }
    return false;
  }
  neueAnsicht({ id: 'groesse', name: 'Wunschgröße', taste,
    zeigen() { if (!j && L.alle.length) zeige(L.alle.find(e => e.stand !== 'fertig') || L.alle[0]); if (gr.dataset.stand === 'leer') maleZiele(); male(); if (j && !frisch && !lauf && !ergebnis) miss(); },
    verlassen() { film.pause(); bewege(false); if (miss.an) ruf('proben_ab').catch(() => {}); if (istVoll()) document.exitFullscreen(); },
    ablegen: pfade => L.lege(pfade),
    tasten: [['Leertaste', 'Abspielen / Pause, auch im Vergleich'], ['V', 'Video oder Vergleich'], ['← →', 'ein Bild zurück / vor, im Vergleich andere Stelle'], ['Umschalt + ← →', 'eine Sekunde'], ['I / O', 'Bereich beginnt / endet hier'], ['X', 'im Vergleich: ganz Original oder ganz Ergebnis'], ['Z / Mausrad', 'Lupe'], ['1 / 2 / 3', 'Fassung wählen'], [', / .', 'langsamer / schneller'], ['L', 'wiederholen'], ['M, + / -', 'Ton an/aus, lauter / leiser'], ['F', 'Vollbild'], ['Eingabe', 'auf diese Größe bringen']] });
  Palette.quelle(() => {
    const f = cur(), p = f && (f.status === 'done' && !f.result?.discarded && f.result?.outputs?.[0] || f.path), e = (text, auch, fn) => ({ gruppe: 'Wunschgröße', text, auch, fn });
    return [geht(p) && e('Gewähltes Video auf Wunschgröße bringen …', 'MB Dateigröße Discord 10 MB klein passend', () => oeffne(p)), e('Videos für Wunschgröße auswählen …', 'MB Dateigröße Discord 10 MB klein passend mehrere', () => { zeigeAnsicht('groesse'); waehle(); }), e('Ordner für Wunschgröße auswählen …', 'MB Dateigröße Discord mehrere alle Videos', () => { zeigeAnsicht('groesse'); L.ordner(); })].filter(Boolean);
  });
  setzeTempo(1); maleSchleife(); maleLupe();
  $('#mode-groesse').onclick = () => { const f = cur(); if (f) oeffne(f.path); else zeigeAnsicht('groesse'); };
})();
