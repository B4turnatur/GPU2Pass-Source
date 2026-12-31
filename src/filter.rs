// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Bildfilter fuer "Einfach encoden", GIF und Zusammenfuegen: baut die ffmpeg-Filterketten.
//! Reihenfolge: Halbbilder → Zuschnitt → HDR→SDR → Rauschen → Drehen → Spiegeln → Groesse → Schaerfen → Untertitel → Tempo → Blenden.

use crate::ff::MediaInfo;
use crate::jobs::VideoOpts;
use serde::{Deserialize, Serialize};

/// Ausschnitt in Pixeln des aufrecht angezeigten Quellbildes.
#[derive(Clone, Copy, Deserialize, Serialize, Debug, PartialEq)]
pub struct Crop {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Crop {
    /// Auf gerade Werte und ins Bild gerueckt; None = es bleibt das ganze Bild.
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

/// Ein zu encodendes Stueck der Quelle.
#[derive(Clone, Copy)]
pub struct Cut {
    pub seg: Option<(f64, f64)>,
    /// Laenge in der Quelle (Sekunden, 0 = unbekannt)
    pub len: f64,
    /// Anfang bzw. Ende der fertigen Datei (nur dort wird ein- und ausgeblendet)
    pub first: bool,
    pub last: bool,
}

pub fn speed_of(v: &VideoOpts) -> f64 {
    if v.speed.is_finite() && v.speed > 0.0 { v.speed.clamp(0.25, 4.0) } else { 1.0 }
}

/// Tempo wird wirklich veraendert?
pub fn has_speed(v: &VideoOpts) -> bool {
    (speed_of(v) - 1.0).abs() > 0.001
}

/// HDR soll zu SDR werden: gewuenscht, oder weil H.264 hier nur 8 Bit bekommt (HDR saehe dort flau aus).
pub fn wants_sdr(v: &VideoOpts, i: &MediaInfo) -> bool {
    !i.hdr.is_empty() && (v.tonemap || v.codec == "h264")
}

/// Zehn Bit im Ergebnis?
pub fn deep_out(v: &VideoOpts, i: &MediaInfo) -> bool {
    v.codec != "h264" && (v.ten_bit || (i.deep() && !wants_sdr(v, i)))
}

/// true = die Bilder muessen durch den Arbeitsspeicher (auf der Karte gibt es den noetigen Filter nicht).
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

/// Bildrate des Ergebnisses und ob dafuer Bilder weggelassen werden muessen.
pub fn out_fps(v: &VideoOpts, i: &MediaInfo) -> (f64, bool) {
    let natural = if speed_of(v) < 1.0 { i.fps * speed_of(v) } else { i.fps }; // schneller: Rate der Quelle bleibt
    if v.fps > 0.0 && v.fps < natural - 0.01 { (v.fps, true) } else { (natural, false) }
}

/// Bildmasse nach Zuschnitt, Drehen und Verkleinern - wie `filter::cpu_chain` sie erzeugt.
pub fn ausgabemass(v: &VideoOpts, i: &MediaInfo) -> (u32, u32) {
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

/// Filter fuer den Weg, bei dem alle Bilder auf der Karte bleiben.
pub fn gpu_chain(v: &VideoOpts, i: &MediaInfo) -> Option<String> {
    let mut o: Vec<String> = Vec::new();
    if v.scale_h > 0 && v.scale_h < i.upright().1 {
        let h = (v.scale_h & !1).max(2);
        // Ohne Angabe nimmt scale_cuda ein weiches Bikubisch: 7 bis 9 VMAF-Punkte schlechter als Lanczos. Der Weg über den Prozessor
        // (`cpu_chain`) und der Turbo nehmen es auch.
        o.push(format!("{}:interp_algo=lanczos", if i.rotation % 180 == 90 { format!("{h}:-2") } else { format!("-2:{h}") }));
    }
    if i.deep() && !deep_out(v, i) {
        o.push("format=yuv420p".into());
    }
    let mut f = Vec::new();
    if let (fps, true) = out_fps(v, i) {
        f.push(format!("fps={fps}")); // -r liess das Bild bei schwankender Rate bis zu 0,13 s nachlaufen
    }
    if !o.is_empty() {
        f.push(format!("scale_cuda={}", o.join(":")));
    }
    (!f.is_empty()).then(|| f.join(","))
}

/// Dateien, die im Arbeitsordner des Auftrags liegen (ffmpeg laeuft dort, so muessen keine Pfade maskiert werden).
pub const LUT_FILE: &str = "sdr.cube";
pub const SUB_FILE: &str = "untertitel.mkv";
pub const DEINTERLACE: &str = "bwdif=mode=send_frame:deint=all";

/// Filterkette im Arbeitsspeicher. `image_sub` = Bild-Untertitelspur, die eingeblendet wird (braucht -filter_complex).
/// Ergebnis: (Kette vor dem Einblenden, Kette danach).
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
        o.push(format!("cas={}", ["0.35", "0.65", "0.8"] /* ueber 0.8 entstehen bunte Muster */[v.sharpen.min(3) as usize - 1]));
    }
    if text_sub {
        // Die Untertitel zaehlen ab Dateianfang, die Bilder nach dem Sprung wieder ab 0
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

/// Ein- und Ausblenden, fuer Bild ("fade") und Ton ("afade") gleich.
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

/// Tempo des Tons ohne andere Tonhoehe (atempo kann je Stufe 0,5 bis 2 sauber).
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

/// Ueber eine eigene Farbtabelle: dem eigenen ffmpeg fehlt zscale, und `scale` allein verfaelscht die Farben.
pub fn sdr_chain() -> String {
    format!(
        "scale=in_color_matrix=bt2020:out_range=pc,format=gbrp10le,lut3d=file={LUT_FILE}:interp=tetrahedral,\
         scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,\
         setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709,\
         sidedata=mode=delete:type=MASTERING_DISPLAY_METADATA,sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL"
    )
}

/// Farbtabelle (.cube): BT.2020 mit PQ oder HLG → BT.709 mit Gamma 2,4.
/// Weiss (203 cd/m²) landet knapp unter dem hellsten Wert, alles bis 1000 cd/m² wird weich darueber zusammengeschoben.
pub fn sdr_lut(hlg: bool) -> String {
    sdr_lut_mit(hlg, &Umrechnung::default())
}

/// Regler der Umrechnung.
pub struct Umrechnung {
    /// Helligkeit als Faktor auf das Licht
    pub hell: f64,
    /// So hell (cd/m²) ist die hellste Stelle, die noch Zeichnung behaelt
    pub spitze: f64,
    /// Farbkraft, 1 = unveraendert
    pub farbe: f64,
}

impl Default for Umrechnung {
    fn default() -> Self {
        Umrechnung { hell: 1.0, spitze: 1000.0, farbe: 1.0 }
    }
}

pub fn sdr_lut_mit(hlg: bool, u: &Umrechnung) -> String {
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

fn to_sdr(c: [f64; 3], hlg: bool, u: &Umrechnung) -> [f64; 3] {
    // Lichtstaerke in Vielfachen von Weiss (203 cd/m²)
    let nits = if hlg {
        let lin = c.map(|e| {
            if e <= 0.5 { e * e / 3.0 } else { (((e - 0.55991073) / 0.17883277).exp() + 0.28466892) / 12.0 }
        });
        let y = 0.2627 * lin[0] + 0.678 * lin[1] + 0.0593 * lin[2];
        lin.map(|l| 1000.0 * y.max(1e-9).powf(0.2) * l) // Bildschirm mit 1000 cd/m²
    } else {
        c.map(|e| {
            let p = e.max(0.0).powf(1.0 / 78.84375);
            10000.0 * ((p - 0.8359375).max(0.0) / (18.8515625 - 18.6875 * p)).powf(1.0 / 0.1593017578125)
        })
    };
    let mut lin = nits.map(|n| n / 203.0 * u.hell);
    if u.farbe != 1.0 {
        let y = 0.2627 * lin[0] + 0.678 * lin[1] + 0.0593 * lin[2];
        lin = lin.map(|l| (y + (l - y) * u.farbe).max(0.0));
    }
    // weiches Knie auf den hellsten der drei Farbwerte, damit der Farbton gleich bleibt
    const KNEE: f64 = 0.75;
    let peak = (u.spitze / 203.0 * u.hell).max(1.05);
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
    fn alter_auftrag_braucht_keinen_filter() {
        let v = video("");
        assert!(!needs_cpu(&v, &info(1920, 1080)));
        assert_eq!(gpu_chain(&v, &info(1920, 1080)), None);
        assert_eq!(speed_of(&v), 1.0);
    }

    #[test]
    fn zuschnitt_ist_gerade_und_bleibt_im_bild() {
        let c = |x, y, w, h| Crop { x, y, w, h };
        assert_eq!(c(11.0, 7.0, 301.0, 199.0).fit((640, 360)), Some((12, 8, 302, 200)));
        assert_eq!(c(600.0, 300.0, 500.0, 500.0).fit((640, 360)), Some((600, 300, 40, 60)));
        assert_eq!(c(0.0, 0.0, 640.0, 360.0).fit((640, 360)), None);
        assert_eq!(c(0.0, 0.0, 9999.0, 9999.0).fit((853, 479)), None);
        assert_eq!(c(9999.0, 9999.0, 10.0, 10.0).fit((640, 360)), Some((638, 358, 2, 2)));
        assert_eq!(c(0.0, 0.0, 0.0, 0.0).fit((640, 360)), None);
    }

    #[test]
    fn handyvideo_wird_an_der_angezeigten_hoehe_gemessen() {
        let mut i = info(1920, 1080);
        i.rotation = 90;
        let mut v = video("");
        v.scale_h = 1280;
        assert_eq!(gpu_chain(&v, &i).as_deref(), Some("scale_cuda=1280:-2:interp_algo=lanczos")); // gespeichert quer, angezeigt 1080x1920
        v.scale_h = 1920;
        assert_eq!(gpu_chain(&v, &i), None);
    }

    #[test]
    fn reihenfolge_und_blenden() {
        let v = video(r#","crop":{"x":0,"y":0,"w":320,"h":360},"rotate":90,"flip":"h","speed":2,"fade_in":1,"fade_out":2,"denoise":1,"sharpen":3,"deinterlace":true"#);
        let (pre, post) = cpu_chain(&v, &info(640, 360), &ALL, false);
        assert_eq!(pre, ["bwdif=mode=send_frame:deint=all"]);
        assert_eq!(
            post.join(","),
            "crop=320:360:0:0,hqdn3d=2:1.5:3:3,transpose=clock,hflip,cas=0.8,setpts=PTS/2,fps=30,fade=t=in:st=0:d=1.000,fade=t=out:st=3.000:d=2.000,format=yuv420p"
        );
        let mitte = Cut { first: false, last: false, ..ALL };
        assert!(fades(&v, &mitte, 5.0, "fade").is_empty());
        assert_eq!(fades(&v, &ALL, 0.5, "afade"), ["afade=t=in:st=0:d=0.500", "afade=t=out:st=0.000:d=0.500"]);
    }

    #[test]
    fn tempo_des_tons_in_stufen() {
        let product = |s: f64| atempo(s).iter().map(|x| x[7..].parse::<f64>().unwrap()).product::<f64>();
        for s in [0.25, 0.4, 0.5, 0.75, 1.5, 2.0, 3.0, 4.0] {
            assert!((product(s) - s).abs() < 1e-4, "{s}");
            assert!(atempo(s).iter().all(|x| (0.5..=2.0).contains(&x[7..].parse::<f64>().unwrap())));
        }
        assert!(atempo(1.0).is_empty());
    }

    #[test]
    fn hdr_bleibt_zehn_bit_ausser_bei_sdr_oder_h264() {
        let mut i = info(1920, 1080);
        (i.pix_fmt, i.hdr, i.trc) = ("yuv420p10le".into(), "hdr10".into(), "smpte2084".into());
        assert!(deep_out(&video(""), &i) && !needs_cpu(&video(""), &i));
        assert!(!deep_out(&video(r#","tonemap":true"#), &i) && needs_cpu(&video(r#","tonemap":true"#), &i));
        let mut h264 = video("");
        h264.codec = "h264".into();
        assert!(wants_sdr(&h264, &i) && !deep_out(&h264, &i));
    }

    #[test]
    fn farbtabelle_weiss_schwarz_und_grau() {
        for hlg in [false, true] {
            let black = to_sdr([0.0; 3], hlg, &Umrechnung::default());
            let white = to_sdr([if hlg { 0.75 } else { 0.5807 }; 3], hlg, &Umrechnung::default()); // 203 cd/m²
            let peak = to_sdr([if hlg { 1.0 } else { 0.7518 }; 3], hlg, &Umrechnung::default()); // 1000 cd/m²
            assert!(black.iter().all(|&v| v < 0.01));
            assert!(white.iter().all(|&v| (0.9..0.97).contains(&v)), "{white:?}");
            assert!(peak.iter().all(|&v| v > 0.99), "{peak:?}");
            assert!((white[0] - white[1]).abs() < 0.005 && (white[1] - white[2]).abs() < 0.005); // Grau bleibt grau
        }
        assert_eq!(sdr_lut(false).lines().count(), 33 * 33 * 33 + 1);
    }
}
