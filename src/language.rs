// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Language of Windows, for the default of the UI. Messages from Rust stay German, they are translated when they are shown (ui/language.js).

#[link(name = "kernel32")]
extern "system" {
    fn GetUserDefaultUILanguage() -> u16;
}

/// Primary language German (0x07), also covers Austria, Switzerland and so on.
fn is_german(langid: u16) -> bool {
    langid & 0x3ff == 0x07
}

/// "de" or "en": German on a German Windows, otherwise English.
pub fn windows() -> &'static str {
    // SAFETY: no parameters, no preconditions.
    if is_german(unsafe { GetUserDefaultUILanguage() }) { "de" } else { "en" }
}

/// Runs in the window before all scripts of the page, so that the very first picture is in the right language.
pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("sprache").js_init_script(format!("window.__WINDOWS_SPRACHE__ = '{}';", windows())).build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn german_in_all_countries() {
        for id in [0x0407, 0x0807, 0x0c07, 0x1007, 0x1407] {
            assert!(is_german(id));
        }
        for id in [0x0409, 0x0809, 0x0413, 0x040c] {
            assert!(!is_german(id));
        }
    }
}
