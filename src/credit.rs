// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Every video this program encodes says so in its details: "GPU2Pass Open 1.0.0, github.com/…". Can be switched off
//! (settings, `--no-tag`). It never touches title, comment or other details that belong to the user, and never the picture data.
//!
//! Where it goes, as the muxers of ffmpeg write it:
//!  * `encoding_tool` of the file: MKV "writing application", MP4 "©too". This is the field for the program that made a file.
//!  * `encoder` of the video track: a normal tag in MKV. MP4 keeps it as the compressor name, which has room for 31 characters.

use serde_json::Value;
use std::path::Path;
use std::process::Command;

const NAME: &str = "GPU2Pass";

/// Program and version. Fits into the 31 characters of MP4.
fn short() -> String {
    format!("{NAME} Open {}", env!("CARGO_PKG_VERSION"))
}

pub fn text() -> String {
    format!("{}, {}", short(), env!("CARGO_PKG_REPOSITORY").trim_start_matches("https://"))
}

/// Adds the entry to an ffmpeg command that writes `target`. Has to come after `-map_metadata`.
pub fn add(target: &Path, c: &mut Command) {
    let track = if crate::jobs::ext_of(target) == "mkv" { text() } else { short() };
    c.args(["-metadata".into(), format!("encoding_tool={}", text()), "-metadata:s:v:0".into(), format!("encoder={track}")]);
}

/// Did GPU2Pass encode this video? `file` and `track` are the tags ffprobe reports.
pub fn is_ours(file: &Value, track: &Value) -> bool {
    [file, track].iter().filter_map(|t| t.as_object()).flatten().any(|(k, v)| k.eq_ignore_ascii_case("encoder") && v.as_str().is_some_and(|v| v.starts_with(NAME)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ff::{self, Ctx};
    use crate::jobs::{self, tests::JOB, Job, Sink};
    use serde_json::json;
    use std::path::PathBuf;

    struct Quiet;
    impl Sink for Quiet {
        fn progress(&self, _: &str, _: f64, _: &str) {}
        fn log(&self, _: &str) {}
    }

    #[test]
    fn names_program_version_and_address() {
        assert_eq!(text(), format!("GPU2Pass Open {}, github.com/B4turnatur/GPU2Pass-Open", env!("CARGO_PKG_VERSION")));
        assert!(short().len() <= 31, "MP4 cuts longer names off");
    }

    #[test]
    fn recognises_its_own_files() {
        assert!(is_ours(&json!({ "ENCODER": "Lavf63" }), &json!({ "ENCODER": text() })));
        assert!(is_ours(&json!({ "encoder": text() }), &Value::Null));
        assert!(!is_ours(&json!({ "encoder": "Lavf63", "title": "GPU2Pass" }), &json!({ "encoder": "Lavc av1_nvenc" })));
        assert!(!is_ours(&Value::Null, &Value::Null));
    }

    /// Encodes for real, with NVENC. Skipped without ffmpeg or a graphics card.
    #[test]
    fn entry_in_mkv_and_mp4_and_nothing_else_changes() {
        let Ok(t) = ff::find_tools(None) else { return };
        if t.encoders.iter().all(|e| e != "hevc_nvenc") {
            return;
        }
        let dir = std::env::temp_dir().join(format!("g2p-credit-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let run = |args: &[&str], out: &Path| {
            let mut c = ff::cmd(&t.ffmpeg);
            c.args(jobs::BASE_ARGS).args(args).arg(out);
            ff::run(None, c).unwrap().stdout
        };
        let src = dir.join("src.mp4");
        run(&["-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=2", "-f", "lavfi", "-i", "sine=440:d=2", "-c:v", "mpeg4", "-q:v", "2", "-c:a", "aac", "-metadata", "title=My title", "-metadata", "comment=My comment"], &src);
        let tags = |p: &Path| -> (Value, Value) {
            let mut c = ff::cmd(&t.ffprobe);
            c.args(["-v", "error", "-show_format", "-show_streams", "-select_streams", "v:0", "-of", "json"]).arg(p);
            let d: Value = serde_json::from_str(&ff::run(None, c).unwrap().stdout).unwrap();
            (d["format"]["tags"].clone(), d["streams"][0]["tags"].clone())
        };
        let get = |v: &Value, k: &str| v.as_object().and_then(|o| o.iter().find(|(n, _)| n.eq_ignore_ascii_case(k))).and_then(|(_, v)| v.as_str()).unwrap_or_default().to_string();
        let packets = |p: &Path| {
            let mut c = ff::cmd(&t.ffmpeg);
            c.args(jobs::BASE_ARGS).arg("-i").arg(p).args(["-map", "0:v:0", "-c", "copy", "-f", "hash", "-hash", "md5", "-"]);
            ff::run(None, c).unwrap().stdout
        };
        let job = |mode: &str, ext: &str, tag: bool| -> PathBuf {
            let mut j: Job = serde_json::from_str(JOB).unwrap();
            assert!(j.tag, "on unless switched off, also in older lists");
            let out = dir.join(format!("{mode}-{tag}.{ext}"));
            (j.input, j.output, j.mode, j.tag) = (src.to_string_lossy().into(), out.to_string_lossy().into(), mode.into(), tag);
            j.video.codec = "hevc".into();
            jobs::run_job(&t, &Ctx::default(), &j, &Quiet).unwrap();
            out
        };
        for ext in ["mkv", "mp4"] {
            let (with, without, cut) = (job("simple", ext, true), job("simple", ext, false), job("copy", ext, true));
            let (file, track) = tags(&with);
            assert_eq!(get(&track, "encoder"), if ext == "mkv" { text() } else { short() }, "{ext}");
            assert!(std::fs::read(&with).unwrap().windows(text().len()).any(|w| w == text().as_bytes()), "{ext}: whole text");
            assert!(is_ours(&file, &track) && ff::probe(&t, None, &with).unwrap().by_gpu2pass, "{ext}");
            for p in [&with, &without, &cut] {
                let (file, track) = tags(p);
                assert_eq!((get(&file, "title"), get(&file, "comment")), ("My title".into(), "My comment".into()), "{}", p.display());
                assert!(p == &with || !is_ours(&file, &track) && !ff::probe(&t, None, p).unwrap().by_gpu2pass, "{}", p.display());
            }
            assert_eq!(packets(&with), packets(&without), "{ext}: same picture data");
            // Encoded again without the entry: the old one must not come along from the source
            let mut j: Job = serde_json::from_str(JOB).unwrap();
            let again = dir.join(format!("again.{ext}"));
            (j.input, j.output, j.tag, j.video.codec) = (with.to_string_lossy().into(), again.to_string_lossy().into(), false, "hevc".into());
            jobs::run_job(&t, &Ctx::default(), &j, &Quiet).unwrap();
            assert!(!ff::probe(&t, None, &again).unwrap().by_gpu2pass, "{ext}: {:?}", tags(&again));
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
