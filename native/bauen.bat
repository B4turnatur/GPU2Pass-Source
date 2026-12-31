@echo off
rem GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
rem SPDX-License-Identifier: GPL-3.0-only
rem Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
rem Baut g2pnv.exe (nativer GPU-Helfer fuer GPU2Pass). Braucht C:\ffmpeg-frei-lgpl (ffmpeg-DLLs, LGPL), C:\ffmpeg-frei-build und CUDA 12.8.
rem ffmpeg wird nur als DLL eingebunden, fest drin steckt nur libvmaf (BSD).
setlocal
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1
set B=C:\ffmpeg-frei-build
set L=C:\ffmpeg-frei-lgpl
set CU=C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.8
cd /d "%~dp0"
if not exist build mkdir build
rem Helligkeit von 10 auf 8 Bit fuer die Messung (luma8.cu): GTX 16 und neuer, den Rest uebersetzt der Treiber beim ersten Mal
"%CU%\bin\nvcc.exe" -ptx -arch=compute_75 -O3 luma8.cu -o build\luma8.ptx
if errorlevel 1 (echo FEHLER bei luma8.cu & exit /b 1)
"%CU%\bin\bin2c.exe" -c -p 0 -n luma8_ptx build\luma8.ptx > build\luma8_ptx.h
if errorlevel 1 (echo FEHLER bei luma8_ptx.h & exit /b 1)
rem SSIMULACRA 2 auf der Karte (ssimu2.cu)
"%CU%\bin\nvcc.exe" -ptx -arch=compute_75 -O3 -use_fast_math ssimu2.cu -o build\ssimu2.ptx
if errorlevel 1 (echo FEHLER bei ssimu2.cu & exit /b 1)
"%CU%\bin\bin2c.exe" -c -p 0 -n ssimu2_ptx build\ssimu2.ptx > build\ssimu2_ptx.h
if errorlevel 1 (echo FEHLER bei ssimu2_ptx.h & exit /b 1)
rem CVVDP auf der Karte (cvvdp\cvvdp.cu)
"%CU%\bin\nvcc.exe" -ptx -arch=compute_75 -O3 -use_fast_math cvvdp\cvvdp.cu -o build\cvvdp.ptx
if errorlevel 1 (echo FEHLER bei cvvdp.cu & exit /b 1)
"%CU%\bin\bin2c.exe" -c -p 0 -n cvvdp_ptx build\cvvdp.ptx > build\cvvdp_ptx.h
if errorlevel 1 (echo FEHLER bei cvvdp_ptx.h & exit /b 1)
cl /nologo /std:c++17 /O2 /MD /EHsc /W3 /utf-8 /DNDEBUG /Zi g2pnv.cpp /Fobuild\ /Fdbuild\ /Febuild\g2pnv.exe ^
  /Ibuild /I"%L%\include" /I"%B%\deps\include" /I"%CU%\include" ^
  /link /DEBUG /PDBALTPATH:%%_PDB%% /OPT:REF /OPT:ICF /MAP:build\g2pnv.map /LIBPATH:"%L%\bin" /LIBPATH:"%CU%\lib\x64" ^
  avfilter.lib avformat.lib avcodec.lib swscale.lib avutil.lib "%B%\src\vmaf-g2p\libvmaf\build-msvc\src\vmaf.lib" cuda.lib user32.lib advapi32.lib
if errorlevel 1 (echo FEHLER beim Bauen & exit /b 1)
copy /y "%L%\bin\*.dll" build\ >nul
echo Fertig: %~dp0build\g2pnv.exe
