// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Walk through folders, several at once. On a NAS every folder waits a few milliseconds for the network: 18,000 folders one after the other took 25
//! s, at the same time only a fraction of that. Size, time and kind are already in the folder listing and cost nothing extra, so no file is asked for
//! on its own.

use std::cmp::Ordering;
use std::fs::Metadata;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::Duration;

/// What happens with links (symbolic ones and junctions).
#[derive(Clone, Copy, PartialEq)]
pub enum Links {
    Never,
    /// Linked files count, linked folders don't
    Files,
    All,
}

pub struct Walk<'a> {
    /// 0 = only the folder itself
    pub depth: usize,
    /// At most this many folders at once
    pub threads: usize,
    pub links: Links,
    pub halt: &'a (dyn Fn() -> bool + Sync),
    /// Look into this subfolder, too?
    pub folder: &'a (dyn Fn(&Path) -> bool + Sync),
    pub file: &'a (dyn Fn(&Path) -> bool + Sync),
}

#[derive(Default)]
pub struct Listing {
    /// in no particular order
    pub files: Vec<(PathBuf, Metadata)>,
    /// Folders that could not be read (completely): nothing in there counts as gone
    pub unreadable: Vec<PathBuf>,
}

#[derive(Default)]
struct Pending {
    open: Vec<(PathBuf, usize)>,
    working: usize,
}

impl Walk<'_> {
    pub fn run(&self, root: &Path) -> Listing {
        let mut b = Listing::default();
        let open = self.read_folder(root, 0, &mut b);
        let threads = self.threads.min(open.len() * 4).max(1);
        let (pending, new) = (Mutex::new(Pending { open, working: 0 }), Condvar::new());
        let worker = || {
            let mut b = Listing::default();
            while let Some((dir, depth)) = self.take(&pending, &new) {
                let more = self.read_folder(&dir, depth, &mut b);
                let mut t = pending.lock().unwrap();
                t.open.extend(more);
                t.working -= 1;
                new.notify_all();
            }
            b
        };
        if threads == 1 {
            return b.merged_with(worker());
        }
        std::thread::scope(|s| (0..threads).map(|_| s.spawn(worker)).collect::<Vec<_>>().into_iter().map(|h| h.join().unwrap()).fold(b, Listing::merged_with))
    }

    /// The next folder. None = all done or cancelled.
    fn take(&self, pending: &Mutex<Pending>, new: &Condvar) -> Option<(PathBuf, usize)> {
        let mut t = pending.lock().unwrap();
        loop {
            if (self.halt)() {
                return None;
            }
            if let Some(x) = t.open.pop() {
                t.working += 1;
                return Some(x);
            }
            if t.working == 0 {
                return None;
            }
            t = new.wait_timeout(t, Duration::from_millis(100)).unwrap().0;
        }
    }

    fn read_folder(&self, dir: &Path, depth: usize, b: &mut Listing) -> Vec<(PathBuf, usize)> {
        let mut subfolders = Vec::new();
        let Ok(rd) = std::fs::read_dir(dir) else {
            b.unreadable.push(dir.to_path_buf());
            return subfolders;
        };
        for d in rd {
            let Ok(d) = d else {
                b.unreadable.push(dir.to_path_buf());
                break;
            };
            let (Ok(kind), p) = (d.file_type(), d.path()) else { continue };
            // Only links need a look at what is behind them
            let target = if kind.is_symlink() && self.links != Links::Never { p.metadata().ok() } else { None };
            if kind.is_dir() || self.links == Links::All && target.as_ref().is_some_and(Metadata::is_dir) {
                if depth < self.depth && (self.folder)(&p) {
                    subfolders.push((p, depth + 1));
                }
            } else if (kind.is_file() || target.as_ref().is_some_and(Metadata::is_file)) && (self.file)(&p) {
                b.files.extend(target.or_else(|| d.metadata().ok()).map(|m| (p, m)));
            }
        }
        subfolders
    }
}

impl Listing {
    fn merged_with(mut self, b: Listing) -> Listing {
        self.files.extend(b.files);
        self.unreadable.extend(b.unreadable);
        self
    }
}

/// Order as if clicked through by hand in Explorer: first the files of a folder, then its subfolders.
pub fn tree_order(a: &Path, b: &Path) -> Ordering {
    let (mut x, mut y) = (a.components(), b.components());
    loop {
        match (x.next(), y.next()) {
            (Some(p), Some(q)) if p == q => {}
            (Some(p), Some(q)) => return y.next().is_none().cmp(&x.next().is_none()).then_with(|| p.cmp(&q)),
            (p, q) => return p.is_some().cmp(&q.is_some()),
        }
    }
}

/// Apply `f` to everything, at most `threads` at once; the order stays.
pub fn in_parallel<A: Sync, B: Send>(l: &[A], threads: usize, f: impl Fn(&A) -> B + Sync) -> Vec<B> {
    let threads = threads.min(l.len());
    if threads < 2 {
        return l.iter().map(f).collect();
    }
    let n = std::sync::atomic::AtomicUsize::new(0);
    let mut out: Vec<(usize, B)> = std::thread::scope(|s| {
        let worker = || std::iter::from_fn(|| {
            let i = n.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            l.get(i).map(|a| (i, f(a)))
        }).collect::<Vec<_>>();
        (0..threads).map(|_| s.spawn(worker)).collect::<Vec<_>>().into_iter().flat_map(|h| h.join().unwrap()).collect()
    });
    out.sort_by_key(|x| x.0);
    out.into_iter().map(|x| x.1).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_everything_exactly_once() {
        let d = std::env::temp_dir().join(format!("g2p-gang-{}", std::process::id()));
        let mut expected = Vec::new();
        for i in 0..40 {
            for j in 0..5 {
                let o = d.join(format!("o{i:02}")).join(format!("u{j}"));
                std::fs::create_dir_all(&o).unwrap();
                for p in [o.join("a.mp4"), o.parent().unwrap().join(format!("b{j}.mp4"))] {
                    std::fs::write(&p, "xy").unwrap();
                    expected.push(p);
                }
                std::fs::write(o.join("c.txt"), "").unwrap();
            }
        }
        let mp4 = |p: &Path| p.extension().is_some_and(|e| e == "mp4");
        let walk = |depth, threads, halt: &(dyn Fn() -> bool + Sync)| Walk { depth, threads, links: Links::Never, halt, folder: &|p| !p.ends_with("o07"), file: &mp4 }.run(&d);
        expected.retain(|p| !p.to_string_lossy().contains("o07"));
        expected.sort();
        for threads in [1, 3, 16] {
            let b = walk(9, threads, &|| false);
            let mut actual: Vec<_> = b.files.iter().map(|x| x.0.clone()).collect();
            actual.sort();
            assert!(actual == expected && b.unreadable.is_empty() && b.files.iter().all(|x| x.1.len() == 2), "{threads}");
        }
        assert_eq!((walk(0, 16, &|| false).files.len(), walk(1, 16, &|| false).files.len()), (0, 39 * 5));
        assert_eq!(walk(9, 16, &|| true).files.len(), 0, "abgebrochen: hört auf und hängt nicht");
        assert_eq!(Walk { depth: 9, threads: 4, links: Links::Never, halt: &|| false, folder: &|_| true, file: &mp4 }.run(&d.join("fehlt")).unreadable, [d.join("fehlt")]);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn order() {
        let mut l: Vec<PathBuf> = [r"C:\v\b\1.mp4", r"C:\v\z.mp4", r"C:\v\a\2.mp4", r"C:\v\a.mp4", r"C:\v\a\x\0.mp4"].iter().map(PathBuf::from).collect();
        l.sort_by(|a, b| tree_order(a, b));
        let l: Vec<_> = l.iter().map(|p| p.to_string_lossy().into_owned()).collect();
        assert_eq!(l, [r"C:\v\a.mp4", r"C:\v\z.mp4", r"C:\v\a\2.mp4", r"C:\v\a\x\0.mp4", r"C:\v\b\1.mp4"]);
        assert_eq!(in_parallel(&(0..100).collect::<Vec<i32>>(), 7, |x| x * 2), (0..100).map(|x| x * 2).collect::<Vec<_>>());
    }
}
