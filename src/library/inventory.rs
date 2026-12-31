// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Scan folders. What hasn't changed (size and modification time) comes from the cache.
//! Every file gets an id from its content: that way it keeps stars and notes when it is renamed or moved.

use super::{store, ms};
use crate::ff::{self, Ctx, Tools};
use crate::walk::{Walk, Links};
use crate::media::write_text;
use crate::module::{Api, EventSink};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Seek, SeekFrom};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// A file of the library. Short names, because thousands of these are saved and sent to the window.
#[derive(Clone, Serialize, Deserialize, Default, Debug)]
pub struct Entry {
    /// path
    pub p: String,
    /// size in bytes
    pub s: u64,
    /// modification time (ms)
    pub m: u64,
    /// id made from the content; empty until the file was read
    #[serde(default)]
    pub k: String,
    /// earlier ids of the same recording (e.g. before it was shrunk and replaced)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub v: Vec<String>,
    /// recording time as text: local time from the name, or time with zone from the file; empty = unknown
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub a: String,
    /// earliest time Windows knows for the file (ms), substitute for `a`
    #[serde(default)]
    pub e: u64,
    /// first seen (ms)
    #[serde(default)]
    pub z: u64,
    /// "" = all right, "leer" (empty), "arbeit" (still being written), "wolke" (only online), otherwise the error message
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub f: String,
    /// details like `ff::MediaInfo`, without path, name and size
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub i: Value,
}

impl Entry {
    fn duration(&self) -> f64 {
        self.i["duration"].as_f64().unwrap_or(0.0)
    }
}

type Inventory = HashMap<String, Entry>;
static INVENTORY: Mutex<Option<Inventory>> = Mutex::new(None);
static RUNNING: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);

pub fn key(p: &str) -> String {
    p.replace('/', "\\").to_lowercase()
}

/// Is `p` inside `folder` (both as `key`)?
pub fn is_inside(p: &str, folder: &str) -> bool {
    let o = folder.trim_end_matches('\\');
    p.strip_prefix(o).is_some_and(|r| r.starts_with('\\'))
}

/// Work with the cache; the first time it is loaded from the disk. Unreadable = empty, it builds itself up again.
fn with_inventory<R>(f: impl FnOnce(&mut Inventory) -> R) -> R {
    let mut b = INVENTORY.lock().unwrap();
    f(b.get_or_insert_with(|| {
        let l: Vec<Entry> = store().ok().and_then(|d| std::fs::read(d.join("bestand.json")).ok()).and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default();
        l.into_iter().map(|e| (key(&e.p), e)).collect()
    }))
}

fn save() -> Result<(), String> {
    let text = with_inventory(|b| serde_json::to_string(&b.values().collect::<Vec<_>>())).map_err(|e| e.to_string())?;
    write_text(&store()?.join("bestand.json"), &text)
}

/// After moving, renaming or copying: the entry moves along without being read again.
pub fn relocate(pairs: &[(String, String)], copy: bool) {
    with_inventory(|b| {
        // First take all of them out: when names are swapped, the target of one is the source of the other
        let l: Vec<_> = pairs.iter().filter_map(|(from, to)| Some((if copy { b.get(&key(from)).cloned() } else { b.remove(&key(from)) }?, to))).collect();
        for (mut e, to) in l {
            e.p = to.clone();
            b.insert(key(to), e);
        }
    });
    let _ = save();
}

pub fn forget(paths: &[String]) {
    with_inventory(|b| paths.iter().for_each(|p| drop(b.remove(&key(p)))));
    let _ = save();
}

/// What the cache knows about these folders. If a drive is missing right now, its files are listed all the same.
pub fn load(folders: &[String]) -> Result<Value, String> {
    Ok(json!({ "eintraege": under(folders), "laeuft": RUNNING.lock().unwrap().is_some() }))
}

pub fn under(folders: &[String]) -> Vec<Entry> {
    let o: Vec<String> = folders.iter().map(|x| key(x)).collect();
    with_inventory(|b| b.iter().filter(|(k, _)| o.iter().any(|o| is_inside(k, o))).map(|(_, e)| e.clone()).collect())
}

/// Details of a file as `ff::probe` gives them, but without opening it: if the library knows it and size and modification time
/// still match, everything is already there. `None` = better read it: unknown, changed, broken, from an older version
/// or with subtitle tracks (their details aren't in the inventory). Only for display and selection, jobs read the file themselves.
pub fn known(p: &Path) -> Option<Value> {
    let m = p.metadata().ok()?;
    let path = p.to_string_lossy();
    let mut v = with_inventory(|b| b.get(&key(&path)).filter(|e| e.f.is_empty() && e.s == m.len() && e.m > 0 && e.m == ms(m.modified())).map(|e| e.i.clone()))?;
    let o = v.as_object_mut()?;
    if o.get("subs")?.as_u64() != Some(0) {
        return None;
    }
    let name = p.file_name()?.to_string_lossy();
    for (k, x) in [("path", json!(path)), ("name", json!(name)), ("size", json!(m.len())), ("subs_list", json!([]))] {
        o.insert(k.into(), x);
    }
    crate::probe_cache::complete(&v).then_some(v)
}

pub fn stop() {
    if let Some(c) = RUNNING.lock().unwrap().as_ref() {
        c.cancel();
    }
}

/// Starts scanning in the background. Events: "mediathek-lauf" (state) and "mediathek-neu" (entries and what disappeared).
/// `everything` = read unchanged files again, too. `wait` = only come back when everything is done (tests).
pub fn scan(api: &Api, folders: Vec<String>, everything: bool, wait: bool) -> Result<Value, String> {
    let tools = api.tools()?.clone();
    let ctx = Arc::new(Ctx::default());
    {
        let mut l = RUNNING.lock().unwrap();
        if l.is_some() {
            return Err("Die Mediathek wird schon eingelesen.".into());
        }
        *l = Some(ctx.clone());
    }
    let emit = api.emit.clone();
    let work = move || {
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_scan(&tools, &ctx, &folders, everything, &emit)));
        let _ = save();
        *RUNNING.lock().unwrap() = None;
        let mut done = r.unwrap_or_else(|_| json!({ "fehler": "Unerwarteter Programmfehler beim Einlesen." }));
        done["phase"] = json!("fertig");
        emit("mediathek-lauf", done.clone());
        super::pictures::tidy();
        done
    };
    if wait {
        return Ok(work());
    }
    std::thread::spawn(work);
    Ok(Value::Null)
}

pub struct FoundFile {
    pub p: PathBuf,
    pub s: u64,
    pub m: u64,
    pub e: u64,
    pub cloud: bool,
}

/// All files below `root` that `fits` wants. Folders that could not be read go into `unreadable`: nothing in there counts as gone.
pub fn search(ctx: &Ctx, root: &Path, fits: &(dyn Fn(&Path) -> bool + Sync), out: &mut Vec<FoundFile>, unreadable: &mut Vec<String>) {
    // Don't touch files that only exist online (OneDrive), otherwise Windows downloads them
    const ONLINE_ONLY: u32 = 0x0040_0000 | 0x0004_0000 | 0x1000;
    let b = Walk { depth: 20, threads: 16, links: Links::Never, halt: &|| ctx.cancelled(), folder: &|d| !ff::skip_dir(d), file: fits }.run(root);
    unreadable.extend(b.unreadable.iter().map(|d| key(&d.to_string_lossy())));
    out.extend(b.files.into_iter().map(|(p, m)| {
        let (changed_ms, created_ms) = (ms(m.modified()), ms(m.created()));
        FoundFile { p, s: m.len(), m: changed_ms, e: if created_ms > 0 { changed_ms.min(created_ms) } else { changed_ms }, cloud: m.file_attributes() & ONLINE_ONLY != 0 }
    }));
}

/// Two versions of the same recording have almost exactly the same length.
fn same_length(a: f64, b: f64) -> bool {
    a > 0.0 && b > 0.0 && (a - b).abs() <= (a * 0.003).max(0.5)
}

fn run_scan(tools: &Tools, ctx: &Ctx, folders: &[String], everything: bool, emit: &EventSink) -> Value {
    let t0 = Instant::now();
    emit("mediathek-lauf", json!({ "phase": "suchen", "fertig": 0, "gesamt": 0 }));
    let (mut found, mut unreadable, mut unreachable) = (Vec::new(), Vec::new(), Vec::new());
    let mut real_paths = HashSet::new();
    for o in folders {
        let root = Path::new(o);
        if !root.is_dir() {
            unreachable.push(o.clone());
            continue;
        }
        let from = found.len();
        search(ctx, root, &ff::is_video, &mut found, &mut unreadable);
        // The same file reached in two ways (subfolder chosen in addition, `subst` drive, link) counts once. Otherwise it would look like
        // a copy, and whoever throws away "the copy" loses the original.
        let real = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
        let new: Vec<FoundFile> = found.drain(from..).filter(|f| real_paths.insert(key(&real.join(f.p.strip_prefix(root).unwrap_or(&f.p)).to_string_lossy()))).collect();
        found.extend(new);
    }
    let there: HashSet<String> = found.iter().map(|f| key(&f.p.to_string_lossy())).collect();
    let search_s = t0.elapsed().as_secs_f64();
    if ctx.cancelled() {
        return json!({ "abgebrochen": true, "gefunden": found.len(), "neu": 0, "fehlend": unreachable });
    }

    // Comparison with the cache
    let now = ms(Ok(std::time::SystemTime::now()));
    let reachable_folders: Vec<String> = folders.iter().filter(|o| !unreachable.contains(o)).map(|o| key(o)).collect();
    let (gone, todo) = with_inventory(|b| {
        let gone: Vec<Entry> = b.iter().filter(|(k, _)| !there.contains(*k) && reachable_folders.iter().any(|o| is_inside(k, o)) && !unreadable.iter().any(|z| is_inside(k, z))).map(|(_, e)| e.clone()).collect();
        let todo: VecDeque<Entry> = found.iter().filter_map(|f| {
            let p = f.p.to_string_lossy().into_owned();
            let old = b.get(&key(&p));
            if old.is_some_and(|a| !everything && a.s == f.s && a.m == f.m && !a.k.is_empty() && a.k != "gesperrt" && a.f != "arbeit" && (a.f == "wolke") == f.cloud) {
                return None;
            }
            Some(Entry { p, s: f.s, m: f.m, e: f.e, z: old.map_or(now, |a| a.z), f: if f.cloud { "wolke".into() } else { String::new() }, ..Default::default() })
        }).collect();
        (gone, todo)
    });
    let mut todo = todo;
    todo.make_contiguous().sort_by_key(|e| std::cmp::Reverse(e.m)); // the newest first
    let total = todo.len();
    // Known contents: a file that was renamed or moved doesn't have to be examined again
    let known: HashMap<String, Entry> = with_inventory(|b| b.values().filter(|e| !e.k.is_empty() && !e.i.is_null()).map(|e| (e.k.clone(), e.clone())).collect());
    // Show new ones right away (name and size), the details follow
    emit("mediathek-neu", json!({ "eintraege": todo, "weg": gone.iter().map(|e| &e.p).collect::<Vec<_>>() }));
    emit("mediathek-lauf", json!({ "phase": "lesen", "fertig": 0, "gesamt": total, "gefunden": found.len() }));

    let waiting = Mutex::new(todo);
    let out: Mutex<Vec<Entry>> = Mutex::new(Vec::new());
    let (done, workers) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let cores = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(2, 12);
    workers.store(cores, Ordering::SeqCst);
    std::thread::scope(|s| {
        for _ in 0..cores {
            s.spawn(|| {
                loop {
                    let Some(mut e) = waiting.lock().unwrap().pop_front() else { break };
                    if ctx.cancelled() {
                        break;
                    }
                    examine(tools, ctx, &mut e, &known);
                    if ctx.cancelled() {
                        break; // half read: from the start next time
                    }
                    out.lock().unwrap().push(e);
                    done.fetch_add(1, Ordering::SeqCst);
                }
                workers.fetch_sub(1, Ordering::SeqCst);
            });
        }
        // This thread collects and reports, so that the window doesn't get a message for every single file
        let mut saved_at = Instant::now();
        loop {
            let end = workers.load(Ordering::SeqCst) == 0;
            let new: Vec<Entry> = std::mem::take(&mut *out.lock().unwrap());
            if !new.is_empty() {
                let new = record(new, &gone);
                emit("mediathek-neu", json!({ "eintraege": new, "weg": [] }));
                emit("mediathek-lauf", json!({ "phase": "lesen", "fertig": done.load(Ordering::SeqCst), "gesamt": total, "gefunden": found.len() }));
            }
            if end {
                break;
            }
            if saved_at.elapsed() > Duration::from_secs(15) {
                let _ = save();
                saved_at = Instant::now();
            }
            let until = Instant::now() + Duration::from_millis(if total < 50 { 60 } else { 300 });
            while Instant::now() < until && workers.load(Ordering::SeqCst) > 0 {
                std::thread::sleep(Duration::from_millis(15)); // don't wait for another pause at the end
            }
        }
    });
    if !ctx.cancelled() {
        // Only now forget what disappeared: up to here it helped with recognising files
        with_inventory(|b| gone.iter().for_each(|e| drop(b.remove(&key(&e.p)))));
    }
    json!({ "abgebrochen": ctx.cancelled(), "gefunden": found.len(), "neu": done.load(Ordering::SeqCst), "gesamt": total, "weg": gone.len(), "fehlend": unreachable,
        "gesperrt": unreadable.len(), "suchen_s": search_s, "sekunden": t0.elapsed().as_secs_f64() })
}

/// Take over what was read. If the content changed but it is the same recording, the old id is carried along.
fn record(new: Vec<Entry>, gone: &[Entry]) -> Vec<Entry> {
    let stem = |p: &str| Path::new(&key(p)).with_extension("");
    with_inventory(|b| {
        new.into_iter().map(|mut e| {
            let k = key(&e.p);
            let before = b.get(&k).cloned().or_else(|| gone.iter().find(|w| stem(&w.p) == stem(&e.p)).cloned());
            if let Some(v) = before.filter(|v| !v.k.is_empty()) {
                if v.k == e.k {
                    e.v = v.v;
                } else if same_length(v.duration(), e.duration()) {
                    e.v = std::iter::once(v.k).chain(v.v).take(8).collect();
                    e.z = v.z;
                    if e.a.is_empty() {
                        e.a = v.a;
                    }
                }
            } else if let Some(w) = gone.iter().find(|w| w.k == e.k) {
                e.v = w.v.clone(); // renamed or moved
                e.z = w.z;
            }
            b.insert(k, e.clone());
            e
        }).collect()
    })
}

fn examine(tools: &Tools, ctx: &Ctx, e: &mut Entry, known: &HashMap<String, Entry>) {
    if e.f == "wolke" {
        return;
    }
    let p = PathBuf::from(&e.p);
    if e.s == 0 {
        e.f = if being_written(&p) { "arbeit" } else { "leer" }.into();
        e.k = "leer".into();
        return;
    }
    e.a = time_from_name(&p.file_stem().unwrap_or_default().to_string_lossy()).unwrap_or_default();
    match content_id(&p, e.s) {
        Ok(k) => e.k = k,
        Err(x) => {
            e.f = if being_written(&p) { "arbeit".into() } else { format!("{}: {x}", e.p) };
            e.k = "gesperrt".into();
            return;
        }
    }
    if let Some(old) = known.get(&e.k) {
        e.i = old.i.clone();
        if e.a.is_empty() {
            e.a = old.a.clone();
        }
        return;
    }
    let tags;
    match ff::probe_tags(tools, Some(ctx), &p).and_then(|x| if x.0.codec.is_empty() { Err(format!("Keine Videospur gefunden: {}", p.display())) } else { Ok(x) }) {
        Ok((info, t)) => {
            tags = t;
            let mut v = serde_json::to_value(&info).unwrap_or_default();
            if let Some(o) = v.as_object_mut() {
                for k in ["path", "name", "size", "subs_list"] {
                    o.remove(k);
                }
            }
            e.i = v;
        }
        Err(x) => {
            e.f = if being_written(&p) { "arbeit".into() } else { x };
            return;
        }
    }
    if e.a.is_empty() {
        e.a = time_from_tags(&tags).unwrap_or_default();
    }
}

/// Does someone still have the file open for writing (recording in progress)?
fn being_written(p: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const SHARING_VIOLATION: i32 = 32;
    std::fs::OpenOptions::new().read(true).share_mode(1).open(p).is_err_and(|e| e.raw_os_error() == Some(SHARING_VIOLATION))
}

/// Id made from the size and three samples (start, middle, end). FNV-1a by hand, because the hash of the standard library
/// may change with a new version of Rust, and then all notes would be lost.
pub fn content_id(p: &Path, size: u64) -> std::io::Result<String> {
    const CHUNK: u64 = 65536;
    let mut f = std::fs::File::open(p)?;
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut add = |b: &[u8]| b.iter().for_each(|x| h = (h ^ *x as u64).wrapping_mul(0x0000_0100_0000_01b3));
    add(&size.to_le_bytes());
    let spots = if size <= 3 * CHUNK { vec![(0, size)] } else { vec![(0, CHUNK), (size / 2 - CHUNK / 2, CHUNK), (size - CHUNK, CHUNK)] };
    for (at, n) in spots {
        let mut b = Vec::with_capacity(n as usize);
        f.seek(SeekFrom::Start(at))?;
        (&mut f).take(n).read_to_end(&mut b)?;
        add(&b);
    }
    Ok(format!("{h:016x}"))
}

/// Recording time according to the file. Cameras whose clock was never set report 1904 or 1970: that doesn't count.
fn time_from_tags(tags: &Value) -> Option<String> {
    ["com.apple.quicktime.creationdate", "creation_time"].iter().find_map(|k| {
        let t = tags[*k].as_str()?;
        (t.get(..4)?.parse::<u32>().ok()? >= 1990).then(|| t.to_string())
    })
}

/// Date in the file name as recording programs write it: "Game 2026.11.08 - 18.12.34.05", "2026-11-08 18-12-34", "VID_20261108_181234".
/// Result in local time without a zone: "2026-11-08T18:12:34". Without a time in the name "2026-11-08T12:00:00".
pub fn time_from_name(name: &str) -> Option<String> {
    let b = name.as_bytes();
    let number = |i: usize, n: usize| -> Option<u32> {
        let s = b.get(i..i + n)?;
        s.iter().all(u8::is_ascii_digit).then(|| s.iter().fold(0, |a, c| a * 10 + (c - b'0') as u32))
    };
    let separator = |i: usize, allowed: &[u8]| usize::from(b.get(i).is_some_and(|c| allowed.contains(c)));
    (0..b.len()).filter(|&i| i == 0 || !b[i - 1].is_ascii_digit()).find_map(|i| {
        let j = number(i, 4).filter(|j| (1990..2100).contains(j))?;
        let t1 = separator(i + 4, b"-._ ");
        let m = number(i + 4 + t1, 2).filter(|m| (1..=12).contains(m))?;
        let t2 = separator(i + 6 + t1, b"-._ ");
        let d = number(i + 6 + t1 + t2, 2).filter(|d| (1..=31).contains(d))?;
        let mut k = i + 8 + t1 + t2;
        if t1 != t2 || b.get(k).is_some_and(u8::is_ascii_digit) {
            return None;
        }
        let mut time = "12:00:00".to_string();
        while k < i + 12 + t1 + t2 && separator(k, b"-._ T") == 1 {
            k += 1;
        }
        if let Some(h) = number(k, 2).filter(|h| *h < 24) {
            let t = separator(k + 2, b"-._:h");
            if let Some(min) = number(k + 2 + t, 2).filter(|x| *x < 60) {
                let s = number(k + 4 + t + separator(k + 4 + t, b"-._:m"), 2).filter(|x| *x < 60).unwrap_or(0);
                time = format!("{h:02}:{min:02}:{s:02}");
            }
        }
        Some(format!("{j}-{m:02}-{d:02}T{time}"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn date_in_the_name() {
        let z = |n: &str| time_from_name(n).unwrap_or_default();
        assert_eq!(z("Fortnite 2026.11.08 - 18.12.34.05.DVR"), "2026-11-08T18:12:34");
        assert_eq!(z("2026-11-08 18-12-34"), "2026-11-08T18:12:34");
        assert_eq!(z("VID_20261108_181234"), "2026-11-08T18:12:34");
        assert_eq!(z("Rocket League_2026.11.08-18.12_1"), "2026-11-08T18:12:00");
        assert_eq!(z("Urlaub 2026-07-04"), "2026-07-04T12:00:00");
        for n in ["Cyberpunk 2077", "Film 1080p 60", "2026", "120261108", "2026-13-08", "20261108123", "Ü 2026-1108"] {
            assert_eq!(z(n), "", "{n}");
        }
    }

    #[test]
    fn time_from_the_details() {
        let z = |t: Value| time_from_tags(&t).unwrap_or_default();
        assert_eq!(z(json!({ "creation_time": "2025-03-01T10:00:00.000000Z" })), "2025-03-01T10:00:00.000000Z");
        // iPhone: the local time with zone counts more than UTC
        assert_eq!(z(json!({ "creation_time": "2025-03-01T10:00:00Z", "com.apple.quicktime.creationdate": "2025-03-01T11:00:00+0100" })), "2025-03-01T11:00:00+0100");
        assert!(z(json!({ "creation_time": "1904-01-01T00:00:00Z" })).is_empty() && z(Value::Null).is_empty());
    }

    #[test]
    fn lies_in_folder() {
        assert!(is_inside(r"d:\clips\a.mp4", r"d:\clips") && is_inside(r"d:\a.mp4", r"d:\"));
        assert!(!is_inside(r"d:\clips2\a.mp4", r"d:\clips"));
    }

    #[test]
    fn id_depends_on_the_content() {
        let d = std::env::temp_dir().join(format!("g2p-kennung-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let mut content = vec![7u8; 400_000];
        std::fs::write(d.join("a.mp4"), &content).unwrap();
        std::fs::write(d.join("b.mp4"), &content).unwrap();
        content[200_000] = 8;
        std::fs::write(d.join("c.mp4"), &content).unwrap();
        let k = |n: &str| content_id(&d.join(n), 400_000).unwrap();
        assert!(k("a.mp4") == k("b.mp4") && k("a.mp4") != k("c.mp4"));
        assert_eq!(k("a.mp4"), "535687f8d6383ab1", "die Kennung darf sich nie ändern, daran hängen Sterne und Notizen");
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Real files: read, rename, replace, delete, broken and empty.
    #[test]
    fn scans_and_recognises() {
        let Some((tools, d, src)) = crate::jobs::tests::clip("mediathek") else { return };
        let folder = d.join("Clips ü");
        std::fs::create_dir_all(folder.join("Unter")).unwrap();
        let (a, b) = (folder.join("Spiel 2026.11.08 - 18.12.34.mkv"), folder.join(r"Unter\b.mkv"));
        std::fs::rename(&src, &a).unwrap();
        std::fs::write(folder.join("leer.mp4"), "").unwrap();
        std::fs::write(folder.join("kaputt.mp4"), "kein Video, nur Text").unwrap();
        let o = [folder.to_string_lossy().into_owned(), d.join("gibt es nicht").to_string_lossy().into_owned()];
        let emit: EventSink = Arc::new(|_, _| {});
        let rescan = || run_scan(&tools, &Ctx::default(), &o, false, &emit);
        let fetch = |p: &Path| with_inventory(|x| x.get(&key(&p.to_string_lossy())).cloned());
        let r = rescan();
        assert!(r["neu"] == 3 && r["fehlend"].as_array().unwrap().len() == 1, "{r}");
        let e = fetch(&a).unwrap();
        assert!(e.a == "2026-11-08T18:12:34" && e.i["width"] == 320 && e.f.is_empty(), "{e:?}");
        assert_eq!(fetch(&folder.join("leer.mp4")).unwrap().f, "leer");
        assert!(fetch(&folder.join("kaputt.mp4")).unwrap().f.contains("kaputt.mp4"));
        assert_eq!(rescan()["neu"], 0, "nichts geändert, nichts gelesen");
        // What is known comes without ffprobe and looks exactly the same; changed, broken and foreign files are read again
        let fresh = ff::probe(&tools, None, &a).unwrap();
        assert_eq!(known(&a), (fresh.subs == 0).then(|| serde_json::to_value(&fresh).unwrap()));
        assert!(known(&folder.join("kaputt.mp4")).is_none() && known(&folder.join("leer.mp4")).is_none() && known(&d.join("fremd.mp4")).is_none());
        let time = a.metadata().unwrap().modified().unwrap();
        let set_mtime = |t| std::fs::File::options().write(true).open(&a).unwrap().set_modified(t).unwrap();
        set_mtime(time + Duration::from_secs(5));
        assert!(known(&a).is_none(), "geändert, also neu lesen");
        set_mtime(time);
        assert!(known(&a).is_some());
        // moved: the same id
        std::fs::rename(&a, &b).unwrap();
        let r = rescan();
        assert!(r["neu"] == 1 && r["weg"] == 1 && fetch(&a).is_none() && fetch(&b).unwrap().k == e.k && fetch(&b).unwrap().z == e.z, "{r}");
        // replaced by a smaller version (another extension): new id, the old one stays known
        let c = b.with_extension("avi");
        let mut x = ff::cmd(&tools.ffmpeg);
        x.args(["-v", "error", "-i"]).arg(&b).args(["-c:v", "mpeg4", "-q:v", "20"]).arg(&c);
        ff::run(None, x).unwrap();
        std::fs::remove_file(&b).unwrap();
        rescan();
        let n = fetch(&c).unwrap();
        assert!(n.k != e.k && n.v == [e.k.clone()], "{n:?}");
        // Subfolder chosen in addition and a second way to the same folder: every file only once
        let two = [o[0].clone(), folder.join("Unter").to_string_lossy().into_owned(), format!(r"{}\.\Unter\..", o[0])];
        assert_eq!(run_scan(&tools, &Ctx::default(), &two, false, &emit)["gefunden"], 3);
        // Cancelling forgets nothing
        let from = Ctx::default();
        from.cancel();
        assert_eq!(run_scan(&tools, &from, &o, true, &emit)["abgebrochen"], true);
        assert!(fetch(&c).is_some());
        // Drive gone: the entries stay
        std::fs::rename(&folder, d.join("woanders")).unwrap();
        rescan();
        assert!(fetch(&c).is_some());
        std::fs::remove_dir_all(d).unwrap();
    }
}
