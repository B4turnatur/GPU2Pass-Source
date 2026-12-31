// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Count the frames of a file without reading it completely: MP4/MOV has an index of all frames, in MKV there is a small header before every
//! frame. ffprobe always reads everything instead, about 9 seconds for 14 GB.
//! Principle: anything unusual (fragments, several video tracks, special edit lists, truncated file …) returns None,
//! then ffprobe reads it as before. The result has to match ffprobe to the microsecond (test `like_ffprobe`).
use crate::ff::Packet;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::os::windows::fs::{FileExt, OpenOptionsExt};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};

/// All video frames in file order, None = rather ask ffprobe.
pub fn read(p: &Path) -> Option<Vec<Packet>> {
    let mut f = File::open(p).ok()?;
    let len = f.metadata().ok()?.len();
    let mut k = [0u8; 8];
    f.read_exact(&mut k).ok()?;
    let v = if &k[4..] == b"ftyp" {
        mp4(&mut f, len)?
    } else if k[..4] == [0x1A, 0x45, 0xDF, 0xA3] && crate::win::seeks_fast(p) {
        mkv(p, len)? // many small jumps, on a hard disk that would be much slower than reading everything
    } else {
        return None;
    };
    (v.len() > 1).then_some(v)
}

/// Seconds, rounded the way ffprobe prints them.
fn seconds(time: i64, timescale: f64) -> f64 {
    (time as f64 * timescale * 1e6).round() / 1e6
}

// ─────────────────────────────────────────────────────────────── MP4 / MOV

pub(crate) fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

pub(crate) fn be64(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?))
}

/// The boxes in `b`: name and content. None with broken lengths.
pub(crate) fn boxes(mut b: &[u8]) -> Option<Vec<([u8; 4], &[u8])>> {
    let mut v = Vec::new();
    while b.len() >= 8 {
        let (n, header) = match be32(b, 0)? {
            1 => (usize::try_from(be64(b, 8)?).ok()?, 16),
            0 if v.is_empty() => return None,
            0 => break, // terminator in old MOV files
            n => (n as usize, 8),
        };
        v.push((b[4..8].try_into().ok()?, b.get(header..n)?));
        b = &b[n..];
    }
    Some(v)
}

pub(crate) fn single<'a>(v: &[([u8; 4], &'a [u8])], name: &[u8; 4]) -> Option<&'a [u8]> {
    let mut it = v.iter().filter(|x| &x.0 == name);
    let x = it.next()?.1;
    it.next().is_none().then_some(x)
}

/// Table of rows with `n` numbers of 32 bits each.
pub(crate) fn table(b: &[u8], n: usize) -> Option<impl Iterator<Item = [u32; 3]> + '_> {
    let lines = be32(b, 4)? as usize;
    let data = b.get(8..8 + lines.checked_mul(4 * n)?)?;
    Some(data.chunks_exact(4 * n).map(move |z| {
        let mut r = [0u32; 3];
        for (k, w) in z.chunks_exact(4).enumerate() {
            r[k] = u32::from_be_bytes(w.try_into().unwrap());
        }
        r
    }))
}

fn mp4(f: &mut File, len: u64) -> Option<Vec<Packet>> {
    let (mut at, mut moov) = (0u64, None);
    while at + 8 <= len {
        let mut k = [0u8; 16];
        f.seek(SeekFrom::Start(at)).ok()?;
        f.read_exact(&mut k[..if at + 16 <= len { 16 } else { 8 }]).ok()?;
        let (n, header) = match be32(&k, 0)? as u64 {
            0 => (len - at, 8),
            1 => (be64(&k, 8)?, 16),
            n => (n, 8),
        };
        if n < header || at.checked_add(n)? > len {
            return None; // truncated
        }
        match &k[4..8] {
            b"moov" if moov.is_none() && n < 1 << 30 => {
                let mut b = vec![0u8; (n - header) as usize];
                f.seek(SeekFrom::Start(at + header)).ok()?;
                f.read_exact(&mut b).ok()?;
                moov = Some(b);
            }
            b"moov" | b"moof" => return None,
            _ => {}
        }
        at += n;
    }
    let moov = moov?;
    let top = boxes(&moov)?;
    if top.iter().any(|x| &x.0 == b"mvex") {
        return None;
    }
    let mvhd = single(&top, b"mvhd")?;
    let movie_timescale = be32(mvhd, if *mvhd.first()? == 1 { 20 } else { 12 })? as f64;
    let mut video = None;
    for (_, t) in top.iter().filter(|x| &x.0 == b"trak") {
        let t = boxes(t)?;
        let m = boxes(single(&t, b"mdia")?)?;
        if single(&m, b"hdlr")?.get(8..12)? == b"vide" && video.replace((t, m)).is_some() {
            return None; // ffprobe should decide itself which one it takes first
        }
    }
    let (t, m) = video?;
    let mdhd = single(&m, b"mdhd")?;
    let timescale = be32(mdhd, if *mdhd.first()? == 1 { 20 } else { 12 })?;
    if timescale == 0 || movie_timescale == 0.0 {
        return None;
    }
    let minf = boxes(single(&m, b"minf")?)?;
    let stbl = boxes(single(&minf, b"stbl")?)?;
    let has = |n: &[u8; 4]| stbl.iter().any(|x| &x.0 == n);

    let stsz = single(&stbl, b"stsz")?;
    let (fixed, n) = (be32(stsz, 4)?, be32(stsz, 8)? as usize);
    if fixed != 0 || n == 0 {
        return None;
    }
    let sizes: Vec<u32> = stsz.get(12..12 + n.checked_mul(4)?)?.chunks_exact(4).map(|w| u32::from_be_bytes(w.try_into().unwrap())).collect();
    if sizes.contains(&0) {
        return None;
    }

    // Times: duration per frame, plus the offset for B-frames
    let mut time: Vec<i64> = Vec::with_capacity(n);
    let mut now = 0i64;
    for [times, duration, _] in table(single(&stbl, b"stts")?, 2)? {
        if times as usize > n - time.len() || duration == 0 || duration > i32::MAX as u32 {
            return None;
        }
        for _ in 0..times {
            time.push(now);
            now += duration as i64;
        }
    }
    if time.len() != n {
        return None;
    }
    if has(b"ctts") {
        let mut i = 0usize;
        for [times, shift_by, _] in table(single(&stbl, b"ctts")?, 2)? {
            if times as usize > n - i || shift_by as i32 <= -1 {
                return None;
            }
            for z in &mut time[i..i + times as usize] {
                *z += shift_by as i64;
            }
            i += times as usize;
        }
        if i != n {
            return None;
        }
    }

    // Edit list: only "from the first frame to the end", with one pause before it at most
    let (first_time, latest) = (*time.iter().min()?, *time.iter().max()?);
    let mut shift = 0i64;
    if let Some((_, e)) = t.iter().find(|x| &x.0 == b"edts") {
        let k = boxes(e)?;
        let e = single(&k, b"elst")?;
        let long = *e.first()? == 1;
        let wide = if long { 20 } else { 12 };
        let mut parts = Vec::new();
        for i in 0..be32(e, 4)? as usize {
            let z = e.get(8 + i * wide..8 + (i + 1) * wide)?;
            let (duration, start, speed) = if long { (be64(z, 0)?, be64(z, 8)? as i64, be32(z, 16)?) } else { (be32(z, 0)? as u64, be32(z, 4)? as i32 as i64, be32(z, 8)?) };
            if speed != 0x10000 {
                return None;
            }
            parts.push((duration, start));
        }
        let pause = match parts[..] {
            [_] => 0,
            [(d, -1), _] => d,
            _ => return None,
        };
        let (duration, start) = *parts.last()?;
        if start != first_time || (duration as f64 / movie_timescale * timescale as f64) < (latest - start + 1) as f64 {
            return None;
        }
        shift = (pause as f64 * timescale as f64 / movie_timescale).round() as i64 - start;
    }

    // Are all frames really inside the file? (Otherwise ffprobe reads fewer than the index says)
    let offsets: Vec<u64> = if has(b"co64") {
        let b = single(&stbl, b"co64")?;
        b.get(8..8 + (be32(b, 4)? as usize).checked_mul(8)?)?.chunks_exact(8).map(|w| u64::from_be_bytes(w.try_into().unwrap())).collect()
    } else {
        table(single(&stbl, b"stco")?, 1)?.map(|z| z[0] as u64).collect()
    };
    let groups: Vec<[u32; 3]> = table(single(&stbl, b"stsc")?, 3)?.collect();
    let mut i = 0usize;
    for (g, z) in groups.iter().enumerate() {
        let until = groups.get(g + 1).map_or(offsets.len(), |x| (x[0] as usize).saturating_sub(1));
        if z[0] == 0 || z[2] != groups[0][2] || until > offsets.len() || (g == 0 && z[0] != 1) {
            return None; // several formats in one track
        }
        for offset in offsets.get(z[0] as usize - 1..until)? {
            let b = sizes.get(i..i.checked_add(z[1] as usize)?)?;
            if offset.checked_add(b.iter().map(|&x| x as u64).sum::<u64>())? > len {
                return None;
            }
            i += b.len();
        }
    }
    if i != n {
        return None;
    }

    let mut key = vec![!has(b"stss"); n];
    if has(b"stss") {
        for [k, ..] in table(single(&stbl, b"stss")?, 1)? {
            *key.get_mut((k as usize).checked_sub(1)?)? = true;
        }
    }
    let timescale = 1.0 / timescale as f64;
    Some((0..n).map(|i| Packet { pts: seconds(time[i] + shift, timescale), size: sizes[i] as u64, key: key[i] }).collect())
}

// ─────────────────────────────────────────────────────────────── MKV / WebM

/// Number of variable length. `keep_marker`: the length bit stays (for ids).
pub(crate) fn vint(b: &[u8], keep_marker: bool) -> Option<(u64, usize)> {
    let n = b.first()?.leading_zeros() as usize + 1;
    if n > 8 {
        return None;
    }
    let mut v = if keep_marker { b[0] as u64 } else { b[0] as u64 & ((1u64 << (8 - n)) - 1) };
    for x in b.get(1..n)? {
        v = v << 8 | *x as u64;
    }
    // all ones means "length unknown" (interrupted recording)
    (keep_marker || v != (1u64 << (7 * n)) - 1).then_some((v, n))
}

/// Header of an element: id, length of the content, length of the header.
pub(crate) fn element(b: &[u8]) -> Option<(u64, u64, usize)> {
    let (id, a) = vint(b, true)?;
    let (n, c) = vint(b.get(a..)?, false)?;
    Some((id, n, a + c))
}

pub(crate) fn number(b: &[u8]) -> u64 {
    b.iter().fold(0, |v, x| v << 8 | *x as u64)
}

pub(crate) fn content(mut b: &[u8]) -> Option<Vec<(u64, &[u8])>> {
    let mut v = Vec::new();
    while !b.is_empty() {
        let (id, n, k) = element(b)?;
        let end = k.checked_add(usize::try_from(n).ok()?)?;
        v.push((id, b.get(k..end)?));
        b = &b[end..];
    }
    Some(v)
}

/// Reads up to `n` bytes from `at` on (fewer at the end of the file).
pub(crate) fn fetch(f: &File, at: u64, b: &mut [u8]) -> Option<usize> {
    let mut there = 0;
    while there < b.len() {
        match f.seek_read(&mut b[there..], at + there as u64).ok()? {
            0 => break,
            n => there += n,
        }
    }
    Some(there)
}

fn mkv(p: &Path, len: u64) -> Option<Vec<Packet>> {
    // FILE_FLAG_RANDOM_ACCESS: Windows shouldn't read ahead on a guess
    let open = || File::options().read(true).custom_flags(0x1000_0000).open(p).ok();
    let f = open()?;
    let mut k = [0u8; 32];
    let header = |at: u64, k: &mut [u8; 32]| fetch(&f, at, k).and_then(|n| element(&k[..n]));
    let (_, n, h) = header(0, &mut k)?;
    let mut at = h as u64 + n;
    let (id, n, h) = header(at, &mut k)?;
    at += h as u64;
    let end = at.checked_add(n)?;
    if id != 0x18538067 || end > len {
        return None;
    }
    let (mut timescale, mut track, mut clusters) = (1_000_000u64, None, Vec::new());
    while at < end {
        let (id, n, h) = header(at, &mut k)?;
        let from = at + h as u64;
        at = from.checked_add(n)?;
        if at > end {
            return None;
        }
        match id {
            0x1F43B675 => clusters.push((from, n)),
            0x1549A966 | 0x1654AE6B if n < 64 << 20 => {
                let mut b = vec![0u8; n as usize];
                if fetch(&f, from, &mut b)? != b.len() {
                    return None;
                }
                let parts = content(&b)?;
                if id == 0x1549A966 {
                    if let Some(x) = parts.iter().find(|x| x.0 == 0x2AD7B1) {
                        timescale = number(x.1);
                    }
                    continue;
                }
                for (_, t) in parts.iter().filter(|x| x.0 == 0xAE) {
                    let t = content(t)?;
                    let value = |id| t.iter().find(|x| x.0 == id).map(|x| x.1);
                    if value(0x83).map(number) != Some(1) {
                        continue;
                    }
                    // packed headers (0x6D80) change the size, a time scale of its own (0x23314F) the time
                    if track.is_some() || value(0x6D80).is_some() || value(0x23314F).is_some() || value(0x56AA).is_some() {
                        return None;
                    }
                    // Packed the AVI way (V_MS/VFW) the times are different, ProRes and RealVideo change the size
                    if ![b"V_AV1".as_slice(), b"V_MPEG4/ISO/AVC", b"V_MPEGH/ISO/HEVC", b"V_VP9", b"V_VP8"].contains(&value(0x86)?) {
                        return None;
                    }
                    track = Some(number(value(0xD7)?));
                }
            }
            _ => {}
        }
    }
    let track = track?;
    if timescale == 0 || clusters.is_empty() {
        return None;
    }
    // Many clusters at the same time: an SSD answers many small requests together much faster than one after the other
    let (next, broken) = (AtomicUsize::new(0), AtomicBool::new(false));
    let mut parts: Vec<(usize, Vec<Packet>)> = std::thread::scope(|s| {
        let threads: Vec<_> = (0..16)
            .map(|_| {
                s.spawn(|| {
                    let mut v = Vec::new();
                    // own handle per thread: Windows works through everything on the same one in sequence
                    let Some(f) = open() else { broken.store(true, Relaxed); return v };
                    while !broken.load(Relaxed) {
                        let i = next.fetch_add(1, Relaxed);
                        let Some(&(from, n)) = clusters.get(i) else { break };
                        match read_cluster(&f, from, n, track, timescale) {
                            Some(p) => v.push((i, p)),
                            None => broken.store(true, Relaxed),
                        }
                    }
                    v
                })
            })
            .collect();
        threads.into_iter().flat_map(|t| t.join().unwrap_or_else(|_| { broken.store(true, Relaxed); Vec::new() })).collect()
    });
    if broken.load(Relaxed) {
        return None;
    }
    parts.sort_by_key(|t| t.0);
    Some(parts.into_iter().flat_map(|t| t.1).collect())
}

/// One cluster: only read the headers of the blocks, skip the picture data.
fn read_cluster(f: &File, from: u64, n: u64, track: u64, timescale: u64) -> Option<Vec<Packet>> {
    let (mut at, end) = (from, from + n);
    let (mut start, mut v) = (None, Vec::new());
    let mut b = [0u8; 512];
    let (mut b_at, mut b_n) = (0u64, 0usize); // what is in `b` right now
    while at < end {
        // 64 bytes are enough for every header including the start of the block
        if at < b_at || at + 64 > b_at + b_n as u64 {
            b_n = fetch(f, at, &mut b)?;
            b_at = at;
        }
        let k = &b[(at - b_at) as usize..b_n];
        let (id, n, h) = element(k)?;
        let inner = at + h as u64;
        let k = &k[h..];
        at = inner.checked_add(n)?;
        if at > end {
            return None;
        }
        match id {
            0xE7 => start = Some(number(k.get(..usize::try_from(n).ok().filter(|n| *n <= 8)?)?) as i64),
            0xA3 => v.extend(block(k, n, track, start?, timescale)?.map(|(pts, size, flags)| Packet { pts, size, key: flags & 0x80 != 0 })),
            0xA0 => {
                // Block with additions: a reference to another frame (0xFB) means "no key frame"
                let (mut a, mut frame, mut refers) = (inner, None, false);
                while a < at {
                    let mut k = [0u8; 64];
                    let there = fetch(f, a, &mut k)?;
                    let (id, n, h) = element(&k[..there])?;
                    match id {
                        0xA1 => frame = Some(block(&k[h..there], n, track, start?, timescale)?),
                        0xFB => refers = true,
                        _ => {}
                    }
                    a = a.checked_add(h as u64)?.checked_add(n)?;
                }
                if a != at {
                    return None;
                }
                v.extend(frame.flatten().map(|(pts, size, _)| Packet { pts, size, key: !refers }));
            }
            _ => {}
        }
    }
    Some(v)
}

/// Some(None) = belongs to another track.
fn block(k: &[u8], n: u64, track: u64, start: i64, timescale: u64) -> Option<Option<(f64, u64, u8)>> {
    let (s, h) = vint(k, false)?;
    if s != track {
        return Some(None);
    }
    let rel = i16::from_be_bytes(k.get(h..h + 2)?.try_into().ok()?) as i64;
    let flags = *k.get(h + 2)?;
    if flags & 0x06 != 0 {
        return None; // several frames in one block
    }
    Some(Some((seconds(start + rel, timescale as f64 / 1e9), n.checked_sub(h as u64 + 3)?, flags)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ff;

    /// Compares with ffprobe. Ok(false) = the fast way declined.
    fn compare(t: &ff::Tools, p: &Path) -> Result<bool, String> {
        let Some(mut a) = read(p) else { return Ok(false) };
        a.sort_by(|a, b| a.pts.total_cmp(&b.pts));
        let b = ff::read_packets_ffprobe(t, None, p)?;
        if a.len() != b.len() {
            return Err(format!("{}: {} statt {} Bilder", p.display(), a.len(), b.len()));
        }
        match a.iter().zip(&b).position(|(a, b)| (a.pts - b.pts).abs() > 1.5e-6 || a.size != b.size || a.key != b.key) {
            Some(i) => Err(format!("{}: Bild {i}: {:?} statt {:?}", p.display(), (a[i].pts, a[i].size, a[i].key), (b[i].pts, b[i].size, b[i].key))),
            None => Ok(true),
        }
    }

    #[test]
    fn like_ffprobe() {
        let t = ff::find_tools(None).unwrap();
        let d = std::env::temp_dir().join(format!("g2p-verzeichnis-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let make = |name: &str, before: &[&str], args: &[&str]| {
            let p = d.join(name);
            let mut c = ff::cmd(&t.ffmpeg);
            c.args(["-v", "error", "-y"]).args(before).args(args).arg(&p);
            ff::run(None, c).unwrap();
            p
        };
        let frame = ["-f", "lavfi", "-i", "testsrc2=s=320x240:r=30000/1001:d=4", "-f", "lavfi", "-i", "sine=d=4"];
        let a = make("a.mp4", &frame, &["-c:v", "mpeg4", "-bf", "2", "-g", "25", "-c:a", "aac"]);
        let q = a.to_str().unwrap();
        for (name, before, args, fast) in [
            ("vorn.mp4", vec!["-i", q], vec!["-c", "copy", "-movflags", "+faststart"], true),
            ("spaet.mp4", vec!["-i", q, "-itsoffset", "0.7", "-i", q], vec!["-map", "0:a", "-map", "1:v", "-c", "copy"], true),
            ("film.mov", vec!["-i", q], vec!["-c", "copy"], true),
            ("schnitt.mp4", vec!["-ss", "1.3", "-i", q], vec!["-c", "copy"], false),
            ("stuecke.mp4", vec!["-i", q], vec!["-c", "copy", "-movflags", "+frag_keyframe+empty_moov"], false),
        ] {
            let p = make(name, &before, &args);
            assert_eq!(compare(&t, &p).unwrap(), fast, "{name}");
        }
        assert!(compare(&t, &a).unwrap());
        // truncated: index at the front intact, frames are missing
        let b = std::fs::read(d.join("vorn.mp4")).unwrap();
        std::fs::write(d.join("halb.mp4"), &b[..b.len() / 2]).unwrap();
        assert!(read(&d.join("halb.mp4")).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Broken files may be declined at most, never crash or hang.
    #[test]
    fn broken_files_do_not_crash() {
        let t = ff::find_tools(None).unwrap();
        let d = std::env::temp_dir().join(format!("g2p-kaputt-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let mut random = 12345u64;
        let mut roll = |n: usize| {
            random = random.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (random >> 33) as usize % n
        };
        for name in ["a.mp4", "a.mkv"] {
            let p = d.join(name);
            let mut c = ff::cmd(&t.ffmpeg);
            c.args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=64x64:r=30:d=2", "-c:v", "mpeg4"]).arg(&p);
            ff::run(None, c).unwrap();
            let mut intact = std::fs::read(&p).unwrap();
            if name.ends_with("mkv") {
                // the test doesn't treat MPEG-4 in MKV as a fast case: swap in an id of the same length
                if let Some(i) = intact.windows(15).position(|w| w == b"V_MPEG4/ISO/ASP") {
                    intact[i + 14] = b'C';
                    intact[i + 13] = b'V';
                }
            }
            for _ in 0..400 {
                let mut b = intact.clone();
                for _ in 0..1 + roll(4) {
                    // preferably at the front and at the back, that is where the indexes are
                    let i = match roll(3) { 0 => roll(b.len()), 1 => roll(1500.min(b.len())), _ => b.len() - 1 - roll(1500.min(b.len())) };
                    b[i] = roll(256) as u8;
                }
                std::fs::write(&p, &b).unwrap();
                let _ = read(&p);
            }
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// All videos below G2P_CLIPS (several folders with `;`) against ffprobe: cargo test --release clips_match_ffprobe -- --ignored --nocapture
    #[test]
    #[ignore]
    fn clips_match_ffprobe() {
        let t = ff::find_tools(None).unwrap();
        let (mut yes, mut no, mut wrong) = (0, 0, 0);
        let mut open: Vec<_> = std::env::var("G2P_CLIPS").unwrap().split(';').map(std::path::PathBuf::from).collect();
        while let Some(p) = open.pop() {
            if p.is_dir() {
                open.extend(p.read_dir().into_iter().flatten().flatten().map(|e| e.path()));
            } else if ["mp4", "mov", "mkv", "webm", "m4v"].contains(&crate::jobs::ext_of(&p).as_str()) {
                let z = std::time::Instant::now();
                let _ = read(&p);
                let z = z.elapsed().as_secs_f64();
                match compare(&t, &p) {
                    Ok(true) => yes += 1,
                    Ok(false) => { no += 1; println!("abgelehnt  {}", p.display()); }
                    Err(e) => { wrong += 1; println!("FALSCH     {e}"); }
                }
                if z > 0.1 { println!("{z:.2} s  {}", p.display()); }
            }
        }
        println!("gleich {yes}, abgelehnt {no}, falsch {wrong}");
        assert_eq!(wrong, 0);
    }
}
