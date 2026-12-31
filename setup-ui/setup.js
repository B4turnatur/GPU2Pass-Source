// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// The window of the installer. Talks to src/setup.rs (info, install, uninstall, launch, quit).
const T = window.__TAURI__;
const invoke = T ? T.core.invoke : async (cmd) => mock(cmd); // in a browser without Tauri: preview with sample data
const $ = id => document.getElementById(id);
let info = null;
let busy = false;

function show(page) {
  for (const p of document.querySelectorAll('.page')) p.hidden = p.id !== page;
}

// Bars on the left: they sink one after the other and turn green. While installing they show how far it is
const bars = [];
const high = () => 34 + Math.random() * 66, low = () => 12 + Math.random() * 26;
let timer = 0;
function set(b, good) {
  if (b.classList.contains('good') === good && b.style.length) return;
  b.classList.toggle('good', good);
  b.style.setProperty('--h', (good ? low() : high()) + '%');
}
function startBars() {
  clearInterval(timer);
  if (!bars.length) for (let i = 0; i < 14; i++) bars.push($('bars').appendChild(document.createElement('i')));
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return bars.forEach((b, i) => set(b, i < 7));
  bars.forEach(b => set(b, false));
  let k = 0;
  timer = setInterval(() => { const b = bars[k % bars.length]; set(b, !b.classList.contains('good')); k += 5; }, 650); // jumps along the row, livelier than from left to right
}
function barsUpTo(share) {
  clearInterval(timer);
  bars.forEach((b, i) => set(b, share * bars.length > i + 0.5));
}

function setProgress(p) {
  const n = Math.round(p.pct);
  $('fill').style.width = p.pct.toFixed(1) + '%';
  $('meter').setAttribute('aria-valuenow', n);
  $('pct').textContent = n + tx(' %', '%');
  if (!info.uninstall) barsUpTo(p.pct / 100);
  if (p.file) $('r-file').textContent = p.file;
}

async function start() {
  startBars();
  info = await invoke('info');
  $('ver').textContent = info.version;
  if (T) T.event.listen('progress', e => setProgress(e.payload));

  if (info.uninstall) {
    $('u-dir').textContent = info.dir;
    show('p-uninst');
    return;
  }
  $('dir').value = info.dir;
  $('space').textContent = tx(`Braucht rund ${info.mb} MB Platz`, `Needs about ${info.mb} MB`);
  const chips = [];
  if (info.gpu) chips.push(['', info.gpu]);
  else if (info.nvidia_driver) chips.push(['', tx('NVIDIA-Treiber gefunden', 'NVIDIA driver found')]);
  else chips.push(['warn', tx('Keine NVIDIA-Grafikkarte gefunden. GPU2Pass braucht eine', 'No NVIDIA graphics card found. GPU2Pass needs one')]);
  if (info.installed_version) {
    const same = info.installed_version === info.version;
    chips.push(['', same ? tx(`Version ${info.version} ist schon installiert`, `Version ${info.version} is already installed`) : tx(`Update von ${info.installed_version}`, `Update from ${info.installed_version}`)]);
    $('w-title').textContent = same ? tx('GPU2Pass neu installieren', 'Reinstall GPU2Pass') : tx(`Auf ${info.version} aktualisieren`, `Update to ${info.version}`);
    $('go').textContent = same ? tx('Neu installieren', 'Reinstall') : tx('Aktualisieren', 'Update');
  }
  for (const [c, t] of chips) {
    const s = document.createElement('span');
    s.className = 'chk ' + c;
    s.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${c ? 'M12 5v8M12 18.5v.01' : 'M5.5 12.6l4.2 4.2 8.8-9.4'}"/></svg><span></span>`;
    s.lastChild.textContent = t;
    $('sys').appendChild(s);
  }
  show('p-welcome');
  $('go').focus();
}

$('pick').onclick = async () => {
  if (!T) return;
  const d = await T.dialog.open({ directory: true, defaultPath: $('dir').value });
  if (d) $('dir').value = /gpu2pass-source$/i.test(d) ? d : d.replace(/[\\/]+$/, '') + '\\GPU2Pass-Source';
};

$('go').onclick = async () => {
  if (busy) return;
  busy = true;
  $('w-err').hidden = true;
  const dir = $('dir').value;
  $('r-title').textContent = info.installed_version ? tx('Wird aktualisiert …', 'Updating…') : tx('Wird installiert …', 'Installing…');
  setProgress({ pct: 0, file: tx('Wird vorbereitet', 'Preparing') });
  show('p-run');
  try {
    await invoke('install', { dir, desktop: $('o-desk').checked, startmenu: $('o-start').checked });
    setTimeout(() => { show('p-done'); $('launch').focus(); }, 350);
  } catch (e) {
    startBars();
    $('w-err').textContent = String(e);
    $('w-err').hidden = false;
    show('p-welcome');
  }
  busy = false;
};

$('launch').onclick = () => invoke('launch', { dir: $('dir').value }).catch(e => alert(e));

$('u-go').onclick = async () => {
  if (busy) return;
  busy = true;
  $('u-err').hidden = true;
  $('r-title').textContent = tx('Wird entfernt …', 'Removing…');
  setProgress({ pct: 0, file: '' });
  show('p-run');
  try {
    await invoke('uninstall');
    $('d-title').textContent = tx('Entfernt', 'Removed');
    $('d-lead').textContent = tx('GPU2Pass wurde deinstalliert. Bis zum nächsten Mal!', 'GPU2Pass has been uninstalled. See you next time!');
    $('launch').hidden = true;
    show('p-done');
  } catch (e) {
    $('u-err').textContent = String(e);
    $('u-err').hidden = false;
    show('p-uninst');
  }
  busy = false;
};

const quit = () => { if (!busy) invoke('quit'); };
$('x').onclick = quit;
$('close2').onclick = quit;
$('u-no').onclick = quit;
$('min').onclick = () => T && T.window.getCurrentWindow().minimize();
document.addEventListener('keydown', e => { if (e.key === 'Escape') quit(); });
document.addEventListener('contextmenu', e => { if (e.target.tagName !== 'INPUT') e.preventDefault(); });

// Sample data for a preview in the browser (?u = uninstall, ?old = older version there, ?none = no NVIDIA card, ?error = fails)
function mock(cmd) {
  const q = w => new RegExp(`[?&]${w}\\b`).test(location.search);
  if (cmd === 'info') return { version: '1.0.1', mb: 110, uninstall: q('u'), dir: 'C:\\Users\\Name\\AppData\\Local\\Programs\\GPU2Pass-Source', installed_version: q('old') ? '1.0.0' : null, gpu: q('none') ? null : 'NVIDIA GeForce RTX 5070 Ti', nvidia_driver: !q('none') };
  if (cmd !== 'install' && cmd !== 'uninstall') return Promise.resolve();
  return new Promise((ok, bad) => { let p = 0; const t = setInterval(() => { p += 4; setProgress({ pct: Math.min(p, 100), file: p < 40 ? 'ffmpeg.exe' : 'ffprobe.exe' }); if (q('error') && p > 50) { clearInterval(t); bad('GPU2Pass.exe: error 32'); } if (p >= 100) { clearInterval(t); ok(); } }, 60); });
}

start();
