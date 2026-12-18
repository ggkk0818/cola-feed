# Cola Feed

[English](README.md) | [简体中文](README-CN.md)

一个物联网喂奶记录系统：调用喂奶接口后，距离上次喂奶的时间就会推送到家中的低功耗电子墨水屏上。

## 项目简介

Cola Feed 用于记录喂奶时间，并把“距上次喂奶已过多久”持续显示在省电的电子墨水屏上。一个轻量的 Node.js 服务负责保存数据、通过 UDP 自动发现局域网内的设备、缓存天气信息，并向显示屏推送更新。系统支持两条显示链路：

- **直连 Wi-Fi** — `cola-epaper`（ESP32-S3 + 4.2 寸三色墨水屏）自带 HTTP 服务，直接接收 `feed-server` 推送的数据。
- **BLE 网关** — `feed-server → cola-ble-gateway（LilyGo T-Dongle-S3）→ cola-epaper-i7（ESP32-C5 + 7.5 寸三色墨水屏）`。网关缓存最新数据并通过 BLE GATT 服务提供给墨水屏，因此电池供电的墨水屏无需连接 Wi-Fi。

```
浏览器 ──HTTP──► feed-server (:3000)
                     │
                     │  UDP :6113  ◄── 发现广播（设备 → 服务器）
                     │  PUT /api/feedData（服务器 → 设备:80）
                     ├──────────────► cola-epaper   （ESP32-S3，4.2 寸墨水屏）
                     └──────────────► cola-ble-gateway（T-Dongle-S3，TFT + TF 卡）
                                             │
                                             │  BLE GATT feed 服务
                                             ▼
                                      cola-epaper-i7（ESP32-C5，7.5 寸墨水屏）
```

## 功能特性

- **喂奶记录** — 已过时间显示、JSON 持久化（服务端保留最近 12 条，下发给设备最近 6 条）。
- **两种墨水屏终端** — 直连 Wi-Fi 的 ESP32-S3 版本，以及带传感器和电量监测、仅用 BLE 的 ESP32-C5 版本。
- **自动发现** — 设备联网后立即广播 `{"type":"discover", ...}` 到 UDP 6113，此后每 5 分钟广播一次。
- **主动推送** — 服务器每 5 分钟同步一次各设备，记录喂奶后立即触发同步。
- **天气信息** — 可选的 QWeather 兼容接口（实时天气 + 7 天预报，屏幕显示 4 天），每小时刷新，支持 gzip/deflate/brotli 解码。
- **BLE 传输** — 超过 BLE MTU 的数据采用分片通知（`CF1|<序号>|<总数>|<数据>`，每片最多 160 字节数据）。
- **Wi-Fi 配网** — 网关从 SD 卡提供 Vue 3 单页配网界面，密码使用 RSA-OAEP 加密提交，并支持 Captive Portal 跳转。
- **低功耗界面** — 按区域局刷墨水屏、根据加速度计自动旋转、电量低于 2% 进入低电量模式、空闲时进入轻睡眠。
- **部署方式** — 可直接用 Node.js 运行，也可用 Docker / Docker Compose 部署；Web 界面响应式并适配明暗主题（中文）。

## 目录结构

```
cola-feed/
├── feed-server/                  # Node.js/Express 喂奶 API + Web 界面
│   ├── public/                   # 静态界面（index.html、app.js、style.css）
│   ├── scripts/                  # Docker 镜像构建脚本
│   ├── src/
│   │   ├── config/               # 环境变量配置加载
│   │   ├── mock/                 # 本地调试用的示例数据
│   │   ├── routes/               # REST API 路由
│   │   ├── services/             # 喂奶记录、客户端/UDP 发现、天气服务
│   │   └── utils/                # 日期时间工具
│   ├── data/                     # 运行时 JSON 数据（已 gitignore）
│   ├── server.js                 # 启动入口
│   ├── Dockerfile
│   └── docker-compose.yml
├── cola-ble-gateway/             # ESP32-S3 BLE 网关（LilyGo T-Dongle-S3）
│   ├── boards/dongles3.json      # 自定义板卡定义（16 MB Flash）
│   ├── include/
│   │   ├── config/BoardPins.h    # LCD / TF / I2C / LED 引脚定义
│   │   └── modules/              # bluetooth、display、feed、i2c、input、led、network、storage
│   ├── src/
│   │   ├── main.cpp              # 外设任务 + 通信任务
│   │   └── modules/              # 与 include/modules 对应的实现
│   └── platformio.ini
├── cola-epaper-i7/               # ESP32-C5 墨水屏客户端（仅 BLE）
│   ├── include/modules/
│   │   ├── app/                  # AppRuntime：任务、睡眠、界面状态
│   │   ├── bluetooth/            # BLE 网关客户端与分片重组
│   │   ├── display/              # 7.5 寸三色驱动、中文字库、天气图标
│   │   ├── feed/                 # 数据解析与时间计算
│   │   ├── i2c/                  # SHTC3 / ADXL343 / MAX17048 驱动
│   │   └── weather/              # 天气数据结构
│   ├── src/
│   │   ├── main.cpp              # 入口（AppRuntime）
│   │   └── modules/              # 与 include/modules 对应的实现
│   ├── tools/                    # PowerShell 字库头文件生成脚本
│   └── platformio.ini
├── cola-epaper/                  # ESP32-S3 直连 Wi-Fi 墨水屏（旧版方案）
│   ├── include/modules/          # drawing、feed、network、webserver、wifi
│   ├── include/utils/            # 通用工具
│   ├── src/
│   │   ├── main.cpp              # 入口
│   │   ├── modules/              # 与 include/modules 对应的实现
│   │   └── utils/                # 工具实现
│   └── platformio.ini
├── wifi-setup-web/               # Vue 3 + Vite 配网单页应用
│   ├── src/{api,assets,components,router,utils,views}/
│   ├── index.html
│   └── vite.config.js
├── README.md
└── README-CN.md
```

构建产物与依赖目录（`.pio/`、`node_modules/`、`dist/`、`data/`、`*.log`）不纳入版本管理。

## 子项目说明

### feed-server

系统的核心，也是唯一常驻运行的服务。

- **Feed 服务** — 将记录保存在 `data/feed-records.json`，最多保留 12 条；30 分钟内再次调用 `POST /api/feed` 会更新当前记录的 `endTime`/`duration`，而不是新建记录。
- **Client 服务** — 监听 UDP 6113 接收发现广播，将设备信息保存在 `data/clients.json`，每 5 分钟向设备 `PUT /api/feedData` 推送一次，记录喂奶后立即推送。若推送失败且最后一次心跳已超过 10 分钟，设备会被标记为离线。
- **Weather 服务** — 每小时请求一次 QWeather 兼容接口（`/v7/weather/now` 与 `/v7/weather/7d`），自动处理压缩响应，输出 `{ now, daily3d, updateTime }`；未配置时下发 `weatherData: null`。
- **Web 界面** — 中文标签页：喂奶概览（已过时间与历史记录）、辅食记录、喂奶客户端列表和辅食客户端列表（支持删除）；配色跟随系统明暗模式。静态资源与接口使用相对路径，可部署在反向代理子目录下。
- **登录保护** — 单个 IP 1 小时内 5 次用户名或密码错误会封禁该 IP 2 小时；所有 IP 1 小时内累计 20 次失败会暂停所有登录 2 小时。失败计数与封禁记录保存在 `data/login-guard.json`，重启后自动恢复；只拦截新的登录请求，已签发的 token 不受影响，一次成功登录会清除该 IP 的失败计数。阈值可用 `LOGIN_GUARD_*` 环境变量调整，`LOGIN_GUARD_DISABLED=1` 可应急关闭。
- **登录短信两步验证** — 可选全局开关。开启后，密码正确只签发一次性待认证凭据，用户还需补全手机号、接收阿里云 `SendSmsVerifyCode` 短信并提交 4 位验证码，全部通过后才返回登录 token。验证码由 feed-server 生成并在本地校验，5 分钟有效，同一账号及目标手机号每 60 秒最多发送一次，错误 5 次立即销毁；短信认证失败和手机号补全失败分别按账号统计，1 小时内达到 10 次暂停短信认证 2 小时。

**技术栈**：Node.js 18+、Express 5、Docker（Node 20 Alpine）。

### cola-ble-gateway

连接局域网与纯 BLE 墨水屏的网关。

- 使用保存在 NVS 中的凭据连接 Wi-Fi；首次上电，或断网后连续 5 次重连失败时，开启配网 AP（`Cola-gateway-XXXX`，密码 `12345678`，DNS 53），并从 SD 卡 `/html` 提供配网页面。
- 保留 `PUT /api/feedData` 接口，校验并缓存数据；成功入网后通过 BLE 对外提供，进入配网模式时关闭 BLE 服务。
- 驱动 0.96 寸 ST7735 TFT（80×160，横向使用）：显示开机 Logo（取自 `/images/logo.png`）、配网提示、连接结果以及 BLE/缓存状态；板载按键可切换屏幕开关。
- 外设（TF 卡、LCD、I2C、LED）与通信（Wi-Fi + BLE）分别运行在绑核的 FreeRTOS 任务中，保证显示响应。
- BLE 设备名：`Cola-gateway-mesh`。

**技术栈**：PlatformIO、Arduino、ESP32-S3、Arduino BLE、ArduinoJson、mbedTLS、PNGdec。

### cola-epaper-i7

电池供电的 7.5 寸墨水屏终端，刻意不接入 Wi-Fi。

- 扫描网关的 feed 服务并写入请求，每 30 秒轮询一次（10 秒超时），对分片 JSON 响应进行重组。
- 渲染 800×480 三色界面：顶部为时间与电量/充电状态，侧栏为室外天气、室内温湿度和 4 天预报，主区域为距上次喂奶的时长与时间戳。
- 只刷新发生变化的区域，连续 10 次局刷后强制全刷；根据加速度计自动调整方向；电量低于 2% 时显示低电量页面并关闭 BLE。
- 读取 SHTC3（温湿度）、ADXL343（方向 + GPIO 10 活动中断）与 MAX17048（电量计，带趋势判断与充电状态去抖）。

**技术栈**：PlatformIO、Arduino、ESP32-C5（32 MB Flash / 8 MB PSRAM 覆盖配置）、GxEPD2、Adafruit GFX、ArduinoJson、SHTC3。

### cola-epaper

最初的直连 Wi-Fi 版本，适合单设备简单部署。

- 从 NVS（`wifi_cfg` / `ssid` + `pwd`）读取 Wi-Fi 凭据并连接，自带 HTTP 服务，在 4.2 寸三色墨水屏（400×300）上显示喂奶间隔。
- 显示 `NOW`、`XM`、`XH` 或 `XHYM`（相对最新 `endTime`）、WiFi 图标/IP，并在间隔超过白天 90 分钟、夜间 3 小时阈值时于数字下方绘制红色提醒线。
- 最多每分钟检查一次；只有显示字段发生变化且间隔落在 5 分钟整数倍（或切换为 `NOW`/无数据）时才刷新。
- 与网关发送相同的 UDP 发现广播，实际数据推送由 `feed-server` 完成。
- 内置网页只是占位页面，**不提供**设备端 Wi-Fi 配网。

**技术栈**：PlatformIO、Arduino、ESP32-S3-DevKitC-1、GxEPD2（`GxEPD2_420c`）、U8g2、ArduinoJson。

### wifi-setup-web

用于连接 Wi-Fi 的小型单页应用。

- 默认路由即配网表单：网络名称输入框、扫描按钮、密码输入框、连接按钮。
- 点击网络名称输入框弹出选择对话框，首次打开自动扫描；支持手动输入 SSID；扫描按钮带 loading 状态防止重复点击。
- 连接前先获取设备 RSA 公钥，使用 RSA-OAEP（SHA-256）加密密码，再调用 `POST /api/wifi/connect`。
- 构建产物尽量收敛为单个 `assets/app.js`，方便直接拷贝到网关 SD 卡。

**技术栈**：Vue 3、Vue Router（hash 模式）、Axios、jsencrypt、Vite。

## 通信协议

### UDP 发现

设备联网后立即向 `255.255.255.255:6113` 广播，此后每 5 分钟一次：

```json
{
  "type": "discover",
  "chip_id": "a1b2c3d4",
  "device_name": "Cola-ePaper",
  "ip": "192.168.1.50"
}
```

`device_name` 对两种墨水屏均为 `Cola-ePaper`，网关为 `Cola-gateway`；其他名称会被服务器忽略。报文中的 `ip` 仅作展示用途，服务器实际使用 UDP 来源地址。

### HTTP 数据推送

服务器向 `http://<设备IP>/api/feedData` 发送 `PUT` 请求：

```json
{
  "serverTime": "2026-10-22 11:35:00",
  "records": [
    {
      "id": "0123456789abcdef0123456789abcdef",
      "startTime": "2026-10-22 11:20:00",
      "endTime": "2026-10-22 11:35:00",
      "duration": 900
    }
  ],
  "weatherData": {
    "now": { "temp": "21", "icon": "100", "text": "晴" },
    "daily3d": [
      {
        "fxDate": "2026-10-22",
        "tempMax": "23",
        "tempMin": "12",
        "iconDay": "100",
        "textDay": "晴"
      }
    ],
    "updateTime": "2026-10-22T03:30:00.000Z"
  }
}
```

`serverTime` 必须为 `YYYY-MM-DD HH:mm:ss` 格式，记录 ID 必须为 32 位字符串（服务端生成的是 32 位十六进制）。`cola-epaper` 会忽略 `weatherData`；网关会把它经 BLE 转发给墨水屏。网关在配网中或未联网时会以 503 拒绝该请求。

### BLE 数据服务

| 项目 | UUID / 取值 |
| --- | --- |
| 服务 | `4e6a1000-5c4f-45af-8f1f-c41c01ab1000` |
| 数据通知 | `4e6a1001-5c4f-45af-8f1f-c41c01ab1001` |
| 广播写入 | `4e6a1002-5c4f-45af-8f1f-c41c01ab1002` |
| 设备名 | `Cola-gateway-mesh` |

客户端向广播特征写入 `{"device_name":"Cola-ePaper"}`，网关随后按顺序通知缓存的 JSON 数据：

```
CF1|1|7|{"serverTime":"2026-10-22 11:35:00","records":[
CF1|2|7|...
```

每条通知最多携带 160 字节 JSON，间隔 15 ms。客户端要求分片序号连续，出现缺口会丢弃本次数据，并在收到最后一片后才应用负载。

## 快速开始

### 前置要求

- **feed-server**：Node.js 18+（推荐 Node 20）；Docker 可选。
- **固件**：PlatformIO Core（命令行或 IDE）。
- **网关**：一张 FAT 格式的 microSD 卡。
- 所有设备都能访问的 2.4 GHz Wi-Fi 网络。

### 1. 启动服务器

```bash
cd feed-server
npm install
npm run start:dev      # 通过 dotenv-cli 加载 .env.dev
# 或：npm start
```

打开 <http://localhost:3000>（默认账号：`admin` / `admin`，`mom` / `mom`）。创建 `.env.dev`（或直接导出环境变量），至少包含：

```dotenv
PORT=3000
UDP_PORT=6113
DATA_DIR=./data

# 可选：QWeather 兼容天气接口
WEATHER_API_BASE_URL=https://your-qweather-api-host
WEATHER_API_KEY=your-api-key
WEATHER_LOCATION_ID=101011000
WEATHER_REFRESH_INTERVAL_MS=3600000
WEATHER_REQUEST_TIMEOUT_MS=5000
```

使用 Docker：

```bash
docker compose up -d --build
# 仅构建镜像：npm run docker:build
```

Docker 部署默认不启用天气；如需启用，请在 `docker-compose.yml` 的 `environment:` 中补充 `WEATHER_*` 变量。

如需在 Docker 中启用登录短信验证，可填写 `.env.dev` 后使用 `docker compose --env-file .env.dev up -d --build`；Compose 会读取其中的 `SMS_AUTH_*` 变量并注入容器。也可以直接由部署环境导出同名变量。`.env.dev` 被 Git 忽略，不要提交真实 AccessKey。

容器使用 host 网络（`network_mode: host`），因此不再声明端口映射，服务直接监听宿主机的 `3000`（HTTP）与 `6113`（UDP）。如果宿主机启用了防火墙，需要自行放行这两个端口，并建议只允许本机与局域网访问，不要对公网开放。

### 2. 准备网关 SD 卡

```bash
cd wifi-setup-web
npm install
npm run build
```

将 `dist/` 内的文件按以下结构拷贝到 SD 卡：

```
/html/index.html
/html/assets/app.js
/html/assets/...
/images/logo.png      # 可选：开机 Logo
```

### 3. 烧录网关

```bash
cd cola-ble-gateway
pio run -e T-Dongle-S3
pio run -e T-Dongle-S3 -t upload
```

首次上电后 TFT 会显示 AP 名称和密码。连接 `Cola-gateway-XXXX`（密码 `12345678`），打开 <http://192.168.4.1> 选择家庭 Wi-Fi。设备联网后也可通过其局域网 IP 访问同一页面。

### 4. 烧录 BLE 墨水屏

```bash
cd cola-epaper-i7
pio run
pio run -t upload
```

设备每 30 秒扫描一次网关服务，自身不保存任何配置。ESP32-C5 的平台与工具链来自 `platformio.ini` 中固定的 pioarduino 发布地址，首次编译会自动下载。

### 5. 烧录直连 Wi-Fi 墨水屏（可选）

```bash
cd cola-epaper
pio run -t upload
```

需要提前在 NVS 的 `wifi_cfg` 命名空间中写入 `ssid` 与 `pwd`。该版本没有配网界面，目前需要借助一个临时固件/工具写入（或自行添加配网路由）。联网后设备会广播自身 IP 并开始接收推送。

### 6. 开始使用

打开 Web 界面并登录后可查看喂奶记录、喂奶客户端与辅食客户端列表；记录喂奶请调用 `POST /api/feed`（Web 界面不再提供喂奶按钮，内网可直接调用，外网需携带喂奶管理员 token）。服务器会更新或新建当前记录，立即推送到所有已知设备，墨水屏会在数秒内完成刷新。

## 配置说明

### feed-server 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | API 与 Web 界面的 HTTP 端口 |
| `UDP_PORT` | `6113` | UDP 发现端口（需与固件一致） |
| `TRUST_PROXY` | `loopback` | 反向代理或隧道后信任的代理地址范围，决定 `req.ip` 是否采用 `X-Forwarded-For`；语法与 Express `trust proxy` 一致，`false` 表示关闭，不要使用 `true`。容器使用 bridge 网络时需设为 `loopback, 172.16.0.0/12` |
| `DATA_DIR` | `feed-server/data` | 运行时 JSON 的存放目录，包括 `feed-records.json`、`clients.json`、`users.json`、`foods.json`、`foodTypes.json`、`foodClients.json` 与 `login-guard.json` |
| `LOGIN_GUARD_DISABLED` | 空 | 设为 `1`/`true`/`yes`/`on` 时完全关闭登录保护（应急用） |
| `LOGIN_GUARD_IP_FAILURE_LIMIT` | `5` | 单个 IP 在统计窗口内允许的失败次数 |
| `LOGIN_GUARD_IP_FAILURE_WINDOW_MS` | `3600000` | 单个 IP 的失败统计窗口（毫秒） |
| `LOGIN_GUARD_IP_BLOCK_MS` | `7200000` | 单个 IP 的封禁时长（毫秒） |
| `LOGIN_GUARD_GLOBAL_FAILURE_LIMIT` | `20` | 所有 IP 在统计窗口内累计允许的失败次数 |
| `LOGIN_GUARD_GLOBAL_FAILURE_WINDOW_MS` | `3600000` | 全局失败统计窗口（毫秒） |
| `LOGIN_GUARD_GLOBAL_BLOCK_MS` | `7200000` | 全局封禁时长（毫秒） |
| `SMS_AUTH_ENABLED` | `false` | 全局登录短信两步验证开关；设为 `1`/`true`/`yes`/`on` 时开启，开启后缺少下列必填配置会使服务启动失败 |
| `SMS_AUTH_CODE_TTL_MINUTES` | `5` | 验证码有效分钟数，必须为正整数；同值传给阿里云 `ValidTime` 和短信模板的 `min` 变量 |
| `SMS_AUTH_ACCESS_KEY_ID` | 空 | 阿里云 RAM AccessKey ID，建议只授予 `dypns:SendSmsVerifyCode` |
| `SMS_AUTH_ACCESS_KEY_SECRET` | 空 | 阿里云 AccessKey Secret，仅保存在未提交的环境变量中 |
| `SMS_AUTH_SIGN_NAME` | 空 | 号码认证服务控制台可用的短信签名名称 |
| `SMS_AUTH_TEMPLATE_CODE` | 空 | 与签名配套的已审核验证码模板编号 |
| `WEATHER_API_BASE_URL` | 空 | QWeather 兼容接口地址；为空时关闭天气功能 |
| `WEATHER_API_KEY` | 空 | 接口密钥 |
| `WEATHER_LOCATION_ID` | 空 | 地区 ID（也接受 `WEATHER_LOCATION` 作为别名） |
| `WEATHER_REFRESH_INTERVAL_MS` | `3600000` | 天气缓存刷新间隔 |
| `WEATHER_REQUEST_TIMEOUT_MS` | `5000` | 天气请求超时 |

### 固件配置

- **cola-ble-gateway** — Wi-Fi 凭据保存在 NVS；AP 名称后缀、AP 密码、SD 网页根目录（`/html`）以及内置 RSA 密钥对均为 `src/modules/network/WifiProvisioningModule.cpp` 中的常量；引脚定义在 `include/config/BoardPins.h`。
- **cola-epaper-i7** — 屏幕引脚与布局常量在 `src/modules/display/DisplayModule.cpp`；BLE UUID 与轮询超时在 `src/modules/bluetooth/BleGatewayClient.cpp`。
- **cola-epaper** — 屏幕引脚在 `src/modules/drawing/DrawingModule.cpp`；Wi-Fi 键名在 `src/modules/wifi/WifiModule.cpp`。

### 重新生成中文字库（可选）

`cola-epaper-i7` 已内置 `FontCN12/16/24/32/64/96` 头文件。`tools/` 下的脚本可将源 `.c` 点阵数据转换为头文件/源文件；运行前请先修改脚本参数默认值（其中包含原作者本机的绝对路径）。

## API 参考

### feed-server（端口 3000）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/feed` | 记录一次喂奶（30 分钟内复用当前记录）并立即触发设备同步；内网或本机保持匿名，外网请求需要喂奶管理员（角色 1/3）的 Bearer token |
| `GET` | `/api/status` | 最新记录与完整历史；需要任意已登录用户角色（1-5） |
| `GET` | `/api/clients` | 已发现设备及其心跳/更新时间、在线状态；需要管理员类角色 |
| `GET` | `/api/auth/public-key` | 获取登录密码加密用的 PEM 公钥 |
| `POST` | `/api/auth/login` | 提交 `{ "userName", "password": "<RSA-OAEP 密文>" }`，成功返回 Bearer token；触发登录保护时返回 429、`Retry-After` 和剩余秒数 |
| `POST` | `/api/auth/sms/send-code` | 提交 `{ "challengeId", "phoneCompletion": "手机号中间 6 位" }`，由服务端向该账号登记的完整手机号调用阿里云 `SendSmsVerifyCode` |
| `POST` | `/api/auth/sms/verify` | 提交 `{ "challengeId", "code": "4 位验证码" }`；成功返回与普通登录相同的 token 数据 |
| `GET` | `/api/auth/me` | 获取当前登录用户信息 |
| `POST` | `/api/auth/logout` | 注销当前 token |
| `GET` | `/api/foods` | 辅食列表，`pageIndex` 默认 0、`pageSize` 默认 7，按日期倒序；需要角色 1/4/5 |
| `POST` | `/api/foods` | 新增一天辅食（`date` + 上午/下午辅食类型 id 数组）；同一天只允许一条；需要角色 1/5 |
| `PUT` | `/api/foods/{id}` | 修改辅食记录，参数同新增；需要角色 1/5 |
| `DELETE` | `/api/foods/{id}` | 逻辑删除辅食记录；需要角色 1/5 |
| `GET` | `/api/foodTypes` | 辅食类型列表，分页与排序规则同上（类型按创建时间倒序）；需要角色 1/4/5 |
| `POST` | `/api/foodTypes` | 以 multipart/form-data 新增辅食类型：`name`、`coverImageFile`、`coverBinFile`、`coverBinSmallFile`；需要角色 1/5 |
| `DELETE` | `/api/foodTypes/{id}` | 逻辑删除辅食类型；需要角色 1/5 |
| `POST` | `/api/foodClients/register` | 注册辅食客户端：`{ "chipId", "firmwareVersion" }`，请求头使用 app token；返回一年期客户端 token；需要角色 1/5 |
| `GET` | `/api/foodClients` | 辅食客户端列表，`pageIndex` 默认 0、`pageSize` 默认 20，可按 `chipId`、`isOnline` 过滤；需要角色 1/5 |
| `DELETE` | `/api/foodClients/{chipId}` | 逻辑删除辅食客户端并吊销其 token；需要角色 1/5 |
| `GET` | `/api/foodClients/recentFoods` | 客户端获取最近辅食：`chipId`、`firmwareVersion`；返回 `serverTime` 与当天前后各 7 天共 15 天数据；请求头使用客户端 token，需要角色 1/4/5 |

响应统一使用 `code`/`data`；普通登录等历史成功响应仍附带 `messagge` 字段（注意拼写），短信认证接口和错误响应使用标准的 `message` 字段。辅食相关接口也使用 `message`。示例：

```json
{
  "code": 200,
  "data": {
    "lastFeed": {
      "id": "0123456789abcdef0123456789abcdef",
      "startTime": "2026-10-22 11:20:00",
      "endTime": "2026-10-22 11:35:00",
      "duration": 900
    },
    "records": [ "..." ]
  },
  "messagge": "成功"
}
```

### 鉴权与用户

Web 登录页为 `/login.html`。页面先请求 `/api/auth/public-key`，再使用 RSA-OAEP（SHA-256）在浏览器端加密密码后提交；服务端 `password` 字段只保存加盐 scrypt 哈希，格式为 `scrypt$N$r$p$salt$hash`。

- 登录保护：同一 IP 1 小时内 5 次“用户名或密码错误”会封禁该 IP 2 小时；所有 IP 1 小时内累计 20 次失败会暂停所有登录 2 小时。封禁期间登录接口返回 HTTP 429 与响应头 `Retry-After`（秒），响应体 `data` 为 `{ "scope": "ip"|"global", "retryAfterSeconds": 7200 }`，已签发的 token 仍然有效。状态保存在 `data/login-guard.json`，启动时自动加载；需要手动解封时，停止服务后删除该文件（或移除对应记录）再启动。`LOGIN_GUARD_DISABLED=1` 可应急关闭保护。
- `GET /api/status` 需要请求头 `Authorization: Bearer <token>`，任意已登录用户角色（1-5）均可访问；`GET /api/clients` 仍需要管理员类角色 1、3 或 5。否则返回 HTTP 401（`reason` 为 `UNAUTHORIZED` 或 `FORBIDDEN`）。
- 辅食接口（`/api/foods`、`/api/foodTypes`）需要 `Authorization: Bearer <token>`：读取（GET）允许角色 1、4、5；写入（`POST /api/foods`、`PUT/DELETE /api/foods/{id}`、`POST /api/foodTypes`、`DELETE /api/foodTypes/{id}`）仅允许角色 1、5，FOOD_USER（角色 4，含辅食客户端 token）不可写。
- `POST /api/feed` 按来源 IP 区分：内网（10/8、172.16/12、192.168/16、169.254/16）、IPv6 唯一本地地址（fc00::/7）、IPv6 链路本地地址（fe80::/10）或本机回环调用保持匿名；其他外网请求必须携带 `Authorization: Bearer <token>`，且账号 roles 含角色 1（管理员）或 3（喂奶管理员），否则返回 HTTP 401（`reason` 为 `UNAUTHORIZED` 或 `FORBIDDEN`），且不会写入喂奶记录。
- Web 登录 token 保存在服务端内存中，默认有效期 7 天，服务重启后失效。代码已按登录渠道预留有效期映射，后续扫码登录完成身份校验后可调用 `issueToken(user, { channel: 'qr' })` 获得 365 天有效期。
- 辅食客户端 token 的有效期为一年；服务端只把它的 SHA-256 摘要保存到 `data/foodClients.json`，服务重启时会自动恢复会话。客户端被逻辑删除后 token 立即吊销。
- 账号保存在 `data/users.json`，角色枚举：1 管理员、2 喂奶用户、3 喂奶管理员、4 辅食用户、5 辅食管理员。
- 默认账号：`admin`（roles `[1,2,3,4,5]`，密码 `admin`）、`mom`（roles `[2,4]`，密码 `mom`）。上线前请替换默认密码；当前未提供修改密码接口，可生成新的 scrypt 哈希后更新 `data/users.json`。
- 已有 Docker 数据卷不会自动获得 `users.json`；升级时请将仓库中的 `data/users.json` 复制进数据卷（或重建数据卷），否则没有账号可登录。

#### 登录短信验证码认证（可选）

`SMS_AUTH_ENABLED=true` 时，所有账号在密码校验通过后都必须完成短信认证。`data/users.json` 的用户记录使用 `phone` 字段保存中国大陆 11 位完整手机号；接口只返回形如 `186******59` 的脱敏值。手机号缺失或无效的账号不能登录，也不会退回普通登录；开关关闭时行为与原来一致。用户需要填写脱敏号码中间缺少的 6 位数字，服务端核对后始终向账号登记的手机号发码，不接受客户端指定收件号码。

- `POST /api/auth/login` 密码正确但尚未完成短信认证时返回 HTTP 202、`code: 20201` 和 `data: { twoFactorRequired: true, challengeId, maskedPhone }`，响应中没有 token，也不更新 `lastLogin`。短信认证成功后才签发原来的 token 数据并清除该 IP 的密码失败计数。
- 验证码由 feed-server 使用密码学安全随机数生成，固定 4 位数字（保留前导零），内存中只保存 HMAC 摘要；`SendSmsVerifyCode` 的 `TemplateParam` 传入具体验证码，不使用 `##code##`，也不调用 `CheckSmsVerifyCode`。阿里云只负责发短信，模板变量需为 `code` 和 `min`。
- 验证码自发起短信调用时起默认 5 分钟后过期，以服务端时间为准；重新登录或重新发码会作废旧验证码。同一账号及目标手机号 60 秒内只能调用一次阿里云发送接口，调用失败或超时也占用额度；响应通过 `Retry-After` 和 `data.retryAfterSeconds` 返回剩余等待秒数。
- 验证码最多核对 5 次：第 5 次错误立即销毁验证码和待认证流程，必须重新输入用户名和密码。格式错误的验证码不消耗次数；成功的验证码只能消费一次。错误响应 `data.reason` 包括 `SMS_CODE_INVALID`（附 `remainingAttempts`）、`SMS_CODE_DESTROYED`、`SMS_CODE_EXPIRED` 等。
- 防暴力尝试按账号统计，不区分来源 IP：短信验证码 1 小时滑动窗口内失败 10 次，或补全手机号 1 小时内错误 10 次，都会暂停该账号的短信认证 2 小时并作废当前待认证流程。暂停期间重新登录也无法新建短信认证流程，接口返回 HTTP 429、`Retry-After`、`data.reason: SMS_AUTH_PAUSED` 和约 7200 秒的剩余时间。两类失败分开计数。
- 阿里云明确拒绝发送时销毁本次验证码并返回 HTTP 502 / `SMS_SEND_FAILED`；网络超时等无法确认是否送达时不自动重试，验证码保留到过期，响应 `data.deliveryUnknown: true`，前端提示用户不要立即重复发送。切勿记录或返回 AccessKey、完整手机号或验证码。
- 以上验证码、失败计数和待认证流程保存在单进程内存中，服务重启或部署多个实例时需要重新登录；多个实例应改用共享存储。Docker 运行时需通过环境变量或 `docker compose --env-file .env.dev` 传入 `SMS_AUTH_*`，构建镜像不会包含 `.env.dev`。

### 辅食数据

- 辅食按天保存到 `data/foods.json`，每天分 `morningFoods`、`afternoonFoods` 两个时段；辅食类型保存到 `data/foodTypes.json`。两个文件由服务启动时自动创建。
- 辅食记录和辅食类型均使用逻辑删除：删除时写入 `isDel: 1`、`updateUser` 与 `updateTime`，列表接口只返回 `isDel: 0` 的记录后再分页。
- 上传的图片与 bin 文件保存在 `data/static/foodimg/年-月/` 下，通过 `/static/foodimg/...` 访问；JSON 中保存的 URL 为不带前导斜杠的 `static/foodimg/...`，便于客户端按服务地址拼接。Docker 部署时该目录位于数据卷内。
- `POST /api/foodTypes` 的 `name` 长度为 1-20 个字符；图片仅支持 jpg、jpeg、png；三个文件均为必填，单个文件最大 50MB。
- 上传文件除扩展名外还会校验文件头：图片需为合法 PNG（签名 + IHDR 块）或 JPEG（SOI + 起始标记），且扩展名必须与内容一致；bin 文件按设备端 `PdfStore::readPageViewport` 的格式校验——8 字节页面头（magic `0xE5`、version `0x01`、宽高为 little-endian `uint16` 且非 0、宽 ≤ 2048、高 ≤ 4096、每行 ≤ 256 字节、总大小 ≤ 2MB），并要求文件大小恰好等于 `8 + ceil(width/8) * height`。
- 删除辅食类型不会删除历史辅食记录：辅食记录中保存了名称与图片 URL 的快照。

### 辅食客户端

- 客户端保存在 `data/foodClients.json`，字段为 `chipId`、`ip`、`firmwareVersion`、`heartbeatTime`、`isOnline`、`isDel`、`createTime`、`createUser`、`updateTime`、`updateUser`；服务初始化时自动读取，新增、心跳更新和逻辑删除后立即写回。
- 注册接口由 app 端携带 `Authorization: Bearer <app token>` 调用，`createUser` 记录发起注册的 app 用户。注册成功返回的客户端 token 只返回一次，内部仅保存摘要，服务重启后也不会再次返回明文 token。
- 同一 `chipId` 已有有效记录时注册返回 409；记录已被逻辑删除时会重新启用该记录并签发新 token。
- `GET /api/foodClients/recentFoods` 由客户端使用注册返回的 token 调用。客户端 token 与 `chipId` 绑定，不匹配返回 403；调用会刷新 `ip`、`firmwareVersion`、`heartbeatTime`、`isOnline`。
- 返回示例（固定 15 天，无记录的日期也返回空数组）：

```json
{
  "code": 200,
  "data": {
    "serverTime": "2026-11-26 11:30:00",
    "foods": [
      { "date": "2026-11-19", "morningFoods": [], "afternoonFoods": [] },
      {
        "date": "2026-11-26",
        "morningFoods": [
          {
            "id": "0123456789abcdef0123456789abcdef",
            "typeId": "0123456789abcdef0123456789abcdef",
            "name": "米糊",
            "coverImageUrl": "static/foodimg/2026-11/a.png",
            "coverBinUrl": "static/foodimg/2026-11/a.bin",
            "coverBinSmallUrl": "static/foodimg/2026-11/a.small.bin"
          }
        ],
        "afternoonFoods": []
      }
    ]
  },
  "message": "成功"
}
```

### 设备 HTTP 接口

| 方法 | 路径 | 可用条件 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/` | 始终 | 网关返回 SD 卡 `/html` 中的配网页面；cola-epaper 返回占位页面 |
| `PUT` | `/api/feedData` | 网关已联网；cola-epaper 已联网 | 接收喂奶与天气数据 |
| `GET` | `/api/wifi/list` | 仅网关配网模式 | 扫描可见 SSID |
| `GET` | `/api/rsa/public_key` | 仅网关配网模式 | 返回用于加密密码的 PEM 公钥 |
| `POST` | `/api/wifi/connect` | 仅网关配网模式 | 提交 `{ "ssid", "password" }`；密码可为 RSA-OAEP 密文，也兼容明文回退 |

网关还会响应 `/generate_204`、`/hotspot-detect.html`、`/connecttest.txt`、`/ncsi.txt`、`/fwlink` 并跳转到 AP 地址，使手机和电脑自动弹出配网页面。非配网模式下，Wi-Fi 相关接口返回 403。

## 硬件要求

| 项目 | MCU / 开发板 | 显示屏 | 其他硬件 |
| --- | --- | --- | --- |
| `cola-epaper` | ESP32-S3-DevKitC-1 | 4.2 寸三色墨水屏（`GxEPD2_420c`，400×300） | — |
| `cola-epaper-i7` | ESP32-C5-DevKitC-1（32 MB Flash，8 MB PSRAM） | 7.5 寸三色墨水屏（`GDEY075Z08`，800×480） | SHTC3、ADXL343、MAX17048、电池 |
| `cola-ble-gateway` | LilyGo T-Dongle-S3（ESP32-S3，16 MB Flash） | 0.96 寸 ST7735 TFT（80×160，横向使用） | microSD（SD_MMC）、DotStar RGB 灯、按键 |

## 使用说明与限制

- 内置 Web 界面仅提供中文；时间按服务器本地时区格式化为 `YYYY-MM-DD HH:mm:ss`（Docker 中 `TZ` 默认 `Asia/Shanghai`）。
- Web 页面静态资源、API 请求与登录跳转均使用相对路径，可部署在反向代理子目录（如 `/feed/`）下。代理需要剥离该前缀（例如 `location /feed/ { proxy_pass http://feed-server:3000/; }`），并保证浏览器访问地址以 `/` 结尾；访问 `/feed`（无结尾斜杠）时相对资源会解析到上一级。
- 部署在反向代理或隧道（Caddy + frp 等）之后时，客户端真实 IP 由 `X-Forwarded-For` 携带；服务默认只信任回环（`loopback`），可用 `TRUST_PROXY` 调整。代理地址不在信任范围内时，`req.ip` 会退化为对端地址（如 Docker 网关），记录到 `foodClients.json` 的设备 IP 也会随之失真：容器走 bridge 网络时需把 `TRUST_PROXY` 设为 `loopback, 172.16.0.0/12`。`/api/feed` 的内网/外网判定同样基于 `req.ip`：若代理地址未被信任，外网请求会被误判为内网从而跳过鉴权，因此暴露到公网前务必确认 `TRUST_PROXY` 配置正确。
- 天气功能完全可选。未配置时屏幕显示 `--` 与未知图标，其余功能不受影响。
- 下发给设备的是最近 6 条记录，服务端最多保留 12 条。
- 短暂断网时网关会在后台重连，BLE 链路仍然可用；进入配网模式后 BLE 会被关闭。此时墨水屏继续显示最后一次的画面，时钟会基于最后一次服务端时间继续走时。
- 配网 AP 密码（`12345678`）与配网 RSA 密钥对均为开发默认值，部署到可信网络之外前请务必更换。
- 服务器已对 `/api/status`、`/api/clients` 启用 Bearer Token 鉴权；`POST /api/feed` 对内网与本机保持匿名，外网请求需要喂奶管理员（角色 1/3）的 token。默认账号为 `admin`/`admin` 与 `mom`/`mom`，上线前请替换。服务仍按可信局域网设计，请勿直接暴露到公网。

## 许可证

ISC
