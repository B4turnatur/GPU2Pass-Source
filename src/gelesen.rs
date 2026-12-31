// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Angaben zu Videos (wie `ff::MediaInfo`) dauerhaft merken, damit „Verkleinern“ nach einem Neustart nicht jede Datei noch einmal liest.
//! Über eine NAS dauerte das bei jedem Start lange. Gilt, solange Größe und Änderungszeit stimmen.
//! Jede gelesene Datei wird sofort als eigene Zeile angehängt: Geht das Programm mittendrin zu, fehlt höchstens die letzte.

use crate::ff::{self, Tools};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::Metadata;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Erhöhen, wenn `ff::probe` bei derselben Datei etwas anderes sagt als früher: Dann wird einmal neu gelesen.
const FASSUNG: u64 = 1;
const HOECHSTENS: usize = 50_000;

struct Merk {
    groesse: u64,
    zeit: u64,
    info: Value,
}

static KARTE: Mutex<Option<HashMap<String, Merk>>> = Mutex::new(None);

fn ablage() -> Option<PathBuf> {
    #[cfg(not(test))]
    return ff::data_dir().map(|d| d.join("gelesen.jsonl"));
    #[cfg(test)] // Tests fassen die echten Merkdaten nie an
    Some(std::env::temp_dir().join(format!("g2p-gelesen-test-{}.jsonl", std::process::id())))
}

fn key(p: &Path) -> String {
    p.to_string_lossy().replace('/', "\\").to_lowercase()
}

/// Änderungszeit in Millisekunden, 0 = unbekannt.
pub fn zeit(m: &Metadata) -> u64 {
    m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

fn zeile(k: &str, m: &Merk) -> String {
    format!("{}\n", json!({ "v": FASSUNG, "p": k, "s": m.groesse, "m": m.zeit, "i": m.info }))
}

/// Die letzte Zeile zu einer Datei gilt; eine ohne Angaben löscht sie. Halbe Zeilen (Stromausfall) zählen nicht.
fn laden(datei: &Path) -> HashMap<String, Merk> {
    let text = std::fs::read(datei).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    let mut l: HashMap<String, (usize, Merk)> = HashMap::new();
    let mut zeilen = 0;
    for (n, z) in text.lines().enumerate() {
        zeilen = n + 1;
        let Ok(mut d) = serde_json::from_str::<Value>(z) else { continue };
        let Some(k) = d["p"].as_str().map(String::from) else { continue };
        let info = d["i"].take();
        if info.is_object() && d["v"] == FASSUNG {
            l.insert(k, (n, Merk { groesse: d["s"].as_u64().unwrap_or(0), zeit: d["m"].as_u64().unwrap_or(0), info }));
        } else {
            l.remove(&k);
        }
    }
    let zu_viel = l.len() > HOECHSTENS;
    if zu_viel {
        let mut n: Vec<usize> = l.values().map(|x| x.0).collect();
        n.sort_unstable();
        let ab = n[n.len() - HOECHSTENS * 4 / 5];
        l.retain(|_, x| x.0 >= ab); // das zuletzt Gelesene bleibt
    }
    let karte: HashMap<String, Merk> = l.into_iter().map(|(k, (_, m))| (k, m)).collect();
    if zu_viel || zeilen > karte.len() * 3 / 2 + 500 || !text.is_empty() && !text.ends_with('\n') {
        let _ = crate::media::write_text(datei, &karte.iter().map(|(k, m)| zeile(k, m)).collect::<String>());
    }
    karte
}

fn mit<R>(f: impl FnOnce(&mut HashMap<String, Merk>) -> R) -> R {
    let mut k = KARTE.lock().unwrap_or_else(|e| e.into_inner());
    f(k.get_or_insert_with(|| ablage().map(|p| laden(&p)).unwrap_or_default()))
}

fn anhaengen(z: &str) {
    // In einem Rutsch, damit sich zwei Programme (Fenster und Kommandozeile) keine Zeilen zerschneiden
    if let Some(mut f) = ablage().and_then(|p| std::fs::File::options().append(true).create(true).open(p).ok()) {
        let _ = f.write_all(z.as_bytes());
    }
}

/// Kennt diese Fassung des Programms noch genau dieselben Angaben?
pub fn vollstaendig(info: &Value) -> bool {
    static NAMEN: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    let namen = NAMEN.get_or_init(|| serde_json::to_value(ff::MediaInfo::default()).ok().and_then(|v| Some(v.as_object()?.keys().cloned().collect())).unwrap_or_default());
    info.as_object().is_some_and(|o| namen.iter().all(|k| o.contains_key(k)))
}

/// Angaben zu dieser Datei: gemerkt, aus der Mediathek oder frisch gelesen (und dann gemerkt). Nur für Anzeige und Auswahl, Aufträge lesen selbst.
pub fn info(tools: &Tools, p: &Path, m: &Metadata) -> Result<Value, String> {
    let (k, groesse, zeit) = (key(p), m.len(), zeit(m));
    let alt = mit(|l| l.get(&k).filter(|x| zeit > 0 && (x.groesse, x.zeit) == (groesse, zeit) && vollstaendig(&x.info)).map(|x| x.info.clone()));
    if let Some(mut i) = alt {
        i["path"] = json!(p.to_string_lossy());
        i["name"] = json!(p.file_name().map(|n| n.to_string_lossy()).unwrap_or_default());
        return Ok(i);
    }
    if let Some(i) = crate::mediathek::bekannt(p) {
        return Ok(i);
    }
    let i = json!(ff::probe(tools, None, p)?);
    // Hat sie sich beim Lesen geändert, wird sie gerade geschrieben: nicht merken
    if zeit > 0 && p.metadata().is_ok_and(|n| (n.len(), self::zeit(&n)) == (groesse, zeit)) {
        let neu = Merk { groesse, zeit, info: i.clone() };
        let z = zeile(&k, &neu);
        mit(|l| {
            l.insert(k, neu);
            anhaengen(&z);
        });
    }
    Ok(i)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uebersteht_den_neustart() {
        let Some((tools, d, src)) = crate::jobs::tests::clip("gelesen") else { return };
        let meta = |p: &Path| p.metadata().unwrap();
        let frisch = info(&tools, &src, &meta(&src)).unwrap();
        assert_eq!(frisch, json!(ff::probe(&tools, None, &src).unwrap()));
        // Neustart: Es zählt nur, was in der Datei steht. Kaputtes ffprobe beweist, dass nichts neu gelesen wird
        let ohne = Tools { ffprobe: d.join("gibt es nicht.exe").to_string_lossy().into_owned(), ..tools.clone() };
        let datei = d.join("merk.jsonl");
        std::fs::copy(ablage().unwrap(), &datei).unwrap();
        let k = key(&src);
        let neu = laden(&datei).remove(&k).unwrap();
        assert_eq!((neu.groesse, neu.zeit, &neu.info), (meta(&src).len(), zeit(&meta(&src)), &frisch));
        assert_eq!(info(&ohne, &src, &meta(&src)).unwrap(), frisch);
        // Mitten im Schreiben abgebrochen: Alles davor bleibt, die halbe Zeile fällt weg und stört spätere nicht
        let mut f = std::fs::File::options().append(true).open(&datei).unwrap();
        f.write_all(b"{\"v\":1,\"p\":\"halb").unwrap();
        drop(f);
        assert!(laden(&datei).contains_key(&k) && std::fs::read(&datei).unwrap().ends_with(b"\n"));
        // Geändert, vergessen oder eine andere Fassung der Angaben: neu lesen
        std::fs::File::options().write(true).open(&src).unwrap().set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(9)).unwrap();
        assert!(info(&ohne, &src, &meta(&src)).is_err());
        info(&tools, &src, &meta(&src)).unwrap();
        assert!(info(&ohne, &src, &meta(&src)).is_ok());
        assert!(vollstaendig(&frisch) && !vollstaendig(&json!({ "duration": 1 })));
        std::fs::remove_dir_all(d).unwrap();
    }

    /// 50.000 Einträge: Laden darf den Start nicht aufhalten, und Überholtes wird aufgeräumt.
    #[test]
    fn viele() {
        let p = std::env::temp_dir().join(format!("g2p-gelesen-viele-{}.jsonl", std::process::id()));
        let i = json!(ff::MediaInfo::default());
        let t: String = (0..90_000).map(|n| zeile(&format!(r"\\nas\clips\spiel {}\video {}.mp4", n % 30_000 / 100, n % 30_000), &Merk { groesse: n, zeit: 1, info: i.clone() })).collect();
        std::fs::write(&p, &t).unwrap();
        let l = laden(&p);
        assert!(l.len() == 30_000 && l.values().all(|m| m.groesse >= 60_000), "die letzte Zeile gilt");
        assert!(std::fs::metadata(&p).unwrap().len() < t.len() as u64 / 2);
        assert_eq!(laden(&p).len(), 30_000);
        std::fs::remove_file(p).unwrap();
    }
}
