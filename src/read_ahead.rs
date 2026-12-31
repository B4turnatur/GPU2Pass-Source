// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! While a video is being encoded, the frames of the next one in the list are already counted.
//! With large files that takes several seconds in which the graphics card would otherwise wait.
use crate::ff::{self, Ctx, Packet, Tools, Timing};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime};

type Stamp = Option<(u64, Option<SystemTime>)>;

struct ReadAhead {
    path: PathBuf,
    stamp: Stamp,
    ctx: Arc<Ctx>,
    run: JoinHandle<Result<(Vec<Packet>, Timing), String>>,
}

static NEXT: Mutex<Option<ReadAhead>> = Mutex::new(None);

fn stamp(p: &Path) -> Stamp {
    p.metadata().ok().map(|m| (m.len(), m.modified().ok()))
}

/// Begins with this file. Another one that was still being read is dropped.
pub fn begin(tools: &Tools, path: &Path) {
    let mut n = NEXT.lock().unwrap();
    if n.as_ref().is_some_and(|v| v.path == path && v.stamp == stamp(path)) {
        return;
    }
    if let Some(old) = n.take() {
        old.ctx.cancel();
    }
    let (ctx, t, p) = (Arc::new(Ctx::default()), tools.clone(), path.to_path_buf());
    let c = ctx.clone();
    let run = std::thread::spawn(move || ff::read_packets_all(&t, Some(&c), &p));
    *n = Some(ReadAhead { path: path.into(), stamp: stamp(path), ctx, run });
}

pub fn halt() {
    if let Some(v) = NEXT.lock().unwrap().take() {
        v.ctx.cancel();
    }
}

/// All video frames of the file, from reading ahead if possible.
pub fn packets(tools: &Tools, ctx: &Ctx, path: &Path) -> Result<(Vec<Packet>, Timing), String> {
    let fits = {
        let mut n = NEXT.lock().unwrap();
        // changed since it was read: no longer valid
        if n.as_ref().is_some_and(|v| v.path == path && v.stamp.is_some() && v.stamp == stamp(path)) { n.take() } else { None }
    };
    if let Some(v) = fits {
        while !v.run.is_finished() {
            if ctx.cancelled() {
                v.ctx.cancel();
                return Err(ff::CANCELLED.into());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        if let Ok(Ok(p)) = v.run.join() {
            return Ok(p);
        }
    }
    ff::read_packets_all(tools, Some(ctx), path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reading_ahead_gives_the_same() {
        let t = ff::find_tools(None).unwrap();
        let d = std::env::temp_dir().join(format!("g2p-voraus-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let make = |name: &str, n: u32| {
            let p = d.join(name);
            let mut c = ff::cmd(&t.ffmpeg);
            c.args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=30", "-frames:v", &n.to_string(), "-c:v", "mpeg4"]).arg(&p);
            ff::run(None, c).unwrap();
            p
        };
        let (a, b) = (make("a.mp4", 40), make("b.mp4", 25));
        let count_of = |p: &Path| packets(&t, &Ctx::default(), p).unwrap().0.len();
        begin(&t, &a);
        assert_eq!(count_of(&b), 25, "andere Datei dran als gedacht");
        assert_eq!(count_of(&a), 40);
        assert!(NEXT.lock().unwrap().is_none(), "wird nur einmal benutzt");
        begin(&t, &a);
        make("a.mp4", 55);
        assert_eq!(count_of(&a), 55, "geänderte Datei wird neu gelesen");
        begin(&t, &b);
        let gone = Ctx::default();
        gone.cancel();
        assert!(packets(&t, &gone, &b).is_err() || NEXT.lock().unwrap().is_none());
        halt();
        let _ = std::fs::remove_dir_all(&d);
    }
}
