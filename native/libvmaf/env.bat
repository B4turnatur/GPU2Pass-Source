@echo off
rem GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
rem SPDX-License-Identifier: GPL-3.0-only
rem Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
rem Build environment: MSVC + CUDA + meson/ninja + nasm/xxd
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1
set "PATH=C:\ffmpeg-cuda-build\venv\Scripts;%CUDA_PATH%\bin;%PATH%;C:\msys64\usr\bin;C:\Program Files\Git\usr\bin"
set "INCLUDE=C:\ffmpeg-frei-build\deps\include;%INCLUDE%"
set "LIB=C:\ffmpeg-frei-build\deps\lib;%LIB%"
