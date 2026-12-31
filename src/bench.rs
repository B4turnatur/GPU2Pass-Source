// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Test bench (UI: ui/bench.js): quality series, blind test and graphics card test.
//!  * job { was: "reihe", jobs: [{ id, name, job }] }: finished jobs from the UI, one after the other, each through `jobs::run_job`
//!  * job { was: "karte" }: makes an artificial video and shrinks it with Turbo in all formats and two sizes
//!  * job { was: "vergleichsvideo", … } and the commands `aufbau`, `stuecke`: bench/view.rs · command `bitrate`: bench/bitrate.rs
//!  * command `stand` -> { nr, fertig: [ … ] }: what the last job has finished so far, also after it was cancelled
//!  * command `ordner` -> where the samples of the series are, also after a restart
//!  * command `karte` -> { name, treiber, speicher_gb, version }

mod bitrate;
mod view;

use crate::ff::{self, Ctx, Tools, CANCELLED};
use crate::jobs::{self, Job, JobResult, Sink};
use crate::karte::{self, Watch};
use crate::module::{unbekannt, Api};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

struct Progress {
    nr: u64,
    done: Vec<Value>,
}
static PROGRESS: Mutex<Progress> = Mutex::new(Progress { nr: 0, done: Vec::new() });

fn lock<T>(m: &'static Mutex<T>) -> MutexGuard<'static, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Short requests that are running right now, by name. A new one stops the old one with the same name.
static RUNNING: Mutex<Vec<(String, Arc<Ctx>)>> = Mutex::new(Vec::new());

fn request<T>(name: &str, work: impl FnOnce(&Ctx) -> Result<T, String>) -> Result<T, String> {
    let ctx = Arc::new(Ctx::default());
    {
        let mut l = lock(&RUNNING);
        l.retain(|(n, old)| {
            if n == name {
                old.cancel();
            }
            n != name
        });
        l.push((name.into(), ctx.clone()));
    }
    let r = work(&ctx);
    lock(&RUNNING).retain(|(_, c)| !Arc::ptr_eq(c, &ctx));
    if ctx.cancelled() { Err(CANCELLED.into()) } else { r }
}

/// The program ends.
pub fn ende() {
    lock(&RUNNING).iter().for_each(|(_, c)| c.cancel());
}

fn word(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

fn number(v: &Value) -> f64 {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok())).unwrap_or(0.0)
}

/// Samples of the quality series. The folder for simple samples is emptied at every start, this one only after three days (`clean_proxies`).
fn series_dir() -> PathBuf {
    jobs::proxy_dir().join("series")
}

pub fn befehl(api: &Api, name: &str, a: &Value) -> Result<Value, String> {
    let path = Path::new(word(&a["pfad"]));
    match name {
        "stand" => {
            let p = lock(&PROGRESS);
            Ok(json!({ "nr": p.nr, "fertig": p.done }))
        }
        "karte" => Ok(card()),
        "ordner" => std::fs::create_dir_all(series_dir()).map(|_| json!(series_dir())).map_err(|e| e.to_string()),
        "aufbau" => request("aufbau", |ctx| view::structure(api.tools()?, ctx, path, number(&a["von"]), a["dauer"].as_f64().unwrap_or(10.0))),
        "stuecke" => request("stuecke", |ctx| view::clips(api.tools()?, ctx, a)),
        "bitrate" => request(&format!("bitrate {}", word(&a["fuer"])), |ctx| bitrate::read(api.tools()?, ctx, path)),
        _ => unbekannt(name),
    }
}

pub fn auftrag(tools: &Tools, ctx: &Ctx, ausgabe: &Path, plan: &Value, sink: &dyn Sink) -> Result<JobResult, String> {
    {
        let mut p = lock(&PROGRESS);
        p.nr += 1;
        p.done.clear();
    }
    match word(&plan["was"]) {
        "reihe" => series(tools, ctx, plan, sink),
        "karte" => test_card(tools, ctx, sink),
        "vergleichsvideo" => view::comparison(tools, ctx, plan, ausgabe, sink),
        _ => Err("Unbekannte Prüfung.".into()),
    }
}

/// Maps the progress of one part to the whole job and reads the log along the way.
struct Part<'a> {
    inner: &'a dyn Sink,
    name: String,
    from: f64,
    to: f64,
    turbo: std::sync::atomic::AtomicBool,
}

impl<'a> Part<'a> {
    fn new(inner: &'a dyn Sink, name: String, from: f64, to: f64) -> Self {
        Part { inner, name, from, to, turbo: false.into() }
    }
    /// Did Turbo run? It says "Turbo: 9 Stücke, …" in the log when it starts.
    fn turbo(&self) -> bool {
        self.turbo.load(std::sync::atomic::Ordering::Relaxed)
    }
}

impl Sink for Part<'_> {
    fn progress(&self, phase: &str, fraction: f64, detail: &str) {
        self.inner.progress(&format!("{} · {phase}", self.name), self.from + (self.to - self.from) * fraction.clamp(0.0, 1.0), detail);
    }
    fn log(&self, line: &str) {
        if line.starts_with("Turbo: ") {
            self.turbo.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        self.inner.log(&format!("{} · {line}", self.name));
    }
}

// --------------------------------------------------------------------------- quality series

/// Deletes the samples of earlier series, otherwise only the next start of the program would.
fn clean_up(dir: &Path) {
    for f in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if f.file_name().to_string_lossy().starts_with("series_") && f.path().is_file() {
            let _ = std::fs::remove_file(f.path());
        }
    }
}

fn series(tools: &Tools, ctx: &Ctx, plan: &Value, sink: &dyn Sink) -> Result<JobResult, String> {
    let mut list = Vec::new();
    for e in plan["jobs"].as_array().into_iter().flatten() {
        let job: Job = serde_json::from_value(e["job"].clone()).map_err(|x| format!("Der Auftrag ist unvollständig: {x}"))?;
        // A series only writes samples. Anything that could touch the original is always a bug here.
        if job.replace || job.delete_original || !job.original_nach.is_empty() || Path::new(&job.output).parent() != Some(series_dir().as_path()) {
            return Err("Eine Reihe darf nur Proben schreiben.".into());
        }
        list.push((e["id"].clone(), word(&e["name"]).to_string(), job));
    }
    if list.is_empty() {
        return Err("Bitte mindestens eine Stufe wählen.".into());
    }
    std::fs::create_dir_all(series_dir()).map_err(|e| e.to_string())?;
    clean_up(&series_dir());
    let (n, mut sum) = (list.len(), JobResult::default());
    for (k, (id, name, job)) in list.into_iter().enumerate() {
        let part = Part::new(sink, format!("{name} · {} von {n}", k + 1), k as f64 / n as f64, (k + 1) as f64 / n as f64);
        let r = jobs::run_job(tools, ctx, &job, &part);
        if ctx.cancelled() {
            return Err(CANCELLED.into());
        }
        lock(&PROGRESS).done.push(match r {
            Ok(r) => {
                sum.seconds += r.seconds;
                sum.out_bytes += r.out_bytes;
                sum.outputs.extend(r.outputs.iter().cloned());
                json!({ "id": id, "ok": true, "turbo": part.turbo(), "ergebnis": r })
            }
            Err(e) => json!({ "id": id, "ok": false, "fehler": e }),
        });
    }
    sum.trimmed = true; // never counts as space saved
    Ok(sum)
}

// --------------------------------------------------------------------------- graphics card test

/// Length of the test video in seconds: long enough for Turbo to get going, short enough for about a minute in total.
const LENGTH: f64 = 14.0;
const SIZES: [(u32, u32); 2] = [(1920, 1080), (2560, 1440)];
const FORMATS: [(&str, &str); 3] = [("av1", "AV1"), ("hevc", "HEVC"), ("h264", "H.264")];

fn card() -> Value {
    json!({
        "name": karte::karte_name(),
        "treiber": karte::driver_version(),
        "speicher_gb": karte::karte_speicher().map(|(_, all)| (all * 10.0).round() / 10.0),
        "version": env!("CARGO_PKG_VERSION"),
    })
}

/// Two large still pictures (clouds and a fractal) with a moving window over them, so that a slow processor keeps up as well.
/// The fixed seed makes the video the same on every computer.
const PICTURES: [&str; 2] = [
    "perlin=s=3072x1728:r=1:octaves=5:persistence=0.5:xscale=20:yscale=20:random_mode=seed:random_seed=7,format=gray",
    "mandelbrot=s=3072x1728:r=1:maxiter=160:start_scale=0.05:start_x=-0.7436:start_y=0.1318,format=bgr24",
];

/// Three scenes: calm pan, fast pan over fine patterns, dark background with a moving test picture. The clouds have strong contrast
/// and no noise: fine, flat material misses the target at the first try, and then the test would mostly measure the second one.
fn scenes() -> String {
    let len = [5.0, 4.0, LENGTH - 9.0];
    format!(
        "[0:v]format=yuv420p,loop=-1:1,setpts=N/60/TB,fps=60,split[p1][p2];\
         [p1]lutyuv=y='clip((val-128)*4+128,16,235)',crop=2560:1440:x='256+250*sin(t*0.9)':y='144+140*sin(t*0.63)',trim=duration={},setpts=PTS-STARTPTS[a];\
         [1:v]format=yuv420p,loop=-1:1,setpts=N/60/TB,fps=60,crop=2560:1440:x='256+250*sin(t*2.1)':y='144+140*cos(t*1.7)',trim=duration={},setpts=PTS-STARTPTS[b];\
         [p2]lutyuv=y='val*0.6':u=108:v=150,crop=2560:1440:x='256+250*sin(t*0.4)':y='144+140*sin(t*0.3)'[h];\
         testsrc2=s=960x540:r=60,format=yuv420p[t];\
         [h][t]overlay=x='800+700*sin(t*1.3)':y='450+400*sin(t*1.9)',trim=duration={},setpts=PTS-STARTPTS[c];\
         [a][b][c]concat=n=3:v=1,split[big][k];[k]scale=1920:1080[small]",
        len[0], len[1], len[2]
    )
}

/// Writes the test videos in 1080p60 and 1440p60 to `dir`, in the order of `SIZES`.
fn test_videos(tools: &Tools, ctx: &Ctx, dir: &Path) -> Result<[PathBuf; 2], String> {
    // Every supported card reads HEVC quickly, and its own encoder writes it fastest
    let enc = ["hevc_nvenc", "h264_nvenc"].into_iter().find(|e| tools.encoders.iter().any(|x| x == e)).ok_or("Keine passende NVIDIA-Grafikkarte gefunden.")?;
    let t = tools
        .pick(&["f:perlin", "f:mandelbrot", "f:testsrc2", "f:overlay", "f:crop", "f:loop", "f:lutyuv", "e:bmp", &format!("e:{enc}")])
        .ok_or("Dieses ffmpeg kann das Testvideo nicht erzeugen.")?;
    for (k, picture) in PICTURES.iter().enumerate() {
        let mut c = ff::cmd(&t.ffmpeg);
        c.args(jobs::BASE_ARGS).args(["-f", "lavfi", "-i", picture, "-frames:v", "1"]).arg(dir.join(format!("picture{k}.bmp")));
        ff::run(Some(ctx), c)?;
    }
    let out = [dir.join("small.mkv"), dir.join("big.mkv")];
    let mut c = ff::cmd(&t.ffmpeg);
    c.args(jobs::BASE_ARGS).arg("-i").arg(dir.join("picture0.bmp")).arg("-i").arg(dir.join("picture1.bmp")).args(["-filter_complex", &scenes()]);
    for (label, p) in ["[small]", "[big]"].iter().zip(&out) {
        c.args(["-map", label, "-c:v", enc, "-preset", "p4", "-rc", "vbr", "-cq", "19", "-b:v", "0"]).arg(p);
    }
    ff::run(Some(ctx), c)?;
    Ok(out)
}

/// A job as the UI sends it with the default profile (Turbo, CVVDP 9.55).
fn turbo_job(source: &Path, target: &Path, codec: &str) -> Result<Job, String> {
    serde_json::from_value(json!({
        "id": "karte", "input": source, "output": target, "segments": [], "join": false, "mode": "smart", "subs": false, "metadata": false, "tag": false, "overwrite": true,
        "video": { "codec": codec, "preset": "p7", "tune": "hq", "ten_bit": codec == "av1", "rc": "cq", "cq": 30.0, "bitrate_k": 8000.0, "multipass": false, "scale_h": 0, "fps": 0.0 },
        "smart": { "adaptive": codec == "av1", "turbo": true, "target": "vmaf", "metric": "cvvdp", "cvvdp": 9.55, "vmaf": 93.0, "percent": 50.0, "size_mb": 500.0, "bitrate_k": 6000.0, "probes": [26.0, 38.0],
            "workers": 6, "min_scene": 2.0, "max_scene": 10.0, "scene_threshold": 8.0, "refine": 1, "tol_low": 0.5, "tol_high": 1.5, "measure": "auto", "subsample": 0,
            "keep_work": false, "report": false, "short_probe": 1.0, "rc": "cq" },
        "audio": { "mode": "none", "bitrate_k": 160, "first_only": false },
    }))
    .map_err(|e| e.to_string())
}

/// An error may end up in a public report: no folders, and with them no user name.
fn without_paths(s: &str) -> String {
    let mut s = s.to_string();
    for dir in [std::env::temp_dir().to_string_lossy().trim_end_matches('\\').to_string(), std::env::var("USERPROFILE").unwrap_or_default()] {
        if dir.len() > 3 {
            s = s.replace(&dir, "\\").replace(&dir.replace('\\', "/"), "\\");
        }
    }
    s.split(' ').map(|w| if w.contains('\\') || w.contains(":/") { "<path>" } else { w }).collect::<Vec<_>>().join(" ")
}

fn test_card(tools: &Tools, ctx: &Ctx, sink: &dyn Sink) -> Result<JobResult, String> {
    let scratch = jobs::Scratch::new()?;
    sink.progress("Testvideo erzeugen", 0.02, "");
    let videos = test_videos(tools, ctx, &scratch.0)?;
    let start = 0.3; // about the share of everything up to here and the warm-up
    let n = SIZES.len() * FORMATS.len();
    // The very first job on a computer takes seconds longer, because the driver has to translate the programs for the card.
    // That would only hit the first row, so one job runs beforehand and does not count.
    if let Some((codec, _)) = FORMATS.iter().find(|(c, _)| tools.encoders.iter().any(|e| e == jobs::encoder_name(c))) {
        let target = scratch.0.join("warm-up.mkv");
        let _ = jobs::run_job(tools, ctx, &turbo_job(&videos[0], &target, codec)?, &Part::new(sink, "Aufwärmen".into(), 0.2, start));
        if ctx.cancelled() {
            return Err(CANCELLED.into());
        }
        let _ = std::fs::remove_file(&target);
    }
    let mut sum = JobResult { trimmed: true, ..Default::default() };
    for (k, ((g, &(w, h)), &(codec, name))) in SIZES.iter().enumerate().flat_map(|g| FORMATS.iter().map(move |f| (g, f))).enumerate() {
        let mut row = json!({ "codec": codec, "breite": w, "hoehe": h });
        if !tools.encoders.iter().any(|e| e == jobs::encoder_name(codec)) {
            row["fehlt"] = json!(true);
            lock(&PROGRESS).done.push(row);
            continue;
        }
        let share = |k: usize| start + (1.0 - start) * k as f64 / n as f64;
        let part = Part::new(sink, format!("{name} · {h}p60 · {} von {n}", k + 1), share(k), share(k + 1));
        let target = scratch.0.join(format!("result{k}.mkv"));
        let job = turbo_job(&videos[g], &target, codec)?;
        let watch = Watch::start();
        let r = jobs::run_job(tools, ctx, &job, &part);
        row["karte"] = watch.stop();
        if ctx.cancelled() {
            return Err(CANCELLED.into());
        }
        match r {
            Ok(r) => {
                row["sekunden"] = json!((r.seconds * 100.0).round() / 100.0);
                row["mal"] = json!((LENGTH / r.seconds.max(0.01) * 100.0).round() / 100.0);
                row["turbo"] = json!(part.turbo());
                sum.seconds += r.seconds;
            }
            Err(e) => row["fehler"] = json!(without_paths(&ff::last_line(&e))),
        }
        let _ = std::fs::remove_file(&target);
        lock(&PROGRESS).done.push(row);
    }
    Ok(sum)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub struct Quiet;
    impl Sink for Quiet {
        fn progress(&self, _: &str, _: f64, _: &str) {}
        fn log(&self, _: &str) {}
    }

    /// Folder in the temp directory that disappears at the end.
    pub struct Dir(pub PathBuf);
    impl Dir {
        pub fn new(name: &str) -> Self {
            let d = std::env::temp_dir().join(format!("g2p-bench-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            Dir(d)
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    pub fn ffmpeg(t: &Tools, args: &[&str], out: &Path) {
        let mut c = ff::cmd(&t.ffmpeg);
        c.args(jobs::BASE_ARGS).args(args).arg(out);
        ff::run(None, c).unwrap();
    }

    #[test]
    fn progress_stays_in_its_own_part() {
        struct Notes(Mutex<Vec<(String, f64)>>);
        impl Sink for Notes {
            fn progress(&self, p: &str, f: f64, _: &str) {
                self.0.lock().unwrap().push((p.into(), f));
            }
            fn log(&self, _: &str) {}
        }
        let m = Notes(Mutex::new(Vec::new()));
        let t = Part::new(&m, "AV1".into(), 0.5, 0.75);
        for f in [-1.0, 0.5, 2.0] {
            t.progress("Turbo", f, "");
        }
        assert_eq!(*m.0.lock().unwrap(), [("AV1 · Turbo".to_string(), 0.5), ("AV1 · Turbo".into(), 0.625), ("AV1 · Turbo".into(), 0.75)]);
        t.log("Pass 1 – Analyse");
        assert!(!t.turbo());
        t.log("Turbo: 9 Stücke, 9 gleichzeitig, P2");
        assert!(t.turbo());
    }

    #[test]
    fn card_test_uses_the_default_profile() {
        for (codec, _) in FORMATS {
            let j = turbo_job(Path::new("a.mkv"), Path::new("b.mkv"), codec).unwrap();
            assert!(j.smart.turbo && j.smart.metric == "cvvdp" && j.smart.cvvdp == 9.55 && j.smart.adaptive == (codec == "av1") && !j.replace && !j.delete_original);
        }
    }

    #[test]
    fn series_only_writes_samples() {
        let good = serde_json::to_value(turbo_job(Path::new("a.mkv"), &series_dir().join("series_1.mkv"), "av1").unwrap()).unwrap();
        let run = |j: &Value| series(&Tools::default(), &Ctx::default(), &json!({ "jobs": [{ "id": 0, "name": "x", "job": j }] }), &Quiet).err();
        for (k, v) in [("replace", json!(true)), ("delete_original", json!(true)), ("original_nach", json!("papierkorb")), ("output", json!(r"D:\Films\series_1.mkv"))] {
            let mut j = good.clone();
            j[k] = v;
            assert_eq!(run(&j).as_deref(), Some("Eine Reihe darf nur Proben schreiben."), "{k}");
        }
        assert!(series(&Tools::default(), &Ctx::default(), &json!({ "jobs": [] }), &Quiet).is_err());
    }

    #[test]
    fn deletes_only_its_own_samples() {
        let d = Dir::new("clean");
        std::fs::create_dir_all(d.0.join("series_dir")).unwrap();
        for n in ["series_1_0.mkv", "probe_1.mkv"] {
            std::fs::write(d.0.join(n), "").unwrap();
        }
        clean_up(&d.0);
        assert!(!d.0.join("series_1_0.mkv").exists() && d.0.join("probe_1.mkv").exists() && d.0.join("series_dir").exists());
    }

    #[test]
    fn no_folders_in_public_reports() {
        let home = std::env::var("USERPROFILE").unwrap();
        let s = without_paths(&format!("Error opening {home}\\AppData\\x y\\result0.mkv: Invalid argument, av1_nvenc C:/a/b.mkv"));
        assert_eq!(s, "Error opening <path> <path> Invalid argument, av1_nvenc <path>");
        assert_eq!(without_paths("No capable devices found"), "No capable devices found");
    }

    #[test]
    fn new_request_stops_the_old_one() {
        let (tx, rx) = std::sync::mpsc::channel();
        let old = std::thread::spawn(move || {
            request("test-a", |ctx| {
                tx.send(()).unwrap();
                while !ctx.cancelled() {
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                Ok(1)
            })
        });
        rx.recv().unwrap();
        assert_eq!(request("test-b", |_| Ok(2)), Ok(2));
        assert!(!old.is_finished());
        assert_eq!(request("test-a", |_| Ok(3)), Ok(3));
        assert_eq!(old.join().unwrap(), Err(CANCELLED.to_string()));
        assert!(lock(&RUNNING).iter().all(|(n, _)| !n.starts_with("test-")));
    }

    /// The whole test on the real card: G2P_NATIVE=…\g2pnv.exe cargo test --release card_test_runs -- --ignored --nocapture
    #[test]
    #[ignore]
    fn card_test_runs() {
        let tools = ff::find_tools(None).unwrap();
        let t = std::time::Instant::now();
        test_card(&tools, &Ctx::default(), &Quiet).unwrap();
        println!("{:.1} s\n{}\n{}", t.elapsed().as_secs_f64(), card(), json!(lock(&PROGRESS).done));
    }
}
