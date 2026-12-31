// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – the videos of a watched folder as pictures: what is done, what is still open, watch, compare, encode, replace originals.
// Gelesen und eingeordnet wird in watch.check.js, ersetzt in ersetzen.js. Der Bereich selbst steht in watch.js.
'use strict';
const Ordnervideos = (() => {
  const MEHR = 240;
  /** Ein Bild je Video: Das Ergebnis neben seinem Original zählt nicht extra, es steht beim Original dabei. */
  function eintraege(r) {
    const dabei = new Set(r.original.map(x => pathKey(x.pfad)));
    return ['original', 'offen', 'fertig', 'fehler'].flatMap(art => r[art].filter(x => art !== 'fertig' || !dabei.has(pathKey(x.p))).map(x => ({ ...x, art, k: pathKey(x.p) })));
  }
  /** Was unter dem Bild steht: [Text, Farbe, Anteil]. `f` = dieselbe Datei in der Warteschlange. */
  function lage(x, f = null) {
    if (f?.status === 'running') { const n = clamp(f.prog?.fraction ?? 0, 0, 1); return [`${Math.round(n * 100)} %`, 'run', n]; }
    if (f && !f.off && ['ready', 'queued'].includes(f.status)) return [f.status === 'queued' ? 'Wartet' : 'In der Liste', ''];
    if (!x.g && !x.fehler) return ['wird gelesen …', ''];
    if (x.art === 'original') return [`Fertig${x.neu ? ` · ${fmtBytes(x.neu)} · ${pctChange(x.neu, x.g)}` : ''}`, 'ok'];
    if (x.art === 'fertig') return [`Von GPU2Pass${x.vorher > x.g ? ` · ${pctChange(x.g, x.vorher)}` : ''}`, 'ok'];
    if (x.art === 'fehler') return [x.text, 'err'];
    if (f?.status === 'error') return [firstLine(f.error) || 'Das hat nicht geklappt', 'err'];
    return x.aus ? [`Ausgelassen · ${x.text}`, ''] : ['Noch nicht', ''];
  }
  const FILTER = [['alle', 'Alle', () => true], ['offen', 'Noch nicht', x => x.art === 'offen'], ['fertig', 'Fertig', x => ['original', 'fertig'].includes(x.art)], ['fehler', 'Nicht lesbar', x => x.art === 'fehler']];
  const wort = new Intl.Collator('de', { numeric: true });
  const SORT = { neu: ['Neueste zuerst', (a, b) => (b.zeit || 0) - (a.zeit || 0) || wort.compare(a.p, b.p)], name: ['Nach Name', (a, b) => wort.compare(basename(a.p), basename(b.p))], gross: ['Größte zuerst', (a, b) => (b.g || 0) - (a.g || 0)] };

  // ───────── Unterordner ─────────
  /** Was ein Bild für die Zählung bedeutet: dieselbe Einteilung wie bei den Knöpfen „Noch nicht“, „Fertig“ und „Nicht lesbar“. */
  const zaehlt = x => FILTER.find(([k, , f]) => k !== 'alle' && f(x))?.[0] || 'offen';
  /** Unterordner mit Zahlen. Jeder zählt alles darunter mit: { k: Schlüssel, name, offen, fertig, fehler, kinder }. Liegen neben Unterordnern
   *  auch Videos direkt in einem Ordner, bekommen sie eine eigene Zeile (`hier`, Schlüssel endet auf „\.“), sonst fehlten sie in der Summe. */
  function baum(pfad, l, ausser = []) {
    const ast = (k, name, rel = '') => ({ k, name, rel, offen: 0, fertig: 0, fehler: 0, kinder: new Map() }), wurzel = ast('', ''), ab = pfad.replace(/[\\/]+$/, '').length + 1;
    const hier = new Map(); // Ast → Zahlen der Videos, die direkt darin liegen
    for (const x of l) {
      const was = zaehlt(x);
      let a = wurzel;
      a[was]++;
      for (const teil of dirname(x.p).slice(ab).split(/[\\/]/).filter(Boolean)) {
        const k = a.k ? `${a.k}\\${pathKey(teil)}` : pathKey(teil);
        if (!a.kinder.has(k)) a.kinder.set(k, ast(k, teil, a.rel ? `${a.rel}\\${teil}` : teil));
        a = a.kinder.get(k);
        a[was]++;
      }
      if (!hier.has(a)) hier.set(a, { ...ast(`${a.k}\\.`, ''), hier: true });
      hier.get(a)[was]++;
    }
    for (const rel of ausser) { // ausgeschlossen: ohne Zahlen, aber sichtbar, damit man ihn wieder einschließen kann
      let a = wurzel;
      for (const teil of rel.split('\\')) { const k = a.k ? `${a.k}\\${pathKey(teil)}` : pathKey(teil); if (!a.kinder.has(k)) a.kinder.set(k, ast(k, teil, a.rel ? `${a.rel}\\${teil}` : teil)); a = a.kinder.get(k); }
      a.aus = true;
    }
    const fest = a => { const l = [...a.kinder.values()].sort((x, y) => wort.compare(x.name, y.name)); l.forEach(fest); a.kinder = l.length && hier.has(a) ? [{ ...hier.get(a), kinder: [] }, ...l] : l; return a; };
    return fest(wurzel);
  }
  const baeume = new WeakMap(); // Einträge → Baum, gezählt wird nur nach neuem Lesen
  /** Unterordner eines überwachten Ordners, null = noch nicht gelesen. */
  function unterordner(o) {
    const z = ordner.get(o.pfad);
    if (!z?.r) return null;
    if (!baeume.has(z.l)) baeume.set(z.l, baum(o.pfad, z.l, o.ausser).kinder);
    return baeume.get(z.l);
  }
  let zweig = ''; // gewählter Unterordner, '' = der ganze Ordner
  /** Liegt das Video im gewählten Unterordner (oder darunter)? */
  function imZweig(x, k = zweig, pfad = akt?.pfad || '') {
    if (!k) return true;
    const d = pathKey(dirname(x.p).slice(pfad.replace(/[\\/]+$/, '').length + 1));
    return k.endsWith('\\.') ? d === k.slice(0, -2) : d === k || d.startsWith(`${k}\\`);
  }
  /** Name des gewählten Unterordners als HTML. Eigene Namen werden nicht übersetzt. */
  function nameHier() {
    const finde = l => { for (const a of l) { const x = a.k === zweig ? a : finde(a.kinder); if (x) return x; } return null; }, a = finde(unterordner(akt) || []);
    return a?.hier ? '<span>Direkt im Ordner</span>' : `<span translate="no">${esc(a?.name || '')}</span>`;
  }
  /** Ein Unterordner wurde aus- oder wieder eingeschlossen: gleich zeigen, die Zahlen kommen nach dem Lesen. */
  function ausschluss(o, an) {
    const z = ordner.get(o.pfad);
    if (z) z.l = z.l.filter(x => !Ueberwacht.ausgeschlossen(o, x.p)); // immer eine neue Liste, damit neu gezählt wird
    if (akt?.pfad === o.pfad && zweig && o.ausser.some(a => zweig === pathKey(a) || zweig.startsWith(`${pathKey(a)}\\`))) zeigeZweig('');
    if (an) veraltet(o.pfad); else if (z?.liest) z.alt = true;
    male();
  }
  const alleHier = () => (ordner.get(akt?.pfad)?.l || []).filter(x => imZweig(x));
  function zeigeZweig(k = '') { if (k === zweig) return; zweig = k; wahl.clear(); anker = ''; grenze = MEHR; male(); }

  // ───────── Lesen ─────────
  const ordner = new Map(); // Pfad → { l: Einträge, r: Gruppen, weg: nicht erreichbar, von/alle: Fortschritt, alt: neu lesen }
  let suche = '', akt = null, box = null, filter = 'alle', sort = 'neu', grenze = MEHR, wahl = new Set(), anker = '', nr = 0, uhr = 0;
  const sichtbar = () => !!box && !box.hidden && ansichtJetzt === 'ueberwachen';
  async function lies(o) {
    const mein = ++nr, z = ordner.get(o.pfad) || { l: [], r: null, weg: false };
    Object.assign(z, { alt: false, von: 0, alle: 0 });
    ordner.set(o.pfad, z);
    z.liest = mein;
    male();
    try {
      let gemalt = 0;
      const x = await Ordnerpruefung.lies([o], (von, alle, roh) => {
        if (z.liest !== mein || akt?.pfad !== o.pfad) return false;
        Object.assign(z, { von, alle });
        if (!z.r && Date.now() - gemalt > 400) { z.l = eintraege(Ordnerpruefung.einordnen(roh.filter(y => y.i || y.fehler))).concat(roh.filter(y => !y.i && !y.fehler).map(y => ({ ...y, art: 'offen', k: pathKey(y.p) }))); gemalt = Date.now(); } // beim ersten Mal schon zeigen, was da ist
        male();
      });
      if (x && z.liest === mein) { z.r = x.r; z.weg = x.weg.length > 0; z.l = eintraege(x.r); }
      else if (!x) z.alt = true;
    } catch (e) { log('Überwachen', String(e)); toast(e, true); }
    if (z.liest === mein) z.liest = 0;
    male();
    Ueberwacht.maleListe(); // die Zahlen an den Unterordnern
  }
  /** Es hat sich etwas geändert: neu lesen, sobald man es sieht. Ohne Pfad gilt es für alle Ordner. */
  function veraltet(pfad = '') {
    for (const [p, z] of ordner) if (!pfad || p === pfad) z.alt = true;
    clearTimeout(uhr);
    uhr = setTimeout(frisch, 900);
  }
  function frisch() { const z = akt && ordner.get(akt.pfad); if (sichtbar() && state.tools?.ffmpeg && (!z || z.alt && !z.liest)) lies(akt); } // gleich nach dem Start wird ffmpeg noch gesucht

  // ───────── Zeichnen ─────────
  const bild = p => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${p}"/></svg>`;
  const laufend = () => new Map(state.files.filter(f => f.status !== 'done').map(f => [pathKey(f.path), f]));
  /** Die Liste, wie sie gerade zu sehen ist. */
  const gezeigt = () => alleHier().filter(FILTER.find(x => x[0] === filter)[2]).filter(x => suche.toLowerCase().split(/\s+/).every(w => x.p.toLowerCase().includes(w))).sort(SORT[sort][1]);
  const gewaehlt = () => (ordner.get(akt?.pfad)?.l || []).filter(x => wahl.has(x.k));
  /** Was die Tasten oben meinen: die Auswahl, sonst alles aus dem Ordner bzw. dem gewählten Unterordner. Von selbst zählt nicht mit, was die Einstellungen auslassen. */
  function dran() {
    const w = gewaehlt(), l = w.length ? w : alleHier(), da = laufend(), frei = x => !['running', 'queued'].includes(da.get(x.k)?.status);
    return { offen: l.filter(x => x.art === 'offen' && x.g && frei(x) && (w.length || !x.aus)), reif: l.filter(x => x.art === 'original' && frei(x)) };
  }
  function karte(x, f) {
    const [text, art, anteil] = lage(x, f), i = x.i, kurz = i?.width ? `${Math.min(i.width, i.height)}p${Math.round(i.fps) || ''}` : '';
    return `<div class="q-bild"${x.poster ? ` style="background-image:${esc(bildUrl(x.poster))}"` : ''}><button class="ov-los" tabindex="-1" title="Abspielen" aria-label="Abspielen">${bild('M8 5v14l11-7z')}</button><button class="ov-haken" tabindex="-1" title="Auswählen" aria-label="Auswählen">${bild('M5 12.500l4.500 4.500L19 7.500')}</button>${i?.duration ? `<span>${fmtTime(i.duration, 0)}</span>` : ''}</div>
      <div class="q-name" translate="no" title="${esc(x.p)}">${esc(basename(x.p))}</div><div class="q-meta">${[kurz, x.g ? fmtBytes(x.g) : ''].filter(Boolean).join(' · ')}</div><div class="q-state ${art}" title="${esc(text)}">${esc(text)}</div>${anteil === undefined ? '' : `<div class="q-bar"><i style="width:${anteil * 100}%"></i></div>`}`;
  }
  const karten = new Map(), poster = new Map(); // k → { el, html } bzw. Vorschaubild
  function male() {
    if (!sichtbar() || !akt) return;
    const z = ordner.get(akt.pfad) || { l: [], liest: -1 };
    if (zweig && z.r && !z.l.some(x => imZweig(x))) zweig = ''; // der Unterordner ist inzwischen leer
    const hier = alleHier(), da = laufend(), n = k => hier.filter(FILTER.find(x => x[0] === k)[2]).length;
    if (filter !== 'alle' && !n(filter)) filter = 'alle';
    for (const k of wahl) if (!z.l.some(x => x.k === k)) wahl.delete(k);
    const l = gezeigt(), w = gewaehlt(), { offen, reif } = dran(), leiste = box.querySelector('.ov-leiste'), tun = box.querySelector('.ov-tun');
    const setze = (el, html) => { if (el.stand !== html) { const fokus = el.contains(document.activeElement) && document.activeElement.dataset.ov; el.innerHTML = el.stand = html; if (fokus) el.querySelector(`[data-ov="${fokus}"]`)?.focus(); } };
    setze(leiste, `${zweig ? `<button class="btn small ov-zweig" data-ov="ganz" title="Wieder den ganzen Ordner zeigen">${nameHier()}${bild('M7 7l10 10M17 7L7 17')}</button>` : ''}<div class="seg tight" role="group" aria-label="Anzeige">${FILTER.filter(([k]) => k === 'alle' || n(k)).map(([k, t]) => `<button data-ov="${k}" class="${filter === k ? 'on' : ''}" aria-pressed="${filter === k}">${t} <span class="pr-n">${de(n(k), 0)}</span></button>`).join('')}</div>
      <select data-ov="sort" aria-label="Reihenfolge">${Object.entries(SORT).map(([k, [t]]) => `<option value="${k}"${k === sort ? ' selected' : ''}>${t}</option>`).join('')}</select>
      <button class="icon" data-ov="neu" title="Ordner neu lesen" aria-label="Ordner neu lesen">${bild('M19 8a8 8 0 10.700 6M19.500 3.500V8H15')}</button>`);
    const summe = (w.length ? w : hier).reduce((a, x) => a + (x.g || 0), 0);
    setze(tun, `<p>${w.length ? `<b>${`${de(w.length, 0)} gewählt`}</b> <span>${fmtBytes(summe)}</span><button class="btn ghost small" data-ov="keine">Auswahl aufheben</button>` : z.liest && !z.r ? `<span>${z.alle ? `${de(z.von, 0)} von ${de(z.alle, 0)} Videos gelesen …` : 'Der Ordner wird gelesen …'}</span>` : `<span>${Ordnerpruefung.videos(hier.length)}</span> <span>${fmtBytes(summe)}</span>`}</p>
      ${offen.length ? `<button class="btn" data-ov="liste" title="In die Liste bei „Verkleinern“ legen, mit den Einstellungen dieses Ordners. Gestartet wird noch nichts.">In die Liste legen</button><button class="btn${reif.length ? '' : ' primary'}" data-ov="los" title="Mit den Einstellungen dieses Ordners, gleich jetzt">${offen.length === 1 ? 'Verarbeiten' : `${de(offen.length, 0)} verarbeiten`}</button>` : ''}
      ${reif.length ? `<button class="btn primary" data-ov="ersetzen" title="Die Originale durch ihre fertigen Ergebnisse ersetzen. Vorher siehst du, welche.">${reif.length === 1 ? 'Original ersetzen …' : `${w.length || reif.length < 3 ? '' : 'Alle '}${de(reif.length, 0)} Originale ersetzen …`}</button>` : ''}`);
    const lauf = box.querySelector('.ov-raster'), reihe = l.slice(0, grenze).map(x => {
      x.poster = poster.get(x.k);
      const c = karten.get(x.k) || { el: document.createElement('div'), html: '' }, html = karte(x, da.get(x.k)), an = wahl.has(x.k);
      if (c.html !== html) { c.el.innerHTML = c.html = html; c.el.dataset.k = x.k; c.el.setAttribute('role', 'option'); }
      c.el.classList.add('q-item', 'ov');
      c.el.classList.toggle('picked', an);
      c.el.classList.toggle('off', !!x.aus);
      c.el.setAttribute('aria-selected', an);
      c.el.tabIndex = -1;
      if (!karten.has(x.k)) { karten.set(x.k, c); auge.observe(c.el); }
      return c.el;
    });
    const erste = reihe.find(e => e.dataset.k === anker) || reihe[0];
    if (erste) erste.tabIndex = 0;
    if (reihe.length !== lauf.children.length || reihe.some((e, i) => e !== lauf.children[i])) { const fokus = lauf.contains(document.activeElement) && document.activeElement; lauf.replaceChildren(...reihe); if (fokus?.isConnected) fokus.focus({ preventScroll: true }); }
    const rest = box.querySelector('.ov-rest');
    setze(rest, l.length > grenze ? `<button class="btn" data-ov="mehr">${`${de(l.length - grenze, 0)} weitere zeigen`}</button>` : l.length || z.liest ? '' : `<p class="uw-nichts">${z.weg ? 'Der Ordner ist gerade nicht erreichbar.' : 'In diesem Ordner liegt noch kein Video.'}</p>`);
  }
  // Vorschaubilder erst, wenn sie zu sehen sind
  const auge = new IntersectionObserver(l => {
    for (const x of l) {
      const k = x.target.dataset.k, e = x.isIntersecting && ordner.get(akt?.pfad)?.l.find(y => y.k === k);
      if (!e || e.fehler || poster.has(k) || !S.app.poster || !has('thumbs')) continue;
      poster.set(k, null);
      holeBilder({ path: e.p }, 1).then(r => { if (!r?.[0]) return; poster.set(k, r[0]); const n = karten.get(k)?.el.querySelector('.q-bild'); if (n) n.style.backgroundImage = bildUrl(r[0]); }).catch(() => {});
    }
  }, { rootMargin: '300px' });
  // Fortschritt in Prozent, ohne auf den 2-Sekunden-Takt zu warten
  let zuletzt = 0;
  listen('job-progress', () => { if (sichtbar() && Date.now() - zuletzt > 400) { zuletzt = Date.now(); setTimeout(male, 0); } });

  /** Diesen Ordner zeigen. `n` = Kasten in watch.js. */
  function zeige(n, o) {
    if (box !== n) {
      box = n;
      box.innerHTML = '<div class="ov-kopf"><input type="search" class="ov-suche" placeholder="Liste filtern …" spellcheck="false" aria-label="Liste filtern" title="Nach Name oder Ordner filtern (Strg+F)"><div class="ov-leiste"></div><div class="ov-tun"></div></div><div class="ov-raster" role="listbox" aria-multiselectable="true" aria-label="Videos"></div><div class="ov-rest"></div>';
      haenge();
    }
    if (akt?.pfad !== o.pfad) { box.querySelector('.ov-suche').value = suche = ''; wahl.clear(); anker = ''; grenze = MEHR; filter = 'alle'; zweig = ''; karten.clear(); auge.disconnect(); }
    akt = o;
    male();
    frisch();
  }

  // ───────── Tun ─────────
  /** Mit den Einstellungen des Ordners in die Liste und, wenn gewünscht, gleich los. Was jemand selbst auswählt, kommt auch an den Filtern des Ordners vorbei. */
  async function verarbeite(l, los) {
    const o = akt, eigen = l.some(x => wahl.has(x.k)), k = new Set(l.map(x => x.k));
    wahl.clear();
    await addPaths(l.map(x => x.p), null, false, eigen ? null : () => o.pfad, eigen ? { ...o, mb: 0, sek: 0, mit: '', ohne: '' } : o);
    male();
    const neu = state.files.filter(f => k.has(pathKey(f.path)) && f.status === 'ready' && !f.off);
    if (!los || !neu.length || state.running) return; // läuft schon etwas, kommen sie danach von selbst dran
    await start(neu);
    male();
  }
  const ersetze = l => Ersetzen.auf(Ordnerpruefung.paare(l), { fertig: () => { wahl.clear(); veraltet(); } });
  const vergleiche = x => openCompare({ a: x.p, b: x.pfad, fpsA: x.i.fps || 30, sizeA: x.g, sizeB: x.neu || 0, title: basename(x.p), t: x.i.duration * .3 });
  function kontext(x, n, y, taste) {
    if (!wahl.has(x.k)) { wahl = new Set([x.k]); anker = x.k; male(); }
    const w = gewaehlt(), { offen, reif } = dran();
    menu(n, y, Norm.datei(w.map(als), { x: n, y, taste, ...mitDateien, vergleiche: w.length === 1 && x.art === 'original' && (() => vergleiche(x)), weg: null,
      vorn: [offen.length > 0 && { label: 'Jetzt verarbeiten', fn: () => verarbeite(offen, true) }, offen.length > 0 && { label: 'Nur in die Liste legen', fn: () => verarbeite(offen, false) }, reif.length > 0 && { label: reif.length === 1 ? 'Original ersetzen …' : 'Originale ersetzen …', fn: () => ersetze(reif) }] }), taste);
  }
  /** Ein Bild als Datei, wie norm.js und dateien.js sie kennen. */
  const als = x => ({ path: x.p, info: { ...x.i, name: basename(x.p), size: x.g || 0 }, x }), mitDateien = { spiele: l => spiele(l[0].x), ergebnis: f => f.x.pfad || '' };
  /** Auswählen wie im Explorer: Klick, Strg+Klick, Umschalt+Klick. */
  function waehle(k, { strg = false, um = false } = {}) {
    const l = gezeigt().map(x => x.k), a = l.indexOf(anker), b = l.indexOf(k);
    if (um && a >= 0) wahl = new Set([...strg ? wahl : [], ...l.slice(Math.min(a, b), Math.max(a, b) + 1)]);
    else { if (strg) wahl.has(k) ? wahl.delete(k) : wahl.add(k); else wahl = new Set([k]); anker = k; }
    male();
  }
  function haenge() {
    const von = n => { const k = n.closest?.('.ov')?.dataset.k; return k && ordner.get(akt.pfad)?.l.find(x => x.k === k); };
    const feld = box.querySelector('.ov-suche');
    feld.addEventListener('input', () => { suche = feld.value.trim(); grenze = MEHR; male(); });
    feld.addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Escape') { if (feld.value) { feld.value = suche = ''; male(); } else feld.blur(); } if (ev.key === 'ArrowDown' || ev.key === 'Enter') { ev.preventDefault(); box.querySelector('.ov')?.focus(); } });
    box.addEventListener('change', ev => { if (ev.target.dataset.ov === 'sort') { sort = ev.target.value; male(); } });
    box.addEventListener('click', ev => {
      const b = ev.target.closest('[data-ov]:not(select)'), x = von(ev.target), ov = b?.dataset.ov;
      if (ov && FILTER.some(f => f[0] === ov)) { filter = ov; grenze = MEHR; return male(); }
      if (ov) return { ganz: () => { zeigeZweig(''); Ueberwacht.maleListe(); }, neu: () => lies(akt), keine: () => { wahl.clear(); male(); }, mehr: () => { grenze += MEHR; male(); }, liste: () => verarbeite(dran().offen, false), los: () => verarbeite(dran().offen, true), ersetzen: () => ersetze(dran().reif) }[ov]?.();
      if (!x) { if (wahl.size && !ev.target.closest('.ov-kopf')) { wahl.clear(); male(); } return; }
      if (ev.target.closest('.ov-los')) return spiele(x);
      waehle(x.k, { strg: ev.ctrlKey || ev.metaKey || !!ev.target.closest('.ov-haken'), um: ev.shiftKey });
      karten.get(x.k)?.el.focus({ preventScroll: true });
    });
    Norm.ziehbar(box, an => { const x = von(an); if (!x) return []; if (!wahl.has(x.k)) waehle(x.k); return gewaehlt().map(y => ({ path: y.p, raus: y.pfad })); });
    box.addEventListener('dblclick', ev => { const x = von(ev.target); if (x && !ev.target.closest('button')) spiele(x); });
    box.addEventListener('contextmenu', ev => { const x = von(ev.target); if (!x) return; ev.preventDefault(); const r = ev.target.getBoundingClientRect(), taste = ev.button !== 2; kontext(x, taste ? r.left + 20 : ev.clientX, taste ? r.top + 20 : ev.clientY, taste); });
    box.addEventListener('keydown', ev => {
      const x = von(ev.target), strg = ev.ctrlKey || ev.metaKey;
      if (!x || ev.altKey) return;
      const l = gezeigt().slice(0, grenze), i = l.findIndex(y => y.k === x.k), breit = getComputedStyle(box.querySelector('.ov-raster')).gridTemplateColumns.split(' ').length;
      const nach = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + breit, ArrowUp: i - breit, Home: 0, End: l.length - 1 }[ev.key], taste = ev.key.toLowerCase();
      const fn = nach !== undefined ? () => { const y = l[nach]; if (!y) return; if (ev.shiftKey && !anker) anker = x.k; waehle(y.k, { um: ev.shiftKey }); karten.get(y.k)?.el.focus(); }
        : strg && taste === 'a' ? () => { wahl = new Set(gezeigt().map(y => y.k)); male(); }
        : strg ? null : { ' ': () => waehle(x.k, { strg: true }), Escape: wahl.size ? () => { wahl.clear(); male(); } : null, }[ev.key];
      if (!fn) { if (!wahl.has(x.k)) waehle(x.k); const w = gewaehlt(); return void Norm.taste(ev, w.map(als), { ...mitDateien, vergleiche: w.length === 1 && x.art === 'original' && (() => vergleiche(x)), suche: () => box.querySelector('.ov-suche').focus(), aktualisiere: () => lies(akt), ziel: () => dirname(x.p) }); }
      ev.preventDefault(); ev.stopPropagation();
      fn();
    });
  }

  // ───────── Abspielen ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-ov' });
  d.setAttribute('aria-labelledby', 'ov-titel');
  d.innerHTML = `<div class="dlg-head"><h2 id="ov-titel" translate="no"></h2><div class="seg tight" role="group" aria-label="Fassung"><button data-seite="p">Original</button><button data-seite="pfad">Ergebnis</button></div><button class="btn small" data-tu="zu">Schließen</button></div>
    <div class="ov-buehne"><video controls playsinline></video><div class="ov-geht-nicht" hidden><p>Dieses Video lässt sich hier nicht abspielen.</p><button class="btn" data-tu="extern">Mit dem Standardprogramm öffnen</button></div></div>
    <div class="dlg-foot"><button class="btn" data-tu="zurueck">Voriges</button><button class="btn" data-tu="weiter">Nächstes</button><span></span><button class="btn" data-tu="zeig">Im Explorer zeigen</button><button class="btn" data-tu="vergleich">Vergleichen</button></div>`;
  document.body.append(d);
  const v = d.querySelector('video'), geht = an => { v.hidden = !an; d.querySelector('.ov-geht-nicht').hidden = an; };
  let jetzt = null, seite = 'p';
  /** Ein Video im Fenster ansehen. Zwischen Original und Ergebnis bleibt die Stelle gleich. */
  function spiele(x, welche = 'p', stelle = 0) {
    if (x.fehler) return toast('Dieses Video lässt sich nicht lesen.', true);
    if (!d.open && $('dialog[open]')) return;
    jetzt = x; seite = x.pfad ? welche : 'p';
    $('#ov-titel').textContent = $('#ov-titel').title = basename(x.p);
    d.querySelector('.seg').hidden = !x.pfad;
    d.querySelectorAll('[data-seite]').forEach(b => { b.classList.toggle('on', b.dataset.seite === seite); b.setAttribute('aria-pressed', b.dataset.seite === seite); });
    d.querySelector('[data-tu=vergleich]').hidden = !x.pfad;
    const l = gezeigt(), i = l.findIndex(y => y.k === x.k);
    d.querySelector('[data-tu=zurueck]').disabled = i <= 0;
    d.querySelector('[data-tu=weiter]').disabled = i < 0 || i >= l.length - 1;
    geht(true);
    v.dataset.ab = stelle;
    v.src = mediaUrl(x[seite], `${x.g}-${x.zeit}-${seite}`);
    if (!d.open) d.showModal();
    v.focus();
  }
  v.addEventListener('loadedmetadata', () => { if (!v.videoWidth) return geht(false); if (+v.dataset.ab > 0) v.currentTime = Math.min(+v.dataset.ab, v.duration - .1); v.play().catch(() => {}); });
  v.addEventListener('error', () => { if (v.getAttribute('src')) geht(false); });
  const ab = () => { v.pause(); v.removeAttribute('src'); v.load(); }; // sonst bleibt die Datei offen und lässt sich nicht ersetzen
  d.addEventListener('close', () => { ab(); const x = jetzt; jetzt = null; if (x) karten.get(x.k)?.el.focus(); });
  d.addEventListener('click', ev => {
    const b = ev.target.closest('button'), l = gezeigt(), i = l.findIndex(y => y.k === jetzt?.k);
    if (b?.dataset.seite) return spiele(jetzt, b.dataset.seite, v.currentTime);
    if (!b) return;
    const x = jetzt;
    ({ zu: () => d.close(), zurueck: () => l[i - 1] && spiele(l[i - 1], seite), weiter: () => l[i + 1] && spiele(l[i + 1], seite), zeig: () => invoke('reveal', { path: x[seite] }), extern: () => invoke('open_file', { path: x[seite] }).catch(e => toast(e, true)), vergleich: () => { d.close(); vergleiche(x); } })[b.dataset.tu]?.();
  });
  return { zaehlt, ausschluss, imZweig, unterordner, zeigeZweig, zeige, male, veraltet, frisch, verarbeite, get zweig() { return zweig; }, ordner };
})();
