// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Which NVIDIA card does the work, and how much graphics memory is free? (NVML, without extra packages and without admin rights)

use crate::win::wide;
use serde_json::{json, Value};
use std::ffi::{c_char, c_void, CStr, OsStr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

type Handle = *mut c_void;
type Card = *mut c_void;

#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryExW(name: *const u16, file: Handle, flags: u32) -> Handle;
    fn GetProcAddress(lib: Handle, name: *const c_char) -> *mut c_void;
}

/// nvmlMemory_v2_t. The old version counts the part reserved by the driver as used (about 300 MB more than nvidia-smi).
#[repr(C)]
#[derive(Default)]
struct CardMemory {
    version: u32,
    total: u64,
    reserved: u64,
    free: u64,
    taken: u64,
}

/// Looks for a function in the loaded nvml.dll. Older drivers don't have all of them.
macro_rules! nvml_fn {
    ($lib:expr, $name:literal, $typ:ty) => {{
        let p = GetProcAddress($lib, $name.as_ptr());
        (!p.is_null()).then(|| std::mem::transmute::<*mut c_void, $typ>(p))
    }};
}

/// The card this program works on.
struct Nvml {
    card: Card,
    name: Option<String>,
    shutdown: Option<unsafe extern "C" fn() -> i32>,
    memory: Option<unsafe extern "C" fn(Card, *mut CardMemory) -> i32>,
    /// load of the card (compute, memory) and of its video encoder (load, period), in percent
    load: Option<unsafe extern "C" fn(Card, *mut [u32; 2]) -> i32>,
    encoder: Option<unsafe extern "C" fn(Card, *mut u32, *mut u32) -> i32>,
}

fn nvml_library() -> Option<Handle> {
    static LIB: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    // SAFETY: the name ends with a zero. 0x800: only search System32, never next to videos or the program.
    // The library stays loaded until the program ends, so that the function pointers stay valid.
    let lib = *LIB.get_or_init(|| unsafe { LoadLibraryExW(wide(OsStr::new("nvml.dll")).as_ptr(), std::ptr::null_mut(), 0x800) as usize });
    (lib != 0).then_some(lib as Handle)
}

/// PCI id of the card that CUDA takes first and that ffmpeg therefore works on. CUDA counts the fastest card as the first,
/// NVML goes by the slot: with several cards these can be different ones. Stays the same until the program ends.
fn cuda_card() -> Option<&'static CStr> {
    static ID: std::sync::OnceLock<Option<std::ffi::CString>> = std::sync::OnceLock::new();
    ID.get_or_init(|| {
        // SAFETY: signatures as in cuda.h, the text is longer than any PCI id and filled with zeros; 0x800 = System32 only.
        unsafe {
            let lib = LoadLibraryExW(wide(OsStr::new("nvcuda.dll")).as_ptr(), std::ptr::null_mut(), 0x800);
            if lib.is_null() {
                return None;
            }
            let start = nvml_fn!(lib, c"cuInit", unsafe extern "system" fn(u32) -> i32)?;
            let fetch = nvml_fn!(lib, c"cuDeviceGet", unsafe extern "system" fn(*mut i32, i32) -> i32)?;
            let pci_id = nvml_fn!(lib, c"cuDeviceGetPCIBusId", unsafe extern "system" fn(*mut c_char, i32, i32) -> i32)?;
            let (mut index, mut text) = (0, [0 as c_char; 64]);
            (start(0) == 0 && fetch(&mut index, 0) == 0 && pci_id(text.as_mut_ptr(), text.len() as i32 - 1, index) == 0).then(|| CStr::from_ptr(text.as_ptr()).to_owned())
        }
    })
    .as_deref()
}

impl Nvml {
    fn new() -> Option<Nvml> {
        let lib = nvml_library()?;
        // SAFETY: signatures as in nvml.h; all pointers point to living variables that are large enough.
        unsafe {
            let start = nvml_fn!(lib, c"nvmlInit_v2", unsafe extern "C" fn() -> i32)?;
            let shutdown = nvml_fn!(lib, c"nvmlShutdown", unsafe extern "C" fn() -> i32);
            let fetch = nvml_fn!(lib, c"nvmlDeviceGetHandleByIndex_v2", unsafe extern "C" fn(u32, *mut Card) -> i32)?;
            if start() != 0 {
                return None;
            }
            let mut card: Card = std::ptr::null_mut();
            if fetch(0, &mut card) != 0 {
                shutdown.map(|f| f());
                return None;
            }
            let mut count = 1;
            if let Some(f) = nvml_fn!(lib, c"nvmlDeviceGetCount_v2", unsafe extern "C" fn(*mut u32) -> i32) {
                f(&mut count);
            }
            if count > 1 {
                let mut exact: Card = std::ptr::null_mut();
                let by_id = nvml_fn!(lib, c"nvmlDeviceGetHandleByPciBusId_v2", unsafe extern "C" fn(*const c_char, *mut Card) -> i32);
                if cuda_card().zip(by_id).is_some_and(|(id, f)| f(id.as_ptr(), &mut exact) == 0) {
                    card = exact;
                }
            }
            let mut text = [0 as c_char; 96];
            let name = nvml_fn!(lib, c"nvmlDeviceGetName", unsafe extern "C" fn(Card, *mut c_char, u32) -> i32)
                .filter(|f| f(card, text.as_mut_ptr(), text.len() as u32 - 1) == 0)
                .map(|_| CStr::from_ptr(text.as_ptr()).to_string_lossy().into_owned());
            Some(Nvml {
                card,
                name,
                shutdown,
                memory: nvml_fn!(lib, c"nvmlDeviceGetMemoryInfo_v2", unsafe extern "C" fn(Card, *mut CardMemory) -> i32),
                load: nvml_fn!(lib, c"nvmlDeviceGetUtilizationRates", unsafe extern "C" fn(Card, *mut [u32; 2]) -> i32),
                encoder: nvml_fn!(lib, c"nvmlDeviceGetEncoderUtilization", unsafe extern "C" fn(Card, *mut u32, *mut u32) -> i32),
            })
        }
    }

    fn mem(&self) -> Option<CardMemory> {
        let mut mem = CardMemory { version: std::mem::size_of::<CardMemory>() as u32 | 2 << 24, ..Default::default() };
        // SAFETY: as in `new`.
        self.memory.filter(|f| unsafe { f(self.card, &mut mem) } == 0).map(|_| mem)
    }
}

/// Name of the card this program works on.
pub fn card_name() -> Option<String> {
    Nvml::new()?.name.clone()
}

/// Version of the NVIDIA driver, e.g. "621.47".
pub fn driver_version() -> Option<String> {
    let _open = Nvml::new()?; // NVML has to be running
    let mut text = [0 as c_char; 96];
    // SAFETY: signature as in nvml.h, the text is longer than any version and filled with zeros.
    unsafe {
        let f = nvml_fn!(nvml_library()?, c"nvmlSystemGetDriverVersion", unsafe extern "C" fn(*mut c_char, u32) -> i32)?;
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
            let Some(n) = Nvml::new() else { return Value::Null };
            let (mut memory, mut load, mut encoder) = (0, Vec::new(), Vec::new());
            while !s.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(150));
                memory = n.mem().map_or(memory, |m| memory.max(m.taken));
                let (mut both, mut enc, mut period) = ([0; 2], 0, 0);
                // SAFETY: as in `new`; nvmlUtilization_t are two u32.
                unsafe {
                    load.extend(n.load.filter(|f| f(n.card, &mut both) == 0).map(|_| both[0]));
                    encoder.extend(n.encoder.filter(|f| f(n.card, &mut enc, &mut period) == 0).map(|_| enc));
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

/// Graphics memory in GiB: free and total. `G2P_VRAM=8` pretends that the card only has this much (for trying things out).
pub fn card_memory() -> Option<(f64, f64)> {
    let m = Nvml::new()?.mem()?;
    let to_gib = |b: u64| b as f64 / 1073741824.0;
    let total = std::env::var("G2P_VRAM").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(to_gib(m.total));
    Some(((total - to_gib(m.taken)).max(0.0), total))
}

impl Drop for Nvml {
    fn drop(&mut self) {
        // SAFETY: belongs to the successful nvmlInit_v2 in `new` (NVML counts along).
        if let Some(f) = self.shutdown {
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
        assert_eq!(driver_version().is_some(), card_name().is_some());
    }
}
