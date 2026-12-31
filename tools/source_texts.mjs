// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// Reads all pieces of text from JS, HTML and Rust, without packages. A value that is filled in shows up as {}.
import fs from 'node:fs';
import path from 'node:path';

const KEYWORD = /\b(return|typeof|case|in|of|delete|void|throw|new|else|do|yield|await)$/;
/** All strings of a piece of JS: [{ text, pos }] */
export function fromJs(q) {
  const out = [];
  let i = 0;
  const escape = () => { // after the backslash
    const c = q[i++];
    if ('ntr0'.includes(c)) return { n: '\n', t: '\t', r: '\r', 0: '\0' }[c];
    if (c === 'x') { i += 2; return String.fromCharCode(parseInt(q.slice(i - 2, i), 16)); }
    if (c === 'u') { if (q[i] === '{') { const e = q.indexOf('}', i), s = String.fromCodePoint(parseInt(q.slice(i + 1, e), 16)); i = e + 1; return s; } i += 4; return String.fromCharCode(parseInt(q.slice(i - 4, i), 16)); }
    return c === '\n' ? '' : c;
  };
  function code(nested) { // nested = up to the closing brace
    let depth = 0, before = '';
    while (i < q.length) {
      const c = q[i];
      if (c === '/' && q[i + 1] === '/') { while (i < q.length && q[i] !== '\n') i++; continue; }
      if (c === '/' && q[i + 1] === '*') { i = q.indexOf('*/', i) + 2; continue; }
      if (c === "'" || c === '"') { const pos = i++; let s = ''; while (q[i] !== c) { if (q[i] === '\\') { i++; s += escape(); } else s += q[i++]; } i++; out.push({ text: s, pos }); before = 'x'; continue; }
      if (c === '`') { template(); before = 'x'; continue; }
      if (c === '/' && (!before || !/[\w$)\]}]$/.test(before) || KEYWORD.test(before))) { // regular expression
        i++;
        for (let set = false; q[i] !== '/' || set; i++) { if (q[i] === '\\') i++; else if (q[i] === '[') set = true; else if (q[i] === ']') set = false; }
        i++;
        while (/\w/.test(q[i])) i++;
        before = 'x';
        continue;
      }
      if (c === '{') depth++;
      if (c === '}') { if (!depth && nested) { i++; return; } depth--; }
      if (!/\s/.test(c)) before = (before + c).slice(-12);
      i++;
    }
  }
  function template() {
    const pos = i++;
    let s = '';
    while (q[i] !== '`') {
      if (q[i] === '\\') { i++; s += escape(); } else if (q[i] === '$' && q[i + 1] === '{') { i += 2; s += '{}'; code(true); } else s += q[i++];
    }
    i++;
    out.push({ text: s, pos });
  }
  code(false);
  return out;
}
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0' };
const entities = s => s.replace(/&(amp|lt|gt|quot|nbsp);/g, (_, n) => ENTITY[n]);
/** What can be read in a piece of HTML: texts between the tags, and the attributes that are shown. */
export function fromHtml(s) {
  s = s.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)[\s\S]*?<\/\1>/g, '');
  return [...[...s.matchAll(/(?:^|[\s"}])(?:title|aria-label|placeholder|label|alt)="([^"]*)"/g)].map(m => m[1]), ...s.split(/<\/?[a-zA-Z](?:"[^"]*"|[^">])*>/)].map(entities);
}
/** Strings from Rust, without comments and tests. */
export function fromRust(q) {
  const tests = q.search(/#\[cfg\(test\)\]\s*(pub )?mod /), end = tests < 0 ? q.length : tests, out = [];
  for (let i = 0; i < end;) {
    if (q.startsWith('//', i)) { i = q.indexOf('\n', i); if (i < 0) break; continue; }
    if (q.startsWith('/*', i)) { i = q.indexOf('*/', i) + 2; continue; }
    const raw = /^b?r(#*)"/.exec(q.slice(i, i + 6));
    if (raw && !/\w/.test(q[i - 1] || '')) { const a = i + raw[0].length, e = q.indexOf(`"${raw[1]}`, a); out.push({ text: q.slice(a, e), pos: i }); i = e + 1 + raw[1].length; continue; }
    if (q[i] === "'") { const m = /^'(\\.[^']*|[^\\'])'/.exec(q.slice(i, i + 12)); i += m ? m[0].length : 1; continue; }
    if (q[i] !== '"') { i++; continue; }
    const pos = i++;
    let s = '';
    while (q[i] !== '"') {
      if (q[i] !== '\\') { s += q[i++]; continue; }
      const c = q[i + 1];
      i += 2;
      if (c === '\n' || c === '\r') while (/\s/.test(q[i])) i++;
      else if (c === 'u') { const e = q.indexOf('}', i); s += String.fromCodePoint(parseInt(q.slice(i + 1, e), 16)); i = e + 1; }
      else s += { n: '\n', t: '\t', r: '\r', 0: '\0' }[c] ?? c;
    }
    i++;
    out.push({ text: s.replace(/\{\{|\}\}/g, m => m === '{{' ? '\u0001' : '\u0002').replace(/\{[^{}]*\}/g, '{}').replace(/\u0001/g, '{').replace(/\u0002/g, '}'), pos });
  }
  return out;
}
export const filesIn = (dir, ending) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => d.isDirectory() ? filesIn(path.join(dir, d.name), ending) : ending.test(d.name) ? [path.join(dir, d.name)] : []);
/** Every text of window and program: [{ text, file, line, rust }], not filtered yet. */
export function allTexts(root) {
  const out = [];
  for (const dir of ['ui', 'src']) for (const f of filesIn(path.join(root, dir), /\.(js|html|rs)$/)) {
    const file = path.relative(root, f).replace(/\\/g, '/'), rust = f.endsWith('.rs');
    if (/^ui\/(lang\/|language\.js)/.test(file)) continue;
    const q = fs.readFileSync(f, 'utf8');
    if (f.endsWith('.html')) { for (const text of fromHtml(q)) out.push({ text, file, line: 0, rust }); continue; }
    for (const { text, pos } of rust ? fromRust(q) : fromJs(q)) {
      const line = q.slice(0, pos).split('\n').length;
      for (const t of !rust && /<\/?[a-z][^<]*>|<[a-z]+ /i.test(text) ? fromHtml(text) : [text]) out.push({ text: t, file, line, rust });
    }
  }
  return out;
}
