// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Dateien aus der Warteschlange heraus wirklich verwalten: verschieben, kopieren, umbenennen, einfügen, ganze Ordner, Papierkorb, aktualisieren.
// Bewegt wird mit den geprüften Befehlen der Mediathek (src/mediathek/dateien.rs): Vorhandenes wird nie überschrieben, alles lässt sich zurücknehmen.
// Ganze Ordner bewegt src/liste/ordner.rs, was im Windows-Explorer kopiert wurde, liest src/win.rs → ablage_lesen().
// Nicht verwechseln: „Aus der Liste nehmen“ (Entf) lässt die Videos liegen und steht in auswahl.js und gruppen.js.
'use strict';
const Files = (() => {
  const call = (command, a) => callModule('mediathek', command, a), nVideos = n => `${n} ${n === 1 ? 'Video' : 'Videos'}`;
  const noSlash = p => p.replace(/[\\/]+$/, ''), joinPath = (dir, name) => `${noSlash(dir)}\\${name}`, sameFolder = (a, b) => pathKey(noSlash(a)) === pathKey(noSlash(b));
  const folderName = p => basename(noSlash(p)) || p;
  /** Jede Datei nur einmal, auch wenn sie mit mehreren Fassungen in der Liste steht. */
  const uniquePaths = files => [...new Map(files.map(f => [pathKey(f.path), f.path])).values()];
  let running = false;
  /** Warum es gerade nicht geht; '' = geht. */
  function blocked(l) {
    const k = new Set(l.map(pathKey)), f = state.files.find(f => f.status === 'running' && k.has(pathKey(f.path)));
    return running ? 'Es werden gerade schon Dateien verschoben oder kopiert.' : f ? `„${f.info.name}“ wird gerade verarbeitet. Danach geht es.` : state.probe || extra.current ? 'Erst wenn der laufende Durchgang fertig ist.' : '';
  }

  // ───────── Rückgängig: derselbe Schritt für Strg+Z und den Knopf in der Meldung ─────────
  function step(label, undoFn) {
    const s = { label, datei: undoFn };
    steps.undo.push(s);
    steps.redo = [];
    paintUndo();
    return { label: 'Rückgängig', fn: () => undoFiles(s) };
  }
  async function undoFiles(s) {
    const i = steps.undo.indexOf(s);
    if (i < 0) return toast('Das ist schon rückgängig gemacht.');
    steps.undo.splice(i, 1);
    paintUndo();
    try { await s.datei(); } catch (e) { toast(e, true); }
  }
  async function callUndo(id) {
    const r = await call('rueckgaengig', { id });
    for (const f of r.fehler) log(basename(f.von || ''), f.text);
    return r;
  }
  const afterUndo = (s, r) => toast(r.fehler.length ? `Nicht alles ließ sich zurücknehmen: ${r.fehler[0].text}` : `Rückgängig: ${s}`, r.fehler.length > 0);

  // ───────── Verschieben und kopieren ─────────
  const KEY_ASKED = 'gpu2pass.liste_dateien.v1';
  /** Beim ersten Mal erklären, dass es hier um die Dateien selbst geht. */
  async function agreed(n, target) {
    if (load(KEY_ASKED)) return true;
    if (!await ask({ title: 'Dateien wirklich verschieben?', text: `Auf der Festplatte, nicht nur in dieser Liste: ${nVideos(n)} → „${folderName(target)}“. Mit Strg+Z geht es zurück. Diese Frage kommt nur einmal.`, ok: 'Verschieben' })) return false;
    store(KEY_ASKED, 1);
    return true;
  }
  async function freeName(from, target, taken) {
    for (let i = 2; i < 200; i++) {
      const p = joinPath(target, `${stem(from)} (${i})${basename(from).slice(stem(from).length)}`);
      if (!taken.has(pathKey(p)) && !await invoke('file_exists', { path: p })) return p;
    }
    return null;
  }
  /** `l` = Pfade. `zielVon` = Ordner je Datei, wenn eingefügte Ordner ihre Unterordner behalten. Liefert, wie viele Videos am Ziel angekommen sind. */
  async function move(l, target, copy = false, noAsking = false, targetOf = () => target) {
    if (!copy) l = l.filter(p => !sameFolder(dirname(p), targetOf(p)));
    if (!l.length) return toast('Das liegt schon in diesem Ordner.'), 0;
    const no = blocked(copy ? [] : l);
    if (no) return toast(no, true), 0;
    if (!copy && !noAsking && !await agreed(l.length, target)) return 0;
    const kind = copy ? 'kopieren' : 'verschieben', inQueue = currentArea === 'video';
    running = true;
    let r, bad;
    try {
      let p = await call('pruefe', { art: kind, paare: l.map(from => ({ von: from, nach: joinPath(targetOf(from), basename(from)) })) });
      if (copy && p.paare.some(x => x.fehler)) { // gibt es den Namen dort schon, bekommt die Kopie eine Nummer
        const taken = new Set(p.paare.map(x => pathKey(x.nach))), pairs = [];
        for (const x of p.paare) {
          const to = x.fehler ? await freeName(x.von, targetOf(x.von), taken) || x.nach : x.nach;
          taken.add(pathKey(to));
          pairs.push({ von: x.von, nach: to });
        }
        p = await call('pruefe', { art: kind, paare: pairs });
      }
      if (p.voll) throw `Auf ${p.voll.laufwerk.toUpperCase()} ist nicht genug Platz: gebraucht werden ${fmtBytes(p.voll.braucht)}, frei sind ${fmtBytes(p.voll.frei)}.`;
      bad = p.paare.filter(x => x.fehler);
      const good = p.paare.filter(x => !x.fehler && !x.gleich);
      if (!good.length) throw bad[0]?.fehler || 'Hier gibt es nichts zu tun.';
      if (!copy && good.some(x => pathKey(x.von) === pathKey(cur()?.path || ''))) video.pause();
      toast(copy ? 'Dateien werden kopiert …' : 'Dateien werden verschoben …', false, { label: 'Anhalten', fn: () => call('abbrechen') });
      r = await call('ausfuehren', { art: kind, titel: copy ? 'Kopieren' : 'Verschieben', paare: good.flatMap(x => [{ von: x.von, nach: x.nach }, ...x.dazu]) });
      r.videos = r.ok.filter(x => good.some(g => g.nach === x.nach));
    } catch (e) { toast(e, true); return 0; } finally { running = false; }
    for (const f of [...bad.map(x => ({ von: x.von, text: x.fehler })), ...r.fehler]) log(basename(f.von), f.text);
    const n = r.videos.length, destination = folderName(target), root = Groups.rootOf(target) || target;
    if (!n) return toast(r.fehler[0]?.text || 'Es wurde nichts verschoben.', true), 0;
    let button;
    if (copy) {
      Library.applyMoves('kopieren', r.ok);
      if (inQueue) await addPaths(r.videos.map(x => x.nach), r.videos.map(x => ({ path: x.nach, root: root }))); else changedElsewhere();
      button = step('Dateien kopiert', async () => {
        const u = await callUndo(r.id), gone = new Set(u.ok.map(x => pathKey(x.von)));
        for (const k of gone) Library.M.da.delete(k);
        removeEntries(f => gone.has(pathKey(f.path)));
        afterUndo('Dateien kopiert', u);
      });
    } else {
      const old = new Map(state.files.map(f => [f, f.root]));
      Groups.keepFolders(r.videos.map(x => dirname(x.von))); // leer gewordene Ordner bleiben zu sehen
      Library.applyMoves('verschieben', r.ok);
      const next = new Set(r.videos.map(x => pathKey(x.nach)));
      for (const f of state.files) if (next.has(pathKey(f.path))) f.root = root;
      const here = new Set(state.files.map(f => pathKey(f.path))), foreign = r.videos.map(x => x.nach).filter(p => !here.has(pathKey(p))); // kamen von außen und waren nicht in der Liste
      if (!inQueue) { foreign.length = 0; changedElsewhere(); }
      if (foreign.length) await addPaths(foreign, foreign.map(path => ({ path, root: root })));
      button = step('Dateien verschoben', async () => {
        const u = await callUndo(r.id), gone = new Set(foreign.map(pathKey)), undoFn = new Set(u.ok.map(x => pathKey(x.von)));
        if (foreign.length) removeEntries(f => gone.has(pathKey(f.path)) && undoFn.has(pathKey(f.path)));
        Library.applyMoves('verschieben', u.ok);
        for (const [f, root] of old) if (u.ok.some(x => pathKey(x.nach) === pathKey(f.path))) f.root = root;
        render();
        afterUndo('Dateien verschoben', u);
      });
      render();
    }
    const notDone = bad.length + r.fehler.length;
    toast(`${nVideos(n)} nach „${destination}“ ${copy ? 'kopiert' : 'verschoben'}${r.abgebrochen ? ', dann angehalten' : ''}.${notDone ? ` ${notDone} nicht: ${bad[0]?.fehler || r.fehler[0].text}` : ''}`, notDone > 0, button);
    return n;
  }
  /** Die Dateien haben sich außerhalb der Warteschlange geändert: Bereiche, die Ordner zeigen, lesen neu. */
  function changedElsewhere() { FolderVideos.stale(); if (Library.M.geladen) Library.scan(); }
  /** Einträge aus der Liste nehmen, ohne eigenen Schritt. */
  function removeEntries(gone) {
    const i = state.files.indexOf(cur());
    state.files = state.files.filter(f => !gone(f));
    if (cur()) render(); else nextSel(Math.max(0, i));
  }

  // ───────── Papierkorb ─────────
  async function toTrash(files) {
    const l = uniquePaths(files), no = blocked(l);
    if (!l.length) return;
    if (no) return toast(no, true);
    const sum = fmtBytes([...new Map(files.map(f => [pathKey(f.path), f.info.size])).values()].reduce((a, b) => a + b, 0));
    if (!await ask({ title: l.length === 1 ? 'Datei in den Papierkorb legen?' : `${l.length} Dateien in den Papierkorb legen?`, ok: 'In den Papierkorb', bad: true, careful: true,
      text: `${l.length === 1 ? `„${basename(l[0])}“ (${sum}) kommt in den Papierkorb von Windows und ist dann nicht nur aus dieser Liste weg.` : `${nVideos(l.length)} (${sum}) kommen in den Papierkorb von Windows und sind dann nicht nur aus dieser Liste weg.`} Mit Strg+Z kommt alles zurück.` })) return;
    running = true;
    let r;
    try { if (l.some(p => pathKey(p) === pathKey(cur()?.path || ''))) { video.pause(); video.removeAttribute('src'); video.load(); } r = await call('papierkorb', { pfade: l }); } catch (e) { loadPreview(); return toast(e, true); } finally { running = false; }
    const gone = new Set(r.ok.map(pathKey)), before = [...state.files];
    for (const f of r.fehler) log(basename(f.von), f.text);
    for (const k of gone) Library.M.da.delete(k);
    if (!gone.has(pathKey(cur()?.path || ''))) loadPreview();
    if (!gone.size) return toast(r.fehler[0]?.text || 'Die Datei ließ sich nicht in den Papierkorb legen.', true);
    Groups.keepFolders(r.ok.map(dirname));
    removeEntries(f => gone.has(pathKey(f.path)));
    const restoreIn = SizeList.removed(gone);
    FolderVideos.stale();
    const button = step('Dateien in den Papierkorb gelegt', async () => {
      const u = await callUndo(r.id);
      if (u.ok.length) restoreIn?.();
      const have = new Set(u.ok.map(x => pathKey(x.nach))), now = new Set(state.files);
      state.files = [...before.filter(f => now.has(f) || have.has(pathKey(f.path))), ...state.files.filter(f => !before.includes(f))]; // wieder an ihre alten Plätze
      for (const f of state.files) if (f.status === 'queued' && !working()) f.status = 'ready';
      changedElsewhere();
      if (cur()) render(); else nextSel(0);
      afterUndo('Dateien in den Papierkorb gelegt', u);
    });
    toast(`${gone.size === 1 ? 'Ein Video liegt im Papierkorb.' : `${gone.size} Videos liegen im Papierkorb.`}${r.fehler.length ? ` ${r.fehler.length} nicht: ${r.fehler[0].text}` : ''}`, r.fehler.length > 0, button);
  }

  // ───────── Neuer Ordner ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-ordner' });
  d.setAttribute('aria-labelledby', 'dlg-ordner-titel');
  d.innerHTML = `<form><h2 id="dlg-ordner-titel">Neuer Ordner</h2><p class="hint" id="ordner-wo"></p><div class="name-feld"><input type="text" id="ordner-name" maxlength="200" spellcheck="false" autocomplete="off" aria-label="Name des Ordners" aria-describedby="ordner-fehler"></div>
    <p class="hint warnt" id="ordner-fehler" role="alert"></p><div class="dlg-foot"><button type="button" class="btn" data-zu>Abbrechen</button><button class="btn primary">Anlegen</button></div></form>`;
  document.body.append(d);
  let pendingIn = null;
  /** `files` = diese Dateien wandern gleich hinein. */
  function newFolder(parentDir, files = []) {
    if (!parentDir || $('dialog[open]')) return;
    const no = files.length ? blocked(uniquePaths(files)) : '';
    if (no) return toast(no, true);
    pendingIn = { oben: noSlash(parentDir), files };
    $('#ordner-wo').innerHTML = `${files.length ? `<span>${nVideos(files.length)}</span> · ` : ''}<span>in</span> <b translate="no">${esc(parentDir)}</b>`;
    $('#ordner-name').value = Language.t('Neuer Ordner');
    $('#ordner-fehler').textContent = '';
    d.showModal();
    $('#ordner-name').select();
  }
  d.addEventListener('click', ev => { if (ev.target.closest('[data-zu]')) d.close(); });
  d.querySelector('input').addEventListener('input', () => { $('#ordner-fehler').textContent = ''; });
  d.querySelector('form').addEventListener('submit', async ev => {
    ev.preventDefault();
    const name = $('#ordner-name').value.trim(), { oben: parentDir, files } = pendingIn, path = joinPath(parentDir, name);
    if (!name || Rename.FORBIDDEN.test(name)) { $('#ordner-fehler').textContent = name ? 'Dieser Name geht nicht. Verboten sind \\ / : * ? " < > | und ein Punkt am Ende.' : 'Der Name ist leer.'; return; }
    try {
      if (files.length) { d.close(); return void await move(uniquePaths(files), path); }
      await callModule('liste', 'neuer_ordner', { pfad: path });
    } catch (e) { $('#ordner-fehler').textContent = String(e); return; }
    d.close();
    Groups.keepFolders([path]);
    render();
    toast(`Ordner „${name}“ angelegt.`, false, step('Ordner angelegt', async () => { await callModule('liste', 'ordner_weg', { pfad: path }); Groups.forgetFolders(path); render(); toast('Rückgängig: Ordner angelegt'); }));
  });

  // ───────── Umbenennen: eine Datei, mehrere (Fenster der Mediathek mit Muster und Vorschau) oder der Ordner mit dem Fokus ─────────
  async function rename(files) {
    const l = [...new Map(files.map(f => [pathKey(f.path), f])).values()];
    if (l.length < 2) return l[0] && Rename.open(l[0].path);
    const no = blocked(l.map(f => f.path));
    if (no || $('dialog[open]')) return no && toast(no, true);
    if (l.some(f => Groups.time(f) === undefined)) { toast('Aufnahmezeiten werden gelesen …'); await Groups.readTimes(); }
    const roots = new Set(state.files.map(f => f.root).filter(Boolean).map(p => pathKey(noSlash(p))));
    Library.plan('umbenennen', l.map(f => {
      const i = f.info, folder = dirname(f.path), turned = i.rotation % 180;
      return { p: f.path, key: pathKey(f.path), name: i.name, ordner: folder, okey: pathKey(folder), t: Groups.time(f) || Date.now(), i, d: i.duration, s: i.size, b: turned ? i.height : i.width, h: turned ? i.width : i.height, spiel: Library.gameOf(stem(f.path), folder, roots) };
    }), (r, text) => {
      for (const f of r.fehler) log(basename(f.von), f.text);
      toast(`${text}${r.fehler.length ? ` ${r.fehler.length} nicht: ${r.fehler[0].text}` : ''}`, r.fehler.length > 0, r.ok.length ? step('Dateien umbenannt', () => Library.undoStep(r.id)) : null);
    });
  }
  Shortcuts.ACTIONS.find(a => a.id === 'umbenennen').fn = () => {
    const n = Groups.find(document.activeElement?.closest?.('.q-kopf')?.parentElement.dataset.k);
    if (n) { if (n.pfad) renameFolder(n); return; }
    rename(many() ? picked() : cur() ? [cur()] : []);
  };

  // ───────── Ganze Ordner umbenennen und verschieben ─────────
  const insideOf = (p, parentDir) => { const k = pathKey(noSlash(p)), o = pathKey(noSlash(parentDir)); return k === o || k.startsWith(`${o}\\`); };
  const folderDlg = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-ordner-um' });
  folderDlg.setAttribute('aria-labelledby', 'dlg-ordner-um-titel');
  document.body.append(folderDlg);
  /** Inhalt des Fensters wechseln. Eine Meldung, die gerade darin hängt, kommt vorher heraus. */
  const fillWindow = html => { const t = $('#toast'); if (folderDlg.contains(t)) document.body.append(t); folderDlg.innerHTML = html; };
  const folderBlocked = from => blocked(state.files.filter(f => insideOf(f.path, from)).map(f => f.path))
    || (S.app.watch_dirs.some(o => insideOf(o.pfad, from)) ? `„${folderName(from)}“ wird überwacht, und ein anderes Programm legt dort Aufnahmen ab. Nimm ihn erst im Bereich „Überwachen“ heraus.` : '');
  const contentText = p => `${fmtNum(p.dateien, 0)} ${p.dateien === 1 ? 'Datei' : 'Dateien'}, ${fmtBytes(p.bytes)}`;
  /** Fenster zum Umbenennen. Der Name wird erst auf der Platte geändert, wenn Windows ihn dort sicher nimmt. */
  function renameFolder(n) {
    const from = noSlash(n.pfad), no = folderBlocked(from);
    if (no || $('dialog[open]')) return no && toast(no, true);
    fillWindow(`<form><h2 id="dlg-ordner-um-titel">Ordner umbenennen</h2><p class="hint">Auf der Festplatte, nicht nur in dieser Liste. Alles darin bleibt, wie es ist.</p><div class="name-feld"><input type="text" id="ordner-um" maxlength="200" spellcheck="false" autocomplete="off" aria-label="Name des Ordners" aria-describedby="ordner-um-fehler"></div>
      <p class="hint warnt" id="ordner-um-fehler" role="alert"></p><div class="dlg-foot"><button type="button" class="btn" data-zu>Abbrechen</button><button class="btn primary">Umbenennen</button></div></form>`);
    const field = $('#ordner-um'), error = $('#ordner-um-fehler');
    field.value = basename(from);
    field.oninput = () => { error.textContent = ''; };
    folderDlg.querySelector('form').onsubmit = async ev => {
      ev.preventDefault();
      const name = field.value.trim(), to = joinPath(dirname(from), name);
      if (to === from) return folderDlg.close();
      if (!name || Rename.FORBIDDEN.test(name)) { error.textContent = name ? 'Dieser Name geht nicht. Verboten sind \\ / : * ? " < > | und ein Punkt am Ende.' : 'Der Name ist leer.'; return; }
      const p = await callModule('liste', 'ordner_pruefe', { pfad: from, nach: to }).catch(e => ({ fehler: String(e) }));
      if (p.fehler) { error.textContent = p.fehler; return field.select(); }
      folderDlg.close();
      moveFolder(from, to, 'Ordner umbenannt', `Ordner heißt jetzt „${name}“.`);
    };
    folderDlg.showModal();
    field.select();
  }
  folderDlg.addEventListener('click', ev => {
    if (ev.target.closest('[data-zu]')) folderDlg.close();
    const halt = ev.target.closest('[data-halt]');
    if (halt) { halt.disabled = true; callModule('liste', 'ordner_abbrechen'); }
  });
  folderDlg.addEventListener('cancel', ev => { if (folderDlg.querySelector('[data-halt]')) ev.preventDefault(); });
  listen('liste-ordner', a => {
    const n = $('#ordner-lauf');
    if (!n) return;
    n.textContent = `${fmtNum(a.nr, 0)} von ${fmtNum(a.gesamt, 0)}`;
    $('#ordner-lauf-name').textContent = a.name;
    const b = folderDlg.querySelector('.bar-prog');
    b.setAttribute('aria-valuenow', Math.round(a.anteil * 100));
    b.firstElementChild.style.width = `${a.anteil * 100}%`;
  });
  function folderTargets(n, x, y, keyboard) {
    const from = noSlash(n.pfad), go = target => relocateFolder(from, target);
    menu(x, y, [...targets().filter(z => !insideOf(z.pfad, from) && !sameFolder(z.pfad, dirname(from))).slice(0, 40).map(z => ({ label: `${'   '.repeat(z.tiefe)}${z.titel}`, eigen: true, fn: () => go(z.pfad) })), '-',
      { label: 'Anderer Ordner …', fn: async () => { const z = await T.dialog.open({ directory: true }); if (z) go(z); } }], keyboard);
  }
  async function relocateFolder(from, target) {
    const to = joinPath(target, basename(from)), no = folderBlocked(from);
    if (no) return toast(no, true);
    const p = await callModule('liste', 'ordner_pruefe', { pfad: from, nach: to }).catch(e => ({ fehler: String(e) }));
    if (p.fehler) return toast(p.fehler, true);
    if (!await ask({ title: 'Ganzen Ordner verschieben?', ok: 'Verschieben', text: `„${basename(from)}“ zieht auf der Festplatte um nach „${noSlash(target)}“, mit allem darin, auch was nicht in dieser Liste steht: ${contentText(p)}.${p.anderes ? ' Es geht auf ein anderes Laufwerk: Erst wird alles kopiert und verglichen, dann verschwindet der alte Ordner.' : ''} Mit Strg+Z geht es zurück.` })) return;
    moveFolder(from, to, 'Ordner verschoben', `„${basename(from)}“ liegt jetzt in „${folderName(target)}“.`);
  }
  /** Bewegt den Ordner und zieht alles nach, was auf ihn zeigt. `label` leer = es war das Rückgängig. */
  async function moveFolder(from, to, label, text) {
    const no = folderBlocked(from);
    if (no) { reportOr(no, label); return false; }
    const pending = insideOf(cur()?.path || '', from), rootWas = new Map(state.files.map(f => [f, f.root])), place = Groups.here().pfad;
    running = true;
    if (pending) { video.pause(); video.removeAttribute('src'); video.load(); } // sonst hält die Vorschau die Datei fest
    // Auf demselben Laufwerk ist es sofort vorbei, dann lohnt kein Fenster
    const timer = setTimeout(() => {
      if ($('dialog[open]')) return;
      fillWindow(`<h2 id="dlg-ordner-um-titel">Ordner wird verschoben</h2><p><span id="ordner-lauf" role="status">Es geht los …</span> <span id="ordner-lauf-name" class="hint" translate="no"></span></p><div class="bar-prog" role="progressbar" aria-label="Fortschritt" aria-valuemin="0" aria-valuemax="100"><i></i></div><p class="hint">Der alte Ordner bleibt vollständig, bis alles kopiert und verglichen ist.</p><div class="dlg-foot"><button class="btn" data-halt>Anhalten</button></div>`);
      folderDlg.showModal();
    }, 400);
    let r;
    try { r = await callModule('liste', 'ordner_bewege', { pfad: from, nach: to }); } catch (e) {
      if (pending) loadPreview();
      toast(String(e) === 'Abgebrochen' ? 'Angehalten. Der Ordner liegt unverändert am alten Platz.' : e, String(e) !== 'Abgebrochen');
      return false;
    } finally { running = false; clearTimeout(timer); if (folderDlg.querySelector('[data-halt]')) { folderDlg.close(); fillWindow(''); } }
    const by = p => p && insideOf(p, from) ? noSlash(to) + noSlash(p).slice(noSlash(from).length) : p, next = new Set(r.ok.map(x => pathKey(x.nach))), rootPart = Groups.rootOf(to);
    await repoint(by);
    Library.applyMoves('verschieben', r.ok);
    for (const [f, root] of rootWas) if (next.has(pathKey(f.path)) && root) f.root = insideOf(root, from) ? by(root) : rootPart || noSlash(to);
    Groups.relocated(by);
    if (place && insideOf(place, from)) Groups.goTo(`o|${pathKey(noSlash(by(place)))}`); // wer drinsteht, bleibt drin
    render();
    if (pending) loadPreview();
    if (r.rest) log('', `Vom alten Ordner ließ sich nicht alles löschen, der Rest liegt hier: ${r.rest}`);
    const button = label ? step(label, async () => {
      if (!await moveFolder(to, from, '', '')) return;
      for (const [f, root] of rootWas) if (insideOf(f.path, from)) f.root = root;
      render();
      toast(`Rückgängig: ${label}`);
    }) : null;
    if (label) toast(r.rest ? `${text} Ein Rest des alten Ordners ließ sich nicht löschen, der Ort steht im Protokoll.` : text, !!r.rest, button);
    return true;
  }
  const reportOr = (text, label) => { if (label) toast(text, true); else throw text; };
  /** Einstellungen und Mediathek, die genau diesen Ordner meinen. */
  async function repoint(by) {
    for (const o of [S.out, S.app, ...state.files.map(f => f.custom?.out)]) for (const k of ['dir', 'sichern_dir']) if (o?.[k] && by(o[k]) !== o[k]) o[k] = by(o[k]);
    for (const o of S.app.watch_dirs) for (const k of ['ziel', 'weg']) if (o[k]) o[k] = by(o[k]);
    for (const f of state.files) if (f.danach && f.danach !== 'papierkorb') f.danach = by(f.danach);
    saveSettings();
    const m = await call('merk').catch(() => null);
    if (!m?.ordner?.some(p => by(p) !== p)) return;
    const folder = m.ordner.map(by);
    await call('merke', { teile: { ordner: folder } }).catch(e => log('Mediathek', String(e)));
    Library.M.merk.ordner = folder;
  }

  // ───────── Ausschneiden, kopieren, einfügen ─────────
  let clip = null; // { art, l: Pfade, nr: Stand der Zwischenablage von Windows dabei }
  const between = () => callModule('liste', 'ablage'), nextNumber = () => between().then(a => a.nr, () => 0);
  async function copyFiles(files) {
    if (!files.length) return;
    // Von fertigen das Ergebnis, wie bisher, sonst die Datei selbst
    const l = files.flatMap(f => finishedFiles([f]).length ? f.result.outputs : [f.path]);
    clip = { art: 'kopieren', l };
    paintCut();
    try { await invoke('copy_files', { paths: l }); if (clip?.l === l) clip.nr = nextNumber(); toast(`${l.length === 1 ? 'Datei' : `${l.length} Dateien`} kopiert. Einfügen mit Strg+V: hier in einem Ordner, im Explorer oder in Discord.`); } catch (e) { toast(e, true); }
  }
  function cut(files) {
    const l = uniquePaths(files), no = blocked(l);
    if (!l.length) return;
    if (no) return toast(no, true);
    clip = { art: 'verschieben', l, nr: nextNumber() };
    paintCut();
    toast(`${l.length === 1 ? 'Datei' : `${l.length} Dateien`} ausgeschnitten. Geh in einen anderen Ordner und drück Strg+V.`);
  }
  /** `ziel` = Ordner für hier Kopiertes. `ordner` = der Ordner, in dem man wirklich steht: Nur dann ist bei Dateien von außen die Frage offen, ob sie hinein sollen. */
  async function paste(target, folder = target) {
    let a = null;
    try { a = await between(); } catch (e) { if (!clip) return toast(e, true); }
    if (a?.pfade.length && a.nr !== await clip?.nr) { // seitdem hat jemand etwas Neues kopiert, das gilt
      if (!a.eigen) return fromOutside(a, folder);
      clip = { art: 'kopieren', l: a.pfade, nr: a.nr };
      paintCut();
    }
    if (!clip) return toast('In der Zwischenablage sind keine Videos. Kopiere welche im Explorer (Strg+C) oder hier in der Liste.');
    if (!target) return toast('Wähle zuerst den Ordner, in den es soll.');
    const { art: kind, l } = clip;
    if (await move(l, target, kind === 'kopieren') && kind === 'verschieben') { clip = null; paintCut(); }
  }
  const insertDlg = Object.assign(document.createElement('dialog'), { className: 'dlg', id: 'dlg-einfuegen' });
  insertDlg.setAttribute('aria-labelledby', 'dlg-einfuegen-titel');
  document.body.append(insertDlg);
  insertDlg.addEventListener('click', ev => { const b = ev.target.closest('[data-ein]'); if (!b) return; insertDlg.close(); insertDlg.tu?.[b.dataset.ein]?.(); });
  /** Im Windows-Explorer kopierte oder ausgeschnittene Dateien und Ordner. */
  async function fromOutside(a, folder) {
    const l = (await invoke('expand_paths', { paths: a.pfade, recursive: S.app.recursive }).catch(() => [])).map(x => typeof x === 'string' ? { path: x, root: '' } : x);
    if (!l.length) return toast('In der Zwischenablage sind keine Videos. Kopiere welche im Explorer (Strg+C) oder hier in der Liste.');
    if (currentArea !== 'video') showArea('video');
    const addToQueue = () => addPaths(a.pfade);
    if (!folder) return addToQueue();
    if ($('dialog[open]')) return;
    // Ein kopierter Ordner behält Namen und Unterordner
    const destination = new Map(l.map(({ path, root }) => {
      const parentDir = noSlash(root || ''), name = /^[a-z]:$/i.test(parentDir) ? parentDir[0] : basename(parentDir);
      return [path, root ? [noSlash(folder), name, dirname(path).slice(parentDir.length + 1)].filter(Boolean).join('\\') : folder];
    }));
    insertDlg.innerHTML = `<h2 id="dlg-einfuegen-titel">${`${nVideos(l.length)} einfügen`}</h2><p><span>Du bist im Ordner</span> <b translate="no">${esc(folderName(folder))}</b></p>
      <div class="ein-wahl"><button class="btn" data-ein="liste"><b>Nur in die Liste</b><small>Die Dateien bleiben, wo sie sind.</small></button>
      <button class="btn" data-ein="ordner"><b>${a.ausgeschnitten ? 'In diesen Ordner verschieben' : 'In diesen Ordner kopieren'}</b><small>${a.ausgeschnitten ? 'Auf der Festplatte: Sie ziehen hierher um.' : 'Auf der Festplatte: Hier entsteht eine Kopie.'}${l.some(x => x.root) ? ' Aus Ordnern kommen nur die Videos mit.' : ''}</small></button></div>
      <div class="dlg-foot"><button class="btn" data-ein="nichts">Abbrechen</button></div>`;
    insertDlg.tu = { liste: addToQueue, ordner: () => move(l.map(x => x.path), folder, !a.ausgeschnitten, true, p => destination.get(p)) };
    insertDlg.showModal();
    insertDlg.querySelector('[data-ein=liste]').focus();
  }
  /** Ausgeschnittenes steht blass da, wie im Explorer. */
  function paintCut() {
    const k = new Set(clip?.art === 'verschieben' ? clip.l.map(pathKey) : []);
    for (const f of state.files) f.schnitt = k.has(pathKey(f.path)) || undefined;
    renderQueue();
  }

  // ───────── Aktualisieren ─────────
  /** Neue Videos holen, verschwundene austragen. `n` = nur dieser Ordner. Was in dieser Sitzung von Hand herausgenommen wurde, bleibt draußen. */
  async function refresh(n = null) {
    if (refresh.on) return;
    refresh.on = true;
    try {
      const part = n ? Groups.files(n) : state.files, parentDir = n?.pfad ? [noSlash(n.pfad)] : [...new Set(state.files.map(f => f.root).filter(Boolean).map(noSlash))];
      toast('Ordner werden gelesen …');
      const have = new Set((await call('nur_ordner', { pfade: [...new Set([...parentDir, ...part.map(f => dirname(f.path) + '\\')])] })).map(p => pathKey(noSlash(p)))); // fehlt der ganze Ordner, ist vielleicht nur das Laufwerk ab
      const found = parentDir.some(p => have.has(pathKey(p))) ? (await invoke('expand_paths', { paths: parentDir.filter(p => have.has(pathKey(p))), recursive: S.app.recursive })).map(x => x.path ?? x) : [];
      const here = new Set(found.map(pathKey)), gone = [];
      for (const f of part) if (f.status !== 'running' && !here.has(pathKey(f.path)) && have.has(pathKey(dirname(f.path))) && !await invoke('file_exists', { path: f.path })) gone.push(f);
      const next = found.filter(p => !Groups.seen(p) && !isOwnOutput(p)), before = new Set(state.files);
      if (gone.length) { mark('Verschwundene Dateien ausgetragen'); Groups.keepFolders(gone.map(f => dirname(f.path))); const s = new Set(gone); removeEntries(f => s.has(f)); }
      if (next.length) await addPaths(next, null, false, p => Groups.rootOf(p) || dirname(p));
      const added = state.files.filter(f => !before.has(f)).length, single = !added !== !gone.length;
      toast(added || gone.length ? [added && `${added} neu`, gone.length && `${gone.length} nicht mehr da`].filter(Boolean).join(' · ') : 'Alles auf dem neuesten Stand.', false, single ? { label: 'Rückgängig', fn: undo } : null);
    } catch (e) { toast(e, true); } finally { refresh.on = false; }
  }

  // ───────── Öffnen, Menüs ─────────
  const open = f => invoke('open_file', { path: finishedFiles([f]).length ? f.result.outputs[0] : f.path });
  /** Ordner als Ziele: die aus der Liste, die man gerade sieht. Überall sonst dazu die überwachten und die der Mediathek. */
  function targets() {
    const list = currentArea === 'video' ? Groups.nodesOf().filter(n => n.pfad) : currentArea === 'groesse' ? ListKit.allNodes(SizeList.listView.baum()).map(n => ({ pfad: n.pfad, titel: n.name, tiefe: n.tiefe })) : [];
    if (list.length) return list;
    return [...new Map([...S.app.watch_dirs.map(o => o.pfad), ...Library.M.merk.ordner, ...state.files.map(f => f.root).filter(Boolean)].map(p => [pathKey(noSlash(p)), { pfad: noSlash(p), titel: folderName(p), tiefe: 0 }])).values()];
  }
  function targetMenu(files, copy, x, y, keyboard) {
    const l = uniquePaths(files);
    menu(x, y, [
      ...targets().filter(n => copy || l.some(p => !sameFolder(dirname(p), n.pfad))).slice(0, 40).map(n => ({ label: `${'   '.repeat(n.tiefe)}${n.titel}`, eigen: true, fn: () => move(l, n.pfad, copy) })), '-',
      !copy && { label: 'In einen neuen Ordner …', fn: () => newFolder(dirname(files[0].path), files) },
      { label: 'Anderer Ordner …', fn: async () => { const z = await T.dialog.open({ directory: true }); if (z) move(l, z, copy); } },
    ], keyboard);
  }
  /** Einträge fürs Rechtsklickmenü. Eigener Block, getrennt von allem, was nur die Liste betrifft. */
  function entries(files, x, y, keyboard) {
    const l = uniquePaths(files);
    return [
      { label: 'Verschieben nach …', fn: () => targetMenu(files, false, x, y, keyboard) },
      { label: 'Kopieren nach …', fn: () => targetMenu(files, true, x, y, keyboard) },
      { label: 'Ausschneiden (Strg+X)', fn: () => cut(files) },
      { label: 'Kopieren (Strg+C)', fn: () => copyFiles(files) },
      { label: l.length === 1 ? 'Datei in den Papierkorb …' : `${l.length} Dateien in den Papierkorb …`, off: files.some(f => f.status === 'running'), danger: true, fn: () => toTrash(files) },
    ];
  }

  // ───────── Ziehen auf einen Ordner ─────────
  const note = Object.assign(document.createElement('div'), { className: 'zieh-hinweis', hidden: true });
  note.translate = false;
  document.body.append(note);
  /** Liegt der Zeiger beim Ziehen über einem Ordner (Überschrift, Pfadleiste, Ordnerzeile aus norm.js), in dem die Dateien nicht schon liegen? Dann dessen Pfad. `immer` = der Hinweis steht auch ohne Ziel neben dem Zeiger. */
  function targetUnder(ev, files, always = false) {
    const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.q-kopf, #q-pfad [data-k]'), k = el && (el.dataset.k ?? el.parentElement.dataset.k), row = el?.querySelector('[data-pfad]'), n = k ? Groups.find(k) : row ? { pfad: row.dataset.pfad, titel: folderName(row.dataset.pfad) } : null;
    document.querySelectorAll('.ziel').forEach(x => x !== el && x.classList.remove('ziel'));
    const good = n?.pfad && (ev.ctrlKey || files.some(f => !sameFolder(dirname(f.path), n.pfad)));
    note.hidden = !good && !always;
    if (!good) el?.classList.remove('ziel');
    if (note.hidden) return '';
    if (good) el.classList.add('ziel');
    note.textContent = Language.t(good ? `${nVideos(uniquePaths(files).length)} nach „${n.titel}“ ${ev.ctrlKey ? 'kopieren' : 'verschieben'}` : nVideos(uniquePaths(files).length));
    note.style.left = `${Math.min(ev.clientX + 14, innerWidth - note.offsetWidth - 8)}px`;
    note.style.top = `${Math.min(ev.clientY + 16, innerHeight - 40)}px`;
    return good ? n.pfad : '';
  }
  const dragOut = () => { note.hidden = true; document.querySelectorAll('.ziel').forEach(x => x.classList.remove('ziel')); };

  Palette.source(() => {
    const l = many() ? picked() : cur() ? [cur()] : [], h = Groups.here();
    return currentArea !== 'video' ? [] : [
      ...state.files.length ? [{ group: 'Warteschlange', text: 'Ordner aktualisieren', hints: 'neu einlesen Explorer', key: 'F5', fn: () => refresh(h.k ? h : null) }] : [],
      ...h.pfad ? [{ group: 'Warteschlange', text: 'Neuer Ordner …', hints: 'anlegen Verzeichnis', fn: () => newFolder(h.pfad) }] : [],
      ...l.length ? [{ group: 'Warteschlange', text: 'Dateien verschieben nach …', hints: 'Ordner', fn: () => targetMenu(l, false, innerWidth / 3, 120, true) }, { group: 'Warteschlange', text: 'Dateien kopieren nach …', hints: 'Ordner', fn: () => targetMenu(l, true, innerWidth / 3, 120, true) },
        { group: 'Warteschlange', text: 'Dateien in den Papierkorb …', hints: 'löschen', fn: () => toTrash(l) }] : [],
      ...l.length > 1 ? [{ group: 'Warteschlange', text: 'Dateien umbenennen …', hints: 'Namen ändern Muster mehrere', key: Shortcuts.show('umbenennen'), fn: () => rename(l) }] : [],
      ...h.pfad ? [{ group: 'Warteschlange', text: 'Diesen Ordner umbenennen …', hints: 'Verzeichnis Name', fn: () => renameFolder(h) }, { group: 'Warteschlange', text: 'Diesen Ordner verschieben nach …', hints: 'Verzeichnis Laufwerk', fn: () => folderTargets(h, innerWidth / 3, 120, true) }] : [],
      { group: 'Warteschlange', text: 'Aus der Zwischenablage einfügen', hints: 'Explorer kopierte Dateien einreihen', key: 'Strg V', fn: () => paste(h.pfad || '') },
    ];
  });
  return { move, toTrash, rename, renameFolder, folderTargets, newFolder, copyFiles, cut, paste, refresh, open, entries, targetMenu, targetUnder, dragOut, step, undoFiles };
})();
