// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Icon next to the clock: progress as a ring, menu with pause, hide the window there.
//! Runs in its own thread with an invisible window, so that the menu also works while the main window is hidden.
use crate::module::EventSink;
use crate::win::wide;
use serde_json::{json, Value};
use std::ffi::{c_void, OsStr};
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::Mutex;

type Handle = *mut c_void;

#[repr(C)]
struct WindowClass {
    style: u32,
    proc_: extern "system" fn(Handle, u32, usize, isize) -> isize,
    extra: [i32; 2],
    inst: Handle,
    icon: Handle,
    cursor: Handle,
    brush: Handle,
    menu: *const u16,
    name: *const u16,
}
#[repr(C)]
struct Msg {
    hwnd: Handle,
    msg: u32,
    w: usize,
    l: isize,
    time: u32,
    pt: [i32; 2],
    private: u32,
}

#[link(name = "user32")]
extern "system" {
    fn RegisterClassW(c: *const WindowClass) -> u16;
    fn CreateWindowExW(ex: u32, class: *const u16, name: *const u16, style: u32, x: i32, y: i32, w: i32, h: i32, parent: Handle, menu: Handle, inst: Handle, param: Handle) -> Handle;
    fn DefWindowProcW(h: Handle, m: u32, w: usize, l: isize) -> isize;
    fn GetMessageW(m: *mut Msg, h: Handle, a: u32, b: u32) -> i32;
    fn DispatchMessageW(m: *const Msg) -> isize;
    fn PostMessageW(h: Handle, m: u32, w: usize, l: isize) -> i32;
    fn RegisterWindowMessageW(name: *const u16) -> u32;
    fn CreatePopupMenu() -> Handle;
    fn DestroyMenu(m: Handle) -> i32;
    fn AppendMenuW(m: Handle, flags: u32, id: usize, text: *const u16) -> i32;
    fn SetMenuDefaultItem(m: Handle, item: u32, by_pos: u32) -> i32;
    fn TrackPopupMenu(m: Handle, flags: u32, x: i32, y: i32, r: i32, h: Handle, rect: Handle) -> i32;
    fn SetForegroundWindow(h: Handle) -> i32;
    fn GetCursorPos(p: *mut [i32; 2]) -> i32;
    fn CreateIcon(inst: Handle, w: i32, h: i32, planes: u8, bits: u8, and: *const u8, xor: *const u8) -> Handle;
    fn DestroyIcon(h: Handle) -> i32;
}
#[link(name = "shell32")]
extern "system" {
    fn Shell_NotifyIconW(msg: u32, data: *mut crate::win::NotifyIcon) -> i32;
}

const MESSAGE: u32 = 0x8000 + 77; // WM_APP + own number
const NEW: u32 = 0x8000 + 78;
const ID: u32 = 0x6733;

struct State {
    text: String,
    /// 0..1, negative = nothing is running
    fraction: f64,
    pause: bool,
    /// (id, label); empty label = separator
    menu: Vec<(String, String)>,
}
static STATE: Mutex<State> = Mutex::new(State { text: String::new(), fraction: -1.0, pause: false, menu: Vec::new() });
static SINK: Mutex<Option<EventSink>> = Mutex::new(None);
static WINDOW: AtomicIsize = AtomicIsize::new(0);
static SHOWN: AtomicBool = AtomicBool::new(false);
static ICON: AtomicIsize = AtomicIsize::new(0);

/// Is the icon next to the clock right now? Only then the window may hide there.
pub fn is_shown() -> bool {
    SHOWN.load(Ordering::SeqCst)
}

/// 32 × 32 pixels (BGRA): ring that fills clockwise, the double arrow of the program in the middle.
fn ring(fraction: f64, pause: bool) -> Vec<u8> {
    const N: usize = 32;
    const FINE: usize = 4;
    let colour = if pause { [0x55, 0xb9, 0xf0] } else { [0x5c, 0xe8, 0xa6] }; // BGR
    let mut out = vec![0u8; N * N * 4];
    for y in 0..N {
        for x in 0..N {
            let (mut sum, mut coverage) = ([0.0f64; 3], 0.0);
            for k in 0..FINE * FINE {
                let (px, py) = (x as f64 + ((k % FINE) as f64 + 0.5) / FINE as f64 - 16.0, y as f64 + ((k / FINE) as f64 + 0.5) / FINE as f64 - 16.0);
                let r = px.hypot(py);
                let c = if (10.5..=15.6).contains(&r) {
                    let w = (px.atan2(-py) / std::f64::consts::TAU).rem_euclid(1.0);
                    if w <= fraction { colour } else { [0x6a, 0x6a, 0x6a] }
                } else if [-3.6, 2.4].iter().any(|v| { let d = px - v - (3.6 - py.abs()); py.abs() <= 5.2 && (-1.2..=2.2).contains(&d) }) {
                    colour
                } else {
                    continue;
                };
                (0..3).for_each(|i| sum[i] += c[i] as f64);
                coverage += 1.0;
            }
            if coverage > 0.0 {
                let at = (y * N + x) * 4;
                (0..3).for_each(|i| out[at + i] = (sum[i] / coverage) as u8);
                out[at + 3] = (coverage * 255.0 / (FINE * FINE) as f64) as u8;
            }
        }
    }
    out
}

/// Create the icon (`new`) or refresh it.
fn draw(new: bool) {
    let h = WINDOW.load(Ordering::SeqCst);
    if h == 0 {
        return;
    }
    let (text, picture) = {
        let s = STATE.lock().unwrap();
        (s.text.clone(), if s.fraction >= 0.0 { Some(ring(s.fraction.min(1.0), s.pause)) } else { None })
    };
    let and = [0u8; 128];
    // SAFETY: the picture data has 32 × 32 × 4 bytes; the structure lives until after the call.
    unsafe {
        let icon = picture.map(|b| CreateIcon(std::ptr::null_mut(), 32, 32, 1, 32, and.as_ptr(), b.as_ptr())).filter(|i| !i.is_null());
        let mut d = crate::win::NotifyIcon::new(h, ID);
        d.flags = 1 | 2 | 4;
        d.message = MESSAGE;
        d.icon = icon.unwrap_or_else(crate::win::own_icon);
        crate::win::put(&mut d.tip, if text.is_empty() { "GPU2Pass" } else { &text });
        let ok = Shell_NotifyIconW(if new { 0 } else { 1 }, &mut d) != 0;
        if new {
            SHOWN.store(ok, Ordering::SeqCst);
        }
        let old = ICON.swap(icon.map_or(0, |i| i as isize), Ordering::SeqCst);
        if old != 0 {
            DestroyIcon(old as Handle);
        }
    }
}

fn report(what: &str) {
    if what == "zeigen" {
        crate::bring_to_front();
    }
    if what == "beenden" {
        crate::quit();
        return;
    }
    let m = SINK.lock().unwrap().clone();
    if let Some(m) = m {
        m("symbol", json!(what));
    }
}

fn show_menu(h: Handle) {
    let l = STATE.lock().unwrap().menu.clone();
    // SAFETY: texts end with a zero and live until after AppendMenuW, which copies them.
    let k = unsafe {
        let m = CreatePopupMenu();
        for (i, (_, t)) in l.iter().enumerate() {
            AppendMenuW(m, if t.is_empty() { 0x800 } else { 0 }, i + 1, wide(OsStr::new(&t.replace('&', "&&"))).as_ptr());
        }
        SetMenuDefaultItem(m, 0, 1);
        let mut p = [0; 2];
        GetCursorPos(&mut p);
        SetForegroundWindow(h); // otherwise the menu stays open when clicking next to it
        let k = TrackPopupMenu(m, 0x0100 | 0x0080 | 0x0002, p[0], p[1], 0, h, std::ptr::null_mut());
        PostMessageW(h, 0, 0, 0);
        DestroyMenu(m);
        k
    };
    if let Some((id, _)) = (k as usize).checked_sub(1).and_then(|i| l.get(i)) {
        report(id);
    }
}

extern "system" fn window_proc(h: Handle, m: u32, w: usize, l: isize) -> isize {
    static TASKBAR_CREATED: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    // When Explorer restarts, all icons are gone and have to be registered again
    let new = *TASKBAR_CREATED.get_or_init(|| unsafe { RegisterWindowMessageW(wide(OsStr::new("TaskbarCreated")).as_ptr()) });
    match m {
        MESSAGE => match l as u32 & 0xffff {
            0x0202 => report("zeigen"),   // left button released
            0x0205 => show_menu(h),          // right button released
            _ => {}
        },
        NEW => draw(true),
        x if x == new && is_shown() => draw(true),
        // SAFETY: passed on unchanged.
        _ => return unsafe { DefWindowProcW(h, m, w, l) },
    }
    0
}

fn start() {
    static RUNNING: std::sync::Once = std::sync::Once::new();
    RUNNING.call_once(|| {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let name = wide(OsStr::new("GPU2Pass Symbol"));
            // SAFETY: class and name live as long as the thread runs; the message loop ends with the program.
            unsafe {
                let k = WindowClass { style: 0, proc_: window_proc, extra: [0; 2], inst: std::ptr::null_mut(), icon: std::ptr::null_mut(), cursor: std::ptr::null_mut(), brush: std::ptr::null_mut(), menu: std::ptr::null(), name: name.as_ptr() };
                RegisterClassW(&k);
                let n = std::ptr::null_mut();
                let h = CreateWindowExW(0, name.as_ptr(), name.as_ptr(), 0, 0, 0, 0, 0, n, n, n, n);
                WINDOW.store(h as isize, Ordering::SeqCst);
                let _ = tx.send(());
                let mut m: Msg = std::mem::zeroed();
                while !h.is_null() && GetMessageW(&mut m, std::ptr::null_mut(), 0, 0) > 0 {
                    DispatchMessageW(&m);
                }
            }
        });
        let _ = rx.recv_timeout(std::time::Duration::from_secs(3));
    });
}

/// { an: on, text, anteil: progress, pause, menue: [[id, text], …] }
pub fn set(a: &Value, event_sink: &EventSink) -> Result<Value, String> {
    if a["an"] != true {
        remove();
        return Ok(json!(false));
    }
    *SINK.lock().unwrap() = Some(event_sink.clone());
    {
        let mut s = STATE.lock().unwrap();
        s.text = a["text"].as_str().unwrap_or_default().into();
        s.fraction = a["anteil"].as_f64().filter(|v| v.is_finite()).unwrap_or(-1.0);
        s.pause = a["pause"] == true;
        if let Some(l) = a["menue"].as_array() {
            s.menu = l.iter().map(|e| (e[0].as_str().unwrap_or_default().to_string(), e[1].as_str().unwrap_or_default().to_string())).collect();
        }
    }
    start();
    if is_shown() {
        draw(false);
    } else {
        draw(true);
    }
    if is_shown() { Ok(json!(true)) } else { Err("Windows hat das Symbol neben der Uhr nicht angenommen.".into()) }
}

pub fn remove() {
    let h = WINDOW.load(Ordering::SeqCst);
    if h != 0 && SHOWN.swap(false, Ordering::SeqCst) {
        let mut d = crate::win::NotifyIcon::new(h, ID);
        // SAFETY: window and number are enough for removing it.
        unsafe { Shell_NotifyIconW(2, &mut d) };
    }
}

/// Notification through the existing icon; false = there is none right now.
pub fn balloon(title: &str, text: &str) -> bool {
    if !is_shown() {
        return false;
    }
    let mut d = crate::win::NotifyIcon::new(WINDOW.load(Ordering::SeqCst), ID);
    d.flags = 0x10;
    d.info_flags = 0x04 | 0x20;
    d.balloon_icon = crate::win::own_icon();
    crate::win::put(&mut d.title, title);
    crate::win::put(&mut d.info, if text.is_empty() { " " } else { text });
    // SAFETY: structure as NOTIFYICONDATAW, lives until after the call.
    unsafe { Shell_NotifyIconW(1, &mut d) != 0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_fills_clockwise() {
        let pixel = |b: &[u8], x: usize, y: usize| b[(y * 32 + x) * 4 + 1]; // green
        let half = ring(0.5, false);
        assert_eq!(half.len(), 4096);
        assert!(pixel(&half, 29, 16) > 200 && pixel(&half, 2, 16) < 120, "rechts voll, links leer");
        assert_eq!((pixel(&half, 0, 0), half[3]), (0, 0), "Ecken durchsichtig");
        let full = ring(1.0, true);
        assert!(pixel(&full, 2, 16) > 150);
        assert_eq!((std::mem::size_of::<WindowClass>(), std::mem::size_of::<Msg>()), (72, 48));
    }
}
