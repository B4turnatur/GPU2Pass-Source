// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Ton und Bilder in den Ordnern der Mediathek, fürs Auswahlfenster (ui/mediathek.wahl.js). Die Mediathek selbst zeigt nur Videos.
//! Es wird nur aufgelistet, nichts geöffnet: Name, Größe und Datum genügen, und auch Tausende Dateien sind sofort da.

use super::bestand::{key, suche};
use crate::ff::{self, Ctx};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::path::Path;

/// Mehr schaut sich niemand an; die neuesten bleiben.
const HOECHSTENS: usize = 20_000;

/// Alle Dateien mit einer dieser Endungen, neueste zuerst. Videos lässt es aus, die kommen aus dem Bestand. Felder wie bei `bestand::Eintrag`.
pub fn laden(ordner: &[String], enden: &[String]) -> Value {
    let passt = |p: &Path| {
        let klein = |t: Option<&std::ffi::OsStr>| t.map(|t| t.to_string_lossy().to_lowercase()).unwrap_or_default();
        enden.contains(&klein(p.extension())) && !ff::is_video(p) && !klein(p.file_stem()).ends_with(".unfertig")
    };
    let mut funde = Vec::new();
    for o in ordner.iter().map(Path::new).filter(|o| o.is_dir()) {
        suche(&Ctx::default(), o, &passt, &mut funde, &mut Vec::new());
    }
    let mut da = HashSet::new();
    funde.retain(|f| f.s > 0 && da.insert(key(&f.p.to_string_lossy())));
    funde.sort_by_key(|f| std::cmp::Reverse(f.m));
    funde.truncate(HOECHSTENS);
    json!(funde.iter().map(|f| {
        let p = f.p.to_string_lossy();
        // Name des Vorschaubilds: Ändert sich die Datei, gibt es ein neues
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (key(&p), f.s, f.m).hash(&mut h);
        json!({ "p": p, "s": f.s, "m": f.m, "e": f.e, "z": f.e, "k": format!("{:016x}", h.finish()), "f": if f.wolke { "wolke" } else { "" } })
    }).collect::<Vec<_>>())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nur_die_gewuenschten_endungen() {
        let d = std::env::temp_dir().join(format!("g2p-beilagen-{}", std::process::id()));
        std::fs::create_dir_all(d.join("Musik ü")).unwrap();
        std::fs::create_dir_all(d.join("x.work")).unwrap();
        for n in ["Lied.MP3", "Musik ü/b.flac", "Bild.png", "Film.mp4", "Text.txt", "halb.unfertig.mp3", "x.work/c.mp3", "ohne"] {
            std::fs::write(d.join(n), "x").unwrap();
        }
        std::fs::write(d.join("leer.mp3"), "").unwrap();
        let o = |p: &Path| p.to_string_lossy().into_owned();
        // Unterordner extra gewählt und ein Laufwerk, das gerade fehlt: jede Datei nur einmal, kein Fehler
        let ordner = [o(&d), o(&d.join("Musik ü")), o(&d.join("gibt es nicht"))];
        let namen = |e: &[&str]| {
            let v = laden(&ordner, &e.iter().map(|x| x.to_string()).collect::<Vec<_>>());
            let mut l: Vec<String> = v.as_array().unwrap().iter().map(|e| o(Path::new(Path::new(e["p"].as_str().unwrap()).file_name().unwrap()))).collect();
            assert!(v.as_array().unwrap().iter().all(|e| e["k"].as_str().unwrap().len() == 16 && e["s"] == 1 && e["m"].as_u64().unwrap() > 0));
            l.sort();
            l
        };
        assert_eq!(namen(&["mp3", "flac", "mp4"]), ["Lied.MP3", "b.flac"]);
        assert_eq!(namen(&["png"]), ["Bild.png"]);
        assert!(namen(&[]).is_empty());
        std::fs::remove_dir_all(d).unwrap();
    }
}
