// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Target size: bring a video, or one piece of it, safely below a size limit (window: ui/target-size.js, watched folders and `--max-mb` use it too).
//! Output is H.264 with AAC in MP4 by default, that plays in every browser and on every phone. HEVC and AV1 on request. A file that already
//! fits is not encoded again. The original is only read.

use crate::ff::{self, Ctx, MediaInfo, Tools};
use crate::filter::Crop;
use crate::jobs::{self, ext_of, Job, JobResult, Sink};
use crate::module::{unknown, Api};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

mod probes;

/// The measurement that is running right now. A new one replaces it.
static PROBE: Mutex<Option<Arc<Ctx>>> = Mutex::new(None);
/// This many samples with pictures stay in the cache
const MAX_PROBES: usize = 12;

pub fn command(api: &Api, name: &str, a: &Value) -> Result<Value, String> {
    match name {
        "info" => {
            let i = ff::probe(api.tools()?, None, &path(a))?;
            let (b, h) = i.upright();
            Ok(json!({ "dauer": i.duration, "breite": b, "hoehe": h, "fps": i.fps, "codec": i.codec, "groesse": i.size, "ton": i.audio.len(), "name": i.name, "hdr": i.hdr, "zehn": i.deep(), "bitrate": i.bitrate }))
        }
        "vorschau" => {
            let (p, w) = (path(a), Request::parse(a)?);
            let i = probe(api.tools()?, &p)?;
            Ok(plan(&i, &w)?.as_json())
        }
        "proben" => {
            let (p, w) = (path(a), Request::parse(a)?);
            let ctx = Arc::new(Ctx::default());
            if let Some(old) = PROBE.lock().unwrap_or_else(|e| e.into_inner()).replace(ctx.clone()) {
                old.cancel();
            }
            let r = versions(api.tools()?, &ctx, &p, &w);
            if ctx.cancelled() { Err(ff::CANCELLED.into()) } else { r }
        }
        "nachmessen" => {
            let (p, w) = (path(a), Request::parse(a)?);
            let ctx = Arc::new(Ctx::default());
            if let Some(old) = PROBE.lock().unwrap_or_else(|e| e.into_inner()).replace(ctx.clone()) {
                old.cancel();
            }
            let i = probe(api.tools()?, &p)?;
            let r = probes::measure_result(api.tools()?, &ctx, &i, &w, &p, Path::new(a["ergebnis"].as_str().unwrap_or_default()));
            if ctx.cancelled() { Err(ff::CANCELLED.into()) } else { r }
        }
        "proben_ab" => {
            stop_probe();
            Ok(Value::Null)
        }
        "bilder" => Ok(json!(crate::media::thumbs(api.tools()?, &Ctx::default(), &path(a), a["n"].as_u64().unwrap_or(10).clamp(1, 40) as usize)?)),
        _ => unknown(name),
    }
}

pub fn end() {
    stop_probe();
}

fn stop_probe() {
    if let Some(ctx) = PROBE.lock().unwrap_or_else(|e| e.into_inner()).take() {
        ctx.cancel();
    }
}

fn path(a: &Value) -> PathBuf {
    PathBuf::from(a["pfad"].as_str().unwrap_or_default())
}

/// The handles in the window often ask for the same file: the last one is remembered as long as it doesn't change.
fn probe(tools: &Tools, p: &Path) -> Result<MediaInfo, String> {
    type FileState = (PathBuf, u64, u64);
    static LAST: Mutex<Option<(FileState, MediaInfo)>> = Mutex::new(None);
    let state = (p.to_path_buf(), stamp(p).0, stamp(p).1);
    if let Some((s, i)) = &*LAST.lock().unwrap_or_else(|e| e.into_inner()) {
        if *s == state {
            return Ok(i.clone());
        }
    }
    let i = ff::probe(tools, None, p)?;
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some((state, i.clone()));
    Ok(i)
}

/// (size, modification time in ms)
fn stamp(p: &Path) -> (u64, u64) {
    let m = p.metadata().ok();
    let time = m.as_ref().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |t| t.as_millis() as u64);
    (m.map_or(0, |m| m.len()), time)
}

// --------------------------------------------------------------------------- what comes out

#[derive(Clone, Debug, Default, PartialEq)]
struct Request {
    from: f64,
    /// 0 = to the end
    until: f64,
    /// Limit in MB of 1,000,000 bytes. If the receiver counts with 1,048,576, there is all the more room.
    mb: f64,
    /// empty = H.264, which every device plays. HEVC and AV1 look better at the same size.
    codec: String,
    /// Version chosen in the window (short side, frame rate, quality level from the sample). Then no samples are made again.
    choice: Option<(u32, f64, f64)>,
    /// short side and frame rate that were set, 0 = look for the best
    short_side: u32,
    fps: f64,
    /// At most this many lines, 0 = no limit (`--height` on the command line)
    max_h: u32,
    /// Encoder and picture: selected fields of `VideoOpts` (`VIDEO_FIELDS`), they override the defaults
    video: Value,
    /// Fields of `AudioOpts`, they override the defaults
    audio: Value,
    /// Extension without the dot, empty = mp4
    container: String,
    /// File name without extension, empty = like the source
    name: String,
    /// Keep title, date and place of recording of the source
    keep_metadata: bool,
    /// Name this program in the details of the result (credit.rs)
    tag: bool,
}

/// What may go from the window to the encoder. Everything else is set by the plan.
const VIDEO_FIELDS: [&str; 19] = ["preset", "tune", "ten_bit", "lookahead", "spatial_aq", "temporal_aq", "aq_strength", "gop_s", "deep_lookahead", "extra", "crop", "rotate", "flip", "speed",
    "fade_in", "fade_out", "denoise", "sharpen", "deinterlace"];

impl Request {
    fn parse(a: &Value) -> Result<Request, String> {
        let number = |k: &str| a[k].as_f64().filter(|v| v.is_finite()).unwrap_or(0.0).max(0.0);
        let text = |k: &str| a[k].as_str().unwrap_or_default().trim().to_string();
        let mut video = json!({});
        for k in VIDEO_FIELDS {
            if let Some(v) = a["video"].get(k).filter(|v| !v.is_null()) {
                video[k] = v.clone();
            }
        }
        if let Some(v) = a["video"].get("tonemap") {
            video["tonemap"] = v.clone();
        }
        let w = Request { from: number("von"), until: number("bis"), mb: number("mb"), codec: text("format"), short_side: number("seite") as u32, fps: number("fps"), max_h: number("max_h") as u32, video,
            audio: a["ton"].as_object().map_or(json!({}), |o| Value::Object(o.clone())), container: text("huelle"), name: text("name"), keep_metadata: a["angaben"] == true, tag: a["tag"] != false,
            choice: a["wahl"]["seite"].as_u64().zip(a["wahl"]["fps"].as_f64()).map(|(s, f)| (s as u32, f, a["wahl"]["stufe"].as_f64().unwrap_or(0.0))) };
        if w.mb < 0.5 {
            return Err("Bitte eine Größe ab 0,5 MB angeben.".into());
        }
        Ok(w)
    }
    /// Range in seconds, None = whole video
    fn range(&self, duration: f64) -> Option<(f64, f64)> {
        let until = if self.until <= 0.0 { duration } else { self.until.min(duration) };
        (self.from > 0.05 || until < duration - 0.05).then_some((self.from.min(until), until))
    }
    fn limit(&self) -> f64 {
        self.mb * 1e6
    }
    fn codec(&self) -> &str {
        match self.codec.as_str() { "av1" => "av1", "hevc" => "hevc", _ => "h264" }
    }
    fn speed(&self) -> f64 {
        self.video["speed"].as_f64().filter(|x| x.is_finite() && *x > 0.0).map_or(1.0, |x| x.clamp(0.25, 4.0))
    }
    /// Is anything changed about the picture or the audio? Then passing on or remuxing the source is never enough.
    fn customised(&self) -> bool {
        let is_set = |v: &Value| match v { Value::Null => false, Value::Bool(b) => *b, Value::Number(n) => n.as_f64() != Some(0.0), Value::String(s) => !s.is_empty(), _ => true };
        ["crop", "rotate", "flip", "fade_in", "fade_out", "denoise", "sharpen", "deinterlace"].iter().any(|k| self.video.get(k).is_some_and(is_set))
            || (self.speed() - 1.0).abs() > 0.001 || self.short_side > 0 || self.fps > 0.0 || self.choice.is_some() || self.audio.as_object().is_some_and(|o| !o.is_empty())
    }
    /// Dimensions of the picture, upright, after cropping and rotating
    fn dims(&self, i: &MediaInfo) -> (u32, u32) {
        let (b, h) = match serde_json::from_value::<Crop>(self.video["crop"].clone()).ok().and_then(|c| c.fit(i.upright())) {
            Some((_, _, b, h)) => (b, h),
            None => i.upright(),
        };
        if self.video["rotate"].as_u64().unwrap_or(0) % 180 == 90 { (h, b) } else { (b, h) }
    }
    /// Frame rate that comes out without dropping frames
    fn rate(&self, i: &MediaInfo) -> f64 {
        let fps = if i.fps > 1.0 { i.fps } else { 30.0 };
        if self.speed() < 1.0 { fps * self.speed() } else { fps }
    }
    /// kbit/s for the audio in the result
    fn audio_k(&self, i: &MediaInfo) -> u32 {
        if i.audio.is_empty() || self.audio["mode"] == "none" {
            return 0;
        }
        let per = self.audio["bitrate_k"].as_u64().filter(|k| *k > 0).map_or(if self.limit() <= 20.5e6 { 96 } else { 128 }, |k| k.clamp(24, 510) as u32);
        let tracks = self.audio["tracks"].as_array().map_or(i.audio.len(), |l| if l.is_empty() { i.audio.len() } else { l.len() }) as u32;
        if self.audio["mix"] == false { per * tracks.max(1) } else { per }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    /// fits already: the file itself is the result
    Original,
    /// fits already, but is in an MKV or has several audio tracks: only remux
    Remux,
    Encode,
    /// too long for the limit even with the smallest picture
    TooLong,
}

#[derive(Clone, Debug)]
struct Plan {
    kind: Kind,
    /// short side of the picture and frame rate in the result
    short_side: u32,
    fps: f64,
    dims: (u32, u32),
    bytes: f64,
    length: f64,
    /// estimated VMAF for fast game scenes
    score: f64,
    /// If it were shorter it would still look decent: this many seconds
    better: Option<u32>,
    codec: String,
    audio_k: u32,
    /// More kbit/s for the picture bring nothing at this resolution and frame rate
    ceiling_k: f64,
    /// Quality level from the samples with which the search for the size begins (0 = unknown)
    level: f64,
}

impl Plan {
    fn as_json(&self) -> Value {
        let kind = match self.kind { Kind::Original => "original", Kind::Remux => "umpacken", Kind::Encode => "rechnen", Kind::TooLong => "zu_lang" };
        json!({ "art": kind, "seite": self.short_side, "fps": self.fps, "breite": self.dims.0, "hoehe": self.dims.1, "bytes": self.bytes, "laenge": self.length, "note": self.score,
            "guete": if self.score >= GOOD { "gut" } else if self.score >= SOFT { "weicher" } else { "matsch" }, "besser": self.better, "codec": self.codec })
    }
}

const GOOD: f64 = 78.0;
const SOFT: f64 = 55.0;
/// Bits per pixel → VMAF, measured with H.264 (NVENC p6, two passes) on two Fortnite clips in 1440p60 and 1440p120, 6 s each,
/// result enlarged to 1080p. Rows: share of the short side, 60 frames/s?, values for BPP.
const BPP: [f64; 7] = [0.0, 0.02, 0.05, 0.07, 0.1, 0.15, 0.25];
const SCORES: [(f64, [f64; 7], [f64; 7]); 4] = [
    (0.333, [0.0, 0.5, 4.0, 11.5, 20.0, 28.0, 37.0], [0.0, 0.5, 4.0, 11.5, 20.0, 28.0, 37.0]),
    (0.444, [0.0, 2.0, 16.0, 27.0, 38.0, 47.0, 57.0], [0.0, 2.0, 16.0, 27.0, 38.0, 47.0, 57.0]),
    (0.667, [0.0, 15.0, 48.0, 60.0, 69.0, 76.0, 81.0], [0.0, 13.0, 38.0, 52.0, 64.0, 74.0, 81.0]),
    (1.0, [0.0, 34.0, 74.0, 85.0, 92.0, 97.0, 98.0], [0.0, 31.0, 65.0, 79.0, 90.0, 96.0, 98.0]),
];
/// More than this brings nothing visible, then the file rather stays smaller than allowed
const ENOUGH_BPP: f64 = 0.15;
/// Smooth motion is worth this much when choosing between 60 and 30 frames, as long as the picture still looks decent
const SMOOTH: f64 = 18.0;
/// From this measured quality on (average, weakest second) 60 frames per second pay off. Below that every frame would have too little
/// data: in Fortnite grass turned into blocks with 60 frames at VMAF 61/46, with 30 frames the blades stayed (looked at on 2026-12-27).
const PRESENTABLE: (f64, f64) = (70.0, 60.0);
/// Below this distance two samples count as equally good
const CLOSE: f64 = 1.0;
/// From here on, among equally good samples, the higher resolution wins
const VERY_GOOD: f64 = 88.0;

fn interpolate(x: f64, xs: &[f64], ys: &[f64]) -> f64 {
    let k = xs.iter().position(|v| *v >= x).unwrap_or(xs.len() - 1).max(1);
    let t = ((x - xs[k - 1]) / (xs[k] - xs[k - 1])).clamp(0.0, 1.0);
    ys[k - 1] + (ys[k] - ys[k - 1]) * t
}

fn estimate_score(share: f64, fps: f64, bpp: f64) -> f64 {
    let lines = SCORES.map(|(_, fast, slow)| interpolate(bpp, &BPP, if fps > 45.0 { &fast } else { &slow }));
    interpolate(share.clamp(0.333, 1.0), &SCORES.map(|z| z.0), &lines)
}

fn plan(i: &MediaInfo, w: &Request) -> Result<Plan, String> {
    if i.duration <= 0.0 {
        return Err("Die Länge dieses Videos ist unbekannt.".into());
    }
    let too_high = w.max_h > 0 && w.dims(i).1 > w.max_h;
    let whole = w.range(i.duration).is_none() && !w.customised() && !too_high;
    let length = w.range(i.duration).map_or(i.duration, |(a, b)| b - a) / w.speed();
    if length < 0.2 {
        return Err("Der gewählte Bereich ist zu kurz.".into());
    }
    let done = |kind| Plan { kind, short_side: i.upright().0.min(i.upright().1), fps: i.fps, dims: i.upright(), bytes: i.size as f64, length, score: 100.0, better: None, codec: i.codec.clone(), audio_k: 160, ceiling_k: 0.0, level: 0.0 };
    if whole {
        let browser = matches!(i.codec.as_str(), "h264" | "hevc" | "av1" | "vp9" | "vp8");
        let container = matches!(ext_of(Path::new(&i.path)).as_str(), "mp4" | "m4v" | "webm" | "mov");
        if browser && container && i.audio.len() < 2 && i.size as f64 <= w.limit() {
            // If the place of recording is in there, the original itself never goes out. Remuxing leaves out all details, the picture stays the same.
            return Ok(done(if i.place && !w.keep_metadata && i.codec != "vp8" { Kind::Remux } else { Kind::Original }));
        }
        // Several audio tracks are mixed into one, that costs the new audio at most
        let audio = if i.audio.len() > 1 { 160.0 * 125.0 * i.duration } else { 0.0 };
        if browser && i.codec != "vp8" && i.size as f64 * 1.005 + audio <= w.limit() {
            return Ok(done(Kind::Remux));
        }
    }
    let mut p = best_plan(i, w, length, 0).ok_or("Dieses Video lässt sich nicht verkleinern.")?;
    if p.score < SOFT || p.kind == Kind::TooLong {
        p.better = [60u32, 30, 15].into_iter().find(|s| (*s as f64) < length - 1.0 && best_plan(i, w, *s as f64, 0).is_some_and(|x| x.kind == Kind::Encode && x.score >= SOFT));
    }
    Ok(p)
}

/// Resolution and frame rate that look best in this space. `lower` = this many steps below the best (next attempt).
fn best_plan(i: &MediaInfo, w: &Request, length: f64, lower: usize) -> Option<Plan> {
    let mut l: Vec<(f64, Plan)> = grid(i, w, length, &[1080, 720, 480, 360])?.into_iter().filter(|p| p.fps < 61.0 || w.fps > 61.0 || p.fps < i.fps - 0.01).map(|p| (rank(p.score, p.fps), p)).collect();
    // Below 10 points the estimate can't tell anything apart: then the only thing that counts is that it is as small as possible
    l.sort_by(|a, b| if a.1.score.max(b.1.score) < 10.0 { a.1.short_side.cmp(&b.1.short_side).then(a.1.fps.total_cmp(&b.1.fps)) } else { b.0.total_cmp(&a.0) });
    let best = l.first()?.1.clone();
    if lower == 0 {
        return Some(best);
    }
    let last = |p: &Plan| p.short_side as f64 * p.short_side as f64 * p.fps;
    let mut smaller: Vec<Plan> = l.into_iter().map(|x| x.1).filter(|p| last(p) < last(&best) * 0.99).collect();
    smaller.sort_by(|a, b| last(b).total_cmp(&last(a)));
    let n = smaller.len();
    (n > 0).then(|| smaller.swap_remove((lower - 1).min(n - 1)))
}

/// Rank of a plan: the picture quality, and smooth motion counts extra as long as the picture still looks decent.
/// VMAF can't judge that, the bonus is a fixed choice.
fn rank(score: f64, fps: f64) -> f64 {
    score + if fps > 45.0 && score >= SOFT { SMOOTH } else { 0.0 }
}

/// Bitrate of the video in kbit/s
fn video_k(p: &Plan) -> f64 {
    (p.bytes / 125.0 / p.length - p.audio_k as f64).max(100.0)
}

/// All plans with these resolutions (and always the largest one allowed) and the possible frame rates, with an estimated score.
fn grid(i: &MediaInfo, w: &Request, length: f64, wanted: &[u32]) -> Option<Vec<Plan>> {
    let (limit, h264) = (w.limit(), w.codec() == "h264");
    let (b, h) = w.dims(i);
    let short = b.min(h);
    if short < 2 {
        return None;
    }
    let form = b.max(h) as f64 / short as f64;
    let fps = w.rate(i);
    // On the card H.264 only goes up to 4096 pixels per side, and not every phone plays more than 1080p.
    // Whoever sets the size may go up to the limit of the card in H.264, too.
    let top = if !h264 { short.min(2160) } else { short.min(1080.max(w.short_side)).min((4096.0 / form) as u32) };
    let top = if w.max_h > 0 && h > w.max_h { top.min((w.max_h as f64 * short as f64 / h as f64).round() as u32) } else { top };
    let audio_k = w.audio_k(i);
    let free = limit * 0.98; // the rest: index and details of the file
    let video_k = free * 8.0 / 1000.0 / length - audio_k as f64;
    // More than the source has brings nothing. H.264 may need a bit more than a more efficient format.
    let source_k = if i.bitrate > 0.0 { (i.bitrate / 1000.0 * 1.5).max(500.0) } else { f64::MAX };
    let mut short_sides: Vec<u32> = [top].into_iter().chain(wanted.iter().copied()).filter(|s| *s <= top).collect();
    short_sides.dedup();
    if w.short_side > 0 {
        short_sides = vec![w.short_side.min(top)];
    }
    let mut rates = vec![if fps > 61.0 { 60.0 } else { fps }];
    if fps > 45.0 {
        rates.push(30.0);
    }
    if fps > 61.0 {
        rates.insert(0, fps);
    }
    if w.fps > 0.0 {
        rates = vec![w.fps.min(fps)];
    }
    let points = |s: u32| s as f64 * s as f64 * form;
    // The table is for H.264. AV1 gets by with about two thirds of the data for the same picture.
    let saving = match w.codec() { "av1" => 1.5, "hevc" => 1.3, _ => 1.0 };
    Some(short_sides.iter().flat_map(|s| rates.iter().map(move |r| (*s, *r))).map(|(s, r)| {
        let bpp = video_k.max(0.0) * 1000.0 / (points(s) * r);
        let n = estimate_score(s as f64 / top.min(1080) as f64, r, bpp * saving); // the table knows 1080p at most, above that the same row applies
        let dims = if s == short { (b, h) } else if h <= b { (even(s as f64 * b as f64 / h as f64), s & !1) } else { (s & !1, even(s as f64 * h as f64 / b as f64)) };
        let ceiling_k = (ENOUGH_BPP / saving * points(s) * r / 1000.0).min(source_k);
        let video_kbps = video_k.min(ceiling_k);
        let bytes = ((video_kbps + audio_k as f64) * length * 125.0).min(free);
        let kind = if bpp * saving < 0.008 || video_k < 60.0 { Kind::TooLong } else { Kind::Encode };
        Plan { kind, short_side: s, fps: r, dims, bytes, length, score: n, better: None, codec: w.codec().into(), audio_k, ceiling_k, level: 0.0 }
    }).collect())
}

/// Plans that are worth a sample, plus the reference (largest resolution allowed, highest frame rate).
/// The table comes from the hardest case, fast game scenes. Everything else rather takes more resolution, never less: per frame rate
/// samples go from its suggestion upwards, at most three sizes. Those in between bring half a point at most (measured).
/// It only goes on with 30 instead of 60 frames/s if the video is very difficult. Then the table is right, one size is enough.
/// Rates above 60 are added with one size, for comparing. They are never recommended.
fn candidates(i: &MediaInfo, w: &Request, length: f64) -> Option<(Plan, Vec<Plan>)> {
    let all = grid(i, w, length, &[2160, 1440, 1080, 900, 720, 540, 480, 360])?;
    let reference = all.iter().max_by(|a, b| a.short_side.cmp(&b.short_side).then(a.fps.total_cmp(&b.fps)))?.clone();
    let mut rates: Vec<f64> = all.iter().map(|p| p.fps).collect();
    rates.dedup();
    rates.sort_by(|a, b| b.total_cmp(a));
    rates.dedup();
    let fast = rates.len() > 1 && rates[0] > 61.0;
    let mut out: Vec<Plan> = Vec::new();
    for (n, rate) in rates.into_iter().enumerate() {
        let many_entries = if n == usize::from(fast) { if fast { 2 } else { 3 } } else { 1 };
        let mut l: Vec<&Plan> = all.iter().filter(|p| p.fps == rate && p.kind == Kind::Encode).collect();
        l.sort_by_key(|p| p.short_side);
        let Some(from) = (0..l.len()).max_by(|&a, &b| l[a].score.total_cmp(&l[b].score)) else { continue };
        if many_entries == 1 {
            out.push(l[from].clone());
            continue;
        }
        // From the top down to the suggestion of the table: sizes close to each other hardly differ, the larger one of them is enough
        let mut apart: Vec<&Plan> = Vec::new();
        for p in l.iter().rev() {
            if apart.last().is_none_or(|q| q.short_side > l[from].short_side && p.short_side as f64 * 1.3 <= q.short_side as f64) {
                apart.push(p);
            }
        }
        out.extend(apart.into_iter().rev().take(many_entries).cloned());
    }
    Some((reference, out))
}

/// Find the best resolution and frame rate with short samples (probes.rs). If that fails, the estimate stays.
fn probed(tools: &Tools, ctx: &Ctx, i: &MediaInfo, w: &Request, p: Plan, source: &Path, sink: &dyn Sink) -> Result<Plan, String> {
    let disabled = std::env::var_os("G2P_PROBEN").is_some_and(|v| v == "0");
    let Some((reference, plans)) = candidates(i, w, p.length).filter(|k| k.1.len() > 1 && tools.vmaf_cuda && !disabled) else { return Ok(p) };
    sink.progress("Beste Auflösung suchen", 0.0, "");
    let t = std::time::Instant::now();
    match probes::measure(tools, ctx, i, w, source, &reference, &plans, None) {
        Err(e) if ctx.cancelled() || e == ff::CANCELLED => Err(ff::CANCELLED.into()),
        Err(e) => {
            sink.log(&format!("Hinweis: Die Auflösung wird geschätzt statt gemessen. ({})", ff::last_line(&e)));
            Ok(p)
        }
        Ok(probes::Measured { values, .. }) => {
            let list: Vec<String> = plans.iter().zip(&values).map(|(p, g)| format!("{}p{:.0} {:.1}/{:.1}", p.short_side, p.fps, g.mean, g.weak)).collect();
            let k = choose(&plans, &values).ok_or("keine Proben")?;
            let (best, quality) = (plans[k].clone(), values[k]);
            sink.log(&format!("Auflösung gemessen: {} → {}p{:.0} ({:.1} s)", list.join(" · "), best.short_side, best.fps, t.elapsed().as_secs_f64()));
            Ok(Plan { score: quality.mean, level: quality.level, better: None, ..best })
        }
    }
}

/// Number of the version that looks best according to the samples.
fn choose(plans: &[Plan], values: &[probes::Quality]) -> Option<usize> {
    // The average alone praises large pictures that fall apart in difficult places. So the weakest second counts just as much.
    let presentable = |g: &probes::Quality| g.mean >= PRESENTABLE.0 && g.weak >= PRESENTABLE.1;
    // Hardly any receiver can show more than 60 frames/s: only if there is nothing else
    let value = |k: usize| (values[k].mean + values[k].weak) / 2.0 - if plans[k].fps > 61.0 { 100.0 } else { 0.0 } + if plans[k].fps > 45.0 && presentable(&values[k]) { SMOOTH } else { 0.0 };
    let n = plans.len().min(values.len());
    let highest = (0..n).map(value).fold(f64::MIN, f64::max);
    // Almost equally good: rather smooth. If it looks very good anyway, the larger picture, otherwise the smaller one: that is finished sooner
    // and survives difficult places better.
    let near: Vec<usize> = (0..n).filter(|&k| value(k) >= highest - CLOSE).collect();
    let prefer_big = near.iter().all(|&k| values[k].mean >= VERY_GOOD);
    near.into_iter().max_by(|&a, &b| {
        let (a, b) = (&plans[a], &plans[b]);
        a.fps.total_cmp(&b.fps).then(if prefer_big { a.short_side.cmp(&b.short_side) } else { b.short_side.cmp(&a.short_side) })
    })
}

/// The plan for a version that was chosen in "Target size".
fn chosen(i: &MediaInfo, w: &Request, length: f64, (short_side, fps, level): (u32, f64, f64)) -> Option<Plan> {
    let l = grid(i, w, length, &[short_side])?;
    l.into_iter().find(|p| p.kind == Kind::Encode && p.short_side == short_side && (p.fps - fps).abs() < 0.01).map(|p| Plan { level, ..p })
}

/// For "Target size": what comes out as in the preview, plus every version tried with its measured quality and pictures from the video.
/// The same question is answered from the cache right away.
fn versions(tools: &Tools, ctx: &Ctx, source: &Path, w: &Request) -> Result<Value, String> {
    let i = probe(tools, source)?;
    let p = plan(&i, w)?;
    let mut out = p.as_json();
    out["varianten"] = json!([]);
    let Some((reference, plans)) = candidates(&i, w, p.length).filter(|k| p.kind == Kind::Encode && !k.1.is_empty() && tools.vmaf_cuda) else { return Ok(out) };
    let folder = crate::media::cached(source, &format!("probes1-{:?}", Request { choice: None, name: String::new(), container: String::new(), ..w.clone() }), "probes")?;
    if let Some(v) = std::fs::read_to_string(folder.join("probes.json")).ok().and_then(|t| serde_json::from_str(&t).ok()) {
        return Ok(v);
    }
    // Every measurement has its own folder until it is done: one that was replaced would otherwise clear away the pictures of the new one
    static COUNTER: AtomicU32 = AtomicU32::new(0);
    let staging = folder.with_extension(format!("{}-{}.probes", std::process::id(), COUNTER.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    let m = match probes::measure(tools, ctx, &i, w, source, &reference, &plans, Some(&staging)) {
        Ok(m) if !ctx.cancelled() => m,
        r => {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(r.err().unwrap_or_else(|| ff::CANCELLED.into()));
        }
    };
    let _ = std::fs::remove_dir_all(&folder);
    // If a window is showing the old pictures right now, the new ones simply stay where they are
    let folder = if std::fs::rename(&staging, &folder).is_ok() { folder } else { staging };
    let pictures = |name: String| (1..=m.spots.len()).map(|n| folder.join(format!("{name}-{n}.jpg"))).collect::<Vec<_>>();
    out["varianten"] = plans.iter().zip(&m.values).enumerate().map(|(k, (p, g))| json!({ "seite": p.short_side, "fps": p.fps, "breite": p.dims.0, "hoehe": p.dims.1,
        "mittel": g.mean, "schwach": g.weak, "stufe": g.level, "bild_k": video_k(p), "deckel_k": p.ceiling_k,
        "film": folder.join(format!("v{k}.mp4")), "bilder": pictures(format!("v{k}")), "originale": pictures(format!("o{}", m.rate[k])) })).collect();
    out["beste"] = json!(choose(&plans, &m.values));
    out["stellen"] = json!(m.spots);
    out["orte"] = json!(m.places);
    out["ton_k"] = json!(p.audio_k);
    out["abstand"] = json!(jobs::QUALITY_CURVE);
    let _ = std::fs::write(folder.join("probes.json"), out.to_string());
    remove_old_probes(&folder);
    Ok(out)
}

/// Pictures need space: only the newest samples stay, the rest goes at the next program start at the latest.
fn remove_old_probes(newest: &Path) {
    let Some(rd) = newest.parent().and_then(|d| std::fs::read_dir(d).ok()) else { return };
    let mut l: Vec<(std::time::SystemTime, PathBuf)> = rd.flatten().map(|f| f.path()).filter(|p| ext_of(p) == "probes" && p != newest)
        .filter_map(|p| Some((p.metadata().ok()?.modified().ok()?, p))).collect();
    l.sort_by_key(|x| std::cmp::Reverse(x.0));
    l.iter().skip(MAX_PROBES - 1).for_each(|(_, p)| drop(std::fs::remove_dir_all(p)));
}

fn even(x: f64) -> u32 {
    ((x / 2.0).round() as u32).max(1) * 2
}

// --------------------------------------------------------------------------- encoding

/// `output` = folder for the result, empty = next to the original. Plan: { pfad, von, bis, mb, format, wahl, … }, see `Request::parse`
pub fn run(tools: &Tools, ctx: &Ctx, output: &Path, a: &Value, sink: &dyn Sink) -> Result<JobResult, String> {
    let (source, w) = (path(a), Request::parse(a)?);
    let t = std::time::Instant::now();
    sink.progress("Datei lesen", 0.0, "");
    let i = ff::probe(tools, Some(ctx), &source)?;
    let p = plan(&i, &w)?;
    let mut out = match p.kind {
        Kind::TooLong => return Err(too_long(&p)),
        Kind::Original => JobResult { outputs: vec![source.to_string_lossy().into_owned()], in_bytes: i.size, out_bytes: i.size, skipped: true, ..Default::default() },
        _ => {
            let p = match w.choice.filter(|_| p.kind == Kind::Encode).and_then(|x| chosen(&i, &w, p.length, x)) {
                Some(p) => p,
                None if p.kind == Kind::Encode => probed(tools, ctx, &i, &w, p, &source, sink)?,
                None => p,
            };
            let folder = if output.as_os_str().is_empty() { source.parent().unwrap_or(Path::new("")) } else { output };
            let name = if w.name.is_empty() { source.file_stem().unwrap_or_default().to_string_lossy().into_owned() } else { w.name.replace(['\\', '/', ':', '*', '?', '"', '<', '>', '|'], "_") };
            let target = folder.join(format!("{name}.{}", if w.container == "mkv" && p.kind == Kind::Encode { "mkv" } else { "mp4" }));
            encode_to(tools, ctx, &i, &w, &p, &source, &target, false, sink)?
        }
    };
    out.seconds = t.elapsed().as_secs_f64();
    Ok(out)
}

/// A job of the queue that is brought to a target size (watched folders, `--max-mb`). The same details and samples as in the area "Target size".
pub(crate) struct IntoFile {
    w: Request,
    p: Plan,
}

impl IntoFile {
    /// None = the file fits already and stays as it is.
    pub(crate) fn new(i: &MediaInfo, args: &Value, range: Option<(f64, f64)>) -> Result<Option<IntoFile>, String> {
        let mut w = Request::parse(args)?;
        (w.from, w.until) = range.unwrap_or_default();
        let p = plan(i, &w)?;
        match p.kind {
            Kind::TooLong => Err(too_long(&p)),
            Kind::Original => Ok(None),
            _ => Ok(Some(IntoFile { w, p })),
        }
    }
    pub(crate) fn speed(&self) -> f64 {
        self.w.speed()
    }
    /// Writes the result exactly to `target`.
    pub(crate) fn write(&self, tools: &Tools, ctx: &Ctx, i: &MediaInfo, source: &Path, target: &Path, sink: &dyn Sink) -> Result<(), String> {
        let _ = std::fs::remove_file(target); // leftover of a crash, otherwise the result would be called "… (2)"
        let p = if self.p.kind == Kind::Encode { probed(tools, ctx, i, &self.w, self.p.clone(), source, sink)? } else { self.p.clone() };
        let r = encode_to(tools, ctx, i, &self.w, &p, source, target, true, sink)?;
        let there = Path::new(&r.outputs[0]);
        if there != target {
            jobs::finish_file(there, target)?;
        }
        Ok(())
    }
}

fn too_long(p: &Plan) -> String {
    match p.better {
        Some(s) => format!("Dafür ist das Video zu lang. Nimm höchstens {s} Sekunden oder eine größere Grenze."),
        None => "Dafür ist das Video zu lang. Nimm ein kürzeres Stück oder eine größere Grenze.".into(),
    }
}

/// `nested`: runs inside a job of the queue that writes the note for an interrupted run itself.
#[allow(clippy::too_many_arguments)]
fn encode_to(tools: &Tools, ctx: &Ctx, i: &MediaInfo, w: &Request, p: &Plan, source: &Path, target: &Path, nested: bool, sink: &dyn Sink) -> Result<JobResult, String> {
    let mut last_error = String::new();
    // The finished piece is always weighed. If it doesn't fit against all expectations, it starts over with less picture.
    for n in 0..4 {
        let plan = if n == 0 { Some(p.clone()) } else { best_plan(i, w, p.length, n - 1) };
        let Some(plan) = plan else { break };
        let mut job = job_for(i, w, &plan, source, target)?;
        job.nested = nested;
        let r = jobs::run_job(tools, ctx, &job, sink);
        if ctx.cancelled() {
            if let Ok(r) = &r {
                r.outputs.iter().for_each(|f| drop(std::fs::remove_file(f))); // only just created
            }
            return Err(ff::CANCELLED.into());
        }
        match r {
            Ok(mut r) => {
                let f = PathBuf::from(r.outputs.first().ok_or("Es kam keine Datei heraus.")?);
                let bytes = f.metadata().map_err(|e| e.to_string())?.len();
                if bytes > 0 && bytes as f64 <= w.limit() {
                    r.out_bytes = bytes;
                    r.note = json!({ "seite": plan.short_side, "fps": plan.fps, "art": plan.as_json()["art"] }).to_string();
                    return Ok(r);
                }
                let _ = std::fs::remove_file(&f);
                last_error = format!("{:.2} MB", bytes as f64 / 1e6);
                sink.log(&format!("Noch zu groß ({last_error}), nächster Versuch mit weniger Bild."));
            }
            Err(e) if e.contains("zu wenig. Bitte") || e.contains("zu klein. Bitte mehr MB") => last_error = e,
            Err(e) => return Err(e),
        }
    }
    Err(format!("Das Video passt nicht unter die Grenze. Nimm ein kürzeres Stück oder eine größere Grenze. ({last_error})"))
}

fn job_for(i: &MediaInfo, w: &Request, p: &Plan, source: &Path, target: &Path) -> Result<Job, String> {
    let (b, h) = w.dims(i);
    // `scale_h` is always the height, planning goes by the short side
    let height = if p.dims == (b, h) { 0 } else { p.dims.1 };
    let pack = p.kind == Kind::Remux;
    // If the limit is far away, one pass with a fixed bitrate is enough. It doesn't have to hit exactly, it is weighed anyway.
    let locker = p.bytes < w.limit() * 0.75;
    let piece: Vec<Value> = w.range(i.duration).map(|(a, b)| json!({ "start": a, "end": b })).into_iter().collect();
    let many_entries = i.audio.len() > 1;
    let audio = if i.audio.is_empty() { "none" } else if pack && !many_entries && matches!(i.audio[0].codec.as_str(), "aac" | "mp3") { "copy" } else { "aac" };
    // Measured on 2026-12-27: P4 looks like P6 and takes half the time. With this little bitrate, distributing bits within the picture (AQ)
    // costs three to eleven VMAF points at strength 8. Key frames every 5 instead of 2 s bring another half point.
    let mut job = json!({ "id": "size", "input": source, "output": target, "segments": piece, "join": true, "mode": if pack { "copy" } else { "simple" },
        "video": { "codec": w.codec(), "preset": "p4", "tune": "hq", "aq_strength": 1, "ten_bit": false, "rc": if locker { "bitrate" } else { "size" }, "size_mb": p.bytes / 1048576.0, "cq": 24, "start_cq": p.level, "bitrate_k": video_k(p), "multipass": true,
            "scale_h": height, "fps": if p.fps < w.rate(i) - 0.01 { p.fps } else { 0.0 }, "gop_s": 5, "tonemap": true },
        "smart": { "target": "vmaf", "vmaf": 93, "percent": 50, "size_mb": p.bytes / 1048576.0, "bitrate_k": 3000, "probes": [26, 38], "workers": 6, "min_scene": 2, "max_scene": 10, "scene_threshold": 8,
            "refine": 1, "tol_low": 0.5, "tol_high": 1.5, "measure": "auto", "subsample": 0, "keep_work": false, "report": false },
        "audio": { "mode": audio, "bitrate_k": if pack { 160 } else { p.audio_k.max(64) }, "first_only": false, "mix": many_entries, "stereo": true },
        // Without the details of the source: phone videos often name the place of recording there
        "subs": false, "metadata": w.keep_metadata, "tag": w.tag, "overwrite": false, "on_exists": "rename", "faststart": true });
    if !pack {
        for (k, customised) in [("video", &w.video), ("audio", &w.audio)] {
            if customised.is_object() {
                merge(&mut job[k], customised.clone());
            }
        }
        if p.audio_k == 0 {
            job["audio"]["mode"] = json!("none");
        }
    }
    serde_json::from_value(job).map_err(|e| e.to_string())
}

/// Overrides single fields, nested ones too.
fn merge(target: &mut Value, new: Value) {
    match (target, new) {
        (Value::Object(z), Value::Object(n)) => n.into_iter().for_each(|(k, v)| merge(z.entry(k).or_insert(Value::Null), v)),
        (z, n) => *z = n,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ff::AudioInfo;

    fn info(b: u32, h: u32, fps: f64, secs: f64, mbit: f64, codec: &str, file: &str) -> MediaInfo {
        let audio_codec = AudioInfo { codec: "aac".into(), channels: 2, ..Default::default() };
        MediaInfo { path: file.into(), width: b, height: h, fps, duration: secs, size: (secs * mbit * 125_000.0) as u64, bitrate: mbit * 1e6, codec: codec.into(), pix_fmt: "yuv420p".into(), audio: vec![audio_codec], ..Default::default() }
    }
    fn w(from: f64, until: f64, mb: f64) -> Request {
        Request { from, until, mb, ..Default::default() }
    }

    #[test]
    fn resolution_and_rate_match_length_and_limit() {
        let i = info(2560, 1440, 120.0, 300.0, 25.0, "av1", "a.mp4");
        let p = |s: f64, mb: f64| plan(&i, &w(300.0 - s, 300.0, mb)).unwrap();
        let short = |x: &Plan| (x.dims, x.fps, x.as_json()["guete"].as_str().unwrap().to_string());
        assert_eq!(short(&p(15.0, 20.0)), ((1920, 1080), 60.0, "gut".into()));
        assert_eq!(short(&p(30.0, 20.0)), ((1280, 720), 60.0, "weicher".into()));
        assert_eq!(short(&p(30.0, 50.0)), ((1920, 1080), 60.0, "gut".into()));
        let long = p(120.0, 10.0);
        assert_eq!((short(&long).2.as_str(), long.better), ("matsch", Some(30)));
        assert_eq!(long.fps, 30.0);
        for s in [15.0, 30.0, 60.0, 299.0] {
            for mb in [10.0, 20.0, 50.0, 500.0] {
                assert!(p(s, mb).bytes <= mb * 0.98e6, "{s} {mb}");
            }
        }
        assert!(p(15.0, 500.0).bytes < 40e6, "nicht künstlich aufblasen");
        let rc = |s: f64, mb: f64| { let x = w(300.0 - s, 300.0, mb); job_for(&i, &x, &plan(&i, &x).unwrap(), Path::new("a.mp4"), Path::new("b.mp4")).unwrap().video.rc };
        assert_eq!((rc(15.0, 500.0).as_str(), rc(30.0, 20.0).as_str()), ("bitrate", "size"), "nur ohne Druck ein einziger Durchlauf");
        assert!(best_plan(&MediaInfo { bitrate: 2e6, ..i.clone() }, &w(0.0, 0.0, 500.0), 30.0, 0).unwrap().bytes < 13e6, "nie mehr als das Anderthalbfache der Quelle");
    }

    /// Watched folders: if it fits already, nothing is encoded. If it is too long, there is an error instead of a mushy file.
    #[test]
    fn job_of_the_queue() {
        let new = |i: &MediaInfo, a: Value, b| IntoFile::new(i, &a, b);
        let small = info(1920, 1080, 60.0, 10.0, 4.0, "h264", "a.mp4");
        assert!(new(&small, json!({ "mb": 10 }), None).unwrap().is_none(), "5 MB passen in 10 MB");
        assert!(new(&small, json!({ "mb": 10, "video": { "speed": 2.0 } }), None).unwrap().is_some_and(|x| x.speed() == 2.0 && x.p.kind == Kind::Encode), "schneller heißt neu rechnen");
        assert!(new(&small, json!({ "mb": 10 }), Some((2.0, 5.0))).unwrap().is_some_and(|x| (x.w.from, x.w.until) == (2.0, 5.0)));
        let prefer_big = info(2560, 1440, 60.0, 30.0, 50.0, "av1", "a.mkv");
        assert!(new(&prefer_big, json!({ "mb": 10, "format": "av1", "seite": 720, "fps": 30 }), None).unwrap().is_some_and(|x| x.p.kind == Kind::Encode && (x.p.short_side, x.p.fps) == (720, 30.0)));
        assert!(new(&info(2560, 1440, 60.0, 36000.0, 50.0, "av1", "a.mkv"), json!({ "mb": 1 }), None).err().unwrap().contains("zu lang"));
        assert!(new(&small, json!({}), None).is_err(), "ohne Größe");
    }

    #[test]
    fn portrait_wide_and_small() {
        let p = plan(&info(1080, 1920, 60.0, 60.0, 30.0, "h264", "a.mp4"), &w(0.0, 0.0, 20.0)).unwrap();
        assert!(p.dims.0 < p.dims.1 && p.dims.0 == p.short_side, "{p:?}");
        let j = job_for(&info(1080, 1920, 60.0, 60.0, 30.0, "h264", "a.mp4"), &w(0.0, 0.0, 20.0), &p, Path::new("a.mp4"), Path::new("b.mp4")).unwrap();
        assert_eq!(j.video.scale_h, p.dims.1, "scale_h ist die Höhe");
        let p = plan(&info(5120, 1440, 60.0, 10.0, 60.0, "hevc", "a.mp4"), &w(0.0, 9.0, 500.0)).unwrap();
        assert!(p.dims.0 <= 4096, "{p:?}");
        let p = plan(&info(640, 360, 30.0, 60.0, 8.0, "h264", "a.mp4"), &w(0.0, 0.0, 20.0)).unwrap();
        assert_eq!((p.dims, p.fps, p.score >= GOOD), ((640, 360), 30.0, true), "Kleines wird nie größer");
    }

    #[test]
    fn what_fits_is_not_encoded_again() {
        let kind = |i: &MediaInfo, x: Request| plan(i, &x).unwrap().kind;
        let small = info(1920, 1080, 60.0, 10.0, 8.0, "h264", "a.mp4");
        assert_eq!(kind(&small, w(0.0, 0.0, 20.0)), Kind::Original);
        assert_eq!(kind(&small, w(0.0, 10.0, 20.0)), Kind::Original, "bis zum Ende ist das ganze Video");
        assert_eq!(kind(&small, w(0.0, 0.0, 10.0)), Kind::Original, "genau auf der Grenze");
        assert_eq!(kind(&small, w(0.0, 0.0, 9.9)), Kind::Encode);
        assert_eq!(kind(&small, w(2.0, 8.0, 20.0)), Kind::Encode);
        let mut mkv = info(1920, 1080, 60.0, 10.0, 8.0, "av1", "a.mkv");
        assert_eq!(kind(&mkv, w(0.0, 0.0, 20.0)), Kind::Remux);
        mkv.path = "a.mp4".into();
        mkv.audio.push(mkv.audio[0].clone());
        assert_eq!(kind(&mkv, w(0.0, 0.0, 20.0)), Kind::Remux, "zwei Tonspuren müssen gemischt werden");
        mkv.codec = "mpeg4".into();
        assert_eq!(kind(&mkv, w(0.0, 0.0, 20.0)), Kind::Encode);
    }

    #[test]
    fn far_too_long_is_said_beforehand() {
        let i = info(1920, 1080, 60.0, 7200.0, 20.0, "h264", "a.mp4");
        let p = plan(&i, &w(0.0, 0.0, 10.0)).unwrap();
        assert_eq!((p.kind, p.better), (Kind::TooLong, Some(30)));
        assert!(plan(&MediaInfo::default(), &w(0.0, 0.0, 10.0)).is_err());
        assert!(Request::parse(&json!({ "mb": 0 })).is_err() && Request::parse(&json!({ "mb": 10, "von": -3 })).unwrap().from == 0.0);
    }

    #[test]
    fn place_of_recording_never_leaves() {
        let mut i = info(1920, 1080, 60.0, 10.0, 8.0, "h264", "a.mp4");
        assert_eq!(plan(&i, &w(0.0, 0.0, 20.0)).unwrap().kind, Kind::Original);
        i.place = true;
        let p = plan(&i, &w(0.0, 0.0, 20.0)).unwrap();
        assert_eq!(p.kind, Kind::Remux);
        let j = job_for(&i, &w(0.0, 0.0, 20.0), &p, Path::new("a.mp4"), Path::new("b.mp4")).unwrap();
        assert_eq!((j.mode.as_str(), j.metadata), ("copy", false), "ohne Angaben, ohne neu zu rechnen");
        assert_eq!(plan(&i, &Request { keep_metadata: true, ..w(0.0, 0.0, 20.0) }).unwrap().kind, Kind::Original, "wer die Angaben behalten will, behält auch die Datei");
        assert!(["location", "location-eng", "com.apple.quicktime.location.iso6709", "\u{a9}xyz"].iter().all(|k| ff::names_place(k)));
        assert!(!["major_brand", "creation_time", "title"].iter().any(|k| ff::names_place(k)));
    }

    #[test]
    fn probes_go_up_from_the_estimate() {
        let k = |i: &MediaInfo, mb: f64| {
            let (reference, l) = candidates(i, &w(0.0, 0.0, mb), i.duration).unwrap();
            ((reference.short_side, reference.fps), l.iter().map(|p| (p.short_side, p.fps)).collect::<Vec<_>>())
        };
        // the four clips from the comparison of 2026-12-27 where the estimate was off
        assert_eq!(k(&info(3840, 1608, 24.0, 45.0, 21.0, "h264", "a.mp4"), 10.0), ((1080, 24.0), vec![(540, 24.0), (720, 24.0), (1080, 24.0)]));
        let (reference, l) = k(&info(1920, 1080, 60.0, 60.0, 4.2, "h264", "a.mp4"), 10.0);
        assert_eq!(reference, (1080, 60.0));
        assert!(l.contains(&(1080, 60.0)) && l.contains(&(720, 60.0)) && l.iter().any(|p| p.1 == 30.0) && l.len() <= 4, "{l:?}");
        // plenty of room: there is nothing to measure
        assert_eq!(k(&info(1920, 1080, 30.0, 8.0, 60.0, "h264", "a.mp4"), 50.0).1.len(), 1);
        for mb in [10.0, 20.0, 50.0] {
            for i in [info(2560, 1440, 120.0, 30.0, 50.0, "av1", "a.mp4"), info(1080, 1920, 60.0, 90.0, 30.0, "h264", "a.mp4"), info(640, 360, 30.0, 600.0, 8.0, "h264", "a.mp4")] {
                let (_, l) = candidates(&i, &w(0.0, 0.0, mb), i.duration).unwrap();
                assert!(l.len() <= 4 && l.iter().all(|p| p.bytes <= mb * 0.98e6 && p.dims.0 % 2 + p.dims.1 % 2 == 0), "{l:?}");
            }
        }
    }

    #[test]
    fn av1_may_be_bigger_and_sharper() {
        let i = info(3840, 2160, 60.0, 60.0, 60.0, "h264", "a.mp4");
        let with_mb = |mb: f64, av1: bool| Request { codec: if av1 { "av1" } else { "h264" }.into(), ..w(0.0, 0.0, mb) };
        let k = |mb: f64, av1: bool| candidates(&i, &with_mb(mb, av1), 60.0).unwrap();
        assert_eq!((k(400.0, false).0.dims, k(400.0, true).0.dims), ((1920, 1080), (3840, 2160)));
        let best = |av1: bool| best_plan(&i, &with_mb(25.0, av1), 60.0, 0).unwrap();
        assert!(k(400.0, true).1.iter().any(|p| p.short_side == 2160) && best(true).codec == "av1");
        let hd = info(1920, 1080, 60.0, 60.0, 30.0, "h264", "a.mp4");
        let n = |av1: bool| grid(&hd, &with_mb(20.0, av1), 60.0, &[1080]).unwrap()[0].score;
        assert!(n(true) > n(false) + 5.0, "gleiche Größe, besseres Bild");
        let w = with_mb(20.0, true);
        let j = job_for(&hd, &w, &plan(&hd, &w).unwrap(), Path::new("a.mp4"), Path::new("b.mp4")).unwrap();
        assert_eq!(j.video.codec, "av1");
    }

    #[test]
    fn chosen_version_is_used() {
        let i = info(1920, 1080, 60.0, 60.0, 30.0, "h264", "a.mp4");
        let w = Request::parse(&json!({ "mb": 20, "format": "h264", "wahl": { "seite": 720, "fps": 30.0, "stufe": 31.5 } })).unwrap();
        assert_eq!((w.codec(), w.choice), ("h264", Some((720, 30.0, 31.5))));
        let p = chosen(&i, &w, 60.0, w.choice.unwrap()).unwrap();
        assert_eq!((p.dims, p.fps, p.level), ((1280, 720), 30.0, 31.5));
        assert!(chosen(&i, &w, 60.0, (1440, 60.0, 30.0)).is_none(), "größer als die Quelle gibt es nicht");
    }

    #[test]
    fn target_size_offers_120_frames_and_fixed_versions() {
        let i = info(2560, 1440, 120.0, 30.0, 50.0, "av1", "a.mp4");
        let k = |w: Request| candidates(&i, &w, 30.0).map(|(b, l)| (b.fps, l.iter().map(|p| (p.short_side, p.fps)).collect::<Vec<_>>())).unwrap();
        let (reference, l) = k(w(0.0, 0.0, 40.0));
        assert_eq!(reference, 120.0);
        assert!(l.iter().filter(|p| p.1 == 120.0).count() == 1 && l.iter().any(|p| p.1 == 60.0) && l.iter().any(|p| p.1 == 30.0) && l.len() <= 4, "{l:?}");
        assert_eq!(k(Request { short_side: 1440, fps: 120.0, ..w(0.0, 0.0, 40.0) }).1, vec![(1440, 120.0)], "festgelegt gilt, auch in H.264");
        assert!(k(Request { short_side: 720, ..w(0.0, 0.0, 40.0) }).1.iter().all(|p| p.0 == 720));
        assert_eq!(k(Request { fps: 24.0, ..w(0.0, 0.0, 40.0) }).0, 24.0);
        // 120 is never recommended on its own
        let plans = candidates(&i, &w(0.0, 0.0, 40.0), 30.0).unwrap().1;
        let good: Vec<_> = plans.iter().map(|_| probes::Quality { mean: 95.0, weak: 93.0, level: 20.0 }).collect();
        assert_eq!(plans[choose(&plans, &good).unwrap()].fps, 60.0);
        assert_eq!(plan(&i, &w(0.0, 0.0, 40.0)).unwrap().fps, 60.0);
    }

    /// `--height` on the command line: at most this many lines, the best size below that is still searched.
    #[test]
    fn height_limit_counts_lines() {
        let sizes = |i: &MediaInfo, max_h: u32| candidates(i, &Request { max_h, ..w(0.0, 0.0, 60.0) }, 30.0).map(|(b, l)| (b.dims, l.iter().map(|p| p.dims.1).max().unwrap())).unwrap();
        let wide = info(2560, 1440, 60.0, 30.0, 50.0, "av1", "a.mp4");
        assert_eq!(sizes(&wide, 900), ((1600, 900), 900));
        assert_eq!(sizes(&wide, 4320), sizes(&wide, 0), "no limit below the source");
        let (dims, most) = sizes(&info(1080, 1920, 60.0, 30.0, 30.0, "h264", "a.mp4"), 1280);
        assert!(dims == (720, 1280) && most <= 1280, "upright: the long side counts, {dims:?} {most}");
        // The file already fits but has too many lines: it still has to get smaller
        let small = info(1920, 1080, 60.0, 10.0, 8.0, "h264", "a.mp4");
        let p = |max_h: u32| plan(&small, &Request { max_h, ..w(0.0, 0.0, 20.0) }).unwrap();
        assert_eq!((p(1080).kind, p(0).kind), (Kind::Original, Kind::Original));
        assert!(p(720).kind == Kind::Encode && p(720).dims == (1280, 720), "{:?}", p(720));
    }

    #[test]
    fn own_settings_arrive() {
        let i = info(1920, 1080, 60.0, 60.0, 30.0, "h264", "a.mp4");
        let w = Request::parse(&json!({ "mb": 20, "format": "hevc", "video": { "preset": "p7", "crop": { "x": 656, "y": 0, "w": 608, "h": 1080 }, "speed": 2, "codec": "av1", "scale_h": 5 },
            "ton": { "mode": "opus", "bitrate_k": 64 }, "angaben": true })).unwrap();
        assert!(w.customised() && w.codec() == "hevc" && w.video.get("scale_h").is_none(), "Unbekanntes und Festgelegtes bleibt draußen: {w:?}");
        let p = plan(&i, &w).unwrap();
        assert_eq!((p.length, p.audio_k, p.dims.0 < p.dims.1), (30.0, 64, true), "doppelt so schnell ist halb so lang: {p:?}");
        let j = job_for(&i, &w, &p, Path::new("a.mp4"), Path::new("b.mp4")).unwrap();
        assert_eq!((j.video.codec.as_str(), j.video.preset.as_str(), j.video.speed, j.audio.mode.as_str(), j.metadata), ("hevc", "p7", 2.0, "opus", true));
        let silent = Request { audio: json!({ "mode": "none" }), ..w.clone() };
        assert_eq!(plan(&i, &silent).unwrap().audio_k, 0);
        assert!(video_k(&plan(&i, &silent).unwrap()) >= video_k(&p));
        // nothing set: go on as before
        assert!(!Request::parse(&json!({ "mb": 20, "video": { "preset": "p5" }, "ton": {} })).unwrap().customised());
    }

    #[test]
    fn the_best_version_is_presentable_and_smooth() {
        let i = info(1920, 1080, 60.0, 60.0, 30.0, "h264", "a.mp4");
        let l = grid(&i, &w(0.0, 0.0, 20.0), 60.0, &[1080, 720]).unwrap(); // 1080p60, 1080p30, 720p60, 720p30
        let g = |x: [(f64, f64); 4]| x.map(|(mean, weak)| probes::Quality { mean, weak, level: 30.0 });
        let best = |x| choose(&l, &g(x)).map(|k| (l[k].short_side, l[k].fps));
        assert_eq!(best([(90.0, 85.0), (93.0, 90.0), (90.5, 85.5), (91.0, 86.0)]), Some((1080, 60.0)), "sehr gut: großes Bild und flüssig");
        assert_eq!(best([(60.0, 40.0), (74.0, 60.0), (66.0, 50.0), (73.5, 60.0)]), Some((720, 30.0)), "schwer: lieber klein und sauber");
        assert_eq!(choose(&[], &[]), None);
    }

    #[test]
    fn single_fields_can_be_overridden() {
        let mut a = json!({ "video": { "gop_s": 2, "codec": "h264" }, "id": "x" });
        merge(&mut a, json!({ "video": { "gop_s": 5 }, "neu": [1] }));
        assert_eq!(a, json!({ "video": { "gop_s": 5, "codec": "h264" }, "id": "x", "neu": [1] }));
    }

    #[test]
    fn next_attempt_is_always_smaller() {
        let i = info(2560, 1440, 60.0, 30.0, 40.0, "h264", "a.mp4");
        let last = |p: Plan| p.short_side as f64 * p.short_side as f64 * p.fps;
        let l: Vec<f64> = (0..3).map(|n| last(best_plan(&i, &w(0.0, 0.0, 20.0), 30.0, n).unwrap())).collect();
        assert!(l[0] > l[1] && l[1] > l[2], "{l:?}");
    }
}
