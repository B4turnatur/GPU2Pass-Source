// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Bild und Ton je Datei: Zuschneiden, Drehen, Spiegeln in der Vorschau, Untertitel- und Tonspurwahl.
'use strict';

// Zuschnitt und Drehung gehören zur Datei (wie der Schnitt), nicht zu den Einstellungen: f.geo = { crop, rotate, flip }.
// `crop` zählt in Bildpunkten der aufrecht angezeigten Quelle, vor dem Drehen. `rotate` im Uhrzeigersinn, `flip` danach.
function noGeo() { return { crop: null, rotate: 0, flip: '' }; }
function isNoGeo(g) { return !g || !g.crop && !g.rotate && !g.flip; }
function flipCss(flip) { return flip === 'h' ? 'scaleX(-1)' : flip === 'v' ? 'scaleY(-1)' : ''; }

/** Maße der Quelle, wie man sie sieht. Handyvideos liegen oft quer in der Datei und tragen nur einen Drehvermerk. */
function srcDims(f) {
  let { width: w, height: h } = f.info;
  const turned = f.vdim ? (f.vdim[0] > f.vdim[1]) !== (w > h) && f.vdim[0] !== f.vdim[1] : Math.abs(f.info.rotation || 0) % 180 === 90;
  if (turned) [w, h] = [h, w];
  return [w || 16, h || 9];
}
const even = v => 2 * Math.round(v / 2);
/** Auf gerade Zahlen und in das Bild hinein; das ganze Bild = kein Zuschnitt. */
function tidyCrop(c, W, H) {
  const w = clamp(even(c.w), 16, W - W % 2), h = clamp(even(c.h), 16, H - H % 2);
  const x = clamp(even(c.x), 0, W - W % 2 - w), y = clamp(even(c.y), 0, H - H % 2 - h);
  return w >= W - 1 && h >= H - 1 ? null : { x, y, w, h };
}
const ratioOf = a => { const [x, y] = a.split(':').map(Number); return x / y; };
/** Größter Ausschnitt mit diesem Seitenverhältnis, mittig um (cx, cy). `turned` = das Bild wird danach um 90° gedreht. */
function fitCrop(aspect, W, H, turned, cx = W / 2, cy = H / 2, limW = W, limH = H) {
  const r = turned ? 1 / ratioOf(aspect) : ratioOf(aspect), w = Math.min(limW, limH * r), h = w / r;
  return tidyCrop({ x: clamp(cx - w / 2, 0, W - w), y: clamp(cy - h / 2, 0, H - h), w, h }, W, H);
}
/** Was beim Verarbeiten wirklich gilt – abhängig von der Art und davon, was das Programm kann. */
function geoFor(f, C) {
  const turn = C.mode === 'simple' && has('rotate'), rotate = turn ? f.geo.rotate : 0, flip = turn ? f.geo.flip : '';
  if (!cropOk(C) || !has('crop')) return { crop: null, rotate, flip };
  const [W, H] = srcDims(f);
  return { crop: f.geo.crop ? tidyCrop(f.geo.crop, W, H) : C.video.aspect ? fitCrop(C.video.aspect, W, H, rotate % 180 !== 0) : null, rotate, flip };
}
/** Fertige Bildmaße nach Zuschnitt und Drehung. */
function outDims(f, g) {
  let [w, h] = srcDims(f);
  if (g.crop) [w, h] = [g.crop.w, g.crop.h];
  if (g.rotate % 180) [w, h] = [h, w];
  return [w, h];
}

// ───────── Vorschau: so zeigen, wie es am Ende aussieht ─────────
const crop = { on: false, aspect: '', drag: null, scale: 1 };
function layoutVideo() {
  const f = cur(), st = $('#vstage'), box = $('#viewer');
  if (!f) return;
  const g = crop.on ? f.geo : geoFor(f, cfg(f)), [W, H] = srcDims(f), [vw, vh] = f.vdim || [W, H];
  const c = !crop.on && g.crop || { x: 0, y: 0, w: W, h: H }, turned = g.rotate % 180 !== 0;
  let rw = c.w / W * vw, rh = c.h / H * vh;
  if (turned) [rw, rh] = [rh, rw];
  const F = { w: 1, h: 1, x: 0, y: 0, bw: 1, bh: 1 }, gw = rw, gh = rh;
  const pad = crop.on ? 28 : 0, s = Math.max(0.001, Math.min((box.clientWidth - pad) / gw, (box.clientHeight - pad) / gh)), sw = vw * s, sh = vh * s;
  crop.box = [gw * s, gh * s];
  st.style.width = `${sw}px`;
  st.style.height = `${sh}px`;
  st.style.transform = `translate(-50%, -50%) translate(${((F.x + F.bw / 2) / F.w - .5) * gw * s}px, ${((F.y + F.bh / 2) / F.h - .5) * gh * s}px) ${flipCss(g.flip)} rotate(${g.rotate}deg) translate(${-((c.x + c.w / 2) / W - .5) * sw}px, ${-((c.y + c.h / 2) / H - .5) * sh}px)`;
  video.style.clipPath = c.w < W || c.h < H ? `inset(${c.y / H * 100}% ${(1 - (c.x + c.w) / W) * 100}% ${(1 - (c.y + c.h) / H) * 100}% ${c.x / W * 100}%)` : '';
  crop.scale = sw / W;
  crop.scaleY = sh / H;
  const el = $('#crop');
  el.hidden = !crop.on || !has('crop');
  if (el.hidden) return;
  const k = f.geo.crop || { x: 0, y: 0, w: W, h: H };
  Object.assign(el.style, { left: `${k.x / W * 100}%`, top: `${k.y / H * 100}%`, width: `${k.w / W * 100}%`, height: `${k.h / H * 100}%` });
  el.classList.toggle('turned', turned);
  el.classList.toggle('diag', turned !== !!g.flip);
}
new ResizeObserver(layoutVideo).observe($('#viewer'));

function cropMode(on) {
  const f = cur();
  if (on && (!f || !has('crop|rotate'))) return;
  crop.on = on;
  crop.drag = null;
  crop.aspect = '';
  if (on) video.pause();
  render();
}
function paintGeo() {
  const f = cur(), bar = $('#geobar');
  if (!f) crop.on = false;
  bar.hidden = $('#geo-info').hidden = !crop.on;
  $('#t-crop').classList.toggle('on', crop.on || !!f && !isNoGeo(f.geo));
  if (!crop.on) return;
  const C = cfg(f), [w, h] = outDims(f, f.geo);
  $$('#geo-aspect button').forEach(b => { b.classList.toggle('on', b.dataset.v === crop.aspect); b.setAttribute('aria-pressed', b.dataset.v === crop.aspect); });
  $('#geo-info').textContent = `${w}×${h}${f.geo.rotate ? ` · ${f.geo.rotate}°` : ''}${f.geo.flip ? ' · gespiegelt' : ''}`;
  $('#geo-reset').disabled = isNoGeo(f.geo);
  const [W, H] = srcDims(f), c = f.geo.crop || { x: 0, y: 0, w: W, h: H };
  $$('#geo-zahlen input').forEach(n => { n.max = n.dataset.g === 'x' || n.dataset.g === 'w' ? W : H; if (document.activeElement !== n) n.value = Math.round(c[n.dataset.g]); });
  const text = geoProblem(f, C);
  $('#geo-warn').hidden = !text;
  $('#geo-warn span').textContent = text;
}
/** Warum Zuschnitt/Drehung bei der gewählten Art nicht (ganz) wirkt; leer = alles gut. */
function geoProblem(f, C) {
  if (isNoGeo(f.geo) || C.mode === 'simple') return '';
  const noCrop = f.geo.crop && !cropOk(C), noTurn = f.geo.rotate || f.geo.flip;
  if (!noCrop && !noTurn) return '';
  return `${noCrop && noTurn ? 'Zuschnitt und Drehung gelten' : noCrop ? 'Der Zuschnitt gilt' : 'Drehen und Spiegeln gelten'} nicht bei „${MODES[C.mode][0].replace(/ \(.*/, '')}“.`;
}
/** Kleiner Hinweis unter der Zeitleiste, dass die Datei zugeschnitten oder gedreht wird. */
function geoChip(f) {
  if (isNoGeo(f.geo) || crop.on) return '';
  const g = f.geo, bad = geoProblem(f, cfg(f));
  const text = [g.crop && `Zuschnitt ${g.crop.w}×${g.crop.h}`, g.rotate && `${g.rotate}° gedreht`, g.flip && 'gespiegelt'].filter(Boolean).join(' · ');
  return `<span class="segchip" data-geo="1" title="Ändern (C)">${text}${bad ? ` <em>${esc(bad)}</em>` : ''}</span>`;
}
/** Eine Änderung an Zuschnitt/Drehung, als ein Rückgängig-Schritt. */
function setGeo(label, change) {
  const f = cur();
  if (!f) return;
  mark(label);
  f.geo = { ...f.geo, ...change };
  touched(f);
  render();
}
function turn(by) {
  const f = cur();
  if (!f) return;
  // Gespiegelt dreht sich das Bild am Schirm andersherum
  const dir = f.geo.flip ? -by : by, rotate = (f.geo.rotate + dir + 360) % 360;
  crop.aspect = '';
  setGeo('Gedreht', { rotate });
}
function mirror(axis) {
  const { flip, rotate } = cur().geo;
  // beide Achsen gespiegelt = um 180° gedreht
  if (flip && flip !== axis) setGeo('Gespiegelt', { flip: '', rotate: (rotate + 180) % 360 });
  else setGeo('Gespiegelt', { flip: flip ? '' : axis });
}
function setAspect(a) {
  const f = cur();
  if (!f) return;
  crop.aspect = a;
  if (!a) return paintGeo();
  const [W, H] = srcDims(f), c = f.geo.crop || { x: 0, y: 0, w: W, h: H };
  // so groß wie möglich um die bisherige Mitte
  setGeo('Seitenverhältnis', { crop: fitCrop(a, W, H, f.geo.rotate % 180 !== 0, c.x + c.w / 2, c.y + c.h / 2) });
}
async function detectBars() {
  const f = cur(), b = $('#geo-detect');
  if (!f || b.disabled) return;
  b.disabled = true;
  b.textContent = 'Suche läuft …';
  try {
    const c = await invoke('detect_crop', { path: f.path });
    if (!state.files.includes(f)) return;
    const [W, H] = srcDims(f), t = c && tidyCrop(c, W, H);
    if (!t) toast('Keine schwarzen Ränder gefunden.');
    else {
      if (cur() === f) { crop.aspect = ''; setGeo('Ränder erkannt', { crop: t }); }
      toast(`Ränder erkannt: es bleiben ${t.w}×${t.h}.`);
    }
  } catch (e) { toast(e, true); log(f.info.name, String(e)); }
  b.disabled = false;
  b.textContent = 'Schwarze Ränder erkennen';
}
function geoToAll(f) {
  const [w, h] = srcDims(f), same = state.files.filter(x => x !== f && x.status !== 'running' && String(srcDims(x)) === String([w, h]));
  if (!same.length) return toast(`Keine andere Datei hat ${w}×${h}.`);
  mark('Zuschnitt übertragen');
  same.forEach(x => { x.geo = clone(f.geo); touched(x); });
  render();
  toast(`Auf ${same.length} ${same.length === 1 ? 'Datei' : 'Dateien'} übertragen.`, false, { label: 'Rückgängig', fn: undo });
}

/** Rahmen an Griff `at` um (dx, dy) ziehen; mit `r` (Breite/Höhe) bleibt das Seitenverhältnis fest. */
function dragCrop(c, at, dx, dy, W, H, r) {
  if (at === 'move') return { ...c, x: clamp(c.x + dx, 0, W - c.w), y: clamp(c.y + dy, 0, H - c.h) };
  const min = 32, west = at.includes('w'), east = at.includes('e'), north = at.includes('n'), south = at.includes('s');
  let L = c.x, T = c.y, R = c.x + c.w, B = c.y + c.h;
  if (west) L = clamp(L + dx, 0, R - min);
  if (east) R = clamp(R + dx, L + min, W);
  if (north) T = clamp(T + dy, 0, B - min);
  if (south) B = clamp(B + dy, T + min, H);
  if (!r) return { x: L, y: T, w: R - L, h: B - T };
  let w = R - L, h = B - T;
  const wide = west || east, tall = north || south, cx = (L + R) / 2, cy = (T + B) / 2;
  if (wide && tall) w = Math.max(w, h * r); else if (tall) w = h * r;
  const roomW = west ? R : east ? W - L : 2 * Math.min(cx, W - cx), roomH = north ? B : south ? H - T : 2 * Math.min(cy, H - cy);
  w = Math.min(w, roomW, roomH * r);
  h = w / r;
  return { x: west ? R - w : east ? L : cx - w / 2, y: north ? B - h : south ? T : cy - h / 2, w, h };
}
/** Bewegung am Schirm in Bewegung im ungedrehten Bild umrechnen. */
function toLocal(dx, dy, g) {
  if (g.flip === 'h') dx = -dx;
  if (g.flip === 'v') dy = -dy;
  const [x, y] = { 0: [dx, dy], 90: [dy, -dx], 180: [-dx, -dy], 270: [-dy, dx] }[g.rotate];
  return [x / crop.scale, y / crop.scaleY];
}
const cropRatio = f => !crop.aspect ? 0 : f.geo.rotate % 180 ? 1 / ratioOf(crop.aspect) : ratioOf(crop.aspect);
const cropBox = $('#crop');
cropBox.addEventListener('pointerdown', ev => {
  const f = cur();
  if (!f || ev.button !== 0) return;
  cropBox.setPointerCapture(ev.pointerId);
  const [W, H] = srcDims(f);
  crop.drag = { at: ev.target.dataset.h || 'move', x: ev.clientX, y: ev.clientY, from: f.geo.crop || { x: 0, y: 0, w: W, h: H }, step: mark('Zuschnitt'), moved: false };
});
cropBox.addEventListener('pointermove', ev => {
  const d = crop.drag, f = cur();
  if (!d || !f) return;
  const [W, H] = srcDims(f), [dx, dy] = toLocal(ev.clientX - d.x, ev.clientY - d.y, f.geo);
  if (!d.moved && Math.hypot(ev.clientX - d.x, ev.clientY - d.y) < 2) return;
  d.moved = true;
  f.geo.crop = tidyCrop(dragCrop(d.from, d.at, dx, dy, W, H, cropRatio(f)), W, H);
  layoutVideo();
  paintGeo();
});
const cropDrop = () => {
  const d = crop.drag, f = cur();
  crop.drag = null;
  if (!d) return;
  if (d.moved && f) touched(f); else unmark(d.step);
  render();
};
cropBox.addEventListener('pointerup', cropDrop);
cropBox.addEventListener('pointercancel', cropDrop);
/** Ausschnitt als Zahl. Breite und Höhe wachsen nach rechts und unten; stößt das an, rückt der Ausschnitt nach. */
$('#geo-zahlen').addEventListener('change', ev => {
  const f = cur(), k = ev.target.dataset.g, v = Math.round(Number(ev.target.value));
  if (!f || !k) return;
  const [W, H] = srcDims(f), c = f.geo.crop || { x: 0, y: 0, w: W, h: H };
  ev.target.blur();
  if (ev.target.value === '' || !Number.isFinite(v)) return paintGeo();
  crop.aspect = '';
  setGeo('Zuschnitt', { crop: tidyCrop({ ...c, [k]: v }, W, H) });
});
/** Pfeiltasten am Rahmen: verschieben, mit Umschalt Größe ändern. */
function cropKey(ev) {
  const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key], f = cur();
  if (!way || !f) return false;
  const [W, H] = srcDims(f), px = ev.ctrlKey ? 2 : 8, [x, y] = toLocal(way[0], way[1], f.geo).map(v => Math.sign(v) * px);
  const c = dragCrop(f.geo.crop || { x: 0, y: 0, w: W, h: H }, ev.shiftKey ? (x ? 'e' : 's') : 'move', x, y, W, H, ev.shiftKey ? cropRatio(f) : 0);
  if (!ev.repeat) mark('Zuschnitt');
  f.geo.crop = tidyCrop(c, W, H);
  touched(f);
  render();
  return true;
}
$('#t-crop').onclick = () => cropMode(!crop.on);
$('#geo-done').onclick = () => cropMode(false);
$('#geo-reset').onclick = () => { crop.aspect = ''; setGeo('Zuschnitt zurückgesetzt', noGeo()); };
$('#geo-detect').onclick = detectBars;
$('#geo-left').onclick = () => turn(270);
$('#geo-right').onclick = () => turn(90);
$('#geo-h').onclick = () => mirror('h');
$('#geo-v').onclick = () => mirror('v');
$('#geo-aspect').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) setAspect(b.dataset.v); });
$('#geo-switch').onclick = () => { setK('mode', 'simple'); settingsChanged('mode'); };

// ───────── Einstellungen, die von der gewählten Datei abhängen ─────────
const LANG = { ger: 'Deutsch', deu: 'Deutsch', de: 'Deutsch', eng: 'Englisch', en: 'Englisch', fre: 'Französisch', fra: 'Französisch', spa: 'Spanisch', ita: 'Italienisch', jpn: 'Japanisch', tur: 'Türkisch', und: '' };
const langName = l => LANG[l] ?? l ?? '';
/** Warum der Ton neu encodet werden muss; leer = Kopieren geht. */
function soundNeeds(C) {
  const v = C.video, simple = C.mode === 'simple', multi = !C.audio.first_only;
  const why = [C.audio.normalize && 'Angleichen', C.audio.mix && multi && 'Zusammenmischen', has('gain') && C.audio.gain_db && 'Lauter/leiser',
    simple && has('speed') && v.speed !== 1 && 'Tempo ändern', simple && has('fade') && (v.fade_in || v.fade_out) && 'Ein-/Ausblenden'].filter(Boolean);
  return why.length > 1 ? `${why.slice(0, -1).join(', ')} und ${why.at(-1)}` : why[0] || '';
}
function syncPicture(C, f) {
  paintGeo();
  // Tonspuren
  const audio = f?.info.audio || [], pick = C.audio.tracks.filter(n => n < audio.length), box = $('#tracks');
  const html = audio.map((a, i) => `<label class="track"><input type="checkbox" data-track="${i}"><span>Spur ${i + 1}<small>${esc([a.title, langName(a.lang), a.codec, a.channels > 2 ? `${a.channels}-Kanal` : a.channels === 1 ? 'Mono' : 'Stereo'].filter(Boolean).join(' · '))}</small></span></label>`).join('');
  if (syncPicture.tracks !== html) box.innerHTML = syncPicture.tracks = html;
  box.querySelectorAll('input').forEach((n, i) => { n.checked = !pick.length || pick.includes(i); });
  // Untertitel
  const subs = f?.info.subs_list || [], sel = $('#burn-subs'), want = C.video.burn_subs;
  const opts = '<option value="">Nein</option>' + subs.map((s, i) => `<option value="${s.index}">${esc([`Spur ${i + 1}`, s.title, langName(s.lang)].filter(Boolean).join(' · '))}</option>`).join('') +
    (want !== null && !subs.some(s => s.index === want) ? `<option value="${want}">Spur ${want + 1} (hier nicht vorhanden)</option>` : '');
  if (syncPicture.subs !== opts) sel.innerHTML = syncPicture.subs = opts;
  sel.value = want ?? '';
  sel.disabled = sel.options.length < 2;
  // Hinweise
  const notes = [], v = C.video, len = f ? keptLen(f) / (has('speed') ? v.speed : 1) : 0;
  if (f && has('tonemap') && v.tonemap && !f.info.hdr) notes.push('Diese Datei ist kein HDR – das Umrechnen wird hier übersprungen.');
  if (f?.info.hdr && has('tonemap') && !v.tonemap && v.codec === 'h264') notes.push('Diese Datei ist HDR. Für H.264 wird sie von selbst in normales Bild umgerechnet.');
  if (f?.info.interlaced && has('deinterlace') && !v.deinterlace) notes.push('Diese Datei hat Halbbilder (Streifen bei Bewegung) – „Streifen entfernen“ hilft.');
  if (has('fade') && f && v.fade_in + v.fade_out > len) notes.push('Die Blenden sind zusammen länger als das Video.');
  $('#bild-hint').textContent = notes.join(' ');
  $('#bild-hint').hidden = !notes.length;
  const extra = [has('speed') && v.speed !== 1, has('fade') && (v.fade_in || v.fade_out), has('denoise') && v.denoise, has('sharpen') && v.sharpen, has('deinterlace') && v.deinterlace, has('tonemap') && v.tonemap, has('burn_subs') && want !== null].filter(Boolean).length;
  countBadge('#d-bild', extra);
  countBadge('#d-ton', [C.audio.first_only, C.audio.mix && !C.audio.first_only, has('gain') && C.audio.gain_db, C.audio.normalize, C.audio.stereo && VIRT.recode(C)].filter(Boolean).length);
  // Zielgröße: reicht das für die Länge?
  const sound = C.audio.mode === 'none' ? 0 : C.audio.mode === 'copy' ? (audio.reduce((a, x) => a + (x.bitrate || 160000), 0)) : C.audio.bitrate_k * 1000;
  const guess = len ? v.size_mb * 8 * 1048576 / len - sound : 0, [, h] = f ? outDims(f, geoFor(f, C)) : [0, 0], height = v.scale_h ? Math.min(v.scale_h, h) : h;
  const fine = height * height * 16 / 9 * Math.min(v.fps || 60, f?.info.fps || 30) * 0.045; // grob: so viel braucht es für ein ordentliches Bild
  $('#size-hint').textContent = !f ? 'Passt die Bitrate so an, dass die Datei darunter bleibt.'
    : guess <= 50000 ? `Zu klein für ${fmtDur(len)} – kürzer schneiden oder mehr MB erlauben.`
    : `Ergibt bei ${fmtDur(len)} etwa ${fmtNum(guess / 1e6, guess < 1e6 ? 2 : 1)} Mbit/s fürs Bild${guess < fine ? ` – knapp für ${height}p, eine kleinere Auflösung sieht dann besser aus` : ''}.`;
}
/** Zeigt am zugeklappten Bereich, wie viel darin eingeschaltet ist – sonst wirkt etwas, das man nicht sieht. */
function countBadge(box, n) {
  const s = $(`${box} summary`);
  if (n) s.dataset.n = Language.t(`${n} an`); else delete s.dataset.n;
}
$('#tracks').addEventListener('change', () => {
  const all = [...$('#tracks').querySelectorAll('input')], on = all.map((n, i) => n.checked ? i : -1).filter(i => i >= 0);
  if (!on.length) { toast('Mindestens eine Spur muss bleiben – ganz ohne Ton geht über „Entfernen“.'); return render(); }
  cfg().audio.tracks = on.length === all.length ? [] : on;
  settingsChanged('audio.tracks');
});
$('#burn-subs').addEventListener('change', ev => { cfg().video.burn_subs = ev.target.value === '' ? null : Number(ev.target.value); settingsChanged('video.burn_subs'); });
