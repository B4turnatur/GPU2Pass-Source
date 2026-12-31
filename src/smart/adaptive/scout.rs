// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Vorläufiger Start aus kurzen AV1-Bildgruppen. Die vollständige Analyse
//! entscheidet wie bisher über die tatsächlichen Szenen und Qualitätsstufen.
use super::*;

type Measurement = (u64, (f64, f64, f64, f64));

pub(super) struct Pending {
    range: (usize, usize),
    preset: String,
    cq: f64,
    pub(super) model: Model,
    rx: mpsc::Receiver<Result<Measurement, String>>,
}

impl Pending {
    pub(super) fn make(
        sc: &Scene,
        preset: String,
        cq: f64,
        model: Model,
    ) -> (Self, mpsc::Sender<Result<Measurement, String>>) {
        let (tx, rx) = mpsc::channel();
        (
            Self {
                range: sc.range,
                preset,
                cq,
                model,
                rx,
            },
            tx,
        )
    }

    pub(super) fn same_range(&self, sc: &Scene) -> bool {
        self.range == sc.range
    }

    pub(super) fn confirm(self, sc: &Scene, preset: &str, cq: f64) -> Option<Measurement> {
        // Auch bei einer abweichenden CQ erst auf den Schreiber warten.
        let result = self.rx.recv().ok()?.ok()?;
        (self.range == sc.range && self.preset == preset && self.cq == cq).then_some(result)
    }
}

// Empfindlichere Schnitterkennung erhöht die Kosten einer Fehlprognose.
// Eigene Schnittparameter verwenden weiter den durchgehenden Scan.
fn standard_scan(min: f64, max: f64, threshold: f64) -> bool {
    min == 2. && max == 10. && threshold == 8.
}

impl Smart<'_> {
    pub(super) fn scout(&self, packets: &[Packet], csum: &[u64]) -> Vec<Scene> {
        let cfg = &self.env.job.smart;
        let empty = Vec::new();
        if packets.is_empty()
            || self.native.is_none()
            || self.env.info.codec != "av1"
            || self.env.job.video.ten_bit
            || !standard_scan(cfg.min_scene, cfg.max_scene, cfg.scene_threshold)
            || self.env.job.video.lookahead != 32
            || std::env::var_os("G2P_SCOUT").is_some_and(|s| s == "0")
            || self.a0 != 0
            || self.b0 != packets.len()
            || self.gpu.total < 3
            || self.t(self.b0) - self.t(0) < 3. * cfg.max_scene
            || !packets[0].key
            || self
                .work
                .read_dir()
                .map_or(true, |mut d| d.next().is_some())
        {
            return empty;
        }
        let n = self
            .pts
            .partition_point(|&p| p < self.t(0) + 2. * cfg.max_scene);
        let mut keys: Vec<_> = (0..n).filter(|&i| packets[i].key).collect();
        if !(15..=140).contains(&keys.len()) {
            return empty;
        }
        keys.push(n);
        let mut sizes: Vec<_> = packets[..n]
            .iter()
            .filter(|p| !p.key)
            .map(|p| p.size)
            .collect();
        if sizes.is_empty() || sizes.iter().any(|&v| v < 100) {
            return empty;
        }
        sizes.sort_unstable();
        let limit = sizes[sizes.len() * 99 / 100];
        let mut map = Vec::new();
        let mut drops = Vec::new();
        for (k, g) in keys.windows(2).enumerate() {
            let (a, b) = (g[0], g[1]);
            // Gleichmäßige Stichprobe für die Bewegung. Große Zwischenbilder
            // zusätzlich bis zum verdächtigen Paket ab dem Keyframe dekodieren.
            // Bei einem frühen Kandidaten auch die vorige Gruppe behalten.
            let sample = k % 5 == 4;
            let end = if sample || (b + 1 < n && packets[b + 1].size >= limit) {
                b
            } else {
                (a + 1..b)
                    .rev()
                    .find(|&i| packets[i].size >= limit)
                    .map_or(a, |i| i + 1)
            };
            if end < b {
                drops.push(format!("between(n,{end},{})", b - 1));
            }
            map.extend((a..end).map(|i| (i, sample && i > a)));
        }
        if map.len() > n / 2 {
            return empty;
        }
        drops.push(format!("gte(n,{n})"));
        let src = self.work.join("probe.mkv");
        let ctx = Some(self.env.ctx);
        let mut c = ff::cmd(&self.env.tools.ffmpeg);
        c.args([
            "-v",
            "error",
            "-y",
            "-t",
            &format!("{:.6}", self.t(n) - self.t0 + 0.1),
            "-i",
        ])
        .arg(&self.env.src)
        .args([
            "-map",
            "0:v:0",
            "-c",
            "copy",
            "-bsf:v",
            &format!("noise=drop='{}'", drops.join("+")),
        ])
        .arg(&src);
        if ff::run(ctx, c).is_err() {
            let _ = std::fs::remove_file(src);
            return empty;
        }
        let mut c = ff::cmd(&self.env.tools.ffmpeg);
        let filter = format!(
            "scale_cuda=480:-2:format=nv12,hwdownload,format=nv12,scdet=t={},metadata=mode=print:file=-",
            cfg.scene_threshold
        );
        c.args([
            "-v",
            "error",
            "-hwaccel",
            "cuda",
            "-hwaccel_output_format",
            "cuda",
            "-i",
        ])
        .arg(&src)
        .args([
            "-vf",
            &filter,
            "-fps_mode",
            "passthrough",
            "-f",
            "null",
            "-",
        ]);
        let mut cut = None;
        let mut mv = Vec::new();
        let ok = ff::run_lines(ctx, c, |s| {
            if let Some(v) = s
                .strip_prefix("lavfi.scd.mafd=")
                .and_then(|v| v.parse::<f64>().ok())
            {
                mv.push(v);
            }
            if s.starts_with("lavfi.scd.time=")
                && cut.is_none()
                && mv.len() >= 3
                && mv.len() <= map.len()
            {
                let i = map[mv.len() - 1].0;
                // scdet vergleicht zwei Differenzen. Über Lücken hinweg sind sie ungültig.
                if i == map[mv.len() - 3].0 + 2 && self.t(i) - self.t(0) >= cfg.min_scene {
                    cut = Some(i);
                }
            }
        })
        .is_ok();
        let _ = std::fs::remove_file(src);
        if !ok || mv.len() != map.len() {
            return empty;
        }
        let Some(end) = cut else {
            return empty;
        };
        if self.t(end) - self.t(0) <= cfg.max_scene || self.t(self.b0) - self.t(end) < cfg.min_scene
        {
            return empty;
        }
        let parts = 2;
        let mut out = Vec::new();
        for k in 0..parts {
            let (a, b) = (
                (k * end + parts / 2) / parts,
                ((k + 1) * end + parts / 2) / parts,
            );
            let v: Vec<_> = map
                .iter()
                .zip(&mv)
                .filter_map(|(&(i, yes), &m)| (yes && i > a && i < b).then_some(m))
                .collect();
            if v.len() < 60 {
                return empty;
            }
            out.push(self.describe(csum, k, a, b, v));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn confirm(range: (usize, usize), preset: &str, cq: f64) -> bool {
        let mut scene = Scene {
            index: 0,
            range: (0, 600),
            mean: 1.,
            peak: 2.,
            density: 0.1,
            variation: 0.2,
            small_fraction: 0.,
        };
        let (plan, reply) = Pending::make(&scene, "p2-la1-b3".into(), 40.25, Model::default());
        reply.send(Ok((1024, (94., 80., 90., 91.)))).unwrap();
        scene.range = range;
        plan.confirm(&scene, preset, cq).is_some()
    }
    #[test]
    fn custom_scene_parameters_keep_the_normal_scan() {
        assert!(standard_scan(2., 10., 8.));
        assert!(!standard_scan(2., 10., 4.));
        assert!(!standard_scan(2., 8., 8.));
        assert!(!standard_scan(1., 10., 8.));
    }
    #[test]
    fn accept_only_identical_full_plan() {
        assert!(confirm((0, 600), "p2-la1-b3", 40.25));
        assert!(!confirm((0, 601), "p2-la1-b3", 40.25));
        assert!(!confirm((0, 600), "p2-la2", 40.25));
        assert!(!confirm((0, 600), "p2-la1-b3", 40.0));
    }
}
