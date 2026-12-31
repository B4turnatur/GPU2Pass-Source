// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Joining on the side: a single ffmpeg already runs while Turbo is working and appends the pieces in order
//! as soon as they are done. It takes the audio from the source in the same pass. After the last piece almost nothing is left to do.
//! ffmpeg gets the pieces through an address on this computer (127.0.0.1): that way it waits for a piece that is still being encoded.
//! If something goes wrong here, `Smart::assemble` joins at the end instead; the pieces are still there for that.
use crate::{ff, win};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

struct Shared {
    ready: Mutex<Vec<Option<PathBuf>>>,
    cv: Condvar,
    stop: AtomicBool,
    /// Id in the address, so that no other program can fetch the pieces
    token: String,
    /// Delete pieces as soon as they are appended
    delete_appended: bool,
}

impl Shared {
    /// Waits for a piece. None = it isn't needed any more.
    fn wait(&self, i: usize) -> Option<PathBuf> {
        let mut r = self.ready.lock().unwrap();
        loop {
            if self.stop.load(SeqCst) {
                return None;
            }
            if let Some(p) = r.get(i)? {
                return Some(p.clone());
            }
            r = self.cv.wait(r).unwrap();
        }
    }

    fn serve(&self, mut s: TcpStream) -> Option<()> {
        s.set_read_timeout(Some(Duration::from_secs(20))).ok()?;
        let mut lines = BufReader::new(s.try_clone().ok()?.take(16384)).lines();
        let first = lines.next()?.ok()?;
        while !lines.next()?.ok()?.is_empty() {} // rest of the request
        let name = first.strip_prefix("GET /")?.split(' ').next()?.strip_prefix(&self.token)?.strip_prefix('/')?;
        let path = self.wait(name.strip_suffix(".mkv")?.parse().ok()?)?;
        let mut f = std::fs::File::open(&path).ok()?;
        write!(s, "HTTP/1.1 200 OK\r\nContent-Type: video/x-matroska\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", f.metadata().ok()?.len()).ok()?;
        let mut buf = vec![0u8; 1 << 20];
        loop {
            let n = f.read(&mut buf).ok()?;
            if n == 0 {
                break;
            }
            s.write_all(&buf[..n]).ok()?;
        }
        s.shutdown(Shutdown::Write).ok()?;
        drop(f);
        if self.delete_appended {
            let _ = std::fs::remove_file(path);
        }
        Some(())
    }
}

pub(crate) struct Joiner<'a> {
    ctx: &'a ff::Ctx,
    shared: Arc<Shared>,
    port: u16,
    child: Child,
    server: Option<JoinHandle<()>>,
    out: Option<JoinHandle<usize>>,
    err: Option<JoinHandle<String>>,
}

impl<'a> Joiner<'a> {
    /// `delete_appended` = delete every piece as soon as it is appended. `build` gets the address of the piece with this number and makes the ffmpeg
    /// command from it.
    pub fn start(ctx: &'a ff::Ctx, pieces: usize, delete_appended: bool, build: impl FnOnce(&dyn Fn(usize) -> String) -> Result<Command, String>) -> Result<Self, String> {
        use std::hash::{BuildHasher, Hasher};
        let door = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
        let port = door.local_addr().map_err(|e| e.to_string())?.port();
        let token = format!("{:016x}", std::collections::hash_map::RandomState::new().build_hasher().finish());
        let mut c = build(&|i| format!("http://127.0.0.1:{port}/{token}/{i}.mkv"))?;
        // A configured proxy must not redirect our own address
        c.env_remove("http_proxy").env("no_proxy", "127.0.0.1").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = c.spawn().map_err(|e| e.to_string())?;
        ctx.track(child.id());
        let (stdout, mut stderr) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
        let shared = Arc::new(Shared { ready: Mutex::new(vec![None; pieces]), cv: Condvar::new(), stop: AtomicBool::new(false), token, delete_appended });
        let sh = shared.clone();
        let server = std::thread::spawn(move || {
            for s in door.incoming().flatten() {
                if sh.stop.load(SeqCst) {
                    break;
                }
                let sh = sh.clone();
                std::thread::spawn(move || sh.serve(s));
            }
        });
        // `-progress`: the last state names the frames written
        let out = std::thread::spawn(move || {
            BufReader::new(stdout).lines().map_while(Result::ok).filter_map(|l| l.strip_prefix("frame=")?.trim().parse().ok()).last().unwrap_or(0)
        });
        let err = std::thread::spawn(move || {
            let mut b = Vec::new();
            let _ = stderr.read_to_end(&mut b);
            String::from_utf8_lossy(&b).into_owned()
        });
        Ok(Joiner { ctx, shared, port, child, server: Some(server), out: Some(out), err: Some(err) })
    }

    /// This piece is finally done and may be appended.
    pub fn ready(&self, i: usize, path: PathBuf) {
        self.shared.ready.lock().unwrap()[i] = Some(path);
        self.shared.cv.notify_all();
    }

    /// Waits for the end and returns the number of frames written.
    pub fn finish(mut self) -> Result<usize, String> {
        let status = self.child.wait().map_err(|e| e.to_string())?;
        let frames = self.out.take().and_then(|t| t.join().ok()).unwrap_or(0);
        let text = self.err.take().and_then(|t| t.join().ok()).unwrap_or_default();
        if self.ctx.cancelled() {
            return Err(ff::CANCELLED.into());
        }
        status.success().then_some(frames).ok_or_else(|| match ff::last_line(&text) {
            t if t.is_empty() => "ffmpeg wurde beendet".into(),
            t => t,
        })
    }
}

impl Drop for Joiner<'_> {
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            win::terminate(self.child.id()); // also works while paused
            let _ = self.child.wait();
        }
        self.ctx.untrack(self.child.id());
        {
            let _r = self.shared.ready.lock().unwrap(); // otherwise someone waiting could miss the wake-up call
            self.shared.stop.store(true, SeqCst);
        }
        self.shared.cv.notify_all();
        let _ = TcpStream::connect(("127.0.0.1", self.port)); // wakes the server so that it stops
        if let Some(t) = self.server.take() {
            let _ = t.join();
        }
    }
}
