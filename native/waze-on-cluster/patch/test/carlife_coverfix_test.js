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

process.env.WOC_STATE_DIR = stateDir;
process.env.WOC_PRELOAD_DIR = runDir;
process.env.WOC_CARLIFE = fakeBin;
process.env.WOC_CARLIFE_LIB = fakeLib;
process.env.WOC_PASSWD = fakePasswd;
process.env.WOC_SYSTEMCTL = fakeSystemctl;
process.env.WOC_SIN_DIR = sinDir;
process.env.WOC_PATCH_SOCK = path.join(shmDir, 'patch.sock');
process.env.WOC_CMDLINE = fakeCmdline;
process.env.WOC_RECOVERY_HEALTHY_MS = '50';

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
    var wallMs = Date.UTC(2026, 12 - 1, 4, 8, 0, 0);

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

    /* 6. Activate / deactivate lifecycle & absent carlife skip. */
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
