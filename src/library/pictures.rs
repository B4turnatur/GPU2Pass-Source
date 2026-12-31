// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Preview pictures of the library: a cover per file and a series to flip through. They depend on the content id,
//! not on the path, and stay valid after renaming. Above the size limit those go that weren't used for the longest time.

use super::{store, ms};
use crate::ff::{self, Ctx, Tools, CANCELLED};
use crate::jobs::BASE_ARGS;
use crate::media;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

/// Pictures to flip through per file.
const SERIES: usize = 10;
const MB: u64 = 1 << 20;
static LIMIT: AtomicU64 = AtomicU64::new(300 * MB);
static NEW: AtomicUsize = AtomicUsize::new(0);
static FILLING: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);
/// Only one file is flipped through at a time; the next one cancels the previous one.
static BROWSING: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);

pub fn end() {
    for s in [&FILLING, &BROWSING] {
        if let Some(c) = s.lock().unwrap().take() {
            c.cancel();
        }
    }
}

fn folder() -> Result<PathBuf, String> {
    let d = store()?.join("bilder");
    std::fs::create_dir_all(&d).map_err(|e| format!("{}: {e}", d.display()))?;
    Ok(d)
}

/// Ids come from `inventory::content_id`; anything else has no business in a file name.
fn valid_id(k: &str) -> Result<&str, String> {
    if k.len() == 16 && k.bytes().all(|b| b.is_ascii_hexdigit()) { Ok(k) } else { Err("Für diese Datei gibt es kein Vorschaubild.".into()) }
}

/// Already there? Then mark it as used, at most once a day.
fn present(p: &Path) -> bool {
    let Ok(m) = p.metadata() else { return false };
    if m.modified().ok().and_then(|t| t.elapsed().ok()).is_some_and(|a| a.as_secs() > 86400) {
        let _ = std::fs::File::options().write(true).open(p).and_then(|f| f.set_modified(SystemTime::now()));
    }
    m.len() > 0
}

/// A picture from the place `t`; the key frame before it is enough. Only if that is no good, it decodes up to exactly there (slow).
fn fetch(tools: &Tools, ctx: &Ctx, src: &Path, t: f64, height: u32, target: &Path) -> Result<(), String> {
    static N: AtomicUsize = AtomicUsize::new(0);
    let partial = target.with_extension(format!("{}-{}.neu.jpg", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let (time, filter) = (format!("{t:.3}"), format!("scale=-2:{height},format=yuvj420p"));
    let grab = |fast: bool| {
        let mut c = ff::cmd(&tools.ffmpeg);
        c.args(BASE_ARGS).args(["-threads", "2"]);
        if fast {
            c.args(["-noaccurate_seek", "-skip_frame", "nokey"]); // the key frame before it is enough
        }
        c.args(["-ss", &time]).arg("-i").arg(src);
        c.args(["-map", "0:V:0", "-an", "-sn", "-dn", "-frames:v", "1", "-update", "1", "-vf", &filter, "-c:v", "mjpeg", "-q:v", "5"]).arg(&partial);
        ff::run(Some(ctx), c).and_then(|_| if partial.is_file() { Ok(()) } else { Err("An dieser Stelle gibt es kein Bild.".to_string()) })
    };
    let r = if media::key_frame(tools, ctx, src, t, height, &partial) {
        if media::single_colour(&partial) && t > 0.0 {
            let _ = grab(false); // if that fails, the one with a single colour stays
        }
        Ok(())
    } else {
        match grab(true) {
            Err(e) if e != CANCELLED => grab(false),
            r => r,
        }
    }
    .and_then(|_| std::fs::rename(&partial, target).map_err(|e| format!("{}: {e}", target.display())));
    if r.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    if NEW.fetch_add(1, Ordering::Relaxed) % 500 == 499 {
        std::thread::spawn(tidy);
    }
    r
}

/// Cover, 180 pixels high, from the first third (the start is often black).
pub fn cover(tools: &Tools, src: &Path, k: &str, duration: f64) -> Result<PathBuf, String> {
    let target = folder()?.join(format!("{}.jpg", valid_id(k)?));
    if !present(&target) {
        let ctx = FILLING.lock().unwrap().get_or_insert_default().clone();
        fetch(tools, &ctx, src, duration.max(0.0) * 0.3, 180, &target)?;
    }
    Ok(target)
}

/// The pictures to flip through, spread evenly over the file.
pub fn strip(tools: &Tools, src: &Path, k: &str, duration: f64) -> Result<Vec<PathBuf>, String> {
    let (d, k) = (folder()?, valid_id(k)?);
    let all: Vec<PathBuf> = (0..SERIES).map(|n| d.join(format!("{k}-{n:02}.jpg"))).collect();
    if all.iter().all(|p| present(p)) {
        return Ok(all);
    }
    let ctx = Arc::new(Ctx::default());
    if let Some(old) = BROWSING.lock().unwrap().replace(ctx.clone()) {
        old.cancel();
    }
    std::thread::scope(|s| {
        for (n, target) in all.iter().enumerate().filter(|(_, p)| !present(p)) {
            let ctx = &ctx;
            s.spawn(move || {
                let _ = fetch(tools, ctx, src, duration.max(0.0) * (n as f64 + 0.5) / SERIES as f64, 180, target);
            });
        }
    });
    // If a video has hardly any key frames, flipping through would show a still picture
    let _ = media::moving_series(tools, &ctx, src, duration, 180, &all); // if that fails, it stays a still picture
    if ctx.cancelled() {
        return Err(CANCELLED.into());
    }
    let there: Vec<PathBuf> = all.into_iter().filter(|p| p.is_file()).collect();
    if there.is_empty() { Err("Aus dieser Datei ließ sich kein Bild holen.".into()) } else { Ok(there) }
}

fn files() -> Vec<(u64, u64, PathBuf)> {
    let Ok(d) = folder() else { return Vec::new() };
    std::fs::read_dir(d).map(|rd| rd.flatten().filter_map(|f| f.metadata().ok().map(|m| (ms(m.modified()), m.len(), f.path()))).collect()).unwrap_or_default()
}

/// Above the limit, clear away the oldest pictures until a fifth is free again.
pub fn tidy() {
    tidy_up(files(), LIMIT.load(Ordering::Relaxed));
}

fn tidy_up(mut l: Vec<(u64, u64, PathBuf)>, limit: u64) {
    let mut sum: u64 = l.iter().map(|x| x.1).sum();
    if sum <= limit {
        return;
    }
    l.sort();
    for (_, s, p) in l {
        if sum <= limit / 5 * 4 {
            return;
        }
        if std::fs::remove_file(p).is_ok() {
            sum -= s;
        }
    }
}

pub fn state() -> Result<Value, String> {
    let l = files();
    Ok(json!({ "anzahl": l.len(), "bytes": l.iter().map(|x| x.1).sum::<u64>(), "grenze": LIMIT.load(Ordering::Relaxed) }))
}

pub fn set_limit(mb: u64) -> Result<Value, String> {
    LIMIT.store(mb.clamp(50, 10_000) * MB, Ordering::Relaxed);
    std::thread::spawn(tidy);
    Ok(Value::Null)
}

pub fn clear() -> Result<Value, String> {
    tidy_up(files(), 0);
    state()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limit_removes_the_oldest() {
        let d = std::env::temp_dir().join(format!("g2p-mbilder-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let l: Vec<_> = (0..10u64).map(|i| { let p = d.join(format!("{i}.jpg")); std::fs::write(&p, [0; 100]).unwrap(); (i, 100, p) }).collect();
        tidy_up(l.clone(), 1000);
        assert!(l.iter().all(|x| x.2.exists()), "genau an der Grenze bleibt alles");
        tidy_up(l.clone(), 900);
        assert_eq!(l.iter().map(|x| x.2.exists()).collect::<Vec<_>>(), [false, false, false, true, true, true, true, true, true, true]);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn only_real_ids() {
        assert!(valid_id("0123456789abcdef").is_ok());
        for k in ["", "leer", r"..\..\weg", "0123456789abcdeg"] {
            assert!(valid_id(k).is_err(), "{k}");
        }
    }

    #[test]
    fn title_picture_and_series() {
        let Some((tools, d, src)) = crate::jobs::tests::clip("mbild") else { return };
        let k = super::super::inventory::content_id(&src, src.metadata().unwrap().len()).unwrap();
        let b = cover(&tools, &src, &k, 3.0).unwrap();
        assert!(b.metadata().unwrap().len() > 500);
        let r = strip(&tools, &src, &k, 3.0).unwrap();
        assert!(r.len() == SERIES && r.iter().all(|p| p.is_file()), "{r:?}");
        r.iter().chain([&b]).for_each(|p| std::fs::remove_file(p).unwrap());
        // Only one key frame right at the start: the cover comes all the same, and flipping through shows movement
        let one = d.join("ein Schlüsselbild.mkv");
        let mut c = ff::cmd(&tools.ffmpeg);
        c.args(["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=4", "-vf", "fade=in:d=0.5", "-c:v", "mpeg4", "-g", "600", "-sc_threshold", "1000000000", "-bf", "0"]).arg(&one);
        ff::run(None, c).unwrap();
        let k = "00000000000000e1";
        assert!(cover(&tools, &one, k, 4.0).unwrap().metadata().unwrap().len() > 2000, "nicht das Schwarz vom Anfang");
        let r = strip(&tools, &one, k, 4.0).unwrap();
        assert!(r.len() == SERIES && r.windows(2).all(|p| std::fs::read(&p[0]).unwrap() != std::fs::read(&p[1]).unwrap()));
        r.iter().for_each(|p| std::fs::remove_file(p).unwrap());
        std::fs::remove_dir_all(d).unwrap();
    }
}
