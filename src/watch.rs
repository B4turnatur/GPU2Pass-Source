// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Watch folders: report new video files as soon as they are completely written.
//! It checks every two seconds, that also works on network drives, where Windows often doesn't report changes.
//! Which files are already known is in `watched.json`. That way it can catch up on what was added while the program was closed.

use crate::ff;
use crate::walk::{Walk, Links};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

/// Size and modification time in nanoseconds since 1970 (0 = unknown)
type Sig = (u64, u64);

fn key(p: &Path) -> String {
    p.to_string_lossy().trim_start_matches(r"\\?\").to_lowercase()
}

fn sig(p: &Path) -> Option<Sig> {
    p.metadata().ok().map(|m| sig_from(&m))
}

fn sig_from(m: &std::fs::Metadata) -> Sig {
    (m.len(), m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as u64))
}

/// Files written by this program. None = being written right now, otherwise their state afterwards (if someone else changes them
/// later, they count as new again).
static OWN: Mutex<Option<HashMap<String, Option<Sig>>>> = Mutex::new(None);

pub fn own(p: &Path) {
    OWN.lock().unwrap().get_or_insert_default().insert(key(p), None);
}

pub fn own_done(p: &Path) {
    OWN.lock().unwrap().get_or_insert_default().insert(key(p), sig(p));
}

fn is_own(p: &Path, s: &Sig) -> bool {
    OWN.lock().unwrap().as_ref().and_then(|m| m.get(&key(p)).copied()).is_some_and(|o| o.is_none_or(|o| o == *s))
}

/// Is someone still writing to it? Then it can't be opened in a way that shuts out other writers.
fn being_written(p: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const SHARE_READ_DELETE: u32 = 0x1 | 0x4;
    std::fs::OpenOptions::new().read(true).share_mode(SHARE_READ_DELETE).open(p).is_err()
}

/// A watched folder as the UI sends it.
#[derive(Deserialize, Clone, Debug, Default)]
pub struct Folder {
    #[serde(rename = "pfad")]
    pub path: String,
    /// Subfolders count, too
    #[serde(rename = "unter", default)]
    pub subfolders: bool,
    /// a file has to be unchanged for this many seconds before it is reported
    #[serde(rename = "warte", default)]
    pub wait_s: u64,
    /// also report what was added while the program was closed
    #[serde(rename = "nach", default)]
    pub catch_up: bool,
    /// excluded subfolders, seen from the folder ("Game\\Old"). Nothing below them is ever reported
    #[serde(rename = "ausser", default)]
    pub excluded: Vec<String>,
}

/// What is already known about a folder. What is still waiting isn't in here and counts as new next time.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Known {
    #[serde(rename = "unter")]
    subfolders: bool,
    /// path, size, modification time
    #[serde(rename = "dateien")]
    files: Vec<(PathBuf, u64, u64)>,
    /// Subfolders that could never be read so far
    blind: Vec<PathBuf>,
}
/// The inventory per folder (in lower case)
pub type State = HashMap<String, Known>;

pub enum Event {
    /// new, completely written videos
    New(Vec<String>),
    /// these folders can't be reached right now (all of them, not only the new ones)
    Away(Vec<String>),
}

struct WatchedFile {
    sig: Sig,
    /// since when it has looked like this
    since: Instant,
    /// already reported, or part of the inventory
    known: bool,
}

/// If a network drive only answers "not there" after a long wait, it is left alone for this long. Otherwise the other folders would stand still as
/// well.
const AWAY_PAUSE: Duration = Duration::from_secs(30);

struct FolderView {
    o: Folder,
    dir: PathBuf,
    files: HashMap<PathBuf, WatchedFile>,
    /// Inventory from last time, until the folder is read for the first time (a network drive may only be reachable later)
    before: Option<Known>,
    seen: bool,
    /// Subfolders that could never be read so far: what is in them the first time is inventory and not new
    blind: Vec<PathBuf>,
    away: bool,
    rests_until: Option<Instant>,
}

pub struct Watcher {
    views: Vec<FolderView>,
    /// Has what is known changed since the last `state()`?
    pub changed: bool,
}

impl Watcher {
    /// `before` = inventory from last time. Folders missing in it start with what is there now.
    pub fn new(folders: &[Folder], mut before: State) -> Self {
        let views = folders.iter().map(|o| {
            let dir = PathBuf::from(&o.path);
            // If subfolders were added, their content is inventory. The old state doesn't know that, so start fresh
            let before = before.remove(&folder_key(&dir)).filter(|b| b.subfolders || !o.subfolders);
            FolderView { o: o.clone(), dir, files: HashMap::new(), before, seen: false, blind: Vec::new(), away: false, rests_until: None }
        }).collect();
        let mut w = Watcher { views, changed: false };
        w.first_look();
        w
    }

    /// Take the inventory right away. Nothing is reported here: something new has to look the same at the next look.
    fn first_look(&mut self) {
        let new = self.poll();
        debug_assert!(new.is_empty());
    }

    /// Videos below `dir` with the state the folder listing gives, sorted by path. Plus folders that could not be read (completely).
    fn list(dir: &Path, subfolders: bool) -> (Vec<(PathBuf, Sig)>, Vec<PathBuf>) {
        let enter = |p: &Path| !ff::skip_dir(p) && !crate::queue::originals::in_backup_folder(p);
        // Every two seconds, so gentler than when scanning
        let b = Walk { depth: if subfolders { 12 } else { 0 }, threads: 6, links: Links::Files, halt: &|| false, folder: &enter, file: &ff::is_video }.run(dir);
        let mut l: Vec<_> = b.files.into_iter().map(|(p, m)| (p, sig_from(&m))).collect();
        l.sort();
        (l, b.unreadable)
    }

    /// One look into all folders. New = unchanged for long enough, not empty, nobody is writing to it any more.
    pub fn poll(&mut self) -> Vec<String> {
        // If one watched folder is inside another, the closest one is in charge (ui/watch.js goes by the same rule)
        let all: Vec<(String, bool)> = self.views.iter().map(|b| (folder_key(&b.dir) + "\\", b.o.subfolders)).collect();
        let mut new = Vec::new();
        for (i, b) in self.views.iter_mut().enumerate() {
            let inner: Vec<_> = all.iter().filter(|(d, _)| *d != all[i].0 && d.starts_with(&all[i].0)).collect();
            let blocked: Vec<String> = b.o.excluded.iter().map(|a| a.replace('/', "\\").trim_matches('\\').to_lowercase()).filter(|a| !a.is_empty()).map(|a| format!("{}{a}\\", all[i].0)).collect();
            // Both are only tracked: what a closer folder reports, and what is excluded
            let closer_folder = |p: &Path| (!inner.is_empty() || !blocked.is_empty()) && {
                let k = key(p);
                blocked.iter().any(|d| k.starts_with(d.as_str())) || inner.iter().any(|(d, subfolders)| k.strip_prefix(d.as_str()).is_some_and(|rest| *subfolders || !rest.contains('\\')))
            };
            self.changed |= b.look(&closer_folder, &mut new);
        }
        new
    }

    /// Folders that can't be reached right now
    pub fn away(&self) -> Vec<String> {
        self.views.iter().filter(|b| b.away).map(|b| b.o.path.clone()).collect()
    }

    pub fn state(&mut self) -> State {
        self.changed = false;
        self.views.iter().filter_map(|b| {
            let known = if b.seen {
                let mut files: Vec<_> = b.files.iter().filter(|(_, d)| d.known).map(|(p, d)| (p.clone(), d.sig.0, d.sig.1)).collect();
                files.sort();
                Known { subfolders: b.o.subfolders, files, blind: b.blind.clone() }
            } else {
                b.before.clone()?
            };
            Some((folder_key(&b.dir), known))
        }).collect()
    }
}

fn folder_key(p: &Path) -> String {
    key(p).trim_end_matches('\\').to_string()
}

impl FolderView {
    /// Checks and appends new ones to `new`. true = something known was added or went away.
    fn look(&mut self, closer_folder: &dyn Fn(&Path) -> bool, new: &mut Vec<String>) -> bool {
        if self.rests_until.is_some_and(|t| Instant::now() < t) {
            return false;
        }
        let start = Instant::now();
        self.away = !self.dir.is_dir();
        self.rests_until = (self.away && start.elapsed() > Duration::from_secs(1)).then(|| Instant::now() + AWAY_PAUSE);
        if self.away {
            return false; // keep the inventory
        }
        let (files, failed) = Watcher::list(&self.dir, self.o.subfolders);
        if !self.seen && failed.contains(&self.dir) {
            return false; // can't be read at all yet: take the inventory next time
        }
        let there = |p: &Path| files.binary_search_by(|x| x.0.as_path().cmp(p)).is_ok();
        let first_time = !std::mem::replace(&mut self.seen, true);
        let mut differs = first_time;
        let fresh = first_time && self.before.is_none(); // nothing remembered: everything that is there is inventory
        if let Some(b) = self.before.take() {
            self.take_over(b, &files);
        }
        // deleted and created again = new; nothing was deleted from a folder that just can't be read
        self.files.retain(|p, d| {
            let stays = there(p) || failed.iter().any(|f| p.starts_with(f));
            differs |= !stays && d.known;
            stays
        });
        let (still, now_readable): (Vec<_>, Vec<_>) = std::mem::take(&mut self.blind).into_iter().partition(|b| failed.contains(b));
        self.blind = still;
        if first_time {
            let unknown = failed.into_iter().filter(|f| !self.blind.contains(f) && !self.files.keys().any(|p| p.starts_with(f))).collect::<Vec<_>>();
            self.blind.extend(unknown);
        }
        let wait_s = Duration::from_secs(self.o.wait_s);
        for (p, listed) in files {
            // Known and unchanged according to the folder listing: nothing to do. Only what looks different is asked for on its own: over a NAS
            // every request costs time, and the listing lags behind while someone is still writing
            if self.files.get(&p).is_some_and(|d| d.known && d.sig == listed) {
                continue;
            }
            let Some(sig) = (if fresh { Some(listed) } else { sig(&p) }) else { continue };
            let inventory = fresh || now_readable.iter().any(|b| p.starts_with(b)) && !self.files.contains_key(&p);
            // For the closer folder and what is excluded, only track it: if it is removed or included again, its
            // content must not count as new here. So it belongs in the remembered inventory, too
            if inventory || closer_folder(&p) {
                differs |= inventory || self.files.get(&p).is_none_or(|d| !d.known || d.sig != sig);
                self.files.insert(p, WatchedFile { sig, since: Instant::now(), known: true });
                continue;
            }
            match self.files.get_mut(&p) {
                Some(d) if d.sig == sig => {
                    if d.known || sig.0 == 0 {
                        continue;
                    }
                    let own = is_own(&p, &sig); // nobody has to wait for that
                    if (own || d.since.elapsed() >= wait_s) && !being_written(&p) {
                        d.known = true;
                        differs = true;
                        if !own {
                            new.push(p.to_string_lossy().into_owned());
                        }
                    }
                }
                _ => {
                    self.files.insert(p, WatchedFile { sig, since: Instant::now(), known: false });
                }
            }
        }
        differs
    }

    /// Inventory from last time. Only the size counts, because on some USB sticks the time jumps with daylight saving.
    /// What was only renamed or moved in the meantime (same size and time as something that disappeared) isn't new.
    fn take_over(&mut self, b: Known, files: &[(PathBuf, Sig)]) {
        let there = |p: &Path| files.binary_search_by(|x| x.0.as_path().cmp(p)).is_ok();
        let old: HashMap<&Path, u64> = b.files.iter().map(|(p, n, _)| (p.as_path(), *n)).collect();
        let vanished: HashSet<Sig> = b.files.iter().filter(|(p, n, _)| *n > 0 && !there(p)).map(|(_, n, t)| (*n, *t)).collect();
        let file = |sig| WatchedFile { sig, since: Instant::now(), known: true };
        for (p, listed) in files {
            let Some(s) = (if old.get(p.as_path()) == Some(&listed.0) { Some(*listed) } else { sig(p) }) else { continue };
            if match old.get(p.as_path()) { Some(n) => *n == s.0, None => vanished.contains(&s) } {
                self.files.insert(p.clone(), file(s));
            }
        }
        for (p, n, t) in &b.files {
            if !there(p) {
                self.files.insert(p.clone(), file((*n, *t))); // drops out right away, unless its folder can't be read right now
            }
        }
        self.blind = b.blind;
    }
}

/// The running watcher; a new request replaces the old one.
static CURRENT: Mutex<Option<Arc<()>>> = Mutex::new(None);
/// Inventory of the running watcher. None = never watched in this program run, then the file counts.
static STATE: Mutex<Option<State>> = Mutex::new(None);

fn read_state(p: &Path) -> State {
    std::fs::read(p).ok().and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default()
}

fn save_state(p: &Path, s: &State) {
    let tmp = p.with_extension("neu");
    let Ok(t) = serde_json::to_vec(s) else { return };
    if std::fs::write(&tmp, t).is_ok() {
        let _ = std::fs::rename(&tmp, p); // again next time
    }
}

/// Watch these folders from now on (empty = stop). `store`: file for the inventory, None = remember nothing.
/// If only a setting changes, it goes on with the inventory it just had. Folders that were removed are forgotten.
pub fn set(folders: Vec<Folder>, store: Option<PathBuf>, report: impl Fn(Event) + Send + 'static) {
    let token = Arc::new(());
    let mut before = {
        let mut now = CURRENT.lock().unwrap();
        *now = (!folders.is_empty()).then(|| token.clone());
        let mut state = STATE.lock().unwrap();
        let v = state.take().unwrap_or_else(|| {
            let mut v = store.as_deref().map(read_state).unwrap_or_default();
            v.retain(|k, _| folders.iter().any(|o| o.catch_up && folder_key(Path::new(&o.path)) == *k)); // without catching up the folder starts fresh
            v
        });
        *state = Some(v.clone());
        v
    };
    before.retain(|k, _| folders.iter().any(|o| folder_key(Path::new(&o.path)) == *k));
    if folders.is_empty() {
        *STATE.lock().unwrap() = Some(State::new());
        if let Some(p) = store.filter(|p| p.exists()) {
            save_state(&p, &before);
        }
        return;
    }
    std::thread::spawn(move || {
        let mut w = Watcher::new(&folders, before);
        let (mut away, mut close_if_idle) = (None, Duration::from_secs(2));
        // Only the current one may pass on the inventory. Otherwise what a replaced watcher just found would disappear
        let save = |w: &mut Watcher| {
            let now = CURRENT.lock().unwrap();
            if !now.as_ref().is_some_and(|c| Arc::ptr_eq(c, &token)) {
                return false;
            }
            if w.changed {
                let s = w.state();
                if let Some(p) = &store {
                    save_state(p, &s);
                }
                *STATE.lock().unwrap() = Some(s);
            }
            true
        };
        loop {
            if !save(&mut w) {
                return;
            }
            let l = w.away();
            if away.as_ref() != Some(&l) {
                away = Some(l.clone());
                report(Event::Away(l));
            }
            std::thread::sleep(close_if_idle);
            let start = Instant::now();
            let new = w.poll();
            close_if_idle = start.elapsed().clamp(Duration::from_secs(2), Duration::from_secs(30)); // don't query large folders on a NAS without a break
            if !new.is_empty() {
                if !save(&mut w) {
                    return;
                }
                report(Event::New(new));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn folder(d: &Path, subfolders: bool) -> Folder {
        Folder { path: d.to_string_lossy().into_owned(), subfolders, wait_s: 0, catch_up: true, excluded: vec![] }
    }
    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("g2p-wacht-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn names(l: Vec<String>) -> Vec<String> {
        let mut l: Vec<String> = l.iter().map(|p| Path::new(p).file_name().unwrap().to_string_lossy().into_owned()).collect();
        l.sort();
        l
    }

    #[test]
    fn reports_only_finished_new_foreign_files() {
        let d = std::env::temp_dir().join(format!("g2p-watch-{}", std::process::id()));
        std::fs::create_dir_all(d.join("sub")).unwrap();
        std::fs::write(d.join("alt.mp4"), "x").unwrap();
        let mut w = Watcher::new(&[folder(&d, true)], State::new());
        let mut flat = Watcher::new(&[folder(&d, false)], State::new());
        assert!(w.poll().is_empty());

        let p = d.join("sub").join("Aufnahme ü.mkv");
        let mut f = std::fs::File::create(&p).unwrap();
        f.write_all(b"teil").unwrap();
        assert!(w.poll().is_empty());
        assert!(w.poll().is_empty(), "wird noch geschrieben");
        f.write_all(b"rest").unwrap();
        drop(f);
        assert!(w.poll().is_empty(), "Groesse hat sich gerade geaendert");
        assert_eq!(w.poll(), [p.to_string_lossy()]);
        assert!(w.poll().is_empty(), "nur einmal melden");
        flat.poll();
        assert!(flat.poll().is_empty(), "ohne Unterordner");
        std::fs::create_dir_all(d.join("GPU2Pass-Originale")).unwrap();
        std::fs::write(d.join("GPU2Pass-Originale").join("altes.mp4"), "x").unwrap();
        w.poll();
        assert!(w.poll().is_empty(), "gesicherte Originale sind nicht neu");

        let mine = d.join("ergebnis.mkv");
        own(&mine);
        std::fs::write(&mine, "von uns").unwrap();
        own_done(&mine);
        std::fs::write(d.join("x.unfertig.mkv"), "von uns").unwrap();
        w.poll();
        assert!(w.poll().is_empty(), "eigene Ausgabe");
        std::fs::write(&mine, "jetzt jemand anderes").unwrap();
        w.poll();
        assert_eq!(w.poll().len(), 1);
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Nothing ever comes from an excluded subfolder, not even after it is included again: what was in it until then is inventory.
    #[test]
    fn excluded_subfolders_report_nothing() {
        let d = temp("ausser");
        for s in ["Spiel", "Spiel\\Alt", "Spielzeug"] {
            std::fs::create_dir_all(d.join(s)).unwrap();
        }
        let mut o = folder(&d, true);
        o.excluded = vec!["SPIEL/".into(), String::new()];
        let mut w = Watcher::new(&[o.clone()], State::new());
        w.state();
        for s in ["a.mp4", "Spiel\\b.mp4", "Spiel\\Alt\\c.mp4", "Spielzeug\\d.mp4"] {
            std::fs::write(d.join(s), s).unwrap();
        }
        assert!(w.poll().is_empty());
        assert!(w.changed, "auch Ausgeschlossenes kommt in den Bestand");
        assert_eq!(names(w.poll()), ["a.mp4", "d.mp4"], "nur der ganze Name zaehlt, alles darunter auch");
        // Restart with catching up, the folder is still excluded
        let state = w.state();
        std::fs::write(d.join("Spiel\\e.mp4"), "waehrend GPU2Pass zu war").unwrap();
        let mut w = Watcher::new(&[o.clone()], state);
        assert!(w.poll().is_empty() && w.poll().is_empty());
        // included again: none of it is new, what comes after that is
        let state = w.state();
        o.excluded.clear();
        let mut w = Watcher::new(&[o], state);
        assert!(w.poll().is_empty() && w.poll().is_empty(), "sonst wuerde der ganze Ordner auf einmal verarbeitet");
        std::fs::write(d.join("Spiel\\f.mp4"), "neu").unwrap();
        w.poll();
        assert_eq!(names(w.poll()), ["f.mp4"]);
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Network drive gone for a moment, folder can't be read right now: the inventory must not count as new afterwards.
    #[test]
    fn unreadable_folder_does_not_report_its_inventory_as_new() {
        let d = std::env::temp_dir().join(format!("g2p-watch-weg-{}", std::process::id()));
        let sub = d.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        for n in ["a.mp4", "b.mp4"] {
            std::fs::write(sub.join(n), "alt").unwrap();
        }
        let lock = |on: bool| {
            let mut c = ff::cmd("icacls");
            c.arg(&sub).args(if on { ["/deny", "*S-1-1-0:(RD)"] } else { ["/remove:d", "*S-1-1-0"] });
            ff::run(None, c).unwrap();
        };
        let folders = [folder(&d, true)];
        let mut w = Watcher::new(&folders, State::new());
        lock(true);
        assert!(std::fs::read_dir(&sub).is_err(), "Sperre wirkt nicht");
        w.poll();
        lock(false);
        std::fs::write(sub.join("neu.mp4"), "neu").unwrap();
        w.poll();
        let found = w.poll();
        // Unreadable at the very first look: what is there is inventory at the first reading and not new
        lock(true);
        let mut late = Watcher::new(&folders, State::new());
        lock(false);
        late.poll();
        let late_found = late.poll();
        std::fs::remove_dir_all(&d).unwrap();
        assert_eq!(found, [sub.join("neu.mp4").to_string_lossy()]);
        assert!(late_found.is_empty(), "{late_found:?}");
    }

    /// Seen the same twice means finished: the first look is in `new`, the second one here.
    fn next_start(o: &[Folder], state: State) -> (Watcher, Vec<String>) {
        let state: State = serde_json::from_slice(&serde_json::to_vec(&state).unwrap()).unwrap(); // as if through the file
        let mut w = Watcher::new(o, state);
        let new = names(w.poll());
        (w, new)
    }

    #[test]
    fn catches_up_on_new_files_but_never_on_the_inventory() {
        let d = temp("nach");
        let save_state = |n: &str, t: &str| std::fs::write(d.join(n), t).unwrap();
        save_state("alt.mp4", "alter clip");
        save_state("umbenannt.mp4", "noch ein alter");
        save_state("gewachsen.mp4", "kurz");
        std::fs::create_dir_all(d.join("sub")).unwrap();
        let o = [folder(&d, true)];
        let mut w = Watcher::new(&o, State::new());
        assert!(w.poll().is_empty() && w.changed, "Bestand ist nicht neu, will aber gemerkt werden");
        let state = w.state();
        assert!(!w.changed);

        // The program is closed: one is added, one moves, one is overwritten, one only gets another time
        save_state("neu.mp4", "aufgenommen");
        std::fs::rename(d.join("umbenannt.mp4"), d.join("sub").join("besser.mp4")).unwrap();
        save_state("gewachsen.mp4", "viel laenger als vorher");
        std::fs::File::options().write(true).open(d.join("alt.mp4")).unwrap().set_modified(std::time::SystemTime::now() + Duration::from_secs(3600)).unwrap();
        let (mut w, new) = next_start(&o, state);
        assert_eq!(new, ["gewachsen.mp4", "neu.mp4"]);
        let (_, new) = next_start(&o, w.state());
        assert!(new.is_empty(), "nur einmal: {new:?}");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn what_still_waits_is_not_lost_when_quitting() {
        let d = temp("warte");
        let mut o = [folder(&d, false)];
        o[0].wait_s = 3600;
        let mut w = Watcher::new(&o, State::new());
        std::fs::write(d.join("a.mp4"), "x").unwrap();
        assert!(w.poll().is_empty() && w.poll().is_empty() && w.poll().is_empty(), "Wartezeit ist noch nicht um");
        o[0].wait_s = 0;
        let (_, new) = next_start(&o, w.state());
        assert_eq!(new, ["a.mp4"]);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn waiting_time_counts_from_the_last_change() {
        let d = temp("ruhe");
        let mut o = [folder(&d, false)];
        o[0].wait_s = 1;
        let mut w = Watcher::new(&o, State::new());
        std::fs::write(d.join("a.mp4"), "x").unwrap();
        w.poll();
        std::thread::sleep(Duration::from_millis(700));
        std::fs::write(d.join("a.mp4"), "xy").unwrap();
        w.poll();
        std::thread::sleep(Duration::from_millis(700));
        assert!(w.poll().is_empty(), "nach der Aenderung faengt es neu an");
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(names(w.poll()), ["a.mp4"]);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn new_subfolders_and_removed_folders_are_inventory() {
        let d = temp("unter");
        let sub = d.join("Spiele");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("alt.mp4"), "x").unwrap();
        let mut flat = Watcher::new(&[folder(&d, false)], State::new());
        let (_, new) = next_start(&[folder(&d, true)], flat.state());
        assert!(new.is_empty(), "Unterordner dazugenommen: {new:?}");

        // Both watched: reported once, also with another spelling
        let inner = Folder { path: sub.to_string_lossy().to_uppercase(), ..folder(&sub, true) };
        let mut both = Watcher::new(&[folder(&d, true), inner], State::new());
        std::fs::write(sub.join("neu.mp4"), "xy").unwrap();
        std::fs::write(d.join("oben.mp4"), "xyz").unwrap();
        both.poll();
        assert_eq!(names(both.poll()), ["neu.mp4", "oben.mp4"]);
        let mut state = both.state();
        state.remove(&folder_key(&sub));
        let (_, new) = next_start(&[folder(&d, true)], state);
        assert!(new.is_empty(), "der innere wurde abgemeldet: {new:?}");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn unreachable_folder_keeps_its_inventory() {
        let d = temp("weg");
        std::fs::write(d.join("alt.mp4"), "alt").unwrap();
        let o = [folder(&d, true)];
        let state = Watcher::new(&o, State::new()).state();
        let elsewhere = d.with_extension("fort");
        std::fs::rename(&d, &elsewhere).unwrap();
        let mut w = Watcher::new(&o, state.clone());
        assert_eq!(w.away(), [o[0].path.clone()]);
        assert_eq!(w.state(), state, "auch nach einem Lauf ohne das Laufwerk");
        std::fs::write(elsewhere.join("neu.mp4"), "neu!").unwrap();
        std::fs::rename(&elsewhere, &d).unwrap();
        w.poll();
        assert_eq!(names(w.poll()), ["neu.mp4"]);
        assert!(w.away().is_empty());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn state_survives_a_broken_file() {
        let d = temp("datei");
        let p = d.join("watched.json");
        assert!(read_state(&p).is_empty());
        std::fs::write(&p, "{kaputt").unwrap();
        assert!(read_state(&p).is_empty());
        let s = State::from([("d:\\clips".to_string(), Known { subfolders: true, files: vec![("D:\\Clips\\ü.mp4".into(), 5, 7)], blind: vec![] })]);
        save_state(&p, &s);
        assert_eq!(read_state(&p), s);
        std::fs::remove_dir_all(d).unwrap();
    }
}
