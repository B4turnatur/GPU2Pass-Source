// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// SSIMULACRA 2 on the card (kernels in ssimu2.cu). One Ssimu2 compares one pair of pictures at a time, all pieces of a process
// share a few of them (Ssimu2::Lease), because each one needs about 24 bytes of graphics memory per pixel.
#pragma once
#include "ssimu2_ptx.h"  // ssimu2_ptx, made from ssimu2.cu by build.bat

struct S2Pic { unsigned long long y, u, v; int yp, cp, ten; };  // same in ssimu2.cu, as the three below
struct S2First { S2Pic pic[2]; unsigned long long xyb[3], lin; int w, h, xp, lp; float ys, yo, cs, rv, gu, gv, bu; };
struct S2Next { unsigned long long from, xyb[3], lin; int w, h, fp, xp, lp; };
struct S2Tile { unsigned long long xyb[3], sum; int w, h, xp, pad; };

struct Ssimu2 {
    static const int LEVELS = 6, SUMS = LEVELS * 18;
    int W = 0, H = 0;
    CUdeviceptr mem = 0, sums = 0;
    unsigned long long *host = nullptr;
    CUstream st = nullptr;
    CUevent done = nullptr;
    size_t half = 0;  // bytes of one colour of the biggest size
    ~Ssimu2() {
        if (st) cuStreamSynchronize(st);
        if (mem) cuMemFree(mem);
        if (sums) cuMemFree(sums);
        if (host) cuMemFreeHost(host);
        if (done) cuEventDestroy(done);
        if (st) cuStreamDestroy(st);
    }
    static bool kernel(CUfunction &f, const char *name, std::string &err) {
        static std::mutex m;
        static CUmodule mod = nullptr;  // stays loaded
        std::lock_guard<std::mutex> g(m);
        if (!mod) CK(cuModuleLoadData(&mod, ssimu2_ptx));
        CK(cuModuleGetFunction(&f, mod, name));
        return true;
    }
    bool open(int w, int h, std::string &err) {
        W = w; H = h;
        half = ((size_t)w * h * 4 + 255) / 256 * 256;
        // three colours (reused by every size) and the pictures in linear light: 1/4 and, in turns with it, 1/16
        const size_t l1 = (size_t)((w + 1) / 2) * ((h + 1) / 2) * 32, l2 = (size_t)((w + 3) / 4 + 1) * ((h + 3) / 4 + 1) * 32;
        CK(cuMemAlloc(&mem, 3 * half + l1 + l2 + 512));
        CK(cuMemAlloc(&sums, SUMS * 8));
        CK(cuMemHostAlloc((void **)&host, SUMS * 8, 0));
        CK(cuStreamCreate(&st, CU_STREAM_NON_BLOCKING));
        CK(cuEventCreate(&done, CU_EVENT_BLOCKING_SYNC | CU_EVENT_DISABLE_TIMING));
        return true;
    }
    // space/full = matrix and range of both pictures; after = what has to be finished on the card first
    bool run(const S2Pic &a, const S2Pic &b, int space, bool full, CUevent after, double &score, std::string &err) {
        CUfunction first, next, tile;
        if (!kernel(first, "s2_first", err) || !kernel(next, "s2_next", err) || !kernel(tile, "s2_tile", err)) return false;
        if (after) CK(cuStreamWaitEvent(st, after, CU_EVENT_WAIT_DEFAULT));
        CK(cuMemsetD32Async(sums, 0, SUMS * 2, st));
        const CUdeviceptr lin[2] = {mem + 3 * half, mem + 3 * half + ((size_t)((W + 1) / 2) * ((H + 1) / 2) * 32 + 255) / 256 * 256};
        const double kr = space == AVCOL_SPC_BT709 ? 0.2126 : space == AVCOL_SPC_BT2020_NCL ? 0.2627 : 0.299, kb = space == AVCOL_SPC_BT709 ? 0.0722 : space == AVCOL_SPC_BT2020_NCL ? 0.0593 : 0.114, kg = 1 - kr - kb;
        int w = W, h = H;
        int lw[LEVELS], lh[LEVELS];
        auto grid = [](int n, int b) { return (unsigned)((n + b - 1) / b); };
        for (int l = 0; l < LEVELS && w >= 8 && h >= 8; l++) {
            lw[l] = w; lh[l] = h;
            const int nw = (w + 1) / 2, nh = (h + 1) / 2;
            if (l == 0) {
                S2First p = {{a, b}, {mem, mem + half, mem + 2 * half}, lin[0], w, h, w, nw};
                p.ys = full ? 1 / 255.f : 1 / 219.f;
                p.yo = full ? 0.f : 16.f;
                p.cs = full ? 1 / 255.f : 1 / 224.f;
                p.rv = (float)(2 * (1 - kr));
                p.bu = (float)(2 * (1 - kb));
                p.gu = (float)(-2 * (1 - kb) * kb / kg);
                p.gv = (float)(-2 * (1 - kr) * kr / kg);
                void *arg[] = {&p};
                CK(cuLaunchKernel(first, grid(nw, 32), grid(nh, 8), 1, 32, 8, 1, 0, st, arg, nullptr));
            } else {
                S2Next p = {lin[(l - 1) & 1], {mem, mem + half, mem + 2 * half}, l + 1 < LEVELS ? lin[l & 1] : 0, w, h, w, w, nw};
                void *arg[] = {&p};
                CK(cuLaunchKernel(next, grid(nw, 32), grid(nh, 8), 1, 32, 8, 1, 0, st, arg, nullptr));
            }
            S2Tile q = {{mem, mem + half, mem + 2 * half}, sums + l * 18 * 8, w, h, w, 0};
            void *arg[] = {&q};
            CK(cuLaunchKernel(tile, grid(w, 32), grid(h, 32), 3, 256, 1, 1, 0, st, arg, nullptr));
            if (l + 1 < LEVELS) { lw[l + 1] = lh[l + 1] = 0; }
            w = nw; h = nh;
        }
        CK(cuMemcpyDtoHAsync(host, sums, SUMS * 8, st));
        CK(cuEventRecord(done, st));
        CK(cuEventSynchronize(done));
        // weights of the reference, in its order: colour, size, mean and 4-norm, then structure, new edges, lost edges
        static const double weight[108] = {
            0.0, 0.0007376606707406586, 0.0, 0.0, 0.0007793481682867309, 0.0,
            0.0, 0.0004371155730107379, 0.0, 1.1041726426657346, 0.00066284834129271, 0.00015231632783718752,
            0.0, 0.0016406437456599754, 0.0, 1.8422455520539298, 11.441172603757666, 0.0,
            0.0007989109436015163, 0.000176816438078653, 0.0, 1.8787594979546387, 10.94906990605142, 0.0,
            0.0007289346991508072, 0.9677937080626833, 0.0, 0.00014003424285435884, 0.9981766977854967, 0.00031949755934435053,
            0.0004550992113792063, 0.0, 0.0, 0.0013648766163243398, 0.0, 0.0,
            0.0, 0.0, 0.0, 7.466890328078848, 0.0, 17.445833984131262,
            0.0006235601634041466, 0.0, 0.0, 6.683678146179332, 0.00037724407979611296, 1.027889937768264,
            225.20515300849274, 0.0, 0.0, 19.213238186143016, 0.0011401524586618361, 0.001237755635509985,
            176.39317598450694, 0.0, 0.0, 24.43300999870476, 0.28520802612117757, 0.0004485436923833408,
            0.0, 0.0, 0.0, 34.77906344483772, 44.835625328877896, 0.0,
            0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
            0.0, 0.0008680556573291698, 0.0, 0.0, 0.0, 0.0,
            0.0, 0.0005313191874358747, 0.0, 0.00016533814161379112, 0.0, 0.0,
            0.0, 0.0, 0.0, 0.0004179171803251336, 0.0017290828234722833, 0.0,
            0.0020827005846636437, 0.0, 0.0, 8.826982764996862, 23.19243343998926, 0.0,
            95.1080498811086, 0.9863978034400682, 0.9834382792465353, 0.0012286405048278493, 171.2667255897307, 0.9807858872435379,
            0.0, 0.0, 0.0, 0.0005130064588990679, 0.0, 0.00010854057858411537};
        double s = 0;
        int i = 0;
        for (int c = 0; c < 3; c++)
            for (int l = 0; l < LEVELS; l++) {
                if (l > 0 && !lw[l]) { i += 6; continue; }
                const unsigned long long *v = host + l * 18 + c * 6;
                const double n = 1.0 / ((double)lw[l] * lh[l]) / 68719476736.0;
                for (int k = 0; k < 2; k++)
                    for (int m = 0; m < 3; m++) s += weight[i++] * (k ? sqrt(sqrt(v[2 * m + 1] * n)) : v[2 * m] * n);
            }
        s *= 0.9562382616834844;
        s = 2.326765642916932 * s - 0.020884521182843837 * s * s + 6.248496625763138e-05 * s * s * s;
        score = s > 0 ? 100.0 - 10.0 * pow(s, 0.6276336467831387) : 100.0;
        return true;
    }

    // At most three at once per process: more would only wait for the card
    struct Lease {
        Ssimu2 *s = nullptr;
        static std::mutex &m() { static std::mutex x; return x; }
        static std::condition_variable &cv() { static std::condition_variable x; return x; }
        static std::vector<Ssimu2 *> &free() { static std::vector<Ssimu2 *> x; return x; }
        static int &open() { static int x = 0; return x; }
        bool get(int w, int h, std::string &err) {
            std::unique_lock<std::mutex> g(m());
            cv().wait(g, [] { return !free().empty() || open() < 3; });
            for (auto i = free().begin(); i != free().end(); ++i)
                if ((*i)->W == w && (*i)->H == h) { s = *i; free().erase(i); return true; }
            if (open() >= 3) { delete free().front(); free().erase(free().begin()); open()--; }  // another size
            s = new Ssimu2;
            open()++;
            g.unlock();
            if (s->open(w, h, err)) return true;
            drop();
            return false;
        }
        void drop() {
            if (!s) return;
            std::lock_guard<std::mutex> g(m());
            delete s;
            s = nullptr;
            open()--;
            cv().notify_one();
        }
        ~Lease() {
            if (!s) return;
            std::lock_guard<std::mutex> g(m());
            free().push_back(s);
            cv().notify_one();
        }
    };
};
