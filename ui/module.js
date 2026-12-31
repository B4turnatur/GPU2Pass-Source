// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – where the areas and modules dock (counterpart: src/module.rs).
'use strict';
/** Short request to a Rust module: await callModule('bench', 'bitrate', { … }). */
const callModule = (name, command, args = {}) => invoke('modul', { modul: name, befehl: command, angaben: args });

// ───────── Areas ─────────
// addArea({ id, name, show(), leave(), onKey(ev) → true = done, drop(paths, position) }); the content belongs into <main id="ansicht-ID">.
// Optional: keys = [['K', 'keep only the marked part'], …] for the overview (F1), also as a function; icon = path for <svg viewBox="0 0 24 24"> (otherwise from AREA_ICONS). Order, groups and hiding: area-bar.js.
// While an area other than "video" is open, the shortcuts of that one do not arrive.
const areas = [];
let currentArea = 'video';
const area = () => areas.find(a => a.id === currentArea) || areas[0];
function addArea(a) { areas.push(a); paintAreas(); }
const AREA_ICONS = {
  video: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  groesse: 'M3 8h18v8H3zM7 8v3M11 8v4.5M15 8v3',
  mediathek: 'M4 5h6v6H4zM14 5h6v6h-6zM4 14h6v5H4zM14 14h6v5h-6z',
  ueberwachen: 'M3 6h6l2 3h10v10H3zM12 12v4M10 14h4',
  einstellungen: 'M12 9a3 3 0 100 6 3 3 0 000-6zM10.3 4h3.4l.5 2.4 1.7 1 2.3-.8 1.7 3-1.8 1.6v1.6l1.8 1.6-1.7 3-2.3-.8-1.7 1-.5 2.4h-3.4l-.5-2.4-1.7-1-2.3.8-1.7-3 1.8-1.6v-1.6L4.1 9.6l1.7-3 2.3.8 1.7-1z',
};
/** Default order in groups; what is missing here goes to the end. */
const AREA_GROUPS = [['video', 'groesse'], ['mediathek'], ['ueberwachen'], ['einstellungen']];
const FIXED_AREAS = ['video', 'einstellungen']; // cannot be hidden: the queue is there, and everything is set there
/** Settings (at the bottom) have a fixed place and no number. */
const movable = a => a.id !== 'einstellungen';
const groupOf = id => { const i = AREA_GROUPS.findIndex(g => g.includes(id)); return i < 0 ? AREA_GROUPS.length : i; };
/** All areas in the order of the bar; `all` = also the hidden ones. */
function areaOrder(all = false) {
  const own = S.app.leiste_folge, standard = AREA_GROUPS.flat(), space = (l, id) => { const i = l.indexOf(id); return i < 0 ? 99 : i; };
  // An area that is new goes to the end of an order of one's own
  const l = [...areas].sort((a, b) => (a.id === 'einstellungen') - (b.id === 'einstellungen') || space(own, a.id) - space(own, b.id) || space(standard, a.id) - space(standard, b.id));
  return all ? l : l.filter(a => FIXED_AREAS.includes(a.id) || !S.app.leiste_weg.includes(a.id));
}
const numberedAreas = () => areaOrder().filter(a => movable(a));
/** What follows "Ctrl+", or ''. */
const areaNumber = id => { const i = numberedAreas().findIndex(a => a.id === id); return i >= 0 && i < 9 ? String(i + 1) : ''; };
const areaIcon = a => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${a.icon || AREA_ICONS[a.id] || 'M5 5h14v14H5z'}" fill="none"/></svg>`;
function paintAreas() {
  const l = areaOrder();
  if (!l.includes(area()) && area()) l.push(area()); // hidden, but open right now
  let g = -1;
  const focused = document.activeElement?.closest?.('#ansichten [data-ansicht]')?.dataset.ansicht; // redrawing must not take away the place of the keyboard
  $('#ansichten').innerHTML = l.map(a => {
    const nr = areaNumber(a.id), next = groupOf(a.id), divider = a.id !== 'einstellungen' && (g >= 0 && next !== g && !S.app.leiste_folge.length || g === 0 && next !== g);
    g = next;
    return `${divider ? '<hr>' : ''}<button data-ansicht="${esc(a.id)}"${a.id === currentArea ? ' aria-current="page"' : ''} title="${esc(a.name)}${a.id === 'einstellungen' ? ' (Strg+,)' : nr ? ` (Strg+${nr})` : ''}">${areaIcon(a)}<span>${esc(a.name)}</span></button>`;
  }).join('');
  if (focused) $(`#ansichten [data-ansicht="${focused}"]`)?.focus();
}
/** An error in one area must not stop the navigation: report it and go on. */
function inArea(a, what, ...args) {
  const onError = e => { console.error(`${a.id}.${what}`, e); log(a.name, `Fehler im Bereich (${what}): ${e?.message || e}`); };
  try { const r = a[what]?.(...args); r?.catch?.(onError); return r; } catch (e) { onError(e); }
}
function showArea(id) {
  const next = areas.find(a => a.id === id), old = area();
  if (!next) return;
  if (old !== next) { inArea(old, 'leave'); if (id === 'einstellungen') SettingsArea.previous = old.id; }
  currentArea = id;
  document.body.dataset.ansicht = id;
  $$('.ansicht').forEach(n => { n.hidden = n.id !== `ansicht-${id}`; });
  paintAreas();
  if (old !== next) inArea(next, 'show');
}
$('#ansichten').addEventListener('click', ev => { const b = ev.target.closest('[data-ansicht]'); if (b) showArea(b.dataset.ansicht); });
/** true = the key is done or none of the business of the area "video". */
function areaKey(ev) {
  if (ev.ctrlKey && !ev.altKey && !ev.shiftKey && /^[1-9]$/.test(ev.key)) {
    const target = numberedAreas()[ev.key - 1];
    ev.preventDefault();
    if (document.activeElement?.closest?.('#ansichten')) document.activeElement.blur(); // the keys belong to the area now, not to the bar
    if (target) showArea(target.id);
    return true;
  }
  if (ev.ctrlKey && !ev.altKey && !ev.shiftKey && ev.key === ',') { ev.preventDefault(); showArea('einstellungen'); return true; }
  if (currentArea === 'video') return false;
  if (inArea(area(), 'onKey', ev)) ev.preventDefault();
  else if (ev.key === 'F1') { ev.preventDefault(); showKeys(); }
  return true;
}
addArea({ id: 'video', name: 'Verkleinern', leave: () => video.pause(), show: () => { render(); drawTicks(); }, drop: p => addPaths(p) });

// ───────── Jobs of the modules ─────────
// const r = await startExtra({ art: 'groesse', titel: 'Clip.mp4', ausgabe: 'D:\\', plan: { … } })
// → JobResult; null when cancelled; throws on errors. The bar at the bottom shows progress, pause and cancel.
const extra = { current: null, nr: 0 };
const isExtra = id => !!extra.current && id === extra.current.id;
const extraBusy = () => { if (extra.current) toast(`Erst wird „${extra.current.titel}“ fertig.`); };
/** `still`: background work, no sound and no Windows notification at the end */
async function startExtra({ art: kind, titel: title, ausgabe: output, plan, still = false }) {
  if (state.running || extra.current) throw 'Es läuft schon eine Verarbeitung.';
  setPaused(false);
  const x = extra.current = { id: `extra-${++extra.nr}`, art: kind, titel: title, still, t0: clock(), prog: null, done: null };
  const finished = new Promise((ok, bad) => { x.ok = ok; x.bad = bad; });
  render();
  $('#btn-start').disabled = false; // with an empty queue it is locked, but here it says "Cancel"
  try { await invoke('start_extra', { id: x.id, art: kind, ausgabe: output, plan }); } catch (e) { x.done = { ok: false, error: String(e) }; extraDone(); }
  return finished;
}
function extraDone() {
  const x = extra.current, d = x.done || { ok: false, error: 'Der Auftrag endete ohne Ergebnis.' };
  extra.current = null;
  extra.last = d; // { ok, cancelled, error }: tells cancelling from an error
  endRun();
  render();
  if (!d.ok && !d.cancelled) log(x.titel, d.error);
  if (d.ok && !x.still && S.app.sound) Notifications.playSound();
  if (d.ok && !x.still) Notifications.windows('GPU2Pass ist fertig', x.titel);
  if (d.ok) x.ok(d.result); else if (d.cancelled) x.ok(null); else x.bad(d.error);
}
function cancelExtra() { const paused = state.paused; $('#btn-start').disabled = true; invoke('cancel_queue').then(() => paused && invoke('resume_queue')).catch(e => toast(e, true)); }
async function pauseExtra() {
  const on = !state.paused;
  try { await invoke(on ? 'pause_queue' : 'resume_queue'); } catch (e) { return toast(e, true); }
  if (extra.current) setPaused(on);
  render();
}
function paintExtraBar() {
  const x = extra.current, p = x.prog, fr = clamp(p?.fraction ?? 0, 0, 1), el = (clock() - x.t0) / 1000;
  $('#btn-start').textContent = 'Abbrechen';
  $('#btn-start').classList.add('stop');
  $('#btn-hold').hidden = $('#btn-probe').hidden = true;
  $('#btn-pause').hidden = !has('pause');
  $('#btn-pause').textContent = state.paused ? 'Weiter' : 'Pause';
  $('#bar-prog').hidden = false;
  $('#bar-prog').classList.toggle('open', (p?.fraction ?? 0) < 0);
  $('#bar-fill').style.width = `${fr * 100}%`;
  if (Math.round(fr * 100) !== lastBar) { lastBar = Math.round(fr * 100); invoke('taskbar', { fraction: fr, error: false }); }
  $('#bar-title').textContent = $('#bar-title').title = x.titel;
  $('#bar-sub').textContent = [p?.phase, p?.detail, state.paused ? 'pausiert' : fr > 0.05 && el > 4 ? `noch etwa ${fmtDur(el * (1 - fr) / fr)}` : ''].filter(Boolean).join(' · ');
}
listen('job-progress', p => { if (isExtra(p.id)) { extra.current.prog = p; renderSoon(); } });
listen('job-done', d => { if (isExtra(d.id)) extra.current.done = d; });
