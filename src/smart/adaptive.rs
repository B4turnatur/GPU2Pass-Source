// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Streaming-Verarbeitung für Smart. Nur Merkmale und Messwerte lokal speichern.
use super::*;
use crate::jobs::Job;
use serde::{Deserialize, Serialize};
use std::sync::mpsc;

pub(super) const B3_ARGS: &str = "-lookahead_level 1 -bf 3 -b_ref_mode middle";

fn use_b3(small_fraction: f64, lookahead: usize) -> bool {
    small_fraction < 0.35 && lookahead == 32
}

fn b3_offset(motion: f64) -> f64 {
    if motion > 2.5 { 1. } else { 1.25 }
}

pub(super) fn enabled(j: &Job) -> bool {
    j.smart.adaptive
        && j.smart.target == "vmaf"
        && j.smart.rc != "qp"
        && j.video.codec == "av1"
        && j.video.tune == "hq"
        && j.video.extra.trim().is_empty()
}

// Fenster über echte Präsentationszeiten. Bei kürzeren Szenen alle Bilder nutzen.
pub(super) fn weakest(v: &[f64], pts: &[f64], end: f64) -> f64 {
    let (mut stop, mut sum, mut worst) = (0, 0., 100_f64);
    for (i, &start) in pts.iter().enumerate() {
        if i > 0 && start + 1. > end + 0.00001 {
            break;
        }
        while stop < v.len() && pts[stop] < start + 1. - 0.000001 {
            sum += v[stop];
            stop += 1;
        }
        if stop > i {
            worst = worst.min(sum / (stop - i) as f64);
        }
        sum -= v[i];
    }
    worst
}

#[derive(Clone, Serialize, Deserialize)]
struct Sample {
    group: String,
    features: [f64; 5],
    target: f64,
    cq: f64,
    slope: f64,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Model {
    samples: Vec<Sample>,
}

impl Model {
    fn path() -> Option<PathBuf> {
        ff::data_dir().map(|dir| dir.join("scene-model-v2.json"))
    }
    fn load() -> Self {
        Self::path()
            .and_then(|path| std::fs::read(path).ok())
            .and_then(|data| serde_json::from_slice::<Self>(&data).ok())
            .filter(|m| m.samples.len() <= 2048)
            .unwrap_or_default()
    }
    pub(super) fn save(&self, sink: &dyn Sink) {
        let save = || -> Option<()> {
            let path = Self::path()?;
            let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
            std::fs::write(&tmp, serde_json::to_vec(self).ok()?).ok()?;
            std::fs::rename(tmp, path).ok()
        };
        if save().is_none() {
            sink.log("Lerndaten nur für diesen Auftrag verfügbar. Speichern nicht möglich.");
        }
    }

    fn learn(&mut self, s: Sample) {
        self.samples.retain(|p| {
            !(p.group == s.group
                && p.target == s.target
                && p.features
                    .iter()
                    .zip(s.features)
                    .all(|(a, b)| (a - b).abs() < 0.00001))
        });
        self.samples.push(s);
        if self.samples.len() > 2048 {
            self.samples.remove(0);
        }
    }

    // Lokale Regression: benachbarte Szenen, korrigiert um die Zieldifferenz.
    fn estimate(&self, s: &Sample) -> (f64, f64, bool) {
        let mut neighbors: Vec<_> = self
            .samples
            .iter()
            .filter(|p| {
                p.group == s.group
                    && (p.target - s.target).abs() <= 4.
                    && (0.25..=3.).contains(&p.slope)
            })
            .map(|p| {
                (
                    p.features
                        .iter()
                        .zip(s.features)
                        .map(|(x, y)| (x - y).powi(2))
                        .sum::<f64>()
                        + ((p.target - s.target) / 4.).powi(2),
                    p,
                )
            })
            .filter(|(dist, _)| *dist < 1.6)
            .collect();
        neighbors.sort_by(|x, y| x.0.total_cmp(&y.0));
        if let Some(&(dist, p)) = neighbors.first() {
            if dist < 0.000001 {
                return (p.cq, p.slope, true);
            }
        }
        // Nur sehr ähnliche Beobachtungen dürfen den Startwert stark verschieben.
        let (mut total, mut cq, mut slope) = (7., 7. * s.cq, 7. * s.slope);
        for (dist, p) in neighbors.into_iter().take(4) {
            let w = 1. / (0.12 + 3. * dist);
            total += w;
            cq += w * (p.cq + (p.target - s.target) / p.slope);
            slope += w * p.slope;
        }
        (
            (cq / total).clamp(s.cq - 1., s.cq + 1.),
            slope / total,
            false,
        )
    }
}

/// „Nur behalten, wenn kleiner“: untere Schranke der Ausgabegröße. Fertige Szenen zählen voll, laufende mit
/// ihrem größten Versuch, der das Ziel verfehlt hat (jeder weitere Versuch hat eine niedrigere CQ und wird
/// größer). Liegt die Schranke über dem Original, wird das Ergebnis sicher verworfen – dann sofort aufhören.
pub(super) struct Budget {
    limit: f64,
    extra: f64,
    lower: Mutex<BTreeMap<usize, u64>>,
    hit: AtomicBool,
}

impl Budget {
    fn raise(&self, scene: usize, bytes: u64, sink: &dyn Sink) {
        let sum = {
            let mut m = self.lower.lock().unwrap();
            let v = m.entry(scene).or_insert(0);
            *v = (*v).max(bytes);
            m.values().sum::<u64>() as f64
        };
        if sum + self.extra >= self.limit && !self.hit.swap(true, SeqCst) {
            sink.log(&format!(
                "Ergebnis wird sicher größer als das Original (mindestens {:.1} MB) – Abbruch, das Original bleibt.",
                (sum + self.extra) / 1048576.0
            ));
        }
    }
    fn set(&self, scene: usize, bytes: u64, sink: &dyn Sink) {
        self.lower.lock().unwrap().insert(scene, 0);
        self.raise(scene, bytes, sink);
    }
}

mod scout;
use scout::Pending;

struct Scene {
    index: usize,
    range: (usize, usize),
    mean: f64,
    peak: f64,
    density: f64,
    variation: f64,
    small_fraction: f64,
}
#[derive(Serialize, Deserialize)]
pub(super) struct Outcome {
    /// Nummer der Szenendatei (Reihenfolge des Eintreffens aus der Schnittsuche)
    #[serde(default)]
    pub index: usize,
    pub range: (usize, usize),
    pub predicted: f64,
    pub cq: f64,
    pub window: f64,
    pub points: BTreeMap<Cq, Point>,
    pub preset: String,
    known: bool,
}

impl Outcome {
    /// Ergebnis eines Turbo-Stücks (nichts geschätzt, nichts gelernt).
    pub(super) fn turbo(index: usize, range: (usize, usize), cq: f64, window: f64, points: BTreeMap<Cq, Point>, preset: String) -> Self {
        Outcome { index, range, predicted: cq, cq, window, points, preset, known: true }
    }
}

impl Smart<'_> {
    pub(super) fn adaptive(&self) -> bool {
        enabled(self.env.job)
    }

    fn describe(&self, csum: &[u64], index: usize, first: usize, last: usize, mut values: Vec<f64>) -> Scene {
        values.sort_by(f64::total_cmp);
        let peak = values.get(values.len() * 9 / 10).copied().unwrap_or(0.);
        let mean = values.iter().sum::<f64>() / values.len().max(1) as f64;
        let size = (csum[last] - csum[first]) as f64 / (last - first) as f64;
        let density =
            size * 8. / (self.env.info.width as f64 * self.env.info.height as f64).max(1.);
        let variation = (first..last)
            .map(|j| ((csum[j + 1] - csum[j]) as f64 - size).abs())
            .sum::<f64>()
            / ((last - first) as f64 * size.max(1.));
        let small_fraction = (first..last)
            .filter(|&j| csum[j + 1] - csum[j] < 100)
            .count() as f64
            / (last - first) as f64;
        Scene {
            index,
            range: (first, last),
            mean,
            peak,
            density,
            variation,
            small_fraction,
        }
    }

    // Durchgehende Analyse eines Bereichs. Der erste Schnitt darin muss
    // mindestens min_scene vom Start entfernt sein, auch nach einem Sprung.
    fn stream(
        &self,
        csum: &[u64],
        tx: &mpsc::Sender<Scene>,
        gpu: bool,
        sent: &AtomicUsize,
        (start, end): (usize, usize),
    ) -> Result<(), String> {
        // Bei einer Teilanalyse das erste Bild nach dem Bereich mitlesen.
        // Erst der bestätigte Schnitt an dieser Stelle macht die Teilung gültig.
        let stop = end + usize::from(end < self.b0);
        let cfg = &self.env.job.smart;
        let mut cmd = ff::cmd(&self.env.tools.ffmpeg);
        cmd.args(["-hide_banner", "-loglevel", "error", "-nostats", "-copyts"]);
        let scale = if gpu {
            cmd.args(["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]);
            "scale_cuda=480:-2:format=nv12,hwdownload,format=nv12"
        } else {
            let threads = if self.env.info.codec == "h264"
                && std::thread::available_parallelism().is_ok_and(|n| n.get() >= 32)
            {
                "16"
            } else {
                "8"
            };
            cmd.args(["-threads", threads, "-filter_threads", "2"]);
            "scale=480:-2:flags=fast_bilinear,format=nv12"
        };
        let (seek, trim) = self.seek(start, true);
        cmd.args(seek)
            .arg("-i")
            .arg(&self.env.src)
            .args([
                "-map",
                "0:v:0",
                "-an",
                "-sn",
                "-dn",
                "-fps_mode",
                "passthrough",
                "-frames:v",
                &(stop - start).to_string(),
                "-vf",
                &format!(
                    "{trim}{scale},scdet=t={},metadata=mode=print:file=-:direct=1",
                    cfg.scene_threshold
                ),
                "-f",
                "null",
                "-",
            ]);
        let max = cfg.max_scene.max(0.5);
        let mut motion = Vec::new();
        let mut left = start;
        let emit = |a: usize, b: usize, motion: &[f64]| {
            let parts = (((self.t(b) - self.t(a)) / max).ceil() as usize).clamp(1, b - a);
            let mut first = a;
            for k in 1..=parts {
                let last = a + ((b - a) as f64 * k as f64 / parts as f64).round() as usize;
                let values = motion[first + 1 - start..last - start].to_vec();
                let _ = tx.send(self.describe(csum, sent.fetch_add(1, SeqCst), first, last, values));
                first = last;
            }
        };
        ff::run_lines(Some(self.env.ctx), cmd, |line| {
            if let Some(m) = line
                .strip_prefix("lavfi.scd.mafd=")
                .and_then(|m| m.parse::<f64>().ok())
            {
                if motion.len() >= stop - start {
                    return;
                }
                motion.push(m);
                // Auch bei einer langen Einstellung die Pipeline laufend versorgen.
                let current = start + motion.len() - 1;
                if self.t(current) - self.t(left) >= 2. * max && current > left + 1 {
                    // Eine minimale PTS-Abweichung über max würde im nächsten
                    // Schritt einen vollen Abschnitt nochmals halbieren.
                    let boundary = self.pts[..=current]
                        .partition_point(|&p| p <= self.t(left) + max)
                        .saturating_sub(1)
                        .clamp(left + 1, current - 1);
                    emit(left, boundary, &motion);
                    left = boundary;
                }
            } else if line.starts_with("lavfi.scd.time=") && !motion.is_empty() {
                let cut = start + motion.len() - 1;
                if cut > left
                    && self.t(cut) - self.t(left) >= cfg.min_scene
                    && self.t(self.b0) - self.t(cut) >= cfg.min_scene
                {
                    emit(left, cut, &motion);
                    left = cut;
                }
            }
        })?;
        if motion.len() != stop - start {
            return Err(format!(
                "Schnittsuche lieferte {} von {} Bildern",
                motion.len(),
                stop - start
            ));
        }
        if end == self.b0 {
            emit(left, end, &motion);
        } else if left != end {
            return Err("Vermuteter Schnitt nicht bestätigt".into());
        }
        Ok(())
    }

    fn plan(&self, sc: &Scene) -> (crate::jobs::VideoOpts, Sample, String) {
        let mut v = self.env.job.video.clone();
        let info = &self.env.info;
        let target = self.goal;
        let motion = sc.mean;
        let av1 = info.codec == "av1";
        // Kurze Bewegungsspitzen und viel Detail bei wenig Bewegung: langsameres
        // Preset. Gründliche Vorausschau nur für gleichmäßig ruhige Abschnitte.
        let deep = self.env.tools.la_level
            && v.lookahead > 0
            && (sc.range.1 - sc.range.0) as f64 * self.fdur < 8.5
            && motion > 0.15
            && motion < 1.5
            && sc.peak < 2.1 * motion
            && sc.variation < 0.44;
        let hard = sc.peak > 2.65 * motion.max(0.8) || (!av1 && motion < 1.3 && sc.density > 0.25);
        v.preset = if hard && !deep { "p7" } else { "p5" }.into();
        let balanced = av1
            && self.gpu_vmaf
            && !v.ten_bit
            && self.env.tools.la_level
            && v.lookahead > 0
            && v.preset == "p5";
        v.deep_lookahead = deep && !balanced;
        // Nur für die getestete Vorausschau und Quellen ohne viele show_existing_frame-Pakete.
        let b3 = balanced && use_b3(sc.small_fraction, v.lookahead as usize);
        let preset = if b3 {
            v.preset = "p2".into();
            v.extra = B3_ARGS.into();
            "p2-la1-b3".to_string()
        } else if balanced {
            v.preset = "p2".into();
            // Nur im Automatikpfad, der keine manuellen Zusatzargumente annimmt.
            v.extra = "-lookahead_level 2".into();
            "p2-la2".to_string()
        } else if deep {
            "p5deep".to_string()
        } else {
            v.preset.clone()
        };
        let density = sc.density.max(0.001);
        // Konservativer Start für AV1-Quellen mit schnellen Bewegungen. Die
        // Prädiktoren verwenden weder Dateinamen noch Zeitpositionen.
        let prior = if av1 {
            let bonus = if balanced { av1_offset(sc, deep) } else { 0. };
            // Drei statt fünf B-Bilder brauchen bei gleicher CQ mehr Bits.
            // Bei starker Bewegung etwas Reserve für die schwächste Sekunde lassen.
            let offset = if b3 { b3_offset(motion) } else { 0. };
            38.0 + offset + ((2.5 - motion) * 1.25).clamp(-0.25, 1.5) + bonus
        } else if motion < 0.06 {
            45.0
        } else {
            let spatial = ((0.30 / density).log2() * 6.).clamp(-1.5, 16.);
            let temporal = ((motion - 2.) * 1.6).clamp(-1.75, 1.5);
            let light = ((0.30 - density) * 20.).clamp(0., 2.);
            // Bei viel Detail und mäßiger Bewegung ist der erste Versuch
            // oft zu grob. Reserve stufenlos mit Dichte und Bewegung anpassen.
            let reserve = if info.codec == "h264" {
                h264_reserve(density, motion, sc.variation, deep || hard)
            } else {
                0.
            };
            38.0 + spatial + temporal + light + if density < 0.12 { 1. } else { 0. } - reserve
        };
        let sample = Sample {
            group: format!(
                "{}:{}:{}:{}:{}:{}:{}:{}:{}",
                info.codec,
                self.shape.w,
                self.shape.h,
                // unveraenderte Quellen behalten ihre bisherigen Lerndaten
                if self.shape.changed { format!("{} aus {}x{}", info.pix_fmt, info.width, info.height) } else { info.pix_fmt.clone() },
                preset,
                v.ten_bit,
                v.lookahead,
                v.spatial_aq,
                v.temporal_aq
            ),
            features: [
                (motion + 0.1).ln(),
                (sc.peak + 0.1).ln(),
                density.ln() * 2.,
                sc.variation * 2.,
                (1. / self.fdur).ln(),
            ],
            target,
            cq: prior - (target - 93.) / 0.85,
            slope: 0.9,
        };
        (v, sample, preset)
    }

    fn process_scene(&self, sc: Scene, early: Option<Pending>, model: &Mutex<Model>, budget: Option<&Budget>) -> Result<Outcome, String> {
        let path = self.work.join(format!("state_{:05}.json", sc.index));
        if let Some((sig, old)) = std::fs::read(&path)
            .ok()
            .and_then(|data| serde_json::from_slice::<(String, Outcome)>(&data).ok())
        {
            let file = self.work.join(Self::chunk_name(sc.index, old.cq));
            if sig == self.sig
                && old.range == sc.range
                && old.preset == self.plan(&sc).2
                && old
                    .points
                    .get(&key(old.cq))
                    .is_some_and(|p| file.metadata().is_ok_and(|m| m.len() == p.size))
            {
                self.sink.log(&format!(
                    "Abschnitt {} aus dem Zwischenstand übernommen",
                    sc.index + 1
                ));
                if let Some(b) = budget {
                    b.set(sc.index, old.points[&key(old.cq)].size, self.sink);
                }
                return Ok(old);
            }
        }
        // Vor einem erneuten Encode dürfen keine alten Metadaten auf neue Dateien zeigen.
        if path.exists() {
            std::fs::remove_file(&path)
                .map_err(|e| format!("Zwischenstand {}: {e}", path.display()))?;
        }
        let index = sc.index;
        let result = self.encode_scene(sc, early, model, budget)?;
        if let Some(b) = budget {
            b.set(index, result.points[&key(result.cq)].size, self.sink);
        }
        if let Ok(data) = serde_json::to_vec(&(&self.sig, &result)) {
            let _ = std::fs::write(path, data);
        }
        Ok(result)
    }

    fn encode_scene(&self, sc: Scene, mut early: Option<Pending>, model: &Mutex<Model>, budget: Option<&Budget>) -> Result<Outcome, String> {
        let (profile, mut sample, preset) = self.plan(&sc);
        // Den Startwert mit demselben Wissensstand wie beim Vorausstart vergleichen.
        // Nur das voll geprüfte Ergebnis fließt anschließend ins gemeinsame Modell ein.
        let (guess, mut slope, known) = match &early {
            Some(p) => p.model.estimate(&sample),
            None => model.lock().unwrap().estimate(&sample),
        };
        let guess = if !known && self.env.info.codec == "h264" {
            guess.clamp(sample.cq - 0.25, sample.cq + 0.25)
        } else {
            guess
        };
        let cfg = &self.env.job.smart;
        let target = self.goal;
        let round =
            |cq: f64| ((cq / self.step).round() * self.step).clamp(self.cq_min, self.cq_max);
        let predicted = round(guess);
        let mut cq = predicted;
        let mut points = BTreeMap::new();
        let mut best: Option<(f64, f64, f64, u64)> = None;
        let mut prev = None;
        let (a, b) = sc.range;
        // HDR reagiert anders auf die Stufe als die SDR-Aufnahmen, an denen die Startwerte gemessen sind
        let tries = cfg.refine.min(5) + 1 + if self.shape.hdr.is_some() { 2 } else { 0 };
        for n in 0..=tries + 2 {
            // zwei weitere Versuche nur, wenn das Ziel noch verfehlt ist (sehr dunkle Szenen reagieren schwach auf die Stufe)
            if n > tries && best.is_some_and(|(_, q, ..)| q >= target - cfg.tol_low.min(0.5)) {
                break;
            }
            if self.env.ctx.cancelled() {
                return Err(CANCELLED.into());
            }
            if budget.is_some_and(|b| b.hit.load(SeqCst)) {
                return Err(TOO_BIG.into());
            }
            if points.contains_key(&key(cq)) {
                break;
            }
            // nativer GPU-Pfad (g2pnv) oder ffmpeg: Encode + Pruefung jedes Bildes
            let result = early.take().and_then(|p| p.confirm(&sc, &preset, cq));
            let (size, (mean, min, p5, window)) = if let Some(result) = result {
                self.sink.log(&format!("Abschnitt {} vorab encodiert und bestätigt", sc.index + 1));
                result
            } else {
                let result = self.encode_measure(sc.index, sc.range, cq, &profile)?;
                self.encodes.fetch_add(1, SeqCst);
                self.enc_frames.fetch_add(b - a, SeqCst);
                result
            };
            let pt = Point {
                size,
                vmaf: mean,
                vmin: min,
                p5,
            };
            let quality = pt.score(self.floor).min(window + 2.9);
            points.insert(key(cq), pt);
            if let Some((old_cq, old_q)) = prev {
                let change: f64 = (old_q - quality) / (cq - old_cq);
                if change > 0. {
                    slope = change.clamp(0.35, 2.5);
                }
            }
            prev = Some((cq, quality));
            let floor = target - cfg.tol_low.min(0.5);
            let good = quality >= floor;
            if let (Some(b), false) = (budget, good) {
                b.raise(sc.index, size, self.sink);
                if b.hit.load(SeqCst) {
                    if let Some(n) = &self.native {
                        n.abort_busy();
                    }
                    return Err(TOO_BIG.into());
                }
            }
            if best.is_none_or(|(_, q, _, bytes)| {
                if q >= floor {
                    good && size < bytes
                } else {
                    quality > q
                }
            }) {
                best = Some((cq, quality, window, size));
            }
            // Ein guter Treffer bleibt unangetastet. Nur teure Überschüsse korrigieren.
            let source_budget = self.src_rate * (b - a) as f64;
            let tiny = (size as f64) < 0.075 * source_budget;
            let compact = self.env.info.codec == "h264"
                && ((size as f64) < 0.10 * source_budget
                    || ((size as f64) < 0.165 * source_budget
                        && quality <= target + cfg.tol_high + 1.5));
            let source_size = sc.density
                * self.env.info.width as f64
                * self.env.info.height as f64
                * (b - a) as f64
                / 8.;
            let sparse = preset == "p2-la2"
                && sc.small_fraction >= 0.35
                && cq >= 43.
                && ((size as f64) < source_size || mean <= target + cfg.tol_high + 1.5);
            if good
                && (known
                    || points.len() > 1
                    || tiny
                    || compact
                    || sparse
                    || mean <= target + cfg.tol_high
                    || quality <= target + 0.45)
            {
                break;
            }
            let delta = if good {
                ((quality - target - 0.55) / slope.max(0.9)).clamp(0.25, 8.)
            } else {
                ((quality - target - 0.35) / slope).clamp(-9., -0.25)
            };
            cq = round(cq + delta);
        }
        let (cq, score, window, _) = best.ok_or("Keine Szene gemessen")?;
        sample.cq = cq;
        sample.slope = slope;
        if score >= target - cfg.tol_low.min(0.5) {
            model.lock().unwrap().learn(sample);
        } else {
            self.sink.log(&format!(
                "Abschnitt {} erreicht die Qualitätsgrenze nicht (Wertung {score:.2}).",
                sc.index + 1
            ));
        }
        Ok(Outcome {
            index: sc.index,
            range: sc.range,
            preset,
            predicted,
            cq,
            window,
            points,
            known,
        })
    }

    pub(super) fn pipeline(&self, csum: &[u64], packets: &[Packet]) -> Result<(Vec<Outcome>, Model), String> {
        let model = Mutex::new(Model::load());
        self.sink.log(&format!(
            "Smart 2.5 · {} Vergleichswerte · automatische Presets · jedes Bild · {}",
            model.lock().unwrap().samples.len(),
            match &self.native {
                Some(_) => "nativer GPU-Pfad (Encoder-Rekonstruktion, ohne Neu-Dekodieren)",
                None => "ffmpeg-Pfad",
            }
        ));
        self.sink.progress("Szenen suchen und encodieren", 0.01, "");
        let (tx, rx) = mpsc::channel::<Scene>();
        let rx = Mutex::new(rx);
        let results = Mutex::new(Vec::new());
        let error = Mutex::new(None);
        let completed = AtomicUsize::new(0);
        let job = self.env.job;
        let budget = (job.only_smaller && self.a0 == 0 && self.b0 == self.pts.len()).then(|| {
            let video: u64 = csum[csum.len() - 1];
            // Ton und Verpackung der Quelle (bei „Ton kopieren“) landen wieder in der Ausgabe
            let extra = if job.audio.mode == "copy" { self.env.info.size.saturating_sub(video) as f64 * 0.9 } else { 0. };
            Budget { limit: self.env.info.size as f64 * 1.01, extra, lower: Mutex::new(BTreeMap::new()), hit: AtomicBool::new(false) }
        });
        let sent = AtomicUsize::new(0);
        let pending = Mutex::new(BTreeMap::new());
        let staggered = AtomicBool::new(false);
        let scan = std::thread::scope(|scope| {
            // Hilfsprozesse des nativen Pfads starten, waehrend ffmpeg die ersten Schnitte sucht
            if let Some(n) = &self.native {
                // Bei kurzen Clips CUDA-Starts sparen. Bei Bedarf startet take() weitere Helfer.
                let warm = ((self.t(self.b0) - self.t(self.a0)) / job.smart.max_scene.max(0.5)).ceil() as usize;
                for _ in 0..self.gpu.total.min(warm.max(2)) {
                    scope.spawn(|| n.prestart());
                }
            }
            for _ in 0..(self.gpu.total + self.cpu.total).min(16) {
                scope.spawn(|| loop {
                    let Ok(scene) = rx.lock().unwrap().recv() else {
                        break;
                    };
                    if self.env.ctx.cancelled() || error.lock().unwrap().is_some() {
                        break;
                    }
                    let early = pending.lock().unwrap().remove(&scene.index);
                    // Erst bestätigte Abschnitte dürfen den ganzen Auftrag abbrechen.
                    let limit = budget.as_ref().filter(|_| !staggered.load(SeqCst));
                    match self.process_scene(scene, early, &model, limit) {
                        Ok(out) => {
                            let n = out.range.1 - out.range.0;
                            let mut list = results.lock().unwrap();
                            list.push(out);
                            let frames = completed.fetch_add(n, SeqCst) + n;
                            self.sink.progress(
                                "Smart 2.5 · encodieren und prüfen",
                                0.02 + 0.93 * frames as f64 / (self.b0 - self.a0) as f64,
                                &format!(
                                    "{} Abschnitte · {} Encodes",
                                    list.len(),
                                    self.encodes.load(SeqCst)
                                ),
                            );
                        }
                        Err(e) => {
                            error.lock().unwrap().get_or_insert(e);
                            break;
                        }
                    }
                });
            }
            let start = Instant::now();
            let gpu = !(self.env.info.codec == "h264"
                && self.gpu_vmaf
                && std::thread::available_parallelism().is_ok_and(|n| n.get() >= 16));
            let scenes = self.scout(packets, csum);
            let mut result = if let Some(last) = scenes.last() {
                let split = last.range.1;
                let count = scenes.len();
                staggered.store(true, SeqCst);
                sent.store(count, SeqCst);
                self.sink.log(&format!(
                    "Erste {count} Abschnitte nach {:.2} s vorläufig gestartet, vollständige Schnittprüfung folgt.",
                    start.elapsed().as_secs_f64()
                ));
                for sc in scenes {
                    let (profile, sample, preset) = self.plan(&sc);
                    let initial = model.lock().unwrap().clone();
                    let guess = initial.estimate(&sample).0;
                    let cq = ((guess / self.step).round() * self.step).clamp(self.cq_min, self.cq_max);
                    let (early, reply) = Pending::make(&sc, preset, cq, initial);
                    pending.lock().unwrap().insert(sc.index, early);
                    scope.spawn(move || {
                        let result = self.encode_measure(sc.index, sc.range, cq, &profile);
                        if result.is_ok() {
                            self.encodes.fetch_add(1, SeqCst);
                            self.enc_frames.fetch_add(sc.range.1 - sc.range.0, SeqCst);
                        }
                        let _ = reply.send(result);
                    });
                }
                // Erst das Ende finden, damit auch die letzte Szene zeitig starten kann.
                // Den Anfang vollständig prüfen, während die übrigen Encodes laufen.
                self.stream(csum, &tx, gpu, &sent, (split, self.b0))?;
                let (head_tx, head_rx) = mpsc::channel();
                let head = AtomicUsize::new(0);
                self.stream(csum, &head_tx, gpu, &head, (self.a0, split))?;
                drop(head_tx);
                if head.load(SeqCst) != count {
                    return Err("Weitere Schnitte im Anfang gefunden".into());
                }
                // Auch die Aufteilung vor dem Schnitt muss identisch sein.
                let head_scenes: Vec<_> = head_rx.into_iter().collect();
                {
                    let plans = pending.lock().unwrap();
                    if !head_scenes.iter().all(|sc| plans.get(&sc.index).is_some_and(|p| p.same_range(sc))) {
                        return Err("Andere Szenengrenzen am Anfang".into());
                    }
                }
                for scene in head_scenes {
                    let _ = tx.send(scene);
                }
                Ok(())
            } else {
                self.stream(csum, &tx, gpu, &sent, (self.a0, self.b0))
            };
            if sent.load(SeqCst) == 0 && result.is_err() && !self.env.ctx.cancelled() {
                result = self.stream(csum, &tx, !gpu, &sent, (self.a0, self.b0));
            }
            drop(tx);
            self.sink.log(&format!(
                "Schnittsuche {:.1} s · {} Abschnitte · {} bereits geprüft",
                start.elapsed().as_secs_f64(),
                sent.load(SeqCst),
                results.lock().unwrap().len()
            ));
            result
        });
        if let Err(why) = scan {
            if staggered.load(SeqCst) && !self.env.ctx.cancelled() {
                self.sink.log(&format!("Schnittprognose verworfen, reguläre Analyse: {}", ff::last_line(&why)));
                return self.pipeline(csum, &[]);
            }
            return Err(why);
        }
        if let Some(err) = error.into_inner().unwrap() {
            return Err(err);
        }
        if self.env.ctx.cancelled() {
            return Err(CANCELLED.into());
        }
        let mut list = results.into_inner().unwrap();
        list.sort_by_key(|r| r.range.0);
        // Parallele Suchen liefern Szenen nicht in Zeitfolge: gewählte Dateien auf ihre Position im Video umbenennen
        let moved: Vec<usize> = (0..list.len()).filter(|&i| list[i].index != i).collect();
        for &i in &moved {
            let from = self.work.join(Self::chunk_name(list[i].index, list[i].cq));
            ff::rename_waiting(Some(self.env.ctx), &from, &self.work.join(format!("mv_{i}.mkv"))).map_err(|e| format!("{}: {e}", from.display()))?;
        }
        for &i in &moved {
            ff::rename_waiting(Some(self.env.ctx), &self.work.join(format!("mv_{i}.mkv")), &self.work.join(Self::chunk_name(i, list[i].cq)))
                .map_err(|e| e.to_string())?;
            list[i].index = i;
        }
        if list.len() != sent.load(SeqCst) || completed.load(SeqCst) != self.b0 - self.a0 {
            return Err("Szenen unvollständig".into());
        }
        self.sink.log(&format!(
            "{} gelernte Treffer · {} von {} Szenen auf Anhieb · {} Bilder encodiert",
            list.iter().filter(|r| r.known).count(),
            list.iter().filter(|r| r.points.len() == 1).count(),
            list.len(),
            self.enc_frames.load(SeqCst)
        ));
        Ok((list, model.into_inner().unwrap()))
    }
}

// Sehr kleine AV1-Pakete können bereits codierte Bilder erneut anzeigen.
// Nur die CQ-Schätzung anpassen, niemals Bilder überspringen.
fn av1_offset(sc: &Scene, deep: bool) -> f64 {
    if sc.small_fraction >= 0.35 && sc.variation > 1. && sc.density < 0.06 {
        return 5. + ((0.035 - sc.density) * 180.).clamp(0., 2.5);
    }
    if deep {
        return 0.;
    }
    ((0.07 - sc.density) * 180.).clamp(0., 1.5) * ((0.54 - sc.variation) * 18.).clamp(0., 1.)
}

// Positive Werte reservieren mehr Bits. Bei schwankenden Paketgrößen und
// geringer Datenmenge für die Bewegung sparsamer starten. Bei besonders
// ungleichmäßigen Szenen den Einfluss begrenzen. Nur eine Startschätzung.
fn h264_reserve(density: f64, motion: f64, variation: f64, detailed: bool) -> f64 {
    let detail = ((density - 0.25) * 55.).clamp(0., 3.25);
    let slow = if detailed {
        ((density - 0.20) * 38.).clamp(0., 3.5)
    } else {
        0.
    };
    let deficit = 0.19 + motion * 0.047 - density;
    let confidence = (1. - (variation - 0.33).max(0.) * 20.).clamp(0.35, 1.);
    let light = (deficit * 48.).clamp(0., 3.)
        * ((variation - 0.28) * 20.).clamp(0., 1.)
        * motion.clamp(0., 1.)
        * ((density - 0.14) * 20.).clamp(0., 1.)
        * confidence;
    let steady = ((0.30 - variation) * 20.).clamp(0., 1.)
        * (motion - 2.).clamp(0., 1.)
        * ((0.30 - density) * 25.).clamp(0., 1.);
    detail.max(slow) * ((3. - motion) * 2.).clamp(0., 1.) + steady - light
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b3_keeps_sparse_sources_and_custom_lookahead_on_the_old_profile() {
        assert!(use_b3(0.0, 32));
        assert!(!use_b3(0.35, 32));
        assert!(!use_b3(0.0, 16));
        assert_eq!(b3_offset(1.0), 1.25);
        assert_eq!(b3_offset(3.0), 1.0);
    }

    #[test]
    fn av1_small_packets_adjust_the_starting_guess() {
        let mut sc = Scene {
            index: 0,
            range: (0, 120),
            mean: 1.5,
            peak: 2.8,
            density: 0.04,
            variation: 1.3,
            small_fraction: 0.5,
        };
        assert_eq!(av1_offset(&sc, false), 5.);
        sc.small_fraction = 0.1;
        assert_eq!(av1_offset(&sc, false), 0.);
        sc.variation = 0.3;
        assert_eq!(av1_offset(&sc, false), 1.5);
        assert_eq!(av1_offset(&sc, true), 0.);
    }

    #[test]
    fn h264_estimate_accounts_for_detail_and_motion() {
        assert!(h264_reserve(0.32, 2., 0.3, false) > 2.);
        assert!(h264_reserve(0.24, 1., 0.35, true) > 0.);
        assert!(h264_reserve(0.30, 3.75, 0.33, false) < 0.);
        assert_eq!(h264_reserve(0.05, 0.2, 0.5, false), 0.);
        assert_eq!(h264_reserve(0.45, 4., 0.3, false), 0.);
    }

    fn sample() -> Sample {
        Sample {
            group: "av1:p5".into(),
            features: [0.2, 0.5, 0.8, 0.1, 1.],
            target: 93.,
            cq: 37.,
            slope: 1.,
        }
    }

    #[test]
    fn windows_follow_timestamps_and_include_short_scenes() {
        assert_eq!(weakest(&[98., 90.], &[0., 0.15], 0.3), 94.);
        assert_eq!(
            weakest(&[98., 88., 82., 99.], &[0., 0.5, 1.2, 1.5], 1.9),
            85.
        );
        assert_eq!(weakest(&[95.], &[4.], 4.01), 95.);
    }

    #[test]
    fn learns_without_duplicating_rounded_features() {
        let mut m = Model::default();
        let mut s = sample();
        assert_eq!(m.estimate(&s), (37., 1., false));
        m.learn(s.clone());
        s.features[2] += 1e-14;
        s.cq = 35.;
        assert_eq!(m.estimate(&s), (37., 1., true));
        m.learn(s.clone());
        assert_eq!(m.samples.len(), 1);
        assert_eq!(m.estimate(&s), (35., 1., true));
    }

    #[test]
    fn separate_profiles_and_interpolate_nearby_scenes() {
        let mut m = Model::default();
        m.learn(sample());
        let mut s = sample();
        s.features[0] += 0.12;
        s.cq = 38.;
        let (guess, _, exact) = m.estimate(&s);
        assert!(!exact && guess < 38. && guess > 37.);
        s.group = "av1:p7".into();
        assert_eq!(m.estimate(&s), (38., 1., false));
    }
}
