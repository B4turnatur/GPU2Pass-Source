// GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// Where in the picture the data goes. The first, fast encode of a piece notes for every field of 64x64 pixels how many bits it takes and how much of
// the visible error (CVVDP) lies in it. The second encode then gets a map: coarser where many bits hide hardly any error, finer where few bits hide
// a lot. The same idea as Film::benefit, which does it over time.
#pragma once
#include <filesystem>
#include <fstream>

struct Fields {
    static constexpr double STRENGTH = 6, MOST = 24;  // levels per unit of ln(bits per error), and at most so many
    static constexpr int REACH = 10;                   // averaged over so many pictures before and after
    size_t n = 0, frames = 0;
    std::vector<float> bits, error;  // per picture and field
    std::vector<char> scored;        // not every picture has a score
    void open(size_t fields, size_t pictures) {
        n = fields;
        frames = pictures;
        bits.assign(n * frames, 0);
        error.assign(n * frames, 0);
        scored.assign(frames, 0);
    }
    void cost(size_t k, const NV_ENC_OUTPUT_STATS_BLOCK *b) { for (size_t i = 0; i < n; i++) bits[k * n + i] = (float)b[i].bitcount; }
    void seen(size_t k, const std::vector<float> &e) {
        std::copy(e.begin(), e.begin() + n, error.begin() + k * n);
        scored[k] = 1;
    }
    // Levels to add, per picture and field. Every picture keeps its own average, so the map only moves data within a picture
    std::vector<int8_t> map(int gap) const {
        std::vector<int8_t> m(n * frames, 0);
        const auto first = std::find(scored.begin(), scored.end(), 1) - scored.begin();
        if ((size_t)first == frames) return m;
        const auto last = scored.rend() - std::find(scored.rbegin(), scored.rend(), 1) - 1;
        const int reach = std::max(REACH, 2 * gap);
        std::vector<double> B(n), E(n), x(n);
        for (size_t k = 0; k < frames; k++) {
            std::fill(B.begin(), B.end(), 0);
            std::fill(E.begin(), E.end(), 0);
            double wb = 0, we = 0;
            for (int d = -reach; d <= reach; d++) {
                const int64_t t = (int64_t)k + d;
                if (t < 0 || t >= (int64_t)frames) continue;
                const double w = reach + 1 - std::abs(d);
                const float *b = &bits[t * n];
                for (size_t i = 0; i < n; i++) B[i] += w * b[i];
                wb += w;
                const size_t s = std::clamp<int64_t>(t, first, last);  // there are no scores at the ends: the nearest one counts
                if (!scored[s]) continue;
                const float *e = &error[s * n];
                for (size_t i = 0; i < n; i++) E[i] += w * e[i];
                we += w;
            }
            if (we <= 0) continue;
            double flat = 0, sum = 0, all = 0;
            for (size_t i = 0; i < n; i++) { B[i] /= wb; E[i] /= we; flat += E[i] / n; }
            if (flat < 1e-12) continue;  // nothing to see here
            for (size_t i = 0; i < n; i++) {
                x[i] = log(B[i] + 8) - log(E[i] + 0.02 * flat);
                const double w = sqrt(B[i] * E[i]);
                sum += w * x[i];
                all += w;
            }
            if (all <= 0) continue;
            for (size_t i = 0; i < n; i++) m[k * n + i] = (int8_t)lrint(std::clamp(STRENGTH * (x[i] - sum / all), -MOST, MOST));
        }
        return m;
    }
    static bool save(const std::string &path, const std::vector<int8_t> &m) {
        std::ofstream f(std::filesystem::u8path(path), std::ios::binary);
        f.write((const char *)m.data(), m.size());
        f.close();
        return f.good();
    }
    static bool load(const std::string &path, std::vector<int8_t> &m, size_t size) {
        std::ifstream f(std::filesystem::u8path(path), std::ios::binary);
        m.resize(size);
        f.read((char *)m.data(), size);
        return f.gcount() == (std::streamsize)size && f.peek() == EOF;
    }
};
