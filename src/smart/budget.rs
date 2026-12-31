// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Fixed file size: from what is already measured of every piece follows which quality fits into the limit everywhere at the same time. This is only
//! the arithmetic, without a graphics card. Used by Turbo with a budget (turbo.rs → `turbo_budget`) and by classic Smart (smart.rs → `best_below`).
//!
//! Two controllers would work against each other, so the work is divided: within a piece Turbo holds its quality as always, the budget only changes
//! the target, and only between two rounds. That way every run gives the same result, no matter which piece was finished first.

use crate::jobs::QUALITY_CURVE;

pub(super) const TOO_SMALL: &str = "Die Zielgröße ist für dieses Video zu klein. Bitte mehr MB, eine kleinere Auflösung oder weniger Ton wählen.";

/// A finished version of a piece.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Version {
    pub cq: f64,
    pub bytes: f64,
    pub quality: f64,
}

/// A piece of the film. `weight` = roughly expected share of the file while nothing is measured yet.
#[derive(Clone, Debug, Default)]
pub(super) struct Piece {
    pub weight: f64,
    pub versions: Vec<Version>,
}

impl Piece {
    pub fn add(&mut self, f: Version) {
        self.versions.retain(|x| x.cq != f.cq);
        self.versions.push(f);
    }

    /// The version whose quality is closest to `target`.
    pub fn nearest(&self, target: f64) -> Option<Version> {
        self.versions.iter().copied().min_by(|a, b| (a.quality - target).abs().total_cmp(&(b.quality - target).abs()))
    }

    /// The file grows with this power of the distance to the mark (`QUALITY_CURVE`): measured from two versions, otherwise the usual value.
    fn growth(&self) -> f64 {
        let highest = self.versions.iter().max_by(|a, b| a.quality.total_cmp(&b.quality));
        let lowest = self.versions.iter().min_by(|a, b| a.quality.total_cmp(&b.quality));
        match (highest, lowest) {
            (Some(h), Some(t)) if h.quality - t.quality > 1.5 && h.bytes > t.bytes => ((h.bytes / t.bytes).ln() / ((QUALITY_CURVE.1 - t.quality) / (QUALITY_CURVE.1 - h.quality)).ln()).clamp(0.8, 3.2),
            _ => 1.0 / QUALITY_CURVE.0,
        }
    }

    /// Estimated bytes at this quality. None = nothing measured yet.
    pub fn bytes_at(&self, target: f64) -> Option<f64> {
        self.nearest(target).map(|f| f.bytes * ((QUALITY_CURVE.1 - f.quality) / (QUALITY_CURVE.1 - target.min(100.0))).powf(self.growth()))
    }
}

/// Estimated bytes of the whole film if `target` applies everywhere. Pieces not measured yet count by weight like the average of the measured ones.
fn total(film: &[Piece], target: f64) -> f64 {
    let (mut bytes, mut weight, mut unmeasured) = (0.0, 0.0, 0.0);
    for s in film {
        match s.bytes_at(target) {
            Some(b) => (bytes, weight) = (bytes + b, weight + s.weight),
            None => unmeasured += s.weight,
        }
    }
    bytes + if weight > 0.0 { bytes / weight * unmeasured } else { 0.0 }
}

/// The highest quality up to `ceiling` that fits into `room` everywhere at once.
pub(super) fn target(film: &[Piece], room: f64, ceiling: f64) -> f64 {
    let (mut lo, mut hi) = (10.0, ceiling);
    if total(film, hi) <= room {
        return hi;
    }
    for _ in 0..40 {
        let m = (lo + hi) / 2.0;
        if total(film, m) <= room {
            lo = m;
        } else {
            hi = m;
        }
    }
    lo
}

/// Which pieces are encoded again: those not measured yet, and those whose nearest version is more than `slack` away from the target.
/// Not again: where the encoder was already at its limit (`levels` = smallest and largest) and where there is hardly anything to gain.
pub(super) fn unfinished(film: &[Piece], target: f64, slack: f64, levels: (f64, f64), room: f64) -> Vec<usize> {
    let necessary = |s: &Piece| {
        let Some(f) = s.nearest(target) else { return true };
        let too_good = f.quality > target;
        let at_limit = if too_good { f.cq >= levels.1 - 0.3 } else { f.cq <= levels.0 + 0.3 };
        let gain = (f.bytes - s.bytes_at(target).unwrap_or(f.bytes)).abs();
        (f.quality - target).abs() > slack && !at_limit && !(too_good && gain < 0.004 * room)
    };
    (0..film.len()).filter(|&i| necessary(&film[i])).collect()
}

/// Target and pieces of the next round (`round` = this many have already run). No pieces = it won't get any better.
pub(super) fn next_round(film: &[Piece], room: f64, ceiling: f64, round: usize, levels: (f64, f64)) -> (f64, Vec<usize>) {
    let z = target(film, room * 0.985, ceiling);
    let only = unfinished(film, z, if round < 2 { 1.0 } else { 1.5 }, levels, room);
    let smallest = |s: &Piece| s.versions.iter().map(|f| f.bytes).fold(f64::MAX, f64::min);
    let together: f64 = film.iter().map(smallest).sum();
    if !only.is_empty() || together <= room {
        return (z, only);
    }
    // Everything is close to the target and still slightly too large together: lower the heavier half by as much as is needed
    let mut heavy: Vec<usize> = (0..film.len()).collect();
    heavy.sort_by(|&a, &b| smallest(&film[b]).total_cmp(&smallest(&film[a])));
    heavy.truncate(film.len().div_ceil(2));
    let share = heavy.iter().map(|&i| smallest(&film[i])).sum::<f64>() / together;
    let remaining = (1.0 - (1.0 - room * 0.98 / together) / share).max(0.3);
    heavy.sort_unstable();
    (QUALITY_CURVE.1 - (QUALITY_CURVE.1 - z) * remaining.powf(-QUALITY_CURVE.0), heavy)
}

/// `count` numbers, spread evenly over 0..n.
pub(super) fn spread(n: usize, count: usize) -> Vec<usize> {
    let k = count.min(n);
    (0..k).map(|i| (2 * i + 1) * n / (2 * k)).collect()
}

/// From finished versions the selection that fits into `room` and whose weakest piece is as good as possible (number of the version per piece).
/// It starts with the smallest version everywhere, then the piece that is weakest at the moment always gets the next better one, as long as it fits.
/// None = even the smallest ones are too large together.
pub(super) fn selection(all: &[Vec<Version>], room: f64) -> Option<Vec<usize>> {
    let smallest = |v: &Vec<Version>| (0..v.len()).min_by(|&a, &b| v[a].bytes.total_cmp(&v[b].bytes).then(v[b].quality.total_cmp(&v[a].quality)));
    let mut choice: Vec<usize> = all.iter().map(smallest).collect::<Option<_>>()?;
    let mut sum: f64 = choice.iter().zip(all).map(|(&k, v)| v[k].bytes).sum();
    if sum > room {
        return None;
    }
    let mut done = vec![false; all.len()];
    while let Some(i) = (0..all.len()).filter(|&i| !done[i]).min_by(|&a, &b| all[a][choice[a]].quality.total_cmp(&all[b][choice[b]].quality)) {
        let (v, now) = (&all[i], all[i][choice[i]]);
        let better = (0..v.len()).filter(|&k| v[k].quality > now.quality && sum - now.bytes + v[k].bytes <= room).min_by(|&a, &b| v[a].bytes.total_cmp(&v[b].bytes));
        match better {
            Some(k) => {
                sum += v[k].bytes - now.bytes;
                choice[i] = k;
            }
            None => done[i] = true,
        }
    }
    Some(choice)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(cq: f64, bytes: f64, quality: f64) -> Version {
        Version { cq, bytes, quality }
    }
    fn s(weight: f64, versions: &[Version]) -> Piece {
        Piece { weight, versions: versions.to_vec() }
    }
    /// This is how an invented piece behaves: size at quality 80 and power of its growth.
    fn real(at80: f64, power: f64, target: f64) -> Version {
        f(30.0 + (90.0 - target) / 1.7, at80 * ((QUALITY_CURVE.1 - 80.0) / (QUALITY_CURVE.1 - target)).powf(power), target)
    }

    #[test]
    fn selection_is_never_too_big_and_lifts_the_weakest() {
        let all = vec![vec![f(40.0, 10.0, 70.0), f(35.0, 20.0, 80.0), f(30.0, 40.0, 90.0)], vec![f(40.0, 5.0, 85.0), f(35.0, 9.0, 92.0)]];
        let bytes = |w: &[usize]| w.iter().zip(&all).map(|(&k, v)| v[k].bytes).sum::<f64>();
        assert_eq!(selection(&all, 14.0), None, "selbst das Kleinste passt nicht");
        assert_eq!(selection(&all, 15.0).unwrap(), [0, 0]);
        assert_eq!(selection(&all, 25.0).unwrap(), [1, 0], "erst das schwache Stück");
        assert_eq!(selection(&all, 45.0).unwrap(), [2, 0]);
        assert_eq!(selection(&all, 1e9).unwrap(), [2, 1]);
        for room in 15..60 {
            assert!(bytes(&selection(&all, room as f64).unwrap()) <= room as f64);
        }
        assert_eq!(selection(&[vec![f(40.0, 5.0, 80.0), f(39.0, 5.0, 81.0)]], 5.0).unwrap(), [1], "gleich groß: das bessere");
        assert_eq!(selection(&[vec![]], 5.0), None);
    }

    #[test]
    fn goal_fits_the_room() {
        // three pieces, one of them four times as heavy
        let film = [s(1.0, &[real(1e6, 1.0 / QUALITY_CURVE.0, 88.0)]), s(1.0, &[real(4e6, 1.0 / QUALITY_CURVE.0, 88.0)]), s(1.0, &[real(1e6, 1.0 / QUALITY_CURVE.0, 88.0)])];
        let z = target(&film, 6e6, 95.0);
        assert!((z - 80.0).abs() < 0.01, "{z}");
        assert_eq!(target(&film, 1e9, 93.0), 93.0, "mehr als der Deckel braucht das Bild nicht");
        // a piece not measured yet counts like the average of the others
        let half = [film[0].clone(), film[1].clone(), s(1.0, &[])];
        assert!((target(&half, 7.5e6, 95.0) - 80.0).abs() < 0.01);
    }

    #[test]
    fn learns_from_two_versions() {
        let st = s(1.0, &[real(1e6, 2.4, 80.0), real(1e6, 2.4, 90.0)]);
        assert!((st.growth() - 2.4).abs() < 1e-9);
        assert_eq!(s(1.0, &[real(1e6, 2.4, 80.0)]).growth(), 1.0 / QUALITY_CURVE.0);
        let mut st = st;
        st.add(Version { bytes: 7.0, ..st.versions[0] });
        assert_eq!((st.versions.len(), st.versions[1].bytes), (2, 7.0), "dieselbe Stufe ersetzt die alte");
    }

    #[test]
    fn only_what_pays_off_is_encoded_again() {
        let film = [
            s(1.0, &[]),
            s(1.0, &[f(35.0, 1e6, 80.4)]),
            s(1.0, &[f(35.0, 1e6, 86.0)]),
            s(1.0, &[f(51.0, 1e6, 96.0)]),  // black picture: it doesn't get any smaller
            s(1.0, &[f(40.0, 1e4, 95.0)]),  // too good, but costs almost nothing
            s(1.0, &[f(12.0, 1e6, 60.0)]),  // it doesn't get any better
            s(1.0, &[f(40.0, 1e4, 60.0)]),  // small but too weak: that is always worth it
        ];
        assert_eq!(unfinished(&film, 80.0, 1.0, (12.0, 51.0), 1e7), [0, 2, 6]);
    }

    #[test]
    fn impossible_stays_impossible() {
        // The picture would have to drop below VMAF 10 for that. Then there is no selection, and the job ends with a message instead of a file that
        // is too large.
        let film = [s(1.0, &[real(20e6, 1.6, 80.0), real(20e6, 1.6, 12.0)])];
        assert_eq!(target(&film, 1e6, 95.0), 10.0);
        assert_eq!(selection(&[film[0].versions.clone()], 1e6), None);
    }

    #[test]
    fn spread_over_the_whole_film() {
        assert_eq!(spread(10, 5), [1, 3, 5, 7, 9]);
        assert_eq!(spread(3, 18), [0, 1, 2]);
        let v = spread(480, 18);
        assert!(v.len() == 18 && v.windows(2).all(|w| w[1] > w[0]) && v[17] < 480);
    }

    /// The whole procedure against an invented encoder that delivers something else than ordered.
    #[test]
    fn rounds_end_below_the_limit() {
        for (seed, room) in [(1u64, 9.4e6), (7, 7e6), (42, 30e6)] {
            let mut z = seed;
            let mut random = || { z = z.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (z >> 33) as f64 / (1u64 << 31) as f64 };
            let real_cuts: Vec<(f64, f64)> = (0..30).map(|_| (2e5 * (1.0 + 6.0 * random()), 1.1 + 1.0 * random())).collect();
            let mut film = vec![s(1.0, &[]); 30];
            let (mut only, mut expected) = (spread(30, 18), 88.0);
            let mut rounds = 0;
            for _ in 0..5 {
                rounds += 1;
                for &i in &only {
                    let hits = expected + 2.0 * (random() - 0.5);
                    film[i].add(real(real_cuts[i].0, real_cuts[i].1, hits));
                }
                (expected, only) = next_round(&film, room, 95.0, rounds, (12.0, 60.0));
                if only.is_empty() {
                    break;
                }
            }
            let all: Vec<Vec<Version>> = film.iter().map(|x| x.versions.clone()).collect();
            let w = selection(&all, room).expect("passt");
            let bytes: f64 = w.iter().zip(&all).map(|(&k, v)| v[k].bytes).sum();
            assert!(bytes <= room && bytes > 0.9 * room, "{seed}: {bytes} von {room} nach {rounds} Runden");
        }
    }
}
