// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Dateien verschieben, kopieren, umbenennen und in den Papierkorb legen – und jeden dieser Schritte zurücknehmen.
//! Grundsätze: Vorhandenes wird nie überschrieben. Gelöscht wird nur nach einer geprüften Kopie auf ein anderes Laufwerk.
//! In den Papierkorb kommt nur, was Windows dort auch wirklich ablegt.

use super::{ablage, bestand, ms, text};
use crate::ff::{self, Ctx, CANCELLED};
use crate::jobs::with_stem_suffix;
use crate::media::write_text;
use crate::module::Api;
use crate::{watch, win};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::hash::Hasher;
use std::io::{Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

#[link(name = "kernel32")]
extern "system" {
    fn MoveFileExW(von: *const u16, nach: *const u16, flags: u32) -> i32;
    fn GetDiskFreeSpaceExW(dir: *const u16, free: *mut u64, total: *mut u64, total_free: *mut u64) -> i32;
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
struct Paar {
    von: String,
    nach: String,
}

/// Ein Schritt, der sich zurücknehmen lässt.
#[derive(Clone, Serialize, Deserialize, Debug)]
struct Schritt {
    id: String,
    t: u64,
    /// "verschieben" (auch umbenennen) | "kopieren" | "papierkorb"
    art: String,
    titel: String,
    paare: Vec<Paar>,
    /// dabei neu angelegte Ordner, der tiefste zuletzt
    #[serde(default)]
    ordner: Vec<String>,
}

static LAUF: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);
const GIBT_ES: &str = "Dort gibt es schon eine Datei mit diesem Namen.";

pub fn ende() {
    if let Some(c) = LAUF.lock().unwrap().as_ref() {
        c.cancel();
    }
}

fn pfade(l: &Value) -> Vec<Paar> {
    serde_json::from_value(l.clone()).unwrap_or_default()
}

/// Für Windows-Aufrufe: mit Null am Ende, lange Pfade in der Schreibweise, die Windows dafür verlangt.
fn w(p: &Path) -> Vec<u16> {
    let s = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    let t = s.to_string_lossy();
    let mut v: Vec<u16> = if t.len() < 240 || t.starts_with(r"\\?\") {
        s.as_os_str().encode_wide().collect()
    } else if let Some(netz) = t.strip_prefix(r"\\") {
        format!(r"\\?\UNC\{netz}").encode_utf16().collect()
    } else {
        format!(r"\\?\{t}").encode_utf16().collect()
    };
    v.push(0);
    v
}

// --------------------------------------------------------------------------- Laufwerke

/// Freier und ganzer Platz je Laufwerk; ohne Zahlen, wenn es gerade fehlt.
pub fn laufwerke(pfade: &[String]) -> Value {
    json!(pfade.iter().map(|p| {
        let (mut frei, mut gesamt, mut alle) = (0u64, 0u64, 0u64);
        let mut v = std::ffi::OsString::from(p);
        v.push("\\");
        let v = win::wide(&v);
        // SAFETY: `v` endet mit einer Null, die drei Zahlen leben bis nach dem Aufruf.
        let da = unsafe { GetDiskFreeSpaceExW(v.as_ptr(), &mut frei, &mut gesamt, &mut alle) } != 0;
        if da { json!({ "pfad": p, "da": true, "frei": frei, "gesamt": gesamt }) } else { json!({ "pfad": p, "da": false }) }
    }).collect::<Vec<_>>())
}

// --------------------------------------------------------------------------- Prüfen

/// Was Windows als Namen nicht nimmt.
fn name_fehler(p: &Path) -> Option<&'static str> {
    if !p.is_absolute() {
        return Some("Das Ziel ist kein vollständiger Pfad.");
    }
    for c in p.components() {
        let std::path::Component::Normal(n) = c else {
            if matches!(c, std::path::Component::ParentDir | std::path::Component::CurDir) {
                return Some("Dieser Name ist unter Windows nicht erlaubt.");
            }
            continue;
        };
        let n = n.to_string_lossy();
        let stamm = n.split('.').next().unwrap_or_default().trim_end().to_lowercase();
        let geraet = ["con", "prn", "aux", "nul"].contains(&stamm.as_str()) || stamm.len() == 4 && (stamm.starts_with("com") || stamm.starts_with("lpt")) && stamm.ends_with(|c: char| c.is_ascii_digit());
        if n.encode_utf16().count() > 250 {
            return Some("Der Name ist zu lang.");
        }
        if geraet || n.ends_with([' ', '.']) || n.chars().any(|c| c < ' ' || r#"<>:"/\|?*"#.contains(c)) {
            return Some("Dieser Name ist unter Windows nicht erlaubt.");
        }
    }
    p.file_stem().filter(|s| !s.to_string_lossy().trim().is_empty()).is_none().then_some("Der Name ist leer.")
}

/// Untertitel, die zum Video gehören: gleicher Name, höchstens ein Sprachkürzel dazwischen.
fn begleiter(p: &Paar, inhalt: &[PathBuf]) -> Vec<Paar> {
    let (von, nach) = (Path::new(&p.von), Path::new(&p.nach));
    let (Some(stamm), Some(neu)) = (von.file_stem().map(|s| s.to_string_lossy().to_lowercase()), nach.file_stem().map(|s| s.to_string_lossy().into_owned())) else { return Vec::new() };
    inhalt.iter().filter_map(|f| {
        let name = f.file_name()?.to_string_lossy().into_owned();
        let rest = name.to_lowercase().strip_prefix(&stamm)?.strip_prefix('.')?.to_string();
        let teile: Vec<&str> = rest.split('.').collect();
        let endung = ["srt", "ass", "ssa", "vtt", "sub", "idx"].contains(teile.last()?);
        let kurz = teile.len() == 1 || teile.len() == 2 && (2..=3).contains(&teile[0].len()) && teile[0].bytes().all(|b| b.is_ascii_alphabetic());
        (endung && kurz).then(|| Paar { von: f.to_string_lossy().into_owned(), nach: nach.with_file_name(format!("{neu}{}", &name[name.len() - rest.len() - 1..])).to_string_lossy().into_owned() })
    }).collect()
}

/// Reihenfolge, in der nichts im Weg ist: Wird aus 1 die 2 und aus 2 die 3, kommt die 2 zuerst. Zurück bleibt, was im Kreis tauscht.
fn reihenfolge(paare: Vec<Paar>) -> (Vec<Paar>, Vec<Paar>) {
    let mut belegt: HashMap<String, usize> = HashMap::new();
    paare.iter().for_each(|p| *belegt.entry(bestand::key(&p.von)).or_default() += 1);
    let (mut raus, mut rest) = (Vec::new(), paare);
    loop {
        let vorher = raus.len();
        let mut spaeter = Vec::new();
        for p in rest {
            let (von, nach) = (bestand::key(&p.von), bestand::key(&p.nach));
            if von != nach && belegt.contains_key(&nach) {
                spaeter.push(p);
            } else {
                belegt.remove(&von);
                raus.push(p);
            }
        }
        rest = spaeter;
        if rest.is_empty() || raus.len() == vorher {
            return (raus, rest);
        }
    }
}

/// `{"art": "verschieben" | "kopieren", "paare": [{von, nach}]}` → je Paar ein `fehler` (leer = geht) und was mitkommt.
pub fn pruefe(a: &Value) -> Result<Value, String> {
    let (paare, kopie) = (pfade(&a["paare"]), text(a, "art") == "kopieren");
    let quellen: HashSet<String> = paare.iter().map(|p| bestand::key(&p.von)).collect();
    let mut ziele: HashMap<String, usize> = HashMap::new();
    paare.iter().for_each(|p| *ziele.entry(bestand::key(&p.nach)).or_default() += 1);
    let kreis: HashSet<String> = if kopie { HashSet::new() } else { reihenfolge(paare.clone()).1.into_iter().map(|p| bestand::key(&p.von)).collect() };
    let mut inhalt: HashMap<PathBuf, Vec<PathBuf>> = HashMap::new();
    let mut braucht: HashMap<String, u64> = HashMap::new();
    let raus: Vec<Value> = paare.iter().map(|p| {
        let (von, nach, vk, nk) = (Path::new(&p.von), Path::new(&p.nach), bestand::key(&p.von), bestand::key(&p.nach));
        let gleich = !kopie && p.von == p.nach; // eine Kopie braucht immer einen eigenen Namen
        let weicht = !kopie && quellen.contains(&nk);
        let fehler = if gleich {
            ""
        } else if !von.is_file() {
            "Die Datei ist nicht mehr da."
        } else if let Some(f) = name_fehler(nach) {
            f
        } else if ziele[&nk] > 1 {
            "Zwei Dateien bekämen denselben Namen."
        } else if kreis.contains(&vk) {
            "Die Namen würden im Kreis getauscht."
        } else if (kopie || vk != nk) && nach.exists() && !weicht {
            GIBT_ES
        } else {
            ""
        };
        if fehler.is_empty() && !gleich && (kopie || laufwerk(von) != laufwerk(nach)) {
            *braucht.entry(laufwerk(nach)).or_default() += von.metadata().map_or(0, |m| m.len());
        }
        let dazu = if fehler.is_empty() && !gleich {
            let dir = von.parent().unwrap_or(von).to_path_buf();
            let l = inhalt.entry(dir.clone()).or_insert_with(|| std::fs::read_dir(&dir).map(|rd| rd.flatten().map(|e| e.path()).filter(|p| !ff::is_video(p)).collect()).unwrap_or_default());
            begleiter(p, l).into_iter().filter(|d| !Path::new(&d.nach).exists()).collect()
        } else {
            Vec::new()
        };
        json!({ "von": p.von, "nach": p.nach, "fehler": fehler, "gleich": gleich, "dazu": dazu })
    }).collect();
    let voll = braucht.iter().find_map(|(l, n)| {
        let frei = win::free_space(Path::new(&format!("{l}\\"))).ok()?;
        (*n > frei).then(|| json!({ "laufwerk": l, "braucht": n, "frei": frei }))
    });
    Ok(json!({ "paare": raus, "voll": voll }))
}

/// "d:" oder "\\server\freigabe", klein geschrieben.
fn laufwerk(p: &Path) -> String {
    let t = bestand::key(&p.to_string_lossy());
    if t.starts_with(r"\\") { t.split('\\').take(4).collect::<Vec<_>>().join("\\") } else { t.chars().take(2).collect() }
}

// --------------------------------------------------------------------------- Bewegen

fn klartext(e: &std::io::Error) -> String {
    match e.raw_os_error() {
        Some(32 | 33) => "Die Datei wird gerade von einem anderen Programm benutzt.".into(),
        Some(5 | 19) => "Kein Schreibrecht: Ordner oder Datei sind geschützt.".into(),
        Some(80 | 183) => GIBT_ES.into(),
        Some(112 | 39) => "Der Datenträger ist voll.".into(),
        Some(2 | 3) => "Die Datei ist nicht mehr da.".into(),
        _ => e.to_string(),
    }
}

/// Umbenennen auf demselben Laufwerk. Gibt es das Ziel schon, schlägt es fehl (anders als `std::fs::rename`).
fn umbenennen(von: &Path, nach: &Path) -> std::io::Result<()> {
    let (a, b) = (w(von), w(nach));
    let start = Instant::now();
    loop {
        // SAFETY: beide Texte enden mit einer Null und leben bis nach dem Aufruf.
        if unsafe { MoveFileExW(a.as_ptr(), b.as_ptr(), 0) } != 0 {
            return Ok(());
        }
        let e = std::io::Error::last_os_error();
        // Virenscanner und der eben geschlossene Abspieler halten Dateien noch kurz fest
        if !matches!(e.raw_os_error(), Some(32 | 33)) || start.elapsed() > Duration::from_secs(3) {
            return Err(e);
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

/// Fehlende Ordner anlegen und merken, damit „Rückgängig“ sie wieder wegnehmen kann.
fn ordner_anlegen(dir: &Path, neu: &mut Vec<String>) -> Result<(), String> {
    let fehlen: Vec<&Path> = dir.ancestors().take_while(|p| !p.is_dir()).collect();
    for p in fehlen.into_iter().rev() {
        std::fs::create_dir(p).map_err(|e| format!("Der Ordner {} lässt sich nicht anlegen: {}", p.display(), klartext(&e)))?;
        neu.push(p.to_string_lossy().into_owned());
    }
    Ok(())
}

/// Kopie über eine Zwischendatei, danach zurückgelesen und verglichen. Erst dann bekommt sie ihren Namen.
fn kopiere(ctx: &Ctx, von: &Path, nach: &Path, stand: &mut dyn FnMut(u64)) -> Result<(), String> {
    let meta = von.metadata().map_err(|e| klartext(&e))?;
    let tmp = with_stem_suffix(nach, &format!(".{}.unfertig", std::process::id()));
    let mut lauf = || -> Result<(), String> {
        let fehler = |e: std::io::Error| klartext(&e);
        let mut q = std::fs::File::open(von).map_err(fehler)?;
        let mut z = std::fs::File::create_new(&tmp).map_err(fehler)?;
        let mut puffer = vec![0u8; 4 << 20];
        let mut summe = |f: &mut std::fs::File, mut ziel: Option<&mut std::fs::File>, stand: &mut dyn FnMut(u64)| -> Result<(u64, u64), String> {
            let (mut h, mut n) = (std::collections::hash_map::DefaultHasher::new(), 0u64);
            loop {
                if ctx.cancelled() {
                    return Err(CANCELLED.into());
                }
                let k = f.read(&mut puffer).map_err(|e| klartext(&e))?;
                if k == 0 {
                    return Ok((h.finish(), n));
                }
                h.write(&puffer[..k]);
                n += k as u64;
                if let Some(z) = ziel.as_mut() {
                    z.write_all(&puffer[..k]).map_err(|e| klartext(&e))?;
                }
                stand(k as u64 / 2); // Schreiben und Zurücklesen zählen je zur Hälfte
            }
        };
        let hin = summe(&mut q, Some(&mut z), stand)?;
        let zeiten = std::fs::FileTimes::new().set_modified(meta.modified().map_err(fehler)?);
        let zeiten = match meta.created() {
            Ok(t) => std::os::windows::fs::FileTimesExt::set_created(zeiten, t),
            Err(_) => zeiten,
        };
        z.set_times(zeiten).map_err(fehler)?;
        z.sync_all().map_err(fehler)?;
        drop(z);
        let her = summe(&mut std::fs::File::open(&tmp).map_err(fehler)?, None, stand)?;
        let danach = von.metadata().map_err(fehler)?;
        if hin != her || hin.1 != danach.len() || danach.modified().ok() != meta.modified().ok() {
            return Err("Die Kopie stimmt nicht mit dem Original überein. Das Original bleibt, wo es ist.".into());
        }
        umbenennen(&tmp, nach).map_err(fehler)
    };
    lauf().inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

fn bewege(ctx: &Ctx, p: &Paar, kopie: bool, ordner: &mut Vec<String>, stand: &mut dyn FnMut(u64)) -> Result<(), String> {
    let (von, nach) = (Path::new(&p.von), Path::new(&p.nach));
    if bestand::key(&p.von) != bestand::key(&p.nach) && nach.exists() {
        return Err(GIBT_ES.into());
    }
    ordner_anlegen(nach.parent().ok_or("Das Ziel hat keinen Ordner.")?, ordner)?;
    watch::own(nach); // ein überwachter Ordner soll sie nicht für eine neue Aufnahme halten
    let r = if kopie {
        kopiere(ctx, von, nach, stand)
    } else {
        match umbenennen(von, nach) {
            Err(e) if e.raw_os_error() == Some(17) => {
                kopiere(ctx, von, nach, stand)?;
                std::fs::remove_file(von).map_err(|e| {
                    let _ = std::fs::remove_file(nach);
                    klartext(&e)
                })
            }
            r => r.map_err(|e| klartext(&e)),
        }
    };
    watch::own_done(nach);
    r
}

/// Eine Datei in einen Ordner verschieben, auch auf ein anderes Laufwerk (dann geprüfte Kopie). Ist der Name belegt, heißt sie „Name (2)“.
pub(crate) fn verschiebe(ctx: &Ctx, von: &Path, dir: &Path, stand: &dyn Fn(f64)) -> Result<PathBuf, String> {
    if !dir.is_absolute() {
        return Err("Das Ziel ist kein vollständiger Pfad.".into());
    }
    let name = dir.join(von.file_name().ok_or("Der Name ist leer.")?);
    if bestand::key(&von.to_string_lossy()) == bestand::key(&name.to_string_lossy()) {
        return Ok(von.to_path_buf()); // liegt schon dort
    }
    let nach = std::iter::once(name.clone()).chain((2..1000).map(|n| with_stem_suffix(&name, &format!(" ({n})")))).find(|p| !p.exists()).ok_or(GIBT_ES)?;
    let ganz = von.metadata().map_or(1, |m| m.len()).max(1) as f64;
    let mut bisher = 0;
    let paar = Paar { von: von.to_string_lossy().into_owned(), nach: nach.to_string_lossy().into_owned() };
    bewege(ctx, &paar, false, &mut Vec::new(), &mut |n| {
        bisher += n;
        stand((bisher as f64 / ganz).min(1.0));
    })?;
    Ok(nach)
}

/// Belegt den einen Platz für Dateiarbeiten und gibt ihn beim Verlassen wieder frei.
struct Dran(Arc<Ctx>);
impl Dran {
    fn neu() -> Result<Self, String> {
        let mut l = LAUF.lock().unwrap();
        if l.is_some() {
            return Err("Es werden gerade schon Dateien verschoben oder kopiert.".into());
        }
        let c = Arc::new(Ctx::default());
        *l = Some(c.clone());
        Ok(Dran(c))
    }
}
impl Drop for Dran {
    fn drop(&mut self) {
        *LAUF.lock().unwrap() = None;
    }
}

struct Ergebnis {
    ok: Vec<Paar>,
    fehler: Vec<Value>,
    ordner: Vec<String>,
    abgebrochen: bool,
}

fn alle_bewegen(api: &Api, ctx: &Ctx, paare: Vec<Paar>, kopie: bool) -> Ergebnis {
    let mut e = Ergebnis { ok: Vec::new(), fehler: Vec::new(), ordner: Vec::new(), abgebrochen: false };
    let (paare, kreis) = if kopie { (paare, Vec::new()) } else { reihenfolge(paare) };
    e.fehler.extend(kreis.iter().map(|p| json!({ "von": p.von, "text": "Die Namen würden im Kreis getauscht." })));
    let groesse = |p: &Paar| Path::new(&p.von).metadata().map_or(0, |m| m.len());
    let gesamt: u64 = paare.iter().map(groesse).sum::<u64>().max(1);
    let (mut bytes, mut zuletzt, n) = (0u64, Instant::now(), paare.len());
    for (i, p) in paare.into_iter().enumerate() {
        if ctx.cancelled() {
            e.abgebrochen = true;
            break;
        }
        let g = groesse(&p);
        let name = Path::new(&p.von).file_name().unwrap_or_default().to_string_lossy().into_owned();
        let mut dabei = 0;
        let mut stand = |k: u64| {
            dabei += k;
            if zuletzt.elapsed() > Duration::from_millis(120) {
                zuletzt = Instant::now();
                (api.melden)("mediathek-aktion", json!({ "fertig": i, "gesamt": n, "anteil": (bytes + dabei.min(g)) as f64 / gesamt as f64, "name": name }));
            }
        };
        stand(0);
        match bewege(ctx, &p, kopie, &mut e.ordner, &mut stand) {
            Ok(()) => e.ok.push(p),
            Err(t) if t == CANCELLED => {
                e.abgebrochen = true;
                break;
            }
            Err(t) => e.fehler.push(json!({ "von": p.von, "text": t })),
        }
        bytes += g;
    }
    e
}

/// Bestand und „Letzte Aufnahmen“ kennen danach den neuen Ort.
fn nachziehen(ok: &[Paar], kopie: bool) {
    let paare: Vec<_> = ok.iter().map(|p| (p.von.clone(), p.nach.clone())).collect();
    bestand::umziehen(&paare, kopie);
}

/// `{"art", "titel", "paare", "dazu"}` ausführen. `dazu` = Kennung eines früheren Schritts: Beides zusammen ist dann ein Schritt und geht auf einmal zurück.
/// Vorher wird der Plan notiert: Auch nach einem Absturz mittendrin geht „Rückgängig“.
pub fn ausfuehren(api: &Api, a: &Value) -> Result<Value, String> {
    let dran = Dran::neu()?;
    let art = text(a, "art");
    if !["verschieben", "kopieren"].contains(&art.as_str()) {
        return Err("Unbekannte Dateiaktion.".into());
    }
    let paare: Vec<Paar> = pfade(&a["paare"]).into_iter().filter(|p| p.von != p.nach).collect();
    if let Some(f) = paare.iter().find_map(|p| name_fehler(Path::new(&p.nach))) {
        return Err(f.into());
    }
    let dazu = text(a, "dazu");
    let alt = { let _b = BUCH.lock().unwrap(); buch().into_iter().find(|s| !dazu.is_empty() && s.id == dazu && s.art == art && s.paare.len() < 2000) };
    let (id, frueher, alte_ordner) = alt.map_or((neue_id(), Vec::new(), Vec::new()), |s| (s.id, s.paare, s.ordner));
    let mit_frueher = |l: &[Paar]| frueher.iter().chain(l).cloned().collect::<Vec<_>>();
    let mut s = Schritt { id, t: jetzt(), art: art.clone(), titel: text(a, "titel"), paare: mit_frueher(&paare), ordner: alte_ordner.clone() };
    schritt_merken(&s)?;
    let e = alle_bewegen(api, &dran.0, paare, art == "kopieren");
    (s.paare, s.ordner) = (mit_frueher(&e.ok), alte_ordner.into_iter().chain(e.ordner).collect());
    schritt_merken(&s)?;
    nachziehen(&e.ok, art == "kopieren");
    Ok(json!({ "id": s.id, "ok": e.ok, "fehler": e.fehler, "abgebrochen": e.abgebrochen }))
}

// --------------------------------------------------------------------------- Papierkorb

/// In den Papierkorb, aber nur wenn sie dort wirklich ankommt. Bei Netzlaufwerken, zu großen Dateien oder abgeschaltetem Papierkorb
/// löscht Windows sonst endgültig. Deshalb hält eine zweite Verknüpfung die Datei fest, bis das geprüft ist (wie `jobs::replace_original`).
pub(crate) fn weglegen(p: &Path) -> Result<(), String> {
    if !p.is_file() {
        return Err("Die Datei ist nicht mehr da.".into());
    }
    let keep = with_stem_suffix(p, &format!(".sicherung-{}", std::process::id()));
    watch::own(&keep);
    std::fs::hard_link(p, &keep).map_err(|_| "Auf diesem Laufwerk gibt es keinen sicheren Papierkorb. Die Datei bleibt, wo sie ist.".to_string())?;
    let namen = win::link_count(&keep);
    let r = ff::to_trash(p);
    if p.exists() {
        let _ = std::fs::remove_file(&keep);
        return Err(r.err().unwrap_or_else(|| "Die Datei ließ sich nicht in den Papierkorb legen.".into()));
    }
    if namen.is_none() || win::link_count(&keep) != namen {
        umbenennen(&keep, p).map_err(|e| format!("Die Datei heißt jetzt {} ({e})", keep.display()))?;
        watch::own_done(p);
        return Err("Hier gibt es keinen Papierkorb, die Datei wäre endgültig weg. Sie bleibt, wo sie ist.".into());
    }
    let _ = std::fs::remove_file(&keep);
    Ok(())
}

pub fn papierkorb(l: &[String]) -> Result<Value, String> {
    let dran = Dran::neu()?;
    let (mut ok, mut fehler) = (Vec::new(), Vec::new());
    for p in l {
        if dran.0.cancelled() {
            break;
        }
        match weglegen(Path::new(p)) {
            Ok(()) => ok.push(p.clone()),
            Err(t) => fehler.push(json!({ "von": p, "text": t })),
        }
    }
    let s = Schritt { id: neue_id(), t: jetzt(), art: "papierkorb".into(), titel: String::new(), paare: ok.iter().map(|p| Paar { von: p.clone(), nach: String::new() }).collect(), ordner: Vec::new() };
    if !ok.is_empty() {
        schritt_merken(&s)?;
        bestand::vergessen(&ok);
    }
    Ok(json!({ "id": s.id, "ok": ok, "fehler": fehler }))
}

/// Beschreibung einer Datei im Papierkorb (`$I…`): Zeitpunkt (ms seit 1970) und ursprünglicher Pfad.
fn lies_beschreibung(b: &[u8]) -> Option<(u64, String)> {
    let zahl = |i: usize| b.get(i..i + 8).map(|x| u64::from_le_bytes(x.try_into().unwrap()));
    let (fassung, zeit) = (zahl(0)?, zahl(16)?);
    let roh = match fassung {
        1 => b.get(24..)?,
        2 => b.get(28..)?,
        _ => return None,
    };
    let t: Vec<u16> = roh.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|c| *c != 0).collect();
    Some(((zeit / 10_000).saturating_sub(11_644_473_600_000), String::from_utf16(&t).ok()?))
}

/// Aus dem Papierkorb zurück an den alten Platz. Liegt derselbe Pfad mehrfach darin, zählt die zuletzt gelöschte Datei.
fn zurueckholen(p: &Path) -> Result<(), String> {
    if p.exists() {
        return Err(GIBT_ES.into());
    }
    let ziel = bestand::key(&p.to_string_lossy());
    let mut funde: Vec<(u64, PathBuf)> = Vec::new();
    for konto in std::fs::read_dir(format!(r"{}\$Recycle.Bin", laufwerk(p))).into_iter().flatten().flatten() {
        for f in std::fs::read_dir(konto.path()).into_iter().flatten().flatten().filter(|f| f.file_name().to_string_lossy().starts_with("$I")) {
            if let Some((t, _)) = std::fs::read(f.path()).ok().and_then(|b| lies_beschreibung(&b)).filter(|x| bestand::key(&x.1) == ziel) {
                funde.push((t, f.path()));
            }
        }
    }
    let (_, info) = funde.into_iter().max().ok_or("Die Datei liegt nicht mehr im Papierkorb.")?;
    let inhalt = info.with_file_name(info.file_name().unwrap().to_string_lossy().replacen("$I", "$R", 1));
    ordner_anlegen(p.parent().ok_or("Das Ziel hat keinen Ordner.")?, &mut Vec::new())?;
    watch::own(p);
    umbenennen(&inhalt, p).map_err(|e| klartext(&e))?;
    watch::own_done(p);
    let _ = std::fs::remove_file(info); // nur noch die leere Beschreibung
    Ok(())
}

// --------------------------------------------------------------------------- Rückgängig

fn jetzt() -> u64 {
    ms(Ok(SystemTime::now()))
}

fn neue_id() -> String {
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    format!("{}-{}-{}", jetzt(), std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
}

static BUCH: Mutex<()> = Mutex::new(());

fn buch() -> Vec<Schritt> {
    ablage().ok().and_then(|d| std::fs::read(d.join("schritte.json")).ok()).and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default()
}

fn buch_schreiben(l: &[Schritt]) -> Result<(), String> {
    write_text(&ablage()?.join("schritte.json"), &serde_json::to_string(l).map_err(|e| e.to_string())?)
}

/// Eintragen oder, mit bekannter Kennung, ersetzen. Ohne Paare fällt der Schritt weg. Behalten werden die letzten 30.
fn schritt_merken(s: &Schritt) -> Result<(), String> {
    let _b = BUCH.lock().unwrap();
    let mut l = buch();
    match l.iter().position(|x| x.id == s.id) {
        Some(i) if s.paare.is_empty() => drop(l.remove(i)),
        Some(i) => l[i] = s.clone(),
        None if s.paare.is_empty() => return Ok(()),
        None => l.push(s.clone()),
    }
    let ab = l.len().saturating_sub(30);
    buch_schreiben(&l[ab..])
}

/// Die letzten Schritte, der neueste zuerst.
pub fn schritte() -> Result<Value, String> {
    let _b = BUCH.lock().unwrap();
    Ok(json!(buch().iter().rev().map(|s| json!({ "id": s.id, "t": s.t, "art": s.art, "titel": s.titel, "anzahl": s.paare.len(), "erste": s.paare.first().map(|p| &p.von) })).collect::<Vec<_>>()))
}

pub fn rueckgaengig(api: &Api, id: &str) -> Result<Value, String> {
    let dran = Dran::neu()?;
    let mut s = {
        let _b = BUCH.lock().unwrap();
        buch().into_iter().find(|s| s.id == id).ok_or("Diesen Schritt gibt es nicht mehr.")?
    };
    let (ok, fehler): (Vec<Paar>, Vec<Value>) = match s.art.as_str() {
        "verschieben" => {
            // Nach einem Absturz ist vielleicht nur ein Teil verschoben: Es zählt, was wirklich am neuen Platz liegt
            let zurueck: Vec<Paar> = s.paare.iter().filter(|p| Path::new(&p.nach).exists()).map(|p| Paar { von: p.nach.clone(), nach: p.von.clone() }).collect();
            let fehlt = s.paare.iter().filter(|p| !Path::new(&p.nach).exists() && !Path::new(&p.von).exists()).map(|p| json!({ "von": p.nach, "text": "Die Datei ist nicht mehr da." })).collect::<Vec<_>>();
            let e = alle_bewegen(api, &dran.0, zurueck, false);
            nachziehen(&e.ok, false);
            (e.ok, fehlt.into_iter().chain(e.fehler).collect())
        }
        "kopieren" => {
            let (mut ok, mut fehler) = (Vec::new(), Vec::new());
            for p in s.paare.iter().filter(|p| Path::new(&p.nach).exists()) {
                let stand = |x: &str| Path::new(x).metadata().ok().map(|m| (m.len(), ms(m.modified()) / 2000)); // manche Laufwerke kennen nur jede zweite Sekunde
                let r = if stand(&p.nach) == stand(&p.von) { weglegen(Path::new(&p.nach)) } else { Err("Die Kopie wurde inzwischen verändert und bleibt deshalb liegen.".into()) };
                match r {
                    Ok(()) => ok.push(Paar { von: p.nach.clone(), nach: String::new() }),
                    Err(t) => fehler.push(json!({ "von": p.nach, "text": t })),
                }
            }
            bestand::vergessen(&ok.iter().map(|p| p.von.clone()).collect::<Vec<_>>());
            (ok, fehler)
        }
        _ => {
            let (mut ok, mut fehler) = (Vec::new(), Vec::new());
            for p in &s.paare {
                match zurueckholen(Path::new(&p.von)) {
                    Ok(()) => ok.push(Paar { von: String::new(), nach: p.von.clone() }),
                    Err(t) => fehler.push(json!({ "von": p.von, "text": t })),
                }
            }
            (ok, fehler)
        }
    };
    for d in s.ordner.iter().rev() {
        let _ = std::fs::remove_dir(d); // klappt nur, wenn er leer ist
    }
    // Was noch nicht zurück ist, bleibt im Buch und lässt sich nochmal versuchen
    let offen: HashSet<&str> = fehler.iter().filter_map(|f| f["von"].as_str()).collect();
    s.paare.retain(|p| offen.contains(p.nach.as_str()) || offen.contains(p.von.as_str()));
    let _b = BUCH.lock().unwrap();
    let mut l = buch();
    l.retain(|x| x.id != s.id);
    if !s.paare.is_empty() {
        l.push(s.clone());
    }
    buch_schreiben(&l)?;
    Ok(json!({ "art": s.art, "ok": ok, "fehler": fehler }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ordner(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("g2p-mdat-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn api() -> Api {
        Api::new(None, Arc::new(|_, _| {}))
    }
    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }
    fn paar(d: &Path, von: &str, nach: &str) -> Value {
        json!({ "von": s(&d.join(von)), "nach": s(&d.join(nach)) })
    }
    fn lies(d: &Path, n: &str) -> String {
        std::fs::read_to_string(d.join(n)).unwrap_or_else(|_| "fehlt".into())
    }
    /// Nur eine Dateiarbeit gleichzeitig: die Tests laufen sonst in dieselbe Sperre.
    static NACHEINANDER: Mutex<()> = Mutex::new(());

    #[test]
    fn namen_pruefen() {
        let gut = |p: &str| name_fehler(Path::new(p)).is_none();
        assert!(gut(r"C:\Clips\Ü it's 100%.mp4") && gut(r"\\nas\video\a.mp4") && gut(r"C:\a\com10.mp4"));
        for p in ["a.mp4", r"C:\a\b?.mp4", r"C:\a\con.mp4", r"C:\a\LPT1.x.mp4", r"C:\a \b.mp4", r"C:\a\..\b.mp4", r"C:\a\ .mp4"] {
            assert!(!gut(p), "{p}");
        }
        assert!(!gut(&format!(r"C:\{}.mp4", "x".repeat(260))));
    }

    #[test]
    fn untertitel_kommen_mit() {
        let p = Paar { von: r"C:\a\Film.mkv".into(), nach: r"D:\b\Neu.mkv".into() };
        let l: Vec<PathBuf> = ["Film.srt", "FILM.de.srt", "Film.g2p.srt", "Film 2.srt", "Film.txt", "Film.eng.ASS"].iter().map(|n| Path::new(r"C:\a").join(n)).collect();
        assert_eq!(begleiter(&p, &l).iter().map(|x| x.nach.as_str()).collect::<Vec<_>>(), [r"D:\b\Neu.srt", r"D:\b\Neu.de.srt", r"D:\b\Neu.eng.ASS"]);
    }

    #[test]
    fn umbenennen_ueberschreibt_nie_und_geht_zurueck() {
        let _n = NACHEINANDER.lock().unwrap_or_else(|e| e.into_inner());
        let d = ordner("um");
        for n in ["1.mp4", "2.mp4", "3.mp4", "fremd.mp4", "gross.mp4"] {
            std::fs::write(d.join(n), n).unwrap();
        }
        // 1→2, 2→4 braucht die richtige Reihenfolge; 3→fremd darf nicht gehen; nur Groß/klein geht
        let a = json!({ "art": "verschieben", "titel": "Test", "paare": [paar(&d, "1.mp4", "2.mp4"), paar(&d, "2.mp4", "4.mp4"), paar(&d, "3.mp4", "fremd.mp4"), paar(&d, "gross.mp4", "GROSS.mp4")] });
        let p = pruefe(&a).unwrap();
        assert_eq!(p["paare"].as_array().unwrap().iter().map(|x| x["fehler"].as_str().unwrap()).collect::<Vec<_>>(), ["", "", GIBT_ES, ""]);
        let r = ausfuehren(&api(), &a).unwrap();
        assert!(r["ok"].as_array().unwrap().len() == 3 && r["fehler"].as_array().unwrap().len() == 1, "{r}");
        assert_eq!((lies(&d, "2.mp4"), lies(&d, "4.mp4"), lies(&d, "3.mp4"), lies(&d, "fremd.mp4")), ("1.mp4".into(), "2.mp4".into(), "3.mp4".into(), "fremd.mp4".into()));
        let z = rueckgaengig(&api(), r["id"].as_str().unwrap()).unwrap();
        assert!(z["fehler"].as_array().unwrap().is_empty(), "{z}");
        assert_eq!((lies(&d, "1.mp4"), lies(&d, "2.mp4"), lies(&d, "4.mp4")), ("1.mp4".into(), "2.mp4".into(), "fehlt".into()));
        // im Kreis und doppelt
        let p = pruefe(&json!({ "art": "verschieben", "paare": [paar(&d, "1.mp4", "2.mp4"), paar(&d, "2.mp4", "1.mp4"), paar(&d, "3.mp4", "x.mp4"), paar(&d, "fremd.mp4", "X.mp4")] })).unwrap();
        assert!(p["paare"].as_array().unwrap().iter().all(|x| x["fehler"] != ""), "{p}");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn mehrere_umbenennungen_sind_ein_schritt() {
        let _n = NACHEINANDER.lock().unwrap_or_else(|e| e.into_inner());
        let d = ordner("dazu");
        for n in ["1.mp4", "2.mp4"] {
            std::fs::write(d.join(n), n).unwrap();
        }
        let um = |von: &str, nach: &str, dazu: &str| ausfuehren(&api(), &json!({ "art": "verschieben", "titel": "KI", "dazu": dazu, "paare": [paar(&d, von, nach)] })).unwrap()["id"].as_str().unwrap().to_string();
        let id = um("1.mp4", "Sieg.mp4", "");
        assert_eq!(um("2.mp4", "Flucht.mp4", &id), id);
        // Schlägt das zweite fehl, bleibt der erste Teil im Buch
        assert_eq!(um("fehlt.mp4", "x.mp4", &id), id);
        assert_eq!(schritte().unwrap()[0]["anzahl"], 2);
        let z = rueckgaengig(&api(), &id).unwrap();
        assert!(z["ok"].as_array().unwrap().len() == 2 && z["fehler"].as_array().unwrap().is_empty(), "{z}");
        assert_eq!((lies(&d, "1.mp4"), lies(&d, "2.mp4")), ("1.mp4".into(), "2.mp4".into()));
        std::fs::write(d.join("3.mp4"), "3").unwrap();
        assert_ne!(um("3.mp4", "4.mp4", &id), id, "zurückgenommene Schritte wachsen nicht weiter");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn neue_ordner_verschwinden_wieder() {
        let _n = NACHEINANDER.lock().unwrap_or_else(|e| e.into_inner());
        let d = ordner("ord");
        std::fs::write(d.join("a.mp4"), "a").unwrap();
        std::fs::write(d.join("a.srt"), "u").unwrap();
        let p = pruefe(&json!({ "art": "verschieben", "paare": [paar(&d, "a.mp4", r"2026\11\a.mp4")] })).unwrap();
        let dazu = p["paare"][0]["dazu"].clone();
        assert_eq!(dazu.as_array().unwrap().len(), 1);
        let r = ausfuehren(&api(), &json!({ "art": "verschieben", "paare": [paar(&d, "a.mp4", r"2026\11\a.mp4"), dazu[0]] })).unwrap();
        assert_eq!((lies(&d, r"2026\11\a.mp4"), lies(&d, r"2026\11\a.srt")), ("a".into(), "u".into()));
        rueckgaengig(&api(), r["id"].as_str().unwrap()).unwrap();
        assert!(lies(&d, "a.mp4") == "a" && lies(&d, "a.srt") == "u" && !d.join("2026").exists());
        assert!(rueckgaengig(&api(), r["id"].as_str().unwrap()).is_err(), "zweimal geht nicht");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn kopie_ist_gleich_und_behaelt_die_zeit() {
        let _n = NACHEINANDER.lock().unwrap_or_else(|e| e.into_inner());
        let d = ordner("kopie");
        std::fs::write(d.join("a.mp4"), vec![3u8; 5 << 20]).unwrap();
        let alt = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        std::fs::File::options().write(true).open(d.join("a.mp4")).unwrap().set_modified(alt).unwrap();
        let r = ausfuehren(&api(), &json!({ "art": "kopieren", "paare": [paar(&d, "a.mp4", r"k\a.mp4")] })).unwrap();
        let k = d.join(r"k\a.mp4");
        assert!(std::fs::read(&k).unwrap() == std::fs::read(d.join("a.mp4")).unwrap() && k.metadata().unwrap().modified().unwrap() == alt, "{r}");
        assert_eq!(std::fs::read_dir(d.join("k")).unwrap().count(), 1, "keine Zwischendatei übrig");
        assert_eq!(pruefe(&json!({ "art": "kopieren", "paare": [paar(&d, "a.mp4", "a.mp4")] })).unwrap()["paare"][0]["fehler"], GIBT_ES, "in denselben Ordner: neuer Name nötig");
        let ab = Ctx::default();
        ab.cancel();
        assert_eq!(kopiere(&ab, &d.join("a.mp4"), &d.join("b.mp4"), &mut |_| {}).unwrap_err(), CANCELLED);
        assert!(!d.join("b.mp4").exists() && std::fs::read_dir(&d).unwrap().count() == 2);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn papierkorb_und_zurueck() {
        let _n = NACHEINANDER.lock().unwrap_or_else(|e| e.into_inner());
        let d = ordner("korb");
        let p = d.join("Clip ü.mp4");
        std::fs::write(&p, "wichtig").unwrap();
        let r = papierkorb(&[s(&p), s(&d.join("fehlt.mp4"))]).unwrap();
        assert!(!p.exists() && r["ok"].as_array().unwrap().len() == 1 && r["fehler"].as_array().unwrap().len() == 1, "{r}");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 0, "die Sicherung ist weg");
        let z = rueckgaengig(&api(), r["id"].as_str().unwrap()).unwrap();
        assert!(z["fehler"].as_array().unwrap().is_empty() && lies(&d, "Clip ü.mp4") == "wichtig", "{z}");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn beschreibung_im_papierkorb() {
        let mut b = 2u64.to_le_bytes().to_vec();
        b.extend(5u64.to_le_bytes());
        b.extend(((1_700_000_000_000u64 + 11_644_473_600_000) * 10_000).to_le_bytes());
        b.extend(9u32.to_le_bytes());
        b.extend("C:\\ü.mp4\0".encode_utf16().flat_map(u16::to_le_bytes));
        assert_eq!(lies_beschreibung(&b), Some((1_700_000_000_000, "C:\\ü.mp4".into())));
        assert_eq!(lies_beschreibung(&b[..20]), None);
    }
}
