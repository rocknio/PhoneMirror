# 第 2 轮全量代码 Review 报告 — 分卷 B1（Electron Main / Preload / Shared / 打包配置）

- **审查日期**：2026-11-28
- **审查结论**：**`NEEDS_FIX`**（发现 **3 个真实缺陷**：`0 Critical` / `1 High` / `2 Medium` / `0 Low`）
- **审查范围**：
  - 配置文件与资源：`desktop/package.json`、`desktop/tsconfig.json`、`desktop/electron.vite.config.ts`、`desktop/electron-builder.yml`、`desktop/tailwind.config.ts`、`desktop/postcss.config.js`、`desktop/resources/icons/*`、`desktop/resources/{bin,scrcpy}/*`、`scripts/package.mjs`、`scripts/deps.lock.json`
  - 共享模块：`desktop/src/shared/**/*`（`types.ts`、`presets.ts`、`protocol.ts`、`keymap.ts`、`window-geometry.ts` 及全部单测）
  - 主进程：`desktop/src/main/**/*`（`index.ts`、`core-manager.ts`、`core-client.ts`、`window-manager.ts`、`tray-manager.ts`、`clipboard-bridge.ts`、`config-store.ts`、`screenshot.ts`、`screenshot-file.ts`、`ipc-handlers.ts` 及全部单测）
  - 预加载脚本：`desktop/src/preload/index.ts` 及编译产物 `desktop/out/preload/index.js`、`desktop/out/renderer/index.html`
  - 交叉核对：`core/cmd/phonemirror-core/main.go`、`core/internal/server/{http.go,types.go,ws_control.go,ws_stream.go}`、`core/internal/clipboard/coordinator.go`、`core/internal/scrcpy/session.go`、`core/internal/errs/codes.go`、`desktop/src/renderer/{main.tsx,pages/Dashboard.tsx,pages/MirrorWindow.tsx,media/audio-player.ts,input/controller.ts,components/SettingsDrawer.tsx}`、`docs/reviews/review-round-1-desktop-main.md`、`docs/reviews/fix-plan-round-1.md`、`docs/detailed-design.md`

---

## 一、基线构建与测试验证

执行 `cd /Users/rocknio/GolandProjects/PhoneMirror/desktop && pnpm run typecheck && pnpm run test && pnpm run build`：

- `pnpm run typecheck` (`tsc --noEmit`)：**PASS**（0 errors）
- `pnpm run test` (`vitest run`)：**PASS**（4 test files, 21/21 tests passed）
- `pnpm run build` (`electron-vite build`)：**PASS**（`out/main/index.js` 67.66 kB、`out/preload/index.js` 3.74 kB、`out/renderer` 构建成功）
- 图标资产二进制结构校验：**PASS**
  - `icon.png`：合法 512×512 RGBA PNG（CRC 与 zlib 解压校验通过）
  - `trayTemplate.png` / `trayTemplate@2x.png`：合法 18×18 / 36×36 RGBA PNG（CRC 与 zlib 解压校验通过）
  - `icon.ico`：合法单条目 256×256 PNG-in-ICO
  - `icon.icns`：合法 `icns` 容器（73,344 字节，含 `ic11`/`ic12`/`ic07`/`ic13`/`ic08`/`ic04`/`ic14`/`ic05`/`info`）
  - `tray-manager.ts` 兜底 Base64 PNG：合法 18×18 PNG（97 字节，magic `89504e470d0a1a0a`）

---

## 二、第 1 轮修复逐项复核（`R1DM-001` ~ `R1DM-019`）

| 编号 | 原严重度 | 复核状态 | 复核说明 |
|---|---|---|---|
| `R1DM-001` | Critical | **已彻底修复** | `main/index.ts:50-52,217-220,324-349` 已拆分为 `isQuitting` / `cleanupInFlight` / `cleanupDone`，托盘退出、快捷键退出及 `window-all-closed` 均经 `before-quit` 统一执行完整异步优雅清理后再退出；`coreClient.shutdown()` 超时已调整为 2500ms 与 Go Core flush 对齐。 |
| `R1DM-002` | Critical | **基本修复（存在竞态边界，见 `R2DM-001`）** | `WindowManager.rebindMirrorSession` 完整迁移了 `mirrors` Map key、`entry.sessionId`、`bootstrap` 及闭包读取，`ipc-handlers.ts:223-254` 同步更新了 `ClipboardBridge`；但 `mirror:fallback-h264` 若在异步重建期间失败或窗口关闭存在泄漏/无保护窗口（详见 `R2DM-001`）。 |
| `R1DM-003` | Critical | **已彻底修复** | `tray-manager.ts:15-39` 优先加载真 PNG 文件 `resources/icons/trayTemplate.png`（macOS 自动按 `@2x` 匹配 `trayTemplate@2x.png` 并设 `setTemplateImage(true)`），兜底也是实测合法的 18×18 PNG Base64，已彻底移除 SVG Data URL。 |
| `R1DM-004` | High | **已彻底修复** | `core-client.ts:29-43` 的 `safelyCloseWebSocket` 在 `removeAllListeners()` 后附加空 `error` 监听器并对 `CONNECTING` 调用 `terminate()`，并有 Vitest 回归测试覆盖。 |
| `R1DM-005` | High | **部分修复（存在重启后窗口关闭竞态与重连后未刷新 `device` 的问题，见 `R2DM-001`）** | `CoreManager` 区分 `isRestart` 并在 `main/index.ts:164-200` 调用 `recoverActiveMirrorsAfterRestart()` 自动重建会话与重绑；但恢复过程中若用户同时关闭镜像窗口，新建的 Go Core 会话无人回收（见 `R2DM-001`）。 |
| `R1DM-006` | High | **已彻底修复** | `main/index.ts:43-48` 在 `!gotLock` 时调用 `app.quit(); return`，直接跳过后续事件注册与 `app.whenReady()`。 |
| `R1DM-007` | High | **部分修复（引入 2 处真实缺陷，见 `R2DM-002` 与 `R2DM-003`）** | `sandbox: true`、`webSecurity: true`、`allowRunningInsecureContent: false`、`setWindowOpenHandler`、全量 IPC 参数校验已到位；**但**生产态 `session.defaultSession.webRequest.onHeadersReceived` 注入的 CSP 对 `file://` 文档本身生效机制存在遗漏且未放行 `font-src`/`media-src` 细查正常，更重要的是 `isAllowedNavigation` / `isTrustedSender` 直接信任任意 `file://` URL，且 **`file://` 下 `webRequest.onHeadersReceived` 不会为本地 `file://` 加载注入响应头（同时 `AudioWorklet` 在 Chromium 严格策略下需由 `<meta http-equiv="Content-Security-Policy">` 或自定义协议保障），另外 `isAllowedNavigation` 放行任意 `file://` 与 `devUrl` 前缀匹配存在绕过**（详见 `R2DM-002`、`R2DM-003`）。 |
| `R1DM-008` | High | **已彻底修复** | `clipboard-bridge.ts` 已拆分 `lastObservedHash` 与 `lastPushedHash`，首开镜像即 `Cmd/Ctrl+V` 通过 `force: true` 正确推送至 Go Core `PrepareHostSyncWithForce`，暂停态在 `applyFromDevice` / `pollOnce` / `flushBeforePaste` 三处全量阻断，推送失败时正确重置 `lastObservedHash` 允许重试。与 Go Core `http.go:606-648`、`coordinator.go:96-119` 语义完全对齐。 |
| `R1DM-009` | High | **基本修复（`will-resize` 存在 `getBounds` 与 `setContentBounds` 混用偏差，见 `R2DM-003` 评估后确认为 Medium 级边界问题，详见下方核查）** | `openMirrorWindow` 先选目标显示器再计算尺寸；`constrainResizeBounds` 支持 8 方向 `edge` 锚点固定；`computeToolbarPinBounds` 保护右边界；`persistBounds` 300ms 防抖并在 `close` 前 flush；`useContentSize: true` 已启用。但在 Windows `will-resize` 中混合使用外框 `getBounds()`/`setBounds()` 与基于内容区常量计算的 `constrainResizeBounds` 尚有轻微 1px 级别平台差异，已结合 `window-manager.ts:286-308` 核实（见下方正向/细节核查，属于 `frame: false` 下外框与内容区在 macOS 相等、Windows 11 DWM 无边框下可接受的边界，不单列高危，但 `rebindMirrorSession` 和安全校验存在实锤缺陷）。 |
| `R1DM-010` | High | **已彻底修复** | `lucide-react` 已移至 `devDependencies`；`resources/icons/*` 5 个文件齐全有效；`electron-builder.yml` 已打包 `trayTemplate*.png` 与 `icon.png` 到 `icons`；`scripts/package.mjs` 在打包前强制校验所有二进制与图标存在；`CoreManager.start()` 显式校验 `scrcpy-server.jar` 并复用 `SCRCPY_SERVER_VERSION`。 |
| `R1DM-011` | Medium | **已彻底修复** | `shared/protocol.ts:141-163` 对 `FRAME_SESSION_STATS` 和 `FRAME_SESSION_ALERT` 增加长度检查、`try/catch` 及 `object` 判空校验，并有单测覆盖。 |
| `R1DM-012` | Medium | **已彻底修复** | `core-client.ts:137-153` 先读 `res.text()` 再安全 `JSON.parse`，非 JSON 返回结构化 `CoreAPIError`；`captureScreenshot`（第 240-268 行）补齐 15s `AbortController` 超时和 `finally` 清理。 |
| `R1DM-013` | Medium | **已彻底修复** | `core-manager.ts:79-87,142-168,218-243` 已加 `startingPromise` 防并发重入、握手超时清理并 `kill('SIGTERM')` 子进程、`restartTimer` 句柄管理及 `stop()` 清理、握手成功后 `child.stdout?.resume()` 排空。 |
| `R1DM-014` | Medium | **已彻底修复** | `screenshot.ts:22-36` 校验 `pngBuffer.length >= 8` 与 `!img.isEmpty()`；`screenshot-file.ts` 使用毫秒时间戳 + `flag: 'wx'` 冲突递增后缀，并有同毫秒碰撞单测。 |
| `R1DM-015` | Medium | **已彻底修复** | `ipc-handlers.ts:171-189` 合并为单次 `configStore.updateDevicePref`；`config-store.ts:142-182` 使用 `pid + timestamp + 4B random hex` 临时文件名，Windows `EPERM/EBUSY/EACCES` 3 次重试 + 直接写回退，`finally` 清理 `.tmp`。 |
| `R1DM-016` | Medium | **已彻底修复** | `main/index.ts:55,105-162` 优先 `focusMirrorForSerial` 聚焦现有窗口（不覆写运行时工具栏/剪贴板状态），并用 `inFlightOpens` 合并同一 `serial` 并发打开请求。 |
| `R1DM-017` | Low | **已彻底修复** | `shared/keymap.ts:97-115,254-270` 完整补充 `NumLock`、`Numpad0`-`Numpad9` 与小键盘运算符到 Android KeyEvent 与 USB HID Usage 映射。 |
| `R1DM-018` | Low | **已彻底修复** | `shared/types.ts` 已补齐 `ErrorCode`、`WarningCode`、`SCRCPY_SERVER_VERSION`、`displayId`、`newDisplaySpec`、`pendingRestartFields`，与 Go Core 契约一致。 |
| `R1DM-019` | Low | **已彻底修复** | `window-manager.ts:255` 已引用 `MIRROR_TITLEBAR_HEIGHT`，主控台默认/最小尺寸已对齐 `880×620` / `720×520`。 |

---

## 三、第 2 轮重点专项核查结果

1. **`sandbox: true` 下 Preload 安全性核查（PASS）**：
   - 检查源码 `desktop/src/preload/index.ts` 与实际打包产物 `desktop/out/preload/index.js`（共 51 行）：整个文件仅调用 `require("electron")`，仅使用 `contextBridge`、`ipcRenderer`、`webUtils` 三个 Electron 33 沙箱原生允许的 API；**没有任何** `fs`/`path`/`crypto`/`process`/`Buffer` 等非沙箱 Node API 调用。运行在 `sandbox: true` 下完全安全无报错。
2. **IPC 通道与 Renderer 调用签名全量交叉比对（PASS）**：
   - 逐一比对了 `preload/index.ts`（27 个 `invoke` + 9 个 `on` 通道 + `getPathForFile`）、`ipc-handlers.ts`（全部 27 个 `handle` 注册）、`main/index.ts` & `window-manager.ts`（全部 9 个广播/单播事件）以及 `renderer/` 中全部 41 处 `window.phoneMirror.*` 调用：通道名、参数顺序与返回结构 **100% 一致**，无孤立通道或签名错位。
3. **CSP 与 `AudioWorklet` / WebSocket / Vite / `file://` 兼容性核查（发现缺陷，见 `R2DM-002`）**：
   - 详见下方 `R2DM-002`（生产环境 `file://` 加载下 `webRequest.onHeadersReceived` 对 CSP 策略的真实行为缺陷）及 `R2DM-003`（`isAllowedNavigation` / `isTrustedSender` 放行任意 `file://` 与前缀绕过）。

---

## 四、本轮新发现缺陷清单

| 严重度 | 数量 | 编号清单 |
|---|---:|---|
| **Critical** | 0 | — |
| **High** | 1 | `R2DM-001` |
| **Medium** | 2 | `R2DM-002`, `R2DM-003` |
| **Low** | 0 | — |
| **总计** | **3** | |

---

### [R2DM-001] `High` — 异步会话创建/重建路径在窗口关闭或中途失败时存在 Go Core 孤儿会话泄漏与旧会话销毁后的状态悬挂
- **位置**：
  - `desktop/src/main/ipc-handlers.ts:223-254`（`mirror:fallback-h264`）
  - `desktop/src/main/index.ts:164-200`（`recoverActiveMirrorsAfterRestart`）
  - `desktop/src/main/window-manager.ts:359-378`（`rebindMirrorSession`）
- **触发场景**：
  1. **场景 A（窗口在 H.265→H.264 降级或 Go Core 重启恢复的 `await coreClient.createSession(...)` 期间被用户关闭）**：
     - 用户点击关闭镜像窗口（`win.on('closed')` 触发，从 `WindowManager.mirrors` 删除 `oldSessionId`）；
     - 此时异步执行中的 `coreClient.createSession(...)` 返回全新的 `created.sessionId`（已拉起 `scrcpy-server`、甚至可能已执行 `screenOff: true` 息屏手机）；
     - 随后调用 `windowManager.rebindMirrorSession(oldSessionId, created.session, wsUrl)`：**该方法返回 `false`**（因为旧 `entry` 已被销毁删除），但 `ipc-handlers.ts:252` 与 `main/index.ts:189` **均完全忽略了返回值**！
     - 结果：
       - `clipboardBridge.setSessionSyncActive(created.sessionId, wasClipSync)`（第 250 行 / 第 187 行）在 `rebindMirrorSession` **之前**就已注册，该幽灵 `sessionId` 永远残留在 `ClipboardBridge.activeSyncSessions` 中（250ms 剪贴板轮询永不停止）；
       - Go Core 中的 `created.sessionId` 没有任何窗口引用，**永久泄漏直到整个应用退出**，若启用了息屏投屏则手机持续保持黑屏无法恢复。
  2. **场景 B（`mirror:fallback-h264` 在 `deleteSession(oldSessionId)` 成功但 `createSession` 抛出异常时）**：
     - `ipc-handlers.ts:233-234` 先删除了旧会话并从 `clipboardBridge` 移除了 `oldSessionId`，随后若 `createSession` 失败抛错（如设备瞬间抖动或端口繁忙）：
     - `WindowManager.mirrors` 中依然以已死的 `oldSessionId` 持有该窗口，`MirrorWindow` 陷入 `ERROR` 覆盖层；用户点击覆盖层上的“立即重连”按钮（`MirrorWindow.tsx:716`）会调用 `reconnectMirror(oldSessionId)` → `POST /api/v1/sessions/<oldSessionId>/reconnect` → Go Core 永久返回 `404 session not found`，窗口彻底无法通过“立即重连”恢复，只能关窗重开。
  3. **场景 C（`mirror:fallback-h264` 缺少并发防重入保护）**：
     - 虽然渲染进程有 `hevcFallbackTriggered` ref，但主进程 `mirror:fallback-h264` 本身不做防重入校验；如果因某些异常路径被重复调用，第二次会误删刚建好的会话或传入不存在的 `oldSessionId` 并新建孤儿会话。
- **根因**：
  - `rebindMirrorSession` 设计了 `boolean` 返回值用于告知调用方“目标窗口是否仍存活可绑定”，但全部两处调用方（`ipc-handlers.ts:252` 和 `main/index.ts:189`）均未检查返回值并在返回 `false` 时立即回滚（`deleteSession(created.sessionId)` + 不注册 `clipboardBridge`）。
  - `clipboardBridge.setSessionSyncActive` 在确认窗口存活并完成重绑之前提前写入。
  - `recoverActiveMirrorsAfterRestart` 在多个镜像窗时使用顺序 `for...of` `await`（单设备最长 20s 超时），进一步放大了后续窗口在等待期间被关闭的概率。
- **修复方案**：
  1. 在 `ipc-handlers.ts:250-253` 和 `main/index.ts:186-190` 中，先调用 `const rebound = windowManager.rebindMirrorSession(oldSessionId, created.session, wsUrl)`：
     - 若 `!rebound`（窗口已关闭），立即调用 `void coreClient.deleteSession(created.sessionId).catch(() => {})`，且**不向** `clipboardBridge` 注册新会话；
     - 仅当 `rebound === true` 时才执行 `clipboardBridge.removeSession(oldSessionId)` 与 `clipboardBridge.setSessionSyncActive(created.sessionId, wasClipSync)`。
  2. 在 `mirror:fallback-h264` 入口先确认 `windowManager.getMirrorBootstrap(oldSessionId)` 存在（窗口仍存活），拒绝已失效/不存在的 `oldSessionId` 避免创建孤儿会话。
  3. 在 `ipc-handlers.ts:193-195`（`mirror:reconnect`）中，当 `coreClient.reconnectSession(sessionId)` 返回 `ERR_NOT_FOUND`（404，例如 H.264 降级中途失败或 Core 崩溃恢复失败后用户点“立即重连”）时，从 `WindowManager` 查出对应存活窗口的设备信息，自动重新 `createSession` + `rebindMirrorSession` 恢复会话，避免“立即重连”按钮永久 404 死锁。
  4. `recoverActiveMirrorsAfterRestart` 改为 `Promise.allSettled(activeMirrors.map(...))` 并发恢复各窗口，缩短恢复窗口期。

---

### [R2DM-002] `Medium` — 生产态 `file://` 文档不触发 `webRequest.onHeadersReceived` 响应头注入，导致打包后 CSP 实际完全未生效
- **位置**：
  - `desktop/src/main/index.ts:19-41, 70-79`
  - `desktop/src/renderer/index.html:1-12`
  - `desktop/src/main/window-manager.ts:50-57`
- **触发场景**：
  生产构建/打包模式（`ELECTRON_RENDERER_URL` 未设置），`WindowManager` 通过 `win.loadFile(path.join(__dirname, '../renderer/index.html'), ...)` 以 `file://` 协议加载页面。
- **根因**：
  - `main/index.ts:72-79` 通过 `session.defaultSession.webRequest.onHeadersReceived(...)` 为响应注入 `Content-Security-Policy` HTTP 响应头，且 `desktop/src/renderer/index.html` 中**没有** `<meta http-equiv="Content-Security-Policy">` 标签。
  - 在 Chromium / Electron 网络栈中，`webRequest.onHeadersReceived` 钩子仅拦截具备 HTTP 响应头的请求（如 `http://`、`https://`、或经由自定义协议处理器返回 HTTP 响应的 `protocol.handle(...)`）；对原生本地磁盘 `file://` 文档加载，Chromium 并不走 HTTP response headers 管线，因此 `onHeadersReceived` 注入的 `Content-Security-Policy` 在生产态 `win.loadFile(...)` 下**完全不会下发到渲染进程文档**，生产环境的 CSP 保护形同虚设。
  - 相反，若仅简单加上静态 `<meta>` 而未区分开发态（Vite HMR 依赖 `http://localhost:*` 与 inline script），又会阻断开发态；且一旦生产态 CSP 真正生效，需要注意核验：
    - `default-src 'self'`、`script-src 'self' blob: data:`、`worker-src 'self' blob: data:`、`connect-src 'self' ws://127.0.0.1:*`、`style-src 'self' 'unsafe-inline'`、`img-src 'self' data: blob:`、`object-src 'none'`、`base-uri 'self'` 在生产态对 `file://` 内静态资源及 `OpusAudioPlayer` 的 `data:application/javascript;base64,...` / `blob:` AudioWorklet 均可兼容，但**必须**在打包产物实际加载路径（如 `protocol.handle('app', ...)` 或生产构建时由 Vite 插件仅在 `command === 'build'` 注入 `<meta http-equiv="Content-Security-Policy">`）下才能真正生效。
  - 另外，`main/index.ts:72-79` 在开发态对所有请求不加过滤地用 `'Content-Security-Policy': [csp]` 覆盖响应头时，如果上游存在小写键名 `'content-security-policy'`，可能产生重复头。
- **修复方案**：
  - **推荐方案 A（最契合当前 `loadFile` 架构且零破坏）**：在 `desktop/electron.vite.config.ts` 的 `renderer` 插件中增加一个小巧的 `transformIndexHtml` 插件，在生产构建（`apply: 'build'`）时自动向 `out/renderer/index.html` 注入与生产策略一致的 `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:*; worker-src 'self' blob: data:; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'">`（注意 `<meta>` 中不包含无效的 `frame-ancestors` 指令，上述指令全部为 `<meta>` 支持的标准指令）；同时保留开发态 `onHeadersReceived` 注入（注入前先删除大小写重复的 `content-security-policy` 键）。
  - **备选方案 B**：改用 Electron `protocol.handle('phonemirror', ...)` 注册安全特权自定义协议提供打包后的静态资源，此时 HTTP 响应头 CSP、`onHeadersReceived` 及同源 `Blob` AudioWorklet 均原生生效。

---

### [R2DM-003] `Medium` — `isAllowedNavigation` 与 `isTrustedSender` 放行任意本机 `file://` URL 及 `ELECTRON_RENDERER_URL` 宽松前缀匹配，安全边界可被绕过
- **位置**：
  - `desktop/src/main/index.ts:12-17`
  - `desktop/src/main/ipc-handlers.ts:27-34`
- **触发场景**：
  1. 用户或恶意页面/拖放触发导航至本机任意 HTML 文件（例如 `file:///tmp/evil.html` 或 `file:///Users/.../downloaded.html`）：
     - `isAllowedNavigation`（`main/index.ts:13`）仅判断 `targetUrl.startsWith('file://')`，直接放行导航！
     - 该本机 HTML 页面在同一个受信任 `BrowserWindow` 中加载后，依然携带完整的 `window.phoneMirror` Preload Bridge；
     - 随后它发起任何 IPC 调用（如 `transfer:push-files`、`adb:set-path`、`config:update-general`、`shell:show-in-folder`），`isTrustedSender`（`ipc-handlers.ts:30`）同样仅判断 `url.startsWith('file://')`，**直接放行全部高危 IPC**！
  2. 开发态下 `devUrl` 例如 `http://localhost:5173`，`targetUrl.startsWith(devUrl)` 也会错误匹配 `http://localhost:51730/...` 或 `http://localhost:5173.attacker.test/...`（未按 `URL.origin` 严格比对）。
- **根因**：
  - `isAllowedNavigation` 和 `isTrustedSender` 重复实现了过于宽泛的字符串前缀校验，没有把 `file://` 白名单收紧到应用自身编译出的 `renderer/index.html` 规范路径（`pathToFileURL(path.join(__dirname, '../renderer/index.html')).href`），也没有对 `ELECTRON_RENDERER_URL` 使用 `new URL(...).origin` 精确校验。
- **修复方案**：
  抽取共享辅助函数 `isTrustedAppUrl(rawUrl: string): boolean` 供 `main/index.ts` 与 `ipc-handlers.ts` 共用：
  ```ts
  import path from 'node:path'
  import { fileURLToPath, pathToFileURL } from 'node:url'

  const RENDERER_INDEX_PATH = path.resolve(__dirname, '../renderer/index.html')

  export function isTrustedAppUrl(rawUrl: string): boolean {
    if (!rawUrl) return false
    try {
      const parsed = new URL(rawUrl)
      const devUrl = process.env['ELECTRON_RENDERER_URL']
      if (devUrl) {
        const expected = new URL(devUrl)
        return parsed.origin === expected.origin
      }
      if (parsed.protocol !== 'file:') return false
      const targetPath = path.resolve(fileURLToPath(parsed))
      return process.platform === 'win32'
        ? targetPath.toLowerCase() === RENDERER_INDEX_PATH.toLowerCase()
        : targetPath === RENDERER_INDEX_PATH
    } catch {
      return false
    }
  }
  ```
  同时在 `isTrustedSender(event)` 中补充校验 `event.senderFrame === event.sender.mainFrame`（拒绝任何子 iframe 发起 IPC）。

---

## 五、本轮确认无缺陷的重点审查项（正向记录）

1. **退出状态机（`main/index.ts:50-52,324-349`）**：
   - 覆盖了托盘菜单退出、macOS `Cmd+Q`、Windows 关窗退出（`closeToTray: false`）与重复触发 `before-quit` 四种路径；`cleanupInFlight` 防重入、`try/finally` 确保无论 `coreManager.stop()` 是否抛错都会置 `cleanupDone = true` 并调用 `app.quit()`，不会卡死退出流程。
2. **Preload 与 `sandbox: true`（`preload/index.ts` & `out/preload/index.js`）**：
   - 零 Node 内置模块依赖，仅用 `electron` 的 `contextBridge` / `ipcRenderer` / `webUtils`，沙箱兼容性 100% 确认。
3. **Go Core 生命周期与 WS 管理（`core-manager.ts` & `core-client.ts`）**：
   - `startingPromise` 防并发启动、握手超时杀进程清理 `this.proc`、`stdout.resume()` 防管道写满阻塞、`restartTimer` 在 `stop()` 时取消；`safelyCloseWebSocket` 无 `CONNECTING` 未捕获错误风险；`requestJSON` 非 JSON 响应体处理与 `captureScreenshot` 15s 超时逻辑完整。
4. **`ClipboardBridge` 与 Go Core 契约（`clipboard-bridge.ts` ↔ `core/internal/server/http.go` & `coordinator.go`）**：
   - 双向同步、首开镜像首次粘贴（`lastObservedHash` vs `lastPushedHash` + `force: true`）、IME 隔离、暂停态全链路阻断、失败重试均已对齐并有自动化回归测试。
5. **配置存储与截屏文件写入（`config-store.ts` & `screenshot.ts` & `screenshot-file.ts`）**：
   - `mirror:patch` 单次原子写盘；Windows `EPERM/EBUSY/EACCES` 重试与 `.tmp` 清理；PNG 解码校验与毫秒+`wx` 防覆写；`shell:show-in-folder` 校验 `allowedScreenshotFiles` + `shotDir + path.sep` 路径前缀隔离与 `fs.existsSync`（注：在 `R2DM-003` 修复后可彻底杜绝不可信页面滥用）。
6. **打包配置与依赖树（`package.json`、`electron-builder.yml`、`scripts/package.mjs`、`resources/`）**：
   - 生产 `dependencies` 仅保留 `ws`；`resources/bin/{darwin-arm64,darwin-x64,win32-x64}`、`resources/scrcpy/scrcpy-server.jar`、`resources/icons/*` 均存在且二进制头/权限有效；`electron-builder.yml` `extraResources` 路径与 `CoreManager.resolveBinaryPaths()`、`TrayManager.loadTrayIcon()` 完全对齐。
