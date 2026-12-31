// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! ffprobe und ffmpeg für sehr viele Dateien (Angaben, Vorschaubilder): Die Aufrufe dürfen wirklich gleichzeitig starten.
//! `std::process` startet Programme nacheinander, weil jedes die Pipes erbt, und Windows braucht für jeden Start einige Millisekunden.
//! Bei Tausenden Dateien ist genau das die Bremse, egal wie viele Fäden warten. Hier schreibt ffprobe seine Antwort in eine Datei
//! (`-o`), erbt nichts und braucht deshalb keine Sperre. `None` oder `false` heißt immer: den gewöhnlichen Weg nehmen (`ff::run`), der auch die
//! Fehlermeldung liefert.

use crate::ff::Ctx;
use std::ffi::{c_void, OsStr};
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

const DETACHED_PROCESS: u32 = 0x8;

#[repr(C)]
struct StartupInfo {
    cb: u32,
    text: [*mut u16; 3],
    zahlen: [u32; 8],
    show: u16,
    reserve: u16,
    reserve2: *mut u8,
    std: [*mut c_void; 3],
}

#[repr(C)]
struct ProcessInfo {
    prozess: *mut c_void,
    faden: *mut c_void,
    pid: u32,
    tid: u32,
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateProcessW(app: *const u16, zeile: *mut u16, pa: *const c_void, ta: *const c_void, erben: i32, art: u32, umgebung: *const c_void, ordner: *const u16, si: *const StartupInfo, pi: *mut ProcessInfo) -> i32;
    fn WaitForSingleObject(h: *mut c_void, ms: u32) -> u32;
    fn GetExitCodeProcess(h: *mut c_void, code: *mut u32) -> i32;
    fn CloseHandle(h: *mut c_void) -> i32;
}

/// Älteres ffprobe kennt `-o` nicht. Dann nicht bei jeder Datei zweimal starten.
static GEHT: AtomicBool = AtomicBool::new(true);

/// Der gewöhnliche Weg hat geklappt, dieser hier nicht: künftig gleich den gewöhnlichen nehmen.
pub fn geht_nicht() {
    GEHT.store(false, Ordering::Relaxed);
}

/// Startet `ffprobe args… -o <Zwischendatei> datei`, wartet und gibt die Ausgabe zurück.
pub fn ffprobe(ctx: Option<&Ctx>, ffprobe: &str, args: &[&str], datei: &Path, prio: u32) -> Option<String> {
    static NR: AtomicUsize = AtomicUsize::new(0);
    if !GEHT.load(Ordering::Relaxed) {
        return None;
    }
    let ziel = std::env::temp_dir().join(format!("g2p-probe-{}-{}.json", std::process::id(), NR.fetch_add(1, Ordering::Relaxed)));
    let mut alle: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
    alle.extend([OsStr::new("-o"), ziel.as_os_str(), datei.as_os_str()]);
    let r = starte(ctx, ffprobe, &alle, prio).then(|| std::fs::read(&ziel).ok()).flatten();
    let _ = std::fs::remove_file(&ziel);
    Some(String::from_utf8_lossy(&r?).into_owned()).filter(|t| !t.trim().is_empty())
}

/// Startet ein Programm ohne Konsole und ohne Ein- und Ausgabe, wartet und sagt, ob es ohne Fehler zu Ende ging.
pub fn starte(ctx: Option<&Ctx>, programm: &str, args: &[&OsStr], prio: u32) -> bool {
    if let Some(c) = ctx {
        c.wait_while_paused();
        if c.cancelled() {
            return false;
        }
    }
    // Anführungszeichen gibt es in Windows-Pfaden nicht, und keiner dieser Texte endet auf einen Rückstrich
    let mut zeile: Vec<u16> = Vec::new();
    let mut dazu = |t: &OsStr| {
        zeile.push(b'"' as u16);
        zeile.extend(t.encode_wide());
        zeile.extend([b'"' as u16, b' ' as u16]);
    };
    dazu(programm.as_ref());
    args.iter().for_each(|a| dazu(a));
    if zeile.iter().any(|&c| c == 0) || zeile.iter().filter(|&&c| c == b'"' as u16).count() != 2 * (args.len() + 1) {
        return false;
    }
    zeile.push(0);
    let si = StartupInfo { cb: std::mem::size_of::<StartupInfo>() as u32, text: [std::ptr::null_mut(); 3], zahlen: [0; 8], show: 0, reserve: 0, reserve2: std::ptr::null_mut(), std: [std::ptr::null_mut(); 3] };
    let mut pi = ProcessInfo { prozess: std::ptr::null_mut(), faden: std::ptr::null_mut(), pid: 0, tid: 0 };
    let mut code = 1;
    // SAFETY: Alle Zeiger leben bis nach dem Aufruf, `zeile` ist beschreibbar und endet mit 0; beide Handles gehören uns und werden genau einmal geschlossen
    unsafe {
        if CreateProcessW(std::ptr::null(), zeile.as_mut_ptr(), std::ptr::null(), std::ptr::null(), 0, DETACHED_PROCESS | prio, std::ptr::null(), std::ptr::null(), &si, &mut pi) == 0 {
            return false;
        }
        CloseHandle(pi.faden);
        if let Some(c) = ctx {
            c.track(pi.pid); // Abbruch und Pause wirken wie bei jedem anderen Programm
        }
        WaitForSingleObject(pi.prozess, u32::MAX);
        if let Some(c) = ctx {
            c.untrack(pi.pid);
        }
        GetExitCodeProcess(pi.prozess, &mut code);
        CloseHandle(pi.prozess);
    }
    code == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dieselbe_antwort_wie_auf_dem_gewoehnlichen_weg() {
        assert_eq!(std::mem::size_of::<StartupInfo>(), 104, "STARTUPINFOW");
        let Some((tools, d, src)) = crate::jobs::tests::clip("kurz") else { return };
        let p = d.join("Spiel & Spaß 100% (ü).mkv");
        std::fs::rename(src, &p).unwrap();
        let args = ["-v", "error", "-show_entries", "format=duration:stream=codec_name,width", "-of", "json"];
        let mut c = crate::ff::cmd(&tools.ffprobe);
        c.args(args).arg(&p);
        let (a, b) = (ffprobe(None, &tools.ffprobe, &args, &p, 0).unwrap(), crate::ff::run(None, c).unwrap().stdout);
        let j = |t: &str| serde_json::from_str::<serde_json::Value>(t).unwrap();
        assert!(j(&a) == j(&b) && j(&a)["streams"][0]["width"] == 320, "{a}");
        assert!(ffprobe(None, &tools.ffprobe, &args, &d.join("gibt es nicht.mp4"), 0).is_none());
        assert!(ffprobe(None, "gibt es nicht.exe", &args, &p, 0).is_none());
        let ab = Ctx::default();
        ab.cancel();
        assert!(ffprobe(Some(&ab), &tools.ffprobe, &args, &p, 0).is_none());
        std::fs::remove_dir_all(d).unwrap();
    }
}
