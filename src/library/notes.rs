// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! What the user notes about their videos: stars, favourites, tags, notes, collections, saved searches, folders.
//! Everything is in `merk.json`, below `e` per content id (see `inventory::content_id`). The UI only sends changes,
//! so a second window doesn't overwrite everything.

use super::store;
use crate::media::write_text;
use serde_json::{json, Map, Value};
use std::path::Path;
use std::sync::Mutex;

/// One access after the other; true = there already is a backup from this session.
static LOCK: Mutex<bool> = Mutex::new(false);

pub fn read() -> Result<Value, String> {
    let _s = LOCK.lock().unwrap();
    load(&store()?)
}

fn to_object(p: &Path) -> Option<Value> {
    serde_json::from_slice::<Value>(&std::fs::read(p).ok()?).ok().filter(Value::is_object)
}

/// If the file is damaged, it is put aside and the backup is used. Nothing gets overwritten.
fn load(d: &Path) -> Result<Value, String> {
    let (now, old) = (d.join("merk.json"), d.join("merk.alt.json"));
    if let Some(v) = to_object(&now) {
        return Ok(v);
    }
    if now.exists() {
        std::fs::read(&now).map_err(|e| format!("{}: {e}", now.display()))?; // only locked, not damaged
        let target = (1..1000).map(|n| d.join(format!("merk.defekt-{n}.json"))).find(|p| !p.exists()).ok_or("Zu viele beschädigte Merkdateien.")?;
        std::fs::rename(&now, target).map_err(|e| format!("{}: {e}", now.display()))?;
    }
    Ok(to_object(&old).unwrap_or_else(|| json!({})))
}

/// `{"e": {"id": {…} or null}, "ordner": […], …}`: below `e` replace single entries, otherwise the whole part.
pub fn change(parts: &Value) -> Result<Value, String> {
    let mut backed_up = LOCK.lock().unwrap();
    let d = store()?;
    write(&d, parts, &mut backed_up).map(|_| Value::Null)
}

fn write(d: &Path, parts: &Value, backed_up: &mut bool) -> Result<(), String> {
    let mut v = load(d)?;
    let (Some(everything), Some(new)) = (v.as_object_mut(), parts.as_object()) else { return Err("Nichts zu merken.".into()) };
    for (k, w) in new {
        if k == "e" {
            let e = everything.entry("e").or_insert_with(|| Value::Object(Map::new()));
            if !e.is_object() {
                *e = json!({});
            }
            let e = e.as_object_mut().unwrap();
            for (id, x) in w.as_object().into_iter().flatten() {
                if x.is_null() { e.remove(id); } else { e.insert(id.clone(), x.clone()); }
            }
        } else {
            everything.insert(k.clone(), w.clone());
        }
    }
    let p = d.join("merk.json");
    if !*backed_up && p.is_file() {
        std::fs::copy(&p, d.join("merk.alt.json")).map_err(|e| format!("{}: {e}", p.display()))?;
    }
    *backed_up = true;
    write_text(&p, &serde_json::to_string(&v).map_err(|e| e.to_string())?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_changes_and_nothing_gets_lost() {
        let d = std::env::temp_dir().join(format!("g2p-merk-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let mut g = false;
        write(&d, &json!({ "e": { "a": { "s": 5 }, "b": { "n": "ü" } }, "ordner": ["x"] }), &mut g).unwrap();
        write(&d, &json!({ "e": { "a": null, "c": { "s": 1 } } }), &mut g).unwrap();
        assert_eq!(load(&d).unwrap(), json!({ "e": { "b": { "n": "ü" }, "c": { "s": 1 } }, "ordner": ["x"] }));
        // new session: a backup is made before the first change
        g = false;
        write(&d, &json!({ "ordner": ["y"] }), &mut g).unwrap();
        std::fs::write(d.join("merk.json"), "{\"e\": abgeschn").unwrap();
        assert_eq!(load(&d).unwrap()["ordner"], json!(["x"]));
        assert!(d.join("merk.defekt-1.json").is_file() && !d.join("merk.json").exists());
        std::fs::remove_dir_all(d).unwrap();
    }
}
