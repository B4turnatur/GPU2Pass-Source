// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Prepare sources Turbo can't handle otherwise. Three stages, the next one only if it is needed:
//!   0  the file itself
//!   1  remuxed: the same video data in an MKV in which every frame has its right time (AVI, raw streams, DVD …)
//!   2  converted losslessly: ffmpeg decodes everything it can read in any way
//! Audio, subtitles and chapters always come from the original (`Env::audio_src`).
use super::*;
use crate::ff::MediaInfo;
use crate::jobs::{with_stem_suffix, Scratch};
use std::io::{BufRead, BufReader};
use std::process::Stdio;

/// This many missing frames are still normal at stage 0 (1 in …). More means: the times of the file are wrong.
pub(super) const GAPS_ALLOWED: usize = 20;

/// A prepared source. Applies to all ranges of a job and disappears with it.
pub struct PreparedSource {
    path: PathBuf,
    info: MediaInfo,
    packets: Vec<Packet>,
    stage: u8,
    _folder: Option<Scratch>,
}

impl Drop for PreparedSource {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// Calls `run` with the source and prepares it if it is no good as it is.
pub(super) fn with_prepared(inp: Input) -> Result<Part, String> {
    let Input { env, packets, timing, prepared, seg, share, target, work, report, sink, mut warm, .. } = inp;
    let mut ready = prepared.lock().unwrap();
    let turbo = env.job.smart.turbo;
    // AVI and DV don't say in the header that they are interlaced, only the frames do
    let mut probed = env.info.clone();
    probed.interlaced = turbo && is_interlaced(env).unwrap_or(probed.interlaced);
    let env = &Env { tools: env.tools, ctx: env.ctx, job: env.job, info: &probed, src: env.src.clone(), audio_src: env.audio_src.clone() };
    if ready.is_none() && (timing.untimed > 0 || timing.jumps) {
        sink.log(&if timing.jumps {
            "Die Zeiten in dieser Datei springen, sie werden zuerst gerichtet.".to_string()
        } else {
            format!("In dieser Datei haben {} Bilder keinen Zeitstempel, sie bekommen zuerst einen.", timing.untimed)
        });
        *ready = Some(remux(env, sink).or_else(|e| if e == CANCELLED || e.starts_with(FULL) { Err(e) } else { convert(env, sink, packets) })?);
    }
    // For testing: G2P_QUELLE=1 or 2 prepares every source up to this stage
    if ready.is_none() {
        match std::env::var("G2P_QUELLE").as_deref() {
            Ok("1") => *ready = Some(remux(env, sink)?),
            Ok("2") => *ready = Some(convert(env, sink, packets)?),
            _ => {}
        }
    }
    loop {
        let at_fault = AtomicBool::new(false);
        let stage = ready.as_ref().map_or(0, |e| e.stage);
        let new = ready.as_ref().map(|e| Env { tools: env.tools, ctx: env.ctx, job: env.job, info: &e.info, src: e.path.clone(), audio_src: env.audio_src.clone() });
        let r = run_inner(Input {
            env: new.as_ref().unwrap_or(env),
            packets: ready.as_ref().map_or(packets, |e| &e.packets),
            timing,
            prepared,
            seg,
            share,
            target,
            work: work.clone(),
            report: report.clone(),
            sink,
            warm: warm.take(),
            stage,
            at_fault: &at_fault,
        });
        match r {
            Err(e) if turbo && stage < 2 && at_fault.load(SeqCst) && !env.ctx.cancelled() => {
                let reason = turbo::plain(&e);
                sink.log(&format!("Hinweis: So lässt sich die Quelle nicht lesen, sie wird erst hergerichtet. ({reason})"));
                let tried = if stage == 0 { remux(env, sink) } else { Err(e.clone()) };
                *ready = None; // the old version makes room for the new one
                *ready = Some(match tried {
                    Ok(x) => x,
                    Err(x) if x == CANCELLED || x.starts_with(FULL) => return Err(x),
                    Err(_) => convert(env, sink, packets)?,
                });
            }
            Err(e) if at_fault.load(SeqCst) => return Err(no_turbo(&turbo::plain(&e))),
            r => return r,
        }
    }
}

/// Are the frames marked as interlaced? Asked if the header claims so (films on DVD are full frames all the same)
/// and for formats whose header doesn't tell. Samples at four places. None = not needed or not readable.
fn is_interlaced(env: &Env) -> Option<bool> {
    if !env.info.interlaced && !matches!(env.info.codec.as_str(), "mpeg4" | "dvvideo" | "mpeg2video" | "vc1" | "wmv3" | "mjpeg" | "huffyuv" | "ffvhuff" | "utvideo" | "ffv1" | "prores" | "dnxhd" | "v210") {
        return None;
    }
    let mut intervals = "%+#10".to_string();
    if env.info.duration > 60.0 {
        for f in [0.25, 0.5, 0.75] {
            intervals += &format!(",{:.3}%+#10", env.info.start + env.info.duration * f);
        }
    }
    let mut c = ff::cmd(&env.tools.ffprobe);
    c.args(["-v", "error", "-select_streams", "V:0", "-read_intervals", &intervals, "-show_entries", "frame=interlaced_frame", "-of", "csv=p=0"]).arg(&env.src);
    let o = ff::run(Some(env.ctx), c).ok()?;
    let (yes, all) = o.stdout.lines().filter_map(|l| l.trim().chars().next()).fold((0, 0), |(j, a), x| (j + (x == '1') as usize, a + 1));
    (all > 0).then_some(yes * 5 > all)
}

const FULL: &str = "Zu wenig Platz";

/// Space for the intermediate version: in the temp folder (the next start cleans it up), otherwise next to the output.
fn work_place(env: &Env, name: &str, need: f64) -> Result<(PathBuf, Option<Scratch>), String> {
    let s = Scratch::new()?;
    let free_at = |p: &Path| crate::win::free_space(p).unwrap_or(0);
    let target = Path::new(&env.job.output);
    let free = free_at(&s.0).max(free_at(target)) as f64;
    if free < need {
        return Err(format!("{FULL}: {:.1} GB frei, gebraucht werden etwa {:.1} GB.", free / 1e9, need / 1e9));
    }
    if free_at(&s.0) >= free_at(target) || env.job.output.is_empty() {
        return Ok((s.0.join(name), Some(s)));
    }
    Ok((with_stem_suffix(target, &format!(".{}.unfertig", std::process::id())).with_extension(crate::jobs::ext_of(Path::new(name))), None))
}

/// Details of the intermediate version: picture as it has, everything else as the original.
fn details(env: &Env, path: &Path, moved: f64) -> Result<(MediaInfo, Vec<Packet>), String> {
    let (tools, ctx, old) = (env.tools, Some(env.ctx), env.info);
    let n = ff::probe(tools, ctx, path)?;
    let (packets, z) = ff::read_packets_all(tools, ctx, path)?;
    if packets.len() < 2 || z.untimed > 0 {
        return Err("die Zeiten ließen sich nicht richten".into());
    }
    let mut i = old.clone();
    (i.codec, i.width, i.height, i.pix_fmt) = (n.codec, n.width, n.height, n.pix_fmt);
    i.fps = if n.fps > 0.0 { n.fps } else { old.fps };
    i.start = old.start + moved;
    Ok((i, packets))
}

/// Stage 1: nothing is encoded, g2pnv writes the video data with the right times into an MKV.
fn remux(env: &Env, sink: &dyn Sink) -> Result<PreparedSource, String> {
    let exe = ff::native_exe(env.tools).ok_or("g2pnv.exe fehlt neben dem Programm")?;
    // For everything else MKV has no display times, only the order in the file
    let mkv = matches!(env.info.codec.as_str(), "h264" | "hevc" | "vvc" | "av1" | "vp8" | "vp9" | "mpeg4" | "mpeg1video" | "mpeg2video" | "theora" | "mjpeg" | "ffv1" | "prores" | "msmpeg4v3" | "rv10" | "rv20" | "rv30" | "rv40");
    let (path, folder) = work_place(env, if mkv { "quelle.mkv" } else { "quelle.nut" }, env.info.size as f64 * 1.02)?;
    sink.progress("Quelle herrichten", 0.0, "");
    let mut c = ff::cmd(&exe.to_string_lossy());
    c.arg("once").arg(json!({"id": 1, "op": "clean", "src": env.src, "out": path}).to_string());
    let mut child = c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|e| format!("{}: {e}", exe.display()))?;
    env.ctx.track(child.id());
    let mut reply = Value::Null;
    for z in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
        let v: Value = serde_json::from_str(&z).unwrap_or(Value::Null);
        match v["progress"].as_f64() {
            Some(f) => sink.progress("Quelle herrichten", 0.02 * f, &format!("{:.0} %", f * 100.0)),
            None => reply = v,
        }
    }
    let _ = child.wait();
    env.ctx.untrack(child.id());
    let mut e = PreparedSource { path, info: MediaInfo::default(), packets: Vec::new(), stage: 1, _folder: folder };
    if env.ctx.cancelled() {
        return Err(CANCELLED.into());
    }
    if reply["ok"] != true {
        return Err(reply["error"].as_str().unwrap_or("Umpacken fehlgeschlagen").into());
    }
    (e.info, e.packets) = details(env, &e.path, reply["moved"].as_f64().unwrap_or(0.0))?;
    sink.log(&format!("Zwischenfassung: Bilddaten unverändert umgepackt, {} Bilder.", e.packets.len()));
    Ok(e)
}

/// Stage 2: decode frame by frame and store losslessly. Also reads what only the second ffmpeg knows.
fn convert(env: &Env, sink: &dyn Sink, old: &[Packet]) -> Result<PreparedSource, String> {
    let (tools, i) = (env.tools, env.info);
    // A cautious estimate: at least a seventh of the raw picture data is left when lossless
    let frames = (old.len() as f64).max(i.duration * i.fps);
    let (path, folder) = work_place(env, "quelle.mkv", i.width as f64 * i.height as f64 * 1.5 * frames / 7.0)?;
    let mut e = PreparedSource { path, info: MediaInfo::default(), packets: Vec::new(), stage: 2, _folder: folder };
    let deep = env.job.video.codec != "h264" && i.deep();
    let mut problem = String::new();
    let ways = [Some(tools), tools.extra.as_deref()];
    for t in ways.into_iter().flatten() {
        let info = ff::probe(t, Some(env.ctx), &env.src).unwrap_or_else(|_| i.clone());
        let rgb = ["rgb", "bgr", "gbr", "pal8", "mono"].iter().any(|k| info.pix_fmt.contains(k));
        // NVENC lossless is much faster than FFV1, but takes neither tiny nor huge pictures
        let nv = tools.encoders.iter().any(|x| x == "hevc_nvenc") && info.width.min(info.height) >= 160 && info.width.max(info.height) <= 8192 && info.width % 2 + info.height % 2 == 0;
        for card in [true, false] {
            if card && !nv {
                continue;
            }
            let mut c = ff::cmd(&t.ffmpeg);
            c.args(BASE_ARGS).args(["-max_error_rate", "1", "-copyts", "-noautorotate", "-i"]).arg(&env.src).args(["-map", "0:V:0", "-an", "-sn", "-dn", "-fps_mode", "passthrough"]);
            let form = if deep { "yuv420p10le" } else { "yuv420p" };
            let colour = if rgb { "scale=out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int," } else { "" };
            // The interlaced marking doesn't survive the conversion, so turn it into full frames right here
            let full_frames = if i.interlaced { "bwdif=mode=send_field:deint=interlaced," } else { "" };
            c.args(["-vf", &format!("{full_frames}{colour}format={}", if card && deep { "p010le" } else { form })]);
            if card {
                c.args(["-c:v", "hevc_nvenc", "-preset", "p1", "-tune", "lossless", "-g", "60"]);
            } else {
                c.args(["-c:v", "ffv1", "-level", "3", "-g", "1", "-slices", "16"]);
            }
            if rgb {
                c.args(["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]);
            }
            c.args(["-enc_time_base", "1:90000", "-progress", "pipe:1"]).arg(&e.path);
            let r = ff::run_lines(Some(env.ctx), c, |z| {
                if let Some(us) = z.strip_prefix("out_time_us=").and_then(|x| x.trim().parse::<f64>().ok()) {
                    let f = ((us / 1e6 - i.start) / i.duration.max(0.1)).clamp(0.0, 1.0);
                    sink.progress("Quelle herrichten", 0.02 * f, &format!("{:.0} %", f * 100.0));
                }
            });
            let readable = |(info, p): (MediaInfo, Vec<Packet>)| match old.len() {
                n if p.len() * 2 < n => Err(format!("nur {} von {n} Bildern sind lesbar", p.len())),
                _ => Ok((info, p)),
            };
            match r.map(|_| ()).and_then(|_| details(env, &e.path, 0.0)).and_then(readable) {
                Ok((mut info, mut packets)) => {
                    info.interlaced = false;
                    // "only smaller" compares with the source, not with the much larger intermediate version
                    let (expected, actual) = (old.iter().map(|p| p.size).sum::<u64>().max(if old.len() < 2 { i.size } else { 0 }), packets.iter().map(|p| p.size).sum::<u64>());
                    for p in &mut packets {
                        p.size = (p.size as f64 * expected as f64 / actual.max(1) as f64) as u64;
                    }
                    (e.info, e.packets) = (info, packets);
                    sink.log(&format!("Zwischenfassung: verlustfrei umgewandelt, {} Bilder.", e.packets.len()));
                    return Ok(e);
                }
                Err(x) if x == CANCELLED => return Err(x),
                Err(x) => problem = x,
            }
        }
    }
    Err(no_turbo(&format!("die Quelle ließ sich nicht lesen; {}", ff::last_line(&problem))))
}

/// Every frame of an interlaced recording becomes two: the time of the second field is halfway to the next frame.
pub(super) fn double_frames(p: &[Packet], fdur: f64) -> Vec<Packet> {
    let mut v = Vec::with_capacity(p.len() * 2);
    for (k, x) in p.iter().enumerate() {
        let until = p.get(k + 1).map_or(x.pts + fdur, |n| n.pts);
        v.push(Packet { pts: x.pts, size: x.size - x.size / 2, key: x.key });
        v.push(Packet { pts: (x.pts + until) / 2.0, size: x.size / 2, key: false });
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fields_lie_in_between() {
        let v = double_frames(&[Packet { pts: 1.0, size: 5, key: true }, Packet { pts: 1.04, size: 4, key: false }], 0.04);
        let t: Vec<f64> = v.iter().map(|p| (p.pts * 100.0).round() / 100.0).collect();
        assert_eq!((t, v.iter().map(|p| p.size).sum::<u64>()), (vec![1.0, 1.02, 1.04, 1.06], 9));
        assert_eq!(v.iter().map(|p| p.key).collect::<Vec<_>>(), [true, false, false, false]);
    }
}
