#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* carlife_probe — 只读收集百度 CarLife 在车机上的情况，供 Save logs 打包
 * （collect-logs.sh），为以后的 CarLife 仪表地图补丁做准备。只读，不改车机。
 *
 *   node carlife_probe.js report <dir>
 *       日志服务的用户即可读的部分，写进 dir：
 *       carlife-processes.txt  全部进程（pid、名称、uid、内存、线程数、所属单元、
 *                              命令行），名称、命令行或单元像 CarLife 的标出
 *       carlife-usr-bin.txt    /usr/bin、/usr/sbin（carplay、aapd 所在）的全部文件，
 *                              开头提到 CarLife 的 ELF 标出
 *       carlife-files.txt      系统目录里名字像 CarLife 的文件：大小、权限、
 *                              修改时间、是否 ELF
 *       carlife-units.txt      全部 systemd 单元，以及像 CarLife 的单元的
 *                              unit 文件和属性
 *       carlife-journal.txt    这次开机日志里提到 CarLife 的行，和像 CarLife
 *                              的单元自己的日志
 *       carlife-usb.txt        USB 设备和接口（厂商、产品、类、驱动；不含序列号）
 *       carlife-net.txt        网卡计数、TCP/UDP/Unix 套接字表
 *       carlife-config.txt     名字像 CarLife 的配置或状态文本文件的内容
 *
 *   snapshotParts()（logs_extra.js snapshot 以 root 调用）
 *       carlife-root.txt       只有 root 能读的：映射了 CarLife 库或名字像
 *                              CarLife 的进程的可执行文件、映射的代码段模块、
 *                              打开的文件和套接字、线程名
 *       carlife-vsomeip.txt    vsomeip 配置里 CarLife 服务（0xfb70、0xfb71）
 *                              和 ProjectedModeGuiding（0xfb35）的条目
 *
 *   node carlife_probe.js binaries <dir> <outdir>
 *       把上面找到的 CarLife 可执行文件和库 gzip 后放进 outdir（固件文件，
 *       不含个人信息，不经过脱敏），总量不超过 BIN_BUDGET；清单 carlife-bin.txt
 *       写在 outdir 旁边，放不下或读不了的在里面写明，以便用 SSH 另行拷贝。
 *
 * 每一步有时间和数量上限，失败只影响它自己那一部分。WOC_LOGS_ROOT 给每个
 * 读取的路径加前缀（测试用）。Node 8，无依赖。 */
var fs = require('fs');
var path = require('path');
var cp = require('child_process');
var crypto = require('crypto');

var ROOT = process.env.WOC_LOGS_ROOT || '';
var NAME = /carlife|car_life|clife|baidu|bdcl/i;
/* CarLife 的 SOME/IP 服务：BaiduCarLifeManager 0xfb70、CarLifeMp 0xfb71；
 * 投屏导航 ProjectedModeGuiding 0xfb35。 */
var SERVICES = /0x0*fb70|0x0*fb71|0x0*fb35|\b64368\b|\b64369\b|\b64309\b|carlife|baidu/i;
var WALK = [
    ['/bin', 1], ['/sbin', 1], ['/usr/bin', 1], ['/usr/sbin', 1], ['/usr/libexec', 2], ['/usr/lib', 3],
    ['/lib', 2], ['/opt', 4], ['/etc', 4], ['/usr/share', 2], ['/var/opt', 3], ['/var/lib', 3]
];
var SKIP = /^\/var\/opt\/(waze-on-cluster|cluster-render|mgu-deploy|public)(\/|$)/;
var WALK_MAX = 60000;
var WALK_MS = 10000;
var CMD_MS = 20000;
var JOURNAL_LINES = 4000;
var UNIT_LINES = 3000;
var CONFIG_FILES = 12;
var CONFIG_MAX = 64 * 1024;
var BIN_BUDGET = 6 * 1024 * 1024;
var BIN_SOURCE_MAX = 80 * 1024 * 1024;
var GZIP_MS = 30000;
/* Save logs 整体限时 120 秒（logs.js），这里各步合起来留出余量。 */
var JOURNAL_MS = 25000;
var BIN_MS = 30000;
var SYSTEMCTL = process.env.WOC_SYSTEMCTL || 'systemctl';
var JOURNALCTL = process.env.WOC_JOURNALCTL || 'journalctl';

function r(p) { return ROOT + p; }
function iso(ms) { return new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z'); }
/* 读到文件末尾或 max 字节。/proc 下的伪文件一次 read 往往只给一页（约 4 KiB），
 * 要循环读；按小块分配，读多少占多少内存。 */
var CHUNK = 32 * 1024;
function readText(file, max) {
    max = max || 65536;
    try {
        var fd = fs.openSync(file, 'r'), parts = [], total = 0;
        try {
            while (total < max) {
                var b = Buffer.alloc(Math.min(CHUNK, max - total)), n = fs.readSync(fd, b, 0, b.length, null);
                if (n <= 0) break;
                parts.push(n === b.length ? b : b.slice(0, n));
                total += n;
            }
        } finally { fs.closeSync(fd); }
        return Buffer.concat(parts, total).toString('utf8');
    } catch (e) { return null; }
}
function oneLine(s) { return s === null ? '' : String(s).replace(/\s+$/, ''); }
function write(dir, name, lines) {
    fs.writeFileSync(path.join(dir, name), (Array.isArray(lines) ? lines.join('\n') : lines) + '\n', { mode: 0o640 });
}
/* 每一部分单独保护：出错只在它的文件里写原因。 */
function part(dir, name, fn) {
    var out;
    try { out = fn(); } catch (e) { out = ['(failed: ' + (e.code || e.message) + ')']; }
    if (out !== null) write(dir, name, out);
}
function run(cmd, args, ms) {
    var res = cp.spawnSync(cmd, args, { cwd: '/', encoding: 'utf8', timeout: ms || CMD_MS, killSignal: 'SIGKILL',
        maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    if (res.error) return { ok: false, text: '(' + cmd + ': ' + (res.error.code || res.error.message) + ')' };
    return { ok: res.status === 0, text: res.stdout || '', err: String(res.stderr || '').trim().slice(0, 300) };
}
function sh(script, ms) { return run('/bin/sh', ['-c', script], ms); }
function quote(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }

/* ---- 进程 ------------------------------------------------------------------ */

function pids() {
    try { return fs.readdirSync(r('/proc')).filter(function (n) { return /^\d+$/.test(n); }).sort(function (a, b) { return a - b; }); }
    catch (e) { return []; }
}
function statusField(text, key) {
    var m = new RegExp('^' + key + ':\\s*(.*)$', 'm').exec(text || '');
    return m ? m[1].trim() : '';
}
function proc(pid) {
    var base = r('/proc/' + pid);
    var status = readText(base + '/status', 8192);
    if (status === null) return null;
    var cmd = readText(base + '/cmdline', 8192);
    var cgroup = readText(base + '/cgroup', 4096) || '';
    var unit = '';
    var m = /\/([^\/\n]+\.(service|scope))(\/|\n|$)/.exec(cgroup);
    if (m) unit = m[1];
    return {
        pid: pid, name: statusField(status, 'Name'), uid: statusField(status, 'Uid').split(/\s+/)[0],
        gid: statusField(status, 'Gid').split(/\s+/)[0], groups: statusField(status, 'Groups'),
        rss: statusField(status, 'VmRSS'), threads: statusField(status, 'Threads'), ppid: statusField(status, 'PPid'),
        unit: unit, argv: cmd ? cmd.split('\0').filter(function (a, i, all) { return a || i < all.length - 1; }) : []
    };
}
/* 按进程名、程序文件名和所属单元判断，不看其余参数：否则本工具自己
 * （carlife_probe.js）和收集日志的 shell 也会被当成 CarLife。 */
function looksCarLife(p) {
    if (String(p.pid) === String(process.pid) || p.argv.some(function (a) { return /carlife_probe|collect-logs/.test(a); })) return false;
    return NAME.test(p.name) || NAME.test(path.basename(p.argv[0] || '')) || NAME.test(p.unit);
}

function processesText() {
    var out = ['-- 全部进程（* 名称、命令行或单元像 CarLife）', 'pid ppid uid gid name rss threads unit | cmdline'];
    pids().forEach(function (pid) {
        var p = proc(pid);
        if (!p) return;
        out.push((looksCarLife(p) ? '* ' : '  ') + [p.pid, p.ppid, p.uid, p.gid, p.name, p.rss.replace(/\s+/g, ''),
            p.threads, p.unit || '-'].join(' ') + ' | ' + p.argv.join(' ').slice(0, 600));
    });
    return out;
}

/* ---- 文件 ------------------------------------------------------------------ */

function isElf(file) {
    try {
        var fd = fs.openSync(file, 'r');
        try { var b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); return b.toString('latin1') === '\x7fELF'; }
        finally { fs.closeSync(fd); }
    } catch (e) { return null; }
}
/* 系统目录里名字像 CarLife 的文件，每项 { path, size, mode, mtime, elf }。 */
function findFiles() {
    var found = [], seen = 0, start = Date.now(), cut = '';
    function walk(dir, depth) {
        if (cut) return;
        if (SKIP.test(dir)) return;
        var names;
        try { names = fs.readdirSync(r(dir)); } catch (e) { return; }
        for (var i = 0; i < names.length; i++) {
            if (++seen > WALK_MAX) { cut = 'more than ' + WALK_MAX + ' entries'; return; }
            if (Date.now() - start > WALK_MS) { cut = 'past ' + WALK_MS + ' ms'; return; }
            var p = (dir === '/' ? '' : dir) + '/' + names[i], st;
            try { st = fs.lstatSync(r(p)); } catch (e) { continue; }
            if (NAME.test(names[i]) || NAME.test(p)) {
                var item = { path: p, size: st.size, mode: (st.mode & 0o7777).toString(8), mtime: iso(st.mtime.getTime()),
                    kind: st.isDirectory() ? 'dir' : st.isSymbolicLink() ? 'link' : st.isFile() ? 'file' : 'other' };
                if (item.kind === 'link') { try { item.target = fs.readlinkSync(r(p)); } catch (e) { /* gone */ } }
                if (item.kind === 'file') item.elf = isElf(r(p));
                found.push(item);
            }
            if (st.isDirectory() && depth > 0) walk(p, depth - 1);
        }
    }
    WALK.forEach(function (w) { walk(w[0], w[1]); });
    return { files: found, cut: cut };
}
function filesText(found) {
    var out = ['-- 名字像 CarLife 的文件（' + WALK.map(function (w) { return w[0]; }).join(' ') + '）' + (found.cut ? '，查找在 ' + found.cut + ' 时中止' : '')];
    found.files.forEach(function (f) {
        out.push([f.kind, f.mode, f.size, f.mtime, f.elf ? 'ELF' : '-', f.path + (f.target ? ' -> ' + f.target : '')].join(' '));
    });
    if (!found.files.length) out.push('(none)');
    return out;
}
/* 名字像 CarLife 的配置或状态文本（不是 ELF、不太大、能读的普通文件）。 */
function configText(found) {
    var out = [], n = 0;
    found.files.forEach(function (f) {
        if (n >= CONFIG_FILES || f.kind !== 'file' || f.elf || f.size > CONFIG_MAX || /\.(so|png|jpg|res|pbw|rgba|ttf|bin|db)(\.|$)/i.test(f.path)) return;
        var t = readText(r(f.path), CONFIG_MAX);
        if (t === null || /\0/.test(t)) return;
        n++;
        out.push('==== ' + f.path + ' (' + f.size + ' bytes)', t.replace(/\s+$/, ''), '');
    });
    return out.length ? out : ['(none)'];
}

/* ---- systemd 与日志 ---------------------------------------------------------- */

function unitsText() {
    var all = run(SYSTEMCTL, ['list-units', '--all', '--no-pager', '--plain', '--no-legend']);
    var files = run(SYSTEMCTL, ['list-unit-files', '--no-pager', '--plain', '--no-legend']);
    var names = {};
    (all.text + '\n' + files.text).split('\n').forEach(function (l) {
        var u = l.trim().split(/\s+/)[0];
        if (u && NAME.test(u)) names[u] = true;
    });
    var out = ['-- 像 CarLife 的单元: ' + (Object.keys(names).join(' ') || '(none)')];
    Object.keys(names).forEach(function (u) {
        out.push('==== systemctl cat ' + u, oneLine(run(SYSTEMCTL, ['cat', '--no-pager', u]).text));
        out.push('==== systemctl show ' + u, oneLine(run(SYSTEMCTL, ['show', '--no-pager', '-p',
            'Id,ActiveState,SubState,MainPID,ExecMainStartTimestamp,NRestarts,Result,User,Group,ExecStart,Environment,' +
            'Requires,Wants,After,Before,BindsTo,PartOf,TriggeredBy,FragmentPath,DropInPaths', u]).text));
    });
    out.push('==== systemctl list-units --all', oneLine(all.text));
    out.push('==== systemctl list-unit-files', oneLine(files.text));
    return { lines: out, units: Object.keys(names) };
}
function journalText(units) {
    var out = ['-- 这次开机日志里提到 CarLife 的行（最后 ' + JOURNAL_LINES + ' 行）'];
    var g = sh(JOURNALCTL + ' -b -o short-precise --no-pager 2>/dev/null | grep -i -E ' + quote('carlife|car_life|baidu|clife|bdcl') +
        ' | tail -n ' + JOURNAL_LINES, JOURNAL_MS);
    out.push(oneLine(g.text) || '(none)');
    units.forEach(function (u) {
        out.push('==== journalctl -b -u ' + u + '（最后 ' + UNIT_LINES + ' 行）');
        out.push(oneLine(sh(JOURNALCTL + ' -b -o short-precise --no-pager -u ' + quote(u) + ' 2>/dev/null | tail -n ' + UNIT_LINES).text) || '(none)');
    });
    return out;
}

/* ---- USB 与网络 -------------------------------------------------------------- */

function usbText() {
    var base = r('/sys/bus/usb/devices'), names, out = ['-- USB 设备和接口（不含序列号）'];
    try { names = fs.readdirSync(base).sort(); } catch (e) { return ['(' + e.code + ')']; }
    var DEV = ['idVendor', 'idProduct', 'manufacturer', 'product', 'bDeviceClass', 'bDeviceSubClass', 'bDeviceProtocol',
        'speed', 'version', 'bNumConfigurations', 'bConfigurationValue', 'configuration'];
    var IFACE = ['bInterfaceNumber', 'bAlternateSetting', 'bInterfaceClass', 'bInterfaceSubClass', 'bInterfaceProtocol', 'bNumEndpoints', 'interface'];
    names.forEach(function (n) {
        var d = path.join(base, n), keys = n.indexOf(':') >= 0 ? IFACE : DEV, vals = [];
        keys.forEach(function (k) {
            var v = readText(path.join(d, k), 256);
            if (v !== null) vals.push(k + '=' + v.trim());
        });
        var drv = '';
        try { drv = path.basename(fs.readlinkSync(path.join(d, 'driver'))); } catch (e) { /* none */ }
        var net = '';
        try { net = fs.readdirSync(path.join(d, 'net')).join(','); } catch (e) { /* none */ }
        out.push(n + ': ' + vals.join(' ') + (drv ? ' driver=' + drv : '') + (net ? ' net=' + net : ''));
    });
    return out;
}
function netText() {
    var out = [];
    ['dev', 'tcp', 'tcp6', 'udp', 'udp6', 'unix'].forEach(function (f) {
        var t = readText(r('/proc/net/' + f), 2 * 1024 * 1024);
        out.push('==== /proc/net/' + f, t === null ? '(unreadable)' : oneLine(t));
    });
    var ip = run('ip', ['-o', 'addr']);
    out.push('==== ip -o addr', oneLine(ip.text) || '(none)');
    return out;
}

/* carplay 和 aapd 所在的目录（/usr/bin）整个列出来：CarLife 的进程多半也在这里，
 * 名字未必带 carlife。每个 ELF 只看开头 SCAN_HEAD 字节（动态字符串表一般在这里），
 * 提到 CarLife 的标星。有总时限。 */
var SCAN_HEAD = 256 * 1024;
var SCAN_MS = 10000;
var SCAN_WORDS = /baiducarlife|carlife/i;
function binDirText() {
    var out = [], start = Date.now(), cut = false;
    ['/usr/bin', '/usr/sbin'].forEach(function (d) {
        var names;
        try { names = fs.readdirSync(r(d)).sort(); } catch (e) { out.push('==== ' + d, '(' + e.code + ')'); return; }
        out.push('==== ' + d + '（* 开头 ' + SCAN_HEAD + ' 字节里提到 CarLife）');
        names.forEach(function (n) {
            var p = d + '/' + n, st;
            try { st = fs.lstatSync(r(p)); } catch (e) { return; }
            var mark = ' ', note = '';
            if (st.isSymbolicLink()) { try { note = ' -> ' + fs.readlinkSync(r(p)); } catch (e) { /* gone */ } }
            else if (st.isFile() && isElf(r(p))) {
                note = ' ELF';
                if (Date.now() - start > SCAN_MS) cut = true;
                else {
                    var head = readText(r(p), SCAN_HEAD);
                    if (head !== null && SCAN_WORDS.test(head)) mark = '*';
                }
            }
            out.push(mark + ' ' + (st.mode & 0o7777).toString(8) + ' ' + st.size + ' ' + iso(st.mtime.getTime()) + ' ' + p + note);
        });
    });
    if (cut) out.push('(查看文件开头在 ' + SCAN_MS + ' ms 时停止，之后的 ELF 没有查)');
    return out;
}

function report(dir) {
    var found = { files: [], cut: '' };
    part(dir, 'carlife-processes.txt', processesText);
    part(dir, 'carlife-usr-bin.txt', binDirText);
    try { found = findFiles(); } catch (e) { found.cut = 'failed: ' + (e.code || e.message); }
    part(dir, 'carlife-files.txt', function () { return filesText(found); });
    part(dir, 'carlife-config.txt', function () { return configText(found); });
    var units = [];
    part(dir, 'carlife-units.txt', function () { var u = unitsText(); units = u.units; return u.lines; });
    part(dir, 'carlife-journal.txt', function () { return journalText(units); });
    part(dir, 'carlife-usb.txt', usbText);
    part(dir, 'carlife-net.txt', netText);
}

/* ---- root：进程映射与 vsomeip 配置 -------------------------------------------- */

/* 映射了 CarLife 库或名字像 CarLife 的进程。stub 库是服务端，proxy 是调用方。 */
function rootText() {
    var out = ['-- 映射了 CarLife 库或名字像 CarLife 的进程（只有 root 能读的部分）'], mains = [], proxies = [], any = false;
    pids().forEach(function (pid) {
        var p = proc(pid);
        if (!p) return;
        var base = r('/proc/' + pid), maps = readText(base + '/maps', 4 * 1024 * 1024) || '';
        var mods = {}, hits = [];
        maps.split('\n').forEach(function (l) {
            var m = /^\S+ (\S{4}) \S+ \S+ \d+\s+(\/.*)$/.exec(l);
            if (!m) return;
            if (m[1].indexOf('x') >= 0) mods[m[2]] = true;
            if (NAME.test(m[2]) && hits.indexOf(m[2]) < 0) hits.push(m[2]);
        });
        if (!hits.length && !looksCarLife(p)) return;
        any = true;
        var exe = '';
        try { exe = fs.readlinkSync(base + '/exe'); } catch (e) { exe = '(' + e.code + ')'; }
        var role = hits.some(function (h) { return /stub/i.test(h); }) ? '服务端（stub）' : hits.length ? '调用方（proxy）' : '名字匹配';
        /* 服务端和名字匹配的进程排在前面：文件有 64 KiB 上限，截断只截到调用方。 */
        var sec = role === '调用方（proxy）' ? proxies : mains;
        sec.push('', '==== pid ' + pid + ' ' + p.name + ' — ' + role);
        sec.push('exe: ' + exe);
        if (exe && exe.charAt(0) === '/') {
            try {
                var st = fs.statSync(r(exe));
                sec.push('exe-size: ' + st.size + ' exe-mtime: ' + iso(st.mtime.getTime()) + ' exe-sha256: ' + sha256(r(exe)));
            } catch (e) { sec.push('exe-stat: (' + e.code + ')'); }
        }
        sec.push('uid ' + p.uid + ' gid ' + p.gid + ' groups ' + p.groups + ' unit ' + (p.unit || '-') + ' rss ' + p.rss + ' threads ' + p.threads);
        sec.push('cmdline: ' + p.argv.join(' '));
        sec.push('cwd: ' + (function () { try { return fs.readlinkSync(base + '/cwd'); } catch (e) { return '(' + e.code + ')'; } })());
        hits.forEach(function (h) { sec.push('carlife-map: ' + h); });
        /* 只调用 CarLife 接口的进程（导航、HMI 等）只记上面几行，免得撑满 64 KiB。 */
        if (role === '调用方（proxy）') return;
        Object.keys(mods).sort().forEach(function (m) { sec.push('lib: ' + m); });
        var fds = [];
        try {
            fs.readdirSync(base + '/fd').forEach(function (fd) {
                try { fds.push(fd + ' -> ' + fs.readlinkSync(base + '/fd/' + fd)); } catch (e) { /* closed */ }
            });
        } catch (e) { fds.push('(' + e.code + ')'); }
        fds.sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); }).forEach(function (f) { sec.push('fd ' + f); });
        var tasks = {};
        try {
            fs.readdirSync(base + '/task').forEach(function (t) {
                var c = oneLine(readText(base + '/task/' + t + '/comm', 64));
                tasks[c] = (tasks[c] || 0) + 1;
            });
        } catch (e) { /* gone */ }
        sec.push('threads: ' + Object.keys(tasks).sort().map(function (c) { return c + (tasks[c] > 1 ? '×' + tasks[c] : ''); }).join(', '));
    });
    out = out.concat(mains, proxies);
    if (!any) out.push('(none)');
    return out;
}
function sha256(file) {
    var h = crypto.createHash('sha256'), fd = fs.openSync(file, 'r'), b = Buffer.alloc(1 << 20), n;
    try { while ((n = fs.readSync(fd, b, 0, b.length, null)) > 0) h.update(b.slice(0, n)); } finally { fs.closeSync(fd); }
    return h.digest('hex');
}
/* vsomeip 配置里提到 CarLife 或投屏导航服务的 JSON 条目（向上找到最近的对象）。 */
function vsomeipText() {
    var out = ['-- /etc/vsomeip 里提到 CarLife（0xfb70、0xfb71）或 ProjectedModeGuiding（0xfb35）的配置'], files = [];
    (function walk(d, depth) {
        var names;
        try { names = fs.readdirSync(r(d)); } catch (e) { return; }
        names.forEach(function (n) {
            var p = d + '/' + n, st;
            try { st = fs.lstatSync(r(p)); } catch (e) { return; }
            if (st.isDirectory() && depth > 0) walk(p, depth - 1);
            else if (st.isFile() && /\.json$/.test(n) && st.size < 1024 * 1024) files.push(p);
        });
    })('/etc/vsomeip', 3);
    files.sort().forEach(function (f) {
        var t = readText(r(f), 1024 * 1024);
        if (t === null || !SERVICES.test(t)) return;
        var json = null;
        try { json = JSON.parse(t); } catch (e) { /* 不是标准 JSON：按行 */ }
        var hits = [];
        if (json) {
            /* 数组的元素（策略、应用、服务各一条）整条记下，其余往下找。 */
            (function find(v, trail, inArray) {
                if (hits.length >= 80) return;
                if (v && typeof v === 'object') {
                    var s = JSON.stringify(v);
                    if (!SERVICES.test(s)) return;
                    if (Array.isArray(v)) { v.forEach(function (k, i) { find(k, trail + '[' + i + ']', true); }); return; }
                    var deeper = Object.keys(v).filter(function (k) { return v[k] && typeof v[k] === 'object' && SERVICES.test(JSON.stringify(v[k])); });
                    if (inArray || !deeper.length) { hits.push(trail + ' ' + s.slice(0, 1500)); return; }
                    deeper.forEach(function (k) { find(v[k], trail + '.' + k, false); });
                }
            })(json, '$', false);
        } else {
            t.split('\n').forEach(function (l, i) { if (SERVICES.test(l) && hits.length < 80) hits.push('line ' + (i + 1) + ': ' + l.trim().slice(0, 400)); });
        }
        out.push('==== ' + f);
        hits.forEach(function (h) { out.push(h); });
    });
    if (out.length === 1) out.push('(none)');
    return out;
}
/* logs_extra.js snapshot 用：[文件名, 返回文本的函数]。 */
function snapshotParts() {
    return [
        ['carlife-root.txt', function () { return rootText().join('\n') + '\n'; }],
        ['carlife-vsomeip.txt', function () { return vsomeipText().join('\n') + '\n'; }],
    ];
}

/* ---- 二进制文件 --------------------------------------------------------------- */

/* 要拷贝的文件：root 部分找到的 exe 和名字像 CarLife 的映射库，进程命令行里
 * 的绝对路径，以及系统目录里名字像 CarLife 的 ELF 文件。可执行文件在前。 */
function candidates(dir) {
    var exes = [], libs = [], others = null;
    function add(list, p) { if (p && p.charAt(0) === '/' && exes.indexOf(p) < 0 && libs.indexOf(p) < 0 && (!others || others.indexOf(p) < 0)) list.push(p); }
    var rootTxt = readText(path.join(dir, 'carlife-root.txt'), 4 * 1024 * 1024) || '', proxy = false;
    rootTxt.split('\n').forEach(function (l) {
        if (/^==== pid /.test(l)) proxy = l.indexOf('调用方（proxy）') >= 0;
        var m = /^exe: (\/\S+)/.exec(l);
        /* 只调用 CarLife 接口的进程（如 NavController）不拷它的可执行文件。 */
        if (m && !proxy && !/\(deleted\)$/.test(l)) add(exes, m[1]);
        m = /^carlife-map: (\/\S+)/.exec(l);
        if (m) add(libs, m[1]);
    });
    var procs = readText(path.join(dir, 'carlife-processes.txt'), 4 * 1024 * 1024) || '';
    procs.split('\n').forEach(function (l) {
        var m = /^\* .*? \| (\/\S+)/.exec(l);
        if (m) add(exes, m[1]);
    });
    var files = readText(path.join(dir, 'carlife-files.txt'), 4 * 1024 * 1024) || '';
    files.split('\n').forEach(function (l) {
        var m = /^file \S+ \d+ \S+ ELF (\/\S+)$/.exec(l);
        if (m) add(/\.so(\.|$)/.test(m[1]) ? libs : exes, m[1]);
    });
    /* /usr/bin 里开头提到 CarLife、名字却不像的 ELF 放在最后：调用 CarLife 接口的
     * 程序也会提到它，不该挤掉上面的文件。 */
    others = [];
    (readText(path.join(dir, 'carlife-usr-bin.txt'), 4 * 1024 * 1024) || '').split('\n').forEach(function (l) {
        var m = /^\* \S+ \d+ \S+ (\/\S+) ELF$/.exec(l);
        if (m) add(others, m[1]);
    });
    return exes.concat(libs, others);
}
function binaries(dir, outdir) {
    var out = ['-- CarLife 的可执行文件和库（gzip，总量上限 ' + BIN_BUDGET + ' 字节，限时 ' + BIN_MS + ' ms）'], used = 0, start = Date.now();
    var list = candidates(dir);
    if (!list.length) out.push('(没有找到候选文件)');
    list.forEach(function (p, i) {
        if (Date.now() - start > BIN_MS) { out.push('skip ' + p + ' (超时，请用 SSH 拷贝)'); return; }
        var src = r(p), st;
        try { st = fs.statSync(src); } catch (e) { out.push('skip ' + p + ' (' + e.code + ')'); return; }
        if (!st.isFile()) { out.push('skip ' + p + ' (不是普通文件)'); return; }
        if (st.size > BIN_SOURCE_MAX) { out.push('skip ' + p + ' (' + st.size + ' 字节，太大，请用 SSH 拷贝)'); return; }
        /* 可执行文件压缩后一般不小于原来的五分之一：明显放不下的不必先压。 */
        if (used + st.size / 5 > BIN_BUDGET) { out.push('skip ' + p + ' (' + st.size + ' 字节，超出总量，请用 SSH 拷贝)'); return; }
        var sum;
        try { sum = sha256(src); } catch (e) { out.push('skip ' + p + ' (' + e.code + '，请用 SSH 以 root 拷贝)'); return; }
        try { fs.mkdirSync(outdir, 0o750); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        var name = ('00' + i).slice(-2) + '-' + p.replace(/^\//, '').replace(/\//g, '_') + '.gz', dest = path.join(outdir, name);
        var fd = fs.openSync(dest, 'w', 0o640), res;
        try {
            res = cp.spawnSync('gzip', ['-c', src], { stdio: ['ignore', fd, 'pipe'], timeout: GZIP_MS, killSignal: 'SIGKILL' });
        } finally { fs.closeSync(fd); }
        var size = 0;
        try { size = fs.statSync(dest).size; } catch (e) { /* gone */ }
        if (res.error || res.status !== 0) {
            try { fs.unlinkSync(dest); } catch (e) { /* gone */ }
            out.push('skip ' + p + ' (gzip ' + (res.error ? res.error.code : 'exit ' + res.status) + ')');
        } else if (used + size > BIN_BUDGET) {
            fs.unlinkSync(dest);
            out.push('skip ' + p + ' (' + st.size + ' 字节，压缩后 ' + size + '，超出总量，请用 SSH 拷贝) sha256 ' + sum);
        } else {
            used += size;
            out.push('kept ' + name + ' <- ' + p + ' (' + st.size + ' 字节，压缩后 ' + size + ') sha256 ' + sum);
        }
    });
    try { fs.rmdirSync(outdir); } catch (e) { /* 有文件，或没建 */ }
    /* 清单放在 outdir 旁边；没有放进去的文件时不留 outdir。 */
    write(path.dirname(outdir), 'carlife-bin.txt', out);
    return out;
}

if (require.main === module) {
    var cmd = process.argv[2], dir = process.argv[3];
    if (cmd === 'report' && dir) report(dir);
    else if (cmd === 'binaries' && dir && process.argv[4]) binaries(dir, process.argv[4]);
    else if (cmd === 'snapshot' && dir) snapshotParts().forEach(function (p) {
        var t;
        try { t = p[1](); } catch (e) { t = '(failed: ' + (e.code || e.message) + ')\n'; }
        fs.writeFileSync(path.join(dir, p[0]), t, { mode: 0o640 });
    });
    else {
        process.stderr.write('usage: carlife_probe.js report <dir> | snapshot <dir> | binaries <dir> <outdir>\n');
        process.exit(2);
    }
}

module.exports = { readText: readText, report: report, snapshotParts: snapshotParts, binaries: binaries, candidates: candidates, NAME: NAME, BIN_BUDGET: BIN_BUDGET };
