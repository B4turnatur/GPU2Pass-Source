// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – the list in "Wunschgröße" (target size): several videos and whole folders, each with its own range and its own size if wanted. They run one after the other.
// Hier: Einträge, Zeichnen der Liste, Durchlauf. Bild, Maßband und Fassungen zum gewählten Eintrag: target-size.js, das sich über `verbinde()` einhängt.
'use strict';
const GroesseListe = (() => {
  const KEY = 'gpu2pass.groesse.liste.v1', SATZ = ['mb', 'codec', 'seite', 'fps', 'enc', 'ton'], W = GroesseRegler.W, MAX = 2000;
  const ruf = (b, a) => modul('groesse', b, a), auszug = o => clone(Object.fromEntries(SATZ.map(k => [k, o[k]])));
  let alle = [], aktiv = null, stapel = null, nr = 0, gemein = auszug(W), haken = {}, uhr = 0, liest = 0;

  // ───────── Einträge ─────────
  // { id, pfad, root, info, von, bis, stueck, bild, eigen: eigene Größe usw. oder null, stand: offen|wartet|laeuft|fertig|fehler, ergebnis, fehler, wahl: gewählte Fassung, rat: Vorhersage }
  const neu = (pfad, info, root = '', mehr = {}) => ({ id: `g${++nr}`, pfad, root, info, von: 0, bis: info.dauer, stueck: 0, t: 0, bild: { ...GroesseRegler.BILD }, eigen: null, stand: 'offen', ergebnis: null, fehler: '', wahl: null, rat: null, ...mehr });
  const finde = pfad => alle.find(e => pathKey(e.pfad) === pathKey(pfad)) || null;
  /** Was für diesen Eintrag eingestellt ist: beim offenen das, was gerade zu sehen ist, sonst seins oder das für alle. */
  const satz = e => ({ ...W, ...(e === aktiv ? auszug(W) : e.eigen || gemein) });
  /** Der Auftrag für Rust. `messen` = nur, was das Bild ändert: Name, Blenden oder Lautstärke brauchen keine neue Messung */
  function wunsch(e, messen = true) {
    const s = satz(e), i = e.info, R = GroesseRegler.fuer({ ...s, bild: e.bild });
    R.info = i;
    // Gilt „1440p“ oder „120 fps“ für alle, bleibt ein kleineres Video, wie es ist
    return { pfad: e.pfad, von: e.von > .05 ? e.von : 0, bis: e.bis < i.dauer - .05 ? e.bis : 0, mb: s.mb, format: s.codec, seite: s.seite > Math.min(i.breite, i.hoehe) ? 0 : s.seite, fps: s.fps > i.fps + .5 ? 0 : s.fps,
      video: R.video(messen), ton: R.ton(messen), ...!messen && { huelle: W.datei.huelle, name: e.bild.name.trim(), angaben: W.datei.angaben, tag: S.app.tag } };
  }
  const kenn = e => JSON.stringify(wunsch(e));
  /** Alles, was „Alle auf … bringen“ mitnimmt. Was dafür zu lang ist, bleibt liegen. */
  const offen = () => alle.filter(e => ['offen', 'fehler'].includes(e.stand) && e.rat?.art !== 'zu_lang');

  /** Gemerkt wird, was für alle gilt; hat der offene Eintrag eine eigene Größe, kommt es dorthin. */
  GroesseRegler.vorMerken = () => { if (aktiv?.eigen) aktiv.eigen = auszug(W); else gemein = auszug(W); return { ...W, ...clone(gemein) }; };
  function nimm(e) { if (aktiv === e) return; aktiv = e; Object.assign(W, clone(e?.eigen || gemein)); }
  function setzeEigen(an) { if (!aktiv || an === !!aktiv.eigen) return; aktiv.eigen = an ? auszug(W) : null; if (!an) Object.assign(W, clone(gemein)); }

  // ───────── Merken ─────────
  function sichere() {
    clearTimeout(uhr);
    uhr = setTimeout(() => store(KEY, S.app.restore ? alle.slice(0, MAX).map(({ pfad, root, info, von, bis, stueck, bild, eigen, stand, ergebnis, ersetzt }) => ({ pfad, root, info, von, bis, stueck, bild, eigen, ersetzt: ersetzt || undefined, ...(stand === 'fertig' && ergebnis && { ergebnis: { pfad: ergebnis.pfad, bytes: ergebnis.bytes } }) })) : []), 400);
  }
  /** Gespeichertes prüfen: Unbekanntes fällt weg, damit eine kaputte Zeile nichts anhält. */
  function lies(l) {
    const zahl = x => Number.isFinite(x) && x >= 0;
    return (Array.isArray(l) ? l : []).slice(0, MAX).filter(x => isObj(x) && typeof x.pfad === 'string' && isObj(x.info) && x.info.dauer > .2 && x.info.breite > 0 && x.info.hoehe > 0).map(x => {
      const g = GroesseRegler.saubere({ ...(isObj(x.eigen) ? x.eigen : {}), bild: x.bild }), gut = zahl(x.von) && zahl(x.bis) && x.bis <= x.info.dauer + .05 && x.bis - x.von >= .5;
      return neu(x.pfad, x.info, typeof x.root === 'string' ? x.root : '', { ...(gut && { von: x.von, bis: x.bis, stueck: zahl(x.stueck) ? x.stueck : null }), bild: g.bild, eigen: isObj(x.eigen) ? auszug(g) : null,
        ...(x.ersetzt === true && { ersetzt: true }), ...(typeof x.ergebnis?.pfad === 'string' && { stand: 'fertig', ergebnis: { pfad: x.ergebnis.pfad, bytes: +x.ergebnis.bytes || 0 } }) });
    });
  }

  // ───────── Dazulegen und herausnehmen ─────────
  /** Videos und Ordner einreihen; liefert die neuen Einträge. Schon Vorhandenes bleibt, wo es ist. */
  async function dazu(pfade, still = false) {
    liest++;
    male();
    const raus = [];
    let kaputt = 0, gab = 0;
    try {
      const l = (await invoke('expand_paths', { paths: pfade, recursive: S.app.recursive })).map(x => typeof x === 'string' ? { path: x, root: '' } : x), sehen = new Set(alle.map(e => pathKey(e.pfad)));
      const frisch = l.filter(x => { const k = pathKey(x.path); if (sehen.has(k)) { gab++; return false; } return GroesseLauf.geht(x.path) && sehen.add(k); });
      if (!l.length && !still) toast('Darin sind keine Videodateien.', true);
      if (frisch.length > 30) toast(`${frisch.length} Videos werden gelesen …`);
      for (let i = 0; i < frisch.length; i += 8) {
        const teil = frisch.slice(i, i + 8), infos = await Promise.all(teil.map(x => ruf('info', { pfad: x.path }).catch(() => null)));
        teil.forEach((x, k) => { if (!(infos[k]?.dauer > .2)) return kaputt++; const e = neu(x.path, infos[k], x.root); alle.push(e); raus.push(e); });
        if (frisch.length > 8) male();
      }
      if (kaputt) toast(kaputt === 1 ? 'Ein Video ließ sich nicht lesen.' : `${kaputt} Videos ließen sich nicht lesen.`, true);
      else if (!still && !frisch.length && gab && gab === l.length) toast(gab === 1 ? 'Das Video ist schon in der Liste.' : 'Die Videos sind schon alle in der Liste.');
    } catch (e) { toast(e, true); } finally { liest--; }
    sichere();
    vorhersage();
    male();
    return raus;
  }
  /** Aus der Liste nehmen, die Dateien bleiben. Was gerade läuft, bleibt auch in der Liste. */
  function weg(l) {
    const menge = new Set(l.filter(e => e.stand !== 'laeuft')), i = alle.indexOf(aktiv);
    if (!menge.size) return;
    const vorher = alle;
    alle = alle.filter(e => !menge.has(e));
    if (menge.has(aktiv)) haken.zeige(vorher.slice(i + 1).find(e => !menge.has(e)) || vorher.slice(0, i).findLast(e => !menge.has(e)) || null);
    sichere();
    male();
    toast(menge.size === 1 ? 'Aus der Liste genommen.' : `${menge.size} Videos aus der Liste genommen.`, false, { label: 'Rückgängig', fn: () => { const da = new Set(alle); alle = [...vorher.filter(e => da.has(e) || menge.has(e)), ...alle.filter(e => !vorher.includes(e))]; if (!aktiv) haken.zeige(vorher[Math.max(0, i)]); sichere(); male(); } });
  }
  const wieder = l => { for (const e of l) if (['fertig', 'fehler'].includes(e.stand) && !e.ersetzt) Object.assign(e, { stand: 'offen', ergebnis: null, fehler: '' }); if (l.includes(aktiv)) haken.zeige(aktiv); sichere(); vorhersage(); male(); };

  // ───────── Vorhersage je Video ─────────
  /** Geschätzt, ohne etwas zu rechnen: Passt es in die Größe, und wie sieht es dann ungefähr aus? */
  function vorhersage() {
    clearTimeout(vorhersage.uhr);
    const n = vorhersage.nr = (vorhersage.nr || 0) + 1;
    vorhersage.uhr = setTimeout(async () => {
      for (let i = 0; !state.tools && !state.toolsBad && i < 600; i++) await new Promise(r => setTimeout(r, 100)); // gleich nach dem Start wird ffmpeg noch gesucht
      for (const e of [...alle]) {
        if (n !== vorhersage.nr) return;
        if (e.stand === 'fertig' || e.stand === 'laeuft') continue;
        const w = wunsch(e), k = JSON.stringify(w);
        if (e.rat?.kenn === k) continue;
        try { e.rat = { ...await ruf('vorschau', w), kenn: k }; } catch (x) { e.rat = { fehler: String(x), kenn: k }; }
        maleBald();
      }
    }, 350);
  }

  // ───────── Durchlauf ─────────
  const ziel = e => W.datei.ort !== 'ordner' ? '' : W.datei.ordner.replace(/[\\/]+$/, '') + (e.root && pathKey(e.pfad).startsWith(pathKey(e.root)) ? dirname(e.pfad).slice(e.root.replace(/[\\/]+$/, '').length) : '');
  /** Nacheinander auf die Wunschgröße bringen. Danach liegen alle zusammen in der Zwischenablage. */
  async function laufe(l) {
    if (stapel || !l.length) return;
    const mehrere = l.length > 1, s = stapel = { n: l.length, nr: 0, jetzt: null, stop: false, gut: [], schlecht: 0, vorher: 0, nachher: 0 };
    for (const e of l) Object.assign(e, { stand: 'wartet', fehler: '', ergebnis: null });
    for (const e of l) {
      if (s.stop || !alle.includes(e)) continue;
      const plan = { ...wunsch(e, false), wahl: e.wahl?.kenn === kenn(e) ? { seite: e.wahl.seite, fps: e.wahl.fps, stufe: e.wahl.stufe } : null }, ausgabe = ziel(e);
      if (!plan.name) plan.name = `${stem(e.pfad)} ${haken.mbText(plan.mb)} MB`; // neben dem Original hieße sonst alles gleich
      e.stand = 'laeuft';
      s.nr++;
      s.jetzt = { e, marke: {}, anteil: state.running || extra.jetzt ? null : 0 };
      haken.gestartet(e);
      male();
      const r = await GroesseLauf.starte({ pfad: e.pfad, name: e.info.name, plan, ausgabe, kopieren: !mehrere && W.datei.kopieren, marke: s.jetzt.marke, still: mehrere });
      s.jetzt = null;
      if (r.pfad) {
        e.stand = 'fertig';
        e.ergebnis = await haken.ergebnis(e, r.pfad, plan);
        s.gut.push(r.pfad);
        s.vorher += e.info.groesse * (e.bis - e.von) / e.info.dauer;
        s.nachher += e.ergebnis.bytes;
      } else if (r.fehler) { e.stand = 'fehler'; e.fehler = firstLine(r.fehler); s.schlecht++; } else { e.stand = 'offen'; s.stop = true; }
      haken.fertig(e);
      sichere();
      male();
    }
    for (const e of l) if (e.stand === 'wartet') e.stand = 'offen';
    stapel = null;
    if (mehrere) await ende(s);
    haken.ende();
    vorhersage();
    male();
  }
  async function ende(s) {
    const n = s.gut.length;
    if (!n) return toast(s.stop ? 'Abgebrochen.' : 'Keins der Videos hat geklappt. Der Grund steht in der Liste.', !s.stop);
    let kopiert = false;
    if (W.datei.kopieren) try { await invoke('copy_files', { paths: s.gut }); kopiert = true; } catch (e) { log('Wunschgröße', String(e)); }
    const satz = [`${s.stop ? 'Abgebrochen, ' : ''}${n} ${n === 1 ? 'Video' : 'Videos'} fertig: ${fmtBytes(s.vorher)} → ${fmtBytes(s.nachher)}.`, s.schlecht && (s.schlecht === 1 ? 'Eins hat nicht geklappt, der Grund steht in der Liste.' : `${s.schlecht} haben nicht geklappt, der Grund steht in der Liste.`), kopiert && 'Alle liegen in der Zwischenablage.'].filter(Boolean).join(' ');
    toast(satz, s.schlecht > 0, { label: 'Zeigen', fn: () => invoke('reveal', { path: s.gut[0] }) });
    if (s.stop) return;
    if (S.app.sound) Meldungen.ton();
    Meldungen.windows('GPU2Pass ist fertig', satz);
  }
  /** Das laufende Video abbrechen, der Rest bleibt offen. */
  function halt() {
    if (!stapel) return;
    stapel.stop = true;
    const marke = stapel.jetzt?.marke, i = GroesseLauf.reihe.findIndex(a => a.marke === marke);
    if (marke && i >= 0) { const [a] = GroesseLauf.reihe.splice(i, 1); a.ende({}); } else if (marke && GroesseLauf.laeuft?.marke === marke) extraAbbrechen();
    male();
  }
  listen('job-progress', p => {
    const x = stapel?.jetzt;
    if (!x || !istExtra(p.id) || GroesseLauf.laeuft?.marke !== x.marke) return;
    const n = Math.max(x.anteil || 0, clamp(p.fraction, 0, 1));
    if (n === x.anteil) return;
    x.anteil = n;
    if (ansichtJetzt !== 'groesse') return;
    maleLauf();
    haken.weiter(x);
  });

  // ───────── Zeichnen ─────────
  const box = Object.assign(document.createElement('aside'), { className: 'pane gr-liste' });
  box.setAttribute('aria-label', 'Videos');
  box.innerHTML = `<div class="pane-head"><h2>Videos</h2>${Norm.knoepfe({ titelMehr: 'Sortieren, aufräumen' })}</div><div data-norm-suche></div><div data-norm-liste aria-label="Videos"></div><div class="queue-foot gl-fuss"></div>`;
  const lauf = box.querySelector('[data-norm-liste]'), fuss = box.querySelector('.gl-fuss');
  const RAT = { gut: ['Sieht gut aus', 'ok'], weicher: ['Etwas weicher', ''], matsch: ['Wird matschig', 'warnt'] };
  /** Ein Satz zum Stand eines Eintrags und seine Farbe. */
  function standText(e) {
    if (e.stand === 'laeuft') return [stapel?.jetzt?.anteil == null ? 'wartet auf die laufende Arbeit' : `${Math.round(stapel.jetzt.anteil * 100)} %`, 'run'];
    if (e.stand === 'wartet') return ['Wartet', ''];
    if (e.stand === 'fehler') return [e.fehler || 'Das hat nicht geklappt', 'err'];
    if (e.stand === 'fertig') { const v = e.info.groesse * (e.bis - e.von) / e.info.dauer, p = v > 0 ? Math.round((1 - e.ergebnis.bytes / v) * 100) : 0; return [`${e.ersetzt ? 'Ersetzt' : 'Fertig'} · ${fmtBytes(e.ergebnis.bytes)}${p > 0 ? ` · −${p} %` : ''}`, 'ok']; }
    if (!e.rat) return ['Bereit', ''];
    if (e.rat.fehler) return [firstLine(e.rat.fehler), 'err'];
    if (e.rat.art === 'zu_lang') return [`Zu lang für ${haken.mbText(satz(e).mb)} MB`, 'err'];
    return e.rat.art === 'rechnen' ? RAT[e.rat.guete] || ['Bereit', ''] : ['Passt schon', 'ok'];
  }
  function zeile(e) {
    const i = e.info, [text, art] = standText(e), stueck = e.bis - e.von < i.dauer - .06;
    return `<div class="q-bild" data-bild="${e.id}"${e.poster ? ` style="background-image:${esc(bildUrl(e.poster))}"` : ''}><span>${fmtTime(e.bis - e.von, 0)}</span></div><div><div class="q-name" translate="no" title="${esc(e.pfad)}">${esc(i.name)}</div><div class="q-meta">${Math.min(i.breite, i.hoehe)}p · ${fmtBytes(i.groesse)}${stueck ? ' · Stück' : ''}${e.eigen ? ` · ${haken.mbText(satz(e).mb)} MB` : ''}</div><div class="q-state ${art}" title="${esc(text)}">${esc(text)}</div></div>${e.stand === 'laeuft' ? '<div class="q-bar"><i></i></div>' : '<button type="button" class="q-x" tabindex="-1" title="Aus der Liste nehmen" aria-label="Aus der Liste nehmen">×</button>'}`;
  }
  function male() {
    if (!haken.mbText) return;
    L.male();
    const fertig = alle.filter(e => e.stand === 'fertig'), lang = alle.filter(e => e.rat?.art === 'zu_lang' && e.stand === 'offen').length;
    fuss.innerHTML = liest ? 'Videos werden gelesen …' : !alle.length ? '' : `<span>${alle.length} ${alle.length === 1 ? 'Video' : 'Videos'} · ${fmtBytes(alle.reduce((n, e) => n + e.info.groesse, 0))}</span>${fertig.length ? ` · <b>${fertig.length} fertig</b>` : ''}${lang ? ` · <span class="schlecht">${lang} zu lang</span>` : ''}${ersetzbar().length ? `<button type="button" class="btn small" data-gl="ersetzen" title="Alle fertigen Originale durch ihre Ergebnisse ersetzen. Vorher siehst du, welche.">${ersetzbar().length === 1 ? 'Original ersetzen …' : `${ersetzbar().length} Originale ersetzen …`}</button>` : ''}`;
    box.hidden = !alle.length && !liest;
    maleLauf();
  }
  function maleBald() { if (!maleBald.uhr) maleBald.uhr = setTimeout(() => { maleBald.uhr = 0; male(); haken.gezeichnet?.(); }, 80); }
  /** Nur Prozent und Balken des laufenden Videos. */
  function maleLauf() {
    const x = stapel?.jetzt, z = x && L.el(x.e.id), bar = z?.querySelector('.q-bar');
    if (!bar) return;
    z.querySelector('.q-state').textContent = standText(x.e)[0];
    bar.classList.toggle('open', x.anteil === null);
    bar.firstElementChild.style.width = `${(x.anteil || 0) * 100}%`;
  }
  // Vorschaubilder erst, wenn die Zeile zu sehen ist
  const auge = new IntersectionObserver(l => {
    for (const x of l) {
      const e = x.isIntersecting && alle.find(y => y.id === x.target.dataset.id);
      if (!e || e.poster !== undefined || !S.app.poster || !has('thumbs')) continue;
      e.poster = null;
      holeBilder({ path: e.pfad }, 1).then(r => { e.poster = r?.[0] || null; if (e.poster) maleBald(); }).catch(() => {});
    }
  }, { root: lauf, rootMargin: '60%' });

  // ───────── Bedienen ─────────
  async function dateien() { const p = await T.dialog.open({ multiple: true, title: 'Videos auswählen', filters: [{ name: 'Video', extensions: ['mkv', 'mp4', 'mov', 'webm', 'm4v', 'avi', 'flv', 'mts', 'm2ts', 'wmv', 'mpg', 'mpeg', 'ts'] }] }); if (p) await lege([].concat(p)); }
  async function ordner() { const p = await T.dialog.open({ directory: true, multiple: true }); if (p) await lege([].concat(p)); }
  /** Dazulegen und, wenn noch nichts offen ist, gleich das erste zeigen. */
  async function lege(pfade) { const l = await dazu(pfade); if (l.length && (!aktiv || aktiv.stand === 'fertig')) haken.zeige(l[0]); return l; }
  /** Fertige, deren Original noch da ist. „Passt schon“ hat kein eigenes Ergebnis. */
  const ersetzbar = (l = alle) => stapel ? [] : l.filter(e => e.stand === 'fertig' && !e.ersetzt && pathKey(e.ergebnis.pfad) !== pathKey(e.pfad));
  const ersetze = l => Ersetzen.auf(ersetzbar(l).map(e => ({ orig: e.pfad, neu: e.ergebnis.pfad, vorher: e.info.groesse })), { hinweis: 'Auf Wunschgröße gebrachte Videos sind fürs Verschicken gedacht und sehen oft schwächer aus als das Original.', fertig: () => { if (aktiv?.ersetzt) haken.zeige(aktiv); male(); } });
  const kopiere = l => invoke('copy_files', { paths: l.map(e => e.ergebnis.pfad) }).then(() => toast(l.length === 1 ? 'Liegt in der Zwischenablage. Mit Strg+V einfügen.' : 'Alle liegen in der Zwischenablage. Mit Strg+V einfügen.')).catch(e => toast(e, true));
  /** Ordner frisch einlesen: Neues dazu, Verschwundenes hinaus. '' = alle hineingezogenen. */
  async function aktualisiere(pfad = '') {
    const unter = (p, o) => pathKey(p).startsWith(`${pathKey(o)}\\`), wurzeln = pfad ? [pfad] : [...new Set(alle.map(e => e.root).filter(Boolean))], vorher = new Set(alle), weg_ = [];
    for (const e of alle) if (e.stand !== 'laeuft' && (!pfad || unter(e.pfad, pfad)) && !await invoke('file_exists', { path: e.pfad })) weg_.push(e);
    if (weg_.length) { alle = alle.filter(e => !weg_.includes(e)); if (weg_.includes(aktiv)) haken.zeige(alle[0] || null); }
    if (wurzeln.length) { const da = alle.length; await dazu(wurzeln, true); if (pfad) for (const e of alle.slice(da)) e.root = alle.find(x => vorher.has(x) && x.root && unter(pfad, x.root))?.root || e.root; }
    const neu_ = alle.filter(e => !vorher.has(e)).length;
    sichere(); male();
    toast(neu_ || weg_.length ? [neu_ && `${neu_} neu`, weg_.length && `${weg_.length} nicht mehr da`].filter(Boolean).join(' · ') : 'Alles auf dem neuesten Stand.');
  }
  // Was nur hier gilt. Alles andere (Dateien, Ordner, Auswahl, Tasten, Suche) kommt aus norm.js
  const A = {
    schluessel: 'groesse', alle: () => alle, id: e => e.id, pfad: e => e.pfad, root: e => e.root, groesse: e => e.info.groesse, dauer: e => e.info.dauer, zeile, dateien, ordner, weg, aktualisiere,
    stand: e => e.stand === 'laeuft' ? 'laeuft' : e.stand === 'fertig' ? 'fertig' : e.stand === 'fehler' ? 'fehler' : 'offen',
    info: e => ({ name: e.info.name, size: e.info.groesse, duration: e.info.dauer, width: e.info.breite, height: e.info.hoehe, fps: e.info.fps, codec: e.info.codec, rotation: 0, audio: [] }),
    aktiv: () => aktiv?.id, nimm: e => { if (e !== aktiv) haken.zeige(e); }, gezeichnet: el => auge.observe(el), gesperrt: l => l.some(e => e.stand === 'laeuft'),
    ergebnis: e => e.stand === 'fertig' && !e.ersetzt ? e.ergebnis.pfad : '',
    vergleiche: Object.assign(e => openCompare({ a: e.pfad, b: e.ergebnis.pfad, fpsA: e.info.fps || 30, sizeA: e.info.groesse, sizeB: e.ergebnis.bytes, title: e.info.name, t: (e.bis - e.von) * .3, ...(e.von ? { offset: e.von } : {}) }), { kann: e => e.stand === 'fertig' && !e.ersetzt && pathKey(e.ergebnis.pfad) !== pathKey(e.pfad) && e.von === 0 }),
    vorn: l => { const f = l.filter(e => e.stand === 'fertig'), nochmal = l.filter(e => ['fertig', 'fehler'].includes(e.stand) && !e.ersetzt), offen_ = l.filter(e => e.stand !== 'fertig'); return [
      { label: l.length === 1 ? 'Nur dieses auf Wunschgröße bringen' : `${offen_.length} auf Wunschgröße bringen`, off: !!stapel || (l.length > 1 && !offen_.length), fn: () => l.length === 1 ? haken.nur(l[0]) : laufe(offen_) },
      nochmal.length > 0 && { label: 'Noch einmal', off: !!stapel, fn: () => wieder(nochmal) }, f.length > 0 && { label: f.length === 1 ? 'Ergebnis kopieren' : 'Ergebnisse kopieren', fn: () => kopiere(f) },
      ersetzbar(l).length > 0 && { label: ersetzbar(l).length === 1 ? 'Original ersetzen …' : 'Originale ersetzen …', fn: () => ersetze(l) }]; },
    ordnerVorn: l => { const o = l.filter(e => e.stand !== 'fertig'); return [{ label: `Nur diesen Ordner verarbeiten${o.length ? ` (${o.length})` : ''}`, off: !!stapel || !o.length, fn: () => laufe(o) }, ersetzbar(l).length > 0 && { label: 'Originale ersetzen …', fn: () => ersetze(l) }]; },
    mehr: () => { const f = alle.filter(e => e.stand === 'fertig'); return [{ label: 'Fertige noch einmal', off: !f.some(e => !e.ersetzt) || !!stapel, fn: () => wieder(f) }, { label: 'Fertige kopieren (Strg+V zum Einfügen)', off: !f.length, fn: () => kopiere(f) }, { label: 'Originale durch die Ergebnisse ersetzen …', off: !ersetzbar().length, fn: () => ersetze(alle) }]; },
  };
  const L = Norm.liste(box, A);
  box.addEventListener('click', ev => { ev.stopPropagation(); if (ev.target.closest('[data-gl=ersetzen]')) ersetze(alle); }); // target-size.js hört auf den ganzen Bereich

  /** Nach Umbenennen oder Verschieben im Programm. */
  function umbenannt(um) { let n = 0; const wurzeln = alle.map(e => e.root).filter(Boolean); for (const e of alle) { const p = um(e.pfad); if (p !== e.pfad) { e.root = Norm.wurzelNach(e.pfad, p, e.root, wurzeln); e.pfad = p; e.info = { ...e.info, name: basename(p) }; n++; } if (e.ergebnis) e.ergebnis.pfad = um(e.ergebnis.pfad); } if (n) { sichere(); male(); } }

  /** Dateien liegen im Papierkorb: hier auch hinaus. Liefert, was sie beim Rückgängig zurückholt. */
  function entfernt(k) { const l = alle.filter(e => k.has(pathKey(e.pfad)) && e.stand !== 'laeuft'), vorher = alle; if (!l.length) return null; alle = alle.filter(e => !l.includes(e)); if (l.includes(aktiv)) haken.zeige(alle[0] || null); sichere(); male(); return () => { const da = new Set(alle); alle = [...vorher.filter(e => da.has(e) || l.includes(e)), ...alle.filter(e => !vorher.includes(e))]; sichere(); male(); }; }

  /** target-size.js hängt sich ein: zeige(e|null), gestartet(e), weiter(jetzt), fertig(e), ende(), ergebnis(e, pfad, plan), nur(e), mbText(mb), gezeichnet() */
  function verbinde(h) { haken = h; if (S.app.restore) alle = lies(load(KEY)); male(); if (alle.length) vorhersage(); }
  return { box, verbinde, dazu, lege, nimm, setzeEigen, wunsch, kenn, offen, laufe, halt, male, sichere, vorhersage, finde, dateien, ordner, umbenannt, liste: L, entfernt, satz, ersetzbar, ersetze,
    get alle() { return alle; }, get stapel() { return stapel; } };
})();
