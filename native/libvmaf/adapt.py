# GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
# SPDX-License-Identifier: GPL-3.0-only
# Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
"""Adapts libvmaf: our own small pthread replacement instead of pthread-win32 (LGPL), clang kernels without the CUDA toolkit.
Usage: python adapt.py <vmaf folder>   (once, fails if a place it changes isn't found)"""
import re,sys,pathlib
R=pathlib.Path(sys.argv[1])/"libvmaf"
m=R/"meson.build";s=m.read_text(encoding="utf8")
a=s.index("if cc.get_id() == 'msvc'\n    if get_option('bundled_winpthreads')");b=s.index("else\n    thread_lib = dependency('threads')")
s=s[:a]+"if cc.get_id() == 'msvc'\n    thread_lib = declare_dependency(compile_args: ['-IC:/ffmpeg-frei-build/pthread-klein'])\n"+s[b:]
m.write_text(s,encoding="utf8",newline="\n")
m=R/"src/meson.build";s=m.read_text(encoding="utf8")
a=s.index("            '--cuda-gpu-arch=sm_75',");b=s.index("        ]",a)
s=s[:a]+"""            '-x', 'cuda', '--cuda-gpu-arch=sm_50', '--cuda-feature=+ptx60', '--cuda-device-only', '-S', '-O3',
            '-nocudainc', '-nocudalib', '-Wno-everything',
            '-include', 'C:/ffmpeg-frei-build/cuda-llvm/cuda_runtime.h',
            '-I', 'C:/ffmpeg-frei-build/cuda-llvm', '-I', 'C:/ffmpeg-frei-build/deps/include',
"""+s[b:]
old=s[s.index("            ] + cuda_flags + ("):s.index("        ptx_files += {name : [t]}")]
s=s.replace(old,"            ] + cuda_flags + ['-I', 'C:/ffmpeg-frei-build/pthread-klein']\n        )\n")
s=s.replace("find_program('clang')","find_program('C:/msys64/clang64/bin/clang.exe')")
m.write_text(s,encoding="utf8",newline="\n")
