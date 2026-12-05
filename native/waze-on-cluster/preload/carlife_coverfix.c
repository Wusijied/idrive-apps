// SPDX-License-Identifier: GPL-3.0-or-later
/* libcarlife_coverfix.so: LD_PRELOAD helper for carlife.service on BMW MGU ID7.
 *
 * Two non-invasive, pure-C (no C++ runtime, libc + libdl only) hooks:
 *   1. Album-art flicker fix (CarLifeMpStubDefault::setCurrentItemMetadataAttribute):
 *      Deduplicates CarLife's incrementing albumart<N>.jpg filenames into two
 *      alternating files (c_a.<ext> / c_b.<ext>) by content hash, rewriting
 *      md+0x38 (albumArt std::string) in-place with zero heap allocation.
 *   2. Non-blocking H.264 video tee (VideoPlayerStub::PushData / Play / Pause / Stop):
 *      Calls the real Cinemo VideoPlayerStub FIRST (zero CID latency), then
 *      non-blockingly tees the Annex-B H.264 stream into waze-on-cluster's FIFO
 *      (/run/waze-on-cluster/alt.h264) with SPS/PPS caching and IDR resync so
 *      the cluster map can display the cropped CarLife navigation map.
 *      DISABLED by default (WOC_CARLIFE_VIDEO != "1"): it is the change that
 *      hung carlife and rebooted the head unit in 0.14.31, so 0.14.32 ships it
 *      off as a backstop while the lock fix below is proven on a real car.
 *
 * Safety invariants:
 *   - Only activates when /proc/self/exe matches WOC_CARLIFE_BIN (default
 *     /usr/bin/carlife), so child processes inheriting LD_PRELOAD do nothing.
 *   - Validates the album-art pointer with access(2) (EFAULT-safe, whitelisted)
 *     and a strict path prefix before touching md+0x38; any mismatch forwards
 *     completely untouched. It uses only syscalls in carlife's seccomp
 *     whitelist (no msync/fchmod, which the filter kills with SIGSYS).
 *   - All FIFO I/O is O_NONBLOCK | O_CLOEXEC, SIGPIPE-safe, and drops frames on
 *     backpressure (never blocks CLSVideoChannel or triggers WatchdogSec=30).
 *   - Every lock is a non-blocking try-lock: a hook that cannot take it at once
 *     skips its work (drops a frame / a cover update) instead of spinning.
 *     carlife's channels run at real-time priority (carlife.service
 *     LimitRTPRIO=20) on a PREEMPT kernel, where a raw busy spin let a
 *     preempted low-priority lock holder deadlock a high-priority caller
 *     (priority inversion) until WatchdogSec=30 SIGABRTed carlife (0.14.31).
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define DEFAULT_CARLIFE_BIN "/usr/bin/carlife"
#define DEFAULT_COVER_DIR   "/var/cache/projectedmodes/carlife"
#define DEFAULT_VIDEO_FIFO  "/run/waze-on-cluster/alt.h264"
#define DEFAULT_VIDEO_FLAG  "/var/opt/waze-on-cluster/carlife-video"
#define METADATA_ALBUMART_OFF 0x38
#define MAX_PATH_LEN 512
#define MAX_COVER_BYTES (2u * 1024u * 1024u)
#define MAX_VIDEO_PKT   (2u * 1024u * 1024u)
#define MAX_PARAM_NAL   512u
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
static volatile int g_video_lock = 0;
#ifndef WOC_COVERFIX_TEST
static int g_active = 0;
#endif
static int g_have_cover = 0;
static int g_slot = 0; /* 0 -> c_a, 1 -> c_b */
static uint64_t g_last_size = 0;
static uint64_t g_last_h1 = 0;
static uint64_t g_last_h2 = 0;
static char g_last_ext[8] = {0};

/* Video tee state (protected by g_video_lock). */
static int g_fifo_fd = -1;
static int g_video_synced = 0;
static int64_t g_last_open_ms = -10000;
static int64_t g_last_flag_ms = -10000;
static int g_flag_enabled = 0;
static unsigned char g_sps[MAX_PARAM_NAL];
static size_t g_sps_len = 0;
static unsigned char g_pps[MAX_PARAM_NAL];
static size_t g_pps_len = 0;

#ifdef WOC_COVERFIX_TEST
static inline void spin_lock(volatile int *lk) {
    while (__sync_lock_test_and_set(lk, 1)) {
        /* Test-only, single-threaded reset helpers; never on a carlife thread. */
    }
}
#endif

/* Try to take the lock without ever spinning: 1 if taken, 0 if already held.
 * Every hook path uses this so it can never busy-wait on a real-time carlife
 * thread (priority inversion -> watchdog SIGABRT); a caller that cannot take
 * the lock skips its best-effort work. */
static inline int spin_trylock(volatile int *lk) {
    return __sync_lock_test_and_set(lk, 1) == 0;
}

static inline void spin_unlock(volatile int *lk) {
    __sync_lock_release(lk);
}

static int64_t mono_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0;
    return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static const char *cover_dir(void) {
    const char *env = getenv("WOC_CARLIFE_COVER_DIR");
    return (env && env[0] == '/') ? env : DEFAULT_COVER_DIR;
}

static const char *video_fifo_path(void) {
    const char *env = getenv("WOC_CARLIFE_FIFO");
    return (env && env[0] == '/') ? env : DEFAULT_VIDEO_FIFO;
}

static const char *video_flag_path(void) {
    const char *env = getenv("WOC_CARLIFE_VIDEO_FLAG");
    return (env && env[0] == '/') ? env : DEFAULT_VIDEO_FLAG;
}

static int video_tee_enabled(void) {
    /* Explicit env overrides flag file (used by tests and manual overrides). */
    const char *env = getenv("WOC_CARLIFE_VIDEO");
    if (env && env[0] != '\0') return env[0] == '1' && env[1] == '\0';
    /* Live toggle via flag file (written by patchd from the OAP app): poll
     * access(F_OK) at most once per second using whitelisted syscall 21. */
    int64_t now = mono_ms();
    if (now - g_last_flag_ms >= 1000 || now < g_last_flag_ms) {
        g_flag_enabled = (access(video_flag_path(), F_OK) == 0) ? 1 : 0;
        g_last_flag_ms = now;
    }
    return g_flag_enabled;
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

/* ---- 1. Album-art deduplication ----------------------------------------- */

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
    /* Force 0644 under a restrictive umask (the boot service may set 077) so
     * the HMI can read the cover. chmod(2) (90) is in carlife's seccomp
     * whitelist; fchmod(2) (91) is NOT and would kill the thread with SIGSYS. */
    (void)chmod(tmp_path, 0644);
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

/* Inspects and, when valid, rewrites md->albumArt in-place.
 * Returns 1 if rewritten, 0 if left untouched. */
#ifdef WOC_COVERFIX_TEST
void carlife_coverfix_reset_for_test(void) {
    spin_lock(&g_lock);
    reset_state_locked();
    g_slot = 0;
    spin_unlock(&g_lock);
}
int carlife_coverfix_rewrite_md(void *md)
#else
static int carlife_coverfix_rewrite_md(void *md)
#endif
{
    if (!md) return 0;
    struct cxx11_string *s = (struct cxx11_string *)((unsigned char *)md + METADATA_ALBUMART_OFF);
    if (!s->data || s->len > MAX_PATH_LEN - 1) return 0;

    if (s->len == 0) {
        /* Empty std::string: data points at its own SSO buffer. Pointer
         * compare only, the bytes at s->data are never dereferenced. */
        if (s->data == s->u.local) {
            if (spin_trylock(&g_lock)) {
                reset_state_locked();
                spin_unlock(&g_lock);
            }
        }
        return 0;
    }

    /* Must be heap-allocated (not SSO) so capacity lives in u.cap. Pointer and
     * integer compares only; s->data's bytes are still not touched. */
    if (s->data == s->u.local || s->u.cap < s->len) return 0;

    /* First touch of the path: access() copies the string in the kernel, so a
     * bad pointer returns EFAULT (never SIGSEGV) and a missing file ENOENT. It
     * validates the pointer AND requires the cover file to exist, using only
     * syscalls in carlife's seccomp whitelist. msync(2) is deliberately NOT
     * used: carlife's filter kills any thread that calls it with SIGSYS. */
    if (access(s->data, R_OK) != 0) return 0;
    /* The path is now a valid, readable, NUL-terminated C string. Confirm its
     * length matches the std::string's (guards a changed MetaData layout). */
    if (strnlen(s->data, (size_t)MAX_PATH_LEN) != s->len) return 0;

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

    if (!spin_trylock(&g_lock)) return 0; /* busy: forward untouched, skip dedup */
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
    spin_unlock(&g_lock);
    return rewritten;
}

/* ---- 2. Non-blocking H.264 video tee ------------------------------------ */

/* Finds the next Annex-B start code (00 00 01 or 00 00 00 01) at or after
 * `from`. Returns its offset and writes its length (3 or 4) to *sc_len, or
 * returns `len` if none is found. */
static size_t find_start_code(const unsigned char *buf, size_t len, size_t from, size_t *sc_len) {
    size_t i = from;
    while (i + 3 <= len) {
        if (buf[i] == 0 && buf[i + 1] == 0) {
            if (buf[i + 2] == 1) {
                *sc_len = 3;
                return i;
            }
            if (i + 4 <= len && buf[i + 2] == 0 && buf[i + 3] == 1) {
                *sc_len = 4;
                return i;
            }
        }
        i++;
    }
    *sc_len = 0;
    return len;
}

static void cache_nal(unsigned char *dst, size_t *dst_len, const unsigned char *nal, size_t nal_len) {
    if (nal_len == 0 || nal_len + 4 > MAX_PARAM_NAL) return;
    dst[0] = 0; dst[1] = 0; dst[2] = 0; dst[3] = 1;
    memcpy(dst + 4, nal, nal_len);
    *dst_len = nal_len + 4;
}

/* Scans Annex-B NAL units in `buf`, caching latest SPS(7) and PPS(8) and
 * reporting whether this packet contains SPS, PPS, and/or IDR(5). */
static void scan_h264_nals(const unsigned char *buf, size_t len, int *has_sps, int *has_pps, int *has_idr) {
    *has_sps = 0;
    *has_pps = 0;
    *has_idr = 0;
    size_t sc_len = 0;
    size_t pos = find_start_code(buf, len, 0, &sc_len);
    while (pos < len) {
        size_t nal_start = pos + sc_len;
        size_t next_sc_len = 0;
        size_t next_pos = find_start_code(buf, len, nal_start, &next_sc_len);
        if (nal_start < next_pos) {
            unsigned char ntype = buf[nal_start] & 0x1fu;
            size_t nal_len = next_pos - nal_start;
            if (ntype == 7) {
                cache_nal(g_sps, &g_sps_len, buf + nal_start, nal_len);
                *has_sps = 1;
            } else if (ntype == 8) {
                cache_nal(g_pps, &g_pps_len, buf + nal_start, nal_len);
                *has_pps = 1;
            } else if (ntype == 5) {
                *has_idr = 1;
            }
        }
        pos = next_pos;
        sc_len = next_sc_len;
    }
}

/* Non-blocking write of a whole buffer. Returns 0 on full write, 1 on EAGAIN /
 * partial write (drop & resync), -1 on broken pipe / fatal fd error. */
static int write_nonblock(int fd, const unsigned char *buf, size_t len) {
    size_t off = 0;
    while (off < len) {
        ssize_t w = write(fd, buf + off, len - off);
        if (w < 0) {
            if (errno == EINTR) continue;
            if (errno == EAGAIN || errno == EWOULDBLOCK) return 1;
            return -1;
        }
        if (w == 0) return 1;
        off += (size_t)w;
    }
    return 0;
}

static void video_tee_close_locked(int clear_params) {
    if (g_fifo_fd >= 0) {
        close(g_fifo_fd);
        g_fifo_fd = -1;
    }
    g_video_synced = 0;
    if (clear_params) {
        g_sps_len = 0;
        g_pps_len = 0;
    }
}

#ifdef WOC_COVERFIX_TEST
void carlife_video_tee_reset(int clear_params) {
    spin_lock(&g_video_lock);
    video_tee_close_locked(clear_params);
    g_last_open_ms = -10000;
    g_last_flag_ms = -10000;
    spin_unlock(&g_video_lock);
}
int carlife_video_tee_push(const void *data, unsigned int len)
#else
static void video_tee_reset(int clear_params) {
    if (!spin_trylock(&g_video_lock)) return; /* busy: skip; the next resync heals it */
    video_tee_close_locked(clear_params);
    spin_unlock(&g_video_lock);
}
static int carlife_video_tee_push(const void *data, unsigned int len)
#endif
{
    if (!data || len == 0 || len > MAX_VIDEO_PKT) return 0;

    const unsigned char *buf = (const unsigned char *)data;
    if (!video_tee_enabled()) {
        /* CarLife typically sends SPS/PPS only when the video channel starts,
         * before the user toggles cluster projection on. Always cache leading
         * SPS(7)/PPS(8) NALs (scanning at most 1024 bytes) even while disabled,
         * and close any open FIFO immediately when toggled off. */
        if (spin_trylock(&g_video_lock)) {
            if (g_fifo_fd >= 0) video_tee_close_locked(0);
            if (buf[0] == 0) {
                int hs = 0, hp = 0, hi = 0;
                size_t scan_len = (size_t)len < 1024u ? (size_t)len : 1024u;
                scan_h264_nals(buf, scan_len, &hs, &hp, &hi);
            }
            spin_unlock(&g_video_lock);
        }
        return 0;
    }

    int wrote = 0;

    if (!spin_trylock(&g_video_lock)) return 0; /* busy: drop this frame */

    int has_sps = 0, has_pps = 0, has_idr = 0;
    scan_h264_nals(buf, (size_t)len, &has_sps, &has_pps, &has_idr);

    if (g_fifo_fd < 0) {
        int64_t now = mono_ms();
        if (now - g_last_open_ms < 1000) {
            spin_unlock(&g_video_lock);
            return 0;
        }
        g_last_open_ms = now;
        g_fifo_fd = open(video_fifo_path(), O_WRONLY | O_NONBLOCK | O_CLOEXEC);
        if (g_fifo_fd < 0) {
            spin_unlock(&g_video_lock);
            return 0;
        }
        g_video_synced = 0;
    }

    if (!g_video_synced) {
        /* Never push an IDR without both SPS and PPS: feeding bare 1920x720
         * CarLife IDRs into a decoder configured for CarPlay's 1088x480 SPS
         * produces garbled pink/green macroblocks on the cluster. */
        if (!has_idr || (!has_sps && g_sps_len == 0) || (!has_pps && g_pps_len == 0)) {
            spin_unlock(&g_video_lock);
            return 0;
        }
        if (!has_sps && g_sps_len > 0) {
            int rc = write_nonblock(g_fifo_fd, g_sps, g_sps_len);
            if (rc != 0) {
                if (rc < 0) video_tee_close_locked(0);
                spin_unlock(&g_video_lock);
                return 0;
            }
        }
        if (!has_pps && g_pps_len > 0) {
            int rc = write_nonblock(g_fifo_fd, g_pps, g_pps_len);
            if (rc != 0) {
                if (rc < 0) video_tee_close_locked(0);
                spin_unlock(&g_video_lock);
                return 0;
            }
        }
    }

    int rc = write_nonblock(g_fifo_fd, buf, (size_t)len);
    if (rc == 0) {
        g_video_synced = 1;
        wrote = 1;
    } else if (rc < 0) {
        video_tee_close_locked(0);
    } else {
        g_video_synced = 0;
    }

    spin_unlock(&g_video_lock);
    return wrote;
}

/* ---- 3. Exported LD_PRELOAD interposers --------------------------------- */

#ifndef WOC_COVERFIX_TEST

typedef void (*fn_meta1_t)(void *self, void *md);
typedef void (*fn_meta2_t)(void *self, void *client_id, void *md);
typedef int (*fn_push_t)(void *self, const void *data, unsigned int len, unsigned int pts);
typedef int (*fn_ret_t)(void *self);

static fn_meta1_t real_meta1 = NULL;
static fn_meta2_t real_meta2 = NULL;
static fn_push_t  real_push_data = NULL;
static fn_ret_t   real_play = NULL;
static fn_ret_t   real_pause = NULL;
static fn_ret_t   real_stop = NULL;

static const char SYM_META1[] =
    "_ZN2v12de3bmw12infotainment3a4a12baiducarlife9carlifemp20CarLifeMpStubDefault"
    "31setCurrentItemMetadataAttributeENS4_14carlifemptypes13CarLifeMpType8MetaDataE";
static const char SYM_META2[] =
    "_ZN2v12de3bmw12infotainment3a4a12baiducarlife9carlifemp20CarLifeMpStubDefault"
    "31setCurrentItemMetadataAttributeESt10shared_ptrIN9CommonAPI8ClientIdEE"
    "NS4_14carlifemptypes13CarLifeMpType8MetaDataE";
static const char SYM_PUSH[]  = "_ZN15VideoPlayerStub8PushDataEPKvjj";
static const char SYM_PLAY[]  = "_ZN15VideoPlayerStub4PlayEv";
static const char SYM_PAUSE[] = "_ZN15VideoPlayerStub5PauseEv";
static const char SYM_STOP[]  = "_ZN15VideoPlayerStub4StopEv";

static void resolve_syms(void) {
    if (!real_meta1)     real_meta1     = (fn_meta1_t)dlsym(RTLD_NEXT, SYM_META1);
    if (!real_meta2)     real_meta2     = (fn_meta2_t)dlsym(RTLD_NEXT, SYM_META2);
    if (!real_push_data) real_push_data = (fn_push_t)dlsym(RTLD_NEXT, SYM_PUSH);
    if (!real_play)      real_play      = (fn_ret_t)dlsym(RTLD_NEXT, SYM_PLAY);
    if (!real_pause)     real_pause     = (fn_ret_t)dlsym(RTLD_NEXT, SYM_PAUSE);
    if (!real_stop)      real_stop      = (fn_ret_t)dlsym(RTLD_NEXT, SYM_STOP);
}

__attribute__((constructor))
static void coverfix_init(void) {
    if (!is_target_process()) return;
    /* Ensure writing to a restarting FIFO reader can never raise fatal SIGPIPE. */
    struct sigaction sa;
    if (sigaction(SIGPIPE, NULL, &sa) == 0 && sa.sa_handler == SIG_DFL) {
        signal(SIGPIPE, SIG_IGN);
    }
    resolve_syms();
    if (!real_meta1 && !real_push_data) {
        write_result(0, "neither metadata nor video symbols found");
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

__attribute__((visibility("default")))
int _ZN15VideoPlayerStub8PushDataEPKvjj(void *self, const void *data, unsigned int len, unsigned int pts) {
    if (!real_push_data) resolve_syms();
    int rv = real_push_data ? real_push_data(self, data, len, pts) : 0;
    if (g_active) (void)carlife_video_tee_push(data, len);
    return rv;
}

__attribute__((visibility("default")))
int _ZN15VideoPlayerStub4PlayEv(void *self) {
    if (!real_play) resolve_syms();
    int rv = real_play ? real_play(self) : 0;
    if (g_active && video_tee_enabled()) {
        if (spin_trylock(&g_video_lock)) {
            g_video_synced = 0;
            spin_unlock(&g_video_lock);
        }
    }
    return rv;
}

__attribute__((visibility("default")))
int _ZN15VideoPlayerStub5PauseEv(void *self) {
    if (!real_pause) resolve_syms();
    int rv = real_pause ? real_pause(self) : 0;
    if (g_active && video_tee_enabled()) video_tee_reset(0);
    return rv;
}

__attribute__((visibility("default")))
int _ZN15VideoPlayerStub4StopEv(void *self) {
    if (!real_stop) resolve_syms();
    int rv = real_stop ? real_stop(self) : 0;
    if (g_active && video_tee_enabled()) video_tee_reset(1);
    return rv;
}

#endif /* WOC_COVERFIX_TEST */
