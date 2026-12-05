// SPDX-License-Identifier: GPL-3.0-or-later
/* Host unit test for preload/carlife_coverfix.c (compiled with -DWOC_COVERFIX_TEST). */
#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

extern void carlife_coverfix_reset_for_test(void);
extern int carlife_coverfix_rewrite_md(void *md);

struct cxx11_string {
    char *data;
    size_t len;
    union {
        char local[16];
        size_t cap;
    } u;
};

struct fake_metadata {
    unsigned char head[0x38];
    struct cxx11_string albumArt;
    unsigned char tail[0xd8 - 0x38 - sizeof(struct cxx11_string)];
};

static void write_file(const char *path, const char *content, size_t len) {
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    assert(fd >= 0);
    assert(write(fd, content, len) == (ssize_t)len);
    close(fd);
}

static void read_file(const char *path, char *out, size_t max_len, size_t *out_len) {
    int fd = open(path, O_RDONLY);
    assert(fd >= 0);
    ssize_t r = read(fd, out, max_len);
    assert(r >= 0);
    close(fd);
    *out_len = (size_t)r;
}

static void init_heap_str(struct cxx11_string *s, const char *val) {
    size_t n = strlen(val);
    size_t cap = n < 32 ? 32 : n;
    s->data = (char *)malloc(cap + 1);
    assert(s->data != NULL);
    memcpy(s->data, val, n + 1);
    s->len = n;
    s->u.cap = cap;
}

static void free_heap_str(struct cxx11_string *s) {
    if (s->data && s->data != s->u.local) free(s->data);
    s->data = NULL;
    s->len = 0;
}

int main(void) {
    char dir_tmpl[] = "/tmp/woc_coverfix_test_XXXXXX";
    char *dir = mkdtemp(dir_tmpl);
    assert(dir != NULL);
    assert(setenv("WOC_CARLIFE_COVER_DIR", dir, 1) == 0);

    char p1[256], p2[256], p3[256], p4[256], pa[256], pb[256];
    snprintf(p1, sizeof(p1), "%s/albumart0.jpg", dir);
    snprintf(p2, sizeof(p2), "%s/albumart201.jpg", dir);
    snprintf(p3, sizeof(p3), "%s/albumart202.jpg", dir);
    snprintf(p4, sizeof(p4), "%s/albumart203.jpg", dir);
    snprintf(pa, sizeof(pa), "%s/c_a.jpg", dir);
    snprintf(pb, sizeof(pb), "%s/c_b.jpg", dir);

    const char img1[] = "\xff\xd8\xff\xe0" "FAKE_JPEG_SONG_1_BYTES_0123456789";
    const char img2[] = "\xff\xd8\xff\xe0" "FAKE_JPEG_SONG_2_DIFFERENT_BYTES";
    const char img3[] = "\xff\xd8\xff\xe0" "FAKE_JPEG_SONG_3_ANOTHER_COVER!!";

    write_file(p1, img1, sizeof(img1) - 1);
    write_file(p2, img1, sizeof(img1) - 1);
    write_file(p3, img2, sizeof(img2) - 1);
    write_file(p4, img3, sizeof(img3) - 1);

    struct fake_metadata md;
    memset(&md, 0xaa, sizeof(md));
    carlife_coverfix_reset_for_test();

    /* 1. First cover (shortest possible albumart0.jpg) -> c_a.jpg */
    init_heap_str(&md.albumArt, p1);
    assert(carlife_coverfix_rewrite_md(&md) == 1);
    assert(strcmp(md.albumArt.data, pa) == 0);
    assert(md.albumArt.len == strlen(pa));
    char buf[128];
    size_t rlen = 0;
    read_file(pa, buf, sizeof(buf), &rlen);
    assert(rlen == sizeof(img1) - 1 && memcmp(buf, img1, rlen) == 0);
    free_heap_str(&md.albumArt);
    printf("ok   first cover -> c_a.jpg\n");

    /* 2. Lyric change with identical cover bytes (albumart201.jpg) -> stays c_a.jpg */
    struct stat st_before, st_after;
    assert(stat(pa, &st_before) == 0);
    init_heap_str(&md.albumArt, p2);
    assert(carlife_coverfix_rewrite_md(&md) == 1);
    assert(strcmp(md.albumArt.data, pa) == 0);
    assert(stat(pa, &st_after) == 0);
    assert(st_before.st_ino == st_after.st_ino); /* no rewrite on identical bytes */
    assert(access(pb, F_OK) != 0);
    free_heap_str(&md.albumArt);
    printf("ok   identical cover keeps c_a.jpg without rewrite\n");

    /* 3. Real song change (albumart202.jpg, different bytes) -> flips to c_b.jpg */
    init_heap_str(&md.albumArt, p3);
    assert(carlife_coverfix_rewrite_md(&md) == 1);
    assert(strcmp(md.albumArt.data, pb) == 0);
    read_file(pb, buf, sizeof(buf), &rlen);
    assert(rlen == sizeof(img2) - 1 && memcmp(buf, img2, rlen) == 0);
    free_heap_str(&md.albumArt);
    printf("ok   different cover flips to c_b.jpg\n");

    /* 4. Another song change (albumart203.jpg) -> flips back to c_a.jpg */
    init_heap_str(&md.albumArt, p4);
    assert(carlife_coverfix_rewrite_md(&md) == 1);
    assert(strcmp(md.albumArt.data, pa) == 0);
    read_file(pa, buf, sizeof(buf), &rlen);
    assert(rlen == sizeof(img3) - 1 && memcmp(buf, img3, rlen) == 0);
    free_heap_str(&md.albumArt);
    printf("ok   next cover flips back to c_a.jpg\n");

    /* 5. Empty albumArt passes through untouched and resets cached hash */
    md.albumArt.data = md.albumArt.u.local;
    md.albumArt.u.local[0] = '\0';
    md.albumArt.len = 0;
    assert(carlife_coverfix_rewrite_md(&md) == 0);
    init_heap_str(&md.albumArt, p4); /* same bytes as before empty -> rewrites to c_a.jpg */
    assert(carlife_coverfix_rewrite_md(&md) == 1);
    assert(strcmp(md.albumArt.data, pa) == 0);
    free_heap_str(&md.albumArt);
    printf("ok   empty albumArt resets state cleanly\n");

    /* 6. Unrelated path or missing file passes through completely untouched */
    init_heap_str(&md.albumArt, "/var/cache/other/foo.jpg");
    assert(carlife_coverfix_rewrite_md(&md) == 0);
    assert(strcmp(md.albumArt.data, "/var/cache/other/foo.jpg") == 0);
    free_heap_str(&md.albumArt);

    char p_missing[256];
    snprintf(p_missing, sizeof(p_missing), "%s/albumart999.jpg", dir);
    init_heap_str(&md.albumArt, p_missing);
    assert(carlife_coverfix_rewrite_md(&md) == 0);
    assert(strcmp(md.albumArt.data, p_missing) == 0);
    free_heap_str(&md.albumArt);
    printf("ok   non-matching and missing paths pass through untouched\n");

    /* 7. Bogus unmapped pointer (simulated future firmware layout change) -> safe pass-through */
    md.albumArt.data = (char *)(uintptr_t)0x123456000ULL;
    md.albumArt.len = 48;
    md.albumArt.u.cap = 64;
    assert(carlife_coverfix_rewrite_md(&md) == 0);
    printf("ok   unmapped garbage pointer safely ignored without fault\n");

    /* 8. H.264 video tee: SPS/PPS caching, IDR resync, P-frame pass-through,
     *    Stop reset, and WOC_CARLIFE_VIDEO=0 disable switch. */
    extern void carlife_video_tee_reset(int clear_params);
    extern int carlife_video_tee_push(const void *data, unsigned int len);

    char fifo_path[256];
    snprintf(fifo_path, sizeof(fifo_path), "%s/alt.h264", dir);
    assert(mkfifo(fifo_path, 0644) == 0);
    int rfd = open(fifo_path, O_RDWR | O_NONBLOCK);
    assert(rfd >= 0);
    assert(setenv("WOC_CARLIFE_FIFO", fifo_path, 1) == 0);

    const unsigned char pkt_sps_pps[] = {
        0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x28, /* SPS (type 7) */
        0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x38, 0x80  /* PPS (type 8) */
    };
    const unsigned char pkt_pframe[] = {
        0x00, 0x00, 0x00, 0x01, 0x41, 0x9a, 0x01, 0x02  /* non-IDR (type 1) */
    };
    const unsigned char pkt_idr[] = {
        0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x00  /* IDR (type 5) */
    };
    unsigned char vbuf[256];

    /* Default off: with WOC_CARLIFE_VIDEO unset and flag file absent, the tee
     * writes nothing, even on SPS/PPS/IDR, but STILL caches SPS/PPS so a later
     * live toggle ON immediately produces a self-contained stream. */
    char flag_path[256];
    snprintf(flag_path, sizeof(flag_path), "%s/carlife-video", dir);
    unlink(flag_path);
    assert(setenv("WOC_CARLIFE_VIDEO_FLAG", flag_path, 1) == 0);
    assert(unsetenv("WOC_CARLIFE_VIDEO") == 0);
    carlife_video_tee_reset(1);
    assert(carlife_video_tee_push(pkt_sps_pps, sizeof(pkt_sps_pps)) == 0);
    assert(carlife_video_tee_push(pkt_idr, sizeof(pkt_idr)) == 0);
    assert(read(rfd, vbuf, sizeof(vbuf)) < 0 && (errno == EAGAIN || errno == EWOULDBLOCK));

    /* Live toggle ON via flag file (without clearing cached params): bare IDR
     * prepends the SPS+PPS that arrived while toggled OFF. */
    write_file(flag_path, "1\n", 2);
    carlife_video_tee_reset(0);
    assert(carlife_video_tee_push(pkt_idr, sizeof(pkt_idr)) == 1);
    ssize_t vr_live = read(rfd, vbuf, sizeof(vbuf));
    assert(vr_live == (ssize_t)(sizeof(pkt_sps_pps) + sizeof(pkt_idr)));
    assert(memcmp(vbuf, pkt_sps_pps, sizeof(pkt_sps_pps)) == 0);
    assert(memcmp(vbuf + sizeof(pkt_sps_pps), pkt_idr, sizeof(pkt_idr)) == 0);

    /* Bare IDR with NO cached SPS/PPS must NOT be written (prevents corrupting
     * an active CarPlay 1088x480 decoder with SPS-less 1920x720 IDRs). */
    carlife_video_tee_reset(1);
    assert(carlife_video_tee_push(pkt_idr, sizeof(pkt_idr)) == 0);
    assert(read(rfd, vbuf, sizeof(vbuf)) < 0 && (errno == EAGAIN || errno == EWOULDBLOCK));

    /* Live toggle OFF by removing flag file: next push stops and closes FIFO. */
    unlink(flag_path);
    carlife_video_tee_reset(1);
    assert(carlife_video_tee_push(pkt_idr, sizeof(pkt_idr)) == 0);

    /* Enable the tee via env override for the resync assertions. */
    assert(setenv("WOC_CARLIFE_VIDEO", "1", 1) == 0);
    carlife_video_tee_reset(1);

    /* Before first IDR: SPS/PPS cached, non-IDR dropped (not written). */
    assert(carlife_video_tee_push(pkt_sps_pps, sizeof(pkt_sps_pps)) == 0);
    assert(carlife_video_tee_push(pkt_pframe, sizeof(pkt_pframe)) == 0);
    assert(read(rfd, vbuf, sizeof(vbuf)) < 0 && (errno == EAGAIN || errno == EWOULDBLOCK));

    /* IDR arrives without inline SPS/PPS -> cached SPS+PPS prepended + IDR written! */
    assert(carlife_video_tee_push(pkt_idr, sizeof(pkt_idr)) == 1);
    ssize_t vr = read(rfd, vbuf, sizeof(vbuf));
    assert(vr == (ssize_t)(sizeof(pkt_sps_pps) + sizeof(pkt_idr)));
    assert(memcmp(vbuf, pkt_sps_pps, sizeof(pkt_sps_pps)) == 0);
    assert(memcmp(vbuf + sizeof(pkt_sps_pps), pkt_idr, sizeof(pkt_idr)) == 0);

    /* Now synced -> subsequent P-frame passes through directly. */
    assert(carlife_video_tee_push(pkt_pframe, sizeof(pkt_pframe)) == 1);
    vr = read(rfd, vbuf, sizeof(vbuf));
    assert(vr == (ssize_t)sizeof(pkt_pframe) && memcmp(vbuf, pkt_pframe, sizeof(pkt_pframe)) == 0);

    /* Stop resets sync -> next P-frame dropped until IDR. */
    carlife_video_tee_reset(1);
    assert(carlife_video_tee_push(pkt_pframe, sizeof(pkt_pframe)) == 0);
    assert(read(rfd, vbuf, sizeof(vbuf)) < 0 && (errno == EAGAIN || errno == EWOULDBLOCK));

    /* WOC_CARLIFE_VIDEO=0 disables video tee completely even if flag exists. */
    write_file(flag_path, "1\n", 2);
    assert(setenv("WOC_CARLIFE_VIDEO", "0", 1) == 0);
    assert(carlife_video_tee_push(pkt_idr, sizeof(pkt_idr)) == 0);
    unlink(flag_path);
    carlife_video_tee_reset(1);
    close(rfd);
    unlink(fifo_path);
    printf("ok   video tee: SPS/PPS cache, IDR resync, P-frame pass-through, Stop reset\n");

    unlink(p1); unlink(p2); unlink(p3); unlink(p4); unlink(pa); unlink(pb);
    rmdir(dir);
    printf("all ok\n");
    return 0;
}
