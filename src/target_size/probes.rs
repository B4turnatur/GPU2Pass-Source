// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Samples for the target size: which resolution and frame rate really look best for this video and this limit.
//! The table in target_size.rs comes from fast game scenes and chooses far too small for calm videos. So a few short
//! places are encoded in several resolutions, scaled back to full size and compared with the original, all of it on the card.
//! One call of ffmpeg encodes all versions at once, then one call per version measures. If something goes wrong, the table applies.
//! For "Target size" another call saves one picture per version and one of the original from every place.

use super::{job_for, video_k, Plan, Request};
use crate::ff::{self, Ctx, MediaInfo, Tools};
use crate::filter::{self, Cut};
use crate::jobs::{self, Scratch, VideoOpts, QUALITY_CURVE, BASE_ARGS};
use serde_json::{json, Value};
use std::path::Path;

/// Length of a sample in seconds
const SPOT_LEN: f64 = 1.0;
/// The search for the size starts this many levels more cautiously: just below the limit is done, just above it costs a second attempt.
const CAUTION: f64 = 0.6;
/// The encoder roughly uses this much more or less bitrate when a place is more or less difficult than the average.
const ELASTICITY: f64 = 0.8;

/// Where samples are taken, (start, length) in seconds, and how difficult these places are together (1 = like the whole piece).
#[derive(Debug, PartialEq)]
struct Samples {
    places: Vec<(f64, f64)>,
    difficulty: f64,
}

/// Evenly spread places plus the most difficult one. The packet sizes of the source (time, bytes) give away how difficult a place is.
/// Without them all places count as equally difficult. Short pieces are taken as a whole.
fn pick_samples(from: f64, length: f64, packets: &[(f64, f64)]) -> Samples {
    let n = ((length / 8.0).round() as usize).clamp(3, 5);
    if length <= n as f64 * SPOT_LEN * 1.6 {
        return Samples { places: vec![(from, length)], difficulty: 1.0 };
    }
    let mut places: Vec<(f64, f64)> = (0..n).map(|k| (from + length * (k as f64 + 0.5) / n as f64 - SPOT_LEN / 2.0, SPOT_LEN)).collect();
    let bytes = |at: f64, len: f64| jobs::bytes_in(packets, at, len);
    let whole = bytes(from, length) / length;
    if whole <= 0.0 {
        return Samples { places, difficulty: 1.0 };
    }
    let steps = ((length - SPOT_LEN) / 0.25) as usize;
    if let Some(at) = (0..=steps).map(|k| from + k as f64 * 0.25).max_by(|a, b| bytes(*a, SPOT_LEN).total_cmp(&bytes(*b, SPOT_LEN))) {
        places.retain(|o| (o.0 - at).abs() >= SPOT_LEN); // what overlaps makes way for the most difficult place
        places.push((at, SPOT_LEN));
        places.sort_by(|a, b| a.0.total_cmp(&b.0));
    }
    let sampled = places.iter().map(|o| bytes(o.0, o.1)).sum::<f64>() / places.iter().map(|o| o.1).sum::<f64>();
    Samples { places, difficulty: sampled / whole }
}

/// How good a version looks on average and in its weakest second (VMAF).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Quality {
    pub mean: f64,
    pub weak: f64,
    /// Quality level with which the whole piece gets roughly the planned size
    pub level: f64,
}

pub(super) struct Measured {
    /// per plan
    pub values: Vec<Quality>,
    /// per plan: which pictures of the original it belongs to (`o{rate}-…`), they differ between 60 and 30 frames/s
    pub rate: Vec<usize>,
    /// Times in the source of which there are pictures: `o{rate}-{n}.jpg` and `v{plan}-{n}.jpg`, n from 1
    pub spots: Vec<f64>,
    /// per place: (start in the source, length, start in the clip `v{plan}.mp4`)
    pub places: Vec<(f64, f64, f64)>,
}

/// What the filters have to know, without needing a file for it (that keeps it testable).
struct Layout {
    /// per place: filters from the source to the picture in reference size in main memory
    chain: String,
    /// reference size, as stored
    reference: (u32, u32),
    /// different frame rates, the highest first; after that there is one reference file per rate
    rates: Vec<f64>,
    /// per version: size as stored and number of the rate
    versions: Vec<((u32, u32), usize)>,
}

impl Layout {
    fn encode_graph(&self, spots: usize) -> String {
        let mut g = String::new();
        for k in 0..spots {
            g += &format!("[{k}:V:0]{},setpts=PTS-STARTPTS[s{k}];", self.chain);
        }
        (0..spots).for_each(|k| g += &format!("[s{k}]"));
        g += &if spots > 1 { format!("concat=n={spots}:v=1:a=0,split={}", self.rates.len()) } else { format!("split={}", self.rates.len()) };
        (0..self.rates.len()).for_each(|r| g += &format!("[g{r}]"));
        for (r, rate) in self.rates.iter().enumerate() {
            let members: Vec<usize> = (0..self.versions.len()).filter(|&k| self.versions[k].1 == r).collect();
            let fps = if r > 0 { format!("fps={rate},") } else { String::new() };
            g += &format!(";[g{r}]{fps}split={}[b{r}]", members.len() + 1);
            members.iter().for_each(|k| g += &format!("[a{k}]"));
            for k in members {
                let (w, h) = self.versions[k].0;
                g += &if (w, h) == self.reference { format!(";[a{k}]null[c{k}]") } else { format!(";[a{k}]hwupload_cuda,scale_cuda={w}:{h}:interp_algo=lanczos[c{k}]") };
            }
        }
        g
    }

    /// Input 0 is the version, input 1 the original in reference size.
    fn measure(&self, name: &str) -> String {
        let (w, h) = self.reference;
        let norm = "settb=AVTB,setpts=N"; // pair frames by their number, not by time
        format!(
            "[0:v:0]{norm},scale_cuda={w}:{h}:interp_algo=lanczos:format=yuv420p[d];[1:v:0]{norm},scale_cuda={w}:{h}:format=yuv420p[r];\
             [d][r]libvmaf_cuda=log_fmt=json:log_path={name}:model=version=vmaf_v0.6.1:shortest=1[o]"
        )
    }
}

/// VMAF of every version against the original in reference size. `reference` = the plan with the largest resolution allowed and the highest frame
/// rate. `pictures` = folder that comparison pictures go into.
#[allow(clippy::too_many_arguments)]
pub(super) fn measure(tools: &Tools, ctx: &Ctx, i: &MediaInfo, w: &Request, source: &Path, reference: &Plan, plans: &[Plan], pictures: Option<&Path>) -> Result<Measured, String> {
    let folder = Scratch::new()?;
    // Samples are taken at normal speed and without fades: that doesn't change how the picture looks
    let v = VideoOpts { speed: 1.0, fade_in: 0.0, fade_out: 0.0, ..job_for(i, w, reference, source, source)?.video };
    let cpu = filter::needs_cpu(&v, i);
    // On the card the picture stays rotated the way it is stored
    let rotated = !cpu && i.rotation % 180 == 90;
    let as_stored = |(b, h): (u32, u32)| if rotated { (h & !1, b & !1) } else { (b & !1, h & !1) };
    let chain = if cpu {
        if filter::wants_sdr(&v, i) {
            std::fs::write(folder.0.join(filter::LUT_FILE), filter::sdr_lut(i.trc == "arib-std-b67")).map_err(|e| e.to_string())?;
        }
        let (before, after) = filter::cpu_chain(&v, i, &Cut { seg: Some((0.0, SPOT_LEN)), len: SPOT_LEN, first: true, last: true }, false);
        before.into_iter().chain(after).collect::<Vec<_>>().join(",")
    } else {
        let load = if !i.deep() { "hwdownload,format=nv12,format=yuv420p" } else if filter::deep_out(&v, i) { "hwdownload,format=p010le,format=yuv420p" } else { "hwdownload,format=yuv420p" };
        filter::gpu_chain(&v, i).into_iter().chain([load.to_string()]).collect::<Vec<_>>().join(",")
    };
    let mut rates: Vec<f64> = vec![reference.fps];
    plans.iter().for_each(|p| if !rates.contains(&p.fps) { rates.push(p.fps) });
    let layout = Layout {
        chain,
        reference: as_stored(reference.dims),
        versions: plans.iter().map(|p| (as_stored(p.dims), rates.iter().position(|r| *r == p.fps).unwrap_or(0))).collect(),
        rates,
    };
    let Samples { places, difficulty } = pick_samples(w.from, reference.length * w.speed(), &jobs::frame_packets(source));
    let surcharge = difficulty.powf(ELASTICITY).clamp(0.5, 2.0);

    let card = ["-init_hw_device", "cuda=gpu", "-filter_hw_device", "gpu"];
    let mut c = ff::cmd(&tools.ffmpeg);
    c.current_dir(&folder.0).args(BASE_ARGS).args(card);
    for (at, len) in &places {
        c.args(["-hwaccel", "cuda", "-hwaccel_device", "gpu"]);
        if !cpu {
            c.args(["-hwaccel_output_format", "cuda", "-noautorotate"]);
        }
        c.args(["-ss", &format!("{at:.3}"), "-t", &format!("{len:.3}"), "-i"]).arg(source);
    }
    c.args(["-filter_complex", &layout.encode_graph(places.len())]);
    let times = ["-fps_mode", "passthrough", "-enc_time_base", "1:90000"];
    for r in 0..layout.rates.len() {
        c.args(["-map", &format!("[b{r}]"), "-c:v", "h264_nvenc", "-preset", "p1", "-rc", "constqp", "-qp", "10"]).args(times).arg(format!("b{r}.mkv"));
    }
    let levels: Vec<f64> = plans.iter().map(|p| jobs::rough_level(&v.codec, video_k(p) * surcharge * 1000.0 / (p.dims.0 as f64 * p.dims.1 as f64 * p.fps))).collect();
    for (k, p) in plans.iter().enumerate() {
        c.args(["-map", &format!("[c{k}]")]).args(jobs::enc_level(&v, levels[k], video_k(p) * surcharge, p.fps, tools.la_level)).args(times);
        if v.gop_s > 0.0 {
            c.args(["-g", &format!("{:.0}", (v.gop_s * p.fps).round().max(1.0))]);
        }
        c.arg(format!("c{k}.mkv"));
    }
    ff::run(Some(ctx), c)?;

    let logs = measure_all(tools, ctx, &folder.0, &layout)?;

    let spots = match pictures {
        Some(target) => save_pictures(tools, ctx, &folder.0, target, &layout, reference.dims, if cpu { 0 } else { i.rotation }, v.codec == "hevc", &places)?,
        None => Vec::new(),
    };
    let values: Result<Vec<Quality>, String> = plans
        .iter()
        .enumerate()
        .map(|(k, p)| {
            let file = folder.0.join(format!("c{k}.mkv"));
            let bytes = match crate::frame_index::read(&file) {
                Some(mut l) => {
                    l.sort_by(|a, b| a.pts.total_cmp(&b.pts));
                    without_cuts(&l.iter().map(|p| p.size as f64).collect::<Vec<_>>(), places.len(), p.fps, v.gop_s)
                }
                None => file.metadata().map_err(|e| e.to_string())?.len() as f64,
            };
            quality_from_log(&logs[k], bytes, p, surcharge, (&v.codec, levels[k])).ok_or_else(|| format!("Probe {} ohne brauchbare Werte", k + 1))
        })
        .collect();
    let mut in_clip = 0.0;
    let places = places.iter().map(|(at, len)| { in_clip += len; (*at, *len, in_clip - len) }).collect();
    Ok(Measured { places, values: values?, rate: layout.versions.iter().map(|f| f.1).collect(), spots })
}

/// Every version is measured by an ffmpeg of its own, several of them at once. Two measurements in ONE program disturb each other: then single values
/// are missing or wrong, in some builds of ffmpeg up to every tenth frame. What still has gaps gets another turn on its own.
fn measure_all(tools: &Tools, ctx: &Ctx, folder: &Path, layout: &Layout) -> Result<Vec<String>, String> {
    let one = |k: usize| -> Result<String, String> {
        let name = format!("v{k}.json");
        let mut c = ff::cmd(&tools.ffmpeg);
        c.current_dir(folder).args(BASE_ARGS).args(["-init_hw_device", "cuda=gpu", "-filter_hw_device", "gpu"]);
        for file in [format!("c{k}.mkv"), format!("b{}.mkv", layout.versions[k].1)] {
            c.args(["-hwaccel", "cuda", "-hwaccel_device", "gpu", "-hwaccel_output_format", "cuda", "-i", &file]);
        }
        c.args(["-filter_complex", &layout.measure(&name), "-map", "[o]", "-f", "null", "-"]);
        ff::run(Some(ctx), c)?;
        std::fs::read_to_string(folder.join(name)).map_err(|e| e.to_string())
    };
    // With 4K or little free graphics memory rather two
    let in_parallel = if layout.reference.0.max(layout.reference.1) <= 2560 && crate::gpu::card_memory().is_some_and(|(free, _)| free >= 4.0) { 5 } else { 2 };
    let all: Vec<usize> = (0..layout.versions.len()).collect();
    let mut out = Vec::with_capacity(all.len());
    for group in all.chunks(in_parallel) {
        let first: Vec<Result<String, String>> = std::thread::scope(|s| {
            let l: Vec<_> = group.iter().map(|&k| s.spawn(move || one(k))).collect();
            l.into_iter().map(|t| t.join().unwrap_or_else(|_| Err("Messung abgebrochen".into()))).collect()
        });
        for (&k, r) in group.iter().zip(first) {
            out.push(match r {
                Ok(t) if gaps(&t) == 0 => t,
                _ if ctx.cancelled() => return Err(ff::CANCELLED.into()),
                _ => one(k)?,
            });
        }
    }
    Ok(out)
}

/// This many frames in the measurement log have no value.
fn gaps(log: &str) -> usize {
    let d: Value = serde_json::from_str(log).unwrap_or_default();
    d["frames"].as_array().map_or(usize::MAX, |l| l.iter().filter(|b| b["metrics"]["vmaf"].as_f64().is_none()).count())
}

/// Times in the source and where they are in the sample (0 to 1). One picture per place; if the sample is a single piece, three from it.
fn picture_spots(places: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let whole: f64 = places.iter().map(|o| o.1).sum();
    if let [(at, len)] = places {
        return [0.2, 0.5, 0.8].iter().map(|x| (at + len * x, *x)).collect();
    }
    let mut before = 0.0;
    places.iter().map(|(at, len)| {
        let x = (at + len / 2.0, (before + len / 2.0) / whole);
        before += len;
        x
    }).collect()
}

/// Saves the comparison pictures to `target`, all in the same size and upright. Returns the times in the source.
#[allow(clippy::too_many_arguments)]
fn save_pictures(tools: &Tools, ctx: &Ctx, folder: &Path, target: &Path, layout: &Layout, (b, h): (u32, u32), rotation: u32, hevc: bool, places: &[(f64, f64)]) -> Result<Vec<f64>, String> {
    let spots = picture_spots(places);
    let turn_filter = match rotation % 360 { 90 => "transpose=clock,", 180 => "hflip,vflip,", 270 => "transpose=cclock,", _ => "" };
    let mut c = ff::cmd(&tools.ffmpeg);
    c.current_dir(folder).args(BASE_ARGS);
    let mut sources: Vec<(String, String)> = Vec::new();
    (0..layout.rates.len()).filter(|r| layout.versions.iter().any(|f| f.1 == *r)).for_each(|r| sources.push((format!("b{r}.mkv"), format!("o{r}"))));
    (0..layout.versions.len()).for_each(|k| sources.push((format!("c{k}.mkv"), format!("v{k}"))));
    for (file, _) in &sources {
        c.args(["-hwaccel", "cuda", "-noautorotate", "-i", file]);
    }
    for (n, (file, name)) in sources.iter().enumerate() {
        // By the share of the frames that really exist: that way original and version match even with a variable frame rate
        let count = crate::frame_index::read(&folder.join(file)).map_or(0, |l| l.len());
        if count < spots.len() {
            return Err(format!("{file} hat zu wenige Bilder"));
        }
        let choice: Vec<String> = spots.iter().map(|s| format!("eq(n,{})", ((s.1 * count as f64) as usize).min(count - 1))).collect();
        c.args(["-map", &format!("{n}:v:0"), "-vf", &format!("select='{}',{turn_filter}scale={b}:{h}:flags=lanczos:in_color_matrix=bt709:out_color_matrix=bt601:out_range=pc,format=yuvj420p", choice.join("+"))]);
        c.args(["-fps_mode", "passthrough", "-q:v", "3"]).arg(target.join(format!("{name}-%d.jpg")));
    }
    ff::run(Some(ctx), c)?;
    // The same samples for playing: whether 60 or 30 frames look better can only be seen in motion
    let mut c = ff::cmd(&tools.ffmpeg);
    c.current_dir(folder).args(BASE_ARGS);
    for k in 0..layout.versions.len() {
        if rotation % 360 != 0 {
            c.args(["-display_rotation:v:0", &format!("-{}", rotation % 360)]);
        }
        c.args(["-i", &format!("c{k}.mkv")]);
    }
    for k in 0..layout.versions.len() {
        c.args(["-map", &format!("{k}:v:0"), "-c", "copy", "-movflags", "+faststart"]);
        if hevc {
            c.args(["-tag:v", "hvc1"]);
        }
        c.arg(target.join(format!("v{k}.mp4")));
    }
    ff::run(Some(ctx), c)?;
    Ok(spots.iter().map(|s| s.0).collect())
}

/// The finished video frame by frame against the source: VMAF on average, in the weakest second and per second (for the curve).
/// Only without changes to picture and speed, otherwise there is nothing to compare with.
pub(super) fn measure_result(tools: &Tools, ctx: &Ctx, i: &MediaInfo, w: &Request, source: &Path, result: &Path) -> Result<Value, String> {
    if !tools.vmaf_cuda {
        return Err("Dieses ffmpeg kann nicht auf der Grafikkarte messen.".into());
    }
    let e = ff::probe(tools, Some(ctx), result)?;
    let ((b, h), (rw, rh)) = (i.upright(), e.upright());
    let folder = Scratch::new()?;
    // Compared in the size of the source, at most as large as the result or 1080p: nobody would see more
    let short = b.min(h).min(rw.min(rh).max(1080));
    let factor = short as f64 / b.min(h) as f64;
    let (b, h) = (super::even(b as f64 * factor), super::even(h as f64 * factor));
    let (b, h) = if i.rotation % 180 == 90 { (h, b) } else { (b, h) };
    let (from, until) = w.range(i.duration).unwrap_or((0.0, i.duration));
    let mut c = ff::cmd(&tools.ffmpeg);
    c.current_dir(&folder.0).args(BASE_ARGS).args(["-init_hw_device", "cuda=gpu", "-filter_hw_device", "gpu"]);
    let card = ["-hwaccel", "cuda", "-hwaccel_device", "gpu", "-hwaccel_output_format", "cuda", "-noautorotate"];
    c.args(card).args(["-ss", &format!("{from:.6}"), "-t", &format!("{:.6}", until - from), "-i"]).arg(source);
    c.args(card).arg("-i").arg(result);
    let rate = if e.fps < i.fps - 0.5 { format!("fps={},", e.fps) } else { String::new() };
    let norm = "settb=AVTB,setpts=N";
    c.args(["-filter_complex", &format!(
        "[0:V:0]{rate}{norm},scale_cuda={b}:{h}:interp_algo=lanczos:format=yuv420p[r];[1:V:0]{norm},scale_cuda={b}:{h}:interp_algo=lanczos:format=yuv420p[d];[d][r]libvmaf_cuda=log_fmt=json:log_path=v.json:model=version=vmaf_v0.6.1:shortest=1[o]"
    ), "-map", "[o]", "-f", "null", "-"]);
    ff::run(Some(ctx), c)?;
    let text = std::fs::read_to_string(folder.0.join("v.json")).map_err(|e| e.to_string())?;
    let d: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let values: Vec<f64> = d["frames"].as_array().map(|l| l.iter().filter_map(|b| b["metrics"]["vmaf"].as_f64()).collect()).unwrap_or_default();
    if values.is_empty() {
        return Err("Die Messung ergab keine Werte.".into());
    }
    let per = (e.fps.round() as usize).clamp(1, values.len());
    let seconds: Vec<f64> = values.chunks(per).filter(|s| s.len() * 2 >= per || values.len() < per).map(|s| s.iter().sum::<f64>() / s.len() as f64).collect();
    let weak = values.windows(per).step_by((per / 6).max(1)).map(|s| s.iter().sum::<f64>() / s.len() as f64).fold(100.0, f64::min);
    Ok(json!({ "mittel": values.iter().sum::<f64>() / values.len() as f64, "schwach": weak, "bild": values.iter().copied().fold(100.0, f64::min), "bilder": values.len(), "sekunden": seconds, "dauer": per as f64 / e.fps }))
}

/// Bytes of the sample as if it were one single piece. Every place starts with a cut and so with an expensive frame, in the finished video
/// there is only one of those every `gop_s` seconds. `frames` = bytes per frame in display order.
fn without_cuts(frames: &[f64], spots: usize, fps: f64, gop_s: f64) -> f64 {
    let (sum, per) = (frames.iter().sum::<f64>(), frames.len() / spots.max(1));
    if spots < 2 || per < 12 {
        return sum;
    }
    // When joining, the start can shift by a frame or two
    let starts: f64 = (0..spots).map(|k| frames[(k * per).saturating_sub(2)..(k * per + 3).min(frames.len())].iter().copied().fold(0.0, f64::max)).sum();
    let rest = (sum - starts) / (frames.len() - spots) as f64; // an ordinary frame
    let real_cuts = (frames.len() as f64 / fps.max(1.0) / if gop_s > 0.0 { gop_s } else { 8.0 }).min(spots as f64);
    // If the video itself has many cuts, this doesn't add up: deduct 15 percent at most
    (sum - (spots as f64 - real_cuts) * (starts / spots as f64 - rest)).max(0.85 * sum)
}

/// Quality from the measurement log, converted to the size that was planned (`surcharge` = extra for difficult places, `probed_with` = format and
/// level of the sample).
fn quality_from_log(log: &str, bytes: f64, p: &Plan, surcharge: f64, probed_with: (&str, f64)) -> Option<Quality> {
    let d: Value = serde_json::from_str(log).ok()?;
    let frames = d["frames"].as_array()?;
    let values: Vec<f64> = frames.iter().filter_map(|b| b["metrics"]["vmaf"].as_f64()).collect(); // now and then a value is missing
    if values.is_empty() || (values.len() as f64) < 0.98 * frames.len() as f64 || bytes <= 0.0 || p.fps <= 0.0 {
        return None;
    }
    let planned = video_k(p) * surcharge * 125.0 * frames.len() as f64 / p.fps;
    let missing = (planned / bytes).ln().clamp(-1.2, 1.2);
    let average = |v: &[f64]| (QUALITY_CURVE.1 - (QUALITY_CURVE.1 - v.iter().sum::<f64>() / v.len() as f64) * (-QUALITY_CURVE.0 * missing).exp()).clamp(0.0, 100.0);
    let second = (p.fps.round() as usize).clamp(1, values.len());
    let weak = values.windows(second).step_by((second / 6).max(1)).map(average).fold(100.0, f64::min);
    Some(Quality { mean: average(&values), weak, level: probed_with.1 - missing / jobs::per_level(probed_with.0) + CAUTION })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spots_lie_in_the_chosen_piece() {
        assert_eq!(pick_samples(3.0, 4.5, &[]), Samples { places: vec![(3.0, 4.5)], difficulty: 1.0 }, "kurz: alles");
        let film: Vec<(f64, f64)> = (0..240_000).map(|k| (k as f64 / 60.0, if (k / 60) % 37 == 20 { 9e4 } else { 2e4 })).collect();
        for (from, len) in [(0.0, 6.0), (10.0, 20.0), (0.0, 45.0), (100.0, 3600.0)] {
            for p in [&[][..], &film] {
                let s = pick_samples(from, len, p);
                assert!(s.places.len() >= 3 && s.places.len() <= 6, "{s:?}");
                assert!(s.places.iter().all(|(a, l)| *a >= from && a + l <= from + len + 1e-9), "{s:?}");
                assert!(s.places.windows(2).all(|w| w[1].0 >= w[0].0 + w[0].1 - 1e-9), "keine doppelten Bilder: {s:?}");
            }
        }
        let s = pick_samples(0.0, 45.0, &film);
        assert!(s.places.iter().any(|o| o.0 >= 19.0 && o.0 <= 20.5), "die schwerste Stelle ist dabei: {s:?}");
        assert!(s.difficulty > 1.1 && s.difficulty < 2.0, "und macht die Stichprobe schwerer: {s:?}");
    }

    #[test]
    fn pictures_come_from_the_middle_of_each_spot() {
        assert_eq!(picture_spots(&[(10.0, 5.0)]), vec![(11.0, 0.2), (12.5, 0.5), (14.0, 0.8)]);
        assert_eq!(picture_spots(&[(3.0, 1.0), (20.0, 1.0)]), vec![(3.5, 0.25), (20.5, 0.75)]);
    }

    #[test]
    fn filters_use_every_pad_exactly_twice() {
        let layout = Layout {
            chain: "scale_cuda=-2:1080,hwdownload,format=nv12,format=yuv420p".into(),
            reference: (1920, 1080),
            rates: vec![60.0, 30.0],
            versions: vec![((1280, 720), 0), ((1600, 900), 0), ((1920, 1080), 0), ((854, 480), 1), ((1280, 720), 1)],
        };
        for (graph, outputs) in [(layout.encode_graph(4), 7), (layout.encode_graph(1), 7), (layout.measure("v0.json"), 1)] {
            let mut names: Vec<&str> = graph.split('[').skip(1).filter_map(|x| x.split(']').next()).filter(|n| !n.contains(':')).collect();
            names.sort_unstable();
            let mut open = 0;
            for n in names.chunk_by(|a, b| a == b) {
                assert!(n.len() <= 2, "{} kommt {}-mal vor: {graph}", n[0], n.len());
                open += usize::from(n.len() == 1);
            }
            assert_eq!(open, outputs, "Ausgänge: {graph}");
        }
        assert!(layout.encode_graph(4).contains("concat=n=4:v=1:a=0,split=2[g0][g1];[g0]split=4[b0][a0][a1][a2];"));
        assert!(layout.encode_graph(1).contains("[s0]split=2[g0][g1]") && layout.encode_graph(1).contains("[g1]fps=30,split=3[b1][a3][a4]"));
        assert!(layout.encode_graph(1).contains("[a2]null[c2]"), "volle Größe wird nicht skaliert");
    }

    #[test]
    fn gaps_in_the_log_are_counted() {
        let p = |values: &[&str]| format!("{{\"frames\":[{}]}}", values.iter().map(|v| format!("{{\"metrics\":{{\"vmaf\":{v}}}}}")).collect::<Vec<_>>().join(","));
        assert_eq!((gaps(&p(&["90.1", "88"])), gaps(&p(&["90.1", "null", "88"]))), (0, 1));
        assert_eq!((gaps("kaputt"), gaps("{}")), (usize::MAX, usize::MAX), "gar kein Protokoll: noch einmal");
    }

    #[test]
    fn cuts_of_the_probe_do_not_count() {
        let probe: Vec<f64> = (0..300).map(|k| if k % 60 == 0 { 20_000.0 } else { 2_000.0 }).collect();
        // five seconds from five places: in the finished video there would only be one expensive frame in that time
        assert!((without_cuts(&probe, 5, 60.0, 5.0) - (300.0 * 2_000.0 + 18_000.0)).abs() < 1.0);
        assert_eq!(without_cuts(&probe, 1, 60.0, 5.0), probe.iter().sum::<f64>(), "am Stück ist nichts abzuziehen");
        let shifted: Vec<f64> = (0..300).map(|k| if k % 60 == 1 { 20_000.0 } else { 2_000.0 }).collect();
        assert!((without_cuts(&shifted, 5, 60.0, 5.0) - 618_000.0).abs() < 1.0);
        let many_cuts: Vec<f64> = (0..300).map(|k| if k % 60 == 0 { 900_000.0 } else { 2_000.0 }).collect();
        assert!((without_cuts(&many_cuts, 5, 60.0, 5.0) / many_cuts.iter().sum::<f64>() - 0.85).abs() < 1e-9);
        assert_eq!(without_cuts(&[5.0; 300], 5, 60.0, 5.0), 1500.0);
    }

    #[test]
    fn value_evens_out_the_bitrate() {
        let i = MediaInfo { path: "a.mp4".into(), width: 1920, height: 1080, fps: 30.0, duration: 60.0, size: 200_000_000, bitrate: 25e6, codec: "h264".into(), pix_fmt: "yuv420p".into(), ..Default::default() };
        let p = super::super::best_plan(&i, &Request { mb: 10.0, ..Default::default() }, 60.0, 0).unwrap();
        let text = |n: usize, v: &str| format!("{{\"frames\":[{}]}}", vec![format!("{{\"metrics\":{{\"vmaf\":{v}}}}}"); n].join(","));
        let exact = video_k(&p) * 125.0 * 90.0 / p.fps;
        let probed_with = ("h264", 30.0);
        let w = |v: &str, bytes: f64, surcharge: f64| quality_from_log(&text(90, v), bytes, &p, surcharge, probed_with);
        let g = w("80", exact, 1.0).unwrap();
        assert!((g.mean - 80.0).abs() < 1e-6 && (g.weak - 80.0).abs() < 1e-6 && (g.level - 30.0 - CAUTION).abs() < 1e-6, "{g:?}");
        assert!((w("80", exact * 1.3, 1.3).unwrap().mean - 80.0).abs() < 1e-6, "schwere Stellen dürfen mehr brauchen");
        let g = w("80", exact * 0.5, 1.0).unwrap();
        assert!(g.mean > 86.0 && g.mean < 92.0 && g.level < 25.5 && g.level > 22.5, "nur halb so groß: da geht noch was, {g:?}");
        assert!(w("50", exact * 2.0, 1.0).unwrap().mean < 25.0 && w("99", exact * 0.1, 1.0).unwrap().mean <= 100.0);
        assert_eq!(w("null", exact, 1.0), None);
        assert_eq!(quality_from_log("kaputt", exact, &p, 1.0, probed_with), None);
        let half = format!("{{\"frames\":[{}]}}", (0..90).map(|k| format!("{{\"metrics\":{{\"vmaf\":{}}}}}", if k < 45 { 90 } else { 60 })).collect::<Vec<_>>().join(","));
        let g = quality_from_log(&half, exact, &p, 1.0, probed_with).unwrap();
        assert!((g.mean - 75.0).abs() < 1e-6 && (g.weak - 60.0).abs() < 1e-6, "{g:?}");
    }
}
