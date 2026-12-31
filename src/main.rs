// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass - Fenster-Programm rund um gpu2pass: schneiden (mit/ohne Encoden) und Videos auf der Grafikkarte verkleinern.
// Aufbau: ff.rs (ffmpeg starten/untersuchen) · jobs.rs (Auftraege, Schneiden, einfaches Encoden, Vorschau)
//         smart.rs + smart/ (die Engine, siehe docs/ENGINE.md) · vorlauf.rs, voraus.rs (naechste Dateien schon anfangen)
//         mediathek.rs (Bereich "Mediathek") · liste.rs (Helfer der Warteschlange) · module.rs (Andockstelle dafuer)
//         target_size.rs (Bereich "Wunschgröße", --max-mb) · watch.rs (Ordner beobachten)
//         bench.rs (area "Prüfstand") · credit.rs (entry in the details of finished videos)
//         karte.rs (Grafikspeicher) · win.rs (Windows-Aufrufe) · ui/ (Oberflaeche, wird in die .exe eingebaut)
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bench;
mod credit;
mod ff;
mod filter;
mod gang;
mod gelesen;
mod jobs;
mod karte;
mod kurz;
mod liste;
mod media;
mod mediathek;
mod module;
mod mehr;
mod smart;
mod sprache;
mod target_size;
mod verzeichnis;
mod voraus;
mod vorlauf;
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
    /// Pause gilt auch zwischen zwei Auftraegen (die Oberflaeche reicht sie einzeln herein)
    paused: AtomicBool,
    /// Dateien vom Programmstart, bis die Oberflaeche sie abholt; None = abgeholt, ab dann per Ereignis
    startup: Mutex<Option<Vec<String>>>,
}

impl AppState {
    fn tools(&self) -> Result<Tools, String> {
        self.tools.lock().unwrap().clone().ok_or_else(|| "ffmpeg wurde noch nicht gefunden.".to_string())
    }
}

/// ffmpeg suchen (optional in einem bestimmten Ordner) und melden, was es kann.
#[tauri::command(async)]
fn init_tools(state: State<AppState>, dir: Option<String>) -> Result<Tools, String> {
    let t = ff::find_tools(dir.as_deref())?;
    *state.tools.lock().unwrap() = Some(t.clone());
    Ok(t)
}

#[tauri::command(async)]
fn probe(state: State<AppState>, path: String) -> Result<Value, String> {
    let (tools, p) = (state.tools()?, Path::new(&path));
    // Was schon einmal gelesen wurde, braucht kein eigenes ffprobe mehr, auch nicht nach einem Neustart: Bei Hunderten Dateien ist das der
    // größte Teil der Wartezeit, vor allem über eine NAS
    match p.metadata() {
        Ok(m) => gelesen::info(&tools, p, &m),
        Err(_) => Ok(json!(ff::probe(&tools, None, p)?)), // nennt den Grund
    }
}

/// Zeiten aller Keyframes (Sekunden ab Dateianfang) - dort kann ohne Encoden geschnitten werden.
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
    ohne_ablage(ff::expand_paths(&paths, recursive.unwrap_or(false)))
}

/// Gesicherte Originale gehoeren nicht in die Liste, wenn ein ganzer Ordner kommt. Einzeln ausgewaehlt gehen sie.
pub(crate) fn ohne_ablage(l: Vec<ff::Found>) -> Vec<ff::Found> {
    use liste::originale::in_ablage;
    l.into_iter().filter(|f| f.root.is_empty() || in_ablage(Path::new(&f.root)) || !in_ablage(Path::new(&f.path))).collect()
}

/// Hauptfenster zeigen und nach vorn holen, auch wenn es neben der Uhr versteckt oder in der Taskleiste ist.
pub(crate) fn vorholen() {
    if let Some(w) = APP.get().and_then(|a| a.get_webview_window("main")) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

pub(crate) fn beenden() {
    if let Some(a) = APP.get() {
        a.exit(0);
    }
}

static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
/// „Beim Schliessen neben die Uhr verkleinern“
static VERSTECKEN: AtomicBool = AtomicBool::new(false);
/// Eingestellte Groesse der Oberflaeche in Prozent
static GROESSE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(100);

#[tauri::command]
fn verstecken(an: bool) {
    VERSTECKEN.store(an, Ordering::SeqCst);
}

/// Mindestmasse des Fensters: die Oberflaeche braucht 1024 x 600, vergroessert entsprechend mehr, aber nie mehr als der Bildschirm hat.
fn mindestgroesse(w: &tauri::WebviewWindow) -> tauri::Result<tauri::PhysicalSize<u32>> {
    let f = GROESSE.load(Ordering::SeqCst) as f64 / 100.0 * w.scale_factor()?;
    let frei = w.current_monitor()?.map_or(tauri::PhysicalSize::new(u32::MAX, u32::MAX), |m| m.work_area().size);
    Ok(tauri::PhysicalSize::new(((1024.0 * f) as u32).min(frei.width), ((600.0 * f) as u32).min(frei.height)))
}

/// Schrift und Bedienung groesser oder kleiner, wie der Zoom im Browser.
#[tauri::command(async)]
fn groesse(window: tauri::WebviewWindow, prozent: f64) -> Result<(), String> {
    let p = if prozent.is_finite() { prozent.clamp(80.0, 175.0) } else { 100.0 };
    GROESSE.store(p.round() as u32, Ordering::SeqCst);
    let run = || -> tauri::Result<()> {
        window.set_zoom(p / 100.0)?;
        window.set_min_size(Some(mindestgroesse(&window)?))
    };
    run().map_err(|e| e.to_string())
}

/// Genau das Bild zur Zeit `t` als BMP (volle Aufloesung, zwischengespeichert) - fuer den Vergleich.
#[tauri::command(async)]
fn frame(state: State<AppState>, path: String, t: f64, fps: f64) -> Result<String, String> {
    let out = jobs::frame_cached(&state.tools()?, &Ctx::default(), Path::new(&path), t, fps)?;
    Ok(out.to_string_lossy().into_owned())
}

/// Zeit des letzten Videobildes - der Vergleich endet dort und nicht erst am Ende des Tons.
#[tauri::command(async)]
fn video_end(state: State<AppState>, path: String) -> Result<f64, String> {
    jobs::video_end(&state.tools()?, &Ctx::default(), Path::new(&path))
}

/// Standbild speichern: das Bild zur Zeit `t` nach `out` (.png, .jpg oder .bmp).
#[tauri::command(async)]
fn save_frame(state: State<AppState>, path: String, t: f64, fps: f64, out: String) -> Result<(), String> {
    jobs::save_frame(&state.tools()?, &Ctx::default(), Path::new(&path), t, fps, Path::new(&out))
}

/// Original in den Papierkorb (`permanent`: endgueltig loeschen), die neue Datei bekommt seinen Namen. Gibt den neuen
/// Pfad zurueck. Ersetzt, aber das alte war nicht loeschbar: Fehler mit beiden Pfaden, damit niemand "geloescht" liest.
#[tauri::command(async)]
fn replace_original(orig: String, new: String, permanent: Option<bool>) -> Result<String, String> {
    let (at, left) = jobs::replace_original(Path::new(&orig), Path::new(&new), permanent.unwrap_or(false))?;
    let at = at.to_string_lossy().into_owned();
    match left {
        Some(why) => Err(format!("{why} Die neue Datei liegt unter {at}.")),
        None => Ok(at),
    }
}

/// Dateien in die Zwischenablage legen wie "Kopieren" im Explorer, z. B. zum Einfuegen in Discord.
#[tauri::command]
fn copy_files(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    win::copy_files(hwnd.0 as isize, &paths.iter().map(std::path::PathBuf::from).collect::<Vec<_>>())
}

/// Fertige Dateien mit der Maus herausziehen. Laeuft im Haupt-Thread, aber erst nach dieser Antwort: Windows haelt ihn beim Ziehen fest.
#[tauri::command(async)]
fn drag_files(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<bool, String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let (tx, rx) = std::sync::mpsc::channel();
    let paths: Vec<_> = paths.into_iter().map(std::path::PathBuf::from).collect();
    window.run_on_main_thread(move || drop(tx.send(win::drag_files(hwnd, &paths)))).map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}

/// Kleines Fenster (nur Fortschritt): merkt sich Lage und Groesse und stellt sie beim Zurueckgehen wieder her.
#[tauri::command(async)]
fn klein(window: tauri::WebviewWindow, an: bool, vorn: bool) -> Result<(), String> {
    use tauri::{LogicalSize, PhysicalPosition, PhysicalSize};
    type Lage = (PhysicalPosition<i32>, PhysicalSize<u32>, bool);
    static VORHER: Mutex<Option<Lage>> = Mutex::new(None);
    let mut vorher = VORHER.lock().unwrap();
    let mut run = || -> tauri::Result<()> {
        window.set_always_on_top(an && vorn)?;
        if an == vorher.is_some() {
            return Ok(());
        }
        if an {
            let gross = window.is_maximized()?;
            window.unmaximize()?;
            *vorher = Some((window.outer_position()?, window.inner_size()?, gross));
            let f = GROESSE.load(Ordering::SeqCst) as f64 / 100.0;
            window.set_min_size(Some(LogicalSize::new(360.0 * f, 104.0 * f)))?;
            window.set_size(LogicalSize::new(430.0 * f, 116.0 * f))?;
            if let Some(m) = window.current_monitor()? {
                let (frei, w) = (m.work_area(), window.outer_size()?);
                window.set_position(PhysicalPosition::new(frei.position.x + frei.size.width as i32 - w.width as i32 - 12, frei.position.y + frei.size.height as i32 - w.height as i32 - 12))?;
            }
        } else if let Some((lage, groesse, gross)) = vorher.take() {
            window.set_min_size(Some(mindestgroesse(&window)?))?;
            window.set_size(groesse)?;
            window.set_position(lage)?;
            if gross {
                window.maximize()?;
            }
        }
        Ok(())
    };
    run().map_err(|e| e.to_string())
}

/// "Im Hintergrund arbeiten": gilt fuer alle ffmpeg-Aufrufe, die danach starten.
#[tauri::command]
fn set_low_priority(on: bool) {
    ff::LOW_PRIORITY.store(on, std::sync::atomic::Ordering::Relaxed);
}

/// Ordner fuer Probe-Encodes (wird beim naechsten Programmstart geleert).
#[tauri::command]
fn probe_dir() -> Result<String, String> {
    let d = jobs::probe_dir();
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d.to_string_lossy().into_owned())
}

/// Nach der Warteschlange: "shutdown" (PC in 60 s aus), "abort" (das wieder abblasen), "sleep", "hibernate" (sofort, gewartet
/// wird in der Oberflaeche), "exit" (Programm beenden). Testbauten tun nur so: beim Pruefen darf der PC nie wirklich ausgehen.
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
        "sleep" | "hibernate" => win::schlafen(kind == "hibernate"),
        "shutdown" => shutdown(&["/s", "/t", "60", "/c", text.as_deref().unwrap_or("GPU2Pass ist fertig - der PC wird heruntergefahren.")]),
        "abort" => shutdown(&["/a"]),
        "exit" => {
            app.exit(0);
            Ok(())
        }
        other => Err(format!("Unbekannte Aktion: {other}")),
    }
}

/// Fortschritt im Taskleisten-Symbol: 0..1, negativ = aus; `error` faerbt den Balken rot.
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

/// Datei im Explorer zeigen. Der Pfad muss selbst in Anfuehrungszeichen stehen, sonst scheitern Leerzeichen und Kommas.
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

/// Neuer Lauf fuer eine Vorschau-Aufgabe; der vorige wird abgebrochen (es zaehlt nur die zuletzt angeklickte Datei).
fn latest(slot: &Mutex<Option<Arc<Ctx>>>) -> Arc<Ctx> {
    let ctx = Arc::new(Ctx::default());
    if let Some(old) = slot.lock().unwrap().replace(ctx.clone()) {
        old.cancel();
    }
    ctx
}

/// Schwarze Raender suchen; None = keine.
#[tauri::command(async)]
fn detect_crop(state: State<AppState>, path: String) -> Result<Option<filter::Crop>, String> {
    media::detect_crop(&state.tools()?, &Ctx::default(), Path::new(&path))
}

/// Tonkurve: etwa 2000 Werte von 0 bis 1.
#[tauri::command(async)]
fn waveform(state: State<AppState>, path: String) -> Result<Vec<f32>, String> {
    media::waveform(&state.tools()?, &latest(&state.wave), Path::new(&path))
}

/// `n` kleine Bilder ueber die Datei verteilt.
#[tauri::command(async)]
fn thumbs(state: State<AppState>, path: String, n: usize) -> Result<Vec<String>, String> {
    // Einzelne Bilder fuer Liste und Startseite duerfen nebeneinander entstehen, bei Bilderreihen zaehlt nur die letzte
    let ctx = if n == 1 { Arc::new(Ctx::default()) } else { latest(&state.thumbs) };
    let v = media::thumbs(&state.tools()?, &ctx, Path::new(&path), n)?;
    Ok(v.iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

/// Ordner beobachten (leere Liste = aus); neue fertige Videos kommen als Ereignis "watch-found", nicht erreichbare Ordner als "watch-weg".
#[tauri::command]
fn watch_set(app: AppHandle, dirs: Vec<watch::Ordner>) {
    let ablage = ff::data_dir().map(|d| d.join("watched.json"));
    watch::set(dirs, ablage, move |m| {
        let _ = match m {
            watch::Meldung::Neu(l) => app.emit("watch-found", l),
            watch::Meldung::Weg(l) => app.emit("watch-weg", l),
        };
    });
}

/// Dateien, mit denen das Programm gestartet wurde. Spaetere kommen als Ereignis "open-paths".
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
    mehr::save_image(Path::new(&path), &data)
}

#[tauri::command(async)]
fn open_page(what: String) -> Result<(), String> {
    mehr::open_page(&what)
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

/// Kleine Vorschau-Kopie bauen, wenn das Fenster die Datei nicht selbst abspielen kann.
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

type Arbeit = Box<dyn FnOnce(&Tools, &Ctx, &dyn Sink) -> Result<JobResult, String> + Send>;

/// Arbeitet die Liste der Auftraege nacheinander ab (im Hintergrund); das Fenster bekommt Ereignisse.
#[tauri::command]
fn start_queue(app: AppHandle, state: State<AppState>, jobs: Vec<Job>) -> Result<(), String> {
    let work = jobs.into_iter().map(|j| (j.id.clone(), Box::new(move |t: &Tools, c: &Ctx, s: &dyn Sink| vorlauf::fuehre_aus(t, c, &j, s)) as Arbeit));
    run_queue(app, state, work.collect())
}

/// Das nächste Video der Liste schon lesen, während das laufende encodiert.
#[tauri::command]
fn lies_voraus(state: State<AppState>, path: String) -> Result<(), String> {
    let p = std::path::absolute(&path).map_err(|e| e.to_string())?; // so vergleicht der Auftrag sie auch
    voraus::beginne(&state.tools()?, &p);
    Ok(())
}

/// Diese Aufträge kommen nach dem laufenden dran. Die ersten davon fangen schon an, sobald auf der Karte etwas frei ist.
/// Ohne `laufend` hat der Nutzer noch nicht auf Start gedrückt, mit leerer Liste kommt nichts mehr.
#[tauri::command(async)]
fn plane_voraus(state: State<AppState>, laufend: Option<Job>, naechste: Vec<Job>) -> Result<(), String> {
    vorlauf::plane(&state.tools()?, laufend.as_ref(), &naechste);
    Ok(())
}

/// Einen Auftrag eines Moduls (siehe module.rs) starten; gleiche Ereignisse, Pause und Abbruch wie sonst.
#[tauri::command]
fn start_extra(app: AppHandle, state: State<AppState>, id: String, art: String, ausgabe: String, plan: Value) -> Result<(), String> {
    vorlauf::halt();
    let work: Arbeit = Box::new(move |t, c, s| module::auftrag(&art, t, c, Path::new(&ausgabe), &plan, s));
    run_queue(app, state, vec![(id, work)])
}

/// Kurze Anfrage an ein Modul (siehe module.rs).
#[tauri::command(async)]
fn modul(app: AppHandle, state: State<AppState>, modul: String, befehl: String, angaben: Option<Value>) -> Result<Value, String> {
    let melden: module::Melder = Arc::new(move |name, wert| {
        if !CLOSING.load(Ordering::SeqCst) {
            let _ = app.emit(name, wert);
        }
    });
    module::befehl(&module::Api::new(state.tools().ok(), melden), &modul, &befehl, &angaben.unwrap_or(Value::Null))
}

fn run_queue(app: AppHandle, state: State<AppState>, work: Vec<(String, Arbeit)>) -> Result<(), String> {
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
            // Ein Programmfehler in einem Auftrag darf die Warteschlange nicht fuer immer blockieren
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
    voraus::halt();
    vorlauf::halt();
    state.paused.store(false, Ordering::SeqCst);
    let ctx = state.queue.lock().unwrap().clone();
    if let Some(c) = ctx {
        c.cancel();
    }
}

/// Alles anhalten (auch die Grafikkarten-Helfer) bzw. weitermachen.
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

/// Testmodus ohne Fenster:  gpu2pass.exe --cli auftrag.json [--pause nach_s dauer_s] [--abbruch nach_s]
/// (Auftrag wie ihn die Oberflaeche schickt)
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

/// Testmodus fuer einzelne Befehle:  gpu2pass.exe --befehl name angaben.json   (Angaben wie bei invoke in der Oberflaeche)
fn cli_command(name: &str, file: Option<&String>) -> i32 {
    let run = || -> Result<Value, String> {
        let a: Value = match file {
            Some(f) => read_json(f)?,
            None => Value::Null,
        };
        if let Some((modul, befehl)) = name.split_once('.') {
            let api = module::Api::new(ff::find_tools(None).ok(), Arc::new(|name, wert| println!("{name} {wert}")));
            return module::befehl(&api, modul, befehl, &a);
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

/// Das Fenster startet mit 1400x880. Auf kleinen oder stark vergroesserten Bildschirmen (1080p bei 150 %) laege „Start“ sonst unter der Taskleiste.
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
    if let Some(ende) = liste::befehlszeile::versuche(&args) {
        std::process::exit(ende);
    }
    if args.len() >= 3 && args[1] == "--befehl" {
        std::process::exit(cli_command(&args[2], args.get(3)));
    }
    // Tragbare Fassung: Auch Einstellungen, Profile und Liste (Daten des Fensters) bleiben im Ordner des Programms
    if let Some(d) = ff::portable().and(ff::data_dir()) {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", d.join("window"));
    }
    // „Mit GPU2Pass oeffnen“: laeuft schon ein Fenster, bekommt das die Dateien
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
        jobs::clean_proxies(); // ein zweites Fenster darf dem ersten nicht Standbilder und Proben wegnehmen
    }
    liste::lauf::AN.store(true, Ordering::Relaxed);
    let state = AppState { startup: Mutex::new(Some(files)), ..Default::default() };
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(sprache::plugin())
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
                if VERSTECKEN.load(Ordering::SeqCst) && liste::symbol::da() =>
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

/// Das Fenster ist weg oder das Programm endet: ab jetzt keine Ereignisse mehr schicken.
static CLOSING: AtomicBool = AtomicBool::new(false);

/// Laufende ffmpeg-Prozesse nicht verwaist weiterlaufen lassen und halbfertige Dateien wegraeumen.
fn shut_down(app: &AppHandle) {
    CLOSING.store(true, Ordering::SeqCst);
    module::ende();
    let state = app.state::<AppState>();
    for slot in [&state.queue, &state.proxy, &state.wave, &state.thumbs] {
        let ctx = slot.lock().unwrap().clone();
        if let Some(c) = ctx {
            c.cancel();
        }
    }
    vorlauf::schluss(Duration::from_secs(4));
    // hoechstens 5 s warten, bis der Auftrag aufgeraeumt hat
    for _ in 0..50 {
        if state.queue.lock().unwrap().is_none() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Ein weiterer Programmstart hat Dateien abgegeben: ans Fenster weiterreichen und es nach vorn holen.
fn opened(app: &AppHandle, files: Vec<String>) {
    let state = app.state::<AppState>();
    let mut startup = state.startup.lock().unwrap();
    match startup.as_mut() {
        Some(v) => v.extend(files), // Oberflaeche ist noch nicht so weit
        None => {
            let _ = app.emit("open-paths", files);
        }
    }
    drop(startup);
    vorholen();
}
