# PhoneMirror 详细设计文档

> 版本：v1.0  
> 关联文档：`docs/architecture.md`、`docs/implementation-plan.md`  
> 适用范围：MVP 阶段完整工程实现规范（协议、数据结构、目录布局、状态机、错误码）

---

## 1. Monorepo 目录结构与模块职责

```text
PhoneMirror/
├── docs/
│   ├── architecture.md               # 架构设计文档
│   ├── detailed-design.md            # 本详细设计文档
│   └── implementation-plan.md        # 分阶段实施与验证计划
├── scripts/
│   ├── deps.lock.json                # 固定版本 + 官方 URL + SHA256 (adb / scrcpy-server)
│   ├── fetch-deps.mjs                # 跨平台拉取、解压、SHA256 校验脚本
│   ├── build-core.mjs                # 交叉编译 Go Core 到 desktop/resources/bin/<platform>/
│   └── dev.mjs                       # 一键本地开发启动脚本（先编 Go Core，再启 electron-vite）
├── core/                             # 纯 Go 核心服务 (module github.com/phonemirror/core, CGO_ENABLED=0)
│   ├── go.mod
│   ├── go.sum
│   ├── cmd/
│   │   └── phonemirror-core/
│   │       └── main.go               # 参数/环境变量解析、stdin 父进程保活、优雅退出、stdout ready 握手
│   └── internal/
│       ├── adb/
│       │   ├── client.go             # ADB Smart-Socket (127.0.0.1:5037) 协议封装与连接复用
│       │   ├── daemon.go             # 零侵入 daemon 探测与按优先级拉起 (自定义/系统/内置)
│       │   ├── tracker.go            # host:track-devices-l 实时监听、设备元数据采集、指纹生成
│       │   ├── sync.go               # ADB sync v1 协议实现 (SEND/STAT/递归目录推送 + 进度回调)
│       │   ├── wireless.go           # tcpip 切无线、connect/disconnect、Android 11+ pair
│       │   └── actions.go            # install -r APK、MediaScanner 刷新、screencap 无损抓图
│       ├── mdns/
│       │   └── discovery.go          # 局域网 _adb-tls-connect._tcp / _adb-tls-pairing._tcp 发现
│       ├── scrcpy/
│       │   ├── protocol.go           # scrcpy v3.x 媒体帧头解析、控制消息编码、设备消息解码
│       │   ├── h26x.go               # H.264 SPS / H.265 VPS+SPS 解析（提取准确 WebCodecs codec 字符串与宽高）
│       │   ├── server.go             # 推送 scrcpy-server.jar、启动 app_process、多路 socket 握手、stderr ROM 检测
│       │   ├── uhid.go               # UHID 虚拟键盘 HID Report Descriptor 与按键报告编码
│       │   └── session.go            # 单设备会话状态机、帧扇出、自动重连协调、息屏恢复保证
│       ├── clipboard/
│       │   └── coordinator.go        # 双向剪贴板哈希防回环 + IME 独立序号隔离状态机
│       ├── transfer/
│       │   └── manager.go            # 文件推送与 APK 安装异步任务队列、取消、进度推送
│       ├── server/
│       │   ├── http.go               # HTTP REST API 路由、Bearer Token 中间件、统一错误响应
│       │   ├── ws_control.go         # 全局控制面 WebSocket (/ws/control)
│       │   ├── ws_stream.go          # 单会话数据面二进制 WebSocket (/ws/session/{id}/stream)
│       │   └── types.go              # 前后端共享 DTO 结构体定义
│       └── errs/
│           └── codes.go              # 统一结构化错误码与错误类型
└── desktop/                          # Electron 桌面应用 (pnpm)
    ├── package.json
    ├── electron.vite.config.ts
    ├── electron-builder.yml
    ├── tsconfig.json
    ├── tailwind.config.ts
    ├── resources/                    # 构建期注入，不提交大二进制到 Git (.gitignore 忽略 bin/ 与 scrcpy/)
    │   ├── icons/                    # app icon (icns/ico/png) + 托盘模板图标
    │   ├── bin/                      # darwin-arm64 / darwin-x64 / win32-x64 (phonemirror-core + adb)
    │   └── scrcpy/                   # scrcpy-server.jar
    └── src/
        ├── shared/                   # Main / Preload / Renderer 共享类型与协议编解码
        │   ├── types.ts              # Device, Session, Preset, Config, TransferTask, ErrorCode
        │   ├── protocol.ts           # 二进制数据面 Frame 编码/解码 (ArrayBuffer / DataView)
        │   ├── keymap.ts             # DOM KeyboardEvent -> Android KeyEvent / HID Usage 映射表
        │   └── presets.ts            # 极速 / 均衡 / 原画高刷三档预设常量
        ├── main/                     # Electron 主进程
        │   ├── index.ts              # 单实例锁、应用生命周期、优雅退出编排
        │   ├── core-manager.ts       # Go Core 启动、Token 生成、ready 握手、崩溃退避重启
        │   ├── core-client.ts        # HTTP/Control WS 客户端（供 Main 进程使用）
        │   ├── window-manager.ts     # 主控台与多设备镜像窗口创建、宽高比锁定、横竖屏平滑调窗、位置记忆
        │   ├── tray-manager.ts       # macOS 菜单栏 / Windows 11 托盘菜单与关闭最小化策略
        │   ├── clipboard-bridge.ts   # 宿主机系统剪贴板监听（250ms 轮询+聚焦触发）与防回环写入
        │   ├── config-store.ts       # 应用级与按设备持久化配置 (JSON + 原子写)
        │   ├── screenshot.ts         # 截屏结果写入剪贴板与保存 Pictures/PhoneMirror
        │   └── ipc-handlers.ts       # 严格校验的 ipcMain 处理器
        ├── preload/
        │   └── index.ts              # contextBridge 暴露类型安全的 window.phoneMirror API
        └── renderer/
            ├── index.html            # 多页面入口或 HashRouter (#/dashboard, #/mirror/:sessionId)
            ├── main.tsx
            ├── i18n/                 # zh-CN.json / en-US.json + React hook
            ├── theme/                # 浅色/深色系统跟随与平台质感样式
            ├── media/
            │   ├── video-decoder.ts  # WebCodecs VideoDecoder + Canvas2D/WebGL2 零积压渲染器
            │   ├── audio-player.ts   # WebCodecs AudioDecoder + AudioWorklet 管理与聚焦静音控制
            │   └── pcm-worklet.ts    # AudioWorkletProcessor 环形抖动缓冲（目标 40ms 水位）
            ├── input/
            │   ├── controller.ts     # 鼠标/触控/滚轮/捏合/键盘/IME/UHID 统一输入控制器
            │   └── pinch.ts          # Alt+拖动 / Ctrl+滚轮 / macOS 触控板双指捏合双指针生成器
            ├── pages/
            │   ├── Dashboard.tsx     # 设备列表、无线配对弹窗、mDNS 发现、全局与单设备设置
            │   └── MirrorWindow.tsx  # 无黑边镜像画布、极细标题栏、悬浮/固定工具栏、拖放覆盖层、重连/ROM 引导层
            └── components/
                ├── DeviceCard.tsx
                ├── WirelessPairModal.tsx
                ├── SettingsDrawer.tsx
                ├── FloatingToolbar.tsx
                ├── TransferToast.tsx
                └── RomPermissionGuide.tsx
```

---

## 2. Go Core 模块详细设计

### 2.1 启动参数与父进程保活
`phonemirror-core` 启动接口：
- **环境变量**：
  - `PHONEMIRROR_AUTH_TOKEN`（必需）：64 字符十六进制随机 Token（32 字节 CSPRNG）。
- **命令行参数**：
  - `--listen`：默认 `127.0.0.1:0`（强制校验主机部分仅允许 `127.0.0.1` 或 `localhost`）。
  - `--bundled-adb`：打包内置 `adb` 路径。
  - `--custom-adb`：用户手动指定的 `adb` 路径（可选）。
  - `--scrcpy-jar`：`scrcpy-server.jar` 路径。
  - `--scrcpy-version`：匹配 `scrcpy-server.jar` 的协议版本号（如 `3.1`）。
  - `--log-level`：`debug|info|warn|error`，日志一律输出到 `stderr`（结构化 JSON 行）。
- **Stdout 握手协议**：启动监听成功后向 `stdout` 写入唯一一行 JSON 并 Flush：
  ```json
  {"status":"ready","addr":"127.0.0.1:54321","port":54321,"pid":12345,"protocolVersion":1}
  ```
- **父进程保活**：独立 Goroutine 阻塞读取 `os.Stdin`，收到 `io.EOF` 立即取消根 `context.Context`，触发全部会话的优雅关闭与屏幕恢复，超时 1.5s 强制退出。

### 2.2 ADB 协议与设备监控 (`internal/adb`)

#### 2.2.1 零侵入 Daemon 探测流程
1. 解析目标地址：`127.0.0.1:${ANDROID_ADB_SERVER_PORT:-5037}`。
2. 尝试 Dial（超时 400ms）并发送 `000chost:version`，若返回 `OKAY` + 4 字节 hex 版本号，记录 `daemonSource = "existing"` 直接复用。
3. 若连接被拒绝，按顺序定位可执行文件：
   - `--custom-adb`（若非空且存在）
   - 系统 `PATH` 中的 `adb` 或 `${ANDROID_HOME}/platform-tools/adb`
   - `--bundled-adb`
4. 使用分离进程属性（Unix: `Setpgid: true`；Windows: `CREATE_NO_WINDOW | DETACHED_PROCESS`）执行 `<adb> start-server`，随后每 150ms 重试连接 `5037`（最多 5s）。

#### 2.2.2 设备实时追踪与指纹
- 保持长连接执行 `host:track-devices-l`，每次变更推送全量设备行，解析 `serial`、`state`（`device` / `unauthorized` / `offline`）、`product`、`model`、`device`、`transport_id`。
- 当设备状态首次变为 `device` 时，并发执行一次轻量属性采集命令（单次 shell 批处理减少 RTT）：
  ```sh
  getprop ro.product.manufacturer; echo "---";
  getprop ro.product.brand; echo "---";
  getprop ro.product.model; echo "---";
  getprop ro.build.version.release; echo "---";
  getprop ro.build.version.sdk; echo "---";
  getprop ro.serialno; echo "---";
  wm size; echo "---";
  ip -f inet route get 1.1.1.1 2>/dev/null || ip -f inet addr show wlan0 2>/dev/null
  ```
- **物理设备唯一标识 `deviceKey`**：优先使用 `ro.serialno`（不为空且非 `unknown`），兜底 `serial`；这样同一台手机通过 USB 和 Wi-Fi（`192.168.x.x:5555`）连接时能共享同一份“按设备持久化配置”，且 UI 可识别两者为同一物理设备。
- **连接类型判定**：`serial` 符合 `<ip>:<port>` 或含 `._adb-tls-connect._tcp` 判定为 `wifi`，否则为 `usb`。

#### 2.2.3 ADB Sync v1 协议（文件/目录推送与进度）
不依赖外部 `adb push` 子进程，直接走 `host:transport:<serial>` + `sync:`，精确上报字节进度并支持随时取消：
- 支持单文件与递归目录推送；远程根目录默认 `/sdcard/Download`（目录不存在时先执行 `mkdir -p`）。
- 单文件发送流程：`SEND`（path + `,0644`）→ 循环 `DATA`（每块 ≤ 64KB，实时累加已发送字节并每 100ms 推一次进度）→ `DONE`（mtime）→ 读取 `OKAY`/`FAIL`。
- 所有文件传输完毕后，对每个新写入的文件路径触发 Android 媒体库扫描（单次 shell 批量广播 `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d "file://<escaped>"`），确保相册与文件管理器立即可见。

#### 2.2.4 APK 安装与无损截屏
- **APK 安装**：通过 `sync:` 将 `.apk` 推至 `/data/local/tmp/phonemirror_<uuid>.apk`（上报上传进度 0%–70%），随后执行 `pm install -r -t "/data/local/tmp/phonemirror_<uuid>.apk"`（进度 70%–100%），最后无论成败执行 `rm -f` 清理临时文件。解析 stdout/stderr，返回明确结果或安装失败原因（如 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`）。
- **无损截屏**：直接通过 ADB `exec:screencap -p` 流式读取完整 PNG 字节流，返回二进制 PNG 数据（或通过 HTTP `/api/v1/devices/{serial}/screenshot` 返回 `image/png`），完全不经过视频有损编码压缩。

### 2.3 `scrcpy-server` 会话与协议引擎 (`internal/scrcpy`)

#### 2.3.1 启动参数与通道建立
隔离推送：每次启动生成唯一 31-bit 随机 `scid` 并推送至隔离路径 `/data/local/tmp/phonemirror-scrcpy-<scid>.jar`（约 70KB），由 `scrcpy-server` 内置 `cleanup=true`（`CleanUp.unlinkSelf()`）自动清理并在启动失败路径 `rm -f` 兜底，避免多会话并发或快速重连时删文件竞争。

启动命令（通过独立 ADB shell 通道持续读取 stderr，不关闭直到会话结束）：
```sh
CLASSPATH=/data/local/tmp/phonemirror-scrcpy-<scid>.jar \
app_process / com.genymobile.scrcpy.Server <version> \
  scid=<8-hex-random> \
  log_level=info \
  tunnel_forward=true \
  video=true \
  video_codec=<h264|h265> \
  max_size=<0|1280|1920> \
  max_fps=<60|120> \
  video_bit_rate=<4000000|8000000|16000000> \
  audio=<true|false> \
  audio_codec=opus \
  control=true \
  clipboard_autosync=true \
  power_off_on_close=false \
  stay_awake=<true|false> \
  cleanup=true \
  send_device_meta=true \
  send_codec_meta=true \
  send_frame_meta=true \
  raw_stream=false
```
> 关键点说明：
> - `clipboard_autosync=true`：确保 `scrcpy-server` 向 Android `ClipboardManager` 注册监听器并实时推送手机端复制事件（`DeviceMsgClipboard`）；Go Core 的 `ClipboardCoordinator` 通过 `imeSuppressCache`、`sessionSync` 开关和 `lastHostHash` 三重隔离过滤 IME 回声与同步死循环，同时对所有下发剪贴板文本做 `<= 262130` 字节 UTF-8 边界截断保护。
> - `cleanup=true`：确保无论正常关闭还是连接异常断开，手机端都会自动恢复亮屏与原始系统设置。
> - `tunnel_forward=true` + 随机 `scid`：Go Core 依次建立 2~3 条 ADB 连接（Video、可选 Audio、Control）并 `localabstract:scrcpy_<scid>`，首连接读取 1 字节 dummy byte（`0x00`），再读取 64 字节设备名称元数据。

#### 2.3.2 媒体帧解析与参数集缓存
- **Video Socket**：
  1. 读取 Codec Meta：4B `codec_id`（`0x68323634`=`h264`，`0x68323635`=`h265`）+ 4B `initial_width` + 4B `initial_height`。
  2. 循环读取 Frame Meta（12 字节大端）：
     - `uint64 ptsAndFlags`：Bit 63 = `CONFIG_PACKET`、Bit 62 = `KEY_FRAME`、Bits 0..61 = `PTS (us)`。
     - `uint32 packetSize` + `packetSize` 字节载荷。
  3. 当收到 `CONFIG_PACKET` 时：
     - 缓存 `lastConfigPacket = payload`。
     - 调用 `h26x.ParseCodecConfig(codec, payload)` 解析出准确的 WebCodecs `codecString`（如 `avc1.640028` / `hvc1.1.6.L120.90`）以及编码宽高，向下游广播 `VIDEO_CONFIG` 帧。
  4. 当收到 `KEY_FRAME` 时：将 `lastConfigPacket + payload` 合并下发，确保任何新连入或旋转后重置的 `VideoDecoder` 立即可解码。
- **Audio Socket（仅 `audio=true`）**：
  1. 读取 4B `codec_id`：若为 `0x00000000`（禁用）或 `0x00000001`（设备端采集报错），立即标记 `audioRuntimeDisabled = true` 并通过数据面推送 `SESSION_WARNING(AUDIO_UNAVAILABLE)`，视频与控制照常工作。
  2. 循环读取 12B Frame Meta + Opus 载荷，过滤掉 `CONFIG_PACKET` 仅转发实际 Opus 帧到下游（WebCodecs `AudioDecoder` 的 `opus` 无需单独 config packet）。

#### 2.3.3 ROM 注入权限异常检测
Go Core 实时扫描 `app_process` 的 stderr 文本行，匹配以下模式：
- `java.lang.SecurityException: Injecting to another application requires INJECT_EVENTS permission`
- `INJECT_EVENTS permission`

命中后，立即向该会话下发状态告警事件 `INPUT_PERMISSION_DENIED`，携带识别到的厂商类型（`xiaomi` / `oppo` / `vivo` / `huawei` / `generic`），供前端弹出精准步骤引导。

---

## 3. HTTP 控制面 API 与 WebSocket 协议规范

所有 HTTP 接口需携带 `Authorization: Bearer <token>`；响应统一 JSON 格式：
- 成功：`{ "ok": true, "data": ... }`
- 失败：`{ "ok": false, "error": { "code": "ERR_...", "message": "...", "details": {...} } }`

### 3.1 HTTP 控制面 REST API

| Method | Path | 说明 | 请求体 / 响应要点 |
|---|---|---|---|
| `GET` | `/api/v1/health` | 健康检查与版本信息 | 返回 `{ version, adbSource, adbVersion, adbPort }` |
| `POST` | `/api/v1/shutdown` | 优雅关闭 Go Core | 触发全会话清理与亮屏恢复后退出 |
| `GET` | `/api/v1/adb/status` | 获取 ADB daemon 状态 | 返回 `{ connected, source, path, port }` |
| `POST` | `/api/v1/adb/config` | 更新自定义 ADB 路径并重连 | `{ customPath: string }` |
| `GET` | `/api/v1/devices` | 获取当前已连接 + mDNS 发现设备 | 返回 `{ connected: Device[], discovered: MdnsDevice[] }` |
| `POST` | `/api/v1/devices/{serial}/wireless/enable` | USB 设备一键切无线 | 返回 `{ ip, port, wirelessSerial }` |
| `POST` | `/api/v1/wireless/connect` | 连接无线 ADB (`ip:port`) | `{ address: string }` -> `{ serial }` |
| `POST` | `/api/v1/wireless/disconnect` | 断开无线 ADB | `{ address: string }` |
| `POST` | `/api/v1/wireless/pair` | Android 11+ 配对码配对 | `{ pairAddress, code, connectAddress? }` |
| `POST` | `/api/v1/sessions` | 创建或复用某设备的镜像会话 | 见下方 `CreateSessionRequest` -> `{ sessionId, wsPath, device }` |
| `GET` | `/api/v1/sessions` | 列出活跃镜像会话 | 返回 `SessionSummary[]` |
| `PATCH` | `/api/v1/sessions/{id}` | 运行时更新会话参数（息屏/粘贴同步等） | `{ screenOff?, stayAwake?, clipboardSync?, inputMode? }` |
| `POST` | `/api/v1/sessions/{id}/reconnect` | 手动触发立即重连 | 立即重置退避计时并尝试拉起 |
| `DELETE` | `/api/v1/sessions/{id}` | 关闭镜像会话并恢复屏幕状态 | 正常释放资源 |
| `POST` | `/api/v1/devices/{serial}/push` | 异步推送文件/文件夹 | `{ paths: string[], targetDir: string }` -> `{ taskId }` |
| `POST` | `/api/v1/devices/{serial}/install-apk` | 异步覆盖安装 APK (`install -r`) | `{ apkPath: string }` -> `{ taskId }` |
| `DELETE` | `/api/v1/transfers/{taskId}` | 取消进行中的传输/安装任务 | — |
| `GET` | `/api/v1/devices/{serial}/screenshot` | 抓取当前无损 PNG 截屏 | 返回 `Content-Type: image/png` 二进制流 |
| `POST` | `/api/v1/clipboard/host-update` | 宿主机剪贴板变化通知（由 Electron Main 调用） | `{ text: string, hash: string, targetSessionId?: string }` |

`CreateSessionRequest` 结构：
```json
{
  "serial": "emulator-5554",
  "preset": "balanced",
  "maxSize": 1920,
  "maxFps": 60,
  "videoBitRate": 8000000,
  "videoCodec": "h264",
  "audioEnabled": true,
  "screenOff": false,
  "stayAwake": true,
  "clipboardSync": true,
  "inputMode": "hybrid"
}
```
> 预留二期可选字段：`displayId?: number`, `newDisplay?: { width: number, height: number, dpi: number, startApp?: string }`。

### 3.2 全局控制面 WebSocket (`/ws/control?token=<token>`)
纯 JSON 文本帧，仅由 Electron Main 建立单一连接，服务端单向推送全局事件：

```ts
type ControlEvent =
  | { type: "devices_updated"; connected: Device[]; discovered: MdnsDevice[] }
  | { type: "session_state_changed"; sessionId: string; serial: string; state: SessionState; reason?: string }
  | { type: "transfer_progress"; task: TransferTask }
  | { type: "device_clipboard_changed"; sessionId: string; serial: string; text: string; hash: string }
  | { type: "session_warning"; sessionId: string; code: WarningCode; vendor?: string; message: string };
```

### 3.3 数据面二进制 WebSocket (`/ws/session/{sessionId}/stream?token=<token>`)
Renderer 镜像窗直连 Go Core，采用**大端序紧凑二进制帧**：

```text
+---------------+---------------+-------------------------------+
|  type (1B)    |  flags (1B)   |  payload (variable bytes)     |
+---------------+---------------+-------------------------------+
```

#### 下行帧（Server → Mirror Renderer）

| Type | 名称 | Flags | Payload 结构（大端） |
|---|---|---|---|
| `0x01` | `VIDEO_CONFIG` | `bit0`: 0=H264, 1=H265 | `width(u32)` + `height(u32)` + `codecStrLen(u16)` + `codecStr(UTF-8)` + `configAnnexB(bytes)` |
| `0x02` | `VIDEO_FRAME` | `bit0`: keyFrame | `ptsUs(u64)` + `annexBPayload(bytes)` |
| `0x03` | `AUDIO_CONFIG` | `0` | `sampleRate(u32=48000)` + `channels(u8=2)` + `codec(u8=1 Opus)` |
| `0x04` | `AUDIO_FRAME` | `0` | `ptsUs(u64)` + `opusPayload(bytes)` |
| `0x05` | `SESSION_STATS` | `0` | JSON UTF-8：`{ fps, bitrateKbps, audioActive, state, reconnectAttempt, screenOff }` |
| `0x06` | `SESSION_ALERT` | `0` | JSON UTF-8：`{ code, vendor?, message }`（如 `INPUT_PERMISSION_DENIED`、`AUDIO_UNAVAILABLE`、`VIDEO_FALLBACK_H264`） |
| `0x07` | `PONG` | `0` | `clientTsMs(u64)`（端到端 RTT 监控） |

#### 上行帧（Mirror Renderer → Server）

| Type | 名称 | Flags | Payload 结构（大端） |
|---|---|---|---|
| `0x10` | `TOUCH_EVENT` | `action(u8)` (0=DOWN,1=UP,2=MOVE) | `pointerId(i64)` + `x(i32)` + `y(i32)` + `screenW(u16)` + `screenH(u16)` + `pressure(u16, 0..65535)` + `buttons(u32)` |
| `0x11` | `SCROLL_EVENT` | `0` | `x(i32)` + `y(i32)` + `screenW(u16)` + `screenH(u16)` + `hScroll(f32)` + `vScroll(f32)` + `buttons(u32)` |
| `0x12` | `KEY_EVENT` | `action(u8)` (0=DOWN,1=UP) | `keycode(u32)` + `repeat(u32)` + `metaState(u32)` |
| `0x13` | `TEXT_IME_COMMIT` | `0` | `textLen(u32)` + `utf8Text(bytes)`（走 IME 隔离粘贴或 ASCII 注入） |
| `0x14` | `ACTION_CMD` | `cmd(u8)` | 无或 1B 参数：`1=BACK`, `2=HOME`, `3=APP_SWITCH`, `4=VOL_UP`, `5=VOL_DOWN`, `6=POWER`, `7=ROTATE`, `8=SCREEN_OFF(param 0/1)`, `9=EXPAND_NOTIF`, `10=PASTE_PREFLIGHT` |
| `0x15` | `UHID_KEY_REPORT` | `0` | `modifier(u8)` + `reserved(u8=0)` + `keys(6B HID usage codes)` |
| `0x16` | `PING` | `0` | `clientTsMs(u64)` |

---

## 4. 输入、中文 IME 与双向剪贴板防污染详细设计

### 4.1 键鼠与跨平台快捷键映射
1. **坐标换算**：画布锁定与手机画面严格等比（CSS 尺寸 = 窗口内容区），前端将指针事件相对于 `<canvas>` 的偏移 `(offsetX, offsetY)` 线性映射到当前视频流逻辑分辨率 `(videoWidth, videoHeight)`，并以 `clamp(0, videoWidth-1)` 边界保护后发送 `TOUCH_EVENT`。
2. **鼠标按键映射**：
   - 左键（button 0）：`pointerId = -1`（scrcpy 鼠标指针）发送 `DOWN / MOVE / UP`。
   - 右键（button 2）：拦截默认上下文菜单，按下触发 `ACTION_CMD(BACK)`。
   - 中键（button 1）：触发 `ACTION_CMD(HOME)`。
   - 滚轮：将 `deltaX / deltaY` 归一化为 `-1.0 ~ 1.0` 浮点增量，遵循系统滚动方向发送 `SCROLL_EVENT`。
3. **双指捏合缩放手势（`input/pinch.ts`）**：
   - 触发方式 1：`Alt + 左键拖动`（以按下点或画布中心为对称锚点，生成 `pointerId = 1` 与 `pointerId = 2` 两个对称移动触点）。
   - 触发方式 2：`Ctrl/Cmd + 滚轮`（Windows/macOS 通用）与 **macOS 触控板原生双指捏合**（Electron Chromium 中触发 `wheel` 事件且 `e.ctrlKey === true`）：按指针所在位置为中心，自动合成双指 `DOWN → 多帧 MOVE → 120ms 无后续事件自动 UP` 序列，平滑实现相册/地图缩放。
4. **跨平台快捷键统一**：
   - 在 macOS 上检测 `e.metaKey && !e.ctrlKey` 且按键为 `KeyC / KeyV / KeyX / KeyA / KeyZ / KeyY / ArrowLeft / ArrowRight / Backspace` 时，自动将 `metaState` 映射为 Android `AMETA_CTRL_ON` 发送对应控制组合键。
   - 其中 **`Cmd/Ctrl + V` 粘贴特殊处理**：先触发 `ACTION_CMD(PASTE_PREFLIGHT)`（或等待 Main 进程最新宿主机剪贴板同步完成，超时 80ms），确保手机剪贴板已是最新宿主机内容后再发送 `Ctrl + V` 按键，避免粘贴出旧内容。

### 4.2 中文/IME 混合输入与 UHID 兜底
Mirror 窗口内挂载一个视觉透明但保持聚焦的隐藏 `<textarea>`（IME Proxy Input），确保 macOS / Windows 11 原生输入法（拼音、五笔、日文、Emoji 选择器）始终能正常唤起组合输入：
- **默认模式（`hybrid`）**：
  - 英文/数字/符号/功能键/快捷键（非 IME 组合态）：直接由 `keydown/keyup` 映射为 `KEY_EVENT` 发送给 `scrcpy`。
  - IME 组合态（`compositionstart` → `compositionupdate` → `compositionend`）：组合期间忽略底层 `keydown`；在 `compositionend`（或一次性 `input` 插入多字符/非 ASCII 文本）时，立即清空代理 `<textarea>` 并将最终 UTF-8 文本通过 `TEXT_IME_COMMIT` 发往 Go Core。
  - Go Core 收到 `TEXT_IME_COMMIT` 后：
    - 若纯可注入 ASCII 且长度 ≤ 32，可直接走 `INJECT_TEXT`；
    - 否则调用 `ClipboardCoordinator.InjectImeText(session, text)`（详见 4.3 节）。
- **UHID 兜底模式（`uhid`）**：
  - 会话切换到 `uhid` 模式时，Go Core 通过 scrcpy 控制通道发送 `UHID_CREATE`（标准 8 字节 USB Boot Keyboard Report Descriptor，ID=1）。
  - 前端将物理键码（`KeyboardEvent.code`）映射为 USB HID Usage ID，发送 `UHID_KEY_REPORT`，由手机自身输入法处理按键（解决银行/密码控件禁用粘贴的极端场景）。切换回 `hybrid` 时发送 `UHID_DESTROY`。

### 4.3 双向剪贴板同步与防污染隔离状态机（核心保障）

**痛点**：`scrcpy` 注入中文需调用 `SET_CLIPBOARD(sequence, paste=true, text)`，Android 执行后会把该文本写入手机系统剪贴板并回调 `DEVICE_MSG_TYPE_CLIPBOARD` 事件；若不做隔离，桌面端会误以为用户在手机上复制了新内容，从而覆盖掉用户电脑原本的剪贴板！

**解决方案 — `ClipboardCoordinator` 隔离协议**：

```text
                        [seq counter: uint64]
                                 |
      +--------------------------+--------------------------+
      | 1. 用户宿主机复制 (Host Sync)                       | 2. 中文 IME 上屏 (Internal IME)
      |    tag = SYNC_HOST                                  |    tag = INTERNAL_IME
      v                                                     v
  记录 lastHostHash = sha256(text)                     不修改 lastHostHash!
  记录 pendingSeq[seq] = {                             记录 pendingSeq[seq] = {
    kind: SYNC_HOST, hash, ts                            kind: INTERNAL_IME, hash, ts
  }                                                    }
  下发 SET_CLIPBOARD(seq, paste=false, text)           下发 SET_CLIPBOARD(seq, paste=true, text)
                                                       (并加入 imeSuppressCache[hash], TTL=3s)
```

**四个严格不变量**：
1. **收到手机端 `ACK_SET_CLIPBOARD(seq)`**：从 `pendingSeq` 移除对应条目；若为 `INTERNAL_IME`，绝不触发任何宿主机剪贴板写入。
2. **收到手机端 `DEVICE_MSG_TYPE_CLIPBOARD(text)`**：
   - 计算 `h = sha256(text)`。
   - 若 `h` 命中 `imeSuppressCache`（TTL 3 秒内，且命中的是刚才内部 IME 上屏的文本）→ **直接丢弃**，绝不写入电脑剪贴板。
   - 若 `h == lastHostHash`（与当前宿主机剪贴板一致）→ **直接丢弃**，杜绝 A→B→A 同步死循环。
   - 若该会话的 `clipboardSync == false`（用户在工具栏暂停了自动同步）→ **直接丢弃**。
   - 否则：更新 `lastHostHash = h`，通过 `/ws/control` 通知 Electron Main 写入宿主机剪贴板（Main 写入前先更新自身的 `lastWrittenHash = h`，避免 Main 自己的 250ms 轮询器再次把该文本当成宿主机新复制推回 Go Core）。
3. **宿主机剪贴板变化（Electron Main 监听）**：
   - Main 仅当存在至少一个启用 `clipboardSync=true` 的活跃会话时启动监听（250ms 轻量检查 + 窗口 `focus` 立即检查）。
   - 读取 `clipboard.readText()`，计算 SHA-256；若非空且 `hash !== lastWrittenHash && hash !== lastObservedHash`，更新 `lastObservedHash` 并调用 `POST /api/v1/clipboard/host-update`。
   - Go Core 向所有开启了 `clipboardSync=true` 的活跃会话下发 `SET_CLIPBOARD(seq, paste=false, text)`。
4. **暂停开关语义**：工具栏点击“暂停双向剪贴板同步”仅将 `clipboardSync` 置为 `false`（停止 Host↔Device 自动同步），**完全不影响中文 IME 上屏打字**。

---

## 5. Electron 桌面端详细设计

### 5.1 窗口模型与宽高比锁定 (`main/window-manager.ts`)

窗口装饰决策集中在 `shared/window-chrome.ts`（纯函数，可单测）：**OS 级窗口一律使用平台原生装饰**。

1. **主控台窗口（Dashboard）**：
   - 默认尺寸 `880 × 620`（最小 `720 × 520`），macOS 采用 `titleBarStyle: 'hiddenInset'` + 原生红绿灯 + `vibrancy: 'sidebar'`；Windows 11 采用系统原生标题栏 + `backgroundMaterial: 'mica'`。
   - 关闭行为：监听 `close` 事件，若 `settings.closeToTray === true` 且非正在应用退出，则 `e.preventDefault(); win.hide()`；否则正常销毁并退出应用。
2. **独立镜像窗口（MirrorWindow，含独立应用窗）**：
   - 每个 `sessionId` 对应唯一 `BrowserWindow`，顶部内置 28px 极细可拖拽标题栏，无黑边。
   - 窗口装饰：macOS 使用 `titleBarStyle: 'hiddenInset'` + `trafficLightPosition: { x: 12, y: 8 }`（红 = 关闭并结束会话，黄 = 最小化，标题栏左侧留 80px）；绿钮**刻意保持禁用**——AppKit 的 zoom 把宽高比套用在整窗上、忽略工具栏/标题栏的 extraSize（实测约 3% 变形）并贴左缘，而事后修正窗口框架会丢失 AppKit 缩放态导致无法还原，真正的全屏则必然出现黑边，二者待后续专项设计。Windows 保持 `frame: false`，由渲染层 `WindowsCaptionButtons` 绘制 Win11 规格的「最小化 / 缩放 / 关闭」（46×28，贴右缘），「缩放」= 等比放大到工作区并居中（`computeZoomBounds`），由主进程记录还原 bounds，拖边缩放即退出缩放态。
   - **严格宽高比锁定**：收到首帧 `VIDEO_CONFIG(videoW, videoH)` 时，计算内容区宽高比 `ratio = videoW / videoH`。
     - 窗口总高度 = 画布高度 + 顶部 28px 标题栏高度（右侧工具栏固定停靠占 44px 宽，参与宽高比计算的 extraSize）。
     - macOS 走 `setAspectRatio(ratio, { width: 44, height: 28 })`；Windows/Linux 通过 `win.on('will-resize', ...)` 拦截缩放，保证画布区域严格等于 `ratio`（零黑边），同时限制最小宽度 260px 且不超过当前所在显示器 `workArea` 的 92%。
   - **横竖屏平滑自适应**：当视频流宽高比发生翻转（如 `1080×2400` → `2400×1080`），保持窗口中心点与当前显示缩放因子不变，按新宽高比计算目标矩形，限制在当前屏幕 `workArea` 内后调用 `win.setBounds(nextBounds, true)` 平滑过渡。
   - **独立应用窗的虚拟屏**：`new_display=<W>x<H>/<dpi>` 由 `shared/app-display.ts` 按手机自身屏幕参数生成——分辨率取 `wm size` 并向下对齐到 16（硬件编码器宏块对齐要求），密度取核心探测的 `wm density` 生效值（`Device.densityDpi`，Override 优先）；探测不到密度时按典型手机密度估算，连分辨率都拿不到时才回退到保守的 `720x1280/280`。这样应用以与手机一致的分辨率和密度渲染，不会出现画面模糊、字号偏大。
   - **窗口位置/尺寸与置顶记忆**：按 `deviceKey` 记录最近一次窗口坐标与画布高度（竖屏基准），下次重开自动恢复。
3. **工具窗口（ToolWindow）**：文件管理 / 应用启动器 / 媒体库各自是独立 OS 窗口（路由 `/tool/<kind>/<serial>`，按 `kind:serial` 单例，重复打开仅聚焦），复用主控台的窗口装饰（`appWindowChrome`）。macOS 下由 `AppTitleBar` 提供可拖拽标题栏并为红绿灯留白，Windows 使用系统标题栏。面板本身不再绘制关闭按钮；应用启动器在成功启动独立应用后自关。所有广播事件（`transfer:progress`、`config:updated`、主题等）同样投递到工具窗口。
4. **窗口内对话框**（设置 / 无线配对 / 快捷键 / ROM 引导）统一套 `PlatformDialog`：macOS 为 sheet（贴标题栏下方居中滑出、直角顶 / 圆角底、无遮罩、无右上 X，由底部「取消 / 完成 / 关闭」按钮、Esc 或点击父窗口关闭）；Windows/Linux 为 WinUI 风格居中对话框或右侧面板，保留右上 X（`DialogCloseButton`）。

### 5.2 悬浮 / 可固定工具栏 (`components/FloatingToolbar.tsx`)
- **默认形态**：停靠镜像窗右侧边缘，鼠标移入右侧 32px 感应区平滑滑出，移出后 600ms 自动收起；顶部带 **图钉按钮**，点击后切换为常驻固定模式（窗口宽度自动增加 44px，不遮挡画面）。
- **按钮清单（全部配快捷键提示与双语 Tooltip）**：
  1. 返回（Back）
  2. 主页（Home）
  3. 多任务（App Switch）
  4. 音量 + / 音量 -
  5. 独立静音切换 + 悬浮音量滑块（Android 10 灰显并提示需 Android 11+）
  6. 息屏投屏切换（关闭/点亮手机屏幕）
  7. 一键无损截屏
  8. 窗口置顶切换（Always on Top）
  9. 屏幕旋转（触发旋转）
  10. 双向剪贴板同步开关（开启/暂停）
  11. 输入模式指示与快速切换（混合 IME / UHID 键盘）
  12. 图钉（悬浮 / 固定）

### 5.3 多设备音频与聚焦静音策略 (`media/audio-player.ts`)
- 每个镜像窗口独立持有 `AudioContext` + `AudioWorkletNode` + `GainNode`。
- `GainNode.gain` 的生效值由三者联合决定：
  ```ts
  const effectiveGain = (windowMuted || (muteUnfocusedAudio && !windowFocused)) ? 0 : windowVolume;
  ```
- Electron Main 在窗口 `focus`/`blur` 时将聚焦状态通知 Renderer，若用户开启了全局选项 `muteUnfocusedAudio`（“仅播放当前聚焦窗口的声音”），非聚焦窗口立即以 15ms 线性斜坡（`linearRampToValueAtTime`）平滑静音，避免切窗时出现突兀咔哒声。

### 5.4 拖放文件/APK 与截屏输出
- **拖放交互**：在 `MirrorWindow` 根容器监听 `dragenter / dragover / drop`，通过 Preload 的 `webUtils.getPathForFile(file)` 获取本地真实绝对路径：
  - 若所有拖入项均为 `.apk`：展示“松开以安装 APK”半透明蒙层，松开后调用 `install-apk` 并在窗口顶部以 Toast 进度条实时展示进度与安装结果。
  - 若包含普通文件或文件夹：展示“松开以发送至 `/sdcard/Download`”蒙层，松开后调用 `push` 并显示传输进度与取消按钮。
  - 混合拖入 `.apk` 与普通文件时自动分流处理。
- **截屏输出 (`main/screenshot.ts`)**：
  - 点击工具栏截屏或按快捷键（macOS `Cmd+Shift+S` / Windows `Ctrl+Shift+S`），Main 请求 Go Core `/api/v1/devices/{serial}/screenshot` 获取无损 PNG Buffer。
  - 根据全局设置 `screenshotMode`：
    - `both`（默认）：同时 `clipboard.writeImage(nativeImage.createFromBuffer(png))` + 保存到 `<Pictures>/PhoneMirror/PhoneMirror_<model>_<YYYYMMDD_HHmmss>.png`。
    - `clipboard`：仅写入剪贴板。
    - `file`：仅保存文件。
  - 完成后在镜像窗底部弹出 2 秒轻量 Toast（保存文件时附带“打开目录”按钮）。

---

## 6. 预设档位、配置持久化 Schema 与国际化

### 6.1 画质三档预设 (`shared/presets.ts`)

| 档位 ID | 中文名 | English | `maxSize` | `maxFps` | `videoBitRate` | 适用场景 |
|---|---|---|---|---|---|---|
| `low_latency` | 极速低延迟 | Low Latency | `1280` | `60` | `4_000_000` (4 Mbps) | 弱 Wi-Fi / 低配电脑 |
| `balanced` | 均衡（默认） | Balanced | `1920` | `60` | `8_000_000` (8 Mbps) | 日常 USB / 良好 Wi-Fi |
| `high_quality` | 原画高刷 | Native / High FPS | `0`（原生） | `120` | `16_000_000` (16 Mbps) | USB 直连高刷屏手机 |

> 编码策略：默认 `h264`；若当前为无线连接且全局开启 `preferHevcOnWifi` 且本机 Chromium `VideoDecoder.isConfigSupported` 确认支持 H.265 硬解，则优先使用 `h265`，失败自动回退 `h264`。

### 6.2 本地持久化配置 Schema (`config.json`)
存储路径：macOS `~/Library/Application Support/PhoneMirror/config.json`，Windows 11 `%APPDATA%\PhoneMirror\config.json`（使用“写临时文件 + rename”原子写入，防止异常断电损坏）。

```json
{
  "schemaVersion": 1,
  "general": {
    "language": "system",
    "theme": "system",
    "closeToTray": true,
    "autoOpenOnSingleDevice": false,
    "muteUnfocusedAudio": false,
    "preferHevcOnWifi": true,
    "customAdbPath": "",
    "filePushTargetDir": "/sdcard/Download",
    "screenshotMode": "both",
    "screenshotDir": ""
  },
  "devices": {
    "<deviceKey>": {
      "alias": "",
      "preset": "balanced",
      "audioEnabled": true,
      "volume": 1.0,
      "muted": false,
      "screenOffOnMirror": false,
      "stayAwake": true,
      "clipboardSync": true,
      "inputMode": "hybrid",
      "alwaysOnTop": false,
      "toolbarPinned": false,
      "windowBounds": { "x": 120, "y": 80, "height": 780 }
    }
  }
}
```

### 6.3 国际化与主题
- **i18n**：内置 `zh-CN.json` 与 `en-US.json` 两套完整词典；`general.language === "system"` 时依据 `app.getLocale()` 自动匹配（`zh*` → `zh-CN`，其余 → `en-US`）；切换语言后即时更新主控台、所有镜像窗及系统托盘菜单。
- **主题**：监听 Electron `nativeTheme.on('updated')`，根据 `general.theme`（`system` / `light` / `dark`）切换根元素 `.dark` class，所有 UI Token 通过 CSS 变量定义。

---

## 7. 会话状态机、错误码与边界条件

### 7.1 镜像会话状态机

```text
  [IDLE]
    │ POST /api/v1/sessions
    v
  [STARTING] ──(ADB/Push/Server 启动失败)──> [ERROR]
    │ Video/Control Socket 就绪
    v
  [STREAMING] <───────────────────────────────┐
    │ (流意外断开 / 设备掉线)                   │ (设备恢复 + 重建成功)
    v                                         │
  [RECONNECTING] (1s → 2s → 4s → 8s, ≤60s) ───┘
    │ 超过 60s 未恢复
    v
  [DISCONNECTED_WAIT_MANUAL] ──(用户点“立即重连”)──> [STARTING]
    │ 任意状态收到 DELETE /sessions/{id} 或应用退出
    v
  [CLOSING] ──(恢复亮屏 + 关闭连接)──> [CLOSED]
```

### 7.2 统一结构化错误码与告警码

| Code | 类型 | 触发场景 | 前端处理与引导 |
|---|---|---|---|
| `ERR_ADB_NOT_FOUND` | Error | 无运行中 daemon 且未找到系统/内置 `adb` | 弹窗引导在设置中指定 `adb` 路径或修复安装 |
| `ERR_ADB_DAEMON_FAILED` | Error | 拉起 ADB daemon 超时或失败 | 提示检查 5037 端口占用与重试 |
| `ERR_DEVICE_UNAUTHORIZED` | Error | 设备状态为 `unauthorized` | 显示“请在手机上点击『允许 USB 调试』并勾选一律允许”图文引导 |
| `ERR_DEVICE_OFFLINE` | Error | 设备处于 `offline` 状态 | 提示重新插拔数据线或重启手机 USB 调试 |
| `ERR_ANDROID_UNSUPPORTED` | Error | 设备 API Level < 29（低于 Android 10） | 提示 MVP 最低要求 Android 10+ |
| `ERR_WIRELESS_PAIR_FAILED` | Error | 配对码错误、端口过期或不在同一局域网 | 高亮提示确认手机“无线调试”弹窗未关闭且同网段 |
| `ERR_SCRCPY_PUSH_FAILED` | Error | 推送 `scrcpy-server.jar` 失败（如 `/data/local/tmp` 权限/空间不足） | 展示具体 ADB 错误详情与重试按钮 |
| `ERR_SESSION_START_TIMEOUT` | Error | 5 秒内未建立 `scrcpy` 通道 | 提示重试并记录日志路径 |
| `ERR_APK_INSTALL_FAILED` | Error | `pm install -r` 失败（签名冲突/架构不匹配/用户拒绝） | 展示解析后的可读中文/英文原因 |
| `WARN_INPUT_PERMISSION_DENIED` | Warning | 捕获 `INJECT_EVENTS` `SecurityException` | 画面继续保持，顶部/弹层按品牌展示一步步设置指引（如小米：开发者选项 → 开启“USB 调试（安全设置）”；OPPO/一加：开启“禁止权限监控”；vivo：开启“USB 模拟点击”） |
| `WARN_AUDIO_UNAVAILABLE` | Warning | Android 10 或部分 ROM 拒绝音频转发 | 画面继续保持，自动降级为纯画面并灰显静音按钮 |
| `WARN_VIDEO_FALLBACK_H264` | Warning | H.265 编码/硬解失败自动回退到 H.264 | 轻量提示已自动切换为 H.264 保障流畅度 |

### 7.3 关键边界条件处理
1. **单设备插入自动弹窗去重**：仅在应用运行期间检测到“新上线为 `device` 状态”且当前无任何镜像窗打开、已连接在线设备总数为 1、且该设备在过去 5 秒内未被用户主动关闭镜像窗时触发自动弹窗，避免用户手动关窗后立刻又被弹起。
2. **息屏状态异常保护**：只要会话曾下发过 `SCREEN_OFF=1`，在 `CLOSING`、`stdin EOF`、Go Core `SIGINT/SIGTERM` 路径中均先显式下发 `SCREEN_OFF=0`（唤醒屏幕）再等待 `scrcpy-server` 的 `cleanup=true` 退出（最多等 800ms）。
3. **高帧率背压防 OOM**：Go Core 对每个 WebSocket 客户端配置有界发送通道（视频容量 16 帧，音频容量 32 包）；若某个客户端消费缓慢导致通道满，丢弃旧的非关键视频帧并标记 `needKeyframe = true`，等待下一 IDR 帧立即恢复，绝不阻塞读取线程或引发内存暴涨。
4. **Windows 11 / macOS 路径与剪贴板差异**：
   - Windows 11 打包资源除 `adb.exe` 外，必须同目录携带 `AdbWinApi.dll` 与 `AdbWinUsbApi.dll`；
   - 文件拖放路径中的空格与特殊字符在 Android shell 执行 `am broadcast` 时采用严格 POSIX 单引号转义，防止命令注入或路径截断。
