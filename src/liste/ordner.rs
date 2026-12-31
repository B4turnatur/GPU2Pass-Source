// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Ordner für die Warteschlange (`ui/dateien.js`): leere anlegen und wegnehmen, ganze umbenennen und verschieben.
//! Einzelne Dateien bewegt nur `mediathek/dateien.rs`.
//!
//! Verschieben ist alles oder nichts, überschrieben wird nie:
//!  * Gleiches Laufwerk: Windows benennt den Ordner in einem Zug um.
//!  * Anderes Laufwerk: alles in einen Ordner mit vorläufigem Namen kopieren, jede Datei Byte für Byte vergleichen, dann benennen.
//!    Erst danach wird der alte beiseite benannt (das klappt nur, wenn niemand etwas darin offen hat), noch einmal mit der
//!    Bestandsliste verglichen und gelöscht, und zwar nur, was auf dieser Liste steht. Geht vorher etwas schief, bleibt der alte, wie er war.
//!    Bricht der PC mittendrin ab, liegt schlimmstenfalls alles doppelt da.
use crate::ff::{Ctx, CANCELLED};
use crate::module::Melder;
use crate::{watch, win};
use serde_json::{json, Value};
use std::ffi::c_void;
use std::io::Read;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

type Handle = *mut c_void;
type Fortschritt = extern "system" fn(i64, i64, i64, i64, u32, u32, Handle, Handle, *mut c_void) -> u32;
#[link(name = "kernel32")]
extern "system" {
    fn MoveFileExW(von: *const u16, nach: *const u16, flags: u32) -> i32;
    fn CopyFileExW(von: *const u16, nach: *const u16, melde: Fortschritt, daten: *mut c_void, abbruch: *const i32, flags: u32) -> i32;
}
#[link(name = "shell32")]
extern "system" {
    fn SHGetKnownFolderPath(id: *const [u8; 16], flags: u32, konto: Handle, raus: *mut *mut u16) -> i32;
}
#[link(name = "ole32")]
extern "system" {
    fn CoTaskMemFree(p: *mut c_void);
}

const GIBT_ES: &str = "Dort gibt es schon etwas mit diesem Namen.";
const NAME: &str = "Dieser Name ist unter Windows nicht erlaubt.";
const BENUTZT: &str = "Etwas in diesem Ordner ist gerade geöffnet oder geschützt. Schließ Programme, die darauf zugreifen, und versuch es noch einmal. Es wurde nichts verändert.";
const ANDERS: &str = "In dem Ordner hat sich währenddessen etwas geändert. Er bleibt, wo er ist.";

fn name_geht(name: &str) -> bool {
    let stamm = name.split('.').next().unwrap_or_default().trim_end().to_lowercase();
    let geraet = ["con", "prn", "aux", "nul"].contains(&stamm.as_str()) || stamm.len() == 4 && (stamm.starts_with("com") || stamm.starts_with("lpt")) && stamm.ends_with(|c: char| c.is_ascii_digit());
    !geraet && !name.trim().is_empty() && name.encode_utf16().count() <= 230 && !name.ends_with([' ', '.']) && !name.chars().any(|c| c < ' ' || r#"<>:"/\|?*"#.contains(c))
}

fn name_von(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Auch eine Verknüpfung ins Leere zählt als „gibt es“.
fn da(p: &Path) -> bool {
    p.symlink_metadata().is_ok()
}

/// Neuer Ordner in einem vorhandenen. Gibt es den Namen schon, bleibt alles, wie es ist.
pub fn anlegen(p: &Path) -> Result<Value, String> {
    if !p.is_absolute() || !name_geht(&name_von(p)) {
        return Err(NAME.into());
    }
    if !p.parent().is_some_and(Path::is_dir) {
        return Err(format!("Den Ordner gibt es nicht: {}", p.parent().unwrap_or(p).display()));
    }
    if da(p) {
        return Err(GIBT_ES.into());
    }
    std::fs::create_dir(p).map_err(|e| format!("Der Ordner {} lässt sich nicht anlegen: {e}", p.display()))?;
    Ok(json!(p))
}

/// Nimmt nur einen leeren Ordner weg; liegt inzwischen etwas darin, bleibt er.
pub fn wegnehmen(p: &Path) -> Result<Value, String> {
    std::fs::remove_dir(p).map(|_| Value::Null).map_err(|_| "Der Ordner ist nicht mehr leer und bleibt deshalb.".into())
}

// --------------------------------------------------------------------------- Prüfen

fn key(p: &Path) -> String {
    p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

/// Ist `p` der Ordner `oben` oder liegt darin?
fn in_oder_gleich(p: &Path, oben: &Path) -> bool {
    let (p, o) = (key(p), key(oben));
    p.strip_prefix(&o).is_some_and(|r| r.is_empty() || r.starts_with('\\'))
}

/// Desktop, Dokumente, Videos, Bilder, Musik, Downloads: Windows merkt sich ihren Ort, einfach umbenennen macht sie kaputt.
fn eigene_ordner() -> Vec<PathBuf> {
    const IDS: [[u8; 16]; 6] = [
        [0x3A, 0xCC, 0xBF, 0xB4, 0x2C, 0xDB, 0x4C, 0x42, 0xB0, 0x29, 0x7F, 0xE9, 0x9A, 0x87, 0xC6, 0x41],
        [0xD0, 0x9A, 0xD3, 0xFD, 0x8F, 0x23, 0xAF, 0x46, 0xAD, 0xB4, 0x6C, 0x85, 0x48, 0x03, 0x69, 0xC7],
        [0x1D, 0x9B, 0x98, 0x18, 0xB5, 0x99, 0x5B, 0x45, 0x84, 0x1C, 0xAB, 0x7C, 0x74, 0xE4, 0xDD, 0xFC],
        [0x30, 0x81, 0xE2, 0x33, 0x1E, 0x4E, 0x76, 0x46, 0x83, 0x5A, 0x98, 0x39, 0x5C, 0x3B, 0xC3, 0xBB],
        [0x71, 0xD5, 0xD8, 0x4B, 0x19, 0x6D, 0xD3, 0x48, 0xBE, 0x97, 0x42, 0x22, 0x20, 0x08, 0x0E, 0x43],
        [0x90, 0xE2, 0x4D, 0x37, 0x3F, 0x12, 0x65, 0x45, 0x91, 0x64, 0x39, 0xC4, 0x92, 0x5E, 0x46, 0x7B],
    ];
    IDS.iter().filter_map(|id| {
        let mut raus = std::ptr::null_mut();
        // SAFETY: `id` ist eine gültige Kennung (16 Byte). Windows legt den Text an, er endet mit einer Null und wird danach freigegeben.
        unsafe {
            let ok = SHGetKnownFolderPath(id, 0, std::ptr::null_mut(), &mut raus) == 0 && !raus.is_null();
            let p = ok.then(|| {
                let n = (0..).take_while(|i| *raus.add(*i) != 0).count();
                PathBuf::from(std::ffi::OsString::from_wide(std::slice::from_raw_parts(raus, n)))
            });
            CoTaskMemFree(raus.cast());
            p
        }
    }).collect()
}

/// Ordner, von denen Windows oder ein Programm abhängt.
fn geschuetzt(p: &Path) -> bool {
    let umgebung = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let fest: Vec<PathBuf> = ["SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"].iter().filter_map(|k| umgebung(k)).collect();
    let oben = ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramData", "PUBLIC", "OneDrive"].iter().filter_map(|k| umgebung(k)).chain(eigene_ordner())
        .chain(std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)));
    fest.iter().any(|f| in_oder_gleich(p, f) || in_oder_gleich(f, p)) || oben.into_iter().any(|o| in_oder_gleich(&o, p))
}

/// Warum das nicht geht; None = geht.
fn einwand(von: &Path, nach: &Path) -> Option<String> {
    let echt = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf()); // löst auch Ersatzlaufwerke (subst) und Verknüpfungen auf
    let ziel = nach.parent();
    if !von.is_absolute() || !von.is_dir() {
        return Some("Den Ordner gibt es nicht mehr.".into());
    }
    if von.file_name().is_none() {
        return Some("Ein ganzes Laufwerk lässt sich nicht verschieben.".into());
    }
    if von.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) {
        return Some("Das ist nur eine Verknüpfung auf einen anderen Ordner. Die bleibt besser, wo sie ist.".into());
    }
    if geschuetzt(von) || geschuetzt(&echt_ohne_vorsatz(&echt(von))) {
        return Some("Von diesem Ordner hängt Windows oder ein Programm ab. Er bleibt besser, wie er ist.".into());
    }
    if !nach.is_absolute() || !name_geht(&name_von(nach)) || nach.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Some(NAME.into());
    }
    if von == nach {
        return Some("Hier gibt es nichts zu tun.".into());
    }
    let Some(ziel) = ziel.filter(|z| z.is_dir()) else { return Some("Den Zielordner gibt es nicht.".into()) };
    if in_oder_gleich(ziel, von) || in_oder_gleich(&echt(ziel), &echt(von)) {
        return Some("Ein Ordner passt nicht in sich selbst.".into());
    }
    (key(von) != key(nach) && da(nach)).then(|| GIBT_ES.into())
}

/// `\\?\C:\x` → `C:\x`
fn echt_ohne_vorsatz(p: &Path) -> PathBuf {
    let t = p.to_string_lossy();
    match (t.strip_prefix(r"\\?\UNC\"), t.strip_prefix(r"\\?\")) {
        (Some(n), _) => PathBuf::from(format!(r"\\{n}")),
        (_, Some(n)) => PathBuf::from(n),
        _ => p.to_path_buf(),
    }
}

/// Laufwerk oder Freigabe hinter einem vorhandenen Pfad.
fn laufwerk(p: &Path) -> String {
    let t = key(&echt_ohne_vorsatz(&p.canonicalize().unwrap_or_else(|_| p.to_path_buf())));
    if t.starts_with(r"\\") { t.split('\\').take(4).collect::<Vec<_>>().join("\\") } else { t.chars().take(2).collect() }
}

/// Alles in einem Ordner, von oben nach unten, Pfade ohne den Ordner davor.
#[derive(PartialEq, Debug, Default, Clone)]
struct Bestand {
    ordner: Vec<PathBuf>,
    dateien: Vec<(PathBuf, u64, Option<SystemTime>)>,
    /// eine Verknüpfung darin; hineingesehen wird nicht
    verknuepft: bool,
}
impl Bestand {
    fn bytes(&self) -> u64 {
        self.dateien.iter().map(|d| d.1).sum()
    }
}

fn aufnehmen(dir: &Path) -> std::io::Result<Bestand> {
    fn geh(dir: &Path, rel: &Path, b: &mut Bestand) -> std::io::Result<()> {
        let mut l = std::fs::read_dir(dir)?.collect::<std::io::Result<Vec<_>>>()?;
        l.sort_by_key(|e| e.file_name());
        for e in l {
            let (m, r) = (e.path().symlink_metadata()?, rel.join(e.file_name())); // die Angaben aus dem Verzeichnis hinken manchmal nach
            if m.file_type().is_symlink() {
                b.verknuepft = true;
            } else if m.is_dir() {
                b.ordner.push(r.clone());
                geh(&e.path(), &r, b)?;
            } else {
                b.dateien.push((r, m.len(), m.modified().ok()));
            }
        }
        Ok(())
    }
    let mut b = Bestand::default();
    geh(dir, Path::new(""), &mut b)?;
    Ok(b)
}

/// Für die Rückfrage: `fehler` (leer = geht), wie viel darin liegt und ob es auf ein anderes Laufwerk geht.
pub fn pruefe(von: &Path, nach: &Path) -> Value {
    let fehler = |t: String| json!({ "fehler": t, "dateien": 0, "bytes": 0, "anderes": false });
    if let Some(t) = einwand(von, nach) {
        return fehler(t);
    }
    let anderes = nach.parent().is_some_and(|z| laufwerk(z) != laufwerk(von));
    let b = match aufnehmen(von) {
        Ok(b) => b,
        Err(e) if anderes => return fehler(format!("Der Ordner lässt sich nicht ganz lesen: {e}")),
        Err(_) => Bestand::default(),
    };
    let frei = nach.parent().filter(|_| anderes).and_then(|z| win::free_space(z).ok());
    let text = if anderes && b.verknuepft {
        "In dem Ordner stecken Verknüpfungen auf andere Ordner. Auf ein anderes Laufwerk geht das nur von Hand.".to_string()
    } else if frei.is_some_and(|f| b.bytes() >= f) {
        "Dort ist nicht genug Platz.".to_string()
    } else {
        String::new()
    };
    json!({ "fehler": text, "dateien": b.dateien.len(), "bytes": b.bytes(), "anderes": anderes })
}

// --------------------------------------------------------------------------- Bewegen

static LAUF: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);

/// Laufendes Kopieren anhalten; der alte Ordner bleibt dann unverändert.
pub fn ende() {
    if let Some(c) = LAUF.lock().unwrap().as_ref() {
        c.cancel();
    }
}

/// Für Windows-Aufrufe: vollständig, mit Vorsatz für lange Pfade und Null am Ende.
fn w(p: &Path) -> Vec<u16> {
    let p = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    let t = p.as_os_str();
    let s = t.to_string_lossy();
    let vorn = if s.starts_with(r"\\?\") { "" } else if s.starts_with(r"\\") { r"\\?\UNC" } else { r"\\?\" };
    let ab = usize::from(vorn.ends_with("UNC")); // aus \\server wird \\?\UNC\server
    vorn.encode_utf16().chain(t.encode_wide().skip(ab)).chain([0]).collect()
}

/// Ganzen Ordner umbenennen. Gibt es das Ziel schon, schlägt es fehl. Virenscanner und Abspieler halten Dateien noch kurz fest, deshalb mehrere Versuche.
fn umbenennen(von: &Path, nach: &Path) -> std::io::Result<()> {
    let (a, b, start) = (w(von), w(nach), Instant::now());
    loop {
        // SAFETY: beide Texte enden mit einer Null und leben bis nach dem Aufruf.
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

fn klartext(e: &std::io::Error) -> String {
    match e.raw_os_error() {
        Some(5 | 19 | 32 | 33) => BENUTZT.into(),
        Some(80 | 183) => GIBT_ES.into(),
        Some(112 | 39) => "Der Datenträger ist voll. Der Ordner bleibt, wo er ist.".into(),
        Some(2 | 3) => "Den Ordner gibt es nicht mehr.".into(),
        _ => e.to_string(),
    }
}

/// Eine Datei kopieren (mit Attributen und Zeiten) und danach beide Fassungen Byte für Byte vergleichen.
fn kopiere(ctx: &Ctx, von: &Path, nach: &Path, stand: &mut dyn FnMut(u64)) -> Result<(), String> {
    struct Lage<'a> {
        ctx: &'a Ctx,
        stand: &'a mut dyn FnMut(u64),
        war: i64,
    }
    extern "system" fn melde(_: i64, jetzt: i64, _: i64, _: i64, _: u32, _: u32, _: Handle, _: Handle, daten: *mut c_void) -> u32 {
        // SAFETY: Windows reicht genau den Zeiger auf `lage` durch, solange CopyFileExW läuft; niemand sonst benutzt ihn.
        let l = unsafe { &mut *daten.cast::<Lage>() };
        (l.stand)((jetzt - l.war).max(0) as u64 / 2); // Kopieren und Vergleichen zählen je zur Hälfte
        l.war = jetzt;
        u32::from(l.ctx.cancelled())
    }
    let meta = von.metadata().map_err(|e| klartext(&e))?;
    let (a, b) = (w(von), w(nach));
    let mut lage = Lage { ctx, stand, war: 0 };
    // SAFETY: Texte enden mit einer Null; `lage` lebt bis nach dem Aufruf. 1 = Vorhandenes nie überschreiben.
    if unsafe { CopyFileExW(a.as_ptr(), b.as_ptr(), melde, (&mut lage as *mut Lage).cast(), std::ptr::null(), 1) } == 0 {
        let e = std::io::Error::last_os_error();
        return Err(if ctx.cancelled() { CANCELLED.into() } else { klartext(&e) });
    }
    // Entstehungszeit nachtragen und alles wirklich auf die Platte schreiben; ein Schreibschutz stört dabei nur kurz
    let rechte = nach.metadata().map_err(|e| klartext(&e))?.permissions();
    schreibbar(nach);
    let mut zeiten = std::fs::FileTimes::new();
    if let Ok(t) = meta.modified() {
        zeiten = zeiten.set_modified(t);
    }
    if let Ok(t) = meta.created() {
        zeiten = std::os::windows::fs::FileTimesExt::set_created(zeiten, t);
    }
    std::fs::File::options().write(true).open(nach).and_then(|f| f.set_times(zeiten).and_then(|_| f.sync_all())).map_err(|e| klartext(&e))?;
    std::fs::set_permissions(nach, rechte).map_err(|e| klartext(&e))?;
    let auf = |p: &Path| std::fs::File::open(p).map_err(|e| klartext(&e));
    let (mut q, mut z, mut x, mut y) = (auf(von)?, auf(nach)?, vec![0u8; 4 << 20], vec![0u8; 4 << 20]);
    loop {
        if ctx.cancelled() {
            return Err(CANCELLED.into());
        }
        let (n, m) = (voll(&mut q, &mut x)?, voll(&mut z, &mut y)?);
        if x[..n] != y[..m] {
            return Err("Die Kopie stimmt nicht mit dem Original überein. Der Ordner bleibt, wo er ist.".into());
        }
        if n == 0 {
            return Ok(());
        }
        (lage.stand)(n as u64 / 2);
    }
}

/// So viel lesen, wie in den Puffer passt oder noch da ist.
fn voll(f: &mut std::fs::File, b: &mut [u8]) -> Result<usize, String> {
    let mut n = 0;
    while n < b.len() {
        match f.read(&mut b[n..]).map_err(|e| klartext(&e))? {
            0 => break,
            k => n += k,
        }
    }
    Ok(n)
}

#[allow(clippy::permissions_set_readonly_false)] // unter Windows nur der Schreibschutz-Haken
fn schreibbar(p: &Path) {
    if let Ok(m) = p.metadata() {
        let mut r = m.permissions();
        if r.readonly() {
            r.set_readonly(false);
            let _ = std::fs::set_permissions(p, r);
        }
    }
}

/// Genau das wegnehmen, was in der Bestandsliste steht. true = der Ordner ist ganz weg.
fn entferne(dir: &Path, b: &Bestand) -> bool {
    for (r, ..) in &b.dateien {
        let p = dir.join(r);
        schreibbar(&p);
        let _ = std::fs::remove_file(p);
    }
    for r in b.ordner.iter().rev().map(|r| dir.join(r)).chain([dir.to_path_buf()]) {
        schreibbar(&r);
        let _ = std::fs::remove_dir(r);
    }
    !da(dir)
}

/// Auf ein anderes Laufwerk. Liefert den Rest, der sich nicht löschen ließ.
fn hinueber(ctx: &Ctx, von: &Path, nach: &Path, b: &Bestand, stand: &mut dyn FnMut(usize, u64)) -> Result<Option<PathBuf>, String> {
    let neben = |p: &Path, was: &str| p.with_file_name(format!("{}.{}.{was}", name_von(p), std::process::id()));
    let (tmp, alt) = (neben(nach, "unfertig"), neben(von, "alt"));
    let unveraendert = |p: &Path| aufnehmen(p).is_ok_and(|x| x == *b);
    std::fs::create_dir(&tmp).map_err(|e| klartext(&e))?;
    let mut lauf = || -> Result<(), String> {
        for r in &b.ordner {
            std::fs::create_dir(tmp.join(r)).map_err(|e| klartext(&e))?;
        }
        for (i, (r, ..)) in b.dateien.iter().enumerate() {
            kopiere(ctx, &von.join(r), &tmp.join(r), &mut |n| stand(i, n))?;
        }
        if !unveraendert(von) {
            return Err(ANDERS.into());
        }
        umbenennen(&tmp, nach).map_err(|e| klartext(&e))
    };
    lauf().inspect_err(|_| {
        entferne(&tmp, b);
        let _ = std::fs::remove_dir_all(&tmp); // gehört nur uns
    })?;
    // Ab hier liegt alles geprüft am Ziel. Beiseite benennen geht nur, wenn im alten Ordner niemand etwas offen hat.
    if let Err(e) = umbenennen(von, &alt) {
        entferne(nach, b);
        return Err(klartext(&e));
    }
    if !unveraendert(&alt) {
        umbenennen(&alt, von).map_err(|_| format!("{ANDERS} Er heißt jetzt {}.", alt.display()))?;
        entferne(nach, b);
        return Err(ANDERS.into());
    }
    Ok((!entferne(&alt, b)).then_some(alt))
}

/// Ordner umbenennen oder verschieben. Liefert alle Dateien darin (alt, neu), damit Liste und Verlauf mitziehen.
pub fn bewege(melden: &Melder, von: &Path, nach: &Path) -> Result<Value, String> {
    struct Dran;
    impl Drop for Dran {
        fn drop(&mut self) {
            *LAUF.lock().unwrap() = None;
        }
    }
    let ctx = Arc::new(Ctx::default());
    {
        let mut l = LAUF.lock().unwrap();
        if l.is_some() {
            return Err("Es wird gerade schon ein Ordner verschoben.".into());
        }
        *l = Some(ctx.clone());
    }
    let _dran = Dran;
    if let Some(t) = einwand(von, nach) {
        return Err(t);
    }
    let b = aufnehmen(von).map_err(|e| klartext(&e))?;
    let paare: Vec<(String, String)> = b.dateien.iter().map(|(r, ..)| (von.join(r).to_string_lossy().into_owned(), nach.join(r).to_string_lossy().into_owned())).collect();
    for (_, n) in &paare {
        watch::own(Path::new(n)); // ein überwachter Ordner soll sie nicht für neue Aufnahmen halten
    }
    let rest = match umbenennen(von, nach) {
        Ok(()) => None,
        Err(e) if e.raw_os_error() == Some(17) => {
            if let Some(t) = pruefe(von, nach)["fehler"].as_str().filter(|t| !t.is_empty()) {
                return Err(t.into());
            }
            let (gesamt, mut fertig, mut zuletzt) = (b.bytes().max(1), 0u64, None::<Instant>);
            hinueber(&ctx, von, nach, &b, &mut |i, n| {
                fertig += n;
                if zuletzt.is_none_or(|t| t.elapsed() > Duration::from_millis(150)) {
                    zuletzt = Some(Instant::now());
                    melden("liste-ordner", json!({ "nr": i + 1, "gesamt": b.dateien.len(), "anteil": (fertig as f64 / gesamt as f64).min(1.0), "name": name_von(&b.dateien[i].0) }));
                }
            })?
        }
        Err(e) => return Err(klartext(&e)),
    };
    for (_, n) in &paare {
        watch::own_done(Path::new(n));
    }
    Ok(json!({ "ok": paare.iter().map(|(a, b)| json!({ "von": a, "nach": b })).collect::<Vec<_>>(), "rest": rest }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn platz(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("g2p-ordner-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    /// Ein Ordner mit allem, was schiefgehen kann: Unterordner, leerer Ordner, Umlaute, Schreibschutz, leere Datei, fremde Dateien.
    fn fuelle(d: &Path) -> PathBuf {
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
    /// Es läuft höchstens ein Vorgang, die Tests kämen sich sonst in die Quere.
    static NACHEINANDER: Mutex<()> = Mutex::new(());
    fn stumm() -> Melder {
        Arc::new(|_, _| {})
    }
    fn raeume(d: &Path) {
        if let Ok(b) = aufnehmen(d) {
            entferne(d, &b);
        }
        assert!(!d.exists());
    }

    #[test]
    fn legt_an_und_nimmt_nur_leere_weg() {
        let d = platz("neu");
        let n = d.join("Neu ü");
        anlegen(&n).unwrap();
        assert!(n.is_dir() && anlegen(&n).is_err());
        for schlecht in ["a:b", "a.", "a ", "a?", "con", "LPT1.x"] {
            assert!(anlegen(&d.join(schlecht)).is_err(), "{schlecht}");
        }
        assert!(anlegen(&d.join("fehlt").join("x")).is_err() && anlegen(Path::new("relativ")).is_err());
        std::fs::write(n.join("a.txt"), "x").unwrap();
        assert!(wegnehmen(&n).is_err() && n.is_dir());
        std::fs::remove_file(n.join("a.txt")).unwrap();
        assert!(wegnehmen(&n).is_ok() && !n.exists());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn umbenennen_und_zurueck() {
        let _n = NACHEINANDER.lock().unwrap_or_else(|e| e.into_inner());
        let d = platz("um");
        let (q, z) = (fuelle(&d), d.join("Neuer Name"));
        let vorher = aufnehmen(&q).unwrap();
        let r = bewege(&stumm(), &q, &z).unwrap();
        assert!(r["ok"].as_array().unwrap().len() == 4 && r["rest"].is_null() && !q.exists() && aufnehmen(&z).unwrap() == vorher, "{r}");
        bewege(&stumm(), &z, &q).unwrap();
        assert!(!z.exists() && aufnehmen(&q).unwrap() == vorher);
        bewege(&stumm(), &q, &d.join("CLIPS Ü")).unwrap(); // nur Groß und klein
        assert_eq!(std::fs::read_dir(&d).unwrap().next().unwrap().unwrap().file_name(), "CLIPS Ü");
        raeume(&d);
    }

    #[test]
    fn ueberschreibt_nie_und_laesst_wichtiges_in_ruhe() {
        let _n = NACHEINANDER.lock().unwrap_or_else(|e| e.into_inner());
        let d = platz("nie");
        let q = fuelle(&d);
        std::fs::create_dir(d.join("schon da")).unwrap();
        std::fs::write(d.join("datei"), "x").unwrap();
        let nein = |von: &Path, nach: &Path| bewege(&stumm(), von, nach).unwrap_err();
        assert_eq!(nein(&q, &d.join("schon da")), GIBT_ES, "auch nicht über einen leeren Ordner");
        assert_eq!(nein(&q, &d.join("datei")), GIBT_ES);
        assert_eq!(nein(&q, &q.join("leer").join("x")), "Ein Ordner passt nicht in sich selbst.");
        assert_eq!(nein(&q, &d.join("a.")), NAME);
        assert!(nein(&q, &d.join("fehlt").join("x")).contains("Zielordner") && nein(&d.join("fehlt"), &d.join("x")).contains("nicht mehr"));
        for k in ["SystemRoot", "ProgramFiles", "USERPROFILE", "LOCALAPPDATA"] {
            let p = PathBuf::from(std::env::var_os(k).unwrap());
            assert!(einwand(&p, &d.join("weg")).unwrap().contains("Windows"), "{k}");
        }
        assert!(eigene_ordner().len() >= 4 && eigene_ordner().iter().filter(|p| p.is_dir()).all(|p| einwand(p, &d.join("weg")).is_some()));
        assert!(einwand(Path::new(r"C:\"), &d.join("weg")).is_some() && einwand(&PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32"), &d.join("weg")).is_some());
        assert!(q.join("a.mp4").exists());
        raeume(&d);
    }

    /// Der Weg über Laufwerke hinweg, hier auf demselben: Ihm ist egal, wo das Ziel liegt.
    #[test]
    fn kopiert_prueft_und_nimmt_dann_erst_weg() {
        let d = platz("weit");
        let (q, z) = (fuelle(&d), d.join("Ziel"));
        let (vorher, ctx) = (aufnehmen(&q).unwrap(), Ctx::default());
        let entstanden = q.join("a.mp4").metadata().unwrap().created().unwrap();
        let mut summe = 0;
        assert_eq!(hinueber(&ctx, &q, &z, &vorher, &mut |_, n| summe += n).unwrap(), None);
        assert!(!q.exists() && aufnehmen(&z).unwrap() == vorher && z.join("a.mp4").metadata().unwrap().created().unwrap() == entstanden);
        assert!(z.join("schreibschutz.srt").metadata().unwrap().permissions().readonly() && summe.abs_diff(vorher.bytes()) < 8, "{summe}");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1, "nichts Vorläufiges übrig");
        raeume(&d);
    }

    #[test]
    fn abbruch_und_benutztes_veraendern_nichts() {
        let _n = NACHEINANDER.lock().unwrap_or_else(|e| e.into_inner());
        use std::os::windows::fs::OpenOptionsExt;
        let d = platz("ab");
        let (q, z) = (fuelle(&d), d.join("Ziel"));
        let vorher = aufnehmen(&q).unwrap();
        let heil = || aufnehmen(&q).unwrap() == vorher && std::fs::read_dir(&d).unwrap().count() == 1;
        let ctx = Ctx::default();
        assert_eq!(hinueber(&ctx, &q, &z, &vorher, &mut |i, _| if i == 1 { ctx.cancel() }).unwrap_err(), CANCELLED);
        assert!(heil(), "Abbruch");
        // Jemand hat eine Datei offen: lesen geht, beiseite benennen nicht
        let offen = std::fs::File::options().read(true).share_mode(1).open(q.join("a.mp4")).unwrap();
        assert_eq!(hinueber(&Ctx::default(), &q, &z, &vorher, &mut |_, _| {}).unwrap_err(), BENUTZT);
        assert!(heil(), "benutzt");
        assert_eq!(bewege(&stumm(), &q, &z).unwrap_err(), BENUTZT);
        drop(offen);
        // Währenddessen kommt eine Datei dazu
        let neu = q.join("neu.txt");
        assert_eq!(hinueber(&Ctx::default(), &q, &z, &vorher, &mut |_, _| std::fs::write(&neu, "x").unwrap()).unwrap_err(), ANDERS);
        std::fs::remove_file(&neu).unwrap();
        assert!(heil(), "geändert");
        raeume(&d);
    }

    /// Wirklich auf ein anderes Laufwerk, wenn es eins gibt: `G2P_ANDERES=D:\ordner cargo test`
    #[test]
    fn auf_ein_anderes_laufwerk() {
        let _n = NACHEINANDER.lock().unwrap_or_else(|e| e.into_inner());
        let Some(o) = std::env::var_os("G2P_ANDERES").map(PathBuf::from) else { return };
        let d = platz("lw");
        let (q, z) = (fuelle(&d), o.join(format!("g2p-lw-{}", std::process::id())));
        let vorher = aufnehmen(&q).unwrap();
        let p = pruefe(&q, &z);
        assert!(p["fehler"] == "" && p["anderes"] == true && p["dateien"] == 4, "{p}");
        bewege(&stumm(), &q, &z).unwrap();
        assert!(!q.exists() && aufnehmen(&z).unwrap() == vorher);
        bewege(&stumm(), &z, &q).unwrap();
        assert!(!z.exists() && aufnehmen(&q).unwrap() == vorher);
        raeume(&d);
    }
}
