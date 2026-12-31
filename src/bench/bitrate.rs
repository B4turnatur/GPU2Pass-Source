// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Bitrate of a video over time: reads all packets once (only times and sizes, nothing is decoded) and adds up the bytes of the
//! video track per slice. Times count from the start of the file, as everywhere.

use crate::ff::{self, Ctx, Tools};
use crate::jobs;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

/// Below a quarter of a second a slice only says which frame happens to fall into it.
const SLICE_MIN: f64 = 0.25;
const SLICES_MAX: usize = 7200;
/// So many files are remembered.
const REMEMBERED: usize = 12;

#[derive(Clone, Serialize, Default, Debug)]
pub struct Bitrate {
    /// seconds
    #[serde(rename = "dauer")]
    duration: f64,
    /// length of a slice in seconds
    #[serde(rename = "schritt")]
    step: f64,
    /// bytes of the video track per slice
    #[serde(rename = "teile")]
    slices: Vec<u64>,
    /// frames, key frames among them, and the bytes of those
    #[serde(rename = "bilder")]
    frames: usize,
    keyframes: usize,
    key_bytes: u64,
    /// bytes of the video track and of all audio tracks
    #[serde(rename = "bild")]
    video_bytes: u64,
    #[serde(rename = "ton")]
    audio_bytes: u64,
}

struct Packet {
    track: u32,
    time: Option<f64>,
    bytes: u64,
    key: bool,
    /// decoded but never shown
    hidden: bool,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    Video,
    Audio,
    Other,
}

fn packet(line: &str) -> Option<Packet> {
    let mut f = line.strip_prefix("packet,")?.split(',').map(str::trim);
    let track = f.next()?.parse().ok()?;
    let pts = f.next()?.parse().ok();
    let dts = f.next()?.parse().ok();
    let bytes = f.next()?.parse().ok()?;
    let flags = f.next().unwrap_or("");
    // AVI only knows decoding times, they are a few frames off at most
    Some(Packet { track, time: pts.or(dts), bytes, key: flags.contains('K'), hidden: flags.contains('D') })
}

/// "stream,<number>,<kind>,<cover picture 0|1>". The first real video track is the one the program uses as well.
fn kinds(lines: &[String]) -> HashMap<u32, Kind> {
    let mut m = HashMap::new();
    for l in lines {
        let f: Vec<&str> = l.split(',').map(str::trim).collect();
        let Some(number) = f.get(1).and_then(|n| n.parse().ok()) else { continue };
        let kind = match f.get(2) {
            Some(&"video") if f.get(3) != Some(&"1") && !m.values().any(|k| *k == Kind::Video) => Kind::Video,
            Some(&"audio") => Kind::Audio,
            _ => Kind::Other,
        };
        m.entry(number).or_insert(kind);
    }
    m
}

fn add_up(packets: &[Packet], kinds: &HashMap<u32, Kind>, start: f64, length: f64, fps: f64) -> Bitrate {
    let mut b = Bitrate::default();
    let mut frames: Vec<(f64, u64)> = Vec::new();
    let mut last = 0.0;
    for p in packets {
        match kinds.get(&p.track) {
            Some(Kind::Audio) => b.audio_bytes += p.bytes,
            Some(Kind::Video) if !p.hidden => {
                last = p.time.map_or(last, |t| (t - start).max(0.0));
                b.video_bytes += p.bytes;
                if p.key {
                    b.keyframes += 1;
                    b.key_bytes += p.bytes;
                }
                frames.push((last, p.bytes));
            }
            _ => {}
        }
    }
    b.frames = frames.len();
    let end = frames.iter().map(|f| f.0).fold(0.0, f64::max) + if fps > 0.0 { 1.0 / fps } else { 0.04 };
    b.duration = if frames.is_empty() { length } else { length.max(end) };
    let n = ((b.duration / SLICE_MIN).ceil() as usize).clamp(1, SLICES_MAX);
    b.step = b.duration / n as f64;
    b.slices = vec![0; n];
    for (t, bytes) in frames {
        let i = if b.step > 0.0 { (t / b.step) as usize } else { 0 };
        b.slices[i.min(n - 1)] += bytes;
    }
    b
}

pub fn read(tools: &Tools, ctx: &Ctx, src: &Path) -> Result<Value, String> {
    use std::hash::Hasher;
    static DONE: Mutex<Vec<(u64, Value)>> = Mutex::new(Vec::new());
    // path, size and time of the last change
    let id = || jobs::src_hasher(src).map(|h| h.finish());
    let before = id()?;
    if let Some(d) = super::lock(&DONE).iter().find(|d| d.0 == before) {
        return Ok(d.1.clone());
    }
    let info = ff::probe(tools, Some(ctx), src)?;
    let mut c = ff::cmd(&tools.ffprobe);
    c.args(["-v", "error", "-show_entries", "packet=stream_index,pts_time,dts_time,size,flags:stream=index,codec_type:stream_disposition=attached_pic", "-of", "csv"]).arg(src);
    let (mut packets, mut tracks) = (Vec::new(), Vec::new());
    ff::run_lines(Some(ctx), c, |l| {
        if let Some(p) = packet(l) {
            packets.push(p);
        } else if l.starts_with("stream,") {
            tracks.push(l.to_string());
        }
    })?;
    let b = add_up(&packets, &kinds(&tracks), info.start, info.duration, info.fps);
    if b.frames == 0 {
        return Err(format!("Keine Bilder gefunden in {}", src.display()));
    }
    let v = serde_json::to_value(b).map_err(|e| e.to_string())?;
    // If the file changed meanwhile, the result only counts this once
    if id() == Ok(before) {
        let mut d = super::lock(&DONE);
        if d.len() >= REMEMBERED {
            d.remove(0);
        }
        d.push((before, v.clone()));
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(t: f64, bytes: u64, key: bool) -> Packet {
        Packet { track: 0, time: Some(t), bytes, key, hidden: false }
    }
    fn tracks() -> HashMap<u32, Kind> {
        HashMap::from([(0, Kind::Video), (1, Kind::Audio), (2, Kind::Other)])
    }

    #[test]
    fn reads_lines() {
        let p = packet("packet,0,1.500000,1.400000,1234,K__").unwrap();
        assert_eq!((p.track, p.time, p.bytes, p.key, p.hidden), (0, Some(1.5), 1234, true, false));
        assert_eq!(packet("packet,0,N/A,0.040000,10,___").unwrap().time, Some(0.04)); // AVI
        assert!(packet("packet,0,N/A,N/A,10,_D_").unwrap().hidden);
        assert!(packet("stream,0,video,0").is_none() && packet("packet,0,1.0").is_none());
    }

    #[test]
    fn cover_picture_is_no_video() {
        let l = ["stream,0,video,1", "stream,1,audio,0", "stream,2,video,0", "stream,3,video,0", "stream,4,subtitle,0"].map(String::from);
        let m = kinds(&l);
        assert_eq!([0, 1, 2, 3, 4].map(|k| m[&k]), [Kind::Other, Kind::Audio, Kind::Video, Kind::Other, Kind::Other]);
    }

    #[test]
    fn slices_add_up_to_the_video_track() {
        let mut p: Vec<Packet> = (0..100).map(|i| frame(i as f64 / 10.0, if i < 50 { 100 } else { 1000 }, i % 20 == 0)).collect();
        p.push(Packet { track: 1, time: Some(0.0), bytes: 700, key: true, hidden: false });
        p.push(Packet { track: 2, time: None, bytes: 30, key: true, hidden: false });
        p.push(Packet { track: 0, time: Some(-0.2), bytes: 5, key: true, hidden: true });
        let b = add_up(&p, &tracks(), 0.0, 10.0, 10.0);
        assert_eq!((b.video_bytes, b.audio_bytes, b.slices.iter().sum::<u64>()), (55_000, 700, 55_000));
        assert_eq!((b.slices.len(), b.frames, b.keyframes, b.key_bytes), (40, 100, 5, 300 + 2000));
        assert_eq!(b.slices[..20].iter().sum::<u64>(), 5000);
    }

    #[test]
    fn late_start_and_missing_length() {
        // starts at 5 s, says nothing about its length, B-frames out of order
        let p = [frame(5.0, 10, true), frame(5.3, 20, false), frame(5.1, 30, false), frame(5.2, 40, false)];
        let b = add_up(&p, &tracks(), 5.0, 0.0, 10.0);
        assert!((b.duration - 0.4).abs() < 1e-9 && b.slices.iter().sum::<u64>() == 100, "{b:?}");
        assert_eq!(add_up(&[], &tracks(), 0.0, 0.0, 0.0).slices, [0]);
    }
}
