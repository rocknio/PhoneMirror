# 第 2 轮全量代码 Review — 分卷 B2（Electron Renderer）

- **审查日期**：2026-11-28
- **审查范围**：`desktop/src/renderer/**/*`（含 `index.html`、`main.tsx`、`theme/styles.css`、`i18n/*`、`media/*`、`input/*`、`pages/*`、`components/*`、`renderer-core.test.ts`），并与 `desktop/src/shared/{protocol,keymap,types,window-geometry,presets}.ts`、`desktop/src/preload/index.ts`、`desktop/src/main/{index,window-manager,ipc-handlers,core-client}.ts` 及 `core/internal/scrcpy/session.go` 交叉核对。
- **基线验证**：`cd desktop && pnpm run typecheck && pnpm run test && pnpm run build` 全部通过（`tsc --noEmit` 零错误；4 个测试文件 21/21 通过；`electron-vite build` 成功产出 `out/main`、`out/preload`、`out/renderer`）。
- **结论**：**`NEEDS_FIX`**（发现 **5** 项真实缺陷：0 Critical / 2 High / 2 Medium / 1 Low；第 1 轮 18 项中 16 项已彻底修复，2 项存在边界遗漏或新引入的回归问题）。

---

## 缺陷统计

| 严重级别 | 数量 | 编号 |
| --- | --- | --- |
| **Critical** | 0 | — |
| **High** | 2 | `R2DR-001` ~ `R2DR-002` |
| **Medium** | 2 | `R2DR-003` ~ `R2DR-004` |
| **Low** | 1 | `R2DR-005` |
| **合计** | **5** | |

---

## 第 1 轮修复复核结果（R1DR-001 ~ R1DR-018）

| 编号 | 复核状态 | 说明 |
| --- | --- | --- |
| `R1DR-001` | **已彻底修复** | 已移除 `VideoDecoderConfig` 中非标准的 `avc`/`hevc` 键，以省略 `description` 进入标准 Annex-B 模式；`configure()` 缓存 `configAnnexB` 并由 `MirrorWindow.tsx:355` 传入；`error` 回调与 `decode()` 异常均针对 H.264 调度指数退避重建，关键帧缺失参数集前缀时自动补拼。`VideoFrame.close()` 在关闭/覆盖/渲染/释放路径均无泄漏。 |
| `R1DR-002` | **已彻底修复（存在 1 个边缘竞态，见 `R2DR-002`）** | `MirrorWindow` 维护 `activeSessionId` + `activeSessionIdRef`，全部控制 IPC 均使用最新 `activeSessionIdRef.current`，`WindowManager.rebindMirrorSession` 同步迁移 Map key 与 `entry.sessionId`。但 H.265 降级成功后因 `fallbackH264` 返回值与 `onCoreRestarted` 事件同时触发导致 `hevcFallbackTriggered` 等状态在两路径上交错，且若降级失败后 `hevcFallbackTriggered` 永不重置（详见 `R2DR-002`）。 |
| `R1DR-003` | **已彻底修复（CSP 交叉核对通过）** | `audio-player.ts:78-90` 优先使用 `data:application/javascript;base64,...` 并在失败时回退 `blob:`；交叉核对 `desktop/src/main/index.ts:31-40`：生产 CSP 为 `script-src 'self' blob: data:; worker-src 'self' blob: data:`（开发态同样允许 `blob: data:`），**不会**拦截 `data:`/`blob:` `AudioWorklet.addModule()`；`initPromise` 失败已清空并调用 `cleanupContextOnly()` 回滚，`await` 后已检查 `this.closed` 防止资源泄漏。 |
| `R1DR-004` | **已彻底修复** | `PinchGestureController` 缓存 `lastAltPair` 并实现 `cancelAltDrag()`；`MirrorInputController` 实现 `handlePointerCancel()` 与 `releaseAll()`（释放触点、捏合、全部 Hybrid 按键、UHID）；`MirrorWindow` 已绑定 `onPointerCancel`、`window.blur` 与 `onMirrorFocusChanged({ focused: false })`。 |
| `R1DR-005` | **基本修复，残留 1 个输入法回归（见 `R2DR-003`）** | 中文标点（如 `，。`）通过 `NON_ASCII_RE` 跳过物理 `KEY_EVENT` 交由 `onInput` 发 `TEXT_IME_COMMIT`，`compositionend` 与 `inputType` 去重均已生效；但 `handleCompositionEnd` 仅在 `Date.now() - lastCompositionEndTs < 30/40` 拦截 `Enter`/`Space`，而在 `handleKeyDown` 遇到粘贴后 `pasteInFlight` 期间的 `releaseAll()` 存在状态未清问题（见 `R2DR-003`）。 |
| `R1DR-006` | **已彻底修复** | 已引入 `audioStateRef` 在 `wsUrl` 变化重建 `OpusAudioPlayer` 时保留用户实时音量/静音；`ws.onclose` 正确调用 `audio.resetBuffer()` 与 `video.resetForReconnect()`；已订阅 `onSessionStateChanged` / `onSessionWarning` 并在覆盖层展示 `ERROR`/`CLOSED` 与重试按钮。 |
| `R1DR-007` | **已彻底修复** | `OpusAudioPlayer` 抽离 `recreateDecoder()` 并在 `error` 回调与 `decodePacket` 异常后带退避重建；暴露 `resume()` 并在画布交互时唤醒 `AudioContext`。 |
| `R1DR-008` | **已基本修复（存在 blur/并发竞态，见 `R2DR-003`）** | 常规快速 `Cmd/Ctrl+V` 严格保证 `PREFLIGHT -> DOWN -> UP` 顺序并已加 `try/catch` 单测覆盖。 |
| `R1DR-009` | **已彻底修复** | `handleDragOver` 改查 `dataTransfer.items` 的 `kind === 'file'` 与 APK MIME 并区分 `apk`/`any` 提示；`tasks` 升级为多任务数组并展示同步 IPC 失败 Toast。 |
| `R1DR-010` | **已彻底修复** | `SettingsDrawer` 通过 `useEffect([open, general.*])` 保持同步，支持 Enter/失焦/关闭保存脏值；`Dashboard` 在 `customAdbPath` 变更后自动 `refresh()`。 |
| `R1DR-011` | **已彻底修复** | 拆分 `isAltDragging()` 与 `isActive()`，避免滚轮捏合阻断左键抬起；`computeSymmetricPoints` 强制 `>= 16px` 最小初始半径。 |
| `R1DR-012` | **已彻底修复** | 音量滑块归零联动 `muted` 并记住 `lastNonZeroVolumeRef`；`toggleScreenOff` 单源走 REST `patchMirror` 并在失败时回滚；所有定时器已 `useRef` 并在卸载清理；`SettingsDrawer` `<select>` 已补全深色模式背景与文字色。 |
| `R1DR-013` | **已彻底修复** | `backdrop-blur-xs` → `backdrop-blur-sm`、`py-0.2` → `py-0.5`；经核查编译产物 `desktop/out/renderer/assets/index-BwSHs9wO.css`，全部类名均已有效生成。 |
| `R1DR-014` | **已彻底修复** | 全局 `busy` 拆分为按设备/mDNS 粒度的 `busyKeys: Set<string>`；`errorBanner` 增加关闭按钮；`Refresh`/`Close` 接入 i18n；`handleMirror` await `hevcPromiseRef`。 |
| `R1DR-015` | **已彻底修复** | `shared/protocol.ts:141-163` 对 `FRAME_SESSION_STATS` / `FRAME_SESSION_ALERT` 增加长度与 `try/catch` 保护并通过单测。 |
| `R1DR-016` | **已彻底修复** | `VideoPipeline.decodeFrame` 入口检查 `annexBPayload.byteLength === 0`；`renderer-core.test.ts:245-280` 直接运行并验证真实 `PCM_WORKLET_SOURCE`。 |
| `R1DR-017` | **已彻底修复** | `main.tsx` 初始化 `Promise.all` 已增加 `.catch()` 可重试错误页，并同步更新 `document.documentElement.lang = locale`。 |
| `R1DR-018` | **部分修复，新引入交互回归（见 `R2DR-001`）** | `FloatingToolbar` 已加 `max-h` + `overflow-y-auto` 并将音量弹窗改为 `fixed` 定位；但因静音按钮与音量弹窗之间存在 `8px` 空隙且 `onMouseLeave` 立即关闭弹窗，导致**鼠标无法移入音量滑块调节音量**（详见 `R2DR-001`）。 |

---

## High

### R2DR-001：`FloatingToolbar` 音量滑块弹窗因 8px 悬停空隙与即时 `onMouseLeave` 关闭而无法操作（R1DR-018 修复回归）

- **位置**：`desktop/src/renderer/components/FloatingToolbar.tsx:80-87, 136-151, 209-228`
- **触发场景**：
  1. 用户将鼠标悬停在侧边栏的「静音/音量」按钮（第 136-151 行）上，`onMouseEnter={openVolumePopover}` 触发，在按钮左侧 **相距 `8px`** 处（`right: Math.round(window.innerWidth - rect.left + 8)`，第 85 行）渲染 `fixed` 定位的音量滑块弹窗。
  2. 用户尝试将鼠标从静音按钮向左移动到音量滑块上拖动调节音量。
  3. 鼠标离开静音按钮边缘的瞬间（进入中间 `8px` 空隙时），静音按钮的 `onMouseLeave={() => setVolumePopoverPos(null)}`（第 142 行）**立即同步清空 `volumePopoverPos`**，音量滑块弹窗在鼠标抵达前瞬间消失。
  4. 结果：用户**完全无法通过鼠标滑块调节单设备音量**（仅能点击按钮做 0/1 静音切换）。此外，当工具栏处于自动隐藏悬浮态（`pinned === false`）且鼠标移出工具栏进入 `fixed` 音量弹窗时，由于弹窗位于 `MirrorWindow` 的舞台外/浮层，若鼠标移出 `nearRight` 36px 区域（`MirrorWindow.tsx:423-429`），600ms 后工具栏会自动隐藏，但 `FloatingToolbar` 没有在 `visible` 变为 `false` 时关闭 `volumePopoverPos`，也可能残留孤立弹窗。
- **根因**：
  - 第 1 轮修复 R1DR-018 时把音量弹窗从原本嵌套在同一个 `onMouseEnter`/`onMouseLeave` 包装容器（带无缝覆盖区）里抽离为顶层 `fixed` 兄弟节点，同时在静音按钮上直接绑定了无延迟的 `onMouseLeave={() => setVolumePopoverPos(null)}` 且在定位中保留了 `8px` 间距，彻底断开了按钮与弹窗之间的悬停连通性。
  - 同时第 212-214 行 `onMouseEnter={() => { if (!volumePopoverPos) openVolumePopover() }}` 在 `volumePopoverPos` 为 truthy 才渲染该 `<div>` 的前提下永远是死逻辑，且没有取消关闭定时器。
- **修复方案**：
  1. 在 `FloatingToolbar` 中使用一个 `closePopoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)`：静音按钮与弹窗的 `onMouseLeave` 均启动短延迟（如 `150ms`）关闭弹窗；两者的 `onMouseEnter` 均先 `clearTimeout(closePopoverTimer.current)` 取消关闭，并在组件卸载及 `!visible` 时清理定时器并关闭弹窗。
  2. 可在弹窗右侧增加透明桥接区（如 `pr-2` 包裹容器，使弹窗右边界紧贴 `rect.left`），进一步消除任何快速移动导致的闪烁。

---

### R2DR-002：H.265 降级到 H.264 及 `ERROR`/`CLOSED` 恢复存在并发重绑与重连失效缺陷

- **位置**：`desktop/src/renderer/pages/MirrorWindow.tsx:207-215, 289-303, 703-721`（交叉关联 `desktop/src/main/ipc-handlers.ts:193-195, 252-253` 与 `desktop/src/main/index.ts:190-198`）
- **触发场景**：
  1. **场景 A（H.265 回退失败后永久锁死无法重试）**：`MirrorWindow.tsx:290-302` 中，当 `onHevcFallbackNeeded` 触发时设置 `hevcFallbackTriggered.current = true`，若 `fallbackH264` 调用失败进入 `.catch()`，仅设置了 `ERROR` 状态与 `sessionError`，**未重置 `hevcFallbackTriggered.current = false`**。
  2. **场景 B（`ERROR` / `CLOSED` 覆盖层的「立即重连」按钮在 Core 重启恢复失败或 H.265 降级失败后必然失败且吞错）**：
     - 当 Core 崩溃重启后自动恢复失败（`main/index.ts:190-198` 广播 `session:state-changed` 为 `ERROR`，旧 `sessionId` 在新 Go Core 中根本不存在）或 H.265 降级中途删了旧会话但创建新会话失败（`ipc-handlers.ts:233-248`），渲染端进入 `ERROR` 覆盖层并展示「立即重连」按钮（`MirrorWindow.tsx:714-721`）。
     - 点击该按钮执行 `void window.phoneMirror.reconnectMirror(activeSessionIdRef.current)`：
       - 一方面，没有 `.catch()`，Go Core 对已销毁/不存在的会话返回 `404 ERR_NOT_FOUND` 会成为未处理拒绝（unhandled rejection），界面毫无反馈；
       - 另一方面，对于 `CLOSED` 或 Core 重启后旧 `sessionId` 已失效的 `ERROR` 状态，调用 `POST /api/v1/sessions/{oldId}/reconnect` 永远返回 404，用户只能彻底关闭镜像窗再回主控台重开。
  3. **场景 C（H.265 降级过程中旧 WebSocket 未在 `fallbackH264` 返回前停止，仍持续向已销毁解码器/旧会话推送或触发重试）**：`fallbackH264` 在 Main 进程先调用 `windowManager.rebindMirrorSession(...)` 推送了 `mirror:core-restarted` 事件（`ipc-handlers.ts:252`），然后 IPC Promise 返回 `{ sessionId, wsUrl }`（第 253 行）；若 `onCoreRestarted` 与 `.then()` 均调用 `setActiveSessionId`/`setWsUrl` 虽然值相同 React 会跳过重复渲染，但在 `fallbackH264` 等待期间旧 `ws.onclose` 仍可能按 `wsRetryDelay` 不断重连已删除的旧 `wsUrl`（404 刷屏），直至 `wsUrl` 更新触发 effect 清理。
- **根因**：
  - `MirrorWindow.tsx:716` 对 `reconnectMirror` 既无错误处理也未区分“会话仍在但断流（可 reconnect）”与“会话已丢失（需重建并 rebind）”。
  - `fallbackH264` 失败路径未复位 `hevcFallbackTriggered.current`。
- **修复方案**：
  1. 在 `fallbackH264` 的 `.catch()` 中重置 `hevcFallbackTriggered.current = false`；在触发降级时立即标记暂停旧 WS 的自动重连（例如关闭当前 `wsRef.current` 并阻止 `onclose` 调度重试，直到降级成功切换新 `wsUrl` 或失败）。
  2. 为 `MirrorWindow.tsx:716` 的「立即重连」按钮增加异步状态与 `try/catch`：先调用 `reconnectMirror(activeSessionIdRef.current)`，若返回失败（尤其是会话不存在/404），自动回退调用 `fallbackH264(activeSessionIdRef.current, bootstrap.device)`（或专用的重建会话 IPC）为当前窗口重新绑定新会话，若仍失败则更新 `sessionError` 反馈给用户。

---

## Medium

### R2DR-003：`MirrorInputController` 在异步粘贴期间失焦/连续触发 `Cmd/Ctrl+V` 会导致 `pasteInFlight` 状态错乱或泄漏按键

- **位置**：`desktop/src/renderer/input/controller.ts:49-50, 249-270, 299-303, 343-356`
- **触发场景**：
  1. **场景 A（长按/连按 `Cmd/Ctrl+V` 并发重入）**：若用户在 `onPreflightPaste()` 异步 IPC 尚未返回时触发了系统按键自动重复（`e.repeat === true`）或快速连按两次 `Cmd+V`：
     - 第二次 `handleKeyDown` 直接覆写了 `this.pendingPasteKeyUp = null`（第 252 行），丢弃了第一次已经排队等待发送的 `KEY_EVENT(ACTION_UP)`！
     - 第一次 `await` 返回时立刻置 `this.pasteInFlight = false`（第 261 行），此时第二次 `await` 仍在飞行中，期间用户松开 `V` 键就会绕过第 299 行的 `if (this.pasteInFlight)` 直接同步发出 `ACTION_UP`，随后第二次 `await` 返回再发 `ACTION_DOWN` —— **重现了 R1DR-008 的 `UP` 先于 `DOWN` 到达并导致 `V` 键卡死**。
  2. **场景 B（异步粘贴飞行期间窗口失焦 / `dispose()`）**：
     - 用户按下 `Cmd+V` 后在 `onPreflightPaste()`（最多 80ms）尚未完成前立刻切窗（触发 `blur` → `releaseAll()`）或关闭窗口（`dispose()`）。
     - `releaseAll()`（第 343-356 行）清空了 `pendingPasteKeyUp = null`，但**未重置 `pasteInFlight` 也未取消正在等待的异步粘贴任务**。
     - 当 `await onPreflightPaste()` 在失焦/销毁之后返回时，第 258-260 行仍会继续执行并向已失焦（或已断开）的会话发送 `ACTION_CMD_PASTE_PREFLIGHT` 与孤立的 `KEY_EVENT(ACTION_DOWN, KeyV)`（永远没有对应的 `ACTION_UP`），同时把 `KeyV` 塞回已经清空的 `pressedHybridKeys` 中！
- **根因**：
  - 使用了单一布尔值 `pasteInFlight` 而非递增代数/取消令牌（generation token）或串行队列来管理异步 `handleKeyDown` 粘贴路径；`releaseAll()`/`dispose()` 无法中止已在 `await` 中的粘贴延续代码。
- **修复方案**：
  1. 引入 `private pasteGeneration = 0` 与 `private activePasteCount = 0`（或 Promise 串行链）：
     - 进入 `releaseAll()` / `dispose()` 时自增 `this.pasteGeneration++` 并清零 `activePasteCount`、`pendingPasteKeyUp = null`；
     - `handleKeyDown` 在 `await onPreflightPaste()` 前捕获 `const gen = this.pasteGeneration`，若为 `e.repeat` 且正在粘贴或 `activePasteCount > 0` 则合并/排队执行；
     - `await` 返回后先判断 `if (gen !== this.pasteGeneration) return`，失焦或卸载后的过期异步回调直接丢弃，绝不再发送孤立的 `DOWN`。

---

### R2DR-004：`MirrorWindow` 的 `bootstrap` 状态在 `config:updated` 或重绑定后未同步，导致运行中修改别名/截屏命名与设备偏好陈旧

- **位置**：`desktop/src/renderer/pages/MirrorWindow.tsx:144-171, 253-260, 311-320, 587`
- **触发场景**：
  1. 镜像窗口启动时通过 `getMirrorBootstrap(sessionId)` 一次性拉取 `bootstrap` 快照并写入 state（第 147 行）。
  2. 之后用户通过 `config:updated` 收到最新 `props.config`（`main.tsx:38` 已正确下发到 `MirrorWindow` 的 `config` prop），例如在主控台修改了设备别名 `alias`，或者用户在镜像窗里修改了画质/偏好。
  3. 但 `MirrorWindow` 的标题栏（第 587 行 `bootstrap?.devicePref.alias`）与截屏文件命名（第 258 行 `bootstrap.devicePref.alias`）始终读取启动时冻结的 `bootstrap.devicePref`，而不是实时更新的 `config.devices[bootstrap.device.deviceKey]`。
  4. 此外，在 `MirrorWindow.tsx:281-418` 主媒体管线 `useEffect` 中，`handleScreenshot` 被列为依赖项（第 418 行）；虽然当前 `handleScreenshot` 只依赖 `[bootstrap, upsertTask]` 暂未频繁变化，但一旦有人在 `handleScreenshot` 中引用最新 `config`（或未来刷新 `bootstrap`），就会触发整个 `VideoPipeline` + `OpusAudioPlayer` + WebSocket 销毁重连造成画面黑屏闪断。
- **根因**：
  - 运行期动态配置（`config.devices[deviceKey]`）与初始化一次性元数据（`bootstrap`）混读，且 `handleScreenshot` 直接挂在媒体管线重建 `useEffect` 的依赖数组上而非通过 ref 调用。
- **修复方案**：
  1. 标题与截屏标签优先从实时 `config.devices[bootstrap.device.deviceKey]?.alias` 读取，再回退到 `bootstrap.devicePref.alias || bootstrap.device.model || bootstrap.serial`。
  2. 用 `handleScreenshotRef` 保存最新 `handleScreenshot`，将 `handleScreenshot` 从主媒体管线 `useEffect`（第 418 行）依赖数组中移除，确保 UI 配置更新绝不会触发音视频解码器和 WebSocket 重建。

---

## Low

### R2DR-005：`MirrorWindow` 拖动文件到窗口上触发 `dragover` 时未支持无扩展/未知 MIME 的 `.apk` 提示，且 `handleDrop` 在 `getPathForFile` 全部返回空时无提示；`TransferToast` 忽略 `pending` / `canceled` 状态文案

- **位置**：`desktop/src/renderer/components/TransferToast.tsx:39-70`, `desktop/src/renderer/pages/MirrorWindow.tsx:456-494`
- **触发场景**：
  1. 在 `TransferToast.tsx:60-70` 中，当用户点击取消传输，Go Core 推送 `task.state === 'canceled'`（或刚入队 `task.state === 'pending'`）时，三元表达式仅判断了 `completed` / `failed` / `stage`，导致**已取消的任务会继续显示「正在传输...」（`transfer.uploading`）并持续 3.5 秒直到消失**！
  2. 同时在 `TransferToast.tsx:39` 中，仅 `task.state === 'running'` 显示取消按钮，`task.state === 'pending'` 却显示关闭按钮而非取消按钮。
  3. 在 `MirrorWindow.tsx:456-459` 中，如果用户从浏览器/沙盒应用拖入虚拟文件导致 `window.phoneMirror.getPathForFile(f)` 全部返回空字符串，`apks` 和 `regular` 均为空，界面静默吞掉操作无任何反馈。
- **根因**：
  - `TransferToast.tsx` 未覆盖 `TransferTask['state']` 联合类型中的 `'canceled'` 与 `'pending'` 分支。
- **修复方案**：
  1. 在 `zh-CN.json` 和 `en-US.json` 增加 `transfer.canceled`（如「已取消」/「Canceled」），在 `TransferToast.tsx:60-70` 显式处理 `task.state === 'canceled'` 与进度条灰显样式，并允许 `pending || running` 状态触发取消。
  2. 在 `MirrorWindow.tsx:456` 若 `files.length > 0 && paths.length === 0`，弹出简短失败 Toast 提示仅支持本地文件拖放。

---

## 深度核查已确认无问题的关键点

1. **CSP 与 `AudioWorklet` `data:` / `blob:` 加载兼容性（重点核查项）**：
   - `desktop/src/main/index.ts:19-41` 生产 CSP 为 `default-src 'self'; script-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:*; worker-src 'self' blob: data:; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'`。
   - `desktop/src/renderer/media/audio-player.ts:78-90` 优先使用 `data:application/javascript;base64,...` 加载 `PCM_WORKLET_SOURCE` 并在异常时回退 `blob:` URL。由于 `script-src` 与 `worker-src` 均显式放行了 `blob:` 和 `data:`（W3C CSP3 中 `AudioWorklet.addModule()` 受 `script-src` 约束，且 `worker-src` 亦同步放行），**不会被 CSP 拦截**。
   - 另注：开发/本地环境 `node_modules/electron` 未下载 Electron 二进制，无法在本次纯只读审查中拉起真机窗口冒烟，建议在具备 Electron 二进制的打包环境补充一次 `file://` 生产包音频起播实测。
2. **WebCodecs `VideoFrame` / `AudioData` 生命周期**：
   - `video-decoder.ts` 在 `closed` 分支、`pendingFrame` 覆写、`renderPendingFrame()` 的 `finally`、`resetForReconnect()` 与 `dispose()` 中均正确调用了 `frame.close()`，无 GPU 显存泄漏。
   - `audio-player.ts` 在 `handleDecodedAudio()` 的 `finally` 中保证调用 `audioData.close()`，PCM 声道解包与 Transferable 零拷贝传递正确。
3. **跨层协议与键位映射一致性**：
   - `shared/protocol.ts` 的 7 种下行帧（`0x01`~`0x07`）与 7 种上行指令（`0x10`~`0x16`）字节布局、端序与 `core/internal/scrcpy/session.go` 完全一致。
   - `shared/keymap.ts` 的 `Numpad0`-`Numpad9`、`NumLock` 与运算符映射到 Android KeyEvent 与 USB HID Usage 准确无误。
   - `preload/index.ts:100` 正确使用 `webUtils.getPathForFile(file)`。
4. **i18n 键覆盖与 Tailwind v3 样式产物**：
   - `zh-CN.json` 与 `en-US.json` 键集合 100% 一致（110 个 key），全部组件引用的 `I18nKey` 均通过 TypeScript 静态校验。
   - 检查 `desktop/out/renderer/assets/index-BwSHs9wO.css`，无残留非法 Tailwind v4 类名（如 `backdrop-blur-xs`、`py-0.2`），深/浅色主题变量与 `<select>` 深色样式齐全。
   - 注：`SessionSummary.pendingRestartFields` 目前仅在 `shared/types.ts:119` 声明，Renderer 侧当前没有提供运行中修改 `stayAwake` 的 UI 入口（`MirrorWindow` 工具栏未暴露 `stayAwake` 开关，故不会触发 `pendingRestartFields` 非空），暂不构成现存功能缺陷；若后续在镜像窗或设备设置中添加运行期 `stayAwake` 切换，应同步消费 `summary.pendingRestartFields` 给出重连生效提示。
