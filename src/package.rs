// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Running as an app from the Microsoft Store (MSIX, built by `store.ps1`). It is the same .exe as everywhere else, it notices by itself
//! that it sits in a package. Three things differ there: its data has a folder of its own, other programs start it through the short
//! command, because the path of the package changes with every version, and it always takes the ffmpeg that came with it.
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// Also in store/AppxManifest.xml.
const COMMAND: &str = "gpu2pass.exe";

#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentPackageFamilyName(len: *mut u32, name: *mut u16) -> i32;
    fn GetCurrentPackagePath(len: *mut u32, path: *mut u16) -> i32;
}

fn ask(f: unsafe extern "system" fn(*mut u32, *mut u16) -> i32) -> Option<String> {
    let mut buffer = [0u16; 1024];
    let mut len = buffer.len() as u32;
    // SAFETY: `len` is the size of the buffer in characters, it comes back as the length including the zero at the end.
    (unsafe { f(&mut len, buffer.as_mut_ptr()) } == 0).then(|| String::from_utf16_lossy(&buffer[..(len as usize).saturating_sub(1)]))
}

struct Package {
    folder: PathBuf,
    family: String,
}

/// None = started without a package, or the package is only inherited: what another Store app starts carries the name of that app.
fn package() -> Option<&'static Package> {
    static PACKAGE: OnceLock<Option<Package>> = OnceLock::new();
    PACKAGE.get_or_init(|| {
        let folder = std::env::current_exe().ok()?.parent()?.to_path_buf();
        let same = Path::new(&ask(GetCurrentPackagePath)?).canonicalize().ok()? == folder.canonicalize().ok()?;
        Some(Package { folder, family: same.then(|| ask(GetCurrentPackageFamilyName)).flatten()? })
    }).as_ref()
}

/// The folder of the program, only inside our own package.
pub fn folder() -> Option<&'static Path> {
    package().map(|p| p.folder.as_path())
}

fn local() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).filter(|p| p.is_absolute())
}

/// The folder of the package with its real path. Windows would quietly redirect new files in any other folder below AppData, so that
/// Explorer and other programs could not find them. It goes away when the app is uninstalled.
pub fn data_dir() -> Option<PathBuf> {
    Some(local()?.join("Packages").join(&package()?.family).join(r"LocalCache\GPU2Pass"))
}

/// How other programs and saved batch files start GPU2Pass.
pub fn command() -> Result<PathBuf, String> {
    match local().filter(|_| package().is_some()) {
        Some(l) => Ok(l.join(r"Microsoft\WindowsApps").join(COMMAND)),
        None => std::env::current_exe().map_err(|e| e.to_string()),
    }
}

/// The app from the Store and the installed or portable program may run side by side.
pub fn running_name() -> &'static str {
    if package().is_some() { "Local\\GPU2Pass-Store-running" } else { "Local\\GPU2Pass-Source-running" }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The test is never our package, even when another Store app has started it.
    #[test]
    fn outside_of_a_package_nothing_changes() {
        assert!(folder().is_none() && data_dir().is_none());
        assert_eq!(command().unwrap(), std::env::current_exe().unwrap());
        assert_eq!(running_name(), "Local\\GPU2Pass-Source-running");
    }
}
