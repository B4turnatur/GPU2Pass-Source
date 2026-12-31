@echo off
rem GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
rem SPDX-License-Identifier: GPL-3.0-only
rem Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
rem libvmaf bauen: frei = CUDA-Kerne mit clang (fuer ffmpeg.exe, GPL), g2p = gepatchte Fassung mit nvcc (fuer g2pnv.exe, reines BSD)
call C:\ffmpeg-cuda-build\scripts\env.bat
set INCLUDE=C:\ffmpeg-frei-build\pthread-klein;%INCLUDE%
if "%1"=="frei" (set Q=vmaf& set N=false) else (set Q=vmaf-g2p& set N=true)
cd /d C:\ffmpeg-frei-build\src\%Q%
if not exist libvmaf\build-msvc meson setup libvmaf libvmaf\build-msvc --buildtype release --default-library static --prefix C:/ffmpeg-frei-build/deps -Denable_cuda=true -Denable_nvcc=%N% -Denable_tests=false -Denable_docs=false -Db_vscrt=md
if errorlevel 1 exit /b 1
meson compile -C libvmaf\build-msvc || exit /b 1
if "%1"=="frei" meson install -C libvmaf\build-msvc
