// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – the queue in groups: dropped folders with subfolders, format, status, day of recording, month, game.
// Building the tree, order, folding, headings with a summary, actions and keys on them.
//
// What the display shows is processed from top to bottom: `order()` is the whole list in this order (also what is folded away or
// filtered out), `visibleFiles()` only what is visible right now. Nothing outside `visibleFiles()` is ever selected or hit by actions for many files.
// The order of the folders themselves is part of `state.files`: the one that occurs first counts. That way undo and saved lists work without further effort.
'use strict';
const Groups = (() => {
  /** Value of S.app.gruppe → label. '' is the default: folders as soon as one was dropped in, otherwise a plain list. */
  const KINDS = { '': 'Automatisch gruppieren', ordner: 'Nach Ordner gruppieren', format: 'Nach Format gruppieren', status: 'Nach Status gruppieren', tag: 'Nach Aufnahmetag gruppieren',
    monat: 'Nach Aufnahmemonat gruppieren', spiel: 'Nach Spiel gruppieren', keine: 'Nicht gruppieren' };
  const kind = () => { const a = S.app.gruppe; return a === '' ? empty.size || state.files.some(f => f.root) ? 'auto' : '' : a === 'keine' || !Object.hasOwn(KINDS, a) ? '' : a; };
  const byFolder = () => ['auto', 'ordner'].includes(kind());
  const SINGLE = 'einzeln';
  /** Folders that are visible even without videos: created just now or emptied. Key → placeholder like a file inside. */
  const empty = new Map();

  // ───────── Time of recording: from the name, otherwise from the file ─────────
  const TIME = /(?:^|\D)((?:19|20)\d\d)([-._ ]?)(0[1-9]|1[0-2])\2(0[1-9]|[12]\d|3[01])(?:[-._ T]+(?:at )?([01]\d|2[0-3])([-._: ]?)([0-5]\d)(?:\6([0-5]\d))?)?(?!\d)/;
  function timeFromName(name) {
    const m = TIME.exec(name);
    if (!m) return null;
    const d = new Date(+m[1], m[3] - 1, +m[4], +(m[5] || 0), +(m[7] || 0), +(m[8] || 0));
    return d.getDate() === +m[4] ? d.getTime() : null; // there is no 31 February
  }
  /** Milliseconds, null = unknown, undefined = not looked up yet. Stays the time of the recording even after replacing. */
  const time = f => f.zeit !== undefined ? f.zeit : (f.zeit = timeFromName(stem(f.path)) ?? undefined);
  let reading = null;
  /** Look up missing times of recording, four at a time. */
  function readTimes() {
    return reading ||= (async () => {
      const pending = state.files.filter(f => time(f) === undefined);
      let k = 0, paintedAt = performance.now();
      await Promise.all([0, 1, 2, 3].map(async () => {
        while (k < pending.length) {
          const f = pending[k++];
          let t = null;
          try { const r = await callModule('liste', 'aufnahme', { pfad: f.path }); t = Date.parse(r.aufnahme) || r.datei || null; } catch (e) { log(f.info.name, String(e)); }
          f.zeit = t;
          if (performance.now() - paintedAt > 700) { paintedAt = performance.now(); render(); }
        }
      }));
    })().finally(() => { reading = null; render(); });
  }

  // ───────── Tree ─────────
  const noSlash = p => p.replace(/[\\/]+$/, '');
  const display = p => /^[a-z]:$/i.test(p) ? `${p}\\` : p;
  const inside = (k, topNode) => k === topNode || k.startsWith(`${topNode}\\`);
  /** Dropped folders; if one lies inside another, the outer one counts: key → [key, path]. */
  function roots(files) {
    const raw = new Set(files.map(f => f.root)), have = new Map();
    for (const r of raw) if (r) { const p = noSlash(r); if (!have.has(pathKey(p))) have.set(pathKey(p), p); }
    const outer = new Map();
    for (const e of have) { let a = e; for (const b of have) if (a[0] !== b[0] && inside(a[0], b[0])) a = b; outer.set(e[0], a); }
    return outer;
  }
  const memo = new WeakMap(); // file → { sig, l }: folder and game only depend on the path, with 1000 files remembering them pays off
  function chain(f, a, w, sig) {
    if (a === 'format') { const c = Filter.codec(f); return [{ k: `f|${c}`, titel: c.toUpperCase() || '–', fest: true }]; }
    if (a === 'status') { const s = Filter.status(f); return [{ k: `s|${s}`, titel: Filter.STATUS[s], ordnung: Object.keys(Filter.STATUS).indexOf(s) }]; }
    if (a === 'tag' || a === 'monat') {
      const t = time(f);
      if (!t) return [t === undefined ? { k: `${a}|?`, titel: 'Datum wird gelesen …', ordnung: 1 } : { k: `${a}|`, titel: 'Ohne Datum', ordnung: 2 }];
      const d = new Date(t), day = a === 'tag' ? d.getDate() : 1;
      return [{ k: `${a}|${d.getFullYear()}-${d.getMonth()}-${day}`, fest: true, ordnung: -new Date(d.getFullYear(), d.getMonth(), day).getTime(),
        titel: d.toLocaleDateString(Language.locale, a === 'tag' ? { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' } : { month: 'long', year: 'numeric' }) }];
    }
    sig += `|${f.path}|${f.root}`;
    const old = memo.get(f);
    if (old?.sig === sig) return old.l;
    const l = a === 'spiel' ? gameChain(f, w) : folderChain(f, a, w);
    memo.set(f, { sig, l });
    return l;
  }
  function gameChain(f, w) {
    const s = Library.gameOf(stem(f.path), dirname(f.path), new Set(w.keys()));
    return [s ? { k: `g|${s.toLowerCase()}`, titel: s, fest: true, ordnung: 0 } : { k: 'g|', titel: 'Ohne Spiel', ordnung: 1 }];
  }
  function folderChain(f, a, w) {
    const o = dirname(f.path), ok = pathKey(o);
    let topNode = f.root ? w.get(pathKey(noSlash(f.root))) : null;
    if (!topNode || !inside(ok, topNode[0])) topNode = [...w.values()].find(x => inside(ok, x[0])); // files added one by one or moved show up where they lie too
    if (!topNode || !inside(ok, topNode[0])) return a === 'auto' ? [{ k: SINGLE, titel: 'Einzelne Dateien' }] : [{ k: `o|${ok}`, titel: basename(display(o)) || display(o), pfad: display(o), fest: true }];
    const l = [{ k: `o|${topNode[0]}`, titel: basename(topNode[1]), pfad: display(topNode[1]), fest: true }];
    if (!l[0].titel || l[0].titel === topNode[1]) l[0].titel = display(topNode[1]);
    let p = topNode[1];
    for (const t of o.slice(topNode[1].length).split(/[\\/]/).filter(Boolean)) { p += `\\${t}`; l.push({ k: `o|${pathKey(p)}`, titel: t, pfad: p, fest: true }); }
    return l;
  }
  /** The whole list as a tree: { files, children: [{ k, titel (title), pfad (path), files, children, tiefe (depth), parent }] }. Without groups all files are at the top. */
  function tree(files = state.files) {
    const a = kind(), topNode = { k: '', files: [], children: [], tiefe: -1 };
    if (!a) { topNode.files = files; return topNode; }
    const placeholders = ['auto', 'ordner'].includes(a) ? [...empty.values()] : [], w = ['auto', 'ordner', 'spiel'].includes(a) ? roots([...files, ...placeholders]) : null, sig = w ? `${a}|${[...w.keys()].join('|')}` : a, from = new Map();
    for (const f of [...files, ...placeholders]) {
      let n = topNode;
      for (const g of chain(f, a, w, sig)) {
        let c = from.get(g.k);
        if (!c) { c = { ...g, files: [], children: [], parent: n }; from.set(g.k, c); n.children.push(c); }
        n = c;
      }
      if (f.platz) n.leer = true; else n.files.push(f);
    }
    if (!w || a === 'spiel') topNode.children.sort((x, y) => (x.ordnung || 0) - (y.ordnung || 0) || x.titel.localeCompare(y.titel, 'de', { numeric: true }));
    // Two folders with the same name: the folder above belongs to it
    const names = new Map();
    for (const n of topNode.children) names.set(n.titel.toLowerCase(), (names.get(n.titel.toLowerCase()) || 0) + 1);
    for (const n of topNode.children) if (n.pfad && names.get(n.titel.toLowerCase()) > 1) n.titel = n.pfad.split('\\').slice(-2).join('\\');
    const deeper = (n, t) => {
      n.tiefe = t;
      // Folders that contain nothing but a single subfolder share one row
      n.children = n.children.map(c => { while (!c.files.length && !c.leer && c.children.length === 1 && t >= 0) { const x = c.children[0]; x.titel = `${c.titel}\\${x.titel}`; x.parent = n; c = x; } return c; });
      n.children.forEach(c => deeper(c, t + 1));
    };
    deeper(topNode, -1);
    return topNode;
  }
  const flatten = n => n.children.length ? [...n.files, ...n.children.flatMap(flatten)] : n.files;
  const nodesOf = (n = tree()) => n.children.flatMap(c => [c, ...nodesOf(c)]);
  const find = k => nodesOf().find(n => n.k === k);
  /** All files in the order in which they are shown and processed. */
  const order = () => flatten(tree());

  // ───────── Going into a folder ─────────
  let place = ''; // key of the group whose content the list shows; '' = everything
  /** What the list shows right now. If the folder no longer exists, the next one above applies. */
  function here(b = tree()) {
    if (!place) return b;
    const l = nodesOf(b);
    for (let k = place; ; k = k.replace(/\\[^\\]*$/, '')) {
      const n = l.find(x => x.k === k);
      if (n) { place = k; return n; }
      if (!k.includes('\\')) { place = ''; return b; }
    }
  }
  function goTo(k, focused = '') {
    place = k;
    pruneHidden();
    box.scrollTop = 0;
    if (focused === true) { const r = visibleRows()[0]; if (r) jumpTo(r); else $('#q-pfad button')?.focus(); }
    else if (focused) sections.get(focused)?.in.firstElementChild.focus();
    if (typeof focused === 'string' && focused) sections.get(focused)?.el.scrollIntoView({ block: 'nearest' });
  }
  /** One level up; the folder that was left gets the focus. false = was at the top already. */
  function goUp() {
    const n = here();
    if (!n.k) return false;
    goTo(n.parent.k, n.k);
    return true;
  }
  const rootOf = p => { const k = pathKey(noSlash(p)); return [...roots([...state.files, ...empty.values()]).values()].find(x => inside(k, x[0]))?.[1] || ''; };
  /** These folders stay visible even if nothing is in them (any more). Only inside dropped folders. */
  function keepFolders(l) { for (const p of new Set(l.map(noSlash))) { const w = rootOf(p); if (w) empty.set(pathKey(p), { platz: true, path: `${p}\\-`, root: w }); } }
  const forgetFolders = p => empty.delete(pathKey(noSlash(p)));
  /** A folder has a different name now or lies somewhere else: what is empty, folded, and the opened folder move along. */
  function relocated(by) {
    for (const [k, f] of [...empty]) { empty.delete(k); const p = by(dirname(f.path)); empty.set(pathKey(p), { ...f, path: `${p}\\-`, root: by(f.root) }); }
    const next = k => k.startsWith('o|') ? `o|${pathKey(by(k.slice(2)))}` : k;
    place = next(place);
    closed = new Set([...closed].map(next));
    saveFolded();
  }
  const wereHere = new Set(), pathWas = new WeakMap();
  /** Was this file in the list before during this session? */
  const seen = p => wereHere.has(pathKey(p));
  /** The same for preview texts that need it a hundred times in one go: only valid until the end of the current pass. */
  const orderCached = () => orderCached.l ||= (queueMicrotask(() => { orderCached.l = null; }), order());

  // ───────── Folding ─────────
  const KEY = 'gpu2pass.liste_zu.v1';
  let closed = new Set((x => Array.isArray(x) ? x.filter(k => typeof k === 'string') : [])(load(KEY)));
  const saveFolded = () => { closed = new Set([...closed].slice(-400)); store(KEY, [...closed]); };
  /** Unfold everything that hides this file. */
  function expandTo(f) {
    let open = false;
    if (place && !flatten(here()).includes(f)) { place = ''; open = true; }
    for (const n of nodesOf()) if (n.files.includes(f)) for (let x = n; x?.k; x = x.parent) open = closed.delete(x.k) || open;
    if (open) saveFolded();
    return open;
  }
  /** What is visible: without what is filtered out, without the content of folded groups, in an opened folder only its content. */
  function visibleFiles() {
    const filter = Filter.on(), walk = n => [...filter ? n.files.filter(f => Filter.matches(f)) : n.files, ...n.children.flatMap(c => closed.has(c.k) ? [] : walk(c))], b = here();
    return !filter && !b.k && !b.children.length ? b.files : walk(b);
  }
  /** Rows and headings from top to bottom, the way the arrow keys pass them: [{ f }] or [{ n }]. */
  function visibleRows() {
    const walk = n => [...n.files.filter(f => Filter.matches(f)).map(f => ({ f })), ...n.children.filter(showing).flatMap(c => [{ n: c }, ...closed.has(c.k) ? [] : walk(c)])];
    return walk(here());
  }
  const showing = n => n.files.some(f => Filter.matches(f)) || n.leer && !Filter.on() || n.children.some(showing);
  /** Files of a group with its subgroups that get through the filter. */
  const content = n => flatten(n).filter(f => Filter.matches(f));
  function fold(k, on, deep = false) {
    const n = find(k);
    if (!n) return;
    for (const x of deep ? [n, ...nodesOf(n)] : [n]) if (on) closed.add(x.k); else closed.delete(x.k);
    saveFolded();
    pruneHidden();
    sections.get(k)?.el.scrollIntoView({ block: 'nearest' }); // if the heading was pinned at the top, you would end up somewhere further down otherwise
  }
  function foldAll(on) {
    for (const n of nodesOf()) if (on) closed.add(n.k); else closed.delete(n.k);
    saveFolded();
    pruneHidden();
    if (!on) rows.get(state.sel)?.el.scrollIntoView({ block: 'nearest' });
  }
  /** Something has disappeared (filter, folding): what is invisible is no longer selected, otherwise "Remove" would hit files nobody sees. */
  function pruneHidden() {
    if (many()) {
      const v = new Set(visibleFiles().map(f => f.id)), ids = [...picks.ids].filter(id => v.has(id));
      picks.ids = new Set(ids);
      if (ids.length && !v.has(state.sel)) return nextSel(state.files.findIndex(f => f.id === state.sel));
      if (!ids.length) pickOnly(state.sel);
    }
    Filter.paint();
    renderQueue();
  }
  // Completely finished groups fold on their own if wanted, once when they finish. Whoever opens them again keeps them open.
  const wereDone = new Map();
  const allDone = n => { const l = flatten(n).filter(f => !f.off); return l.length > 0 && l.every(f => f.status === 'done'); };
  function foldFinished(immediately = false) {
    if (!S.app.fertig_zu) return;
    for (const n of nodesOf()) {
      const done = allDone(n), next = done && (immediately || wereDone.get(n.k) === false);
      if (next && !closed.has(n.k)) {
        const el = sections.get(n.k)?.el;
        if (!immediately && (many() && flatten(n).some(f => picks.ids.has(f.id)) || el?.querySelector('.q-inhalt')?.contains(document.activeElement))) continue; // somebody is working here right now, later
        closed.add(n.k);
        saveFolded();
      }
      wereDone.set(n.k, done);
    }
  }
  function toggleFinished() { S.app.fertig_zu = !S.app.fertig_zu; saveSettings(); wereDone.clear(); foldFinished(true); pruneHidden(); }

  // ───────── Changing the order ─────────
  /** Rearrange files of a group among each other; they still share the same places in the whole list. */
  function fill(files, old, next) {
    const replacement = new Map(old.map((f, i) => [f, next[i]]));
    return files.map(f => replacement.get(f) || f);
  }
  const leafNodes = (n = tree()) => [n, ...nodesOf(n)].filter(x => x.files.length);
  /** Move the selection up (-1), down (1) or to the start ('top') of its group. What the filter hides does not count. */
  function shift(sel, where) {
    let l = [...state.files];
    for (const b of leafNodes()) {
      const v = b.files.filter(f => Filter.matches(f) || sel.has(f)), next = where === 'top' ? [...v.filter(f => sel.has(f)), ...v.filter(f => !sel.has(f))] : [...v];
      if (where === 1) next.reverse();
      if (where !== 'top') for (let i = 1; i < next.length; i++) if (sel.has(next[i]) && !sel.has(next[i - 1])) [next[i - 1], next[i]] = [next[i], next[i - 1]];
      if (where === 1) next.reverse();
      l = fill(l, v, next);
    }
    return l;
  }
  /** Sort: within every group, the groups themselves stay where they are. `n` = only this group. */
  function sortBy(fn, n = tree()) {
    let l = [...state.files];
    for (const b of leafNodes(n)) l = fill(l, b.files, [...b.files].sort(fn));
    if (l.every((f, i) => f === state.files[i])) return toast('Ist schon so sortiert.');
    mark('Liste sortiert');
    state.files = l;
    render();
  }
  const byName = (a, b) => a.info.name.localeCompare(b.info.name, 'de', { numeric: true });
  async function byTime(dir, k) {
    if (state.files.some(f => time(f) === undefined)) { toast('Aufnahmezeiten werden gelesen …'); await readTimes(); }
    sortBy((a, b) => !time(a) - !time(b) || dir * ((time(a) || 0) - (time(b) || 0)) || byName(a, b), k ? find(k) : undefined);
  }
  /** What was saved: measured for finished ones, otherwise estimated. */
  const savedBytes = f => f.status === 'done' && counts(f.result, f.job?.mode, f.job) ? f.result.in_bytes - f.result.out_bytes : Potential.gain(f);
  // Columns of the view "Details": ascending comparison, then the name decides
  const ORDER = { name: byName, stand: (a, b) => Object.keys(Filter.STATUS).indexOf(Filter.status(a)) - Object.keys(Filter.STATUS).indexOf(Filter.status(b)), groesse: (a, b) => a.info.size - b.info.size, spart: (a, b) => (a.status === 'done' ? savedBytes(a) : -1) - (b.status === 'done' ? savedBytes(b) : -1),
    laenge: (a, b) => a.info.duration - b.info.duration, format: (a, b) => a.info.codec.localeCompare(b.info.codec), bild: (a, b) => a.info.height - b.info.height || a.info.fps - b.info.fps, datum: (a, b) => (time(a) || 0) - (time(b) || 0) };
  const comparator = (k, dir) => (a, b) => dir * ORDER[k](a, b) || byName(a, b);
  let sorted = null; // { k, dir }
  /** By which column the files shown are really sorted; whoever moves something afterwards no longer sees an arrow. */
  function sortState() {
    if (!sorted) return null;
    const v = comparator(sorted.k, sorted.dir);
    return leafNodes(here()).every(b => b.files.every((f, i) => !i || v(b.files[i - 1], f) <= 0)) ? sorted : null;
  }
  async function byColumn(k) {
    const s = sortState(), dir = s?.k === k ? -s.dir : ['name', 'format', 'stand'].includes(k) ? 1 : -1;
    if (k === 'datum' && state.files.some(f => time(f) === undefined)) await readTimes();
    let l = [...state.files];
    for (const b of leafNodes(here())) l = fill(l, b.files, [...b.files].sort(comparator(k, dir)));
    sorted = { k, dir };
    if (l.some((f, i) => f !== state.files[i])) { mark('Liste sortiert'); state.files = l; }
    render();
  }
  /** Entries for sorting, for the whole list or one group. */
  function sortEntries(k) {
    const go = fn => () => sortBy(fn, k ? find(k) : undefined), l = k ? flatten(find(k)) : state.files;
    return [
      { label: 'Sortieren: Name', fn: go(byName) },
      { label: 'Sortieren: neueste zuerst', fn: () => byTime(-1, k) },
      { label: 'Sortieren: älteste zuerst', fn: () => byTime(1, k) },
      { label: 'Sortieren: größte zuerst', fn: go((a, b) => b.info.size - a.info.size) },
      { label: 'Sortieren: kürzeste zuerst', fn: go((a, b) => a.info.duration - b.info.duration) },
      { label: 'Sortieren: höchste Bitrate zuerst', fn: go((a, b) => b.info.bitrate - a.info.bitrate) },
      { label: l.some(f => f.status !== 'done') ? 'Sortieren: größte Ersparnis zuerst (Schätzung)' : 'Sortieren: größte Ersparnis zuerst', off: !l.some(f => savedBytes(f) > 0), fn: () => { const g = new Map(state.files.map(f => [f, savedBytes(f)])); go((a, b) => g.get(b) - g.get(a))(); } },
    ];
  }
  /** Move a folder among its neighbours: -1, 1, 'top' or `beforeKey` = key of the group it should go in front of (null = to the end). */
  function shiftGroup(k, where, beforeKey) {
    if (!byFolder()) return;
    const b = tree(), n = nodesOf(b).find(x => x.k === k);
    if (!n) return;
    const l = n.parent.children, visible = l.filter(showing), i = visible.indexOf(n), rest = l.filter(x => x !== n);
    const target = where === 'top' ? visible[0] : where === -1 ? visible[Math.max(0, i - 1)] : where === 1 ? visible[i + 2] || null : l.find(x => x.k === beforeKey) || null;
    if (target === n) return;
    rest.splice(target ? rest.indexOf(target) : rest.length, 0, n);
    if (rest.every((x, j) => x === l[j])) return;
    mark('Ordner verschoben');
    n.parent.children = rest;
    state.files = flatten(b);
    render();
  }

  // ───────── Actions for a whole group ─────────
  async function begin(k) {
    if (state.running || !state.tools) return toast(state.running ? 'Erst wenn der laufende Durchgang fertig ist.' : 'ffmpeg fehlt.');
    const n = find(k), l = n ? content(n).filter(f => !f.off) : [], todo = S.mode === 'join' ? l : l.filter(f => f.status !== 'done');
    if (!todo.length) return toast('Hier ist alles fertig oder ausgelassen.');
    await start(todo);
  }
  function pick(k, adding = false) {
    const n = find(k);
    if (!n) return;
    for (const x of [n, ...nodesOf(n)]) closed.delete(x.k); // only what is visible gets selected
    saveFolded();
    const ids = content(n).map(f => f.id);
    if (ids.length) setPicks(adding ? [...picks.ids, ...ids] : ids, ids[0]);
  }
  function takeOut(files, text = 'Ordner herausgenommen') {
    const gone = new Set(idle(files)), i = state.files.indexOf(cur());
    if (!gone.size) return toast('Was gerade läuft, bleibt drin.');
    mark(text);
    const at = state.files.slice(0, i).filter(f => !gone.has(f)).length;
    state.files = state.files.filter(f => !gone.has(f));
    if (cur()) render(); else nextSel(at);
    toast(`${nFiles(gone.size)} aus der Liste genommen – die Videos selbst bleiben, wo sie sind.`, false, { label: 'Rückgängig', fn: undo });
  }
  const fromProfile = name => { const set = profileOf(name), C = pickJob(S); assign(C, merge(pickJobPart(set), set)); return withoutDeleting(C); };
  function profile(k, x, y, keyboard) {
    menu(x, y, Profiles.groups().flatMap((g, i) => [i ? '-' : null, ...g.namen.map(name => ({ label: name, eigen: !Object.hasOwn(BUILTIN, name) && !Object.hasOwn(SHARE, name),
      fn: () => { const n = find(k), c = fromProfile(name); if (n) setCustom(content(n), c); } }))]), keyboard);
  }
  function entries(k, x, y, keyboard) {
    const n = find(k);
    if (!n) return [];
    const l = content(n), free = idle(l), o = !!n.pfad, join = S.mode === 'join', done = free.filter(f => f.status === 'done'), broken = free.filter(f => f.status === 'error');
    const pending = l.filter(f => !f.off && (join || f.status !== 'done')).length, neighbours = n.parent.children.filter(showing), i = neighbours.indexOf(n), current = () => content(find(k) || { files: [], children: [] });
    return [
      { label: 'Öffnen (Eingabe)', fn: () => goTo(k, keyboard) },
      { label: join ? 'Nur diese zusammenfügen' : `${o ? 'Nur diesen Ordner verarbeiten' : 'Nur diese verarbeiten'}${pending ? ` (${pending})` : ''}`, off: state.running || !state.tools || !pending, fn: () => begin(k) },
      { label: 'Auslassen', off: !free.some(f => !f.off), fn: () => setOff(current(), true) },
      { label: 'Wieder mitmachen lassen', off: !free.some(f => f.off), fn: () => setOff(current(), false) },
      broken.length > 0 && { label: `Fehlgeschlagene nochmal (${broken.length})`, fn: () => againAll(current().filter(f => f.status === 'error')) },
      '-',
      { label: `Alle auswählen (${l.length})`, fn: () => pick(k) },
      { label: 'Profil für alle darin …', off: join || !free.length, fn: () => profile(k, x, y, keyboard) },
      { label: 'Angezeigte Einstellungen für alle darin festhalten', off: join || !free.length, fn: () => setCustom(current(), cfg()) },
      { label: 'Eigene Einstellungen verwerfen', off: join || !free.some(f => f.custom), fn: () => setCustom(current(), null) },
      '-',
      ...byFolder() ? [
        { label: 'Ganz nach oben', off: i < 1, fn: () => shiftGroup(k, 'top') },
        { label: 'Nach oben', off: i < 1, fn: () => shiftGroup(k, -1) },
        { label: 'Nach unten', off: i === neighbours.length - 1, fn: () => shiftGroup(k, 1) }] : [],
      { label: 'Darin sortieren …', off: l.length < 2, fn: () => menu(x, y, sortEntries(k), keyboard) },
      '-',
      o && { label: 'Neuer Unterordner …', fn: () => Files.newFolder(n.pfad) },
      o && { label: 'Hier einfügen (Strg+V)', fn: () => Files.paste(n.pfad) },
      o && { label: 'Ordner umbenennen …', off: l.some(f => f.status === 'running'), fn: () => Files.renameFolder(n) },
      o && { label: 'Ordner verschieben nach …', off: l.some(f => f.status === 'running'), fn: () => Files.folderTargets(n, x, y, keyboard) },
      o && { label: 'Aktualisieren (F5)', fn: () => Files.refresh(find(k)) },
      o && { label: 'Im Explorer öffnen', fn: () => invoke('open_file', { path: n.pfad }) },
      '-',
      ...foldEntries(),
      '-',
      { label: `Fertige herausnehmen${done.length ? ` (${done.length})` : ''}`, off: !done.length, fn: () => takeOut(current().filter(f => f.status === 'done'), 'Liste aufgeräumt') },
      { label: o && l.length === flatten(n).length ? `Ordner aus der Liste nehmen (${free.length})` : `${nFiles(free.length)} aus der Liste nehmen`, off: !free.length, danger: true, fn: () => takeOut(current()) },
    ];
  }
  const foldEntries = () => {
    const l = nodesOf();
    return l.length ? [{ label: 'Alle einklappen', off: l.every(n => closed.has(n.k)), fn: () => foldAll(true) }, { label: 'Alle ausklappen', off: !l.some(n => closed.has(n.k)), fn: () => foldAll(false) },
      { label: `${S.app.fertig_zu ? '✓ ' : ''}Fertige von selbst einklappen`, fn: toggleFinished }] : [];
  };

  // ───────── Long names: a common start may shrink, the difference stays readable ─────────
  const DATE = /(?:19|20)\d\d[-._ ]?(?:0[1-9]|1[0-2])[-._ ]?(?:0[1-9]|[12]\d|3[01])/;
  /** How many characters several of these names share at the start. It is cut at a word boundary, never inside a number, always before the date. */
  function commonStart(names) {
    const groups = new Map(), out = new Map();
    for (const n of names) { const s = n.replace(/\.[^.]+$/, ''), k = (/^\D+(?=\d)/.exec(s)?.[0] || s.slice(0, 10)).toLowerCase(); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }
    for (const l of groups.values()) {
      if (l.length < 2) continue;
      let p = l[0];
      for (const s of l) { let i = 0; while (i < p.length && p[i] === s[i]) i++; p = p.slice(0, i); }
      const d = DATE.exec(l[0]);
      if (d && p.length > d.index) p = p.slice(0, d.index); // a common day stays as well: without it you would not know when the clip is from
      p = p.replace(/[^\s._\-()[\]]*$/, '');
      if (p.length >= 6) for (const s of l) if (s.length > p.length) out.set(s, p.length);
    }
    return n => out.get(n.replace(/\.[^.]+$/, '')) || 0;
  }

  // ───────── Display ─────────
  const sections = new Map(); // key → { el, kopf (heading), in, lauf (bar), inhalt (content), html, z }
  const percent = (after, before) => pctChange(after, before);
  /** Counts a group with its subgroups; `n.z` is set on each of them afterwards. */
  function count(n) {
    const z = n.z = { n: 0, fertig: 0, fehler: 0, aus: 0, laeuft: 0, wartet: 0, bytes: 0, vorher: 0, nachher: 0, sicht: 0, leer: n.leer && !Filter.on() ? 1 : 0 };
    for (const f of n.files) {
      const s = Filter.status(f), r = f.result, savings = f.status === 'done' && counts(r, f.job?.mode, f.job);
      z.n++;
      if (s === 'fertig') z.fertig++; else if (s === 'fehler') z.fehler++; else if (s === 'aus') z.aus++; else if (s === 'laeuft') z.laeuft++; else if (f.status === 'queued') z.wartet++;
      z.bytes += savings ? r.in_bytes : f.info.size;
      if (savings) { z.vorher += r.in_bytes; z.nachher += r.out_bytes; }
      if (Filter.matches(f)) z.sicht++;
    }
    for (const c of n.children) { count(c); for (const k in z) z[k] += c.z[k]; }
  }
  /** Summary in words: [status, errors, saved]. */
  function words(z) {
    const t = Language.t;
    return [!z.n ? t('Leer') : z.aus === z.n ? t(`${nFiles(z.n)} · ausgelassen`) : z.fertig === z.n ? t(z.n === 1 ? '1 Datei fertig' : `Alle ${z.n} fertig`) : z.fertig ? t(`${z.fertig} von ${z.n} fertig`) : t(nFiles(z.n)),
      z.fehler ? t(`${z.fehler} Fehler`) : '', z.vorher > z.nachher ? `−${t(fmtBytes(z.vorher - z.nachher))}` : ''];
  }
  /** Heading in one line: subfolders and days (there are quickly hundreds of them). */
  const isSlim = n => n.tiefe > base || n.k.startsWith('tag|');
  let base = 0; // depth of the topmost groups shown
  function headHtml(n) {
    const z = n.z, t = Language.t, [status, error, savings] = words(z), title = n.fest ? n.titel : t(n.titel), p = savings ? t(percent(z.nachher, z.vorher)) : '';
    const long = [t(nFiles(z.n)), z.fertig && t(`${z.fertig} fertig`), z.aus && t(`${z.aus} ausgelassen`), error, t(fmtBytes(z.bytes)), savings && t(`${fmtBytes(z.vorher - z.nachher)} gespart (${percent(z.nachher, z.vorher)})`)].filter(Boolean).join(' · ');
    const right = isSlim(n) ? '' : `<em>${t(fmtBytes(z.bytes))}</em>`, number = isSlim(n) && z.n ? z.fertig === z.n ? `${z.n} ✓` : z.fertig ? `${z.fertig}/${z.n}` : z.n : status;
    return `<button class="q-falt" title="${esc(`${n.pfad ? `${n.pfad}\n` : ''}${long}`)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none"/></svg>${n.pfad ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5h6l2 2.5h10v9.5H3z" fill="none"/></svg>' : ''}` +
      `<b>${esc(title)}</b>${right}<span>${error ? `<i class="err">${error}</i>` : ''}<i>${number}</i>${savings ? `${isSlim(n) ? '' : `<i class="ok">${savings}</i>`}<i class="ok">${p}</i>` : ''}</span></button>`;
  }
  function sectionOf(n, row, buildOnly) {
    let s = sections.get(n.k);
    if (!s) {
      const el = document.createElement('section');
      el.setAttribute('role', 'group');
      el.innerHTML = `<div class="q-kopf" translate="no"><div class="q-kopf-in"></div><button class="icon mini q-mehr" tabindex="-1" aria-haspopup="menu"><svg style="stroke-width:3" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" fill="none"/></svg></button><i class="q-lauf" hidden><i></i></i></div><div class="q-inhalt" role="presentation"></div>`;
      el.dataset.k = n.k;
      s = { el, kopf: el.querySelector('.q-kopf'), in: el.querySelector('.q-kopf-in'), lauf: el.querySelector('.q-lauf'), inhalt: el.querySelector('.q-inhalt'), html: '' };
      sections.set(n.k, s);
    }
    const html = headHtml(n), open = !closed.has(n.k), fold = () => s.in.firstElementChild;
    if (html !== s.html) {
      const owns = s.in.contains(document.activeElement);
      s.in.innerHTML = s.html = html;
      if (owns) fold().focus();
    }
    const more = Language.t('Aktionen für alle darin');
    if (s.mehr !== more) { s.mehr = more; const b = s.kopf.querySelector('.q-mehr'); b.title = more; b.setAttribute('aria-label', more); }
    s.n = n;
    const hasSel = !open && flatten(n).some(f => f.id === state.sel);
    s.el.className = ['q-gr', `t${clamp(n.tiefe - base, 0, 3)}`, isSlim(n) && 'schmal', !open && 'zu', hasSel && 'hat-sel', n.z.n > 0 && n.z.aus === n.z.n && 'off'].filter(Boolean).join(' ');
    s.el.setAttribute('aria-label', n.fest ? n.titel : Language.t(n.titel));
    fold().setAttribute('aria-expanded', open);
    fold().tabIndex = hasSel ? 0 : -1;
    s.inhalt.hidden = !open;
    paintRunBar(s);
    if (open) fillBox(s.inhalt, n, row, buildOnly); else s.inhalt.replaceChildren();
    return s.el;
  }
  /** Narrow bar on the heading while something inside is being processed. */
  function paintRunBar(s) {
    const z = s.n.z, on = state.running && z.laeuft + (s.n.tiefe > base ? 0 : z.wartet) > 0;
    s.lauf.hidden = !on;
    if (!on) return;
    const live = flatten(s.n).reduce((a, f) => a + (f.status === 'running' ? clamp(f.prog?.fraction ?? 0, 0, 1) : 0), 0), parts = z.n - z.aus;
    s.lauf.firstElementChild.style.width = `${parts ? (z.fertig + z.fehler + live) / parts * 100 : 0}%`;
  }
  const running = () => { for (const s of sections.values()) if (s.el.isConnected && s.n.z.laeuft) paintRunBar(s); };
  /** Bring the children of `box` to the state of `n`. Rows and headings stay the same elements, otherwise clicks that fall into a redraw would get lost. */
  function fillBox(box, n, row, used) {
    const l = n.files.filter(f => Filter.matches(f)), here = commonStart(n.files.map(f => f.info.name)), common = x => Math.max(here(x), everywhere(x));
    const wanted = [...l.map(f => row(f, common(f.info.name))), ...n.children.filter(c => c.z.sicht || c.z.leer).map(c => { used.add(c.k); return sectionOf(c, row, used); })];
    if (!wanted.length && (box === list$ || Filter.on())) wanted.push(Filter.on() || !state.files.length ? Filter.emptyHint : nothingHere);
    if (box === list$ && QueueView.kindNow() === 'details') wanted.unshift(QueueView.paintHead());
    const have = new Set(wanted);
    for (const el of [...box.children]) if (!have.has(el)) el.remove();
    let at = box.firstElementChild;
    for (const el of wanted) if (at === el) at = at.nextElementSibling; else box.insertBefore(el, at);
  }
  /** Draws the list; `row(f, n)` provides the element of a file, `n` = length of the common start of the names. Returns how many the filter shows. */
  const list$ = $('#queue-list'), nothingHere = Object.assign(document.createElement('p'), { className: 'q-empty', textContent: 'Dieser Ordner ist leer.' });
  let everywhere = () => 0; // common start in the whole list: helps groups that contain only one file
  function draw(box, row) {
    const headKey = document.activeElement?.closest?.('.q-kopf')?.parentElement.dataset.k, b = tree(), used = new Set();
    count(b);
    everywhere = b.children.length ? commonStart(state.files.map(f => f.info.name)) : () => 0;
    height();
    for (const f of state.files) if (pathWas.get(f) !== f.path) { pathWas.set(f, f.path); wereHere.add(pathKey(f.path)); }
    const h = here(b);
    base = h.tiefe + 1;
    paintPath(h);
    fillBox(box, h, row, used);
    const firstOne = !box.querySelector('[tabindex="0"]') && box.querySelector('.q-falt, .q-item');
    if (firstOne) firstOne.tabIndex = 0;
    if (headKey && !document.activeElement?.closest?.('.q-kopf')) sections.get(headKey)?.in.firstElementChild.focus();
    for (const k of sections.keys()) if (!used.has(k) && !sections.get(k).el.isConnected) sections.delete(k);
    if (['tag', 'monat'].includes(kind()) && !reading && state.files.some(f => time(f) === undefined)) setTimeout(readTimes, 0);
    return b.z.sicht;
  }
  const emptyFolders = () => { sections.clear(); place = ''; paintPath(null); height(); };
  // ───────── Path bar ─────────
  const path$ = $('#q-pfad'), ICONS = { hoch: 'M12 19V6M6 11.5L12 5.5l6 6', neu: 'M12 19H3V5h6l2 3h9v4M18 15v6M15 18h6', lesen: 'M19 12a7 7 0 11-2.2-5.1M19 4.5V8h-3.5' };
  const button = (act, text) => `<button class="icon mini" data-tu="${act}" title="${text}" aria-label="${text}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[act]}" fill="none"/></svg></button>`;
  function paintPath(h) {
    const show = h && (h.k || large() && byFolder());
    path$.hidden = !show;
    if (!show) return;
    const trail = [];
    for (let n = h; n?.k; n = n.parent) trail.unshift(n);
    const html = `${h.k ? button('hoch', 'Eine Ebene höher (Rücktaste)') : ''}<ol><li><button data-k="">Alle</button></li>${trail.map((n, i) => `<li><button data-k="${esc(n.k)}"${n.fest ? ' translate="no"' : ''} title="${esc(n.pfad || n.titel)}"${i === trail.length - 1 ? ' aria-current="page"' : ''}>${esc(n.titel)}</button></li>`).join('')}</ol>${h.pfad ? button('neu', 'Neuer Ordner') : ''}${byFolder() ? button('lesen', 'Aktualisieren (F5)') : ''}`;
    if (paintPath.html === html) return;
    const owns = path$.contains(document.activeElement);
    path$.innerHTML = paintPath.html = html;
    path$.querySelector('ol').scrollLeft = 1e5; // the end counts
    if (owns) path$.querySelector('button')?.focus();
  }
  path$.addEventListener('click', ev => {
    const b = ev.target.closest('button'), act = b?.dataset.tu, h = here();
    if (!b) return;
    if (act === 'hoch') goUp(); else if (act === 'neu') Files.newFolder(h.pfad); else if (act === 'lesen') Files.refresh(h.k ? h : null); else goTo(b.dataset.k);
  });
  // ───────── Large view: the list covers preview and timeline ─────────
  const large = () => document.body.classList.contains('liste-gross');
  function toggleLarge(on = !S.app.liste_gross) { S.app.liste_gross = on; saveSettings(); if (on) video.pause(); height(); renderQueue(); rows.get(state.sel)?.el.scrollIntoView({ block: 'nearest' }); }
  // ───────── Full height: with many files the list reaches down to the bottom, the timeline is only below the preview then ─────────
  const isTall = () => document.body.classList.contains('liste-hoch');
  function height() {
    const w = S.app.liste_hoch, n = state.files.length, on = w === 'an' || w !== 'aus' && n >= (isTall() ? 5 : 8);
    if (on !== isTall()) document.body.classList.toggle('liste-hoch', on);
    const g = S.app.liste_gross && n > 0, b = $('#btn-gross');
    if (g !== large()) { document.body.classList.toggle('liste-gross', g); QueueView.apply(); }
    b.hidden = !n;
    b.classList.toggle('on', g);
    if (b.getAttribute('aria-pressed') !== String(g)) b.setAttribute('aria-pressed', g);
  }
  const toggleHeight = () => ({ label: `${isTall() ? '✓ ' : ''}Liste über die ganze Höhe`, fn: () => { S.app.liste_hoch = isTall() ? 'aus' : 'an'; saveSettings(); height(); } });

  $('#btn-gross').onclick = () => toggleLarge();

  // ───────── Mouse and keys on the heading ─────────
  const box = $('#queue-list'), keyOf = el => el?.closest?.('.q-kopf')?.parentElement.dataset.k;
  const open = (k, x, y, keyboard) => menu(x, y, entries(k, x, y, keyboard), keyboard);
  box.addEventListener('click', ev => {
    const k = keyOf(ev.target);
    if (k === undefined) return;
    if (ev.target.closest('.q-mehr')) { const r = ev.target.closest('.q-mehr').getBoundingClientRect(); open(k, r.left, r.bottom + 2, !byMouse); }
    else if (ev.ctrlKey || ev.metaKey) pick(k, true);
    else if (ev.detail === 2 && !ev.shiftKey) { fold(k, !closed.has(k)); goTo(k); } // a double-click goes in; the first click had folded it, that is taken back
    else if (ev.detail < 2) fold(k, !closed.has(k), ev.shiftKey);
  });
  box.addEventListener('contextmenu', ev => {
    const k = keyOf(ev.target);
    if (k === undefined) return;
    const r = ev.target.getBoundingClientRect(), key = !ev.clientX && !ev.clientY || ev.button !== 2;
    open(k, ...key ? [r.left + 20, r.bottom, true] : [ev.clientX, ev.clientY]);
  });
  /** There with the arrows. On a heading a multiple selection no longer applies, otherwise it would be unclear what Del hits. */
  const jumpTo = x => { if (x.n) { if (many()) unpick(); sections.get(x.n.k)?.in.firstElementChild.focus(); } else if (x.f.id === state.sel) { if (many()) unpick(); rows.get(x.f.id)?.el.focus(); } else { select(x.f.id); rows.get(x.f.id)?.el.focus(); } };
  /** Keys while a heading has the focus, and ← in a row; true = done. The space bar folds (button), Enter goes in. */
  function onKey(ev) {
    const k = keyOf(ev.target), row = ev.target.closest?.('.q-item');
    if (ev.ctrlKey || ev.metaKey || k === undefined && !row) return false;
    if (k === undefined) {
      if (ev.altKey || ev.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(ev.key) || !row.closest('.q-gr')) return false;
      ev.preventDefault();
      if (ev.key === 'ArrowLeft') row.closest('.q-gr').querySelector('.q-falt').focus();
      return true;
    }
    if (ev.altKey) {
      if (!byFolder() || !['ArrowUp', 'ArrowDown'].includes(ev.key)) return false;
      ev.preventDefault();
      shiftGroup(k, ev.key === 'ArrowUp' ? -1 : 1);
      sections.get(k)?.el.scrollIntoView({ block: 'nearest' });
      return true;
    }
    const l = visibleRows(), i = l.findIndex(x => x.n?.k === k), n = l[i]?.n;
    if (!n) return false;
    const fn = { ArrowUp: () => l[i - 1] && jumpTo(l[i - 1]), ArrowDown: () => l[i + 1] && jumpTo(l[i + 1]), Home: () => jumpTo(l[0]), End: () => jumpTo(l.at(-1)),
      ArrowRight: () => closed.has(k) ? fold(k, false) : l[i + 1] && jumpTo(l[i + 1]), ArrowLeft: () => closed.has(k) || !n.files.length && !n.children.length ? n.parent.k && jumpTo({ n: n.parent }) : fold(k, true),
      Enter: () => goTo(k, true), Delete: () => { if (ev.repeat) return; takeOut(content(n)); const r = visibleRows(); if (r.length) jumpTo(r[Math.min(i, r.length - 1)]); } }[ev.key];
    if (!fn || ev.shiftKey) return false;
    ev.preventDefault();
    fn();
    return true;
  }
  Palette.source(() => nodesOf().length ? foldEntries().filter(x => !x.off).map(x => ({ group: 'Warteschlange', text: x.label, hints: 'Ordner Gruppen zuklappen aufklappen', fn: x.fn })) : []);
  Palette.source(() => { const x = toggleHeight(); return [{ group: 'Warteschlange', text: x.label.replace('✓ ', ''), info: isTall() ? 'aktiv' : '', hints: 'groß lang Platz Layout', fn: x.fn }, state.files.length > 0 && { group: 'Warteschlange', text: 'Große Liste', info: large() ? 'aktiv' : '', hints: 'Explorer Dateien breit Vorschau ausblenden', fn: () => toggleLarge() },
    place && { group: 'Warteschlange', text: 'Eine Ebene höher', hints: 'zurück Ordner verlassen', fn: goUp }].filter(Boolean); });
  return { KINDS, kind, byFolder, here, goTo, goUp, large, toggleLarge, byColumn, sortState, readTimes, files: n => flatten(n), rootOf, relocated, keepFolders, forgetFolders, seen, order, orderCached, visibleFiles, visibleRows, find, nodesOf, leafNodes, fill, shift, sortEntries, shiftGroup, foldAll, foldEntries, pruneHidden, expandTo, foldFinished, draw, emptyFolders, toggleHeight, running, onKey, jumpTo, time, timeFromName, istZu: k => closed.has(k) };
})();
