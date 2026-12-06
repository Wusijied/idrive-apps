# Changelog

## Unreleased

## 0.14.43

修复简洁 HUD 风格 2 和风格 3 底部第 3 行（剩余公里）超出 200 安全区下边界导致无法显示的问题。

## 0.14.42

到达时间卡增加独立“剩余公里”第三行，固定显示在剩余时间下方。

到达时间卡三行文字增加轻微行距并采用稍粗字重，提升高亮状态下的辨识度。

## 0.14.41

底部到达时间插件可显示剩余公里数；简洁 HUD 标签与数值间距更紧凑，三种风格均支持同步缩小或放大文字。

## 0.14.40

顶部转向和底部到达插件支持分别调整透明度，到达信息改为紧凑行距；普通 HUD 与仪表盘插件的独立缩放现在直接更新图层显示尺寸。

## 0.14.39

CarLife 切到音乐等非地图页面、只在顶部显示导航浮窗时，仪表地图自动暂停并退回原厂画面（连续两次检测一致才切换），切回地图后自动恢复；期间简洁 HUD 继续取帧。简洁 HUD 在没有地图红绿灯卡片时，读取顶部导航浮窗里的红绿灯倒计时。

## 0.14.38

简洁 HUD 识别并排的多盏方向红绿灯（左转、直行、右转），逐盏两帧确认；巡航时在右侧并排显示，导航时优先显示与当前转向对应的那一盏；绿灯无倒计时的「注意」也会显示。CarLife 裁切默认改为 `1920x720:auto`：约每 1.5 秒检测一次地图卡片（右侧分屏、左侧分屏、全屏），连续两次一致才切换，检测失败时退回 `706,84,1200,528`；CarPlay 和 Android Auto 的裁切不受影响。

## 0.14.37

修复 CarLife 仪表地图花屏：在 OAP 中途打开开关时，CarLife 早已发过的 SPS/PPS 现在也会被缓存并补在第一个关键帧前面，缺参数集时不再推送关键帧；FIFO 管道从 64 KB 加大到 1 MB，1920×720 关键帧不再被截断。按实测截图更新 CarLife 裁切：右侧分屏默认 `1920x720:706,84,1200,528`，左侧分屏与全屏预设同步更新。CarLife 关键帧采样改为默认关闭（`carlife_sample_path` 留空），需要时手动设置路径即可开启。

## 0.14.36

同步上游 0.14.27–0.14.29：开机恢复在正常开车和 Store 重启后保留补丁（CarPlay/Android Auto 开机失败阈值改为已验证 5 次、试用 3 次）；Android Auto 崩溃重启后保留触控和旋钮输入；按车机自身软件发布的位置读取仪表编码；不支持没有 vsomeip 3 的车机软件。CarLife 保持更严格的开机失败阈值（试用 1 次、已验证 2 次），并按上游方式用 recmgr 崩溃表识别没有关机记录的复位。

## 0.14.35

新增 CarLife 关键帧自动采样：CarLife 出流后每 5 秒抓 1 帧完整 1920×720 关键帧，上限 5 分钟 / 60 帧 / 10 MB，存放在内存盘 `/run/waze-on-cluster/carlife-samples.h264`；保存日志时原样打进 `woc-logs-*.tar.gz`，便于离线分析裁切区域。这些帧是未脱敏的主屏画面（含地图与位置），分享日志包前请留意；`carlife_sample_path` 留空即关闭采样。

## 0.14.34

CarLife 仪表投屏改为免重启实时开关：通过 `patchd` 读写状态标志文件，由 OAP 应用内的 CarLife 分区一键开启/关闭（封面防闪烁保持常开）；同步将默认 `carlife_src_crop` 修正为等比 `1076×476`，并修复多规则裁剪日志打印。

## 0.14.33

修复 0.14.31/0.14.32 实车上 CarLife 收到封面更新后主线程被自带 Seccomp 白名单以 `SIGSYS` 杀掉、30 秒看门狗超时重启车机的问题：移除不在 CarLife 白名单内的 `msync` 与 `fchmod`，改用白名单内的 `access` + `strnlen` 与 `chmod`；同步修正 `VideoPlayerStub` 四个视频钩子的 `int` 返回值透传，并在构建阶段加入导入符号白名单自检防止复发。

## 0.14.32

修复 0.14.31 实车上 CarLife 挂起、连崩导致车机重启的问题。CarLife 内存旁路库里所有钩子的自旋锁改为非阻塞「拿不到就跳过」：CarLife 的通道运行在实时优先级（PREEMPT 内核），原来的忙等自旋会让被抢占的持锁线程饿死高优先级线程（优先级反转），30 秒喂不了看门狗被强制中止。新增 recmgr 门禁：recmgr 本次开机还没加载 CarLife 的重启白名单时（装机那次开机）不启用旁路，CarLife 跑原厂并推迟到下次开机，避免崩溃无保护触发车机重启。H.264 视频旁路改为默认关闭，仪表封面防闪烁保持开启。

## 0.14.31

CarLife 仪表地图投屏与封面防闪烁：通过同一 `LD_PRELOAD` 内存库非阻塞旁路 CarLife 主屏 H.264 视频流至仪表解码管线，新增独立 `carlife_src_crop`（默认裁分屏右侧地图区，支持分屏左/右与全屏预设且不干扰 Android Auto 裁剪）；同时去重 CarLife 音乐封面路径，解决歌词更新导致的仪表封面闪烁。沿用 CarPlay/Android Auto 同级 `recmgr` 白名单与启动试用期/崩溃回滚保护。

CarLife 的 DLT 导航诊断只留带载荷的转向和电子眼行，略去 1Hz 转发包装，保留时长从约 1 分钟拉长到约 6 分钟，更容易抓到电子眼与限速。

## 0.14.30

仪表地图导航时新增顶部转向卡片和底部到达时间提示；导航结束或仪表地图关闭时清除。

同步上游 0.14.25–0.14.26 与 cluster-render 0.8.19–0.8.21：时钟回拨时补丁与启动恢复仍按白名单放行(需 mgu-deploy 0.8.35)；F 系 HUD(480×240)自动适配;cluster-render 新增 cutout、服务消失前 30 秒日志与 iDrive7 计时防护。

CarLife 的转向和电子眼引导行在 DLT 诊断里单独留存，不被其视频解码日志挤掉。

## 0.14.29

CarLife 诊断仅保留 DLT 日志，保存日志时不再打包程序文件或收集进程、USB 与网络信息。

## 0.14.28

保存日志时只读收集百度 CarLife 的进程、程序文件、服务、日志、USB 和网络情况，以及 DLT 里 CarLife 的行，为以后支持 CarLife 仪表地图做准备。CarLife 的程序文件压缩后放进日志包，总量不超过 6 MB。

简洁 HUD 绘制箭头时仅扫描裁剪区，复用扫描行和投屏识别缓冲，并减少整帧像素拷贝，并清理未触发的路口图与通道探测代码。

## 0.14.27

普通 HUD 地图的顶部羽化宽度减半，顶部的转向箭头和距离更清楚。

## 0.14.26

简洁 HUD 记录定位通道的字段和有效性，不写入经纬度或路名。新增路段查询被拒绝或超时时退回基础查询。

简洁 HUD 在车机提供的路段转角与转向指令一致时绘制驶入和驶出路径，其他情况沿用原来的箭头。终点距离未知时，结束导航不再因下一转向距离很近而显示方格旗。

## 0.14.25

同步上游 0.14.22–0.14.24，降低视频解码、缩放和日志采集的资源开销，修复 ID7 视频队列计时和冷启动校时前的恢复判断。

简洁 HUD 直接用实车认可的方式查询导航，少一次失败的请求。原生导航接管后停止 Maps on cluster 的导航查询。当前车道和转向位置差 25 米以内时视为同一路口，减少车道时有时无。

## 0.14.20

调整环岛箭头，出口编号 1–9 显示在圆孔内。即将抵达终点时显示方格旗，确认到达后保留旗帜和到达提示。

诊断捕捉满五分钟自动停止后，车机后台会保存日志压缩包，可以稍后在「日志」页面下载。

## 0.14.19

简洁 HUD 改用和 Maps on cluster 相同的方式向车机查询导航转向，开始导航后不用再等 Maps on cluster 连上才进入导航显示。

修复一条车道同时能走三个方向、或方向组合不常见时，车道箭头缩成几个很小的箭头挤在左上角。现在只画一个满格箭头，优先显示要走的方向。

## 0.14.18

合入上游视频优化，地图不可见时每秒只生成一张画面，返回时显示最新帧。简洁 HUD 仍可从完整的 CarPlay 帧识别巡航和导航提醒。

羽化和简洁 HUD 设置沿用驾驶员档案，写入时核对当前档案。

修复地图降到每秒一帧时简洁 HUD 跳过略早到达的画面，减少红绿灯、限速和抓拍提醒闪灭。简洁 HUD 服务与地图输出使用车机同一调度组。

## R·仪表导航版本历史

## 0.14.17

简洁 HUD 日志新增导航查询诊断：应用端每次导航查询的事件数、事件类型和不可靠事件数在变化时记录，查询中断 3 秒以上、因原生已有数据而暂停时也记录；定位街道名兜底的查询结果单独记录。

简洁 HUD 收到导航引导后先提交首帧，随后补上当前路名和投屏提醒。日志记录首帧生成时刻。

收紧简洁 HUD 风格 2、3 导航时主箭头与转向提示、目标路名和车道之间的留白。

简洁 HUD 连续两帧从百度投屏读到“抓拍”且没有限速牌时，在限速的位置闪烁相机图标。读到限速时沿用原有显示。巡航时给数字电子眼的小牌预留空间，避免贴住路名。导航数据暂时停更时仍会确认新提示，已确认的图标按定时器闪烁。

日志压缩包文件名和 `incidents.txt` 采用北京时间（UTC+08:00）。`time.txt` 同时列出两种时区，旧版 UTC 压缩包仍可下载。

## 0.14.16

放大简洁 HUD 巡航时的车道箭头并拉长分隔线，多车道仍按可用宽度自动调整。

修复巡航时 HUD 一阵一阵消失。仪表投屏帧过期时只清掉从画面识别的红绿灯、限速和电子眼，车机给的路名和车道照常显示；车机确认 CarPlay 第二屏断开后立即清除投屏状态，未收到断开信号时，连续 60 秒无新帧也会清除。日志记录每段过期的帧龄和恢复时刻。

## 0.14.15

风格 1 的限速牌改成和风格 2、3 一样的红圈白底黑字。

限速牌两种都读：整个仪表投屏里红圈白底黑字的牌，以及画面中下部红圈深色底的牌，白底优先，导航和巡航一样。白底牌旁边带“即将抓拍”或距离的按电子眼处理，不算当前限速。

简洁 HUD 从百度地图仪表投屏识别电子眼卡片（“即将抓拍”），读出电子眼限速和距离。限速位置照常显示当前路段限速，电子眼限速画成叠在右上角的小限速牌并闪烁，距离写在旁边；当前限速未知或和电子眼相同时，限速牌本身闪烁。“即将抓拍”或距离行被遮住一行时仍按电子眼处理，不会当成当前路段限速。电子眼限速牌按 HUD 定时器亮灭，不受导航数据更新频率影响。连续两帧读到同一个限速才显示。导航数据暂时停更时，HUD 仍会读取投屏帧，在卡片消失或图像过期后清除电子眼。日志记录电子眼出现和消失。

简洁 HUD 巡航时显示车机给出的当前车道，小号画在路名和红绿灯之间；车机没有车道时不显示。日志记录巡航车道的查询结果。

简洁 HUD 从百度地图仪表投屏识别竖排红绿灯卡片（灯在上、倒计时在下），之前只识别横排。画面里同时有几张红绿灯卡片时，取离画面中心最近的那张，之前这种情况不显示。

## 0.14.14

车机标为公交车道的车道显示灰色公交图标。车机推荐从公交车道走当前转向时，点亮箭头并加公交角标。停车验证新增两个公交车道场景。

## 0.14.13

简洁 HUD 只接受风格 1、2、3。已保存的有效编号直接使用新版同编号的版式，无效值回到风格 1，其他驾驶员设置继续保留。三个风格的主转向箭头统一使用白色箭尖到银蓝灰箭尾的渐变。

## 0.14.12

简洁 HUD 改用硬朗实心转向箭头，按设计稿几何数据绘制。组合车道箭头只点亮要走的那一支，其余方向变暗；非推荐车道，以及箭头里没有当前转向的车道，整个显示为灰色。风格 4 按方案 D 重新排版。

简洁 HUD 默认使用风格 2。加粗风格 2 顶部的当前道路名，加粗并提亮其下方的分隔线。

## 0.14.11

巡航时限速牌、当前路名和红绿灯倒计时按同一条水平中线垂直居中。风格 3 和风格 5 的推荐车道色块两侧各留出几个像素，不再贴住车道虚实线。

## 0.14.10

CarPlay 导航时，如果车机导航接口未提供当前路名，简洁 HUD 使用原厂定位提供的街道名。

修复开始导航时 HUD 闪一下。车机导航接口偶尔返回一次空事件表，现在空表持续 1.5 秒才结束导航。

## 0.14.9

合并原生和应用车道数据时允许同方向转向的位置相差最多 5 米。原生车道缺少所有箭头时继续查询应用端，并记录车机当前车道接口的查询结果。

修复车机当前车道接口的解码，按转向位置筛选车道，并单独记录车机标记为不可信的车道。现在只有车道区段和当前转向位置对得上时才使用，避免显示别的路口的车道；标为不可信的车道单独记录日志。

修复拥堵红线导致的限速漏检。巡航模式在 HUD 安全区底部将限速和放大的当前路名居中排列，红绿灯倒计时放在右侧。

## 0.14.8

新增简洁 HUD 风格 5 和风格 6，采用新的转向箭头，车道宽度随数量调整。

简洁 HUD 在百度地图巡航时从仪表投屏识别红绿灯和限速，沿用所选风格的位置。宝马接口提供当前路名时也会显示。

## 0.14.7

简洁 HUD 的辅助导航查询超时后立即重试。原生桥接清理过期会话时保留仍在等待回复的导航查询。

## 0.14.6

简洁 HUD 分别显示转向距离和全程剩余里程。环岛箭头加出口圈号，补齐分岔和变道箭头，并读取车机提供的到达时刻和当前车道。放大风格 3、4 的动作提示和当前路名，并将这两种风格的整体字号限制在 100% 以内。风格 4 通过车道卡片高亮指示推荐车道。

简洁 HUD 通过宝马导航的独立路名接口显示当前道路。车机未提供路名时继续显示转向和距离。

## 上游版本历史
## 0.14.29

The cluster coding is read as the head unit's own software publishes it, not from a fixed place in the coding data, so cars whose coding data is laid out differently (older software, other coding versions) are recognised as the cluster they are coded with. Save logs names the cluster the same way.

On head-unit software without vsomeip 3 (2019 software), Maps on cluster says Not supported on this head unit and patches nothing.

## 0.14.28

Android Auto started again after a crash keeps touch and iDrive controller input.

## 0.14.27

A patch stays on through normal drives and the Store's restarts: a start in which CarPlay or Android Auto ran its patch healthy for a minute counts as a good start, with or without a shutdown record and whatever the head unit's clock read, unless a crash restarted the head unit, and a restart the Store asks for never counts. Boot recovery turns a patch off after five failed starts (three for a patch not yet proven on the car), and at CarPlay's second crash it sees in one start (the first for a patch not yet proven). Restart loops are caught: crashes, restart records, and starts that reset before the patch ran a healthy minute.

## 0.14.26

The HUD map fits the F Series HUD (480x240) once the cluster renderer finds it: the map is placed again for the HUD size the renderer reports when it reconnects.

## 0.14.25

When the car's clock is behind the time the deploy tool last wrote the head unit's restart list (the clock was set back, or reset by a battery disconnect), CarPlay starts again after something other than the tool killed it (such as running out of memory), and Android Auto after it ends, instead of staying off until the next start.

## 0.14.24

On cold starts where the head unit's wall clock is set a few seconds into boot, boot recovery waits briefly for the clock before counting the previous start and arming the patch, so normal parked stops with no shutdown record stay recognised and do not remove a working CarPlay or Android Auto patch.

## 0.14.23

The cluster and HUD map flush late paced frames and idle frames on time on iDrive 7 instead of waiting for the next packet to arrive.

## 0.14.22

Maps on the cluster and HUD use less CPU, memory, and flash wear while streaming and idling, with faster HUD and hosted-map scaling, smaller installed binaries, and fixes for mismatched-size frames, hosted-map scaling warnings, and Save logs memory spikes.

## 0.14.21

The cluster and HUD map update with lower latency and less CPU and flash wear, and installing or updating patches runs faster and handles clock jumps more reliably.

## 0.14.20

Android Auto reads the copy of aapd.conf with the cluster geometry in
place of `/etc/aapd.conf` without a change to aapd's code, so an aapd
build whose path to that file looks different is no longer refused.
Android Auto is refused only where a part the map needs is not found;
an aapd build whose place to ask for the map again on reconnect is in a
form the patch does not know is patched without it. A downgrade to an
earlier release leaves Android Auto as it ships until that release plans
its own patch.

## 0.14.19

A car whose cluster coding cannot be read is patched as a car coded 7,
on trial. A car coded otherwise is not patched and its Status says why:
on a cluster coded 9 or 10 CarPlay and Android Auto show the map
themselves (`Built in`; an earlier patch of ours goes back so theirs
takes over), a car coded 0 has no cluster display, and on any other
cluster the map's slot, made for the one coded 7, does not fit. A patch
made for another coding than the car now reads is planned again at the
next head-unit start, and on such a car it goes. After a car software
update replaces CarPlay or aapd, they run as they ship until the next
install or Patch, which drops an earlier release's backup of the
replaced build and patches the new one.

Android Auto is patched on aapd builds without the place where the map
is asked for as the phone sets the cluster display up. There, the map
does not come back after the phone reconnects until a route starts it.

## 0.14.18

On a car not coded for the CarPlay cluster map, a map patch that CarPlay's
Patch button applied with a release before 0.11.0 stays on after updating;
it showed `Not supported on this car` until Patch was pressed again.

A patch stays on when the head unit goes off with no shutdown record (a
power cut, or a switch-off whose record was lost) and stays off 3 minutes
or more, also after a short drive; a patch that keeps the head unit
restarting is still removed. Save logs includes a log of how
each head-unit start was counted, kept across restarts.

## 0.14.17

While the map is not seen (the cluster showing other content in its
slot or the slot locked, the HUD giving way to BMW's lists, or the app
hosting it hiding it, also a cluster theme on a page without the map),
the head unit makes one map picture a second instead of one for every
frame and sends none, and the HUD map is not scaled. The phone's stream is
still decoded, so the map is back with its newest picture the moment it
is seen again; with the cluster-render released with it, that picture is
the first one the cluster draws.

## 0.14.16

A map setting the app saves for one driver profile goes into that
profile's settings only; one made for another driver than the one in use
is not saved. While any driver has own settings, a map setting from an
earlier Maps on cluster is not saved either: update the app. Settings
saved by earlier versions stay as they are.

## 0.14.15

The map service runs in the head unit's slice for standard services, level
with the HMI.

## 0.14.14

Android Auto: Patch, Remove patch, Zoom and the turn card take effect at
the next head-unit start (**Restart head unit**), so Android Auto's
touchscreen and iDrive controller keep working after them. Several can be
changed before that restart; changing one back to what already runs leaves
nothing waiting.

## 0.14.13

The patch and recovery services run in the head unit's slice for standard
services, and the journal keeper in its slice for background work, so none
of them takes CPU time ahead of the HMI.

## 0.14.12

The tests build with the cluster renderer's iDrive 7 log-level handling
left out, as the map feed test does not use it. Nothing changes on the car.

## 0.14.11

The map's frames go to the cluster renderer through shared memory where
the renderer takes them, which takes less CPU for each frame. The receive
and decode threads wait without waking while no stream comes.

## 0.14.10

The tests run at once: `make test` takes about a minute and a half instead
of about 18, with the same checks. Nothing changes on the car.

## 0.14.9

Building from source retries a failed package download and shows its
error.

## 0.14.8

The tests remove their temporary files and stop the processes they start
however a run ends, also when it fails or is interrupted.

## 0.14.7

CarPlay's cluster map works on cars where removing or updating
another CarPlay safe-area tool left `Changed by another tool`; restart the
head unit after updating.

## 0.14.6

Uses about 10 MB less of the head unit's memory: the diagnostic DLT
capture now runs inside the patch service instead of a service of its own.
Boot recovery and the journal keeper stay separate.

## 0.14.5

A cluster theme app that draws with layers only can show the map inside its
theme, under its frame and readouts, with a cluster-render release after 0.8.1. The
map goes back to its own place when the theme hides, ends it or exits.
The map's layer says it is the hosted map, so the theme's frame stays over
it. A host whose place the map cannot be drawn in leaves the map in its
own place. Nothing else changes.

## 0.14.4

The rollback and Android Auto tests pass when run side by side or on a busy
machine, and the rollback test also checks this version as the release it
becomes.

## 0.14.3

The patch checks the places it edits, not the whole file: a carplay or
aapd of a known version whose file differs only elsewhere, as on another
firmware image, gets the cluster map like any other. Save logs shows which
part of such a file differs.
A patch you removed with Remove patch stays removed after a car software
update too, until you press Patch. A version whose patch fails its own
check is not tried again at each head-unit start.

## 0.14.2

Installing or updating turns the CarPlay and Android Auto map patches on
by itself for every car software version it can check, with no Patch press
and no more `Untested version`; a version new to your car is removed again
by itself if the head unit then fails to start. A patch you removed stays
removed.

## 0.14.1

The Wi-Fi band test waits for each sample to finish, so it passes on a
busy machine too.

## 0.14.0

Android Auto: the cluster map starts at every connection, also after you
leave the car and get back in, without a route planned.
记录简洁 HUD 车道接收、解码和路口匹配结果，便于通过车机日志定位车道缺失。

## 0.13.9

避免旧画面在结束导航后回显。缺少原生车道时允许应用补充同一路口的车道，修复最大字号下的 ETA 裁切以及环岛和目的地箭头。停车验证在车辆移动、驻车制动松开、状态超时或应用断开时退出。

## 0.13.8

新增简洁 HUD 风格 3、4。原生后台解析宝马导航的车道引导，确认与当前转向的位置匹配后显示推荐车道和虚实分隔线。

## 0.13.7

新增第二套驾驶舱 HUD 布局，支持风格切换、独立配置持久化和实时重绘。

## 0.13.6

补充结构化导航剩余时间，支持黄灯注意提示，优化红绿灯识别、车道箭头渐变和 HUD 字号范围。

## 0.13.5

简洁 HUD 改用苹方字库，按 453×200 安全区重新布局导航元素，并支持实时字号配置。

## 0.13.4

新增原生 `vsomeip3` 导航桥接工具 `woc-guidance` 与 `hud_someip_guidance.js`，简洁 HUD 后台服务可直接以 `hmi_5000` 查询 `GuidanceEventList`（`0xfb1b:0x0080`），熄火再点火后无需打开 OAP 应用即可自动恢复显示；补齐 `KM_P_H` 限速单位映射与实车路口距离进度条跟踪；支持在简洁模式下实时调节 HUD 大小与位置。

修复 0.13.3 实际打包仍使用 `453×320` 导致的 18% 纵向拉伸，改为严格 5:3 等比 `454×272`（`x=173, y=60`，保留 `bilinear` 采样），同时使左下角剩余里程/时间避开原厂 `0 km/h` 车速条。

## 0.13.3

简洁 HUD 图层覆盖 iDrive 7 的 453×320 可用区域（居中 `173,80`），逻辑画布按物理区域缩放；启用 `waze-on-cluster-hud.service` 开机自启；为红绿灯取帧与识别补充不刷屏的诊断日志。

## 0.13.2

新增原生后台服务 `waze-on-cluster-hud`（`/dev/shm/waze-on-cluster/hud.sock`），将简洁 HUD 的字库、渲染、停车验证、红绿灯识别和 `cluster-render` 直连迁入原生后端，并补齐 `hud-simple.log` 与 `journalctl` 日志采集。

商店使用「R·地图仪表盘后端」，便于区分配套应用和上游包。

## 0.13.1

同步上游 0.13.0。CarPlay 和 Android Auto 改用内存补丁，旧版本升级时恢复原厂文件。保留简洁 HUD 的红绿灯取帧和普通 HUD 的边缘羽化。

## 0.13.0

Android Auto's cluster map patch is applied in aapd's memory each time it
starts, as CarPlay's is: `/usr/bin/aapd` and `/etc/aapd.conf` stay as they
ship. Updating from an earlier version puts the original files back and
keeps the map, your zoom and turn-card settings included.

## 0.12.1

The rollback tests treat 0.11.0 and later as releases that patch CarPlay in
memory.
A map shown inside another app's scene on the cluster appears as soon as
its picture is ready, including when that app shows it again while the map
is still.

## 0.12.0

While another app's content on the cluster asks for upload bandwidth
(cluster-render's `others_fps`), the map runs at the lower frame rate it
asks for and makes no more pictures than that, and goes back to its own
rate when that app hides its content or exits.

## 0.11.0

CarPlay's cluster map patch is applied in CarPlay's memory each time it
starts, and `/usr/bin/carplay` stays as it ships: no write of the system
partition to patch, remove or recover it. Updating from an earlier version
puts the original file back and keeps the map, with at most one head-unit
restart; where CarPlay already runs the earlier patch, none.

## 0.10.14

普通 HUD 地图支持边缘羽化，默认关闭，可选轻度、中度和强度，并随驾驶员设置保存。

HUD 简洁模式最多每秒提供一帧已解码的 CarPlay 仪表地图给红绿灯识别，沿用已有解码负载。

## 0.10.13

将上游的内存日志和导出改进合入 HUD 简洁版后端。

## 0.10.12

The diagnostic journal is kept in memory and written to storage only around
failures and at shutdown, which greatly reduces writes to the head unit's
storage.
