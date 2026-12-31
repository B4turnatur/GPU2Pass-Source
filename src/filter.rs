// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Picture filters for "simple encode", GIF and joining: builds the ffmpeg filter chains.
//! Order: deinterlace → crop → HDR→SDR → denoise → rotate → flip → size → sharpen → subtitles → speed → fades.

use crate::ff::MediaInfo;
use crate::jobs::VideoOpts;
use serde::{Deserialize, Serialize};

/// Crop in pixels of the source picture as it is shown upright.
#[derive(Clone, Copy, Deserialize, Serialize, Debug, PartialEq)]
pub struct Crop {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Crop {
    /// Moved to even values and into the picture; None = the whole picture stays.
    pub fn fit(&self, (iw, ih): (u32, u32)) -> Option<(u32, u32, u32, u32)> {
        let even = |v: f64, max: u32| ((v.max(0.0) / 2.0).round() as u32 * 2).min(max & !1);
        let (x, y) = (even(self.x, iw.saturating_sub(2)), even(self.y, ih.saturating_sub(2)));
        let (w, h) = (even(self.w, iw - x), even(self.h, ih - y));
        if w < 2 || h < 2 || (x == 0 && y == 0 && w >= iw & !1 && h >= ih & !1) {
            return None;
        }
        Some((x, y, w, h))
    }
}

/// A piece of the source that is to be encoded.
#[derive(Clone, Copy)]
pub struct Cut {
    pub seg: Option<(f64, f64)>,
    /// Length in the source (seconds, 0 = unknown)
    pub len: f64,
    /// Start or end of the finished file (only there it fades in and out)
    pub first: bool,
    pub last: bool,
}

pub fn speed_of(v: &VideoOpts) -> f64 {
    if v.speed.is_finite() && v.speed > 0.0 { v.speed.clamp(0.25, 4.0) } else { 1.0 }
}

/// Is the speed really changed?
pub fn has_speed(v: &VideoOpts) -> bool {
    (speed_of(v) - 1.0).abs() > 0.001
}

/// HDR should become SDR: requested, or because H.264 only gets 8 bit here (HDR would look washed out).
pub fn wants_sdr(v: &VideoOpts, i: &MediaInfo) -> bool {
    !i.hdr.is_empty() && (v.tonemap || v.codec == "h264")
}

/// Ten bit in the result?
pub fn deep_out(v: &VideoOpts, i: &MediaInfo) -> bool {
    v.codec != "h264" && (v.ten_bit || (i.deep() && !wants_sdr(v, i)))
}

/// true = the frames have to go through main memory (the card doesn't have the filter that is needed).
pub fn needs_cpu(v: &VideoOpts, i: &MediaInfo) -> bool {
    let plain = matches!(i.pix_fmt.as_str(), "yuv420p" | "yuvj420p" | "nv12" | "yuv420p10le" | "p010le");
    !plain
        || i.width % 2 + i.height % 2 > 0
        || v.crop.and_then(|c| c.fit(i.upright())).is_some()
        || v.rotate % 360 != 0
        || !v.flip.is_empty()
        || has_speed(v)
        || v.fade_in > 0.0
        || v.fade_out > 0.0
        || v.denoise > 0
        || v.sharpen > 0
        || v.deinterlace
        || v.burn_subs.is_some()
        || wants_sdr(v, i)
}

/// Frame rate of the result, and whether frames have to be dropped for it.
pub fn out_fps(v: &VideoOpts, i: &MediaInfo) -> (f64, bool) {
    let natural = if speed_of(v) < 1.0 { i.fps * speed_of(v) } else { i.fps }; // faster: the rate of the source stays
    if v.fps > 0.0 && v.fps < natural - 0.01 { (v.fps, true) } else { (natural, false) }
}

/// Picture dimensions after cropping, rotating and scaling down, as `filter::cpu_chain` produces them.
pub fn output_dims(v: &VideoOpts, i: &MediaInfo) -> (u32, u32) {
    let (w, h) = i.upright();
    let (mut w, mut h) = v.crop.and_then(|c| c.fit((w, h))).map_or((w & !1, h & !1), |c| (c.2, c.3));
    if v.rotate % 180 == 90 {
        (w, h) = (h, w);
    }
    if v.scale_h > 0 && v.scale_h < h {
        let z = (v.scale_h & !1).max(2);
        w = ((z as f64 * w as f64 / (h as f64 * 2.0)).round() as u32 * 2).max(2);
        h = z;
    }
    (w, h)
}

/// Filters for the path where all frames stay on the card.
pub fn gpu_chain(v: &VideoOpts, i: &MediaInfo) -> Option<String> {
    let mut o: Vec<String> = Vec::new();
    if v.scale_h > 0 && v.scale_h < i.upright().1 {
        let h = (v.scale_h & !1).max(2);
        // Without a setting scale_cuda uses a soft bicubic: 7 to 9 VMAF points worse than Lanczos. The path through the processor (`cpu_chain`) and
        // Turbo use it, too.
        o.push(format!("{}:interp_algo=lanczos", if i.rotation % 180 == 90 { format!("{h}:-2") } else { format!("-2:{h}") }));
    }
    if i.deep() && !deep_out(v, i) {
        o.push("format=yuv420p".into());
    }
    let mut f = Vec::new();
    if let (fps, true) = out_fps(v, i) {
        f.push(format!("fps={fps}")); // with -r the picture lagged behind by up to 0.13 s at a variable rate
    }
    if !o.is_empty() {
        f.push(format!("scale_cuda={}", o.join(":")));
    }
    (!f.is_empty()).then(|| f.join(","))
}

/// Files in the working folder of the job (ffmpeg runs there, so no paths have to be escaped).
pub const LUT_FILE: &str = "sdr.cube";
pub const SUB_FILE: &str = "untertitel.mkv";
pub const DEINTERLACE: &str = "bwdif=mode=send_frame:deint=all";

/// Filter chain in main memory. `image_sub` = track of picture subtitles that gets overlaid (needs -filter_complex).
/// Result: (chain before the overlay, chain after it).
pub fn cpu_chain(v: &VideoOpts, i: &MediaInfo, cut: &Cut, text_sub: bool) -> (Vec<String>, Vec<String>) {
    let (mut pre, mut o) = (Vec::new(), Vec::new());
    if v.deinterlace {
        pre.push(DEINTERLACE.to_string());
    }
    let (mut w, mut h) = i.upright();
    if let Some((x, y, cw, ch)) = v.crop.and_then(|c| c.fit((w, h))) {
        o.push(format!("crop={cw}:{ch}:{x}:{y}"));
        (w, h) = (cw, ch);
    } else if w % 2 + h % 2 > 0 {
        (w, h) = (w & !1, h & !1);
        o.push(format!("crop={w}:{h}:0:0"));
    }
    if wants_sdr(v, i) {
        o.push(sdr_chain());
    }
    if v.denoise > 0 {
        o.push(format!("hqdn3d={}", ["2:1.5:3:3", "4:3:6:4.5", "8:6:9:7"][v.denoise.min(3) as usize - 1]));
    }
    match v.rotate % 360 {
        90 => o.push("transpose=clock".into()),
        180 => o.push("hflip,vflip".into()),
        270 => o.push("transpose=cclock".into()),
        _ => {}
    }
    if v.rotate % 180 == 90 {
        (w, h) = (h, w);
    }
    let _ = w;
    match v.flip.as_str() {
        "h" => o.push("hflip".into()),
        "v" => o.push("vflip".into()),
        _ => {}
    }
    if v.scale_h > 0 && v.scale_h < h {
        o.push(format!("scale=-2:{}:flags=lanczos", (v.scale_h & !1).max(2)));
    }
    if v.sharpen > 0 {
        o.push(format!("cas={}", ["0.35", "0.65", "0.8"] /* colourful patterns appear above 0.8 */[v.sharpen.min(3) as usize - 1]));
    }
    if text_sub {
        // The subtitles count from the start of the file, the frames start at 0 again after the seek
        let s = cut.seg.map_or(0.0, |s| s.0);
        o.push(format!("setpts=PTS+{s:.6}/TB,subtitles=f={SUB_FILE}:si=0,setpts=PTS-{s:.6}/TB"));
    }
    if has_speed(v) {
        o.push(format!("setpts=PTS/{}", speed_of(v)));
    }
    match out_fps(v, i) {
        (fps, true) => o.push(format!("fps={fps}")),
        (fps, _) if speed_of(v) > 1.0 && has_speed(v) && fps > 0.0 => o.push(format!("fps={fps}")),
        _ => {}
    }
    let len = cut.len / speed_of(v);
    o.extend(fades(v, cut, len, "fade"));
    o.push(format!("format={}", if deep_out(v, i) { "p010le" } else { "yuv420p" }));
    (pre, o)
}

/// Fade in and out, the same for video ("fade") and audio ("afade").
pub fn fades(v: &VideoOpts, cut: &Cut, len: f64, name: &str) -> Vec<String> {
    let mut o = Vec::new();
    let room = if len > 0.0 { len } else { f64::MAX };
    let fi = if cut.first { v.fade_in.max(0.0).min(room) } else { 0.0 };
    if fi > 0.0 {
        o.push(format!("{name}=t=in:st=0:d={fi:.3}"));
    }
    if cut.last && v.fade_out > 0.0 && len > 0.0 {
        let d = v.fade_out.min(len);
        o.push(format!("{name}=t=out:st={:.3}:d={d:.3}", len - d));
    }
    o
}

/// Audio speed without changing the pitch (atempo does 0.5 to 2 cleanly per step).
pub fn atempo(speed: f64) -> Vec<String> {
    let mut o = Vec::new();
    let mut s = speed;
    while s > 2.0 + 1e-9 {
        o.push("atempo=2".to_string());
        s /= 2.0;
    }
    while s < 0.5 - 1e-9 {
        o.push("atempo=0.5".to_string());
        s /= 0.5;
    }
    if (s - 1.0).abs() > 1e-6 {
        o.push(format!("atempo={s:.6}"));
    }
    o
}

// --------------------------------------------------------------------------- HDR → SDR

/// With our own colour table: our ffmpeg lacks zscale, and `scale` alone distorts the colours.
pub fn sdr_chain() -> String {
    format!(
        "scale=in_color_matrix=bt2020:out_range=pc,format=gbrp10le,lut3d=file={LUT_FILE}:interp=tetrahedral,\
         scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,\
         setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709,\
         sidedata=mode=delete:type=MASTERING_DISPLAY_METADATA,sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL"
    )
}

/// Colour table (.cube): BT.2020 with PQ or HLG → BT.709 with gamma 2.4.
/// White (203 cd/m²) lands just below the brightest value, everything up to 1000 cd/m² is softly squeezed in above it.
pub fn sdr_lut(hlg: bool) -> String {
    sdr_lut_with(hlg, &Conversion::default())
}

/// Settings of the conversion.
pub struct Conversion {
    /// Brightness as a factor on the light
    pub brightness: f64,
    /// The brightest spot that still keeps detail is this bright (cd/m²)
    pub peak: f64,
    /// Saturation, 1 = unchanged
    pub saturation: f64,
}

impl Default for Conversion {
    fn default() -> Self {
        Conversion { brightness: 1.0, peak: 1000.0, saturation: 1.0 }
    }
}

pub fn sdr_lut_with(hlg: bool, u: &Conversion) -> String {
    const N: usize = 33;
    let mut s = String::with_capacity(N * N * N * 27);
    s += &format!("LUT_3D_SIZE {N}\n");
    let at = |k: usize| k as f64 / (N - 1) as f64;
    for b in 0..N {
        for g in 0..N {
            for r in 0..N {
                let c = to_sdr([at(r), at(g), at(b)], hlg, u);
                s += &format!("{:.6} {:.6} {:.6}\n", c[0], c[1], c[2]);
            }
        }
    }
    s
}

fn to_sdr(c: [f64; 3], hlg: bool, u: &Conversion) -> [f64; 3] {
    // Luminance in multiples of white (203 cd/m²)
    let nits = if hlg {
        let lin = c.map(|e| {
            if e <= 0.5 { e * e / 3.0 } else { (((e - 0.55991073) / 0.17883277).exp() + 0.28466892) / 12.0 }
        });
        let y = 0.2627 * lin[0] + 0.678 * lin[1] + 0.0593 * lin[2];
        lin.map(|l| 1000.0 * y.max(1e-9).powf(0.2) * l) // display with 1000 cd/m²
    } else {
        c.map(|e| {
            let p = e.max(0.0).powf(1.0 / 78.84375);
            10000.0 * ((p - 0.8359375).max(0.0) / (18.8515625 - 18.6875 * p)).powf(1.0 / 0.1593017578125)
        })
    };
    let mut lin = nits.map(|n| n / 203.0 * u.brightness);
    if u.saturation != 1.0 {
        let y = 0.2627 * lin[0] + 0.678 * lin[1] + 0.0593 * lin[2];
        lin = lin.map(|l| (y + (l - y) * u.saturation).max(0.0));
    }
    // soft knee on the brightest of the three colour values, so that the hue stays the same
    const KNEE: f64 = 0.75;
    let peak = (u.peak / 203.0 * u.brightness).max(1.05);
    let m = lin.iter().copied().fold(0.0, f64::max);
    let gain = if m <= KNEE {
        1.0
    } else {
        let (t, top) = ((m.min(peak) - KNEE) / (1.0 - KNEE), (peak - KNEE) / (1.0 - KNEE));
        (KNEE + (1.0 - KNEE) * t * (1.0 + t / (top * top)) / (1.0 + t)) / m
    };
    let l = lin.map(|v| v * gain);
    [
        1.660491 * l[0] - 0.587641 * l[1] - 0.072850 * l[2],
        -0.124550 * l[0] + 1.132900 * l[1] - 0.008349 * l[2],
        -0.018151 * l[0] - 0.100579 * l[1] + 1.118730 * l[2],
    ]
    .map(|v| v.clamp(0.0, 1.0).powf(1.0 / 2.4))
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn video(extra: &str) -> VideoOpts {
        let base = r#"{"codec":"av1","preset":"p1","tune":"hq","ten_bit":false,"rc":"cq","cq":30,"bitrate_k":4000,"multipass":false,"scale_h":0,"fps":0"#;
        serde_json::from_str(&format!("{base}{extra}}}")).unwrap()
    }
    fn info(w: u32, h: u32) -> MediaInfo {
        MediaInfo { width: w, height: h, fps: 30.0, pix_fmt: "yuv420p".into(), ..Default::default() }
    }
    const ALL: Cut = Cut { seg: None, len: 10.0, first: true, last: true };

    #[test]
    fn old_job_needs_no_filter() {
        let v = video("");
        assert!(!needs_cpu(&v, &info(1920, 1080)));
        assert_eq!(gpu_chain(&v, &info(1920, 1080)), None);
        assert_eq!(speed_of(&v), 1.0);
    }

    #[test]
    fn crop_is_even_and_stays_inside_the_picture() {
        let c = |x, y, w, h| Crop { x, y, w, h };
        assert_eq!(c(11.0, 7.0, 301.0, 199.0).fit((640, 360)), Some((12, 8, 302, 200)));
        assert_eq!(c(600.0, 300.0, 500.0, 500.0).fit((640, 360)), Some((600, 300, 40, 60)));
        assert_eq!(c(0.0, 0.0, 640.0, 360.0).fit((640, 360)), None);
        assert_eq!(c(0.0, 0.0, 9999.0, 9999.0).fit((853, 479)), None);
        assert_eq!(c(9999.0, 9999.0, 10.0, 10.0).fit((640, 360)), Some((638, 358, 2, 2)));
        assert_eq!(c(0.0, 0.0, 0.0, 0.0).fit((640, 360)), None);
    }

    #[test]
    fn phone_video_is_measured_by_its_displayed_height() {
        let mut i = info(1920, 1080);
        i.rotation = 90;
        let mut v = video("");
        v.scale_h = 1280;
        assert_eq!(gpu_chain(&v, &i).as_deref(), Some("scale_cuda=1280:-2:interp_algo=lanczos")); // stored lying down, shown as 1080x1920
        v.scale_h = 1920;
        assert_eq!(gpu_chain(&v, &i), None);
    }

    #[test]
    fn order_and_fades() {
        let v = video(r#","crop":{"x":0,"y":0,"w":320,"h":360},"rotate":90,"flip":"h","speed":2,"fade_in":1,"fade_out":2,"denoise":1,"sharpen":3,"deinterlace":true"#);
        let (pre, post) = cpu_chain(&v, &info(640, 360), &ALL, false);
        assert_eq!(pre, ["bwdif=mode=send_frame:deint=all"]);
        assert_eq!(
            post.join(","),
            "crop=320:360:0:0,hqdn3d=2:1.5:3:3,transpose=clock,hflip,cas=0.8,setpts=PTS/2,fps=30,fade=t=in:st=0:d=1.000,fade=t=out:st=3.000:d=2.000,format=yuv420p"
        );
        let middle = Cut { first: false, last: false, ..ALL };
        assert!(fades(&v, &middle, 5.0, "fade").is_empty());
        assert_eq!(fades(&v, &ALL, 0.5, "afade"), ["afade=t=in:st=0:d=0.500", "afade=t=out:st=0.000:d=0.500"]);
    }

    #[test]
    fn audio_tempo_in_steps() {
        let product = |s: f64| atempo(s).iter().map(|x| x[7..].parse::<f64>().unwrap()).product::<f64>();
        for s in [0.25, 0.4, 0.5, 0.75, 1.5, 2.0, 3.0, 4.0] {
            assert!((product(s) - s).abs() < 1e-4, "{s}");
            assert!(atempo(s).iter().all(|x| (0.5..=2.0).contains(&x[7..].parse::<f64>().unwrap())));
        }
        assert!(atempo(1.0).is_empty());
    }

    #[test]
    fn hdr_stays_ten_bit_except_with_sdr_or_h264() {
        let mut i = info(1920, 1080);
        (i.pix_fmt, i.hdr, i.trc) = ("yuv420p10le".into(), "hdr10".into(), "smpte2084".into());
        assert!(deep_out(&video(""), &i) && !needs_cpu(&video(""), &i));
        assert!(!deep_out(&video(r#","tonemap":true"#), &i) && needs_cpu(&video(r#","tonemap":true"#), &i));
        let mut h264 = video("");
        h264.codec = "h264".into();
        assert!(wants_sdr(&h264, &i) && !deep_out(&h264, &i));
    }

    #[test]
    fn colour_table_white_black_and_grey() {
        for hlg in [false, true] {
            let black = to_sdr([0.0; 3], hlg, &Conversion::default());
            let white = to_sdr([if hlg { 0.75 } else { 0.5807 }; 3], hlg, &Conversion::default()); // 203 cd/m²
            let peak = to_sdr([if hlg { 1.0 } else { 0.7518 }; 3], hlg, &Conversion::default()); // 1000 cd/m²
            assert!(black.iter().all(|&v| v < 0.01));
            assert!(white.iter().all(|&v| (0.9..0.97).contains(&v)), "{white:?}");
            assert!(peak.iter().all(|&v| v > 0.99), "{peak:?}");
            assert!((white[0] - white[1]).abs() < 0.005 && (white[1] - white[2]).abs() < 0.005); // grey stays grey
        }
        assert_eq!(sdr_lut(false).lines().count(), 33 * 33 * 33 + 1);
    }
}
