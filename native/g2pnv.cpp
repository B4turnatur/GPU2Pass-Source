// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// g2pnv - native GPU pipeline for GPU2Pass (Smart 2.4, Turbo 3.0).
//
// One persistent process, one CUDA context. Each request = one scene:
//   NVDEC decodes the source range (libavcodec hwaccel, frames stay in VRAM)
//   -> NVENC encodes it via the Video Codec SDK API (same settings as ffmpeg's av1_nvenc)
//   -> NVENC hands out the reconstructed frame of every picture (enableReconFrameOutput)
//   -> libvmaf (CUDA) compares source frame and reconstructed frame right away.
// No second decode of the encoded file, no CPU decode of the reference, no process start per scene,
// and the quality check runs while the encoder works instead of afterwards.
//
// Protocol: one JSON object per line on stdin, one JSON answer per line on stdout.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define _CRT_SECURE_NO_WARNINGS
#include <windows.h>
#include <cuda.h>
extern "C" {
#include <libavformat/avformat.h>
#include <libavcodec/avcodec.h>
#include <libavutil/hwcontext.h>
#include <libavutil/hwcontext_cuda.h>
#include <libavutil/pixdesc.h>
#include <libavutil/mastering_display_metadata.h>
#include <libavfilter/avfilter.h>
#include <libavfilter/buffersrc.h>
#include <libavfilter/buffersink.h>
#include <libavcodec/bsf.h>
#include <libavutil/opt.h>
#include <libswscale/swscale.h>
#include <libvmaf/libvmaf.h>
#include <libvmaf/libvmaf_cuda.h>
}
#include <ffnvcodec/nvEncodeAPI.h>
#include "luma8_ptx.h"  // luma8_ptx, made from luma8.cu by build.bat
// from our libvmaf build (libvmaf/one-stream.patch): every VmafContext runs on exactly one CUDA stream
extern "C" CUstream vmaf_cuda_picture_get_stream(VmafPicture *);
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <deque>
#include <filesystem>
#include <functional>
#include <future>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <thread>
#include <utility>
#include <vector>

static NV_ENCODE_API_FUNCTION_LIST nv = {NV_ENCODE_API_FUNCTION_LIST_VER};
static AVBufferRef *g_hw = nullptr;
static CUcontext g_ctx = nullptr;
static std::mutex g_out;
static bool g_dbg = getenv("G2PNV_DEBUG") != nullptr;
static bool g_novmaf = getenv("G2PNV_NOVMAF") != nullptr;
static bool g_vmaf16 = getenv("G2PNV_VMAF16") != nullptr;  // for comparison: check 10 bit pictures with 16 bit samples, as before 6.9
static bool g_norecon = getenv("G2PNV_NORECON") != nullptr;
static bool g_no_stats = getenv("G2PNV_NO_STATS") != nullptr;  // for tests: behave like a card that cannot say what a block costs
static int g_most_b = getenv("G2PNV_MOST_B") ? atoi(getenv("G2PNV_MOST_B")) : 99;  // for tests: behave like a card that can only do so many B pictures
static double now_ms() {
    using namespace std::chrono;
    return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}
static const double g_t0 = now_ms();
#define DBG(m) do { if (g_dbg) { fprintf(stderr, "[g2pnv] %8.1f %5lu %s\n", now_ms() - g_t0, GetCurrentThreadId() % 100000, m); fflush(stderr); } } while (0)


// ---- tiny flat JSON reader (strings, numbers, booleans) ---------------------------------------
struct Json {
    std::map<std::string, std::string> v;
    std::string s(const char *k, const char *d = "") const { auto i = v.find(k); return i == v.end() ? d : i->second; }
    double n(const char *k, double d = 0) const { auto i = v.find(k); return i == v.end() ? d : atof(i->second.c_str()); }
    bool b(const char *k, bool d = false) const { auto i = v.find(k); return i == v.end() ? d : (i->second == "true" || i->second == "1"); }
};
static bool parse_json(const std::string &t, Json &j) {
    size_t i = t.find('{');
    if (i == std::string::npos) return false;
    i++;
    auto ws = [&] { while (i < t.size() && isspace((unsigned char)t[i])) i++; };
    auto str = [&](std::string &out) -> bool {
        if (t[i] != '"') return false;
        i++;
        while (i < t.size() && t[i] != '"') {
            if (t[i] == '\\' && i + 1 < t.size()) {
                i++;
                char c = t[i];
                out += c == 'n' ? '\n' : c == 't' ? '\t' : c;
            } else out += t[i];
            i++;
        }
        i++;
        return true;
    };
    for (;;) {
        ws();
        if (i >= t.size() || t[i] == '}') return true;
        std::string k, val;
        if (!str(k)) return false;
        ws();
        if (t[i] != ':') return false;
        i++;
        ws();
        if (t[i] == '"') { if (!str(val)) return false; }
        else { while (i < t.size() && t[i] != ',' && t[i] != '}' && !isspace((unsigned char)t[i])) val += t[i++]; }
        j.v[k] = val;
        ws();
        if (t[i] == ',') i++;
    }
}
static std::string esc(const std::string &s) {
    std::string o;
    for (char c : s) {
        if (c == '"' || c == '\\') { o += '\\'; o += c; }
        else if (c == '\n') o += "\\n";
        else if ((unsigned char)c < 32) o += ' ';
        else o += c;
    }
    return o;
}
static void reply(const std::string &line) {
    if (const char *f = getenv("G2PNV_LOG"); f && line.find("progress") == std::string::npos) {  // for measurements: final answers only
        static std::mutex m;
        std::lock_guard<std::mutex> g(m);
        if (FILE *o = fopen(f, "ab")) { fprintf(o, "%s\n", line.c_str()); fclose(o); }
    }
    std::lock_guard<std::mutex> g(g_out);
    fwrite(line.data(), 1, line.size(), stdout);
    fputc('\n', stdout);
    fflush(stdout);
}

#define CK(x) do { CUresult r_ = (x); if (r_ != CUDA_SUCCESS) { err = std::string("CUDA ") + #x + " = " + std::to_string((int)r_); return false; } } while (0)
#define NK(x) do { NVENCSTATUS s_ = (x); if (s_ != NV_ENC_SUCCESS) { err = std::string("NVENC ") + #x + " = " + std::to_string((int)s_) + nv_last(enc); return false; } } while (0)

static std::string nv_last(void *enc) {
    if (!enc || !nv.nvEncGetLastErrorString) return "";
    const char *m = nv.nvEncGetLastErrorString(enc);
    return m && *m ? std::string(" (") + m + ")" : "";
}

// ---- decoding (libavformat + libavcodec with NVDEC) -------------------------------------------
// Called again without CUDA if NVDEC refuses the stream (e.g. H.264 4:4:4): then libavcodec decodes on the CPU.
static enum AVPixelFormat pick_cuda(AVCodecContext *c, const enum AVPixelFormat *f) {
    for (const enum AVPixelFormat *p = f; *p != AV_PIX_FMT_NONE; p++)
        if (*p == AV_PIX_FMT_CUDA) return *p;
    for (; *f != AV_PIX_FMT_NONE; f++) {
        const AVPixFmtDescriptor *d = av_pix_fmt_desc_get(*f);
        if (d && !(d->flags & AV_PIX_FMT_FLAG_HWACCEL)) return *f;
    }
    return AV_PIX_FMT_NONE;
}

// The same track ffprobe calls "V:0": the first one that is not a cover picture.
static int first_video(const AVFormatContext *ic) {
    for (unsigned k = 0; k < ic->nb_streams; k++) {
        const AVStream *s = ic->streams[k];
        if (s->codecpar->codec_type == AVMEDIA_TYPE_VIDEO && !(s->disposition & AV_DISPOSITION_ATTACHED_PIC)) return (int)k;
    }
    return -1;
}

// What avformat_find_stream_info found out about a file. It takes about 90 ms and every piece of a video opens the file again.
// Only for MP4/MOV and Matroska, whose headers name all streams.
struct Known {
    std::mutex m;
    bool ok = false;
    unsigned streams = 0;
    AVCodecParameters *par = nullptr;
    AVRational avg{0, 1}, real{0, 1}, sar{0, 1};
    ~Known() { avcodec_parameters_free(&par); }
};
static std::shared_ptr<Known> known_file(const std::string &path) {
    static std::mutex m;
    static std::map<std::string, std::shared_ptr<Known>> all;
    std::error_code e;
    const std::filesystem::path f = std::filesystem::u8path(path);
    const auto size = std::filesystem::file_size(f, e);
    if (e) return nullptr;
    const auto when = std::filesystem::last_write_time(f, e);
    if (e) return nullptr;
    const std::string key = path + "|" + std::to_string(size) + "|" + std::to_string(when.time_since_epoch().count());
    std::lock_guard<std::mutex> g(m);
    if (all.size() > 64) all.clear();
    auto &k = all[key];
    if (!k) k = std::make_shared<Known>();
    return k;
}
static bool stream_info(AVFormatContext *ic, const std::string &path) {
    const std::string name = ic->iformat->name;
    auto k = name.find("mov") != std::string::npos || name.find("matroska") != std::string::npos ? known_file(path) : nullptr;
    if (!k) return avformat_find_stream_info(ic, nullptr) >= 0;
    std::lock_guard<std::mutex> g(k->m);  // the first one looks, the others wait for it
    const int si = first_video(ic);
    if (k->ok && si >= 0 && ic->nb_streams == k->streams) {
        AVStream *st = ic->streams[si];
        if (avcodec_parameters_copy(st->codecpar, k->par) < 0) return false;
        st->avg_frame_rate = k->avg;
        st->r_frame_rate = k->real;
        st->sample_aspect_ratio = k->sar;
        return true;
    }
    if (avformat_find_stream_info(ic, nullptr) < 0) return false;
    const int now = first_video(ic);
    if (now >= 0 && now == si) {
        AVStream *st = ic->streams[si];
        if (!k->par) k->par = avcodec_parameters_alloc();
        k->ok = avcodec_parameters_copy(k->par, st->codecpar) >= 0;
        k->streams = ic->nb_streams;
        k->avg = st->avg_frame_rate;
        k->real = st->r_frame_rate;
        k->sar = st->sample_aspect_ratio;
    }
    return true;
}

struct Decoder {
    AVFormatContext *ic = nullptr;
    AVCodecContext *dc = nullptr;
    AVPacket *pkt = nullptr;
    AVFrame *fr = nullptr;
    AVPacket *key = nullptr;  // first key frame after the last seek, still encoded
    int si = -1;
    AVRational tb{1, 1};
    bool flushing = false, done = false;
    int bad = 0, good = 0;  // damaged packets / pictures so far
    // Interlaced source: every picture becomes two, one per field (bwdif). Their times are those of the fields.
    bool lace = false, lace_end = false;
    AVFilterGraph *lg = nullptr;
    AVFilterContext *lin = nullptr, *lout = nullptr;
    AVFrame *raw = nullptr;
    int lw = 0, lh = 0, lf = -1;
    AVRational fps{0, 1};
    // Works ahead in a thread of its own: NVENC calculates during the call, otherwise the encoder waits for every single picture
    struct Ahead {
        std::thread t;
        std::mutex m;
        std::condition_variable cv;
        std::deque<std::pair<AVFrame *, double>> q;
        bool end = false, stop = false;
        std::string err;
        size_t n = 0;
    } ah;
    void ahead(int n) {  // from here on only the thread reads from the file
        if (n <= 0 || lace || ah.n) return;
        ah.n = n;
        ah.t = std::thread([this] {
            for (;;) {
                {
                    std::unique_lock<std::mutex> g(ah.m);
                    ah.cv.wait(g, [&] { return ah.stop || ah.q.size() < ah.n; });
                    if (ah.stop) return;
                }
                AVFrame *f = av_frame_alloc();
                double x = 0;
                std::string e;
                const bool ok = next_raw(x, e, f);
                {
                    std::lock_guard<std::mutex> g(ah.m);
                    if (ok) ah.q.push_back({f, x});
                    else { av_frame_free(&f); ah.end = true; ah.err = e; }
                }
                ah.cv.notify_all();
                if (!ok) return;
            }
        });
    }
    ~Decoder() {
        if (ah.n) {
            { std::lock_guard<std::mutex> g(ah.m); ah.stop = true; }
            ah.cv.notify_all();
            ah.t.join();
            for (auto &x : ah.q) av_frame_free(&x.first);
        }
        avfilter_graph_free(&lg);
        av_frame_free(&raw);
        av_frame_free(&fr);
        av_packet_free(&pkt);
        av_packet_free(&key);
        avcodec_free_context(&dc);
        avformat_close_input(&ic);
    }
    bool open(const std::string &path, AVBufferRef *hw, int sw_threads, std::string &err) {
        AVDictionary *o = nullptr;
        if (avformat_open_input(&ic, path.c_str(), nullptr, &o) < 0) { err = "open " + path; return false; }
        DBG("file open");
        if (!stream_info(ic, path)) { err = "stream info"; return false; }
        DBG("stream info");
        si = first_video(ic);
        if (si < 0) { err = "no video"; return false; }
        for (unsigned k = 0; k < ic->nb_streams; k++)
            if ((int)k != si) ic->streams[k]->discard = AVDISCARD_ALL;
        AVStream *st = ic->streams[si];
        tb = st->time_base;
        fps = av_guess_frame_rate(ic, st, nullptr);
        const AVCodec *c = st->codecpar->codec_id == AV_CODEC_ID_AV1 ? avcodec_find_decoder_by_name("av1")
                                                                    : avcodec_find_decoder(st->codecpar->codec_id);
        if (sw_threads > 0 && st->codecpar->codec_id == AV_CODEC_ID_AV1) c = avcodec_find_decoder_by_name("libdav1d");
        if (!c) { err = "no decoder"; return false; }
        dc = avcodec_alloc_context3(c);
        avcodec_parameters_to_context(dc, st->codecpar);
        if (sw_threads > 0) dc->thread_count = sw_threads;
        else {
            dc->hw_device_ctx = av_buffer_ref(hw);
            dc->get_format = pick_cuda;
        }
        dc->pkt_timebase = tb;
        if (avcodec_open2(dc, c, nullptr) < 0) { err = "decoder open"; return false; }
        pkt = av_packet_alloc();
        fr = av_frame_alloc();
        return true;
    }
    // Keyframe at or before t (seconds, file timestamps), like ffmpeg's -ss on the input.
    bool seek(double t, std::string &err) {
        int64_t ts = (int64_t)floor(t / av_q2d(tb));
        if (avformat_seek_file(ic, si, INT64_MIN, ts, ts, 0) < 0) { err = "seek"; return false; }
        avcodec_flush_buffers(dc);
        av_packet_free(&key);
        flushing = done = lace_end = false;
        avfilter_graph_free(&lg);
        return true;
    }
    bool lace_open(const AVFrame *f, std::string &err) {
        avfilter_graph_free(&lg);
        lg = avfilter_graph_alloc();
        lg->nb_threads = 2;
        lin = avfilter_graph_alloc_filter(lg, avfilter_get_by_name("buffer"), "in");
        AVBufferSrcParameters *p = av_buffersrc_parameters_alloc();
        p->format = f->format;
        p->width = f->width;
        p->height = f->height;
        p->time_base = tb;
        p->sample_aspect_ratio = f->sample_aspect_ratio;
        p->color_space = f->colorspace;
        p->color_range = f->color_range;
        int r = av_buffersrc_parameters_set(lin, p);
        av_free(p);
        AVFilterContext *b = nullptr;
        if (r >= 0) r = avfilter_init_str(lin, nullptr);
        if (r >= 0) r = avfilter_graph_create_filter(&b, avfilter_get_by_name("bwdif"), "b", "mode=send_field:parity=auto:deint=interlaced", nullptr, lg);
        if (r >= 0) r = avfilter_graph_create_filter(&lout, avfilter_get_by_name("buffersink"), "out", nullptr, nullptr, lg);
        if (r >= 0) r = avfilter_link(lin, 0, b, 0);
        if (r >= 0) r = avfilter_link(b, 0, lout, 0);
        if (r >= 0) r = avfilter_graph_config(lg, nullptr);
        if (r < 0) { err = "filter bwdif"; return false; }
        lw = f->width; lh = f->height; lf = f->format;
        return true;
    }
    bool next(double &t, std::string &err) {
        if (ah.n) {
            std::unique_lock<std::mutex> g(ah.m);
            ah.cv.wait(g, [&] { return ah.end || !ah.q.empty(); });
            if (ah.q.empty()) { err = ah.err; return false; }
            av_frame_unref(fr);
            av_frame_move_ref(fr, ah.q.front().first);
            av_frame_free(&ah.q.front().first);
            t = ah.q.front().second;
            ah.q.pop_front();
            g.unlock();
            ah.cv.notify_all();
            return true;
        }
        if (!lace) return next_raw(t, err, fr);
        if (!raw) raw = av_frame_alloc();
        for (;;) {
            av_frame_unref(fr);
            if (lg && av_buffersink_get_frame(lout, fr) >= 0) {
                t = fr->pts * av_q2d(av_buffersink_get_time_base(lout));
                return true;
            }
            if (lace_end) return false;
            double x = 0;
            if (!next_raw(x, err, fr)) {
                if (!err.empty()) return false;
                lace_end = true;
                if (!lg || av_buffersrc_add_frame_flags(lin, nullptr, AV_BUFFERSRC_FLAG_PUSH) < 0) return false;
                continue;
            }
            fr->pts = fr->best_effort_timestamp != AV_NOPTS_VALUE ? fr->best_effort_timestamp : fr->pts;
            av_frame_unref(raw);
            if (fr->format == AV_PIX_FMT_CUDA) {
                if (av_hwframe_transfer_data(raw, fr, 0) < 0) { err = "download"; return false; }
                av_frame_copy_props(raw, fr);
            } else av_frame_move_ref(raw, fr);
            if ((!lg || raw->width != lw || raw->height != lh || raw->format != lf) && !lace_open(raw, err)) return false;
            if (av_buffersrc_add_frame_flags(lin, raw, AV_BUFFERSRC_FLAG_PUSH) < 0) { err = "filter bwdif"; return false; }
        }
    }
    // Next decoded frame (in fr until the next call) or false at the end.
    bool next_raw(double &t, std::string &err, AVFrame *fr) {
        for (;;) {
            av_frame_unref(fr);
            int r = avcodec_receive_frame(dc, fr);
            if (r == 0) {
                int64_t p = fr->best_effort_timestamp != AV_NOPTS_VALUE ? fr->best_effort_timestamp : fr->pts;
                t = p * av_q2d(tb);
                good++;
                return true;
            }
            if (r == AVERROR_EOF) { done = true; return false; }
            if (r != AVERROR(EAGAIN)) {  // damaged picture: go on like ffmpeg does, the caller fills the gap
                if (++bad > (good ? 5000 : 60)) { err = "decode"; return false; }
                if (flushing) { done = true; return false; }
            }
            if (flushing) { done = true; return false; }
            r = av_read_frame(ic, pkt);
            if (r < 0) {
                flushing = true;
                avcodec_send_packet(dc, nullptr);
                continue;
            }
            if (pkt->stream_index == si) {
                if (!key && (pkt->flags & AV_PKT_FLAG_KEY)) key = av_packet_clone(pkt);
                if (avcodec_send_packet(dc, pkt) < 0 && ++bad > (good ? 5000 : 60)) { av_packet_unref(pkt); err = "decode"; return false; }
            }
            av_packet_unref(pkt);
        }
    }
};

// Is this key frame undamaged? NVDEC does not report broken pictures. In the middle of a stream it hides them with the
// picture before, but a range that starts on one has no such picture and stays green until the next key frame.
// With `seen` (the same picture from the card, in system memory) the two are compared: some streams, such as H.264 without
// colour, are decoded into rubbish by the card without any error.
enum { KEY_BAD = 0, KEY_OK = 1, KEY_DIFFERS = 2 };
static int key_frame_ok(const AVCodecParameters *par, AVPacket *key, AVFrame *seen) {
    const AVCodec *c = par->codec_id == AV_CODEC_ID_AV1 ? avcodec_find_decoder_by_name("libdav1d") : avcodec_find_decoder(par->codec_id);
    AVCodecContext *dc = c ? avcodec_alloc_context3(c) : nullptr;
    AVFrame *f = av_frame_alloc();
    bool ok = true;
    if (dc && avcodec_parameters_to_context(dc, par) >= 0) {
        dc->thread_count = 2;
        dc->thread_type = FF_THREAD_SLICE;
        dc->err_recognition = AV_EF_CRCCHECK | AV_EF_BITSTREAM | AV_EF_BUFFER | AV_EF_EXPLODE;
        if (avcodec_open2(dc, c, nullptr) >= 0) {
            ok = avcodec_send_packet(dc, key) >= 0;
            avcodec_send_packet(dc, nullptr);
            ok = ok && avcodec_receive_frame(dc, f) >= 0 && !(f->flags & AV_FRAME_FLAG_CORRUPT) && !f->decode_error_flags;
        }
    }
    bool same = true;
    if (ok && seen && f->data[0] && seen->width == f->width && seen->height == f->height) {
        // brightness of every 8th row; 8 bit in the upper byte or alone, whatever the two formats are
        const auto shift = [](int fmt) { const AVPixFmtDescriptor *d = av_pix_fmt_desc_get((AVPixelFormat)fmt); return d ? d->comp[0].depth + d->comp[0].shift - 8 : 0; };
        const int a = shift(f->format), b = shift(seen->format);
        int64_t sum = 0, n = 0;
        for (int y = 0; y < f->height; y += 8) {
            const uint8_t *p = f->data[0] + (ptrdiff_t)y * f->linesize[0], *q = seen->data[0] + (ptrdiff_t)y * seen->linesize[0];
            for (int x = 0; x < f->width; x += 2, n++)
                sum += std::abs((a ? ((const uint16_t *)p)[x] >> a : p[x]) - (b ? ((const uint16_t *)q)[x] >> b : q[x]));
        }
        same = n == 0 || sum <= 4 * n;
    }
    avcodec_free_context(&dc);
    av_frame_free(&f);
    av_frame_free(&seen);
    av_packet_free(&key);
    return !ok ? KEY_BAD : same ? KEY_OK : KEY_DIFFERS;
}

// ---- unusual pixel formats (RGB, palette, grey, transparency, 4:1:1, more than 10 bit ...) -------------
// The card takes only some YUV formats. Everything else becomes 4:2:0 on the CPU right after decoding, so encoder and VMAF
// see the same picture. Transparency is dropped, as players do.
struct Normal {
    SwsContext *c = nullptr;
    ~Normal() { sws_freeContext(c); }
    static bool fits(int f) {
        switch (f) {
        case AV_PIX_FMT_CUDA: case AV_PIX_FMT_NV12: case AV_PIX_FMT_P010:
        case AV_PIX_FMT_YUV420P: case AV_PIX_FMT_YUV422P: case AV_PIX_FMT_YUV444P:
        case AV_PIX_FMT_YUVJ420P: case AV_PIX_FMT_YUVJ422P: case AV_PIX_FMT_YUVJ444P:
        case AV_PIX_FMT_YUV420P10: case AV_PIX_FMT_YUV422P10: case AV_PIX_FMT_YUV444P10: return true;
        default: return false;
        }
    }
    bool run(AVFrame *f, bool ten, std::string &err) {
        if (fits(f->format)) return true;
        const AVPixFmtDescriptor *d = av_pix_fmt_desc_get((AVPixelFormat)f->format);
        const std::string name = d ? d->name : "?";
        const bool rgb = d && (d->flags & (AV_PIX_FMT_FLAG_RGB | AV_PIX_FMT_FLAG_PAL));
        const bool full = f->color_range == AVCOL_RANGE_JPEG || name.rfind("yuvj", 0) == 0;
        const AVPixelFormat to = ten ? AV_PIX_FMT_YUV420P10 : AV_PIX_FMT_YUV420P;
        if (!c || c->src_w != f->width || c->src_h != f->height || c->src_format != f->format || c->src_range != (rgb || full)) {
            sws_freeContext(c);
            c = sws_alloc_context();
            c->threads = 2;
            c->flags = SWS_BICUBIC | SWS_ACCURATE_RND | SWS_FULL_CHR_H_INP | SWS_FULL_CHR_H_INT;
            c->src_w = c->dst_w = f->width;
            c->src_h = c->dst_h = f->height;
            c->src_format = f->format;
            c->dst_format = to;
            c->src_range = rgb || full;
            c->dst_range = !rgb && full;  // YUV keeps its range, RGB becomes limited range BT.709
            const int *k = sws_getCoefficients(SWS_CS_ITU709);
            if (sws_init_context(c, nullptr, nullptr) < 0) { sws_freeContext(c); c = nullptr; err = "unsupported pixel format " + name; return false; }
            sws_setColorspaceDetails(c, k, rgb || full, k, !rgb && full, 0, 1 << 16, 1 << 16);
        }
        AVFrame *o = av_frame_alloc();
        av_frame_copy_props(o, f);
        o->format = to;
        o->width = f->width;
        o->height = f->height;
        if (av_frame_get_buffer(o, 0) < 0 || sws_scale_frame(c, o, f) < 0) { av_frame_free(&o); err = "unsupported pixel format " + name; return false; }
        if (rgb) {
            o->colorspace = AVCOL_SPC_BT709;
            o->color_range = AVCOL_RANGE_MPEG;
            if (o->color_primaries == AVCOL_PRI_UNSPECIFIED) o->color_primaries = AVCOL_PRI_BT709;
            if (o->color_trc == AVCOL_TRC_UNSPECIFIED) o->color_trc = AVCOL_TRC_BT709;
        } else o->color_range = full ? AVCOL_RANGE_JPEG : f->color_range;
        av_frame_unref(f);
        av_frame_move_ref(f, o);
        av_frame_free(&o);
        return true;
    }
};

// ---- crop, scale, pixel format conversion on the GPU (libavfilter: crop + scale_cuda) ------------
// Same filters as smart.rs uses for the ffmpeg path, so both paths see the same picture.
struct Prep {
    AVFilterGraph *g = nullptr;
    AVFilterContext *in = nullptr, *sink = nullptr;
    AVBufferRef *up = nullptr;  // frames for uploads of CPU decoded pictures
    AVFrame *tmp = nullptr, *out = nullptr;
    int iw = 0, ih = 0;
    AVPixelFormat ifmt = AV_PIX_FMT_NONE;
    ~Prep() {
        avfilter_graph_free(&g);
        av_buffer_unref(&up);
        av_frame_free(&tmp);
        av_frame_free(&out);
    }
    bool build(const AVFrame *f, AVPixelFormat fmt, const std::string &chain, std::string &err) {
        avfilter_graph_free(&g);
        g = avfilter_graph_alloc();
        g->nb_threads = 1;
        in = avfilter_graph_alloc_filter(g, avfilter_get_by_name("buffer"), "in");
        AVBufferSrcParameters *p = av_buffersrc_parameters_alloc();
        p->format = AV_PIX_FMT_CUDA;
        p->width = f->width;
        p->height = f->height;
        p->time_base = {1, 90000};
        p->sample_aspect_ratio = f->sample_aspect_ratio;
        p->hw_frames_ctx = f->hw_frames_ctx;
        p->color_space = f->colorspace;
        p->color_range = f->color_range;
        int r = av_buffersrc_parameters_set(in, p);
        av_free(p);
        if (r >= 0) r = avfilter_init_str(in, nullptr);
        if (r >= 0) r = avfilter_graph_create_filter(&sink, avfilter_get_by_name("buffersink"), "out", nullptr, nullptr, g);
        AVFilterInOut *o = avfilter_inout_alloc(), *i = avfilter_inout_alloc();
        o->name = av_strdup("in"); o->filter_ctx = in; o->pad_idx = 0; o->next = nullptr;
        i->name = av_strdup("out"); i->filter_ctx = sink; i->pad_idx = 0; i->next = nullptr;
        if (r >= 0) r = avfilter_graph_parse_ptr(g, chain.c_str(), &i, &o, nullptr);
        if (r >= 0) r = avfilter_graph_config(g, nullptr);
        avfilter_inout_free(&o);
        avfilter_inout_free(&i);
        if (r < 0) { err = "filter " + chain; return false; }
        iw = f->width; ih = f->height; ifmt = fmt;
        return true;
    }
    // crop = "x:y:w:h" of the first picture size (empty = none); a picture of another size is scaled as a whole
    bool run(AVFrame *src, AVBufferRef *hw, const int crop[4], int cw, int ch, int W, int H, AVPixelFormat ofmt, std::string &err) {
        if (!out) { out = av_frame_alloc(); tmp = av_frame_alloc(); }
        AVFrame *f = src;
        AVPixelFormat fmt;
        if (src->format != AV_PIX_FMT_CUDA) {
            fmt = (AVPixelFormat)src->format;
            switch (fmt) {
            case AV_PIX_FMT_YUVJ420P: fmt = AV_PIX_FMT_YUV420P; break;
            case AV_PIX_FMT_YUVJ422P: fmt = AV_PIX_FMT_YUV422P; break;
            case AV_PIX_FMT_YUVJ444P: fmt = AV_PIX_FMT_YUV444P; break;
            default: break;
            }
            auto *fc = up ? (AVHWFramesContext *)up->data : nullptr;
            if (!fc || fc->width != src->width || fc->height != src->height || fc->sw_format != fmt) {
                av_buffer_unref(&up);
                up = av_hwframe_ctx_alloc(hw);
                fc = (AVHWFramesContext *)up->data;
                fc->format = AV_PIX_FMT_CUDA;
                fc->sw_format = fmt;
                fc->width = src->width;
                fc->height = src->height;
                if (av_hwframe_ctx_init(up) < 0) { av_buffer_unref(&up); err = std::string("unsupported pixel format ") + av_get_pix_fmt_name(fmt); return false; }
                iw = 0;
            }
            av_frame_unref(tmp);
            const int old = src->format;
            src->format = fmt;
            int r = av_hwframe_get_buffer(up, tmp, 0);
            if (r >= 0) r = av_hwframe_transfer_data(tmp, src, 0);
            if (r >= 0) av_frame_copy_props(tmp, src);
            src->format = old;
            if (r < 0) { err = "upload"; return false; }
            tmp->width = src->width;
            tmp->height = src->height;
            f = tmp;
        } else fmt = ((AVHWFramesContext *)src->hw_frames_ctx->data)->sw_format;
        if (f->width != iw || f->height != ih || fmt != ifmt) {
            char c[200];
            int n = 0;
            if (crop[2] > 0 && f->width == cw && f->height == ch) n = snprintf(c, sizeof c, "crop=%d:%d:%d:%d:exact=1,", crop[2], crop[3], crop[0], crop[1]);
            snprintf(c + n, sizeof c - n, "scale_cuda=%d:%d:interp_algo=lanczos:format=%s:passthrough=0", W, H, av_get_pix_fmt_name(ofmt));
            if (!build(f, fmt, c, err)) return false;
        }
        av_frame_unref(out);
        if (av_buffersrc_add_frame_flags(in, f, AV_BUFFERSRC_FLAG_KEEP_REF) < 0 || av_buffersink_get_frame(sink, out) < 0) { err = "crop/scale"; return false; }
        return true;
    }
};

// ---- encoder settings, mirrored from ffmpeg's av1_nvenc (libavcodec/nvenc.c) ------------------
struct EncOpts {
    bool b3 = false;
    int preset = 2;  // P1..P7
    double cq = 38;
    int lookahead = 32;
    int la_level = -1;  // -1 = ffmpeg default (not set), 0..3
    bool saq = true, taq = true;
    int aq_strength = 8;
    bool ten_bit = false;
    int64_t maxrate = 1000000000;
};

static GUID preset_guid(int p) {
    switch (p) {
    case 1: return NV_ENC_PRESET_P1_GUID;
    case 2: return NV_ENC_PRESET_P2_GUID;
    case 3: return NV_ENC_PRESET_P3_GUID;
    case 4: return NV_ENC_PRESET_P4_GUID;
    case 5: return NV_ENC_PRESET_P5_GUID;
    case 6: return NV_ENC_PRESET_P6_GUID;
    default: return NV_ENC_PRESET_P7_GUID;
    }
}

struct Surf {
    CUdeviceptr ptr = 0;
    size_t pitch = 0;
    NV_ENC_REGISTERED_PTR reg = nullptr;
    NV_ENC_INPUT_PTR map = nullptr;
};

struct Pending {
    int in = -1, rec = -1, bs = -1;
};

// A whole film, cut into pieces that are steered together: the level of every picture is set here, NVENC decides nothing. The pieces
// report their errors while they encode, GPU2Pass answers with "shift", and that moves the level of everything still to come.
struct Film {
    int nr = 0;            // > 0: on, and which film it is. Two can run at once, each has a shift of its own
    double level = 120;    // qindex of the first picture (0..255)
    int group = 31;        // pictures per group minus one, 31 or 15
    int steer = 0;         // 0 = fixed level, 1 = follows the shift, 2 = only lifts weak parts
    double steep = 0.0215; // growth of the error per level, as a logarithm
    double limit = 0;      // parts with a larger error than this get more data, 0 = never
    double benefit = 0;    // levels per unit of ln(bytes per error), compared with the whole film: coarser where many bytes hide hardly any error
    double off = 0;        // start over if the first scores show that the start was so many levels off, 0 = never
    double start = 0;      // and with this correction then
    bool note = false;     // first encode of two: note what every field of the picture costs and hides ...
    std::string save, map; // ... save = where the map for the second one goes, map = use this one (fields.h)
    bool filter = false;   // let NVENC filter noise over time, smaller but slower
    static constexpr double LAYER = 10, HARD = 10, USUAL = 2.9, LOOK = 0.5;  // coarser per layer of the group and per doubling of the difficulty, compared with the usual one over so many seconds
    bool on() const { return nr > 0; }
};

struct Job {
    // request
    Film film;
    int id = 0;
    std::string src, out, model, codec = "av1";  // codec of the output: av1 | hevc | h264
    int64_t frames = 0;
    double ta = 0, fdur = 0;
    double ss = -1;  // ffmpeg -ss value (seconds after t0), -1 = no seek
    double t0 = 0;   // file start as used for -ss
    std::vector<double> want;  // time of every picture of the range (from the packet list); empty = take what comes
    int crop[4] = {0, 0, 0, 0};  // x, y, w, h in stored source pixels, w = 0: whole picture
    int out_w = 0, out_h = 0;  // output size, 0 = size of the (cropped) source
    int64_t missing = 0;       // pictures the decoder did not deliver, replaced by the one before
    EncOpts eo;
    int64_t progress = 0;  // > 0: report frames + bytes every n frames
    int split = 0;                  // NV_ENC_SPLIT_ENCODE_MODE: 0 = driver decides, 15 = never split a picture
    int64_t rank = 0;  // order of the videos when several share this process, the lowest goes first
    int slots = 0;  // > 0: at most this many encoder sessions in this process, kept open for the next piece
    int depth = 14, spare = 14;     // pictures in flight in the encoder / additional ones waiting for VMAF
    int level = 0, tier = 0;  // H.264/HEVC level (0 = automatic) and HEVC tier (1 = high)
    int sw_threads = 0;   // > 0: decode on the CPU with this many threads
    bool lace = false;    // interlaced source: one picture per field
    // Live quality control: target > 0 = steer CQ while encoding so that VMAF stays at this value
    double target = 0, cq_min = 20, cq_max = 50, slope = 0.9;
    double win_slow = 40, win_fast = 12, dip = 1.5, gain = 0.35;
    double cq_sum = 0;
    double carry = 0;  // > 0: a weak start is made up for in the rest of the piece, at most this many points above the target
    double back = 0;   // the other way round: a piece that is ahead may go down to this many points below the target
    int again = 0;     // > 0: so many times the piece may start over early when the first pictures show that the CQ was far off
    int restarts = 0;
    double ease = 0;   // the first pictures of a piece are its weakest: starting over, they may stay this many points below the target
    int delay = 0;     // pictures under way in the encoder, 0 = as many as there are buffers
    int wait = 6;      // pictures the check may lag behind the encoder before the live control waits for it
    double cap = 99;   // a picture counts for the live control at most this much above the target
    // Steer by SSIMULACRA 2 instead of VMAF: s2 > 0 = compare every s2-th picture (an odd number, NVENC makes every second and
    // fourth picture better). The live control and the caller keep calculating in VMAF points: a picture with the score s2_goal
    // counts as 93, and s2_step points of difference as one CQ (= slope VMAF points).
    // cv = the same with CVVDP (points up to 10). Its score covers the last 250 ms and counts for the picture in the middle of them.
    int s2 = 0;
    bool cv = false;
    double cv_ppd = 37.843;          // screen: pixels per degree
    double s2_goal = 60, s2_step = 2;
    double s2_mean = 0;              // result: average of the real scores
    // Weaknesses show in calm pictures, hardly in fast ones (blind test). calm > 0 = so many VMAF points a
    // picture may be weaker for every doubling of its motion and has to be better for every halving, at most calm_max. calm_off = what
    // that adds on average in this video ("motion" finds out), it is taken off again so that the file stays as large as without.
    // The live control and the caller get these scores ("scores"), the real ones go along as "real".
    double calm = 0, calm_mid = 2.5, calm_max = 7, calm_off = 0, calm_top = 97;
    std::vector<double> real;
    double calm_bonus(double motion) const {  // motion of VMAF, as if there were 60 pictures per second
        return std::clamp(calm * log2((motion + 0.5) / (calm_mid + 0.5)), -calm_max, calm_max);
    }
    std::map<int64_t, double> plan;  // second try: fixed CQ from picture n on ("0:36.5 48:31"), no live control
    std::string cqs;                 // CQ actually used, same notation
    // result
    std::vector<double> scores;
    int64_t bytes = 0, written = 0;
    double t_open = 0, t_total = 0;
};

// Encoder slot: session, picture buffers and the CUDA stream NVENC works on. Opening and closing them costs about a second per
// piece in which the encoder idles, so a finished piece hands its slot on (Job::slots > 0). More requests than slots may be
// under way: the extra one opens its decoder already and then waits here.
struct Slot {
    std::string key;  // everything a running session cannot change
    NV_ENC_BUFFER_FORMAT in_fmt = NV_ENC_BUFFER_FORMAT_UNDEFINED;
    void *enc = nullptr;
    std::vector<Surf> in, rec;
    std::vector<NV_ENC_OUTPUT_PTR> bs;
    std::vector<uint8_t *> pinned;
    CUstream cs = nullptr;
};
static std::mutex g_slot_m;
static std::condition_variable g_slot_cv;
static std::vector<Slot *> g_slot_free;
static int g_slot_open = 0, g_slot_wait = 0;
// Pieces that want a slot and have none yet, also while they still open their source: (rank of the video, id). The first ones are
// served first, otherwise a later video overtakes the one the user is waiting for.
static std::set<std::pair<int64_t, int>> g_slot_want;
static void slot_want(std::pair<int64_t, int> who, bool on) {
    {
        std::lock_guard<std::mutex> g(g_slot_m);
        if (on) g_slot_want.insert(who);
        else g_slot_want.erase(who);
    }
    if (!on) g_slot_cv.notify_all();
}

static void slot_unmap(Slot &s) {
    for (auto *v : {&s.in, &s.rec})
        for (auto &x : *v) if (x.map) { nv.nvEncUnmapInputResource(s.enc, x.map); x.map = nullptr; }
}

static void slot_close(Slot *s) {
    if (s->cs) cuStreamSynchronize(s->cs);
    if (s->enc) {
        slot_unmap(*s);
        for (auto *v : {&s->in, &s->rec}) for (auto &x : *v) if (x.reg) nv.nvEncUnregisterResource(s->enc, x.reg);
        for (auto b : s->bs) nv.nvEncDestroyBitstreamBuffer(s->enc, b);
        nv.nvEncDestroyEncoder(s->enc);
    }
    for (auto *v : {&s->in, &s->rec}) for (auto &x : *v) if (x.ptr) cuMemFree(x.ptr);
    for (auto p : s->pinned) cuMemFreeHost(p);
    if (s->cs) cuStreamDestroy(s->cs);
    delete s;
}

// A free slot that fits (best with the same input format), a new one while there are fewer than max, otherwise wait.
static Slot *slot_get(const std::string &key, NV_ENC_BUFFER_FORMAT fmt, int max, std::pair<int64_t, int> who) {
    Slot *old = nullptr;
    {
        std::unique_lock<std::mutex> g(g_slot_m);
        for (;; g_slot_wait++, g_slot_cv.wait(g), g_slot_wait--) {
            const auto before = std::distance(g_slot_want.begin(), g_slot_want.lower_bound(who));
            if (max > 0 && before >= (std::ptrdiff_t)g_slot_free.size() + std::max(max - g_slot_open, 0)) continue;
            auto fit = g_slot_free.end();
            for (auto i = g_slot_free.begin(); i != g_slot_free.end(); ++i)
                if ((*i)->key == key && (fit == g_slot_free.end() || (*i)->in_fmt == fmt)) fit = i;
            if (fit != g_slot_free.end()) { Slot *s = *fit; g_slot_free.erase(fit); g_slot_want.erase(who); g_slot_cv.notify_all(); return s; }
            // A film changes the encoder between its two rounds: never keep the one of the first round, it would take up to 4 GB for nothing
            if (!g_slot_free.empty() && (key.find(" film") != std::string::npos || (max > 0 && g_slot_open >= max))) { old = g_slot_free.back(); g_slot_free.pop_back(); break; }
            if (max <= 0 || g_slot_open < max) { g_slot_open++; break; }
        }
    }
    slot_want(who, false);
    if (old) slot_close(old);
    Slot *s = new Slot;
    s->key = key;
    return s;
}

static void slot_put(Slot *s, bool keep) {
    if (!keep) slot_close(s);  // first close, then allow somebody else to open: the driver counts sessions
    {
        std::lock_guard<std::mutex> g(g_slot_m);
        if (keep) g_slot_free.push_back(s);
        else g_slot_open--;
    }
    g_slot_cv.notify_all();
}

// What "shift" said last, for every film: levels to add, and the average of ln(bytes per error) of the whole film (0 = not known yet)
static std::atomic<double> g_shift[64], g_benefit[64];

// "release": one user of the slots is done for good. Close a slot nobody waits for, while other pieces are still running.
static void cv_release();
static void slot_release() {
    Slot *s = nullptr;
    {
        std::lock_guard<std::mutex> g(g_slot_m);
        if ((int)g_slot_free.size() <= g_slot_wait) return;
        s = g_slot_free.back();
        g_slot_free.pop_back();
    }
    cuCtxPushCurrent(g_ctx);
    slot_put(s, false);
    cv_release();
    cuCtxPopCurrent(nullptr);
}

// Our own kernel (luma8.cu), loaded once
static bool own_kernel(CUfunction &f, const char *name, std::string &err) {
    static std::mutex m;
    static CUmodule mod = nullptr;  // stays loaded
    std::lock_guard<std::mutex> g(m);
    if (!mod) CK(cuModuleLoadData(&mod, luma8_ptx));
    CK(cuModuleGetFunction(&f, mod, name));
    return true;
}

#include "ssimu2.h"
#include "cvvdp/cvvdp.h"
#include "difficulty.h"
#include "fields.h"
static void cv_release() { CvLease<CvRing>::clear(); CvLease<Cvvdp>::clear(); }

// "stop": nobody needs this piece any more
static std::mutex g_stop_m;
static std::set<int> g_stop;
static std::atomic<int> g_stops{0};
static bool stopped(int id) {
    if (!g_stops) return false;
    std::lock_guard<std::mutex> g(g_stop_m);
    return g_stop.count(id) > 0;
}
static const char *CARD_DIFFERS = "card decodes differently";
static const char *MOTION = "VMAF_integer_feature_motion2_score";
static const char *START_OVER = "start over";  // J.eo.cq has been corrected

static bool run_job(Job &J, std::string &err) {
    double t0 = now_ms();
    Slot *slot = nullptr;
    void *enc = nullptr;
    std::vector<Surf> in, rec;
    std::vector<NV_ENC_OUTPUT_PTR> bs;
    VmafContext *vm = nullptr;
    VmafModel *model = nullptr;
    VmafCudaState *vcs = nullptr;
    AVFormatContext *oc = nullptr;
    bool header = false;
    bool ok = false;
    cuCtxPushCurrent(g_ctx);
    CUstream cs = nullptr;  // NVENC input and output, belongs to the slot
    CUstream ds = nullptr;  // decoder and our copies, belongs to this piece
    cuStreamCreate(&ds, CU_STREAM_NON_BLOCKING);
    std::vector<CUevent> dev;  // input copy of a slot picture is on its way (ds -> cs)
    std::vector<uint8_t *> pinned;
    AVBufferRef *hw = nullptr;
    auto cleanup = [&] {
        if (oc) {
            if (header) av_write_trailer(oc);
            if (oc->pb) avio_closep(&oc->pb);
            avformat_free_context(oc);
            oc = nullptr;
        }
        if (ds) cuStreamSynchronize(ds);
        if (slot) {
            if (cs) cuStreamSynchronize(cs);
            slot->enc = enc;
            slot->in.swap(in);
            slot->rec.swap(rec);
            slot->bs.swap(bs);
            slot->pinned.swap(pinned);
            const bool keep = (ok || err == START_OVER) && J.slots > 0;  // in both cases the session has been flushed
            if (keep) slot_unmap(*slot);
            if (err == START_OVER) slot_want({J.rank, J.id}, true);  // it is still this piece's turn
            slot_put(slot, keep);
        }
        for (auto e : dev) if (e) cuEventDestroy(e);
        if (vm) vmaf_close(vm);
        if (model) vmaf_model_destroy(model);
        av_buffer_unref(&hw);
        if (ds) cuStreamDestroy(ds);
        cuCtxPopCurrent(nullptr);
    };
    auto body = [&]() -> bool {
        const bool isAv1 = J.codec == "av1", isHevc = J.codec == "hevc";
        if (!isAv1 && !isHevc && J.codec != "h264") { err = "unknown codec " + J.codec; return false; }
        const GUID codec = isAv1 ? NV_ENC_CODEC_AV1_GUID : isHevc ? NV_ENC_CODEC_HEVC_GUID : NV_ENC_CODEC_H264_GUID;
        // Own stream for this scene: decoder output and our copies are ordered on it, independent of the other scenes in this
        // process. NVENC I/O runs on the stream of the slot (event "dev"), libvmaf on its own single stream (event "ev").
        hw = av_hwdevice_ctx_alloc(AV_HWDEVICE_TYPE_CUDA);
        {
            auto *hc = (AVCUDADeviceContext *)((AVHWDeviceContext *)hw->data)->hwctx;
            hc->cuda_ctx = g_ctx;
            hc->stream = ds;
        }
        if (av_hwdevice_ctx_init(hw) < 0) { err = "CUDA device context"; return false; }
        Decoder D;
        if (!D.open(J.src, hw, J.sw_threads, err)) return false;
        D.lace = J.lace;
        DBG("decoder open");
        // ---- picture source: exactly one picture for every entry of J.want -----------------------------
        // The decoder may drop damaged pictures or start too late after an inexact seek (MPEG-TS). Pairing by time
        // keeps every following picture at its place; a gap is filled with the picture before it.
        double t = 0, th = 0;            // time of the current picture / of the decoded one that waits in D.fr
        bool held = false, ended = false;
        auto near_ = [&](int64_t k) {
            if (J.want.empty()) return J.fdur / 2;
            double gap = J.fdur;
            if (k > 0) gap = std::min(gap, J.want[k] - J.want[k - 1]);
            if (k + 1 < (int64_t)J.want.size()) gap = std::min(gap, J.want[k + 1] - J.want[k]);
            return std::clamp(gap * 0.4, 0.0005, 0.005);
        };
        const double first = J.want.empty() ? J.ta : J.want[0];
        // Range start on a key frame (the usual case): aim just behind it, otherwise the demuxer goes to the key frame before
        // and a whole group of pictures is decoded for nothing. Then from further and further back if that skipped the start.
        const double back[] = {0.5 * J.fdur, -0.5 * J.fdur, -1.0, -4.0, -15.0};
        // Interlaced: one group of pictures earlier. The deinterlacer wants the picture before, and right after a jump libavcodec
        // decodes the B pictures of interlaced MPEG-4 wrongly.
        int go = J.lace ? 1 : 0;
        bool before = false;  // a picture in front of the range was seen: the start is where it should be
        double from = 0;      // time of the first decoded picture
        struct Held { AVFrame *f = nullptr; ~Held() { av_frame_free(&f); } } seen;  // the key frame as the card decoded it
        auto find_start = [&]() -> bool {
          for (held = false; !held; go++) {
            const bool last = J.ss < 0 || go >= 4;
            av_frame_free(&seen.f);
            if (J.ss >= 0 && !D.seek(first + back[std::min(go, 4)] * (go > 4 ? go - 3 : 1), err)) return false;
            before = ended = false;
            from = NAN;
            while (!held) {
                if (!D.next(th, err)) { if (!err.empty()) return false; ended = true; break; }
                if (std::isnan(from)) {
                    from = th;
                    const AVCodecID id = D.ic->streams[D.si]->codecpar->codec_id;
                    if (!seen.f && D.key && D.fr->format == AV_PIX_FMT_CUDA && D.fr->best_effort_timestamp == D.key->pts && (id == AV_CODEC_ID_H264 || id == AV_CODEC_ID_HEVC)) {
                        seen.f = av_frame_alloc();
                        if (av_hwframe_transfer_data(seen.f, D.fr, 0) < 0) av_frame_free(&seen.f);
                    }
                }
                if (th < first - (J.want.empty() ? J.fdur / 2 : near_(0))) before = true;
                else held = true;
            }
            if (held && !last && !before && th > first + 0.002) held = false;
            if (last && !held) { err = "range start not found"; return false; }
          }
          return true;
        };
        if (!find_start()) return false;
        std::future<int> key_check;  // runs beside the start of the encoder
        auto check_key = [&] {
            if (!D.key) return;
            key_check = std::async(std::launch::async, key_frame_ok, D.ic->streams[D.si]->codecpar, av_packet_clone(D.key), std::exchange(seen.f, nullptr));
        };
        check_key();
        DBG("first frame");
        Normal N;
        if (!N.run(D.fr, J.eo.ten_bit, err)) return false;
        const int SW0 = D.fr->width, SH0 = D.fr->height;  // size of the first picture = what crop refers to
        const int W = J.out_w > 0 ? J.out_w : J.crop[2] > 0 ? J.crop[2] : SW0, H = J.out_h > 0 ? J.out_h : J.crop[3] > 0 ? J.crop[3] : SH0;
        const bool ten = J.eo.ten_bit;
        const int BPS = ten ? 2 : 1;
        if (ten && J.codec == "h264") { err = "no 10 bit H.264"; return false; }
        auto kind = [](const AVFrame *f) { return f->format == AV_PIX_FMT_CUDA ? ((AVHWFramesContext *)f->hw_frames_ctx->data)->sw_format : (AVPixelFormat)f->format; };
        const bool changed = J.crop[2] > 0 || W != SW0 || H != SH0;
        // CPU decoded 8 bit 4:2:0 pictures go to the encoder as they are (three planes), everything else as NV12 / P010
        const bool planar = !changed && !ten && D.fr->format != AV_PIX_FMT_CUDA && (kind(D.fr) == AV_PIX_FMT_YUV420P || kind(D.fr) == AV_PIX_FMT_YUVJ420P);
        const AVPixelFormat want_fmt = planar ? AV_PIX_FMT_YUV420P : ten ? AV_PIX_FMT_P010 : AV_PIX_FMT_NV12;
        const NV_ENC_BUFFER_FORMAT rec_fmt = ten ? NV_ENC_BUFFER_FORMAT_YUV420_10BIT : NV_ENC_BUFFER_FORMAT_NV12;
        const NV_ENC_BUFFER_FORMAT in_fmt = planar ? NV_ENC_BUFFER_FORMAT_IYUV : rec_fmt;
        Prep P;
        AVFrame *pic = nullptr;  // picture to encode, nullptr = the one before once more
        auto process = [&]() -> bool {
            if (!N.run(D.fr, ten, err)) return false;
            const AVPixelFormat f = kind(D.fr);
            pic = D.fr;
            const bool fits = D.fr->format == AV_PIX_FMT_CUDA ? !planar && f == want_fmt : planar && (f == AV_PIX_FMT_YUV420P || f == AV_PIX_FMT_YUVJ420P);
            if (!changed && D.fr->width == W && D.fr->height == H && fits) return true;
            if (!P.run(D.fr, hw, J.crop, SW0, SH0, W, H, want_fmt, err)) return false;
            pic = P.out;
            return true;
        };
        bool gap = false;  // the picture before was missing, too
        auto fetch = [&](int64_t k) -> bool {
            for (;;) {
                if (!held && !ended) {
                    if (D.next(th, err)) held = true;
                    else if (!err.empty()) return false;
                    else ended = true;
                }
                if (J.want.empty()) {
                    if (!held) { err = "source ended early"; return false; }
                    held = false;
                    t = th;
                    return process();
                }
                const double w = J.want[k], e = near_(k);
                if (held && th < w - e) { held = false; continue; }  // not in the packet list
                if (held && th <= w + e) { held = false; gap = false; t = th; return process(); }
                t = w;
                if (!J.lace || gap) J.missing++;  // a progressive picture in an interlaced source has no second field
                gap = true;
                if (k > 0) { pic = nullptr; return true; }
                if (!held) { err = "source ended early"; return false; }
                return process();  // the very first one is missing: start with the next one
            }
        };
        // HDR metadata and rotation of the source, for the bitstream and the container
        const AVCodecParameters *spar = D.ic->streams[D.si]->codecpar;
        auto side = [&](enum AVFrameSideDataType a, enum AVPacketSideDataType b, size_t min) -> const uint8_t * {
            const AVFrameSideData *f = av_frame_get_side_data(D.fr, a);
            if (f && f->size >= min) return f->data;
            const AVPacketSideData *q = av_packet_side_data_get(spar->coded_side_data, spar->nb_coded_side_data, b);
            return q && q->size >= min ? q->data : nullptr;
        };
        AVMasteringDisplayMetadata mdm = {};
        AVContentLightMetadata cll = {};
        if (auto *d = side(AV_FRAME_DATA_MASTERING_DISPLAY_METADATA, AV_PKT_DATA_MASTERING_DISPLAY_METADATA, sizeof mdm)) memcpy(&mdm, d, sizeof mdm);
        if (auto *d = side(AV_FRAME_DATA_CONTENT_LIGHT_LEVEL, AV_PKT_DATA_CONTENT_LIGHT_LEVEL, sizeof cll)) memcpy(&cll, d, sizeof cll);
        const bool has_mdm = ten && mdm.has_primaries && mdm.has_luminance, has_cll = ten && (cll.MaxCLL || cll.MaxFALL);
        AVRational sar = D.fr->sample_aspect_ratio;
        if (sar.num <= 0 || sar.den <= 0) sar = {1, 1};
        const AVColorSpace c_space = D.fr->colorspace;
        const AVColorPrimaries c_prim = D.fr->color_primaries;
        const AVColorTransferCharacteristic c_trc = D.fr->color_trc;
        const AVColorRange c_range = D.fr->format == AV_PIX_FMT_YUVJ420P ? AVCOL_RANGE_JPEG : D.fr->color_range;
        // ---- NVENC session --------------------------------------------------------------------
        NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS op = {NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS_VER};
        op.device = g_ctx;
        op.deviceType = NV_ENC_DEVICE_TYPE_CUDA;
        op.apiVersion = NVENCAPI_VERSION;
        const Film &F = J.film;
        if (F.on() && (!isAv1 || !ten || !J.cv)) { err = "film: only AV1 in 10 bit with CVVDP"; return false; }
        char key[200];
        snprintf(key, sizeof key, "%s %dx%d %d/%d sar%d:%d b%d t%d d%d s%d la%d sp%d", J.codec.c_str(), W, H, D.fps.num, D.fps.den, sar.num, sar.den,
                 J.eo.b3, ten, J.depth, J.spare, J.eo.lookahead, J.split);
        if (F.on()) snprintf(key + strlen(key), sizeof key - strlen(key), " film%d p%d%s%s", F.group, J.eo.preset, F.note ? " note" : "", F.filter ? " filter" : "");
        slot = slot_get(key, in_fmt, J.slots, {J.rank, J.id});
        const bool reused = slot->enc != nullptr;
        enc = slot->enc;
        in.swap(slot->in);
        rec.swap(slot->rec);
        bs.swap(slot->bs);
        pinned.swap(slot->pinned);
        if (!slot->cs) CK(cuStreamCreate(&slot->cs, CU_STREAM_NON_BLOCKING));
        cs = slot->cs;
        if (!reused) NK(nv.nvEncOpenEncodeSessionEx(&op, &enc));
        DBG("session");
        int can_filter = 0;
        NV_ENC_INITIALIZE_PARAMS ip = {NV_ENC_INITIALIZE_PARAMS_VER};
        NV_ENC_CONFIG cfg = {NV_ENC_CONFIG_VER};
        NV_ENC_PRESET_CONFIG pc = {NV_ENC_PRESET_CONFIG_VER};
        pc.presetCfg.version = NV_ENC_CONFIG_VER;
        ip.encodeGUID = codec;
        ip.presetGUID = preset_guid(J.eo.preset);
        ip.tuningInfo = NV_ENC_TUNING_INFO_HIGH_QUALITY;
        NK(nv.nvEncGetEncodePresetConfigEx(enc, ip.encodeGUID, ip.presetGUID, ip.tuningInfo, &pc));
        {
            NV_ENC_CAPS_PARAM cp = {NV_ENC_CAPS_PARAM_VER};
            cp.capsToQuery = NV_ENC_CAPS_OUTPUT_RECON_SURFACE;
            int v = 0;
            NK(nv.nvEncGetEncodeCaps(enc, codec, &cp, &v));
            if (!v) { err = "NVENC cannot output reconstructed frames on this GPU/driver"; return false; }
            if (F.on()) {  // older cards: GPU2Pass then takes shorter groups or the usual way
                int most = 0, tree = 0;
                cp.capsToQuery = NV_ENC_CAPS_NUM_MAX_BFRAMES;
                NK(nv.nvEncGetEncodeCaps(enc, codec, &cp, &most));
                cp.capsToQuery = NV_ENC_CAPS_SUPPORT_BFRAME_REF_MODE;
                NK(nv.nvEncGetEncodeCaps(enc, codec, &cp, &tree));
                most = tree & NV_ENC_BFRAME_REF_MODE_HIERARCHICAL ? std::min(most, g_most_b) : 0;
                if (most < F.group) { err = "film: groups up to " + std::to_string(most); return false; }
                cp.capsToQuery = NV_ENC_CAPS_OUTPUT_BLOCK_STATS;
                int stats = 0;
                if (F.note) NK(nv.nvEncGetEncodeCaps(enc, codec, &cp, &stats));
                if (F.note && (!stats || g_no_stats)) { err = "film: no statistics"; return false; }
                cp.capsToQuery = NV_ENC_CAPS_SUPPORT_TEMPORAL_FILTER;
                if (F.filter) NK(nv.nvEncGetEncodeCaps(enc, codec, &cp, &can_filter));
            }
            int lim[4] = {0, 0, 0, 0};
            const NV_ENC_CAPS what[4] = {NV_ENC_CAPS_WIDTH_MIN, NV_ENC_CAPS_HEIGHT_MIN, NV_ENC_CAPS_WIDTH_MAX, NV_ENC_CAPS_HEIGHT_MAX};
            for (int k = 0; k < 4; k++) { cp.capsToQuery = what[k]; NK(nv.nvEncGetEncodeCaps(enc, codec, &cp, &lim[k])); }
            if (W < lim[0] || H < lim[1] || W > lim[2] || H > lim[3]) {
                err = "picture size " + std::to_string(W) + "x" + std::to_string(H) + " (NVENC " + J.codec + ": " + std::to_string(lim[0]) + "x" + std::to_string(lim[1]) + " to " + std::to_string(lim[2]) + "x" + std::to_string(lim[3]) + ")";
                return false;
            }
        }
        cfg = pc.presetCfg;
        cfg.version = NV_ENC_CONFIG_VER;
        ip.encodeWidth = W;
        ip.encodeHeight = H;
        ip.darWidth = W;  // AV1: render size (square pixels)
        ip.darHeight = H;
        if (sar.num != sar.den) {
            int dw = W, dh = H;
            av_reduce(&dw, &dh, (int64_t)W * sar.num, (int64_t)H * sar.den, 1024 * 1024);
            ip.darWidth = dw;
            ip.darHeight = dh;
        }
        if (D.fps.num > 0 && D.fps.den > 0) { ip.frameRateNum = D.fps.num; ip.frameRateDen = D.fps.den; }
        else { ip.frameRateNum = 120; ip.frameRateDen = 1; }
        ip.enableEncodeAsync = 0;
        ip.splitEncodeMode = J.split;
        ip.enablePTD = 1;
        ip.enableReconFrameOutput = g_norecon ? 0 : 1;
        ip.encodeConfig = &cfg;
        cfg.gopLength = 9999;  // -g 9999: one scene = one GOP
        if (J.eo.b3) cfg.frameIntervalP = 4;  // -bf 3
        if (F.on()) cfg.frameIntervalP = F.group + 1;
        // nvenc_recalc_surfaces + lookahead bound (ffmpeg: nb_surfaces = la + frameIntervalP + 1 + 4)
        int fip = (int)cfg.frameIntervalP;
        int nb_surfaces = F.on() ? fip + 8 : std::max(4, fip * 2 * 2);
        if (J.eo.lookahead > 0) nb_surfaces = std::max(nb_surfaces, J.eo.lookahead + fip + 1 + 4);
        NV_ENC_RC_PARAMS &rc = cfg.rcParams;
        if (rc.averageBitRate > 0) rc.maxBitRate = rc.averageBitRate;  // -b:v 0
        // above ~20 Mbit per frame NVENC overflows internally and ignores the CQ (30 fps files ~27x too big)
        rc.maxBitRate = (uint32_t)std::min<int64_t>(J.eo.maxrate, (int64_t)(16.7e6 * ip.frameRateNum / ip.frameRateDen));
        rc.multiPass = NV_ENC_MULTI_PASS_DISABLED;
        rc.cbQPIndexOffset = 0;
        rc.crQPIndexOffset = 0;
        // set_vbr() with ffmpeg defaults (qmin/qmax unset, i_qfactor -0.8, b_qfactor 1.25, b_qoffset 1.25)
        rc.enableInitialRCQP = 1;
        rc.initialRCQP.qpInterP = 26;
        rc.initialRCQP.qpIntra = (uint32_t)std::clamp((int)(26 * 0.8 + 0.0 + 0.5), 0, 255);
        rc.initialRCQP.qpInterB = (uint32_t)std::clamp((int)(26 * 1.25 + 1.25 + 0.5), 0, 255);
        rc.rateControlMode = NV_ENC_PARAMS_RC_VBR;
        if (J.eo.saq) { rc.enableAQ = 1; rc.aqStrength = J.eo.aq_strength; }
        if (J.eo.taq) rc.enableTemporalAQ = 1;
        if (J.eo.lookahead > 0) {
            int bound = nb_surfaces - fip - 4;
            if (bound >= 0) {
                rc.enableLookahead = 1;
                rc.lookaheadDepth = (uint16_t)std::clamp(J.eo.lookahead, 0, bound);
                rc.disableIadapt = 0;
                rc.disableBadapt = 0;
                if (J.eo.la_level >= 0) rc.lookaheadLevel = (NV_ENC_LOOKAHEAD_LEVEL)J.eo.la_level;
            }
        }
        int q = (int)(J.eo.cq * 256.0f);
        rc.targetQuality = (uint8_t)(q >> 8);
        rc.targetQualityLSB = (uint8_t)(q & 0xff);
        rc.averageBitRate = 0;
        rc.vbvBufferSize = 0;  // CQ ignores -bufsize
        const int base = (int)lrint(F.level), map_w = (W + 63) / 64, map_h = (H + 63) / 64;
        std::vector<int8_t> map, places;  // one map per picture under way, NVENC reads it later. places = what the first encode says about the fields
        Fields fields;
        std::vector<uint8_t> stats;
        if (F.on()) {
            rc.rateControlMode = NV_ENC_PARAMS_RC_CONSTQP;
            rc.constQP = {(uint32_t)base, (uint32_t)base, (uint32_t)base};
            rc.targetQuality = rc.targetQualityLSB = 0;
            rc.qpMapMode = NV_ENC_QP_MAP_DELTA;
            rc.disableIadapt = rc.disableBadapt = 1;
            map.assign((size_t)map_w * map_h * 64, 0);
            if (!F.map.empty() && !Fields::load(F.map, places, (size_t)map_w * map_h * J.frames)) { err = "film: map " + F.map; return false; }
            if (F.note) {
                ip.enableOutputStats = 1;
                ip.outputStatsLevel = NV_ENC_OUTPUT_STATS_BLOCK_LEVEL;
                stats.resize((size_t)map_w * map_h * sizeof(NV_ENC_OUTPUT_STATS_BLOCK) * 4);
                if (!F.save.empty()) fields.open((size_t)map_w * map_h, J.frames);
            }
        }
        cfg.frameFieldMode = NV_ENC_PARAMS_FRAME_FIELD_MODE_FRAME;
        if (isAv1) {
            NV_ENC_CONFIG_AV1 &av1 = cfg.encodeCodecConfig.av1Config;
            av1.matrixCoefficients = (NV_ENC_VUI_MATRIX_COEFFS)c_space;
            av1.colorPrimaries = (NV_ENC_VUI_COLOR_PRIMARIES)c_prim;
            av1.transferCharacteristics = (NV_ENC_VUI_TRANSFER_CHARACTERISTIC)c_trc;
            av1.colorRange = c_range == AVCOL_RANGE_JPEG;
            cfg.profileGUID = NV_ENC_AV1_PROFILE_MAIN_GUID;
            av1.maxNumRefFramesInDPB = 0;  // dpb_size default 0
            av1.idrPeriod = cfg.gopLength;
            av1.outputAnnexBFormat = 0;
            av1.level = NV_ENC_LEVEL_AV1_AUTOSELECT;
            av1.tier = NV_ENC_TIER_AV1_0;
            av1.enableTimingInfo = 0;
            av1.disableSeqHdr = 0;
            av1.repeatSeqHdr = 1;
            av1.chromaFormatIDC = 1;
            av1.inputBitDepth = av1.outputBitDepth = ten ? NV_ENC_BIT_DEPTH_10 : NV_ENC_BIT_DEPTH_8;
            av1.outputMasteringDisplay = has_mdm;
            av1.outputMaxCll = has_cll;
            av1.numFwdRefs = NV_ENC_NUM_REF_FRAMES_AUTOSELECT;  // avctx->refs = 0
            av1.numBwdRefs = NV_ENC_NUM_REF_FRAMES_AUTOSELECT;
            if (J.eo.b3) av1.useBFramesAsRef = NV_ENC_BFRAME_REF_MODE_MIDDLE;
            if (F.on()) {
                av1.useBFramesAsRef = NV_ENC_BFRAME_REF_MODE_HIERARCHICAL;
                av1.numFwdRefs = av1.numBwdRefs = NV_ENC_NUM_REF_FRAMES_1;
                av1.tfLevel = can_filter ? NV_ENC_TEMPORAL_FILTER_LEVEL_4 : NV_ENC_TEMPORAL_FILTER_LEVEL_0;
            }
        } else {
            // H.264 / HEVC as ffmpeg's nvenc_setup_*_config; parameter sets also in front of every key frame
            auto vui = [&](auto &v) {
                v.videoSignalTypePresentFlag = v.colourDescriptionPresentFlag = 1;
                v.videoFormat = NV_ENC_VUI_VIDEO_FORMAT_UNSPECIFIED;
                v.videoFullRangeFlag = c_range == AVCOL_RANGE_JPEG;
                v.colourMatrix = (NV_ENC_VUI_MATRIX_COEFFS)c_space;
                v.colourPrimaries = (NV_ENC_VUI_COLOR_PRIMARIES)c_prim;
                v.transferCharacteristics = (NV_ENC_VUI_TRANSFER_CHARACTERISTIC)c_trc;
            };
            if (isHevc) {
                NV_ENC_CONFIG_HEVC &c = cfg.encodeCodecConfig.hevcConfig;
                cfg.profileGUID = ten ? NV_ENC_HEVC_PROFILE_MAIN10_GUID : NV_ENC_HEVC_PROFILE_MAIN_GUID;
                vui(c.hevcVUIParameters);
                c.idrPeriod = cfg.gopLength;
                c.repeatSPSPPS = 1;
                c.sliceMode = 3;
                c.sliceModeData = 1;
                c.chromaFormatIDC = 1;
                c.inputBitDepth = c.outputBitDepth = ten ? NV_ENC_BIT_DEPTH_10 : NV_ENC_BIT_DEPTH_8;
                c.outputMasteringDisplay = has_mdm;
                c.outputMaxCll = has_cll;
                c.level = J.level;
                c.tier = J.tier;
                if (J.eo.b3) c.useBFramesAsRef = NV_ENC_BFRAME_REF_MODE_MIDDLE;
            } else {
                NV_ENC_CONFIG_H264 &c = cfg.encodeCodecConfig.h264Config;
                cfg.profileGUID = NV_ENC_H264_PROFILE_HIGH_GUID;
                vui(c.h264VUIParameters);
                c.idrPeriod = cfg.gopLength;
                c.repeatSPSPPS = 1;
                c.sliceMode = 3;
                c.sliceModeData = 1;
                c.chromaFormatIDC = 1;
                c.inputBitDepth = c.outputBitDepth = NV_ENC_BIT_DEPTH_8;
                c.entropyCodingMode = NV_ENC_H264_ENTROPY_CODING_MODE_CABAC;
                c.level = J.level;
                if (J.eo.b3) c.useBFramesAsRef = NV_ENC_BFRAME_REF_MODE_MIDDLE;
            }
        }
        if (reused) {  // start over with a key frame and fresh rate control
            NV_ENC_RECONFIGURE_PARAMS rp = {NV_ENC_RECONFIGURE_PARAMS_VER};
            rp.reInitEncodeParams = ip;
            rp.resetEncoder = 1;
            rp.forceIDR = 1;
            NK(nv.nvEncReconfigureEncoder(enc, &rp));
        } else {
            NK(nv.nvEncInitializeEncoder(enc, &ip));
            NK(nv.nvEncSetIOCudaStreams(enc, (NV_ENC_CUSTREAM_PTR)&slot->cs, (NV_ENC_CUSTREAM_PTR)&slot->cs));
        }
        DBG("init");
        // sequence header for the container (same as ffmpeg's extradata)
        std::vector<uint8_t> seq(1024);
        uint32_t seq_len = 0;
        NV_ENC_SEQUENCE_PARAM_PAYLOAD sp = {NV_ENC_SEQUENCE_PARAM_PAYLOAD_VER};
        sp.inBufferSize = (uint32_t)seq.size();
        sp.spsppsBuffer = seq.data();
        sp.outSPSPPSPayloadSize = &seq_len;
        NK(nv.nvEncGetSequenceParams(enc, &sp));
        DBG("seq");
        // ---- buffers: input copies (also VMAF reference), recon frames, bitstreams ----------
        // layer of every picture in the tree of its group: 0 = the first one and the end of a group, then always the middle of what is left
        std::vector<double> layer(F.on() ? J.frames : 0, 0);
        if (F.on()) {
            const int lowest = (int)lrint(log2((double)fip));
            std::function<void(int64_t, int64_t)> halve = [&](int64_t a, int64_t b) {
                if (b - a <= 3) {
                    for (int64_t x = a + 1; x < b; x++) layer[x] = lowest;
                    return;
                }
                const int64_t m = a + (b - a) / 2;
                layer[m] = lowest + 1 - log2((double)(b - a));
                halve(a, m);
                halve(m, b);
            };
            for (int64_t k = 0; k < J.frames - 1;) {
                const int64_t end = std::min<int64_t>(k + fip, J.frames - 1);
                layer[end] = std::max(0.0, lowest - log2((double)(end - k)));
                halve(k, end);
                k = end;
            }
        }
        // enough pictures in flight to keep NVENC busy while decoder or VMAF hiccup (does not change the bitstream)
        const int depth = std::max(nb_surfaces, J.depth);
        const int POOL = depth + J.spare;
        dev.assign(POOL, nullptr);
        for (auto &e : dev) CK(cuEventCreate(&e, CU_EVENT_DISABLE_TIMING));
        in.resize(POOL);
        rec.resize(POOL);
        // NVENC writes 1.5 heights, rounded up to 64, into a finished picture. For a film exactly that much is enough, so more pieces fit (checked with a pattern behind it)
        const bool refit = reused && slot->in_fmt != in_fmt;  // CPU <-> GPU decoded: same memory, registered again
        slot->in_fmt = in_fmt;
        for (int k = 0; k < POOL; k++) {
            for (Surf *s : {&in[k], &rec[k]}) {
                if (refit && s == &in[k] && s->reg) { NK(nv.nvEncUnregisterResource(enc, s->reg)); s->reg = nullptr; }
                if (s->reg) continue;
                if (!s->ptr) CK(cuMemAllocPitch(&s->ptr, &s->pitch, (size_t)W * BPS, s == &rec[k] ? F.on() ? (H + 63) / 64 * 96 + 16 : ((H + 63) / 64 * 64) * 2 + 64 : H * 3 / 2, 16));
                NV_ENC_REGISTER_RESOURCE rr = {NV_ENC_REGISTER_RESOURCE_VER};
                rr.resourceType = NV_ENC_INPUT_RESOURCE_TYPE_CUDADEVICEPTR;
                rr.width = W;
                rr.height = H;
                rr.pitch = (uint32_t)s->pitch;
                rr.resourceToRegister = (void *)s->ptr;
                rr.bufferFormat = s == &in[k] ? in_fmt : rec_fmt;
                rr.bufferUsage = s == &in[k] ? NV_ENC_INPUT_IMAGE : NV_ENC_OUTPUT_RECON;
                NK(nv.nvEncRegisterResource(enc, &rr));
                s->reg = rr.registeredResource;
            }
            if (planar && (int)pinned.size() <= k) {
                uint8_t *h = nullptr;
                CK(cuMemHostAlloc((void **)&h, (size_t)W * H * 3 / 2, CU_MEMHOSTALLOC_WRITECOMBINED));
                pinned.push_back(h);
            }
            if ((int)bs.size() > k) continue;
            NV_ENC_CREATE_BITSTREAM_BUFFER cb = {NV_ENC_CREATE_BITSTREAM_BUFFER_VER};
            NK(nv.nvEncCreateBitstreamBuffer(enc, &cb));
            bs.push_back(cb.bitstreamBuffer);
        }
        std::vector<int> free_in, free_rec, free_bs;
        DBG("buffers");
        for (int k = POOL - 1; k >= 0; k--) { free_in.push_back(k); free_rec.push_back(k); free_bs.push_back(k); }
        // ---- VMAF (CUDA) ----------------------------------------------------------------------
        const bool s2 = J.s2 > 0;
        // VMAF of picture n as the control sees it. Motion comes from VMAF itself
        auto score_at = [&](int64_t n, double &sc) -> bool {
            if (vmaf_score_at_index(vm, model, &sc, (unsigned)n)) return false;
            if (J.calm <= 0) return true;
            double m = 0;
            if (vmaf_feature_score_at_index(vm, MOTION, &m, (unsigned)n)) return false;
            // never ask for more than calm_top: still pictures would take any amount of data
            sc = std::min(sc, 99.0) + std::max(J.calm_bonus(m / J.fdur / 60) - J.calm_off, std::min(J.target - J.calm_top, 0.0));
            return true;
        };
        // CVVDP: pictures of the last 250 ms, half of them = how far a score lies back, first picture with a score of its own
        CvForm cvf;
        CvLease<CvRing> ring;
        int64_t cv_half = 0, cv_first = 0, hold = 0;
        if (J.cv) {
            cvf.w = W; cvf.h = H;
            cvf.fps = 1 / J.fdur;
            cvf.ten[0] = cvf.ten[1] = ten;
            cvf.planar[1] = planar;
            cvf.space = c_space;
            cvf.full = c_range == AVCOL_RANGE_JPEG;
            cvf.sc = CvScreen::of(c_trc == AVCOL_TRC_SMPTE2084 ? CvScreen::PQ : c_trc == AVCOL_TRC_ARIB_STD_B67 ? CvScreen::HLG : CvScreen::SDR, c_prim == AVCOL_PRI_BT2020, J.cv_ppd);
            if (!ring.get(cvf, 0, err)) return false;
            ring.p->seen = 0;
            cv_half = ring.p->taps / 2;
            cv_first = std::min<int64_t>((ring.p->taps - 1 + J.s2 - 1) / J.s2 * J.s2, J.frames - 1);  // before that the window is not full
            hold = std::max<int64_t>(cv_first - cv_half, 0);
        } else cv_release();  // this video is measured in another way: do not keep the memory of the one before
        CUfunction to8 = nullptr;
        if (!s2) {
        VmafConfiguration vc = {};
        vc.log_level = VMAF_LOG_LEVEL_NONE;
        vc.n_threads = 0;
        vc.n_subsample = 1;
        if (vmaf_init(&vm, vc)) { err = "vmaf_init"; return false; }
        VmafCudaConfiguration ccfg = {g_ctx};
        if (vmaf_cuda_state_init(&vcs, ccfg) || vmaf_cuda_import_state(vm, vcs)) { err = "vmaf cuda state"; return false; }
        VmafCudaPictureConfiguration pcfg = {};
        pcfg.pic_params.w = W;
        pcfg.pic_params.h = H;
        // 10 bit pictures are rounded to 8 bit for the check: with 16 bit samples libvmaf takes about twice as long and becomes
        // the brake (encoder half idle), and most screens show 8 bit anyway. The video itself keeps its 10 bits.
        if (ten && !g_vmaf16 && !own_kernel(to8, "luma8", err)) return false;
        pcfg.pic_params.bpc = to8 ? 8 : 8 * BPS;  // P010 keeps its 10 bits at the top: as 16 bit samples the same brightness
        pcfg.pic_params.pix_fmt = VMAF_PIX_FMT_YUV420P;
        pcfg.pic_prealloc_method = VMAF_CUDA_PICTURE_PREALLOCATION_METHOD_DEVICE;
        if (vmaf_cuda_preallocate_pictures(vm, pcfg) < 0) { err = "vmaf prealloc"; return false; }
        VmafModelConfig mc = {};
        mc.name = "vmaf";
        if (vmaf_model_load(&model, &mc, J.model.c_str())) { err = "vmaf model " + J.model; return false; }
        if (vmaf_use_features_from_model(vm, model)) { err = "vmaf features"; return false; }
        }
        DBG("vmaf");
        // ---- output file ------------------------------------------------------------------------
        if (avformat_alloc_output_context2(&oc, nullptr, "matroska", J.out.c_str()) < 0) { err = "muxer"; return false; }
        AVStream *os = avformat_new_stream(oc, nullptr);
        os->time_base = {1, 1000};
        AVCodecParameters *par = os->codecpar;
        par->codec_type = AVMEDIA_TYPE_VIDEO;
        par->codec_id = isAv1 ? AV_CODEC_ID_AV1 : isHevc ? AV_CODEC_ID_HEVC : AV_CODEC_ID_H264;
        par->width = W;
        par->height = H;
        par->format = J.eo.ten_bit ? AV_PIX_FMT_YUV420P10 : AV_PIX_FMT_YUV420P;
        par->sample_aspect_ratio = os->sample_aspect_ratio = sar;
        auto keep = [&](enum AVPacketSideDataType type, const void *d, size_t n) {
            AVPacketSideData *q = av_packet_side_data_new(&par->coded_side_data, &par->nb_coded_side_data, type, n, 0);
            if (q) memcpy(q->data, d, n);
        };
        if (const AVPacketSideData *m = av_packet_side_data_get(spar->coded_side_data, spar->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX)) keep(m->type, m->data, m->size);
        if (has_mdm) keep(AV_PKT_DATA_MASTERING_DISPLAY_METADATA, &mdm, sizeof mdm);
        if (has_cll) keep(AV_PKT_DATA_CONTENT_LIGHT_LEVEL, &cll, sizeof cll);
        par->color_range = c_range;
        par->color_primaries = c_prim;
        par->color_trc = c_trc;
        par->color_space = c_space;
        par->extradata = (uint8_t *)av_mallocz(seq_len + AV_INPUT_BUFFER_PADDING_SIZE);
        memcpy(par->extradata, seq.data(), seq_len);
        par->extradata_size = (int)seq_len;
        if (avio_open(&oc->pb, J.out.c_str(), AVIO_FLAG_WRITE) < 0) { err = "write " + J.out; return false; }
        oc->avoid_negative_ts = AVFMT_AVOID_NEG_TS_DISABLED;  // B pictures give the first dts below 0, mkv stores pts only
        if (avformat_write_header(oc, nullptr) < 0) { err = "mkv header"; return false; }
        header = true;
        DBG("header");
        J.t_open = now_ms() - t0;
        // ---- main loop --------------------------------------------------------------------------
        std::deque<Pending> queued, ready;
        std::vector<double> ts(J.frames, 0);  // display time of each frame (seconds)
        std::vector<uint8_t> got(J.frames, 0);   // packet and recon of frame k are here
        std::vector<int> slot_of(J.frames, -1);  // slot of the input copy of frame k
        // Slot of frame k's reconstruction. H.264/HEVC fill the recon buffers in coding order like the bitstream buffers,
        // so with B pictures it is not the buffer that was handed in together with frame k. AV1 keeps them together.
        std::vector<int> rec_of(J.frames, -1);
        // encoder clock exactly as ffmpeg feeds it: (pts - start - ss) in 1/90000 (ss = 0 without seek)
        std::vector<int64_t> t90s(J.frames, 0);
        std::map<uint64_t, int64_t> frame_of;
        int64_t fed = 0, shown = 0;
        AVPacket *pk = av_packet_alloc();
        auto vmaf_copy = [&](CUdeviceptr src, size_t pitch, VmafPicture &pic, std::string &err) -> bool {
            if (to8) {
                unsigned long long from = src, to = (unsigned long long)pic.data[0];
                int fp = (int)pitch, tp = (int)pic.stride[0], w = W, h = H;
                void *arg[] = {&from, &fp, &to, &tp, &w, &h};
                CK(cuLaunchKernel(to8, ((W + 3) / 4 + 31) / 32, (H + 7) / 8, 1, 32, 8, 1, 0, vmaf_cuda_picture_get_stream(&pic), arg, nullptr));
                return true;
            }
            CUDA_MEMCPY2D m = {};
            m.srcMemoryType = CU_MEMORYTYPE_DEVICE;
            m.srcDevice = src;
            m.srcPitch = pitch;
            m.dstMemoryType = CU_MEMORYTYPE_DEVICE;
            m.dstDevice = (CUdeviceptr)pic.data[0];
            m.dstPitch = pic.stride[0];
            m.WidthInBytes = (size_t)W * BPS;
            m.Height = H;
            CK(cuMemcpy2DAsync(&m, vmaf_cuda_picture_get_stream(&pic)));
            return true;
        };
        // Pictures handed in before the first result is taken back. Fewer = the quality control hears earlier about the pictures.
        const size_t DELAY = (size_t)(J.delay > 0 ? std::min(std::max(J.delay, fip + 1 + std::max(J.eo.lookahead, 0)), depth - 1) : depth - 1);  // with lookahead the first result comes later, asking too early crashes
        // ---- VMAF thread: compares source copy and reconstruction, hands the slot back afterwards --------
        struct VQ {
            std::mutex m;
            std::condition_variable cv;
            std::deque<std::pair<int64_t, int>> todo;
            std::vector<int> done;    // frames whose slots can be reused
            int64_t scored = 0;       // pictures 0..scored-1 have a score in J.scores
            bool stop = false;
            std::string err;
        } vq;
        std::vector<CUevent> ev(POOL, nullptr);
        for (auto &e : ev) CK(cuEventCreate(&e, CU_EVENT_DISABLE_TIMING));
        J.scores.assign(g_novmaf ? 0 : J.frames, NAN);
        std::vector<double> cq_at(J.frames, J.eo.cq);  // CQ each picture was handed in with
        // Film: what was added to the level of each picture and how large it became. own = what this piece adds by itself, full = the part of it
        // that comes from the benefit, ripe = number of scores behind it
        std::vector<double> added(F.steer ? J.frames : 0, 0);
        std::vector<int> size_of(F.steer ? J.frames : 0, 0);
        std::atomic<double> own{F.start}, full{0};
        std::atomic<int64_t> ripe{0};
        std::thread vt([&] {
            cuCtxPushCurrent(g_ctx);
            int64_t prev = -1;  // frame whose slots can be handed back next
            std::string e;
            auto fail = [&](const char *m) { if (e.empty()) e = m; return false; };
            auto one = [&](int64_t k, int s) -> bool {
                VmafPicture r, d;
                if (vmaf_cuda_fetch_preallocated_picture(vm, &r) || vmaf_cuda_fetch_preallocated_picture(vm, &d)) return fail("vmaf picture");
                // fetching waits until the stream of this VmafContext is idle: the copies of the previous picture are done
                if (cuStreamWaitEvent(vmaf_cuda_picture_get_stream(&r), ev[s], CU_EVENT_WAIT_DEFAULT) != CUDA_SUCCESS) return fail("vmaf wait");
                if (!vmaf_copy(in[s].ptr, in[s].pitch, r, e) || !vmaf_copy(rec[rec_of[k]].ptr, rec[rec_of[k]].pitch, d, e)) return false;
                if (vmaf_read_pictures(vm, &r, &d, (unsigned)k)) return fail("vmaf_read_pictures");
                return true;
            };
            double s2_now = 0, s2_sum = 0;  // latest score, holds until the next comparison
            int64_t s2_n = 0;
            auto one_s2 = [&](int64_t k, int s) -> bool {
                if (k % J.s2 == 0) {
                    const auto &a = in[s], &b = rec[rec_of[k]];
                    const S2Pic pa = {a.ptr, a.ptr + a.pitch * H, planar ? a.ptr + a.pitch * H + a.pitch / 2 * (H / 2) : 0, (int)a.pitch, (int)(planar ? a.pitch / 2 : a.pitch), ten};
                    const S2Pic pb = {b.ptr, b.ptr + b.pitch * H, 0, (int)b.pitch, (int)b.pitch, ten};  // NVENC puts the colour right behind the brightness (tried with 800, 1080, 1440 and 1608 rows)
                    Ssimu2::Lease l;
                    if (!l.get(W, H, e) || !l.s->run(pa, pb, c_space, c_range == AVCOL_RANGE_JPEG, ev[s], s2_now, e)) return false;
                    s2_sum += s2_now;
                    s2_n++;
                }
                J.scores[k] = 93 + (s2_now - J.s2_goal) / J.s2_step * J.slope;
                return true;
            };
            // The first pictures have no score of their own: they get the one of the first full window, but only at the end. Until then
            // the live control leaves them out.
            double cv_start = 0;
            // Film: everything is converted to what it would be without any shift, so nothing can build up
            struct { int64_t n = 0, until = 0, sized = 0; double sum = 0, plain = 0, bytes = 0, recent = 0, slow = 0, slow_bytes = 0; } sofar;
            auto steer = [&](int64_t k, double error) {
                const double every = J.s2 * J.fdur, sq = error * error, plain = sq * exp(-2 * F.steep * added[std::max<int64_t>(k - cv_half, 0)]);
                sofar.n++;
                sofar.sum += sq;
                sofar.plain += plain;
                sofar.recent += (plain - sofar.recent) * std::max(1.0 / sofar.n, std::min(1.0, every));  // the last second
                double bytes = 0;
                int pictures = 0;
                for (int64_t i = sofar.until + 1; i <= k; i++, pictures++) bytes += size_of[i] * exp(0.017 * added[i]);  // without the first picture, a key frame
                sofar.until = k;
                sofar.bytes += bytes;
                sofar.sized += pictures;
                const double slow = std::max(1.0 / sofar.n, std::min(1.0, every / std::max(2.0, 96 * J.fdur)));
                sofar.slow += (plain - sofar.slow) * slow;
                sofar.slow_bytes += (bytes / std::max(pictures, 1) - sofar.slow_bytes) * slow;
                const double all = g_benefit[F.nr].load(), shift = F.steer == 1 ? g_shift[F.nr].load() : 0;
                double x = F.start;
                if (F.steer == 1 && F.benefit > 0 && all != 0) {
                    const double f = std::clamp(F.benefit * (log(std::max(sofar.slow_bytes, 1.0)) - log(std::max(sofar.slow, 1e-3)) - all), -25.0, 25.0), sure = std::min(1.0, sofar.n * every);
                    x = F.start * (1 - sure) + f * sure;
                    full = f;
                    ripe = sofar.n;
                }
                if (F.limit > 0) x += std::clamp(-(0.5 * log(std::max(sofar.recent, 1e-9)) + F.steep * (shift + x) - log(F.limit)) / F.steep, -30.0, 0.0);
                own = x;
                if (sofar.n % 8 == 0) {
                    char z[200];
                    snprintf(z, sizeof z, "{\"id\":%d,\"progress\":0,\"sofar\":[%lld,%.6f,%.6f,%lld,%.0f,%lld]}", J.id, (long long)sofar.n, sofar.sum, sofar.plain, (long long)k, sofar.bytes, (long long)sofar.sized);
                    reply(z);
                }
            };
            auto one_cv = [&](int64_t k, int s) -> bool {
                const auto &a = in[s], &b = rec[rec_of[k]];
                const CvPic pic[2] = {{b.ptr, b.ptr + b.pitch * H, (int)b.pitch}, {a.ptr, a.ptr + a.pitch * H, (int)a.pitch}};
                if (!ring.p->push(pic, ev[s], e)) return false;
                if (k == cv_first || (k > cv_first && k % J.s2 == 0)) {
                    CvLease<Cvvdp> w;
                    if (!w.get(cvf, F.on() ? 1 : 2, e)) return false;  // one place per process is enough for a film
                    w.p->where = fields.n > 0;
                    if (!w.p->run(*ring.p, s2_now, e)) return false;
                    if (fields.n) fields.seen(k, w.p->field);
                    if (F.steer) steer(k, w.p->last);
                    s2_sum += s2_now;
                    s2_n++;
                }
                const double v = 93 + (s2_now - J.s2_goal) / J.s2_step * J.slope;
                if (k == cv_first) cv_start = v;
                if (k >= cv_first) for (int64_t i = std::max(k - cv_half, hold); i <= (k == J.frames - 1 ? k : k - cv_half); i++) J.scores[i] = v;
                return true;
            };
            for (;;) {
                std::pair<int64_t, int> t;
                {
                    std::unique_lock<std::mutex> g(vq.m);
                    vq.cv.wait(g, [&] { return vq.stop || !vq.todo.empty(); });
                    if (vq.todo.empty()) break;
                    t = vq.todo.front();
                    vq.todo.pop_front();
                }
                if (s2) {
                    const bool ok = J.cv ? one_cv(t.first, t.second) : one_s2(t.first, t.second);
                    {
                        std::lock_guard<std::mutex> g(vq.m);
                        vq.scored = t.first + 1 == J.frames ? J.frames : std::max<int64_t>(t.first + 1 - cv_half, 0);
                        vq.done.push_back((int)t.first);
                        if (!ok) { vq.err = e.empty() ? J.cv ? "cvvdp" : "ssimu2" : e; vq.stop = true; }
                    }
                    vq.cv.notify_all();
                    if (!ok) break;
                    continue;
                }
                const bool ok = g_novmaf || one(t.first, t.second);
                int64_t n = vq.scored;  // only this thread writes it
                if (ok && !g_novmaf)
                    for (; n + 2 < t.first; n++) {
                        if (n == 0) DBG("first score");
                        double sc = 0;
                        if (!score_at(n, sc)) break;
                        J.scores[n] = sc;
                    }
                {
                    std::lock_guard<std::mutex> g(vq.m);
                    vq.scored = n;
                    if (g_novmaf) vq.done.push_back((int)t.first);
                    else if (prev >= 0) vq.done.push_back((int)prev);
                    if (!ok) { vq.err = e; vq.stop = true; }
                }
                prev = t.first;
                vq.cv.notify_all();
                if (!ok) break;
            }
            J.s2_mean = s2_n ? s2_sum / s2_n : 0;
            for (int64_t i = 0; i < std::min(hold, J.frames); i++) J.scores[i] = cv_start;
            cuCtxPopCurrent(nullptr);
        });
        struct Join {
            VQ &q;
            std::thread &t;
            std::vector<CUevent> &ev;
            void finish() {
                if (!t.joinable()) return;
                { std::lock_guard<std::mutex> g(q.m); q.stop = true; }
                q.cv.notify_all();
                t.join();
            }
            ~Join() { finish(); for (auto e : ev) if (e) cuEventDestroy(e); }
        } vjoin{vq, vt, ev};
        // take back finished slots; wait = until at least one input slot is free
        auto recycle = [&](bool wait) -> bool {
            std::vector<int> d;
            {
                std::unique_lock<std::mutex> g(vq.m);
                if (wait) vq.cv.wait(g, [&] { return !vq.done.empty() || !vq.err.empty(); });
                if (!vq.err.empty()) { err = vq.err; return false; }
                d.swap(vq.done);
            }
            for (int k : d) {
                const int s = slot_of[k], q = rec_of[k];
                NK(nv.nvEncUnmapInputResource(enc, in[s].map));
                in[s].map = nullptr;
                NK(nv.nvEncUnmapInputResource(enc, rec[q].map));
                rec[q].map = nullptr;
                free_in.push_back(s);
                free_rec.push_back(q);
            }
            return true;
        };
        // ---- live quality control ------------------------------------------------------------------
        // VMAF of the finished pictures comes back a fixed number of pictures behind the encoder input (fixed, so that
        // the result does not depend on timing). Each picture's score is first converted to what it would have been
        // at the CQ in use now, so corrections still in flight are not counted twice.
        double cq = J.eo.cq, avg = 0, wsum = 0, fast = 0, fsum = 0;
        int64_t scored = 0, last_change = 0;
        double real = 0;       // sum of the scores as they are, for the average of the whole piece
        bool over = false;     // start over with J.eo.cq
        const int64_t LAG = (int64_t)DELAY + fip + J.wait + cv_half;
        auto set_cq = [&](double next) -> bool {
            cq = next;
            int q8 = (int)(cq * 256.0);
            rc.targetQuality = (uint8_t)(q8 >> 8);
            rc.targetQualityLSB = (uint8_t)(q8 & 0xff);
            NV_ENC_RECONFIGURE_PARAMS rp = {NV_ENC_RECONFIGURE_PARAMS_VER};
            rp.reInitEncodeParams = ip;
            NK(nv.nvEncReconfigureEncoder(enc, &rp));
            return true;
        };
        std::function<bool()> control = [&]() -> bool {
            const int64_t want = fed - LAG;
            if (want <= scored) return true;
            {
                std::unique_lock<std::mutex> g(vq.m);
                vq.cv.wait(g, [&] { return vq.scored >= want || !vq.err.empty(); });
                if (!vq.err.empty()) { err = vq.err; return false; }
            }
            for (; scored < want; scored++) {
                if (scored < hold) { real += J.target; continue; }
                const double now = std::min({J.scores[scored], 99.0, J.target + J.cap}) + (cq_at[scored] - cq) * J.slope + J.ease * std::max(0.0, 1 - scored / 16.0);  // weak first pictures are no reason to react
                real += std::min(J.scores[scored], 99.0);
                const double a = 1.0 / J.win_slow, b = 1.0 / J.win_fast;
                avg += (now - avg) * a;  // both start at 0, wsum/fsum correct the start
                wsum += (1 - wsum) * a;
                fast += (now - fast) * b;
                fsum += (1 - fsum) * b;
            }
            // The first feedback comes LAG pictures late. If the start is so weak that the first second would fail the check, the whole
            // piece would have to be encoded a second time. Starting over now costs only these few pictures.
            if (J.again > 0 && scored >= hold + 8 && scored < hold + 16 && J.frames > 3 * LAG) {
                double m = 0;
                for (int64_t k = hold; k < scored; k++) m += std::min(J.scores[k], 99.0) + (cq_at[k] - J.eo.cq) * J.slope;
                m = m / (scored - hold) - J.target;
                const double part = std::min(1.0, (LAG + 8) * J.fdur);  // of the first second
                if (m * part < -2.4 && J.eo.cq > J.cq_min + 0.5) {
                    J.eo.cq = std::clamp(J.eo.cq + std::clamp((m + J.ease) / J.slope, -12.0, -0.5), J.cq_min, J.cq_max);
                    over = true;
                    return true;
                }
                if (scored >= hold + 10) J.again = 0;
            }
            if (scored < hold + 6 || fed - last_change < 4) return true;
            // Behind with the average of the whole piece? Then aim a little higher until the end.
            double goal = J.target;
            if (J.carry > 0) {
                // The pictures still under way count with what they will probably reach, otherwise the same gap is closed twice.
                const double est = std::min(avg / wsum, fast / fsum), left = (double)(J.frames - fed);
                double lost = J.target * scored - real;
                for (int64_t k = scored; k < fed; k++) lost += J.target - std::min(est - (cq_at[k] - cq) * J.slope, 99.0);
                goal += std::clamp(lost / std::max(left * 0.8, 20.0), -J.back, J.carry);  // ahead of the target: give it back, it only costs space
            }
            // long average keeps the target, short average catches weak moments before a whole second is bad
            const double e = std::min(avg / wsum - goal, fast / fsum - (goal - J.dip));
            const double step = std::clamp(e / J.slope * (scored < hold + 40 ? 0.8 : J.gain), -4.0, scored < hold + 60 ? 4.0 : 1.5);
            const double next = std::clamp(cq + step, J.cq_min, J.cq_max);
            if (fabs(next - cq) < 0.1) return true;
            avg += (cq - next) * J.slope * wsum;
            fast += (cq - next) * J.slope * fsum;
            last_change = fed;
            return set_cq(next);
        };
        // ffmpeg/NVIDIA sample: lock an output only when enough surfaces are in flight (async_depth = nb_surfaces - 1)
        auto drain = [&](bool flush) -> bool {
            while (!ready.empty() && (flush || ready.size() + queued.size() >= DELAY)) {
                Pending p = ready.front();
                ready.pop_front();
                NV_ENC_LOCK_BITSTREAM lb = {NV_ENC_LOCK_BITSTREAM_VER};
                lb.outputBitstream = bs[p.bs];
                if (!stats.empty()) { lb.outputStatsPtr = stats.data(); lb.outputStatsPtrSize = (uint32_t)stats.size(); }
                NK(nv.nvEncLockBitstream(enc, &lb));
                auto it = frame_of.find(lb.outputTimeStamp);
                int64_t k = it == frame_of.end() ? -1 : it->second;  // index of the frame shown by this packet
                if (k < 0 || k >= J.frames || (isAv1 ? k != shown : (bool)got[k])) { nv.nvEncUnlockBitstream(enc, bs[p.bs]); err = "unexpected output order"; return false; }
                av_new_packet(pk, (int)lb.bitstreamSizeInBytes);
                memcpy(pk->data, lb.bitstreamBufferPtr, lb.bitstreamSizeInBytes);
                bool key = lb.pictureType == NV_ENC_PIC_TYPE_IDR || lb.pictureType == NV_ENC_PIC_TYPE_I;
                NK(nv.nvEncUnlockBitstream(enc, bs[p.bs]));
                free_bs.push_back(p.bs);
                // timestamps as ffmpeg writes them: -ss start half a frame early, 1/90000 encoder clock, mkv ms
                pk->pts = pk->dts = av_rescale_q(t90s[k], {1, 90000}, os->time_base);
                if (!isAv1) {  // packets come in decoding order: dts = input clock, shifted by the number of B pictures
                    const int64_t n = J.written, B = std::max(fip - 1, 0);
                    pk->dts = n >= B ? av_rescale_q(t90s[n - B], {1, 90000}, os->time_base)
                                     : av_rescale_q(t90s[0] - (int64_t)(J.fdur * 90000) * (B - n), {1, 90000}, os->time_base);
                }
                if (key) pk->flags |= AV_PKT_FLAG_KEY;
                pk->stream_index = 0;
                J.bytes += pk->size;
                if (F.steer) size_of[k] = pk->size;
                if (fields.n) fields.cost(k, (const NV_ENC_OUTPUT_STATS_BLOCK *)stats.data());
                if (av_write_frame(oc, pk) < 0) { err = "mkv write"; return false; }
                av_packet_unref(pk);
                J.written++;
                // quality of frame k: source copy vs. encoder's reconstruction, always in display order
                CK(cuEventRecord(ev[slot_of[k]], cs));  // recon output of this picture is on our stream
                rec_of[k] = isAv1 ? slot_of[k] : p.rec;
                got[k] = 1;
                {
                    std::lock_guard<std::mutex> g(vq.m);
                    for (; shown < J.frames && got[shown]; shown++) vq.todo.push_back({shown, slot_of[shown]});
                }
                vq.cv.notify_all();
                if (J.progress > 0 && J.written % J.progress == 0)
                    reply("{\"id\":" + std::to_string(J.id) + ",\"progress\":" + std::to_string(J.written) + ",\"bytes\":" + std::to_string(J.bytes) + "}");
            }
            return true;
        };
        // damaged key frame at the start: decode from an earlier one, then the decoder can hide the damage
        for (int k = 0; key_check.valid() && k < 4; k++) {
            const int k0 = key_check.get();
            if (k0 == KEY_DIFFERS) { err = CARD_DIFFERS; return false; }
            if (k0 == KEY_OK || J.ss < 0) break;
            DBG("damaged key frame, starting earlier");
            const double bad_key = from;
            while (from >= bad_key && go < 9) if (!find_start()) return false;
            if (from < bad_key) check_key();
        }
        MASTERING_DISPLAY_INFO nv_mdm = {};
        CONTENT_LIGHT_LEVEL nv_cll = {};
        if (has_mdm) {
            auto u = [](AVRational v, int den) { return (uint32_t)av_rescale(v.num, den, v.den ? v.den : 1); };
            const int c = isAv1 ? 1 << 16 : 50000, hi = isAv1 ? 1 << 8 : 10000, lo = isAv1 ? 1 << 14 : 10000;
            CHROMA_POINTS *p[3] = {&nv_mdm.r, &nv_mdm.g, &nv_mdm.b};
            for (int k = 0; k < 3; k++) { p[k]->x = (uint16_t)u(mdm.display_primaries[k][0], c); p[k]->y = (uint16_t)u(mdm.display_primaries[k][1], c); }
            nv_mdm.whitePoint.x = (uint16_t)u(mdm.white_point[0], c);
            nv_mdm.whitePoint.y = (uint16_t)u(mdm.white_point[1], c);
            nv_mdm.maxLuma = u(mdm.max_luminance, hi);
            nv_mdm.minLuma = u(mdm.min_luminance, lo);
        }
        nv_cll.maxContentLightLevel = (uint16_t)cll.MaxCLL;
        nv_cll.maxPicAverageLightLevel = (uint16_t)cll.MaxFALL;
        Difficulty hard;
        std::deque<double> lately;  // difficulty of the last half second, as a logarithm
        double harder = 0;          // levels to add for it
        if (F.on()) { if (!hard.open(W, H, err)) return false; D.ahead(4); }
        int dbgn = 0;
        while (fed < J.frames) {
            if (g_dbg && fed >= 30 && dbgn++ < 6) DBG("next frame");
            if (stopped(J.id)) { err = "stopped"; return false; }
            if (!fetch(fed)) return false;
            if (!recycle(free_in.empty())) return false;
            if (J.plan.empty()) { if (J.target > 0 && !control()) return false; }
            else if (auto pl = J.plan.find(fed); pl != J.plan.end() && fabs(pl->second - cq) > 0.01 && !set_cq(pl->second)) return false;
            if (F.off > 0 && J.again > 0 && ripe * J.s2 * J.fdur >= 0.55) {
                if (J.frames > 4 * (fed + 1) / 3 && fabs(g_shift[F.nr].load() + full - added[0]) > F.off) { J.film.start = full; over = true; }
                else J.again = 0;
            }
            if (over) break;
            if (free_in.empty() || free_bs.empty()) { err = "buffer pool exhausted"; return false; }
            int s = free_in.back();
            free_in.pop_back();
            // AV1: always the slot of the input
            int q = isAv1 ? s : free_rec.back();
            if (!isAv1) free_rec.pop_back();
            int b = free_bs.back();
            free_bs.pop_back();
            CUDA_MEMCPY2D m = {};
            m.dstMemoryType = CU_MEMORYTYPE_DEVICE;
            m.dstPitch = in[s].pitch;
            if (!pic) {  // gap in a damaged source: the picture before once more (its slot cannot be free yet)
                m.srcMemoryType = CU_MEMORYTYPE_DEVICE;
                m.srcDevice = in[slot_of[fed - 1]].ptr;
                m.srcPitch = m.WidthInBytes = in[s].pitch;
                m.dstDevice = in[s].ptr;
                m.Height = H * 3 / 2;
                CK(cuMemcpy2DAsync(&m, ds));
            } else if (planar) {  // Y, U, V one below the other (IYUV)
                const bool cpu = pic->format != AV_PIX_FMT_CUDA;  // through a pinned buffer that belongs to the slot
                uint8_t *h = pinned[s];
                m.srcMemoryType = cpu ? CU_MEMORYTYPE_HOST : CU_MEMORYTYPE_DEVICE;
                CUdeviceptr dst = in[s].ptr;
                for (int c = 0; c < 3; c++) {
                    const int w = c ? W / 2 : W, hh = c ? H / 2 : H;
                    if (cpu) {
                        for (int y = 0; y < hh; y++) memcpy(h + (size_t)y * w, pic->data[c] + (ptrdiff_t)y * pic->linesize[c], w);
                        m.srcHost = h;
                        m.srcPitch = w;
                    } else {
                        m.srcDevice = (CUdeviceptr)pic->data[c];
                        m.srcPitch = pic->linesize[c];
                    }
                    m.dstDevice = dst;
                    m.dstPitch = c ? in[s].pitch / 2 : in[s].pitch;
                    m.WidthInBytes = w;
                    m.Height = hh;
                    CK(cuMemcpy2DAsync(&m, ds));
                    dst += m.dstPitch * hh;
                    h += (size_t)w * hh;
                }
            } else {
                m.srcMemoryType = CU_MEMORYTYPE_DEVICE;
                m.WidthInBytes = (size_t)W * BPS;
                m.srcDevice = (CUdeviceptr)pic->data[0];
                m.srcPitch = pic->linesize[0];
                m.dstDevice = in[s].ptr;
                m.Height = H;
                CK(cuMemcpy2DAsync(&m, ds));
                m.srcDevice = (CUdeviceptr)pic->data[1];
                m.srcPitch = pic->linesize[1];
                m.dstDevice = in[s].ptr + in[s].pitch * H;
                m.Height = H / 2;
                CK(cuMemcpy2DAsync(&m, ds));
            }
            CK(cuEventRecord(dev[s], ds));
            CK(cuStreamWaitEvent(cs, dev[s], CU_EVENT_WAIT_DEFAULT));
            if (F.on() && fed % 4 == 0) {
                double x = 0;
                if (!hard.run(in[s].ptr, in[s].pitch, dev[s], x, err)) return false;
                if (x >= 0) {
                    lately.push_back(log2(x + 0.25));
                    while (lately.size() > std::max<size_t>(1, (size_t)lrint(Film::LOOK / J.fdur / 4))) lately.pop_front();
                    std::vector<double> v(lately.begin(), lately.end());
                    std::sort(v.begin(), v.end());
                    harder = Film::HARD * (v[v.size() / 2] - Film::USUAL);
                }
            }
            if (fed == 0 || cq_at[fed - 1] != cq) {
                char c[48];
                snprintf(c, sizeof c, "%s%lld:%.2f", fed ? " " : "", (long long)fed, cq);
                J.cqs += c;
            }
            cq_at[fed] = cq;
            if (F.steer) added[fed] = (F.steer == 1 ? g_shift[F.nr].load() : 0) + own;
            J.cq_sum += cq;
            ts[fed] = t;
            slot_of[fed] = s;
            t90s[fed] = llrint((t - J.t0 - (J.ss >= 0 ? J.ss : 0.0)) * 90000.0);
            if (fed > 0 && t90s[fed] <= t90s[fed - 1]) t90s[fed] = t90s[fed - 1] + 1;
            frame_of[(uint64_t)t90s[fed]] = fed;
            NV_ENC_MAP_INPUT_RESOURCE mi = {NV_ENC_MAP_INPUT_RESOURCE_VER};
            mi.registeredResource = in[s].reg;
            NK(nv.nvEncMapInputResource(enc, &mi));
            in[s].map = mi.mappedResource;
            NV_ENC_MAP_INPUT_RESOURCE mr = {NV_ENC_MAP_INPUT_RESOURCE_VER};
            mr.registeredResource = rec[q].reg;
            NK(nv.nvEncMapInputResource(enc, &mr));
            rec[q].map = mr.mappedResource;
            NV_ENC_PIC_PARAMS pp = {NV_ENC_PIC_PARAMS_VER};
            pp.inputBuffer = in[s].map;
            pp.bufferFmt = in_fmt;
            pp.inputWidth = W;
            pp.inputHeight = H;
            pp.inputPitch = (uint32_t)in[s].pitch;
            pp.outputBitstream = bs[b];
            pp.pictureStruct = NV_ENC_PIC_STRUCT_FRAME;
            pp.frameIdx = (uint32_t)fed;
            pp.inputTimeStamp = (uint64_t)t90s[fed];
            if (!g_norecon) { pp.outputReconBuffer = rec[q].map; pp.encodePicFlags = NV_ENC_PIC_FLAG_OUTPUT_RECON_FRAME; }
            if (F.on()) {
                pp.qpDeltaMap = map.data() + (size_t)(fed % 64) * map_w * map_h;
                pp.qpDeltaMapSize = map_w * map_h;
                const double x = Film::LAYER * layer[fed] + harder + (F.steer ? added[fed] : 0);
                const int lo = std::max(8 - base, -128), hi = std::min(245 - base, 127);
                if (places.empty()) memset(pp.qpDeltaMap, std::clamp((int)lrint(x), lo, hi), pp.qpDeltaMapSize);
                else for (int i = 0; i < map_w * map_h; i++) pp.qpDeltaMap[i] = (int8_t)std::clamp((int)lrint(x + places[(size_t)fed * map_w * map_h + i]), lo, hi);
            }
            if (isAv1) {
                if (has_mdm) pp.codecPicParams.av1PicParams.pMasteringDisplay = &nv_mdm;
                if (has_cll) pp.codecPicParams.av1PicParams.pMaxCll = &nv_cll;
            } else if (isHevc) {
                if (has_mdm) pp.codecPicParams.hevcPicParams.pMasteringDisplay = &nv_mdm;
                if (has_cll) pp.codecPicParams.hevcPicParams.pMaxCll = &nv_cll;
            }
            queued.push_back({s, q, b});
            fed++;
            NVENCSTATUS st = nv.nvEncEncodePicture(enc, &pp);
        
            if (st == NV_ENC_SUCCESS) {
                while (!queued.empty()) { ready.push_back(queued.front()); queued.pop_front(); }
            } else if (st != NV_ENC_ERR_NEED_MORE_INPUT) {
                err = "nvEncEncodePicture = " + std::to_string((int)st) + nv_last(enc);
                return false;
            }
            if (!drain(false)) return false;
        }
        // flush (EOS)
        NV_ENC_PIC_PARAMS eos = {NV_ENC_PIC_PARAMS_VER};
        eos.encodePicFlags = NV_ENC_PIC_FLAG_EOS;
        NK(nv.nvEncEncodePicture(enc, &eos));
        while (!queued.empty()) { ready.push_back(queued.front()); queued.pop_front(); }
        if (!drain(true)) return false;
        av_packet_free(&pk);
        if (over) { err = START_OVER; return false; }
        if (shown != J.frames) { err = "frames shown " + std::to_string(shown) + " of " + std::to_string(J.frames); return false; }
        vjoin.finish();
        if (!vq.err.empty()) { err = vq.err; return false; }
        if (fields.n && !Fields::save(F.save, fields.map(J.s2))) { err = "film: cannot write " + F.save; return false; }
        if (g_novmaf || s2) return true;
        if (vmaf_read_pictures(vm, nullptr, nullptr, 0)) { err = "vmaf flush"; return false; }
        for (int64_t k = 0; k < J.frames; k++) {
            double sc = NAN;
            if (J.calm > 0) { double raw = 0; J.real.push_back(vmaf_score_at_index(vm, model, &raw, (unsigned)k) ? NAN : raw); }
            if (score_at(k, sc)) J.scores[k] = sc;
            else J.scores[k] = NAN;
        }
        return true;
    };
    ok = body();
    cleanup();
    J.t_total = now_ms() - t0;
    return ok;
}

// ---- "clean": copy the video track into an MKV with a correct time for every picture ----------------------
// AVI, raw streams and some DVD files store no display times at all or only for some pictures, others cannot be searched.
// Nothing is encoded. The display order comes from the picture numbers in the stream (H.264, HEVC, VVC) or from the picture
// types (MPEG-1/2/4), the times from what the file does know.
struct Pack {
    int64_t pts, dts;
    int poc;
    char type;
    bool key, drop = false, join = false;  // join = second field of the picture before
};

// Picture type of a WMV3 packet (libavcodec has no parser for it), '?' if unknown. Fields as in SMPTE 421M, annex J and 7.1.1.
static char wmv3_type(const AVCodecParameters *par, const AVPacket *p) {
    if (par->extradata_size < 4 || p->size < 1) return '?';
    const uint32_t c = (uint32_t)par->extradata[0] << 24 | par->extradata[1] << 16 | par->extradata[2] << 8 | par->extradata[3];
    const bool rangered = c >> 7 & 1, bframes = c >> 4 & 7, interp = c >> 1 & 1;
    int at = 7 - interp - 2 - rangered;
    if (p->data[0] >> at & 1) return 'P';
    return bframes && !(p->data[0] >> (at - 1) & 1) ? 'B' : 'I';
}

static bool clean(const std::string &src, const std::string &out, const std::function<void(double)> &on, int64_t &count, double &moved, std::string &err) {
    struct In {
        AVFormatContext *ic = nullptr;
        AVBSFContext *bsf = nullptr;
        AVPacket *pk = av_packet_alloc();
        int si = -1;
        bool end = false;
        ~In() { av_packet_free(&pk); av_bsf_free(&bsf); avformat_close_input(&ic); }
        bool open(const std::string &p, std::string &err) {
            if (avformat_open_input(&ic, p.c_str(), nullptr, nullptr) < 0) { err = "open " + p; return false; }
            if (avformat_find_stream_info(ic, nullptr) < 0) { err = "stream info"; return false; }
            si = first_video(ic);
            if (si < 0) { err = "no video"; return false; }
            for (unsigned k = 0; k < ic->nb_streams; k++) if ((int)k != si) ic->streams[k]->discard = AVDISCARD_ALL;
            AVStream *st = ic->streams[si];
            if (st->codecpar->codec_id == AV_CODEC_ID_MPEG4) {  // DivX/Xvid: two pictures in one packet
                const AVBitStreamFilter *f = av_bsf_get_by_name("mpeg4_unpack_bframes");
                if (f && av_bsf_alloc(f, &bsf) >= 0) {
                    avcodec_parameters_copy(bsf->par_in, st->codecpar);
                    bsf->time_base_in = st->time_base;
                    if (av_bsf_init(bsf) < 0) av_bsf_free(&bsf);
                }
            }
            return true;
        }
        const AVCodecParameters *par() const { return bsf ? bsf->par_out : ic->streams[si]->codecpar; }
        bool next() {
            for (;;) {
                av_packet_unref(pk);
                if (bsf) {
                    const int r = av_bsf_receive_packet(bsf, pk);
                    if (r >= 0) return true;
                    if (r != AVERROR(EAGAIN) || end) return false;
                }
                if (av_read_frame(ic, pk) < 0) {
                    if (!bsf || end) return false;
                    end = true;
                    av_bsf_send_packet(bsf, nullptr);
                    continue;
                }
                if (pk->stream_index != si) continue;
                if (!bsf) return true;
                if (av_bsf_send_packet(bsf, pk) < 0) av_packet_unref(pk);
            }
        }
    };
    std::vector<Pack> v;
    double fdur = 1.0 / 25;  // in units of the source time base
    bool wild = false;       // file without times of its own (AVI, raw stream)
    {
        In I;
        if (!I.open(src, err)) return false;
        AVStream *st = I.ic->streams[I.si];
        const AVCodecID id = st->codecpar->codec_id;
        AVRational fps = av_guess_frame_rate(I.ic, st, nullptr);
        if (fps.num <= 0 || fps.den <= 0) fps = {25, 1};
        fdur = 1.0 / av_q2d(fps) / av_q2d(st->time_base);
        const int64_t total = I.ic->pb ? avio_size(I.ic->pb) : 0;
        AVCodecContext *cc = avcodec_alloc_context3(nullptr);
        avcodec_parameters_to_context(cc, I.par());
        AVCodecParserContext *pc = av_parser_init(id);
        if (pc) pc->flags |= PARSER_FLAG_COMPLETE_FRAMES;
        int field = 0;
        while (I.next()) {
            const AVPacket *p = I.pk;
            Pack k{p->pts, p->dts, 0, '?', (p->flags & AV_PKT_FLAG_KEY) != 0};
            k.drop = p->size == 0 || (p->flags & AV_PKT_FLAG_DISCARD);
            if (pc && !k.drop) {
                uint8_t *o = nullptr;
                int os = 0;
                av_parser_parse2(pc, cc, &o, &os, p->data, p->size, p->pts, p->dts, p->pos);
                k.poc = pc->output_picture_number;
                k.type = av_get_picture_type_char((AVPictureType)pc->pict_type);
                if (pc->key_frame == 1) k.key = true;
                // two packets for the two fields of one picture belong together
                const int f = pc->picture_structure == AV_PICTURE_STRUCTURE_TOP_FIELD ? 1 : pc->picture_structure == AV_PICTURE_STRUCTURE_BOTTOM_FIELD ? 2 : 0;
                k.join = id == AV_CODEC_ID_H264 && f && field && f != field && !v.empty() && !v.back().drop;
                field = k.join ? 0 : f;
            }
            v.push_back(k);
            if (id == AV_CODEC_ID_WMV3 && !k.drop) v.back().type = wmv3_type(st->codecpar, p);
            if (total > 0 && v.size() % 512 == 0) on(0.5 * avio_tell(I.ic->pb) / total);
        }
        if (pc) av_parser_close(pc);
        avcodec_free_context(&cc);
        const bool numbered = id == AV_CODEC_ID_H264 || id == AV_CODEC_ID_HEVC || id == AV_CODEC_ID_VVC;
        const bool typed = id == AV_CODEC_ID_MPEG4 || id == AV_CODEC_ID_MPEG2VIDEO || id == AV_CODEC_ID_MPEG1VIDEO || id == AV_CODEC_ID_VC1 || id == AV_CODEC_ID_WMV3;
        // display order: s = packet numbers in the order they are shown
        std::vector<size_t> s, all;
        for (size_t i = 0; i < v.size(); i++) if (!v[i].drop && !v[i].join) all.push_back(i);
        if (all.size() < 2) { err = "no video"; return false; }
        if (numbered) {
            for (size_t a = 0; a < all.size();) {  // from one restart of the picture numbers to the next
                size_t b = a + 1;
                for (int top = v[all[a]].poc; b < all.size() && !(v[all[b]].key && v[all[b]].poc <= top); b++) top = std::max(top, v[all[b]].poc);
                const size_t n = s.size();
                s.insert(s.end(), all.begin() + a, all.begin() + b);
                std::stable_sort(s.begin() + n, s.end(), [&](size_t x, size_t y) { return v[x].poc < v[y].poc; });
                a = b;
            }
        } else if (typed) {
            size_t wait = SIZE_MAX;
            for (size_t i : all) {
                if (v[i].type == 'B') { s.push_back(i); continue; }
                if (wait != SIZE_MAX) s.push_back(wait);
                wait = i;
            }
            if (wait != SIZE_MAX) s.push_back(wait);
        } else s = all;
        const size_t n = s.size();
        // files stuck together: times start over in the middle
        const double sec = 1.0 / av_q2d(st->time_base);
        int64_t shift = 0, last = AV_NOPTS_VALUE;
        for (size_t i : all) {
            const int64_t d = v[i].dts != AV_NOPTS_VALUE ? v[i].dts : v[i].pts;
            if (d == AV_NOPTS_VALUE) continue;
            if (last != AV_NOPTS_VALUE && d + shift < last - (int64_t)(1.5 * sec)) shift = last + (int64_t)llrint(fdur) - d;
            last = d + shift;
            if (v[i].dts != AV_NOPTS_VALUE) v[i].dts += shift;
            if (v[i].pts != AV_NOPTS_VALUE) v[i].pts += shift;
        }
        std::vector<double> t(n, NAN);
        size_t known = 0, back = 0;
        double prev = -1e300;
        for (size_t j = 0; j < n; j++) {
            if (v[s[j]].pts == AV_NOPTS_VALUE) continue;
            t[j] = (double)v[s[j]].pts;
            if (t[j] <= prev) back++;
            prev = t[j];
            known++;
        }
        wild = known < n;
        if (known < n / 10 || back) {  // useless: the times in ascending order, one for every picture
            std::vector<double> d;
            for (size_t i : all) {
                const int64_t x = known == n ? v[i].pts : v[i].dts;
                if (x != AV_NOPTS_VALUE) d.push_back((double)x);
            }
            std::sort(d.begin(), d.end());
            const bool ok = d.size() == n && std::adjacent_find(d.begin(), d.end()) == d.end();
            for (size_t j = 0; j < n; j++) t[j] = ok ? d[j] : (d.empty() ? 0 : d[0]) + j * fdur;
        } else if (known < n) {  // between two known times in even steps
            size_t a = 0;
            while (std::isnan(t[a])) a++;
            for (size_t j = a; j-- > 0;) t[j] = t[j + 1] - fdur;
            for (size_t j = a + 1; j < n; j++) {
                if (!std::isnan(t[j])) { a = j; continue; }
                size_t b = j;
                while (b < n && std::isnan(t[b])) b++;
                const double step = b < n ? (t[b] - t[a]) / (b - a) : fdur;
                for (; j < b; j++) t[j] = t[a] + (j - a) * step;
                j = b - 1;
            }
        }
        // A file without display times shows its first picture at the start, the order of decoding does not delay it
        const int64_t d0 = v[all[0]].dts;
        const double lead = wild && d0 != AV_NOPTS_VALUE && t[0] - d0 < 6 * fdur ? t[0] - d0 : 0;
        const double low = std::min(0.0, t[0] - lead);  // MKV has no negative times
        const double us = av_q2d(st->time_base) * 1e6;
        // whole milliseconds as in MKV. Decoding times: the same steps in file order, far enough ahead of the display times
        std::vector<int64_t> q(n);
        for (size_t j = 0; j < n; j++) {
            q[j] = llrint((t[j] - lead - low) * us / 1000);
            if (j && q[j] <= q[j - 1]) q[j] = q[j - 1] + 1;
            v[s[j]].pts = q[j];
        }
        int64_t ahead = 0;
        for (size_t i = 0; i < n; i++) ahead = std::max(ahead, q[i] - v[all[i]].pts);
        for (size_t i = 0; i < n; i++) v[all[i]].dts = q[i] - ahead;
        count = (int64_t)n;
        moved = -low * us * 1e-6;
    }
    In I;
    if (!I.open(src, err)) return false;
    const int64_t total = I.ic->pb ? avio_size(I.ic->pb) : 0;
    AVFormatContext *oc = nullptr;
    const bool nut = out.size() > 4 && out.compare(out.size() - 4, 4, ".nut") == 0;  // for codecs MKV keeps no display times for
    if (avformat_alloc_output_context2(&oc, nullptr, nut ? "nut" : "matroska", out.c_str()) < 0) { err = "muxer"; return false; }
    AVPacket *hold = av_packet_alloc();
    auto body = [&]() -> bool {
        AVStream *os = avformat_new_stream(oc, nullptr), *is = I.ic->streams[I.si];
        if (avcodec_parameters_copy(os->codecpar, I.par()) < 0) { err = "muxer"; return false; }
        os->codecpar->codec_tag = 0;
        os->time_base = {1, 1000};
        os->sample_aspect_ratio = is->sample_aspect_ratio.num ? is->sample_aspect_ratio : is->codecpar->sample_aspect_ratio;
        os->codecpar->sample_aspect_ratio = os->sample_aspect_ratio;
        os->avg_frame_rate = is->avg_frame_rate;
        av_opt_set_int(oc, "allow_raw_vfw", 1, AV_OPT_SEARCH_CHILDREN);
        if (avio_open(&oc->pb, out.c_str(), AVIO_FLAG_WRITE) < 0) { err = "write " + out; return false; }
        oc->avoid_negative_ts = AVFMT_AVOID_NEG_TS_DISABLED;
        if (avformat_write_header(oc, nullptr) < 0) { err = "mkv header"; return false; }
        auto write = [&]() -> bool {
            if (!hold->data) return true;
            av_packet_rescale_ts(hold, {1, 1000}, os->time_base);
            const bool ok = av_write_frame(oc, hold) >= 0;
            av_packet_unref(hold);
            if (!ok) err = "mkv write";
            return ok;
        };
        size_t i = 0;
        for (; i < v.size() && I.next(); i++) {
            if (v[i].drop) continue;
            if (v[i].join) {
                const int at = hold->size;
                if (av_grow_packet(hold, I.pk->size) < 0) { err = "mkv write"; return false; }
                memcpy(hold->data + at, I.pk->data, I.pk->size);
                continue;
            }
            if (!write()) return false;
            av_packet_move_ref(hold, I.pk);
            if (av_packet_make_writable(hold) < 0) { err = "mkv write"; return false; }
            hold->stream_index = 0;
            hold->pts = v[i].pts;
            hold->dts = v[i].dts;
            hold->duration = 0;
            hold->flags = v[i].key ? AV_PKT_FLAG_KEY : 0;
            if (total > 0 && i % 512 == 0) on(0.5 + 0.5 * avio_tell(I.ic->pb) / total);
        }
        return write();
    };
    bool ok = body();
    if (oc->pb) {
        if (ok && av_write_trailer(oc) < 0) { ok = false; err = "mkv write"; }
        avio_closep(&oc->pb);
    }
    av_packet_free(&hold);
    avformat_free_context(oc);
    return ok;
}

// ---- "ssimu2": compare two finished files, every n-th picture ------------------------------------------------
static S2Pic s2_pic(const AVFrame *f) {
    const bool ten = ((AVHWFramesContext *)f->hw_frames_ctx->data)->sw_format == AV_PIX_FMT_P010;
    return {(unsigned long long)f->data[0], (unsigned long long)f->data[1], 0, f->linesize[0], f->linesize[1], ten};
}
static bool compare(const std::string &src, const std::string &out, int every, int64_t frames, int repeat, std::vector<double> &v, double &ms, std::string &err) {
    cuCtxPushCurrent(g_ctx);
    struct Pop { ~Pop() { cuCtxPopCurrent(nullptr); } } pop;
    Decoder A, B;
    if (!A.open(src, g_hw, 0, err) || !B.open(out, g_hw, 0, err)) return false;
    Ssimu2::Lease s;
    double t = 0, sum = 0;
    int64_t runs = 0;
    for (int64_t k = 0; k < frames && A.next(t, err) && B.next(t, err); k++) {
        if (k % every) continue;
        if (A.fr->format != AV_PIX_FMT_CUDA || B.fr->format != AV_PIX_FMT_CUDA || A.fr->width != B.fr->width || A.fr->height != B.fr->height) { err = "pictures differ in size or were not decoded on the card"; return false; }
        CK(cuStreamSynchronize(((AVCUDADeviceContext *)((AVHWDeviceContext *)g_hw->data)->hwctx)->stream));
        if (!s.s && !s.get(A.fr->width, A.fr->height, err)) return false;
        double x = 0;
        const double t0 = now_ms();
        for (int n = 0; n < repeat; n++, runs++) if (!s.s->run(s2_pic(A.fr), s2_pic(B.fr), A.fr->colorspace, A.fr->color_range == AVCOL_RANGE_JPEG, nullptr, x, err)) return false;
        sum += now_ms() - t0;
        v.push_back(x);
    }
    ms = runs ? sum / runs : 0;
    return err.empty();
}

// ---- "motion": how much moves in this video? A few short looks, before the pieces start ----------------------
// at = times to look at (from the key frame before), frames = pictures each. Gives calm_bonus() of every picture
static bool motion(const Job &J, const std::vector<double> &at, int frames, std::vector<double> &v, std::string &err) {
    cuCtxPushCurrent(g_ctx);
    struct Close {
        VmafContext *vm = nullptr;
        ~Close() { if (vm) vmaf_close(vm); cuCtxPopCurrent(nullptr); }
    } c;
    Decoder D;
    if (!D.open(J.src, g_hw, J.sw_threads, err)) return false;
    D.lace = J.lace;
    VmafCudaState *vcs = nullptr;
    CUfunction to8 = nullptr;
    int W = 0, H = 0;
    unsigned n = 0;
    std::vector<bool> good;  // has a neighbour on both sides
    std::vector<uint8_t> host;
    const auto dec = ((AVCUDADeviceContext *)((AVHWDeviceContext *)g_hw->data)->hwctx)->stream;
    for (double t0 : at) {
        double t = 0;
        if (!D.seek(t0, err)) return false;
        for (int k = 0, skip = 0; k < frames; k++) {
            if (!D.next(t, err)) { if (!err.empty()) return false; break; }
            if (k == 0 && t < t0 - J.fdur && skip++ < 1800) { k--; continue; }  // no key frame near: the range starts in the middle of a long group
            AVFrame *f = D.fr;
            const bool cuda = f->format == AV_PIX_FMT_CUDA;
            const AVPixFmtDescriptor *d = av_pix_fmt_desc_get(cuda ? ((AVHWFramesContext *)f->hw_frames_ctx->data)->sw_format : (AVPixelFormat)f->format);
            if (!d || (d->flags & (AV_PIX_FMT_FLAG_RGB | AV_PIX_FMT_FLAG_PAL | AV_PIX_FMT_FLAG_BE))) { err = "unsupported pixel format"; return false; }
            const int bits = d->comp[0].depth, up = d->comp[0].shift;
            if (!c.vm) {
                W = f->width / 2 * 2; H = f->height / 2 * 2;
                VmafConfiguration vc = {};
                vc.log_level = VMAF_LOG_LEVEL_NONE;
                vc.n_subsample = 1;
                if (vmaf_init(&c.vm, vc)) { c.vm = nullptr; err = "vmaf_init"; return false; }
                VmafCudaConfiguration cc = {g_ctx};
                if (vmaf_cuda_state_init(&vcs, cc) || vmaf_cuda_import_state(c.vm, vcs)) { err = "vmaf cuda state"; return false; }
                VmafCudaPictureConfiguration pc = {};
                pc.pic_params.w = W;
                pc.pic_params.h = H;
                pc.pic_params.bpc = 8;
                pc.pic_params.pix_fmt = VMAF_PIX_FMT_YUV420P;
                pc.pic_prealloc_method = VMAF_CUDA_PICTURE_PREALLOCATION_METHOD_DEVICE;
                if (vmaf_cuda_preallocate_pictures(c.vm, pc) < 0) { err = "vmaf prealloc"; return false; }
                if (vmaf_use_feature(c.vm, "motion_cuda", nullptr)) { err = "vmaf motion"; return false; }
                if (!own_kernel(to8, "luma8", err)) return false;
            } else if (f->width / 2 * 2 != W || f->height / 2 * 2 != H) { err = "size changes"; return false; }
            VmafPicture r, x;
            if (vmaf_cuda_fetch_preallocated_picture(c.vm, &r) || vmaf_cuda_fetch_preallocated_picture(c.vm, &x)) { err = "vmaf picture"; return false; }
            CUstream s = vmaf_cuda_picture_get_stream(&r);
            if (cuda && bits > 8) {
                CK(cuStreamSynchronize(dec));
                unsigned long long from = (unsigned long long)f->data[0], to = (unsigned long long)r.data[0];
                int fp = f->linesize[0], tp = (int)r.stride[0];
                void *arg[] = {&from, &fp, &to, &tp, &W, &H};
                CK(cuLaunchKernel(to8, ((W + 3) / 4 + 31) / 32, (H + 7) / 8, 1, 32, 8, 1, 0, s, arg, nullptr));
            } else {
                CUDA_MEMCPY2D m = {};
                if (cuda) {
                    CK(cuStreamSynchronize(dec));
                    m.srcMemoryType = CU_MEMORYTYPE_DEVICE;
                    m.srcDevice = (CUdeviceptr)f->data[0];
                    m.srcPitch = f->linesize[0];
                } else {
                    host.resize((size_t)W * H);
                    const int step = d->comp[0].step;
                    for (int y = 0; y < H; y++) {
                        const uint8_t *q = f->data[0] + (ptrdiff_t)y * f->linesize[0] + d->comp[0].offset;
                        uint8_t *o = host.data() + (size_t)y * W;
                        if (bits > 8) for (int i = 0; i < W; i++) o[i] = (uint8_t)(*(const uint16_t *)(q + (ptrdiff_t)i * step) >> up >> (bits - 8));
                        else if (step == 1) memcpy(o, q, W);
                        else for (int i = 0; i < W; i++) o[i] = q[(ptrdiff_t)i * step];
                    }
                    m.srcMemoryType = CU_MEMORYTYPE_HOST;
                    m.srcHost = host.data();
                    m.srcPitch = W;
                }
                m.dstMemoryType = CU_MEMORYTYPE_DEVICE;
                m.dstDevice = (CUdeviceptr)r.data[0];
                m.dstPitch = r.stride[0];
                m.WidthInBytes = W;
                m.Height = H;
                CK(cuMemcpy2DAsync(&m, s));
            }
            CK(cuStreamSynchronize(s));  // the decoder may reuse its picture
            if (vmaf_read_pictures(c.vm, &r, &x, n++)) { err = "vmaf_read_pictures"; return false; }
            good.push_back(k > 0);
        }
        if (!good.empty()) good.back() = false;
    }
    if (!n) { err = "no pictures"; return false; }
    if (vmaf_read_pictures(c.vm, nullptr, nullptr, 0)) { err = "vmaf flush"; return false; }
    for (unsigned k = 0; k < n; k++) {
        double m = 0;
        if (good[k] && vmaf_feature_score_at_index(c.vm, MOTION, &m, k) == 0) v.push_back(J.calm_bonus(m / J.fdur / 60));
    }
    return true;
}

static void handle(std::string line) {
    Json j;
    if (!parse_json(line, j)) { reply("{\"ok\":false,\"error\":\"bad json\"}"); return; }
    Job J;
    J.id = (int)j.n("id");
    std::string op = j.s("op", "encode");
    if (op == "ping") { reply("{\"id\":" + std::to_string(J.id) + ",\"ok\":true}"); return; }
    J.src = j.s("src");
    J.out = j.s("out");
    if (op == "stop") {
        std::lock_guard<std::mutex> g(g_stop_m);
        g_stop.insert(J.id);
        g_stops = (int)g_stop.size();
        return;  // the piece itself answers
    }
    if (op == "know") {  // look at a file the first piece of which comes soon
        AVFormatContext *ic = nullptr;
        const bool ok = avformat_open_input(&ic, J.src.c_str(), nullptr, nullptr) >= 0 && stream_info(ic, J.src);
        avformat_close_input(&ic);
        reply("{\"id\":" + std::to_string(J.id) + ",\"ok\":" + (ok ? "true" : "false") + "}");
        return;
    }
    if (op == "clean") {
        std::string err;
        int64_t n = 0;
        double moved = 0;
        const std::string id = "{\"id\":" + std::to_string(J.id);
        const bool ok = clean(J.src, J.out, [&](double f) { reply(id + ",\"progress\":" + std::to_string(f) + "}"); }, n, moved, err);
        reply(ok ? id + ",\"ok\":true,\"frames\":" + std::to_string(n) + ",\"moved\":" + std::to_string(moved) + "}" : id + ",\"ok\":false,\"error\":\"" + esc(err) + "\"}");
        return;
    }
    if (op == "ssimu2") {
        std::string err, r = "{\"id\":" + std::to_string(J.id);
        std::vector<double> v;
        double ms = 0;
        char buf[40];
        if (!compare(J.src, J.out, std::max(1, (int)j.n("every", 1)), (int64_t)j.n("frames", 1e12), std::max(1, (int)j.n("repeat", 1)), v, ms, err)) { reply(r + ",\"ok\":false,\"error\":\"" + esc(err) + "\"}"); return; }
        snprintf(buf, sizeof buf, ",\"ok\":true,\"ms\":%.4f,\"scores\":[", ms);
        r += buf;
        for (size_t k = 0; k < v.size(); k++) { snprintf(buf, sizeof buf, "%s%.4f", k ? "," : "", v[k]); r += buf; }
        reply(r + "]}");
        return;
    }
    if (op == "motion") {
        J.fdur = std::max(j.n("fdur"), 0.001);
        J.sw_threads = (int)j.n("sw_threads", 0);
        J.lace = j.b("lace", false);
        J.calm = std::max(j.n("calm", 4), 0.0);
        J.calm_mid = std::max(0.1, j.n("calm_mid", J.calm_mid));
        J.calm_max = std::max(0.0, j.n("calm_max", J.calm_max));
        std::vector<double> at, v;
        const std::string p = j.s("at");
        for (const char *c = p.c_str(); *c;) { char *e = nullptr; const double t = strtod(c, &e); if (e == c) break; at.push_back(t); c = e; }
        std::string err, r = "{\"id\":" + std::to_string(J.id);
        if (!motion(J, at, std::max(3, (int)j.n("frames", 16)), v, err)) { reply(r + ",\"ok\":false,\"error\":\"" + esc(err) + "\"}"); return; }
        r += ",\"ok\":true,\"bonus\":[";
        char b[32];
        for (size_t k = 0; k < v.size(); k++) { snprintf(b, sizeof b, "%s%.3f", k ? "," : "", v[k]); r += b; }
        reply(r + "]}");
        return;
    }
    J.model = j.s("model", "vmaf_v0.6.1");
    J.codec = j.s("codec", "av1");
    J.frames = (int64_t)j.n("frames");
    J.ta = j.n("ta");
    J.fdur = j.n("fdur");
    J.ss = j.n("ss", -1);
    J.t0 = j.n("t0", 0);
    J.eo.preset = (int)j.n("preset", 2);
    J.eo.b3 = j.b("b3", false);
    J.eo.cq = j.n("cq", 38);
    J.eo.lookahead = (int)j.n("lookahead", 32);
    J.eo.la_level = (int)j.n("la_level", -1);
    J.eo.saq = j.b("spatial_aq", true);
    J.eo.taq = j.b("temporal_aq", true);
    J.eo.aq_strength = (int)j.n("aq_strength", 8);
    J.eo.ten_bit = j.b("ten_bit", false);
    J.out_w = (int)j.n("w", 0);
    J.out_h = (int)j.n("h", 0);
    if (sscanf(j.s("crop").c_str(), "%d:%d:%d:%d", &J.crop[0], &J.crop[1], &J.crop[2], &J.crop[3]) != 4) J.crop[2] = J.crop[3] = 0;
    {   // distances between the pictures in microseconds; the first one is at ta
        const std::string p = j.s("pts");
        if (!p.empty()) {
            long long sum = 0;
            J.want.push_back(J.ta);
            for (const char *c = p.c_str(); *c;) {
                char *e = nullptr;
                sum += strtoll(c, &e, 10);
                if (e == c) break;
                J.want.push_back(J.ta + sum * 1e-6);
                for (c = e; *c == ' ';) c++;
            }
            if ((int64_t)J.want.size() != J.frames) J.want.clear();
        }
    }
    J.sw_threads = (int)j.n("sw_threads", 0);
    J.lace = j.b("lace", false);
    J.level = (int)j.n("level", 0);
    J.split = (int)j.n("split", 0);
    J.slots = (int)j.n("slots", 0);
    J.rank = (int64_t)j.n("rank", 0);
    J.depth = std::clamp((int)j.n("depth", 14), 4, 32);
    J.spare = std::clamp((int)j.n("spare", 14), 4, 32);
    J.tier = (int)j.n("tier", 0);
    J.eo.maxrate = (int64_t)j.n("maxrate", 1e9);
    J.progress = (int64_t)j.n("progress", 0);
    J.target = j.n("target", 0);
    J.cq_min = j.n("cq_min", 20);
    J.cq_max = j.n("cq_max", 50);
    J.slope = j.n("slope", 0.9);
    J.win_slow = j.n("win_slow", 40);
    J.win_fast = j.n("win_fast", 12);
    J.dip = j.n("dip", 1.5);
    J.gain = j.n("gain", 0.35);
    J.carry = j.n("carry", 0);
    J.back = std::clamp(j.n("back", 0), 0.0, 5.0);
    J.delay = (int)j.n("delay", 0);
    J.ease = std::clamp(j.n("ease", 0), 0.0, 5.0);
    J.cap = j.n("cap", 99);
    J.wait = std::clamp((int)j.n("wait", 6), 3, 16);
    J.s2 = J.target > 0 ? (int)j.n("s2", 0) : 0;
    J.s2_goal = j.n("s2_goal", J.s2_goal);
    J.s2_step = std::max(0.1, j.n("s2_step", J.s2_step));
    J.calm = J.target > 0 && J.s2 == 0 && j.n("cv", 0) <= 0 ? std::max(j.n("calm", 0), 0.0) : 0;
    J.calm_mid = std::max(0.1, j.n("calm_mid", J.calm_mid));
    J.calm_max = std::max(0.0, j.n("calm_max", J.calm_max));
    J.calm_off = j.n("calm_off", 0);
    J.calm_top = j.n("calm_top", J.calm_top);
    if (J.target > 0 && j.n("cv", 0) > 0) {
        J.cv = true;
        J.s2 = (int)j.n("cv", 0);
        J.s2_goal = j.n("cv_goal", 9.5);
        J.s2_step = std::max(0.001, j.n("cv_step", 0.04));
        J.cv_ppd = std::clamp(j.n("cv_ppd", J.cv_ppd), 10.0, 200.0);
    }
    J.again = (int)j.n("again", 0);
    Film &F = J.film;
    F.nr = std::clamp((int)j.n("film", 0), 0, 63);
    F.level = std::clamp(j.n("film_level", F.level), 8.0, 245.0);
    F.group = j.n("film_group", F.group) > 15 ? 31 : 15;
    F.steer = F.on() ? std::clamp((int)j.n("film_steer", 0), 0, 2) : 0;
    F.steep = std::clamp(j.n("film_steep", F.steep), 0.005, 0.1);
    F.limit = std::max(0.0, j.n("film_limit", 0));
    F.benefit = std::max(0.0, j.n("film_benefit", 0));
    F.off = std::max(0.0, j.n("film_off", 0));
    F.note = F.on() && j.n("film_note", 0) > 0;
    F.save = F.note ? j.s("film_save") : "";
    F.map = F.on() ? j.s("film_map") : "";
    F.filter = F.on() && j.n("film_filter", 0) > 0;
    {
        const std::string p = j.s("plan");
        for (const char *c = p.c_str(); *c;) {
            long long k = 0; double q = 0; int len = 0;
            if (sscanf(c, "%lld:%lf%n", &k, &q, &len) != 2) break;
            J.plan[k] = q;
            c += len;
            while (*c == ' ') c++;
        }
    }
    std::string err;
    slot_want({J.rank, J.id}, true);
    bool ok = J.frames > 0 && run_job(J, err);
    while (!ok) {
        if (err == CARD_DIFFERS && J.sw_threads == 0) J.sw_threads = 4;  // then the CPU decodes
        else if (err == START_OVER) { J.again--; J.restarts++; }
        else break;
        J.scores.clear();
        J.cqs.clear();
        J.bytes = J.written = J.missing = 0;
        J.cq_sum = 0;
        J.real.clear();
        err.clear();
        ok = run_job(J, err);
    }
    slot_want({J.rank, J.id}, false);  // failed before it had one
    if (g_stops) {
        std::lock_guard<std::mutex> g(g_stop_m);
        g_stop.erase(J.id);
        g_stops = (int)g_stop.size();
    }
    std::string r = "{\"id\":" + std::to_string(J.id);
    if (!ok) {
        r += ",\"ok\":false,\"error\":\"" + esc(err.empty() ? "invalid request" : err) + "\"}";
        reply(r);
        return;
    }
    char buf[64];
    r += ",\"ok\":true,\"bytes\":" + std::to_string(J.bytes) + ",\"frames\":" + std::to_string(J.written);
    snprintf(buf, sizeof buf, ",\"open_ms\":%.1f,\"total_ms\":%.1f", J.t_open, J.t_total);
    r += buf;
    snprintf(buf, sizeof buf, ",\"cq_mean\":%.3f", J.cq_sum / J.frames);
    r += buf;
    r += ",\"cqs\":\"" + J.cqs + "\"";
    if (J.s2 > 0) { snprintf(buf, sizeof buf, J.cv ? ",\"cvvdp\":%.4f" : ",\"ssimu2\":%.3f", J.s2_mean); r += buf; }
    if (J.restarts) r += ",\"restarts\":" + std::to_string(J.restarts);
    if (J.missing) r += ",\"missing\":" + std::to_string(J.missing);
    auto list = [&](const char *name, const std::vector<double> &v) {
        r += name;
        for (size_t k = 0; k < v.size(); k++) {
            if (std::isnan(v[k])) r += "null";
            else { snprintf(buf, sizeof buf, "%.6f", v[k]); r += buf; }
            if (k + 1 < v.size()) r += ",";
        }
    };
    if (J.calm > 0) { list(",\"real\":[", J.real); r += "]"; }
    list(",\"scores\":[", J.scores);
    r += "]}";
    reply(r);
}

static LONG WINAPI crash_filter(EXCEPTION_POINTERS *e) {
    void *a = e->ExceptionRecord->ExceptionAddress;
    HMODULE m = nullptr;
    char name[MAX_PATH] = "?";
    GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCSTR)a, &m);
    if (m) GetModuleFileNameA(m, name, MAX_PATH);
    fprintf(stderr, "[g2pnv] crash 0x%08lx at %p module %s rva 0x%llx\n", e->ExceptionRecord->ExceptionCode, a, name,
            (unsigned long long)((char *)a - (char *)m));
    fflush(stderr);
    return EXCEPTION_EXECUTE_HANDLER;
}

int main(int argc, char **argv) {
    SetUnhandledExceptionFilter(crash_filter);
    av_log_set_level(AV_LOG_QUIET);
    // NVENC entry points from the driver
    HMODULE lib = LoadLibraryA("nvEncodeAPI64.dll");
    if (!lib) { reply("{\"ready\":false,\"error\":\"nvEncodeAPI64.dll not found\"}"); return 1; }
    typedef NVENCSTATUS(NVENCAPI * Create)(NV_ENCODE_API_FUNCTION_LIST *);
    typedef NVENCSTATUS(NVENCAPI * MaxVer)(uint32_t *);
    auto create = (Create)GetProcAddress(lib, "NvEncodeAPICreateInstance");
    auto maxver = (MaxVer)GetProcAddress(lib, "NvEncodeAPIGetMaxSupportedVersion");
    uint32_t mv = 0;
    if (!create || !maxver || maxver(&mv) != NV_ENC_SUCCESS) { reply("{\"ready\":false,\"error\":\"NVENC API missing\"}"); return 1; }
    if (((mv >> 4) << 8 | (mv & 0xf)) < (NVENCAPI_MAJOR_VERSION << 8 | NVENCAPI_MINOR_VERSION)) {
        reply("{\"ready\":false,\"error\":\"driver too old for NVENC API 13.1\"}");
        return 1;
    }
    if (create(&nv) != NV_ENC_SUCCESS) { reply("{\"ready\":false,\"error\":\"NvEncodeAPICreateInstance\"}"); return 1; }
    if (av_hwdevice_ctx_create(&g_hw, AV_HWDEVICE_TYPE_CUDA, nullptr, nullptr, AV_CUDA_USE_PRIMARY_CONTEXT) < 0) {
        reply("{\"ready\":false,\"error\":\"CUDA device\"}");
        return 1;
    }
    g_ctx = ((AVCUDADeviceContext *)((AVHWDeviceContext *)g_hw->data)->hwctx)->cuda_ctx;
    if (cuInit(0) != CUDA_SUCCESS) { reply("{\"ready\":false,\"error\":\"cuInit\"}"); return 1; }
    reply("{\"ready\":true,\"b3\":true,\"multi\":true,\"turbo\":true,\"prep\":true,\"slots\":true,\"clean\":true,\"stop\":true,\"ssimu2\":true,\"cvvdp\":true,\"motion\":true,\"film\":true,\"codecs\":\"av1 hevc h264\",\"nvenc_api\":\"" + std::to_string(mv >> 4) + "." + std::to_string(mv & 0xf) + "\"}");
    // one-shot mode for tests: g2pnv.exe once "<json>"
    if (argc >= 3 && std::string(argv[1]) == "once") { handle(argv[2]); return 0; }
    // one thread per request; not collected, because a long list means thousands of them
    std::mutex wm;
    std::condition_variable wcv;
    int busy = 0;
    auto start = [&](std::function<void()> f) {
        { std::lock_guard<std::mutex> g(wm); busy++; }
        std::thread([&, f] {
            f();
            std::lock_guard<std::mutex> g(wm);
            if (--busy == 0) wcv.notify_all();
        }).detach();
    };
    auto settle = [&] { std::unique_lock<std::mutex> g(wm); wcv.wait(g, [&] { return busy == 0; }); };
    bool quit = false;
    std::string line;
    char buf[1 << 16];
    while (fgets(buf, sizeof buf, stdin)) {
        line = buf;
        while (!line.empty() && line.back() != '\n' && fgets(buf, sizeof buf, stdin)) line += buf;  // long picture lists
        while (!line.empty() && (line.back() == '\n' || line.back() == '\r')) line.pop_back();
        if (line.empty()) continue;
        if ((quit = line == "quit")) break;
        if (line.rfind("shift ", 0) == 0) {  // "shift <film> <levels> [average benefit]", at once and in the order they come
            int nr = 0;
            double levels = 0, all = 0;
            if (sscanf(line.c_str() + 6, "%d %lf %lf", &nr, &levels, &all) >= 2 && nr > 0 && nr < 64) { g_shift[nr] = levels; g_benefit[nr] = all; }
            continue;
        }
        if (line == "release") start(slot_release);
        else start([line] { handle(line); });
    }
    if (!quit) TerminateProcess(GetCurrentProcess(), 1);  // GPU2Pass is gone: nobody needs the running pieces
    settle();
    for (size_t k = g_slot_free.size(); k > 0; k--) start(slot_release);
    settle();
    return 0;
}
