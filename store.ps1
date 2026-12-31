# GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
# SPDX-License-Identifier: GPL-3.0-only
# Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
# Builds the package for the Microsoft Store (MSIX). Run build.ps1 and portable.ps1 first: it packs exactly the files of the portable version.
#   powershell -ExecutionPolicy Bypass -File store.ps1 [-Account account.json] [-Install] [-Remove] [-PackageVersion 1.2.3]
#   -Account         file with name, publisher, publisherDisplayName and title from Partner Center. Without it you get a package for testing.
#   -Install         registers the test package on this PC as "GPU2Pass Test" (needs the developer mode of Windows)
#   -Remove          takes only this test package away again, with its data
#   -PackageVersion  another version for the package only, in case Partner Center does not take the same one twice
param([string]$Account, [switch]$Install, [switch]$Remove, [string]$PackageVersion)
$ErrorActionPreference = 'Stop'
$testName = 'GPU2Pass.Test'
function Remove-TestPackage { Get-AppxPackage -Name $testName | ForEach-Object { Remove-AppxPackage $_.PackageFullName; "Removed: $($_.PackageFullName)" } }
if ($Remove) { Remove-TestPackage; return }
if ($Account) { $Account = (Resolve-Path $Account).Path }
Set-Location $PSScriptRoot
$kit = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin\10.*\x64\makeappx.exe' | Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1 -ExpandProperty DirectoryName
if (-not $kit) { throw 'makeappx.exe is missing (Windows SDK).' }

$real = $Account -and -not $Install      # for testing always the test name, so it never gets in the way of the one from the Store
$id = if ($real) { Get-Content $Account -Raw -Encoding UTF8 | ConvertFrom-Json } else {
  [pscustomobject]@{ name = $testName; publisher = 'CN=GPU2Pass-Test'; publisherDisplayName = 'GPU2Pass Test'; title = 'GPU2Pass Test' } }
foreach ($k in 'name', 'publisher', 'publisherDisplayName', 'title') { if (-not $id.$k) { throw "$k is missing in $Account." } }
$version = [regex]::Match((Get-Content Cargo.toml -Raw), '(?m)^version = "([\d.]+)"').Groups[1].Value
$from = Join-Path $PSScriptRoot "dist\GPU2Pass-$version-portable"
if (-not (Test-Path "$from\GPU2Pass.exe")) { throw "$from is missing. Run build.ps1 and portable.ps1 first." }
if ($PackageVersion) { if ($PackageVersion -notmatch '^[1-9]\d*\.\d+\.\d+$') { throw '-PackageVersion needs three numbers.' } } else { $PackageVersion = $version }

# Folder of the package
$p = Join-Path $PSScriptRoot $(if ($real) { 'target\store\package' } else { 'target\store\test' })
if ($Install) { Remove-TestPackage }      # otherwise the folder is locked
if (Test-Path $p) { Remove-Item $p -Recurse -Force }
New-Item -ItemType Directory -Force $p | Out-Null
Copy-Item "$from\*" $p -Recurse -Exclude 'portable.txt', 'READ ME.txt', 'data'
python store\assets.py "$p\Assets"
if ($LASTEXITCODE -ne 0) { throw 'The pictures are missing (python -m pip install pillow).' }

# Manifest: "Open with" for the same video formats the program looks for in folders
$list = [regex]::Match((Get-Content src\ff.rs -Raw), '(?s)pub const VIDEO_EXT:.*?= &?\[(.*?)\];').Groups[1].Value
$types = [regex]::Matches($list, '"([^"]+)"') | ForEach-Object { $_.Groups[1].Value }
if ($types.Count -lt 40) { throw 'Did not find the file types in src\ff.rs.' }
$xml = [IO.File]::ReadAllText("$PSScriptRoot\store\AppxManifest.xml")
$in = [ordered]@{ NAME = $id.name; PUBLISHER_NAME = $id.publisherDisplayName; PUBLISHER = $id.publisher; TITLE = $id.title; VERSION = $PackageVersion }
foreach ($k in $in.Keys) { $xml = $xml.Replace("{{$k}}", [Security.SecurityElement]::Escape($in[$k])) }
$xml = $xml.Replace('{{FILE_TYPES}}', (($types | ForEach-Object { "              <uap:FileType>.$_</uap:FileType>" }) -join "`n"))
$xml = [regex]::Replace($xml, '(?s)<!--.*?-->\s*', '')
if ($xml.Contains('{{')) { throw 'Something in the manifest was not filled in.' }
[IO.File]::WriteAllText("$p\AppxManifest.xml", $xml)

# The .exe has to be the one of this version, and nothing in the package may name this PC or its user
if ((Get-Item "$p\GPU2Pass.exe").VersionInfo.ProductVersion -notlike "$version*") { throw "GPU2Pass.exe is not version $version." }
foreach ($f in Get-ChildItem $p -Recurse -File) {
  $bytes = [IO.File]::ReadAllBytes($f.FullName)
  foreach ($e in [Text.Encoding]::GetEncoding(28591), [Text.Encoding]::Unicode) {
    foreach ($w in "\$env:USERNAME\", "/$env:USERNAME/", $env:COMPUTERNAME) { if ($e.GetString($bytes).IndexOf($w, [StringComparison]::OrdinalIgnoreCase) -ge 0) { throw "$($f.Name) contains $w" } }
  }
}
& "$kit\makepri.exe" new /pr $p /cf store\priconfig.xml /mn "$p\AppxManifest.xml" /of "$p\resources.pri" /o | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'resources.pri failed.' }
$msix = Join-Path $PSScriptRoot "dist\GPU2Pass-$PackageVersion-store$(if (-not $real) { '-TEST' }).msix"
$out = & "$kit\makeappx.exe" pack /d $p /p $msix /o /h SHA256
if ($LASTEXITCODE -ne 0) { $out | Select-Object -Last 15; throw 'Packing failed.' }
if ($Install) {
  Add-AppxPackage -Register "$p\AppxManifest.xml"
  "Registered: $((Get-AppxPackage -Name $testName).PackageFullName), in the Start menu as 'GPU2Pass Test'. Remove it with store.ps1 -Remove"
}
if (-not $real) { Write-Warning 'Only for testing. For the Store give -Account.' }
"Done: $msix ($([math]::Round((Get-Item $msix).Length / 1MB, 1)) MB, $((Get-ChildItem $p -Recurse -File).Count) files)"
