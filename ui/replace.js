// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open – replace several originals by their results at once: the same window for "Shrink", "Target size" and "Watch".
// Every pair is read again first (src/liste.rs): what does not match is not preselected or locked. The replacing happens in src/jobs.rs → replace_original().
'use strict';
const Replace = (() => {
  // A pair: { orig, neu (result), vorher: size of the original when it was encoded, warnung: reason not to preselect it }
  /** Does the pair still match? `o` and `n` = details read just now. locked = does not work, warn = works but is not preselected, info = good to know. */
  function check(x, o, n) {
    const out = { locked: '', warn: '', info: '' }, short = i => Math.min(i.width, i.height);
    if (o.fehler || n.fehler) { out.locked = o.fehler === 'weg' ? 'Das Original ist nicht mehr da' : n.fehler === 'weg' ? 'Das Ergebnis ist nicht mehr da' : [o.fehler, n.fehler].includes('wolke') ? 'Liegt nur online' : o.fehler ? 'Das Original ist nicht lesbar' : 'Das Ergebnis ist nicht lesbar'; return out; }
    if (x.laeuft) { out.locked = 'Wird gerade verarbeitet'; return out; }
    const a = o.info, b = n.info;
    out.warn = x.vorher && x.vorher !== o.groesse ? 'Das Original wurde inzwischen geändert'
      : a.duration > 0 && b.duration < a.duration - Math.max(.5, a.duration * .02) ? `Nur ein Stück: ${fmtTime(b.duration, 0)} von ${fmtTime(a.duration, 0)}`
      : n.groesse >= o.groesse ? 'Das Ergebnis ist nicht kleiner' : x.warnung || '';
    const tracks = i => i.audio?.length || 0;
    out.info = [short(b) < short(a) && `${short(a)}p → ${short(b)}p`, b.fps < a.fps - 1 && `${Math.round(a.fps)} → ${Math.round(b.fps)} fps`, tracks(b) < tracks(a) && (tracks(b) ? `${tracks(b)} statt ${tracks(a)} Tonspuren` : 'ohne Ton')].filter(Boolean).join(' · ');
    return out;
  }
  /** Several results for the same original: only one can take its place, the person at the PC picks it. */
  function duplicatesOf(l) {
    const n = new Map();
    for (const x of l) n.set(pathKey(x.orig), (n.get(pathKey(x.orig)) || 0) + 1);
    for (const x of l) if (n.get(pathKey(x.orig)) > 1 && !x.locked && !x.warn) x.warn = 'Davon gibt es mehrere Fassungen';
    return l;
  }

  // ───────── Window ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-ersetzen' });
  d.setAttribute('aria-labelledby', 'er-titel');
  document.body.append(d);
  let nr = 0, working = false;
  d.addEventListener('close', () => { nr++; });
  d.addEventListener('cancel', ev => { if (working) ev.preventDefault(); }); // halfway through it would be unclear what has already been replaced
  const videos = n => `${fmtNum(n, 0)} ${n === 1 ? 'Video' : 'Videos'}`, head = t => `<div class="dlg-head"><h2 id="er-titel">${t}</h2><button class="btn small" data-zu>Schließen</button></div>`;
  /** `list` = pairs, `hinweis` = sentence at the top, for example for target size. `fertig(pairs)` runs afterwards with everything that was replaced. */
  async function open(list, { hinweis: note = '', fertig: done = () => {} } = {}) {
    if ($('dialog[open]')) return;
    const pairs = list.filter(x => x.orig && x.neu && pathKey(x.orig) !== pathKey(x.neu)).map(x => ({ ...x }));
    if (!pairs.length) return toast('Hier gibt es nichts zu ersetzen.');
    const mine = ++nr;
    d.innerHTML = `${head('Originale ersetzen')}<div class="pr-lauf"><p role="status">Die Videos werden geprüft …</p><div class="bar-prog open"><i></i></div></div>`;
    d.showModal();
    try {
      for (let i = 0; i < pairs.length; i += 12) {
        const part = pairs.slice(i, i + 12), r = await callModule('liste', 'lesen', { pfade: part.flatMap(x => [x.orig, x.neu]) });
        if (mine !== nr || !d.open) return;
        part.forEach((x, k) => { const o = r[2 * k], n = r[2 * k + 1]; const have = state.files.filter(f => pathKey(f.path) === pathKey(x.orig)).map(f => f.status); x.laeuft = have.some(s => ['running', 'queued'].includes(s)); if (have.includes('ready')) x.warnung ||= 'Steht bei „Verkleinern“ noch in der Liste'; Object.assign(x, check(x, o, n), { a: o.groesse || 0, b: n.groesse || 0 }); });
        d.querySelector('.bar-prog').classList.remove('open');
        d.querySelector('.bar-prog i').style.width = `${Math.min(1, (i + 12) / pairs.length) * 100}%`;
      }
    } catch (e) { d.close(); return toast(e, true); }
    duplicatesOf(pairs).forEach(x => { x.an = !x.locked && !x.warn; });
    show(pairs, note, done);
  }
  const WAYS = () => [['korb', S.app.sichern ? 'In den Sicherungsordner' : 'In den Papierkorb'], ['loeschen', 'Direkt löschen']];
  function show(pairs, note, done) {
    let way = 'korb', safe = false;
    d.innerHTML = `${head('Originale ersetzen')}
      <p class="er-satz"></p>${note ? `<p class="hint er-hinweis">${note}</p>` : ''}
      <label class="er-alle"><input type="checkbox"><span>Alle</span></label>
      <div class="er-liste">${pairs.map((x, i) => `<label class="er-zeile${x.locked ? ' aus' : ''}"><input type="checkbox" data-i="${i}"${x.locked ? ' disabled' : ''}><span><b translate="no" title="${esc(x.orig)}">${esc(basename(x.orig))}</b>${x.locked || x.warn ? `<small class="warnt">${esc(x.locked || x.warn)}</small>` : ''}${x.info ? `<small>${esc(x.info)}</small>` : ''}</span><em>${x.a && x.b ? `${fmtBytes(x.a)} → ${fmtBytes(x.b)}` : ''}</em></label>`).join('')}</div>
      <div class="row er-weg"><span>Die Originale</span><div class="seg tight" role="group" aria-label="Die Originale">${WAYS().map(([v, t]) => `<button type="button" data-weg="${v}">${t}</button>`).join('')}</div></div>
      ${S.app.sichern ? '' : '<p class="hint er-frei">Platz wird erst frei, wenn du den Papierkorb leerst.</p>'}
      <div class="er-rot" hidden><div class="uw-warn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3zM12 10v4.500M12 17.200v.1"/></svg><div><b>Kein Papierkorb, kein Rückgängig.</b><p>Die gewählten Originale sind danach sofort und für immer weg. Sieh dir vorher ein paar Ergebnisse an.</p></div></div>
        <label class="uw-haken"><input type="checkbox" id="er-sicher"><span>Ich habe verstanden, dass die Originale dann für immer weg sind.</span></label></div>
      <div class="dlg-foot"><button class="btn" data-zu>Abbrechen</button><button class="btn primary" data-los></button></div>`;
    const free = pairs.filter(x => !x.locked), all = d.querySelector('.er-alle input'), go = d.querySelector('[data-los]');
    const paint = () => {
      const l = pairs.filter(x => x.an), a = l.reduce((n, x) => n + x.a, 0), b = l.reduce((n, x) => n + x.b, 0);
      d.querySelector('.er-satz').innerHTML = l.length ? `<span>${videos(l.length)}: ${fmtBytes(a)} → ${fmtBytes(b)}.</span> <b>${a > b ? `Spart ${fmtBytes(a - b)}.` : ''}</b> <span>Jedes Ergebnis bekommt den Namen und Platz seines Originals.</span>` : '<span>Es ist nichts gewählt.</span>';
      pairs.forEach((x, i) => { d.querySelector(`[data-i="${i}"]`).checked = !!x.an; });
      all.checked = !!l.length && l.length === free.length; all.indeterminate = l.length > 0 && l.length < free.length; all.disabled = !free.length;
      d.querySelectorAll('[data-weg]').forEach(x => { x.classList.toggle('on', x.dataset.weg === way); x.setAttribute('aria-pressed', x.dataset.weg === way); });
      d.querySelector('.er-rot').hidden = way !== 'loeschen';
      if (d.querySelector('.er-frei')) d.querySelector('.er-frei').hidden = way === 'loeschen';
      go.textContent = way === 'loeschen' ? `${fmtNum(l.length, 0)} ersetzen und löschen` : `${fmtNum(l.length, 0)} ersetzen`;
      go.classList.toggle('stop', way === 'loeschen');
      go.disabled = !l.length || way === 'loeschen' && !safe;
    };
    d.onchange = ev => {
      const n = ev.target, x = pairs[n.dataset.i];
      if (n === all) { const on = n.checked, have = new Set(); for (const y of free) { y.an = on && !have.has(pathKey(y.orig)); have.add(pathKey(y.orig)); } }
      else if (x) { x.an = n.checked; if (x.an) for (const y of pairs) if (y !== x && pathKey(y.orig) === pathKey(x.orig)) y.an = false; } // one original, one result
      else if (n.id === 'er-sicher') safe = n.checked;
      paint();
    };
    d.onclick = ev => {
      const b = ev.target.closest('button');
      if (b?.dataset.weg) { way = b.dataset.weg; safe = d.querySelector('#er-sicher').checked = false; paint(); }
      if (b?.dataset.los !== undefined && !b.disabled) replaceAll(pairs.filter(x => x.an), way === 'loeschen', done);
    };
    paint();
    go.focus();
  }
  d.addEventListener('click', ev => { if (ev.target.closest('[data-zu]') && !working) d.close(); });

  // ───────── Replacing ─────────
  async function replaceAll(l, permanent, done) {
    working = true;
    d.onclick = d.onchange = null;
    d.innerHTML = `<h2 id="er-titel">Originale ersetzen</h2><div class="pr-lauf"><p role="status"></p><div class="bar-prog"><i></i></div></div>`;
    const good = [], bad = [];
    let free = 0;
    for (const [i, x] of l.entries()) {
      d.querySelector('[role=status]').textContent = `${i + 1} von ${l.length} …`;
      d.querySelector('.bar-prog i').style.width = `${i / l.length * 100}%`;
      try { const p = await invoke('replace_original', { orig: x.orig, new: x.neu, permanent: permanent }); enter(x, p, permanent, sentence(permanent)); good.push(x); free += x.a - x.b; } catch (e) {
        log(basename(x.orig), String(e));
        // It is replaced all the same then, only the old one still lies next to it as a backup
        if (String(e).startsWith('Original ersetzt, aber')) { enter(x, `${dirname(x.orig)}\\${stem(x.orig)}.${x.neu.split('.').pop()}`, false, String(e)); good.push(x); }
        bad.push([x, firstLine(e)]);
      }
    }
    working = false;
    store(KEY_HIST, hist);
    render();
    SizeList.save(); SizeList.paint();
    done(good);
    if (bad.length) {
      d.innerHTML = `${head('Originale ersetzen')}<p class="er-satz"><span>${good.length} von ${l.length} ersetzt.</span> <span>Diese hier haben nicht geklappt:</span></p><div class="er-liste">${bad.map(([x, e]) => `<div class="er-zeile"><span><b translate="no">${esc(basename(x.orig))}</b><small class="warnt">${esc(e)}</small></span></div>`).join('')}</div><div class="dlg-foot"><button class="btn primary" data-zu>Schließen</button></div>`;
      return;
    }
    d.close();
    toast(`${good.length === 1 ? free > 0 ? `Ein Original ersetzt, ${fmtBytes(free)} weniger.` : 'Ein Original ersetzt.' : free > 0 ? `${good.length} Originale ersetzt, ${fmtBytes(free)} weniger.` : `${good.length} Originale ersetzt.`} ${permanent ? 'Die alten sind endgültig gelöscht.' : S.app.sichern ? 'Die alten liegen im Sicherungsordner.' : 'Die alten liegen im Papierkorb.'}`, false, permanent ? null : { label: 'Ansehen', fn: () => Originals.open() });
  }
  const sentence = way => way ? 'Original ersetzt – das alte wurde endgültig gelöscht.' : S.app.sichern ? 'Original ersetzt – das alte liegt im Sicherungsordner.' : 'Original ersetzt – das alte liegt im Papierkorb.';
  /** Follow up everywhere this pair occurs: queue, target size, log of the watched folders, history. */
  function enter(x, p, permanent, note) {
    const next = pathKey(x.neu), orig = pathKey(x.orig);
    for (const f of state.files) if (f.result?.outputs?.length === 1 && pathKey(f.result.outputs[0]) === next && pathKey(f.path) === orig) { Object.assign(f.result, { outputs: [p], replaced: true, deleted: permanent, note }); adopt(f, p); } else if (pathKey(f.path) === orig && f.status !== 'running') { f.off = true; adopt(f, p); } // the finished one already lies there now
    for (const e of SizeList.all) if (e.ergebnis && pathKey(e.ergebnis.pfad) === next && pathKey(e.pfad) === orig) { e.ergebnis.pfad = e.pfad = p; e.info = { ...e.info, name: basename(p) }; e.ergebnis.messbar = false; e.ersetzt = true; }
    SizeList.renamed(q => q && pathKey(q) === orig ? p : q);
    for (const h of hist) if (h.o && pathKey(h.o) === next) h.o = p;
    Watch.onReplaced(x.neu, p);
    log(basename(x.orig), note);
  }

  // ───────── "Shrink" ─────────
  const pairOf = f => ({ orig: f.path, neu: f.result.outputs[0], vorher: f.result.in_bytes, warnung: /^Qualitätsgrenze /.test(f.result.note || '') ? 'Qualität in einer Szene nicht erreicht' : '' });
  const ready = (l = state.files) => l.filter(canReplace);
  const fromList = l => open(ready(l).map(pairOf));
  return { open, ready, fromList };
})();
