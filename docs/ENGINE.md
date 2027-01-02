# How the engine works

The usual way to hit a quality target is: encode, measure, adjust, encode again. Here the measuring happens inside the encode. Every picture
gets a score a few pictures after it went into the encoder, and that score moves the CQ of the encoder that is still running.

## One piece, step by step

`run_job` in [native/g2pnv.cpp](../native/g2pnv.cpp) handles one piece of a video:

1. **Decode** with NVDEC through libavcodec. The frames stay in VRAM.
2. **Encode** with the Video Codec SDK directly: constant quality with a fractional CQ, tune HQ, P1 or P2, spatial and temporal AQ, no
   lookahead. AV1 uses three B-frames, HEVC and H.264 none. One piece is one GOP.
3. **Reconstruction.** With `enableReconFrameOutput` NVENC hands back the picture as a decoder would show it. The output is never decoded again.
4. **Measure.** Source and reconstruction are compared on the card, by default with CVVDP (every third picture), or with VMAF 0.6.1 through libvmaf on
   CUDA (every picture, 10 bit rounded to 8 bit for this step) or SSIMULACRA 2.
5. **Control.** The lambda `control` turns the scores into a new CQ and applies it with `nvEncReconfigureEncoder`, without a key frame.

## The control loop

This is the loop with VMAF, the other two metrics are translated into its points, see below.

- **Fixed delay.** The loop always waits for the score of the picture `LAG` pictures behind the input (12 with AV1, 9 with the others). It never
  takes a score early, so the result doesn't depend on timing: the same input gives the same bits, except with "Smaller files" below. (With SSIMULACRA 2 one of our three test clips
  still changes by a few KB from run to run. We don't know why yet.)
- **Corrections in flight.** Each score is first converted to what it would have been at the CQ in use now, with a measured slope (`slope`, about
  0.9 VMAF per CQ step for AV1). Otherwise a correction that hasn't come back yet would be made twice.
- **Two averages.** A long one (40 pictures) holds the target, a short one (10) catches weak moments. The worse of the two decides.
- **Calm pictures don't pay for bad ones.** A picture counts at most 3 points above the target (`cap`).
- **Catching up.** If the piece is behind on average, the loop aims up to 2 points higher for the rest (`carry`).
- **Wrong start.** If the first scores show that the starting CQ was far off, the piece starts over right away (`again`). That costs a few pictures
  instead of a whole second pass.

The tuned values are in `CONTROLLER` and `Format` in [src/smart/turbo.rs](../src/smart/turbo.rs).

## Smaller files: AV1 with CVVDP, since 2.0

The loop above keeps every piece on the target by itself. For AV1 in 10 bit with CVVDP there is a better way to spend the bits, on by default as
"Smaller files": [src/smart/steer.rs](../src/smart/steer.rs) together with `Film` in [native/g2pnv.cpp](../native/g2pnv.cpp).

- **The level of every picture is set here**, as a constant QP with a map, NVENC's rate control is off. Groups have 32 pictures with a tree of B-frames
  and one reference per direction. Each layer of the tree is 10 steps of qindex coarser.
- **Hard scenes get a coarser level.** A small kernel ([native/difficulty.cu](../native/difficulty.cu)) looks at every fourth picture and measures what a
  rough motion search leaves over.
- **One level for the whole video.** Shorter videos begin with three probes of half a second. Then all pieces start with the same level and report their
  errors while they encode. `Steering::learn` turns them into one shift for everything still to come, so that the whole video ends on the target.
- **Bits go where they help.** Where many bytes hide hardly any error (fine noise in a calm picture) it gets coarser, elsewhere finer (`BENEFIT`).
- **Weak parts are lifted** right away if the last second falls 0.1 below the target (`LIFT`). A piece that still ends 0.15 below it is encoded again.
- **The target is the average of the video**, not of every piece. So the weakest seconds can be a little weaker than with the usual Turbo.
- **Timing plays a part**: the shift arrives while the encoder runs, so two runs differ by a few percent in size.
- **When it doesn't fit, the usual Turbo runs**: targets from 9.9, 8 bit, other formats and metrics, videos under two seconds, too little VRAM, or a card
  that can't do groups of this length (it is asked first). If anything fails on the way, the usual Turbo starts over as well.

### Thorough: everything twice

Off by default, because it takes two to three times as long. "Thorough" in the window or `--thorough` turns it on.

- **The first round is a quick look** with P1. NVENC says how many bits every block of 64x64 pixels took, and CVVDP how much of the visible error lies in
  it: the score is a root of sums of squares, so it can be split up over the picture exactly (`Cvvdp::field`).
- **A map for the second round** ([native/fields.h](../native/fields.h)): coarser where many bits hide hardly any error, finer where few bits hide a lot.
  6 steps of qindex per unit of ln(bits per error), at most 24, averaged over ten pictures before and after. Every picture keeps its own average.
- **The second round** runs with P7, the map and NVENC's temporal filter. Everything else is as above, and it is steered and checked the same way.
- **The first round also replaces guessing:** the steering knows beforehand how hard each piece is.
- **Strength is a compromise.** With 10 instead of 6 steps files get another 3 % smaller according to CVVDP, but VMAF and VMAF NEG lose all of the
  gain and SSIMULACRA 2 rates the weakest seconds lower. With 6 all five metrics we use agree on average.
- **At the same target** CVVDP stays the same, the other metrics drop a little, because the file is smaller by more than they give credit for.
- **Cards that can't report the bits of a block** skip the first round and encode once, as without the switch.

`--fast` on the command line, or the switch in the window, turns it off. Then the result is the same as in 1.0, bit for bit.

## CVVDP, the default

[native/cvvdp](../native/cvvdp) is our own CUDA version of ColorVideoVDP 0.5.9 by the University of Cambridge. Against the reference it was at most
0.00075 JOD off in our seven test cases. A comparison at 1440p60 takes about 1.2 ms on an RTX 5070 Ti.

- **A score covers 250 ms.** CVVDP looks at a stretch of time, so each piece keeps the last quarter of a second of source and result in VRAM
  (`CvRing`). The score counts for the picture in the middle of that window, so the loop reacts half a window later than with VMAF (`cv_half` in `LAG`).
- **Every third picture** is scored, every fifth above 75 fps, every seventh above 130 (`spacing` in turbo.rs). Every picture is kept, though: with
  gaps in the window the scores were up to 0.49 JOD too low.
- **The first pictures of a piece** have no full window yet. They don't steer, and get the first real score afterwards.
- **The loop still thinks in VMAF points.** A picture at the target counts as 93, and the distance is scaled by how much one CQ step changes each score
  (`cv_goal`, `cv_step`, per format in `metric_values`).
- **The display** is the reference's "standard_fhd" up to 1080 lines and "standard_4k" at 2160, in between it is interpolated. HDR (PQ, HLG) assumes
  1500 cd/m2 in a dark room.
- **9.55** gives files about as large as VMAF 93. The steps between good and bad are small: nearly everything lies between 9 and 10.
- Above 240 fps the job falls back to VMAF, with a note in the log.

## SSIMULACRA 2

With `--ssimu2` the same loop runs on SSIMULACRA 2, from our own CUDA kernels in [native/ssimu2.cu](../native/ssimu2.cu). They follow the reference by
Cloudinary and the colour space of libjxl, with a real Gaussian blur cut off after five pixels and everything in float, so scores can differ slightly
from the reference.

- **Every third picture** is scored, in between the last score holds. The distance has to be odd: NVENC makes every second and fourth picture better, and
  with an even distance the average was up to eleven points off.
- **The loop still thinks in VMAF points.** A picture that reaches the SSIMULACRA 2 target counts as 93, and the distance to it is scaled by how much one CQ step
  changes each score (`s2_goal`, `s2_step`, measured per format in `metric_values`). So averages, limits and the second pass stay the same.
- **The target applies to every second**, not just the average. Usual averages are 2 to 12 points above it.
- SDR only. HDR is still measured with VMAF.

## The whole video

`Smart::turbo` in [src/smart/turbo.rs](../src/smart/turbo.rs):

- **Pieces** of roughly 2 to 15 seconds, cut at key frames of the source so that seeking decodes nothing for nothing. There is no scene detection.
- **Up to nine at a time**, three processes with three encoder sessions each, fewer if VRAM is short (`vram`, `places`). At 1440p in 10 bit it's six.
  Sessions stay open from piece to piece, opening one costs about a second.
- **P2 or P1** depends on how many pixels per second are needed. In between, every third piece uses P1.
- **Acceptance.** A piece is fine if its average is at most 0.5 below the target and its weakest second at most 3.4 below.
- **Second pass with a plan.** Pieces that miss are encoded again. `plan_from` uses the scores and CQs of the last try to pick a CQ for every block of
  8 pictures, a little ahead of cuts. Only the weak parts get more bits. The live loop is off in this pass. At most five tries.
- **Joining** runs alongside ([src/smart/joiner.rs](../src/smart/joiner.rs)), and the next files in the queue start on free slots
  ([src/head_start.rs](../src/head_start.rs), [src/smart/pool.rs](../src/smart/pool.rs)).

## libvmaf

libvmaf's CUDA code didn't run well in parallel inside one process. The patch puts each context on exactly one CUDA stream, loads
the kernels once per process and reworks the motion and VIF kernels.

## Open questions

1. Is CVVDP the right default? In a small blind test it won on films, but on a fast game it moved bits from calm to busy scenes, and calm ones are where
   weaknesses show. Results from more viewers and more games would help.
2. Is a weakest second the right thing to protect, or rather a low percentile over pictures?
3. Would a cheap scene cut detector pay off, so that the CQ changes with the cut and not 12 pictures later?

## Glossary

Comments and names in the Rust and C++ code are English. German is only left where the window, saved files or the translation depend on it:

- **Messages.** Texts from Rust are German and the keys of the dictionary in `ui/lang/en.*.js`, which translates them when they are shown.
- **Commands and modules** as the window calls them, with their arguments and events: `groesse` (size of the window, as a module: target size), `klein` (small window),
  `verstecken` (hide), `lies_voraus` (read ahead), `plane_voraus` (plan ahead), `modul`, `"liste"` (queue), `"mediathek"` (library).
- **The page of the window:** CSS classes, ids and `data-*` attributes in `ui/`, for example `gr-` (target size), `mt-` (library), `uw-` (watch), `ps-` (test bench).
- **Fields in JSON:** jobs, results, settings and files like `merk.json` keep their names. In Rust the field is English and `#[serde(rename = "…")]` gives it
  the old name outside.

| In messages and JSON | English |
|---|---|
| Stück | piece of the video |
| stufe | quality level (CQ) |
| ziel | target |
| bild, bilder | picture, frame(s) |
| ton | audio |
| quelle | source |
| groesse | size |
| dauer, laenge | duration, length |
| pfad, ordner, datei | path, folder, file |
| von, nach, bis | from, to, until |
| angaben | details, arguments |
| art | kind |
| kennung | id |
| fehler | error |
| fertig | done |
| stand | state, progress |
| papierkorb | recycle bin |
| Auftrag | job |
