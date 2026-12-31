// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Form des Ergebnisbildes: Zuschnitt, Verkleinern, Farbformat, 10 Bit und HDR.
//! Encoder und Messung sehen immer dasselbe Bild: Verglichen wird mit der gleich zugeschnittenen und verkleinerten Quelle.
//! Gedrehte Videos bleiben gedreht gespeichert (die Drehung steht in der Datei), deshalb rechnet alles hier in
//! gespeicherten Bildpunkten; Zuschnitt und Zielhöhe kommen in aufrechten Bildpunkten herein.
use super::*;

/// Rechteck: x, y, Breite, Höhe
pub(super) type Rect = (u32, u32, u32, u32);

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Shape {
    pub crop: Option<Rect>,
    pub w: u32,
    pub h: u32,
    pub scaled: bool,
    /// Bild muss vor dem Encoden bearbeitet werden (Zuschnitt, Größe oder Farbformat)
    pub changed: bool,
    /// Ausgabe mit 10 Bit
    pub ten: bool,
    /// "PQ" (HDR10) oder "HLG"
    pub hdr: Option<&'static str>,
    /// Seitenverhältnis der Bildpunkte, z. B. "1/1"
    sar: String,
}

/// Was ffprobe zusätzlich zu `MediaInfo` liefern muss (nur in Sonderfällen gefragt).
#[derive(Default)]
struct Extra {
    w: u32,
    h: u32,
    rotation: i64,
    transfer: String,
    sar: String,
    dolby: Option<i64>,
}

fn ask(env: &Env) -> Result<Extra, String> {
    let mut c = ff::cmd(&env.tools.ffprobe);
    c.args(["-v", "error", "-select_streams", "V:0", "-show_entries", "stream=width,height,color_transfer,sample_aspect_ratio:stream_side_data=rotation,dv_profile", "-of", "json"]);
    c.arg(&env.src);
    let d: Value = serde_json::from_str(&ff::run(Some(env.ctx), c)?.stdout).map_err(|e| format!("ffprobe-Ausgabe unlesbar: {e}"))?;
    let s = &d["streams"][0];
    let side = |k: &str| s["side_data_list"].as_array().into_iter().flatten().find_map(|x| x[k].as_f64()).map(|v| v.round() as i64);
    Ok(Extra {
        w: s["width"].as_u64().unwrap_or(0) as u32,
        h: s["height"].as_u64().unwrap_or(0) as u32,
        rotation: side("rotation").unwrap_or(0),
        transfer: s["color_transfer"].as_str().unwrap_or("").into(),
        sar: s["sample_aspect_ratio"].as_str().filter(|r| !r.starts_with("0:")).unwrap_or("1:1").replace(':', "/"),
        dolby: side("dv_profile"),
    })
}

/// Aufrechten Zuschnitt in gespeicherte Bildpunkte umrechnen. `rot` wie ffprobe (−90 = beim Abspielen im Uhrzeigersinn gedreht).
fn to_stored((x, y, w, h): Rect, rot: i64, (sw, sh): (u32, u32)) -> Rect {
    match rot.rem_euclid(360) {
        270 => (y, sh - (x + w), h, w),
        90 => (sw - (y + h), x, h, w),
        180 => (sw - (x + w), sh - (y + h), w, h),
        _ => (x, y, w, h),
    }
}

/// Zuschnitt und Größe berechnen: (Zuschnitt, Breite, Höhe, verkleinert?), alles in gespeicherten Bildpunkten und gerade.
fn plan(stored: (u32, u32), rot: i64, crop: Option<Rect>, scale_h: u32) -> Result<(Option<Rect>, u32, u32, bool), String> {
    let (sw, sh) = stored;
    let turned = rot.rem_euclid(180) == 90;
    let (uw, uh) = if turned { (sh, sw) } else { (sw, sh) };
    let upright = match crop {
        Some((x, y, w, h)) => {
            if x >= uw || y >= uh {
                return Err(format!("Der Zuschnitt liegt außerhalb des Bildes ({uw}×{uh})."));
            }
            (x, y, w.min(uw - x), h.min(uh - y))
        }
        None => (0, 0, uw, uh),
    };
    // gerade Lage und Größe: die Farbebenen haben nur die halbe Auflösung
    let (x, y, w, h) = to_stored(upright, rot, stored);
    let (x2, y2) = (x & !1, y & !1);
    let (cx, cy, cw, ch) = (x2, y2, (w + (x - x2)).min(sw - x2) & !1, (h + (y - y2)).min(sh - y2) & !1);
    if cw < 16 || ch < 16 {
        return Err("Der Zuschnitt ist zu klein.".into());
    }
    let cut = ((cx, cy, cw, ch) != (0, 0, sw, sh)).then_some((cx, cy, cw, ch));
    let up_h = if turned { cw } else { ch };
    if scale_h == 0 || scale_h >= up_h {
        return Ok((cut, cw, ch, false));
    }
    let f = scale_h as f64 / up_h as f64;
    let even = |v: u32| ((v as f64 * f / 2.0).round() as u32 * 2).max(2);
    Ok((cut, even(cw), even(ch), true))
}

/// Kleinstes Bild, das NVENC je Format annimmt.
fn kleinstes(codec: &str) -> (u32, u32) {
    match codec {
        "hevc" => (130, 34),
        "h264" => (146, 50),
        _ => (160, 64),
    }
}

impl Shape {
    pub(super) fn of(env: &Env) -> Result<Shape, String> {
        let (v, i) = (&env.job.video, env.info);
        let src10 = deep(&i.pix_fmt);
        let plain = v.crop.is_none() && v.scale_h == 0 && !src10 && i.width % 2 == 0 && i.height % 2 == 0;
        let x = if plain { Extra { w: i.width, h: i.height, ..Default::default() } } else { ask(env)? };
        if x.dolby == Some(5) {
            return Err("Dolby Vision Profil 5 lässt sich nicht umwandeln, die Farben wären falsch.".into());
        }
        let upright = if x.rotation.rem_euclid(180) == 90 { (x.h, x.w) } else { (x.w, x.h) };
        let (crop, mut w, mut h, mut scaled) = plan((x.w, x.h), x.rotation, v.crop.and_then(|c| c.fit(upright)), v.scale_h)?;
        // Winzige Bilder (alte Handyvideos) nimmt NVENC nicht an: auf das Zwei- oder Dreifache vergrößern
        let (kw, kh) = kleinstes(&v.codec);
        let k = kw.div_ceil(w).max(kh.div_ceil(h));
        if k > 1 {
            (w, h, scaled) = (w * k, h * k, true);
        }
        let ten = v.codec != "h264" && (src10 || v.ten_bit);
        let changed = crop.is_some() || scaled || !i.pix_fmt.contains("420") || (src10 && !ten);
        let hdr = match x.transfer.as_str() {
            "smpte2084" => Some("PQ"),
            "arib-std-b67" => Some("HLG"),
            _ => None,
        };
        Ok(Shape { crop, w, h, scaled, changed, ten, hdr, sar: if x.sar.is_empty() { "1/1".into() } else { x.sar } })
    }

    /// Nimmt NVENC das Bild an?
    pub(super) fn fits(&self, codec: &str) -> Result<(), String> {
        let (w, h) = kleinstes(codec);
        if self.w < w || self.h < h {
            return Err(format!("Das Bild ist mit {}×{} zu klein für den {}-Encoder der Grafikkarte (mindestens {w}×{h}).", self.w, self.h, codec.to_uppercase()));
        }
        Ok(())
    }

    fn cut(&self) -> String {
        self.crop.map(|(x, y, w, h)| format!("crop={w}:{h}:{x}:{y}:exact=1,")).unwrap_or_default()
    }

    /// Filterkette für Bilder, die schon auf der Karte liegen (leer = nichts zu tun)
    pub(super) fn gpu(&self) -> String {
        if !self.changed {
            return String::new();
        }
        format!("{}scale_cuda={}:{}:interp_algo=lanczos:format={}:passthrough=0,setsar={}", self.cut(), self.w, self.h, if self.ten { "p010le" } else { "yuv420p" }, self.sar)
    }

    /// Dieselbe Kette auf der CPU, endet mit Komma
    pub(super) fn cpu(&self) -> String {
        if !self.changed {
            return String::new();
        }
        format!("{}scale={}:{}:flags=lanczos+accurate_rnd,setsar={},", self.cut(), self.w, self.h, self.sar)
    }

    /// Ziel für die Regelung. VMAF ist für SDR gemacht und zählt auf HDR-Werten zu hoch. Gemessen an drei Clips, dieselben
    /// Fassungen einmal direkt und einmal in SDR umgewandelt: 93 in SDR entspricht direkt 94,6 bis 95,7 (PQ) und
    /// 94,0 bis 96,0 (HLG). Genommen wird der vorsichtigste Fall: Der Abstand zu 100 schrumpft auf 60 bzw. 57 %.
    pub(super) fn goal(&self, target: f64) -> f64 {
        match self.hdr {
            Some("PQ") => 100.0 - 0.60 * (100.0 - target),
            Some(_) => 100.0 - 0.57 * (100.0 - target),
            None => target,
        }
    }

    /// Hinweise fürs Protokoll
    pub(super) fn explain(&self, env: &Env, sink: &dyn Sink, cvvdp: bool) {
        let i = env.info;
        if let Some((x, y, w, h)) = self.crop {
            if env.job.video.crop.is_some() {
                sink.log(&format!("Zuschnitt: {w}×{h} Bildpunkte ab {x},{y} der gespeicherten Quelle."));
            } else {
                sink.log(&format!("Ungerade Bildgröße {}×{}: Der Rand wird um einen Bildpunkt auf {w}×{h} gekürzt.", i.width, i.height));
            }
        }
        if self.scaled && self.w > self.crop.map_or(i.width, |c| c.2) {
            sink.log(&format!("Das Bild ist zu klein für den Encoder der Grafikkarte und wird auf {}×{} vergrößert.", self.w, self.h));
        } else if self.scaled {
            sink.log(&format!("Verkleinert auf {}×{}. VMAF vergleicht mit der gleich verkleinerten Quelle und sagt nichts darüber, wie viel Schärfe das Verkleinern kostet.", self.w, self.h));
        }
        if !i.pix_fmt.contains("420") {
            sink.log(&format!("Farbauflösung: Die Quelle hat {}, die Ausgabe 4:2:0. VMAF bewertet nur die Helligkeit.", i.pix_fmt));
        }
        if ["yuva", "rgba", "bgra", "argb", "abgr", "gbrap", "ya8", "ya16"].iter().any(|k| i.pix_fmt.starts_with(k)) {
            sink.log("Durchsichtigkeit geht verloren, das kann keins der drei Formate auf der Grafikkarte.");
        }
        if let Some(kind) = self.hdr {
            if cvvdp {
                sink.log(&format!("HDR ({kind}): CVVDP rechnet hier mit einem HDR-Bildschirm mit 1500 cd/m² in einem dunklen Raum."));
            } else if env.job.smart.target == "vmaf" {
                sink.log(&format!("HDR ({kind}): VMAF ist für SDR gemacht und zählt hier zu hoch. Statt {} gilt deshalb Ziel {:.1}; alle VMAF-Werte sind nur Richtwerte.", env.job.smart.vmaf, self.goal(env.job.smart.vmaf)));
            } else {
                sink.log(&format!("HDR ({kind}): VMAF ist für SDR gemacht und zählt hier zu hoch, alle VMAF-Werte sind nur Richtwerte."));
            }
            if !self.ten {
                sink.log("Achtung: H.264 hat hier nur 8 Bit, in HDR können Farbverläufe Streifen bekommen. Besser AV1 oder HEVC wählen.");
            }
        }
    }

    /// Zusatz zur Angabe, wie gemessen wurde
    pub(super) fn measure_note(&self) -> String {
        let mut s = String::new();
        if self.scaled {
            s += ", gegen die verkleinerte Quelle";
        } else if self.crop.is_some() {
            s += ", gegen die zugeschnittene Quelle";
        }
        if self.hdr.is_some() {
            s += ", HDR: nur Richtwert";
        }
        s
    }
}

/// Mehr als 8 Bit je Farbwert?
pub(super) fn deep(pix_fmt: &str) -> bool {
    ff::deep_format(pix_fmt)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ganzes_bild_bleibt_unveraendert() {
        assert_eq!(plan((1920, 1080), 0, None, 0), Ok((None, 1920, 1080, false)));
        assert_eq!(plan((1920, 1080), 0, None, 1080), Ok((None, 1920, 1080, false)));
        assert_eq!(plan((1920, 1080), 0, Some((0, 0, 1920, 1080)), 2160), Ok((None, 1920, 1080, false)));
    }

    #[test]
    fn verkleinern_und_ungerade_groessen() {
        assert_eq!(plan((2560, 1440), 0, None, 1080), Ok((None, 1920, 1080, true)));
        assert_eq!(plan((855, 481), 0, None, 0), Ok((Some((0, 0, 854, 480)), 854, 480, false)));
        // Hochkant-Handyvideo, quer gespeichert: Zielhöhe zählt im aufrechten Bild
        assert_eq!(plan((1920, 1080), -90, None, 1280), Ok((None, 1280, 720, true)));
    }

    #[test]
    fn zuschnitt_folgt_der_drehung() {
        let c = Some((100, 200, 300, 400));
        assert_eq!(plan((1280, 720), 0, Some((100, 60, 600, 400)), 200), Ok((Some((100, 60, 600, 400)), 300, 200, true)));
        assert_eq!(plan((1280, 720), -90, c, 0), Ok((Some((200, 320, 400, 300)), 400, 300, false)));
        assert_eq!(plan((1280, 720), 90, c, 0), Ok((Some((680, 100, 400, 300)), 400, 300, false)));
        assert_eq!(plan((1280, 720), 180, Some((100, 200, 300, 400)), 0), Ok((Some((880, 120, 300, 400)), 300, 400, false)));
    }

    #[test]
    fn zuschnitt_wird_gerade_und_begrenzt() {
        assert_eq!(plan((1280, 720), 0, Some((101, 51, 301, 201)), 0).unwrap().0, Some((100, 50, 302, 202)));
        assert_eq!(plan((1280, 720), 0, Some((1000, 600, 900, 900)), 0).unwrap().0, Some((1000, 600, 280, 120)));
        assert!(plan((1280, 720), 0, Some((1280, 0, 10, 10)), 0).is_err());
        assert!(plan((1280, 720), 0, Some((0, 0, 0, 0)), 0).is_err());
    }
}
