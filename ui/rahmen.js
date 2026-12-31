// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – der Rahmen um alles: Startbild, Reiter der Einstellungen, Spaltenbreiten, Bilder in der Liste, Fortschritt in der Fußleiste.
'use strict';

// ───────── Startbild (leere Liste) ─────────
const START_WAHL = [
  ['Verkleinern', 'kleiner, ohne sichtbaren Verlust', () => useProfile('Turbo – CVVDP 9,55, nur kleiner'), () => S.mode === 'smart'],
  ['Für Discord', 'bis 20 MB, läuft überall', () => useProfile('Discord – bis 20 MB (kostenlos)'), () => state.profile === 'Discord – bis 20 MB (kostenlos)', 'size_simple'],
  ['Nur schneiden', 'ohne Encoden, in Sekunden fertig', () => { S.mode = 'copy'; settingsChanged(); }, () => S.mode === 'copy'],
];
function paintStart() {
  const bad = state.toolsBad || '', leer = !state.files.length && (state.loaded || !!bad);
  document.body.classList.toggle('leer', leer);
  if (!leer) return;
  $('#start-titel').textContent = bad ? 'ffmpeg fehlt' : 'Videos hierher ziehen';
  $('#start-text').textContent = bad ? `${bad} Ohne ffmpeg kann GPU2Pass keine Videos lesen. Wähle den Ordner, in dem ffmpeg.exe liegt.` : 'Auch ganze Ordner. Die Originale bleiben, wie sie sind.';
  const hinweis = bad || !state.tools ? '' : !karteDa()
    ? state.tools.card_problem === 'driver' ? 'Der NVIDIA-Treiber ist zu alt, damit geht das Verkleinern nicht. GPU2Pass braucht Treiber 610 oder neuer, den gibt es ab GTX 16 und RTX 20. Danach neu prüfen.'
      : state.tools.card_problem ? 'Keine passende NVIDIA-Grafikkarte gefunden. Verkleinern geht damit nicht, Schneiden ohne Encoden schon.'
      : 'Dieses ffmpeg kann nicht auf der Grafikkarte encoden. Verkleinern geht damit nicht, Schneiden ohne Encoden schon.'
    : !codecDa('av1') ? 'Deine Grafikkarte kann kein AV1, das geht erst ab RTX 40. GPU2Pass verkleinert stattdessen mit HEVC.' : '';
  $('#start-karte').hidden = !hinweis;
  $('#start-karte').classList.toggle('ruhig', karteDa());
  $('#start-pruefen').hidden = karteDa();
  if ($('#start-karte span').dataset.t !== hinweis) $('#start-karte span').textContent = $('#start-karte span').dataset.t = hinweis;
  $('#start-ffmpeg').hidden = !bad;
  $('#start-knoepfe').hidden = $('#start-wahl').hidden = !!bad;
  $('#start-wahl').innerHTML = START_WAHL.map(([name, text, , on, feat], i) => feat && !has(feat) ? '' : `<button data-i="${i}" aria-pressed="${!!on() && (i > 1 || karteDa())}"${i < 2 && !karteDa() ? ' disabled' : ''}><b>${name}</b>${i < 2 && !karteDa() ? 'geht mit dieser Karte gerade nicht' : text}</button>`).join('');
  const saved = histSum.in - histSum.out;
  $('#start-summe').innerHTML = saved > 0 && !bad ? `Bisher <b>${fmtBytes(saved)}</b> gespart` : '';
}
$('#start-wahl').addEventListener('click', ev => {
  const i = ev.target.closest('button')?.dataset.i;
  if (i === undefined) return;
  START_WAHL[i][2]();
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
  if (state.tools) toast(karteDa() ? 'Die Grafikkarte ist jetzt bereit.' : 'Noch immer keine passende Grafikkarte gefunden.', !karteDa());
};

// In einer offenen Auswahl liegt der Fokus auf der <option>. Leertaste, Pfeile und Buchstaben gehören dann ihr, nicht den Tastenkürzeln.
window.addEventListener('keydown', ev => { if (ev.target.localName === 'option') ev.stopImmediatePropagation(); }, true);

// ───────── Einstellungen: Reiter ─────────
const KEY_TEIL = 'gpu2pass.teil.v1', TEILE = $$('.set-teil');
let teil = TEILE.some(t => t.dataset.teil === load(KEY_TEIL)) ? load(KEY_TEIL) : 'auftrag';
function zeigeTeil(name) {
  if (name !== teil) $('#set-lauf').scrollTop = 0;
  teil = name;
  store(KEY_TEIL, name);
  paintTeile();
}
/** Läuft nach jedem Abgleich des Formulars: welcher Reiter offen ist und ob dort gerade überhaupt etwas steht. */
function paintTeile() {
  paintUeberblick();
  for (const t of TEILE) {
    const b = $(`#set-reiter [data-teil="${t.dataset.teil}"]`), voll = [...t.children].some(n => !n.hidden && n.childElementCount);
    t.classList.toggle('on', t.dataset.teil === teil);
    b.setAttribute('aria-pressed', t.dataset.teil === teil);
    b.classList.toggle('nichts', !voll);
    if (t.dataset.teil === teil) { $('#set-leer').hidden = voll || !!$('#set-search').value.trim(); $('#set-leer').textContent = `Bei „${MODES[cfg().mode][0].replace(/ \(.*/, '')}“ gibt es hier nichts einzustellen.`; }
  }
}
$('#set-reiter').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) zeigeTeil(b.dataset.teil); });
/** „Außerdem gilt“: was in den anderen Reitern eingestellt ist, je eine Zeile zum Hinspringen. */
function paintUeberblick() {
  const C = cfg(), f = bearbeitet ? null : cur(), g = f && geoFor(f, C), n = [...$$('.set-teil[data-teil=bild] summary[data-n]')].filter(s => !s.closest('[hidden]') && !s.closest('details').parentElement.closest('details')).reduce((a, s) => a + (parseInt(s.dataset.n, 10) || 0), 0);
  const bild = [g?.crop && 'zugeschnitten', !g?.crop && cropOk(C) && C.video.aspect, g && (g.rotate || g.flip) && 'gedreht', ['simple', 'join'].includes(C.mode) && C.video.fps && `${C.video.fps} Bilder je Sekunde`, n && `${n} ${n === 1 ? 'Anpassung' : 'Anpassungen'}`].filter(Boolean).join(', ');
  const wie = C.audio.mode === 'copy' && soundNeeds(C) ? 'aac' : C.audio.mode, ton = { copy: 'bleibt wie im Original', none: 'wird entfernt' }[wie] || `${wie === 'opus' ? 'Opus' : 'AAC'}, ${C.audio.bitrate_k} kbit/s`;
  const ordner = C.out.dir_mode === 'fixed' && C.out.dir.trim(), ziel = replaces(C) ? 'ersetzt das Original' : ordner ? `in „${basename(ordner.replace(/[\\/]+$/, '')) || ordner}“` : 'neben dem Original';
  const zeilen = [['bild', 'Bild', !['copy', 'audio'].includes(C.mode) && (bild || 'bleibt wie im Original')], ['ton', 'Ton', !['audio', 'gif'].includes(C.mode) && ton], ['ausgabe', 'Ausgabe', `${extOf(C).toUpperCase()}, ${ziel}${f?.danach ? `, Original ${f.danach === 'papierkorb' ? 'danach in den Papierkorb' : f.danach === 'loeschen' ? 'wird danach gelöscht' : 'wird danach verschoben'}` : ''}`]].filter(z => z[2]);
  const html = zeilen.map(([id, name, text]) => `<button data-teil="${id}">${$(`#set-reiter [data-teil=${id}] svg`).outerHTML}<span>${name}</span><b>${esc(text)}</b><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 7l5 5-5 5" fill="none"/></svg></button>`).join('');
  if (paintUeberblick.html !== html) $('#ub-zeilen').innerHTML = paintUeberblick.html = html;
}
$('#ub-zeilen').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) zeigeTeil(b.dataset.teil); });
/** Zu einer Zeile der Einstellungen springen (aus „Suchen und ausführen“). */
function zeigeZeile(row) {
  const app = row.closest('.ein-teil');
  if (app) Einstellungen.auf(app.dataset.seite); else sucheAuf(false);
  const t = row.closest('.set-teil');
  if (t) zeigeTeil(t.dataset.teil);
  for (let d = row.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
  row.scrollIntoView({ block: 'center' });
  row.classList.remove('blinkt');
  void row.offsetWidth; // Aufleuchten neu starten
  row.classList.add('blinkt');
  row.querySelector('input, select, button')?.focus();
}
amFormular('animationend', ev => ev.target.classList.remove('blinkt'));

// ───────── Spaltenbreiten ─────────
const KEY_SPALTEN = 'gpu2pass.spalten.v1', SPALTEN = { l: { min: 240, max: 900, griff: $('#griff-l'), pane: '.queue' }, r: { min: 300, max: 560, griff: $('#griff-r'), pane: '.settings' } };
let spalten = isObj(load(KEY_SPALTEN)) ? load(KEY_SPALTEN) : {};
/** Gemerkte Breiten setzen. In einem kleinen Fenster werden sie nur vorübergehend schmaler, damit für die Vorschau genug bleibt. */
function setzeSpalten() {
  const breite = {};
  let platz = innerWidth - 440 - $('#ansichten').offsetWidth;
  for (const k of ['r', 'l']) {
    const s = SPALTEN[k], w = spalten[k];
    if (!(w > 0)) { document.documentElement.style.removeProperty(`--col-${k}`); platz -= $(s.pane).offsetWidth || s.min; continue; }
    breite[k] = Math.round(clamp(w, s.min, Math.max(s.min, Math.min(s.max, k === 'r' ? platz - SPALTEN.l.min : platz))));
    document.documentElement.style.setProperty(`--col-${k}`, `${breite[k]}px`);
    platz -= breite[k];
  }
  for (const k of ['l', 'r']) {
    const g = SPALTEN[k].griff, w = breite[k] || $(SPALTEN[k].pane).offsetWidth;
    g.setAttribute('aria-valuemin', SPALTEN[k].min);
    g.setAttribute('aria-valuemax', SPALTEN[k].max);
    if (w) g.setAttribute('aria-valuenow', w);
  }
}
for (const [k, s] of Object.entries(SPALTEN)) {
  const g = s.griff, dir = k === 'l' ? 1 : -1;
  const setze = w => { spalten[k] = clamp(Math.round(w), s.min, s.max); setzeSpalten(); };
  const weg = () => { delete spalten[k]; store(KEY_SPALTEN, spalten); setzeSpalten(); };
  let zug = null;
  g.addEventListener('pointerdown', ev => { if (ev.button) return; g.setPointerCapture(ev.pointerId); g.classList.add('zieht'); zug = { x: ev.clientX, w: $(s.pane).offsetWidth, neu: false }; });
  g.addEventListener('pointermove', ev => { if (zug && (zug.neu || Math.abs(ev.clientX - zug.x) > 2)) { zug.neu = true; setze(zug.w + (ev.clientX - zug.x) * dir); } });
  for (const type of ['pointerup', 'pointercancel']) g.addEventListener(type, () => { if (zug?.neu) { spalten[k] = $(s.pane).offsetWidth; store(KEY_SPALTEN, spalten); } zug = null; g.classList.remove('zieht'); });
  g.addEventListener('dblclick', weg);
  g.addEventListener('keydown', ev => {
    const by = { ArrowLeft: -16, ArrowRight: 16 }[ev.key];
    if (by) { setze($(s.pane).offsetWidth + by * dir); store(KEY_SPALTEN, spalten); } else if (ev.key === 'Home') weg(); else return;
    ev.preventDefault();
    ev.stopPropagation(); // die Pfeile gehören sonst der Vorschau
  });
}
function spaltenZurueck() { spalten = {}; store(KEY_SPALTEN, spalten); setzeSpalten(); }
$('#btn-spalten').onclick = spaltenZurueck;
window.addEventListener('resize', setzeSpalten);
setzeSpalten();

// ───────── Bilder aus den Videos ─────────
// Bilderreihen (Zeitleiste, Fortschritt) laufen nacheinander: Das Programm bricht eine laufende ab, sobald die nächste kommt.
// Einzelne Bilder dürfen nebeneinander entstehen: bestellte (Startseite) zuerst, dann die Zeilen, die in der Liste zu sehen sind.
// Das Programm legt die Bilder auf der Platte ab, beim nächsten Start sind sie sofort da.
const bildUrl = p => `url("${fileUrl(p).replace(/["\\\n]/g, encodeURIComponent)}")`;
const bilder = { laeuft: false, bestellt: [], zuSehen: new Set(), einzeln: [], offen: 0 };
const holeBilder = (f, n) => new Promise((ok, bad) => { bilder[n === 1 ? 'einzeln' : 'bestellt'].push({ f, n, ok, bad }); n === 1 ? posterPumpe() : bilderPumpe(); });
const warte = ms => new Promise(r => setTimeout(r, ms));
async function rufBilder(path, n) {
  for (let i = 0; ; i++) try { return await invoke('thumbs', { path, n }); } catch (e) { if (i >= 2 || !/Abgebrochen/.test(e)) throw e; await warte(400); }
}
async function bilderPumpe() {
  if (bilder.laeuft) return;
  bilder.laeuft = true;
  try { for (let b; (b = bilder.bestellt.shift());) await rufBilder(b.f.path, b.n).then(b.ok, b.bad); } finally { bilder.laeuft = false; }
}
const POSTER_ZUGLEICH = clamp(Math.floor((navigator.hardwareConcurrency || 8) / 2), 4, 12);
function posterPumpe() {
  const arbeit = () => state.running || !!extra.jetzt; // der laufenden Arbeit nicht in die Quere kommen: dann eins nach dem anderen, mit Pause
  while (bilder.offen < (arbeit() ? 1 : POSTER_ZUGLEICH)) {
    const b = bilder.einzeln.shift(), f = b ? null : S.app.poster && has('thumbs') ? state.files.find(x => bilder.zuSehen.has(x.id) && !posterVon(x) && !x.posterWeg && !x.posterHolt && x.info.duration >= 0.5) : null;
    if (!b && !f) return;
    bilder.offen++;
    (b ? rufBilder(b.f.path, 1).then(b.ok, b.bad) : poster(f)).finally(async () => { if (arbeit()) await warte(400); bilder.offen--; posterPumpe(); });
  }
}
async function poster(f) {
  const rev = f.rev;
  f.posterHolt = true;
  try { const r = await rufBilder(f.path, 1); if (f.rev === rev) { f.poster = r?.[0] || null; f.posterWeg = !f.poster; } } catch { f.posterWeg = true; } finally { f.posterHolt = false; }
  paintPoster(f);
}
const posterVon = f => f.poster || f.thumbs?.[f.thumbs.length >> 1] || null;
function paintPoster(f) {
  const el = rows.get(f.id)?.el.querySelector('.q-bild'), p = S.app.poster && posterVon(f);
  if (el) el.style.backgroundImage = p ? bildUrl(p) : '';
}
const posterAuge = new IntersectionObserver(list => {
  for (const e of list) bilder.zuSehen[e.isIntersecting ? 'add' : 'delete'](e.target.dataset.id);
  clearTimeout(posterAuge.timer);
  posterAuge.timer = setTimeout(posterPumpe, 120); // wer schnell scrollt, stößt nichts an
}, { root: $('#queue-list'), rootMargin: '100%' }); // eine Seite voraus, dann ist beim Scrollen schon alles da
function posterAn() { state.files.forEach(paintPoster); posterPumpe(); }

// ───────── Fortschritt in der Fußleiste ─────────
/** `l` = null: nichts läuft. Sonst { f, frac (<0 = unbekannt), el, left, list, n, total, fill, saved }; Aufträge der Module liefern nur `frac`. */
function paintLauf(l) {
  const film = $('#film'), zahl = $('#lauf-zahl'), zeit = $('#lauf-zeit'), spar = $('#lauf-gespart');
  film.hidden = zahl.hidden = !l;
  zeit.hidden = !l?.f || !(l.el > 1);
  spar.hidden = !(l?.saved > 0);
  if (!l) { paintLauf.f = paintLauf.list = null; film.querySelectorAll('.film-grau, .film-farbe').forEach(n => { n.innerHTML = ''; }); return; }
  const known = l.frac >= 0, p = clamp(l.frac, 0, 1) * 100, f = l.f || null;
  $('.bar').classList.toggle('einzeln', !(l.total > 1));
  zahl.innerHTML = known ? `${Math.floor(p)}<small>%</small>` : '…';
  if (paintLauf.f !== f) {
    paintLauf.f = f;
    // Bilderreihe erst holen, wenn die Datei länger braucht – bei Sekundensachen lohnt es nicht
    if (f && !f.thumbs && !f.thumbsBusy && S.app.strip && has('thumbs')) setTimeout(() => {
      if (paintLauf.f !== f || f.thumbs || f.thumbsBusy) return;
      const rev = f.rev;
      f.thumbsBusy = true;
      holeBilder(f, THUMBS).then(r => { if (f.rev === rev) f.thumbs = Array.isArray(r) ? r : []; }).catch(() => {}).finally(() => { f.thumbsBusy = false; paintPoster(f); if (cur() === f) renderCut(); });
    }, 2000);
  }
  const list = S.app.strip && f?.thumbs?.length ? f.thumbs : null;
  if (paintLauf.list !== list) {
    paintLauf.list = list;
    film.classList.toggle('bilder', !!list);
    film.querySelectorAll('.film-grau, .film-farbe').forEach(n => { n.innerHTML = list ? list.map(() => '<i></i>').join('') : ''; list?.forEach((x, i) => { n.children[i].style.backgroundImage = bildUrl(x); }); });
  }
  film.classList.toggle('open', !known);
  film.classList.toggle('pause', state.paused);
  film.querySelector('.film-farbe').style.clipPath = `inset(0 ${100 - p}% 0 0)`;
  film.querySelector(':scope > i').style.transform = known ? `translateX(${p}%)` : '';
  $('#bar-prog').setAttribute('aria-valuenow', Math.round(l.fill === undefined ? p : l.fill * 100));
  if (l.saved > 0) spar.firstElementChild.textContent = fmtBytes(l.saved);
  if (l.total > 1) $('#lauf-n').textContent = `Liste ${l.n} von ${l.total}`;
  if (zeit.hidden) return;
  zeit.firstElementChild.textContent = l.left && !state.paused ? `noch ${fmtDur(l.left)}` : `seit ${fmtTime(l.el, 0)}`;
  zeit.lastElementChild.textContent = l.list || (l.left && !state.paused ? `läuft seit ${fmtTime(l.el, 0)}` : state.paused ? 'pausiert' : 'Restzeit folgt');
}
