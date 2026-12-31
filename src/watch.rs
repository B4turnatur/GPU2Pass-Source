// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Ordner beobachten: neue Videodateien melden, sobald sie fertig geschrieben sind.
//! Es wird alle zwei Sekunden nachgesehen - das geht auch auf Netzlaufwerken, wo Windows Aenderungen oft nicht meldet.
//! Welche Dateien schon bekannt sind, steht in `watched.json`. So laesst sich nachholen, was dazukam, als GPU2Pass zu war.

use crate::ff;
use crate::gang::{Gang, Links};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

/// Groesse und Aenderungszeit in Nanosekunden seit 1970 (0 = unbekannt)
type Sig = (u64, u64);

fn key(p: &Path) -> String {
    p.to_string_lossy().trim_start_matches(r"\\?\").to_lowercase()
}

fn sig(p: &Path) -> Option<Sig> {
    p.metadata().ok().map(|m| sig_aus(&m))
}

fn sig_aus(m: &std::fs::Metadata) -> Sig {
    (m.len(), m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as u64))
}

/// Von GPU2Pass geschriebene Dateien. None = wird gerade geschrieben, sonst ihr Stand danach (aendert sie spaeter
/// jemand anderes, zaehlt sie wieder als neu).
static OWN: Mutex<Option<HashMap<String, Option<Sig>>>> = Mutex::new(None);

pub fn own(p: &Path) {
    OWN.lock().unwrap().get_or_insert_default().insert(key(p), None);
}

pub fn own_done(p: &Path) {
    OWN.lock().unwrap().get_or_insert_default().insert(key(p), sig(p));
}

fn is_own(p: &Path, s: &Sig) -> bool {
    OWN.lock().unwrap().as_ref().and_then(|m| m.get(&key(p)).copied()).is_some_and(|o| o.is_none_or(|o| o == *s))
}

/// Schreibt noch jemand daran? Dann laesst sie sich nicht ohne Mitschreiber oeffnen.
fn being_written(p: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const SHARE_READ_DELETE: u32 = 0x1 | 0x4;
    std::fs::OpenOptions::new().read(true).share_mode(SHARE_READ_DELETE).open(p).is_err()
}

/// Ein ueberwachter Ordner, wie ihn die Oberflaeche schickt.
#[derive(Deserialize, Clone, Debug, Default)]
pub struct Ordner {
    pub pfad: String,
    /// Unterordner zaehlen mit
    #[serde(default)]
    pub unter: bool,
    /// so viele Sekunden muss eine Datei unveraendert sein, bevor sie gemeldet wird
    #[serde(default)]
    pub warte: u64,
    /// auch melden, was dazukam, als GPU2Pass zu war
    #[serde(default)]
    pub nach: bool,
    /// ausgeschlossene Unterordner, vom Ordner aus gesehen („Spiel\\Alt“). Alles darunter wird nie gemeldet
    #[serde(default)]
    pub ausser: Vec<String>,
}

/// Was von einem Ordner schon bekannt ist. Was noch wartet, steht nicht darin und gilt beim naechsten Mal als neu.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Bekannt {
    unter: bool,
    /// Pfad, Groesse, Aenderungszeit
    dateien: Vec<(PathBuf, u64, u64)>,
    /// Unterordner, die sich noch nie lesen liessen
    blind: Vec<PathBuf>,
}
/// Je Ordner (kleingeschrieben) sein Bestand
pub type Stand = HashMap<String, Bekannt>;

pub enum Meldung {
    /// neue, fertig geschriebene Videos
    Neu(Vec<String>),
    /// diese Ordner sind gerade nicht erreichbar (alle, nicht nur die neuen)
    Weg(Vec<String>),
}

struct Datei {
    sig: Sig,
    /// seit wann sie so aussieht
    seit: Instant,
    /// schon gemeldet oder Bestand
    bekannt: bool,
}

/// Antwortet ein Netzlaufwerk erst nach langem Warten mit „nicht da“, wird es so lange in Ruhe gelassen. Sonst staenden die anderen Ordner mit still.
const PAUSE_WEG: Duration = Duration::from_secs(30);

struct Blick {
    o: Ordner,
    dir: PathBuf,
    dateien: HashMap<PathBuf, Datei>,
    /// Bestand vom letzten Mal, bis der Ordner zum ersten Mal gelesen ist (ein Netzlaufwerk kann erst spaeter erreichbar sein)
    vorher: Option<Bekannt>,
    gesehen: bool,
    /// Unterordner, die sich noch nie lesen liessen: was beim ersten Mal darin liegt, ist Bestand und nicht neu
    blind: Vec<PathBuf>,
    weg: bool,
    ruht_bis: Option<Instant>,
}

pub struct Watcher {
    blicke: Vec<Blick>,
    /// Hat sich seit dem letzten `stand()` geaendert, was bekannt ist?
    pub geaendert: bool,
}

impl Watcher {
    /// `vorher` = Bestand vom letzten Mal. Ordner, die darin fehlen, fangen mit dem an, was jetzt da ist.
    pub fn new(ordner: &[Ordner], mut vorher: Stand) -> Self {
        let blicke = ordner.iter().map(|o| {
            let dir = PathBuf::from(&o.pfad);
            // Kamen Unterordner dazu, ist deren Inhalt Bestand. Das weiss der alte Stand nicht, also frisch anfangen
            let vorher = vorher.remove(&ordner_key(&dir)).filter(|b| b.unter || !o.unter);
            Blick { o: o.clone(), dir, dateien: HashMap::new(), vorher, gesehen: false, blind: Vec::new(), weg: false, ruht_bis: None }
        }).collect();
        let mut w = Watcher { blicke, geaendert: false };
        w.erster_blick();
        w
    }

    /// Bestand gleich aufnehmen. Gemeldet wird hier nichts: Neues muss beim naechsten Blick noch genauso aussehen.
    fn erster_blick(&mut self) {
        let neu = self.poll();
        debug_assert!(neu.is_empty());
    }

    /// Videos unter `dir` nach `out`, Ordner, die sich nicht (ganz) lesen liessen, nach `failed`.
    /// Videos mit dem Stand, den die Ordnerliste nennt, nach Pfad sortiert. Dazu Ordner, die sich nicht lesen liessen.
    fn list(dir: &Path, unter: bool) -> (Vec<(PathBuf, Sig)>, Vec<PathBuf>) {
        let rein = |p: &Path| !ff::skip_dir(p) && !crate::liste::originale::in_ablage(p);
        // Alle zwei Sekunden, also schonender als beim Einlesen
        let b = Gang { tief: if unter { 12 } else { 0 }, faeden: 6, links: Links::Dateien, halt: &|| false, ordner: &rein, datei: &ff::is_video }.los(dir);
        let mut l: Vec<_> = b.dateien.into_iter().map(|(p, m)| (p, sig_aus(&m))).collect();
        l.sort();
        (l, b.zu)
    }

    /// Ein Blick in alle Ordner. Neu = lange genug unveraendert, nicht leer, niemand schreibt mehr daran.
    pub fn poll(&mut self) -> Vec<String> {
        // Liegt ein ueberwachter Ordner in einem anderen, ist der genaueste zustaendig (wie Ueberwacht.zu in ui/watch.js)
        let alle: Vec<(String, bool)> = self.blicke.iter().map(|b| (ordner_key(&b.dir) + "\\", b.o.unter)).collect();
        let mut neu = Vec::new();
        for (i, b) in self.blicke.iter_mut().enumerate() {
            let innen: Vec<_> = alle.iter().filter(|(d, _)| *d != alle[i].0 && d.starts_with(&alle[i].0)).collect();
            let gesperrt: Vec<String> = b.o.ausser.iter().map(|a| a.replace('/', "\\").trim_matches('\\').to_lowercase()).filter(|a| !a.is_empty()).map(|a| format!("{}{a}\\", alle[i].0)).collect();
            // Beides wird nur mitgefuehrt: was ein genauerer Ordner meldet, und was ausgeschlossen ist
            let genauer = |p: &Path| (!innen.is_empty() || !gesperrt.is_empty()) && {
                let k = key(p);
                gesperrt.iter().any(|d| k.starts_with(d.as_str())) || innen.iter().any(|(d, unter)| k.strip_prefix(d.as_str()).is_some_and(|rest| *unter || !rest.contains('\\')))
            };
            self.geaendert |= b.blick(&genauer, &mut neu);
        }
        neu
    }

    /// Ordner, die gerade nicht erreichbar sind
    pub fn weg(&self) -> Vec<String> {
        self.blicke.iter().filter(|b| b.weg).map(|b| b.o.pfad.clone()).collect()
    }

    pub fn stand(&mut self) -> Stand {
        self.geaendert = false;
        self.blicke.iter().filter_map(|b| {
            let bekannt = if b.gesehen {
                let mut dateien: Vec<_> = b.dateien.iter().filter(|(_, d)| d.bekannt).map(|(p, d)| (p.clone(), d.sig.0, d.sig.1)).collect();
                dateien.sort();
                Bekannt { unter: b.o.unter, dateien, blind: b.blind.clone() }
            } else {
                b.vorher.clone()?
            };
            Some((ordner_key(&b.dir), bekannt))
        }).collect()
    }
}

fn ordner_key(p: &Path) -> String {
    key(p).trim_end_matches('\\').to_string()
}

impl Blick {
    /// Sieht nach und haengt Neues an `neu`. true = es ist etwas Bekanntes dazugekommen oder weggefallen.
    fn blick(&mut self, genauer: &dyn Fn(&Path) -> bool, neu: &mut Vec<String>) -> bool {
        if self.ruht_bis.is_some_and(|t| Instant::now() < t) {
            return false;
        }
        let start = Instant::now();
        self.weg = !self.dir.is_dir();
        self.ruht_bis = (self.weg && start.elapsed() > Duration::from_secs(1)).then(|| Instant::now() + PAUSE_WEG);
        if self.weg {
            return false; // Bestand behalten
        }
        let (files, failed) = Watcher::list(&self.dir, self.o.unter);
        if !self.gesehen && failed.contains(&self.dir) {
            return false; // noch gar nicht lesbar: Bestand beim naechsten Mal aufnehmen
        }
        let da = |p: &Path| files.binary_search_by(|x| x.0.as_path().cmp(p)).is_ok();
        let erstes = !std::mem::replace(&mut self.gesehen, true);
        let mut anders = erstes;
        let frisch = erstes && self.vorher.is_none(); // nichts gemerkt: alles, was da ist, ist Bestand
        if let Some(b) = self.vorher.take() {
            self.uebernimm(b, &files);
        }
        // geloescht und neu angelegt = neu; aus einem gerade nicht lesbaren Ordner ist nichts geloescht
        self.dateien.retain(|p, d| {
            let bleibt = da(p) || failed.iter().any(|f| p.starts_with(f));
            anders |= !bleibt && d.bekannt;
            bleibt
        });
        let (still, jetzt_lesbar): (Vec<_>, Vec<_>) = std::mem::take(&mut self.blind).into_iter().partition(|b| failed.contains(b));
        self.blind = still;
        if erstes {
            let unbekannt = failed.into_iter().filter(|f| !self.blind.contains(f) && !self.dateien.keys().any(|p| p.starts_with(f))).collect::<Vec<_>>();
            self.blind.extend(unbekannt);
        }
        let warte = Duration::from_secs(self.o.warte);
        for (p, rasch) in files {
            // Bekannt und laut Ordnerliste unveraendert: nichts zu tun. Erst was anders aussieht, wird einzeln gefragt: Ueber eine NAS
            // kostet jede Frage, und die Liste hinkt nach, solange noch jemand schreibt
            if self.dateien.get(&p).is_some_and(|d| d.bekannt && d.sig == rasch) {
                continue;
            }
            let Some(sig) = (if frisch { Some(rasch) } else { sig(&p) }) else { continue };
            let bestand = frisch || jetzt_lesbar.iter().any(|b| p.starts_with(b)) && !self.dateien.contains_key(&p);
            // Fuer den genaueren Ordner und Ausgeschlossenes nur mitfuehren: Wird er abgemeldet oder wieder eingeschlossen, darf sein
            // Inhalt hier nicht als neu gelten. Darum gehoert auch er in den gemerkten Bestand
            if bestand || genauer(&p) {
                anders |= bestand || self.dateien.get(&p).is_none_or(|d| !d.bekannt || d.sig != sig);
                self.dateien.insert(p, Datei { sig, seit: Instant::now(), bekannt: true });
                continue;
            }
            match self.dateien.get_mut(&p) {
                Some(d) if d.sig == sig => {
                    if d.bekannt || sig.0 == 0 {
                        continue;
                    }
                    let eigen = is_own(&p, &sig); // darauf muss niemand warten
                    if (eigen || d.seit.elapsed() >= warte) && !being_written(&p) {
                        d.bekannt = true;
                        anders = true;
                        if !eigen {
                            neu.push(p.to_string_lossy().into_owned());
                        }
                    }
                }
                _ => {
                    self.dateien.insert(p, Datei { sig, seit: Instant::now(), bekannt: false });
                }
            }
        }
        anders
    }

    /// Bestand vom letzten Mal. Es zaehlt nur die Groesse, weil die Zeit auf manchen Sticks mit der Sommerzeit springt.
    /// Was inzwischen nur umbenannt oder verschoben wurde (gleiche Groesse und Zeit wie etwas Verschwundenes), ist nicht neu.
    fn uebernimm(&mut self, b: Bekannt, files: &[(PathBuf, Sig)]) {
        let da = |p: &Path| files.binary_search_by(|x| x.0.as_path().cmp(p)).is_ok();
        let alt: HashMap<&Path, u64> = b.dateien.iter().map(|(p, n, _)| (p.as_path(), *n)).collect();
        let verschwunden: HashSet<Sig> = b.dateien.iter().filter(|(p, n, _)| *n > 0 && !da(p)).map(|(_, n, t)| (*n, *t)).collect();
        let datei = |sig| Datei { sig, seit: Instant::now(), bekannt: true };
        for (p, rasch) in files {
            let Some(s) = (if alt.get(p.as_path()) == Some(&rasch.0) { Some(*rasch) } else { sig(p) }) else { continue };
            if match alt.get(p.as_path()) { Some(n) => *n == s.0, None => verschwunden.contains(&s) } {
                self.dateien.insert(p.clone(), datei(s));
            }
        }
        for (p, n, t) in &b.dateien {
            if !da(p) {
                self.dateien.insert(p.clone(), datei((*n, *t))); // faellt gleich weg, ausser sein Ordner ist gerade nicht lesbar
            }
        }
        self.blind = b.blind;
    }
}

/// Der laufende Beobachter; ein neuer Auftrag loest den alten ab.
static CURRENT: Mutex<Option<Arc<()>>> = Mutex::new(None);
/// Bestand des laufenden Beobachters. None = in diesem Programmlauf noch nie beobachtet, dann zaehlt die Datei.
static STAND: Mutex<Option<Stand>> = Mutex::new(None);

fn lies(p: &Path) -> Stand {
    std::fs::read(p).ok().and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default()
}

fn schreib(p: &Path, s: &Stand) {
    let tmp = p.with_extension("neu");
    let Ok(t) = serde_json::to_vec(s) else { return };
    if std::fs::write(&tmp, t).is_ok() {
        let _ = std::fs::rename(&tmp, p); // beim naechsten Mal wieder
    }
}

/// Ordner ab jetzt beobachten (leer = aufhoeren). `ablage`: Datei fuer den Bestand, None = nichts merken.
/// Aendert sich nur eine Einstellung, geht es mit dem Bestand von eben weiter. Abgemeldete Ordner werden vergessen.
pub fn set(ordner: Vec<Ordner>, ablage: Option<PathBuf>, melde: impl Fn(Meldung) + Send + 'static) {
    let token = Arc::new(());
    let mut vorher = {
        let mut jetzt = CURRENT.lock().unwrap();
        *jetzt = (!ordner.is_empty()).then(|| token.clone());
        let mut stand = STAND.lock().unwrap();
        let v = stand.take().unwrap_or_else(|| {
            let mut v = ablage.as_deref().map(lies).unwrap_or_default();
            v.retain(|k, _| ordner.iter().any(|o| o.nach && ordner_key(Path::new(&o.pfad)) == *k)); // ohne Nachholen faengt der Ordner frisch an
            v
        });
        *stand = Some(v.clone());
        v
    };
    vorher.retain(|k, _| ordner.iter().any(|o| ordner_key(Path::new(&o.pfad)) == *k));
    if ordner.is_empty() {
        *STAND.lock().unwrap() = Some(Stand::new());
        if let Some(p) = ablage.filter(|p| p.exists()) {
            schreib(&p, &vorher);
        }
        return;
    }
    std::thread::spawn(move || {
        let mut w = Watcher::new(&ordner, vorher);
        let (mut weg, mut ruhe) = (None, Duration::from_secs(2));
        // Nur wer noch dran ist, darf den Bestand weitergeben. Sonst verschwaende, was ein abgeloester Beobachter eben fand
        let sichern = |w: &mut Watcher| {
            let jetzt = CURRENT.lock().unwrap();
            if !jetzt.as_ref().is_some_and(|c| Arc::ptr_eq(c, &token)) {
                return false;
            }
            if w.geaendert {
                let s = w.stand();
                if let Some(p) = &ablage {
                    schreib(p, &s);
                }
                *STAND.lock().unwrap() = Some(s);
            }
            true
        };
        loop {
            if !sichern(&mut w) {
                return;
            }
            let l = w.weg();
            if weg.as_ref() != Some(&l) {
                weg = Some(l.clone());
                melde(Meldung::Weg(l));
            }
            std::thread::sleep(ruhe);
            let start = Instant::now();
            let neu = w.poll();
            ruhe = start.elapsed().clamp(Duration::from_secs(2), Duration::from_secs(30)); // grosse Ordner auf einer NAS nicht pausenlos abfragen
            if !neu.is_empty() {
                if !sichern(&mut w) {
                    return;
                }
                melde(Meldung::Neu(neu));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn ordner(d: &Path, unter: bool) -> Ordner {
        Ordner { pfad: d.to_string_lossy().into_owned(), unter, warte: 0, nach: true, ausser: vec![] }
    }
    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("g2p-wacht-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn namen(l: Vec<String>) -> Vec<String> {
        let mut l: Vec<String> = l.iter().map(|p| Path::new(p).file_name().unwrap().to_string_lossy().into_owned()).collect();
        l.sort();
        l
    }

    #[test]
    fn meldet_nur_fertige_neue_fremde_dateien() {
        let d = std::env::temp_dir().join(format!("g2p-watch-{}", std::process::id()));
        std::fs::create_dir_all(d.join("sub")).unwrap();
        std::fs::write(d.join("alt.mp4"), "x").unwrap();
        let mut w = Watcher::new(&[ordner(&d, true)], Stand::new());
        let mut flach = Watcher::new(&[ordner(&d, false)], Stand::new());
        assert!(w.poll().is_empty());

        let p = d.join("sub").join("Aufnahme ü.mkv");
        let mut f = std::fs::File::create(&p).unwrap();
        f.write_all(b"teil").unwrap();
        assert!(w.poll().is_empty());
        assert!(w.poll().is_empty(), "wird noch geschrieben");
        f.write_all(b"rest").unwrap();
        drop(f);
        assert!(w.poll().is_empty(), "Groesse hat sich gerade geaendert");
        assert_eq!(w.poll(), [p.to_string_lossy()]);
        assert!(w.poll().is_empty(), "nur einmal melden");
        flach.poll();
        assert!(flach.poll().is_empty(), "ohne Unterordner");
        std::fs::create_dir_all(d.join("GPU2Pass-Originale")).unwrap();
        std::fs::write(d.join("GPU2Pass-Originale").join("altes.mp4"), "x").unwrap();
        w.poll();
        assert!(w.poll().is_empty(), "gesicherte Originale sind nicht neu");

        let mine = d.join("ergebnis.mkv");
        own(&mine);
        std::fs::write(&mine, "von uns").unwrap();
        own_done(&mine);
        std::fs::write(d.join("x.unfertig.mkv"), "von uns").unwrap();
        w.poll();
        assert!(w.poll().is_empty(), "eigene Ausgabe");
        std::fs::write(&mine, "jetzt jemand anderes").unwrap();
        w.poll();
        assert_eq!(w.poll().len(), 1);
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Aus einem ausgeschlossenen Unterordner kommt nie etwas, auch nicht, nachdem er wieder dabei ist: Was bis dahin darin lag, ist Bestand.
    #[test]
    fn ausgeschlossene_unterordner_melden_nichts() {
        let d = temp("ausser");
        for s in ["Spiel", "Spiel\\Alt", "Spielzeug"] {
            std::fs::create_dir_all(d.join(s)).unwrap();
        }
        let mut o = ordner(&d, true);
        o.ausser = vec!["SPIEL/".into(), String::new()];
        let mut w = Watcher::new(&[o.clone()], Stand::new());
        w.stand();
        for s in ["a.mp4", "Spiel\\b.mp4", "Spiel\\Alt\\c.mp4", "Spielzeug\\d.mp4"] {
            std::fs::write(d.join(s), s).unwrap();
        }
        assert!(w.poll().is_empty());
        assert!(w.geaendert, "auch Ausgeschlossenes kommt in den Bestand");
        assert_eq!(namen(w.poll()), ["a.mp4", "d.mp4"], "nur der ganze Name zaehlt, alles darunter auch");
        // Neustart mit Nachholen, der Ordner ist noch ausgeschlossen
        let stand = w.stand();
        std::fs::write(d.join("Spiel\\e.mp4"), "waehrend GPU2Pass zu war").unwrap();
        let mut w = Watcher::new(&[o.clone()], stand);
        assert!(w.poll().is_empty() && w.poll().is_empty());
        // wieder eingeschlossen: nichts davon ist neu, was danach kommt schon
        let stand = w.stand();
        o.ausser.clear();
        let mut w = Watcher::new(&[o], stand);
        assert!(w.poll().is_empty() && w.poll().is_empty(), "sonst wuerde der ganze Ordner auf einmal verarbeitet");
        std::fs::write(d.join("Spiel\\f.mp4"), "neu").unwrap();
        w.poll();
        assert_eq!(namen(w.poll()), ["f.mp4"]);
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Netzlaufwerk kurz weg, Ordner gerade nicht lesbar: der Bestand darf danach nicht als neu gelten.
    #[test]
    fn unlesbarer_ordner_meldet_den_bestand_nicht_neu() {
        let d = std::env::temp_dir().join(format!("g2p-watch-weg-{}", std::process::id()));
        let sub = d.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        for n in ["a.mp4", "b.mp4"] {
            std::fs::write(sub.join(n), "alt").unwrap();
        }
        let lock = |on: bool| {
            let mut c = ff::cmd("icacls");
            c.arg(&sub).args(if on { ["/deny", "*S-1-1-0:(RD)"] } else { ["/remove:d", "*S-1-1-0"] });
            ff::run(None, c).unwrap();
        };
        let ordner = [ordner(&d, true)];
        let mut w = Watcher::new(&ordner, Stand::new());
        lock(true);
        assert!(std::fs::read_dir(&sub).is_err(), "Sperre wirkt nicht");
        w.poll();
        lock(false);
        std::fs::write(sub.join("neu.mp4"), "neu").unwrap();
        w.poll();
        let found = w.poll();
        // Schon beim ersten Blick unlesbar: was dort liegt, ist beim ersten Lesen Bestand und nicht neu
        lock(true);
        let mut late = Watcher::new(&ordner, Stand::new());
        lock(false);
        late.poll();
        let late_found = late.poll();
        std::fs::remove_dir_all(&d).unwrap();
        assert_eq!(found, [sub.join("neu.mp4").to_string_lossy()]);
        assert!(late_found.is_empty(), "{late_found:?}");
    }

    /// Zweimal gleich gesehen heisst fertig: der erste Blick steckt in `new`, der zweite hier.
    fn naechster_start(o: &[Ordner], stand: Stand) -> (Watcher, Vec<String>) {
        let stand: Stand = serde_json::from_slice(&serde_json::to_vec(&stand).unwrap()).unwrap(); // wie ueber die Datei
        let mut w = Watcher::new(o, stand);
        let neu = namen(w.poll());
        (w, neu)
    }

    #[test]
    fn holt_nach_was_dazukam_aber_nie_den_bestand() {
        let d = temp("nach");
        let schreib = |n: &str, t: &str| std::fs::write(d.join(n), t).unwrap();
        schreib("alt.mp4", "alter clip");
        schreib("umbenannt.mp4", "noch ein alter");
        schreib("gewachsen.mp4", "kurz");
        std::fs::create_dir_all(d.join("sub")).unwrap();
        let o = [ordner(&d, true)];
        let mut w = Watcher::new(&o, Stand::new());
        assert!(w.poll().is_empty() && w.geaendert, "Bestand ist nicht neu, will aber gemerkt werden");
        let stand = w.stand();
        assert!(!w.geaendert);

        // GPU2Pass ist zu: eine kommt dazu, eine zieht um, eine wird ueberschrieben, eine bekommt nur eine andere Zeit
        schreib("neu.mp4", "aufgenommen");
        std::fs::rename(d.join("umbenannt.mp4"), d.join("sub").join("besser.mp4")).unwrap();
        schreib("gewachsen.mp4", "viel laenger als vorher");
        std::fs::File::options().write(true).open(d.join("alt.mp4")).unwrap().set_modified(std::time::SystemTime::now() + Duration::from_secs(3600)).unwrap();
        let (mut w, neu) = naechster_start(&o, stand);
        assert_eq!(neu, ["gewachsen.mp4", "neu.mp4"]);
        let (_, neu) = naechster_start(&o, w.stand());
        assert!(neu.is_empty(), "nur einmal: {neu:?}");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn was_noch_wartet_geht_beim_beenden_nicht_verloren() {
        let d = temp("warte");
        let mut o = [ordner(&d, false)];
        o[0].warte = 3600;
        let mut w = Watcher::new(&o, Stand::new());
        std::fs::write(d.join("a.mp4"), "x").unwrap();
        assert!(w.poll().is_empty() && w.poll().is_empty() && w.poll().is_empty(), "Wartezeit ist noch nicht um");
        o[0].warte = 0;
        let (_, neu) = naechster_start(&o, w.stand());
        assert_eq!(neu, ["a.mp4"]);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn wartezeit_zaehlt_ab_der_letzten_aenderung() {
        let d = temp("ruhe");
        let mut o = [ordner(&d, false)];
        o[0].warte = 1;
        let mut w = Watcher::new(&o, Stand::new());
        std::fs::write(d.join("a.mp4"), "x").unwrap();
        w.poll();
        std::thread::sleep(Duration::from_millis(700));
        std::fs::write(d.join("a.mp4"), "xy").unwrap();
        w.poll();
        std::thread::sleep(Duration::from_millis(700));
        assert!(w.poll().is_empty(), "nach der Aenderung faengt es neu an");
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(namen(w.poll()), ["a.mp4"]);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn neue_unterordner_und_abgemeldete_ordner_sind_bestand() {
        let d = temp("unter");
        let sub = d.join("Spiele");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("alt.mp4"), "x").unwrap();
        let mut flach = Watcher::new(&[ordner(&d, false)], Stand::new());
        let (_, neu) = naechster_start(&[ordner(&d, true)], flach.stand());
        assert!(neu.is_empty(), "Unterordner dazugenommen: {neu:?}");

        // Beide ueberwacht: gemeldet wird einmal, auch bei anderer Schreibweise
        let innen = Ordner { pfad: sub.to_string_lossy().to_uppercase(), ..ordner(&sub, true) };
        let mut beide = Watcher::new(&[ordner(&d, true), innen], Stand::new());
        std::fs::write(sub.join("neu.mp4"), "xy").unwrap();
        std::fs::write(d.join("oben.mp4"), "xyz").unwrap();
        beide.poll();
        assert_eq!(namen(beide.poll()), ["neu.mp4", "oben.mp4"]);
        let mut stand = beide.stand();
        stand.remove(&ordner_key(&sub));
        let (_, neu) = naechster_start(&[ordner(&d, true)], stand);
        assert!(neu.is_empty(), "der innere wurde abgemeldet: {neu:?}");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn nicht_erreichbarer_ordner_behaelt_seinen_bestand() {
        let d = temp("weg");
        std::fs::write(d.join("alt.mp4"), "alt").unwrap();
        let o = [ordner(&d, true)];
        let stand = Watcher::new(&o, Stand::new()).stand();
        let fort = d.with_extension("fort");
        std::fs::rename(&d, &fort).unwrap();
        let mut w = Watcher::new(&o, stand.clone());
        assert_eq!(w.weg(), [o[0].pfad.clone()]);
        assert_eq!(w.stand(), stand, "auch nach einem Lauf ohne das Laufwerk");
        std::fs::write(fort.join("neu.mp4"), "neu!").unwrap();
        std::fs::rename(&fort, &d).unwrap();
        w.poll();
        assert_eq!(namen(w.poll()), ["neu.mp4"]);
        assert!(w.weg().is_empty());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn stand_ueberlebt_eine_kaputte_datei() {
        let d = temp("datei");
        let p = d.join("watched.json");
        assert!(lies(&p).is_empty());
        std::fs::write(&p, "{kaputt").unwrap();
        assert!(lies(&p).is_empty());
        let s = Stand::from([("d:\\clips".to_string(), Bekannt { unter: true, dateien: vec![("D:\\Clips\\ü.mp4".into(), 5, 7)], blind: vec![] })]);
        schreib(&p, &s);
        assert_eq!(lies(&p), s);
        std::fs::remove_dir_all(d).unwrap();
    }
}
