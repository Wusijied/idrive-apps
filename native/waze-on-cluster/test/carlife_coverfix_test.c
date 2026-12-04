// SPDX-License-Identifier: GPL-3.0-or-later
/* Host unit test for preload/carlife_coverfix.c (compiled with -DWOC_COVERFIX_TEST). */
#include <assert.h>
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

    unlink(p1); unlink(p2); unlink(p3); unlink(p4); unlink(pa); unlink(pb);
    rmdir(dir);
    printf("all ok\n");
    return 0;
}
