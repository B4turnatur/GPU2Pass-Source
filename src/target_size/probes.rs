// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Samples for the target size: Welche Auflösung und Bildrate bei diesem Video und dieser Grenze wirklich am besten aussieht.
//! Die Tabelle in target_size.rs stammt aus schnellen Spielszenen und wählt bei ruhigen Videos viel zu klein. Deshalb werden ein paar kurze
//! Stellen in mehreren Auflösungen encodiert, wieder auf volle Größe gebracht und mit dem Original verglichen, alles auf der Karte.
//! Ein Aufruf von ffmpeg encodiert alle Fassungen zugleich, danach misst je Fassung ein eigener. Geht etwas schief, gilt die Tabelle.
//! Für „Wunschgröße“ legt ein weiterer Aufruf von jeder Stelle ein Bild je Fassung und eins vom Original ab.

use super::{auftrag_fuer, bild_k, Plan, Wunsch};
use crate::ff::{self, Ctx, MediaInfo, Tools};
use crate::filter::{self, Cut};
use crate::jobs::{self, Scratch, VideoOpts, ABSTAND, BASE_ARGS};
use serde_json::{json, Value};
use std::path::Path;

/// Länge einer Stelle in Sekunden
const STUECK: f64 = 1.0;
/// Um so viele Stufen vorsichtiger beginnt die Suche nach der Größe: Knapp darunter ist fertig, knapp darüber kostet einen zweiten Versuch.
const VORSICHT: f64 = 0.6;
/// Mit so viel Bitrate mehr oder weniger rechnet der Encoder ungefähr, wenn eine Stelle schwerer oder leichter ist als der Schnitt.
const NACHGEBEN: f64 = 0.8;

/// Wo geprobt wird, (Beginn, Länge) in Sekunden, und wie schwer diese Stellen zusammen sind (1 = wie das ganze Stück).
#[derive(Debug, PartialEq)]
struct Stichprobe {
    orte: Vec<(f64, f64)>,
    schwere: f64,
}

/// Gleichmäßig verteilte Stellen und die schwerste dazu. Wie schwer eine Stelle ist, verraten die Paketgrößen der Quelle (Zeit, Bytes).
/// Ohne sie gelten alle Stellen als gleich schwer. Kurze Stücke werden ganz genommen.
fn stichprobe(von: f64, laenge: f64, pakete: &[(f64, f64)]) -> Stichprobe {
    let n = ((laenge / 8.0).round() as usize).clamp(3, 5);
    if laenge <= n as f64 * STUECK * 1.6 {
        return Stichprobe { orte: vec![(von, laenge)], schwere: 1.0 };
    }
    let mut orte: Vec<(f64, f64)> = (0..n).map(|k| (von + laenge * (k as f64 + 0.5) / n as f64 - STUECK / 2.0, STUECK)).collect();
    let bytes = |ab: f64, lang: f64| jobs::bytes_in(pakete, ab, lang);
    let ganz = bytes(von, laenge) / laenge;
    if ganz <= 0.0 {
        return Stichprobe { orte, schwere: 1.0 };
    }
    let schritte = ((laenge - STUECK) / 0.25) as usize;
    if let Some(ab) = (0..=schritte).map(|k| von + k as f64 * 0.25).max_by(|a, b| bytes(*a, STUECK).total_cmp(&bytes(*b, STUECK))) {
        orte.retain(|o| (o.0 - ab).abs() >= STUECK); // was sich überschneidet, weicht der schwersten Stelle
        orte.push((ab, STUECK));
        orte.sort_by(|a, b| a.0.total_cmp(&b.0));
    }
    let hier = orte.iter().map(|o| bytes(o.0, o.1)).sum::<f64>() / orte.iter().map(|o| o.1).sum::<f64>();
    Stichprobe { orte, schwere: hier / ganz }
}

/// Wie gut eine Fassung im Schnitt und in ihrer schwächsten Sekunde aussieht (VMAF).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Guete {
    pub mittel: f64,
    pub schwach: f64,
    /// Qualitätsstufe, mit der das ganze Stück ungefähr die geplante Größe bekommt
    pub stufe: f64,
}

pub(super) struct Messung {
    /// je Plan
    pub werte: Vec<Guete>,
    /// je Plan: zu welchen Originalbildern er gehört (`o{rate}-…`), bei 60 und 30 Bildern/s sind es verschiedene
    pub rate: Vec<usize>,
    /// Zeiten in der Quelle, von denen es Bilder gibt: `o{rate}-{n}.jpg` und `v{plan}-{n}.jpg`, n ab 1
    pub stellen: Vec<f64>,
    /// je Stelle: (Beginn in der Quelle, Länge, Beginn im Film `v{plan}.mp4`)
    pub orte: Vec<(f64, f64, f64)>,
}

/// Was die Filter wissen müssen, ohne dass dafür eine Datei nötig ist (so bleibt es prüfbar).
struct Aufbau {
    /// je Stelle: Filter von der Quelle bis zum Bild in Bezugsgröße im Arbeitsspeicher
    kette: String,
    /// Bezugsgröße, wie gespeichert
    bezug: (u32, u32),
    /// verschiedene Bildraten, die höchste zuerst; danach gibt es je Rate eine Bezugsdatei
    raten: Vec<f64>,
    /// je Fassung: Größe wie gespeichert und Nummer der Rate
    fassungen: Vec<((u32, u32), usize)>,
}

impl Aufbau {
    fn encoden(&self, stellen: usize) -> String {
        let mut g = String::new();
        for k in 0..stellen {
            g += &format!("[{k}:V:0]{},setpts=PTS-STARTPTS[s{k}];", self.kette);
        }
        (0..stellen).for_each(|k| g += &format!("[s{k}]"));
        g += &if stellen > 1 { format!("concat=n={stellen}:v=1:a=0,split={}", self.raten.len()) } else { format!("split={}", self.raten.len()) };
        (0..self.raten.len()).for_each(|r| g += &format!("[g{r}]"));
        for (r, rate) in self.raten.iter().enumerate() {
            let dazu: Vec<usize> = (0..self.fassungen.len()).filter(|&k| self.fassungen[k].1 == r).collect();
            let fps = if r > 0 { format!("fps={rate},") } else { String::new() };
            g += &format!(";[g{r}]{fps}split={}[b{r}]", dazu.len() + 1);
            dazu.iter().for_each(|k| g += &format!("[a{k}]"));
            for k in dazu {
                let (w, h) = self.fassungen[k].0;
                g += &if (w, h) == self.bezug { format!(";[a{k}]null[c{k}]") } else { format!(";[a{k}]hwupload_cuda,scale_cuda={w}:{h}:interp_algo=lanczos[c{k}]") };
            }
        }
        g
    }

    /// Eingang 0 ist die Fassung, Eingang 1 das Original in Bezugsgröße.
    fn messen(&self, name: &str) -> String {
        let (w, h) = self.bezug;
        let norm = "settb=AVTB,setpts=N"; // Bilder über ihre Nummer paaren, nicht über die Zeit
        format!(
            "[0:v:0]{norm},scale_cuda={w}:{h}:interp_algo=lanczos:format=yuv420p[d];[1:v:0]{norm},scale_cuda={w}:{h}:format=yuv420p[r];\
             [d][r]libvmaf_cuda=log_fmt=json:log_path={name}:model=version=vmaf_v0.6.1:shortest=1[o]"
        )
    }
}

/// VMAF jeder Fassung gegen das Original in Bezugsgröße. `bezug` = der Plan mit der größten erlaubten Auflösung und der höchsten Bildrate.
/// `bilder` = Ordner, in den Vergleichsbilder kommen.
#[allow(clippy::too_many_arguments)]
pub(super) fn messen(tools: &Tools, ctx: &Ctx, i: &MediaInfo, w: &Wunsch, quelle: &Path, bezug: &Plan, plaene: &[Plan], bilder: Option<&Path>) -> Result<Messung, String> {
    let ordner = Scratch::new()?;
    // Geprobt wird in normalem Tempo und ohne Blenden: Wie das Bild aussieht, ändert sich dadurch nicht
    let v = VideoOpts { speed: 1.0, fade_in: 0.0, fade_out: 0.0, ..auftrag_fuer(i, w, bezug, quelle, quelle)?.video };
    let cpu = filter::needs_cpu(&v, i);
    // Auf der Karte bleibt das Bild so gedreht, wie es gespeichert ist
    let gedreht = !cpu && i.rotation % 180 == 90;
    let lage = |(b, h): (u32, u32)| if gedreht { (h & !1, b & !1) } else { (b & !1, h & !1) };
    let kette = if cpu {
        if filter::wants_sdr(&v, i) {
            std::fs::write(ordner.0.join(filter::LUT_FILE), filter::sdr_lut(i.trc == "arib-std-b67")).map_err(|e| e.to_string())?;
        }
        let (vorn, hinten) = filter::cpu_chain(&v, i, &Cut { seg: Some((0.0, STUECK)), len: STUECK, first: true, last: true }, false);
        vorn.into_iter().chain(hinten).collect::<Vec<_>>().join(",")
    } else {
        let laden = if !i.deep() { "hwdownload,format=nv12,format=yuv420p" } else if filter::deep_out(&v, i) { "hwdownload,format=p010le,format=yuv420p" } else { "hwdownload,format=yuv420p" };
        filter::gpu_chain(&v, i).into_iter().chain([laden.to_string()]).collect::<Vec<_>>().join(",")
    };
    let mut raten: Vec<f64> = vec![bezug.fps];
    plaene.iter().for_each(|p| if !raten.contains(&p.fps) { raten.push(p.fps) });
    let bau = Aufbau {
        kette,
        bezug: lage(bezug.masse),
        fassungen: plaene.iter().map(|p| (lage(p.masse), raten.iter().position(|r| *r == p.fps).unwrap_or(0))).collect(),
        raten,
    };
    let Stichprobe { orte, schwere } = stichprobe(w.von, bezug.laenge * w.tempo(), &jobs::bildpakete(quelle));
    let mehr = schwere.powf(NACHGEBEN).clamp(0.5, 2.0);

    let karte = ["-init_hw_device", "cuda=gpu", "-filter_hw_device", "gpu"];
    let mut c = ff::cmd(&tools.ffmpeg);
    c.current_dir(&ordner.0).args(BASE_ARGS).args(karte);
    for (ab, lang) in &orte {
        c.args(["-hwaccel", "cuda", "-hwaccel_device", "gpu"]);
        if !cpu {
            c.args(["-hwaccel_output_format", "cuda", "-noautorotate"]);
        }
        c.args(["-ss", &format!("{ab:.3}"), "-t", &format!("{lang:.3}"), "-i"]).arg(quelle);
    }
    c.args(["-filter_complex", &bau.encoden(orte.len())]);
    let zeiten = ["-fps_mode", "passthrough", "-enc_time_base", "1:90000"];
    for r in 0..bau.raten.len() {
        c.args(["-map", &format!("[b{r}]"), "-c:v", "h264_nvenc", "-preset", "p1", "-rc", "constqp", "-qp", "10"]).args(zeiten).arg(format!("b{r}.mkv"));
    }
    let stufen: Vec<f64> = plaene.iter().map(|p| jobs::stufe_grob(&v.codec, bild_k(p) * mehr * 1000.0 / (p.masse.0 as f64 * p.masse.1 as f64 * p.fps))).collect();
    for (k, p) in plaene.iter().enumerate() {
        c.args(["-map", &format!("[c{k}]")]).args(jobs::enc_stufe(&v, stufen[k], bild_k(p) * mehr, p.fps, tools.la_level)).args(zeiten);
        if v.gop_s > 0.0 {
            c.args(["-g", &format!("{:.0}", (v.gop_s * p.fps).round().max(1.0))]);
        }
        c.arg(format!("c{k}.mkv"));
    }
    ff::run(Some(ctx), c)?;

    let protokolle = messe_alle(tools, ctx, &ordner.0, &bau)?;

    let stellen = match bilder {
        Some(ziel) => ablegen(tools, ctx, &ordner.0, ziel, &bau, bezug.masse, if cpu { 0 } else { i.rotation }, v.codec == "hevc", &orte)?,
        None => Vec::new(),
    };
    let werte: Result<Vec<Guete>, String> = plaene
        .iter()
        .enumerate()
        .map(|(k, p)| {
            let datei = ordner.0.join(format!("c{k}.mkv"));
            let bytes = match crate::verzeichnis::lese(&datei) {
                Some(mut l) => {
                    l.sort_by(|a, b| a.pts.total_cmp(&b.pts));
                    ohne_schnitte(&l.iter().map(|p| p.size as f64).collect::<Vec<_>>(), orte.len(), p.fps, v.gop_s)
                }
                None => datei.metadata().map_err(|e| e.to_string())?.len() as f64,
            };
            wert(&protokolle[k], bytes, p, mehr, (&v.codec, stufen[k])).ok_or_else(|| format!("Probe {} ohne brauchbare Werte", k + 1))
        })
        .collect();
    let mut im_film = 0.0;
    let orte = orte.iter().map(|(ab, lang)| { im_film += lang; (*ab, *lang, im_film - lang) }).collect();
    Ok(Messung { orte, werte: werte?, rate: bau.fassungen.iter().map(|f| f.1).collect(), stellen })
}

/// Jede Fassung misst ein eigenes ffmpeg, mehrere davon gleichzeitig. Zwei Messungen in EINEM Programm stören sich: Dann fehlen einzelne Werte
/// oder sie stimmen nicht, im ffmpeg aus dem Setup bis zu jedes zehnte Bild. Was trotzdem lückenhaft ist, kommt noch einmal allein dran.
fn messe_alle(tools: &Tools, ctx: &Ctx, ordner: &Path, bau: &Aufbau) -> Result<Vec<String>, String> {
    let eine = |k: usize| -> Result<String, String> {
        let name = format!("v{k}.json");
        let mut c = ff::cmd(&tools.ffmpeg);
        c.current_dir(ordner).args(BASE_ARGS).args(["-init_hw_device", "cuda=gpu", "-filter_hw_device", "gpu"]);
        for datei in [format!("c{k}.mkv"), format!("b{}.mkv", bau.fassungen[k].1)] {
            c.args(["-hwaccel", "cuda", "-hwaccel_device", "gpu", "-hwaccel_output_format", "cuda", "-i", &datei]);
        }
        c.args(["-filter_complex", &bau.messen(&name), "-map", "[o]", "-f", "null", "-"]);
        ff::run(Some(ctx), c)?;
        std::fs::read_to_string(ordner.join(name)).map_err(|e| e.to_string())
    };
    // Bei 4K oder wenig freiem Grafikspeicher lieber zwei
    let zugleich = if bau.bezug.0.max(bau.bezug.1) <= 2560 && crate::karte::karte_speicher().is_some_and(|(frei, _)| frei >= 4.0) { 5 } else { 2 };
    let alle: Vec<usize> = (0..bau.fassungen.len()).collect();
    let mut raus = Vec::with_capacity(alle.len());
    for gruppe in alle.chunks(zugleich) {
        let erste: Vec<Result<String, String>> = std::thread::scope(|s| {
            let l: Vec<_> = gruppe.iter().map(|&k| s.spawn(move || eine(k))).collect();
            l.into_iter().map(|t| t.join().unwrap_or_else(|_| Err("Messung abgebrochen".into()))).collect()
        });
        for (&k, r) in gruppe.iter().zip(erste) {
            raus.push(match r {
                Ok(t) if luecken(&t) == 0 => t,
                _ if ctx.cancelled() => return Err(ff::CANCELLED.into()),
                _ => eine(k)?,
            });
        }
    }
    Ok(raus)
}

/// So viele Bilder im Messprotokoll haben keinen Wert.
fn luecken(protokoll: &str) -> usize {
    let d: Value = serde_json::from_str(protokoll).unwrap_or_default();
    d["frames"].as_array().map_or(usize::MAX, |l| l.iter().filter(|b| b["metrics"]["vmaf"].as_f64().is_none()).count())
}

/// Zeiten in der Quelle und wo sie in der Probe liegen (0 bis 1). Ein Bild je Stelle; ist die Probe ein Stück am Stück, drei daraus.
fn bildstellen(orte: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let ganz: f64 = orte.iter().map(|o| o.1).sum();
    if let [(ab, lang)] = orte {
        return [0.2, 0.5, 0.8].iter().map(|x| (ab + lang * x, *x)).collect();
    }
    let mut vorher = 0.0;
    orte.iter().map(|(ab, lang)| {
        let x = (ab + lang / 2.0, (vorher + lang / 2.0) / ganz);
        vorher += lang;
        x
    }).collect()
}

/// Legt die Vergleichsbilder in `ziel` ab, alle in derselben Größe und aufrecht. Liefert die Zeiten in der Quelle.
#[allow(clippy::too_many_arguments)]
fn ablegen(tools: &Tools, ctx: &Ctx, ordner: &Path, ziel: &Path, bau: &Aufbau, (b, h): (u32, u32), drehung: u32, hevc: bool, orte: &[(f64, f64)]) -> Result<Vec<f64>, String> {
    let stellen = bildstellen(orte);
    let dreh = match drehung % 360 { 90 => "transpose=clock,", 180 => "hflip,vflip,", 270 => "transpose=cclock,", _ => "" };
    let mut c = ff::cmd(&tools.ffmpeg);
    c.current_dir(ordner).args(BASE_ARGS);
    let mut quellen: Vec<(String, String)> = Vec::new();
    (0..bau.raten.len()).filter(|r| bau.fassungen.iter().any(|f| f.1 == *r)).for_each(|r| quellen.push((format!("b{r}.mkv"), format!("o{r}"))));
    (0..bau.fassungen.len()).for_each(|k| quellen.push((format!("c{k}.mkv"), format!("v{k}"))));
    for (datei, _) in &quellen {
        c.args(["-hwaccel", "cuda", "-noautorotate", "-i", datei]);
    }
    for (n, (datei, name)) in quellen.iter().enumerate() {
        // Über den Anteil an den wirklich vorhandenen Bildern: So passen Original und Fassung auch bei schwankender Bildrate zusammen
        let anzahl = crate::verzeichnis::lese(&ordner.join(datei)).map_or(0, |l| l.len());
        if anzahl < stellen.len() {
            return Err(format!("{datei} hat zu wenige Bilder"));
        }
        let wahl: Vec<String> = stellen.iter().map(|s| format!("eq(n,{})", ((s.1 * anzahl as f64) as usize).min(anzahl - 1))).collect();
        c.args(["-map", &format!("{n}:v:0"), "-vf", &format!("select='{}',{dreh}scale={b}:{h}:flags=lanczos:in_color_matrix=bt709:out_color_matrix=bt601:out_range=pc,format=yuvj420p", wahl.join("+"))]);
        c.args(["-fps_mode", "passthrough", "-q:v", "3"]).arg(ziel.join(format!("{name}-%d.jpg")));
    }
    ff::run(Some(ctx), c)?;
    // Dieselben Proben zum Abspielen: Ob 60 oder 30 Bilder besser wirken, sieht man nur in Bewegung
    let mut c = ff::cmd(&tools.ffmpeg);
    c.current_dir(ordner).args(BASE_ARGS);
    for k in 0..bau.fassungen.len() {
        if drehung % 360 != 0 {
            c.args(["-display_rotation:v:0", &format!("-{}", drehung % 360)]);
        }
        c.args(["-i", &format!("c{k}.mkv")]);
    }
    for k in 0..bau.fassungen.len() {
        c.args(["-map", &format!("{k}:v:0"), "-c", "copy", "-movflags", "+faststart"]);
        if hevc {
            c.args(["-tag:v", "hvc1"]);
        }
        c.arg(ziel.join(format!("v{k}.mp4")));
    }
    ff::run(Some(ctx), c)?;
    Ok(stellen.iter().map(|s| s.0).collect())
}

/// Das fertige Video Bild für Bild gegen die Quelle: VMAF im Schnitt, in der schwächsten Sekunde und je Sekunde (für die Kurve).
/// Nur ohne Änderungen am Bild und am Tempo, sonst gibt es nichts, womit man vergleichen könnte.
pub(super) fn nachmessen(tools: &Tools, ctx: &Ctx, i: &MediaInfo, w: &Wunsch, quelle: &Path, ergebnis: &Path) -> Result<Value, String> {
    if !tools.vmaf_cuda {
        return Err("Dieses ffmpeg kann nicht auf der Grafikkarte messen.".into());
    }
    let e = ff::probe(tools, Some(ctx), ergebnis)?;
    let ((b, h), (eb, eh)) = (i.upright(), e.upright());
    let ordner = Scratch::new()?;
    // Verglichen wird in der Größe der Quelle, höchstens so groß wie das Ergebnis oder 1080p: Größer sähe es niemand
    let kurz = b.min(h).min(eb.min(eh).max(1080));
    let faktor = kurz as f64 / b.min(h) as f64;
    let (b, h) = (super::gerade(b as f64 * faktor), super::gerade(h as f64 * faktor));
    let (b, h) = if i.rotation % 180 == 90 { (h, b) } else { (b, h) };
    let (von, bis) = w.bereich(i.duration).unwrap_or((0.0, i.duration));
    let mut c = ff::cmd(&tools.ffmpeg);
    c.current_dir(&ordner.0).args(BASE_ARGS).args(["-init_hw_device", "cuda=gpu", "-filter_hw_device", "gpu"]);
    let karte = ["-hwaccel", "cuda", "-hwaccel_device", "gpu", "-hwaccel_output_format", "cuda", "-noautorotate"];
    c.args(karte).args(["-ss", &format!("{von:.6}"), "-t", &format!("{:.6}", bis - von), "-i"]).arg(quelle);
    c.args(karte).arg("-i").arg(ergebnis);
    let rate = if e.fps < i.fps - 0.5 { format!("fps={},", e.fps) } else { String::new() };
    let norm = "settb=AVTB,setpts=N";
    c.args(["-filter_complex", &format!(
        "[0:V:0]{rate}{norm},scale_cuda={b}:{h}:interp_algo=lanczos:format=yuv420p[r];[1:V:0]{norm},scale_cuda={b}:{h}:interp_algo=lanczos:format=yuv420p[d];[d][r]libvmaf_cuda=log_fmt=json:log_path=v.json:model=version=vmaf_v0.6.1:shortest=1[o]"
    ), "-map", "[o]", "-f", "null", "-"]);
    ff::run(Some(ctx), c)?;
    let text = std::fs::read_to_string(ordner.0.join("v.json")).map_err(|e| e.to_string())?;
    let d: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let werte: Vec<f64> = d["frames"].as_array().map(|l| l.iter().filter_map(|b| b["metrics"]["vmaf"].as_f64()).collect()).unwrap_or_default();
    if werte.is_empty() {
        return Err("Die Messung ergab keine Werte.".into());
    }
    let je = (e.fps.round() as usize).clamp(1, werte.len());
    let sekunden: Vec<f64> = werte.chunks(je).filter(|s| s.len() * 2 >= je || werte.len() < je).map(|s| s.iter().sum::<f64>() / s.len() as f64).collect();
    let schwach = werte.windows(je).step_by((je / 6).max(1)).map(|s| s.iter().sum::<f64>() / s.len() as f64).fold(100.0, f64::min);
    Ok(json!({ "mittel": werte.iter().sum::<f64>() / werte.len() as f64, "schwach": schwach, "bild": werte.iter().copied().fold(100.0, f64::min), "bilder": werte.len(), "sekunden": sekunden, "dauer": je as f64 / e.fps }))
}

/// Bytes der Probe, als wäre sie ein Stück am Stück. Jede Stelle beginnt mit einem Schnitt und damit einem teuren Bild, im fertigen Video kommt
/// so eins nur alle `gop_s` Sekunden. `bilder` = Bytes je Bild in Anzeigereihenfolge.
fn ohne_schnitte(bilder: &[f64], stellen: usize, fps: f64, gop_s: f64) -> f64 {
    let (summe, je) = (bilder.iter().sum::<f64>(), bilder.len() / stellen.max(1));
    if stellen < 2 || je < 12 {
        return summe;
    }
    // Beim Aneinanderhängen kann sich der Anfang um ein, zwei Bilder verschieben
    let anfaenge: f64 = (0..stellen).map(|k| bilder[(k * je).saturating_sub(2)..(k * je + 3).min(bilder.len())].iter().copied().fold(0.0, f64::max)).sum();
    let rest = (summe - anfaenge) / (bilder.len() - stellen) as f64; // ein gewöhnliches Bild
    let echte = (bilder.len() as f64 / fps.max(1.0) / if gop_s > 0.0 { gop_s } else { 8.0 }).min(stellen as f64);
    // Hat das Video selbst viele Schnitte, stimmt die Rechnung nicht: höchstens 15 Prozent abziehen
    (summe - (stellen as f64 - echte) * (anfaenge / stellen as f64 - rest)).max(0.85 * summe)
}

/// Güte aus dem Messprotokoll, umgerechnet auf die Größe, die geplant war (`mehr` = Aufschlag für schwere Stellen, `mit` = Format und Stufe der Probe).
fn wert(protokoll: &str, bytes: f64, p: &Plan, mehr: f64, mit: (&str, f64)) -> Option<Guete> {
    let d: Value = serde_json::from_str(protokoll).ok()?;
    let bilder = d["frames"].as_array()?;
    let werte: Vec<f64> = bilder.iter().filter_map(|b| b["metrics"]["vmaf"].as_f64()).collect(); // vereinzelt fehlt ein Wert
    if werte.is_empty() || (werte.len() as f64) < 0.98 * bilder.len() as f64 || bytes <= 0.0 || p.fps <= 0.0 {
        return None;
    }
    let geplant = bild_k(p) * mehr * 125.0 * bilder.len() as f64 / p.fps;
    let fehlt = (geplant / bytes).ln().clamp(-1.2, 1.2);
    let schnitt = |v: &[f64]| (ABSTAND.1 - (ABSTAND.1 - v.iter().sum::<f64>() / v.len() as f64) * (-ABSTAND.0 * fehlt).exp()).clamp(0.0, 100.0);
    let sekunde = (p.fps.round() as usize).clamp(1, werte.len());
    let schwach = werte.windows(sekunde).step_by((sekunde / 6).max(1)).map(schnitt).fold(100.0, f64::min);
    Some(Guete { mittel: schnitt(&werte), schwach, stufe: mit.1 - fehlt / jobs::je_stufe(mit.0) + VORSICHT })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stellen_liegen_im_gewaehlten_stueck() {
        assert_eq!(stichprobe(3.0, 4.5, &[]), Stichprobe { orte: vec![(3.0, 4.5)], schwere: 1.0 }, "kurz: alles");
        let film: Vec<(f64, f64)> = (0..240_000).map(|k| (k as f64 / 60.0, if (k / 60) % 37 == 20 { 9e4 } else { 2e4 })).collect();
        for (von, lang) in [(0.0, 6.0), (10.0, 20.0), (0.0, 45.0), (100.0, 3600.0)] {
            for p in [&[][..], &film] {
                let s = stichprobe(von, lang, p);
                assert!(s.orte.len() >= 3 && s.orte.len() <= 6, "{s:?}");
                assert!(s.orte.iter().all(|(a, l)| *a >= von && a + l <= von + lang + 1e-9), "{s:?}");
                assert!(s.orte.windows(2).all(|w| w[1].0 >= w[0].0 + w[0].1 - 1e-9), "keine doppelten Bilder: {s:?}");
            }
        }
        let s = stichprobe(0.0, 45.0, &film);
        assert!(s.orte.iter().any(|o| o.0 >= 19.0 && o.0 <= 20.5), "die schwerste Stelle ist dabei: {s:?}");
        assert!(s.schwere > 1.1 && s.schwere < 2.0, "und macht die Stichprobe schwerer: {s:?}");
    }

    #[test]
    fn bilder_kommen_aus_der_mitte_jeder_stelle() {
        assert_eq!(bildstellen(&[(10.0, 5.0)]), vec![(11.0, 0.2), (12.5, 0.5), (14.0, 0.8)]);
        assert_eq!(bildstellen(&[(3.0, 1.0), (20.0, 1.0)]), vec![(3.5, 0.25), (20.5, 0.75)]);
    }

    #[test]
    fn filter_haben_jeden_anschluss_genau_zweimal() {
        let bau = Aufbau {
            kette: "scale_cuda=-2:1080,hwdownload,format=nv12,format=yuv420p".into(),
            bezug: (1920, 1080),
            raten: vec![60.0, 30.0],
            fassungen: vec![((1280, 720), 0), ((1600, 900), 0), ((1920, 1080), 0), ((854, 480), 1), ((1280, 720), 1)],
        };
        for (graph, ausgaenge) in [(bau.encoden(4), 7), (bau.encoden(1), 7), (bau.messen("v0.json"), 1)] {
            let mut namen: Vec<&str> = graph.split('[').skip(1).filter_map(|x| x.split(']').next()).filter(|n| !n.contains(':')).collect();
            namen.sort_unstable();
            let mut offen = 0;
            for n in namen.chunk_by(|a, b| a == b) {
                assert!(n.len() <= 2, "{} kommt {}-mal vor: {graph}", n[0], n.len());
                offen += usize::from(n.len() == 1);
            }
            assert_eq!(offen, ausgaenge, "Ausgänge: {graph}");
        }
        assert!(bau.encoden(4).contains("concat=n=4:v=1:a=0,split=2[g0][g1];[g0]split=4[b0][a0][a1][a2];"));
        assert!(bau.encoden(1).contains("[s0]split=2[g0][g1]") && bau.encoden(1).contains("[g1]fps=30,split=3[b1][a3][a4]"));
        assert!(bau.encoden(1).contains("[a2]null[c2]"), "volle Größe wird nicht skaliert");
    }

    #[test]
    fn luecken_im_protokoll_werden_gezaehlt() {
        let p = |werte: &[&str]| format!("{{\"frames\":[{}]}}", werte.iter().map(|v| format!("{{\"metrics\":{{\"vmaf\":{v}}}}}")).collect::<Vec<_>>().join(","));
        assert_eq!((luecken(&p(&["90.1", "88"])), luecken(&p(&["90.1", "null", "88"]))), (0, 1));
        assert_eq!((luecken("kaputt"), luecken("{}")), (usize::MAX, usize::MAX), "gar kein Protokoll: noch einmal");
    }

    #[test]
    fn schnitte_der_probe_zaehlen_nicht_mit() {
        let probe: Vec<f64> = (0..300).map(|k| if k % 60 == 0 { 20_000.0 } else { 2_000.0 }).collect();
        // fünf Sekunden aus fünf Stellen: im fertigen Video käme in der Zeit nur ein teures Bild
        assert!((ohne_schnitte(&probe, 5, 60.0, 5.0) - (300.0 * 2_000.0 + 18_000.0)).abs() < 1.0);
        assert_eq!(ohne_schnitte(&probe, 1, 60.0, 5.0), probe.iter().sum::<f64>(), "am Stück ist nichts abzuziehen");
        let verschoben: Vec<f64> = (0..300).map(|k| if k % 60 == 1 { 20_000.0 } else { 2_000.0 }).collect();
        assert!((ohne_schnitte(&verschoben, 5, 60.0, 5.0) - 618_000.0).abs() < 1.0);
        let schnittreich: Vec<f64> = (0..300).map(|k| if k % 60 == 0 { 900_000.0 } else { 2_000.0 }).collect();
        assert!((ohne_schnitte(&schnittreich, 5, 60.0, 5.0) / schnittreich.iter().sum::<f64>() - 0.85).abs() < 1e-9);
        assert_eq!(ohne_schnitte(&[5.0; 300], 5, 60.0, 5.0), 1500.0);
    }

    #[test]
    fn wert_gleicht_die_bitrate_aus() {
        let i = MediaInfo { path: "a.mp4".into(), width: 1920, height: 1080, fps: 30.0, duration: 60.0, size: 200_000_000, bitrate: 25e6, codec: "h264".into(), pix_fmt: "yuv420p".into(), ..Default::default() };
        let p = super::super::stufe(&i, &Wunsch { mb: 10.0, ..Default::default() }, 60.0, 0).unwrap();
        let text = |n: usize, v: &str| format!("{{\"frames\":[{}]}}", vec![format!("{{\"metrics\":{{\"vmaf\":{v}}}}}"); n].join(","));
        let genau = bild_k(&p) * 125.0 * 90.0 / p.fps;
        let mit = ("h264", 30.0);
        let w = |v: &str, bytes: f64, mehr: f64| wert(&text(90, v), bytes, &p, mehr, mit);
        let g = w("80", genau, 1.0).unwrap();
        assert!((g.mittel - 80.0).abs() < 1e-6 && (g.schwach - 80.0).abs() < 1e-6 && (g.stufe - 30.0 - VORSICHT).abs() < 1e-6, "{g:?}");
        assert!((w("80", genau * 1.3, 1.3).unwrap().mittel - 80.0).abs() < 1e-6, "schwere Stellen dürfen mehr brauchen");
        let g = w("80", genau * 0.5, 1.0).unwrap();
        assert!(g.mittel > 86.0 && g.mittel < 92.0 && g.stufe < 25.5 && g.stufe > 22.5, "nur halb so groß: da geht noch was, {g:?}");
        assert!(w("50", genau * 2.0, 1.0).unwrap().mittel < 25.0 && w("99", genau * 0.1, 1.0).unwrap().mittel <= 100.0);
        assert_eq!(w("null", genau, 1.0), None);
        assert_eq!(wert("kaputt", genau, &p, 1.0, mit), None);
        let halb = format!("{{\"frames\":[{}]}}", (0..90).map(|k| format!("{{\"metrics\":{{\"vmaf\":{}}}}}", if k < 45 { 90 } else { 60 })).collect::<Vec<_>>().join(","));
        let g = wert(&halb, genau, &p, 1.0, mit).unwrap();
        assert!((g.mittel - 75.0).abs() < 1e-6 && (g.schwach - 60.0).abs() < 1e-6, "{g:?}");
    }
}
