# AGENTS.md — PhoneMirror 工作区指南

## 项目概览

跨平台 Android 手机投屏桌面应用（macOS Intel/Apple Silicon + Windows 11）：Electron 桌面端 + 纯 Go 本地核心，通过 ADB + scrcpy-server（v3.3.4 协议）实现零 CGO、零 FFmpeg 的低延迟镜像与键鼠操控。文档一律用中文书写。

## 目录结构

- `core/` — 纯 Go 核心服务（`CGO_ENABLED=0`，唯一外部依赖 `gorilla/websocket`）
  - `cmd/phonemirror-core/` — 进程入口（随机端口 + Bearer Token 鉴权、stdin 保活）
  - `internal/adb/` — ADB Smart-Socket、5037 守护进程复用、Sync v1、无线配对、mDNS 设备发现与去重
  - `internal/scrcpy/` — scrcpy 协议、H.264/H.265 SPS 解析、GOP 缓存、UHID、会话状态机
  - `internal/clipboard/` — 双向剪贴板防回环与中文 IME 序号隔离
  - `internal/transfer/` — 文件推送 / APK 安装任务队列
  - `internal/server/` — HTTP REST 控制面 + `/ws/control` + 二进制 `/ws/session/{id}/stream`
- `desktop/` — Electron + React 19 + TS + Tailwind（pnpm，勿用 npm/yarn）
  - `src/shared/` — 跨进程共享类型、大端二进制协议、键码映射（renderer 与 main 共用，修改需两侧同步）
  - `src/main/` — Go Core 子进程托管、多窗口、托盘、剪贴板桥接、配置
  - `src/preload/` — contextIsolation + sandbox 安全桥（唯一 nodeIntegration 边界）
  - `src/renderer/` — 主控台、镜像窗、WebCodecs/AudioWorklet 管线、输入控制器
- `scripts/` — 依赖拉取（`deps.lock.json` + SHA-256 校验）、Go 交叉编译、开发与打包（`.mjs`）
- `docs/` — 架构/详细设计/实施计划 + `reviews/` 三轮代码审查记录

## 常用命令

```bash
# 开发（先 pnpm install + fetch-deps）
node scripts/fetch-deps.mjs --platform=current   # 拉取 scrcpy-server.jar 与 adb（不入库）
node scripts/dev.mjs                              # 编译当前平台 Go Core 并热更新启动

# 全量检查与测试（提交前必跑）
cd core && go vet ./... && go test -race -count=1 ./... && CGO_ENABLED=0 go build ./...
cd desktop && pnpm run typecheck && pnpm run test && pnpm run build
node --check scripts/*.mjs

# 打包（产物在 desktop/dist/）
node scripts/build-core.mjs --platform=all        # 交叉编译三平台 Go Core
node scripts/package.mjs --target=mac|win
```

中国大陆网络下安装 Electron：`ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" pnpm --dir desktop install`。

## 架构铁律

- **控制面/数据面分离**：设备管理、配置、剪贴板走 Electron Main → HTTP REST + `/ws/control`；高频视频帧/音频/触控由镜像窗 Renderer 直连 Go Core 二进制 WebSocket（紧凑大端序），**禁止**把媒体流搬进 Main 进程 IPC。
- **Core 必须保持纯 Go**：`CGO_ENABLED=0`、不引入 FFmpeg、音视频流透传不转码；新依赖需慎重（当前仅 gorilla/websocket）。
- **Renderer 全程 sandboxed**：Node/Electron API 只能经 preload 暴露白名单桥接，不得放开 `nodeIntegration`。
- **二进制协议改动**：`desktop/src/shared/protocol.ts` 与 `core/internal/scrcpy/protocol.go` 两侧必须同步改并同步更新 `protocol.test.ts`。
- **ADB 零侵入**：优先复用本机已运行的 `127.0.0.1:5037` daemon，绝不能杀掉/独占用户已有 ADB（会干扰 Android Studio）。
- **i18n**：新增用户可见文案必须同时补 `desktop/src/renderer/i18n/zh-CN.json` 和 `en-US.json`。
- **窗口装饰**：OS 级窗口一律用平台原生装饰，决策集中在 `desktop/src/shared/window-chrome.ts`（macOS 红绿灯 / Windows 系统标题栏；仅镜像窗在 Windows 上保持无边框并由渲染层 `WindowsCaptionButtons` 自绘）。窗口内对话框统一套 `PlatformDialog`：macOS 是 sheet（无右上 X，靠底部按钮/Esc 关闭），Windows/WinUI 风格保留右上 X——不要在 macOS 对话框里放关闭 X。文件/应用/媒体库是独立工具窗口（`/tool/<kind>/<serial>`），不要再做成窗口内抽屉。
- **独立应用窗的虚拟屏**：`new_display` 规格统一由 `desktop/src/shared/app-display.ts` 生成（手机真实分辨率向下对齐 16 + `wm density` 生效值），不要在调用点写死分辨率或 DPI。
- 依赖二进制版本由 `scripts/deps.lock.json` 锁定（scrcpy 3.3.4 / adb 35.0.2），升级需更新 URL + SHA-256。

## 约定

- 提交信息走 Conventional Commits（`feat(scope):`、`fix:`、`build:`、`chore(release):` 等，中文正文可用）。
- 版本号唯一来源是 `desktop/package.json` 的 `version`；发版提交格式 `chore(release): bump version to vX.Y.Z`。
- 支持平台仅三档：`darwin-arm64`、`darwin-x64`、`win32-x64`；Windows 打包注意 NSIS/Portable 的 artifactName 宏（曾有坑，见 git 历史）。
- `README_EN.md` 是 `README.md` 的英文对照版（唯一的外语文档）：调整结构、命令或特性描述时两份同步修改。

## 改动前先读

- 动协议/会话：`docs/architecture.md`、`docs/detailed-design.md`、`core/internal/scrcpy/protocol.go`
- 动发布流程：`docs/implementation-plan.md` + `scripts/package.mjs`
- 历史审查结论：`docs/reviews/`（round 1-3，core / desktop-main / desktop-renderer 各一份）
