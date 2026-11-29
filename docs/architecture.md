# PhoneMirror 架构设计文档

> 版本：v1.0  
> 状态：设计冻结（基于需求对齐共识）  
> 目标平台：macOS（Intel x64 / Apple Silicon arm64）、Windows 11（x64）  
> 目标设备：免 Root Android 10+ 真机（音频转发需 Android 11+）

---

## 1. 设计目标与产品边界

### 1.1 核心目标
PhoneMirror 是一款开箱即用的跨平台桌面应用，在 macOS 与 Windows 11 上通过 ADB 将一台或多台 Android 手机以极低延迟、无黑边的方式完整镜像到桌面独立窗口中，并提供接近原生桌面窗口的无缝操控体验：
- **即插即用**：零侵入复用宿主机已有 ADB 环境，单机接入可选自动弹出镜像窗，同时支持局域网无线 ADB。
- **低延迟高画质**：复用成熟的 `scrcpy-server` 协议，桌面端采用 Chromium WebCodecs 硬件解码与低延迟 Opus 音频播放，实现 60fps–120fps 顺滑投屏与音画同步。
- **桌面级无缝交互**：支持本机中文/IME 输入法直接打字且不污染剪贴板、纯文本实时双向拷贝粘贴、贴合 macOS/Windows 肌肉记忆的键鼠与触控板缩放手势、文件与 APK 拖放、无损截屏。
- **工程简洁可靠**：Go 核心零 CGO、零 FFmpeg 依赖，跨平台构建清爽可控；内置异常断线自动重连、息屏安全恢复与国产 ROM 权限引导。

### 1.2 MVP 范围与后续演进边界

| 维度 | MVP（首版范围） | 后续版本（预留架构位） |
|---|---|---|
| 投屏范围 | 完整主屏镜像 + 横竖屏自适应 + 息屏投屏/防休眠 + 音频转发（Android 11+） | 应用级虚拟屏（单 App 独立窗口投屏） |
| 设备与窗口 | 轻量主控台 + 系统托盘/菜单栏 + 每设备独立镜像窗 + 可选插入自动弹窗 | 多机群控同步广播 |
| 连接方式 | USB ADB 优先 + USB 一键切无线 + Android 11+ 配对码 + mDNS 自动发现 | 手机扫码二维码无线配对 |
| 输入交互 | 键鼠映射 + 滚轮/触控板双指捏合 + 中文混合 IME + UHID 兜底 + 双向纯文本剪贴板 | 手游键位映射、手柄映射、宏/脚本自动化 |
| 辅助能力 | 拖放安装 APK、拖放传文件并刷新媒体库、无损截屏（复制+保存）、精简快捷栏 | 本地录屏（MP4/MKV） |
| 分发与运维 | macOS `.app/.dmg`、Windows 11 安装包/便携版、构建期校验拉取 `adb`/`scrcpy-server` | Apple Notarization / Windows Authenticode 签名、应用商店上架、自动更新 |

---

## 2. 系统总体架构与技术选型

### 2.1 总体分层架构

```text
+======================================================================================+
|                           Desktop Layer (Electron + React + TS)                      |
|                                                                                      |
|  +------------------------------+     +-------------------------------------------+  |
|  |       Electron Main          |     |       Renderer Windows (Isolated)         |  |
|  | - CoreManager (Go 进程守护)  |     |  [Dashboard] 主控台 / 无线配对 / 设置     |  |
|  | - WindowManager (多窗生命周期)|     |  [Mirror #1] WebCodecs + AudioWorklet    |  |
|  | - TrayManager (托盘/菜单栏)   |     |  [Mirror #2] WebCodecs + AudioWorklet    |  |
|  | - ClipboardBridge (宿主机剪贴)|     |       ^                        ^         |  |
|  | - ConfigStore (本地持久化)   |     |       | 控制 IPC               | 二进制 WS |  |
|  +--------------+---------------+     +-------+------------------------+----------+  |
|                 | HTTP/JSON + Control WS      | Preload Bridge         | (直连)      |
+=================|=============================+========================|=============+
                  | 127.0.0.1:<port> (Bearer Token 鉴权)                 |
+=================v======================================================v=============+
|                         Core Layer (Pure Go, CGO_ENABLED=0)                          |
|                                                                                      |
|  +------------------+   +------------------+   +----------------------------------+  |
|  |  HTTP & WS API   |   |  SessionManager  |   |         ADB & Discovery          |  |
|  | - REST 控制端点  |<->| - 设备会话状态机 |<->| - Pure Go ADB Wire Client (5037) |  |
|  | - Control WS     |   | - 退避重连/恢复  |   | - Daemon 零侵入引导              |  |
|  | - Binary Data WS |   | - IME/剪贴板协调 |   | - Sync v1 (文件/APK 推送)        |  |
|  +------------------+   +--------+---------+   | - mDNS 局域网无线设备发现        |  |
|                                  |             +-----------------+----------------+  |
|                         +--------v---------+                     |                   |
|                         | Scrcpy Engine    |                     |                   |
|                         | - Server 推送    |                     |                   |
|                         | - 视频/音频拆包  |                     |                   |
|                         | - 控制消息编码   |                     |                   |
|                         | - ROM 错误解析   |                     |                   |
|                         +--------+---------+                     |                   |
+==================================|===============================|===================+
                                   | ADB Multiplexing (localabstract:scrcpy_<scid>)
                                   v                               v
                        +---------------------------------------------+
                        |    Android Device (scrcpy-server.jar)       |
                        |  SurfaceControl / MediaCodec / AudioRecord  |
                        |  InputManager / ClipboardManager / UHID     |
                        +---------------------------------------------+
```

### 2.2 技术选型与决策理由

| 层级 | 选型 | 决策理由 |
|---|---|---|
| 核心服务 (`core/`) | **Go 1.25+（纯 Go，`CGO_ENABLED=0`）** | 原生高并发 Goroutine 适合多设备并发流转发；纯 Go 实现 ADB Wire 协议与 `scrcpy` 二进制拆包，零 CGO/零 FFmpeg 依赖，macOS 与 Windows 11 交叉编译极其稳定。 |
| 桌面宿主 (`desktop/`) | **Electron + `electron-vite`** | 内置统一版本 Chromium，macOS 与 Windows 11 的 WebCodecs 硬件解码、IME 组合输入、多窗口与托盘行为 100% 一致，消除系统 WebView 差异风险。 |
| UI 技术栈 | **React 19 + TypeScript + Tailwind CSS** | 生态成熟、类型安全、快速构建轻量精致的原生质感界面（主控台、悬浮工具栏、设置与引导页）。 |
| 视频渲染 | **WebCodecs `VideoDecoder` + Canvas2D/WebGL2** | 直接调用系统硬件解码器（macOS VideoToolbox / Windows DXVA2/D3D11VA），零拷贝提交 GPU 渲染，端到端解码渲染延迟 < 16ms。 |
| 音频播放 | **WebCodecs `AudioDecoder` + `AudioWorklet`** | 硬件/原生 Opus 解码配合独立音频线程环形抖动缓冲（目标 30–50ms），避免主线程卡顿造成爆音，并支持每个镜像窗口独立静音与音量调节。 |
| 手机端协议 | **`scrcpy-server`（Apache-2.0）** | 社区长期验证的 Android 10–16 与主流厂商 ROM 兼容能力，支持 H.264/H.265/AV1、Opus 音频、剪贴板序号确认、息屏控制与 UHID 虚拟键盘。 |
| 打包构建 | **`electron-builder`** | 成熟支持 macOS Intel/Apple Silicon（`.dmg`/`.zip`）与 Windows 11（NSIS 安装包 + Portable 便携版）产物构建与资源注入。 |

---

## 3. 进程模型、鉴权与生命周期

### 3.1 进程拓扑
应用运行时包含以下进程：
1. **Electron Main 进程（1 个）**：负责全局生命周期、系统托盘/菜单栏、窗口管理、宿主机剪贴板监听与写入、配置读写、拉起并守护 Go Core 子进程。
2. **Go Core 子进程（1 个）**：由 Electron Main 启动的单一核心二进制进程（`phonemirror-core` / `phonemirror-core.exe`），管理所有已连接设备与镜像会话。
3. **Electron Renderer 进程（1 + N 个）**：1 个主控台窗口（关闭时可销毁或隐藏以节省内存）+ N 个相互隔离的独立镜像窗口（每台正在镜像的设备对应 1 个窗口）。

### 3.2 启动握手与本地鉴权
为防止端口冲突以及本机其他恶意进程访问控制或视频流，采用**随机端口 + 一次性随机 Token + stdout 握手**：

```text
Electron Main                             Go Core Subprocess
     |                                            |
     |-- spawn(phonemirror-core,                  |
     |     --token=<32B-hex>,                     |
     |     --adb-path=<bundled>,                  |
     |     --scrcpy-jar=<bundled>) -------------->|
     |   (keep stdin pipe open as parent guard)   |-- bind 127.0.0.1:0 (OS 分配随机空闲端口)
     |                                            |-- init ADB daemon check & device watcher
     |<-- stdout 1st line JSON: ------------------|
     |    {"status":"ready","port":54321,"pid":..}|
     |                                            |
     |-- GET /api/v1/health (Authorization) ----->|
     |<-- 200 OK ---------------------------------|
     |-- WS /ws/control?token=<token> ----------->| (全局设备/剪贴板/任务事件总线)
```

安全约束：
- Go Core 仅绑定回环地址 `127.0.0.1`，绝不监听 `0.0.0.0`。
- Token 通过环境变量 `PHONEMIRROR_AUTH_TOKEN` 传入（而非明文命令行参数，避免 `ps` 泄露）。
- 所有 HTTP 请求必须携带 `Authorization: Bearer <token>`；WebSocket 握手校验 `token` 查询参数或 `Sec-WebSocket-Protocol` 子协议并校验 `Origin` 合法性（允许 `file://`、开发态 `http://localhost:*` 或空 Origin）。

### 3.3 生命周期、孤儿进程防呆与息屏安全恢复
1. **后台托盘驻留**：点击关闭主控台窗口时，默认隐藏窗口并保持菜单栏/系统托盘常驻，Go Core 持续监听设备热插拔（便于“插入自动弹出镜像窗”）；若用户开启“关闭主窗口时直接退出”，则触发完整退出流程。
2. **优雅退出**：收到退出信号（托盘退出 / `Cmd+Q` / `SIGINT` / `SIGTERM`）时：
   - Electron Main 调用 `POST /api/v1/shutdown`（超时 2s）。
   - Go Core 向所有活跃的 `scrcpy-server` 会话发送屏幕恢复指令（若开启过息屏投屏）并优雅关闭控制连接，等待 `scrcpy-server` 执行内置 `cleanup=true`（自动恢复亮屏、原始 `stay_awake` 等系统设置）。
   - 若超时未退出，Electron Main 终止子进程。
3. **孤儿进程与崩溃自愈**：
   - Go Core 持续读取 `os.Stdin`：当 Electron Main 异常崩溃时，OS 自动关闭管道，Go Core 立即收到 `EOF` 并在 1 秒内完成所有会话清理（恢复手机亮屏）后自行退出，绝不残留僵尸进程。
   - 若 Go Core 异常崩溃退出，Electron Main 监听 `exit` 事件，按指数退避（500ms → 1s → 2s，最多 3 次）自动拉起新的 Go Core 实例并通知各镜像窗口自动重连。

---

## 4. 控制面与数据面分离设计

多台高刷手机（例如 2 台 1080p@120fps）同时镜像时，若视频帧和高频鼠标移动事件经由 Electron Main 进程的 IPC 中转，会引发严重的序列化开销、内存拷贝和主进程事件循环阻塞。因此系统严格实行**控制面与数据面分离**：

| 平面 | 通道 | 承载数据 | 特点 |
|---|---|---|---|
| **控制面** | Electron Renderer ↔ Main (IPC) ↔ Go Core (HTTP REST + `/ws/control`) | 设备列表变更、无线配对/连接、镜像会话启停、文件推送/APK 安装任务、宿主机剪贴板桥接、全局与设备配置、截屏触发 | 低频 JSON 消息，便于 Main 进程统一编排窗口创建、系统通知、托盘菜单与原生系统剪贴板访问。 |
| **数据面** | Mirror Renderer ↔ Go Core (`/ws/session/{sessionId}/stream`, Binary WebSocket) | 下行：视频 NAL 帧、Opus 音频包、分辨率/编解码变更、实时 FPS/码率遥测、会话状态与 ROM 告警。<br>上行：高频鼠标/触控/滚轮/捏合事件、键盘与中文 IME 文本、UHID 报告、快捷控制键、息屏切换。 | 紧凑二进制帧（大端固定头 + 载荷），完全绕过 Electron Main 进程，零中转拷贝，支持背压控制（视频滞后时优先丢弃过时非关键帧或请求关键帧）。 |

---

## 5. 低延迟音视频媒体管线

### 5.1 端到端数据流

```text
Android (scrcpy-server)
  ├─ Video TCP (localabstract:scrcpy_<scid>)
  │   └─ 12B Header (PTS/Flags + Size) + Annex-B H.264/H.265 NAL
  │        └─> Go Core 解析包头、缓存 SPS/PPS、封装 WS Video 帧
  │             └─> Mirror Renderer WebSocket (binaryType='arraybuffer')
  │                  └─> VideoDecoder (WebCodecs, hardwareAcceleration='prefer-hardware',
  │                                    optimizeForLatency=true, avc/hevc format='annexb')
  │                       └─> requestAnimationFrame -> Canvas2D / WebGL2 渲染 -> frame.close()
  │
  └─ Audio TCP (localabstract:scrcpy_<scid>, Android 11+)
      └─ 12B Header + Raw Opus 48kHz Stereo Packet
           └─> Go Core 封装 WS Audio 帧
                └─> Mirror Renderer WebSocket
                     └─> AudioDecoder (codec='opus', 48000Hz, 2ch)
                          └─> Shared/MessagePort -> AudioWorkletProcessor 环形抖动缓冲
                               └─> GainNode (单窗音量/静音/聚焦策略) -> AudioContext.destination
```

### 5.2 视频低延迟与稳定性策略
1. **Annex-B Parameter Set 拼接**：`scrcpy-server` 将 H.264 的 SPS/PPS（或 H.265 的 VPS/SPS/PPS）通过带 `CONFIG_PACKET` 标志位的帧单独下发。Go Core 在会话层缓存最新配置帧，并在下发每个 `KEY_FRAME`（IDR）时自动将配置帧前置拼接，前端直接按 `avc: { format: "annexb" }`（或 `hevc: { format: "annexb" }`）喂入 `VideoDecoder`，无需手动构造 `avcC`/`hvcC` box，同时天然兼容旋转屏幕带来的分辨率突变。
2. **动态编解码器字符串提取**：Go Core 解析 SPS NAL 提取准确的 `profile_idc` / `constraint_set` / `level_idc`（如 `avc1.640028`），在 `VIDEO_CONFIG` 帧中随宽高一并下发，避免硬编码 codec string 导致高分辨率（如 4K/120fps）配置失败。
3. **编解码器选择与自动降级**：
   - 默认优先 **H.264**（macOS Intel/Apple Silicon 与 Windows 11 硬件解码 100% 覆盖、编码延迟最低）。
   - 无线模式下，前端先调用 `VideoDecoder.isConfigSupported` 探测本机是否支持 H.265 硬件解码；若支持且用户开启“无线优先 H.265”，则在创建会话时请求 `video_codec=h265` 以在同等画质下节省约 30%–40% 局域网带宽；若配置或解码异常则自动回退到 H.264 重建会话。
4. **渲染丢帧与零积压**：Renderer 仅保留“最新已解码的 `VideoFrame`”，在下一帧到达时若上一帧尚未绘制则立即 `close()` 释放 GPU 显存，彻底杜绝解码队列积压导致的延迟爬升。

### 5.3 音频低延迟管线与 Android 10 降级
1. **Android 版本探测与降级**：会话启动前通过 `getprop ro.build.version.sdk` 读取设备 API Level：
   - `SDK >= 30`（Android 11+）：若设备配置启用音频，启动 `audio=true,audio_codec=opus`。若运行时 `scrcpy-server` 音频通道返回 `codec_id == 0` 或 `1`（部分定制系统拒绝音频捕获），平滑降级为纯画面并在工具栏静音图标旁提示“设备不支持音频转发”，绝不中断画面。
   - `SDK == 29`（Android 10）：自动设置 `audio=false`，标记设备能力 `audioSupported: false`，UI 灰显音频按钮并提示需 Android 11+。
2. **AudioWorklet 抖动缓冲**：使用自定义 `AudioWorkletProcessor` 维护约 100ms 容量的浮点 PCM 环形缓冲区，设定目标水位 40ms（高水位 80ms 时微幅丢弃最旧样本追帧，欠载时平滑淡出避免爆音），确保长时间投屏不累积音画漂移。

---

## 6. 连接管理与 ADB 零侵入架构

### 6.1 ADB Daemon 零侵入复用策略
直接调用内置 `adb` 命令行极易因版本号与 Android Studio / 系统 `adb` 不一致而触发 ADB server 被强杀重连（导致其他调试工具断线）。PhoneMirror 采用**纯 Go ADB Smart-Socket 直连协议**：
1. 优先尝试 TCP 连接 `127.0.0.1:5037`（若环境变量 `ANDROID_ADB_SERVER_PORT` 存在则使用该端口），发送 `host:version` 验证连通性。
2. 若已存在运行中的 ADB daemon，**直接复用**，不执行任何 `kill-server` 或 `start-server`。
3. 仅当连接被拒绝（无运行中 daemon）时，按优先级查找 `adb` 可执行文件：**用户自定义路径 → 系统 `PATH` / `ANDROID_HOME` → 应用内置精简 `adb`**，以后台分离进程模式执行 `adb start-server`，待 `5037` 端口就绪后接入。
4. **通道复用零端口占用**：连接 `scrcpy-server` 时启用 `tunnel_forward=true` 与唯一 31-bit 随机 `scid`，Go Core 直接在 ADB TCP 连接上发送 `host:transport:<serial>` + `localabstract:scrcpy_<scid>`，全程无需占用宿主机本地转发端口，彻底消除多设备端口碰撞。

### 6.2 无线 ADB 与 mDNS 自动发现
1. **USB 一键切无线**：获取设备当前 WLAN IP（优先 `ip route` 解析 `wlan0` 源 IP，兜底 `ip addr show wlan0`），下发 `tcpip:5555`，待端口就绪后调用 `host:connect:<ip>:5555`，并将该无线记录关联到设备指纹以便识别同一台物理手机。
2. **Android 11+ 配对码连接**：主控台提供“无线配对”入口，用户输入手机“无线调试 → 使用配对码配对设备”中的 `IP:配对端口` 与 6 位配对码，Go Core 调用 `host:pair:<code>:<ip>:<port>` 完成配对并自动连接调试端口。
3. **mDNS 局域网发现**：Go Core 内置轻量 mDNS 浏览模块，持续监听局域网 `_adb-tls-connect._tcp.local.`（已配对设备调试端口）与 `_adb-tls-pairing._tcp.local.`（正在等待配对的设备），在主控台实时展示“局域网可连接设备”，支持一键连接或一键填入配对目标。

### 6.3 断线自愈与国产 ROM 权限检测
- **断线退避重连**：当 USB 接触不良或 Wi-Fi 瞬断导致会话流断开时，镜像窗口**保持当前位置与尺寸不关闭**，切换为轻量蒙层“连接已断开，正在重连...”，Go Core 以 `1s → 2s → 4s → 8s` 退避监测该 `serial` 回到 `device` 状态（超过 60s 转为“点击手动重连”），恢复后自动重新拉起 `scrcpy-server` 无缝续传。
- **国产 ROM 安全设置检测**：Go Core 实时解析 `scrcpy-server` 的 stderr 日志流，一旦捕获 `SecurityException` / `INJECT_EVENTS`，结合 `ro.product.manufacturer` / `ro.product.brand` 识别品牌（小米/红米、OPPO/一加/真我、vivo/iQOO、华为/荣耀、通用），向前端推送结构化 `INPUT_PERMISSION_DENIED` 告警，引导用户开启对应 ROM 开关（绝不擅自修改手机系统配置）。

---

## 7. 跨平台构建、分发与演进扩展位

### 7.1 Monorepo 构建流水线

```text
[scripts/deps.lock.json] (固定版本 + SHA256)
         |
         v  node scripts/fetch-deps.mjs --platform=<all|darwin-arm64|darwin-x64|win32-x64>
  +----------------------------------------------------------+
  | 下载并校验 SHA256:                                        |
  |  1. scrcpy-server.jar -> desktop/resources/scrcpy/       |
  |  2. adb (+ Windows DLLs) -> desktop/resources/bin/<os>/  |
  +----------------------------------------------------------+
         |
         v  Go 交叉编译 (CGO_ENABLED=0, -ldflags="-s -w")
  +----------------------------------------------------------+
  | core/cmd/phonemirror-core                                |
  |  -> desktop/resources/bin/darwin-arm64/phonemirror-core  |
  |  -> desktop/resources/bin/darwin-x64/phonemirror-core    |
  |  -> desktop/resources/bin/win32-x64/phonemirror-core.exe |
  +----------------------------------------------------------+
         |
         v  electron-vite build + electron-builder
  +----------------------------------------------------------+
  | 最终分发产物 (desktop/dist/):                            |
  |  - PhoneMirror-<ver>-arm64.dmg / .zip  (macOS Apple)     |
  |  - PhoneMirror-<ver>-x64.dmg / .zip    (macOS Intel)     |
  |  - PhoneMirror-<ver>-Setup.exe         (Windows 11 NSIS) |
  |  - PhoneMirror-<ver>-Portable.exe      (Windows 11 便携) |
  +----------------------------------------------------------+
```

### 7.2 预留扩展位（面向二期演进）
1. **代码签名、公证与自动更新**：`electron-builder.yml` 预留 `mac.notarize`、`win.signingHashAlgorithms` 与 `publish` 配置占位；Electron Main 预留 `UpdaterService` 接口，后续可零侵入接入 `electron-updater`。
2. **应用级虚拟屏（Virtual Display）**：`SessionConfig` 与 `/api/v1/sessions` 请求体预留 `displayId` 与 `newDisplay`（分辨率/DPI + 启动包名）可选字段，二期直接复用现有 `VideoPipeline` 与多窗口架构即可支持单 App 独立窗口投屏。
3. **本地录屏与按键映射**：Go Core 数据面扇出设计（`SessionBroadcaster`）允许除 WebSocket 客户端外挂载本地 MP4 Muxer 订阅者；前端输入控制器通过 `InputMapper` 插件层解耦，后续可平滑扩展手游键位与宏脚本。
