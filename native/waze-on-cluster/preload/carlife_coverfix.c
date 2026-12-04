// SPDX-License-Identifier: GPL-3.0-or-later
/* libcarlife_coverfix.so: deduplicates CarLife album art paths before they
 * reach BMW's HMI/cluster, stopping the cover art from flashing on every
 * lyric line (e.g. Jovi in Car sending MSG_CMD_MEDIA_INFO per lyric update
 * with the exact same JPEG bytes while libCarLife.so writes incrementing
 * albumart<N>.jpg filenames).
 *
 * Pure C (no C++ runtime, links only libc and libdl). Loaded into
 * carlife.service via LD_PRELOAD only when waze-on-cluster-carlife-boot
 * armed this start (/run/woc-preload/carlife.env).
 *
 * ABI verified by disassembling /usr/bin/carlife (MGU ID7):
 *   CarLifeMpType::MetaData (size 0xd8 = 216 bytes, CommonAPI::Struct /
 *   libstdc++ std::tuple in reverse field order):
 *     0x00  PlayMode (16 bytes)
 *     0x10  songId   (std::string, 32 bytes)
 *     0x30  playlistNum (uint16_t) + pad + 0x34 duration (uint32_t)
 *     0x38  albumArt (std::string, 32 bytes)
 *     0x58  album    (std::string, 32 bytes)
 *     0x78  artist   (std::string, 32 bytes)
 *     0x98  song     (std::string, 32 bytes)
 *     0xb8  source   (std::string, 32 bytes)
 *
 * Safety invariants:
 *   - Only activates when /proc/self/exe matches WOC_CARLIFE_BIN (default
 *     /usr/bin/carlife), so child processes inheriting LD_PRELOAD do nothing.
 *   - Strictly validates the libstdc++ CXX11 std::string at md+0x38: must be
 *     NUL-terminated, heap-allocated, and match "<cover_dir>/albumart*.<ext>".
 *     On any mismatch (e.g. a future firmware with a different layout), the
 *     call is forwarded completely untouched.
 *   - Rewrites albumArt in-place to "<cover_dir>/c_a.<ext>" or
 *     "<cover_dir>/c_b.<ext>", which is always strictly shorter than
 *     "albumart<N>.<ext>", so no heap allocation or C++ allocator call is
 *     ever needed.
 *   - All file I/O is non-blocking/bounded (2 MiB cap), atomic write+rename,
 *     0644 mode so MAPP/HMI can always read the cover.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#define DEFAULT_CARLIFE_BIN "/usr/bin/carlife"
#define DEFAULT_COVER_DIR   "/var/cache/projectedmodes/carlife"
#define METADATA_ALBUMART_OFF 0x38
#define MAX_PATH_LEN 512
#define MAX_COVER_BYTES (2u * 1024u * 1024u)
#define IO_CHUNK 8192

/* GCC 5+ libstdc++ CXX11 std::basic_string<char> layout on x86-64 (32 bytes). */
struct cxx11_string {
    char *data;
    size_t len;
    union {
        char local[16];
        size_t cap;
    } u;
};

static volatile int g_lock = 0;
#ifndef WOC_COVERFIX_TEST
static int g_active = 0;
#endif
static int g_have_cover = 0;
static int g_slot = 0; /* 0 -> c_a, 1 -> c_b */
static uint64_t g_last_size = 0;
static uint64_t g_last_h1 = 0;
static uint64_t g_last_h2 = 0;
static char g_last_ext[8] = {0};

static inline void spin_lock(void) {
    while (__sync_lock_test_and_set(&g_lock, 1)) {
        /* brief spin; critical section is <1 ms and carlife media is single-threaded */
    }
}

static inline void spin_unlock(void) {
    __sync_lock_release(&g_lock);
}

static const char *cover_dir(void) {
    const char *env = getenv("WOC_CARLIFE_COVER_DIR");
    return (env && env[0] == '/') ? env : DEFAULT_COVER_DIR;
}

#ifndef WOC_COVERFIX_TEST
static void write_result(int applied, const char *why) {
    const char *path = getenv("WOC_CARLIFE_RESULT");
    if (!path || !path[0]) return;
    /* Never create the result file: boot recovery created and chowned it. */
    int fd = open(path, O_WRONLY | O_TRUNC | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return;
    char buf[256];
    int n;
    if (applied) {
        n = snprintf(buf, sizeof(buf), "{\"v\":1,\"pid\":%ld,\"applied\":true}\n", (long)getpid());
    } else {
        n = snprintf(buf, sizeof(buf), "{\"v\":1,\"pid\":%ld,\"applied\":false,\"why\":\"%s\"}\n",
                     (long)getpid(), why ? why : "unknown");
    }
    if (n > 0) {
        size_t len = (size_t)n < sizeof(buf) ? (size_t)n : sizeof(buf) - 1;
        ssize_t w = write(fd, buf, len);
        (void)w;
    }
    close(fd);
}

static int is_target_process(void) {
    const char *want = getenv("WOC_CARLIFE_BIN");
    if (!want || !want[0]) want = DEFAULT_CARLIFE_BIN;
    char exe[MAX_PATH_LEN];
    ssize_t n = readlink("/proc/self/exe", exe, sizeof(exe) - 1);
    if (n <= 0) return 0;
    exe[n] = '\0';
    return strcmp(exe, want) == 0;
}
#endif

/* Validates that `ext` is a short lowercase ASCII image extension (jpg/jpeg/png). */
static int valid_ext(const char *ext) {
    return strcmp(ext, "jpg") == 0 || strcmp(ext, "jpeg") == 0 || strcmp(ext, "png") == 0;
}

/* Computes two independent 64-bit hashes (FNV-1a + DJB2) and exact byte size
 * of `src_path`. Returns 0 on success, -1 on any error or out-of-range size. */
static int hash_file(const char *src_path, uint64_t *out_size, uint64_t *out_h1, uint64_t *out_h2) {
    int fd = open(src_path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return -1;
    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size <= 0 || (uint64_t)st.st_size > MAX_COVER_BYTES) {
        close(fd);
        return -1;
    }
    uint64_t h1 = 14695981039346656037ULL;
    uint64_t h2 = 5381ULL;
    uint64_t total = 0;
    unsigned char buf[IO_CHUNK];
    for (;;) {
        ssize_t r = read(fd, buf, sizeof(buf));
        if (r < 0) {
            if (errno == EINTR) continue;
            close(fd);
            return -1;
        }
        if (r == 0) break;
        total += (uint64_t)r;
        if (total > MAX_COVER_BYTES) {
            close(fd);
            return -1;
        }
        for (ssize_t i = 0; i < r; i++) {
            unsigned char b = buf[i];
            h1 ^= (uint64_t)b;
            h1 *= 1099511628211ULL;
            h2 = ((h2 << 5) + h2) ^ (uint64_t)b;
        }
    }
    close(fd);
    if (total == 0) return -1;
    *out_size = total;
    *out_h1 = h1;
    *out_h2 = h2;
    return 0;
}

static int write_all(int fd, const unsigned char *buf, size_t len) {
    size_t off = 0;
    while (off < len) {
        ssize_t w = write(fd, buf + off, len - off);
        if (w < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        off += (size_t)w;
    }
    return 0;
}

/* Atomically copies `src_path` to `dst_path` (0644) via a PID-suffixed temp
 * file in `dir` + rename(), so HMI never observes a half-written JPEG. */
static int copy_atomic(const char *dir, const char *src_path, const char *dst_path) {
    char tmp_path[MAX_PATH_LEN];
    int tn = snprintf(tmp_path, sizeof(tmp_path), "%s/.c_tmp.%ld", dir, (long)getpid());
    if (tn <= 0 || (size_t)tn >= sizeof(tmp_path)) return -1;

    int sfd = open(src_path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
    if (sfd < 0) return -1;

    int dfd = open(tmp_path, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_CLOEXEC, 0644);
    if (dfd < 0) {
        close(sfd);
        return -1;
    }
    (void)fchmod(dfd, 0644);

    unsigned char buf[IO_CHUNK];
    uint64_t total = 0;
    int err = 0;
    for (;;) {
        ssize_t r = read(sfd, buf, sizeof(buf));
        if (r < 0) {
            if (errno == EINTR) continue;
            err = 1;
            break;
        }
        if (r == 0) break;
        total += (uint64_t)r;
        if (total > MAX_COVER_BYTES || write_all(dfd, buf, (size_t)r) != 0) {
            err = 1;
            break;
        }
    }
    close(sfd);
    if (close(dfd) != 0) err = 1;
    if (err || total == 0) {
        unlink(tmp_path);
        return -1;
    }
    if (rename(tmp_path, dst_path) != 0) {
        unlink(tmp_path);
        return -1;
    }
    return 0;
}

static void reset_state_locked(void) {
    g_have_cover = 0;
    g_last_size = 0;
    g_last_h1 = 0;
    g_last_h2 = 0;
    g_last_ext[0] = '\0';
}

/* Probes that [ptr, ptr+len] lies in mapped memory before dereferencing, so a
 * future firmware with a changed MetaData layout cannot segfault on garbage. */
static int is_mapped_range(const void *ptr, size_t len) {
    uintptr_t start = (uintptr_t)ptr;
    if (start < 0x10000u || start + len < start) return 0;
    long ps = sysconf(_SC_PAGESIZE);
    if (ps <= 0) ps = 4096;
    uintptr_t mask = (uintptr_t)ps - 1u;
    uintptr_t page_start = start & ~mask;
    uintptr_t page_end = ((start + len) & ~mask) + (uintptr_t)ps;
    return msync((void *)page_start, (size_t)(page_end - page_start), MS_ASYNC) == 0;
}

/* Inspects and, when valid, rewrites md->albumArt in-place.
 * Returns 1 if rewritten, 0 if left untouched. */
#ifdef WOC_COVERFIX_TEST
void carlife_coverfix_reset_for_test(void) {
    spin_lock();
    reset_state_locked();
    g_slot = 0;
    spin_unlock();
}
int carlife_coverfix_rewrite_md(void *md)
#else
static int carlife_coverfix_rewrite_md(void *md)
#endif
{
    if (!md) return 0;
    struct cxx11_string *s = (struct cxx11_string *)((unsigned char *)md + METADATA_ALBUMART_OFF);
    if (!s->data || s->len > MAX_PATH_LEN - 1) return 0;
    if (!is_mapped_range(s->data, s->len + 1)) return 0;
    if (s->data[s->len] != '\0') return 0;

    if (s->len == 0) {
        spin_lock();
        reset_state_locked();
        spin_unlock();
        return 0;
    }

    /* Must be heap-allocated (not SSO) so capacity lives in u.cap. */
    if (s->data == s->u.local || s->u.cap < s->len) return 0;

    const char *dir = cover_dir();
    size_t dir_len = strlen(dir);
    if (dir_len == 0 || dir_len + 16 >= MAX_PATH_LEN) return 0;
    if (s->len <= dir_len + 10) return 0;
    if (memcmp(s->data, dir, dir_len) != 0 || s->data[dir_len] != '/') return 0;

    const char *base = s->data + dir_len + 1;
    /* Match only CarLife's incrementing "albumart<digits>.<ext>" files. */
    if (strncmp(base, "albumart", 8) != 0) return 0;
    const char *p = base + 8;
    const char *digits_start = p;
    while (*p >= '0' && *p <= '9') p++;
    if (p == digits_start || *p != '.') return 0;
    const char *ext = p + 1;
    if (!valid_ext(ext)) return 0;

    uint64_t sz = 0, h1 = 0, h2 = 0;
    if (hash_file(s->data, &sz, &h1, &h2) != 0) return 0;

    char dst_path[MAX_PATH_LEN];
    int rewritten = 0;

    spin_lock();
    int same = g_have_cover &&
               sz == g_last_size &&
               h1 == g_last_h1 &&
               h2 == g_last_h2 &&
               strcmp(ext, g_last_ext) == 0;

    int target_slot = same ? g_slot : (g_have_cover ? (1 - g_slot) : 0);
    int dn = snprintf(dst_path, sizeof(dst_path), "%s/c_%c.%s", dir, target_slot ? 'b' : 'a', ext);
    if (dn > 0 && (size_t)dn < sizeof(dst_path) && (size_t)dn <= s->len && (size_t)dn <= s->u.cap) {
        int need_copy = !same || (access(dst_path, R_OK) != 0);
        if (!need_copy || copy_atomic(dir, s->data, dst_path) == 0) {
            g_have_cover = 1;
            g_slot = target_slot;
            g_last_size = sz;
            g_last_h1 = h1;
            g_last_h2 = h2;
            snprintf(g_last_ext, sizeof(g_last_ext), "%s", ext);

            /* In-place overwrite: new_len <= s->len <= s->u.cap, zero allocs. */
            memcpy(s->data, dst_path, (size_t)dn + 1);
            s->len = (size_t)dn;
            rewritten = 1;
        }
    }
    spin_unlock();
    return rewritten;
}

#ifndef WOC_COVERFIX_TEST

typedef void (*fn_meta1_t)(void *self, void *md);
typedef void (*fn_meta2_t)(void *self, void *client_id, void *md);

static fn_meta1_t real_meta1 = NULL;
static fn_meta2_t real_meta2 = NULL;

static const char SYM_META1[] =
    "_ZN2v12de3bmw12infotainment3a4a12baiducarlife9carlifemp20CarLifeMpStubDefault"
    "31setCurrentItemMetadataAttributeENS4_14carlifemptypes13CarLifeMpType8MetaDataE";
static const char SYM_META2[] =
    "_ZN2v12de3bmw12infotainment3a4a12baiducarlife9carlifemp20CarLifeMpStubDefault"
    "31setCurrentItemMetadataAttributeESt10shared_ptrIN9CommonAPI8ClientIdEE"
    "NS4_14carlifemptypes13CarLifeMpType8MetaDataE";

static void resolve_syms(void) {
    if (!real_meta1) real_meta1 = (fn_meta1_t)dlsym(RTLD_NEXT, SYM_META1);
    if (!real_meta2) real_meta2 = (fn_meta2_t)dlsym(RTLD_NEXT, SYM_META2);
}

__attribute__((constructor))
static void coverfix_init(void) {
    if (!is_target_process()) return;
    resolve_syms();
    if (!real_meta1) {
        write_result(0, "symbol setCurrentItemMetadataAttribute not found");
        return;
    }
    g_active = 1;
    write_result(1, NULL);
}

__attribute__((visibility("default")))
void _ZN2v12de3bmw12infotainment3a4a12baiducarlife9carlifemp20CarLifeMpStubDefault31setCurrentItemMetadataAttributeENS4_14carlifemptypes13CarLifeMpType8MetaDataE(
    void *self, void *md) {
    if (!real_meta1) resolve_syms();
    if (g_active) carlife_coverfix_rewrite_md(md);
    if (real_meta1) real_meta1(self, md);
}

__attribute__((visibility("default")))
void _ZN2v12de3bmw12infotainment3a4a12baiducarlife9carlifemp20CarLifeMpStubDefault31setCurrentItemMetadataAttributeESt10shared_ptrIN9CommonAPI8ClientIdEENS4_14carlifemptypes13CarLifeMpType8MetaDataE(
    void *self, void *client_id, void *md) {
    if (!real_meta2) resolve_syms();
    if (g_active) carlife_coverfix_rewrite_md(md);
    if (real_meta2) real_meta2(self, client_id, md);
}

#endif /* WOC_COVERFIX_TEST */
