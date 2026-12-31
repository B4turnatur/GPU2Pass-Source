// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Kommandozeile fuer alle, die GPU2Pass in eigene Ablaeufe einbauen: `verkleinern`, `--liste` und `--hilfe`.
use crate::ff::{self, Ctx};
use crate::jobs::{self, with_stem_suffix, Job, Sink};
use crate::vorlauf;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI32, Ordering};

const HELP: &str = r#"GPU2Pass Open on the command line

  gpu2pass-open.exe shrink FILE OR FOLDER ... [options]
      Makes videos smaller. The originals stay as they are.

  gpu2pass-open.exe --list jobs.json
      Works through a list that was saved in the window
      (menu "..." above the queue, "Save as batch file").

  gpu2pass-open.exe --help
      Shows this help. --version shows version, author and license.

Options for "shrink"
  --cvvdp 9.55       Target quality in CVVDP from 8 to 9.95. 9.55 is the
                     default. CVVDP also sees colour, flicker and HDR.
  --vmaf 93          Measure with VMAF instead, target from 80 to 99. 93 gives
                     files about as large as CVVDP 9.55 and is a bit faster.
  --ssimu2 60        Measure with SSIMULACRA 2 instead, target from 30 to 95.
                     Fast games become much larger than with VMAF 93.
  --calm             Prefer calm scenes: more quality where you notice it, less
                     in fast motion, about the same size. Only with --vmaf.
  --max-mb 20        Set a size limit in MB instead of the quality. Resolution
                     and frame rate are chosen so that it looks best. Several
                     audio tracks become one. What already fits stays as it is.
  --format av1       av1, hevc or h264. By default the most efficient one your
                     graphics card supports.
  --height 1080      At most this many lines. By default as in the original.
  --container mkv    mkv or mp4.
  --audio copy       copy, aac or none.
  --output FOLDER    Where the results go. By default next to the original.
  --suffix .g2p      Added to the name.
  --subfolders       For folders, include everything below.
  --keep-larger      Keep the result even if it is not smaller.
  --no-tag           Do not name GPU2Pass Open as the encoder in the details of
                     the file. Title and comment always stay as they are.

Examples
  gpu2pass-open.exe shrink "D:\Clips\Round 1.mp4"
  gpu2pass-open.exe shrink D:\Clips --subfolders --cvvdp 9.65 --output D:\Small
  gpu2pass-open.exe shrink clip.mp4 --max-mb 19 --format h264 --container mp4

Exits with 0 if everything worked, otherwise with 1. In a batch file please
call it with "start /wait", otherwise the batch file will not wait."#;

/// Meldung in der Sprache von Windows. Diese Ausgabe sieht kein Fenster, das sie uebersetzen koennte.
fn t(de: String, en: String) -> String {
    if crate::sprache::windows() == "de" { de } else { en }
}

const HILFE: &str = r#"GPU2Pass Open auf der Kommandozeile

  gpu2pass-open.exe verkleinern DATEI ODER ORDNER ... [Optionen]
      Macht Videos kleiner. Die Originale bleiben, wie sie sind.

  gpu2pass-open.exe --liste auftraege.json
      Arbeitet eine Liste ab, die im Fenster gespeichert wurde
      (Menü "..." über der Warteschlange, "Als Batch-Datei speichern").

  gpu2pass-open.exe --hilfe
      Zeigt diese Hilfe. --version nennt Version, Urheber und Lizenz.

Optionen für "verkleinern"
  --cvvdp 9.55       Zielqualität in CVVDP von 8 bis 9,95. Vorgabe: 9.55.
                     CVVDP achtet auch auf Farbe, Flackern und HDR.
  --vmaf 93          Stattdessen mit VMAF messen, Ziel von 80 bis 99. Mit 93
                     werden Dateien etwa so groß wie mit CVVDP 9.55, und es
                     geht etwas schneller.
  --ssimu2 60        Stattdessen mit SSIMULACRA 2 messen, Ziel von 30 bis 95.
                     Schnelle Spiele werden viel größer als mit VMAF 93.
  --ruhig            Ruhige Stellen bevorzugen: mehr Qualität, wo man hinsieht,
                     weniger in schneller Bewegung, etwa gleich groß. Nur mit
                     --vmaf.
  --max-mb 20        Statt der Qualität eine Höchstgröße in MB vorgeben.
                     Auflösung und Bildrate werden so gewählt, dass es am besten
                     aussieht. Mehrere Tonspuren werden eine. Was schon passt,
                     bleibt, wie es ist.
  --format av1       av1, hevc oder h264. Ohne Angabe das sparsamste, das die
                     Grafikkarte kann.
  --hoehe 1080       Höchstens so viele Bildzeilen. Ohne Angabe wie im Original.
  --container mkv    mkv oder mp4.
  --ton kopieren     kopieren, aac oder ohne.
  --ziel ORDNER      Wohin die Ergebnisse kommen. Sonst neben das Original.
  --zusatz .g2p      Was hinter dem Namen steht.
  --unterordner      Bei Ordnern auch alles darunter.
  --immer-behalten   Das Ergebnis auch behalten, wenn es nicht kleiner ist.
  --ohne-eintrag     GPU2Pass Open nicht als Encoder in die Angaben der Datei
                     schreiben. Titel und Kommentar bleiben immer erhalten.

Beispiele
  gpu2pass-open.exe verkleinern "D:\Clips\Runde 1.mp4"
  gpu2pass-open.exe verkleinern D:\Clips --unterordner --cvvdp 9.65
  gpu2pass-open.exe verkleinern clip.mp4 --max-mb 19 --format h264

Endet mit 0, wenn alles geklappt hat, sonst mit 1. In einer Batch-Datei
bitte mit "start /wait" aufrufen, sonst wartet sie nicht."#;

/// Verstandene Angaben von `verkleinern`.
#[derive(Debug, PartialEq)]
struct Wunsch {
    pfade: Vec<String>,
    /// Target in VMAF, 0 = not chosen
    vmaf: f64,
    /// Target in SSIMULACRA 2, 0 = not chosen
    ssimu2: f64,
    /// Target in CVVDP, 0 = not chosen. Without any of the three it is CVVDP 9.55
    cvvdp: f64,
    ruhig: bool,
    max_mb: f64,
    format: String,
    hoehe: u32,
    container: String,
    ton: String,
    ziel: Option<PathBuf>,
    zusatz: String,
    unterordner: bool,
    nur_kleiner: bool,
    /// Name GPU2Pass Open in the details of the file
    tag: bool,
}

fn lies(args: &[String]) -> Result<Wunsch, String> {
    let mut w = Wunsch { pfade: vec![], vmaf: 0.0, ssimu2: 0.0, cvvdp: 0.0, ruhig: false, max_mb: 0.0, format: String::new(), hoehe: 0, container: String::new(), ton: "copy".into(), ziel: None, zusatz: ".g2p".into(), unterordner: false, nur_kleiner: true, tag: true };
    let mut i = args.iter();
    while let Some(a) = i.next() {
        let mut wert = || i.next().filter(|v| !v.starts_with("--")).cloned().ok_or_else(|| t(format!("Hinter {a} fehlt eine Angabe."), format!("{a} needs a value.")));
        let zahl = |s: String, von: f64, bis: f64| s.replace(',', ".").parse::<f64>().ok().filter(|v| (von..=bis).contains(v)).ok_or_else(|| t(format!("{a} braucht eine Zahl von {von} bis {bis}, nicht „{s}“."), format!("{a} needs a number from {von} to {bis}, not “{s}”.")));
        let aus = |s: String, l: &[&str]| if l.contains(&s.to_lowercase().as_str()) { Ok(s.to_lowercase()) } else { Err(t(format!("{a} kennt „{s}“ nicht. Möglich sind: {}.", l.join(", ")), format!("{a} does not know “{s}”. Possible values: {}.", l.join(", ")))) };
        match a.as_str() {
            "--vmaf" => w.vmaf = zahl(wert()?, 80.0, 99.0)?,
            "--ssimu2" => w.ssimu2 = zahl(wert()?, 30.0, 95.0)?,
            "--cvvdp" => w.cvvdp = zahl(wert()?, 8.0, 9.95)?,
            "--ruhig" | "--calm" => w.ruhig = true,
            "--max-mb" => w.max_mb = zahl(wert()?, 1.0, 1e6)?,
            "--hoehe" | "--height" => w.hoehe = zahl(wert()?, 100.0, 8640.0)? as u32,
            "--format" => w.format = aus(wert()?, &["av1", "hevc", "h264"])?,
            "--container" => w.container = aus(wert()?, &["mkv", "mp4"])?,
            "--ton" | "--audio" => w.ton = match aus(wert()?, &["kopieren", "aac", "ohne", "copy", "none"])?.as_str() { "aac" => "aac", "ohne" | "none" => "none", _ => "copy" }.into(),
            "--ziel" | "--output" => w.ziel = Some(wert()?.into()),
            "--zusatz" | "--suffix" => w.zusatz = wert()?,
            "--unterordner" | "--subfolders" => w.unterordner = true,
            "--immer-behalten" | "--keep-larger" => w.nur_kleiner = false,
            "--ohne-eintrag" | "--no-tag" => w.tag = false,
            x if x.starts_with("--") => return Err(t(format!("{x} gibt es nicht. „gpu2pass-open.exe --hilfe“ zeigt alles."), format!("There is no {x}. “gpu2pass-open.exe --help” shows everything."))),
            _ => w.pfade.push(a.clone()),
        }
    }
    if w.pfade.is_empty() {
        return Err(t("Es fehlt eine Datei oder ein Ordner. „gpu2pass-open.exe --hilfe“ zeigt, wie es geht.".into(), "A file or folder is missing. “gpu2pass-open.exe --help” shows how it works.".into()));
    }
    if w.zusatz.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|']) {
        return Err(t("Der Zusatz enthält Zeichen, die in Dateinamen nicht erlaubt sind.".into(), "The suffix contains characters that are not allowed in file names.".into()));
    }
    if [w.vmaf, w.ssimu2, w.cvvdp].iter().filter(|z| **z > 0.0).count() > 1 {
        return Err(t("Es geht nur eins davon: --cvvdp, --vmaf oder --ssimu2.".into(), "Only one of these is possible: --cvvdp, --vmaf or --ssimu2.".into()));
    }
    if w.ruhig && (w.vmaf <= 0.0 || w.max_mb > 0.0) {
        return Err(t("--ruhig geht nur zusammen mit --vmaf.".into(), "--calm only works together with --vmaf.".into()));
    }
    if w.container.is_empty() {
        w.container = if w.max_mb > 0.0 { "mp4" } else { "mkv" }.into();
    }
    if w.max_mb > 0.0 && w.ton == "copy" {
        w.ton = "aac".into(); // sonst kann allein der Ton die Grenze sprengen
    }
    Ok(w)
}

fn auftrag(w: &Wunsch, format: &str, datei: &Path, wurzel: &str) -> Result<Job, String> {
    let mut dir = datei.parent().unwrap_or(Path::new("")).to_path_buf();
    if let Some(z) = &w.ziel {
        // Unterordner nachbauen, wenn ein ganzer Ordner angegeben war
        let unter = datei.parent().filter(|_| !wurzel.is_empty()).and_then(|d| d.strip_prefix(wurzel).ok()).unwrap_or(Path::new(""));
        dir = z.join(unter);
    }
    let raus = dir.join(with_stem_suffix(datei, &w.zusatz).file_name().unwrap()).with_extension("");
    let raus = format!("{}.{}", raus.display(), w.container);
    let smart = w.max_mb <= 0.0;
    let metric = if w.vmaf > 0.0 { "vmaf" } else if w.ssimu2 > 0.0 { "ssimu2" } else { "cvvdp" };
    serde_json::from_value(json!({ "id": "cli", "input": datei, "output": raus, "segments": [], "join": true, "mode": if smart { "smart" } else { "groesse" },
        "groesse": if smart { Value::Null } else { json!({ "mb": w.max_mb, "format": format, "max_h": w.hoehe, "huelle": w.container, "ton": if w.ton == "none" { json!({ "mode": "none" }) } else { json!({}) }, "angaben": true, "tag": w.tag }) },
        "video": { "codec": format, "preset": "p7", "tune": "hq", "ten_bit": smart && format == "av1", "rc": "cq", "size_mb": 0, "cq": 30, "bitrate_k": 8000, "multipass": false, "scale_h": w.hoehe, "fps": 0 },
        "smart": { "adaptive": format == "av1", "turbo": true, "target": "vmaf", "vmaf": if w.vmaf > 0.0 { w.vmaf } else { 93.0 }, "metric": metric, "ssimu2": w.ssimu2, "cvvdp": if metric == "cvvdp" && w.cvvdp <= 0.0 { 9.55 } else { w.cvvdp }, "ruhig": w.ruhig, "percent": 50, "size_mb": 500, "bitrate_k": 6000, "probes": [26, 38], "workers": 6, "min_scene": 2, "max_scene": 10, "scene_threshold": 8,
            "refine": 1, "tol_low": 0.5, "tol_high": 1.5, "measure": "auto", "subsample": 0, "keep_work": false, "report": false, "short_probe": 1 },
        "audio": { "mode": w.ton, "bitrate_k": 160, "first_only": false }, "subs": true, "metadata": true, "tag": w.tag, "overwrite": false, "on_exists": "rename", "faststart": true, "only_smaller": w.nur_kleiner && smart })).map_err(|e| e.to_string())
}

/// Auftraege aus einer gespeicherten Liste. Endgueltig geloescht wird auf diesem Weg nie.
fn aus_liste(text: &str) -> Result<Vec<Job>, String> {
    let d: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| t("Diese Datei ist beschädigt oder keine Auftragsliste.".into(), "This file is damaged or not a job list.".into()))?;
    if d["art"] != "GPU2Pass-Auftraege" {
        return Err(t("Diese Datei ist keine Auftragsliste von GPU2Pass.".into(), "This file is not a GPU2Pass job list.".into()));
    }
    let mut l: Vec<Job> = serde_json::from_value(d["auftraege"].clone()).map_err(|e| t(format!("Die Auftragsliste ist unlesbar: {e}"), format!("The job list cannot be read: {e}")))?;
    l.iter_mut().for_each(|j| j.delete_original = false);
    if l.is_empty() { Err(t("In dieser Liste steht kein Auftrag.".into(), "This list contains no jobs.".into())) } else { Ok(l) }
}

/// Fortschritt in Zehnerschritten, damit auch ein Protokoll lesbar bleibt.
struct Knapp(AtomicI32);

impl Sink for Knapp {
    fn progress(&self, phase: &str, fraction: f64, _: &str) {
        let p = (fraction * 10.0).floor() as i32;
        if fraction >= 0.0 && self.0.swap(p, Ordering::Relaxed) != p && p > 0 {
            println!("  {:>3} %  {phase}", p * 10);
        }
    }
    fn log(&self, _: &str) {}
}

fn laufe(mut l: Vec<Job>) -> Result<bool, String> {
    let tools = ff::find_tools(None)?;
    let (n, mut gut, mut vor, mut nach) = (l.len(), 0, 0u64, 0u64);
    for j in &mut l {
        if j.video.codec.is_empty() {
            j.video.codec = ["av1", "hevc", "h264"].iter().find(|c| tools.encoders.iter().any(|e| e == jobs::encoder_name(c))).ok_or_else(|| t("Keine passende NVIDIA-Grafikkarte gefunden.".into(), "No suitable NVIDIA graphics card found.".into()))?.to_string();
            j.smart.adaptive = j.video.codec == "av1";
            j.video.ten_bit = j.mode == "smart" && j.video.codec == "av1"; // wie in `auftrag`, dort war das Format noch offen
            if j.mode == "groesse" {
                j.groesse["format"] = json!(j.video.codec);
            }
        }
    }
    for (i, j) in l.iter().enumerate() {
        println!("[{}/{n}] {}", i + 1, j.input);
        vorlauf::plane(&tools, Some(j), &l[i + 1..]);
        match vorlauf::fuehre_aus(&tools, &Ctx::default(), j, &Knapp(AtomicI32::new(-1))) {
            Ok(r) => {
                gut += 1;
                let mb = |b: u64| b as f64 / 1048576.0;
                if r.outputs.is_empty() {
                    println!("  {}", r.note);
                } else {
                    println!("  {}: {}  ({:.1} / {:.1} MB{})", t("Fertig".into(), "Done".into()), r.outputs.join(", "), mb(r.out_bytes), mb(r.in_bytes), r.smart.as_ref().map_or(String::new(), |s| crate::smart::Messart::aus(s.metric).map_or_else(|| format!(", VMAF {:.1}", s.vmaf_mean), |m| format!(", {} {}", m.kurz(), m.zahl(s.vmaf_mean)))));
                    if !r.note.is_empty() {
                        println!("  {}", r.note);
                    }
                    (vor, nach) = (vor + r.in_bytes, nach + r.out_bytes);
                }
            }
            Err(e) => println!("  {}: {}", t("Fehler".into(), "Error".into()), e.lines().next().unwrap_or_default()),
        }
    }
    let gespart = vor.saturating_sub(nach) as f64 / 1048576.0;
    println!("{}", t(format!("{gut} von {n} fertig, {gespart:.1} MB gespart."), format!("{gut} of {n} done, {gespart:.1} MB saved.")));
    Ok(gut == n)
}

/// Output of `--version`. The attribution has to stay in modified versions, see ADDITIONAL-TERMS.md.
fn version() -> String {
    format!("GPU2Pass Open {}\nBased on GPU2Pass by Baturnatur, https://github.com/B4turnatur\nLicense GPL-3.0-only with additional terms. This is free software, there is NO WARRANTY.", env!("CARGO_PKG_VERSION"))
}

/// Kennt diese Angaben? Dann wird kein Fenster geoeffnet; zurueck kommt der Endwert.
pub fn versuche(args: &[String]) -> Option<i32> {
    let was = args.get(1)?.as_str();
    if !matches!(was, "--hilfe" | "--help" | "-h" | "/?" | "--version" | "-V" | "--liste" | "--list" | "verkleinern" | "shrink" | "compress") {
        return None;
    }
    crate::win::konsole();
    let r = match was {
        "--version" | "-V" => {
            println!("{}", version());
            return Some(0);
        }
        "--liste" | "--list" => args.get(2).ok_or_else(|| t("Es fehlt der Name der Auftragsliste.".into(), "The name of the job list is missing.".into())).and_then(|f| std::fs::read_to_string(f).map_err(|e| format!("{f}: {e}"))).and_then(|t| aus_liste(&t)).and_then(laufe),
        "verkleinern" | "shrink" | "compress" => lies(&args[2..]).and_then(|w| {
            let l = crate::ohne_ablage(ff::expand_paths(&w.pfade, w.unterordner));
            let l: Vec<_> = l.into_iter().filter(|f| f.root.is_empty() || w.zusatz.is_empty() || !Path::new(&f.path).file_stem().is_some_and(|s| s.to_string_lossy().to_lowercase().ends_with(&w.zusatz.to_lowercase()))).collect();
            if l.is_empty() {
                return Err(t("Dort sind keine Videos.".into(), "There are no videos there.".into()));
            }
            laufe(l.iter().map(|f| std::path::absolute(&f.path).map_err(|e| e.to_string()).and_then(|p| auftrag(&w, &w.format, &p, &f.root))).collect::<Result<_, _>>()?)
        }),
        _ => {
            println!("{}", if was == "--hilfe" { HILFE.into() } else { t(HILFE.into(), HELP.into()) });
            return Some(0);
        }
    };
    Some(match r {
        Ok(ganz) => !ganz as i32,
        Err(e) => {
            println!("{e}");
            1
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(s: &str) -> Result<Wunsch, String> {
        lies(&s.split_whitespace().map(String::from).collect::<Vec<_>>())
    }

    #[test]
    fn version_names_author_and_license() {
        let v = version();
        for s in [env!("CARGO_PKG_VERSION"), "GPU2Pass by Baturnatur", "https://github.com/B4turnatur", "GPL-3.0", "NO WARRANTY"] {
            assert!(v.contains(s), "{s} fehlt: {v}");
        }
        assert!(HELP.contains("--version") && HILFE.contains("--version"));
    }

    #[test]
    fn angaben_verstehen() {
        let a = w(r"D:\a.mp4 --vmaf 95,5 --format HEVC --hoehe 1080 --unterordner --ton ohne").unwrap();
        assert_eq!((a.vmaf, a.format.as_str(), a.hoehe, a.unterordner, a.ton.as_str(), a.container.as_str()), (95.5, "hevc", 1080, true, "none", "mkv"));
        let b = w("a.mp4 --max-mb 19").unwrap();
        assert_eq!((b.container.as_str(), b.ton.as_str()), ("mp4", "aac"));
        for (s, soll) in [("", "fehlt"), ("a.mp4 --vmaf", "fehlt eine Angabe"), ("a.mp4 --vmaf --unterordner", "fehlt eine Angabe"), ("a.mp4 --vmaf 20", "80 bis 99"), ("a.mp4 --format vp9", "av1, hevc, h264"), ("a.mp4 --quatsch", "gibt es nicht"), ("a.mp4 --zusatz a/b", "nicht erlaubt")] {
            assert!(w(s).is_err() && (crate::sprache::windows() != "de" || w(s).unwrap_err().contains(soll)), "{s}: {:?}", w(s));
        }
        assert_eq!(w("a.mp4 --ssimu2 70").unwrap().ssimu2, 70.0);
        assert_eq!(w("a.mp4 --cvvdp 9,7").unwrap().cvvdp, 9.7);
        // Without any choice it measures with CVVDP
        let mess = |s: &str| { let j = auftrag(&w(s).unwrap(), "av1", Path::new("a.mp4"), "").unwrap().smart; (j.metric, j.vmaf, j.ssimu2, j.cvvdp) };
        assert_eq!(mess("a.mp4"), ("cvvdp".into(), 93.0, 0.0, 9.55));
        assert_eq!(mess("a.mp4 --cvvdp 9.7"), ("cvvdp".into(), 93.0, 0.0, 9.7));
        assert_eq!(mess("a.mp4 --vmaf 95"), ("vmaf".into(), 95.0, 0.0, 0.0));
        assert_eq!(mess("a.mp4 --ssimu2 60"), ("ssimu2".into(), 93.0, 60.0, 0.0));
        assert!(w("a.mp4 --vmaf 93 --cvvdp 9.5").is_err() && w("a.mp4 --vmaf 93 --ssimu2 60").is_err() && w("a.mp4 --calm").is_err());
        assert!(w("a.mp4 --ruhig --vmaf 94").unwrap().ruhig && w("a.mp4 --ruhig --max-mb 20").is_err() && w("a.mp4 --calm --cvvdp 9.5").is_err());
        assert!(w("a.mp4 --cvvdp 93").is_err() && w("a.mp4 --cvvdp 9.6 --ssimu2 60").is_err());
        for o in ["--vmaf", "--ssimu2", "--cvvdp", "--ruhig", "--max-mb", "--format", "--hoehe", "--container", "--ton", "--ziel", "--zusatz", "--unterordner", "--immer-behalten", "--ohne-eintrag"] {
            assert!(HILFE.contains(o), "{o} fehlt in der Hilfe");
        }
        for o in ["--vmaf", "--ssimu2", "--cvvdp", "--calm", "--max-mb", "--format", "--height", "--container", "--audio", "--output", "--suffix", "--subfolders", "--keep-larger", "--no-tag"] {
            assert!(HELP.contains(o), "{o} fehlt in der englischen Hilfe");
        }
        assert!(HILFE.lines().chain(HELP.lines()).all(|l| l.chars().count() <= 80), "passt nicht in ein normales Fenster");
        let e = w("a.mp4 --height 720 --audio none --output X --suffix _s --subfolders --keep-larger").unwrap();
        assert_eq!((e.hoehe, e.ton.as_str(), e.zusatz.as_str(), e.unterordner, e.nur_kleiner), (720, "none", "_s", true, false));
        // The entry in the details of the file is on unless someone says otherwise
        let tag = |s: &str| auftrag(&w(s).unwrap(), "av1", Path::new("a.mp4"), "").unwrap().tag;
        assert!(tag("a.mp4") && !tag("a.mp4 --no-tag") && !tag("a.mp4 --ohne-eintrag"));
    }

    #[test]
    fn auftrag_mit_zielordner_und_unterordner() {
        let a = w(r"D:\Clips --ziel E:\Klein --unterordner").unwrap();
        let j = auftrag(&a, "av1", Path::new(r"D:\Clips\Tag 1\Film.alt.mp4"), r"D:\Clips").unwrap();
        assert_eq!((j.output.as_str(), j.mode.as_str(), j.replace), (r"E:\Klein\Tag 1\Film.alt.g2p.mkv", "smart", false));
        let j = auftrag(&w("x --max-mb 20").unwrap(), "h264", Path::new(r"D:\a.mov"), "").unwrap();
        assert_eq!((j.output.as_str(), j.mode.as_str(), &j.groesse["mb"], &j.groesse["format"]), (r"D:\a.g2p.mp4", "groesse", &json!(20.0), &json!("h264")));
        let j = auftrag(&w("x --max-mb 20 --ton ohne --hoehe 720").unwrap(), "", Path::new(r"D:\a.mov"), "").unwrap();
        assert_eq!((&j.groesse["ton"]["mode"], &j.groesse["max_h"]), (&json!("none"), &json!(720)));
    }

    #[test]
    fn liste_loescht_nie_endgueltig() {
        let mut j: Value = serde_json::from_str(jobs::tests::JOB).unwrap();
        j["replace"] = json!(true);
        j["delete_original"] = json!(true);
        let l = aus_liste(&json!({ "art": "GPU2Pass-Auftraege", "auftraege": [j] }).to_string()).unwrap();
        assert!(l[0].replace && !l[0].delete_original);
        assert!(aus_liste("{}").is_err() && aus_liste("x").is_err() && aus_liste(r#"{"art":"GPU2Pass-Auftraege","auftraege":[]}"#).is_err());
    }
}
