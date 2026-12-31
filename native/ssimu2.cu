// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// SSIMULACRA 2 on the card, for the live quality control (ssimu2.h starts these kernels, build.bat compiles them to PTX).
// Written after the reference by Jon Sneyers, Cloudinary (BSD, github.com/cloudinary/ssimulacra2) and the XYB colour space of
// libjxl (BSD). Differences: the blur is a real Gaussian cut off after five pixels instead of the recursive one of libjxl, and
// everything is calculated in float. Pictures come straight from decoder and encoder, nothing leaves the card but the sums.
#include <cuda_fp16.h>
#define R 5      // blur: pixels to each side
#define T 32     // tile: pixels per side
#define E (T + 2 * R)
#define FIX 68719476736.0  // 2^36: sums are added up as whole numbers, so the result does not depend on the order

struct S2Pic {  // same in ssimu2.h
    unsigned long long y, u, v;  // u = U and V taking turns if v is 0
    int yp, cp, ten;             // bytes per row, P010 instead of 8 bit
};
struct S2First {
    S2Pic pic[2];
    unsigned long long xyb[3], lin;  // half2 per colour: value of both pictures; float4 of picture 1, then of picture 2
    int w, h, xp, lp;                // pixels, values per row
    float ys, yo, cs, rv, gu, gv, bu;
};
struct S2Next {
    unsigned long long from, xyb[3], lin;
    int w, h, fp, xp, lp;
};
struct S2Tile {
    unsigned long long xyb[3], sum;
    int w, h, xp, pad;
};

typedef unsigned long long u64;
static __constant__ float w[R + 1] = {0.266011725f, 0.213005538f, 0.109360690f, 0.036000772f, 0.007598758f, 0.001028380f};  // exp(-x^2 / 4.5), both sides together 1
static __device__ __forceinline__ float light(float v) {  // display with gamma 2.4, as video is watched
    v = fminf(fmaxf(v, 0.f), 1.f);
    return v > 0.f ? exp2f(2.4f * log2f(v)) : 0.f;
}
static __device__ __forceinline__ float3 to_xyb(float3 c) {
    const float bias = 0.0037930732552754493f, cb = 0.155954200549248620f;
    const float l = cbrtf(fmaxf(0.30f * c.x + 0.622f * c.y + 0.078f * c.z + bias, 0.f)) - cb;
    const float m = cbrtf(fmaxf(0.23f * c.x + 0.692f * c.y + 0.078f * c.z + bias, 0.f)) - cb;
    const float s = cbrtf(fmaxf(0.24342268924547819f * c.x + 0.20476744424496821f * c.y + 0.5518098665095536f * c.z + bias, 0.f)) - cb;
    const float y = 0.5f * (l + m);
    return make_float3(0.5f * (l - m) * 14.f + 0.42f, y + 0.01f, s - y + 0.55f);
}
static __device__ __forceinline__ void put(const u64 xyb[3], int xp, int x, int y, float3 a, float3 b) {
    const u64 at = ((u64)y * xp + x) * 4;
    *(half2 *)(xyb[0] + at) = __floats2half2_rn(a.x, b.x);
    *(half2 *)(xyb[1] + at) = __floats2half2_rn(a.y, b.y);
    *(half2 *)(xyb[2] + at) = __floats2half2_rn(a.z, b.z);
}
static __device__ __forceinline__ float luma(const S2Pic &p, int x, int y) {
    const u64 r = p.y + (u64)y * p.yp;
    return p.ten ? ((const unsigned short *)r)[x] / 64.f / 4.f : (float)((const unsigned char *)r)[x];  // both on the scale 0..255
}
static __device__ __forceinline__ float2 chroma(const S2Pic &p, int x, int y) {
    if (p.v) return make_float2(((const unsigned char *)(p.u + (u64)y * p.cp))[x], ((const unsigned char *)(p.v + (u64)y * p.cp))[x]);
    const u64 r = p.u + (u64)y * p.cp;
    if (p.ten) { const ushort2 c = ((const ushort2 *)r)[x]; return make_float2(c.x / 256.f, c.y / 256.f); }
    const uchar2 c = ((const uchar2 *)r)[x];
    return make_float2(c.x, c.y);
}

// Full size: four pixels per thread, colour in between is interpolated (samples sit on the left, between two rows)
extern "C" __global__ void s2_first(S2First p) {
    const int qx = blockIdx.x * blockDim.x + threadIdx.x, qy = blockIdx.y * blockDim.y + threadIdx.y;
    const int cw = p.w / 2, ch = p.h / 2;
    if (qx >= cw || qy >= ch) return;
    float3 c[2][4];
    for (int i = 0; i < 2; i++) {
        const S2Pic &q = p.pic[i];
        const int x1 = min(qx + 1, cw - 1), up = max(qy - 1, 0), dn = min(qy + 1, ch - 1);
        const float2 a = chroma(q, qx, qy), b = chroma(q, x1, qy), ua = chroma(q, qx, up), ub = chroma(q, x1, up), da = chroma(q, qx, dn), db = chroma(q, x1, dn);
        float3 s = make_float3(0.f, 0.f, 0.f);
        for (int k = 0; k < 4; k++) {
            const bool right = k & 1, low = k & 2;
            const float2 l = low ? da : ua, r = low ? db : ub;
            float2 m = make_float2(.75f * a.x + .25f * l.x, .75f * a.y + .25f * l.y);
            if (right) m = make_float2(.5f * m.x + .5f * (.75f * b.x + .25f * r.x), .5f * m.y + .5f * (.75f * b.y + .25f * r.y));
            const float y = (luma(q, 2 * qx + (k & 1), 2 * qy + (k >> 1)) - p.yo) * p.ys, u = (m.x - 128.f) * p.cs, v = (m.y - 128.f) * p.cs;
            const float3 g = make_float3(light(y + p.rv * v), light(y + p.gu * u + p.gv * v), light(y + p.bu * u));
            c[i][k] = g;
            s.x += g.x; s.y += g.y; s.z += g.z;
        }
        ((float4 *)p.lin)[(u64)(qy + i * ((p.h + 1) / 2)) * p.lp + qx] = make_float4(.25f * s.x, .25f * s.y, .25f * s.z, 0.f);
    }
    for (int k = 0; k < 4; k++) put(p.xyb, p.xp, 2 * qx + (k & 1), 2 * qy + (k >> 1), to_xyb(c[0][k]), to_xyb(c[1][k]));
}

// Every smaller size: half the width and height, averaged in linear light
extern "C" __global__ void s2_next(S2Next p) {
    const int qx = blockIdx.x * blockDim.x + threadIdx.x, qy = blockIdx.y * blockDim.y + threadIdx.y;
    if (2 * qx >= p.w || 2 * qy >= p.h) return;
    float3 c[2][4];
    for (int i = 0; i < 2; i++) {
        float3 s = make_float3(0.f, 0.f, 0.f);
        for (int k = 0; k < 4; k++) {
            const int x = min(2 * qx + (k & 1), p.w - 1), y = min(2 * qy + (k >> 1), p.h - 1);
            const float4 g = ((const float4 *)p.from)[(u64)(y + i * p.h) * p.fp + x];
            c[i][k] = make_float3(g.x, g.y, g.z);
            s.x += g.x; s.y += g.y; s.z += g.z;
        }
        if (p.lin) ((float4 *)p.lin)[(u64)(qy + i * ((p.h + 1) / 2)) * p.lp + qx] = make_float4(.25f * s.x, .25f * s.y, .25f * s.z, 0.f);
    }
    for (int k = 0; k < 4; k++) {
        const int x = 2 * qx + (k & 1), y = 2 * qy + (k >> 1);
        if (x < p.w && y < p.h) put(p.xyb, p.xp, x, y, to_xyb(c[0][k]), to_xyb(c[1][k]));
    }
}

// One tile of one colour: blur the tile inside the block (first across, then down), compare, add up. 8 warps of 32 threads: a
// warp works on a row, a thread on a column.
extern "C" __global__ void s2_tile(S2Tile p) {
    __shared__ float2 src[E][E];
    __shared__ float hb[E][5][T];
    __shared__ float part[8][6];
    const int lane = threadIdx.x & 31, warp = threadIdx.x >> 5, x0 = blockIdx.x * T, y0 = blockIdx.y * T;
    const u64 img = p.xyb[blockIdx.z];
    for (int y = warp; y < E; y += 8)
        for (int x = lane; x < E; x += 32) {
            const int px = x0 + x - R, py = y0 + y - R;
            float2 v = make_float2(0.f, 0.f);  // beyond the edge: zero, as in the reference
            if (px >= 0 && py >= 0 && px < p.w && py < p.h) {
                v = __half22float2(((const half2 *)img)[(u64)py * p.xp + px]);
            }
            src[y][x] = v;
        }
    __syncthreads();
    for (int y = warp; y < E; y += 8) {
        float a = 0, b = 0, aa = 0, bb = 0, ab = 0;
        for (int t = -R; t <= R; t++) {
            const float2 v = src[y][lane + R + t];
            const float k = w[t < 0 ? -t : t], ka = k * v.x, kb = k * v.y;
            a += ka; b += kb; aa += ka * v.x; bb += kb * v.y; ab += ka * v.y;
        }
        hb[y][0][lane] = a; hb[y][1][lane] = b; hb[y][2][lane] = aa; hb[y][3][lane] = bb; hb[y][4][lane] = ab;
    }
    __syncthreads();
    float s[6] = {0, 0, 0, 0, 0, 0};
    if (x0 + lane < p.w)
        for (int y = warp; y < T && y0 + y < p.h; y += 8) {
            float m1 = 0, m2 = 0, aa = 0, bb = 0, ab = 0;
            for (int t = -R; t <= R; t++) {
                const float k = w[t < 0 ? -t : t];
                const int r = y + R + t;
                m1 += k * hb[r][0][lane]; m2 += k * hb[r][1][lane]; aa += k * hb[r][2][lane]; bb += k * hb[r][3][lane]; ab += k * hb[r][4][lane];
            }
            const float2 v = src[y + R][lane + R];
            const float C2 = 0.0009f, dm = m1 - m2;
            const float d = fmaxf(1.f - (1.f - dm * dm) * (2.f * (ab - m1 * m2) + C2) / ((aa - m1 * m1) + (bb - m2 * m2) + C2), 0.f);
            const float e = (1.f + fabsf(v.y - m2)) / (1.f + fabsf(v.x - m1)) - 1.f;
            const float d2 = d * d, e2 = e * e;
            s[0] += d; s[1] += d2 * d2;
            if (e > 0.f) { s[2] += e; s[3] += e2 * e2; }
            else { s[4] -= e; s[5] += e2 * e2; }
        }
    for (int i = 0; i < 6; i++) {  // always in the same order: the same result every time
        float v = s[i];
        for (int k = 16; k; k >>= 1) v += __shfl_xor_sync(0xffffffffu, v, k);
        if (lane == i) part[warp][i] = v;
    }
    __syncthreads();
    if (warp == 0 && lane < 6) {
        double v = 0;
        for (int k = 0; k < 8; k++) v += part[k][lane];
        atomicAdd((u64 *)p.sum + blockIdx.z * 6 + lane, (u64)(v * FIX + 0.5));
    }
}
