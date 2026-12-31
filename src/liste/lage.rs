// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Womit der PC gerade beschaeftigt ist: Spiel oder Vollbild, Akku, laufende Programme. Dazu die Akzentfarbe von Windows.
use crate::win::wide;
use serde_json::{json, Value};
use std::ffi::{c_void, OsStr};

type Handle = *mut c_void;

#[repr(C)]
#[derive(Default, Clone, Copy, PartialEq, Debug)]
struct Rect {
    l: i32,
    t: i32,
    r: i32,
    b: i32,
}
#[repr(C)]
struct MonitorInfo {
    size: u32,
    ganz: Rect,
    frei: Rect,
    flags: u32,
}
#[repr(C)]
#[derive(Default)]
struct Strom {
    netz: u8,
    akku: u8,
    prozent: u8,
    sparen: u8,
    sekunden: [u32; 2],
}
/// PROCESSENTRY32W (64 Bit)
#[repr(C)]
struct Prozess {
    size: u32,
    usage: u32,
    pid: u32,
    heap: usize,
    module: u32,
    threads: u32,
    parent: u32,
    prio: i32,
    flags: u32,
    name: [u16; 260],
}

#[link(name = "user32")]
extern "system" {
    fn GetForegroundWindow() -> Handle;
    fn GetWindowRect(h: Handle, r: *mut Rect) -> i32;
    fn GetWindowLongW(h: Handle, index: i32) -> i32;
    fn GetClassNameW(h: Handle, name: *mut u16, max: i32) -> i32;
    fn GetWindowThreadProcessId(h: Handle, pid: *mut u32) -> u32;
    fn MonitorFromWindow(h: Handle, flags: u32) -> Handle;
    fn GetMonitorInfoW(m: Handle, info: *mut MonitorInfo) -> i32;
}
#[link(name = "shell32")]
extern "system" {
    fn SHQueryUserNotificationState(state: *mut i32) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn GetSystemPowerStatus(s: *mut Strom) -> i32;
    fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> Handle;
    fn Process32FirstW(h: Handle, p: *mut Prozess) -> i32;
    fn Process32NextW(h: Handle, p: *mut Prozess) -> i32;
    fn CloseHandle(h: Handle) -> i32;
}
#[link(name = "advapi32")]
extern "system" {
    fn RegGetValueW(key: isize, sub: *const u16, name: *const u16, flags: u32, kind: *mut u32, data: *mut c_void, len: *mut u32) -> i32;
}

fn text(b: &[u16]) -> String {
    String::from_utf16_lossy(&b[..b.iter().position(|c| *c == 0).unwrap_or(b.len())])
}

/// Alle laufenden Programme: (Nummer, Name wie „spiel.exe“).
fn prozesse() -> Vec<(u32, String)> {
    let mut out = Vec::new();
    // SAFETY: Die Struktur entspricht PROCESSENTRY32W, `size` ist gesetzt, der Griff wird geschlossen.
    unsafe {
        let h = CreateToolhelp32Snapshot(2, 0);
        if h.is_null() || h as isize == -1 {
            return out;
        }
        let mut p: Prozess = std::mem::zeroed();
        p.size = std::mem::size_of::<Prozess>() as u32;
        let mut ok = Process32FirstW(h, &mut p) != 0;
        while ok {
            out.push((p.pid, text(&p.name)));
            ok = Process32NextW(h, &mut p) != 0;
        }
        CloseHandle(h);
    }
    out
}

pub fn lebt(pid: u32) -> Option<String> {
    prozesse().into_iter().find(|p| p.0 == pid).map(|p| p.1)
}

/// Deckt ein Fenster ohne Titelleiste den ganzen Bildschirm ab? Schreibtisch, Startmenue und wir selbst zaehlen nicht.
fn ist_vollbild(fenster: Rect, schirm: Rect, titelleiste: bool, klasse: &str) -> bool {
    const SCHALE: [&str; 6] = ["Progman", "WorkerW", "Windows.UI.Core.CoreWindow", "XamlExplorerHostIslandWindow", "Shell_TrayWnd", "MultitaskingViewFrame"];
    !titelleiste && !SCHALE.contains(&klasse) && schirm != Rect::default() && fenster.l <= schirm.l && fenster.t <= schirm.t && fenster.r >= schirm.r && fenster.b >= schirm.b
}

/// Prozessnummer des Programms, das gerade den ganzen Bildschirm benutzt.
pub fn vollbild() -> Option<u32> {
    // SAFETY: Alle Strukturen leben bis nach den Aufrufen; ein inzwischen geschlossenes Fenster fuehrt nur zu 0.
    unsafe {
        let h = GetForegroundWindow();
        let mut pid = 0;
        if h.is_null() || GetWindowThreadProcessId(h, &mut pid) == 0 || pid == std::process::id() {
            return None;
        }
        let mut state = 0;
        // 3 = Spiel im echten Vollbild, 4 = Praesentation
        if SHQueryUserNotificationState(&mut state) >= 0 && matches!(state, 3 | 4) {
            return Some(pid);
        }
        let (mut r, mut m, mut k) = (Rect::default(), MonitorInfo { size: 40, ganz: Rect::default(), frei: Rect::default(), flags: 0 }, [0u16; 80]);
        if GetWindowRect(h, &mut r) == 0 || GetMonitorInfoW(MonitorFromWindow(h, 2), &mut m) == 0 {
            return None;
        }
        GetClassNameW(h, k.as_mut_ptr(), k.len() as i32);
        const CAPTION: i32 = 0x00c0_0000;
        ist_vollbild(r, m.ganz, GetWindowLongW(h, -16) & CAPTION == CAPTION, &text(&k)).then_some(pid)
    }
}

/// „Fortnite, cs2.exe“ → welche davon laufen gerade? Verglichen wird der Name ohne Endung, Gross/klein egal.
fn gesucht(wunsch: &[String], laufend: &[(u32, String)]) -> Vec<String> {
    let kern = |s: &str| s.trim().to_lowercase().trim_end_matches(".exe").to_string();
    let da: Vec<(String, &String)> = laufend.iter().map(|(_, n)| (kern(n), n)).collect();
    wunsch.iter().map(|w| kern(w)).filter(|w| !w.is_empty()).filter_map(|w| da.iter().find(|(k, _)| *k == w).map(|(_, n)| (*n).clone())).collect()
}

/// { vollbild: Programmname oder "", akku: laeuft auf Akku, programme: [gefundene] }
pub fn jetzt(wunsch: &[String]) -> Value {
    let pid = vollbild();
    let laufend = if pid.is_some() || !wunsch.is_empty() { prozesse() } else { Vec::new() };
    let voll = pid.map(|p| laufend.iter().find(|x| x.0 == p).map_or("?".to_string(), |x| x.1.clone())).unwrap_or_default();
    let mut s = Strom::default();
    // SAFETY: Struktur aus Zahlen, lebt bis nach dem Aufruf.
    let akku = unsafe { GetSystemPowerStatus(&mut s) } != 0 && s.netz == 0;
    json!({ "vollbild": voll, "akku": akku, "programme": gesucht(wunsch, &laufend) })
}

/// Akzentfarbe von Windows als „#rrggbb“; in der Registrierung steht sie als ABGR.
pub fn akzent() -> Option<String> {
    let (mut v, mut len) = (0u32, 4u32);
    let (sub, name) = (wide(OsStr::new(r"Software\Microsoft\Windows\DWM")), wide(OsStr::new("AccentColor")));
    const HKCU: isize = 0x8000_0001_u32 as i32 as isize;
    // SAFETY: Texte enden mit einer Null, `v` ist genau `len` Byte gross. Es wird nur gelesen.
    let ok = unsafe { RegGetValueW(HKCU, sub.as_ptr(), name.as_ptr(), 0x10, std::ptr::null_mut(), (&mut v as *mut u32).cast(), &mut len) } == 0;
    ok.then(|| farbe(v))
}

fn farbe(abgr: u32) -> String {
    format!("#{:02x}{:02x}{:02x}", abgr & 255, abgr >> 8 & 255, abgr >> 16 & 255)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vollbild_nur_ohne_titelleiste_und_nicht_der_schreibtisch() {
        let s = Rect { l: 0, t: 0, r: 2560, b: 1440 };
        assert!(ist_vollbild(s, s, false, "UnrealWindow"));
        assert!(!ist_vollbild(Rect { l: -8, t: -8, r: 2568, b: 1448 }, s, true, "Chrome_WidgetWin_1"), "maximiert bei versteckter Taskleiste");
        assert!(!ist_vollbild(s, s, false, "WorkerW") && !ist_vollbild(s, s, false, "Progman"));
        assert!(!ist_vollbild(Rect { b: 1400, ..s }, s, false, "x") && !ist_vollbild(s, Rect::default(), false, "x"));
        assert_eq!((std::mem::size_of::<Prozess>(), std::mem::size_of::<MonitorInfo>(), std::mem::size_of::<Strom>()), (568, 40, 12));
    }

    #[test]
    fn programme_finden() {
        let l = prozesse();
        assert!(l.iter().any(|p| p.0 == std::process::id()), "der eigene Prozess fehlt");
        assert!(lebt(std::process::id()).is_some());
        let l = [(1, "Spiel.exe".to_string()), (2, "cs2.exe".to_string())];
        assert_eq!(gesucht(&["spiel".into(), " CS2.exe ".into(), "".into(), "anderes".into()], &l), ["Spiel.exe", "cs2.exe"]);
        let v = jetzt(&[]);
        assert!(v["vollbild"].is_string() && v["akku"].is_boolean() && v["programme"].is_array());
        assert_eq!(farbe(0xffd47800), "#0078d4");
        assert!(akzent().is_none_or(|f| f.len() == 7));
    }
}
