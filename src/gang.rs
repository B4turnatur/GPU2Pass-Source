// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Ordner durchgehen, mehrere gleichzeitig. Auf einer NAS wartet jeder Ordner ein paar Millisekunden auf die Leitung: 18.000 Ordner
//! nacheinander dauerten 25 s, gleichzeitig nur einen Bruchteil. Größe, Zeit und Art stehen schon in der Liste des Ordners und kosten nichts
//! extra, deshalb wird keine Datei einzeln gefragt.

use std::cmp::Ordering;
use std::fs::Metadata;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::Duration;

/// Was mit Verknüpfungen geschieht (symbolische und „Junctions“).
#[derive(Clone, Copy, PartialEq)]
pub enum Links {
    Nie,
    /// Verknüpfte Dateien zählen, verknüpfte Ordner nicht
    Dateien,
    Alle,
}

pub struct Gang<'a> {
    /// 0 = nur der Ordner selbst
    pub tief: usize,
    /// So viele Ordner höchstens zugleich
    pub faeden: usize,
    pub links: Links,
    pub halt: &'a (dyn Fn() -> bool + Sync),
    /// Diesen Unterordner auch ansehen?
    pub ordner: &'a (dyn Fn(&Path) -> bool + Sync),
    pub datei: &'a (dyn Fn(&Path) -> bool + Sync),
}

#[derive(Default)]
pub struct Beute {
    /// ohne feste Reihenfolge
    pub dateien: Vec<(PathBuf, Metadata)>,
    /// Ordner, die sich nicht (ganz) lesen ließen: dort gilt nichts als verschwunden
    pub zu: Vec<PathBuf>,
}

#[derive(Default)]
struct Topf {
    offen: Vec<(PathBuf, usize)>,
    arbeiten: usize,
}

impl Gang<'_> {
    pub fn los(&self, wurzel: &Path) -> Beute {
        let mut b = Beute::default();
        let offen = self.einer(wurzel, 0, &mut b);
        let faeden = self.faeden.min(offen.len() * 4).max(1);
        let (topf, neu) = (Mutex::new(Topf { offen, arbeiten: 0 }), Condvar::new());
        let arbeite = || {
            let mut b = Beute::default();
            while let Some((dir, tiefe)) = self.nimm(&topf, &neu) {
                let mehr = self.einer(&dir, tiefe, &mut b);
                let mut t = topf.lock().unwrap();
                t.offen.extend(mehr);
                t.arbeiten -= 1;
                neu.notify_all();
            }
            b
        };
        if faeden == 1 {
            return b.dazu(arbeite());
        }
        std::thread::scope(|s| (0..faeden).map(|_| s.spawn(arbeite)).collect::<Vec<_>>().into_iter().map(|h| h.join().unwrap()).fold(b, Beute::dazu))
    }

    /// Der nächste Ordner. None = alles durch oder abgebrochen.
    fn nimm(&self, topf: &Mutex<Topf>, neu: &Condvar) -> Option<(PathBuf, usize)> {
        let mut t = topf.lock().unwrap();
        loop {
            if (self.halt)() {
                return None;
            }
            if let Some(x) = t.offen.pop() {
                t.arbeiten += 1;
                return Some(x);
            }
            if t.arbeiten == 0 {
                return None;
            }
            t = neu.wait_timeout(t, Duration::from_millis(100)).unwrap().0;
        }
    }

    fn einer(&self, dir: &Path, tiefe: usize, b: &mut Beute) -> Vec<(PathBuf, usize)> {
        let mut unter = Vec::new();
        let Ok(rd) = std::fs::read_dir(dir) else {
            b.zu.push(dir.to_path_buf());
            return unter;
        };
        for d in rd {
            let Ok(d) = d else {
                b.zu.push(dir.to_path_buf());
                break;
            };
            let (Ok(art), p) = (d.file_type(), d.path()) else { continue };
            // Nur bei Verknüpfungen muss nachgesehen werden, was dahintersteckt
            let ziel = if art.is_symlink() && self.links != Links::Nie { p.metadata().ok() } else { None };
            if art.is_dir() || self.links == Links::Alle && ziel.as_ref().is_some_and(Metadata::is_dir) {
                if tiefe < self.tief && (self.ordner)(&p) {
                    unter.push((p, tiefe + 1));
                }
            } else if (art.is_file() || ziel.as_ref().is_some_and(Metadata::is_file)) && (self.datei)(&p) {
                b.dateien.extend(ziel.or_else(|| d.metadata().ok()).map(|m| (p, m)));
            }
        }
        unter
    }
}

impl Beute {
    fn dazu(mut self, b: Beute) -> Beute {
        self.dateien.extend(b.dateien);
        self.zu.extend(b.zu);
        self
    }
}

/// Reihenfolge wie im Explorer von Hand durchgeklickt: erst die Dateien eines Ordners, dann seine Unterordner.
pub fn baumfolge(a: &Path, b: &Path) -> Ordering {
    let (mut x, mut y) = (a.components(), b.components());
    loop {
        match (x.next(), y.next()) {
            (Some(p), Some(q)) if p == q => {}
            (Some(p), Some(q)) => return y.next().is_none().cmp(&x.next().is_none()).then_with(|| p.cmp(&q)),
            (p, q) => return p.is_some().cmp(&q.is_some()),
        }
    }
}

/// `f` auf alles anwenden, höchstens `faeden` zugleich; die Reihenfolge bleibt.
pub fn zugleich<A: Sync, B: Send>(l: &[A], faeden: usize, f: impl Fn(&A) -> B + Sync) -> Vec<B> {
    let faeden = faeden.min(l.len());
    if faeden < 2 {
        return l.iter().map(f).collect();
    }
    let n = std::sync::atomic::AtomicUsize::new(0);
    let mut raus: Vec<(usize, B)> = std::thread::scope(|s| {
        let arbeite = || std::iter::from_fn(|| {
            let i = n.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            l.get(i).map(|a| (i, f(a)))
        }).collect::<Vec<_>>();
        (0..faeden).map(|_| s.spawn(arbeite)).collect::<Vec<_>>().into_iter().flat_map(|h| h.join().unwrap()).collect()
    });
    raus.sort_by_key(|x| x.0);
    raus.into_iter().map(|x| x.1).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn findet_alles_genau_einmal() {
        let d = std::env::temp_dir().join(format!("g2p-gang-{}", std::process::id()));
        let mut soll = Vec::new();
        for i in 0..40 {
            for j in 0..5 {
                let o = d.join(format!("o{i:02}")).join(format!("u{j}"));
                std::fs::create_dir_all(&o).unwrap();
                for p in [o.join("a.mp4"), o.parent().unwrap().join(format!("b{j}.mp4"))] {
                    std::fs::write(&p, "xy").unwrap();
                    soll.push(p);
                }
                std::fs::write(o.join("c.txt"), "").unwrap();
            }
        }
        let mp4 = |p: &Path| p.extension().is_some_and(|e| e == "mp4");
        let gang = |tief, faeden, halt: &(dyn Fn() -> bool + Sync)| Gang { tief, faeden, links: Links::Nie, halt, ordner: &|p| !p.ends_with("o07"), datei: &mp4 }.los(&d);
        soll.retain(|p| !p.to_string_lossy().contains("o07"));
        soll.sort();
        for faeden in [1, 3, 16] {
            let b = gang(9, faeden, &|| false);
            let mut ist: Vec<_> = b.dateien.iter().map(|x| x.0.clone()).collect();
            ist.sort();
            assert!(ist == soll && b.zu.is_empty() && b.dateien.iter().all(|x| x.1.len() == 2), "{faeden}");
        }
        assert_eq!((gang(0, 16, &|| false).dateien.len(), gang(1, 16, &|| false).dateien.len()), (0, 39 * 5));
        assert_eq!(gang(9, 16, &|| true).dateien.len(), 0, "abgebrochen: hört auf und hängt nicht");
        assert_eq!(Gang { tief: 9, faeden: 4, links: Links::Nie, halt: &|| false, ordner: &|_| true, datei: &mp4 }.los(&d.join("fehlt")).zu, [d.join("fehlt")]);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn reihenfolge() {
        let mut l: Vec<PathBuf> = [r"C:\v\b\1.mp4", r"C:\v\z.mp4", r"C:\v\a\2.mp4", r"C:\v\a.mp4", r"C:\v\a\x\0.mp4"].iter().map(PathBuf::from).collect();
        l.sort_by(|a, b| baumfolge(a, b));
        let l: Vec<_> = l.iter().map(|p| p.to_string_lossy().into_owned()).collect();
        assert_eq!(l, [r"C:\v\a.mp4", r"C:\v\z.mp4", r"C:\v\a\2.mp4", r"C:\v\a\x\0.mp4", r"C:\v\b\1.mp4"]);
        assert_eq!(zugleich(&(0..100).collect::<Vec<i32>>(), 7, |x| x * 2), (0..100).map(|x| x * 2).collect::<Vec<_>>());
    }
}
