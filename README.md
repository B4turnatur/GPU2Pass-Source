# GPU2Pass Open

Quality targeted video encoding on NVIDIA cards, by [Baturnatur](https://github.com/B4turnatur).

You say how good the result has to look. GPU2Pass Open measures the picture with **CVVDP while NVENC is still encoding it** and steers the
running encoder with that score. Pieces that miss the target get a second, planned pass. AV1, HEVC and H.264, SDR and HDR.

This is the free and open edition of [GPU2Pass](https://github.com/B4turnatur/GPU2Pass), cut down to encoding and the library.

## What's in it

- **Shrink:** quality target, size limit, constant quality or bitrate, trimming, cropping, rotating, audio tracks, HDR
- **Target size:** fit one or many videos below a limit in MB, compare several versions of your own video first
- **Library:** find, sort and compare your videos
- **Watch:** new videos in a folder are encoded on their own, each folder with its own settings
- **Test bench:** try several quality levels on a short piece, a blind test, a speed test for your card, quality reports
- **Comparison:** original and result side by side, picture by picture
- **Command line** for your own scripts

No AI features, no account, no telemetry.

## Command line

```
gpu2pass-open.exe shrink clip.mp4                       CVVDP 9.55, the default
gpu2pass-open.exe shrink clip.mp4 --cvvdp 9.7 --format hevc
gpu2pass-open.exe shrink clip.mp4 --vmaf 93             VMAF 0.6.1 instead
gpu2pass-open.exe shrink clip.mp4 --ssimu2 60           SSIMULACRA 2 instead
gpu2pass-open.exe --help
```

## Which metric?

| | CVVDP (default) | VMAF | SSIMULACRA 2 |
|---|---|---|---|
| Usual target | 9.55 | 93 | 60 |
| Pictures measured | every 3rd, fewer above 75 fps | every one | every 3rd |
| Made for HDR | yes | no | no, falls back to VMAF |
| Limits | up to 240 fps, above that VMAF | | fast games get much larger |

CVVDP 9.55 and VMAF 93 give files of about the same size. CVVDP costs some speed. In a small blind test with one viewer CVVDP won on two of
three films, on two clips of a fast game it was VMAF or a tie. So try both on your own material.

## Known weak spots

- It reacts, it doesn't look ahead. After a hard cut the first pictures still use the old quality level.
- It runs the fast NVENC presets without lookahead. That is fast, not the most efficient NVENC can do.
- Compared at the same file size, the average is about the same as plain constant quality NVENC. The gain is speed and fewer weak moments.
  This is an estimate from a few clips, not a proper test yet.
- Tested on one computer with an RTX 5070 Ti. Reports from other cards are very welcome.

## Where to look

| What | Where |
|---|---|
| How it works, with pointers into the code | [docs/ENGINE.md](docs/ENGINE.md) |
| Decode, encode, measure, control loop (C++) | [native/g2pnv.cpp](native/g2pnv.cpp), start at `run_job` and the lambda `control` |
| Splitting, scheduling, second pass (Rust) | [src/smart/turbo.rs](src/smart/turbo.rs), [src/smart/pool.rs](src/smart/pool.rs) |
| CVVDP on the card (CUDA) | [native/cvvdp](native/cvvdp) |
| SSIMULACRA 2 on the card (CUDA) | [native/ssimu2.cu](native/ssimu2.cu), [native/ssimu2.h](native/ssimu2.h) |
| Changes to libvmaf | [native/libvmaf/one-stream.patch](native/libvmaf/one-stream.patch) |
| Window (plain HTML, CSS, JS) | [ui/](ui) |

Messages and the names in saved files and between the window and the Rust code are still German, see the glossary in ENGINE.md.

## Requirements

- Windows 10 or 11, driver 610 or newer
- GeForce GTX 16 or newer, for AV1 an RTX 40 or newer

## Build

Changes to the app or the scheduling (Rust, UI) only need [Rust](https://rustup.rs): `cargo build --release`.

`build.ps1` also builds the GPU helper `g2pnv.exe` and puts everything into `dist\`. That needs Visual Studio 2022 Build Tools, CUDA Toolkit
12.8, LGPL FFmpeg DLLs with import libraries, nv-codec-headers and the patched libvmaf 3.2.0. The scripts in [native/libvmaf](native/libvmaf)
expect `C:\ffmpeg-frei-build` and `C:\ffmpeg-frei-lgpl`, so adjust the paths:

1. Copy the libvmaf sources to `src\vmaf-g2p` and run `patch -p1 < one-stream.patch` in there.
2. Put `pthread.h` into `pthread-klein\` (a tiny replacement for pthread-win32).
3. `python adapt.py src\vmaf-g2p`, then `vmaf.bat g2p`

`cargo test` runs the tests that need no graphics card, `node tools/bench_test.mjs` checks the calculations of the test bench.

## License and credit

Copyright (C) 2026 Baturnatur. [GPL-3.0](LICENSE) with [additional terms](ADDITIONAL-TERMS.md):

- You may use, change and pass on GPU2Pass Open. If you pass on a changed version, its source has to be available under the same license.
- **Keep the author credited.** Programs that contain this code show "Based on GPU2Pass by Baturnatur" where users can see it.
- Give your own version its own name.

Did the ideas help you in your own encoder or paper? No license forces you to say so, but a mention is appreciated.
[CITATION.cff](CITATION.cff) has everything you need.

Libraries by others keep their licenses, see [licenses/README.txt](licenses/README.txt).
