// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Helfer fuer die Warteschlange (`ui/namen.js`, `ui/doppelt.js`, `ui/fenster.js`): Aufnahmedatum, Bildabdruck, Energie.
use crate::ff::{self, Ctx, Tools, CANCELLED};
use crate::jobs::BASE_ARGS;
use crate::module::{unbekannt, Api};
use crate::win;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::collections::BTreeMap;
use std::os::windows::fs::MetadataExt;
use std::sync::atomic::{AtomicUsize, Ordering, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

pub mod befehlszeile;
pub mod lage;
pub mod lauf;
pub mod ordner;
pub mod originale;
pub mod symbol;

/// Es laeuft hoechstens eine Suche nach Doppelten; „stopp“ und das Programmende brechen sie ab.
static LAUF: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);

pub fn ende() {
    symbol::weg();
    ordner::ende();
    abbrechen();
}

fn abbrechen() {
    if let Some(ctx) = LAUF.lock().unwrap().take() {
        ctx.cancel();
    }
}

pub fn befehl(api: &Api, name: &str, a: &Value) -> Result<Value, String> {
    let pfad = Path::new(a["pfad"].as_str().unwrap_or_default());
    match name {
        "aufnahme" => aufnahme(api.tools()?, pfad),
        "lesen" => lesen(api.tools()?, a),
        "abdruck" => {
            let zeiten: Vec<f64> = a["zeiten"].as_array().into_iter().flatten().filter_map(Value::as_f64).filter(|t| t.is_finite() && *t >= 0.0).take(40).collect();
            let ctx = LAUF.lock().unwrap().get_or_insert_default().clone();
            Ok(json!(abdruck(api.tools()?, &ctx, pfad, &zeiten)?))
        }
        "stopp" => {
            abbrechen();
            Ok(Value::Null)
        }
        "energie" => {
            let (schlaf, ruhe) = win::ruhe_moeglich();
            Ok(json!({ "schlaf": schlaf, "ruhe": ruhe }))
        }
        "akzent" => Ok(json!(lage::akzent())),
        "lage" => Ok(lage::jetzt(&texte(&a["programme"]))),
        "symbol" => symbol::setze(a, &api.melden),
        "unterbrochen" => Ok(lauf::unterbrochen()),
        "unterbrochen_erledigt" => lauf::erledigt(&texte(&a["loeschen"])),
        "sicherung_zurueck" => lauf::zurueck(pfad),
        "sichern_in" => {
            originale::sichern_in((a["an"] == true).then(|| PathBuf::from(a["ordner"].as_str().unwrap_or_default().trim())));
            Ok(Value::Null)
        }
        "originale" => Ok(originale::liste()),
        "original_zurueck" => originale::zurueck(a["t"].as_u64().unwrap_or(0)),
        "originale_wegraeumen" => originale::wegraeumen(&zeiten(&a["t"])),
        "originale_vergessen" => originale::vergiss(&zeiten(&a["t"])),
        "neuer_ordner" => ordner::anlegen(pfad),
        "ordner_weg" => ordner::wegnehmen(pfad),
        "ordner_pruefe" => Ok(ordner::pruefe(pfad, Path::new(a["nach"].as_str().unwrap_or_default()))),
        "ordner_bewege" => ordner::bewege(&api.melden, pfad, Path::new(a["nach"].as_str().unwrap_or_default())),
        "ordner_abbrechen" => {
            ordner::ende();
            Ok(Value::Null)
        }
        "ablage" => win::ablage_lesen().map(|a| json!({ "pfade": a.pfade, "ausgeschnitten": a.ausgeschnitten, "eigen": a.eigen, "nr": a.nr })),
        "eigenes_programm" => eigenes_programm(pfad, &texte(&a["angaben"])),
        "programmpfad" => std::env::current_exe().map(|p| json!(p)).map_err(|e| e.to_string()),
        "wach" => win::wach_halten(a["an"] == true).map(|_| Value::Null),
        _ => unbekannt(name),
    }
}

fn texte(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).collect()
}

fn zeiten(v: &Value) -> Vec<u64> {
    v.as_array().into_iter().flatten().filter_map(Value::as_u64).collect()
}

/// Vom Nutzer eingetragenes Programm nach der Arbeit starten. Ohne Shell: Angaben kommen einzeln an, nichts darin wird ausgefuehrt.
fn eigenes_programm(pfad: &Path, angaben: &[String]) -> Result<Value, String> {
    let ext = crate::jobs::ext_of(pfad);
    if !pfad.is_absolute() || !pfad.is_file() {
        return Err(format!("Das eigene Programm wurde nicht gefunden: {}", pfad.display()));
    }
    if !["exe", "com", "bat", "cmd"].contains(&ext.as_str()) {
        return Err("Starten lassen sich nur .exe, .com, .bat und .cmd.".into());
    }
    let mut c = std::process::Command::new(pfad);
    c.args(angaben).stdin(std::process::Stdio::null());
    if let Some(d) = pfad.parent() {
        c.current_dir(d);
    }
    c.spawn().map(|p| json!(p.id())).map_err(|e| format!("{} ließ sich nicht starten: {e}", pfad.display()))
}

/// Schon gelesene Angaben je Pfad: Größe, Zeit, Angaben
static GELESEN: Mutex<BTreeMap<PathBuf, (u64, u64, Value)>> = Mutex::new(BTreeMap::new());

/// `{"pfade": […]}` → je Datei `{ groesse, zeit, info }` oder `{ fehler: "weg" | "wolke" | "unlesbar" }`, in derselben Reihenfolge. Ändert nichts.
fn lesen(tools: &Tools, a: &Value) -> Result<Value, String> {
    let l: Vec<String> = serde_json::from_value(a["pfade"].clone()).map_err(|e| e.to_string())?;
    let (n, raus) = (AtomicUsize::new(0), Mutex::new(vec![Value::Null; l.len()]));
    let eine = |p: &Path| -> Result<Value, &'static str> {
        let m = p.metadata().map_err(|_| "weg")?;
        if m.file_attributes() & 0x0040_1000 != 0 {
            return Err("wolke"); // liegt nur online: Lesen würde alles herunterladen
        }
        let zeit = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
        let alt = GELESEN.lock().unwrap().get(p).filter(|(g, z, _)| (*g, *z) == (m.len(), zeit) && zeit > 0).map(|x| x.2.clone());
        let info = match alt.or_else(|| crate::mediathek::bekannt(p)) {
            Some(i) => i,
            None => {
                let i = json!(ff::probe(tools, None, p).map_err(|_| "unlesbar")?);
                let mut g = GELESEN.lock().unwrap();
                if g.len() >= 20_000 {
                    g.clear();
                }
                g.insert(p.to_path_buf(), (m.len(), zeit, i.clone()));
                i
            }
        };
        Ok(json!({ "groesse": m.len(), "zeit": zeit, "info": info }))
    };
    std::thread::scope(|s| {
        for _ in 0..std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(2, 8) {
            s.spawn(|| loop {
                let i = n.fetch_add(1, Relaxed);
                let Some(p) = l.get(i) else { break };
                let v = eine(Path::new(p)).unwrap_or_else(|f| json!({ "fehler": f }));
                raus.lock().unwrap()[i] = v;
            });
        }
    });
    Ok(json!(raus.into_inner().unwrap()))
}

/// Aufnahmezeit laut Datei (Text mit Zeitzone) und Aenderungszeit der Datei (Millisekunden) als Ersatz.
fn aufnahme(tools: &Tools, pfad: &Path) -> Result<Value, String> {
    let datei = pfad.metadata().and_then(|m| m.modified()).map_err(|e| format!("{}: {e}", pfad.display()))?;
    let mut c = ff::cmd(&tools.ffprobe);
    c.args(["-v", "error", "-show_entries", "format_tags=creation_time,com.apple.quicktime.creationdate", "-of", "json"]).arg(pfad);
    let text = ff::run(None, c).map(|o| o.stdout).unwrap_or_default();
    Ok(json!({ "aufnahme": zeit_aus(&text), "datei": datei.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64) }))
}

/// Apple schreibt die Ortszeit extra dazu, die gilt zuerst. Kameras ohne gestellte Uhr melden 1904 oder 1970: das zaehlt nicht.
fn zeit_aus(text: &str) -> Option<String> {
    let d: Value = serde_json::from_str(text).ok()?;
    ["com.apple.quicktime.creationdate", "creation_time"].iter().find_map(|k| {
        let t = d["format"]["tags"][*k].as_str()?;
        (t.get(..4)?.parse::<u32>().ok()? >= 1990).then(|| t.to_string())
    })
}

const KANTE: usize = 16;

/// Zu jeder Zeit das Bild als 16 × 16 Graustufen (512 Zeichen hexadezimal). Leer, wo es kein Bild gibt.
fn abdruck(tools: &Tools, ctx: &Ctx, pfad: &Path, zeiten: &[f64]) -> Result<Vec<String>, String> {
    let next = AtomicUsize::new(0);
    let out = Mutex::new(vec![String::new(); zeiten.len()]);
    std::thread::scope(|s| {
        for _ in 0..zeiten.len().min(4) {
            s.spawn(|| loop {
                let k = next.fetch_add(1, Ordering::Relaxed);
                if k >= zeiten.len() || ctx.cancelled() {
                    return;
                }
                let mut c = ff::cmd(&tools.ffmpeg);
                c.args(BASE_ARGS).args(["-ss", &format!("{:.3}", zeiten[k])]).arg("-i").arg(pfad);
                c.args(["-map", "0:V:0", "-an", "-sn", "-dn", "-frames:v", "1", "-vf", &format!("scale={KANTE}:{KANTE}:flags=area,format=gray"), "-f", "rawvideo", "-"]);
                let mut bild = Vec::new();
                // Hinter dem letzten Bild liefert ffmpeg nichts: dann bleibt die Stelle leer
                if ff::run_bytes(ctx, c, |b| bild.extend_from_slice(b)).is_ok() && bild.len() == KANTE * KANTE {
                    out.lock().unwrap()[k] = bild.iter().map(|b| format!("{b:02x}")).collect();
                }
            });
        }
    });
    if ctx.cancelled() {
        return Err(CANCELLED.into());
    }
    Ok(out.into_inner().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aufnahmezeit_lesen() {
        assert_eq!(zeit_aus(r#"{"format":{"tags":{"creation_time":"2026-11-08T17:12:00.000000Z"}}}"#).as_deref(), Some("2026-11-08T17:12:00.000000Z"));
        assert_eq!(zeit_aus(r#"{"format":{"tags":{"creation_time":"2026-11-08T17:12:00Z","com.apple.quicktime.creationdate":"2026-11-08T18:12:00+0100"}}}"#).as_deref(), Some("2026-11-08T18:12:00+0100"));
        assert_eq!(zeit_aus(r#"{"format":{"tags":{"creation_time":"1970-01-01T00:00:00Z"}}}"#), None);
        assert_eq!(zeit_aus(r#"{"format":{}}"#), None);
        assert_eq!(zeit_aus(""), None);
    }

    #[test]
    fn eigenes_programm_nur_mit_vollem_pfad_und_ohne_shell() {
        let d = std::env::temp_dir().join(format!("g2p-eigenes-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let (bat, raus) = (d.join("fertig ü.cmd"), d.join("raus.txt"));
        std::fs::write(&bat, "@echo off\r\necho %~1>raus.txt\r\n").unwrap();
        for p in [Path::new("notepad.exe"), &d.join("fehlt.exe"), &d] {
            assert!(eigenes_programm(p, &[]).is_err(), "{}", p.display());
        }
        std::fs::write(d.join("x.ps1"), "").unwrap();
        assert!(eigenes_programm(&d.join("x.ps1"), &[]).is_err());
        eigenes_programm(&bat, &["a & echo boese>boese.txt".into()]).unwrap();
        for _ in 0..50 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            if raus.metadata().is_ok_and(|m| m.len() > 0) {
                break;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(raus.exists(), "nicht gestartet");
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// Echte Datei: gleiche Stelle = gleicher Abdruck trotz anderer Groesse und anderem Format, hinter dem Ende leer.
    #[test]
    fn abdruck_erkennt_dasselbe_bild() {
        let Some((tools, d, src)) = crate::jobs::tests::clip("abdruck") else { return };
        let klein = d.join("klein.avi");
        let mut c = ff::cmd(&tools.ffmpeg);
        c.args(BASE_ARGS).arg("-i").arg(&src).args(["-vf", "scale=200:150", "-c:v", "mjpeg", "-q:v", "8"]).arg(&klein);
        ff::run(None, c).unwrap();
        let ctx = Ctx::default();
        let (a, b) = (abdruck(&tools, &ctx, &src, &[0.5, 2.0, 99.0]).unwrap(), abdruck(&tools, &ctx, &klein, &[0.5, 2.0]).unwrap());
        assert!(a[0].len() == 512 && a[2].is_empty(), "{:?}", a.iter().map(String::len).collect::<Vec<_>>());
        let abstand = |x: &str, y: &str| (0..256).map(|i| { let z = |s: &str| i32::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap(); (z(x) - z(y)).abs() }).sum::<i32>() / 256;
        assert!(abstand(&a[0], &b[0]) < 6 && abstand(&a[1], &b[1]) < 6, "{} {}", abstand(&a[0], &b[0]), abstand(&a[1], &b[1]));
        ctx.cancel();
        assert_eq!(abdruck(&tools, &ctx, &src, &[0.5]).unwrap_err(), CANCELLED);
        std::fs::remove_dir_all(d).unwrap();
    }
}
