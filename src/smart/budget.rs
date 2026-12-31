// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Feste Dateigröße: Aus dem, was von jedem Stück schon gemessen ist, folgt, welche Qualität überall gleichzeitig in die Grenze passt.
//! Hier steht nur die Rechnung, ohne Grafikkarte. Benutzt vom Turbo mit Budget (turbo.rs → `turbo_budget`) und vom klassischen Smart (smart.rs → `unter`).
//!
//! Zwei Regler würden gegeneinander arbeiten, deshalb ist die Arbeit geteilt: Im Stück hält der Turbo seine Qualität wie immer, das Budget
//! ändert nur das Ziel, und zwar zwischen zwei Runden. So kommt bei jedem Lauf dasselbe heraus, egal welches Stück zuerst fertig war.

use crate::jobs::ABSTAND;

pub(super) const ZU_KLEIN: &str = "Die Zielgröße ist für dieses Video zu klein. Bitte mehr MB, eine kleinere Auflösung oder weniger Ton wählen.";

/// Eine fertige Fassung eines Stücks.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Fassung {
    pub cq: f64,
    pub bytes: f64,
    pub guete: f64,
}

/// Ein Stück des Films. `gewicht` = grob erwarteter Anteil an der Datei, solange noch nichts gemessen ist.
#[derive(Clone, Debug, Default)]
pub(super) struct Stueck {
    pub gewicht: f64,
    pub fassungen: Vec<Fassung>,
}

impl Stueck {
    pub fn dazu(&mut self, f: Fassung) {
        self.fassungen.retain(|x| x.cq != f.cq);
        self.fassungen.push(f);
    }

    /// Die Fassung, deren Qualität am nächsten an `ziel` liegt.
    pub fn naechste(&self, ziel: f64) -> Option<Fassung> {
        self.fassungen.iter().copied().min_by(|a, b| (a.guete - ziel).abs().total_cmp(&(b.guete - ziel).abs()))
    }

    /// Mit dieser Potenz des Abstands zur Marke (`ABSTAND`) wächst die Datei: aus zwei Fassungen gemessen, sonst der übliche Wert.
    fn wachstum(&self) -> f64 {
        let hoch = self.fassungen.iter().max_by(|a, b| a.guete.total_cmp(&b.guete));
        let tief = self.fassungen.iter().min_by(|a, b| a.guete.total_cmp(&b.guete));
        match (hoch, tief) {
            (Some(h), Some(t)) if h.guete - t.guete > 1.5 && h.bytes > t.bytes => ((h.bytes / t.bytes).ln() / ((ABSTAND.1 - t.guete) / (ABSTAND.1 - h.guete)).ln()).clamp(0.8, 3.2),
            _ => 1.0 / ABSTAND.0,
        }
    }

    /// Geschätzte Bytes bei dieser Qualität. None = noch nichts gemessen.
    pub fn bytes_bei(&self, ziel: f64) -> Option<f64> {
        self.naechste(ziel).map(|f| f.bytes * ((ABSTAND.1 - f.guete) / (ABSTAND.1 - ziel.min(100.0))).powf(self.wachstum()))
    }
}

/// Geschätzte Bytes des ganzen Films, wenn überall `ziel` gilt. Ungemessene Stücke zählen nach Gewicht wie der Schnitt der gemessenen.
fn gesamt(film: &[Stueck], ziel: f64) -> f64 {
    let (mut bytes, mut gewicht, mut offen) = (0.0, 0.0, 0.0);
    for s in film {
        match s.bytes_bei(ziel) {
            Some(b) => (bytes, gewicht) = (bytes + b, gewicht + s.gewicht),
            None => offen += s.gewicht,
        }
    }
    bytes + if gewicht > 0.0 { bytes / gewicht * offen } else { 0.0 }
}

/// Die höchste Qualität bis `deckel`, die überall zugleich in `platz` passt.
pub(super) fn ziel(film: &[Stueck], platz: f64, deckel: f64) -> f64 {
    let (mut lo, mut hi) = (10.0, deckel);
    if gesamt(film, hi) <= platz {
        return hi;
    }
    for _ in 0..40 {
        let m = (lo + hi) / 2.0;
        if gesamt(film, m) <= platz {
            lo = m;
        } else {
            hi = m;
        }
    }
    lo
}

/// Welche Stücke noch einmal gerechnet werden: ungemessene, und solche, deren nächste Fassung mehr als `spiel` neben dem Ziel liegt.
/// Nicht noch einmal: wo der Encoder schon am Anschlag war (`stufen` = kleinste und größte) und wo fast nichts zu holen ist.
pub(super) fn offen(film: &[Stueck], ziel: f64, spiel: f64, stufen: (f64, f64), platz: f64) -> Vec<usize> {
    let noetig = |s: &Stueck| {
        let Some(f) = s.naechste(ziel) else { return true };
        let zu_gut = f.guete > ziel;
        let anschlag = if zu_gut { f.cq >= stufen.1 - 0.3 } else { f.cq <= stufen.0 + 0.3 };
        let gewinn = (f.bytes - s.bytes_bei(ziel).unwrap_or(f.bytes)).abs();
        (f.guete - ziel).abs() > spiel && !anschlag && !(zu_gut && gewinn < 0.004 * platz)
    };
    (0..film.len()).filter(|&i| noetig(&film[i])).collect()
}

/// Ziel und Stücke der nächsten Runde (`runde` = so viele sind schon gelaufen). Keine Stücke = besser wird es nicht mehr.
pub(super) fn naechste_runde(film: &[Stueck], platz: f64, deckel: f64, runde: usize, stufen: (f64, f64)) -> (f64, Vec<usize>) {
    let z = ziel(film, platz * 0.985, deckel);
    let nur = offen(film, z, if runde < 2 { 1.0 } else { 1.5 }, stufen, platz);
    let kleinste = |s: &Stueck| s.fassungen.iter().map(|f| f.bytes).fold(f64::MAX, f64::min);
    let zusammen: f64 = film.iter().map(kleinste).sum();
    if !nur.is_empty() || zusammen <= platz {
        return (z, nur);
    }
    // Alles liegt nah am Ziel und ist zusammen trotzdem knapp zu groß: die schwerere Hälfte um so viel tiefer, dass es reicht
    let mut schwer: Vec<usize> = (0..film.len()).collect();
    schwer.sort_by(|&a, &b| kleinste(&film[b]).total_cmp(&kleinste(&film[a])));
    schwer.truncate(film.len().div_ceil(2));
    let anteil = schwer.iter().map(|&i| kleinste(&film[i])).sum::<f64>() / zusammen;
    let bleibt = (1.0 - (1.0 - platz * 0.98 / zusammen) / anteil).max(0.3);
    schwer.sort_unstable();
    (ABSTAND.1 - (ABSTAND.1 - z) * bleibt.powf(-ABSTAND.0), schwer)
}

/// `anzahl` Nummern, gleichmäßig über 0..n verteilt.
pub(super) fn verteilt(n: usize, anzahl: usize) -> Vec<usize> {
    let k = anzahl.min(n);
    (0..k).map(|i| (2 * i + 1) * n / (2 * k)).collect()
}

/// Aus fertigen Fassungen die Auswahl, die in `platz` passt und deren schwächstes Stück möglichst gut ist (Nummer der Fassung je Stück).
/// Angefangen wird überall mit der kleinsten Fassung, dann bekommt immer das gerade schwächste Stück die nächstbessere, solange es passt.
/// None = selbst die kleinsten sind zusammen zu groß.
pub(super) fn auswahl(alle: &[Vec<Fassung>], platz: f64) -> Option<Vec<usize>> {
    let kleinste = |v: &Vec<Fassung>| (0..v.len()).min_by(|&a, &b| v[a].bytes.total_cmp(&v[b].bytes).then(v[b].guete.total_cmp(&v[a].guete)));
    let mut wahl: Vec<usize> = alle.iter().map(kleinste).collect::<Option<_>>()?;
    let mut summe: f64 = wahl.iter().zip(alle).map(|(&k, v)| v[k].bytes).sum();
    if summe > platz {
        return None;
    }
    let mut fertig = vec![false; alle.len()];
    while let Some(i) = (0..alle.len()).filter(|&i| !fertig[i]).min_by(|&a, &b| alle[a][wahl[a]].guete.total_cmp(&alle[b][wahl[b]].guete)) {
        let (v, jetzt) = (&alle[i], alle[i][wahl[i]]);
        let besser = (0..v.len()).filter(|&k| v[k].guete > jetzt.guete && summe - jetzt.bytes + v[k].bytes <= platz).min_by(|&a, &b| v[a].bytes.total_cmp(&v[b].bytes));
        match besser {
            Some(k) => {
                summe += v[k].bytes - jetzt.bytes;
                wahl[i] = k;
            }
            None => fertig[i] = true,
        }
    }
    Some(wahl)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(cq: f64, bytes: f64, guete: f64) -> Fassung {
        Fassung { cq, bytes, guete }
    }
    fn s(gewicht: f64, fassungen: &[Fassung]) -> Stueck {
        Stueck { gewicht, fassungen: fassungen.to_vec() }
    }
    /// So benimmt sich ein erfundenes Stück: Größe bei Qualität 80 und Potenz des Wachstums.
    fn echt(bei80: f64, potenz: f64, ziel: f64) -> Fassung {
        f(30.0 + (90.0 - ziel) / 1.7, bei80 * ((ABSTAND.1 - 80.0) / (ABSTAND.1 - ziel)).powf(potenz), ziel)
    }

    #[test]
    fn auswahl_ist_nie_zu_gross_und_hebt_das_schwaechste() {
        let alle = vec![vec![f(40.0, 10.0, 70.0), f(35.0, 20.0, 80.0), f(30.0, 40.0, 90.0)], vec![f(40.0, 5.0, 85.0), f(35.0, 9.0, 92.0)]];
        let bytes = |w: &[usize]| w.iter().zip(&alle).map(|(&k, v)| v[k].bytes).sum::<f64>();
        assert_eq!(auswahl(&alle, 14.0), None, "selbst das Kleinste passt nicht");
        assert_eq!(auswahl(&alle, 15.0).unwrap(), [0, 0]);
        assert_eq!(auswahl(&alle, 25.0).unwrap(), [1, 0], "erst das schwache Stück");
        assert_eq!(auswahl(&alle, 45.0).unwrap(), [2, 0]);
        assert_eq!(auswahl(&alle, 1e9).unwrap(), [2, 1]);
        for platz in 15..60 {
            assert!(bytes(&auswahl(&alle, platz as f64).unwrap()) <= platz as f64);
        }
        assert_eq!(auswahl(&[vec![f(40.0, 5.0, 80.0), f(39.0, 5.0, 81.0)]], 5.0).unwrap(), [1], "gleich groß: das bessere");
        assert_eq!(auswahl(&[vec![]], 5.0), None);
    }

    #[test]
    fn ziel_trifft_den_platz() {
        // drei Stücke, eins davon viermal so schwer
        let film = [s(1.0, &[echt(1e6, 1.0 / ABSTAND.0, 88.0)]), s(1.0, &[echt(4e6, 1.0 / ABSTAND.0, 88.0)]), s(1.0, &[echt(1e6, 1.0 / ABSTAND.0, 88.0)])];
        let z = ziel(&film, 6e6, 95.0);
        assert!((z - 80.0).abs() < 0.01, "{z}");
        assert_eq!(ziel(&film, 1e9, 93.0), 93.0, "mehr als der Deckel braucht das Bild nicht");
        // ein ungemessenes Stück zählt wie der Schnitt der anderen
        let halb = [film[0].clone(), film[1].clone(), s(1.0, &[])];
        assert!((ziel(&halb, 7.5e6, 95.0) - 80.0).abs() < 0.01);
    }

    #[test]
    fn aus_zwei_fassungen_wird_gelernt() {
        let st = s(1.0, &[echt(1e6, 2.4, 80.0), echt(1e6, 2.4, 90.0)]);
        assert!((st.wachstum() - 2.4).abs() < 1e-9);
        assert_eq!(s(1.0, &[echt(1e6, 2.4, 80.0)]).wachstum(), 1.0 / ABSTAND.0);
        let mut st = st;
        st.dazu(Fassung { bytes: 7.0, ..st.fassungen[0] });
        assert_eq!((st.fassungen.len(), st.fassungen[1].bytes), (2, 7.0), "dieselbe Stufe ersetzt die alte");
    }

    #[test]
    fn nur_was_sich_lohnt_wird_neu_gerechnet() {
        let film = [
            s(1.0, &[]),
            s(1.0, &[f(35.0, 1e6, 80.4)]),
            s(1.0, &[f(35.0, 1e6, 86.0)]),
            s(1.0, &[f(51.0, 1e6, 96.0)]),  // schwarzes Bild: kleiner geht es nicht
            s(1.0, &[f(40.0, 1e4, 95.0)]),  // zu gut, kostet aber fast nichts
            s(1.0, &[f(12.0, 1e6, 60.0)]),  // besser geht es nicht
            s(1.0, &[f(40.0, 1e4, 60.0)]),  // klein, aber zu schwach: das lohnt immer
        ];
        assert_eq!(offen(&film, 80.0, 1.0, (12.0, 51.0), 1e7), [0, 2, 6]);
    }

    #[test]
    fn unmoegliches_bleibt_unmoeglich() {
        // Dafür müsste das Bild unter VMAF 10 fallen. Dann gibt es keine Auswahl, und der Auftrag endet mit einer Meldung statt mit einer zu großen Datei.
        let film = [s(1.0, &[echt(20e6, 1.6, 80.0), echt(20e6, 1.6, 12.0)])];
        assert_eq!(ziel(&film, 1e6, 95.0), 10.0);
        assert_eq!(auswahl(&[film[0].fassungen.clone()], 1e6), None);
    }

    #[test]
    fn verteilt_ueber_den_ganzen_film() {
        assert_eq!(verteilt(10, 5), [1, 3, 5, 7, 9]);
        assert_eq!(verteilt(3, 18), [0, 1, 2]);
        let v = verteilt(480, 18);
        assert!(v.len() == 18 && v.windows(2).all(|w| w[1] > w[0]) && v[17] < 480);
    }

    /// Der ganze Ablauf gegen einen erfundenen Encoder, der etwas anderes liefert als bestellt.
    #[test]
    fn runden_enden_unter_der_grenze() {
        for (saat, platz) in [(1u64, 9.4e6), (7, 7e6), (42, 30e6)] {
            let mut z = saat;
            let mut zufall = || { z = z.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (z >> 33) as f64 / (1u64 << 31) as f64 };
            let echte: Vec<(f64, f64)> = (0..30).map(|_| (2e5 * (1.0 + 6.0 * zufall()), 1.1 + 1.0 * zufall())).collect();
            let mut film = vec![s(1.0, &[]); 30];
            let (mut nur, mut soll) = (verteilt(30, 18), 88.0);
            let mut runden = 0;
            for _ in 0..5 {
                runden += 1;
                for &i in &nur {
                    let trifft = soll + 2.0 * (zufall() - 0.5);
                    film[i].dazu(echt(echte[i].0, echte[i].1, trifft));
                }
                (soll, nur) = naechste_runde(&film, platz, 95.0, runden, (12.0, 60.0));
                if nur.is_empty() {
                    break;
                }
            }
            let alle: Vec<Vec<Fassung>> = film.iter().map(|x| x.fassungen.clone()).collect();
            let w = auswahl(&alle, platz).expect("passt");
            let bytes: f64 = w.iter().zip(&alle).map(|(&k, v)| v[k].bytes).sum();
            assert!(bytes <= platz && bytes > 0.9 * platz, "{saat}: {bytes} von {platz} nach {runden} Runden");
        }
    }
}
