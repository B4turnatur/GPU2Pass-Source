// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Das Werk: die GPU-Helfer (g2pnv.exe) des Turbos. Sie gehören keinem einzelnen Auftrag, sondern bleiben über eine ganze Liste offen.
//! Encoder-Plätze zu öffnen dauert je Datei bis zu einer Sekunde, in der die Karte sonst wartet. Laufen zwei Aufträge zugleich (vorlauf.rs),
//! teilen sie sich die Plätze: Der frühere hat Vorfahrt, der nächste bekommt, was übrig bleibt.
use crate::{ff, win};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::SeqCst};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub(super) const PROCS: usize = 3; // ein Prozess allein schafft beim Encoder nur ~900 Bilder/s, drei zusammen ~1200
/// So lange bleibt ein untätiges Werk offen, wenn noch Dateien kommen sollen. Es belegt Grafikspeicher.
const WARTEN: Duration = Duration::from_secs(8);
/// So lange arbeitet ein Werk höchstens am Stück, danach fängt die Liste mit neuen Helfern an: Nur vor deren Start lässt sich messen, wie viel
/// Grafikspeicher frei ist. Hat inzwischen ein Spiel angefangen, laufen dann weniger Stücke zugleich. Dazu ist alles weg, was liegen blieb.
const FRISCH: Duration = Duration::from_secs(300);
/// Antwortet ein Helfer nach „stop“ so lange nicht, hängt er.
const HAENGT: Duration = Duration::from_secs(10);

pub(super) const TOT: &str = "g2pnv beendet sich unerwartet";
pub(super) const ZU_ALT: &str = "g2pnv.exe gehört zu einer älteren Version, bitte zusammen mit GPU2Pass.exe ersetzen";

static AKTUELL: Mutex<Option<Arc<Werk>>> = Mutex::new(None);
/// Kommen in der Liste noch Dateien? Dann bleibt das Werk zwischen zwei Aufträgen offen.
static BLEIBT: AtomicBool = AtomicBool::new(false);
static NUMMER: AtomicUsize = AtomicUsize::new(1);

struct Helfer {
    child: Mutex<Child>,
    input: Mutex<Option<ChildStdin>>,
    /// wartende Aufträge; None = Prozess ist weg
    waiting: Mutex<Option<HashMap<usize, Sender<Value>>>>,
    pid: u32,
    out: Mutex<Option<BufReader<ChildStdout>>>,
    bereit: OnceLock<Result<(), String>>,
}

impl Helfer {
    fn neu(exe: &Path) -> Result<Arc<Helfer>, String> {
        let mut c = ff::cmd(&exe.to_string_lossy());
        c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let mut child = c.spawn().map_err(|e| format!("{}: {e}", exe.display()))?;
        let pid = child.id();
        win::die_with_us(pid);
        let (input, out) = (child.stdin.take(), child.stdout.take().map(BufReader::new));
        Ok(Arc::new(Helfer { child: Mutex::new(child), input: Mutex::new(input), waiting: Mutex::new(Some(HashMap::new())), pid, out: Mutex::new(out), bereit: OnceLock::new() }))
    }

    /// Wartet, bis der Prozess bereit ist. Danach verteilt ein eigener Faden seine Antworten an die wartenden Aufträge.
    fn bereit(self: &Arc<Self>) -> Result<(), String> {
        self.bereit
            .get_or_init(|| {
                let mut out = self.out.lock().unwrap().take().ok_or(TOT)?;
                let mut line = String::new();
                let _ = out.read_line(&mut line);
                let ready: Value = serde_json::from_str(line.trim()).unwrap_or(Value::Null);
                if ready["ready"] != true || ready["stop"] != true {
                    return Err(ready["error"].as_str().unwrap_or(if line.is_empty() { TOT } else { ZU_ALT }).to_string());
                }
                let h = self.clone();
                std::thread::spawn(move || h.lausche(out));
                Ok(())
            })
            .clone()
    }

    fn lausche(&self, out: BufReader<ChildStdout>) {
        for line in out.lines().map_while(Result::ok) {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            let id = v["id"].as_u64().unwrap_or(0) as usize;
            if let Some(w) = self.waiting.lock().unwrap().as_mut() {
                if v["progress"].is_null() {
                    if let Some(tx) = w.remove(&id) {
                        let _ = tx.send(v);
                    }
                } else if let Some(tx) = w.get(&id) {
                    let _ = tx.send(v);
                }
            }
        }
        *self.waiting.lock().unwrap() = None; // Sender fallen lassen: wer noch wartet, bekommt einen Fehler
    }

    fn lebt(&self) -> bool {
        self.waiting.lock().unwrap().is_some()
    }

    fn sende(&self, zeile: &str) -> bool {
        self.input.lock().unwrap().as_mut().is_some_and(|i| writeln!(i, "{zeile}").and_then(|_| i.flush()).is_ok())
    }

    fn toeten(&self) {
        let _ = self.child.lock().unwrap().kill();
    }
}

/// Ein Platz bei einem Helfer. Wird er fallen gelassen, ist er wieder frei.
pub(super) struct Platz<'a> {
    werk: &'a Werk,
    helfer: usize,
    last: f64,
    /// Dieses Stück soll die CPU dekodieren (je Helfer höchstens eins)
    pub cpu: bool,
}

impl Platz<'_> {
    /// Schickt einen Auftrag ab und wartet auf das Ergebnis; Zwischenstände gehen an `on`. Sagt `halt` ja, bricht das Stück ab.
    pub fn run(&self, id: usize, req: &Value, halt: impl Fn() -> bool, mut on: impl FnMut(&Value)) -> Result<Value, String> {
        let h = &self.werk.helfer.lock().unwrap()[self.helfer].clone();
        let (tx, rx) = channel();
        h.waiting.lock().unwrap().as_mut().ok_or(TOT)?.insert(id, tx);
        if !h.sende(&req.to_string()) {
            return Err(TOT.into());
        }
        let mut gestoppt: Option<Instant> = None;
        loop {
            let v = match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(v) => v,
                Err(RecvTimeoutError::Disconnected) => return Err(TOT.into()),
                Err(RecvTimeoutError::Timeout) => {
                    if gestoppt.is_none() && halt() {
                        h.sende(&json!({"id": id, "op": "stop"}).to_string());
                        gestoppt = Some(Instant::now());
                    }
                    if gestoppt.is_some_and(|t| t.elapsed() > HAENGT) {
                        self.werk.toeten();
                    }
                    continue;
                }
            };
            if !v["progress"].is_null() {
                on(&v);
            } else if v["ok"] == true {
                return Ok(v);
            } else {
                return Err(v["error"].as_str().unwrap_or("unbekannter Fehler").into());
            }
        }
    }

    /// Hier kommt nichts mehr: Der Helfer darf einen Encoder-Platz schließen, den niemand mehr braucht.
    pub fn raeumen(&self) {
        if !BLEIBT.load(SeqCst) && self.werk.stand.lock().unwrap().nutzer < 2 {
            self.werk.helfer.lock().unwrap()[self.helfer].sende("release");
        }
    }
}

impl Drop for Platz<'_> {
    fn drop(&mut self) {
        let mut s = self.werk.stand.lock().unwrap();
        s.last[self.helfer] -= self.last;
        if self.cpu {
            s.cpu[self.helfer] -= 1;
        }
        drop(s);
        self.werk.cv.notify_all();
    }
}

/// Wie viel ein Stück braucht.
#[derive(Clone, Copy)]
pub(super) struct Bedarf {
    /// Vorfahrt: kleinere Zahl zuerst
    pub rang: u64,
    /// so viele Prozesse und so viele Stücke je Prozess passen bei dieser Bildgröße in den Grafikspeicher
    pub procs: usize,
    pub jobs: usize,
    /// ein Stück mehr als Plätze: Es öffnet seine Quelle schon und bekommt den Encoder, sobald einer frei wird
    pub voraus: bool,
    /// je Helfer dekodiert ein Stück auf der CPU
    pub cpu: bool,
}

struct Stand {
    /// belegter Anteil je Helfer, 1 = voll
    last: Vec<f64>,
    cpu: Vec<usize>,
    wartend: BTreeSet<(u64, u64)>,
    /// Angefangene Aufträge, die noch ihre Quelle lesen und gleich Plätze brauchen: Spätere drängeln sich nicht davor
    kommt: Vec<u64>,
    lfd: u64,
    nutzer: usize,
    frei_seit: Instant,
}

pub(super) struct Werk {
    exe: PathBuf,
    helfer: Mutex<Vec<Arc<Helfer>>>,
    stand: Mutex<Stand>,
    cv: Condvar,
    kaputt: AtomicBool,
    seit: Instant,
    /// Grafikspeicher (frei, gesamt), bevor die Helfer liefen
    pub speicher: Option<(f64, f64)>,
}

impl Werk {
    fn neu(exe: &Path, procs: usize) -> Result<Werk, String> {
        let speicher = crate::karte::karte_speicher();
        let helfer = (0..procs).map(|_| Helfer::neu(exe)).collect::<Result<Vec<_>, _>>()?;
        Ok(Werk {
            exe: exe.into(),
            stand: Mutex::new(Stand { last: vec![0.0; procs], cpu: vec![0; procs], wartend: BTreeSet::new(), kommt: Vec::new(), lfd: 0, nutzer: 0, frei_seit: Instant::now() }),
            helfer: Mutex::new(helfer),
            cv: Condvar::new(),
            kaputt: AtomicBool::new(false),
            seit: Instant::now(),
            speicher,
        })
    }

    fn heil(&self) -> bool {
        !self.kaputt.load(SeqCst) && self.helfer.lock().unwrap().iter().all(|h| h.lebt())
    }

    fn pids(&self) -> Vec<u32> {
        self.helfer.lock().unwrap().iter().map(|h| h.pid).collect()
    }

    /// Alles sofort beenden, zum Beispiel nach einem Fehler des Treibers. Wer noch rechnet, bekommt `TOT`.
    pub fn toeten(&self) {
        self.kaputt.store(true, SeqCst);
        self.helfer.lock().unwrap().iter().for_each(|h| h.toeten());
        self.cv.notify_all();
    }

    /// Wartet auf einen Platz. None = `noch` sagt, dass es nichts mehr zu tun gibt.
    pub fn platz(&self, b: Bedarf, noch: impl Fn() -> bool) -> Result<Option<Platz<'_>>, String> {
        let je = 1.0 / b.jobs.max(1) as f64;
        let mut s = self.stand.lock().unwrap();
        s.lfd += 1;
        let ich = (b.rang, s.lfd);
        s.wartend.insert(ich);
        let r = loop {
            if self.kaputt.load(SeqCst) {
                break Err(TOT.to_string());
            }
            if !noch() {
                break Ok(None);
            }
            if s.wartend.first() == Some(&ich) && !s.kommt.iter().any(|&r| r < b.rang) {
                let n = b.procs.clamp(1, s.last.len());
                let k = (0..n).min_by(|&x, &y| s.last[x].total_cmp(&s.last[y])).unwrap();
                let voll = if b.voraus && (0..n).all(|k| s.last[k] + je > 1.001) { 1.001 + je } else { 1.001 };
                if s.last[k] + je <= voll {
                    s.last[k] += je;
                    let cpu = b.cpu && s.cpu[k] == 0;
                    s.cpu[k] += cpu as usize;
                    break Ok(Some((k, cpu)));
                }
            }
            s = self.cv.wait_timeout(s, Duration::from_millis(200)).unwrap().0;
        };
        s.wartend.remove(&ich);
        drop(s);
        self.cv.notify_all(); // der nächste in der Reihe
        let Some((k, cpu)) = r? else { return Ok(None) };
        let p = Platz { werk: self, helfer: k, last: je, cpu };
        let h = self.helfer.lock().unwrap()[k].clone();
        h.bereit()?;
        Ok(Some(p))
    }

    /// Wartende sollen noch einmal nachsehen, ob es für sie etwas zu tun gibt.
    pub fn wecken(&self) {
        self.cv.notify_all();
    }

    /// Der Rückgabewert endet, wenn alle Helfer weg sind und ihr Grafikspeicher frei ist.
    fn schliessen(self: Arc<Self>) -> std::thread::JoinHandle<()> {
        self.kaputt.store(true, SeqCst);
        let alle = std::mem::take(&mut *self.helfer.lock().unwrap());
        for h in &alle {
            h.sende("quit"); // alle zugleich, bevor wir auf den ersten warten
            *h.input.lock().unwrap() = None;
        }
        std::thread::spawn(move || {
            let t = Instant::now();
            for h in alle {
                let mut c = h.child.lock().unwrap();
                while matches!(c.try_wait(), Ok(None)) {
                    if t.elapsed() > HAENGT {
                        let _ = c.kill();
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
        })
    }
}

/// Teilnahme eines Auftrags am Werk. Geht der letzte, schließt es, außer es kommen noch Dateien.
pub(super) struct Anteil(Arc<Werk>, Mutex<Option<u64>>);

impl std::ops::Deref for Anteil {
    type Target = Werk;
    fn deref(&self) -> &Werk {
        &self.0
    }
}

impl Anteil {
    /// Das laufende Werk oder ein neues.
    pub fn nimm(exe: &Path) -> Result<Anteil, String> {
        let mut a = AKTUELL.lock().unwrap();
        let w = match a.as_ref().filter(|w| w.exe == exe && w.heil()) {
            Some(w) => w.clone(),
            None => {
                let w = Arc::new(Werk::neu(exe, PROCS)?);
                *a = Some(w.clone());
                w
            }
        };
        w.stand.lock().unwrap().nutzer += 1;
        Ok(Anteil(w, Mutex::new(None)))
    }

    /// Dieser Auftrag liest noch seine Quelle und will dann mit diesem Rang an die Reihe.
    pub fn anmelden(&self, rang: u64) {
        self.stand.lock().unwrap().kommt.push(rang);
        *self.1.lock().unwrap() = Some(rang);
    }

    /// Ab jetzt fragt er selbst nach Plätzen, oder es wird nichts mehr daraus.
    pub fn da(&self) {
        let r = self.1.lock().unwrap().take();
        if let Some(r) = r {
            let mut s = self.stand.lock().unwrap();
            if let Some(i) = s.kommt.iter().position(|&x| x == r) {
                s.kommt.swap_remove(i);
            }
            drop(s);
            self.cv.notify_all();
        }
    }

    /// Braucht dieser Auftrag weniger Prozesse und ist er allein, gehen die übrigen: Sie belegen Grafikspeicher.
    pub fn hoechstens(&self, procs: usize) {
        let mut h = self.helfer.lock().unwrap();
        let mut s = self.stand.lock().unwrap();
        if s.nutzer < 2 && procs < h.len() {
            for x in h.drain(procs..) {
                x.toeten();
            }
            s.last.truncate(procs);
            s.cpu.truncate(procs);
        }
    }
}

impl Drop for Anteil {
    fn drop(&mut self) {
        self.da();
        let mut a = AKTUELL.lock().unwrap();
        {
            let mut s = self.stand.lock().unwrap();
            s.nutzer -= 1;
            s.frei_seit = Instant::now();
            if s.nutzer > 0 {
                return;
            }
        }
        let meins = a.as_ref().is_some_and(|w| Arc::ptr_eq(w, &self.0));
        if meins && BLEIBT.load(SeqCst) && self.heil() {
            std::thread::spawn(|| {
                std::thread::sleep(WARTEN);
                ruhe(WARTEN);
            });
            return;
        }
        if meins {
            *a = None;
        }
        self.0.clone().schliessen();
    }
}

/// Schließt das Werk, wenn es mindestens so lange untätig ist.
fn ruhe(seit: Duration) {
    let mut a = AKTUELL.lock().unwrap();
    let faul = a.as_ref().is_some_and(|w| {
        let s = w.stand.lock().unwrap();
        s.nutzer == 0 && s.frei_seit.elapsed() >= seit
    });
    if faul {
        a.take().unwrap().schliessen();
    }
}

/// Läuft das Werk schon lange am Stück? Ist es gerade untätig, schließt es gleich, die nächste Datei öffnet ein neues.
/// Ja heißt: Es arbeitet noch. Bis es fertig ist, soll nichts Neues dazukommen.
pub fn abgelaufen() -> bool {
    let frisch = std::env::var("G2P_FRISCH").ok().and_then(|v| v.parse().ok()).map_or(FRISCH, Duration::from_secs);
    let mut a = AKTUELL.lock().unwrap();
    let Some(w) = a.as_ref().filter(|w| w.seit.elapsed() >= frisch) else { return false };
    if w.stand.lock().unwrap().nutzer > 0 {
        return true;
    }
    let w = a.take().unwrap();
    drop(a);
    let _ = w.schliessen().join();
    false
}

/// Kommen noch Dateien? Bei nein schließt ein untätiges Werk sofort.
pub fn bleibt(ja: bool) {
    BLEIBT.store(ja, SeqCst);
    if !ja {
        ruhe(Duration::ZERO);
    }
}

pub fn kommt_noch() -> bool {
    BLEIBT.load(SeqCst)
}

/// Schaltet die Helfer für Abbruch und Pause an einen Auftrag, solange der Rückgabewert lebt.
pub struct Gebunden<'a>(&'a ff::Ctx, Vec<u32>);

pub(crate) fn binde(ctx: &ff::Ctx) -> Gebunden<'_> {
    let pids = AKTUELL.lock().unwrap().as_ref().map(|w| w.pids()).unwrap_or_default();
    pids.iter().for_each(|&p| ctx.track(p));
    Gebunden(ctx, pids)
}

impl Drop for Gebunden<'_> {
    fn drop(&mut self) {
        self.1.iter().for_each(|&p| self.0.untrack(p));
    }
}

/// Alle Helfer sehen sich die Datei schon an (die Analyse dauert ~90 ms). Sie starten dabei nebenher.
pub(super) fn kennenlernen(w: &Werk, src: &Path) {
    let alle = w.helfer.lock().unwrap().clone();
    for h in alle {
        h.sende(&json!({"id": NUMMER.fetch_add(1, SeqCst), "op": "know", "src": src}).to_string());
    }
}

/// Kennung für ein Stück, eindeutig über alle Aufträge.
pub(super) fn nummer() -> usize {
    NUMMER.fetch_add(1, SeqCst)
}

/// Reihenfolge der Aufträge, die im Hintergrund vorarbeiten. 0 ist der Auftrag, auf den der Nutzer gerade wartet.
pub fn rang() -> u64 {
    static LFD: AtomicU64 = AtomicU64::new(1);
    LFD.fetch_add(1, SeqCst)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn leer(procs: usize) -> Werk {
        Werk {
            exe: PathBuf::new(),
            helfer: Mutex::new(Vec::new()),
            stand: Mutex::new(Stand { last: vec![0.0; procs], cpu: vec![0; procs], wartend: BTreeSet::new(), kommt: Vec::new(), lfd: 0, nutzer: 1, frei_seit: Instant::now() }),
            cv: Condvar::new(),
            kaputt: AtomicBool::new(false),
            seit: Instant::now(),
            speicher: None,
        }
    }

    /// Wie `Werk::platz`, aber ohne Prozess dahinter.
    fn nimm(w: &Werk, b: Bedarf) -> Option<usize> {
        let je = 1.0 / b.jobs as f64;
        let mut s = w.stand.lock().unwrap();
        let n = b.procs.min(s.last.len());
        let k = (0..n).min_by(|&x, &y| s.last[x].total_cmp(&s.last[y])).unwrap();
        let voll = if b.voraus && (0..n).all(|k| s.last[k] + je > 1.001) { 1.001 + je } else { 1.001 };
        (s.last[k] + je <= voll).then(|| { s.last[k] += je; k })
    }

    #[test]
    fn plaetze_gleichmaessig_und_eins_voraus() {
        let b = Bedarf { rang: 0, procs: 3, jobs: 2, voraus: true, cpu: false };
        let w = leer(3);
        let folge: Vec<_> = (0..10).map(|_| nimm(&w, b)).collect();
        assert_eq!(folge, [Some(0), Some(1), Some(2), Some(0), Some(1), Some(2), Some(0), Some(1), Some(2), None], "6 Plätze, dann je Helfer eins voraus");
        let w = leer(3);
        assert_eq!((0..7).filter(|_| nimm(&w, Bedarf { voraus: false, ..b }).is_some()).count(), 6);
        // Große Bilder neben kleinen: Der Speicher reicht trotzdem
        let w = leer(1);
        assert_eq!(nimm(&w, Bedarf { procs: 1, jobs: 3, voraus: false, ..b }), Some(0));
        assert_eq!(nimm(&w, Bedarf { procs: 1, jobs: 1, voraus: false, ..b }), None);
    }

    #[test]
    fn altes_werk_laeuft_aus() {
        let mut w = leer(1);
        w.seit = Instant::now().checked_sub(FRISCH + Duration::from_secs(1)).unwrap();
        *AKTUELL.lock().unwrap() = Some(Arc::new(w));
        assert!(abgelaufen(), "arbeitet noch: nichts Neues dazu");
        AKTUELL.lock().unwrap().as_ref().unwrap().stand.lock().unwrap().nutzer = 0;
        assert!(!abgelaufen() && AKTUELL.lock().unwrap().is_none(), "untätig: weg damit");
        *AKTUELL.lock().unwrap() = Some(Arc::new(leer(1)));
        assert!(!abgelaufen() && AKTUELL.lock().unwrap().take().is_some(), "jung: bleibt");
    }

    #[test]
    fn wer_nichts_mehr_hat_haelt_niemanden_auf() {
        let w = leer(1);
        w.stand.lock().unwrap().last[0] = 1.0;
        let b = Bedarf { rang: 0, procs: 1, jobs: 1, voraus: false, cpu: false };
        assert!(w.platz(b, || false).unwrap().is_none());
        assert!(w.stand.lock().unwrap().wartend.is_empty());
        w.kaputt.store(true, SeqCst);
        assert_eq!(w.platz(b, || true).err().as_deref(), Some(TOT));
    }
}
