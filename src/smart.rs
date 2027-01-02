// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Scene by scene "2 pass" on the graphics card:
//!   Pass 1: split the video into scenes, encode a probe of every scene at two fixed quality levels (CQ)
//!           and measure size + picture quality (VMAF) -> one curve per scene.
//!   Pass 2: per scene choose exactly the CQ level that hits the target, encode, measure again,
//!           correct outliers, join everything.
//! Also works on just a part of the video (frame a0 to b0). Turbo (smart/turbo.rs) replaces this for most jobs.

use crate::ff::{self, Packet, CANCELLED};
use crate::jobs::{enc_constqp, enc_quality, stream_args, Env, SceneRow, Sink, BASE_ARGS};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::{Condvar, Mutex};
use std::time::Instant;

mod adaptive;
mod shape;
mod budget;
pub(crate) mod joiner;
mod native;
mod source;
mod speed;
mod steer;
mod turbo;
use shape::Shape;
pub use source::PreparedSource;
pub use turbo::Warm;
pub mod pool;

/// Finished features the UI may offer.
pub const FEATURES: &[&str] = &["smart_scale", "smart_crop"];

const CQ_STEP: f64 = 0.25; // grid of the CQ levels (HEVC in QP mode: 1, see Smart::step)
const CQ_EXTRA_DOWN: f64 = 6.0; // per attempt it may estimate this far below the measured points (more expensive)
const CQ_EXTRA_UP: f64 = 10.0; // ... and this far above
const SRC_SIZE_LIMIT: f64 = 0.95; // a scene must never get larger than 95 % of its size in the source
const SIZE_TOLERANCE: f64 = 0.02; // a target size counts as hit within +-2 %
const VMAF_THREADS: usize = 4; // threads per CPU measurement
const GPU_VMAF_JOBS: usize = 6; // versions measured at the same time on the GPU
const PILOTS: usize = 6; // this many scenes get both probes if "learn from scenes" is on
const PILOT_MIN_SCENES: usize = 12; // below this learning doesn't pay off
const SLOPE_DEFAULT: f64 = 0.75; // VMAF lost per CQ level if nothing was learned (measured ~0.75)
const QP_FLOOR_DROP: f64 = 6.0; // percentile protection in QP mode if nothing is set
/// Stop because the result certainly won't be smaller than the original ("only keep if smaller").
pub const TOO_BIG: &str = "Ergebnis sicher größer als das Original";
const SMALL_STOP: f64 = 0.02; // scene holds the target and needs < 2 % of the mean source bitrate -> done

pub struct Input<'a> {
    pub env: &'a Env<'a>,
    pub packets: &'a [Packet],
    /// What is wrong with the times of the source
    pub timing: ff::Timing,
    /// Prepared source, if it needs one (source.rs)
    pub prepared: &'a Mutex<Option<PreparedSource>>,
    /// How far the source is already prepared (0 = not at all)
    pub stage: u8,
    /// Gets set if Turbo failed because of the source itself
    pub at_fault: &'a AtomicBool,
    /// Part in seconds from the start of the file, None = everything
    pub seg: Option<(f64, f64)>,
    /// Share of this part in the whole output (for "target size in MB" with several ranges)
    pub share: f64,
    pub target: &'a Path,
    pub work: PathBuf,
    pub report: Option<PathBuf>,
    pub sink: &'a dyn Sink,
    /// helper processes for Turbo that are already warmed up
    pub warm: Option<Warm>,
}

/// What Turbo can measure with instead of VMAF.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Metric {
    Ssimu2,
    Cvvdp,
}

impl Metric {
    /// `metric` from the job, None = VMAF
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "ssimu2" => Some(Self::Ssimu2),
            "cvvdp" => Some(Self::Cvvdp),
            _ => None,
        }
    }
    /// What a job measures with. CVVDP is the default, but only Turbo can use it: without Turbo an empty `metric` means VMAF.
    pub fn chosen(metric: &str, turbo: bool) -> Option<Self> {
        if metric.is_empty() && turbo { Some(Self::Cvvdp) } else { Self::parse(metric) }
    }
    pub fn id(self) -> &'static str {
        if self == Self::Cvvdp { "cvvdp" } else { "ssimu2" }
    }
    pub fn name(self) -> &'static str {
        if self == Self::Cvvdp { "CVVDP" } else { "SSIMULACRA 2" }
    }
    /// Short form before a number: "SSIMULACRA 2 60" would read like one number
    pub fn label(self) -> &'static str {
        if self == Self::Cvvdp { "CVVDP" } else { "SSIMU2" }
    }
    /// CVVDP scores are almost all between 9 and 10, one decimal says nothing there.
    pub fn show(self, v: f64) -> String {
        if self == Self::Cvvdp { format!("{v:.2}") } else { format!("{v:.1}") }
    }
}

/// Another metric instead of VMAF: inside, Turbo keeps calculating in VMAF points, where 93 stands for the target score. The real score is shown.
#[derive(Clone, Copy)]
pub struct Scale {
    pub metric: Metric,
    pub target: f64,
    /// Points of this metric per VMAF point
    pub per_vmaf: f64,
}

impl Scale {
    pub fn note(&self, v: f64) -> f64 {
        self.target + (v - 93.0) * self.per_vmaf
    }
}

pub struct Part {
    pub rows: Vec<SceneRow>,
    pub frames: usize,
    pub video_in: u64,
    pub video_out: u64,
    /// None = all values are VMAF
    pub scale: Option<Scale>,
    pub target_vmaf: f64,
    pub encodes: usize,
    pub measure: String,
    /// Report next to the output: where to and what. It is only written when the video gets to its place
    pub report_file: Option<(PathBuf, String)>,
}

/// Counts free slots (GPU encodes or measurements); one task can take several slots.
struct Slots {
    free: Mutex<usize>,
    cv: Condvar,
    total: usize,
}

impl Slots {
    fn new(n: usize) -> Self {
        let n = n.max(1);
        Slots { free: Mutex::new(n), cv: Condvar::new(), total: n }
    }
    fn take(&self, k: usize) -> SlotGuard<'_> {
        let k = k.min(self.total);
        let mut free = self.free.lock().unwrap();
        while *free < k {
            free = self.cv.wait(free).unwrap();
        }
        *free -= k;
        SlotGuard { slots: self, k }
    }
}

struct SlotGuard<'a> {
    slots: &'a Slots,
    k: usize,
}

impl Drop for SlotGuard<'_> {
    fn drop(&mut self) {
        *self.slots.free.lock().unwrap() += self.k;
        self.slots.cv.notify_all();
    }
}

#[derive(Clone, Copy, serde::Serialize, serde::Deserialize)]
struct Point {
    size: u64,
    vmaf: f64,
    vmin: f64,
    /// 5 % percentile of the frame scores
    p5: f64,
}

impl Point {
    /// Score of a version: VMAF mean, with percentile protection at most p5 + fl (fl = 0: off).
    fn score(&self, fl: f64) -> f64 {
        if fl > 0.0 { self.vmaf.min(self.p5 + fl) } else { self.vmaf }
    }
}

/// CQ as an integer (hundredths), so that it can be used as a key.
type Cq = i32;
fn key(cq: f64) -> Cq {
    (cq * 100.0).round() as Cq
}
fn val(k: Cq) -> f64 {
    k as f64 / 100.0
}

struct Smart<'a> {
    env: &'a Env<'a>,
    sink: &'a dyn Sink,
    work: PathBuf,
    pts: Vec<f64>,
    /// Key frames (frame numbers), only for files in which ffmpeg can't seek exactly (MPEG-TS); otherwise empty
    keys: Vec<usize>,
    fdur: f64,
    t0: f64,
    a0: usize,
    b0: usize,
    chunks: Vec<(usize, usize)>,
    src_bytes: Vec<u64>,
    /// mean bytes per frame of the source (in the chosen range)
    src_rate: f64,
    pix: &'static str,
    shape: Shape,
    /// Target VMAF for the control (with HDR higher than the setting)
    goal: f64,
    /// Calm parts preferred: weighted score and weakest second per piece, by its first frame. The points next to it are real VMAF
    weighted: Mutex<BTreeMap<usize, (f64, f64)>>,
    /// it doesn't measure with VMAF, `goal` is 93 then
    scale: Option<Scale>,
    model: &'static str,
    gpu_vmaf: bool,
    sub: usize,
    cq_min: f64,
    cq_max: f64,
    /// Grid of the levels (0.25; HEVC in QP mode 1)
    step: f64,
    /// fixed quantiser instead of CQ
    qp: bool,
    /// percentile protection (0 = off)
    floor: f64,
    /// learned VMAF loss per level (for scenes with only one probe)
    slope: Mutex<f64>,
    gpu: Slots,
    cpu: Slots,
    points: Vec<Mutex<BTreeMap<Cq, Point>>>,
    encodes: AtomicUsize,
    enc_frames: AtomicUsize,
    warned: AtomicBool,
    sw_decode: AtomicBool,
    sig: String,
    save_lock: Mutex<()>,
    /// progress range (from, width) of the step that is running
    span: Mutex<(f64, f64)>,
    /// native GPU path (g2pnv), None = only ffmpeg
    native: Option<native::Native<'a>>,
    /// switched off for the rest of the job after an error of the native path
    native_off: AtomicBool,
    target: &'a Path,
    /// see `Input`
    stage: u8,
    /// Interlaced recording: `pts` counts fields, each one becomes a full frame
    lace: bool,
    /// Joining that already runs next to Turbo (joiner.rs)
    joiner: Mutex<Option<joiner::Joiner<'a>>>,
    /// "Smaller files" was used (steer.rs): it aims at the whole film, single pieces may be a little weaker
    whole_film: AtomicBool,
}

fn interp(xs: &[f64], ys: &[f64], x: f64) -> f64 {
    if xs.len() == 1 {
        return ys[0];
    }
    let k = (xs.partition_point(|&v| v <= x) as isize - 1).clamp(0, xs.len() as isize - 2) as usize;
    ys[k] + (ys[k + 1] - ys[k]) * (x - xs[k]) / (xs[k + 1] - xs[k])
}

/// Measured points of a scene as a curve; a higher CQ is never better and never larger. fl = percentile protection.
fn curve(p: &BTreeMap<Cq, Point>, size: bool, fl: f64) -> (Vec<f64>, Vec<f64>) {
    let xs: Vec<f64> = p.keys().map(|k| val(*k)).collect();
    let mut ys: Vec<f64> = p.values().map(|v| if size { (v.size.max(1) as f64).ln() } else { v.score(fl) }).collect();
    for k in 1..ys.len() {
        ys[k] = ys[k].min(ys[k - 1]);
    }
    (xs, ys)
}

fn vmaf_at(p: &BTreeMap<Cq, Point>, cq: f64, fl: f64) -> f64 {
    let (xs, ys) = curve(p, false, fl);
    interp(&xs, &ys, cq)
}

fn size_at(p: &BTreeMap<Cq, Point>, cq: f64) -> f64 {
    let (xs, ys) = curve(p, true, 0.0);
    interp(&xs, &ys, cq).exp()
}

/// Why the card could not decode: the last line of ffmpeg only names the consequence, not the cause.
fn decode_reason(e: &str) -> String {
    if ["lacking required capabilities", "reinitializing filters", "not supported", "No decoder surfaces"].iter().any(|k| e.contains(k)) {
        return "dieses Format oder diese Bildgröße kann sie nicht".into();
    }
    e.lines().find(|l| l.starts_with('[') && !l.starts_with("[out#")).map(ff::last_line).unwrap_or_else(|| ff::last_line(e))
}

fn median(mut v: Vec<f64>) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    v.sort_by(f64::total_cmp);
    let n = v.len();
    Some(if n % 2 == 1 { v[n / 2] } else { (v[n / 2 - 1] + v[n / 2]) / 2.0 })
}

impl<'a> Smart<'a> {
    fn t(&self, k: usize) -> f64 {
        if k < self.pts.len() { self.pts[k] } else { self.pts[self.pts.len() - 1] + self.fdur }
    }

    /// Seek to exactly frame a (with half a frame of margin before it): arguments before `-i` and the start of the filter chain
    /// (usually empty). In MPEG-TS ffmpeg otherwise lands on the key frame AFTER the place and gives wrong frames.
    /// So there it seeks to before the key frame before it, and the lead-in is trimmed by the real time stamps (`-copyts`).
    /// `keep` = keep the time stamps of the file (cut search), otherwise the scene starts at 0.
    fn seek(&self, a: usize, keep: bool) -> (Vec<String>, String) {
        if a == 0 {
            return Default::default();
        }
        let ss = |t: f64| ["-ss".to_string(), format!("{t:.6}")];
        if self.keys.is_empty() {
            return (ss((self.pts[a] - self.t0 - self.fdur / 2.0).max(0.0)).to_vec(), String::new());
        }
        let key = self.keys[..self.keys.partition_point(|&k| k <= a)].last().copied().unwrap_or(0);
        let mut args = vec!["-copyts".to_string()];
        let from = self.pts[key] - self.t0 - 1.5;
        if from > 0.5 {
            args.extend(ss(from));
        }
        let at = self.pts[a] - self.fdur / 2.0;
        (args, if keep { format!("trim=start={at:.6},") } else { format!("trim=start={at:.6},setpts=PTS-{at:.6}/TB,") })
    }

    fn snapshot(&self, i: usize) -> BTreeMap<Cq, Point> {
        self.points[i].lock().unwrap().clone()
    }

    fn chunk_name(i: usize, cq: f64) -> String {
        format!("c{i:05}_q{cq:05.2}.mkv")
    }

    /// Short probe (only a piece from the middle of the scene)
    fn short_name(i: usize, cq: f64) -> String {
        format!("s{i:05}_q{cq:05.2}.mkv")
    }

    fn enc_args(&self, cq: f64) -> Vec<String> {
        let (v, la) = (&self.env.job.video, self.env.tools.la_level);
        let mut a = if self.qp { enc_constqp(v, cq, la) } else { enc_quality(v, cq, self.env.info.fps, la) };
        a.extend(["-g".to_string(), "9999".to_string()]); // one scene = one group of pictures
        a
    }

    // ---- find scenes --------------------------------------------------------

    /// Find scene cuts (frame numbers). Decodes + scales down on the GPU, compares on the CPU.
    fn detect_scenes(&self) -> Result<Vec<usize>, String> {
        let thr = self.env.job.smart.scene_threshold;
        let frames = (self.b0 - self.a0).to_string();
        let build = |gpu: bool| {
            let mut c = ff::cmd(&self.env.tools.ffmpeg);
            // -copyts: the reported times are the real time stamps of the file (matches self.pts)
            c.args(["-hide_banner", "-loglevel", "info", "-nostats", "-copyts"]);
            if gpu {
                c.args(["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]);
            }
            let (seek, trim) = self.seek(self.a0, true);
            c.args(seek).arg("-i").arg(&self.env.src);
            c.args(["-map", "0:v:0", "-an", "-sn", "-dn", "-fps_mode", "passthrough", "-frames:v", &frames, "-vf"]);
            c.arg(if gpu {
                format!("{trim}scale_cuda=480:-2:format=nv12,hwdownload,format=nv12,scdet=t={thr}")
            } else {
                format!("{trim}scale=480:-2,scdet=t={thr}")
            });
            c.args(["-f", "null", "-"]);
            c
        };
        let out = match ff::run(Some(self.env.ctx), build(true)) {
            Err(e) if e != CANCELLED => ff::run(Some(self.env.ctx), build(false))?,
            r => r?,
        };
        let mut cuts: Vec<usize> = Vec::new();
        for line in out.stderr.lines() {
            let Some((_, rest)) = line.rsplit_once("lavfi.scd.time:") else { continue };
            let Ok(t) = rest.trim().parse::<f64>() else { continue };
            let mut k = self.pts.partition_point(|&p| p < t);
            if k > 0 && (k == self.pts.len() || (self.pts[k - 1] - t).abs() < (self.pts[k] - t).abs()) {
                k -= 1;
            }
            if k > self.a0 && k < self.b0 {
                cuts.push(k);
            }
        }
        cuts.sort_unstable();
        cuts.dedup();
        Ok(cuts)
    }

    /// Turn cuts into sections (first frame, last frame): merge those that are too short, split those that are too long.
    fn build_chunks(&self, cuts: &[usize]) -> Vec<(usize, usize)> {
        let (min_s, max_s) = (self.env.job.smart.min_scene, self.env.job.smart.max_scene.max(0.5));
        let mut merged = vec![self.a0];
        for &c in cuts {
            if self.t(c) - self.t(*merged.last().unwrap()) >= min_s {
                merged.push(c);
            }
        }
        if merged.len() > 1 && self.t(self.b0) - self.t(*merged.last().unwrap()) < min_s {
            merged.pop();
        }
        merged.push(self.b0);
        let mut bounds = vec![self.a0];
        for w in merged.windows(2) {
            let (a, b) = (w[0], w[1]);
            let parts = (((self.t(b) - self.t(a)) / max_s).ceil() as usize).max(1);
            for j in 1..parts {
                bounds.push(a + ((b - a) as f64 * j as f64 / parts as f64).round() as usize);
            }
            bounds.push(b);
        }
        bounds.windows(2).filter(|w| w[1] > w[0]).map(|w| (w[0], w[1])).collect()
    }

    // ---- saved state --------------------------------------------------------

    fn state_file(&self) -> PathBuf {
        self.work.join("state.json")
    }

    fn load_state(&self) {
        let Ok(text) = std::fs::read_to_string(self.state_file()) else {
            return;
        };
        let st: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        if st["sig"].as_str() != Some(self.sig.as_str()) {
            wipe(&self.work);
            return;
        }
        let mut reused = 0;
        for (i, d) in st["points"].as_array().into_iter().flatten().enumerate().take(self.points.len()) {
            let mut p = self.points[i].lock().unwrap();
            for (c, v) in d.as_object().into_iter().flatten() {
                let Ok(cq) = c.parse::<f64>() else { continue };
                if self.work.join(Self::chunk_name(i, cq)).is_file() {
                    p.insert(
                        key(cq),
                        {
                            let vmaf = v["vmaf"].as_f64().unwrap_or(0.0);
                            Point { size: v["size"].as_u64().unwrap_or(0), vmaf, vmin: v["vmin"].as_f64().unwrap_or(0.0), p5: v["p5"].as_f64().unwrap_or(vmaf) }
                        },
                    );
                    reused += 1;
                }
            }
        }
        if reused > 0 {
            self.sink.log(&format!("Zwischenstand gefunden: {reused} Messpunkte wiederverwendet"));
        }
    }

    fn save_state(&self) {
        let _guard = self.save_lock.lock().unwrap();
        let points: Vec<Value> = (0..self.points.len())
            .map(|i| {
                let m: serde_json::Map<String, Value> = self
                    .snapshot(i)
                    .iter()
                    .map(|(c, p)| (format!("{:.2}", val(*c)), json!({"size": p.size, "vmaf": p.vmaf, "vmin": p.vmin, "p5": p.p5})))
                    .collect();
                Value::Object(m)
            })
            .collect();
        let tmp = self.work.join("state.tmp");
        if std::fs::write(&tmp, json!({"sig": self.sig, "points": points}).to_string()).is_ok() {
            let _ = std::fs::rename(&tmp, self.state_file());
        }
    }

    // ---- encode + measure a scene -------------------------------------------

    /// Encodes scene i with all CQ levels in ONE ffmpeg (the source is only decoded once).
    fn encode(&self, i: usize, cqs: &[f64]) -> Result<Vec<u64>, String> {
        self.encode_range(i, self.chunks[i], cqs, Self::chunk_name)
    }

    /// Like `encode`, but for the frames a..b (whole scene or short probe) and with a file name of its own.
    fn encode_range(&self, i: usize, (a, b): (usize, usize), cqs: &[f64], name_of: fn(usize, f64) -> String) -> Result<Vec<u64>, String> {
        self.encode_with(i, (a, b), cqs, name_of, None)
    }

    fn encode_with(
        &self, i: usize, (a, b): (usize, usize), cqs: &[f64],
        name_of: fn(usize, f64) -> String, profile: Option<&crate::jobs::VideoOpts>,
    ) -> Result<Vec<u64>, String> {
        let frames = (b - a).to_string();
        let files: Vec<(PathBuf, PathBuf)> = cqs
            .iter()
            .map(|&cq| {
                let name = name_of(i, cq);
                (self.work.join(format!("tmp_{name}")), self.work.join(name))
            })
            .collect();
        let build = |gpu: bool| {
            let mut c = ff::cmd(&self.env.tools.ffmpeg);
            c.args(BASE_ARGS);
            if gpu {
                c.args(["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]);
            }
            let (seek, trim) = self.seek(a, false);
            let vf = match (self.shape.changed, gpu) {
                (false, _) => trim,
                (_, true) => trim + &self.shape.gpu(),
                _ => trim + &self.shape.cpu() + "format=" + self.pix,
            };
            c.args(seek).args(["-noautorotate", "-i"]).arg(&self.env.src);
            for (k, &cq) in cqs.iter().enumerate() {
                c.args(["-map", "0:v:0", "-frames:v", &frames, "-an", "-sn", "-dn", "-fps_mode", "passthrough"]);
                // Fine time base: otherwise the encoder rounds the time stamps to 1/frame rate. From scene 2 on the start is
                // half a frame off, then neighbouring frames fall on the same time -> stutter.
                c.args(["-enc_time_base", "1:90000"]);
                if !vf.is_empty() {
                    c.args(["-vf", vf.trim_end_matches(',')]);
                }
                if let Some(v) = profile {
                    c.args(enc_quality(v, cq, self.env.info.fps, self.env.tools.la_level)).args(["-g", "9999"]);
                } else {
                    c.args(self.enc_args(cq));
                }
                c.arg(&files[k].0);
            }
            c
        };
        let gpu = !self.sw_decode.load(SeqCst);
        let mut first = ff::run(Some(self.env.ctx), build(gpu));
        // All encoder sessions of the card taken: wait until one is free
        for n in 0..30 {
            if !matches!(&first, Err(e) if e.contains("OpenEncodeSessionEx failed")) {
                break;
            }
            if n == 0 {
                self.sink.log("Hinweis: Alle Encoder-Plätze der Grafikkarte sind belegt, z. B. durch OBS oder eine laufende Aufnahme. Warte auf einen freien Platz.");
            }
            std::thread::sleep(std::time::Duration::from_secs(1));
            first = ff::run(Some(self.env.ctx), build(gpu));
        }
        if let Err(e) = first {
            if e == CANCELLED || !gpu {
                return Err(e);
            }
            // The card may not be able to decode the source -> the CPU decodes, the card goes on encoding
            if ff::run(Some(self.env.ctx), build(false)).is_err() {
                return Err(e);
            }
            if !self.sw_decode.swap(true, SeqCst) {
                self.sink.log(&format!("Hinweis: Dekodieren auf der Grafikkarte ging nicht, die CPU dekodiert. ({})", decode_reason(&e)));
            }
        }
        let mut sizes = Vec::new();
        for (tmp, out) in &files {
            let got = ff::count_frames(self.env.tools, Some(self.env.ctx), tmp)?;
            if got != b - a {
                return Err(format!("Abschnitt {i}: {got} statt {} Bilder encodiert (Sprung ungenau?)", b - a));
            }
            ff::rename_waiting(Some(self.env.ctx), tmp, out)?;
            sizes.push(out.metadata().map_err(|e| e.to_string())?.len());
        }
        Ok(sizes)
    }

    /// VMAF of all versions of the scene against the source, in ONE ffmpeg. gpu = libvmaf_cuda does the work.
    /// The card decodes the versions then and the CPU the source, that was the fastest.
    /// Result per version: (mean, worst frame, 5 % percentile).
    fn measure(&self, i: usize, (a, b): (usize, usize), cqs: &[f64], gpu: bool, name_of: fn(usize, f64) -> String) -> Result<Vec<(f64, f64, f64, f64)>, String> {
        let k = cqs.len();
        let norm = "settb=AVTB,setpts=N"; // pair frames by their number, not by time
        let (seek, trim) = self.seek(a, false);
        let mut c = ff::cmd(&self.env.tools.ffmpeg);
        c.current_dir(&self.work).args(["-hide_banner", "-loglevel", "error", "-nostats"]);
        // At the end of the pipeline NVDEC gets free. Only read both AV1 tracks
        // on the card there, so that running encodes aren't slowed down.
        let cuda_ref = gpu && self.adaptive() && self.env.info.codec == "av1"
            && b == self.b0 && !self.sw_decode.load(SeqCst) && !self.shape.changed;
        let prep = self.shape.cpu(); // crop and scale down the source just as before encoding
        let (dist, mut refr, filt) = if gpu {
            c.args(["-init_hw_device", "cuda=gpu", "-filter_hw_device", "gpu"]);
            (format!("{norm},scale_cuda=format=yuv420p"), format!("{norm},{prep}format=yuv420p,hwupload_cuda"), "libvmaf_cuda=".to_string())
        } else {
            (format!("{norm},format={}", self.pix), format!("{norm},{prep}format={}", self.pix), format!("libvmaf=n_threads={VMAF_THREADS}:"))
        };
        for &cq in cqs {
            if gpu {
                c.args(["-hwaccel", "cuda", "-hwaccel_device", "gpu", "-hwaccel_output_format", "cuda"]);
            }
            c.args(["-noautorotate", "-i", &name_of(i, cq)]);
        }
        if cuda_ref {
            c.args(["-hwaccel", "cuda", "-hwaccel_device", "gpu", "-hwaccel_output_format", "cuda"]);
            refr = dist.clone();
        } else if gpu && self.adaptive() && self.env.info.codec == "h264" {
            // Several reference decoders run in parallel with the cut search.
            c.args(["-threads", "4"]);
        }
        c.args(seek).args(["-noautorotate", "-i"]).arg(&self.env.src);
        let mut fc = format!("[{k}:v:0]{trim}{refr}");
        if k > 1 {
            fc += &format!(",split={k}");
        }
        for x in 0..k {
            fc += &format!("[r{x}]");
        }
        let mut logs = Vec::new();
        for (x, &cq) in cqs.iter().enumerate() {
            let log = format!("v{}.json", name_of(i, cq).trim_end_matches(".mkv"));
            fc += &format!(
                ";[{x}:v:0]{dist}[d{x}];[d{x}][r{x}]{filt}n_subsample={}:log_fmt=json:log_path={log}:model=version={}:shortest=1[o{x}]",
                self.sub, self.model
            );
            logs.push(log);
        }
        c.args(["-filter_complex", &fc]);
        for x in 0..k {
            c.args(["-map", &format!("[o{x}]"), "-frames:v", &(b - a).to_string(), "-f", "null", "-"]);
        }
        ff::run(Some(self.env.ctx), c)?;
        let mut res = Vec::new();
        for log in logs {
            let path = self.work.join(&log);
            let text = std::fs::read_to_string(&path).map_err(|e| format!("Messprotokoll {log} fehlt: {e}"))?;
            let _ = std::fs::remove_file(&path);
            let d: Value = serde_json::from_str(&text).map_err(|e| format!("Messprotokoll {log} unlesbar: {e}"))?;
            let frames = d["frames"].as_array().cloned().unwrap_or_default();
            // under load libvmaf_cuda sometimes returns a frame without a value, those are left out
            let scores: Vec<f64> = frames.iter().filter_map(|f| f["metrics"]["vmaf"].as_f64()).collect();
            if scores.is_empty() || (scores.len() as f64) < 0.98 * frames.len() as f64 {
                return Err(format!("Abschnitt {i}: {} von {} Bildern ohne VMAF-Wert", frames.len() - scores.len(), frames.len()));
            }
            if self.adaptive() && scores.len() != b - a {
                return Err(format!("Abschnitt {i}: nur {} von {} Messwerten", scores.len(), b - a));
            }
            res.push(self.score_stats(&scores, (a, b)));
        }
        Ok(res)
    }

    /// Sum up the frame scores of a scene: (mean, worst frame, 5 % percentile, weakest second).
    fn score_stats(&self, scores: &[f64], (a, b): (usize, usize)) -> (f64, f64, f64, f64) {
        let window = adaptive::weakest(scores, &self.pts[a..b], self.t(b));
        let mut sorted = scores.to_vec();
        sorted.sort_by(f64::total_cmp);
        let p5 = sorted[((sorted.len() - 1) as f64 * 0.05).round() as usize];
        (scores.iter().sum::<f64>() / scores.len() as f64, sorted[0], p5, window)
    }

    fn vmaf(&self, i: usize, cqs: &[f64]) -> Result<Vec<(f64, f64, f64, f64)>, String> {
        self.vmaf_range(i, self.chunks[i], cqs, Self::chunk_name)
    }

    fn vmaf_range(&self, i: usize, r: (usize, usize), cqs: &[f64], name_of: fn(usize, f64) -> String) -> Result<Vec<(f64, f64, f64, f64)>, String> {
        match self.measure(i, r, cqs, self.gpu_vmaf, name_of) {
            Err(e) if self.gpu_vmaf && e != CANCELLED => {
                if !self.warned.swap(true, SeqCst) {
                    self.sink.log(&format!("Hinweis: GPU-Messung fehlgeschlagen, Abschnitt wird auf der CPU gemessen. ({})", ff::last_line(&e)));
                }
                self.measure(i, r, cqs, false, name_of) // fallback: the same measurement on the CPU
            }
            r => r,
        }
    }

    /// Encodes + measures the CQ levels of a scene that aren't known yet. Returns the number of new measured points.
    fn eval(&self, i: usize, cqs: &[f64]) -> Result<usize, String> {
        let known = self.snapshot(i);
        let mut todo: Vec<f64> = Vec::new();
        for &c in cqs {
            if !known.contains_key(&key(c)) && !todo.iter().any(|&t| key(t) == key(c)) {
                todo.push(c);
            }
        }
        if todo.is_empty() {
            return Ok(0);
        }
        let sizes = {
            let _slot = self.gpu.take(todo.len());
            self.encode(i, &todo)?
        };
        let vm = {
            let _slot = self.cpu.take(todo.len());
            self.vmaf(i, &todo)?
        };
        let mut p = self.points[i].lock().unwrap();
        let r3 = |x: f64| (x * 1000.0).round() / 1000.0;
        for ((&c, &size), &(vmean, vmin, p5, _)) in todo.iter().zip(&sizes).zip(&vm) {
            p.insert(key(c), Point { size, vmaf: r3(vmean), vmin: r3(vmin), p5: r3(p5) });
        }
        self.encodes.fetch_add(todo.len(), SeqCst);
        self.enc_frames.fetch_add(todo.len() * (self.chunks[i].1 - self.chunks[i].0), SeqCst);
        Ok(todo.len())
    }

    /// Runs f for all items at the same time (scenes run independently of each other).
    fn parallel<T: Sync>(&self, items: &[T], label: &str, f: impl Fn(&T) -> Result<(), String> + Sync) -> Result<usize, String> {
        let (next, done) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let err: Mutex<Option<String>> = Mutex::new(None);
        let (e0, f0, started) = (self.encodes.load(SeqCst), self.enc_frames.load(SeqCst), Instant::now());
        let (from, width) = *self.span.lock().unwrap();
        self.sink.progress(label, from, &format!("0/{} Abschnitte", items.len()));
        std::thread::scope(|s| {
            for _ in 0..(self.gpu.total + self.cpu.total).min(items.len()).max(1) {
                s.spawn(|| loop {
                    if self.env.ctx.cancelled() || err.lock().unwrap().is_some() {
                        break;
                    }
                    let k = next.fetch_add(1, SeqCst);
                    if k >= items.len() {
                        break;
                    }
                    if let Err(e) = f(&items[k]) {
                        err.lock().unwrap().get_or_insert(e);
                        break;
                    }
                    let d = done.fetch_add(1, SeqCst) + 1;
                    let el = started.elapsed().as_secs_f64().max(0.01);
                    self.sink.progress(
                        label,
                        from + width * d as f64 / items.len() as f64,
                        &format!(
                            "{d}/{} Abschnitte · {} Encodes · {:.0} Bilder/s",
                            items.len(),
                            self.encodes.load(SeqCst) - e0,
                            (self.enc_frames.load(SeqCst) - f0) as f64 / el
                        ),
                    );
                    if d % 10 == 0 {
                        self.save_state();
                    }
                });
            }
        });
        self.save_state();
        if self.env.ctx.cancelled() {
            return Err(CANCELLED.into());
        }
        if let Some(e) = err.into_inner().unwrap() {
            return Err(e);
        }
        let new = self.encodes.load(SeqCst) - e0;
        let el = started.elapsed().as_secs_f64().max(0.01);
        self.sink.log(&format!(
            "{label}: {} Abschnitte, {new} Encodes, {el:.0} s ({:.0} encodierte Bilder/s)",
            items.len(),
            (self.enc_frames.load(SeqCst) - f0) as f64 / el
        ));
        Ok(new)
    }

    // ---- curves per scene ---------------------------------------------------

    /// Highest CQ (= smallest file) with which scene i still reaches the target VMAF according to its curve.
    fn cq_for(&self, i: usize, target: f64) -> f64 {
        let slope = *self.slope.lock().unwrap();
        self.cq_for_pts(i, &self.snapshot(i), target, slope)
    }

    /// Like `cq_for`, but with any measured points (e.g. short probes) and a slope for the case "only one point".
    fn cq_for_pts(&self, i: usize, p: &BTreeMap<Cq, Point>, target: f64, slope: f64) -> f64 {
        let p = p.clone();
        let (first, last) = (val(*p.keys().next().unwrap()), val(*p.keys().next_back().unwrap()));
        let lo = self.cq_min.max(first - CQ_EXTRA_DOWN);
        let hi = self.cq_max.min(last + CQ_EXTRA_UP);
        let (fl, step) = (self.floor, self.step);
        let mut c = if p.len() == 1 {
            // only one probe: estimate with the learned slope
            let v = p.values().next().unwrap().score(fl);
            (first + (v - target) / slope).clamp(lo, hi)
        } else if vmaf_at(&p, hi, fl) >= target {
            hi
        } else if vmaf_at(&p, lo, fl) < target {
            lo
        } else {
            let (mut a, mut b) = (lo, hi);
            for _ in 0..30 {
                let m = (a + b) / 2.0;
                if vmaf_at(&p, m, fl) >= target {
                    a = m;
                } else {
                    b = m;
                }
            }
            a
        };
        c = ((lo / step).ceil() * step).max((c / step + 1e-9).floor() * step);
        // (with only one point the size is unknown -> check after the next encode)
        while p.len() > 1 && c < self.cq_max && size_at(&p, c) > SRC_SIZE_LIMIT * self.src_bytes[i] as f64 {
            c += step; // never get larger than the source
        }
        c
    }

    /// Best point of the scene measured so far: the smallest file that holds the target (with tolerance).
    fn best(&self, i: usize, target: f64) -> Cq {
        let p = self.snapshot(i);
        let mut fit: Vec<Cq> = p.iter().filter(|(_, v)| v.size <= self.src_bytes[i]).map(|(c, _)| *c).collect();
        if fit.is_empty() {
            fit = p.keys().copied().collect();
        }
        let fl = self.floor;
        let good = fit.iter().copied().filter(|c| p[c].score(fl) >= target - self.env.job.smart.tol_low).max();
        match good {
            Some(c) => c,
            None => fit.iter().copied().max_by(|a, b| p[a].score(fl).total_cmp(&p[b].score(fl))).unwrap(),
        }
    }

    fn on_target(&self, i: usize, target: f64) -> bool {
        let p = self.snapshot(i);
        let (c, s) = (self.best(i, target), &self.env.job.smart);
        let v = p[&c].score(self.floor);
        if v < target - s.tol_low {
            return false;
        }
        // Small stuff: holds the target and is tiny anyway -> don't chase a higher level
        let (a, b) = self.chunks[i];
        let tiny = (p[&c].size as f64) < SMALL_STOP * self.src_rate * (b - a) as f64;
        tiny || v <= target + s.tol_high
    }

    // ---- pass 1 and pass 2 --------------------------------------------------

    /// One scene completely: probes (pass 1), then encode + measure until the target is hit (pass 2).
    /// `probes` = starting points (normally both probes; after learning only one estimated level).
    fn search(&self, i: usize, target: f64, probes: &[f64]) -> Result<(), String> {
        if probes.len() >= 2 && self.snapshot(i).is_empty() {
            if let Some(r) = self.short_range(i) {
                return self.search_short(i, target, probes, r);
            }
        }
        self.eval(i, probes)?;
        for _ in 0..=self.env.job.smart.refine {
            if self.on_target(i, target) || self.eval(i, &[self.cq_for(i, target)])? == 0 {
                break; // target hit, or the curve doesn't suggest anything new
            }
        }
        Ok(())
    }

    /// Frames for the short probe: `short_probe` seconds from the middle of the scene. None = off or scene too short
    /// (below twice that it doesn't pay off, then the whole scene is probed as before).
    fn short_range(&self, i: usize) -> Option<(usize, usize)> {
        let s = self.env.job.smart.short_probe;
        if s <= 0.0 {
            return None;
        }
        let (a, b) = self.chunks[i];
        let len = ((s / self.fdur).round() as usize).max(1);
        if b - a < 2 * len {
            return None;
        }
        let sa = a + (b - a - len) / 2;
        Some((sa, sa + len))
    }

    /// Short probes: encode + measure both probe levels only on the piece r. Sizes are extrapolated to the whole scene
    /// (only for the estimate; the final version is really measured). The probe files are deleted right away.
    fn eval_short(&self, i: usize, r: (usize, usize), cqs: &[f64]) -> Result<BTreeMap<Cq, Point>, String> {
        let sizes = {
            let _slot = self.gpu.take(cqs.len());
            self.encode_range(i, r, cqs, Self::short_name)?
        };
        let vm = {
            let _slot = self.cpu.take(cqs.len());
            self.vmaf_range(i, r, cqs, Self::short_name)?
        };
        let (a, b) = self.chunks[i];
        let scale = (b - a) as f64 / (r.1 - r.0) as f64;
        let mut p = BTreeMap::new();
        for ((&c, &size), &(vmaf, vmin, p5, _)) in cqs.iter().zip(&sizes).zip(&vm) {
            let _ = std::fs::remove_file(self.work.join(Self::short_name(i, c)));
            p.insert(key(c), Point { size: (size as f64 * scale) as u64, vmaf, vmin, p5 });
        }
        self.enc_frames.fetch_add(cqs.len() * (r.1 - r.0), SeqCst);
        Ok(p)
    }

    /// A scene with short probes: estimate the level from the short probes, encode + measure the whole scene, correct if needed.
    /// If there is only one real measurement, the slope (VMAF per level) comes from the short probes.
    fn search_short(&self, i: usize, target: f64, probes: &[f64], r: (usize, usize)) -> Result<(), String> {
        let sp = self.eval_short(i, r, probes)?;
        let fl = self.floor;
        let slope = {
            let (lo, hi) = (sp.iter().next().unwrap(), sp.iter().next_back().unwrap());
            let s = (lo.1.score(fl) - hi.1.score(fl)) / (val(*hi.0) - val(*lo.0));
            if s.is_finite() && s > 0.0 { s.clamp(0.2, 3.0) } else { SLOPE_DEFAULT }
        };
        self.eval(i, &[self.cq_for_pts(i, &sp, target, slope)])?;
        // The estimate from the short probe is less exact: one attempt more than usual, so that no scene stays below the target
        for _ in 0..=self.env.job.smart.refine {
            if self.on_target(i, target) {
                break;
            }
            let p = self.snapshot(i);
            let next = if p.len() >= 2 { self.cq_for(i, target) } else { self.cq_for_pts(i, &p, target, slope) };
            if self.eval(i, &[next])? == 0 {
                break;
            }
        }
        Ok(())
    }

    /// Learn from the probes of the pilot scenes: typical target level (median of the estimates) and VMAF loss per level.
    fn learn(&self, pilots: &[usize], target: f64) -> Option<(f64, f64)> {
        let m = median(pilots.iter().map(|&i| self.cq_for(i, target)).collect())?;
        let slopes: Vec<f64> = pilots
            .iter()
            .filter_map(|&i| {
                let (xs, ys) = curve(&self.snapshot(i), false, self.floor);
                if xs.len() < 2 {
                    return None;
                }
                // the two points around the target (otherwise the two at the edge)
                let k = ys.iter().position(|&y| y < target).unwrap_or(ys.len() - 1).clamp(1, xs.len() - 1);
                let s = (ys[k - 1] - ys[k]) / (xs[k] - xs[k - 1]);
                (s.is_finite() && s > 0.0).then_some(s)
            })
            .collect();
        let k = median(slopes).unwrap_or(SLOPE_DEFAULT).clamp(0.2, 3.0);
        Some((m, k))
    }

    fn run_quality(&self, target: f64) -> Result<(Vec<f64>, f64), String> {
        let n = self.chunks.len();
        // most difficult scenes (highest bitrate) first, so that no big scene is left running alone at the end
        let mut idx: Vec<usize> = (0..n).collect();
        idx.sort_by_key(|&i| std::cmp::Reverse(self.src_bytes[i]));
        let all = || (0..n).map(|i| val(self.best(i, target))).collect::<Vec<f64>>();
        let probes = &self.env.job.smart.probes;
        if !self.env.job.smart.pilot || n < PILOT_MIN_SCENES {
            self.sink.log(&format!("Pass 1+2 – je Szene: Proben, dann gezielt auf VMAF {target} encoden + nachmessen"));
            *self.span.lock().unwrap() = (0.06, 0.90);
            self.parallel(&idx, "Szenen encoden + messen", |&i| self.search(i, target, probes))?;
            return Ok((all(), target));
        }
        // 1) a few evenly spread scenes get both probes (only one step, so that nobody waits long)
        let mut pilots: Vec<usize> = (0..PILOTS).map(|j| (j * 2 + 1) * n / (PILOTS * 2)).collect();
        pilots.dedup();
        self.sink.log(&format!("Lernen – {} Szenen mit beiden Proben, dann alle gezielt auf VMAF {target}", pilots.len()));
        let share = 0.90 * pilots.len() as f64 / n as f64 * 0.5;
        *self.span.lock().unwrap() = (0.06, share);
        self.parallel(&pilots, "Lernen", |&i| self.eval(i, probes).map(|_| ()))?;
        let Some((m, k)) = self.learn(&pilots, target) else {
            return Err("Lernen aus den Proben-Szenen fehlgeschlagen.".into());
        };
        *self.slope.lock().unwrap() = k;
        let start = ((m / self.step).round() * self.step).clamp(self.cq_min, self.cq_max);
        self.sink.log(&format!("Gelernt: typische Stufe {m:.2}, {k:.2} VMAF je Stufe → übrige Szenen starten mit einer Probe bei {start:.2}"));
        // 2) all scenes: the pilot scenes already have their probes, the others start with only one
        *self.span.lock().unwrap() = (0.06 + share, 0.90 - share);
        self.parallel(&idx, "Szenen encoden + messen", |&i| {
            let first = if pilots.contains(&i) { probes.as_slice() } else { std::slice::from_ref(&start) };
            self.search(i, target, first)
        })?;
        Ok((all(), target))
    }

    /// `hard` = the size is a limit (target size in MB), otherwise only a guide (percent, bitrate).
    fn run_size(&self, target_bytes: f64, hard: bool) -> Result<(Vec<f64>, f64), String> {
        let idx: Vec<usize> = (0..self.chunks.len()).collect();
        let rounds = self.env.job.smart.refine + 1;
        self.sink.log("Pass 1 – Analyse");
        *self.span.lock().unwrap() = (0.06, 0.44);
        self.parallel(&idx, "Pass 1 · Proben", |&i| self.eval(i, &self.env.job.smart.probes).map(|_| ()))?;
        self.sink.log(&format!("Pass 2 – Encode auf Zielgröße {:.1} MB (Video)", target_bytes / 1048576.0));
        let mut best: Option<(f64, Vec<f64>, f64)> = None; // (deviation, choice, VMAF target) of the best round so far
        let mut aim = target_bytes;
        for rnd in 0..rounds + if hard { 2 } else { 0 } {
            if rnd >= rounds && best.is_some() {
                break; // the additional rounds only exist as long as nothing fits below the limit
            }
            // look for the same quality for all scenes that fits into the budget
            let (mut lo, mut hi) = (0.0f64, 100.0f64);
            for _ in 0..40 {
                let v = (lo + hi) / 2.0;
                let sum: f64 = idx.iter().map(|&i| size_at(&self.snapshot(i), self.cq_for(i, v))).sum();
                if sum <= aim {
                    lo = v;
                } else {
                    hi = v;
                }
            }
            let v = lo;
            let choice: Vec<(usize, f64)> = idx.iter().map(|&i| (i, self.cq_for(i, v))).collect();
            *self.span.lock().unwrap() = ((0.50 + 0.46 * rnd as f64 / rounds as f64).min(0.94), 0.46 / rounds as f64);
            let label = if rnd == 0 { "Pass 2 · Encode".to_string() } else { format!("Pass 2 · Nachbessern {rnd}") };
            let new = self.parallel(&choice, &label, |&(i, cq)| self.eval(i, &[cq]).map(|_| ()))?;
            if new == 0 && best.is_some() {
                break; // nothing new left to learn
            }
            let total: f64 = choice.iter().map(|&(i, cq)| self.snapshot(i)[&key(cq)].size as f64).sum();
            let dev = (total - target_bytes) / target_bytes;
            self.sink.log(&format!("Größe: {:.1} MB ({:+.1} % zum Ziel), angepeilte VMAF {v:.1}", total / 1048576.0, dev * 100.0));
            let over = hard && dev > 0.0;
            if !over && best.as_ref().is_none_or(|b| dev.abs() < b.0) {
                best = Some((dev.abs(), choice.iter().map(|c| c.1).collect(), v));
            }
            if !over && dev.abs() <= SIZE_TOLERANCE {
                break;
            }
            if over {
                aim = target_bytes * 0.985; // better just below it next time
            }
        }
        if let Some((_, choice, v)) = best {
            return Ok((choice, v));
        }
        // Everything slightly too large: take the best selection from the finished versions that fits
        self.best_below(target_bytes)
    }

    /// Best selection from the versions already measured that has at most `room` bytes together: (level per scene, weakest score).
    fn best_below(&self, room: f64) -> Result<(Vec<f64>, f64), String> {
        let all: Vec<Vec<budget::Version>> = (0..self.chunks.len())
            .map(|i| self.snapshot(i).iter().map(|(c, p)| budget::Version { cq: val(*c), bytes: p.size as f64, quality: p.score(self.floor) }).collect())
            .collect();
        let choice = budget::selection(&all, room).ok_or_else(|| budget::TOO_SMALL.to_string())?;
        let lowest = choice.iter().enumerate().map(|(i, &k)| all[i][k].quality).fold(f64::MAX, f64::min);
        Ok((choice.iter().enumerate().map(|(i, &k)| all[i][k].cq).collect(), lowest))
    }

    /// Append all scenes and add audio/subtitles from the source.
    fn assemble(&self, choice: &[f64], target: &Path) -> Result<(), String> {
        ff::run(Some(self.env.ctx), self.merge_cmd(&self.chunks, &|i| Self::chunk_name(i, choice[i]), target, None)?)?;
        self.all_there(ff::count_frames(self.env.tools, Some(self.env.ctx), target)?)
    }

    fn all_there(&self, got: usize) -> Result<(), String> {
        if got != self.b0 - self.a0 {
            return Err(format!("Ausgabe hat {got} Bilder, erwartet {} – Datei wurde verworfen.", self.b0 - self.a0));
        }
        Ok(())
    }

    /// The command for joining. `reserve`: keep this many bytes free for the index at the start of an MP4,
    /// instead of rewriting the finished file once more for `faststart`.
    fn merge_cmd(&self, chunks: &[(usize, usize)], name: &dyn Fn(usize) -> String, target: &Path, reserve: Option<usize>) -> Result<std::process::Command, String> {
        let mut list = String::from("ffconcat version 1.0\n");
        for (i, &(a, b)) in chunks.iter().enumerate() {
            list += &format!("file '{}'\nduration {:.6}\n", name(i), self.t(b) - self.t(a));
        }
        std::fs::write(self.work.join("concat.txt"), list).map_err(|e| e.to_string())?;
        let n = self.pts.len();
        let off = self.pts[0] - self.t0;
        let mut c = ff::cmd(&self.env.tools.ffmpeg);
        c.current_dir(&self.work).args(BASE_ARGS);
        if self.a0 == 0 && off > 0.001 {
            c.args(["-itsoffset", &format!("{off:.6}")]); // the video starts later than the audio in the source
        }
        c.args(["-protocol_whitelist", "file,http,tcp", "-f", "concat", "-safe", "0", "-i", "concat.txt"]);
        if self.a0 > 0 {
            c.args(["-ss", &format!("{:.6}", self.pts[self.a0] - self.t0)]);
        }
        if self.b0 < n {
            let lead = if self.a0 == 0 { off } else { 0.0 };
            c.args(["-t", &format!("{:.6}", self.t(self.b0) - self.t(self.a0) + lead)]);
        }
        c.arg("-i").arg(&self.env.audio_src).args(["-map", "0:v:0", "-c:v", "copy"]);
        // MKV rounds times to milliseconds. Without a setting ffmpeg guesses 62.5 instead of 60 frames/s from that for HEVC and H.264
        if crate::jobs::ext_of(target) == "mkv" {
            if let Some(r) = nominal_rate(&self.pts[self.a0..self.b0]) {
                c.args(["-r:v:0", r]); // when copying this is only an entry in the header, times and frames stay
            }
        }
        stream_args(self.env.job, 1, self.env.info.audio.len(), target, &mut c);
        if self.a0 == 0 {
            // Without a seek there is no audio from before the cut, only the encoder delay. If that is missing,
            // the player skips real audio instead: 21 ms, up to 0.5 s with losslessly cut MP4s.
            c.args(["-copypriorss", "1"]);
        }
        if let Some(bytes) = reserve {
            c.args(["-movflags", "-faststart", "-moov_size", &bytes.to_string()]); // takes back the `+faststart` from above
        }
        c.args(["-progress", "pipe:1"]).arg(target);
        Ok(c)
    }

    /// Already begin with joining (Turbo only). None = doesn't pay off or doesn't work, then it is done at the end.
    fn start_joiner(&self, chunks: &[(usize, usize)]) -> Option<joiner::Joiner<'a>> {
        let (secs, job) = (self.t(self.b0) - self.t(self.a0), self.env.job);
        if secs < JOINER_FROM || std::env::var_os("G2P_FLUSS").is_some_and(|v| v == "0") {
            return None;
        }
        let mp4 = job.faststart && crate::jobs::ext_of(self.target) == "mp4";
        let reserve = mp4.then(|| moov_reserve(self.b0 - self.a0, secs, self.env.info.audio.len(), job.video.codec == "av1"));
        joiner::Joiner::start(self.env.ctx, chunks.len(), false, |url| self.merge_cmd(chunks, url, self.target, reserve)).ok()
    }

    /// Finish the joining that runs on the side. Ok(false) = it has to be done again at the end.
    fn end_joiner(&self) -> Result<bool, String> {
        let Some(f) = self.joiner.lock().unwrap().take() else { return Ok(false) };
        let r = f.finish().and_then(|n| self.all_there(n)).and_then(|_| match crate::jobs::ext_of(self.target).as_str() {
            // MP4 has an index of all frames, that is read quickly
            "mp4" => self.all_there(ff::listed_frames(self.env.tools, Some(self.env.ctx), self.target)?),
            _ => Ok(()),
        });
        match r {
            Ok(()) => Ok(true),
            Err(e) if e == CANCELLED => Err(e),
            Err(e) => {
                let _ = std::fs::remove_file(self.target);
                self.sink.log(&format!("Hinweis: Zusammenfügen nebenher ging nicht, es wird jetzt nachgeholt. ({e})"));
                Ok(false)
            }
        }
    }
}

/// From this length on (seconds) it already joins while Turbo is running.
const JOINER_FROM: f64 = 3.0;

/// Space for the index of an MP4. Per frame size, position, group and duration, with B-frames also the order.
/// Measured at a good 17 bytes per packet. Too much stays as a gap (below 0.1 % of the file), too little means doing it again at the end.
fn moov_reserve(frames: usize, secs: f64, tracks: usize, av1: bool) -> usize {
    let audio = (secs * 60.0) as usize * tracks;
    200_000 + frames * if av1 { 26 } else { 34 } + audio * 24
}

impl Smart<'_> {
    /// Run Turbo. If it doesn't work, the job ends with the reason: it never switches to another method
    /// on its own. Only passing problems get a second attempt.
    fn run_turbo(&mut self, mut warm: Option<Warm>, packets: &[Packet], csum: &[u64], at_fault: &AtomicBool, room: Option<f64>) -> Result<Vec<adaptive::Outcome>, String> {
        if room.is_some_and(|p| p <= 0.0) {
            return Err(budget::TOO_SMALL.into());
        }
        let exe = ff::native_exe(self.env.tools).ok_or_else(|| no_turbo("g2pnv.exe fehlt neben dem Programm"))?;
        let normal = std::mem::replace(&mut self.work, PathBuf::new());
        self.work = normal.with_extension("turbo");
        let mut again = true;
        let mut mishaps = 0;
        loop {
            let r = std::fs::create_dir_all(&self.work)
                .map_err(|e| format!("Arbeitsordner {}: {e}", self.work.display()))
                .and_then(|_| match room {
                    Some(p) => self.turbo_budget(&exe, warm.take(), packets, csum, p),
                    None => self.turbo(&exe, warm.take(), packets, csum, None),
                });
            let e = match r {
                Ok(v) => return Ok(v),
                Err(e) => e,
            };
            wipe(&self.work);
            if e == CANCELLED || e == TOO_BIG || e == budget::TOO_SMALL {
                self.work = normal;
                return Err(e);
            }
            if turbo::source_fault(&e) {
                self.work = normal;
                at_fault.store(true, SeqCst);
                return Err(e); // source.rs prepares it and tries again
            }
            // If several files are running at once, an error in one takes down the helpers of the others. That doesn't count as an attempt here.
            let with = e == pool::DEAD && mishaps < 3;
            mishaps += with as usize;
            if !(with || std::mem::take(&mut again)) || turbo::lasting(&e) {
                self.work = normal;
                return Err(no_turbo(&turbo::plain(&e)));
            }
            self.encodes.store(0, SeqCst);
            self.enc_frames.store(0, SeqCst);
            self.sink.log(&format!("Hinweis: Turbo wird noch einmal versucht. ({})", turbo::plain(&e)));
        }
    }
}

/// Bytes left for the video with a limit in MB: minus audio and index of the file.
/// The index needs a good 17 bytes per packet (measured, see `moov_reserve`), at 60 frames/s and 10 MB that is almost one percent.
fn room_for_video(job: &crate::jobs::Job, info: &ff::MediaInfo, packets: &[Packet], dur: f64, share: f64, frames: usize) -> f64 {
    let tracks = if job.audio.mode == "none" { 0 } else { info.audio.len() };
    let audio = match job.audio.mode.as_str() {
        "none" => 0.0,
        "copy" => info.size.saturating_sub(packets.iter().map(|p| p.size).sum()) as f64 * dur / info.duration.max(dur),
        _ => crate::jobs::audio_bytes(job, info, dur) * 1.01,
    };
    let index_bytes = 8192.0 + 18.0 * (frames as f64 + dur * 47.0 * tracks as f64);
    job.smart.size_mb * 1048576.0 * share - audio - index_bytes
}

fn no_turbo(why: &str) -> String {
    format!("Turbo geht hier nicht: {why}. Das Original ist unverändert.")
}

/// MPEG-TS/-PS have no index of the key frames, ffmpeg only seeks roughly there.
fn rough_seek(src: &Path) -> bool {
    use std::io::Read;
    let mut b = [0u8; 400];
    if std::fs::File::open(src).and_then(|mut f| f.read_exact(&mut b)).is_err() {
        return false;
    }
    (b[0] == 0x47 && b[188] == 0x47) || (b[4] == 0x47 && b[196] == 0x47) || b[..4] == [0, 0, 1, 0xBA]
}

/// Is there something in a working folder that a new run can go on with?
fn resumable(dir: &Path) -> bool {
    names(dir).iter().any(|n| n.starts_with("state_") || (n == "state.json" && std::fs::read_to_string(dir.join(n)).is_ok_and(|t| t.contains("\"vmaf\""))))
}

fn names(dir: &Path) -> Vec<String> {
    dir.read_dir().map(|d| d.flatten().map(|f| f.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
}

/// Only our own temporary files? A foreign folder that happens to have this name must never be deleted.
fn ours(dir: &Path) -> bool {
    let scene = |n: &str| n.len() > 6 && n.starts_with(['c', 's']) && n[1..6].bytes().all(|b| b.is_ascii_digit());
    names(dir).iter().all(|n| {
        let part = n.strip_prefix("tmp_").or(n.strip_prefix('v')).unwrap_or(n);
        scene(part) || n.starts_with("tmp_") || n.starts_with("mv_") || n.starts_with("state") || n == "concat.txt" || n == "probe.mkv"
    })
}

/// Usual frame rate for these times. None if none fits or the distances vary.
fn nominal_rate(pts: &[f64]) -> Option<&'static str> {
    const RATES: [(f64, &str); 16] = [(24000.0 / 1001.0, "24000/1001"), (24.0, "24"), (25.0, "25"), (30000.0 / 1001.0, "30000/1001"), (30.0, "30"), (48.0, "48"), (50.0, "50"),
        (60000.0 / 1001.0, "60000/1001"), (60.0, "60"), (90.0, "90"), (100.0, "100"), (120000.0 / 1001.0, "120000/1001"), (120.0, "120"), (144.0, "144"), (165.0, "165"), (240.0, "240")];
    if pts.len() < 3 {
        return None;
    }
    let step = (pts[pts.len() - 1] - pts[0]) / (pts.len() - 1) as f64;
    let (rate, name) = RATES.into_iter().min_by(|a, b| (a.0 * step - 1.0).abs().total_cmp(&(b.0 * step - 1.0).abs()))?;
    let odd = pts.windows(2).filter(|w| (w[1] - w[0] - 1.0 / rate).abs() > 0.0015).count();
    ((rate * step - 1.0).abs() < 0.004 && odd * 50 <= pts.len()).then_some(name)
}

/// Delete a working folder, but only if there is really nothing foreign in it.
fn wipe(dir: &Path) {
    if ours(dir) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// If a foreign folder already has one of the three names, the working folder gets a number.
fn free_base(base: PathBuf) -> PathBuf {
    let foreign = |b: &Path| [b.with_extension("adaptive.work"), b.with_extension("turbo"), b.to_path_buf()].iter().any(|d| d.is_dir() && !ours(d));
    if !foreign(&base) {
        return base;
    }
    (2..100).map(|n| base.with_extension(format!("{n}.work"))).find(|b| !foreign(b)).unwrap_or(base)
}

pub fn run(mut inp: Input) -> Result<Part, String> {
    inp.work = free_base(inp.work);
    let (base, keep) = (inp.work.clone(), inp.env.job.smart.keep_work);
    let r = source::with_prepared(inp);
    if !keep {
        // Done: also remove the saved states of earlier, cancelled runs. Otherwise only what a run can continue with stays.
        for dir in [base.with_extension("adaptive.work"), base.with_extension("turbo"), base] {
            if dir.is_dir() && (r.is_ok() || !resumable(&dir)) {
                wipe(&dir);
            }
        }
    }
    r
}

fn run_inner(inp: Input) -> Result<Part, String> {
    let started = Instant::now();
    let (env, sink) = (inp.env, inp.sink);
    let (job, info, tools) = (env.job, env.info, env.tools);
    let cfg = &job.smart;
    if !tools.vmaf {
        return Err(format!("Dieses ffmpeg kann kein VMAF (libvmaf fehlt): {}", tools.ffmpeg));
    }
    if cfg.measure == "gpu" && !tools.vmaf_cuda {
        return Err("Messung auf der Grafikkarte gewählt, aber dieses ffmpeg hat kein libvmaf_cuda.".into());
    }
    let mut probes: Vec<f64> = cfg.probes.clone();
    probes.sort_by(f64::total_cmp);
    probes.dedup();
    let auto = adaptive::enabled(job);
    if !auto && probes.len() < 2 {
        return Err("Für die Analyse braucht es mindestens zwei Proben-Stufen.".into());
    }
    if inp.packets.len() < 2 {
        return Err("Zu wenige Bilder mit Zeitstempel. Bei H.264 in einer AVI-Datei fehlen sie oft: dann „Einfach encoden“ benutzen.".into());
    }
    let lace = cfg.turbo && info.interlaced;
    let doubled = if lace { source::double_frames(inp.packets, 1.0 / info.fps.max(1.0)) } else { Vec::new() };
    let packets = if lace { &doubled[..] } else { inp.packets };
    let pts: Vec<f64> = packets.iter().map(|p| p.pts).collect();
    let n = pts.len();
    let fdur = (pts[n - 1] - pts[0]) / (n - 1) as f64; // mean frame duration
    let t0 = info.start.min(pts[0]);
    let (a0, b0) = match inp.seg {
        None => (0, n),
        Some((s, e)) => (
            pts.partition_point(|&p| p - t0 < s - fdur / 2.0),
            pts.partition_point(|&p| p - t0 < e - fdur / 2.0),
        ),
    };
    if b0 < a0 + 2 {
        return Err("Der gewählte Bereich ist zu kurz.".into());
    }
    let mut csum: Vec<u64> = vec![0];
    for p in packets {
        csum.push(csum.last().unwrap() + p.size);
    }
    let src_video_bytes = csum[b0] - csum[a0];
    let shape = Shape::of(env)?;
    shape.fits(&job.video.codec)?;
    let wanted = Metric::chosen(&cfg.metric, cfg.turbo).filter(|_| cfg.target == "vmaf");
    if let (Some(w), false) = (wanted, cfg.turbo) {
        return Err(format!("{} gibt es nur mit Turbo. Bitte Turbo einschalten oder mit VMAF messen.", w.name()));
    }
    let scale = wanted.filter(|w| turbo::can_measure(*w, shape.hdr.is_some(), 1.0 / fdur)).map(|w| turbo::scale(w, &job.video.codec, if w == Metric::Cvvdp { cfg.cvvdp } else { cfg.ssimu2 }));
    let pix = if shape.ten { "yuv420p10le" } else { "yuv420p" };
    // Measuring on the GPU only with an 8-bit source (libvmaf_cuda doesn't take 10 bit directly). A 10-bit output from an
    // 8-bit source works all the same: scale_cuda converts the version to 8 bit on the card (measured: practically the same value).
    let src10 = shape::deep(&info.pix_fmt);
    let gpu_vmaf = tools.vmaf_cuda && cfg.measure != "cpu" && !src10;
    let qp = cfg.rc == "qp";
    let sub = if auto { 1 } else if cfg.subsample > 0 { cfg.subsample } else if gpu_vmaf { 1 } else { 5 };
    let cpus = std::thread::available_parallelism().map(|x| x.get()).unwrap_or(8);
    let mut s = Smart {
        env,
        sink,
        work: inp.work,
        keys: if rough_seek(&env.src) { (0..n).filter(|&i| packets[i].key).collect() } else { Vec::new() },
        fdur,
        t0,
        a0,
        b0,
        chunks: Vec::new(),
        src_bytes: Vec::new(),
        src_rate: src_video_bytes as f64 / (b0 - a0).max(1) as f64,
        pix,
        goal: if scale.is_some() { 93.0 } else { shape.goal(cfg.vmaf) },
        weighted: Mutex::new(BTreeMap::new()),
        scale,
        // shorter edge: a portrait video with 1080×1920 isn't 4K
        model: if shape.w.min(shape.h) > 1440 { "vmaf_4k_v0.6.1" } else { "vmaf_v0.6.1" },
        gpu_vmaf,
        sub,
        cq_min: if cfg.cq_min > 0.0 { cfg.cq_min.clamp(1.0, 50.0) } else { 10.0 },
        step: if qp && job.video.codec == "hevc" { 1.0 } else { CQ_STEP },
        qp,
        floor: if cfg.floor_drop > 0.0 { cfg.floor_drop } else if qp { QP_FLOOR_DROP } else { 0.0 },
        slope: Mutex::new(SLOPE_DEFAULT),
        cq_max: {
            let top = if job.video.codec == "av1" { 55.0 } else { 48.0 };
            if cfg.cq_max > 0.0 { cfg.cq_max.clamp(1.0, top) } else { top }
        },
        gpu: Slots::new(cfg.workers),
        cpu: Slots::new(if gpu_vmaf { GPU_VMAF_JOBS } else { cpus / VMAF_THREADS }),
        points: Vec::new(),
        encodes: AtomicUsize::new(0),
        enc_frames: AtomicUsize::new(0),
        warned: AtomicBool::new(false),
        sw_decode: AtomicBool::new(false),
        sig: String::new(),
        save_lock: Mutex::new(()),
        span: Mutex::new((0.0, 1.0)),
        native: if auto && tools.vmaf_cuda && cfg.measure != "cpu" {
            // 4K needs 2.5 GB of graphics memory and more per helper, with 10 bit almost 4 GB
            let load = shape.w as f64 * shape.h as f64 * if shape.ten { 2.0 } else { 1.0 };
            let max = if load > 1.2e7 { 3 } else if load > 5e6 && info.codec != "av1" { 4 } else { cfg.workers };
            ff::native_exe(tools).map(|e| native::Native::new(e, env.ctx, max.min(cfg.workers)))
        } else {
            None
        },
        native_off: AtomicBool::new(false),
        target: inp.target,
        stage: inp.stage,
        lace,
        joiner: Mutex::new(None),
        whole_film: AtomicBool::new(false),
        shape,
        pts,
    };
    let dur = s.t(b0) - s.t(a0);
    sink.log(&format!(
        "Quelle: {} {}x{} {:.2} fps, {} Bilder, {:.1} s, Video {:.1} MB ({:.1} Mbit/s)",
        info.codec,
        info.width,
        info.height,
        1.0 / fdur,
        b0 - a0,
        dur,
        src_video_bytes as f64 / 1048576.0,
        src_video_bytes as f64 * 8.0 / dur / 1e6
    ));
    match wanted.filter(|_| scale.is_none()) {
        Some(Metric::Ssimu2) => sink.log(&format!("Hinweis: SSIMULACRA 2 geht hier nur bei SDR. Dieses HDR-Video wird mit VMAF gemessen, Ziel {}.", cfg.vmaf)),
        Some(Metric::Cvvdp) => sink.log(&format!("Hinweis: CVVDP geht hier nur bis 240 Bilder je Sekunde. Dieses Video wird mit VMAF gemessen, Ziel {}.", cfg.vmaf)),
        None => {}
    }
    s.shape.explain(env, sink, scale.is_some_and(|k| k.metric == Metric::Cvvdp));
    if lace {
        sink.log(&format!("Halbbilder: Die Aufnahme besteht aus Streifen. Daraus werden {:.0} volle Bilder je Sekunde, so flüssig wie am Fernseher.", 1.0 / fdur));
    }
    if cfg.turbo {
        turbo::check(env, &s.shape).map_err(|why| no_turbo(&why) + " Hier hilft ein anderes Profil.")?;
    }
    let measure_text = |gpu: bool, sub: usize| {
        format!("{}, {}", if gpu { "Grafikkarte (libvmaf_cuda)" } else { "CPU (libvmaf)" }, if sub == 1 { "jedes Bild".to_string() } else { format!("jedes {sub}. Bild") }) + &s.shape.measure_note()
    };
    let measure = if let Some(k) = scale { format!("Grafikkarte ({}), jedes {}. Bild", k.metric.name(), turbo::spacing(k.metric, 1.0 / fdur)) + &s.shape.measure_note().replace(if k.metric == Metric::Cvvdp { ", HDR: nur Richtwert" } else { "\0" }, "") } else if cfg.turbo { measure_text(true, 1) + if cfg.calm && cfg.target == "vmaf" { ", ruhige Stellen bevorzugt" } else { "" } } else { measure_text(gpu_vmaf || s.native.is_some(), sub) };
    sink.log(&format!("Messung: {measure}"));

    if gpu_vmaf || cfg.turbo {
        sink.log(&match ff::cuda_cache() {
            Some(p) => format!("CUDA-Cache schreibbar: {}", p.display()),
            None => "CUDA-Cache deaktiviert oder nicht beschreibbar – Treibereinstellung bleibt erhalten.".into(),
        });
    }
    if s.cq_min >= s.cq_max {
        return Err("Die untere CQ-Grenze muss kleiner als die obere sein.".into());
    }
    let mut plans = Vec::new();
    let mut learned = None;
    let room = (cfg.target == "size").then(|| room_for_video(job, info, packets, dur, inp.share, b0 - a0));
    let fast = if cfg.turbo { Some(s.run_turbo(inp.warm, packets, &csum, inp.at_fault, room)?) } else { None };
    let turbo_used = fast.is_some();
    let mtime = env.audio_src.metadata().and_then(|m| m.modified()).ok().and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs_f64());
    let (mut choice, target) = if auto || turbo_used {
        if !turbo_used {
            s.work = s.work.with_extension("adaptive.work");
        }
        s.sig = json!({"v": env!("CARGO_PKG_VERSION"), "src": env.audio_src, "mtime": mtime, "size": info.size,
            "video": job.video, "smart": cfg, "model": s.model, "gpu": gpu_vmaf, "ffmpeg": tools.version}).to_string();
        let results = match fast {
            Some(r) => r,
            None => {
                std::fs::create_dir_all(&s.work).map_err(|e| format!("Arbeitsordner {}: {e}", s.work.display()))?;
                let (results, model) = match s.pipeline(&csum, packets) {
                    Err(e) if e == TOO_BIG => {
                        wipe(&s.work); // none of this will be needed
                        return Err(e);
                    }
                    r => r?,
                };
                learned = Some(model);
                results
            }
        };
        for result in results {
            s.chunks.push(result.range);
            s.src_bytes.push(csum[result.range.1]-csum[result.range.0]);
            plans.push((result.preset, (!turbo_used).then_some(result.predicted), result.window, result.cq));
            s.points.push(Mutex::new(result.points));
        }
        (plans.iter().map(|p| p.3).collect(), s.goal)
    } else {
        if cfg.adaptive {
            sink.log("Klassische Suche für diese Kombination aus Ziel, Regelung und Encoder-Einstellungen.");
        }
        sink.progress("Szenen suchen", 0.01, "");
        let t = Instant::now();
        let cuts = s.detect_scenes()?;
        s.chunks = s.build_chunks(&cuts);
        s.src_bytes = s.chunks.iter().map(|&(a, b)| csum[b] - csum[a]).collect();
        s.points = s.chunks.iter().map(|_| Mutex::new(BTreeMap::new())).collect();
        sink.log(&format!("Szenen: {} Schnitte erkannt → {} Abschnitte ({:.0} s)", cuts.len(), s.chunks.len(), t.elapsed().as_secs_f64()));

        // Working folder + saved state (so that a cancelled run can continue)
        s.sig = json!({"v": env!("CARGO_PKG_VERSION"), "src": env.audio_src.to_string_lossy(), "size": info.size, "mtime": mtime,
            "chunks": s.chunks, "enc": s.enc_args(0.0), "sub": sub, "model": s.model, "pix": pix, "bild": s.shape.cpu()})
        .to_string();
        s.load_state();
        std::fs::create_dir_all(&s.work).map_err(|e| format!("Arbeitsordner {}: {e}", s.work.display()))?;
        if cfg.target == "vmaf" {
            s.run_quality(s.goal)?
        } else {
            let tb = match cfg.target.as_str() {
                "percent" => src_video_bytes as f64 * cfg.percent / 100.0,
                "bitrate" => cfg.bitrate_k * 1000.0 / 8.0 * dur,
                _ => room.unwrap_or(0.0),
            };
            if tb < 0.01 * src_video_bytes as f64 {
                return Err("Die Zielgröße ist zu klein für dieses Video (weniger als 1 % der Quelle).".into());
            }
            s.run_size(tb, cfg.target == "size")?
        }
    };
    sink.progress("Zusammenfügen", 0.97, "");
    // After the scenes no GPU is needed any more. The helpers can already
    // shut down while ffmpeg joins the finished packets.
    let pool = s.native.take();
    std::thread::scope(|scope| {
        if let Some(pool) = pool {
            scope.spawn(move || drop(pool));
        }
        if s.end_joiner()? {
            return Ok(());
        }
        s.assemble(&choice, inp.target)
    })?;
    // A limit in MB is meant for the finished file: weigh it, and if need be take a few scenes one level lower
    if cfg.target == "size" && inp.share > 0.999 {
        let limit = cfg.size_mb * 1048576.0;
        for _ in 0..3 {
            let actual = inp.target.metadata().map_err(|e| e.to_string())?.len() as f64;
            if actual <= limit {
                break;
            }
            let frame: f64 = choice.iter().enumerate().map(|(i, c)| s.snapshot(i)[&key(*c)].size as f64).sum();
            sink.log(&format!("Noch {:.0} KB zu groß, einzelne Stellen werden kleiner genommen.", (actual - limit) / 1024.0));
            choice = s.best_below(frame - (actual - limit) - 0.001 * limit)?.0;
            s.assemble(&choice, inp.target)?;
        }
        if inp.target.metadata().map_err(|e| e.to_string())?.len() as f64 > limit {
            return Err(budget::TOO_SMALL.into());
        }
    }
    if let Some(model) = learned {
        model.save(sink);
    }

    let note = |v: f64| scale.map_or(v, |k| k.note(v));
    let show = |v: f64| scale.map_or_else(|| format!("{v:.1}"), |k| k.metric.show(v));
    let target = scale.map_or(target, |k| k.target);
    let rows: Vec<SceneRow> = s
        .chunks
        .iter()
        .enumerate()
        .map(|(i, &(a, b))| {
            let p = s.snapshot(i);
            let pt = p[&key(choice[i])];
            SceneRow {
                metric: scale.map_or("", |k| k.metric.id()),
                preset: plans.get(i).map(|p|p.0.clone()).unwrap_or_else(|| job.video.preset.clone()),
                predicted_cq: plans.get(i).and_then(|p| p.1),
                vmaf_window: plans.get(i).map(|p| note(p.2)),
                steered: s.weighted.lock().unwrap().get(&a).copied(),
                start_s: ((s.pts[a] - s.pts[a0]) * 1000.0).round() / 1000.0,
                duration_s: ((s.t(b) - s.t(a)) * 1000.0).round() / 1000.0,
                frames: b - a,
                cq: choice[i],
                bytes: pt.size,
                source_bytes: s.src_bytes[i],
                vmaf: note(pt.vmaf),
                vmaf_min_frame: note(pt.vmin),
                vmaf_p5: note(pt.p5),
                attempts: p.len(),
                allowed: if s.whole_film.load(SeqCst) { steer::WEAK } else { 0.0 },
            }
        })
        .collect();
    let video_out: u64 = rows.iter().map(|r| r.bytes).sum();
    let frames = b0 - a0;
    let mean = rows.iter().map(|r| r.vmaf * r.frames as f64).sum::<f64>() / frames as f64;
    let worst = rows.iter().map(|r| r.vmaf).fold(f64::MAX, f64::min);
    let (cq_lo, cq_hi) = rows.iter().fold((f64::MAX, 0.0f64), |m, r| (m.0.min(r.cq), m.1.max(r.cq)));
    let out_size = inp.target.metadata().map(|m| m.len()).unwrap_or(0);
    let el = started.elapsed().as_secs_f64();
    let encodes = s.encodes.load(SeqCst);
    let discard = job.only_smaller && inp.seg.is_none() && out_size >= info.size;
    let mut report_file = None;
    if let (true, Some(path)) = (cfg.report && !discard, inp.report) {
        let report = json!({"version": env!("CARGO_PKG_VERSION"), "quelle": env.audio_src.to_string_lossy(), "ausgabe_bytes": out_size,
            "quelle_bytes": info.size, "video_quelle_bytes": src_video_bytes, "video_ausgabe_bytes": video_out,
            "messverfahren": scale.map_or("vmaf", |k| k.metric.id()), "vmaf_mittel": (mean * 100.0).round() / 100.0, "vmaf_schwaechste_szene": worst, "ziel_vmaf": (target * 100.0).round() / 100.0,
            "dauer_s": (el * 10.0).round() / 10.0, "encodes": encodes, "ffmpeg": tools.ffmpeg, "messung": measure,
            "adaptive": auto, "turbo": turbo_used, "breite": s.shape.w, "hoehe": s.shape.h, "hdr": s.shape.hdr, "encodierte_bilder": s.enc_frames.load(SeqCst),
            "einstellungen": job, "szenen": rows});
        report_file = Some((path, serde_json::to_string_pretty(&report).unwrap_or_default()));
    }
    if !cfg.keep_work {
        wipe(&s.work);
    }
    sink.log(&format!(
        "Fertig: Video {:.1} MB → {:.1} MB | {} {} im Schnitt, schwächste Szene {} | CQ {cq_lo}–{cq_hi} | {el:.0} s ({:.0} Bilder/s)",
        src_video_bytes as f64 / 1048576.0,
        video_out as f64 / 1048576.0,
        scale.map_or("VMAF", |k| k.metric.label()),
        show(mean),
        show(worst),
        frames as f64 / el
    ));
    Ok(Part { rows, frames, video_in: src_video_bytes, video_out, scale, target_vmaf: target, encodes, measure, report_file })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Quiet;
    impl Sink for Quiet {
        fn progress(&self, _: &str, _: f64, _: &str) {}
        fn log(&self, line: &str) {
            println!("{line}");
        }
    }

    #[test]
    fn only_own_folders_are_deleted() {
        let d = std::env::temp_dir().join(format!("gpu2pass-test-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        for n in ["c00000_q38.00.mkv", "tmp_00001.mkv", "tmp_00001.map", "tmp_c00002_q38.00.mkv", "vs00003_q26.00.json", "state_00000.json", "concat.txt"] {
            std::fs::write(d.join(n), "").unwrap();
        }
        assert!(ours(&d) && resumable(&d));
        std::fs::write(d.join("urlaub.mkv"), "").unwrap();
        assert!(!ours(&d));
        wipe(&d);
        assert!(d.join("urlaub.mkv").exists());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn room_for_the_index_is_enough() {
        // measured: 1200 frames of H.264 with B-frames and 20 s of AAC need 39,625 bytes
        assert!(super::moov_reserve(1200, 20.0, 1, false) > 200_000 + 39_625);
        // 32:29 min of AV1 with 60 frames/s and one audio track: 3,543,926 bytes needed
        let r = super::moov_reserve(116_916, 1948.6, 1, true);
        assert!(r > 4_500_000 && r < 7_000_000, "{r}");
    }

    #[test]
    fn usual_frame_rate_despite_rounded_times() {
        let at = |fps: f64, n: usize| (0..n).map(|k| (k as f64 / fps * 1000.0).round() / 1000.0).collect::<Vec<_>>();
        assert_eq!(nominal_rate(&at(60.0, 600)), Some("60"));
        assert_eq!(nominal_rate(&at(120.0, 5425)), Some("120"));
        assert_eq!(nominal_rate(&at(60000.0 / 1001.0, 3000)), Some("60000/1001"));
        assert_eq!(nominal_rate(&at(24000.0 / 1001.0, 3000)), Some("24000/1001"));
        assert_eq!(nominal_rate(&at(37.0, 600)), None);
        assert_eq!(nominal_rate(&(0..600).map(|k| k as f64 / 60.0 + if k % 3 == 0 { 0.006 } else { 0.0 }).collect::<Vec<_>>()), None, "schwankend");
        assert_eq!(nominal_rate(&[0.0, 0.02]), None);
    }

    #[test]
    fn foreign_folder_is_not_used() {
        let d = std::env::temp_dir().join(format!("gpu2pass-fremd-{}", std::process::id()));
        let base = d.join("Film.work");
        std::fs::create_dir_all(d.join("Film.turbo")).unwrap();
        assert_eq!(free_base(base.clone()), base, "leer darf er sein");
        std::fs::write(d.join("Film.turbo").join("Urlaub.txt"), "privat").unwrap();
        let other = free_base(base);
        assert_eq!((other.clone(), other.with_extension("turbo")), (d.join("Film.2.work"), d.join("Film.2.turbo")));
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Really cancelling in the middle of a run (needs the graphics card):
    /// G2P_JOB=job.json G2P_NACH=2.5 cargo test --release cancelling -- --ignored --nocapture
    #[test]
    #[ignore]
    fn cancelling_cleans_up() {
        let job: crate::jobs::Job = serde_json::from_str(&std::fs::read_to_string(std::env::var("G2P_JOB").unwrap()).unwrap()).unwrap();
        let after: f64 = std::env::var("G2P_NACH").unwrap().parse().unwrap();
        let tools = ff::find_tools(None).unwrap();
        let ctx = ff::Ctx::default();
        let start = Instant::now();
        let r = std::thread::scope(|s| {
            s.spawn(|| {
                std::thread::sleep(std::time::Duration::from_secs_f64(after));
                ctx.cancel();
            });
            crate::jobs::run_job(&tools, &ctx, &job, &Quiet)
        });
        println!("Rueckkehr {:.2} s nach dem Abbruch, Ergebnis {:?}", start.elapsed().as_secs_f64() - after, r.err());
        let dir = Path::new(&job.output).parent().unwrap();
        println!("Uebrig: {:?}", dir.read_dir().unwrap().flatten().map(|f| f.file_name()).collect::<Vec<_>>());
    }
}
