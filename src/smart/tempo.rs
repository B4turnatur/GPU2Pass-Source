// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Tempo-Anzeige des Turbos: was die Karte gerade schafft, nicht der Schnitt seit dem Anfang der Datei. Der stieg bei langen Videos minutenlang
//! an, weil der langsame Anfang immer weniger zählte. Und er verriet erst spät, wenn wirklich etwas nachließ.
//! Während eine Datei ausläuft, arbeitet schon die nächste (vorlauf.rs). Gezählt wird deshalb über alle Dateien, sonst sähe jedes Ende wie ein
//! Einbruch aus.
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// So weit schaut die Anzeige zurück.
const FENSTER: Duration = Duration::from_secs(10);
/// Kam so lange nichts, war Pause oder eine neue Liste fängt an: Diese Zeit zählt nicht mit.
const LUECKE: Duration = Duration::from_secs(5);
/// Vorher sagt die Zahl noch nichts.
const MINDESTENS: Duration = Duration::from_secs(1);

static KARTE: Mutex<Zaehler> = Mutex::new(Zaehler::neu());

struct Zaehler {
    beginn: Option<Instant>,
    zuletzt: Option<Instant>,
    /// wann, Bilder, Sekunden Video. Beginnt ein Stück von vorn, zählt es negativ
    werte: VecDeque<(Instant, f64, f64)>,
}

impl Zaehler {
    const fn neu() -> Zaehler {
        Zaehler { beginn: None, zuletzt: None, werte: VecDeque::new() }
    }

    fn dazu(&mut self, t: Instant, bilder: f64, sekunden: f64) {
        if self.zuletzt.is_none_or(|z| t.saturating_duration_since(z) > LUECKE) {
            // Die ersten Bilder entstanden davor: Sie eröffnen nur das Fenster
            self.werte.clear();
            self.beginn = Some(t);
        } else {
            self.werte.push_back((t, bilder, sekunden));
        }
        self.zuletzt = Some(t);
        while self.werte.front().is_some_and(|w| t.saturating_duration_since(w.0) > FENSTER) {
            self.werte.pop_front();
        }
    }

    /// Bilder je Sekunde und Vielfaches der Echtzeit.
    fn jetzt(&self, t: Instant) -> Option<(f64, f64)> {
        let spanne = t.saturating_duration_since(self.beginn?).min(FENSTER);
        if spanne < MINDESTENS {
            return None;
        }
        let (b, s) = self.werte.iter().filter(|w| t.saturating_duration_since(w.0) <= FENSTER).fold((0.0, 0.0), |a, w| (a.0 + w.1, a.1 + w.2));
        Some((f64::max(b, 0.0) / spanne.as_secs_f64(), f64::max(s, 0.0) / spanne.as_secs_f64()))
    }
}

/// So viele Bilder (und Sekunden Video) sind bei einer Datei dazugekommen. Zurück kommt das Tempo der ganzen Karte.
pub(super) fn melde(bilder: f64, sekunden: f64) -> Option<(f64, f64)> {
    let t = Instant::now();
    let mut k = KARTE.lock().unwrap();
    k.dazu(t, bilder, sekunden);
    k.jetzt(t)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Lässt die Zeit laufen: alle 0,1 s kommt an, was `tempo(sekunde)` sagt. Liefert die Anzeige zu jeder vollen Sekunde.
    fn lauf(z: &mut Zaehler, t0: Instant, von: f64, bis: f64, tempo: impl Fn(f64) -> f64) -> Vec<f64> {
        let (mut v, n) = (Vec::new(), ((bis - von) * 10.0).round() as usize);
        for i in 0..n {
            let s = von + i as f64 / 10.0;
            let t = t0 + Duration::from_secs_f64(s);
            z.dazu(t, tempo(s) / 10.0, tempo(s) / 10.0 / 120.0);
            if i % 10 == 9 {
                v.push(z.jetzt(t).map_or(0.0, |x| x.0));
            }
        }
        v
    }

    #[test]
    fn zeigt_das_tempo_von_jetzt() {
        let (mut z, t0) = (Zaehler::neu(), Instant::now());
        // Langes Video: erst 12 s neben der vorigen Datei, dann allein. Der Schnitt stünde nach einer Minute noch bei 750
        let v = lauf(&mut z, t0, 0.0, 60.0, |s| if s < 12.0 { 200.0 } else { 890.0 });
        assert!((v[9] - 200.0).abs() < 10.0 && v[23..].iter().all(|x| (x - 890.0).abs() < 15.0), "{v:?}");
        // Lässt die Karte nach, ist es nach zehn Sekunden zu sehen
        let v = lauf(&mut z, t0, 60.0, 75.0, |_| 109.0);
        assert!((v[11] - 109.0).abs() < 10.0, "{v:?}");
        let x = z.jetzt(t0 + Duration::from_secs_f64(74.9)).unwrap();
        assert!((x.1 - x.0 / 120.0).abs() < 1e-6, "Echtzeit passt zu den Bildern");
    }

    #[test]
    fn pause_und_neuer_anfang() {
        let (mut z, t0) = (Zaehler::neu(), Instant::now());
        assert!(z.jetzt(t0).is_none());
        lauf(&mut z, t0, 0.0, 20.0, |_| 900.0);
        // Eine Minute Pause: Danach steht gleich wieder das echte Tempo da
        let v = lauf(&mut z, t0, 80.0, 84.0, |_| 900.0);
        assert!(v[1..].iter().all(|x| (x - 900.0).abs() < 60.0), "{v:?}");
        // Ein Stück fängt von vorn an: nie eine negative Zahl
        z.dazu(t0 + Duration::from_secs_f64(84.1), -1e6, -1e4);
        assert_eq!(z.jetzt(t0 + Duration::from_secs_f64(84.1)), Some((0.0, 0.0)));
    }

    #[test]
    fn zwei_dateien_zugleich_zaehlen_zusammen() {
        let (mut z, t0) = (Zaehler::neu(), Instant::now());
        for i in 0..150 {
            let t = t0 + Duration::from_millis(100 * i);
            let anteil = i as f64 / 150.0; // die eine läuft aus, die nächste übernimmt
            z.dazu(t, 90.0 * (1.0 - anteil), 0.75 * (1.0 - anteil));
            z.dazu(t, 90.0 * anteil, 0.75 * anteil);
        }
        let x = z.jetzt(t0 + Duration::from_millis(14900)).unwrap();
        assert!((x.0 - 900.0).abs() < 15.0, "{x:?}");
    }
}
