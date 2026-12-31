// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// Test program for the CVVDP kernels: compares two finished files. Not part of GPU2Pass, it only borrows decoder and helpers of g2pnv.cpp.
//   cvvdp_test.exe source result [--start n] [--frames n] [--every n] [--thin n] [--ppd x] [--hdr] [--hlg] [--matrix 601|709|2020] [--crop WxH] [--repeat n] [--rate n] [--steps] [--json file]
#define main g2pnv_main
#include "../g2pnv.cpp"
#undef main
#include "cvvdp.h"

static bool work(int argc, char **argv, std::string &err) {
    std::string json;
    int start = 0, every = 1, thin = 1, repeat = 1, cw = 0, ch = 0, space = -1;
    int64_t frames = INT64_MAX;
    CvScreen::Curve curve = CvScreen::SDR;
    double ppd = 37.843;
    CvForm form;
    CvRing ring;
    Cvvdp cv;
    double part[4] = {0, 0, 0, 0}, rate = 0, due = 0;
    for (int i = 3; i < argc; i++) {
        const std::string a = argv[i];
        auto v = [&] { return i + 1 < argc ? argv[++i] : "0"; };
        if (a == "--start") start = atoi(v());
        else if (a == "--frames") frames = atoll(v());
        else if (a == "--every") every = std::max(1, atoi(v()));
        else if (a == "--thin") thin = std::max(1, atoi(v()));  // keep only every n-th picture, as if the video had fewer per second
        else if (a == "--repeat") repeat = std::max(1, atoi(v()));
        else if (a == "--rate") rate = atof(v());  // at most so many comparisons per second, as a steady load
        else if (a == "--ppd") ppd = atof(v());
        else if (a == "--hdr") curve = CvScreen::PQ;
        else if (a == "--hlg") curve = CvScreen::HLG;
        else if (a == "--matrix") { const int m = atoi(v()); space = m == 709 ? AVCOL_SPC_BT709 : m == 2020 ? AVCOL_SPC_BT2020_NCL : AVCOL_SPC_SMPTE170M; }
        else if (a == "--crop") sscanf(v(), "%dx%d", &cw, &ch);
        else if (a == "--steps") cv.part = part;
        else if (a == "--json") json = v();
        else { err = "unknown option " + a; return false; }
    }
    if (av_hwdevice_ctx_create(&g_hw, AV_HWDEVICE_TYPE_CUDA, nullptr, nullptr, AV_CUDA_USE_PRIMARY_CONTEXT) < 0) { err = "CUDA device"; return false; }
    auto *hc = (AVCUDADeviceContext *)((AVHWDeviceContext *)g_hw->data)->hwctx;
    g_ctx = hc->cuda_ctx;
    CK(cuCtxPushCurrent(g_ctx));
    Decoder D[2];  // result, source
    if (!D[0].open(argv[2], g_hw, 0, err) || !D[1].open(argv[1], g_hw, 0, err)) return false;
    double t = 0, spent = 0, best = 1e9, sq = 0;
    int64_t n = 0;
    std::string out;
    std::vector<double> all;
    for (int64_t k = 0; k < start + frames; k++) {
        if (!D[0].next(t, err) || !D[1].next(t, err)) break;
        if (k < start || (k - start) % thin) continue;
        AVFrame *f[2] = {D[0].fr, D[1].fr};
        if (f[0]->format != AV_PIX_FMT_CUDA || f[1]->format != AV_PIX_FMT_CUDA) { err = "not decoded on the card"; return false; }
        if (!cv.W) {
            for (int i = 0; i < 2; i++) form.ten[i] = ((AVHWFramesContext *)f[i]->hw_frames_ctx->data)->sw_format == AV_PIX_FMT_P010;
            if (!cw) { cw = f[1]->width; ch = f[1]->height; }
            if (f[0]->width < cw || f[1]->width < cw || f[0]->height < ch || f[1]->height < ch) { err = "sizes differ"; return false; }
            form.w = cw; form.h = ch; form.fps = av_q2d(D[1].fps) / thin;
            form.space = space < 0 ? f[1]->colorspace : space;
            form.full = f[1]->color_range == AVCOL_RANGE_JPEG;
            form.sc = CvScreen::of(curve, false, ppd);
            if (!cv.open(form, err) || !ring.open(form, err)) return false;
        }
        CK(cuStreamSynchronize(hc->stream));
        const CvPic pic[2] = {{(CUdeviceptr)f[0]->data[0], (CUdeviceptr)f[0]->data[1], f[0]->linesize[0]}, {(CUdeviceptr)f[1]->data[0], (CUdeviceptr)f[1]->data[1], f[1]->linesize[0]}};
        if (!ring.push(pic, nullptr, err)) return false;
        if ((k - start) / thin % every) continue;
        double jod = 0;
        for (int r = 0; r < repeat; r++) {
            if (rate > 0) {
                if (!due) due = now_ms();
                due += 1000 / rate;
                while (now_ms() < due) std::this_thread::sleep_for(std::chrono::microseconds(300));
            }
            const double t0 = now_ms();
            if (!cv.run(ring, jod, err)) return false;
            const double d = now_ms() - t0;
            if (n || r) { spent += d; best = std::min(best, d); all.push_back(d); }  // the first one loads the kernels
        }
        sq += cv.last * cv.last;
        n++;
        char b[64];
        out += out.empty() ? "[" : ",[";
        for (int c = 0; c < 4; c++) for (int l = 0; l < cv.levels; l++) { snprintf(b, sizeof b, "%s%.7g", c || l ? "," : "", cv.q[c][l]); out += b; }
        snprintf(b, sizeof b, ",%.6f]", jod);
        out += b;
    }
    if (!err.empty()) return false;
    if (!n) { err = "no pictures"; return false; }
    std::sort(all.begin(), all.end());
    const double note = Cvvdp::score(sqrt(sq / n));
    printf("%.5f JOD, %lld pictures %dx%d, %d sizes, %d in time, %.2f ms each (median %.2f, best %.2f), %.0f MB\n", note, (long long)n, cv.W, cv.H, cv.levels, cv.taps,
           all.empty() ? 0 : spent / all.size(), all.empty() ? 0 : all[all.size() / 2], best, (cv.used + ring.used()) / 1048576.0);
    if (cv.part) printf("  first %.2f, down %.2f, band %.2f, rest %.2f ms\n", part[0] / (n * repeat), part[1] / (n * repeat), part[2] / (n * repeat), part[3] / (n * repeat));
    if (!json.empty()) {
        FILE *f = fopen(json.c_str(), "wb");
        if (!f) { err = "cannot write " + json; return false; }
        fprintf(f, "{\"note\":%.7f,\"baender\":%d,\"ms\":%.4f,\"mb\":%.1f,\"q\":[%s]}", note, cv.levels, all.empty() ? 0 : all[all.size() / 2], (cv.used + ring.used()) / 1048576.0, out.c_str());
        fclose(f);
    }
    return true;
}
int main(int argc, char **argv) {
    av_log_set_level(AV_LOG_QUIET);
    std::string err;
    if (argc < 3) { puts("cvvdp_test.exe source result [options]"); return 2; }
    if (!work(argc, argv, err)) { printf("ERROR %s\n", err.c_str()); fflush(stdout); TerminateProcess(GetCurrentProcess(), 1); }
    fflush(stdout);
    TerminateProcess(GetCurrentProcess(), 0);  // no slow tear-down of the driver
}
