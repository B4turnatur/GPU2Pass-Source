GPU2Pass Open uses software made by others. This folder holds their licence texts.

ffmpeg.exe, ffprobe.exe
    FFmpeg, commit 695768baedfef8eab6e75129750ecec9fd1c6728, unmodified, https://ffmpeg.org
    Licence: GNU General Public License, version 2 or later (FFmpeg-GPLv2.txt, overview in FFmpeg-LICENSE.txt)
    Built in: libvmaf, dav1d, nv-codec-headers, zlib. GPU2Pass starts these programs as separate processes.

avcodec-63.dll, avfilter-12.dll, avformat-63.dll, avutil-61.dll, swresample-7.dll, swscale-10.dll
    FFmpeg, same commit, unmodified, built without GPL and without nonfree parts
    Licence: GNU Lesser General Public License, version 2.1 or later (FFmpeg-LGPLv2.1.txt)
    Built in: dav1d, nv-codec-headers, zlib. Used by g2pnv.exe. You may replace these files with your own compatible build
    and may reverse engineer g2pnv.exe as far as needed to debug such a change.

libvmaf, commit a6ed0f18285cab504b779bbccb0bbaddc3bf44c2, https://github.com/Netflix/vmaf
    Licence: BSD-2-Clause-Patent (libvmaf.txt). Modified: own small thread layer; CUDA kernels built with clang (ffmpeg.exe);
    further changes of our own (g2pnv.exe).
    Those changes (native/libvmaf/one-stream.patch) are under the same licence as libvmaf, native/libvmaf/pthread.h is 0BSD.

CVVDP (ColorVideoVDP) in g2pnv.exe
    Own CUDA code after the reference by the University of Cambridge, version 0.5.9, https://github.com/gfxdisp/ColorVideoVDP
    The contrast sensitivity table (native/cvvdp/cvvdp_csf.h) is taken from there. Licence: MIT (cvvdp.txt)

SSIMULACRA 2 in g2pnv.exe
    Own CUDA code after the reference by Cloudinary, https://github.com/cloudinary/ssimulacra2, and libjxl
    Licence of both: BSD-3-Clause (ssimulacra2.txt)

dav1d, commit 39834d7f71c85a9c555f2ddd7a7add6d671750de, https://code.videolan.org/videolan/dav1d
    Licence: BSD-2-Clause (dav1d.txt)

zlib 1.4, unmodified, https://zlib.net
    Licence: zlib licence (zlib.txt), (C) 1995-2026 Jean-loup Gailly and Mark Adler

nv-codec-headers, commit f2053071ea93137255b6dcf42e9b4c9e0965a44e, https://github.com/FFmpeg/nv-codec-headers
    Licence: MIT (nv-codec-headers.txt)

Rust standard library, Rust packages and the Microsoft WebView2 loader in gpu2pass-open.exe
    Licences and addresses: Rust-Packages.txt

msvcp140.dll, vcruntime140.dll, vcruntime140_1.dll
    Microsoft Visual C++ runtime, (c) Microsoft Corporation, redistributed unmodified under the Microsoft Visual Studio licence terms.

SOURCE CODE
    The complete source code of FFmpeg, dav1d, zlib, nv-codec-headers and the libvmaf in ffmpeg.exe, together with the build scripts,
    is in the file GPU2Pass-Third-Party-Sources.zip, next to this download and at
    https://github.com/B4turnatur/GPU2Pass/releases

NVIDIA, NVENC, NVDEC and CUDA are trademarks of NVIDIA Corporation. GPU2Pass is not affiliated with NVIDIA, Netflix or the FFmpeg project.
