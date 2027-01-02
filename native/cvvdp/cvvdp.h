// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// CVVDP (ColorVideoVDP) on the card (kernels in cvvdp.cu). Every pair of videos has a CvRing with the pictures of the last 250 ms,
// push() takes the next pair. Cvvdp::run() gives the score of the moment, its centre lies half of that time back. One Cvvdp serves
// several rings one after the other, so the big work pictures are not needed for every piece.
#pragma once
#include <algorithm>
#include <cmath>
#include <condition_variable>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>
#include "cvvdp_csf.h"
#include "cvvdp_ptx.h"  // cvvdp_ptx, made from cvvdp.cu by build.bat

struct CvFirst {  // same in cvvdp.cu, as the two below
    unsigned long long ring[2], out, size[2];
    int pitch[2], ten[2];
    int w, h, op, n;
    int slot[62];
    float tap[62][4];
    float m[3][3], add[4];
    float ys, yo, cs, rv, gu, gv, bu, hlg;
    unsigned long long curve;
};
struct CvDown { unsigned long long from, to; int w, h, fp, tp; };
struct CvBand {
    unsigned long long fine, coarse, sum, sens, map;
    int w, h, fp, cp, cw, ch, row, blur;
    float p, q[4], c, x[4][4];
    float lo, step, top, pad;
};
struct CvScreen {
    double peak = 200, contrast = 1000, ambient = 250;  // cd/m2, 1:x, lux
    double ppd = 37.843;                                // pixels per degree
    enum Curve { SDR, PQ, HLG } curve = SDR;
    bool wide = false;  // BT.2020 colours
    // Screens of the reference, seen from twice their height: standard_fhd and standard_4k, or their HDR counterparts
    static CvScreen of(Curve c, bool wide, double ppd) {
        CvScreen s;
        s.curve = c;
        s.wide = wide || c != SDR;
        s.ppd = ppd;
        if (c != SDR) { s.peak = 1500; s.contrast = 1e6; s.ambient = 10; }
        return s;
    }
};
struct CvPic { CUdeviceptr y, uv; int pitch; };  // NV12, P010 or Y, U, V one below the other
struct CvForm {  // what both pictures look like, 0 = result, 1 = source
    int w = 0, h = 0;
    double fps = 0;
    bool ten[2] = {false, false}, planar[2] = {false, false};
    int space = 0;  // AVCOL_SPC_...
    bool full = false;
    CvScreen sc;
    // Pictures in 250 ms (24.0000001 per second are 24). Up to 245 count as 240: times in MKV are whole milliseconds
    int taps() const { const int n = (int)ceil(0.25 * fps / 2 - 0.005) * 2 + 1; return fps <= 245 ? std::min(n, 61) : n; }
    std::string key() const {
        char b[200];
        snprintf(b, sizeof b, "%dx%d %.4f %d%d%d%d %d %d %.4f %d %d", w, h, fps, ten[0], ten[1], planar[0], planar[1], space, full, sc.ppd, (int)sc.curve, sc.wide);
        return b;
    }
};

// Finished things wait here for the next piece. most > 0: at most so many exist, the next one waits
template <class T> struct CvLease {
    T *p = nullptr;
    struct Pool { std::mutex m; std::condition_variable cv; std::vector<T *> free; int open = 0; };
    static Pool &pool() { static Pool x; return x; }
    bool get(const CvForm &f, int most, std::string &err) {
        Pool &q = pool();
        T *old = nullptr;
        {
            std::unique_lock<std::mutex> g(q.m);
            q.cv.wait(g, [&] { return most <= 0 || !q.free.empty() || q.open < most; });
            const std::string k = f.key();
            for (auto i = q.free.begin(); i != q.free.end(); ++i)
                if ((*i)->key == k) { p = *i; q.free.erase(i); return true; }
            if (!q.free.empty()) { old = q.free.front(); q.free.erase(q.free.begin()); q.open--; }  // for another video
            q.open++;
        }
        delete old;
        p = new T;
        p->key = f.key();
        if (p->open(f, err)) return true;
        delete p;
        p = nullptr;
        { std::lock_guard<std::mutex> g(q.m); q.open--; }
        q.cv.notify_one();
        return false;
    }
    void put() {
        if (!p) return;
        { std::lock_guard<std::mutex> g(pool().m); pool().free.push_back(p); }
        p = nullptr;
        pool().cv.notify_one();
    }
    ~CvLease() { put(); }
    static void clear() {  // give the memory back
        std::vector<T *> v;
        { std::lock_guard<std::mutex> g(pool().m); v.swap(pool().free); pool().open -= (int)v.size(); }
        for (T *t : v) delete t;
        pool().cv.notify_all();
    }
};

struct CvRing {
    std::string key;
    int W = 0, H = 0, taps = 0, pitch[2] = {}, planar[2] = {}, bytes[2] = {};
    size_t size[2] = {};
    CUdeviceptr mem[2] = {};
    CUstream st = nullptr;
    CUevent done = nullptr;
    int64_t seen = 0;  // pictures so far, set to 0 for a new piece
    ~CvRing() {
        if (st) cuStreamSynchronize(st);
        for (CUdeviceptr p : mem) if (p) cuMemFree(p);
        if (done) cuEventDestroy(done);
        if (st) cuStreamDestroy(st);
    }
    bool open(const CvForm &f, std::string &err) {
        W = f.w; H = f.h; taps = f.taps();
        if (taps > 61) { err = "more than 240 pictures per second"; return false; }
        for (int i = 0; i < 2; i++) {
            bytes[i] = f.ten[i] ? 2 : 1;
            planar[i] = f.planar[i];
            pitch[i] = ((W + 1) / 2 * 2 * bytes[i] + 255) / 256 * 256;
            size[i] = (size_t)pitch[i] * (H + (H + 1) / 2);
            CK(cuMemAlloc(&mem[i], size[i] * taps));
        }
        CK(cuStreamCreate(&st, CU_STREAM_NON_BLOCKING));
        CK(cuEventCreate(&done, CU_EVENT_BLOCKING_SYNC | CU_EVENT_DISABLE_TIMING));
        return true;
    }
    size_t used() const { return (size[0] + size[1]) * taps; }
    // Next pair, 0 = result, 1 = source. after = what has to be finished first. When this returns, the pictures may be reused
    bool push(const CvPic pic[2], CUevent after, std::string &err) {
        const int s = (int)(seen % taps);
        if (after) CK(cuStreamWaitEvent(st, after, CU_EVENT_WAIT_DEFAULT));
        for (int i = 0; i < 2; i++) {
            const int cw = (W + 1) / 2, ch = (H + 1) / 2;
            for (int k = 0; k < (planar[i] ? 3 : 2); k++) {
                const int half = k && planar[i] ? 2 : 1;
                const size_t skip = k == 2 ? 1 : 0;
                CUDA_MEMCPY2D c = {};
                c.srcMemoryType = c.dstMemoryType = CU_MEMORYTYPE_DEVICE;
                c.srcPitch = pic[i].pitch / half;
                c.srcDevice = k ? pic[i].uv + skip * c.srcPitch * ch : pic[i].y;
                c.dstPitch = pitch[i] / half;
                c.dstDevice = mem[i] + s * size[i] + (k ? (size_t)H * pitch[i] + skip * c.dstPitch * ch : 0);
                c.WidthInBytes = (size_t)(!k ? W : half == 2 ? cw : cw * 2) * bytes[i];
                c.Height = k ? ch : H;
                CK(cuMemcpy2DAsync(&c, st));
            }
        }
        seen++;
        CK(cuEventRecord(done, st));
        CK(cuEventSynchronize(done));
        return true;
    }
};

struct Cvvdp {
    static const int BANDS = 16, FINE = 993;  // steps of the sensitivity texture
#ifdef CV_FLOAT
    static const int PX = 32;
#else
    static const int PX = 16;
#endif
    std::string key;
    int W = 0, H = 0, levels = 0, taps = 0, lw[BANDS], lh[BANDS];
    CUdeviceptr lv[BANDS] = {}, mem = 0, sums = 0;
    size_t used = 0;  // bytes of graphics memory
    bool planar = false;  // only the source, only 8 bit
    CvScreen sc;
    double tap[4][61], sens_base[4][32];
    CvFirst first{};
    CvBand band[BANDS];
    unsigned long long *host = nullptr;
    float *base = nullptr;
    CUarray sens_a = nullptr, curve_a = nullptr;
    CUtexObject sens_t = 0, curve_t = 0;
    CUstream st = nullptr;
    CUevent done = nullptr;
    double *part = nullptr;  // tests only: time per step (first, down, band, rest), waits after each one
    bool where = false;        // set before run(): also say in which part of the picture the error is ...
    std::vector<float> field;  // ... namely the share of every field of 64x64 pixels in last * last
    static const int MAPPED = 6;  // in coarser sizes a pixel is larger than a field
    CUdeviceptr maps = 0;
    unsigned long long *maps_host = nullptr;
    size_t fields() const { return (size_t)((W + 63) / 64) * ((H + 63) / 64); }
    double q[4][BANDS];  // differences of the last run, per channel and size
    ~Cvvdp() {
        if (st) cuStreamSynchronize(st);
        if (sens_t) cuTexObjectDestroy(sens_t);
        if (curve_t) cuTexObjectDestroy(curve_t);
        if (sens_a) cuArrayDestroy(sens_a);
        if (curve_a) cuArrayDestroy(curve_a);
        for (CUdeviceptr p : {mem, sums}) if (p) cuMemFree(p);
        if (host) cuMemFreeHost(host);
        if (base) cuMemFreeHost(base);
        if (maps) cuMemFree(maps);
        if (maps_host) cuMemFreeHost(maps_host);
        if (done) cuEventDestroy(done);
        if (st) cuStreamDestroy(st);
    }
    static bool kernel(CUfunction &f, const char *name, std::string &err) {
        static std::mutex m;
        static CUmodule mod = nullptr;  // stays loaded
        std::lock_guard<std::mutex> g(m);
        if (!mod) CK(cuModuleLoadData(&mod, cvvdp_ptx));
        CK(cuModuleGetFunction(&f, mod, name));
        return true;
    }
    static double safe(double x, double p) { return pow(x + 1e-5, p) - pow(1e-5, p); }  // as in the reference
    static bool texture(CUarray &a, CUtexObject &t, const float *v, int w, int h, int channels, bool normal, std::string &err) {
        CUDA_ARRAY_DESCRIPTOR d = {(size_t)w, (size_t)h, CU_AD_FORMAT_FLOAT, (unsigned)channels};
        CK(cuArrayCreate(&a, &d));
        if (h) {
            CUDA_MEMCPY2D c = {};
            c.srcMemoryType = CU_MEMORYTYPE_HOST; c.srcHost = v; c.srcPitch = c.WidthInBytes = (size_t)w * channels * 4;
            c.dstMemoryType = CU_MEMORYTYPE_ARRAY; c.dstArray = a; c.Height = h;
            CK(cuMemcpy2D(&c));
        } else CK(cuMemcpyHtoA(a, 0, v, (size_t)w * channels * 4));
        CUDA_RESOURCE_DESC r = {};
        r.resType = CU_RESOURCE_TYPE_ARRAY;
        r.res.array.hArray = a;
        CUDA_TEXTURE_DESC x = {};
        x.addressMode[0] = x.addressMode[1] = CU_TR_ADDRESS_MODE_CLAMP;
        x.filterMode = CU_TR_FILTER_MODE_LINEAR;
        x.flags = normal ? CU_TRSF_NORMALIZED_COORDINATES : 0;
        CK(cuTexObjectCreate(&t, &r, &x, nullptr));
        return true;
    }
    bool open(const CvForm &form, std::string &err) {
        int w = W = form.w, h = H = form.h;
        const int space = form.space;
        const bool full = form.full;
        const double fps = form.fps;
        sc = form.sc;
        // --- time: weights of the last 250 ms
        taps = form.taps();
        if (taps > 61) { err = "more than 240 pictures per second"; return false; }
        static const double sigma[4] = {5.79336, 14.1255, 6.63661, 0.12314}, beta[4] = {1.3314, 1.1196, 0.947901, 0.1898};
        for (int c = 0; c < 4; c++)
            for (int i = 0; i < taps; i++) {
                double s = 0;
                for (int k = 0; k <= taps / 2; k++) {
                    const double om = fps / 2 * k / (taps / 2), r = c < 3 ? exp(-pow(om, beta[c]) / sigma[c]) : exp(-pow(pow(om, beta[3]) - pow(5, beta[3]), 2) / sigma[3]);
                    s += (k ? 2 : 1) * r * cos(2 * 3.14159265358979323846 * k * (i - taps / 2) / taps);
                }
                tap[c][i] = s / taps;
            }
        // --- colour: RGB -> XYZ -> cones -> light, red-green, yellow-violet
        static const double cone[3][3] = {{0.187596268556126, 0.585168649077728, -0.026384263306304}, {-0.133397430663221, 0.405505777260049, 0.034502127690364}, {0.000244379021663, -0.000542995890619, 0.019406849066323}};
        static const double dkl[3][3] = {{1, 1, 0}, {1, -2.311130179947035, 0}, {-1, -1, 50.977571328718781}};
        static const double xyz[2][3][3] = {{{0.4124564, 0.3575761, 0.1804375}, {0.2126729, 0.7151522, 0.0721750}, {0.0193339, 0.1191920, 0.9503041}}, {{0.6370, 0.1446, 0.1689}, {0.2627, 0.6780, 0.0593}, {0.0000, 0.0281, 1.0610}}};
        const double black = sc.peak / sc.contrast, refl = sc.ambient / 3.14159265358979323846 * 0.005;
        for (int i = 0; i < 3; i++) {
            double row = 0;
            for (int j = 0; j < 3; j++) {
                double s = 0;
                for (int a = 0; a < 3; a++) for (int b = 0; b < 3; b++) s += dkl[i][a] * cone[a][b] * xyz[sc.wide][b][j];
                row += s;
                first.m[i][j] = (float)(s * (sc.curve == CvScreen::PQ ? 1 : sc.peak - black));
            }
            double all = 0;
            for (int t = 0; t < taps; t++) all += tap[i][t];
            first.add[i] = (float)(row * (black + refl) * all);
        }
        first.add[3] = 0;  // flicker: the weights add up to nothing
        const double kr = space == AVCOL_SPC_BT709 ? 0.2126 : space == AVCOL_SPC_BT2020_NCL ? 0.2627 : 0.299, kb = space == AVCOL_SPC_BT709 ? 0.0722 : space == AVCOL_SPC_BT2020_NCL ? 0.0593 : 0.114, kg = 1 - kr - kb;
        first.ys = full ? 1 / 255.f : 1 / 219.f;
        first.yo = full ? 0.f : 16.f;
        first.cs = full ? 1 / 255.f : 1 / 224.f;
        first.rv = (float)(2 * (1 - kr));
        first.bu = (float)(2 * (1 - kb));
        first.gu = (float)(-2 * (1 - kb) * kb / kg);
        first.gv = (float)(-2 * (1 - kr) * kr / kg);
        if (sc.curve != CvScreen::SDR) {  // screen value -> cd/m2 (PQ), or light of the scene (HLG)
            std::vector<float> v(4096);
            for (int i = 0; i < 4096; i++) {
                const double x = i / 4095.0;
                if (sc.curve == CvScreen::PQ) {
                    const double e = pow(x, 1 / 78.84375), l = 10000 * pow(std::max(e - 0.8359375, 0.0) / (18.8515625 - 18.6875 * e), 1 / 0.1593017578125);
                    v[i] = (float)std::min(std::max(l, 0.005), sc.peak);
                } else {
                    const double q = 0.17883277, b = 1 - 4 * q, c = 0.5 - q * log(4 * q);
                    v[i] = (float)(x <= 0.5 ? x * x / 3 : (exp((x - c) / q) + b) / 12);
                }
            }
            if (!texture(curve_a, curve_t, v.data(), 4096, 0, 1, true, err)) return false;
            first.curve = curve_t;
            if (sc.curve == CvScreen::HLG) first.hlg = (float)(0.2 + (sc.peak > 1000 ? 0.42 * log10(sc.peak / 1000) - 0.07623 * log10(std::max(sc.ambient, 0.001) / 5) : 0));
        }
        // --- sizes
        const int most = (int)floor(log2((double)std::min(w, h))) - 1;
        int lowest = most;
        for (int i = 0; i < 15; i++) if ((i ? 0.3228 * pow(2, 1 - i) : 1) * sc.ppd / 2 <= 0.2) { lowest = i; break; }
        levels = std::min(std::max(lowest + 1, 0), most) + 1;
        if (levels < 2) { err = "picture too small"; return false; }
        size_t all = 0, at[BANDS];
        for (int l = 0; l < levels; l++, w = (w + 1) / 2, h = (h + 1) / 2) { lw[l] = w; lh[l] = h; at[l] = all; all += ((size_t)w * h * PX + 255) / 256 * 256; }
        CK(cuMemAlloc(&mem, all));
        for (int l = 0; l < levels; l++) lv[l] = mem + at[l];
        first.w = W; first.h = H; first.op = W; first.n = taps; first.out = lv[0];
        used = all;
        for (int i = 0; i < 2; i++) first.ten[i] = form.ten[i];
        if (form.planar[0] || (form.planar[1] && sc.curve != CvScreen::SDR)) { err = "unsupported pixel format"; return false; }
        planar = form.planar[1];
        // --- sensitivity over light for every size, everything constant already multiplied in
        const double corr = pow(10, -0.2797423303127289 / 20), l0 = log10(0.005), l1 = 4;
        std::vector<float> s((size_t)FINE * levels * 4);
        for (int b = 0; b < levels; b++) {
            const double rho = b == levels - 1 ? 0.1 : (b ? 0.3228 * pow(2, 1 - b) : 1) * sc.ppd / 2, f = (log10(rho) + 1) / (log10(64.0) + 1) * 31;
            const int i = std::min(std::max((int)ceil(f) - 1, 0), 30);
            for (int c = 0; c < 4; c++) {
                double v[32];
                for (int k = 0; k < 32; k++) v[k] = cv_csf[c][k][i] + (cv_csf[c][k][i + 1] - cv_csf[c][k][i]) * (f - i);
                if (b == levels - 1) memcpy(sens_base[c], v, sizeof v);
                for (int k = 0; k < FINE; k++) {
                    const int n = std::min(k / 32, 30);
                    const double x = v[n] + (v[n + 1] - v[n]) * (k / 32.0 - n);
                    s[((size_t)b * FINE + k) * 4 + c] = (float)(pow(10, x) * corr * (b ? 2 : 1) * (c == 1 ? 1.45 : 1));
                }
            }
        }
        if (!texture(sens_a, sens_t, s.data(), FINE, levels, 4, false, err)) return false;
        CK(cuMemAlloc(&sums, BANDS * 4 * 8));
        CK(cuMemHostAlloc((void **)&host, BANDS * 4 * 8, 0));
        CK(cuMemHostAlloc((void **)&base, (size_t)lw[levels - 1] * lh[levels - 1] * PX, 0));
        CK(cuStreamCreate(&st, CU_STREAM_NON_BLOCKING));
        CK(cuEventCreate(&done, CU_EVENT_BLOCKING_SYNC | CU_EVENT_DISABLE_TIMING));
        // --- masking
        static const double mq[4] = {1.302622675895691, 2.8885908126831055, 3.6807713508605957, 3.588787317276001};
        static const double xcm[16] = {-0.18950104713439941, -5.962151050567627, -4.31834602355957, -1.9321587085723877, 2.5655593872070312, 0.34406712651252747, -2.719646453857422, -0.4970424771308899,
                                       3.8118371963500977, -1.0051705837249756, -0.5193376541137695, -0.5653647780418396, -7.054771423339844, -5.527150630950928, -3.5106418132781982, -2.08804988861084};
        for (int b = 0; b + 1 < levels; b++) {
            CvBand &p = band[b];
            p = {lv[b], lv[b + 1], sums + b * 32, sens_t, 0, lw[b], lh[b], lw[b], lw[b + 1], lw[b + 1], lh[b + 1], b, lw[b] > 6 && lh[b] > 6};
            p.p = 2.264355182647705f;
            p.c = (float)pow(10, -0.7954971194267273);
            for (int c = 0; c < 4; c++) { p.q[c] = (float)mq[c]; for (int o = 0; o < 4; o++) p.x[c][o] = (float)pow(2, xcm[c * 4 + o]); }
            p.lo = (float)log2(0.005);
            p.step = (float)((FINE - 1) / ((l1 - l0) * log2(10.0)));
            p.top = FINE - 1;
        }
        return true;
    }
    // At the start the first picture counts for all before it, as in the reference
    bool run(const CvRing &ring, double &jod, std::string &err) {
        CUfunction f1, f2, f3;
        if (!kernel(f1, sc.curve != CvScreen::SDR ? "cv_first_hdr" : planar ? "cv_first_planar" : "cv_first", err) || !kernel(f2, "cv_down", err) || !kernel(f3, "cv_band", err)) return false;
        for (int i = 0; i < 2; i++) { first.ring[i] = ring.mem[i]; first.size[i] = ring.size[i]; first.pitch[i] = ring.pitch[i]; }
        for (int t = 0; t < taps; t++) {
            first.slot[t] = (int)(std::max<int64_t>(ring.seen - taps + t, 0) % taps);
            for (int c = 0; c < 4; c++) first.tap[t][c] = (float)tap[c][t];
        }
        auto grid = [](int n, int b) { return (unsigned)((n + b - 1) / b); };
        double t0 = part ? now_ms() : 0;
        auto step = [&](int i) { if (part) { cuStreamSynchronize(st); const double t = now_ms(); part[i] += t - t0; t0 = t; } };
        CK(cuMemsetD32Async(sums, 0, BANDS * 8, st));
        const int mapped = where ? std::min((int)MAPPED, levels - 1) : 0;
        const size_t one = fields() * 4 * 8;  // bytes per size
        if (where) {
            if (!maps) CK(cuMemAlloc(&maps, one * MAPPED));
            if (!maps_host) CK(cuMemHostAlloc((void **)&maps_host, one * MAPPED, 0));
            CK(cuMemsetD32Async(maps, 0, one * MAPPED / 4, st));
        }
        for (int l = 0; l + 1 < levels; l++) band[l].map = l < mapped ? maps + l * one : 0;
        { void *a[] = {&first}; CK(cuLaunchKernel(f1, grid((W + 1) / 2, 32), grid((H + 1) / 2, 8), 1, 32, 8, 1, 0, st, a, nullptr)); }
        step(0);
        for (int l = 0; l + 1 < levels; l++) {
            CvDown p = {lv[l], lv[l + 1], lw[l], lh[l], lw[l], lw[l + 1]};
            void *a[] = {&p};
            CK(cuLaunchKernel(f2, grid(lw[l + 1], 32), grid(lh[l + 1], 8), 1, 32, 8, 1, 0, st, a, nullptr));
            step(1);
            void *b[] = {&band[l]};
            CK(cuLaunchKernel(f3, grid(lw[l], 32), grid(lh[l], 32), 1, 256, 1, 1, 0, st, b, nullptr));
            step(2);
        }
        const int L = levels - 1, n = lw[L] * lh[L];
        CK(cuMemcpyDtoHAsync(host, sums, BANDS * 4 * 8, st));
        if (where) CK(cuMemcpyDtoHAsync(maps_host, maps, one * MAPPED, st));
        CK(cuMemcpyDtoHAsync(base, lv[L], (size_t)n * PX, st));
        CK(cuEventRecord(done, st));
        CK(cuEventSynchronize(done));
        for (int l = 0; l < L; l++) for (int c = 0; c < 4; c++) q[c][l] = safe(host[l * 4 + c] / 4194304.0 / ((double)lw[l] * lh[l]), 0.5);
        // smallest size: brightness of the whole picture, tiny, done here
        auto at = [&](int i, int c) -> double {
#ifdef CV_FLOAT
            return base[i * 8 + c];
#else
            const unsigned h = ((const unsigned short *)base)[i * 8 + c], e = h >> 10 & 31, m = h & 1023;
            const double v = e ? ldexp(1024 + m, (int)e - 25) : ldexp(m, -24);
            return h & 0x8000 ? -v : v;
#endif
        };
        double mean[2] = {0, 0};
        for (int i = 0; i < n; i++) for (int s = 0; s < 2; s++) mean[s] += std::max(at(i, s * 4), 0.01) / n;
        const double pos = std::min(std::max((log10(mean[1]) - log10(0.005)) / (4 - log10(0.005)) * 31, 0.0), 31.0);
        const int k = std::min((int)pos, 30);
        for (int c = 0; c < 4; c++) {
            const double s = pow(10, sens_base[c][k] + (sens_base[c][k + 1] - sens_base[c][k]) * (pos - k) - 0.2797423303127289 / 20);
            double v = 0;
            for (int i = 0; i < n; i++) v += safe(fabs(std::min(at(i, c) / mean[0], 1000.0) - std::min(at(i, 4 + c) / mean[1], 1000.0)) * s, 2);
            q[c][L] = safe(v / n, 0.5);
        }
        static const double wc[4] = {1, 1, 1, 0.8081134557723999}, wb[4] = {0.0036334486212581396, 1.6627724170684814, 4.11874532699585, 25.25969886779785};
        double sc4 = 0;
        for (int c = 0; c < 4; c++) {
            double s = 0;
            for (int l = 0; l < levels; l++) s += safe(q[c][l] * wc[c] * (l == L ? wb[c] : 1), 4);
            sc4 += safe(safe(s, 0.25), 4);
        }
        last = safe(sc4, 0.25);
        if (where) {  // last^2 is the sum of (w q)^4 / last^2, and q^2 the mean over the pixels of a size
            const size_t n = fields();
            const double all = std::max(last * last, 1e-12);
            double rest = all;
            field.assign(n, 0);
            for (int l = 0; l < mapped; l++)
                for (int c = 0; c < 4; c++) {
                    const double f = pow(wc[c], 4) * q[c][l] * q[c][l] / all / 4194304.0 / ((double)lw[l] * lh[l]);
                    for (size_t i = 0; i < n; i++) { const double v = f * maps_host[(l * n + i) * 4 + c]; field[i] += (float)v; rest -= v; }
                }
            for (auto &x : field) x += (float)(std::max(rest, 0.0) / n);  // the coarse sizes belong to everyone
        }
        jod = score(last);
        step(3);
        return true;
    }
    double last = 0;  // difference of the last run; several are put together as the root of their mean square
    static double score(double q) { return q <= 0.1 ? 10 - 0.0439569391310215 * pow(0.1, 0.9302042722702026 - 1) * q : 10 - 0.0439569391310215 * pow(q, 0.9302042722702026); }
};
