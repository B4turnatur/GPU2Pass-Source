// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – mehrere Originale auf einmal durch ihre Ergebnisse ersetzen: für „Verkleinern“, „Wunschgröße“ und „Überwachen“ dasselbe Fenster.
// Vorher wird jedes Paar frisch gelesen (src/liste.rs → lesen()): Was nicht zusammenpasst, ist nicht vorgewählt oder gesperrt. Ersetzt wird in src/jobs.rs → replace_original().
'use strict';
const Ersetzen = (() => {
  // Ein Paar: { orig, neu, vorher: Größe des Originals beim Encodieren, warnung: Grund, es nicht vorzuwählen }
  /** Passt das Paar noch? `o` und `n` = frisch gelesene Angaben. sperr = geht nicht, warn = geht, ist aber nicht vorgewählt, info = gut zu wissen. */
  function pruefe(x, o, n) {
    const raus = { sperr: '', warn: '', info: '' }, kurz = i => Math.min(i.width, i.height);
    if (o.fehler || n.fehler) { raus.sperr = o.fehler === 'weg' ? 'Das Original ist nicht mehr da' : n.fehler === 'weg' ? 'Das Ergebnis ist nicht mehr da' : [o.fehler, n.fehler].includes('wolke') ? 'Liegt nur online' : o.fehler ? 'Das Original ist nicht lesbar' : 'Das Ergebnis ist nicht lesbar'; return raus; }
    if (x.laeuft) { raus.sperr = 'Wird gerade verarbeitet'; return raus; }
    const a = o.info, b = n.info;
    raus.warn = x.vorher && x.vorher !== o.groesse ? 'Das Original wurde inzwischen geändert'
      : a.duration > 0 && b.duration < a.duration - Math.max(.5, a.duration * .02) ? `Nur ein Stück: ${fmtTime(b.duration, 0)} von ${fmtTime(a.duration, 0)}`
      : n.groesse >= o.groesse ? 'Das Ergebnis ist nicht kleiner' : x.warnung || '';
    const spuren = i => i.audio?.length || 0;
    raus.info = [kurz(b) < kurz(a) && `${kurz(a)}p → ${kurz(b)}p`, b.fps < a.fps - 1 && `${Math.round(a.fps)} → ${Math.round(b.fps)} fps`, spuren(b) < spuren(a) && (spuren(b) ? `${spuren(b)} statt ${spuren(a)} Tonspuren` : 'ohne Ton')].filter(Boolean).join(' · ');
    return raus;
  }
  /** Mehrere Ergebnisse zum selben Original: Nur eins kann seinen Platz bekommen, das wählt der Nutzer. */
  function doppelte(l) {
    const n = new Map();
    for (const x of l) n.set(pathKey(x.orig), (n.get(pathKey(x.orig)) || 0) + 1);
    for (const x of l) if (n.get(pathKey(x.orig)) > 1 && !x.sperr && !x.warn) x.warn = 'Davon gibt es mehrere Fassungen';
    return l;
  }

  // ───────── Fenster ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-ersetzen' });
  d.setAttribute('aria-labelledby', 'er-titel');
  document.body.append(d);
  let nr = 0, arbeitet = false;
  d.addEventListener('close', () => { nr++; });
  d.addEventListener('cancel', ev => { if (arbeitet) ev.preventDefault(); }); // mittendrin bliebe unklar, was schon ersetzt ist
  const videos = n => `${de(n, 0)} ${n === 1 ? 'Video' : 'Videos'}`, kopf = t => `<div class="dlg-head"><h2 id="er-titel">${t}</h2><button class="btn small" data-zu>Schließen</button></div>`;
  /** `liste` = Paare, `hinweis` = Satz oben, z. B. bei der Wunschgröße. `fertig(paare)` läuft danach mit allem, was ersetzt ist. */
  async function auf(liste, { hinweis = '', fertig = () => {} } = {}) {
    if ($('dialog[open]')) return;
    const paare = liste.filter(x => x.orig && x.neu && pathKey(x.orig) !== pathKey(x.neu)).map(x => ({ ...x }));
    if (!paare.length) return toast('Hier gibt es nichts zu ersetzen.');
    const mein = ++nr;
    d.innerHTML = `${kopf('Originale ersetzen')}<div class="pr-lauf"><p role="status">Die Videos werden geprüft …</p><div class="bar-prog open"><i></i></div></div>`;
    d.showModal();
    try {
      for (let i = 0; i < paare.length; i += 12) {
        const teil = paare.slice(i, i + 12), r = await modul('liste', 'lesen', { pfade: teil.flatMap(x => [x.orig, x.neu]) });
        if (mein !== nr || !d.open) return;
        teil.forEach((x, k) => { const o = r[2 * k], n = r[2 * k + 1]; const da = state.files.filter(f => pathKey(f.path) === pathKey(x.orig)).map(f => f.status); x.laeuft = da.some(s => ['running', 'queued'].includes(s)); if (da.includes('ready')) x.warnung ||= 'Steht bei „Verkleinern“ noch in der Liste'; Object.assign(x, pruefe(x, o, n), { a: o.groesse || 0, b: n.groesse || 0 }); });
        d.querySelector('.bar-prog').classList.remove('open');
        d.querySelector('.bar-prog i').style.width = `${Math.min(1, (i + 12) / paare.length) * 100}%`;
      }
    } catch (e) { d.close(); return toast(e, true); }
    doppelte(paare).forEach(x => { x.an = !x.sperr && !x.warn; });
    zeige(paare, hinweis, fertig);
  }
  const WEGE = () => [['korb', S.app.sichern ? 'In den Sicherungsordner' : 'In den Papierkorb'], ['loeschen', 'Direkt löschen']];
  function zeige(paare, hinweis, fertig) {
    let weg = 'korb', sicher = false;
    d.innerHTML = `${kopf('Originale ersetzen')}
      <p class="er-satz"></p>${hinweis ? `<p class="hint er-hinweis">${hinweis}</p>` : ''}
      <label class="er-alle"><input type="checkbox"><span>Alle</span></label>
      <div class="er-liste">${paare.map((x, i) => `<label class="er-zeile${x.sperr ? ' aus' : ''}"><input type="checkbox" data-i="${i}"${x.sperr ? ' disabled' : ''}><span><b translate="no" title="${esc(x.orig)}">${esc(basename(x.orig))}</b>${x.sperr || x.warn ? `<small class="warnt">${esc(x.sperr || x.warn)}</small>` : ''}${x.info ? `<small>${esc(x.info)}</small>` : ''}</span><em>${x.a && x.b ? `${fmtBytes(x.a)} → ${fmtBytes(x.b)}` : ''}</em></label>`).join('')}</div>
      <div class="row er-weg"><span>Die Originale</span><div class="seg tight" role="group" aria-label="Die Originale">${WEGE().map(([v, t]) => `<button type="button" data-weg="${v}">${t}</button>`).join('')}</div></div>
      ${S.app.sichern ? '' : '<p class="hint er-frei">Platz wird erst frei, wenn du den Papierkorb leerst.</p>'}
      <div class="er-rot" hidden><div class="uw-warn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3zM12 10v4.500M12 17.200v.1"/></svg><div><b>Kein Papierkorb, kein Rückgängig.</b><p>Die gewählten Originale sind danach sofort und für immer weg. Sieh dir vorher ein paar Ergebnisse an.</p></div></div>
        <label class="uw-haken"><input type="checkbox" id="er-sicher"><span>Ich habe verstanden, dass die Originale dann für immer weg sind.</span></label></div>
      <div class="dlg-foot"><button class="btn" data-zu>Abbrechen</button><button class="btn primary" data-los></button></div>`;
    const frei = paare.filter(x => !x.sperr), alle = d.querySelector('.er-alle input'), los = d.querySelector('[data-los]');
    const male = () => {
      const l = paare.filter(x => x.an), a = l.reduce((n, x) => n + x.a, 0), b = l.reduce((n, x) => n + x.b, 0);
      d.querySelector('.er-satz').innerHTML = l.length ? `<span>${videos(l.length)}: ${fmtBytes(a)} → ${fmtBytes(b)}.</span> <b>${a > b ? `Spart ${fmtBytes(a - b)}.` : ''}</b> <span>Jedes Ergebnis bekommt den Namen und Platz seines Originals.</span>` : '<span>Es ist nichts gewählt.</span>';
      paare.forEach((x, i) => { d.querySelector(`[data-i="${i}"]`).checked = !!x.an; });
      alle.checked = !!l.length && l.length === frei.length; alle.indeterminate = l.length > 0 && l.length < frei.length; alle.disabled = !frei.length;
      d.querySelectorAll('[data-weg]').forEach(x => { x.classList.toggle('on', x.dataset.weg === weg); x.setAttribute('aria-pressed', x.dataset.weg === weg); });
      d.querySelector('.er-rot').hidden = weg !== 'loeschen';
      if (d.querySelector('.er-frei')) d.querySelector('.er-frei').hidden = weg === 'loeschen';
      los.textContent = weg === 'loeschen' ? `${de(l.length, 0)} ersetzen und löschen` : `${de(l.length, 0)} ersetzen`;
      los.classList.toggle('stop', weg === 'loeschen');
      los.disabled = !l.length || weg === 'loeschen' && !sicher;
    };
    d.onchange = ev => {
      const n = ev.target, x = paare[n.dataset.i];
      if (n === alle) { const an = n.checked, da = new Set(); for (const y of frei) { y.an = an && !da.has(pathKey(y.orig)); da.add(pathKey(y.orig)); } }
      else if (x) { x.an = n.checked; if (x.an) for (const y of paare) if (y !== x && pathKey(y.orig) === pathKey(x.orig)) y.an = false; } // ein Original, ein Ergebnis
      else if (n.id === 'er-sicher') sicher = n.checked;
      male();
    };
    d.onclick = ev => {
      const b = ev.target.closest('button');
      if (b?.dataset.weg) { weg = b.dataset.weg; sicher = d.querySelector('#er-sicher').checked = false; male(); }
      if (b?.dataset.los !== undefined && !b.disabled) laufe(paare.filter(x => x.an), weg === 'loeschen', fertig);
    };
    male();
    los.focus();
  }
  d.addEventListener('click', ev => { if (ev.target.closest('[data-zu]') && !arbeitet) d.close(); });

  // ───────── Ersetzen ─────────
  async function laufe(l, endgueltig, fertig) {
    arbeitet = true;
    d.onclick = d.onchange = null;
    d.innerHTML = `<h2 id="er-titel">Originale ersetzen</h2><div class="pr-lauf"><p role="status"></p><div class="bar-prog"><i></i></div></div>`;
    const gut = [], schlecht = [];
    let frei = 0;
    for (const [i, x] of l.entries()) {
      d.querySelector('[role=status]').textContent = `${i + 1} von ${l.length} …`;
      d.querySelector('.bar-prog i').style.width = `${i / l.length * 100}%`;
      try { const p = await invoke('replace_original', { orig: x.orig, new: x.neu, permanent: endgueltig }); trageEin(x, p, endgueltig, satz(endgueltig)); gut.push(x); frei += x.a - x.b; } catch (e) {
        log(basename(x.orig), String(e));
        // Ersetzt ist es dann trotzdem, nur das alte liegt noch als Sicherung daneben
        if (String(e).startsWith('Original ersetzt, aber')) { trageEin(x, `${dirname(x.orig)}\\${stem(x.orig)}.${x.neu.split('.').pop()}`, false, String(e)); gut.push(x); }
        schlecht.push([x, firstLine(e)]);
      }
    }
    arbeitet = false;
    store(KEY_HIST, hist);
    render();
    GroesseListe.sichere(); GroesseListe.male();
    fertig(gut);
    if (schlecht.length) {
      d.innerHTML = `${kopf('Originale ersetzen')}<p class="er-satz"><span>${gut.length} von ${l.length} ersetzt.</span> <span>Diese hier haben nicht geklappt:</span></p><div class="er-liste">${schlecht.map(([x, e]) => `<div class="er-zeile"><span><b translate="no">${esc(basename(x.orig))}</b><small class="warnt">${esc(e)}</small></span></div>`).join('')}</div><div class="dlg-foot"><button class="btn primary" data-zu>Schließen</button></div>`;
      return;
    }
    d.close();
    toast(`${gut.length === 1 ? frei > 0 ? `Ein Original ersetzt, ${fmtBytes(frei)} weniger.` : 'Ein Original ersetzt.' : frei > 0 ? `${gut.length} Originale ersetzt, ${fmtBytes(frei)} weniger.` : `${gut.length} Originale ersetzt.`} ${endgueltig ? 'Die alten sind endgültig gelöscht.' : S.app.sichern ? 'Die alten liegen im Sicherungsordner.' : 'Die alten liegen im Papierkorb.'}`, false, endgueltig ? null : { label: 'Ansehen', fn: () => Originale.auf() });
  }
  const satz = weg => weg ? 'Original ersetzt – das alte wurde endgültig gelöscht.' : S.app.sichern ? 'Original ersetzt – das alte liegt im Sicherungsordner.' : 'Original ersetzt – das alte liegt im Papierkorb.';
  /** Überall nachziehen, wo dieses Paar vorkommt: Warteschlange, Wunschgröße, Protokoll der überwachten Ordner, Verlauf. */
  function trageEin(x, p, endgueltig, note) {
    const neu = pathKey(x.neu), orig = pathKey(x.orig);
    for (const f of state.files) if (f.result?.outputs?.length === 1 && pathKey(f.result.outputs[0]) === neu && pathKey(f.path) === orig) { Object.assign(f.result, { outputs: [p], replaced: true, deleted: endgueltig, note }); adopt(f, p); } else if (pathKey(f.path) === orig && f.status !== 'running') { f.off = true; adopt(f, p); } // dort liegt jetzt schon das Fertige
    for (const e of GroesseListe.alle) if (e.ergebnis && pathKey(e.ergebnis.pfad) === neu && pathKey(e.pfad) === orig) { e.ergebnis.pfad = e.pfad = p; e.info = { ...e.info, name: basename(p) }; e.ergebnis.messbar = false; e.ersetzt = true; }
    GroesseListe.umbenannt(q => q && pathKey(q) === orig ? p : q);
    for (const h of hist) if (h.o && pathKey(h.o) === neu) h.o = p;
    Ueberwacht.ersetzt(x.neu, p);
    log(basename(x.orig), note);
  }

  // ───────── „Verkleinern“ ─────────
  const paarVon = f => ({ orig: f.path, neu: f.result.outputs[0], vorher: f.result.in_bytes, warnung: /^Qualitätsgrenze /.test(f.result.note || '') ? 'Qualität in einer Szene nicht erreicht' : '' });
  const bereit = (l = state.files) => l.filter(canReplace);
  const ausListe = l => auf(bereit(l).map(paarVon));
  return { auf, pruefe, doppelte, bereit, ausListe };
})();
