// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Alles rund um ffmpeg/ffprobe: finden, starten (abbrechbar), Datei untersuchen.

use crate::win;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const CREATE_NO_WINDOW: u32 = 0x0800_0000; // kein aufblitzendes Konsolenfenster pro ffmpeg-Aufruf
const BELOW_NORMAL_PRIORITY: u32 = 0x0000_4000;
/// "Im Hintergrund arbeiten": ffmpeg laeuft mit niedrigerer Prioritaet, der Rechner bleibt fluessig.
pub static LOW_PRIORITY: AtomicBool = AtomicBool::new(false);
/// Eigenes ffmpeg mit libvmaf_cuda; wird benutzt, wenn vorhanden (wie in gpu2pass.py).
pub const GPU_FFMPEG_DIR: &str = r"C:\ffmpeg-cuda\bin";
pub const CANCELLED: &str = "Abgebrochen";
/// Endungen, die in Ordnern als Video gelten. Dieselbe Liste steht in `ui/app.js` und `ui/mediathek.wahl.js`.
pub const VIDEO_EXT: [&str; 53] = [
    "mkv", "mp4", "mov", "webm", "m4v", "ts", "avi", "flv", "mts", "m2ts", "wmv", "mpg", "mpeg", "3gp", "ogv", "vob", "mxf",
    "divx", "xvid", "asf", "f4v", "3g2", "m2v", "m1v", "m2p", "m2t", "mpe", "mpv", "tod", "evo", "vro", "qt", "mk3d", "ogm",
    "rm", "rmvb", "dv", "amv", "wtv", "dvr-ms", "nut", "y4m", "ivf", "obu", "mjpg", "mjpeg", "h264", "264", "avc", "h265", "265",
    "hevc", "bik",
];

/// Welches ffmpeg benutzt wird und was es kann.
#[derive(Clone, Serialize, Default)]
pub struct Tools {
    pub ffmpeg: String,
    pub ffprobe: String,
    pub version: String,
    pub vmaf: bool,
    pub vmaf_cuda: bool,
    pub encoders: Vec<String>,
    /// NVENC-Formate, die dieses ffmpeg kennt, die Grafikkarte aber nicht (z. B. "av1_nvenc" auf RTX 20 und 30)
    pub card_missing: Vec<String>,
    /// Warum gar nichts auf der Karte geht: "" = alles gut, "none" = keine passende Karte, "driver" = Treiber zu alt
    pub card_problem: &'static str,
    /// Encoder kennt `-lookahead_level` (gruendliche Vorausschau, neuere NVENC-Treiber)
    pub la_level: bool,
    /// Was GPU2Pass damit anbieten kann (Namen wie mit der Oberflaeche vereinbart)
    pub features: Vec<String>,
    /// alle Filter ("f:crop") und Encoder ("e:gif") dieses ffmpeg
    #[serde(skip)]
    pub caps: HashSet<String>,
    /// zweites ffmpeg fuer das, was dem ersten fehlt (z. B. Text-Untertitel einbrennen, WebP)
    #[serde(skip)]
    pub extra: Option<Arc<Tools>>,
}

impl Tools {
    pub fn can(&self, caps: &[&str]) -> bool {
        caps.iter().all(|c| self.caps.contains(*c))
    }

    /// Das ffmpeg, das alles Genannte kann: zuerst das normale, sonst das zweite.
    pub fn pick(&self, caps: &[&str]) -> Option<&Tools> {
        if self.can(caps) {
            return Some(self);
        }
        self.extra.as_deref().filter(|t| t.can(caps))
    }

    fn feature_list(&self) -> Vec<String> {
        let nvenc = ["e:av1_nvenc", "e:hevc_nvenc", "e:h264_nvenc"].iter().any(|e| self.can(&[e]));
        let mut out = vec!["join_files", "pause", "watch", "notify", "free_space", "text_files", "explorer_menu", "waveform", "replace_rules", "ki"];
        for (name, need) in [
            ("crop", &["f:crop"] as &[&str]),
            ("rotate", &["f:transpose", "f:hflip", "f:vflip"]),
            ("speed", &["f:setpts", "f:atempo", "f:fps"]),
            ("fade", &["f:fade", "f:afade"]),
            ("denoise", &["f:hqdn3d"]),
            ("sharpen", &["f:cas"]),
            ("deinterlace", &["f:bwdif"]),
            ("tonemap", &["f:lut3d", "f:setparams"]),
        ] {
            if nvenc && self.can(need) {
                out.push(name);
            }
        }
        if nvenc {
            out.push("size_simple");
            out.extend(crate::smart::FEATURES);
        }
        for (name, need) in [
            ("tracks", &["e:aac"] as &[&str]),
            ("gain", &["f:volume", "f:alimiter", "e:aac"]),
            ("audio_only", &["e:aac", "e:flac", "e:pcm_s16le"]),
            ("gif", &["f:palettegen", "f:paletteuse", "e:gif"]),
            ("detect_crop", &["f:cropdetect", "f:metadata"]),
            ("thumbs", &["e:mjpeg"]),
        ] {
            if self.can(need) {
                out.push(name);
            }
        }
        if self.pick(&["e:libmp3lame"]).is_some() || self.can(&["e:mp3_mf"]) {
            out.push("mp3");
        }
        if self.pick(&["e:libwebp_anim"]).is_some() {
            out.push("webp");
        }
        if nvenc && self.pick(&["f:subtitles", "e:h264_nvenc"]).is_some() {
            out.push("burn_subs");
        }
        out.into_iter().map(String::from).collect()
    }
}

/// Abbruch-Schalter fuer einen Lauf: merkt sich alle laufenden ffmpeg-Prozesse und beendet sie auf Wunsch.
#[derive(Default)]
pub struct Ctx {
    cancel: AtomicBool,
    pids: Mutex<HashSet<u32>>,
    /// angehalten seit ... (None = laeuft); Reihenfolge der Sperren: erst `pids`, dann `paused`
    paused: Mutex<Option<Instant>>,
    paused_total: Mutex<Duration>,
    /// Arbeitet dieser Auftrag nur vor (vorlauf.rs)? Dann sein Platz in der Reihe, sonst 0.
    rang: u64,
    /// Vorgearbeitet: erst weiter, wenn der Auftrag wirklich dran ist
    offen: AtomicBool,
    /// Seit wann er darauf wartet
    am_tor: Mutex<Option<Instant>>,
}

impl Ctx {
    /// Für einen Auftrag, der im Hintergrund vorarbeitet.
    pub fn vorlauf(rang: u64) -> Ctx {
        Ctx { rang, ..Default::default() }
    }

    pub fn rang(&self) -> u64 {
        self.rang
    }

    pub fn im_hintergrund(&self) -> bool {
        self.rang > 0
    }

    pub fn am_tor(&self) -> Option<Instant> {
        *self.am_tor.lock().unwrap()
    }

    pub fn oeffnen(&self) {
        self.offen.store(true, Ordering::SeqCst);
    }

    /// Hier hält ein vorgearbeiteter Auftrag an, bis er dran ist. Alle anderen gehen durch.
    pub fn tor(&self) -> Result<(), String> {
        if self.im_hintergrund() {
            self.am_tor.lock().unwrap().get_or_insert_with(Instant::now);
        }
        while self.im_hintergrund() && !self.offen.load(Ordering::SeqCst) {
            if self.cancelled() {
                return Err(CANCELLED.into());
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        Ok(())
    }

    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    /// Laufenden Prozess fuer Abbruch und Pause registrieren bzw. austragen.
    pub fn track(&self, pid: u32) {
        let mut pids = self.pids.lock().unwrap();
        pids.insert(pid);
        win::die_with_us(pid);
        if self.cancelled() {
            win::terminate(pid);
        } else if self.is_paused() {
            win::suspend(pid);
        }
    }

    pub fn untrack(&self, pid: u32) {
        self.pids.lock().unwrap().remove(&pid);
    }

    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::SeqCst);
        for pid in self.pids.lock().unwrap().iter() {
            win::terminate(*pid); // geht auch bei angehaltenen Prozessen
        }
    }

    pub fn is_paused(&self) -> bool {
        self.paused.lock().unwrap().is_some()
    }

    /// Haelt alle laufenden Prozesse an; neue werden gleich nach dem Start angehalten.
    pub fn pause(&self) {
        let pids = self.pids.lock().unwrap();
        let mut p = self.paused.lock().unwrap();
        if p.is_none() {
            *p = Some(Instant::now());
            pids.iter().for_each(|&pid| win::suspend(pid));
        }
    }

    pub fn resume(&self) {
        let pids = self.pids.lock().unwrap();
        if let Some(since) = self.paused.lock().unwrap().take() {
            *self.paused_total.lock().unwrap() += since.elapsed();
            pids.iter().for_each(|&pid| win::resume(pid));
        }
    }

    /// Wie lange insgesamt angehalten war (zaehlt nicht als Rechenzeit).
    pub fn paused_time(&self) -> Duration {
        *self.paused_total.lock().unwrap() + self.paused.lock().unwrap().map_or(Duration::ZERO, |t| t.elapsed())
    }

    /// Wartet zwischen zwei Schritten, solange angehalten ist.
    pub fn wait_while_paused(&self) {
        while self.is_paused() && !self.cancelled() {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

pub struct Out {
    pub stdout: String,
    pub stderr: String,
}

/// Prüft tatsächlich Schreibzugriff, auch wenn ein Verzeichnis bereits existiert.
fn writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".write-{}-{:?}", std::process::id(), std::thread::current().id()));
    if std::fs::create_dir_all(dir).is_err() || std::fs::File::create_new(&probe).is_err() {
        return false;
    }
    std::fs::remove_file(probe).is_ok()
}

/// Tragbare Fassung: Liegt `portable.txt` neben dem Programm, bleibt alles in diesem Ordner. Das hier ist der Ordner des Programms.
pub fn portable() -> Option<&'static Path> {
    static ORDNER: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    ORDNER.get_or_init(|| {
        let d = std::env::current_exe().ok()?.parent()?.to_path_buf();
        d.join("portable.txt").is_file().then_some(d)
    }).as_deref()
}

pub fn data_dir() -> Option<&'static Path> {
    static DIR: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    DIR.get_or_init(|| {
        let local = std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("GPU2Pass-Open"));
        // Ist der Ordner schreibgeschuetzt (zum Beispiel unter „Programme“), geht es wie bei der normalen Fassung weiter
        [portable().map(|d| d.join("data")), local, Some(std::env::temp_dir().join("GPU2Pass-Open"))]
            .into_iter().flatten().find(|p| writable(p))
    }).as_deref()
}

pub fn cuda_cache() -> Option<&'static Path> {
    static CACHE: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| {
        if std::env::var_os("CUDA_CACHE_DISABLE").is_some_and(|s| s == "1") {
            return None;
        }
        std::env::var_os("CUDA_CACHE_PATH").map(PathBuf::from)
            .filter(|p| p.is_absolute() && writable(p))
            .or_else(|| data_dir().map(|d| d.join("cuda")).filter(|p| writable(p)))
    }).as_deref()
}

/// Neuer Programmaufruf ohne Konsolenfenster und ohne Tastatureingabe.
pub fn cmd(program: &str) -> Command {
    let mut c = Command::new(program);
    if let Some(dir) = cuda_cache() {
        c.env("CUDA_CACHE_PATH", dir);
    }
    c.creation_flags(CREATE_NO_WINDOW | prio()).stdin(Stdio::null());
    c
}

pub fn prio() -> u32 {
    if LOW_PRIORITY.load(Ordering::Relaxed) { BELOW_NORMAL_PRIORITY } else { 0 }
}

pub fn run(ctx: Option<&Ctx>, c: Command) -> Result<Out, String> {
    run_lines(ctx, c, |_| {})
}

/// Startet ein Programm und wartet. `on_line` bekommt jede Zeile der Standardausgabe (fuer `-progress pipe:1`).
/// Fehler: Text mit Befehl und den letzten Zeilen der Fehlerausgabe; bei Abbruch genau `CANCELLED`.
pub fn run_lines(ctx: Option<&Ctx>, c: Command, mut on_line: impl FnMut(&str)) -> Result<Out, String> {
    run_lines_until(ctx, c, |l| {
        on_line(l);
        true
    })
}

/// Wie `run_lines`, aber `on_line` kann mit `false` vorzeitig aufhoeren: das Programm wird dann beendet und
/// das Ergebnis gilt als Erfolg (z. B. Schnittsuche, die nur bis zu einem bestimmten Bild laufen soll).
pub fn run_lines_until(ctx: Option<&Ctx>, mut c: Command, mut on_line: impl FnMut(&str) -> bool) -> Result<Out, String> {
    if let Some(x) = ctx {
        x.wait_while_paused();
        if x.cancelled() {
            return Err(CANCELLED.into());
        }
    }
    c.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = c
        .spawn()
        .map_err(|e| format!("{} lässt sich nicht starten: {e}", c.get_program().to_string_lossy()))?;
    let pid = child.id();
    if let Some(x) = ctx {
        x.track(pid);
    }
    let mut err_pipe = child.stderr.take().unwrap();
    let err_thread = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = err_pipe.read_to_end(&mut b);
        b
    });
    let mut stdout = String::new();
    let mut stopped = false;
    for line in BufReader::new(child.stdout.take().unwrap()).split(b'\n') {
        let Ok(line) = line else { break };
        let s = String::from_utf8_lossy(&line);
        let s = s.trim_end_matches('\r');
        stdout.push_str(s);
        stdout.push('\n');
        if !on_line(s) {
            stopped = true;
            let _ = child.kill();
            break;
        }
    }
    let status = child.wait();
    let stderr = String::from_utf8_lossy(&err_thread.join().unwrap_or_default()).into_owned();
    if let Some(x) = ctx {
        x.untrack(pid);
        if x.cancelled() {
            return Err(CANCELLED.into());
        }
    }
    match status {
        _ if stopped => Ok(Out { stdout, stderr }),
        Ok(s) if s.success() => Ok(Out { stdout, stderr }),
        Ok(s) => Err(format!(
            "Befehl fehlgeschlagen (Code {}):\n  {:?}\n{}",
            s.code().unwrap_or(-1),
            c,
            tail(&stderr, 3000)
        )),
        Err(e) => Err(format!("Warten auf {:?} fehlgeschlagen: {e}", c.get_program())),
    }
}

/// Wie `run`, aber die Standardausgabe kommt als rohe Bytes in Haeppchen (z. B. Tonwerte).
pub fn run_bytes(ctx: &Ctx, mut c: Command, mut on_data: impl FnMut(&[u8])) -> Result<(), String> {
    ctx.wait_while_paused();
    if ctx.cancelled() {
        return Err(CANCELLED.into());
    }
    c.stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = c.spawn().map_err(|e| format!("{} lässt sich nicht starten: {e}", c.get_program().to_string_lossy()))?;
    ctx.track(child.id());
    let mut out = child.stdout.take().unwrap();
    let mut buf = vec![0u8; 1 << 16];
    while let Ok(n) = out.read(&mut buf) {
        if n == 0 {
            break;
        }
        on_data(&buf[..n]);
    }
    let status = child.wait();
    ctx.untrack(child.id());
    if ctx.cancelled() {
        return Err(CANCELLED.into());
    }
    match status {
        Ok(s) if s.success() => Ok(()),
        _ => Err(format!("Befehl fehlgeschlagen: {c:?}")),
    }
}

fn tail(s: &str, max: usize) -> &str {
    let mut start = s.len().saturating_sub(max);
    while !s.is_char_boundary(start) {
        start += 1;
    }
    s[start..].trim()
}

/// Letzte nicht-leere Zeile einer Fehlermeldung (fuer kurze Hinweise).
pub fn last_line(s: &str) -> String {
    s.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").trim().chars().take(240).collect()
}

/// Nativer GPU-Helfer g2pnv.exe (Smart 2.3): neben GPU2Pass.exe, neben ffmpeg oder im Bauordner `app/native/build`.
/// `G2P_NATIVE=0` schaltet ihn ab (Vergleichsmessungen), `G2P_NATIVE=<Pfad>` waehlt eine bestimmte Datei.
pub fn native_exe(tools: &Tools) -> Option<PathBuf> {
    match std::env::var_os("G2P_NATIVE") {
        Some(v) if v == "0" => return None,
        Some(v) if !v.is_empty() => return Some(PathBuf::from(v)).filter(|p| p.is_file()),
        _ => {}
    }
    let exe_dir = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf));
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(d) = &exe_dir {
        dirs.push(d.clone());
        // Entwicklung: app/target/release/gpu2pass.exe bzw. GPU2Pass.exe im Projektordner
        dirs.push(d.join(r"..\..\native\build"));
        dirs.push(d.join(r"app\native\build"));
    }
    if let Some(d) = Path::new(&tools.ffmpeg).parent() {
        dirs.push(d.to_path_buf());
    }
    dirs.into_iter().map(|d| d.join("g2pnv.exe")).find(|p| p.is_file())
}

/// Was bedeutet die Absage von NVENC? Some("codec" | "none" | "driver") = geht auf dieser Karte grundsätzlich nicht,
/// None = etwas anderes (alle Plätze belegt, Speicher voll): Das kann beim Auftrag schon wieder gehen.
fn card_verdict(err: &str) -> Option<&'static str> {
    let has = |list: &[&str]| list.iter().any(|k| err.contains(k));
    if has(&["does not support the required nvenc API", "minimum required Nvidia driver"]) {
        Some("driver")
    } else if has(&["Codec not supported"]) {
        Some("codec") // ffmpeg hängt „No capable devices found“ an, deshalb zuerst
    } else if has(&["Cannot load nvcuda", "Cannot load nvEncodeAPI", "No capable devices found", "CUDA_ERROR_NO_DEVICE", "no CUDA-capable device"]) {
        Some("none")
    } else {
        None
    }
}

/// Fragt die Karte selbst: ffmpeg nennt auch Encoder, die nur in der Software stecken. Je Format zwei winzige Bilder, gleichzeitig.
/// Kann die Karte alles, wird das gemerkt: Die Probe dauert gut eine halbe Sekunde und ändert sich erst mit Karte, Treiber oder ffmpeg.
fn card_check(ffmpeg: &str) -> Vec<(&'static str, Option<&'static str>)> {
    const ALL: [&str; 3] = ["av1_nvenc", "hevc_nvenc", "h264_nvenc"];
    let stamp = |p: &Path| p.metadata().ok().map(|m| format!("{} {:?}", m.len(), m.modified().ok()));
    let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let key = std::env::var_os("CUDA_VISIBLE_DEVICES").is_none().then(|| {
        Some(format!("{ffmpeg}\n{}\n{}\n{}", stamp(Path::new(ffmpeg))?, stamp(&Path::new(&system).join(r"System32\nvcuda.dll"))?, crate::karte::karte_name()?))
    }).flatten();
    let file = data_dir().map(|d| d.join("karte.txt"));
    // Ein Absatz je ffmpeg: Neben dem eigenen wird oft noch ein zweites benutzt
    let known = file.as_ref().and_then(|f| std::fs::read_to_string(f).ok()).unwrap_or_default();
    if key.as_ref().is_some_and(|k| known.split("\n\n").any(|x| x == k)) {
        return ALL.into_iter().map(|e| (e, None)).collect();
    }
    let mut clean = true;
    let found = std::thread::scope(|s| {
        let runs: Vec<_> = ALL
            .into_iter()
            .map(|e| {
                (e, s.spawn(move || {
                    let mut c = cmd(ffmpeg);
                    c.args(["-hide_banner", "-v", "warning", "-f", "lavfi", "-i", "color=black:s=640x360:r=30", "-frames:v", "2", "-c:v", e, "-f", "null", "-"]);
                    run(None, c).err()
                }))
            })
            .collect();
        runs.into_iter().map(|(e, r)| {
            let err = r.join().unwrap_or(None);
            clean &= err.is_none();
            (e, err.and_then(|x| card_verdict(&x)))
        }).collect()
    });
    if let (true, Some(k), Some(f)) = (clean, key, file) {
        let old = known.split("\n\n").filter(|x| !x.is_empty() && !x.starts_with(&format!("{ffmpeg}\n"))).take(3);
        let _ = std::fs::write(f, std::iter::once(k.as_str()).chain(old).collect::<Vec<_>>().join("\n\n"));
    }
    found
}

/// Welche Formate fallen weg, und geht überhaupt etwas?
fn card_result(found: Vec<(&str, Option<&'static str>)>) -> (Vec<String>, &'static str) {
    let missing: Vec<String> = found.iter().filter(|(_, v)| v.is_some()).map(|(e, _)| e.to_string()).collect();
    let problem = if missing.len() < found.len() || found.is_empty() { "" } else if found.iter().any(|(_, v)| *v == Some("driver")) { "driver" } else { "none" };
    (missing, problem)
}

/// Sucht ffmpeg + ffprobe: angegebener Ordner, sonst `G2P_FFMPEG` (Tests), sonst C:\ffmpeg-cuda\bin, sonst neben der .exe, sonst PATH.
/// Die tragbare Fassung nimmt immer zuerst das ffmpeg, das bei ihr liegt.
pub fn find_tools(dir: Option<&str>) -> Result<Tools, String> {
    let test = std::env::var("G2P_FFMPEG").ok();
    let wanted = dir.map(str::trim).filter(|d| !d.is_empty()).or(test.as_deref().filter(|d| !d.is_empty()));
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(d) = wanted {
        let p = PathBuf::from(d);
        dirs.push(if p.is_dir() { p } else { p.parent().map(Path::to_path_buf).unwrap_or(p) });
    } else {
        dirs.extend(portable().map(Path::to_path_buf));
        dirs.push(PathBuf::from(GPU_FFMPEG_DIR));
        if let Some(d) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) {
            dirs.push(d);
        }
    }
    let found = dirs.iter().find(|d| d.join("ffmpeg.exe").is_file() && d.join("ffprobe.exe").is_file());
    let (ffmpeg, ffprobe) = match found {
        Some(d) => (
            d.join("ffmpeg.exe").to_string_lossy().into_owned(),
            d.join("ffprobe.exe").to_string_lossy().into_owned(),
        ),
        None if wanted.is_some() => return Err(format!("Kein ffmpeg.exe/ffprobe.exe in {} gefunden.", dirs[0].display())),
        None => ("ffmpeg".to_string(), "ffprobe".to_string()),
    };
    let mut t = inspect(ffmpeg, ffprobe)?;
    // Gruendliche Vorausschau: kurz ausprobieren, ob Encoder + Treiber sie annehmen (dauert ~0,2 s)
    t.la_level = t.can(&["e:av1_nvenc"]) && {
        let mut c = cmd(&t.ffmpeg);
        c.args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=s=256x256:r=30", "-frames:v", "30"]);
        c.args(["-c:v", "av1_nvenc", "-rc-lookahead", "32", "-lookahead_level", "3", "-f", "null", "-"]);
        run(None, c).is_ok()
    };
    if !t.can(&["f:subtitles", "e:libwebp_anim", "e:libmp3lame", "e:libopus"]) {
        t.extra = find_extra(&t.ffmpeg).map(Arc::new);
    }
    t.features = t.feature_list();
    Ok(t)
}

/// Ein zweites ffmpeg suchen (neben der .exe, C:\ffmpeg\bin, PATH) - nur fuer das, was dem ersten fehlt.
fn find_extra(first: &str) -> Option<Tools> {
    let mut dirs: Vec<PathBuf> = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)).into_iter().collect();
    dirs.push(PathBuf::from(r"C:\ffmpeg\bin"));
    dirs.extend(std::env::var_os("PATH").iter().flat_map(std::env::split_paths));
    let me = Path::new(first).canonicalize().ok();
    dirs.dedup();
    dirs.iter()
        .filter(|d| d.is_absolute())
        .map(|d| (d.join("ffmpeg.exe"), d.join("ffprobe.exe")))
        .filter(|(f, p)| f.is_file() && p.is_file() && f.canonicalize().ok() != me)
        .take(3)
        .filter_map(|(f, p)| inspect(f.to_string_lossy().into_owned(), p.to_string_lossy().into_owned()).ok())
        .find(|t| ["f:subtitles", "e:libwebp_anim", "e:libmp3lame", "e:libopus"].iter().any(|c| t.can(&[c])))
}

/// Startet ffmpeg/ffprobe kurz und liest Fassung, Filter und Encoder aus (alles gleichzeitig).
fn inspect(ffmpeg: String, ffprobe: String) -> Result<Tools, String> {
    let ask = |program: &str, what: &str| {
        let mut c = cmd(program);
        c.args(["-hide_banner", what]);
        run(None, c).map(|o| o.stdout)
    };
    let (ver, probe_ok, filters, enc_list, card) = std::thread::scope(|s| {
        let v = s.spawn(|| ask(&ffmpeg, "-version"));
        let p = s.spawn(|| ask(&ffprobe, "-version"));
        let f = s.spawn(|| ask(&ffmpeg, "-filters"));
        let c = s.spawn(|| card_check(&ffmpeg)); // gleich mit, sonst dauert der Programmstart spürbar länger
        let e = ask(&ffmpeg, "-encoders");
        (v.join().unwrap(), p.join().unwrap(), f.join().unwrap(), e, c.join().unwrap())
    });
    let ver = ver.map_err(|_| "ffmpeg nicht gefunden – bitte installieren oder den Ordner in den Einstellungen angeben.".to_string())?;
    probe_ok.map_err(|_| "ffprobe nicht gefunden (muss neben ffmpeg liegen).".to_string())?;
    let mut caps = HashSet::new();
    for (list, kind) in [(filters?, 'f'), (enc_list?, 'e')] {
        caps.extend(list.lines().filter_map(|l| l.split_whitespace().nth(1)).map(|n| format!("{kind}:{n}")));
    }
    let (card_missing, card_problem) = card_result(card.into_iter().filter(|(e, _)| caps.contains(&format!("e:{e}"))).collect());
    let encoders = ["av1_nvenc", "hevc_nvenc", "h264_nvenc", "aac", "libopus", "png", "mjpeg"]
        .iter()
        .filter(|e| caps.contains(&format!("e:{e}")) && !card_missing.iter().any(|m| m == *e))
        .map(|e| e.to_string())
        .collect();
    Ok(Tools {
        ffmpeg,
        ffprobe,
        version: ver.split_whitespace().nth(2).unwrap_or("?").to_string(),
        vmaf: caps.contains("f:libvmaf"),
        vmaf_cuda: caps.contains("f:libvmaf_cuda"),
        encoders,
        card_missing,
        card_problem,
        caps,
        ..Default::default()
    })
}

#[derive(Clone, Serialize, Default)]
pub struct AudioInfo {
    pub codec: String,
    pub channels: u32,
    pub lang: String,
    pub bitrate: f64,
    pub title: String,
}

#[derive(Clone, Serialize, Default)]
pub struct SubInfo {
    /// Nummer unter den Untertitelspuren, ab 0 (wie `0:s:N`)
    pub index: usize,
    pub codec: String,
    pub lang: String,
    pub title: String,
    /// true = Text (SRT, ASS ...), false = Bilder (Blu-ray, DVD)
    pub text: bool,
}

/// Untertitel aus Text? Die anderen bestehen aus fertigen Bildern.
pub fn is_text_sub(codec: &str) -> bool {
    !matches!(codec, "hdmv_pgs_subtitle" | "dvd_subtitle" | "dvb_subtitle" | "dvb_teletext" | "xsub" | "eia_608" | "")
}

/// Is this the name of a tag that holds the place of the recording?
pub fn names_place(tag: &str) -> bool {
    let k = tag.to_lowercase();
    ["location", "gps", "xyz", "latitude", "longitude"].iter().any(|x| k.contains(x))
}

/// Was die Oberflaeche und die Auftraege ueber eine Datei wissen muessen.
#[derive(Clone, Serialize, Default)]
pub struct MediaInfo {
    pub path: String,
    pub name: String,
    pub size: u64,
    /// Laenge in Sekunden (Container)
    pub duration: f64,
    /// Startzeit des Containers; alle Zeiten der Oberflaeche zaehlen ab hier
    pub start: f64,
    pub bitrate: f64,
    pub codec: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub pix_fmt: String,
    pub audio: Vec<AudioInfo>,
    pub subs: usize,
    pub subs_list: Vec<SubInfo>,
    /// "" = kein HDR | "hdr10" | "hlg" | "dv" (Dolby Vision)
    pub hdr: String,
    /// Farbkurve laut Datei ("smpte2084", "arib-std-b67", "bt709" ...)
    #[serde(skip)]
    pub trc: String,
    /// The file says where it was recorded. Phones and drones write that into the header.
    #[serde(skip)]
    pub place: bool,
    pub interlaced: bool,
    /// schwankende Bildrate
    pub vfr: bool,
    /// Drehung beim Abspielen im Uhrzeigersinn: 0 | 90 | 180 | 270. `width`/`height` sind die gespeicherten Masse davor.
    pub rotation: u32,
    /// GPU2Pass encoded this file, says the entry in its details (`credit.rs`)
    pub by_gpu2pass: bool,
}

impl MediaInfo {
    /// Breite und Hoehe so, wie das Bild angezeigt wird.
    pub fn upright(&self) -> (u32, u32) {
        if self.rotation % 180 == 90 { (self.height, self.width) } else { (self.width, self.height) }
    }

    /// Farbe feiner als 8 Bit?
    pub fn deep(&self) -> bool {
        deep_format(&self.pix_fmt)
    }
}

/// Farbformat mit mehr als 8 Bit je Farbwert?
pub fn deep_format(f: &str) -> bool {
    const TIEF: [&str; 38] = ["p9", "p10", "p12", "p14", "p16", "p010", "p012", "p016", "p210", "p212", "p216", "p410", "p412", "p416", "gray9", "gray10", "gray12", "gray14", "gray16",
        "grayf", "ya16", "yaf", "rgb48", "bgr48", "rgba64", "bgra64", "rgbf", "rgbaf", "gbrpf", "gbrapf", "x2rgb10", "x2bgr10", "xyz12", "y21", "xv3", "xv48", "ayuv64", "nv20"];
    TIEF.iter().any(|k| f.contains(k)) || f.contains("v30x") || f.contains("bayer") && f.contains("16")
}

fn num(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => s.parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}

fn ratio(v: &Value) -> f64 {
    let s = v.as_str().unwrap_or("");
    match s.split_once('/') {
        Some((a, b)) => {
            let (a, b) = (a.parse::<f64>().unwrap_or(0.0), b.parse::<f64>().unwrap_or(0.0));
            if b > 0.0 { a / b } else { 0.0 }
        }
        None => s.parse().unwrap_or(0.0),
    }
}

pub fn probe(tools: &Tools, ctx: Option<&Ctx>, src: &Path) -> Result<MediaInfo, String> {
    let info = probe_any(tools, ctx, src)?;
    if info.codec.is_empty() {
        return Err(format!("Keine Videospur gefunden: {}", src.display()));
    }
    Ok(info)
}

/// Wie `probe`, aber auch fuer reine Tondateien (`codec` ist dann leer).
pub fn probe_any(tools: &Tools, ctx: Option<&Ctx>, src: &Path) -> Result<MediaInfo, String> {
    probe_tags(tools, ctx, src).map(|(info, _)| info)
}

/// Wie `probe_any`, dazu die Angaben im Kopf der Datei (`format_tags`), z. B. wann sie aufgenommen wurde.
pub fn probe_tags(tools: &Tools, ctx: Option<&Ctx>, src: &Path) -> Result<(MediaInfo, Value), String> {
    let args = [
        "-v", "error", "-show_entries",
        "format=format_name,duration,size,start_time,bit_rate:stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,r_frame_rate,channels,bit_rate,field_order,color_transfer:format_tags:stream_tags=language,title,encoder:stream_disposition=attached_pic:stream_side_data",
        "-of", "json",
    ];
    let schnell = crate::kurz::ffprobe(ctx, &tools.ffprobe, &args, src, prio()).and_then(|t| serde_json::from_str(&t).ok());
    let d: Value = match schnell {
        Some(d) => d,
        None => {
            let mut c = cmd(&tools.ffprobe);
            c.args(args).arg(src);
            let out = run(ctx, c)?;
            crate::kurz::geht_nicht();
            serde_json::from_str(&out.stdout).map_err(|e| format!("ffprobe-Ausgabe unlesbar: {e}"))?
        }
    };
    let mut info = parse_probe(&d);
    // Bildgröße unbekannt: Diesem ffprobe fehlt der Dekoder (z. B. Flash-Bildschirmaufnahmen), das zweite kennt ihn vielleicht
    if info.width == 0 && !info.codec.is_empty() {
        if let Some(Ok(r)) = tools.extra.as_ref().map(|x| probe_tags(x, ctx, src)) {
            return Ok(r);
        }
    }
    // Eine zu hohe Rate ergaebe eine viel zu hohe Obergrenze fuer den Encoder und riesige Dateien
    let guessed = d["streams"].as_array().into_iter().flatten().filter(|s| s["codec_type"] == "video").any(|s| impossible_rate(ratio(&s["avg_frame_rate"]), ratio(&s["r_frame_rate"])) || rounded_rate(ratio(&s["avg_frame_rate"])));
    if guessed && !info.codec.is_empty() {
        info.fps = measured_rate(tools, ctx, src).unwrap_or(info.fps);
    }
    info.path = src.to_string_lossy().into_owned();
    info.name = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    // Manche Dateien nennen keine Laenge (Browser-Aufnahmen), und MKV mit spaetem Start zaehlt den Vorlauf mit.
    let late_mkv = text(&d["format"]["format_name"]).starts_with("matroska") && info.start > 0.5;
    if info.duration <= 0.0 || late_mkv {
        if let Some(end) = last_packet(tools, ctx, src, (info.duration - 5.0).max(info.start)) {
            let len = end - info.start;
            if len > 0.0 && (info.duration <= 0.0 || len < info.duration) {
                info.duration = (len * 1000.0).round() / 1000.0;
            }
        }
    }
    Ok((info, d["format"]["tags"].clone()))
}

/// Leseabschnitt "ab hier bis zum Schluss" fuer ffprobe. Das Ende steht mit Absicht dabei: bei offenem Ende ("12.000%")
/// liest das eigene ffprobe in rund 8 % der Aufrufe gar nichts und meldet trotzdem Erfolg.
fn open_end(from: f64) -> String {
    format!("{from:.3}%+9999999")
}

/// Ende des letzten Bild- oder Tonpakets ab der Stelle `from` (Untertitel zaehlen nicht, die koennen beliebig lang stehen).
pub fn last_packet(tools: &Tools, ctx: Option<&Ctx>, src: &Path, from: f64) -> Option<f64> {
    let mut c = cmd(&tools.ffprobe);
    c.args(["-v", "error", "-read_intervals", &open_end(from), "-show_entries", "packet=codec_type,pts_time,duration_time", "-of", "csv=p=0"]).arg(src);
    let out = run(ctx, c).ok()?.stdout;
    out.lines()
        .filter_map(|l| {
            let mut f = l.split(',');
            if !matches!(f.next()?, "video" | "audio") {
                return None;
            }
            let mut num = || f.next().and_then(|x| x.trim().parse::<f64>().ok());
            Some(num()? + num().unwrap_or(0.0))
        })
        .reduce(f64::max)
}

/// Bis zu welcher Sekunde (ab Dateianfang) Bild oder Ton wirklich lesbar sind.
pub fn readable_end(tools: &Tools, ctx: Option<&Ctx>, src: &Path, info: &MediaInfo) -> Option<f64> {
    let from = info.start + (info.duration - 5.0).max(0.0);
    let near = last_packet(tools, ctx, src, from);
    // Zu frueh oder gar nichts: Springen klappt in beschaedigten Dateien nicht verlaesslich -> einmal ganz lesen
    let end = match near {
        Some(t) if t >= info.start + info.duration - 1.5 => t,
        _ => last_packet(tools, ctx, src, info.start)?,
    };
    Some(end - info.start)
}

/// Im Mittel mehr Bilder, als das feinste Raster hergibt, kann nicht sein: Bei manchen AVI nennt ffprobe 600 statt 30.
fn impossible_rate(avg: f64, base: f64) -> bool {
    base > 0.0 && avg > base * 1.01
}

/// Aus ganzen Millisekunden geraten, z. B. 62,5 (16 ms) statt 60 oder 125 (8 ms) statt 120: So stehen HEVC und H.264 in MKV ohne Angabe da.
fn rounded_rate(avg: f64) -> bool {
    let ms = 1000.0 / avg;
    avg > 23.0 && ![25.0, 40.0, 50.0, 100.0, 200.0, 250.0].iter().any(|r| (avg - r).abs() < 1e-3) && (ms - ms.round()).abs() < 1e-4
}

/// Bildrate aus den Zeiten der Pakete in den ersten zehn Sekunden.
fn measured_rate(tools: &Tools, ctx: Option<&Ctx>, src: &Path) -> Option<f64> {
    let mut c = cmd(&tools.ffprobe);
    c.args(["-v", "error", "-select_streams", "V:0", "-read_intervals", "%+10", "-show_entries", "packet=pts_time", "-of", "csv=p=0"]).arg(src);
    let out = run(ctx, c).ok()?.stdout;
    let t: Vec<f64> = out.lines().filter_map(|l| l.trim().trim_end_matches(',').parse().ok()).collect();
    let (from, to) = t.iter().fold((f64::MAX, f64::MIN), |m, &x| (m.0.min(x), m.1.max(x)));
    (t.len() > 1 && to > from).then(|| (t.len() - 1) as f64 / (to - from))
}

fn parse_probe(d: &Value) -> MediaInfo {
    let streams = d["streams"].as_array().cloned().unwrap_or_default();
    let of = |kind: &'static str| streams.iter().filter(move |s| s["codec_type"] == kind);
    let null = Value::Null;
    // ein Titelbild (attached_pic) ist kein Video
    let v = of("video").find(|s| num(&s["disposition"]["attached_pic"]) == 0.0).unwrap_or(&null);
    let fmt = &d["format"];
    let (mut avg, base) = (ratio(&v["avg_frame_rate"]), ratio(&v["r_frame_rate"]));
    if impossible_rate(avg, base) {
        avg = base;
    }
    let interlaced = matches!(v["field_order"].as_str(), Some("tt" | "bb" | "tb" | "bt"));
    let side = v["side_data_list"].as_array().cloned().unwrap_or_default();
    let turn = side.iter().find(|x| !x["rotation"].is_null()).map_or(0.0, |x| num(&x["rotation"])); // gegen den Uhrzeigersinn
    let trc = text(&v["color_transfer"]);
    let dovi = side.iter().any(|x| text(&x["side_data_type"]).starts_with("DOVI"));
    MediaInfo {
        path: String::new(),
        name: String::new(),
        size: num(&fmt["size"]) as u64,
        duration: num(&fmt["duration"]).max(0.0),
        start: num(&fmt["start_time"]),
        bitrate: num(&fmt["bit_rate"]),
        place: fmt["tags"].as_object().into_iter().flatten().any(|(k, _)| names_place(k)),
        codec: text(&v["codec_name"]),
        width: num(&v["width"]) as u32,
        height: num(&v["height"]) as u32,
        fps: if avg > 0.0 { avg } else { base },
        pix_fmt: v["pix_fmt"].as_str().unwrap_or("yuv420p").to_string(),
        audio: of("audio")
            .map(|s| AudioInfo {
                codec: text(&s["codec_name"]),
                channels: num(&s["channels"]) as u32,
                lang: text(&s["tags"]["language"]),
                bitrate: num(&s["bit_rate"]),
                title: text(&s["tags"]["title"]),
            })
            .collect(),
        subs: of("subtitle").count(),
        subs_list: of("subtitle")
            .enumerate()
            .map(|(index, s)| SubInfo {
                index,
                codec: text(&s["codec_name"]),
                lang: text(&s["tags"]["language"]),
                title: text(&s["tags"]["title"]),
                text: is_text_sub(s["codec_name"].as_str().unwrap_or("")),
            })
            .collect(),
        hdr: if dovi { "dv" } else if trc == "smpte2084" { "hdr10" } else if trc == "arib-std-b67" { "hlg" } else { "" }.to_string(),
        trc,
        interlaced,
        // bei Halbbildern nennt ffprobe oft die doppelte Rate, das ist keine Schwankung
        vfr: avg > 0.0 && base > 0.0 && !interlaced && (base - avg).abs() / avg > 0.005,
        rotation: ((-turn / 90.0).round() as i64).rem_euclid(4) as u32 * 90,
        by_gpu2pass: crate::credit::is_ours(&fmt["tags"], &v["tags"]),
    }
}

pub struct Packet {
    pub pts: f64,
    pub size: u64,
    pub key: bool,
}

/// Was an den Zeiten einer Datei nicht stimmt.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Zeiten {
    /// Bilder ohne Zeitstempel (AVI, rohe Datenströme, manche DVD-Dateien). Sie fehlen in der Liste!
    pub ohne: usize,
    /// Die Zeit springt mittendrin zurück (aneinandergehängte Aufnahmen)
    pub sprung: bool,
}

/// Alle Videobilder der Datei (Zeitstempel, Groesse, Keyframe ja/nein), nach Zeit sortiert.
pub fn read_packets(tools: &Tools, ctx: Option<&Ctx>, src: &Path) -> Result<Vec<Packet>, String> {
    read_packets_all(tools, ctx, src).map(|(v, _)| v)
}

/// Wie `read_packets`, sagt aber dazu, ob die Liste vollständig ist.
pub fn read_packets_all(tools: &Tools, ctx: Option<&Ctx>, src: &Path) -> Result<(Vec<Packet>, Zeiten), String> {
    match crate::verzeichnis::lese(src) {
        Some(mut v) => {
            v.sort_by(|a, b| a.pts.total_cmp(&b.pts));
            Ok((v, Zeiten::default()))
        }
        None => ffprobe_packets(tools, ctx, src),
    }
}

/// Der sichere Weg fuer alle Formate, liest aber die ganze Datei.
#[cfg(test)]
pub fn read_packets_ffprobe(tools: &Tools, ctx: Option<&Ctx>, src: &Path) -> Result<Vec<Packet>, String> {
    ffprobe_packets(tools, ctx, src).map(|(v, _)| v)
}

fn ffprobe_packets(tools: &Tools, ctx: Option<&Ctx>, src: &Path) -> Result<(Vec<Packet>, Zeiten), String> {
    let mut c = cmd(&tools.ffprobe);
    c.args(["-v", "error", "-select_streams", "V:0", "-show_entries", "packet=pts_time,size,flags", "-of", "csv=p=0"])
        .arg(src);
    Ok(packet_list(&run(ctx, c)?.stdout))
}

/// Zeilen „Zeit,Größe,Kennungen“ von ffprobe in Dateireihenfolge.
fn packet_list(text: &str) -> (Vec<Packet>, Zeiten) {
    let (mut z, mut v, mut last) = (Zeiten::default(), Vec::new(), f64::MIN);
    for line in text.lines() {
        let mut f = line.split(',').map(str::trim);
        let (pts, size, flags) = (f.next().unwrap_or(""), f.next().and_then(|x| x.parse::<u64>().ok()), f.next().unwrap_or(""));
        let Some(size) = size else { continue };
        if flags.contains('D') {
            continue; // Vorlauf einer verlustfrei geschnittenen MP4: wird dekodiert, aber nie gezeigt
        }
        let Ok(pts) = pts.parse::<f64>() else {
            z.ohne += 1;
            continue;
        };
        z.sprung |= pts < last - 1.5; // B-Bilder liegen nur wenige Bilder auseinander
        last = pts;
        v.push(Packet { pts, size, key: flags.contains('K') });
    }
    v.sort_by(|a, b| a.pts.total_cmp(&b.pts));
    (v, z)
}

pub fn count_frames(tools: &Tools, ctx: Option<&Ctx>, path: &Path) -> Result<usize, String> {
    let mut c = cmd(&tools.ffprobe);
    c.args(["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0"])
        .arg(path);
    let out = run(ctx, c)?;
    out.stdout
        .trim()
        .split(',')
        .next()
        .and_then(|s| s.trim().parse().ok())
        .ok_or_else(|| format!("Bildanzahl von {} nicht lesbar", path.display()))
}

/// Zwischendatei umbenennen. Virenscanner, Cloud-Abgleich oder Vorschau öffnen neue Videos oft sofort und sperren sie
/// so lange (os error 32 oder 5): dann warten statt aufgeben.
pub fn rename_waiting(ctx: Option<&Ctx>, from: &Path, to: &Path) -> Result<(), String> {
    let t = Instant::now();
    loop {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(_) if ctx.is_some_and(|c| c.cancelled()) => return Err(CANCELLED.into()),
            Err(e) if matches!(e.raw_os_error(), Some(5 | 32 | 33)) && t.elapsed() < Duration::from_secs(60) => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// Bildanzahl laut Verzeichnis einer MP4, ohne die Datei durchzulesen.
pub fn listed_frames(tools: &Tools, ctx: Option<&Ctx>, path: &Path) -> Result<usize, String> {
    let mut c = cmd(&tools.ffprobe);
    c.args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames", "-of", "csv=p=0"]).arg(path);
    let out = run(ctx, c)?.stdout;
    out.trim().split(',').next().and_then(|s| s.trim().parse().ok()).ok_or_else(|| format!("Bildanzahl von {} nicht lesbar", path.display()))
}

/// Zeit des letzten Videobildes (Sekunden ab Dateianfang). Die Datei selbst ist oft ein paar Bilder laenger,
/// weil der Ton weiterlaeuft. Liest nur die Pakete der letzten Sekunden, ohne zu dekodieren.
pub fn video_end(tools: &Tools, ctx: Option<&Ctx>, src: &Path) -> Result<f64, String> {
    let info = probe(tools, ctx, src)?;
    let last = |from: f64| -> Result<Option<f64>, String> {
        let mut c = cmd(&tools.ffprobe);
        c.args(["-v", "error", "-select_streams", "v:0", "-read_intervals", &open_end(from)])
            .args(["-show_entries", "packet=pts_time", "-of", "csv=p=0"])
            .arg(src);
        let out = run(ctx, c)?;
        Ok(out.stdout.lines().filter_map(|l| l.trim().trim_end_matches(',').parse::<f64>().ok()).reduce(f64::max))
    };
    let from = info.start + (info.duration - 5.0).max(0.0);
    // Hoert das Bild viel frueher auf als der Ton, oder ist die Datei beschaedigt -> ganze Datei ansehen
    let pts = match last(from)? {
        Some(t) if t >= info.start + info.duration - 1.5 => Some(t),
        p if from > info.start => last(info.start)?.or(p),
        p => p,
    };
    pts.map(|pts| (pts - info.start).max(0.0)).ok_or_else(|| format!("Letztes Bild von {} nicht gefunden", src.display()))
}

/// Videodatei nach der Endung? Unfertige Ausgaben von GPU2Pass zaehlen nicht.
pub fn is_video(p: &Path) -> bool {
    p.extension().is_some_and(|e| VIDEO_EXT.contains(&e.to_string_lossy().to_lowercase().as_str()))
        && !p.file_stem().is_some_and(|s| s.to_string_lossy().to_lowercase().ends_with(".unfertig"))
}

/// Einzeln gewählte Datei mit fremder oder fehlender Endung: am Anfang der Datei erkennen, ob es ein Video sein kann.
fn smells_like_video(p: &Path) -> bool {
    use std::io::Read;
    if p.file_stem().is_some_and(|s| s.to_string_lossy().to_lowercase().ends_with(".unfertig")) {
        return false;
    }
    let mut b = Vec::new();
    if std::fs::File::open(p).and_then(|f| f.take(400).read_to_end(&mut b)).is_err() || b.len() < 16 {
        return false;
    }
    let at = |i: usize, k: &[u8]| b.get(i..i + k.len()) == Some(k);
    at(0, b"RIFF") && at(8, b"AVI ")
        || [&b"ftyp"[..], b"moov", b"mdat", b"wide", b"free"].iter().any(|k| at(4, k))
        || [&[0x1A, 0x45, 0xDF, 0xA3][..], b"FLV", &[0x30, 0x26, 0xB2, 0x75], b"OggS", b".RMF", b"GIF8", b"nut/multimedia", b"YUV4MPEG2", b"DKIF", &[0x06, 0x0E, 0x2B, 0x34], b"BIK", b"KB2"].iter().any(|k| at(0, k))
        || [&[0u8, 0, 1, 0xBA][..], &[0, 0, 1, 0xB3], &[0, 0, 0, 1, 0x67], &[0, 0, 0, 1, 0x40], &[0, 0, 0, 1, 0x09]].iter().any(|k| at(0, k))
        || (at(0, &[0x47]) && at(188, &[0x47]))
        || (at(4, &[0x47]) && at(196, &[0x47]))
}

/// Ordner, in denen nichts gesucht wird: Arbeitsordner von GPU2Pass, Papierkorb, Systemordner.
pub fn skip_dir(p: &Path) -> bool {
    let name = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    [".work", ".teile", ".turbo"].iter().any(|e| name.ends_with(e)) || name.starts_with('$') || name == "system volume information"
}

/// Dateien und Ordner zu einer Liste von Videodateien aufloesen. `recursive` nimmt auch Unterordner mit.
pub fn expand_paths(paths: &[String], recursive: bool) -> Vec<Found> {
    use crate::gang::{baumfolge, zugleich, Gang, Links};
    let gang = Gang { tief: if recursive { 12 } else { 0 }, faeden: 16, links: Links::Alle, halt: &|| false, ordner: &|d| !skip_dir(d), datei: &is_video };
    let mut out = Vec::new();
    // Eine gemerkte Liste nennt jede Datei einzeln: gleichzeitig nachsehen, was es davon noch gibt
    let da = zugleich(paths, 16, |p| Path::new(p).metadata().ok().map(|m| m.is_dir()));
    for (p, da) in paths.iter().map(PathBuf::from).zip(da) {
        if da == Some(true) {
            let mut files: Vec<PathBuf> = gang.los(&p).dateien.into_iter().map(|x| x.0).collect();
            files.sort_by(|a, b| baumfolge(a, b));
            let root = p.to_string_lossy().into_owned();
            out.extend(files.into_iter().map(|path| Found { path: path.to_string_lossy().into_owned(), root: root.clone() }));
        } else if da == Some(false) && (is_video(&p) || smells_like_video(&p)) {
            out.push(Found { path: p.to_string_lossy().into_owned(), root: String::new() });
        }
    }
    // Ordner und eine Datei daraus zusammen hereingezogen: jede Datei nur einmal
    let mut seen = HashSet::new();
    out.retain(|f: &Found| seen.insert(f.path.to_lowercase()));
    out
}

/// Eine gefundene Videodatei; `root` = der Ordner, ueber den sie hereinkam (leer bei einzeln gewaehlten Dateien).
#[derive(Clone, Serialize)]
pub struct Found {
    pub path: String,
    pub root: String,
}

// --------------------------------------------------------------------------- Papierkorb

#[repr(C)]
struct ShFileOp {
    hwnd: *mut std::ffi::c_void,
    func: u32,
    from: *const u16,
    to: *const u16,
    flags: u16,
    aborted: i32,
    mappings: *mut std::ffi::c_void,
    title: *const u16,
}

#[link(name = "shell32")]
extern "system" {
    fn SHFileOperationW(op: *mut ShFileOp) -> i32;
}

/// Datei in den Papierkorb legen (wiederherstellbar), ohne Rueckfrage und ohne Fenster.
pub fn to_trash(p: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    const FO_DELETE: u32 = 3;
    const FLAGS: u16 = 0x0040 | 0x0010 | 0x0004 | 0x0400; // ALLOWUNDO | NOCONFIRMATION | SILENT | NOERRORUI
    let abs = std::path::absolute(p).map_err(|e| format!("{}: {e}", p.display()))?;
    let mut wide: Vec<u16> = abs.as_os_str().encode_wide().collect();
    wide.extend([0, 0]); // die Liste endet mit zwei Nullen
    let mut op = ShFileOp {
        hwnd: std::ptr::null_mut(),
        func: FO_DELETE,
        from: wide.as_ptr(),
        to: std::ptr::null(),
        flags: FLAGS,
        aborted: 0,
        mappings: std::ptr::null_mut(),
        title: std::ptr::null(),
    };
    // SAFETY: Aufbau wie SHFILEOPSTRUCTW (64 Bit); `wide` lebt bis nach dem Aufruf und endet mit zwei Nullen.
    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 || op.aborted != 0 {
        return Err(format!("{} ließ sich nicht in den Papierkorb legen (Code {code}).", abs.display()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn absagen_der_karte_richtig_deuten() {
        let old = "[av1_nvenc @ 0] Codec not supported\n[av1_nvenc @ 0] No capable devices found";
        assert_eq!(card_verdict(old), Some("codec"));
        assert_eq!(card_verdict("[h264_nvenc @ 0] Cannot load nvcuda.dll"), Some("none"));
        assert_eq!(card_verdict("[h264_nvenc @ 0] Driver does not support the required nvenc API version. Required: 13.1 Found: 12.2"), Some("driver"));
        assert_eq!(card_verdict("[h264_nvenc @ 0] OpenEncodeSessionEx failed: out of memory (10)"), None, "belegt ist nicht dasselbe wie unmöglich");
        let alt = card_result(vec![("av1_nvenc", Some("codec")), ("hevc_nvenc", None), ("h264_nvenc", None)]);
        assert_eq!(alt, (vec!["av1_nvenc".to_string()], ""), "RTX 30: nur AV1 fehlt");
        assert_eq!(card_result(vec![("hevc_nvenc", Some("driver")), ("h264_nvenc", Some("driver"))]).1, "driver");
        assert_eq!(card_result(vec![("h264_nvenc", Some("none"))]).1, "none");
        assert_eq!(card_result(Vec::new()), (Vec::new(), ""), "ffmpeg ohne NVENC: dafür gibt es eine eigene Meldung");
    }

    #[test]
    fn titelbild_ist_kein_video_und_drehung_im_uhrzeigersinn() {
        let i = parse_probe(&json!({"format": {"duration": "6.0"}, "streams": [
            {"codec_type": "video", "codec_name": "mjpeg", "width": 300, "height": 300, "disposition": {"attached_pic": 1}},
            {"codec_type": "video", "codec_name": "hevc", "width": 1920, "height": 1080, "avg_frame_rate": "24000/1001", "r_frame_rate": "24000/1001",
             "color_transfer": "arib-std-b67", "side_data_list": [{"side_data_type": "Display Matrix", "rotation": -90}]},
            {"codec_type": "subtitle", "codec_name": "hdmv_pgs_subtitle"}, {"codec_type": "subtitle", "codec_name": "mov_text", "tags": {"language": "deu"}}]}));
        assert_eq!((i.codec.as_str(), i.rotation, i.upright(), i.hdr.as_str(), i.vfr), ("hevc", 90, (1080, 1920), "hlg", false));
        assert_eq!(i.subs_list.iter().map(|s| (s.index, s.text)).collect::<Vec<_>>(), [(0, false), (1, true)]);
    }

    /// Die Paketzeiten verraten die echte Rate, die Angaben der Datei nicht.
    #[test]
    fn unmoegliche_bildrate_wird_gemessen() {
        assert!(rounded_rate(62.5) && rounded_rate(125.0) && !rounded_rate(60.0) && !rounded_rate(50.0) && !rounded_rate(60000.0 / 1001.0) && !rounded_rate(0.0));
        assert!(impossible_rate(600.0, 60.0) && !impossible_rate(29.97, 30.0) && !impossible_rate(25.0, 0.0));
        let Some((mut tools, d, src)) = crate::jobs::tests::clip("bildrate") else { return };
        let avi = d.join("a.avi");
        let mut c = cmd(&tools.ffmpeg);
        c.args(["-v", "error", "-i"]).arg(&src).args(["-c", "copy"]).arg(&avi);
        run(None, c).unwrap();
        let fps = |t: &Tools| probe(t, None, &avi).unwrap().fps;
        assert!((fps(&tools) - 25.0).abs() < 0.1, "{}", fps(&tools));
        assert!((measured_rate(&tools, None, &avi).unwrap() - 25.0).abs() < 0.1);
        tools.ffprobe = "gibt-es-nicht".into();
        assert!(measured_rate(&tools, None, &avi).is_none());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn schwankende_rate_aber_nicht_bei_halbbildern() {
        let i = |field: &str, avg: &str, base: &str| {
            parse_probe(&json!({"streams": [{"codec_type": "video", "codec_name": "h264", "field_order": field, "avg_frame_rate": avg, "r_frame_rate": base}]}))
        };
        assert!(i("progressive", "23/1", "30/1").vfr);
        assert!(!i("progressive", "30000/1001", "30000/1001").vfr);
        assert!(!i("tt", "25/1", "50/1").vfr && i("tt", "25/1", "50/1").interlaced);
    }

    #[test]
    fn umbenennen_wartet_auf_andere_programme() {
        use std::os::windows::fs::OpenOptionsExt;
        let d = std::env::temp_dir().join(format!("g2p-umbenennen-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let (a, b) = (d.join("a.mkv"), d.join("b.mkv"));
        std::fs::write(&a, "x").unwrap();
        let halter = std::fs::File::options().read(true).share_mode(3).open(&a).unwrap(); // lesen und schreiben erlaubt, umbenennen nicht
        assert_eq!(std::fs::rename(&a, &b).unwrap_err().raw_os_error(), Some(32));
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(400)); drop(halter); });
        super::rename_waiting(None, &a, &b).unwrap();
        assert!(b.is_file() && !a.exists());
        assert!(super::rename_waiting(None, &a, &b).is_err(), "fehlt die Datei, wird nicht gewartet");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn dateisuche_ohne_unfertiges_und_ohne_doppelte() {
        let d = std::env::temp_dir().join(format!("g2p-suche-{}", std::process::id()));
        std::fs::create_dir_all(d.join("Übung.work")).unwrap();
        std::fs::create_dir_all(d.join("100% it's")).unwrap();
        for f in ["a.mp4", "a.unfertig.mp4", "b.txt", r"Übung.work\c.mkv", r"100% it's\D.MTS"] {
            std::fs::write(d.join(f), "").unwrap();
        }
        let root = d.to_string_lossy().into_owned();
        let found = expand_paths(&[root.clone(), format!(r"{root}\A.MP4")], true);
        let names: Vec<String> = found.iter().map(|f| f.path[root.len() + 1..].to_string()).collect();
        assert_eq!(names, ["a.mp4", r"100% it's\D.MTS"]);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn anhalten_fortsetzen_und_abbrechen() {
        let ctx = Arc::new(Ctx::default());
        let start = Instant::now();
        let c = ctx.clone();
        let run = std::thread::spawn(move || {
            let mut p = cmd("ping");
            p.args(["-n", "3", "127.0.0.1"]); // etwa 2 s
            super::run(Some(&c), p).map(|_| ())
        });
        std::thread::sleep(Duration::from_millis(400));
        ctx.pause();
        ctx.pause(); // zweimal anhalten darf nicht zweimal Fortsetzen brauchen
        std::thread::sleep(Duration::from_millis(2500));
        assert!(!run.is_finished());
        ctx.resume();
        assert!(run.join().unwrap().is_ok());
        assert!(start.elapsed() >= Duration::from_millis(4000));
        assert!(ctx.paused_time() >= Duration::from_millis(2400));

        // Abbruch im angehaltenen Zustand, auch fuer Prozesse, die erst danach starten wollen
        let ctx = Arc::new(Ctx::default());
        ctx.pause();
        let c = ctx.clone();
        let run = std::thread::spawn(move || super::run(Some(&c), cmd("ping")).map(|_| ()));
        std::thread::sleep(Duration::from_millis(200));
        ctx.cancel();
        assert_eq!(run.join().unwrap(), Err(CANCELLED.to_string()));
    }
}
