# PhoneMirror 第 2 轮 Code Review 统一修改计划

> 创建日期：2026-11-28  
> 依据报告：
> - `docs/reviews/review-round-2-core.md`（`R2C-001` ~ `R2C-003`，共 3 项）
> - `docs/reviews/review-round-2-desktop-main.md`（`R2DM-001` ~ `R2DM-003`，共 3 项）
> - `docs/reviews/review-round-2-desktop-renderer.md`（`R2DR-001` ~ `R2DR-005`，共 5 项）
> - **总计**：**11 项真实缺陷**（`0 Critical` / `4 High` / `6 Medium` / `1 Low`），全部在本轮一次性彻底修复并补充回归单测。

---

## 1. 全量缺陷修复清单与策略

| 编号 | 严重度 | 归属层 | 根因摘要 | 修改文件与修复策略 | 回归测试项 |
|---|---|---|---|---|---|
| `R2C-001` | High | Go Core (`scrcpy`) | `Subscribe()` 在释放 `s.mu` 后才向 `sub.VideoCh`/`sub.ControlCh` 写入缓存 GOP 与配置，与 `videoReadLoop` 并发广播导致帧乱序、漏 P 帧或新旧 `VIDEO_CONFIG` 倒挂。 | `core/internal/scrcpy/session.go`：1) `Subscribe()` 在持有 `s.mu.Lock()` 且尚未把 `sub` 加入 `s.subscribers` 前完成初始控制帧、GOP 重放及 `needKeyframe` 设置，最后再注册 `sub`；2) `videoReadLoop` 更新 `gopCache`/`lastConfigFrame` 与向 `s.subscribers` 非阻塞扇出放在同一把 `s.mu` 临界区内（`requestVideoResetDebounced` 在解锁后调用），严格保证线性一致的帧顺序。 | `scrcpy_test.go`：并发高频推帧期间反复 `Subscribe()`，断言每路订阅者收到的 PTS 严格单调递增、首帧必为 IDR 且无重复/跳帧。 |
| `R2C-002` | Medium | Go Core (`adb`) | `DisconnectWireless` 对 Android 11+ mDNS 无线串口（如 `adb-XXX._adb-tls-connect._tcp`）调用 `validateHostPort(addr, true)` 强行拼接 `:5555`，且未校验 ADB 响应中的 `error:`/`no such device`。 | `core/internal/adb/wireless.go`：识别 mDNS 串口（含 `._adb-tls-connect._tcp` 或 `._adb._tcp` 且无空白/控制字符）原样下发 `host:disconnect:<serial>`；非 mDNS 仍走 `validateHostPort`；检查 `HostQuery` 响应，含 `error:`/`no such device`/`cannot disconnect` 时返回 `ERR_WIRELESS_CONNECT_FAILED`。 | `client_test.go`：测试 mDNS 串口原样断开成功、普通 IP 补 `:5555` 以及 ADB 返回 `error: no such device` 时正确报错。 |
| `R2C-003` | Medium | Go Core (`adb`) | `PushReader` 在 `DATA`/`DONE`/读取状态错误路径未检查 `ctx.Err()`，取消传输关闭 socket 后返回 `net.ErrClosed` 而非 `context.Canceled`，导致 `transfer.Manager` 错判为 `failed`。 | `core/internal/adb/sync.go`：在 `PushReader` 所有 `conn` 读写错误分支优先判断 `if ctx.Err() != nil { return ctx.Err() }` 再包装 `errs.Wrap`。 | `transfer/manager_test.go`：真实并发取消测试——mock sync 慢速消费 `DATA` 时调用 `mgr.Cancel(taskID)`，断言终态为 `StateCanceled`。 |
| `R2DM-001` + `R2DR-002` | High | Desktop Main + Renderer（跨层联动） | 1) `mirror:fallback-h264` 与 `recoverActiveMirrorsAfterRestart` 忽略 `rebindMirrorSession()` 返回 `false`，窗口已关闭时新建 Go Core 会话与 `ClipboardBridge` 条目永久泄漏；2) `fallbackH264` 失败未重置 `hevcFallbackTriggered`，且 `ERROR`/`CLOSED` 覆盖层点“立即重连”对已删会话发 `reconnectSession` 永久 404 死锁；3) 降级等待期间旧 WS 仍按定时器刷 404。 | `ipc-handlers.ts`、`main/index.ts`、`window-manager.ts`、`MirrorWindow.tsx`：1) `fallback-h264` 入口检查窗口存活并加按 `oldSessionId` 的 in-flight 去重；2) 先调用 `rebindMirrorSession`，返回 `false` 时立即 `deleteSession(created.sessionId)` 且不登记 `ClipboardBridge`；3) `recoverActiveMirrorsAfterRestart` 改为 `Promise.allSettled` 并发恢复并同样检查 `rebindMirrorSession`；4) `mirror:reconnect` 在 Go Core 返回 404/`ERR_NOT_FOUND` 时自动基于存活窗口重新 `createSession` + `rebindMirrorSession`；5) `MirrorWindow` 降级时立刻关闭并暂停旧 WS 重试，失败重置 `hevcFallbackTriggered = false`，重连按钮加 `try/catch` 与状态反馈。 | `main-core.test.ts`：覆盖会话重建回滚辅助逻辑测试；`MirrorWindow` 类型与构建验证全链路。 |
| `R2DM-002` | Medium | Desktop 构建 + Main | 生产态 `win.loadFile` 走 `file://` 不触发 `webRequest.onHeadersReceived` 响应头注入，导致生产包 CSP 实际未生效；开发态重复大小写 CSP 头未清理。 | `desktop/electron.vite.config.ts`、`desktop/src/main/index.ts`：1) 在 `electron.vite.config.ts` 的 renderer 插件增加 `apply: 'build'` 的 `transformIndexHtml` 插件，构建期向 `out/renderer/index.html` 注入 `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:*; worker-src 'self' blob: data:; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'">`（兼容 `file://`、`ws://127.0.0.1:*` 及 `AudioWorklet` `data:`/`blob:`，且不影响开发态 Vite HMR）；2) `onHeadersReceived` 注入前先清除大小写重复的 `content-security-policy` 键。 | 构建后校验 `desktop/out/renderer/index.html` 包含精确的 `<meta http-equiv="Content-Security-Policy">` 且保留 `data:`/`blob:`/`ws://127.0.0.1:*`。 |
| `R2DM-003` | Medium | Desktop Main | `isAllowedNavigation` 与 `isTrustedSender` 放行任意 `file://` URL，且开发态 `startsWith(devUrl)` 可被 `localhost:51730` 等绕过，同时未校验 `senderFrame === mainFrame`。 | 新增 `desktop/src/main/security.ts` 导出共享纯函数 `isTrustedAppUrl()`：生产态仅放行规范路径严格等于编译产物 `../renderer/index.html` 的 `file:` URL（Windows 大小写不敏感）；开发态严格比对 `new URL(url).origin === new URL(devUrl).origin`；`ipc-handlers.ts` 额外校验 `event.senderFrame === event.sender.mainFrame`。 | `main-core.test.ts`：单测覆盖合法 `index.html`、恶意 `/tmp/evil.html`、开发态合法 origin、端口前缀绕过 `51730` 与子域绕过 `.attacker.test`。 |
| `R2DR-001` | High | Desktop Renderer (`FloatingToolbar`) | 静音按钮与 `fixed` 音量滑块弹窗存在 8px 悬停空隙且 `onMouseLeave` 同步清空，导致鼠标移不到音量滑块；工具栏隐藏时弹窗未同步关闭。 | `desktop/src/renderer/components/FloatingToolbar.tsx`：移除死代码 `if (!volumePopoverPos)`，引入 `closePopoverTimer`（160ms 延迟关闭，双方 `onMouseEnter` 取消关闭），弹窗外包透明右侧桥接区紧贴按钮左缘（0px 空隙），并在 `!visible` / `!audioSupported` / unmount 时清理定时器关闭弹窗。 | 类型与渲染构建校验，确保无悬停断层与定时器泄漏。 |
| `R2DR-003` | Medium | Desktop Renderer (`input/controller.ts`) | 异步 `Cmd/Ctrl+V` 期间按住重复或连按会覆写 `pendingPasteKeyUp` 并错乱 `pasteInFlight`；失焦 `releaseAll()` 后过期 `await` 仍会发出孤立 `ACTION_DOWN` 导致卡键。 | `desktop/src/renderer/input/controller.ts`：引入 `pasteGeneration`（`releaseAll()`/`dispose()` 自增使过期异步回调静默退出）与基于 Promise 链的串行粘贴队列 + `activePasteCount`，重复 `e.repeat` 在飞行中去重，确保任意并发与失焦场景零孤立 `DOWN`、零 `UP` 抢跑。 | `renderer-core.test.ts`：单测覆盖异步粘贴飞行中 `releaseAll()` 丢弃延迟 `DOWN`，以及长按重复 `Cmd+V` 不发生 `UP` 抢跑或卡键。 |
| `R2DR-004` | Medium | Desktop Renderer (`MirrorWindow`) | 运行中修改设备 `alias` 后标题栏与截屏名仍读冻结的 `bootstrap.devicePref`；`handleScreenshot` 挂在主媒体管线 `useEffect` 依赖数组中有重建断流风险。 | `desktop/src/renderer/pages/MirrorWindow.tsx`：标题栏与截屏标签实时读取 `config.devices[deviceKey]?.alias`；用 `handleScreenshotRef` 供 `MirrorInputController` 调用并将 `handleScreenshot` 从主媒体 `useEffect` 依赖数组中移除。 | `tsc --noEmit` + 构建验证。 |
| `R2DR-005` | Low | Desktop Renderer (`TransferToast` / `MirrorWindow` / `i18n`) | `TransferToast` 缺少 `canceled`/`pending` 状态展示（已取消任务误显“正在传输...”且 `pending` 无法取消）；虚拟文件拖放 `getPathForFile` 全空时静默忽略。 | `zh-CN.json`、`en-US.json` 新增 `transfer.canceled`、`transfer.pending`、`mirror.dropUnsupported`；`TransferToast.tsx` 完善 `pending`/`canceled` 文案、取消按钮与灰显进度条；`MirrorWindow.tsx` 对全空路径拖放弹出失败 Toast。 | `renderer-core.test.ts`：i18n 双语全键一致校验自动覆盖新增 key。 |

---

## 2. 执行与验收命令

```sh
cd /Users/rocknio/GolandProjects/PhoneMirror/core && go vet ./... && go test -race -count=1 ./... && CGO_ENABLED=0 go build ./...
cd /Users/rocknio/GolandProjects/PhoneMirror/desktop && pnpm run typecheck && pnpm run test && pnpm run build
node --check /Users/rocknio/GolandProjects/PhoneMirror/scripts/*.mjs
node /Users/rocknio/GolandProjects/PhoneMirror/scripts/build-core.mjs --platform=all
```

---

## 3. 第 2 轮实际执行结果核对表（全部 11 项已修复并验证通过）

| 编号 | 状态 | 实际修改文件 | 对应回归测试 / 核验 |
|---|---|---|---|
| `R2C-001` | 已修复 | `core/internal/scrcpy/session.go` | `Subscribe()` 在持 `s.mu.Lock()` 且未加入 `s.subscribers` 前完成初始控制/GOP 重放；`videoReadLoop` 同锁更新与扇出；新增 `TestSubscribeConcurrentWithVideoBroadcastStrictOrdering` |
| `R2C-002` | 已修复 | `core/internal/adb/wireless.go` | 识别 mDNS 无线串口（`._adb-tls-connect._tcp`/`._adb._tcp`）原样断开，检测 ADB 响应 `error:`/`no such device`；新增 `TestDisconnectWirelessSupportsMDNSSerialAndChecksErrors` |
| `R2C-003` | 已修复 | `core/internal/adb/sync.go` | `PushReader` 全部 `DATA`/`DONE`/`readSyncHeader` 错误路径优先返回 `ctx.Err()`；新增 `TestCancelInFlightFilePushTransitionsToCanceled` |
| `R2DM-001` | 已修复 | `desktop/src/main/ipc-handlers.ts`, `desktop/src/main/index.ts` | `rebuildMirrorSession` 与 `recoverActiveMirrorsAfterRestart`（`Promise.allSettled` 并发）均校验 `rebindMirrorSession` 返回值，窗口已关闭时销毁新建 Go Core 会话且不污染 `ClipboardBridge`；`mirror:reconnect` 在 404 时自动重建重绑 |
| `R2DM-002` | 已修复 | `desktop/electron.vite.config.ts`, `desktop/src/main/security.ts`, `desktop/src/main/index.ts` | 生产构建于 `<head>` 顶部自动注入严格 `<meta http-equiv="Content-Security-Policy">`（兼容 `file://`、`ws://127.0.0.1:*`、`AudioWorklet` `data:`/`blob:`，不干扰开发态 HMR）；`onHeadersReceived` 去重大小写 CSP 头；新增 `main-core.test.ts` 单测并实测检查 `out/renderer/index.html` |
| `R2DM-003` | 已修复 | `desktop/src/main/security.ts`, `desktop/src/main/index.ts`, `desktop/src/main/ipc-handlers.ts` | `isTrustedAppUrl` 严格校验生产 `../renderer/index.html` 与开发精确 `origin`，`isTrustedSender` 拒绝子 iframe；新增 `main-core.test.ts` 单测 |
| `R2DR-001` | 已修复 | `desktop/src/renderer/components/FloatingToolbar.tsx`, `desktop/src/renderer/pages/MirrorWindow.tsx` | 音量浮层右缘紧贴静音按钮（透明 `pr-2` 桥接零间隙）+ 160ms 关闭延迟 + `onPopoverInteract` 保持悬浮工具栏可见 + `!visible`/unmount 自动清理 |
| `R2DR-002` | 已修复 | `desktop/src/renderer/pages/MirrorWindow.tsx`, `desktop/src/main/ipc-handlers.ts` | H.265 降级立即暂停旧 WS 自动重连，失败复位 `hevcFallbackTriggered = false`；`handleManualReconnect` 带 `try/catch` 与 404 自动重建会话闭环 |
| `R2DR-003` | 已修复 | `desktop/src/renderer/input/controller.ts` | 引入 `pasteGeneration` 与 `activePasteCount`，并发/重复粘贴去重，失焦 `releaseAll()` 取消飞行中过期粘贴回调防孤立 `DOWN`；新增 `renderer-core.test.ts` 单测 |
| `R2DR-004` | 已修复 | `desktop/src/renderer/pages/MirrorWindow.tsx` | 标题栏与截屏名实时读取 `config.devices[deviceKey]?.alias`；通过 `handleScreenshotRef` 解耦主媒体 `useEffect` 依赖 |
| `R2DR-005` | 已修复 | `desktop/src/renderer/components/TransferToast.tsx`, `desktop/src/renderer/pages/MirrorWindow.tsx`, `desktop/src/renderer/i18n/{zh-CN,en-US}.json` | 补全 `canceled`/`pending` 状态与取消按钮，全空路径拖放弹出明确失败 Toast；i18n 双语全键一致单测通过 |

### 最终全量验证结果
- `cd core && go vet ./... && go test -race -count=1 ./... && CGO_ENABLED=0 go build ./...` — **PASS**（**29/29** tests passed in 8 packages，+3 项新单测）
- `cd desktop && pnpm run typecheck && pnpm run test && pnpm run build` — **PASS**（0 errors，4 test files **24/24** Vitest tests passed，+3 项新单测，`out/renderer/index.html` 首行注入生产 CSP `<meta>`）
- `node --check scripts/*.mjs` — **PASS**
- `node scripts/build-core.mjs --platform=all` — **PASS**（`darwin-arm64` 6.35 MB / `darwin-x64` 6.79 MB / `win32-x64` 6.87 MB）
