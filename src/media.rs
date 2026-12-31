// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Helpers for the UI: find black borders, audio curve, small preview pictures.

use crate::ff::{self, Ctx, Tools};
use crate::filter::Crop;
use crate::jobs::{finish_file, proxy_dir, src_hasher, Scratch, BASE_ARGS};
use std::ffi::OsStr;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

/// Look for black borders: measure at several places, the largest area found counts (dark scenes
/// would otherwise cut away too much). In the dimensions of the picture as shown upright; None = no borders.
pub fn detect_crop(tools: &Tools, ctx: &Ctx, src: &Path) -> Result<Option<Crop>, String> {
    let info = ff::probe(tools, Some(ctx), src)?;
    let (w, h) = info.upright();
    const SPOTS: usize = 8;
    let boxes: Mutex<Vec<[f64; 4]>> = Mutex::new(Vec::new());
    let next = AtomicUsize::new(0);
    let failed: Mutex<Option<String>> = Mutex::new(None);
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| loop {
                let k = next.fetch_add(1, Ordering::Relaxed);
                if k >= SPOTS || ctx.cancelled() {
                    return;
                }
                let mut c = ff::cmd(&tools.ffmpeg);
                c.args(BASE_ARGS).args(["-ss", &format!("{:.3}", info.duration * (k as f64 + 0.5) / SPOTS as f64)]).arg("-i").arg(src);
                c.args(["-map", "0:V:0", "-an", "-sn", "-frames:v", "10"]);
                c.args(["-vf", "cropdetect=limit=0.094:round=2:reset=0:skip=0,metadata=mode=print:file=-", "-f", "null", "-"]);
                match ff::run(Some(ctx), c) {
                    Ok(o) => boxes.lock().unwrap().extend(last_box(&o.stdout)),
                    Err(e) => *failed.lock().unwrap() = Some(e),
                }
            });
        }
    });
    let boxes = boxes.into_inner().unwrap();
    if boxes.is_empty() {
        return failed.into_inner().unwrap().map_or(Ok(None), Err);
    }
    Ok(union(&boxes, w, h))
}

/// Last measurement of cropdetect as [left, top, right, bottom]; completely black frames give nothing usable.
fn last_box(text: &str) -> Option<[f64; 4]> {
    let get = |k: &str| text.lines().rev().find_map(|l| l.strip_prefix(&format!("lavfi.cropdetect.{k}="))?.trim().parse::<f64>().ok());
    let (x, y, w, h) = (get("x")?, get("y")?, get("w")?, get("h")?);
    (w > 0.0 && h > 0.0).then_some([x, y, x + w, y + h])
}

fn union(boxes: &[[f64; 4]], w: u32, h: u32) -> Option<Crop> {
    let b = boxes.iter().copied().reduce(|a, b| [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])])?;
    let c = Crop { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] };
    let (x, y, cw, ch) = c.fit((w, h))?;
    // a few pixels are measuring noise; if almost nothing is left, the picture was just dark
    if (w - cw) + (h - ch) < 8 || cw * 4 < w || ch * 4 < h {
        return None;
    }
    Some(Crop { x: x as f64, y: y as f64, w: cw as f64, h: ch as f64 })
}

/// Audio curve of the first audio track: about 2000 peak values from 0 to 1. Empty without audio.
pub fn waveform(tools: &Tools, ctx: &Ctx, src: &Path) -> Result<Vec<f32>, String> {
    const POINTS: usize = 2000;
    const RATE: usize = 8000;
    let cache = cached(src, "ton1", "json")?;
    if let Some(v) = std::fs::read_to_string(&cache).ok().and_then(|t| serde_json::from_str(&t).ok()) {
        return Ok(v);
    }
    let info = ff::probe_any(tools, Some(ctx), src)?;
    if info.audio.is_empty() {
        return Ok(Vec::new());
    }
    let samples = (info.duration * RATE as f64).max(1.0);
    let n = POINTS.min(samples as usize).max(1);
    let mut peaks = vec![0u16; n];
    let (mut at, mut half) = (0usize, None);
    let mut c = ff::cmd(&tools.ffmpeg);
    c.args(BASE_ARGS).args(["-vn", "-sn", "-dn"]).arg("-i").arg(src);
    c.args(["-map", "0:a:0", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", &RATE.to_string(), "-f", "s16le", "-"]);
    ff::run_bytes(ctx, c, |data| {
        for &b in data {
            match half.take() {
                None => half = Some(b),
                Some(lo) => {
                    let v = i16::from_le_bytes([lo, b]).unsigned_abs();
                    let k = ((at as f64 / samples * n as f64) as usize).min(n - 1);
                    peaks[k] = peaks[k].max(v);
                    at += 1;
                }
            }
        }
    })?;
    let v: Vec<f32> = peaks.iter().map(|&p| (p as f32 / 32768.0 * 1000.0).round() / 1000.0).collect();
    let _ = std::fs::write(&cache, serde_json::to_string(&v).unwrap_or_default());
    Ok(v)
}

/// A small picture from the key frame before `t`, as fast as possible; `false` = didn't work, take the ordinary way. ffmpeg takes the first key frame
/// and then stops. `passthrough` and `low_delay` are decisive for that: otherwise it throws the picture away because it lies just before `t`, or
/// holds it back until the next one comes. That cost up to 300 MB of reading for one small picture, and videos with a single key frame gave none at
/// all. In MP4 and MKV everything needed is in the header, that saves the check beforehand.
pub fn key_frame(tools: &Tools, ctx: &Ctx, src: &Path, t: f64, height: u32, target: &Path) -> bool {
    let indexed = src.extension().is_some_and(|e| ["mp4", "mov", "m4v", "mkv", "webm"].iter().any(|k| e.eq_ignore_ascii_case(k)));
    let (time, filter) = (format!("{t:.3}"), format!("scale=-2:{height},format=yuvj420p"));
    let mut a: Vec<&OsStr> = BASE_ARGS.iter().map(OsStr::new).collect();
    a.extend(["-nostdin", "-threads", "1", "-flags", "low_delay", "-noaccurate_seek", "-skip_frame", "nokey"].map(OsStr::new));
    if indexed {
        a.extend(["-analyzeduration", "0", "-probesize", "100000"].map(OsStr::new));
    }
    a.extend(["-ss", &time, "-i"].map(OsStr::new));
    a.push(src.as_os_str());
    a.extend(["-map", "0:V:0", "-an", "-sn", "-dn", "-fps_mode", "passthrough", "-frames:v", "1", "-update", "1", "-vf", &filter, "-c:v", "mjpeg", "-q:v", "5"].map(OsStr::new));
    a.push(target.as_os_str());
    crate::quick_run::start(Some(ctx), &tools.ffmpeg, &a, ff::prio()) && target.is_file()
}

/// Nothing to see on it, usually black at the start: then the key frame before it was too far away. No other preview picture is this small.
pub fn single_colour(picture: &Path) -> bool {
    picture.metadata().is_ok_and(|m| m.len() < 1000)
}

/// Does a series of pictures (almost) always show the same thing?
fn is_still(series: &[PathBuf]) -> bool {
    let b: Vec<_> = series.iter().map(|p| std::fs::read(p).unwrap_or_default()).collect();
    b.len() >= 5 && (1..b.len()).filter(|&n| !b[n].is_empty() && b[n] == b[n - 1]).count() + 3 > b.len()
}

/// If a video has hardly any key frames, a series from `key_frame` would be a still picture. Then run through once and collect the pictures on the
/// way; looking for each one on its own would mean decoding from the start every time. If the picture in the video really stands still, it stays that
/// way.
pub fn moving_series(tools: &Tools, ctx: &Ctx, src: &Path, end: f64, height: u32, series: &[PathBuf]) -> Result<(), String> {
    if !is_still(series) {
        return Ok(());
    }
    let mut c = ff::cmd(&tools.ffprobe); // Where is the last key frame before the 90 % mark?
    c.args(["-v", "error", "-select_streams", "V:0", "-read_intervals", &format!("{:.3}%+#1", end * 0.9), "-show_entries", "packet=pts_time", "-of", "csv=p=0"]).arg(src);
    let last_key = ff::run(Some(ctx), c)?.stdout.lines().find_map(|l| l.trim().trim_end_matches(',').parse::<f64>().ok());
    if last_key.is_none_or(|t| t > end * 0.75) {
        return Ok(());
    }
    let (tmp, n) = (Scratch::new()?, series.len());
    let mut c = ff::cmd(&tools.ffmpeg);
    c.args(BASE_ARGS).args(["-threads", "8"]).arg("-i").arg(src).args(["-map", "0:V:0", "-an", "-sn", "-dn", "-fps_mode", "passthrough", "-frames:v", &n.to_string()]);
    c.args(["-vf", &format!("select='gte(t-start_t,(selected_n+0.5)*{:.6})',scale=-2:{height},format=yuvj420p", end / n as f64), "-c:v", "mjpeg", "-q:v", "5", "-start_number", "0"]).arg(tmp.0.join("%03d.jpg"));
    let r = ff::run(Some(ctx), c);
    if ctx.cancelled() {
        for p in &series[1..] {
            let _ = std::fs::remove_file(p); // otherwise the still picture would count as finished next time
        }
    }
    r?;
    for (k, target) in series.iter().enumerate() {
        let new = tmp.0.join(format!("{k:03}.jpg"));
        if new.is_file() {
            finish_file(&new, target)?;
        }
    }
    Ok(())
}

/// `n` small pictures, spread evenly over the file (middle of each section), 120 pixels high.
pub fn thumbs(tools: &Tools, ctx: &Ctx, src: &Path, n: usize) -> Result<Vec<PathBuf>, String> {
    Ok(pictures_in(tools, ctx, src, n, None)?.0)
}

/// Without `exact_height` small pictures from the key frame before. The length is missing if everything was already cached.
fn pictures_in(tools: &Tools, ctx: &Ctx, src: &Path, n: usize, exact_height: Option<u32>) -> Result<(Vec<PathBuf>, Option<f64>), String> {
    let n = n.clamp(1, 200);
    let dir = cached(src, &exact_height.map_or(format!("bilder1-{n}"), |h| format!("bilder1-{n}-{h}")), "thumbs")?;
    let file = |k: usize| dir.join(format!("{k:03}.jpg"));
    let all = || (0..n).map(file).collect::<Vec<_>>();
    if all().iter().all(|f| f.is_file()) {
        return Ok((all(), None));
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = Scratch::new()?;
    if n == 1 && exact_height.is_none() {
        // The picture for the list: roughly the middle is enough, nobody needs the exact end for that
        let d = match crate::library::known(src).and_then(|v| v["duration"].as_f64()) {
            Some(d) => d,
            None => ff::probe(tools, Some(ctx), src)?.duration,
        };
        let part = tmp.0.join("000.jpg");
        if key_frame(tools, ctx, src, d / 2.0, 120, &part) && !single_colour(&part) {
            finish_file(&part, &file(0))?;
            return Ok((all(), None));
        }
    }
    let end = match crate::jobs::video_end(tools, ctx, src) {
        Ok(e) => e,
        Err(_) => ff::probe(tools, Some(ctx), src)?.duration,
    }
    .max(0.001);
    let failed: Mutex<Option<String>> = Mutex::new(None);
    let run = |which: Vec<usize>, precise: bool| std::thread::scope(|s| {
        let waiting = std::sync::Arc::new(Mutex::new(which.into_iter()));
        for _ in 0..n.min(if precise { 6 } else { 8 }) {
            let (waiting, failed, file, tmp) = (waiting.clone(), &failed, &file, &tmp);
            s.spawn(move || loop {
                let Some(k) = waiting.lock().unwrap().next().filter(|_| !ctx.cancelled()) else { return };
                let part = tmp.0.join(format!("{k:03}.jpg"));
                let t = end * (k as f64 + 0.5) / n as f64;
                if !precise && key_frame(tools, ctx, src, t, 120, &part) && finish_file(&part, &file(k)).is_ok() {
                    continue;
                }
                let shot = |exact: bool| {
                    let mut c = ff::cmd(&tools.ffmpeg);
                    c.args(BASE_ARGS).args(["-threads", "2"]);
                    if !exact {
                        c.args(["-noaccurate_seek", "-skip_frame", "nokey"]); // the key frame before it is enough and much faster
                    }
                    c.args(["-ss", &format!("{t:.3}")]).arg("-i").arg(src);
                    c.args(["-map", "0:V:0", "-an", "-sn", "-dn", "-frames:v", "1", "-update", "1"]);
                    c.args(["-vf", &format!("scale=-2:{},format=yuvj420p", exact_height.unwrap_or(120)), "-c:v", "mjpeg", "-q:v", if exact_height.is_some() { "2" } else { "5" }]).arg(&part);
                    ff::run(Some(ctx), c).and_then(|_| if part.is_file() { finish_file(&part, &file(k)) } else { Err("An dieser Stelle gibt es kein Bild.".into()) })
                };
                if let Err(e) = if precise { shot(true).or_else(|_| shot(false)) } else { shot(false).or_else(|_| shot(true)) } {
                    *failed.lock().unwrap() = Some(e);
                }
            });
        }
    });
    let missing = (0..n).filter(|&k| !file(k).is_file()).collect();
    if exact_height.is_some() || n == 1 {
        run(missing, true); // a single picture only gets here if the fast way above found nothing usable
    } else {
        run(missing, false);
        if let Err(e) = moving_series(tools, ctx, src, end, 120, &all()) {
            *failed.lock().unwrap() = Some(e);
        }
    }
    let ok: Vec<PathBuf> = all().into_iter().filter(|f| f.is_file()).collect();
    if ok.is_empty() && ctx.cancelled() {
        return Err(ff::CANCELLED.into()); // cancelled before the first picture, then there is no error text either
    }
    match failed.into_inner().unwrap() {
        Some(e) if ok.is_empty() || ctx.cancelled() => Err(e),
        // fill single gaps with the neighbouring picture, so that there are always n pictures
        _ => Ok((all().into_iter().enumerate().map(|(k, f)| if f.is_file() { f } else { ok[(k * ok.len() / n).min(ok.len() - 1)].clone() }).collect(), Some(end))),
    }
}

/// Name in the cache, depends on path, size and modification time of the source.
pub(crate) fn cached(src: &Path, what: &str, ext: &str) -> Result<PathBuf, String> {
    let mut h = src_hasher(src)?;
    what.hash(&mut h);
    std::fs::create_dir_all(proxy_dir()).map_err(|e| e.to_string())?;
    Ok(proxy_dir().join(format!("{:016x}.{ext}", h.finish())))
}

/// Write a small text file (settings, queue). The old one stays until the new one is complete.
pub fn write_text(path: &Path, text: &str) -> Result<(), String> {
    if ff::VIDEO_EXT.contains(&crate::jobs::ext_of(path).as_str()) {
        return Err("Eine Videodatei wird nicht mit Text überschrieben.".into());
    }
    let tmp = path.with_file_name(format!("{}.neu", path.file_name().unwrap_or_default().to_string_lossy()));
    std::fs::write(&tmp, text).map_err(|e| format!("{}: {e}", path.display()))?;
    finish_file(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

pub fn read_text(path: &Path) -> Result<String, String> {
    let size = path.metadata().map_err(|e| format!("{}: {e}", path.display()))?.len();
    if size > 20 << 20 {
        return Err(format!("{} ist zu groß für eine Einstellungs-Datei.", path.display()));
    }
    let b = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    String::from_utf8(b).map(|t| t.trim_start_matches('\u{feff}').to_string()).map_err(|_| format!("{} ist keine Textdatei.", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn borders_only_if_there_really_are_some() {
        let full = [0.0, 0.0, 1280.0, 720.0];
        let film = [0.0, 92.0, 1280.0, 628.0];
        assert_eq!(union(&[film, film], 1280, 720), Some(Crop { x: 0.0, y: 92.0, w: 1280.0, h: 536.0 }));
        assert_eq!(union(&[film, full], 1280, 720), None, "eine helle Stelle im Rand genuegt");
        assert_eq!(union(&[[0.0, 2.0, 1280.0, 718.0]], 1280, 720), None);
        assert_eq!(union(&[[600.0, 300.0, 700.0, 400.0]], 1280, 720), None, "nur ein Lichtpunkt im Dunkeln");
        assert_eq!(last_box("lavfi.cropdetect.x=4\nlavfi.cropdetect.y=0\nlavfi.cropdetect.w=-8\nlavfi.cropdetect.h=2\n"), None);
    }

    /// Only one key frame right at the start, and that one is black: the list picture still shows something, the series moves.
    #[test]
    fn pictures_even_with_a_single_key_frame() {
        let Some((tools, d, _)) = crate::jobs::tests::clip("mreihe") else { return };
        let src = d.join("ein Schlüsselbild.mkv");
        let mut c = ff::cmd(&tools.ffmpeg);
        c.args(["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=4", "-vf", "fade=in:d=0.5", "-c:v", "mpeg4", "-g", "600", "-sc_threshold", "1000000000", "-bf", "0"]).arg(&src);
        ff::run(None, c).unwrap();
        let ctx = Ctx::default();
        let one = thumbs(&tools, &ctx, &src, 1).unwrap();
        assert!(one.len() == 1 && !single_colour(&one[0]));
        let r = thumbs(&tools, &ctx, &src, 12).unwrap();
        assert!(r.len() == 12 && !is_still(&r) && r.windows(2).all(|p| std::fs::read(&p[0]).unwrap() != std::fs::read(&p[1]).unwrap()) && r.iter().all(|p| p.is_file()));
        assert_eq!(thumbs(&tools, &ctx, &src, 12).unwrap(), r, "beim zweiten Mal aus dem Zwischenspeicher");
        for p in [&one[0], &r[0]] {
            std::fs::remove_dir_all(p.parent().unwrap()).unwrap();
        }
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn text_is_written_and_read() {
        let p = std::env::temp_dir().join(format!("g2p-text-{} ü.json", std::process::id()));
        write_text(&p, "{\"a\":\"ü\"}").unwrap();
        write_text(&p, "{}").unwrap();
        assert_eq!(read_text(&p).unwrap(), "{}");
        assert!(write_text(Path::new("x.mp4"), "").is_err());
        std::fs::remove_file(p).unwrap();
    }

    /// Quickly clicked on another file: cancelling can come at any time, even before the first picture is fetched.
    #[test]
    fn preview_pictures_survive_cancelling_at_any_time() {
        let Some((tools, d, src)) = crate::jobs::tests::clip("bilder") else { return };
        for ms in (0..400).step_by(12) {
            let ctx = Ctx::default();
            std::thread::scope(|s| {
                s.spawn(|| {
                    std::thread::sleep(std::time::Duration::from_millis(ms));
                    ctx.cancel();
                });
                let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| thumbs(&tools, &ctx, &src, 7)));
                assert!(r.is_ok(), "Absturz bei Abbruch nach {ms} ms");
            });
            let _ = cached(&src, "bilder1-7", "thumbs").map(std::fs::remove_dir_all);
        }
        std::fs::remove_dir_all(d).unwrap();
    }
}
