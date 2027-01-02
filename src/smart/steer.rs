// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! "Smaller files", the way for AV1 with CVVDP since 2.0. All pieces run with the same level, because that gives the smallest file for a film.
//! While they encode, they report their scores, and one common shift keeps the whole film on the target. Parts that are clearly weaker get more
//! data inside g2pnv. Only what still misses the target after that is encoded again. If anything goes wrong here, the usual Turbo takes over.
//!
//! "Thorough" encodes everything twice. A fast first round notes what every field of 64x64 pixels costs and how much visible error it hides, the
//! second one, slow and with noise filter, puts the data where it helps most (native/fields.h).
use super::adaptive::Outcome;
use super::pool::{self, Demand, PoolShare, PROCS};
use super::turbo::{crowded, metric_values, needs_cpu, only_here, per_degree, source_fault, spacing, usable, Format, P2_LIMIT, UHD};
use super::*;
use std::collections::VecDeque;

/// The error grows by this much per level, as a logarithm (games 0.021 to 0.033, films from 0.014). Two probes show it for this very film.
const STEEP: f64 = 0.0215;
/// Parts further below the target than this get more data while they encode ...
const LIFT: f64 = 0.1;
/// ... and a piece that ends further below it than this is encoded again.
pub(super) const WEAK: f64 = 0.15;
/// Levels per unit of ln(bytes per error): where many bytes hide hardly any error (fine noise in a calm picture) it gets coarser, elsewhere finer.
const BENEFIT: f64 = 6.0;
/// A piece that turns out to be this many levels off after half a second starts over right away.
const START_OVER: f64 = 8.0;
/// From this target on the usual Turbo makes the smaller files (measured on five clips, 9.85 is still better here).
const TOO_HIGH: f64 = 9.88;
/// The whole film may be this much below the target.
const SLACK: f64 = 0.02;
/// Length of a piece in seconds. Shorter ones only if there are enough of them for every slot twice.
const PIECE: f64 = 16.0;
const SHORTEST: f64 = 5.0;
/// From this length on (seconds) a film learns fast enough while it encodes: no probes, and no second round at the end.
const LONG: f64 = 60.0;
const PROBES: usize = 3;
/// Thorough: preset of the first round and of the second. The first one only has to show where the bits and the errors are, P1 is as good as P7 for that.
const LOOK: u32 = 1;
const FINE: u32 = 7;
/// Thorough: the error of the second round at the same level, as a logarithm (nine clips: -0.03 to -0.21).
const BETTER: f64 = -0.08;
/// The probes count as much as this many scores.
const PROBE_WEIGHT: f64 = 40.0;
const LEVELS: (f64, f64) = (20.0, 190.0);
/// The groups of pictures need a card that can do so many B pictures. g2pnv says so at the first try, then it is known for all files.
static GROUPS: AtomicUsize = AtomicUsize::new(31);
/// A card that cannot say what its blocks cost can't do "Thorough". Known after the first try, too.
static NO_STATISTICS: AtomicBool = AtomicBool::new(false);

/// Did the card refuse something it can also do in a simpler way? Remembers what it can do.
pub(super) fn simpler(e: &str) -> bool {
    if e.contains("film: no statistics") {
        return !NO_STATISTICS.swap(true, SeqCst);
    }
    let most = e.split("film: groups up to ").nth(1).and_then(|r| r.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok());
    most.inspect(|&n: &usize| _ = GROUPS.fetch_min(n, SeqCst)).is_some()
}

/// Errors that the usual Turbo would run into just the same.
pub(super) fn final_error(e: &str) -> bool {
    [TOO_BIG, CANCELLED, "stopped"].contains(&e) || source_fault(e)
}

/// CVVDP: score of an error and back, as in cvvdp.h. Errors of several frames are put together as the root of their mean square.
fn score_of(error: f64) -> f64 {
    const A: f64 = 0.0439569391310215;
    const X: f64 = 0.9302042722702026;
    if error > 0.1 { 10.0 - A * error.powf(X) } else { 10.0 - A * 0.1f64.powf(X - 1.0) * error }
}

fn error_of(score: f64) -> f64 {
    const A: f64 = 0.0439569391310215;
    const X: f64 = 0.9302042722702026;
    if score < 10.0 - A * 0.1f64.powf(X) { ((10.0 - score) / A).powf(1.0 / X) } else { (10.0 - score) / (A * 0.1f64.powf(X - 1.0)) }
}

fn mean_square(scores: impl ExactSizeIterator<Item = f64>) -> f64 {
    let n = scores.len().max(1) as f64;
    scores.map(|s| error_of(s).powi(2)).sum::<f64>() / n
}

/// What one piece has reported so far: number of scores, sum of the squared errors, the same as if there were no shift, last frame, bytes as if
/// there were no shift, and for how many frames.
type Report = [f64; 6];

/// Finds the one shift of the level that puts the whole film on the target.
struct Steering {
    frames: Vec<usize>,
    target: f64,
    level: f64,
    steep: f64,
    /// every how many frames there is a score
    gap: usize,
    /// frames between going into the encoder and coming back with a score
    lag: f64,
    /// squared error at `level` according to the probes
    guess: f64,
    shift: f64,
    /// ln(bytes per error) of the whole film, pieces compare themselves with it
    mean: f64,
    /// squared error of every piece at `level` if everything has been encoded once already, otherwise empty
    before: Vec<f64>,
    seen: Vec<Option<Report>>,
}

impl Steering {
    fn new(frames: Vec<usize>, target: f64, level: f64, steep: f64, guess: f64, gap: usize, lag: f64) -> Self {
        Steering { seen: vec![None; frames.len()], frames, target, level, steep, gap, lag, guess, shift: 0.0, mean: 0.0, before: Vec::new() }
    }

    /// A piece reports. Some = the new shift for everything that is still to come, and the mean benefit.
    fn learn(&mut self, piece: usize, report: Report) -> Option<(f64, f64)> {
        if self.seen[piece].is_some_and(|old| report[0] < old[0]) {
            return None; // it started over: until it gets that far again, what is known already counts
        }
        self.seen[piece] = Some(report);
        let (count, sum) = self.seen.iter().flatten().fold((0.0, 0.0), |s, r| (s.0 + r[0], s.1 + r[2]));
        let film = (sum + PROBE_WEIGHT * self.guess) / (count + PROBE_WEIGHT);
        let benefit = |r: &Report| (r[4] / r[5].max(1.0)).max(1.0).ln() - (r[2] / r[0]).max(1e-3).ln();
        let (weight, all_benefit) = self.seen.iter().zip(&self.frames).filter_map(|(r, &n)| r.as_ref().map(|r| ((r[0] * self.gap as f64).min(n as f64), benefit(r)))).fold((0.0, 0.0), |s, (w, b)| (s.0 + w, s.1 + w * b));
        let mean = all_benefit / weight.max(1.0);
        let known: Vec<Option<f64>> = self.seen.iter().map(|r| r.as_ref().map(|r| (r[2] + 10.0 * film) / (r[0] + 10.0) * (2.0 * self.steep * (BENEFIT * (benefit(r) - mean)).clamp(-25.0, 25.0)).exp())).collect();
        let all = self.frames.iter().sum::<usize>() as f64;
        // How far off the first round was, as far as one can tell by now
        let off = self.seen.iter().zip(&self.before).filter_map(|(r, b)| r.map(|r| (r[2], r[0] * b))).fold((PROBE_WEIGHT * self.guess, PROBE_WEIGHT * self.guess), |s, x| (s.0 + x.0, s.1 + x.1));
        let mut open = all;
        let parts: Vec<(f64, f64)> = (0..self.frames.len())
            .map(|j| {
                let n = self.frames[j] as f64;
                match (known[j], self.seen[j]) {
                    (Some(q), Some(r)) => {
                        let done = (r[0] * self.gap as f64).min(n);
                        open -= done + (n - done).min(self.lag);
                        (n, q)
                    }
                    _ if !self.before.is_empty() => (n, self.before[j] * off.0 / off.1),
                    // not begun yet: half like its neighbours in the film, half like the average
                    _ => {
                        let near: Vec<f64> = known[..j].iter().rev().flatten().next().into_iter().chain(known[j + 1..].iter().flatten().next()).copied().collect();
                        (n, if near.is_empty() { film } else { 0.5 * film + 0.5 * near.iter().sum::<f64>() / near.len() as f64 })
                    }
                }
            })
            .collect();
        if open < 0.04 * all {
            return None; // the last frames shouldn't save anything any more
        }
        // The largest shift with which the whole film stays on the target. What is behind isn't made up for: a level that
        // swings makes the file larger. Parts that are lifted never get worse than the limit.
        let (room, limit) = (all * error_of(self.target + 0.004).powi(2), error_of(self.target - LIFT).powi(2));
        let (mut lo, mut hi) = (-60.0, 60.0);
        for _ in 0..16 {
            let mid = (lo + hi) / 2.0;
            let sum: f64 = parts.iter().map(|(n, q)| n * (q * (2.0 * self.steep * mid).exp()).min(limit)).sum();
            if sum < room { lo = mid } else { hi = mid }
        }
        if (lo - self.shift).abs() < 0.7 && (mean - self.mean).abs() < 0.08 {
            return None;
        }
        self.mean = mean;
        self.shift = lo.clamp(LEVELS.0 - self.level, LEVELS.1 - self.level);
        Some((self.shift, mean))
    }
}

/// How the encoder is set up, and how many pieces fit at the same time.
#[derive(Debug, PartialEq)]
pub(super) struct Setup {
    preset: u32,
    /// pictures per group minus one
    group: usize,
    places: usize,
    /// everything twice: first a quick look, then slow and with a map of the picture
    thorough: bool,
}

/// `free` = graphics memory in GiB, `most` = longest groups the card can do. None = not even two pieces fit, then the usual Turbo is the better way.
fn setup(pixels: f64, fps: f64, free: f64, most: usize, thorough: bool) -> Option<Setup> {
    // measured: 186 pictures in 10 bit per encoder (125 with groups of 16), and source and result of the last quarter of a second
    let window = 2.0 * ((0.125 * fps - 0.005).ceil() * 2.0 + 1.0);
    let fit = |group: usize| {
        if group > most {
            return 0;
        }
        // The noise filter takes up to 110 MB more, and changing the encoder between the rounds needs room: if the memory is full, everything takes ten times as long
        let (more, spare) = if thorough { (1.1e8, 2.5e9) } else { (0.0, 1.5e9) };
        let bytes = (if group > 15 { 186.0 } else { 125.0 } + window) * pixels * 3.0 + 5e7 + more;
        (((free * 1024f64.powi(3) - spare) / bytes).max(0.0) as usize).min(if pixels > 3e6 { 5 } else { 9 })
    };
    let fast = pixels > UHD && pixels * fps * 10.0 > P2_LIMIT && !thorough;
    let s = if fast && fit(31) < 3 { Setup { preset: 1, group: 15, places: fit(15), thorough } } else { Setup { preset: if thorough { FINE } else { 2 }, group: 31, places: fit(31), thorough } };
    if s.places >= 2 {
        return Some(s);
    }
    Some(Setup { group: 15, places: fit(15), ..s }).filter(|s| s.places >= 2)
}

enum Task {
    Probe(usize),
    /// first round of two
    Look(usize),
    /// None = with the common level and its shift
    Piece(usize, Option<f64>),
}

enum Phase {
    Probes(usize),
    Looks,
    Pieces,
    Repairs(usize),
}

struct Work {
    tasks: VecDeque<Task>,
    busy: usize,
    phase: Phase,
    done: bool,
    /// level the probes run with, and their squared errors
    probe_level: f64,
    probes: Vec<f64>,
    /// squared error of every piece in the first round of two
    looks: Vec<f64>,
    /// level and error of the first round of probes
    before: Option<(f64, f64)>,
    steep: f64,
}

/// The best version of a piece.
struct Version {
    level: f64,
    square: f64,
    score: f64,
    cq: f64,
    window: f64,
    point: Point,
    size: u64,
}

#[derive(Default)]
struct Piece {
    /// level and squared error of every attempt
    tries: Vec<(f64, f64)>,
    best: Option<Version>,
}

/// Size and settings of the film that began last. An open encoder holds up to 2.5 GB at 1440p: it only stays open if the next film can use it.
static LATEST: Mutex<String> = Mutex::new(String::new());

/// The level with which a piece should reach this error. Two attempts show how strongly it reacts.
fn closer(tries: &[(f64, f64)], wanted: f64, steep: f64) -> f64 {
    let (level, square) = tries[tries.len() - 1];
    let steep = match tries {
        [.., a, b] if (a.0 - b.0).abs() > 1.0 => ((a.1 / b.1).ln() / 2.0 / (a.0 - b.0)).clamp(0.01, 0.03),
        _ => steep,
    };
    (level - (square.sqrt() / wanted).ln() / steep).min(level - 2.0).max(LEVELS.0)
}

/// Always go on where the film is least known, so that it shows early how it turns out.
fn spread(n: usize) -> Vec<usize> {
    let mut order = vec![0];
    while order.len() < n {
        let next = (0..n).filter(|j| !order.contains(j)).max_by_key(|j| (order.iter().map(|x| x.abs_diff(*j)).min(), std::cmp::Reverse(*j)));
        order.extend(next);
    }
    order
}

impl Smart<'_> {
    /// Does this job take the new way? `memory` = graphics memory (free, total) in GiB.
    pub(super) fn steerable(&self, memory: Option<(f64, f64)>) -> Option<Setup> {
        let job = self.env.job;
        let fits = job.smart.smaller && job.video.codec == "av1" && self.shape.ten && job.smart.target == "vmaf" && self.scale.is_some_and(|k| k.metric == Metric::Cvvdp && k.target < TOO_HIGH);
        let fps = 1.0 / self.fdur;
        let long_enough = self.b0 - self.a0 >= (fps * 2.0).max(70.0) as usize;
        (fits && long_enough).then(|| setup(self.shape.w as f64 * self.shape.h as f64, fps, memory.map_or(12.0, usable), GROUPS.load(SeqCst), job.smart.thorough && !NO_STATISTICS.load(SeqCst)))?
    }

    /// Cut into this many pieces of equal length, if possible at key frames of the source.
    fn even_pieces(&self, packets: &[Packet], count: usize) -> Vec<(usize, usize)> {
        let (a, b) = (self.a0, self.b0);
        let n = b - a;
        let count = count.min((n as f64 * self.fdur / 2.0) as usize).max(1);
        let mut cuts = vec![a];
        for k in 1..count {
            let want = a + n * k / count;
            let last = *cuts.last().unwrap();
            let cut = (0..=n / count / 2).flat_map(|d| [want + d, want.saturating_sub(d)]).find(|&x| x > last + 1 && x + 1 < b && packets[x].key).unwrap_or(want);
            if cut > last + 1 && cut + 1 < b {
                cuts.push(cut);
            }
        }
        cuts.push(b);
        cuts.windows(2).map(|w| (w[0], w[1])).collect()
    }

    pub(super) fn steered(&self, pool: PoolShare, set: Setup, packets: &[Packet], csum: &[u64]) -> Result<Vec<Outcome>, String> {
        static FILM: AtomicUsize = AtomicUsize::new(0);
        let film = FILM.fetch_add(1, SeqCst) % 63 + 1; // two files can run at once, each has its own shift
        let t = Instant::now();
        let (info, ctx, scale) = (self.env.info, self.env.ctx, self.scale.unwrap());
        let (target, fps) = (scale.target, 1.0 / self.fdur);
        let seconds = (self.b0 - self.a0) as f64 * self.fdur;
        let (long, gap) = (seconds >= LONG, spacing(Metric::Cvvdp, fps));
        let rounds = (seconds / PIECE / set.places as f64).round().max(if seconds / set.places as f64 / 2.0 >= SHORTEST { 2.0 } else { 1.0 }) as usize;
        let chunks = self.even_pieces(packets, rounds * set.places);
        let places = set.places.min(chunks.len().max(if long { 1 } else { PROBES.min(set.places) }));
        let procs = places.min(PROCS);
        let jobs = places.div_ceil(procs);
        pool.at_most(procs);
        let _bound = (!ctx.in_background()).then(|| pool::bind(ctx));
        self.whole_film.store(true, SeqCst);
        pool.tell(&format!("shift {film} 0"));
        let format = format!("{}x{} {fps:.3} {} {} {}", self.shape.w, self.shape.h, set.preset, set.group, set.thorough);
        if std::mem::replace(&mut *LATEST.lock().unwrap(), format.clone()) != format {
            (0..3).for_each(|_| pool.tell("release")); // closes what nobody uses right now
        }
        let leave = |slot: &pool::Slot| if *LATEST.lock().unwrap() == format { slot.release() } else { slot.close_encoder() };
        let cpus = std::thread::available_parallelism().map(|x| x.get()).unwrap_or(8);
        let sw_threads = if self.lace || needs_cpu(&info.codec, &info.pix_fmt, info.width, info.height) { (cpus / places).clamp(2, 6) } else { 0 };
        let slope = Format::of("av1", 1.0, 1.0).slope;
        let (step, _) = metric_values(Metric::Cvvdp, "av1");

        // --- what all workers share
        let total: usize = chunks.iter().map(|c| c.1 - c.0).sum();
        let live: Vec<Mutex<(usize, u64)>> = chunks.iter().map(|_| Mutex::new((0, 0))).collect();
        let limit = self.total_limit(csum).unwrap_or(u64::MAX);
        let missing = AtomicUsize::new(0);
        let failed: Mutex<Option<String>> = Mutex::new(None);
        let pieces: Vec<Mutex<Piece>> = chunks.iter().map(|_| Mutex::default()).collect();
        let steering: Mutex<Option<Steering>> = Mutex::new(None);
        let lengths = || chunks.iter().map(|c| c.1 - c.0).collect::<Vec<_>>();
        let usual = (100.0 + (error_of(target) / error_of(9.55)).ln() / STEEP).clamp(LEVELS.0, LEVELS.1);
        let lag = set.group as f64 + 19.0;
        // Probes at key frames, spread over the film. Long enough for the window of CVVDP
        let look = ((0.55 * fps).round() as usize).max(33);
        let mut spots: Vec<usize> = (0..PROBES)
            .map(|i| {
                let middle = self.a0 + (self.b0 - self.a0) * (2 * i + 1) / (2 * PROBES);
                (self.a0..=middle).rev().find(|&k| packets[k].key).unwrap_or(self.a0)
            })
            .filter(|&k| k + look < self.b0)
            .collect();
        spots.dedup();
        if spots.is_empty() {
            spots.push(self.a0);
        }
        let all_pieces = || spread(chunks.len()).into_iter().map(|i| Task::Piece(i, None)).collect::<VecDeque<_>>();
        let all_looks = || (0..chunks.len()).map(Task::Look).collect::<VecDeque<_>>();
        let map_of = |i: usize| self.work.join(format!("tmp_{i:05}.map"));
        let work = Mutex::new(Work {
            tasks: match (long, set.thorough) {
                (false, _) => (0..spots.len()).map(Task::Probe).collect(),
                (true, true) => all_looks(),
                (true, false) => all_pieces(),
            },
            busy: 0,
            phase: match (long, set.thorough) {
                (false, _) => Phase::Probes(0),
                (true, true) => Phase::Looks,
                (true, false) => Phase::Pieces,
            },
            done: false,
            probe_level: if long { usual } else { 100.0 },
            probes: Vec::new(),
            looks: vec![0.0; chunks.len()],
            before: None,
            steep: STEEP,
        });
        if long && !set.thorough {
            *steering.lock().unwrap() = Some(Steering::new(lengths(), target, usual, STEEP, error_of(target).powi(2), gap, lag));
        }
        let cv = Condvar::new();
        let fail = |e: String| {
            if !only_here(&e) {
                pool.kill_all();
            }
            failed.lock().unwrap().get_or_insert(e);
            pool.wake();
            cv.notify_all();
        };
        let halt = || ctx.cancelled() || failed.lock().unwrap().is_some();
        let reported = Mutex::new(0usize);
        let looked: Vec<AtomicUsize> = chunks.iter().map(|_| AtomicUsize::new(0)).collect();
        let report = || {
            let (f, bytes) = live.iter().map(|l| *l.lock().unwrap()).fold((0, 0), |s, x| (s.0 + x.0, s.1 + x.1));
            // The first round of two counts as a third of the work, so that speed and progress fit the whole
            let f = if set.thorough { (looked.iter().map(|x| x.load(SeqCst)).sum::<usize>() + 2 * f) / 3 } else { f };
            let new = f as f64 - std::mem::replace(&mut *reported.lock().unwrap(), f) as f64;
            let el = t.elapsed().as_secs_f64().max(0.001);
            let (rate, times) = super::speed::report(new, new * self.fdur).unwrap_or((f as f64 / el, f as f64 * self.fdur / el));
            self.sink.progress("Turbo", 0.02 + 0.94 * f as f64 / total as f64, &format!("{rate:.0} Bilder/s · {times:.1}× Echtzeit"));
            if bytes >= limit {
                fail(TOO_BIG.into());
            }
        };
        let joiner = self.start_joiner(&chunks);

        // --- one encode: frames a..b with this level. `steer` = Some(number of the piece) if it follows the common shift. `map` = the map of the picture
        // for "Thorough", a first round (without `steer`) writes it, the second one uses it
        let encode = |slot: &pool::Slot, (a, b): (usize, usize), level: f64, tmp: &Path, steer: Option<usize>, map: Option<PathBuf>, on: &dyn Fn(&Value)| -> Result<(Value, Vec<f64>), String> {
            let (src, ta, t0, is_first) = self.origin(a);
            let id = pool::next_number();
            let mut req = json!({
                "id": id, "op": "encode", "src": src, "out": tmp, "frames": b - a, "ta": ta, "t0": t0,
                "ss": if is_first { -1.0 } else { (ta - t0 - self.fdur / 2.0).max(0.0) },
                "fdur": self.fdur, "model": self.model, "progress": 60, "preset": if set.thorough && steer.is_none() { LOOK } else { set.preset }, "b3": false, "lookahead": 0, "la_level": -1,
                "spatial_aq": true, "temporal_aq": true, "aq_strength": 3, "slots": jobs, "rank": ctx.rank(), "split": 15, "spare": 4, "lace": self.lace,
                "codec": "av1", "level": 0, "tier": 0, "maxrate": 1e9, "cq": 38.0, "target": 93.0, "plan": "0:38", "slope": slope,
                "cv": gap, "cv_goal": target, "cv_step": step, "cv_ppd": per_degree(self.shape.w, self.shape.h), "sw_threads": sw_threads,
                "film": film, "film_level": level.round(), "film_group": set.group
            });
            self.source_fields(&mut req, (a, b));
            if set.thorough {
                req[if steer.is_some() { "film_filter" } else { "film_note" }] = json!(1);
                if let Some(map) = map {
                    req[if steer.is_some() { "film_map" } else { "film_save" }] = json!(map);
                }
            }
            if let Some(nr) = steer {
                let common = steering.lock().unwrap().as_ref().map_or(STEEP, |s| s.steep);
                let own = nr == usize::MAX; // encoded again with a level of its own: only the lifting
                for (k, v) in [("film_steer", if own { 2.0 } else { 1.0 }), ("film_steep", common), ("film_limit", error_of(target - LIFT)), ("film_benefit", BENEFIT), ("film_off", if own { 0.0 } else { START_OVER }), ("again", if own { 0.0 } else { 1.0 })] {
                    req[k] = json!(v);
                }
            }
            let r = slot.run(id, &req, halt, |p| on(p))?;
            missing.fetch_add(r["missing"].as_u64().unwrap_or(0) as usize, SeqCst);
            let raw: Vec<Option<f64>> = r["scores"].as_array().into_iter().flatten().map(Value::as_f64).collect();
            if raw.len() != b - a || raw.iter().any(Option::is_none) || r["frames"].as_u64() != Some((b - a) as u64) {
                return Err(format!("Stück ab Bild {a}: {} statt {} Bilder gemessen", raw.iter().flatten().count(), b - a));
            }
            Ok((r, raw.into_iter().flatten().collect()))
        };
        let real = |scores: &[f64]| mean_square(scores.iter().map(|&v| scale.note(v)).collect::<Vec<_>>().into_iter());

        // --- one task. Returns what has to be done again
        let run = |slot: &pool::Slot, task: &Task| -> Result<Option<Task>, String> {
            match *task {
                Task::Probe(k) => {
                    let (a, tmp, level) = (spots[k], self.work.join(format!("tmp_p{k}.mkv")), work.lock().unwrap().probe_level);
                    let (_, scores) = encode(slot, (a, (a + look).min(self.b0)), level, &tmp, None, None, &|_| ())?;
                    work.lock().unwrap().probes.push(real(&scores));
                    Ok(None)
                }
                Task::Look(i) => {
                    let (tmp, level) = (self.work.join(format!("tmp_l{i}.mkv")), work.lock().unwrap().probe_level);
                    let on = |p: &Value| {
                        looked[i].store(p["progress"].as_u64().unwrap_or(0) as usize, SeqCst);
                        report();
                    };
                    let (_, scores) = encode(slot, chunks[i], level, &tmp, None, Some(map_of(i)), &on)?;
                    _ = std::fs::remove_file(&tmp);
                    looked[i].store(chunks[i].1 - chunks[i].0, SeqCst);
                    work.lock().unwrap().looks[i] = real(&scores);
                    Ok(None)
                }
                Task::Piece(i, own) => {
                    let (a, b) = chunks[i];
                    let attempt = pieces[i].lock().unwrap().tries.len();
                    let tmp = self.work.join(format!("tmp_{i:05}_{attempt}.mkv"));
                    let common = steering.lock().unwrap().as_ref().map_or(usual, |s| s.level);
                    let on = |p: &Value| {
                        if let Some(r) = p["sofar"].as_array() {
                            let v: Vec<f64> = r.iter().filter_map(Value::as_f64).collect();
                            if let (None, Ok(r)) = (own, Report::try_from(v)) {
                                let shift = steering.lock().unwrap().as_mut().and_then(|s| s.learn(i, r));
                                if let Some((x, mean)) = shift {
                                    pool.tell(&format!("shift {film} {x:.2} {mean:.4}"));
                                }
                            }
                            return;
                        }
                        *live[i].lock().unwrap() = (p["progress"].as_u64().unwrap_or(0) as usize, p["bytes"].as_u64().unwrap_or(0));
                        report();
                    };
                    let (r, scores) = encode(slot, (a, b), own.unwrap_or(common), &tmp, Some(own.map_or(i, |_| usize::MAX)), set.thorough.then(|| map_of(i)), &on)?;
                    let size = tmp.metadata().map_err(|e| e.to_string())?.len();
                    let square = real(&scores);
                    let steep = steering.lock().unwrap().as_ref().map_or(STEEP, |s| s.steep);
                    // level it had on average, with everything that was added on the way
                    let level = own.unwrap_or_else(|| {
                        let s = steering.lock().unwrap();
                        s.as_ref().and_then(|s| s.seen[i]).map_or(common, |r| common + (r[1] / r[2]).ln() / 2.0 / steep)
                    });
                    let (vmaf, vmin, p5, window) = self.score_stats(&scores, (a, b));
                    self.encodes.fetch_add(1, SeqCst);
                    self.enc_frames.fetch_add(b - a, SeqCst);
                    let mut p = pieces[i].lock().unwrap();
                    p.tries.push((level, square));
                    if p.best.as_ref().is_none_or(|v| square < v.square) {
                        // A number like the usual quality levels, so that the display stays comparable
                        let cq = val(key(((level + 40.0) / 4.0).clamp(1.0, 63.0) + 0.01 * attempt as f64));
                        ff::rename_waiting(Some(ctx), &tmp, &self.work.join(Self::chunk_name(i, cq)))?;
                        p.best = Some(Version { level, square, score: score_of(square.sqrt()), cq, window, point: Point { size, vmaf, vmin, p5 }, size });
                        *live[i].lock().unwrap() = (b - a, r["bytes"].as_u64().unwrap_or(size));
                        report();
                    }
                    let again = (score_of(square.sqrt()) < target - WEAK && p.tries.len() < 3).then(|| closer(&p.tries, error_of(target - WEAK + 0.06), steep));
                    if again.is_none() && long {
                        if let (Some(f), Some(v)) = (&joiner, &p.best) {
                            f.ready(i, self.work.join(Self::chunk_name(i, v.cq)));
                        }
                    }
                    Ok(again.map(|g| Task::Piece(i, Some(g))))
                }
            }
        };

        // --- nothing is running any more: what comes next?
        let whole = || {
            let (n, sum) = pieces.iter().zip(&chunks).fold((0.0, 0.0), |s, (p, c)| {
                let n = (c.1 - c.0) as f64;
                (s.0 + n, s.1 + n * p.lock().unwrap().best.as_ref().map_or(0.0, |v| v.square))
            });
            sum / n
        };
        let advance = |w: &mut Work| match w.phase {
            Phase::Probes(round) => {
                let error = (w.probes.iter().sum::<f64>() / w.probes.len().max(1) as f64).sqrt();
                let error = error_of(score_of(error) + 0.03); // the film is 0.03 better than the probes on average
                if let Some((level, e)) = w.before {
                    w.steep = ((error / e).ln() / (w.probe_level - level)).clamp(0.012, 0.035);
                }
                let level = (w.probe_level + (error_of(target) / error).ln() / w.steep).round().clamp(30.0, LEVELS.1);
                if round == 0 && (level - w.probe_level).abs() > 15.0 {
                    // Far away: once more with that level. Then it is also known how strongly this film reacts
                    w.before = Some((w.probe_level, error));
                    w.probe_level = level;
                    w.probes.clear();
                    w.tasks = (0..spots.len()).map(Task::Probe).collect();
                    w.phase = Phase::Probes(1);
                    return;
                }
                if set.thorough {
                    w.probe_level = level;
                    w.tasks = all_looks();
                    w.phase = Phase::Looks;
                    return;
                }
                let guess = (error * (w.steep * (level - w.probe_level)).exp()).powi(2);
                *steering.lock().unwrap() = Some(Steering::new(lengths(), target, level, w.steep, guess, gap, lag));
                w.tasks = all_pieces();
                w.phase = Phase::Pieces;
            }
            Phase::Looks => {
                let square = w.looks.iter().zip(&chunks).map(|(q, c)| q * (c.1 - c.0) as f64).sum::<f64>() / total as f64;
                let level = (w.probe_level + ((error_of(target) / square.sqrt().max(1e-3)).ln() - BETTER) / w.steep).round().clamp(30.0, LEVELS.1);
                let then = (2.0 * (BETTER + w.steep * (level - w.probe_level))).exp(); // what becomes of the error until the second round
                let mut s = Steering::new(lengths(), target, level, w.steep, square * then, gap, lag);
                s.before = w.looks.iter().map(|q| q * then).collect();
                *steering.lock().unwrap() = Some(s);
                w.tasks = all_pieces();
                w.phase = Phase::Pieces;
            }
            Phase::Pieces | Phase::Repairs(_) => {
                let round = if let Phase::Repairs(r) = w.phase { r } else { 0 };
                let (is, want) = (whole(), error_of(target).powi(2));
                if !long && round < 2 && score_of(is.sqrt()) < target - SLACK {
                    // The film is too weak: as few pieces as possible get finer, first those that bring most per byte
                    let miss = (is - want) * total as f64;
                    let weight = |i: usize| (chunks[i].1 - chunks[i].0) as f64 * pieces[i].lock().unwrap().best.as_ref().map_or(0.0, |v| v.square);
                    let per_byte = |i: usize| weight(i) / pieces[i].lock().unwrap().best.as_ref().map_or(1, |v| v.size) as f64;
                    let mut open: Vec<usize> = (0..chunks.len()).filter(|&i| pieces[i].lock().unwrap().tries.len() < 3).collect();
                    open.sort_by(|&x, &y| per_byte(y).total_cmp(&per_byte(x)));
                    let (mut chosen, mut part) = (Vec::new(), 0.0);
                    for i in open.into_iter().take(places) {
                        chosen.push(i);
                        part += weight(i);
                        if part * (1.0 - (-24.0 * w.steep).exp()) >= miss {
                            break;
                        }
                    }
                    if !chosen.is_empty() {
                        let down = (1.0 - miss / part).max(0.5).ln() / 2.0 / w.steep;
                        w.tasks = chosen.iter().map(|&i| Task::Piece(i, Some((pieces[i].lock().unwrap().best.as_ref().unwrap().level + down).max(LEVELS.0)))).collect();
                        w.phase = Phase::Repairs(round + 1);
                        return;
                    }
                }
                w.done = true;
            }
        };

        self.sink.log(&if set.thorough {
            format!("Turbo für kleinere Dateien: {} Stücke, {places} gleichzeitig, P{}, jedes Bild geprüft, gründlich in zwei Durchgängen", chunks.len(), set.preset)
        } else {
            format!("Turbo für kleinere Dateien: {} Stücke, {places} gleichzeitig, P{}, jedes Bild geprüft", chunks.len(), set.preset)
        });
        self.sink.progress("Turbo", 0.02, "");
        let demand = Demand { rank: ctx.rank(), procs, jobs, one_ahead: false, cpu: false };
        let open = || !halt() && !work.lock().unwrap().done;
        let (begun, active) = (AtomicUsize::new(0), AtomicUsize::new(places));
        std::thread::scope(|scope| {
            for _ in 0..places {
                scope.spawn(|| {
                    // A worker keeps its slot until the end. Otherwise every helper would open as many encoders as it ever had at once, and the
                    // graphics memory overflows
                    let slot = match pool.slot(demand, open) {
                        Ok(Some(s)) => s,
                        Ok(None) => return,
                        Err(e) => return fail(e),
                    };
                    if begun.fetch_add(1, SeqCst) + 1 == places {
                        pool.arrived();
                    }
                    loop {
                        let task = {
                            let mut w = work.lock().unwrap();
                            loop {
                                if w.done || halt() {
                                    drop(w);
                                    return leave(&slot);
                                }
                                if let Some(t) = w.tasks.pop_front() {
                                    w.busy += 1;
                                    break t;
                                }
                                // Nothing left to begin here: give the slot to the next file. One worker stays for what may have to be done again
                                if !matches!(w.phase, Phase::Probes(_) | Phase::Looks) && w.busy > 0 && active.load(SeqCst) > 1 && pool::more_to_come() {
                                    active.fetch_sub(1, SeqCst);
                                    drop(w);
                                    return leave(&slot);
                                }
                                w = cv.wait_timeout(w, std::time::Duration::from_millis(200)).unwrap().0;
                            }
                        };
                        let r = run(&slot, &task);
                        let mut w = work.lock().unwrap();
                        w.busy -= 1;
                        match r {
                            Ok(again) => {
                                if let Some(t) = again {
                                    w.tasks.push_front(t);
                                }
                                if w.tasks.is_empty() && w.busy == 0 {
                                    advance(&mut w);
                                }
                            }
                            // No room on the card: go on with one worker less
                            Err(e) if crowded(&e) && !halt() && active.fetch_sub(1, SeqCst) > 1 => {
                                w.tasks.push_front(task);
                                drop(w);
                                self.sink.log(&format!("Hinweis: Es läuft ein Stück weniger gleichzeitig ({}).", super::turbo::plain(&e)));
                                cv.notify_all();
                                return;
                            }
                            Err(e) => {
                                drop(w);
                                return fail(e);
                            }
                        }
                        drop(w);
                        cv.notify_all();
                    }
                });
            }
            // Places that would be left over belong to nobody, otherwise the next file opens one encoder too many
            for _ in places..procs * jobs {
                scope.spawn(|| {
                    while begun.load(SeqCst) < places && open() {
                        std::thread::sleep(std::time::Duration::from_millis(20));
                    }
                    if let Ok(Some(_kept)) = pool.slot(demand, open) {
                        while open() && active.load(SeqCst) == places {
                            std::thread::sleep(std::time::Duration::from_millis(50));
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
        let film_score = score_of(whole().sqrt());
        let again: usize = pieces.iter().map(|p| p.lock().unwrap().tries.len().saturating_sub(1)).sum();
        let mut all = Vec::new();
        for (i, p) in pieces.into_iter().enumerate() {
            let v = p.into_inner().unwrap().best.ok_or("nicht alle Stücke wurden fertig")?;
            if let (false, Some(f)) = (long, &joiner) {
                f.ready(i, self.work.join(Self::chunk_name(i, v.cq)));
            }
            all.push((v.score, Outcome::turbo(i, chunks[i], v.cq, v.window, BTreeMap::from([(key(v.cq), v.point)]), format!("p{}", set.preset))));
        }
        let weakest = all.iter().map(|v| v.0).fold(f64::MAX, f64::min);
        self.sink.log(&format!("Turbo fertig: CVVDP {film_score:.2}, schwächstes Stück {weakest:.2}, {again} noch einmal gemacht, {:.1} s", t.elapsed().as_secs_f64()));
        match missing.load(SeqCst) {
            0 => {}
            n if n * if self.stage == 0 { source::GAPS_ALLOWED } else { 2 } > total => return Err("too many damaged pictures".into()),
            n => self.sink.log(&format!("Hinweis: Die Quelle ist beschädigt. {n} Bilder ließen sich nicht dekodieren, dort bleibt das Bild davor stehen.")),
        }
        *self.joiner.lock().unwrap() = joiner;
        Ok(all.into_iter().map(|v| v.1).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scores_and_errors_match() {
        for s in [8.0, 9.3, 9.55, 9.9, 9.99, 9.999] {
            assert!((score_of(error_of(s)) - s).abs() < 1e-9, "{s}");
        }
        // like cvvdp.h: 10 - 0.04395... * q^0.9302
        assert!((score_of(1.0) - 9.9560430608).abs() < 1e-9 && score_of(0.0) == 10.0);
    }

    #[test]
    fn pieces_fit_and_4k60_gets_shorter_groups() {
        let (hd, qhd, uhd) = (1920.0 * 1080.0, 2560.0 * 1440.0, 3840.0 * 2160.0);
        let (setup, thorough) = (|w, f, free, most| super::setup(w, f, free, most, false), false);
        assert_eq!(setup(qhd, 60.0, 14.3, 31), Some(Setup { preset: 2, group: 31, places: 5, thorough }));
        assert_eq!(setup(hd, 60.0, 14.3, 31), Some(Setup { preset: 2, group: 31, places: 9, thorough }));
        assert_eq!(setup(uhd, 60.0, 14.3, 31), Some(Setup { preset: 1, group: 15, places: 3, thorough }));
        // measured with 15.4 GiB free: four pieces of 3840x1608 are one too many for two rounds
        assert_eq!((setup(3840.0 * 1608.0, 24.0, 15.4, 31).unwrap().places, super::setup(3840.0 * 1608.0, 24.0, 15.4, 31, true).unwrap().places), (4, 3));
        // thorough takes the long groups even if only two pieces fit
        assert_eq!(super::setup(uhd, 60.0, 14.3, 31, true), Some(Setup { preset: 7, group: 31, places: 2, thorough: true }));
        assert_eq!(setup(qhd, 60.0, 7.0, 31).map(|s| s.places), Some(2), "card with 8 GB");
        assert_eq!(setup(4.0 * uhd, 60.0, 14.3, 31), None, "8K stays with the usual Turbo");
        // cards that can only do shorter groups, or none of this kind
        assert_eq!(setup(qhd, 60.0, 14.3, 15).map(|s| (s.group, s.places >= 5)), Some((15, true)));
        assert_eq!(setup(qhd, 60.0, 14.3, 7), None);
    }

    #[test]
    fn who_takes_over_after_an_error() {
        assert!(!simpler("CUDA cuMemAlloc = 2") && GROUPS.load(SeqCst) == 31);
        assert!(simpler("film: groups up to 31") && simpler("g2pnv: film: groups up to 31."));
        assert!(final_error(TOO_BIG) && final_error(CANCELLED) && final_error("source ended early") && final_error("too many damaged pictures"));
        assert!(!final_error("Stück ab Bild 0: 3 statt 4 Bilder gemessen") && !final_error("NVENC nv.nvEncInitializeEncoder(enc, &ip) = 8"));
    }

    #[test]
    fn one_shift_for_the_whole_film() {
        // everything is exactly on the target: nothing to do
        let on = error_of(9.554).powi(2);
        let mut s = Steering::new(vec![600; 4], 9.55, 100.0, 0.02, on, 3, 50.0);
        assert!(s.learn(0, [40.0, 40.0 * on, 40.0 * on, 119.0, 4e6, 118.0]).unwrap().0.abs() < 0.7 && s.mean > 5.0);
        assert_eq!(s.learn(0, [48.0, 48.0 * on, 48.0 * on, 143.0, 4.8e6, 142.0]), None, "still the same");
        // clearly too good: coarser, and about as much as the error allows
        let good = error_of(9.7).powi(2);
        let mut s = Steering::new(vec![600; 4], 9.55, 100.0, 0.02, good, 3, 50.0);
        let x = s.learn(0, [40.0, 40.0 * good, 40.0 * good, 119.0, 4e6, 118.0]).unwrap().0;
        assert!((x - (on / good).ln() / 0.04).abs() < 0.5, "{x}");
        // too weak: finer
        let weak = error_of(9.3).powi(2);
        let mut s = Steering::new(vec![600; 4], 9.55, 100.0, 0.02, on, 3, 50.0);
        assert!(s.learn(1, [100.0, 100.0 * weak, 100.0 * weak, 299.0, 4e6, 298.0]).unwrap().0 < -5.0);
        // at the very end it leaves things as they are
        let mut s = Steering::new(vec![100], 9.55, 100.0, 0.02, on, 3, 50.0);
        assert_eq!(s.learn(0, [30.0, 30.0 * weak, 30.0 * weak, 89.0, 4e5, 88.0]), None);
        // started over: fewer scores than before don't count
        let mut s = Steering::new(vec![600; 4], 9.55, 100.0, 0.02, on, 3, 50.0);
        s.learn(1, [100.0, 100.0 * weak, 100.0 * weak, 299.0, 4e6, 298.0]);
        assert_eq!(s.learn(1, [8.0, 8.0 * good, 8.0 * good, 39.0, 1e5, 38.0]), None);
        assert_eq!(s.seen[1].unwrap()[0], 100.0);
    }

    #[test]
    fn the_first_round_says_what_is_to_come() {
        // two easy pieces and two hard ones, together exactly on the target
        let on = error_of(9.554).powi(2);
        let before = vec![0.5 * on, 1.5 * on, 0.5 * on, 1.5 * on];
        let mut s = Steering::new(vec![600; 4], 9.55, 100.0, 0.02, on, 3, 50.0);
        s.before = before.clone();
        // an easy piece turns out as expected: that is no reason to change anything for the whole film
        assert!(s.learn(0, [100.0, 50.0 * on, 50.0 * on, 299.0, 4e6, 298.0]).is_none_or(|x| x.0.abs() < 2.0));
        let mut blind = Steering::new(vec![600; 4], 9.55, 100.0, 0.02, on, 3, 50.0);
        assert!(blind.learn(0, [100.0, 50.0 * on, 50.0 * on, 299.0, 4e6, 298.0]).unwrap().0 > 5.0, "without the first round it believes the film is easy");
    }

    #[test]
    fn order_and_second_attempt() {
        assert_eq!(spread(5), [0, 4, 2, 1, 3]);
        let mut all = spread(17);
        all.sort_unstable();
        assert_eq!(all, (0..17).collect::<Vec<_>>());
        let want = error_of(9.46);
        let g = closer(&[(100.0, error_of(9.3).powi(2))], want, 0.02);
        assert!(g < 98.0 && g > 70.0, "{g}");
        // the second attempt hardly changed anything: this piece reacts weakly, so go further down
        let weak = error_of(9.3).powi(2);
        assert!(closer(&[(100.0, weak), (90.0, weak * 0.95)], want, 0.02) < closer(&[(90.0, weak * 0.95)], want, 0.02));
    }
}
