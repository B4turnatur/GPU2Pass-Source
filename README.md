<div align="center">

<img src="docs/images/banner.png" alt="GPU2Pass: Big videos. Small files. Next to it the window with queue, preview and timeline." width="100%">

<br><br>

[![Version](https://img.shields.io/github/v/release/B4turnatur/GPU2Pass-Source?style=flat-square&label=Version&color=a8e85a)](https://github.com/B4turnatur/GPU2Pass-Source/releases/latest)
![License](https://img.shields.io/badge/License-GPL--3.0-1c1c1c?style=flat-square)
![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-1c1c1c?style=flat-square)
![NVIDIA](https://img.shields.io/badge/NVIDIA-NVENC-1c1c1c?style=flat-square)
![Formats](https://img.shields.io/badge/AV1-HEVC%20%7C%20H.264-1c1c1c?style=flat-square)

<a href="https://www.gpu2pass.com/download"><img src="https://img.shields.io/badge/Download%20installer-a8e85a?style=for-the-badge" alt="Download the installer" height="38"></a>
&nbsp;
<a href="https://www.gpu2pass.com/portable"><img src="https://img.shields.io/badge/Portable%20ZIP-3a3a3a?style=for-the-badge" alt="Download the portable ZIP" height="38"></a>

**[www.gpu2pass.com](https://www.gpu2pass.com)**

[Get started](#get-started) · [What's in it](#whats-in-it) · [Measured](#measured-honestly) · [How it works](docs/ENGINE.md) · [Build](#build) · [License and credit](#license-and-credit)

</div>

GPU2Pass shrinks videos on your NVIDIA card. You say how good the result has to look, it measures the picture with **CVVDP while NVENC is still encoding** and steers
the running encoder with that score. AV1, HEVC and H.264, SDR and HDR. Free and open source, by **[Baturnatur](https://github.com/B4turnatur)**.

<img src="docs/images/shrink.webp" alt="The Shrink area: four videos went from 378.6 MB to 25 MB, the measured quality is next to each one." width="100%">

## Get started

| | Installer | Portable |
|---|---|---|
| **Download** | [GPU2Pass-setup.exe](https://www.gpu2pass.com/download) | [GPU2Pass-portable.zip](https://www.gpu2pass.com/portable) |
| **How** | run it, no admin rights needed | unzip the folder, start `GPU2Pass.exe` |
| **Settings** | in `%LOCALAPPDATA%\GPU2Pass-Source` | in the `data` folder next to the program |
| **For** | everyday use, Start menu, "Apps" entry | USB sticks, trying it out, leaving no trace |

Then drag your videos into the window and press **Start**. The small file appears next to the original, which stays untouched.

| Graphics card | AV1 | HEVC | H.264 |
|---|:-:|:-:|:-:|
| GeForce RTX 50 and RTX 40 | ✅ | ✅ | ✅ |
| GeForce RTX 30, RTX 20 and GTX 16 | – | ✅ | ✅ |
| GeForce GTX 10 and older | – | – | – |

Windows 10 or 11 with NVIDIA driver 610 or newer. So far it has only been tested on an RTX 5070 Ti, a short
[report about your card](https://github.com/B4turnatur/GPU2Pass-Source/issues/new?template=graphics-card.yml) helps a lot.

> [!NOTE]
> The program is not signed yet, so Windows may show a warning. Choose "More info", then "Run anyway". The checksums are on the
> [release page](https://github.com/B4turnatur/GPU2Pass-Source/releases/latest).

## What's in it

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/target-size.webp" alt="Target size: original and result share the picture, below is the ruler with the limits of Discord and WhatsApp"><br><b>Target size</b><br>Make one or many videos fit below a limit in MB, and see the result before you start.</td>
<td width="50%" valign="top"><img src="docs/images/compare.webp" alt="Comparison of original and result with a slider"><br><b>Comparison</b><br>Original and result frame by frame, with a slider, side by side or as a difference.</td>
</tr>
<tr>
<td valign="top"><img src="docs/images/watch.webp" alt="Watch: videos of a folder as pictures, four are done"><br><b>Watch</b><br>New videos in a folder are encoded on their own, each folder with its own settings.</td>
<td valign="top"><img src="docs/images/library.webp" alt="Library with previews of twelve videos"><br><b>Library</b><br>Find, sort and compare your videos, spot the largest, duplicate and broken ones.</td>
</tr>
<tr>
<td valign="top"><img src="docs/images/test-bench.webp" alt="Test bench: four quality levels with estimated size and score"><br><b>Test bench</b><br>Several quality levels on a short piece, a blind test, a speed test for your card, quality reports.</td>
<td valign="top"><br><b>And also</b><br><br>• quality target, percentage, bitrate or constant quality<br>• trimming, cropping, rotating, audio tracks, HDR<br>• working hours, pauses for games, carries on after a crash<br>• English and German, light and dark<br>• no account, no telemetry, never online by itself<br>• 105 of 105 test formats, from DivX and DV to ProRes and 8K</td>
</tr>
</table>

### Command line

```
GPU2Pass.exe shrink clip.mp4                       CVVDP 9.55, the default
GPU2Pass.exe shrink clip.mp4 --cvvdp 9.7 --format hevc
GPU2Pass.exe shrink clip.mp4 --vmaf 93             VMAF 0.6.1 instead
GPU2Pass.exe shrink clip.mp4 --ssimu2 60           SSIMULACRA 2 instead
GPU2Pass.exe shrink clip.mp4 --max-mb 10           as good as it gets below 10 MB
GPU2Pass.exe shrink clip.mp4 --thorough            even smaller AV1 files, takes longer
GPU2Pass.exe shrink clip.mp4 --fast                quicker for short videos, larger files
GPU2Pass.exe --help
```

The installer works without a window too: `GPU2Pass-2.1.0-setup.exe --silent [--dir FOLDER] [--no-desktop] [--no-startmenu]`, and `Uninstall.exe --uninstall --silent`.

## Measured, honestly

GPU2Pass doesn't make the smallest files, it makes them fast and steers them towards the score you ask for. Nine clips of 30 seconds, all AV1 with 10 bit, each
program at several quality levels. Then we compared **the size each one needs for the same score**. Minus means GPU2Pass 2.0.0 needs less:

| Average score, against | GPU2Pass 1.0.2 | HandBrake NVENC | SVT-AV1 preset 9 | preset 8 | preset 6 | preset 4 |
|---|---|---|---|---|---|---|
| CVVDP | −15 % | −12 % | −11 % | +1 % | +20 % | +35 % |
| VMAF | −9 % | +4 % | −16 % | −9 % | +10 % | +26 % |
| VMAF NEG | −9 % | +4 % | −16 % | −10 % | +8 % | +23 % |
| SSIMULACRA 2 | −11 % | −4 % | −25 % | −19 % | +2 % | +17 % |
| Butteraugli | −11 % | −3 % | −25 % | −17 % | +6 % | +20 % |

| Weakest 5 % of the seconds, against | GPU2Pass 1.0.2 | HandBrake NVENC | SVT-AV1 preset 9 | preset 8 | preset 6 | preset 4 |
|---|---|---|---|---|---|---|
| CVVDP | −16 % | −16 % | −2 % | +10 % | +26 % | +32 % |
| VMAF | −13 % | −14 % | −19 % | −14 % | −9 % | 0 % |
| VMAF NEG | −12 % | −12 % | −16 % | −20 % | −7 % | +2 % |
| SSIMULACRA 2 | −13 % | −4 % | −17 % | −16 % | +9 % | +18 % |
| Butteraugli | −9 % | +1 % | −11 % | −5 % | +24 % | +36 % |

| Same file size, time in seconds | 30 seconds of video, average | 2:42 min of 1440p60 | Processor |
|---|---|---|---|
| **GPU2Pass 2.0.0** | 4.9 | 17.2 | 11 % |
| GPU2Pass 1.0.2 | 3.2 | 17.8 | 9 % |
| HandBrake NVENC | 5.6 | 34.0 | 21 % |
| SVT-AV1 preset 9 | 7.7 | 54.7 | 62 % |
| SVT-AV1 preset 8 | 8.9 | 66.1 | 64 % |
| SVT-AV1 preset 6 | 12.4 | 94.9 | 63 % |
| SVT-AV1 preset 4 | 18.1 | 141.1 | 65 % |

<img src="docs/images/speed.png" alt="Time for 30 seconds of video at the same file size. Fast game at 120 fps: GPU2Pass 11.5 seconds, HandBrake NVENC 13.8, SVT-AV1 preset 6 39.4. At 60 fps: GPU2Pass 4.6 seconds, HandBrake NVENC 7.3, SVT-AV1 preset 6 18.8. Charge: GPU2Pass 4.5 seconds, HandBrake NVENC 6.1, SVT-AV1 preset 6 12.2. Wing It!: GPU2Pass 2.7 seconds, HandBrake NVENC 2.4, SVT-AV1 preset 6 4.7. Tears of Steel: GPU2Pass 3.1 seconds, HandBrake NVENC 2.0, SVT-AV1 preset 6 3.4." width="100%">

The lead is large with big, fast video. With small 24 fps clips HandBrake with NVENC is done sooner, because starting up and finding the right level take up more of
the time there.

- Default settings of GPU2Pass with CVVDP 9.3 to 9.75, HandBrake 1.12.0 with constant quality: NVENC "medium", SVT-AV1 4.3.1 tuned for "psnr" like HandBrake's own
  profiles, because SVT-AV1 did better here that way than with its default.
- Clips: four recordings of fast games (2560×1440, 60 and 120 fps), Tears of Steel, Wing It!, Charge and two parts of Big Buck Bunny. Four of the nine were
  never used while the encoder was developed.
- The clips differ a lot: against NVENC with CVVDP from 23 % smaller to 12 % larger.
- CVVDP steers GPU2Pass, which helps it with that score. So look at the others as well.
- Averages over the overlapping range of the curves, straight lines between the points over the logarithm of the size. One computer, RTX 5070 Ti.

Compared with 1.0.2 at the same setting, twelve more game recordings became 10 to 39 % smaller, 22 % on average. Part of that is a slightly lower score (0.04 CVVDP on
average, 0.16 in the weakest seconds). In a blind test with five of them one viewer saw no difference in 8 of 10 rounds and preferred the new file twice.

### With "Thorough", new in 2.1

Everything above is the default, it is the same in 2.0 and 2.1. The switch "Thorough" makes AV1 files smaller once more. Same nine clips, same method, minus means "Thorough"
needs less:

| Same score, against | GPU2Pass 2.0.0 | SVT-AV1 preset 6 |
|---|---|---|
| CVVDP | −14 % | +1 % |
| VMAF | −2 % | +8 % |
| VMAF NEG | −2 % | +7 % |
| SSIMULACRA 2 | −8 % | −5 % |
| Butteraugli | −7 % | −1 % |

| Same file size, time in seconds | Thorough | SVT-AV1 preset 6 |
|---|---|---|
| nine clips of 30 seconds, average | 9.8 | 15.3 |
| 2:42 min of 1440p60 | 43.7 | 94.3 |
| Processor | 4 to 11 % | 45 to 62 % |

- At the same setting the CVVDP score stays the same, the other scores drop a little. Two recordings of games: VMAF 88.2 to 87.3 and 86.8 to 85.2.
- Against 2.0.0 the weakest seconds need less data as well, with one exception: in one part of Big Buck Bunny they need 8 % more with SSIMULACRA 2 and 10 % more with Butteraugli.
- VMAF and VMAF NEG against SVT-AV1 are from seven of the nine clips. Each time was taken once. There was no blind test for "Thorough" yet.

If size is all that counts, use SVT-AV1 with a low preset. If you want to set a quality target and don't want to wait, this is for you.

All curves, for every clip and metric: [gpu2pass.com/benchmarks](https://www.gpu2pass.com/benchmarks)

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

- It runs the fast NVENC presets without lookahead. SVT-AV1 with a low preset stays clearly smaller.
- "Thorough" usually takes two to three times as long, 4K at 60 fps up to four times. It is only tested on one card, too.
- Short videos take longer since 2.0, because finding the right level weighs more there. `--fast` brings back the speed of 1.0, and its larger files.
- It reacts, it doesn't look ahead. After a hard cut the first pictures still use the old quality level.
- Tested on one computer with an RTX 5070 Ti. Reports from other cards are very welcome.

## Where to look

| What | Where |
|---|---|
| How it works, with pointers into the code | [docs/ENGINE.md](docs/ENGINE.md) |
| Decode, encode, measure, control loop (C++) | [native/g2pnv.cpp](native/g2pnv.cpp), start at `run_job` and the lambda `control` |
| Smaller files with AV1: one level for the whole video (Rust) | [src/smart/steer.rs](src/smart/steer.rs) |
| Splitting, scheduling, second pass (Rust) | [src/smart/turbo.rs](src/smart/turbo.rs), [src/smart/pool.rs](src/smart/pool.rs) |
| CVVDP on the card (CUDA) | [native/cvvdp](native/cvvdp) |
| SSIMULACRA 2 on the card (CUDA) | [native/ssimu2.cu](native/ssimu2.cu), [native/ssimu2.h](native/ssimu2.h) |
| Changes to libvmaf | [native/libvmaf/one-stream.patch](native/libvmaf/one-stream.patch) |
| Window (plain HTML, CSS, JS) | [ui/](ui) |

Messages, class names in the window and the names in saved files and between the window and the Rust code are still German, see the glossary in
ENGINE.md. The window itself is in English and German.

## Build

Changes to the app or the scheduling (Rust, UI) only need [Rust](https://rustup.rs): `cargo build --release`.

`build.ps1` also builds the GPU helper `g2pnv.exe` and puts everything into `dist\`. That needs Visual Studio 2022 Build Tools, CUDA Toolkit
12.8, LGPL FFmpeg DLLs with import libraries, nv-codec-headers and the patched libvmaf 3.2.0. The scripts in [native/libvmaf](native/libvmaf)
expect `C:\ffmpeg-frei-build` and `C:\ffmpeg-frei-lgpl`, so adjust the paths:

1. Copy the libvmaf sources to `src\vmaf-g2p` and run `patch -p1 < one-stream.patch` in there.
2. Put `pthread.h` into `pthread-klein\` (a tiny replacement for pthread-win32).
3. `python adapt.py src\vmaf-g2p`, then `vmaf.bat g2p`

`portable.ps1` packs the portable ZIP, `setup.ps1` then builds the installer from the same files, `store.ps1` the package for the Microsoft Store.

| Check | What it does |
|---|---|
| `cargo test` | everything in Rust that needs no graphics card |
| `cargo test --features setup --bin setup` | the installer, after `setup.ps1` |
| `node tools/bench_test.mjs` | calculations of the test bench |
| `node tools/check_translations.mjs` | German texts without an English entry in `ui/lang` |
| `node --expose-internals tools/check_names.cjs` | names in the window that don't exist, commands that Rust doesn't know |

## The earlier GPU2Pass

This is a new program. The [earlier, closed GPU2Pass](https://github.com/B4turnatur/GPU2Pass) (up to version 7.5) also has an editor and recording. Both can be installed
side by side, and neither replaces the other.

## License and credit

Copyright (C) 2026 Baturnatur. [GPL-3.0](LICENSE) with [additional terms](ADDITIONAL-TERMS.md):

- You may use, change and pass on GPU2Pass. If you pass on a changed version, its source has to be available under the same license.
- **Keep the author credited.** Programs that contain this code show "Based on GPU2Pass by Baturnatur" where users can see it.
- Give your own version its own name.

Did the ideas help you in your own encoder or paper? No license forces you to say so, but a mention is appreciated.
[CITATION.cff](CITATION.cff) has everything you need.

Libraries by others keep their licenses, see [licenses/README.txt](licenses/README.txt).
