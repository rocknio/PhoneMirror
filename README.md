[English](README_EN.md) | **简体中文**

# PhoneMirror

**PhoneMirror** 是一款面向 **macOS（Intel / Apple Silicon）** 与 **Windows 11** 的跨平台桌面应用，通过 USB 或局域网无线 ADB 将一台或多台免 Root Android 10+ 手机以超低延迟、无黑边的方式镜像到独立桌面窗口中，并提供接近原生桌面应用的无缝操控体验。

---

## 核心特性

- **超低延迟音视频镜像**
  - 基于成熟的 `scrcpy-server`（v3.3.4，Apache-2.0）协议，Go 核心零 CGO、零 FFmpeg 纯透传压缩流，桌面端使用 Chromium **WebCodecs `VideoDecoder`** 硬件解码 + **`AudioDecoder` + `AudioWorklet`** 低延迟环形抖动缓冲播放 Opus 音频（Android 11+ 自动启用，Android 10 自动降级为纯画面）。
  - 支持三档画质预设并按物理设备记忆偏好：**极速低延迟**（1280p / 60fps / 4Mbps）、**均衡默认**（1920p / 60fps / 8Mbps）、**原画高刷**（原生分辨率 / 120fps / 16Mbps）；无线模式在硬件支持时可优先尝试 H.265/HEVC 并自动回退 H.264。
  - 支持息屏投屏与防休眠，异常断线自动退避重连，正常关闭或进程异常退出时自动恢复手机亮屏与系统原始状态。

- **无缝桌面操控体验**
  - **严格等比无黑边窗口**：macOS 使用原生 `setAspectRatio` 等比缩放，手机横竖屏旋转时桌面窗口自动平滑旋转适配；支持窗口置顶、悬浮/图钉固定紧凑快捷工具栏。窗口装饰跟随平台：macOS 为原生红绿灯，Windows 11 为标题栏按钮（最小化 / 等比缩放 / 关闭）；文件管理、应用启动器、媒体库是独立原生窗口，设置等对话框按 macOS sheet / WinUI 规范呈现。
  - **完整键鼠与手势**：左键点按/拖拽、右键返回、中键主页、平滑滚轮、`Alt + 拖动` / `Ctrl(Cmd) + 滚轮` / macOS 触控板原生双指捏合缩放；macOS 下 `Cmd + C/V/X/A/Z` 自动映射为 Android `Ctrl` 快捷键。
  - **中文 IME + 双向剪贴板防污染**：默认零手机依赖混合模式，可直接使用电脑本机中文/日文/Emoji 输入法向手机打字，并通过独立序号与回声抑制缓存确保**中文上屏绝不污染电脑原剪贴板**；内置 **UHID 物理键盘模式**兜底特殊密码输入框；纯文本双向实时拷贝粘贴，工具栏支持一键暂停自动同步。
  - **双向文件传输与无损截屏**：直接将 `.apk` 拖入镜像窗口自动覆盖安装（`pm install -r -t`）；拖入任意文件或文件夹自动推送到手机 `/sdcard/Download`（可配置）并刷新 Android 媒体库；内置 **手机文件管理独立窗口**（支持常用目录快捷直达、面包屑导航、文件名搜索过滤、隐藏文件切换及单选/多选/整目录下载到电脑）；一键抓取无损 PNG 截屏（默认同时复制到剪贴板并保存到 `Pictures/PhoneMirror`）。

- **零侵入 ADB 管理与多设备支持**
  - 优先直连复用本机已在运行的 ADB daemon（`127.0.0.1:5037`），不干扰 Android Studio 或系统已有调试连接；未运行时按「自定义路径 → 系统 ADB → 内置精简 ADB」顺序自动拉起。
  - 支持 USB ADB、USB 一键切无线、Android 11+ 6 位配对码无线调试以及局域网 mDNS 自动发现；同一台物理手机多通道（USB + Wi-Fi / 多条无线）自动识别并合并为单张卡片，清晰展示设备**品牌、商业机型名与硬件型号**。
  - 系统托盘 / 菜单栏常驻，支持单机接入可选自动弹出镜像窗、多设备独立音量/静音与「仅播放当前聚焦窗口声音」、简体中文 / English 双语及浅色 / 深色系统主题跟随。

---

## 系统架构

```text
+-----------------------------------------------------------------------------+
|                    Desktop (Electron + React + TS + Tailwind)               |
|                                                                             |
|  [Electron Main]                           [Renderer Windows (Sandboxed)]   |
|  - CoreManager (Go 子进程托管 + Token)      - Dashboard 主控台 / 配对 / 设置  |
|  - WindowManager (多窗 / 等比 / 横竖屏)     - MirrorWindow #1..N             |
|  - TrayManager / ConfigStore / Screenshot    * WebCodecs VideoDecoder       |
|  - ClipboardBridge (宿主机剪贴板防回环)       * Opus AudioWorklet 抖动缓冲    |
|            | HTTP REST + /ws/control         * 键鼠 / 捏合 / IME / UHID      |
+------------|----------------------------------------------|-----------------+
             | 127.0.0.1:<随机端口> (Bearer Token 鉴权)     | 二进制 WebSocket 直连
+------------v----------------------------------------------v-----------------+
|                       Core (Pure Go, CGO_ENABLED=0)                         |
|  - ADB Smart-Socket Client (5037 复用 / Sync v1 / 无线配对 / 无损截屏)        |
|  - mDNS 局域网无线调试发现 (_adb-tls-connect / _adb-tls-pairing)              |
|  - Scrcpy Engine (v3.3.4 协议 / H.264 & H.265 SPS 解析 / GOP 缓存 / UHID)    |
|  - ClipboardCoordinator (IME 序号隔离防污染) / TransferManager               |
+------------------------------------+----------------------------------------+
                                     | ADB localabstract:scrcpy_<scid>
                                     v
                    Android 10+ 真机 (免 Root, scrcpy-server.jar)
```

- **控制面与数据面分离**：设备管理、配置、文件传输与剪贴板协调经 Electron Main 走 HTTP REST + `/ws/control`；高频视频帧、Opus 音频包与键鼠触控事件由镜像窗口 Renderer 通过紧凑大端序二进制 WebSocket 直连本地 Go Core，绕过 Main 进程 IPC 拷贝。

---

## 操控与快捷键速查

| 操作 / 快捷键 | 对应手机行为 |
|---|---|
| 鼠标左键点击 / 拖拽 | 触屏点击 / 长按 / 滑动 |
| 鼠标右键 | 返回（Back） |
| 鼠标中键 | 主页（Home） |
| 鼠标滚轮 / 触控板滚动 | 平滑滚动 |
| `Alt + 左键拖动` / `Ctrl(Cmd) + 滚轮` / macOS 触控板双指捏合 | 双指捏合缩放 |
| `Cmd + C / V / X / A / Z`（macOS） / `Ctrl + ...`（Win11） | 复制 / 粘贴 / 剪切 / 全选 / 撤销 |
| `Cmd + Shift + S`（macOS） / `Ctrl + Shift + S`（Win11） | 无损截屏（复制并保存 PNG） |
| 拖放 `.apk` 到镜像窗口 | 覆盖安装应用（保留数据） |
| 拖放文件或文件夹到镜像窗口 | 推送至手机 `/sdcard/Download` 并刷新相册/媒体库 |

---

## 快速开始（开发环境）

### 环境要求
- **Go** `1.25+`
- **Node.js** `22+` 与 **pnpm** `10+`
- **Android 10+** 真机并开启「开发者选项 → USB 调试」（音频转发需 Android 11+）

### 1. 安装前端依赖

```bash
cd desktop
pnpm install
```

> 如在中国大陆网络环境下 `electron` 二进制下载缓慢，可指定镜像源完成安装：
> ```bash
> ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" pnpm --dir desktop install
> ```

### 2. 拉取并校验运行依赖（`scrcpy-server` & `adb`）

项目不把第三方大体积二进制提交到 Git，使用脚本从官方源拉取并进行 SHA-256 校验：

```bash
# 仅拉取当前平台（macOS 或 Windows）
node scripts/fetch-deps.mjs --platform=current

# 或拉取全平台（darwin-arm64 / darwin-x64 / win32-x64）
node scripts/fetch-deps.mjs --platform=all
```

### 3. 启动应用

```bash
# 一键编译当前平台 Go Core 并启动开发模式（支持热更新）
node scripts/dev.mjs
```

或以生产构建模式运行：

```bash
node scripts/build-core.mjs --platform=current
cd desktop && pnpm run build && ./node_modules/.bin/electron .
```

---

## 构建、测试与打包

### 运行全量检查与单元测试

```bash
# 1. Go Core 静态检查、竞态单元测试与零 CGO 编译
cd core
go vet ./...
go test -race -count=1 ./...
CGO_ENABLED=0 go build ./...

# 2. Desktop TypeScript 类型检查、Vitest 单元测试与生产构建
cd ../desktop
pnpm run typecheck
pnpm run test
pnpm run build

# 3. 校验全部构建脚本语法
cd ..
node --check scripts/*.mjs
```

### 交叉编译与打包分发产物

```bash
# 交叉编译三平台 Go Core 二进制 (darwin-arm64 / darwin-x64 / win32-x64)
node scripts/build-core.mjs --platform=all

# 打包 macOS (.dmg / .zip，同时支持 Apple Silicon 与 Intel)
node scripts/package.mjs --target=mac

# 打包 Windows 11 (NSIS 安装包 + Portable 便携版)
node scripts/package.mjs --target=win
```

打包产物输出在 `desktop/dist/` 目录下。

---

## 常见使用说明

### 1. 国产 ROM 能看画面但点不动手机（`INJECT_EVENTS` 受限）
部分厂商系统默认禁止通过 ADB 注入触控与按键事件，PhoneMirror 不会擅自修改你的系统设置，请在手机上手动开启对应开关：
- **小米 / Redmi / POCO**：设置 → 更多设置 → 开发者选项 → 开启 **「USB 调试（安全设置）」**
- **OPPO / 一加 / 真我**：设置 → 系统设置 → 开发者选项 → 开启 **「禁止权限监控」**
- **vivo / iQOO**：设置 → 系统管理 → 开发者选项 → 开启 **「USB 模拟点击」**
- **华为 / 荣耀**：设置 → 系统和更新 → 开发人员选项 → 开启 **「仅充电模式下允许 ADB 调试」**

### 2. macOS 无线 ADB 连接提示 `No route to host`
如果本机此前有其他 IDE 在后台启动过旧 `adb` 守护进程，可能被 macOS「本地网络（Local Network）」隐私权限拦截。在终端重启一次 ADB 服务即可恢复：
```bash
adb kill-server && adb start-server
```

---

## 项目目录结构

```text
PhoneMirror/
├── core/                    # 纯 Go 核心服务 (CGO_ENABLED=0, 零 FFmpeg)
│   ├── cmd/phonemirror-core # 进程入口、随机端口/Token 鉴权、stdin 保活与优雅退出
│   └── internal/
│       ├── adb/             # ADB Smart-Socket 协议、5037 复用、Sync v1、无线配对、设备去重
│       ├── mdns/            # 纯 Go 局域网无线 ADB mDNS 发现
│       ├── scrcpy/          # scrcpy v3.3.4 协议、H.264/H.265 解析、GOP 缓存、UHID、会话状态机
│       ├── clipboard/       # 双向剪贴板防回环与中文 IME 独立序号防污染协调器
│       ├── transfer/        # 异步文件推送与 APK 安装任务队列
│       ├── server/          # HTTP REST 控制面、/ws/control 与二进制 /ws/session/{id}/stream
│       └── errs/            # 统一结构化错误码与厂商 ROM 归一化
├── desktop/                 # Electron + React + TypeScript + Tailwind CSS 桌面端
│   ├── src/shared/          # 共享类型、大端二进制协议、键码映射、窗口几何与平台窗口装饰决策、品牌/型号格式化
│   ├── src/main/            # Go Core 托管、多窗口管理（主控台 / 镜像窗 / 工具窗口）、系统托盘、剪贴板桥接、配置与安全校验
│   ├── src/preload/         # contextIsolation + sandbox 安全 Preload Bridge
│   └── src/renderer/        # 主控台、独立镜像窗、工具窗口（文件 / 应用 / 媒体）、WebCodecs/AudioWorklet 管线、输入控制器、平台自适应对话框、i18n
├── scripts/                 # 依赖校验拉取、Go 交叉编译、本地开发与打包脚本
└── docs/                    # 架构设计、详细设计、实施计划与三轮代码审查文档
```

---

## 设计与研发文档

- [架构设计文档](docs/architecture.md)
- [详细设计文档](docs/detailed-design.md)
- [分阶段实施计划](docs/implementation-plan.md)
