// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Welche NVIDIA-Karte rechnet, und wie viel Grafikspeicher ist frei? (NVML, ohne Zusatzpakete und ohne Adminrechte)

use crate::win::wide;
use std::ffi::{c_char, c_void, CStr, OsStr};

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
            Some(Nvml { karte, name, ende, speicher: nvml_fn!(lib, c"nvmlDeviceGetMemoryInfo_v2", unsafe extern "C" fn(Karte, *mut KartenSpeicher) -> i32) })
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

