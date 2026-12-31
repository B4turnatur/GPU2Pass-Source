// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Mehrfachauswahl in der Warteschlange: anklicken wie im Windows-Explorer, Tasten, Leiste und Sammelaktionen.
'use strict';

// `state.sel` bleibt die Datei in der Vorschau und gehört immer zur Auswahl. `picks.anchor` = von hier aus zählt Umschalt+Klick.
// `picks.hot` = zuletzt wurde in die Liste geklickt. Klicks geben den Fokus absichtlich frei, daher muss man sich das merken.
const picks = { ids: new Set(), anchor: null, hot: false };
const picked = () => many() ? Groups.order().filter(f => picks.ids.has(f.id)) : state.files.filter(f => picks.ids.has(f.id)); // in der Reihenfolge der Anzeige
const many = () => picks.ids.size > 1;
const nFiles = n => `${n} ${n === 1 ? 'Datei' : 'Dateien'}`;

function pickOnly(id) { picks.ids = new Set(id ? [id] : []); picks.anchor = id; }
/** Verschwundene Dateien vergessen; die Vorschau-Datei gehört immer dazu. Läuft vor jedem Zeichnen der Liste. */
function syncPicks() {
  const here = new Set(state.files.map(f => f.id));
  for (const id of picks.ids) if (!here.has(id)) picks.ids.delete(id);
  if (!here.has(state.sel)) return;
  if (!picks.ids.has(state.sel)) picks.ids = new Set([state.sel]);
  if (many()) { // Mehrere gewählt heißt immer: alle zu sehen. Beim Verarbeiten rutscht sonst etwas aus dem Filter und bliebe unsichtbar gewählt
    const v = new Set(Groups.visibleFiles().map(f => f.id));
    if (!v.has(state.sel)) pickOnly(state.sel); else for (const id of picks.ids) if (!v.has(id)) picks.ids.delete(id);
  }
  if (!here.has(picks.anchor)) picks.anchor = state.sel;
}
/** Auswahl setzen. `lead` kommt in die Vorschau – oder, wenn es nicht dazugehört, die nächstgelegene gewählte Datei. */
function setPicks(ids, lead = state.sel) {
  picks.ids = new Set(ids);
  if (picks.ids.has(lead)) return lead === state.sel ? render() : select(lead, true);
  nextSel(state.files.findIndex(f => f.id === lead));
}
/** Neue Vorschau-Datei ab Stelle i: am liebsten eine, die noch gewählt ist, sonst die Nachbarin. */
function nextSel(i) {
  const j = state.files.findIndex((f, k) => k >= i && picks.ids.has(f.id)), rest = picked();
  if (rest.length) return select((state.files[j] || rest.at(-1)).id, true);
  const v = new Set(Groups.visibleFiles()), near = state.files.find((f, k) => k >= i && v.has(f)) || state.files.findLast((f, k) => k < i && v.has(f)); // lieber eine, die zu sehen ist
  select((near || state.files[clamp(i, 0, state.files.length - 1)])?.id ?? null, false, true);
}
function pickRange(to, add) {
  const l = Groups.visibleFiles(), indexOf = id => l.findIndex(f => f.id === id), b = indexOf(to), a = [picks.anchor, state.sel].map(indexOf).find(i => i >= 0) ?? b; // Anfang eingeklappt: dann ab hier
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
    if (!ids.size) return; // die letzte bleibt gewählt
    picks.anchor = id;
    return setPicks(ids, out && id !== state.sel ? state.sel : id);
  }
  document.activeElement?.closest?.('.q-item')?.blur(); // einfacher Klick: die Tasten gehören wieder der Vorschau
  if (id !== state.sel) return select(id);
  pickOnly(id);
  render();
}
const pickAll = () => { const l = Groups.visibleFiles(); if (l.length) setPicks(l.map(f => f.id)); else if (state.files.length) toast('Alles ist eingeklappt. Zum Auswählen erst einen Ordner öffnen.'); }; // nur, was zu sehen ist
function pickInvert() {
  const ids = Groups.visibleFiles().filter(f => !picks.ids.has(f.id)).map(f => f.id);
  if (ids.length) { picks.anchor = ids[0]; setPicks(ids); } else unpick();
}
function unpick() { pickOnly(state.sel); render(); }
window.addEventListener('pointerdown', ev => { if (!ev.target.closest('.menu, .toast, dialog')) picks.hot = !!ev.target.closest('.queue'); }, true);

/** Tasten wie im Explorer: Eingabe öffnet, Rücktaste geht hinauf, Strg+X, Strg+V, Strg+Entf (Papierkorb). Entf allein nimmt nur aus der Liste. */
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
/** Tasten der Liste; true = erledigt. Gilt mit Fokus in der Liste oder solange nach einem Klick dort mehrere gewählt sind. */
function pickKey(ev) {
  if (Groups.onKey(ev) || fileKey(ev)) return true;
  const row = ev.target.closest?.('.q-item'), free = ev.target === document.body && picks.hot, inList = row || ev.target.closest?.('#pick-bar') || free && many();
  if (!cur() || ev.altKey || ev.target.closest?.('input, select, textarea')) return false;
  const ctrl = ev.ctrlKey || ev.metaKey, l = Groups.visibleFiles(), i = l.indexOf(cur()), last = l.length - 1;
  let fn = null, head = false;
  if (ctrl) { if ((inList || free || ev.target.closest?.('.q-kopf')) && !ev.shiftKey && ev.key.toLowerCase() === 'a') fn = pickAll; }
  else if (inList) {
    const to = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: last }[ev.key];
    if (to !== undefined && !ev.shiftKey && Groups.kind()) fn = () => { // Überschriften liegen mit auf dem Weg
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
  if (!head && !(free && ev.key === 'Escape')) rows.get(state.sel)?.el.focus(); // ab hier steht die Tastatur wirklich in der Liste
  return true;
}

// ───────── Sammelaktionen: jede ist genau ein Rückgängig-Schritt, laufende Dateien bleiben unberührt ─────────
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
/** Neue Reihenfolge übernehmen, wenn sich wirklich etwas ändert. */
function reorder(list, n) {
  if (list.every((f, i) => f === state.files[i])) return;
  mark(label(n, 'verschoben'));
  state.files = list;
  render();
}
/** Auswahl nach oben (-1), unten (1) oder ganz nach oben ('top'); die Reihenfolge untereinander bleibt. In Gruppen bleibt jede Datei in ihrer. */
function movePicked(where) {
  const sel = new Set(picked());
  reorder(Groups.shift(sel, where), sel.size);
}
/** Mit der Maus gezogen: `f` (und mit ihm die Auswahl aus derselben Gruppe, falls es dazugehört) vor die Datei an Stelle `to` der Gruppe legen. */
const dragged = f => picks.ids.has(f.id) ? picked() : [f];
function dropAt(f, to) {
  const l = (Groups.leafNodes().find(b => b.files.includes(f))?.files || []).filter(x => Filter.matches(x)), list = dragged(f).filter(x => l.includes(x));
  const rest = l.filter(x => !list.includes(x)), at = l.slice(0, to).filter(x => !list.includes(x)).length;
  reorder(Groups.fill(state.files, l, [...rest.slice(0, at), ...list, ...rest.slice(at)]), list.length);
}
/** Schritt, der auch Stand, Ergebnis und eigene Einstellungen dieser Dateien zurückholen kann (siehe swapJobs). */
function markJobs(text, files, change) {
  const step = mark(text), what = files.map(f => [f, jobState(f)]);
  files.forEach(change);
  step.jobs = what.map(([f, old]) => ({ f, old, now: jobState(f), rev: f.rev || 0 }));
  render();
}
const jobState = f => ({ status: f.status, result: f.result, error: f.error, custom: f.custom, fassung: f.fassung });
/** Beim Rückgängigmachen/Wiederholen: alten Stand zurück; liefert den Gegenschritt. Was inzwischen neu verarbeitet wurde, behält sein Ergebnis. */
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
/** Eigene Einstellungen für alle setzen (Vorlage) bzw. verwerfen (null). */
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
/** Nur die Auswahl verarbeiten. Ausgelassene machen dafür wieder mit, Fertige kommen nur auf Nachfrage nochmal dran. */
async function startPicked(redo = false) {
  if (state.running || !state.tools) return toast(state.running ? 'Erst wenn der laufende Durchgang fertig ist.' : 'ffmpeg fehlt.');
  const all = picked(), join = S.mode === 'join', todo = join || redo ? all : all.filter(f => f.status !== 'done');
  if (!todo.length) return toast(all.length === 1 ? 'Die Datei ist schon fertig.' : 'Die Auswahl ist schon fertig.', false, { label: 'Nochmal', fn: () => startPicked(true) });
  const off = todo.filter(f => f.off).length, done = all.length - todo.length;
  if (redo) todo.forEach(f => { f.nochmal = true; });
  await start(todo);
  if (state.running && (off || done)) toast([off && `${off} ausgelassene ${off === 1 ? 'Datei macht' : 'Dateien machen'} wieder mit`, done && `${done} schon fertig, übersprungen`].filter(Boolean).join(' · ') + '.');
}

// ───────── Leiste und Menü ─────────
function paintPicks() {
  const bar = $('#pick-bar'), list = many() ? picked() : [], what = bar.hidden;
  bar.hidden = !list.length;
  if (!list.length) return;
  const free = idle(list), text = `${list.length} gewählt`;
  if ($('#pick-n').textContent !== text) $('#pick-n').textContent = text; // sonst liest ein Vorleseprogramm es ständig neu vor
  $('#pick-size').textContent = fmtBytes(list.reduce((a, f) => a + f.info.size, 0));
  $('#pick-off').textContent = allOff(list) ? 'Mitmachen' : 'Auslassen';
  $('#pick-off').disabled = $('#pick-del').disabled = !free.length;
  $('#pick-start').disabled = state.running || !state.tools;
  const done = Replace.ready(list).length; // sind alle Gewählten fertig, gibt es nichts zu starten
  $('#pick-ersetzen').hidden = !done;
  $('#pick-ersetzen').textContent = `${done} ersetzen …`;
  $('#pick-start').hidden = done === list.length;
  if (what) rows.get(state.sel)?.el.scrollIntoView({ block: 'nearest' }); // die Leiste nimmt unten Platz weg
}
$('#pick-off').onclick = () => setOff(picked(), !allOff(picked()));
$('#pick-start').onclick = () => startPicked();
$('#pick-del').onclick = removePicked;
$('#pick-ersetzen').onclick = () => Replace.fromList(picked());
$('#btn-ersetzen').onclick = () => Replace.fromList();
$('#pick-none').onclick = unpick;

// ───────── Rahmen aufziehen: von einer leeren Stelle aus, in „Details“ auch neben dem Namen ─────────
const Marquee = (() => {
  const box = $('#queue-list'), el = Object.assign(document.createElement('div'), { className: 'q-rahmen', hidden: true });
  document.body.append(el);
  let r = null;
  /** Beginnt hier ein Rahmen statt eines Ziehens? */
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
    if (pace) r.uhr = setInterval(() => { box.scrollTop += pace; paint(r.ev); }, 16); // läuft weiter, auch wenn die Maus am Rand stillsteht
    paint(ev);
  });
  function end(ev) {
    const a = r;
    r = null;
    if (!a) return;
    clearInterval(a.uhr);
    if (!a.on) { if (a.leer && ev.type === 'pointerup' && many()) unpick(); return; } // Klick ins Leere hebt die Mehrfachauswahl auf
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
