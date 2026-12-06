# Changelog

## Unreleased

## 0.6.49

修复简洁 HUD 风格 2 和风格 3 底部第 3 行（剩余公里）超出安全区被裁切的问题，并在应用更新时同步要求更新 `waze-on-cluster`。

## 0.6.48

到达时间卡改为“预计到达、剩余时间、剩余公里”三行显示，剩余公里始终位于剩余时间下方。

到达时间、剩余时间和剩余路程的行距略微拉开，文字稍加粗。

## 0.6.47

简洁 HUD 三种风格均可同步放大或缩小文字；底部到达时间插件增加剩余公里数，标签与数值间距更紧凑。

## 0.6.46

顶部转向插件和底部到达时间插件可分别调整透明度；到达时间、剩余时间和剩余路程排列更紧凑。

普通 HUD 和仪表盘提示卡的独立缩放现在会直接更新图层显示尺寸，70%–130% 缩放立即生效。

## 0.6.45

修复 0.6.44 的界面控件 ID 冲突和重复布局，避免更新后应用无法打开或设置页无法解析。

## 0.6.44

仪表盘顶部转向提示和底部到达时间现在可分别移动；提示卡显示中文转向、道路、车道、剩余里程、剩余时间和预计到达，背景均为全透明。

简洁 HUD 的三种导航风格也统一显示中文转向、道路、推荐车道，以及剩余路程、剩余时间和预计到达。

简洁 HUD 的顶部转向插件和底部到达插件背景保持透明，并可在设置中分别移动。

顶部转向插件和底部到达插件可分别在 70%–130% 范围内放大或缩小。
## 0.6.43

仪表盘顶部转向提示和底部到达时间现在可分别移动；两项提示背景均为全透明。

## 0.6.42

普通 HUD 地图现在也显示顶部转向提示和底部预计到达时间；在设置中可分别选择 HUD 地图、转向提示或到达时间并移动位置。
## 0.6.44

导航数据透传多盏方向红绿灯和绿灯「注意」，配合 waze-on-cluster 的简洁 HUD 多灯显示。

## 0.6.43

同步上游 0.6.21：Store 部署工具支持快速启动时，应用启动更快、占用内存更少；日志二维码库改为按需加载。

## 0.6.42

主页面新增 CarLife 独立分区，提供状态显示与「开启 / 关闭」双按钮，可免重启主机实时开关 CarLife 仪表盘地图投屏（需配套 `waze-on-cluster@0.14.34` 及以上版本）。

## 0.6.41

仪表地图导航时显示顶部转向提示和底部预计到达时间；关闭仪表地图或导航结束时自动清除。

清理简洁 HUD 前端未使用的路口几何字段，保持与后端导航数据结构一致。

## 0.6.40

简洁 HUD 的前端导航备选数据支持传递路口转角，普通路名中的「目的地」字样不再触发到达旗。应用更新时会一并升级到本次发布的后端。

## 0.6.39

简洁 HUD 后端接管导航后，应用暂停重复查询。

打开日志页面时再准备二维码，未登录驾驶员时降低轮询频率。

## 0.6.38

应用读取导航时，无方向的路口不会盖住有效转向或终点方格旗。

## 0.6.37

按需加载车机语言。切换驾驶员时核对 HUD 设置的归属，保留简洁 HUD 和羽化选项。

## R·仪表导航版本历史

## 0.6.36

简洁 HUD 把每次导航查询的结果摘要（事件数、事件类型、不可靠事件数）交给后端记录，便于排查开始导航后 HUD 迟迟不显示转向。

统一应用和后端对简洁 HUD 巡航状态及红绿灯、限速、测速电子眼数据的处理。

## 0.6.35

配套更新简洁 HUD 的测速电子眼、道路限速和巡航车道显示。

## 0.6.34

缩小 R·仪表导航图标的可见图案，四周留出透明边距，为宝马已安装应用列表中的旋钮选中框留出空间。

## 0.6.33

简洁 HUD 支持车机提供的公交车道信息。

## 0.6.32

简洁 HUD 只保留三个风格，菜单里依次为风格 1、2、3。旧设置中的 2、3 直接使用新版同编号的版式，超出范围的编号回到风格 1。

## 0.6.31

简洁 HUD 的风格菜单只提供风格 2～6，原来使用风格 1 的设置切换到风格 2。

更新 R·仪表导航在宝马已安装应用列表和 MGU Store 中的图标。

## 0.6.30

更新简洁 HUD 的后端依赖，调整巡航信息的对齐和风格 3、5 的车道色块间距。

## 0.6.29

更新简洁 HUD 的后端依赖，补充当前路名并减少导航开始时的闪屏。

## 0.6.28

简洁 HUD 改善车道匹配。车机取不到可用车道时，应用会继续补查。

## 0.6.27

简洁 HUD 新增风格 5 和风格 6，车道宽度随车道数量自动调整。

## 0.6.26

简洁 HUD 查询预留车道引导的事件容量，并向后台报告车道查询结果。转发全程剩余里程、环岛出口、分岔和变道信息。风格 3、4 的字号菜单提供标准和 90% 两档。

## 0.6.25

停车验证先核对车速和驻车制动。切换简洁 HUD 与普通地图的设置保存成功后再应用。

## 0.6.24

新增简洁 HUD 风格 3、4 及多语言菜单。导航查询同时请求车道引导，按当前转向显示推荐车道。

## 0.6.23

新增 HUD 风格切换菜单和第二套驾驶舱布局，支持风格状态持久化与多语言显示。

## 0.6.22

补充结构化导航剩余时间，扩展 HUD 字号调节到 150%，优化红绿灯与车道箭头显示。

## 0.6.21

简洁 HUD 改用苹方字库，按 453×200 安全区重新布局导航元素，并增加 HUD 文本字号调节菜单。

## 0.6.20

新增原生导航数据桥接、掉头方向识别、限速单位识别、路口距离进度条，以及简洁 HUD 的独立尺寸和位置设置。

## 上游版本历史

## 0.6.19

修复简洁 HUD 图层尺寸，覆盖 iDrive 7 的 453×320 可用区域并居中显示；配套后端升级到 0.13.3，增加开机启动和红绿灯取帧诊断日志。

## 0.6.18

简洁 HUD 改为前后端解耦架构：字库、画面渲染、停车验证与 `cluster-render` 直连迁至配套后端 `waze-on-cluster@0.13.2`，OAP 应用瘦身为轻量控制与导航数据桥接，并补齐 `GuidanceEventList` 代理声明。

## 0.6.17

简洁 HUD 压缩内置字库并按字形调整位图分辨率，保留原有字符覆盖，减小安装包。

商店和车机菜单使用「R·地图仪表盘显示」。修复 Store 把注释示例当作模块依赖导致的安装失败。

## 0.6.16

配套后端同步上游的 CarPlay 和 Android Auto 内存补丁，保留 HUD 简洁模式、红绿灯倒计时和普通 HUD 边缘羽化。

## 0.6.15

普通 HUD 地图支持边缘羽化，默认关闭，可选轻度、中度和强度，并随驾驶员设置保存。

HUD 简洁模式在左上角显示已确认的红绿灯倒计时，在左下角显示有数据的限速。停车验证增加三个场景。
## 0.6.21

Starts sooner and uses less memory once the Store's deploy tool builds it with a fast start: half the code to load, and its first steps run side by side.

## 0.6.20

The app opens faster and uses less background CPU and memory by preparing the Logs QR code only when Logs is opened and backing off driver-profile checks when no user is signed in.

## 0.6.19

The app uses less background CPU and memory, loads translations only for the active language, and generates the Logs QR code faster.

## 0.6.18

The Status rows say Not supported only where the patch cannot be applied,
and why: `Not supported on this head unit`, `Not supported — no cluster
display`, `Not supported — this cluster`, or `Not supported — this
CarPlay version` (`this Android Auto version`). A patch turned off with
Remove patch reads `Removed`, a cluster that shows the map by itself
`Built in`, and a failure `Failed — press Patch to try again` where Patch
can retry it. Neither section offers Patch where it is not supported or
built in.

## 0.6.17

With Own settings for this driver in use, the page loads the current
driver's settings each time it opens and follows a driver change at once,
and a Show on or HUD change is saved only for the driver in use, so it no
longer ends up in another driver's settings and comes back a few seconds
later. If the driver profile can't be read, these settings stay greyed and
the page says `Driver profile can't be read`. Requires the next
waze-on-cluster.

## 0.6.16

Android Auto: Patch, Remove patch, Zoom and Hide phone's turn card can be
changed again while a change waits for the head-unit restart; one restart
applies the last choice. The cluster map row stays on while Android Auto
still runs its patch until that restart.

## 0.6.15

When boot recovery removes the Android Auto patch because Android Auto
crashed with it, Android Auto's Status reads `Removed — Android Auto crashed`.

## 0.6.14

配套后端更新至 0.10.13，同步上游日志改进。

上游同版本：应用或移除补丁失败时显示具体原因。

## 0.6.13

增加“HUD 简洁模式”：以结构化导航事件绘制转向、距离和可用的导航文字，使用新版 HUD 箭头，不截屏。模式随驾驶员配置保存；关闭 HUD 视频地图，保留仪表设置，退出设置页面后继续更新。数据缺失或查询失败时清除旧引导。

同步新版推荐车道的透明底和绿色底线；车道虚实分隔线按明确提供的边界数据绘制，缺失时不补画。

增加停车时使用的 HUD 验证按钮：43 个合成场景依次输出到真实 HUD 图层，显示 TEST 和进度，每个场景显示至少 5 秒，完成后自动恢复真实导航数据源。可手动停止；切换显示模式、配置连接中断或应用退出会取消验证。图层状态以渲染服务确认为准，断连或弹窗让位期间暂停场景计时。

简洁模式可直接设置 BMW 弹窗让位，旧版服务会在模式选项上提示需要更新。补齐 BMW 距离单位解析，延后字体加载，并避免等待导航时重复分配隐藏帧。

上游同版本：`Untested version` is gone from CarPlay's and Android Auto's Status: Maps
on cluster patches every software version of the car it can check, and
removes the patch by itself if the head unit then fails to start. Requires
the next waze-on-cluster.

## 0.6.12

The cluster's safe area is back to 504x368 at (286, 72); a smaller area made
Apple Maps show a black or card-only cluster.

## 0.6.11

Apple Maps and Google Maps keep their arrival time, road names and turn
card inside the part of the cluster map you can see, from the next
head-unit start.

## 0.6.10

Waze on cluster is renamed Maps on cluster, with its name translated in
every language, since it shows the map of Waze, Google Maps or Apple Maps.
Your settings stay as they are.

## 0.6.9

CarPlay's Status shows `Update needed` while the CarPlay patch on the car
lacks the arrival time on the cluster map; its Patch button adds it. With
the patch, Apple Maps and Google Maps show your arrival time on the cluster
during a route.

## 0.6.8

A plainer description in the Store: on supported cars the map turns on by
itself after you install the app and restart the head unit.

## 0.6.7

Keep HUD map over BMW's pop-ups, a checkbox in HUD. Unticked, the default,
the HUD map steps aside while BMW's HUD media and list pop-ups show, such
as the media source list, and comes back after they go; it
never steps aside for route guidance. Ticked, it stays shown over them.
Kept for the next start, and per driver profile with Own settings for this
driver.

## 0.6.6

Show on gets **Off**: the map leaves the cluster
and the HUD at once and BMW's own content comes back, with no CarPlay or
Android Auto reconnect and no restart, for a phone that keeps sending its
map after the route ends. Cluster, HUD or both again shows the map with
the phone's next frame. Kept for the next start, and per driver profile
with Own settings for this driver. While Off, the HUD's size and position
and Hide BMW's turn box are greyed.

## 0.6.5

The Store shows the app's icon while it is not installed.

## 0.6.4

Map settings per driver profile, after eroobeeroo's #41. Show on, the HUD
map's size and its position stay shared by every driver profile; Own
settings for this driver, a checkbox under Show on, gives the profile in
use its own copy, which the head unit switches to with the profile.
Unticked, the profile uses the shared settings again. Greyed while no
driver profile is detected.

## 0.6.3

The same app, built by the release that sets its version. Nothing changes
on the car.

## 0.6.2

The app's tile keeps its name in the Apps menu after the app manager stops
the app: the tile shows the name and icon the app manager gives it.

## 0.6.1

Android Auto's Patch is offered on an `Untested version` too, and patches
it; an install leaves such a version as it is. While Android Auto reports
any other conflict, Zoom out, Zoom in and Hide phone's turn card are greyed
and its Status names the conflict (`Changed by another tool`, `Not
supported on this car`, `Unavailable`), also while it is patched.

Remove patch, for CarPlay and Android Auto, is offered whenever something
of the patch is on disk, also while it waits for a restart (`Patched after
restart`). A patch waiting over the original is removed at once and the
Status reads `Not patched`; one waiting over a running patch leaves a
removal that waits too (`Removed after restart`). Requires
waze-on-cluster 0.9.1, which finds Android Auto's edit sites in any aapd
build, undoes the proven builds without their backups, and refuses a
removal of the tool while an edit of its own is left.

## 0.6.0

The map on the HUD, contributed by eroobeeroo and wesleyredhat. Show on, a
drop-down in General, chooses where the map shows: Cluster (the default),
HUD (experimental) or Cluster and HUD (experimental); with both the HUD uses
up to half the upload bandwidth, only what it needs. With the map not on
the cluster, `Cluster map: Off` and the Hide BMW's turn box checkbox is
greyed. A HUD section: `HUD map: …`, the Size slider (5 %
a step from 30 % to 85 %) and `Position: …` with Move left, Move right, Move
up, Move down and Centre, greyed while the HUD is off, and while the
cluster renderer keeps it off after errors (`HUD map: Disabled after
errors`). The settings take effect at once and are kept for the next
start, in a file of their own that waze-on-cluster 0.8 does not read, so
going back to it keeps working. These rows are in the head unit's display language, as is the rest
of the page. Requires waze-on-cluster 0.9.0.

The page's sections: General first, then HUD, CarPlay, Android Auto.
Restart head unit and its Restart row are the page's last rows, so nothing
above them moves when they show.

CarPlay's section shows `CarPlay Wi-Fi: 5 GHz` or `CarPlay Wi-Fi: 2.4 GHz`
while CarPlay runs over Wi-Fi and waze-on-cluster knows the band. On 2.4
GHz a line under it says `Audio may cut out. On your iPhone, turn Wi-Fi off
and on.` Saved logs include CarPlay's Wi-Fi band, the Wi-Fi interfaces'
counters and the kernel's Wi-Fi connection lines.

## 0.5.7

The map's capture starts at boot after the head unit's media bus is up,
ordered after BMW's own media services and never holding any of them up.
Requires waze-on-cluster 0.8.6.

## 0.5.6

When boot recovery removed a patch because the head unit kept restarting
with it, its Status row reads `Removed — head unit kept restarting`, in the
display language, also with part of the patch left, until its Patch button
applies the patch again. On a head unit that refuses the tool, `Not
supported on this car` comes first. Requires waze-on-cluster 0.8.5.

## 0.5.5

On a HIGH F car where waze-on-cluster 0.8.2 removed the patch at boot, the
update puts it back by itself: the app shows `Status: Patched after
restart`, and the map returns at the next head-unit start or drive.
Requires waze-on-cluster 0.8.4.

## 0.5.4

HIGH F head units are supported again, as every variant is; only a head
unit whose variant cannot be read shows `Not supported on this car`.
Requires waze-on-cluster 0.8.3.

## 0.5.3

Every word on both pages, and the tile's name, in the head unit's display
language: each language the iDrive 7 HMI offers, English where a language
has no translation. A change of the display language shows at once. Values
from the tools (reasons, addresses, numbers) are shown as they are.

## 0.5.2

On a head unit that refuses the tool (HIGH F, or a variant it cannot
read), CarPlay and Android Auto both read `Status: Not supported on this
car`, also while a patch from before is on disk or an apply of it waits
for the next start, which boot recovery turns into a restore; Restart head
unit stays offered while one is needed. Neither Patch button, Zoom out,
Zoom in nor the turn card checkbox is offered there; Remove patch stays.
`Cluster map: Unavailable` while the tool reports itself unsupported, and
the Hide BMW's turn box row is greyed. Requires waze-on-cluster 0.8.2.

## 0.5.1

The main page in three sections under header rows. CarPlay and Android Auto
have the same rows with the same words: `Status: …`, Patch and Remove
patch; Android Auto adds Zoom (`Zoom: 170 dpi`), Zoom out, Zoom in and the
Hide phone's turn card checkbox. General: `Cluster map: …` (the map the
shared render draws for either phone), the Hide BMW's turn box checkbox,
Logs, and Restart head unit with its `Restart: …` row. Info rows read
`Name: Value`; on/off settings are `Hide …` checkboxes; `(after restart)`
marks a value that waits for the next head-unit start. Both Status rows
use one set of words (`Patched`, `Not patched`, `Patching…`, `Patched after
restart`, `Failed`, `Not supported on this car`, …). Rows stay in place and
are greyed when they cannot act; while any change runs, every change in
both sections is greyed. Restart head unit, the last row, shows only while
a change waits for a restart; its row says when it failed, why, and when
the 10-minute limit allows the next. The log lines and the setup line are
off the main page; Start capture is on the Logs page. Restart head unit
asks the Node State Manager for a normal restart. Requires
waze-on-cluster 0.8.1.

## 0.5.0

Android Auto next to CarPlay: a line with its state (patched and its
density, off, pending, not supported on this car, untested aapd build),
Enable Android Auto, Disable Android Auto, Zoom out and Zoom in for the
density, and Hide turn card / Show turn card. Restart head unit also
activates a pending Android Auto change. Requires waze-on-cluster 0.8.0.

## 0.4.4

Hide BMW turn box: a checkbox on the main page. Ticked (the default), BMW's
own CarPlay turn-by-turn box on the cluster stays hidden while the Waze map
shows; unticked, it shows. The choice takes effect at once and is kept
across restarts and updates. While the cluster renderer keeps the box shown
(its mapping guard), the checkbox is greyed and labelled unavailable.
Requires waze-on-cluster 0.7.13.

## 0.4.3

A Logs page: Save logs saves an archive of the tools' logs, the journal
lines they keep and their status, and a phone on the car's Wi-Fi hotspot
downloads the saved archives from the address the page shows, as text and as
a QR code. Requires waze-on-cluster 0.7.11.

## 0.4.1

While CarPlay's stream is live but shows no map, the status says why, from
waze-on-cluster 0.7.2 on: "Stream lost — reconnect CarPlay", or "Stream
lost — restarting CarPlay" where the tool restarts CarPlay itself.

## 0.4.0

The page says to set Instrument cluster > Central display area to Map view:
the Waze map replaces the stock map while CarPlay streams it, and the stock
map is back when the stream ends or freezes. A frozen stream shows "Map
frozen — reconnect CarPlay". Requires waze-on-cluster 0.6.0.

## 0.3.1

The page says to set Instrument cluster > Central display area to Off: with
Map view, Route preview or Assisted Driving View there, the cluster shows its
own content in the centre instead of the map.

## 0.3.0

Installing the app from the Store installs the Waze tool and the cluster
renderer too. The tool writes the CarPlay patch as it installs, without
restarting CarPlay; until the next head-unit start the app shows "Patch
pending — reboot to activate". Enable map appears only when the patch is
off, unknown or out of date, Disable map only when it is on. When the install
leaves CarPlay unpatched (an unknown CarPlay build, or another tool starting
CarPlay), the app says why and offers Enable map. The Store can remove the
app and then the Waze tool, which restores CarPlay.

## 0.2.11

When a patch change waits for the next head-unit start, the app says so and
offers a Restart head unit button. A boot recovery service restores the
original CarPlay binary after repeated failed starts with the patch.

## 0.2.10

The map appears on the cluster by itself when CarPlay streams it and goes
away when the stream stops; there is no Show or Stop button. Disable map
turns the feature off.

## 0.2.9

Enable map sets the area where the phone places its guidance, so Waze's
next-turn banner stays visible between the gauges. Units patched with a
full-frame area are prompted to update.

## 0.2.8

The map is drawn in the cluster's native map area (1088x480), under the
gauges. Units patched at another size are prompted to Enable map again.

## 0.2.7

Enable map applies a single patch configuration, including the size the
phone renders the map at. Units on another panel setting are prompted to
update.

## 0.2.6

Enable map uses a single capture path; the capture mode row is removed.
Capture logs has its own button.

## 0.2.5

The status line reads "Patch state unknown — enable the map" until the patch
daemon reports, so the page opens cleanly.

## 0.2.4

After Enable map, the cluster stream starts with the CarPlay session. A patch
waiting for the next head-unit start reads "Patch pending — …".

## 0.2.3

The diagnostic capture window is up to 5 minutes.

## 0.2.2

Capture mode offers a UDP stream sink.

## 0.2.1

Capture logs: a bounded DLT capture, with its status and an early stop.

## 0.2.0

A capture mode choice for Enable map.

## 0.1.0

First release: a page to apply and revert the CarPlay patch, show and stop
the map on the cluster, and read both tools' logs.
