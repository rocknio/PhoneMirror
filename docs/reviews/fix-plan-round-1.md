# PhoneMirror 第 1 轮 Code Review 统一修改计划

> 创建日期：2026-11-28  
> 依据报告：
> - `docs/reviews/review-round-1-core.md`（`R1C-001` ~ `R1C-020`，共 20 项）
> - `docs/reviews/review-round-1-desktop-main.md`（`R1DM-001` ~ `R1DM-019`，共 19 项）
> - `docs/reviews/review-round-1-desktop-renderer.md`（`R1DR-001` ~ `R1DR-018`，共 18 项）
> - **原始问题总数**：57 项（跨层重复归并 4 对，**独立修复项共 53 项**，0 项误报，全部安排修复）

---

## 1. 跨层重复项归并说明

| 归并组 | 原始编号 | 归并说明 | 执行归属 |
|---|---|---|---|
| G1 | `R1DM-002` + `R1DR-002` | H.265 → H.264 降级重建会话后 Main (`WindowManager` / `ClipboardBridge`) 与 Renderer (`MirrorWindow`) 仍沿用旧 `sessionId` | Batch B（Main + Renderer 协同修复） |
| G2 | `R1DM-011` + `R1DR-015` | `desktop/src/shared/protocol.ts` 中 `decodeDownlinkFrame` 对 `FRAME_SESSION_STATS` / `FRAME_SESSION_ALERT` 未用 `try/catch` 保护 `JSON.parse` | Batch B（Shared 协议修复） |
| G3 | `R1C-017` + `R1DM-010` | `scripts/fetch-deps.mjs` 版本缓存未失效、`scripts/dev.mjs` 未检查 `scrcpy-server.jar`、`desktop/resources/icons` 缺失、`lucide-react` 误放 `dependencies`、`CoreManager` 硬编码版本与缺失 jar 静默跳过 | Batch A（脚本 + 版本单一真相源）+ Batch B（`desktop/package.json`、图标资产、`CoreManager` 校验） |
| G4 | `R1C-018` + `R1DM-001` | 关闭退出流程时 `handleShutdown` flush 时机、优雅退出标记与 `coreClient.shutdown()` 超时对齐 | Batch A（Go Core `handleShutdown` flush）+ Batch B（Electron Main `before-quit` 状态拆分与超时调整） |

---

## 2. 全量问题映射表（全部 57 条 100% 覆盖）

### 2.1 分卷 A：Go Core & 构建脚本（`R1C-001` ~ `R1C-020`）

| 编号 | 严重度 | 核实结论 | 批次 | 修复要点 |
|---|---|---|---|---|
| `R1C-001` | Critical | 确认有效 | Batch A | `core/internal/scrcpy/server.go` 改为 `clipboard_autosync=true`；同步更新 `docs/detailed-design.md`，依托 `ClipboardCoordinator` 三重防回环与 IME 隔离安全消费 `DeviceMsgClipboard`。 |
| `R1C-002` | Critical | 确认有效（已实测验证官方源） | Batch A | 修正 `scripts/deps.lock.json` 中 `win32-x64.url` 为 `platform-tools_r35.0.2-win.zip` 并填入实测官方 SHA-256（`scrcpy-server-v3.1`、`darwin.zip`、`win.zip`）；在 `scripts/fetch-deps.mjs` 增加锁文件版本标记校验与 `--update-lock` 辅助能力。 |
| `R1C-003` | Critical | 确认有效 | Batch A | 每次 `LaunchServer` 生成唯一远程路径 `/data/local/tmp/phonemirror-scrcpy-<scid>.jar` 推送，由 `scrcpy-server` `CleanUp.unlinkSelf()` 自动删除且在启动失败路径 `rm -f` 兜底，彻底消除并发删文件竞态。 |
| `R1C-004` | High | 确认有效 | Batch A | `AppServer.handleCreateSession` 按 `serial` 增加 in-flight 启动锁/合并等待机制与二次加锁检查，避免并发请求重复拉起 `scrcpy-server` 和泄漏孤儿会话。 |
| `R1C-005` | High | 确认有效 | Batch A | `Session` 缓存最新完整 GOP（自最新 IDR 关键帧起，带 60 帧 / 8MB 上限保护）供新 `Subscribe()` 立即无黑屏起播；同时编码 `EncodeResetVideo()` (`ControlMsgResetVideo=17`)，在新订阅者缺少连续帧或背压触发 `needKeyframe` 时按 1s 防抖主动向手机请求 IDR 刷新。 |
| `R1C-006` | High | 确认有效 | Batch A | 在 `scrcpy/protocol.go` 定义 `MaxClipboardTextBytes = 262130` 与 `MaxInjectTextBytes = 300` 并增加 UTF-8 字符边界安全截断函数 `TruncateUTF8Bytes`，在 `EncodeSetClipboard` 与 `EncodeInjectText` 中强制防御性保护，防止超长剪贴板踢断控制通道。 |
| `R1C-007` | High | 确认有效 | Batch A | `ConnectWireless` / `DisconnectWireless` / `PairWireless` 统一使用 `HostQuery`（遇到无 payload 的旧 daemon EOF 安全返回 `""`）；移除 `HostCommand` 中破坏缓冲区的 `Peek(4)+Discard(4)` 启发式吞数据逻辑。 |
| `R1C-008` | High | 确认有效 | Batch A | `adb/sync.go`：`StatFile` 增加 `ctx.Done() -> conn.Close()` 中断保护；`PushReader` 校验 `len(sendSpec) <= 1024`（`SYNC_MAX_PATH`）并对 `totalSize > math.MaxUint32` 返回明确错误；`adb/actions.go`：`InstallAPK` 的 `defer rm -f` 改为 `context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)` 防止永久阻塞泄漏 goroutine。 |
| `R1C-009` | High | 确认有效 | Batch A | `EnableWireless` 与 `tracker.go` 优先查询 `wlan0` 接口地址，仅当无 `wlan0` 地址时才回退 `route get`（规避 VPN `tun0` / 蜂窝 `rmnet`）；`PairWireless`/`ConnectWireless`/`DisconnectWireless` 严格校验 `pairCode`（无空白/冒号/控制字符）与 `host:port` 合法端口号 `1..65535`。 |
| `R1C-010` | High | 确认有效 | Batch A | `core/internal/scrcpy/session.go` 修正 `CmdTouchEvent`：仅当 `pointerID == -1`（鼠标指针）且 `flags == 0 || flags == 1` 时设 `actionBtn = 1`，非鼠标多指触摸（`pointerID >= 0`，如双指捏合）强制 `actionBtn = 0` 且 `buttons = 0`。 |
| `R1C-011` | Medium | 确认有效 | Batch A | `core/internal/scrcpy/h26x.go` 将 48 位 HEVC `general_constraint_indicator_flags` 组装为 `[6]byte`，去除尾部连续零字节（至少保留 1 字节）后逐字节 `.XX` 拼接输出完整 RFC 6381 / ISO 14496-15 `hvc1.*` 字符串。 |
| `R1C-012` | Medium | 确认有效 | Batch A | `SessionSummary` 新增 `PendingRestartFields []string`（如 `["stayAwake"]`）并在 `Session.Patch` 修改 `StayAwake` 时标记需重连生效（同步反映到文档与响应），避免调用方误以为已实时作用于运行中的 `scrcpy-server`。 |
| `R1C-013` | Medium | 确认有效 | Batch A | `ws_control.go` 对 `s.tracker != nil` 判空；调整顺序为先非阻塞入队初始 `devices_updated` 快照，再注册进 `s.controlHub.clients`，消除竞态死锁隐患。 |
| `R1C-014` | Medium | 确认有效 | Batch A | `Session.broadcastControl` 区分高优先级控制帧（`VIDEO_CONFIG`/`AUDIO_CONFIG`/`SESSION_ALERT`/状态变更）与周期性 `SESSION_STATS`：满队时优先丢弃旧帧写入最新控制/配置帧，保证旋转后的 `VIDEO_CONFIG` 与 ROM 告警绝不被丢弃。 |
| `R1C-015` | Medium | 确认有效 | Batch A | `adb/tracker.go` 引入 `probing map[string]struct{}`，将 `probeDeviceMeta` 改为非阻塞异步去重探测，探测完成后校验设备仍在线再合并回 `t.devices` 并通知订阅者，不阻塞 `track-devices-l` 主循环。 |
| `R1C-016` | Medium | 确认有效 | Batch A | `mdns/discovery.go` 仅对当前报文内出现的记录更新 `seenAt`，使用 `srv.seenAt.Unix()` 作为 `LastSeenUnix`，支持 `ttl == 0` goodbye 包立即下线移除，并在 `pruneExpired` 中同步清理过期的 `srvMap` 与无引用 `hostIPMap`。 |
| `R1C-017` | Medium | 确认有效（关联 `R1DM-010`） | Batch A + B | Batch A：`fetch-deps.mjs` 在提取目录写入 `.deps-version.json` 版本/校验和清单，版本变更时自动重新解压覆盖；`dev.mjs` 启动前检查 `scrcpy-server.jar` 并给出清晰自动拉取/引导。Batch B：补齐 `desktop/resources/icons/` 并使 `core-manager.ts` 从 `deps.lock.json` / 构建常量读取一致的 `scrcpyVersion`。 |
| `R1C-018` | Low | 确认有效（关联 `R1DM-001`） | Batch A + B | Batch A：`handleShutdown` 在 `writeOK` 后使用 `http.NewResponseController(w).Flush()` 立即刷出响应再异步触发 `onShutdown`。Batch B：调整 `coreClient.shutdown()` 超时至 2500ms。 |
| `R1C-019` | Low | 确认有效 | Batch A | `videoReadLoop` 检测到 `CodecIDNone`/`CodecIDErr` 或未知 codecID 时立刻返回明确错误触发降级/重连；`EncodeUHIDCreate` 按 UTF-8 rune 边界安全截断 `<= 127` 字节。 |
| `R1C-020` | Low | 确认有效 | Batch A | `transfer/manager.go` 将 `err == context.Canceled` 改为 `errors.Is(err, context.Canceled)`，并限制终态历史任务数上限（保留最近 100 条）防长期内存增长。 |

### 2.2 分卷 B1：Electron Main / Preload / Shared / 打包配置（`R1DM-001` ~ `R1DM-019`）

| 编号 | 严重度 | 核实结论 | 批次 | 修复要点 |
|---|---|---|---|---|
| `R1DM-001` | Critical | 确认有效 | Batch B | 拆分 `isQuitting`、`cleanupInFlight`、`cleanupDone`，确保托盘退出与 `window-all-closed` 均由 `before-quit` 完整执行 `coreManager.stop()` 与清理后再退出。 |
| `R1DM-002` | Critical | 确认有效（同 `R1DR-002`） | Batch B | `WindowManager` 新增 `rebindMirrorSession(oldId, newSession, newWsUrl)`，同步迁移 `mirrors` Map key、`entry.sessionId`、`bootstrap`、事件闭包与 `ClipboardBridge` 注册，向 Renderer 下发 `{ sessionId, wsUrl }`。 |
| `R1DM-003` | Critical | 确认有效 | Batch B | `tray-manager.ts` 替换为真正的 PNG（18×18 / 36×36 `@2x` 模板 PNG）而非 `data:image/svg+xml`，并断言 `!icon.isEmpty()`。 |
| `R1DM-004` | High | 确认有效 | Batch B | `CoreClient` 关闭旧 `WebSocket` 前附加空 `error` 监听器，对 `CONNECTING` 状态调用 `terminate()`，彻底消除未捕获 `error` 崩溃。 |
| `R1DM-005` | High | 确认有效 | Batch B | `CoreManager` 重启后在 `onReady` 遍历所有已打开镜像窗口自动重建会话并调用 `rebindMirrorSession`，无缝恢复流与剪贴板。 |
| `R1DM-006` | High | 确认有效 | Batch B | `main/index.ts` 在 `!app.requestSingleInstanceLock()` 时 `app.quit()` 后直接 `return`，绝不继续执行 `app.whenReady()`。 |
| `R1DM-007` | High | 确认有效 | Batch B | 开启 `sandbox: true` / `webSecurity: true`；在 `web-contents-created` 拦截非法 `will-navigate` 与 `setWindowOpenHandler`；配置 CSP（生产允许 `'self'`、`ws://127.0.0.1:*`、`blob:`/`data:` AudioWorklet）；所有 `ipcMain.handle` 补齐 sender 与运行时参数校验（含 `shell:show-in-folder` 允许路径白名单）。 |
| `R1DM-008` | High | 确认有效 | Batch B | `ClipboardBridge` 区分 `lastObservedHash` 与 `lastPushedHash`，修复“首开镜像直接粘贴”漏同步、暂停剪贴板同步时仍误推与推送失败未重置问题；对齐 Go Core `ActionPastePreflight`（见下节接口衔接）。 |
| `R1DM-009` | High | 确认有效 | Batch B | `openMirrorWindow` 先按保存坐标选目标显示器再算 `initialSize`；`constrainResizeBounds` 引入 `edge` 参数按拖动边固定对侧锚点；启用 `useContentSize: true`；`setMirrorToolbarPinned` 做右边界保护；`persistBounds` 增加 300ms debounce 并在关闭前 flush。 |
| `R1DM-010` | High | 确认有效（关联 `R1C-017`） | Batch B | `lucide-react` 移至 `devDependencies`；生成并提交 `desktop/resources/icons/`（`icon.png`/`icon.icns`/`icon.ico`）；`scripts/package.mjs` 打包前断言所有必要二进制齐全；`CoreManager.start()` 对缺失 `scrcpy-server.jar` 显式报错。 |
| `R1DM-011` | Medium | 确认有效（同 `R1DR-015`） | Batch B | `protocol.ts` 的 `FRAME_SESSION_STATS` 与 `FRAME_SESSION_ALERT` 增加长度检查与 `try/catch` 保护 `JSON.parse`。 |
| `R1DM-012` | Medium | 确认有效 | Batch B | `CoreClient.requestJSON` 先读 `res.text()` 再安全解析 JSON；`captureScreenshot` 增加 15s `AbortController` 超时控制。 |
| `R1DM-013` | Medium | 确认有效 | Batch B | `CoreManager.start()` 握手超时时置 `settled=true`、关 readline、`kill('SIGTERM')` 并清理 `this.proc`；保存 `restartTimer` 在 `stop()` 清除；握手后调用 `child.stdout?.resume()`。 |
| `R1DM-014` | Medium | 确认有效 | Batch B | `screenshot.ts` 校验 `pngBuffer.length > 0` 与 `!img.isEmpty()`；文件名增加毫秒/冲突后缀防止同秒覆写。 |
| `R1DM-015` | Medium | 确认有效 | Batch B | `ipc-handlers.ts` 合并 `mirror:patch` 为单次 `updateDevicePref`；`ConfigStore.saveAtomic` 使用唯一随机后缀、失败清理 `.tmp` 并对 Windows `EPERM`/`EBUSY` 重试。 |
| `R1DM-016` | Medium | 确认有效 | Batch B | `openMirrorForDevice` 增加按 `serial` 的 `inFlightOpens` 并发合并表，已有窗口时优先聚焦而不覆写运行时剪贴板开关。 |
| `R1DM-017` | Low | 确认有效 | Batch B | `shared/keymap.ts` 补齐 `Numpad0`-`Numpad9` 与小键盘运算符到 Android KeyEvent 和 USB HID Usage 映射。 |
| `R1DM-018` | Low | 确认有效 | Batch B | `shared/types.ts` 补充 `displayId`/`newDisplaySpec`、`pendingRestartFields` 及强类型错误码/告警码联合类型。 |
| `R1DM-019` | Low | 确认有效 | Batch B | `window-manager.ts` 使用 `MIRROR_TITLEBAR_HEIGHT` 常量替代硬编码 `28`；主控台默认/最小尺寸与文档保持一致。 |

### 2.3 分卷 B2：Electron Renderer（`R1DR-001` ~ `R1DR-018`）

| 编号 | 严重度 | 核实结论 | 批次 | 修复要点 |
|---|---|---|---|---|
| `R1DR-001` | Critical | 确认有效 | Batch B | 移除 `VideoDecoderConfig` 中无效 `avc`/`hevc` 私有字段（以省略 `description` 启用 Annex-B）；缓存 `configAnnexB`；在 H.264 `error`/`decode()` 异常后带退避自动重建 `VideoDecoder` 并补拼参数集。 |
| `R1DR-002` | Critical | 确认有效（同 `R1DM-002`） | Batch B | `MirrorWindow` 维护 `activeSessionId` 状态与 ref，H.265 回退及 Core 重启事件同步更新 `{ sessionId, wsUrl }`。 |
| `R1DR-003` | Critical | 确认有效 | Batch B | `audio-player.ts` 采用 `data:application/javascript;base64,...`（或 `blob:` 失败自动回退 `data:`）兼容生产 `file://`；`initInternal()` 失败回滚清理并重置 `initPromise = null`；`await` 后检查 `this.closed`。 |
| `R1DR-004` | High | 确认有效 | Batch B | `PinchGestureController.dispose()` 显式发送 `altDragging` 双指 `ACTION_UP`；`MirrorInputController` 追踪按下态按键与指针并提供 `handlePointerCancel()` / `releaseAll()`；`MirrorWindow` 监听 `onPointerCancel`、窗口 `blur` 及 `onMirrorFocusChanged({ focused: false })` 统一复位。 |
| `R1DR-005` | High | 确认有效 | Batch B | Hybrid 模式在 `handleKeyDown` 遇到非 ASCII 字符（如中文标点 `，。！？`）时不发物理 `KEY_EVENT` 而交由代理输入发 `CMD_TEXT_IME_COMMIT`；在 `compositionend` 后增加确认键尾随事件去重并按 `InputEvent.inputType` 防止双发。 |
| `R1DR-006` | High | 确认有效 | Batch B | 用 `audioStateRef` 避免 `wsUrl` 变化重建 `OpusAudioPlayer` 时覆盖用户已调静音/音量；重连时调用 `audio.resetBuffer()` 与视频等待关键帧；订阅 `onSessionStateChanged`/`onSessionWarning` 并在覆盖层展示 `ERROR`/`CLOSED` 状态与重试按钮。 |
| `R1DR-007` | High | 确认有效 | Batch B | `OpusAudioPlayer` 抽离 `createDecoder()` 并在 `error` 回调与 `decode` 异常时自动重建解码器；提供 `resume()` 在画布首次交互时唤醒被暂停的 `AudioContext`。 |
| `R1DR-008` | High | 确认有效 | Batch B | `handleKeyDown` 粘贴异步 preflight 期间串行化记录对应 `KeyV` 的 `keyup`，保证严格 `PREFLIGHT → DOWN → UP` 顺序并包裹 `try/catch` 防止卡键。 |
| `R1DR-009` | High | 确认有效 | Batch B | 修复 `handleDragOver` 对 `dataTransfer.items` MIME 类型判断与通用提示文案；将 `activeTask` 改为多任务列表/队列并展示 IPC 同步异常失败 Toast。 |
| `R1DR-010` | Medium | 确认有效 | Batch B | `SettingsDrawer` 增加 `useEffect` 同步外部 `general` 与重新打开状态，支持 Enter/关闭保存脏值；修改 `customAdbPath` 后自动刷新 Dashboard ADB 状态。 |
| `R1DR-011` | Medium | 确认有效 | Batch B | `PinchGestureController` 拆分 `isAltDragging()` 与 `isActive()` 避免滚轮捏合阻断左键抬起；`startAltDrag` 增加 `>= 16px` 最小双指初始间距防除零/重合。 |
| `R1DR-012` | Medium | 确认有效 | Batch B | 修复音量滑块拖至 0 与静音按钮状态联动（记住非零音量）；`toggleScreenOff` 去除 WS+REST 双写并支持失败回滚；所有 Toast/Toolbar 定时器用 `useRef` 清理；修复 `SettingsDrawer` `<select>` 深色模式背景。 |
| `R1DR-013` | Medium | 确认有效 | Batch B | 将 Tailwind v4 无效类名 `backdrop-blur-xs` 改为 `backdrop-blur-sm`，`py-0.2` 改为 `py-0.5`。 |
| `R1DR-014` | Medium | 确认有效 | Batch B | `Dashboard` 将全局 `busy` 改为按设备粒度的 `busySerials`；`errorBanner` 加关闭按钮；接入缺失 i18n（Refresh/Close）；`handleMirror` 等待 `hevcSupportPromise` 完成。 |
| `R1DR-015` | Low | 确认有效（同 `R1DM-011`） | Batch B | 同 `R1DM-011`。 |
| `R1DR-016` | Low | 确认有效 | Batch B | `VideoPipeline.decodeFrame` 入口防护空 payload；在单测中直接运行并验证 `PCM_WORKLET_SOURCE` 真实处理器逻辑防止漂移。 |
| `R1DR-017` | Low | 确认有效 | Batch B | `main.tsx` 为初始化 `Promise.all` 增加错误兜底与重试，并随 `locale` 同步更新 `document.documentElement.lang`。 |
| `R1DR-018` | Low | 确认有效 | Batch B | `FloatingToolbar` 容器增加 `max-h-[calc(100%-16px)] overflow-y-auto` 防小窗裁剪，音量滑块弹出层改为固定定位避免被滚动容器截断。 |

---

## 3. 前后端衔接契约变更说明（Batch A → Batch B）

1. **`clipboard_autosync=true`（`R1C-001`）**：Go Core 启动 `scrcpy-server` 改为开启设备剪贴板监听；`ClipboardCoordinator` 仍严格屏蔽内部 IME 注入回声与暂停态，Desktop 侧无需改接口但需确保 `R1DM-008` 对齐“暂停同步”行为。
2. **`SessionSummary.pendingRestartFields?: string[]`（`R1C-012`）**：`GET/POST/PATCH /api/v1/sessions` 返回的 `SessionSummary` 新增可选字段 `pendingRestartFields`（如修改 `stayAwake` 后包含 `["stayAwake"]`），Batch B 在 `desktop/src/shared/types.ts` 同步声明。
3. **`POST /api/v1/clipboard/host-update` 支持 `force?: boolean`（配合 `R1DM-008`）**：新增可选字段 `force`（仅用于 `Cmd/Ctrl+V` 主动粘贴前置同步时允许更新 `lastHostText`，且仅在对应会话开启 `clipboardSync` 时主动推给设备，或由 `ActionPastePreflight` 推送），保持向后兼容（默认 `false`）。
4. **Go Core 二进制帧与 REST 端点路径**：保持 100% 向后兼容；`EncodeResetVideo (17)` 为 Go Core → `scrcpy-server` 内部控制消息，对 Desktop 透明。
5. **`scripts/deps.lock.json` 版本单一真相源（`R1C-002`, `R1C-017`）**：`scrcpy.version` 固定为 `"3.1"`，官方 URL 与实测 SHA-256 已校正；`fetch-deps.mjs` 在 `desktop/resources/bin/<plat>/.deps-version.json` 写入版本校验清单。

---

## 4. 分批次验收测试与命令

### Batch A（Go Core + 构建脚本）
- **新增回归单测**：
  - `BuildServerCommand` 验证 `clipboard_autosync=true` 与唯一 `scid` 路径 `/data/local/tmp/phonemirror-scrcpy-<scid>.jar`（`R1C-001`, `R1C-003`）
  - 并发 `POST /api/v1/sessions` 去重不重复启动 `scrcpy-server`（`R1C-004`）
  - 晚连入 `Subscribe()` 立即收到缓存的 `VIDEO_CONFIG` + 最新 IDR 关键帧，且背压时触发 `ControlMsgResetVideo (17)`（`R1C-005`）
  - 超长剪贴板（>262130 字节）与 `EncodeInjectText`（>300 字节）及 `EncodeUHIDCreate`（>127 字节）按 UTF-8 边界安全截断（`R1C-006`, `R1C-019`）
  - `HostQuery` 正确解析以 4 位 hex 字符开头（如 `"beef..."` / `"dead..."`）的响应（`R1C-007`）
  - `StatFile` 在 `ctx` 取消时立即返回不阻塞；`PushReader` 拒绝超长路径；`InstallAPK` 取消时快速清理退出且任务状态为 `canceled`（`R1C-008`, `R1C-020`）
  - `EnableWireless` 在同时有 `tun0` VPN 与 `wlan0` 时优先选择 `wlan0` IP；`PairWireless` 拒绝含冒号/非法端口输入（`R1C-009`）
  - `CmdTouchEvent` 对鼠标 `pointerID=-1` 设 `actionButton=1`，对双指 `pointerID=1/2` 设 `actionButton=0` & `buttons=0`（`R1C-010`）
  - HEVC SPS 多字节 `general_constraint_indicator_flags` 编码验证（`R1C-011`）
  - `AppServer` 在 `Tracker: nil` 下连接 `/ws/control` 不 panic 且先入队初始快照（`R1C-013`）
  - `broadcastControl` 在 `ControlCh` 满时保留最新 `VIDEO_CONFIG` / `SESSION_ALERT` 不丢弃（`R1C-014`）
  - `mdns.Discovery` 收到其他设备包不复活已过期条目，收到 `TTL=0` goodbye 包立即下线（`R1C-016`）
- **验证命令**：
  ```sh
  cd core && go vet ./... && go test -race -count=1 ./... && CGO_ENABLED=0 go build ./...
  node --check scripts/*.mjs
  node scripts/build-core.mjs --platform=all
  ```

### Batch B（Desktop Shared / Main / Preload / Renderer / 打包）
- **新增回归单测**：
  - `protocol.ts` 损坏/截断 `STATS`/`ALERT` JSON 帧安全返回 `null`
  - `window-geometry.ts` 四边/四角 `edge` 锚点固定缩放与右边界保护
  - `ClipboardBridge` 首开即粘贴（`lastPushedHash`）、暂停态隔离、失败重试
  - `MirrorInputController` 非 ASCII 中文标点不双发、`Cmd+V` 异步 preflight 不发生 `UP` 抢跑、`releaseAll()` 失焦释放触点/捏合/按键/UHID
  - `PCM_WORKLET_SOURCE` 真实源码可执行性校验
  - **验证命令**：
  ```sh
  cd core && go vet ./... && go test -race -count=1 ./... && CGO_ENABLED=0 go build ./...
  cd desktop && pnpm run typecheck && pnpm run test && pnpm run build
  ```

---

## 5. 第 1 轮实际执行结果核对表（Batch A + Batch B 全部完成）

### 5.1 Batch A（`R1C-001` ~ `R1C-020`）执行状态
- 全部 20 项已修复并验收通过（`go vet` 0 问题，`go test -race -count=1 ./...` 26/26 passed / 8 packages，`CGO_ENABLED=0 go build ./...` + `scripts/build-core.mjs --platform=all` + `scripts/fetch-deps.mjs --platform=all` 全部通过）。

### 5.2 Batch B（`R1DM-001` ~ `R1DM-019`、`R1DR-001` ~ `R1DR-018`）执行状态

| 编号 | 状态 | 实际修改文件 | 对应回归测试 / 验证 |
|---|---|---|---|
| `R1DM-001` | 已修复 | `desktop/src/main/index.ts`, `core-client.ts` | 拆分 `isQuitting`/`cleanupInFlight`/`cleanupDone`，统一由 `before-quit` 优雅退出 Go Core；shutdown 超时 2500ms |
| `R1DM-002` + `R1DR-002` | 已修复 | `window-manager.ts`, `ipc-handlers.ts`, `preload/index.ts`, `MirrorWindow.tsx` | 新增 `rebindMirrorSession` 迁移 Map key、`entry.sessionId`、`ClipboardBridge` 与 Renderer `activeSessionId` |
| `R1DM-003` | 已修复 | `tray-manager.ts`, `desktop/resources/icons/trayTemplate*.png` | 替换为原生 PNG 托盘模板图标 + 有效 18×18 PNG Base64 兜底 |
| `R1DM-004` | 已修复 | `core-client.ts` | 新增 `safelyCloseWebSocket`，单测 `main-core.test.ts` 验证 `CONNECTING` 态终止无未捕获 error |
| `R1DM-005` | 已修复 | `core-manager.ts`, `main/index.ts`, `window-manager.ts` | `CoreReadyInfo.isRestart` 触发 `recoverActiveMirrorsAfterRestart()` 自动重建并重绑所有存活镜像窗 |
| `R1DM-006` | 已修复 | `main/index.ts` | `bootstrap()` 在 `!gotLock` 时 `app.quit(); return` 不再注册 `whenReady()` |
| `R1DM-007` | 已修复 | `window-manager.ts`, `main/index.ts`, `ipc-handlers.ts` | 启用 `sandbox: true`、`webSecurity: true`、全局 `will-navigate` + `setWindowOpenHandler`、严格 CSP 与全量 IPC sender + 运行时参数校验（含 `show-in-folder` 目录白名单） |
| `R1DM-008` | 已修复 | `clipboard-bridge.ts`, `core-client.ts`, `main/index.ts` | 区分 `lastObservedHash`/`lastPushedHash`，`force: true` 保障首开即粘贴；单测 `main-core.test.ts` 全覆盖暂停隔离与首开粘贴 |
| `R1DM-009` | 已修复 | `shared/window-geometry.ts`, `window-manager.ts` | 先选目标屏再计算尺寸、`useContentSize: true`、`edge` 对侧锚点、`computeToolbarPinBounds` 右边界保护、300ms debounce 写盘；单测 `geometry-and-keymap.test.ts` |
| `R1DM-010` | 已修复 | `desktop/package.json`, `electron-builder.yml`, `resources/icons/*`, `scripts/package.mjs`, `core-manager.ts` | `lucide-react` 移至 `devDependencies`；生成 `icon.icns`/`icon.ico`/`icon.png`/`trayTemplate*.png`；打包前断言必备二进制齐全；`CoreManager` 校验 `scrcpy-server.jar` 并统一 `SCRCPY_SERVER_VERSION` |
| `R1DM-011` + `R1DR-015` | 已修复 | `shared/protocol.ts` | `FRAME_SESSION_STATS`/`FRAME_SESSION_ALERT` 增加长度检查与 `try/catch`；单测 `protocol.test.ts` |
| `R1DM-012` | 已修复 | `core-client.ts` | `requestJSON` 安全 `res.text()` + JSON 解析；`captureScreenshot` 增加 15s `AbortController` 超时 |
| `R1DM-013` | 已修复 | `core-manager.ts` | 握手超时终止子进程并清理 `this.proc`；保存 `restartTimer`；成功后 `stdout.resume()` |
| `R1DM-014` | 已修复 | `screenshot.ts`, `screenshot-file.ts` | 校验 PNG 非空与 `!img.isEmpty()`；毫秒时间戳 + `wx` 碰撞后缀；单测 `main-core.test.ts` |
| `R1DM-015` | 已修复 | `config-store.ts`, `ipc-handlers.ts` | 合并 `mirror:patch` 单次写盘；`saveAtomic` 随机临时后缀 + Windows `EPERM/EBUSY` 重试 + `finally` 清理 `.tmp` |
| `R1DM-016` | 已修复 | `main/index.ts`, `window-manager.ts` | `inFlightOpens` 并发合并 + `focusMirrorForSerial` 优先聚焦不覆写实时状态 |
| `R1DM-017` | 已修复 | `shared/keymap.ts` | 补齐 `Numpad0`-`Numpad9`、`NumLock` 与小键盘运算符 Android/HID 映射；单测 `geometry-and-keymap.test.ts` |
| `R1DM-018` | 已修复 | `shared/types.ts` | 补齐 `displayId`/`newDisplaySpec`、`pendingRestartFields`、`ErrorCode`/`WarningCode` 联合类型 |
| `R1DM-019` | 已修复 | `window-manager.ts` | 统一引用 `MIRROR_TITLEBAR_HEIGHT`，主控台尺寸对齐 `880×620`（最小 `720×520`） |
| `R1DR-001` | 已修复 | `media/video-decoder.ts`, `MirrorWindow.tsx` | 移除无效 `avc`/`hevc` 私有字段（以省略 `description` 启用 Annex-B）；缓存 `configAnnexB` 并在 H.264 异常后带退避重建 `VideoDecoder` |
| `R1DR-003` | 已修复 | `media/audio-player.ts` | 优先 `data:application/javascript;base64,...` 兼容 `file://`；失败重置 `initPromise = null` 并回滚；`await` 后检查 `this.closed` |
| `R1DR-004` | 已修复 | `input/pinch.ts`, `input/controller.ts`, `MirrorWindow.tsx` | `cancelAltDrag()` + `handlePointerCancel()` + `releaseAll()` 在 `pointercancel`、`window.blur` 与 `onMirrorFocusChanged(false)` 释放全部按下态；单测 `renderer-core.test.ts` |
| `R1DR-005` | 已修复 | `input/controller.ts`, `MirrorWindow.tsx` | 非 ASCII 字符（如中文标点 `，。`）跳过物理 `KEY_EVENT` 避免双发；`compositionend` 尾随确认键去重与 `inputType` 过滤；单测 `renderer-core.test.ts` |
| `R1DR-006` | 已修复 | `MirrorWindow.tsx` | `audioStateRef` 保持实时音量/静音不回退；重连重置音频缓冲与视频关键帧等待；订阅 `onSessionStateChanged`/`onSessionWarning` 展示 `ERROR`/`CLOSED` 层 |
| `R1DR-007` | 已修复 | `media/audio-player.ts`, `MirrorWindow.tsx` | `AudioDecoder` 异常自动带退避重建；暴露 `resume()` 并在画布交互时唤醒 `AudioContext` |
| `R1DR-008` | 已修复 | `input/controller.ts` | 异步 paste preflight 期间串行化排队的 `KeyV` `keyup`，确保 `PREFLIGHT -> DOWN -> UP` 严格顺序；单测 `renderer-core.test.ts` |
| `R1DR-009` | 已修复 | `MirrorWindow.tsx`, `TransferToast.tsx` | `dragover` 改查 `dataTransfer.items` MIME + 通用提示；支持多任务列表与同步 IPC 失败 Toast |
| `R1DR-010` | 已修复 | `SettingsDrawer.tsx`, `Dashboard.tsx` | `useEffect` 同步外部配置、Enter/关闭保存脏值、改 `customAdbPath` 后自动刷新 ADB 状态 |
| `R1DR-011` | 已修复 | `input/pinch.ts`, `input/controller.ts` | 拆分 `isAltDragging()` 与 `isActive()`；`startAltDrag` 强制 `>= 16px` 最小双指初始间距 |
| `R1DR-012` | 已修复 | `MirrorWindow.tsx`, `SettingsDrawer.tsx` | 音量拖到 0 与静音按钮联动（记忆非零音量）；`toggleScreenOff` 仅走 REST patch + 失败回滚；`useRef` 清理全部定时器；修复深色模式 `<select>` 背景 |
| `R1DR-013` | 已修复 | `SettingsDrawer.tsx`, `MirrorWindow.tsx` | 替换非法类名 `backdrop-blur-xs -> backdrop-blur-sm`、`py-0.2 -> py-0.5` |
| `R1DR-014` | 已修复 | `Dashboard.tsx`, `zh-CN.json`, `en-US.json` | 拆分为按设备粒度的 `busyKeys`、`errorBanner` 加关闭按钮、接入缺失 i18n、`handleMirror` await `hevcPromiseRef` |
| `R1DR-016` | 已修复 | `media/video-decoder.ts`, `renderer-core.test.ts` | `decodeFrame` 空 payload 防护；单测直接执行验证 `PCM_WORKLET_SOURCE` 真实处理器源码 |
| `R1DR-017` | 已修复 | `renderer/main.tsx`, `zh-CN.json`, `en-US.json` | 初始化 `Promise.all` 增加 `.catch()` 可重试错误页，并同步更新 `document.documentElement.lang` |
| `R1DR-018` | 已修复 | `FloatingToolbar.tsx` | 工具栏加 `max-h` + `overflow-y-auto` 防小窗裁切，音量滑块改为 `fixed` 定位防截断 |

### 5.3 最终全量验收结果
- `cd core && go vet ./... && go test -race -count=1 ./... && CGO_ENABLED=0 go build ./...` — **PASS**（26/26 tests passed in 8 packages）
- `cd desktop && pnpm run typecheck` — **PASS**（0 errors）
- `cd desktop && pnpm run test` — **PASS**（4 test files, **21/21** tests passed，较修复前新增 6 项回归测试）
- `cd desktop && pnpm run build` — **PASS**（`out/main/index.js` 67.66 kB、`out/preload/index.js` 3.74 kB、`out/renderer` 零错误零警告）
- `node --check scripts/*.mjs` — **PASS**
