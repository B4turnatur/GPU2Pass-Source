// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Kleine Helfer für `ui/mehr.js`: Vergleichsbild speichern, Projektseite öffnen. Updates: `update.rs`.
use crate::jobs::{ext_of, finish_file};
use std::path::Path;

pub(crate) fn base64(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut acc, mut bits) = (0u32, 0);
    for c in text.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            _ => return None,
        };
        acc = acc << 6 | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// PNG oder JPG aus dem Fenster schreiben. Eine vorhandene Datei bleibt, bis die neue vollständig ist.
pub fn save_image(path: &Path, data: &str) -> Result<(), String> {
    if !["png", "jpg", "jpeg"].contains(&ext_of(path).as_str()) {
        return Err("Das Bild muss als PNG oder JPG gespeichert werden.".into());
    }
    let bytes = base64(data).filter(|b| b.starts_with(&[0x89, b'P', b'N', b'G']) || b.starts_with(&[0xff, 0xd8, 0xff])).ok_or("Das Bild ist unvollständig.")?;
    let tmp = path.with_file_name(format!("{}.neu", path.file_name().unwrap_or_default().to_string_lossy()));
    std::fs::write(&tmp, bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    finish_file(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Feste Seiten im Browser öffnen, nie eine Adresse aus dem Fenster.
pub fn open_page(what: &str) -> Result<(), String> {
    let url = adresse(what).ok_or("Unbekannte Seite.")?;
    std::process::Command::new("explorer").arg(url).spawn().map(|_| ()).map_err(|e| e.to_string())
}

fn adresse(was: &str) -> Option<&'static str> {
    Some(match was {
        "web" => "https://www.gpu2pass.com/",
        "home" => "https://github.com/B4turnatur/GPU2Pass-Open",
        "issue" => "https://github.com/B4turnatur/GPU2Pass-Open/issues/new",
        "author" => "https://github.com/B4turnatur",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nur_feste_seiten() {
        assert!(["web", "home", "issue", "author"].iter().all(|w| adresse(w).unwrap().starts_with("https://")));
        assert!(adresse("https://example.com").is_none() && open_page("").is_err());
    }

    #[test]
    fn base64_wie_im_browser() {
        assert_eq!(base64("TWFu").unwrap(), b"Man");
        assert_eq!(base64("TWE=").unwrap(), b"Ma");
        assert_eq!(base64("TQ==").unwrap(), b"M");
        assert_eq!(base64("iVBORw0KGgo=").unwrap(), [0x89, b'P', b'N', b'G', 13, 10, 26, 10]);
        assert!(base64("a b").is_none());
    }

    #[test]
    fn nur_bilder_und_nur_als_bild() {
        let d = std::env::temp_dir().join(format!("gpu2pass-bild-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        assert!(save_image(&d.join("a.mp4"), "iVBORw0KGgo=").is_err());
        assert!(save_image(&d.join("a.png"), "TWFu").is_err());
        assert!(!d.join("a.png").exists());
        save_image(&d.join("a.png"), "iVBORw0KGgo=").unwrap();
        assert_eq!(std::fs::read(d.join("a.png")).unwrap().len(), 8);
        std::fs::remove_file(d.join("a.png")).unwrap();
        std::fs::remove_dir(&d).unwrap();
    }
}
