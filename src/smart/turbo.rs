// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Turbo: a single pass instead of scene search + probes + corrections.
//! The video is split into pieces of equal length, nine of them run at the same time (3 processes of g2pnv with 3 jobs each).
//! g2pnv scores every finished frame right away and adjusts the quality level of the running encoder.
//! Only pieces that still miss the target are encoded once more with a plan for the weak parts.
use super::adaptive::Outcome;
use super::pool::{self, PoolShare, Demand, PROCS, DEAD};
use super::*;
use crate::jobs::Job;

const JOBS: usize = 3; // jobs per process
/// Graphics memory in GiB: per process, per job, and per job and million pixels. VRAM_SPARE stays free for Windows.
const VRAM_PROC: f64 = 0.22;
const VRAM_JOB: f64 = 0.2;
const VRAM_PIXEL: f64 = 0.165;
/// 10 bit needs this much more graphics memory per frame. The frame check still works in 8 bit then (measured: 1.4 at 4K, 1.6 at 1440p).
const TEN_BIT: f64 = 1.7;
const VRAM_SPARE: f64 = 0.5;
/// Longest edge that NVDEC and NVENC accept (8K).
const MOST: u32 = 8192;
/// More pixels than this count as 4K.
pub(super) const UHD: f64 = 5.0e6;
/// Up to this many pixels per second (at ten times the speed) the encoder is fast enough for P2, above that P1.
pub(super) const P2_LIMIT: f64 = 2.3e9;
/// Between this limit and P2_LIMIT P2 alone is slightly too slow: every third piece runs with P1.
const P2_ONLY: f64 = 2.0e9;
/// HEVC and H.264: up to here (e.g. 1080p60) P2, above that P1. P4 would be 3–8 % smaller but only reaches 6–8×.
const P2_LIMIT_HEVC: f64 = 1.3e9;
/// From here on the video decoder of the card alone isn't enough: one job per process decodes on the CPU.
const CPU_DECODE_FROM: f64 = 2.0e9;
/// Fixed size: at most this many rounds, and it starts with this quality if nothing is given.
const ROUNDS: usize = 5;
const START_GOAL: f64 = 88.0;

/// Values of the controller in g2pnv, tuned on game and nature recordings at targets 90, 93 and 95 in all three formats.
/// `delay`/`wait`: how soon it learns the result · `cap`: calm frames count at most this much above the target · `carry`: it aims this much
/// higher to catch up · `again`: a piece with a wrong starting level may start over right away this many times.
const CONTROLLER: [(&str, f64); 7] = [("dip", 0.0), ("win_fast", 10.0), ("wait", 3.0), ("delay", 5.0), ("cap", 3.0), ("carry", 2.0), ("again", 2.0)];

/// SSIMULACRA 2 and CVVDP only compare every third frame, CVVDP even fewer at very high frame rates (each score always covers a
/// quarter of a second). The distance has to be odd: NVENC makes every second and fourth frame better, with an even distance the score
/// is off, for SSIMULACRA 2 by up to eleven points.
pub(super) fn spacing(metric: Metric, fps: f64) -> usize {
    match metric {
        Metric::Cvvdp if fps > 130.0 => 7,
        Metric::Cvvdp if fps > 75.0 => 5,
        _ => 3,
    }
}

/// Can Turbo measure this video this way? Otherwise it measures with VMAF.
pub(super) fn can_measure(metric: Metric, hdr: bool, fps: f64) -> bool {
    match metric {
        Metric::Ssimu2 => !hdr,
        Metric::Cvvdp => fps <= 245.0, // times in MKV are rounded to milliseconds
    }
}

/// Points per level, and level for the usual score (measured on five clips, games react more strongly than films)
pub(super) fn metric_values(metric: Metric, codec: &str) -> (f64, f64) {
    match (metric, codec) {
        (Metric::Ssimu2, "hevc") => (2.5, 32.0),
        (Metric::Ssimu2, "h264") => (2.7, 31.0),
        (Metric::Ssimu2, _) => (2.0, 39.5),
        (Metric::Cvvdp, "hevc") => (0.05, 32.0),
        (Metric::Cvvdp, "h264") => (0.058, 32.0),
        (Metric::Cvvdp, _) => (0.038, 40.0),
    }
}

/// Usual score if the job doesn't name one. With CVVDP the files are about as large as with VMAF 93 then, for games
/// and films alike: five clips in three formats all reached 9.61 to 9.70 with VMAF 93. The controller
/// lands slightly above the target, hence 9.55.
fn usual_score(metric: Metric) -> f64 {
    if metric == Metric::Cvvdp { 9.55 } else { 60.0 }
}

pub(super) fn scale(metric: Metric, codec: &str, target: f64) -> super::Scale {
    let target = match metric {
        _ if target <= 0.0 || target.is_nan() => usual_score(metric),
        Metric::Ssimu2 => target.clamp(30.0, 95.0),
        Metric::Cvvdp => target.clamp(8.0, 9.95),
    };
    super::Scale { metric, target, per_vmaf: metric_values(metric, codec).0 / Format::of(codec, 1.0, 1.0).slope }
}

/// CVVDP assumes a display seen from twice the picture height. Pixels per degree as in "standard_fhd" and "standard_4k" of the
/// reference, in between proportionally. The shorter edge counts, a portrait video with 1080×1920 isn't 4K.
pub(super) fn per_degree(w: u32, h: u32) -> f64 {
    37.843 + (75.402 - 37.843) * ((w.min(h) as f64 - 1080.0) / 1080.0).clamp(0.0, 1.0)
}

/// Prefer calm parts: per doubling of the motion a frame may be this many VMAF points weaker, per halving it has to be better,
/// at most by the second value. In the first blind test it won 17 to 0 against even quality, with new
/// clips there was no advantage. That is why it is only a switch.
const CALM: (f64, f64) = (4.0, 7.0);
/// More VMAF than this is never asked for, still pictures would otherwise swallow any amount of data. With 97 one clip got 26 % larger.
const CALM_CEILING: f64 = 96.0;
/// The target may rise on average by this much less than the motion would suggest, so that files stay as large as without (measured).
const CALM_DISCOUNT: f64 = 0.8;

/// What the motion amounts to on average. A part with a large deduction costs more data than one with the same bonus saves, so it is not
/// the simple mean: one VMAF point is about 10 % of the data.
fn balance(bonuses: &[f64]) -> f64 {
    let n = bonuses.len().max(1) as f64;
    -10.0 * (bonuses.iter().map(|b| (-0.1 * b).exp()).sum::<f64>() / n).ln() - CALM_DISCOUNT
}

/// What differs per output format.
pub(super) struct Format {
    /// VMAF loss per level around the target (measured)
    pub(super) slope: f64,
    /// Starting level for target 93 (measured, 4K takes more; too low wastes bits at the start of every piece) and highest level allowed
    start: f64,
    top: f64,
    /// Level as in nvEncodeAPI.h (0 = automatic), HEVC tier, upper limit of the bitrate (bit/s)
    level: u32,
    tier: u32,
    maxrate: f64,
    /// The first frames of a piece are naturally this much weaker (VMAF). The controller doesn't go by them, otherwise the file
    /// gets up to a fifth larger with short, calm videos
    ease: f64,
    /// three B-frames: smaller with AV1, only slower with HEVC and H.264
    b3: bool,
}

impl Format {
    /// `rate` = pixels per second. H.264/HEVC get a fixed level that is as low as possible: with "automatic" NVENC derives
    /// it from the high upper limit (6.1/6.2), and many TVs and phones don't play the file then.
    pub(super) fn of(codec: &str, pixels: f64, rate: f64) -> Format {
        let uhd = pixels > UHD;
        match codec {
            "hevc" => {
                let (level, maxrate) = match () {
                    _ if pixels <= 8_912_896.0 && rate <= 534_773_760.0 => (153, 160e6), // 5.1
                    _ if pixels <= 8_912_896.0 && rate <= 1_069_547_520.0 => (156, 240e6), // 5.2
                    _ => (0, 800e6),
                };
                Format { slope: 1.5, start: if uhd { 34.0 } else { 30.0 }, top: 45.0, level, tier: 1, maxrate, ease: 3.0, b3: false }
            }
            "h264" => {
                let blocks = rate / 256.0 * 1.01; // macroblocks per second, 1080 is rounded up to 1088
                let (level, maxrate) = match () {
                    _ if pixels <= 2_228_224.0 && blocks <= 522_240.0 => (42, 62.5e6), // 4.2: up to 1080p60
                    _ if pixels <= 9_437_184.0 && blocks <= 983_040.0 => (51, 300e6),
                    _ if pixels <= 9_437_184.0 && blocks <= 2_073_600.0 => (52, 300e6),
                    _ => (0, 800e6),
                };
                Format { slope: 1.7, start: if uhd { 33.0 } else { 29.0 }, top: 45.0, level, tier: 0, maxrate, ease: 3.0, b3: false }
            }
            _ => Format { slope: 0.9, start: if uhd { 42.0 } else { 39.0 }, top: 50.0, level: 0, tier: 0, maxrate: 1e9, ease: 1.0, b3: true },
        }
    }
}

/// Highest level with a fixed size. With little space the encoder has to go lower than with a quality target.
fn highest_level(codec: &str) -> f64 {
    if codec == "av1" { 60.0 } else { 51.0 }
}

/// Do target and encoder settings suit Turbo? (independent of the source) Otherwise the reason.
fn wanted(j: &Job) -> Result<(), &'static str> {
    match () {
        _ if !matches!(j.smart.target.as_str(), "vmaf" | "size") => Err("er kann nur auf eine Qualität (VMAF) oder eine Größe in MB zielen"),
        _ if j.smart.rc == "qp" => Err("fester Quantisierer (QP) ist eingestellt"),
        _ if j.video.tune != "hq" => Err("die Encoder-Abstimmung steht nicht auf „hq“"),
        _ if !j.video.extra.trim().is_empty() => Err("eigene Encoder-Angaben sind eingetragen"),
        _ if j.smart.measure == "cpu" => Err("die Messung ist auf die CPU gestellt"),
        _ if j.video.codec == "av1" && j.smart.target == "vmaf" && !adaptive::enabled(j) => Err("bei AV1 muss die Automatik eingeschaltet sein"),
        _ => Ok(()),
    }
}

/// Does Turbo work with this source? Otherwise the reason (for the log).
pub(super) fn check(env: &Env, shape: &Shape) -> Result<(), String> {
    let (j, i) = (env.job, env.info);
    wanted(j)?;
    if !env.tools.vmaf_cuda {
        return Err("dieses ffmpeg kann nicht auf der Grafikkarte messen".into());
    }
    if i.width.max(i.height) > MOST || shape.w.max(shape.h) > MOST {
        return Err(format!("das Bild hat mehr als {MOST} Bildpunkte Kantenlänge"));
    }
    if j.video.codec == "h264" && (shape.w > 4096 || shape.h > 4096) {
        return Err("H.264 geht nur bis 4096 Bildpunkte Kantenlänge".into());
    }
    Ok(())
}

/// The decoder of the card can't read these sources, the CPU decodes.
pub(super) fn needs_cpu(codec: &str, pix_fmt: &str, w: u32, h: u32) -> bool {
    let full = pix_fmt.contains("420");
    match codec {
        "hevc" => w.min(h) < 144 || !pix_fmt.starts_with("yuv"),
        "h264" => pix_fmt.contains("444") || pix_fmt.contains("gray") || w.min(h) < 64 || w.max(h) > 4096,
        "av1" | "vp9" => !full || w.min(h) < 144,
        _ => true,
    }
}

/// No room on the card: all encoder sessions taken or graphics memory full?
pub(super) fn crowded(e: &str) -> bool {
    e.contains("nvEncOpenEncodeSessionEx") || (e.starts_with("CUDA cuMem") && e.ends_with("= 2")) || (e.starts_with("NVENC") && e.contains(" = 10"))
}

/// How much graphics memory (GiB) this many processes with this many jobs need (measured).
/// `weight` = pixels per frame, times `TEN_BIT` with 10 bit. `extra_vram` = what a job needs in addition, see `window_vram`.
fn vram(procs: usize, jobs: usize, weight: f64, extra_vram: f64) -> f64 {
    procs as f64 * (VRAM_PROC + jobs as f64 * (VRAM_JOB + VRAM_PIXEL * weight / 1e6 + extra_vram))
}

/// What each job needs in addition (GiB) if CVVDP measures instead of VMAF: it keeps source and result of the last quarter of a second, but the
/// memory of VMAF isn't needed. Measured: 0.24 at 1440p60 and 0.55 at 4K60 in 10 bit, 0.04 and 0.10 in 8 bit.
fn window_vram(pixels: f64, ten: bool, fps: f64) -> f64 {
    let frames = (0.125 * fps - 0.005).ceil() * 2.0 + 1.0;
    (frames * 2.0 * 1.5 * pixels * if ten { 2.0 } else { 1.0 } / 1024f64.powi(3) - 0.028 * pixels / 1e6).max(0.0)
}

/// What Turbo may count on (free, total). Windows swaps out idle programs, so at least half the card.
pub(super) fn usable((free, total): (f64, f64)) -> f64 {
    free.max(total / 2.0)
}

/// Processes and jobs per process. If not everything fits into the free graphics memory, fewer run at the same time:
/// once the driver falls back to main memory, everything gets several times slower.
fn places(weight: f64, extra_vram: f64, free: Option<f64>) -> (usize, usize) {
    let most = if weight > 2.4 * UHD { 1 } else if weight > UHD { 2 } else { JOBS };
    let Some(free) = free else { return (PROCS, most) };
    let mut all: Vec<(usize, usize)> = (1..=PROCS).flat_map(|p| (1..=most).map(move |j| (p, j))).collect();
    all.sort_by_key(|&(p, j)| std::cmp::Reverse((p * j, p))); // many pieces first, with equally many rather more processes
    all.into_iter().find(|&(p, j)| vram(p, j, weight, extra_vram) <= free - VRAM_SPARE).unwrap_or((1, 1))
}

/// Is it the card itself? Then a second attempt doesn't help either.
pub(super) fn lasting(e: &str) -> bool {
    source_fault(e) || ["driver too old", "cannot output reconstructed frames", "gehört zu einer älteren Version"].iter().any(|k| e.contains(k))
}

/// Is it the source? Then it helps to prepare it first (source.rs).
pub(super) fn source_fault(e: &str) -> bool {
    ["too many damaged pictures", "range start not found", "source ended early", "unsupported pixel format", "no decoder"].iter().any(|k| e.contains(k))
        || matches!(e, "decode" | "seek" | "stream info" | "no video" | "decoder open" | "download" | "upload" | "crop/scale")
        || e.starts_with("open ")
        || e.starts_with("filter ")
}

/// Make error messages of g2pnv understandable.
pub(super) fn plain(e: &str) -> String {
    let known = [
        ("film: groups up to", "diese Grafikkarte kann es nicht"),
        ("(os error 32)", "ein anderes Programm hält eine Zwischendatei fest, z. B. ein Virenscanner oder Cloud-Abgleich"),
        ("nvEncOpenEncodeSessionEx", "alle Encoder-Plätze der Grafikkarte sind belegt, z. B. durch OBS oder eine laufende Aufnahme"),
        ("CUDA cuMem", "der Grafikspeicher ist voll"),
        (" = 10", "der Grafikspeicher ist voll"),
        ("too many damaged pictures", "zu viele defekte Bilder in der Quelle"),
        ("range start not found", "der Anfang eines Stücks ließ sich in der Quelle nicht finden"),
        ("source ended early", "die Quelle endet früher als angegeben"),
        ("unsupported pixel format", "dieses Farbformat kann die Karte nicht verarbeiten"),
        ("driver too old", "der NVIDIA-Treiber ist zu alt"),
        ("cannot output reconstructed frames", "die Grafikkarte gibt das fertige Bild nicht zum Prüfen heraus"),
    ];
    match known.iter().find(|(k, _)| e.contains(k)) {
        Some((_, de)) => format!("{de}; {}", ff::last_line(e)),
        None if e == "decode" || e == "no decoder" => "die Quelle ließ sich nicht dekodieren".into(),
        None => ff::last_line(e),
    }
}

/// Open pieces. If the card lacks an encoder session, a worker returns its piece and tries again a little later.
struct Queue {
    next: usize,
    again: Vec<usize>,
}

/// Plan for the next attempt: from the frame scores and levels of the last attempt follows the right level for every block of
/// 8 frames. That way only the weak parts get more bits, and in time before the cut.
/// Notation as in g2pnv: "from frame:level", e.g. "0:36.50 48:31.00".
fn plan_from(scores: &[f64], used: &str, target: f64, slope: f64, (lo, hi): (f64, f64)) -> String {
    const BLOCK: usize = 8;
    let mut cq = vec![36.0; scores.len()];
    for part in used.split(' ') {
        if let Some((k, q)) = part.split_once(':').and_then(|(k, q)| Some((k.parse::<usize>().ok()?, q.parse::<f64>().ok()?))) {
            cq[k.min(scores.len())..].fill(q);
        }
    }
    let need: Vec<f64> = scores
        .chunks(BLOCK)
        .zip(cq.chunks(BLOCK))
        .map(|(s, q)| {
            let n = s.len() as f64;
            let (s, q) = (s.iter().sum::<f64>() / n, q.iter().sum::<f64>() / n);
            (q + ((s - target) / slope).clamp(-12.0, 5.0)).clamp(lo, hi)
        })
        .collect();
    let mut out = String::new();
    let mut last = f64::NAN;
    for i in 0..need.len() {
        // a weak neighbour counts as well: a cut is rarely exactly on the edge of a block
        let near = need[i.saturating_sub(1)..(i + 2).min(need.len())].iter().copied().fold(f64::MAX, f64::min);
        let q = ((need[i] + near) / 2.0 * 4.0).round() / 4.0;
        if last.is_nan() || (q - last).abs() >= 0.5 {
            out += &format!("{}{}:{q:.2}", if i > 0 { " " } else { "" }, i * BLOCK);
            last = q;
        }
    }
    out
}

/// One round with a fixed size: only these pieces, each with its own target. Without a round the whole film runs at `Smart::goal`.
pub(super) struct Round {
    pieces: Vec<Task>,
    /// Range of the progress display: start and width
    progress_range: (f64, f64),
}

struct Task {
    /// Number within the film, the file is named after it
    file_no: usize,
    frames: (usize, usize),
    target: f64,
    level: f64,
}

/// What the controller aims for. In the end `target - slack` is required on average over the piece. A long piece easily makes up for a weak start
/// and hardly needs a reserve, a short one does. If it misses the target, it runs a second time, and that costs much more time.
fn aim_for(target: f64, slack: f64, frames: usize) -> f64 {
    target - slack + (45.0 / frames.max(1) as f64).clamp(0.1, 0.4)
}

/// Helper processes that are already started. CUDA takes a while to start up, this way it happens while the file is being read.
pub struct Warm(PoolShare);

impl Warm {
    pub fn start(tools: &ff::Tools, ctx: &ff::Ctx, job: &Job, src: &Path) -> Option<Self> {
        if job.mode != "smart" || !job.smart.turbo || wanted(job).is_err() || !tools.vmaf_cuda {
            return None;
        }
        let w = PoolShare::take(&ff::native_exe(tools)?).ok()?;
        w.announce(ctx.rank());
        pool::show_source(&w, src);
        Some(Warm(w))
    }
}

/// Is it only this one job? Then the helpers go on running for the others.
pub(super) fn only_here(e: &str) -> bool {
    [TOO_BIG, CANCELLED, budget::TOO_SMALL, "stopped"].contains(&e) || source_fault(e) || e.starts_with("Stück ")
}

impl Smart<'_> {
    /// Where frame `k` is: file, time in it, start of the file, is it its first one?
    pub(super) fn origin(&self, k: usize) -> (&Path, f64, f64, bool) {
        (&self.env.src, self.pts[k], self.t0, k == 0)
    }

    /// How much motion is in the video? Short looks at key frames, spread over the video and divided among the helpers (about 0.15 s).
    /// 200 frames at twelve places were at most 0.9 points off the whole video for five clips. Long films get more places.
    fn motion(&self, pool: &pool::Pool, demand: Demand, packets: &[Packet], sw_threads: usize, halt: impl Fn() -> bool + Sync) -> Result<f64, String> {
        let (a, b) = (self.a0, self.b0);
        let mut keys: Vec<usize> = (a..b).filter(|&i| packets[i].key).collect();
        if keys.is_empty() {
            keys.push(a);
        }
        let n = (12 + ((b - a) as f64 * self.fdur / 120.0) as usize).min(36).min(keys.len());
        let mut spots: Vec<usize> = (0..n)
            .map(|i| {
                let middle = a + (b - a) * (2 * i + 1) / (2 * n);
                keys[keys.partition_point(|&k| k <= middle).saturating_sub(1)]
            })
            .collect();
        spots.dedup();
        let frames = (if spots.len() < 4 { 400 } else { 200 } / spots.len()).max(16);
        let (pkt, ceiling) = CALM;
        let parts: Vec<Vec<usize>> = (0..demand.procs.min(spots.len())).map(|t| spots.iter().copied().skip(t).step_by(demand.procs).collect()).collect();
        let one = |part: &Vec<usize>| -> Result<Vec<f64>, String> {
            let mut all = Vec::new();
            let mut i = 0;
            while i < part.len() {
                let src = self.origin(part[i]).0; // every place can come from another file
                let until = part[i..].iter().position(|&k| self.origin(k).0 != src).map_or(part.len(), |d| i + d);
                let at: Vec<String> = part[i..until].iter().map(|&k| format!("{:.4}", self.origin(k).1 + self.fdur / 2.0)).collect();
                let Some(slot) = pool.slot(Demand { one_ahead: false, cpu: false, ..demand }, || !halt())? else { return Err(CANCELLED.into()) };
                let id = pool::next_number();
                let r = slot.run(id, &json!({"id": id, "op": "motion", "src": src, "at": at.join(" "), "frames": frames, "fdur": self.fdur, "calm": pkt, "calm_max": ceiling, "sw_threads": sw_threads, "lace": self.lace}), &halt, |_| {})?;
                all.extend(r["bonus"].as_array().into_iter().flatten().filter_map(Value::as_f64));
                i = until;
            }
            Ok(all)
        };
        let v: Vec<Result<Vec<f64>, String>> = std::thread::scope(|s| parts.iter().map(|t| s.spawn(|| one(t))).collect::<Vec<_>>().into_iter().map(|h| h.join().unwrap()).collect());
        let mut all = Vec::new();
        for r in v {
            all.extend(r?);
        }
        if all.is_empty() { Err("no pictures".into()) } else { Ok(balance(&all)) }
    }

    /// Pieces of equal length, cut at key frames of the source (then nothing has to be decoded for nothing when seeking).
    /// `shortest` = shortest piece in seconds. Every piece begins with a key frame, and those are expensive.
    fn turbo_chunks(&self, packets: &[Packet], slots: usize, shortest: f64) -> Vec<(usize, usize)> {
        let (a, b) = (self.a0, self.b0);
        let n = b - a;
        let sec = |s: f64| ((s / self.fdur) as usize).max(1);
        // at least 2 s, otherwise 6 s (short videos: exactly one piece per slot), up to 15 s for long videos
        let len = (n / (3 * slots)).clamp(sec(6.0), sec(15.0));
        // full rounds: otherwise slots are empty at the end while the last pieces are running
        let count = (n / len).div_ceil(slots).max(1).saturating_mul(slots).min((n / sec(shortest)).max(1));
        let mut cuts = vec![a];
        for k in 1..count {
            let want = a + n * k / count;
            let reach = n / count / 2;
            let cut = (0..=reach)
                .flat_map(|d| [want + d, want.saturating_sub(d)])
                .find(|&x| x > a && x < b && packets[x].key)
                .unwrap_or(want);
            if cut > *cuts.last().unwrap() + 1 && cut + 1 < b {
                cuts.push(cut);
            }
        }
        cuts.push(b);
        cuts.windows(2).map(|w| (w[0], w[1])).collect()
    }

    /// Turbo with a fixed size (experiment, only reachable through `--cli`): the video may have `room` bytes, `goal` is the upper limit of the
    /// quality. First a sample of real pieces runs, from that follows the quality that fits into the room everywhere, and the rest runs with it.
    /// After that only pieces that are clearly off are encoded again. In the end only what is really on the disk counts: never more than `room`.
    pub(super) fn turbo_budget(&self, exe: &Path, mut warm: Option<Warm>, packets: &[Packet], csum: &[u64], room: f64) -> Result<Vec<Outcome>, String> {
        let pixels = self.shape.w as f64 * self.shape.h as f64;
        let format = Format::of(&self.env.job.video.codec, pixels, pixels / self.fdur);
        let (procs, jobs) = places(if self.shape.ten { 2.0 * pixels } else { pixels }, 0.0, crate::gpu::card_memory().map(usable));
        let chunks = self.turbo_chunks(packets, procs * jobs, 4.0);
        let n = chunks.len();
        let levels = (12.0, highest_level(&self.env.job.video.codec));
        let per_level = crate::jobs::per_level(&self.env.job.video.codec);
        let (frames, source) = ((self.b0 - self.a0) as f64, (csum[self.b0] - csum[self.a0]).max(1) as f64);
        let mut film: Vec<budget::Piece> = chunks
            .iter()
            .map(|&(a, b)| budget::Piece { weight: ((b - a) as f64 / frames * (csum[b] - csum[a]).max(1) as f64 / source).sqrt(), versions: Vec::new() })
            .collect();
        let mut results: Vec<(BTreeMap<Cq, Point>, BTreeMap<Cq, f64>, String)> = vec![Default::default(); n]; // measured points, weakest second per level, preset
        let _kept_open = PoolShare::take(exe)?; // don't close between the rounds
        let ceiling = self.goal.min(97.0);
        let start = self.env.job.smart.start;
        let mut target = if start > 0.0 { start } else { START_GOAL }.min(ceiling);
        let mut only = budget::spread(n, 2 * procs * jobs);
        let selection = |film: &[budget::Piece]| budget::selection(&film.iter().map(|s| s.versions.clone()).collect::<Vec<_>>(), room);
        for k in 0..ROUNDS {
            let known: Vec<f64> = film.iter().filter_map(|s| s.nearest(target).zip(s.bytes_at(target))).map(|(f, b)| f.cq + (f.bytes / b).ln() / per_level).collect();
            let typical = (!known.is_empty()).then(|| known.iter().sum::<f64>() / known.len() as f64);
            let pieces = only
                .iter()
                .map(|&i| {
                    let level = match (film[i].nearest(target), film[i].bytes_at(target)) {
                        (Some(f), Some(b)) => f.cq + (f.bytes / b).ln() / per_level,
                        // not known yet: like the measured pieces on average, otherwise the usual starting level
                        _ => typical.unwrap_or(format.start + (93.0 - target) / (1.3 * format.slope)),
                    };
                    Task { file_no: i, frames: chunks[i], target, level }
                })
                .collect();
            let progress_range = if k == 0 && only.len() < n { (0.02, 0.15) } else if k < 2 { (0.17, 0.55) } else { (0.72 + 0.08 * (k - 2) as f64, 0.08) };
            for o in self.turbo(exe, warm.take(), packets, csum, Some(&Round { pieces, progress_range }))? {
                let p = o.points[&key(o.cq)];
                film[o.index].add(budget::Version { cq: o.cq, bytes: p.size as f64, quality: p.vmaf.min(o.window + 2.9) });
                let f = &mut results[o.index];
                f.0.extend(o.points);
                f.1.insert(key(o.cq), o.window);
                f.2 = o.preset;
            }
            (target, only) = budget::next_round(&film, room, ceiling, k + 1, levels);
            let fits = selection(&film).map(|w| {
                let f: Vec<budget::Version> = w.iter().zip(&film).map(|(&k, s)| s.versions[k]).collect();
                (f.iter().map(|f| f.bytes).sum::<f64>(), f.iter().map(|f| f.quality).fold(f64::MAX, f64::min))
            });
            self.sink.log(&match fits {
                Some((bytes, lowest)) => format!("Runde {}: {:.2} von {:.2} MB, schwächstes Stück VMAF {lowest:.1}, möglich etwa {target:.1}", k + 1, bytes / 1048576.0, room / 1048576.0),
                None => format!("Runde {}: passt noch nicht, möglich etwa VMAF {target:.1}", k + 1),
            });
            if fits.is_some_and(|(bytes, lowest)| only.is_empty() || (bytes > 0.96 * room && (lowest > target - 1.5 || k >= 2))) {
                break;
            }
        }
        let choice = selection(&film).ok_or(budget::TOO_SMALL)?;
        Ok(results
            .into_iter()
            .enumerate()
            .map(|(i, (points, windows, preset))| {
                let cq = film[i].versions[choice[i]].cq;
                Outcome::turbo(i, chunks[i], cq, windows[&key(cq)], points, preset)
            })
            .collect())
    }

    /// Throw away what was encoded so far, somebody else starts from the beginning.
    fn remove_pieces(&self) {
        for f in std::fs::read_dir(&self.work).into_iter().flatten().flatten() {
            let name = f.file_name().to_string_lossy().into_owned();
            if name.ends_with(".mkv") && (name.starts_with("tmp_") || name.starts_with('c') && name.contains("_q")) {
                let _ = std::fs::remove_file(f.path());
            }
        }
    }

    pub(super) fn turbo(&self, exe: &Path, warm: Option<Warm>, packets: &[Packet], csum: &[u64], round: Option<&Round>) -> Result<Vec<Outcome>, String> {
        let t = Instant::now();
        let (job, info, ctx) = (self.env.job, self.env.info, self.env.ctx);
        let cfg = &job.smart;
        let pixels = self.shape.w as f64 * self.shape.h as f64;
        let need = pixels / self.fdur * 10.0;
        let weight = if self.shape.ten { TEN_BIT * pixels } else { pixels };
        let uhd = weight > UHD;
        let goal = self.goal;
        let format = Format::of(&job.video.codec, pixels, pixels / self.fdur);
        let hi = if round.is_some() { highest_level(&job.video.codec) } else { self.cq_max.min(format.top) };
        let lo = if cfg.cq_min > 0.0 { self.cq_min } else { 12.0 }.min(hi); // a lower limit above `top` made clamp() panic
        let av1 = job.video.codec == "av1";
        let preset_of = |i: usize| if !av1 { if need <= P2_LIMIT_HEVC { 2 } else { 1 } } else if need > P2_LIMIT || (need > P2_ONLY && i % 3 == 2) { 1 } else { 2 };
        let mut pool = match warm {
            Some(Warm(w)) => w,
            None => PoolShare::take(exe)?,
        };
        // "Smaller files" (steer.rs). Whatever goes wrong there, nothing may fail that works in the usual way
        let mut way = if round.is_none() { self.steerable(pool.memory) } else { None };
        while let Some(set) = way {
            match self.steered(pool, set, packets, csum) {
                Err(e) if !ctx.cancelled() && !steer::final_error(&e) => {
                    self.whole_film.store(false, SeqCst);
                    self.remove_pieces();
                    pool = PoolShare::take(exe)?;
                    way = if steer::groups_too_long(&e) { self.steerable(pool.memory) } else { None };
                    if way.is_none() {
                        self.sink.log(&format!("Hinweis: „Kleinere Dateien“ geht hier nicht ({}), Turbo macht es wie bisher.", plain(&e)));
                    }
                }
                r => return r,
            }
        }
        // What was free before the helpers started counts: what they take belongs to us, after all
        let free = pool.memory.map(usable);
        let extra_vram = if self.scale.is_some_and(|k| k.metric == Metric::Cvvdp) { window_vram(pixels, self.shape.ten, 1.0 / self.fdur) } else { 0.0 };
        let (procs, jobs) = places(weight, extra_vram, free);
        pool.at_most(procs);
        // Cancel and pause apply to the helpers. A job that only works ahead must not take them away from the one before it
        let _bound = (!ctx.in_background()).then(|| pool::bind(ctx));
        let slots = procs * jobs;
        let cpus = std::thread::available_parallelism().map(|x| x.get()).unwrap_or(8);
        let cpu_only = self.lace || needs_cpu(&info.codec, &info.pix_fmt, info.width, info.height);
        let cpu_decode = need >= CPU_DECODE_FROM && cpus >= 16 && !uhd && !self.shape.changed && !self.shape.ten; // at 4K the CPU only slows things down
        let chunks = match round {
            Some(r) => r.pieces.iter().map(|a| a.frames).collect(),
            None => self.turbo_chunks(packets, slots, 2.0),
        };
        let number_of = |i: usize| round.map_or(i, |r| r.pieces[i].file_no);
        let (from, width) = round.map_or((0.02, 0.94), |r| r.progress_range);
        // Open one piece ahead per process if the graphics memory is enough for that, too
        let ahead = (chunks.len() > slots || pool::more_to_come()) && free.is_none_or(|f| vram(procs, jobs + 1, weight, extra_vram) <= f - VRAM_SPARE);
        let floor = goal - cfg.tol_low.min(0.5);
        let missing = AtomicUsize::new(0);
        let limit = match self.total_limit(csum) {
            Some(l) => l,
            None => u64::MAX,
        };
        // Additions for trying out new controller values, e.g. G2P_TURBO={"aq_strength":2}
        let extra: Value = std::env::var("G2P_TURBO").ok().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or(Value::Null);

        let mut order: Vec<usize> = (0..chunks.len()).collect();
        // In order, so that the joining on the side can keep up. Only in the last rounds the long pieces go first
        let tail = chunks.len().saturating_sub(3 * slots);
        order[tail..].sort_by_key(|&i| (chunks[i].0 as i64) - (chunks[i].1 as i64));
        // With a fixed size it is only known at the end which version is used
        let joiner = if round.is_none() { self.start_joiner(&chunks) } else { None };
        let queue = Mutex::new(Queue { next: 0, again: Vec::new() });
        let crowd = AtomicBool::new(false);
        let live: Vec<Mutex<(usize, u64)>> = chunks.iter().map(|_| Mutex::new((0, 0))).collect(); // frames, bytes per piece
        let done: Vec<Mutex<Option<Outcome>>> = chunks.iter().map(|_| Mutex::new(None)).collect();
        let failed: Mutex<Option<String>> = Mutex::new(None);
        let total: usize = chunks.iter().map(|c| c.1 - c.0).sum();
        let fail = |e: String| {
            if !only_here(&e) {
                pool.kill_all(); // helpers that hang would otherwise never give up
            }
            failed.lock().unwrap().get_or_insert(e);
            pool.wake();
        };
        let halt = || ctx.cancelled() || failed.lock().unwrap().is_some();
        let reported = Mutex::new(0usize);
        let report = || {
            let (f, bytes) = live.iter().map(|l| *l.lock().unwrap()).fold((0, 0), |s, x| (s.0 + x.0, s.1 + x.1));
            let new = f as f64 - std::mem::replace(&mut *reported.lock().unwrap(), f) as f64;
            let el = t.elapsed().as_secs_f64().max(0.001);
            let (fps, times) = super::speed::report(new, new * self.fdur).unwrap_or((f as f64 / el, f as f64 * self.fdur / el));
            self.sink.progress(
                "Turbo",
                from + width * f as f64 / total as f64,
                &format!("{fps:.0} Bilder/s · {times:.1}× Echtzeit"),
            );
            if bytes >= limit {
                fail(TOO_BIG.into());
            }
        };
        let demand = Demand { rank: ctx.rank(), procs, jobs, one_ahead: ahead, cpu: cpu_decode };
        // Prefer calm parts: only with VMAF and a quality target
        let calm = match cfg.calm && cfg.target == "vmaf" && self.scale.is_none() && round.is_none() {
            false => None,
            true => match self.motion(&pool, demand, packets, if cpu_only { (cpus / slots).clamp(2, 6) } else { 0 }, halt) {
                Ok(v) => {
                    self.sink.log(&format!("Ruhige Stellen bekommen mehr Daten, schnelle weniger. Dieses Video ist {} (Ausgleich {v:+.1}).", if v < -2.0 { "eher ruhig" } else if v > 2.0 { "eher schnell" } else { "gemischt" }));
                    Some(v)
                }
                Err(_) if halt() => return Err(CANCELLED.into()),
                Err(e) if e == DEAD || e == pool::TOO_OLD => return Err(e),
                Err(e) => {
                    self.sink.log(&format!("Hinweis: Wie viel Bewegung in diesem Video steckt, ließ sich nicht feststellen ({}). Alle Stellen werden gleich behandelt.", plain(&e)));
                    None
                }
            },
        };
        let one = |h: &pool::Slot, i: usize| -> Result<Outcome, String> {
            let on_cpu = h.cpu;
            let (a, b) = chunks[i];
            let (src, ta, t0, is_first) = self.origin(a);
            let (file_no, task) = (number_of(i), round.map(|r| &r.pieces[i]));
            let target = task.map_or(goal, |a| a.target);
            let start = match self.scale {
                Some(k) => {
                    let (per, usual_level) = metric_values(k.metric, &job.video.codec);
                    usual_level + (usual_score(k.metric) - k.target) / per + if uhd { 3.0 } else { 0.0 }
                }
                None => format.start + (93.0 - goal) / format.slope,
            };
            let level = task.map_or(start, |a| a.level).clamp(lo, hi);
            // The weaker the picture, the more it loses per level (measured, see `jobs::QUALITY_CURVE`)
            let steepness = task.map_or(format.slope, |a| format.slope.max(crate::jobs::per_level(&job.video.codec) * crate::jobs::QUALITY_CURVE.0 * (crate::jobs::QUALITY_CURVE.1 - a.target)));
            let mut plan = String::new();
            let mut points = BTreeMap::new();
            let mut best: Option<(f64, f64, f64)> = None; // score, level, weakest window
            let mut lost = 0;
            let mut last: Option<(f64, f64)> = None; // level and score of the previous attempt
            for attempt in 0..5 {
                let id = pool::next_number();
                let tmp = self.work.join(format!("tmp_{file_no:05}_{attempt}.mkv")); // own name: the previous attempt can still be locked
                let mut req = json!({
                    "id": id, "op": "encode", "src": src, "out": tmp, "frames": b - a, "ta": ta, "t0": t0,
                    "ss": if is_first { -1.0 } else { (ta - t0 - self.fdur / 2.0).max(0.0) },
                    "fdur": self.fdur, "model": self.model, "progress": 60,
                    "preset": preset_of(i), "b3": format.b3, "lookahead": 0, "la_level": -1,
                    "spatial_aq": job.video.spatial_aq, "temporal_aq": job.video.temporal_aq, "aq_strength": job.video.aq_strength.min(3),
                    "slots": jobs, "rank": ctx.rank(), "split": 15, "spare": if weight > 2.4 * UHD { 4 } else if uhd { 8 } else { 14 }, "lace": self.lace, "codec": job.video.codec, "level": format.level, "tier": format.tier, "maxrate": format.maxrate,
                    "cq": level, "cq_min": lo, "cq_max": hi, "slope": steepness,
                    "target": if task.is_some() { target } else { aim_for(target, cfg.tol_low.min(0.5), b - a) }, "plan": plan,
                    "sw_threads": if on_cpu { (cpus / 6).clamp(2, 6) } else if cpu_only { (cpus / slots).clamp(2, 6) } else { 0 }
                });
                self.source_fields(&mut req, (a, b));
                for (k, v) in CONTROLLER {
                    req[k] = json!(v);
                }
                req["ease"] = json!(format.ease);
                // Give back a lead: only with very short pieces. With long ones it costs hardly any space and keeps weak parts away
                req["back"] = json!(if b - a <= 100 { 1.0 } else { 0.0 });
                if let Some(k) = self.scale {
                    let field = if k.metric == Metric::Cvvdp { ["cv", "cv_goal", "cv_step"] } else { ["s2", "s2_goal", "s2_step"] };
                    let values = [spacing(k.metric, 1.0 / self.fdur) as f64, k.target, metric_values(k.metric, &job.video.codec).0];
                    for (f, v) in field.into_iter().zip(values) {
                        req[f] = json!(v);
                    }
                    if k.metric == Metric::Cvvdp {
                        req["cv_ppd"] = json!(per_degree(self.shape.w, self.shape.h));
                    }
                }
                if let Some(v) = calm {
                    // HDR: the VMAF scale is compressed there, see `Shape::goal`
                    let f = (100.0 - self.shape.goal(90.0)) / 10.0;
                    for (k, v) in [("calm", CALM.0 * f), ("calm_max", CALM.1 * f), ("calm_off", v * f), ("calm_top", 100.0 - (100.0 - CALM_CEILING) * f)] {
                        req[k] = json!(v);
                    }
                    // Don't catch up: after a calm part that doesn't quite reach its high score, the fast ones after it would otherwise get more
                    req["carry"] = json!(0.0);
                }
                if let Some(o) = extra.as_object() {
                    for (k, v) in o {
                        req[k] = v.clone();
                    }
                }
                let progress = |p: &Value| {
                    let now = (p["progress"].as_u64().unwrap_or(0) as usize, p["bytes"].as_u64().unwrap_or(0));
                    *live[i].lock().unwrap() = now;
                    report();
                };
                let r = h.run(id, &req, halt, progress)?;
                if self.scale.is_some_and(|k| !r[k.metric.id()].is_number()) {
                    return Err(pool::TOO_OLD.into());
                }
                lost = r["missing"].as_u64().unwrap_or(0) as usize;
                // Under load libvmaf sometimes leaves out a frame: take the neighbouring value if it is really only a few
                let scores_of = |field: &str| -> Vec<f64> {
                    let raw: Vec<Option<f64>> = r[field].as_array().into_iter().flatten().map(Value::as_f64).collect();
                    let holes = raw.iter().filter(|s| s.is_none()).count();
                    let mut near = raw.iter().flatten().next().copied();
                    if holes * 50 > raw.len() { Vec::new() } else { raw.iter().filter_map(|s| { near = s.or(near); near }).collect() }
                };
                let scores = scores_of("scores");
                if scores.len() != b - a || r["frames"].as_u64() != Some((b - a) as u64) {
                    return Err(format!("Stück {}: {} statt {} Bilder gemessen", i + 1, scores.len(), b - a));
                }
                let size = tmp.metadata().map_err(|e| e.to_string())?.len();
                let (vmaf, vmin, p5, window) = self.score_stats(&scores, (a, b));
                let cq = val(key(r["cq_mean"].as_f64().unwrap_or(36.0)));
                let mut pt = Point { size, vmaf, vmin, p5 };
                let quality = pt.score(self.floor).min(window + 2.9);
                // The weighted scores decide, the real ones are shown
                let weighted = (vmaf, window);
                let (mut vmaf, mut window) = weighted;
                if calm.is_some() {
                    let real = scores_of("real");
                    if real.len() != scores.len() {
                        return Err(pool::TOO_OLD.into());
                    }
                    (pt.vmaf, pt.vmin, pt.p5, window) = self.score_stats(&real, (a, b));
                    vmaf = pt.vmaf;
                }
                self.encodes.fetch_add(1, SeqCst);
                self.enc_frames.fetch_add(b - a, SeqCst);
                if best.is_none_or(|(q, ..)| quality > q) {
                    ff::rename_waiting(Some(ctx), &tmp, &self.work.join(Self::chunk_name(file_no, cq)))?;
                    points.insert(key(cq), pt);
                    best = Some((quality, cq, window));
                    if calm.is_some() {
                        self.weighted.lock().unwrap().insert(a, weighted);
                    }
                    // only count the video data, as for the source: the container overhead per piece goes away when joining
                    *live[i].lock().unwrap() = (b - a, r["bytes"].as_u64().unwrap_or(size));
                    report();
                }
                if quality >= floor || attempt == 4 || task.is_some() {
                    break;
                }
                // Dark and noisy pictures react less to the level than usual: learn from the last two attempts
                let slope = match last {
                    Some((c, q)) if c - cq > 0.5 => ((quality - q) / (c - cq)).clamp(0.3, format.slope),
                    _ => format.slope,
                };
                if attempt >= 2 && (cq <= lo + 0.1 || last.is_some_and(|(_, q)| quality < q + 0.2)) {
                    break; // more bits don't help here any more
                }
                last = Some((cq, quality));
                plan = plan_from(&scores, r["cqs"].as_str().unwrap_or(""), goal + 0.3, slope, (lo, hi));
                let show = |v: f64| self.scale.map_or_else(|| format!("{v:.1}"), |k| k.metric.show(k.note(v)));
                self.sink.log(&format!("Stück {}: {} {}, schwächste Sekunde {} – {}. Durchgang mit Plan", i + 1, self.scale.map_or("VMAF", |k| k.metric.label()), show(vmaf), show(window), attempt + 2));
            }
            missing.fetch_add(lost, SeqCst);
            let (_, cq, window) = best.unwrap();
            Ok(Outcome::turbo(file_no, (a, b), cq, window, points, format!("p{}", preset_of(i))))
        };

        self.sink.log(&format!(
            "Turbo: {} Stücke, {slots} gleichzeitig, {}, Qualität wird beim Encodieren nachgeregelt{}",
            chunks.len(),
            if av1 && need > P2_ONLY && need <= P2_LIMIT { "P2 und P1".into() } else { format!("P{}", preset_of(0)) },
            if cpu_only { ", CPU dekodiert" } else if cpu_decode { ", CPU hilft beim Dekodieren" } else { "" }
        ));
        self.sink.progress("Turbo", from, "");
        let more_work = || !halt() && { let q = queue.lock().unwrap(); q.next < chunks.len() || !q.again.is_empty() };
        let first_slots = slots.min(chunks.len()); // it holds back later files for this long, otherwise they slip in between two requests
        std::thread::scope(|scope| {
            for _ in 0..(slots + if ahead { procs } else { 0 }).min(chunks.len()) {
                scope.spawn(|| {
                    let (mut waited, mut seen) = (0, 0);
                    loop {
                        let slot = match pool.slot(demand, more_work) {
                            Ok(Some(p)) => p,
                            Ok(None) => return,
                            Err(e) => return fail(e),
                        };
                        let n = {
                            let mut q = queue.lock().unwrap();
                            match q.again.pop() {
                                Some(n) => n,
                                None if q.next < chunks.len() => {
                                    q.next += 1;
                                    q.next - 1
                                }
                                None => {
                                    drop(q);
                                    return slot.release();
                                }
                            }
                        };
                        if n + 1 >= first_slots {
                            pool.arrived();
                        }
                        match one(&slot, order[n]) {
                            Ok(o) => {
                                if let Some(f) = &joiner {
                                    f.ready(o.index, self.work.join(Self::chunk_name(o.index, o.cq)));
                                }
                                *done[order[n]].lock().unwrap() = Some(o);
                                if !more_work() {
                                    slot.release();
                                }
                            }
                            // No room on the card: go on with fewer pieces at the same time
                            Err(e) if crowded(&e) && !halt() => {
                                drop(slot);
                                queue.lock().unwrap().again.push(n);
                                if !crowd.swap(true, SeqCst) {
                                    self.sink.log(&format!("Hinweis: Turbo läuft mit weniger Stücken gleichzeitig ({}).", plain(&e)));
                                }
                                // Only give up when not a single piece gets finished for half a minute
                                let ready = done.iter().filter(|d| d.lock().unwrap().is_some()).count();
                                waited = if ready == seen { waited + 1 } else { 0 };
                                seen = ready;
                                if waited > 30 {
                                    return fail(e);
                                }
                                std::thread::sleep(std::time::Duration::from_secs(1));
                            }
                            Err(e) => return fail(e),
                        }
                    }
                });
            }
        });
        if ctx.cancelled() {
            return Err(CANCELLED.into());
        }
        if let Some(e) = failed.into_inner().unwrap() {
            return Err(e);
        }
        let v: Vec<Outcome> = done.into_iter().filter_map(|d| d.into_inner().unwrap()).collect();
        if v.len() != chunks.len() {
            return Err("nicht alle Stücke wurden fertig".into());
        }
        match missing.load(SeqCst) {
            0 => {}
            // If this many are missing at the very first attempt, it is more likely that the times in the file are wrong
            n if n * if self.stage == 0 { source::GAPS_ALLOWED } else { 2 } > total => return Err("too many damaged pictures".into()),
            n => self.sink.log(&format!("Hinweis: Die Quelle ist beschädigt. {n} Bilder ließen sich nicht dekodieren, dort bleibt das Bild davor stehen.")),
        }
        *self.joiner.lock().unwrap() = joiner;
        Ok(v)
    }

    /// From this many video bytes on it is certain that the file won't be smaller than the original.
    pub(super) fn total_limit(&self, csum: &[u64]) -> Option<u64> {
        let j = self.env.job;
        let whole = self.a0 == 0 && self.b0 == self.pts.len();
        let a = &j.audio;
        let same_audio = a.mode == "copy" && !a.first_only && !a.mix && !a.normalize;
        (j.only_smaller && whole).then(|| if same_audio { csum[self.b0] } else { self.env.info.size })
    }
}

#[cfg(test)]
mod tests {
    use super::{spacing, balance, window_vram, per_degree, lasting, can_measure, places, plan_from, scale, usable, vram, Format, Metric, VRAM_SPARE, TEN_BIT};

    #[test]
    fn pieces_fit_into_graphics_memory() {
        let (hd, qhd, uhd) = (1920.0 * 1080.0, 2560.0 * 1440.0, 3840.0 * 2160.0);
        // 16 GB as before, also without a figure
        assert_eq!([hd, qhd, uhd].map(|w| places(w, 0.0, Some(14.0))), [(3, 3), (3, 3), (3, 2)]);
        assert_eq!([hd, qhd, uhd, 2.0 * uhd].map(|w| places(w, 0.0, None)), [(3, 3), (3, 3), (3, 2), (3, 1)]);
        // measured (GiB): 1080p 9 pieces 5.25 · 1440p 7.32 · 4K 6 pieces 9.73; the estimate must never be below that
        assert!(vram(3, 3, hd, 0.0) >= 5.25 && vram(3, 3, qhd, 0.0) >= 7.32 && vram(3, 2, uhd, 0.0) >= 9.73);
        for free in [1.0, 3.0, 5.0, 7.0, 10.0] {
            for w in [hd, qhd, uhd, 2.0 * uhd] {
                let (p, j) = places(w, 0.0, Some(free));
                assert!((p, j) == (1, 1) || vram(p, j, w, 0.0) <= free - VRAM_SPARE);
            }
        }
        assert!(places(qhd, 0.0, Some(7.0)).0 * places(qhd, 0.0, Some(7.0)).1 >= 6, "8-GB-Karte bleibt schnell");
        // 10 bit (measured: 1440p 6 pieces 7.75 · 4K 3 pieces 7.05, plus one ahead)
        assert!(vram(3, 2, TEN_BIT * qhd, 0.0) >= 7.75 && vram(3, 2, TEN_BIT * uhd, 0.0) >= 7.05);
        assert_eq!([hd, qhd, uhd].map(|w| places(TEN_BIT * w, 0.0, Some(14.0))), [(3, 3), (3, 2), (3, 1)]);
        assert!(places(TEN_BIT * qhd, 0.0, Some(7.0)).0 * places(TEN_BIT * qhd, 0.0, Some(7.0)).1 >= 4, "8-GB-Karte");
        assert_eq!((usable((0.4, 16.0)), usable((14.0, 16.0))), (8.0, 14.0));
    }

    #[test]
    fn cvvdp_needs_more_memory_and_matching_values() {
        let (qhd, uhd) = (2560.0 * 1440.0, 3840.0 * 2160.0);
        // measured per job (GiB), the estimate must never be below that
        for (p, ten, actual) in [(qhd, true, 0.235), (qhd, false, 0.041), (uhd, true, 0.547), (uhd, false, 0.102)] {
            let f = window_vram(p, ten, 60.0);
            assert!(f >= actual && f < actual + 0.08, "{p} {ten}: {f}");
        }
        assert!(window_vram(qhd, true, 120.0) > 0.5 && window_vram(1280.0 * 720.0, false, 24.0) < 0.01);
        assert_eq!(places(TEN_BIT * uhd, window_vram(uhd, true, 60.0), Some(14.0)), (3, 1));
        assert_eq!([24.0, 60.0, 120.0, 240.0].map(|f| spacing(Metric::Cvvdp, f)), [3, 3, 5, 7]);
        assert!(can_measure(Metric::Cvvdp, true, 239.76) && !can_measure(Metric::Cvvdp, false, 300.0) && !can_measure(Metric::Ssimu2, true, 60.0));
        // without a figure the usual score applies, inside 93 always stands for the target, one VMAF point is about 0.042 with AV1
        assert_eq!((Metric::chosen("", true), Metric::chosen("", false), Metric::chosen("vmaf", true)), (Some(Metric::Cvvdp), None, None));
        let k = scale(Metric::Cvvdp, "av1", 0.0);
        assert!(k.target == 9.55 && (k.note(93.0) - 9.55).abs() < 1e-9 && (k.note(92.0) - 9.508).abs() < 1e-3);
        assert_eq!((scale(Metric::Cvvdp, "hevc", 93.0).target, scale(Metric::Ssimu2, "av1", 0.0).target), (9.95, 60.0));
        assert!((per_degree(1920, 1080) - 37.843).abs() < 1e-9 && (per_degree(2160, 3840) - 75.402).abs() < 1e-9 && per_degree(1080, 1920) == per_degree(640, 360));
    }

    #[test]
    fn balance_keeps_the_file_size() {
        // as much bonus as deduction: the calm parts cost more than the fast ones save
        assert!((balance(&[0.0; 50]) + 0.8).abs() < 1e-9);
        assert!(balance(&[-5.0, 5.0]) < -1.5 && balance(&[-5.0, 5.0]) > -2.5);
        assert!(balance(&[4.0; 9]) > balance(&[1.0; 9]));
    }

    #[test]
    fn second_attempt_only_for_passing_problems() {
        assert!(lasting("too many damaged pictures") && lasting("decode") && lasting("NVENC: driver too old"));
        assert!(!lasting("NVENC nv.nvEncOpenEncodeSessionEx(&op, &enc) = 21") && !lasting("CUDA cuMemAlloc = 2") && !lasting("nicht alle Stücke wurden fertig"));
    }

    #[test]
    fn level_fits_size_and_frame_rate() {
        let l = |c, w: f64, h: f64, f: f64| Format::of(c, w * h, w * h * f).level;
        assert_eq!([l("h264", 1920.0, 1080.0, 60.0), l("h264", 2560.0, 1440.0, 60.0), l("h264", 3840.0, 2160.0, 60.0)], [42, 51, 52]);
        assert_eq!([l("hevc", 1920.0, 1080.0, 60.0), l("hevc", 3840.0, 2160.0, 60.0), l("hevc", 3840.0, 2160.0, 120.0)], [153, 153, 156]);
        assert_eq!(l("av1", 3840.0, 2160.0, 60.0), 0);
    }

    #[test]
    fn plan_lifts_only_the_weak_spot() {
        let mut s = vec![93.0; 64];
        s[24..40].fill(84.0);
        let p = plan_from(&s, "0:40.00", 93.0, 0.9, (12.0, 50.0));
        assert_eq!(p, "0:40.00 16:35.00 24:30.00 40:35.00 48:40.00");
    }

    #[test]
    fn plan_knows_used_levels_and_limits() {
        assert_eq!(plan_from(&[20.0; 16], "0:20.00", 93.0, 0.9, (12.0, 50.0)), "0:12.00");
        assert_eq!(plan_from(&[93.0; 32], "0:36.00 16:30.00", 93.0, 0.9, (12.0, 50.0)), "0:36.00 8:33.00 16:30.00");
    }
}
