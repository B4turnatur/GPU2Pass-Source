// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Während ein Video encodiert, werden die Bilder des nächsten in der Liste schon gezählt.
//! Bei großen Dateien dauert das mehrere Sekunden, in denen die Grafikkarte sonst wartet.
use crate::ff::{self, Ctx, Packet, Tools, Zeiten};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime};

type Stempel = Option<(u64, Option<SystemTime>)>;

struct Voraus {
    pfad: PathBuf,
    stempel: Stempel,
    ctx: Arc<Ctx>,
    lauf: JoinHandle<Result<(Vec<Packet>, Zeiten), String>>,
}

static NAECHSTES: Mutex<Option<Voraus>> = Mutex::new(None);

fn stempel(p: &Path) -> Stempel {
    p.metadata().ok().map(|m| (m.len(), m.modified().ok()))
}

/// Fängt mit dieser Datei an. Eine andere, die noch dran war, wird fallen gelassen.
pub fn beginne(tools: &Tools, pfad: &Path) {
    let mut n = NAECHSTES.lock().unwrap();
    if n.as_ref().is_some_and(|v| v.pfad == pfad && v.stempel == stempel(pfad)) {
        return;
    }
    if let Some(alt) = n.take() {
        alt.ctx.cancel();
    }
    let (ctx, t, p) = (Arc::new(Ctx::default()), tools.clone(), pfad.to_path_buf());
    let c = ctx.clone();
    let lauf = std::thread::spawn(move || ff::read_packets_all(&t, Some(&c), &p));
    *n = Some(Voraus { pfad: pfad.into(), stempel: stempel(pfad), ctx, lauf });
}

pub fn halt() {
    if let Some(v) = NAECHSTES.lock().unwrap().take() {
        v.ctx.cancel();
    }
}

/// Alle Videobilder der Datei, wenn möglich aus dem Vorauslesen.
pub fn pakete(tools: &Tools, ctx: &Ctx, pfad: &Path) -> Result<(Vec<Packet>, Zeiten), String> {
    let passt = {
        let mut n = NAECHSTES.lock().unwrap();
        // geändert, seit sie gelesen wurde: gilt nicht mehr
        if n.as_ref().is_some_and(|v| v.pfad == pfad && v.stempel.is_some() && v.stempel == stempel(pfad)) { n.take() } else { None }
    };
    if let Some(v) = passt {
        while !v.lauf.is_finished() {
            if ctx.cancelled() {
                v.ctx.cancel();
                return Err(ff::CANCELLED.into());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        if let Ok(Ok(p)) = v.lauf.join() {
            return Ok(p);
        }
    }
    ff::read_packets_all(tools, Some(ctx), pfad)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vorausgelesen_ist_dasselbe() {
        let t = ff::find_tools(None).unwrap();
        let d = std::env::temp_dir().join(format!("g2p-voraus-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let mach = |name: &str, n: u32| {
            let p = d.join(name);
            let mut c = ff::cmd(&t.ffmpeg);
            c.args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=30", "-frames:v", &n.to_string(), "-c:v", "mpeg4"]).arg(&p);
            ff::run(None, c).unwrap();
            p
        };
        let (a, b) = (mach("a.mp4", 40), mach("b.mp4", 25));
        let zahl = |p: &Path| pakete(&t, &Ctx::default(), p).unwrap().0.len();
        beginne(&t, &a);
        assert_eq!(zahl(&b), 25, "andere Datei dran als gedacht");
        assert_eq!(zahl(&a), 40);
        assert!(NAECHSTES.lock().unwrap().is_none(), "wird nur einmal benutzt");
        beginne(&t, &a);
        mach("a.mp4", 55);
        assert_eq!(zahl(&a), 55, "geänderte Datei wird neu gelesen");
        beginne(&t, &b);
        let weg = Ctx::default();
        weg.cancel();
        assert!(pakete(&t, &weg, &b).is_err() || NAECHSTES.lock().unwrap().is_none());
        halt();
        let _ = std::fs::remove_dir_all(&d);
    }
}
