// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – lists of files and folders in "Target size" and "Watch".
// Alike in both: head (files, folder, ⋯), search with switcher, folder row, selection, keys and the two context menus.
//
// Whoever shows a list only states its own commands (`first`, `middle`, `remove`). Everything about the files and folders themselves comes from here.
// The work on the files is done by files.js, with undo. A file is always { path, info: { name, size, duration, … } } here, just as in `state.files`.
'use strict';
const ListKit = (() => {
  const ICONS = { pfeil: 'M9 6l6 6-6 6', ordner: 'M3 6.5h6l2 2.5h10v9.5H3z', dateien: 'M13 4H5v16h7M13 4l5 5v3M13 4v5h5M18 15v6M15 18h6', ordnerDazu: 'M12 19H3V5h6l2 3h9v4M18 15v6M15 18h6', haken: 'M5 12.5l4.500 4.500L19 7.500',
    filter: 'M4 6h16M7 12h10M10 18h4', falten: 'M7 4l5 5 5-5M7 20l5-5 5 5' };
  const svg = (p, wide = '') => `<svg${wide ? ` style="stroke-width:${wide}"` : ''} viewBox="0 0 24 24" aria-hidden="true"><path d="${p}" fill="none"/></svg>`;
  const dots = svg('M5 12h.01M12 12h.01M19 12h.01', 3), noSlash = p => String(p || '').replace(/[\\/]+$/, '');
  const inside = (k, parentKey) => k === parentKey || k.startsWith(`${parentKey}\\`), number = n => fmtNum(n, 0);

  // ───────── Head: the same buttons in the same order everywhere ─────────
  /** `n` = what there is here. A click reports as `data-norm` = dateien (files) | ordner (folder) | mehr (more). */
  const buttons = ({ files: files = true, folder: folder = true, more: more = true, moreTitle = 'Sortieren, aufräumen' } = {}) => `<div class="head-btns">
      ${files ? `<button type="button" class="btn small" data-norm="dateien" title="Videodateien auswählen (Strg+O)" aria-label="Dateien dazulegen">${svg(ICONS.dateien)}<span>Dateien</span></button>` : ''}
      ${folder ? `<button type="button" class="btn small" data-norm="ordner" title="Einen ganzen Ordner dazulegen (Strg+Umschalt+O)" aria-label="Ordner dazulegen">${svg(ICONS.ordnerDazu)}<span>Ordner</span></button>` : ''}
      ${more ? `<button type="button" class="btn ghost small" data-norm="mehr" title="${moreTitle}" aria-label="${moreTitle}" aria-haspopup="menu">${dots}</button>` : ''}</div>`;

  // ───────── Folder row ─────────
  /** Green tick with the finished ones, next to it the open ones. If nothing is finished, the number is enough. */
  const numbers = z => `${z.fehler ? `<i class="err">${number(z.fehler)}<s>&nbsp;${Language.t(z.errorWord || 'Fehler')}</s></i>` : ''}${z.fertig ? `<i class="ok">${svg(ICONS.haken)}${number(z.fertig)}</i>` : ''}${z.fertig && z.offen ? `<i>${number(z.offen)}<s>&nbsp;${Language.t('offen')}</s></i>` : z.fertig ? '' : `<i>${z.n ? number(z.n) : ''}</i>`}`;
  const summary = z => [`${number(z.n)} ${z.n === 1 ? 'Datei' : 'Dateien'}`, z.fertig && `${number(z.fertig)} fertig`, z.offen && z.fertig && `${number(z.offen)} offen`, z.fehler && `${number(z.fehler)} ${z.errorWord || 'Fehler'}`, z.bytes && fmtBytes(z.bytes)].filter(Boolean).join(' · ');
  /** Content of the row. `haupt` = the dropped folder itself: two lines, with size. `klapp` = there is something to unfold. */
  function folderRow({ name, own: own = true, path: path = '', isRoot: isRoot = false, foldable: foldable = true, z = { n: 0 }, small: small = '', attr = '', open: open = false, on: on = false, tab = -1 }) {
    const t = own ? ' translate="no"' : '';
    return `<button type="button" class="q-falt${foldable ? '' : ' fest'}${on ? ' an' : ''}" data-pfad="${esc(path)}" ${attr} aria-expanded="${!!open}"${on ? ' aria-current="true"' : ''} tabindex="${tab}" title="${esc([path, summary(z)].filter(Boolean).join('\n'))}">${svg(ICONS.pfeil)}${svg(ICONS.ordner)}<b${t}>${esc(name)}</b>${isRoot && z.bytes ? `<em>${fmtBytes(z.bytes)}</em>` : ''}<span>${small || (isRoot && z.n && !z.fertig && !z.fehler ? `<i>${Language.t(nFiles(z.n))}</i>` : numbers(z))}</span></button>`;
  }
  const moreButton = attr => `<button type="button" class="icon mini q-mehr" ${attr} tabindex="-1" aria-haspopup="menu" title="Aktionen für diesen Ordner" aria-label="Aktionen für diesen Ordner">${dots}</button>`;

  // ───────── Context menu: file ─────────
  const pathsOf = l => l.map(f => f.path);
  const openFile = f => invoke('open_file', { path: f.path }).catch(e => toast(e, true));
  /** "Open in …": the same choice from every area, only without the one you are in. */
  function openIn(paths, x, y, viaKey) {
    const single = paths.length === 1, goTo = id => () => { showArea(id); area().drop?.(paths); }, reachable = id => id !== currentArea && areas.some(a => a.id === id);
    menu(x, y, [
      currentArea !== 'video' && { label: 'Verkleinern', fn: () => { showArea('video'); addPaths(paths); } },
      reachable('groesse') && { label: 'Wunschgröße', fn: goTo('groesse') },
      '-',
      { label: 'Mit dem Standardprogramm öffnen', off: !single, fn: () => openFile({ path: paths[0] }) },
    ], viaKey);
  }
  /** `l` = files, `c` = what the area adds: { x, y, viaKey, first, middle, play, compare, result, locked, remove: { label, fn, off } } */
  function fileEntries(l, c) {
    const single = l.length === 1, { x, y, viaKey } = c, locked = !!c.locked;
    return [
      ...(c.first || []), '-',
      { label: single ? 'Abspielen (Eingabe)' : 'Nacheinander abspielen (Eingabe)', off: !single && !c.play, fn: () => (c.play || (l => openFile(l[0])))(l) },
      single && c.compare && { label: 'Mit dem Original vergleichen (V)', fn: () => c.compare(l[0]) },
      { label: 'Öffnen in …', fn: () => openIn(pathsOf(l), x, y, viaKey) },
      '-',
      ...(c.middle || []), '-',
      { label: 'Umbenennen … (F2)', off: locked, fn: () => Files.rename(l) },
      { label: 'Verschieben nach …', off: locked, fn: () => Files.targetMenu(l, false, x, y, viaKey) },
      { label: 'Kopieren nach …', fn: () => Files.targetMenu(l, true, x, y, viaKey) },
      { label: 'Ausschneiden (Strg+X)', off: locked, fn: () => Files.cut(l) },
      { label: 'Kopieren (Strg+C)', fn: () => Files.copyFiles(l) },
      { label: single ? 'Pfad kopieren' : 'Pfade kopieren', fn: () => navigator.clipboard.writeText(pathsOf(l).join('\r\n')).then(() => toast(single ? 'Pfad kopiert.' : 'Pfade kopiert.')).catch(e => toast(e, true)) }, '-',
      single && { label: 'Im Explorer zeigen', fn: () => invoke('reveal', { path: l[0].path }) },
      single && c.result?.(l[0]) && { label: 'Ergebnis im Explorer zeigen', fn: () => invoke('reveal', { path: c.result(l[0]) }) }, '-',
      c.remove && { label: c.remove.label || 'Aus der Liste nehmen (Entf)', off: locked || !!c.remove.off, fn: c.remove.fn },
      { label: 'In den Papierkorb … (Strg+Entf)', off: locked, danger: true, fn: () => Files.toTrash(l) },
    ];
  }

  // ───────── Context menu: folder ─────────
  /** `o` = { path, name, files: all of them inside }, `c` as above, plus select(), sortEntries: entries for the submenu, refresh(), foldEntries */
  function folderEntries(o, c) {
    const { x, y, viaKey } = c, l = o.files, p = noSlash(o.path), k = pathKey(p), locked = !!c.locked, nodeOf = { pfad: p, titel: o.name };
    const watched = p && S.app.watch_dirs.some(w => inside(k, pathKey(noSlash(w.pfad)))), knows = p && Library.M.memo.ordner.some(w => inside(k, pathKey(noSlash(w))));
    return [
      ...(c.first || []), '-',
      c.select && { label: `Alle auswählen (${number(l.length)})`, off: !l.length, fn: c.select },
      { label: 'Öffnen in …', off: !l.length, fn: () => openIn(pathsOf(l), x, y, viaKey) },
      c.sortEntries && { label: 'Darin sortieren …', off: l.length < 2, fn: () => menu(x, y, c.sortEntries(), viaKey) },
      ...(c.middle || []), '-',
      p && { label: 'Neuer Unterordner …', fn: () => Files.newFolder(p) },
      p && { label: 'Hier einfügen (Strg+V)', fn: () => Files.paste(p) },
      p && { label: 'Ordner umbenennen … (F2)', off: locked, fn: () => Files.renameFolder(nodeOf) },
      p && { label: 'Ordner verschieben nach …', off: locked, fn: () => Files.folderTargets(nodeOf, x, y, viaKey) }, '-',
      p && currentArea !== 'ueberwachen' && { label: watched ? '✓ Wird überwacht' : 'Ordner überwachen', off: watched, fn: () => { showArea('ueberwachen'); area().drop([p]); } },
      p && currentArea !== 'mediathek' && { label: knows ? '✓ Ist in der Mediathek' : 'In die Mediathek aufnehmen', off: knows, fn: async () => { await Library.load(); await Library.addFolders([p]); toast('Der Ordner ist jetzt in der Mediathek.', false, { label: 'Zeigen', fn: () => { showArea('mediathek'); Library.showPage(`ordner:${p}`); } }); } },
      '-',
      c.refresh && { label: 'Aktualisieren (F5)', fn: c.refresh },
      p && { label: 'Im Explorer öffnen', fn: () => invoke('open_file', { path: p }).catch(e => toast(e, true)) }, '-',
      ...(c.foldEntries || []), '-',
      c.remove && { label: c.remove.label || 'Ordner aus der Liste nehmen', off: locked || !!c.remove.off, danger: true, fn: c.remove.fn },
    ];
  }

  // ───────── Keys: the same everywhere ─────────
  /** File commands on `l`. Returns true if the key was meant for it. `c` = { remove, play, compare, selectAll, search, refresh, pasteInto = folder for pasting } */
  function onKey(ev, l, c) {
    const ctrl = ev.ctrlKey && !ev.altKey && !ev.metaKey, k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key, plainKey = !ctrl && !ev.altKey && !ev.metaKey;
    const fn = ctrl ? { a: c.selectAll, f: c.search, l: c.search, c: String(getSelection()) || !l.length ? null : () => Files.copyFiles(l), x: l.length && !c.locked ? () => Files.cut(l) : null, v: () => Files.paste(c.pasteInto?.() || ''), Delete: l.length && !c.locked ? () => Files.toTrash(l) : null, o: ev.shiftKey ? c.addFolder : c.addFiles, z: !ev.shiftKey && steps.undo.at(-1)?.datei ? () => Files.undoFiles(steps.undo.at(-1)) : null }[k]
      : !plainKey ? null
      : { F2: l.length && !c.locked ? () => Files.rename(l) : null, F5: c.refresh, Delete: !l.length || c.locked ? null : () => (c.remove || Files.toTrash)(l), Enter: l.length ? () => (c.play || (l => openFile(l[0])))(l) : null, v: l.length === 1 && c.compare ? () => c.compare(l[0]) : null }[k];
    if (!fn) return false;
    ev.preventDefault(); ev.stopPropagation();
    fn();
    return true;
  }

  // ───────── Dragging with the mouse: onto a folder moves, with Ctrl copies, out of the window hands over a copy ─────────
  /** `pick(target)` = what is being dragged: [{ path, raus = file for dragging out }], [] = not here. `locked()` = must not be moved right now. */
  function draggable(box, pick, locked = () => false) {
    box.addEventListener('dragstart', ev => ev.preventDefault());
    box.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || ev.shiftKey || ev.target.closest('.q-x, .q-kopf, input, select, video')) return;
      const x0 = ev.clientX, y0 = ev.clientY, on = ev.target;
      let l = null, target = '';
      const onMove = e => {
        if (!l) {
          if (Math.hypot(e.clientX - x0, e.clientY - y0) < 7) return;
          l = pick(on);
          if (!l.length) return finish(e);
          document.body.classList.add('norm-zieht');
        }
        if (e.clientX < 0 || e.clientY < 0 || e.clientX >= innerWidth || e.clientY >= innerHeight) { const out = l.map(f => f.raus || f.path); finish({ type: 'pointercancel' }); return void DragOut.dragPaths(out); }
        const listEl = document.elementFromPoint(e.clientX, e.clientY)?.closest('.queue-list, .uw-liste, #mt-rand'), r = listEl?.getBoundingClientRect();
        if (r) { if (e.clientY < r.top + 28) listEl.scrollTop -= 12; else if (e.clientY > r.bottom - 28) listEl.scrollTop += 12; }
        target = Files.targetUnder(e, l, true);
      };
      const finish = e => {
        removeEventListener('pointermove', onMove); removeEventListener('pointerup', finish); removeEventListener('pointercancel', finish); removeEventListener('keydown', esc1, true);
        if (!l) return;
        document.body.classList.remove('norm-zieht');
        Files.dragOut();
        const noClick = c => { c.stopPropagation(); c.preventDefault(); };
        addEventListener('click', noClick, true); setTimeout(() => removeEventListener('click', noClick, true), 0); // letting go is not a click
        if (e.type !== 'pointerup' || !target) return;
        if (!e.ctrlKey && locked(l)) return void toast('Erst wenn der laufende Durchgang fertig ist.');
        Files.move([...new Set(l.map(f => f.path))], target, e.ctrlKey);
      };
      const esc1 = e => { if (e.key === 'Escape' && l) { e.preventDefault(); e.stopImmediatePropagation(); finish(e); } };
      addEventListener('pointermove', onMove); addEventListener('pointerup', finish); addEventListener('pointercancel', finish); addEventListener('keydown', esc1, true);
    });
  }

  // ───────── Search and switcher ─────────
  const CHOICES = { '': 'Alle', offen: 'Offen', fertig: 'Fertig', fehler: 'Fehler' };
  const searchBar = () => `<div class="q-filter"><input type="search" placeholder="Liste filtern …" spellcheck="false" aria-label="Liste filtern" title="Nach Name oder Ordner filtern (Strg+F)"><button type="button" class="icon mini" data-norm="sortieren" title="Sortieren" aria-label="Sortieren" aria-haspopup="menu">${svg(ICONS.filter)}</button><button type="button" class="icon mini q-falten" data-norm="falten" title="Alle einklappen" aria-label="Alle einklappen">${svg(ICONS.falten)}</button></div>
    <div class="seg q-wahl" role="group" aria-label="Was die Liste zeigt">${Object.entries(CHOICES).map(([k, t]) => `<button type="button" data-v="${k}"><span>${t}</span><b></b></button>`).join('')}</div>`;

  // ───────── List with folder tree ─────────
  /** Tree from a flat list. A dropped folder keeps its subfolders, files picked one by one are on top. If one root lies inside another, the outer one counts. */
  function tree(l, A) {
    const roots = [...new Map(l.map(e => noSlash(A.root(e))).filter(Boolean).map(p => [pathKey(p), p]))], outer = k => roots.filter(([w]) => inside(k, w)).sort((a, b) => a[0].length - b[0].length)[0];
    const newNode = (path, name, depth) => ({ k: pathKey(path), pfad: path, name, tiefe: depth, dateien: [], children: new Map() }), parentKey = newNode('', '', -1), child = (n, path, name) => { const k = pathKey(path); if (!n.children.has(k)) n.children.set(k, newNode(path, name, n.tiefe + 1)); return n.children.get(k); };
    for (const e of l) {
      const dir = dirname(A.path(e)), w = A.root(e) ? outer(pathKey(dir)) : null;
      if (!w) { parentKey.dateien.push(e); continue; }
      let n = child(parentKey, w[1], basename(w[1]) || w[1]);
      for (const part of dir.slice(w[1].length).split(/[\\/]/).filter(Boolean)) n = child(n, `${n.pfad}\\${part}`, part);
      n.dateien.push(e);
    }
    const collator = new Intl.Collator('de', { numeric: true });
    (function count(n) {
      const z = n.z = { n: 0, fertig: 0, offen: 0, fehler: 0, bytes: 0 };
      for (const e of n.dateien) { const s = A.status(e); z.n++; z[s === 'fertig' ? 'fertig' : s === 'fehler' ? 'fehler' : 'offen']++; z.bytes += A.size(e) || 0; }
      n.children = [...n.children.values()].sort((a, b) => n.tiefe < 0 ? 0 : collator.compare(a.name, b.name)); // the topmost ones stay in the order they were added
      for (const c of n.children) { count(c); for (const k of ['n', 'fertig', 'offen', 'fehler', 'bytes']) z[k] += c.z[k]; }
    })(parentKey);
    return parentKey;
  }
  /** Below which dropped folder does a file stand after moving or renaming? If it stays inside, nothing changes. If it is now in another one of the list (`roots`), it stands there. If the folder itself has a new name, it moves along. */
  function rootAfter(from, to, root, roots) {
    const k = pathKey(dirname(to)), within = r => !!r && inside(k, pathKey(noSlash(r))), old = noSlash(root);
    if (within(old)) return root;
    const here = roots.filter(within).sort((a, b) => a.length - b.length)[0];
    if (here || !old) return here || '';
    const rest = from.slice(old.length);
    return pathKey(to).endsWith(pathKey(rest)) ? to.slice(0, -rest.length) : '';
  }
  const allIn = n => [...n.dateien, ...n.children.flatMap(allIn)], allNodes = n => n.children.flatMap(c => [c, ...allNodes(c)]);
  const SORT = [['', 'Wie hinzugefügt'], ['name', 'Name'], ['groesse', 'Größte zuerst'], ['klein', 'Kleinste zuerst'], ['dauer', 'Längste zuerst'], ['kurz', 'Kürzeste zuerst'], ['neu', 'Neueste zuerst'], ['alt', 'Älteste zuerst']];
  /** Time of recording from the name, otherwise as added. */
  const timeOf = p => Groups.timeFromName(stem(p)) || 0;

  /**
   * A list that can do everything. `box` = where to, `A` = the area:
   * { key, all(), id(e), path(e), root(e), status(e) = offen (open) | laeuft (running) | fertig (done) | fehler (error), size(e), duration(e), info(e), row(e) = HTML, activeId(), open(e),
   *   remove(l), fileActions(l), folderActions(l), compare(e)?, result(e)?, locked(l), moreActions() = entries for ⋯, addFiles(), addFolder(), refresh(), painted(el, e) }
   */
  function listView(box, A) {
    const KEY = `gpu2pass.norm.${A.key}`, memo = { zu: [], sort: '', ...(isObj(load(KEY)) ? load(KEY) : {}) }, closed = new Set(Array.isArray(memo.zu) ? memo.zu.filter(x => typeof x === 'string') : []);
    let sort = SORT.some(s => s[0] === memo.sort) ? memo.sort : '', text = '', status = '', selection = new Set(), anchor = '', root = tree([], A);
    const rowEls = new Map(), heads = new Map(), listEl = box.querySelector('[data-norm-liste]'), head = box.querySelector('[data-norm-suche]');
    head.innerHTML = searchBar();
    listEl.classList.add('queue-list'); listEl.setAttribute('role', 'listbox'); listEl.setAttribute('aria-multiselectable', 'true');
    const search = head.querySelector('input'), switcher = head.querySelector('.q-wahl'), foldButton = head.querySelector('.q-falten');
    const save = () => store(KEY, { zu: [...closed].slice(-400), sort });
    const asFile = e => ({ path: A.path(e), info: A.info(e), e }), find = id => A.all().find(e => A.id(e) === id);
    const matches = e => (!status || (A.status(e) === 'laeuft' ? 'offen' : A.status(e)) === status) && text.toLowerCase().split(/\s+/).every(w => A.path(e).toLowerCase().includes(w));
    const ORDER = { name: (a, b) => basename(A.path(a)).localeCompare(basename(A.path(b)), 'de', { numeric: true }), groesse: (a, b) => A.size(b) - A.size(a), klein: (a, b) => A.size(a) - A.size(b), dauer: (a, b) => A.duration(b) - A.duration(a), kurz: (a, b) => A.duration(a) - A.duration(b), neu: (a, b) => timeOf(A.path(b)) - timeOf(A.path(a)), alt: (a, b) => timeOf(A.path(a)) - timeOf(A.path(b)) };
    /** Entries as they are visible right now, from top to bottom. */
    const visibleEntries = (n = root) => [...n.dateien, ...n.children.flatMap(c => closed.has(c.k) && !text ? [] : visibleEntries(c))];
    const selected = () => A.all().filter(e => selection.has(A.id(e))), nodeOf = k => allNodes(root).find(n => n.k === k);
    /** What the commands mean: the selection, otherwise the entry with the focus or the one shown. */
    const meant = () => { const w = selected(); if (w.length) return w; const e = find(document.activeElement?.closest?.('[data-id]')?.dataset.id) || find(A.activeId?.()); return e ? [e] : []; };

    function paint() {
      const all = A.all(), have = new Set(all.map(A.id)), focused = listEl.contains(document.activeElement) ? document.activeElement.closest('[data-id], [data-knoten]')?.dataset : null;
      for (const id of selection) if (!have.has(id)) selection.delete(id);
      for (const id of [...rowEls.keys()]) if (!have.has(id)) rowEls.delete(id);
      const l = all.filter(matches);
      root = tree(sort ? [...l].sort(ORDER[sort]) : l, A);
      const order = [], active = A.activeId?.(), several = selection.size > 1;
      const fileRow = (e, depth) => {
        const id = A.id(e), z = rowEls.get(id) || { el: document.createElement('div'), html: '' }, html = A.row(e);
        if (z.html !== html) { z.el.innerHTML = z.html = html; z.el.dataset.id = id; z.el.setAttribute('role', 'option'); }
        z.el.className = `q-item${id === active ? ' sel' : ''}${selection.has(id) && (several || id !== active) ? ' picked' : ''}`;
        z.el.style.setProperty('--tiefe', Math.min(3, depth));
        z.el.setAttribute('aria-selected', selection.has(id) || id === active);
        z.el.tabIndex = -1;
        if (!rowEls.has(id)) { rowEls.set(id, z); A.painted?.(z.el, e); }
        order.push(z.el);
      };
      const branch = n => {
        const open = !closed.has(n.k) || !!text, h = heads.get(n.k) || { el: document.createElement('div'), html: '' };
        const html = folderRow({ name: n.name, path: n.pfad, isRoot: !n.tiefe, z: n.z, open: open, attr: `data-knoten="${esc(n.k)}"` }) + moreButton(`data-knotenmenue="${esc(n.k)}"`);
        if (h.html !== html) h.el.innerHTML = h.html = html;
        h.el.className = `q-kopf no-kopf${n.tiefe ? ' no-unter' : ''}`;
        h.el.style.setProperty('--tiefe', Math.min(3, n.tiefe));
        heads.set(n.k, h); order.push(h.el);
        if (!open) return;
        n.dateien.forEach(e => fileRow(e, n.tiefe + 1));
        n.children.forEach(branch);
      };
      root.dateien.forEach(e => fileRow(e, 0));
      root.children.forEach(branch);
      if (!order.length && all.length) order.push(paint.empty ||= Object.assign(document.createElement('p'), { className: 'q-empty', textContent: 'Dazu passt keine Datei.' }));
      if (order.length !== listEl.children.length || order.some((n, i) => n !== listEl.children[i])) listEl.replaceChildren(...order);
      const firstOne = (active && rowEls.get(active)?.el.isConnected ? rowEls.get(active).el : listEl.querySelector('.q-item, .q-falt'));
      if (firstOne) firstOne.tabIndex = 0;
      if (focused && !listEl.contains(document.activeElement)) listEl.querySelector(focused.id ? `[data-id="${CSS.escape(focused.id)}"]` : `[data-knoten="${CSS.escape(focused.knoten)}"]`)?.focus({ preventScroll: true });
      const n = { '': all.length, offen: 0, fertig: 0, fehler: 0 };
      for (const e of all) { const s = A.status(e); n[s === 'laeuft' ? 'offen' : s]++; }
      const few = all.length < 5 && !text && !status, hasFolders = root.children.length > 0;
      head.hidden = few && !head.contains(document.activeElement) && !hasFolders;
      for (const b of switcher.children) { const k = b.dataset.v, on = status === k; b.lastElementChild.textContent = number(n[k]); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.disabled = !n[k] && !on && k !== ''; b.classList.toggle('schlecht', k === 'fehler' && n[k] > 0); }
      switcher.hidden = few;
      foldButton.hidden = !hasFolders;
      const allClosed = hasFolders && allNodes(root).every(c => closed.has(c.k)), word = allClosed ? 'Alle ausklappen' : 'Alle einklappen';
      foldButton.classList.toggle('zu', allClosed); if (foldButton.title !== word) { foldButton.title = word; foldButton.setAttribute('aria-label', word); }
      head.querySelector('[data-norm=sortieren]').classList.toggle('on', !!sort);
    }
    const foldAll = on => { for (const n of allNodes(root)) on ? closed.add(n.k) : closed.delete(n.k); save(); paint(); };
    const sortBy = k => { sort = k; save(); paint(); };
    const sortMenu = () => SORT.map(([k, t]) => ({ label: `${sort === k ? '✓ ' : ''}${t}`, fn: () => sortBy(k) }));
    function only(e, { ctrl: ctrl = false, shift: shift = false, only: only = true } = {}) {
      const id = A.id(e), l = visibleEntries().map(A.id), a = l.indexOf(anchor), b = l.indexOf(id);
      if (shift && a >= 0) selection = new Set([...ctrl ? selection : [], ...l.slice(Math.min(a, b), Math.max(a, b) + 1)]);
      else { if (ctrl) { if (!selection.size && A.activeId?.() && A.activeId() !== id) selection.add(A.activeId()); selection.has(id) ? selection.delete(id) : selection.add(id); } else selection = new Set([id]); anchor = id; }
      if (only && !ctrl && !shift) A.open?.(e);
      paint();
    }
    const takeAll = l => { selection = new Set(l.map(A.id)); paint(); };
    const context = (x, y, viaKey) => ({ x, y, viaKey, compare: A.compare && (f => A.compare(f.e)), result: A.result && (f => A.result(f.e)) });
    function fileMenu(e, x, y, viaKey) {
      if (e && !selection.has(A.id(e))) { selection = new Set([A.id(e)]); anchor = A.id(e); paint(); }
      const l = meant();
      if (!l.length) return;
      const c = context(x, y, viaKey);
      if (l.length === 1 && !A.compare?.can?.(l[0]) && A.compare?.can) c.compare = null;
      menu(x, y, fileEntries(l.map(asFile), { ...c, first: A.fileActions?.(l), locked: A.locked?.(l), remove: { fn: () => A.remove(l) } }), viaKey);
    }
    function folderMenu(k, x, y, viaKey) {
      const n = nodeOf(k);
      if (!n) return;
      const l = allIn(n);
      menu(x, y, folderEntries({ path: n.pfad, name: n.name, files: l.map(asFile) }, { ...context(x, y, viaKey), first: A.folderActions?.(l, n), select: () => takeAll(l), sortEntries: sortMenu, locked: A.locked?.(l), refresh: A.refresh && (() => A.refresh(n.pfad)),
        foldEntries: [{ label: 'Alle einklappen', fn: () => foldAll(true) }, { label: 'Alle ausklappen', fn: () => foldAll(false) }], remove: { fn: () => A.remove(l) } }), viaKey);
    }
    function moreMenu(b) {
      const r = b.getBoundingClientRect(), l = A.all(), done = l.filter(e => A.status(e) === 'fertig'), without = l.filter(e => A.status(e) === 'fehler');
      menu(r.left, r.bottom + 4, [{ label: 'Alles auswählen (Strg+A)', off: !l.length, fn: () => takeAll(visibleEntries()) }, { label: 'Auswahl umkehren', off: l.length < 2, fn: () => takeAll(visibleEntries().filter(e => !selection.has(A.id(e)))) }, { label: 'Sortieren …', off: l.length < 2, fn: () => menu(r.left, r.bottom + 4, sortMenu(), !byMouse) }, '-',
        ...(A.moreActions?.() || []), '-',
        A.refresh && { label: 'Aktualisieren (F5)', off: !l.length, fn: () => A.refresh('') },
        done.length > 0 && { label: `Fertige aus der Liste nehmen (${number(done.length)})`, fn: () => A.remove(done) }, without.length > 0 && { label: `Fehlgeschlagene aus der Liste nehmen (${number(without.length)})`, fn: () => A.remove(without) },
        { label: 'Liste leeren', off: !l.length, danger: true, fn: () => A.remove(l) }], !byMouse);
    }
    const toSearch = () => { head.hidden = false; search.focus(); search.select(); };

    box.addEventListener('click', ev => {
      const b = ev.target.closest('button'), n = b?.dataset.norm, e = find(ev.target.closest('[data-id]')?.dataset.id), r = b?.getBoundingClientRect();
      if (n === 'dateien') return A.addFiles();
      if (n === 'ordner') return A.addFolder();
      if (n === 'mehr') return moreMenu(b);
      if (n === 'sortieren') return menu(r.left, r.bottom + 4, sortMenu(), !byMouse);
      if (n === 'falten') return foldAll(!allNodes(root).every(c => closed.has(c.k)));
      if (b?.parentElement === switcher) { status = b.dataset.v; return paint(); }
      if (b?.dataset.knotenmenue) return folderMenu(b.dataset.knotenmenue, r.left, r.bottom + 4, !byMouse);
      if (b?.dataset.knoten !== undefined) { const k = b.dataset.knoten; closed.has(k) ? closed.delete(k) : closed.add(k); save(); return paint(); }
      if (b?.matches('.q-x') && e) return A.remove([e]);
      if (e) { only(e, { ctrl: ev.ctrlKey, shift: ev.shiftKey }); rowEls.get(A.id(e))?.el.focus({ preventScroll: true }); } else if (selection.size && listEl === ev.target) { selection.clear(); paint(); }
    });
    draggable(listEl, on => {
      const e = find(on.closest('[data-id]')?.dataset.id);
      if (!e) return [];
      if (!selection.has(A.id(e))) { selection = new Set([A.id(e)]); anchor = A.id(e); paint(); }
      return selected().map(x => ({ path: A.path(x), raus: A.result?.(x), e: x }));
    }, l => A.locked?.(l.map(f => f.e)));
    listEl.addEventListener('dblclick', ev => { const e = find(ev.target.closest('[data-id]')?.dataset.id); if (e && !ev.target.closest('button')) openFile(asFile(e)); });
    listEl.addEventListener('contextmenu', ev => {
      const e = find(ev.target.closest('[data-id]')?.dataset.id), k = ev.target.closest('.no-kopf')?.querySelector('[data-knoten]')?.dataset.knoten, r = ev.target.getBoundingClientRect(), viaKey = ev.button !== 2, place = viaKey ? [r.left + 20, r.top + Math.min(20, r.height)] : [ev.clientX, ev.clientY];
      if (!e && k === undefined) return;
      ev.preventDefault(); ev.stopPropagation();
      e ? fileMenu(e, ...place, viaKey) : folderMenu(k, ...place, viaKey);
    });
    search.addEventListener('input', () => { text = search.value.trim(); clearTimeout(search.uhr); search.uhr = setTimeout(paint, 60); });
    search.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (ev.key === 'Escape') { if (search.value) { search.value = text = ''; paint(); } else { search.blur(); paint(); } }
      if (['ArrowDown', 'Enter'].includes(ev.key)) { ev.preventDefault(); listEl.querySelector('.q-item, .q-falt')?.focus(); }
    });
    listEl.addEventListener('keydown', ev => {
      const el = ev.target.closest('.q-item, .no-kopf'), e = find(ev.target.closest('[data-id]')?.dataset.id), k = ev.target.closest('.no-kopf')?.querySelector('[data-knoten]')?.dataset.knoten, n = k !== undefined && nodeOf(k), order = [...listEl.querySelectorAll('.q-item, .q-falt')], i = order.indexOf(e ? el : el?.querySelector('.q-falt'));
      if (!el || ev.target.matches('.q-mehr, .q-x')) return;
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: order.length - 1 }[ev.key];
      if (to !== undefined && !ev.ctrlKey && !ev.altKey) {
        ev.preventDefault(); ev.stopPropagation();
        const z = order[to], target = find(z?.dataset.id);
        if (!z) return;
        if (target) { if (ev.shiftKey && !anchor && e) anchor = A.id(e); only(target, { shift: ev.shiftKey }); rowEls.get(A.id(target))?.el.focus(); } else z.focus();
        return;
      }
      if (ev.key === ' ' && e) { ev.preventDefault(); ev.stopPropagation(); return only(e, { ctrl: true }); }
      if (ev.key === 'Escape' && selection.size > 1) { ev.preventDefault(); ev.stopPropagation(); selection.clear(); return paint(); }
      if (n && ['ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(ev.key)) {
        ev.preventDefault(); ev.stopPropagation();
        const wanted = ev.key === 'ArrowLeft' ? true : ev.key === 'ArrowRight' ? false : !closed.has(k);
        wanted ? closed.add(k) : closed.delete(k); save(); paint();
        return listEl.querySelector(`[data-knoten="${CSS.escape(k)}"]`)?.focus();
      }
      if (n && ev.key === 'F2') { ev.preventDefault(); ev.stopPropagation(); return Files.renameFolder({ pfad: n.pfad, titel: n.name }); }
      const l = n ? [] : meant(), can = !A.compare || !A.compare.can || l.length === 1 && A.compare.can(l[0]), c = context(0, 0, true);
      if (n && ev.key === 'Delete') { ev.preventDefault(); ev.stopPropagation(); return A.remove(allIn(n)); }
      onKey(ev, l.map(asFile), { ...c, compare: can ? c.compare : null, locked: A.locked?.(l), remove: () => A.remove(l), selectAll: () => takeAll(visibleEntries()), search: toSearch, addFiles: A.addFiles, addFolder: A.addFolder, refresh: A.refresh && (() => A.refresh(n ? n.pfad : '')), pasteInto: () => n ? n.pfad : l[0] ? dirname(A.path(l[0])) : '' });
    });
    return { paint: paint, el: id => rowEls.get(id)?.el, tree: () => root };
  }
  return { ICONS, svg, buttons, folderRow, numbers, moreButton, fileEntries, folderEntries, onKey, draggable, rootAfter, allNodes, listView };
})();
