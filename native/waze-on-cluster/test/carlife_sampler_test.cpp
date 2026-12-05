// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
/* Unit tests for CarlifeSampler: periodic self-contained keyframe capture,
 * SPS/PPS prepending, interval throttling, duration/frame/size caps, 0644 mode
 * under restrictive umask, and O_EXCL non-overwrite behavior. */
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

#include "carlife_sampler.h"
#include "nal_reader.h"

using woc::AccessUnit;
using woc::CarlifeSampler;
using woc::NalReader;

static int failures = 0;

static void ok(const char *name, bool cond)
{
    std::printf("%-4s %s\n", cond ? "ok" : "FAIL", name);
    if (!cond) failures++;
}

static std::vector<uint8_t> nal_pkt(uint8_t header, const std::vector<uint8_t> &body)
{
    std::vector<uint8_t> v = {0, 0, 0, 1, header};
    v.insert(v.end(), body.begin(), body.end());
    return v;
}

static std::vector<uint8_t> join(std::initializer_list<std::vector<uint8_t>> parts)
{
    std::vector<uint8_t> out;
    for (const auto &p : parts)
        out.insert(out.end(), p.begin(), p.end());
    return out;
}

static std::vector<uint8_t> read_file(const std::string &path)
{
    FILE *f = std::fopen(path.c_str(), "rb");
    if (!f) return {};
    std::vector<uint8_t> out;
    uint8_t buf[4096];
    size_t n = 0;
    while ((n = std::fread(buf, 1, sizeof buf, f)) > 0)
        out.insert(out.end(), buf, buf + n);
    std::fclose(f);
    return out;
}

int main()
{
    char dir[] = "/tmp/woc-carlife-sampler-XXXXXX";
    if (!mkdtemp(dir)) {
        ok("mkdtemp", false);
        return 1;
    }

    /* Minimal valid Annex-B NALs:
     * SPS (type 7), PPS (type 8), IDR slice (type 5, first_mb=0 -> 0x88),
     * P-slice (type 1, first_mb=0 -> 0x9a), AUD (type 9). */
    const auto sps = nal_pkt(0x67, {0x42, 0xe0, 0x1f});
    const auto pps = nal_pkt(0x68, {0xce, 0x3c, 0x80});
    const auto idr1 = nal_pkt(0x65, {0x88, 0x84, 0x01, 0x02});
    const auto idr2 = nal_pkt(0x65, {0x88, 0x84, 0x03, 0x04});
    const auto pfrm = nal_pkt(0x41, {0x9a, 0x01, 0x02});
    const auto aud = nal_pkt(0x09, {0xf0});

    /* 1. Disabled when path is empty */
    {
        CarlifeSampler s("");
        ok("empty path disables sampler", s.done() && s.frames() == 0);
    }

    /* 2. Captures first IDR with SPS/PPS, skips P-frames and <5s IDRs,
     *    prepends cached SPS/PPS on bare IDR after >=5s, enforces 0644 mode,
     *    and stops at duration cap. */
    const std::string sample1 = std::string(dir) + "/s1.h264";
    {
        const mode_t old_mask = umask(0077);
        CarlifeSampler s(sample1, 5000, 12000, 60, 1024 * 1024);

        /* First IDR with SPS + PPS */
        const auto f1 = join({sps, pps, idr1, aud});
        s.push(f1.data(), f1.size(), 1000);
        ok("first IDR captured immediately", s.frames() == 1 && !s.done());

        /* P-frame ignored */
        const auto fp = join({pfrm, aud});
        s.push(fp.data(), fp.size(), 2000);
        ok("non-IDR frame skipped", s.frames() == 1);

        /* Bare IDR within 5s ignored */
        const auto f2_early = join({idr2, aud});
        s.push(f2_early.data(), f2_early.size(), 5999);
        ok("IDR before 5s interval skipped", s.frames() == 1);

        /* Bare IDR at +5s captured with cached SPS+PPS prepended */
        s.push(f2_early.data(), f2_early.size(), 6000);
        ok("bare IDR at +5s captured", s.frames() == 2 && !s.done());

        /* IDR at +10s captured */
        s.push(f2_early.data(), f2_early.size(), 11000);
        ok("IDR at +10s captured", s.frames() == 3 && !s.done());

        /* IDR at +12s hits 12s duration cap and finishes */
        s.push(f2_early.data(), f2_early.size(), 13000);
        ok("duration cap stops recording", s.frames() == 3 && s.done());

        umask(old_mask);

        struct stat st;
        ok("file mode is 0644 despite umask 0077",
           stat(sample1.c_str(), &st) == 0 && (st.st_mode & 0777) == 0644);

        /* Parse the saved file back with NalReader: 3 self-contained IDR AUs,
         * each having SPS + IDR. */
        const auto saved = read_file(sample1);
        NalReader nr;
        int aus = 0, sps_aus = 0, idr_aus = 0;
        auto count = [&](const AccessUnit &au) {
            aus++;
            if (au.sps) sps_aus++;
            if (au.idr) idr_aus++;
        };
        nr.push(saved.data(), saved.size(), false, count);
        nr.flush(count);
        ok("saved file decodes as 3 self-contained SPS+IDR access units",
           aus == 3 && sps_aus == 3 && idr_aus == 3);
    }

    /* 3. Existing file is never overwritten (O_EXCL) */
    {
        const auto before = read_file(sample1);
        CarlifeSampler s(sample1, 5000, 300000, 60, 1024 * 1024);
        const auto f1 = join({sps, pps, idr1, aud});
        s.push(f1.data(), f1.size(), 1000);
        const auto after = read_file(sample1);
        ok("existing sample file is preserved (O_EXCL)", s.done() && s.frames() == 0 && before == after);
    }

    /* 4. Frame cap and size cap stop cleanly */
    const std::string sample2 = std::string(dir) + "/s2.h264";
    {
        CarlifeSampler s(sample2, 1000, 300000, 2, 1024 * 1024);
        const auto f1 = join({sps, pps, idr1, aud});
        s.push(f1.data(), f1.size(), 0);
        s.push(f1.data(), f1.size(), 1000);
        ok("frame cap stops at 2 frames", s.done() && s.frames() == 2);
    }

    const std::string sample3 = std::string(dir) + "/s3.h264";
    {
        const auto f1 = join({sps, pps, idr1, aud});
        /* Allow room for 1 frame but not 2 */
        CarlifeSampler s(sample3, 1000, 300000, 60, f1.size() + 4);
        s.push(f1.data(), f1.size(), 0);
        s.push(f1.data(), f1.size(), 1000);
        ok("size cap stops before exceeding max_bytes", s.done() && s.frames() == 1 && s.bytes() <= f1.size() + 4);
    }

    unlink(sample1.c_str());
    unlink(sample2.c_str());
    unlink(sample3.c_str());
    rmdir(dir);

    if (failures == 0)
        std::printf("carlife_sampler_test: all checks passed\n");
    return failures ? 1 : 0;
}
