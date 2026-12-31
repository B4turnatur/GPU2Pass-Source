// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Profile verwalten (Ordner, Suche, Beschreibung, Symbol, weitergeben, vergleichen), Assistent mit drei Fragen und
// mehrere Fassungen einer Datei.
'use strict';
const Profiles = (() => {
  const KEY = 'gpu2pass.profilinfo.v1', KIND = 'GPU2Pass-Profil', STATUS = '23.12.2026';
  /** Angaben zu eigenen Profilen: Name → { ordner, text, symbol }. Getrennt gespeichert, damit das Profil selbst bleibt, wie es ist. */
  let info = isObj(load(KEY)) ? load(KEY) : {};
  const ICONS = {
    regler: 'M5 7h14M5 12h14M5 17h14M9 5v4M15 10v4M8 15v4', blatt: 'M6 4h8l4 4v12H6zM14 4v4h4', stern: 'M12 4l2.4 5 5.6.7-4.1 3.8 1.1 5.5-5-2.8-5 2.8 1.1-5.5L4 9.7 9.6 9z', kiste: 'M4 8h16v12H4zM3 4h18v4H3zM10 12h4', blitz: 'M13 3L5 14h6l-1 7 8-11h-6z',
    chat: 'M4 5h16v11H10l-5 4v-4H4z', handy: 'M8 3h8v18H8zM11 18h2', fernseher: 'M3 5h18v12H3zM8 21h8', server: 'M4 4h16v7H4zM4 13h16v7H4zM7.5 7.5h.01M7.5 16.5h.01', film: 'M4 5h16v14H4zM8 5v14M16 5v14M4 9.7h4M4 14.3h4M16 9.7h4M16 14.3h4',
    ton: AREA_ICONS.ton, bild: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4', schere: 'M6 4.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM6 14.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 8.5L20 18M8 15.5L20 6', herz: 'M12 20l-7-7a4.5 4.5 0 017-5.5 4.5 4.5 0 017 5.5z',
  };
  /** Beschreibungen der mitgelieferten. Grenzen und Formate nur mit Quelle und Stand. */
  const TEXTS = {
    'Turbo – CVVDP 9,55, nur kleiner': ['blitz', 'Schnell und klein. Wird die Datei nicht kleiner, bleibt alles beim Alten.'],
    'Turbo – VMAF 93, nur kleiner': ['blitz', 'Misst mit VMAF statt CVVDP. Etwas schneller.'],
    'Ausgewogen – CVVDP 9,65, AV1': ['regler', 'Beim normalen Ansehen kein sichtbarer Unterschied.'],
    'Archiv – CVVDP 9,7, 10 Bit': ['kiste', 'Für Aufnahmen, die bleiben sollen. Deutlich weniger Verlust, dafür größere Dateien.'],
    'Klein – CVVDP 9,4': ['regler', 'Deutlich kleiner, Unterschiede nur im direkten Vergleich.'],
    'Halbe Größe': ['regler', 'Zielt auf die Hälfte der Videospur, egal wie das Bild ist.'],
    'Kleinste Datei – langsamer': ['regler', 'Holt das Letzte heraus und braucht dafür mehr Zeit.'],
    'Zum Teilen – H.264, 1080p, MP4': ['film', 'Läuft praktisch überall.'],
    'Discord – bis 20 MB (kostenlos)': ['chat', `Grenze ohne Abo laut Discord, Stand ${STATUS}. Läuft in jedem Browser.`],
    'Discord – bis 10 MB': ['chat', 'Für Server oder Konten, bei denen noch die alte Grenze gilt.'],
    'Discord – bis 50 MB (Nitro Basic)': ['chat', `Grenze für Nitro Basic laut Discord, Stand ${STATUS}.`],
    'WhatsApp – bis 64 MB': ['chat', `Grenze für Videos laut WhatsApp-Hilfe, Stand ${STATUS}. Als Dokument gehen bis 2 GB, dann ganz ohne Umrechnen.`],
    'YouTube – beste Qualität': ['film', 'YouTube rechnet jedes Video neu um. Deshalb hier lieber groß und gut.'],
    'Handy hochkant – 9:16 (Shorts, Reels)': ['handy', 'Schneidet die Mitte heraus. Genauer geht es mit C in der Vorschau.'],
    'Fernseher – HEVC, bis 4K, MP4': ['fernseher', `Für USB-Stick oder Netzwerk. Samsung (Modelle 2024 bis 2026) und LG (webOS 5) nennen HEVC bis 4K mit 60 Bildern, Stand ${STATUS}. Ältere Geräte: „Zum Teilen“ nehmen.`],
    'iPhone und iPad – HEVC, MP4': ['handy', `Apple nennt HEVC und H.264 als Wiedergabeformate, Stand ${STATUS}.`],
    'Android – H.264, 1080p, MP4': ['handy', `H.264 muss laut Android-Doku jedes Gerät ab Android 6 abspielen, Stand ${STATUS}.`],
    'Plex – ohne Umrechnen am Server': ['server', `MP4 mit H.264 und AAC spielt Plex auf den meisten Geräten direkt ab, laut Plex-Hilfe, Stand ${STATUS}.`],
  };
  const own = name => Object.hasOwn(profiles, name);
  const infoOf = name => { const i = own(name) && Object.hasOwn(info, name) ? info[name] : {}, t = TEXTS[name]; return { ordner: String(i.ordner || ''), text: String(i.text ?? (t?.[1] || '')), symbol: ICONS[i.symbol] ? i.symbol : t?.[0] || 'regler' }; };
  function setInfo(name, x) { Object.defineProperty(info, name, { value: { ...infoOf(name), ...x }, enumerable: true, configurable: true, writable: true }); store(KEY, info); }
  const write = (name, values) => { Object.defineProperty(profiles, name, { value: values, enumerable: true, configurable: true, writable: true }); store(KEY_PROF, profiles); };
  const shareable = () => Object.keys(SHARE).filter(n => !NEEDS[n] || has(NEEDS[n]));
  /** Alle Profile in Gruppen: [{ name, eigen, namen: [] }]; eigene nach Ordner, die ohne Ordner zuerst. */
  function groups() {
    const o = new Map([['', []]]);
    for (const n of Object.keys(profiles).sort((a, b) => a.localeCompare(b, 'de', { numeric: true }))) { const k = infoOf(n).ordner; if (!o.has(k)) o.set(k, []); o.get(k).push(n); }
    return [...[...o].sort((a, b) => a[0].localeCompare(b[0], 'de')).map(([k, names]) => ({ name: k || 'Eigene', fest: !!k, namen: names })), { name: 'Mitgeliefert', namen: Object.keys(BUILTIN) }, { name: 'Geräte und Teilen', namen: shareable() }].filter(g => g.namen.length);
  }
  /** Freier Name: „Name“, „Name 2“ … */
  function freeName(name) {
    let n = name, i = 2;
    while (profileOf(n)) n = `${name} ${i++}`;
    return n;
  }

  // ───────── Weitergeben und einlesen ─────────
  const asFile = name => JSON.stringify({ programm: 'GPU2Pass', art: KIND, fassung: 1, name, ...infoOf(name), einstellungen: profileOf(name) }, null, 2);
  /** Profil aus einer Datei prüfen → { name, werte, info, gestrichen }. Was nur auf dem anderen PC gilt oder Schaden anrichten könnte, fällt weg. */
  function parseProfile(text) {
    let d;
    try { d = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { throw 'Diese Datei ist beschädigt oder kein Profil.'; }
    if (isObj(d) && d.programm === 'GPU2Pass' && (d.settings || d.profiles)) throw 'Das ist eine Datei mit allen Einstellungen. Sie lässt sich unter Einstellungen → Sichern und Technik importieren.';
    if (!isObj(d) || d.art !== KIND || !isObj(d.einstellungen)) throw 'Diese Datei ist kein Profil von GPU2Pass.';
    if (d.fassung > 1) throw 'Dieses Profil stammt aus einer neueren Fassung von GPU2Pass.';
    const values = merge(pickJobPart(d.einstellungen), d.einstellungen), dropped = [];
    if (values.out?.delete_original) { values.out.delete_original = false; dropped.push('Originale direkt löschen'); }
    if (values.out?.replace) { values.out.replace = false; dropped.push('Original ersetzen'); }
    if (values.out?.dir) { Object.assign(values.out, { dir: '', dir_mode: 'source' }); dropped.push('fester Ordner'); }
    if (values.video?.extra?.trim()) { values.video.extra = ''; dropped.push('zusätzliche Encoder-Angaben'); }
    const short = (x, n) => String(typeof x === 'string' ? x : '').replace(/[\x00-\x1f]/g, ' ').trim().slice(0, n);
    return { name: short(d.name, 60) || 'Profil', werte: values, info: { ordner: short(d.ordner, 40), text: short(d.text, 300), symbol: ICONS[d.symbol] ? d.symbol : 'regler' }, dropped };
  }
  async function passOn(name) {
    const out = await T.dialog.save({ defaultPath: `${OutputName.clean(name) || 'Profil'}.json`, filters: [{ name: 'GPU2Pass-Profil', extensions: ['json'] }] });
    if (!out) return;
    try { await invoke('write_text', { path: out, text: asFile(name) }); toast(`Gesichert: ${basename(out)}`, false, { label: 'Zeigen', fn: () => invoke('reveal', { path: out }) }); } catch (e) { toast(e, true); }
  }
  async function scan() {
    const l = [].concat(await T.dialog.open({ multiple: true, filters: [{ name: 'GPU2Pass-Profil', extensions: ['json'] }] }) || []);
    let last = '', dropped = new Set();
    for (const path of l) try {
      const p = parseProfile(await invoke('read_text', { path })), name = freeName(p.name);
      write(name, p.werte);
      setInfo(name, p.info);
      p.dropped.forEach(x => dropped.add(x));
      last = name;
    } catch (e) { toast(`${basename(path)}: ${firstLine(e)}`, true); }
    if (!last) return;
    selected = last;
    render();
    paint();
    toast(dropped.size ? `Profil „${last}“ eingelesen. Zur Sicherheit nicht übernommen: ${[...dropped].join(', ')}.` : `Profil „${last}“ eingelesen.`);
  }

  // ───────── Vergleichen ─────────
  const flatten = (o, prefix = '') => Object.entries(o || {}).flatMap(([k, v]) => isObj(v) ? flatten(v, `${prefix}${k}.`) : [[prefix + k, v]]);
  const ONLY = { smart: ['smart'], video: ['smart', 'simple'] };
  /** Unterschiede zweier Profile: [Schlüssel, a, b]. undefined = legt das Profil nicht fest. Teile, die zur Art nicht passen, zählen nicht. */
  function differences(x, y) {
    const a = new Map(flatten(profileOf(x))), b = new Map(flatten(profileOf(y))), kinds = [a.get('mode'), b.get('mode')], same = (p, q) => JSON.stringify(p) === JSON.stringify(q);
    return [...new Set([...a.keys(), ...b.keys()])].filter(k => !same(a.get(k), b.get(k)) && (!ONLY[k.split('.')[0]] || kinds.some(m => !m || ONLY[k.split('.')[0]].includes(m)))).map(k => [k, a.get(k), b.get(k)]);
  }
  /** Beschriftung und Wert so, wie sie in den Einstellungen stehen. */
  function describe(k, v) {
    const n = $(`#settings [data-k="${k}"]`), row = n?.closest('.row'), name = k === 'mode' ? 'Art' : Language.raw(row?.querySelector(':scope > span, :scope > .lbl > span')?.firstChild).trim() || Language.raw(n?.closest('.group')?.querySelector('h3')).trim();
    const value = v === undefined ? '–' : k === 'mode' ? MODES[v]?.[0] || v : typeof v === 'boolean' ? (v ? 'an' : 'aus') : OUT[k] ? OUT[k](v)
      : (n?.localName === 'select' ? Language.raw([...n.options].find(o => o.value === String(v))) : n && 'seg' in n.dataset ? Language.raw(n.querySelector(`button[data-v="${CSS.escape(String(v))}"]`)) : '') || (Array.isArray(v) ? v.join(', ') : String(v).replace('.', ',')) || 'leer';
    const unit = value !== '–' && n?.closest('.unit')?.querySelector('i')?.textContent || '';
    return [name, unit ? `${value} ${unit}` : value];
  }
  function comparison(x, y) {
    const l = differences(x, y), lines = new Map();
    let rest = 0;
    for (const [k, a, b] of l) { const [name, wa] = describe(k, a), [, wb] = describe(k, b); if (!name) { rest++; continue; } if (wa !== wb) lines.set(`${name}|${wa}|${wb}`, [name, wa, wb]); }
    return `<table class="pf-tab"><thead><tr><th></th>${[x, y].map(n => `<th${own(n) ? ' translate="no"' : ''}>${esc(n)}</th>`).join('')}</tr></thead><tbody>${[...lines.values()].map(r => `<tr><th>${esc(r[0])}</th><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join('')}</tbody></table>` +
      (!l.length ? '<p class="hint">Beide Profile stellen genau dasselbe ein.</p>' : `<p class="hint">Nur Unterschiede. „–“ heißt: Das Profil lässt diese Einstellung, wie sie ist.${rest ? ` Dazu ${rest} bei Farbe, Effekten oder Hochrechnen.` : ''}</p>`);
  }

  // ───────── Fenster ─────────
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-profile' });
  d.setAttribute('aria-labelledby', 'profile-titel');
  d.innerHTML = `<div class="dlg-head"><h2 id="profile-titel">Profile</h2><span class="spacer"></span><button class="btn small" id="pf-assi">Passendes finden …</button><button class="btn small" id="pf-ein">Einlesen …</button><button class="btn small" data-close>Schließen</button></div>
    <div class="pf"><div class="pf-links"><input type="search" id="pf-q" placeholder="Profil suchen …" spellcheck="false" aria-label="Profil suchen"><div class="pf-liste" id="pf-liste" role="listbox" aria-label="Profile"></div></div><div class="pf-rechts" id="pf-rechts"></div></div>`;
  document.body.append(d);
  let selected = '', along = '';
  const icon = s => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[s]}" fill="none"/></svg>`;
  function paintList() {
    const words = $('#pf-q').value.toLowerCase().split(/\s+/).filter(Boolean), matches = n => { const i = infoOf(n), t = `${n} ${i.text} ${i.ordner} ${own(n) ? '' : `${Language.t(n)} ${Language.t(i.text)}`}`.toLowerCase(); return words.every(w => t.includes(w)); };
    const g = groups().map(g => ({ ...g, namen: g.namen.filter(matches) })).filter(g => g.namen.length);
    $('#pf-liste').innerHTML = g.map(g => `<div class="pf-gruppe"${g.fest ? ' translate="no"' : ''}>${esc(g.name)}</div>` + g.namen.map(n => `<button role="option" data-n="${esc(n)}" aria-selected="${n === selected}">${icon(infoOf(n).symbol)}<span${own(n) ? ' translate="no"' : ''}>${esc(n)}</span>${n === state.profile ? '<em>aktiv</em>' : ''}</button>`).join('')).join('') || '<p class="hint">Nichts gefunden.</p>';
  }
  function paintRight() {
    const n = selected, box = $('#pf-rechts');
    if (!profileOf(n)) { box.innerHTML = '<p class="hint">Wähle links ein Profil.</p>'; return; }
    const i = infoOf(n), all = groups().flatMap(g => g.namen).filter(x => x !== n);
    if (!all.includes(along)) along = '';
    box.innerHTML = `<h3 class="pf-name"${own(n) ? ' translate="no"' : ''}>${esc(n)}</h3>` + (own(n)
      ? `<div class="pf-felder"><label>Name <input type="text" data-f="name" maxlength="60" spellcheck="false" value="${esc(n)}"></label><label>Ordner <input type="text" data-f="ordner" list="pf-ordner" maxlength="40" spellcheck="false" placeholder="keiner" value="${esc(i.ordner)}"></label>
          <datalist id="pf-ordner">${[...new Set(Object.keys(profiles).map(x => infoOf(x).ordner).filter(Boolean))].map(o => `<option value="${esc(o)}" translate="no"></option>`).join('')}</datalist>
          <label>Beschreibung <textarea data-f="text" rows="2" maxlength="300" placeholder="Wofür ist es gut?">${esc(i.text)}</textarea></label>
          <div class="pf-symbole" role="group" aria-label="Symbol">${Object.keys(ICONS).map(s => `<button class="icon mini${s === i.symbol ? ' on' : ''}" data-symbol="${s}" aria-label="${s}" aria-pressed="${s === i.symbol}">${icon(s)}</button>`).join('')}</div></div>`
      : `<p>${esc(i.text)}</p>`) +
      `<div class="pf-knoepfe"><button class="btn small vor" data-tu="nimm">Benutzen</button><button class="btn small" data-tu="kopie">Duplizieren</button><button class="btn small" data-tu="datei">Als Datei weitergeben …</button>${own(n) ? '<button class="btn small" data-tu="auffrischen" title="Die jetzigen Einstellungen in dieses Profil schreiben">Jetzige Einstellungen hineinschreiben</button><button class="btn small" data-tu="weg">Löschen</button>' : ''}</div>
      <div class="row pf-mit"><span>Vergleichen mit</span><select id="pf-mit" aria-label="Vergleichen mit"><option value="">–</option>${groups().map(g => `<optgroup label="${esc(g.name)}">${g.namen.filter(x => x !== n).map(x => `<option value="${esc(x)}"${x === along ? ' selected' : ''}${own(x) ? ' translate="no"' : ''}>${esc(x)}</option>`).join('')}</optgroup>`).join('')}</select></div>${along ? comparison(n, along) : ''}`;
  }
  function paint() { paintList(); paintRight(); }
  function open(name) { if ($('dialog[open]')) return; selected = profileOf(name) ? name : state.profile || Object.keys(BUILTIN)[0]; $('#pf-q').value = ''; paint(); d.showModal(); $('#pf-liste [aria-selected=true]')?.scrollIntoView({ block: 'center' }); $('#pf-q').focus(); }
  function wipe(name) {
    const old = profiles[name], i = info[name];
    delete profiles[name];
    delete info[name];
    store(KEY_PROF, profiles);
    store(KEY, info);
    if (state.profile === name) state.profile = '';
    selected = '';
    render();
    paint();
    toast(`Profil „${name}“ gelöscht.`, false, { label: 'Rückgängig', fn: () => { write(name, old); if (i) setInfo(name, i); selected = name; render(); paint(); } });
  }
  /** Regeln, überwachte Ordner und Fassungen nennen Profile beim Namen, deshalb ziehen sie mit um. */
  function renameEverywhere(old, next) {
    next = next.trim();
    if (!next || next === old) return old;
    if (profileOf(next)) { toast('So heißt schon ein anderes Profil.', true); return old; }
    const values = profiles[old], i = infoOf(old);
    delete profiles[old];
    delete info[old];
    write(next, values);
    setInfo(next, i);
    if (state.profile === old) state.profile = next;
    window.dispatchEvent(new CustomEvent('profile-renamed', { detail: { old, next } }));
    return next;
  }
  $('#pf-q').addEventListener('input', paintList);
  $('#pf-liste').addEventListener('click', ev => { const b = ev.target.closest('[data-n]'); if (b) { selected = b.dataset.n; paint(); $('#pf-liste [aria-selected=true]')?.focus(); } });
  $('#pf-liste').addEventListener('dblclick', ev => { if (ev.target.closest('[data-n]')) { d.close(); useProfile(selected); } });
  $('#pf-liste').addEventListener('keydown', ev => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[ev.key], l = [...$('#pf-liste').querySelectorAll('[data-n]')];
    if (!by) return;
    ev.preventDefault();
    l[clamp(l.indexOf(document.activeElement) + by, 0, l.length - 1)]?.click();
  });
  $('#pf-rechts').addEventListener('change', ev => {
    const f = ev.target.dataset.f, v = ev.target.value;
    if (ev.target.id === 'pf-mit') { along = v; return paintRight(); }
    if (f === 'name') selected = renameEverywhere(selected, v); else if (f) setInfo(selected, { [f]: v.trim() }); else return;
    render();
    paint();
  });
  $('#pf-rechts').addEventListener('click', ev => {
    const n = selected, sy = ev.target.closest('[data-symbol]')?.dataset.symbol, act = ev.target.closest('[data-tu]')?.dataset.tu;
    if (sy) { setInfo(n, { symbol: sy }); paint(); $(`#pf-rechts [data-symbol="${sy}"]`).focus(); }
    if (act === 'nimm') { d.close(); useProfile(n); }
    if (act === 'kopie') { const next = freeName(`${own(n) ? n : Language.t(n)} ${Language.t('Kopie')}`.slice(0, 56)), i = infoOf(n); write(next, clone(profileOf(n))); setInfo(next, { ...i, text: own(n) ? i.text : Language.t(i.text) }); selected = next; render(); paint(); $('#pf-rechts [data-f=name]').select(); }
    if (act === 'datei') passOn(n);
    if (act === 'weg') wipe(n);
    if (act === 'auffrischen') { const old = profiles[n]; write(n, pickJob(cfg())); state.profile = n; render(); paint(); toast(`Profil „${n}“ überschrieben.`, false, { label: 'Rückgängig', fn: () => { write(n, old); render(); paint(); } }); }
  });
  $('#pf-ein').onclick = scan;
  $('#pf-assi').onclick = () => { d.close(); Assistant.open(); };
  $('#profile-mehr').onclick = () => open();
  Palette.source(() => [{ group: 'Profile', text: 'Profile verwalten …', hints: 'Ordner umbenennen löschen vergleichen weitergeben exportieren', fn: () => open() }, { group: 'Profile', text: 'Profil einlesen …', hints: 'importieren Datei', fn: () => { open(); scan(); } }]);
  return { groups, setInfo, freeName, ICONS, get info() { return info; }, set info(x) { info = isObj(x) ? x : {}; store(KEY, info); } };
})();

// ───────── Assistent: drei Fragen, daraus Einstellungen mit Begründung ─────────
const Assistant = (() => {
  const PURPOSES = [
    ['platz', 'Platz sparen', 'auf meinem PC behalten'], ['archiv', 'Aufheben', 'für viele Jahre, möglichst gut'], ['discord', 'Discord', ''], ['whatsapp', 'WhatsApp', ''],
    ['youtube', 'YouTube', ''], ['fernseher', 'Fernseher', 'USB-Stick oder Netzwerk'], ['iphone', 'iPhone, iPad', ''], ['android', 'Android', ''], ['plex', 'Plex', ''],
  ];
  const QUALITY = [['hoch', 'Sehr wichtig', 'kein Unterschied zu sehen'], ['mittel', 'Normal', 'Unterschied nur im direkten Vergleich'], ['klein', 'Hauptsache klein', 'darf man etwas sehen']];
  const LIMIT = [0, 10, 20, 50, 64, 100];
  const MB_FROM = { discord: 20, whatsapp: 64 };
  const answers = { wofuer: 'platz', guete: 'mittel', mb: 0 };
  /** Größte Bildhöhe, die bei so viel Datenrate noch ordentlich aussieht. Faustregel: Bits je Bildpunkt, sparsame Formate brauchen weniger. */
  function heightFor(kbit, info, fps, codec, quality) {
    const shortSide = Math.min(info.width, info.height) || 1080, form = Math.max(info.width, info.height) / shortSide || 16 / 9, bpp = { h264: .06, hevc: .04, av1: .032 }[codec] * { hoch: 1.4, mittel: 1, klein: .7 }[quality];
    return [2160, 1440, 1080, 720, 480, 360].find(h => h <= Math.max(360, shortSide) && kbit * 1000 / (h * h * form * fps) >= bpp) || 0;
  }
  /** Reine Rechnung → { teil: Einstellungen, gruende: [], warnung }. `info` = Eckdaten der längsten Datei oder null. */
  function recommend({ wofuer: purpose, guete: quality, mb }, info, works = codecFor) {
    const g = [], everywhere = ['discord', 'whatsapp', 'android', 'plex'].includes(purpose), codec = everywhere ? 'h264' : ['fernseher', 'iphone'].includes(purpose) ? works('hevc') : purpose === 'youtube' ? 'h264' : works('av1');
    const mp4 = !['platz', 'archiv'].includes(purpose), CODEC_NAMES = { av1: 'AV1', hevc: 'HEVC', h264: 'H.264' };
    g.push({ platz: `${CODEC_NAMES[codec]} macht die kleinsten Dateien, die deine Karte kann.`, archiv: `${CODEC_NAMES[codec]} mit 10 Bit: klein und ohne Streifen in Farbverläufen.`, discord: 'H.264 in MP4 läuft in jedem Browser und auf jedem Handy.', whatsapp: 'H.264 in MP4 ist das Format, das WhatsApp ohne Umweg abspielt.',
      youtube: 'YouTube rechnet selbst noch einmal um. Je besser die Vorlage, desto besser das Ergebnis.', fernseher: 'Samsung und LG nennen HEVC bis 4K als passendes Format.', iphone: 'Apple nennt HEVC als Wiedergabeformat, das spart gegenüber H.264 viel Platz.', android: 'H.264 muss jedes Android-Gerät abspielen können.', plex: 'H.264 mit AAC in MP4 muss Plex auf den meisten Geräten nicht umrechnen.' }[purpose]);
    const settings_ = { video: { codec, ten_bit: purpose === 'archiv' && codec !== 'h264' ? 'an' : 'auto', uhq: false, extra: '', scale_h: 0, fps: 0, preset: 6, speed: 1 }, audio: mp4 ? { mode: 'aac', bitrate_k: 160 } : { mode: 'copy' }, out: { container: mp4 ? 'mp4' : 'mkv', faststart: true, replace: false, only_smaller: purpose === 'platz' } };
    let warning = '';
    const portrait = !!info && info.height > info.width, lines = h => portrait ? Math.round(h * info.height / info.width / 2) * 2 : h; // scale_h ist die Höhe, „720p“ meint die kurze Seite
    if (mb > 0) {
      const target = Math.max(1, Math.floor(mb * .95 * 10) / 10), audio = ['discord', 'whatsapp'].includes(purpose) && mb <= 20 ? 96 : 128;
      Object.assign(settings_, { mode: 'simple' });
      Object.assign(settings_.video, { rc: 'size', size_mb: target });
      Object.assign(settings_.audio, { mode: 'aac', bitrate_k: audio, mix: true, stereo: true });
      g.push(`Die Bitrate richtet sich nach der Länge, damit die Datei unter ${fmtNum(mb, 0)} MB bleibt. Etwas Abstand zur Grenze ist eingerechnet.`);
      if (info?.duration > 1) {
        const kbit = target * 8388.608 / info.duration - audio, full = info.fps || 30, h60 = heightFor(kbit, info, full, codec, quality), h30 = heightFor(kbit, info, Math.min(30, full), codec, quality), shortSide = Math.min(info.width, info.height);
        const less = full > 31 && h60 < Math.min(720, shortSide), h = less ? h30 : h60;
        if (h && h < shortSide) settings_.video.scale_h = lines(h);
        if (less) settings_.video.fps = 30;
        if (!h) { settings_.video.scale_h = lines(360); if (full > 31) settings_.video.fps = 30; warning = `Bei ${fmtTime(info.duration, 0)} Länge wird das Bild unter ${fmtNum(mb, 0)} MB sichtbar schlecht. Schneide es kürzer oder nimm eine höhere Grenze.`; }
        else g.push(h < shortSide || less ? `Bei ${fmtTime(info.duration, 0)} Länge reicht der Platz für ${h}p${less ? ' mit 30 Bildern' : ''}. Kleiner und scharf sieht besser aus als groß und matschig.` : 'Die Auflösung kann so bleiben, der Platz reicht.');
      } else { settings_.video.scale_h = 720; g.push('Ohne Datei in der Liste ist die Länge unbekannt, deshalb 720p.'); }
      return { teil: settings_, reasons: g, warnung: warning };
    }
    if (purpose === 'youtube') Object.assign(settings_.audio, { bitrate_k: 320, mix: true });
    const cvvdp = purpose === 'youtube' ? { hoch: 9.75, mittel: 9.7, klein: 9.6 }[quality] : purpose === 'archiv' ? { hoch: 9.7, mittel: 9.65, klein: 9.55 }[quality] : { hoch: 9.65, mittel: 9.55, klein: 9.35 }[quality];
    Object.assign(settings_, { mode: 'smart', smart: { target: 'vmaf', cvvdp, metric: 'cvvdp', adaptive: true, turbo: true, rc: 'cq', refine: 1, floor_drop: 0, tol_low: .5, tol_high: 1.5 } });
    g.push(`Zielqualität CVVDP ${fmtNum(cvvdp, 2)}: ${{ hoch: 'Beim normalen Ansehen siehst du keinen Unterschied.', mittel: 'Unterschiede gibt es höchstens im direkten Vergleich.', klein: 'Etwas Verlust ist sichtbar, dafür wird es deutlich kleiner.' }[quality]}`);
    if (purpose === 'android') { settings_.video.scale_h = lines(1080); g.push('1080p reicht für ein Handy, größere Bilder schafft nicht jedes Gerät.'); }
    if (purpose === 'fernseher') { settings_.video.scale_h = portrait ? 0 : 2160; g.push('Größer als 4K können die meisten Fernseher nicht.'); }
    if (purpose === 'platz') g.push('Wird eine Datei nicht kleiner, wird das Ergebnis verworfen.');
    return { teil: settings_, reasons: g, warnung: warning };
  }

  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-assistent' });
  d.setAttribute('aria-labelledby', 'assi-titel');
  document.body.append(d);
  const SIGNS = { platz: AREA_ICONS.video, ...Object.fromEntries(Object.entries({ archiv: 'kiste', discord: 'chat', whatsapp: 'chat', youtube: 'film', fernseher: 'fernseher', iphone: 'handy', android: 'handy', plex: 'server' }).map(([k, s]) => [k, Profiles.ICONS[s]])) };
  const button = (k, v, text, small, on = String(answers[k]) === String(v)) => `<button data-k="${k}" data-v="${v}" class="${on ? 'on' : ''}" aria-pressed="${on}">${SIGNS[v] ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${SIGNS[v]}" fill="none"/></svg>` : ''}<b>${text}</b>${small ? `<span>${small}</span>` : ''}</button>`;
  /** Eckdaten der längsten offenen Datei, Breite und Höhe so, wie das Ergebnis steht (gedreht, zugeschnitten). */
  const longest = () => state.files.filter(f => !f.off && f.status !== 'done').map(f => { const [width, height] = outDims(f, geoFor(f, S)); return { fps: f.info.fps, width, height, duration: keptLen(f) }; }).sort((a, b) => b.duration - a.duration)[0] || null;
  let advice = null;
  function paint() {
    advice = recommend(answers, longest());
    const nitro = answers.wofuer === 'discord' ? '<p class="hint">Discord: 20 MB ohne Abo, 50 MB mit Nitro Basic (Stand 23.12.2026).</p>' : answers.wofuer === 'whatsapp' ? '<p class="hint">WhatsApp: 64 MB als Video, 2 GB als Dokument (Stand 23.12.2026).</p>' : '';
    d.innerHTML = `<div class="dlg-head"><h2 id="assi-titel">Passende Einstellungen finden</h2><button class="btn small" data-close>Schließen</button></div>
      <div class="assi"><h3>Wofür ist das Video?</h3><div class="assi-wahl drei">${PURPOSES.map(([v, t, k]) => button('wofuer', v, t, k)).join('')}</div>
      <h3>Wie wichtig ist dir das Bild?</h3><div class="assi-wahl drei">${QUALITY.map(([v, t, k]) => button('guete', v, t, k)).join('')}</div>
      <h3>Gibt es eine Höchstgröße?</h3><div class="assi-mb"><div class="seg tight" role="group" aria-label="Gibt es eine Höchstgröße?">${LIMIT.map(v => `<button data-k="mb" data-v="${v}" class="${answers.mb === v ? 'on' : ''}" aria-pressed="${answers.mb === v}">${v ? `${v} MB` : 'Nein'}</button>`).join('')}</div><label class="unit"><input type="number" id="assi-mb" min="1" max="100000" step="1" value="${answers.mb && !LIMIT.includes(answers.mb) ? answers.mb : ''}" placeholder="andere" aria-label="Andere Höchstgröße in MB"><i>MB</i></label></div>${nitro}
      <div class="assi-rat" role="status"><h3>Mein Vorschlag</h3><p class="assi-kurz">${esc(short(advice.teil))}</p><ul>${advice.reasons.map(x => `<li>${esc(x)}</li>`).join('')}</ul>${advice.warnung ? `<p class="hint warnt">${esc(advice.warnung)}</p>` : ''}</div></div>
      <div class="dlg-foot"><button class="btn" data-sichern>Als Profil sichern</button><button class="btn primary" data-nimm>Übernehmen</button></div>`;
  }
  /** Der Vorschlag in einer Zeile, wie in der Fußleiste. */
  function short(t) {
    const v = t.video;
    return [MODES[t.mode][0], { av1: 'AV1', hevc: 'HEVC', h264: 'H.264' }[v.codec], t.mode === 'smart' ? `Qualität CVVDP ${fmtNum(t.smart.cvvdp, 2)}` : v.rc === 'size' ? `höchstens ${fmtNum(v.size_mb, v.size_mb % 1 ? 1 : 0)} MB` : `CQ ${v.cq}`, v.scale_h ? `max. ${v.scale_h}p` : '', v.fps ? `${v.fps} fps` : '', v.ten_bit === 'an' ? '10 Bit' : '', t.out.container.toUpperCase()].filter(Boolean).join(' · ');
  }
  d.addEventListener('click', ev => {
    if (ev.target.closest('[data-close]')) return d.close();
    const b = ev.target.closest('[data-k]');
    if (b) {
      const { k, v } = b.dataset;
      answers[k] = k === 'mb' ? +v : v;
      if (k === 'wofuer') answers.mb = MB_FROM[v] || 0;
      paint();
      return d.querySelector(`[data-k="${k}"][data-v="${v}"]`).focus();
    }
    if (ev.target.closest('[data-nimm]')) { d.close(); take(); }
    if (ev.target.closest('[data-sichern]')) {
      const t = PURPOSES.find(w => w[0] === answers.wofuer)[1], name = Profiles.freeName(`${Language.t(t)}${answers.mb ? ` ${answers.mb} MB` : ''}`);
      take(true);
      Object.defineProperty(profiles, name, { value: pickJob(cfg()), enumerable: true, configurable: true, writable: true });
      store(KEY_PROF, profiles);
      Profiles.setInfo(name, { text: advice.reasons.map(x => Language.t(x)).join(' ').slice(0, 300), symbol: { discord: 'chat', whatsapp: 'chat', youtube: 'film', fernseher: 'fernseher', iphone: 'handy', android: 'handy', plex: 'server', archiv: 'kiste' }[answers.wofuer] || 'regler' });
      state.profile = name;
      render();
      d.close();
      toast(`Profil „${name}“ gesichert.`);
    }
  });
  d.addEventListener('change', ev => { if (ev.target.id === 'assi-mb') { answers.mb = clamp(Math.round(+ev.target.value) || 0, 0, 100000); paint(); } });
  function take(quiet) {
    showArea('video');
    assign(cfg(), merge(pickJobPart(advice.teil), advice.teil));
    state.profile = '';
    settingsChanged();
    if (!quiet) toast(state.files.length ? 'Übernommen. Mit „Start“ geht es los.' : 'Übernommen. Jetzt noch Videos auswählen.', false, state.files.length ? null : { label: 'Videos auswählen', fn: () => $('#btn-add').click() });
  }
  function open(target) { if ($('dialog[open]')) return; if (target) { answers.wofuer = target; answers.mb = MB_FROM[target] || 0; } paint(); d.showModal(); }
  Palette.source(() => [{ group: 'Profile', text: 'Passende Einstellungen finden …', hints: 'Assistent Hilfe Anfänger wofür Discord WhatsApp Fernseher', fn: () => open() }]);
  return { open };
})();

// ───────── Mehrere Fassungen einer Datei, z. B. Archiv und Discord ─────────
// Jede Fassung ist eine eigene Zeile der Liste mit eigenen Einstellungen. Solange es mehrere gibt, wird das Original nie ersetzt (app.js → buildJob).
const Versions = (() => {
  const KEY = 'gpu2pass.fassungen.v1', siblings = f => state.files.filter(x => x !== f && pathKey(x.path) === pathKey(f.path));
  let recent = (Array.isArray(load(KEY)) ? load(KEY) : []).filter(x => typeof x === 'string'), target = [];
  /** Kurzer Zusatz für den Dateinamen: „Discord – bis 20 MB“ → „.discord-20mb“. */
  const tagOf = n => `.${OutputName.clean(n.replace(/\([^)]*\)/g, '').replace(/ [–-] bis (\d+) MB/, ' $1mb').replace(/ [–-] .*/, '')).trim().toLowerCase().replace(/[\s_.,]+/g, '-').slice(0, 40)}`;
  /** Verschiedene Zusätze, auch wenn zwei Profile gleich anfangen. */
  function tagsOf(names) { const have = new Set(); return names.map(n => { let k = tagOf(n), i = 2; while (have.has(k)) k = `${tagOf(n)}-${i++}`; have.add(k); return k; }); }
  function settingsOf(name, suffix) {
    // Mitgelieferte Profile nennen nur einen Teil. Der Rest kommt aus den Vorgaben, sonst bekäme „Archiv“ den Ton der gerade eingestellten Discord-Fassung
    const set = profileOf(name), C = clone(JOB_DEFAULTS);
    for (const k of ['dir_mode', 'dir', 'keep_tree', 'on_exists', 'keep_time']) C.out[k] = S.out[k];
    assign(C, merge(pickJobPart(set), set));
    Object.assign(C.out, { replace: false, delete_original: false, suffix: suffix });
    if (C.mode === 'join') C.mode = 'smart';
    return C;
  }
  /** Erste Fassung kommt in die vorhandene Zeile, die übrigen direkt darunter. Ein Schritt für Rückgängig. */
  function place(files, names) {
    const tags = tagsOf(names), next = [];
    markJobs('Mehrere Fassungen angelegt', files, f => {
      f.custom = settingsOf(names[0], tags[0]);
      f.fassung = names[0];
      touched(f);
    });
    for (const f of files) {
      const have = names.slice(1).map((n, i) => ({ id: 'f' + (++seq), path: f.path, root: f.root, info: f.info, status: working() ? 'queued' : 'ready', segs: clone(f.segs), act: f.act, custom: settingsOf(n, tags[i + 1]), off: false, geo: clone(f.geo), keys: f.keys, proxy: f.proxy,
        prog: null, result: null, error: '', view: null, poster: f.poster, thumbs: f.thumbs, wave: f.wave, aufnahme: f.aufnahme, fassung: n, farbe: f.farbe }));
      state.files.splice(state.files.indexOf(f) + 1, 0, ...have);
      next.push(...have);
    }
    const step = steps.undo.at(-1);
    next.forEach(f => step.drop.add(f));
    render();
    return next;
  }
  const d = Object.assign(document.createElement('dialog'), { className: 'dlg wide', id: 'dlg-fassungen' });
  d.setAttribute('aria-labelledby', 'fassungen-titel');
  document.body.append(d);
  const selected = () => [...d.querySelectorAll('input:checked')].map(n => n.value);
  function note() {
    const l = selected(), tags = tagsOf(l), f = target[0];
    d.querySelector('#fassungen-was').innerHTML = l.length < 2 ? 'Wähle mindestens zwei Profile.' : `<b translate="no">${esc(basename(f.path))}</b> wird zu: ${l.map((n, i) => `<span translate="no">${esc(`${stem(f.path)}${tags[i]}.${extOf(settingsOf(n, ''))}`)}</span>`).join(', ')}`;
    d.querySelector('[data-los]').disabled = l.length < 2;
  }
  function open(files) {
    if ($('dialog[open]')) return;
    if (S.mode === 'join') return toast('Beim Zusammenfügen geht das nicht.');
    target = files.filter(f => !['running', 'queued', 'done'].includes(f.status) && !siblings(f).length);
    if (!target.length) return toast('Hier geht das nicht: Die Dateien laufen gerade, sind fertig oder haben schon mehrere Fassungen.');
    d.innerHTML = `<h2 id="fassungen-titel">Mehrere Fassungen</h2><p>${target.length === 1 ? 'Aus der Datei' : `Aus jeder der ${target.length} Dateien`} entstehen mehrere Ergebnisse, jedes mit einem eigenen Profil. Schnitt und Zuschnitt gelten für alle. Das Original bleibt immer erhalten.</p>
      <div class="fassung-liste">${Profiles.groups().map(g => `<div class="pf-gruppe"${g.fest ? ' translate="no"' : ''}>${esc(g.name)}</div>${g.namen.map(n => `<label class="track"><input type="checkbox" value="${esc(n)}"${recent.includes(n) ? ' checked' : ''}><span${Object.hasOwn(profiles, n) ? ' translate="no"' : ''}>${esc(n)}</span></label>`).join('')}`).join('')}</div>
      <p class="hint" id="fassungen-was"></p><div class="dlg-foot"><button class="btn" data-zu>Abbrechen</button><button class="btn primary" data-los>Anlegen</button></div>`;
    note();
    d.showModal();
  }
  d.addEventListener('change', note);
  d.addEventListener('click', ev => {
    if (ev.target.closest('[data-zu]')) d.close();
    if (!ev.target.closest('[data-los]')) return;
    recent = selected();
    store(KEY, recent);
    d.close();
    const l = target.filter(f => state.files.includes(f)), n = place(l, recent).length;
    if (n) toast(`${recent.length} Fassungen je Datei angelegt.`, false, { label: 'Rückgängig', fn: undo });
  });
  /** Schnitt, Zuschnitt und Drehung dieser Zeile auf die anderen Fassungen derselben Datei übertragen. */
  function cutAlike(f) {
    const l = siblings(f).filter(x => x.status !== 'running');
    mark('Schnitt auf alle Fassungen übertragen');
    for (const x of l) { x.segs = clone(f.segs); x.act = f.act; x.geo = clone(f.geo); touched(x); }
    render();
    toast('Schnitt und Zuschnitt gelten jetzt für alle Fassungen.', false, { label: 'Rückgängig', fn: undo });
  }
  const badge = f => f.fassung && f.custom ? `<span class="q-tag q-regel" title="${esc(`Eigene Fassung mit dem Profil „${f.fassung}“`)}"><b>Fassung</b> <span${Object.hasOwn(profiles, f.fassung) ? ' translate="no"' : ''}>${esc(f.fassung.replace(/ [–-] .*/, ''))}</span></span>` : '';
  const chosen = () => many() ? picked() : cur() ? [cur()] : [];
  Palette.source(() => chosen().length ? [{ group: 'Warteschlange', text: 'Mehrere Fassungen …', hints: 'Archiv und Discord zwei Ergebnisse Profile', fn: () => open(chosen()) }] : []);
  return { badge, siblings, fileEntries: f => [{ label: 'Mehrere Fassungen …', off: S.mode === 'join' || ['running', 'queued', 'done'].includes(f.status) || !!siblings(f).length, fn: () => open([f]) }, siblings(f).length > 0 && { label: 'Schnitt auf alle Fassungen übertragen', fn: () => cutAlike(f) }],
    selectionEntries: () => [{ label: 'Mehrere Fassungen …', off: S.mode === 'join', fn: () => open(picked()) }] };
})();
