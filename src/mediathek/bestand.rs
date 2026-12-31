// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Ordner einlesen. Was sich nicht geändert hat (Größe und Änderungszeit), kommt aus dem Zwischenspeicher.
//! Jede Datei bekommt eine Kennung aus ihrem Inhalt: So behält sie Sterne und Notizen, wenn sie umbenannt oder verschoben wird.

use super::{ablage, ms};
use crate::ff::{self, Ctx, Tools};
use crate::gang::{Gang, Links};
use crate::media::write_text;
use crate::module::{Api, Melder};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Seek, SeekFrom};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Eine Datei der Mediathek. Kurze Namen, weil davon Tausende gespeichert und ans Fenster geschickt werden.
#[derive(Clone, Serialize, Deserialize, Default, Debug)]
pub struct Eintrag {
    /// Pfad
    pub p: String,
    /// Größe in Bytes
    pub s: u64,
    /// Änderungszeit (ms)
    pub m: u64,
    /// Kennung aus dem Inhalt; leer, solange die Datei nicht gelesen wurde
    #[serde(default)]
    pub k: String,
    /// frühere Kennungen derselben Aufnahme (z. B. bevor sie verkleinert und ersetzt wurde)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub v: Vec<String>,
    /// Aufnahmezeit als Text: Ortszeit aus dem Namen oder Zeit mit Zone aus der Datei; leer = unbekannt
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub a: String,
    /// früheste Zeit, die Windows zur Datei kennt (ms), Ersatz für `a`
    #[serde(default)]
    pub e: u64,
    /// zuerst gesehen (ms)
    #[serde(default)]
    pub z: u64,
    /// "" = in Ordnung, "leer", "arbeit" (wird noch geschrieben), "wolke" (liegt nur online), sonst die Fehlermeldung
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub f: String,
    /// Angaben wie `ff::MediaInfo`, ohne Pfad, Name und Größe
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub i: Value,
}

impl Eintrag {
    fn dauer(&self) -> f64 {
        self.i["duration"].as_f64().unwrap_or(0.0)
    }
}

type Bestand = HashMap<String, Eintrag>;
static BESTAND: Mutex<Option<Bestand>> = Mutex::new(None);
static LAUF: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);

pub fn key(p: &str) -> String {
    p.replace('/', "\\").to_lowercase()
}

/// Liegt `p` in `ordner` (beide als `key`)?
pub fn liegt_in(p: &str, ordner: &str) -> bool {
    let o = ordner.trim_end_matches('\\');
    p.strip_prefix(o).is_some_and(|r| r.starts_with('\\'))
}

/// Mit dem Zwischenspeicher arbeiten; beim ersten Mal wird er von der Platte geholt. Unlesbar = leer, er baut sich neu auf.
fn mit<R>(f: impl FnOnce(&mut Bestand) -> R) -> R {
    let mut b = BESTAND.lock().unwrap();
    f(b.get_or_insert_with(|| {
        let l: Vec<Eintrag> = ablage().ok().and_then(|d| std::fs::read(d.join("bestand.json")).ok()).and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default();
        l.into_iter().map(|e| (key(&e.p), e)).collect()
    }))
}

fn sichern() -> Result<(), String> {
    let text = mit(|b| serde_json::to_string(&b.values().collect::<Vec<_>>())).map_err(|e| e.to_string())?;
    write_text(&ablage()?.join("bestand.json"), &text)
}

/// Nach dem Verschieben, Umbenennen oder Kopieren: der Eintrag zieht mit um, ohne neu gelesen zu werden.
pub fn umziehen(paare: &[(String, String)], kopie: bool) {
    mit(|b| {
        // Erst alle herausnehmen: beim Tauschen von Namen ist das Ziel des einen die Quelle des anderen
        let l: Vec<_> = paare.iter().filter_map(|(von, nach)| Some((if kopie { b.get(&key(von)).cloned() } else { b.remove(&key(von)) }?, nach))).collect();
        for (mut e, nach) in l {
            e.p = nach.clone();
            b.insert(key(nach), e);
        }
    });
    let _ = sichern();
}

pub fn vergessen(pfade: &[String]) {
    mit(|b| pfade.iter().for_each(|p| drop(b.remove(&key(p)))));
    let _ = sichern();
}

/// Was der Zwischenspeicher über diese Ordner weiß. Fehlt gerade ein Laufwerk, stehen seine Dateien trotzdem da.
pub fn laden(ordner: &[String]) -> Result<Value, String> {
    Ok(json!({ "eintraege": unter(ordner), "laeuft": LAUF.lock().unwrap().is_some() }))
}

pub fn unter(ordner: &[String]) -> Vec<Eintrag> {
    let o: Vec<String> = ordner.iter().map(|x| key(x)).collect();
    mit(|b| b.iter().filter(|(k, _)| o.iter().any(|o| liegt_in(k, o))).map(|(_, e)| e.clone()).collect())
}

/// Angaben zu einer Datei, wie `ff::probe` sie liefert, aber ohne sie zu öffnen: Kennt die Mediathek sie und stimmen Größe und
/// Änderungszeit noch, steht alles schon da. `None` = lieber frisch lesen: unbekannt, geändert, kaputt, aus einer älteren Fassung
/// oder mit Untertitelspuren (deren Einzelheiten stehen nicht im Bestand). Nur für Anzeige und Auswahl, Aufträge lesen selbst.
pub fn bekannt(p: &Path) -> Option<Value> {
    let m = p.metadata().ok()?;
    let pfad = p.to_string_lossy();
    let mut v = mit(|b| b.get(&key(&pfad)).filter(|e| e.f.is_empty() && e.s == m.len() && e.m > 0 && e.m == ms(m.modified())).map(|e| e.i.clone()))?;
    let o = v.as_object_mut()?;
    if o.get("subs")?.as_u64() != Some(0) {
        return None;
    }
    let name = p.file_name()?.to_string_lossy();
    for (k, x) in [("path", json!(pfad)), ("name", json!(name)), ("size", json!(m.len())), ("subs_list", json!([]))] {
        o.insert(k.into(), x);
    }
    crate::gelesen::vollstaendig(&v).then_some(v)
}

pub fn stopp() {
    if let Some(c) = LAUF.lock().unwrap().as_ref() {
        c.cancel();
    }
}

/// Startet das Einlesen im Hintergrund. Ereignisse: "mediathek-lauf" (Stand) und "mediathek-neu" (Einträge und Verschwundenes).
/// `alles` = auch Unverändertes neu lesen. `warten` = erst zurückkommen, wenn alles fertig ist (Tests).
pub fn einlesen(api: &Api, ordner: Vec<String>, alles: bool, warten: bool) -> Result<Value, String> {
    let tools = api.tools()?.clone();
    let ctx = Arc::new(Ctx::default());
    {
        let mut l = LAUF.lock().unwrap();
        if l.is_some() {
            return Err("Die Mediathek wird schon eingelesen.".into());
        }
        *l = Some(ctx.clone());
    }
    let melden = api.melden.clone();
    let arbeit = move || {
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| lauf(&tools, &ctx, &ordner, alles, &melden)));
        let _ = sichern();
        *LAUF.lock().unwrap() = None;
        let mut fertig = r.unwrap_or_else(|_| json!({ "fehler": "Unerwarteter Programmfehler beim Einlesen." }));
        fertig["phase"] = json!("fertig");
        melden("mediathek-lauf", fertig.clone());
        super::bilder::pflege();
        fertig
    };
    if warten {
        return Ok(arbeit());
    }
    std::thread::spawn(arbeit);
    Ok(Value::Null)
}

pub struct Fund {
    pub p: PathBuf,
    pub s: u64,
    pub m: u64,
    pub e: u64,
    pub wolke: bool,
}

/// Alle Dateien unter `wurzel`, die `passt` haben will. In `zu` landen Ordner, die sich nicht lesen ließen: dort gilt nichts als verschwunden.
pub fn suche(ctx: &Ctx, wurzel: &Path, passt: &(dyn Fn(&Path) -> bool + Sync), raus: &mut Vec<Fund>, zu: &mut Vec<String>) {
    // Nur online vorhandene Dateien (OneDrive) nicht anfassen, sonst lädt Windows sie herunter
    const NUR_ONLINE: u32 = 0x0040_0000 | 0x0004_0000 | 0x1000;
    let b = Gang { tief: 20, faeden: 16, links: Links::Nie, halt: &|| ctx.cancelled(), ordner: &|d| !ff::skip_dir(d), datei: passt }.los(wurzel);
    zu.extend(b.zu.iter().map(|d| key(&d.to_string_lossy())));
    raus.extend(b.dateien.into_iter().map(|(p, m)| {
        let (ge, er) = (ms(m.modified()), ms(m.created()));
        Fund { p, s: m.len(), m: ge, e: if er > 0 { ge.min(er) } else { ge }, wolke: m.file_attributes() & NUR_ONLINE != 0 }
    }));
}

/// Zwei Fassungen derselben Aufnahme sind fast genau gleich lang.
fn gleich_lang(a: f64, b: f64) -> bool {
    a > 0.0 && b > 0.0 && (a - b).abs() <= (a * 0.003).max(0.5)
}

fn lauf(tools: &Tools, ctx: &Ctx, ordner: &[String], alles: bool, melden: &Melder) -> Value {
    let t0 = Instant::now();
    melden("mediathek-lauf", json!({ "phase": "suchen", "fertig": 0, "gesamt": 0 }));
    let (mut funde, mut zu, mut fehlend) = (Vec::new(), Vec::new(), Vec::new());
    let mut wirklich = HashSet::new();
    for o in ordner {
        let wurzel = Path::new(o);
        if !wurzel.is_dir() {
            fehlend.push(o.clone());
            continue;
        }
        let ab = funde.len();
        suche(ctx, wurzel, &ff::is_video, &mut funde, &mut zu);
        // Dieselbe Datei über zwei Wege (Unterordner extra gewählt, `subst`-Laufwerk, Verknüpfung) zählt einmal. Sonst sähe sie wie
        // eine Kopie aus, und wer „die Kopie“ wegwirft, verliert das Original.
        let echt = wurzel.canonicalize().unwrap_or_else(|_| wurzel.to_path_buf());
        let neu: Vec<Fund> = funde.drain(ab..).filter(|f| wirklich.insert(key(&echt.join(f.p.strip_prefix(wurzel).unwrap_or(&f.p)).to_string_lossy()))).collect();
        funde.extend(neu);
    }
    let da: HashSet<String> = funde.iter().map(|f| key(&f.p.to_string_lossy())).collect();
    let gesucht = t0.elapsed().as_secs_f64();
    if ctx.cancelled() {
        return json!({ "abgebrochen": true, "gefunden": funde.len(), "neu": 0, "fehlend": fehlend });
    }

    // Vergleich mit dem Zwischenspeicher
    let jetzt = ms(Ok(std::time::SystemTime::now()));
    let da_ordner: Vec<String> = ordner.iter().filter(|o| !fehlend.contains(o)).map(|o| key(o)).collect();
    let (weg, zu_tun) = mit(|b| {
        let weg: Vec<Eintrag> = b.iter().filter(|(k, _)| !da.contains(*k) && da_ordner.iter().any(|o| liegt_in(k, o)) && !zu.iter().any(|z| liegt_in(k, z))).map(|(_, e)| e.clone()).collect();
        let zu_tun: VecDeque<Eintrag> = funde.iter().filter_map(|f| {
            let p = f.p.to_string_lossy().into_owned();
            let alt = b.get(&key(&p));
            if alt.is_some_and(|a| !alles && a.s == f.s && a.m == f.m && !a.k.is_empty() && a.k != "gesperrt" && a.f != "arbeit" && (a.f == "wolke") == f.wolke) {
                return None;
            }
            Some(Eintrag { p, s: f.s, m: f.m, e: f.e, z: alt.map_or(jetzt, |a| a.z), f: if f.wolke { "wolke".into() } else { String::new() }, ..Default::default() })
        }).collect();
        (weg, zu_tun)
    });
    let mut zu_tun = zu_tun;
    zu_tun.make_contiguous().sort_by_key(|e| std::cmp::Reverse(e.m)); // das Neueste zuerst
    let gesamt = zu_tun.len();
    // Bekannte Inhalte: eine umbenannte oder verschobene Datei muss nicht noch einmal untersucht werden
    let bekannt: HashMap<String, Eintrag> = mit(|b| b.values().filter(|e| !e.k.is_empty() && !e.i.is_null()).map(|e| (e.k.clone(), e.clone())).collect());
    // Neues gleich zeigen (Name und Größe), die Angaben kommen nach
    melden("mediathek-neu", json!({ "eintraege": zu_tun, "weg": weg.iter().map(|e| &e.p).collect::<Vec<_>>() }));
    melden("mediathek-lauf", json!({ "phase": "lesen", "fertig": 0, "gesamt": gesamt, "gefunden": funde.len() }));

    let schlange = Mutex::new(zu_tun);
    let raus: Mutex<Vec<Eintrag>> = Mutex::new(Vec::new());
    let (fertig, offen) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let kerne = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(2, 12);
    offen.store(kerne, Ordering::SeqCst);
    std::thread::scope(|s| {
        for _ in 0..kerne {
            s.spawn(|| {
                loop {
                    let Some(mut e) = schlange.lock().unwrap().pop_front() else { break };
                    if ctx.cancelled() {
                        break;
                    }
                    lies(tools, ctx, &mut e, &bekannt);
                    if ctx.cancelled() {
                        break; // halb gelesen: beim nächsten Mal von vorn
                    }
                    raus.lock().unwrap().push(e);
                    fertig.fetch_add(1, Ordering::SeqCst);
                }
                offen.fetch_sub(1, Ordering::SeqCst);
            });
        }
        // Dieser Faden sammelt ein und meldet, damit das Fenster nicht je Datei eine Nachricht bekommt
        let mut gesichert = Instant::now();
        loop {
            let ende = offen.load(Ordering::SeqCst) == 0;
            let neu: Vec<Eintrag> = std::mem::take(&mut *raus.lock().unwrap());
            if !neu.is_empty() {
                let neu = eintragen(neu, &weg);
                melden("mediathek-neu", json!({ "eintraege": neu, "weg": [] }));
                melden("mediathek-lauf", json!({ "phase": "lesen", "fertig": fertig.load(Ordering::SeqCst), "gesamt": gesamt, "gefunden": funde.len() }));
            }
            if ende {
                break;
            }
            if gesichert.elapsed() > Duration::from_secs(15) {
                let _ = sichern();
                gesichert = Instant::now();
            }
            let bis = Instant::now() + Duration::from_millis(if gesamt < 50 { 60 } else { 300 });
            while Instant::now() < bis && offen.load(Ordering::SeqCst) > 0 {
                std::thread::sleep(Duration::from_millis(15)); // am Ende nicht noch eine Pause abwarten
            }
        }
    });
    if !ctx.cancelled() {
        // Verschwundenes erst jetzt vergessen: bis hierher half es beim Wiedererkennen
        mit(|b| weg.iter().for_each(|e| drop(b.remove(&key(&e.p)))));
    }
    json!({ "abgebrochen": ctx.cancelled(), "gefunden": funde.len(), "neu": fertig.load(Ordering::SeqCst), "gesamt": gesamt, "weg": weg.len(), "fehlend": fehlend,
        "gesperrt": zu.len(), "suchen_s": gesucht, "sekunden": t0.elapsed().as_secs_f64() })
}

/// Gelesenes übernehmen. Hat sich der Inhalt geändert, ist es aber dieselbe Aufnahme, wird die alte Kennung mitgenommen.
fn eintragen(neu: Vec<Eintrag>, weg: &[Eintrag]) -> Vec<Eintrag> {
    let stamm = |p: &str| Path::new(&key(p)).with_extension("");
    mit(|b| {
        neu.into_iter().map(|mut e| {
            let k = key(&e.p);
            let vorher = b.get(&k).cloned().or_else(|| weg.iter().find(|w| stamm(&w.p) == stamm(&e.p)).cloned());
            if let Some(v) = vorher.filter(|v| !v.k.is_empty()) {
                if v.k == e.k {
                    e.v = v.v;
                } else if gleich_lang(v.dauer(), e.dauer()) {
                    e.v = std::iter::once(v.k).chain(v.v).take(8).collect();
                    e.z = v.z;
                    if e.a.is_empty() {
                        e.a = v.a;
                    }
                }
            } else if let Some(w) = weg.iter().find(|w| w.k == e.k) {
                e.v = w.v.clone(); // umbenannt oder verschoben
                e.z = w.z;
            }
            b.insert(k, e.clone());
            e
        }).collect()
    })
}

fn lies(tools: &Tools, ctx: &Ctx, e: &mut Eintrag, bekannt: &HashMap<String, Eintrag>) {
    if e.f == "wolke" {
        return;
    }
    let p = PathBuf::from(&e.p);
    if e.s == 0 {
        e.f = if wird_geschrieben(&p) { "arbeit" } else { "leer" }.into();
        e.k = "leer".into();
        return;
    }
    e.a = zeit_aus_name(&p.file_stem().unwrap_or_default().to_string_lossy()).unwrap_or_default();
    match kennung(&p, e.s) {
        Ok(k) => e.k = k,
        Err(x) => {
            e.f = if wird_geschrieben(&p) { "arbeit".into() } else { format!("{}: {x}", e.p) };
            e.k = "gesperrt".into();
            return;
        }
    }
    if let Some(alt) = bekannt.get(&e.k) {
        e.i = alt.i.clone();
        if e.a.is_empty() {
            e.a = alt.a.clone();
        }
        return;
    }
    let tags;
    match ff::probe_tags(tools, Some(ctx), &p).and_then(|x| if x.0.codec.is_empty() { Err(format!("Keine Videospur gefunden: {}", p.display())) } else { Ok(x) }) {
        Ok((info, t)) => {
            tags = t;
            let mut v = serde_json::to_value(&info).unwrap_or_default();
            if let Some(o) = v.as_object_mut() {
                for k in ["path", "name", "size", "subs_list"] {
                    o.remove(k);
                }
            }
            e.i = v;
        }
        Err(x) => {
            e.f = if wird_geschrieben(&p) { "arbeit".into() } else { x };
            return;
        }
    }
    if e.a.is_empty() {
        e.a = zeit_aus_tags(&tags).unwrap_or_default();
    }
}

/// Hat noch jemand die Datei zum Schreiben offen (laufende Aufnahme)?
fn wird_geschrieben(p: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const SHARING_VIOLATION: i32 = 32;
    std::fs::OpenOptions::new().read(true).share_mode(1).open(p).is_err_and(|e| e.raw_os_error() == Some(SHARING_VIOLATION))
}

/// Kennung aus Größe und drei Stichproben (Anfang, Mitte, Ende). FNV-1a von Hand, weil der Hash der Standardbibliothek
/// sich mit einer neuen Rust-Fassung ändern darf und dann alle Notizen verloren wären.
pub fn kennung(p: &Path, groesse: u64) -> std::io::Result<String> {
    const STUECK: u64 = 65536;
    let mut f = std::fs::File::open(p)?;
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut dazu = |b: &[u8]| b.iter().for_each(|x| h = (h ^ *x as u64).wrapping_mul(0x0000_0100_0000_01b3));
    dazu(&groesse.to_le_bytes());
    let stellen = if groesse <= 3 * STUECK { vec![(0, groesse)] } else { vec![(0, STUECK), (groesse / 2 - STUECK / 2, STUECK), (groesse - STUECK, STUECK)] };
    for (wo, n) in stellen {
        let mut b = Vec::with_capacity(n as usize);
        f.seek(SeekFrom::Start(wo))?;
        (&mut f).take(n).read_to_end(&mut b)?;
        dazu(&b);
    }
    Ok(format!("{h:016x}"))
}

/// Aufnahmezeit laut Datei. Kameras ohne gestellte Uhr melden 1904 oder 1970: das zählt nicht.
fn zeit_aus_tags(tags: &Value) -> Option<String> {
    ["com.apple.quicktime.creationdate", "creation_time"].iter().find_map(|k| {
        let t = tags[*k].as_str()?;
        (t.get(..4)?.parse::<u32>().ok()? >= 1990).then(|| t.to_string())
    })
}

/// Datum im Dateinamen, wie es Aufnahmeprogramme schreiben: „Spiel 2026.11.08 - 18.12.34.05“, „2026-11-08 18-12-34“, „VID_20261108_181234“.
/// Ergebnis in Ortszeit ohne Zone: "2026-11-08T18:12:34". Ohne Uhrzeit im Namen "2026-11-08T12:00:00".
pub fn zeit_aus_name(name: &str) -> Option<String> {
    let b = name.as_bytes();
    let zahl = |i: usize, n: usize| -> Option<u32> {
        let s = b.get(i..i + n)?;
        s.iter().all(u8::is_ascii_digit).then(|| s.iter().fold(0, |a, c| a * 10 + (c - b'0') as u32))
    };
    let trenner = |i: usize, erlaubt: &[u8]| usize::from(b.get(i).is_some_and(|c| erlaubt.contains(c)));
    (0..b.len()).filter(|&i| i == 0 || !b[i - 1].is_ascii_digit()).find_map(|i| {
        let j = zahl(i, 4).filter(|j| (1990..2100).contains(j))?;
        let t1 = trenner(i + 4, b"-._ ");
        let m = zahl(i + 4 + t1, 2).filter(|m| (1..=12).contains(m))?;
        let t2 = trenner(i + 6 + t1, b"-._ ");
        let d = zahl(i + 6 + t1 + t2, 2).filter(|d| (1..=31).contains(d))?;
        let mut k = i + 8 + t1 + t2;
        if t1 != t2 || b.get(k).is_some_and(u8::is_ascii_digit) {
            return None;
        }
        let mut zeit = "12:00:00".to_string();
        while k < i + 12 + t1 + t2 && trenner(k, b"-._ T") == 1 {
            k += 1;
        }
        if let Some(h) = zahl(k, 2).filter(|h| *h < 24) {
            let t = trenner(k + 2, b"-._:h");
            if let Some(min) = zahl(k + 2 + t, 2).filter(|x| *x < 60) {
                let s = zahl(k + 4 + t + trenner(k + 4 + t, b"-._:m"), 2).filter(|x| *x < 60).unwrap_or(0);
                zeit = format!("{h:02}:{min:02}:{s:02}");
            }
        }
        Some(format!("{j}-{m:02}-{d:02}T{zeit}"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn datum_im_namen() {
        let z = |n: &str| zeit_aus_name(n).unwrap_or_default();
        assert_eq!(z("Fortnite 2026.11.08 - 18.12.34.05.DVR"), "2026-11-08T18:12:34");
        assert_eq!(z("2026-11-08 18-12-34"), "2026-11-08T18:12:34");
        assert_eq!(z("VID_20261108_181234"), "2026-11-08T18:12:34");
        assert_eq!(z("Rocket League_2026.11.08-18.12_1"), "2026-11-08T18:12:00");
        assert_eq!(z("Urlaub 2026-07-04"), "2026-07-04T12:00:00");
        for n in ["Cyberpunk 2077", "Film 1080p 60", "2026", "120261108", "2026-13-08", "20261108123", "Ü 2026-1108"] {
            assert_eq!(z(n), "", "{n}");
        }
    }

    #[test]
    fn zeit_aus_den_angaben() {
        let z = |t: Value| zeit_aus_tags(&t).unwrap_or_default();
        assert_eq!(z(json!({ "creation_time": "2025-03-01T10:00:00.000000Z" })), "2025-03-01T10:00:00.000000Z");
        // iPhone: die Ortszeit mit Zone zaehlt mehr als die Weltzeit
        assert_eq!(z(json!({ "creation_time": "2025-03-01T10:00:00Z", "com.apple.quicktime.creationdate": "2025-03-01T11:00:00+0100" })), "2025-03-01T11:00:00+0100");
        assert!(z(json!({ "creation_time": "1904-01-01T00:00:00Z" })).is_empty() && z(Value::Null).is_empty());
    }

    #[test]
    fn liegt_im_ordner() {
        assert!(liegt_in(r"d:\clips\a.mp4", r"d:\clips") && liegt_in(r"d:\a.mp4", r"d:\"));
        assert!(!liegt_in(r"d:\clips2\a.mp4", r"d:\clips"));
    }

    #[test]
    fn kennung_haengt_am_inhalt() {
        let d = std::env::temp_dir().join(format!("g2p-kennung-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let mut inhalt = vec![7u8; 400_000];
        std::fs::write(d.join("a.mp4"), &inhalt).unwrap();
        std::fs::write(d.join("b.mp4"), &inhalt).unwrap();
        inhalt[200_000] = 8;
        std::fs::write(d.join("c.mp4"), &inhalt).unwrap();
        let k = |n: &str| kennung(&d.join(n), 400_000).unwrap();
        assert!(k("a.mp4") == k("b.mp4") && k("a.mp4") != k("c.mp4"));
        assert_eq!(k("a.mp4"), "535687f8d6383ab1", "die Kennung darf sich nie ändern, daran hängen Sterne und Notizen");
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Echte Dateien: lesen, umbenennen, ersetzen, löschen, kaputt und leer.
    #[test]
    fn einlesen_und_wiedererkennen() {
        let Some((tools, d, src)) = crate::jobs::tests::clip("mediathek") else { return };
        let ordner = d.join("Clips ü");
        std::fs::create_dir_all(ordner.join("Unter")).unwrap();
        let (a, b) = (ordner.join("Spiel 2026.11.08 - 18.12.34.mkv"), ordner.join(r"Unter\b.mkv"));
        std::fs::rename(&src, &a).unwrap();
        std::fs::write(ordner.join("leer.mp4"), "").unwrap();
        std::fs::write(ordner.join("kaputt.mp4"), "kein Video, nur Text").unwrap();
        let o = [ordner.to_string_lossy().into_owned(), d.join("gibt es nicht").to_string_lossy().into_owned()];
        let melden: Melder = Arc::new(|_, _| {});
        let los = || lauf(&tools, &Ctx::default(), &o, false, &melden);
        let hole = |p: &Path| mit(|x| x.get(&key(&p.to_string_lossy())).cloned());
        let r = los();
        assert!(r["neu"] == 3 && r["fehlend"].as_array().unwrap().len() == 1, "{r}");
        let e = hole(&a).unwrap();
        assert!(e.a == "2026-11-08T18:12:34" && e.i["width"] == 320 && e.f.is_empty(), "{e:?}");
        assert_eq!(hole(&ordner.join("leer.mp4")).unwrap().f, "leer");
        assert!(hole(&ordner.join("kaputt.mp4")).unwrap().f.contains("kaputt.mp4"));
        assert_eq!(los()["neu"], 0, "nichts geändert, nichts gelesen");
        // Bekanntes kommt ohne ffprobe und sieht genauso aus; Geändertes, Kaputtes und Fremdes wird frisch gelesen
        let frisch = ff::probe(&tools, None, &a).unwrap();
        assert_eq!(bekannt(&a), (frisch.subs == 0).then(|| serde_json::to_value(&frisch).unwrap()));
        assert!(bekannt(&ordner.join("kaputt.mp4")).is_none() && bekannt(&ordner.join("leer.mp4")).is_none() && bekannt(&d.join("fremd.mp4")).is_none());
        let zeit = a.metadata().unwrap().modified().unwrap();
        let stelle = |t| std::fs::File::options().write(true).open(&a).unwrap().set_modified(t).unwrap();
        stelle(zeit + Duration::from_secs(5));
        assert!(bekannt(&a).is_none(), "geändert, also neu lesen");
        stelle(zeit);
        assert!(bekannt(&a).is_some());
        // verschoben: dieselbe Kennung
        std::fs::rename(&a, &b).unwrap();
        let r = los();
        assert!(r["neu"] == 1 && r["weg"] == 1 && hole(&a).is_none() && hole(&b).unwrap().k == e.k && hole(&b).unwrap().z == e.z, "{r}");
        // durch eine kleinere Fassung ersetzt (andere Endung): neue Kennung, die alte bleibt bekannt
        let c = b.with_extension("avi");
        let mut x = ff::cmd(&tools.ffmpeg);
        x.args(["-v", "error", "-i"]).arg(&b).args(["-c:v", "mpeg4", "-q:v", "20"]).arg(&c);
        ff::run(None, x).unwrap();
        std::fs::remove_file(&b).unwrap();
        los();
        let n = hole(&c).unwrap();
        assert!(n.k != e.k && n.v == [e.k.clone()], "{n:?}");
        // Unterordner extra gewählt und ein zweiter Weg zum selben Ordner: jede Datei nur einmal
        let zwei = [o[0].clone(), ordner.join("Unter").to_string_lossy().into_owned(), format!(r"{}\.\Unter\..", o[0])];
        assert_eq!(lauf(&tools, &Ctx::default(), &zwei, false, &melden)["gefunden"], 3);
        // Abbruch vergisst nichts
        let ab = Ctx::default();
        ab.cancel();
        assert_eq!(lauf(&tools, &ab, &o, true, &melden)["abgebrochen"], true);
        assert!(hole(&c).is_some());
        // Laufwerk weg: die Einträge bleiben
        std::fs::rename(&ordner, d.join("woanders")).unwrap();
        los();
        assert!(hole(&c).is_some());
        std::fs::remove_dir_all(d).unwrap();
    }
}
