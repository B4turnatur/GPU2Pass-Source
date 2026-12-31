# GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
# SPDX-License-Identifier: GPL-3.0-only
# Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
# Builds the app and the GPU helper and puts both into dist\.
# Run in the project folder:  powershell -ExecutionPolicy Bypass -File build.ps1
$ErrorActionPreference = 'Stop'
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
Set-Location $PSScriptRoot
. .\strip-paths.ps1      # no paths of this computer inside the .exe
# App and helper are built at the same time, that takes half as long
$helper = Start-Process cmd -ArgumentList '/c native\build.bat > native\build.log 2>&1' -WindowStyle Hidden -PassThru
$null = $helper.Handle   # otherwise ExitCode stays empty
cargo build --release
if ($LASTEXITCODE -ne 0) { throw "Build failed, see the messages above." }
New-Item -ItemType Directory -Force dist | Out-Null
Copy-Item target\release\gpu2pass-open.exe dist\ -Force
$helper.WaitForExit()
if ($helper.ExitCode -ne 0) { Get-Content native\build.log -Tail 20; throw "Building g2pnv failed." }
Copy-Item native\build\g2pnv.exe, native\build\*.dll dist\ -Force
"Done: $((Resolve-Path dist\gpu2pass-open.exe).Path)"
