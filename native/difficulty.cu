// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// How hard is a scene to encode? What is left over after a rough motion search between two pictures, see difficulty.h.
#include <cuda_runtime.h>

typedef unsigned long long Tex;  // brightness with 10 bits in the upper part (P010)

__device__ __forceinline__ float at(Tex t, int x, int y) { return (float)(tex2D<unsigned short>(t, (float)x + .5f, (float)y + .5f) >> 6); }

// An eighth of the size, average of 16 of the 64 samples
extern "C" __global__ void eighth(Tex t, float *out, int w, int h) {
    const int x = blockIdx.x * blockDim.x + threadIdx.x, y = blockIdx.y * blockDim.y + threadIdx.y;
    if (x >= w || y >= h) return;
    float s = 0;
    for (int j = 0; j < 4; j++)
        for (int i = 0; i < 4; i++) s += at(t, x * 8 + i * 2 + (j & 1), y * 8 + j * 2 + (i & 1));
    out[y * w + x] = s * (1.f / 16);
}

// Blocks of 4x4 (32 pixels of the picture), searched up to 6 samples away. At most the difference to the average of the block
extern "C" __global__ void left_over(const float *now, const float *before, int w, int h, int bw, int bh, float *sum) {
    __shared__ float A[16], B[256], C[169];
    const int x = blockIdx.x, y = blockIdx.y, n = blockDim.x, id = threadIdx.x;
    if (x >= bw || y >= bh) return;
    auto in = [](int v, int top) { return v < 0 ? 0 : v > top ? top : v; };
    for (int i = id; i < 16; i += n) A[i] = now[in(y * 4 + i / 4, h - 1) * w + in(x * 4 + i % 4, w - 1)];
    for (int i = id; i < 256; i += n) B[i] = before[in(y * 4 + i / 16 - 6, h - 1) * w + in(x * 4 + i % 16 - 6, w - 1)];
    __syncthreads();
    for (int i = id; i < 169; i += n) {
        float s = 0;
        for (int k = 0; k < 16; k++) s += fabsf(A[k] - B[(k / 4 + i / 13) * 16 + k % 4 + i % 13]);
        C[i] = s;
    }
    __syncthreads();
    if (id) return;
    float mean = 0, least = 0;
    for (int k = 0; k < 16; k++) mean += A[k];
    mean /= 16;
    for (int k = 0; k < 16; k++) least += fabsf(A[k] - mean);
    for (int i = 0; i < 169; i++) least = fminf(least, C[i]);
    atomicAdd(sum, least);
}
