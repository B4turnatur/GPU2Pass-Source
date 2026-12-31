// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// Test bench, part 2: examine a picture (difference, waveform, histogram, vectorscope), structure of a file, comparison video.
// Frame, choice and blind test are in bench.js, the counterpart in Rust is src/bench/view.rs.
'use strict';
(() => {
  // ───────── Measuring (no UI, checked in tools/bench_test.mjs) ─────────
  const Messen = {
    /** Two RGBA pictures of the same size. px = difference per pixel as a heat map, `mal` only amplifies the display. mittel in levels (0 to 255). */
    unterschied(a, b, w, h, mal = 8) {
      const px = new Uint8ClampedArray(w * h * 4), F = 32, sx = Math.ceil(w / F), feld = new Float64Array(sx * Math.ceil(h / F)), anz = new Uint32Array(feld.length);
      let summe = 0, quadrat = 0, max = 0;
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
        const r = a[i] - b[i], g = a[i + 1] - b[i + 1], bl = a[i + 2] - b[i + 2], d = Math.max(Math.abs(r), Math.abs(g), Math.abs(bl)), k = (y / F | 0) * sx + (x / F | 0);
        summe += d; quadrat += r * r + g * g + bl * bl; feld[k] += d; anz[k]++;
        if (d > max) max = d;
        const v = Math.min(1, d * mal / 255); // black → red → yellow → white
        px[i] = v * 3 * 255; px[i + 1] = (v * 3 - 1) * 255; px[i + 2] = (v * 3 - 2) * 255; px[i + 3] = 255;
      }
      let wo = 0;
      for (let k = 1; k < feld.length; k++) if (feld[k] / anz[k] > feld[wo] / anz[wo]) wo = k;
      const mse = quadrat / (w * h * 3);
      return { px, mittel: summe / (w * h), max, psnr: mse ? 10 * Math.log10(255 * 255 / mse) : Infinity, ort: { x: wo % sx * F, y: (wo / sx | 0) * F, w: Math.min(F, w - wo % sx * F), h: Math.min(F, h - (wo / sx | 0) * F), mittel: feld[wo] / anz[wo] } };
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
      for (let i = 0; i < p.length; i += 4) { const [x, y] = Messen.farbort(p[i], p[i + 1], p[i + 2]); o[y * 256 + x]++; }
      return o;
    },
    farbort(r, g, b) { const y = 0.2126 * r + 0.7152 * g + 0.0722 * b, k = v => Math.max(0, Math.min(255, Math.round(v))); return [k(128 + (b - y) / 1.8556), k(127 - (r - y) / 1.5748)]; },
    /** Groups of pictures, from key frame to key frame. bilder = [[time, kind, bytes, key frame]] */
    gruppen(bilder) {
      const o = [];
      for (const [t, art, bytes, key] of bilder) { if (key || !o.length) o.push({ t, ganz: !!key, bilder: 0, bytes: 0, arten: {} }); const g = o.at(-1); g.bilder++; g.bytes += bytes; g.arten[art || '?'] = (g.arten[art || '?'] || 0) + 1; }
      return o;
    },
  };

  const bereich = $('#ansicht-bench'), wahl = { sicht: 'unterschied', mal: 8, art: 'schieber', laenge: 8, zoom: '1', codec: 'h264', ton: false, ...load('gpu2pass.bench2.v1') }, merke = () => store('gpu2pass.bench2.v1', wahl);
  const css = n => getComputedStyle(bereich.querySelector('.ps')).getPropertyValue(n).trim(), fehler = e => String(e?.message || e).split('\n')[0];
  const segm = (name, k, l) => `<div class="seg tight" role="group" aria-label="${name}">${l.map(([v, n]) => `<button data-w="${k}" data-v="${v}" class="${String(wahl[k]) === v ? 'on' : ''}" aria-pressed="${String(wahl[k]) === v}">${n}</button>`).join('')}</div>`;
  const regler = (id, max, wert, name, step = 0.01) => `<div class="ps-regler"><span>${name}</span><input type="range" id="${id}" min="0" max="${max}" step="${step}" value="${wert}" style="--at:${max ? wert / max * 100 : 0}%" aria-label="${name}"><output id="${id}-aus">${fmtTime(wert, 2)}</output></div>`;
  /** To choose from: pairs of original and result, then single files of the list. */
  function ziele(einzeln) {
    const p = Bench.paare();
    return [...p.map(x => ({ ...x, paar: true })), ...(einzeln ? state.files.map(f => ({ id: `q${f.id}`, text: `${Sprache.t('Nur')}: ${f.info.name}`, f })) : [])];
  }
  const auswahl = (id, l, wert, name) => `<select id="${id}" aria-label="${name}">${l.map(x => `<option value="${x.id}" translate="no"${x.id === wert ? ' selected' : ''}>${esc(x.text)}</option>`).join('')}</select>`;

  // ───────── Examine a picture ─────────
  const bild = { id: '', t: 0, a: null, b: null, dauer: 0, nr: 0, stand: '' };
  const SICHT = [['unterschied', 'Unterschied'], ['wellenform', 'Wellenform'], ['histogramm', 'Histogramm'], ['vektorskop', 'Vektorskop']];
  const ERKLAERT = { unterschied: 'Schwarz heißt gleich. Je heller, desto stärker weicht das Ergebnis vom Original ab. Der Rahmen zeigt die Stelle mit der größten Abweichung.', wellenform: 'Links und rechts wie im Bild, unten schwarz, oben weiß. Klebt viel am Rand, gehen dort Einzelheiten verloren.', histogramm: 'Wie oft jede Helligkeit vorkommt, links schwarz, rechts weiß. Die Fläche ist die Helligkeit, die Linien sind Rot, Grün und Blau.', vektorskop: 'Die Mitte ist grau, nach außen werden die Farben kräftiger. Eine Wolke neben der Mitte heißt Farbstich.' };
  const sBild = Bench.neuerTeil('bild', 'Bild untersuchen', 'Wo weicht das Bild ab?', leise => { if (!leise || bild.stand !== standBild()) maleBild(); });
  const standBild = () => ziele(true).map(x => x.id + x.text).join('|');
  function maleBild() {
    const l = ziele(true);
    bild.stand = standBild();
    if (!l.some(x => x.id === bild.id)) { bild.id = (l.find(x => x.f === cur()) && !l[0]?.paar ? l.find(x => x.f === cur()) : l[0])?.id || ''; bild.a = bild.b = null; }
    const x = l.find(x => x.id === bild.id), sicht = !x?.paar && wahl.sicht === 'unterschied' ? 'wellenform' : wahl.sicht;
    sBild.innerHTML = `${Bench.kopf('bild', 'Zeigt für ein einzelnes Bild, wo das Ergebnis vom Original abweicht, und wie Helligkeit und Farben verteilt sind.')}
      ${x ? `<div class="ps-wahl"><div class="row"><span>Video</span>${auswahl('ps2-was', l, bild.id, 'Video')}</div></div>
      <div class="ps-leiste">${segm('Ansicht', 'sicht', SICHT.filter(([k]) => k !== 'unterschied' || x.paar)).replace(/class="" aria-pressed="false">(Wellenform)/, (m, n) => sicht === 'wellenform' && wahl.sicht === 'unterschied' ? `class="on" aria-pressed="true">${n}` : m)}${sicht === 'unterschied' ? '<span class="hint">Verstärkung</span>' + segm('Verstärkung', 'mal', [['1', '1×'], ['4', '4×'], ['8', '8×'], ['16', '16×'], ['32', '32×']]) : ''}<span class="spacer"></span><button class="btn small" id="ps2-sichern"${bild.a ? '' : ' disabled'}>Als Bild speichern</button></div>
      <p class="hint">${ERKLAERT[sicht]}</p>${regler('ps2-t', Math.max(0.01, bild.dauer), bild.t, 'Stelle')}
      <div class="ps-flaechen${sicht === 'unterschied' || !x.paar ? '' : ' zwei'}" id="ps2-flaechen"></div><p class="hint" id="ps2-text">${bild.a ? '' : 'Das Bild wird geholt …'}</p>`
        : Bench.leer('Wähle zuerst ein Video aus. Es landet auch in der Liste unter „Verkleinern“.')}`;
    if (!x) return;
    if (!bild.a) holeBild(); else zeichneBild(sicht, x.paar);
  }
  async function holeBild() {
    const nr = ++bild.nr, x = ziele(true).find(x => x.id === bild.id);
    try {
      const d = x.paar ? x.daten() : { a: x.f.path, fpsA: x.f.info.fps, geo: null, map: t => t };
      if (bild.von !== bild.id) { // new file: get the length, start in the middle
        const p = d.b || d.a, i = await invoke('probe', { path: p }), ende = await invoke('video_end', { path: p }).catch(() => 0) || Math.max(0, i.duration - 0.1);
        if (nr !== bild.nr) return;
        Object.assign(bild, { von: bild.id, dauer: ende, t: Math.min(bild.wunsch ?? ende / 2, ende), fps: d.b ? echteRate(i.fps, d.fpsA) : i.fps || 30, wunsch: null });
      }
      const t = Math.round(bild.t * bild.fps) / bild.fps, ta = d.b ? await passendeZeit(d, t, Math.max(0, d.map(t)), bild.fps) : t;
      if (nr !== bild.nr) return;
      const [pa, pb] = await Promise.all([invoke('frame', { path: d.a, t: ta, fps: d.fpsA }), d.b && invoke('frame', { path: d.b, t, fps: bild.fps })]);
      const [a, b] = await Promise.all([cmpSeite(pa, d.geo), pb && cmpSeite(pb, null)]);
      if (nr !== bild.nr) return;
      Object.assign(bild, { a, b: b || null, zeit: ta });
      if (Bench.offen('bild')) maleBild();
    } catch (e) { if (nr === bild.nr && $('#ps2-text')) $('#ps2-text').textContent = fehler(e); }
  }
  /** Pixels of a picture in the given size. */
  function punkte(quelle, w, h) { const n = new OffscreenCanvas(w, h), g = n.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(quelle, 0, 0, w, h); return g.getImageData(0, 0, w, h).data; }
  const leinwand = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
  function zaehlerBild(o, w, h, farbe) { // counters → picture; square root, so that rare values show as well
    const n = leinwand(w, h), g = n.getContext('2d'), d = g.createImageData(w, h), max = Math.max(1, ...[...o].sort((a, b) => b - a).slice(0, 400).slice(-1));
    for (let i = 0; i < o.length; i++) if (o[i]) { const v = Math.min(1, Math.sqrt(o[i] / max)) * 0.85 + 0.15, [r, gr, b] = farbe(i); d.data.set([r * v, gr * v, b * v, 255], i * 4); } else d.data[i * 4 + 3] = 255;
    g.putImageData(d, 0, 0);
    return n;
  }
  function zeichneBild(sicht, paar) {
    const box = $('#ps2-flaechen'), W = bild.a.width, H = bild.a.height;
    if (!box) return;
    if (sicht === 'unterschied') {
      const r = Messen.unterschied(punkte(bild.a, W, H), punkte(bild.b, W, H), W, H, +wahl.mal), n = leinwand(W, H), g = n.getContext('2d');
      g.putImageData(new ImageData(r.px, W, H), 0, 0);
      if (r.max) { const s = Math.max(2, Math.round(W / 500)), q = r.ort; g.strokeStyle = '#7ab8ff'; g.lineWidth = s; g.strokeRect(q.x - s, q.y - s, q.w + 2 * s, q.h + 2 * s); }
      n.setAttribute('role', 'img'); n.setAttribute('aria-label', 'Unterschied zwischen Original und Ergebnis');
      box.replaceChildren(n);
      const kleiner = bild.b.width !== W || bild.b.height !== H;
      $('#ps2-text').textContent = r.max ? `Mittlere Abweichung ${de(r.mittel, 2)} von 255 Stufen, größte ${r.max}. PSNR ${de(r.psnr, 1)} dB.${kleiner ? ' Das Ergebnis ist kleiner und wurde dafür vergrößert.' : ''}` : 'Beide Bilder sind Punkt für Punkt gleich.';
      return;
    }
    const w = Math.min(960, W), h = Math.max(2, Math.round(H * w / W)), seiten = (paar ? [['Original', bild.a], ['Ergebnis', bild.b]] : [['', bild.a]]).filter(s => s[1]);
    const texte = [];
    box.replaceChildren(...seiten.map(([name, q]) => {
      const p = punkte(q, w, h), f = document.createElement('figure');
      let n;
      if (sicht === 'wellenform') n = zaehlerBild(Messen.wellenform(p, w, h), 512, 256, () => [170, 240, 190]);
      else if (sicht === 'vektorskop') n = vektor(Messen.vektorskop(p));
      else { const x = Messen.histogramm(p); n = histo(x); if (x.schwarz > 0.005 || x.weiss > 0.005) texte.push(`${name ? `${Sprache.t(name)}: ` : ''}${Sprache.t(`${de(x.schwarz * 100, 1)} % ganz schwarz, ${de(x.weiss * 100, 1)} % ganz weiß`)}`); }
      n.setAttribute('role', 'img');
      n.setAttribute('aria-label', `${Sprache.t(SICHT.find(s => s[0] === sicht)[1])} ${Sprache.t(name)}`);
      f.append(n);
      if (name) f.append(Object.assign(document.createElement('figcaption'), { textContent: name }));
      return f;
    }));
    $('#ps2-text').textContent = texte.join(' · ');
  }
  function histo(x) {
    const n = leinwand(768, 256), g = n.getContext('2d'), top = Math.max(1, ...[...x.y].slice(1, 255), ...[...x.r].slice(1, 255), ...[...x.g].slice(1, 255), ...[...x.b].slice(1, 255)), hoch = v => 256 - Math.min(1, v / top) * 250;
    g.fillStyle = '#000'; g.fillRect(0, 0, 768, 256);
    const weg = d => { g.beginPath(); g.moveTo(0, 256); d.forEach((v, i) => g.lineTo(i * 3 + 1.5, hoch(v))); };
    g.fillStyle = '#6d6d6d'; weg(x.y); g.lineTo(768, 256); g.fill();
    for (const [k, f] of [['r', '#ff6b64'], ['g', '#74d39a'], ['b', '#7ab8ff']]) { g.strokeStyle = f; g.lineWidth = 1.6; weg(x[k]); g.stroke(); }
    return n;
  }
  function vektor(o) {
    // every point in its own colour, plus a cross and the places of the primary colours
    const n = leinwand(512, 512), g = n.getContext('2d'), roh = zaehlerBild(o, 256, 256, i => { const cb = i % 256 - 128, cr = 127 - (i / 256 | 0), k = v => Math.max(40, Math.min(255, v)); return [k(150 + 1.5748 * cr), k(150 - 0.1873 * cb - 0.4681 * cr), k(150 + 1.8556 * cb)]; });
    g.imageSmoothingEnabled = false;
    g.drawImage(roh, 0, 0, 512, 512);
    g.strokeStyle = 'rgba(255,255,255,.25)';
    g.beginPath(); g.moveTo(256, 0); g.lineTo(256, 512); g.moveTo(0, 256); g.lineTo(512, 256); g.stroke();
    g.font = '600 13px "Segoe UI", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const [name, r, gr, b] of [['Rot', 191, 0, 0], ['Gelb', 191, 191, 0], ['Grün', 0, 191, 0], ['Cyan', 0, 191, 191], ['Blau', 0, 0, 191], ['Magenta', 191, 0, 191]]) {
      const [x, y] = Messen.farbort(r, gr, b);
      g.strokeStyle = g.fillStyle = `rgb(${Math.max(r, 90)},${Math.max(gr, 90)},${Math.max(b, 90)})`;
      g.strokeRect(x * 2 - 10, y * 2 - 10, 20, 20);
      g.fillText(Sprache.t(name, 'farbort'), x * 2, y * 2 + (y > 127 ? 22 : -20));
    }
    return n;
  }
  async function bildSichern() {
    const n = [...sBild.querySelectorAll('canvas')], p = await T.dialog.save({ defaultPath: `${Sprache.t('Prüfbild')}.png`, filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (!p || !n.length) return;
    const w = n.reduce((a, c) => a + c.width, 0) + (n.length - 1) * 12, alle = leinwand(w, n[0].height), g = alle.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, w, alle.height);
    n.reduce((x, c) => { g.drawImage(c, x, 0); return x + c.width + 12; }, 0);
    try { await invoke('save_image', { path: p, data: alle.toDataURL('image/png').split(',')[1] }); toast('Gespeichert.'); } catch (e) { toast(fehler(e), true); }
  }

  // ───────── Structure of a file ─────────
  const auf = { id: '', von: 0, d: null, g: null, nr: 0, stand: '', ueber: -1 }, FENSTER = 10;
  const ART = { I: ['Ganzes Bild', '--accent'], P: ['Bild aus dem vorigen', '--auf-p'], B: ['Bild aus vorigem und folgendem', '--auf-b'] };
  const sAuf = Bench.neuerTeil('aufbau', 'Aufbau der Datei', 'Wie ist die Datei aufgebaut?', leise => { if (!leise || auf.stand !== standAuf()) maleAuf(); });
  /** Single files: originals and their results. */
  const dateien = () => state.files.flatMap(f => [{ id: `a${f.id}`, text: f.info.name, pfad: f.path }, ...(canCompare(f) ? f.result.outputs.map((p, i) => ({ id: `b${f.id}-${i}`, text: `${Sprache.t('Ergebnis')}: ${basename(p)}`, pfad: p })) : [])]);
  const standAuf = () => dateien().map(x => x.id + x.pfad).join('|');
  function maleAuf() {
    const l = dateien();
    auf.stand = standAuf();
    if (!l.some(x => x.id === auf.id)) Object.assign(auf, { id: (l.find(x => x.id === `a${cur()?.id}`) || l[0])?.id || '', d: null, g: null, von: 0 });
    const x = l.find(x => x.id === auf.id), d = auf.d, g = auf.g;
    sAuf.innerHTML = `${Bench.kopf('aufbau', 'Ein Video speichert nur selten ein ganzes Bild. Dazwischen steht nur, was sich geändert hat. Hier siehst du jedes Bild mit seiner Art und Größe.')}
      ${x ? `<div class="ps-wahl"><div class="row"><span>Video</span>${auswahl('ps3-was', l, auf.id, 'Video')}</div></div>
      ${g ? `<div class="ps-zahlen">${[[de(g.bilder, 0), 'Bilder'], [de(g.keyframes, 0), 'Keyframes'], [g.keyframes > 1 ? `${de(g.dauer / g.keyframes, 1)} s` : '–', 'mittlerer Abstand der Keyframes'], [g.keyframes ? fmtBytes(g.key_bytes / g.keyframes) : '–', 'je Keyframe'], [g.bilder > g.keyframes ? fmtBytes((g.bild - g.key_bytes) / (g.bilder - g.keyframes)) : '–', 'je anderes Bild'], [g.bild ? `${de(g.key_bytes / g.bild * 100, 0)} %` : '–', 'der Bilddaten sind Keyframes']].map(([w, n]) => `<div><b>${w}</b><span>${n}</span></div>`).join('')}</div>` : ''}
      ${regler('ps3-t', Math.max(0.01, (g?.dauer || 0) - 1), auf.von, 'Anfang des Ausschnitts', 0.1)}
      <div class="ps-saeulen" id="ps3-flaeche" tabindex="0" role="img" aria-label="Größe jedes Bildes im Ausschnitt"><canvas></canvas><div class="ps-tip" hidden></div></div>
      <div class="ps-legende">${Object.entries(ART).map(([k, [n, f]]) => `<span><i style="background:var(${f})"></i><b>${k}</b> ${n}</span>`).join('')}<span><i class="strich"></i>Keyframe: Hier kann man hineinspringen und ohne Encoden schneiden</span></div>
      <div id="ps3-gruppen"></div>` : Bench.leer('Wähle zuerst ein Video aus. Es landet auch in der Liste unter „Verkleinern“.')}`;
    if (!x) return;
    if (!d) holeAuf(x); else { zeichneAuf(); maleGruppen(); }
    new ResizeObserver(() => requestAnimationFrame(zeichneAuf)).observe($('#ps3-flaeche'));
  }
  async function holeAuf(x) {
    const nr = ++auf.nr;
    try {
      const [d, g] = await Promise.all([modul('bench', 'aufbau', { pfad: x.pfad, von: auf.von, dauer: FENSTER }), auf.g || Bench.bitrate(x.pfad, 'aufbau')]);
      if (nr !== auf.nr) return;
      const erst = !auf.g;
      Object.assign(auf, { d, g });
      if (!Bench.offen('aufbau')) return;
      if (erst) maleAuf(); else { zeichneAuf(); maleGruppen(); }
    } catch (e) { if (nr === auf.nr && !/^Abgebrochen/.test(fehler(e)) && $('#ps3-gruppen')) $('#ps3-gruppen').innerHTML = `<p class="hint">${esc(fehler(e))}</p>`; }
  }
  function zeichneAuf() {
    const cv = $('#ps3-flaeche canvas'), l = auf.d?.bilder;
    if (!cv || !l) return;
    const k = devicePixelRatio || 1, W = cv.width = cv.clientWidth * k, H = cv.height = cv.clientHeight * k, g = cv.getContext('2d'), top = Math.max(...l.map(b => b[2]), 1), breit = W / l.length;
    l.forEach(([, art, bytes, key], i) => {
      const h = Math.max(k, Math.sqrt(bytes / top) * (H - 14 * k)); // square root: otherwise nothing shows next to the key frames
      if (key) { g.fillStyle = css('--line-2'); g.fillRect(i * breit, 0, Math.max(k, 1), H); }
      g.globalAlpha = auf.ueber < 0 || auf.ueber === i ? 1 : 0.55;
      g.fillStyle = css((ART[art] || ART.P)[1]);
      g.fillRect(i * breit, H - h, Math.max(k, breit - (breit > 3 * k ? k : 0)), h);
    });
    g.globalAlpha = 1;
  }
  function maleGruppen() {
    const l = Messen.gruppen(auf.d.bilder), box = $('#ps3-gruppen'), arten = [...new Set(auf.d.bilder.map(b => b[1]))].filter(a => ART[a]);
    if (!box) return;
    box.innerHTML = `<details class="more"${auf.mehr ? ' open' : ''}><summary>Bildgruppen in diesem Ausschnitt als Tabelle</summary><div><table class="ps-tab"><thead><tr><th scope="col">Beginnt bei</th><th scope="col">Bilder</th><th scope="col">Länge</th>${arten.map(a => `<th scope="col">${a}</th>`).join('')}<th scope="col">Größe</th></tr></thead>
      <tbody>${l.slice(0, 200).map((x, i) => `<tr><th scope="row">${x.ganz ? fmtTime(x.t) : `${fmtTime(x.t)} <small>(angeschnitten)</small>`}</th><td>${x.bilder}${i === l.length - 1 ? ' <small>(angeschnitten)</small>' : ''}</td><td>${de(x.bilder / (auf.d.fps || 1), 2)} s</td>${arten.map(a => `<td>${x.arten[a] || 0}</td>`).join('')}<td>${fmtBytes(x.bytes)}</td></tr>`).join('')}</tbody></table>
      ${arten.includes('B') || auf.d.codec !== 'av1' ? '' : '<p class="hint">Bei AV1 heißen alle zusammengesetzten Bilder P, auch wenn sie auf spätere Bilder zugreifen. Unsichtbare Hilfsbilder zählen zu dem Bild, mit dem sie gespeichert sind.</p>'}</div></details>`;
  }

  // ───────── Comparison video ─────────
  /** Draws a caption as a picture for the video, because not every ffmpeg can write text. null = none. */
  function schild(text) {
    if (!(text = text.trim())) return null;
    const hoch = 64, n = new OffscreenCanvas(1, 1), g = n.getContext('2d', { willReadFrequently: true });
    g.font = `600 ${hoch}px "Segoe UI", sans-serif`; // as in cmpSchild
    const w = Math.ceil(g.measureText(text).width + hoch * 1.2), h = Math.ceil(hoch * 1.9);
    n.width = w; n.height = h;
    cmpSchild(g, text, 0, 0, hoch, false);
    const p = g.getImageData(0, 0, w, h).data;
    let s = '';
    for (let i = 0; i < p.length; i += 0x8000) s += String.fromCharCode(...p.subarray(i, i + 0x8000));
    return { w, h, daten: btoa(s) };
  }
  const vid = { id: '', von: 0, ta: null, tb: null, aus: null, stand: '' };
  const sVid = Bench.neuerTeil('video', 'Vergleichsvideo', 'Wie zeige ich den Unterschied?', leise => { if (!leise || vid.stand !== standVid()) maleVid(); });
  const standVid = () => Bench.paare().map(x => x.id).join('|') + Bench.besetzt();
  function vorgabeText(d) { const o = d.sizeA && fmtBytes(d.sizeA), e = d.sizeB && fmtBytes(d.sizeB); return [`${Sprache.t('Original')}${o ? ` · ${Sprache.t(o)}` : ''}`, `${Sprache.t('Ergebnis')}${e ? ` · ${Sprache.t(e)}` : ''}`]; }
  function maleVid() {
    const l = Bench.paare();
    vid.stand = standVid();
    if (!l.some(x => x.id === vid.id)) Object.assign(vid, { id: l[0]?.id || '', von: 0, aus: null });
    const x = l.find(x => x.id === vid.id), voll = Bench.besetzt();
    sVid.innerHTML = `${Bench.kopf('video', 'Macht aus Original und Ergebnis ein Video zum Zeigen: mit wanderndem Schieber oder beide nebeneinander.')}
      ${x ? `<div class="ps-wahl"><div class="row"><span>Video</span>${auswahl('ps4-was', l, vid.id, 'Video')}</div>
        <div class="row"><span>Art</span>${segm('Art', 'art', [['schieber', 'Schieber wandert'], ['fest', 'Schieber fest'], ['neben', 'Nebeneinander'], ['unter', 'Untereinander']])}</div>
        <div class="row"><span>Beginnt bei</span><input type="text" class="time short" id="ps4-von" value="${fmtTime(vid.von, 1)}" aria-label="Beginnt bei"></div>
        <div class="row"><span>Länge</span><span class="unit"><input type="number" class="tiny" id="ps4-lang" min="1" max="600" step="1" value="${wahl.laenge}" aria-label="Länge in Sekunden"> s</span></div>
        <details class="more"${vid.mehr ? ' open' : ''}><summary>Mehr einstellen: Beschriftung, Format, Ton</summary><div>
        <div class="row"><span>Vergrößern<small>zeigt die Mitte des Bildes, Unterschiede werden deutlicher</small></span>${segm('Vergrößern', 'zoom', [['1', 'Nein'], ['2', '2×'], ['4', '4×']])}</div>
        <div class="row"><span>Beschriftung Original</span><input type="text" id="ps4-a" maxlength="80" value="${esc(vid.ta ?? vorgabeText(x.daten())[0])}" translate="no" aria-label="Beschriftung Original"></div>
        <div class="row"><span>Beschriftung Ergebnis</span><input type="text" id="ps4-b" maxlength="80" value="${esc(vid.tb ?? vorgabeText(x.daten())[1])}" translate="no" aria-label="Beschriftung Ergebnis"></div>
        <div class="row"><span>Format</span>${segm('Format', 'codec', [['h264', 'H.264, läuft überall'], ['hevc', 'HEVC'], ['av1', 'AV1']].filter(([c]) => codecDa(c)))}</div>
        <label class="row tap"><span>Ton des Originals</span><span class="switch"><input type="checkbox" id="ps4-ton"${wahl.ton ? ' checked' : ''}><i></i></span></label></div></details></div>
      <div class="ps-los"><button class="btn primary" id="ps4-los"${voll ? ' disabled' : ''}>Video erstellen</button><span class="hint">${voll ? 'Gerade läuft etwas anderes.' : 'Nur zum Zeigen: Zum Messen taugt das Video nicht.'}</span></div>
      ${vid.aus ? `<div class="ps-mehr"><b translate="no">${esc(basename(vid.aus.outputs[0]))}</b><span class="hint">${esc(vid.aus.note)}</span><button class="btn small" data-pfad="${esc(vid.aus.outputs[0])}" data-tu="open_file">Öffnen</button><button class="btn small" data-pfad="${esc(vid.aus.outputs[0])}" data-tu="reveal">Im Ordner zeigen</button></div>` : ''}`
        : Bench.leer('Dafür brauchst du ein fertig verkleinertes Video oder ein paar Proben aus der Qualitätsreihe.', 'reihe')}`;
  }
  async function vidStarten() {
    const x = Bench.paare().find(x => x.id === vid.id);
    if (!x || Bench.besetzt()) return;
    const d = x.daten(), art = wahl.art;
    try {
      if ((d.speed || 1) !== 1) throw new Error('Bei geändertem Tempo laufen beide Videos verschieden schnell, das geht hier nicht.');
      const ende = await invoke('video_end', { path: d.b }), fpsB = echteRate((await invoke('probe', { path: d.b })).fps, d.fpsA), von = Math.round(clamp(vid.von, 0, Math.max(0, ende - 0.5)) * fpsB) / fpsB;
      let dauer = Math.min(+wahl.laenge || 8, ende - von);
      // Beyond a cut the original goes on somewhere else: only up to there
      const passt = l => Math.abs(d.map(von + l) - d.map(von) - l) < 0.05;
      if (!passt(dauer - 0.05)) { let a = 0, b = dauer; for (let i = 0; i < 24; i++) { const m = (a + b) / 2; passt(m) ? a = m : b = m; } dauer = a - 0.05; if (dauer < 0.5) throw new Error('Hier liegt gleich ein Schnitt. Bitte eine andere Stelle wählen.'); toast(`Wegen eines Schnitts wird das Video nur ${de(dauer, 1)} Sekunden lang.`); }
      const ziel = await T.dialog.save({ defaultPath: `${dirname(x.id[0] === 'r' ? d.a : d.b)}\\${stem(d.a)}_${Sprache.t('Vergleich')}.mp4`, filters: [{ name: 'Video', extensions: ['mp4'] }] });
      if (!ziel) return;
      const mitte = Math.round((von + dauer / 2) * fpsB) / fpsB, ta = await passendeZeit(d, mitte, Math.max(0, d.map(mitte)), fpsB) - (mitte - von);
      const p = { was: 'vergleichsvideo', a: d.a, b: d.b, ta: Math.max(0, ta), tb: von, dauer, lage: isNoGeo(d.geo) ? null : d.geo, art, zoom: +wahl.zoom, schild_a: schild($('#ps4-a').value), schild_b: schild($('#ps4-b').value), codec: wahl.codec, ton: wahl.ton, tag: S.app.tag };
      const lauf = starteExtra({ art: 'bench', titel: `Vergleichsvideo: ${d.title}`, ausgabe: ziel, plan: p });
      maleVid();
      const r = await lauf;
      if (r) { vid.aus = r; toast('Vergleichsvideo gespeichert.'); }
    } catch (e) { toast(fehler(e), true); log('Prüfstand', fehler(e)); }
    if (Bench.offen('video')) maleVid();
  }

  // ───────── Controls ─────────
  bereich.addEventListener('click', ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.dataset.w) { wahl[b.dataset.w] = b.dataset.v; merke(); (sBild.contains(b) ? maleBild : maleVid)(); }
    else if (b.id === 'ps2-sichern') bildSichern();
    else if (b.id === 'ps4-los') vidStarten();
    else if (b.dataset.tu) invoke(b.dataset.tu, { path: b.dataset.pfad }).catch(e => toast(fehler(e), true));
  });
  bereich.addEventListener('toggle', ev => { const s = ev.target.closest('[data-ps]'); if (s === sVid) vid.mehr = ev.target.open; else if (s === sAuf) auf.mehr = ev.target.open; }, true); // stays open when it is drawn again
  let uhr = 0;
  bereich.addEventListener('input', ev => {
    const n = ev.target, spaet = f => { clearTimeout(uhr); uhr = setTimeout(f, 160); };
    if (n.type === 'range' && /^ps[23]-t$/.test(n.id)) { n.style.setProperty('--at', `${n.value / n.max * 100}%`); $(`#${n.id}-aus`).textContent = fmtTime(+n.value, 2); if (n.id === 'ps2-t') { bild.t = +n.value; spaet(holeBild); } else { auf.von = +n.value; spaet(() => { const x = dateien().find(x => x.id === auf.id); if (x) holeAuf(x); }); } }
    else if (n.id === 'ps4-von') { const t = parseTime(n.value); if (t >= 0) vid.von = t; }
    else if (n.id === 'ps4-lang') { if (+n.value >= 1) { wahl.laenge = clamp(+n.value, 1, 600); merke(); } }
    else if (n.id === 'ps4-a') vid.ta = n.value;
    else if (n.id === 'ps4-b') vid.tb = n.value;
  });
  bereich.addEventListener('change', ev => {
    const n = ev.target;
    if (n.id === 'ps2-was') { Object.assign(bild, { id: n.value, a: null, b: null }); maleBild(); }
    else if (n.id === 'ps3-was') { Object.assign(auf, { id: n.value, d: null, g: null, von: 0 }); maleAuf(); }
    else if (n.id === 'ps4-was') { Object.assign(vid, { id: n.value, ta: null, tb: null, aus: null, von: 0 }); maleVid(); }
    else if (n.id === 'ps4-ton') { wahl.ton = n.checked; merke(); }
  });
  // Bars: show what is under the mouse or the arrow keys; a click opens the picture
  function aufTip(i) {
    const f = $('#ps3-flaeche'), l = auf.d?.bilder, tip = f?.querySelector('.ps-tip');
    if (!tip) return;
    auf.ueber = l && i >= 0 && i < l.length ? i : -1;
    tip.hidden = auf.ueber < 0;
    zeichneAuf();
    if (auf.ueber < 0) return;
    const [t, art, bytes, key] = l[i], im = l.reduce((a, b) => a + b[2], 0) / l.length;
    tip.innerHTML = `<div>${fmtTime(t, 3)}<b>${esc(art || '?')}${key ? ' · Keyframe' : ''}</b></div><div>Größe<b>${fmtBytes(bytes)}</b></div><p>${de(bytes / im, 1)}-mal so groß wie der Durchschnitt</p>`;
    const x = (i + 0.5) / l.length * f.clientWidth;
    tip.style.left = `${clamp(x - tip.offsetWidth / 2, 0, f.clientWidth - tip.offsetWidth)}px`;
  }
  const saeule = ev => { const f = ev.target.closest?.('#ps3-flaeche'); if (!f || !auf.d) return -1; const r = f.getBoundingClientRect(); return Math.floor((ev.clientX - r.left) / r.width * auf.d.bilder.length); };
  sAuf.addEventListener('pointermove', ev => { const i = saeule(ev); if (i !== auf.ueber) aufTip(i); });
  sAuf.addEventListener('pointerleave', () => aufTip(-1));
  const zeigeBildVon = i => { const x = dateien().find(x => x.id === auf.id), b = auf.d?.bilder[i], f = state.files.find(f => `a${f.id}` === auf.id || auf.id.startsWith(`b${f.id}-`)); if (!b || !f || !x) return; Object.assign(bild, { id: auf.id[0] === 'a' ? `q${f.id}` : `f${f.id}`, a: null, b: null, von: '', wunsch: b[0] }); Bench.geheZu('bild'); };
  sAuf.addEventListener('click', ev => { const i = saeule(ev); if (i >= 0) zeigeBildVon(i); });
  sAuf.addEventListener('keydown', ev => {
    if (ev.target.id !== 'ps3-flaeche' || !auf.d) return;
    const s = { ArrowLeft: -1, ArrowRight: 1 }[ev.key];
    if (s) { ev.preventDefault(); aufTip(clamp((auf.ueber < 0 ? (s > 0 ? -1 : auf.d.bilder.length) : auf.ueber) + s, 0, auf.d.bilder.length - 1)); }
    else if (ev.key === 'Enter' && auf.ueber >= 0) { ev.preventDefault(); zeigeBildVon(auf.ueber); }
  });

  Palette.quelle(() => [
    { gruppe: 'Prüfstand', text: 'Bild untersuchen: Unterschied und Farben', auch: 'Wellenform Histogramm Vektorskop Differenz Scope PSNR', fn: () => Bench.geheZu('bild') },
    { gruppe: 'Prüfstand', text: 'Aufbau der Datei: Bildarten und Größen', auch: 'GOP Keyframe I P B Frame Bildgruppe', fn: () => Bench.geheZu('aufbau') },
    { gruppe: 'Prüfstand', text: 'Vergleichsvideo: Original und Ergebnis', auch: 'vorher nachher Schieber nebeneinander before after', fn: () => Bench.geheZu('video') }]);
})();
