// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! The pool: the GPU helpers (g2pnv.exe) of Turbo. They don't belong to a single job but stay open for a whole list.
//! Opening encoder sessions takes up to a second per file, in which the card would otherwise wait. If two jobs run at once (head_start.rs),
//! they share the slots: the earlier one goes first, the next one gets what is left.
use crate::{ff, win};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::SeqCst};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub(super) const PROCS: usize = 3; // a single process only reaches ~900 frames/s at the encoder, three together ~1200
/// An idle pool stays open for this long if more files are expected. It takes up graphics memory.
const IDLE_FOR: Duration = Duration::from_secs(8);
/// A pool works for at most this long without a break, after that the list starts with new helpers: only before they start it can be measured how
/// much graphics memory is free. If a game was started in the meantime, fewer pieces run at once then. It also clears whatever was left behind.
const FRESH: Duration = Duration::from_secs(300);
/// If a helper doesn't answer for this long after "stop", it hangs.
const STUCK_AFTER: Duration = Duration::from_secs(10);

pub(super) const DEAD: &str = "g2pnv beendet sich unerwartet";
pub(super) const TOO_OLD: &str = "g2pnv.exe gehört zu einer älteren Version, bitte zusammen mit GPU2Pass.exe ersetzen";

static CURRENT: Mutex<Option<Arc<Pool>>> = Mutex::new(None);
/// Are more files coming in the list? Then the pool stays open between two jobs.
static STAYS_OPEN: AtomicBool = AtomicBool::new(false);
static COUNTER: AtomicUsize = AtomicUsize::new(1);

struct Helper {
    child: Mutex<Child>,
    input: Mutex<Option<ChildStdin>>,
    /// waiting jobs; None = the process is gone
    waiting: Mutex<Option<HashMap<usize, Sender<Value>>>>,
    pid: u32,
    out: Mutex<Option<BufReader<ChildStdout>>>,
    ready: OnceLock<Result<(), String>>,
}

impl Helper {
    fn new(exe: &Path) -> Result<Arc<Helper>, String> {
        let mut c = ff::cmd(&exe.to_string_lossy());
        c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let mut child = c.spawn().map_err(|e| format!("{}: {e}", exe.display()))?;
        let pid = child.id();
        win::die_with_us(pid);
        let (input, out) = (child.stdin.take(), child.stdout.take().map(BufReader::new));
        Ok(Arc::new(Helper { child: Mutex::new(child), input: Mutex::new(input), waiting: Mutex::new(Some(HashMap::new())), pid, out: Mutex::new(out), ready: OnceLock::new() }))
    }

    /// Waits until the process is ready. After that a thread of its own hands out its answers to the waiting jobs.
    fn wait_ready(self: &Arc<Self>) -> Result<(), String> {
        self.ready
            .get_or_init(|| {
                let mut out = self.out.lock().unwrap().take().ok_or(DEAD)?;
                let mut line = String::new();
                let _ = out.read_line(&mut line);
                let ready: Value = serde_json::from_str(line.trim()).unwrap_or(Value::Null);
                if ready["ready"] != true || ready["film"] != true {
                    return Err(ready["error"].as_str().unwrap_or(if line.is_empty() { DEAD } else { TOO_OLD }).to_string());
                }
                let h = self.clone();
                std::thread::spawn(move || h.listen(out));
                Ok(())
            })
            .clone()
    }

    fn listen(&self, out: BufReader<ChildStdout>) {
        for line in out.lines().map_while(Result::ok) {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            let id = v["id"].as_u64().unwrap_or(0) as usize;
            if let Some(w) = self.waiting.lock().unwrap().as_mut() {
                if v["progress"].is_null() {
                    if let Some(tx) = w.remove(&id) {
                        let _ = tx.send(v);
                    }
                } else if let Some(tx) = w.get(&id) {
                    let _ = tx.send(v);
                }
            }
        }
        *self.waiting.lock().unwrap() = None; // drop the senders: whoever is still waiting gets an error
    }

    fn is_alive(&self) -> bool {
        self.waiting.lock().unwrap().is_some()
    }

    fn send(&self, line: &str) -> bool {
        self.input.lock().unwrap().as_mut().is_some_and(|i| writeln!(i, "{line}").and_then(|_| i.flush()).is_ok())
    }

    fn kill(&self) {
        let _ = self.child.lock().unwrap().kill();
    }
}

/// A slot at a helper. When it is dropped, it is free again.
pub(super) struct Slot<'a> {
    pool: &'a Pool,
    helper: usize,
    load: f64,
    /// The CPU should decode this piece (at most one per helper)
    pub cpu: bool,
}

impl Slot<'_> {
    /// Sends a job and waits for the result; interim states go to `on`. If `halt` says yes, the piece is cancelled.
    pub fn run(&self, id: usize, req: &Value, halt: impl Fn() -> bool, mut on: impl FnMut(&Value)) -> Result<Value, String> {
        let h = &self.pool.helpers.lock().unwrap()[self.helper].clone();
        let (tx, rx) = channel();
        h.waiting.lock().unwrap().as_mut().ok_or(DEAD)?.insert(id, tx);
        if !h.send(&req.to_string()) {
            return Err(DEAD.into());
        }
        let mut stopped_at: Option<Instant> = None;
        loop {
            let v = match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(v) => v,
                Err(RecvTimeoutError::Disconnected) => return Err(DEAD.into()),
                Err(RecvTimeoutError::Timeout) => {
                    if stopped_at.is_none() && halt() {
                        h.send(&json!({"id": id, "op": "stop"}).to_string());
                        stopped_at = Some(Instant::now());
                    }
                    if stopped_at.is_some_and(|t| t.elapsed() > STUCK_AFTER) {
                        self.pool.kill_all();
                    }
                    continue;
                }
            };
            if !v["progress"].is_null() {
                on(&v);
            } else if v["ok"] == true {
                return Ok(v);
            } else {
                return Err(v["error"].as_str().unwrap_or("unbekannter Fehler").into());
            }
        }
    }

    /// Nothing more is coming here: the helper may close an encoder session that nobody needs any more.
    pub fn release(&self) {
        if !STAYS_OPEN.load(SeqCst) && self.pool.state.lock().unwrap().users < 2 {
            self.pool.helpers.lock().unwrap()[self.helper].send("release");
        }
    }
}

impl Slot<'_> {
    /// Close the encoder session of this slot, also if more files are coming.
    pub fn close_encoder(&self) {
        self.pool.helpers.lock().unwrap()[self.helper].send("release");
    }
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        let mut s = self.pool.state.lock().unwrap();
        s.load[self.helper] -= self.load;
        if self.cpu {
            s.cpu[self.helper] -= 1;
        }
        drop(s);
        self.pool.cv.notify_all();
    }
}

/// How much a piece needs.
#[derive(Clone, Copy)]
pub(super) struct Demand {
    /// Priority: smaller number first
    pub rank: u64,
    /// this many processes and this many pieces per process fit into the graphics memory at this picture size
    pub procs: usize,
    pub jobs: usize,
    /// one piece more than sessions: it already opens its source and gets the encoder as soon as one is free
    pub one_ahead: bool,
    /// one piece per helper decodes on the CPU
    pub cpu: bool,
}

struct State {
    /// share in use per helper, 1 = full
    load: Vec<f64>,
    cpu: Vec<usize>,
    waiting: BTreeSet<(u64, u64)>,
    /// Jobs that have begun, are still reading their source and need slots in a moment: later ones don't push in front of them
    arriving: Vec<u64>,
    serial: u64,
    users: usize,
    idle_since: Instant,
}

pub(super) struct Pool {
    exe: PathBuf,
    helpers: Mutex<Vec<Arc<Helper>>>,
    state: Mutex<State>,
    cv: Condvar,
    broken: AtomicBool,
    since: Instant,
    /// Graphics memory (free, total) before the helpers were running
    pub memory: Option<(f64, f64)>,
}

impl Pool {
    fn new(exe: &Path, procs: usize) -> Result<Pool, String> {
        let memory = crate::gpu::card_memory();
        let helpers = (0..procs).map(|_| Helper::new(exe)).collect::<Result<Vec<_>, _>>()?;
        Ok(Pool {
            exe: exe.into(),
            state: Mutex::new(State { load: vec![0.0; procs], cpu: vec![0; procs], waiting: BTreeSet::new(), arriving: Vec::new(), serial: 0, users: 0, idle_since: Instant::now() }),
            helpers: Mutex::new(helpers),
            cv: Condvar::new(),
            broken: AtomicBool::new(false),
            since: Instant::now(),
            memory,
        })
    }

    fn healthy(&self) -> bool {
        !self.broken.load(SeqCst) && self.helpers.lock().unwrap().iter().all(|h| h.is_alive())
    }

    fn pids(&self) -> Vec<u32> {
        self.helpers.lock().unwrap().iter().map(|h| h.pid).collect()
    }

    /// End everything at once, for example after an error of the driver. Whoever is still working gets `DEAD`.
    pub fn kill_all(&self) {
        self.broken.store(true, SeqCst);
        self.helpers.lock().unwrap().iter().for_each(|h| h.kill());
        self.cv.notify_all();
    }

    /// Waits for a slot. None = `more_work` says that there is nothing left to do.
    pub fn slot(&self, b: Demand, more_work: impl Fn() -> bool) -> Result<Option<Slot<'_>>, String> {
        let per = 1.0 / b.jobs.max(1) as f64;
        let mut s = self.state.lock().unwrap();
        s.serial += 1;
        let me = (b.rank, s.serial);
        s.waiting.insert(me);
        let r = loop {
            if self.broken.load(SeqCst) {
                break Err(DEAD.to_string());
            }
            if !more_work() {
                break Ok(None);
            }
            if s.waiting.first() == Some(&me) && !s.arriving.iter().any(|&r| r < b.rank) {
                let n = b.procs.clamp(1, s.load.len());
                let k = (0..n).min_by(|&x, &y| s.load[x].total_cmp(&s.load[y])).unwrap();
                let full = if b.one_ahead && (0..n).all(|k| s.load[k] + per > 1.001) { 1.001 + per } else { 1.001 };
                if s.load[k] + per <= full {
                    s.load[k] += per;
                    let cpu = b.cpu && s.cpu[k] == 0;
                    s.cpu[k] += cpu as usize;
                    break Ok(Some((k, cpu)));
                }
            }
            s = self.cv.wait_timeout(s, Duration::from_millis(200)).unwrap().0;
        };
        s.waiting.remove(&me);
        drop(s);
        self.cv.notify_all(); // the next one in line
        let Some((k, cpu)) = r? else { return Ok(None) };
        let p = Slot { pool: self, helper: k, load: per, cpu };
        let h = self.helpers.lock().unwrap()[k].clone();
        h.wait_ready()?;
        Ok(Some(p))
    }

    /// A line for all helpers, for example the shift of the level for a whole film.
    pub fn tell(&self, line: &str) {
        self.helpers.lock().unwrap().iter().for_each(|h| {
            h.send(line);
        });
    }

    /// Tell the waiting ones to check again whether there is something to do for them.
    pub fn wake(&self) {
        self.cv.notify_all();
    }

    /// The returned handle ends when all helpers are gone and their graphics memory is free.
    fn close(self: Arc<Self>) -> std::thread::JoinHandle<()> {
        self.broken.store(true, SeqCst);
        let all = std::mem::take(&mut *self.helpers.lock().unwrap());
        for h in &all {
            h.send("quit"); // all at once, before we wait for the first one
            *h.input.lock().unwrap() = None;
        }
        std::thread::spawn(move || {
            let t = Instant::now();
            for h in all {
                let mut c = h.child.lock().unwrap();
                while matches!(c.try_wait(), Ok(None)) {
                    if t.elapsed() > STUCK_AFTER {
                        let _ = c.kill();
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
        })
    }
}

/// Share of a job in the pool. When the last one leaves, it closes, unless more files are coming.
pub(super) struct PoolShare(Arc<Pool>, Mutex<Option<u64>>);

impl std::ops::Deref for PoolShare {
    type Target = Pool;
    fn deref(&self) -> &Pool {
        &self.0
    }
}

impl PoolShare {
    /// The running pool or a new one.
    pub fn take(exe: &Path) -> Result<PoolShare, String> {
        let mut a = CURRENT.lock().unwrap();
        let w = match a.as_ref().filter(|w| w.exe == exe && w.healthy()) {
            Some(w) => w.clone(),
            None => {
                let w = Arc::new(Pool::new(exe, PROCS)?);
                *a = Some(w.clone());
                w
            }
        };
        w.state.lock().unwrap().users += 1;
        Ok(PoolShare(w, Mutex::new(None)))
    }

    /// This job is still reading its source and will want slots with this rank after that.
    pub fn announce(&self, rank: u64) {
        self.state.lock().unwrap().arriving.push(rank);
        *self.1.lock().unwrap() = Some(rank);
    }

    /// From now on it asks for slots itself, or nothing comes of it any more.
    pub fn arrived(&self) {
        let r = self.1.lock().unwrap().take();
        if let Some(r) = r {
            let mut s = self.state.lock().unwrap();
            if let Some(i) = s.arriving.iter().position(|&x| x == r) {
                s.arriving.swap_remove(i);
            }
            drop(s);
            self.cv.notify_all();
        }
    }

    /// If this job needs fewer processes and is alone, the others go: they take up graphics memory.
    pub fn at_most(&self, procs: usize) {
        let mut h = self.helpers.lock().unwrap();
        let mut s = self.state.lock().unwrap();
        if s.users < 2 && procs < h.len() {
            for x in h.drain(procs..) {
                x.kill();
            }
            s.load.truncate(procs);
            s.cpu.truncate(procs);
        }
    }
}

impl Drop for PoolShare {
    fn drop(&mut self) {
        self.arrived();
        let mut a = CURRENT.lock().unwrap();
        {
            let mut s = self.state.lock().unwrap();
            s.users -= 1;
            s.idle_since = Instant::now();
            if s.users > 0 {
                return;
            }
        }
        let is_mine = a.as_ref().is_some_and(|w| Arc::ptr_eq(w, &self.0));
        if is_mine && STAYS_OPEN.load(SeqCst) && self.healthy() {
            std::thread::spawn(|| {
                std::thread::sleep(IDLE_FOR);
                close_if_idle(IDLE_FOR);
            });
            return;
        }
        if is_mine {
            *a = None;
        }
        self.0.clone().close();
    }
}

/// Closes the pool if it has been idle for at least this long.
fn close_if_idle(since: Duration) {
    let mut a = CURRENT.lock().unwrap();
    let idle = a.as_ref().is_some_and(|w| {
        let s = w.state.lock().unwrap();
        s.users == 0 && s.idle_since.elapsed() >= since
    });
    if idle {
        a.take().unwrap().close();
    }
}

/// Has the pool been running for long without a break? If it is idle right now, it closes at once and the next file opens a new one.
/// Yes means: it is still working. Until it is done nothing new should be added.
pub fn expired() -> bool {
    let fresh = std::env::var("G2P_FRISCH").ok().and_then(|v| v.parse().ok()).map_or(FRESH, Duration::from_secs);
    let mut a = CURRENT.lock().unwrap();
    let Some(w) = a.as_ref().filter(|w| w.since.elapsed() >= fresh) else { return false };
    if w.state.lock().unwrap().users > 0 {
        return true;
    }
    let w = a.take().unwrap();
    drop(a);
    let _ = w.close().join();
    false
}

/// Are more files coming? If not, an idle pool closes at once.
pub fn stay_open(yes: bool) {
    STAYS_OPEN.store(yes, SeqCst);
    if !yes {
        close_if_idle(Duration::ZERO);
    }
}

pub fn more_to_come() -> bool {
    STAYS_OPEN.load(SeqCst)
}

/// Ties the helpers to a job for cancel and pause, as long as the returned value lives.
pub struct Bound<'a>(&'a ff::Ctx, Vec<u32>);

pub(crate) fn bind(ctx: &ff::Ctx) -> Bound<'_> {
    let pids = CURRENT.lock().unwrap().as_ref().map(|w| w.pids()).unwrap_or_default();
    pids.iter().for_each(|&p| ctx.track(p));
    Bound(ctx, pids)
}

impl Drop for Bound<'_> {
    fn drop(&mut self) {
        self.1.iter().for_each(|&p| self.0.untrack(p));
    }
}

/// All helpers already look at the file (the analysis takes ~90 ms). They start up along the way.
pub(super) fn show_source(w: &Pool, src: &Path) {
    let all = w.helpers.lock().unwrap().clone();
    for h in all {
        h.send(&json!({"id": COUNTER.fetch_add(1, SeqCst), "op": "know", "src": src}).to_string());
    }
}

/// Id for a piece, unique across all jobs.
pub(super) fn next_number() -> usize {
    COUNTER.fetch_add(1, SeqCst)
}

/// Order of the jobs that work ahead in the background. 0 is the job the user is waiting for right now.
pub fn rank() -> u64 {
    static NEXT_SERIAL: AtomicU64 = AtomicU64::new(1);
    NEXT_SERIAL.fetch_add(1, SeqCst)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn empty_pool(procs: usize) -> Pool {
        Pool {
            exe: PathBuf::new(),
            helpers: Mutex::new(Vec::new()),
            state: Mutex::new(State { load: vec![0.0; procs], cpu: vec![0; procs], waiting: BTreeSet::new(), arriving: Vec::new(), serial: 0, users: 1, idle_since: Instant::now() }),
            cv: Condvar::new(),
            broken: AtomicBool::new(false),
            since: Instant::now(),
            memory: None,
        }
    }

    /// Like `Pool::slot`, but without a process behind it.
    fn take(w: &Pool, b: Demand) -> Option<usize> {
        let per = 1.0 / b.jobs as f64;
        let mut s = w.state.lock().unwrap();
        let n = b.procs.min(s.load.len());
        let k = (0..n).min_by(|&x, &y| s.load[x].total_cmp(&s.load[y])).unwrap();
        let full = if b.one_ahead && (0..n).all(|k| s.load[k] + per > 1.001) { 1.001 + per } else { 1.001 };
        (s.load[k] + per <= full).then(|| { s.load[k] += per; k })
    }

    #[test]
    fn slots_evenly_and_one_ahead() {
        let b = Demand { rank: 0, procs: 3, jobs: 2, one_ahead: true, cpu: false };
        let w = empty_pool(3);
        let order: Vec<_> = (0..10).map(|_| take(&w, b)).collect();
        assert_eq!(order, [Some(0), Some(1), Some(2), Some(0), Some(1), Some(2), Some(0), Some(1), Some(2), None], "6 Plätze, dann je Helfer eins voraus");
        let w = empty_pool(3);
        assert_eq!((0..7).filter(|_| take(&w, Demand { one_ahead: false, ..b }).is_some()).count(), 6);
        // Large pictures next to small ones: the memory is still enough
        let w = empty_pool(1);
        assert_eq!(take(&w, Demand { procs: 1, jobs: 3, one_ahead: false, ..b }), Some(0));
        assert_eq!(take(&w, Demand { procs: 1, jobs: 1, one_ahead: false, ..b }), None);
    }

    #[test]
    fn old_pool_winds_down() {
        let mut w = empty_pool(1);
        w.since = Instant::now().checked_sub(FRESH + Duration::from_secs(1)).unwrap();
        *CURRENT.lock().unwrap() = Some(Arc::new(w));
        assert!(expired(), "arbeitet noch: nichts Neues dazu");
        CURRENT.lock().unwrap().as_ref().unwrap().state.lock().unwrap().users = 0;
        assert!(!expired() && CURRENT.lock().unwrap().is_none(), "untätig: weg damit");
        *CURRENT.lock().unwrap() = Some(Arc::new(empty_pool(1)));
        assert!(!expired() && CURRENT.lock().unwrap().take().is_some(), "jung: bleibt");
    }

    #[test]
    fn whoever_has_nothing_left_holds_nobody_up() {
        let w = empty_pool(1);
        w.state.lock().unwrap().load[0] = 1.0;
        let b = Demand { rank: 0, procs: 1, jobs: 1, one_ahead: false, cpu: false };
        assert!(w.slot(b, || false).unwrap().is_none());
        assert!(w.state.lock().unwrap().waiting.is_empty());
        w.broken.store(true, SeqCst);
        assert_eq!(w.slot(b, || true).err().as_deref(), Some(DEAD));
    }
}
