// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 mlurker@gmail.com
#include "source_crop.h"
#include "auto_crop.h"

#include <stdio.h>
#include <stdlib.h>

using woc::SourceCrop;
using woc::crop_picture;
using woc::parse_source_crop;
using woc::rect_needs_reset;
using woc::RectRestarts;
using woc::sequence_needs_check;

static int failures = 0;

static void expect(bool ok, const char *what)
{
    if (!ok) {
        fprintf(stderr, "FAIL: %s\n", what);
        failures++;
    }
}

int main()
{
    SourceCrop c;
    expect(parse_source_crop("", &c) == nullptr && !c.enabled(), "empty is off");
    expect(!c.applies(1920, 1080), "off applies to nothing");

    expect(parse_source_crop("1920x1080:0,0,1088,480", &c) == nullptr, "a 1920x1080 crop parses");
    expect(c.enabled() && c.seq_w == 1920 && c.seq_h == 1080, "sequence size");
    expect(c.x == 0 && c.y == 0 && c.w == 1088 && c.h == 480, "rect");
    expect(c.applies(1920, 1080), "applies to its sequence");
    expect(!c.applies(1088, 480), "not to carplay's map-sized stream");
    expect(!c.applies(1920, 900), "not to another size");

    expect(parse_source_crop("1920x1080:416,300,1088,480", &c) == nullptr && c.x == 416 && c.y == 300, "centred rect");
    expect(parse_source_crop("1920x1080:832,600,1088,480", &c) == nullptr, "rect reaching the corner");

    expect(parse_source_crop("1920x1080:834,600,1088,480", &c) != nullptr && !c.enabled(), "rect past the right edge");
    expect(parse_source_crop("1920x1080:0,602,1088,480", &c) != nullptr, "rect past the bottom");
    expect(parse_source_crop("1920x1080:1,0,1088,480", &c) != nullptr, "odd x");
    expect(parse_source_crop("1920x1080:0,0,1087,480", &c) != nullptr, "odd width");
    expect(parse_source_crop("1920x1080:0,0,8,480", &c) != nullptr, "too narrow");
    expect(parse_source_crop("1920x1080", &c) != nullptr, "no rect");
    expect(parse_source_crop("1920x1080:0,0,1088,480x", &c) != nullptr, "trailing text");
    expect(parse_source_crop("0x1080:0,0,16,16", &c) != nullptr, "zero sequence");

    /* Per picture: Android Auto's 1280x720 cropped to its top 1280x564, then
     * CarPlay's 1088x480 after it in the same sequence left whole, then
     * Android Auto's cropped again. */
    expect(parse_source_crop("1280x720:0,0,1280,564", &c) == nullptr, "android auto crop parses");
    struct Pic { uint16_t x, y, w, h; } aa = {0, 0, 1280, 720}, cp = {0, 0, 1088, 480}, aa2 = {0, 0, 1280, 720};
    expect(crop_picture(c, &aa.x, &aa.y, &aa.w, &aa.h) && aa.x == 0 && aa.y == 0 && aa.w == 1280 && aa.h == 564, "android auto's picture cropped");
    expect(!crop_picture(c, &cp.x, &cp.y, &cp.w, &cp.h) && cp.x == 0 && cp.y == 0 && cp.w == 1088 && cp.h == 480, "carplay's picture after it left whole");
    expect(crop_picture(c, &aa2.x, &aa2.y, &aa2.w, &aa2.h) && aa2.h == 564, "android auto's cropped again");
    Pic off = {8, 4, 1280, 720};
    SourceCrop hidden;
    expect(parse_source_crop("1280x720:4,160,1270,560", &hidden) == nullptr, "a card-hidden crop parses");
    expect(crop_picture(hidden, &off.x, &off.y, &off.w, &off.h) && off.x == 12 && off.y == 164 && off.w == 1270 && off.h == 560,
           "the rect is inside the decoder's own visible rect");
    Pic done = {12, 164, 1270, 560};
    expect(!crop_picture(hidden, &done.x, &done.y, &done.w, &done.h) && done.x == 12, "a picture already cropped is left as it is");
    SourceCrop none;
    Pic any = {0, 0, 1280, 720};
    expect(!crop_picture(none, &any.x, &any.y, &any.w, &any.h) && any.w == 1280 && any.h == 720, "no crop: every picture whole");

    /* A bad value is no crop, with why: the whole picture. */
    SourceCrop bad;
    expect(parse_source_crop("1280x720:0,0,1281,564", &bad) != nullptr && !bad.enabled(), "a bad src_crop is no crop, with a reason");

    /* VPP is set up again when a picture's rect after the crop differs from
     * the one it has. */
    SourceCrop aac;
    parse_source_crop("1280x720:0,0,1280,564", &aac);
    expect(!rect_needs_reset(aac, 1280, 564, 1280, 720), "set up for android auto's crop: its next picture needs nothing");
    expect(rect_needs_reset(aac, 1280, 564, 1088, 480), "a carplay picture after it needs a reset");
    expect(!rect_needs_reset(aac, 1088, 480, 1088, 480), "set up for carplay: its next picture needs nothing");
    expect(rect_needs_reset(aac, 1088, 480, 1280, 720), "an android auto picture after it needs a reset");
    expect(rect_needs_reset(SourceCrop(), 1280, 564, 1280, 720), "no crop: a whole picture differs from a cropped setup");

    /* Which sequences need the per-picture decision. */
    expect(!sequence_needs_check(SourceCrop(), 1280, 720, 1280, 720), "no crop: none");
    expect(!sequence_needs_check(aac, 1088, 480, 1088, 480), "carplay's sequence in carplay's rect: none");
    expect(sequence_needs_check(aac, 1280, 564, 1280, 720), "android auto's: cropped");
    expect(sequence_needs_check(aac, 1280, 564, 1088, 480), "carplay's in android auto's rect: needs another");
    expect(sequence_needs_check(aac, 1920, 1080, 1280, 720), "android auto's in a larger whole rect");
    expect(sequence_needs_check(aac, 1088, 480, 0, 0), "a sequence of unknown size");

    /* A rect restart never repeats until a picture fits VPP's rect. */
    RectRestarts rr;
    rr.started(false);
    expect(!rr.restart(false), "a fitting picture: no restart");
    expect(rr.restart(true), "a picture needing another rect after an SPS start: restart");
    rr.started(true);
    expect(!rr.restart(true) && !rr.restart(true), "after the rect restart, a picture still not fitting: converted as is, again and again");
    expect(rr.warn() && !rr.warn(), "with one warning");
    expect(!rr.restart(false), "a picture that fits");
    expect(rr.restart(true), "then a size change restarts again (android auto, carplay, android auto)");

    /* Multiple rules: Android Auto (1280x720) + CarLife (1920x720), while
     * CarPlay (1088x480) passes through untouched. */
    SourceCrop multi;
    expect(parse_source_crop("1280x720:0,0,1280,564", &multi) == nullptr, "multi: base AA rule");
    expect(woc::add_source_crop("1920x720:796,24,1076,536", &multi) == nullptr, "multi: add CarLife rule");
    expect(multi.count == 2 && multi.applies(1280, 720) && multi.applies(1920, 720) && !multi.applies(1088, 480),
           "multi: applies to both AA and CarLife only");
    Pic m_aa = {0, 0, 1280, 720}, m_cl = {0, 0, 1920, 720}, m_cp = {0, 0, 1088, 480};
    expect(crop_picture(multi, &m_aa.x, &m_aa.y, &m_aa.w, &m_aa.h) && m_aa.w == 1280 && m_aa.h == 564, "multi: crops AA");
    expect(crop_picture(multi, &m_cl.x, &m_cl.y, &m_cl.w, &m_cl.h) && m_cl.x == 796 && m_cl.y == 24 && m_cl.w == 1076 && m_cl.h == 536,
           "multi: crops CarLife map-on-right");
    expect(!crop_picture(multi, &m_cp.x, &m_cp.y, &m_cp.w, &m_cp.h) && m_cp.w == 1088 && m_cp.h == 480, "multi: leaves CarPlay whole");
    expect(!rect_needs_reset(multi, 1076, 536, 1920, 720), "multi: CarLife rect fits VPP");
    expect(rect_needs_reset(multi, 1076, 536, 1280, 720), "multi: AA after CarLife resets VPP");
    /* Semicolon-separated list + duplicate rejection. */
    SourceCrop semi;
    expect(parse_source_crop("1280x720:0,0,1280,564; 1920x720:216,24,1076,536", &semi) == nullptr && semi.count == 2,
           "semicolon-separated rules parse");
    expect(parse_source_crop("1920x720:796,24,1076,536;1920x720:216,24,1076,536", &semi) != nullptr && !semi.enabled(),
           "duplicate sequence size rejected");

    /* Auto-crop syntax: SWxSH:auto and SWxSH:auto:X,Y,W,H. */
    SourceCrop ac;
    expect(parse_source_crop("1920x720:auto", &ac) == nullptr && ac.count == 1 && ac.rules[0].auto_crop &&
           ac.rules[0].x == 706 && ac.rules[0].y == 84 && ac.rules[0].w == 1200 && ac.rules[0].h == 528,
           "1920x720:auto parses with CarLife right-split fallback");
    expect(parse_source_crop("1920x720:auto:162,84,1200,528", &ac) == nullptr && ac.rules[0].auto_crop &&
           ac.rules[0].x == 162 && ac.rules[0].w == 1200,
           "1920x720:auto with explicit fallback parses");
    expect(parse_source_crop("1920x720:auto:161,84,1200,528", &ac) != nullptr && !ac.enabled(),
           "auto with odd fallback rejected");

    /* AutoCropTracker debounce + synthetic split/full detection. */
    woc::AutoCropTracker tracker;
    tracker.reset({706, 84, 1200, 528}, 10);
    expect(tracker.should_probe(), "probes immediately on first frame");
    expect(tracker.observe(true, {218, 0, 1632, 720}) && tracker.active().x == 218,
           "first probe switches immediately");
    for (int i = 0; i < 9; ++i)
        expect(!tracker.should_probe(), "waits interval between probes");
    expect(tracker.should_probe(), "probes again at interval");
    expect(!tracker.observe(true, {162, 84, 1200, 528}) && tracker.active().x == 218,
           "single transient probe does not flicker");
    expect(tracker.observe(true, {164, 84, 1200, 528}) && tracker.active().x == 164,
           "second confirming probe switches active crop");

    /* Synthetic 320x120 Y plane: right-split (wallpaper=120, dark cards=30). */
    std::vector<uint8_t> img(320 * 120, 120);
    auto fill_card = [&](uint32_t x0, uint32_t y0, uint32_t x1, uint32_t y1, uint8_t val) {
        for (uint32_t y = y0; y < y1; ++y)
            for (uint32_t x = x0; x < x1; ++x)
                img[y * 320 + x] = val;
    };
    fill_card(2, 2, 24, 118, 80);    /* dock */
    fill_card(27, 2, 114, 118, 50);  /* left small card */
    fill_card(118, 2, 318, 118, 30); /* right map card */
    woc::CropRect dr;
    const char *kind = nullptr;
    expect(woc::detect_largest_card_crop(img.data(), 320, 320, 120, 1920, 720, 1088, 480, &dr, &kind) &&
           dr.x >= 700 && dr.x <= 720 && dr.w >= 1180 && dr.w <= 1210,
           "detects synthetic right-split map card");
    /* Synthetic left-split: map card on left, small card on right. */
    img.assign(320 * 120, 120);
    fill_card(2, 2, 24, 118, 80);
    fill_card(27, 2, 227, 118, 30);
    fill_card(231, 2, 318, 118, 50);
    expect(woc::detect_largest_card_crop(img.data(), 320, 320, 120, 1920, 720, 1088, 480, &dr, &kind) &&
           dr.x >= 156 && dr.x <= 176 && dr.w >= 1180 && dr.w <= 1210,
           "detects synthetic left-split map card");
    /* Synthetic full-screen: noisy top/bottom map edge. */
    for (uint32_t y = 0; y < 120; ++y)
        for (uint32_t x = 0; x < 320; ++x)
            img[y * 320 + x] = (uint8_t)((x * 17 + y * 9) % 100);
    expect(woc::detect_largest_card_crop(img.data(), 320, 320, 120, 1920, 720, 1088, 480, &dr, &kind) &&
           dr.y == 0 && dr.w == 1632 && dr.h == 720,
           "detects synthetic full-screen map");

    if (failures)
        return 1;
    printf("source_crop_test: ok\n");
    return 0;
}
