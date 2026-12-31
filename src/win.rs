// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Direct calls to Windows (without extra packages): pause processes, free space, notifications, second program start.

use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};

type Handle = *mut c_void;

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn CloseHandle(h: Handle) -> i32;
    fn TerminateProcess(h: Handle, code: u32) -> i32;
    fn GetDiskFreeSpaceExW(dir: *const u16, free: *mut u64, total: *mut u64, total_free: *mut u64) -> i32;
    fn GetFileInformationByHandle(h: Handle, info: *mut FileInfo) -> i32;
    fn CreateJobObjectW(sec: *mut c_void, name: *const u16) -> Handle;
    fn SetInformationJobObject(job: Handle, class: i32, info: *const c_void, len: u32) -> i32;
    fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
    fn GlobalAlloc(flags: u32, bytes: usize) -> Handle;
    fn GlobalLock(h: Handle) -> *mut c_void;
    fn GlobalSize(h: Handle) -> usize;
    fn GlobalUnlock(h: Handle) -> i32;
    fn GlobalFree(h: Handle) -> Handle;
    fn CreateMutexW(sec: *mut c_void, owner: i32, name: *const u16) -> Handle;
    fn PowerCreateRequest(why: *const Reason) -> Handle;
    fn PowerSetRequest(h: Handle, kind: i32) -> i32;
    fn PowerClearRequest(h: Handle, kind: i32) -> i32;
}
#[link(name = "powrprof")]
extern "system" {
    fn IsPwrSuspendAllowed() -> u8;
    fn IsPwrHibernateAllowed() -> u8;
    fn SetSuspendState(hibernate: u8, force: u8, no_wake: u8) -> u8;
}
#[link(name = "ntdll")]
extern "system" {
    fn NtSuspendProcess(h: Handle) -> i32;
    fn NtResumeProcess(h: Handle) -> i32;
    fn RtlAdjustPrivilege(privilege: u32, enable: u8, thread: u8, what: *mut u8) -> i32;
}
#[link(name = "user32")]
extern "system" {
    fn AllowSetForegroundWindow(pid: u32) -> i32;
    fn OpenClipboard(hwnd: Handle) -> i32;
    fn EmptyClipboard() -> i32;
    fn SetClipboardData(format: u32, mem: Handle) -> Handle;
    fn CloseClipboard() -> i32;
    fn GetClipboardData(format: u32) -> Handle;
    fn GetClipboardOwner() -> Handle;
    fn GetClipboardSequenceNumber() -> u32;
    fn GetWindowThreadProcessId(hwnd: Handle, pid: *mut u32) -> u32;
    fn RegisterClipboardFormatW(name: *const u16) -> u32;
    fn LoadIconW(inst: Handle, name: *const u16) -> Handle;
}
#[link(name = "shell32")]
extern "system" {
    fn Shell_NotifyIconW(msg: u32, data: *mut NotifyIcon) -> i32;
    fn ExtractIconW(inst: Handle, file: *const u16, index: u32) -> Handle;
    fn DragQueryFileW(drop: Handle, index: u32, out: *mut u16, len: u32) -> u32;
    fn SHParseDisplayName(name: *const u16, bind: *mut c_void, pidl: *mut *mut c_void, attrs_in: u32, attrs: *mut u32) -> i32;
    fn SHCreateDataObject(folder: *const c_void, n: u32, items: *const *mut c_void, inner: *mut c_void, iid: *const [u8; 16], out: *mut *mut c_void) -> i32;
    fn SHDoDragDrop(hwnd: Handle, data: *mut c_void, source: *mut c_void, allowed: u32, done: *mut u32) -> i32;
}
#[link(name = "ole32")]
extern "system" {
    fn CoTaskMemFree(p: *mut c_void);
}

pub fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
    s.encode_wide().chain([0]).collect()
}

// --------------------------------------------------------------------------- processes

/// Runs `f` with a handle to the process (nothing if it no longer exists).
fn with_process(pid: u32, access: u32, f: impl FnOnce(Handle)) {
    // SAFETY: the handle is only used if it is valid, and closed afterwards.
    unsafe {
        let h = OpenProcess(access, 0, pid);
        if !h.is_null() {
            f(h);
            CloseHandle(h);
        }
    }
}

const PROCESS_TERMINATE: u32 = 0x0001;
const PROCESS_SET_QUOTA: u32 = 0x0100;

/// JOBOBJECT_EXTENDED_LIMIT_INFORMATION (64 bit); only `flags` is needed.
#[repr(C)]
struct JobLimits {
    times: [i64; 2],
    flags: u32,
    rest: [u64; 15],
}

/// The process ends together with this program, even if that crashes or is killed. Only for processes that do the work
/// (ffmpeg, g2pnv), not for players or Explorer the user opens from the program.
pub fn die_with_us(pid: u32) {
    static JOB: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    // SAFETY: `limits` has exactly the layout and size Windows expects (test `job_limits_size`).
    // The handle stays open on purpose: Windows closes it when the program ends, and that ends the processes.
    let job = *JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
        let limits = JobLimits { times: [0; 2], flags: 0x2000, rest: [0; 15] }; // KILL_ON_JOB_CLOSE
        if job.is_null() || SetInformationJobObject(job, 9, (&limits as *const JobLimits).cast(), std::mem::size_of::<JobLimits>() as u32) == 0 {
            return 0;
        }
        job as usize
    });
    if job != 0 {
        with_process(pid, PROCESS_SET_QUOTA | PROCESS_TERMINATE, |h| unsafe {
            AssignProcessToJobObject(job as Handle, h);
        });
    }
}

const PROCESS_SUSPEND_RESUME: u32 = 0x0800;

pub fn suspend(pid: u32) {
    with_process(pid, PROCESS_SUSPEND_RESUME, |h| unsafe {
        NtSuspendProcess(h);
    });
}

pub fn resume(pid: u32) {
    with_process(pid, PROCESS_SUSPEND_RESUME, |h| unsafe {
        NtResumeProcess(h);
    });
}

/// Ends a process at once (also works while it is paused).
pub fn terminate(pid: u32) {
    with_process(pid, PROCESS_TERMINATE, |h| unsafe {
        TerminateProcess(h, 1);
    });
}

// --------------------------------------------------------------------------- files

/// Is the file on a drive without seek time (SSD)? In doubt, also on a network: no.
pub fn seeks_fast(p: &std::path::Path) -> bool {
    use std::path::{Component, Prefix};
    extern "system" {
        fn CreateFileW(name: *const u16, access: u32, share: u32, sec: *mut c_void, mode: u32, flags: u32, template: Handle) -> Handle;
        fn DeviceIoControl(h: Handle, code: u32, inp: *const c_void, in_len: u32, out: *mut c_void, out_len: u32, got: *mut u32, ov: *mut c_void) -> i32;
    }
    let Ok(p) = std::path::absolute(p) else { return false };
    let Some(Component::Prefix(x)) = p.components().next() else { return false };
    let (Prefix::Disk(b) | Prefix::VerbatimDisk(b)) = x.kind() else { return false };
    let name = wide(std::ffi::OsStr::new(&format!(r"\\.\{}:", b as char)));
    let query = [7u32, 0, 0]; // StorageDeviceSeekPenaltyProperty, standard query
    let (mut reply, mut got) = ([0u32; 3], 0u32); // version, size, "has to seek"
    // SAFETY: the name ends with a zero, both buffers are as large as stated; the handle is only used if valid.
    unsafe {
        let h = CreateFileW(name.as_ptr(), 0, 3, std::ptr::null_mut(), 3, 0, std::ptr::null_mut());
        if h as isize == -1 {
            return false;
        }
        let ok = DeviceIoControl(h, 0x2D_1400, query.as_ptr().cast(), 12, reply.as_mut_ptr().cast(), 12, &mut got, std::ptr::null_mut());
        CloseHandle(h);
        ok != 0 && got >= 9 && reply[2] & 0xFF == 0
    }
}

/// Content for CF_HDROP: DROPFILES (20 bytes, then UTF-16), every path with a zero at the end, one more at the very end.
fn drop_files(paths: &[PathBuf]) -> Vec<u8> {
    let mut out = Vec::from(20u32.to_le_bytes());
    out.extend([0u8; 12]); // point (0, 0) and "not in the frame"
    out.extend(1u32.to_le_bytes()); // Unicode
    for w in paths.iter().flat_map(|p| wide(p.as_os_str())).chain([0]) {
        out.extend(w.to_le_bytes());
    }
    out
}

/// Copy in memory that Windows can pass on to other programs.
fn copy_to_global(data: &[u8]) -> Option<Handle> {
    const GMEM_MOVEABLE: u32 = 2;
    // SAFETY: the memory has exactly `data.len()` bytes and is locked while writing.
    unsafe {
        let mem = GlobalAlloc(GMEM_MOVEABLE, data.len());
        if mem.is_null() {
            return None;
        }
        let to = GlobalLock(mem);
        if to.is_null() {
            GlobalFree(mem);
            return None;
        }
        std::ptr::copy_nonoverlapping(data.as_ptr(), to.cast::<u8>(), data.len());
        GlobalUnlock(mem);
        Some(mem)
    }
}

const CF_HDROP: u32 = 15;

/// Open the clipboard. Another program may have it open for a moment. After `true`, `CloseClipboard` has to follow.
fn open_clipboard(hwnd: isize) -> bool {
    (0..10).any(|n| {
        if n > 0 {
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        // SAFETY: Windows checks the window itself, 0 is allowed.
        unsafe { OpenClipboard(hwnd as Handle) != 0 }
    })
}

/// Paths from a file list (HDROP), also longer than 260 characters.
fn read_drop(drop: Handle) -> Vec<PathBuf> {
    // SAFETY: the handle comes from Windows; the buffer is as large as stated, with room for the zero at the end.
    unsafe {
        (0..DragQueryFileW(drop, u32::MAX, std::ptr::null_mut(), 0)).filter_map(|i| {
            let n = DragQueryFileW(drop, i, std::ptr::null_mut(), 0);
            let mut b = vec![0u16; n as usize + 1];
            let n = DragQueryFileW(drop, i, b.as_mut_ptr(), n + 1) as usize;
            (n > 0).then(|| PathBuf::from(<std::ffi::OsString as std::os::windows::ffi::OsStringExt>::from_wide(&b[..n])))
        }).collect()
    }
}

/// Files someone copied or cut in Explorer (or here).
pub struct Clipboard {
    pub paths: Vec<PathBuf>,
    /// taken with Ctrl+X in Explorer
    pub was_cut: bool,
    /// comes from this program
    pub own: bool,
    /// goes up with every change of the clipboard
    pub number: u32,
}

/// Only read, change nothing. Without files in it `paths` is empty.
pub fn read_clipboard() -> Result<Clipboard, String> {
    if !open_clipboard(0) {
        return Err("Die Zwischenablage ist gerade von einem anderen Programm belegt.".into());
    }
    // SAFETY: the clipboard is open and gets closed below. The handles belong to Windows and are valid until then; the memory
    // is only read while it is locked, and only if it has at least four bytes.
    unsafe {
        let mut pid = 0;
        GetWindowThreadProcessId(GetClipboardOwner(), &mut pid);
        let h = GetClipboardData(CF_HDROP);
        let paths = if h.is_null() { Vec::new() } else { read_drop(h) };
        let kind = GetClipboardData(RegisterClipboardFormatW(wide(std::ffi::OsStr::new("Preferred DropEffect")).as_ptr()));
        let mut effect = 0u32;
        if !kind.is_null() && GlobalSize(kind) >= 4 {
            let p = GlobalLock(kind);
            if !p.is_null() {
                effect = p.cast::<u32>().read_unaligned();
                GlobalUnlock(kind);
            }
        }
        let a = Clipboard { paths, was_cut: effect & 3 == 2, own: pid == std::process::id(), number: GetClipboardSequenceNumber() };
        CloseClipboard();
        Ok(a)
    }
}

/// Puts files into the clipboard the way Explorer does when copying.
pub fn copy_files(hwnd: isize, paths: &[PathBuf]) -> Result<(), String> {
    if paths.is_empty() {
        return Err("Es gibt keine Datei zum Kopieren.".into());
    }
    if let Some(p) = paths.iter().find(|p| !p.is_file()) {
        return Err(format!("Datei nicht gefunden: {}", p.display()));
    }
    let data = drop_files(paths);
    if !open_clipboard(hwnd) {
        return Err("Die Zwischenablage ist gerade von einem anderen Programm belegt.".into());
    }
    // SAFETY: the memory has exactly `data.len()` bytes. After SetClipboardData it belongs to Windows, otherwise it is freed.
    let ok = unsafe {
        let ok = copy_to_global(&data).is_some_and(|mem| {
            let ok = EmptyClipboard() != 0 && !SetClipboardData(CF_HDROP, mem).is_null();
            if !ok {
                GlobalFree(mem);
            }
            ok
        });
        CloseClipboard();
        ok
    };
    if ok { Ok(()) } else { Err("Das Kopieren in die Zwischenablage hat nicht geklappt.".into()) }
}

/// FORMATETC and STGMEDIUM (64 bit) for a file list in memory
#[repr(C)]
struct Format {
    kind: u16,
    device: *const c_void,
    aspect: u32,
    index: i32,
    medium: u32,
}
#[repr(C)]
struct Medium {
    kind: u32,
    mem: Handle,
    owner: *mut c_void,
}
const FILE_LIST: Format = Format { kind: 15, device: std::ptr::null(), aspect: 1, index: -1, medium: 1 }; // CF_HDROP

/// IDataObject of Windows with these files; `Drop` releases it.
struct DataObject(*mut c_void);

impl DataObject {
    fn new(paths: &[PathBuf]) -> Option<Self> {
        // {0000010E-0000-0000-C000-000000000046}
        const IID: [u8; 16] = [0x0e, 0x01, 0, 0, 0, 0, 0, 0, 0xc0, 0, 0, 0, 0, 0, 0, 0x46];
        let desktop = 0u16; // empty id = desktop, the full ids start from there
        let mut items: Vec<*mut c_void> = Vec::new();
        let mut data = std::ptr::null_mut();
        // SAFETY: every id from SHParseDisplayName is freed afterwards. The memory from drop_files belongs to the object after SetData, otherwise it
        // is freed.
        unsafe {
            for p in paths {
                let mut id = std::ptr::null_mut();
                if SHParseDisplayName(wide(p.as_os_str()).as_ptr(), std::ptr::null_mut(), &mut id, 0, std::ptr::null_mut()) >= 0 && !id.is_null() {
                    items.push(id);
                }
            }
            let made = items.len() == paths.len() && SHCreateDataObject((&desktop as *const u16).cast(), items.len() as u32, items.as_ptr(), std::ptr::null_mut(), &IID, &mut data) >= 0;
            for id in items {
                CoTaskMemFree(id);
            }
            if !made || data.is_null() {
                return None;
            }
            let me = DataObject(data);
            // Add the file list explicitly: browsers and chat programs only read that
            let mem = copy_to_global(&drop_files(paths))?;
            let set: extern "system" fn(*mut c_void, *const Format, *const Medium, i32) -> i32 = std::mem::transmute(me.method(7));
            if set(me.0, &FILE_LIST, &Medium { kind: 1, mem, owner: std::ptr::null_mut() }, 1) < 0 {
                GlobalFree(mem);
                return None;
            }
            Some(me)
        }
    }
    /// Address of the n-th function in the table of the object (IUnknown 0 to 2, IDataObject from 3).
    fn method(&self, n: usize) -> usize {
        // SAFETY: a COM object starts with the pointer to its function table, IDataObject has 12 entries.
        unsafe { *(*(self.0 as *const *const usize)).add(n) }
    }
}

impl Drop for DataObject {
    fn drop(&mut self) {
        // SAFETY: entry 2 is IUnknown::Release, the object isn't used after that.
        unsafe {
            let release: extern "system" fn(*mut c_void) -> u32 = std::mem::transmute(self.method(2));
            release(self.0);
        }
    }
}

/// Drag files out of the window with the mouse (to Explorer or a chat), only as a copy. Has to run in the main thread and only
/// returns when the button is released. true = dropped somewhere.
pub fn drag_files(hwnd: isize, paths: &[PathBuf]) -> Result<bool, String> {
    if let Some(p) = paths.iter().find(|p| !p.is_file()) {
        return Err(format!("Datei nicht gefunden: {}", p.display()));
    }
    const COPY: u32 = 1;
    const DROPPED: i32 = 0x0004_0100; // DRAGDROP_S_DROP
    let data = DataObject::new(paths).filter(|_| !paths.is_empty()).ok_or("Das Ziehen hat nicht geklappt.")?;
    let mut done = 0u32;
    // SAFETY: `data` and `done` live until after the call; without a drop source of our own Windows uses the usual one.
    let how = unsafe { SHDoDragDrop(hwnd as Handle, data.0, std::ptr::null_mut(), COPY, &mut done) };
    if how < 0 { Err("Das Ziehen hat nicht geklappt.".into()) } else { Ok(how == DROPPED) }
}

// --------------------------------------------------------------------------- power

/// REASON_CONTEXT with simple text
#[repr(C)]
struct Reason {
    version: u32,
    flags: u32,
    text: *const u16,
    rest: [usize; 2],
}

/// While this is on, the PC doesn't go to sleep by itself (the screen may go off). Ends with the program.
pub fn keep_awake(on: bool) -> Result<(), String> {
    const SYSTEM: i32 = 1; // PowerRequestSystemRequired
    static REQUEST: std::sync::Mutex<(usize, bool)> = std::sync::Mutex::new((0, false));
    let mut r = REQUEST.lock().unwrap();
    if r.1 == on {
        return Ok(());
    }
    // SAFETY: the structure matches REASON_CONTEXT, Windows copies the text. The handle stays open until the program ends.
    unsafe {
        if r.0 == 0 {
            let text = wide(std::ffi::OsStr::new("GPU2Pass"));
            let h = PowerCreateRequest(&Reason { version: 0, flags: 1, text: text.as_ptr(), rest: [0; 2] });
            if h.is_null() || h as isize == -1 {
                return Err("Der PC lässt sich nicht wach halten.".into());
            }
            r.0 = h as usize;
        }
        let ok = if on { PowerSetRequest(r.0 as Handle, SYSTEM) } else { PowerClearRequest(r.0 as Handle, SYSTEM) };
        if ok == 0 {
            return Err("Der PC lässt sich nicht wach halten.".into());
        }
    }
    r.1 = on;
    Ok(())
}

/// Can this PC (sleep, hibernate)?
pub fn sleep_possible() -> (bool, bool) {
    // SAFETY: plain queries without arguments.
    unsafe { (IsPwrSuspendAllowed() != 0, IsPwrHibernateAllowed() != 0) }
}

/// Put the PC to sleep or into hibernation. Only returns after waking up.
pub fn go_to_sleep(hibernate: bool) -> Result<(), String> {
    const SHUTDOWN_PRIVILEGE: u32 = 19;
    let mut what = 0u8;
    // SAFETY: `what` lives until after the call, otherwise only numbers.
    let ok = unsafe {
        RtlAdjustPrivilege(SHUTDOWN_PRIVILEGE, 1, 0, &mut what);
        SetSuspendState(hibernate as u8, 0, 0) != 0
    };
    if ok { Ok(()) } else { Err(if hibernate { "Windows hat den Ruhezustand abgelehnt." } else { "Windows hat das Schlafen abgelehnt." }.into()) }
}

/// Free space in bytes where `path` is or would be created.
pub fn free_space(path: &Path) -> Result<u64, String> {
    let abs = std::path::absolute(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let dir = abs.ancestors().find(|p| p.is_dir()).ok_or_else(|| format!("{} ist nicht erreichbar.", abs.display()))?;
    let mut name = dir.as_os_str().to_os_string();
    name.push("\\"); // network paths need the slash at the end
    let w = wide(&name);
    let (mut free, mut total, mut all) = (0u64, 0u64, 0u64);
    // SAFETY: `w` ends with a zero, the three numbers live until after the call.
    if unsafe { GetDiskFreeSpaceExW(w.as_ptr(), &mut free, &mut total, &mut all) } == 0 {
        return Err(format!("Freier Platz auf {} nicht lesbar: {}", dir.display(), std::io::Error::last_os_error()));
    }
    Ok(free)
}

#[repr(C)]
#[derive(Default)]
struct FileInfo {
    attributes: u32,
    times: [u32; 6],
    volume: u32,
    size: [u32; 2],
    links: u32,
    index: [u32; 2],
}

/// How many names (hard links) the same file has.
pub fn link_count(p: &Path) -> Option<u32> {
    use std::os::windows::io::AsRawHandle;
    let f = std::fs::File::open(p).ok()?;
    let mut i = FileInfo::default();
    // SAFETY: handle and structure (BY_HANDLE_FILE_INFORMATION) are valid.
    (unsafe { GetFileInformationByHandle(f.as_raw_handle() as Handle, &mut i) } != 0).then_some(i.links)
}

// --------------------------------------------------------------------------- Windows notification

/// NOTIFYICONDATAW (64 bit)
#[repr(C)]
pub struct NotifyIcon {
    size: u32,
    hwnd: Handle,
    id: u32,
    pub flags: u32,
    pub message: u32,
    pub icon: Handle,
    pub tip: [u16; 128],
    state: u32,
    state_mask: u32,
    pub info: [u16; 256],
    version: u32,
    pub title: [u16; 64],
    pub info_flags: u32,
    guid: [u32; 4],
    pub balloon_icon: Handle,
}

impl NotifyIcon {
    pub fn new(hwnd: isize, id: u32) -> Self {
        // SAFETY: a structure of numbers and pointers only, zeros are allowed everywhere.
        let mut d: NotifyIcon = unsafe { std::mem::zeroed() };
        d.size = std::mem::size_of::<NotifyIcon>() as u32;
        d.hwnd = hwnd as Handle;
        d.id = id;
        d
    }
}

/// Program icon from our own EXE, otherwise the one of Windows. Is loaded once and stays.
pub fn own_icon() -> Handle {
    static ICON: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *ICON.get_or_init(|| {
        let exe = std::env::current_exe().map(|e| wide(e.as_os_str())).unwrap_or_default();
        // SAFETY: `exe` ends with a zero and lives until after the call.
        unsafe {
            let i = if exe.is_empty() { std::ptr::null_mut() } else { ExtractIconW(std::ptr::null_mut(), exe.as_ptr(), 0) };
            if (i as usize) < 2 { LoadIconW(std::ptr::null_mut(), 32512 as *const u16) as usize } else { i as usize }
        }
    }) as Handle
}

pub fn put(dst: &mut [u16], s: &str) {
    let max = dst.len() - 1;
    let mut n = 0;
    for ch in s.chars() {
        let mut b = [0u16; 2];
        let u = ch.encode_utf16(&mut b);
        if n + u.len() > max {
            break; // never cut in the middle of a character
        }
        dst[n..n + u.len()].copy_from_slice(u);
        n += u.len();
    }
    dst[n..].fill(0);
}

/// Windows notification at the bottom right. The icon next to the clock disappears again after a few seconds.
pub fn notify(hwnd: isize, title: &str, body: &str) -> Result<(), String> {
    const ADD: u32 = 0;
    const DELETE: u32 = 2;
    if crate::queue::tray::balloon(title, body) {
        return Ok(()); // the icon next to the clock is already there, a second one would be confusing
    }
    let mut d = NotifyIcon::new(hwnd, 0x6732);
    d.flags = 0x02 | 0x04 | 0x10; // icon, short text, message
    d.info_flags = 0x04 | 0x20; // own, large icon
    put(&mut d.tip, "GPU2Pass");
    put(&mut d.title, title);
    put(&mut d.info, if body.is_empty() { " " } else { body }); // without text Windows shows nothing
    d.icon = own_icon();
    d.balloon_icon = d.icon;
    // SAFETY: all pointers live until after the calls, the structure matches NOTIFYICONDATAW.
    unsafe {
        Shell_NotifyIconW(DELETE, &mut d); // replace an older notification
        if Shell_NotifyIconW(ADD, &mut d) == 0 {
            return Err("Windows hat die Meldung nicht angenommen.".into());
        }
    }
    static LAST: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let my = LAST.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(12));
        if LAST.load(std::sync::atomic::Ordering::SeqCst) == my {
            // SAFETY: as above, window and number are enough for removing it.
            unsafe {
                let mut d = NotifyIcon::new(hwnd, 0x6732);
                Shell_NotifyIconW(DELETE, &mut d);
            }
        }
    });
    Ok(())
}

// --------------------------------------------------------------------------- console

/// The release build is a window program and has no console of its own. If it is started from one, it writes there;
/// if the output is redirected (`> file.txt`), it stays that way.
pub fn console() {
    #[link(name = "kernel32")]
    extern "system" {
        fn AttachConsole(pid: u32) -> i32;
        fn GetStdHandle(n: u32) -> Handle;
        fn SetStdHandle(n: u32, h: Handle) -> i32;
        fn CreateFileW(name: *const u16, access: u32, share: u32, sec: *mut c_void, mode: u32, flags: u32, template: Handle) -> Handle;
    }
    const OUT: u32 = -11i32 as u32;
    const ERR: u32 = -12i32 as u32;
    // SAFETY: the name ends with a zero; the handle stays open until the program ends.
    unsafe {
        let there = |h: Handle| !h.is_null() && h as isize != -1;
        if there(GetStdHandle(OUT)) || AttachConsole(u32::MAX) == 0 {
            return;
        }
        let h = CreateFileW(wide(std::ffi::OsStr::new("CONOUT$")).as_ptr(), 0xc000_0000, 3, std::ptr::null_mut(), 3, 0, std::ptr::null_mut());
        if there(h) {
            SetStdHandle(OUT, h);
            SetStdHandle(ERR, h);
        }
    }
    println!();
}

// --------------------------------------------------------------------------- second program start

/// Folder through which a second start hands its files to the running program.
fn inbox() -> Option<PathBuf> {
    crate::ff::data_dir().map(|d| d.join("oeffnen"))
}

/// true = no other instance is running yet, this one takes files from further starts from now on.
pub fn first_instance() -> bool {
    let name = wide(std::ffi::OsStr::new("Local\\GPU2Pass-Open-running"));
    // SAFETY: the name ends with a zero. The handle stays open on purpose until the program ends.
    let h = unsafe { CreateMutexW(std::ptr::null_mut(), 0, name.as_ptr()) };
    let exists = std::io::Error::last_os_error().raw_os_error() == Some(183);
    if !h.is_null() && exists {
        unsafe { CloseHandle(h) };
    }
    let first = !h.is_null() && !exists;
    if first {
        if let Some(d) = inbox() {
            let _ = std::fs::remove_dir_all(d); // leftovers of an earlier run
        }
    }
    first
}

/// Hand files to the program that is already running. false = didn't work, then start normally.
pub fn hand_over(paths: &[String]) -> bool {
    let Some(dir) = inbox() else { return false };
    let Ok(text) = serde_json::to_string(paths) else { return false };
    let name = format!("{}-{}", std::process::id(), std::time::UNIX_EPOCH.elapsed().map_or(0, |t| t.as_nanos()));
    let tmp = dir.join(format!("{name}.tmp"));
    unsafe { AllowSetForegroundWindow(u32::MAX) }; // the running window may bring itself to the front
    std::fs::create_dir_all(&dir).is_ok() && std::fs::write(&tmp, text).is_ok() && std::fs::rename(&tmp, dir.join(format!("{name}.json"))).is_ok()
}

/// Fetches what further program starts have left (in the order they arrived).
pub fn take_handed_over() -> Vec<String> {
    let Some(dir) = inbox() else { return Vec::new() };
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut files: Vec<(Option<std::time::SystemTime>, PathBuf)> = rd
        .flatten()
        .filter(|f| f.path().extension().is_some_and(|e| e == "json"))
        .map(|f| (f.metadata().and_then(|m| m.modified()).ok(), f.path()))
        .collect();
    files.sort();
    let mut out = Vec::new();
    for (_, f) in files {
        if let Ok(text) = std::fs::read_to_string(&f) {
            out.extend(serde_json::from_str::<Vec<String>>(&text).unwrap_or_default());
        }
        let _ = std::fs::remove_file(f);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipboard_uses_the_format_of_explorer() {
        let d = drop_files(&[PathBuf::from("C:\\ü"), PathBuf::from("D:\\b")]);
        assert_eq!((d.len(), d[0], d[16]), (20 + 2 * (5 + 5 + 1), 20, 1));
        let w: Vec<u16> = d[20..].chunks(2).map(|x| u16::from_le_bytes([x[0], x[1]])).collect();
        assert_eq!(String::from_utf16(&w).unwrap(), "C:\\ü\0D:\\b\0\0");
        assert!(copy_files(0, &[]).is_err() && copy_files(0, &[PathBuf::from("gibt-es-nicht")]).is_err());
    }

    /// Read back what `drop_files` builds, without touching the clipboard of the user: long paths and umlauts, too.
    #[test]
    fn file_list_can_be_read_back() {
        let l = vec![PathBuf::from("C:\\ü ö.mp4"), PathBuf::from(format!("D:\\{}\\b.mkv", "x".repeat(300)))];
        let mem = copy_to_global(&drop_files(&l)).unwrap();
        assert_eq!(read_drop(mem), l);
        // SAFETY: created here, nobody else has it.
        unsafe { GlobalFree(mem) };
    }

    /// What arrives at the other program when dragging: exactly the file list as when copying.
    #[test]
    fn dragged_files_are_in_the_data_object() {
        #[link(name = "ole32")]
        extern "system" {
            fn OleInitialize(x: *mut c_void) -> i32;
        }
        let d = std::env::temp_dir().join(format!("g2p-ziehen-{}", std::process::id()));
        let paths = [d.join("a").join("eins ü.mp4"), d.join("zwei.mkv")];
        std::fs::create_dir_all(d.join("a")).unwrap();
        for p in &paths {
            std::fs::write(p, "x").unwrap();
        }
        unsafe { OleInitialize(std::ptr::null_mut()) };
        let o = DataObject::new(&paths).unwrap();
        let mut m = Medium { kind: 0, mem: std::ptr::null_mut(), owner: std::ptr::null_mut() };
        let expected = drop_files(&paths);
        let actual = unsafe {
            let get: extern "system" fn(*mut c_void, *const Format, *mut Medium) -> i32 = std::mem::transmute(o.method(3));
            assert_eq!(get(o.0, &FILE_LIST, &mut m), 0);
            let actual = std::slice::from_raw_parts(GlobalLock(m.mem).cast::<u8>(), expected.len()).to_vec();
            GlobalUnlock(m.mem);
            actual
        };
        assert_eq!((std::mem::size_of::<Format>(), std::mem::size_of::<Medium>()), (32, 24));
        assert_eq!(actual, expected);
        assert!(DataObject::new(&[d.join("gibt es nicht.mp4")]).is_none());
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Only staying awake, never the sleeping itself. The system query of Windows says what applies right now.
    #[test]
    fn keep_awake_reaches_windows() {
        #[link(name = "powrprof")]
        extern "system" {
            fn CallNtPowerInformation(level: i32, i: *const c_void, il: u32, o: *mut c_void, ol: u32) -> i32;
        }
        let in_force = || {
            let mut v = 0u32;
            assert_eq!(unsafe { CallNtPowerInformation(16, std::ptr::null(), 0, (&mut v as *mut u32).cast(), 4) }, 0);
            v & 1 != 0 // ES_SYSTEM_REQUIRED
        };
        assert_eq!(std::mem::size_of::<Reason>(), 32);
        keep_awake(true).unwrap();
        assert!(in_force());
        keep_awake(true).unwrap();
        keep_awake(false).unwrap();
        keep_awake(false).unwrap();
        sleep_possible();
    }

    #[test]
    fn job_limits_size() {
        assert_eq!(std::mem::size_of::<JobLimits>(), 144);
    }

    #[test]
    fn free_space_even_for_folders_that_do_not_exist_yet() {
        let p = std::env::temp_dir().join("gibt es nicht").join("a").join("b.mkv");
        assert!(free_space(&p).unwrap() > 0);
    }

    #[test]
    fn text_is_never_cut_inside_a_character() {
        let mut b = [7u16; 5];
        put(&mut b, "abc😀");
        assert_eq!(b, [97, 98, 99, 0, 0]);
        assert_eq!(std::mem::size_of::<NotifyIcon>(), 976); // as large as NOTIFYICONDATAW in the header file of Windows
    }

    #[test]
    fn hard_link_counts() {
        let d = std::env::temp_dir().join(format!("g2p-link-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("a"), "x").unwrap();
        assert_eq!(link_count(&d.join("a")), Some(1));
        std::fs::hard_link(d.join("a"), d.join("b")).unwrap();
        assert_eq!(link_count(&d.join("a")), Some(2));
        std::fs::remove_dir_all(d).unwrap();
    }
}
