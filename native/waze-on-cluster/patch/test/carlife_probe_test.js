#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
/* carlife_probe.js：在仿造的车机目录（WOC_LOGS_ROOT）上收集 CarLife 的进程、
 * 文件、单元、日志、USB、网络、root 才能读的进程映射和 vsomeip 配置，并按
 * 总量上限拷贝 gzip 后的可执行文件和库。 */
'use strict';
var assert = require('assert');
var cp = require('child_process');
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var tmp = require('./tmp.js');

var dir = tmp.dir();
var U = path.join(dir, 'unit');
function put(p, text, mode) {
    var f = path.join(U, p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text, { mode: mode || 0o644 });
    return f;
}
function link(p, target) {
    var f = path.join(U, p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.symlinkSync(target, f);
}
var ELF = Buffer.concat([Buffer.from('\x7fELF', 'latin1'), Buffer.alloc(4096, 7)]);
put('usr/bin/carlifeservice', ELF, 0o755);
put('usr/bin/NavController', ELF, 0o755);
put('usr/bin/a4aservice', Buffer.concat([ELF, Buffer.from('libde.bmw.infotainment.a4a.baiducarlife.stub.someip.so\0')]), 0o755);
put('usr/bin/ls', ELF, 0o755);
put('usr/lib/libde.bmw.infotainment.a4a.baiducarlife.stub.someip.so.3.1.12-1.9', ELF);
put('usr/lib/libde.bmw.infotainment.a4a.baiducarlife.proxy.someip.so.3.1.12-1.9', ELF);
put('usr/lib/libunrelated.so', ELF);
put('etc/carlife/carlife.conf', 'video_width=1280\nvideo_height=720\ncluster=0\n');
put('usr/share/icons/General_CarLife_Icon.png', 'PNG');
put('var/opt/waze-on-cluster/carlife-ours.txt', 'ours');   /* 自己的目录不查 */
put('etc/vsomeip/5000_5000/vsomeip_security.json', JSON.stringify({ security: { policies: [
    { credentials: { uid: 1234, gid: 1234 }, allow: { offers: [{ service: '0xfb70', instances: ['0x80'] }] } },
    { credentials: { uid: 5000, gid: 5000 }, allow: { requests: [{ service: '0xfb1b' }] } }] } }));
put('etc/vsomeip/other.json', JSON.stringify({ applications: [{ name: 'unrelated', id: '0x1' }] }));

/* 进程 100：CarLife 服务端；200：只调用 CarLife 接口的导航；300：无关 */
function proc(pid, name, uid, unit, argv, maps) {
    put('proc/' + pid + '/status', 'Name:\t' + name + '\nPPid:\t1\nUid:\t' + uid + '\t' + uid + '\t' + uid + '\t' + uid + '\nGid:\t' + uid +
        '\t' + uid + '\t' + uid + '\t' + uid + '\nGroups:\t' + uid + ' 44\nVmRSS:\t  20480 kB\nThreads:\t3\n');
    put('proc/' + pid + '/cmdline', argv.join('\0') + '\0');
    put('proc/' + pid + '/cgroup', '1:name=systemd:/system.slice/' + unit + '\n');
    put('proc/' + pid + '/maps', maps.map(function (m, i) {
        return (0x1000 * i).toString(16) + '-' + (0x1000 * i + 0x1000).toString(16) + ' r-xp 00000000 08:01 ' + (10 + i) + '      ' + m;
    }).join('\n') + '\n');
    link('proc/' + pid + '/exe', argv[0]);
    fs.mkdirSync(path.join(U, 'proc', pid, 'fd'), { recursive: true });
    fs.mkdirSync(path.join(U, 'proc', pid, 'task', pid), { recursive: true });
    put('proc/' + pid + '/task/' + pid + '/comm', name + '\n');
}
/* 映射表远大于一次读的块：CarLife 的库排在最后也要读到 */
var filler = [];
for (var i = 0; i < 2000; i++) filler.push('/usr/lib/libfiller' + i + '.so');
proc('100', 'carlifeservice', 1234, 'carlife.service', ['/usr/bin/carlifeservice', '--mode', 'wired'],
    ['/usr/bin/carlifeservice'].concat(filler, ['/usr/lib/libunrelated.so', '/usr/lib/libde.bmw.infotainment.a4a.baiducarlife.stub.someip.so.3.1.12-1.9']));
link('proc/100/fd/3', '/dev/bus/usb/001/002');
link('proc/100/fd/4', 'socket:[4242]');
proc('200', 'NavController', 5000, 'navcontroller.service', ['/usr/bin/NavController'],
    ['/usr/bin/NavController', '/usr/lib/libde.bmw.infotainment.a4a.baiducarlife.proxy.someip.so.3.1.12-1.9']);
proc('300', 'sshd', 0, 'sshd.service', ['/usr/sbin/sshd', '-D'], ['/usr/sbin/sshd']);
proc('400', 'node', 63000, 'waze-on-cluster-logs.service', ['/usr/bin/node', '/var/opt/waze-on-cluster/current/carlife_probe.js', 'report', '/tmp/x'],
    ['/usr/bin/node']);

put('sys/bus/usb/devices/1-1/idVendor', '05ac\n');
put('sys/bus/usb/devices/1-1/idProduct', '12a8\n');
put('sys/bus/usb/devices/1-1/product', 'iPhone\n');
put('sys/bus/usb/devices/1-1/serial', 'SECRET-SERIAL-123\n');
put('sys/bus/usb/devices/1-1:1.2/bInterfaceClass', 'ff\n');
put('sys/bus/usb/devices/1-1:1.2/interface', 'carlife\n');
put('proc/net/tcp', '  sl  local_address rem_address   st\n   0: 0100007F:1F90 00000000:0000 0A\n');
put('proc/net/unix', 'Num RefCount Protocol Flags Type St Inode Path\n0000: 00000002 00000000 00010000 0001 01 4242 /run/carlife.sock\n');

var bin = path.join(dir, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\ncase "$1" in\n' +
    '  list-units) echo "carlife.service loaded active running Baidu CarLife"; echo "sshd.service loaded active running SSH" ;;\n' +
    '  list-unit-files) echo "carlife.service enabled"; echo "sshd.service enabled" ;;\n' +
    '  cat) echo "# /lib/systemd/system/$3"; echo "ExecStart=/usr/bin/carlifeservice" ;;\n' +
    '  show) echo "Id=$6"; echo "MainPID=100" ;;\nesac\n', { mode: 0o755 });
fs.writeFileSync(path.join(bin, 'journalctl'), '#!/bin/sh\ncase " $* " in\n' +
    '  *" -u carlife.service "*) echo "Dec 01 carlifeservice[100]: unit line" ;;\n' +
    '  *) echo "Dec 01 carlifeservice[100]: CarLife connected"; echo "Dec 01 sshd[300]: unrelated" ;;\nesac\n', { mode: 0o755 });

var ENV = Object.assign({}, process.env, { WOC_LOGS_ROOT: U, WOC_SYSTEMCTL: path.join(bin, 'systemctl'), WOC_JOURNALCTL: path.join(bin, 'journalctl') });
var PROBE = path.join(__dirname, '..', 'carlife_probe.js');
var OUT = path.join(dir, 'out');
fs.mkdirSync(OUT);
function node(args) { return cp.execFileSync(process.execPath, [PROBE].concat(args), { env: ENV, encoding: 'utf8' }); }
function read(name) { return fs.readFileSync(path.join(OUT, name), 'utf8'); }
var passed = 0;
function ok(name, fn) { fn(); passed++; console.log('ok   ' + name); }

ok('分块读到文件末尾，/proc 伪文件也读全', function () {
    var probe = require('../carlife_probe.js');
    assert(fs.statSync(path.join(U, 'proc/100/maps')).size > 64 * 1024);
    assert.strictEqual(probe.readText(path.join(U, 'proc/100/maps'), 1 << 20), fs.readFileSync(path.join(U, 'proc/100/maps'), 'utf8'));
    assert.strictEqual(probe.readText(path.join(U, 'proc/100/maps'), 100).length, 100, '到上限为止');
    if (fs.existsSync('/proc/self/maps')) {
        var full = fs.readFileSync('/proc/self/maps', 'utf8').split('\n').length;
        assert(Math.abs(probe.readText('/proc/self/maps', 1 << 20).split('\n').length - full) < 5, '/proc/self/maps 读全');
    }
});
node(['report', OUT]);
node(['snapshot', OUT]);

ok('进程表：全部进程，像 CarLife 的标星', function () {
    var t = read('carlife-processes.txt');
    assert(/^\* 100 1 1234 1234 carlifeservice 20480kB 3 carlife\.service \| \/usr\/bin\/carlifeservice --mode wired$/m.test(t), t);
    assert(/^  300 1 0 0 sshd /m.test(t), t);
    assert(/^  400 1 63000 63000 node /m.test(t), '本工具自己不算 CarLife');
});
ok('/usr/bin：全部列出，开头提到 CarLife 的 ELF 标星', function () {
    var t = read('carlife-usr-bin.txt');
    assert(/^\* [0-7]+ \d+ \S+ \/usr\/bin\/a4aservice ELF$/m.test(t), t);
    assert(/^  [0-7]+ 4100 \S+ \/usr\/bin\/ls ELF$/m.test(t) && /^  [0-7]+ 4100 \S+ \/usr\/bin\/NavController ELF$/m.test(t), t);
});
ok('文件：名字像 CarLife 的文件，标出 ELF，跳过本工具的目录', function () {
    var t = read('carlife-files.txt');
    assert(/^file [0-7]+ 4100 \S+ ELF \/usr\/bin\/carlifeservice$/m.test(t), t);
    assert(/ELF \/usr\/lib\/libde\.bmw\.infotainment\.a4a\.baiducarlife\.stub/.test(t), t);
    assert(/- \/usr\/share\/icons\/General_CarLife_Icon\.png$/m.test(t), t);
    assert(!/waze-on-cluster/.test(t) && !/NavController/.test(t), t);
});
ok('配置：名字像 CarLife 的文本文件的内容，不含图片和库', function () {
    var t = read('carlife-config.txt');
    assert(/==== \/etc\/carlife\/carlife\.conf/.test(t) && /video_width=1280/.test(t), t);
    assert(!/PNG|\.so/.test(t), t);
});
ok('单元：像 CarLife 的单元的 unit 文件、属性和日志', function () {
    var t = read('carlife-units.txt');
    assert(/像 CarLife 的单元: carlife\.service$/m.test(t), t);
    assert(/==== systemctl cat carlife\.service\n# \/lib\/systemd\/system\/carlife\.service/.test(t), t);
    var j = read('carlife-journal.txt');
    assert(/CarLife connected/.test(j) && !/sshd/.test(j), j);
    assert(/==== journalctl -b -u carlife\.service[^\n]*\nDec 01 carlifeservice\[100\]: unit line/.test(j), j);
});
ok('USB：设备和接口，不含序列号', function () {
    var t = read('carlife-usb.txt');
    assert(/^1-1: idVendor=05ac idProduct=12a8 product=iPhone$/m.test(t), t);
    assert(/^1-1:1\.2: bInterfaceClass=ff interface=carlife$/m.test(t), t);
    assert(!/SECRET-SERIAL/.test(t), t);
});
ok('网络：套接字表', function () {
    var t = read('carlife-net.txt');
    assert(/==== \/proc\/net\/unix\n[\s\S]*\/run\/carlife\.sock/.test(t), t);
});
ok('root：服务端进程的 exe、库、文件和线程；只调用接口的进程只记映射', function () {
    var t = read('carlife-root.txt');
    assert(/==== pid 100 carlifeservice — 服务端（stub）\nexe: \/usr\/bin\/carlifeservice\nexe-size: 4100 exe-mtime: \S+ exe-sha256: [0-9a-f]{64}/.test(t), t);
    assert(/^lib: \/usr\/lib\/libunrelated\.so$/m.test(t) && /^fd 3 -> \/dev\/bus\/usb\/001\/002$/m.test(t) && /^fd 4 -> socket:\[4242\]$/m.test(t), t);
    assert(/^threads: carlifeservice$/m.test(t), t);
    assert(/==== pid 200 NavController — 调用方（proxy）/.test(t) && /carlife-map: \/usr\/lib\/libde\.bmw\.infotainment\.a4a\.baiducarlife\.proxy/.test(t), t);
    var nav = t.slice(t.indexOf('pid 200'));
    assert(!/^lib: /m.test(nav) && !/^fd /m.test(nav), nav);
    assert(!/sshd/.test(t) && !/pid 400/.test(t), t);
});
ok('vsomeip：CarLife 服务的策略条目，不含无关配置', function () {
    var t = read('carlife-vsomeip.txt');
    assert(/==== \/etc\/vsomeip\/5000_5000\/vsomeip_security\.json\n\$\.security\.policies\[0\] \{"credentials":\{"uid":1234/.test(t), t);
    assert(!/0xfb1b|other\.json/.test(t), t);
});
ok('二进制：exe 在前，CarLife 的库随后，gzip 后内容不变，清单写明 sha256', function () {
    var BIN = path.join(dir, 'bin-out');
    node(['binaries', OUT, BIN]);
    var m = fs.readFileSync(path.join(dir, 'carlife-bin.txt'), 'utf8');
    var kept = m.split('\n').filter(function (l) { return /^kept /.test(l); });
    assert(/^kept 00-usr_bin_carlifeservice\.gz <- \/usr\/bin\/carlifeservice \(4100 字节/.test(kept[0]), m);
    assert(kept.some(function (l) { return /baiducarlife\.stub/.test(l); }) && kept.some(function (l) { return /baiducarlife\.proxy/.test(l); }), m);
    assert(!/NavController|libunrelated|usr\/bin\/ls/.test(m), m);
    assert(/^kept 0\d-usr_bin_a4aservice\.gz /m.test(kept[kept.length - 1]), '名字不像的放在最后');
    assert(zlib.gunzipSync(fs.readFileSync(path.join(BIN, '00-usr_bin_carlifeservice.gz'))).equals(ELF));
});
ok('二进制：超出总量的文件不放进去，写明原因', function () {
    var big = put('usr/bin/carlife-big', Buffer.concat([ELF, require('crypto').randomBytes(9 * 1024 * 1024)]), 0o755);
    fs.writeFileSync(path.join(OUT, 'carlife-files.txt'), 'file 755 1 x ELF /usr/bin/carlife-big\n');
    fs.writeFileSync(path.join(OUT, 'carlife-root.txt'), '');
    fs.writeFileSync(path.join(OUT, 'carlife-processes.txt'), '');
    fs.writeFileSync(path.join(OUT, 'carlife-usr-bin.txt'), '');
    var BIN = path.join(dir, 'bin-big');
    node(['binaries', OUT, BIN]);
    var m = fs.readFileSync(path.join(dir, 'carlife-bin.txt'), 'utf8');
    assert(/^skip \/usr\/bin\/carlife-big \(\d+ 字节，压缩后 \d+，超出总量，请用 SSH 拷贝\) sha256 [0-9a-f]{64}$/m.test(m), m);
    assert(!fs.existsSync(BIN), '没有可放的文件时不建目录');
    fs.unlinkSync(big);
});
ok('logs_extra.js snapshot 带上 CarLife 的 root 部分', function () {
    var S = path.join(dir, 'snap');
    fs.mkdirSync(S);
    cp.execFileSync(process.execPath, [path.join(__dirname, '..', 'logs_extra.js'), 'snapshot', S], { env: ENV });
    assert(/carlifeservice — 服务端（stub）/.test(fs.readFileSync(path.join(S, 'carlife-root.txt'), 'utf8')));
    assert(fs.existsSync(path.join(S, 'carlife-vsomeip.txt')));
});
console.log(passed + '/' + passed + ' passed');
