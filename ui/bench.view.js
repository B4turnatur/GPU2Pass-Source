// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// Test bench, part 2: examine a picture (difference, waveform, histogram, vectorscope), structure of a file, comparison video.
// Frame, choice and blind test are in bench.js, the counterpart in Rust is src/bench/view.rs.
'use strict';
(() => {
  // ───────── Measuring (no UI, checked in tools/bench_test.mjs) ─────────
  const Measure = {
    /** Two RGBA pictures of the same size. px = difference per pixel as a heat map, `mal` only amplifies the display. mittel in levels (0 to 255). */
    unterschied(a, b, w, h, gain = 8) {
      const px = new Uint8ClampedArray(w * h * 4), F = 32, sx = Math.ceil(w / F), luma = new Float64Array(sx * Math.ceil(h / F)), histogram = new Uint32Array(luma.length);
      let sum = 0, squares = 0, max = 0;
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
        const r = a[i] - b[i], g = a[i + 1] - b[i + 1], bl = a[i + 2] - b[i + 2], d = Math.max(Math.abs(r), Math.abs(g), Math.abs(bl)), k = (y / F | 0) * sx + (x / F | 0);
        sum += d; squares += r * r + g * g + bl * bl; luma[k] += d; histogram[k]++;
        if (d > max) max = d;
        const v = Math.min(1, d * gain / 255); // black → red → yellow → white
        px[i] = v * 3 * 255; px[i + 1] = (v * 3 - 1) * 255; px[i + 2] = (v * 3 - 2) * 255; px[i + 3] = 255;
      }
      let lastUsed = 0;
      for (let k = 1; k < luma.length; k++) if (luma[k] / histogram[k] > luma[lastUsed] / histogram[lastUsed]) lastUsed = k;
      const mse = squares / (w * h * 3);
      return { px, mittel: sum / (w * h), max, psnr: mse ? 10 * Math.log10(255 * 255 / mse) : Infinity, ort: { x: lastUsed % sx * F, y: (lastUsed / sx | 0) * F, w: Math.min(F, w - lastUsed % sx * F), h: Math.min(F, h - (lastUsed / sx | 0) * F), mittel: luma[lastUsed] / histogram[lastUsed] } };
    },
    /** Count per level (0 to 255) for brightness (BT.709), red, green, blue, and the share of pure black and pure white pixels. */
    histogramm(p) {
      const y = new Uint32Array(256), r = new Uint32Array(256), g = new Uint32Array(256), b = new Uint32Array(256), n = p.length / 4;
      for (let i = 0; i < p.length; i += 4) { r[p[i]]++; g[p[i + 1]]++; b[p[i + 2]]++; y[Math.round(0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2])]++; }
      return { y, r, g, b, schwarz: y[0] / n, weiss: y[255] / n };
    },
    /** Brightness from left to right: counters for `bw` columns and 256 levels, row 0 = white. */
    wellenform(p, w, h, bw = 512) {
      const o = new Uint32Array(bw * 256);
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) o[(255 - Math.round(0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2])) * bw + (x * bw / w | 0)]++;
      return o;
    },
    /** Colours as a cloud: centre = grey, stronger towards the outside. 256×256 counters, Cb to the right, Cr upwards (BT.709). */
    vektorskop(p) {
      const o = new Uint32Array(65536);
      for (let i = 0; i < p.length; i += 4) { const [x, y] = Measure.farbort(p[i], p[i + 1], p[i + 2]); o[y * 256 + x]++; }
      return o;
    },
    farbort(r, g, b) { const y = 0.2126 * r + 0.7152 * g + 0.0722 * b, k = v => Math.max(0, Math.min(255, Math.round(v))); return [k(128 + (b - y) / 1.8556), k(127 - (r - y) / 1.5748)]; },
    /** Groups of pictures, from key frame to key frame. bilder = [[time, kind, bytes, key frame]] */
    groups(pictures) {
      const o = [];
      for (const [t, kind, bytes, key] of pictures) { if (key || !o.length) o.push({ t, ganz: !!key, bilder: 0, bytes: 0, arten: {} }); const g = o.at(-1); g.bilder++; g.bytes += bytes; g.arten[kind || '?'] = (g.arten[kind || '?'] || 0) + 1; }
      return o;
    },
  };

  const area = $('#ansicht-bench'), choice = { sicht: 'unterschied', mal: 8, art: 'schieber', laenge: 8, zoom: '1', codec: 'h264', ton: false, ...load('gpu2pass.bench2.v1') }, remember = () => store('gpu2pass.bench2.v1', choice);
  const css = n => getComputedStyle(area.querySelector('.ps')).getPropertyValue(n).trim(), error = e => String(e?.message || e).split('\n')[0];
  const segment = (name, k, l) => `<div class="seg tight" role="group" aria-label="${name}">${l.map(([v, n]) => `<button data-w="${k}" data-v="${v}" class="${String(choice[k]) === v ? 'on' : ''}" aria-pressed="${String(choice[k]) === v}">${n}</button>`).join('')}</div>`;
  const slider = (id, max, value, name, step = 0.01) => `<div class="ps-regler"><span>${name}</span><input type="range" id="${id}" min="0" max="${max}" step="${step}" value="${value}" style="--at:${max ? value / max * 100 : 0}%" aria-label="${name}"><output id="${id}-aus">${fmtTime(value, 2)}</output></div>`;
  /** To choose from: pairs of original and result, then single files of the list. */
  function targets(single) {
    const p = Bench.pairs();
    return [...p.map(x => ({ ...x, paar: true })), ...(single ? state.files.map(f => ({ id: `q${f.id}`, text: `${Language.t('Nur')}: ${f.info.name}`, f })) : [])];
  }
  const select = (id, l, value, name) => `<select id="${id}" aria-label="${name}">${l.map(x => `<option value="${x.id}" translate="no"${x.id === value ? ' selected' : ''}>${esc(x.text)}</option>`).join('')}</select>`;

  // ───────── Examine a picture ─────────
  const picture = { id: '', t: 0, a: null, b: null, dauer: 0, nr: 0, stand: '' };
  const VIEWS = [['unterschied', 'Unterschied'], ['wellenform', 'Wellenform'], ['histogramm', 'Histogramm'], ['vektorskop', 'Vektorskop']];
  const EXPLAINED = { unterschied: 'Schwarz heißt gleich. Je heller, desto stärker weicht das Ergebnis vom Original ab. Der Rahmen zeigt die Stelle mit der größten Abweichung.', wellenform: 'Links und rechts wie im Bild, unten schwarz, oben weiß. Klebt viel am Rand, gehen dort Einzelheiten verloren.', histogramm: 'Wie oft jede Helligkeit vorkommt, links schwarz, rechts weiß. Die Fläche ist die Helligkeit, die Linien sind Rot, Grün und Blau.', vektorskop: 'Die Mitte ist grau, nach außen werden die Farben kräftiger. Eine Wolke neben der Mitte heißt Farbstich.' };
  const picturePart = Bench.addPart('bild', 'Bild untersuchen', 'Wo weicht das Bild ab?', quiet => { if (!quiet || picture.stand !== pictureState()) paintPicture(); });
  const pictureState = () => targets(true).map(x => x.id + x.text).join('|');
  function paintPicture() {
    const l = targets(true);
    picture.stand = pictureState();
    if (!l.some(x => x.id === picture.id)) { picture.id = (l.find(x => x.f === cur()) && !l[0]?.paar ? l.find(x => x.f === cur()) : l[0])?.id || ''; picture.a = picture.b = null; }
    const x = l.find(x => x.id === picture.id), viewKind = !x?.paar && choice.sicht === 'unterschied' ? 'wellenform' : choice.sicht;
    picturePart.innerHTML = `${Bench.head('bild', 'Zeigt für ein einzelnes Bild, wo das Ergebnis vom Original abweicht, und wie Helligkeit und Farben verteilt sind.')}
      ${x ? `<div class="ps-wahl"><div class="row"><span>Video</span>${select('ps2-was', l, picture.id, 'Video')}</div></div>
      <div class="ps-leiste">${segment('Ansicht', 'sicht', VIEWS.filter(([k]) => k !== 'unterschied' || x.paar)).replace(/class="" aria-pressed="false">(Wellenform)/, (m, n) => viewKind === 'wellenform' && choice.sicht === 'unterschied' ? `class="on" aria-pressed="true">${n}` : m)}${viewKind === 'unterschied' ? '<span class="hint">Verstärkung</span>' + segment('Verstärkung', 'mal', [['1', '1×'], ['4', '4×'], ['8', '8×'], ['16', '16×'], ['32', '32×']]) : ''}<span class="spacer"></span><button class="btn small" id="ps2-sichern"${picture.a ? '' : ' disabled'}>Als Bild speichern</button></div>
      <p class="hint">${EXPLAINED[viewKind]}</p>${slider('ps2-t', Math.max(0.01, picture.dauer), picture.t, 'Stelle')}
      <div class="ps-flaechen${viewKind === 'unterschied' || !x.paar ? '' : ' zwei'}" id="ps2-flaechen"></div><p class="hint" id="ps2-text">${picture.a ? '' : 'Das Bild wird geholt …'}</p>`
        : Bench.empty('Wähle zuerst ein Video aus. Es landet auch in der Liste unter „Verkleinern“.')}`;
    if (!x) return;
    if (!picture.a) getPicture(); else drawPicture(viewKind, x.paar);
  }
  async function getPicture() {
    const nr = ++picture.nr, x = targets(true).find(x => x.id === picture.id);
    try {
      const d = x.paar ? x.daten() : { a: x.f.path, fpsA: x.f.info.fps, geo: null, map: t => t };
      if (picture.von !== picture.id) { // new file: get the length, start in the middle
        const p = d.b || d.a, i = await invoke('probe', { path: p }), lastTime = await invoke('video_end', { path: p }).catch(() => 0) || Math.max(0, i.duration - 0.1);
        if (nr !== picture.nr) return;
        Object.assign(picture, { von: picture.id, dauer: lastTime, t: Math.min(picture.wunsch ?? lastTime / 2, lastTime), fps: d.b ? trueRate(i.fps, d.fpsA) : i.fps || 30, wunsch: null });
      }
      const t = Math.round(picture.t * picture.fps) / picture.fps, ta = d.b ? await matchingTime(d, t, Math.max(0, d.map(t)), picture.fps) : t;
      if (nr !== picture.nr) return;
      const [pa, pb] = await Promise.all([invoke('frame', { path: d.a, t: ta, fps: d.fpsA }), d.b && invoke('frame', { path: d.b, t, fps: picture.fps })]);
      const [a, b] = await Promise.all([cmpSide(pa, d.geo), pb && cmpSide(pb, null)]);
      if (nr !== picture.nr) return;
      Object.assign(picture, { a, b: b || null, zeit: ta });
      if (Bench.isOpen('bild')) paintPicture();
    } catch (e) { if (nr === picture.nr && $('#ps2-text')) $('#ps2-text').textContent = error(e); }
  }
  /** Pixels of a picture in the given size. */
  function pixels(source, w, h) { const n = new OffscreenCanvas(w, h), g = n.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(source, 0, 0, w, h); return g.getImageData(0, 0, w, h).data; }
  const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
  function counterPicture(o, w, h, color) { // counters → picture; square root, so that rare values show as well
    const n = canvas(w, h), g = n.getContext('2d'), d = g.createImageData(w, h), max = Math.max(1, ...[...o].sort((a, b) => b - a).slice(0, 400).slice(-1));
    for (let i = 0; i < o.length; i++) if (o[i]) { const v = Math.min(1, Math.sqrt(o[i] / max)) * 0.85 + 0.15, [r, gr, b] = color(i); d.data.set([r * v, gr * v, b * v, 255], i * 4); } else d.data[i * 4 + 3] = 255;
    g.putImageData(d, 0, 0);
    return n;
  }
  function drawPicture(viewKind, pair) {
    const box = $('#ps2-flaechen'), W = picture.a.width, H = picture.a.height;
    if (!box) return;
    if (viewKind === 'unterschied') {
      const r = Measure.unterschied(pixels(picture.a, W, H), pixels(picture.b, W, H), W, H, +choice.mal), n = canvas(W, H), g = n.getContext('2d');
      g.putImageData(new ImageData(r.px, W, H), 0, 0);
      if (r.max) { const s = Math.max(2, Math.round(W / 500)), q = r.ort; g.strokeStyle = '#7ab8ff'; g.lineWidth = s; g.strokeRect(q.x - s, q.y - s, q.w + 2 * s, q.h + 2 * s); }
      n.setAttribute('role', 'img'); n.setAttribute('aria-label', 'Unterschied zwischen Original und Ergebnis');
      box.replaceChildren(n);
      const smaller = picture.b.width !== W || picture.b.height !== H;
      $('#ps2-text').textContent = r.max ? `Mittlere Abweichung ${fmtNum(r.mittel, 2)} von 255 Stufen, größte ${r.max}. PSNR ${fmtNum(r.psnr, 1)} dB.${smaller ? ' Das Ergebnis ist kleiner und wurde dafür vergrößert.' : ''}` : 'Beide Bilder sind Punkt für Punkt gleich.';
      return;
    }
    const w = Math.min(960, W), h = Math.max(2, Math.round(H * w / W)), pages = (pair ? [['Original', picture.a], ['Ergebnis', picture.b]] : [['', picture.a]]).filter(s => s[1]);
    const texts = [];
    box.replaceChildren(...pages.map(([name, q]) => {
      const p = pixels(q, w, h), f = document.createElement('figure');
      let n;
      if (viewKind === 'wellenform') n = counterPicture(Measure.wellenform(p, w, h), 512, 256, () => [170, 240, 190]);
      else if (viewKind === 'vektorskop') n = vector(Measure.vektorskop(p));
      else { const x = Measure.histogramm(p); n = histo(x); if (x.schwarz > 0.005 || x.weiss > 0.005) texts.push(`${name ? `${Language.t(name)}: ` : ''}${Language.t(`${fmtNum(x.schwarz * 100, 1)} % ganz schwarz, ${fmtNum(x.weiss * 100, 1)} % ganz weiß`)}`); }
      n.setAttribute('role', 'img');
      n.setAttribute('aria-label', `${Language.t(VIEWS.find(s => s[0] === viewKind)[1])} ${Language.t(name)}`);
      f.append(n);
      if (name) f.append(Object.assign(document.createElement('figcaption'), { textContent: name }));
      return f;
    }));
    $('#ps2-text').textContent = texts.join(' · ');
  }
  function histo(x) {
    const n = canvas(768, 256), g = n.getContext('2d'), top = Math.max(1, ...[...x.y].slice(1, 255), ...[...x.r].slice(1, 255), ...[...x.g].slice(1, 255), ...[...x.b].slice(1, 255)), yOf = v => 256 - Math.min(1, v / top) * 250;
    g.fillStyle = '#000'; g.fillRect(0, 0, 768, 256);
    const gone = d => { g.beginPath(); g.moveTo(0, 256); d.forEach((v, i) => g.lineTo(i * 3 + 1.5, yOf(v))); };
    g.fillStyle = '#6d6d6d'; gone(x.y); g.lineTo(768, 256); g.fill();
    for (const [k, f] of [['r', '#ff6b64'], ['g', '#74d39a'], ['b', '#7ab8ff']]) { g.strokeStyle = f; g.lineWidth = 1.6; gone(x[k]); g.stroke(); }
    return n;
  }
  function vector(o) {
    // every point in its own colour, plus a cross and the places of the primary colours
    const n = canvas(512, 512), g = n.getContext('2d'), raw = counterPicture(o, 256, 256, i => { const cb = i % 256 - 128, cr = 127 - (i / 256 | 0), k = v => Math.max(40, Math.min(255, v)); return [k(150 + 1.5748 * cr), k(150 - 0.1873 * cb - 0.4681 * cr), k(150 + 1.8556 * cb)]; });
    g.imageSmoothingEnabled = false;
    g.drawImage(raw, 0, 0, 512, 512);
    g.strokeStyle = 'rgba(255,255,255,.25)';
    g.beginPath(); g.moveTo(256, 0); g.lineTo(256, 512); g.moveTo(0, 256); g.lineTo(512, 256); g.stroke();
    g.font = '600 13px "Segoe UI", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const [name, r, gr, b] of [['Rot', 191, 0, 0], ['Gelb', 191, 191, 0], ['Grün', 0, 191, 0], ['Cyan', 0, 191, 191], ['Blau', 0, 0, 191], ['Magenta', 191, 0, 191]]) {
      const [x, y] = Measure.farbort(r, gr, b);
      g.strokeStyle = g.fillStyle = `rgb(${Math.max(r, 90)},${Math.max(gr, 90)},${Math.max(b, 90)})`;
      g.strokeRect(x * 2 - 10, y * 2 - 10, 20, 20);
      g.fillText(Language.t(name, 'farbort'), x * 2, y * 2 + (y > 127 ? 22 : -20));
    }
    return n;
  }
  async function savePicture() {
    const n = [...picturePart.querySelectorAll('canvas')], p = await T.dialog.save({ defaultPath: `${Language.t('Prüfbild')}.png`, filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (!p || !n.length) return;
    const w = n.reduce((a, c) => a + c.width, 0) + (n.length - 1) * 12, all = canvas(w, n[0].height), g = all.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, w, all.height);
    n.reduce((x, c) => { g.drawImage(c, x, 0); return x + c.width + 12; }, 0);
    try { await invoke('save_image', { path: p, data: all.toDataURL('image/png').split(',')[1] }); toast('Gespeichert.'); } catch (e) { toast(error(e), true); }
  }

  // ───────── Structure of a file ─────────
  const open = { id: '', von: 0, d: null, g: null, nr: 0, stand: '', ueber: -1 }, WINDOW = 10;
  const KIND = { I: ['Ganzes Bild', '--accent'], P: ['Bild aus dem vorigen', '--auf-p'], B: ['Bild aus vorigem und folgendem', '--auf-b'] };
  const structurePart = Bench.addPart('aufbau', 'Aufbau der Datei', 'Wie ist die Datei aufgebaut?', quiet => { if (!quiet || open.stand !== structureState()) paintStructure(); });
  /** Single files: originals and their results. */
  const files = () => state.files.flatMap(f => [{ id: `a${f.id}`, text: f.info.name, pfad: f.path }, ...(canCompare(f) ? f.result.outputs.map((p, i) => ({ id: `b${f.id}-${i}`, text: `${Language.t('Ergebnis')}: ${basename(p)}`, pfad: p })) : [])]);
  const structureState = () => files().map(x => x.id + x.pfad).join('|');
  function paintStructure() {
    const l = files();
    open.stand = structureState();
    if (!l.some(x => x.id === open.id)) Object.assign(open, { id: (l.find(x => x.id === `a${cur()?.id}`) || l[0])?.id || '', d: null, g: null, von: 0 });
    const x = l.find(x => x.id === open.id), d = open.d, g = open.g;
    structurePart.innerHTML = `${Bench.head('aufbau', 'Ein Video speichert nur selten ein ganzes Bild. Dazwischen steht nur, was sich geändert hat. Hier siehst du jedes Bild mit seiner Art und Größe.')}
      ${x ? `<div class="ps-wahl"><div class="row"><span>Video</span>${select('ps3-was', l, open.id, 'Video')}</div></div>
      ${g ? `<div class="ps-zahlen">${[[fmtNum(g.bilder, 0), 'Bilder'], [fmtNum(g.keyframes, 0), 'Keyframes'], [g.keyframes > 1 ? `${fmtNum(g.dauer / g.keyframes, 1)} s` : '–', 'mittlerer Abstand der Keyframes'], [g.keyframes ? fmtBytes(g.key_bytes / g.keyframes) : '–', 'je Keyframe'], [g.bilder > g.keyframes ? fmtBytes((g.bild - g.key_bytes) / (g.bilder - g.keyframes)) : '–', 'je anderes Bild'], [g.bild ? `${fmtNum(g.key_bytes / g.bild * 100, 0)} %` : '–', 'der Bilddaten sind Keyframes']].map(([w, n]) => `<div><b>${w}</b><span>${n}</span></div>`).join('')}</div>` : ''}
      ${slider('ps3-t', Math.max(0.01, (g?.dauer || 0) - 1), open.von, 'Anfang des Ausschnitts', 0.1)}
      <div class="ps-saeulen" id="ps3-flaeche" tabindex="0" role="img" aria-label="Größe jedes Bildes im Ausschnitt"><canvas></canvas><div class="ps-tip" hidden></div></div>
      <div class="ps-legende">${Object.entries(KIND).map(([k, [n, f]]) => `<span><i style="background:var(${f})"></i><b>${k}</b> ${n}</span>`).join('')}<span><i class="strich"></i>Keyframe: Hier kann man hineinspringen und ohne Encoden schneiden</span></div>
      <div id="ps3-gruppen"></div>` : Bench.empty('Wähle zuerst ein Video aus. Es landet auch in der Liste unter „Verkleinern“.')}`;
    if (!x) return;
    if (!d) fetchStructure(x); else { drawStructure(); paintGroups(); }
    new ResizeObserver(() => requestAnimationFrame(drawStructure)).observe($('#ps3-flaeche'));
  }
  async function fetchStructure(x) {
    const nr = ++open.nr;
    try {
      const [d, g] = await Promise.all([callModule('bench', 'aufbau', { pfad: x.pfad, von: open.von, dauer: WINDOW }), open.g || Bench.bitrate(x.pfad, 'aufbau')]);
      if (nr !== open.nr) return;
      const firstOf = !open.g;
      Object.assign(open, { d, g });
      if (!Bench.isOpen('aufbau')) return;
      if (firstOf) paintStructure(); else { drawStructure(); paintGroups(); }
    } catch (e) { if (nr === open.nr && !/^Abgebrochen/.test(error(e)) && $('#ps3-gruppen')) $('#ps3-gruppen').innerHTML = `<p class="hint">${esc(error(e))}</p>`; }
  }
  function drawStructure() {
    const cv = $('#ps3-flaeche canvas'), l = open.d?.bilder;
    if (!cv || !l) return;
    const k = devicePixelRatio || 1, W = cv.width = cv.clientWidth * k, H = cv.height = cv.clientHeight * k, g = cv.getContext('2d'), top = Math.max(...l.map(b => b[2]), 1), wide = W / l.length;
    l.forEach(([, kind, bytes, key], i) => {
      const h = Math.max(k, Math.sqrt(bytes / top) * (H - 14 * k)); // square root: otherwise nothing shows next to the key frames
      if (key) { g.fillStyle = css('--line-2'); g.fillRect(i * wide, 0, Math.max(k, 1), H); }
      g.globalAlpha = open.ueber < 0 || open.ueber === i ? 1 : 0.55;
      g.fillStyle = css((KIND[kind] || KIND.P)[1]);
      g.fillRect(i * wide, H - h, Math.max(k, wide - (wide > 3 * k ? k : 0)), h);
    });
    g.globalAlpha = 1;
  }
  function paintGroups() {
    const l = Measure.groups(open.d.bilder), box = $('#ps3-gruppen'), kinds = [...new Set(open.d.bilder.map(b => b[1]))].filter(a => KIND[a]);
    if (!box) return;
    box.innerHTML = `<details class="more"${open.mehr ? ' open' : ''}><summary>Bildgruppen in diesem Ausschnitt als Tabelle</summary><div><table class="ps-tab"><thead><tr><th scope="col">Beginnt bei</th><th scope="col">Bilder</th><th scope="col">Länge</th>${kinds.map(a => `<th scope="col">${a}</th>`).join('')}<th scope="col">Größe</th></tr></thead>
      <tbody>${l.slice(0, 200).map((x, i) => `<tr><th scope="row">${x.ganz ? fmtTime(x.t) : `${fmtTime(x.t)} <small>(angeschnitten)</small>`}</th><td>${x.bilder}${i === l.length - 1 ? ' <small>(angeschnitten)</small>' : ''}</td><td>${fmtNum(x.bilder / (open.d.fps || 1), 2)} s</td>${kinds.map(a => `<td>${x.arten[a] || 0}</td>`).join('')}<td>${fmtBytes(x.bytes)}</td></tr>`).join('')}</tbody></table>
      ${kinds.includes('B') || open.d.codec !== 'av1' ? '' : '<p class="hint">Bei AV1 heißen alle zusammengesetzten Bilder P, auch wenn sie auf spätere Bilder zugreifen. Unsichtbare Hilfsbilder zählen zu dem Bild, mit dem sie gespeichert sind.</p>'}</div></details>`;
  }

  // ───────── Comparison video ─────────
  /** Draws a caption as a picture for the video, because not every ffmpeg can write text. null = none. */
  function label(text) {
    if (!(text = text.trim())) return null;
    const yOf = 64, n = new OffscreenCanvas(1, 1), g = n.getContext('2d', { willReadFrequently: true });
    g.font = `600 ${yOf}px "Segoe UI", sans-serif`; // as in cmpSchild
    const w = Math.ceil(g.measureText(text).width + yOf * 1.2), h = Math.ceil(yOf * 1.9);
    n.width = w; n.height = h;
    cmpLabel(g, text, 0, 0, yOf, false);
    const p = g.getImageData(0, 0, w, h).data;
    let s = '';
    for (let i = 0; i < p.length; i += 0x8000) s += String.fromCharCode(...p.subarray(i, i + 0x8000));
    return { w, h, daten: btoa(s) };
  }
  const clip = { id: '', von: 0, ta: null, tb: null, aus: null, stand: '' };
  const clipPart = Bench.addPart('video', 'Vergleichsvideo', 'Wie zeige ich den Unterschied?', quiet => { if (!quiet || clip.stand !== clipState()) paintClip(); });
  const clipState = () => Bench.pairs().map(x => x.id).join('|') + Bench.taken();
  function presetText(d) { const o = d.sizeA && fmtBytes(d.sizeA), e = d.sizeB && fmtBytes(d.sizeB); return [`${Language.t('Original')}${o ? ` · ${Language.t(o)}` : ''}`, `${Language.t('Ergebnis')}${e ? ` · ${Language.t(e)}` : ''}`]; }
  function paintClip() {
    const l = Bench.pairs();
    clip.stand = clipState();
    if (!l.some(x => x.id === clip.id)) Object.assign(clip, { id: l[0]?.id || '', von: 0, aus: null });
    const x = l.find(x => x.id === clip.id), full = Bench.taken();
    clipPart.innerHTML = `${Bench.head('video', 'Macht aus Original und Ergebnis ein Video zum Zeigen: mit wanderndem Schieber oder beide nebeneinander.')}
      ${x ? `<div class="ps-wahl"><div class="row"><span>Video</span>${select('ps4-was', l, clip.id, 'Video')}</div>
        <div class="row"><span>Art</span>${segment('Art', 'art', [['schieber', 'Schieber wandert'], ['fest', 'Schieber fest'], ['neben', 'Nebeneinander'], ['unter', 'Untereinander']])}</div>
        <div class="row"><span>Beginnt bei</span><input type="text" class="time short" id="ps4-von" value="${fmtTime(clip.von, 1)}" aria-label="Beginnt bei"></div>
        <div class="row"><span>Länge</span><span class="unit"><input type="number" class="tiny" id="ps4-lang" min="1" max="600" step="1" value="${choice.laenge}" aria-label="Länge in Sekunden"> s</span></div>
        <details class="more"${clip.mehr ? ' open' : ''}><summary>Mehr einstellen: Beschriftung, Format, Ton</summary><div>
        <div class="row"><span>Vergrößern<small>zeigt die Mitte des Bildes, Unterschiede werden deutlicher</small></span>${segment('Vergrößern', 'zoom', [['1', 'Nein'], ['2', '2×'], ['4', '4×']])}</div>
        <div class="row"><span>Beschriftung Original</span><input type="text" id="ps4-a" maxlength="80" value="${esc(clip.ta ?? presetText(x.daten())[0])}" translate="no" aria-label="Beschriftung Original"></div>
        <div class="row"><span>Beschriftung Ergebnis</span><input type="text" id="ps4-b" maxlength="80" value="${esc(clip.tb ?? presetText(x.daten())[1])}" translate="no" aria-label="Beschriftung Ergebnis"></div>
        <div class="row"><span>Format</span>${segment('Format', 'codec', [['h264', 'H.264, läuft überall'], ['hevc', 'HEVC'], ['av1', 'AV1']].filter(([c]) => codecAvailable(c)))}</div>
        <label class="row tap"><span>Ton des Originals</span><span class="switch"><input type="checkbox" id="ps4-ton"${choice.ton ? ' checked' : ''}><i></i></span></label></div></details></div>
      <div class="ps-los"><button class="btn primary" id="ps4-los"${full ? ' disabled' : ''}>Video erstellen</button><span class="hint">${full ? 'Gerade läuft etwas anderes.' : 'Nur zum Zeigen: Zum Messen taugt das Video nicht.'}</span></div>
      ${clip.aus ? `<div class="ps-mehr"><b translate="no">${esc(basename(clip.aus.outputs[0]))}</b><span class="hint">${esc(clip.aus.note)}</span><button class="btn small" data-pfad="${esc(clip.aus.outputs[0])}" data-tu="open_file">Öffnen</button><button class="btn small" data-pfad="${esc(clip.aus.outputs[0])}" data-tu="reveal">Im Ordner zeigen</button></div>` : ''}`
        : Bench.empty('Dafür brauchst du ein fertig verkleinertes Video oder ein paar Proben aus der Qualitätsreihe.', 'reihe')}`;
  }
  async function startClip() {
    const x = Bench.pairs().find(x => x.id === clip.id);
    if (!x || Bench.taken()) return;
    const d = x.daten(), kind = choice.art;
    try {
      if ((d.speed || 1) !== 1) throw new Error('Bei geändertem Tempo laufen beide Videos verschieden schnell, das geht hier nicht.');
      const lastTime = await invoke('video_end', { path: d.b }), fpsB = trueRate((await invoke('probe', { path: d.b })).fps, d.fpsA), from = Math.round(clamp(clip.von, 0, Math.max(0, lastTime - 0.5)) * fpsB) / fpsB;
      let duration = Math.min(+choice.laenge || 8, lastTime - from);
      // Beyond a cut the original goes on somewhere else: only up to there
      const matches = l => Math.abs(d.map(from + l) - d.map(from) - l) < 0.05;
      if (!matches(duration - 0.05)) { let a = 0, b = duration; for (let i = 0; i < 24; i++) { const m = (a + b) / 2; matches(m) ? a = m : b = m; } duration = a - 0.05; if (duration < 0.5) throw new Error('Hier liegt gleich ein Schnitt. Bitte eine andere Stelle wählen.'); toast(`Wegen eines Schnitts wird das Video nur ${fmtNum(duration, 1)} Sekunden lang.`); }
      const target = await T.dialog.save({ defaultPath: `${dirname(x.id[0] === 'r' ? d.a : d.b)}\\${stem(d.a)}_${Language.t('Vergleich')}.mp4`, filters: [{ name: 'Video', extensions: ['mp4'] }] });
      if (!target) return;
      const middle = Math.round((from + duration / 2) * fpsB) / fpsB, ta = await matchingTime(d, middle, Math.max(0, d.map(middle)), fpsB) - (middle - from);
      const p = { was: 'vergleichsvideo', a: d.a, b: d.b, ta: Math.max(0, ta), tb: from, dauer: duration, lage: isNoGeo(d.geo) ? null : d.geo, art: kind, zoom: +choice.zoom, schild_a: label($('#ps4-a').value), schild_b: label($('#ps4-b').value), codec: choice.codec, ton: choice.ton, tag: S.app.tag };
      const run = startExtra({ art: 'bench', titel: `Vergleichsvideo: ${d.title}`, ausgabe: target, plan: p });
      paintClip();
      const r = await run;
      if (r) { clip.aus = r; toast('Vergleichsvideo gespeichert.'); }
    } catch (e) { toast(error(e), true); log('Prüfstand', error(e)); }
    if (Bench.isOpen('video')) paintClip();
  }

  // ───────── Controls ─────────
  area.addEventListener('click', ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.dataset.w) { choice[b.dataset.w] = b.dataset.v; remember(); (picturePart.contains(b) ? paintPicture : paintClip)(); }
    else if (b.id === 'ps2-sichern') savePicture();
    else if (b.id === 'ps4-los') startClip();
    else if (b.dataset.tu) invoke(b.dataset.tu, { path: b.dataset.pfad }).catch(e => toast(error(e), true));
  });
  area.addEventListener('toggle', ev => { const s = ev.target.closest('[data-ps]'); if (s === clipPart) clip.mehr = ev.target.open; else if (s === structurePart) open.mehr = ev.target.open; }, true); // stays open when it is drawn again
  let timer = 0;
  area.addEventListener('input', ev => {
    const n = ev.target, later = f => { clearTimeout(timer); timer = setTimeout(f, 160); };
    if (n.type === 'range' && /^ps[23]-t$/.test(n.id)) { n.style.setProperty('--at', `${n.value / n.max * 100}%`); $(`#${n.id}-aus`).textContent = fmtTime(+n.value, 2); if (n.id === 'ps2-t') { picture.t = +n.value; later(getPicture); } else { open.von = +n.value; later(() => { const x = files().find(x => x.id === open.id); if (x) fetchStructure(x); }); } }
    else if (n.id === 'ps4-von') { const t = parseTime(n.value); if (t >= 0) clip.von = t; }
    else if (n.id === 'ps4-lang') { if (+n.value >= 1) { choice.laenge = clamp(+n.value, 1, 600); remember(); } }
    else if (n.id === 'ps4-a') clip.ta = n.value;
    else if (n.id === 'ps4-b') clip.tb = n.value;
  });
  area.addEventListener('change', ev => {
    const n = ev.target;
    if (n.id === 'ps2-was') { Object.assign(picture, { id: n.value, a: null, b: null }); paintPicture(); }
    else if (n.id === 'ps3-was') { Object.assign(open, { id: n.value, d: null, g: null, von: 0 }); paintStructure(); }
    else if (n.id === 'ps4-was') { Object.assign(clip, { id: n.value, ta: null, tb: null, aus: null, von: 0 }); paintClip(); }
    else if (n.id === 'ps4-ton') { choice.ton = n.checked; remember(); }
  });
  // Bars: show what is under the mouse or the arrow keys; a click opens the picture
  function showTip(i) {
    const f = $('#ps3-flaeche'), l = open.d?.bilder, tip = f?.querySelector('.ps-tip');
    if (!tip) return;
    open.ueber = l && i >= 0 && i < l.length ? i : -1;
    tip.hidden = open.ueber < 0;
    drawStructure();
    if (open.ueber < 0) return;
    const [t, kind, bytes, key] = l[i], im = l.reduce((a, b) => a + b[2], 0) / l.length;
    tip.innerHTML = `<div>${fmtTime(t, 3)}<b>${esc(kind || '?')}${key ? ' · Keyframe' : ''}</b></div><div>Größe<b>${fmtBytes(bytes)}</b></div><p>${fmtNum(bytes / im, 1)}-mal so groß wie der Durchschnitt</p>`;
    const x = (i + 0.5) / l.length * f.clientWidth;
    tip.style.left = `${clamp(x - tip.offsetWidth / 2, 0, f.clientWidth - tip.offsetWidth)}px`;
  }
  const column = ev => { const f = ev.target.closest?.('#ps3-flaeche'); if (!f || !open.d) return -1; const r = f.getBoundingClientRect(); return Math.floor((ev.clientX - r.left) / r.width * open.d.bilder.length); };
  structurePart.addEventListener('pointermove', ev => { const i = column(ev); if (i !== open.ueber) showTip(i); });
  structurePart.addEventListener('pointerleave', () => showTip(-1));
  const showPictureOf = i => { const x = files().find(x => x.id === open.id), b = open.d?.bilder[i], f = state.files.find(f => `a${f.id}` === open.id || open.id.startsWith(`b${f.id}-`)); if (!b || !f || !x) return; Object.assign(picture, { id: open.id[0] === 'a' ? `q${f.id}` : `f${f.id}`, a: null, b: null, von: '', wunsch: b[0] }); Bench.goToKey('bild'); };
  structurePart.addEventListener('click', ev => { const i = column(ev); if (i >= 0) showPictureOf(i); });
  structurePart.addEventListener('keydown', ev => {
    if (ev.target.id !== 'ps3-flaeche' || !open.d) return;
    const s = { ArrowLeft: -1, ArrowRight: 1 }[ev.key];
    if (s) { ev.preventDefault(); showTip(clamp((open.ueber < 0 ? (s > 0 ? -1 : open.d.bilder.length) : open.ueber) + s, 0, open.d.bilder.length - 1)); }
    else if (ev.key === 'Enter' && open.ueber >= 0) { ev.preventDefault(); showPictureOf(open.ueber); }
  });

  Palette.source(() => [
    { group: 'Prüfstand', text: 'Bild untersuchen: Unterschied und Farben', hints: 'Wellenform Histogramm Vektorskop Differenz Scope PSNR', fn: () => Bench.goToKey('bild') },
    { group: 'Prüfstand', text: 'Aufbau der Datei: Bildarten und Größen', hints: 'GOP Keyframe I P B Frame Bildgruppe', fn: () => Bench.goToKey('aufbau') },
    { group: 'Prüfstand', text: 'Vergleichsvideo: Original und Ergebnis', hints: 'vorher nachher Schieber nebeneinander before after', fn: () => Bench.goToKey('video') }]);
})();
