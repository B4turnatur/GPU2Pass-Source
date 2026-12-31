// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// Makes 8 bit out of 10 bit pictures for VMAF. build.bat compiles this to PTX and puts it into g2pnv.exe.

// Brightness of a P010 picture (10 bits at the top of 16) rounded to 8 bit, four pixels per thread. Rows are longer than the
// picture, so up to three pixels behind the right edge may be touched.
extern "C" __global__ void luma8(unsigned long long src, int spitch, unsigned long long dst, int dpitch, int w, int h) {
    const int x = blockIdx.x * blockDim.x + threadIdx.x, y = blockIdx.y * blockDim.y + threadIdx.y;
    if (x * 4 >= w || y >= h) return;
    const ushort4 s = ((const ushort4 *)(src + (unsigned long long)y * spitch))[x];
#define TO8(v) (unsigned char)min((v + 128) >> 8, 255)
    ((uchar4 *)(dst + (unsigned long long)y * dpitch))[x] = make_uchar4(TO8(s.x), TO8(s.y), TO8(s.z), TO8(s.w));
}
