@echo off
rem GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
rem SPDX-License-Identifier: GPL-3.0-only
rem Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
rem Baut den CVVDP-Test (..\build\cvvdp_test.exe). Vorher muss app\native\bauen.bat einmal gelaufen sein (DLLs, titel_ptx.h, ssimu2_ptx.h).
rem bauen.bat float = Zwischenbilder in 32 statt 16 Bit (cvvdp_test_float.exe), nur zum Pruefen der Genauigkeit
setlocal
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1
set B=C:\ffmpeg-frei-build
set L=C:\ffmpeg-frei-lgpl
set CU=C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.8
cd /d "%~dp0"
set N=cvvdp_test
set D=
if "%1"=="float" (set N=cvvdp_test_float& set D=-DCV_FLOAT)
set O=..\build\%N%
if not exist %O% mkdir %O%
"%CU%\bin\nvcc.exe" -ptx -arch=compute_75 -O3 -use_fast_math %D% cvvdp.cu -o %O%\cvvdp.ptx
if errorlevel 1 (echo FEHLER bei cvvdp.cu & exit /b 1)
"%CU%\bin\bin2c.exe" -c -p 0 -n cvvdp_ptx %O%\cvvdp.ptx > %O%\cvvdp_ptx.h
if errorlevel 1 (echo FEHLER bei cvvdp_ptx.h & exit /b 1)
cl /nologo /std:c++17 /O2 /MD /EHsc /W3 /utf-8 /DNDEBUG %D% cvvdp_test.cpp /Fo%O%\ /Fe..\build\%N%.exe ^
  /I%O% /I..\build /I.. /I"%L%\include" /I"%B%\deps\include" /I"%CU%\include" ^
  /link /LIBPATH:"%L%\bin" /LIBPATH:"%CU%\lib\x64" ^
  avfilter.lib avformat.lib avcodec.lib swscale.lib avutil.lib "%B%\src\vmaf-g2p\libvmaf\build-msvc\src\vmaf.lib" cuda.lib user32.lib advapi32.lib
if errorlevel 1 (echo FEHLER beim Bauen & exit /b 1)
echo Fertig: %~dp0..\build\%N%.exe
