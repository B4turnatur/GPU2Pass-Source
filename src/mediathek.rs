// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Mediathek: Übersicht aller Videos in den gewählten Ordnern (Oberfläche: ui/mediathek.js).
//!  * `bestand`  Ordner einlesen, Angaben je Datei zwischenspeichern, Dateien am Inhalt wiedererkennen
//!  * `beilagen` Ton und Bilder aus denselben Ordnern, nur fürs Auswahlfenster
//!  * `bilder`   Vorschaubilder auf der Platte, mit Größengrenze
//!  * `merk`     Sterne, Schlagworte, Notizen, Sammlungen – steht nie in den Videodateien
//!  * `ruhe`     wie lange niemand Maus oder Tastatur benutzt hat
//!  * `dateien`  verschieben, kopieren, umbenennen, Papierkorb, alles mit Rückgängig
//! Ohne Fenster:  gpu2pass --befehl mediathek.einlesen angaben.json   mit {"ordner":["D:\\Clips"],"warten":true}

mod beilagen;
mod bestand;
mod bilder;
mod dateien;
pub(crate) use dateien::{verschiebe, weglegen};
mod merk;
mod ruhe;

pub use bestand::bekannt;

#[cfg(not(test))]
use crate::ff;
use crate::module::{unbekannt, Api};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// Eigener Ordner für alles, was die Mediathek sich merkt.
fn ablage() -> Result<PathBuf, String> {
    #[cfg(not(test))]
    let d = ff::data_dir().ok_or("Es gibt keinen Ordner, in dem sich die Mediathek etwas merken kann.")?.join("mediathek");
    #[cfg(test)] // Tests fassen die echten Merkdaten nie an
    let d = std::env::temp_dir().join(format!("g2p-mediathek-test-{}", std::process::id()));
    std::fs::create_dir_all(&d).map_err(|e| format!("{}: {e}", d.display()))?;
    Ok(d)
}

fn text(a: &Value, k: &str) -> String {
    a[k].as_str().unwrap_or_default().to_string()
}

fn liste(a: &Value, k: &str) -> Vec<String> {
    a[k].as_array().into_iter().flatten().filter_map(Value::as_str).map(String::from).collect()
}

/// Millisekunden seit 1970, 0 = unbekannt.
fn ms(t: std::io::Result<std::time::SystemTime>) -> u64 {
    t.ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

pub fn befehl(api: &Api, name: &str, a: &Value) -> Result<Value, String> {
    let pfad = text(a, "pfad");
    match name {
        "laden" => bestand::laden(&liste(a, "ordner")),
        "einlesen" => bestand::einlesen(api, liste(a, "ordner"), a["alles"] == true, a["warten"] == true),
        "beilagen" => Ok(beilagen::laden(&liste(a, "ordner"), &liste(a, "enden"))),
        "stopp" => {
            bestand::stopp();
            Ok(Value::Null)
        }
        "ruhe" => Ok(json!(ruhe::sekunden())),
        "bild" => bilder::bild(api.tools()?, Path::new(&pfad), &text(a, "k"), a["dauer"].as_f64().unwrap_or(0.0)).map(|p| json!(p)),
        "streifen" => bilder::streifen(api.tools()?, Path::new(&pfad), &text(a, "k"), a["dauer"].as_f64().unwrap_or(0.0)).map(|p| json!(p)),
        "bilder_stand" => bilder::stand(),
        "bilder_grenze" => bilder::grenze(a["mb"].as_u64().unwrap_or(300)),
        "bilder_leeren" => bilder::leeren(),
        "merk" => merk::lesen(),
        "merke" => merk::aendern(&a["teile"]),
        "platz" => Ok(dateien::laufwerke(&liste(a, "pfade"))),
        "nur_ordner" => Ok(json!(liste(a, "pfade").into_iter().filter(|p| Path::new(p).is_dir()).collect::<Vec<_>>())),
        "pruefe" => dateien::pruefe(a),
        "ausfuehren" => dateien::ausfuehren(api, a),
        "papierkorb" => dateien::papierkorb(&liste(a, "pfade")),
        "schritte" => dateien::schritte(),
        "rueckgaengig" => dateien::rueckgaengig(api, &text(a, "id")),
        "abbrechen" => {
            dateien::ende();
            Ok(Value::Null)
        }
        _ => unbekannt(name),
    }
}

/// Das Programm endet: eigene Hintergrundarbeit abbrechen. Darf nicht blockieren.
pub fn ende() {
    bestand::stopp();
    bilder::ende();
    dateien::ende();
}
