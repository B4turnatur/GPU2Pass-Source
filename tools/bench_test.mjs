// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// Checks the calculations of the test bench (levels, estimate, verdict of the blind test, bitrate, text for GitHub):  node tools/bench_test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
const source = fs.readFileSync(new URL('../ui/bench.js', import.meta.url), 'utf8').replace(/\r/g, '');
const from = source.indexOf('  const Calc = {'), to = source.indexOf('\n  };\n', from) + 5;
const R = new Function('CODEC', 'clamp', `${source.slice(from, to)}\nreturn Calc;`)({ av1: 'AV1', hevc: 'HEVC', h264: 'H.264' }, (v, a, b) => Math.min(b, Math.max(a, v)));

// Levels: a comma separates or is a decimal one, depending on the method
const VMAF = [80, 99, 0.5], CVVDP = [8, 9.95, 0.01], SSIMU2 = [30, 95, 1];
assert.deepEqual(R.values('90, 93, 95, 97', VMAF), [90, 93, 95, 97]);
assert.deepEqual(R.values('97 90;93,5', VMAF), [90, 93.5, 97]);
assert.deepEqual(R.values('90,93,95', VMAF), [90, 93, 95]);
assert.deepEqual(R.values('abc, 20, 100, 93, 93', VMAF), [93]);
assert.deepEqual(R.values('9,4  9,55  9,65  9,7', CVVDP), [9.4, 9.55, 9.65, 9.7]);
assert.deepEqual(R.values('9.7, 9.55,9.4', CVVDP), [9.4, 9.55, 9.7]);
assert.deepEqual(R.values('9,4,9,55; 95 7 9,999', CVVDP), [9.4, 9.55]);
assert.deepEqual(R.values('50 60,5 70', SSIMU2), [50, 61, 70]);
assert.deepEqual(R.values('', CVVDP), []);

// The picture shrinks at the same ratio as in the sample, the audio stays
assert.equal(R.size({ bild: 1000, ton: 50, vorher: 10, nachher: 4 }), 450);
assert.equal(R.size({ bild: 1000, ton: 50, vorher: 0, nachher: 4 }), null);

let s = R.spots([{ start: 0, end: 60 }], 6, 60);
assert.equal(s.length, 3);
assert.deepEqual(s.map(x => Math.round((x.start + x.end) / 2)), [10, 30, 50]);
s = R.spots([{ start: 0, end: 10 }, { start: 50, end: 60 }], 6, 30); // only from what stays
assert.ok(s.every(x => x.end <= 10 || x.start >= 50) && s.every((x, i) => !i || x.start >= s[i - 1].end), JSON.stringify(s));
assert.deepEqual(R.spots([{ start: 2, end: 8 }], 6, 30), [{ start: 2, end: 8 }], 'short video: all of it');

assert.equal(R.chance(10, 10), 1 / 1024);
assert.equal(R.chance(0, 7), 1);
assert.equal(R.chance(5, 5), 1 / 32);
assert.equal(R.verdict(5, 5).art, 'zufall', 'five rounds are never enough');
assert.equal(R.verdict(5, 5).noetig, null);
assert.equal(R.verdict(9, 10).art, 'sicht');
assert.equal(R.verdict(8, 10).art, 'zufall');
assert.equal(R.verdict(8, 10).noetig, 9);
assert.equal(R.verdict(1, 10).art, 'andersrum');
assert.equal(R.verdict(15, 20).art, 'sicht');
assert.equal(R.verdict(14, 20).art, 'zufall');
// Somebody who only guesses may be told "you saw it" in at most 5% of cases
for (const n of [5, 10, 20]) { let p = 0; for (let k = 0; k <= n; k++) if (R.verdict(k, n).art !== 'zufall') p += R.chance(k, n) - (k < n ? R.chance(k + 1, n) : 0); assert.ok(p <= 0.05, `${n}: ${p}`); }

// Part for the blind test in motion: never across a cut
const sprung = t => t < 2 ? 10 + t : 48 + t;
let st = R.inOnePiece(sprung, 1.5, 3, 6, 50);
assert.ok(st.von === 0 && Math.abs(st.dauer - 1.98) < 0.03, JSON.stringify(st));
st = R.inOnePiece(sprung, 5.5, 3, 6, 50);
assert.ok(Math.abs(st.von - 3) < 0.05 && Math.abs(st.dauer - 3) < 0.03, JSON.stringify(st));

const z = R.times(100, 10);
assert.ok(z.length === 10 && z.every(t => t >= 0 && t < 100) && new Set(z.map(t => Math.floor(t / 10))).size === 10);

// Bitrate: 1000 bytes in every quarter of a second are 32 kbit/s, the empty second half counts as such
const d = { dauer: 4, schritt: 0.25, teile: [...Array(8).fill(1000), ...Array(8).fill(0)] };
assert.equal(R.rateAt(d, 1, 1), 32000);
assert.equal(R.rateAt(d, 2, 1), 16000);
assert.equal(R.rateAt(d, 0, 1), 32000, 'only what is there at the edge');
assert.equal(R.rateAt(d, 3.5, 1), 0);
assert.equal(R.rateAt(d, 9, 1), null);
assert.equal(R.rateAt(d, 2, 4) * 4 / 8, 8000, 'all bytes');

const lauf = { karte: { name: 'NVIDIA GeForce RTX 3060', treiber: '610.10', speicher_gb: 12, version: '1.0.0' }, zeilen: [{ codec: 'av1', hoehe: 1080, fehlt: true },
  { codec: 'hevc', hoehe: 1080, mal: 5.04, sekunden: 2.78, turbo: true, karte: { speicher: 4 * 2 ** 30, last: 40.2, encoder: null } }, { codec: 'h264', hoehe: 1440, fehler: 'boom' }] };
const t = R.cardText(lauf);
for (const x of ['RTX 3060, 12 GB', 'Driver version: 610.10', 'GPU2Pass Open version: 1.0.0', 'CVVDP 9.55', 'Which formats worked? HEVC\n', 'Did Turbo run? Yes', 'AV1 1080p60: not supported by this card', 'HEVC 1080p60: 5.0x real time, 2.8 s, video memory in use up to 4.0 GB, GPU 40% on average\n', 'H.264 1440p60: failed (boom)']) assert.ok(t.includes(x), `${x}\n${t}`);
// Examine a picture and structure of a file (bench.view.js)
const neu = fs.readFileSync(new URL('../ui/bench.view.js', import.meta.url), 'utf8').replace(/\r/g, ''), a0 = neu.indexOf('  const Measure = {'), M = new Function(`${neu.slice(a0, neu.indexOf('\n  };\n', a0) + 5)}\nreturn Measure;`)();
const flaeche = (w, h, f) => { const p = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) p.set([...f(i % w, i / w | 0), 255], i * 4); return p; };
const grau = flaeche(64, 64, () => [100, 100, 100]), punkt = flaeche(64, 64, (x, y) => x >= 32 && y < 32 ? [110, 100, 100] : [100, 100, 100]);
let u = M.unterschied(grau, grau, 64, 64);
assert.ok(u.max === 0 && u.mittel === 0 && u.psnr === Infinity && u.px[0] === 0);
u = M.unterschied(grau, punkt, 64, 64, 8);
assert.deepEqual([u.max, u.mittel, u.ort.x, u.ort.y, u.ort.w, u.ort.mittel], [10, 2.5, 32, 0, 32, 10]);
assert.ok(Math.abs(u.psnr - 10 * Math.log10(255 ** 2 / (100 / 12))) < 1e-9, `${u.psnr}`);
assert.ok(M.unterschied(grau, punkt, 64, 64, 16).px[32 * 4] > u.px[32 * 4], 'gain only changes the display');
const h = M.histogramm(flaeche(10, 10, x => x < 5 ? [0, 0, 0] : [255, 255, 255]));
assert.deepEqual([h.schwarz, h.weiss, h.r[255]], [0.5, 0.5, 50]);
const wf = M.wellenform(flaeche(8, 4, x => x < 4 ? [255, 255, 255] : [0, 0, 0]), 8, 4, 2);
assert.deepEqual([wf[0], wf[255 * 2 + 1], wf.reduce((s, x) => s + x)], [16, 16, 32], 'white on the left at the top, black on the right at the bottom');
assert.deepEqual(M.farbort(128, 128, 128), [128, 127]);
const [rx, ry] = M.farbort(191, 0, 0), [bx] = M.farbort(0, 0, 191);
assert.ok(rx < 128 && ry < 50 && bx > 215, 'red at the top, blue on the right');
const gr = M.groups([[0, 'P', 5, false], [1, 'I', 90, true], [2, 'B', 2, false], [3, 'P', 8, false], [4, 'I', 80, true]]);
assert.deepEqual(gr.map(x => [x.ganz, x.bilder, x.bytes]), [[false, 1, 5], [true, 3, 100], [true, 1, 80]]);
assert.deepEqual(gr[1].arten, { I: 1, B: 1, P: 1 });
console.log('all good');
