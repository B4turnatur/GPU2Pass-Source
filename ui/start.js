// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – start of the app: loaded as the last script, when all other parts are there.
'use strict';
async function initTools() {
  try {
    state.tools = await invoke('init_tools', { dir: S.ffmpeg_dir.trim() || null });
    const t = state.tools, can = e => t.encoders.includes(e);
    const nv = [can('av1_nvenc') && 'AV1', can('hevc_nvenc') && 'HEVC', can('h264_nvenc') && 'H.264'].filter(Boolean);
    // All fine = a calm dot, details when hovering. It only gets loud when something is missing.
    $('#chips').innerHTML =
      (nv.length ? `<span class="chip" title="${esc(`Grafikkarte: ${nv.join(', ')}\nQualitätsmessung: ${t.vmaf_cuda ? 'Grafikkarte' : t.vmaf ? 'Prozessor' : 'fehlt'}\nffmpeg ${t.version}\n${t.ffmpeg}`)}">Grafikkarte bereit</span>` : `<span class="chip bad" title="${esc(t.card_problem === 'driver' ? 'Bitte einen aktuellen NVIDIA-Treiber installieren und GPU2Pass neu starten.' : t.card_problem ? 'Zum Encoden braucht GPU2Pass eine NVIDIA-Grafikkarte. Schneiden ohne Encoden geht auch so.' : t.ffmpeg)}">${t.card_problem === 'driver' ? 'NVIDIA-Treiber zu alt' : t.card_problem ? 'keine passende Grafikkarte' : 'kein NVENC-Encoder'}</span>`) +
      (t.vmaf_cuda ? ''
        : t.vmaf ? `<span class="chip warn" title="Dieses ffmpeg hat kein libvmaf_cuda">Qualitätsmessung auf dem Prozessor</span>`
        : `<span class="chip bad" title="libvmaf fehlt – Smart 2-Pass geht damit nicht">keine Qualitätsmessung</span>`);
    state.toolsBad = '';
    fixup(S);
  } catch (e) {
    state.tools = null;
    state.toolsBad = firstLine(e);
    $('#chips').innerHTML = `<span class="chip bad" title="${esc(String(e))}">ffmpeg fehlt</span>`;
    toast(e, true);
  }
  render();
  if (state.tools) await restore();
}
/** Load the saved list, only once ffmpeg is there. Without it no file could be read, and the list would be saved empty afterwards. */
async function restore() {
  if (state.loaded || restore.busy) return;
  restore.busy = true;
  const saved = S.app.restore ? load(KEY_QUEUE) : null;
  if (Array.isArray(saved) && saved.length) {
    const list = saved.filter(x => typeof x?.path === 'string');
    await addPaths(list.map(x => x.path), list);
    const here = new Set(state.files.map(f => pathKey(f.path)));
    state.lost = list.filter(x => !here.has(pathKey(x.path)));
    if (state.lost.length) toast(`${state.lost.length} ${state.lost.length === 1 ? 'Datei' : 'Dateien'} vom letzten Mal nicht gefunden (Laufwerk nicht da?). Beim nächsten Start wird wieder gesucht.`, false,
      { label: 'Vergessen', fn: () => { state.lost = []; saveQueue(); } });
  }
  state.loaded = true;
  paintStart();
  saveQueue();
  watchSync();
  Originals.sync();
  Notifications.syncClose();
  await Recovery.check();
  Originals.remind();
  if (!state.tools.features) return; // without features it does not know the commands
  invoke('startup_paths').then(paths => { if (!paths?.length) return; addPaths(paths); }).catch(() => {});
}
T.app?.getVersion?.().then(v => { $('#ver').textContent = v; }).catch(() => {});
invoke('set_low_priority', { on: S.app.low_prio });
applyTheme();
showArea('video');
render();
initTools();
