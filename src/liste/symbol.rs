// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Symbol im Infobereich neben der Uhr: Fortschritt als Ring, Menue mit Pause, Fenster dorthin verstecken.
//! Laeuft in einem eigenen Thread mit einem unsichtbaren Fenster, damit das Menue auch geht, wenn das Hauptfenster versteckt ist.
use crate::module::Melder;
use crate::win::wide;
use serde_json::{json, Value};
use std::ffi::{c_void, OsStr};
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::Mutex;

type Handle = *mut c_void;

#[repr(C)]
struct Klasse {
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
    fn RegisterClassW(c: *const Klasse) -> u16;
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

const NACHRICHT: u32 = 0x8000 + 77; // WM_APP + eigene Nummer
const NEU: u32 = 0x8000 + 78;
const ID: u32 = 0x6733;

struct Stand {
    text: String,
    /// 0..1, negativ = nichts laeuft
    anteil: f64,
    pause: bool,
    /// (Kennung, Beschriftung); leere Beschriftung = Trennlinie
    menue: Vec<(String, String)>,
}
static STAND: Mutex<Stand> = Mutex::new(Stand { text: String::new(), anteil: -1.0, pause: false, menue: Vec::new() });
static MELDER: Mutex<Option<Melder>> = Mutex::new(None);
static FENSTER: AtomicIsize = AtomicIsize::new(0);
static DA: AtomicBool = AtomicBool::new(false);
static BILD: AtomicIsize = AtomicIsize::new(0);

/// Steht das Symbol gerade neben der Uhr? Nur dann darf sich das Fenster dorthin verstecken.
pub fn da() -> bool {
    DA.load(Ordering::SeqCst)
}

/// 32 × 32 Bildpunkte (BGRA): Ring, der sich im Uhrzeigersinn fuellt, in der Mitte der doppelte Pfeil des Programms.
fn ring(anteil: f64, pause: bool) -> Vec<u8> {
    const N: usize = 32;
    const FEIN: usize = 4;
    let farbe = if pause { [0x55, 0xb9, 0xf0] } else { [0x5c, 0xe8, 0xa6] }; // BGR
    let mut out = vec![0u8; N * N * 4];
    for y in 0..N {
        for x in 0..N {
            let (mut summe, mut deck) = ([0.0f64; 3], 0.0);
            for k in 0..FEIN * FEIN {
                let (px, py) = (x as f64 + ((k % FEIN) as f64 + 0.5) / FEIN as f64 - 16.0, y as f64 + ((k / FEIN) as f64 + 0.5) / FEIN as f64 - 16.0);
                let r = px.hypot(py);
                let c = if (10.5..=15.6).contains(&r) {
                    let w = (px.atan2(-py) / std::f64::consts::TAU).rem_euclid(1.0);
                    if w <= anteil { farbe } else { [0x6a, 0x6a, 0x6a] }
                } else if [-3.6, 2.4].iter().any(|v| { let d = px - v - (3.6 - py.abs()); py.abs() <= 5.2 && (-1.2..=2.2).contains(&d) }) {
                    farbe
                } else {
                    continue;
                };
                (0..3).for_each(|i| summe[i] += c[i] as f64);
                deck += 1.0;
            }
            if deck > 0.0 {
                let at = (y * N + x) * 4;
                (0..3).for_each(|i| out[at + i] = (summe[i] / deck) as u8);
                out[at + 3] = (deck * 255.0 / (FEIN * FEIN) as f64) as u8;
            }
        }
    }
    out
}

/// Symbol anlegen (`neu`) oder auffrischen.
fn male(neu: bool) {
    let h = FENSTER.load(Ordering::SeqCst);
    if h == 0 {
        return;
    }
    let (text, bild) = {
        let s = STAND.lock().unwrap();
        (s.text.clone(), if s.anteil >= 0.0 { Some(ring(s.anteil.min(1.0), s.pause)) } else { None })
    };
    let and = [0u8; 128];
    // SAFETY: Die Bilddaten sind 32 × 32 × 4 Byte gross; die Struktur lebt bis nach dem Aufruf.
    unsafe {
        let icon = bild.map(|b| CreateIcon(std::ptr::null_mut(), 32, 32, 1, 32, and.as_ptr(), b.as_ptr())).filter(|i| !i.is_null());
        let mut d = crate::win::NotifyIcon::neu(h, ID);
        d.flags = 1 | 2 | 4;
        d.message = NACHRICHT;
        d.icon = icon.unwrap_or_else(crate::win::eigenes_symbol);
        crate::win::put(&mut d.tip, if text.is_empty() { "GPU2Pass" } else { &text });
        let ok = Shell_NotifyIconW(if neu { 0 } else { 1 }, &mut d) != 0;
        if neu {
            DA.store(ok, Ordering::SeqCst);
        }
        let alt = BILD.swap(icon.map_or(0, |i| i as isize), Ordering::SeqCst);
        if alt != 0 {
            DestroyIcon(alt as Handle);
        }
    }
}

fn melde(was: &str) {
    if was == "zeigen" {
        crate::vorholen();
    }
    if was == "beenden" {
        crate::beenden();
        return;
    }
    let m = MELDER.lock().unwrap().clone();
    if let Some(m) = m {
        m("symbol", json!(was));
    }
}

fn menue(h: Handle) {
    let l = STAND.lock().unwrap().menue.clone();
    // SAFETY: Texte enden mit einer Null und leben bis nach AppendMenuW, das sie kopiert.
    let k = unsafe {
        let m = CreatePopupMenu();
        for (i, (_, t)) in l.iter().enumerate() {
            AppendMenuW(m, if t.is_empty() { 0x800 } else { 0 }, i + 1, wide(OsStr::new(&t.replace('&', "&&"))).as_ptr());
        }
        SetMenuDefaultItem(m, 0, 1);
        let mut p = [0; 2];
        GetCursorPos(&mut p);
        SetForegroundWindow(h); // sonst bleibt das Menue offen, wenn man daneben klickt
        let k = TrackPopupMenu(m, 0x0100 | 0x0080 | 0x0002, p[0], p[1], 0, h, std::ptr::null_mut());
        PostMessageW(h, 0, 0, 0);
        DestroyMenu(m);
        k
    };
    if let Some((id, _)) = (k as usize).checked_sub(1).and_then(|i| l.get(i)) {
        melde(id);
    }
}

extern "system" fn fenster(h: Handle, m: u32, w: usize, l: isize) -> isize {
    static LEISTE_NEU: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    // Startet der Explorer neu, sind alle Symbole weg und muessen neu angemeldet werden
    let neu = *LEISTE_NEU.get_or_init(|| unsafe { RegisterWindowMessageW(wide(OsStr::new("TaskbarCreated")).as_ptr()) });
    match m {
        NACHRICHT => match l as u32 & 0xffff {
            0x0202 => melde("zeigen"),   // linke Taste losgelassen
            0x0205 => menue(h),          // rechte Taste losgelassen
            _ => {}
        },
        NEU => male(true),
        x if x == neu && da() => male(true),
        // SAFETY: Weitergabe unveraendert.
        _ => return unsafe { DefWindowProcW(h, m, w, l) },
    }
    0
}

fn starte() {
    static LAEUFT: std::sync::Once = std::sync::Once::new();
    LAEUFT.call_once(|| {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let name = wide(OsStr::new("GPU2Pass Symbol"));
            // SAFETY: Klasse und Name leben, solange der Thread laeuft; die Nachrichtenschleife endet mit dem Programm.
            unsafe {
                let k = Klasse { style: 0, proc_: fenster, extra: [0; 2], inst: std::ptr::null_mut(), icon: std::ptr::null_mut(), cursor: std::ptr::null_mut(), brush: std::ptr::null_mut(), menu: std::ptr::null(), name: name.as_ptr() };
                RegisterClassW(&k);
                let n = std::ptr::null_mut();
                let h = CreateWindowExW(0, name.as_ptr(), name.as_ptr(), 0, 0, 0, 0, 0, n, n, n, n);
                FENSTER.store(h as isize, Ordering::SeqCst);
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

/// { an, text, anteil, pause, menue: [[kennung, text], …] }
pub fn setze(a: &Value, melder: &Melder) -> Result<Value, String> {
    if a["an"] != true {
        weg();
        return Ok(json!(false));
    }
    *MELDER.lock().unwrap() = Some(melder.clone());
    {
        let mut s = STAND.lock().unwrap();
        s.text = a["text"].as_str().unwrap_or_default().into();
        s.anteil = a["anteil"].as_f64().filter(|v| v.is_finite()).unwrap_or(-1.0);
        s.pause = a["pause"] == true;
        if let Some(l) = a["menue"].as_array() {
            s.menue = l.iter().map(|e| (e[0].as_str().unwrap_or_default().to_string(), e[1].as_str().unwrap_or_default().to_string())).collect();
        }
    }
    starte();
    if da() {
        male(false);
    } else {
        male(true);
    }
    if da() { Ok(json!(true)) } else { Err("Windows hat das Symbol neben der Uhr nicht angenommen.".into()) }
}

pub fn weg() {
    let h = FENSTER.load(Ordering::SeqCst);
    if h != 0 && DA.swap(false, Ordering::SeqCst) {
        let mut d = crate::win::NotifyIcon::neu(h, ID);
        // SAFETY: zum Entfernen reichen Fenster und Nummer.
        unsafe { Shell_NotifyIconW(2, &mut d) };
    }
}

/// Meldung ueber das vorhandene Symbol; false = es gibt gerade keins.
pub fn meldung(titel: &str, text: &str) -> bool {
    if !da() {
        return false;
    }
    let mut d = crate::win::NotifyIcon::neu(FENSTER.load(Ordering::SeqCst), ID);
    d.flags = 0x10;
    d.info_flags = 0x04 | 0x20;
    d.balloon_icon = crate::win::eigenes_symbol();
    crate::win::put(&mut d.title, titel);
    crate::win::put(&mut d.info, if text.is_empty() { " " } else { text });
    // SAFETY: Struktur wie NOTIFYICONDATAW, lebt bis nach dem Aufruf.
    unsafe { Shell_NotifyIconW(1, &mut d) != 0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_fuellt_sich_im_uhrzeigersinn() {
        let punkt = |b: &[u8], x: usize, y: usize| b[(y * 32 + x) * 4 + 1]; // Gruen
        let halb = ring(0.5, false);
        assert_eq!(halb.len(), 4096);
        assert!(punkt(&halb, 29, 16) > 200 && punkt(&halb, 2, 16) < 120, "rechts voll, links leer");
        assert_eq!((punkt(&halb, 0, 0), halb[3]), (0, 0), "Ecken durchsichtig");
        let voll = ring(1.0, true);
        assert!(punkt(&voll, 2, 16) > 150);
        assert_eq!((std::mem::size_of::<Klasse>(), std::mem::size_of::<Msg>()), (72, 48));
    }
}
