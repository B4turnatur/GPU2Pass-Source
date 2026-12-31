// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Target size: bring a video, or one piece of it, safely below a size limit (window: ui/target-size.js, watched folders and `--max-mb` use it too).
//! Output is H.264 with AAC in MP4 by default, that plays in every browser and on every phone. HEVC and AV1 on request. A file that already
//! fits is not encoded again. The original is only read.

use crate::ff::{self, Ctx, MediaInfo, Tools};
use crate::filter::Crop;
use crate::jobs::{self, ext_of, Job, JobResult, Sink};
use crate::module::{unbekannt, Api};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

mod probes;

/// The measurement that is running right now. A new one replaces it.
static PROBE: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);
/// So viele Proben mit Bildern bleiben im Zwischenspeicher
const PROBEN_MAX: usize = 12;

pub fn befehl(api: &Api, name: &str, a: &Value) -> Result<Value, String> {
    match name {
        "info" => {
            let i = ff::probe(api.tools()?, None, &pfad(a))?;
            let (b, h) = i.upright();
            Ok(json!({ "dauer": i.duration, "breite": b, "hoehe": h, "fps": i.fps, "codec": i.codec, "groesse": i.size, "ton": i.audio.len(), "name": i.name, "hdr": i.hdr, "zehn": i.deep(), "bitrate": i.bitrate }))
        }
        "vorschau" => {
            let (p, w) = (pfad(a), Wunsch::lies(a)?);
            let i = probe(api.tools()?, &p)?;
            Ok(plane(&i, &w)?.als_json())
        }
        "proben" => {
            let (p, w) = (pfad(a), Wunsch::lies(a)?);
            let ctx = Arc::new(Ctx::default());
            if let Some(alt) = PROBE.lock().unwrap_or_else(|e| e.into_inner()).replace(ctx.clone()) {
                alt.cancel();
            }
            let r = fassungen(api.tools()?, &ctx, &p, &w);
            if ctx.cancelled() { Err(ff::CANCELLED.into()) } else { r }
        }
        "nachmessen" => {
            let (p, w) = (pfad(a), Wunsch::lies(a)?);
            let ctx = Arc::new(Ctx::default());
            if let Some(alt) = PROBE.lock().unwrap_or_else(|e| e.into_inner()).replace(ctx.clone()) {
                alt.cancel();
            }
            let i = probe(api.tools()?, &p)?;
            let r = probes::nachmessen(api.tools()?, &ctx, &i, &w, &p, Path::new(a["ergebnis"].as_str().unwrap_or_default()));
            if ctx.cancelled() { Err(ff::CANCELLED.into()) } else { r }
        }
        "proben_ab" => {
            probe_ab();
            Ok(Value::Null)
        }
        "bilder" => Ok(json!(crate::media::thumbs(api.tools()?, &Ctx::default(), &pfad(a), a["n"].as_u64().unwrap_or(10).clamp(1, 40) as usize)?)),
        _ => unbekannt(name),
    }
}

pub fn ende() {
    probe_ab();
}

fn probe_ab() {
    if let Some(ctx) = PROBE.lock().unwrap_or_else(|e| e.into_inner()).take() {
        ctx.cancel();
    }
}

fn pfad(a: &Value) -> PathBuf {
    PathBuf::from(a["pfad"].as_str().unwrap_or_default())
}

/// Die Griffe im Fenster fragen oft nach derselben Datei: die letzte bleibt gemerkt, solange sie sich nicht ändert.
fn probe(tools: &Tools, p: &Path) -> Result<MediaInfo, String> {
    type Stand = (PathBuf, u64, u64);
    static LETZTE: Mutex<Option<(Stand, MediaInfo)>> = Mutex::new(None);
    let stand = (p.to_path_buf(), stempel(p).0, stempel(p).1);
    if let Some((s, i)) = &*LETZTE.lock().unwrap_or_else(|e| e.into_inner()) {
        if *s == stand {
            return Ok(i.clone());
        }
    }
    let i = ff::probe(tools, None, p)?;
    *LETZTE.lock().unwrap_or_else(|e| e.into_inner()) = Some((stand, i.clone()));
    Ok(i)
}

/// (Größe, Änderungszeit in ms)
fn stempel(p: &Path) -> (u64, u64) {
    let m = p.metadata().ok();
    let zeit = m.as_ref().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |t| t.as_millis() as u64);
    (m.map_or(0, |m| m.len()), zeit)
}

// --------------------------------------------------------------------------- Was herauskommt

#[derive(Clone, Debug, Default, PartialEq)]
struct Wunsch {
    von: f64,
    /// 0 = bis zum Ende
    bis: f64,
    /// Grenze in MB zu je 1.000.000 Bytes. Rechnet der Empfänger mit 1.048.576, ist erst recht Platz.
    mb: f64,
    /// leer = H.264, das spielt jedes Gerät ab. HEVC und AV1 sehen bei gleicher Größe besser aus.
    codec: String,
    /// Im Fenster gewählte Fassung (kurze Seite, Bildrate, Qualitätsstufe aus der Probe). Dann wird nicht noch einmal geprobt.
    wahl: Option<(u32, f64, f64)>,
    /// festgelegte kurze Seite und Bildrate, 0 = die beste suchen
    seite: u32,
    fps: f64,
    /// At most this many lines, 0 = no limit (`--height` on the command line)
    max_h: u32,
    /// Encoder und Bild: ausgewählte Felder von `VideoOpts` (`VIDEO_FELDER`), überschreiben die Vorgaben
    video: Value,
    /// Felder von `AudioOpts`, überschreiben die Vorgaben
    ton: Value,
    /// Endung ohne Punkt, leer = mp4
    huelle: String,
    /// Dateiname ohne Endung, leer = wie die Quelle
    name: String,
    /// Titel, Datum und Aufnahmeort der Quelle übernehmen
    angaben: bool,
    /// Name this program in the details of the result (credit.rs)
    tag: bool,
}

/// Was aus dem Fenster an den Encoder darf. Alles andere legt der Plan fest.
const VIDEO_FELDER: [&str; 19] = ["preset", "tune", "ten_bit", "lookahead", "spatial_aq", "temporal_aq", "aq_strength", "gop_s", "deep_lookahead", "extra", "crop", "rotate", "flip", "speed",
    "fade_in", "fade_out", "denoise", "sharpen", "deinterlace"];

impl Wunsch {
    fn lies(a: &Value) -> Result<Wunsch, String> {
        let zahl = |k: &str| a[k].as_f64().filter(|v| v.is_finite()).unwrap_or(0.0).max(0.0);
        let text = |k: &str| a[k].as_str().unwrap_or_default().trim().to_string();
        let mut video = json!({});
        for k in VIDEO_FELDER {
            if let Some(v) = a["video"].get(k).filter(|v| !v.is_null()) {
                video[k] = v.clone();
            }
        }
        if let Some(v) = a["video"].get("tonemap") {
            video["tonemap"] = v.clone();
        }
        let w = Wunsch { von: zahl("von"), bis: zahl("bis"), mb: zahl("mb"), codec: text("format"), seite: zahl("seite") as u32, fps: zahl("fps"), max_h: zahl("max_h") as u32, video,
            ton: a["ton"].as_object().map_or(json!({}), |o| Value::Object(o.clone())), huelle: text("huelle"), name: text("name"), angaben: a["angaben"] == true, tag: a["tag"] != false,
            wahl: a["wahl"]["seite"].as_u64().zip(a["wahl"]["fps"].as_f64()).map(|(s, f)| (s as u32, f, a["wahl"]["stufe"].as_f64().unwrap_or(0.0))) };
        if w.mb < 0.5 {
            return Err("Bitte eine Größe ab 0,5 MB angeben.".into());
        }
        Ok(w)
    }
    /// Bereich in Sekunden, None = ganzes Video
    fn bereich(&self, dauer: f64) -> Option<(f64, f64)> {
        let bis = if self.bis <= 0.0 { dauer } else { self.bis.min(dauer) };
        (self.von > 0.05 || bis < dauer - 0.05).then_some((self.von.min(bis), bis))
    }
    fn grenze(&self) -> f64 {
        self.mb * 1e6
    }
    fn codec(&self) -> &str {
        match self.codec.as_str() { "av1" => "av1", "hevc" => "hevc", _ => "h264" }
    }
    fn tempo(&self) -> f64 {
        self.video["speed"].as_f64().filter(|x| x.is_finite() && *x > 0.0).map_or(1.0, |x| x.clamp(0.25, 4.0))
    }
    /// Wird am Bild oder am Ton etwas geändert? Dann reicht es nie, die Quelle weiterzugeben oder umzupacken.
    fn eigenes(&self) -> bool {
        let gesetzt = |v: &Value| match v { Value::Null => false, Value::Bool(b) => *b, Value::Number(n) => n.as_f64() != Some(0.0), Value::String(s) => !s.is_empty(), _ => true };
        ["crop", "rotate", "flip", "fade_in", "fade_out", "denoise", "sharpen", "deinterlace"].iter().any(|k| self.video.get(k).is_some_and(gesetzt))
            || (self.tempo() - 1.0).abs() > 0.001 || self.seite > 0 || self.fps > 0.0 || self.wahl.is_some() || self.ton.as_object().is_some_and(|o| !o.is_empty())
    }
    /// Maße des Bildes, aufrecht, nach Zuschnitt und Drehen
    fn masse(&self, i: &MediaInfo) -> (u32, u32) {
        let (b, h) = match serde_json::from_value::<Crop>(self.video["crop"].clone()).ok().and_then(|c| c.fit(i.upright())) {
            Some((_, _, b, h)) => (b, h),
            None => i.upright(),
        };
        if self.video["rotate"].as_u64().unwrap_or(0) % 180 == 90 { (h, b) } else { (b, h) }
    }
    /// Bildrate, die ohne Weglassen herauskommt
    fn rate(&self, i: &MediaInfo) -> f64 {
        let fps = if i.fps > 1.0 { i.fps } else { 30.0 };
        if self.tempo() < 1.0 { fps * self.tempo() } else { fps }
    }
    /// kbit/s für den Ton im Ergebnis
    fn ton_k(&self, i: &MediaInfo) -> u32 {
        if i.audio.is_empty() || self.ton["mode"] == "none" {
            return 0;
        }
        let je = self.ton["bitrate_k"].as_u64().filter(|k| *k > 0).map_or(if self.grenze() <= 20.5e6 { 96 } else { 128 }, |k| k.clamp(24, 510) as u32);
        let spuren = self.ton["tracks"].as_array().map_or(i.audio.len(), |l| if l.is_empty() { i.audio.len() } else { l.len() }) as u32;
        if self.ton["mix"] == false { je * spuren.max(1) } else { je }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Art {
    /// passt schon: die Datei selbst ist das Ergebnis
    Original,
    /// passt schon, steckt aber in einer MKV oder hat mehrere Tonspuren: nur umpacken
    Umpacken,
    Rechnen,
    /// selbst im kleinsten Bild zu lang für die Grenze
    ZuLang,
}

#[derive(Clone, Debug)]
struct Plan {
    art: Art,
    /// kurze Seite des Bildes und Bildrate im Ergebnis
    seite: u32,
    fps: f64,
    masse: (u32, u32),
    bytes: f64,
    laenge: f64,
    /// geschätzter VMAF bei schnellen Spielszenen
    note: f64,
    /// Kürzer wäre es noch ansehnlich: so viele Sekunden
    besser: Option<u32>,
    codec: String,
    ton_k: u32,
    /// Mehr kbit/s fürs Bild bringen bei dieser Auflösung und Bildrate nichts mehr
    deckel_k: f64,
    /// Qualitätsstufe aus den Proben, mit der die Suche nach der Größe beginnt (0 = unbekannt)
    stufe: f64,
}

impl Plan {
    fn als_json(&self) -> Value {
        let art = match self.art { Art::Original => "original", Art::Umpacken => "umpacken", Art::Rechnen => "rechnen", Art::ZuLang => "zu_lang" };
        json!({ "art": art, "seite": self.seite, "fps": self.fps, "breite": self.masse.0, "hoehe": self.masse.1, "bytes": self.bytes, "laenge": self.laenge, "note": self.note,
            "guete": if self.note >= GUT { "gut" } else if self.note >= WEICH { "weicher" } else { "matsch" }, "besser": self.besser, "codec": self.codec })
    }
}

const GUT: f64 = 78.0;
const WEICH: f64 = 55.0;
/// Bits je Bildpunkt → VMAF, gemessen mit H.264 (NVENC p6, zwei Durchläufe) an zwei Fortnite-Clips in 1440p60 und 1440p120, je 6 s,
/// Ergebnis auf 1080p vergrößert. Zeilen: Anteil der kurzen Seite, 60 Bilder/s?, Werte zu BPP.
const BPP: [f64; 7] = [0.0, 0.02, 0.05, 0.07, 0.1, 0.15, 0.25];
const NOTEN: [(f64, [f64; 7], [f64; 7]); 4] = [
    (0.333, [0.0, 0.5, 4.0, 11.5, 20.0, 28.0, 37.0], [0.0, 0.5, 4.0, 11.5, 20.0, 28.0, 37.0]),
    (0.444, [0.0, 2.0, 16.0, 27.0, 38.0, 47.0, 57.0], [0.0, 2.0, 16.0, 27.0, 38.0, 47.0, 57.0]),
    (0.667, [0.0, 15.0, 48.0, 60.0, 69.0, 76.0, 81.0], [0.0, 13.0, 38.0, 52.0, 64.0, 74.0, 81.0]),
    (1.0, [0.0, 34.0, 74.0, 85.0, 92.0, 97.0, 98.0], [0.0, 31.0, 65.0, 79.0, 90.0, 96.0, 98.0]),
];
/// Mehr als das bringt sichtbar nichts mehr, dann wird die Datei lieber kleiner als erlaubt
const GENUG_BPP: f64 = 0.15;
/// So viel ist eine flüssige Bewegung wert, wenn zwischen 60 und 30 Bildern zu wählen ist und das Bild dabei ansehnlich bleibt
const FLUESSIG: f64 = 18.0;
/// Ab dieser gemessenen Qualität (im Schnitt, in der schwächsten Sekunde) lohnen sich 60 Bilder je Sekunde. Darunter hätte jedes Bild zu wenig
/// Daten: In Fortnite wurde Gras mit 60 Bildern bei VMAF 61/46 zu Klötzchen, mit 30 Bildern blieben die Halme (angesehen am 2026-12-27).
const ANSEHNLICH: (f64, f64) = (70.0, 60.0);
/// Unter diesem Abstand gelten zwei Proben als gleich gut
const KNAPP: f64 = 1.0;
/// Ab hier entscheidet bei gleich guten Proben die höhere Auflösung
const SEHR_GUT: f64 = 88.0;

fn zwischen(x: f64, xs: &[f64], ys: &[f64]) -> f64 {
    let k = xs.iter().position(|v| *v >= x).unwrap_or(xs.len() - 1).max(1);
    let t = ((x - xs[k - 1]) / (xs[k] - xs[k - 1])).clamp(0.0, 1.0);
    ys[k - 1] + (ys[k] - ys[k - 1]) * t
}

fn note(anteil: f64, fps: f64, bpp: f64) -> f64 {
    let zeilen = NOTEN.map(|(_, schnell, langsam)| zwischen(bpp, &BPP, if fps > 45.0 { &schnell } else { &langsam }));
    zwischen(anteil.clamp(0.333, 1.0), &NOTEN.map(|z| z.0), &zeilen)
}

fn plane(i: &MediaInfo, w: &Wunsch) -> Result<Plan, String> {
    if i.duration <= 0.0 {
        return Err("Die Länge dieses Videos ist unbekannt.".into());
    }
    let ganz = w.bereich(i.duration).is_none() && !w.eigenes();
    let laenge = w.bereich(i.duration).map_or(i.duration, |(a, b)| b - a) / w.tempo();
    if laenge < 0.2 {
        return Err("Der gewählte Bereich ist zu kurz.".into());
    }
    let fertig = |art| Plan { art, seite: i.upright().0.min(i.upright().1), fps: i.fps, masse: i.upright(), bytes: i.size as f64, laenge, note: 100.0, besser: None, codec: i.codec.clone(), ton_k: 160, deckel_k: 0.0, stufe: 0.0 };
    if ganz {
        let browser = matches!(i.codec.as_str(), "h264" | "hevc" | "av1" | "vp9" | "vp8");
        let huelle = matches!(ext_of(Path::new(&i.path)).as_str(), "mp4" | "m4v" | "webm" | "mov");
        if browser && huelle && i.audio.len() < 2 && i.size as f64 <= w.grenze() {
            // Steht der Aufnahmeort drin, geht nie das Original selbst hinaus. Umpacken lässt alle Angaben weg, das Bild bleibt gleich.
            return Ok(fertig(if i.place && !w.angaben && i.codec != "vp8" { Art::Umpacken } else { Art::Original }));
        }
        // Mehrere Tonspuren werden zu einer gemischt, das kostet höchstens den neuen Ton
        let ton = if i.audio.len() > 1 { 160.0 * 125.0 * i.duration } else { 0.0 };
        if browser && i.codec != "vp8" && i.size as f64 * 1.005 + ton <= w.grenze() {
            return Ok(fertig(Art::Umpacken));
        }
    }
    let mut p = stufe(i, w, laenge, 0).ok_or("Dieses Video lässt sich nicht verkleinern.")?;
    if p.note < WEICH || p.art == Art::ZuLang {
        p.besser = [60u32, 30, 15].into_iter().find(|s| (*s as f64) < laenge - 1.0 && stufe(i, w, *s as f64, 0).is_some_and(|x| x.art == Art::Rechnen && x.note >= WEICH));
    }
    Ok(p)
}

/// Auflösung und Bildrate, die bei diesem Platz am besten aussehen. `tiefer` = so viele Stufen unter der besten (nächster Versuch).
fn stufe(i: &MediaInfo, w: &Wunsch, laenge: f64, tiefer: usize) -> Option<Plan> {
    let mut l: Vec<(f64, Plan)> = raster(i, w, laenge, &[1080, 720, 480, 360])?.into_iter().filter(|p| p.fps < 61.0 || w.fps > 61.0 || p.fps < i.fps - 0.01).map(|p| (rang(p.note, p.fps), p)).collect();
    // Unter 10 Punkten unterscheidet die Schätzung nichts mehr: dann zählt nur noch, dass es so klein wie möglich ist
    l.sort_by(|a, b| if a.1.note.max(b.1.note) < 10.0 { a.1.seite.cmp(&b.1.seite).then(a.1.fps.total_cmp(&b.1.fps)) } else { b.0.total_cmp(&a.0) });
    let beste = l.first()?.1.clone();
    if tiefer == 0 {
        return Some(beste);
    }
    let last = |p: &Plan| p.seite as f64 * p.seite as f64 * p.fps;
    let mut kleiner: Vec<Plan> = l.into_iter().map(|x| x.1).filter(|p| last(p) < last(&beste) * 0.99).collect();
    kleiner.sort_by(|a, b| last(b).total_cmp(&last(a)));
    let n = kleiner.len();
    (n > 0).then(|| kleiner.swap_remove((tiefer - 1).min(n - 1)))
}

/// Wertung eines Plans: die Bildqualität, und flüssige Bewegung zählt extra, solange das Bild dabei ansehnlich bleibt.
/// Das kann VMAF nicht beurteilen, der Bonus ist festgelegt.
fn rang(note: f64, fps: f64) -> f64 {
    note + if fps > 45.0 && note >= WEICH { FLUESSIG } else { 0.0 }
}

/// Bitrate des Bildes in kbit/s
fn bild_k(p: &Plan) -> f64 {
    (p.bytes / 125.0 / p.laenge - p.ton_k as f64).max(100.0)
}

/// Alle Pläne mit diesen Auflösungen (dazu immer die größte erlaubte) und den möglichen Bildraten, mit geschätzter Note.
fn raster(i: &MediaInfo, w: &Wunsch, laenge: f64, wunsch: &[u32]) -> Option<Vec<Plan>> {
    let (grenze, h264) = (w.grenze(), w.codec() == "h264");
    let (b, h) = w.masse(i);
    let kurz = b.min(h);
    if kurz < 2 {
        return None;
    }
    let form = b.max(h) as f64 / kurz as f64;
    let fps = w.rate(i);
    // H.264 geht auf der Karte nur bis 4096 Punkte je Seite, und mehr als 1080p spielt nicht jedes Handy ab
    // Wer die Größe selbst festlegt, darf auch in H.264 bis zur Grenze der Karte.
    let oben = if !h264 { kurz.min(2160) } else { kurz.min(1080.max(w.seite)).min((4096.0 / form) as u32) };
    let oben = if w.max_h > 0 && h > w.max_h { oben.min((w.max_h as f64 * kurz as f64 / h as f64).round() as u32) } else { oben };
    let ton_k = w.ton_k(i);
    let frei = grenze * 0.98; // Rest: Verzeichnis und Angaben der Datei
    let bild_k = frei * 8.0 / 1000.0 / laenge - ton_k as f64;
    // Mehr als die Quelle hat, bringt nichts. H.264 darf etwas mehr brauchen als ein sparsameres Format.
    let quelle_k = if i.bitrate > 0.0 { (i.bitrate / 1000.0 * 1.5).max(500.0) } else { f64::MAX };
    let mut seiten: Vec<u32> = [oben].into_iter().chain(wunsch.iter().copied()).filter(|s| *s <= oben).collect();
    seiten.dedup();
    if w.seite > 0 {
        seiten = vec![w.seite.min(oben)];
    }
    let mut raten = vec![if fps > 61.0 { 60.0 } else { fps }];
    if fps > 45.0 {
        raten.push(30.0);
    }
    if fps > 61.0 {
        raten.insert(0, fps);
    }
    if w.fps > 0.0 {
        raten = vec![w.fps.min(fps)];
    }
    let punkte = |s: u32| s as f64 * s as f64 * form;
    // Die Tabelle gilt für H.264. AV1 kommt für dasselbe Bild mit etwa zwei Dritteln der Daten aus.
    let spar = match w.codec() { "av1" => 1.5, "hevc" => 1.3, _ => 1.0 };
    Some(seiten.iter().flat_map(|s| raten.iter().map(move |r| (*s, *r))).map(|(s, r)| {
        let bpp = bild_k.max(0.0) * 1000.0 / (punkte(s) * r);
        let n = note(s as f64 / oben.min(1080) as f64, r, bpp * spar); // die Tabelle kennt höchstens 1080p, darüber gilt dieselbe Zeile
        let masse = if s == kurz { (b, h) } else if h <= b { (gerade(s as f64 * b as f64 / h as f64), s & !1) } else { (s & !1, gerade(s as f64 * h as f64 / b as f64)) };
        let deckel_k = (GENUG_BPP / spar * punkte(s) * r / 1000.0).min(quelle_k);
        let bild = bild_k.min(deckel_k);
        let bytes = ((bild + ton_k as f64) * laenge * 125.0).min(frei);
        let art = if bpp * spar < 0.008 || bild_k < 60.0 { Art::ZuLang } else { Art::Rechnen };
        Plan { art, seite: s, fps: r, masse, bytes, laenge, note: n, besser: None, codec: w.codec().into(), ton_k, deckel_k, stufe: 0.0 }
    }).collect())
}

/// Pläne, die eine Probe wert sind, dazu der Bezug (größte erlaubte Auflösung, höchste Bildrate).
/// Die Tabelle stammt aus dem schwierigsten Fall, schnellen Spielszenen. Alles andere verträgt eher mehr Auflösung, nie weniger: Geprobt wird
/// je Bildrate von ihrem Vorschlag an aufwärts, höchstens drei Größen. Dazwischen liegende bringen höchstens einen halben Punkt (gemessen).
/// Mit 30 statt 60 Bildern/s geht es nur weiter, wenn das Video sehr schwer ist. Dann stimmt die Tabelle, eine Größe reicht.
/// Raten über 60 kommen mit einer Größe dazu, zum Vergleichen. Empfohlen werden sie nicht.
fn kandidaten(i: &MediaInfo, w: &Wunsch, laenge: f64) -> Option<(Plan, Vec<Plan>)> {
    let alle = raster(i, w, laenge, &[2160, 1440, 1080, 900, 720, 540, 480, 360])?;
    let bezug = alle.iter().max_by(|a, b| a.seite.cmp(&b.seite).then(a.fps.total_cmp(&b.fps)))?.clone();
    let mut raten: Vec<f64> = alle.iter().map(|p| p.fps).collect();
    raten.dedup();
    raten.sort_by(|a, b| b.total_cmp(a));
    raten.dedup();
    let schnell = raten.len() > 1 && raten[0] > 61.0;
    let mut raus: Vec<Plan> = Vec::new();
    for (n, rate) in raten.into_iter().enumerate() {
        let viele = if n == usize::from(schnell) { if schnell { 2 } else { 3 } } else { 1 };
        let mut l: Vec<&Plan> = alle.iter().filter(|p| p.fps == rate && p.art == Art::Rechnen).collect();
        l.sort_by_key(|p| p.seite);
        let Some(ab) = (0..l.len()).max_by(|&a, &b| l[a].note.total_cmp(&l[b].note)) else { continue };
        if viele == 1 {
            raus.push(l[ab].clone());
            continue;
        }
        // Von oben herunter bis zum Vorschlag der Tabelle: Dicht beieinander liegende Größen unterscheiden sich kaum, die größere davon reicht
        let mut weit: Vec<&Plan> = Vec::new();
        for p in l.iter().rev() {
            if weit.last().is_none_or(|q| q.seite > l[ab].seite && p.seite as f64 * 1.3 <= q.seite as f64) {
                weit.push(p);
            }
        }
        raus.extend(weit.into_iter().rev().take(viele).cloned());
    }
    Some((bezug, raus))
}

/// Die beste Auflösung und Bildrate durch kurze Proben finden (proben.rs). Klappt das nicht, bleibt es bei der Schätzung.
fn geprobt(tools: &Tools, ctx: &Ctx, i: &MediaInfo, w: &Wunsch, p: Plan, quelle: &Path, sink: &dyn Sink) -> Result<Plan, String> {
    let aus = std::env::var_os("G2P_PROBEN").is_some_and(|v| v == "0");
    let Some((bezug, plaene)) = kandidaten(i, w, p.laenge).filter(|k| k.1.len() > 1 && tools.vmaf_cuda && !aus) else { return Ok(p) };
    sink.progress("Beste Auflösung suchen", 0.0, "");
    let t = std::time::Instant::now();
    match probes::messen(tools, ctx, i, w, quelle, &bezug, &plaene, None) {
        Err(e) if ctx.cancelled() || e == ff::CANCELLED => Err(ff::CANCELLED.into()),
        Err(e) => {
            sink.log(&format!("Hinweis: Die Auflösung wird geschätzt statt gemessen. ({})", ff::last_line(&e)));
            Ok(p)
        }
        Ok(probes::Messung { werte, .. }) => {
            let liste: Vec<String> = plaene.iter().zip(&werte).map(|(p, g)| format!("{}p{:.0} {:.1}/{:.1}", p.seite, p.fps, g.mittel, g.schwach)).collect();
            let k = waehle(&plaene, &werte).ok_or("keine Proben")?;
            let (beste, guete) = (plaene[k].clone(), werte[k]);
            sink.log(&format!("Auflösung gemessen: {} → {}p{:.0} ({:.1} s)", liste.join(" · "), beste.seite, beste.fps, t.elapsed().as_secs_f64()));
            Ok(Plan { note: guete.mittel, stufe: guete.stufe, besser: None, ..beste })
        }
    }
}

/// Nummer der Fassung, die nach den Proben am besten aussieht.
fn waehle(plaene: &[Plan], werte: &[probes::Guete]) -> Option<usize> {
    // Der Schnitt allein lobt große Bilder, die an schweren Stellen zerfallen. Deshalb zählt die schwächste Sekunde genauso viel.
    let ansehnlich = |g: &probes::Guete| g.mittel >= ANSEHNLICH.0 && g.schwach >= ANSEHNLICH.1;
    // Mehr als 60 Bilder/s kann kaum ein Empfänger zeigen: nur, wenn es nichts anderes gibt
    let wert = |k: usize| (werte[k].mittel + werte[k].schwach) / 2.0 - if plaene[k].fps > 61.0 { 100.0 } else { 0.0 } + if plaene[k].fps > 45.0 && ansehnlich(&werte[k]) { FLUESSIG } else { 0.0 };
    let n = plaene.len().min(werte.len());
    let hoechster = (0..n).map(wert).fold(f64::MIN, f64::max);
    // Fast gleich gut: lieber flüssig. Sieht es ohnehin sehr gut aus, dann das größere Bild, sonst das kleinere: Das ist schneller fertig
    // und übersteht schwere Stellen besser.
    let nah: Vec<usize> = (0..n).filter(|&k| wert(k) >= hoechster - KNAPP).collect();
    let gross = nah.iter().all(|&k| werte[k].mittel >= SEHR_GUT);
    nah.into_iter().max_by(|&a, &b| {
        let (a, b) = (&plaene[a], &plaene[b]);
        a.fps.total_cmp(&b.fps).then(if gross { a.seite.cmp(&b.seite) } else { b.seite.cmp(&a.seite) })
    })
}

/// Der Plan zu einer Fassung, die in „Wunschgröße“ gewählt wurde.
fn gewaehlt(i: &MediaInfo, w: &Wunsch, laenge: f64, (seite, fps, stufe): (u32, f64, f64)) -> Option<Plan> {
    let l = raster(i, w, laenge, &[seite])?;
    l.into_iter().find(|p| p.art == Art::Rechnen && p.seite == seite && (p.fps - fps).abs() < 0.01).map(|p| Plan { stufe, ..p })
}

/// Für „Wunschgröße“: was herauskommt wie in der Vorschau, dazu jede geprobte Fassung mit gemessener Güte und Bildern aus dem Video.
/// Dieselbe Frage kommt sofort aus dem Zwischenspeicher.
fn fassungen(tools: &Tools, ctx: &Ctx, quelle: &Path, w: &Wunsch) -> Result<Value, String> {
    let i = probe(tools, quelle)?;
    let p = plane(&i, w)?;
    let mut raus = p.als_json();
    raus["varianten"] = json!([]);
    let Some((bezug, plaene)) = kandidaten(&i, w, p.laenge).filter(|k| p.art == Art::Rechnen && !k.1.is_empty() && tools.vmaf_cuda) else { return Ok(raus) };
    let ordner = crate::media::cached(quelle, &format!("probes1-{:?}", Wunsch { wahl: None, name: String::new(), huelle: String::new(), ..w.clone() }), "probes")?;
    if let Some(v) = std::fs::read_to_string(ordner.join("probes.json")).ok().and_then(|t| serde_json::from_str(&t).ok()) {
        return Ok(v);
    }
    // Jede Messung hat ihren eigenen Ordner, bis sie fertig ist: Eine abgelöste räumt sonst der neuen die Bilder weg
    static NR: AtomicU32 = AtomicU32::new(0);
    let bau = ordner.with_extension(format!("{}-{}.probes", std::process::id(), NR.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir_all(&bau).map_err(|e| e.to_string())?;
    let m = match probes::messen(tools, ctx, &i, w, quelle, &bezug, &plaene, Some(&bau)) {
        Ok(m) if !ctx.cancelled() => m,
        r => {
            let _ = std::fs::remove_dir_all(&bau);
            return Err(r.err().unwrap_or_else(|| ff::CANCELLED.into()));
        }
    };
    let _ = std::fs::remove_dir_all(&ordner);
    // Zeigt gerade ein Fenster die alten Bilder, bleiben die neuen einfach, wo sie sind
    let ordner = if std::fs::rename(&bau, &ordner).is_ok() { ordner } else { bau };
    let bilder = |name: String| (1..=m.stellen.len()).map(|n| ordner.join(format!("{name}-{n}.jpg"))).collect::<Vec<_>>();
    raus["varianten"] = plaene.iter().zip(&m.werte).enumerate().map(|(k, (p, g))| json!({ "seite": p.seite, "fps": p.fps, "breite": p.masse.0, "hoehe": p.masse.1,
        "mittel": g.mittel, "schwach": g.schwach, "stufe": g.stufe, "bild_k": bild_k(p), "deckel_k": p.deckel_k,
        "film": ordner.join(format!("v{k}.mp4")), "bilder": bilder(format!("v{k}")), "originale": bilder(format!("o{}", m.rate[k])) })).collect();
    raus["beste"] = json!(waehle(&plaene, &m.werte));
    raus["stellen"] = json!(m.stellen);
    raus["orte"] = json!(m.orte);
    raus["ton_k"] = json!(p.ton_k);
    raus["abstand"] = json!(jobs::ABSTAND);
    let _ = std::fs::write(ordner.join("probes.json"), raus.to_string());
    alte_proben_weg(&ordner);
    Ok(raus)
}

/// Bilder brauchen Platz: Nur die neuesten Proben bleiben liegen, der Rest geht spätestens beim Programmstart.
fn alte_proben_weg(neueste: &Path) {
    let Some(rd) = neueste.parent().and_then(|d| std::fs::read_dir(d).ok()) else { return };
    let mut l: Vec<(std::time::SystemTime, PathBuf)> = rd.flatten().map(|f| f.path()).filter(|p| ext_of(p) == "probes" && p != neueste)
        .filter_map(|p| Some((p.metadata().ok()?.modified().ok()?, p))).collect();
    l.sort_by_key(|x| std::cmp::Reverse(x.0));
    l.iter().skip(PROBEN_MAX - 1).for_each(|(_, p)| drop(std::fs::remove_dir_all(p)));
}

fn gerade(x: f64) -> u32 {
    ((x / 2.0).round() as u32).max(1) * 2
}

// --------------------------------------------------------------------------- Rechnen

/// `ausgabe` = folder for the result, empty = next to the original. Plan: { pfad, von, bis, mb, format, wahl, … }, see `Wunsch::lies`
pub fn auftrag(tools: &Tools, ctx: &Ctx, ausgabe: &Path, a: &Value, sink: &dyn Sink) -> Result<JobResult, String> {
    let (quelle, w) = (pfad(a), Wunsch::lies(a)?);
    let t = std::time::Instant::now();
    sink.progress("Datei lesen", 0.0, "");
    let i = ff::probe(tools, Some(ctx), &quelle)?;
    let p = plane(&i, &w)?;
    let mut raus = match p.art {
        Art::ZuLang => return Err(zu_lang(&p)),
        Art::Original => JobResult { outputs: vec![quelle.to_string_lossy().into_owned()], in_bytes: i.size, out_bytes: i.size, skipped: true, ..Default::default() },
        _ => {
            let p = match w.wahl.filter(|_| p.art == Art::Rechnen).and_then(|x| gewaehlt(&i, &w, p.laenge, x)) {
                Some(p) => p,
                None if p.art == Art::Rechnen => geprobt(tools, ctx, &i, &w, p, &quelle, sink)?,
                None => p,
            };
            let ordner = if ausgabe.as_os_str().is_empty() { quelle.parent().unwrap_or(Path::new("")) } else { ausgabe };
            let name = if w.name.is_empty() { quelle.file_stem().unwrap_or_default().to_string_lossy().into_owned() } else { w.name.replace(['\\', '/', ':', '*', '?', '"', '<', '>', '|'], "_") };
            let ziel = ordner.join(format!("{name}.{}", if w.huelle == "mkv" && p.art == Art::Rechnen { "mkv" } else { "mp4" }));
            rechne(tools, ctx, &i, &w, &p, &quelle, &ziel, false, sink)?
        }
    };
    raus.seconds = t.elapsed().as_secs_f64();
    Ok(raus)
}

/// Ein Auftrag der Warteschlange, der auf Wunschgröße gebracht wird (überwachte Ordner, `--max-mb`). Dieselben Angaben und Proben wie im Bereich „Wunschgröße“.
pub(crate) struct InDatei {
    w: Wunsch,
    p: Plan,
}

impl InDatei {
    /// None = die Datei passt schon und bleibt, wie sie ist.
    pub(crate) fn neu(i: &MediaInfo, angaben: &Value, bereich: Option<(f64, f64)>) -> Result<Option<InDatei>, String> {
        let mut w = Wunsch::lies(angaben)?;
        (w.von, w.bis) = bereich.unwrap_or_default();
        let p = plane(i, &w)?;
        match p.art {
            Art::ZuLang => Err(zu_lang(&p)),
            Art::Original => Ok(None),
            _ => Ok(Some(InDatei { w, p })),
        }
    }
    pub(crate) fn tempo(&self) -> f64 {
        self.w.tempo()
    }
    /// Schreibt das Ergebnis genau nach `ziel`.
    pub(crate) fn schreibe(&self, tools: &Tools, ctx: &Ctx, i: &MediaInfo, quelle: &Path, ziel: &Path, sink: &dyn Sink) -> Result<(), String> {
        let _ = std::fs::remove_file(ziel); // Rest von einem Absturz, sonst hieße das Ergebnis „… (2)“
        let p = if self.p.art == Art::Rechnen { geprobt(tools, ctx, i, &self.w, self.p.clone(), quelle, sink)? } else { self.p.clone() };
        let r = rechne(tools, ctx, i, &self.w, &p, quelle, ziel, true, sink)?;
        let da = Path::new(&r.outputs[0]);
        if da != ziel {
            jobs::finish_file(da, ziel)?;
        }
        Ok(())
    }
}

fn zu_lang(p: &Plan) -> String {
    match p.besser {
        Some(s) => format!("Dafür ist das Video zu lang. Nimm höchstens {s} Sekunden oder eine größere Grenze."),
        None => "Dafür ist das Video zu lang. Nimm ein kürzeres Stück oder eine größere Grenze.".into(),
    }
}

/// `innen`: läuft in einem Auftrag der Warteschlange, der den Merkzettel selbst schreibt.
#[allow(clippy::too_many_arguments)]
fn rechne(tools: &Tools, ctx: &Ctx, i: &MediaInfo, w: &Wunsch, p: &Plan, quelle: &Path, ziel: &Path, innen: bool, sink: &dyn Sink) -> Result<JobResult, String> {
    let mut letzter = String::new();
    // Gemessen wird immer am fertigen Stück. Passt es wider Erwarten nicht, geht es mit weniger Bild noch einmal los.
    for n in 0..4 {
        let plan = if n == 0 { Some(p.clone()) } else { stufe(i, w, p.laenge, n - 1) };
        let Some(plan) = plan else { break };
        let mut auftrag = auftrag_fuer(i, w, &plan, quelle, ziel)?;
        auftrag.innen = innen;
        let r = jobs::run_job(tools, ctx, &auftrag, sink);
        if ctx.cancelled() {
            if let Ok(r) = &r {
                r.outputs.iter().for_each(|f| drop(std::fs::remove_file(f))); // gerade erst angelegt
            }
            return Err(ff::CANCELLED.into());
        }
        match r {
            Ok(mut r) => {
                let f = PathBuf::from(r.outputs.first().ok_or("Es kam keine Datei heraus.")?);
                let bytes = f.metadata().map_err(|e| e.to_string())?.len();
                if bytes > 0 && bytes as f64 <= w.grenze() {
                    r.out_bytes = bytes;
                    r.note = json!({ "seite": plan.seite, "fps": plan.fps, "art": plan.als_json()["art"] }).to_string();
                    return Ok(r);
                }
                let _ = std::fs::remove_file(&f);
                letzter = format!("{:.2} MB", bytes as f64 / 1e6);
                sink.log(&format!("Noch zu groß ({letzter}), nächster Versuch mit weniger Bild."));
            }
            Err(e) if e.contains("zu wenig. Bitte") || e.contains("zu klein. Bitte mehr MB") => letzter = e,
            Err(e) => return Err(e),
        }
    }
    Err(format!("Das Video passt nicht unter die Grenze. Nimm ein kürzeres Stück oder eine größere Grenze. ({letzter})"))
}

fn auftrag_fuer(i: &MediaInfo, w: &Wunsch, p: &Plan, quelle: &Path, ziel: &Path) -> Result<Job, String> {
    let (b, h) = w.masse(i);
    // `scale_h` ist immer die Höhe, geplant wird mit der kurzen Seite
    let hoehe = if p.masse == (b, h) { 0 } else { p.masse.1 };
    let packen = p.art == Art::Umpacken;
    // Ist die Grenze weit weg, reicht ein Durchlauf mit fester Bitrate. Genau treffen muss er sie nicht, gemessen wird trotzdem.
    let locker = p.bytes < w.grenze() * 0.75;
    let stueck: Vec<Value> = w.bereich(i.duration).map(|(a, b)| json!({ "start": a, "end": b })).into_iter().collect();
    let viele = i.audio.len() > 1;
    let ton = if i.audio.is_empty() { "none" } else if packen && !viele && matches!(i.audio[0].codec.as_str(), "aac" | "mp3") { "copy" } else { "aac" };
    // Gemessen am 2026-12-27: P4 sieht aus wie P6 und braucht die halbe Zeit. Die Bitverteilung im Bild (AQ) kostet
    // bei so wenig Bitrate in Stärke 8 drei bis elf VMAF-Punkte. Schlüsselbilder alle 5 statt 2 s bringen noch einen halben.
    let mut auftrag = json!({ "id": "size", "input": quelle, "output": ziel, "segments": stueck, "join": true, "mode": if packen { "copy" } else { "simple" },
        "video": { "codec": w.codec(), "preset": "p4", "tune": "hq", "aq_strength": 1, "ten_bit": false, "rc": if locker { "bitrate" } else { "size" }, "size_mb": p.bytes / 1048576.0, "cq": 24, "start_cq": p.stufe, "bitrate_k": bild_k(p), "multipass": true,
            "scale_h": hoehe, "fps": if p.fps < w.rate(i) - 0.01 { p.fps } else { 0.0 }, "gop_s": 5, "tonemap": true },
        "smart": { "target": "vmaf", "vmaf": 93, "percent": 50, "size_mb": p.bytes / 1048576.0, "bitrate_k": 3000, "probes": [26, 38], "workers": 6, "min_scene": 2, "max_scene": 10, "scene_threshold": 8,
            "refine": 1, "tol_low": 0.5, "tol_high": 1.5, "measure": "auto", "subsample": 0, "keep_work": false, "report": false },
        "audio": { "mode": ton, "bitrate_k": if packen { 160 } else { p.ton_k.max(64) }, "first_only": false, "mix": viele, "stereo": true },
        // Ohne die Angaben der Quelle: Handyvideos nennen darin oft den Aufnahmeort
        "subs": false, "metadata": w.angaben, "tag": w.tag, "overwrite": false, "on_exists": "rename", "faststart": true });
    if !packen {
        for (k, eigenes) in [("video", &w.video), ("audio", &w.ton)] {
            if eigenes.is_object() {
                misch(&mut auftrag[k], eigenes.clone());
            }
        }
        if p.ton_k == 0 {
            auftrag["audio"]["mode"] = json!("none");
        }
    }
    serde_json::from_value(auftrag).map_err(|e| e.to_string())
}

/// Überschreibt einzelne Felder, auch verschachtelte.
fn misch(ziel: &mut Value, neu: Value) {
    match (ziel, neu) {
        (Value::Object(z), Value::Object(n)) => n.into_iter().for_each(|(k, v)| misch(z.entry(k).or_insert(Value::Null), v)),
        (z, n) => *z = n,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ff::AudioInfo;

    fn info(b: u32, h: u32, fps: f64, dauer: f64, mbit: f64, codec: &str, pfad: &str) -> MediaInfo {
        let ton = AudioInfo { codec: "aac".into(), channels: 2, ..Default::default() };
        MediaInfo { path: pfad.into(), width: b, height: h, fps, duration: dauer, size: (dauer * mbit * 125_000.0) as u64, bitrate: mbit * 1e6, codec: codec.into(), pix_fmt: "yuv420p".into(), audio: vec![ton], ..Default::default() }
    }
    fn w(von: f64, bis: f64, mb: f64) -> Wunsch {
        Wunsch { von, bis, mb, ..Default::default() }
    }

    #[test]
    fn aufloesung_und_rate_passen_zu_laenge_und_grenze() {
        let i = info(2560, 1440, 120.0, 300.0, 25.0, "av1", "a.mp4");
        let p = |s: f64, mb: f64| plane(&i, &w(300.0 - s, 300.0, mb)).unwrap();
        let kurz = |x: &Plan| (x.masse, x.fps, x.als_json()["guete"].as_str().unwrap().to_string());
        assert_eq!(kurz(&p(15.0, 20.0)), ((1920, 1080), 60.0, "gut".into()));
        assert_eq!(kurz(&p(30.0, 20.0)), ((1280, 720), 60.0, "weicher".into()));
        assert_eq!(kurz(&p(30.0, 50.0)), ((1920, 1080), 60.0, "gut".into()));
        let lang = p(120.0, 10.0);
        assert_eq!((kurz(&lang).2.as_str(), lang.besser), ("matsch", Some(30)));
        assert_eq!(lang.fps, 30.0);
        for s in [15.0, 30.0, 60.0, 299.0] {
            for mb in [10.0, 20.0, 50.0, 500.0] {
                assert!(p(s, mb).bytes <= mb * 0.98e6, "{s} {mb}");
            }
        }
        assert!(p(15.0, 500.0).bytes < 40e6, "nicht künstlich aufblasen");
        let rc = |s: f64, mb: f64| { let x = w(300.0 - s, 300.0, mb); auftrag_fuer(&i, &x, &plane(&i, &x).unwrap(), Path::new("a.mp4"), Path::new("b.mp4")).unwrap().video.rc };
        assert_eq!((rc(15.0, 500.0).as_str(), rc(30.0, 20.0).as_str()), ("bitrate", "size"), "nur ohne Druck ein einziger Durchlauf");
        assert!(stufe(&MediaInfo { bitrate: 2e6, ..i.clone() }, &w(0.0, 0.0, 500.0), 30.0, 0).unwrap().bytes < 13e6, "nie mehr als das Anderthalbfache der Quelle");
    }

    /// Überwachte Ordner: Passt es schon, wird nichts gerechnet. Ist es zu lang, kommt ein Fehler statt einer matschigen Datei.
    #[test]
    fn auftrag_der_warteschlange() {
        let neu = |i: &MediaInfo, a: Value, b| InDatei::neu(i, &a, b);
        let klein = info(1920, 1080, 60.0, 10.0, 4.0, "h264", "a.mp4");
        assert!(neu(&klein, json!({ "mb": 10 }), None).unwrap().is_none(), "5 MB passen in 10 MB");
        assert!(neu(&klein, json!({ "mb": 10, "video": { "speed": 2.0 } }), None).unwrap().is_some_and(|x| x.tempo() == 2.0 && x.p.art == Art::Rechnen), "schneller heißt neu rechnen");
        assert!(neu(&klein, json!({ "mb": 10 }), Some((2.0, 5.0))).unwrap().is_some_and(|x| (x.w.von, x.w.bis) == (2.0, 5.0)));
        let gross = info(2560, 1440, 60.0, 30.0, 50.0, "av1", "a.mkv");
        assert!(neu(&gross, json!({ "mb": 10, "format": "av1", "seite": 720, "fps": 30 }), None).unwrap().is_some_and(|x| x.p.art == Art::Rechnen && (x.p.seite, x.p.fps) == (720, 30.0)));
        assert!(neu(&info(2560, 1440, 60.0, 36000.0, 50.0, "av1", "a.mkv"), json!({ "mb": 1 }), None).err().unwrap().contains("zu lang"));
        assert!(neu(&klein, json!({}), None).is_err(), "ohne Größe");
    }

    #[test]
    fn hochkant_breit_und_klein() {
        let p = plane(&info(1080, 1920, 60.0, 60.0, 30.0, "h264", "a.mp4"), &w(0.0, 0.0, 20.0)).unwrap();
        assert!(p.masse.0 < p.masse.1 && p.masse.0 == p.seite, "{p:?}");
        let j = auftrag_fuer(&info(1080, 1920, 60.0, 60.0, 30.0, "h264", "a.mp4"), &w(0.0, 0.0, 20.0), &p, Path::new("a.mp4"), Path::new("b.mp4")).unwrap();
        assert_eq!(j.video.scale_h, p.masse.1, "scale_h ist die Höhe");
        let p = plane(&info(5120, 1440, 60.0, 10.0, 60.0, "hevc", "a.mp4"), &w(0.0, 9.0, 500.0)).unwrap();
        assert!(p.masse.0 <= 4096, "{p:?}");
        let p = plane(&info(640, 360, 30.0, 60.0, 8.0, "h264", "a.mp4"), &w(0.0, 0.0, 20.0)).unwrap();
        assert_eq!((p.masse, p.fps, p.note >= GUT), ((640, 360), 30.0, true), "Kleines wird nie größer");
    }

    #[test]
    fn was_passt_wird_nicht_neu_gerechnet() {
        let art = |i: &MediaInfo, x: Wunsch| plane(i, &x).unwrap().art;
        let klein = info(1920, 1080, 60.0, 10.0, 8.0, "h264", "a.mp4");
        assert_eq!(art(&klein, w(0.0, 0.0, 20.0)), Art::Original);
        assert_eq!(art(&klein, w(0.0, 10.0, 20.0)), Art::Original, "bis zum Ende ist das ganze Video");
        assert_eq!(art(&klein, w(0.0, 0.0, 10.0)), Art::Original, "genau auf der Grenze");
        assert_eq!(art(&klein, w(0.0, 0.0, 9.9)), Art::Rechnen);
        assert_eq!(art(&klein, w(2.0, 8.0, 20.0)), Art::Rechnen);
        let mut mkv = info(1920, 1080, 60.0, 10.0, 8.0, "av1", "a.mkv");
        assert_eq!(art(&mkv, w(0.0, 0.0, 20.0)), Art::Umpacken);
        mkv.path = "a.mp4".into();
        mkv.audio.push(mkv.audio[0].clone());
        assert_eq!(art(&mkv, w(0.0, 0.0, 20.0)), Art::Umpacken, "zwei Tonspuren müssen gemischt werden");
        mkv.codec = "mpeg4".into();
        assert_eq!(art(&mkv, w(0.0, 0.0, 20.0)), Art::Rechnen);
    }

    #[test]
    fn viel_zu_lang_wird_vorher_gesagt() {
        let i = info(1920, 1080, 60.0, 7200.0, 20.0, "h264", "a.mp4");
        let p = plane(&i, &w(0.0, 0.0, 10.0)).unwrap();
        assert_eq!((p.art, p.besser), (Art::ZuLang, Some(30)));
        assert!(plane(&MediaInfo::default(), &w(0.0, 0.0, 10.0)).is_err());
        assert!(Wunsch::lies(&json!({ "mb": 0 })).is_err() && Wunsch::lies(&json!({ "mb": 10, "von": -3 })).unwrap().von == 0.0);
    }

    #[test]
    fn aufnahmeort_geht_nie_mit_hinaus() {
        let mut i = info(1920, 1080, 60.0, 10.0, 8.0, "h264", "a.mp4");
        assert_eq!(plane(&i, &w(0.0, 0.0, 20.0)).unwrap().art, Art::Original);
        i.place = true;
        let p = plane(&i, &w(0.0, 0.0, 20.0)).unwrap();
        assert_eq!(p.art, Art::Umpacken);
        let j = auftrag_fuer(&i, &w(0.0, 0.0, 20.0), &p, Path::new("a.mp4"), Path::new("b.mp4")).unwrap();
        assert_eq!((j.mode.as_str(), j.metadata), ("copy", false), "ohne Angaben, ohne neu zu rechnen");
        assert_eq!(plane(&i, &Wunsch { angaben: true, ..w(0.0, 0.0, 20.0) }).unwrap().art, Art::Original, "wer die Angaben behalten will, behält auch die Datei");
        assert!(["location", "location-eng", "com.apple.quicktime.location.iso6709", "\u{a9}xyz"].iter().all(|k| ff::names_place(k)));
        assert!(!["major_brand", "creation_time", "title"].iter().any(|k| ff::names_place(k)));
    }

    #[test]
    fn proben_gehen_von_der_schaetzung_nach_oben() {
        let k = |i: &MediaInfo, mb: f64| {
            let (bezug, l) = kandidaten(i, &w(0.0, 0.0, mb), i.duration).unwrap();
            ((bezug.seite, bezug.fps), l.iter().map(|p| (p.seite, p.fps)).collect::<Vec<_>>())
        };
        // die vier Clips aus dem Vergleich vom 2026-12-27, bei denen die Schätzung danebenlag
        assert_eq!(k(&info(3840, 1608, 24.0, 45.0, 21.0, "h264", "a.mp4"), 10.0), ((1080, 24.0), vec![(540, 24.0), (720, 24.0), (1080, 24.0)]));
        let (bezug, l) = k(&info(1920, 1080, 60.0, 60.0, 4.2, "h264", "a.mp4"), 10.0);
        assert_eq!(bezug, (1080, 60.0));
        assert!(l.contains(&(1080, 60.0)) && l.contains(&(720, 60.0)) && l.iter().any(|p| p.1 == 30.0) && l.len() <= 4, "{l:?}");
        // genug Platz: Es gibt nichts zu messen
        assert_eq!(k(&info(1920, 1080, 30.0, 8.0, 60.0, "h264", "a.mp4"), 50.0).1.len(), 1);
        for mb in [10.0, 20.0, 50.0] {
            for i in [info(2560, 1440, 120.0, 30.0, 50.0, "av1", "a.mp4"), info(1080, 1920, 60.0, 90.0, 30.0, "h264", "a.mp4"), info(640, 360, 30.0, 600.0, 8.0, "h264", "a.mp4")] {
                let (_, l) = kandidaten(&i, &w(0.0, 0.0, mb), i.duration).unwrap();
                assert!(l.len() <= 4 && l.iter().all(|p| p.bytes <= mb * 0.98e6 && p.masse.0 % 2 + p.masse.1 % 2 == 0), "{l:?}");
            }
        }
    }

    #[test]
    fn av1_darf_groesser_und_schaerfer() {
        let i = info(3840, 2160, 60.0, 60.0, 60.0, "h264", "a.mp4");
        let mit = |mb: f64, av1: bool| Wunsch { codec: if av1 { "av1" } else { "h264" }.into(), ..w(0.0, 0.0, mb) };
        let k = |mb: f64, av1: bool| kandidaten(&i, &mit(mb, av1), 60.0).unwrap();
        assert_eq!((k(400.0, false).0.masse, k(400.0, true).0.masse), ((1920, 1080), (3840, 2160)));
        let beste = |av1: bool| stufe(&i, &mit(25.0, av1), 60.0, 0).unwrap();
        assert!(k(400.0, true).1.iter().any(|p| p.seite == 2160) && beste(true).codec == "av1");
        let hd = info(1920, 1080, 60.0, 60.0, 30.0, "h264", "a.mp4");
        let n = |av1: bool| raster(&hd, &mit(20.0, av1), 60.0, &[1080]).unwrap()[0].note;
        assert!(n(true) > n(false) + 5.0, "gleiche Größe, besseres Bild");
        let w = mit(20.0, true);
        let j = auftrag_fuer(&hd, &w, &plane(&hd, &w).unwrap(), Path::new("a.mp4"), Path::new("b.mp4")).unwrap();
        assert_eq!(j.video.codec, "av1");
    }

    #[test]
    fn gewaehlte_fassung_wird_genommen() {
        let i = info(1920, 1080, 60.0, 60.0, 30.0, "h264", "a.mp4");
        let w = Wunsch::lies(&json!({ "mb": 20, "format": "h264", "wahl": { "seite": 720, "fps": 30.0, "stufe": 31.5 } })).unwrap();
        assert_eq!((w.codec(), w.wahl), ("h264", Some((720, 30.0, 31.5))));
        let p = gewaehlt(&i, &w, 60.0, w.wahl.unwrap()).unwrap();
        assert_eq!((p.masse, p.fps, p.stufe), ((1280, 720), 30.0, 31.5));
        assert!(gewaehlt(&i, &w, 60.0, (1440, 60.0, 30.0)).is_none(), "größer als die Quelle gibt es nicht");
    }

    #[test]
    fn wunschgroesse_bietet_120_bilder_und_feste_fassungen() {
        let i = info(2560, 1440, 120.0, 30.0, 50.0, "av1", "a.mp4");
        let k = |w: Wunsch| kandidaten(&i, &w, 30.0).map(|(b, l)| (b.fps, l.iter().map(|p| (p.seite, p.fps)).collect::<Vec<_>>())).unwrap();
        let (bezug, l) = k(w(0.0, 0.0, 40.0));
        assert_eq!(bezug, 120.0);
        assert!(l.iter().filter(|p| p.1 == 120.0).count() == 1 && l.iter().any(|p| p.1 == 60.0) && l.iter().any(|p| p.1 == 30.0) && l.len() <= 4, "{l:?}");
        assert_eq!(k(Wunsch { seite: 1440, fps: 120.0, ..w(0.0, 0.0, 40.0) }).1, vec![(1440, 120.0)], "festgelegt gilt, auch in H.264");
        assert!(k(Wunsch { seite: 720, ..w(0.0, 0.0, 40.0) }).1.iter().all(|p| p.0 == 720));
        assert_eq!(k(Wunsch { fps: 24.0, ..w(0.0, 0.0, 40.0) }).0, 24.0);
        // von selbst empfohlen werden 120 nie
        let plaene = kandidaten(&i, &w(0.0, 0.0, 40.0), 30.0).unwrap().1;
        let gut: Vec<_> = plaene.iter().map(|_| probes::Guete { mittel: 95.0, schwach: 93.0, stufe: 20.0 }).collect();
        assert_eq!(plaene[waehle(&plaene, &gut).unwrap()].fps, 60.0);
        assert_eq!(plane(&i, &w(0.0, 0.0, 40.0)).unwrap().fps, 60.0);
    }

    /// `--height` on the command line: at most this many lines, the best size below that is still searched.
    #[test]
    fn height_limit_counts_lines() {
        let sizes = |i: &MediaInfo, max_h: u32| kandidaten(i, &Wunsch { max_h, ..w(0.0, 0.0, 60.0) }, 30.0).map(|(b, l)| (b.masse, l.iter().map(|p| p.masse.1).max().unwrap())).unwrap();
        let wide = info(2560, 1440, 60.0, 30.0, 50.0, "av1", "a.mp4");
        assert_eq!(sizes(&wide, 900), ((1600, 900), 900));
        assert_eq!(sizes(&wide, 4320), sizes(&wide, 0), "no limit below the source");
        let (masse, most) = sizes(&info(1080, 1920, 60.0, 30.0, 30.0, "h264", "a.mp4"), 1280);
        assert!(masse == (720, 1280) && most <= 1280, "upright: the long side counts, {masse:?} {most}");
    }

    #[test]
    fn eigene_einstellungen_kommen_an() {
        let i = info(1920, 1080, 60.0, 60.0, 30.0, "h264", "a.mp4");
        let w = Wunsch::lies(&json!({ "mb": 20, "format": "hevc", "video": { "preset": "p7", "crop": { "x": 656, "y": 0, "w": 608, "h": 1080 }, "speed": 2, "codec": "av1", "scale_h": 5 },
            "ton": { "mode": "opus", "bitrate_k": 64 }, "angaben": true })).unwrap();
        assert!(w.eigenes() && w.codec() == "hevc" && w.video.get("scale_h").is_none(), "Unbekanntes und Festgelegtes bleibt draußen: {w:?}");
        let p = plane(&i, &w).unwrap();
        assert_eq!((p.laenge, p.ton_k, p.masse.0 < p.masse.1), (30.0, 64, true), "doppelt so schnell ist halb so lang: {p:?}");
        let j = auftrag_fuer(&i, &w, &p, Path::new("a.mp4"), Path::new("b.mp4")).unwrap();
        assert_eq!((j.video.codec.as_str(), j.video.preset.as_str(), j.video.speed, j.audio.mode.as_str(), j.metadata), ("hevc", "p7", 2.0, "opus", true));
        let stumm = Wunsch { ton: json!({ "mode": "none" }), ..w.clone() };
        assert_eq!(plane(&i, &stumm).unwrap().ton_k, 0);
        assert!(bild_k(&plane(&i, &stumm).unwrap()) >= bild_k(&p));
        // nichts eingestellt: weiter wie bisher
        assert!(!Wunsch::lies(&json!({ "mb": 20, "video": { "preset": "p5" }, "ton": {} })).unwrap().eigenes());
    }

    #[test]
    fn die_beste_fassung_ist_ansehnlich_und_fluessig() {
        let i = info(1920, 1080, 60.0, 60.0, 30.0, "h264", "a.mp4");
        let l = raster(&i, &w(0.0, 0.0, 20.0), 60.0, &[1080, 720]).unwrap(); // 1080p60, 1080p30, 720p60, 720p30
        let g = |x: [(f64, f64); 4]| x.map(|(mittel, schwach)| probes::Guete { mittel, schwach, stufe: 30.0 });
        let beste = |x| waehle(&l, &g(x)).map(|k| (l[k].seite, l[k].fps));
        assert_eq!(beste([(90.0, 85.0), (93.0, 90.0), (90.5, 85.5), (91.0, 86.0)]), Some((1080, 60.0)), "sehr gut: großes Bild und flüssig");
        assert_eq!(beste([(60.0, 40.0), (74.0, 60.0), (66.0, 50.0), (73.5, 60.0)]), Some((720, 30.0)), "schwer: lieber klein und sauber");
        assert_eq!(waehle(&[], &[]), None);
    }

    #[test]
    fn einzelne_felder_lassen_sich_ueberschreiben() {
        let mut a = json!({ "video": { "gop_s": 2, "codec": "h264" }, "id": "x" });
        misch(&mut a, json!({ "video": { "gop_s": 5 }, "neu": [1] }));
        assert_eq!(a, json!({ "video": { "gop_s": 5, "codec": "h264" }, "id": "x", "neu": [1] }));
    }

    #[test]
    fn naechster_versuch_ist_immer_kleiner() {
        let i = info(2560, 1440, 60.0, 30.0, 40.0, "h264", "a.mp4");
        let last = |p: Plan| p.seite as f64 * p.seite as f64 * p.fps;
        let l: Vec<f64> = (0..3).map(|n| last(stufe(&i, &w(0.0, 0.0, 20.0), 30.0, n).unwrap())).collect();
        assert!(l[0] > l[1] && l[1] > l[2], "{l:?}");
    }
}
