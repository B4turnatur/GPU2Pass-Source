# GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
# SPDX-License-Identifier: GPL-3.0-only
# Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
# Builds the installer dist\GPU2Pass-<version>-setup.exe, one file with everything inside. Run build.ps1 and portable.ps1 first:
# it packs exactly the files of the portable version.
#   powershell -ExecutionPolicy Bypass -File setup.ps1
$ErrorActionPreference = 'Stop'
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
Set-Location $PSScriptRoot
. .\strip-paths.ps1
$version = [regex]::Match((Get-Content Cargo.toml -Raw), '(?m)^version = "([^"]+)"').Groups[1].Value
foreach ($f in 'tauri.conf.json', 'setup\tauri.conf.json') { if ((Get-Content $f -Raw | ConvertFrom-Json).version -ne $version) { throw "$f has another version than Cargo.toml." } }
$from = Join-Path $PSScriptRoot "dist\GPU2Pass-$version-portable"
if (-not (Test-Path "$from\GPU2Pass.exe")) { throw "$from is missing. Run build.ps1 and portable.ps1 first." }
$to = Join-Path $PSScriptRoot 'target\setup-payload'
New-Item -ItemType Directory -Force "$to\Licenses" | Out-Null
$list = [regex]::Match((Get-Content src\setup.rs -Raw), '(?s)static PAYLOAD.*?\n\);').Value
$known = [regex]::Matches($list, '"([^"]+)",') | ForEach-Object { $_.Groups[1].Value }
$files = Get-ChildItem $from -Recurse -File | ForEach-Object { $_.FullName.Substring($from.Length + 1).Replace('\', '/') } | Where-Object { $_ -notin 'portable.txt', 'READ ME.txt' -and $_ -notlike 'data/*' }
$diff = Compare-Object $known $files
if ($diff) { throw "The list in src\setup.rs does not match the portable version: $($diff | ForEach-Object { "$($_.InputObject) $($_.SideIndicator)" })" }
foreach ($k in $files) {
  $in = [IO.File]::OpenRead("$from\$k"); $out = [IO.File]::Create("$to\$k.gz")
  $gz = New-Object IO.Compression.GZipStream($out, [IO.Compression.CompressionLevel]::Optimal)
  $in.CopyTo($gz); $gz.Dispose(); $out.Dispose(); $in.Dispose()
}
(Get-Item src\setup.rs).LastWriteTime = Get-Date   # include_bytes! does not always notice changed files
cargo build --release --features setup --bin setup
if ($LASTEXITCODE -ne 0) { throw "Building the installer failed." }
$exe = "dist\GPU2Pass-$version-setup.exe"
Copy-Item target\release\setup.exe $exe -Force
"Done: $((Resolve-Path $exe).Path) ($([math]::Round((Get-Item $exe).Length / 1MB, 1)) MB)"
"SHA256: $((Get-FileHash $exe -Algorithm SHA256).Hash.ToLower())"
