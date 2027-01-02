// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Command line for everyone who builds this program into their own scripts: `shrink`, `--list` and `--help` (German names work as well).
use crate::ff::{self, Ctx};
use crate::jobs::{self, with_stem_suffix, Job, Sink};
use crate::head_start;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI32, Ordering};

const HELP: &str = r#"GPU2Pass on the command line

  gpu2pass.exe shrink FILE OR FOLDER ... [options]
      Makes videos smaller. The originals stay as they are.

  gpu2pass.exe --list jobs.json
      Works through a list that was saved in the window
      (menu "..." above the queue, "Save as batch file").

  gpu2pass.exe --help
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
  --fast             Quicker for short videos, but larger files. Concerns AV1
                     with CVVDP, works like version 1.0.
  --thorough         Go through every video twice: around 15 % smaller, but it
                     takes two to three times as long. Concerns AV1 with CVVDP.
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
  --no-tag           Do not name GPU2Pass as the encoder in the details of
                     the file. Title and comment always stay as they are.

Examples
  gpu2pass.exe shrink "D:\Clips\Round 1.mp4"
  gpu2pass.exe shrink D:\Clips --subfolders --cvvdp 9.65 --output D:\Small
  gpu2pass.exe shrink clip.mp4 --max-mb 19 --format h264 --container mp4

Exits with 0 if everything worked, otherwise with 1. In a batch file please
call it with "start /wait", otherwise the batch file will not wait."#;

/// Message in the language of Windows. This output is not seen by a window that could translate it.
fn t(de: String, en: String) -> String {
    if crate::language::windows() == "de" { de } else { en }
}

const HELP_DE: &str = r#"GPU2Pass auf der Kommandozeile

  gpu2pass.exe verkleinern DATEI ODER ORDNER ... [Optionen]
      Macht Videos kleiner. Die Originale bleiben, wie sie sind.

  gpu2pass.exe --liste auftraege.json
      Arbeitet eine Liste ab, die im Fenster gespeichert wurde
      (Menü "..." über der Warteschlange, "Als Batch-Datei speichern").

  gpu2pass.exe --hilfe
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
  --schnell          Kurze Videos gehen schneller, die Dateien werden aber
                     größer. Betrifft AV1 mit CVVDP, wie in Version 1.0.
  --gruendlich       Jedes Video zweimal durchgehen: rund 15 % kleiner, dauert
                     aber zwei- bis dreimal so lange. Betrifft AV1 mit CVVDP.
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
  --ohne-eintrag     GPU2Pass nicht als Encoder in die Angaben der Datei
                     schreiben. Titel und Kommentar bleiben immer erhalten.

Beispiele
  gpu2pass.exe verkleinern "D:\Clips\Runde 1.mp4"
  gpu2pass.exe verkleinern D:\Clips --unterordner --cvvdp 9.65
  gpu2pass.exe verkleinern clip.mp4 --max-mb 19 --format h264

Endet mit 0, wenn alles geklappt hat, sonst mit 1. In einer Batch-Datei
bitte mit "start /wait" aufrufen, sonst wartet sie nicht."#;

/// Understood options of `shrink`.
#[derive(Debug, PartialEq)]
struct Options {
    paths: Vec<String>,
    /// Target in VMAF, 0 = not chosen
    vmaf: f64,
    /// Target in SSIMULACRA 2, 0 = not chosen
    ssimu2: f64,
    /// Target in CVVDP, 0 = not chosen. Without any of the three it is CVVDP 9.55
    cvvdp: f64,
    calm: bool,
    /// Turbo as in version 1.0: larger files, but quicker for short videos
    fast: bool,
    thorough: bool,
    max_mb: f64,
    format: String,
    height: u32,
    container: String,
    audio: String,
    target: Option<PathBuf>,
    suffix: String,
    subfolders: bool,
    only_if_smaller: bool,
    /// Name GPU2Pass in the details of the file
    tag: bool,
}

fn parse(args: &[String]) -> Result<Options, String> {
    let mut w = Options { paths: vec![], vmaf: 0.0, ssimu2: 0.0, cvvdp: 0.0, calm: false, fast: false, thorough: false, max_mb: 0.0, format: String::new(), height: 0, container: String::new(), audio: "copy".into(), target: None, suffix: ".g2p".into(), subfolders: false, only_if_smaller: true, tag: true };
    let mut i = args.iter();
    while let Some(a) = i.next() {
        let mut value = || i.next().filter(|v| !v.starts_with("--")).cloned().ok_or_else(|| t(format!("Hinter {a} fehlt eine Angabe."), format!("{a} needs a value.")));
        let number = |s: String, from: f64, until: f64| s.replace(',', ".").parse::<f64>().ok().filter(|v| (from..=until).contains(v)).ok_or_else(|| t(format!("{a} braucht eine Zahl von {from} bis {until}, nicht „{s}“."), format!("{a} needs a number from {from} to {until}, not “{s}”.")));
        let one_of = |s: String, l: &[&str]| if l.contains(&s.to_lowercase().as_str()) { Ok(s.to_lowercase()) } else { Err(t(format!("{a} kennt „{s}“ nicht. Möglich sind: {}.", l.join(", ")), format!("{a} does not know “{s}”. Possible values: {}.", l.join(", ")))) };
        match a.as_str() {
            "--vmaf" => w.vmaf = number(value()?, 80.0, 99.0)?,
            "--ssimu2" => w.ssimu2 = number(value()?, 30.0, 95.0)?,
            "--cvvdp" => w.cvvdp = number(value()?, 8.0, 9.95)?,
            "--ruhig" | "--calm" => w.calm = true,
            "--schnell" | "--fast" => w.fast = true,
            "--gruendlich" | "--thorough" => w.thorough = true,
            "--max-mb" => w.max_mb = number(value()?, 1.0, 1e6)?,
            "--hoehe" | "--height" => w.height = number(value()?, 100.0, 8640.0)? as u32,
            "--format" => w.format = one_of(value()?, &["av1", "hevc", "h264"])?,
            "--container" => w.container = one_of(value()?, &["mkv", "mp4"])?,
            "--ton" | "--audio" => w.audio = match one_of(value()?, &["kopieren", "aac", "ohne", "copy", "none"])?.as_str() { "aac" => "aac", "ohne" | "none" => "none", _ => "copy" }.into(),
            "--ziel" | "--output" => w.target = Some(value()?.into()),
            "--zusatz" | "--suffix" => w.suffix = value()?,
            "--unterordner" | "--subfolders" => w.subfolders = true,
            "--immer-behalten" | "--keep-larger" => w.only_if_smaller = false,
            "--ohne-eintrag" | "--no-tag" => w.tag = false,
            x if x.starts_with("--") => return Err(t(format!("{x} gibt es nicht. „gpu2pass.exe --hilfe“ zeigt alles."), format!("There is no {x}. “gpu2pass.exe --help” shows everything."))),
            _ => w.paths.push(a.clone()),
        }
    }
    if w.paths.is_empty() {
        return Err(t("Es fehlt eine Datei oder ein Ordner. „gpu2pass.exe --hilfe“ zeigt, wie es geht.".into(), "A file or folder is missing. “gpu2pass.exe --help” shows how it works.".into()));
    }
    if w.suffix.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|']) {
        return Err(t("Der Zusatz enthält Zeichen, die in Dateinamen nicht erlaubt sind.".into(), "The suffix contains characters that are not allowed in file names.".into()));
    }
    if [w.vmaf, w.ssimu2, w.cvvdp].iter().filter(|z| **z > 0.0).count() > 1 {
        return Err(t("Es geht nur eins davon: --cvvdp, --vmaf oder --ssimu2.".into(), "Only one of these is possible: --cvvdp, --vmaf or --ssimu2.".into()));
    }
    if w.calm && (w.vmaf <= 0.0 || w.max_mb > 0.0) {
        return Err(t("--ruhig geht nur zusammen mit --vmaf.".into(), "--calm only works together with --vmaf.".into()));
    }
    if w.container.is_empty() {
        w.container = if w.max_mb > 0.0 { "mp4" } else { "mkv" }.into();
    }
    if w.max_mb > 0.0 && w.audio == "copy" {
        w.audio = "aac".into(); // otherwise the audio alone can break the limit
    }
    Ok(w)
}

fn job(w: &Options, format: &str, file: &Path, root: &str) -> Result<Job, String> {
    let mut dir = file.parent().unwrap_or(Path::new("")).to_path_buf();
    if let Some(z) = &w.target {
        // Rebuild subfolders if a whole folder was given
        let subfolder = file.parent().filter(|_| !root.is_empty()).and_then(|d| d.strip_prefix(root).ok()).unwrap_or(Path::new(""));
        dir = z.join(subfolder);
    }
    let out = dir.join(with_stem_suffix(file, &w.suffix).file_name().unwrap()).with_extension("");
    let out = format!("{}.{}", out.display(), w.container);
    let smart = w.max_mb <= 0.0;
    let metric = if w.vmaf > 0.0 { "vmaf" } else if w.ssimu2 > 0.0 { "ssimu2" } else { "cvvdp" };
    serde_json::from_value(json!({ "id": "cli", "input": file, "output": out, "segments": [], "join": true, "mode": if smart { "smart" } else { "groesse" },
        "groesse": if smart { Value::Null } else { json!({ "mb": w.max_mb, "format": format, "max_h": w.height, "huelle": w.container, "ton": if w.audio == "none" { json!({ "mode": "none" }) } else { json!({}) }, "angaben": true, "tag": w.tag }) },
        "video": { "codec": format, "preset": "p7", "tune": "hq", "ten_bit": smart && format == "av1", "rc": "cq", "size_mb": 0, "cq": 30, "bitrate_k": 8000, "multipass": false, "scale_h": w.height, "fps": 0 },
        "smart": { "adaptive": format == "av1", "turbo": true, "target": "vmaf", "vmaf": if w.vmaf > 0.0 { w.vmaf } else { 93.0 }, "metric": metric, "ssimu2": w.ssimu2, "cvvdp": if metric == "cvvdp" && w.cvvdp <= 0.0 { 9.55 } else { w.cvvdp }, "ruhig": w.calm, "smaller": !w.fast, "thorough": w.thorough, "percent": 50, "size_mb": 500, "bitrate_k": 6000, "probes": [26, 38], "workers": 6, "min_scene": 2, "max_scene": 10, "scene_threshold": 8,
            "refine": 1, "tol_low": 0.5, "tol_high": 1.5, "measure": "auto", "subsample": 0, "keep_work": false, "report": false, "short_probe": 1 },
        "audio": { "mode": w.audio, "bitrate_k": 160, "first_only": false }, "subs": true, "metadata": true, "tag": w.tag, "overwrite": false, "on_exists": "rename", "faststart": true, "only_smaller": w.only_if_smaller && smart })).map_err(|e| e.to_string())
}

/// Jobs from a saved list. This way never deletes anything for good.
fn from_list(text: &str) -> Result<Vec<Job>, String> {
    let d: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| t("Diese Datei ist beschädigt oder keine Auftragsliste.".into(), "This file is damaged or not a job list.".into()))?;
    if d["art"] != "GPU2Pass-Auftraege" {
        return Err(t("Diese Datei ist keine Auftragsliste von GPU2Pass.".into(), "This file is not a GPU2Pass job list.".into()));
    }
    let mut l: Vec<Job> = serde_json::from_value(d["auftraege"].clone()).map_err(|e| t(format!("Die Auftragsliste ist unlesbar: {e}"), format!("The job list cannot be read: {e}")))?;
    l.iter_mut().for_each(|j| j.delete_original = false);
    if l.is_empty() { Err(t("In dieser Liste steht kein Auftrag.".into(), "This list contains no jobs.".into())) } else { Ok(l) }
}

/// Progress in steps of ten, so that a log stays readable, too.
struct TenPercentSteps(AtomicI32);

impl Sink for TenPercentSteps {
    fn progress(&self, phase: &str, fraction: f64, _: &str) {
        let p = (fraction * 10.0).floor() as i32;
        if fraction >= 0.0 && self.0.swap(p, Ordering::Relaxed) != p && p > 0 {
            println!("  {:>3} %  {phase}", p * 10);
        }
    }
    fn log(&self, _: &str) {}
}

fn run_all(mut l: Vec<Job>) -> Result<bool, String> {
    let tools = ff::find_tools(None)?;
    let (n, mut good, mut before, mut to) = (l.len(), 0, 0u64, 0u64);
    for j in &mut l {
        if j.video.codec.is_empty() {
            j.video.codec = ["av1", "hevc", "h264"].iter().find(|c| tools.encoders.iter().any(|e| e == jobs::encoder_name(c))).ok_or_else(|| t("Keine passende NVIDIA-Grafikkarte gefunden.".into(), "No suitable NVIDIA graphics card found.".into()))?.to_string();
            j.smart.adaptive = j.video.codec == "av1";
            j.video.ten_bit = j.mode == "smart" && j.video.codec == "av1"; // as in `job`, the format was still open there
            if j.mode == "groesse" {
                j.size_request["format"] = json!(j.video.codec);
            }
        }
    }
    for (i, j) in l.iter().enumerate() {
        println!("[{}/{n}] {}", i + 1, j.input);
        head_start::plan(&tools, Some(j), &l[i + 1..]);
        match head_start::execute(&tools, &Ctx::default(), j, &TenPercentSteps(AtomicI32::new(-1))) {
            Ok(r) => {
                good += 1;
                let mb = |b: u64| b as f64 / 1048576.0;
                if r.outputs.is_empty() {
                    println!("  {}", r.note);
                } else {
                    println!("  {}: {}  ({:.1} / {:.1} MB{})", t("Fertig".into(), "Done".into()), r.outputs.join(", "), mb(r.out_bytes), mb(r.in_bytes), r.smart.as_ref().map_or(String::new(), |s| crate::smart::Metric::parse(s.metric).map_or_else(|| format!(", VMAF {:.1}", s.vmaf_mean), |m| format!(", {} {}", m.label(), m.show(s.vmaf_mean)))));
                    if !r.note.is_empty() {
                        println!("  {}", r.note);
                    }
                    (before, to) = (before + r.in_bytes, to + r.out_bytes);
                }
            }
            Err(e) => println!("  {}: {}", t("Fehler".into(), "Error".into()), e.lines().next().unwrap_or_default()),
        }
    }
    let saved = before.saturating_sub(to) as f64 / 1048576.0;
    println!("{}", t(format!("{good} von {n} fertig, {saved:.1} MB gespart."), format!("{good} of {n} done, {saved:.1} MB saved.")));
    Ok(good == n)
}

/// Output of `--version`. The attribution has to stay in modified versions, see ADDITIONAL-TERMS.md.
fn version() -> String {
    format!("GPU2Pass {}\nBased on GPU2Pass by Baturnatur, https://github.com/B4turnatur\nLicense GPL-3.0-only with additional terms. This is free software, there is NO WARRANTY.", env!("CARGO_PKG_VERSION"))
}

/// Does it know these arguments? Then no window is opened; returns the exit code.
pub fn try_run(args: &[String]) -> Option<i32> {
    let what = args.get(1)?.as_str();
    if !matches!(what, "--hilfe" | "--help" | "-h" | "/?" | "--version" | "-V" | "--liste" | "--list" | "verkleinern" | "shrink" | "compress") {
        return None;
    }
    crate::win::console();
    let r = match what {
        "--version" | "-V" => {
            println!("{}", version());
            return Some(0);
        }
        "--liste" | "--list" => args.get(2).ok_or_else(|| t("Es fehlt der Name der Auftragsliste.".into(), "The name of the job list is missing.".into())).and_then(|f| std::fs::read_to_string(f).map_err(|e| format!("{f}: {e}"))).and_then(|t| from_list(&t)).and_then(run_all),
        "verkleinern" | "shrink" | "compress" => parse(&args[2..]).and_then(|w| {
            let l = crate::without_backups(ff::expand_paths(&w.paths, w.subfolders));
            let l: Vec<_> = l.into_iter().filter(|f| f.root.is_empty() || w.suffix.is_empty() || !Path::new(&f.path).file_stem().is_some_and(|s| s.to_string_lossy().to_lowercase().ends_with(&w.suffix.to_lowercase()))).collect();
            if l.is_empty() {
                return Err(t("Dort sind keine Videos.".into(), "There are no videos there.".into()));
            }
            run_all(l.iter().map(|f| std::path::absolute(&f.path).map_err(|e| e.to_string()).and_then(|p| job(&w, &w.format, &p, &f.root))).collect::<Result<_, _>>()?)
        }),
        _ => {
            println!("{}", if what == "--hilfe" { HELP_DE.into() } else { t(HELP_DE.into(), HELP.into()) });
            return Some(0);
        }
    };
    Some(match r {
        Ok(whole) => !whole as i32,
        Err(e) => {
            println!("{e}");
            1
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(s: &str) -> Result<Options, String> {
        parse(&s.split_whitespace().map(String::from).collect::<Vec<_>>())
    }

    #[test]
    fn version_names_author_and_license() {
        let v = version();
        for s in [env!("CARGO_PKG_VERSION"), "GPU2Pass by Baturnatur", "https://github.com/B4turnatur", "GPL-3.0", "NO WARRANTY"] {
            assert!(v.contains(s), "{s} fehlt: {v}");
        }
        assert!(HELP.contains("--version") && HELP_DE.contains("--version"));
    }

    #[test]
    fn options_are_understood() {
        let a = w(r"D:\a.mp4 --vmaf 95,5 --format HEVC --hoehe 1080 --unterordner --ton ohne").unwrap();
        assert_eq!((a.vmaf, a.format.as_str(), a.height, a.subfolders, a.audio.as_str(), a.container.as_str()), (95.5, "hevc", 1080, true, "none", "mkv"));
        let b = w("a.mp4 --max-mb 19").unwrap();
        assert_eq!((b.container.as_str(), b.audio.as_str()), ("mp4", "aac"));
        for (s, expected) in [("", "fehlt"), ("a.mp4 --vmaf", "fehlt eine Angabe"), ("a.mp4 --vmaf --unterordner", "fehlt eine Angabe"), ("a.mp4 --vmaf 20", "80 bis 99"), ("a.mp4 --format vp9", "av1, hevc, h264"), ("a.mp4 --quatsch", "gibt es nicht"), ("a.mp4 --zusatz a/b", "nicht erlaubt")] {
            assert!(w(s).is_err() && (crate::language::windows() != "de" || w(s).unwrap_err().contains(expected)), "{s}: {:?}", w(s));
        }
        assert_eq!(w("a.mp4 --ssimu2 70").unwrap().ssimu2, 70.0);
        assert_eq!(w("a.mp4 --cvvdp 9,7").unwrap().cvvdp, 9.7);
        let smaller = |s: &str| job(&w(s).unwrap(), "av1", Path::new("a.mp4"), "").unwrap().smart.smaller;
        assert!(smaller("a.mp4") && !smaller("a.mp4 --fast") && !smaller("a.mp4 --schnell"));
        let thorough = |s: &str| job(&w(s).unwrap(), "av1", Path::new("a.mp4"), "").unwrap().smart.thorough;
        assert!(!thorough("a.mp4") && thorough("a.mp4 --thorough") && thorough("a.mp4 --gruendlich"));
        // Without any choice it measures with CVVDP
        let metric_of = |s: &str| { let j = job(&w(s).unwrap(), "av1", Path::new("a.mp4"), "").unwrap().smart; (j.metric, j.vmaf, j.ssimu2, j.cvvdp) };
        assert_eq!(metric_of("a.mp4"), ("cvvdp".into(), 93.0, 0.0, 9.55));
        assert_eq!(metric_of("a.mp4 --cvvdp 9.7"), ("cvvdp".into(), 93.0, 0.0, 9.7));
        assert_eq!(metric_of("a.mp4 --vmaf 95"), ("vmaf".into(), 95.0, 0.0, 0.0));
        assert_eq!(metric_of("a.mp4 --ssimu2 60"), ("ssimu2".into(), 93.0, 60.0, 0.0));
        assert!(w("a.mp4 --vmaf 93 --cvvdp 9.5").is_err() && w("a.mp4 --vmaf 93 --ssimu2 60").is_err() && w("a.mp4 --calm").is_err());
        assert!(w("a.mp4 --ruhig --vmaf 94").unwrap().calm && w("a.mp4 --ruhig --max-mb 20").is_err() && w("a.mp4 --calm --cvvdp 9.5").is_err());
        assert!(w("a.mp4 --cvvdp 93").is_err() && w("a.mp4 --cvvdp 9.6 --ssimu2 60").is_err());
        for o in ["--vmaf", "--ssimu2", "--cvvdp", "--ruhig", "--schnell", "--max-mb", "--format", "--hoehe", "--container", "--ton", "--ziel", "--zusatz", "--unterordner", "--immer-behalten", "--ohne-eintrag"] {
            assert!(HELP_DE.contains(o), "{o} fehlt in der Hilfe");
        }
        for o in ["--vmaf", "--ssimu2", "--cvvdp", "--calm", "--fast", "--max-mb", "--format", "--height", "--container", "--audio", "--output", "--suffix", "--subfolders", "--keep-larger", "--no-tag"] {
            assert!(HELP.contains(o), "{o} fehlt in der englischen Hilfe");
        }
        assert!(HELP_DE.lines().chain(HELP.lines()).all(|l| l.chars().count() <= 80), "passt nicht in ein normales Fenster");
        let e = w("a.mp4 --height 720 --audio none --output X --suffix _s --subfolders --keep-larger").unwrap();
        assert_eq!((e.height, e.audio.as_str(), e.suffix.as_str(), e.subfolders, e.only_if_smaller), (720, "none", "_s", true, false));
        // The entry in the details of the file is on unless someone says otherwise
        let tag = |s: &str| job(&w(s).unwrap(), "av1", Path::new("a.mp4"), "").unwrap().tag;
        assert!(tag("a.mp4") && !tag("a.mp4 --no-tag") && !tag("a.mp4 --ohne-eintrag"));
    }

    #[test]
    fn job_with_target_folder_and_subfolders() {
        let a = w(r"D:\Clips --ziel E:\Klein --unterordner").unwrap();
        let j = job(&a, "av1", Path::new(r"D:\Clips\Tag 1\Film.alt.mp4"), r"D:\Clips").unwrap();
        assert_eq!((j.output.as_str(), j.mode.as_str(), j.replace), (r"E:\Klein\Tag 1\Film.alt.g2p.mkv", "smart", false));
        let j = job(&w("x --max-mb 20").unwrap(), "h264", Path::new(r"D:\a.mov"), "").unwrap();
        assert_eq!((j.output.as_str(), j.mode.as_str(), &j.size_request["mb"], &j.size_request["format"]), (r"D:\a.g2p.mp4", "groesse", &json!(20.0), &json!("h264")));
        let j = job(&w("x --max-mb 20 --ton ohne --hoehe 720").unwrap(), "", Path::new(r"D:\a.mov"), "").unwrap();
        assert_eq!((&j.size_request["ton"]["mode"], &j.size_request["max_h"]), (&json!("none"), &json!(720)));
    }

    #[test]
    fn list_never_deletes_for_good() {
        let mut j: Value = serde_json::from_str(jobs::tests::JOB).unwrap();
        j["replace"] = json!(true);
        j["delete_original"] = json!(true);
        let l = from_list(&json!({ "art": "GPU2Pass-Auftraege", "auftraege": [j] }).to_string()).unwrap();
        assert!(l[0].replace && !l[0].delete_original);
        assert!(from_list("{}").is_err() && from_list("x").is_err() && from_list(r#"{"art":"GPU2Pass-Auftraege","auftraege":[]}"#).is_err());
    }
}
