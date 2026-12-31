# GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
# SPDX-License-Identifier: GPL-3.0-only
# Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
# Replaces the paths of this computer in the Rust programs (error messages and PDB reference) with neutral names.
# Loaded by bauen.ps1.
$sep = [char]0x1f
$env:CARGO_ENCODED_RUSTFLAGS = @(
  "--remap-path-prefix=$env:USERPROFILE=home"
  "--remap-path-prefix=$(if ($env:CARGO_HOME) { $env:CARGO_HOME } else { "$env:USERPROFILE\.cargo" })=cargo"
  "--remap-path-prefix=$(Split-Path $PSScriptRoot)=gpu2pass"
  '-Clink-arg=/PDBALTPATH:%_PDB%'
) -join $sep
