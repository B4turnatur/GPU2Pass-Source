// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Dateien aus der Warteschlange heraus wirklich verwalten: verschieben, kopieren, umbenennen, einfügen, ganze Ordner, Papierkorb, aktualisieren.
// Bewegt wird mit den geprüften Befehlen der Mediathek (src/mediathek/dateien.rs): Vorhandenes wird nie überschrieben, alles lässt sich zurücknehmen.
// Ganze Ordner bewegt src/liste/ordner.rs, was im Windows-Explorer kopiert wurde, liest src/win.rs → ablage_lesen().
// Nicht verwechseln: „Aus der Liste nehmen“ (Entf) lässt die Videos liegen und steht in auswahl.js und gruppen.js.
'use strict';
if (window.__mock) {
  __mock.module.liste = { aufnahme: () => ({ aufnahme: null, datei: 1.7e12 }), neuer_ordner: a => a.pfad, ordner_weg: () => null, ablage: () => ({ pfade: [], ausgeschnitten: false, eigen: false, nr: 0, ...__mock.zwischen }),
    ordner_pruefe: a => ({ fehler: /schon da/.test(a.nach) ? 'Dort gibt es schon etwas mit diesem Namen.' : '', dateien: 37, bytes: 12.4 * 1073741824, anderes: !a.nach.startsWith(a.pfad.slice(0, 2)) }),
    ordner_bewege: async a => { const weit = !a.nach.startsWith(a.pfad.slice(0, 2)); for (let i = 1; weit && i < 20; i++) { await new Promise(r => setTimeout(r, 80)); __mock.emit('liste-ordner', { nr: i, gesamt: 37, anteil: i / 20, name: `Clip ${i}.mp4` }); } return { ok: state.files.filter(f => pathKey(f.path).startsWith(`${pathKey(a.pfad)}\\`)).map(f => ({ von: f.path, nach: a.nach + f.path.slice(a.pfad.length) })), rest: null }; },
    ...__mock.module.liste };
  setTimeout(() => { // die Nachbildung der Mediathek prüft und bewegt nichts, hier zählt nur die Anzeige
    const alt = __mock.module.mediathek || {}, schritte = {};
    let nr = 100;
    __mock.module.mediathek = { ...alt,
      ausfuehren: a => { const id = String(++nr); schritte[id] = a; return { id, ok: a.paare, fehler: [], abgebrochen: false }; },
      papierkorb: a => { const id = String(++nr); schritte[id] = { art: 'papierkorb', paare: a.pfade.map(von => ({ von, nach: '' })) }; return { id, ok: a.pfade, fehler: [] }; },
      rueckgaengig: a => { const s = schritte[a.id]; if (!s) return alt.rueckgaengig(a); return { art: s.art, fehler: [], ok: s.paare.map(p => s.art === 'verschieben' ? { von: p.nach, nach: p.von } : s.art === 'kopieren' ? { von: p.nach, nach: '' } : { von: '', nach: p.von }) }; } };
  }, 0);
}
const Dateien = (() => {
  const ruf = (befehl, a) => modul('mediathek', befehl, a), nVideos = n => `${n} ${n === 1 ? 'Video' : 'Videos'}`;
  const sauber = p => p.replace(/[\\/]+$/, ''), in_ = (dir, name) => `${sauber(dir)}\\${name}`, gleicherOrdner = (a, b) => pathKey(sauber(a)) === pathKey(sauber(b));
  const ordnerName = p => basename(sauber(p)) || p;
  /** Jede Datei nur einmal, auch wenn sie mit mehreren Fassungen in der Liste steht. */
  const pfade = files => [...new Map(files.map(f => [pathKey(f.path), f.path])).values()];
  let laeuft = false;
  /** Warum es gerade nicht geht; '' = geht. */
  function belegt(l) {
    const k = new Set(l.map(pathKey)), f = state.files.find(f => f.status === 'running' && k.has(pathKey(f.path)));
    return laeuft ? 'Es werden gerade schon Dateien verschoben oder kopiert.' : f ? `„${f.info.name}“ wird gerade verarbeitet. Danach geht es.` : state.probe || extra.jetzt ? 'Erst wenn der laufende Durchgang fertig ist.' : '';
  }

  // ───────── Rückgängig: derselbe Schritt für Strg+Z und den Knopf in der Meldung ─────────
  function schritt(label, zurueck) {
    const s = { label, datei: zurueck };
    steps.undo.push(s);
    steps.redo = [];
    paintUndo();
    return { label: 'Rückgängig', fn: () => nimmZurueck(s) };
  }
  async function nimmZurueck(s) {
    const i = steps.undo.indexOf(s);
    if (i < 0) return toast('Das ist schon rückgängig gemacht.');
    steps.undo.splice(i, 1);
    paintUndo();
    try { await s.datei(); } catch (e) { toast(e, true); }
  }
  async function zurueckRuf(id) {
    const r = await ruf('rueckgaengig', { id });
    for (const f of r.fehler) log(basename(f.von || ''), f.text);
    return r;
  }
  const nachUndo = (s, r) => toast(r.fehler.length ? `Nicht alles ließ sich zurücknehmen: ${r.fehler[0].text}` : `Rückgängig: ${s}`, r.fehler.length > 0);

  // ───────── Verschieben und kopieren ─────────
  const KEY_GEFRAGT = 'gpu2pass.liste_dateien.v1';
  /** Beim ersten Mal erklären, dass es hier um die Dateien selbst geht. */
  async function einverstanden(n, ziel) {
    if (load(KEY_GEFRAGT)) return true;
    if (!await ask({ title: 'Dateien wirklich verschieben?', text: `Auf der Festplatte, nicht nur in dieser Liste: ${nVideos(n)} → „${ordnerName(ziel)}“. Mit Strg+Z geht es zurück. Diese Frage kommt nur einmal.`, ok: 'Verschieben' })) return false;
    store(KEY_GEFRAGT, 1);
    return true;
  }
  async function freierName(von, ziel, vergeben) {
    for (let i = 2; i < 200; i++) {
      const p = in_(ziel, `${stem(von)} (${i})${basename(von).slice(stem(von).length)}`);
      if (!vergeben.has(pathKey(p)) && !await invoke('file_exists', { path: p })) return p;
    }
    return null;
  }
  /** `l` = Pfade. `zielVon` = Ordner je Datei, wenn eingefügte Ordner ihre Unterordner behalten. Liefert, wie viele Videos am Ziel angekommen sind. */
  async function bewege(l, ziel, kopie = false, ohneFrage = false, zielVon = () => ziel) {
    if (!kopie) l = l.filter(p => !gleicherOrdner(dirname(p), zielVon(p)));
    if (!l.length) return toast('Das liegt schon in diesem Ordner.'), 0;
    const nein = belegt(kopie ? [] : l);
    if (nein) return toast(nein, true), 0;
    if (!kopie && !ohneFrage && !await einverstanden(l.length, ziel)) return 0;
    const art = kopie ? 'kopieren' : 'verschieben', hierListe = ansichtJetzt === 'video';
    laeuft = true;
    let r, schlecht;
    try {
      let p = await ruf('pruefe', { art, paare: l.map(von => ({ von, nach: in_(zielVon(von), basename(von)) })) });
      if (kopie && p.paare.some(x => x.fehler)) { // gibt es den Namen dort schon, bekommt die Kopie eine Nummer
        const vergeben = new Set(p.paare.map(x => pathKey(x.nach))), paare = [];
        for (const x of p.paare) {
          const nach = x.fehler ? await freierName(x.von, zielVon(x.von), vergeben) || x.nach : x.nach;
          vergeben.add(pathKey(nach));
          paare.push({ von: x.von, nach });
        }
        p = await ruf('pruefe', { art, paare });
      }
      if (p.voll) throw `Auf ${p.voll.laufwerk.toUpperCase()} ist nicht genug Platz: gebraucht werden ${fmtBytes(p.voll.braucht)}, frei sind ${fmtBytes(p.voll.frei)}.`;
      schlecht = p.paare.filter(x => x.fehler);
      const gut = p.paare.filter(x => !x.fehler && !x.gleich);
      if (!gut.length) throw schlecht[0]?.fehler || 'Hier gibt es nichts zu tun.';
      if (!kopie && gut.some(x => pathKey(x.von) === pathKey(cur()?.path || ''))) video.pause();
      toast(kopie ? 'Dateien werden kopiert …' : 'Dateien werden verschoben …', false, { label: 'Anhalten', fn: () => ruf('abbrechen') });
      r = await ruf('ausfuehren', { art, titel: kopie ? 'Kopieren' : 'Verschieben', paare: gut.flatMap(x => [{ von: x.von, nach: x.nach }, ...x.dazu]) });
      r.videos = r.ok.filter(x => gut.some(g => g.nach === x.nach));
    } catch (e) { toast(e, true); return 0; } finally { laeuft = false; }
    for (const f of [...schlecht.map(x => ({ von: x.von, text: x.fehler })), ...r.fehler]) log(basename(f.von), f.text);
    const n = r.videos.length, wohin = ordnerName(ziel), wurzel = Gruppen.wurzelVon(ziel) || ziel;
    if (!n) return toast(r.fehler[0]?.text || 'Es wurde nichts verschoben.', true), 0;
    let knopf;
    if (kopie) {
      Mediathek.wendeAn('kopieren', r.ok);
      if (hierListe) await addPaths(r.videos.map(x => x.nach), r.videos.map(x => ({ path: x.nach, root: wurzel }))); else woanders();
      knopf = schritt('Dateien kopiert', async () => {
        const u = await zurueckRuf(r.id), weg = new Set(u.ok.map(x => pathKey(x.von)));
        for (const k of weg) Mediathek.M.da.delete(k);
        entferne(f => weg.has(pathKey(f.path)));
        nachUndo('Dateien kopiert', u);
      });
    } else {
      const alt = new Map(state.files.map(f => [f, f.root]));
      Gruppen.merkeOrdner(r.videos.map(x => dirname(x.von))); // leer gewordene Ordner bleiben zu sehen
      Mediathek.wendeAn('verschieben', r.ok);
      const neu = new Set(r.videos.map(x => pathKey(x.nach)));
      for (const f of state.files) if (neu.has(pathKey(f.path))) f.root = wurzel;
      const hier = new Set(state.files.map(f => pathKey(f.path))), fremd = r.videos.map(x => x.nach).filter(p => !hier.has(pathKey(p))); // kamen von außen und waren nicht in der Liste
      if (!hierListe) { fremd.length = 0; woanders(); }
      if (fremd.length) await addPaths(fremd, fremd.map(path => ({ path, root: wurzel })));
      knopf = schritt('Dateien verschoben', async () => {
        const u = await zurueckRuf(r.id), weg = new Set(fremd.map(pathKey)), zurueck = new Set(u.ok.map(x => pathKey(x.von)));
        if (fremd.length) entferne(f => weg.has(pathKey(f.path)) && zurueck.has(pathKey(f.path)));
        Mediathek.wendeAn('verschieben', u.ok);
        for (const [f, root] of alt) if (u.ok.some(x => pathKey(x.nach) === pathKey(f.path))) f.root = root;
        render();
        nachUndo('Dateien verschoben', u);
      });
      render();
    }
    const nicht = schlecht.length + r.fehler.length;
    toast(`${nVideos(n)} nach „${wohin}“ ${kopie ? 'kopiert' : 'verschoben'}${r.abgebrochen ? ', dann angehalten' : ''}.${nicht ? ` ${nicht} nicht: ${schlecht[0]?.fehler || r.fehler[0].text}` : ''}`, nicht > 0, knopf);
    return n;
  }
  /** Die Dateien haben sich außerhalb der Warteschlange geändert: Bereiche, die Ordner zeigen, lesen neu. */
  function woanders() { Ordnervideos.veraltet(); if (Mediathek.M.geladen) Mediathek.einlesen(); }
  /** Einträge aus der Liste nehmen, ohne eigenen Schritt. */
  function entferne(weg) {
    const i = state.files.indexOf(cur());
    state.files = state.files.filter(f => !weg(f));
    if (cur()) render(); else nextSel(Math.max(0, i));
  }

  // ───────── Papierkorb ─────────
  async function papierkorb(files) {
    const l = pfade(files), nein = belegt(l);
    if (!l.length) return;
    if (nein) return toast(nein, true);
    const summe = fmtBytes([...new Map(files.map(f => [pathKey(f.path), f.info.size])).values()].reduce((a, b) => a + b, 0));
    if (!await ask({ title: l.length === 1 ? 'Datei in den Papierkorb legen?' : `${l.length} Dateien in den Papierkorb legen?`, ok: 'In den Papierkorb', bad: true, vorsicht: true,
      text: `${l.length === 1 ? `„${basename(l[0])}“ (${summe}) kommt in den Papierkorb von Windows und ist dann nicht nur aus dieser Liste weg.` : `${nVideos(l.length)} (${summe}) kommen in den Papierkorb von Windows und sind dann nicht nur aus dieser Liste weg.`} Mit Strg+Z kommt alles zurück.` })) return;
    laeuft = true;
    let r;
    try { if (l.some(p => pathKey(p) === pathKey(cur()?.path || ''))) { video.pause(); video.removeAttribute('src'); video.load(); } r = await ruf('papierkorb', { pfade: l }); } catch (e) { loadPreview(); return toast(e, true); } finally { laeuft = false; }
    const weg = new Set(r.ok.map(pathKey)), vorher = [...state.files];
    for (const f of r.fehler) log(basename(f.von), f.text);
    for (const k of weg) Mediathek.M.da.delete(k);
    if (!weg.has(pathKey(cur()?.path || ''))) loadPreview();
    if (!weg.size) return toast(r.fehler[0]?.text || 'Die Datei ließ sich nicht in den Papierkorb legen.', true);
    Gruppen.merkeOrdner(r.ok.map(dirname));
    entferne(f => weg.has(pathKey(f.path)));
    const zurueckIn = GroesseListe.entfernt(weg);
    Ordnervideos.veraltet();
    const knopf = schritt('Dateien in den Papierkorb gelegt', async () => {
      const u = await zurueckRuf(r.id);
      if (u.ok.length) zurueckIn?.();
      const da = new Set(u.ok.map(x => pathKey(x.nach))), jetzt = new Set(state.files);
      state.files = [...vorher.filter(f => jetzt.has(f) || da.has(pathKey(f.path))), ...state.files.filter(f => !vorher.includes(f))]; // wieder an ihre alten Plätze
      for (const f of state.files) if (f.status === 'queued' && !working()) f.status = 'ready';
      woanders();
      if (cur()) render(); else nextSel(0);
      nachUndo('Dateien in den Papierkorb gelegt', u);
    });
    toast(`${weg.size === 1 ? 'Ein Video liegt im Papierkorb.' : `${weg.size} Videos liegen im Papierkorb.`}${r.fehler.length ? ` ${r.fehler.length} nicht: ${r.fehler[0].text}` : ''}`, r.fehler.length > 0, knopf);
  }

  // ───────── Neuer Ordner ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-ordner' });
  d.setAttribute('aria-labelledby', 'dlg-ordner-titel');
  d.innerHTML = `<form><h2 id="dlg-ordner-titel">Neuer Ordner</h2><p class="hint" id="ordner-wo"></p><div class="name-feld"><input type="text" id="ordner-name" maxlength="200" spellcheck="false" autocomplete="off" aria-label="Name des Ordners" aria-describedby="ordner-fehler"></div>
    <p class="hint warnt" id="ordner-fehler" role="alert"></p><div class="dlg-foot"><button type="button" class="btn" data-zu>Abbrechen</button><button class="btn primary">Anlegen</button></div></form>`;
  document.body.append(d);
  let fuer = null;
  /** `files` = diese Dateien wandern gleich hinein. */
  function neuerOrdner(oben, files = []) {
    if (!oben || $('dialog[open]')) return;
    const nein = files.length ? belegt(pfade(files)) : '';
    if (nein) return toast(nein, true);
    fuer = { oben: sauber(oben), files };
    $('#ordner-wo').innerHTML = `${files.length ? `<span>${nVideos(files.length)}</span> · ` : ''}<span>in</span> <b translate="no">${esc(oben)}</b>`;
    $('#ordner-name').value = Sprache.t('Neuer Ordner');
    $('#ordner-fehler').textContent = '';
    d.showModal();
    $('#ordner-name').select();
  }
  d.addEventListener('click', ev => { if (ev.target.closest('[data-zu]')) d.close(); });
  d.querySelector('input').addEventListener('input', () => { $('#ordner-fehler').textContent = ''; });
  d.querySelector('form').addEventListener('submit', async ev => {
    ev.preventDefault();
    const name = $('#ordner-name').value.trim(), { oben, files } = fuer, pfad = in_(oben, name);
    if (!name || Umbenennen.VERBOTEN.test(name)) { $('#ordner-fehler').textContent = name ? 'Dieser Name geht nicht. Verboten sind \\ / : * ? " < > | und ein Punkt am Ende.' : 'Der Name ist leer.'; return; }
    try {
      if (files.length) { d.close(); return void await bewege(pfade(files), pfad); }
      await modul('liste', 'neuer_ordner', { pfad });
    } catch (e) { $('#ordner-fehler').textContent = String(e); return; }
    d.close();
    Gruppen.merkeOrdner([pfad]);
    render();
    toast(`Ordner „${name}“ angelegt.`, false, schritt('Ordner angelegt', async () => { await modul('liste', 'ordner_weg', { pfad }); Gruppen.vergissOrdner(pfad); render(); toast('Rückgängig: Ordner angelegt'); }));
  });

  // ───────── Umbenennen: eine Datei, mehrere (Fenster der Mediathek mit Muster und Vorschau) oder der Ordner mit dem Fokus ─────────
  async function umbenenne(files) {
    const l = [...new Map(files.map(f => [pathKey(f.path), f])).values()];
    if (l.length < 2) return l[0] && Umbenennen.auf(l[0].path);
    const nein = belegt(l.map(f => f.path));
    if (nein || $('dialog[open]')) return nein && toast(nein, true);
    if (l.some(f => Gruppen.zeit(f) === undefined)) { toast('Aufnahmezeiten werden gelesen …'); await Gruppen.liesZeiten(); }
    const wurzeln = new Set(state.files.map(f => f.root).filter(Boolean).map(p => pathKey(sauber(p))));
    Mediathek.plan('umbenennen', l.map(f => {
      const i = f.info, ordner = dirname(f.path), hoch = i.rotation % 180;
      return { p: f.path, key: pathKey(f.path), name: i.name, ordner, okey: pathKey(ordner), t: Gruppen.zeit(f) || Date.now(), i, d: i.duration, s: i.size, b: hoch ? i.height : i.width, h: hoch ? i.width : i.height, spiel: Mediathek.spielVon(stem(f.path), ordner, wurzeln) };
    }), (r, text) => {
      for (const f of r.fehler) log(basename(f.von), f.text);
      toast(`${text}${r.fehler.length ? ` ${r.fehler.length} nicht: ${r.fehler[0].text}` : ''}`, r.fehler.length > 0, r.ok.length ? schritt('Dateien umbenannt', () => Mediathek.zurueck(r.id)) : null);
    });
  }
  Kuerzel.AKTIONEN.find(a => a.id === 'umbenennen').fn = () => {
    const n = Gruppen.finde(document.activeElement?.closest?.('.q-kopf')?.parentElement.dataset.k);
    if (n) { if (n.pfad) benenneOrdner(n); return; }
    umbenenne(many() ? picked() : cur() ? [cur()] : []);
  };

  // ───────── Ganze Ordner umbenennen und verschieben ─────────
  const drinK = (p, oben) => { const k = pathKey(sauber(p)), o = pathKey(sauber(oben)); return k === o || k.startsWith(`${o}\\`); };
  const dOrdner = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-ordner-um' });
  dOrdner.setAttribute('aria-labelledby', 'dlg-ordner-um-titel');
  document.body.append(dOrdner);
  /** Inhalt des Fensters wechseln. Eine Meldung, die gerade darin hängt, kommt vorher heraus. */
  const fuelleFenster = html => { const t = $('#toast'); if (dOrdner.contains(t)) document.body.append(t); dOrdner.innerHTML = html; };
  const ordnerFrei = von => belegt(state.files.filter(f => drinK(f.path, von)).map(f => f.path))
    || (S.app.watch_dirs.some(o => drinK(o.pfad, von)) ? `„${ordnerName(von)}“ wird überwacht, und ein anderes Programm legt dort Aufnahmen ab. Nimm ihn erst im Bereich „Überwachen“ heraus.` : '');
  const inhaltText = p => `${de(p.dateien, 0)} ${p.dateien === 1 ? 'Datei' : 'Dateien'}, ${fmtBytes(p.bytes)}`;
  /** Fenster zum Umbenennen. Der Name wird erst auf der Platte geändert, wenn Windows ihn dort sicher nimmt. */
  function benenneOrdner(n) {
    const von = sauber(n.pfad), nein = ordnerFrei(von);
    if (nein || $('dialog[open]')) return nein && toast(nein, true);
    fuelleFenster(`<form><h2 id="dlg-ordner-um-titel">Ordner umbenennen</h2><p class="hint">Auf der Festplatte, nicht nur in dieser Liste. Alles darin bleibt, wie es ist.</p><div class="name-feld"><input type="text" id="ordner-um" maxlength="200" spellcheck="false" autocomplete="off" aria-label="Name des Ordners" aria-describedby="ordner-um-fehler"></div>
      <p class="hint warnt" id="ordner-um-fehler" role="alert"></p><div class="dlg-foot"><button type="button" class="btn" data-zu>Abbrechen</button><button class="btn primary">Umbenennen</button></div></form>`);
    const feld = $('#ordner-um'), fehler = $('#ordner-um-fehler');
    feld.value = basename(von);
    feld.oninput = () => { fehler.textContent = ''; };
    dOrdner.querySelector('form').onsubmit = async ev => {
      ev.preventDefault();
      const name = feld.value.trim(), nach = in_(dirname(von), name);
      if (nach === von) return dOrdner.close();
      if (!name || Umbenennen.VERBOTEN.test(name)) { fehler.textContent = name ? 'Dieser Name geht nicht. Verboten sind \\ / : * ? " < > | und ein Punkt am Ende.' : 'Der Name ist leer.'; return; }
      const p = await modul('liste', 'ordner_pruefe', { pfad: von, nach }).catch(e => ({ fehler: String(e) }));
      if (p.fehler) { fehler.textContent = p.fehler; return feld.select(); }
      dOrdner.close();
      ordnerBewege(von, nach, 'Ordner umbenannt', `Ordner heißt jetzt „${name}“.`);
    };
    dOrdner.showModal();
    feld.select();
  }
  dOrdner.addEventListener('click', ev => {
    if (ev.target.closest('[data-zu]')) dOrdner.close();
    const halt = ev.target.closest('[data-halt]');
    if (halt) { halt.disabled = true; modul('liste', 'ordner_abbrechen'); }
  });
  dOrdner.addEventListener('cancel', ev => { if (dOrdner.querySelector('[data-halt]')) ev.preventDefault(); });
  listen('liste-ordner', a => {
    const n = $('#ordner-lauf');
    if (!n) return;
    n.textContent = `${de(a.nr, 0)} von ${de(a.gesamt, 0)}`;
    $('#ordner-lauf-name').textContent = a.name;
    const b = dOrdner.querySelector('.bar-prog');
    b.setAttribute('aria-valuenow', Math.round(a.anteil * 100));
    b.firstElementChild.style.width = `${a.anteil * 100}%`;
  });
  function ordnerZiele(n, x, y, keyboard) {
    const von = sauber(n.pfad), los = ziel => ordnerVerschiebe(von, ziel);
    menu(x, y, [...ziele().filter(z => !drinK(z.pfad, von) && !gleicherOrdner(z.pfad, dirname(von))).slice(0, 40).map(z => ({ label: `${'   '.repeat(z.tiefe)}${z.titel}`, eigen: true, fn: () => los(z.pfad) })), '-',
      { label: 'Anderer Ordner …', fn: async () => { const z = await T.dialog.open({ directory: true }); if (z) los(z); } }], keyboard);
  }
  async function ordnerVerschiebe(von, ziel) {
    const nach = in_(ziel, basename(von)), nein = ordnerFrei(von);
    if (nein) return toast(nein, true);
    const p = await modul('liste', 'ordner_pruefe', { pfad: von, nach }).catch(e => ({ fehler: String(e) }));
    if (p.fehler) return toast(p.fehler, true);
    if (!await ask({ title: 'Ganzen Ordner verschieben?', ok: 'Verschieben', text: `„${basename(von)}“ zieht auf der Festplatte um nach „${sauber(ziel)}“, mit allem darin, auch was nicht in dieser Liste steht: ${inhaltText(p)}.${p.anderes ? ' Es geht auf ein anderes Laufwerk: Erst wird alles kopiert und verglichen, dann verschwindet der alte Ordner.' : ''} Mit Strg+Z geht es zurück.` })) return;
    ordnerBewege(von, nach, 'Ordner verschoben', `„${basename(von)}“ liegt jetzt in „${ordnerName(ziel)}“.`);
  }
  /** Bewegt den Ordner und zieht alles nach, was auf ihn zeigt. `label` leer = es war das Rückgängig. */
  async function ordnerBewege(von, nach, label, text) {
    const nein = ordnerFrei(von);
    if (nein) { meldeOder(nein, label); return false; }
    const offen = drinK(cur()?.path || '', von), warRoot = new Map(state.files.map(f => [f, f.root])), ort = Gruppen.hier().pfad;
    laeuft = true;
    if (offen) { video.pause(); video.removeAttribute('src'); video.load(); } // sonst hält die Vorschau die Datei fest
    // Auf demselben Laufwerk ist es sofort vorbei, dann lohnt kein Fenster
    const uhr = setTimeout(() => {
      if ($('dialog[open]')) return;
      fuelleFenster(`<h2 id="dlg-ordner-um-titel">Ordner wird verschoben</h2><p><span id="ordner-lauf" role="status">Es geht los …</span> <span id="ordner-lauf-name" class="hint" translate="no"></span></p><div class="bar-prog" role="progressbar" aria-label="Fortschritt" aria-valuemin="0" aria-valuemax="100"><i></i></div><p class="hint">Der alte Ordner bleibt vollständig, bis alles kopiert und verglichen ist.</p><div class="dlg-foot"><button class="btn" data-halt>Anhalten</button></div>`);
      dOrdner.showModal();
    }, 400);
    let r;
    try { r = await modul('liste', 'ordner_bewege', { pfad: von, nach }); } catch (e) {
      if (offen) loadPreview();
      toast(String(e) === 'Abgebrochen' ? 'Angehalten. Der Ordner liegt unverändert am alten Platz.' : e, String(e) !== 'Abgebrochen');
      return false;
    } finally { laeuft = false; clearTimeout(uhr); if (dOrdner.querySelector('[data-halt]')) { dOrdner.close(); fuelleFenster(''); } }
    const um = p => p && drinK(p, von) ? sauber(nach) + sauber(p).slice(sauber(von).length) : p, neu = new Set(r.ok.map(x => pathKey(x.nach))), wurzel = Gruppen.wurzelVon(nach);
    await zeigtAuf(um);
    Mediathek.wendeAn('verschieben', r.ok);
    for (const [f, root] of warRoot) if (neu.has(pathKey(f.path)) && root) f.root = drinK(root, von) ? um(root) : wurzel || sauber(nach);
    Gruppen.umgezogen(um);
    if (ort && drinK(ort, von)) Gruppen.gehe(`o|${pathKey(sauber(um(ort)))}`); // wer drinsteht, bleibt drin
    render();
    if (offen) loadPreview();
    if (r.rest) log('', `Vom alten Ordner ließ sich nicht alles löschen, der Rest liegt hier: ${r.rest}`);
    const knopf = label ? schritt(label, async () => {
      if (!await ordnerBewege(nach, von, '', '')) return;
      for (const [f, root] of warRoot) if (drinK(f.path, von)) f.root = root;
      render();
      toast(`Rückgängig: ${label}`);
    }) : null;
    if (label) toast(r.rest ? `${text} Ein Rest des alten Ordners ließ sich nicht löschen, der Ort steht im Protokoll.` : text, !!r.rest, knopf);
    return true;
  }
  const meldeOder = (text, label) => { if (label) toast(text, true); else throw text; };
  /** Einstellungen und Mediathek, die genau diesen Ordner meinen. */
  async function zeigtAuf(um) {
    for (const o of [S.out, S.app, ...state.files.map(f => f.custom?.out)]) for (const k of ['dir', 'sichern_dir']) if (o?.[k] && um(o[k]) !== o[k]) o[k] = um(o[k]);
    for (const o of S.app.watch_dirs) for (const k of ['ziel', 'weg']) if (o[k]) o[k] = um(o[k]);
    for (const f of state.files) if (f.danach && f.danach !== 'papierkorb') f.danach = um(f.danach);
    saveSettings();
    const m = await ruf('merk').catch(() => null);
    if (!m?.ordner?.some(p => um(p) !== p)) return;
    const ordner = m.ordner.map(um);
    await ruf('merke', { teile: { ordner } }).catch(e => log('Mediathek', String(e)));
    Mediathek.M.merk.ordner = ordner;
  }

  // ───────── Ausschneiden, kopieren, einfügen ─────────
  let ablage = null; // { art, l: Pfade, nr: Stand der Zwischenablage von Windows dabei }
  const zwischen = () => modul('liste', 'ablage'), nummer = () => zwischen().then(a => a.nr, () => 0);
  async function kopiere(files) {
    if (!files.length) return;
    // Von fertigen das Ergebnis, wie bisher, sonst die Datei selbst
    const l = files.flatMap(f => fertige([f]).length ? f.result.outputs : [f.path]);
    ablage = { art: 'kopieren', l };
    maleSchnitt();
    try { await invoke('copy_files', { paths: l }); if (ablage?.l === l) ablage.nr = nummer(); toast(`${l.length === 1 ? 'Datei' : `${l.length} Dateien`} kopiert. Einfügen mit Strg+V: hier in einem Ordner, im Explorer oder in Discord.`); } catch (e) { toast(e, true); }
  }
  function schneide(files) {
    const l = pfade(files), nein = belegt(l);
    if (!l.length) return;
    if (nein) return toast(nein, true);
    ablage = { art: 'verschieben', l, nr: nummer() };
    maleSchnitt();
    toast(`${l.length === 1 ? 'Datei' : `${l.length} Dateien`} ausgeschnitten. Geh in einen anderen Ordner und drück Strg+V.`);
  }
  /** `ziel` = Ordner für hier Kopiertes. `ordner` = der Ordner, in dem man wirklich steht: Nur dann ist bei Dateien von außen die Frage offen, ob sie hinein sollen. */
  async function fuegeEin(ziel, ordner = ziel) {
    let a = null;
    try { a = await zwischen(); } catch (e) { if (!ablage) return toast(e, true); }
    if (a?.pfade.length && a.nr !== await ablage?.nr) { // seitdem hat jemand etwas Neues kopiert, das gilt
      if (!a.eigen) return vonAussen(a, ordner);
      ablage = { art: 'kopieren', l: a.pfade, nr: a.nr };
      maleSchnitt();
    }
    if (!ablage) return toast('In der Zwischenablage sind keine Videos. Kopiere welche im Explorer (Strg+C) oder hier in der Liste.');
    if (!ziel) return toast('Wähle zuerst den Ordner, in den es soll.');
    const { art, l } = ablage;
    if (await bewege(l, ziel, art === 'kopieren') && art === 'verschieben') { ablage = null; maleSchnitt(); }
  }
  const dEin = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-einfuegen' });
  dEin.setAttribute('aria-labelledby', 'dlg-einfuegen-titel');
  document.body.append(dEin);
  dEin.addEventListener('click', ev => { const b = ev.target.closest('[data-ein]'); if (!b) return; dEin.close(); dEin.tu?.[b.dataset.ein]?.(); });
  /** Im Windows-Explorer kopierte oder ausgeschnittene Dateien und Ordner. */
  async function vonAussen(a, ordner) {
    const l = (await invoke('expand_paths', { paths: a.pfade, recursive: S.app.recursive }).catch(() => [])).map(x => typeof x === 'string' ? { path: x, root: '' } : x);
    if (!l.length) return toast('In der Zwischenablage sind keine Videos. Kopiere welche im Explorer (Strg+C) oder hier in der Liste.');
    if (ansichtJetzt !== 'video') zeigeAnsicht('video');
    const rein = () => addPaths(a.pfade);
    if (!ordner) return rein();
    if ($('dialog[open]')) return;
    // Ein kopierter Ordner behält Namen und Unterordner
    const wohin = new Map(l.map(({ path, root }) => {
      const oben = sauber(root || ''), name = /^[a-z]:$/i.test(oben) ? oben[0] : basename(oben);
      return [path, root ? [sauber(ordner), name, dirname(path).slice(oben.length + 1)].filter(Boolean).join('\\') : ordner];
    }));
    dEin.innerHTML = `<h2 id="dlg-einfuegen-titel">${`${nVideos(l.length)} einfügen`}</h2><p><span>Du bist im Ordner</span> <b translate="no">${esc(ordnerName(ordner))}</b></p>
      <div class="ein-wahl"><button class="btn" data-ein="liste"><b>Nur in die Liste</b><small>Die Dateien bleiben, wo sie sind.</small></button>
      <button class="btn" data-ein="ordner"><b>${a.ausgeschnitten ? 'In diesen Ordner verschieben' : 'In diesen Ordner kopieren'}</b><small>${a.ausgeschnitten ? 'Auf der Festplatte: Sie ziehen hierher um.' : 'Auf der Festplatte: Hier entsteht eine Kopie.'}${l.some(x => x.root) ? ' Aus Ordnern kommen nur die Videos mit.' : ''}</small></button></div>
      <div class="dlg-foot"><button class="btn" data-ein="nichts">Abbrechen</button></div>`;
    dEin.tu = { liste: rein, ordner: () => bewege(l.map(x => x.path), ordner, !a.ausgeschnitten, true, p => wohin.get(p)) };
    dEin.showModal();
    dEin.querySelector('[data-ein=liste]').focus();
  }
  /** Ausgeschnittenes steht blass da, wie im Explorer. */
  function maleSchnitt() {
    const k = new Set(ablage?.art === 'verschieben' ? ablage.l.map(pathKey) : []);
    for (const f of state.files) f.schnitt = k.has(pathKey(f.path)) || undefined;
    renderQueue();
  }

  // ───────── Aktualisieren ─────────
  /** Neue Videos holen, verschwundene austragen. `n` = nur dieser Ordner. Was in dieser Sitzung von Hand herausgenommen wurde, bleibt draußen. */
  async function aktualisiere(n = null) {
    if (aktualisiere.an) return;
    aktualisiere.an = true;
    try {
      const teil = n ? Gruppen.dateien(n) : state.files, oben = n?.pfad ? [sauber(n.pfad)] : [...new Set(state.files.map(f => f.root).filter(Boolean).map(sauber))];
      toast('Ordner werden gelesen …');
      const da = new Set((await ruf('nur_ordner', { pfade: [...new Set([...oben, ...teil.map(f => dirname(f.path) + '\\')])] })).map(p => pathKey(sauber(p)))); // fehlt der ganze Ordner, ist vielleicht nur das Laufwerk ab
      const gefunden = oben.some(p => da.has(pathKey(p))) ? (await invoke('expand_paths', { paths: oben.filter(p => da.has(pathKey(p))), recursive: S.app.recursive })).map(x => x.path ?? x) : [];
      const hier = new Set(gefunden.map(pathKey)), weg = [];
      for (const f of teil) if (f.status !== 'running' && !hier.has(pathKey(f.path)) && da.has(pathKey(dirname(f.path))) && !await invoke('file_exists', { path: f.path })) weg.push(f);
      const neu = gefunden.filter(p => !Gruppen.gesehen(p) && !isOwnOutput(p)), vorher = new Set(state.files);
      if (weg.length) { mark('Verschwundene Dateien ausgetragen'); Gruppen.merkeOrdner(weg.map(f => dirname(f.path))); const s = new Set(weg); entferne(f => s.has(f)); }
      if (neu.length) await addPaths(neu, null, false, p => Gruppen.wurzelVon(p) || dirname(p));
      const dazu = state.files.filter(f => !vorher.has(f)).length, eins = !dazu !== !weg.length;
      toast(dazu || weg.length ? [dazu && `${dazu} neu`, weg.length && `${weg.length} nicht mehr da`].filter(Boolean).join(' · ') : 'Alles auf dem neuesten Stand.', false, eins ? { label: 'Rückgängig', fn: undo } : null);
    } catch (e) { toast(e, true); } finally { aktualisiere.an = false; }
  }

  // ───────── Öffnen, Menüs ─────────
  const oeffne = f => invoke('open_file', { path: fertige([f]).length ? f.result.outputs[0] : f.path });
  /** Ordner als Ziele: die aus der Liste, die man gerade sieht. Überall sonst dazu die überwachten und die der Mediathek. */
  function ziele() {
    const liste = ansichtJetzt === 'video' ? Gruppen.knoten().filter(n => n.pfad) : ansichtJetzt === 'groesse' ? Norm.alleKnoten(GroesseListe.liste.baum()).map(n => ({ pfad: n.pfad, titel: n.name, tiefe: n.tiefe })) : [];
    if (liste.length) return liste;
    return [...new Map([...S.app.watch_dirs.map(o => o.pfad), ...Mediathek.M.merk.ordner, ...state.files.map(f => f.root).filter(Boolean)].map(p => [pathKey(sauber(p)), { pfad: sauber(p), titel: ordnerName(p), tiefe: 0 }])).values()];
  }
  function zielMenu(files, kopie, x, y, keyboard) {
    const l = pfade(files);
    menu(x, y, [
      ...ziele().filter(n => kopie || l.some(p => !gleicherOrdner(dirname(p), n.pfad))).slice(0, 40).map(n => ({ label: `${'   '.repeat(n.tiefe)}${n.titel}`, eigen: true, fn: () => bewege(l, n.pfad, kopie) })), '-',
      !kopie && { label: 'In einen neuen Ordner …', fn: () => neuerOrdner(dirname(files[0].path), files) },
      { label: 'Anderer Ordner …', fn: async () => { const z = await T.dialog.open({ directory: true }); if (z) bewege(l, z, kopie); } },
    ], keyboard);
  }
  /** Einträge fürs Rechtsklickmenü. Eigener Block, getrennt von allem, was nur die Liste betrifft. */
  function eintraege(files, x, y, keyboard) {
    const l = pfade(files);
    return [
      { label: 'Verschieben nach …', fn: () => zielMenu(files, false, x, y, keyboard) },
      { label: 'Kopieren nach …', fn: () => zielMenu(files, true, x, y, keyboard) },
      { label: 'Ausschneiden (Strg+X)', fn: () => schneide(files) },
      { label: 'Kopieren (Strg+C)', fn: () => kopiere(files) },
      { label: l.length === 1 ? 'Datei in den Papierkorb …' : `${l.length} Dateien in den Papierkorb …`, off: files.some(f => f.status === 'running'), danger: true, fn: () => papierkorb(files) },
    ];
  }

  // ───────── Ziehen auf einen Ordner ─────────
  const hinweis = Object.assign(document.createElement('div'), { className: 'zieh-hinweis', hidden: true });
  hinweis.translate = false;
  document.body.append(hinweis);
  /** Liegt der Zeiger beim Ziehen über einem Ordner (Überschrift, Pfadleiste, Ordnerzeile aus norm.js), in dem die Dateien nicht schon liegen? Dann dessen Pfad. `immer` = der Hinweis steht auch ohne Ziel neben dem Zeiger. */
  function zielUnter(ev, files, immer = false) {
    const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.q-kopf, #q-pfad [data-k]'), k = el && (el.dataset.k ?? el.parentElement.dataset.k), zeile = el?.querySelector('[data-pfad]'), n = k ? Gruppen.finde(k) : zeile ? { pfad: zeile.dataset.pfad, titel: ordnerName(zeile.dataset.pfad) } : null;
    document.querySelectorAll('.ziel').forEach(x => x !== el && x.classList.remove('ziel'));
    const gut = n?.pfad && (ev.ctrlKey || files.some(f => !gleicherOrdner(dirname(f.path), n.pfad)));
    hinweis.hidden = !gut && !immer;
    if (!gut) el?.classList.remove('ziel');
    if (hinweis.hidden) return '';
    if (gut) el.classList.add('ziel');
    hinweis.textContent = Sprache.t(gut ? `${nVideos(pfade(files).length)} nach „${n.titel}“ ${ev.ctrlKey ? 'kopieren' : 'verschieben'}` : nVideos(pfade(files).length));
    hinweis.style.left = `${Math.min(ev.clientX + 14, innerWidth - hinweis.offsetWidth - 8)}px`;
    hinweis.style.top = `${Math.min(ev.clientY + 16, innerHeight - 40)}px`;
    return gut ? n.pfad : '';
  }
  const ziehenAus = () => { hinweis.hidden = true; document.querySelectorAll('.ziel').forEach(x => x.classList.remove('ziel')); };

  Palette.quelle(() => {
    const l = many() ? picked() : cur() ? [cur()] : [], h = Gruppen.hier();
    return ansichtJetzt !== 'video' ? [] : [
      ...state.files.length ? [{ gruppe: 'Warteschlange', text: 'Ordner aktualisieren', auch: 'neu einlesen Explorer', taste: 'F5', fn: () => aktualisiere(h.k ? h : null) }] : [],
      ...h.pfad ? [{ gruppe: 'Warteschlange', text: 'Neuer Ordner …', auch: 'anlegen Verzeichnis', fn: () => neuerOrdner(h.pfad) }] : [],
      ...l.length ? [{ gruppe: 'Warteschlange', text: 'Dateien verschieben nach …', auch: 'Ordner', fn: () => zielMenu(l, false, innerWidth / 3, 120, true) }, { gruppe: 'Warteschlange', text: 'Dateien kopieren nach …', auch: 'Ordner', fn: () => zielMenu(l, true, innerWidth / 3, 120, true) },
        { gruppe: 'Warteschlange', text: 'Dateien in den Papierkorb …', auch: 'löschen', fn: () => papierkorb(l) }] : [],
      ...l.length > 1 ? [{ gruppe: 'Warteschlange', text: 'Dateien umbenennen …', auch: 'Namen ändern Muster mehrere', taste: Kuerzel.zeige('umbenennen'), fn: () => umbenenne(l) }] : [],
      ...h.pfad ? [{ gruppe: 'Warteschlange', text: 'Diesen Ordner umbenennen …', auch: 'Verzeichnis Name', fn: () => benenneOrdner(h) }, { gruppe: 'Warteschlange', text: 'Diesen Ordner verschieben nach …', auch: 'Verzeichnis Laufwerk', fn: () => ordnerZiele(h, innerWidth / 3, 120, true) }] : [],
      { gruppe: 'Warteschlange', text: 'Aus der Zwischenablage einfügen', auch: 'Explorer kopierte Dateien einreihen', taste: 'Strg V', fn: () => fuegeEin(h.pfad || '') },
    ];
  });
  return { bewege, papierkorb, umbenenne, benenneOrdner, ordnerZiele, ordnerVerschiebe, ordnerBewege, neuerOrdner, kopiere, schneide, fuegeEin, aktualisiere, oeffne, eintraege, zielMenu, zielUnter, ziehenAus, schritt, nimmZurueck, get ablage() { return ablage; } };
})();
