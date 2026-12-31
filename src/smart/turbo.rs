// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Turbo (3.0): ein einziger Durchgang statt Szenensuche + Proben + Nachbessern.
//! Das Video wird in gleich lange Stücke geteilt, neun davon laufen gleichzeitig (3 Prozesse g2pnv zu je 3 Aufträgen).
//! g2pnv misst jedes fertige Bild sofort mit VMAF und stellt die Qualitätsstufe des laufenden Encoders nach.
//! Nur Stücke, die das Ziel trotzdem verfehlen, werden noch einmal mit höherem Ziel encodiert.
//! Jeder Fehler führt zurück auf den Ablauf von Smart 2.5.
use super::adaptive::Outcome;
use super::werk::{self, Anteil, Bedarf, PROCS, TOT};
use super::*;
use crate::jobs::Job;

const JOBS: usize = 3; // Aufträge je Prozess
/// Grafikspeicher in GiB: je Prozess, je Auftrag und je Auftrag und Million Bildpunkte. VRAM_SPARE bleibt für Windows frei.
const VRAM_PROC: f64 = 0.22;
const VRAM_JOB: f64 = 0.2;
const VRAM_PIXEL: f64 = 0.165;
/// So viel mehr Grafikspeicher je Bild braucht 10 Bit. Die Bildprüfung rechnet auch dann in 8 Bit (gemessen: 1,4 bei 4K, 1,6 bei 1440p).
const ZEHN: f64 = 1.7;
const VRAM_SPARE: f64 = 0.5;
/// Größte Kantenlänge, die NVDEC und NVENC annehmen (8K).
const MOST: u32 = 8192;
/// Mehr Bildpunkte als das gilt als 4K.
const UHD: f64 = 5.0e6;
/// Bis zu so vielen Bildpunkten je Sekunde (bei zehnfacher Geschwindigkeit) reicht der Encoder für P2, darüber P1.
const P2_LIMIT: f64 = 2.3e9;
/// Zwischen dieser Grenze und P2_LIMIT ist P2 allein knapp zu langsam: jedes dritte Stück läuft mit P1.
const P2_ONLY: f64 = 2.0e9;
/// HEVC und H.264: bis hierhin (z. B. 1080p60) P2, darüber P1. P4 wäre 3–8 % kleiner, schafft aber nur 6–8×.
const P2_LIMIT_HEVC: f64 = 1.3e9;
/// Ab hier reicht der Video-Dekoder der Karte allein nicht: je Prozess ein Auftrag dekodiert auf der CPU.
const CPU_DECODE_FROM: f64 = 2.0e9;
/// Feste Größe: höchstens so viele Runden, und mit dieser Qualität geht es los, wenn nichts vorgegeben ist.
const RUNDEN: usize = 5;
const ANFANG: f64 = 88.0;

/// Werte des Reglers in g2pnv, abgestimmt auf Spiel- und Naturaufnahmen bei Ziel 90, 93 und 95 in allen drei Formaten.
/// `delay`/`wait`: wie schnell er vom Ergebnis erfährt · `cap`: ruhige Bilder zählen höchstens so viel über dem Ziel · `carry`: so viel
/// höher zielt er, um Rückstand aufzuholen · `again`: so oft darf ein Stück mit falscher Startstufe gleich neu beginnen.
const REGLER: [(&str, f64); 7] = [("dip", 0.0), ("win_fast", 10.0), ("wait", 3.0), ("delay", 5.0), ("cap", 3.0), ("carry", 2.0), ("again", 2.0)];

/// SSIMULACRA 2 und CVVDP vergleichen nur jedes dritte Bild, CVVDP bei sehr vielen Bildern je Sekunde noch weniger (bewertet wird immer eine
/// Viertelsekunde). Der Abstand muss ungerade sein: NVENC macht jedes zweite und vierte Bild besser, bei geradem Abstand liegt die Note
/// daneben, bei SSIMULACRA 2 um bis zu elf Punkte.
pub(super) fn abstand(art: Messart, fps: f64) -> usize {
    match art {
        Messart::Cvvdp if fps > 130.0 => 7,
        Messart::Cvvdp if fps > 75.0 => 5,
        _ => 3,
    }
}

/// Kann der Turbo dieses Video so messen? Sonst misst er mit VMAF.
pub(super) fn misst(art: Messart, hdr: bool, fps: f64) -> bool {
    match art {
        Messart::Ssimu2 => !hdr,
        Messart::Cvvdp => fps <= 245.0, // Zeiten in MKV sind auf Millisekunden gerundet
    }
}

/// Punkte je Stufe und Stufe für die übliche Note (gemessen an fünf Clips, Spiele reagieren stärker als Filme)
fn werte(art: Messart, codec: &str) -> (f64, f64) {
    match (art, codec) {
        (Messart::Ssimu2, "hevc") => (2.5, 32.0),
        (Messart::Ssimu2, "h264") => (2.7, 31.0),
        (Messart::Ssimu2, _) => (2.0, 39.5),
        (Messart::Cvvdp, "hevc") => (0.05, 32.0),
        (Messart::Cvvdp, "h264") => (0.058, 32.0),
        (Messart::Cvvdp, _) => (0.038, 40.0),
    }
}

/// Übliche Note, wenn der Auftrag keine nennt. Bei CVVDP sind die Dateien damit ungefähr so groß wie mit VMAF 93, und zwar bei Spielen
/// und Filmen: Fünf Clips in drei Formaten kamen mit VMAF 93 alle auf 9,61 bis 9,70. Der Regler
/// landet etwas über dem Ziel, deshalb 9,55.
fn ueblich(art: Messart) -> f64 {
    if art == Messart::Cvvdp { 9.55 } else { 60.0 }
}

pub(super) fn skala(art: Messart, codec: &str, ziel: f64) -> super::Skala {
    let ziel = match art {
        _ if ziel <= 0.0 || ziel.is_nan() => ueblich(art),
        Messart::Ssimu2 => ziel.clamp(30.0, 95.0),
        Messart::Cvvdp => ziel.clamp(8.0, 9.95),
    };
    super::Skala { art, ziel, punkt: werte(art, codec).0 / Format::of(codec, 1.0, 1.0).slope }
}

/// CVVDP rechnet mit einem Bildschirm aus doppelter Bildhöhe Abstand. Bildpunkte je Grad wie bei „standard_fhd“ und „standard_4k“ der
/// Vorlage, dazwischen anteilig. Es zählt die kürzere Kante, ein Hochkantvideo mit 1080×1920 ist kein 4K.
fn je_grad(w: u32, h: u32) -> f64 {
    37.843 + (75.402 - 37.843) * ((w.min(h) as f64 - 1080.0) / 1080.0).clamp(0.0, 1.0)
}

/// Ruhige Stellen bevorzugen: Je Verdopplung der Bewegung darf ein Bild so viele VMAF-Punkte schwächer sein, je Halbierung muss es besser
/// sein, höchstens so viele. Im ersten Blindtest gewann es 17 zu 0 gegen gleichmäßige Qualität, mit neuen
/// Clips war kein Vorteil zu sehen. Deshalb nur ein Schalter.
const RUHE: (f64, f64) = (4.0, 7.0);
/// Mehr VMAF als das wird nie verlangt, stehende Bilder verschlängen sonst beliebig viele Daten. Mit 97 wurde ein Clip 26 % größer.
const RUHE_DECKEL: f64 = 96.0;
/// So viel weniger als aus der Bewegung gerechnet darf das Ziel im Schnitt steigen, damit die Dateien so groß bleiben wie ohne (gemessen).
const RUHE_ABZUG: f64 = 0.8;

/// Was die Bewegung im Schnitt ausmacht. Eine Stelle mit viel Abzug kostet mehr Daten, als eine mit gleich viel Zuschlag spart, deshalb nicht
/// der einfache Mittelwert: Ein VMAF-Punkt sind rund 10 % Daten.
fn ausgleich(zuschlaege: &[f64]) -> f64 {
    let n = zuschlaege.len().max(1) as f64;
    -10.0 * (zuschlaege.iter().map(|b| (-0.1 * b).exp()).sum::<f64>() / n).ln() - RUHE_ABZUG
}

/// Was sich je Ausgabeformat unterscheidet.
struct Format {
    /// VMAF-Verlust je Stufe rund um das Ziel (gemessen)
    slope: f64,
    /// Startstufe für Ziel 93 (gemessen, 4K verträgt mehr; zu niedrig verschenkt am Anfang jedes Stücks Bits) und größte erlaubte Stufe
    start: f64,
    top: f64,
    /// Level wie in nvEncodeAPI.h (0 = automatisch), HEVC-Tier, Obergrenze der Bitrate (bit/s)
    level: u32,
    tier: u32,
    maxrate: f64,
    /// So viel schwächer (VMAF) sind die ersten Bilder eines Stücks von Natur aus. Der Regler nimmt sie nicht als Maß, sonst wird die Datei
    /// bei kurzen, ruhigen Videos bis zu ein Fünftel größer
    ease: f64,
    /// drei B-Bilder: bei AV1 kleiner, bei HEVC und H.264 nur langsamer
    b3: bool,
}

impl Format {
    /// `rate` = Bildpunkte je Sekunde. H.264/HEVC bekommen ein festes, möglichst kleines Level: Bei „automatisch“ leitet NVENC
    /// es aus der hohen Obergrenze ab (6.1/6.2) und viele Fernseher und Handys spielen die Datei dann nicht.
    fn of(codec: &str, pixels: f64, rate: f64) -> Format {
        let uhd = pixels > UHD;
        match codec {
            "hevc" => {
                let (level, maxrate) = match () {
                    _ if pixels <= 8_912_896.0 && rate <= 534_773_760.0 => (153, 160e6), // 5.1
                    _ if pixels <= 8_912_896.0 && rate <= 1_069_547_520.0 => (156, 240e6), // 5.2
                    _ => (0, 800e6),
                };
                Format { slope: 1.5, start: if uhd { 34.0 } else { 30.0 }, top: 45.0, level, tier: 1, maxrate, ease: 3.0, b3: false }
            }
            "h264" => {
                let blocks = rate / 256.0 * 1.01; // Makroblöcke je Sekunde, 1080 wird auf 1088 aufgerundet
                let (level, maxrate) = match () {
                    _ if pixels <= 2_228_224.0 && blocks <= 522_240.0 => (42, 62.5e6), // 4.2: bis 1080p60
                    _ if pixels <= 9_437_184.0 && blocks <= 983_040.0 => (51, 300e6),
                    _ if pixels <= 9_437_184.0 && blocks <= 2_073_600.0 => (52, 300e6),
                    _ => (0, 800e6),
                };
                Format { slope: 1.7, start: if uhd { 33.0 } else { 29.0 }, top: 45.0, level, tier: 0, maxrate, ease: 3.0, b3: false }
            }
            _ => Format { slope: 0.9, start: if uhd { 42.0 } else { 39.0 }, top: 50.0, level: 0, tier: 0, maxrate: 1e9, ease: 1.0, b3: true },
        }
    }
}

/// Höchste Stufe bei fester Größe. Bei wenig Platz muss der Encoder weiter herunter als bei einer Zielqualität.
fn hoechste(codec: &str) -> f64 {
    if codec == "av1" { 60.0 } else { 51.0 }
}

/// Passen Ziel und Encoder-Einstellungen zum Turbo? (unabhängig von der Quelle) Sonst der Grund.
fn wanted(j: &Job) -> Result<(), &'static str> {
    match () {
        _ if !matches!(j.smart.target.as_str(), "vmaf" | "size") => Err("er kann nur auf eine Qualität (VMAF) oder eine Größe in MB zielen"),
        _ if j.smart.rc == "qp" => Err("fester Quantisierer (QP) ist eingestellt"),
        _ if j.video.tune != "hq" => Err("die Encoder-Abstimmung steht nicht auf „hq“"),
        _ if !j.video.extra.trim().is_empty() => Err("eigene Encoder-Angaben sind eingetragen"),
        _ if j.smart.measure == "cpu" => Err("die Messung ist auf die CPU gestellt"),
        _ if j.video.codec == "av1" && j.smart.target == "vmaf" && !adaptive::enabled(j) => Err("bei AV1 muss die Automatik eingeschaltet sein"),
        _ => Ok(()),
    }
}

/// Geht der Turbo mit dieser Quelle? Sonst der Grund (fürs Protokoll).
pub(super) fn check(env: &Env, shape: &Shape) -> Result<(), String> {
    let (j, i) = (env.job, env.info);
    wanted(j)?;
    if !env.tools.vmaf_cuda {
        return Err("dieses ffmpeg kann nicht auf der Grafikkarte messen".into());
    }
    if i.width.max(i.height) > MOST || shape.w.max(shape.h) > MOST {
        return Err(format!("das Bild hat mehr als {MOST} Bildpunkte Kantenlänge"));
    }
    if j.video.codec == "h264" && (shape.w > 4096 || shape.h > 4096) {
        return Err("H.264 geht nur bis 4096 Bildpunkte Kantenlänge".into());
    }
    Ok(())
}

/// Diese Quellen liest der Dekoder der Karte nicht, die CPU dekodiert.
pub(super) fn needs_cpu(codec: &str, pix_fmt: &str, w: u32, h: u32) -> bool {
    let full = pix_fmt.contains("420");
    match codec {
        "hevc" => w.min(h) < 144 || !pix_fmt.starts_with("yuv"),
        "h264" => pix_fmt.contains("444") || pix_fmt.contains("gray") || w.min(h) < 64 || w.max(h) > 4096,
        "av1" | "vp9" => !full || w.min(h) < 144,
        _ => true,
    }
}

/// Kein Platz auf der Karte: alle Encoder-Sitzungen belegt oder Grafikspeicher voll?
pub(super) fn crowded(e: &str) -> bool {
    e.contains("nvEncOpenEncodeSessionEx") || (e.starts_with("CUDA cuMem") && e.ends_with("= 2")) || (e.starts_with("NVENC") && e.contains(" = 10"))
}

/// Wie viel Grafikspeicher (GiB) so viele Prozesse mit so vielen Aufträgen brauchen (gemessen).
/// `weight` = Bildpunkte je Bild, bei 10 Bit mal `ZEHN`. `mehr` = was ein Auftrag zusätzlich braucht, siehe `fenster`.
fn vram(procs: usize, jobs: usize, weight: f64, mehr: f64) -> f64 {
    procs as f64 * (VRAM_PROC + jobs as f64 * (VRAM_JOB + VRAM_PIXEL * weight / 1e6 + mehr))
}

/// Mehrbedarf je Auftrag (GiB), wenn CVVDP statt VMAF misst: Es hebt Quelle und Ergebnis der letzten Viertelsekunde auf, dafür fällt der
/// Speicher von VMAF weg. Gemessen: 0,24 bei 1440p60 und 0,55 bei 4K60 in 10 Bit, 0,04 und 0,10 in 8 Bit.
fn fenster(pixels: f64, ten: bool, fps: f64) -> f64 {
    let bilder = (0.125 * fps - 0.005).ceil() * 2.0 + 1.0;
    (bilder * 2.0 * 1.5 * pixels * if ten { 2.0 } else { 1.0 } / 1024f64.powi(3) - 0.028 * pixels / 1e6).max(0.0)
}

/// Womit der Turbo rechnen darf (frei, gesamt). Untätige Programme lagert Windows aus, deshalb mindestens die halbe Karte.
fn usable((free, total): (f64, f64)) -> f64 {
    free.max(total / 2.0)
}

/// Prozesse und Aufträge je Prozess. Passt nicht alles in den freien Grafikspeicher, laufen weniger gleichzeitig:
/// Weicht der Treiber in den Arbeitsspeicher aus, wird alles um ein Vielfaches langsamer.
fn places(weight: f64, mehr: f64, free: Option<f64>) -> (usize, usize) {
    let most = if weight > 2.4 * UHD { 1 } else if weight > UHD { 2 } else { JOBS };
    let Some(free) = free else { return (PROCS, most) };
    let mut all: Vec<(usize, usize)> = (1..=PROCS).flat_map(|p| (1..=most).map(move |j| (p, j))).collect();
    all.sort_by_key(|&(p, j)| std::cmp::Reverse((p * j, p))); // viele Stücke zuerst, bei gleich vielen lieber mehr Prozesse
    all.into_iter().find(|&(p, j)| vram(p, j, weight, mehr) <= free - VRAM_SPARE).unwrap_or((1, 1))
}

/// Liegt es an der Karte selbst? Dann hilft auch ein zweiter Versuch nicht.
pub(super) fn lasting(e: &str) -> bool {
    source_fault(e) || ["driver too old", "cannot output reconstructed frames", "gehört zu einer älteren Version"].iter().any(|k| e.contains(k))
}

/// Liegt es an der Quelle? Dann hilft es, sie vorher herzurichten (quelle.rs).
pub(super) fn source_fault(e: &str) -> bool {
    ["too many damaged pictures", "range start not found", "source ended early", "unsupported pixel format", "no decoder"].iter().any(|k| e.contains(k))
        || matches!(e, "decode" | "seek" | "stream info" | "no video" | "decoder open" | "download" | "upload" | "crop/scale")
        || e.starts_with("open ")
        || e.starts_with("filter ")
}

/// Fehlertexte von g2pnv verständlich machen.
pub(super) fn plain(e: &str) -> String {
    let known = [
        ("(os error 32)", "ein anderes Programm hält eine Zwischendatei fest, z. B. ein Virenscanner oder Cloud-Abgleich"),
        ("nvEncOpenEncodeSessionEx", "alle Encoder-Plätze der Grafikkarte sind belegt, z. B. durch OBS oder eine laufende Aufnahme"),
        ("CUDA cuMem", "der Grafikspeicher ist voll"),
        (" = 10", "der Grafikspeicher ist voll"),
        ("too many damaged pictures", "zu viele defekte Bilder in der Quelle"),
        ("range start not found", "der Anfang eines Stücks ließ sich in der Quelle nicht finden"),
        ("source ended early", "die Quelle endet früher als angegeben"),
        ("unsupported pixel format", "dieses Farbformat kann die Karte nicht verarbeiten"),
        ("driver too old", "der NVIDIA-Treiber ist zu alt"),
        ("cannot output reconstructed frames", "die Grafikkarte gibt das fertige Bild nicht zum Prüfen heraus"),
    ];
    match known.iter().find(|(k, _)| e.contains(k)) {
        Some((_, de)) => format!("{de}; {}", ff::last_line(e)),
        None if e == "decode" || e == "no decoder" => "die Quelle ließ sich nicht dekodieren".into(),
        None => ff::last_line(e),
    }
}

/// Offene Stücke. Fehlt der Karte ein Encoder-Platz, gibt ein Arbeiter sein Stück zurück und versucht es etwas später wieder.
struct Queue {
    next: usize,
    again: Vec<usize>,
}

/// Plan für den nächsten Versuch: Aus Bildwerten und benutzten Stufen des letzten Versuchs ergibt sich für jeden Block von
/// 8 Bildern die passende Stufe. So bekommen nur die schwachen Stellen mehr Bits, und zwar rechtzeitig vor dem Schnitt.
/// Schreibweise wie in g2pnv: "ab Bild:Stufe", z. B. "0:36.50 48:31.00".
fn plan_from(scores: &[f64], used: &str, target: f64, slope: f64, (lo, hi): (f64, f64)) -> String {
    const BLOCK: usize = 8;
    let mut cq = vec![36.0; scores.len()];
    for part in used.split(' ') {
        if let Some((k, q)) = part.split_once(':').and_then(|(k, q)| Some((k.parse::<usize>().ok()?, q.parse::<f64>().ok()?))) {
            cq[k.min(scores.len())..].fill(q);
        }
    }
    let need: Vec<f64> = scores
        .chunks(BLOCK)
        .zip(cq.chunks(BLOCK))
        .map(|(s, q)| {
            let n = s.len() as f64;
            let (s, q) = (s.iter().sum::<f64>() / n, q.iter().sum::<f64>() / n);
            (q + ((s - target) / slope).clamp(-12.0, 5.0)).clamp(lo, hi)
        })
        .collect();
    let mut out = String::new();
    let mut last = f64::NAN;
    for i in 0..need.len() {
        // schwacher Nachbar zählt mit: der Schnitt liegt selten genau auf der Blockgrenze
        let near = need[i.saturating_sub(1)..(i + 2).min(need.len())].iter().copied().fold(f64::MAX, f64::min);
        let q = ((need[i] + near) / 2.0 * 4.0).round() / 4.0;
        if last.is_nan() || (q - last).abs() >= 0.5 {
            out += &format!("{}{}:{q:.2}", if i > 0 { " " } else { "" }, i * BLOCK);
            last = q;
        }
    }
    out
}

/// Eine Runde bei fester Größe: nur diese Stücke, jedes mit seinem Ziel. Ohne Runde läuft der ganze Film auf `Smart::goal`.
pub(super) struct Runde {
    stuecke: Vec<Aufgabe>,
    /// Bereich der Fortschrittsanzeige: Anfang und Breite
    anzeige: (f64, f64),
}

struct Aufgabe {
    /// Nummer im Film, danach heißt die Datei
    nr: usize,
    bilder: (usize, usize),
    ziel: f64,
    stufe: f64,
}

/// Worauf der Regler zielt. Verlangt ist am Ende `ziel - spiel` im Schnitt des Stücks. Ein langes Stück gleicht einen schwachen Anfang
/// leicht aus und braucht kaum Reserve, ein kurzes schon. Verfehlt es das Ziel, läuft es ein zweites Mal, und das kostet viel mehr Zeit.
fn angepeilt(ziel: f64, spiel: f64, bilder: usize) -> f64 {
    ziel - spiel + (45.0 / bilder.max(1) as f64).clamp(0.1, 0.4)
}

/// Schon gestartete Hilfsprozesse. CUDA braucht eine Weile zum Hochfahren, das läuft so neben dem Lesen der Datei.
pub struct Warm(Anteil);

impl Warm {
    pub fn start(tools: &ff::Tools, ctx: &ff::Ctx, job: &Job, src: &Path) -> Option<Self> {
        if job.mode != "smart" || !job.smart.turbo || wanted(job).is_err() || !tools.vmaf_cuda {
            return None;
        }
        let w = Anteil::nimm(&ff::native_exe(tools)?).ok()?;
        w.anmelden(ctx.rang());
        werk::kennenlernen(&w, src);
        Some(Warm(w))
    }
}

/// Liegt es nur an diesem einen Auftrag? Dann laufen die Helfer für die anderen weiter.
fn nur_hier(e: &str) -> bool {
    [TOO_BIG, CANCELLED, budget::ZU_KLEIN, "stopped"].contains(&e) || source_fault(e) || e.starts_with("Stück ")
}

impl Smart<'_> {
    /// Wo Bild `k` liegt: Datei, Zeit darin, Anfang der Datei, ist es ihr erstes?
    fn herkunft(&self, k: usize) -> (&Path, f64, f64, bool) {
        (&self.env.src, self.pts[k], self.t0, k == 0)
    }

    /// Wie viel Bewegung steckt im Video? Kurze Blicke an Schlüsselbildern, übers Video verteilt und auf die Helfer aufgeteilt (rund 0,15 s).
    /// 200 Bilder an zwölf Stellen lagen bei fünf Clips höchstens 0,9 Punkte neben dem ganzen Video. Lange Filme bekommen mehr Stellen.
    fn bewegung(&self, werk: &werk::Werk, bedarf: Bedarf, packets: &[Packet], sw_threads: usize, halt: impl Fn() -> bool + Sync) -> Result<f64, String> {
        let (a, b) = (self.a0, self.b0);
        let mut keys: Vec<usize> = (a..b).filter(|&i| packets[i].key).collect();
        if keys.is_empty() {
            keys.push(a);
        }
        let n = (12 + ((b - a) as f64 * self.fdur / 120.0) as usize).min(36).min(keys.len());
        let mut wo: Vec<usize> = (0..n)
            .map(|i| {
                let mitte = a + (b - a) * (2 * i + 1) / (2 * n);
                keys[keys.partition_point(|&k| k <= mitte).saturating_sub(1)]
            })
            .collect();
        wo.dedup();
        let bilder = (if wo.len() < 4 { 400 } else { 200 } / wo.len()).max(16);
        let (pkt, deckel) = RUHE;
        let teile: Vec<Vec<usize>> = (0..bedarf.procs.min(wo.len())).map(|t| wo.iter().copied().skip(t).step_by(bedarf.procs).collect()).collect();
        let eins = |teil: &Vec<usize>| -> Result<Vec<f64>, String> {
            let mut alle = Vec::new();
            let mut i = 0;
            while i < teil.len() {
                let src = self.herkunft(teil[i]).0; // im Editor kann jede Stelle aus einer anderen Datei kommen
                let bis = teil[i..].iter().position(|&k| self.herkunft(k).0 != src).map_or(teil.len(), |d| i + d);
                let at: Vec<String> = teil[i..bis].iter().map(|&k| format!("{:.4}", self.herkunft(k).1 + self.fdur / 2.0)).collect();
                let Some(platz) = werk.platz(Bedarf { voraus: false, cpu: false, ..bedarf }, || !halt())? else { return Err(CANCELLED.into()) };
                let id = werk::nummer();
                let r = platz.run(id, &json!({"id": id, "op": "motion", "src": src, "at": at.join(" "), "frames": bilder, "fdur": self.fdur, "calm": pkt, "calm_max": deckel, "sw_threads": sw_threads, "lace": self.lace}), &halt, |_| {})?;
                alle.extend(r["bonus"].as_array().into_iter().flatten().filter_map(Value::as_f64));
                i = bis;
            }
            Ok(alle)
        };
        let v: Vec<Result<Vec<f64>, String>> = std::thread::scope(|s| teile.iter().map(|t| s.spawn(|| eins(t))).collect::<Vec<_>>().into_iter().map(|h| h.join().unwrap()).collect());
        let mut alle = Vec::new();
        for r in v {
            alle.extend(r?);
        }
        if alle.is_empty() { Err("no pictures".into()) } else { Ok(ausgleich(&alle)) }
    }

    /// Gleich lange Stücke, geschnitten an Keyframes der Quelle (dann muss beim Sprung nichts umsonst dekodiert werden).
    /// `kurz` = kürzestes Stück in Sekunden. Jedes Stück beginnt mit einem Schlüsselbild, und die sind teuer.
    fn turbo_chunks(&self, packets: &[Packet], slots: usize, kurz: f64) -> Vec<(usize, usize)> {
        let (a, b) = (self.a0, self.b0);
        let n = b - a;
        let sec = |s: f64| ((s / self.fdur) as usize).max(1);
        // mindestens 2 s, sonst 6 s (kurze Videos: genau ein Stück je Platz), bei langen Videos bis 15 s
        let len = (n / (3 * slots)).clamp(sec(6.0), sec(15.0));
        // volle Runden: sonst stehen am Ende Plätze leer, während die letzten Stücke laufen
        let count = (n / len).div_ceil(slots).max(1).saturating_mul(slots).min((n / sec(kurz)).max(1));
        let mut cuts = vec![a];
        for k in 1..count {
            let want = a + n * k / count;
            let reach = n / count / 2;
            let cut = (0..=reach)
                .flat_map(|d| [want + d, want.saturating_sub(d)])
                .find(|&x| x > a && x < b && packets[x].key)
                .unwrap_or(want);
            if cut > *cuts.last().unwrap() + 1 && cut + 1 < b {
                cuts.push(cut);
            }
        }
        cuts.push(b);
        cuts.windows(2).map(|w| (w[0], w[1])).collect()
    }

    /// Turbo mit fester Größe (Versuch, nur über `--cli` erreichbar): `platz` Bytes hat das Bild, `goal` ist die Obergrenze der Qualität.
    /// Erst läuft eine Stichprobe echter Stücke, daraus folgt die Qualität, die überall in den Platz passt, damit läuft der Rest. Danach werden
    /// nur Stücke neu gerechnet, die deutlich danebenliegen. Am Ende zählt nur, was wirklich auf der Platte liegt: nie mehr als `platz`.
    pub(super) fn turbo_budget(&self, exe: &Path, mut warm: Option<Warm>, packets: &[Packet], csum: &[u64], platz: f64) -> Result<Vec<Outcome>, String> {
        let pixels = self.shape.w as f64 * self.shape.h as f64;
        let format = Format::of(&self.env.job.video.codec, pixels, pixels / self.fdur);
        let (procs, jobs) = places(if self.shape.ten { 2.0 * pixels } else { pixels }, 0.0, crate::karte::karte_speicher().map(usable));
        let chunks = self.turbo_chunks(packets, procs * jobs, 4.0);
        let n = chunks.len();
        let stufen = (12.0, hoechste(&self.env.job.video.codec));
        let je_stufe = crate::jobs::je_stufe(&self.env.job.video.codec);
        let (bilder, quelle) = ((self.b0 - self.a0) as f64, (csum[self.b0] - csum[self.a0]).max(1) as f64);
        let mut film: Vec<budget::Stueck> = chunks
            .iter()
            .map(|&(a, b)| budget::Stueck { gewicht: ((b - a) as f64 / bilder * (csum[b] - csum[a]).max(1) as f64 / quelle).sqrt(), fassungen: Vec::new() })
            .collect();
        let mut fertig: Vec<(BTreeMap<Cq, Point>, BTreeMap<Cq, f64>, String)> = vec![Default::default(); n]; // Messpunkte, schwächste Sekunde je Stufe, Preset
        let _offen = Anteil::nimm(exe)?; // zwischen den Runden nicht schließen
        let deckel = self.goal.min(97.0);
        let start = self.env.job.smart.start;
        let mut ziel = if start > 0.0 { start } else { ANFANG }.min(deckel);
        let mut nur = budget::verteilt(n, 2 * procs * jobs);
        let auswahl = |film: &[budget::Stueck]| budget::auswahl(&film.iter().map(|s| s.fassungen.clone()).collect::<Vec<_>>(), platz);
        for k in 0..RUNDEN {
            let bekannt: Vec<f64> = film.iter().filter_map(|s| s.naechste(ziel).zip(s.bytes_bei(ziel))).map(|(f, b)| f.cq + (f.bytes / b).ln() / je_stufe).collect();
            let typisch = (!bekannt.is_empty()).then(|| bekannt.iter().sum::<f64>() / bekannt.len() as f64);
            let stuecke = nur
                .iter()
                .map(|&i| {
                    let stufe = match (film[i].naechste(ziel), film[i].bytes_bei(ziel)) {
                        (Some(f), Some(b)) => f.cq + (f.bytes / b).ln() / je_stufe,
                        // noch unbekannt: wie die gemessenen Stücke im Schnitt, sonst die übliche Anfangsstufe
                        _ => typisch.unwrap_or(format.start + (93.0 - ziel) / (1.3 * format.slope)),
                    };
                    Aufgabe { nr: i, bilder: chunks[i], ziel, stufe }
                })
                .collect();
            let anzeige = if k == 0 && nur.len() < n { (0.02, 0.15) } else if k < 2 { (0.17, 0.55) } else { (0.72 + 0.08 * (k - 2) as f64, 0.08) };
            for o in self.turbo(exe, warm.take(), packets, csum, Some(&Runde { stuecke, anzeige }))? {
                let p = o.points[&key(o.cq)];
                film[o.index].dazu(budget::Fassung { cq: o.cq, bytes: p.size as f64, guete: p.vmaf.min(o.window + 2.9) });
                let f = &mut fertig[o.index];
                f.0.extend(o.points);
                f.1.insert(key(o.cq), o.window);
                f.2 = o.preset;
            }
            (ziel, nur) = budget::naechste_runde(&film, platz, deckel, k + 1, stufen);
            let passt = auswahl(&film).map(|w| {
                let f: Vec<budget::Fassung> = w.iter().zip(&film).map(|(&k, s)| s.fassungen[k]).collect();
                (f.iter().map(|f| f.bytes).sum::<f64>(), f.iter().map(|f| f.guete).fold(f64::MAX, f64::min))
            });
            self.sink.log(&match passt {
                Some((bytes, tiefste)) => format!("Runde {}: {:.2} von {:.2} MB, schwächstes Stück VMAF {tiefste:.1}, möglich etwa {ziel:.1}", k + 1, bytes / 1048576.0, platz / 1048576.0),
                None => format!("Runde {}: passt noch nicht, möglich etwa VMAF {ziel:.1}", k + 1),
            });
            if passt.is_some_and(|(bytes, tiefste)| nur.is_empty() || (bytes > 0.96 * platz && (tiefste > ziel - 1.5 || k >= 2))) {
                break;
            }
        }
        let wahl = auswahl(&film).ok_or(budget::ZU_KLEIN)?;
        Ok(fertig
            .into_iter()
            .enumerate()
            .map(|(i, (punkte, fenster, preset))| {
                let cq = film[i].fassungen[wahl[i]].cq;
                Outcome::turbo(i, chunks[i], cq, fenster[&key(cq)], punkte, preset)
            })
            .collect())
    }

    pub(super) fn turbo(&self, exe: &Path, warm: Option<Warm>, packets: &[Packet], csum: &[u64], runde: Option<&Runde>) -> Result<Vec<Outcome>, String> {
        let t = Instant::now();
        let (job, info, ctx) = (self.env.job, self.env.info, self.env.ctx);
        let cfg = &job.smart;
        let pixels = self.shape.w as f64 * self.shape.h as f64;
        let need = pixels / self.fdur * 10.0;
        let weight = if self.shape.ten { ZEHN * pixels } else { pixels };
        let uhd = weight > UHD;
        let goal = self.goal;
        let format = Format::of(&job.video.codec, pixels, pixels / self.fdur);
        let hi = if runde.is_some() { hoechste(&job.video.codec) } else { self.cq_max.min(format.top) };
        let lo = if cfg.cq_min > 0.0 { self.cq_min } else { 12.0 }.min(hi); // eine Untergrenze über `top` brachte clamp() zum Absturz
        let av1 = job.video.codec == "av1";
        let preset_of = |i: usize| if !av1 { if need <= P2_LIMIT_HEVC { 2 } else { 1 } } else if need > P2_LIMIT || (need > P2_ONLY && i % 3 == 2) { 1 } else { 2 };
        let werk = match warm {
            Some(Warm(w)) => w,
            None => Anteil::nimm(exe)?,
        };
        // Gezählt wird, was vor dem Start der Helfer frei war: Was sie belegen, gehört ja uns
        let free = werk.speicher.map(usable);
        let mehr = if self.skala.is_some_and(|k| k.art == Messart::Cvvdp) { fenster(pixels, self.shape.ten, 1.0 / self.fdur) } else { 0.0 };
        let (procs, jobs) = places(weight, mehr, free);
        werk.hoechstens(procs);
        // Abbruch und Pause gelten für die Helfer. Wer nur vorarbeitet, darf sie dem Auftrag davor nicht wegnehmen
        let _gebunden = (!ctx.im_hintergrund()).then(|| werk::binde(ctx));
        let slots = procs * jobs;
        let cpus = std::thread::available_parallelism().map(|x| x.get()).unwrap_or(8);
        let cpu_only = self.lace || needs_cpu(&info.codec, &info.pix_fmt, info.width, info.height);
        let cpu_decode = need >= CPU_DECODE_FROM && cpus >= 16 && !uhd && !self.shape.changed && !self.shape.ten; // bei 4K bremst die CPU nur
        let chunks = match runde {
            Some(r) => r.stuecke.iter().map(|a| a.bilder).collect(),
            None => self.turbo_chunks(packets, slots, 2.0),
        };
        let nummer = |i: usize| runde.map_or(i, |r| r.stuecke[i].nr);
        let (von, breite) = runde.map_or((0.02, 0.94), |r| r.anzeige);
        // Je Prozess ein Stück im Voraus öffnen, wenn der Grafikspeicher auch dafür reicht
        let ahead = (chunks.len() > slots || werk::kommt_noch()) && free.is_none_or(|f| vram(procs, jobs + 1, weight, mehr) <= f - VRAM_SPARE);
        let floor = goal - cfg.tol_low.min(0.5);
        let missing = AtomicUsize::new(0);
        let limit = match self.total_limit(csum) {
            Some(l) => l,
            None => u64::MAX,
        };
        // Zusätze fürs Ausprobieren neuer Regler-Werte, z. B. G2P_TURBO={"aq_strength":2}
        let extra: Value = std::env::var("G2P_TURBO").ok().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or(Value::Null);

        let mut order: Vec<usize> = (0..chunks.len()).collect();
        // Der Reihe nach, damit das Zusammenfügen nebenher mitkommt. Nur in den letzten Runden lange Stücke zuerst
        let tail = chunks.len().saturating_sub(3 * slots);
        order[tail..].sort_by_key(|&i| (chunks[i].0 as i64) - (chunks[i].1 as i64));
        // Bei fester Größe steht erst am Ende fest, welche Fassung genommen wird
        let fluss = if runde.is_none() { self.start_fluss(&chunks) } else { None };
        let queue = Mutex::new(Queue { next: 0, again: Vec::new() });
        let crowd = AtomicBool::new(false);
        let live: Vec<Mutex<(usize, u64)>> = chunks.iter().map(|_| Mutex::new((0, 0))).collect(); // Bilder, Bytes je Stück
        let done: Vec<Mutex<Option<Outcome>>> = chunks.iter().map(|_| Mutex::new(None)).collect();
        let failed: Mutex<Option<String>> = Mutex::new(None);
        let total: usize = chunks.iter().map(|c| c.1 - c.0).sum();
        let fail = |e: String| {
            if !nur_hier(&e) {
                werk.toeten(); // hängende Helfer gäben sonst nie Ruhe
            }
            failed.lock().unwrap().get_or_insert(e);
            werk.wecken();
        };
        let halt = || ctx.cancelled() || failed.lock().unwrap().is_some();
        let gemeldet = Mutex::new(0usize);
        let report = || {
            let (f, bytes) = live.iter().map(|l| *l.lock().unwrap()).fold((0, 0), |s, x| (s.0 + x.0, s.1 + x.1));
            let neu = f as f64 - std::mem::replace(&mut *gemeldet.lock().unwrap(), f) as f64;
            let el = t.elapsed().as_secs_f64().max(0.001);
            let (fps, mal) = super::tempo::melde(neu, neu * self.fdur).unwrap_or((f as f64 / el, f as f64 * self.fdur / el));
            self.sink.progress(
                "Turbo",
                von + breite * f as f64 / total as f64,
                &format!("{fps:.0} Bilder/s · {mal:.1}× Echtzeit"),
            );
            if bytes >= limit {
                fail(TOO_BIG.into());
            }
        };
        let bedarf = Bedarf { rang: ctx.rang(), procs, jobs, voraus: ahead, cpu: cpu_decode };
        // Ruhige Stellen bevorzugen: nur mit VMAF und einer Zielqualität
        let ruhig = match cfg.ruhig && cfg.target == "vmaf" && self.skala.is_none() && runde.is_none() {
            false => None,
            true => match self.bewegung(&werk, bedarf, packets, if cpu_only { (cpus / slots).clamp(2, 6) } else { 0 }, halt) {
                Ok(v) => {
                    self.sink.log(&format!("Ruhige Stellen bekommen mehr Daten, schnelle weniger. Dieses Video ist {} (Ausgleich {v:+.1}).", if v < -2.0 { "eher ruhig" } else if v > 2.0 { "eher schnell" } else { "gemischt" }));
                    Some(v)
                }
                Err(_) if halt() => return Err(CANCELLED.into()),
                Err(e) if e == TOT || e == werk::ZU_ALT => return Err(e),
                Err(e) => {
                    self.sink.log(&format!("Hinweis: Wie viel Bewegung in diesem Video steckt, ließ sich nicht feststellen ({}). Alle Stellen werden gleich behandelt.", plain(&e)));
                    None
                }
            },
        };
        let one = |h: &werk::Platz, i: usize| -> Result<Outcome, String> {
            let on_cpu = h.cpu;
            let (a, b) = chunks[i];
            let (src, ta, t0, vorn) = self.herkunft(a);
            let (nr, aufgabe) = (nummer(i), runde.map(|r| &r.stuecke[i]));
            let ziel = aufgabe.map_or(goal, |a| a.ziel);
            let start = match self.skala {
                Some(k) => {
                    let (je, bei) = werte(k.art, &job.video.codec);
                    bei + (ueblich(k.art) - k.ziel) / je + if uhd { 3.0 } else { 0.0 }
                }
                None => format.start + (93.0 - goal) / format.slope,
            };
            let stufe = aufgabe.map_or(start, |a| a.stufe).clamp(lo, hi);
            // Je schwächer das Bild, desto mehr verliert es je Stufe (gemessen, siehe `jobs::ABSTAND`)
            let steil = aufgabe.map_or(format.slope, |a| format.slope.max(crate::jobs::je_stufe(&job.video.codec) * crate::jobs::ABSTAND.0 * (crate::jobs::ABSTAND.1 - a.ziel)));
            let mut plan = String::new();
            let mut points = BTreeMap::new();
            let mut best: Option<(f64, f64, f64)> = None; // Wertung, Stufe, schwächstes Fenster
            let mut lost = 0;
            let mut last: Option<(f64, f64)> = None; // Stufe und Wertung des vorigen Versuchs
            for attempt in 0..5 {
                let id = werk::nummer();
                let tmp = self.work.join(format!("tmp_{nr:05}_{attempt}.mkv")); // eigener Name: der vorige Versuch kann noch gesperrt sein
                let mut req = json!({
                    "id": id, "op": "encode", "src": src, "out": tmp, "frames": b - a, "ta": ta, "t0": t0,
                    "ss": if vorn { -1.0 } else { (ta - t0 - self.fdur / 2.0).max(0.0) },
                    "fdur": self.fdur, "model": self.model, "progress": 60,
                    "preset": preset_of(i), "b3": format.b3, "lookahead": 0, "la_level": -1,
                    "spatial_aq": job.video.spatial_aq, "temporal_aq": job.video.temporal_aq, "aq_strength": job.video.aq_strength.min(3),
                    "slots": jobs, "rank": ctx.rang(), "split": 15, "spare": if weight > 2.4 * UHD { 4 } else if uhd { 8 } else { 14 }, "lace": self.lace, "codec": job.video.codec, "level": format.level, "tier": format.tier, "maxrate": format.maxrate,
                    "cq": stufe, "cq_min": lo, "cq_max": hi, "slope": steil,
                    "target": if aufgabe.is_some() { ziel } else { angepeilt(ziel, cfg.tol_low.min(0.5), b - a) }, "plan": plan,
                    "sw_threads": if on_cpu { (cpus / 6).clamp(2, 6) } else if cpu_only { (cpus / slots).clamp(2, 6) } else { 0 }
                });
                self.source_fields(&mut req, (a, b));
                for (k, v) in REGLER {
                    req[k] = json!(v);
                }
                req["ease"] = json!(format.ease);
                // Vorsprung zurückgeben: nur bei sehr kurzen Stücken. Bei langen kostet es kaum Platz und hält schwache Stellen fern
                req["back"] = json!(if b - a <= 100 { 1.0 } else { 0.0 });
                if let Some(k) = self.skala {
                    let feld = if k.art == Messart::Cvvdp { ["cv", "cv_goal", "cv_step"] } else { ["s2", "s2_goal", "s2_step"] };
                    let werte = [abstand(k.art, 1.0 / self.fdur) as f64, k.ziel, werte(k.art, &job.video.codec).0];
                    for (f, v) in feld.into_iter().zip(werte) {
                        req[f] = json!(v);
                    }
                    if k.art == Messart::Cvvdp {
                        req["cv_ppd"] = json!(je_grad(self.shape.w, self.shape.h));
                    }
                }
                if let Some(v) = ruhig {
                    // HDR: Die VMAF-Skala ist dort gestaucht, siehe `Shape::goal`
                    let f = (100.0 - self.shape.goal(90.0)) / 10.0;
                    for (k, v) in [("calm", RUHE.0 * f), ("calm_max", RUHE.1 * f), ("calm_off", v * f), ("calm_top", 100.0 - (100.0 - RUHE_DECKEL) * f)] {
                        req[k] = json!(v);
                    }
                    // Keinen Rückstand aufholen: Nach einer ruhigen Stelle, die ihre hohe Note nicht ganz erreicht, bekämen sonst die schnellen danach mehr
                    req["carry"] = json!(0.0);
                }
                if let Some(o) = extra.as_object() {
                    for (k, v) in o {
                        req[k] = v.clone();
                    }
                }
                let stand = |p: &Value| {
                    let now = (p["progress"].as_u64().unwrap_or(0) as usize, p["bytes"].as_u64().unwrap_or(0));
                    *live[i].lock().unwrap() = now;
                    report();
                };
                let r = h.run(id, &req, halt, stand)?;
                if self.skala.is_some_and(|k| !r[k.art.id()].is_number()) {
                    return Err(werk::ZU_ALT.into());
                }
                lost = r["missing"].as_u64().unwrap_or(0) as usize;
                // libvmaf lässt unter Last vereinzelt ein Bild aus: Nachbarwert nehmen, wenn es wirklich einzelne sind
                let noten = |feld: &str| -> Vec<f64> {
                    let raw: Vec<Option<f64>> = r[feld].as_array().into_iter().flatten().map(Value::as_f64).collect();
                    let holes = raw.iter().filter(|s| s.is_none()).count();
                    let mut near = raw.iter().flatten().next().copied();
                    if holes * 50 > raw.len() { Vec::new() } else { raw.iter().filter_map(|s| { near = s.or(near); near }).collect() }
                };
                let scores = noten("scores");
                if scores.len() != b - a || r["frames"].as_u64() != Some((b - a) as u64) {
                    return Err(format!("Stück {}: {} statt {} Bilder gemessen", i + 1, scores.len(), b - a));
                }
                let size = tmp.metadata().map_err(|e| e.to_string())?.len();
                let (vmaf, vmin, p5, window) = self.score_stats(&scores, (a, b));
                let cq = val(key(r["cq_mean"].as_f64().unwrap_or(36.0)));
                let mut pt = Point { size, vmaf, vmin, p5 };
                let quality = pt.score(self.floor).min(window + 2.9);
                // Entschieden wird nach den gewichteten Noten, gezeigt werden die echten
                let gewichtet = (vmaf, window);
                let (mut vmaf, mut window) = gewichtet;
                if ruhig.is_some() {
                    let echt = noten("real");
                    if echt.len() != scores.len() {
                        return Err(werk::ZU_ALT.into());
                    }
                    (pt.vmaf, pt.vmin, pt.p5, window) = self.score_stats(&echt, (a, b));
                    vmaf = pt.vmaf;
                }
                self.encodes.fetch_add(1, SeqCst);
                self.enc_frames.fetch_add(b - a, SeqCst);
                if best.is_none_or(|(q, ..)| quality > q) {
                    ff::rename_waiting(Some(ctx), &tmp, &self.work.join(Self::chunk_name(nr, cq)))?;
                    points.insert(key(cq), pt);
                    best = Some((quality, cq, window));
                    if ruhig.is_some() {
                        self.gewichtet.lock().unwrap().insert(a, gewichtet);
                    }
                    // nur die Bilddaten zählen, wie bei der Quelle: Die Verpackung je Stück entfällt beim Zusammenfügen
                    *live[i].lock().unwrap() = (b - a, r["bytes"].as_u64().unwrap_or(size));
                    report();
                }
                if quality >= floor || attempt == 4 || aufgabe.is_some() {
                    break;
                }
                // Dunkle und verrauschte Bilder reagieren schwächer auf die Stufe als üblich: aus den letzten zwei Versuchen lernen
                let slope = match last {
                    Some((c, q)) if c - cq > 0.5 => ((quality - q) / (c - cq)).clamp(0.3, format.slope),
                    _ => format.slope,
                };
                if attempt >= 2 && (cq <= lo + 0.1 || last.is_some_and(|(_, q)| quality < q + 0.2)) {
                    break; // mehr Bits helfen hier nicht mehr
                }
                last = Some((cq, quality));
                plan = plan_from(&scores, r["cqs"].as_str().unwrap_or(""), goal + 0.3, slope, (lo, hi));
                let zahl = |v: f64| self.skala.map_or_else(|| format!("{v:.1}"), |k| k.art.zahl(k.note(v)));
                self.sink.log(&format!("Stück {}: {} {}, schwächste Sekunde {} – {}. Durchgang mit Plan", i + 1, self.skala.map_or("VMAF", |k| k.art.kurz()), zahl(vmaf), zahl(window), attempt + 2));
            }
            missing.fetch_add(lost, SeqCst);
            let (_, cq, window) = best.unwrap();
            Ok(Outcome::turbo(nr, (a, b), cq, window, points, format!("p{}", preset_of(i))))
        };

        self.sink.log(&format!(
            "Turbo: {} Stücke, {slots} gleichzeitig, {}, Qualität wird beim Encodieren nachgeregelt{}",
            chunks.len(),
            if av1 && need > P2_ONLY && need <= P2_LIMIT { "P2 und P1".into() } else { format!("P{}", preset_of(0)) },
            if cpu_only { ", CPU dekodiert" } else if cpu_decode { ", CPU hilft beim Dekodieren" } else { "" }
        ));
        self.sink.progress("Turbo", von, "");
        let noch = || !halt() && { let q = queue.lock().unwrap(); q.next < chunks.len() || !q.again.is_empty() };
        let erste = slots.min(chunks.len()); // so lange hält er spätere Dateien zurück, sonst rutschen sie zwischen zwei Anfragen
        std::thread::scope(|scope| {
            for _ in 0..(slots + if ahead { procs } else { 0 }).min(chunks.len()) {
                scope.spawn(|| {
                    let (mut waited, mut seen) = (0, 0);
                    loop {
                        let platz = match werk.platz(bedarf, noch) {
                            Ok(Some(p)) => p,
                            Ok(None) => return,
                            Err(e) => return fail(e),
                        };
                        let n = {
                            let mut q = queue.lock().unwrap();
                            match q.again.pop() {
                                Some(n) => n,
                                None if q.next < chunks.len() => {
                                    q.next += 1;
                                    q.next - 1
                                }
                                None => {
                                    drop(q);
                                    return platz.raeumen();
                                }
                            }
                        };
                        if n + 1 >= erste {
                            werk.da();
                        }
                        match one(&platz, order[n]) {
                            Ok(o) => {
                                if let Some(f) = &fluss {
                                    f.ready(o.index, self.work.join(Self::chunk_name(o.index, o.cq)));
                                }
                                *done[order[n]].lock().unwrap() = Some(o);
                                if !noch() {
                                    platz.raeumen();
                                }
                            }
                            // Kein Platz auf der Karte: mit weniger Stücken gleichzeitig weiter
                            Err(e) if crowded(&e) && !halt() => {
                                drop(platz);
                                queue.lock().unwrap().again.push(n);
                                if !crowd.swap(true, SeqCst) {
                                    self.sink.log(&format!("Hinweis: Turbo läuft mit weniger Stücken gleichzeitig ({}).", plain(&e)));
                                }
                                // Aufgeben erst, wenn eine halbe Minute lang kein einziges Stück fertig wird
                                let ready = done.iter().filter(|d| d.lock().unwrap().is_some()).count();
                                waited = if ready == seen { waited + 1 } else { 0 };
                                seen = ready;
                                if waited > 30 {
                                    return fail(e);
                                }
                                std::thread::sleep(std::time::Duration::from_secs(1));
                            }
                            Err(e) => return fail(e),
                        }
                    }
                });
            }
        });
        if ctx.cancelled() {
            return Err(CANCELLED.into());
        }
        if let Some(e) = failed.into_inner().unwrap() {
            return Err(e);
        }
        let v: Vec<Outcome> = done.into_iter().filter_map(|d| d.into_inner().unwrap()).collect();
        if v.len() != chunks.len() {
            return Err("nicht alle Stücke wurden fertig".into());
        }
        match missing.load(SeqCst) {
            0 => {}
            // Fehlt schon beim ersten Anlauf so viel, stimmen eher die Zeiten in der Datei nicht
            n if n * if self.stufe == 0 { quelle::LUECKEN } else { 2 } > total => return Err("too many damaged pictures".into()),
            n => self.sink.log(&format!("Hinweis: Die Quelle ist beschädigt. {n} Bilder ließen sich nicht dekodieren, dort bleibt das Bild davor stehen.")),
        }
        *self.fluss.lock().unwrap() = fluss;
        Ok(v)
    }

    /// Ab so vielen Video-Bytes ist sicher, dass die Datei nicht kleiner als das Original wird.
    fn total_limit(&self, csum: &[u64]) -> Option<u64> {
        let j = self.env.job;
        let whole = self.a0 == 0 && self.b0 == self.pts.len();
        let a = &j.audio;
        let same_audio = a.mode == "copy" && !a.first_only && !a.mix && !a.normalize;
        (j.only_smaller && whole).then(|| if same_audio { csum[self.b0] } else { self.env.info.size })
    }
}

#[cfg(test)]
mod tests {
    use super::{abstand, ausgleich, fenster, je_grad, lasting, misst, places, plan_from, skala, usable, vram, Format, Messart, VRAM_SPARE, ZEHN};

    #[test]
    fn stuecke_passen_in_den_grafikspeicher() {
        let (hd, qhd, uhd) = (1920.0 * 1080.0, 2560.0 * 1440.0, 3840.0 * 2160.0);
        // 16 GB wie bisher, ohne Angabe auch
        assert_eq!([hd, qhd, uhd].map(|w| places(w, 0.0, Some(14.0))), [(3, 3), (3, 3), (3, 2)]);
        assert_eq!([hd, qhd, uhd, 2.0 * uhd].map(|w| places(w, 0.0, None)), [(3, 3), (3, 3), (3, 2), (3, 1)]);
        // gemessen (GiB): 1080p 9 Stücke 5,25 · 1440p 7,32 · 4K 6 Stücke 9,73 - die Schätzung darf nie darunter liegen
        assert!(vram(3, 3, hd, 0.0) >= 5.25 && vram(3, 3, qhd, 0.0) >= 7.32 && vram(3, 2, uhd, 0.0) >= 9.73);
        for free in [1.0, 3.0, 5.0, 7.0, 10.0] {
            for w in [hd, qhd, uhd, 2.0 * uhd] {
                let (p, j) = places(w, 0.0, Some(free));
                assert!((p, j) == (1, 1) || vram(p, j, w, 0.0) <= free - VRAM_SPARE);
            }
        }
        assert!(places(qhd, 0.0, Some(7.0)).0 * places(qhd, 0.0, Some(7.0)).1 >= 6, "8-GB-Karte bleibt schnell");
        // 10 Bit (gemessen: 1440p 6 Stücke 7,75 · 4K 3 Stücke 7,05, dazu eins voraus)
        assert!(vram(3, 2, ZEHN * qhd, 0.0) >= 7.75 && vram(3, 2, ZEHN * uhd, 0.0) >= 7.05);
        assert_eq!([hd, qhd, uhd].map(|w| places(ZEHN * w, 0.0, Some(14.0))), [(3, 3), (3, 2), (3, 1)]);
        assert!(places(ZEHN * qhd, 0.0, Some(7.0)).0 * places(ZEHN * qhd, 0.0, Some(7.0)).1 >= 4, "8-GB-Karte");
        assert_eq!((usable((0.4, 16.0)), usable((14.0, 16.0))), (8.0, 14.0));
    }

    #[test]
    fn cvvdp_braucht_mehr_speicher_und_passende_werte() {
        let (qhd, uhd) = (2560.0 * 1440.0, 3840.0 * 2160.0);
        // gemessen je Auftrag (GiB), die Schätzung darf nie darunter liegen
        for (p, ten, ist) in [(qhd, true, 0.235), (qhd, false, 0.041), (uhd, true, 0.547), (uhd, false, 0.102)] {
            let f = fenster(p, ten, 60.0);
            assert!(f >= ist && f < ist + 0.08, "{p} {ten}: {f}");
        }
        assert!(fenster(qhd, true, 120.0) > 0.5 && fenster(1280.0 * 720.0, false, 24.0) < 0.01);
        assert_eq!(places(ZEHN * uhd, fenster(uhd, true, 60.0), Some(14.0)), (3, 1));
        assert_eq!([24.0, 60.0, 120.0, 240.0].map(|f| abstand(Messart::Cvvdp, f)), [3, 3, 5, 7]);
        assert!(misst(Messart::Cvvdp, true, 239.76) && !misst(Messart::Cvvdp, false, 300.0) && !misst(Messart::Ssimu2, true, 60.0));
        // ohne Angabe gilt die übliche Note, 93 steht innen immer für das Ziel, ein VMAF-Punkt ist bei AV1 rund 0,042
        assert_eq!((Messart::gewaehlt("", true), Messart::gewaehlt("", false), Messart::gewaehlt("vmaf", true)), (Some(Messart::Cvvdp), None, None));
        let k = skala(Messart::Cvvdp, "av1", 0.0);
        assert!(k.ziel == 9.55 && (k.note(93.0) - 9.55).abs() < 1e-9 && (k.note(92.0) - 9.508).abs() < 1e-3);
        assert_eq!((skala(Messart::Cvvdp, "hevc", 93.0).ziel, skala(Messart::Ssimu2, "av1", 0.0).ziel), (9.95, 60.0));
        assert!((je_grad(1920, 1080) - 37.843).abs() < 1e-9 && (je_grad(2160, 3840) - 75.402).abs() < 1e-9 && je_grad(1080, 1920) == je_grad(640, 360));
    }

    #[test]
    fn ausgleich_haelt_die_dateigroesse() {
        // gleich viel Zuschlag und Abzug: Die ruhigen Stellen kosten mehr, als die schnellen sparen
        assert!((ausgleich(&[0.0; 50]) + 0.8).abs() < 1e-9);
        assert!(ausgleich(&[-5.0, 5.0]) < -1.5 && ausgleich(&[-5.0, 5.0]) > -2.5);
        assert!(ausgleich(&[4.0; 9]) > ausgleich(&[1.0; 9]));
    }

    #[test]
    fn zweiter_versuch_nur_bei_voruebergehendem() {
        assert!(lasting("too many damaged pictures") && lasting("decode") && lasting("NVENC: driver too old"));
        assert!(!lasting("NVENC nv.nvEncOpenEncodeSessionEx(&op, &enc) = 21") && !lasting("CUDA cuMemAlloc = 2") && !lasting("nicht alle Stücke wurden fertig"));
    }

    #[test]
    fn level_passt_zu_groesse_und_bildrate() {
        let l = |c, w: f64, h: f64, f: f64| Format::of(c, w * h, w * h * f).level;
        assert_eq!([l("h264", 1920.0, 1080.0, 60.0), l("h264", 2560.0, 1440.0, 60.0), l("h264", 3840.0, 2160.0, 60.0)], [42, 51, 52]);
        assert_eq!([l("hevc", 1920.0, 1080.0, 60.0), l("hevc", 3840.0, 2160.0, 60.0), l("hevc", 3840.0, 2160.0, 120.0)], [153, 153, 156]);
        assert_eq!(l("av1", 3840.0, 2160.0, 60.0), 0);
    }

    #[test]
    fn plan_hebt_nur_die_schwache_stelle() {
        let mut s = vec![93.0; 64];
        s[24..40].fill(84.0);
        let p = plan_from(&s, "0:40.00", 93.0, 0.9, (12.0, 50.0));
        assert_eq!(p, "0:40.00 16:35.00 24:30.00 40:35.00 48:40.00");
    }

    #[test]
    fn plan_kennt_benutzte_stufen_und_grenzen() {
        assert_eq!(plan_from(&[20.0; 16], "0:20.00", 93.0, 0.9, (12.0, 50.0)), "0:12.00");
        assert_eq!(plan_from(&[93.0; 32], "0:36.00 16:30.00", 93.0, 0.9, (12.0, 50.0)), "0:36.00 8:33.00 16:30.00");
    }
}
