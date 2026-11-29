# 第 3 轮全量代码 Review 报告 — 分卷 B1（Electron Main / Preload / Shared / 打包配置）

- **审查日期**：2026-11-28
- **审查轮次**：第 3 轮全量复审（Sign-off Review）
- **审查结论**：**`PASS`**（**0 findings**：`0 Critical` / `0 High` / `0 Medium` / `0 Low`）
- **审查范围**：
  - 配置与资源：`desktop/package.json`、`desktop/tsconfig.json`、`desktop/electron.vite.config.ts`、`desktop/electron-builder.yml`、`desktop/tailwind.config.ts`、`desktop/postcss.config.js`、`desktop/resources/icons/*`、`desktop/out/renderer/index.html`、`desktop/out/preload/index.js`、`scripts/package.mjs`
  - 共享模块：`desktop/src/shared/**/*`（`types.ts`、`presets.ts`、`protocol.ts`、`keymap.ts`、`window-geometry.ts` 及全部单测）
  - 主进程：`desktop/src/main/**/*`（`index.ts`、`security.ts`、`ipc-handlers.ts`、`window-manager.ts`、`core-manager.ts`、`core-client.ts`、`clipboard-bridge.ts`、`config-store.ts`、`screenshot.ts`、`screenshot-file.ts`、`tray-manager.ts`、`main-core.test.ts`）
  - 预加载脚本：`desktop/src/preload/index.ts`
  - 交叉核对：`core/internal/server/{http.go,types.go,ws_control.go,ws_stream.go}`、`core/internal/errs/codes.go`、`core/internal/scrcpy/session.go`、`desktop/src/renderer/{main.tsx,pages/Dashboard.tsx,pages/MirrorWindow.tsx,media/audio-player.ts}`、`docs/reviews/review-round-2-desktop-main.md`、`docs/reviews/fix-plan-round-2.md`

---

## 一、构建与测试验证结果

执行命令：
```sh
cd /Users/rocknio/GolandProjects/PhoneMirror/desktop && pnpm run typecheck && pnpm run test && pnpm run build
```

| 检查项 | 命令 | 结果 | 详情 |
|---|---|---|---|
| TypeScript 类型检查 | `pnpm run typecheck` (`tsc --noEmit`) | **PASS** | 0 errors |
| 单元测试 | `pnpm run test` (`vitest run`) | **PASS** | 4 test files, **24/24** tests passed（含 `main-core.test.ts` 6 项、`protocol.test.ts` 4 项、`geometry-and-keymap.test.ts` 6 项、`renderer-core.test.ts` 8 项） |
| 生产构建 | `pnpm run build` (`electron-vite build`) | **PASS** | `out/main/index.js` 70.40 kB、`out/preload/index.js` 3.74 kB、`out/renderer/index.html` 0.67 kB |
| 图标资产核验 | `file desktop/resources/icons/*` | **PASS** | `icon.icns`（73,344B Mac OS X icon）、`icon.ico`（256×256 PNG-in-ICO）、`icon.png`（512×512 RGBA PNG）、`trayTemplate.png`（18×18 RGBA PNG）、`trayTemplate@2x.png`（36×36 RGBA PNG）全部完整有效 |

---

## 二、第 2 轮修复专项深挖核验（`R2DM-001` ~ `R2DM-003`）

### 1. `R2DM-001`：会话重建、孤儿会话回滚、并发恢复与 404 自动重连 — **PASS（无新竞态/泄漏/循环风暴）**
- **返回值检查与孤儿会话回滚**：
  - `desktop/src/main/ipc-handlers.ts:102-159`（`rebuildMirrorSession`）先验证 `windowManager.getMirrorBootstrap(oldSessionId)` 存活，并在 `inFlightRebuilds` Map 中按 `oldSessionId` 做并发去重；`coreClient.createSession(...)` 返回后先执行 `windowManager.rebindMirrorSession(oldSessionId, created.session, wsUrl)`，仅当 `rebound === true` 才移除旧 `oldSessionId` 并登记新 `created.sessionId` 至 `clipboardBridge`；若窗口在异步期间已关闭（`rebound === false`），立即 `await coreClient.deleteSession(created.sessionId).catch(() => {})` 并清理 `clipboardBridge.removeSession(oldSessionId)`，彻底杜绝孤儿 Go Core 会话与幽灵剪贴板轮询。
  - `desktop/src/main/index.ts:135-179`（`recoverActiveMirrorsAfterRestart`）已改为 `Promise.allSettled(activeMirrors.map(...))` 并发恢复所有活跃镜像窗口，同样先检 `rebindMirrorSession` 返回值，失败时立即销毁新建会话且不污染 `clipboardBridge`；单窗口恢复失败通过 `session:state-changed` (`ERROR`) 精准通知，不阻断其他窗口恢复。
- **并发关闭 / 重复销毁核查**：
  - 在 `rebindMirrorSession`（`window-manager.ts:359-378`）成功将 `this.mirrors` 键从 `oldSessionId` 原子切换为 `newSession.sessionId` 且更新 `entry.sessionId` 之后，窗口若随后关闭，`win.on('closed')` 读取最新的 `entry.sessionId` 并删除新会话，不会错删旧会话。
  - 若窗口在 `createSession` 执行期间关闭，`win.on('closed')` 已同步从 `this.mirrors` 删除 `oldSessionId`，随后 `rebindMirrorSession` 必然返回 `false` 并触发回滚删除 `created.sessionId`，Go Core 侧 `DELETE /api/v1/sessions/{id}` 对不存在 ID 返回 404 被 `.catch(() => {})` 吞掉，无二次销毁副作用。
- **`mirror:reconnect` 404 自动重建与离线风暴核查**：
  - `ipc-handlers.ts:259-276` 仅在 `CoreAPIError` 且 `status === 404 || code === 'ERR_NOT_FOUND'` 并且 `windowManager.getMirrorBootstrap(sessionId)` 存在时触发一次 `rebuildMirrorSession(sessionId)`；由用户手动点击 `MirrorWindow.tsx:293-315` 的 `handleManualReconnect`（带 `reconnectingManual` 防重入锁）发起，**不存在**自动重试死循环或离线风暴。
  - 当设备确实离线时，`createSession` 抛错直接上抛至 `MirrorWindow` 显示 `ERROR` 与错误信息，用户可主动再次点击重连；在 `MirrorWindow.tsx:299-311` 中若 `reconnectMirror` 因非 404 错误失败后回退调用 `fallbackH264`，主进程 `rebuildMirrorSession` 也会做去重与单次重建，同样不构成循环风暴。
  - **额外核查 `rebindMirrorSession` 与 `mirror:core-restarted` 事件一致性**：当 `mirror:reconnect` 404 走 `rebuildMirrorSession` 成功时，`rebindMirrorSession` 同步下发 `mirror:core-restarted`（携带新 `sessionId` 和 `wsUrl`），`MirrorWindow.tsx:214-224` 接收后更新 `activeSessionId` 与 `wsUrl` 并重建 WebSocket；旧会话若走 `fallbackH264`，返回的新 `sessionId`/`wsUrl` 与 `mirror:core-restarted` 幂等一致（React state 同值不重复触发 `useEffect`），流程闭合。

### 2. `R2DM-002`：生产态 CSP `<meta>` 合法性与全链路兼容性 — **PASS**
- 实际构建产物 `desktop/out/renderer/index.html:4` 实测内容：
  ```html
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:*; worker-src 'self' blob: data:; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'" />
  ```
- **W3C CSP3 `<meta>` 指令合法性核查**：
  - 包含的 8 条指令：`default-src`、`script-src`、`style-src`、`connect-src`、`worker-src`、`img-src`、`object-src`、`base-uri` — **全部为 CSP `<meta>` 规范合法支持的指令**。
  - **未包含**任何 `<meta>` 不支持/会被浏览器告警忽略的指令（无 `frame-ancestors`、无 `report-uri`、无 `sandbox`）。
  - 位于 `<head>` 第一行（`<script type="module" ...>` 与 `<link rel="stylesheet" ...>` 之前），在解析任何脚本或样式前即生效。
- **运行时能力兼容性核查**：
  - **`file://` 静态资源**：生产构建仅引用同目录 `./assets/index-*.js` 与 `./assets/index-*.css`，命中 `'self'`；Tailwind CSS 与 React 内联 style（如 `TransferToast`/`FloatingToolbar` 坐标定位）命中 `style-src 'self' 'unsafe-inline'`；无任何外部 CDN 字体、图片或 `eval()`/`new Function()` 业务代码调用。
  - **`AudioWorklet`**：`audio-player.ts:78-90` 优先使用 `data:application/javascript;base64,...`，失败回退 `blob:` URL，在 Chromium CSP 规范中 `AudioWorklet` 脚本加载受 `script-src`（及 `worker-src`）约束，策略同时放行 `script-src 'self' blob: data:` 与 `worker-src 'self' blob: data:`，兼容无阻断。
  - **本地 WebSocket**：Go Core 仅监听 `127.0.0.1:<port>`，流媒体 URL 为 `ws://127.0.0.1:<port>/ws/session/...`，命中 `connect-src 'self' ws://127.0.0.1:*`。
  - **开发态 Vite HMR 隔离**：`electron.vite.config.ts:22` 插件声明 `apply: 'build'`，开发态 `electron-vite dev` **完全不注入** `<meta>`；开发态改由 `main/index.ts:45-50` 的 `onHeadersReceived` 配合 `withSingleCSPHeader`（去重大小写 `content-security-policy` 键）下发 `DEV_CSP`，允许 `http://localhost:*`、`ws://localhost:*`、`'unsafe-inline'`、`'unsafe-eval'`，与 Vite HMR / React Fast Refresh 完全兼容。
  - **生产态一致性**：`electron.vite.config.ts:6-15` 与 `desktop/src/main/security.ts:4-13` 的 `PRODUCTION_CSP` 逐字符一致。

### 3. `R2DM-003`：`isTrustedAppUrl` 与 `mainFrame` 校验严谨性 — **PASS**
- **路径与编码边界核查（`desktop/src/main/security.ts:28-51`）**：
  - 生产态（`devUrl` 未设置）：校验 `parsed.protocol === 'file:'` 后调用 `path.resolve(fileURLToPath(parsed))` 并与 `path.resolve(rendererIndexPath)` 严格比对。
  - **URL 查询参数与 Hash 路由**：`fileURLToPath(new URL('file:///.../index.html?view=mirror#/mirror/sess_1'))` 自动剥离 `?query` 与 `#hash`，经实测返回精确文件路径，正常页面 `#/dashboard`、`#/mirror/<encodedId>` 及带 `?query` 的 URL 均**无误伤**。
  - **URL 编码路径（如含空格或中文安装目录）**：`fileURLToPath` 自动对 `%20` 等百分号编码解码为真实 OS 路径（实测 `file:///Users/test%20user/.../index.html` → `/Users/test user/.../index.html`），与 `path.resolve(__dirname, '../renderer/index.html')` 完全一致。
  - **目录遍历防护**：`new URL(...)` + `path.resolve(...)` 规范化 `../` 段，无法通过 `file:///.../renderer/../../tmp/evil.html` 绕过。
  - **Windows 路径处理**：在 Windows 运行时，`fileURLToPath` 与 `path.resolve` 均输出反斜杠驱动器规范路径（如 `C:\Program Files\...\index.html`），`platform === 'win32'` 分支执行 `.toLowerCase()` 大小写不敏感比对，兼容大小写盘符/目录名与反斜杠规范化。
  - **开发态 Origin 精确校验**：`devUrl` 存在时比较 `parsed.origin === expected.origin`，精确拒绝端口前缀伪造（`http://localhost:51730`）及子域伪造（`http://localhost:5173.attacker.test`），并已有 `main-core.test.ts:125-141` 单测覆盖。
- **`mainFrame` 校验（`desktop/src/main/ipc-handlers.ts:30-36`）**：
  - `if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false` 严格拒绝任何子 iframe / 无效 frame 发起的 IPC 调用，随后再用 `isTrustedAppUrl(event.senderFrame.url, ...)` 校验顶层文档 URL。
  - `main/index.ts:33-40` 在 `web-contents-created` 全局挂接 `setWindowOpenHandler(() => ({ action: 'deny' }))` 和 `will-navigate` 白名单拦截，主进程安全边界完整闭合。

---

## 三、其余模块全量复查摘要（均无真实缺陷）

1. **Preload 与沙箱边界（`preload/index.ts` & `out/preload/index.js`）**：
   - `Dashboard` 与 `MirrorWindow` 均开启 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`、`allowRunningInsecureContent: false`。
   - 编译产物 `out/preload/index.js`（51 行）仅 `require("electron")`，只调用 `contextBridge`、`ipcRenderer`、`webUtils`，完全符合 Electron 33 沙箱约束。
   - 全部 27 个 `ipcMain.handle` 通道、9 个主→渲染事件通道与 `renderer/` 中全部 43 处 `window.phoneMirror.*` 调用签名 100% 匹配，且全部 IPC 参数均经过严格类型与非空断言。
2. **协议与类型契约（`shared/{types,presets,protocol,keymap,window-geometry}.ts` ↔ `core/internal/{server,scrcpy,errs}`）**：
   - 全部 17 个 `ErrorCode`、3 个 `WarningCode`、`SessionState`、`SessionConfigRequest`、`SessionPatch`、`SessionSummary`、`ControlEvent`、`TransferTask` 与 Go Core 定义完全一致；
   - 二进制上下行帧 opcode（`0x01`–`0x07`、`0x10`–`0x16`）、大端序偏移、JSON 容错及小键盘映射均与 Go Core 对齐且有单测覆盖。
3. **Go Core 进程管理与客户端（`core-manager.ts` & `core-client.ts`）**：
   - `startingPromise` 防并发重入、握手 10s 超时清理并杀进程、`stdout.resume()` 防管道阻塞、`restartTimer` 指数退避（最多 3 次）并在 `stop()` 时取消；
   - `safelyCloseWebSocket` 防 `CONNECTING` 未捕获错误、`requestJSON` 非 JSON 响应体安全包装、`captureScreenshot` 15s `AbortController` 超时、`shutdown()` 2500ms 超时与优雅退出状态机（`isQuitting` / `cleanupInFlight` / `cleanupDone`）闭环无漏。
4. **窗口生命周期、剪贴板、截屏、配置与托盘**：
   - `WindowManager` 多屏 `workArea` 选屏、8 方向纵横比锁、旋转居中、工具栏固定防右越界、`persistBounds` 300ms 防抖与 `close` 刷盘均完备；`inFlightOpens` 合并同 `serial` 并发打开；
   - `ClipboardBridge` 区分 `lastObservedHash` / `lastPushedHash` / `lastWrittenHash`，首开首次 `Cmd/Ctrl+V` 走 `force: true`，暂停态三端全阻断；
   - `screenshot.ts` / `screenshot-file.ts` PNG 解码校验 + 毫秒时间戳 `wx` 防碰撞，`shell:show-in-folder` 严格限制在 `allowedScreenshotFiles` 或规范化 `shotDir + path.sep` 内且校验文件存在；
   - `ConfigStore` 原子写盘（唯一 `.tmp` + Windows `EPERM/EBUSY/EACCES` 3 次重试 + 直接写回退 + `finally` 清理）；
   - `TrayManager` 加载真 PNG `trayTemplate.png`（macOS `setTemplateImage(true)`）及合法 PNG Base64 兜底；
   - `package.json`（生产依赖仅 `ws`）、`electron-builder.yml` 与 `scripts/package.mjs` 资源映射路径和打包前断言完全一致。

---

## 四、最终签收结论

- **结论**：**`PASS`（0 findings）**
- **缺陷计数**：`0 Critical` / `0 High` / `0 Medium` / `0 Low`
- **说明**：第 2 轮发现的 `R2DM-001`、`R2DM-002`、`R2DM-003` 已全部彻底修复且未引入新的真实缺陷；全量复查 Electron Main / Preload / Shared / 打包配置及验证基线（typecheck / 24 tests / build）均通过，达到签收发布标准。
