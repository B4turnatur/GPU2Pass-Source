// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – the list in "Target size": several videos and whole folders, each with its own range and its own size if wanted. They run one after the other.
// Here: entries, drawing the list, the run. Picture, ruler and versions of the chosen entry: target-size.js, which hooks in through `connect()`.
'use strict';
const SizeList = (() => {
  const KEY = 'gpu2pass.groesse.liste.v1', SHARED_KEYS = ['mb', 'codec', 'seite', 'fps', 'enc', 'ton'], W = SizeControls.W, MAX = 2000;
  const call = (b, a) => callModule('groesse', b, a), excerpt = o => clone(Object.fromEntries(SHARED_KEYS.map(k => [k, o[k]])));
  let all = [], active = null, batch = null, nr = 0, shared = excerpt(W), hooks = {}, timer = 0, reading = 0;

  // ───────── Entries ─────────
  // { id, pfad (path), root, info, von (from), bis (to), stueck (piece), bild (picture), eigen: own size etc. or null, stand (status): offen|wartet|laeuft|fertig|fehler, ergebnis (result), fehler (error), wahl: chosen version, rat: prediction }
  const next = (path, info, root = '', more = {}) => ({ id: `g${++nr}`, pfad: path, root, info, von: 0, bis: info.dauer, stueck: 0, t: 0, bild: { ...SizeControls.PICTURE }, eigen: null, stand: 'offen', ergebnis: null, fehler: '', wahl: null, rat: null, ...more });
  const find = path => all.find(e => pathKey(e.pfad) === pathKey(path)) || null;
  /** What is set for this entry: for the open one what is visible right now, otherwise its own values or those for all. */
  const settingsFor = e => ({ ...W, ...(e === active ? excerpt(W) : e.eigen || shared) });
  /** The job for Rust. `measure` = only what changes the picture: name, fades or volume need no new measurement */
  function request(e, measure = true) {
    const s = settingsFor(e), i = e.info, R = SizeControls.forFolder({ ...s, bild: e.bild });
    R.info = i;
    // If "1440p" or "120 fps" applies to all, a smaller video stays the way it is
    return { pfad: e.pfad, von: e.von > .05 ? e.von : 0, bis: e.bis < i.dauer - .05 ? e.bis : 0, mb: s.mb, format: s.codec, seite: s.seite > Math.min(i.breite, i.hoehe) ? 0 : s.seite, fps: s.fps > i.fps + .5 ? 0 : s.fps,
      video: R.video(measure), ton: R.audio(measure), ...!measure && { huelle: W.datei.huelle, name: e.bild.name.trim(), angaben: W.datei.angaben, tag: S.app.tag } };
  }
  const jobKey = e => JSON.stringify(request(e));
  /** Everything that "Bring all to …" takes along. What is too long for it stays behind. */
  const pending = () => all.filter(e => ['offen', 'fehler'].includes(e.stand) && e.rat?.art !== 'zu_lang');

  /** What applies to all is saved; if the open entry has a size of its own, it goes there. */
  SizeControls.beforeSave = () => { if (active?.eigen) active.eigen = excerpt(W); else shared = excerpt(W); return { ...W, ...clone(shared) }; };
  function take(e) { if (active === e) return; active = e; Object.assign(W, clone(e?.eigen || shared)); }
  function setOwnValues(on) { if (!active || on === !!active.eigen) return; active.eigen = on ? excerpt(W) : null; if (!on) Object.assign(W, clone(shared)); }

  // ───────── Saving ─────────
  function save() {
    clearTimeout(timer);
    timer = setTimeout(() => store(KEY, S.app.restore ? all.slice(0, MAX).map(({ pfad: path, root, info, von: from, bis: to, stueck: piece, bild: picture, eigen: own, stand: status, ergebnis: result, ersetzt: replaced }) => ({ pfad: path, root, info, von: from, bis: to, stueck: piece, bild: picture, eigen: own, ersetzt: replaced || undefined, ...(status === 'fertig' && result && { ergebnis: { pfad: result.pfad, bytes: result.bytes } }) })) : []), 400);
  }
  /** Check saved entries: unknown ones are dropped, so that a broken line does not stop anything. */
  function sanitize(l) {
    const number = x => Number.isFinite(x) && x >= 0;
    return (Array.isArray(l) ? l : []).slice(0, MAX).filter(x => isObj(x) && typeof x.pfad === 'string' && isObj(x.info) && x.info.dauer > .2 && x.info.breite > 0 && x.info.hoehe > 0).map(x => {
      const g = SizeControls.sanitize({ ...(isObj(x.eigen) ? x.eigen : {}), bild: x.bild }), good = number(x.von) && number(x.bis) && x.bis <= x.info.dauer + .05 && x.bis - x.von >= .5;
      return next(x.pfad, x.info, typeof x.root === 'string' ? x.root : '', { ...(good && { von: x.von, bis: x.bis, stueck: number(x.stueck) ? x.stueck : null }), bild: g.bild, eigen: isObj(x.eigen) ? excerpt(g) : null,
        ...(x.ersetzt === true && { ersetzt: true }), ...(typeof x.ergebnis?.pfad === 'string' && { stand: 'fertig', ergebnis: { pfad: x.ergebnis.pfad, bytes: +x.ergebnis.bytes || 0 } }) });
    });
  }

  // ───────── Adding and taking out ─────────
  /** Add videos and folders; returns the new entries. What is there already stays where it is. */
  async function add(paths, still = false) {
    reading++;
    paint();
    const out = [];
    let broken = 0, already = 0;
    try {
      const l = (await invoke('expand_paths', { paths: paths, recursive: S.app.recursive })).map(x => typeof x === 'string' ? { path: x, root: '' } : x), seenKeys = new Set(all.map(e => pathKey(e.pfad)));
      const fresh = l.filter(x => { const k = pathKey(x.path); if (seenKeys.has(k)) { already++; return false; } return SizeRun.works(x.path) && seenKeys.add(k); });
      if (!l.length && !still) toast('Darin sind keine Videodateien.', true);
      if (fresh.length > 30) toast(`${fresh.length} Videos werden gelesen …`);
      for (let i = 0; i < fresh.length; i += 8) {
        const part = fresh.slice(i, i + 8), infos = await Promise.all(part.map(x => call('info', { pfad: x.path }).catch(() => null)));
        part.forEach((x, k) => { if (!(infos[k]?.dauer > .2)) return broken++; const e = next(x.path, infos[k], x.root); all.push(e); out.push(e); });
        if (fresh.length > 8) paint();
      }
      if (broken) toast(broken === 1 ? 'Ein Video ließ sich nicht lesen.' : `${broken} Videos ließen sich nicht lesen.`, true);
      else if (!still && !fresh.length && already && already === l.length) toast(already === 1 ? 'Das Video ist schon in der Liste.' : 'Die Videos sind schon alle in der Liste.');
    } catch (e) { toast(e, true); } finally { reading--; }
    save();
    predict();
    paint();
    return out;
  }
  /** Take off the list, the files stay. What is running stays in the list too. */
  function remove(l) {
    const set = new Set(l.filter(e => e.stand !== 'laeuft')), i = all.indexOf(active);
    if (!set.size) return;
    const before = all;
    all = all.filter(e => !set.has(e));
    if (set.has(active)) hooks.show(before.slice(i + 1).find(e => !set.has(e)) || before.slice(0, i).findLast(e => !set.has(e)) || null);
    save();
    paint();
    toast(set.size === 1 ? 'Aus der Liste genommen.' : `${set.size} Videos aus der Liste genommen.`, false, { label: 'Rückgängig', fn: () => { const have = new Set(all); all = [...before.filter(e => have.has(e) || set.has(e)), ...all.filter(e => !before.includes(e))]; if (!active) hooks.show(before[Math.max(0, i)]); save(); paint(); } });
  }
  const reopen = l => { for (const e of l) if (['fertig', 'fehler'].includes(e.stand) && !e.ersetzt) Object.assign(e, { stand: 'offen', ergebnis: null, fehler: '' }); if (l.includes(active)) hooks.show(active); save(); predict(); paint(); };

  // ───────── Prediction per video ─────────
  /** Estimated without calculating anything: does it fit into the size, and roughly how will it look? */
  function predict() {
    clearTimeout(predict.timer);
    const n = predict.nr = (predict.nr || 0) + 1;
    predict.timer = setTimeout(async () => {
      for (let i = 0; !state.tools && !state.toolsBad && i < 600; i++) await new Promise(r => setTimeout(r, 100)); // right after the start ffmpeg is still being looked for
      for (const e of [...all]) {
        if (n !== predict.nr) return;
        if (e.stand === 'fertig' || e.stand === 'laeuft') continue;
        const w = request(e), k = JSON.stringify(w);
        if (e.rat?.kenn === k) continue;
        try { e.rat = { ...await call('vorschau', w), kenn: k }; } catch (x) { e.rat = { fehler: String(x), kenn: k }; }
        paintSoon();
      }
    }, 350);
  }

  // ───────── The run ─────────
  const target = e => W.datei.ort !== 'ordner' ? '' : W.datei.ordner.replace(/[\\/]+$/, '') + (e.root && pathKey(e.pfad).startsWith(pathKey(e.root)) ? dirname(e.pfad).slice(e.root.replace(/[\\/]+$/, '').length) : '');
  /** Bring them to the target size one after the other. After that all of them are in the clipboard together. */
  async function runList(l) {
    if (batch || !l.length) return;
    const several = l.length > 1, s = batch = { n: l.length, nr: 0, jetzt: null, stop: false, gut: [], schlecht: 0, vorher: 0, nachher: 0 };
    for (const e of l) Object.assign(e, { stand: 'wartet', fehler: '', ergebnis: null });
    for (const e of l) {
      if (s.stop || !all.includes(e)) continue;
      const plan = { ...request(e, false), wahl: e.wahl?.kenn === jobKey(e) ? { seite: e.wahl.seite, fps: e.wahl.fps, stufe: e.wahl.stufe } : null }, output = target(e);
      if (!plan.name) plan.name = `${stem(e.pfad)} ${hooks.mbText(plan.mb)} MB`; // next to the original everything would have the same name otherwise
      e.stand = 'laeuft';
      s.nr++;
      s.jetzt = { e, marke: {}, anteil: state.running || extra.current ? null : 0 };
      hooks.started(e);
      paint();
      const r = await SizeRun.begin({ pfad: e.pfad, name: e.info.name, plan, ausgabe: output, kopieren: !several && W.datei.kopieren, marke: s.jetzt.marke, still: several });
      s.jetzt = null;
      if (r.pfad) {
        e.stand = 'fertig';
        e.ergebnis = await hooks.result(e, r.pfad, plan);
        s.gut.push(r.pfad);
        s.vorher += e.info.groesse * (e.bis - e.von) / e.info.dauer;
        s.nachher += e.ergebnis.bytes;
      } else if (r.fehler) { e.stand = 'fehler'; e.fehler = firstLine(r.fehler); s.schlecht++; } else { e.stand = 'offen'; s.stop = true; }
      hooks.done(e);
      save();
      paint();
    }
    for (const e of l) if (e.stand === 'wartet') e.stand = 'offen';
    batch = null;
    if (several) await end(s);
    hooks.finished();
    predict();
    paint();
  }
  async function end(s) {
    const n = s.gut.length;
    if (!n) return toast(s.stop ? 'Abgebrochen.' : 'Keins der Videos hat geklappt. Der Grund steht in der Liste.', !s.stop);
    let copied = false;
    if (W.datei.kopieren) try { await invoke('copy_files', { paths: s.gut }); copied = true; } catch (e) { log('Wunschgröße', String(e)); }
    const message = [`${s.stop ? 'Abgebrochen, ' : ''}${n} ${n === 1 ? 'Video' : 'Videos'} fertig: ${fmtBytes(s.vorher)} → ${fmtBytes(s.nachher)}.`, s.schlecht && (s.schlecht === 1 ? 'Eins hat nicht geklappt, der Grund steht in der Liste.' : `${s.schlecht} haben nicht geklappt, der Grund steht in der Liste.`), copied && 'Alle liegen in der Zwischenablage.'].filter(Boolean).join(' ');
    toast(message, s.schlecht > 0, { label: 'Zeigen', fn: () => invoke('reveal', { path: s.gut[0] }) });
    if (s.stop) return;
    if (S.app.sound) Notifications.playSound();
    Notifications.windows('GPU2Pass ist fertig', message);
  }
  /** Cancel the running video, the rest stays open. */
  function halt() {
    if (!batch) return;
    batch.stop = true;
    const mark = batch.jetzt?.marke, i = SizeRun.queue.findIndex(a => a.marke === mark);
    if (mark && i >= 0) { const [a] = SizeRun.queue.splice(i, 1); a.ende({}); } else if (mark && SizeRun.running?.marke === mark) cancelExtra();
    paint();
  }
  listen('job-progress', p => {
    const x = batch?.jetzt;
    if (!x || !isExtra(p.id) || SizeRun.running?.marke !== x.marke) return;
    const n = Math.max(x.anteil || 0, clamp(p.fraction, 0, 1));
    if (n === x.anteil) return;
    x.anteil = n;
    if (currentArea !== 'groesse') return;
    paintRunBar();
    hooks.progressed(x);
  });

  // ───────── Drawing ─────────
  const box = Object.assign(document.createElement('aside'), { className: 'pane gr-liste' });
  box.setAttribute('aria-label', 'Videos');
  box.innerHTML = `<div class="pane-head"><h2>Videos</h2>${ListKit.buttons({ moreTitle: 'Sortieren, aufräumen' })}</div><div data-norm-suche></div><div data-norm-liste aria-label="Videos"></div><div class="queue-foot gl-fuss"></div>`;
  const listEl = box.querySelector('[data-norm-liste]'), foot = box.querySelector('.gl-fuss');
  const ADVICE = { gut: ['Sieht gut aus', 'ok'], weicher: ['Etwas weicher', ''], matsch: ['Wird matschig', 'warnt'] };
  /** One sentence about the state of an entry, and its colour. */
  function statusText(e) {
    if (e.stand === 'laeuft') return [batch?.jetzt?.anteil == null ? 'wartet auf die laufende Arbeit' : `${Math.round(batch.jetzt.anteil * 100)} %`, 'run'];
    if (e.stand === 'wartet') return ['Wartet', ''];
    if (e.stand === 'fehler') return [e.fehler || 'Das hat nicht geklappt', 'err'];
    if (e.stand === 'fertig') { const v = e.info.groesse * (e.bis - e.von) / e.info.dauer, p = v > 0 ? Math.round((1 - e.ergebnis.bytes / v) * 100) : 0; return [`${e.ersetzt ? 'Ersetzt' : 'Fertig'} · ${fmtBytes(e.ergebnis.bytes)}${p > 0 ? ` · −${p} %` : ''}`, 'ok']; }
    if (!e.rat) return ['Bereit', ''];
    if (e.rat.fehler) return [firstLine(e.rat.fehler), 'err'];
    if (e.rat.art === 'zu_lang') return [`Zu lang für ${hooks.mbText(settingsFor(e).mb)} MB`, 'err'];
    return e.rat.art === 'rechnen' ? ADVICE[e.rat.guete] || ['Bereit', ''] : ['Passt schon', 'ok'];
  }
  function row(e) {
    const i = e.info, [text, kind] = statusText(e), piece = e.bis - e.von < i.dauer - .06;
    return `<div class="q-bild" data-bild="${e.id}"${e.poster ? ` style="background-image:${esc(pictureUrl(e.poster))}"` : ''}><span>${fmtTime(e.bis - e.von, 0)}</span></div><div><div class="q-name" translate="no" title="${esc(e.pfad)}">${esc(i.name)}</div><div class="q-meta">${Math.min(i.breite, i.hoehe)}p · ${fmtBytes(i.groesse)}${piece ? ' · Stück' : ''}${e.eigen ? ` · ${hooks.mbText(settingsFor(e).mb)} MB` : ''}</div><div class="q-state ${kind}" title="${esc(text)}">${esc(text)}</div></div>${e.stand === 'laeuft' ? '<div class="q-bar"><i></i></div>' : '<button type="button" class="q-x" tabindex="-1" title="Aus der Liste nehmen" aria-label="Aus der Liste nehmen">×</button>'}`;
  }
  function paint() {
    if (!hooks.mbText) return;
    L.male();
    const done = all.filter(e => e.stand === 'fertig'), long = all.filter(e => e.rat?.art === 'zu_lang' && e.stand === 'offen').length;
    foot.innerHTML = reading ? 'Videos werden gelesen …' : !all.length ? '' : `<span>${all.length} ${all.length === 1 ? 'Video' : 'Videos'} · ${fmtBytes(all.reduce((n, e) => n + e.info.groesse, 0))}</span>${done.length ? ` · <b>${done.length} fertig</b>` : ''}${long ? ` · <span class="schlecht">${long} zu lang</span>` : ''}${replaceable().length ? `<button type="button" class="btn small" data-gl="ersetzen" title="Alle fertigen Originale durch ihre Ergebnisse ersetzen. Vorher siehst du, welche.">${replaceable().length === 1 ? 'Original ersetzen …' : `${replaceable().length} Originale ersetzen …`}</button>` : ''}`;
    box.hidden = !all.length && !reading;
    paintRunBar();
  }
  function paintSoon() { if (!paintSoon.timer) paintSoon.timer = setTimeout(() => { paintSoon.timer = 0; paint(); hooks.painted?.(); }, 80); }
  /** Only percentage and bar of the running video. */
  function paintRunBar() {
    const x = batch?.jetzt, z = x && L.el(x.e.id), bar = z?.querySelector('.q-bar');
    if (!bar) return;
    z.querySelector('.q-state').textContent = statusText(x.e)[0];
    bar.classList.toggle('open', x.anteil === null);
    bar.firstElementChild.style.width = `${(x.anteil || 0) * 100}%`;
  }
  // preview pictures only once the row is visible
  const observer = new IntersectionObserver(l => {
    for (const x of l) {
      const e = x.isIntersecting && all.find(y => y.id === x.target.dataset.id);
      if (!e || e.poster !== undefined || !S.app.poster || !has('thumbs')) continue;
      e.poster = null;
      getPictures({ path: e.pfad }, 1).then(r => { e.poster = r?.[0] || null; if (e.poster) paintSoon(); }).catch(() => {});
    }
  }, { root: listEl, rootMargin: '60%' });

  // ───────── Controls ─────────
  async function addFiles() { const p = await T.dialog.open({ multiple: true, title: 'Videos auswählen', filters: [{ name: 'Video', extensions: ['mkv', 'mp4', 'mov', 'webm', 'm4v', 'avi', 'flv', 'mts', 'm2ts', 'wmv', 'mpg', 'mpeg', 'ts'] }] }); if (p) await place([].concat(p)); }
  async function addFolder() { const p = await T.dialog.open({ directory: true, multiple: true }); if (p) await place([].concat(p)); }
  /** Add, and if nothing is open yet, show the first one right away. */
  async function place(paths) { const l = await add(paths); if (l.length && (!active || active.stand === 'fertig')) hooks.show(l[0]); return l; }
  /** Finished ones whose original is still there. "Fits already" has no result of its own. */
  const replaceable = (l = all) => batch ? [] : l.filter(e => e.stand === 'fertig' && !e.ersetzt && pathKey(e.ergebnis.pfad) !== pathKey(e.pfad));
  const replaceOriginals = l => Replace.open(replaceable(l).map(e => ({ orig: e.pfad, neu: e.ergebnis.pfad, vorher: e.info.groesse })), { hinweis: 'Auf Wunschgröße gebrachte Videos sind fürs Verschicken gedacht und sehen oft schwächer aus als das Original.', fertig: () => { if (active?.ersetzt) hooks.show(active); paint(); } });
  const copyFiles = l => invoke('copy_files', { paths: l.map(e => e.ergebnis.pfad) }).then(() => toast(l.length === 1 ? 'Liegt in der Zwischenablage. Mit Strg+V einfügen.' : 'Alle liegen in der Zwischenablage. Mit Strg+V einfügen.')).catch(e => toast(e, true));
  /** Read a folder again: add what is new, drop what has disappeared. '' = all dropped ones. */
  async function refresh(path = '') {
    const isUnder = (p, o) => pathKey(p).startsWith(`${pathKey(o)}\\`), roots = path ? [path] : [...new Set(all.map(e => e.root).filter(Boolean))], before = new Set(all), outside = [];
    for (const e of all) if (e.stand !== 'laeuft' && (!path || isUnder(e.pfad, path)) && !await invoke('file_exists', { path: e.pfad })) outside.push(e);
    if (outside.length) { all = all.filter(e => !outside.includes(e)); if (outside.includes(active)) hooks.show(all[0] || null); }
    if (roots.length) { const have = all.length; await add(roots, true); if (path) for (const e of all.slice(have)) e.root = all.find(x => before.has(x) && x.root && isUnder(path, x.root))?.root || e.root; }
    const added = all.filter(e => !before.has(e)).length;
    save(); paint();
    toast(added || outside.length ? [added && `${added} neu`, outside.length && `${outside.length} nicht mehr da`].filter(Boolean).join(' · ') : 'Alles auf dem neuesten Stand.');
  }
  // What only applies here. Everything else (files, folders, selection, keys, search) comes from list-kit.js
  const A = {
    key: 'groesse', all: () => all, id: e => e.id, path: e => e.pfad, root: e => e.root, size: e => e.info.groesse, duration: e => e.info.dauer, row, addFiles, addFolder, remove, refresh,
    status: e => e.stand === 'laeuft' ? 'laeuft' : e.stand === 'fertig' ? 'fertig' : e.stand === 'fehler' ? 'fehler' : 'offen',
    info: e => ({ name: e.info.name, size: e.info.groesse, duration: e.info.dauer, width: e.info.breite, height: e.info.hoehe, fps: e.info.fps, codec: e.info.codec, rotation: 0, audio: [] }),
    activeId: () => active?.id, open: e => { if (e !== active) hooks.show(e); }, painted: el => observer.observe(el), locked: l => l.some(e => e.stand === 'laeuft'),
    result: e => e.stand === 'fertig' && !e.ersetzt ? e.ergebnis.pfad : '',
    compare: Object.assign(e => openCompare({ a: e.pfad, b: e.ergebnis.pfad, fpsA: e.info.fps || 30, sizeA: e.info.groesse, sizeB: e.ergebnis.bytes, title: e.info.name, t: (e.bis - e.von) * .3, ...(e.von ? { offset: e.von } : {}) }), { can: e => e.stand === 'fertig' && !e.ersetzt && pathKey(e.ergebnis.pfad) !== pathKey(e.pfad) && e.von === 0 }),
    fileActions: l => { const f = l.filter(e => e.stand === 'fertig'), again = l.filter(e => ['fertig', 'fehler'].includes(e.stand) && !e.ersetzt), pendingOnes = l.filter(e => e.stand !== 'fertig'); return [
      { label: l.length === 1 ? 'Nur dieses auf Wunschgröße bringen' : `${pendingOnes.length} auf Wunschgröße bringen`, off: !!batch || (l.length > 1 && !pendingOnes.length), fn: () => l.length === 1 ? hooks.only(l[0]) : runList(pendingOnes) },
      again.length > 0 && { label: 'Noch einmal', off: !!batch, fn: () => reopen(again) }, f.length > 0 && { label: f.length === 1 ? 'Ergebnis kopieren' : 'Ergebnisse kopieren', fn: () => copyFiles(f) },
      replaceable(l).length > 0 && { label: replaceable(l).length === 1 ? 'Original ersetzen …' : 'Originale ersetzen …', fn: () => replaceOriginals(l) }]; },
    folderActions: l => { const o = l.filter(e => e.stand !== 'fertig'); return [{ label: `Nur diesen Ordner verarbeiten${o.length ? ` (${o.length})` : ''}`, off: !!batch || !o.length, fn: () => runList(o) }, replaceable(l).length > 0 && { label: 'Originale ersetzen …', fn: () => replaceOriginals(l) }]; },
    moreActions: () => { const f = all.filter(e => e.stand === 'fertig'); return [{ label: 'Fertige noch einmal', off: !f.some(e => !e.ersetzt) || !!batch, fn: () => reopen(f) }, { label: 'Fertige kopieren (Strg+V zum Einfügen)', off: !f.length, fn: () => copyFiles(f) }, { label: 'Originale durch die Ergebnisse ersetzen …', off: !replaceable().length, fn: () => replaceOriginals(all) }]; },
  };
  const L = ListKit.listView(box, A);
  box.addEventListener('click', ev => { ev.stopPropagation(); if (ev.target.closest('[data-gl=ersetzen]')) replaceOriginals(all); }); // target-size.js listens to the whole area

  /** After renaming or moving inside the app. */
  function renamed(by) { let n = 0; const roots = all.map(e => e.root).filter(Boolean); for (const e of all) { const p = by(e.pfad); if (p !== e.pfad) { e.root = ListKit.rootAfter(e.pfad, p, e.root, roots); e.pfad = p; e.info = { ...e.info, name: basename(p) }; n++; } if (e.ergebnis) e.ergebnis.pfad = by(e.ergebnis.pfad); } if (n) { save(); paint(); } }

  /** Files are in the recycle bin: out of here too. Returns what brings them back on undo. */
  function removed(k) { const l = all.filter(e => k.has(pathKey(e.pfad)) && e.stand !== 'laeuft'), before = all; if (!l.length) return null; all = all.filter(e => !l.includes(e)); if (l.includes(active)) hooks.show(all[0] || null); save(); paint(); return () => { const have = new Set(all); all = [...before.filter(e => have.has(e) || l.includes(e)), ...all.filter(e => !before.includes(e))]; save(); paint(); }; }

  /** target-size.js hooks in: show(e|null), started(e), progressed(current), done(e), finished(), result(e, path, plan), only(e), mbText(mb), painted() */
  function connect(h) { hooks = h; if (S.app.restore) all = sanitize(load(KEY)); paint(); if (all.length) predict(); }
  return { box, connect, add, place, take, setOwnValues, request, jobKey, pending, runList, halt, paint, save, predict, find, addFiles, addFolder, renamed, listView: L, removed, settingsFor, replaceable, replaceOriginals,
    get all() { return all; }, get batch() { return batch; } };
})();
