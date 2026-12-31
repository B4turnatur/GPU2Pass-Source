// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass Open: window around the engine, for cutting (with or without encoding) and shrinking videos on the graphics card.
// Layout: ff.rs (start ffmpeg, examine files) · jobs.rs (jobs, cutting, simple encodes, previews)
//         smart.rs + smart/ (the engine, see docs/ENGINE.md) · head_start.rs, read_ahead.rs (already begin with the next files)
//         library.rs (area "Library") · queue.rs (helpers of the queue) · module.rs (where these dock on)
//         target_size.rs (area "Target size", --max-mb) · watch.rs (watched folders)
//         bench.rs (area "Test bench") · credit.rs (entry in the details of finished videos)
//         gpu.rs (graphics memory) · win.rs (calls to Windows) · language.rs · ui/ (the window, built into the .exe)
// Commands and events are the interface to ui/. Some of their names and arguments are German, they have to stay as the window sends them.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bench;
mod credit;
mod ff;
mod filter;
mod walk;
mod probe_cache;
mod jobs;
mod gpu;
mod quick_run;
mod queue;
mod media;
mod library;
mod module;
mod misc;
mod smart;
mod language;
mod target_size;
mod frame_index;
mod read_ahead;
mod head_start;
mod watch;
mod win;

use ff::{Ctx, Tools};
use jobs::{Job, JobResult, Sink};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
struct AppState {
    tools: Mutex<Option<Tools>>,
    queue: Mutex<Option<Arc<Ctx>>>,
    proxy: Mutex<Option<Arc<Ctx>>>,
    wave: Mutex<Option<Arc<Ctx>>>,
    thumbs: Mutex<Option<Arc<Ctx>>>,
    /// Pause also applies between two jobs (the UI hands them in one by one)
    paused: AtomicBool,
    /// Files from the program start until the UI fetches them; None = fetched, from then on by event
    startup: Mutex<Option<Vec<String>>>,
}

impl AppState {
    fn tools(&self) -> Result<Tools, String> {
        self.tools.lock().unwrap().clone().ok_or_else(|| "ffmpeg wurde noch nicht gefunden.".to_string())
    }
}

/// Look for ffmpeg (optionally in a certain folder) and report what it can do.
#[tauri::command(async)]
fn init_tools(state: State<AppState>, dir: Option<String>) -> Result<Tools, String> {
    let t = ff::find_tools(dir.as_deref())?;
    *state.tools.lock().unwrap() = Some(t.clone());
    Ok(t)
}

#[tauri::command(async)]
fn probe(state: State<AppState>, path: String) -> Result<Value, String> {
    let (tools, p) = (state.tools()?, Path::new(&path));
    // What was read once doesn't need its own ffprobe any more, not even after a restart: with hundreds of files that is most of the waiting, above
    // all over a NAS
    match p.metadata() {
        Ok(m) => probe_cache::info(&tools, p, &m),
        Err(_) => Ok(json!(ff::probe(&tools, None, p)?)), // says why
    }
}

/// Times of all key frames (seconds from the start of the file): there it can be cut without encoding.
#[tauri::command(async)]
fn keyframes(state: State<AppState>, path: String) -> Result<Vec<f64>, String> {
    let tools = state.tools()?;
    let info = ff::probe(&tools, None, Path::new(&path))?;
    let packets = ff::read_packets(&tools, None, Path::new(&path))?;
    let t0 = packets.first().map(|p| p.pts.min(info.start)).unwrap_or(0.0);
    Ok(packets.iter().filter(|p| p.key).map(|p| p.pts - t0).collect())
}

#[tauri::command(async)]
fn expand_paths(paths: Vec<String>, recursive: Option<bool>) -> Vec<ff::Found> {
    without_backups(ff::expand_paths(&paths, recursive.unwrap_or(false)))
}

/// Backed-up originals don't belong in the list when a whole folder comes in. Chosen one by one they do.
pub(crate) fn without_backups(l: Vec<ff::Found>) -> Vec<ff::Found> {
    use queue::originals::in_backup_folder;
    l.into_iter().filter(|f| f.root.is_empty() || in_backup_folder(Path::new(&f.root)) || !in_backup_folder(Path::new(&f.path))).collect()
}

/// Show the main window and bring it to the front, even if it is hidden next to the clock or minimised.
pub(crate) fn bring_to_front() {
    if let Some(w) = APP.get().and_then(|a| a.get_webview_window("main")) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

pub(crate) fn quit() {
    if let Some(a) = APP.get() {
        a.exit(0);
    }
}

static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
/// Setting "Beim Schließen neben die Uhr verkleinern" (closing hides the window next to the clock)
static HIDE: AtomicBool = AtomicBool::new(false);
/// Size of the UI in percent, as set
static UI_SIZE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(100);

#[tauri::command]
fn verstecken(an: bool) {
    HIDE.store(an, Ordering::SeqCst);
}

/// Minimum size of the window: the UI needs 1024 x 600, more when enlarged, but never more than the screen has.
fn min_window_size(w: &tauri::WebviewWindow) -> tauri::Result<tauri::PhysicalSize<u32>> {
    let f = UI_SIZE.load(Ordering::SeqCst) as f64 / 100.0 * w.scale_factor()?;
    let free = w.current_monitor()?.map_or(tauri::PhysicalSize::new(u32::MAX, u32::MAX), |m| m.work_area().size);
    Ok(tauri::PhysicalSize::new(((1024.0 * f) as u32).min(free.width), ((600.0 * f) as u32).min(free.height)))
}

/// Text and controls larger or smaller, like the zoom in a browser. (`groesse` = size)
#[tauri::command(async)]
fn groesse(window: tauri::WebviewWindow, prozent: f64) -> Result<(), String> {
    let p = if prozent.is_finite() { prozent.clamp(80.0, 175.0) } else { 100.0 };
    UI_SIZE.store(p.round() as u32, Ordering::SeqCst);
    let run = || -> tauri::Result<()> {
        window.set_zoom(p / 100.0)?;
        window.set_min_size(Some(min_window_size(&window)?))
    };
    run().map_err(|e| e.to_string())
}

/// Exactly the frame at time `t` as BMP (full resolution, cached), for the comparison.
#[tauri::command(async)]
fn frame(state: State<AppState>, path: String, t: f64, fps: f64) -> Result<String, String> {
    let out = jobs::frame_cached(&state.tools()?, &Ctx::default(), Path::new(&path), t, fps)?;
    Ok(out.to_string_lossy().into_owned())
}

/// Time of the last video frame: the comparison ends there and not at the end of the audio.
#[tauri::command(async)]
fn video_end(state: State<AppState>, path: String) -> Result<f64, String> {
    jobs::video_end(&state.tools()?, &Ctx::default(), Path::new(&path))
}

/// Save a still: the frame at time `t` to `out` (.png, .jpg or .bmp).
#[tauri::command(async)]
fn save_frame(state: State<AppState>, path: String, t: f64, fps: f64, out: String) -> Result<(), String> {
    jobs::save_frame(&state.tools()?, &Ctx::default(), Path::new(&path), t, fps, Path::new(&out))
}

/// Original into the recycle bin (`permanent`: delete for good), the new file gets its name. Returns the new path.
/// Replaced, but the old one could not be deleted: error with both paths, so that nobody reads "deleted".
#[tauri::command(async)]
fn replace_original(orig: String, new: String, permanent: Option<bool>) -> Result<String, String> {
    let (at, left) = jobs::replace_original(Path::new(&orig), Path::new(&new), permanent.unwrap_or(false))?;
    let at = at.to_string_lossy().into_owned();
    match left {
        Some(why) => Err(format!("{why} Die neue Datei liegt unter {at}.")),
        None => Ok(at),
    }
}

/// Put files into the clipboard like "Copy" in Explorer, for example to paste them into a chat.
#[tauri::command]
fn copy_files(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    win::copy_files(hwnd.0 as isize, &paths.iter().map(std::path::PathBuf::from).collect::<Vec<_>>())
}

/// Drag finished files out with the mouse. Runs in the main thread, but only after this answer: Windows holds on to it while dragging.
#[tauri::command(async)]
fn drag_files(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<bool, String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let (tx, rx) = std::sync::mpsc::channel();
    let paths: Vec<_> = paths.into_iter().map(std::path::PathBuf::from).collect();
    window.run_on_main_thread(move || drop(tx.send(win::drag_files(hwnd, &paths)))).map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}

/// Small window (progress only, `klein` = small): remembers position and size and restores them when going back.
/// `an` = switch it on, `vorn` = keep it on top.
#[tauri::command(async)]
fn klein(window: tauri::WebviewWindow, an: bool, vorn: bool) -> Result<(), String> {
    use tauri::{LogicalSize, PhysicalPosition, PhysicalSize};
    type Placement = (PhysicalPosition<i32>, PhysicalSize<u32>, bool);
    static BEFORE: Mutex<Option<Placement>> = Mutex::new(None);
    let mut before = BEFORE.lock().unwrap();
    let mut run = || -> tauri::Result<()> {
        window.set_always_on_top(an && vorn)?;
        if an == before.is_some() {
            return Ok(());
        }
        if an {
            let maximised = window.is_maximized()?;
            window.unmaximize()?;
            *before = Some((window.outer_position()?, window.inner_size()?, maximised));
            let f = UI_SIZE.load(Ordering::SeqCst) as f64 / 100.0;
            window.set_min_size(Some(LogicalSize::new(360.0 * f, 104.0 * f)))?;
            window.set_size(LogicalSize::new(430.0 * f, 116.0 * f))?;
            if let Some(m) = window.current_monitor()? {
                let (free, w) = (m.work_area(), window.outer_size()?);
                window.set_position(PhysicalPosition::new(free.position.x + free.size.width as i32 - w.width as i32 - 12, free.position.y + free.size.height as i32 - w.height as i32 - 12))?;
            }
        } else if let Some((position, size, maximised)) = before.take() {
            window.set_min_size(Some(min_window_size(&window)?))?;
            window.set_size(size)?;
            window.set_position(position)?;
            if maximised {
                window.maximize()?;
            }
        }
        Ok(())
    };
    run().map_err(|e| e.to_string())
}

/// "Work in the background": applies to all ffmpeg calls that start afterwards.
#[tauri::command]
fn set_low_priority(on: bool) {
    ff::LOW_PRIORITY.store(on, std::sync::atomic::Ordering::Relaxed);
}

/// Folder for sample encodes (emptied at the next program start).
#[tauri::command]
fn probe_dir() -> Result<String, String> {
    let d = jobs::probe_dir();
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d.to_string_lossy().into_owned())
}

/// After the queue: "shutdown" (PC off in 60 s), "abort" (call that off), "sleep", "hibernate" (right away, the UI does the waiting), "exit" (end the
/// program). Test builds only pretend: the PC must never really go off during a test.
#[tauri::command(async)]
fn finish_action(app: AppHandle, kind: String, text: Option<String>) -> Result<(), String> {
    let shutdown = |args: &[&str]| {
        let mut c = ff::cmd("shutdown");
        c.args(args);
        ff::run(None, c).map(|_| ())
    };
    if cfg!(debug_assertions) && kind != "exit" {
        println!("--{kind}");
        return Ok(());
    }
    match kind.as_str() {
        "sleep" | "hibernate" => win::go_to_sleep(kind == "hibernate"),
        "shutdown" => shutdown(&["/s", "/t", "60", "/c", text.as_deref().unwrap_or("GPU2Pass ist fertig - der PC wird heruntergefahren.")]),
        "abort" => shutdown(&["/a"]),
        "exit" => {
            app.exit(0);
            Ok(())
        }
        other => Err(format!("Unbekannte Aktion: {other}")),
    }
}

/// Progress in the taskbar icon: 0..1, negative = off; `error` turns the bar red.
#[tauri::command]
fn taskbar(window: tauri::WebviewWindow, fraction: f64, error: bool) {
    use tauri::window::{ProgressBarState, ProgressBarStatus};
    let status = if fraction < 0.0 {
        ProgressBarStatus::None
    } else if error {
        ProgressBarStatus::Error
    } else {
        ProgressBarStatus::Normal
    };
    let _ = window.set_progress_bar(ProgressBarState { status: Some(status), progress: Some((fraction.clamp(0.0, 1.0) * 100.0) as u64) });
}

#[tauri::command]
fn file_exists(path: String) -> bool {
    Path::new(&path).exists()
}

/// Show a file in Explorer. The path itself has to be in quotation marks, otherwise spaces and commas fail.
#[tauri::command(async)]
fn reveal(path: String) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("explorer").raw_arg(format!("/select,\"{}\"", path.replace('/', "\\"))).spawn();
}

#[tauri::command(async)]
fn open_file(path: String) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("explorer").raw_arg(format!("\"{}\"", path.replace('/', "\\"))).spawn();
}

/// New run for a preview task; the previous one is cancelled (only the file clicked last counts).
fn latest(slot: &Mutex<Option<Arc<Ctx>>>) -> Arc<Ctx> {
    let ctx = Arc::new(Ctx::default());
    if let Some(old) = slot.lock().unwrap().replace(ctx.clone()) {
        old.cancel();
    }
    ctx
}

/// Look for black borders; None = there are none.
#[tauri::command(async)]
fn detect_crop(state: State<AppState>, path: String) -> Result<Option<filter::Crop>, String> {
    media::detect_crop(&state.tools()?, &Ctx::default(), Path::new(&path))
}

/// Audio curve: about 2000 values from 0 to 1.
#[tauri::command(async)]
fn waveform(state: State<AppState>, path: String) -> Result<Vec<f32>, String> {
    media::waveform(&state.tools()?, &latest(&state.wave), Path::new(&path))
}

/// `n` small pictures spread over the file.
#[tauri::command(async)]
fn thumbs(state: State<AppState>, path: String, n: usize) -> Result<Vec<String>, String> {
    // Single pictures for the list and the start page may be made side by side, of picture series only the last one counts
    let ctx = if n == 1 { Arc::new(Ctx::default()) } else { latest(&state.thumbs) };
    let v = media::thumbs(&state.tools()?, &ctx, Path::new(&path), n)?;
    Ok(v.iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

/// Watch folders (empty list = off); new finished videos arrive as the event "watch-found", folders that can't be reached as "watch-weg".
#[tauri::command]
fn watch_set(app: AppHandle, dirs: Vec<watch::Folder>) {
    let store = ff::data_dir().map(|d| d.join("watched.json"));
    watch::set(dirs, store, move |m| {
        let _ = match m {
            watch::Event::New(l) => app.emit("watch-found", l),
            watch::Event::Away(l) => app.emit("watch-weg", l),
        };
    });
}

/// Files the program was started with. Later ones arrive as the event "open-paths".
#[tauri::command]
fn startup_paths(state: State<AppState>) -> Vec<String> {
    state.startup.lock().unwrap().take().unwrap_or_default()
}

#[tauri::command]
fn notify(window: tauri::WebviewWindow, title: String, body: String) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    win::notify(hwnd.0 as isize, &title, &body)
}

#[tauri::command(async)]
fn free_space(path: String) -> Result<u64, String> {
    win::free_space(Path::new(&path))
}

#[tauri::command(async)]
fn write_text(path: String, text: String) -> Result<(), String> {
    media::write_text(Path::new(&path), &text)
}

#[tauri::command(async)]
fn save_image(path: String, data: String) -> Result<(), String> {
    misc::save_image(Path::new(&path), &data)
}

#[tauri::command(async)]
fn open_page(what: String) -> Result<(), String> {
    misc::open_page(&what)
}

#[tauri::command(async)]
fn read_text(path: String) -> Result<String, String> {
    media::read_text(Path::new(&path))
}

#[derive(Clone, Serialize)]
struct ProxyEvent {
    path: String,
    fraction: f64,
}

/// Build a small preview copy if the window can't play the file itself.
#[tauri::command(async)]
fn make_proxy(app: AppHandle, state: State<AppState>, path: String) -> Result<String, String> {
    let tools = state.tools()?;
    let ctx = latest(&state.proxy);
    let p = path.clone();
    let out = jobs::make_proxy(&tools, &ctx, Path::new(&path), &|f| {
        let _ = app.emit("proxy-progress", ProxyEvent { path: p.clone(), fraction: f });
    })?;
    Ok(out.to_string_lossy().into_owned())
}

#[derive(Clone, Serialize)]
struct ProgressEvent<'a> {
    id: &'a str,
    phase: &'a str,
    fraction: f64,
    detail: &'a str,
}

#[derive(Clone, Serialize)]
struct LogEvent<'a> {
    id: &'a str,
    line: &'a str,
}

#[derive(Clone, Serialize)]
struct DoneEvent {
    id: String,
    ok: bool,
    cancelled: bool,
    error: String,
    result: Option<JobResult>,
}

struct WindowSink {
    app: AppHandle,
    id: String,
}

impl Sink for WindowSink {
    fn progress(&self, phase: &str, fraction: f64, detail: &str) {
        if CLOSING.load(Ordering::SeqCst) {
            return;
        }
        let _ = self.app.emit("job-progress", ProgressEvent { id: &self.id, phase, fraction, detail });
    }
    fn log(&self, line: &str) {
        let _ = self.app.emit("job-log", LogEvent { id: &self.id, line });
    }
}

type Work = Box<dyn FnOnce(&Tools, &Ctx, &dyn Sink) -> Result<JobResult, String> + Send>;

/// Works through the list of jobs one after the other (in the background); the window gets events.
#[tauri::command]
fn start_queue(app: AppHandle, state: State<AppState>, jobs: Vec<Job>) -> Result<(), String> {
    let work = jobs.into_iter().map(|j| (j.id.clone(), Box::new(move |t: &Tools, c: &Ctx, s: &dyn Sink| head_start::execute(t, c, &j, s)) as Work));
    run_queue(app, state, work.collect())
}

/// Already read the next video of the list while the current one is being encoded. (`lies_voraus` = read ahead)
#[tauri::command]
fn lies_voraus(state: State<AppState>, path: String) -> Result<(), String> {
    let p = std::path::absolute(&path).map_err(|e| e.to_string())?; // the job compares it in this form, too
    read_ahead::begin(&state.tools()?, &p);
    Ok(())
}

/// These jobs come after the running one. The first of them already begin as soon as something is free on the card.
/// Without `laufend` (the running one) nobody has pressed Start yet, with an empty list nothing more is coming. (`plane_voraus` = plan ahead)
#[tauri::command(async)]
fn plane_voraus(state: State<AppState>, laufend: Option<Job>, naechste: Vec<Job>) -> Result<(), String> {
    head_start::plan(&state.tools()?, laufend.as_ref(), &naechste);
    Ok(())
}

/// Start a job of a module (see module.rs); same events, pause and cancel as usual. `art` = kind, `ausgabe` = output.
#[tauri::command]
fn start_extra(app: AppHandle, state: State<AppState>, id: String, art: String, ausgabe: String, plan: Value) -> Result<(), String> {
    head_start::halt();
    let work: Work = Box::new(move |t, c, s| module::run(&art, t, c, Path::new(&ausgabe), &plan, s));
    run_queue(app, state, vec![(id, work)])
}

/// Short request to a module (see module.rs): `modul`, `befehl` = command, `angaben` = its arguments.
#[tauri::command(async)]
fn modul(app: AppHandle, state: State<AppState>, modul: String, befehl: String, angaben: Option<Value>) -> Result<Value, String> {
    let emit: module::EventSink = Arc::new(move |name, value| {
        if !CLOSING.load(Ordering::SeqCst) {
            let _ = app.emit(name, value);
        }
    });
    module::command(&module::Api::new(state.tools().ok(), emit), &modul, &befehl, &angaben.unwrap_or(Value::Null))
}

fn run_queue(app: AppHandle, state: State<AppState>, work: Vec<(String, Work)>) -> Result<(), String> {
    let tools = state.tools()?;
    let mut slot = state.queue.lock().unwrap();
    if slot.is_some() {
        return Err("Es läuft schon eine Verarbeitung.".into());
    }
    let ctx = Arc::new(Ctx::default());
    if state.paused.load(Ordering::SeqCst) {
        ctx.pause();
    }
    *slot = Some(ctx.clone());
    std::thread::spawn(move || {
        for (id, job) in work {
            if ctx.cancelled() {
                break;
            }
            let _ = app.emit("job-start", &id);
            let sink = WindowSink { app: app.clone(), id: id.clone() };
            // A bug in one job must not block the queue forever
            let run = std::panic::AssertUnwindSafe(|| job(&tools, &ctx, &sink));
            let res = std::panic::catch_unwind(run).unwrap_or_else(|_| Err("Unerwarteter Programmfehler bei dieser Datei.".into()));
            let cancelled = ctx.cancelled();
            let (error, result) = match res {
                Ok(r) => (String::new(), Some(r)),
                Err(e) => (e, None),
            };
            if !error.is_empty() && !cancelled {
                sink.log(&format!("FEHLER: {error}"));
            }
            if CLOSING.load(Ordering::SeqCst) {
                break;
            }
            let _ = app.emit("job-done", DoneEvent { id: id.clone(), ok: result.is_some(), cancelled, error, result });
        }
        *app.state::<AppState>().queue.lock().unwrap() = None;
        if !CLOSING.load(Ordering::SeqCst) {
            let _ = app.emit("queue-done", ());
        }
    });
    Ok(())
}

#[tauri::command(async)]
fn cancel_queue(state: State<AppState>) {
    read_ahead::halt();
    head_start::halt();
    state.paused.store(false, Ordering::SeqCst);
    let ctx = state.queue.lock().unwrap().clone();
    if let Some(c) = ctx {
        c.cancel();
    }
}

/// Pause everything (the GPU helpers, too) or go on.
#[tauri::command(async)]
fn pause_queue(state: State<AppState>) {
    let slot = state.queue.lock().unwrap();
    state.paused.store(true, Ordering::SeqCst);
    if let Some(c) = slot.as_ref() {
        c.pause();
    }
}

#[tauri::command(async)]
fn resume_queue(state: State<AppState>) {
    let slot = state.queue.lock().unwrap();
    state.paused.store(false, Ordering::SeqCst);
    if let Some(c) = slot.as_ref() {
        c.resume();
    }
}

struct Console;

impl Sink for Console {
    fn progress(&self, phase: &str, fraction: f64, detail: &str) {
        println!("[{:>3.0} %] {phase}  {detail}", fraction.max(0.0) * 100.0);
    }
    fn log(&self, line: &str) {
        println!("{line}");
    }
}

fn read_json(file: &str) -> Result<Value, String> {
    let text = std::fs::read_to_string(file).map_err(|e| format!("{file}: {e}"))?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| format!("{file}: {e}"))
}

/// Test mode without a window:  gpu2pass-open.exe --cli job.json [--pause after_s length_s] [--abbruch after_s]
/// (job as the UI sends it, `--abbruch` cancels)
fn cli(file: &str, opts: &[String]) -> i32 {
    let num = |name: &str, k: usize| -> Option<Duration> {
        let at = opts.iter().position(|o| o == name)?;
        opts.get(at + k)?.parse().ok().map(Duration::from_secs_f64)
    };
    let run = || -> Result<(), String> {
        let text = std::fs::read_to_string(file).map_err(|e| format!("{file}: {e}"))?;
        let job: Job = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| format!("Auftrag unlesbar: {e}"))?;
        let tools = ff::find_tools(None)?;
        println!("gpu2pass {} – ffmpeg: {}", env!("CARGO_PKG_VERSION"), tools.ffmpeg);
        let ctx = Arc::new(Ctx::default());
        if let (Some(after), Some(len)) = (num("--pause", 1), num("--pause", 2)) {
            let c = ctx.clone();
            std::thread::spawn(move || {
                std::thread::sleep(after);
                c.pause();
                println!("angehalten");
                std::thread::sleep(len);
                println!("weiter");
                c.resume();
            });
        }
        if let Some(after) = num("--abbruch", 1) {
            let c = ctx.clone();
            std::thread::spawn(move || {
                std::thread::sleep(after);
                println!("abgebrochen");
                c.cancel();
            });
        }
        let r = jobs::run_job(&tools, &ctx, &job, &Console)?;
        let mut short = r.clone();
        if let Some(s) = short.smart.as_mut() {
            s.scenes.clear();
        }
        println!("ERGEBNIS {}", serde_json::to_string(&short).unwrap_or_default());
        Ok(())
    };
    match run() {
        Ok(()) => 0,
        Err(e) => {
            println!("FEHLER: {e}");
            1
        }
    }
}

/// Test mode for single commands:  gpu2pass-open.exe --befehl name args.json   (arguments as with invoke in the UI)
fn cli_command(name: &str, file: Option<&String>) -> i32 {
    let run = || -> Result<Value, String> {
        let a: Value = match file {
            Some(f) => read_json(f)?,
            None => Value::Null,
        };
        if let Some((modul, befehl)) = name.split_once('.') {
            let api = module::Api::new(ff::find_tools(None).ok(), Arc::new(|name, value| println!("{name} {value}")));
            return module::command(&api, modul, befehl, &a);
        }
        let text = |k: &str| a[k].as_str().unwrap_or_default().to_string();
        let path = text("path");
        let p = Path::new(&path);
        let ctx = Ctx::default();
        let tools = || ff::find_tools(None);
        Ok(match name {
            "init_tools" => json!(tools()?),
            "probe" => json!(ff::probe(&tools()?, None, p)?),
            "expand_paths" => json!(ff::expand_paths(&serde_json::from_value::<Vec<String>>(a["paths"].clone()).unwrap_or_default(), a["recursive"] == true)),
            "video_end" => json!(ff::video_end(&tools()?, None, p)?),
            "waveform" => json!(media::waveform(&tools()?, &ctx, p)?),
            "thumbs" => json!(media::thumbs(&tools()?, &ctx, p, a["n"].as_u64().unwrap_or(10) as usize)?),
            "make_proxy" => json!(jobs::make_proxy(&tools()?, &ctx, p, &|_| {})?),
            "save_frame" => json!(jobs::save_frame(&tools()?, &ctx, p, a["t"].as_f64().unwrap_or(0.0), a["fps"].as_f64().unwrap_or(30.0), Path::new(&text("out")))?),
            "replace_original" => json!(replace_original(text("orig"), text("new"), a["permanent"].as_bool())?),
            "free_space" => json!(win::free_space(p)?),
            "write_text" => json!(media::write_text(p, &text("text"))?),
            "read_text" => json!(media::read_text(p)?),
            other => return Err(format!("Unbekannter Befehl: {other}")),
        })
    };
    match run() {
        Ok(v) => {
            println!("{v}");
            0
        }
        Err(e) => {
            println!("FEHLER: {e}");
            1
        }
    }
}

/// The window starts at 1400x880. On small or strongly scaled screens (1080p at 150 %) "Start" would otherwise be under the taskbar.
fn fit_window(app: &tauri::App) {
    let Some(w) = app.get_webview_window("main") else { return };
    let (Ok(Some(screen)), Ok(size)) = (w.current_monitor(), w.outer_size()) else { return };
    let free = screen.work_area().size;
    if size.width > free.width || size.height > free.height {
        let _ = w.maximize();
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() >= 3 && args[1] == "--cli" {
        std::process::exit(cli(&args[2], &args[3..]));
    }
    if let Some(end) = queue::command_line::try_run(&args) {
        std::process::exit(end);
    }
    if args.len() >= 3 && args[1] == "--befehl" {
        std::process::exit(cli_command(&args[2], args.get(3)));
    }
    // Portable version: settings, profiles and list (data of the window) stay in the folder of the program, too
    if let Some(d) = ff::portable().and(ff::data_dir()) {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", d.join("window"));
    }
    // "Open with GPU2Pass Open": if a window is already running, it gets the files
    let files: Vec<String> = std::env::args_os()
        .skip(1)
        .filter_map(|a| std::path::absolute(a).ok())
        .filter(|p| p.exists())
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let first = win::first_instance();
    if !first && !files.is_empty() && win::hand_over(&files) {
        return;
    }
    if first {
        jobs::clean_proxies(); // a second window must not take stills and samples away from the first
    }
    queue::recovery::ENABLED.store(true, Ordering::Relaxed);
    let state = AppState { startup: Mutex::new(Some(files)), ..Default::default() };
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(language::plugin())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            init_tools, probe, keyframes, expand_paths, file_exists, reveal, open_file, make_proxy, video_end, start_queue, cancel_queue,
            frame, save_frame, replace_original, set_low_priority, probe_dir, finish_action, taskbar, pause_queue, resume_queue, detect_crop,
            waveform, thumbs, watch_set, startup_paths, notify, free_space, write_text, read_text, modul, save_image, open_page, copy_files, drag_files,
            klein, groesse, verstecken, lies_voraus, plane_voraus, start_extra
        ])
        .setup(move |app| {
            let _ = APP.set(app.handle().clone());
            fit_window(app);
            if first {
                let app = app.handle().clone();
                std::thread::spawn(move || loop {
                    std::thread::sleep(Duration::from_millis(400));
                    let files = win::take_handed_over();
                    if !files.is_empty() {
                        opened(&app, files);
                    }
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("GPU2Pass konnte nicht starten")
        .run(|app, event| match event {
            tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { api, .. }, .. }
                if HIDE.load(Ordering::SeqCst) && queue::tray::is_shown() =>
            {
                api.prevent_close();
                if let Some(w) = app.get_webview_window(&label) {
                    let _ = w.hide();
                }
                let _ = app.emit("versteckt", ());
            }
            tauri::RunEvent::WindowEvent { event: tauri::WindowEvent::Destroyed, .. } | tauri::RunEvent::Exit => shut_down(app),
            _ => {}
        });
}

/// The window is gone or the program is ending: send no more events from now on.
static CLOSING: AtomicBool = AtomicBool::new(false);

/// Don't leave running ffmpeg processes orphaned, and clear away half-finished files.
fn shut_down(app: &AppHandle) {
    CLOSING.store(true, Ordering::SeqCst);
    module::end();
    let state = app.state::<AppState>();
    for slot in [&state.queue, &state.proxy, &state.wave, &state.thumbs] {
        let ctx = slot.lock().unwrap().clone();
        if let Some(c) = ctx {
            c.cancel();
        }
    }
    head_start::shut_down(Duration::from_secs(4));
    // wait at most 5 s until the job has cleaned up
    for _ in 0..50 {
        if state.queue.lock().unwrap().is_none() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Another start of the program handed over files: pass them on to the window and bring it to the front.
fn opened(app: &AppHandle, files: Vec<String>) {
    let state = app.state::<AppState>();
    let mut startup = state.startup.lock().unwrap();
    match startup.as_mut() {
        Some(v) => v.extend(files), // the UI isn't ready yet
        None => {
            let _ = app.emit("open-paths", files);
        }
    }
    drop(startup);
    bring_to_front();
}
