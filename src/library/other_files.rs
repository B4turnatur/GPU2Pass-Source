// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Audio and pictures in the folders of the library, for the selection window (ui/mediathek.wahl.js). The library itself only shows videos.
//! Files are only listed, not opened: name, size and date are enough, and even thousands of files are there at once.

use super::inventory::{key, search};
use crate::ff::{self, Ctx};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::path::Path;

/// Nobody looks at more than that; the newest stay.
const AT_MOST: usize = 20_000;

/// All files with one of these extensions, newest first. Leaves out videos, they come from the inventory. Fields as in `inventory::Entry`.
pub fn load(folders: &[String], extensions: &[String]) -> Value {
    let fits = |p: &Path| {
        let lower = |t: Option<&std::ffi::OsStr>| t.map(|t| t.to_string_lossy().to_lowercase()).unwrap_or_default();
        extensions.contains(&lower(p.extension())) && !ff::is_video(p) && !lower(p.file_stem()).ends_with(".unfertig")
    };
    let mut found = Vec::new();
    for o in folders.iter().map(Path::new).filter(|o| o.is_dir()) {
        search(&Ctx::default(), o, &fits, &mut found, &mut Vec::new());
    }
    let mut there = HashSet::new();
    found.retain(|f| f.s > 0 && there.insert(key(&f.p.to_string_lossy())));
    found.sort_by_key(|f| std::cmp::Reverse(f.m));
    found.truncate(AT_MOST);
    json!(found.iter().map(|f| {
        let p = f.p.to_string_lossy();
        // Name of the preview picture: when the file changes, it gets a new one
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (key(&p), f.s, f.m).hash(&mut h);
        json!({ "p": p, "s": f.s, "m": f.m, "e": f.e, "z": f.e, "k": format!("{:016x}", h.finish()), "f": if f.cloud { "wolke" } else { "" } })
    }).collect::<Vec<_>>())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_requested_extensions() {
        let d = std::env::temp_dir().join(format!("g2p-beilagen-{}", std::process::id()));
        std::fs::create_dir_all(d.join("Musik ü")).unwrap();
        std::fs::create_dir_all(d.join("x.work")).unwrap();
        for n in ["Lied.MP3", "Musik ü/b.flac", "Bild.png", "Film.mp4", "Text.txt", "halb.unfertig.mp3", "x.work/c.mp3", "ohne"] {
            std::fs::write(d.join(n), "x").unwrap();
        }
        std::fs::write(d.join("leer.mp3"), "").unwrap();
        let o = |p: &Path| p.to_string_lossy().into_owned();
        // Subfolder chosen in addition and a drive that is missing right now: every file only once, no error
        let folders = [o(&d), o(&d.join("Musik ü")), o(&d.join("gibt es nicht"))];
        let names = |e: &[&str]| {
            let v = load(&folders, &e.iter().map(|x| x.to_string()).collect::<Vec<_>>());
            let mut l: Vec<String> = v.as_array().unwrap().iter().map(|e| o(Path::new(Path::new(e["p"].as_str().unwrap()).file_name().unwrap()))).collect();
            assert!(v.as_array().unwrap().iter().all(|e| e["k"].as_str().unwrap().len() == 16 && e["s"] == 1 && e["m"].as_u64().unwrap() > 0));
            l.sort();
            l
        };
        assert_eq!(names(&["mp3", "flac", "mp4"]), ["Lied.MP3", "b.flac"]);
        assert_eq!(names(&["png"]), ["Bild.png"]);
        assert!(names(&[]).is_empty());
        std::fs::remove_dir_all(d).unwrap();
    }
}
