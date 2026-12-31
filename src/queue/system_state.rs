// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! What the PC is busy with right now: game or full screen, battery, running programs. Plus the accent colour of Windows.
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
    whole: Rect,
    work: Rect,
    flags: u32,
}
#[repr(C)]
#[derive(Default)]
struct PowerStatus {
    mains: u8,
    battery: u8,
    percent: u8,
    saver: u8,
    seconds: [u32; 2],
}
/// PROCESSENTRY32W (64 bit)
#[repr(C)]
struct Process {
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
    fn GetSystemPowerStatus(s: *mut PowerStatus) -> i32;
    fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> Handle;
    fn Process32FirstW(h: Handle, p: *mut Process) -> i32;
    fn Process32NextW(h: Handle, p: *mut Process) -> i32;
    fn CloseHandle(h: Handle) -> i32;
}
#[link(name = "advapi32")]
extern "system" {
    fn RegGetValueW(key: isize, sub: *const u16, name: *const u16, flags: u32, kind: *mut u32, data: *mut c_void, len: *mut u32) -> i32;
}

fn text(b: &[u16]) -> String {
    String::from_utf16_lossy(&b[..b.iter().position(|c| *c == 0).unwrap_or(b.len())])
}

/// All running programs: (number, name like "game.exe").
fn processes() -> Vec<(u32, String)> {
    let mut out = Vec::new();
    // SAFETY: the structure matches PROCESSENTRY32W, `size` is set, the handle gets closed.
    unsafe {
        let h = CreateToolhelp32Snapshot(2, 0);
        if h.is_null() || h as isize == -1 {
            return out;
        }
        let mut p: Process = std::mem::zeroed();
        p.size = std::mem::size_of::<Process>() as u32;
        let mut ok = Process32FirstW(h, &mut p) != 0;
        while ok {
            out.push((p.pid, text(&p.name)));
            ok = Process32NextW(h, &mut p) != 0;
        }
        CloseHandle(h);
    }
    out
}

pub fn is_alive(pid: u32) -> Option<String> {
    processes().into_iter().find(|p| p.0 == pid).map(|p| p.1)
}

/// Does a window without a title bar cover the whole screen? The desktop, the start menu and we ourselves don't count.
fn is_fullscreen(window: Rect, screen: Rect, title_bar: bool, class: &str) -> bool {
    const SHELL: [&str; 6] = ["Progman", "WorkerW", "Windows.UI.Core.CoreWindow", "XamlExplorerHostIslandWindow", "Shell_TrayWnd", "MultitaskingViewFrame"];
    !title_bar && !SHELL.contains(&class) && screen != Rect::default() && window.l <= screen.l && window.t <= screen.t && window.r >= screen.r && window.b >= screen.b
}

/// Process id of the program that is using the whole screen right now.
pub fn fullscreen() -> Option<u32> {
    // SAFETY: all structures live until after the calls; a window that was closed in the meantime only leads to 0.
    unsafe {
        let h = GetForegroundWindow();
        let mut pid = 0;
        if h.is_null() || GetWindowThreadProcessId(h, &mut pid) == 0 || pid == std::process::id() {
            return None;
        }
        let mut state = 0;
        // 3 = game in real full screen, 4 = presentation
        if SHQueryUserNotificationState(&mut state) >= 0 && matches!(state, 3 | 4) {
            return Some(pid);
        }
        let (mut r, mut m, mut k) = (Rect::default(), MonitorInfo { size: 40, whole: Rect::default(), work: Rect::default(), flags: 0 }, [0u16; 80]);
        if GetWindowRect(h, &mut r) == 0 || GetMonitorInfoW(MonitorFromWindow(h, 2), &mut m) == 0 {
            return None;
        }
        GetClassNameW(h, k.as_mut_ptr(), k.len() as i32);
        const CAPTION: i32 = 0x00c0_0000;
        is_fullscreen(r, m.whole, GetWindowLongW(h, -16) & CAPTION == CAPTION, &text(&k)).then_some(pid)
    }
}

/// "Fortnite, cs2.exe" → which of them are running right now? Compares the name without extension, ignoring case.
fn wanted_running(wanted: &[String], running: &[(u32, String)]) -> Vec<String> {
    let core = |s: &str| s.trim().to_lowercase().trim_end_matches(".exe").to_string();
    let there: Vec<(String, &String)> = running.iter().map(|(_, n)| (core(n), n)).collect();
    wanted.iter().map(|w| core(w)).filter(|w| !w.is_empty()).filter_map(|w| there.iter().find(|(k, _)| *k == w).map(|(_, n)| (*n).clone())).collect()
}

/// { vollbild: name of the full-screen program or "", akku: runs on battery, programme: [the ones found] }
pub fn state_now(wanted: &[String]) -> Value {
    let pid = fullscreen();
    let running = if pid.is_some() || !wanted.is_empty() { processes() } else { Vec::new() };
    let full = pid.map(|p| running.iter().find(|x| x.0 == p).map_or("?".to_string(), |x| x.1.clone())).unwrap_or_default();
    let mut s = PowerStatus::default();
    // SAFETY: structure made of numbers, lives until after the call.
    let battery = unsafe { GetSystemPowerStatus(&mut s) } != 0 && s.mains == 0;
    json!({ "vollbild": full, "akku": battery, "programme": wanted_running(wanted, &running) })
}

/// Accent colour of Windows as "#rrggbb"; the registry has it as ABGR.
pub fn accent() -> Option<String> {
    let (mut v, mut len) = (0u32, 4u32);
    let (sub, name) = (wide(OsStr::new(r"Software\Microsoft\Windows\DWM")), wide(OsStr::new("AccentColor")));
    const HKCU: isize = 0x8000_0001_u32 as i32 as isize;
    // SAFETY: texts end with a zero, `v` has exactly `len` bytes. It is only read.
    let ok = unsafe { RegGetValueW(HKCU, sub.as_ptr(), name.as_ptr(), 0x10, std::ptr::null_mut(), (&mut v as *mut u32).cast(), &mut len) } == 0;
    ok.then(|| colour(v))
}

fn colour(abgr: u32) -> String {
    format!("#{:02x}{:02x}{:02x}", abgr & 255, abgr >> 8 & 255, abgr >> 16 & 255)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fullscreen_only_without_title_bar_and_not_the_desktop() {
        let s = Rect { l: 0, t: 0, r: 2560, b: 1440 };
        assert!(is_fullscreen(s, s, false, "UnrealWindow"));
        assert!(!is_fullscreen(Rect { l: -8, t: -8, r: 2568, b: 1448 }, s, true, "Chrome_WidgetWin_1"), "maximiert bei versteckter Taskleiste");
        assert!(!is_fullscreen(s, s, false, "WorkerW") && !is_fullscreen(s, s, false, "Progman"));
        assert!(!is_fullscreen(Rect { b: 1400, ..s }, s, false, "x") && !is_fullscreen(s, Rect::default(), false, "x"));
        assert_eq!((std::mem::size_of::<Process>(), std::mem::size_of::<MonitorInfo>(), std::mem::size_of::<PowerStatus>()), (568, 40, 12));
    }

    #[test]
    fn programs_are_found() {
        let l = processes();
        assert!(l.iter().any(|p| p.0 == std::process::id()), "der eigene Prozess fehlt");
        assert!(is_alive(std::process::id()).is_some());
        let l = [(1, "Spiel.exe".to_string()), (2, "cs2.exe".to_string())];
        assert_eq!(wanted_running(&["spiel".into(), " CS2.exe ".into(), "".into(), "anderes".into()], &l), ["Spiel.exe", "cs2.exe"]);
        let v = state_now(&[]);
        assert!(v["vollbild"].is_string() && v["akku"].is_boolean() && v["programme"].is_array());
        assert_eq!(colour(0xffd47800), "#0078d4");
        assert!(accent().is_none_or(|f| f.len() == 7));
    }
}
