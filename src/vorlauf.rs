// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Vorlauf: Während eine Datei der Liste fertig wird, fangen die nächsten schon an.
//! Am Ende jeder Datei (letzte Stücke, Zusammenfügen, Prüfen) und am Anfang der nächsten (Lesen, Bilder zählen) stünde die Karte sonst still.
//! Bei kurzen Clips ist das der größte Teil der Zeit. Die nächsten Dateien bekommen nur Plätze, die gerade niemand braucht (smart/werk.rs).
//! Für das Fenster ändert sich nichts: Es startet weiter einen Auftrag nach dem anderen. Wurde einer schon begonnen, übernimmt `fuehre_aus`
//! den laufenden. Bis dahin entsteht nichts, was der Nutzer sieht, und kein Original wird angefasst (`Ctx::tor`).
use crate::ff::{Ctx, Tools, CANCELLED};
use crate::jobs::{self, Job, JobResult, Sink};
use crate::smart::werk;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime};

/// So viele Dateien arbeiten höchstens vor.
const HOECHSTENS: usize = 5;
/// Ab so vielen Bytes in den Dateien davor reicht es: Bei großen Videos ist die Karte ohnehin beschäftigt.
const GENUG: u64 = 300 << 20;

type Stempel = Option<(u64, Option<SystemTime>)>;

enum Meldung {
    Stand(String, f64, String),
    Zeile(String),
}

/// Was der Auftrag meldet, bis ihn jemand übernimmt und auch danach.
#[derive(Default)]
struct Strom {
    offen: Mutex<(Vec<Meldung>, Option<Result<JobResult, String>>)>,
    cv: Condvar,
}

impl Sink for Strom {
    fn progress(&self, phase: &str, fraction: f64, detail: &str) {
        let mut o = self.offen.lock().unwrap();
        let neu = Meldung::Stand(phase.into(), fraction, detail.into());
        match o.0.last_mut() {
            Some(m @ Meldung::Stand(..)) => *m = neu, // nur der letzte Stand zählt
            _ => o.0.push(neu),
        }
        self.cv.notify_all();
    }
    fn log(&self, line: &str) {
        self.offen.lock().unwrap().0.push(Meldung::Zeile(line.into()));
        self.cv.notify_all();
    }
}

struct Vorab {
    schluessel: String,
    quelle: PathBuf,
    stempel: Stempel,
    ziel: PathBuf,
    ziel_da: bool,
    ctx: Arc<Ctx>,
    beginn: Instant,
    strom: Arc<Strom>,
}

impl Vorab {
    fn starte(tools: &Tools, job: &Job) -> Vorab {
        let v = Vorab {
            schluessel: schluessel(job),
            quelle: job.input.clone().into(),
            stempel: stempel(Path::new(&job.input)),
            ziel: job.output.clone().into(),
            ziel_da: Path::new(&job.output).exists(),
            ctx: Arc::new(Ctx::vorlauf(werk::rang())),
            beginn: Instant::now(),
            strom: Arc::default(),
        };
        let (t, j, c, s) = (tools.clone(), job.clone(), v.ctx.clone(), v.strom.clone());
        AKTIV.fetch_add(1, SeqCst);
        std::thread::spawn(move || {
            let run = std::panic::AssertUnwindSafe(|| jobs::run_job(&t, &c, &j, &*s));
            let r = std::panic::catch_unwind(run).unwrap_or_else(|_| Err("Unerwarteter Programmfehler bei dieser Datei.".into()));
            s.offen.lock().unwrap().1 = Some(r);
            s.cv.notify_all();
            AKTIV.fetch_sub(1, SeqCst);
        });
        v
    }

    /// Hat sich seit dem Anfang etwas geändert, das für das Ergebnis zählt?
    fn gilt(&self) -> bool {
        self.stempel.is_some() && self.stempel == stempel(&self.quelle) && self.ziel_da == self.ziel.exists()
    }

    /// Bricht ab und wartet, bis die Zwischendateien weg sind.
    fn weg(self) {
        self.ctx.cancel();
        let mut o = self.strom.offen.lock().unwrap();
        while o.1.is_none() {
            o = self.strom.cv.wait(o).unwrap();
        }
    }
}

static REIHE: Mutex<Vec<Vorab>> = Mutex::new(Vec::new());
/// So viele laufen oder räumen gerade auf.
static AKTIV: AtomicUsize = AtomicUsize::new(0);

fn stempel(p: &Path) -> Stempel {
    p.metadata().ok().map(|m| (m.len(), m.modified().ok()))
}

fn schluessel(job: &Job) -> String {
    serde_json::to_string(job).unwrap_or_default()
}

/// Nur der Turbo arbeitet vor. Alles andere belegt die Karte auf seine eigene Weise.
fn geeignet(j: &Job) -> bool {
    j.mode == "smart" && j.smart.turbo && j.smart.target == "vmaf" && !(j.join && j.segments.len() > 1)
}

/// Diese Dateien liest oder schreibt der Auftrag.
fn pfade(j: &Job) -> Vec<String> {
    let ziel = Path::new(&j.output);
    let mut v = vec![PathBuf::from(&j.input), ziel.into()];
    if j.replace {
        v.push(Path::new(&j.input).with_extension(ziel.extension().unwrap_or_default()));
        v.push(j.fallback_output.clone().into());
    }
    v.iter().filter(|p| !p.as_os_str().is_empty()).map(|p| std::path::absolute(p).unwrap_or_else(|_| p.clone()).to_string_lossy().to_lowercase()).collect()
}

/// Welche der nächsten Aufträge dürfen schon anfangen? Wer dieselben Dateien braucht wie einer davor, wartet, bis er dran ist.
fn auswahl(laufend: Option<&Job>, naechste: &[Job], bytes: impl Fn(&Job) -> u64) -> Vec<usize> {
    let mut belegt = laufend.map(pfade).unwrap_or_default();
    let (mut davor, mut v) = (0, Vec::new());
    for (i, j) in naechste.iter().enumerate() {
        let p = pfade(j);
        let frei = !p.iter().any(|x| belegt.contains(x));
        belegt.extend(p);
        if v.len() >= HOECHSTENS || davor >= GENUG {
            break;
        }
        if frei && geeignet(j) {
            davor += bytes(j);
            v.push(i);
        }
    }
    v
}

/// `laufend` ist gerade gestartet worden, danach kommen voraussichtlich diese. Was nicht mehr dazugehört, wird abgebrochen.
/// Ohne `laufend` hat der Nutzer noch gar nicht auf Start gedrückt.
pub fn plane(tools: &Tools, laufend: Option<&Job>, naechste: &[Job]) {
    if naechste.is_empty() && laufend.is_none() {
        return halt();
    }
    werk::bleibt(naechste.iter().any(geeignet));
    let an = std::env::var_os("G2P_VORLAUF").is_none_or(|v| v != "0") && laufend.is_none_or(geeignet);
    let wahl = if an { auswahl(laufend, naechste, |j| Path::new(&j.input).metadata().map_or(0, |m| m.len())) } else { Vec::new() };
    let gewollt: Vec<(String, &Job)> = wahl.into_iter().map(|i| (schluessel(&naechste[i]), &naechste[i])).collect();
    let auslaufen = werk::abgelaufen();
    let jetzt = laufend.map(schluessel).unwrap_or_default(); // hat ihn `fuehre_aus` noch nicht abgeholt, bleibt er
    let mut r = REIHE.lock().unwrap();
    for v in std::mem::take(&mut *r) {
        if v.schluessel == jetzt || gewollt.iter().any(|(s, _)| *s == v.schluessel) {
            r.push(v);
        } else {
            v.ctx.cancel(); // räumt im eigenen Faden auf
        }
    }
    for (s, j) in gewollt {
        if !auslaufen && !r.iter().any(|v| v.schluessel == s) {
            r.push(Vorab::starte(tools, j));
        }
    }
}

/// Die Liste ist zu Ende, angehalten oder abgebrochen.
pub fn halt() {
    werk::bleibt(false);
    for v in std::mem::take(&mut *REIHE.lock().unwrap()) {
        v.ctx.cancel();
    }
}

/// Das Programm endet: abbrechen und höchstens so lange warten, bis alle Zwischendateien weg sind.
pub fn schluss(hoechstens: Duration) {
    let t = Instant::now();
    halt();
    while AKTIV.load(SeqCst) > 0 && t.elapsed() < hoechstens {
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Führt einen Auftrag aus. Hat er schon vorgearbeitet, geht es dort weiter.
pub fn fuehre_aus(tools: &Tools, ctx: &Ctx, job: &Job, sink: &dyn Sink) -> Result<JobResult, String> {
    let s = schluessel(job);
    let v = {
        let mut r = REIHE.lock().unwrap();
        let i = r.iter().position(|v| v.schluessel == s);
        i.map(|i| r.remove(i))
    };
    let Some(v) = v else {
        if !geeignet(job) {
            halt(); // braucht die Karte für sich
        }
        return jobs::run_job(tools, ctx, job, sink);
    };
    if !v.gilt() {
        v.weg();
        return jobs::run_job(tools, ctx, job, sink);
    }
    match uebernimm(&v, ctx, sink) {
        // Was im Vorlauf schiefging, bekommt noch einen gewöhnlichen Versuch
        Err(e) if !ctx.cancelled() => {
            sink.log(&format!("Hinweis: Die Datei wird noch einmal von vorn begonnen. ({})", crate::ff::last_line(&e)));
            jobs::run_job(tools, ctx, job, sink)
        }
        r => r,
    }
}

fn uebernimm(v: &Vorab, ctx: &Ctx, sink: &dyn Sink) -> Result<JobResult, String> {
    let _helfer = werk::binde(ctx); // „Abbrechen“ und „Pause“ gelten ab jetzt für sie
    // War er schon fertig und hat nur auf den Start gewartet, zählt diese Zeit nicht. Die Arbeit davor zählt: Sonst stünde da „0 s gebraucht“
    let gewartet = v.ctx.am_tor().map_or(Duration::ZERO, |t| t.elapsed());
    v.ctx.oeffnen();
    loop {
        let (meldungen, fertig) = {
            let mut o = v.strom.offen.lock().unwrap();
            if o.0.is_empty() && o.1.is_none() {
                o = v.strom.cv.wait_timeout(o, Duration::from_millis(100)).unwrap().0;
            }
            (std::mem::take(&mut o.0), o.1.take())
        };
        for m in meldungen {
            match m {
                Meldung::Stand(p, f, d) => sink.progress(&p, f, &d),
                Meldung::Zeile(z) => sink.log(&z),
            }
        }
        if let Some(r) = fertig {
            if ctx.cancelled() && r.is_err() {
                return Err(CANCELLED.into());
            }
            return r.map(|x| JobResult { seconds: v.beginn.elapsed().saturating_sub(gewartet).saturating_sub(ctx.paused_time()).as_secs_f64(), ..x });
        }
        if ctx.cancelled() {
            v.ctx.cancel();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn auftrag(input: &str, output: &str) -> Job {
        let mut j: Job = serde_json::from_str(include_str!("vorlauf.test.json")).unwrap();
        (j.input, j.output) = (input.into(), output.into());
        j
    }

    #[test]
    fn wer_vorarbeiten_darf() {
        let a = auftrag(r"C:\v\a.mp4", r"C:\v\a_klein.mkv");
        let b = auftrag(r"C:\v\b.mp4", r"C:\v\b_klein.mkv");
        let c = auftrag(r"C:\v\c.mp4", r"C:\v\c_klein.mkv");
        let klein = |_: &Job| 50 << 20;
        assert_eq!(auswahl(Some(&a), &[b.clone(), c.clone()], klein), [0, 1]);
        assert_eq!(auswahl(Some(&a), &[b.clone(), c.clone()], |_| 900 << 20), [0], "große Videos: nur das nächste");
        // dieselbe Quelle, dasselbe Ziel oder ein Original, das vorher ersetzt wird
        assert_eq!(auswahl(Some(&a), &[auftrag(r"C:\v\A.mp4", r"C:\v\a2.mkv"), c.clone()], klein), [1]);
        assert_eq!(auswahl(Some(&a), &[auftrag(r"C:\v\b.mp4", r"C:\v\a_klein.mkv")], klein), [] as [usize; 0]);
        let mut e = a.clone();
        e.replace = true;
        assert_eq!(auswahl(Some(&e), &[auftrag(r"C:\v\a.mkv", r"C:\v\x.mkv")], klein), [] as [usize; 0]);
        let mut d = b.clone();
        d.smart.turbo = false;
        assert_eq!(auswahl(Some(&a), &[d, c], klein), [1], "ohne Turbo wird nicht vorgearbeitet");
    }

    #[test]
    fn nur_der_letzte_stand_wird_gemerkt() {
        let s = Strom::default();
        for i in 0..100 {
            s.progress("Turbo", i as f64 / 100.0, "");
        }
        s.log("Zeile");
        s.progress("Turbo", 1.0, "");
        assert_eq!(s.offen.lock().unwrap().0.len(), 3);
    }
}
