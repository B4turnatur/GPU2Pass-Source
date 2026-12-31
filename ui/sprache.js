// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Sprache der Oberfläche. Der Quelltext (auch in Rust) bleibt deutsch; hier wird erst beim Anzeigen übersetzt.
// Wörterbuch: sprache.en.js. Neue Texte dort eintragen.
// Ein Beobachter übersetzt Texte, title, aria-label und placeholder, bevor das Fenster gezeichnet wird. Nicht angefasst wird
// alles unter translate="no" (Dateinamen, eigene Namen). Für Leinwand, Windows-Dialoge und Meldungen: Sprache.t('…').
'use strict';
const Sprache = (() => {
  const ATTR = ['title', 'aria-label', 'placeholder', 'label', 'aria-valuetext'], ZAHL = /\d+(?:[.,:]\d+)*/g;
  const wort = new Map(), muster = [], puffer = new Map(), fehlt = new Set();
  const TEXT = new WeakMap(), ATTRIBUT = new WeakMap(); // Knoten → { de, en }: das deutsche Original zum Zurückschalten
  const kurz = s => s.trim().replace(/\s+/g, ' ');
  let en = false, wahl = 'auto', offen = [], tiefe = 0; // offen = Teile ohne Übersetzung beim laufenden Versuch

  // ───────── Wörterbuch lesen ─────────
  // deutsch=englisch   # = Zahl   {} = beliebiger Teil, wird mitübersetzt   {r} = beliebiger Teil, bleibt wie er ist (Namen, Pfade)
  // [bereich]deutsch=…  gilt nur in diesem Bereich (data-kontext oder Arbeitsbereich)   ohne „=“: heißt in beiden Sprachen gleich   „ = “ mit Leerzeichen gehört zum Text
  for (const zeile of (window.SPRACHE_EN || '').split('\n')) {
    if (!zeile.trim() || zeile.startsWith('//')) continue;
    const i = zeile.search(/(?<! )=|=(?! )/), de = kurz(i < 0 ? zeile : zeile.slice(0, i)).replace(/\\n/g, ' '), ziel = i < 0 ? de : zeile.slice(i + 1).trim().replace(/\\n/g, '\n');
    if (!/\{r?\}/.test(de) && !(de.includes('#') && /\d/.test(de))) { wort.set(de, ziel); continue; }
    const teile = de.split(/(\{r?\}|#)/), fest = teile.filter(x => !/^(\{r?\}|#)$/.test(x));
    muster.push({ re: new RegExp(`^${teile.map(x => x === '#' ? '(\\d+(?:[.,:]\\d+)*)' : /^\{r?\}$/.test(x) ? '([\\s\\S]*?)' : x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('')}$`),
      art: teile.filter(x => /^(\{r?\}|#)$/.test(x)), ziel, lang: fest.join('').length, probe: fest.sort((a, b) => b.length - a.length)[0] });
  }
  muster.sort((a, b) => b.lang - a.lang); // das Genaueste zuerst

  /** 1.234,5 → 1,234.5; Uhrzeiten und Versionen bleiben. */
  const zahl = z => /^\d{1,3}(\.\d{3})+(,\d+)?$/.test(z) ? z.replace(/[.,]/g, c => c === '.' ? ',' : '.') : /^[\d:]+,\d+$/.test(z) ? z.replace(',', '.') : z;
  const EINHEIT = /\b(?:[KMGT]B|[kM]bit|k?Hz|MHz|fps|dB|LUFS|kbps|CQ|VMAF|min|ms|[WhspkKHQx])\b|°C?/g;
  /** Übersetzung oder null, wenn der Text unbekannt ist. */
  function suche(s, bereich) {
    const wortFuer = x => (bereich ? wort.get(`[${bereich}]${x}`) : undefined) ?? wort.get(x);
    let z = wortFuer(s);
    if (z !== undefined) return z;
    const zahlen = s.match(ZAHL);
    if (zahlen) {
      const k = s.replace(ZAHL, '#');
      z = wortFuer(k);
      if (z !== undefined) { let i = 0; return z.replace(/#/g, () => zahl(zahlen[i++] ?? '')); }
      if (!/\p{L}/u.test(s.replace(ZAHL, ' ').replace(EINHEIT, ''))) return s.replace(ZAHL, zahl).replace(/(\d) %/g, '$1%'); // nur Zahlen und Einheiten
    }
    // Mehrere Zeilen oder Sätze: jeden für sich, wenn alle bekannt sind (sonst schnappt sich ein Muster zu viel)
    const saetze = s.split(/(?<=[.!?…]“?) (?=[\p{Lu}„(])/u);
    const vorher = offen.length;
    if (saetze.length > 1) { const l = saetze.map(x => suche(x, bereich)); if (!l.includes(null) && offen.length === vorher) return l.join(' '); offen.length = vorher; }
    let notfalls = null; // passt, aber ein Teil darin blieb deutsch: vielleicht trifft ein anderes Muster besser
    for (const m of muster) {
      if (!s.includes(m.probe)) continue;
      const t = m.re.exec(s);
      if (!t) continue;
      const wild = [], nr = [];
      m.art.forEach((a, i) => { const w = t[i + 1]; if (a === '#') nr.push(zahl(w)); else wild.push(a === '{r}' || !w ? w : uebersetze(w, bereich)); });
      const raus = m.ziel.replace(/\{r?\}|#/g, x => (x === '#' ? nr : wild).shift() ?? '');
      if (offen.length === vorher) return raus;
      notfalls ||= [raus, offen.splice(vorher)];
    }
    if (notfalls) offen.push(...notfalls[1]);
    return notfalls && notfalls[0];
  }
  function uebersetze(text, bereich = '') {
    const s = kurz(text);
    if (!s || !/[\p{L}\d]/u.test(s)) return text;
    const id = `${bereich}|${text}`;
    const alt = puffer.get(id);
    if (alt) { if (tiefe) offen.push(...alt[1]); else for (const x of alt[1]) fehlt.add(x); return alt[0]; }
    const vorher = offen.length;
    let raus;
    tiefe++;
    const zeilen = /\S\s*\n\s*\S/.test(text) && !wort.has(s);
    if (zeilen) raus = text.trim().split(/(\s*\n\s*)/).map((x, i) => i % 2 ? x : uebersetze(x, bereich)).join('');
    else raus = suche(s, bereich);
    if (!zeilen && (raus === null || offen.length > vorher)) { // Aufzählungen stückweise, wenn das mehr trifft
      const trenner = [/( · )/, /( \| )/, /(, )/].find(t => t.test(s)), rest = offen.splice(vorher);
      const liste = trenner && s.split(trenner).map((x, i) => i % 2 ? x : uebersetze(x, bereich)).join('');
      if (raus === null) { raus = liste || null; if (!trenner && /\p{L}{2}/u.test(s)) offen.push(bereich ? `[${bereich}]${s}` : s); }
      else if (trenner && offen.length - vorher < rest.length) raus = liste;
      else offen.splice(vorher, Infinity, ...rest);
    }
    raus = raus === null ? text : (raus.startsWith(',') ? '' : text.match(/^\s*/)[0]) + raus + (raus ? text.match(/\s*$/)[0] : '');
    if (puffer.size > 6000) puffer.clear();
    puffer.set(id, [raus, offen.slice(vorher)]);
    if (!--tiefe) { if (fehlt.size > 2000) fehlt.clear(); for (const x of offen) fehlt.add(x); offen = []; }
    return raus;
  }
  /** Text für die Anzeige. Auf Deutsch kommt er unverändert zurück. */
  const t = (text, bereich) => en && text ? uebersetze(String(text), bereich) : text;

  // ───────── Anzeige ─────────
  const bereichVon = el => { const b = el.closest('[data-kontext], .ansicht'); return b ? b.dataset.kontext || b.id.replace('ansicht-', '') : ''; };
  const tabu = el => !el || !!el.closest('[translate=no], script, style, textarea');
  function text(n) {
    const alt = TEXT.get(n), jetzt = n.data;
    if (alt && jetzt === alt.en) return;
    if (!kurz(jetzt) || tabu(n.parentElement)) return;
    const p = n.parentElement;
    if (p.localName === 'option' && !p.hasAttribute('value')) p.value = kurz(jetzt); // der Wert darf nie an der Sprache hängen
    const neu = uebersetze(jetzt, bereichVon(p));
    TEXT.set(n, { de: jetzt, en: neu });
    if (neu !== jetzt) n.data = neu;
  }
  function attribut(el, a) {
    const jetzt = el.getAttribute(a), merk = ATTRIBUT.get(el) || {};
    if (!jetzt || merk[a]?.en === jetzt || el.closest('[translate=no], script, style')) return; // anders als sein Inhalt ist der Platzhalter eines Textfelds von uns
    const neu = uebersetze(jetzt, bereichVon(el));
    merk[a] = { de: jetzt, en: neu };
    ATTRIBUT.set(el, merk);
    if (neu !== jetzt) el.setAttribute(a, neu);
  }
  const AUSWAHL = ATTR.map(a => `[${a}]`).join();
  function baum(n, fnText, fnAttr) {
    if (n.nodeType === 3) return fnText(n);
    if (n.nodeType !== 1) return;
    for (const el of [n, ...n.querySelectorAll(AUSWAHL)]) for (const a of ATTR) if (el.hasAttribute(a)) fnAttr(el, a);
    const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) fnText(w.currentNode);
  }
  function verarbeite(liste) {
    for (const m of liste) {
      if (m.type === 'characterData') text(m.target);
      else if (m.type === 'attributes') attribut(m.target, m.attributeName);
      else for (const n of m.addedNodes) if (n.isConnected) baum(n, text, attribut);
    }
  }
  const waechter = new MutationObserver(verarbeite);
  const zurueck = () => baum(document.documentElement, n => { const m = TEXT.get(n); if (m && n.data === m.en) n.data = m.de; }, (el, a) => { const m = ATTRIBUT.get(el)?.[a]; if (m && el.getAttribute(a) === m.en) el.setAttribute(a, m.de); });
  /** Sprache von Windows: vom Programm (sprache.rs), im Browser dessen Sprache. */
  const vonWindows = () => /^de/i.test(window.__WINDOWS_SPRACHE__ || navigator.language) ? 'de' : 'en';
  /** 'auto' (wie Windows), 'de' oder 'en'. Wirkt sofort; danach kommt das Ereignis „sprache“ am Fenster. */
  function setze(neu) {
    wahl = ['de', 'en'].includes(neu) ? neu : 'auto';
    const soll = (wahl === 'auto' ? vonWindows() : wahl) === 'en';
    document.documentElement.lang = soll ? 'en' : 'de';
    if (soll === en) return;
    if (en) { waechter.disconnect(); zurueck(); }
    en = soll;
    if (en) {
      baum(document.documentElement, text, attribut);
      waechter.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTR });
    }
    window.dispatchEvent(new Event('sprache'));
  }
  /** Der deutsche Text eines Elements, egal was gerade angezeigt wird – für Vergleiche, Schlüssel und die Suche. */
  function roh(el) {
    if (!el) return '';
    if (el.nodeType === 3) { const m = TEXT.get(el); return m && el.data === m.en ? m.de : el.data; }
    return [...el.childNodes].map(roh).join('');
  }
  const rohAttr = (el, a) => { const m = ATTRIBUT.get(el)?.[a], w = el.getAttribute(a) || ''; return m && w === m.en ? m.de : w; };
  /** Auswahlfenster von Windows: Titel und Dateiarten in der richtigen Sprache. */
  const dialoge = d => { const um = o => o && { ...o, ...(o.title && { title: t(o.title) }), ...(o.filters && { filters: o.filters.map(f => ({ ...f, name: t(f.name) })) }) }; return { open: o => d.open(um(o)), save: o => d.save(um(o)) }; };
  return { t, englisch: text => uebersetze(String(text)), setze, roh, rohAttr, dialoge, fehlt, vonWindows, get en() { return en; }, get wahl() { return wahl; }, get ort() { return en ? 'en-GB' : 'de-DE'; },
    /** Alles Ausstehende sofort übersetzen (vor dem Messen von Breiten). */
    jetzt: () => { if (en) verarbeite(waechter.takeRecords()); } };
})();
