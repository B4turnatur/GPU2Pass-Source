// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Replaced originals: ledger of what went where, backup folder instead of recycle bin, and bringing them back.
//! Nothing is ever deleted for good here.
use crate::ff::Ctx;
use crate::jobs::{finish_file, with_stem_suffix};
use crate::{ff, library, watch, win};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// Name of the folder next to the original if no other was chosen. File search and watched folders leave it out.
pub const FOLDER: &str = "GPU2Pass-Originale";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Entry {
    /// Time in milliseconds, also the id
    pub t: u64,
    pub original: PathBuf,
    #[serde(rename = "neu")]
    pub new: PathBuf,
    pub bytes: u64,
    #[serde(rename = "neu_bytes")]
    pub new_bytes: u64,
    /// "papierkorb" (recycle bin) | "gesichert" (backed up) | "geloescht" (deleted)
    #[serde(rename = "wie")]
    pub how: String,
    /// with "gesichert": where it is
    #[serde(rename = "ablage")]
    pub backup: Option<PathBuf>,
}

/// Backup folder: None = recycle bin, empty path = folder next to the original.
static BACKUP: Mutex<Option<PathBuf>> = Mutex::new(None);
static LEDGER: Mutex<()> = Mutex::new(());

pub fn back_up_to(folder: Option<PathBuf>) {
    *BACKUP.lock().unwrap() = folder;
}

/// Where the original should go if the user wants to keep it.
pub fn backup(orig: &Path) -> Option<PathBuf> {
    let d = BACKUP.lock().unwrap().clone()?;
    Some(if d.as_os_str().is_empty() { orig.parent()?.join(FOLDER) } else { d })
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn ledger() -> Option<PathBuf> {
    ff::data_dir().map(|d| d.join("originale.json"))
}

fn read_ledger(p: &Path) -> Vec<Entry> {
    std::fs::read(p).ok().and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default()
}

fn write_ledger(p: &Path, l: &[Entry]) -> Result<(), String> {
    let tmp = p.with_extension("neu");
    std::fs::write(&tmp, serde_json::to_vec(l).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    finish_file(&tmp, p)
}

/// Record it after replacing (at most 2000, the oldest drop out). If that fails, the replacing is still fine.
pub fn remember(original: &Path, new: &Path, bytes: u64, how: &str, backup: Option<PathBuf>) {
    if cfg!(test) {
        return; // tests don't write to the ledger of the user
    }
    let _lock = LEDGER.lock().unwrap();
    let Some(p) = ledger() else { return };
    let mut l = read_ledger(&p);
    l.push(Entry { t: now(), original: original.into(), new: new.into(), bytes, new_bytes: new.metadata().map_or(0, |m| m.len()), how: how.into(), backup });
    let excess = l.len().saturating_sub(2000);
    l.drain(..excess);
    let _ = write_ledger(&p, &l);
}

/// Original into the backup folder, new file into its place. If the second step fails, the original comes back.
pub fn replace_with_backup(orig: &Path, new: &Path, target: &Path, dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("der Sicherungsordner {} lässt sich nicht anlegen ({e})", dir.display()))?;
    let name = dir.join(orig.file_name().ok_or("das Original hat keinen Namen")?);
    let kept_at = std::iter::once(name.clone()).chain((2..1000).map(|n| with_stem_suffix(&name, &format!(" ({n})")))).find(|p| !p.exists()).ok_or("im Sicherungsordner ist kein Name mehr frei")?;
    watch::own(&kept_at);
    if let Err(e) = std::fs::rename(orig, &kept_at) {
        // Another drive: renaming doesn't work there. Copying and deleting would be a permanent delete, the program doesn't do that on its own
        const OTHER_DRIVE: i32 = 17;
        return Err(if e.raw_os_error() == Some(OTHER_DRIVE) { "der Sicherungsordner liegt auf einem anderen Laufwerk, das geht nur auf demselben".into() } else { format!("das Original ist gesperrt oder schreibgeschützt ({e})") });
    }
    let r = if target.exists() { Err(format!("{} gibt es schon", target.display())) } else { finish_file(new, target) };
    if let Err(why) = r {
        return Err(match finish_file(&kept_at, orig) {
            Ok(()) => {
                watch::own_done(orig);
                why
            }
            Err(e) => format!("{why} – das Original liegt jetzt unter {} ({e})", kept_at.display()),
        });
    }
    watch::own_done(&kept_at);
    watch::own_done(target);
    Ok(kept_at)
}

/// Where the original is after `put_aside`.
pub enum Destination {
    /// Recycle bin or backup folder, with a complete sentence
    RecycleBin(String),
    Folder(PathBuf),
    /// gone for good, only if the user explicitly switched that on for this folder
    Deleted,
}

/// Puts the original away without `new` taking its place. `to`: "papierkorb" (recycle bin), "loeschen" (delete) or a folder. Never overwrites
/// anything.
pub fn put_aside(ctx: &Ctx, orig: &Path, new: &Path, to: &str, progress: &dyn Fn(f64)) -> Result<Destination, String> {
    let bytes = orig.metadata().map_or(0, |m| m.len());
    if to == "loeschen" {
        delete_for_good(orig, new)?;
        remember(orig, new, bytes, "geloescht", None);
        return Ok(Destination::Deleted);
    }
    if to != "papierkorb" {
        return library::move_into(ctx, orig, Path::new(to), progress).map(Destination::Folder);
    }
    if let Some(dir) = backup(orig) {
        let kept_at = library::move_into(ctx, orig, &dir, progress)?;
        remember(orig, new, bytes, "gesichert", Some(kept_at));
        return Ok(Destination::RecycleBin("Das Original liegt jetzt im Sicherungsordner.".into()));
    }
    library::recycle(orig)?;
    remember(orig, new, bytes, "papierkorb", None);
    Ok(Destination::RecycleBin("Das Original liegt jetzt im Papierkorb.".into()))
}

/// Delete the original for good. The result really has to be on the disk first (power cut), otherwise it stays.
fn delete_for_good(orig: &Path, new: &Path) -> Result<(), String> {
    if orig.metadata().is_ok_and(|m| m.permissions().readonly()) {
        return Err("es ist schreibgeschützt".into());
    }
    if new.metadata().map_or(0, |m| m.len()) == 0 {
        return Err("das Ergebnis fehlt oder ist leer".into());
    }
    std::fs::File::options().write(true).open(new).and_then(|f| f.sync_all()).map_err(|e| format!("das Ergebnis ist gesperrt oder nicht sicher gespeichert ({e})"))?;
    let mut last_error = None;
    for n in 0..6 {
        if n > 0 {
            std::thread::sleep(std::time::Duration::from_millis(250)); // virus scanners and preview pictures hold on to files for a moment
        }
        match std::fs::remove_file(orig) {
            Ok(()) => return Ok(()),
            Err(e) => last_error = Some(e),
        }
    }
    Err(format!("es ließ sich nicht löschen ({})", last_error.unwrap()))
}

/// An entry in the recycle bin: from where, how large, when, and under which name the data is there.
#[derive(Debug, PartialEq)]
struct BinEntry {
    original: PathBuf,
    bytes: u64,
    t: u64,
    data: PathBuf,
}

/// Content of a `$I…` file: version, size, time (100 ns since 1601), length of the name, name in UTF-16. Before Windows 10 always 260 characters.
fn parse_bin_entry(b: &[u8]) -> Option<(PathBuf, u64, u64)> {
    let number = |a: usize| b.get(a..a + 8).map(|x| u64::from_le_bytes(x.try_into().unwrap()));
    let name = match number(0)? {
        2 => b.get(28..)?,
        1 => b.get(24..)?,
        _ => return None,
    };
    let w: Vec<u16> = name.chunks_exact(2).map(|x| u16::from_le_bytes([x[0], x[1]])).take_while(|c| *c != 0).collect();
    Some((String::from_utf16(&w).ok()?.into(), number(8)?, (number(16)? / 10_000).saturating_sub(11_644_473_600_000)))
}

/// Recycle bins on the drives of these files. Those of other users can't be read and drop out by themselves.
fn bin_entries(l: &[Entry]) -> Vec<BinEntry> {
    let mut roots: Vec<PathBuf> = l.iter().filter_map(|e| e.original.ancestors().last().map(|p| p.join("$Recycle.Bin"))).collect();
    roots.sort();
    roots.dedup();
    let mut out = Vec::new();
    for account in roots.iter().flat_map(|w| std::fs::read_dir(w).into_iter().flatten().flatten()) {
        for f in std::fs::read_dir(account.path()).into_iter().flatten().flatten() {
            let n = f.file_name().to_string_lossy().into_owned();
            let Some(rest) = n.strip_prefix("$I") else { continue };
            let data = f.path().with_file_name(format!("$R{rest}"));
            if let Some((original, bytes, t)) = std::fs::read(f.path()).ok().and_then(|b| parse_bin_entry(&b)).filter(|_| data.is_file()) {
                out.push(BinEntry { original, bytes, t, data });
            }
        }
    }
    out
}

/// Does this entry of the recycle bin belong to this replacement? Same path and same size, matching time.
fn belongs(e: &Entry, k: &BinEntry) -> bool {
    k.bytes == e.bytes && k.t <= e.t + 5_000 && e.t <= k.t + 120_000 && k.original.to_string_lossy().eq_ignore_ascii_case(&e.original.to_string_lossy())
}

fn locate<'a>(e: &Entry, k: &'a [BinEntry]) -> Option<&'a BinEntry> {
    k.iter().filter(|k| belongs(e, k)).max_by_key(|k| k.t)
}

/// For the overview, newest first: { …Entry, da: "papierkorb" | "gesichert" | "weg" (gone) | "geloescht" }
pub fn list() -> Value {
    let l = ledger().map(|p| read_ledger(&p)).unwrap_or_default();
    let k = bin_entries(&l);
    json!(l.iter().rev().map(|e| {
        let there = match e.how.as_str() {
            "gesichert" if e.backup.as_ref().is_some_and(|p| p.is_file()) => "gesichert",
            "papierkorb" if locate(e, &k).is_some() => "papierkorb",
            "geloescht" => "geloescht",
            _ => "weg",
        };
        let mut v = json!(e);
        v["da"] = json!(there);
        v["neu_da"] = json!(e.new.is_file());
        v
    }).collect::<Vec<_>>())
}

/// Free name for what is brought back: the old one, otherwise "Film (Original).mp4".
fn free_name(orig: &Path) -> Result<PathBuf, String> {
    let suffix = |n: u32| if n == 1 { " (Original)".to_string() } else { format!(" (Original {n})") };
    std::iter::once(orig.to_path_buf()).chain((1..100).map(|n| with_stem_suffix(orig, &suffix(n)))).find(|p| !p.exists()).ok_or_else(|| "dort ist kein Name mehr frei".into())
}

/// Put the original back next to the new file. The new one stays.
pub fn restore(t: u64) -> Result<Value, String> {
    let _lock = LEDGER.lock().unwrap();
    let p = ledger().ok_or("Das Buch der Originale fehlt.")?;
    let mut l = read_ledger(&p);
    let i = l.iter().position(|e| e.t == t).ok_or("Dieser Eintrag ist unbekannt.")?;
    let e = l[i].clone();
    let to = free_name(&e.original)?;
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir).map_err(|x| format!("{}: {x}", dir.display()))?;
    }
    watch::own(&to);
    let k = bin_entries(std::slice::from_ref(&e));
    let from = match (&e.backup, locate(&e, &k)) {
        (Some(a), _) if a.is_file() => a.clone(),
        (None, Some(k)) => k.data.clone(),
        _ => return Err("Das Original ist nicht mehr da. Der Papierkorb wurde wohl geleert.".into()),
    };
    std::fs::rename(&from, &to).map_err(|x| format!("{}: {x}", to.display()))?;
    if e.backup.is_none() {
        // Without its data the entry would only be a ghost in the recycle bin
        let n = from.file_name().unwrap().to_string_lossy().replacen("$R", "$I", 1);
        let _ = std::fs::remove_file(from.with_file_name(n));
    }
    if let Some(d) = from.parent().filter(|d| d.file_name().is_some_and(|n| n == FOLDER)) {
        let _ = std::fs::remove_dir(d); // only works if it is empty now
    }
    watch::own_done(&to);
    l.remove(i);
    write_ledger(&p, &l)?;
    Ok(json!(to))
}

/// Put backed-up originals into the recycle bin, at the push of a button. If there is none, the file stays where it is.
pub fn recycle_backups(which: &[u64]) -> Result<Value, String> {
    let _lock = LEDGER.lock().unwrap();
    let p = ledger().ok_or("Das Buch der Originale fehlt.")?;
    let mut l = read_ledger(&p);
    let (mut n, mut bytes, mut error) = (0, 0, String::new());
    for e in l.iter_mut().filter(|e| which.contains(&e.t) && e.how == "gesichert") {
        let Some(a) = e.backup.clone().filter(|a| a.is_file()) else { continue };
        match to_recycle_bin(&a) {
            Ok(()) => {
                n += 1;
                bytes += e.bytes;
                // from now on the place in the recycle bin counts, it has the name from the backup folder
                (e.original, e.how, e.backup, e.t) = (a, "papierkorb".into(), None, now() + n);
            }
            Err(x) => error = x,
        }
    }
    write_ledger(&p, &l)?;
    if n == 0 && !error.is_empty() { Err(error) } else { Ok(json!({ "n": n, "bytes": bytes, "fehler": error })) }
}

/// Recycle bin, but only one that really keeps the file: a second link holds on to it for that long (like jobs::replace_original).
fn to_recycle_bin(p: &Path) -> Result<(), String> {
    let halt = with_stem_suffix(p, &format!(".sicherung-{}", std::process::id()));
    watch::own(&halt);
    std::fs::hard_link(p, &halt).map_err(|_| "Auf diesem Laufwerk lässt sich nicht sicherstellen, dass die Datei im Papierkorb landet.".to_string())?;
    let names = win::link_count(&halt);
    let r = ff::to_trash(p);
    if r.is_err() || p.exists() || names.is_none() || win::link_count(&halt) != names {
        if p.exists() {
            let _ = std::fs::remove_file(&halt);
        } else {
            std::fs::rename(&halt, p).map_err(|e| format!("{} heißt jetzt {} ({e})", p.display(), halt.display()))?;
        }
        return Err(r.err().unwrap_or_else(|| "Hier gibt es keinen Papierkorb, die Datei bleibt im Sicherungsordner.".into()));
    }
    let _ = std::fs::remove_file(&halt);
    Ok(())
}

/// Forget entries (only the ledger, no files).
pub fn forget(which: &[u64]) -> Result<Value, String> {
    let _lock = LEDGER.lock().unwrap();
    let p = ledger().ok_or("Das Buch der Originale fehlt.")?;
    let l: Vec<Entry> = read_ledger(&p).into_iter().filter(|e| !which.contains(&e.t)).collect();
    write_ledger(&p, &l).map(|_| Value::Null)
}

/// Is the path inside a backup folder of this program?
pub fn in_backup_folder(p: &Path) -> bool {
    p.components().any(|c| c.as_os_str().eq_ignore_ascii_case(FOLDER)) || BACKUP.lock().unwrap().as_ref().is_some_and(|d| !d.as_os_str().is_empty() && p.starts_with(d) && p != d.as_path())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recycle_bin_entry_is_read() {
        let path = "D:\\Clips\\Übung.mp4";
        let mut b = Vec::new();
        b.extend(2u64.to_le_bytes());
        b.extend(1234u64.to_le_bytes());
        b.extend(((1_800_000_000_000u64 + 11_644_473_600_000) * 10_000).to_le_bytes());
        b.extend((path.encode_utf16().count() as u32 + 1).to_le_bytes());
        path.encode_utf16().chain([0]).for_each(|c| b.extend(c.to_le_bytes()));
        assert_eq!(parse_bin_entry(&b), Some((path.into(), 1234, 1_800_000_000_000)));
        assert_eq!(parse_bin_entry(&b[..20]), None);
        assert_eq!(parse_bin_entry(&[9; 40]), None);
        let e = Entry { t: 1_800_000_001_000, original: "d:\\clips\\übung.mp4".replace('ü', "Ü").into(), new: "x".into(), bytes: 1234, new_bytes: 0, how: "papierkorb".into(), backup: None };
        let k = BinEntry { original: path.into(), bytes: 1234, t: 1_800_000_000_000, data: "r".into() };
        assert!(belongs(&e, &k));
        assert!(!belongs(&Entry { bytes: 1, ..e.clone() }, &k) && !belongs(&Entry { t: e.t + 900_000, ..e }, &k));
    }

    #[test]
    fn backup_instead_of_recycle_bin() {
        let d = std::env::temp_dir().join(format!("g2p-sichern-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let (o, n) = (d.join("a.mp4"), d.join("a.g2p-neu.mkv"));
        for k in 0..2 {
            std::fs::write(&o, format!("alt{k}")).unwrap();
            std::fs::write(&n, "neu").unwrap();
            let _ = std::fs::remove_file(d.join("a.mkv"));
            replace_with_backup(&o, &n, &d.join("a.mkv"), &d.join(FOLDER)).unwrap();
        }
        let content = |p: &str| std::fs::read_to_string(d.join(p)).unwrap();
        assert_eq!((content("a.mkv"), content("GPU2Pass-Originale/a.mp4"), content("GPU2Pass-Originale/a (2).mp4")), ("neu".into(), "alt0".into(), "alt1".into()), "ein zweites überschreibt das erste nicht");
        assert!(!o.exists() && in_backup_folder(&d.join(FOLDER).join("a.mp4")) && !in_backup_folder(&o));
        // Target taken: the original comes back
        std::fs::write(&o, "alt").unwrap();
        std::fs::write(&n, "neu").unwrap();
        assert!(replace_with_backup(&o, &n, &d.join("a.mkv"), &d.join(FOLDER)).is_err());
        assert_eq!((content("a.mp4"), n.exists()), ("alt".into(), true));
        assert_eq!(free_name(&o).unwrap(), d.join("a (Original).mp4"));
        std::fs::remove_dir_all(d).unwrap();
    }
}
