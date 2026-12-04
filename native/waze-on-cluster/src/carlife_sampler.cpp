// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
#include "carlife_sampler.h"

#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include "log.h"

namespace woc {

namespace {

/* Finds the next 4-byte Annex-B start code (00 00 00 01) produced by NalReader. */
size_t find_sc4(const uint8_t *data, size_t size, size_t from)
{
    for (size_t i = from; i + 4 <= size; ++i) {
        if (data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 0 && data[i + 3] == 1)
            return i;
    }
    return size;
}

}  // namespace

CarlifeSampler::CarlifeSampler(const std::string &path, int64_t interval_ms, int64_t duration_ms,
                               unsigned max_frames, size_t max_bytes)
    : path_(path),
      interval_ms_(interval_ms),
      duration_ms_(duration_ms),
      max_frames_(max_frames),
      max_bytes_(max_bytes),
      done_(path.empty() || max_frames == 0 || max_bytes == 0)
{
}

CarlifeSampler::~CarlifeSampler()
{
    if (fd_ >= 0) {
        close(fd_);
        fd_ = -1;
    }
}

void CarlifeSampler::push(const uint8_t *data, size_t len, int64_t now_ms)
{
    if (done_ || !data || len == 0)
        return;
    reader_.push(data, len, false, [this, now_ms](const AccessUnit &au) { on_au(au, now_ms); });
}

void CarlifeSampler::on_au(const AccessUnit &au, int64_t now_ms)
{
    if (done_ || !au.data || au.size == 0)
        return;

    bool has_sps = false;
    bool has_pps = false;
    size_t pos = find_sc4(au.data, au.size, 0);
    while (pos < au.size) {
        const size_t nal_start = pos + 4;
        const size_t next = find_sc4(au.data, au.size, nal_start);
        if (nal_start < next) {
            const uint8_t ntype = au.data[nal_start] & 0x1fu;
            const size_t seg_len = next - pos;
            if (ntype == 7 && seg_len <= 1024) {
                sps_.assign(au.data + pos, au.data + next);
                has_sps = true;
            } else if (ntype == 8 && seg_len <= 1024) {
                pps_.assign(au.data + pos, au.data + next);
                has_pps = true;
            }
        }
        pos = next;
    }

    if (!au.idr)
        return;

    if (first_ms_ >= 0) {
        if (now_ms - first_ms_ >= duration_ms_) {
            finish("5 min elapsed");
            return;
        }
        if (last_ms_ >= 0 && now_ms - last_ms_ < interval_ms_)
            return;
    }

    const bool prepend_sps = !has_sps && !sps_.empty();
    const bool prepend_pps = !has_pps && !pps_.empty();
    const size_t need = (prepend_sps ? sps_.size() : 0) + (prepend_pps ? pps_.size() : 0) + au.size;
    if (bytes_ + need > max_bytes_) {
        if (frames_ > 0) {
            finish("size cap");
        } else {
            log_warn("carlife-sampler: single keyframe (%zu B) exceeds cap (%zu B)", need, max_bytes_);
            finish("frame too large");
        }
        return;
    }

    if (fd_ < 0) {
        fd_ = open(path_.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
        if (fd_ < 0) {
            if (errno != EEXIST)
                log_warn("carlife-sampler: open %s failed: %s", path_.c_str(), std::strerror(errno));
            done_ = true;
            return;
        }
        (void)fchmod(fd_, 0644);
        first_ms_ = now_ms;
        log_info("carlife-sampler: recording keyframes to %s (%lld s, every %lld s, max %u frames / %zu MB)",
                 path_.c_str(), (long long)(duration_ms_ / 1000), (long long)(interval_ms_ / 1000),
                 max_frames_, max_bytes_ / (1024u * 1024u));
    }

    bool ok = true;
    if (ok && prepend_sps)
        ok = write_all(sps_.data(), sps_.size());
    if (ok && prepend_pps)
        ok = write_all(pps_.data(), pps_.size());
    if (ok)
        ok = write_all(au.data, au.size);
    if (!ok) {
        log_warn("carlife-sampler: write %s failed: %s", path_.c_str(), std::strerror(errno));
        finish("write error");
        return;
    }

    bytes_ += need;
    frames_++;
    last_ms_ = now_ms;

    if (frames_ >= max_frames_)
        finish("frame cap");
    else if (bytes_ >= max_bytes_)
        finish("size cap");
}

bool CarlifeSampler::write_all(const uint8_t *data, size_t len)
{
    size_t off = 0;
    while (off < len) {
        const ssize_t w = write(fd_, data + off, len - off);
        if (w > 0) {
            off += (size_t)w;
        } else if (w < 0 && errno == EINTR) {
            continue;
        } else {
            return false;
        }
    }
    return true;
}

void CarlifeSampler::finish(const char *why)
{
    if (fd_ >= 0) {
        close(fd_);
        fd_ = -1;
        log_info("carlife-sampler: finished (%s): %u frames, %zu KB -> %s",
                 why, frames_, (bytes_ + 1023u) / 1024u, path_.c_str());
    }
    done_ = true;
    reader_.reset();
    sps_.clear();
    pps_.clear();
}

}  // namespace woc
