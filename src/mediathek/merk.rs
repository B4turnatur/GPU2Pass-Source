// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Was der Nutzer zu seinen Videos notiert: Sterne, Favoriten, Schlagworte, Notizen, Sammlungen, gespeicherte Suchen, Ordner.
//! Alles steht in `merk.json`, unter `e` je Kennung (siehe `bestand::kennung`). Die Oberfläche schickt nur Änderungen,
//! so überschreibt ein zweites Fenster nicht alles.

use super::ablage;
use crate::media::write_text;
use serde_json::{json, Map, Value};
use std::path::Path;
use std::sync::Mutex;

/// Ein Zugriff nach dem anderen; true = in dieser Sitzung liegt schon eine Sicherung.
static SPERRE: Mutex<bool> = Mutex::new(false);

pub fn lesen() -> Result<Value, String> {
    let _s = SPERRE.lock().unwrap();
    hole(&ablage()?)
}

fn als_objekt(p: &Path) -> Option<Value> {
    serde_json::from_slice::<Value>(&std::fs::read(p).ok()?).ok().filter(Value::is_object)
}

/// Ist die Datei beschädigt, wird sie zur Seite gelegt und die Sicherung genommen. Nichts wird überschrieben.
fn hole(d: &Path) -> Result<Value, String> {
    let (jetzt, alt) = (d.join("merk.json"), d.join("merk.alt.json"));
    if let Some(v) = als_objekt(&jetzt) {
        return Ok(v);
    }
    if jetzt.exists() {
        std::fs::read(&jetzt).map_err(|e| format!("{}: {e}", jetzt.display()))?; // nur gesperrt, nicht beschädigt
        let ziel = (1..1000).map(|n| d.join(format!("merk.defekt-{n}.json"))).find(|p| !p.exists()).ok_or("Zu viele beschädigte Merkdateien.")?;
        std::fs::rename(&jetzt, ziel).map_err(|e| format!("{}: {e}", jetzt.display()))?;
    }
    Ok(als_objekt(&alt).unwrap_or_else(|| json!({})))
}

/// `{"e": {"kennung": {…} oder null}, "ordner": […], …}`: unter `e` einzelne Einträge ersetzen, sonst den ganzen Teil.
pub fn aendern(teile: &Value) -> Result<Value, String> {
    let mut gesichert = SPERRE.lock().unwrap();
    let d = ablage()?;
    schreibe(&d, teile, &mut gesichert).map(|_| Value::Null)
}

fn schreibe(d: &Path, teile: &Value, gesichert: &mut bool) -> Result<(), String> {
    let mut v = hole(d)?;
    let (Some(alles), Some(neu)) = (v.as_object_mut(), teile.as_object()) else { return Err("Nichts zu merken.".into()) };
    for (k, w) in neu {
        if k == "e" {
            let e = alles.entry("e").or_insert_with(|| Value::Object(Map::new()));
            if !e.is_object() {
                *e = json!({});
            }
            let e = e.as_object_mut().unwrap();
            for (id, x) in w.as_object().into_iter().flatten() {
                if x.is_null() { e.remove(id); } else { e.insert(id.clone(), x.clone()); }
            }
        } else {
            alles.insert(k.clone(), w.clone());
        }
    }
    let p = d.join("merk.json");
    if !*gesichert && p.is_file() {
        std::fs::copy(&p, d.join("merk.alt.json")).map_err(|e| format!("{}: {e}", p.display()))?;
    }
    *gesichert = true;
    write_text(&p, &serde_json::to_string(&v).map_err(|e| e.to_string())?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nur_aenderungen_und_nichts_geht_verloren() {
        let d = std::env::temp_dir().join(format!("g2p-merk-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let mut g = false;
        schreibe(&d, &json!({ "e": { "a": { "s": 5 }, "b": { "n": "ü" } }, "ordner": ["x"] }), &mut g).unwrap();
        schreibe(&d, &json!({ "e": { "a": null, "c": { "s": 1 } } }), &mut g).unwrap();
        assert_eq!(hole(&d).unwrap(), json!({ "e": { "b": { "n": "ü" }, "c": { "s": 1 } }, "ordner": ["x"] }));
        // neue Sitzung: vor der ersten Änderung entsteht eine Sicherung
        g = false;
        schreibe(&d, &json!({ "ordner": ["y"] }), &mut g).unwrap();
        std::fs::write(d.join("merk.json"), "{\"e\": abgeschn").unwrap();
        assert_eq!(hole(&d).unwrap()["ordner"], json!(["x"]));
        assert!(d.join("merk.defekt-1.json").is_file() && !d.join("merk.json").exists());
        std::fs::remove_dir_all(d).unwrap();
    }
}
