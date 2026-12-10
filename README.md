# 小宇拼购 · 微信点餐与派送工作台

顾客在微信小程序或点餐网页里选菜、填写收货信息、下单并查看进度。派送员在浏览器工作台查看收货信息，接单、拒单和标记送达。两端共用店内 Windows 电脑上的 FastAPI 服务和 SQLite 数据库。

```text
顾客微信小程序 ── HTTPS 请求 ──→ 店内 Windows 电脑（FastAPI + SQLite）
派送员浏览器工作台 ────────────→ 同一接单服务
```

当前 Windows 服务仅在本机试跑。小程序正式接入时，HTTPS 入口仍连接这台 Windows 电脑上的服务。

## 启动与停止

需要 Windows PowerShell 7 和 Python 3.10 或更新版本。打开 PowerShell 7，在工作区运行：

```powershell
pwsh.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File .\start.ps1
```

启动脚本会优先使用项目的 `.venv`。如果需要安装依赖，它会建立 `.venv` 并按 `requirements.txt` 安装。首次启动会创建 `config.local.json` 和 `data\orders.sqlite3`。默认地址如下。

| 页面 | 地址 |
| --- | --- |
| 静态演示页 | [http://127.0.0.1:8000/demo](http://127.0.0.1:8000/demo) |
| 顾客网页测试入口 | [http://127.0.0.1:8000/order](http://127.0.0.1:8000/order) |
| 派送工作台 | [http://127.0.0.1:8000/staff](http://127.0.0.1:8000/staff) |

在另一个 PowerShell 窗口查看工作台的当前凭证，然后填入浏览器登录弹窗。`staff_username` 和 `staff_password` 是本地配置字段名。

```powershell
Get-Content -Raw -LiteralPath .\config.local.json | ConvertFrom-Json
```

在运行服务的窗口按 `Ctrl+C` 停止。端口被占用时，可在 `config.local.json` 里改 `port`，重新启动并同步修改小程序的 `simulatorOrigin`。配置只在启动时读取。工作台的登录凭证可能由浏览器缓存。

## 静态展示与收货信息整理

直接用浏览器打开 `web/order.html` 可离线演示。服务运行时也可打开 `/demo`，或使用 [在线演示](https://lihaoyu0559666-cmd.github.io/xiaoyupingou/)。选菜后在「整理收货信息」中使用示例，确认姓名、电话和地址后发送演示订单。切换到「派送演示」查看新单，接单或拒单，接单后可标记送达。回到顾客页即可看到回传进度，也可以用同一浏览器的两个同源标签页同时展示。

演示通过浏览器本地存储和 `storage` 事件同步单号、菜品、金额和状态。演示中的收货信息与备注留在当前页面的内存中。跨手机或电脑的端到端传输需要两端连接同一 HTTPS API。

`docs/index.html` 是可单独打开的展示网页，也是 GitHub Pages 的入口文件。修改顾客页后，运行 `python export_demo.py` 重新生成。

顾客网页和小程序的新订单都必须填写收货人姓名、联系电话和详细地址。可在原文框直接输入、粘贴，或用输入法的语音键录入，然后点「整理并填入」。每段带上「姓名」「电话」「地址」有助于准确拆分，填入后仍可修改。

手机端首次点「去下单」会打开底部的下单明细，「整理收货信息」默认展开。填妥姓名、电话和地址后，可以点「确认信息」收起明细，即使还没选菜也可以先确认。至少选一项菜品后才能提交订单。顾客端在本设备留存上次成功订单的收货信息，后续选菜可以直接提交，也可点「下单明细」编辑。收货信息有变动时需重新确认。演示页的收货信息只在本次打开期间复用。

桌面版的「确认信息」在明细合计下方，可先确认收货信息，再选菜和发送订单。

灰色的「去下单」也可以点击查看原因。没选菜时会提示先选购商品，选了菜但没填地址时会打开明细并提示填写详细地址。

- 原文在顾客端整理，订单接口只接收整理后确认的姓名、电话和地址。
- 收货信息随订单入库，登录派送工作台后可查看。顾客查询订单进度时只返回单号、状态和金额等摘要。系统保留旧订单原有状态，旧单的收货信息显示为空。

## 顾客微信小程序

`wechat` 是微信开发者工具的导入目录。`project.config.json` 指定 `miniprogram/` 为小程序代码根目录。`app.json` 注册点餐页，页面以 WXML、WXSS、JS 和 JSON 实现。顾客端通过 `wx.request` 请求同一套订单 API，使用 `wx.getRandomValues` 生成防重标识，使用 `wx.setStorageSync` 保存待确认订单和查询凭证。请选择 2.20.1 或更高版本的调试基础库。 [微信小程序目录结构](https://developers.weixin.qq.com/miniprogram/dev/framework/structure.html) · [微信原生请求接口](https://developers.weixin.qq.com/miniprogram/dev/api/network/request/wx.request.html) · [设备基础信息接口](https://developers.weixin.qq.com/miniprogram/dev/api/base/system/wx.getDeviceInfo.html)

1. 启动 Windows 服务。在微信开发者工具里导入项目内的 `wechat` 目录。导入时点击「测试号」或选择你有开发权限的小程序 AppID。项目预留的 AppID 字段为空。
2. 在开发者工具的「详情 → 本地设置」中，仅为本机调试勾选「不校验合法域名、TLS 版本及 HTTPS 证书」相关选项，然后编译。`config.js` 仅在开发者工具运行开发版时使用 `http://127.0.0.1:8000`。 [微信小程序网络要求](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)
3. 在模拟器选菜提交。也可以用浏览器 `/order` 先验收同一 API。发起请求之前，小程序会保存该次尝试的内容和请求标识。遇到「暂未确认」，点击「重试确认同一单」。

真机和发布版本使用 `wechat/miniprogram/config.js` 中对应版本的 HTTPS 域名。使用实际 AppID，在微信公众平台将该 HTTPS 地址设为 `request` 合法域名，并按官方要求配置域名及可信证书。关掉调试豁免后在真机验收。手机浏览器的同网测试见下文。 [微信小程序服务器域名与证书要求](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)

## 三步试跑

1. 打开派送工作台并登录。点击「开启提示音」可试播一次。新单始终有醒目的文字提醒。
2. 在小程序或顾客测试网页选择菜品，填写测试收货人、电话和地址，然后提交。顾客端显示订单号和「已提交，等待派送员接单」。
3. 派送员点击「接单」，顾客端显示「派送员已接单」。再在工作台点击「标记送达」，两端显示送达。另起一单可试用「拒单」。

## 同一 Wi‑Fi 手机浏览器试跑（可选）

默认只监听 `127.0.0.1`。若要临时让同网手机访问，先停止本机实例，然后运行：

```powershell
pwsh.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 -Lan
```

在另一个 PowerShell 窗口运行 `ipconfig`，找到电脑 Wi‑Fi 的 IPv4 地址。手机连上同一 Wi‑Fi，用浏览器访问 `http://<电脑的IPv4地址>:8000/order`。派送员仍可在电脑上使用 `127.0.0.1`。`-Lan` 只影响当次启动，并监听电脑的 IPv4 网络接口。请在信任的网络上使用测试数据，HTTP 连接不会加密。若 Windows 防火墙或 Wi‑Fi 设备隔离阻断连接，可继续使用本机试跑。测试完停止服务，下次省略 `-Lan` 即回到本机模式。

## 数据与备份恢复

订单保存在工作区 `data\orders.sqlite3`。服务重启复用这个文件。查询凭证保存在顾客下单时使用的小程序或浏览器本地存储，按 API 地址区分。请在原入口查看进度，清空该入口的本地存储会丢失凭证。

使用 SQLite 的一致性快照备份订单，服务可保持运行。从工作区运行：

```powershell
$backupPath = '.\backups\orders-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.sqlite3'
python .\backup_orders.py .\data\orders.sqlite3 $backupPath
if ($LASTEXITCODE -ne 0) { throw '备份失败，请检查错误日志。' }
```

快照通过完整性和订单字段检查后才写入目标路径。备份包含收货信息和订单查询凭证，副本可保存在限制访问的另一块磁盘。自动验收会在临时目录重开备份、读取原订单并验证幂等重试。正式恢复时可先用同一工具从所选备份生成一份校验过的副本，再按下面的方式替换工作库。

确认恢复窗口后，先停止服务，在工作区保留现有 `data` 文件夹，再把已校验的备份复制到新的 `data\orders.sqlite3`。

```powershell
$backupPath = Read-Host '请输入要恢复的 SQLite 备份路径'
if (-not (Test-Path -LiteralPath $backupPath -PathType Leaf)) { throw '找不到备份文件' }
if (Test-Path -LiteralPath .\data) {
    Rename-Item -LiteralPath .\data -NewName ('data.before-restore-' + (Get-Date -Format 'yyyyMMdd-HHmmss')) -ErrorAction Stop
}
New-Item -ItemType Directory -Path .\data -ErrorAction Stop | Out-Null
Copy-Item -LiteralPath $backupPath -Destination .\data\orders.sqlite3 -ErrorAction Stop
```

重启后登录派送工作台，核对备份当时的订单和状态。若还需要沿用工作台凭证，单独妥善备份 `config.local.json`。

## 健康与值守检查

运行当前版本的本机服务后，以下命令可供 Windows 任务计划程序或运维脚本调用：

```powershell
python .\check_ops.py --base-url http://127.0.0.1:8000 --db .\data\orders.sqlite3 --backups .\backups --json
```

检查包括服务能否读订单库、数据库所在磁盘的剩余空间、最久待接单时长和最近一份备份的完整性及时效。备份时效按快照文件的修改时间计算。默认告警阈值为剩余空间低于 1 GiB、待接单超过 15 分钟或备份超过 60 分钟，可分别用 `--min-free-mib`、`--max-pending-minutes` 和 `--max-backup-age-minutes` 调整。退出码 `0` 表示全部通过，`1` 表示有告警，`2` 表示参数有误。排查时先看哪项失败，再决定重启、增加空间或补做备份。

本机的 `GET /health/live` 表示 API 进程可响应，`GET /health/ready` 表示当前订单库可读，订单库异常时返回 `503`。值守输出只包含运行状态和汇总数据。

服务日志记录自行生成的请求标识、HTTP 方法、路由模板、状态码和处理耗时。页面或客户端可通过响应头 `X-Request-ID` 提供排查编号。路由模板用 `{order_number}` 代表实际单号，收货信息、请求参数和认证头不进入访问记录。

## 升级前快照与回滚

升级前先保存当前程序版本和通过检查的订单快照。每次运行自动验收会模拟一次旧版库升级和回滚，确认旧订单、查询凭证和重复提交兼容。

正式回滚时先停止接单，保留升级后的数据库副本，再按备份恢复步骤恢复升级前的快照，并启动对应程序版本。升级后产生的订单保存在新版数据库副本里，恢复前要核对这些订单和在途配送。恢复后检查本机就绪状态和旧订单，再恢复接单。

## API 与验收

| 接口 | 用途 |
| --- | --- |
| `GET /api/menu` | 读取测试菜单与整数分单价 |
| `POST /api/orders` | JSON 包含 `request_id`、`items`、`contact` 和可选 `note`。`contact` 下的 `name`、`phone`、`address` 为新订单的必填项。每个菜品只需 `menu_id` 和 `quantity`。请求标识为客户端随机生成的 32 字节小写十六进制串 |
| `GET /api/orders/{order_number}` | 使用下单返回的 `lookup_token`，通过 `Authorization: Bearer <lookup_token>` 查询该订单 |
| `GET /api/staff/orders` | 使用派送工作台 HTTP Basic 凭证，读取待处理订单和最近 50 笔已处理订单 |
| `POST /api/staff/orders/{id}/status` | 使用工作台凭证，JSON 的 `status` 为 `accepted`、`rejected` 或 `completed` |

初次创建提交入库后返回 `201`。同标识与相同菜品、数量、备注及收货信息的提交返回 `200` 和原订单凭证，菜品条目顺序不影响重试。同标识改动这些内容返回 `409`。金额和菜品快照由服务端生成。待接单可接单或拒单，已接单可标记送达，对应 API 的 `completed` 状态。非法跳转返回 `409`。

运行统一自动验收，需要 Python 项目依赖、Node.js 22 或更新版本，以及 Chrome、Edge 或 Chromium。使用临时数据库、临时端口及独立浏览器配置：

```powershell
$testPython = if (Test-Path -LiteralPath .\.venv\Scripts\python.exe) { '.\.venv\Scripts\python.exe' } else { 'python.exe' }
& $testPython .\verify.py
```

自动验收核对源码和静态演示产物，并运行订单接口、小程序逻辑、数据恢复和浏览器回归。机器缺少浏览器时，可用 `verify.py --core` 运行其余检查。自定义浏览器路径使用环境变量 `TEST_BROWSER`。有微信开发者工具时，传入 `--wechat-tools <wcc-exec目录>`，或设置 `TAKEOUT_WECHAT_TOOLS`，可把 WXML/WXSS 编译加入同一次验收。

仓库中的 [GitHub Actions 配置](.github/workflows/acceptance.yml)在推送和拉取请求上使用 Windows 环境运行同一套验收。

各阶段的目标和通过条件见 [成熟度路线](ROADMAP.md)。

## 正式上线前

- 确定公网如何安全接入店内 Windows 服务。
- 配置 HTTPS 域名和证书，申请并填写实际小程序 AppID，将 API 域名加入小程序的 `request` 合法域名，完成真机和提审验收。
- 配置 Windows 自启，在整机重启后验证后台和数据可用。
- 制定定期备份与恢复流程，并用备份实做恢复演练。
