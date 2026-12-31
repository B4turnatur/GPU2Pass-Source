// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! ffprobe and ffmpeg for a great many files (details, preview pictures): the calls may really start at the same time.
//! `std::process` starts programs one after the other, because each one inherits the pipes, and Windows needs a few milliseconds per start.
//! With thousands of files exactly that is the brake, no matter how many threads wait. Here ffprobe writes its answer to a file (`-o`),
//! inherits nothing and therefore needs no lock. `None` or `false` always means: take the ordinary way (`ff::run`), which also gives
//! the error message.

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
    numbers: [u32; 8],
    show: u16,
    reserve: u16,
    reserve2: *mut u8,
    std: [*mut c_void; 3],
}

#[repr(C)]
struct ProcessInfo {
    process: *mut c_void,
    thread: *mut c_void,
    pid: u32,
    tid: u32,
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateProcessW(app: *const u16, line: *mut u16, pa: *const c_void, ta: *const c_void, inherit: i32, kind: u32, environment: *const c_void, folder: *const u16, si: *const StartupInfo, pi: *mut ProcessInfo) -> i32;
    fn WaitForSingleObject(h: *mut c_void, ms: u32) -> u32;
    fn GetExitCodeProcess(h: *mut c_void, code: *mut u32) -> i32;
    fn CloseHandle(h: *mut c_void) -> i32;
}

/// Older versions of ffprobe don't know `-o`. Then don't start it twice for every file.
static WORKS: AtomicBool = AtomicBool::new(true);

/// The ordinary way worked, this one didn't: take the ordinary one right away from now on.
pub fn does_not_work() {
    WORKS.store(false, Ordering::Relaxed);
}

/// Starts `ffprobe args… -o <temporary file> file`, waits and returns the output.
pub fn ffprobe(ctx: Option<&Ctx>, ffprobe: &str, args: &[&str], file: &Path, prio: u32) -> Option<String> {
    static COUNTER: AtomicUsize = AtomicUsize::new(0);
    if !WORKS.load(Ordering::Relaxed) {
        return None;
    }
    let target = std::env::temp_dir().join(format!("g2p-probe-{}-{}.json", std::process::id(), COUNTER.fetch_add(1, Ordering::Relaxed)));
    let mut all: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
    all.extend([OsStr::new("-o"), target.as_os_str(), file.as_os_str()]);
    let r = start(ctx, ffprobe, &all, prio).then(|| std::fs::read(&target).ok()).flatten();
    let _ = std::fs::remove_file(&target);
    Some(String::from_utf8_lossy(&r?).into_owned()).filter(|t| !t.trim().is_empty())
}

/// Starts a program without a console and without input and output, waits and says whether it ended without an error.
pub fn start(ctx: Option<&Ctx>, program: &str, args: &[&OsStr], prio: u32) -> bool {
    if let Some(c) = ctx {
        c.wait_while_paused();
        if c.cancelled() {
            return false;
        }
    }
    // There are no quotation marks in Windows paths, and none of these texts ends with a backslash
    let mut line: Vec<u16> = Vec::new();
    let mut push_arg = |t: &OsStr| {
        line.push(b'"' as u16);
        line.extend(t.encode_wide());
        line.extend([b'"' as u16, b' ' as u16]);
    };
    push_arg(program.as_ref());
    args.iter().for_each(|a| push_arg(a));
    if line.iter().any(|&c| c == 0) || line.iter().filter(|&&c| c == b'"' as u16).count() != 2 * (args.len() + 1) {
        return false;
    }
    line.push(0);
    let si = StartupInfo { cb: std::mem::size_of::<StartupInfo>() as u32, text: [std::ptr::null_mut(); 3], numbers: [0; 8], show: 0, reserve: 0, reserve2: std::ptr::null_mut(), std: [std::ptr::null_mut(); 3] };
    let mut pi = ProcessInfo { process: std::ptr::null_mut(), thread: std::ptr::null_mut(), pid: 0, tid: 0 };
    let mut code = 1;
    // SAFETY: all pointers live until after the call, `line` is writable and ends with 0; both handles belong to us and are closed exactly once
    unsafe {
        if CreateProcessW(std::ptr::null(), line.as_mut_ptr(), std::ptr::null(), std::ptr::null(), 0, DETACHED_PROCESS | prio, std::ptr::null(), std::ptr::null(), &si, &mut pi) == 0 {
            return false;
        }
        CloseHandle(pi.thread);
        if let Some(c) = ctx {
            c.track(pi.pid); // cancel and pause work as with any other program
        }
        WaitForSingleObject(pi.process, u32::MAX);
        if let Some(c) = ctx {
            c.untrack(pi.pid);
        }
        GetExitCodeProcess(pi.process, &mut code);
        CloseHandle(pi.process);
    }
    code == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_answer_as_the_ordinary_way() {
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
        let from = Ctx::default();
        from.cancel();
        assert!(ffprobe(Some(&from), &tools.ffprobe, &args, &p, 0).is_none());
        std::fs::remove_dir_all(d).unwrap();
    }
}
