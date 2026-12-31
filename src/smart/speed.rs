// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Speed display of Turbo: what the card manages right now, not the average since the start of the file. For long videos that one kept rising
//! for minutes, because the slow start counted less and less. And it only showed late when something really slowed down.
//! While one file runs out, the next one is already working (head_start.rs). So it counts across all files, otherwise every end would look like
//! a drop.
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The display looks back this far.
const WINDOW: Duration = Duration::from_secs(10);
/// If nothing came for this long, there was a pause or a new list begins: that time doesn't count.
const GAP: Duration = Duration::from_secs(5);
/// Before that the number says nothing yet.
const AT_LEAST: Duration = Duration::from_secs(1);

static CARD: Mutex<Meter> = Mutex::new(Meter::new());

struct Meter {
    begun: Option<Instant>,
    last_report: Option<Instant>,
    /// when, frames, seconds of video. If a piece starts over, it counts negative
    values: VecDeque<(Instant, f64, f64)>,
}

impl Meter {
    const fn new() -> Meter {
        Meter { begun: None, last_report: None, values: VecDeque::new() }
    }

    fn add(&mut self, t: Instant, frames: f64, seconds: f64) {
        if self.last_report.is_none_or(|z| t.saturating_duration_since(z) > GAP) {
            // The first frames were made before this: they only open the window
            self.values.clear();
            self.begun = Some(t);
        } else {
            self.values.push_back((t, frames, seconds));
        }
        self.last_report = Some(t);
        while self.values.front().is_some_and(|w| t.saturating_duration_since(w.0) > WINDOW) {
            self.values.pop_front();
        }
    }

    /// Frames per second and multiple of real time.
    fn current(&self, t: Instant) -> Option<(f64, f64)> {
        let span = t.saturating_duration_since(self.begun?).min(WINDOW);
        if span < AT_LEAST {
            return None;
        }
        let (b, s) = self.values.iter().filter(|w| t.saturating_duration_since(w.0) <= WINDOW).fold((0.0, 0.0), |a, w| (a.0 + w.1, a.1 + w.2));
        Some((f64::max(b, 0.0) / span.as_secs_f64(), f64::max(s, 0.0) / span.as_secs_f64()))
    }
}

/// This many frames (and seconds of video) were added for a file. Returns the speed of the whole card.
pub(super) fn report(frames: f64, seconds: f64) -> Option<(f64, f64)> {
    let t = Instant::now();
    let mut k = CARD.lock().unwrap();
    k.add(t, frames, seconds);
    k.current(t)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Lets time pass: every 0.1 s what `speed(second)` says arrives. Returns the display at every full second.
    fn simulate(z: &mut Meter, t0: Instant, from: f64, until: f64, speed: impl Fn(f64) -> f64) -> Vec<f64> {
        let (mut v, n) = (Vec::new(), ((until - from) * 10.0).round() as usize);
        for i in 0..n {
            let s = from + i as f64 / 10.0;
            let t = t0 + Duration::from_secs_f64(s);
            z.add(t, speed(s) / 10.0, speed(s) / 10.0 / 120.0);
            if i % 10 == 9 {
                v.push(z.current(t).map_or(0.0, |x| x.0));
            }
        }
        v
    }

    #[test]
    fn shows_the_speed_of_right_now() {
        let (mut z, t0) = (Meter::new(), Instant::now());
        // Long video: first 12 s next to the previous file, then alone. The average would still be at 750 after a minute
        let v = simulate(&mut z, t0, 0.0, 60.0, |s| if s < 12.0 { 200.0 } else { 890.0 });
        assert!((v[9] - 200.0).abs() < 10.0 && v[23..].iter().all(|x| (x - 890.0).abs() < 15.0), "{v:?}");
        // If the card slows down, it shows after ten seconds
        let v = simulate(&mut z, t0, 60.0, 75.0, |_| 109.0);
        assert!((v[11] - 109.0).abs() < 10.0, "{v:?}");
        let x = z.current(t0 + Duration::from_secs_f64(74.9)).unwrap();
        assert!((x.1 - x.0 / 120.0).abs() < 1e-6, "Echtzeit passt zu den Bildern");
    }

    #[test]
    fn pause_and_a_new_start() {
        let (mut z, t0) = (Meter::new(), Instant::now());
        assert!(z.current(t0).is_none());
        simulate(&mut z, t0, 0.0, 20.0, |_| 900.0);
        // A minute of pause: after it the real speed is there again right away
        let v = simulate(&mut z, t0, 80.0, 84.0, |_| 900.0);
        assert!(v[1..].iter().all(|x| (x - 900.0).abs() < 60.0), "{v:?}");
        // A piece starts over: never a negative number
        z.add(t0 + Duration::from_secs_f64(84.1), -1e6, -1e4);
        assert_eq!(z.current(t0 + Duration::from_secs_f64(84.1)), Some((0.0, 0.0)));
    }

    #[test]
    fn two_files_at_once_count_together() {
        let (mut z, t0) = (Meter::new(), Instant::now());
        for i in 0..150 {
            let t = t0 + Duration::from_millis(100 * i);
            let share = i as f64 / 150.0; // one runs out, the next one takes over
            z.add(t, 90.0 * (1.0 - share), 0.75 * (1.0 - share));
            z.add(t, 90.0 * share, 0.75 * share);
        }
        let x = z.current(t0 + Duration::from_millis(14900)).unwrap();
        assert!((x.0 - 900.0).abs() < 15.0, "{x:?}");
    }
}
