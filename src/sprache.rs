// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Sprache von Windows für die Vorgabe der Oberfläche. Meldungen aus Rust bleiben deutsch, übersetzt wird beim Anzeigen (ui/sprache.js).
//! Nur das Setup übersetzt seine wenigen Meldungen selbst.

#[link(name = "kernel32")]
extern "system" {
    fn GetUserDefaultUILanguage() -> u16;
}

/// Hauptsprache Deutsch (0x07) – gilt auch für Österreich, die Schweiz usw.
fn ist_deutsch(langid: u16) -> bool {
    langid & 0x3ff == 0x07
}

/// "de" oder "en": Deutsch bei deutschem Windows, sonst Englisch.
pub fn windows() -> &'static str {
    // SAFETY: keine Parameter, keine Vorbedingungen.
    if ist_deutsch(unsafe { GetUserDefaultUILanguage() }) { "de" } else { "en" }
}

/// Läuft im Fenster vor allen Skripten der Seite, damit gleich das erste Bild in der richtigen Sprache kommt.
pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("sprache").js_init_script(format!("window.__WINDOWS_SPRACHE__ = '{}';", windows())).build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deutsch_in_allen_laendern() {
        for id in [0x0407, 0x0807, 0x0c07, 0x1007, 0x1407] {
            assert!(ist_deutsch(id));
        }
        for id in [0x0409, 0x0809, 0x0413, 0x040c] {
            assert!(!ist_deutsch(id));
        }
    }
}
