// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Helpers for the queue (`ui/output-name.js`, `ui/duplicates.js`, `ui/window.js`): recording date, picture fingerprint, power.
use crate::ff::{self, Ctx, Tools, CANCELLED};
use crate::jobs::BASE_ARGS;
use crate::module::{unknown, Api};
use crate::win;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::collections::BTreeMap;
use std::os::windows::fs::MetadataExt;
use std::sync::atomic::{AtomicUsize, Ordering, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

pub mod command_line;
pub mod system_state;
pub mod recovery;
pub mod folders;
pub mod originals;
pub mod tray;

/// At most one search for duplicates is running; "stopp" and the end of the program cancel it.
static RUNNING: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);

pub fn end() {
    tray::remove();
    folders::end();
    cancel();
}

fn cancel() {
    if let Some(ctx) = RUNNING.lock().unwrap().take() {
        ctx.cancel();
    }
}

pub fn command(api: &Api, name: &str, a: &Value) -> Result<Value, String> {
    let path = Path::new(a["pfad"].as_str().unwrap_or_default());
    match name {
        "aufnahme" => recording_time(api.tools()?, path),
        "lesen" => read_details(api.tools()?, a),
        "abdruck" => {
            let times: Vec<f64> = a["zeiten"].as_array().into_iter().flatten().filter_map(Value::as_f64).filter(|t| t.is_finite() && *t >= 0.0).take(40).collect();
            let ctx = RUNNING.lock().unwrap().get_or_insert_default().clone();
            Ok(json!(fingerprint(api.tools()?, &ctx, path, &times)?))
        }
        "stopp" => {
            cancel();
            Ok(Value::Null)
        }
        "energie" => {
            let (can_sleep, can_hibernate) = win::sleep_possible();
            Ok(json!({ "schlaf": can_sleep, "ruhe": can_hibernate }))
        }
        "akzent" => Ok(json!(system_state::accent())),
        "lage" => Ok(system_state::state_now(&texts(&a["programme"]))),
        "symbol" => tray::set(a, &api.emit),
        "unterbrochen" => Ok(recovery::interrupted()),
        "unterbrochen_erledigt" => recovery::settle(&texts(&a["loeschen"])),
        "sicherung_zurueck" => recovery::restore(path),
        "sichern_in" => {
            originals::back_up_to((a["an"] == true).then(|| PathBuf::from(a["ordner"].as_str().unwrap_or_default().trim())));
            Ok(Value::Null)
        }
        "originale" => Ok(originals::list()),
        "original_zurueck" => originals::restore(a["t"].as_u64().unwrap_or(0)),
        "originale_wegraeumen" => originals::recycle_backups(&times(&a["t"])),
        "originale_vergessen" => originals::forget(&times(&a["t"])),
        "neuer_ordner" => folders::create(path),
        "ordner_weg" => folders::remove(path),
        "ordner_pruefe" => Ok(folders::check(path, Path::new(a["nach"].as_str().unwrap_or_default()))),
        "ordner_bewege" => folders::move_folder(&api.emit, path, Path::new(a["nach"].as_str().unwrap_or_default())),
        "ordner_abbrechen" => {
            folders::end();
            Ok(Value::Null)
        }
        "ablage" => win::read_clipboard().map(|a| json!({ "pfade": a.paths, "ausgeschnitten": a.was_cut, "eigen": a.own, "nr": a.number })),
        "eigenes_programm" => custom_program(path, &texts(&a["angaben"])),
        "programmpfad" => std::env::current_exe().map(|p| json!(p)).map_err(|e| e.to_string()),
        "wach" => win::keep_awake(a["an"] == true).map(|_| Value::Null),
        _ => unknown(name),
    }
}

fn texts(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).collect()
}

fn times(v: &Value) -> Vec<u64> {
    v.as_array().into_iter().flatten().filter_map(Value::as_u64).collect()
}

/// Start the program the user entered after the work. Without a shell: arguments arrive one by one, nothing in them is executed.
fn custom_program(path: &Path, args: &[String]) -> Result<Value, String> {
    let ext = crate::jobs::ext_of(path);
    if !path.is_absolute() || !path.is_file() {
        return Err(format!("Das eigene Programm wurde nicht gefunden: {}", path.display()));
    }
    if !["exe", "com", "bat", "cmd"].contains(&ext.as_str()) {
        return Err("Starten lassen sich nur .exe, .com, .bat und .cmd.".into());
    }
    let mut c = std::process::Command::new(path);
    c.args(args).stdin(std::process::Stdio::null());
    if let Some(d) = path.parent() {
        c.current_dir(d);
    }
    c.spawn().map(|p| json!(p.id())).map_err(|e| format!("{} ließ sich nicht starten: {e}", path.display()))
}

/// Details already read, per path: size, time, details
static DETAILS: Mutex<BTreeMap<PathBuf, (u64, u64, Value)>> = Mutex::new(BTreeMap::new());

/// `{"pfade": […]}` → per file `{ groesse, zeit, info }` or `{ fehler: "weg" | "wolke" | "unlesbar" }` (gone, cloud, unreadable), in the same order.
/// Changes nothing.
fn read_details(tools: &Tools, a: &Value) -> Result<Value, String> {
    let l: Vec<String> = serde_json::from_value(a["pfade"].clone()).map_err(|e| e.to_string())?;
    let (n, out) = (AtomicUsize::new(0), Mutex::new(vec![Value::Null; l.len()]));
    let one = |p: &Path| -> Result<Value, &'static str> {
        let m = p.metadata().map_err(|_| "weg")?;
        if m.file_attributes() & 0x0040_1000 != 0 {
            return Err("wolke"); // only online: reading would download everything
        }
        let time = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
        let old = DETAILS.lock().unwrap().get(p).filter(|(g, z, _)| (*g, *z) == (m.len(), time) && time > 0).map(|x| x.2.clone());
        let info = match old.or_else(|| crate::library::known(p)) {
            Some(i) => i,
            None => {
                let i = json!(ff::probe(tools, None, p).map_err(|_| "unlesbar")?);
                let mut g = DETAILS.lock().unwrap();
                if g.len() >= 20_000 {
                    g.clear();
                }
                g.insert(p.to_path_buf(), (m.len(), time, i.clone()));
                i
            }
        };
        Ok(json!({ "groesse": m.len(), "zeit": time, "info": info }))
    };
    std::thread::scope(|s| {
        for _ in 0..std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(2, 8) {
            s.spawn(|| loop {
                let i = n.fetch_add(1, Relaxed);
                let Some(p) = l.get(i) else { break };
                let v = one(Path::new(p)).unwrap_or_else(|f| json!({ "fehler": f }));
                out.lock().unwrap()[i] = v;
            });
        }
    });
    Ok(json!(out.into_inner().unwrap()))
}

/// Recording time according to the file (text with time zone), and the modification time of the file (milliseconds) as a substitute.
fn recording_time(tools: &Tools, path: &Path) -> Result<Value, String> {
    let file = path.metadata().and_then(|m| m.modified()).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut c = ff::cmd(&tools.ffprobe);
    c.args(["-v", "error", "-show_entries", "format_tags=creation_time,com.apple.quicktime.creationdate", "-of", "json"]).arg(path);
    let text = ff::run(None, c).map(|o| o.stdout).unwrap_or_default();
    Ok(json!({ "aufnahme": time_from(&text), "datei": file.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64) }))
}

/// Apple writes the local time in addition, that one goes first. Cameras whose clock was never set report 1904 or 1970: that doesn't count.
fn time_from(text: &str) -> Option<String> {
    let d: Value = serde_json::from_str(text).ok()?;
    ["com.apple.quicktime.creationdate", "creation_time"].iter().find_map(|k| {
        let t = d["format"]["tags"][*k].as_str()?;
        (t.get(..4)?.parse::<u32>().ok()? >= 1990).then(|| t.to_string())
    })
}

const EDGE: usize = 16;

/// For each time the frame as 16 × 16 shades of grey (512 hexadecimal characters). Empty where there is no frame.
fn fingerprint(tools: &Tools, ctx: &Ctx, path: &Path, times: &[f64]) -> Result<Vec<String>, String> {
    let next = AtomicUsize::new(0);
    let out = Mutex::new(vec![String::new(); times.len()]);
    std::thread::scope(|s| {
        for _ in 0..times.len().min(4) {
            s.spawn(|| loop {
                let k = next.fetch_add(1, Ordering::Relaxed);
                if k >= times.len() || ctx.cancelled() {
                    return;
                }
                let mut c = ff::cmd(&tools.ffmpeg);
                c.args(BASE_ARGS).args(["-ss", &format!("{:.3}", times[k])]).arg("-i").arg(path);
                c.args(["-map", "0:V:0", "-an", "-sn", "-dn", "-frames:v", "1", "-vf", &format!("scale={EDGE}:{EDGE}:flags=area,format=gray"), "-f", "rawvideo", "-"]);
                let mut picture = Vec::new();
                // Behind the last frame ffmpeg gives nothing: the place stays empty then
                if ff::run_bytes(ctx, c, |b| picture.extend_from_slice(b)).is_ok() && picture.len() == EDGE * EDGE {
                    out.lock().unwrap()[k] = picture.iter().map(|b| format!("{b:02x}")).collect();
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
    fn recording_time_is_read() {
        assert_eq!(time_from(r#"{"format":{"tags":{"creation_time":"2026-11-08T17:12:00.000000Z"}}}"#).as_deref(), Some("2026-11-08T17:12:00.000000Z"));
        assert_eq!(time_from(r#"{"format":{"tags":{"creation_time":"2026-11-08T17:12:00Z","com.apple.quicktime.creationdate":"2026-11-08T18:12:00+0100"}}}"#).as_deref(), Some("2026-11-08T18:12:00+0100"));
        assert_eq!(time_from(r#"{"format":{"tags":{"creation_time":"1970-01-01T00:00:00Z"}}}"#), None);
        assert_eq!(time_from(r#"{"format":{}}"#), None);
        assert_eq!(time_from(""), None);
    }

    #[test]
    fn custom_program_only_with_full_path_and_without_a_shell() {
        let d = std::env::temp_dir().join(format!("g2p-eigenes-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let (bat, out) = (d.join("fertig ü.cmd"), d.join("raus.txt"));
        std::fs::write(&bat, "@echo off\r\necho %~1>raus.txt\r\n").unwrap();
        for p in [Path::new("notepad.exe"), &d.join("fehlt.exe"), &d] {
            assert!(custom_program(p, &[]).is_err(), "{}", p.display());
        }
        std::fs::write(d.join("x.ps1"), "").unwrap();
        assert!(custom_program(&d.join("x.ps1"), &[]).is_err());
        custom_program(&bat, &["a & echo boese>boese.txt".into()]).unwrap();
        for _ in 0..50 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            if out.metadata().is_ok_and(|m| m.len() > 0) {
                break;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(out.exists(), "nicht gestartet");
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// Real file: same place = same fingerprint despite another size and format, empty behind the end.
    #[test]
    fn fingerprint_recognises_the_same_picture() {
        let Some((tools, d, src)) = crate::jobs::tests::clip("abdruck") else { return };
        let small = d.join("klein.avi");
        let mut c = ff::cmd(&tools.ffmpeg);
        c.args(BASE_ARGS).arg("-i").arg(&src).args(["-vf", "scale=200:150", "-c:v", "mjpeg", "-q:v", "8"]).arg(&small);
        ff::run(None, c).unwrap();
        let ctx = Ctx::default();
        let (a, b) = (fingerprint(&tools, &ctx, &src, &[0.5, 2.0, 99.0]).unwrap(), fingerprint(&tools, &ctx, &small, &[0.5, 2.0]).unwrap());
        assert!(a[0].len() == 512 && a[2].is_empty(), "{:?}", a.iter().map(String::len).collect::<Vec<_>>());
        let distance = |x: &str, y: &str| (0..256).map(|i| { let z = |s: &str| i32::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap(); (z(x) - z(y)).abs() }).sum::<i32>() / 256;
        assert!(distance(&a[0], &b[0]) < 6 && distance(&a[1], &b[1]) < 6, "{} {}", distance(&a[0], &b[0]), distance(&a[1], &b[1]));
        ctx.cancel();
        assert_eq!(fingerprint(&tools, &ctx, &src, &[0.5]).unwrap_err(), CANCELLED);
        std::fs::remove_dir_all(d).unwrap();
    }
}
