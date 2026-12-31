// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Move, copy and rename files, put them into the recycle bin, and take back each of these steps.
//! Principles: nothing that exists is ever overwritten. Files are only deleted after a checked copy to another drive.
//! Only what Windows really keeps goes into the recycle bin.

use super::{store, inventory, ms, text};
use crate::ff::{self, Ctx, CANCELLED};
use crate::jobs::with_stem_suffix;
use crate::media::write_text;
use crate::module::Api;
use crate::{watch, win};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::hash::Hasher;
use std::io::{Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

#[link(name = "kernel32")]
extern "system" {
    fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    fn GetDiskFreeSpaceExW(dir: *const u16, free: *mut u64, total: *mut u64, total_free: *mut u64) -> i32;
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
struct Pair {
    #[serde(rename = "von")]
    from: String,
    #[serde(rename = "nach")]
    to: String,
}

/// A step that can be taken back.
#[derive(Clone, Serialize, Deserialize, Debug)]
struct Step {
    id: String,
    t: u64,
    /// "verschieben" (move, also rename) | "kopieren" (copy) | "papierkorb" (recycle bin)
    #[serde(rename = "art")]
    kind: String,
    #[serde(rename = "titel")]
    title: String,
    #[serde(rename = "paare")]
    pairs: Vec<Pair>,
    /// folders created along the way, the deepest last
    #[serde(rename = "ordner", default)]
    folders: Vec<String>,
}

static RUNNING: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);
const EXISTS: &str = "Dort gibt es schon eine Datei mit diesem Namen.";

pub fn end() {
    if let Some(c) = RUNNING.lock().unwrap().as_ref() {
        c.cancel();
    }
}

fn paths(l: &Value) -> Vec<Pair> {
    serde_json::from_value(l.clone()).unwrap_or_default()
}

/// For calls to Windows: with a zero at the end, long paths in the form Windows wants for them.
fn w(p: &Path) -> Vec<u16> {
    let s = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    let t = s.to_string_lossy();
    let mut v: Vec<u16> = if t.len() < 240 || t.starts_with(r"\\?\") {
        s.as_os_str().encode_wide().collect()
    } else if let Some(unc) = t.strip_prefix(r"\\") {
        format!(r"\\?\UNC\{unc}").encode_utf16().collect()
    } else {
        format!(r"\\?\{t}").encode_utf16().collect()
    };
    v.push(0);
    v
}

// --------------------------------------------------------------------------- drives

/// Free and total space per drive; without numbers if it is missing right now.
pub fn drives(paths: &[String]) -> Value {
    json!(paths.iter().map(|p| {
        let (mut free, mut total, mut all) = (0u64, 0u64, 0u64);
        let mut v = std::ffi::OsString::from(p);
        v.push("\\");
        let v = win::wide(&v);
        // SAFETY: `v` ends with a zero, the three numbers live until after the call.
        let there = unsafe { GetDiskFreeSpaceExW(v.as_ptr(), &mut free, &mut total, &mut all) } != 0;
        if there { json!({ "pfad": p, "da": true, "frei": free, "gesamt": total }) } else { json!({ "pfad": p, "da": false }) }
    }).collect::<Vec<_>>())
}

// --------------------------------------------------------------------------- checking

/// What Windows doesn't accept as a name.
fn name_problem(p: &Path) -> Option<&'static str> {
    if !p.is_absolute() {
        return Some("Das Ziel ist kein vollständiger Pfad.");
    }
    for c in p.components() {
        let std::path::Component::Normal(n) = c else {
            if matches!(c, std::path::Component::ParentDir | std::path::Component::CurDir) {
                return Some("Dieser Name ist unter Windows nicht erlaubt.");
            }
            continue;
        };
        let n = n.to_string_lossy();
        let stem = n.split('.').next().unwrap_or_default().trim_end().to_lowercase();
        let device_name = ["con", "prn", "aux", "nul"].contains(&stem.as_str()) || stem.len() == 4 && (stem.starts_with("com") || stem.starts_with("lpt")) && stem.ends_with(|c: char| c.is_ascii_digit());
        if n.encode_utf16().count() > 250 {
            return Some("Der Name ist zu lang.");
        }
        if device_name || n.ends_with([' ', '.']) || n.chars().any(|c| c < ' ' || r#"<>:"/\|?*"#.contains(c)) {
            return Some("Dieser Name ist unter Windows nicht erlaubt.");
        }
    }
    p.file_stem().filter(|s| !s.to_string_lossy().trim().is_empty()).is_none().then_some("Der Name ist leer.")
}

/// Subtitles that belong to the video: same name, at most a language code in between.
fn companions(p: &Pair, content: &[PathBuf]) -> Vec<Pair> {
    let (from, to) = (Path::new(&p.from), Path::new(&p.to));
    let (Some(stem), Some(new)) = (from.file_stem().map(|s| s.to_string_lossy().to_lowercase()), to.file_stem().map(|s| s.to_string_lossy().into_owned())) else { return Vec::new() };
    content.iter().filter_map(|f| {
        let name = f.file_name()?.to_string_lossy().into_owned();
        let rest = name.to_lowercase().strip_prefix(&stem)?.strip_prefix('.')?.to_string();
        let parts: Vec<&str> = rest.split('.').collect();
        let extension = ["srt", "ass", "ssa", "vtt", "sub", "idx"].contains(parts.last()?);
        let short = parts.len() == 1 || parts.len() == 2 && (2..=3).contains(&parts[0].len()) && parts[0].bytes().all(|b| b.is_ascii_alphabetic());
        (extension && short).then(|| Pair { from: f.to_string_lossy().into_owned(), to: to.with_file_name(format!("{new}{}", &name[name.len() - rest.len() - 1..])).to_string_lossy().into_owned() })
    }).collect()
}

/// Order in which nothing is in the way: if 1 becomes 2 and 2 becomes 3, the 2 goes first. What is left swaps in a circle.
fn order(pairs: Vec<Pair>) -> (Vec<Pair>, Vec<Pair>) {
    let mut taken: HashMap<String, usize> = HashMap::new();
    pairs.iter().for_each(|p| *taken.entry(inventory::key(&p.from)).or_default() += 1);
    let (mut out, mut rest) = (Vec::new(), pairs);
    loop {
        let before = out.len();
        let mut later = Vec::new();
        for p in rest {
            let (from, to) = (inventory::key(&p.from), inventory::key(&p.to));
            if from != to && taken.contains_key(&to) {
                later.push(p);
            } else {
                taken.remove(&from);
                out.push(p);
            }
        }
        rest = later;
        if rest.is_empty() || out.len() == before {
            return (out, rest);
        }
    }
}

/// `{"art": "verschieben" | "kopieren", "paare": [{von, nach}]}` → per pair a `fehler` (empty = works) and what comes along.
pub fn check(a: &Value) -> Result<Value, String> {
    let (pairs, copy) = (paths(&a["paare"]), text(a, "art") == "kopieren");
    let sources: HashSet<String> = pairs.iter().map(|p| inventory::key(&p.from)).collect();
    let mut targets: HashMap<String, usize> = HashMap::new();
    pairs.iter().for_each(|p| *targets.entry(inventory::key(&p.to)).or_default() += 1);
    let cycle: HashSet<String> = if copy { HashSet::new() } else { order(pairs.clone()).1.into_iter().map(|p| inventory::key(&p.from)).collect() };
    let mut content: HashMap<PathBuf, Vec<PathBuf>> = HashMap::new();
    let mut needed: HashMap<String, u64> = HashMap::new();
    let out: Vec<Value> = pairs.iter().map(|p| {
        let (from, to, vk, nk) = (Path::new(&p.from), Path::new(&p.to), inventory::key(&p.from), inventory::key(&p.to));
        let same = !copy && p.from == p.to; // a copy always needs a name of its own
        let moves_away = !copy && sources.contains(&nk);
        let error = if same {
            ""
        } else if !from.is_file() {
            "Die Datei ist nicht mehr da."
        } else if let Some(f) = name_problem(to) {
            f
        } else if targets[&nk] > 1 {
            "Zwei Dateien bekämen denselben Namen."
        } else if cycle.contains(&vk) {
            "Die Namen würden im Kreis getauscht."
        } else if (copy || vk != nk) && to.exists() && !moves_away {
            EXISTS
        } else {
            ""
        };
        if error.is_empty() && !same && (copy || drive(from) != drive(to)) {
            *needed.entry(drive(to)).or_default() += from.metadata().map_or(0, |m| m.len());
        }
        let add = if error.is_empty() && !same {
            let dir = from.parent().unwrap_or(from).to_path_buf();
            let l = content.entry(dir.clone()).or_insert_with(|| std::fs::read_dir(&dir).map(|rd| rd.flatten().map(|e| e.path()).filter(|p| !ff::is_video(p)).collect()).unwrap_or_default());
            companions(p, l).into_iter().filter(|d| !Path::new(&d.to).exists()).collect()
        } else {
            Vec::new()
        };
        json!({ "von": p.from, "nach": p.to, "fehler": error, "gleich": same, "dazu": add })
    }).collect();
    let full = needed.iter().find_map(|(l, n)| {
        let free = win::free_space(Path::new(&format!("{l}\\"))).ok()?;
        (*n > free).then(|| json!({ "laufwerk": l, "braucht": n, "frei": free }))
    });
    Ok(json!({ "paare": out, "voll": full }))
}

/// "d:" or "\\server\share", in lower case.
fn drive(p: &Path) -> String {
    let t = inventory::key(&p.to_string_lossy());
    if t.starts_with(r"\\") { t.split('\\').take(4).collect::<Vec<_>>().join("\\") } else { t.chars().take(2).collect() }
}

// --------------------------------------------------------------------------- moving

fn plain_error(e: &std::io::Error) -> String {
    match e.raw_os_error() {
        Some(32 | 33) => "Die Datei wird gerade von einem anderen Programm benutzt.".into(),
        Some(5 | 19) => "Kein Schreibrecht: Ordner oder Datei sind geschützt.".into(),
        Some(80 | 183) => EXISTS.into(),
        Some(112 | 39) => "Der Datenträger ist voll.".into(),
        Some(2 | 3) => "Die Datei ist nicht mehr da.".into(),
        _ => e.to_string(),
    }
}

/// Rename on the same drive. Fails if the target exists (unlike `std::fs::rename`).
fn rename(from: &Path, to: &Path) -> std::io::Result<()> {
    let (a, b) = (w(from), w(to));
    let start = Instant::now();
    loop {
        // SAFETY: both texts end with a zero and live until after the call.
        if unsafe { MoveFileExW(a.as_ptr(), b.as_ptr(), 0) } != 0 {
            return Ok(());
        }
        let e = std::io::Error::last_os_error();
        // Virus scanners and a player that was just closed hold on to files for a moment
        if !matches!(e.raw_os_error(), Some(32 | 33)) || start.elapsed() > Duration::from_secs(3) {
            return Err(e);
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

/// Create missing folders and remember them, so that undo can remove them again.
fn create_folders(dir: &Path, new: &mut Vec<String>) -> Result<(), String> {
    let missing: Vec<&Path> = dir.ancestors().take_while(|p| !p.is_dir()).collect();
    for p in missing.into_iter().rev() {
        std::fs::create_dir(p).map_err(|e| format!("Der Ordner {} lässt sich nicht anlegen: {}", p.display(), plain_error(&e)))?;
        new.push(p.to_string_lossy().into_owned());
    }
    Ok(())
}

/// Copy through a temporary file, then read it back and compare. Only then it gets its name.
fn copy_file(ctx: &Ctx, from: &Path, to: &Path, progress: &mut dyn FnMut(u64)) -> Result<(), String> {
    let meta = from.metadata().map_err(|e| plain_error(&e))?;
    let tmp = with_stem_suffix(to, &format!(".{}.unfertig", std::process::id()));
    let mut run = || -> Result<(), String> {
        let error = |e: std::io::Error| plain_error(&e);
        let mut q = std::fs::File::open(from).map_err(error)?;
        let mut z = std::fs::File::create_new(&tmp).map_err(error)?;
        let mut buffer = vec![0u8; 4 << 20];
        let mut checksum = |f: &mut std::fs::File, mut target: Option<&mut std::fs::File>, progress: &mut dyn FnMut(u64)| -> Result<(u64, u64), String> {
            let (mut h, mut n) = (std::collections::hash_map::DefaultHasher::new(), 0u64);
            loop {
                if ctx.cancelled() {
                    return Err(CANCELLED.into());
                }
                let k = f.read(&mut buffer).map_err(|e| plain_error(&e))?;
                if k == 0 {
                    return Ok((h.finish(), n));
                }
                h.write(&buffer[..k]);
                n += k as u64;
                if let Some(z) = target.as_mut() {
                    z.write_all(&buffer[..k]).map_err(|e| plain_error(&e))?;
                }
                progress(k as u64 / 2); // writing and reading back count for half each
            }
        };
        let written_sum = checksum(&mut q, Some(&mut z), progress)?;
        let times = std::fs::FileTimes::new().set_modified(meta.modified().map_err(error)?);
        let times = match meta.created() {
            Ok(t) => std::os::windows::fs::FileTimesExt::set_created(times, t),
            Err(_) => times,
        };
        z.set_times(times).map_err(error)?;
        z.sync_all().map_err(error)?;
        drop(z);
        let read_sum = checksum(&mut std::fs::File::open(&tmp).map_err(error)?, None, progress)?;
        let after = from.metadata().map_err(error)?;
        if written_sum != read_sum || written_sum.1 != after.len() || after.modified().ok() != meta.modified().ok() {
            return Err("Die Kopie stimmt nicht mit dem Original überein. Das Original bleibt, wo es ist.".into());
        }
        rename(&tmp, to).map_err(error)
    };
    run().inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

fn move_file(ctx: &Ctx, p: &Pair, copy: bool, folders: &mut Vec<String>, progress: &mut dyn FnMut(u64)) -> Result<(), String> {
    let (from, to) = (Path::new(&p.from), Path::new(&p.to));
    if inventory::key(&p.from) != inventory::key(&p.to) && to.exists() {
        return Err(EXISTS.into());
    }
    create_folders(to.parent().ok_or("Das Ziel hat keinen Ordner.")?, folders)?;
    watch::own(to); // a watched folder must not take it for a new recording
    let r = if copy {
        copy_file(ctx, from, to, progress)
    } else {
        match rename(from, to) {
            Err(e) if e.raw_os_error() == Some(17) => {
                copy_file(ctx, from, to, progress)?;
                std::fs::remove_file(from).map_err(|e| {
                    let _ = std::fs::remove_file(to);
                    plain_error(&e)
                })
            }
            r => r.map_err(|e| plain_error(&e)),
        }
    };
    watch::own_done(to);
    r
}

/// Move a file into a folder, also to another drive (a checked copy then). If the name is taken, it is called "Name (2)".
pub(crate) fn move_into(ctx: &Ctx, from: &Path, dir: &Path, progress: &dyn Fn(f64)) -> Result<PathBuf, String> {
    if !dir.is_absolute() {
        return Err("Das Ziel ist kein vollständiger Pfad.".into());
    }
    let name = dir.join(from.file_name().ok_or("Der Name ist leer.")?);
    if inventory::key(&from.to_string_lossy()) == inventory::key(&name.to_string_lossy()) {
        return Ok(from.to_path_buf()); // is there already
    }
    let to = std::iter::once(name.clone()).chain((2..1000).map(|n| with_stem_suffix(&name, &format!(" ({n})")))).find(|p| !p.exists()).ok_or(EXISTS)?;
    let whole = from.metadata().map_or(1, |m| m.len()).max(1) as f64;
    let mut so_far = 0;
    let pair = Pair { from: from.to_string_lossy().into_owned(), to: to.to_string_lossy().into_owned() };
    move_file(ctx, &pair, false, &mut Vec::new(), &mut |n| {
        so_far += n;
        progress((so_far as f64 / whole).min(1.0));
    })?;
    Ok(to)
}

/// Takes the one slot for file work and frees it when leaving.
struct Busy(Arc<Ctx>);
impl Busy {
    fn new() -> Result<Self, String> {
        let mut l = RUNNING.lock().unwrap();
        if l.is_some() {
            return Err("Es werden gerade schon Dateien verschoben oder kopiert.".into());
        }
        let c = Arc::new(Ctx::default());
        *l = Some(c.clone());
        Ok(Busy(c))
    }
}
impl Drop for Busy {
    fn drop(&mut self) {
        *RUNNING.lock().unwrap() = None;
    }
}

struct Outcome {
    ok: Vec<Pair>,
    error: Vec<Value>,
    folders: Vec<String>,
    cancelled: bool,
}

fn move_all(api: &Api, ctx: &Ctx, pairs: Vec<Pair>, copy: bool) -> Outcome {
    let mut e = Outcome { ok: Vec::new(), error: Vec::new(), folders: Vec::new(), cancelled: false };
    let (pairs, cycle) = if copy { (pairs, Vec::new()) } else { order(pairs) };
    e.error.extend(cycle.iter().map(|p| json!({ "von": p.from, "text": "Die Namen würden im Kreis getauscht." })));
    let size = |p: &Pair| Path::new(&p.from).metadata().map_or(0, |m| m.len());
    let total: u64 = pairs.iter().map(size).sum::<u64>().max(1);
    let (mut bytes, mut last_report, n) = (0u64, Instant::now(), pairs.len());
    for (i, p) in pairs.into_iter().enumerate() {
        if ctx.cancelled() {
            e.cancelled = true;
            break;
        }
        let g = size(&p);
        let name = Path::new(&p.from).file_name().unwrap_or_default().to_string_lossy().into_owned();
        let mut included = 0;
        let mut progress = |k: u64| {
            included += k;
            if last_report.elapsed() > Duration::from_millis(120) {
                last_report = Instant::now();
                (api.emit)("mediathek-aktion", json!({ "fertig": i, "gesamt": n, "anteil": (bytes + included.min(g)) as f64 / total as f64, "name": name }));
            }
        };
        progress(0);
        match move_file(ctx, &p, copy, &mut e.folders, &mut progress) {
            Ok(()) => e.ok.push(p),
            Err(t) if t == CANCELLED => {
                e.cancelled = true;
                break;
            }
            Err(t) => e.error.push(json!({ "von": p.from, "text": t })),
        }
        bytes += g;
    }
    e
}

/// Inventory and "recent recordings" know the new place afterwards.
fn follow_up(ok: &[Pair], copy: bool) {
    let pairs: Vec<_> = ok.iter().map(|p| (p.from.clone(), p.to.clone())).collect();
    inventory::relocate(&pairs, copy);
}

/// Run `{"art", "titel", "paare", "dazu"}`. `dazu` = id of an earlier step: both together are one step then and are taken back at once.
/// The plan is written down first: undo works even after a crash in the middle.
pub fn execute(api: &Api, a: &Value) -> Result<Value, String> {
    let busy = Busy::new()?;
    let kind = text(a, "art");
    if !["verschieben", "kopieren"].contains(&kind.as_str()) {
        return Err("Unbekannte Dateiaktion.".into());
    }
    let pairs: Vec<Pair> = paths(&a["paare"]).into_iter().filter(|p| p.from != p.to).collect();
    if let Some(f) = pairs.iter().find_map(|p| name_problem(Path::new(&p.to))) {
        return Err(f.into());
    }
    let add = text(a, "dazu");
    let old = { let _b = LEDGER.lock().unwrap(); ledger().into_iter().find(|s| !add.is_empty() && s.id == add && s.kind == kind && s.pairs.len() < 2000) };
    let (id, earlier, stale_folders) = old.map_or((new_id(), Vec::new(), Vec::new()), |s| (s.id, s.pairs, s.folders));
    let with_earlier = |l: &[Pair]| earlier.iter().chain(l).cloned().collect::<Vec<_>>();
    let mut s = Step { id, t: now(), kind: kind.clone(), title: text(a, "titel"), pairs: with_earlier(&pairs), folders: stale_folders.clone() };
    remember_step(&s)?;
    let e = move_all(api, &busy.0, pairs, kind == "kopieren");
    (s.pairs, s.folders) = (with_earlier(&e.ok), stale_folders.into_iter().chain(e.folders).collect());
    remember_step(&s)?;
    follow_up(&e.ok, kind == "kopieren");
    Ok(json!({ "id": s.id, "ok": e.ok, "fehler": e.error, "abgebrochen": e.cancelled }))
}

// --------------------------------------------------------------------------- recycle bin

/// Into the recycle bin, but only if the file really arrives there. With network drives, files that are too large or a recycle bin that is switched
/// off Windows otherwise deletes for good. So a second link holds on to the file until that is checked (like `jobs::replace_original`).
pub(crate) fn recycle(p: &Path) -> Result<(), String> {
    if !p.is_file() {
        return Err("Die Datei ist nicht mehr da.".into());
    }
    let keep = with_stem_suffix(p, &format!(".sicherung-{}", std::process::id()));
    watch::own(&keep);
    std::fs::hard_link(p, &keep).map_err(|_| "Auf diesem Laufwerk gibt es keinen sicheren Papierkorb. Die Datei bleibt, wo sie ist.".to_string())?;
    let names = win::link_count(&keep);
    let r = ff::to_trash(p);
    if p.exists() {
        let _ = std::fs::remove_file(&keep);
        return Err(r.err().unwrap_or_else(|| "Die Datei ließ sich nicht in den Papierkorb legen.".into()));
    }
    if names.is_none() || win::link_count(&keep) != names {
        rename(&keep, p).map_err(|e| format!("Die Datei heißt jetzt {} ({e})", keep.display()))?;
        watch::own_done(p);
        return Err("Hier gibt es keinen Papierkorb, die Datei wäre endgültig weg. Sie bleibt, wo sie ist.".into());
    }
    let _ = std::fs::remove_file(&keep);
    Ok(())
}

pub fn recycle_bin(l: &[String]) -> Result<Value, String> {
    let busy = Busy::new()?;
    let (mut ok, mut error) = (Vec::new(), Vec::new());
    for p in l {
        if busy.0.cancelled() {
            break;
        }
        match recycle(Path::new(p)) {
            Ok(()) => ok.push(p.clone()),
            Err(t) => error.push(json!({ "von": p, "text": t })),
        }
    }
    let s = Step { id: new_id(), t: now(), kind: "papierkorb".into(), title: String::new(), pairs: ok.iter().map(|p| Pair { from: p.clone(), to: String::new() }).collect(), folders: Vec::new() };
    if !ok.is_empty() {
        remember_step(&s)?;
        inventory::forget(&ok);
    }
    Ok(json!({ "id": s.id, "ok": ok, "fehler": error }))
}

/// Description of a file in the recycle bin (`$I…`): time (ms since 1970) and original path.
fn parse_description(b: &[u8]) -> Option<(u64, String)> {
    let number = |i: usize| b.get(i..i + 8).map(|x| u64::from_le_bytes(x.try_into().unwrap()));
    let (version, time) = (number(0)?, number(16)?);
    let roh = match version {
        1 => b.get(24..)?,
        2 => b.get(28..)?,
        _ => return None,
    };
    let t: Vec<u16> = roh.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|c| *c != 0).collect();
    Some(((time / 10_000).saturating_sub(11_644_473_600_000), String::from_utf16(&t).ok()?))
}

/// Out of the recycle bin back to the old place. If the same path is in there several times, the file deleted last counts.
fn bring_back(p: &Path) -> Result<(), String> {
    if p.exists() {
        return Err(EXISTS.into());
    }
    let target = inventory::key(&p.to_string_lossy());
    let mut found: Vec<(u64, PathBuf)> = Vec::new();
    for account in std::fs::read_dir(format!(r"{}\$Recycle.Bin", drive(p))).into_iter().flatten().flatten() {
        for f in std::fs::read_dir(account.path()).into_iter().flatten().flatten().filter(|f| f.file_name().to_string_lossy().starts_with("$I")) {
            if let Some((t, _)) = std::fs::read(f.path()).ok().and_then(|b| parse_description(&b)).filter(|x| inventory::key(&x.1) == target) {
                found.push((t, f.path()));
            }
        }
    }
    let (_, info) = found.into_iter().max().ok_or("Die Datei liegt nicht mehr im Papierkorb.")?;
    let content = info.with_file_name(info.file_name().unwrap().to_string_lossy().replacen("$I", "$R", 1));
    create_folders(p.parent().ok_or("Das Ziel hat keinen Ordner.")?, &mut Vec::new())?;
    watch::own(p);
    rename(&content, p).map_err(|e| plain_error(&e))?;
    watch::own_done(p);
    let _ = std::fs::remove_file(info); // only the empty description is left
    Ok(())
}

// --------------------------------------------------------------------------- undo

fn now() -> u64 {
    ms(Ok(SystemTime::now()))
}

fn new_id() -> String {
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    format!("{}-{}-{}", now(), std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
}

static LEDGER: Mutex<()> = Mutex::new(());

fn ledger() -> Vec<Step> {
    store().ok().and_then(|d| std::fs::read(d.join("schritte.json")).ok()).and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default()
}

fn write_ledger(l: &[Step]) -> Result<(), String> {
    write_text(&store()?.join("schritte.json"), &serde_json::to_string(l).map_err(|e| e.to_string())?)
}

/// Record a step, or replace it if the id is known. Without pairs the step is dropped. The last 30 are kept.
fn remember_step(s: &Step) -> Result<(), String> {
    let _b = LEDGER.lock().unwrap();
    let mut l = ledger();
    match l.iter().position(|x| x.id == s.id) {
        Some(i) if s.pairs.is_empty() => drop(l.remove(i)),
        Some(i) => l[i] = s.clone(),
        None if s.pairs.is_empty() => return Ok(()),
        None => l.push(s.clone()),
    }
    let from = l.len().saturating_sub(30);
    write_ledger(&l[from..])
}

/// The last steps, newest first.
pub fn steps() -> Result<Value, String> {
    let _b = LEDGER.lock().unwrap();
    Ok(json!(ledger().iter().rev().map(|s| json!({ "id": s.id, "t": s.t, "art": s.kind, "titel": s.title, "anzahl": s.pairs.len(), "erste": s.pairs.first().map(|p| &p.from) })).collect::<Vec<_>>()))
}

pub fn undo(api: &Api, id: &str) -> Result<Value, String> {
    let busy = Busy::new()?;
    let mut s = {
        let _b = LEDGER.lock().unwrap();
        ledger().into_iter().find(|s| s.id == id).ok_or("Diesen Schritt gibt es nicht mehr.")?
    };
    let (ok, error): (Vec<Pair>, Vec<Value>) = match s.kind.as_str() {
        "verschieben" => {
            // After a crash maybe only a part was moved: what is really at the new place counts
            let restore: Vec<Pair> = s.pairs.iter().filter(|p| Path::new(&p.to).exists()).map(|p| Pair { from: p.to.clone(), to: p.from.clone() }).collect();
            let missing = s.pairs.iter().filter(|p| !Path::new(&p.to).exists() && !Path::new(&p.from).exists()).map(|p| json!({ "von": p.to, "text": "Die Datei ist nicht mehr da." })).collect::<Vec<_>>();
            let e = move_all(api, &busy.0, restore, false);
            follow_up(&e.ok, false);
            (e.ok, missing.into_iter().chain(e.error).collect())
        }
        "kopieren" => {
            let (mut ok, mut error) = (Vec::new(), Vec::new());
            for p in s.pairs.iter().filter(|p| Path::new(&p.to).exists()) {
                let progress = |x: &str| Path::new(x).metadata().ok().map(|m| (m.len(), ms(m.modified()) / 2000)); // some drives only know every other second
                let r = if progress(&p.to) == progress(&p.from) { recycle(Path::new(&p.to)) } else { Err("Die Kopie wurde inzwischen verändert und bleibt deshalb liegen.".into()) };
                match r {
                    Ok(()) => ok.push(Pair { from: p.to.clone(), to: String::new() }),
                    Err(t) => error.push(json!({ "von": p.to, "text": t })),
                }
            }
            inventory::forget(&ok.iter().map(|p| p.from.clone()).collect::<Vec<_>>());
            (ok, error)
        }
        _ => {
            let (mut ok, mut error) = (Vec::new(), Vec::new());
            for p in &s.pairs {
                match bring_back(Path::new(&p.from)) {
                    Ok(()) => ok.push(Pair { from: String::new(), to: p.from.clone() }),
                    Err(t) => error.push(json!({ "von": p.from, "text": t })),
                }
            }
            (ok, error)
        }
    };
    for d in s.folders.iter().rev() {
        let _ = std::fs::remove_dir(d); // only works if it is empty
    }
    // What isn't back yet stays in the ledger and can be tried again
    let open: HashSet<&str> = error.iter().filter_map(|f| f["von"].as_str()).collect();
    s.pairs.retain(|p| open.contains(p.to.as_str()) || open.contains(p.from.as_str()));
    let _b = LEDGER.lock().unwrap();
    let mut l = ledger();
    l.retain(|x| x.id != s.id);
    if !s.pairs.is_empty() {
        l.push(s.clone());
    }
    write_ledger(&l)?;
    Ok(json!({ "art": s.kind, "ok": ok, "fehler": error }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_folder(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("g2p-mdat-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn api() -> Api {
        Api::new(None, Arc::new(|_, _| {}))
    }
    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }
    fn pair(d: &Path, from: &str, to: &str) -> Value {
        json!({ "von": s(&d.join(from)), "nach": s(&d.join(to)) })
    }
    fn read(d: &Path, n: &str) -> String {
        std::fs::read_to_string(d.join(n)).unwrap_or_else(|_| "fehlt".into())
    }
    /// Only one file operation at a time: the tests would otherwise run into the same lock.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

    #[test]
    fn names_are_checked() {
        let good = |p: &str| name_problem(Path::new(p)).is_none();
        assert!(good(r"C:\Clips\Ü it's 100%.mp4") && good(r"\\nas\video\a.mp4") && good(r"C:\a\com10.mp4"));
        for p in ["a.mp4", r"C:\a\b?.mp4", r"C:\a\con.mp4", r"C:\a\LPT1.x.mp4", r"C:\a \b.mp4", r"C:\a\..\b.mp4", r"C:\a\ .mp4"] {
            assert!(!good(p), "{p}");
        }
        assert!(!good(&format!(r"C:\{}.mp4", "x".repeat(260))));
    }

    #[test]
    fn subtitles_come_along() {
        let p = Pair { from: r"C:\a\Film.mkv".into(), to: r"D:\b\Neu.mkv".into() };
        let l: Vec<PathBuf> = ["Film.srt", "FILM.de.srt", "Film.g2p.srt", "Film 2.srt", "Film.txt", "Film.eng.ASS"].iter().map(|n| Path::new(r"C:\a").join(n)).collect();
        assert_eq!(companions(&p, &l).iter().map(|x| x.to.as_str()).collect::<Vec<_>>(), [r"D:\b\Neu.srt", r"D:\b\Neu.de.srt", r"D:\b\Neu.eng.ASS"]);
    }

    #[test]
    fn renaming_never_overwrites_and_can_be_undone() {
        let _n = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let d = test_folder("um");
        for n in ["1.mp4", "2.mp4", "3.mp4", "fremd.mp4", "gross.mp4"] {
            std::fs::write(d.join(n), n).unwrap();
        }
        // 1→2, 2→4 needs the right order; 3→foreign must not work; changing only upper/lower case does
        let a = json!({ "art": "verschieben", "titel": "Test", "paare": [pair(&d, "1.mp4", "2.mp4"), pair(&d, "2.mp4", "4.mp4"), pair(&d, "3.mp4", "fremd.mp4"), pair(&d, "gross.mp4", "GROSS.mp4")] });
        let p = check(&a).unwrap();
        assert_eq!(p["paare"].as_array().unwrap().iter().map(|x| x["fehler"].as_str().unwrap()).collect::<Vec<_>>(), ["", "", EXISTS, ""]);
        let r = execute(&api(), &a).unwrap();
        assert!(r["ok"].as_array().unwrap().len() == 3 && r["fehler"].as_array().unwrap().len() == 1, "{r}");
        assert_eq!((read(&d, "2.mp4"), read(&d, "4.mp4"), read(&d, "3.mp4"), read(&d, "fremd.mp4")), ("1.mp4".into(), "2.mp4".into(), "3.mp4".into(), "fremd.mp4".into()));
        let z = undo(&api(), r["id"].as_str().unwrap()).unwrap();
        assert!(z["fehler"].as_array().unwrap().is_empty(), "{z}");
        assert_eq!((read(&d, "1.mp4"), read(&d, "2.mp4"), read(&d, "4.mp4")), ("1.mp4".into(), "2.mp4".into(), "fehlt".into()));
        // in a circle and twice
        let p = check(&json!({ "art": "verschieben", "paare": [pair(&d, "1.mp4", "2.mp4"), pair(&d, "2.mp4", "1.mp4"), pair(&d, "3.mp4", "x.mp4"), pair(&d, "fremd.mp4", "X.mp4")] })).unwrap();
        assert!(p["paare"].as_array().unwrap().iter().all(|x| x["fehler"] != ""), "{p}");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn several_renames_are_one_step() {
        let _n = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let d = test_folder("dazu");
        for n in ["1.mp4", "2.mp4"] {
            std::fs::write(d.join(n), n).unwrap();
        }
        let rename_as = |from: &str, to: &str, add: &str| execute(&api(), &json!({ "art": "verschieben", "titel": "KI", "dazu": add, "paare": [pair(&d, from, to)] })).unwrap()["id"].as_str().unwrap().to_string();
        let id = rename_as("1.mp4", "Sieg.mp4", "");
        assert_eq!(rename_as("2.mp4", "Flucht.mp4", &id), id);
        // If the second one fails, the first part stays in the ledger
        assert_eq!(rename_as("fehlt.mp4", "x.mp4", &id), id);
        assert_eq!(steps().unwrap()[0]["anzahl"], 2);
        let z = undo(&api(), &id).unwrap();
        assert!(z["ok"].as_array().unwrap().len() == 2 && z["fehler"].as_array().unwrap().is_empty(), "{z}");
        assert_eq!((read(&d, "1.mp4"), read(&d, "2.mp4")), ("1.mp4".into(), "2.mp4".into()));
        std::fs::write(d.join("3.mp4"), "3").unwrap();
        assert_ne!(rename_as("3.mp4", "4.mp4", &id), id, "zurückgenommene Schritte wachsen nicht weiter");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn new_folders_disappear_again() {
        let _n = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let d = test_folder("ord");
        std::fs::write(d.join("a.mp4"), "a").unwrap();
        std::fs::write(d.join("a.srt"), "u").unwrap();
        let p = check(&json!({ "art": "verschieben", "paare": [pair(&d, "a.mp4", r"2026\11\a.mp4")] })).unwrap();
        let add = p["paare"][0]["dazu"].clone();
        assert_eq!(add.as_array().unwrap().len(), 1);
        let r = execute(&api(), &json!({ "art": "verschieben", "paare": [pair(&d, "a.mp4", r"2026\11\a.mp4"), add[0]] })).unwrap();
        assert_eq!((read(&d, r"2026\11\a.mp4"), read(&d, r"2026\11\a.srt")), ("a".into(), "u".into()));
        undo(&api(), r["id"].as_str().unwrap()).unwrap();
        assert!(read(&d, "a.mp4") == "a" && read(&d, "a.srt") == "u" && !d.join("2026").exists());
        assert!(undo(&api(), r["id"].as_str().unwrap()).is_err(), "zweimal geht nicht");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn copy_is_identical_and_keeps_its_time() {
        let _n = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let d = test_folder("kopie");
        std::fs::write(d.join("a.mp4"), vec![3u8; 5 << 20]).unwrap();
        let old = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        std::fs::File::options().write(true).open(d.join("a.mp4")).unwrap().set_modified(old).unwrap();
        let r = execute(&api(), &json!({ "art": "kopieren", "paare": [pair(&d, "a.mp4", r"k\a.mp4")] })).unwrap();
        let k = d.join(r"k\a.mp4");
        assert!(std::fs::read(&k).unwrap() == std::fs::read(d.join("a.mp4")).unwrap() && k.metadata().unwrap().modified().unwrap() == old, "{r}");
        assert_eq!(std::fs::read_dir(d.join("k")).unwrap().count(), 1, "keine Zwischendatei übrig");
        assert_eq!(check(&json!({ "art": "kopieren", "paare": [pair(&d, "a.mp4", "a.mp4")] })).unwrap()["paare"][0]["fehler"], EXISTS, "in denselben Ordner: neuer Name nötig");
        let cancelled = Ctx::default();
        cancelled.cancel();
        assert_eq!(copy_file(&cancelled, &d.join("a.mp4"), &d.join("b.mp4"), &mut |_| {}).unwrap_err(), CANCELLED);
        assert!(!d.join("b.mp4").exists() && std::fs::read_dir(&d).unwrap().count() == 2);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn recycle_bin_and_back() {
        let _n = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let d = test_folder("korb");
        let p = d.join("Clip ü.mp4");
        std::fs::write(&p, "wichtig").unwrap();
        let r = recycle_bin(&[s(&p), s(&d.join("fehlt.mp4"))]).unwrap();
        assert!(!p.exists() && r["ok"].as_array().unwrap().len() == 1 && r["fehler"].as_array().unwrap().len() == 1, "{r}");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 0, "die Sicherung ist weg");
        let z = undo(&api(), r["id"].as_str().unwrap()).unwrap();
        assert!(z["fehler"].as_array().unwrap().is_empty() && read(&d, "Clip ü.mp4") == "wichtig", "{z}");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn description_in_the_recycle_bin() {
        let mut b = 2u64.to_le_bytes().to_vec();
        b.extend(5u64.to_le_bytes());
        b.extend(((1_700_000_000_000u64 + 11_644_473_600_000) * 10_000).to_le_bytes());
        b.extend(9u32.to_le_bytes());
        b.extend("C:\\ü.mp4\0".encode_utf16().flat_map(u16::to_le_bytes));
        assert_eq!(parse_description(&b), Some((1_700_000_000_000, "C:\\ü.mp4".into())));
        assert_eq!(parse_description(&b[..20]), None);
    }
}
