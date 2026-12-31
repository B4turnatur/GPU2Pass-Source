// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Nativer GPU-Pfad (Smart 2.4): Szene in g2pnv.exe dekodieren, encodieren und pruefen.
//! NVENC liefert das rekonstruierte Bild direkt an libvmaf, die fertige Datei muss nicht erneut dekodiert
//! werden, und die Pruefung laeuft waehrend des Encodens statt danach. Mehrere Szenen gleichzeitig laufen in
//! getrennten Prozessen (libvmaf-CUDA ist innerhalb eines Prozesses nicht parallel nutzbar).
//! Jeder Fehler faellt auf den bisherigen ffmpeg-Weg zurueck.
use super::*;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};

struct Proc {
    supports_b3: bool,
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

pub(super) struct Native<'a> {
    exe: PathBuf,
    ctx: &'a ff::Ctx,
    idle: Mutex<Vec<Proc>>,
    cv: Condvar,
    /// laufende Hilfsprozesse (frei oder beschaeftigt), hoechstens `max`
    alive: AtomicUsize,
    max: usize,
    next: AtomicUsize,
    /// Prozesse, die gerade eine Szene bearbeiten (für den Frühabbruch)
    busy: Mutex<std::collections::HashSet<u32>>,
    aborted: AtomicBool,
}

impl<'a> Native<'a> {
    pub(super) fn new(exe: PathBuf, ctx: &'a ff::Ctx, max: usize) -> Self {
        Native {
            exe,
            ctx,
            idle: Mutex::new(Vec::new()),
            cv: Condvar::new(),
            alive: AtomicUsize::new(0),
            max: max.max(1),
            next: AtomicUsize::new(1),
            busy: Mutex::new(Default::default()),
            aborted: AtomicBool::new(false),
        }
    }

    /// Einen Prozess vorab starten (CUDA- und NVENC-Start laufen dann parallel zur Schnittsuche).
    pub(super) fn prestart(&self) {
        if self.alive.fetch_add(1, SeqCst) >= self.max {
            self.alive.fetch_sub(1, SeqCst);
            return;
        }
        match self.spawn() {
            Ok(p) => self.give(p),
            Err(_) => {
                self.alive.fetch_sub(1, SeqCst);
                self.cv.notify_all();
            }
        }
    }

    /// Ergebnis steht fest (wird sicher verworfen): laufende Szenen sofort beenden.
    pub(super) fn abort_busy(&self) {
        self.aborted.store(true, SeqCst);
        for pid in self.busy.lock().unwrap().iter() {
            let mut c = std::process::Command::new("taskkill");
            c.args(["/PID", &pid.to_string(), "/T", "/F"]);
            std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000);
            let _ = c.output();
        }
    }

    fn give(&self, p: Proc) {
        self.idle.lock().unwrap().push(p);
        self.cv.notify_one();
    }

    /// Freien Prozess nehmen, sonst neuen starten (bis `max`), sonst warten.
    fn take(&self) -> Result<Proc, String> {
        let mut idle = self.idle.lock().unwrap();
        loop {
            if let Some(p) = idle.pop() {
                return Ok(p);
            }
            if self.alive.fetch_add(1, SeqCst) < self.max {
                drop(idle);
                return self.spawn().inspect_err(|_| {
                    self.alive.fetch_sub(1, SeqCst);
                    self.cv.notify_all();
                });
            }
            self.alive.fetch_sub(1, SeqCst);
            if self.ctx.cancelled() {
                return Err(CANCELLED.into());
            }
            idle = self.cv.wait_timeout(idle, std::time::Duration::from_millis(200)).unwrap().0;
        }
    }

    fn spawn(&self) -> Result<Proc, String> {
        let mut c = ff::cmd(&self.exe.to_string_lossy());
        c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let mut child = c.spawn().map_err(|e| format!("{} lässt sich nicht starten: {e}", self.exe.display()))?;
        self.ctx.track(child.id());
        let input = child.stdin.take().unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let mut line = String::new();
        let _ = output.read_line(&mut line);
        let ready: Value = serde_json::from_str(line.trim()).unwrap_or(Value::Null);
        if ready["ready"].as_bool() != Some(true) {
            self.ctx.untrack(child.id());
            let _ = child.kill();
            return Err(format!("g2pnv nicht bereit: {}", ready["error"].as_str().unwrap_or(line.trim())));
        }
        Ok(Proc { child, input, output, supports_b3: ready["b3"] == true })
    }

    /// Ein Auftrag an einen freien Hilfsprozess (oder einen neuen). Antwort mit "ok": true, sonst Fehlertext.
    fn run(&self, mut req: Value) -> Result<Value, String> {
        if self.ctx.cancelled() {
            return Err(CANCELLED.into());
        }
        if self.aborted.load(SeqCst) {
            return Err(TOO_BIG.into());
        }
        let mut p = self.take()?;
        // 2.3 würde ein unbekanntes Feld kommentarlos ignorieren.
        if req["b3"] == true && !p.supports_b3 {
            self.give(p);
            return Err("Für drei B-Bilder wird g2pnv ab 2.4 benötigt.".into());
        }
        let pid = p.child.id();
        self.busy.lock().unwrap().insert(pid);
        req["id"] = json!(self.next.fetch_add(1, SeqCst));
        let mut line = String::new();
        let sent = writeln!(p.input, "{req}").and_then(|_| p.input.flush());
        let got = sent.is_ok() && p.output.read_line(&mut line).is_ok_and(|n| n > 0);
        self.busy.lock().unwrap().remove(&pid);
        if !got {
            self.ctx.untrack(p.child.id());
            let _ = p.child.kill();
            self.alive.fetch_sub(1, SeqCst);
            self.cv.notify_all();
            return Err(if self.ctx.cancelled() {
                CANCELLED.into()
            } else if self.aborted.load(SeqCst) {
                TOO_BIG.into()
            } else {
                "g2pnv beendet sich unerwartet".into()
            });
        }
        self.give(p);
        let r: Value = serde_json::from_str(line.trim()).map_err(|e| format!("g2pnv-Antwort unlesbar: {e}"))?;
        if r["ok"].as_bool() != Some(true) {
            return Err(format!("g2pnv: {}", r["error"].as_str().unwrap_or("unbekannter Fehler")));
        }
        Ok(r)
    }
}

impl Drop for Native<'_> {
    fn drop(&mut self) {
        // Alle CUDA-Kontexte gleichzeitig freigeben, bevor wir auf den ersten warten.
        let idle = self.idle.get_mut().unwrap();
        for p in idle.iter_mut() {
            let _ = writeln!(p.input, "quit");
            let _ = p.input.flush();
        }
        for mut p in idle.drain(..) {
            let _ = p.child.wait();
            self.ctx.untrack(p.child.id());
        }
    }
}

impl Smart<'_> {
    /// Felder fuer g2pnv, die beschreiben, welche Bilder der Quelle gemeint sind und wie sie vorbereitet werden.
    pub(super) fn source_fields(&self, req: &mut Value, (a, b): (usize, usize)) {
        // Abstaende der Bilder in Mikrosekunden: g2pnv ordnet danach zu und fuellt Luecken defekter Quellen
        let us = |k: usize| (self.pts[k] * 1e6).round() as i64;
        let list: Vec<String> = (a + 1..b).map(|k| (us(k) - us(k - 1)).to_string()).collect();
        req["pts"] = json!(list.join(" "));
        req["ten_bit"] = json!(self.shape.ten);
        if let Some((x, y, w, h)) = self.shape.crop {
            req["crop"] = json!(format!("{x}:{y}:{w}:{h}"));
        }
        if self.shape.scaled {
            req["w"] = json!(self.shape.w);
            req["h"] = json!(self.shape.h);
        }
    }

    /// Encoder-Einstellungen fuer g2pnv, oder None, wenn der native Weg sie nicht 1:1 nachbildet.
    fn native_opts(&self, v: &crate::jobs::VideoOpts) -> Option<Value> {
        // Seit 3.3 fuer alle Quellen: libvmaf_cuda in ffmpeg misst unter Last einzelne Bilder falsch.
        if v.codec != "av1" || v.tune != "hq" || self.sw_decode.load(SeqCst) {
            return None;
        }
        let preset: u32 = v.preset.strip_prefix('p')?.parse().ok().filter(|p| (1..=7).contains(p))?;
        let deep = v.deep_lookahead && self.env.tools.la_level && v.lookahead > 0;
        let extra = v.extra.split_whitespace().collect::<Vec<_>>();
        let b3 = v.extra == adaptive::B3_ARGS;
        let la_level: i32 = match extra.as_slice() {
            [] if deep => 3,
            [] => -1,
            _ if b3 && !deep => 1,
            ["-lookahead_level", n] if !deep => n.parse().ok().filter(|n| (0..=3).contains(n))?,
            _ => return None,
        };
        Some(json!({"b3": b3, "preset": preset, "lookahead": v.lookahead.min(250), "la_level": la_level,
            "spatial_aq": v.spatial_aq, "temporal_aq": v.temporal_aq, "aq_strength": v.aq_strength.clamp(1, 15)}))
    }

    /// Szene i (Bilder a..b) mit Stufe cq encodieren und jedes Bild pruefen. Ergebnis wie encode_with + vmaf_range.
    pub(super) fn encode_measure(
        &self, i: usize, (a, b): (usize, usize), cq: f64, profile: &crate::jobs::VideoOpts,
    ) -> Result<(u64, (f64, f64, f64, f64)), String> {
        if let (Some(n), Some(mut req)) = (self.native.as_ref(), self.native_opts(profile)) {
            if !self.native_off.load(SeqCst) {
                let name = Self::chunk_name(i, cq);
                let (tmp, out) = (self.work.join(format!("tmp_{name}")), self.work.join(&name));
                req["op"] = json!("encode");
                req["src"] = json!(self.env.src);
                req["out"] = json!(tmp);
                req["frames"] = json!(b - a);
                req["ta"] = json!(self.pts[a]);
                // dieselbe Zeitrechnung wie ffmpeg mit -ss (seek_args) bzw. ohne Sprung am Anfang
                req["t0"] = json!(self.t0);
                req["ss"] = json!(if a == 0 { -1.0 } else { (self.pts[a] - self.t0 - self.fdur / 2.0).max(0.0) });
                req["fdur"] = json!(self.fdur);
                req["cq"] = json!(cq);
                req["model"] = json!(self.model);
                self.source_fields(&mut req, (a, b));
                let src = self.env.info;
                if turbo::needs_cpu(&src.codec, &src.pix_fmt, src.width, src.height) {
                    req["sw_threads"] = json!(4);
                }
                let res = {
                    let _slot = self.gpu.take(1);
                    let mut r = n.run(req.clone());
                    // Alle Encoder-Plätze der Karte belegt (andere Programme): kurz warten statt aufgeben
                    for _ in 0..40 {
                        if !matches!(&r, Err(e) if turbo::crowded(e)) || self.env.ctx.cancelled() {
                            break;
                        }
                        std::thread::sleep(std::time::Duration::from_millis(500));
                        r = n.run(req.clone());
                    }
                    r
                };
                match res {
                    Ok(r) if r["frames"].as_u64() == Some((b - a) as u64) => {
                        ff::rename_waiting(Some(self.env.ctx), &tmp, &out)?;
                        let size = out.metadata().map_err(|e| e.to_string())?.len();
                        let scores: Vec<f64> = r["scores"].as_array().into_iter().flatten().filter_map(Value::as_f64).collect();
                        if scores.len() == b - a {
                            return Ok((size, self.score_stats(&scores, (a, b))));
                        }
                        // Datei ist gueltig, nur die Messung unvollstaendig: wie bisher mit ffmpeg messen
                        let _slot = self.cpu.take(1);
                        return Ok((size, self.vmaf_range(i, (a, b), &[cq], Self::chunk_name)?[0]));
                    }
                    Err(e) if e == CANCELLED || e == TOO_BIG => return Err(e),
                    other => {
                        let _ = std::fs::remove_file(&tmp);
                        let why = match other {
                            Err(e) => e,
                            Ok(r) => format!("{} statt {} Bilder", r["frames"], b - a),
                        };
                        if !self.native_off.swap(true, SeqCst) {
                            self.sink.log(&format!("Hinweis: nativer GPU-Pfad nicht nutzbar, weiter mit ffmpeg. ({})", ff::last_line(&why)));
                        }
                    }
                }
            }
        }
        let size = {
            let _slot = self.gpu.take(1);
            self.encode_with(i, (a, b), &[cq], Self::chunk_name, Some(profile))?[0]
        };
        let m = {
            let _slot = self.cpu.take(1);
            self.vmaf_range(i, (a, b), &[cq], Self::chunk_name)?[0]
        };
        Ok((size, m))
    }
}
