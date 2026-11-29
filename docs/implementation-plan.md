# PhoneMirror 实施计划

> 版本：v1.0  
> 关联文档：`docs/architecture.md`、`docs/detailed-design.md`  
> 总阶段数：**8 个阶段**（按严格依赖顺序推进，每阶段完成后独立编译与测试验证，再进入下一阶段）

---

## 总览路线图

| 阶段 | 名称 | 核心交付 | 前置依赖 |
|---|---|---|---|
| **Phase 1** | 仓库骨架、依赖拉取与工具链基线 | Monorepo 结构、Go/Electron 最小可运行闭环、`deps.lock.json` 与校验脚本 | 无 |
| **Phase 2** | Go Core：ADB 零侵入协议、设备监听与无线发现 | 纯 Go ADB 客户端、5037 复用、设备元数据/指纹、无线配对、mDNS 发现 | Phase 1 |
| **Phase 3** | Go Core：`scrcpy-server` 引擎、媒体解析与会话状态机 | server 推送/握手、H.264/H.265 参数集解析、Opus 拆包、重连、息屏恢复、ROM 检测 | Phase 2 |
| **Phase 4** | Go Core：控制面 HTTP/WS、数据面二进制 WS、剪贴板与传输 | REST API、`/ws/control`、`/ws/session/{id}/stream`、防污染剪贴板协调器、Sync 文件/APK/截屏 | Phase 3 |
| **Phase 5** | Electron 主进程核心架构与系统集成 | Go Core 守护与鉴权握手、多窗口宽高比与横竖屏管理、托盘、宿主机剪贴板桥接、配置持久化 | Phase 4 |
| **Phase 6** | 媒体低延迟播放与无缝输入管线 | WebCodecs `VideoDecoder` 零积压渲染、`AudioWorklet` 抖动缓冲、键鼠/捏合/IME/UHID 控制器 | Phase 5 |
| **Phase 7** | 主控台 UI、镜像窗 UI、引导体系与国际化/主题 | Dashboard、无线配对弹窗、悬浮/固定工具栏、拖放与截屏 Toast、ROM 权限引导、中英双语与浅深主题 | Phase 6 |
| **Phase 8** | 跨平台打包配置、全量测试矩阵与端到端验证 | `electron-builder.yml`、macOS/Win11 构建脚本、单元/集成/真机验收清单 | Phase 7 |

---

## Phase 1：仓库骨架、依赖拉取与工具链基线

### 1.1 任务清单
1. 初始化仓库结构与 `.gitignore`（排除 `node_modules/`、`desktop/dist/`、`desktop/out/`、`desktop/resources/bin/`、`desktop/resources/scrcpy/` 等产物目录）。
2. 初始化 `core/go.mod`（`github.com/phonemirror/core`，Go 1.25+），实现 `core/cmd/phonemirror-core/main.go` 最小骨架：
   - 校验 `PHONEMIRROR_AUTH_TOKEN` 与 `--listen 127.0.0.1:0`
   - 暴露 `/api/v1/health`（带 Bearer Token 鉴权中间件）
   - 启动成功后向 `stdout` 输出 ready JSON 行，并监听 `stdin EOF` 退出。
3. 初始化 `desktop/`（`pnpm` + `electron-vite` + React 19 + TypeScript + Tailwind CSS + `vitest`）。
4. 编写 `scripts/deps.lock.json` 与 `scripts/fetch-deps.mjs`：锁定 `scrcpy-server`（v3.x）及 Google 官方 `platform-tools`（macOS / Windows）版本与 SHA256，支持校验下载与幂等缓存。
5. 编写 `scripts/build-core.mjs`（`CGO_ENABLED=0` 编译当前平台或交叉编译 `darwin/arm64`、`darwin/amd64`、`windows/amd64`）与 `scripts/dev.mjs`。

### 1.2 产出文件
- `.gitignore`、`README.md`
- `scripts/deps.lock.json`、`scripts/fetch-deps.mjs`、`scripts/build-core.mjs`、`scripts/dev.mjs`
- `core/go.mod`、`core/cmd/phonemirror-core/main.go`、`core/internal/errs/codes.go`
- `desktop/package.json`、`desktop/electron.vite.config.ts`、`desktop/tsconfig.json`、`desktop/tailwind.config.ts`、`desktop/src/main/index.ts`、`desktop/src/preload/index.ts`、`desktop/src/renderer/index.html`、`desktop/src/renderer/main.tsx`

### 1.3 验收标准与验证命令
- `scripts/fetch-deps.mjs` 能完成下载、SHA256 校验，并把 `adb` 与 `scrcpy-server.jar` 放到 `desktop/resources/`。
- `phonemirror-core` 启动后输出合法 ready JSON，未带 Token 访问 `/api/v1/health` 返回 `401`，带正确 Token 返回 `200`，关闭 `stdin` 后 1 秒内自行退出。
```sh
cd core && CGO_ENABLED=0 go build ./cmd/phonemirror-core && go test ./...
node scripts/fetch-deps.mjs --platform=current
cd desktop && pnpm install && pnpm run typecheck && pnpm run build
```

---

## Phase 2：Go Core — ADB 零侵入协议、设备监听与无线发现

### 2.1 任务清单
1. 实现 `core/internal/adb/client.go`：纯 Go ADB Smart-Socket 协议（4 位 hex 长度头、`OKAY`/`FAIL` 解析、Host 命令、Transport 绑定、`shell`/`exec` 通道）。
2. 实现 `core/internal/adb/daemon.go`：探测 `127.0.0.1:${ANDROID_ADB_SERVER_PORT:-5037}`，已存在则零侵入复用；未运行时按“自定义路径 → 系统 PATH/`ANDROID_HOME` → 内置 `adb`”顺序拉起分离进程。
3. 实现 `core/internal/adb/tracker.go`：维护 `host:track-devices-l` 长连接（断线自动重连）、并发批处理采集设备元数据（品牌、型号、Android 版本、API Level、分辨率、`ro.serialno` 物理指纹、WLAN IP），支持 `unauthorized` / `offline` / `device` 状态识别与 Android < 10 标记。
4. 实现 `core/internal/adb/wireless.go`：USB 一键切无线（`tcpip:5555` + `host:connect`）、无线连接/断开、Android 11+ 配对码配对（`host:pair:<code>:<ip>:<port>`）。
5. 实现 `core/internal/mdns/discovery.go`：局域网监听 `_adb-tls-connect._tcp.local.` 与 `_adb-tls-pairing._tcp.local.`，输出结构化 `MdnsDevice` 列表并与已连接设备去重。
6. 编写基于 Mock ADB TCP Server 的单元测试（覆盖协议解析、复用逻辑、`unauthorized` 识别、无线配对命令、断线恢复）。

### 2.2 产出文件
- `core/internal/adb/client.go`、`daemon.go`、`tracker.go`、`wireless.go`
- `core/internal/adb/*_test.go`
- `core/internal/mdns/discovery.go`、`discovery_test.go`

### 2.3 验收标准与验证命令
- 本机已有 Android Studio / 系统 ADB daemon 运行时，PhoneMirror 直接复用且原有 ADB 进程 PID 不变。
- 单元测试 100% 通过且无竞态（`-race`）。
```sh
cd core && go test -race -v ./internal/adb/... ./internal/mdns/...
```

---

## Phase 3：Go Core — `scrcpy-server` 引擎、媒体解析与会话状态机

### 3.1 任务清单
1. 实现 `core/internal/scrcpy/h26x.go`：
   - Annex-B NAL 单元拆分（兼容 3B/4B 起始码 `00 00 01` / `00 00 00 01`）
   - H.264 SPS 解析 → 提取 `avc1.PPCCLL` 与编码宽高
   - H.265 VPS/SPS 解析 → 提取 `hvc1.*` 编解码器字符串
2. 实现 `core/internal/scrcpy/protocol.go`：
   - 解析 `scrcpy` v3.x 视频/音频 Codec Meta 与 12 字节 Frame Meta（`CONFIG_PACKET` / `KEY_FRAME` / `PTS`）
   - 编码所有上行控制消息（`INJECT_KEYCODE`、`INJECT_TEXT`、`INJECT_TOUCH_EVENT`、`INJECT_SCROLL_EVENT`、`SET_CLIPBOARD`、`SET_DISPLAY_POWER`、`ROTATE_DEVICE`、`EXPAND_NOTIFICATION_PANEL`、`UHID_CREATE`、`UHID_INPUT`、`UHID_DESTROY`）
   - 解码设备下行控制消息（`DEVICE_MSG_TYPE_CLIPBOARD`、`DEVICE_MSG_TYPE_ACK_CLIPBOARD`、`DEVICE_MSG_TYPE_UHID_OUTPUT`）。
3. 实现 `core/internal/scrcpy/uhid.go`：标准 8 字节 USB Boot Keyboard HID Descriptor 与 `UHID_INPUT` 报告构造。
4. 实现 `core/internal/scrcpy/server.go`：`scrcpy-server.jar` 校验与推送、启动 `app_process`、`tunnel_forward=true` + 随机 `scid` 多路 socket 握手、stderr 实时扫描国产 ROM `INJECT_EVENTS` `SecurityException`。
5. 实现 `core/internal/scrcpy/session.go`：
   - 完整会话状态机（`IDLE → STARTING → STREAMING → RECONNECTING → DISCONNECTED_WAIT_MANUAL → CLOSING → CLOSED`）
   - 最新 `CONFIG_PACKET` 缓存与 IDR 关键帧前置拼接
   - Android 10 自动关闭音频 + 运行时音频拒绝平滑降级
   - 退避重连（`1s → 2s → 4s → 8s`，上限 60s）
   - 息屏恢复兜底（关闭/异常退出前显式发送 `SET_DISPLAY_POWER(on)` + 等待 `cleanup=true`）。

### 3.2 产出文件
- `core/internal/scrcpy/h26x.go`、`protocol.go`、`uhid.go`、`server.go`、`session.go`
- `core/internal/scrcpy/*_test.go`（含 H.264/H.265 真实测试向量、控制包黄金字节测试、状态机与息屏恢复测试、ROM 错误解析测试）

### 3.3 验收标准与验证命令
- H.264/H.265 解析测试、协议编码解码测试、状态机重连与退出亮屏恢复测试全部通过且无竞态。
```sh
cd core && go test -race -v ./internal/scrcpy/...
```

---

## Phase 4：Go Core — HTTP/WS 服务端、双向剪贴板防污染与文件传输

### 4.1 任务清单
1. 实现 `core/internal/clipboard/coordinator.go`：
   - 全局单调序号分配 + `pendingSeq`（区分 `SYNC_HOST` 与 `INTERNAL_IME`）
   - `imeSuppressCache`（TTL 3s）+ `lastHostHash` 哈希防回环
   - 严格保证内部中文 IME 上屏绝不触发宿主机剪贴板回调；`clipboardSync=false` 仅暂停同步不阻塞 IME。
2. 实现 `core/internal/adb/sync.go`、`core/internal/adb/actions.go` 与 `core/internal/transfer/manager.go`：
   - ADB Sync v1 单文件与递归目录推送、字节进度回调、取消支持、POSIX 安全转义 `MEDIA_SCANNER_SCAN_FILE` 广播
   - APK 推送 + `pm install -r -t` + 临时文件清理与失败原因解析
   - `exec:screencap -p` 无损 PNG 截屏。
3. 实现 `core/internal/server/http.go`、`ws_control.go`、`ws_stream.go`、`types.go`：
   - 完成 `detailed-design.md` 第 3 节定义的全部 REST API、`/ws/control` 与 `/ws/session/{id}/stream` 二进制帧编解码
   - 数据面背压队列（视频 16 帧、音频 32 包，消费慢时丢弃非关键帧并等下一个 IDR）
   - `POST /api/v1/shutdown` 全会话优雅关闭编排。
4. 在 `core/cmd/phonemirror-core/main.go` 装配全部模块。

### 4.2 产出文件
- `core/internal/clipboard/coordinator.go`、`coordinator_test.go`
- `core/internal/adb/sync.go`、`actions.go`、`sync_test.go`
- `core/internal/transfer/manager.go`、`manager_test.go`
- `core/internal/server/http.go`、`ws_control.go`、`ws_stream.go`、`types.go`、`server_test.go`

### 4.3 验收标准与验证命令
- 剪贴板协调器单测完整覆盖：Host→Device、Device→Host、A→B→A 去重、IME 上屏不污染宿主机剪贴板、暂停同步时仍可中文打字。
- 全量 Go 静态检查与竞态测试零告警通过。
```sh
cd core && go vet ./... && go test -race -count=1 ./... && CGO_ENABLED=0 go build ./cmd/phonemirror-core
```

---

## Phase 5：Electron 主进程核心架构与系统集成

### 5.1 任务清单
1. 实现 `desktop/src/shared/`：共享 TypeScript 类型（`types.ts`）、二进制数据面帧编解码（`protocol.ts`）、DOM→Android/HID 键码映射（`keymap.ts`）、三档画质预设（`presets.ts`）及其 `vitest` 单测。
2. 实现 `desktop/src/main/config-store.ts`：遵循 `config.json` Schema，按 `deviceKey` 持久化设备偏好与窗口坐标，原子文件写入与 schema 迁移保护。
3. 实现 `desktop/src/main/core-manager.ts` 与 `core-client.ts`：
   - 生成 32 字节随机 Token 经环境变量注入 Go Core
   - 解析 stdout ready 握手、维护 `/ws/control` 长连接
   - Go Core 异常退出自动退避拉起（最多 3 次）与优雅退出调用 `/api/v1/shutdown`。
4. 实现 `desktop/src/main/window-manager.ts`：
   - 主控台窗口管理（关闭最小化到托盘 vs 直接退出）
   - 每设备独立无边框镜像窗（严格锁定视频宽高比、`will-resize` 约束、工具栏悬浮/固定宽度动态调整、横竖屏平滑 `setBounds` 过渡、窗口置顶与多显示器 `workArea` 保护）
   - 单设备插入自动弹窗（含 5 秒手动关闭防重弹冷却）与聚焦状态广播（支撑“仅聚焦窗出声”）。
5. 实现 `desktop/src/main/tray-manager.ts`（macOS 菜单栏与 Windows 11 托盘动态设备菜单）、`clipboard-bridge.ts`（250ms 轻量检测 + 窗口聚焦检测 + `lastWrittenHash` 防回环）、`screenshot.ts`（复制剪贴板 / 保存 `Pictures/PhoneMirror` / 双输出）与 `ipc-handlers.ts` + `preload/index.ts`。

### 5.2 产出文件
- `desktop/src/shared/types.ts`、`protocol.ts`、`keymap.ts`、`presets.ts`、`*.test.ts`
- `desktop/src/main/index.ts`、`core-manager.ts`、`core-client.ts`、`window-manager.ts`、`tray-manager.ts`、`clipboard-bridge.ts`、`config-store.ts`、`screenshot.ts`、`ipc-handlers.ts`
- `desktop/src/preload/index.ts`

### 5.3 验收标准与验证命令
- `shared/` 协议编解码、键码映射、配置读写及窗口宽高比计算单测全部通过。
- Electron 主进程可正常拉起 Go Core、完成鉴权握手并建立 `/ws/control`；退出应用时 Go Core 干净退出无残留进程。
```sh
cd desktop && pnpm run typecheck && pnpm run test && pnpm run build
```

---

## Phase 6：媒体低延迟播放与无缝输入管线

### 6.1 任务清单
1. 实现 `desktop/src/renderer/media/video-decoder.ts`：
   - `VideoDecoder` 配置（`hardwareAcceleration: 'prefer-hardware'`、`optimizeForLatency: true`、Annex-B 模式）
   - H.265 硬解能力探测（`isConfigSupported`）与失败自动触发回退 H.264
   - 仅保留最新解码 `VideoFrame` 并在下一帧到达时立即 `close()` 释放显存，配合 `requestAnimationFrame` 在 HiDPI Canvas 上无模糊渲染
   - 监听宽高变化通知 Electron Main 实时更新镜像窗宽高比/横竖屏尺寸。
2. 实现 `desktop/src/renderer/media/pcm-worklet.ts` 与 `audio-player.ts`：
   - Opus `AudioDecoder` → `AudioWorkletProcessor` 环形抖动缓冲（容量 100ms、目标水位 40ms、高水位平滑追帧、欠载淡出防爆音）
   - 结合单窗静音、音量滑块及 `muteUnfocusedAudio` 的 `GainNode` 15ms 线性斜坡平滑静音。
3. 实现 `desktop/src/renderer/input/pinch.ts` 与 `controller.ts`：
   - 鼠标左键触控、右键返回、中键主页、滚轮平滑滚动
   - `Alt + 拖动`、`Ctrl/Cmd + 滚轮` 与 macOS 触控板原生双指捏合（`wheel` + `ctrlKey`）双指针合成
   - macOS `Cmd + C/V/X/A/Z` 自动映射至 Android `Ctrl` 组合键；`Cmd/Ctrl + V` 前置剪贴板同步等待（≤80ms）
   - 透明聚焦代理 `<textarea>` 捕获中文/IME `compositionend` 并通过 `TEXT_IME_COMMIT` 发送
   - `uhid` 模式下切换为物理按键 `UHID_KEY_REPORT` 报告。

### 6.2 产出文件
- `desktop/src/renderer/media/video-decoder.ts`、`audio-player.ts`、`pcm-worklet.ts`
- `desktop/src/renderer/input/pinch.ts`、`controller.ts`
- 对应单元测试：`desktop/src/renderer/input/*.test.ts`、`desktop/src/renderer/media/*.test.ts`

### 6.3 验收标准与验证命令
- 捏合双指针生成器、快捷键映射（含 macOS `Cmd` 转换与 IME 组合态拦截）、PCM 环形缓冲区水印逻辑单测全部通过。
```sh
cd desktop && pnpm run typecheck && pnpm run test
```

---

## Phase 7：主控台 UI、镜像窗 UI、引导体系与国际化/主题

### 7.1 任务清单
1. 实现国际化（`renderer/i18n/zh-CN.json`、`en-US.json`）与浅色/深色主题系统（跟随系统 + 手动锁定，贴合 macOS / Windows 11 原生视觉风格）。
2. 实现主控台 `Dashboard.tsx` 与子组件：
   - 已连接设备卡片（USB/Wi-Fi 徽章、电量/型号/Android 版本、一键镜像、USB 一键切无线、断开无线、按设备快捷偏好）
   - 局域网 mDNS 发现设备列表（一键连接 / 一键填入配对弹窗）
   - `WirelessPairModal.tsx`（Android 11+ IP:端口 + 6 位配对码连接）
   - `SettingsDrawer.tsx`（通用设置、ADB 路径与 daemon 状态、三档画质默认与无线 H.265 开关、截屏与文件目录、关闭到托盘、单机自动弹窗、仅聚焦窗出声、语言与主题）。
3. 实现独立镜像窗口 `MirrorWindow.tsx` 与子组件：
   - 28px 极细标题栏（设备名、USB/Wi-Fi 状态、实时 FPS、置顶与关闭）
   - 无黑边画布 + 悬浮/图钉固定切换的 `FloatingToolbar.tsx`（12 项完整功能）
   - 拖放文件/APK 全窗感知蒙层与 `TransferToast.tsx`（进度条、取消按钮、成功/失败结果与截屏“打开目录”）
   - 断线重连轻量蒙层（保留窗口原位，显示重试状态与“立即重连”按钮）
   - `RomPermissionGuide.tsx`（针对 `unauthorized` 与小米/OPPO/vivo/华为/通用 `INJECT_EVENTS` 受限状态的分步引导）。

### 7.2 产出文件
- `desktop/src/renderer/i18n/zh-CN.json`、`en-US.json`、`index.ts`
- `desktop/src/renderer/theme/styles.css`
- `desktop/src/renderer/pages/Dashboard.tsx`、`MirrorWindow.tsx`
- `desktop/src/renderer/components/DeviceCard.tsx`、`WirelessPairModal.tsx`、`SettingsDrawer.tsx`、`FloatingToolbar.tsx`、`TransferToast.tsx`、`RomPermissionGuide.tsx`

### 7.3 验收标准与验证命令
- `zh-CN` 与 `en-US` 键集合 100% 一致（通过单测校验无缺失键）。
- TypeScript 严格模式零错误、Tailwind 样式构建无告警、生产构建成功。
```sh
cd desktop && pnpm run typecheck && pnpm run test && pnpm run build
```

---

## Phase 8：跨平台打包配置、全量测试矩阵与端到端验证

### 8.1 任务清单
1. 编写 `desktop/electron-builder.yml`（预留签名/公证与自动更新扩展位）：
   - macOS：目标 `dmg` + `zip`（`x64` 与 `arm64`），通过 `extraResources` 按 `${arch}` 注入对应 `phonemirror-core`、`adb` 与 `scrcpy-server.jar`。
   - Windows 11：目标 `nsis`（安装包）+ `portable`（便携版，x64），注入 `phonemirror-core.exe`、`adb.exe`、`AdbWinApi.dll`、`AdbWinUsbApi.dll` 与 `scrcpy-server.jar`。
2. 补齐 `desktop/resources/icons/` 应用图标与 macOS 模板托盘图标 / Windows 托盘图标。
3. 编写 Go + Desktop 联合集成测试脚本（使用本地模拟服务端或真实连接 Android 设备执行端到端冒烟验证），覆盖以下关键验收用例：
   - **ADB 零侵入**：启动前后本机已有 `adb` daemon PID 未变化。
   - **投屏与自适应**：打开镜像窗无黑边、60fps 流畅、旋转横竖屏窗口平滑等比缩放。
   - **音频与降级**：Android 11+ 音画同步无爆音，多机开启“仅聚焦窗出声”切换顺滑；Android 10 降级纯画面无报错。
   - **输入与剪贴板防污染**：电脑中文输入法连续打字上屏，验证手机收到正确中文且**电脑原剪贴板内容未被覆盖**；手机复制文本同步到电脑、电脑复制文本 `Cmd/Ctrl+V` 粘贴到手机；切换 UHID 模式可正常打字。
   - **拖放与截屏**：拖放 APK 完成覆盖安装；拖放图片/目录到 `/sdcard/Download` 且手机相册可见；截屏同时写入剪贴板并落盘 PNG。
   - **异常恢复**：拔线重连窗口原地自动恢复；开启息屏投屏后强杀桌面进程，手机自动恢复亮屏；模拟 `INJECT_EVENTS` 触发 ROM 引导提示。

### 8.2 产出文件
- `desktop/electron-builder.yml`
- `desktop/resources/icons/*`
- `scripts/package.mjs`（统一串联 `fetch-deps` → `build-core` → `electron-vite build` → `electron-builder`）

### 8.3 最终全量验证命令列表
```sh
# 1. Go Core 全量静态检查、竞态单元测试与三平台交叉编译验证
cd core && go vet ./... && go test -race -count=1 ./...
node scripts/build-core.mjs --platform=all

# 2. 外部依赖拉取与 SHA256 校验
node scripts/fetch-deps.mjs --platform=all

# 3. Desktop 类型检查、单元测试与生产构建
cd desktop && pnpm run typecheck && pnpm run test && pnpm run build

# 4. 本地目标平台安装包打包验证（macOS 本机验证 dmg/zip；CI/Win11 验证 NSIS/Portable）
cd desktop && pnpm run package:mac
```
