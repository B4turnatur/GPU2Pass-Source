// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – "Check folder" in the area "Watch": which videos has GPU2Pass already made smaller, which not yet?
// Recognised by the entry in the details of the file (credit.rs), then by the history, then by the suffix in the name. Reading happens in src/liste.rs.
'use strict';
const FolderCheck = (() => {
  const BATCH = 24, ERRORS = { weg: 'nicht mehr da', wolke: 'liegt nur online', unlesbar: 'nicht lesbar' };
  /**
   * Split files into groups. `l` = [{ p, g: size, i: details, fehler (error), o: folder }], `more` = files from the target folder, only for comparing, `have` = results from the history that still exist.
   * fertig (done): encoded by GPU2Pass · original: there is a finished version of it · offen (open): not yet · fehler (error): not readable
   */
  function classify(l, more = [], have = new Set()) {
    const suffix = [...new Set([OutputName.tagOf(S.out.suffix), '.g2p'])].filter(Boolean), withoutSuffix = p => { const n = stem(p).toLowerCase(), z = suffix.find(x => n.endsWith(x) && n.length > x.length); return z ? n.slice(0, -z.length) : ''; };
    const fromSource = new Map(), results = new Map(), names = new Map(); // original → entry, result → entry, name without suffix → file
    for (const h of hist) {
      if (!h.p || !h.o || h.x || !['smart', 'simple'].includes(h.m)) continue;
      if (!fromSource.has(pathKey(h.p))) fromSource.set(pathKey(h.p), h);
      if (!results.has(pathKey(h.o))) results.set(pathKey(h.o), h);
    }
    // Same path and same size as in the history: not replaced by something else since
    const fromHistory = x => { const h = results.get(pathKey(x.p)); return h && h.b === x.g ? h : null; }, own = x => !x.fehler && !!(x.i.by_gpu2pass || fromHistory(x) || withoutSuffix(x.p));
    const sameLength = (x, y) => Math.abs(y.i.duration - x.i.duration) <= Math.max(.2, x.i.duration * .002);
    for (const x of [...l, ...more]) if (!x.fehler && withoutSuffix(x.p)) names.set(`${pathKey(dirname(x.p))}|${withoutSuffix(x.p)}`, x);
    const version = x => {
      const h = fromSource.get(pathKey(x.p));
      if (h && h.i === x.g && pathKey(h.o) !== pathKey(x.p) && have.has(pathKey(h.o))) return h.o;
      const y = names.get(`${pathKey(dirname(x.p))}|${stem(x.p).toLowerCase()}`); // lies next to it, has the same name, the same length and is smaller
      return y && y.g < x.g && sameLength(x, y) ? y.p : '';
    };
    const out = { fertig: [], original: [], offen: [], fehler: [] }, sizeOf = new Map([...l, ...more].map(x => [pathKey(x.p), x.g]));
    for (const x of l) {
      if (x.fehler) out.fehler.push({ ...x, text: ERRORS[x.fehler] || x.fehler });
      else if (own(x)) out.fertig.push({ ...x, vorher: fromHistory(x)?.i || 0, text: x.i.by_gpu2pass ? 'Von GPU2Pass encodiert' : fromHistory(x) ? 'Laut Verlauf von GPU2Pass encodiert' : 'Laut Namen von GPU2Pass encodiert' });
      else {
        const f = version(x);
        if (f) out.original.push({ ...x, text: 'Fertige Fassung', name: basename(f), pfad: f, neu: sizeOf.get(pathKey(f)) || fromSource.get(pathKey(x.p))?.b || 0 });
        else { const text = Watch.matches(x.o, basename(x.p), { size: x.g, duration: x.i.duration }); out.offen.push({ ...x, text, aus: !!text }); }
      }
    }
    out.spart = out.fertig.reduce((n, x) => n + Math.max(0, x.vorher - x.g), 0);
    return out;
  }

  // ───────── Window ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-pruefung' });
  d.setAttribute('aria-labelledby', 'pr-titel');
  document.body.append(d);
  let run = 0;
  d.addEventListener('close', () => { run++; });
  const sum = l => fmtBytes(l.reduce((n, x) => n + x.g, 0)), videos = n => `${fmtNum(n, 0)} ${n === 1 ? 'Video' : 'Videos'}`;
  const head = l => `<div class="dlg-head"><h2 id="pr-titel">Ordner prüfen${l.length === 1 ? ` · <span translate="no">${esc(Watch.nameOf(l[0].pfad))}</span>` : ''}</h2><button class="btn small" data-zu>Schließen</button></div>`;
  const fromFolder = async (path, below) => (await invoke('expand_paths', { paths: [path], recursive: below })).map(x => x.path ?? x);
  /** Read all videos of these folders. Calls `onProgress(read, all, videos)` in between; if that returns false it stops → null. */
  async function read(folder, onProgress = () => true) {
    const l = [], more = [], already = new Set(), gone = [];
    const add = (out, paths, o) => { for (const p of paths) if (!already.has(pathKey(p))) { already.add(pathKey(p)); out.push({ p, o }); } };
    for (const o of folder) {
      const paths = await fromFolder(o.pfad, o.unter);
      if (!paths.length && !(await callModule('mediathek', 'nur_ordner', { pfade: [o.pfad] })).length) gone.push(o);
      add(l, paths.filter(p => (Watch.ownerFor(p)?.pfad || o.pfad) === o.pfad && !Watch.setAside(o, p) && !Watch.inExcluded(o, p)), o);
    }
    for (const o of folder) if (o.ziel) add(more, await fromFolder(o.ziel, true), o);
    const all = [...l, ...more];
    for (let i = 0; i < all.length; i += BATCH) {
      if (onProgress(i, all.length, l) === false) return null;
      const part = all.slice(i, i + BATCH), r = await callModule('liste', 'lesen', { pfade: part.map(x => x.p) });
      part.forEach((x, k) => Object.assign(x, { g: r[k].groesse || 0, zeit: r[k].zeit || 0, i: r[k].info, fehler: r[k].fehler }));
    }
    // Results that lie somewhere else according to the history: do they still exist?
    const mineNow = new Set(l.map(x => pathKey(x.p))), have = new Set(all.filter(x => !x.fehler).map(x => pathKey(x.p)));
    for (const h of hist) if (h.o && h.p && mineNow.has(pathKey(h.p)) && !have.has(pathKey(h.o)) && await invoke('file_exists', { path: h.o })) have.add(pathKey(h.o));
    return onProgress(all.length, all.length, l) === false ? null : { r: classify(l, more, have), weg: gone };
  }
  /** Check one or several watched folders. */
  async function open(folder) {
    if ($('dialog[open]')) return;
    if (!state.tools?.ffmpeg) return toast('ffmpeg wird noch gesucht.');
    const mine = ++run, current = () => mine === run && d.open;
    d.innerHTML = `${head(folder)}<div class="pr-lauf"><p role="status">Die Ordner werden gelesen …</p><div class="bar-prog open"><i></i></div></div>`;
    d.showModal();
    try {
      const x = await read(folder, (i, n) => {
        if (!current()) return false;
        d.querySelector('[role=status]').textContent = `${fmtNum(i, 0)} von ${fmtNum(n, 0)} Videos gelesen …`;
        d.querySelector('.bar-prog').classList.remove('open');
        d.querySelector('.bar-prog i').style.width = `${i / Math.max(1, n) * 100}%`;
      });
      if (x && current()) show(folder, x.r, x.weg);
    } catch (e) { if (current()) { d.close(); toast(e, true); } }
  }
  /** Originals with a finished version, as pairs for replacing (replace.js). */
  const pairs = l => l.filter(x => x.pfad).map(x => ({ orig: x.p, neu: x.pfad }));
  const GROUPS = [['offen', 'Noch nicht'], ['fertig', 'Von GPU2Pass'], ['original', 'Fertige Fassung da'], ['fehler', 'Nicht lesbar']];
  function show(folder, r, gone) {
    const all = r.fertig.length + r.original.length + r.offen.length + r.fehler.length, due = r.offen.filter(x => !x.aus);
    let kind = r.offen.length ? 'offen' : r.fertig.length ? 'fertig' : 'original';
    const list = () => { const l = r[kind]; return l.slice(0, 500).map((x, i) => `<button class="uw-zeile pr-zeile" data-i="${i}" title="Im Explorer zeigen"><b translate="no" title="${esc(x.p)}">${esc(basename(x.p))}</b><span title="${esc(x.name ? `${x.text}: ${x.name}` : x.text)}">${esc(x.text)}${x.name ? `: <span translate="no">${esc(x.name)}</span>` : ''}</span><span>${x.g ? fmtBytes(x.g) : ''}</span></button>`).join('') + (l.length > 500 ? `<p class="hint">und ${fmtNum(l.length - 500, 0)} weitere</p>` : '') || '<p class="uw-nichts">Hier ist nichts.</p>'; };
    const paint = () => {
      d.querySelector('.pr-liste').innerHTML = list();
      d.querySelectorAll('[data-art]').forEach(b => { b.classList.toggle('on', b.dataset.art === kind); b.setAttribute('aria-pressed', b.dataset.art === kind); });
    };
    const sentence = !all ? 'In diesem Ordner liegt noch kein Video.' : !r.fertig.length && !r.original.length ? 'Hier hat GPU2Pass noch nichts verkleinert.' : !r.offen.length ? 'Alles erledigt, hier ist nichts mehr offen.' : `${videos(r.offen.length)} ${r.offen.length === 1 ? 'ist' : 'sind'} noch offen.`;
    d.innerHTML = `${head(folder)}
      <div class="pr-zahlen"><div><b>${fmtNum(r.fertig.length, 0)}</b><span>von GPU2Pass</span><small>${r.fertig.length ? sum(r.fertig) : '–'}</small></div><div><b>${fmtNum(r.original.length, 0)}</b><span>Originale mit fertiger Fassung</span><small>${r.original.length ? sum(r.original) : '–'}</small></div><div class="${r.offen.length ? 'offen' : ''}"><b>${fmtNum(r.offen.length, 0)}</b><span>noch nicht</span><small>${r.offen.length ? sum(r.offen) : '–'}</small></div></div>
      <p class="pr-satz"><span>${sentence}</span>${r.spart > 0 ? ` <span>GPU2Pass hat hier schon ${fmtBytes(r.spart)} gespart.</span>` : ''}</p>
      ${gone.length ? `<p class="hint">Nicht erreichbar: <span translate="no">${esc(gone.map(o => Watch.nameOf(o.pfad)).join(', '))}</span></p>` : ''}
      ${all ? `<div class="seg tight" role="group" aria-label="Anzeige">${GROUPS.filter(([k]) => r[k].length).map(([k, t]) => `<button data-art="${k}">${t} <span class="pr-n">${fmtNum(r[k].length, 0)}</span></button>`).join('')}</div>` : ''}
      <div class="pr-liste"></div>
      <div class="dlg-foot">${r.offen.length && !due.length ? '<span class="hint">Was noch offen ist, lassen deine Einstellungen für diesen Ordner aus.</span>' : ''}<button class="btn" data-zu>Schließen</button>${r.original.length ? `<button class="btn" data-ersetzen>${videos(r.original.length)} ersetzen …</button>` : ''}${due.length ? `<button class="btn primary" data-los>${videos(due.length)} in die Liste legen</button>` : ''}</div>`;
    paint();
    d.querySelector('[data-los]')?.focus();
    d.onclick = async ev => {
      const b = ev.target.closest('button');
      if (!b || b.dataset.zu !== undefined) return;
      if (b.dataset.art) { kind = b.dataset.art; d.querySelector('.pr-liste').scrollTop = 0; return paint(); }
      if (b.dataset.i) { const x = r[kind][b.dataset.i]; return invoke('reveal', { path: x.pfad || x.p }); }
      if (b.dataset.ersetzen !== undefined) { d.close(); return Replace.open(pairs(r.original), { fertig: () => FolderVideos.stale() }); }
      if (b.dataset.los !== undefined) {
        d.close();
        showArea('video');
        for (const o of folder) { const l = due.filter(x => x.o === o).map(x => x.p); if (l.length) await addPaths(l, null, false, () => o.pfad, o); }
      }
    };
  }
  d.addEventListener('click', ev => { if (ev.target.closest('[data-zu]')) d.close(); });
  Palette.source(() => S.app.watch_dirs.length ? [{ group: 'Überwachen', text: 'Alle überwachten Ordner prüfen', hints: 'schon verkleinert encodiert GPU2Pass erledigt', fn: () => open(S.app.watch_dirs) }] : []);
  return { classify, open, read, pairs, videos };
})();
