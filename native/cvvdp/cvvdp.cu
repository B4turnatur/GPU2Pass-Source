// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// CVVDP (ColorVideoVDP) on the card, for the live quality control and for tests. cvvdp.h starts these kernels, build.bat compiles them to PTX.
// Own code after the reference of the University of Cambridge (MIT, github.com/gfxdisp/ColorVideoVDP, version 0.5.9): same steps,
// same constants. Pictures come straight from decoder or encoder, nothing leaves the card but the sums and one tiny picture.
//
//   cv_first  colour and time: the last n pictures (250 ms) become four channels, for the result (T) and the source (R)
//   cv_down   half the size, 5 x 5 pixels
//   cv_band   one size: contrast against the next smaller size, sensitivity, masking, differences added up
#include <cuda_fp16.h>
#define TAPS 61  // 240 pictures/s
#define T 32     // tile: pixels per side
#define R 6      // blur: pixels to each side
#define E (T + 2 * R)
#define FIX 4194304.0  // 2^22: sums are added up as whole numbers, so the result does not depend on the order

typedef unsigned long long u64;
struct CvFirst {  // same in cvvdp.h, as the two below
    u64 ring[2], out;         // 0 = result, 1 = source: pictures one after another, NV12 or P010
    u64 size[2];              // bytes per picture
    int pitch[2], ten[2];
    int w, h, op, n;          // pixels, pixels per row of out, pictures
    int slot[TAPS + 1];       // where the pictures are, oldest first
    float tap[TAPS + 1][4];   // weight in light, red-green, yellow-violet, flicker
    float m[3][3], add[4];    // linear RGB -> the three colours, already in cd/m2; constant part (black, reflections)
    float ys, yo, cs, rv, gu, gv, bu, hlg;  // hlg = brightness exponent of HLG screens less 1, 0 = no HLG
    u64 curve;                // 0 = sRGB, otherwise a texture
};
struct CvDown {
    u64 from, to;
    int w, h, fp, tp;  // size of from
};
struct CvBand {
    u64 fine, coarse, sum, sens, map;  // sens = texture: sensitivity over light, one row per size. map = the sums once more per field of 64x64, 0 = not wanted
    int w, h, fp, cp, cw, ch, row, blur;
    float p, q[4], c, x[4][4];    // masking: exponents, 10^mask_c, weights [from][to]
    float lo, step, top, pad;     // log2(light) -> place in the texture
};

// Eight numbers per pixel: four of the result, four of the source
#ifdef CV_FLOAT
#define PX 32
static __device__ __forceinline__ void load(u64 img, u64 at, float4 &t, float4 &r) { const float4 *p = (const float4 *)(img + at * PX); t = p[0]; r = p[1]; }
static __device__ __forceinline__ void store(u64 img, u64 at, float4 t, float4 r) { float4 *p = (float4 *)(img + at * PX); p[0] = t; p[1] = r; }
#else
#define PX 16
static __device__ __forceinline__ float2 half_two(unsigned v) { half2 h; *(unsigned *)&h = v; return __half22float2(h); }
static __device__ __forceinline__ unsigned two_half(float a, float b) { const half2 h = __floats2half2_rn(a, b); return *(const unsigned *)&h; }
static __device__ __forceinline__ void load(u64 img, u64 at, float4 &t, float4 &r) {
    const uint4 v = *(const uint4 *)(img + at * PX);
    const float2 a = half_two(v.x), b = half_two(v.y), c = half_two(v.z), d = half_two(v.w);
    t = make_float4(a.x, a.y, b.x, b.y);
    r = make_float4(c.x, c.y, d.x, d.y);
}
static __device__ __forceinline__ void store(u64 img, u64 at, float4 t, float4 r) {
    *(uint4 *)(img + at * PX) = make_uint4(two_half(t.x, t.y), two_half(t.z, t.w), two_half(r.x, r.y), two_half(r.z, r.w));
}
#endif
static __device__ __forceinline__ float4 operator+(float4 a, float4 b) { return make_float4(a.x + b.x, a.y + b.y, a.z + b.z, a.w + b.w); }
static __device__ __forceinline__ float4 operator-(float4 a, float4 b) { return make_float4(a.x - b.x, a.y - b.y, a.z - b.z, a.w - b.w); }
static __device__ __forceinline__ float4 operator*(float a, float4 b) { return make_float4(a * b.x, a * b.y, a * b.z, a * b.w); }
static __device__ __forceinline__ float4 operator*(float4 a, float4 b) { return make_float4(a.x * b.x, a.y * b.y, a.z * b.z, a.w * b.w); }
static __device__ __forceinline__ void add(float4 &s, float k, float4 v) { s.x += k * v.x; s.y += k * v.y; s.z += k * v.z; s.w += k * v.w; }

static __device__ __forceinline__ float luma(u64 pic, int pitch, int ten, int x, int y) {
    const u64 r = pic + (u64)y * pitch;
    return ten ? ((const unsigned short *)r)[x] / 256.f : (float)((const unsigned char *)r)[x];  // both on the scale 0..255
}
static __device__ __forceinline__ float2 chroma(u64 uv, int pitch, int ten, int planar, int x, int y) {  // planar = rows of U, 0 = U and V taking turns
    if (planar) {
        const unsigned char *u = (const unsigned char *)uv + (u64)y * (pitch / 2) + x;
        return make_float2(u[0], u[(u64)planar * (pitch / 2)]);
    }
    const u64 r = uv + (u64)y * pitch;
    if (ten) { const ushort2 c = ((const ushort2 *)r)[x]; return make_float2(c.x / 256.f, c.y / 256.f); }
    const uchar2 c = ((const uchar2 *)r)[x];
    return make_float2(c.x, c.y);
}
static __device__ __forceinline__ float srgb(float v) {  // 0..1 -> linear, error below 8e-7
    float p = -0.0693649246f;
    p = p * v + 0.344726035f;
    p = p * v - 0.748934319f;
    p = p * v + 0.95905803f;
    p = p * v - 0.869963428f;
    p = p * v + 0.862865068f;
    p = p * v + 0.485476532f;
    p = p * v + 0.0352814211f;
    p = p * v + 0.000855218992f;
    return v > 0.04045f ? p : v * (1.f / 12.92f);
}

// Four pixels per thread. Colour in between is interpolated (samples sit on the left, between two rows)
template <bool SRGB, bool PLANAR> static __device__ __forceinline__ void first(const CvFirst &p) {  // PLANAR = the source has U and V in planes of their own
    const int qx = blockIdx.x * blockDim.x + threadIdx.x, qy = blockIdx.y * blockDim.y + threadIdx.y;
    const int cw = (p.w + 1) / 2, ch = (p.h + 1) / 2;
    if (qx >= cw || qy >= ch) return;
    const int x1 = min(qx + 1, cw - 1), up = max(qy - 1, 0), dn = min(qy + 1, ch - 1);
    float4 s[2][4];
#pragma unroll
    for (int i = 0; i < 2; i++)
#pragma unroll
        for (int k = 0; k < 4; k++) s[i][k] = make_float4(p.add[0], p.add[1], p.add[2], p.add[3]);
    for (int t = 0; t < p.n; t++) {
        const float4 tap = make_float4(p.tap[t][0], p.tap[t][1], p.tap[t][2], p.tap[t][3]);
#pragma unroll
        for (int i = 0; i < 2; i++) {
            const int pitch = p.pitch[i], ten = p.ten[i], pl = PLANAR && i ? ch : 0;  // asking for this at run time doubles the time of the whole step
            const u64 pic = p.ring[i] + p.slot[t] * p.size[i], uv = pic + (u64)p.h * pitch;
            const float2 a = chroma(uv, pitch, ten, pl, qx, qy), b = chroma(uv, pitch, ten, pl, x1, qy);
            const float2 ua = chroma(uv, pitch, ten, pl, qx, up), ub = chroma(uv, pitch, ten, pl, x1, up);
            const float2 da = chroma(uv, pitch, ten, pl, qx, dn), db = chroma(uv, pitch, ten, pl, x1, dn);
#pragma unroll
            for (int low = 0; low < 2; low++) {
                const float2 l = low ? da : ua, r = low ? db : ub;
                const float2 m0 = make_float2((.75f * a.x + .25f * l.x - 128.f) * p.cs, (.75f * a.y + .25f * l.y - 128.f) * p.cs);
                const float2 m2 = make_float2((.75f * b.x + .25f * r.x - 128.f) * p.cs, (.75f * b.y + .25f * r.y - 128.f) * p.cs);
#pragma unroll
                for (int right = 0; right < 2; right++) {
                    const float u = right ? .5f * (m0.x + m2.x) : m0.x, v = right ? .5f * (m0.y + m2.y) : m0.y;
                    const int x = min(2 * qx + right, p.w - 1), y = min(2 * qy + low, p.h - 1);
                    const float g = __saturatef((luma(pic, pitch, ten, x, y) - p.yo) * p.ys);
                    float cr = __saturatef(g + p.rv * v), cg = __saturatef(g + p.gu * u + p.gv * v), cb = __saturatef(g + p.bu * u);
                    if (SRGB) { cr = srgb(cr); cg = srgb(cg); cb = srgb(cb); }
                    else {
                        cr = tex1D<float>(p.curve, cr * (4095.f / 4096.f) + .5f / 4096.f);
                        cg = tex1D<float>(p.curve, cg * (4095.f / 4096.f) + .5f / 4096.f);
                        cb = tex1D<float>(p.curve, cb * (4095.f / 4096.f) + .5f / 4096.f);
                        if (p.hlg > 0.f) {  // the screen makes bright scenes brighter as a whole
                            const float f = exp2f(p.hlg * log2f(fmaxf(0.2627f * cr + 0.6780f * cg + 0.0593f * cb, 1e-9f)));
                            cr *= f; cg *= f; cb *= f;
                        }
                    }
                    const float Y = p.m[0][0] * cr + p.m[0][1] * cg + p.m[0][2] * cb;
                    float4 &o = s[i][2 * low + right];
                    o.x += tap.x * Y;
                    o.y += tap.y * (p.m[1][0] * cr + p.m[1][1] * cg + p.m[1][2] * cb);
                    o.z += tap.z * (p.m[2][0] * cr + p.m[2][1] * cg + p.m[2][2] * cb);
                    o.w += tap.w * Y;
                }
            }
        }
    }
#pragma unroll
    for (int k = 0; k < 4; k++) {
        const int x = 2 * qx + (k & 1), y = 2 * qy + (k >> 1);
        if (x < p.w && y < p.h) store(p.out, (u64)y * p.op + x, s[0][k], s[1][k]);
    }
}
extern "C" __global__ void cv_first(CvFirst p) { first<true, false>(p); }
extern "C" __global__ void cv_first_planar(CvFirst p) { first<true, true>(p); }
extern "C" __global__ void cv_first_hdr(CvFirst p) { first<false, false>(p); }

static __device__ __forceinline__ int mirror(int i, int n) { return i < 0 ? -1 - i : i >= n ? 2 * n - 1 - i : i; }  // the edge counts twice

extern "C" __global__ void cv_down(CvDown p) {
    const int x = blockIdx.x * blockDim.x + threadIdx.x, y = blockIdx.y * blockDim.y + threadIdx.y;
    if (x >= (p.w + 1) / 2 || y >= (p.h + 1) / 2) return;
    static const float k[5] = {.05f, .25f, .4f, .25f, .05f};
    float4 t = make_float4(0, 0, 0, 0), r = t;
    for (int j = 0; j < 5; j++) {
        const u64 row = (u64)mirror(2 * y + j - 2, p.h) * p.fp;
        float4 ht = make_float4(0, 0, 0, 0), hr = ht;
        for (int i = 0; i < 5; i++) {
            float4 a, b;
            load(p.from, row + mirror(2 * x + i - 2, p.w), a, b);
            add(ht, k[i], a); add(hr, k[i], b);
        }
        add(t, k[j], ht); add(r, k[j], hr);
    }
    store(p.to, (u64)y * p.tp + x, t, r);
}

static __constant__ float g[R + 1] = {0.13702282f, 0.12961803f, 0.10971929f, 0.08310854f, 0.05633176f, 0.03416694f, 0.01854402f};  // exp(-x^2 / 18), 13 pixels together 1
static __device__ __forceinline__ float power(float x, float p) { return exp2f(p * log2f(x + 1e-5f)); }  // the caller takes off 1e-5^p
static __device__ __forceinline__ float4 low4(float4 a, float4 b) { return make_float4(fminf(fabsf(a.x), fabsf(b.x)), fminf(fabsf(a.y), fabsf(b.y)), fminf(fabsf(a.z), fabsf(b.z)), fminf(fabsf(a.w), fabsf(b.w))); }
static __device__ __forceinline__ ushort4 pack(float4 v) {
    v = make_float4(fminf(v.x, 65000.f), fminf(v.y, 65000.f), fminf(v.z, 65000.f), fminf(v.w, 65000.f));
    return make_ushort4(__half_as_ushort(__float2half(v.x)), __half_as_ushort(__float2half(v.y)), __half_as_ushort(__float2half(v.z)), __half_as_ushort(__float2half(v.w)));
}
static __device__ __forceinline__ float4 unpack(ushort4 v) { return make_float4(__half2float(__ushort_as_half(v.x)), __half2float(__ushort_as_half(v.y)), __half2float(__ushort_as_half(v.z)), __half2float(__ushort_as_half(v.w))); }

// Four pixels of a band: contrast against the next smaller size, times sensitivity. low = what both pictures have, dif = difference
static __device__ __forceinline__ void contrast(const CvBand &p, int qx, int qy, float4 low[4], float4 dif[4]) {
    float4 et[3][2], er[3][2];  // rows of the smaller size, even and odd column
    for (int j = 0; j < 3; j++) {
        const u64 row = (u64)min(max(qy + j - 1, 0), p.ch - 1) * p.cp;
        float4 at, ar, bt, br, ct, cr;
        load(p.coarse, row + max(qx - 1, 0), at, ar);
        load(p.coarse, row + qx, bt, br);
        load(p.coarse, row + min(qx + 1, p.cw - 1), ct, cr);
        et[j][0] = .1f * (at + ct) + .8f * bt; er[j][0] = .1f * (ar + cr) + .8f * br;
        et[j][1] = .5f * (bt + ct); er[j][1] = .5f * (br + cr);
    }
    for (int k = 0; k < 4; k++) {
        const int c = k & 1, x = min(2 * qx + c, p.w - 1), y = min(2 * qy + (k >> 1), p.h - 1);
        const float4 t0 = k >> 1 ? .5f * (et[1][c] + et[2][c]) : .1f * (et[0][c] + et[2][c]) + .8f * et[1][c];
        const float4 r0 = k >> 1 ? .5f * (er[1][c] + er[2][c]) : .1f * (er[0][c] + er[2][c]) + .8f * er[1][c];
        float4 t, r;
        load(p.fine, (u64)y * p.fp + x, t, r);
        const float lt = 1.f / fmaxf(t0.x, .01f), lr = fmaxf(r0.x, .01f), ir = 1.f / lr;
        const float4 s = tex2D<float4>(p.sens, fminf(fmaxf((log2f(lr) - p.lo) * p.step, 0.f), p.top) + .5f, p.row + .5f);
        t = lt * (t - t0); r = ir * (r - r0);
        t = make_float4(fminf(t.x, 1000.f), fminf(t.y, 1000.f), fminf(t.z, 1000.f), fminf(t.w, 1000.f)) * s;
        r = make_float4(fminf(r.x, 1000.f), fminf(r.y, 1000.f), fminf(r.z, 1000.f), fminf(r.w, 1000.f)) * s;
        low[k] = low4(t, r);
        if (dif) dif[k] = t - r;
    }
}

// One tile: 256 threads, each does four pixels of the tile and up to four of the edge around it
extern "C" __global__ void cv_band(CvBand p) {
    __shared__ ushort4 low[E][E];
    __shared__ float4 hb[E][T];
    const int id = threadIdx.x, x0 = blockIdx.x * T, y0 = blockIdx.y * T;
    const int kx = id & 15, ky = id >> 4;  // my four pixels
    float4 dif[4], l[4];
    const bool mine = x0 + 2 * kx < p.w && y0 + 2 * ky < p.h;
    if (mine) {
        contrast(p, x0 / 2 + kx, y0 / 2 + ky, l, dif);
        for (int k = 0; k < 4; k++) low[R + 2 * ky + (k >> 1)][R + 2 * kx + (k & 1)] = pack(l[k]);
    }
    if (p.blur) {
        // edge: 22 x 22 fours without the 16 x 16 in the middle = 228
        if (id < 228) {
            int ex, ey;
            if (id < 66) { ey = id / 22; ex = id % 22; }
            else if (id < 132) { ey = 19 + (id - 66) / 22; ex = (id - 66) % 22; }
            else { ey = 3 + (id - 132) / 6; ex = (id - 132) % 6; if (ex > 2) ex += 16; }
            const int qx = x0 / 2 + ex - 3, qy = y0 / 2 + ey - 3;
            if (qx >= 0 && qy >= 0 && 2 * qx < p.w && 2 * qy < p.h) {
                contrast(p, qx, qy, l, nullptr);
                for (int k = 0; k < 4; k++) low[2 * ey + (k >> 1)][2 * ex + (k & 1)] = pack(l[k]);
            }
        }
        __syncthreads();
        // beyond the edge of the picture: mirrored, the edge counts once
        const int gx0 = x0 - R, gy0 = y0 - R;
        if (gx0 < 0 || gx0 + E > p.w) {
            for (int i = id; i < E * E; i += 256) {
                const int y = i / E, x = i % E, px = gx0 + x, py = gy0 + y;
                if (py >= 0 && py < p.h && (px < 0 || (px >= p.w && px < p.w + R))) low[y][x] = low[y][(px < 0 ? -px : 2 * p.w - 2 - px) - gx0];
            }
            __syncthreads();
        }
        if (gy0 < 0 || gy0 + E > p.h) {
            for (int i = id; i < E * E; i += 256) {
                const int y = i / E, x = i % E, py = gy0 + y;
                if (py < 0 || (py >= p.h && py < p.h + R)) low[y][x] = low[(py < 0 ? -py : 2 * p.h - 2 - py) - gy0][x];
            }
            __syncthreads();
        }
        const int lane = id & 31;
        for (int y = id >> 5; y < E; y += 8) {
            float4 s = g[0] * unpack(low[y][lane + R]);
            for (int t = 1; t <= R; t++) add(s, g[t], unpack(low[y][lane + R - t]) + unpack(low[y][lane + R + t]));
            hb[y][lane] = s;
        }
        __syncthreads();
    }
    float4 sum = make_float4(0, 0, 0, 0);
    if (mine)
        for (int k = 0; k < 4; k++) {
            const int x = 2 * kx + (k & 1), y = 2 * ky + (k >> 1);
            if (x0 + x >= p.w || y0 + y >= p.h) continue;
            float4 m;
            if (p.blur) {
                m = g[0] * hb[y + R][x];
                for (int t = 1; t <= R; t++) add(m, g[t], hb[y + R - t][x] + hb[y + R + t][x]);
            } else m = l[k];
            float a[4] = {m.x, m.y, m.z, m.w}, M[4] = {1.f, 1.f, 1.f, 1.f};
            for (int c = 0; c < 4; c++) {
                const float v = power(a[c] * p.c, p.q[c]);
                for (int o = 0; o < 4; o++) M[o] += p.x[c][o] * v;
            }
            const float4 d = dif[k];
            const float b[4] = {d.x, d.y, d.z, d.w};
            float e[4];
            for (int c = 0; c < 4; c++) {
                const float u = power(fabsf(b[c]), p.p) / M[c], top = 366.646637f;  // 10^d_max
                e[c] = top * u / (top + u) + 1e-5f;
            }
            sum = sum + make_float4(e[0] * e[0], e[1] * e[1], e[2] * e[2], e[3] * e[3]);
        }
    if (p.map && mine && p.row > 1) {  // four pixels together always lie in one field
        const int n = 64 >> p.row, f = ((y0 + 2 * ky) / n) * ((p.w + n - 1) / n) + (x0 + 2 * kx) / n;
        const float v[4] = {sum.x, sum.y, sum.z, sum.w};
        for (int c = 0; c < 4; c++) atomicAdd((u64 *)p.map + f * 4 + c, (u64)((double)v[c] * FIX + 0.5));
    }
    // add up in a fixed order: the same result every time
    __shared__ float4 part[8];
    for (int k = 16; k; k >>= 1) sum = sum + make_float4(__shfl_xor_sync(~0u, sum.x, k), __shfl_xor_sync(~0u, sum.y, k), __shfl_xor_sync(~0u, sum.z, k), __shfl_xor_sync(~0u, sum.w, k));
    if ((id & 31) == 0) part[id >> 5] = sum;
    __syncthreads();
    if (id < 4) {
        double v = 0;
        for (int k = 0; k < 8; k++) v += ((float *)&part[k])[id];
        atomicAdd((u64 *)p.sum + id, (u64)(v * FIX + 0.5));
        if (p.map && p.row < 2) {  // the whole tile lies in one field
            const int n = 64 >> p.row;
            atomicAdd((u64 *)p.map + ((y0 / n) * ((p.w + n - 1) / n) + x0 / n) * 4 + id, (u64)(v * FIX + 0.5));
        }
    }
}
