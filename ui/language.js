// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Sprache der Oberfläche. Der Quelltext (auch in Rust) bleibt deutsch; hier wird erst beim Anzeigen übersetzt.
// Wörterbuch: sprache.en.js. Neue Texte dort eintragen.
// Ein Beobachter übersetzt Texte, title, aria-label und placeholder, bevor das Fenster gezeichnet wird. Nicht angefasst wird
// alles unter translate="no" (Dateinamen, eigene Namen). Für Leinwand, Windows-Dialoge und Meldungen: Sprache.t('…').
'use strict';
const Language = (() => {
  const ATTR = ['title', 'aria-label', 'placeholder', 'label', 'aria-valuetext'], NUMBER = /\d+(?:[.,:]\d+)*/g;
  const word = new Map(), patterns = [], cache = new Map(), missing = new Set();
  const TEXT_MEMO = new WeakMap(), ATTR_MEMO = new WeakMap(); // Knoten → { de, en }: das deutsche Original zum Zurückschalten
  const squeeze = s => s.trim().replace(/\s+/g, ' ');
  let en = false, setting = 'auto', pending = [], depth = 0; // offen = Teile ohne Übersetzung beim laufenden Versuch

  // ───────── Wörterbuch lesen ─────────
  // deutsch=englisch   # = Zahl   {} = beliebiger Teil, wird mitübersetzt   {r} = beliebiger Teil, bleibt wie er ist (Namen, Pfade)
  // [bereich]deutsch=…  gilt nur in diesem Bereich (data-kontext oder Arbeitsbereich)   ohne „=“: heißt in beiden Sprachen gleich   „ = “ mit Leerzeichen gehört zum Text
  for (const line of (window.DICTIONARY_EN || '').split('\n')) {
    if (!line.trim() || line.startsWith('//')) continue;
    const i = line.search(/(?<! )=|=(?! )/), de = squeeze(i < 0 ? line : line.slice(0, i)).replace(/\\n/g, ' '), target = i < 0 ? de : line.slice(i + 1).trim().replace(/\\n/g, '\n');
    if (!/\{r?\}/.test(de) && !(de.includes('#') && /\d/.test(de))) { word.set(de, target); continue; }
    const parts = de.split(/(\{r?\}|#)/), literal = parts.filter(x => !/^(\{r?\}|#)$/.test(x));
    patterns.push({ re: new RegExp(`^${parts.map(x => x === '#' ? '(\\d+(?:[.,:]\\d+)*)' : /^\{r?\}$/.test(x) ? '([\\s\\S]*?)' : x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('')}$`),
      art: parts.filter(x => /^(\{r?\}|#)$/.test(x)), ziel: target, lang: literal.join('').length, probe: literal.sort((a, b) => b.length - a.length)[0] });
  }
  patterns.sort((a, b) => b.lang - a.lang); // das Genaueste zuerst

  /** 1.234,5 → 1,234.5; Uhrzeiten und Versionen bleiben. */
  const number = z => /^\d{1,3}(\.\d{3})+(,\d+)?$/.test(z) ? z.replace(/[.,]/g, c => c === '.' ? ',' : '.') : /^[\d:]+,\d+$/.test(z) ? z.replace(',', '.') : z;
  const UNIT = /\b(?:[KMGT]B|[kM]bit|k?Hz|MHz|fps|dB|LUFS|kbps|CQ|VMAF|min|ms|[WhspkKHQx])\b|°C?/g;
  /** Übersetzung oder null, wenn der Text unbekannt ist. */
  function search(s, area) {
    const wordFor = x => (area ? word.get(`[${area}]${x}`) : undefined) ?? word.get(x);
    let z = wordFor(s);
    if (z !== undefined) return z;
    const numbers = s.match(NUMBER);
    if (numbers) {
      const k = s.replace(NUMBER, '#');
      z = wordFor(k);
      if (z !== undefined) { let i = 0; return z.replace(/#/g, () => number(numbers[i++] ?? '')); }
      if (!/\p{L}/u.test(s.replace(NUMBER, ' ').replace(UNIT, ''))) return s.replace(NUMBER, number).replace(/(\d) %/g, '$1%'); // nur Zahlen und Einheiten
    }
    // Mehrere Zeilen oder Sätze: jeden für sich, wenn alle bekannt sind (sonst schnappt sich ein Muster zu viel)
    const sentences = s.split(/(?<=[.!?…]“?) (?=[\p{Lu}„(])/u);
    const before = pending.length;
    if (sentences.length > 1) { const l = sentences.map(x => search(x, area)); if (!l.includes(null) && pending.length === before) return l.join(' '); pending.length = before; }
    let lastResort = null; // passt, aber ein Teil darin blieb deutsch: vielleicht trifft ein anderes Muster besser
    for (const m of patterns) {
      if (!s.includes(m.probe)) continue;
      const t = m.re.exec(s);
      if (!t) continue;
      const wild = [], nr = [];
      m.art.forEach((a, i) => { const w = t[i + 1]; if (a === '#') nr.push(number(w)); else wild.push(a === '{r}' || !w ? w : translate(w, area)); });
      const out = m.ziel.replace(/\{r?\}|#/g, x => (x === '#' ? nr : wild).shift() ?? '');
      if (pending.length === before) return out;
      lastResort ||= [out, pending.splice(before)];
    }
    if (lastResort) pending.push(...lastResort[1]);
    return lastResort && lastResort[0];
  }
  function translate(text, area = '') {
    const s = squeeze(text);
    if (!s || !/[\p{L}\d]/u.test(s)) return text;
    const id = `${area}|${text}`;
    const old = cache.get(id);
    if (old) { if (depth) pending.push(...old[1]); else for (const x of old[1]) missing.add(x); return old[0]; }
    const before = pending.length;
    let out;
    depth++;
    const lines = /\S\s*\n\s*\S/.test(text) && !word.has(s);
    if (lines) out = text.trim().split(/(\s*\n\s*)/).map((x, i) => i % 2 ? x : translate(x, area)).join('');
    else out = search(s, area);
    if (!lines && (out === null || pending.length > before)) { // Aufzählungen stückweise, wenn das mehr trifft
      const separator = [/( · )/, /( \| )/, /(, )/].find(t => t.test(s)), rest = pending.splice(before);
      const list = separator && s.split(separator).map((x, i) => i % 2 ? x : translate(x, area)).join('');
      if (out === null) { out = list || null; if (!separator && /\p{L}{2}/u.test(s)) pending.push(area ? `[${area}]${s}` : s); }
      else if (separator && pending.length - before < rest.length) out = list;
      else pending.splice(before, Infinity, ...rest);
    }
    out = out === null ? text : (out.startsWith(',') ? '' : text.match(/^\s*/)[0]) + out + (out ? text.match(/\s*$/)[0] : '');
    if (cache.size > 6000) cache.clear();
    cache.set(id, [out, pending.slice(before)]);
    if (!--depth) { if (missing.size > 2000) missing.clear(); for (const x of pending) missing.add(x); pending = []; }
    return out;
  }
  /** Text für die Anzeige. Auf Deutsch kommt er unverändert zurück. */
  const t = (text, area) => en && text ? translate(String(text), area) : text;

  // ───────── Anzeige ─────────
  const areaOf = el => { const b = el.closest('[data-kontext], .ansicht'); return b ? b.dataset.kontext || b.id.replace('ansicht-', '') : ''; };
  const offLimits = el => !el || !!el.closest('[translate=no], script, style, textarea');
  function text(n) {
    const old = TEXT_MEMO.get(n), current = n.data;
    if (old && current === old.en) return;
    if (!squeeze(current) || offLimits(n.parentElement)) return;
    const p = n.parentElement;
    if (p.localName === 'option' && !p.hasAttribute('value')) p.value = squeeze(current); // der Wert darf nie an der Sprache hängen
    const next = translate(current, areaOf(p));
    TEXT_MEMO.set(n, { de: current, en: next });
    if (next !== current) n.data = next;
  }
  function translateAttr(el, a) {
    const current = el.getAttribute(a), memo = ATTR_MEMO.get(el) || {};
    if (!current || memo[a]?.en === current || el.closest('[translate=no], script, style')) return; // anders als sein Inhalt ist der Platzhalter eines Textfelds von uns
    const next = translate(current, areaOf(el));
    memo[a] = { de: current, en: next };
    ATTR_MEMO.set(el, memo);
    if (next !== current) el.setAttribute(a, next);
  }
  const SELECTOR = ATTR.map(a => `[${a}]`).join();
  function tree(n, fnText, fnAttr) {
    if (n.nodeType === 3) return fnText(n);
    if (n.nodeType !== 1) return;
    for (const el of [n, ...n.querySelectorAll(SELECTOR)]) for (const a of ATTR) if (el.hasAttribute(a)) fnAttr(el, a);
    const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) fnText(w.currentNode);
  }
  function process(list) {
    for (const m of list) {
      if (m.type === 'characterData') text(m.target);
      else if (m.type === 'attributes') translateAttr(m.target, m.attributeName);
      else for (const n of m.addedNodes) if (n.isConnected) tree(n, text, translateAttr);
    }
  }
  const observer = new MutationObserver(process);
  const revert = () => tree(document.documentElement, n => { const m = TEXT_MEMO.get(n); if (m && n.data === m.en) n.data = m.de; }, (el, a) => { const m = ATTR_MEMO.get(el)?.[a]; if (m && el.getAttribute(a) === m.en) el.setAttribute(a, m.de); });
  /** Sprache von Windows: vom Programm (sprache.rs), im Browser dessen Sprache. */
  const fromWindows = () => /^de/i.test(window.__WINDOWS_SPRACHE__ || navigator.language) ? 'de' : 'en';
  /** 'auto' (wie Windows), 'de' oder 'en'. Wirkt sofort; danach kommt das Ereignis „sprache“ am Fenster. */
  function setLanguage(next) {
    setting = ['de', 'en'].includes(next) ? next : 'auto';
    const wanted = (setting === 'auto' ? fromWindows() : setting) === 'en';
    document.documentElement.lang = wanted ? 'en' : 'de';
    if (wanted === en) return;
    if (en) { observer.disconnect(); revert(); }
    en = wanted;
    if (en) {
      tree(document.documentElement, text, translateAttr);
      observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTR });
    }
    window.dispatchEvent(new Event('language'));
  }
  /** Der deutsche Text eines Elements, egal was gerade angezeigt wird – für Vergleiche, Schlüssel und die Suche. */
  function raw(el) {
    if (!el) return '';
    if (el.nodeType === 3) { const m = TEXT_MEMO.get(el); return m && el.data === m.en ? m.de : el.data; }
    return [...el.childNodes].map(raw).join('');
  }
  const rawAttr = (el, a) => { const m = ATTR_MEMO.get(el)?.[a], w = el.getAttribute(a) || ''; return m && w === m.en ? m.de : w; };
  /** Auswahlfenster von Windows: Titel und Dateiarten in der richtigen Sprache. */
  const dialogs = d => { const by = o => o && { ...o, ...(o.title && { title: t(o.title) }), ...(o.filters && { filters: o.filters.map(f => ({ ...f, name: t(f.name) })) }) }; return { open: o => d.open(by(o)), save: o => d.save(by(o)) }; };
  return { t, set: setLanguage, raw, rawAttr, dialogs, missing, get en() { return en; }, get locale() { return en ? 'en-GB' : 'de-DE'; } };
})();
