// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
/* CarlifeSampler: captures periodic self-contained H.264 keyframes (SPS + PPS +
 * IDR) from the CarLife FIFO stream into a bounded Annex-B file in /run so
 * collect-logs.sh can bundle full-resolution (1920x720) frames for offline
 * crop analysis without touching the carlife process or HMI.
 *
 * Captures once per boot (O_CREAT | O_EXCL: never overwrites an existing
 * sample file), up to 5 minutes / 60 keyframes / 10 MB, at most one keyframe
 * every 5 seconds. Each written frame is immediately valid Annex-B H.264. */
#ifndef WOC_CARLIFE_SAMPLER_H
#define WOC_CARLIFE_SAMPLER_H

#include <stddef.h>
#include <stdint.h>
#include <string>
#include <vector>

#include "nal_reader.h"

namespace woc {

class CarlifeSampler {
public:
    static const int64_t kDefaultIntervalMs = 5000;
    static const int64_t kDefaultDurationMs = 5 * 60 * 1000;
    static const unsigned kDefaultMaxFrames = 60;
    static const size_t kDefaultMaxBytes = 10u * 1024u * 1024u;

    explicit CarlifeSampler(const std::string &path = "",
                            int64_t interval_ms = kDefaultIntervalMs,
                            int64_t duration_ms = kDefaultDurationMs,
                            unsigned max_frames = kDefaultMaxFrames,
                            size_t max_bytes = kDefaultMaxBytes);
    ~CarlifeSampler();

    CarlifeSampler(const CarlifeSampler &) = delete;
    CarlifeSampler &operator=(const CarlifeSampler &) = delete;

    void push(const uint8_t *data, size_t len, int64_t now_ms);

    bool done() const { return done_; }
    unsigned frames() const { return frames_; }
    size_t bytes() const { return bytes_; }

private:
    void on_au(const AccessUnit &au, int64_t now_ms);
    bool write_all(const uint8_t *data, size_t len);
    void finish(const char *why);

    std::string path_;
    int64_t interval_ms_;
    int64_t duration_ms_;
    unsigned max_frames_;
    size_t max_bytes_;

    NalReader reader_;
    std::vector<uint8_t> sps_;
    std::vector<uint8_t> pps_;

    int fd_ = -1;
    bool done_ = true;
    int64_t first_ms_ = -1;
    int64_t last_ms_ = -1;
    unsigned frames_ = 0;
    size_t bytes_ = 0;
};

}  // namespace woc

#endif
