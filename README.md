# GPU2Pass

Quality targeted video encoding on NVIDIA cards, by [Baturnatur](https://github.com/B4turnatur).

You say how good the result has to look. GPU2Pass measures the picture with **CVVDP while NVENC is still encoding it** and steers the
running encoder with that score. Pieces that miss the target get a second, planned pass. AV1, HEVC and H.264, SDR and HDR.

This is GPU2Pass, rebuilt as free and open source software and cut down to encoding and the library. The earlier closed program with editor and
recording (up to version 7.5) is a separate one, you find it [here](https://github.com/B4turnatur/GPU2Pass).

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
gpu2pass.exe shrink clip.mp4                       CVVDP 9.55, the default
gpu2pass.exe shrink clip.mp4 --cvvdp 9.7 --format hevc
gpu2pass.exe shrink clip.mp4 --vmaf 93             VMAF 0.6.1 instead
gpu2pass.exe shrink clip.mp4 --ssimu2 60           SSIMULACRA 2 instead
gpu2pass.exe --help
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

## Measured

GPU2Pass doesn't make the smallest files, it makes them fast and steers them towards the score you ask for. Five clips of 30 seconds, all AV1 with 10 bit,
each program at five or more quality levels. Then we compared **the size each one needs for the same score**. Plus means GPU2Pass needs more:

| Average score | against HandBrake NVENC | against HandBrake SVT-AV1 |
|---|---|---|
| CVVDP | +4 % | +23 % |
| VMAF | +14 % | +15 % |
| VMAF NEG | +14 % | +12 % |
| SSIMULACRA 2 | +8 % | +7 % |
| Butteraugli | +10 % | +8 % |

| Weakest 5 % of the seconds | against HandBrake NVENC | against HandBrake SVT-AV1 |
|---|---|---|
| CVVDP | 0 % | +25 % |
| VMAF | +19 % | +17 % |
| VMAF NEG | +20 % | +18 % |
| SSIMULACRA 2 | +2 % | +14 % |
| Butteraugli | +4 % | +15 % |

| 30 seconds at the same size, time to finish | GPU2Pass | HandBrake NVENC | HandBrake SVT-AV1 |
|---|---|---|---|
| Fast game, 2560×1440, 120 fps | 6.6 s | 14.0 s | 40.8 s |
| Fast game, 2560×1440, 60 fps | 3.5 s | 7.5 s | 19.3 s |
| Charge, 3840×1608, 24 fps | 3.1 s | 6.0 s | 12.9 s |
| Wing It!, 1920×1080, 24 fps | 1.9 s | 2.4 s | 4.7 s |
| Tears of Steel, 1920×800, 24 fps | 2.0 s | 2.1 s | 3.3 s |

The lead is large with big, fast video. With small 24 fps clips it shrinks to nothing, probably because starting up takes up more of the time there.

- GPU2Pass 1.0.0 with default settings and CVVDP 9.3 to 9.75, HandBrake with NVENC "medium" and SVT-AV1 preset 6, both constant quality.
- Clips: two recordings of a fast game (2560×1440, 60 and 120 fps), Tears of Steel, Wing It! and Charge (24 fps, 800 to 1608 lines).
- With the default target of 9.55 the finished clips scored between 9.31 and 9.58, measured afterwards with a different tool (Vship).
  The game clips came out lowest.
- The weakest seconds differ a lot from clip to clip: against NVENC with CVVDP from 14 % smaller to 38 % larger.
- Averages over the overlapping range of the curves, straight lines between the points over the logarithm of the size. One computer, RTX 5070 Ti.

If size is all that counts, use SVT-AV1. If you want to set a quality target and don't want to wait, this is for you.

## Known weak spots

- It runs the fast NVENC presets without lookahead. That is where most of the extra size above comes from.
- It reacts, it doesn't look ahead. After a hard cut the first pictures still use the old quality level.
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

Messages, class names in the window and the names in saved files and between the window and the Rust code are still German, see the glossary in
ENGINE.md. The window itself is in English and German.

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

| Check | What it does |
|---|---|
| `cargo test` | everything in Rust that needs no graphics card |
| `node tools/bench_test.mjs` | calculations of the test bench |
| `node tools/check_translations.mjs` | German texts without an English entry in `ui/lang` |
| `node --expose-internals tools/check_names.cjs` | names in the window that don't exist, commands that Rust doesn't know |

## License and credit

Copyright (C) 2026 Baturnatur. [GPL-3.0](LICENSE) with [additional terms](ADDITIONAL-TERMS.md):

- You may use, change and pass on GPU2Pass. If you pass on a changed version, its source has to be available under the same license.
- **Keep the author credited.** Programs that contain this code show "Based on GPU2Pass by Baturnatur" where users can see it.
- Give your own version its own name.

Did the ideas help you in your own encoder or paper? No license forces you to say so, but a mention is appreciated.
[CITATION.cff](CITATION.cff) has everything you need.

Libraries by others keep their licenses, see [licenses/README.txt](licenses/README.txt).
