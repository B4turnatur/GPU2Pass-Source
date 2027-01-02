# Changelog

## 2.1.0 (2 January 2027)

- **New switch "Thorough" for even smaller files with AV1:** 14 % smaller than 2.0.0 at the same CVVDP score on nine clips (6 to 17 %). SSIMULACRA 2 says 8 %, Butteraugli 7 %, VMAF 2 %
- It usually takes two to three times as long, 4K at 60 fps up to four times: 2:42 minutes of 1440p60 take 44 instead of 17 seconds. SVT-AV1 preset 6 needs 94 seconds for a file of the same size
- Off by default, `--thorough` on the command line. Without it everything works as in 2.0.0
- It applies to the same videos as "Smaller files": AV1 with CVVDP up to a target of 9.85

## 2.0.0 (2 January 2027)

- **Smaller files with AV1:** around 20 % smaller at the same setting (12 game recordings: between 10 and 39 %). In a blind test with five of them one viewer saw no difference in 8 of 10 rounds and preferred the new file in the other two
- Long videos take about as long as before, short ones longer: 45 seconds of 1440p at 120 fps take 12 instead of 7 seconds on average
- New switch "Smaller files", on by default. If many short videos have to be done quickly, turn it off (`--fast` on the command line), then everything works as in 1.0, bit for bit
- It applies to AV1 with CVVDP up to a target of 9.85. HEVC, H.264, VMAF, SSIMULACRA 2 and target size are unchanged
- Cards that can't do it get the files of 1.0, GPU2Pass notices that by itself. So far only tested on an RTX 5070 Ti
- Under "Apps" the program is now called "GPU2Pass 2"

## 1.0.2 (31 December 2026)

- Ready for the Microsoft Store: as a Store app GPU2Pass keeps its data in a folder of its own, runs next to the installed or portable version, and its short command `gpu2pass.exe` works in every terminal
- Nothing else changed, the same input gives the same bits

## 1.0.1 (31 December 2026)

- New: an installer with Start menu entry, desktop shortcut and uninstaller, no admin rights needed. It also works without a window (`--silent`)
- The portable ZIP stays, with the same program
- It gets along with the earlier closed GPU2Pass (up to 7.5): own folder, own settings, own shortcuts

The encoder is the same as in 1.0.0, the same input gives the same bits.

## 1.0.0 (31 December 2026)

First version as open source software: shrinking with a CVVDP, VMAF or SSIMULACRA 2 target, target size, watched folders, library, comparison, test bench and command line.
