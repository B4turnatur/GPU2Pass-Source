// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! One job = one source file + the ranges to keep + settings.
//! Kinds: "copy" (only cut, without encoding), "simple" (one NVENC pass), "smart" (quality target), "groesse" (target size, target_size.rs).
//! Messages to the UI and the names in the JSON are German: ui/ translates the messages when it shows them.

use crate::ff::{self, Ctx, MediaInfo, Tools, CANCELLED};
use crate::filter::{self, Crop, Cut};
use crate::{queue, smart, target_size, watch, win};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

#[derive(Clone, Deserialize, Serialize)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
}

fn d_true() -> bool {
    true
}
fn d_lookahead() -> u32 {
    32
}
fn d_aq() -> u32 {
    8
}
fn d_speed() -> f64 {
    1.0
}

#[derive(Clone, Deserialize, Serialize)]
pub struct VideoOpts {
    /// "av1" | "hevc" | "h264"
    pub codec: String,
    /// "p1" (fast) to "p7" (best quality)
    pub preset: String,
    /// "hq" | "uhq"
    pub tune: String,
    pub ten_bit: bool,
    /// only "simple": "cq" (constant quality) | "bitrate" | "size" (target size `size_mb`)
    pub rc: String,
    pub cq: f64,
    pub bitrate_k: f64,
    pub multipass: bool,
    /// only "simple": target height in pixels, 0 = original
    pub scale_h: u32,
    /// only "simple": target frame rate, 0 = original
    pub fps: f64,
    /// Frames the encoder looks ahead (0 = off, at most 250)
    #[serde(default = "d_lookahead")]
    pub lookahead: u32,
    /// Move bits within a frame to where errors are easier to see
    #[serde(default = "d_true")]
    pub spatial_aq: bool,
    /// the same across several frames
    #[serde(default = "d_true")]
    pub temporal_aq: bool,
    /// 1 (weak) to 15 (strong), 8 = default of the encoder
    #[serde(default = "d_aq")]
    pub aq_strength: u32,
    /// only "simple": distance of the key frames in seconds, 0 = the encoder decides
    #[serde(default)]
    pub gop_s: f64,
    /// additional ffmpeg arguments for the encoder (they are appended, so they override earlier ones)
    #[serde(default)]
    pub extra: String,
    /// Thorough lookahead (`-lookahead_level 3`): ~10 % smaller, ~30 % slower. Only AV1/HEVC with tune hq. Off by default (speed first).
    #[serde(default)]
    pub deep_lookahead: bool,
    // ---- from here on only "simple" (GIF: crop) ----
    /// Crop in pixels of the source as shown upright, before rotating
    #[serde(default)]
    pub crop: Option<Crop>,
    /// clockwise: 0 | 90 | 180 | 270
    #[serde(default)]
    pub rotate: u32,
    /// "" | "h" | "v", applied to the picture after rotating
    #[serde(default)]
    pub flip: String,
    /// 0.25 to 4; the audio goes along, its pitch stays
    #[serde(default = "d_speed")]
    pub speed: f64,
    /// seconds, video and audio
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    /// 0 (off) to 3 (strong)
    #[serde(default)]
    pub denoise: u32,
    #[serde(default)]
    pub sharpen: u32,
    #[serde(default)]
    pub deinterlace: bool,
    /// convert HDR to SDR
    #[serde(default)]
    pub tonemap: bool,
    /// Number of the subtitle track that is burned into the picture
    #[serde(default)]
    pub burn_subs: Option<usize>,
    /// Target size per output file in MB (1048576 bytes) with rc "size"
    #[serde(default)]
    pub size_mb: f64,
    /// only rc "size": the search begins with this quality level, 0 = estimate it (a caller that has samples already knows it)
    #[serde(default)]
    pub start_cq: f64,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct SmartOpts {
    /// Streaming search with a learned CQ and automatic choice of preset.
    #[serde(default)]
    pub adaptive: bool,
    /// Turbo: one pass with live quality control. If that doesn't work, the job ends with the reason, another way never runs on its own.
    #[serde(default)]
    pub turbo: bool,
    /// "vmaf" | "percent" | "size" | "bitrate"
    pub target: String,
    pub vmaf: f64,
    /// What Turbo measures and steers with if `target` is "vmaf": "" / "cvvdp" | "vmaf" | "ssimu2". Everything else always uses VMAF.
    #[serde(default)]
    pub metric: String,
    /// Target score with `metric` "ssimu2" (0 = 60)
    #[serde(default)]
    pub ssimu2: f64,
    /// Target score with `metric` "cvvdp" (0 = 9.55)
    #[serde(default)]
    pub cvvdp: f64,
    /// Prefer calm parts: more quality where weaknesses show, less in fast motion, at about the same size.
    /// Only Turbo with a quality target in VMAF
    #[serde(rename = "ruhig", default)]
    pub calm: bool,
    /// Smaller files with AV1 and CVVDP, short videos take longer (smart/steer.rs). Without the field it is on
    #[serde(default = "d_true")]
    pub smaller: bool,
    /// Together with `smaller`: everything twice, much slower and smaller once more. Without the field it is off
    #[serde(default)]
    pub thorough: bool,
    pub percent: f64,
    pub size_mb: f64,
    pub bitrate_k: f64,
    pub probes: Vec<f64>,
    pub workers: usize,
    pub min_scene: f64,
    pub max_scene: f64,
    pub scene_threshold: f64,
    pub refine: usize,
    pub tol_low: f64,
    pub tol_high: f64,
    /// "auto" | "gpu" | "cpu"
    pub measure: String,
    /// only measure every n-th frame, 0 = automatic (GPU 1, CPU 5)
    pub subsample: usize,
    pub keep_work: bool,
    pub report: bool,
    /// Limits for the CQ level of a scene, 0 = automatic (10 to 55, HEVC 48)
    #[serde(default)]
    pub cq_min: f64,
    #[serde(default)]
    pub cq_max: f64,
    /// Control within a scene: "" / "cq" = quality (CQ) | "qp" = fixed quantiser (experimental)
    #[serde(default)]
    pub rc: String,
    /// Protection against weak single frames: a scene counts at most as (5 % percentile + floor_drop). 0 = off (6 in QP mode).
    #[serde(default)]
    pub floor_drop: f64,
    /// Learn from the probes of a few scenes, the others start with only one probe (only useful for very uniform material)
    #[serde(default)]
    pub pilot: bool,
    /// Short probes: encode + measure the two probes only on this many seconds from the middle of the scene (0 = whole scene).
    /// The final version is still encoded and measured completely.
    #[serde(default)]
    pub short_probe: f64,
    /// Only Turbo with a fixed size (experiment, see smart/budget.rs): start with this quality, 0 = estimate it.
    /// `vmaf` is the upper limit then: the picture doesn't need more, so the file stays smaller.
    #[serde(default)]
    pub start: f64,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct AudioOpts {
    /// "copy" | "aac" | "opus" | "none"
    pub mode: String,
    pub bitrate_k: u32,
    pub first_only: bool,
    /// mix all audio tracks into one (e.g. game + microphone); needs encoding -> with "copy" AAC is used
    #[serde(default)]
    pub mix: bool,
    /// mix down to stereo (only when encoding)
    #[serde(default)]
    pub stereo: bool,
    /// Level the loudness (EBU R128, -16 LUFS); needs encoding -> with "copy" AAC is used
    #[serde(default)]
    pub normalize: bool,
    /// Numbers of the audio tracks that come along (from 0). Empty = all.
    #[serde(default)]
    pub tracks: Vec<usize>,
    /// louder/quieter in decibels; needs encoding
    #[serde(default)]
    pub gain_db: f64,
}

/// What `stream_args` has to know about the source. Filled in by `run_job`, never comes from the job itself.
#[derive(Clone, Default)]
pub struct SrcStreams {
    pub video: String,
    pub audio: Vec<String>,
    pub subs: Vec<String>,
    /// Audio filters before and after mixing and loudness (speed and fades)
    pub af_pre: Vec<String>,
    pub af_post: Vec<String>,
    /// Subtitle track that is already burned into the picture
    pub burned: Option<usize>,
    /// Times no longer match the source (another speed): don't take over subtitles and chapters
    pub retimed: bool,
    /// Metadata from this input instead of the one with the audio
    pub meta: Option<usize>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Job {
    pub id: String,
    pub input: String,
    pub output: String,
    /// Ranges that are kept (seconds from the start of the file). Empty = whole file.
    pub segments: Vec<Segment>,
    /// join several ranges into one file (otherwise one file per range)
    pub join: bool,
    /// "copy" | "simple" | "smart" | "groesse"
    pub mode: String,
    pub video: VideoOpts,
    pub smart: SmartOpts,
    pub audio: AudioOpts,
    pub subs: bool,
    pub metadata: bool,
    /// Name GPU2Pass in the details of the finished file (`credit.rs`). Never when only cutting
    #[serde(default = "d_true")]
    pub tag: bool,
    pub overwrite: bool,
    /// The output exists already: "overwrite" | "rename" (number them) | "skip" | "error". Empty = go by `overwrite`.
    #[serde(default)]
    pub on_exists: String,
    /// Write MP4 so that it starts playing right away (index at the start)
    #[serde(default)]
    pub faststart: bool,
    /// Copy the modification date of the source to the output
    #[serde(default)]
    pub keep_time: bool,
    /// Discard the result if it isn't smaller than the source (only whole files, not with "copy")
    #[serde(default)]
    pub only_smaller: bool,
    /// Original into the recycle bin, the new file gets its name
    #[serde(default)]
    pub replace: bool,
    /// only with `only_smaller`: discard if less than this many percent were saved (0 = only "not smaller")
    #[serde(default)]
    pub min_save_pct: f64,
    /// only with `replace`: replace the original only from this many percent saved (0 = always)
    #[serde(default)]
    pub replace_min_pct: f64,
    /// only with `replace` and Smart: replace the original only from this mean VMAF (0 = off)
    #[serde(default)]
    pub replace_min_vmaf: f64,
    /// when replacing, delete the old original for good instead of putting it into the recycle bin
    #[serde(default)]
    pub delete_original: bool,
    /// without `replace`: the result stays where it is and the original goes away. "papierkorb" (recycle bin), "loeschen" (delete) or a folder (empty
    /// = original stays)
    #[serde(rename = "original_nach", default)]
    pub original_to: String,
    /// the result gets this name if `replace` was requested but nothing was replaced (empty = name stays)
    #[serde(default)]
    pub fallback_output: String,
    #[serde(skip)]
    pub src: SrcStreams,
    /// only "groesse": what the area "Target size" would send (target_size.rs → `Request::parse`)
    #[serde(rename = "groesse", default)]
    pub size_request: serde_json::Value,
    /// Part of another job, which writes the note for an interrupted run itself
    #[serde(skip)]
    pub nested: bool,
}

#[derive(Clone, Serialize)]
pub struct SceneRow {
    /// "ssimu2" or "cvvdp" if all values with `vmaf` in their name come from that metric, otherwise empty
    #[serde(skip_serializing_if = "str::is_empty")]
    pub metric: &'static str,
    pub preset: String,
    pub predicted_cq: Option<f64>,
    pub vmaf_window: Option<f64>,
    /// Calm parts preferred: score and weakest second, weighted by motion. They decide whether the target is met
    #[serde(rename = "geregelt", skip_serializing_if = "Option::is_none")]
    pub steered: Option<(f64, f64)>,
    pub start_s: f64,
    #[serde(rename = "dauer_s")]
    pub duration_s: f64,
    #[serde(rename = "bilder")]
    pub frames: usize,
    pub cq: f64,
    pub bytes: u64,
    #[serde(rename = "quelle_bytes")]
    pub source_bytes: u64,
    pub vmaf: f64,
    #[serde(rename = "vmaf_min_bild")]
    pub vmaf_min_frame: f64,
    /// 5 % percentile of the frame scores (95 % of the frames are at least this good)
    pub vmaf_p5: f64,
    #[serde(rename = "versuche")]
    pub attempts: usize,
    /// "Smaller files" aims at the whole film: this much weaker than the target is fine for a single piece (0 = usual rules)
    #[serde(skip)]
    pub allowed: f64,
}

#[derive(Clone, Serialize)]
pub struct SmartSummary {
    /// What was used for measuring: "vmaf" | "ssimu2" | "cvvdp". All values with `vmaf` in their name go by it.
    pub metric: &'static str,
    /// This many points of the metric correspond to one VMAF point (for the tolerances)
    #[serde(skip)]
    pub per_vmaf: f64,
    pub vmaf_mean: f64,
    pub vmaf_worst: f64,
    pub target_vmaf: f64,
    pub cq_min: f64,
    pub cq_max: f64,
    pub encodes: usize,
    pub frames: usize,
    pub video_in_bytes: u64,
    pub video_out_bytes: u64,
    pub measure: String,
    pub scenes: Vec<SceneRow>,
}

#[derive(Clone, Serialize, Default)]
pub struct JobResult {
    pub outputs: Vec<String>,
    pub in_bytes: u64,
    pub out_bytes: u64,
    pub seconds: f64,
    /// true = something was cut (comparing the size with the whole source would be unfair then)
    pub trimmed: bool,
    pub smart: Option<SmartSummary>,
    /// nothing done because the output existed already
    pub skipped: bool,
    /// result deleted because it wasn't (enough) smaller
    pub discarded: bool,
    /// the output took the place of the original (which is in the recycle bin, except with `deleted`), or the original is gone because of
    /// `original_to`
    pub replaced: bool,
    /// the original was moved here (empty = not moved)
    pub moved_to: String,
    /// the old original was deleted for good
    pub deleted: bool,
    /// short note for the UI
    pub note: String,
}

/// Where progress and log lines go (window or console).
pub trait Sink: Sync {
    /// fraction 0..1, negative = duration unknown
    fn progress(&self, phase: &str, fraction: f64, detail: &str);
    fn log(&self, line: &str);
}

/// Maps the progress of one range to the whole job.
struct SubSink<'a> {
    inner: &'a dyn Sink,
    k: usize,
    n: usize,
}

impl Sink for SubSink<'_> {
    fn progress(&self, phase: &str, fraction: f64, detail: &str) {
        if self.n == 1 {
            return self.inner.progress(phase, fraction, detail);
        }
        let f = (self.k as f64 + fraction.clamp(0.0, 1.0)) / self.n as f64;
        self.inner.progress(&format!("Bereich {}/{} · {}", self.k + 1, self.n, phase), f * 0.98, detail);
    }
    fn log(&self, line: &str) {
        self.inner.log(line)
    }
}

pub struct Env<'a> {
    pub tools: &'a Tools,
    pub ctx: &'a Ctx,
    pub job: &'a Job,
    pub info: &'a MediaInfo,
    pub src: PathBuf,
    /// Where audio, subtitles and chapters come from. Only differs from `src` if the picture was prepared first (smart/source.rs)
    pub audio_src: PathBuf,
}

impl Env<'_> {
    /// The same environment with an adjusted job.
    pub fn with<'b>(&'b self, job: &'b Job) -> Env<'b> {
        Env { tools: self.tools, ctx: self.ctx, job, info: self.info, src: self.src.clone(), audio_src: self.audio_src.clone() }
    }
}

/// Own folder in the temp directory for helper files of a job, deleted at the end.
/// ffmpeg runs in it, so filters don't need paths with special characters.
pub struct Scratch(pub PathBuf);

impl Scratch {
    pub fn new() -> Result<Self, String> {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let d = proxy_dir().join(format!("auftrag-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&d).map_err(|e| format!("Temp-Ordner {}: {e}", d.display()))?;
        Ok(Scratch(d))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub const BASE_ARGS: [&str; 5] = ["-hide_banner", "-loglevel", "error", "-nostats", "-y"];
/// Level the loudness: -16 LUFS (usual on the web), peaks at most -1.5 dB.
const LOUDNORM: &str = "loudnorm=I=-16:TP=-1.5:LRA=11";

pub fn encoder_name(codec: &str) -> &'static str {
    match codec {
        "hevc" => "hevc_nvenc",
        "h264" => "h264_nvenc",
        _ => "av1_nvenc",
    }
}

fn enc_common(v: &VideoOpts) -> Vec<String> {
    let tune = if v.codec == "h264" && v.tune == "uhq" { "hq" } else { v.tune.as_str() };
    ["-c:v", encoder_name(&v.codec), "-preset", &v.preset, "-tune", tune].map(String::from).to_vec()
}

/// `la_ok` = this ffmpeg/this driver knows `-lookahead_level` (Tools::la_level).
/// `aq` = false with a fixed quantiser (AQ has no effect there).
fn enc_tail(v: &VideoOpts, la_ok: bool, aq: bool, a: &mut Vec<String>) {
    a.extend(["-rc-lookahead".to_string(), v.lookahead.min(250).to_string()]);
    if aq {
        let (sp, te) = ((v.spatial_aq as u8).to_string(), (v.temporal_aq as u8).to_string());
        a.extend(["-spatial-aq", &sp, "-temporal-aq", &te].map(String::from));
        if v.spatial_aq && v.aq_strength != 8 {
            a.extend(["-aq-strength".to_string(), v.aq_strength.clamp(1, 15).to_string()]);
        }
    }
    // tune uhq ignores the level anyway (measured: identical bytes), H.264 doesn't know it
    if v.deep_lookahead && la_ok && v.codec != "h264" && v.tune != "uhq" && v.lookahead > 0 {
        a.extend(["-lookahead_level", "3"].map(String::from));
    }
    if v.ten_bit && v.codec != "h264" {
        a.extend(["-highbitdepth", "1"].map(String::from));
    }
    a.extend(split_args(&v.extra));
}

/// Splits a line like the console does: spaces separate, "quotation marks hold together".
pub fn split_args(text: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted, mut any) = (Vec::new(), String::new(), false, false);
    for ch in text.chars() {
        match ch {
            '"' => {
                quoted = !quoted;
                any = true;
            }
            c if c.is_whitespace() && !quoted => {
                if any {
                    out.push(std::mem::take(&mut cur));
                    any = false;
                }
            }
            c => {
                cur.push(c);
                any = true;
            }
        }
    }
    if any {
        out.push(cur);
    }
    out
}

/// Encoder settings for constant quality (CQ).
/// -maxrate/-bufsize are a must: without them NVENC silently caps the bitrate.
pub fn enc_quality(v: &VideoOpts, cq: f64, fps: f64, la_ok: bool) -> Vec<String> {
    let mut a = enc_common(v);
    // HEVC accepts at most 800M, otherwise "InitializeEncoder failed: invalid param"
    // AV1: above ~20 Mbit per frame NVENC overflows internally and ignores the CQ -> 30 fps files get ~27x too large
    let max = if v.codec == "av1" { if fps > 0.0 { (16.7 * fps).floor().clamp(50.0, 1000.0) } else { 380.0 } } else { 800.0 };
    a.extend(["-rc", "vbr", "-cq", &format!("{cq}"), "-b:v", "0", "-maxrate", &format!("{max}M"), "-bufsize", &format!("{}M", max * 2.0)].map(String::from));
    enc_tail(v, la_ok, true, &mut a);
    a
}

/// Fixed quantiser for all frames of a scene (Smart, mode "qp"). `level` is on the same scale as CQ:
/// AV1 qp = level*4 (0..255, steps of 0.25 = 1 qp step), HEVC qp = level (0..51).
pub fn qp_of(codec: &str, level: f64) -> u32 {
    if codec == "av1" { ((level * 4.0).round() as u32).clamp(1, 255) } else { (level.round() as u32).clamp(1, 51) }
}

pub fn enc_constqp(v: &VideoOpts, level: f64, la_ok: bool) -> Vec<String> {
    let mut a = enc_common(v);
    a.extend(["-rc".to_string(), "constqp".to_string(), "-qp".to_string(), qp_of(&v.codec, level).to_string()]);
    enc_tail(v, la_ok, false, &mut a);
    a
}

pub fn enc_bitrate(v: &VideoOpts, la_ok: bool) -> Vec<String> {
    let k = v.bitrate_k.max(50.0);
    let mut a = enc_common(v);
    a.extend(
        ["-rc", "vbr", "-b:v", &format!("{k:.0}k"), "-maxrate", &format!("{:.0}k", k * 1.5), "-bufsize", &format!("{:.0}k", (k * 2.0).min(2_000_000.0))]
            .map(String::from),
    );
    enc_tail(v, la_ok, true, &mut a);
    a
}

/// Fixed level on the way to a certain size. The cap is far above the average and doesn't get in the way. Without any NVENC would silently
/// cap, and with a huge one it writes a level into H.264 and HEVC that many phones and TVs refuse.
pub fn enc_level(v: &VideoOpts, cq: f64, kbps: f64, fps: f64, la_ok: bool) -> Vec<String> {
    let mut a = enc_common(v);
    let top = match v.codec.as_str() { "av1" => 16_700.0 * fps.clamp(3.0, 60.0), "h264" => 62_000.0, _ => 160_000.0 };
    let max = (kbps * 8.0).max(4000.0).min(top).max(kbps * 1.5);
    a.extend(["-rc", "vbr", "-cq", &format!("{cq:.2}"), "-b:v", "0", "-maxrate", &format!("{max:.0}k"), "-bufsize", &format!("{:.0}k", (max * 2.0).min(2_000_000.0))].map(String::from));
    enc_tail(v, la_ok, true, &mut a);
    a
}

/// Which audio tracks come along (numbers in the source). If none of the requested ones exist, all do.
pub fn audio_tracks(a: &AudioOpts, n_audio: usize) -> Vec<usize> {
    let mut sel: Vec<usize> = Vec::new();
    for &t in a.tracks.iter().filter(|&&t| t < n_audio) {
        if !sel.contains(&t) {
            sel.push(t);
        }
    }
    if sel.is_empty() {
        sel = (0..n_audio).collect();
    }
    if a.first_only {
        sel.truncate(1);
    }
    sel
}

/// Does the audio have to be encoded again although "copy" is chosen?
pub fn audio_needs_encode(job: &Job, n_audio: usize) -> bool {
    let a = &job.audio;
    a.normalize || a.gain_db != 0.0 || (a.mix && audio_tracks(a, n_audio).len() > 1) || !job.src.af_pre.is_empty() || !job.src.af_post.is_empty()
}

/// Filters for loudness: level first, then louder/quieter (protected against clipping).
pub fn loudness(a: &AudioOpts) -> Vec<String> {
    let mut f = Vec::new();
    if a.normalize {
        f.push(LOUDNORM.to_string());
    }
    if a.gain_db != 0.0 {
        f.push(format!("volume={}dB", a.gain_db.clamp(-60.0, 60.0)));
        if a.gain_db > 0.0 {
            f.push("alimiter=limit=0.95:level=disabled".into());
        }
    }
    f
}

/// Does this audio fit into the target file unchanged?
fn audio_fits(ext: &str, codec: &str) -> bool {
    if ext == "mp4" {
        matches!(codec, "aac" | "mp3" | "mp2" | "ac3" | "eac3" | "opus" | "flac" | "alac" | "dts" | "vorbis" | "")
            || matches!(codec, "pcm_s16le" | "pcm_s16be" | "pcm_s24le" | "pcm_s24be" | "pcm_s32le" | "pcm_f32le")
    } else {
        // what ffmpeg can really write to MKV and players expect there
        matches!(codec, "aac" | "aac_latm" | "ac3" | "eac3" | "ac4" | "alac" | "dts" | "flac" | "mlp" | "truehd" | "mp1" | "mp2" | "mp3" | "opus" | "vorbis" | "tta" | "wavpack" | "")
            || matches!(codec, "pcm_u8" | "pcm_s16le" | "pcm_s24le" | "pcm_s32le" | "pcm_s16be" | "pcm_s24be" | "pcm_s32be" | "pcm_f32le" | "pcm_f64le" | "pcm_alaw" | "pcm_mulaw")
            || matches!(codec, "wmav1" | "wmav2" | "wmapro" | "wmalossless" | "wmavoice" | "cook" | "sipr" | "ra_144" | "ra_288" | "atrac3" | "amr_nb" | "amr_wb")
    }
}

/// Conversion of subtitles for the target file; None = doesn't fit in there.
fn sub_codec(ext: &str, codec: &str) -> Option<&'static str> {
    match ext {
        "mkv" if codec == "eia_608" => None,
        "mkv" if matches!(codec, "mov_text" | "ttml") => Some("srt"), // unknown to Matroska
        "mkv" => Some("copy"),
        "mp4" if codec == "mov_text" => Some("copy"),
        "mp4" if ff::is_text_sub(codec) => Some("mov_text"),
        _ => None,
    }
}

/// Subtitle tracks that go into the target file: (number in the source, encoder).
pub fn sub_tracks(job: &Job, ext: &str) -> Vec<(usize, &'static str)> {
    if !job.subs || job.src.retimed {
        return Vec::new();
    }
    job.src.subs.iter().enumerate().filter(|(k, _)| job.src.burned != Some(*k)).filter_map(|(k, c)| Some((k, sub_codec(ext, c)?))).collect()
}

/// Take over audio, subtitles and metadata from input `input` (depending on the settings).
/// `n_audio` = number of audio tracks in the source (for mixing them).
pub fn stream_args(job: &Job, input: usize, n_audio: usize, target: &Path, c: &mut Command) {
    let a = &job.audio;
    let ext = ext_of(target);
    let sel = audio_tracks(a, n_audio);
    if a.mode == "none" || sel.is_empty() {
        c.arg("-an");
    } else {
        let mix = a.mix && sel.len() > 1;
        let encode = audio_needs_encode(job, n_audio);
        let mode = if encode && a.mode == "copy" { "aac" } else { a.mode.as_str() };
        let mut af = job.src.af_pre.clone();
        af.extend(loudness(a));
        af.extend(job.src.af_post.iter().cloned());
        if mode == "opus" && !a.stereo {
            af.push("aformat=channel_layouts=mono|stereo|5.1|7.1".into()); // libopus refuses 5.1(side)
        }
        if mix {
            let ins: String = sel.iter().map(|k| format!("[{input}:a:{k}]")).collect();
            // normalize=0: tracks aren't made quieter (otherwise each one would only be 1/n as loud)
            let tail: String = af.iter().map(|f| format!(",{f}")).collect();
            c.args(["-filter_complex", &format!("{ins}amix=inputs={}:duration=longest:normalize=0{tail}[mix]", sel.len()), "-map", "[mix]"]);
        } else {
            for k in &sel {
                c.args(["-map", &format!("{input}:a:{k}?")]);
            }
            if !af.is_empty() && mode != "copy" {
                c.args(["-af", &af.join(",")]);
            }
        }
        if a.normalize {
            c.args(["-ar", "48000"]); // loudnorm works at 192 kHz internally and would otherwise output that
        }
        if a.stereo && mode != "copy" {
            c.args(["-ac", "2"]);
        }
        match mode {
            "aac" => c.args(["-c:a", "aac", "-b:a", &format!("{}k", a.bitrate_k)]),
            "opus" => c.args(["-c:a", "libopus", "-b:a", &format!("{}k", a.bitrate_k)]),
            "pcm" => c.args(["-c:a", "pcm_s24le"]), // only internal: lossless intermediate before joining
            _ => {
                c.args(["-c:a", "copy"]);
                for (n, k) in sel.iter().enumerate() {
                    if !audio_fits(&ext, job.src.audio.get(*k).map_or("", String::as_str)) {
                        c.args([format!("-c:a:{n}"), "aac".into(), format!("-b:a:{n}"), format!("{}k", a.bitrate_k)]);
                    }
                }
                // When copying, ffmpeg would otherwise take along audio from BEFORE the cut (from the key frame before it) and
                // let the picture start later by that much. With "copy" that is intended: picture and
                // audio start together at the key frame there.
                if job.mode != "copy" {
                    c.args(["-copypriorss", "0"]);
                }
                &mut *c
            }
        };
    }
    let subs = sub_tracks(job, &ext);
    if subs.is_empty() {
        c.arg("-sn");
    }
    if !subs.is_empty() {
        c.args(["-copypriorss:s", "0"]); // text from before the cut would otherwise push everything back
    }
    for (n, (k, codec)) in subs.iter().enumerate() {
        c.args(["-map", &format!("{input}:s:{k}?"), &format!("-c:s:{n}"), codec]);
    }
    let codec = if job.mode == "copy" { job.src.video.as_str() } else { job.video.codec.as_str() };
    if codec == "hevc" && ext == "mp4" {
        c.args(["-tag:v", "hvc1"]); // Apple devices only play HEVC in MP4 with this tag
    }
    let m = if job.metadata { job.src.meta.unwrap_or(input).to_string() } else { "-1".to_string() };
    let chapters = if job.src.retimed || job.src.meta.is_some() { "-1" } else { m.as_str() };
    c.args(["-map_metadata", &m, "-map_chapters", chapters]);
    if job.tag && job.mode != "copy" {
        crate::credit::add(target, c);
    }
    faststart_args(job, target, c);
}

fn faststart_args(job: &Job, target: &Path, c: &mut Command) {
    if job.faststart && ext_of(target) == "mp4" {
        c.args(["-movflags", "+faststart"]);
    }
}

pub fn ext_of(p: &Path) -> String {
    p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// Working folder of Smart next to the output. Windows only starts programs in folders of up to 248 characters; if the path
/// is longer, it goes into the nearest folder above with a short name (same drive, the same name in every run).
pub(crate) fn smart_work(fin: &Path) -> PathBuf {
    const MOST: usize = 225; // reserve for ".adaptive.work"
    let len = |p: &Path| p.as_os_str().to_string_lossy().encode_utf16().count();
    let normal = with_stem_suffix(fin, ".work").with_extension("");
    if len(&normal) <= MOST {
        return normal;
    }
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    fin.hash(&mut h);
    let name = format!("g2p-{:016x}.work", h.finish());
    fin.ancestors().skip(1).find(|d| len(d) + name.len() + 1 <= MOST).map_or(normal, |d| d.join(name))
}

pub fn with_stem_suffix(p: &Path, suffix: &str) -> PathBuf {
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = ext_of(p);
    let mut name = format!("{stem}{suffix}.{ext}");
    if name.encode_utf16().count() > 255 {
        // Windows allows at most 255 characters per name: shorten the stem and append an id so that it stays unique
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        stem.hash(&mut h);
        let short: String = stem.chars().take(100).collect();
        name = format!("{short}~{:08x}{suffix}.{ext}", h.finish() as u32);
    }
    p.with_file_name(name)
}

/// Starts ffmpeg with `-progress pipe:1` and passes the progress on.
pub fn run_progress(e: &Env, mut c: Command, target: &Path, dur: f64, phase: &str, sink: &dyn Sink) -> Result<(), String> {
    c.args(["-progress", "pipe:1"]).arg(target);
    let (mut t, mut fps, mut speed) = (0.0f64, 0.0f64, String::new());
    ff::run_lines(Some(e.ctx), c, |line| {
        let Some((k, v)) = line.split_once('=') else { return };
        match k {
            "out_time_us" => t = v.trim().parse::<f64>().unwrap_or(t * 1e6) / 1e6,
            "fps" => fps = v.trim().parse().unwrap_or(fps),
            "speed" => speed = v.trim().to_string(),
            "progress" => {
                let frac = if dur > 0.0 { (t / dur).clamp(0.0, 1.0) } else { -1.0 };
                let detail = if speed.is_empty() || speed == "N/A" { format!("{fps:.0} Bilder/s") } else { format!("{fps:.0} Bilder/s · {speed}") };
                sink.progress(phase, frac, &detail);
            }
            _ => {}
        }
    })?;
    Ok(())
}

pub fn seg_len(e: &Env, seg: Option<(f64, f64)>) -> f64 {
    seg.map(|(s, en)| en - s).unwrap_or(e.info.duration)
}

/// MPEG-TS/PS have no index of the key frames: ffmpeg lands on the key frame AFTER the place when seeking,
/// the picture up to there is missing then.
fn seeks_late(src: &Path) -> bool {
    matches!(ext_of(src).as_str(), "ts" | "m2ts" | "mts" | "m2t" | "mpg" | "mpeg" | "vob" | "mpe" | "m2p" | "tod" | "evo" | "vro")
}

/// The picture starts this many seconds after the start of the file.
fn video_lead(e: &Env) -> f64 {
    let mut c = ff::cmd(&e.tools.ffprobe);
    c.args(["-v", "error", "-select_streams", "V:0", "-show_entries", "stream=start_time:format=start_time", "-of", "json"]).arg(&e.src);
    let d: serde_json::Value = ff::run(Some(e.ctx), c).ok().and_then(|o| serde_json::from_str(&o.stdout).ok()).unwrap_or_default();
    let num = |v: &serde_json::Value| v.as_str().and_then(|s| s.parse::<f64>().ok());
    match (num(&d["streams"][0]["start_time"]), num(&d["format"]["start_time"])) {
        (Some(v), Some(f)) => (v - f).max(0.0),
        _ => 0.0,
    }
}

/// Seek position for the picture, and the filter that trims the lead-in to the exact frame (empty = `-ss` hits exactly).
pub fn video_seek(e: &Env, seg: Option<(f64, f64)>) -> (Option<f64>, String) {
    match seg {
        Some((s, _)) if s > 0.0005 && seeks_late(&e.src) => {
            let from = (s - 12.0).max(0.0); // more than any usual group of pictures
            // Right at the start ffmpeg counts from the first frame instead of the start of the file (the audio often begins earlier)
            let lead = if from > 0.0 { 0.0 } else { video_lead(e) };
            let at = s - from - lead;
            (Some(from), format!("trim=start={:.6},setpts=PTS-{at:.6}/TB", at - 0.0005))
        }
        Some((s, _)) if s > 0.0005 => (Some(s), String::new()),
        _ => (None, String::new()),
    }
}

/// Only cut / remux: the video is copied 1:1. The start lands on the key frame before the chosen place.
fn copy_segment(e: &Env, seg: Option<(f64, f64)>, target: &Path, sink: &dyn Sink) -> Result<(), String> {
    let mut c = ff::cmd(&e.tools.ffmpeg);
    c.args(BASE_ARGS);
    let mut seg = seg;
    if let Some((s, _)) = seg.as_mut().filter(|s| s.0 > 0.0005 && seeks_late(&e.src)) {
        // seek to just before the wanted key frame, the next one is the right one then
        let packets = ff::read_packets(e.tools, Some(e.ctx), &e.src)?;
        let t0 = packets.first().map_or(0.0, |p| p.pts.min(e.info.start));
        let key = packets.iter().filter(|p| p.key).map(|p| p.pts - t0).take_while(|k| *k <= *s + 0.0005).last().unwrap_or(0.0);
        *s = (key - 0.1).max(0.0);
    }
    if let Some((s, _)) = seg {
        if s > 0.0005 {
            // + half a millisecond, so that a rounding error doesn't land one key frame too early
            c.args(["-ss", &format!("{:.6}", s + 0.0005)]);
        }
    }
    c.arg("-i").arg(&e.src);
    if let Some((s, en)) = seg {
        c.args(["-t", &format!("{:.6}", en - s)]);
    }
    c.args(["-map", "0:V:0", "-c:v", "copy"]);
    stream_args(e.job, 0, e.info.audio.len(), target, &mut c);
    if seg.is_some_and(|(s, _)| s > 0.0005) && seeks_late(&e.src) {
        c.args(["-copypriorss", "0"]); // otherwise the audio starts up to half a second before the picture
    }
    c.args(["-avoid_negative_ts", "make_zero"]);
    run_progress(e, c, target, seg_len(e, seg), "Schneiden (ohne Encoden)", sink)
}

/// Create the helper files for the picture filters (colour table, extracted subtitles). None = none needed.
fn filter_files(e: &Env, sink: &dyn Sink) -> Result<Option<Scratch>, String> {
    let v = &e.job.video;
    let text = v.burn_subs.filter(|&k| e.info.subs_list.get(k).is_some_and(|s| s.text));
    let sdr = filter::wants_sdr(v, e.info);
    if text.is_none() && !sdr {
        return Ok(None);
    }
    let dir = Scratch::new()?;
    if sdr {
        if v.codec == "h264" && !v.tonemap {
            sink.log("Hinweis: HDR wird für H.264 in SDR umgerechnet. Für HDR bitte AV1 oder HEVC nehmen.");
        }
        std::fs::write(dir.0.join(filter::LUT_FILE), filter::sdr_lut(e.info.trc == "arib-std-b67")).map_err(|x| x.to_string())?;
    }
    if let Some(k) = text {
        sink.progress("Untertitel lesen", 0.0, "");
        let build = |fonts: bool| {
            let mut c = ff::cmd(&e.tools.ffmpeg);
            c.current_dir(&dir.0).args(BASE_ARGS).arg("-i").arg(&e.src).args(["-map", &format!("0:s:{k}")]);
            if fonts {
                c.args(["-map", "0:t?", "-c:t", "copy"]); // fonts that come with the file
            }
            c.args(["-c:s", "ass", filter::SUB_FILE]);
            c
        };
        if let Err(err) = ff::run(Some(e.ctx), build(true)) {
            if err == CANCELLED {
                return Err(err);
            }
            ff::run(Some(e.ctx), build(false))?;
        }
    }
    Ok(Some(dir))
}

/// One NVENC pass with constant quality, bitrate or target size; cut to the exact frame, plus the picture filters.
/// `budget` = bytes the video of this part may have (for joined ranges with a target size).
fn simple_segment(e: &Env, cut: &Cut, budget: Option<f64>, target: &Path, sink: &dyn Sink) -> Result<(), String> {
    let dir = filter_files(e, sink)?;
    let cwd = dir.as_ref().map(|d| d.0.as_path());
    if e.job.video.rc != "size" {
        return simple_pass(e, cut, None, cwd, target, "Encoden", sink);
    }
    let len = cut.len / filter::speed_of(&e.job.video);
    if len <= 0.0 {
        return Err("Die Länge des Videos ist unbekannt, deshalb geht keine Zielgröße.".into());
    }
    let limit = e.job.video.size_mb * 1048576.0;
    if limit < 1024.0 {
        return Err("Bitte eine Zielgröße größer als 0 angeben.".into());
    }
    // Estimate the audio first; from the second attempt on it is known what is really added besides the video
    let (limit, mut rest) = match budget {
        Some(b) => (b, 0.0),
        None => (limit, audio_bytes(e.job, e.info, len) + 4096.0),
    };
    // Don't inflate it: more than the source has brings nothing (H.264 may need a bit more)
    let source_k = if e.info.bitrate > 0.0 { e.info.bitrate / 1000.0 * if e.job.video.codec == "h264" { 1.5 } else { 1.1 } } else { f64::MAX };
    let cap = (source_k / filter::speed_of(&e.job.video).min(1.0)).max(500.0);
    let codec = e.job.video.codec.as_str();
    let most_bytes = cap * 125.0 * len;
    let mut all: Vec<(f64, f64)> = Vec::new(); // level and bytes of the video per attempt
    let mut best: Option<(PathBuf, f64)> = None;
    let result = (|| {
        for n in 1..=5 {
            let room = (limit - rest).min(most_bytes);
            let kbps = room / 125.0 / len;
            if kbps < 30.0 {
                break;
            }
            let frugal = Job { video: without_aq(&e.job.video, e.info, kbps), ..e.job.clone() };
            let e = &e.with(&frugal);
            let level = if n > 1 {
                next_level(&all, room, codec)
            } else if e.job.video.start_cq > 0.0 {
                Some(e.job.video.start_cq)
            } else {
                Some(estimate_level(e, cut, kbps, cwd, target, sink)?)
            };
            let Some(level) = level.map(|s| s.clamp(LEVELS.0, highest_level(codec))) else { break };
            let trial = with_stem_suffix(target, &format!(".v{n}"));
            let phase = if n == 1 { "Encoden".to_string() } else { format!("Encoden (Versuch {n})") };
            let r = simple_pass(e, cut, Some((level, kbps)), cwd, &trial, &phase, sink)
                .and_then(|_| trial.metadata().map_err(|x| x.to_string()))
                .and_then(|m| Ok((m.len() as f64, ff::read_packets(e.tools, Some(e.ctx), &trial)?.iter().map(|p| p.size).sum::<u64>() as f64)));
            let (total, video) = match r {
                Ok(x) => x,
                Err(err) => {
                    let _ = std::fs::remove_file(&trial);
                    return Err(err);
                }
            };
            let total = if budget.is_some() { video } else { total }; // the audio is only added when joining
            sink.log(&format!("Zielgröße {:.2} MB: Versuch {n} mit Stufe {level:.1} ergibt {:.2} MB.", limit / 1048576.0, total / 1048576.0));
            rest = total - video;
            all.push((level, video));
            if total <= limit && best.as_ref().is_none_or(|b| total > b.1) {
                if let Some((old, _)) = best.replace((trial, total)) {
                    let _ = std::fs::remove_file(old);
                }
            } else {
                let _ = std::fs::remove_file(&trial);
            }
            // used well enough, or the picture doesn't need any more
            let fill = best.as_ref().map_or(0.0, |b| (b.1 - rest) / room);
            if limit - rest <= 0.0 || fill >= enough(n) {
                break;
            }
        }
        match &best {
            Some((b, _)) => std::fs::rename(b, target).map_err(|x| x.to_string()),
            None => Err(format!(
                "{} MB sind für {:.0} Sekunden zu wenig. Bitte eine größere Zielgröße, eine kleinere Auflösung oder weniger Ton wählen.",
                e.job.video.size_mb, len
            )),
        }
    })();
    if result.is_err() {
        if let Some((b, _)) = best {
            let _ = std::fs::remove_file(b);
        }
    }
    result
}

/// Below this many bits per pixel, distributing bits within the picture (AQ) does more harm than good.
const TIGHT_BPP: f64 = 0.1;

/// With a fixed size and little bitrate almost switch off AQ, unless someone chose something else (8 is the default).
/// Measured on 2026-12-27 at 10 MB: H.264 3 to 11, HEVC 1.2, AV1 0.7 VMAF points more, the new VMAF, SSIM and XPSNR rise as well.
/// In return there is a bit more banding in smooth areas. With plenty of bitrate it therefore stays at the default.
fn without_aq(v: &VideoOpts, i: &MediaInfo, kbps: f64) -> VideoOpts {
    let ((w, h), (fps, _)) = (filter::output_dims(v, i), filter::out_fps(v, i));
    let tight = kbps * 1000.0 < TIGHT_BPP * w as f64 * h as f64 * if fps > 0.0 { fps } else { 30.0 };
    VideoOpts { aq_strength: if tight && v.aq_strength == d_aq() { 1 } else { v.aq_strength }, ..v.clone() }
}

/// How full the space has to be after this many attempts to call it done. Every further attempt takes time, so the demand goes down.
fn enough(attempts: usize) -> f64 {
    match attempts {
        0..=1 => 0.92,
        2 => 0.9,
        _ => 0.01,
    }
}

/// Finest level used to fill a fixed size. Nobody sees better, the file stays smaller instead.
const LEVELS: (f64, f64) = (17.0, 51.0);

fn highest_level(codec: &str) -> f64 {
    if codec == "av1" { 62.0 } else { LEVELS.1 }
}

/// The file shrinks by this much (ln) per quality level. Measured on 2026-12-27 on six clips, the curve is smooth over the whole range.
pub fn per_level(codec: &str) -> f64 {
    if codec == "av1" { 0.085 } else { 0.113 }
}

/// How size and quality are related: the distance to this mark shrinks with the file size to the power of 0.62. Measured on 2026-12-27 on six
/// clips: e times as many bytes bring nine points at VMAF 90, 22 at 70 and about 34 at 50.
pub const QUALITY_CURVE: (f64, f64) = (0.62, 104.84);

/// Level that roughly fits this many bits per pixel (average video, can be off by six levels).
pub fn rough_level(codec: &str, bpp: f64) -> f64 {
    let middle = match codec { "av1" => 37.0, "hevc" => 29.0, _ => 32.0 };
    (middle - (bpp.max(1e-4) / 0.045).ln() / per_level(codec)).clamp(LEVELS.0, highest_level(codec) - 3.0)
}

/// The first level for a fixed size: encode a few seconds and extrapolate. At three places for long videos, where every
/// needless attempt costs the most. Short pieces are tried as a whole right away.
fn estimate_level(e: &Env, cut: &Cut, kbps: f64, cwd: Option<&Path>, target: &Path, sink: &dyn Sink) -> Result<f64, String> {
    const SAMPLE_S: f64 = 4.0;
    let v = &e.job.video;
    let ((w, h), (fps, _)) = (filter::output_dims(v, e.info), filter::out_fps(v, e.info));
    let rough = rough_level(&v.codec, kbps * 1000.0 / (w as f64 * h as f64 * if fps > 0.0 { fps } else { 30.0 }));
    if cut.len < 3.0 * SAMPLE_S {
        return Ok(rough);
    }
    let (from, packets, probe) = (cut.seg.map_or(0.0, |s| s.0), frame_packets(&e.src), with_stem_suffix(target, ".v0"));
    let spots = if cut.len > 60.0 { 3 } else { 1 };
    let part = cut.len / spots as f64;
    let (mut bytes, mut weight) = (0.0, 0.0);
    for k in 0..spots {
        // in each third the place that is as difficult as the average of that third
        let begin = from + k as f64 * part;
        let (start, difficulty) = average_spot(&packets, begin, part, SAMPLE_S);
        let share = if packets.is_empty() { 1.0 } else { bytes_in(&packets, begin, part) * spots as f64 / bytes_in(&packets, from, cut.len).max(1.0) };
        let spot = Cut { seg: Some((start, start + SAMPLE_S)), len: SAMPLE_S, first: false, last: false };
        let r = simple_pass(e, &spot, Some((rough, kbps)), cwd, &probe, "Größe schätzen", sink).and_then(|_| ff::read_packets(e.tools, Some(e.ctx), &probe));
        let _ = std::fs::remove_file(&probe);
        bytes += r?.iter().map(|p| p.size).sum::<u64>() as f64 / difficulty * share.clamp(0.3, 3.0);
        weight += share.clamp(0.3, 3.0);
    }
    let per_second = bytes / weight / SAMPLE_S * filter::speed_of(v);
    Ok(if per_second > 0.0 { rough + (per_second / (kbps * 125.0 * 0.94)).ln() / per_level(&v.codec) } else { rough })
}

/// (time from the start, bytes) of the video packets, only if the index of the file is read within milliseconds, otherwise empty. Key frames
/// don't count: they are large without the place being difficult.
pub fn frame_packets(source: &Path) -> Vec<(f64, f64)> {
    let Some(mut l) = crate::frame_index::read(source) else { return Vec::new() };
    l.sort_by(|a, b| a.pts.total_cmp(&b.pts));
    let (t0, only_key) = (l.first().map_or(0.0, |p| p.pts), l.iter().filter(|p| p.key).count() * 2 > l.len());
    l.iter().filter(|p| only_key || !p.key).map(|p| (p.pts - t0, p.size as f64)).collect()
}

/// Bytes between `start` and `start + len`
pub fn bytes_in(packets: &[(f64, f64)], start: f64, len: f64) -> f64 {
    let (a, b) = (packets.partition_point(|p| p.0 < start), packets.partition_point(|p| p.0 < start + len));
    packets[a..b].iter().map(|p| p.1).sum()
}

/// Start of the `len` seconds that need as much in the source as the average, and how difficult they are exactly (1 = average).
fn average_spot(packets: &[(f64, f64)], from: f64, length: f64, len: f64) -> (f64, f64) {
    let middle = from + (length - len) / 2.0;
    let average = bytes_in(packets, from, length) / length * len;
    if average <= 0.0 {
        return (middle, 1.0);
    }
    let difficulty = |start: f64| bytes_in(packets, start, len) / average;
    let start = (0..=((length - len) / 0.5) as usize).map(|k| from + k as f64 * 0.5).min_by(|a, b| (difficulty(*a) - 1.0).abs().total_cmp(&(difficulty(*b) - 1.0).abs())).unwrap_or(middle);
    (start, difficulty(start).clamp(0.5, 2.0))
}

/// Level for the next attempt with a fixed size. `all` = level and bytes of the video per attempt, `room` = it may have this many.
/// None = it doesn't get more exact, the best attempt that fits stays.
/// It is steered by level and not by bitrate: NVENC only hits a bitrate to 80 to 140 %, and at the same size the
/// weakest second was better with a fixed level in nine of eleven cases, by four VMAF points on average.
fn next_level(all: &[(f64, f64)], room: f64, codec: &str) -> Option<f64> {
    let mut near: Vec<(f64, f64)> = all.iter().copied().filter(|a| a.1 > 0.0).collect();
    near.sort_by(|a, b| (a.1 / room).ln().abs().total_cmp(&(b.1 / room).ln().abs()));
    let first = *near.first()?;
    let default_slope = per_level(codec);
    let steepness = match near.get(1) {
        Some(z) if (z.0 - first.0).abs() > 0.2 => ((first.1 / z.1).ln() / (z.0 - first.0)).clamp(default_slope / 2.0, default_slope * 2.0),
        _ => default_slope,
    };
    let too_much = all.iter().filter(|a| a.1 > room).map(|a| a.0).fold(f64::MIN, f64::max);
    let fits = all.iter().filter(|a| a.1 <= room).map(|a| a.0).fold(f64::MAX, f64::min);
    let (lo, hi) = ((too_much + 0.1).max(LEVELS.0), (fits - 0.1).min(highest_level(codec)));
    let target = first.0 + (first.1 / (room * 0.97)).ln() / steepness;
    (lo <= hi).then(|| target.clamp(lo, hi))
}

/// Estimated size of the audio in the result.
pub(crate) fn audio_bytes(job: &Job, info: &MediaInfo, len: f64) -> f64 {
    let a = &job.audio;
    let tracks = audio_tracks(a, info.audio.len());
    let k: f64 = match a.mode.as_str() {
        "none" => 0.0,
        "copy" if !audio_needs_encode(job, info.audio.len()) => tracks.iter().map(|&k| info.audio[k].bitrate / 1000.0).map(|k| if k > 0.0 { k } else { 192.0 }).sum(),
        _ => a.bitrate_k as f64 * if a.mix { tracks.len().min(1) } else { tracks.len() } as f64,
    };
    k * 125.0 * len
}

/// `level` = quality level and the bitrate it roughly gives (search for a fixed size). None = as set in the job.
fn simple_pass(e: &Env, cut: &Cut, level: Option<(f64, f64)>, cwd: Option<&Path>, target: &Path, phase: &str, sink: &dyn Sink) -> Result<(), String> {
    let v = &e.job.video;
    let cpu_filters = filter::needs_cpu(v, e.info);
    let image_sub = v.burn_subs.filter(|&k| e.info.subs_list.get(k).is_some_and(|s| !s.text));
    let text_sub = v.burn_subs.is_some() && image_sub.is_none();
    let (fps, _) = filter::out_fps(v, e.info);
    let build = |gpu: bool| {
        let mut c = ff::cmd(&e.tools.ffmpeg);
        if let Some(d) = cwd {
            c.current_dir(d);
        }
        c.args(BASE_ARGS);
        if gpu {
            c.args(["-hwaccel", "cuda"]);
            if !cpu_filters {
                c.args(["-hwaccel_output_format", "cuda"]);
            }
        }
        let (from, trim) = video_seek(e, cut.seg);
        if let Some(s) = from {
            c.args(["-ss", &format!("{s:.6}")]);
        }
        c.arg("-i").arg(&e.src);
        let side = usize::from(!trim.is_empty()); // input for audio and subtitles
        if let (1, Some((s, _))) = (side, cut.seg) {
            c.args(["-ss", &format!("{s:.6}"), "-i"]).arg(&e.src); // audio hits the place exactly this way, too
        }
        if let Some((s, en)) = cut.seg {
            c.args(["-t", &format!("{:.6}", (en - s) / filter::speed_of(v))]);
        }
        if gpu && !cpu_filters {
            c.args(["-map", "0:V:0"]);
            let all: Vec<String> = (!trim.is_empty()).then_some(trim).into_iter().chain(filter::gpu_chain(v, e.info)).collect();
            if !all.is_empty() {
                c.args(["-vf", &all.join(",")]);
            }
        } else {
            let (mut pre, post) = filter::cpu_chain(v, e.info, cut, text_sub);
            if !trim.is_empty() {
                pre.insert(0, trim);
            }
            if let Some(k) = image_sub {
                let (w, h) = e.info.upright();
                let pre = if pre.is_empty() { "null".to_string() } else { pre.join(",") };
                let graph = format!("[0:V:0]{pre}[bild];[{side}:s:{k}]scale={w}:{h}[text];[bild][text]overlay=eof_action=pass:format=auto,{}[aus]", post.join(","));
                c.args(["-filter_complex", &graph, "-map", "[aus]"]);
            } else {
                let all: Vec<String> = pre.into_iter().chain(post).collect();
                c.args(["-map", "0:V:0", "-vf", &all.join(",")]);
            }
        }
        // fine time base, otherwise times are rounded to the grid of the mean frame rate
        c.args(["-enc_time_base", "1:90000"]);
        c.args(match (level, v.rc.as_str()) {
            (Some((cq, kbps)), _) => enc_level(v, cq, kbps, fps, e.tools.la_level),
            (_, "bitrate") => enc_bitrate(v, e.tools.la_level),
            _ => enc_quality(v, v.cq, fps, e.tools.la_level),
        });
        if v.multipass && level.is_none() {
            c.args(["-multipass", "fullres"]);
        }
        if v.gop_s > 0.0 {
            let fps = if fps > 0.0 { fps } else { 30.0 };
            c.args(["-g", &format!("{:.0}", (v.gop_s * fps).round().max(1.0))]);
        }
        stream_args(e.job, side, e.info.audio.len(), target, &mut c);
        if cut.seg.is_none_or(|(s, _)| s <= 0.0005) {
            // Without a seek there is no audio from before the cut, only the encoder delay. If that is missing, the player skips
            // real audio instead (as in smart.rs).
            c.args(["-copypriorss", "1"]);
        }
        c
    };
    let dur = cut.len / filter::speed_of(v);
    match run_progress(e, build(true), target, dur, phase, sink) {
        Err(err) if err != CANCELLED && !disk_full(&err) => {
            // second attempt: the CPU decodes. If that fails as well, it wasn't the decoding -> report the first error
            run_progress(e, build(false), target, dur, &format!("{phase} (CPU dekodiert)"), sink).map_err(|x| if x == CANCELLED { x } else { err.clone() })?;
            sink.log(&format!("Hinweis: Dekodieren auf der Grafikkarte ging nicht, die CPU hat dekodiert. ({})", ff::last_line(&err)));
            Ok(())
        }
        r => r,
    }
}

/// List for the concat reader of ffmpeg; paths may contain anything, even apostrophes.
pub fn concat_list(files: &[PathBuf]) -> String {
    let rows: String = files.iter().map(|p| concat_row(p)).collect();
    format!("ffconcat version 1.0\n{rows}")
}

fn concat_row(p: &Path) -> String {
    format!("file '{}'\n", p.to_string_lossy().replace('\'', r"'\''"))
}

/// Append finished parts (all encoded alike) without encoding the video again. `job` describes what happens to the audio and
/// subtitles of the parts.
pub fn join_parts(e: &Env, job: &Job, dir: &Path, parts: &[PathBuf], n_audio: usize, target: &Path, sink: &dyn Sink) -> Result<(), String> {
    // full paths and no working folder: Windows doesn't start programs in folders with more than 248 characters
    let mut list = concat_list(parts);
    if !job.src.subs.is_empty() {
        // A subtitle that stays for long must not lengthen a part: set the length by video and audio
        list = "ffconcat version 1.0\n".into();
        for p in parts {
            let i = ff::probe(e.tools, Some(e.ctx), p)?;
            let end = ff::last_packet(e.tools, Some(e.ctx), p, i.start).unwrap_or(i.start + i.duration);
            list += &format!("{}duration {:.6}\n", concat_row(p), end - i.start);
        }
    }
    std::fs::write(dir.join("liste.txt"), list).map_err(|x| x.to_string())?;
    sink.progress("Zusammenfügen", 0.99, "");
    let mut c = ff::cmd(&e.tools.ffmpeg);
    c.args(BASE_ARGS).args(["-f", "concat", "-safe", "0", "-i"]).arg(dir.join("liste.txt")).arg("-i").arg(&e.src);
    c.args(["-map", "0:V:0", "-c:v", "copy"]);
    stream_args(job, 0, n_audio, target, &mut c);
    if job.metadata && job.audio.mode != "none" && !(job.audio.mix && n_audio > 1) {
        for (n, k) in audio_tracks(&e.job.audio, e.info.audio.len()).iter().enumerate().take(n_audio) {
            c.args([format!("-map_metadata:s:a:{n}"), format!("1:s:a:{k}")]); // language and title of the track
        }
    }
    c.arg(target);
    ff::run(Some(e.ctx), c).map(|_| ())
}

/// Puts the finished file into place. An existing one is replaced in a single step: if that goes wrong,
/// the old one is still there and the new one keeps its temporary name.
pub fn finish_file(tmp: &Path, fin: &Path) -> Result<(), String> {
    let mut last = None;
    for n in 0..6 {
        if n > 0 {
            std::thread::sleep(std::time::Duration::from_millis(250)); // virus scanners hold on to new files for a moment
        }
        match std::fs::rename(tmp, fin) {
            Ok(()) => return Ok(()),
            Err(x) => last = Some(x),
        }
    }
    Err(format!("{} lässt sich nicht anlegen: {}", fin.display(), last.unwrap()))
}

fn disk_full(err: &str) -> bool {
    err.contains("No space left") || err.contains("(os error 112)")
}

/// Puts an understandable sentence in front of technical messages.
pub(crate) fn explain(err: String) -> String {
    let hint = if disk_full(&err) {
        "Der Datenträger ist voll."
    } else if err.contains("(os error 5)") || err.contains("Permission denied") {
        "Kein Schreibrecht: Der Ordner oder die Datei ist schreibgeschützt oder wird gerade benutzt."
    } else if err.contains("moov atom not found") || err.contains("Invalid data found when processing input") || err.contains("EBML header parsing failed") {
        "Die Datei ist beschädigt oder kein Video."
    } else if err.contains("less than the minimum supported value") {
        "Das Bild ist für diesen Encoder zu klein. Bitte einen größeren Ausschnitt oder eine höhere Auflösung wählen."
    } else {
        return err;
    };
    format!("{hint}\n{err}")
}

/// Runs a job from start to finish.
pub fn run_job(tools: &Tools, ctx: &Ctx, job: &Job, sink: &dyn Sink) -> Result<JobResult, String> {
    run_job_inner(tools, ctx, job, sink).map_err(|e| if ctx.cancelled() { CANCELLED.to_string() } else { explain(e) })
}

/// Sort the ranges and limit them to the file. None in the result = whole file.
fn plan_cuts(segments: &[Segment], dur: f64) -> Result<Vec<Option<(f64, f64)>>, String> {
    let mut cut: Vec<(f64, f64)> = segments
        .iter()
        .map(|s| (s.start.max(0.0), if dur > 0.0 { s.end.min(dur) } else { s.end }))
        .filter(|(s, e)| e - s > 0.03)
        .collect();
    if cut.is_empty() && !segments.is_empty() {
        // otherwise the whole file would come out instead of the range
        return Err("Die gewählten Bereiche liegen außerhalb des Videos oder sind zu kurz.".into());
    }
    cut.sort_by(|a, b| a.0.total_cmp(&b.0));
    let whole = cut.is_empty() || (cut.len() == 1 && cut[0].0 <= 0.02 && dur > 0.0 && cut[0].1 >= dur - 0.02);
    Ok(if whole { vec![None] } else { cut.into_iter().map(Some).collect() })
}

/// Does the picture in the result stop too early? Then the reason in one sentence. That is how a damaged source gets noticed
/// that ffmpeg only reads up to the broken place without an error message. Err = could not be checked (also: cancelled),
/// that never means "fine".
fn cut_short(env: &Env, cuts: &[Cut], out: &Path, speed: f64) -> Result<Option<String>, String> {
    cut_short_with(env.info, cuts, source_end(env.tools, env.ctx, &env.src, env.info), || ff::video_end(env.tools, Some(env.ctx), out), speed)
}

/// Where the picture of the source ends and up to where it can really be read (seconds from the start of the file).
fn source_end(tools: &Tools, ctx: &Ctx, src: &Path, info: &MediaInfo) -> Result<(f64, f64), String> {
    let frame = if info.fps > 0.0 { 1.0 / info.fps } else { 0.04 };
    let readable = || ff::readable_end(tools, Some(ctx), src, info);
    match video_end(tools, ctx, src) {
        Ok(t) => Ok((t + frame, readable().ok_or("Die Quelle ist nicht lesbar.")?)),
        // Sources without time stamps (some AVI) can only be judged by the length they state
        Err(_) if info.duration > 0.0 && !ctx.cancelled() => Ok((info.duration, readable().unwrap_or(info.duration))),
        Err(e) => Err(e),
    }
}

/// The caller may have determined `source` and `result` earlier, while the encode was still running.
fn cut_short_with(info: &MediaInfo, cuts: &[Cut], source: Result<(f64, f64), String>, result: impl FnOnce() -> Result<f64, String>, speed: f64) -> Result<Option<String>, String> {
    let frame = if info.fps > 0.0 { 1.0 / info.fps } else { 0.04 };
    let (src_end, real_end) = source?;
    let tol = |len: f64| (len * 0.02).clamp(0.5, 10.0);
    let wanted_end = cuts.last().and_then(|c| c.seg).map_or(info.duration, |s| s.1);
    if real_end < wanted_end.min(info.duration) - tol(info.duration) {
        return Ok(Some(format!("Die Quelle ist beschädigt oder unvollständig: lesbar sind nur {real_end:.0} von {:.0} Sekunden.", info.duration)));
    }
    let want: f64 = cuts.iter().map(|c| c.seg.map_or(src_end, |(s, e)| (e.min(src_end) - s).max(0.0))).sum::<f64>() / speed;
    let got = result()? + frame;
    Ok((got < want - tol(want)).then(|| format!("Das Ergebnis ist zu kurz: {got:.1} statt {want:.1} Sekunden Bild.")))
}

/// Does Smart have a quality target and did it leave at least one scene below it?
pub(crate) fn quality_missed(s: &SmartSummary, o: &SmartOpts) -> bool {
    s.scenes.iter().any(|r| match r.vmaf_window {
        Some(_) if r.steered.is_some_and(|(v, w)| v >= s.target_vmaf - o.tol_low.min(0.5) && w + 2.9 >= s.target_vmaf - o.tol_low.min(0.5)) => false,
        Some(_) if r.allowed > 0.0 => r.vmaf < s.target_vmaf - r.allowed,
        Some(w) => {
            let min = s.target_vmaf - o.tol_low.min(0.5) * s.per_vmaf;
            r.vmaf < min || w + 2.9 * s.per_vmaf < min || (o.floor_drop > 0. && r.vmaf_p5 + o.floor_drop < min)
        }
        // classic search (HEVC and H.264 without Turbo): the same limit it works with itself
        None => {
            let min = s.target_vmaf - o.tol_low.max(0.0);
            o.target == "vmaf" && (r.vmaf < min || (o.floor_drop > 0. && r.vmaf_p5 + o.floor_drop < min))
        }
    })
}

/// Size and modification time: equal = nobody touched the file in the meantime.
fn stamp(p: &Path) -> Option<(u64, Option<std::time::SystemTime>)> {
    p.metadata().ok().map(|m| (m.len(), m.modified().ok()))
}

/// Puts a finished file into place. If the place is locked, the work isn't lost: it goes next to it as "name (2)".
pub(crate) fn place(tmp: &Path, fin: &Path) -> Result<(PathBuf, String), String> {
    watch::own(fin);
    wait_until_free(tmp, std::time::Duration::from_secs(60)); // if someone holds on to the finished video, all the work would otherwise be lost right away
    let Err(why) = finish_file(tmp, fin) else { return Ok((fin.to_path_buf(), String::new())) };
    let other = (2..100).map(|n| with_stem_suffix(fin, &format!(" ({n})"))).find(|p| !p.exists());
    if let Some(o) = other {
        watch::own(&o);
        if finish_file(tmp, &o).is_ok() {
            let name = |p: &Path| p.file_name().unwrap().to_string_lossy().into_owned();
            return Ok((o.clone(), format!("{} war gesperrt, das Ergebnis heißt deshalb {}.", name(fin), name(&o))));
        }
    }
    let _ = std::fs::remove_file(tmp);
    Err(why)
}

/// Bring a threshold to 0..100; `broken` applies if no number arrives at all.
fn limit_of(x: f64, broken: f64) -> f64 {
    if x.is_nan() { broken } else { x.clamp(0.0, 100.0) }
}

/// Saving in percent, negative = got larger.
fn saved_pct(before: u64, after: u64) -> f64 {
    if before == 0 { 0.0 } else { (1.0 - after as f64 / before as f64) * 100.0 }
}

/// Number with at most `digits` decimals, rounded down: 9.96 must not show up as 10 next to "at least 10".
fn floor_text(x: f64, digits: i32) -> String {
    let f = 10f64.powi(digits);
    format!("{}", (x * f + 1e-6).floor() / f).replace('.', ",")
}

fn saved_text(saved: f64) -> String {
    if saved > 0.0 { format!("nur {} % gespart", floor_text(saved, 1)) } else { "nichts gespart".into() }
}

/// Is the result too large to keep? `min` = required saving in percent.
fn too_big(before: u64, after: u64, min: f64) -> bool {
    after >= before || saved_pct(before, after) + 1e-9 < limit_of(min, 0.0)
}

/// Why the original should stay despite `replace` (None = may be replaced).
/// `fair` = source and result have the same length, `note` = metric and mean if Smart measured.
fn keep_reason(job: &Job, before: u64, after: u64, fair: bool, note: Option<(&str, f64)>) -> Option<String> {
    let min = limit_of(job.replace_min_pct, 100.0);
    if min > 0.0 {
        if !fair {
            return Some("Original behalten – geschnitten, Tempo geändert oder hochgerechnet, die eingestellte Mindestersparnis lässt sich so nicht fair prüfen.".into());
        }
        let saved = saved_pct(before, after);
        if saved + 1e-9 < min {
            return Some(format!("Original behalten – {}, eingestellt sind mindestens {} %.", saved_text(saved), floor_text(min, 2)));
        }
    }
    let min = limit_of(job.replace_min_vmaf, 100.0);
    match note {
        // The limit is meant for VMAF. Without that value rather replace nothing
        Some((m, _)) if min > 0.0 && m != "vmaf" => {
            Some(format!("Original behalten – gemessen wurde mit {}. Ob die Datei VMAF {} erreicht, ist deshalb nicht bekannt.", smart::Metric::parse(m).map_or(m, |m| m.name()), floor_text(min, 2)))
        }
        Some((_, v)) if min > 0.0 && (v.is_nan() || v < min) => {
            Some(format!("Original behalten – Qualität nur VMAF {}, eingestellt sind mindestens {}.", floor_text(v, 2), floor_text(min, 2)))
        }
        _ => None,
    }
}

/// Gives `from` the name `want` (the extension stays that of `from`), "name (2)" if need be. Never overwrites anything: the name
/// is first taken with an empty file that can only be created if nothing is there yet.
fn rename_free(from: &Path, want: &Path) -> Result<PathBuf, String> {
    let want = if ext_of(want) == ext_of(from) { want.to_path_buf() } else { want.with_extension(ext_of(from)) };
    if same_file(from, &want) {
        return Ok(from.to_path_buf());
    }
    for n in 1..1000 {
        let to = if n == 1 { want.clone() } else { with_stem_suffix(&want, &format!(" ({n})")) };
        if to.exists() {
            continue;
        }
        match std::fs::File::create_new(&to) {
            Ok(f) => drop(f),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("{} lässt sich nicht anlegen: {e}", to.display())),
        }
        watch::own(&to);
        if let Err(e) = finish_file(from, &to) {
            let _ = std::fs::remove_file(&to);
            return Err(e);
        }
        watch::own_done(&to);
        return Ok(to);
    }
    Err(format!("für {} ist kein Name mehr frei", want.display()))
}

fn run_job_inner(tools: &Tools, ctx: &Ctx, job: &Job, sink: &dyn Sink) -> Result<JobResult, String> {
    let started = Instant::now();
    let abs = |p: &str| std::path::absolute(p).map_err(|e| format!("Pfad „{p}“ ist ungültig: {e}"));
    let mode = job.mode.as_str();
    if !matches!(mode, "copy" | "simple" | "smart" | "groesse") {
        return Err(format!("Unbekannte Art: {mode}"));
    }
    let src = abs(&job.input)?;
    if !src.is_file() {
        return Err(format!("Datei nicht gefunden: {}", src.display()));
    }
    let src_stamp = stamp(&src);
    let mut out = abs(&job.output)?;
    if !["mkv", "mp4"].contains(&ext_of(&out).as_str()) {
        return Err("Ausgabe muss .mkv oder .mp4 sein.".into());
    }
    if matches!(mode, "simple" | "smart" | "groesse") && !tools.encoders.iter().any(|x| x == encoder_name(&job.video.codec)) {
        let name = encoder_name(&job.video.codec);
        return Err(match tools.card_problem {
            _ if !tools.card_missing.iter().any(|m| m == name) => format!("Dieses ffmpeg hat keinen Encoder {name}."),
            "driver" => "Der NVIDIA-Treiber ist zu alt. GPU2Pass braucht Treiber 610 oder neuer, den gibt es ab GTX 16 und RTX 20.".into(),
            "none" => "Keine passende NVIDIA-Grafikkarte gefunden.".into(),
            _ => format!("Diese Grafikkarte kann kein {}. Bitte HEVC oder H.264 wählen.", if name == "av1_nvenc" { "AV1" } else { "HEVC" }),
        });
    }
    if job.audio.mode == "opus" && !tools.encoders.iter().any(|x| x == "libopus") {
        return Err("Dieses ffmpeg kann kein Opus encoden – bitte AAC oder Kopieren wählen.".into());
    }
    sink.progress("Datei lesen", 0.0, "");
    let mut warm = if mode == "smart" { smart::Warm::start(tools, ctx, job, &src) } else { None };
    let info = ff::probe(tools, Some(ctx), &src)?;
    let dur = info.duration;
    let segs = plan_cuts(&job.segments, dur)?;
    let whole = segs[0].is_none();
    let joined = segs.len() > 1 && job.join;
    let by_size = if mode == "groesse" {
        if segs.len() > 1 {
            return Err("Auf Wunschgröße geht nur ein zusammenhängendes Stück.".into());
        }
        match target_size::IntoFile::new(&info, &job.size_request, segs[0])? {
            Some(g) => Some(g),
            None => {
                return Ok(JobResult {
                    outputs: vec![src.to_string_lossy().into_owned()],
                    in_bytes: info.size,
                    out_bytes: info.size,
                    skipped: true,
                    note: "Passt schon, das Video ist kleiner als die Wunschgröße.".into(),
                    ..Default::default()
                })
            }
        }
    } else {
        None
    };

    // Often only the second ffmpeg can burn in text subtitles
    let v = &job.video;
    let burn = if mode == "simple" { v.burn_subs } else { None };
    if burn.is_some_and(|k| k >= info.subs_list.len()) {
        return Err(format!("Untertitelspur {} gibt es in dieser Datei nicht.", burn.unwrap() + 1));
    }
    let tools = match burn {
        Some(k) if info.subs_list[k].text => tools
            .pick(&["f:subtitles", &format!("e:{}", encoder_name(&v.codec))])
            .ok_or("Dieses ffmpeg kann keine Text-Untertitel einbrennen (libass fehlt).")?,
        _ => tools,
    };

    let finals_for = |out: &Path| -> Vec<PathBuf> {
        if joined || segs.len() == 1 {
            vec![out.to_path_buf()]
        } else {
            (1..=segs.len()).map(|k| with_stem_suffix(out, &format!("_{k:02}"))).collect()
        }
    };
    let policy = match job.on_exists.as_str() {
        "" if job.overwrite => "overwrite",
        "" => "error",
        p => p,
    };
    let mut finals = finals_for(&out);
    if policy == "rename" {
        // "name (2).mkv", "name (3).mkv" ... until nothing is in the way
        let base = out.clone();
        let mut n = 2;
        while finals.iter().any(|f| f.exists()) && n < 1000 {
            out = with_stem_suffix(&base, &format!(" ({n})"));
            finals = finals_for(&out);
            n += 1;
        }
    }
    if finals.iter().any(|f| same_file(f, &src)) {
        return Err("Die Ausgabe wäre die Quelldatei selbst – bitte Namenszusatz oder Ordner ändern.".into());
    }
    if finals.iter().any(|f| same_file(&with_stem_suffix(f, ".unfertig"), &src)) {
        return Err("Die Quelle heißt genauso wie die Zwischendatei von GPU2Pass. Bitte die Quelle umbenennen oder einen anderen Namen für die Ausgabe wählen.".into());
    }
    let in_bytes = info.size;
    if let Some(f) = finals.iter().find(|f| f.exists()) {
        match policy {
            "overwrite" if f.is_dir() => return Err(format!("{} ist ein Ordner.", f.display())),
            "overwrite" => {}
            "skip" if !finals.iter().all(|f| f.exists()) => {} // only make up for the missing ranges
            "skip" => {
                return Ok(JobResult {
                    outputs: finals.iter().map(|f| f.to_string_lossy().into_owned()).collect(),
                    in_bytes,
                    out_bytes: finals.iter().filter_map(|f| f.metadata().ok()).map(|m| m.len()).sum(),
                    skipped: true,
                    note: "Übersprungen – die Ausgabedatei gibt es schon.".into(),
                    ..Default::default()
                })
            }
            _ => return Err(format!("{} gibt es schon (Überschreiben ist aus).", f.file_name().unwrap().to_string_lossy())),
        }
    }
    let there: Vec<bool> = finals.iter().map(|f| policy == "skip" && f.exists()).collect();
    if let Some(dir) = out.parent() {
        std::fs::create_dir_all(dir).map_err(|x| format!("Ordner {} lässt sich nicht anlegen: {x}", dir.display()))?;
    }

    let len_of = |s: &Option<(f64, f64)>| s.map_or(dur, |(a, b)| b - a);
    let total_len: f64 = segs.iter().map(len_of).sum();
    // When copying the size is known beforehand; otherwise only check a minimum
    if let Ok(free) = win::free_space(&out) {
        let need = match mode {
            "copy" if dur > 0.0 => (info.size as f64 * (total_len / dur).min(1.0) * if joined { 2.0 } else { 1.0 }) as u64,
            _ => 20 << 20,
        };
        if free < need {
            return Err(format!("Zu wenig Platz: {:.1} GB frei, gebraucht werden etwa {:.1} GB.", free as f64 / 1e9, need as f64 / 1e9));
        }
    }

    // Add to the job what is only known after reading the source
    let n_audio = info.audio.len();
    let simple = mode == "simple";
    let speed = if simple { filter::speed_of(v) } else { by_size.as_ref().map_or(1.0, |g| g.speed()) };
    let mut ej = job.clone();
    ej.src = SrcStreams {
        video: info.codec.clone(),
        audio: info.audio.iter().map(|a| a.codec.clone()).collect(),
        subs: info.subs_list.iter().map(|s| s.codec.clone()).collect(),
        af_pre: if speed != 1.0 { filter::atempo(speed) } else { Vec::new() },
        burned: burn,
        retimed: speed != 1.0,
        ..Default::default()
    };
    let cuts: Vec<Cut> = segs.iter().enumerate().map(|(k, s)| Cut { seg: *s, len: len_of(s), first: k == 0 || !joined, last: k + 1 == segs.len() || !joined }).collect();
    let all = Cut { seg: None, len: total_len, first: true, last: true };
    let afades = |c: &Cut| if simple { filter::fades(v, c, c.len / speed, "afade") } else { Vec::new() };
    // If ranges are joined and the audio is encoded, the parts stay lossless and the audio is only encoded at the end
    // in one go: otherwise every seam has a small gap, and levelling the loudness pumps.
    let final_audio = joined && mode != "copy" && job.audio.mode != "none" && n_audio > 0
        && (job.audio.mode != "copy" || audio_needs_encode(&ej, n_audio) || !afades(&all).is_empty() || (simple && v.rc == "size"));
    // The target size is meant for the joined file: distribute what is left after the audio over the parts by length
    let mut sized = ej.clone();
    if final_audio && sized.audio.mode == "copy" {
        sized.audio.mode = "aac".into();
    }
    let limit = v.size_mb * 1048576.0;
    let budget = (joined && simple && v.rc == "size").then(|| (limit * 0.985 - audio_bytes(&sized, &info, total_len / speed) * 1.03).max(0.0));
    if job.subs && matches!(mode, "copy" | "simple" | "smart") && !info.subs_list.is_empty() {
        let kept = sub_tracks(&ej, &ext_of(&out)).len() + burn.is_some() as usize;
        if kept < info.subs_list.len() {
            sink.log(&format!("Hinweis: {} von {} Untertitelspuren passen nicht in diese Datei und fehlen darin.", info.subs_list.len() - kept, info.subs_list.len()));
        }
    }

    let parts_dir = with_stem_suffix(&out, ".teile").with_extension("");
    // If the program ends in the middle, this tells the next start what was left behind (temporary files that exist already don't count)
    let temporary = finals.iter().chain([&out]).flat_map(|f| {
        let w = smart_work(f);
        let tmp = with_stem_suffix(f, ".unfertig");
        [with_stem_suffix(&tmp, ".unfertig"), tmp, w.with_extension("adaptive.work"), w.with_extension("turbo"), w]
    });
    let _note = (!job.nested).then(|| queue::recovery::begin(&src, &finals, job.replace, temporary.chain([parts_dir.clone()]).collect()));

    let env = Env { tools, ctx, job: &ej, info: &info, src: src.clone(), audio_src: src.clone() };
    let (packets, timing) = if mode == "smart" {
        sink.progress("Bilder zählen", 0.0, "");
        crate::read_ahead::packets(tools, ctx, &src)?
    } else {
        Default::default()
    };
    // The check of the source for the end (`cut_short`) runs next to the encoding
    let source_check = (mode == "smart").then(|| {
        let (t, s, i) = (tools.clone(), src.clone(), info.clone());
        std::thread::spawn(move || source_end(&t, &Ctx::default(), &s, &i))
    });
    let mut result_end = None;
    let prepared = std::sync::Mutex::new(None); // prepared source, valid for all ranges
    let parts_new = !parts_dir.exists();
    if joined {
        std::fs::create_dir_all(&parts_dir).map_err(|x| x.to_string())?;
    }
    let part_ext = ext_of(&out);

    // Encoded shorter, longer, faster or larger than the source: then comparing sizes says nothing about the saving
    let fair = whole && speed == 1.0;
    let min_save = if fair { limit_of(job.min_save_pct, 0.0) } else { 0.0 };
    let mut discarded_bytes = None;
    let mut parts: Vec<PathBuf> = Vec::new();
    let mut smart_parts: Vec<smart::Part> = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    let mut work = || -> Result<(), String> {
        for (k, cut) in cuts.iter().enumerate() {
            if !joined && there[k] {
                continue;
            }
            let fin = if joined { parts_dir.join(format!("teil_{k:03}.{part_ext}")) } else { finals[k].clone() };
            let tmp = with_stem_suffix(&fin, ".unfertig");
            let sub = SubSink { inner: sink, k, n: cuts.len() };
            let mut pj = ej.clone();
            if final_audio {
                pj.audio = AudioOpts { mode: "pcm".into(), mix: false, stereo: false, normalize: false, gain_db: 0.0, ..ej.audio.clone() };
            } else {
                pj.src.af_post = afades(cut);
            }
            let env = env.with(&pj);
            let r = match mode {
                "copy" => copy_segment(&env, cut.seg, &tmp, &sub),
                "simple" => simple_segment(&env, cut, budget.map(|b| b * cut.len / total_len.max(0.001)), &tmp, &sub),
                "groesse" => by_size.as_ref().unwrap().write(tools, ctx, &info, &src, &tmp, &sub),
                _ => smart::run(smart::Input {
                    env: &env,
                    packets: &packets,
                    timing,
                    prepared: &prepared,
                    stage: 0,
                    at_fault: &std::sync::atomic::AtomicBool::new(false),
                    seg: cut.seg,
                    share: if total_len > 0.0 { cut.len / total_len } else { 1.0 },
                    target: &tmp,
                    work: smart_work(&fin),
                    report: if joined { None } else { Some(with_stem_suffix(&fin, ".report").with_extension("json")) },
                    sink: &sub,
                    warm: warm.take(),
                })
                .map(|p| smart_parts.push(p)),
            };
            if let Err(err) = r {
                let _ = std::fs::remove_file(&tmp);
                // Smart found out early that the result won't be smaller: like a discarded output
                if err == smart::TOO_BIG && whole && job.only_smaller {
                    discarded_bytes = Some(info.size);
                    return Ok(());
                }
                return Err(err);
            }
            // For a complete video check the size before replacing.
            // An earlier result must not disappear because of a failed attempt.
            if whole && job.only_smaller && matches!(mode, "simple" | "smart") {
                let bytes = tmp.metadata().map_err(|e| e.to_string())?.len();
                if too_big(info.size, bytes, min_save) {
                    std::fs::remove_file(&tmp).map_err(|e| e.to_string())?;
                    discarded_bytes = Some(bytes);
                    return Ok(());
                }
            }
            if joined {
                finish_file(&tmp, &fin)?;
                parts.push(fin);
            } else {
                if mode == "smart" && cuts.len() == 1 {
                    result_end = Some(ff::video_end(tools, Some(ctx), &tmp));
                }
                if let Err(err) = ctx.gate() { // worked ahead (head_start.rs): from here on files appear that the user sees
                    let _ = std::fs::remove_file(&tmp);
                    return Err(err);
                }
                if let Some((p, text)) = smart_parts.last_mut().and_then(|p| p.report_file.take()) {
                    let _ = std::fs::write(p, text);
                }
                let (at, note) = place(&tmp, &fin)?;
                finals[k] = at;
                notes.extend((!note.is_empty()).then_some(note));
            }
        }
        if joined {
            let tmp = with_stem_suffix(&out, ".unfertig");
            let r = {
                let mut jj = ej.clone();
                let sel = audio_tracks(&job.audio, n_audio).len();
                let subs = sub_tracks(&ej, &ext_of(&out));
                jj.src = SrcStreams {
                    video: info.codec.clone(),
                    audio: vec![if final_audio { "pcm_s24le".into() } else { String::new() }; sel],
                    subs: subs.iter().map(|(k, c)| match *c { "copy" => ej.src.subs[*k].clone(), "srt" => "subrip".into(), c => c.into() }).collect(),
                    af_post: if final_audio { afades(&all) } else { Vec::new() },
                    meta: Some(1),
                    ..Default::default()
                };
                let mode = match job.audio.mode.as_str() {
                    "none" => "none",
                    _ if !final_audio => "copy",
                    "copy" => "aac",
                    m => m,
                };
                jj.audio = AudioOpts { mode: mode.into(), first_only: false, tracks: Vec::new(), ..ej.audio.clone() };
                if !final_audio {
                    (jj.audio.mix, jj.audio.normalize, jj.audio.gain_db) = (false, false, 0.0);
                }
                join_parts(&env, &jj, &parts_dir, &parts, sel, &tmp, sink).and_then(|_| {
                    let size = tmp.metadata().map_or(0, |m| m.len()) as f64;
                    if budget.is_some() && size > limit {
                        return Err(format!("Die Zielgröße von {} MB ließ sich nicht einhalten ({:.2} MB). Bitte etwas mehr oder weniger Ton wählen.", v.size_mb, size / 1048576.0));
                    }
                    Ok(())
                })
            };
            if let Err(err) = r {
                let _ = std::fs::remove_file(&tmp);
                return Err(err);
            }
            if let Err(err) = ctx.gate() {
                let _ = std::fs::remove_file(&tmp);
                return Err(err);
            }
            let (at, note) = place(&tmp, &out)?;
            finals[0] = at;
            notes.extend((!note.is_empty()).then_some(note));
        }
        Ok(())
    };
    let res = work();
    if joined {
        // A folder that existed before, or one with a working folder of Smart in it ("Arbeitsordner behalten", keep working folder),
        // is only freed of our own parts.
        let has_work = std::fs::read_dir(&parts_dir).into_iter().flatten().flatten().any(|f| f.file_name().to_string_lossy().ends_with(".work"));
        if parts_new && !has_work {
            let _ = std::fs::remove_dir_all(&parts_dir);
        } else {
            for f in std::fs::read_dir(&parts_dir).into_iter().flatten().flatten() {
                let n = f.file_name().to_string_lossy().into_owned();
                if n.starts_with("teil_") || n == "liste.txt" {
                    let _ = std::fs::remove_file(f.path());
                }
            }
            let _ = std::fs::remove_dir(&parts_dir);
        }
    }
    res?;
    let kept = there.iter().filter(|t| **t).count();
    if kept > 0 {
        notes.push(format!("{kept} von {} Bereichen gab es schon, sie blieben unverändert.", there.len()));
    }

    let smart_parts_empty = mode == "smart" && smart_parts.is_empty();
    let out_bytes = discarded_bytes.unwrap_or_else(|| finals.iter().filter_map(|f| f.metadata().ok()).map(|m| m.len()).sum());
    let mut result = JobResult {
        outputs: finals.iter().map(|f| f.to_string_lossy().into_owned()).collect(),
        in_bytes,
        out_bytes,
        trimmed: !whole,
        smart: summarize(smart_parts),
        ..Default::default()
    };
    if discarded_bytes.is_some() {
        result.outputs.clear();
        result.discarded = true;
        let rule = if min_save > 0.0 { format!(" Eingestellt sind mindestens {} % Ersparnis.", floor_text(min_save, 2)) } else { String::new() };
        result.note = if smart_parts_empty {
            format!(
                "Verworfen – das Ergebnis wäre sicher nicht kleiner als das Original ({:.1} MB), vorzeitig beendet.{rule}",
                info.size as f64 / 1048576.0
            )
        } else if out_bytes < info.size {
            format!(
                "Verworfen – {} ({:.1} statt {:.1} MB).{rule}",
                saved_text(saved_pct(info.size, out_bytes)),
                out_bytes as f64 / 1048576.0,
                info.size as f64 / 1048576.0
            )
        } else {
            format!(
                "Verworfen – das Ergebnis ({:.1} MB) wäre nicht kleiner als das Original ({:.1} MB).{rule}",
                out_bytes as f64 / 1048576.0,
                info.size as f64 / 1048576.0
            )
        };
        sink.log(&result.note);
    } else {
        if job.keep_time {
            if let Ok(t) = src.metadata().and_then(|m| m.modified()) {
                for (f, _) in finals.iter().zip(&there).filter(|(_, t)| !**t) {
                    let _ = std::fs::File::options().write(true).open(f).and_then(|h| h.set_modified(t));
                }
            }
        }
        finals.iter().for_each(|f| watch::own_done(f));
        let video = matches!(mode, "copy" | "simple" | "smart" | "groesse");
        let short = if !video {
            Ok(None)
        } else if finals.len() == 1 {
            match (source_check.and_then(|q| q.join().ok()), result_end) {
                (Some(q), e) => cut_short_with(&info, &cuts, q, || e.unwrap_or_else(|| ff::video_end(tools, Some(ctx), &finals[0])), speed),
                _ => cut_short(&env, &cuts, &finals[0], speed),
            }
        } else {
            finals.iter().zip(&cuts).zip(&there).filter(|(_, t)| !**t).find_map(|((f, c), _)| cut_short(&env, &[*c], f, speed).transpose()).transpose()
        };
        let missed = result.smart.as_ref().is_some_and(|s| quality_missed(s, &job.smart));
        let destination = job.original_to.trim();
        let original_goes = job.replace || !destination.is_empty();
        let short = match short {
            // Without a check nothing is ever replaced: that costs some space at most, the other way round maybe the original
            Err(_) if original_goes && ctx.cancelled() => Some("Abgebrochen, das Ergebnis ist aber schon fertig.".to_string()),
            Err(e) if original_goes => {
                sink.log(&format!("Prüfung des Ergebnisses: {}", ff::last_line(&e)));
                Some("Das Ergebnis ließ sich nicht prüfen.".to_string())
            }
            r => r.unwrap_or(None),
        };
        let broken = short.is_some();
        if let Some(why) = short {
            notes.push(if original_goes { format!("{why} Das Original bleibt erhalten.") } else { why });
        }
        if missed {
            notes.push("Qualitätsgrenze in mindestens einer Szene verfehlt. Original beibehalten, bitte vergleichen.".into());
        } else if original_goes && video && !broken {
            if finals.len() != 1 {
                notes.push(if job.replace { "Original nicht ersetzt: es sind mehrere Ausgabedateien." } else { "Es sind mehrere Ausgabedateien. Das Original bleibt erhalten." }.into());
            } else if let Some(why) = keep_reason(job, info.size, out_bytes, fair, result.smart.as_ref().map(|s| (s.metric, s.vmaf_mean))) {
                notes.push(why);
            } else if ctx.cancelled() {
                notes.push("Abgebrochen, das Ergebnis ist aber schon fertig. Das Original bleibt erhalten.".into());
            } else if src_stamp.is_none() || stamp(&src) != src_stamp {
                notes.push("Das Original wurde während der Verarbeitung geändert. Es bleibt deshalb erhalten, bitte vergleichen oder neu starten.".into());
            } else if !job.replace {
                wait_until_free(&src, std::time::Duration::from_secs(5));
                let progress = |f: f64| sink.progress("Original verschieben", f, "");
                match queue::originals::put_aside(ctx, &src, &finals[0], destination, &progress) {
                    Ok(queue::originals::Destination::RecycleBin(sentence)) => {
                        result.replaced = true;
                        notes.push(sentence);
                    }
                    Ok(queue::originals::Destination::Deleted) => {
                        (result.replaced, result.deleted) = (true, true);
                        notes.push("Das Original wurde endgültig gelöscht.".into());
                    }
                    Ok(queue::originals::Destination::Folder(p)) => {
                        notes.push(format!("Original verschoben nach {}.", p.parent().unwrap_or(&p).display()));
                        result.moved_to = p.to_string_lossy().into_owned();
                    }
                    Err(e) => notes.push(format!("Das Original bleibt erhalten: {e}")),
                }
            } else {
                match replace_original(&src, &finals[0], job.delete_original) {
                    Ok((p, left)) => {
                        result.outputs = vec![p.to_string_lossy().into_owned()];
                        result.replaced = true;
                        result.deleted = job.delete_original && left.is_none();
                        notes.push(match left {
                            Some(why) => why,
                            None if result.deleted => "Original ersetzt – das alte wurde endgültig gelöscht.".into(),
                            None if !job.delete_original && queue::originals::backup(&src).is_some() => "Original ersetzt – das alte liegt im Sicherungsordner.".into(),
                            None => "Original ersetzt – das alte liegt im Papierkorb.".into(),
                        });
                    }
                    Err(e) => notes.push(format!("Original nicht ersetzt: {e}.")),
                }
            }
        }
        if !fair && job.only_smaller && limit_of(job.min_save_pct, 0.0) > 0.0 && matches!(mode, "simple" | "smart") {
            notes.push("Mindestersparnis nicht geprüft – geschnitten, Tempo geändert oder hochgerechnet.".into());
        }
        if job.replace && !result.replaced && !job.fallback_output.trim().is_empty() {
            let many = finals.len() > 1;
            for (k, f) in finals.iter().enumerate() {
                let moved = abs(&job.fallback_output).and_then(|w| rename_free(f, &if many { with_stem_suffix(&w, &format!("_{:02}", k + 1)) } else { w }));
                match moved {
                    Ok(p) => result.outputs[k] = p.to_string_lossy().into_owned(),
                    Err(e) => notes.push(format!("Das Ergebnis heißt weiter {}: {e}.", f.file_name().unwrap().to_string_lossy())),
                }
            }
        }
        result.note = notes.join(" ");
        if !result.note.is_empty() {
            sink.log(&result.note);
        }
    }
    result.seconds = (started.elapsed().saturating_sub(ctx.paused_time())).as_secs_f64();
    Ok(result)
}

/// Puts the original into the recycle bin and gives the new file its name (with the extension of the new file).
/// Until the end a second link holds on to the original file: if Windows deletes it for good instead of using the
/// recycle bin (network drive, recycle bin switched off or too small), or if renaming fails, it is back right away.
/// `permanent`: delete the original for good instead of the recycle bin. Returns the new path and, if the old original
/// could not be deleted at the end, a complete sentence saying where it still is.
pub fn replace_original(orig: &Path, new: &Path, permanent: bool) -> Result<(PathBuf, Option<String>), String> {
    if !new.is_file() {
        return Err(format!("die neue Datei {} gibt es nicht (mehr)", new.display()));
    }
    if !orig.is_file() {
        return Err(format!("das Original {} gibt es nicht (mehr)", orig.display()));
    }
    if same_file(orig, new) {
        return Err("Original und neue Datei sind dieselbe".into());
    }
    if new.metadata().map_or(0, |m| m.len()) == 0 {
        return Err("die neue Datei ist leer".into());
    }
    let target = orig.with_extension(ext_of(new));
    if target.exists() && !same_file(&target, orig) && !same_file(&target, new) {
        return Err(format!("{} gibt es schon", target.file_name().unwrap().to_string_lossy()));
    }
    if other_drive(new, orig) {
        // Renaming only works on the same drive: first copy completely next to the original, then go on as usual
        let near = with_stem_suffix(&target, &format!(".{}.unfertig", std::process::id()));
        watch::own(&near); // lies in the watched folder for a moment, but is nothing new
        let r = std::fs::copy(new, &near)
            .map_err(|e| format!("die neue Datei ließ sich nicht auf das Laufwerk des Originals kopieren ({e})"))
            .and_then(|_| replace_original(orig, &near, permanent));
        let _ = std::fs::remove_file(if r.is_ok() { new } else { &near });
        return r;
    }
    wait_until_free(orig, std::time::Duration::from_secs(5));
    let bytes = orig.metadata().map_or(0, |m| m.len());
    if permanent {
        let r = replace_for_good(orig, new, target)?;
        queue::originals::remember(orig, &r.0, bytes, "geloescht", None);
        return Ok(r);
    }
    if let Some(dir) = queue::originals::backup(orig).filter(|_| !same_file(new, &target)) {
        let start = queue::originals::replace_with_backup(orig, new, &target, &dir)?;
        queue::originals::remember(orig, &target, bytes, "gesichert", Some(start));
        return Ok((target, None));
    }
    let keep = with_stem_suffix(orig, &format!(".sicherung-{}", std::process::id()));
    watch::own(&keep);
    std::fs::hard_link(orig, &keep).map_err(|_| "auf diesem Laufwerk lässt sich nicht sicherstellen, dass es im Papierkorb landet".to_string())?;
    let names = win::link_count(&keep);
    let undo = |why: String| {
        if orig.exists() {
            let _ = std::fs::remove_file(&keep);
            Err(why)
        } else {
            std::fs::rename(&keep, orig).map_err(|e| format!("{why} – das Original heißt jetzt {} ({e})", keep.display()))?;
            watch::own_done(orig); // the watched folder must not take it for new
            Err(why)
        }
    };
    if let Err(e) = ff::to_trash(orig) {
        return undo(e);
    }
    if orig.exists() {
        return undo("das Original ließ sich nicht in den Papierkorb legen".into());
    }
    // The file keeps its entry in the recycle bin. If there is one less, it was deleted for good.
    if names.is_none() || win::link_count(&keep) != names {
        return undo("hier gibt es keinen Papierkorb, das Original wäre endgültig weg".into());
    }
    if !same_file(new, &target) {
        if let Err(e) = finish_file(new, &target) {
            return undo(e);
        }
    }
    let _ = std::fs::remove_file(&keep);
    watch::own_done(&target);
    queue::originals::remember(orig, &target, bytes, "papierkorb", None);
    Ok((target, None))
}

/// The permanent way of `replace_original` (the checks have already been made there). Works without hard links:
/// rename the original, put the new file into place, only then delete the old one.
fn replace_for_good(orig: &Path, new: &Path, target: PathBuf) -> Result<(PathBuf, Option<String>), String> {
    if orig.metadata().is_ok_and(|m| m.permissions().readonly()) {
        return Err("das Original ist schreibgeschützt".into());
    }
    // The new file really has to be on the disk before the old one disappears (power cut)
    std::fs::File::options()
        .write(true)
        .open(new)
        .and_then(|f| f.sync_all())
        .map_err(|e| format!("die neue Datei {} ist gesperrt oder nicht sicher gespeichert ({e})", new.display()))?;
    let keep = (1..1000)
        .map(|n| with_stem_suffix(orig, &format!(".sicherung-{}-{n}", std::process::id())))
        .find(|p| !p.exists())
        .ok_or("für die Sicherung ist kein Name mehr frei")?;
    watch::own(&keep);
    std::fs::rename(orig, &keep).map_err(|e| format!("das Original ist gesperrt oder schreibgeschützt ({e})"))?;
    // Someone else could have created a file there in the meantime
    let moved = if same_file(new, &target) {
        Ok(())
    } else if target.exists() {
        Err(format!("{} gibt es schon", target.display()))
    } else {
        finish_file(new, &target)
    };
    if let Err(why) = moved {
        let back = if orig.exists() { Err("der Platz ist inzwischen belegt".to_string()) } else { finish_file(&keep, orig) };
        return Err(match back {
            Ok(()) => {
                watch::own_done(orig); // the watched folder must not take it for new
                why
            }
            Err(e) => {
                watch::own_done(&keep);
                format!("{why} – das Original heißt jetzt {} ({e})", keep.display())
            }
        });
    }
    watch::own_done(&target);
    let mut last = None;
    for n in 0..6 {
        if n > 0 {
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        match std::fs::remove_file(&keep) {
            Ok(()) => return Ok((target, None)),
            Err(e) => last = Some(e),
        }
    }
    watch::own_done(&keep);
    let left = format!("Original ersetzt, aber das alte ließ sich nicht löschen und liegt noch hier: {} ({}).", keep.display(), last.unwrap());
    Ok((target, Some(left)))
}

/// Wait a moment while someone has the file open without delete rights: right after adding it, our own preview pictures often still read from it.
fn wait_until_free(p: &Path, most: std::time::Duration) {
    use std::os::windows::fs::OpenOptionsExt;
    const DELETE: u32 = 0x0001_0000;
    let start = std::time::Instant::now();
    let busy = || std::fs::File::options().access_mode(DELETE).share_mode(7).open(p).is_err_and(|e| e.raw_os_error() == Some(32));
    while busy() && start.elapsed() < most {
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Are both on different drives or network shares, going by their paths?
fn other_drive(a: &Path, b: &Path) -> bool {
    let root = |p: &Path| p.canonicalize().ok().and_then(|p| p.components().next().map(|c| c.as_os_str().to_ascii_lowercase()));
    matches!((root(a), root(b)), (Some(x), Some(y)) if x != y)
}

pub(crate) fn same_file(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(x), Ok(y)) => x == y,
        _ => a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy()),
    }
}

pub(crate) fn summarize(parts: Vec<smart::Part>) -> Option<SmartSummary> {
    if parts.is_empty() {
        return None;
    }
    let mut s = SmartSummary {
        metric: parts[0].scale.map_or("vmaf", |k| k.metric.id()),
        per_vmaf: parts[0].scale.map_or(1.0, |k| k.per_vmaf),
        vmaf_mean: 0.0,
        vmaf_worst: 100.0,
        target_vmaf: parts[0].target_vmaf,
        cq_min: f64::MAX,
        cq_max: 0.0,
        encodes: 0,
        frames: 0,
        video_in_bytes: 0,
        video_out_bytes: 0,
        measure: parts[0].measure.clone(),
        scenes: Vec::new(),
    };
    let mut offset = 0.0;
    for p in parts {
        let len: f64 = p.rows.iter().map(|r| r.duration_s).sum();
        for mut r in p.rows {
            s.vmaf_mean += r.vmaf * r.frames as f64;
            s.vmaf_worst = s.vmaf_worst.min(r.vmaf);
            s.cq_min = s.cq_min.min(r.cq);
            s.cq_max = s.cq_max.max(r.cq);
            r.start_s += offset;
            s.scenes.push(r);
        }
        offset += len;
        s.encodes += p.encodes;
        s.frames += p.frames;
        s.video_in_bytes += p.video_in;
        s.video_out_bytes += p.video_out;
    }
    s.vmaf_mean = (s.vmaf_mean / s.frames.max(1) as f64 * 100.0).round() / 100.0;
    Some(s)
}

// --------------------------------------------------------------------------- preview copy

/// Builds a small H.264 copy for the preview if the window can't play the file itself
/// (e.g. MKV). It is in the temp folder and gets reused.
pub fn make_proxy(tools: &Tools, ctx: &Ctx, src: &Path, progress: &dyn Fn(f64)) -> Result<PathBuf, String> {
    use std::hash::{Hash, Hasher};
    let mut h = src_hasher(src)?;
    "v2".hash(&mut h); // the way the copy is made has changed (1080p instead of 540p) -> don't reuse old copies
    let dir = proxy_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let fin = dir.join(format!("{:016x}.mp4", h.finish()));
    if fin.is_file() {
        return Ok(fin);
    }
    let info = ff::probe(tools, Some(ctx), src)?;
    // own name per call: a predecessor that was just cancelled would otherwise clear away our file
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = with_stem_suffix(&fin, &format!(".{}-{n}.unfertig", std::process::id()));
    let build = |gpu: bool| {
        let mut c = ff::cmd(&tools.ffmpeg);
        c.args(BASE_ARGS);
        if gpu {
            c.args(["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]);
        }
        c.arg("-i").arg(src).args(["-map", "0:V:0", "-map", "0:a:0?", "-sn", "-dn", "-fps_mode", "passthrough", "-enc_time_base", "1:90000"]);
        // at most 1080p: enough for the preview window, larger only takes up space in the temp folder
        let small = info.height > 1080;
        c.args(["-vf", match (gpu, small) {
            (true, true) => "scale_cuda=-2:1080:format=nv12",
            (true, false) => "scale_cuda=format=nv12",
            (false, true) => "scale=-2:1080,format=yuv420p",
            (false, false) => "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
        }]);
        // short groups of pictures, so that jumping in the preview reacts at once
        // Capped at 20 Mbit/s (~9 GB per hour), otherwise the copy gets huge at 120 fps
        c.args(["-c:v", "h264_nvenc", "-preset", "p1", "-rc", "vbr", "-cq", "26", "-b:v", "0", "-maxrate", "20M", "-bufsize", "40M"]);
        c.args(["-g", "30", "-bf", "0"]);
        c.args(["-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart", "-progress", "pipe:1"]).arg(&tmp);
        c
    };
    let mut on_line = |line: &str| {
        if let Some(v) = line.strip_prefix("out_time_us=") {
            if let (Ok(us), true) = (v.trim().parse::<f64>(), info.duration > 0.0) {
                progress((us / 1e6 / info.duration).clamp(0.0, 1.0));
            }
        }
    };
    let mut r = ff::run_lines(Some(ctx), build(true), &mut on_line);
    if matches!(&r, Err(e) if e != CANCELLED) {
        r = ff::run_lines(Some(ctx), build(false), &mut on_line);
    }
    let done = r.and_then(|_| finish_file(&tmp, &fin));
    if done.is_err() {
        let _ = std::fs::remove_file(&tmp);
        if !fin.is_file() {
            done?;
        }
    }
    Ok(fin)
}

// --------------------------------------------------------------------------- single frames (comparison, stills)

/// Fetches exactly the frame at time `t` (seconds from the start of the file) in full resolution; format by the extension of `out`.
/// It seeks to half a frame earlier, the first frame after that is the one wanted.
pub fn grab_frame(tools: &Tools, ctx: &Ctx, src: &Path, t: f64, fps: f64, out: &Path) -> Result<(), String> {
    let seek = (t - 0.5 / if fps > 0.0 { fps } else { 30.0 }).max(0.0);
    let build = |gpu: bool| {
        let mut c = ff::cmd(&tools.ffmpeg);
        c.args(BASE_ARGS);
        if gpu {
            c.args(["-hwaccel", "cuda"]);
        }
        if seek > 0.0 {
            c.args(["-ss", &format!("{seek:.6}")]);
        }
        c.arg("-i").arg(src).args(["-map", "0:V:0", "-an", "-sn", "-dn", "-frames:v", "1", "-update", "1"]);
        // Format by the extension. BMP always works; PNG is missing in our own build of ffmpeg.
        match ext_of(out).as_str() {
            "png" => c.args(["-c:v", "png", "-pix_fmt", "rgb24", "-compression_level", "1"]),
            "jpg" | "jpeg" => c.args(["-c:v", "mjpeg", "-pix_fmt", "yuvj444p", "-q:v", "1"]),
            _ => c.args(["-c:v", "bmp", "-pix_fmt", "bgr24"]),
        };
        c.arg(out);
        c
    };
    let _ = std::fs::remove_file(out);
    let ok = |r: &Result<ff::Out, String>| r.is_ok() && out.metadata().is_ok_and(|m| m.len() > 0);
    let mut r = ff::run(Some(ctx), build(true));
    if !ok(&r) && !ctx.cancelled() {
        r = ff::run(Some(ctx), build(false));
    }
    match r {
        Err(e) => Err(e),
        Ok(_) if !out.metadata().is_ok_and(|m| m.len() > 0) => Err(NO_FRAME.into()),
        Ok(_) => Ok(()),
    }
}

const NO_FRAME: &str = "An dieser Stelle gibt es kein Bild.";

/// Save a still. An existing picture is only replaced when the new one is finished; behind the last frame
/// (the audio often goes on longer) the last one is used.
pub fn save_frame(tools: &Tools, ctx: &Ctx, src: &Path, t: f64, fps: f64, out: &Path) -> Result<(), String> {
    if !matches!(ext_of(out).as_str(), "png" | "jpg" | "jpeg" | "bmp") {
        return Err("Standbilder bitte als .png, .jpg oder .bmp speichern.".into());
    }
    if same_file(src, out) {
        return Err("Das Bild würde das Video überschreiben.".into());
    }
    let tools = if ext_of(out) == "png" { tools.pick(&["e:png"]).ok_or("Dieses ffmpeg kann kein PNG schreiben – bitte .jpg oder .bmp wählen.")? } else { tools };
    let tmp = with_stem_suffix(out, ".unfertig");
    let r = match grab_frame(tools, ctx, src, t, fps, &tmp) {
        Err(e) if e == NO_FRAME => grab_frame(tools, ctx, src, video_end(tools, ctx, src)?, fps, &tmp),
        r => r,
    };
    r.and_then(|_| finish_file(&tmp, out)).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
    .map_err(explain)
}

/// Id of a file for the caches: path, size and modification time.
pub fn src_hasher(src: &Path) -> Result<std::collections::hash_map::DefaultHasher, String> {
    src_hasher_as(src, src)
}

/// The id `src` has or had under the name `name` (after renaming).
pub fn src_hasher_as(name: &Path, src: &Path) -> Result<std::collections::hash_map::DefaultHasher, String> {
    use std::hash::Hash;
    let meta = src.metadata().map_err(|e| format!("{}: {e}", src.display()))?;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    name.to_string_lossy().to_lowercase().hash(&mut h);
    meta.len().hash(&mut h);
    meta.modified().ok().hash(&mut h);
    Ok(h)
}

/// Times of the last video frame that were already determined, per file id.
static VIDEO_END: std::sync::Mutex<Vec<(u64, f64)>> = std::sync::Mutex::new(Vec::new());

/// Time of the last video frame (seconds from the start of the file), determined only once per file.
pub fn video_end(tools: &Tools, ctx: &Ctx, src: &Path) -> Result<f64, String> {
    use std::hash::Hasher;
    let key = src_hasher(src)?.finish();
    let known = VIDEO_END.lock().unwrap().iter().find(|e| e.0 == key).map(|e| e.1);
    if let Some(end) = known {
        return Ok(end);
    }
    let end = ff::video_end(tools, Some(ctx), src)?;
    VIDEO_END.lock().unwrap().push((key, end));
    Ok(end)
}

/// Like `grab_frame`, but with a cache in the temp folder (the same frame is only fetched once).
/// If `t` is behind the last frame (the audio often goes on longer), the last frame is used.
pub fn frame_cached(tools: &Tools, ctx: &Ctx, src: &Path, t: f64, fps: f64) -> Result<PathBuf, String> {
    match frame_cached_at(tools, ctx, src, t, fps) {
        Err(e) if e == NO_FRAME => match video_end(tools, ctx, src) {
            Ok(end) if end < t => frame_cached_at(tools, ctx, src, end, fps),
            _ => Err(e),
        },
        r => r,
    }
}

fn frame_cached_at(tools: &Tools, ctx: &Ctx, src: &Path, t: f64, fps: f64) -> Result<PathBuf, String> {
    use std::hash::{Hash, Hasher};
    let mut h = src_hasher(src)?;
    let key = h.clone().finish();
    // it is already known where the last frame is -> don't even look behind it
    let end = VIDEO_END.lock().unwrap().iter().find(|e| e.0 == key).map(|e| e.1);
    let t = end.map_or(t, |e| t.min(e));
    ((t * 1000.0).round() as i64).hash(&mut h);
    let dir = frame_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let fin = dir.join(format!("{:016x}.bmp", h.finish())); // uncompressed: fast and without zlib
    if fin.is_file() {
        return Ok(fin);
    }
    // own name per call, in case the same frame is requested twice at the same time
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = with_stem_suffix(&fin, &format!(".{}-{n}.unfertig", std::process::id()));
    if let Err(e) = grab_frame(tools, ctx, src, t, fps, &tmp) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    finish_file(&tmp, &fin)?;
    // only keep the newest pictures, otherwise the temp folder fills up while stepping through
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(&dir)
        .map(|rd| rd.flatten().filter_map(|f| Some((f.metadata().ok()?.modified().ok()?, f.path()))).collect())
        .unwrap_or_default();
    if files.len() > 24 {
        files.sort();
        for (_, p) in &files[..files.len() - 24] {
            let _ = std::fs::remove_file(p);
        }
    }
    Ok(fin)
}

pub fn frame_dir() -> PathBuf {
    proxy_dir().join("bilder")
}

/// Folder for sample encodes (short clips to compare, deleted at the next start).
pub fn probe_dir() -> PathBuf {
    proxy_dir().join("probe")
}

pub fn proxy_dir() -> PathBuf {
    match ff::self_contained().and(ff::data_dir()) {
        Some(d) => d.join("temp"),
        None => std::env::temp_dir().join("gpu2pass-preview"),
    }
}

/// Delete preview copies older than three days (at program start).
pub fn clean_proxies() {
    let _ = std::fs::remove_dir_all(frame_dir());
    let _ = std::fs::remove_dir_all(probe_dir());
    let Ok(rd) = std::fs::read_dir(proxy_dir()) else { return };
    for f in rd.flatten() {
        let old = f
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age.as_secs() > 3 * 86400);
        if old {
            let _ = if f.path().is_dir() { std::fs::remove_dir_all(f.path()) } else { std::fs::remove_file(f.path()) };
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A job as an older version wrote it: it has to stay readable
    pub const JOB: &str = r#"{"id":"t","input":"a.mp4","output":"b.mkv","segments":[],"join":true,"mode":"simple",
        "video":{"codec":"av1","preset":"p1","tune":"hq","ten_bit":false,"rc":"cq","cq":30,"bitrate_k":4000,"multipass":false,"scale_h":0,"fps":0},
        "smart":{"target":"vmaf","vmaf":93,"percent":50,"size_mb":8,"bitrate_k":3000,"probes":[26,38],"workers":6,"min_scene":2,"max_scene":10,
        "scene_threshold":8,"refine":1,"tol_low":0.5,"tol_high":1.5,"measure":"auto","subsample":0,"keep_work":false,"report":false},
        "audio":{"mode":"copy","bitrate_k":160,"first_only":false},"subs":true,"metadata":true,"overwrite":true}"#;

    fn job() -> Job {
        serde_json::from_str(JOB).unwrap()
    }

    #[test]
    fn little_bitrate_means_hardly_any_aq() {
        let i = MediaInfo { width: 1920, height: 1080, fps: 60.0, ..Default::default() };
        let strength = |aq: u32, scale_h: u32, kbps: f64| without_aq(&VideoOpts { aq_strength: aq, scale_h, ..job().video }, &i, kbps).aq_strength;
        assert_eq!(strength(8, 0, 2400.0), 1);
        assert_eq!(strength(8, 0, 20_000.0), 8, "genug Bitrate: wie bisher");
        assert_eq!((strength(8, 720, 5000.0), strength(8, 720, 6000.0)), (1, 8), "es zählt das kleine Bild");
        assert_eq!(strength(5, 0, 2400.0), 5, "selbst eingestellt bleibt");
    }

    #[test]
    fn fixed_size_is_hit_within_three_attempts() {
        // Encoder with a slope other than expected, start far off
        for (codec, steepness, at30, start) in [("h264", 0.14, 20e6, 26.0), ("h264", 0.09, 6e6, 44.0), ("av1", 0.076, 40e6, 40.0), ("av1", 0.1, 9e6, 60.0), ("hevc", 0.12, 14e6, 30.0)] {
            let encode = |cq: f64| at30 * (-steepness * (cq - 30.0f64)).exp();
            let (room, mut all) = (9.4e6, vec![(start, encode(start))]);
            while all.len() < 4 && !all.iter().any(|a| a.1 <= room && a.1 >= 0.92 * room) {
                let q = next_level(&all, room, codec).unwrap();
                all.push((q, encode(q)));
            }
            assert!(all.len() <= 3, "{codec}: {all:?}");
        }
    }

    #[test]
    fn level_stays_between_too_big_and_fitting() {
        let q = next_level(&[(30.0, 12e6), (34.0, 7e6)], 9.4e6, "h264").unwrap();
        assert!(q > 30.0 && q < 34.0, "{q}");
        assert_eq!(next_level(&[(30.0, 9.9e6), (30.1, 8e6)], 9.4e6, "h264"), None, "dazwischen ist nichts mehr");
        assert_eq!(next_level(&[(17.0, 1e6)], 9.4e6, "h264"), None, "besser braucht es niemand");
        assert_eq!(next_level(&[(51.0, 20e6)], 9.4e6, "h264"), None, "kleiner geht es nicht");
        assert!(next_level(&[(17.5, 1e6)], 9.4e6, "h264").unwrap() >= 17.0);
        assert!(rough_level("h264", 0.01) > rough_level("h264", 0.1) && rough_level("av1", 10.0) >= 17.0 && rough_level("av1", 0.0) <= 60.0);
    }

    #[test]
    fn typical_spot_is_found() {
        let film: Vec<(f64, f64)> = (0..3600).map(|k| (k as f64 / 60.0, match k / 60 { 0..=19 => 1e4, 20..=39 => 4e4, _ => 2.5e4 })).collect();
        let (start, difficulty) = average_spot(&film, 0.0, 60.0, 4.0);
        assert!((difficulty - 1.0).abs() < 0.06 && (0.0..=56.0).contains(&start), "{start} {difficulty}");
        assert_eq!(average_spot(&[], 10.0, 20.0, 4.0), (18.0, 1.0), "ohne Verzeichnis die Mitte");
    }

    #[test]
    fn level_stays_playable() {
        let v = VideoOpts { codec: "h264".into(), ..job().video };
        let max = |k: f64| { let a = enc_level(&v, 30.0, k, 60.0, false); a[a.iter().position(|x| x == "-maxrate").unwrap() + 1].trim_end_matches('k').parse::<f64>().unwrap() };
        assert_eq!((max(1300.0), max(20_000.0), max(60_000.0)), (10_400.0, 62_000.0, 90_000.0));
    }

    fn args(j: &Job, n: usize, target: &str) -> String {
        let mut c = Command::new("x");
        stream_args(j, 0, n, Path::new(target), &mut c);
        c.get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>().join(" ")
    }
    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("g2p-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn ranges_outside_are_an_error_and_not_the_whole_file() {
        let s = |v: &[(f64, f64)]| v.iter().map(|&(start, end)| Segment { start, end }).collect::<Vec<_>>();
        assert!(plan_cuts(&s(&[(10.0, 12.0)]), 6.0).is_err());
        assert!(plan_cuts(&s(&[(2.0, 2.01)]), 6.0).is_err());
        assert_eq!(plan_cuts(&[], 6.0).unwrap(), [None]);
        assert_eq!(plan_cuts(&s(&[(0.0, 6.0)]), 6.0).unwrap(), [None]);
        assert_eq!(plan_cuts(&s(&[(4.0, 9.0), (-1.0, 2.0)]), 6.0).unwrap(), [Some((0.0, 2.0)), Some((4.0, 6.0))]);
        assert_eq!(plan_cuts(&s(&[(0.0, 5.0)]), 0.0).unwrap(), [Some((0.0, 5.0))], "Laenge unbekannt");
    }

    #[test]
    fn subtitles_fit_the_target_file() {
        let mut j = job();
        j.src.subs = ["mov_text", "hdmv_pgs_subtitle", "ass"].map(String::from).to_vec();
        assert!(args(&j, 0, "a.mkv").contains("0:s:0? -c:s:0 srt -map 0:s:1? -c:s:1 copy -map 0:s:2? -c:s:2 copy"));
        assert!(args(&j, 0, "a.mp4").contains("0:s:0? -c:s:0 copy -map 0:s:2? -c:s:1 mov_text"));
        j.src.burned = Some(2);
        assert!(!args(&j, 0, "a.mp4").contains("0:s:2"));
        j.src.retimed = true;
        assert!(args(&j, 0, "a.mkv").contains("-sn"));
    }

    #[test]
    fn audio_tracks_and_loudness() {
        let mut j = job();
        assert_eq!(audio_tracks(&j.audio, 3), [0, 1, 2]);
        j.audio.tracks = vec![2, 0, 2, 9];
        assert_eq!(audio_tracks(&j.audio, 3), [2, 0]);
        assert_eq!(audio_tracks(&j.audio, 1), [0]);
        assert!(args(&j, 3, "a.mkv").contains("-map 0:a:2? -map 0:a:0? -c:a copy"));
        j.audio.gain_db = 6.0;
        let a = args(&j, 3, "a.mkv");
        assert!(a.contains("-af volume=6dB,alimiter=limit=0.95:level=disabled") && a.contains("-c:a aac"), "{a}");
        j.audio.mix = true;
        assert!(args(&j, 3, "a.mkv").contains("[0:a:2][0:a:0]amix=inputs=2"));
        j.audio.tracks = vec![9];
        assert_eq!(audio_tracks(&j.audio, 2), [0, 1], "gibt es keine davon, bleibt der Ton trotzdem da");
    }

    #[test]
    fn audio_that_does_not_fit_into_mp4_is_encoded() {
        let mut j = job();
        j.src.audio = vec!["aac".into(), "wmav2".into()];
        assert!(args(&j, 2, "a.mp4").contains("-c:a copy -c:a:1 aac -b:a:1 160k"));
        assert!(!args(&j, 2, "a.mkv").contains("aac"));
    }

    #[test]
    fn very_long_names_stay_valid_and_distinct() {
        let long = |c: &str| PathBuf::from(format!("C:\\x\\{}{c}.mkv", "ä".repeat(248)));
        let (a, b) = (with_stem_suffix(&long("a"), ".unfertig"), with_stem_suffix(&long("b"), ".unfertig"));
        assert!(a.file_name().unwrap().to_string_lossy().encode_utf16().count() <= 255 && a != b);
        assert_eq!(with_stem_suffix(Path::new("C:\\x\\a.b.MKV"), "_01"), PathBuf::from("C:\\x\\a.b_01.mkv"));
    }

    #[test]
    fn work_folder_stays_short_enough_to_start_programs() {
        assert_eq!(smart_work(Path::new("C:\\Videos\\a.mkv")), PathBuf::from("C:\\Videos\\a.work"));
        let depth = PathBuf::from(format!("C:\\Videos\\{}\\{}", "o".repeat(120), "p".repeat(120)));
        let (a, b) = (smart_work(&depth.join("a.mkv")), smart_work(&depth.join("b.mkv")));
        assert!(a.as_os_str().len() <= 225 && a.starts_with("C:\\Videos") && a != b, "{a:?}");
        assert_eq!(a, smart_work(&depth.join("a.mkv")), "beim Fortsetzen derselbe Ordner");
        assert_eq!(a.with_extension("turbo").extension().unwrap(), "turbo");
    }

    #[test]
    fn concat_list_with_an_apostrophe() {
        assert_eq!(concat_list(&["C:\\it's.mp4".into()]), "ffconcat version 1.0\nfile 'C:\\it'\\''s.mp4'\n");
    }

    #[test]
    fn locked_output_destroys_nothing() {
        use std::os::windows::fs::OpenOptionsExt;
        let d = temp("gesperrt");
        let (tmp, fin) = (d.join("a.unfertig.mkv"), d.join("a.mkv"));
        std::fs::write(&tmp, "neu").unwrap();
        std::fs::write(&fin, "alt").unwrap();
        let lock = std::fs::OpenOptions::new().read(true).share_mode(1).open(&fin).unwrap(); // e.g. open in a player
        let (at, note) = place(&tmp, &fin).unwrap();
        assert_eq!((std::fs::read_to_string(&fin).unwrap(), std::fs::read_to_string(&at).unwrap()), ("alt".into(), "neu".into()));
        assert!(at.ends_with("a (2).mkv") && note.contains("gesperrt"));
        drop(lock);
        std::fs::write(&tmp, "neuer").unwrap();
        assert_eq!(place(&tmp, &fin).unwrap().0, fin);
        assert_eq!(std::fs::read_to_string(&fin).unwrap(), "neuer");
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Puts two tiny files into the real recycle bin, so only on request: cargo test -- --ignored
    #[test]
    #[ignore]
    fn replace_original_or_leave_it_intact() {
        let d = temp("ersetzen");
        let (orig, new) = (d.join("Film ü it's.mp4"), d.join("Film.g2p-neu.mkv"));
        std::fs::write(&orig, "original").unwrap();
        std::fs::write(&new, "").unwrap();
        assert!(replace_original(&orig, &new, false).is_err(), "leere Ausgabe");
        std::fs::write(&new, "neu").unwrap();
        std::fs::write(d.join("Film ü it's.mkv"), "fremd").unwrap();
        assert!(replace_original(&orig, &new, false).is_err(), "Zielname gehoert einer anderen Datei");
        assert_eq!(std::fs::read_to_string(&orig).unwrap(), "original");
        std::fs::remove_file(d.join("Film ü it's.mkv")).unwrap();
        // new file locked: after the recycle bin the renaming fails -> the original has to be back again.
        // A watched folder must take neither the backup nor the restored original for new.
        use std::os::windows::fs::OpenOptionsExt;
        let lock = std::fs::OpenOptions::new().read(true).share_mode(1).open(&new).unwrap();
        let mut w = watch::Watcher::new(&[watch::Folder { path: d.to_string_lossy().into_owned(), ..Default::default() }], Default::default());
        let over = std::sync::atomic::AtomicBool::new(false);
        let found = std::thread::scope(|s| {
            let h = s.spawn(|| {
                let mut found = Vec::new();
                while !over.load(std::sync::atomic::Ordering::SeqCst) {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    found.extend(w.poll());
                }
                (0..3).for_each(|_| found.extend(w.poll()));
                found
            });
            let r = replace_original(&orig, &new, false);
            over.store(true, std::sync::atomic::Ordering::SeqCst);
            assert!(r.is_err());
            h.join().unwrap()
        });
        assert!(found.is_empty(), "als neu gemeldet: {found:?}");
        assert_eq!(std::fs::read_to_string(&orig).unwrap(), "original");
        drop(lock);
        let at = replace_original(&orig, &new, false).unwrap().0;
        assert_eq!(std::fs::read_to_string(&at).unwrap(), "neu");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1, "keine Sicherung uebrig");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn thresholds_for_discarding_and_replacing() {
        assert!(too_big(1000, 1000, 0.0) && !too_big(1000, 999, 0.0), "ohne Schwelle wie bisher");
        assert!(too_big(1000, 901, 10.0) && !too_big(1000, 900, 10.0), "genau 10 % reichen");
        assert!(!too_big(1000, 999, f64::NAN) && !too_big(1000, 999, -5.0) && too_big(1000, 1, 500.0));
        assert!(too_big(0, 0, 10.0));

        let mut j = job();
        assert!(j.min_save_pct == 0.0 && j.replace_min_pct == 0.0 && j.replace_min_vmaf == 0.0 && !j.delete_original && j.fallback_output.is_empty());
        assert_eq!(keep_reason(&j, 1000, 2000, false, Some(("vmaf", 10.0))), None, "ohne Schwellen wie bisher");
        j.replace_min_pct = 10.0;
        assert_eq!(keep_reason(&j, 1000, 960, true, None).unwrap(), "Original behalten – nur 4 % gespart, eingestellt sind mindestens 10 %.");
        assert!(keep_reason(&j, 100_000, 90_040, true, None).unwrap().contains("nur 9,9 %"), "nicht auf 10 runden");
        assert!(keep_reason(&j, 1000, 1100, true, None).unwrap().contains("nichts gespart"));
        assert_eq!(keep_reason(&j, 1000, 900, true, None), None);
        assert!(keep_reason(&j, 1000, 100, false, None).unwrap().contains("geschnitten"));
        for bad in [f64::NAN, f64::INFINITY, 250.0] {
            j.replace_min_pct = bad;
            assert!(keep_reason(&j, 1000, 100, true, None).is_some(), "{bad}: im Zweifel nicht ersetzen");
        }
        j.replace_min_pct = -3.0;
        j.replace_min_vmaf = 93.0;
        assert_eq!(keep_reason(&j, 1000, 900, true, None), None, "ohne Messung gilt die VMAF-Schwelle nicht");
        assert_eq!(keep_reason(&j, 1000, 900, true, Some(("vmaf", 93.0))), None);
        assert_eq!(keep_reason(&j, 1000, 900, true, Some(("vmaf", 92.996))).unwrap(), "Original behalten – Qualität nur VMAF 92,99, eingestellt sind mindestens 93.");
        assert!(keep_reason(&j, 1000, 900, true, Some(("vmaf", f64::NAN))).is_some());
        // measured with SSIMULACRA 2: the VMAF limit wasn't checked, the original stays
        assert!(keep_reason(&j, 1000, 900, true, Some(("ssimu2", 99.0))).unwrap().contains("mit SSIMULACRA 2. Ob"));
        assert!(keep_reason(&j, 1000, 900, true, Some(("cvvdp", 9.9))).unwrap().contains("mit CVVDP. Ob"));
        j.replace_min_vmaf = 0.0;
        assert_eq!(keep_reason(&j, 1000, 900, true, Some(("ssimu2", 40.0))), None, "ohne Grenze wie sonst");
    }

    #[test]
    fn substitute_name_overwrites_nothing() {
        let d = temp("ersatzname");
        let from = d.join("Film.g2p-neu.mkv");
        std::fs::write(&from, "neu").unwrap();
        std::fs::write(d.join("Film_klein.mkv"), "fremd").unwrap();
        let at = rename_free(&from, &d.join("Film_klein.mp4")).unwrap();
        assert!(at.ends_with("Film_klein (2).mkv") && !from.exists());
        assert_eq!(std::fs::read_to_string(&at).unwrap(), "neu");
        assert_eq!(std::fs::read_to_string(d.join("Film_klein.mkv")).unwrap(), "fremd");
        assert_eq!(rename_free(&at, &at).unwrap(), at);
        assert!(rename_free(&at, &d.join("fehlt").join("x.mkv")).is_err() && at.exists());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn replace_for_good_or_leave_intact() {
        use std::os::windows::fs::OpenOptionsExt;
        let d = temp("endgueltig");
        let (orig, new) = (d.join("Film ü it's.mp4"), d.join("Film.g2p-neu.mkv"));
        let intact = |why: &str| {
            assert!(replace_original(&orig, &new, true).is_err(), "{why}");
            assert_eq!(std::fs::read_to_string(&orig).unwrap(), "original", "{why}");
            assert!(new.exists(), "{why}");
        };
        std::fs::write(&orig, "original").unwrap();
        std::fs::write(&new, "").unwrap();
        intact("leere Ausgabe");
        std::fs::write(&new, "neu").unwrap();
        std::fs::write(d.join("Film ü it's.mkv"), "fremd").unwrap();
        intact("Zielname gehoert einer anderen Datei");
        std::fs::remove_file(d.join("Film ü it's.mkv")).unwrap();
        // 1 = only reading along is allowed (is noticed beforehand), 3 = only the renaming fails, the original has to come back
        for share in [1, 3] {
            let lock = std::fs::OpenOptions::new().read(true).share_mode(share).open(&new).unwrap();
            intact("neue Datei gesperrt");
            drop(lock);
        }
        let lock = std::fs::OpenOptions::new().read(true).share_mode(1).open(&orig).unwrap();
        intact("Original gesperrt");
        drop(lock);
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 2, "keine Sicherung uebrig");

        let (at, left) = replace_original(&orig, &new, true).unwrap();
        assert!(left.is_none() && at.ends_with("Film ü it's.mkv"));
        assert_eq!(std::fs::read_to_string(&at).unwrap(), "neu");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1, "nur die neue Datei uebrig");
        // same extension: the new file gets exactly the name of the original
        std::fs::write(&new, "neuer").unwrap();
        assert_eq!(replace_original(&at, &new, true).unwrap(), (at.clone(), None));
        assert_eq!(std::fs::read_to_string(&at).unwrap(), "neuer");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1);
        std::fs::remove_dir_all(d).unwrap();
    }

    /// A running program can be renamed but not deleted: that way the backup stays behind at the end.
    #[test]
    fn original_that_cannot_be_deleted_is_reported_honestly() {
        let d = temp("rest");
        let (orig, new) = (d.join("Film.exe"), d.join("Film.g2p-neu.mkv"));
        std::fs::copy(Path::new(&std::env::var("SystemRoot").unwrap()).join("System32").join("ping.exe"), &orig).unwrap();
        std::fs::write(&new, "neu").unwrap();
        let mut run = Command::new(&orig).args(["-n", "60", "127.0.0.1"]).stdout(std::process::Stdio::null()).spawn().unwrap();
        let r = replace_original(&orig, &new, true);
        let rest = std::fs::read_dir(&d).unwrap().flatten().map(|f| f.path()).find(|p| p.to_string_lossy().contains(".sicherung-"));
        let _ = run.kill();
        let _ = run.wait();
        let (at, left) = r.unwrap();
        assert_eq!(std::fs::read_to_string(at).unwrap(), "neu");
        assert!(left.unwrap().contains(&*rest.unwrap().to_string_lossy()));
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Preview pictures still read from the original right after adding it: that is no reason not to replace it.
    #[test]
    fn briefly_locked_original_is_still_replaced() {
        use std::os::windows::fs::OpenOptionsExt;
        let d = temp("kurz-gesperrt");
        let (orig, new) = (d.join("a.mp4"), d.join("a.g2p.mp4"));
        std::fs::write(&orig, "original").unwrap();
        std::fs::write(&new, "neu").unwrap();
        let lock = std::fs::File::options().read(true).share_mode(3).open(&orig).unwrap();
        assert!(std::fs::rename(&orig, d.join("x.mp4")).is_err(), "Sperre wirkt nicht");
        let r = std::thread::scope(|s| {
            s.spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(400));
                drop(lock);
            });
            replace_original(&orig, &new, true)
        });
        assert_eq!(std::fs::read_to_string(r.unwrap().0).unwrap(), "neu");
        std::fs::remove_dir_all(d).unwrap();
    }

    // ---- real runs without a graphics card (remuxing only); skipped if there is no ffmpeg on the computer

    struct Hook<F: Fn(&str) + Sync>(F);
    impl<F: Fn(&str) + Sync> Sink for Hook<F> {
        fn progress(&self, phase: &str, _: f64, _: &str) {
            (self.0)(phase)
        }
        fn log(&self, _: &str) {}
    }

    /// Folder with a short video in it
    pub fn clip(name: &str) -> Option<(Tools, PathBuf, PathBuf)> {
        let exe = |n: &str| Some(Path::new(ff::GPU_FFMPEG_DIR).join(n)).filter(|p| p.is_file()).map(|p| p.to_string_lossy().into_owned());
        let tools = Tools { ffmpeg: exe("ffmpeg.exe")?, ffprobe: exe("ffprobe.exe")?, ..Default::default() };
        let d = temp(name);
        let src = d.join("Film ü it's 100%.mkv");
        let mut c = ff::cmd(&tools.ffmpeg);
        c.args(BASE_ARGS).args(["-f", "lavfi", "-i", "testsrc=s=320x240:r=25:d=3", "-c:v", "mpeg4", "-g", "25"]).arg(&src);
        ff::run(None, c).unwrap();
        Some((tools, d, src))
    }

    fn copy_job(src: &Path, out: &Path) -> Job {
        let mut j = job();
        (j.mode, j.input, j.output) = ("copy".into(), src.to_string_lossy().into_owned(), out.to_string_lossy().into_owned());
        j
    }

    #[test]
    fn cancelling_during_the_final_check_keeps_the_original() {
        let Some((tools, d, src)) = clip("abbruch") else { return };
        let before = std::fs::read(&src).unwrap();
        let out = d.join("Film.g2p-neu.mkv");
        let mut j = copy_job(&src, &out);
        (j.replace, j.delete_original, j.overwrite, j.metadata) = (true, true, true, false);
        let ctx = Ctx::default();
        let r = std::thread::scope(|s| {
            s.spawn(|| {
                while !out.exists() {
                    std::thread::yield_now();
                }
                ctx.cancel();
            });
            run_job(&tools, &ctx, &j, &Hook(|_| {}))
        });
        assert!(std::fs::read(&src).unwrap() == before, "Original weg trotz Abbruch: {:?}", r.map(|r| r.note));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn original_changed_meanwhile_is_not_replaced() {
        let Some((tools, d, src)) = clip("geaendert") else { return };
        let mut j = copy_job(&src, &d.join("Film.g2p-neu.mkv"));
        (j.replace, j.delete_original, j.overwrite) = (true, true, true);
        let once = std::sync::Once::new();
        let hook = Hook(|p: &str| {
            if p.starts_with("Schneiden") {
                once.call_once(|| {
                    use std::io::Write;
                    std::fs::File::options().append(true).open(&src).unwrap().write_all(&[0; 100]).unwrap();
                });
            }
        });
        let r = run_job(&tools, &Ctx::default(), &j, &hook).unwrap();
        assert!(!r.replaced && src.exists(), "{}", r.note);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn move_original_or_recycle_it_afterwards() {
        let Some((tools, d, src)) = clip("danach") else { return };
        let content = std::fs::read(&src).unwrap();
        let (target, backup) = (d.join("Klein"), d.join("Originale").join("Tag 1"));
        std::fs::create_dir_all(&target).unwrap();
        std::fs::create_dir_all(&backup).unwrap();
        std::fs::write(backup.join(src.file_name().unwrap()), "schon da").unwrap();
        let mut j = copy_job(&src, &target.join("Film.mkv"));
        j.original_to = backup.to_string_lossy().into_owned();
        let r = run_job(&tools, &Ctx::default(), &j, &Hook(|_| {})).unwrap();
        assert!(!r.replaced && !src.exists() && target.join("Film.mkv").is_file(), "{}", r.note);
        assert_eq!(r.outputs, [target.join("Film.mkv").to_string_lossy()], "Ergebnis bleibt im Ziel");
        assert_eq!(std::fs::read(&r.moved_to).unwrap(), content, "heil verschoben");
        assert_eq!(std::fs::read(backup.join(src.file_name().unwrap())).unwrap(), b"schon da", "nichts ueberschrieben");

        // Cancelled, original changed or an unusable target: it stays
        std::fs::rename(&r.moved_to, &src).unwrap();
        let mut j = copy_job(&src, &target.join("Zwei.mkv"));
        std::fs::write(d.join("keinordner"), "x").unwrap();
        j.original_to = d.join("keinordner").to_string_lossy().into_owned();
        let r = run_job(&tools, &Ctx::default(), &j, &Hook(|_| {})).unwrap();
        assert!(src.exists() && r.moved_to.is_empty() && r.note.contains("Das Original bleibt erhalten"), "{}", r.note);
        let mut j = copy_job(&src, &target.join("Drei.mkv"));
        j.original_to = backup.to_string_lossy().into_owned();
        let once = std::sync::Once::new();
        let hook = Hook(|p: &str| {
            if p.starts_with("Schneiden") {
                once.call_once(|| {
                    use std::io::Write;
                    std::fs::File::options().append(true).open(&src).unwrap().write_all(&[0; 100]).unwrap();
                });
            }
        });
        let r = run_job(&tools, &Ctx::default(), &j, &hook).unwrap();
        assert!(src.exists() && r.moved_to.is_empty(), "waehrenddessen geaendert: {}", r.note);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn delete_original_for_good_afterwards() {
        let Some((tools, d, src)) = clip("danach-weg") else { return };
        let job = |target: &str| {
            let mut j = copy_job(&src, &d.join(target));
            j.original_to = "loeschen".into();
            j
        };
        // Write protected, cancelled or changed meanwhile: it stays
        let protect = |enabled: bool| {
            let mut p = src.metadata().unwrap().permissions();
            p.set_readonly(enabled);
            std::fs::set_permissions(&src, p).unwrap();
        };
        protect(true);
        let r = run_job(&tools, &Ctx::default(), &job("a.mkv"), &Hook(|_| {})).unwrap();
        protect(false);
        assert!(src.exists() && !r.deleted && r.note.contains("Das Original bleibt erhalten"), "{}", r.note);
        let ctx = Ctx::default();
        let target = d.join("b.mkv");
        std::thread::scope(|s| {
            s.spawn(|| {
                while !target.exists() {
                    std::thread::yield_now();
                }
                ctx.cancel();
            });
            let _ = run_job(&tools, &ctx, &job("b.mkv"), &Hook(|_| {}));
        });
        assert!(src.exists(), "Original weg trotz Abbruch");
        let once = std::sync::Once::new();
        let hook = Hook(|p: &str| {
            if p.starts_with("Schneiden") {
                once.call_once(|| {
                    use std::io::Write;
                    std::fs::File::options().append(true).open(&src).unwrap().write_all(&[0; 100]).unwrap();
                });
            }
        });
        assert!(!run_job(&tools, &Ctx::default(), &job("c.mkv"), &hook).unwrap().deleted && src.exists());
        // Limit not reached: it stays. Reached: gone, the result is there
        let mut j = job("d.mkv");
        j.replace_min_pct = 90.0;
        assert!(!run_job(&tools, &Ctx::default(), &j, &Hook(|_| {})).unwrap().deleted && src.exists());
        let r = run_job(&tools, &Ctx::default(), &job("e.mkv"), &Hook(|_| {})).unwrap();
        assert!(r.deleted && r.replaced && !src.exists() && d.join("e.mkv").is_file(), "{}", r.note);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn target_size_refuses_nonsense() {
        let Some((mut tools, d, src)) = clip("wunsch") else { return };
        tools.encoders = vec!["h264_nvenc".into()]; // nothing is encoded here
        let mut j = copy_job(&src, &d.join("Neu.mp4"));
        (j.mode, j.video.codec, j.size_request) = ("groesse".into(), "h264".into(), serde_json::json!({ "mb": 0.1 }));
        assert!(run_job(&tools, &Ctx::default(), &j, &Hook(|_| {})).err().unwrap().contains("0,5 MB"));
        j.size_request = serde_json::json!({ "mb": 10 });
        j.segments = vec![Segment { start: 0.0, end: 1.0 }, Segment { start: 2.0, end: 3.0 }];
        assert!(run_job(&tools, &Ctx::default(), &j, &Hook(|_| {})).err().unwrap().contains("ein zusammenhängendes Stück"));
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Needs the graphics card: set G2P_NATIVE and run cargo test target_size_encodes -- --ignored
    #[test]
    #[ignore]
    fn target_size_encodes_and_cleans_up() {
        let Some((tools, d, _)) = clip("wunsch-karte") else { return };
        let tools = Tools { encoders: vec!["h264_nvenc".into(), "av1_nvenc".into(), "aac".into()], ..tools };
        let src = d.join("lang.mp4");
        let mut c = ff::cmd(&tools.ffmpeg);
        c.args(BASE_ARGS).args(["-f", "lavfi", "-i", "testsrc2=s=1280x720:r=60:d=8", "-f", "lavfi", "-i", "sine=d=8", "-c:v", "h264_nvenc", "-b:v", "20M", "-c:a", "aac"]).arg(&src);
        ff::run(None, c).unwrap();
        let mut j = copy_job(&src, &d.join("Ziel").join("Neu.mp4"));
        (j.mode, j.video.codec, j.size_request) = ("groesse".into(), "h264".into(), serde_json::json!({ "mb": 2, "format": "h264" }));
        j.original_to = d.join("Alt").to_string_lossy().into_owned();
        let r = run_job(&tools, &Ctx::default(), &j, &Hook(|_| {})).unwrap();
        assert!(r.out_bytes > 200_000 && r.out_bytes <= 2_000_000, "{}", r.out_bytes);
        assert_eq!(std::fs::read_dir(d.join("Ziel")).unwrap().count(), 1, "keine Reste");
        assert!(!src.exists() && Path::new(&r.moved_to).is_file(), "{}", r.note);
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Puts a tiny file into the real recycle bin: cargo test -- --include-ignored
    #[test]
    #[ignore]
    fn original_to_the_recycle_bin_afterwards() {
        let Some((tools, d, src)) = clip("danach-korb") else { return };
        let mut j = copy_job(&src, &d.join("Klein.mkv"));
        j.original_to = "papierkorb".into();
        let r = run_job(&tools, &Ctx::default(), &j, &Hook(|_| {})).unwrap();
        assert!(r.replaced && !src.exists() && d.join("Klein.mkv").is_file(), "{}", r.note);
        assert_eq!(r.note, "Das Original liegt jetzt im Papierkorb.");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn skipping_does_not_leave_out_missing_ranges() {
        let Some((tools, d, src)) = clip("fehlende") else { return };
        let mut j = copy_job(&src, &d.join("Teil.mkv"));
        (j.join, j.on_exists) = (false, "skip".into());
        j.segments = vec![Segment { start: 0.0, end: 1.0 }, Segment { start: 1.0, end: 2.0 }];
        std::fs::write(d.join("Teil_01.mkv"), "schon da").unwrap();
        let r = run_job(&tools, &Ctx::default(), &j, &Hook(|_| {})).unwrap();
        assert_eq!(std::fs::read_to_string(d.join("Teil_01.mkv")).unwrap(), "schon da");
        assert!(r.outputs.iter().all(|p| Path::new(p).exists()), "gemeldet, aber nicht da: {:?}", r.outputs);
        assert!(run_job(&tools, &Ctx::default(), &j, &Hook(|_| {})).unwrap().skipped, "jetzt ist alles da");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn source_named_like_the_temporary_file_survives() {
        let Some((tools, d, src)) = clip("zwischenname") else { return };
        let odd = d.join("Film.unfertig.mkv");
        std::fs::rename(&src, &odd).unwrap();
        let r = run_job(&tools, &Ctx::default(), &copy_job(&odd, &d.join("Film.mkv")), &Hook(|_| {}));
        assert!(odd.exists(), "Quelle geloescht: {:?}", r.err());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn missed_quality_in_the_classic_search_too() {
        let row = |vmaf: f64, window: Option<f64>| SceneRow {
            metric: "",
            preset: "p4".into(), predicted_cq: None, vmaf_window: window, steered: None, start_s: 0.0, duration_s: 1.0, frames: 30, cq: 40.0, bytes: 1,
            source_bytes: 2, vmaf, vmaf_min_frame: vmaf, vmaf_p5: vmaf, attempts: 1, allowed: 0.0,
        };
        let sum = |r: SceneRow| summarize(vec![smart::Part { rows: vec![r], frames: 30, video_in: 2, video_out: 1, scale: None, target_vmaf: 93.0, encodes: 1, measure: String::new(), report_file: None }]).unwrap();
        let mut o = job().smart;
        (o.target, o.tol_low) = ("vmaf".into(), 0.5);
        assert!(quality_missed(&sum(row(85.0, None)), &o), "klassisch, 85 statt 93");
        assert!(!quality_missed(&sum(row(92.6, None)), &o) && !quality_missed(&sum(row(93.0, Some(91.0))), &o));
        assert!(quality_missed(&sum(row(93.0, Some(80.0))), &o), "schwache Sekunde");
        // SSIMULACRA 2: the tolerances apply in its own points, with AV1 about 2.2 per VMAF point
        let k = smart::Scale { metric: smart::Metric::Ssimu2, target: 60.0, per_vmaf: 2.0 / 0.9 };
        let s2 = |v: f64, w: f64| SmartSummary { metric: "ssimu2", per_vmaf: k.per_vmaf, target_vmaf: 60.0, ..sum(row(v, Some(w))) };
        assert!((k.note(93.0) - 60.0).abs() < 1e-9 && !quality_missed(&s2(60.0, 54.0), &o) && quality_missed(&s2(60.0, 50.0), &o));
        // Calm parts preferred: a fast part may really be weaker, the weighted score counts
        let mut fast = sum(row(89.0, Some(86.0)));
        assert!(quality_missed(&fast, &o));
        fast.scenes[0].steered = Some((93.1, 91.0));
        assert!(!quality_missed(&fast, &o));
        fast.scenes[0].steered = Some((91.0, 90.0));
        assert!(quality_missed(&fast, &o));
        // "Smaller files" aims at the whole film: a piece may be a little weaker, but not much
        let mut film = s2(59.9, 50.0);
        assert!(quality_missed(&film, &o));
        film.scenes[0].allowed = 0.15;
        assert!(!quality_missed(&film, &o));
        film.scenes[0].vmaf = 59.8;
        assert!(quality_missed(&film, &o));
        o.target = "size".into();
        assert!(!quality_missed(&sum(row(85.0, None)), &o), "bei Zielgroesse ist die Qualitaet keine Vorgabe");
    }

    #[test]
    fn no_good_marks_without_a_check() {
        let Some((tools, d, src)) = clip("pruefung") else { return };
        let info = ff::probe(&tools, None, &src).unwrap();
        let (ctx, j) = (Ctx::default(), job());
        let env = Env { tools: &tools, ctx: &ctx, job: &j, info: &info, src: src.clone(), audio_src: src.clone() };
        let all = [Cut { seg: None, len: info.duration, first: true, last: true }];
        assert_eq!(cut_short(&env, &all, &src, 1.0), Ok(None));
        assert!(cut_short(&env, &all, &d.join("fehlt.mkv"), 1.0).is_err());
        ctx.cancel();
        assert!(cut_short(&env, &all, &src, 1.0).is_err());
        std::fs::remove_dir_all(d).unwrap();
    }

    /// For Windows \\localhost\c$ is another drive: renaming to there doesn't work.
    #[test]
    fn replacing_across_drives() {
        let d = temp("laufwerk");
        let text = d.to_string_lossy().into_owned();
        let other = PathBuf::from(format!(r"\\localhost\{}${}", &text[..1], &text[2..]));
        let (orig, new) = (d.join("Film.mp4"), other.join("Film.g2p-neu.mkv"));
        std::fs::write(&orig, "original").unwrap();
        if std::fs::write(&new, "neu").is_err() {
            return; // no administrative share on this computer
        }
        let at = replace_original(&orig, &new, true).unwrap().0;
        assert_eq!(std::fs::read_to_string(&at).unwrap(), "neu");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1, "nur die neue Datei uebrig");
        std::fs::remove_dir_all(d).unwrap();
    }
}
