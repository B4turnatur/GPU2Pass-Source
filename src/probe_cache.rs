// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Remember details of videos (like `ff::MediaInfo`) for good, so that "Shrink" doesn't read every file again after a restart.
//! Over a NAS that took a long time at every start. Valid as long as size and modification time match.
//! Every file that was read is appended as its own line right away: if the program closes in the middle, at most the last one is missing.

use crate::ff::{self, Tools};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::Metadata;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Increase this if `ff::probe` says something else about the same file than before: everything is read again once.
const DETAILS_VERSION: u64 = 1;
const AT_MOST: usize = 50_000;

struct Remembered {
    size: u64,
    time: u64,
    info: Value,
}

static MAP: Mutex<Option<HashMap<String, Remembered>>> = Mutex::new(None);

fn store() -> Option<PathBuf> {
    #[cfg(not(test))]
    return ff::data_dir().map(|d| d.join("gelesen.jsonl"));
    #[cfg(test)] // tests never touch the real data
    Some(std::env::temp_dir().join(format!("g2p-gelesen-test-{}.jsonl", std::process::id())))
}

fn key(p: &Path) -> String {
    p.to_string_lossy().replace('/', "\\").to_lowercase()
}

/// Modification time in milliseconds, 0 = unknown.
pub fn time(m: &Metadata) -> u64 {
    m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

fn line(k: &str, m: &Remembered) -> String {
    format!("{}\n", json!({ "v": DETAILS_VERSION, "p": k, "s": m.size, "m": m.time, "i": m.info }))
}

/// The last line about a file counts; one without details deletes it. Half lines (power cut) don't count.
fn load(file: &Path) -> HashMap<String, Remembered> {
    let text = std::fs::read(file).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    let mut l: HashMap<String, (usize, Remembered)> = HashMap::new();
    let mut lines = 0;
    for (n, z) in text.lines().enumerate() {
        lines = n + 1;
        let Ok(mut d) = serde_json::from_str::<Value>(z) else { continue };
        let Some(k) = d["p"].as_str().map(String::from) else { continue };
        let info = d["i"].take();
        if info.is_object() && d["v"] == DETAILS_VERSION {
            l.insert(k, (n, Remembered { size: d["s"].as_u64().unwrap_or(0), time: d["m"].as_u64().unwrap_or(0), info }));
        } else {
            l.remove(&k);
        }
    }
    let too_much = l.len() > AT_MOST;
    if too_much {
        let mut n: Vec<usize> = l.values().map(|x| x.0).collect();
        n.sort_unstable();
        let cutoff = n[n.len() - AT_MOST * 4 / 5];
        l.retain(|_, x| x.0 >= cutoff); // what was read last stays
    }
    let map: HashMap<String, Remembered> = l.into_iter().map(|(k, (_, m))| (k, m)).collect();
    if too_much || lines > map.len() * 3 / 2 + 500 || !text.is_empty() && !text.ends_with('\n') {
        let _ = crate::media::write_text(file, &map.iter().map(|(k, m)| line(k, m)).collect::<String>());
    }
    map
}

fn with_map<R>(f: impl FnOnce(&mut HashMap<String, Remembered>) -> R) -> R {
    let mut k = MAP.lock().unwrap_or_else(|e| e.into_inner());
    f(k.get_or_insert_with(|| store().map(|p| load(&p)).unwrap_or_default()))
}

fn append_line(z: &str) {
    // In one go, so that two programs (window and command line) don't cut each other's lines in half
    if let Some(mut f) = store().and_then(|p| std::fs::File::options().append(true).create(true).open(p).ok()) {
        let _ = f.write_all(z.as_bytes());
    }
}

/// Does this version of the program still know exactly the same details?
pub fn complete(info: &Value) -> bool {
    static NAMES: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    let names = NAMES.get_or_init(|| serde_json::to_value(ff::MediaInfo::default()).ok().and_then(|v| Some(v.as_object()?.keys().cloned().collect())).unwrap_or_default());
    info.as_object().is_some_and(|o| names.iter().all(|k| o.contains_key(k)))
}

/// Details of this file: remembered, from the library, or freshly read (and then remembered). Only for display and selection, jobs read the file
/// themselves.
pub fn info(tools: &Tools, p: &Path, m: &Metadata) -> Result<Value, String> {
    let (k, size, time) = (key(p), m.len(), time(m));
    let old = with_map(|l| l.get(&k).filter(|x| time > 0 && (x.size, x.time) == (size, time) && complete(&x.info)).map(|x| x.info.clone()));
    if let Some(mut i) = old {
        i["path"] = json!(p.to_string_lossy());
        i["name"] = json!(p.file_name().map(|n| n.to_string_lossy()).unwrap_or_default());
        return Ok(i);
    }
    if let Some(i) = crate::library::known(p) {
        return Ok(i);
    }
    let i = json!(ff::probe(tools, None, p)?);
    // If it changed while it was read, it is being written right now: don't remember
    if time > 0 && p.metadata().is_ok_and(|n| (n.len(), self::time(&n)) == (size, time)) {
        let new = Remembered { size, time, info: i.clone() };
        let z = line(&k, &new);
        with_map(|l| {
            l.insert(k, new);
            append_line(&z);
        });
    }
    Ok(i)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn survives_a_restart() {
        let Some((tools, d, src)) = crate::jobs::tests::clip("gelesen") else { return };
        let meta = |p: &Path| p.metadata().unwrap();
        let fresh = info(&tools, &src, &meta(&src)).unwrap();
        assert_eq!(fresh, json!(ff::probe(&tools, None, &src).unwrap()));
        // Restart: only what is in the file counts. A broken ffprobe proves that nothing is read again
        let without = Tools { ffprobe: d.join("gibt es nicht.exe").to_string_lossy().into_owned(), ..tools.clone() };
        let file = d.join("merk.jsonl");
        std::fs::copy(store().unwrap(), &file).unwrap();
        let k = key(&src);
        let new = load(&file).remove(&k).unwrap();
        assert_eq!((new.size, new.time, &new.info), (meta(&src).len(), time(&meta(&src)), &fresh));
        assert_eq!(info(&without, &src, &meta(&src)).unwrap(), fresh);
        // Interrupted while writing: everything before it stays, the half line is dropped and doesn't disturb later ones
        let mut f = std::fs::File::options().append(true).open(&file).unwrap();
        f.write_all(b"{\"v\":1,\"p\":\"halb").unwrap();
        drop(f);
        assert!(load(&file).contains_key(&k) && std::fs::read(&file).unwrap().ends_with(b"\n"));
        // Changed, forgotten or another version of the details: read again
        std::fs::File::options().write(true).open(&src).unwrap().set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(9)).unwrap();
        assert!(info(&without, &src, &meta(&src)).is_err());
        info(&tools, &src, &meta(&src)).unwrap();
        assert!(info(&without, &src, &meta(&src)).is_ok());
        assert!(complete(&fresh) && !complete(&json!({ "duration": 1 })));
        std::fs::remove_dir_all(d).unwrap();
    }

    /// 50,000 entries: loading must not hold up the start, and outdated lines are cleaned up.
    #[test]
    fn many_entries() {
        let p = std::env::temp_dir().join(format!("g2p-gelesen-viele-{}.jsonl", std::process::id()));
        let i = json!(ff::MediaInfo::default());
        let t: String = (0..90_000).map(|n| line(&format!(r"\\nas\clips\spiel {}\video {}.mp4", n % 30_000 / 100, n % 30_000), &Remembered { size: n, time: 1, info: i.clone() })).collect();
        std::fs::write(&p, &t).unwrap();
        let l = load(&p);
        assert!(l.len() == 30_000 && l.values().all(|m| m.size >= 60_000), "die letzte Zeile gilt");
        assert!(std::fs::metadata(&p).unwrap().len() < t.len() as u64 / 2);
        assert_eq!(load(&p).len(), 30_000);
        std::fs::remove_file(p).unwrap();
    }
}
