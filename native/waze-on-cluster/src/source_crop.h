// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 mlurker@gmail.com
/* The part of a decoded picture that becomes the map: `src_crop` (and
 * optional `carlife_src_crop`) in the conf, "SWxSH:X,Y,W,H" (or multiple
 * ";"-separated rules). Each rule applies only to a picture of exactly
 * SW x SH, so Android Auto (1280x720) and CarLife (1920x720) can each crop
 * out their own UI without touching CarPlay (1088x480, already the map's
 * own size). Empty: the whole picture. Every number is even (4:2:0), the
 * rect lies inside the picture and is at least 16x16. */
#ifndef WOC_SOURCE_CROP_H
#define WOC_SOURCE_CROP_H

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string>

namespace woc {

struct SourceCrop {
    struct Rule {
        uint32_t seq_w = 0, seq_h = 0;
        uint32_t x = 0, y = 0, w = 0, h = 0;
        bool auto_crop = false;
    };
    static constexpr size_t kMaxRules = 8;

    /* Mirrors rules[0] for callers/tests inspecting a single rule directly. */
    uint32_t seq_w = 0, seq_h = 0;   /* 0: no crop */
    uint32_t x = 0, y = 0, w = 0, h = 0;
    Rule rules[kMaxRules] = {};
    size_t count = 0;

    bool enabled() const { return count != 0; }
    const Rule *find(uint32_t sw, uint32_t sh) const
    {
        for (size_t i = 0; i < count; ++i)
            if (rules[i].seq_w == sw && rules[i].seq_h == sh)
                return &rules[i];
        return nullptr;
    }
    bool applies(uint32_t sw, uint32_t sh) const { return find(sw, sh) != nullptr; }
};

inline const char *parse_one_source_crop(const std::string &text, SourceCrop::Rule *out)
{
    *out = SourceCrop::Rule();
    unsigned sw, sh, x, y, w, h;
    char tail;
    /* SWxSH:auto or SWxSH:auto:X,Y,W,H (explicit fallback rect). */
    size_t colon = text.find(':');
    if (colon != std::string::npos && text.compare(colon + 1, 4, "auto") == 0 &&
        (colon + 5 == text.size() || text[colon + 5] == ':')) {
        if (sscanf(text.substr(0, colon).c_str(), "%ux%u%c", &sw, &sh, &tail) != 2)
            return "must be SWxSH:X,Y,W,H, SWxSH:auto, or empty";
        if (sw == 0 || sh == 0 || sw > 4096 || sh > 4096)
            return "the picture size must be from 1x1 to 4096x4096";
        if ((sw | sh) & 1)
            return "every number must be even (4:2:0)";
        if (colon + 5 == text.size()) {
            /* Default fallback: CarLife 1920x720 right-split card, else whole picture. */
            if (sw == 1920 && sh == 720) {
                x = 706; y = 84; w = 1200; h = 528;
            } else {
                x = 0; y = 0; w = sw; h = sh;
            }
        } else {
            if (sscanf(text.c_str() + colon + 6, "%u,%u,%u,%u%c", &x, &y, &w, &h, &tail) != 4)
                return "auto fallback must be SWxSH:auto:X,Y,W,H";
            if ((x | y | w | h) & 1)
                return "every number must be even (4:2:0)";
            if (w < 16 || h < 16)
                return "the rect must be at least 16x16";
            if ((uint64_t)x + w > sw || (uint64_t)y + h > sh)
                return "the rect must lie inside the picture";
        }
        out->seq_w = sw;
        out->seq_h = sh;
        out->x = x;
        out->y = y;
        out->w = w;
        out->h = h;
        out->auto_crop = true;
        return nullptr;
    }
    if (sscanf(text.c_str(), "%ux%u:%u,%u,%u,%u%c", &sw, &sh, &x, &y, &w, &h, &tail) != 6)
        return "must be SWxSH:X,Y,W,H, SWxSH:auto, or empty";
    if (sw == 0 || sh == 0 || sw > 4096 || sh > 4096)
        return "the picture size must be from 1x1 to 4096x4096";
    if ((sw | sh | x | y | w | h) & 1)
        return "every number must be even (4:2:0)";
    if (w < 16 || h < 16)
        return "the rect must be at least 16x16";
    if ((uint64_t)x + w > sw || (uint64_t)y + h > sh)
        return "the rect must lie inside the picture";
    out->seq_w = sw;
    out->seq_h = sh;
    out->x = x;
    out->y = y;
    out->w = w;
    out->h = h;
    return nullptr;
}

inline void sync_first_rule(SourceCrop *out)
{
    if (out->count == 0) {
        out->seq_w = out->seq_h = out->x = out->y = out->w = out->h = 0;
    } else {
        out->seq_w = out->rules[0].seq_w;
        out->seq_h = out->rules[0].seq_h;
        out->x = out->rules[0].x;
        out->y = out->rules[0].y;
        out->w = out->rules[0].w;
        out->h = out->rules[0].h;
    }
}

/* Appends one or more ";"-separated SWxSH:X,Y,W,H rules into *out. A rule for
 * a SWxSH already in *out replaces it (when allow_replace is true) or fails.
 * Leaves *out unchanged on error. Returns null on success, or why it failed. */
inline const char *add_source_crop(const std::string &text, SourceCrop *out, bool allow_replace = true)
{
    if (text.empty())
        return nullptr;
    SourceCrop next = *out;
    size_t pos = 0;
    while (pos <= text.size()) {
        size_t semi = text.find(';', pos);
        size_t end = semi == std::string::npos ? text.size() : semi;
        size_t a = pos;
        while (a < end && (text[a] == ' ' || text[a] == '\t'))
            ++a;
        size_t b = end;
        while (b > a && (text[b - 1] == ' ' || text[b - 1] == '\t'))
            --b;
        std::string item = text.substr(a, b - a);
        SourceCrop::Rule r;
        if (const char *err = parse_one_source_crop(item, &r))
            return err;
        size_t idx = next.count;
        for (size_t i = 0; i < next.count; ++i) {
            if (next.rules[i].seq_w == r.seq_w && next.rules[i].seq_h == r.seq_h) {
                if (!allow_replace)
                    return "duplicate sequence size in src_crop";
                idx = i;
                break;
            }
        }
        if (idx == next.count) {
            if (next.count >= SourceCrop::kMaxRules)
                return "too many src_crop rules";
            ++next.count;
        }
        next.rules[idx] = r;
        if (semi == std::string::npos)
            break;
        pos = semi + 1;
    }
    sync_first_rule(&next);
    *out = next;
    return nullptr;
}

/* Parses `text` into *out. Returns null, or why it cannot be used. */
inline const char *parse_source_crop(const std::string &text, SourceCrop *out)
{
    *out = SourceCrop();
    if (text.empty())
        return nullptr;
    return add_source_crop(text, out, false);
}

/* One decoded picture's visible rect, *x,*y,*w,*h as the decoder set it:
 * replaced by the matching crop rule's rect inside it when the picture is
 * SW x SH, else left as it is. Decided per picture, so a stream of another
 * size that follows (a compatible sequence the decoder does not restart for)
 * is never cropped. Returns whether it applied. */
template <typename T>
inline bool crop_picture(const SourceCrop &c, T *x, T *y, T *w, T *h)
{
    const SourceCrop::Rule *r = c.find((uint32_t)*w, (uint32_t)*h);
    if (!r)
        return false;
    *x = (T)(*x + r->x);
    *y = (T)(*y + r->y);
    *w = (T)r->w;
    *h = (T)r->h;
    return true;
}

/* Whether a converter set up for an input rect of iw x ih must be set up
 * again for a picture of pw x ph: its rect after crop_picture differs. */
inline bool rect_needs_reset(const SourceCrop &c, uint32_t iw, uint32_t ih, uint32_t pw, uint32_t ph)
{
    uint32_t x = 0, y = 0;
    crop_picture(c, &x, &y, &pw, &ph);
    return pw != iw || ph != ih;
}

/* Whether the pictures of a sequence of sw x sh need the per-picture
 * decision (crop_picture, rect_needs_reset) under a converter set up for an
 * input rect of iw x ih: the crop applies to the sequence, or the sequence
 * needs another rect. An unknown sequence (0 x 0) does. */
inline bool sequence_needs_check(const SourceCrop &c, uint32_t iw, uint32_t ih, uint32_t sw, uint32_t sh)
{
    return c.enabled() && (c.applies(sw, sh) || rect_needs_reset(c, iw, ih, sw, sh));
}

/* Whether a picture restarts the decoder at its sequence for its VPP input
 * rect. After a rect restart, pictures that still need another rect are
 * converted with VPP as it is set up, with one warning, until one fits it:
 * a stream whose pictures never fit their sequence's rect keeps its map
 * instead of restarting at every access unit, and a later size change
 * (Android Auto, CarPlay, Android Auto) still restarts. */
class RectRestarts {
public:
    void started(bool by_rect_restart)
    {
        exempt_ = by_rect_restart;
        warned_ = false;
    }
    /* needs_other: the picture's rect differs from VPP's (rect_needs_reset). */
    bool restart(bool needs_other)
    {
        if (!needs_other)
            exempt_ = false;
        return needs_other && !exempt_;
    }
    /* What restart(needs_other) would return, without counting the picture. */
    bool would_restart(bool needs_other) const { return needs_other && !exempt_; }
    /* True the first time a picture of this sequence is converted as is. */
    bool warn()
    {
        const bool first = !warned_;
        warned_ = true;
        return first;
    }

private:
    bool exempt_ = false;
    bool warned_ = false;
};

}  // namespace woc

#endif
