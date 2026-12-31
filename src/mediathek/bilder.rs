// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Vorschaubilder der Mediathek: ein Titelbild je Datei und eine Reihe zum Durchblättern. Sie hängen an der Kennung,
//! nicht am Pfad, und bleiben nach dem Umbenennen gültig. Über der Größengrenze gehen die am längsten nicht gebrauchten.

use super::{ablage, ms};
use crate::ff::{self, Ctx, Tools, CANCELLED};
use crate::jobs::BASE_ARGS;
use crate::media;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

/// Bilder zum Durchblättern je Datei.
const REIHE: usize = 10;
const MB: u64 = 1 << 20;
static GRENZE: AtomicU64 = AtomicU64::new(300 * MB);
static NEU: AtomicUsize = AtomicUsize::new(0);
static ALLE: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);
/// Durchgeblättert wird immer nur eine Datei; die nächste bricht die vorige ab.
static BLAETTERN: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);

pub fn ende() {
    for s in [&ALLE, &BLAETTERN] {
        if let Some(c) = s.lock().unwrap().take() {
            c.cancel();
        }
    }
}

fn ordner() -> Result<PathBuf, String> {
    let d = ablage()?.join("bilder");
    std::fs::create_dir_all(&d).map_err(|e| format!("{}: {e}", d.display()))?;
    Ok(d)
}

/// Kennungen kommen aus `bestand::kennung`; alles andere hat im Dateinamen nichts verloren.
fn sauber(k: &str) -> Result<&str, String> {
    if k.len() == 16 && k.bytes().all(|b| b.is_ascii_hexdigit()) { Ok(k) } else { Err("Für diese Datei gibt es kein Vorschaubild.".into()) }
}

/// Schon da? Dann als benutzt vermerken, höchstens einmal am Tag.
fn vorhanden(p: &Path) -> bool {
    let Ok(m) = p.metadata() else { return false };
    if m.modified().ok().and_then(|t| t.elapsed().ok()).is_some_and(|a| a.as_secs() > 86400) {
        let _ = std::fs::File::options().write(true).open(p).and_then(|f| f.set_modified(SystemTime::now()));
    }
    m.len() > 0
}

/// Ein Bild von der Stelle `t`; das Schlüsselbild davor genügt. Nur wenn das nichts taugt, wird bis genau dorthin entschlüsselt (langsam).
fn hole(tools: &Tools, ctx: &Ctx, src: &Path, t: f64, hoehe: u32, ziel: &Path) -> Result<(), String> {
    static N: AtomicUsize = AtomicUsize::new(0);
    let teil = ziel.with_extension(format!("{}-{}.neu.jpg", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let (zeit, filter) = (format!("{t:.3}"), format!("scale=-2:{hoehe},format=yuvj420p"));
    let bild = |schnell: bool| {
        let mut c = ff::cmd(&tools.ffmpeg);
        c.args(BASE_ARGS).args(["-threads", "2"]);
        if schnell {
            c.args(["-noaccurate_seek", "-skip_frame", "nokey"]); // das Keyframe davor genügt
        }
        c.args(["-ss", &zeit]).arg("-i").arg(src);
        c.args(["-map", "0:V:0", "-an", "-sn", "-dn", "-frames:v", "1", "-update", "1", "-vf", &filter, "-c:v", "mjpeg", "-q:v", "5"]).arg(&teil);
        ff::run(Some(ctx), c).and_then(|_| if teil.is_file() { Ok(()) } else { Err("An dieser Stelle gibt es kein Bild.".to_string()) })
    };
    let r = if media::schluesselbild(tools, ctx, src, t, hoehe, &teil) {
        if media::einfarbig(&teil) && t > 0.0 {
            let _ = bild(false); // klappt es nicht, bleibt das einfarbige
        }
        Ok(())
    } else {
        match bild(true) {
            Err(e) if e != CANCELLED => bild(false),
            r => r,
        }
    }
    .and_then(|_| std::fs::rename(&teil, ziel).map_err(|e| format!("{}: {e}", ziel.display())));
    if r.is_err() {
        let _ = std::fs::remove_file(&teil);
    }
    if NEU.fetch_add(1, Ordering::Relaxed) % 500 == 499 {
        std::thread::spawn(pflege);
    }
    r
}

/// Titelbild, 180 Punkte hoch, aus dem ersten Drittel (am Anfang ist oft Schwarz).
pub fn bild(tools: &Tools, src: &Path, k: &str, dauer: f64) -> Result<PathBuf, String> {
    let ziel = ordner()?.join(format!("{}.jpg", sauber(k)?));
    if !vorhanden(&ziel) {
        let ctx = ALLE.lock().unwrap().get_or_insert_default().clone();
        hole(tools, &ctx, src, dauer.max(0.0) * 0.3, 180, &ziel)?;
    }
    Ok(ziel)
}

/// Die Bilder zum Durchblättern, gleichmäßig über die Datei verteilt.
pub fn streifen(tools: &Tools, src: &Path, k: &str, dauer: f64) -> Result<Vec<PathBuf>, String> {
    let (d, k) = (ordner()?, sauber(k)?);
    let alle: Vec<PathBuf> = (0..REIHE).map(|n| d.join(format!("{k}-{n:02}.jpg"))).collect();
    if alle.iter().all(|p| vorhanden(p)) {
        return Ok(alle);
    }
    let ctx = Arc::new(Ctx::default());
    if let Some(alt) = BLAETTERN.lock().unwrap().replace(ctx.clone()) {
        alt.cancel();
    }
    std::thread::scope(|s| {
        for (n, ziel) in alle.iter().enumerate().filter(|(_, p)| !vorhanden(p)) {
            let ctx = &ctx;
            s.spawn(move || {
                let _ = hole(tools, ctx, src, dauer.max(0.0) * (n as f64 + 0.5) / REIHE as f64, 180, ziel);
            });
        }
    });
    // Hat ein Video kaum Schlüsselbilder, wäre das Durchblättern ein Standbild
    let _ = media::beweglich(tools, &ctx, src, dauer, 180, &alle); // klappt es nicht, bleibt es beim Standbild
    if ctx.cancelled() {
        return Err(CANCELLED.into());
    }
    let da: Vec<PathBuf> = alle.into_iter().filter(|p| p.is_file()).collect();
    if da.is_empty() { Err("Aus dieser Datei ließ sich kein Bild holen.".into()) } else { Ok(da) }
}

fn dateien() -> Vec<(u64, u64, PathBuf)> {
    let Ok(d) = ordner() else { return Vec::new() };
    std::fs::read_dir(d).map(|rd| rd.flatten().filter_map(|f| f.metadata().ok().map(|m| (ms(m.modified()), m.len(), f.path()))).collect()).unwrap_or_default()
}

/// Über der Grenze die ältesten Bilder wegräumen, bis wieder ein Fünftel frei ist.
pub fn pflege() {
    aufraeumen(dateien(), GRENZE.load(Ordering::Relaxed));
}

fn aufraeumen(mut l: Vec<(u64, u64, PathBuf)>, grenze: u64) {
    let mut summe: u64 = l.iter().map(|x| x.1).sum();
    if summe <= grenze {
        return;
    }
    l.sort();
    for (_, s, p) in l {
        if summe <= grenze / 5 * 4 {
            return;
        }
        if std::fs::remove_file(p).is_ok() {
            summe -= s;
        }
    }
}

pub fn stand() -> Result<Value, String> {
    let l = dateien();
    Ok(json!({ "anzahl": l.len(), "bytes": l.iter().map(|x| x.1).sum::<u64>(), "grenze": GRENZE.load(Ordering::Relaxed) }))
}

pub fn grenze(mb: u64) -> Result<Value, String> {
    GRENZE.store(mb.clamp(50, 10_000) * MB, Ordering::Relaxed);
    std::thread::spawn(pflege);
    Ok(Value::Null)
}

pub fn leeren() -> Result<Value, String> {
    aufraeumen(dateien(), 0);
    stand()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grenze_raeumt_das_aelteste_weg() {
        let d = std::env::temp_dir().join(format!("g2p-mbilder-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let l: Vec<_> = (0..10u64).map(|i| { let p = d.join(format!("{i}.jpg")); std::fs::write(&p, [0; 100]).unwrap(); (i, 100, p) }).collect();
        aufraeumen(l.clone(), 1000);
        assert!(l.iter().all(|x| x.2.exists()), "genau an der Grenze bleibt alles");
        aufraeumen(l.clone(), 900);
        assert_eq!(l.iter().map(|x| x.2.exists()).collect::<Vec<_>>(), [false, false, false, true, true, true, true, true, true, true]);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn nur_echte_kennungen() {
        assert!(sauber("0123456789abcdef").is_ok());
        for k in ["", "leer", r"..\..\weg", "0123456789abcdeg"] {
            assert!(sauber(k).is_err(), "{k}");
        }
    }

    #[test]
    fn titelbild_und_reihe() {
        let Some((tools, d, src)) = crate::jobs::tests::clip("mbild") else { return };
        let k = super::super::bestand::kennung(&src, src.metadata().unwrap().len()).unwrap();
        let b = bild(&tools, &src, &k, 3.0).unwrap();
        assert!(b.metadata().unwrap().len() > 500);
        let r = streifen(&tools, &src, &k, 3.0).unwrap();
        assert!(r.len() == REIHE && r.iter().all(|p| p.is_file()), "{r:?}");
        r.iter().chain([&b]).for_each(|p| std::fs::remove_file(p).unwrap());
        // Nur ein Schlüsselbild ganz am Anfang: Das Titelbild kommt trotzdem, und beim Durchblättern bewegt sich etwas
        let eins = d.join("ein Schlüsselbild.mkv");
        let mut c = ff::cmd(&tools.ffmpeg);
        c.args(["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=4", "-vf", "fade=in:d=0.5", "-c:v", "mpeg4", "-g", "600", "-sc_threshold", "1000000000", "-bf", "0"]).arg(&eins);
        ff::run(None, c).unwrap();
        let k = "00000000000000e1";
        assert!(bild(&tools, &eins, k, 4.0).unwrap().metadata().unwrap().len() > 2000, "nicht das Schwarz vom Anfang");
        let r = streifen(&tools, &eins, k, 4.0).unwrap();
        assert!(r.len() == REIHE && r.windows(2).all(|p| std::fs::read(&p[0]).unwrap() != std::fs::read(&p[1]).unwrap()));
        r.iter().for_each(|p| std::fs::remove_file(p).unwrap());
        std::fs::remove_dir_all(d).unwrap();
    }
}
