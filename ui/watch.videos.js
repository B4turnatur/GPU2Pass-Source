// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – the videos of a watched folder as pictures: what is done, what is still open, watch, compare, encode, replace originals.
// Gelesen und eingeordnet wird in watch.check.js, ersetzt in ersetzen.js. Der Bereich selbst steht in watch.js.
'use strict';
const FolderVideos = (() => {
  const PAGE = 240;
  /** Ein Bild je Video: Das Ergebnis neben seinem Original zählt nicht extra, es steht beim Original dabei. */
  function entries(r) {
    const included = new Set(r.original.map(x => pathKey(x.pfad)));
    return ['original', 'offen', 'fertig', 'fehler'].flatMap(kind => r[kind].filter(x => kind !== 'fertig' || !included.has(pathKey(x.p))).map(x => ({ ...x, art: kind, k: pathKey(x.p) })));
  }
  /** Was unter dem Bild steht: [Text, Farbe, Anteil]. `f` = dieselbe Datei in der Warteschlange. */
  function stateText(x, f = null) {
    if (f?.status === 'running') { const n = clamp(f.prog?.fraction ?? 0, 0, 1); return [`${Math.round(n * 100)} %`, 'run', n]; }
    if (f && !f.off && ['ready', 'queued'].includes(f.status)) return [f.status === 'queued' ? 'Wartet' : 'In der Liste', ''];
    if (!x.g && !x.fehler) return ['wird gelesen …', ''];
    if (x.art === 'original') return [`Fertig${x.neu ? ` · ${fmtBytes(x.neu)} · ${pctChange(x.neu, x.g)}` : ''}`, 'ok'];
    if (x.art === 'fertig') return [`Von GPU2Pass${x.vorher > x.g ? ` · ${pctChange(x.g, x.vorher)}` : ''}`, 'ok'];
    if (x.art === 'fehler') return [x.text, 'err'];
    if (f?.status === 'error') return [firstLine(f.error) || 'Das hat nicht geklappt', 'err'];
    return x.aus ? [`Ausgelassen · ${x.text}`, ''] : ['Noch nicht', ''];
  }
  const FILTER = [['alle', 'Alle', () => true], ['offen', 'Noch nicht', x => x.art === 'offen'], ['fertig', 'Fertig', x => ['original', 'fertig'].includes(x.art)], ['fehler', 'Nicht lesbar', x => x.art === 'fehler']];
  const word = new Intl.Collator('de', { numeric: true });
  const SORT = { neu: ['Neueste zuerst', (a, b) => (b.zeit || 0) - (a.zeit || 0) || word.compare(a.p, b.p)], name: ['Nach Name', (a, b) => word.compare(basename(a.p), basename(b.p))], gross: ['Größte zuerst', (a, b) => (b.g || 0) - (a.g || 0)] };

  // ───────── Unterordner ─────────
  /** Was ein Bild für die Zählung bedeutet: dieselbe Einteilung wie bei den Knöpfen „Noch nicht“, „Fertig“ und „Nicht lesbar“. */
  const countsAs = x => FILTER.find(([k, , f]) => k !== 'alle' && f(x))?.[0] || 'offen';
  /** Unterordner mit Zahlen. Jeder zählt alles darunter mit: { k: Schlüssel, name, offen, fertig, fehler, kinder }. Liegen neben Unterordnern
   *  auch Videos direkt in einem Ordner, bekommen sie eine eigene Zeile (`hier`, Schlüssel endet auf „\.“), sonst fehlten sie in der Summe. */
  function tree(path, l, excluded = []) {
    const branch = (k, name, rel = '') => ({ k, name, rel, offen: 0, fertig: 0, fehler: 0, children: new Map() }), root = branch('', ''), stopPlayer = path.replace(/[\\/]+$/, '').length + 1;
    const here = new Map(); // Ast → Zahlen der Videos, die direkt darin liegen
    for (const x of l) {
      const what = countsAs(x);
      let a = root;
      a[what]++;
      for (const part of dirname(x.p).slice(stopPlayer).split(/[\\/]/).filter(Boolean)) {
        const k = a.k ? `${a.k}\\${pathKey(part)}` : pathKey(part);
        if (!a.children.has(k)) a.children.set(k, branch(k, part, a.rel ? `${a.rel}\\${part}` : part));
        a = a.children.get(k);
        a[what]++;
      }
      if (!here.has(a)) here.set(a, { ...branch(`${a.k}\\.`, ''), hier: true });
      here.get(a)[what]++;
    }
    for (const rel of excluded) { // ausgeschlossen: ohne Zahlen, aber sichtbar, damit man ihn wieder einschließen kann
      let a = root;
      for (const part of rel.split('\\')) { const k = a.k ? `${a.k}\\${pathKey(part)}` : pathKey(part); if (!a.children.has(k)) a.children.set(k, branch(k, part, a.rel ? `${a.rel}\\${part}` : part)); a = a.children.get(k); }
      a.aus = true;
    }
    const finished = a => { const l = [...a.children.values()].sort((x, y) => word.compare(x.name, y.name)); l.forEach(finished); a.children = l.length && here.has(a) ? [{ ...here.get(a), children: [] }, ...l] : l; return a; };
    return finished(root);
  }
  const trees = new WeakMap(); // Einträge → Baum, gezählt wird nur nach neuem Lesen
  /** Unterordner eines überwachten Ordners, null = noch nicht gelesen. */
  function subfolders(o) {
    const z = folder.get(o.pfad);
    if (!z?.r) return null;
    if (!trees.has(z.l)) trees.set(z.l, tree(o.pfad, z.l, o.ausser).children);
    return trees.get(z.l);
  }
  let branch = ''; // gewählter Unterordner, '' = der ganze Ordner
  /** Liegt das Video im gewählten Unterordner (oder darunter)? */
  function inBranch(x, k = branch, path = currentFolder?.pfad || '') {
    if (!k) return true;
    const d = pathKey(dirname(x.p).slice(path.replace(/[\\/]+$/, '').length + 1));
    return k.endsWith('\\.') ? d === k.slice(0, -2) : d === k || d.startsWith(`${k}\\`);
  }
  /** Name des gewählten Unterordners als HTML. Eigene Namen werden nicht übersetzt. */
  function nameHere() {
    const find = l => { for (const a of l) { const x = a.k === branch ? a : find(a.children); if (x) return x; } return null; }, a = find(subfolders(currentFolder) || []);
    return a?.hier ? '<span>Direkt im Ordner</span>' : `<span translate="no">${esc(a?.name || '')}</span>`;
  }
  /** Ein Unterordner wurde aus- oder wieder eingeschlossen: gleich zeigen, die Zahlen kommen nach dem Lesen. */
  function exclusion(o, on) {
    const z = folder.get(o.pfad);
    if (z) z.l = z.l.filter(x => !Watch.inExcluded(o, x.p)); // immer eine neue Liste, damit neu gezählt wird
    if (currentFolder?.pfad === o.pfad && branch && o.ausser.some(a => branch === pathKey(a) || branch.startsWith(`${pathKey(a)}\\`))) showBranch('');
    if (on) stale(o.pfad); else if (z?.liest) z.alt = true;
    paint();
  }
  const allHere = () => (folder.get(currentFolder?.pfad)?.l || []).filter(x => inBranch(x));
  function showBranch(k = '') { if (k === branch) return; branch = k; selection.clear(); anchor = ''; limit = PAGE; paint(); }

  // ───────── Lesen ─────────
  const folder = new Map(); // Pfad → { l: Einträge, r: Gruppen, weg: nicht erreichbar, von/alle: Fortschritt, alt: neu lesen }
  let search = '', currentFolder = null, box = null, filter = 'alle', sort = 'neu', limit = PAGE, selection = new Set(), anchor = '', nr = 0, timer = 0;
  const isVisible = () => !!box && !box.hidden && currentArea === 'ueberwachen';
  async function read(o) {
    const mine = ++nr, z = folder.get(o.pfad) || { l: [], r: null, weg: false };
    Object.assign(z, { alt: false, von: 0, alle: 0 });
    folder.set(o.pfad, z);
    z.liest = mine;
    paint();
    try {
      let paintedAt = 0;
      const x = await FolderCheck.read([o], (from, all, raw) => {
        if (z.liest !== mine || currentFolder?.pfad !== o.pfad) return false;
        Object.assign(z, { von: from, alle: all });
        if (!z.r && Date.now() - paintedAt > 400) { z.l = entries(FolderCheck.classify(raw.filter(y => y.i || y.fehler))).concat(raw.filter(y => !y.i && !y.fehler).map(y => ({ ...y, art: 'offen', k: pathKey(y.p) }))); paintedAt = Date.now(); } // beim ersten Mal schon zeigen, was da ist
        paint();
      });
      if (x && z.liest === mine) { z.r = x.r; z.weg = x.weg.length > 0; z.l = entries(x.r); }
      else if (!x) z.alt = true;
    } catch (e) { log('Überwachen', String(e)); toast(e, true); }
    if (z.liest === mine) z.liest = 0;
    paint();
    Watch.paintList(); // die Zahlen an den Unterordnern
  }
  /** Es hat sich etwas geändert: neu lesen, sobald man es sieht. Ohne Pfad gilt es für alle Ordner. */
  function stale(path = '') {
    for (const [p, z] of folder) if (!path || p === path) z.alt = true;
    clearTimeout(timer);
    timer = setTimeout(paintFresh, 900);
  }
  function paintFresh() { const z = currentFolder && folder.get(currentFolder.pfad); if (isVisible() && state.tools?.ffmpeg && (!z || z.alt && !z.liest)) read(currentFolder); } // gleich nach dem Start wird ffmpeg noch gesucht

  // ───────── Zeichnen ─────────
  const picture = p => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${p}"/></svg>`;
  const running = () => new Map(state.files.filter(f => f.status !== 'done').map(f => [pathKey(f.path), f]));
  /** Die Liste, wie sie gerade zu sehen ist. */
  const shownItems = () => allHere().filter(FILTER.find(x => x[0] === filter)[2]).filter(x => search.toLowerCase().split(/\s+/).every(w => x.p.toLowerCase().includes(w))).sort(SORT[sort][1]);
  const selected = () => (folder.get(currentFolder?.pfad)?.l || []).filter(x => selection.has(x.k));
  /** Was die Tasten oben meinen: die Auswahl, sonst alles aus dem Ordner bzw. dem gewählten Unterordner. Von selbst zählt nicht mit, was die Einstellungen auslassen. */
  function inReach() {
    const w = selected(), l = w.length ? w : allHere(), have = running(), isFree = x => !['running', 'queued'].includes(have.get(x.k)?.status);
    return { offen: l.filter(x => x.art === 'offen' && x.g && isFree(x) && (w.length || !x.aus)), replaceable: l.filter(x => x.art === 'original' && isFree(x)) };
  }
  function card(x, f) {
    const [text, kind, fraction] = stateText(x, f), i = x.i, short = i?.width ? `${Math.min(i.width, i.height)}p${Math.round(i.fps) || ''}` : '';
    return `<div class="q-bild"${x.poster ? ` style="background-image:${esc(pictureUrl(x.poster))}"` : ''}><button class="ov-los" tabindex="-1" title="Abspielen" aria-label="Abspielen">${picture('M8 5v14l11-7z')}</button><button class="ov-haken" tabindex="-1" title="Auswählen" aria-label="Auswählen">${picture('M5 12.500l4.500 4.500L19 7.500')}</button>${i?.duration ? `<span>${fmtTime(i.duration, 0)}</span>` : ''}</div>
      <div class="q-name" translate="no" title="${esc(x.p)}">${esc(basename(x.p))}</div><div class="q-meta">${[short, x.g ? fmtBytes(x.g) : ''].filter(Boolean).join(' · ')}</div><div class="q-state ${kind}" title="${esc(text)}">${esc(text)}</div>${fraction === undefined ? '' : `<div class="q-bar"><i style="width:${fraction * 100}%"></i></div>`}`;
  }
  const cards = new Map(), poster = new Map(); // k → { el, html } bzw. Vorschaubild
  function paint() {
    if (!isVisible() || !currentFolder) return;
    const z = folder.get(currentFolder.pfad) || { l: [], liest: -1 };
    if (branch && z.r && !z.l.some(x => inBranch(x))) branch = ''; // der Unterordner ist inzwischen leer
    const here = allHere(), have = running(), n = k => here.filter(FILTER.find(x => x[0] === k)[2]).length;
    if (filter !== 'alle' && !n(filter)) filter = 'alle';
    for (const k of selection) if (!z.l.some(x => x.k === k)) selection.delete(k);
    const l = shownItems(), w = selected(), { offen: pending, replaceable: replaceableOnes } = inReach(), toolbar = box.querySelector('.ov-leiste'), actionBar = box.querySelector('.ov-tun');
    const set = (el, html) => { if (el.stand !== html) { const focused = el.contains(document.activeElement) && document.activeElement.dataset.ov; el.innerHTML = el.stand = html; if (focused) el.querySelector(`[data-ov="${focused}"]`)?.focus(); } };
    set(toolbar, `${branch ? `<button class="btn small ov-zweig" data-ov="ganz" title="Wieder den ganzen Ordner zeigen">${nameHere()}${picture('M7 7l10 10M17 7L7 17')}</button>` : ''}<div class="seg tight" role="group" aria-label="Anzeige">${FILTER.filter(([k]) => k === 'alle' || n(k)).map(([k, t]) => `<button data-ov="${k}" class="${filter === k ? 'on' : ''}" aria-pressed="${filter === k}">${t} <span class="pr-n">${fmtNum(n(k), 0)}</span></button>`).join('')}</div>
      <select data-ov="sort" aria-label="Reihenfolge">${Object.entries(SORT).map(([k, [t]]) => `<option value="${k}"${k === sort ? ' selected' : ''}>${t}</option>`).join('')}</select>
      <button class="icon" data-ov="neu" title="Ordner neu lesen" aria-label="Ordner neu lesen">${picture('M19 8a8 8 0 10.700 6M19.500 3.500V8H15')}</button>`);
    const sum = (w.length ? w : here).reduce((a, x) => a + (x.g || 0), 0);
    set(actionBar, `<p>${w.length ? `<b>${`${fmtNum(w.length, 0)} gewählt`}</b> <span>${fmtBytes(sum)}</span><button class="btn ghost small" data-ov="keine">Auswahl aufheben</button>` : z.liest && !z.r ? `<span>${z.alle ? `${fmtNum(z.von, 0)} von ${fmtNum(z.alle, 0)} Videos gelesen …` : 'Der Ordner wird gelesen …'}</span>` : `<span>${FolderCheck.videos(here.length)}</span> <span>${fmtBytes(sum)}</span>`}</p>
      ${pending.length ? `<button class="btn" data-ov="liste" title="In die Liste bei „Verkleinern“ legen, mit den Einstellungen dieses Ordners. Gestartet wird noch nichts.">In die Liste legen</button><button class="btn${replaceableOnes.length ? '' : ' primary'}" data-ov="los" title="Mit den Einstellungen dieses Ordners, gleich jetzt">${pending.length === 1 ? 'Verarbeiten' : `${fmtNum(pending.length, 0)} verarbeiten`}</button>` : ''}
      ${replaceableOnes.length ? `<button class="btn primary" data-ov="ersetzen" title="Die Originale durch ihre fertigen Ergebnisse ersetzen. Vorher siehst du, welche.">${replaceableOnes.length === 1 ? 'Original ersetzen …' : `${w.length || replaceableOnes.length < 3 ? '' : 'Alle '}${fmtNum(replaceableOnes.length, 0)} Originale ersetzen …`}</button>` : ''}`);
    const run = box.querySelector('.ov-raster'), row = l.slice(0, limit).map(x => {
      x.poster = poster.get(x.k);
      const c = cards.get(x.k) || { el: document.createElement('div'), html: '' }, html = card(x, have.get(x.k)), on = selection.has(x.k);
      if (c.html !== html) { c.el.innerHTML = c.html = html; c.el.dataset.k = x.k; c.el.setAttribute('role', 'option'); }
      c.el.classList.add('q-item', 'ov');
      c.el.classList.toggle('picked', on);
      c.el.classList.toggle('off', !!x.aus);
      c.el.setAttribute('aria-selected', on);
      c.el.tabIndex = -1;
      if (!cards.has(x.k)) { cards.set(x.k, c); observer.observe(c.el); }
      return c.el;
    });
    const firstOne = row.find(e => e.dataset.k === anchor) || row[0];
    if (firstOne) firstOne.tabIndex = 0;
    if (row.length !== run.children.length || row.some((e, i) => e !== run.children[i])) { const focused = run.contains(document.activeElement) && document.activeElement; run.replaceChildren(...row); if (focused?.isConnected) focused.focus({ preventScroll: true }); }
    const rest = box.querySelector('.ov-rest');
    set(rest, l.length > limit ? `<button class="btn" data-ov="mehr">${`${fmtNum(l.length - limit, 0)} weitere zeigen`}</button>` : l.length || z.liest ? '' : `<p class="uw-nichts">${z.weg ? 'Der Ordner ist gerade nicht erreichbar.' : 'In diesem Ordner liegt noch kein Video.'}</p>`);
  }
  // Vorschaubilder erst, wenn sie zu sehen sind
  const observer = new IntersectionObserver(l => {
    for (const x of l) {
      const k = x.target.dataset.k, e = x.isIntersecting && folder.get(currentFolder?.pfad)?.l.find(y => y.k === k);
      if (!e || e.fehler || poster.has(k) || !S.app.poster || !has('thumbs')) continue;
      poster.set(k, null);
      getPictures({ path: e.p }, 1).then(r => { if (!r?.[0]) return; poster.set(k, r[0]); const n = cards.get(k)?.el.querySelector('.q-bild'); if (n) n.style.backgroundImage = pictureUrl(r[0]); }).catch(() => {});
    }
  }, { rootMargin: '300px' });
  // Fortschritt in Prozent, ohne auf den 2-Sekunden-Takt zu warten
  let lastPaint = 0;
  listen('job-progress', () => { if (isVisible() && Date.now() - lastPaint > 400) { lastPaint = Date.now(); setTimeout(paint, 0); } });

  /** Diesen Ordner zeigen. `n` = Kasten in watch.js. */
  function show(n, o) {
    if (box !== n) {
      box = n;
      box.innerHTML = '<div class="ov-kopf"><input type="search" class="ov-suche" placeholder="Liste filtern …" spellcheck="false" aria-label="Liste filtern" title="Nach Name oder Ordner filtern (Strg+F)"><div class="ov-leiste"></div><div class="ov-tun"></div></div><div class="ov-raster" role="listbox" aria-multiselectable="true" aria-label="Videos"></div><div class="ov-rest"></div>';
      hook();
    }
    if (currentFolder?.pfad !== o.pfad) { box.querySelector('.ov-suche').value = search = ''; selection.clear(); anchor = ''; limit = PAGE; filter = 'alle'; branch = ''; cards.clear(); observer.disconnect(); }
    currentFolder = o;
    paint();
    paintFresh();
  }

  // ───────── Tun ─────────
  /** Mit den Einstellungen des Ordners in die Liste und, wenn gewünscht, gleich los. Was jemand selbst auswählt, kommt auch an den Filtern des Ordners vorbei. */
  async function process(l, go) {
    const o = currentFolder, own = l.some(x => selection.has(x.k)), k = new Set(l.map(x => x.k));
    selection.clear();
    await addPaths(l.map(x => x.p), null, false, own ? null : () => o.pfad, own ? { ...o, mb: 0, sek: 0, mit: '', ohne: '' } : o);
    paint();
    const next = state.files.filter(f => k.has(pathKey(f.path)) && f.status === 'ready' && !f.off);
    if (!go || !next.length || state.running) return; // läuft schon etwas, kommen sie danach von selbst dran
    await start(next);
    paint();
  }
  const replaceOriginals = l => Replace.open(FolderCheck.pairs(l), { fertig: () => { selection.clear(); stale(); } });
  const compare = x => openCompare({ a: x.p, b: x.pfad, fpsA: x.i.fps || 30, sizeA: x.g, sizeB: x.neu || 0, title: basename(x.p), t: x.i.duration * .3 });
  function contextMenu(x, n, y, viaKey) {
    if (!selection.has(x.k)) { selection = new Set([x.k]); anchor = x.k; paint(); }
    const w = selected(), { offen: pending, replaceable: replaceableOnes } = inReach();
    menu(n, y, ListKit.fileEntries(w.map(asFile), { x: n, y, viaKey, ...withFiles, compare: w.length === 1 && x.art === 'original' && (() => compare(x)), remove: null,
      first: [pending.length > 0 && { label: 'Jetzt verarbeiten', fn: () => process(pending, true) }, pending.length > 0 && { label: 'Nur in die Liste legen', fn: () => process(pending, false) }, replaceableOnes.length > 0 && { label: replaceableOnes.length === 1 ? 'Original ersetzen …' : 'Originale ersetzen …', fn: () => replaceOriginals(replaceableOnes) }] }), viaKey);
  }
  /** Ein Bild als Datei, wie norm.js und dateien.js sie kennen. */
  const asFile = x => ({ path: x.p, info: { ...x.i, name: basename(x.p), size: x.g || 0 }, x }), withFiles = { play: l => play(l[0].x), result: f => f.x.pfad || '' };
  /** Auswählen wie im Explorer: Klick, Strg+Klick, Umschalt+Klick. */
  function pick(k, { strg: ctrl = false, um: by = false } = {}) {
    const l = shownItems().map(x => x.k), a = l.indexOf(anchor), b = l.indexOf(k);
    if (by && a >= 0) selection = new Set([...ctrl ? selection : [], ...l.slice(Math.min(a, b), Math.max(a, b) + 1)]);
    else { if (ctrl) selection.has(k) ? selection.delete(k) : selection.add(k); else selection = new Set([k]); anchor = k; }
    paint();
  }
  function hook() {
    const from = n => { const k = n.closest?.('.ov')?.dataset.k; return k && folder.get(currentFolder.pfad)?.l.find(x => x.k === k); };
    const field = box.querySelector('.ov-suche');
    field.addEventListener('input', () => { search = field.value.trim(); limit = PAGE; paint(); });
    field.addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Escape') { if (field.value) { field.value = search = ''; paint(); } else field.blur(); } if (ev.key === 'ArrowDown' || ev.key === 'Enter') { ev.preventDefault(); box.querySelector('.ov')?.focus(); } });
    box.addEventListener('change', ev => { if (ev.target.dataset.ov === 'sort') { sort = ev.target.value; paint(); } });
    box.addEventListener('click', ev => {
      const b = ev.target.closest('[data-ov]:not(select)'), x = from(ev.target), ov = b?.dataset.ov;
      if (ov && FILTER.some(f => f[0] === ov)) { filter = ov; limit = PAGE; return paint(); }
      if (ov) return { ganz: () => { showBranch(''); Watch.paintList(); }, neu: () => read(currentFolder), keine: () => { selection.clear(); paint(); }, mehr: () => { limit += PAGE; paint(); }, liste: () => process(inReach().offen, false), los: () => process(inReach().offen, true), ersetzen: () => replaceOriginals(inReach().replaceable) }[ov]?.();
      if (!x) { if (selection.size && !ev.target.closest('.ov-kopf')) { selection.clear(); paint(); } return; }
      if (ev.target.closest('.ov-los')) return play(x);
      pick(x.k, { strg: ev.ctrlKey || ev.metaKey || !!ev.target.closest('.ov-haken'), um: ev.shiftKey });
      cards.get(x.k)?.el.focus({ preventScroll: true });
    });
    ListKit.draggable(box, on => { const x = from(on); if (!x) return []; if (!selection.has(x.k)) pick(x.k); return selected().map(y => ({ path: y.p, raus: y.pfad })); });
    box.addEventListener('dblclick', ev => { const x = from(ev.target); if (x && !ev.target.closest('button')) play(x); });
    box.addEventListener('contextmenu', ev => { const x = from(ev.target); if (!x) return; ev.preventDefault(); const r = ev.target.getBoundingClientRect(), viaKey = ev.button !== 2; contextMenu(x, viaKey ? r.left + 20 : ev.clientX, viaKey ? r.top + 20 : ev.clientY, viaKey); });
    box.addEventListener('keydown', ev => {
      const x = from(ev.target), ctrl = ev.ctrlKey || ev.metaKey;
      if (!x || ev.altKey) return;
      const l = shownItems().slice(0, limit), i = l.findIndex(y => y.k === x.k), wide = getComputedStyle(box.querySelector('.ov-raster')).gridTemplateColumns.split(' ').length;
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + wide, ArrowUp: i - wide, Home: 0, End: l.length - 1 }[ev.key], key = ev.key.toLowerCase();
      const fn = to !== undefined ? () => { const y = l[to]; if (!y) return; if (ev.shiftKey && !anchor) anchor = x.k; pick(y.k, { um: ev.shiftKey }); cards.get(y.k)?.el.focus(); }
        : ctrl && key === 'a' ? () => { selection = new Set(shownItems().map(y => y.k)); paint(); }
        : ctrl ? null : { ' ': () => pick(x.k, { strg: true }), Escape: selection.size ? () => { selection.clear(); paint(); } : null, }[ev.key];
      if (!fn) { if (!selection.has(x.k)) pick(x.k); const w = selected(); return void ListKit.onKey(ev, w.map(asFile), { ...withFiles, compare: w.length === 1 && x.art === 'original' && (() => compare(x)), search: () => box.querySelector('.ov-suche').focus(), refresh: () => read(currentFolder), pasteInto: () => dirname(x.p) }); }
      ev.preventDefault(); ev.stopPropagation();
      fn();
    });
  }

  // ───────── Abspielen ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-ov' });
  d.setAttribute('aria-labelledby', 'ov-titel');
  d.innerHTML = `<div class="dlg-head"><h2 id="ov-titel" translate="no"></h2><div class="seg tight" role="group" aria-label="Fassung"><button data-seite="p">Original</button><button data-seite="pfad">Ergebnis</button></div><button class="btn small" data-tu="zu">Schließen</button></div>
    <div class="ov-buehne"><video controls playsinline></video><div class="ov-geht-nicht" hidden><p>Dieses Video lässt sich hier nicht abspielen.</p><button class="btn" data-tu="extern">Mit dem Standardprogramm öffnen</button></div></div>
    <div class="dlg-foot"><button class="btn" data-tu="zurueck">Voriges</button><button class="btn" data-tu="weiter">Nächstes</button><span></span><button class="btn" data-tu="zeig">Im Explorer zeigen</button><button class="btn" data-tu="vergleich">Vergleichen</button></div>`;
  document.body.append(d);
  const v = d.querySelector('video'), works = on => { v.hidden = !on; d.querySelector('.ov-geht-nicht').hidden = on; };
  let viewing = null, shownSide = 'p';
  /** Ein Video im Fenster ansehen. Zwischen Original und Ergebnis bleibt die Stelle gleich. */
  function play(x, which = 'p', spot = 0) {
    if (x.fehler) return toast('Dieses Video lässt sich nicht lesen.', true);
    if (!d.open && $('dialog[open]')) return;
    viewing = x; shownSide = x.pfad ? which : 'p';
    $('#ov-titel').textContent = $('#ov-titel').title = basename(x.p);
    d.querySelector('.seg').hidden = !x.pfad;
    d.querySelectorAll('[data-seite]').forEach(b => { b.classList.toggle('on', b.dataset.seite === shownSide); b.setAttribute('aria-pressed', b.dataset.seite === shownSide); });
    d.querySelector('[data-tu=vergleich]').hidden = !x.pfad;
    const l = shownItems(), i = l.findIndex(y => y.k === x.k);
    d.querySelector('[data-tu=zurueck]').disabled = i <= 0;
    d.querySelector('[data-tu=weiter]').disabled = i < 0 || i >= l.length - 1;
    works(true);
    v.dataset.ab = spot;
    v.src = mediaUrl(x[shownSide], `${x.g}-${x.zeit}-${shownSide}`);
    if (!d.open) d.showModal();
    v.focus();
  }
  v.addEventListener('loadedmetadata', () => { if (!v.videoWidth) return works(false); if (+v.dataset.ab > 0) v.currentTime = Math.min(+v.dataset.ab, v.duration - .1); v.play().catch(() => {}); });
  v.addEventListener('error', () => { if (v.getAttribute('src')) works(false); });
  const stopPlayer = () => { v.pause(); v.removeAttribute('src'); v.load(); }; // sonst bleibt die Datei offen und lässt sich nicht ersetzen
  d.addEventListener('close', () => { stopPlayer(); const x = viewing; viewing = null; if (x) cards.get(x.k)?.el.focus(); });
  d.addEventListener('click', ev => {
    const b = ev.target.closest('button'), l = shownItems(), i = l.findIndex(y => y.k === viewing?.k);
    if (b?.dataset.seite) return play(viewing, b.dataset.seite, v.currentTime);
    if (!b) return;
    const x = viewing;
    ({ zu: () => d.close(), zurueck: () => l[i - 1] && play(l[i - 1], shownSide), weiter: () => l[i + 1] && play(l[i + 1], shownSide), zeig: () => invoke('reveal', { path: x[shownSide] }), extern: () => invoke('open_file', { path: x[shownSide] }).catch(e => toast(e, true)), vergleich: () => { d.close(); compare(x); } })[b.dataset.tu]?.();
  });
  return { countsAs, exclusion, inBranch, subfolders, showBranch, show, paint, stale, paintFresh, process, get branch() { return branch; }, folder };
})();
