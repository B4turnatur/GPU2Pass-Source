// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// Looks for names in the window that don't exist anywhere (renamed or removed, a call forgotten), buttons without a function and commands that Rust doesn't know:
//   node --expose-internals tools/check_names.cjs
// Uses the acorn that is part of Node, so no package is needed. Fails if something is found.
'use strict';
const fs = require('fs'), path = require('path');
const { parse } = require('internal/deps/acorn/acorn/dist/acorn');
const root = path.join(__dirname, '..'), ui = path.join(root, 'ui'), read = f => fs.readFileSync(path.join(ui, f), 'utf8');
const html = read('index.html'), files = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(f => !f.startsWith('lang/'));
const BROWSER = `window document navigator location localStorage console setTimeout clearTimeout setInterval clearInterval requestAnimationFrame cancelAnimationFrame queueMicrotask structuredClone performance matchMedia
  getComputedStyle getSelection addEventListener removeEventListener dispatchEvent innerWidth innerHeight devicePixelRatio crypto globalThis arguments undefined NaN Infinity isNaN isFinite parseInt parseFloat
  encodeURIComponent decodeURIComponent btoa atob Object Array String Number Boolean Symbol BigInt Math Date RegExp Error TypeError RangeError Promise Map Set WeakMap WeakSet WeakRef Proxy Reflect JSON Intl ArrayBuffer DataView
  Int8Array Uint8Array Uint8ClampedArray Int16Array Uint16Array Int32Array Uint32Array Float32Array Float64Array TextEncoder TextDecoder URL Blob File FileReader Image Audio Option Event CustomEvent MouseEvent PointerEvent
  KeyboardEvent Node NodeFilter Element HTMLElement HTMLInputElement HTMLVideoElement MutationObserver ResizeObserver IntersectionObserver AbortController CSS DOMRect DOMMatrix Path2D ImageData OffscreenCanvas AudioContext
  SyntaxError fetch createImageBitmap`.split(/\s+/);

const trees = files.map(file => ({ file, tree: parse(read(file), { ecmaVersion: 'latest', locations: true, sourceType: 'script' }) }));
const children = n => Object.entries(n).flatMap(([k, v]) => k === 'loc' ? [] : Array.isArray(v) ? v.filter(x => x && typeof x.type === 'string') : v && typeof v.type === 'string' ? [v] : []);
const isFunction = n => /Function/.test(n.type);
/** Names in a pattern like `{ a, b: [c = 1, ...d] }`. */
function pattern(n, out) {
  if (!n) return;
  if (n.type === 'Identifier') out.add(n.name);
  else if (n.type === 'ObjectPattern') n.properties.forEach(p => pattern(p.type === 'RestElement' ? p.argument : p.value, out));
  else if (n.type === 'ArrayPattern') n.elements.forEach(e => pattern(e, out));
  else if (n.type === 'AssignmentPattern') pattern(n.left, out);
  else if (n.type === 'RestElement') pattern(n.argument, out);
}
/** What counts in exactly this block, `var` also from inner blocks. */
function declared(body, out = new Set(), inside = false) {
  for (const n of body) {
    if (n.type === 'VariableDeclaration') { if (!inside || n.kind === 'var') n.declarations.forEach(d => pattern(d.id, out)); }
    else if (/^(Function|Class)Declaration$/.test(n.type) && n.id && !inside) out.add(n.id.name);
    if (!isFunction(n)) for (const k of children(n)) if (!isFunction(k)) declared([k], out, true);
  }
  return out;
}
const world = new Set(BROWSER);
for (const { tree } of trees) {
  declared(tree.body, world);
  (function walk(n) { if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' && n.left.object.name === 'window' && !n.left.computed) world.add(n.left.property.name); children(n).forEach(walk); })(tree);
}

const unknown = new Map();
function check(n, file, scopes) {
  const all = (l, s = scopes) => l.forEach(k => k && check(k, file, s));
  switch (n.type) {
    case 'Identifier': if (!world.has(n.name) && !scopes.some(s => s.has(n.name))) unknown.set(`${n.name} ${file}`, `${file}:${n.loc.start.line}  ${n.name}`); return;
    case 'MemberExpression': check(n.object, file, scopes); if (n.computed) check(n.property, file, scopes); return;
    case 'Property': case 'MethodDefinition': case 'PropertyDefinition': if (n.computed) check(n.key, file, scopes); if (n.value) check(n.value, file, scopes); return;
    case 'LabeledStatement': return check(n.body, file, scopes);
    case 'BreakStatement': case 'ContinueStatement': case 'MetaProperty': return;
    case 'UnaryExpression': if (n.operator === 'typeof' && n.argument.type === 'Identifier') return; break;
    case 'CatchClause': { const s = new Set(); pattern(n.param, s); return check(n.body, file, [s, ...scopes]); }
    case 'BlockStatement': case 'StaticBlock': return all(n.body, [declared(n.body), ...scopes]);
    case 'SwitchStatement': { check(n.discriminant, file, scopes); const s = [declared(n.cases.flatMap(c => c.consequent)), ...scopes]; return n.cases.forEach(c => { if (c.test) check(c.test, file, s); all(c.consequent, s); }); }
    case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': { const first = n.init || n.left; return all(children(n), [first?.type === 'VariableDeclaration' ? declared([first]) : new Set(), ...scopes]); }
    case 'ClassExpression': case 'ClassDeclaration': { const s = [new Set(n.id ? [n.id.name] : []), ...scopes]; if (n.superClass) check(n.superClass, file, s); return check(n.body, file, s); }
  }
  if (!isFunction(n)) return all(children(n));
  const s = new Set(n.id ? [n.id.name] : []);
  n.params.forEach(p => pattern(p, s));
  if (n.body.type === 'BlockStatement') declared(n.body.body, s);
  n.params.forEach(p => check(p, file, [s, ...scopes]));
  check(n.body, file, [s, ...scopes]);
}
for (const { file, tree } of trees) tree.body.forEach(n => check(n, file, []));
for (const x of [...unknown.values()].sort()) console.log(`unknown  ${x}`);

// Buttons whose id appears nowhere in the code
const code = files.map(read).join('\n'), dead = new Set();
for (const m of html.matchAll(/<button[^>]*\bid="([^"]+)"[^>]*>/g)) if (!code.includes(`#${m[1]}`) && !code.includes(`'${m[1]}'`) && !/class="[^"]*\b(schleife|laut)\b/.test(m[0])) dead.add(`button #${m[1]}`);
// Commands to Rust that don't exist there
const rust = (function all(dir) { return fs.readdirSync(dir, { withFileTypes: true }).map(e => e.isDirectory() ? all(path.join(dir, e.name)) : e.name.endsWith('.rs') ? fs.readFileSync(path.join(dir, e.name), 'utf8') : '').join('\n'); })(path.join(root, 'src'));
for (const [, c] of code.matchAll(/\binvoke\('([a-z_]+)'/g)) if (!new RegExp(`fn ${c}\\b|rename = "${c}"`).test(rust)) dead.add(`invoke('${c}')`);
for (const [, m, c] of code.matchAll(/\bcallModule\('([a-z]+)', '([a-z_]+)'/g)) if (!rust.includes(`"${c}"`)) dead.add(`callModule('${m}', '${c}')`);
for (const [, c] of code.matchAll(/\bcall\('([a-z_]+)'/g)) if (!rust.includes(`"${c}"`)) dead.add(`call('${c}')`);
for (const x of dead) console.log(`leads nowhere  ${x}`);
console.log(`${files.length} files, ${unknown.size} unknown names, ${dead.size} buttons or commands without a counterpart`);
process.exitCode = unknown.size || dead.size ? 1 : 0;
