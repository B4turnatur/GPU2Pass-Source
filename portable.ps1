# GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
# SPDX-License-Identifier: GPL-3.0-only
# Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
# Packs the portable version into dist\GPU2Pass-Open-<version>-portable.zip. Run build.ps1 first.
#   powershell -ExecutionPolicy Bypass -File portable.ps1 [-Ffmpeg C:\ffmpeg-frei\bin]
# ffmpeg.exe has to be a build that may be passed on (no --enable-nonfree), with libvmaf_cuda.
param([string]$Ffmpeg = 'C:\ffmpeg-frei\bin')
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if ((& "$Ffmpeg\ffmpeg.exe" -hide_banner -L) -match 'nonfree|not legally') { throw "$Ffmpeg\ffmpeg.exe must not be passed on (nonfree)." }
$version = [regex]::Match((Get-Content Cargo.toml -Raw), '(?m)^version = "([^"]+)"').Groups[1].Value
$name = "GPU2Pass-Open-$version-portable"
$out = Join-Path $PSScriptRoot "dist\$name"
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Force "$out\Licenses" | Out-Null
$crt = Get-ChildItem 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Redist\MSVC\*\x64\Microsoft.VC143.CRT' | Select-Object -Last 1 -ExpandProperty FullName
Copy-Item target\release\gpu2pass-open.exe, native\build\g2pnv.exe, native\build\*.dll, "$Ffmpeg\ffmpeg.exe", "$Ffmpeg\ffprobe.exe" $out
Copy-Item "$crt\msvcp140.dll", "$crt\vcruntime140.dll", "$crt\vcruntime140_1.dll" $out
Copy-Item licenses\* "$out\Licenses"
Copy-Item LICENSE "$out\LICENSE.txt"
Copy-Item ADDITIONAL-TERMS.md, AUTHORS $out # the terms ask for both
@'
GPU2Pass Open, portable version

Unzip the whole folder first, then start gpu2pass-open.exe.

- Needs an NVIDIA card (GTX 16 or newer, AV1 needs RTX 40 or newer) with driver 610 or newer.
- Windows will probably warn you, because the program isn't signed. "More info", then "Run anyway".
- Settings, lists and the library index stay in the "data" folder next to the program. Delete the folder and everything is gone.
- If portable.txt is missing, it uses %LOCALAPPDATA%\GPU2Pass-Open like the normal version.
- Results go next to your videos, unless you choose a folder. Originals stay as they are, unless you tell it to replace, move or delete them.
- Move or copy the folder and your settings come along.
- Command line: gpu2pass-open.exe --help

Source code and license: https://github.com/B4turnatur/GPU2Pass-Open
'@ | Set-Content "$out\READ ME.txt" -Encoding utf8
'This file makes GPU2Pass Open portable: everything it saves stays in this folder.' | Set-Content "$out\portable.txt" -Encoding ascii
$zip = "$out.zip"
if (Test-Path $zip) { Remove-Item $zip }
Compress-Archive -Path $out -DestinationPath $zip -CompressionLevel Optimal
"Done: $zip ($([math]::Round((Get-Item $zip).Length / 1MB, 1)) MB)"
"SHA256: $((Get-FileHash $zip -Algorithm SHA256).Hash.ToLower())"
