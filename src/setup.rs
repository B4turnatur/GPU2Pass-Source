// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! The installer, a single .exe in the look of the app. Holds everything from the portable folder, packed with gzip (setup.ps1).
//! Installs without admin rights into %LOCALAPPDATA%\Programs\GPU2Pass-Source, adds shortcuts and an entry under "Apps".
//!
//!   GPU2Pass-<version>-setup.exe                                     with a window
//!   GPU2Pass-<version>-setup.exe --silent [--dir FOLDER] [--no-desktop] [--no-startmenu]
//!   Uninstall.exe --uninstall [--silent]                             the copy in the program folder
//!
//! The earlier closed GPU2Pass (up to 7.5) has the same name and may be installed too. So folder, registry key and data are separate,
//! its shortcuts are never touched, and this installer refuses to write into its folder.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod language;

use serde::Serialize;
use std::io::{Read, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{Emitter, Manager};

const NO_WINDOW: u32 = 0x0800_0000;
const DETACHED: u32 = 0x0000_0008;
const REG_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\GPU2Pass-Source";
const FOLDER: &str = "GPU2Pass-Source";
const EXE: &str = "GPU2Pass.exe";
const UNINSTALLER: &str = "Uninstall.exe";

macro_rules! payload {
    ($($name:literal),* $(,)?) => {
        &[$(($name, include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/target/setup-payload/", $name, ".gz")) as &[u8])),*]
    };
}
/// Same files as in the portable version, without portable.txt. setup.ps1 checks that nothing is missing here.
static PAYLOAD: &[(&str, &[u8])] = payload!(
    "GPU2Pass.exe",
    "g2pnv.exe",
    "ffmpeg.exe",
    "ffprobe.exe",
    // FFmpeg libraries for g2pnv.exe: LGPL, so they are DLLs that can be replaced
    "avcodec-63.dll",
    "avfilter-12.dll",
    "avformat-63.dll",
    "avutil-61.dll",
    "swresample-7.dll",
    "swscale-10.dll",
    "msvcp140.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
    "LICENSE.txt",
    "ADDITIONAL-TERMS.md",
    "AUTHORS",
    "Licenses/README.txt",
    "Licenses/FFmpeg-GPLv2.txt",
    "Licenses/FFmpeg-LGPLv2.1.txt",
    "Licenses/FFmpeg-LICENSE.txt",
    "Licenses/libvmaf.txt",
    "Licenses/ssimulacra2.txt",
    "Licenses/cvvdp.txt",
    "Licenses/dav1d.txt",
    "Licenses/zlib.txt",
    "Licenses/nv-codec-headers.txt",
    "Licenses/Rust-Packages.txt",
);

/// Message in the language of Windows.
fn tx(de: impl Into<String>, en: impl Into<String>) -> String {
    if language::windows() == "de" { de.into() } else { en.into() }
}

fn hidden(exe: &str) -> Command {
    let mut c = Command::new(exe);
    c.creation_flags(NO_WINDOW);
    c
}

fn has(arg: &str) -> bool {
    std::env::args_os().any(|a| a == arg)
}

fn default_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| r"C:\Users\Public".into());
    Path::new(&base).join("Programs").join(FOLDER)
}

/// A value of the entry under "Apps" (through reg.exe, no extra package).
fn reg_value(name: &str) -> Option<String> {
    let out = hidden("reg").args(["query", REG_KEY, "/v", name]).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().find(|l| l.trim_start().starts_with(name))?;
    let v = line.split_once("REG_SZ")?.1.trim().to_string();
    (!v.is_empty()).then_some(v)
}

fn gpu_name() -> Option<String> {
    let out = hidden("nvidia-smi").args(["--query-gpu=name", "--format=csv,noheader"]).output().ok()?;
    let s = String::from_utf8_lossy(&out.stdout).lines().next()?.trim().to_string();
    (!s.is_empty()).then_some(s)
}

fn same_dir(a: &Path, b: &Path) -> bool {
    let n = |p: &Path| p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase();
    n(a) == n(b)
}

/// Is there a GPU2Pass in this folder that this installer did not put there? Then it is the earlier one or a portable copy.
fn foreign(dir: &Path, ours: Option<&Path>) -> bool {
    dir.join(EXE).is_file() && !ours.is_some_and(|o| same_dir(o, dir))
}

/// Is the program in this folder still running? Then its .exe cannot be opened for writing.
fn runs(exe: &Path) -> bool {
    exe.is_file() && std::fs::OpenOptions::new().write(true).open(exe).is_err()
}

/// Puts the new files (`name.new`) in their place. If one fails, all old ones come back: never a mixture of two versions.
fn swap(dir: &Path, names: &[&str]) -> Result<(), String> {
    let mut done: Vec<(&str, bool)> = Vec::new();
    for name in names {
        let (target, old) = (dir.join(name), dir.join(format!("{name}.old")));
        let _ = std::fs::remove_file(&old);
        let had = target.is_file();
        let r = if had { std::fs::rename(&target, &old) } else { Ok(()) };
        let r = r.and_then(|_| {
            std::fs::rename(dir.join(format!("{name}.new")), &target).inspect_err(|_| {
                if had {
                    let _ = std::fs::rename(&old, &target);
                }
            })
        });
        if let Err(e) = r {
            for (n, had) in done.iter().rev() {
                let _ = std::fs::remove_file(dir.join(n));
                if *had {
                    let _ = std::fs::rename(dir.join(format!("{n}.old")), dir.join(n));
                }
            }
            for n in names {
                let _ = std::fs::remove_file(dir.join(format!("{n}.new")));
            }
            return Err(tx(format!("{name} lässt sich nicht ersetzen: {e}"), format!("Can't replace {name}: {e}")));
        }
        done.push((name, had));
    }
    for n in names {
        let _ = std::fs::remove_file(dir.join(format!("{n}.old")));
    }
    Ok(())
}

#[derive(Serialize)]
struct Info {
    version: &'static str,
    uninstall: bool,
    dir: String,
    installed_version: Option<String>,
    gpu: Option<String>,
    nvidia_driver: bool,
    /// Space the installation takes, in MB
    mb: u64,
}

/// Size of a packed file after unpacking: gzip keeps it in the last four bytes.
fn unpacked(gz: &[u8]) -> u64 {
    gz.last_chunk::<4>().map_or(0, |b| u32::from_le_bytes(*b) as u64)
}

/// All files and the copy of the installer that uninstalls
fn space_mb() -> u64 {
    let own = std::env::current_exe().and_then(|p| p.metadata()).map_or(0, |m| m.len());
    (PAYLOAD.iter().map(|(_, gz)| unpacked(gz)).sum::<u64>() + own) / 1_000_000
}

#[tauri::command]
fn info() -> Info {
    let uninstall = has("--uninstall");
    let installed = reg_value("InstallLocation").filter(|d| Path::new(d).join(EXE).is_file());
    let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    Info {
        version: env!("CARGO_PKG_VERSION"),
        uninstall,
        installed_version: installed.as_ref().and_then(|_| reg_value("DisplayVersion")),
        dir: installed.unwrap_or_else(|| default_dir().to_string_lossy().into_owned()),
        gpu: if uninstall { None } else { gpu_name() },
        nvidia_driver: Path::new(&system).join("System32").join("nvcuda.dll").is_file(),
        mb: space_mb(),
    }
}

#[derive(Clone, Serialize)]
struct Progress {
    pct: f64,
    file: String,
}

/// Counts how many packed bytes have been read, for the progress bar.
struct Counting<'a> {
    data: &'a [u8],
    pos: usize,
}
impl Read for Counting<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = buf.len().min(self.data.len() - self.pos);
        buf[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

fn quote(p: &Path) -> String {
    format!("'{}'", p.to_string_lossy().replace('\'', "''"))
}

/// PowerShell that creates the wanted shortcuts and removes the others, but only ever our own. If "GPU2Pass" already belongs to another
/// program (the earlier GPU2Pass), ours is called "GPU2Pass 2". One that version 1 made gets the new name.
fn shortcuts(exe: &Path, desktop: bool, startmenu: bool) -> String {
    let info = tx("Videos mit der Grafikkarte verkleinern", "Shrink videos on your graphics card");
    format!(
        "$w = New-Object -ComObject WScript.Shell; $t = {t}\n\
         foreach ($x in @(@('Desktop', ${desktop}), @('Programs', ${startmenu}))) {{\n\
           $dir = [Environment]::GetFolderPath($x[0]); $l = 'GPU2Pass', 'GPU2Pass 2', 'GPU2Pass 1' | ForEach-Object {{ Join-Path $dir \"$_.lnk\" }}\n\
           $own = @($l | Where-Object {{ (Test-Path -LiteralPath $_) -and $w.CreateShortcut($_).TargetPath -eq $t }})\n\
           if ($own -contains $l[2] -and -not (Test-Path -LiteralPath $l[1])) {{ Move-Item -LiteralPath $l[2] $l[1]; $own = @($own | Where-Object {{ $_ -ne $l[2] }}) + $l[1] }}\n\
           if (-not $x[1]) {{ foreach ($f in $own) {{ Remove-Item -LiteralPath $f }} }}\n\
           elseif (-not $own) {{\n\
             $f = $l | Where-Object {{ -not (Test-Path -LiteralPath $_) }} | Select-Object -First 1\n\
             if ($f) {{ $s = $w.CreateShortcut($f); $s.TargetPath = $t; $s.WorkingDirectory = Split-Path $t; $s.IconLocation = $t + ',0'; $s.Description = '{info}'; $s.Save() }}\n\
           }}\n\
         }}\n",
        t = quote(exe)
    )
}

fn powershell(script: &str) {
    let _ = hidden("powershell").args(["-NoProfile", "-NonInteractive", "-Command", script]).status();
}

fn running() -> String {
    tx("GPU2Pass läuft gerade. Bitte das Programm schließen und nochmal versuchen.", "GPU2Pass is running. Please close it and try again.")
}

fn do_install(report: &dyn Fn(Progress), dir: &Path, desktop: bool, startmenu: bool) -> Result<(), String> {
    if !dir.is_absolute() {
        return Err(tx("Bitte einen vollständigen Ordner angeben (z. B. C:\\Programme\\GPU2Pass).", "Please enter a full folder path (e.g. C:\\Programs\\GPU2Pass)."));
    }
    let ours = reg_value("InstallLocation").map(PathBuf::from);
    if foreign(dir, ours.as_deref()) {
        return Err(tx(
            "In diesem Ordner liegt schon ein anderes GPU2Pass. Bitte einen eigenen Ordner wählen, dann laufen beide nebeneinander.",
            "There is already another GPU2Pass in this folder. Please choose a separate folder, then both work side by side.",
        ));
    }
    let folder = |p: &Path| std::fs::create_dir_all(p).map_err(|e| tx(format!("Ordner {} lässt sich nicht anlegen: {e}", p.display()), format!("Can't create folder {}: {e}", p.display())));
    folder(dir)?;
    let exe = dir.join(EXE);
    if runs(&exe) {
        return Err(running());
    }
    let total: usize = PAYLOAD.iter().map(|(_, d)| d.len()).sum();
    let (mut done, mut size_kb) = (0usize, 0u64);
    for (name, data) in PAYLOAD {
        folder(dir.join(name).parent().unwrap_or(dir))?;
        let mut gz = flate2::read::GzDecoder::new(Counting { data, pos: 0 });
        let mut out = std::fs::File::create(dir.join(format!("{name}.new"))).map_err(|e| tx(format!("{name} lässt sich nicht schreiben: {e}"), format!("Can't write {name}: {e}")))?;
        let mut buf = vec![0u8; 1 << 20];
        let mut last = std::time::Instant::now();
        loop {
            let n = gz.read(&mut buf).map_err(|e| tx(format!("{name} ist im Installer beschädigt: {e}"), format!("{name} is damaged inside the installer: {e}")))?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n]).map_err(|e| tx(format!("{name}: {e} (Platte voll?)"), format!("{name}: {e} (disk full?)")))?;
            size_kb += n as u64 / 1024;
            if last.elapsed().as_millis() > 40 {
                last = std::time::Instant::now();
                report(Progress { pct: (done + gz.get_ref().pos) as f64 / total as f64 * 92.0, file: name.to_string() });
            }
        }
        done += data.len();
    }
    swap(dir, &PAYLOAD.iter().map(|(n, _)| *n).collect::<Vec<_>>())?;

    report(Progress { pct: 94.0, file: tx("Programm zum Entfernen", "Uninstaller") });
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    let uninstaller = dir.join(UNINSTALLER);
    if !same_dir(&me, &uninstaller) {
        std::fs::copy(&me, &uninstaller).map_err(|e| tx(format!("{UNINSTALLER} lässt sich nicht anlegen: {e}"), format!("Can't create {UNINSTALLER}: {e}")))?;
    }
    // Moved to another folder: the program in the old one would have no entry any more, so it goes
    if let Some(old) = ours.filter(|o| !same_dir(o, dir) && !runs(&o.join(EXE))) {
        remove_files(&old, &|_| {});
        let _ = std::fs::remove_file(old.join(UNINSTALLER));
        let _ = std::fs::remove_dir(&old); // only if empty
        powershell(&shortcuts(&old.join(EXE), false, false));
    }
    report(Progress { pct: 96.0, file: tx("Verknüpfungen", "Shortcuts") });
    powershell(&shortcuts(&exe, desktop, startmenu));

    report(Progress { pct: 98.0, file: tx("Eintrag unter „Apps“", "Entry under “Apps”") });
    let d = dir.to_string_lossy().trim_end_matches('\\').to_string();
    let entries: [(&str, &str, String); 11] = [
        ("DisplayName", "REG_SZ", "GPU2Pass 2".into()),
        ("DisplayVersion", "REG_SZ", env!("CARGO_PKG_VERSION").into()),
        ("Publisher", "REG_SZ", "Baturnatur".into()),
        ("URLInfoAbout", "REG_SZ", env!("CARGO_PKG_REPOSITORY").into()),
        ("DisplayIcon", "REG_SZ", format!("{d}\\{EXE}")),
        ("InstallLocation", "REG_SZ", d.clone()),
        ("UninstallString", "REG_SZ", format!("\"{d}\\{UNINSTALLER}\" --uninstall")),
        ("QuietUninstallString", "REG_SZ", format!("\"{d}\\{UNINSTALLER}\" --uninstall --silent")),
        ("EstimatedSize", "REG_DWORD", size_kb.to_string()),
        ("NoModify", "REG_DWORD", "1".into()),
        ("NoRepair", "REG_DWORD", "1".into()),
    ];
    for (name, kind, value) in entries {
        hidden("reg")
            .args(["add", REG_KEY, "/v", name, "/t", kind, "/d", &value, "/f"])
            .status()
            .map_err(|e| tx(format!("Eintrag unter „Apps“ fehlgeschlagen: {e}"), format!("Entry under “Apps” failed: {e}")))?;
    }
    report(Progress { pct: 100.0, file: String::new() });
    Ok(())
}

/// Only what this installer put there. Anything else in the folder stays.
fn remove_files(dir: &Path, report: &dyn Fn(Progress)) {
    for (i, (name, _)) in PAYLOAD.iter().enumerate() {
        report(Progress { pct: i as f64 / PAYLOAD.len() as f64 * 90.0, file: name.to_string() });
        let _ = std::fs::remove_file(dir.join(name));
    }
    let _ = std::fs::remove_dir(dir.join("Licenses")); // only if empty
}

/// Settings and lists in %LOCALAPPDATA%\GPU2Pass-Source stay, in case someone comes back.
fn do_uninstall(report: &dyn Fn(Progress)) -> Result<(), String> {
    let dir = PathBuf::from(reg_value("InstallLocation").ok_or_else(|| tx("GPU2Pass ist nicht (mehr) installiert.", "GPU2Pass is not installed (any more)."))?);
    let exe = dir.join(EXE);
    if runs(&exe) {
        return Err(running());
    }
    powershell(&shortcuts(&exe, false, false)); // first: compares with the path of the program
    remove_files(&dir, report);
    let _ = hidden("reg").args(["delete", REG_KEY, "/f"]).status();
    // A script in the background deletes the running Uninstall.exe and the folder (if empty) as soon as the window is closed:
    // it tries once a second, for two minutes at most, and then deletes itself.
    let d = dir.to_string_lossy();
    let script = std::env::temp_dir().join("gpu2pass-source-cleanup.cmd");
    let body = format!(
        "@echo off\r\nchcp 65001 >nul\r\nset n=0\r\n:a\r\nping -n 2 127.0.0.1 >nul\r\ndel /f /q \"{d}\\{UNINSTALLER}\" 2>nul\r\n\
         set /a n+=1\r\nif exist \"{d}\\{UNINSTALLER}\" if %n% lss 120 goto a\r\nrmdir \"{d}\" 2>nul\r\n(goto) 2>nul & del \"%~f0\"\r\n"
    );
    if std::fs::write(&script, body).is_ok() {
        let _ = hidden("cmd").arg("/c").arg(&script).current_dir(std::env::temp_dir()).spawn();
    }
    report(Progress { pct: 100.0, file: String::new() });
    Ok(())
}

#[tauri::command]
async fn install(app: tauri::AppHandle, dir: String, desktop: bool, startmenu: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || do_install(&|p| drop(app.emit("progress", p)), Path::new(dir.trim()), desktop, startmenu)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn uninstall(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || do_uninstall(&|p| drop(app.emit("progress", p)))).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn launch(app: tauri::AppHandle, dir: String) -> Result<(), String> {
    let dir = PathBuf::from(dir.trim());
    Command::new(dir.join(EXE))
        .current_dir(&dir)
        .creation_flags(DETACHED)
        .spawn()
        .map_err(|e| tx(format!("GPU2Pass ließ sich nicht starten: {e}"), format!("GPU2Pass could not be started: {e}")))?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn quit(app: tauri::AppHandle) {
    app.exit(0);
}

/// Without a window. Exit code 0 = everything worked, otherwise the reason is in %TEMP%\gpu2pass-setup.log.
fn silent() -> i32 {
    let args: Vec<_> = std::env::args_os().collect();
    let dir = args.iter().position(|a| a == "--dir").and_then(|i| args.get(i + 1)).map(PathBuf::from);
    let r = if has("--uninstall") {
        do_uninstall(&|_| {})
    } else {
        let dir = dir.or_else(|| reg_value("InstallLocation").map(PathBuf::from)).unwrap_or_else(default_dir);
        do_install(&|_| {}, &dir, !has("--no-desktop"), !has("--no-startmenu"))
    };
    match r {
        Ok(()) => 0,
        Err(e) => {
            let _ = std::fs::write(std::env::temp_dir().join("gpu2pass-setup.log"), e);
            1
        }
    }
}

fn main() {
    if has("--silent") {
        std::process::exit(silent());
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(language::plugin())
        .invoke_handler(tauri::generate_handler![info, install, uninstall, launch, quit])
        .setup(|app| {
            if let Some(w) = app.get_webview_window("setup") {
                let _ = w.set_focus();
            }
            Ok(())
        })
        .run(tauri::generate_context!("setup/tauri.conf.json"))
        .expect("The installer of GPU2Pass could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("gpu2pass-setup-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// The size shown comes from the packed files themselves.
    #[test]
    fn size_is_right() {
        for (name, gz) in PAYLOAD {
            let n = std::io::copy(&mut flate2::read::GzDecoder::new(*gz), &mut std::io::sink()).unwrap();
            assert_eq!(unpacked(gz), n, "{name}");
        }
        assert_eq!(unpacked(&[1, 2]), 0);
    }

    /// After swapping everything is new or everything is old.
    #[test]
    fn swapping_all_or_nothing() {
        let d = folder("swap");
        let read = |n: &str| std::fs::read_to_string(d.join(n)).unwrap_or_default();
        for n in ["a", "c"] {
            std::fs::write(d.join(n), "old").unwrap();
        }
        for n in ["a", "b"] {
            std::fs::write(d.join(format!("{n}.new")), "new").unwrap();
        }
        assert!(swap(&d, &["a", "b", "c"]).is_err(), "c.new is missing");
        assert_eq!((read("a"), read("b"), read("c")), ("old".into(), "".into(), "old".into()));
        for n in ["a", "b", "c"] {
            std::fs::write(d.join(format!("{n}.new")), "new").unwrap();
        }
        swap(&d, &["a", "b", "c"]).unwrap();
        assert_eq!((read("a"), read("b"), read("c")), ("new".into(), "new".into(), "new".into()));
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 3, "no .old or .new left");
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// Never into the folder of the earlier GPU2Pass, but over our own installation.
    #[test]
    fn another_gpu2pass_is_left_alone() {
        let d = folder("foreign");
        assert!(!foreign(&d, None), "empty folder");
        std::fs::write(d.join(EXE), "x").unwrap();
        assert!(foreign(&d, None) && foreign(&d, Some(&d.join("other"))));
        let slash = PathBuf::from(format!("{}\\", d.to_string_lossy().to_uppercase()));
        assert!(!foreign(&d, Some(&slash)));
        std::fs::remove_dir_all(&d).unwrap();
    }
}
