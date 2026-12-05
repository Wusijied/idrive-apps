// SPDX-License-Identifier: GPL-3.0-or-later
/* Tests for patch/carlife_coverfix.js: boot-recovery arming, trial -> proven
 * promotion, crash disarming, new-SHA re-trial, head-unit refusal / absent
 * carlife, and activate/deactivate lifecycle. */
'use strict';

var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');

var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woc-carlife-cf-'));
var stateDir = path.join(tmp, 'state');
var runDir = path.join(tmp, 'run');
var shmDir = path.join(tmp, 'shm');
var sinDir = path.join(tmp, 'sin');
var fakeBin = path.join(tmp, 'carlife');
var fakeLib = path.join(tmp, 'libcarlife_coverfix.so');
var fakePasswd = path.join(tmp, 'passwd');
var fakeSystemctl = path.join(tmp, 'systemctl');
var fakeCmdline = path.join(tmp, 'cmdline');
var fakeVsomeip3 = path.join(tmp, 'libvsomeip3.so.3');
var recmgrConf = path.join(tmp, 'recmgr-restartlist.conf');
var procStat = path.join(tmp, 'proc_stat');
var bootIdFile = path.join(tmp, 'boot_id');

/* recmgr considers carlife loaded this boot when its entry is in both sections
 * of the restart list and the file is older than the boot. Keep the boot time
 * (btime) well after the list's mtime so recmgrLoadedOrSeen('carlife') is
 * true for the arming scenarios; the deferred scenario makes it newer. */
var WALL0 = Date.UTC(2026, 12 - 1, 4, 8, 0, 0);
var BOOT_SEC = Math.floor(WALL0 / 1000) - 5;

fs.mkdirSync(stateDir, 0o755);
fs.mkdirSync(shmDir, 0o755);
fs.mkdirSync(sinDir, 0o755);
fs.writeFileSync(fakeBin, 'ELF-carlife-stub');
fs.writeFileSync(fakeLib, 'ELF-coverfix-v1');
fs.writeFileSync(fakePasswd, 'root:x:0:0:root:/root:/bin/sh\ncia_13005:x:13005:13005:carlife:/:/bin/false\n');
fs.writeFileSync(fakeSystemctl,
    '#!/bin/sh\n' +
    'echo "Environment=LD_PRELOAD=/usr/lib/libschedconfig.so.1 WAYLAND_DISPLAY=wayland-1"\n' +
    'echo "User=cia_13005"\n',
    { mode: 0o755 });
fs.writeFileSync(fakeCmdline, 'BOOT_IMAGE=/boot/vmlinuz hwvariant=HIGHF root=/dev/sda1\n');
fs.writeFileSync(fakeVsomeip3, '');
fs.writeFileSync(recmgrConf, '[Whitelist]\ncarlife\ncarplay\n[WhitelistExitSuccess]\ncarlife\ncarplay\n');
fs.writeFileSync(procStat, 'cpu  1 2 3 4\nbtime ' + BOOT_SEC + '\n');
fs.writeFileSync(bootIdFile, 'boot-1111\n');
fs.utimesSync(recmgrConf, BOOT_SEC - 3600, BOOT_SEC - 3600);

process.env.WOC_STATE_DIR = stateDir;
process.env.WOC_PRELOAD_DIR = runDir;
process.env.WOC_CARLIFE = fakeBin;
process.env.WOC_CARLIFE_LIB = fakeLib;
process.env.WOC_PASSWD = fakePasswd;
process.env.WOC_SYSTEMCTL = fakeSystemctl;
process.env.WOC_SIN_DIR = sinDir;
process.env.WOC_PATCH_SOCK = path.join(shmDir, 'patch.sock');
process.env.WOC_CMDLINE = fakeCmdline;
process.env.WOC_VSOMEIP3 = fakeVsomeip3;
process.env.WOC_RECOVERY_HEALTHY_MS = '50';
process.env.WOC_RECMGR_CONF = recmgrConf;
process.env.WOC_PROC_STAT = procStat;
process.env.WOC_BOOT_ID = bootIdFile;
process.env.WOC_RECMGR_AT_BOOT = path.join(tmp, 'no-recmgr-at-boot.json');
process.env.WOC_RECMGR_SEEN = path.join(tmp, 'no-recmgr-seen.json');

var cf = require('../carlife_coverfix.js');
var recovery = require('../recovery.js');

var fails = 0;
function ok(name, cond, detail) {
    if (cond) { console.log('ok   ' + name); return; }
    fails++;
    console.log('FAIL ' + name + (detail !== undefined ? ': ' + detail : ''));
}

function runDecide(rec) {
    return new Promise(function (resolve) { rec.startBoot(resolve); });
}

function runTick(rec) {
    return new Promise(function (resolve) { rec.tick(resolve); });
}

(async function main() {
    var nowMs = 10000;
    var wallMs = WALL0;

    /* 1. First install: ensureRecord creates trial record; startBoot arms env
     *    keeping stock libschedconfig.so.1 and creating result file. */
    var r0 = cf.ensureRecord();
    ok('ensureRecord starts on trial', r0 && r0.enabled === true && r0.trial === true && r0.proven === false, JSON.stringify(r0));

    var rec1 = cf.makeRecovery(recovery.Recovery, {
        bootId: 'boot-1111',
        bootStep: true,
        now: function () { return nowMs; },
        wall: function () { return wallMs; },
        bootTime: function () { return wallMs - 5000; },
        crashKey: function () { return 0; },
        log: function () {},
    });
    var boot1 = await runDecide(rec1);
    var envText = fs.readFileSync(cf.ENV_FILE, 'utf8');
    ok('boot1 arms trial preload', boot1.action === 'armed' && boot1.patch === 'unproven', JSON.stringify(boot1));
    ok('env keeps stock libschedconfig and adds libcarlife_coverfix',
        envText.indexOf('LD_PRELOAD=/usr/lib/libschedconfig.so.1 ' + fakeLib) === 0 &&
        envText.indexOf('WOC_CARLIFE_RESULT=' + cf.RESULT_FILE) >= 0 &&
        envText.indexOf('WOC_CARLIFE_BIN=' + fakeBin) >= 0, envText);
    ok('env wires WOC_CARLIFE_VIDEO_FLAG and defaults video tee off',
        envText.indexOf('WOC_CARLIFE_VIDEO_FLAG=' + cf.VIDEO_FLAG) >= 0 &&
        envText.indexOf('WOC_CARLIFE_VIDEO=') < 0 &&
        cf.videoEnabled() === false && cf.status().present === true && cf.status().video === false, envText);
    ok('setVideoEnabled toggles flag file live',
        cf.setVideoEnabled(true) === true && cf.status().video === true &&
        cf.setVideoEnabled(false) === false && cf.status().video === false);
    ok('result file created by arm', fs.existsSync(cf.RESULT_FILE));

    /* 2. Healthy run (60 s / 50 ms test window) with matching PID result ->
     *    promotes trial to proven. */
    fs.writeFileSync(cf.RESULT_FILE, JSON.stringify({ v: 1, pid: 4242, applied: true }) + '\n');
    var watch1 = cf.makeRecovery(recovery.Recovery, {
        bootId: 'boot-1111',
        healthyMs: 50,
        now: function () { return nowMs; },
        wall: function () { return wallMs; },
        bootTime: function () { return wallMs - 5000; },
        crashKey: function () { return 0; },
        alive: function () { return true; },
        probe: function (cb) { cb({ run: 'run-1', pid: 4242, state: 'active', result: 'success', code: '', status: '', started: true }); },
        systemState: function (cb) { cb('running'); },
        recmgrLoaded: function () { return true; },
        log: function () {},
    });
    await runTick(watch1);
    nowMs += 100;
    wallMs += 100;
    var h = await runTick(watch1);
    var afterProve = cf.readRecord();
    ok('healthy run confirms and promotes trial -> proven',
        h.action === 'confirmed' && afterProve.proven === true && afterProve.trial === false,
        JSON.stringify({ h: h, rec: afterProve }));

    /* 3. Crash while proven (crashThreshold=1) -> disarms immediately and
     *    schedules restart when recmgr loaded carlife. */
    var started = 0;
    var crashWatch = cf.makeRecovery(recovery.Recovery, {
        bootId: 'boot-1111',
        now: function () { return nowMs; },
        wall: function () { return wallMs; },
        bootTime: function () { return wallMs - 5000; },
        crashKey: function () { return 0; },
        alive: function () { return false; },
        probe: function (cb) { cb({ run: 'run-2', pid: 0, state: 'failed', result: 'signal', code: '2', status: '11', started: true }); },
        systemState: function (cb) { cb('running'); },
        start: function (cb) { started++; cb(null); },
        recmgrLoaded: function () { return true; },
        log: function () {},
    });
    var cr = await runTick(crashWatch);
    var afterCrash = cf.readRecord();
    ok('carlife crash disarms immediately and disables record',
        cr.action === 'crash' && cr.restore === 'restored' && !fs.existsSync(cf.ENV_FILE) &&
        afterCrash.enabled === false && afterCrash.by === 'recovery',
        JSON.stringify({ cr: cr, rec: afterCrash, envExists: fs.existsSync(cf.ENV_FILE) }));

    /* Next boot with same lib SHA stays disabled (stock). */
    var rec2 = cf.makeRecovery(recovery.Recovery, {
        bootId: 'boot-2222',
        bootStep: true,
        now: function () { return nowMs; },
        wall: function () { return wallMs; },
        bootTime: function () { return wallMs - 5000; },
        crashKey: function () { return 0; },
        log: function () {},
    });
    cf.ensureRecord();
    var boot2 = await runDecide(rec2);
    ok('same lib SHA stays disabled after recovery', boot2.action === 'idle' && !fs.existsSync(cf.ENV_FILE), JSON.stringify(boot2));

    /* 4. Updated lib (new SHA-256) resets to enabled on trial. */
    fs.writeFileSync(fakeLib, 'ELF-coverfix-v2');
    var rNew = cf.ensureRecord();
    ok('new lib SHA resets to enabled trial', rNew.enabled === true && rNew.trial === true && rNew.proven === false, JSON.stringify(rNew));
    var rec3 = cf.makeRecovery(recovery.Recovery, {
        bootId: 'boot-3333',
        bootStep: true,
        now: function () { return nowMs; },
        wall: function () { return wallMs; },
        bootTime: function () { return wallMs - 5000; },
        crashKey: function () { return 0; },
        log: function () {},
    });
    var boot3 = await runDecide(rec3);
    ok('new lib SHA arms on next boot', boot3.action === 'armed' && fs.existsSync(cf.ENV_FILE), JSON.stringify(boot3));

    /* 5. Trial boot ending with shutdown-carlife failed -> next boot disarms at
     *    threshold 1. */
    fs.writeFileSync(path.join(stateDir, 'shutdown-carlife'), 'boot-3333 failed crash ran up 15\n');
    var rec4 = cf.makeRecovery(recovery.Recovery, {
        bootId: 'boot-4444',
        bootStep: true,
        now: function () { return nowMs; },
        wall: function () { return wallMs; },
        bootTime: function () { return wallMs - 5000; },
        crashKey: function () { return 0; },
        log: function () {},
    });
    var boot4 = await runDecide(rec4);
    ok('failed trial boot disarms on next boot (threshold 1)',
        boot4.action === 'restored' && !fs.existsSync(cf.ENV_FILE) && cf.readRecord().enabled === false,
        JSON.stringify({ boot4: boot4, rec: cf.readRecord() }));

    /* 5b. Trial boot ending with a head-unit crash restart while carlife was
     *     still running (own=false) still disarms at 1 failed boot (CarLife's
     *     own unproven threshold 1, not recovery.js's 3). */
    fs.writeFileSync(fakeLib, 'ELF-coverfix-trial-thresh');
    cf.ensureRecord();
    var rec5a = cf.makeRecovery(recovery.Recovery, {
        bootId: 'boot-5a',
        bootStep: true,
        now: function () { return nowMs; },
        wall: function () { return wallMs; },
        bootTime: function () { return wallMs - 5000; },
        crashKey: function () { return 5; },
        log: function () {},
    });
    await runDecide(rec5a);
    fs.writeFileSync(path.join(stateDir, 'shutdown-carlife'), 'boot-5a running crash ran up 20\n');
    var rec5b = cf.makeRecovery(recovery.Recovery, {
        bootId: 'boot-5b',
        bootStep: true,
        now: function () { return nowMs; },
        wall: function () { return wallMs; },
        bootTime: function () { return wallMs - 5000; },
        crashKey: function () { return 5; },
        log: function () {},
    });
    var boot5b = await runDecide(rec5b);
    ok('trial boot with head-unit crash restart (own=false) disarms at threshold 1',
        boot5b.action === 'restored' && !fs.existsSync(cf.ENV_FILE) && cf.readRecord().enabled === false,
        JSON.stringify({ boot5b: boot5b, rec: cf.readRecord() }));

    /* 5c. Healthy boot that ends with no shutdown mark while recmgr's crash
     *     table grew (5 -> 7) counts as unknown=1 instead of clearing to 0. */
    try { fs.unlinkSync(path.join(stateDir, 'shutdown-carlife')); } catch (e) {}
    fs.writeFileSync(fakeLib, 'ELF-coverfix-crashkey');
    cf.ensureRecord();
    cf.markProven();
    var recCk1 = cf.makeRecovery(recovery.Recovery, {
        bootId: 'boot-ck1',
        bootStep: true,
        now: function () { return nowMs; },
        wall: function () { return wallMs; },
        bootTime: function () { return wallMs - 5000; },
        crashKey: function () { return 5; },
        log: function () {},
    });
    await runDecide(recCk1);
    var stCk = JSON.parse(fs.readFileSync(cf.STATE_FILE, 'utf8'));
    stCk.arm.confirmed = true;
    fs.writeFileSync(cf.STATE_FILE, JSON.stringify(stCk) + '\n');
    var recCk2 = cf.makeRecovery(recovery.Recovery, {
        bootId: 'boot-ck2',
        bootStep: true,
        now: function () { return nowMs; },
        wall: function () { return wallMs + 120000; },
        bootTime: function () { return wallMs + 115000; },
        crashKey: function () { return 7; },
        log: function () {},
    });
    await runDecide(recCk2);
    var stAfterCk = JSON.parse(fs.readFileSync(cf.STATE_FILE, 'utf8'));
    ok('healthy boot with no mark + recmgr crashKey growth (5 -> 7) records unknown=1',
        stAfterCk.unknown === 1 && stAfterCk.fails === 0,
        JSON.stringify({ fails: stAfterCk.fails, unknown: stAfterCk.unknown }));
    /* 5c 留下 unknown=1 和一个未确认的武装：清掉，免得下一个场景把它算成
     * 「连续第二次没有记录」而直接关闭。 */
    try { fs.unlinkSync(cf.STATE_FILE); } catch (e) {}

    /* 6. recmgr-seen gate: on a boot where recmgr has not loaded carlife's
     *    restart entry (the install boot — list newer than the boot), a fresh
     *    trial lib is not armed; carlife stays stock and the record stays
     *    enabled for the next boot. */
    fs.writeFileSync(fakeLib, 'ELF-coverfix-gate');
    cf.ensureRecord();
    fs.utimesSync(recmgrConf, BOOT_SEC + 3600, BOOT_SEC + 3600);
    var recGate = cf.makeRecovery(recovery.Recovery, {
        bootId: 'boot-gate',
        bootStep: true,
        now: function () { return nowMs; },
        wall: function () { return wallMs; },
        bootTime: function () { return wallMs - 5000; },
        crashKey: function () { return 0; },
        log: function () {},
    });
    var bootGate = await runDecide(recGate);
    ok('recmgr entry not loaded this boot: deferred, carlife stays stock, record kept',
        bootGate.action === 'deferred' && !fs.existsSync(cf.ENV_FILE) && cf.readRecord().enabled === true,
        JSON.stringify({ bootGate: bootGate, rec: cf.readRecord(), env: fs.existsSync(cf.ENV_FILE) }));
    var actGate = cf.onActivate();
    ok('onActivate defers while recmgr has not loaded carlife',
        actGate === 'deferred' && !fs.existsSync(cf.ENV_FILE), actGate);
    fs.utimesSync(recmgrConf, BOOT_SEC - 3600, BOOT_SEC - 3600);

    /* 7. Activate / deactivate lifecycle & absent carlife skip. */
    fs.writeFileSync(fakeLib, 'ELF-coverfix-v3');
    var act = cf.onActivate();
    ok('onActivate arms new lib without touching carlife', act === 'armed' && fs.existsSync(cf.ENV_FILE), act);
    cf.onDeactivate();
    ok('onDeactivate cleans env, record and state',
        !fs.existsSync(cf.ENV_FILE) && !fs.existsSync(cf.RECORD_FILE) && !fs.existsSync(cf.STATE_FILE));

    fs.unlinkSync(fakeBin);
    var actAbsent = cf.onActivate();
    ok('absent /usr/bin/carlife skips cleanly', actAbsent === 'skipped' && !fs.existsSync(cf.ENV_FILE), actAbsent);

    /* Cleanup */
    try { fs.rmSync ? fs.rmSync(tmp, { recursive: true, force: true }) : null; } catch (e) {}
    process.stdout.write(fails ? fails + ' FAILED\n' : 'all passed\n');
    process.exit(fails ? 1 : 0);
})().catch(function (e) {
    console.error(e.stack || e);
    process.exit(1);
});
