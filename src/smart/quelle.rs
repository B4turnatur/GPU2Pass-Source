// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Quellen herrichten, mit denen der Turbo sonst nicht zurechtkommt. Drei Stufen, die nächste erst, wenn es nötig ist:
//!   0  die Datei selbst
//!   1  umgepackt: dieselben Bilddaten in einer MKV, in der jedes Bild seine richtige Zeit hat (AVI, rohe Datenströme, DVD …)
//!   2  verlustfrei umgewandelt: ffmpeg dekodiert alles, was es irgendwie lesen kann
//! Ton, Untertitel und Kapitel kommen immer aus dem Original (`Env::ton`).
use super::*;
use crate::ff::MediaInfo;
use crate::jobs::{with_stem_suffix, Scratch};
use std::io::{BufRead, BufReader};
use std::process::Stdio;

/// So viele fehlende Bilder sind bei Stufe 0 noch normal (1 von …). Mehr heißt: Die Zeiten der Datei stimmen nicht.
pub(super) const LUECKEN: usize = 20;

/// Eine hergerichtete Quelle. Gilt für alle Bereiche eines Auftrags und verschwindet mit ihm.
pub struct Ersatz {
    pfad: PathBuf,
    info: MediaInfo,
    packets: Vec<Packet>,
    stufe: u8,
    _ordner: Option<Scratch>,
}

impl Drop for Ersatz {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.pfad);
    }
}

/// Ruft `lauf` mit der Quelle auf und richtet sie her, wenn sie so nicht taugt.
pub(super) fn mit(inp: Input) -> Result<Part, String> {
    let Input { env, packets, zeiten, ersatz, seg, share, target, work, report, sink, mut warm, .. } = inp;
    let mut da = ersatz.lock().unwrap();
    let turbo = env.job.smart.turbo;
    // AVI und DV sagen nicht im Kopf, dass sie aus Halbbildern bestehen, das steht erst an den Bildern
    let mut halb = env.info.clone();
    halb.interlaced = turbo && halbbilder(env).unwrap_or(halb.interlaced);
    let env = &Env { tools: env.tools, ctx: env.ctx, job: env.job, info: &halb, src: env.src.clone(), ton: env.ton.clone() };
    if da.is_none() && (zeiten.ohne > 0 || zeiten.sprung) {
        sink.log(&if zeiten.sprung {
            "Die Zeiten in dieser Datei springen, sie werden zuerst gerichtet.".to_string()
        } else {
            format!("In dieser Datei haben {} Bilder keinen Zeitstempel, sie bekommen zuerst einen.", zeiten.ohne)
        });
        *da = Some(umpacken(env, sink).or_else(|e| if e == CANCELLED || e.starts_with(VOLL) { Err(e) } else { umwandeln(env, sink, packets) })?);
    }
    // Zum Prüfen: G2P_QUELLE=1 oder 2 richtet jede Quelle bis zu dieser Stufe her
    if da.is_none() {
        match std::env::var("G2P_QUELLE").as_deref() {
            Ok("1") => *da = Some(umpacken(env, sink)?),
            Ok("2") => *da = Some(umwandeln(env, sink, packets)?),
            _ => {}
        }
    }
    loop {
        let schuld = AtomicBool::new(false);
        let stufe = da.as_ref().map_or(0, |e| e.stufe);
        let neu = da.as_ref().map(|e| Env { tools: env.tools, ctx: env.ctx, job: env.job, info: &e.info, src: e.pfad.clone(), ton: env.ton.clone() });
        let r = run_inner(Input {
            env: neu.as_ref().unwrap_or(env),
            packets: da.as_ref().map_or(packets, |e| &e.packets),
            zeiten,
            ersatz,
            seg,
            share,
            target,
            work: work.clone(),
            report: report.clone(),
            sink,
            warm: warm.take(),
            stufe,
            schuld: &schuld,
        });
        match r {
            Err(e) if turbo && stufe < 2 && schuld.load(SeqCst) && !env.ctx.cancelled() => {
                let grund = turbo::plain(&e);
                sink.log(&format!("Hinweis: So lässt sich die Quelle nicht lesen, sie wird erst hergerichtet. ({grund})"));
                let vorher = if stufe == 0 { umpacken(env, sink) } else { Err(e.clone()) };
                *da = None; // die alte Fassung macht der neuen Platz
                *da = Some(match vorher {
                    Ok(x) => x,
                    Err(x) if x == CANCELLED || x.starts_with(VOLL) => return Err(x),
                    Err(_) => umwandeln(env, sink, packets)?,
                });
            }
            Err(e) if schuld.load(SeqCst) => return Err(no_turbo(&turbo::plain(&e))),
            r => return r,
        }
    }
}

/// Sind die Bilder als Halbbilder gekennzeichnet? Gefragt wird, wenn der Kopf es behauptet (Kinofilme auf DVD sind trotzdem
/// volle Bilder) und bei Formaten, deren Kopf es nicht verrät. Stichproben an vier Stellen. None = nicht nötig oder nicht lesbar.
fn halbbilder(env: &Env) -> Option<bool> {
    if !env.info.interlaced && !matches!(env.info.codec.as_str(), "mpeg4" | "dvvideo" | "mpeg2video" | "vc1" | "wmv3" | "mjpeg" | "huffyuv" | "ffvhuff" | "utvideo" | "ffv1" | "prores" | "dnxhd" | "v210") {
        return None;
    }
    let mut stellen = "%+#10".to_string();
    if env.info.duration > 60.0 {
        for f in [0.25, 0.5, 0.75] {
            stellen += &format!(",{:.3}%+#10", env.info.start + env.info.duration * f);
        }
    }
    let mut c = ff::cmd(&env.tools.ffprobe);
    c.args(["-v", "error", "-select_streams", "V:0", "-read_intervals", &stellen, "-show_entries", "frame=interlaced_frame", "-of", "csv=p=0"]).arg(&env.src);
    let o = ff::run(Some(env.ctx), c).ok()?;
    let (ja, alle) = o.stdout.lines().filter_map(|l| l.trim().chars().next()).fold((0, 0), |(j, a), x| (j + (x == '1') as usize, a + 1));
    (alle > 0).then_some(ja * 5 > alle)
}

const VOLL: &str = "Zu wenig Platz";

/// Platz für die Zwischenfassung: im Temp-Ordner (den räumt der nächste Start auf), sonst neben der Ausgabe.
fn platz(env: &Env, name: &str, need: f64) -> Result<(PathBuf, Option<Scratch>), String> {
    let s = Scratch::new()?;
    let frei = |p: &Path| crate::win::free_space(p).unwrap_or(0);
    let ziel = Path::new(&env.job.output);
    let free = frei(&s.0).max(frei(ziel)) as f64;
    if free < need {
        return Err(format!("{VOLL}: {:.1} GB frei, gebraucht werden etwa {:.1} GB.", free / 1e9, need / 1e9));
    }
    if frei(&s.0) >= frei(ziel) || env.job.output.is_empty() {
        return Ok((s.0.join(name), Some(s)));
    }
    Ok((with_stem_suffix(ziel, &format!(".{}.unfertig", std::process::id())).with_extension(crate::jobs::ext_of(Path::new(name))), None))
}

/// Angaben der Zwischenfassung: Bild wie sie, alles Übrige wie das Original.
fn angaben(env: &Env, pfad: &Path, moved: f64) -> Result<(MediaInfo, Vec<Packet>), String> {
    let (tools, ctx, alt) = (env.tools, Some(env.ctx), env.info);
    let n = ff::probe(tools, ctx, pfad)?;
    let (packets, z) = ff::read_packets_all(tools, ctx, pfad)?;
    if packets.len() < 2 || z.ohne > 0 {
        return Err("die Zeiten ließen sich nicht richten".into());
    }
    let mut i = alt.clone();
    (i.codec, i.width, i.height, i.pix_fmt) = (n.codec, n.width, n.height, n.pix_fmt);
    i.fps = if n.fps > 0.0 { n.fps } else { alt.fps };
    i.start = alt.start + moved;
    Ok((i, packets))
}

/// Stufe 1: nichts wird encodiert, g2pnv schreibt die Bilddaten mit den richtigen Zeiten in eine MKV.
fn umpacken(env: &Env, sink: &dyn Sink) -> Result<Ersatz, String> {
    let exe = ff::native_exe(env.tools).ok_or("g2pnv.exe fehlt neben dem Programm")?;
    // Für alles andere führt MKV keine Anzeigezeiten, nur die Reihenfolge in der Datei
    let mkv = matches!(env.info.codec.as_str(), "h264" | "hevc" | "vvc" | "av1" | "vp8" | "vp9" | "mpeg4" | "mpeg1video" | "mpeg2video" | "theora" | "mjpeg" | "ffv1" | "prores" | "msmpeg4v3" | "rv10" | "rv20" | "rv30" | "rv40");
    let (pfad, ordner) = platz(env, if mkv { "quelle.mkv" } else { "quelle.nut" }, env.info.size as f64 * 1.02)?;
    sink.progress("Quelle herrichten", 0.0, "");
    let mut c = ff::cmd(&exe.to_string_lossy());
    c.arg("once").arg(json!({"id": 1, "op": "clean", "src": env.src, "out": pfad}).to_string());
    let mut child = c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|e| format!("{}: {e}", exe.display()))?;
    env.ctx.track(child.id());
    let mut antwort = Value::Null;
    for z in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
        let v: Value = serde_json::from_str(&z).unwrap_or(Value::Null);
        match v["progress"].as_f64() {
            Some(f) => sink.progress("Quelle herrichten", 0.02 * f, &format!("{:.0} %", f * 100.0)),
            None => antwort = v,
        }
    }
    let _ = child.wait();
    env.ctx.untrack(child.id());
    let mut e = Ersatz { pfad, info: MediaInfo::default(), packets: Vec::new(), stufe: 1, _ordner: ordner };
    if env.ctx.cancelled() {
        return Err(CANCELLED.into());
    }
    if antwort["ok"] != true {
        return Err(antwort["error"].as_str().unwrap_or("Umpacken fehlgeschlagen").into());
    }
    (e.info, e.packets) = angaben(env, &e.pfad, antwort["moved"].as_f64().unwrap_or(0.0))?;
    sink.log(&format!("Zwischenfassung: Bilddaten unverändert umgepackt, {} Bilder.", e.packets.len()));
    Ok(e)
}

/// Stufe 2: Bild für Bild dekodieren und verlustfrei ablegen. Liest auch, was nur das zweite ffmpeg kennt.
fn umwandeln(env: &Env, sink: &dyn Sink, alt: &[Packet]) -> Result<Ersatz, String> {
    let (tools, i) = (env.tools, env.info);
    // Vorsichtig gerechnet: verlustfrei bleibt mindestens ein Siebtel der rohen Bilddaten
    let bilder = (alt.len() as f64).max(i.duration * i.fps);
    let (pfad, ordner) = platz(env, "quelle.mkv", i.width as f64 * i.height as f64 * 1.5 * bilder / 7.0)?;
    let mut e = Ersatz { pfad, info: MediaInfo::default(), packets: Vec::new(), stufe: 2, _ordner: ordner };
    let tief = env.job.video.codec != "h264" && i.deep();
    let mut fehler = String::new();
    let wege = [Some(tools), tools.extra.as_deref()];
    for t in wege.into_iter().flatten() {
        let info = ff::probe(t, Some(env.ctx), &env.src).unwrap_or_else(|_| i.clone());
        let rgb = ["rgb", "bgr", "gbr", "pal8", "mono"].iter().any(|k| info.pix_fmt.contains(k));
        // NVENC verlustfrei ist viel schneller als FFV1, nimmt aber keine winzigen und keine riesigen Bilder
        let nv = tools.encoders.iter().any(|x| x == "hevc_nvenc") && info.width.min(info.height) >= 160 && info.width.max(info.height) <= 8192 && info.width % 2 + info.height % 2 == 0;
        for karte in [true, false] {
            if karte && !nv {
                continue;
            }
            let mut c = ff::cmd(&t.ffmpeg);
            c.args(BASE_ARGS).args(["-max_error_rate", "1", "-copyts", "-noautorotate", "-i"]).arg(&env.src).args(["-map", "0:V:0", "-an", "-sn", "-dn", "-fps_mode", "passthrough"]);
            let form = if tief { "yuv420p10le" } else { "yuv420p" };
            let farbe = if rgb { "scale=out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int," } else { "" };
            // Die Kennzeichnung der Halbbilder überlebt das Umwandeln nicht, deshalb gleich hier volle Bilder daraus machen
            let voll = if i.interlaced { "bwdif=mode=send_field:deint=interlaced," } else { "" };
            c.args(["-vf", &format!("{voll}{farbe}format={}", if karte && tief { "p010le" } else { form })]);
            if karte {
                c.args(["-c:v", "hevc_nvenc", "-preset", "p1", "-tune", "lossless", "-g", "60"]);
            } else {
                c.args(["-c:v", "ffv1", "-level", "3", "-g", "1", "-slices", "16"]);
            }
            if rgb {
                c.args(["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]);
            }
            c.args(["-enc_time_base", "1:90000", "-progress", "pipe:1"]).arg(&e.pfad);
            let r = ff::run_lines(Some(env.ctx), c, |z| {
                if let Some(us) = z.strip_prefix("out_time_us=").and_then(|x| x.trim().parse::<f64>().ok()) {
                    let f = ((us / 1e6 - i.start) / i.duration.max(0.1)).clamp(0.0, 1.0);
                    sink.progress("Quelle herrichten", 0.02 * f, &format!("{:.0} %", f * 100.0));
                }
            });
            let lesbar = |(info, p): (MediaInfo, Vec<Packet>)| match alt.len() {
                n if p.len() * 2 < n => Err(format!("nur {} von {n} Bildern sind lesbar", p.len())),
                _ => Ok((info, p)),
            };
            match r.map(|_| ()).and_then(|_| angaben(env, &e.pfad, 0.0)).and_then(lesbar) {
                Ok((mut info, mut packets)) => {
                    info.interlaced = false;
                    // „nur kleiner“ vergleicht mit der Quelle, nicht mit der viel größeren Zwischenfassung
                    let (soll, ist) = (alt.iter().map(|p| p.size).sum::<u64>().max(if alt.len() < 2 { i.size } else { 0 }), packets.iter().map(|p| p.size).sum::<u64>());
                    for p in &mut packets {
                        p.size = (p.size as f64 * soll as f64 / ist.max(1) as f64) as u64;
                    }
                    (e.info, e.packets) = (info, packets);
                    sink.log(&format!("Zwischenfassung: verlustfrei umgewandelt, {} Bilder.", e.packets.len()));
                    return Ok(e);
                }
                Err(x) if x == CANCELLED => return Err(x),
                Err(x) => fehler = x,
            }
        }
    }
    Err(no_turbo(&format!("die Quelle ließ sich nicht lesen; {}", ff::last_line(&fehler))))
}

/// Aus jedem Bild einer Halbbild-Aufnahme werden zwei: Zeit des zweiten Halbbilds ist die Mitte bis zum nächsten Bild.
pub(super) fn verdoppeln(p: &[Packet], fdur: f64) -> Vec<Packet> {
    let mut v = Vec::with_capacity(p.len() * 2);
    for (k, x) in p.iter().enumerate() {
        let bis = p.get(k + 1).map_or(x.pts + fdur, |n| n.pts);
        v.push(Packet { pts: x.pts, size: x.size - x.size / 2, key: x.key });
        v.push(Packet { pts: (x.pts + bis) / 2.0, size: x.size / 2, key: false });
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn halbbilder_liegen_dazwischen() {
        let v = verdoppeln(&[Packet { pts: 1.0, size: 5, key: true }, Packet { pts: 1.04, size: 4, key: false }], 0.04);
        let t: Vec<f64> = v.iter().map(|p| (p.pts * 100.0).round() / 100.0).collect();
        assert_eq!((t, v.iter().map(|p| p.size).sum::<u64>()), (vec![1.0, 1.02, 1.04, 1.06], 9));
        assert_eq!(v.iter().map(|p| p.key).collect::<Vec<_>>(), [true, false, false, false]);
    }
}
