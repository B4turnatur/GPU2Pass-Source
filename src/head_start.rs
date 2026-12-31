// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Head start: while one file of the list is being finished, the next ones already begin.
//! At the end of every file (last pieces, joining, checking) and at the start of the next (reading, counting frames) the card would otherwise stand
//! still. With short clips that is most of the time. The next files only get slots that nobody needs at the moment (smart/pool.rs). For the window
//! nothing changes: it still starts one job after the other. If one has already begun, `execute` takes over the running one. Until then nothing
//! appears that the user sees, and no original is touched (`Ctx::gate`).
use crate::ff::{Ctx, Tools, CANCELLED};
use crate::jobs::{self, Job, JobResult, Sink};
use crate::smart::pool;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime};

/// At most this many files work ahead.
const AT_MOST: usize = 5;
/// From this many bytes in the files before it, that is enough: with large videos the card is busy anyway.
const ENOUGH: u64 = 300 << 20;

type Stamp = Option<(u64, Option<SystemTime>)>;

enum Message {
    State(String, f64, String),
    Line(String),
}

/// What the job reports until someone takes it over, and after that.
#[derive(Default)]
struct Relay {
    open: Mutex<(Vec<Message>, Option<Result<JobResult, String>>)>,
    cv: Condvar,
}

impl Sink for Relay {
    fn progress(&self, phase: &str, fraction: f64, detail: &str) {
        let mut o = self.open.lock().unwrap();
        let new = Message::State(phase.into(), fraction, detail.into());
        match o.0.last_mut() {
            Some(m @ Message::State(..)) => *m = new, // only the latest state counts
            _ => o.0.push(new),
        }
        self.cv.notify_all();
    }
    fn log(&self, line: &str) {
        self.open.lock().unwrap().0.push(Message::Line(line.into()));
        self.cv.notify_all();
    }
}

struct EarlyJob {
    key: String,
    source: PathBuf,
    stamp: Stamp,
    target: PathBuf,
    target_exists: bool,
    ctx: Arc<Ctx>,
    begun: Instant,
    relay: Arc<Relay>,
}

impl EarlyJob {
    fn start(tools: &Tools, job: &Job) -> EarlyJob {
        let v = EarlyJob {
            key: key(job),
            source: job.input.clone().into(),
            stamp: stamp(Path::new(&job.input)),
            target: job.output.clone().into(),
            target_exists: Path::new(&job.output).exists(),
            ctx: Arc::new(Ctx::head_start(pool::rank())),
            begun: Instant::now(),
            relay: Arc::default(),
        };
        let (t, j, c, s) = (tools.clone(), job.clone(), v.ctx.clone(), v.relay.clone());
        ACTIVE.fetch_add(1, SeqCst);
        std::thread::spawn(move || {
            let run = std::panic::AssertUnwindSafe(|| jobs::run_job(&t, &c, &j, &*s));
            let r = std::panic::catch_unwind(run).unwrap_or_else(|_| Err("Unerwarteter Programmfehler bei dieser Datei.".into()));
            s.open.lock().unwrap().1 = Some(r);
            s.cv.notify_all();
            ACTIVE.fetch_sub(1, SeqCst);
        });
        v
    }

    /// Has anything changed since the start that matters for the result?
    fn still_valid(&self) -> bool {
        self.stamp.is_some() && self.stamp == stamp(&self.source) && self.target_exists == self.target.exists()
    }

    /// Cancels and waits until the temporary files are gone.
    fn discard(self) {
        self.ctx.cancel();
        let mut o = self.relay.open.lock().unwrap();
        while o.1.is_none() {
            o = self.relay.cv.wait(o).unwrap();
        }
    }
}

static EARLY_JOBS: Mutex<Vec<EarlyJob>> = Mutex::new(Vec::new());
/// This many are running or cleaning up right now.
static ACTIVE: AtomicUsize = AtomicUsize::new(0);

fn stamp(p: &Path) -> Stamp {
    p.metadata().ok().map(|m| (m.len(), m.modified().ok()))
}

fn key(job: &Job) -> String {
    serde_json::to_string(job).unwrap_or_default()
}

/// Only Turbo works ahead. Everything else uses the card in its own way.
fn suitable(j: &Job) -> bool {
    j.mode == "smart" && j.smart.turbo && j.smart.target == "vmaf" && !(j.join && j.segments.len() > 1)
}

/// The job reads or writes these files.
fn paths(j: &Job) -> Vec<String> {
    let target = Path::new(&j.output);
    let mut v = vec![PathBuf::from(&j.input), target.into()];
    if j.replace {
        v.push(Path::new(&j.input).with_extension(target.extension().unwrap_or_default()));
        v.push(j.fallback_output.clone().into());
    }
    v.iter().filter(|p| !p.as_os_str().is_empty()).map(|p| std::path::absolute(p).unwrap_or_else(|_| p.clone()).to_string_lossy().to_lowercase()).collect()
}

/// Which of the next jobs may already begin? One that needs the same files as an earlier one waits until it is its turn.
fn selection(running: Option<&Job>, next: &[Job], bytes: impl Fn(&Job) -> u64) -> Vec<usize> {
    let mut taken = running.map(paths).unwrap_or_default();
    let (mut before, mut v) = (0, Vec::new());
    for (i, j) in next.iter().enumerate() {
        let p = paths(j);
        let free = !p.iter().any(|x| taken.contains(x));
        taken.extend(p);
        if v.len() >= AT_MOST || before >= ENOUGH {
            break;
        }
        if free && suitable(j) {
            before += bytes(j);
            v.push(i);
        }
    }
    v
}

/// `running` was just started, these will probably come after it. What no longer belongs is cancelled.
/// Without `running` nobody has pressed Start yet.
pub fn plan(tools: &Tools, running: Option<&Job>, next: &[Job]) {
    if next.is_empty() && running.is_none() {
        return halt();
    }
    pool::stay_open(next.iter().any(suitable));
    let enabled = std::env::var_os("G2P_VORLAUF").is_none_or(|v| v != "0") && running.is_none_or(suitable);
    let choice = if enabled { selection(running, next, |j| Path::new(&j.input).metadata().map_or(0, |m| m.len())) } else { Vec::new() };
    let wanted: Vec<(String, &Job)> = choice.into_iter().map(|i| (key(&next[i]), &next[i])).collect();
    let wind_down = pool::expired();
    let now = running.map(key).unwrap_or_default(); // if `execute` hasn't picked it up yet, it stays
    let mut r = EARLY_JOBS.lock().unwrap();
    for v in std::mem::take(&mut *r) {
        if v.key == now || wanted.iter().any(|(s, _)| *s == v.key) {
            r.push(v);
        } else {
            v.ctx.cancel(); // cleans up in its own thread
        }
    }
    for (s, j) in wanted {
        if !wind_down && !r.iter().any(|v| v.key == s) {
            r.push(EarlyJob::start(tools, j));
        }
    }
}

/// The list is done, paused or cancelled.
pub fn halt() {
    pool::stay_open(false);
    for v in std::mem::take(&mut *EARLY_JOBS.lock().unwrap()) {
        v.ctx.cancel();
    }
}

/// The program ends: cancel, and wait at most this long until all temporary files are gone.
pub fn shut_down(at_most: Duration) {
    let t = Instant::now();
    halt();
    while ACTIVE.load(SeqCst) > 0 && t.elapsed() < at_most {
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Runs a job. If it already worked ahead, it goes on from there.
pub fn execute(tools: &Tools, ctx: &Ctx, job: &Job, sink: &dyn Sink) -> Result<JobResult, String> {
    let s = key(job);
    let v = {
        let mut r = EARLY_JOBS.lock().unwrap();
        let i = r.iter().position(|v| v.key == s);
        i.map(|i| r.remove(i))
    };
    let Some(v) = v else {
        if !suitable(job) {
            halt(); // needs the card for itself
        }
        return jobs::run_job(tools, ctx, job, sink);
    };
    if !v.still_valid() {
        v.discard();
        return jobs::run_job(tools, ctx, job, sink);
    }
    match take_over(&v, ctx, sink) {
        // What went wrong while working ahead gets one ordinary attempt
        Err(e) if !ctx.cancelled() => {
            sink.log(&format!("Hinweis: Die Datei wird noch einmal von vorn begonnen. ({})", crate::ff::last_line(&e)));
            jobs::run_job(tools, ctx, job, sink)
        }
        r => r,
    }
}

fn take_over(v: &EarlyJob, ctx: &Ctx, sink: &dyn Sink) -> Result<JobResult, String> {
    let _helpers = pool::bind(ctx); // "Cancel" and "Pause" apply to them from now on
    // If it was already done and only waited for the start, that time doesn't count. The work before does: otherwise it would say "took 0 s"
    let waited = v.ctx.at_gate_since().map_or(Duration::ZERO, |t| t.elapsed());
    v.ctx.open_gate();
    loop {
        let (messages, done) = {
            let mut o = v.relay.open.lock().unwrap();
            if o.0.is_empty() && o.1.is_none() {
                o = v.relay.cv.wait_timeout(o, Duration::from_millis(100)).unwrap().0;
            }
            (std::mem::take(&mut o.0), o.1.take())
        };
        for m in messages {
            match m {
                Message::State(p, f, d) => sink.progress(&p, f, &d),
                Message::Line(z) => sink.log(&z),
            }
        }
        if let Some(r) = done {
            if ctx.cancelled() && r.is_err() {
                return Err(CANCELLED.into());
            }
            return r.map(|x| JobResult { seconds: v.begun.elapsed().saturating_sub(waited).saturating_sub(ctx.paused_time()).as_secs_f64(), ..x });
        }
        if ctx.cancelled() {
            v.ctx.cancel();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(input: &str, output: &str) -> Job {
        let mut j: Job = serde_json::from_str(include_str!("head_start.test.json")).unwrap();
        (j.input, j.output) = (input.into(), output.into());
        j
    }

    #[test]
    fn who_may_work_ahead() {
        let a = job(r"C:\v\a.mp4", r"C:\v\a_klein.mkv");
        let b = job(r"C:\v\b.mp4", r"C:\v\b_klein.mkv");
        let c = job(r"C:\v\c.mp4", r"C:\v\c_klein.mkv");
        let small = |_: &Job| 50 << 20;
        assert_eq!(selection(Some(&a), &[b.clone(), c.clone()], small), [0, 1]);
        assert_eq!(selection(Some(&a), &[b.clone(), c.clone()], |_| 900 << 20), [0], "große Videos: nur das nächste");
        // the same source, the same target or an original that is replaced before
        assert_eq!(selection(Some(&a), &[job(r"C:\v\A.mp4", r"C:\v\a2.mkv"), c.clone()], small), [1]);
        assert_eq!(selection(Some(&a), &[job(r"C:\v\b.mp4", r"C:\v\a_klein.mkv")], small), [] as [usize; 0]);
        let mut e = a.clone();
        e.replace = true;
        assert_eq!(selection(Some(&e), &[job(r"C:\v\a.mkv", r"C:\v\x.mkv")], small), [] as [usize; 0]);
        let mut d = b.clone();
        d.smart.turbo = false;
        assert_eq!(selection(Some(&a), &[d, c], small), [1], "ohne Turbo wird nicht vorgearbeitet");
    }

    #[test]
    fn only_the_latest_state_is_kept() {
        let s = Relay::default();
        for i in 0..100 {
            s.progress("Turbo", i as f64 / 100.0, "");
        }
        s.log("Zeile");
        s.progress("Turbo", 1.0, "");
        assert_eq!(s.open.lock().unwrap().0.len(), 3);
    }
}
