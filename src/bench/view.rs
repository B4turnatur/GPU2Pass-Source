// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Test bench, part 2: structure of a file frame by frame, short clips for the blind test in motion, comparison video.

use super::{number, word};
use crate::ff::{self, Ctx, MediaInfo, Tools, CANCELLED};
use crate::filter;
use crate::jobs::{self, ext_of, JobResult, Scratch, Sink, VideoOpts, BASE_ARGS};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;

// --------------------------------------------------------------------------- structure

/// Frames between `from` and `from + len`: [[time, kind, bytes, key frame]], in display order
pub fn structure(tools: &Tools, ctx: &Ctx, path: &Path, from: f64, len: f64) -> Result<Value, String> {
    let i = ff::probe(tools, Some(ctx), path)?;
    let (from, len) = (from.max(0.0), len.clamp(0.5, 60.0));
    let mut c = ff::cmd(&tools.ffprobe);
    c.args(["-v", "error", "-select_streams", "V:0", "-read_intervals", &format!("{:.3}%{:.3}", i.start + from, i.start + from + len + 0.5)]);
    c.args(["-show_entries", "frame=pts_time,best_effort_timestamp_time,pict_type,pkt_size,key_frame", "-of", "json"]).arg(path);
    let d: Value = serde_json::from_str(&ff::run(Some(ctx), c)?.stdout).map_err(|e| format!("ffprobe-Ausgabe unlesbar: {e}"))?;
    let frame = |f: &Value| {
        let t = [&f["pts_time"], &f["best_effort_timestamp_time"]].into_iter().find(|v| v.is_string())?;
        Some((number(t) - i.start, word(&f["pict_type"]).to_string(), number(&f["pkt_size"]), number(&f["key_frame"]) == 1.0))
    };
    let mut l: Vec<_> = d["frames"].as_array().into_iter().flatten().filter_map(frame).filter(|f| f.0 >= from - 0.0005 && f.0 < from + len).collect();
    l.sort_by(|a, b| a.0.total_cmp(&b.0));
    if l.is_empty() {
        return Err("An dieser Stelle gibt es kein Bild.".into());
    }
    Ok(json!({ "von": from, "dauer": len, "fps": i.fps, "codec": i.codec, "bilder": l.iter().map(|f| json!([(f.0 * 1e4).round() / 1e4, f.1, f.2, f.3])).collect::<Vec<_>>() }))
}

// --------------------------------------------------------------------------- two videos side by side

#[derive(Deserialize, Clone)]
struct Rect {
    x: u32,
    y: u32,
    w: u32,
    h: u32,
}

/// Crop and rotation the result was made with. Order as in the comparison: crop, rotate, flip.
#[derive(Deserialize, Default, Clone)]
struct Geometry {
    crop: Option<Rect>,
    #[serde(default)]
    rotate: f64,
    #[serde(default)]
    flip: Value,
}

impl Geometry {
    fn filter(&self) -> String {
        let mut f = Vec::new();
        if let Some(c) = &self.crop {
            f.push(format!("crop={}:{}:{}:{}:exact=1", c.w, c.h, c.x, c.y));
        }
        match (self.rotate as i64).rem_euclid(360) {
            90 => f.push("transpose=clock".into()),
            180 => f.push("hflip,vflip".into()),
            270 => f.push("transpose=cclock".into()),
            _ => {}
        }
        match word(&self.flip) {
            "h" => f.push("hflip".into()),
            "v" => f.push("vflip".into()),
            _ => {}
        }
        if f.is_empty() { "null".into() } else { f.join(",") }
    }
    fn size(&self, (w, h): (u32, u32)) -> (u32, u32) {
        let (w, h) = self.crop.as_ref().map_or((w, h), |c| (c.w, c.h));
        if (self.rotate as i64).rem_euclid(180) == 90 { (h, w) } else { (w, h) }
    }
}

#[derive(Deserialize)]
struct Pair {
    /// original and result
    a: PathBuf,
    b: PathBuf,
    /// start in the original and in the result, seconds
    #[serde(default)]
    ta: f64,
    #[serde(default)]
    tb: f64,
    #[serde(rename = "dauer")]
    duration: f64,
    #[serde(rename = "lage", default)]
    geometry: Option<Geometry>,
}

struct Sides {
    /// per side where to start and the file
    input: [(String, PathBuf); 2],
    /// per side the filters that lead to pictures of the same size at `fps`
    chain: [String; 2],
    size: (u32, u32),
    fps: f64,
    dir: Scratch,
}

/// Filters that turn any source into normal colours, full frames and square pixels. The colour table for HDR goes to `dir`.
fn normal(i: &MediaInfo, dir: &Path, index: usize) -> Result<String, String> {
    let mut f = Vec::new();
    if i.interlaced {
        f.push("bwdif=mode=send_frame:deint=interlaced".to_string());
    }
    if !i.hdr.is_empty() {
        let name = format!("sdr{index}.cube");
        std::fs::write(dir.join(&name), filter::sdr_lut(i.trc == "arib-std-b67")).map_err(|e| e.to_string())?;
        f.push(filter::sdr_chain().replace(filter::LUT_FILE, &name));
    }
    f.push("scale='trunc(iw*sar/2)*2':'trunc(ih/2)*2',setsar=1".into());
    Ok(f.join(","))
}

fn sides(tools: &Tools, ctx: &Ctx, p: &Pair) -> Result<Sides, String> {
    let (ia, ib) = (ff::probe(tools, Some(ctx), &p.a)?, ff::probe(tools, Some(ctx), &p.b)?);
    let geo = p.geometry.clone().unwrap_or_default();
    let dir = Scratch::new()?;
    // Both in the size of the original: that is how the result looks when it is played, too
    let (w, h) = geo.size(ia.upright());
    let (w, h) = (w & !1, h & !1);
    if w < 16 || h < 16 {
        return Err("Der Zuschnitt ist zu klein.".into());
    }
    let fps = ia.fps.min(ib.fps.max(1.0)).clamp(1.0, 120.0);
    let abs = |p: &Path| std::path::absolute(p).map_err(|e| e.to_string());
    let end = format!("scale={w}:{h}:flags=lanczos,setsar=1,fps={fps},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p");
    let from = |t: f64, fps: f64| format!("{:.5}", (t - 0.5 / fps.max(1.0)).max(0.0)); // half a frame early, otherwise the first one is sometimes missing
    Ok(Sides {
        input: [(from(p.ta, ia.fps), abs(&p.a)?), (from(p.tb, ib.fps), abs(&p.b)?)],
        chain: [format!("setpts=PTS-STARTPTS,{},{},{end}", normal(&ia, &dir.0, 0)?, geo.filter()), format!("setpts=PTS-STARTPTS,{},{end}", normal(&ib, &dir.0, 1)?)],
        size: (w, h),
        fps,
        dir,
    })
}

/// Adds the encoder of the graphics card at a very high quality. H.264 only goes up to 4096 pixels.
fn encoder(tools: &Tools, codec: &str, cq: f64, fps: f64, c: &mut Command) -> Result<(), String> {
    if !tools.encoders.iter().any(|e| e == jobs::encoder_name(codec)) {
        return Err(format!("Diese Grafikkarte kann kein {} encoden.", match codec { "av1" => "AV1", "hevc" => "HEVC", _ => "H.264" }));
    }
    let v: VideoOpts = serde_json::from_value(json!({ "codec": codec, "preset": "p5", "tune": "hq", "ten_bit": false, "rc": "cq", "cq": cq, "bitrate_k": 0, "multipass": false, "scale_h": 0, "fps": 0 })).map_err(|e| e.to_string())?;
    c.args(jobs::enc_quality(&v, cq, fps, tools.la_level)).args(["-pix_fmt", "yuv420p"]);
    if codec == "hevc" {
        c.args(["-tag:v", "hvc1"]);
    }
    Ok(())
}

/// Two short clips of the same place in the same size and the same very good H.264, so that the window can play both and neither
/// format nor size gives away which one is the original.
pub fn clips(tools: &Tools, ctx: &Ctx, a: &Value) -> Result<Value, String> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static N: AtomicUsize = AtomicUsize::new(0);
    let p: Pair = serde_json::from_value(a.clone()).map_err(|e| format!("Angaben unlesbar: {e}"))?;
    let s = sides(tools, ctx, &p)?;
    let dir = jobs::probe_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let index = N.fetch_add(1, Ordering::Relaxed);
    let name = |index: usize, side: &str| dir.join(format!("blind_{}_{index}_{side}.mp4", std::process::id()));
    // Clear away old clips, those of the last two rounds may still be playing
    if index >= 3 {
        for side in ["a", "b"] {
            let _ = std::fs::remove_file(name(index - 3, side));
        }
    }
    let mut out = Vec::new();
    for (k, side) in ["a", "b"].iter().enumerate() {
        let target = name(index, side);
        let mut c = ff::cmd(&tools.ffmpeg);
        c.current_dir(&s.dir.0).args(BASE_ARGS).args(["-ss", &s.input[k].0, "-t", &format!("{:.3}", p.duration.clamp(0.5, 10.0)), "-i"]).arg(&s.input[k].1);
        // Smaller for 4K: the window has to play two of them at once
        c.args(["-map", "0:V:0", "-an", "-vf", &format!("{},scale='min(iw,2560)':-2", s.chain[k])]);
        encoder(tools, "h264", 12.0, s.fps, &mut c)?;
        c.args(["-movflags", "+faststart"]).arg(&target);
        ff::run(Some(ctx), c)?;
        out.push(target);
    }
    Ok(json!({ "a": out[0], "b": out[1] }))
}

/// A caption the window has drawn: { w, h, daten } with straight RGBA in base64. Scaled to `high` lines, at most `wide` pixels.
/// Returns the size of the picture and the size in the video.
fn caption(v: &Value, high: f64, wide: u32, file: &Path) -> Result<Option<[u32; 4]>, String> {
    if v.is_null() {
        return Ok(None);
    }
    let (w, h) = (number(&v["w"]) as u32, number(&v["h"]) as u32);
    let px = crate::misc::base64(word(&v["daten"])).filter(|p| w > 0 && h > 0 && p.len() as u64 == w as u64 * h as u64 * 4).ok_or("Die Beschriftung ist unvollständig.")?;
    std::fs::write(file, px).map_err(|e| e.to_string())?;
    let k = (high / h as f64).min(wide as f64 / w as f64);
    let even = |x: u32| ((x as f64 * k / 2.0).round() as u32 * 2).max(2);
    Ok(Some([w, h, even(w), even(h)]))
}

/// Video that shows original and result: with a moving or fixed slider, side by side or one below the other.
pub fn comparison(tools: &Tools, ctx: &Ctx, plan: &Value, target: &Path, sink: &dyn Sink) -> Result<JobResult, String> {
    let started = std::time::Instant::now();
    let target = std::path::absolute(target).map_err(|e| e.to_string())?;
    if ext_of(&target) != "mp4" {
        return Err("Die Ausgabe muss auf .mp4 enden.".into());
    }
    let p: Pair = serde_json::from_value(plan.clone()).map_err(|e| format!("Angaben unlesbar: {e}"))?;
    if [&p.a, &p.b].iter().any(|s| jobs::same_file(s, &target)) {
        return Err("Die Ausgabe wäre die Quelldatei selbst. Bitte einen anderen Namen wählen.".into());
    }
    if !(0.2..=3600.0).contains(&p.duration) {
        return Err("Bitte 1 Sekunde bis eine Stunde wählen.".into());
    }
    let tmp = jobs::with_stem_suffix(&target, ".unfertig");
    let r = draw(tools, ctx, plan, &p, &tmp, sink).and_then(|text| jobs::place(&tmp, &target).map(|(at, hint)| (at, format!("{text} {hint}").trim().to_string())));
    let (at, note) = r.map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        if ctx.cancelled() { CANCELLED.into() } else { jobs::explain(e) }
    })?;
    Ok(JobResult {
        out_bytes: at.metadata().map_or(0, |m| m.len()),
        outputs: vec![at.to_string_lossy().into_owned()],
        seconds: started.elapsed().saturating_sub(ctx.paused_time()).as_secs_f64(),
        trimmed: true, // never counts as space saved
        note,
        ..Default::default()
    })
}

fn draw(tools: &Tools, ctx: &Ctx, plan: &Value, p: &Pair, tmp: &Path, sink: &dyn Sink) -> Result<String, String> {
    let s = sides(tools, ctx, p)?;
    let zoom = number(&plan["zoom"]).clamp(1.0, 8.0);
    let (w, h) = s.size;
    // Middle of the picture, enlarged without smoothing: that would hide just what one wants to show
    let near = if zoom > 1.0 {
        let (kw, kh) = ((w as f64 / zoom) as u32 & !1, (h as f64 / zoom) as u32 & !1);
        format!(",crop={kw}:{kh}:{}:{},scale={w}:{h}:flags=neighbor,setsar=1", (w - kw) / 2 & !1, (h - kh) / 2 & !1)
    } else {
        String::new()
    };
    let kind = word(&plan["art"]);
    let (gw, gh) = match kind { "neben" => (w * 2, h), "unter" => (w, h * 2), _ => (w, h) };
    // Nothing plays H.264 with more than 4096 pixels, and not everything HEVC: scale both down together
    let k = (4096.0 / gw.max(gh) as f64).min(1.0);
    let (aw, ah) = ((gw as f64 * k) as u32 & !1, (gh as f64 * k) as u32 & !1);

    let mut g = format!("[0:V:0]{}{near}[a];[1:V:0]{}{near}[b]", s.chain[0], s.chain[1]);
    // Further inputs as raw pictures: format, size, file
    let mut raw: Vec<(&str, String, PathBuf)> = Vec::new();
    match kind {
        "neben" => g += ";[a][b]hstack=inputs=2:shortest=1[v0]",
        "unter" => g += ";[a][b]vstack=inputs=2:shortest=1[v0]",
        _ => {
            // Mask of double width, left white (original), right black (result). A moving window over it shifts the border
            let (mw, n) = (w as usize * 2, h as usize);
            let mut m = Vec::with_capacity(mw * n * 3 / 2);
            for (bw, bh) in [(mw, n), (mw / 2, n / 2), (mw / 2, n / 2)] {
                for _ in 0..bh {
                    m.extend((0..bw).map(|x| if x < bw / 2 { 255u8 } else { 0 }));
                }
            }
            let mask = s.dir.0.join("mask.yuv");
            std::fs::write(&mask, &m).map_err(|e| e.to_string())?;
            raw.push(("yuv420p", format!("{mw}x{h}"), mask));
            let line = ((h as f64 / 360.0).round() as u32 * 2).max(2);
            // back and forth between 8 and 92 percent, one round takes eight seconds; "fest" stays in the middle
            let at = if kind == "fest" { "0.5" } else { "(0.5-0.42*cos(2*PI*t/8))" };
            g += &format!(";[2:v]loop=loop=-1:size=1,setpts=N/({f}*TB),fps={f},crop={w}:{h}:x='floor({w}*(1-{at})/2)*2':y=0[m];[b][a][m]maskedmerge[vm];color=white:s={line}x{h}:r={f},format=yuv420p[s];[vm][s]overlay=x='floor({w}*{at}/2)*2-{}':y=0:shortest=1[v0]", line / 2, f = s.fps);
        }
    }
    let high = (w.min(h) as f64 * 0.036).max(14.0) * 1.9;
    let gap = (high * 0.32) as i64;
    let mut last = "v0";
    for (index, field) in ["schild_a", "schild_b"].into_iter().enumerate() {
        let file = s.dir.0.join(format!("{field}.rgba"));
        let Some([pw, ph, tw, th]) = caption(&plan[field], high, if kind == "unter" { w } else { w * 45 / 100 }, &file)? else { continue };
        raw.push(("rgba", format!("{pw}x{ph}"), file));
        let (x, y) = match (index, kind) {
            (0, _) => (gap, gap),
            (_, "neben") => (w as i64 + gap, gap),
            (_, "unter") => (gap, h as i64 + gap),
            _ => (w as i64 - tw as i64 - gap, gap),
        };
        let next = if index == 0 { "v1" } else { "v2" };
        g += &format!(";[{}:v]scale={tw}:{th}:flags=lanczos[t{index}];[{last}][t{index}]overlay={x}:{y}[{next}]", 1 + raw.len());
        last = next;
    }
    g += &format!(";[{last}]scale={aw}:{ah}:flags=lanczos,setsar=1,format=yuv420p[v]");

    let mut c = ff::cmd(&tools.ffmpeg);
    c.current_dir(&s.dir.0).args(BASE_ARGS);
    for (from, path) in &s.input {
        c.args(["-ss", from, "-t", &format!("{:.3}", p.duration + 0.5), "-i"]).arg(path);
    }
    for (format, size, file) in &raw {
        c.args(["-f", "rawvideo", "-pixel_format", format, "-video_size", size, "-framerate", "1", "-i"]).arg(file);
    }
    c.args(["-filter_complex", &g, "-map", "[v]"]);
    if plan["ton"] == true && !ff::probe(tools, Some(ctx), &p.a)?.audio.is_empty() {
        c.args(["-map", "0:a:0", "-c:a", "aac", "-b:a", "192k"]);
    }
    let codec = match word(&plan["codec"]) { c @ ("av1" | "hevc") => c, _ => "h264" };
    encoder(tools, codec, match codec { "av1" => 26.0, "hevc" => 21.0, _ => 19.0 }, s.fps, &mut c)?;
    c.args(["-t", &format!("{:.3}", p.duration), "-map_metadata", "-1", "-movflags", "+faststart"]);
    if plan["tag"] != false {
        crate::credit::add(tmp, &mut c);
    }
    c.args(["-progress", "pipe:1"]).arg(tmp);
    let phase = "Vergleichsvideo erstellen";
    sink.progress(phase, 0.0, "");
    ff::run_lines(Some(ctx), c, |l| {
        if let Some(us) = l.strip_prefix("out_time_us=").and_then(|v| v.trim().parse::<f64>().ok()) {
            sink.progress(phase, (us / 1e6 / p.duration).clamp(0.0, 1.0), "");
        }
    })?;
    Ok(format!("{aw}×{ah}, {} Sekunden.", format!("{:.1}", p.duration).replace('.', ",")))
}

#[cfg(test)]
mod tests {
    use super::super::tests::{ffmpeg, Dir, Quiet};
    use super::*;

    /// Colours at some places of a frame, three quarters down: r, b, w(hite) or s(omething else)
    fn colours(t: &Tools, p: &Path, time: f64, x: &[f64]) -> String {
        let raw = p.with_extension("rgb");
        ffmpeg(t, &["-ss", &format!("{time:.3}"), "-i", &p.to_string_lossy(), "-frames:v", "1", "-vf", "scale=200:100", "-f", "rawvideo", "-pix_fmt", "rgb24"], &raw);
        let b = std::fs::read(&raw).unwrap();
        x.iter().map(|x| { let k = (75 * 200 + (x * 200.0) as usize) * 3; match b[k..k + 3] { [r, g, _] if r > 200 && g > 200 => 'w', [r, ..] if r > 128 => 'r', [_, _, b] if b > 128 => 'b', _ => 's' } }).collect()
    }

    #[test]
    fn structure_names_the_kinds_of_frames() {
        let Ok(t) = ff::find_tools(None) else { return };
        let d = Dir::new("structure");
        let q = d.0.join("q.mkv");
        ffmpeg(&t, &["-f", "lavfi", "-i", "testsrc2=s=320x240:r=25:d=4", "-c:v", "mpeg4", "-g", "25", "-bf", "2", "-q:v", "4"], &q);
        let r = structure(&t, &Ctx::default(), &q, 1.0, 2.0).unwrap();
        let l = r["bilder"].as_array().unwrap();
        assert_eq!(l.len(), 50, "{r}");
        let kinds: String = l.iter().map(|b| word(&b[1])).collect();
        assert!(kinds.contains("BB") && kinds.matches('I').count() == 2 && kinds.contains('P'), "{kinds}");
        assert!(l.iter().all(|b| number(&b[2]) > 0.0) && l.iter().filter(|b| b[3] == true).count() == 2);
    }

    #[test]
    fn captions_fit_and_broken_ones_are_refused() {
        let d = Dir::new("caption");
        let f = d.0.join("x.rgba");
        let c = |w: u32, h: u32, data: &str| caption(&json!({ "w": w, "h": h, "daten": data }), 40.0, 300, &f);
        assert_eq!(caption(&Value::Null, 40.0, 300, &f), Ok(None));
        assert_eq!(c(2, 1, "AAAAAAAAAAA="), Ok(Some([2, 1, 80, 40])));
        assert_eq!(c(2, 1, "AAAA").unwrap_err(), "Die Beschriftung ist unvollständig.");
        assert!(c(0, 0, "").is_err());
        let wide = "AAAAAAAAAAAAAAAA".repeat(10); // 30 pixels
        assert_eq!(c(30, 1, &wide), Ok(Some([30, 1, 300, 10])));
    }

    /// Encodes for real, with NVENC. Skipped without ffmpeg or a graphics card.
    #[test]
    fn slider_side_by_side_and_clips() {
        let Ok(t) = ff::find_tools(None) else { return };
        if t.encoders.iter().all(|e| e != "h264_nvenc") {
            return;
        }
        let d = Dir::new("comparison");
        let (a, b) = (d.0.join("a ü.mkv"), d.0.join("b.mkv"));
        ffmpeg(&t, &["-f", "lavfi", "-i", "color=red:s=640x360:r=25:d=6", "-f", "lavfi", "-i", "sine=440:d=6", "-c:v", "mpeg4", "-c:a", "aac"], &a);
        ffmpeg(&t, &["-f", "lavfi", "-i", "color=blue:s=320x180:r=25:d=6", "-c:v", "mpeg4"], &b);
        let make = |kind: &str, zoom: f64| {
            let z = d.0.join(format!("{kind}.mp4"));
            let label = json!({ "w": 2, "h": 1, "daten": "//////////8=" });
            let p = json!({ "a": a, "b": b, "ta": 0.0, "tb": 0.0, "dauer": 5.0, "art": kind, "zoom": zoom, "schild_a": label, "schild_b": label, "ton": true });
            let r = comparison(&t, &Ctx::default(), &p, &z, &Quiet).unwrap();
            let i = ff::probe(&t, None, &z).unwrap();
            assert!((i.duration - 5.0).abs() < 0.1 && i.audio.len() == 1 && i.by_gpu2pass && r.outputs.len() == 1, "{kind}: {}", i.duration);
            (z, (i.width, i.height))
        };
        let (z, m) = make("neben", 1.0);
        assert_eq!((m, colours(&t, &z, 1.0, &[0.25, 0.75]).as_str()), ((1280, 360), "rb"));
        let (z, m) = make("unter", 1.0);
        assert_eq!((m, colours(&t, &z, 1.0, &[0.25, 0.75]).as_str()), ((640, 720), "bb"));
        let (z, m) = make("fest", 2.0);
        assert_eq!((m, colours(&t, &z, 1.0, &[0.05, 0.45, 0.55, 0.95]).as_str()), ((640, 360), "rrbb"));
        let (z, _) = make("schieber", 1.0);
        // at first almost only the result, after four seconds almost only the original
        assert_eq!((colours(&t, &z, 0.04, &[0.04, 0.5]), colours(&t, &z, 4.0, &[0.5, 0.85, 0.97])), ("rb".into(), "rrb".into()));
        // The sources must survive a wrong name
        let p = json!({ "a": z, "b": b, "dauer": 1.0, "art": "neben" });
        assert!(comparison(&t, &Ctx::default(), &p, &z, &Quiet).err().unwrap().contains("Quelldatei") && z.is_file());

        let s = clips(&t, &Ctx::default(), &json!({ "a": a, "b": b, "ta": 1.0, "tb": 1.0, "dauer": 2.0, "lage": { "crop": { "x": 0, "y": 0, "w": 320, "h": 360 }, "rotate": 90 } })).unwrap();
        for k in ["a", "b"] {
            let p = PathBuf::from(word(&s[k]));
            let i = ff::probe(&t, None, &p).unwrap();
            assert!((i.width, i.height, i.codec.as_str()) == (360, 320, "h264") && (i.duration - 2.0).abs() < 0.1, "{k}: {}×{} {}", i.width, i.height, i.duration);
            std::fs::remove_file(p).unwrap();
        }
    }
}
