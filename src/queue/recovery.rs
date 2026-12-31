// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Note about the running job. It is written before the work and deleted afterwards. If one is still there at the next start,
//! the program ended in the middle (crash, power cut). Only what is written there counts as our own leftover.
use super::system_state;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// Only with a window: tests and command line leave no note.
pub static ENABLED: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct RunNote {
    #[serde(rename = "quelle")]
    pub source: PathBuf,
    /// Size of the source at the start
    pub bytes: u64,
    pub start_ms: u64,
    #[serde(rename = "ziele")]
    pub targets: Vec<PathBuf>,
    #[serde(rename = "ersetzen")]
    pub replaces: bool,
    /// Temporary files and folders that did not exist at the start
    #[serde(rename = "zwischen")]
    pub temporary: Vec<PathBuf>,
}

fn ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn folder() -> Option<PathBuf> {
    crate::ff::data_dir().map(|d| d.join("lauf"))
}

/// Deletes the note as soon as the job ends normally, also after an error or cancelling.
pub struct OpenNote(Option<PathBuf>);

impl Drop for OpenNote {
    fn drop(&mut self) {
        if let Some(p) = &self.0 {
            let _ = std::fs::remove_file(p);
        }
    }
}

pub fn begin(source: &Path, targets: &[PathBuf], replaces: bool, mut temporary: Vec<PathBuf>) -> OpenNote {
    if !ENABLED.load(Ordering::Relaxed) {
        return OpenNote(None);
    }
    temporary.sort();
    temporary.dedup();
    let z = RunNote { source: source.into(), bytes: source.metadata().map_or(0, |m| m.len()), start_ms: ms(SystemTime::now()), targets: targets.to_vec(), replaces, temporary: temporary.into_iter().filter(|p| !p.exists()).collect() };
    OpenNote(folder().and_then(|d| write(&d, &z).ok()))
}

fn write(d: &Path, z: &RunNote) -> std::io::Result<PathBuf> {
    use std::io::Write;
    std::fs::create_dir_all(d)?;
    // Jobs working ahead (head_start.rs) mean that several are open at once
    static NEXT_ID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);
    let p = d.join(format!("{}.{}.json", std::process::id(), NEXT_ID.fetch_add(1, Ordering::Relaxed)));
    let mut f = std::fs::File::create(&p)?;
    f.write_all(&serde_json::to_vec(z)?)?;
    f.sync_all()?; // otherwise it would be empty after a power cut
    Ok(p)
}

/// Notes of programs that no longer exist.
fn stale(d: &Path) -> Vec<(PathBuf, RunNote)> {
    std::fs::read_dir(d).into_iter().flatten().flatten().map(|f| f.path()).filter_map(|p| {
        let pid: u32 = p.file_stem()?.to_str()?.split('.').next()?.parse().ok()?;
        if pid == std::process::id() || system_state::is_alive(pid).is_some_and(|n| n.to_lowercase().contains("gpu2pass")) {
            return None;
        }
        Some((p.clone(), serde_json::from_slice(&std::fs::read(&p).ok()?).ok()?))
    }).collect()
}

fn size(p: &Path) -> u64 {
    if p.is_dir() {
        return std::fs::read_dir(p).into_iter().flatten().flatten().map(|f| size(&f.path())).sum();
    }
    p.metadata().map_or(0, |m| m.len())
}

/// Backups by `jobs::replace_original` next to the source ("Film.sicherung-1234.mp4"): that is the original!
fn backups(z: &RunNote) -> Vec<PathBuf> {
    let (Some(dir), Some(stem)) = (z.source.parent(), z.source.file_stem().map(|s| s.to_string_lossy().into_owned())) else { return Vec::new() };
    if !z.replaces {
        return Vec::new();
    }
    let prefix = format!("{stem}.sicherung-");
    std::fs::read_dir(dir).into_iter().flatten().flatten().filter(|f| f.file_name().to_string_lossy().starts_with(&prefix)).map(|f| f.path()).filter(|p| size(p) == z.bytes).collect()
}

/// What is left of the note: `fertig` = the result is already there, `ersetzt` = the original was still replaced.
fn findings(z: &RunNote) -> Value {
    let new = |p: &Path| p.metadata().and_then(|m| m.modified()).is_ok_and(|t| ms(t) + 2000 >= z.start_ms);
    let leftovers: Vec<Value> = z.temporary.iter().filter(|p| p.exists()).map(|p| json!({ "pfad": p, "ordner": p.is_dir(), "bytes": size(p) })).collect();
    let complete = !z.targets.is_empty() && z.targets.iter().all(|p| p.is_file() && size(p) > 0 && new(p)) && !leftovers.iter().any(|r| r["ordner"] == false);
    // When replacing, the temporary name disappears, and the new file has the name of the original
    let replaced = z.targets.first().filter(|_| z.replaces && !complete).map(|n| z.source.with_extension(crate::jobs::ext_of(n))).filter(|p| p.is_file() && size(p) != z.bytes && new(p) && z.targets.iter().all(|x| !x.exists()));
    json!({ "quelle": z.source, "bytes": z.bytes, "ziele": z.targets, "fertig": complete, "ersetzt": replaced, "reste": leftovers, "out_bytes": z.targets.iter().map(|p| size(p)).sum::<u64>(),
        "sicherungen": backups(z).iter().map(|p| json!({ "pfad": p, "bytes": size(p), "fehlt": !z.source.exists() && replaced.is_none() })).collect::<Vec<_>>() })
}

pub fn interrupted() -> Value {
    folder().map_or(json!([]), |d| json!(stale(&d).iter().map(|(_, z)| findings(z)).collect::<Vec<_>>()))
}

/// Done: remove the note. `delete` only takes paths that are written on a note. Returns the space that was freed.
pub fn settle(delete: &[String]) -> Result<Value, String> {
    let Some(d) = folder() else { return Ok(json!({ "bytes": 0 })) };
    settle_in(&d, delete)
}

fn settle_in(d: &Path, delete: &[String]) -> Result<Value, String> {
    let (mut free, mut error) = (0, Vec::new());
    for (note, z) in stale(d) {
        for p in z.temporary.iter().filter(|p| p.exists() && delete.iter().any(|l| Path::new(l) == p.as_path())) {
            let b = size(p);
            match if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) } {
                Ok(()) => free += b,
                Err(e) => error.push(format!("{}: {e}", p.display())),
            }
        }
        let _ = std::fs::remove_file(note);
    }
    if error.is_empty() { Ok(json!({ "bytes": free })) } else { Err(format!("Nicht alles ließ sich löschen: {}", error.join(" · "))) }
}

/// An original that only exists under its backup name gets its name back. Has to be written on a note.
pub fn restore(backup: &Path) -> Result<Value, String> {
    let d = folder().ok_or("Der Merkzettel ist nicht mehr da.")?;
    let (_, z) = stale(&d).into_iter().find(|(_, z)| backups(z).iter().any(|p| p == backup)).ok_or("Diese Sicherung ist unbekannt.")?;
    if z.source.exists() {
        return Err(format!("{} gibt es schon. Die Sicherung bleibt liegen, bitte selbst vergleichen.", z.source.display()));
    }
    std::fs::rename(backup, &z.source).map_err(|e| format!("{}: {e}", backup.display()))?;
    Ok(json!(z.source))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leftovers_only_from_the_note_and_never_the_original() {
        let d = std::env::temp_dir().join(format!("g2p-lauf-{}", std::process::id()));
        std::fs::create_dir_all(d.join("z")).unwrap();
        let q = d.join("Film ü.mp4");
        std::fs::write(&q, vec![1; 100]).unwrap();
        let (half, parts, target) = (d.join("Film ü.g2p.unfertig.mkv"), d.join("Film ü.g2p.teile"), d.join("Film ü.g2p.mkv"));
        let z = RunNote { source: q.clone(), bytes: 100, start_ms: ms(SystemTime::now()), targets: vec![target.clone()], replaces: true, temporary: vec![half.clone(), parts.clone()] };
        std::fs::write(&half, "halb").unwrap();
        std::fs::create_dir(&parts).unwrap();
        std::fs::write(parts.join("teil_000.mkv"), "12345").unwrap();
        let backup_file = d.join("Film ü.sicherung-77.mp4");
        std::fs::write(&backup_file, vec![1; 100]).unwrap();
        let foreign = d.join("Urlaub.unfertig.mkv");
        std::fs::write(&foreign, "fremd").unwrap();
        // own process, still alive: not a stale note
        let mine = write(&d.join("z"), &z).unwrap();
        assert!(stale(&d.join("z")).is_empty());
        std::fs::rename(&mine, d.join("z").join("4294967290.json")).unwrap();
        let v = findings(&stale(&d.join("z"))[0].1);
        assert_eq!((v["fertig"].as_bool(), v["reste"].as_array().unwrap().len(), v["reste"][1]["bytes"].as_u64()), (Some(false), 2, Some(5)));
        assert_eq!((v["sicherungen"][0]["bytes"].as_u64(), v["sicherungen"][0]["fehlt"].as_bool()), (Some(100), Some(false)));
        // Deleting: foreign files, the original and the backup stay, even if someone names them
        let everything: Vec<String> = [&half, &parts, &foreign, &q, &backup_file].iter().map(|p| p.to_string_lossy().into_owned()).collect();
        assert_eq!(settle_in(&d.join("z"), &everything).unwrap()["bytes"], 9);
        assert!(!half.exists() && !parts.exists() && foreign.exists() && q.exists() && backup_file.exists());
        assert!(stale(&d.join("z")).is_empty());
        // The result was already there
        std::fs::write(&target, "neu").unwrap();
        assert_eq!(findings(&z)["fertig"], true);
        // Replaced: temporary name gone, something else has the name of the original
        std::fs::remove_file(&target).unwrap();
        assert!(findings(&z)["ersetzt"].is_null(), "Original unverändert");
        std::fs::write(&q, "kleiner").unwrap();
        let target_mp4 = RunNote { targets: vec![d.join("Film ü.g2p-neu.mp4")], ..z.clone() };
        assert_eq!(findings(&target_mp4)["ersetzt"], json!(q));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn note_ends_with_the_job() {
        let d = std::env::temp_dir().join(format!("g2p-zettel-{}", std::process::id()));
        let p = write(&d, &RunNote { source: "a".into(), bytes: 0, start_ms: 0, targets: vec![], replaces: false, temporary: vec![] }).unwrap();
        let o = OpenNote(Some(p.clone()));
        assert!(p.exists());
        drop(o);
        assert!(!p.exists());
        std::fs::remove_dir_all(d).unwrap();
    }
}
