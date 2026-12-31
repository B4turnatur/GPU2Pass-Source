// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Folders for the queue (`ui/dateien.js`): create and remove empty ones, rename and move whole ones.
//! Single files are only moved by `library/files.rs`.
//!
//! Moving is all or nothing, and nothing is ever overwritten:
//!  * Same drive: Windows renames the folder in one go.
//!  * Another drive: copy everything into a folder with a temporary name, compare every file byte by byte, then rename it.
//!    Only then the old one is renamed out of the way (that only works if nobody has anything open in it), compared with the
//!    inventory once more and deleted, and only what is on that list. If something goes wrong before that, the old one stays as it was.
//!    If the PC stops in the middle, everything exists twice at worst.
use crate::ff::{Ctx, CANCELLED};
use crate::module::EventSink;
use crate::{watch, win};
use serde_json::{json, Value};
use std::ffi::c_void;
use std::io::Read;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

type Handle = *mut c_void;
type ProgressCallback = extern "system" fn(i64, i64, i64, i64, u32, u32, Handle, Handle, *mut c_void) -> u32;
#[link(name = "kernel32")]
extern "system" {
    fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    fn CopyFileExW(from: *const u16, to: *const u16, report: ProgressCallback, data: *mut c_void, cancel: *const i32, flags: u32) -> i32;
}
#[link(name = "shell32")]
extern "system" {
    fn SHGetKnownFolderPath(id: *const [u8; 16], flags: u32, account: Handle, out: *mut *mut u16) -> i32;
}
#[link(name = "ole32")]
extern "system" {
    fn CoTaskMemFree(p: *mut c_void);
}

const EXISTS: &str = "Dort gibt es schon etwas mit diesem Namen.";
const NAME: &str = "Dieser Name ist unter Windows nicht erlaubt.";
const IN_USE: &str = "Etwas in diesem Ordner ist gerade geöffnet oder geschützt. Schließ Programme, die darauf zugreifen, und versuch es noch einmal. Es wurde nichts verändert.";
const CHANGED: &str = "In dem Ordner hat sich währenddessen etwas geändert. Er bleibt, wo er ist.";

fn name_works(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default().trim_end().to_lowercase();
    let device_name = ["con", "prn", "aux", "nul"].contains(&stem.as_str()) || stem.len() == 4 && (stem.starts_with("com") || stem.starts_with("lpt")) && stem.ends_with(|c: char| c.is_ascii_digit());
    !device_name && !name.trim().is_empty() && name.encode_utf16().count() <= 230 && !name.ends_with([' ', '.']) && !name.chars().any(|c| c < ' ' || r#"<>:"/\|?*"#.contains(c))
}

fn file_name_of(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// A link into nowhere also counts as "exists".
fn there(p: &Path) -> bool {
    p.symlink_metadata().is_ok()
}

/// New folder inside an existing one. If the name exists already, everything stays as it is.
pub fn create(p: &Path) -> Result<Value, String> {
    if !p.is_absolute() || !name_works(&file_name_of(p)) {
        return Err(NAME.into());
    }
    if !p.parent().is_some_and(Path::is_dir) {
        return Err(format!("Den Ordner gibt es nicht: {}", p.parent().unwrap_or(p).display()));
    }
    if there(p) {
        return Err(EXISTS.into());
    }
    std::fs::create_dir(p).map_err(|e| format!("Der Ordner {} lässt sich nicht anlegen: {e}", p.display()))?;
    Ok(json!(p))
}

/// Only removes an empty folder; if something is in it by now, it stays.
pub fn remove(p: &Path) -> Result<Value, String> {
    std::fs::remove_dir(p).map(|_| Value::Null).map_err(|_| "Der Ordner ist nicht mehr leer und bleibt deshalb.".into())
}

// --------------------------------------------------------------------------- checking

fn key(p: &Path) -> String {
    p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

/// Is `p` the folder `top` or inside it?
fn same_or_inside(p: &Path, top: &Path) -> bool {
    let (p, o) = (key(p), key(top));
    p.strip_prefix(&o).is_some_and(|r| r.is_empty() || r.starts_with('\\'))
}

/// Desktop, documents, videos, pictures, music, downloads: Windows remembers where they are, simply renaming them breaks them.
fn user_folders() -> Vec<PathBuf> {
    const IDS: [[u8; 16]; 6] = [
        [0x3A, 0xCC, 0xBF, 0xB4, 0x2C, 0xDB, 0x4C, 0x42, 0xB0, 0x29, 0x7F, 0xE9, 0x9A, 0x87, 0xC6, 0x41],
        [0xD0, 0x9A, 0xD3, 0xFD, 0x8F, 0x23, 0xAF, 0x46, 0xAD, 0xB4, 0x6C, 0x85, 0x48, 0x03, 0x69, 0xC7],
        [0x1D, 0x9B, 0x98, 0x18, 0xB5, 0x99, 0x5B, 0x45, 0x84, 0x1C, 0xAB, 0x7C, 0x74, 0xE4, 0xDD, 0xFC],
        [0x30, 0x81, 0xE2, 0x33, 0x1E, 0x4E, 0x76, 0x46, 0x83, 0x5A, 0x98, 0x39, 0x5C, 0x3B, 0xC3, 0xBB],
        [0x71, 0xD5, 0xD8, 0x4B, 0x19, 0x6D, 0xD3, 0x48, 0xBE, 0x97, 0x42, 0x22, 0x20, 0x08, 0x0E, 0x43],
        [0x90, 0xE2, 0x4D, 0x37, 0x3F, 0x12, 0x65, 0x45, 0x91, 0x64, 0x39, 0xC4, 0x92, 0x5E, 0x46, 0x7B],
    ];
    IDS.iter().filter_map(|id| {
        let mut out = std::ptr::null_mut();
        // SAFETY: `id` is a valid id (16 bytes). Windows allocates the text, it ends with a zero and is freed afterwards.
        unsafe {
            let ok = SHGetKnownFolderPath(id, 0, std::ptr::null_mut(), &mut out) == 0 && !out.is_null();
            let p = ok.then(|| {
                let n = (0..).take_while(|i| *out.add(*i) != 0).count();
                PathBuf::from(std::ffi::OsString::from_wide(std::slice::from_raw_parts(out, n)))
            });
            CoTaskMemFree(out.cast());
            p
        }
    }).collect()
}

/// Folders that Windows or a program depends on.
fn protected(p: &Path) -> bool {
    let environment = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let fixed: Vec<PathBuf> = ["SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"].iter().filter_map(|k| environment(k)).collect();
    let top = ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramData", "PUBLIC", "OneDrive"].iter().filter_map(|k| environment(k)).chain(user_folders())
        .chain(std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)));
    fixed.iter().any(|f| same_or_inside(p, f) || same_or_inside(f, p)) || top.into_iter().any(|o| same_or_inside(&o, p))
}

/// Why this doesn't work; None = it does.
fn objection(from: &Path, to: &Path) -> Option<String> {
    let real = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf()); // also resolves substitute drives (subst) and links
    let target = to.parent();
    if !from.is_absolute() || !from.is_dir() {
        return Some("Den Ordner gibt es nicht mehr.".into());
    }
    if from.file_name().is_none() {
        return Some("Ein ganzes Laufwerk lässt sich nicht verschieben.".into());
    }
    if from.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) {
        return Some("Das ist nur eine Verknüpfung auf einen anderen Ordner. Die bleibt besser, wo sie ist.".into());
    }
    if protected(from) || protected(&real_without_prefix(&real(from))) {
        return Some("Von diesem Ordner hängt Windows oder ein Programm ab. Er bleibt besser, wie er ist.".into());
    }
    if !to.is_absolute() || !name_works(&file_name_of(to)) || to.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Some(NAME.into());
    }
    if from == to {
        return Some("Hier gibt es nichts zu tun.".into());
    }
    let Some(target) = target.filter(|z| z.is_dir()) else { return Some("Den Zielordner gibt es nicht.".into()) };
    if same_or_inside(target, from) || same_or_inside(&real(target), &real(from)) {
        return Some("Ein Ordner passt nicht in sich selbst.".into());
    }
    (key(from) != key(to) && there(to)).then(|| EXISTS.into())
}

/// `\\?\C:\x` → `C:\x`
fn real_without_prefix(p: &Path) -> PathBuf {
    let t = p.to_string_lossy();
    match (t.strip_prefix(r"\\?\UNC\"), t.strip_prefix(r"\\?\")) {
        (Some(n), _) => PathBuf::from(format!(r"\\{n}")),
        (_, Some(n)) => PathBuf::from(n),
        _ => p.to_path_buf(),
    }
}

/// Drive or share behind an existing path.
fn drive(p: &Path) -> String {
    let t = key(&real_without_prefix(&p.canonicalize().unwrap_or_else(|_| p.to_path_buf())));
    if t.starts_with(r"\\") { t.split('\\').take(4).collect::<Vec<_>>().join("\\") } else { t.chars().take(2).collect() }
}

/// Everything in a folder, from top to bottom, paths without the folder itself.
#[derive(PartialEq, Debug, Default, Clone)]
struct Inventory {
    folders: Vec<PathBuf>,
    files: Vec<(PathBuf, u64, Option<SystemTime>)>,
    /// there is a link in it; it isn't followed
    linked: bool,
}
impl Inventory {
    fn bytes(&self) -> u64 {
        self.files.iter().map(|d| d.1).sum()
    }
}

fn take_inventory(dir: &Path) -> std::io::Result<Inventory> {
    fn visit(dir: &Path, rel: &Path, b: &mut Inventory) -> std::io::Result<()> {
        let mut l = std::fs::read_dir(dir)?.collect::<std::io::Result<Vec<_>>>()?;
        l.sort_by_key(|e| e.file_name());
        for e in l {
            let (m, r) = (e.path().symlink_metadata()?, rel.join(e.file_name())); // the details from the directory sometimes lag behind
            if m.file_type().is_symlink() {
                b.linked = true;
            } else if m.is_dir() {
                b.folders.push(r.clone());
                visit(&e.path(), &r, b)?;
            } else {
                b.files.push((r, m.len(), m.modified().ok()));
            }
        }
        Ok(())
    }
    let mut b = Inventory::default();
    visit(dir, Path::new(""), &mut b)?;
    Ok(b)
}

/// For the question to the user: `fehler` (empty = works), how much is in it and whether it goes to another drive.
pub fn check(from: &Path, to: &Path) -> Value {
    let error = |t: String| json!({ "fehler": t, "dateien": 0, "bytes": 0, "anderes": false });
    if let Some(t) = objection(from, to) {
        return error(t);
    }
    let other_drive = to.parent().is_some_and(|z| drive(z) != drive(from));
    let b = match take_inventory(from) {
        Ok(b) => b,
        Err(e) if other_drive => return error(format!("Der Ordner lässt sich nicht ganz lesen: {e}")),
        Err(_) => Inventory::default(),
    };
    let free = to.parent().filter(|_| other_drive).and_then(|z| win::free_space(z).ok());
    let text = if other_drive && b.linked {
        "In dem Ordner stecken Verknüpfungen auf andere Ordner. Auf ein anderes Laufwerk geht das nur von Hand.".to_string()
    } else if free.is_some_and(|f| b.bytes() >= f) {
        "Dort ist nicht genug Platz.".to_string()
    } else {
        String::new()
    };
    json!({ "fehler": text, "dateien": b.files.len(), "bytes": b.bytes(), "anderes": other_drive })
}

// --------------------------------------------------------------------------- moving

static RUNNING: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);

/// Stop a copy that is running; the old folder stays unchanged then.
pub fn end() {
    if let Some(c) = RUNNING.lock().unwrap().as_ref() {
        c.cancel();
    }
}

/// For calls to Windows: complete, with the prefix for long paths and a zero at the end.
fn w(p: &Path) -> Vec<u16> {
    let p = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    let t = p.as_os_str();
    let s = t.to_string_lossy();
    let front = if s.starts_with(r"\\?\") { "" } else if s.starts_with(r"\\") { r"\\?\UNC" } else { r"\\?\" };
    let from = usize::from(front.ends_with("UNC")); // \\server becomes \\?\UNC\server
    front.encode_utf16().chain(t.encode_wide().skip(from)).chain([0]).collect()
}

/// Rename a whole folder. Fails if the target exists. Virus scanners and players hold on to files for a moment, so it tries several times.
fn rename(from: &Path, to: &Path) -> std::io::Result<()> {
    let (a, b, start) = (w(from), w(to), Instant::now());
    loop {
        // SAFETY: both texts end with a zero and live until after the call.
        if unsafe { MoveFileExW(a.as_ptr(), b.as_ptr(), 0) } != 0 {
            return Ok(());
        }
        let e = std::io::Error::last_os_error();
        if !matches!(e.raw_os_error(), Some(5 | 32 | 33)) || start.elapsed() > Duration::from_millis(2500) {
            return Err(e);
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn plain_error(e: &std::io::Error) -> String {
    match e.raw_os_error() {
        Some(5 | 19 | 32 | 33) => IN_USE.into(),
        Some(80 | 183) => EXISTS.into(),
        Some(112 | 39) => "Der Datenträger ist voll. Der Ordner bleibt, wo er ist.".into(),
        Some(2 | 3) => "Den Ordner gibt es nicht mehr.".into(),
        _ => e.to_string(),
    }
}

/// Copy a file (with attributes and times) and then compare both versions byte by byte.
fn copy_file(ctx: &Ctx, from: &Path, to: &Path, progress: &mut dyn FnMut(u64)) -> Result<(), String> {
    struct CopyState<'a> {
        ctx: &'a Ctx,
        progress: &'a mut dyn FnMut(u64),
        last: i64,
    }
    extern "system" fn report(_: i64, now: i64, _: i64, _: i64, _: u32, _: u32, _: Handle, _: Handle, data: *mut c_void) -> u32 {
        // SAFETY: Windows passes on exactly the pointer to `copy` while CopyFileExW is running; nobody else uses it.
        let l = unsafe { &mut *data.cast::<CopyState>() };
        (l.progress)((now - l.last).max(0) as u64 / 2); // copying and comparing count for half each
        l.last = now;
        u32::from(l.ctx.cancelled())
    }
    let meta = from.metadata().map_err(|e| plain_error(&e))?;
    let (a, b) = (w(from), w(to));
    let mut copy = CopyState { ctx, progress, last: 0 };
    // SAFETY: texts end with a zero; `copy` lives until after the call. 1 = never overwrite anything.
    if unsafe { CopyFileExW(a.as_ptr(), b.as_ptr(), report, (&mut copy as *mut CopyState).cast(), std::ptr::null(), 1) } == 0 {
        let e = std::io::Error::last_os_error();
        return Err(if ctx.cancelled() { CANCELLED.into() } else { plain_error(&e) });
    }
    // Set the creation time and really write everything to the disk; a write protection only gets in the way for a moment
    let permissions = to.metadata().map_err(|e| plain_error(&e))?.permissions();
    writable(to);
    let mut times = std::fs::FileTimes::new();
    if let Ok(t) = meta.modified() {
        times = times.set_modified(t);
    }
    if let Ok(t) = meta.created() {
        times = std::os::windows::fs::FileTimesExt::set_created(times, t);
    }
    std::fs::File::options().write(true).open(to).and_then(|f| f.set_times(times).and_then(|_| f.sync_all())).map_err(|e| plain_error(&e))?;
    std::fs::set_permissions(to, permissions).map_err(|e| plain_error(&e))?;
    let open = |p: &Path| std::fs::File::open(p).map_err(|e| plain_error(&e));
    let (mut q, mut z, mut x, mut y) = (open(from)?, open(to)?, vec![0u8; 4 << 20], vec![0u8; 4 << 20]);
    loop {
        if ctx.cancelled() {
            return Err(CANCELLED.into());
        }
        let (n, m) = (full(&mut q, &mut x)?, full(&mut z, &mut y)?);
        if x[..n] != y[..m] {
            return Err("Die Kopie stimmt nicht mit dem Original überein. Der Ordner bleibt, wo er ist.".into());
        }
        if n == 0 {
            return Ok(());
        }
        (copy.progress)(n as u64 / 2);
    }
}

/// Read as much as fits into the buffer or is left.
fn full(f: &mut std::fs::File, b: &mut [u8]) -> Result<usize, String> {
    let mut n = 0;
    while n < b.len() {
        match f.read(&mut b[n..]).map_err(|e| plain_error(&e))? {
            0 => break,
            k => n += k,
        }
    }
    Ok(n)
}

#[allow(clippy::permissions_set_readonly_false)] // on Windows this is only the read-only flag
fn writable(p: &Path) {
    if let Ok(m) = p.metadata() {
        let mut r = m.permissions();
        if r.readonly() {
            r.set_readonly(false);
            let _ = std::fs::set_permissions(p, r);
        }
    }
}

/// Remove exactly what is in the inventory. true = the folder is completely gone.
fn remove_listed(dir: &Path, b: &Inventory) -> bool {
    for (r, ..) in &b.files {
        let p = dir.join(r);
        writable(&p);
        let _ = std::fs::remove_file(p);
    }
    for r in b.folders.iter().rev().map(|r| dir.join(r)).chain([dir.to_path_buf()]) {
        writable(&r);
        let _ = std::fs::remove_dir(r);
    }
    !there(dir)
}

/// To another drive. Returns the rest that could not be deleted.
fn to_other_drive(ctx: &Ctx, from: &Path, to: &Path, b: &Inventory, progress: &mut dyn FnMut(usize, u64)) -> Result<Option<PathBuf>, String> {
    let beside = |p: &Path, what: &str| p.with_file_name(format!("{}.{}.{what}", file_name_of(p), std::process::id()));
    let (tmp, old) = (beside(to, "unfertig"), beside(from, "alt"));
    let unchanged = |p: &Path| take_inventory(p).is_ok_and(|x| x == *b);
    std::fs::create_dir(&tmp).map_err(|e| plain_error(&e))?;
    let mut run = || -> Result<(), String> {
        for r in &b.folders {
            std::fs::create_dir(tmp.join(r)).map_err(|e| plain_error(&e))?;
        }
        for (i, (r, ..)) in b.files.iter().enumerate() {
            copy_file(ctx, &from.join(r), &tmp.join(r), &mut |n| progress(i, n))?;
        }
        if !unchanged(from) {
            return Err(CHANGED.into());
        }
        rename(&tmp, to).map_err(|e| plain_error(&e))
    };
    run().inspect_err(|_| {
        remove_listed(&tmp, b);
        let _ = std::fs::remove_dir_all(&tmp); // belongs only to us
    })?;
    // From here on everything is at the target and checked. Renaming the old folder out of the way only works if nobody has anything open in it.
    if let Err(e) = rename(from, &old) {
        remove_listed(to, b);
        return Err(plain_error(&e));
    }
    if !unchanged(&old) {
        rename(&old, from).map_err(|_| format!("{CHANGED} Er heißt jetzt {}.", old.display()))?;
        remove_listed(to, b);
        return Err(CHANGED.into());
    }
    Ok((!remove_listed(&old, b)).then_some(old))
}

/// Rename or move a folder. Returns all files in it (old, new), so that list and history can follow.
pub fn move_folder(emit: &EventSink, from: &Path, to: &Path) -> Result<Value, String> {
    struct Busy;
    impl Drop for Busy {
        fn drop(&mut self) {
            *RUNNING.lock().unwrap() = None;
        }
    }
    let ctx = Arc::new(Ctx::default());
    {
        let mut l = RUNNING.lock().unwrap();
        if l.is_some() {
            return Err("Es wird gerade schon ein Ordner verschoben.".into());
        }
        *l = Some(ctx.clone());
    }
    let _busy = Busy;
    if let Some(t) = objection(from, to) {
        return Err(t);
    }
    let b = take_inventory(from).map_err(|e| plain_error(&e))?;
    let pairs: Vec<(String, String)> = b.files.iter().map(|(r, ..)| (from.join(r).to_string_lossy().into_owned(), to.join(r).to_string_lossy().into_owned())).collect();
    for (_, n) in &pairs {
        watch::own(Path::new(n)); // a watched folder must not take them for new recordings
    }
    let rest = match rename(from, to) {
        Ok(()) => None,
        Err(e) if e.raw_os_error() == Some(17) => {
            if let Some(t) = check(from, to)["fehler"].as_str().filter(|t| !t.is_empty()) {
                return Err(t.into());
            }
            let (total, mut done, mut last_report) = (b.bytes().max(1), 0u64, None::<Instant>);
            to_other_drive(&ctx, from, to, &b, &mut |i, n| {
                done += n;
                if last_report.is_none_or(|t| t.elapsed() > Duration::from_millis(150)) {
                    last_report = Some(Instant::now());
                    emit("liste-ordner", json!({ "nr": i + 1, "gesamt": b.files.len(), "anteil": (done as f64 / total as f64).min(1.0), "name": file_name_of(&b.files[i].0) }));
                }
            })?
        }
        Err(e) => return Err(plain_error(&e)),
    };
    for (_, n) in &pairs {
        watch::own_done(Path::new(n));
    }
    Ok(json!({ "ok": pairs.iter().map(|(a, b)| json!({ "von": a, "nach": b })).collect::<Vec<_>>(), "rest": rest }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_folder(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("g2p-ordner-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    /// A folder with everything that can go wrong: subfolder, empty folder, umlauts, write protection, empty file, foreign files.
    fn fill(d: &Path) -> PathBuf {
        let q = d.join("Clips ü");
        std::fs::create_dir_all(q.join("Tag 1").join("tief")).unwrap();
        std::fs::create_dir(q.join("leer")).unwrap();
        std::fs::write(q.join("a.mp4"), vec![7u8; (5 << 20) + 3]).unwrap();
        std::fs::write(q.join("Tag 1").join("b ö.mkv"), "b").unwrap();
        std::fs::write(q.join("Tag 1").join("tief").join("notiz.txt"), "").unwrap();
        let r = q.join("schreibschutz.srt");
        std::fs::write(&r, "s").unwrap();
        let mut m = r.metadata().unwrap().permissions();
        m.set_readonly(true);
        std::fs::set_permissions(&r, m).unwrap();
        q
    }
    /// At most one operation is running, the tests would otherwise get in each other's way.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    fn silent() -> EventSink {
        Arc::new(|_, _| {})
    }
    fn clear_away(d: &Path) {
        if let Ok(b) = take_inventory(d) {
            remove_listed(d, &b);
        }
        assert!(!d.exists());
    }

    #[test]
    fn creates_and_removes_only_empty_ones() {
        let d = test_folder("neu");
        let n = d.join("Neu ü");
        create(&n).unwrap();
        assert!(n.is_dir() && create(&n).is_err());
        for bad in ["a:b", "a.", "a ", "a?", "con", "LPT1.x"] {
            assert!(create(&d.join(bad)).is_err(), "{bad}");
        }
        assert!(create(&d.join("fehlt").join("x")).is_err() && create(Path::new("relativ")).is_err());
        std::fs::write(n.join("a.txt"), "x").unwrap();
        assert!(remove(&n).is_err() && n.is_dir());
        std::fs::remove_file(n.join("a.txt")).unwrap();
        assert!(remove(&n).is_ok() && !n.exists());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn rename_and_back() {
        let _n = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let d = test_folder("um");
        let (q, z) = (fill(&d), d.join("Neuer Name"));
        let before = take_inventory(&q).unwrap();
        let r = move_folder(&silent(), &q, &z).unwrap();
        assert!(r["ok"].as_array().unwrap().len() == 4 && r["rest"].is_null() && !q.exists() && take_inventory(&z).unwrap() == before, "{r}");
        move_folder(&silent(), &z, &q).unwrap();
        assert!(!z.exists() && take_inventory(&q).unwrap() == before);
        move_folder(&silent(), &q, &d.join("CLIPS Ü")).unwrap(); // only upper and lower case
        assert_eq!(std::fs::read_dir(&d).unwrap().next().unwrap().unwrap().file_name(), "CLIPS Ü");
        clear_away(&d);
    }

    #[test]
    fn never_overwrites_and_leaves_important_folders_alone() {
        let _n = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let d = test_folder("nie");
        let q = fill(&d);
        std::fs::create_dir(d.join("schon da")).unwrap();
        std::fs::write(d.join("datei"), "x").unwrap();
        let no = |from: &Path, to: &Path| move_folder(&silent(), from, to).unwrap_err();
        assert_eq!(no(&q, &d.join("schon da")), EXISTS, "auch nicht über einen leeren Ordner");
        assert_eq!(no(&q, &d.join("datei")), EXISTS);
        assert_eq!(no(&q, &q.join("leer").join("x")), "Ein Ordner passt nicht in sich selbst.");
        assert_eq!(no(&q, &d.join("a.")), NAME);
        assert!(no(&q, &d.join("fehlt").join("x")).contains("Zielordner") && no(&d.join("fehlt"), &d.join("x")).contains("nicht mehr"));
        for k in ["SystemRoot", "ProgramFiles", "USERPROFILE", "LOCALAPPDATA"] {
            let p = PathBuf::from(std::env::var_os(k).unwrap());
            assert!(objection(&p, &d.join("weg")).unwrap().contains("Windows"), "{k}");
        }
        assert!(user_folders().len() >= 4 && user_folders().iter().filter(|p| p.is_dir()).all(|p| objection(p, &d.join("weg")).is_some()));
        assert!(objection(Path::new(r"C:\"), &d.join("weg")).is_some() && objection(&PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32"), &d.join("weg")).is_some());
        assert!(q.join("a.mp4").exists());
        clear_away(&d);
    }

    /// The way across drives, here on the same one: it doesn't care where the target is.
    #[test]
    fn copies_checks_and_only_then_removes() {
        let d = test_folder("weit");
        let (q, z) = (fill(&d), d.join("Ziel"));
        let (before, ctx) = (take_inventory(&q).unwrap(), Ctx::default());
        let created = q.join("a.mp4").metadata().unwrap().created().unwrap();
        let mut sum = 0;
        assert_eq!(to_other_drive(&ctx, &q, &z, &before, &mut |_, n| sum += n).unwrap(), None);
        assert!(!q.exists() && take_inventory(&z).unwrap() == before && z.join("a.mp4").metadata().unwrap().created().unwrap() == created);
        assert!(z.join("schreibschutz.srt").metadata().unwrap().permissions().readonly() && sum.abs_diff(before.bytes()) < 8, "{sum}");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1, "nichts Vorläufiges übrig");
        clear_away(&d);
    }

    #[test]
    fn cancelling_and_files_in_use_change_nothing() {
        let _n = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        use std::os::windows::fs::OpenOptionsExt;
        let d = test_folder("ab");
        let (q, z) = (fill(&d), d.join("Ziel"));
        let before = take_inventory(&q).unwrap();
        let intact = || take_inventory(&q).unwrap() == before && std::fs::read_dir(&d).unwrap().count() == 1;
        let ctx = Ctx::default();
        assert_eq!(to_other_drive(&ctx, &q, &z, &before, &mut |i, _| if i == 1 { ctx.cancel() }).unwrap_err(), CANCELLED);
        assert!(intact(), "Abbruch");
        // Someone has a file open: reading works, renaming out of the way doesn't
        let open = std::fs::File::options().read(true).share_mode(1).open(q.join("a.mp4")).unwrap();
        assert_eq!(to_other_drive(&Ctx::default(), &q, &z, &before, &mut |_, _| {}).unwrap_err(), IN_USE);
        assert!(intact(), "benutzt");
        assert_eq!(move_folder(&silent(), &q, &z).unwrap_err(), IN_USE);
        drop(open);
        // A file is added in the meantime
        let new = q.join("neu.txt");
        assert_eq!(to_other_drive(&Ctx::default(), &q, &z, &before, &mut |_, _| std::fs::write(&new, "x").unwrap()).unwrap_err(), CHANGED);
        std::fs::remove_file(&new).unwrap();
        assert!(intact(), "geändert");
        clear_away(&d);
    }

    /// Really to another drive, if there is one: `G2P_ANDERES=D:\folder cargo test`
    #[test]
    fn to_another_drive() {
        let _n = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let Some(o) = std::env::var_os("G2P_ANDERES").map(PathBuf::from) else { return };
        let d = test_folder("lw");
        let (q, z) = (fill(&d), o.join(format!("g2p-lw-{}", std::process::id())));
        let before = take_inventory(&q).unwrap();
        let p = check(&q, &z);
        assert!(p["fehler"] == "" && p["anderes"] == true && p["dateien"] == 4, "{p}");
        move_folder(&silent(), &q, &z).unwrap();
        assert!(!q.exists() && take_inventory(&z).unwrap() == before);
        move_folder(&silent(), &z, &q).unwrap();
        assert!(!z.exists() && take_inventory(&q).unwrap() == before);
        clear_away(&d);
    }
}
