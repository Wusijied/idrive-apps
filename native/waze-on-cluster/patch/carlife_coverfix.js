#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
/* carlife_coverfix.js — boot-recovery & in-memory LD_PRELOAD lifecycle for
 * libcarlife_coverfix.so on carlife.service.
 *
 * Mirrors waze-on-cluster's carplay/aapd failure protection:
 *   - /usr/bin/carlife and /usr/lib/libCarLife.so are never modified on disk.
 *   - waze-on-cluster-carlife-boot.service runs `carlife_coverfix.js boot`
 *     before carlife.service starts (and in safe mode, where it disarms).
 *   - Every new build of libcarlife_coverfix.so (by SHA-256) starts on trial
 *     (restored/disarmed after 1 failed boot or crash). After carlife runs
 *     healthy for 60 s with the library confirmed applied in a clean boot, it
 *     is marked proven (threshold 2, still disarmed at 1 crash of carlife).
 *   - On non-CN head units without /usr/bin/carlife, or on head units refused
 *     by head_unit.js, it disarms and exits cleanly without touching anything.
 *
 * Node 8 on the unit. No dependencies.
 */
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');
var crypto = require('crypto');

var headUnit = require('./head_unit.js');
var boot = require('./boot_id.js');
var recmgr = require('./recmgr_list.js');

var STATE_DIR = process.env.WOC_STATE_DIR || '/var/opt/waze-on-cluster';
var RUN_DIR = process.env.WOC_PRELOAD_DIR || '/run/woc-preload';
var TARGET = process.env.WOC_CARLIFE || '/usr/bin/carlife';
var LIB = process.env.WOC_CARLIFE_LIB || path.join(__dirname, 'libcarlife_coverfix.so');
var SYSTEMCTL = process.env.WOC_SYSTEMCTL || 'systemctl';
var PASSWD = process.env.WOC_PASSWD || '/etc/passwd';
var SIN_DIR = process.env.WOC_SIN_DIR || '/var/opt/public/sin';
var SHM_DIR = path.dirname(process.env.WOC_PATCH_SOCK || '/dev/shm/waze-on-cluster/patch.sock');

var UNIT = 'carlife.service';
/* recmgr's restart-list name for carlife (component.json "recmgr"). */
var RECMGR_NAME = 'carlife';
/* Presence of VIDEO_FLAG turns the H.264 video tee on live (polled every 1 s
 * by libcarlife_coverfix.so via whitelisted access(F_OK)), controlled from the
 * OAP app without rebooting the head unit. Absent (default) = video tee off,
 * album-art coverfix stays on. */
var VIDEO_FLAG = path.join(STATE_DIR, 'carlife-video');
var RECORD_FILE = path.join(STATE_DIR, 'inmem-carlife.json');
var STATE_FILE = path.join(STATE_DIR, 'carlife-boot-recovery.json');
var STATE_LOCK = path.join(SHM_DIR, 'carlife-boot-recovery.json.lock');
var MARK_FILE = path.join(STATE_DIR, 'shutdown-carlife');
var RESTART_FILE = path.join(STATE_DIR, 'restart-requested');
var DEPLOY_RESTART_FILE = path.join(path.dirname(STATE_DIR), 'mgu-deploy', 'restart-requested');
var ENV_FILE = path.join(RUN_DIR, 'carlife.env');
/* CarLife keeps stricter boot-failure thresholds (unproven trial disarms at 1
 * failed boot, proven at 2), independent of recovery.js's carplay/aapd 5/3. */
var THRESHOLD = { proven: 2, unknown: 2, unproven: 1 };
var RESULT_FILE = path.join(RUN_DIR, 'carlife.result');
var ARM_ERROR_FILE = path.join(STATE_DIR, 'inmem-carlife.armerror');

function readOr(f, enc) { try { return fs.readFileSync(f, enc); } catch (e) { return null; } }
function exists(f) { return fs.existsSync(f); }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function log(line) { process.stdout.write('[' + new Date().toISOString() + '] carlife-coverfix: ' + line + '\n'); }

function ensureDir(d) {
    try { fs.mkdirSync(d, 0o755); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}

function fsyncPath(p) {
    var fd = fs.openSync(p, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function writeWhole(file, data, mode, sync) {
    var tmp = file + '.tmp.' + process.pid;
    try {
        fs.writeFileSync(tmp, data, { mode: mode || 0o644 });
        fs.chmodSync(tmp, mode || 0o644);
        if (sync !== false) fsyncPath(tmp);
        fs.renameSync(tmp, file);
    } catch (e) {
        try { fs.unlinkSync(tmp); } catch (e2) {}
        throw e;
    }
    if (sync !== false) try { fsyncPath(path.dirname(file)); } catch (e) {}
}

function libHash() {
    var b = readOr(LIB);
    return b ? sha256(b) : null;
}

function readRecord() {
    var r = null;
    try { r = JSON.parse(fs.readFileSync(RECORD_FILE, 'utf8')); } catch (e) { return null; }
    return r && typeof r === 'object' && r.v === 1 ? r : null;
}

function writeRecord(rec) {
    ensureDir(STATE_DIR);
    writeWhole(RECORD_FILE, JSON.stringify(rec) + '\n');
    return rec;
}

/* Ensures a record exists for the current libcarlife_coverfix.so.
 * - First install: enabled on trial.
 * - Newer library (different SHA-256): resets to enabled on trial.
 * - Disabled by recovery/user for the same SHA-256: stays disabled. */
function ensureRecord() {
    var h = libHash();
    if (!h) return null;
    var cur = readRecord();
    if (cur && cur.libSha256 === h) return cur;
    return writeRecord({
        v: 1,
        enabled: true,
        libSha256: h,
        proven: false,
        trial: true,
        at: new Date().toISOString(),
    });
}

function current() {
    var h = libHash();
    var rec = readRecord();
    return h && rec && rec.enabled === true && rec.libSha256 === h ? rec : null;
}

function kind() {
    var rec = current();
    return !rec ? null : (rec.proven === true && rec.trial !== true ? 'proven' : 'unproven');
}

function disable(fields) {
    var rec = readRecord();
    if (!rec) return null;
    return writeRecord(Object.assign(rec, { enabled: false, at: new Date().toISOString() }, fields || {}));
}

function markProven() {
    var rec = current();
    if (!rec || !rec.trial) return false;
    writeRecord(Object.assign(rec, { proven: true, trial: false, provenAt: new Date().toISOString() }));
    return true;
}

function unitProps() {
    var out = '';
    try { out = cp.execFileSync(SYSTEMCTL, ['show', UNIT, '-p', 'Environment', '-p', 'User'], { timeout: 10000, encoding: 'utf8' }); } catch (e) { return null; }
    var pre = /(?:^Environment=|\s)LD_PRELOAD=(\S+)/m.exec(out);
    var usr = /^User=(\S+)/m.exec(out);
    return { preload: pre ? pre[1] : '', user: usr ? usr[1] : null };
}

function uidOf(user) {
    var lines = (readOr(PASSWD, 'utf8') || '').split('\n');
    for (var i = 0; i < lines.length; i++) {
        var f = lines[i].split(':');
        if (f[0] === user && f.length > 3) return { uid: parseInt(f[2], 10), gid: parseInt(f[3], 10) };
    }
    return null;
}

function result() {
    var r = null;
    try { r = JSON.parse(fs.readFileSync(RESULT_FILE, 'utf8')); } catch (e) { return null; }
    return r && r.v === 1 ? r : null;
}

function armed() {
    var rec = current(), env = readOr(ENV_FILE, 'utf8');
    return !!rec && !!env && env.split('\n')[0].split(/[=\s]/).indexOf(LIB) >= 0;
}

function disarm() {
    var ok = true;
    [ENV_FILE].forEach(function (f) {
        try { fs.unlinkSync(f); } catch (e) { if (e.code !== 'ENOENT') ok = false; }
    });
    return ok;
}

function arm(opts) {
    opts = opts || {};
    if (!exists(TARGET)) { disarm(); return { armed: false, why: TARGET + ' absent' }; }
    var rec = current();
    if (!rec) { disarm(); return { armed: false, why: 'disabled' }; }
    if (armed()) return { armed: true, already: true };
    try {
        if (!exists(LIB)) throw new Error(LIB + ' missing');
        if (/\s/.test(LIB)) throw new Error('unusable preload path ' + LIB);
        var props = (opts.preload === undefined || opts.user === undefined) ? unitProps() : null;
        var pre = opts.preload !== undefined ? opts.preload : (props ? props.preload : null);
        if (pre === null) throw new Error('cannot read ' + UNIT + '\'s environment');
        pre = pre.split(/[\s:]+/).filter(function (x) { return x && x !== LIB; }).join(' ');
        var user = opts.user !== undefined ? opts.user : (props ? props.user : null);
        var ids = user ? uidOf(user) : null;
        if (!ids) throw new Error('no user for ' + UNIT);
        try { fs.mkdirSync(RUN_DIR, 0o755); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        var rd = fs.lstatSync(RUN_DIR);
        if (!rd.isDirectory() || rd.uid !== (process.getuid ? process.getuid() : rd.uid)) throw new Error(RUN_DIR + ' is not our folder');
        fs.chmodSync(RUN_DIR, 0o755);
        try { fs.unlinkSync(RESULT_FILE); } catch (e) {}
        var fd = fs.openSync(RESULT_FILE, 'wx', 0o644);
        fs.closeSync(fd);
        fs.chmodSync(RESULT_FILE, 0o644);
        if (process.getuid && process.getuid() === 0) fs.chownSync(RESULT_FILE, ids.uid, ids.gid);
        var envBody =
            'LD_PRELOAD=' + (pre ? pre + ' ' : '') + LIB + '\n' +
            'WOC_CARLIFE_RESULT=' + RESULT_FILE + '\n' +
            'WOC_CARLIFE_BIN=' + TARGET + '\n' +
            'WOC_CARLIFE_VIDEO_FLAG=' + VIDEO_FLAG + '\n';
        if (process.env.WOC_CARLIFE_VIDEO === '0' || process.env.WOC_CARLIFE_VIDEO === '1') {
            envBody += 'WOC_CARLIFE_VIDEO=' + process.env.WOC_CARLIFE_VIDEO + '\n';
        }
        writeWhole(ENV_FILE, envBody, 0o644, false);
        try { fs.unlinkSync(ARM_ERROR_FILE); } catch (e) {}
        return { armed: true };
    } catch (e) {
        disarm();
        try { ensureDir(STATE_DIR); writeWhole(ARM_ERROR_FILE, e.message + '\n'); } catch (e2) {}
        return { armed: false, why: e.message };
    }
}

/* Builds a recovery.js-compatible target + Recovery instance for carlife.service. */
function makeRecovery(RecoveryCtor, opts) {
    opts = opts || {};
    var restartInfo = [
        path.join(SIN_DIR, 'recmgr', 'restartInfo.xml'),
        path.join(SIN_DIR, 'crashhandler', 'restartInfo.xml'),
    ];
    var target = {
        name: 'carlife',
        unit: UNIT,
        target: TARGET,
        files: [TARGET],
        floors: [],
        inmem: false,
        kind: kind,
        backups: [],
        state: STATE_FILE,
        stateLock: STATE_LOCK,
        mark: MARK_FILE,
        restart: RESTART_FILE,
        deployRestart: DEPLOY_RESTART_FILE,
        restartInfo: restartInfo,
        pending: path.join(SHM_DIR, 'carlife-pending'),
        killed: path.join(SHM_DIR, 'carlife-killed'),
        running: TARGET + '.woc-running',
        killedRun: function (i) {
            return (i.state === 'failed' || i.state === 'inactive') &&
                i.result === 'signal' && i.code === '2' && i.status === '9';
        },
        /* Like aapd: disarm immediately on the first crash of carlife while
         * armed, and restart carlife if recmgr loaded its entry. */
        crashThreshold: 1,
        startDelays: [2000, 5000, 15000, 30000, 60000],
        restartOnExit: true,
        other: null,
    };

    var rec = new RecoveryCtor(Object.assign({
        target: target,
        log: log,
        repairModes: function (cb) { cb(null, 0); },
        arm: function () { return arm(); },
        disarm: function (fails, cb, why, refused) {
            if (!disarm()) { cb(new Error('could not remove ' + ENV_FILE)); return; }
            try {
                disable(refused ? { by: 'refused' } : { by: 'recovery', fails: fails, why: why || 'boot' });
            } catch (e) { cb(e); return; }
            cb(null, 'restored');
        },
        restore: function (fails, cb, why, refused) {
            if (!disarm()) { cb(new Error('could not remove ' + ENV_FILE)); return; }
            try {
                disable(refused ? { by: 'refused' } : { by: 'recovery', fails: fails, why: why || 'boot' });
            } catch (e) { cb(e); return; }
            cb(null, 'restored');
        },
        runsTarget: function () {
            var r = result();
            return !!r && r.applied === true && r.pid === rec._pid;
        },
        prove: function (cb) {
            try { cb(null, markProven()); } catch (e) { cb(e, false); }
        },
    }, opts));

    /* Override _needsClock, _decide and _trial to consult our own record
     * instead of inmem.js's carplay/aapd TARGETS table. */
    rec._needsClock = function () {
        return !headUnit.refused() && exists(TARGET) && !!kind();
    };
    rec._trial = function (now, st) {
        var cur = current();
        if (!cur || !cur.trial) return false;
        if (!this._armed(st) || st.fails || st.arm.crashes || this._crashes) return false;
        if (!this._runsTarget()) return false;
        var self = this;
        this.restoring = true;
        this._prove(function (err, wrote) {
            self.restoring = false;
            if (err) self._log('recording carlife coverfix proven failed: ' + err.message);
            else if (wrote) self._log('carlife ran healthy with coverfix: recorded proven');
            self._restored.splice(0).forEach(function (f) { f(); });
        });
        return true;
    };
    rec._decide = function (cb) {
        var st = this._load(), tallied = false, refused = headUnit.refused();
        if (refused || !exists(TARGET)) {
            disarm();
            cb({ action: 'idle' });
            return;
        }
        var recoveryMod = require('./recovery.js');
        if (st.arm && !this._armed(st)) {
            var was = st.fails;
            var end = _endOf(target, st.arm, this._wall(), this._bootTime(), this._crashKey, this._restartMtimes);
            this._restartMtimes = null;
            var r = recoveryMod.tally(st, st.arm, end);
            st.fails = r.fails;
            st.unknown = r.unknown;
            st.prev = st.arm;
            st.prev.own = !!r.own;
            st.arm = null;
            tallied = true;
            this._log('carlife: failed armed boots/crashes ' + st.fails + ' (was ' + was + '): ' + r.why);
        }
        var k = kind();
        if (!k) {
            disarm();
            if (tallied || st.fails || st.unknown || st.arm) { st.fails = 0; st.unknown = 0; st.arm = null; this._save(st); }
            cb({ action: 'idle' });
            return;
        }
        var limit = THRESHOLD[k] || 1;
        if (st.prev && st.prev.own && st.fails > 0 && target.crashThreshold) {
            limit = Math.min(limit, target.crashThreshold);
        }
        /* At or over the threshold: restore (turn the patch off), whatever
         * recmgr has loaded — disarming is always safe. */
        if (st.fails >= limit) {
            var savedR = tallied ? this._save(st) : st.read;
            this._restoreWith(st.fails, savedR, cb, undefined, (st.prev && st.prev.own) ? 'crash' : 'boot');
            return;
        }
        /* recmgr-seen gate: never arm carlife until recmgr has loaded its
         * restart-list entry this boot. recmgr reads /etc/recmgr-restartlist.conf
         * only at boot, so on the install boot — the carlife entry just added —
         * it has no restart record for carlife, and a crash of carlife reset the
         * head unit (the 0.14.31 incident) instead of being restarted. Leave
         * carlife stock this boot and decide again at the next start, when
         * recmgr has read the list. */
        if (!this._recmgrLoaded(target.name)) {
            disarm();
            if (tallied) this._save(st);
            this._log('carlife: recmgr has not loaded its restart-list entry this boot; staying stock (deferred to next boot)');
            cb({ action: 'deferred', patch: k, fails: st.fails });
            return;
        }
        var dirty = tallied;
        if (!st.arm) {
            st.arm = {
                boot: this.bootId, at: this._wall(), patch: k, crashes: 0, ran: false,
                confirmed: false, seen: 0, clean: false, inmem: true,
                lastAt: st.prev ? Math.max(st.prev.seen || 0, st.prev.at || 0) : 0,
                crashKey: this._crashKey(),
            };
            dirty = true;
        }
        var saved = dirty ? this._save(st) : st.read;
        if (!saved) {
            this._restoreWith(st.fails, saved, cb, undefined, (st.prev && st.prev.own) ? 'crash' : 'boot');
            return;
        }
        var a = this._arm('carlife');
        if (a && !a.armed) this._log('carlife: not armed (' + a.why + '); starts stock');
        else if (a && !a.already) this._log('carlife: armed coverfix in memory (' + k + ')');
        cb({ action: 'armed', patch: k, fails: st.fails, inmem: true, armFailed: a && !a.armed ? a.why : undefined });
    };

    return rec;
}

function _readText(f) { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return ''; } }

function _endOf(t, armRec, now, started, crashKey, seenMtimes) {
    var text = _readText(t.mark);
    var m = /^(\S+) (running|failed|stopped)( crash)?( ran)?(?: up (\d+))?\s*$/.exec(text);
    var mark = (m && m[1] === armRec.boot)
        ? { state: m[2], crash: !!m[3], ran: !!m[4], up: m[5] === undefined ? null : parseInt(m[5], 10), text: text.trim().slice(0, 160) }
        : null;
    var longRun = !!mark && mark.up !== null && mark.up * 1000 >= 60000;
    var asked = _readText(t.restart).trim() === armRec.boot ||
        (!!t.deployRestart && _readText(t.deployRestart).trim() === armRec.boot);
    var times = (seenMtimes || []).slice();
    if (!mark && armRec.at) {
        t.restartInfo.forEach(function (f) { try { times.push(fs.statSync(f).mtime.getTime()); } catch (e) {} });
    }
    var restartHit = !mark && !!armRec.at && times.some(function (at) {
        return at >= armRec.at - 1000 && at <= now + 1000 && (started === null || at <= started + 1000);
    });
    var crash = mark ? mark.crash : restartHit;
    var key = null, failure = false, untold = false, undated = false;
    if (!mark && !crash && armRec.confirmed) {
        undated = !!armRec.at && times.some(function (at) { return at >= armRec.at - 1000; });
        key = typeof armRec.crashKey === 'number' ? crashKey() : null;
        untold = typeof key !== 'number';
        failure = !untold && key > armRec.crashKey;
    }
    return {
        state: mark ? mark.state : null,
        crash: crash,
        orderly: armRec.clean || asked || (!!mark && !mark.crash && longRun),
        neverRan: !!mark && mark.state === 'stopped' && !mark.ran && !armRec.ran && !armRec.crashes,
        explained: false,
        mark: mark ? mark.text : null,
        asked: asked,
        failure: failure,
        undated: undated,
        untold: untold,
    };
}

function onActivate() {
    if (!exists(TARGET) || headUnit.refused()) { disarm(); return 'skipped'; }
    var rec = ensureRecord();
    if (!rec) return 'no-lib';
    if (rec.enabled !== true) { disarm(); return 'disabled'; }
    /* Same recmgr-seen gate as the boot step: at activate (an install) recmgr
     * has not yet read the freshly added carlife entry, so arming now would run
     * our preload with no restart protection. Defer to the next boot. */
    if (!recmgr.recmgrLoadedOrSeen(RECMGR_NAME)) {
        disarm();
        log('activate: recmgr has not loaded carlife this boot; deferring arm to the next boot');
        return 'deferred';
    }
    var a = arm();
    return a.armed ? 'armed' : ('arm-failed: ' + a.why);
}

function videoEnabled() {
    return exists(VIDEO_FLAG);
}

function setVideoEnabled(on) {
    if (on) {
        ensureDir(STATE_DIR);
        writeWhole(VIDEO_FLAG, '1\n', 0o644);
    } else {
        try { fs.unlinkSync(VIDEO_FLAG); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    return videoEnabled();
}

function status() {
    var present = exists(TARGET);
    var rec = readRecord();
    var res = result();
    return {
        present: present,
        video: present && videoEnabled(),
        armed: armed() || !!(res && res.applied === true),
        recovered: !!(rec && rec.enabled === false && rec.by === 'recovery'),
    };
}

function onDeactivate() {
    disarm();
    [RECORD_FILE, STATE_FILE, ARM_ERROR_FILE, RESULT_FILE, VIDEO_FLAG].forEach(function (f) {
        try { fs.unlinkSync(f); } catch (e) {}
    });
}

function runBoot() {
    var recoveryMod = require('./recovery.js');
    function exitBoot() { if (rec) rec._stateUnlock(); process.exit(0); }
    var rec = null;
    setTimeout(exitBoot, recoveryMod.BOOT_EXIT_MS).unref();
    if (!exists(TARGET) || headUnit.refused()) {
        disarm();
        exitBoot();
        return;
    }
    try { ensureRecord(); } catch (e) { log('ensureRecord failed: ' + e.message); disarm(); exitBoot(); return; }
    rec = makeRecovery(recoveryMod.Recovery, { bootStep: true });
    rec.startBoot(function (r) {
        log('boot check: ' + r.action + (r.patch ? ' (' + r.patch + ', ' + r.fails + ' failed)' : ''));
        exitBoot();
    });
    process.on('SIGTERM', function () { rec.whenRestored(exitBoot); });
}

module.exports = {
    TARGET: TARGET, LIB: LIB, ENV_FILE: ENV_FILE, RESULT_FILE: RESULT_FILE, RECORD_FILE: RECORD_FILE, STATE_FILE: STATE_FILE, VIDEO_FLAG: VIDEO_FLAG,
    readRecord: readRecord, ensureRecord: ensureRecord, current: current, kind: kind,
    disable: disable, markProven: markProven, arm: arm, armed: armed, disarm: disarm, result: result,
    videoEnabled: videoEnabled, setVideoEnabled: setVideoEnabled, status: status,
    makeRecovery: makeRecovery, onActivate: onActivate, onDeactivate: onDeactivate,
};

if (require.main === module && process.argv[2] === 'boot') runBoot();
