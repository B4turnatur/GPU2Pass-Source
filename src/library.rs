// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Library: overview of all videos in the chosen folders (UI: ui/mediathek.js). Its module name, `"mediathek"`, and the names in the JSON are German.
//!  * `inventory`   scan folders, cache the details of every file, recognise files by their content
//!  * `other_files` audio and pictures from the same folders, only for the selection window
//!  * `pictures`    preview pictures on the disk, with a size limit
//!  * `notes`       stars, tags, notes, collections; never written into the video files
//!  * `idle`        how long nobody has used mouse or keyboard
//!  * `files`       move, copy, rename, recycle bin, all of it with undo
//! Without a window:  gpu2pass-open --befehl mediathek.einlesen args.json   with {"ordner":["D:\\Clips"],"warten":true}

mod other_files;
mod inventory;
mod pictures;
mod files;
pub(crate) use files::{move_into, recycle};
mod notes;
mod idle;

pub use inventory::known;

#[cfg(not(test))]
use crate::ff;
use crate::module::{unknown, Api};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// Own folder for everything the library remembers.
fn store() -> Result<PathBuf, String> {
    #[cfg(not(test))]
    let d = ff::data_dir().ok_or("Es gibt keinen Ordner, in dem sich die Mediathek etwas merken kann.")?.join("mediathek");
    #[cfg(test)] // tests never touch the real data
    let d = std::env::temp_dir().join(format!("g2p-mediathek-test-{}", std::process::id()));
    std::fs::create_dir_all(&d).map_err(|e| format!("{}: {e}", d.display()))?;
    Ok(d)
}

fn text(a: &Value, k: &str) -> String {
    a[k].as_str().unwrap_or_default().to_string()
}

fn list(a: &Value, k: &str) -> Vec<String> {
    a[k].as_array().into_iter().flatten().filter_map(Value::as_str).map(String::from).collect()
}

/// Milliseconds since 1970, 0 = unknown.
fn ms(t: std::io::Result<std::time::SystemTime>) -> u64 {
    t.ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

pub fn command(api: &Api, name: &str, a: &Value) -> Result<Value, String> {
    let path = text(a, "pfad");
    match name {
        "laden" => inventory::load(&list(a, "ordner")),
        "einlesen" => inventory::scan(api, list(a, "ordner"), a["alles"] == true, a["warten"] == true),
        "beilagen" => Ok(other_files::load(&list(a, "ordner"), &list(a, "enden"))),
        "stopp" => {
            inventory::stop();
            Ok(Value::Null)
        }
        "ruhe" => Ok(json!(idle::seconds())),
        "bild" => pictures::cover(api.tools()?, Path::new(&path), &text(a, "k"), a["dauer"].as_f64().unwrap_or(0.0)).map(|p| json!(p)),
        "streifen" => pictures::strip(api.tools()?, Path::new(&path), &text(a, "k"), a["dauer"].as_f64().unwrap_or(0.0)).map(|p| json!(p)),
        "bilder_stand" => pictures::state(),
        "bilder_grenze" => pictures::set_limit(a["mb"].as_u64().unwrap_or(300)),
        "bilder_leeren" => pictures::clear(),
        "merk" => notes::read(),
        "merke" => notes::change(&a["teile"]),
        "platz" => Ok(files::drives(&list(a, "pfade"))),
        "nur_ordner" => Ok(json!(list(a, "pfade").into_iter().filter(|p| Path::new(p).is_dir()).collect::<Vec<_>>())),
        "pruefe" => files::check(a),
        "ausfuehren" => files::execute(api, a),
        "papierkorb" => files::recycle_bin(&list(a, "pfade")),
        "schritte" => files::steps(),
        "rueckgaengig" => files::undo(api, &text(a, "id")),
        "abbrechen" => {
            files::end();
            Ok(Value::Null)
        }
        _ => unknown(name),
    }
}

/// The program ends: cancel our own background work. Must not block.
pub fn end() {
    inventory::stop();
    pictures::end();
    files::end();
}
