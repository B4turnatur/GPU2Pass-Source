// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – der Rahmen um alles: Startbild, Reiter der Einstellungen, Spaltenbreiten, Bilder in der Liste, Fortschritt in der Fußleiste.
'use strict';

// ───────── Startbild (leere Liste) ─────────
const START_CHOICES = [
  ['Verkleinern', 'kleiner, ohne sichtbaren Verlust', () => useProfile('Turbo – CVVDP 9,55, nur kleiner'), () => S.mode === 'smart'],
  ['Für Discord', 'bis 20 MB, läuft überall', () => useProfile('Discord – bis 20 MB (kostenlos)'), () => state.profile === 'Discord – bis 20 MB (kostenlos)', 'size_simple'],
  ['Nur schneiden', 'ohne Encoden, in Sekunden fertig', () => { S.mode = 'copy'; settingsChanged(); }, () => S.mode === 'copy'],
];
function paintStart() {
  const bad = state.toolsBad || '', empty = !state.files.length && (state.loaded || !!bad);
  document.body.classList.toggle('leer', empty);
  if (!empty) return;
  $('#start-titel').textContent = bad ? 'ffmpeg fehlt' : 'Videos hierher ziehen';
  $('#start-text').textContent = bad ? `${bad} Ohne ffmpeg kann GPU2Pass keine Videos lesen. Wähle den Ordner, in dem ffmpeg.exe liegt.` : 'Auch ganze Ordner. Die Originale bleiben, wie sie sind.';
  const note = bad || !state.tools ? '' : !cardPresent()
    ? state.tools.card_problem === 'driver' ? 'Der NVIDIA-Treiber ist zu alt, damit geht das Verkleinern nicht. GPU2Pass braucht Treiber 610 oder neuer, den gibt es ab GTX 16 und RTX 20. Danach neu prüfen.'
      : state.tools.card_problem ? 'Keine passende NVIDIA-Grafikkarte gefunden. Verkleinern geht damit nicht, Schneiden ohne Encoden schon.'
      : 'Dieses ffmpeg kann nicht auf der Grafikkarte encoden. Verkleinern geht damit nicht, Schneiden ohne Encoden schon.'
    : !codecAvailable('av1') ? 'Deine Grafikkarte kann kein AV1, das geht erst ab RTX 40. GPU2Pass verkleinert stattdessen mit HEVC.' : '';
  $('#start-karte').hidden = !note;
  $('#start-karte').classList.toggle('ruhig', cardPresent());
  $('#start-pruefen').hidden = cardPresent();
  if ($('#start-karte span').dataset.t !== note) $('#start-karte span').textContent = $('#start-karte span').dataset.t = note;
  $('#start-ffmpeg').hidden = !bad;
  $('#start-knoepfe').hidden = $('#start-wahl').hidden = !!bad;
  $('#start-wahl').innerHTML = START_CHOICES.map(([name, text, , on, feat], i) => feat && !has(feat) ? '' : `<button data-i="${i}" aria-pressed="${!!on() && (i > 1 || cardPresent())}"${i < 2 && !cardPresent() ? ' disabled' : ''}><b>${name}</b>${i < 2 && !cardPresent() ? 'geht mit dieser Karte gerade nicht' : text}</button>`).join('');
  const saved = histSum.in - histSum.out;
  $('#start-summe').innerHTML = saved > 0 && !bad ? `Bisher <b>${fmtBytes(saved)}</b> gespart` : '';
}
$('#start-wahl').addEventListener('click', ev => {
  const i = ev.target.closest('button')?.dataset.i;
  if (i === undefined) return;
  START_CHOICES[i][2]();
  if (!byMouse) $(`#start-wahl [data-i="${i}"]`)?.focus();
});
$('#empty').addEventListener('click', ev => ev.stopPropagation()); // nicht als „Abspielen“ werten
$('#start-dateien').onclick = () => $('#btn-add').click();
$('#start-ordner').onclick = () => $('#btn-add-dir').click();
$('#start-ffdir').onclick = () => pickDir('ffmpeg_dir');
$('#start-pruefen').onclick = async ev => {
  const b = ev.currentTarget;
  b.disabled = true;
  await initTools();
  b.disabled = false;
  if (state.tools) toast(cardPresent() ? 'Die Grafikkarte ist jetzt bereit.' : 'Noch immer keine passende Grafikkarte gefunden.', !cardPresent());
};

// In einer offenen Auswahl liegt der Fokus auf der <option>. Leertaste, Pfeile und Buchstaben gehören dann ihr, nicht den Tastenkürzeln.
window.addEventListener('keydown', ev => { if (ev.target.localName === 'option') ev.stopImmediatePropagation(); }, true);

// ───────── Einstellungen: Reiter ─────────
const KEY_SECTION = 'gpu2pass.teil.v1', SECTIONS = $$('.set-teil');
let section = SECTIONS.some(t => t.dataset.teil === load(KEY_SECTION)) ? load(KEY_SECTION) : 'auftrag';
function showSection(name) {
  if (name !== section) $('#set-lauf').scrollTop = 0;
  section = name;
  store(KEY_SECTION, name);
  paintSections();
}
/** Läuft nach jedem Abgleich des Formulars: welcher Reiter offen ist und ob dort gerade überhaupt etwas steht. */
function paintSections() {
  paintOverview();
  for (const t of SECTIONS) {
    const b = $(`#set-reiter [data-teil="${t.dataset.teil}"]`), full = [...t.children].some(n => !n.hidden && n.childElementCount);
    t.classList.toggle('on', t.dataset.teil === section);
    b.setAttribute('aria-pressed', t.dataset.teil === section);
    b.classList.toggle('nichts', !full);
    if (t.dataset.teil === section) { $('#set-leer').hidden = full || !!$('#set-search').value.trim(); $('#set-leer').textContent = `Bei „${MODES[cfg().mode][0].replace(/ \(.*/, '')}“ gibt es hier nichts einzustellen.`; }
  }
}
$('#set-reiter').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) showSection(b.dataset.teil); });
/** „Außerdem gilt“: was in den anderen Reitern eingestellt ist, je eine Zeile zum Hinspringen. */
function paintOverview() {
  const C = cfg(), f = editedJob ? null : cur(), g = f && geoFor(f, C), n = [...$$('.set-teil[data-teil=bild] summary[data-n]')].filter(s => !s.closest('[hidden]') && !s.closest('details').parentElement.closest('details')).reduce((a, s) => a + (parseInt(s.dataset.n, 10) || 0), 0);
  const picture = [g?.crop && 'zugeschnitten', !g?.crop && cropOk(C) && C.video.aspect, g && (g.rotate || g.flip) && 'gedreht', ['simple', 'join'].includes(C.mode) && C.video.fps && `${C.video.fps} Bilder je Sekunde`, n && `${n} ${n === 1 ? 'Anpassung' : 'Anpassungen'}`].filter(Boolean).join(', ');
  const mode = C.audio.mode === 'copy' && soundNeeds(C) ? 'aac' : C.audio.mode, audio = { copy: 'bleibt wie im Original', none: 'wird entfernt' }[mode] || `${mode === 'opus' ? 'Opus' : 'AAC'}, ${C.audio.bitrate_k} kbit/s`;
  const folder = C.out.dir_mode === 'fixed' && C.out.dir.trim(), target = replaces(C) ? 'ersetzt das Original' : folder ? `in „${basename(folder.replace(/[\\/]+$/, '')) || folder}“` : 'neben dem Original';
  const overview = [['bild', 'Bild', !['copy', 'audio'].includes(C.mode) && (picture || 'bleibt wie im Original')], ['ton', 'Ton', !['audio', 'gif'].includes(C.mode) && audio], ['ausgabe', 'Ausgabe', `${extOf(C).toUpperCase()}, ${target}${f?.danach ? `, Original ${f.danach === 'papierkorb' ? 'danach in den Papierkorb' : f.danach === 'loeschen' ? 'wird danach gelöscht' : 'wird danach verschoben'}` : ''}`]].filter(z => z[2]);
  const html = overview.map(([id, name, text]) => `<button data-teil="${id}">${$(`#set-reiter [data-teil=${id}] svg`).outerHTML}<span>${name}</span><b>${esc(text)}</b><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 7l5 5-5 5" fill="none"/></svg></button>`).join('');
  if (paintOverview.html !== html) $('#ub-zeilen').innerHTML = paintOverview.html = html;
}
$('#ub-zeilen').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) showSection(b.dataset.teil); });
/** Zu einer Zeile der Einstellungen springen (aus „Suchen und ausführen“). */
function showRow(row) {
  const app = row.closest('.ein-teil');
  if (app) SettingsArea.open(app.dataset.seite); else openSettingsSearch(false);
  const t = row.closest('.set-teil');
  if (t) showSection(t.dataset.teil);
  for (let d = row.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
  row.scrollIntoView({ block: 'center' });
  row.classList.remove('blinkt');
  void row.offsetWidth; // Aufleuchten neu starten
  row.classList.add('blinkt');
  row.querySelector('input, select, button')?.focus();
}
onForm('animationend', ev => ev.target.classList.remove('blinkt'));

// ───────── Spaltenbreiten ─────────
const KEY_COLUMNS = 'gpu2pass.spalten.v1', COLUMNS = { l: { min: 240, max: 900, griff: $('#griff-l'), pane: '.queue' }, r: { min: 300, max: 560, griff: $('#griff-r'), pane: '.settings' } };
let columns = isObj(load(KEY_COLUMNS)) ? load(KEY_COLUMNS) : {};
/** Gemerkte Breiten setzen. In einem kleinen Fenster werden sie nur vorübergehend schmaler, damit für die Vorschau genug bleibt. */
function applyColumns() {
  const width = {};
  let space = innerWidth - 440 - $('#ansichten').offsetWidth;
  for (const k of ['r', 'l']) {
    const s = COLUMNS[k], w = columns[k];
    if (!(w > 0)) { document.documentElement.style.removeProperty(`--col-${k}`); space -= $(s.pane).offsetWidth || s.min; continue; }
    width[k] = Math.round(clamp(w, s.min, Math.max(s.min, Math.min(s.max, k === 'r' ? space - COLUMNS.l.min : space))));
    document.documentElement.style.setProperty(`--col-${k}`, `${width[k]}px`);
    space -= width[k];
  }
  for (const k of ['l', 'r']) {
    const g = COLUMNS[k].griff, w = width[k] || $(COLUMNS[k].pane).offsetWidth;
    g.setAttribute('aria-valuemin', COLUMNS[k].min);
    g.setAttribute('aria-valuemax', COLUMNS[k].max);
    if (w) g.setAttribute('aria-valuenow', w);
  }
}
for (const [k, s] of Object.entries(COLUMNS)) {
  const g = s.griff, dir = k === 'l' ? 1 : -1;
  const setWidth = w => { columns[k] = clamp(Math.round(w), s.min, s.max); applyColumns(); };
  const reset = () => { delete columns[k]; store(KEY_COLUMNS, columns); applyColumns(); };
  let drag = null;
  g.addEventListener('pointerdown', ev => { if (ev.button) return; g.setPointerCapture(ev.pointerId); g.classList.add('zieht'); drag = { x: ev.clientX, w: $(s.pane).offsetWidth, neu: false }; });
  g.addEventListener('pointermove', ev => { if (drag && (drag.neu || Math.abs(ev.clientX - drag.x) > 2)) { drag.neu = true; setWidth(drag.w + (ev.clientX - drag.x) * dir); } });
  for (const type of ['pointerup', 'pointercancel']) g.addEventListener(type, () => { if (drag?.neu) { columns[k] = $(s.pane).offsetWidth; store(KEY_COLUMNS, columns); } drag = null; g.classList.remove('zieht'); });
  g.addEventListener('dblclick', reset);
  g.addEventListener('keydown', ev => {
    const by = { ArrowLeft: -16, ArrowRight: 16 }[ev.key];
    if (by) { setWidth($(s.pane).offsetWidth + by * dir); store(KEY_COLUMNS, columns); } else if (ev.key === 'Home') reset(); else return;
    ev.preventDefault();
    ev.stopPropagation(); // die Pfeile gehören sonst der Vorschau
  });
}
function resetColumns() { columns = {}; store(KEY_COLUMNS, columns); applyColumns(); }
$('#btn-spalten').onclick = resetColumns;
window.addEventListener('resize', applyColumns);
applyColumns();

// ───────── Bilder aus den Videos ─────────
// Bilderreihen (Zeitleiste, Fortschritt) laufen nacheinander: Das Programm bricht eine laufende ab, sobald die nächste kommt.
// Einzelne Bilder dürfen nebeneinander entstehen: bestellte (Startseite) zuerst, dann die Zeilen, die in der Liste zu sehen sind.
// Das Programm legt die Bilder auf der Platte ab, beim nächsten Start sind sie sofort da.
const pictureUrl = p => `url("${fileUrl(p).replace(/["\\\n]/g, encodeURIComponent)}")`;
const pictureQueue = { laeuft: false, bestellt: [], zuSehen: new Set(), einzeln: [], offen: 0 };
const getPictures = (f, n) => new Promise((ok, bad) => { pictureQueue[n === 1 ? 'einzeln' : 'bestellt'].push({ f, n, ok, bad }); n === 1 ? pumpPosters() : pumpStrips(); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function callThumbs(path, n) {
  for (let i = 0; ; i++) try { return await invoke('thumbs', { path, n }); } catch (e) { if (i >= 2 || !/Abgebrochen/.test(e)) throw e; await sleep(400); }
}
async function pumpStrips() {
  if (pictureQueue.laeuft) return;
  pictureQueue.laeuft = true;
  try { for (let b; (b = pictureQueue.bestellt.shift());) await callThumbs(b.f.path, b.n).then(b.ok, b.bad); } finally { pictureQueue.laeuft = false; }
}
const POSTERS_AT_ONCE = clamp(Math.floor((navigator.hardwareConcurrency || 8) / 2), 4, 12);
function pumpPosters() {
  const atWork = () => state.running || !!extra.current; // der laufenden Arbeit nicht in die Quere kommen: dann eins nach dem anderen, mit Pause
  while (pictureQueue.offen < (atWork() ? 1 : POSTERS_AT_ONCE)) {
    const b = pictureQueue.einzeln.shift(), f = b ? null : S.app.poster && has('thumbs') ? state.files.find(x => pictureQueue.zuSehen.has(x.id) && !posterOf(x) && !x.posterMissing && !x.posterLoading && x.info.duration >= 0.5) : null;
    if (!b && !f) return;
    pictureQueue.offen++;
    (b ? callThumbs(b.f.path, 1).then(b.ok, b.bad) : poster(f)).finally(async () => { if (atWork()) await sleep(400); pictureQueue.offen--; pumpPosters(); });
  }
}
async function poster(f) {
  const rev = f.rev;
  f.posterLoading = true;
  try { const r = await callThumbs(f.path, 1); if (f.rev === rev) { f.poster = r?.[0] || null; f.posterMissing = !f.poster; } } catch { f.posterMissing = true; } finally { f.posterLoading = false; }
  paintPoster(f);
}
const posterOf = f => f.poster || f.thumbs?.[f.thumbs.length >> 1] || null;
function paintPoster(f) {
  const el = rows.get(f.id)?.el.querySelector('.q-bild'), p = S.app.poster && posterOf(f);
  if (el) el.style.backgroundImage = p ? pictureUrl(p) : '';
}
const posterObserver = new IntersectionObserver(list => {
  for (const e of list) pictureQueue.zuSehen[e.isIntersecting ? 'add' : 'delete'](e.target.dataset.id);
  clearTimeout(posterObserver.timer);
  posterObserver.timer = setTimeout(pumpPosters, 120); // wer schnell scrollt, stößt nichts an
}, { root: $('#queue-list'), rootMargin: '100%' }); // eine Seite voraus, dann ist beim Scrollen schon alles da
function refreshPosters() { state.files.forEach(paintPoster); pumpPosters(); }

// ───────── Fortschritt in der Fußleiste ─────────
/** `l` = null: nichts läuft. Sonst { f, frac (<0 = unbekannt), el, left, list, n, total, fill, saved }; Aufträge der Module liefern nur `frac`. */
function paintRun(l) {
  const film = $('#film'), number = $('#lauf-zahl'), time = $('#lauf-zeit'), savings = $('#lauf-gespart');
  film.hidden = number.hidden = !l;
  time.hidden = !l?.f || !(l.el > 1);
  savings.hidden = !(l?.saved > 0);
  if (!l) { paintRun.f = paintRun.list = null; film.querySelectorAll('.film-grau, .film-farbe').forEach(n => { n.innerHTML = ''; }); return; }
  const known = l.frac >= 0, p = clamp(l.frac, 0, 1) * 100, f = l.f || null;
  $('.bar').classList.toggle('einzeln', !(l.total > 1));
  number.innerHTML = known ? `${Math.floor(p)}<small>%</small>` : '…';
  if (paintRun.f !== f) {
    paintRun.f = f;
    // Bilderreihe erst holen, wenn die Datei länger braucht – bei Sekundensachen lohnt es nicht
    if (f && !f.thumbs && !f.thumbsBusy && S.app.strip && has('thumbs')) setTimeout(() => {
      if (paintRun.f !== f || f.thumbs || f.thumbsBusy) return;
      const rev = f.rev;
      f.thumbsBusy = true;
      getPictures(f, THUMBS).then(r => { if (f.rev === rev) f.thumbs = Array.isArray(r) ? r : []; }).catch(() => {}).finally(() => { f.thumbsBusy = false; paintPoster(f); if (cur() === f) renderCut(); });
    }, 2000);
  }
  const list = S.app.strip && f?.thumbs?.length ? f.thumbs : null;
  if (paintRun.list !== list) {
    paintRun.list = list;
    film.classList.toggle('bilder', !!list);
    film.querySelectorAll('.film-grau, .film-farbe').forEach(n => { n.innerHTML = list ? list.map(() => '<i></i>').join('') : ''; list?.forEach((x, i) => { n.children[i].style.backgroundImage = pictureUrl(x); }); });
  }
  film.classList.toggle('open', !known);
  film.classList.toggle('pause', state.paused);
  film.querySelector('.film-farbe').style.clipPath = `inset(0 ${100 - p}% 0 0)`;
  film.querySelector(':scope > i').style.transform = known ? `translateX(${p}%)` : '';
  $('#bar-prog').setAttribute('aria-valuenow', Math.round(l.fill === undefined ? p : l.fill * 100));
  if (l.saved > 0) savings.firstElementChild.textContent = fmtBytes(l.saved);
  if (l.total > 1) $('#lauf-n').textContent = `Liste ${l.n} von ${l.total}`;
  if (time.hidden) return;
  time.firstElementChild.textContent = l.left && !state.paused ? `noch ${fmtDur(l.left)}` : `seit ${fmtTime(l.el, 0)}`;
  time.lastElementChild.textContent = l.list || (l.left && !state.paused ? `läuft seit ${fmtTime(l.el, 0)}` : state.paused ? 'pausiert' : 'Restzeit folgt');
}
