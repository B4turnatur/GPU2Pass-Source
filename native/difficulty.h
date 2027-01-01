// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// How hard the scene is right now (kernels in difficulty.cu). Gets every fourth picture and compares it with the one before.
#pragma once
#include "difficulty_ptx.h"  // difficulty_ptx, made from difficulty.cu by build.bat

struct Difficulty {
    int W = 0, H = 0, w = 0, h = 0, n = 0;
    CUdeviceptr small[2] = {0, 0}, sum = 0;
    CUtexObject tex = 0;
    CUstream st = nullptr;
    ~Difficulty() {
        if (st) cuStreamSynchronize(st);
        if (tex) cuTexObjectDestroy(tex);
        for (auto p : small) if (p) cuMemFree(p);
        if (sum) cuMemFree(sum);
        if (st) cuStreamDestroy(st);
    }
    static bool kernel(CUfunction &f, const char *name, std::string &err) {
        static std::mutex m;
        static CUmodule mod = nullptr;  // stays loaded
        std::lock_guard<std::mutex> g(m);
        if (!mod) CK(cuModuleLoadData(&mod, difficulty_ptx));
        CK(cuModuleGetFunction(&f, mod, name));
        return true;
    }
    bool open(int width, int height, std::string &err) {
        W = width; H = height;
        w = (W + 7) / 8; h = (H + 7) / 8;
        for (auto &p : small) CK(cuMemAlloc(&p, (size_t)w * h * 4));
        CK(cuMemAlloc(&sum, 4));
        CK(cuStreamCreate(&st, CU_STREAM_NON_BLOCKING));
        return true;
    }
    // y = brightness as P010, after = what has to be finished on the card first. value = error left per pixel (10 bit), -1 for the first picture
    bool run(CUdeviceptr y, size_t pitch, CUevent after, double &value, std::string &err) {
        CUfunction eighth, left_over;
        if (!kernel(eighth, "eighth", err) || !kernel(left_over, "left_over", err)) return false;
        CK(cuStreamWaitEvent(st, after, CU_EVENT_WAIT_DEFAULT));
        if (tex) { cuTexObjectDestroy(tex); tex = 0; }
        CUDA_RESOURCE_DESC r = {};
        r.resType = CU_RESOURCE_TYPE_PITCH2D;
        r.res.pitch2D = {y, CU_AD_FORMAT_UNSIGNED_INT16, 1u, (size_t)W, (size_t)H, pitch};
        CUDA_TEXTURE_DESC d = {};
        for (auto &a : d.addressMode) a = CU_TR_ADDRESS_MODE_CLAMP;
        d.flags = CU_TRSF_READ_AS_INTEGER;
        CK(cuTexObjectCreate(&tex, &r, &d, nullptr));
        CUdeviceptr now = small[n & 1], before = small[(n + 1) & 1];
        void *a1[] = {&tex, &now, &w, &h};
        CK(cuLaunchKernel(eighth, (w + 15) / 16, (h + 7) / 8, 1, 16, 8, 1, 0, st, a1, nullptr));
        value = -1;
        if (n++) {
            int bw = (w + 3) / 4, bh = (h + 3) / 4;
            float x = 0;
            CK(cuMemsetD32Async(sum, 0, 1, st));
            void *a2[] = {&now, &before, &w, &h, &bw, &bh, &sum};
            CK(cuLaunchKernel(left_over, bw, bh, 1, 32, 1, 1, 0, st, a2, nullptr));
            CK(cuMemcpyDtoHAsync(&x, sum, 4, st));
            CK(cuStreamSynchronize(st));
            value = x / (16.0 * bw * bh);
        } else CK(cuStreamSynchronize(st));
        return true;
    }
};
