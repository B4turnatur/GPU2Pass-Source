// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – multiple selection in the queue: click as in Windows Explorer, keys, bar and actions for many files.
'use strict';

// `state.sel` stays the file in the preview and always belongs to the selection. `picks.anchor` = Shift+click counts from here.
// `picks.hot` = the last click was in the list. Clicks release the focus on purpose, so this has to be remembered.
const picks = { ids: new Set(), anchor: null, hot: false };
const picked = () => many() ? Groups.order().filter(f => picks.ids.has(f.id)) : state.files.filter(f => picks.ids.has(f.id)); // in the order shown
const many = () => picks.ids.size > 1;
const nFiles = n => `${n} ${n === 1 ? 'Datei' : 'Dateien'}`;

function pickOnly(id) { picks.ids = new Set(id ? [id] : []); picks.anchor = id; }
/** Forget files that have disappeared; the preview file always belongs to it. Runs before every redraw of the list. */
function syncPicks() {
  const here = new Set(state.files.map(f => f.id));
  for (const id of picks.ids) if (!here.has(id)) picks.ids.delete(id);
  if (!here.has(state.sel)) return;
  if (!picks.ids.has(state.sel)) picks.ids = new Set([state.sel]);
  if (many()) { // Several selected always means: all of them visible. Otherwise something would slip out of the filter while processing and stay selected unseen
    const v = new Set(Groups.visibleFiles().map(f => f.id));
    if (!v.has(state.sel)) pickOnly(state.sel); else for (const id of picks.ids) if (!v.has(id)) picks.ids.delete(id);
  }
  if (!here.has(picks.anchor)) picks.anchor = state.sel;
}
/** Set the selection. `lead` goes into the preview, or if it does not belong to it, the nearest selected file. */
function setPicks(ids, lead = state.sel) {
  picks.ids = new Set(ids);
  if (picks.ids.has(lead)) return lead === state.sel ? render() : select(lead, true);
  nextSel(state.files.findIndex(f => f.id === lead));
}
/** New preview file from position i: preferably one that is still selected, otherwise the neighbour. */
function nextSel(i) {
  const j = state.files.findIndex((f, k) => k >= i && picks.ids.has(f.id)), rest = picked();
  if (rest.length) return select((state.files[j] || rest.at(-1)).id, true);
  const v = new Set(Groups.visibleFiles()), near = state.files.find((f, k) => k >= i && v.has(f)) || state.files.findLast((f, k) => k < i && v.has(f)); // rather one that is visible
  select((near || state.files[clamp(i, 0, state.files.length - 1)])?.id ?? null, false, true);
}
function pickRange(to, add) {
  const l = Groups.visibleFiles(), indexOf = id => l.findIndex(f => f.id === id), b = indexOf(to), a = [picks.anchor, state.sel].map(indexOf).find(i => i >= 0) ?? b; // start is folded away: then from here
  const ids = l.slice(Math.min(a, b), Math.max(a, b) + 1).map(f => f.id);
  if (indexOf(picks.anchor) < 0) picks.anchor = l[a]?.id ?? to;
  setPicks(add ? [...picks.ids, ...ids] : ids, to);
}
function pickClick(id, ev) {
  const ctrl = ev.ctrlKey || ev.metaKey;
  if (ev.shiftKey) return pickRange(id, ctrl);
  if (ctrl) {
    const ids = new Set(picks.ids), out = ids.delete(id);
    if (!out) ids.add(id);
    if (!ids.size) return; // the last one stays selected
    picks.anchor = id;
    return setPicks(ids, out && id !== state.sel ? state.sel : id);
  }
  document.activeElement?.closest?.('.q-item')?.blur(); // plain click: the keys belong to the preview again
  if (id !== state.sel) return select(id);
  pickOnly(id);
  render();
}
const pickAll = () => { const l = Groups.visibleFiles(); if (l.length) setPicks(l.map(f => f.id)); else if (state.files.length) toast('Alles ist eingeklappt. Zum Auswählen erst einen Ordner öffnen.'); }; // only what is visible
function pickInvert() {
  const ids = Groups.visibleFiles().filter(f => !picks.ids.has(f.id)).map(f => f.id);
  if (ids.length) { picks.anchor = ids[0]; setPicks(ids); } else unpick();
}
function unpick() { pickOnly(state.sel); render(); }
window.addEventListener('pointerdown', ev => { if (!ev.target.closest('.menu, .toast, dialog')) picks.hot = !!ev.target.closest('.queue'); }, true);

/** Keys as in Explorer: Enter opens, Backspace goes up, Ctrl+X, Ctrl+V, Ctrl+Del (recycle bin). Del alone only takes files off the list. */
function fileKey(ev) {
  const el = ev.target, row = el.closest?.('.q-item'), head = el.closest?.('.q-kopf')?.parentElement.dataset.k, free = el === document.body && picks.hot;
  if (ev.altKey || ev.shiftKey || ev.repeat || !row && head === undefined && !free && !el.closest?.('#q-pfad, #pick-bar')) return false;
  const l = head !== undefined ? [] : many() ? picked() : cur() && Groups.visibleFiles().includes(cur()) ? [cur()] : [], ctrl = ev.ctrlKey || ev.metaKey, k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
  const folder = (head !== undefined ? Groups.find(head)?.pfad : Groups.here().pfad) || '', target = () => folder || (l.length === 1 && Groups.byFolder() ? dirname(l[0].path) : '');
  const fn = ctrl ? { x: l.length && (() => Files.cut(l)), v: () => Files.paste(target(), folder), Delete: l.length && (() => Files.toTrash(l)) }[k]
    : { Backspace: Groups.here().k && Groups.goUp, Enter: l.length === 1 && (row || free) && (() => Files.open(l[0])) }[k];
  if (!fn) return false;
  ev.preventDefault();
  fn();
  return true;
}
/** Keys of the list; true = done. Applies with the focus in the list, or as long as several are selected there after a click. */
function pickKey(ev) {
  if (Groups.onKey(ev) || fileKey(ev)) return true;
  const row = ev.target.closest?.('.q-item'), free = ev.target === document.body && picks.hot, inList = row || ev.target.closest?.('#pick-bar') || free && many();
  if (!cur() || ev.altKey || ev.target.closest?.('input, select, textarea')) return false;
  const ctrl = ev.ctrlKey || ev.metaKey, l = Groups.visibleFiles(), i = l.indexOf(cur()), last = l.length - 1;
  let fn = null, head = false;
  if (ctrl) { if ((inList || free || ev.target.closest?.('.q-kopf')) && !ev.shiftKey && ev.key.toLowerCase() === 'a') fn = pickAll; }
  else if (inList) {
    const to = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: last }[ev.key];
    if (to !== undefined && !ev.shiftKey && Groups.kind()) fn = () => { // headings lie on the way too
      const r = Groups.visibleRows(), j = r.findIndex(x => x.f === cur()), z = r[clamp({ ArrowUp: j - 1, ArrowDown: j + 1, Home: 0, End: r.length - 1 }[ev.key], 0, r.length - 1)];
      if (z) { head = !!z.n; Groups.jumpTo(z); }
    };
    else if (to !== undefined) fn = () => { const id = l[clamp(to, 0, last)]?.id; if (!id) return; if (ev.shiftKey) pickRange(id); else if (id !== state.sel) select(id); else if (many()) unpick(); };
    else if (ev.key === 'Delete') fn = () => ev.repeat || removePicked();
    else if (ev.key === ' ' && !ev.target.closest?.('button')) fn = () => ev.repeat || setOff(picked(), !allOff(picked()));
    else if (ev.key === 'Escape' && many() && !crop.on) fn = unpick;
  }
  if (!fn) return false;
  ev.preventDefault();
  fn();
  if (!head && !(free && ev.key === 'Escape')) rows.get(state.sel)?.el.focus(); // from here on the keyboard really is in the list
  return true;
}

// ───────── Actions for many files: each one is exactly one undo step, running files stay untouched ─────────
const idle = files => files.filter(f => f.status !== 'running');
const allOff = files => { const l = idle(files); return l.length > 0 && l.every(f => f.off); };
const label = (n, one, more) => n === 1 ? `Datei ${one}` : `${n} Dateien ${more || one}`;
function setOff(files, off) {
  const list = idle(files).filter(f => f.off !== off);
  if (!list.length) return toast(idle(files).length ? `${off ? 'Wird schon ausgelassen' : 'Macht schon mit'}.` : 'Was gerade läuft, bleibt drin.');
  mark(label(list.length, off ? 'ausgelassen' : 'macht wieder mit', off ? '' : 'machen wieder mit'));
  for (const f of list) { f.off = off; if (!off && working() && f.status === 'ready') f.status = 'queued'; }
  render();
}
function removePicked() {
  const gone = new Set(idle(picked())), i = state.files.indexOf(cur());
  if (!gone.size) return toast('Was gerade läuft, bleibt drin.');
  mark(label(gone.size, 'herausgenommen'));
  const at = state.files.slice(0, i).filter(f => !gone.has(f)).length;
  state.files = state.files.filter(f => !gone.has(f));
  if (cur()) render(); else nextSel(at);
  if (gone.size > 1) toast(`${gone.size} Dateien aus der Liste genommen – die Videos selbst bleiben, wo sie sind.`, false, { label: 'Rückgängig', fn: undo });
}
/** Apply a new order if something really changes. */
function reorder(list, n) {
  if (list.every((f, i) => f === state.files[i])) return;
  mark(label(n, 'verschoben'));
  state.files = list;
  render();
}
/** Move the selection up (-1), down (1) or to the very top ('top'); their order among each other stays. In groups every file stays in its own. */
function movePicked(where) {
  const sel = new Set(picked());
  reorder(Groups.shift(sel, where), sel.size);
}
/** Dragged with the mouse: put `f` (and with it the selection from the same group, if it belongs to it) in front of the file at position `to` of the group. */
const dragged = f => picks.ids.has(f.id) ? picked() : [f];
function dropAt(f, to) {
  const l = (Groups.leafNodes().find(b => b.files.includes(f))?.files || []).filter(x => Filter.matches(x)), list = dragged(f).filter(x => l.includes(x));
  const rest = l.filter(x => !list.includes(x)), at = l.slice(0, to).filter(x => !list.includes(x)).length;
  reorder(Groups.fill(state.files, l, [...rest.slice(0, at), ...list, ...rest.slice(at)]), list.length);
}
/** Step that can also bring back state, result and own settings of these files (see swapJobs). */
function markJobs(text, files, change) {
  const step = mark(text), what = files.map(f => [f, jobState(f)]);
  files.forEach(change);
  step.jobs = what.map(([f, old]) => ({ f, old, now: jobState(f), rev: f.rev || 0 }));
  render();
}
const jobState = f => ({ status: f.status, result: f.result, error: f.error, custom: f.custom, fassung: f.fassung });
/** For undo and redo: back to the old state; returns the opposite step. What has been processed again since keeps its result. */
function swapJobs(jobs) {
  const same = (a, b) => a === b || ['ready', 'queued'].includes(a) && ['ready', 'queued'].includes(b);
  return jobs?.map(({ f, old, now, rev }) => {
    const here = jobState(f);
    if (f.status === 'running' || rev !== (f.rev || 0)) return { f, old: now, now: old, rev };
    f.custom = old.custom;
    f.fassung = old.fassung;
    if (f.result === now.result && same(f.status, now.status)) {
      Object.assign(f, { status: old.status, result: old.result, error: old.error });
      if (f.status === 'queued' && !working()) f.status = 'ready';
    }
    return { f, old: here, now: jobState(f), rev };
  });
}
const canAgain = f => ['done', 'error', 'cancelled'].includes(f.status) || working() && f.status === 'ready' && !f.off;
function againAll(files) {
  if (files.length) markJobs(label(files.length, 'nochmal'), files, f => { f.status = working() ? 'queued' : 'ready'; f.result = f.prog = null; f.error = ''; f.nochmal = true; });
}
/** Set own settings for all of them (template) or drop them (null). */
function setCustom(files, from) {
  const text = o => JSON.stringify(pickJob(o)), list = idle(files).filter(f => from ? !f.custom || text(f.custom) !== text(from) : f.custom);
  if (!list.length) return toast(from ? 'Die Einstellungen sind schon überall gleich.' : 'Hier gibt es nichts zu verwerfen.');
  markJobs(from ? 'Einstellungen übertragen' : 'Eigene Einstellungen verworfen', list, f => {
    const what = text(f.custom || S);
    f.custom = from ? pickJob(from) : null;
    if (text(f.custom || S) !== what) touched(f);
  });
  toast(from ? `Einstellungen auf ${nFiles(list.length)} übertragen.` : `${nFiles(list.length)} wieder mit den allgemeinen Einstellungen.`);
}
/** Process only the selection. Skipped ones take part for this, finished ones only run again after a question. */
async function startPicked(redo = false) {
  if (state.running || !state.tools) return toast(state.running ? 'Erst wenn der laufende Durchgang fertig ist.' : 'ffmpeg fehlt.');
  const all = picked(), join = S.mode === 'join', todo = join || redo ? all : all.filter(f => f.status !== 'done');
  if (!todo.length) return toast(all.length === 1 ? 'Die Datei ist schon fertig.' : 'Die Auswahl ist schon fertig.', false, { label: 'Nochmal', fn: () => startPicked(true) });
  const off = todo.filter(f => f.off).length, done = all.length - todo.length;
  if (redo) todo.forEach(f => { f.nochmal = true; });
  await start(todo);
  if (state.running && (off || done)) toast([off && `${off} ausgelassene ${off === 1 ? 'Datei macht' : 'Dateien machen'} wieder mit`, done && `${done} schon fertig, übersprungen`].filter(Boolean).join(' · ') + '.');
}

// ───────── Bar and menu ─────────
function paintPicks() {
  const bar = $('#pick-bar'), list = many() ? picked() : [], what = bar.hidden;
  bar.hidden = !list.length;
  if (!list.length) return;
  const free = idle(list), text = `${list.length} gewählt`;
  if ($('#pick-n').textContent !== text) $('#pick-n').textContent = text; // otherwise a screen reader reads it out over and over
  $('#pick-size').textContent = fmtBytes(list.reduce((a, f) => a + f.info.size, 0));
  $('#pick-off').textContent = allOff(list) ? 'Mitmachen' : 'Auslassen';
  $('#pick-off').disabled = $('#pick-del').disabled = !free.length;
  $('#pick-start').disabled = state.running || !state.tools;
  const done = Replace.ready(list).length; // if all selected ones are done, there is nothing to start
  $('#pick-ersetzen').hidden = !done;
  $('#pick-ersetzen').textContent = `${done} ersetzen …`;
  $('#pick-start').hidden = done === list.length;
  if (what) rows.get(state.sel)?.el.scrollIntoView({ block: 'nearest' }); // the bar takes away space at the bottom
}
$('#pick-off').onclick = () => setOff(picked(), !allOff(picked()));
$('#pick-start').onclick = () => startPicked();
$('#pick-del').onclick = removePicked;
$('#pick-ersetzen').onclick = () => Replace.fromList(picked());
$('#btn-ersetzen').onclick = () => Replace.fromList();
$('#pick-none').onclick = unpick;

// ───────── Draw a frame: from an empty spot, in "Details" also from beside the name ─────────
const Marquee = (() => {
  const box = $('#queue-list'), el = Object.assign(document.createElement('div'), { className: 'q-rahmen', hidden: true });
  document.body.append(el);
  let r = null;
  /** Does a frame begin here instead of a drag? */
  function takes(ev) {
    const row = ev.target.closest('.q-item');
    if (ev.target.closest('button, .q-kopf, .d-kopf')) return false;
    return !row || QueueView.kindNow() === 'details' && !ev.target.closest('.q-name, .q-bild') && !picks.ids.has(row.dataset.id);
  }
  const onBar = ev => ev.target === box && ev.clientX > box.getBoundingClientRect().left + box.clientWidth;
  box.addEventListener('pointerdown', ev => {
    if (ev.button !== 0 || !state.files.length || onBar(ev) || !takes(ev)) return;
    r = { x: ev.clientX, y: ev.clientY + box.scrollTop, id: ev.pointerId, on: false, leer: !ev.target.closest('.q-item'), vorher: ev.ctrlKey ? [...picks.ids] : [], ids: [] };
  });
  function paint(ev) {
    const b = box.getBoundingClientRect(), y0 = r.y - box.scrollTop, x = clamp(ev.clientX, b.left, b.right), y = clamp(ev.clientY, b.top, b.bottom);
    const l = Math.min(r.x, x), re = Math.max(r.x, x), o = Math.min(y0, y), u = Math.max(y0, y);
    Object.assign(el.style, { left: `${l}px`, top: `${Math.max(o, b.top)}px`, width: `${re - l}px`, height: `${Math.min(u, b.bottom) - Math.max(o, b.top)}px` });
    r.ids = [];
    for (const n of box.querySelectorAll('.q-item')) {
      const q = n.getBoundingClientRect(), hit = q.top < u && q.bottom > o && q.left < re && q.right > l;
      if (hit) r.ids.push(n.dataset.id);
      n.classList.toggle('im-rahmen', hit);
    }
  }
  box.addEventListener('pointermove', ev => {
    if (!r || !r.on && Math.hypot(ev.clientX - r.x, ev.clientY + box.scrollTop - r.y) < 6) return;
    if (!r.on) { r.on = true; box.setPointerCapture(r.id); el.hidden = false; }
    const b = box.getBoundingClientRect();
    r.ev = ev;
    clearInterval(r.uhr);
    const pace = ev.clientY < b.top + 24 ? -14 : ev.clientY > b.bottom - 24 ? 14 : 0;
    if (pace) r.uhr = setInterval(() => { box.scrollTop += pace; paint(r.ev); }, 16); // goes on even while the mouse rests at the edge
    paint(ev);
  });
  function end(ev) {
    const a = r;
    r = null;
    if (!a) return;
    clearInterval(a.uhr);
    if (!a.on) { if (a.leer && ev.type === 'pointerup' && many()) unpick(); return; } // a click into empty space clears a multiple selection
    el.hidden = true;
    box.querySelectorAll('.im-rahmen').forEach(n => n.classList.remove('im-rahmen'));
    box.addEventListener('click', e => e.stopImmediatePropagation(), { capture: true, once: true });
    setTimeout(() => box.dispatchEvent(new Event('click')), 0);
    if (ev.type !== 'pointerup') return;
    const ids = [...new Set([...a.vorher, ...a.ids])].filter(byId);
    if (ids.length) { picks.anchor = a.ids[0] || picks.anchor; setPicks(ids, ids.includes(state.sel) ? state.sel : a.ids[0]); } else if (many()) unpick();
  }
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
  return { takes };
})();

function pickMenu(x, y, keyboard) {
  const list = picked(), free = idle(list), rest = state.files.filter(f => !picks.ids.has(f.id)), join = S.mode === 'join', f = cur(), redo = list.filter(canAgain);
  menu(x, y, [
    { label: join ? 'Nur diese zusammenfügen' : 'Nur diese verarbeiten', off: state.running || !state.tools, fn: () => startPicked() },
    { label: 'Auslassen', off: !free.some(x => !x.off), fn: () => setOff(list, true) },
    { label: 'Wieder mitmachen lassen', off: !free.some(x => x.off), fn: () => setOff(list, false) },
    { label: 'Alle anderen auslassen', off: !idle(rest).some(x => !x.off), fn: () => setOff(rest, true) },
    { label: 'Nochmal verarbeiten', off: !redo.length, fn: () => againAll(picked().filter(canAgain)) },
    '-',
    ...Versions.selectionEntries(),
    ...QueueView.selectionEntries(),
    '-',
    ...Files.entries(list, x, y, keyboard),
    { label: 'In einen neuen Ordner …', fn: () => Files.newFolder(dirname(list[0].path), list) },
    { label: `Umbenennen … (${Shortcuts.show('umbenennen')})`, off: free.length < list.length, fn: () => Files.rename(list) },
    '-',
    { label: 'Ganz nach oben', fn: () => movePicked('top') },
    { label: 'Nach oben', fn: () => movePicked(-1) },
    { label: 'Nach unten', fn: () => movePicked(1) },
    '-',
    { label: 'Eigene Einstellungen der Vorschau-Datei auf alle', off: join || !f.custom, fn: () => setCustom(list, f.custom) },
    { label: 'Eigene Einstellungen verwerfen', off: join || !free.some(x => x.custom), fn: () => setCustom(list, null) },
    '-',
    { label: `${nFiles(free.length)} aus der Liste nehmen`, off: !free.length, danger: true, fn: removePicked },
  ], keyboard);
}
