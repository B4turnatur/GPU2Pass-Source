// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Ersetzte Originale: Buch darueber, was wohin kam, Sicherungsordner statt Papierkorb und Zurueckholen.
//! Endgueltig geloescht wird hier nie etwas.
use crate::ff::Ctx;
use crate::jobs::{finish_file, with_stem_suffix};
use crate::{ff, mediathek, watch, win};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// Name des Ordners neben dem Original, wenn kein eigener gewaehlt ist. Dateisuche und Ueberwachung lassen ihn aus.
pub const ORDNER: &str = "GPU2Pass-Originale";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Eintrag {
    /// Zeitpunkt in Millisekunden, zugleich die Kennung
    pub t: u64,
    pub original: PathBuf,
    pub neu: PathBuf,
    pub bytes: u64,
    pub neu_bytes: u64,
    /// „papierkorb“ | „gesichert“ | „geloescht“
    pub wie: String,
    /// bei „gesichert“: wo es liegt
    pub ablage: Option<PathBuf>,
}

/// Sicherungsordner: None = Papierkorb, leerer Pfad = Ordner neben dem Original.
static SICHERN: Mutex<Option<PathBuf>> = Mutex::new(None);
static BUCH: Mutex<()> = Mutex::new(());

pub fn sichern_in(ordner: Option<PathBuf>) {
    *SICHERN.lock().unwrap() = ordner;
}

/// Wohin das Original kommen soll, wenn der Nutzer es behalten will.
pub fn ablage(orig: &Path) -> Option<PathBuf> {
    let d = SICHERN.lock().unwrap().clone()?;
    Some(if d.as_os_str().is_empty() { orig.parent()?.join(ORDNER) } else { d })
}

fn jetzt() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn buch() -> Option<PathBuf> {
    ff::data_dir().map(|d| d.join("originale.json"))
}

fn lies(p: &Path) -> Vec<Eintrag> {
    std::fs::read(p).ok().and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default()
}

fn schreib(p: &Path, l: &[Eintrag]) -> Result<(), String> {
    let tmp = p.with_extension("neu");
    std::fs::write(&tmp, serde_json::to_vec(l).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    finish_file(&tmp, p)
}

/// Nach dem Ersetzen eintragen (hoechstens 2000, die aeltesten fallen heraus). Scheitert das, ist das Ersetzen trotzdem gut.
pub fn merke(original: &Path, neu: &Path, bytes: u64, wie: &str, ablage: Option<PathBuf>) {
    if cfg!(test) {
        return; // Tests schreiben nicht ins Buch des Nutzers
    }
    let _sperre = BUCH.lock().unwrap();
    let Some(p) = buch() else { return };
    let mut l = lies(&p);
    l.push(Eintrag { t: jetzt(), original: original.into(), neu: neu.into(), bytes, neu_bytes: neu.metadata().map_or(0, |m| m.len()), wie: wie.into(), ablage });
    let zuviel = l.len().saturating_sub(2000);
    l.drain(..zuviel);
    let _ = schreib(&p, &l);
}

/// Original in den Sicherungsordner, neue Datei an seinen Platz. Klappt der zweite Schritt nicht, kommt das Original zurueck.
pub fn ersetze_mit_sicherung(orig: &Path, new: &Path, target: &Path, dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("der Sicherungsordner {} lässt sich nicht anlegen ({e})", dir.display()))?;
    let name = dir.join(orig.file_name().ok_or("das Original hat keinen Namen")?);
    let ab = std::iter::once(name.clone()).chain((2..1000).map(|n| with_stem_suffix(&name, &format!(" ({n})")))).find(|p| !p.exists()).ok_or("im Sicherungsordner ist kein Name mehr frei")?;
    watch::own(&ab);
    if let Err(e) = std::fs::rename(orig, &ab) {
        // Anderes Laufwerk: Umbenennen geht dort nicht. Kopieren und loeschen waere ein endgueltiges Loeschen, das macht GPU2Pass nicht von selbst
        const ANDERES_LAUFWERK: i32 = 17;
        return Err(if e.raw_os_error() == Some(ANDERES_LAUFWERK) { "der Sicherungsordner liegt auf einem anderen Laufwerk, das geht nur auf demselben".into() } else { format!("das Original ist gesperrt oder schreibgeschützt ({e})") });
    }
    let r = if target.exists() { Err(format!("{} gibt es schon", target.display())) } else { finish_file(new, target) };
    if let Err(why) = r {
        return Err(match finish_file(&ab, orig) {
            Ok(()) => {
                watch::own_done(orig);
                why
            }
            Err(e) => format!("{why} – das Original liegt jetzt unter {} ({e})", ab.display()),
        });
    }
    watch::own_done(&ab);
    watch::own_done(target);
    Ok(ab)
}

/// Wo das Original nach `beiseite` ist.
pub enum Weg {
    /// Papierkorb oder Sicherungsordner, mit fertigem Satz
    Papierkorb(String),
    Ordner(PathBuf),
    /// endgueltig weg, nur wenn der Nutzer das fuer diesen Ordner ausdruecklich eingeschaltet hat
    Geloescht,
}

/// Legt das Original weg, ohne dass `neu` seinen Platz bekommt. `nach`: „papierkorb“, „loeschen“ oder ein Ordner. Ueberschreibt nie etwas.
pub fn beiseite(ctx: &Ctx, orig: &Path, neu: &Path, nach: &str, stand: &dyn Fn(f64)) -> Result<Weg, String> {
    let bytes = orig.metadata().map_or(0, |m| m.len());
    if nach == "loeschen" {
        loesche(orig, neu)?;
        merke(orig, neu, bytes, "geloescht", None);
        return Ok(Weg::Geloescht);
    }
    if nach != "papierkorb" {
        return mediathek::verschiebe(ctx, orig, Path::new(nach), stand).map(Weg::Ordner);
    }
    if let Some(dir) = ablage(orig) {
        let ab = mediathek::verschiebe(ctx, orig, &dir, stand)?;
        merke(orig, neu, bytes, "gesichert", Some(ab));
        return Ok(Weg::Papierkorb("Das Original liegt jetzt im Sicherungsordner.".into()));
    }
    mediathek::weglegen(orig)?;
    merke(orig, neu, bytes, "papierkorb", None);
    Ok(Weg::Papierkorb("Das Original liegt jetzt im Papierkorb.".into()))
}

/// Original endgueltig loeschen. Vorher muss das Ergebnis wirklich auf dem Datentraeger liegen (Stromausfall), sonst bleibt es.
fn loesche(orig: &Path, neu: &Path) -> Result<(), String> {
    if orig.metadata().is_ok_and(|m| m.permissions().readonly()) {
        return Err("es ist schreibgeschützt".into());
    }
    if neu.metadata().map_or(0, |m| m.len()) == 0 {
        return Err("das Ergebnis fehlt oder ist leer".into());
    }
    std::fs::File::options().write(true).open(neu).and_then(|f| f.sync_all()).map_err(|e| format!("das Ergebnis ist gesperrt oder nicht sicher gespeichert ({e})"))?;
    let mut letzter = None;
    for n in 0..6 {
        if n > 0 {
            std::thread::sleep(std::time::Duration::from_millis(250)); // Virenscanner und Vorschaubilder halten Dateien kurz fest
        }
        match std::fs::remove_file(orig) {
            Ok(()) => return Ok(()),
            Err(e) => letzter = Some(e),
        }
    }
    Err(format!("es ließ sich nicht löschen ({})", letzter.unwrap()))
}

/// Ein Eintrag im Papierkorb: woher, wie gross, wann, und unter welchem Namen die Daten dort liegen.
#[derive(Debug, PartialEq)]
struct Korb {
    original: PathBuf,
    bytes: u64,
    t: u64,
    daten: PathBuf,
}

/// Inhalt einer `$I…`-Datei: Fassung, Groesse, Zeit (100 ns seit 1601), Laenge des Namens, Name in UTF-16. Vor Windows 10 fest 260 Zeichen.
fn lies_korb(b: &[u8]) -> Option<(PathBuf, u64, u64)> {
    let zahl = |a: usize| b.get(a..a + 8).map(|x| u64::from_le_bytes(x.try_into().unwrap()));
    let name = match zahl(0)? {
        2 => b.get(28..)?,
        1 => b.get(24..)?,
        _ => return None,
    };
    let w: Vec<u16> = name.chunks_exact(2).map(|x| u16::from_le_bytes([x[0], x[1]])).take_while(|c| *c != 0).collect();
    Some((String::from_utf16(&w).ok()?.into(), zahl(8)?, (zahl(16)? / 10_000).saturating_sub(11_644_473_600_000)))
}

/// Papierkoerbe der Laufwerke dieser Dateien. Die der anderen Nutzer sind nicht lesbar und fallen von selbst weg.
fn koerbe(l: &[Eintrag]) -> Vec<Korb> {
    let mut wurzeln: Vec<PathBuf> = l.iter().filter_map(|e| e.original.ancestors().last().map(|p| p.join("$Recycle.Bin"))).collect();
    wurzeln.sort();
    wurzeln.dedup();
    let mut out = Vec::new();
    for konto in wurzeln.iter().flat_map(|w| std::fs::read_dir(w).into_iter().flatten().flatten()) {
        for f in std::fs::read_dir(konto.path()).into_iter().flatten().flatten() {
            let n = f.file_name().to_string_lossy().into_owned();
            let Some(rest) = n.strip_prefix("$I") else { continue };
            let daten = f.path().with_file_name(format!("$R{rest}"));
            if let Some((original, bytes, t)) = std::fs::read(f.path()).ok().and_then(|b| lies_korb(&b)).filter(|_| daten.is_file()) {
                out.push(Korb { original, bytes, t, daten });
            }
        }
    }
    out
}

/// Gehoert der Papierkorbeintrag zu diesem Ersetzen? Gleicher Pfad und gleiche Groesse, zeitlich passend.
fn gehoert(e: &Eintrag, k: &Korb) -> bool {
    k.bytes == e.bytes && k.t <= e.t + 5_000 && e.t <= k.t + 120_000 && k.original.to_string_lossy().eq_ignore_ascii_case(&e.original.to_string_lossy())
}

fn finde<'a>(e: &Eintrag, k: &'a [Korb]) -> Option<&'a Korb> {
    k.iter().filter(|k| gehoert(e, k)).max_by_key(|k| k.t)
}

/// Fuer die Uebersicht, neueste zuerst: { …Eintrag, da: „papierkorb“ | „gesichert“ | „weg“ | „geloescht“ }
pub fn liste() -> Value {
    let l = buch().map(|p| lies(&p)).unwrap_or_default();
    let k = koerbe(&l);
    json!(l.iter().rev().map(|e| {
        let da = match e.wie.as_str() {
            "gesichert" if e.ablage.as_ref().is_some_and(|p| p.is_file()) => "gesichert",
            "papierkorb" if finde(e, &k).is_some() => "papierkorb",
            "geloescht" => "geloescht",
            _ => "weg",
        };
        let mut v = json!(e);
        v["da"] = json!(da);
        v["neu_da"] = json!(e.neu.is_file());
        v
    }).collect::<Vec<_>>())
}

/// Freier Name fuer das Zurueckgeholte: der alte, sonst „Film (Original).mp4“.
fn platz(orig: &Path) -> Result<PathBuf, String> {
    let zusatz = |n: u32| if n == 1 { " (Original)".to_string() } else { format!(" (Original {n})") };
    std::iter::once(orig.to_path_buf()).chain((1..100).map(|n| with_stem_suffix(orig, &zusatz(n)))).find(|p| !p.exists()).ok_or_else(|| "dort ist kein Name mehr frei".into())
}

/// Original neben die neue Datei zuruecklegen. Die neue bleibt.
pub fn zurueck(t: u64) -> Result<Value, String> {
    let _sperre = BUCH.lock().unwrap();
    let p = buch().ok_or("Das Buch der Originale fehlt.")?;
    let mut l = lies(&p);
    let i = l.iter().position(|e| e.t == t).ok_or("Dieser Eintrag ist unbekannt.")?;
    let e = l[i].clone();
    let nach = platz(&e.original)?;
    if let Some(dir) = nach.parent() {
        std::fs::create_dir_all(dir).map_err(|x| format!("{}: {x}", dir.display()))?;
    }
    watch::own(&nach);
    let k = koerbe(std::slice::from_ref(&e));
    let von = match (&e.ablage, finde(&e, &k)) {
        (Some(a), _) if a.is_file() => a.clone(),
        (None, Some(k)) => k.daten.clone(),
        _ => return Err("Das Original ist nicht mehr da. Der Papierkorb wurde wohl geleert.".into()),
    };
    std::fs::rename(&von, &nach).map_err(|x| format!("{}: {x}", nach.display()))?;
    if e.ablage.is_none() {
        // Der Eintrag ohne Daten waere im Papierkorb nur ein Geist
        let n = von.file_name().unwrap().to_string_lossy().replacen("$R", "$I", 1);
        let _ = std::fs::remove_file(von.with_file_name(n));
    }
    if let Some(d) = von.parent().filter(|d| d.file_name().is_some_and(|n| n == ORDNER)) {
        let _ = std::fs::remove_dir(d); // geht nur, wenn er jetzt leer ist
    }
    watch::own_done(&nach);
    l.remove(i);
    schreib(&p, &l)?;
    Ok(json!(nach))
}

/// Gesicherte Originale in den Papierkorb legen, auf Knopfdruck. Gibt es dort keinen, bleibt die Datei, wo sie ist.
pub fn wegraeumen(welche: &[u64]) -> Result<Value, String> {
    let _sperre = BUCH.lock().unwrap();
    let p = buch().ok_or("Das Buch der Originale fehlt.")?;
    let mut l = lies(&p);
    let (mut n, mut bytes, mut fehler) = (0, 0, String::new());
    for e in l.iter_mut().filter(|e| welche.contains(&e.t) && e.wie == "gesichert") {
        let Some(a) = e.ablage.clone().filter(|a| a.is_file()) else { continue };
        match in_papierkorb(&a) {
            Ok(()) => {
                n += 1;
                bytes += e.bytes;
                // ab jetzt zaehlt der Ort im Papierkorb, dort steht der Name aus dem Sicherungsordner
                (e.original, e.wie, e.ablage, e.t) = (a, "papierkorb".into(), None, jetzt() + n);
            }
            Err(x) => fehler = x,
        }
    }
    schreib(&p, &l)?;
    if n == 0 && !fehler.is_empty() { Err(fehler) } else { Ok(json!({ "n": n, "bytes": bytes, "fehler": fehler })) }
}

/// Papierkorb, aber nur einer, der die Datei wirklich behaelt: eine zweite Verknuepfung haelt sie so lange fest (wie jobs::replace_original).
fn in_papierkorb(p: &Path) -> Result<(), String> {
    let halt = with_stem_suffix(p, &format!(".sicherung-{}", std::process::id()));
    watch::own(&halt);
    std::fs::hard_link(p, &halt).map_err(|_| "Auf diesem Laufwerk lässt sich nicht sicherstellen, dass die Datei im Papierkorb landet.".to_string())?;
    let namen = win::link_count(&halt);
    let r = ff::to_trash(p);
    if r.is_err() || p.exists() || namen.is_none() || win::link_count(&halt) != namen {
        if p.exists() {
            let _ = std::fs::remove_file(&halt);
        } else {
            std::fs::rename(&halt, p).map_err(|e| format!("{} heißt jetzt {} ({e})", p.display(), halt.display()))?;
        }
        return Err(r.err().unwrap_or_else(|| "Hier gibt es keinen Papierkorb, die Datei bleibt im Sicherungsordner.".into()));
    }
    let _ = std::fs::remove_file(&halt);
    Ok(())
}

/// Eintraege vergessen (nur das Buch, keine Dateien).
pub fn vergiss(welche: &[u64]) -> Result<Value, String> {
    let _sperre = BUCH.lock().unwrap();
    let p = buch().ok_or("Das Buch der Originale fehlt.")?;
    let l: Vec<Eintrag> = lies(&p).into_iter().filter(|e| !welche.contains(&e.t)).collect();
    schreib(&p, &l).map(|_| Value::Null)
}

/// Liegt der Pfad in einem Sicherungsordner von GPU2Pass?
pub fn in_ablage(p: &Path) -> bool {
    p.components().any(|c| c.as_os_str().eq_ignore_ascii_case(ORDNER)) || SICHERN.lock().unwrap().as_ref().is_some_and(|d| !d.as_os_str().is_empty() && p.starts_with(d) && p != d.as_path())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn papierkorb_eintrag_lesen() {
        let pfad = "D:\\Clips\\Übung.mp4";
        let mut b = Vec::new();
        b.extend(2u64.to_le_bytes());
        b.extend(1234u64.to_le_bytes());
        b.extend(((1_800_000_000_000u64 + 11_644_473_600_000) * 10_000).to_le_bytes());
        b.extend((pfad.encode_utf16().count() as u32 + 1).to_le_bytes());
        pfad.encode_utf16().chain([0]).for_each(|c| b.extend(c.to_le_bytes()));
        assert_eq!(lies_korb(&b), Some((pfad.into(), 1234, 1_800_000_000_000)));
        assert_eq!(lies_korb(&b[..20]), None);
        assert_eq!(lies_korb(&[9; 40]), None);
        let e = Eintrag { t: 1_800_000_001_000, original: "d:\\clips\\übung.mp4".replace('ü', "Ü").into(), neu: "x".into(), bytes: 1234, neu_bytes: 0, wie: "papierkorb".into(), ablage: None };
        let k = Korb { original: pfad.into(), bytes: 1234, t: 1_800_000_000_000, daten: "r".into() };
        assert!(gehoert(&e, &k));
        assert!(!gehoert(&Eintrag { bytes: 1, ..e.clone() }, &k) && !gehoert(&Eintrag { t: e.t + 900_000, ..e }, &k));
    }

    #[test]
    fn sichern_statt_papierkorb() {
        let d = std::env::temp_dir().join(format!("g2p-sichern-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let (o, n) = (d.join("a.mp4"), d.join("a.g2p-neu.mkv"));
        for k in 0..2 {
            std::fs::write(&o, format!("alt{k}")).unwrap();
            std::fs::write(&n, "neu").unwrap();
            let _ = std::fs::remove_file(d.join("a.mkv"));
            ersetze_mit_sicherung(&o, &n, &d.join("a.mkv"), &d.join(ORDNER)).unwrap();
        }
        let lies = |p: &str| std::fs::read_to_string(d.join(p)).unwrap();
        assert_eq!((lies("a.mkv"), lies("GPU2Pass-Originale/a.mp4"), lies("GPU2Pass-Originale/a (2).mp4")), ("neu".into(), "alt0".into(), "alt1".into()), "ein zweites überschreibt das erste nicht");
        assert!(!o.exists() && in_ablage(&d.join(ORDNER).join("a.mp4")) && !in_ablage(&o));
        // Ziel belegt: das Original kommt zurück
        std::fs::write(&o, "alt").unwrap();
        std::fs::write(&n, "neu").unwrap();
        assert!(ersetze_mit_sicherung(&o, &n, &d.join("a.mkv"), &d.join(ORDNER)).is_err());
        assert_eq!((lies("a.mp4"), n.exists()), ("alt".into(), true));
        assert_eq!(platz(&o).unwrap(), d.join("a (Original).mp4"));
        std::fs::remove_dir_all(d).unwrap();
    }
}
