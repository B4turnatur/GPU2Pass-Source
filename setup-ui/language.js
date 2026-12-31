// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// The installer speaks the language of Windows (told by src/setup.rs; in a browser: ?en or ?de). Messages from Rust arrive translated.
const EN = !/^de/i.test(window.__WINDOWS_SPRACHE__ || /[?&](en|de)\b/.exec(location.search)?.[1] || navigator.language);
/** Text from the script: tx('deutsch', 'english') */
const tx = (de, en) => EN ? en : de;
document.documentElement.lang = tx('de', 'en');
if (EN) {
  const WORDS = {
    'Große Videos, kleine Dateien.': 'Big videos, small files.', 'von Baturnatur · Open Source': 'by Baturnatur · open source',
    'Minimieren': 'Minimise', 'Schließen': 'Close', 'Abbrechen': 'Cancel', 'Entfernen': 'Remove', 'Installieren': 'Install', 'Ändern …': 'Change…', 'Fertig!': 'All done!',
    'GPU2Pass installieren': 'Install GPU2Pass',
    'Alles Nötige ist dabei. Adminrechte brauchst du nicht.': 'Everything it needs is included. No admin rights required.',
    'Ordner': 'Folder', 'Verknüpfung auf dem Desktop': 'Desktop shortcut', 'Im Startmenü': 'In the Start menu', 'Wird installiert …': 'Installing…',
    'GPU2Pass ist installiert. Viel Spaß beim Verkleinern.': 'GPU2Pass is installed. Have fun shrinking.', 'GPU2Pass starten': 'Start GPU2Pass', 'GPU2Pass entfernen?': 'Remove GPU2Pass?',
    'Programm, Verknüpfungen und der Eintrag unter „Apps“ werden gelöscht. Deine Videos und Einstellungen bleiben.': 'The program, its shortcuts and the entry under “Apps” will be deleted. Your videos and settings stay.',
  };
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) { const s = w.currentNode.data.trim(); if (WORDS[s]) w.currentNode.data = w.currentNode.data.replace(s, WORDS[s]); }
  for (const n of document.querySelectorAll('[title]')) n.title = WORDS[n.title] || n.title;
}
