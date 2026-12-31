// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Merkzettel ueber den laufenden Auftrag. Er wird vor der Arbeit geschrieben und danach geloescht. Liegt beim naechsten Start noch
//! einer da, ist das Programm mittendrin geendet (Absturz, Stromausfall). Nur was dort steht, gilt als eigener Rest.
use super::lage;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// Nur mit Fenster: Tests und Kommandozeile hinterlassen keinen Zettel.
pub static AN: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Zettel {
    pub quelle: PathBuf,
    /// Groesse der Quelle beim Start
    pub bytes: u64,
    pub start_ms: u64,
    pub ziele: Vec<PathBuf>,
    pub ersetzen: bool,
    /// Zwischendateien und -ordner, die es beim Start noch nicht gab
    pub zwischen: Vec<PathBuf>,
}

fn ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn ordner() -> Option<PathBuf> {
    crate::ff::data_dir().map(|d| d.join("lauf"))
}

/// Loescht den Zettel, sobald der Auftrag normal endet, auch bei Fehler oder Abbruch.
pub struct Offen(Option<PathBuf>);

impl Drop for Offen {
    fn drop(&mut self) {
        if let Some(p) = &self.0 {
            let _ = std::fs::remove_file(p);
        }
    }
}

pub fn beginne(quelle: &Path, ziele: &[PathBuf], ersetzen: bool, mut zwischen: Vec<PathBuf>) -> Offen {
    if !AN.load(Ordering::Relaxed) {
        return Offen(None);
    }
    zwischen.sort();
    zwischen.dedup();
    let z = Zettel { quelle: quelle.into(), bytes: quelle.metadata().map_or(0, |m| m.len()), start_ms: ms(SystemTime::now()), ziele: ziele.to_vec(), ersetzen, zwischen: zwischen.into_iter().filter(|p| !p.exists()).collect() };
    Offen(ordner().and_then(|d| schreibe(&d, &z).ok()))
}

fn schreibe(d: &Path, z: &Zettel) -> std::io::Result<PathBuf> {
    use std::io::Write;
    std::fs::create_dir_all(d)?;
    // Der Vorlauf (vorlauf.rs) hat mehrere Aufträge zugleich offen
    static LFD: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);
    let p = d.join(format!("{}.{}.json", std::process::id(), LFD.fetch_add(1, Ordering::Relaxed)));
    let mut f = std::fs::File::create(&p)?;
    f.write_all(&serde_json::to_vec(z)?)?;
    f.sync_all()?; // bei Stromausfall waere er sonst leer
    Ok(p)
}

/// Zettel von Programmen, die es nicht mehr gibt.
fn alte(d: &Path) -> Vec<(PathBuf, Zettel)> {
    std::fs::read_dir(d).into_iter().flatten().flatten().map(|f| f.path()).filter_map(|p| {
        let pid: u32 = p.file_stem()?.to_str()?.split('.').next()?.parse().ok()?;
        if pid == std::process::id() || lage::lebt(pid).is_some_and(|n| n.to_lowercase().contains("gpu2pass")) {
            return None;
        }
        Some((p.clone(), serde_json::from_slice(&std::fs::read(&p).ok()?).ok()?))
    }).collect()
}

fn groesse(p: &Path) -> u64 {
    if p.is_dir() {
        return std::fs::read_dir(p).into_iter().flatten().flatten().map(|f| groesse(&f.path())).sum();
    }
    p.metadata().map_or(0, |m| m.len())
}

/// Sicherungen von `jobs::replace_original` neben der Quelle („Film.sicherung-1234.mp4“): das ist das Original!
fn sicherungen(z: &Zettel) -> Vec<PathBuf> {
    let (Some(dir), Some(stem)) = (z.quelle.parent(), z.quelle.file_stem().map(|s| s.to_string_lossy().into_owned())) else { return Vec::new() };
    if !z.ersetzen {
        return Vec::new();
    }
    let vorn = format!("{stem}.sicherung-");
    std::fs::read_dir(dir).into_iter().flatten().flatten().filter(|f| f.file_name().to_string_lossy().starts_with(&vorn)).map(|f| f.path()).filter(|p| groesse(p) == z.bytes).collect()
}

/// Was vom Zettel uebrig ist: fertig = das Ergebnis liegt schon da, ersetzt = das Original wurde noch ersetzt.
fn befund(z: &Zettel) -> Value {
    let neu = |p: &Path| p.metadata().and_then(|m| m.modified()).is_ok_and(|t| ms(t) + 2000 >= z.start_ms);
    let reste: Vec<Value> = z.zwischen.iter().filter(|p| p.exists()).map(|p| json!({ "pfad": p, "ordner": p.is_dir(), "bytes": groesse(p) })).collect();
    let ganz = !z.ziele.is_empty() && z.ziele.iter().all(|p| p.is_file() && groesse(p) > 0 && neu(p)) && !reste.iter().any(|r| r["ordner"] == false);
    // Beim Ersetzen verschwindet der Zwischenname, und unter dem Namen des Originals liegt die neue Datei
    let ersetzt = z.ziele.first().filter(|_| z.ersetzen && !ganz).map(|n| z.quelle.with_extension(crate::jobs::ext_of(n))).filter(|p| p.is_file() && groesse(p) != z.bytes && neu(p) && z.ziele.iter().all(|x| !x.exists()));
    json!({ "quelle": z.quelle, "bytes": z.bytes, "ziele": z.ziele, "fertig": ganz, "ersetzt": ersetzt, "reste": reste, "out_bytes": z.ziele.iter().map(|p| groesse(p)).sum::<u64>(),
        "sicherungen": sicherungen(z).iter().map(|p| json!({ "pfad": p, "bytes": groesse(p), "fehlt": !z.quelle.exists() && ersetzt.is_none() })).collect::<Vec<_>>() })
}

pub fn unterbrochen() -> Value {
    ordner().map_or(json!([]), |d| json!(alte(&d).iter().map(|(_, z)| befund(z)).collect::<Vec<_>>()))
}

/// Erledigt: Zettel weg. `loeschen` nimmt nur Pfade, die auf einem Zettel stehen. Zurueck kommt der frei gewordene Platz.
pub fn erledigt(loeschen: &[String]) -> Result<Value, String> {
    let Some(d) = ordner() else { return Ok(json!({ "bytes": 0 })) };
    erledigt_in(&d, loeschen)
}

fn erledigt_in(d: &Path, loeschen: &[String]) -> Result<Value, String> {
    let (mut frei, mut fehler) = (0, Vec::new());
    for (zettel, z) in alte(d) {
        for p in z.zwischen.iter().filter(|p| p.exists() && loeschen.iter().any(|l| Path::new(l) == p.as_path())) {
            let b = groesse(p);
            match if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) } {
                Ok(()) => frei += b,
                Err(e) => fehler.push(format!("{}: {e}", p.display())),
            }
        }
        let _ = std::fs::remove_file(zettel);
    }
    if fehler.is_empty() { Ok(json!({ "bytes": frei })) } else { Err(format!("Nicht alles ließ sich löschen: {}", fehler.join(" · "))) }
}

/// Ein Original, das nur noch unter dem Sicherungsnamen liegt, bekommt seinen Namen wieder. Muss auf einem Zettel stehen.
pub fn zurueck(sicherung: &Path) -> Result<Value, String> {
    let d = ordner().ok_or("Der Merkzettel ist nicht mehr da.")?;
    let (_, z) = alte(&d).into_iter().find(|(_, z)| sicherungen(z).iter().any(|p| p == sicherung)).ok_or("Diese Sicherung ist unbekannt.")?;
    if z.quelle.exists() {
        return Err(format!("{} gibt es schon. Die Sicherung bleibt liegen, bitte selbst vergleichen.", z.quelle.display()));
    }
    std::fs::rename(sicherung, &z.quelle).map_err(|e| format!("{}: {e}", sicherung.display()))?;
    Ok(json!(z.quelle))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reste_nur_vom_zettel_und_original_nie() {
        let d = std::env::temp_dir().join(format!("g2p-lauf-{}", std::process::id()));
        std::fs::create_dir_all(d.join("z")).unwrap();
        let q = d.join("Film ü.mp4");
        std::fs::write(&q, vec![1; 100]).unwrap();
        let (halb, teile, ziel) = (d.join("Film ü.g2p.unfertig.mkv"), d.join("Film ü.g2p.teile"), d.join("Film ü.g2p.mkv"));
        let z = Zettel { quelle: q.clone(), bytes: 100, start_ms: ms(SystemTime::now()), ziele: vec![ziel.clone()], ersetzen: true, zwischen: vec![halb.clone(), teile.clone()] };
        std::fs::write(&halb, "halb").unwrap();
        std::fs::create_dir(&teile).unwrap();
        std::fs::write(teile.join("teil_000.mkv"), "12345").unwrap();
        let sicher = d.join("Film ü.sicherung-77.mp4");
        std::fs::write(&sicher, vec![1; 100]).unwrap();
        let fremd = d.join("Urlaub.unfertig.mkv");
        std::fs::write(&fremd, "fremd").unwrap();
        // eigener, noch lebender Prozess: kein alter Zettel
        let mein = schreibe(&d.join("z"), &z).unwrap();
        assert!(alte(&d.join("z")).is_empty());
        std::fs::rename(&mein, d.join("z").join("4294967290.json")).unwrap();
        let v = befund(&alte(&d.join("z"))[0].1);
        assert_eq!((v["fertig"].as_bool(), v["reste"].as_array().unwrap().len(), v["reste"][1]["bytes"].as_u64()), (Some(false), 2, Some(5)));
        assert_eq!((v["sicherungen"][0]["bytes"].as_u64(), v["sicherungen"][0]["fehlt"].as_bool()), (Some(100), Some(false)));
        // Loeschen: Fremdes, das Original und die Sicherung bleiben, auch wenn jemand sie nennt
        let alles: Vec<String> = [&halb, &teile, &fremd, &q, &sicher].iter().map(|p| p.to_string_lossy().into_owned()).collect();
        assert_eq!(erledigt_in(&d.join("z"), &alles).unwrap()["bytes"], 9);
        assert!(!halb.exists() && !teile.exists() && fremd.exists() && q.exists() && sicher.exists());
        assert!(alte(&d.join("z")).is_empty());
        // Ergebnis lag schon fertig da
        std::fs::write(&ziel, "neu").unwrap();
        assert_eq!(befund(&z)["fertig"], true);
        // Ersetzt: Zwischenname weg, unter dem Namen des Originals liegt etwas anderes
        std::fs::remove_file(&ziel).unwrap();
        assert!(befund(&z)["ersetzt"].is_null(), "Original unverändert");
        std::fs::write(&q, "kleiner").unwrap();
        let ziel_mp4 = Zettel { ziele: vec![d.join("Film ü.g2p-neu.mp4")], ..z.clone() };
        assert_eq!(befund(&ziel_mp4)["ersetzt"], json!(q));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn zettel_endet_mit_dem_auftrag() {
        let d = std::env::temp_dir().join(format!("g2p-zettel-{}", std::process::id()));
        let p = schreibe(&d, &Zettel { quelle: "a".into(), bytes: 0, start_ms: 0, ziele: vec![], ersetzen: false, zwischen: vec![] }).unwrap();
        let o = Offen(Some(p.clone()));
        assert!(p.exists());
        drop(o);
        assert!(!p.exists());
        std::fs::remove_dir_all(d).unwrap();
    }
}
