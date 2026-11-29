# 第 1 轮全量代码 Review 报告 — 分卷 B1（Electron Main / Preload / Shared / 打包配置）

- **审查日期**：2026-11-28
- **审查范围**：
  - 配置文件：`desktop/package.json`、`desktop/tsconfig.json`、`desktop/electron.vite.config.ts`、`desktop/electron-builder.yml`、`desktop/tailwind.config.ts`、`desktop/postcss.config.js`
  - 共享模块：`desktop/src/shared/**/*`（`types.ts`、`presets.ts`、`protocol.ts`、`keymap.ts`、`window-geometry.ts` 及全部单元测试）
  - 主进程：`desktop/src/main/**/*`（`index.ts`、`core-manager.ts`、`core-client.ts`、`window-manager.ts`、`tray-manager.ts`、`clipboard-bridge.ts`、`config-store.ts`、`screenshot.ts`、`ipc-handlers.ts` 及单元测试）
  - 预加载脚本：`desktop/src/preload/index.ts`
  - 交叉核对：`core/cmd/phonemirror-core/main.go`、`core/internal/server/{http.go,ws_control.go,ws_stream.go,types.go}`、`core/internal/scrcpy/{session.go,protocol.go}`、`core/internal/clipboard/coordinator.go`、`docs/detailed-design.md`、`desktop/src/renderer/pages/MirrorWindow.tsx`

---

## 缺陷总览

| 严重度 | 数量 | 编号清单 |
|---|---:|---|
| **Critical** | 3 | `R1DM-001`, `R1DM-002`, `R1DM-003` |
| **High** | 7 | `R1DM-004`, `R1DM-005`, `R1DM-006`, `R1DM-007`, `R1DM-008`, `R1DM-009`, `R1DM-010` |
| **Medium** | 6 | `R1DM-011`, `R1DM-012`, `R1DM-013`, `R1DM-014`, `R1DM-015`, `R1DM-016` |
| **Low** | 3 | `R1DM-017`, `R1DM-018`, `R1DM-019` |
| **总计** | **19** | |

---

## Critical 级别缺陷

### [R1DM-001] 从托盘或 `window-all-closed` 退出应用时跳过 `before-quit` 优雅清理，导致 Go Core 变成孤儿进程且息屏手机无法恢复
- **位置**：`desktop/src/main/index.ts:104-107`, `desktop/src/main/index.ts:209-227`
- **触发场景**：
  1. 用户点击系统托盘菜单“退出 PhoneMirror”（`onQuit`）；或
  2. 在 Windows 上关闭“关闭到托盘”后关闭所有窗口（触发 `window-all-closed`）。
- **根因**：
  - `onQuit`（第 104-107 行）和 `window-all-closed`（第 210-213 行）在调用 `app.quit()` 之前，提前将 `isQuitting = true`。
  - 随后 Electron 触发 `before-quit`（第 216-227 行）：
    ```ts
    if (isQuitting && !coreManager.getInfo()) return
    if (!isQuitting) {
      isQuitting = true
      event.preventDefault()
      clipboardBridge.dispose()
      trayManager.dispose()
      await coreManager.stop(() => coreClient.shutdown())
      coreClient.close()
      app.quit()
    }
    ```
  - 因为 `isQuitting` 已经是 `true`，`if (!isQuitting)` 分支**完全不会执行**！`before-quit` 直接返回而不阻止退出，导致：
    - `coreManager.stop(() => coreClient.shutdown())` 从未被调用；
    - `clipboardBridge.dispose()`、`trayManager.dispose()`、`coreClient.close()` 全部跳过；
    - 如果镜像窗口中设备处于息屏状态，未能等待 `/api/v1/shutdown` 与 `RestoreDisplayPower` 完成，主进程直接退出，Windows 上托盘图标也可能残留直到鼠标划过。
- **修复方案**：
  拆分“意图退出标记（用于 `close` 事件放行窗口关闭）”与“清理完成标记（用于 `before-quit` 放行最终退出）”两个状态变量（如 `isQuitting` 与 `cleanupDone` / `cleanupPromise`）：
  ```ts
  let isQuitting = false
  let cleanupDone = false
  let cleanupInFlight = false

  app.on('before-quit', (event) => {
    isQuitting = true
    if (cleanupDone) return
    event.preventDefault()
    if (cleanupInFlight) return
    cleanupInFlight = true
    void (async () => {
      try {
        clipboardBridge.dispose()
        trayManager.dispose()
        await coreManager.stop(() => coreClient.shutdown())
        coreClient.close()
      } finally {
        cleanupDone = true
        app.quit()
      }
    })()
  })
  ```
  `onQuit` 与 `window-all-closed` 中只需 `isQuitting = true; app.quit()`，统一由 `before-quit` 执行一次完整的异步优雅退出。

---

### [R1DM-002] `mirror:fallback-h264` 重建会话后未更新 `WindowManager` 映射键与 `ClipboardBridge`，导致后续所有会话 IPC 失效、剪贴板中断且关闭窗口无法销毁新会话
- **位置**：`desktop/src/main/ipc-handlers.ts:121-142`, `desktop/src/main/window-manager.ts:206-274`, `desktop/src/main/window-manager.ts:339-344`, `desktop/src/renderer/pages/MirrorWindow.tsx:161-165`
- **触发场景**：
  Wi-Fi 镜像开启 `preferHevcOnWifi` 且协商为 H.265，运行时 WebCodecs `VideoDecoder` 触发回退回调 `onHevcFallbackNeeded` → 调用 `window.phoneMirror.fallbackH264(oldSessionId, device)`。
- **根因**：
  1. `ipc-handlers.ts:125-141` 删除了旧 `sessionId` 并在 Go Core 创建了**全新的** `created.sessionId`（例如 `sess_new`），但随后仅调用 `windowManager.updateMirrorWsUrl(sessionId, wsUrl)`。
  2. `WindowManager.mirrors` 中该窗口依然以旧 `sessionId` 为 key，`entry.sessionId`、`entry.bootstrap.sessionId` 和 `win.on('closed')` 闭包中的 `sessionId` 全部停留在旧值！
  3. 渲染进程 `MirrorWindow.tsx:164` 丢弃了 `fallbackH264` 返回的新 `sessionId`，仍使用 prop 中的旧 `sessionId` 调用 `patchMirror`、`reconnectMirror`、`preflightPaste`、`notifyVideoResized`、`closeMirror` 等接口。
  4. `ClipboardBridge` 仍登记旧 `sessionId`、未登记新 `created.sessionId`，且旧会话被删除后若这是唯一会话，主进程剪贴板轮询状态与 Go Core 新会话脱节。
  5. 当用户关闭该镜像窗口时，`onMirrorClosed(oldSessionId)` 去 `DELETE /api/v1/sessions/<oldSessionId>`（返回 404），Go Core 中的新会话 `created.sessionId` **永久泄漏**（设备一直保持投屏/息屏状态）。
- **修复方案**：
  在 `WindowManager` 新增 `rebindMirrorSession(oldSessionId, newSession, newWsUrl)` 方法：
  - 将 `this.mirrors` 的 key 从 `oldSessionId` 迁移到 `newSession.sessionId`；
  - 更新 `entry.sessionId`、`entry.bootstrap.sessionId`、`entry.bootstrap.session`、`entry.bootstrap.wsUrl`；
  - `win.on('focus'/'blur'/'closed')` 中改为读取 `entry.sessionId`（而非闭包捕获的初始 `sessionId`）；
  - 同步更新 `clipboardBridge.removeSession(oldSessionId)` 和 `clipboardBridge.setSessionSyncActive(newSession.sessionId, pref.clipboardSync)`；
  - 向渲染进程推送 `{ sessionId: newSession.sessionId, wsUrl }`（或直接 `loadRoute(win, '/mirror/' + encodeURIComponent(newSession.sessionId))`），使前后端 `sessionId` 全链路一致。

---

### [R1DM-003] 托盘图标使用 `data:image/svg+xml` 传给 `nativeImage.createFromDataURL`，Electron `NativeImage` 不支持 SVG 解码，导致 macOS/Windows 托盘图标空白不可见
- **位置**：`desktop/src/main/tray-manager.ts:11-17`, `desktop/src/main/tray-manager.ts:30-34`
- **触发场景**：应用每次启动调用 `trayManager.init()`。
- **根因**：
  - 注释写的是 `18x18 monochrome PNG template icon`，但实际代码（第 12 行）构造的是 `data:image/svg+xml;base64,...`。
  - Electron 的 `nativeImage.createFromDataURL`（底层 `gfx::PNGCodec` / `JPEGCodec`）**仅支持 PNG/JPEG 等位图格式，不支持 SVG**。传入 SVG Data URL 会返回 `isEmpty() === true`（0×0 空图像）。
  - 结果：在 macOS 菜单栏和 Windows 11 系统托盘上会出现透明/空白占位（甚至 Windows 上点击区域不可见），且结合默认 `closeToTray: true`，用户关闭主控台后将找不到托盘图标来重新打开窗口或退出应用。
- **修复方案**：
  使用真正的 18×18 / 36×36（`@2x` HiDPI）单色 PNG Base64 数据 URL（或从 `resources/icons` 加载 PNG/ICO 并提供真 PNG Base64 兜底），在 macOS 上调用 `icon.setTemplateImage(true)`，并断言 `!icon.isEmpty()`。

---

## High 级别缺陷

### [R1DM-004] `CoreClient.connectControlWS` 对处于 `CONNECTING` 状态的 `ws` 实例先 `removeAllListeners()` 再 `close()`，将触发未捕获的 `error` 事件导致整个 Electron 主进程崩溃
- **位置**：`desktop/src/main/core-client.ts:59-67`, `desktop/src/main/core-client.ts:104-111`
- **触发场景**：
  Go Core 崩溃重启触发 `coreClient.configure(...)` 时，若旧的 `/ws/control` 连接尚处于 `CONNECTING` 状态（例如正在 800ms 重连窗口内尝试连接旧端口）；或应用退出调用 `coreClient.close()` 时控制 WS 尚未握手完成。
- **根因**：
  - `ws` v8 在 `readyState === WebSocket.CONNECTING` 时调用 `ws.close()` 会异步在 `nextTick` 上 `emit('error', new Error('WebSocket was closed before the connection was established'))`（已通过本机 `ws@8.23.1` 实测复现）。
  - 第 61 行在 `ws.close()` 之前调用了 `this.ws.removeAllListeners()`，把 `error` 监听器移除了；第 60-65 行的 `try/catch` 捕获不到异步 `nextTick` 抛出的 EventEmitter `error` 事件，Node.js 直接将其作为 `Unhandled 'error' event` 导致主进程崩溃。
- **修复方案**：
  ```ts
  const prev = this.ws
  this.ws = null
  prev.removeAllListeners()
  prev.on('error', () => {}) // 吞掉 CONNECTING -> close/terminate 异步触发的 error
  if (prev.readyState === WebSocket.CONNECTING) {
    prev.terminate()
  } else {
    prev.close()
  }
  ```
  `close()` 方法同样做此处理。

---

### [R1DM-005] Go Core 崩溃自动重启后，已打开的镜像窗口永远停留在失效旧端口/旧会话，不会重建会话或通知新 `wsUrl`
- **位置**：`desktop/src/main/index.ts:110-119`, `desktop/src/main/window-manager.ts:339-344`
- **触发场景**：
  已打开一个或多个镜像窗口，期间 `phonemirror-core` 子进程意外崩溃，随后 `CoreManager.scheduleRestart()` 在 500ms~2s 后成功拉起新的 Go Core 实例（监听新的随机端口与新的随机 Token）。
- **根因**：
  - `CoreManager` 回调 `onReady`（`index.ts:112-115`）仅执行了 `coreClient.configure(info.addr, info.token)` 和广播 `core:status`，**完全没有**遍历 `windowManager` 中现有的镜像窗口去在新 Go Core 上重新 `createSession` 并调用 `windowManager.updateMirrorWsUrl(...)`。
  - 结果：`windowManager.updateMirrorWsUrl` 实际上只被 `mirror:fallback-h264` 调用过，镜像窗口的 WebSocket 持续按 1s 间隔重连已经死掉的旧 `127.0.0.1:<oldPort>` + 旧 Token，永远黑屏卡死，只能手工关闭重开。
  - 此外，由于 `coreClient.configure` 重新连接 `/ws/control` 后会收到新一次全量 `devices_updated`，`lastConnectedSerials` 也应结合已有窗口状态正确处理。
- **修复方案**：
  在 `CoreManager` 区分首次启动与重启恢复（或检查 `windowManager.getMirrorCount() > 0`），在 `onReady` 时异步为所有存活镜像窗口按原 `device` 与当前 `devicePref` 重新调用 `coreClient.createSession`，再通过 `windowManager.rebindMirrorSession(...)` 更新 `sessionId`、`wsUrl` 与 `ClipboardBridge`，通知渲染进程无缝重连。

---

### [R1DM-006] 单实例锁失败后仍继续注册并执行 `app.whenReady()`，第二实例启动会拉起第二个 Go Core、覆写配置并短暂闪窗
- **位置**：`desktop/src/main/index.ts:12-23`
- **触发场景**：应用已在运行（或隐藏在托盘中），用户再次双击桌面快捷方式 / 启动应用。
- **根因**：
  ```ts
  const gotLock = app.requestSingleInstanceLock()
  if (!gotLock) {
    app.quit()
  }
  // 没有 return / else！下方继续执行
  app.setName('PhoneMirror')
  app.whenReady().then(async () => { ... })
  ```
  - `app.quit()` 在 Electron 中是**异步**的，不会阻止当前模块继续同步向下执行。
  - 因此第二实例依然会注册 `app.whenReady()`，并大概率在退出前创建 `TrayManager`、打开 `Dashboard`、甚至 `spawn` 第二个 `phonemirror-core` 进程（同时还会注册 `before-quit` 拦截退出）。
- **修复方案**：
  在 `if (!gotLock)` 分支中调用 `app.quit()` 后直接跳过后续全部初始化（将初始化包裹在 `else { ... }` 或放到 `bootstrap()` 函数中在 `!gotLock` 时 `return`）。

---

### [R1DM-007] 所有 `BrowserWindow` 均关闭沙箱（`sandbox: false`）、缺失 `Content-Security-Policy`、未拦截 `will-navigate` / `setWindowOpenHandler`，且 `ipcMain` 无来源与入参校验
- **位置**：
  - `desktop/src/main/window-manager.ts:112-117`, `desktop/src/main/window-manager.ts:187-192`
  - `desktop/src/renderer/index.html:1-12`
  - `desktop/src/main/ipc-handlers.ts:28-187`
- **触发场景**：
  安全审计或渲染进程遭受恶意拖拽链接/页面导航/意外脚本注入。
- **根因**：
  1. **不必要的 `sandbox: false`**：检查构建产物 `desktop/out/preload/index.js`，preload 仅 `require('electron')`（使用了 `contextBridge`、`ipcRenderer`、`webUtils`，三者在 Electron 33 沙箱化 preload 中均原生可用），完全无需禁用 Chromium 渲染进程沙箱。
  2. **无导航与新窗口拦截**：未对 `webContents` 注册 `will-navigate` 和 `setWindowOpenHandler`。例如在 `MirrorWindow` 拖放某些 URL/HTML 文件或 Dashboard 意外触发导航时，窗口可能直接跳转到外部 URL 或打开新窗口。
  3. **缺少 CSP**：`renderer/index.html` 与 `session.defaultSession.webRequest.onHeadersReceived` 均未设置 `Content-Security-Policy`（需要放行 `connect-src ws://127.0.0.1:*` 以及 `worker-src blob:` 供 AudioWorklet 使用，并禁止外站脚本与内联脚本执行）。
  4. **IPC 入参未校验 & 高危 `shell.showItemInFolder` 透传**：`ipc-handlers.ts` 所有 handler 仅依赖 TypeScript 编译期类型标注，运行时不做任何参数类型/范围/来源校验；特别是 `shell:show-in-folder`（第 168-170 行）、`transfer:push-files`、`transfer:install-apk`、`adb:set-path`、`config:update-general` 直接信任渲染进程传入任意字符串/数组（例如若渲染进程传入非字符串 `filePath` 或非对象 `patch` 会导致运行时异常或越权打开系统路径）。另外 `ipc-handlers.ts` 也未校验 `event.senderFrame` 是否为受信任的本地应用页面。
- **修复方案**：
  1. 将 `Dashboard` 和 `MirrorWindow` 的 `webPreferences.sandbox` 设为 `true`（同时开启 `webSecurity: true`、`allowRunningInsecureContent: false`）。
  2. 在 `app.on('web-contents-created', ...)` 中统一阻止非预期 `will-navigate`（仅允许自身 `ELECTRON_RENDERER_URL` 或本地 `index.html`）以及 `setWindowOpenHandler(() => ({ action: 'deny' }))`。
  3. 在 `session.defaultSession.webRequest.onHeadersReceived` 注入严格的 CSP（开发态放行 Vite HMR，生产态仅允许 `'self'`、`ws://127.0.0.1:*`、`blob:`）。
  4. 为所有 `ipcMain.handle` 增加统一的 sender 校验与运行时 schema 校验（如校验 `serial`、`sessionId` 非空字符串，`width`/`height` 为有限正数，`paths` 为字符串数组，`shell:show-in-folder` 校验路径规范化且仅允许指向已存在文件/近期截屏路径）。

---

### [R1DM-008] `ClipboardBridge.flushBeforePaste` 在暂停剪贴板同步时仍强制同步，且与 `pollOnce` / `lastObservedHash` 存在竞态与“首开即粘贴”失败问题
- **位置**：`desktop/src/main/clipboard-bridge.ts:50-64`, `desktop/src/main/clipboard-bridge.ts:84-120`, `desktop/src/main/index.ts:41-45`, `core/internal/scrcpy/session.go:1075-1081`, `core/internal/clipboard/coordinator.go:118-131`
- **触发场景**：
  - **场景 A（首次打开镜像窗直接 `Cmd/Ctrl+V`）**：用户在打开镜像窗口**之前**已经复制了电脑剪贴板内容 `A`；打开镜像窗口后 `updatePollingState()`（第 53-56 行）把 `this.lastObservedHash` 设为 `sha256(A)` 但**不推送**给 Go Core；接着用户在镜像窗直接按 `Cmd/Ctrl+V`：
    1. `flushBeforePaste` 读到 `A`，计算 `hash === this.lastObservedHash`（第 110 行），直接跳过 `pushHostClipboard`！
    2. 渲染进程紧接着发送 `ACTION_CMD_PASTE_PREFLIGHT`，但 Go Core 的 `ClipboardCoordinator.lastHostText` 仍为空（`coordinator.go:121`），什么也不发！
    3. 紧接着发送 `Ctrl+V`，手机粘贴出旧内容或空内容。
  - **场景 B（用户在工具栏暂停剪贴板同步后，仍发生非预期同步）**：
    1. `index.ts:41-45`：`onMirrorFocusChanged` 聚焦时调用 `clipboardBridge.pollOnce(sessionId)`；而在 `clipboard-bridge.ts:85` 中条件是 `if (this.activeSyncSessions.size === 0 && !targetSessionId) return false`，只要传了 `targetSessionId` 即使所有会话都暂停了同步，仍会读取剪贴板并调用 `POST /api/v1/clipboard/host-update`（并更新 Go Core 的 `lastHostText`）。
    2. `flushBeforePaste` 同样未检查 `this.activeSyncSessions.has(targetSessionId)`，导致在暂停剪贴板同步时按 `Cmd/Ctrl+V` 依然强制推送宿主机剪贴板并覆盖 `lastObservedHash`。
  - **场景 C（`flushBeforePaste` 失败时未重置 `lastObservedHash`）**：第 112 行 `.catch(() => {})` 吞掉错误但没有像第 95 行那样重置 `this.lastObservedHash = ''`，导致该段剪贴板文本后续永久不再重试同步。
- **修复方案**：
  1. 区分 `lastObservedHash`（本地已观察到的剪贴板）与 `lastPushedHash`（已确认成功推送到 Go Core 的剪贴板）；或者 `flushBeforePaste` 检查 `hash !== this.lastPushedHash` 时即推送给 Go Core（且仅在推送成功时更新 `lastPushedHash`，失败不置位）。
  2. 在 `pollOnce(targetSessionId)` 和 `flushBeforePaste(targetSessionId)` 中检查会话是否处于 `this.activeSyncSessions`：当该会话已暂停剪贴板同步时，`pollOnce` 不推送（除非设计明确要求 `Cmd/Ctrl+V` 在暂停自动同步时仍手动粘贴——若如此，也应同步让 Go Core 明确区分“主动粘贴”与“自动同步”，因为当前 Go Core `http.go:593` 在 `IsSessionSyncEnabled == false` 时会直接跳过下发！两者语义必须对齐）。

---

### [R1DM-009] `WindowManager` 窗口宽高比与横竖屏计算在 Windows DPI / 多屏 / 固定工具栏边界上存在多处偏差与抖动
- **位置**：
  - `desktop/src/main/window-manager.ts:160-172`, `desktop/src/main/window-manager.ts:223-238`, `desktop/src/main/window-manager.ts:240-256`, `desktop/src/main/window-manager.ts:306-323`
  - `desktop/src/shared/window-geometry.ts:74-115`
- **触发场景**：
  1. **多显示器打开窗口**：`openMirrorWindow`（第 160-163 行）始终用 `screen.getPrimaryDisplay().workArea` 计算初始尺寸 `initialSize`，随后才在 168 行通过 `getDisplayNearestPoint({ x, y })` 查找上次保存的副屏 `wa`。若主屏是 4K/大屏而副屏是较小分辨率或竖屏，窗口尺寸超出副屏 92% 上限甚至超过副屏高度，第 170-171 行 `Math.max(wa.x, Math.min(...))` 会导致窗口溢出屏幕底部/右侧。
  2. **从左边缘或上边缘拖动缩放窗口时窗口跳动**：`constrainResizeBounds`（`window-geometry.ts:109-114`）直接原样返回 `x: proposedBounds.x, y: proposedBounds.y`，却把 `width` / `height` 改回了等比后的 `fitted.width` / `fitted.height`。当用户拖动**左边或顶边**（`will-resize` 的 `details.edge` 为 `'left' | 'top' | 'top-left' | 'bottom-left' | 'top-right'`）时，窗口的右下角锚点会发生漂移抖动，且未利用 Electron `will-resize` 的第三个参数 `details.edge` 来判断主导拖动轴和固定对侧锚点。
  3. **`will-resize` 中 `event.preventDefault() + win.setBounds()` 在 Windows 非 100% DPI 缩放（如 125% / 150%）下存在反馈抖动与黑边**：Electron 在 Windows 上 `will-resize` 返回的 `newBounds` 与 `win.setBounds` 存在 1px DIP 取整偏差（`Math.round` 舍入误差），且 `win.getBounds()` 是外框尺寸而非 `getContentBounds()`（尽管 `frame: false`，Windows 11 DWM 仍可能附加 1px 边框阴影/不可见 resize border，且代码未考虑 `useContentSize: true`）；此外在 `setMirrorToolbarPinned`（第 306-323 行）中直接 `width: curr.width + 44` 而未检查是否超出显示器右边界 `workArea.x + workArea.width`，可能导致固定工具栏被挤出屏幕右侧。
  4. **未防抖的同步写盘**：`win.on('moved', persistBounds)` 与 `win.on('resized', persistBounds)`（第 255-256 行）直接调用 `configStore.updateDevicePref` → `saveAtomic()`（同步 `writeFileSync` + `renameSync`），在连续拖拽/旋转动画期间（Windows 上 `moved`/`resized` 可能高频触发）会造成磁盘 I/O 卡顿，且在旋转窗口动画触发 `resized` 时 `persistBounds` 会把旋转前的坐标或中间态写入配置。
- **修复方案**：
  1. `openMirrorWindow` 先根据保存的 `(x, y)` 定位目标显示器，再基于目标显示器的 `workArea` 计算 `initialSize`。
  2. 在 `constrainResizeBounds` 中接收 `edge` 参数，根据拖动边固定对侧边坐标（拖动左边时 `x = currentBounds.x + currentBounds.width - fitted.width`，拖动顶边时 `y = currentBounds.y + currentBounds.height - fitted.height`），并按拖动边选择主轴而非仅比较 `|dW| > |dH|`。
  3. 镜像窗启用 `useContentSize: true`，以内容区宽高计算 `MIRROR_TITLEBAR_HEIGHT` 与 `MIRROR_PINNED_TOOLBAR_WIDTH`；`setMirrorToolbarPinned` 扩展宽度时若超出 `workArea` 右边界则向左平移 `x` 或等比缩小高度。
  4. 对 `persistBounds` 增加 300ms debounce，并在窗口关闭前 flush 一次，避免拖拽过程高频同步写盘。

---

### [R1DM-010] `electron-builder.yml` 与项目资源/构建链存在多处打包失败或产物体积膨胀隐患
- **位置**：`desktop/electron-builder.yml:7-14`, `desktop/electron-builder.yml:20-63`, `desktop/package.json:16-19`, `desktop/resources/`
- **触发场景**：执行 `node scripts/package.mjs --target=mac` 或 `--target=win`（或 `pnpm run package:mac` / `package:win`）。
- **根因**：
  1. **`package.json` 将仅限 Renderer 打包期使用的 `lucide-react` 放在 `dependencies` 而非 `devDependencies`**：
     - `electron-vite` 的 renderer 由 Vite 完整打入静态 bundle（不外部化），运行时主进程与渲染进程都**不会**在 `node_modules` 里加载 `lucide-react`。
     - 实测 `app-builder node-dep-tree --dir desktop --flatten` 会把整个 `lucide-react`（数千个图标模块）完整打进 `app.asar` 的 `node_modules/lucide-react`，显著增大安装包体积并拖慢 ASAR 打包与启动。
  2. **`resources/icons` 目录及应用图标文件缺失**：`electron-builder.yml:7` 声明 `buildResources: resources/icons`，但当前仓库 `desktop/resources/icons/` 目录完全不存在，打包出的 macOS `.app`/`.dmg` 与 Windows `.exe`/NSIS 安装包将全部退化为 Electron 默认蓝色原子图标，且缺少定制托盘/应用图标资产。
  3. **macOS `electron-builder.yml:24-31` 同时声明 `arm64` + `x64` 但未声明 `mac.hardenedRuntime` / `entitlements` 占位配置，且 `win` 下 `portable` 与 `nsis` 共用 `artifactName` 没问题，但 `extraResources` 中 `from: resources/scrcpy` 在未运行 `fetch-deps.mjs` 时直接缺失导致静默跳过或构建失败**：
     - 更严重的是：**`electron-builder.yml:34-35` 与 `55-56` 在打包 `extraResources` 时，`resources/bin/darwin-${arch}` 下仅在运行 `fetch-deps.mjs` 后才有 `adb`，而 `CoreManager.start()`（`core-manager.ts:76-85`）对缺失 `scrcpy-server.jar` 竟然不做启动前校验、静默省略 `--scrcpy-jar`**！一旦打包前漏跑 `fetch-deps.mjs`，`electron-builder` 仍可能产出一个缺 `scrcpy-server.jar` 和 `adb` 的损坏安装包，运行时点击镜像才报晦涩错误。
  4. **Windows `win32-arm64` 未做兼容或明确限制**：`core-manager.ts:27-29` 将所有 `process.platform === 'win32'` 硬编码为 `'win32-x64'`（忽略 `process.arch`），在 Windows on ARM (WoA) 若运行 x64 转译可行，但与 `electron-builder.yml:55` 的 `win32-${arch}` 模板在未来新增 `arm64` 时会产生路径不匹配。
- **修复方案**：
  1. 将 `lucide-react` 移至 `desktop/package.json` 的 `devDependencies`（生产 `dependencies` 仅保留主进程外部化的 `ws`）。
  2. 补齐 `desktop/resources/icons/`（至少 `icon.icns`、`icon.ico`、`icon.png`），并在 `scripts/package.mjs` 执行 `electron-builder` 前强制断言 `resources/bin/<plat>/phonemirror-core[.exe]`、`resources/bin/<plat>/adb[.exe]`（及 Windows 两个 DLL）和 `resources/scrcpy/scrcpy-server.jar` 全部存在。
  3. 在 `CoreManager.start()` 中（尤其 `app.isPackaged` 模式下）检查 `scrcpyJar` 是否存在，缺失时给出明确的诊断错误而非静默不传 `--scrcpy-jar`。

---

## Medium 级别缺陷

### [R1DM-011] `decodeDownlinkFrame` 对 `FRAME_SESSION_STATS` 和 `FRAME_SESSION_ALERT` 执行未捕获的 `JSON.parse`，恶意或截断帧将直接中断渲染进程消息处理
- **位置**：`desktop/src/shared/protocol.ts:141-151`
- **触发场景**：服务端发送空载荷（`byteLength === 2`）或损坏/不完整 JSON 字节流。
- **根因**：其他所有帧类型（`0x01`~`0x04`、`0x07`）在长度不足时均安全返回 `null`，唯独 `FRAME_SESSION_STATS` 和 `FRAME_SESSION_ALERT` 直接 `JSON.parse(jsonStr)` 而无 `try/catch` 保护，异常会冒泡到 `ws.onmessage` 未捕获。
- **修复方案**：用 `try { ... } catch { return null }` 包裹两处 `JSON.parse`，并在 `buffer.byteLength <= 2` 时直接返回 `null`。

---

### [R1DM-012] `CoreClient.requestJSON` 假设所有非 2xx 响应体均为 JSON，且 `captureScreenshot` 缺少超时控制
- **位置**：`desktop/src/main/core-client.ts:121-143`, `desktop/src/main/core-client.ts:226-246`
- **触发场景**：
  1. Go Core 返回纯文本 404/405/500（如路由不匹配时 `http.ServeMux` 默认返回 `text/plain` 的 `404 page not found`）或连接中途断开。
  2. 设备卡死导致 `adb exec:screencap -p` 挂起，`captureScreenshot` 的 `fetch` 无 `AbortController` 超时控制，IPC Promise 永久悬空。
- **根因**：
  - `requestJSON` 第 130 行无条件执行 `await res.json()`，遇到非 JSON 响应体时抛出原始 `SyntaxError` 而非结构化 `CoreAPIError`。
  - `captureScreenshot` 第 230 行未传入 `signal: ctrl.signal` 超时中止机制（`requestJSON` 有 15s 超时，而 `captureScreenshot` 完全没有）。
- **修复方案**：
  - `requestJSON` 先读取 `res.text()` 再安全 `try/catch` 解析 JSON，非 JSON 时抛出带 `res.status` 的 `CoreAPIError`；
  - `captureScreenshot` 增加 `AbortController`（如 15s 超时）并在 `finally` 中 `clearTimeout`。

---

### [R1DM-013] `CoreManager.start()` 握手超时时未杀掉挂起的子进程，也未清理 `stdout` 缓冲区/监听器，可能导致僵尸 `phonemirror-core` 进程泄漏
- **位置**：`desktop/src/main/core-manager.ts:87-143`, `desktop/src/main/core-manager.ts:169-175`
- **触发场景**：`phonemirror-core` 启动后 10s 内未输出 `ready` JSON 行（例如端口/ADB 启动阻塞或损坏二进制），`start()` 的 Promise 以 timeout 拒绝；或 `scheduleRestart` 的 `setTimeout` 尚未触发时调用了 `stop()`。
- **根因**：
  1. 第 104-106 行超时分支仅 `reject(...)`，既没有设置 `settled = true`、没有 `rl.close()`，也**没有**终止已经 `spawn` 的 `child` 进程，且 `this.proc` 仍指向该挂起进程。
  2. `scheduleRestart`（第 169 行）未保存 `setTimeout` 句柄，若在延迟期间反复重启/停止，无法取消定时器；`coreManager.start()` 也没有防止并发重入的保护。
  3. 握手成功后（第 115 行）调用 `rl.close()` 关闭了 readline，但 `child.stdout` 仍处于 `pipe` 模式；若 Go Core 未来意外向 stdout 写数据，无人消费可能导致写端阻塞（虽目前日志走 stderr，仍建议 `child.stdout.resume()` 排空）。
- **修复方案**：
  - 在握手 timeout 回调中置 `settled = true`、`rl.close()`、调用 `child.kill('SIGTERM')` 并清理 `this.proc`；
  - 在类上保存 `restartTimer: NodeJS.Timeout | null`，在 `stop()` 中 `clearTimeout(this.restartTimer)`；
  - 握手成功后调用 `child.stdout?.resume()` 避免 stdout 管道写满阻塞。

---

### [R1DM-014] `screenshot.ts` 同秒内连续截屏会发生文件覆盖，且未校验 `nativeImage.createFromBuffer` 是否解码失败
- **位置**：`desktop/src/main/screenshot.ts:11-14`, `desktop/src/main/screenshot.ts:33-45`
- **触发场景**：用户 1 秒内连按两次截屏快捷键（`Cmd/Ctrl+Shift+S`），或 Go Core 返回了损坏/空字节的 PNG 数据。
- **根因**：
  1. `formatTimestamp` 精度只到秒（`YYYYMMDD_HHmmss`），`fs.writeFileSync(savedPath, pngBuffer)` 直接覆写同名文件，且未做原子写入。
  2. `nativeImage.createFromBuffer(pngBuffer)` 在缓冲为空或损坏时会返回空图像（`img.isEmpty() === true`），代码未检查就直接 `clipboard.writeImage(img)` 并返回 `copiedToClipboard: true`，向用户谎报截屏成功（同时会清空用户剪贴板）。
- **修复方案**：
  1. 检查 `if (pngBuffer.length === 0)` 或 `if (img.isEmpty())` 时抛出明确错误，绝不写入空图到剪贴板或磁盘。
  2. 文件名追加毫秒或碰撞后缀（如 `_01`、`_02` 或使用 `wx` 独占标志重试），避免同秒覆盖已有截图。

---

### [R1DM-015] `ConfigStore.saveAtomic` 在 Windows 上使用 `fs.renameSync` 覆盖目标文件可能因杀软/文件锁抛出 `EPERM`/`EACCES`，且失败时会残留 `.tmp` 垃圾文件
- **位置**：`desktop/src/main/config-store.ts:141-146`
- **触发场景**：Windows 11 上频繁触发配置写入（如拖拽音量滑块、移动镜像窗口），同时 Windows Defender 或备份软件短暂扫描 `config.json`。
- **根因**：
  - `saveAtomic()` 生成 `${this.filePath}.tmp.${process.pid}.${Date.now()}`：
    1. 若同一毫秒内两次调用 `updateDevicePref`（例如 `ipc-handlers.ts:86-98` 中 `mirror:patch` 同时传了 `clipboardSync` + `screenOff` + `stayAwake` + `inputMode`，会连续同步调用多达 4 次 `updateDevicePref` → 4 次 `saveAtomic`！），在同一毫秒内会生成**完全相同的临时文件名**。
    2. Windows 上 `fs.renameSync` 在目标文件被短暂占用时会抛出 `EPERM`/`EBUSY`，而代码无重试也无 `try/finally` 清理临时文件，导致磁盘残留 `.tmp.*` 文件且 IPC 抛出未处理异常。
- **修复方案**：
  1. `ipc-handlers.ts:86-98` 合并为单次 `configStore.updateDevicePref(deviceKey, devicePatch)` 调用，消除同一次 patch 触发 4 次磁盘写入。
  2. `saveAtomic` 使用自增序号或 `crypto.randomBytes(4).toString('hex')` 保证临时文件唯一；失败时清理临时文件；在 Windows `EPERM`/`EBUSY` 场景下提供短暂重试或回退策略。

---

### [R1DM-016] `WindowManager.openMirrorWindow` 与 `ipc-handlers.ts` 存在同一设备并发打开竞态及窗口复用时配置未同步问题
- **位置**：`desktop/src/main/index.ts:48-87`, `desktop/src/main/window-manager.ts:148-153`
- **触发场景**：
  1. 用户快速双击设备卡片“镜像”按钮，或插入设备触发 `autoOpenOnSingleDevice` 的同时用户点击了托盘/Dashboard 的“镜像”。
  2. 设备已有一个打开的镜像窗，用户在 Dashboard 修改了设备画质预设/别名后再次点击“镜像”：Go Core `handleCreateSession`（`http.go:364-382`）直接复用已有会话并返回原 `sessionId`，而 `openMirrorWindow`（第 148-153 行）直接 `show()` + `focus()`，但 `openMirrorForDevice`（第 83 行）可能会拿本地 `pref.clipboardSync` 覆写 `clipboardBridge` 状态（而此时用户可能在工具栏里临时改过状态）。
- **根因**：`openMirrorForDevice` 没有按 `serial` 做 in-flight 去重锁（`openingSerials: Map<string, Promise<{ sessionId: string }>>`）；如果两个请求同时到达 Go Core `handleCreateSession`，因为 `http.go:365-382` 释放了读锁才执行 `sess.Start(...)` 再加写锁，并发请求甚至可能在 Go Core 中同时启动两个 `scrcpy-server` 实例！
- **修复方案**：
  在 `openMirrorForDevice` 中按 `serial` 维护一个 `inFlightOpens = new Map<string, Promise<{ sessionId: string }>>()` 并发合并表，并在已存在窗口时优先直接聚焦现有窗口，避免重复调用 `createSession`。

---

## Low 级别缺陷

### [R1DM-017] `shared/keymap.ts` 对右修饰键与小键盘数字键映射不完整，且 `AMETA_*_LEFT_ON` 忽略了左右修饰键区分
- **位置**：`desktop/src/shared/keymap.ts:3-10`, `desktop/src/shared/keymap.ts:12-97`, `desktop/src/shared/keymap.ts:143-146`
- **触发场景**：用户使用外接全尺寸键盘输入小键盘数字/运算符（`Numpad0`-`Numpad9`、`NumpadAdd`/`Subtract`/`Multiply`/`Divide`/`Decimal`），或在 Android 远程终端/IDE 中使用区分左右 Alt/Shift 的快捷键。
- **根因**：`ANDROID_KEY_CODE_MAP` 与 `DOM_CODE_TO_HID_USAGE` 仅包含 `NumpadEnter`，缺少 `Numpad0`-`Numpad9` 及运算符映射，导致全尺寸键盘小键盘完全无响应。
- **修复方案**：补充 `Numpad0`~`Numpad9` 及小键盘加减乘除小数点到 `ANDROID_KEY_CODE_MAP`（Android KeyEvent 144–158）与 `DOM_CODE_TO_HID_USAGE`（HID 0x54–0x63）。

---

### [R1DM-018] `shared/types.ts` 中 `CreateSessionRequest` 缺少 Go Core 支持的 `displayId`/`newDisplaySpec` 预留字段，且 `ControlEvent.type` / `SessionAlertPayload.code` 未与 Go Core 告警码强类型对齐
- **位置**：`desktop/src/shared/types.ts:56-68`, `desktop/src/shared/types.ts:117-136`, `desktop/src/shared/types.ts:203-207`
- **触发场景**：前后端契约演进与类型检查。
- **根因**：
  - `core/internal/scrcpy/session.go:69-83` 定义了 `displayId` 和 `newDisplaySpec`（与 `detailed-design.md:268` 对应），`desktop/src/shared/types.ts` 的 `SessionConfigRequest` 未声明这两个可选字段；
  - `SessionAlertPayload.code` 仅为宽泛 `string`，缺少与 `core/internal/errs/codes.go`（`WARN_INPUT_PERMISSION_DENIED`、`WARN_AUDIO_UNAVAILABLE`、`WARN_VIDEO_FALLBACK_H264` 等）对齐的联合类型常量。
- **修复方案**：补充可选字段 `displayId?: number; newDisplaySpec?: string` 以及共享错误码/告警码类型定义。

---

### [R1DM-019] `window-manager.ts` 镜像窗 `persistBounds` 硬编码标题栏高度 `28` 而未引用常量 `MIRROR_TITLEBAR_HEIGHT`，且未持久化窗口 `alwaysOnTop` 以外的副屏断线边界保护
- **位置**：`desktop/src/main/window-manager.ts:250`, `desktop/src/main/window-manager.ts:124-129`
- **触发场景**：若后续调整 `MIRROR_TITLEBAR_HEIGHT` 常量，第 250 行 `b.height - 28` 将与 `window-geometry.ts` 失步导致窗口每次重开高度漂移。同时 `window-manager.ts:97-100` 主控台默认尺寸为 `900×640`（最小 `740×520`），略微偏离详细设计文档（`880×620`、最小 `720×520`，无功能缺陷但建议保持文档或代码一致）。
- **修复方案**：将第 250 行的硬编码 `28` 替换为导入的 `MIRROR_TITLEBAR_HEIGHT` 常量。

---

## 正向核对记录（已确认一致的契约与实现）

1. **二进制数据面帧协议（`shared/protocol.ts` ↔ `core/internal/scrcpy/session.go`）**：
   - 下行 7 种 opcode（`0x01`~`0x07`）与上行 7 种 opcode（`0x10`~`0x16`）、所有字段字节偏移、大端序、Action 子码 `1..10`、UHID 10 字节报告布局逐字节完全一致。
2. **HTTP REST API 路径、方法与 JSON 字段名（`core-client.ts` ↔ `core/internal/server/http.go` & `types.go`）**：
   - 全部 19 个 REST 端点路径、HTTP 方法、请求/响应字段名及 `Authorization: Bearer <token>` 鉴权方式完全一致；`/ws/control?token=` 与 `/ws/session/{id}/stream?token=` 查询参数鉴权及 `Origin` 校验均匹配。
3. **Go Core 启动参数与环境变量（`core-manager.ts` ↔ `core/cmd/phonemirror-core/main.go`）**：
   - `PHONEMIRROR_AUTH_TOKEN`（64 位 hex）、`--listen=127.0.0.1:0`、`--scrcpy-version=3.1`、`--bundled-adb`、`--custom-adb`、`--scrcpy-jar` 以及 stdout 单行 JSON ready 握手结构完全一致。
4. **Electron 33 拖放文件路径 API（`preload/index.ts:100`）**：
   - 正确使用了 Electron 32+ 标准的 `webUtils.getPathForFile(file)`，未依赖已移除的 `File.path`。
5. **单设备自动弹出冷却期与断线保留窗口**：
   - `WindowManager.canAutoOpenForSerial` 实现了 5 秒手动关闭冷却期和“当前无镜像窗”守卫；`MirrorWindow` 断线时仅叠层提示不关闭/不移动窗口，符合设计要求。
