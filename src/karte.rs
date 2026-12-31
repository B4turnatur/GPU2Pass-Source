// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Welche NVIDIA-Karte rechnet, und wie viel Grafikspeicher ist frei? (NVML, ohne Zusatzpakete und ohne Adminrechte)

use crate::win::wide;
use serde_json::{json, Value};
use std::ffi::{c_char, c_void, CStr, OsStr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

type Handle = *mut c_void;
type Karte = *mut c_void;

#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryExW(name: *const u16, file: Handle, flags: u32) -> Handle;
    fn GetProcAddress(lib: Handle, name: *const c_char) -> *mut c_void;
}

/// nvmlMemory_v2_t. Die alte Fassung zählt den vom Treiber reservierten Teil als belegt mit (rund 300 MB mehr als nvidia-smi).
#[repr(C)]
#[derive(Default)]
struct KartenSpeicher {
    fassung: u32,
    gesamt: u64,
    reserviert: u64,
    frei: u64,
    belegt: u64,
}

/// Sucht eine Funktion in der geladenen nvml.dll. Ältere Treiber kennen nicht jede.
macro_rules! nvml_fn {
    ($lib:expr, $name:literal, $typ:ty) => {{
        let p = GetProcAddress($lib, $name.as_ptr());
        (!p.is_null()).then(|| std::mem::transmute::<*mut c_void, $typ>(p))
    }};
}

/// Die Karte, auf der GPU2Pass rechnet.
struct Nvml {
    karte: Karte,
    name: Option<String>,
    ende: Option<unsafe extern "C" fn() -> i32>,
    speicher: Option<unsafe extern "C" fn(Karte, *mut KartenSpeicher) -> i32>,
    /// load of the card (compute, memory) and of its video encoder (load, period), in percent
    load: Option<unsafe extern "C" fn(Karte, *mut [u32; 2]) -> i32>,
    encoder: Option<unsafe extern "C" fn(Karte, *mut u32, *mut u32) -> i32>,
}

fn nvml_bibliothek() -> Option<Handle> {
    static LIB: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    // SAFETY: Name endet mit einer Null. 0x800: nur in System32 suchen, nie neben Videos oder dem Programm.
    // Die Bibliothek bleibt bis zum Programmende geladen, damit die Funktionszeiger gültig bleiben.
    let lib = *LIB.get_or_init(|| unsafe { LoadLibraryExW(wide(OsStr::new("nvml.dll")).as_ptr(), std::ptr::null_mut(), 0x800) as usize });
    (lib != 0).then_some(lib as Handle)
}

/// Kennung (PCI) der Karte, die CUDA zuerst nimmt und auf der ffmpeg deshalb rechnet. CUDA zaehlt die schnellste Karte als erste,
/// NVML zaehlt nach dem Steckplatz: Bei mehreren Karten koennen das verschiedene sein. Bleibt bis zum Programmende gleich.
fn cuda_karte() -> Option<&'static CStr> {
    static ID: std::sync::OnceLock<Option<std::ffi::CString>> = std::sync::OnceLock::new();
    ID.get_or_init(|| {
        // SAFETY: Signaturen wie in cuda.h, der Text ist laenger als jede PCI-Kennung und mit Nullen vorbelegt; 0x800 = nur System32.
        unsafe {
            let lib = LoadLibraryExW(wide(OsStr::new("nvcuda.dll")).as_ptr(), std::ptr::null_mut(), 0x800);
            if lib.is_null() {
                return None;
            }
            let start = nvml_fn!(lib, c"cuInit", unsafe extern "system" fn(u32) -> i32)?;
            let hole = nvml_fn!(lib, c"cuDeviceGet", unsafe extern "system" fn(*mut i32, i32) -> i32)?;
            let kennung = nvml_fn!(lib, c"cuDeviceGetPCIBusId", unsafe extern "system" fn(*mut c_char, i32, i32) -> i32)?;
            let (mut nr, mut text) = (0, [0 as c_char; 64]);
            (start(0) == 0 && hole(&mut nr, 0) == 0 && kennung(text.as_mut_ptr(), text.len() as i32 - 1, nr) == 0).then(|| CStr::from_ptr(text.as_ptr()).to_owned())
        }
    })
    .as_deref()
}

impl Nvml {
    fn neu() -> Option<Nvml> {
        let lib = nvml_bibliothek()?;
        // SAFETY: Signaturen wie in nvml.h; alle Zeiger zeigen auf lebende, ausreichend große Variablen.
        unsafe {
            let start = nvml_fn!(lib, c"nvmlInit_v2", unsafe extern "C" fn() -> i32)?;
            let ende = nvml_fn!(lib, c"nvmlShutdown", unsafe extern "C" fn() -> i32);
            let hole = nvml_fn!(lib, c"nvmlDeviceGetHandleByIndex_v2", unsafe extern "C" fn(u32, *mut Karte) -> i32)?;
            if start() != 0 {
                return None;
            }
            let mut karte: Karte = std::ptr::null_mut();
            if hole(0, &mut karte) != 0 {
                ende.map(|f| f());
                return None;
            }
            let mut karten = 1;
            if let Some(f) = nvml_fn!(lib, c"nvmlDeviceGetCount_v2", unsafe extern "C" fn(*mut u32) -> i32) {
                f(&mut karten);
            }
            if karten > 1 {
                let mut genau: Karte = std::ptr::null_mut();
                let nach_id = nvml_fn!(lib, c"nvmlDeviceGetHandleByPciBusId_v2", unsafe extern "C" fn(*const c_char, *mut Karte) -> i32);
                if cuda_karte().zip(nach_id).is_some_and(|(id, f)| f(id.as_ptr(), &mut genau) == 0) {
                    karte = genau;
                }
            }
            let mut text = [0 as c_char; 96];
            let name = nvml_fn!(lib, c"nvmlDeviceGetName", unsafe extern "C" fn(Karte, *mut c_char, u32) -> i32)
                .filter(|f| f(karte, text.as_mut_ptr(), text.len() as u32 - 1) == 0)
                .map(|_| CStr::from_ptr(text.as_ptr()).to_string_lossy().into_owned());
            Some(Nvml {
                karte,
                name,
                ende,
                speicher: nvml_fn!(lib, c"nvmlDeviceGetMemoryInfo_v2", unsafe extern "C" fn(Karte, *mut KartenSpeicher) -> i32),
                load: nvml_fn!(lib, c"nvmlDeviceGetUtilizationRates", unsafe extern "C" fn(Karte, *mut [u32; 2]) -> i32),
                encoder: nvml_fn!(lib, c"nvmlDeviceGetEncoderUtilization", unsafe extern "C" fn(Karte, *mut u32, *mut u32) -> i32),
            })
        }
    }

    fn mem(&self) -> Option<KartenSpeicher> {
        let mut mem = KartenSpeicher { fassung: std::mem::size_of::<KartenSpeicher>() as u32 | 2 << 24, ..Default::default() };
        // SAFETY: wie in `neu`.
        self.speicher.filter(|f| unsafe { f(self.karte, &mut mem) } == 0).map(|_| mem)
    }
}

/// Name der Karte, auf der GPU2Pass rechnet.
pub fn karte_name() -> Option<String> {
    Nvml::neu()?.name.clone()
}

/// Version of the NVIDIA driver, e.g. "621.47".
pub fn driver_version() -> Option<String> {
    let _open = Nvml::neu()?; // NVML has to be running
    let mut text = [0 as c_char; 96];
    // SAFETY: signature as in nvml.h, the text is longer than any version and filled with zeros.
    unsafe {
        let f = nvml_fn!(nvml_bibliothek()?, c"nvmlSystemGetDriverVersion", unsafe extern "C" fn(*mut c_char, u32) -> i32)?;
        (f(text.as_mut_ptr(), text.len() as u32 - 1) == 0).then(|| CStr::from_ptr(text.as_ptr()).to_string_lossy().into_owned())
    }
}

/// Watches the card while something is running (graphics card test): a look at memory and load every 150 ms.
pub struct Watch {
    stop: Arc<AtomicBool>,
    thread: std::thread::JoinHandle<Value>,
}

impl Watch {
    pub fn start() -> Watch {
        let stop = Arc::new(AtomicBool::new(false));
        let s = stop.clone();
        let thread = std::thread::spawn(move || {
            let Some(n) = Nvml::neu() else { return Value::Null };
            let (mut memory, mut load, mut encoder) = (0, Vec::new(), Vec::new());
            while !s.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(150));
                memory = n.mem().map_or(memory, |m| memory.max(m.belegt));
                let (mut both, mut enc, mut period) = ([0; 2], 0, 0);
                // SAFETY: as in `neu`; nvmlUtilization_t are two u32.
                unsafe {
                    load.extend(n.load.filter(|f| f(n.karte, &mut both) == 0).map(|_| both[0]));
                    encoder.extend(n.encoder.filter(|f| f(n.karte, &mut enc, &mut period) == 0).map(|_| enc));
                }
            }
            json!({ "speicher": (memory > 0).then_some(memory), "last": average(&load), "encoder": average(&encoder) })
        });
        Watch { stop, thread }
    }

    /// { speicher: most bytes in use, last, encoder: average load in percent }. What cannot be measured is null.
    pub fn stop(self) -> Value {
        self.stop.store(true, Ordering::SeqCst);
        self.thread.join().unwrap_or(Value::Null)
    }
}

fn average(l: &[u32]) -> Option<f64> {
    (!l.is_empty()).then(|| (l.iter().sum::<u32>() as f64 / l.len() as f64 * 10.0).round() / 10.0)
}

/// Grafikspeicher in GiB: frei und gesamt. `G2P_VRAM=8` tut so, als hätte die Karte nur so viel (zum Ausprobieren).
pub fn karte_speicher() -> Option<(f64, f64)> {
    let m = Nvml::neu()?.mem()?;
    let gib = |b: u64| b as f64 / 1073741824.0;
    let gesamt = std::env::var("G2P_VRAM").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(gib(m.gesamt));
    Some(((gesamt - gib(m.belegt)).max(0.0), gesamt))
}

impl Drop for Nvml {
    fn drop(&mut self) {
        // SAFETY: gehört zum erfolgreichen nvmlInit_v2 in `neu` (NVML zählt mit).
        if let Some(f) = self.ende {
            unsafe { f() };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn averages_and_missing_values() {
        assert_eq!((average(&[]), average(&[10, 11, 11])), (None, Some(10.7)));
        let w = Watch::start();
        std::thread::sleep(Duration::from_millis(200));
        let v = w.stop();
        assert!(v.is_null() || v["last"].as_f64().is_none_or(|l| (0.0..=100.0).contains(&l)), "{v}");
        assert_eq!(driver_version().is_some(), karte_name().is_some());
    }
}
