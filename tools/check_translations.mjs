// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// Finds German texts of the window that have no English entry in ui/lang:  node tools/check_translations.mjs
// Also finds broken lines of the dictionary (placeholders don't match). Fails if something is missing.
// Guesses which strings can be seen: what looks like German and isn't technical. New exceptions go into PARTS or TECHNICAL.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { allTexts } from './source_texts.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), read = f => fs.readFileSync(path.join(root, 'ui', f), 'utf8');
const dictionaries = [...read('index.html').matchAll(/<script src="(lang\/[^"]+)"/g)].map(m => m[1]);
/** language.js without a browser, only for translating. */
function load() {
  const window = { addEventListener() {}, dispatchEvent() {} };
  const world = { window, navigator: { language: 'en' }, Event: class {}, NodeFilter: {}, MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } }, WeakMap, Map, Set, document: { documentElement: { nodeType: 0 } } };
  vm.runInNewContext(`${[...dictionaries, 'language.js'].map(read).join('\n')}\nLanguage.set('en'); window.L = Language;`, world);
  return window.L;
}
const TECHNICAL = [/^[a-z0-9_\-.:#/\\[\]=>*{},()@+|%"'$^~<!&;?]*$/, /^(?=.*([;=]\S|\w\(|\w\.\w+\.|^[.#[]|:[a-z]|--))[a-z0-9_\-.:#/\\[\]=>*{},()@+|%"'$^~<!&; ?]*$/, /^[#.[*:]/, /^--/, /^https?:/, /^(style|id|class|data-\w+)=/,
  /setpts|overlay|format=|scale=|trim=|HKCU|\\shell/];
const GERMAN = /[äöüßÄÖÜ„]|\b(der|die|das|dem|den|ein|eine|einen|und|oder|nicht|noch|ist|wird|werden|kein|keine|mit|von|vom|sind|auf|aus|bei|für|nur|Datei|Dateien|Ordner|Original|Originale|Video|Videos|Bild|Bilder|Ton|Er\w+en|Ver\w+en|Neu)\b/;
// Fragments that only exist inside a finished sentence, the sentence is in the dictionary
const PARTS = new Set([
  'bei {} %', 'disabled title="Die Probe oder das Original gibt es nicht mehr."', 'disabled title="Das kann deine Grafikkarte nicht."',
  '{} {} aus dem überwachten Ordner.', '{} nach „{}“ {}{}.{}', '{} nach „{}“ {}',
  '{} ({}) kommen in den Papierkorb von Windows und sind dann nicht nur aus dieser Liste weg.', '{} einfügen', 'danach in den Papierkorb', 'wird danach gelöscht',
  'wird danach verschoben', '{} frei von {}', '{} {}, die Kopien belegen {}. Verglichen werden Größe und Stichproben am Anfang, in der Mitte und am Ende.',
  '{} {}. Schau dir den Vergleich an, bevor du dich von einer Fassung trennst.', '{} {} zeigen dieselben Bilder.', '{} {} mit', '1 wird', '{} werden', 'Eine Datei',
  'macht wieder mit', 'machen wieder mit', '{} ausgelassene {} wieder mit', '{} in die Liste legen', '{} Videos daraus', '{} aus der Liste genommen.',
  '{} Er heißt jetzt {}.', '{} aus {}x{}', '{}: {} GB frei, gebraucht werden etwa {} GB.', 'gehört zu einer älteren Version',
  'Stück {}: {} {}, schwächste Sekunde {} – {}. Durchgang mit Plan']);
const VALUES = ['7', '', '7 %', '7,5 MB', 'Datei', 'D:', '7 Dateien', 'Dateien', 'Datei hat', 'bleibt', 'wird', 'gesichert', '7 Originale werden'];

const L = load(), open = new Map();
let checked = 0;
for (const x of allTexts(root).flatMap(x => x.file.endsWith('.html') ? [x] : x.text.split('\n').map(text => ({ ...x, text })))) { // messages are translated line by line
  if (x.file === 'src/queue/command_line.rs' || x.file === 'src/liste/befehlszeile.rs') continue; // the command line has its own English texts
  const text = x.text.trim().replace(/\s+/g, ' ').replace(/^(\.\s|[\s·–,|•])+(?=\p{L}|\{)/u, '').replace(/[\s·]+$/, '');
  if (/^GPU2Pass (konnte nicht starten|ist fertig - )|^Turbo: 9 /.test(text)) continue; // shown by Windows or only in a test
  if (!GERMAN.test(text) || TECHNICAL.some(r => r.test(text)) || PARTS.has(text)) continue;
  checked++;
  // fill in typical values: with one mixture of them everything has to be translated
  const parts = text.split('{}'), n = parts.length - 1, digits = n > 4 ? 1 : n;
  let ok = false;
  for (let k = 0; k < VALUES.length ** digits && !ok; k++) for (const last of [null, '']) {
    if (ok) break;
    L.missing.clear();
    L.t(parts.map((p, i) => i < n ? p + (i === n - 1 && last !== null ? last : VALUES[Math.floor(k / VALUES.length ** (i % digits)) % VALUES.length]) : p).join(''));
    ok = !L.missing.size;
  }
  if (!ok) open.set(text, `${x.file}:${x.line}`);
}
const entries = dictionaries.map(read).join('\n').split('\n').filter(l => /[^ ]=|=[^ ]/.test(l) && !/^(\/\/|window)/.test(l)), count = (s, r) => (s.match(r) || []).length;
const broken = entries.filter(l => { const i = l.search(/(?<! )=|=(?! )/), a = l.slice(0, i), b = l.slice(i + 1); return b && (count(a, /#/g) !== count(b, /#/g) || count(a, /\{r?\}/g) !== count(b, /\{r?\}/g)); });
for (const [t, where] of open) console.log(`missing  ${where}  ${t.slice(0, 200)}`);
for (const l of broken) console.log(`placeholders  ${l}`);
console.log(`${entries.length} entries, ${checked} texts checked, ${open.size} missing, ${broken.length} with wrong placeholders`);
process.exitCode = open.size || broken.length ? 1 : 0;
