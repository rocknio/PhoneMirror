# 第 1 轮全量代码 Review — 分卷 B2（Electron Renderer）

- **审查日期**：2026-11-28
- **审查范围**：`desktop/src/renderer/**/*`（含 `index.html`、`main.tsx`、`theme/styles.css`、`i18n/*`、`media/*`、`input/*`、`pages/*`、`components/*`、`renderer-core.test.ts`），并与 `desktop/src/shared/*`、`desktop/src/preload/index.ts`、`desktop/src/main/{ipc-handlers,window-manager,index}.ts`、`core/internal/scrcpy/{session,protocol,h26x}.go` 交叉核对。
- **基线验证**：`cd desktop && pnpm run typecheck && pnpm run test && pnpm run build` 均通过（`tsc --noEmit` 零错误；4 个测试文件 15 个测试全部通过；`electron-vite build` 成功产出 `out/main`、`out/preload`、`out/renderer`）。

## 缺陷统计

| 严重级别 | 数量 | 编号 |
| --- | --- | --- |
| **Critical** | 3 | `R1DR-001` ~ `R1DR-003` |
| **High** | 6 | `R1DR-004` ~ `R1DR-009` |
| **Medium** | 5 | `R1DR-010` ~ `R1DR-014` |
| **Low** | 4 | `R1DR-015` ~ `R1DR-018` |
| **合计** | **18** | |

---

## Critical

### R1DR-001：`VideoPipeline` 仅支持 Annex-B，但错误配置了 `avc`/`hevc` 私有字段且未区分 WebCodecs `VideoDecoderConfig` 规范与解码器异常自愈

- **位置**：`desktop/src/renderer/media/video-decoder.ts:19-25`, `desktop/src/renderer/media/video-decoder.ts:90-127`, `desktop/src/renderer/media/video-decoder.ts:130-149`
- **触发场景**：
  1. 实时 H.264/H.265 解码过程中，只要发生单次解码错误（如无线丢包、分辨率切换瞬间旧码流残留、硬件解码器重置），Chromium WebCodecs 触发 `error` 回调后会把 `VideoDecoder.state` 永久置为 `'closed'`。
  2. `VideoPipeline` 在 `error` 回调中仅置 `this.waitingForKey = true` 而**从未重建/重配解码器**；之后所有 `decodeFrame()` 调用在 `this.decoder.state !== 'configured'`（第 130 行）直接早退，且只要后续没有新的 `FRAME_VIDEO_CONFIG` 帧到达，画面将**永久卡死黑屏/定格**。
  3. 此外，`VideoDecoderConfig` 在 W3C WebCodecs 规范里**不存在 `avc` / `hevc` 字段**（那是 `VideoEncoderConfig` 的选项）；WebCodecs `VideoDecoder` 是通过**省略 `description`** 来切换为 Annex-B 模式的（`avc`/`hevc` 字段会被静默忽略）。真正导致风险的是：如果后续有人按注释误以为 `avc/hevc` 字段生效，或在某些参数集未与首帧合并时依赖配置帧，`VideoPipeline.configure()` 直接丢弃了 `FRAME_VIDEO_CONFIG` 中传来的 `configAnnexB`（`MirrorWindow.tsx:214` 甚至没把它传给 `video.configure(...)`），导致如果某个重连/异常重建路径下关键帧没有自带 SPS/PPS/VPS 或解码器错误后自愈重建时，无法本地补拼参数集。
- **根因**：
  1. `video-decoder.ts:94-101` 的 `error` 回调处理 H.264 错误时没有重建 `VideoDecoder`（`state` 已不可逆变为 `'closed'`），导致后续 `decodeFrame` 永远被 `this.decoder.state !== 'configured'` 拦住。
  2. `video-decoder.ts:111-115` 与 `23-24` 对 `VideoDecoder` 使用了 `VideoEncoder` 专用的 `avc`/`hevc: { format: 'annexb' }` 扩展键（还用 `@ts-expect-error` 压制了类型检查）；并且 `MirrorWindow.tsx:214` 未传递 `frame.configAnnexB` 供本地缓存。
  3. 同步 `decode()` 抛出异常（第 147 行）时如果解码器进入 closed/unconfigured 状态，同样只设了 `waitingForKey = true`，没有重建解码器。
- **修复方案**：
  1. 移除 `VideoDecoderConfig` 中无效的 `avc`/`hevc` 字段，改为显式注释并保持**不传 `description`**（即 W3C WebCodecs Annex-B 模式）；同时保留 `detectHevcHardwareSupport()` 的硬件检测逻辑，按标准 `VideoDecoderConfig` 检测 `hvc1.1.6.L120.90`（不传 `description`）。
  2. 在 `VideoPipeline.configure()` 接收并缓存 `configAnnexB`，在 `error` 回调及 `decode()` 异常后且 `this.currentCodec === 'h264'` 时，异步调度受限退避的 `recreateDecoder(...)`（并置 `waitingForKey = true`），若随后收到关键帧前缺少参数集前缀可补拼缓存的 `configAnnexB`。

---

### R1DR-002：H.265 运行时回退 H.264 完成后，Mirror 窗口仍沿用旧 `sessionId`，导致所有控制 IPC 失效且关闭窗口无法清理新会话

- **位置**：`desktop/src/renderer/pages/MirrorWindow.tsx:161-165`, `desktop/src/renderer/pages/MirrorWindow.tsx:119-121`, `desktop/src/renderer/pages/MirrorWindow.tsx:333,340,349,356,363,403,478`（联动 `desktop/src/main/ipc-handlers.ts:121-142`、`desktop/src/main/window-manager.ts:339-344`）
- **触发场景**：
  1. Wi-Fi 投屏启动了 H.265 会话（`sessionId = S1`）。
  2. 渲染端 `VideoDecoder` 解码 H.265 失败，触发 `onHevcFallbackNeeded()`，调用 `window.phoneMirror.fallbackH264(S1, bootstrap.device)`。
  3. Main 进程删除了 `S1` 并创建了新的 H.264 会话 `S2`，然后向渲染端下发 `mirror:core-restarted` 仅更新了 `wsUrl`（`window-manager.ts:340-343` 甚至未更新 `mirrors` Map 的 key 和 `entry.sessionId`）。
  4. 渲染端拿到新 `wsUrl` 重建了 WebSocket（此时新 `VideoPipeline` 仍由 `MirrorWindow` 持有，但 `bootstrap.sessionId` 与组件 prop `sessionId` 依然是已删除的 `S1`），并且 `fallbackH264` 返回的新 `{ sessionId, wsUrl }` 在渲染端被直接忽略。
- **根因**：
  - `MirrorWindow.tsx:164` 调用 `void window.phoneMirror.fallbackH264(...)` 丢弃了返回值，没有更新本地 `sessionId` / `bootstrap.session` 状态。
  - 后续渲染端所有的 IPC 调用：`patchMirror(bootstrap.sessionId, ...)`（息屏/剪贴板同步/输入模式切换）、`preflightPaste(bootstrap.sessionId)`（`Cmd/Ctrl+V` 粘贴前置同步）、`reconnectMirror(sessionId)`（手动重连）、`notifyVideoResized(bootstrap.sessionId, ...)`、`closeMirror(sessionId)` 全部继续发送已销毁的旧 `S1`，导致 Go Core 返回 `404 Not Found`，控制功能全面失效且关窗后 `S2` 成为孤儿会话。
- **修复方案**：
  1. `MirrorWindow` 维护当前活跃 `activeSessionId` 状态（初始为 prop `sessionId`），所有会话级 IPC 统一使用 `activeSessionId`（且可通过 `ref` 供闭包读取）。
  2. `fallbackH264` 返回 `{ sessionId, wsUrl }` 后（或随 `mirror:core-restarted` 事件携带 `{ sessionId, wsUrl }`），Main 进程同步迁移 `WindowManager.mirrors` Map 的 key、`entry.sessionId`、`entry.bootstrap.sessionId` 与 `ClipboardBridge` 映射，Renderer 侧同步更新 `activeSessionId` 与 `wsUrl`，并重置 `hevcFallbackTriggered` 仅针对单次会话生命周期。

---

### R1DR-003：Electron 生产包（`file://`）下 `AudioWorklet.addModule(blobUrl)` 存在跨安全上下文/非透明源加载风险，且音频首次配置失败后 `initPromise` 永久锁死无声

- **位置**：`desktop/src/renderer/media/audio-player.ts:33-85`, `desktop/src/renderer/media/pcm-worklet.ts:6-114`
- **触发场景**：
  1. **生产构建 `file://` 加载问题**：`window-manager.ts:43` 在生产模式下使用 `win.loadFile(path.join(__dirname, '../renderer/index.html'))`（即 `file://` 协议、opaque origin `null`）。在 Chromium / Electron 中，`file://` 页面创建的 `URL.createObjectURL(blob)` 形如 `blob:null/<uuid>`，其所属 origin 为 opaque origin；AudioWorklet 规范要求 worklet module fetch 遵守同源/CORS 校验且在安全上下文下加载，在 `file://` + `blob:null/...` 组合下 Chromium 不同版本/平台存在 `addModule` 抛出 `DOMException: The user aborted a request` / `Unable to load audio worklet module` 的已知坑点；同时 `electron-vite` 未将 worklet 编译为独立的 static asset/data URL 模块。
  2. **配置失败后永久锁死（必现缺陷）**：`audio-player.ts:35-40` 将 `this.initPromise = this.initInternal(...)` 缓存下来，但**没有任何 `catch` 清理 `this.initPromise` 或已创建的 `AudioContext` / `workletUrl`**。若首次 `addModule` 或 `AudioDecoder.configure` 失败，后续任何重连后再次收到 `FRAME_AUDIO_CONFIG` 调用 `audio.configure()` 时，都会命中 `if (this.initPromise) { await this.initPromise; return }`，直接重抛旧拒绝 Promise 且永远不会重试；且第一次创建的 `AudioContext` 和 `blob:` URL 发生泄漏。
  3. **dispose 竞态**：若在 `await ctx.audioWorklet.addModule(...)` 挂起期间窗口关闭调用了 `dispose()`，`initInternal` 恢复后没有检查 `if (this.closed) return`，仍会继续创建 `AudioWorkletNode`、`GainNode`、`AudioDecoder` 并连接扬声器，造成资源与音频线程泄漏。
- **根因**：
  - 缺少对 `file://` 环境下 `addModule` 的可靠回退方案（如 `data:text/javascript;base64,...` 或独立打包静态文件 + 自定义安全协议）。
  - `initInternal()` 缺乏异常回滚与 `this.closed` 竞态检查，`initPromise` 失败后未清空。
- **修复方案**：
  1. 在 `audio-player.ts` 中对 `addModule` 优先尝试标准 Vite `?url` 或 `data:application/javascript;base64,...`（`data:` URL 在 Chromium `file://` opaque origin 下可被 `audioWorklet.addModule` 稳定加载，也可作为 `blob:` 失败时的自动 fallback，并应在真实 Electron `file://` 生产包中做端到端冒烟验证）。
  2. `initInternal()` 包装 `try/catch`：失败时关闭已创建的 `ctx`、释放 `workletUrl`、重置 `this.initPromise = null` 并通知上层降级；在 `await ctx.audioWorklet.addModule(...)` 之后立刻检查 `if (this.closed)`，若已关闭则立即清理返回。

---

## High

### R1DR-004：`MirrorWindow` 窗口失焦时未释放已按下的触点、捏合手势与 UHID 按键，必然导致手机端卡键/卡触点

- **位置**：`desktop/src/renderer/pages/MirrorWindow.tsx:114-118, 420-437, 440-466`, `desktop/src/renderer/input/controller.ts:41-44, 107-125, 246-257`
- **触发场景**：
  1. 用户按住鼠标左键拖动（或按住 `Alt` 拖动捏合缩放），拖动中途切窗（`Cmd+Tab` / `Alt+Tab`）、收到系统弹窗、或触控笔/鼠标触发 `pointercancel`，渲染端没有监听 `onPointerCancel`，也没有在 `blur` 时释放触点。
  2. 用户在 UHID 物理键盘模式下按住按键（如 `Shift` / `Ctrl` / 方向键）切换窗口：`MirrorWindow.tsx:115-118` 的 `onMirrorFocusChanged` 收到 `focused: false` 时**只更新了音频焦点状态，没有调用 `inputRef.current?.resetUHID()` 或释放按键/触点**。
  3. 同样在 Hybrid 模式下，若用户按住某个键（已发 `ACTION_DOWN`）后窗口失焦，松手事件落到其他窗口，Android 端会一直认为该键处于按下状态（甚至触发连击）。
- **根因**：
  - `MirrorInputController` 未记录 Hybrid 模式下已按下但未抬起的 Android keycode 集合，也没有提供统一的 `releaseAllInputs()` 方法（释放 `leftDown` 发送 `ACTION_UP`、结束 `pinch` 发送双指 `ACTION_UP`、释放所有按下键发送 `KEY_EVENT(ACTION_UP)`、并调用 `resetUHID()`）。
  - `MirrorWindow` 的 `<canvas>` 未绑定 `onPointerCancel`；`onMirrorFocusChanged({ focused: false })` 和 `window` `blur` 事件未触发输入复位。
  - `PinchGestureController.dispose()`（`pinch.ts:144-147`）中，仅调用了 `endWheelPinch()`，对 `altDragging` 只改布尔值 `this.altDragging = false` 而**未发送双指 `ACTION_UP`**，如果正在 Alt 拖拽时断连或卸载，Android 会残留两个永久按住的触点。
- **修复方案**：
  1. 在 `PinchGestureController` 缓存最近一对对称点坐标，新增 `cancelAltDrag()` 并在 `dispose()` 时若 `altDragging === true` 显式发送双指 `ACTION_UP`。
  2. 在 `MirrorInputController` 中维护 `pressedHybridKeys: Map<string, { keycode: number; metaState: number }>` 与最后鼠标坐标 `lastPointerPos`，新增 `handlePointerCancel()` 与 `releaseAll()`（依次释放左键触点、取消捏合、逐一发送 Hybrid `ACTION_UP`、调用 `resetUHID()`）。
  3. 在 `MirrorWindow` 中为 `<canvas>` 绑定 `onPointerCancel`，并在 `onMirrorFocusChanged({ focused: false })` 与 `window.addEventListener('blur', ...)` 中调用 `inputRef.current?.releaseAll()`。

---

### R1DR-005：中文 IME 组合输入与非 ASCII 代理输入存在竞态与重复发键/漏字缺陷

- **位置**：`desktop/src/renderer/input/controller.ts:146-221`, `desktop/src/renderer/pages/MirrorWindow.tsx:440-466`
- **触发场景**：
  1. **macOS / Windows 中文输入法组合结束时多发一个 Enter 或 Space 键**：在 Chromium（Electron 33）中，使用拼音输入法按 `Enter` 或 `Space` 上屏时，事件顺序在不同 OS/IME 下可能为 `compositionend` **早于** `keydown(Enter/Space)` 或 `keyup(Enter/Space)`，也可能在 `compositionend` 瞬间紧跟一次 `input` 事件。当前代码中：
     - `handleCompositionEnd` 立即将 `this.isComposing = false`（`controller.ts:151`）。紧随其后触发的确认键 `keyup`（有时甚至是 macOS 上的 `keydown` `keyCode===229` 缺失或 `keyup(Space/Enter)`）不再被 `this.isComposing` 拦截，从而向 Android 额外发送了 `Space`/`Enter` 的 `ACTION_UP`（或 `ACTION_DOWN`+`ACTION_UP`），导致聊天软件误发送消息或末尾多出空格。
  2. **Hybrid 模式下按住普通 ASCII 键未 `preventDefault()` 导致代理 `<textarea>` 积累字符，一旦快速输入或切换输入法即通过 `handleProxyTextInput` 重复提交**：
     - `controller.ts:194-198` 对普通单字符键（如 `a`, `b`, `1`）故意不调用 `e.preventDefault()`，同时在第 206 行又立刻发送了 `KEY_EVENT(ACTION_DOWN)`。
     - 浏览器随后把该字符写入隐藏的 `<textarea>` 并触发 `onInput`。虽然 `MirrorWindow.tsx:456` 每次清空 `value`，但如果同一帧内键入多字符、或用户通过右键/快捷键/dead-key 触发两个字符进入 `value`（如 dead key + 字母、或自动补全），`handleProxyTextInput` 的 `insertedText.length > 1` 判断会再发一次 `CMD_TEXT_IME_COMMIT`，造成重复字符。
     - 更严重的是，中文输入法切换后的**中文全角标点**（如 `，。？！；：“”`）：在 macOS/Windows 上按 `,` 键输入中文逗号 `，` 时，许多中文 IME **不触发 `compositionstart`/`compositionend`**，而是先触发 `keydown(code='Comma', key='，', isComposing=false)`，再触发 `input(data='，')`！按当前逻辑：
       - `handleKeyDown` 先把 `code='Comma'` 映射为 Android `KEYCODE_COMMA`（英文 `,`）发送了出去（`controller.ts:191,206`）；
       - 随后 `onInput` 收到 `'，'`（非 ASCII），`handleProxyTextInput` 又发了一次 `CMD_TEXT_IME_COMMIT('，')`！
       - 结果：用户在中文输入法下每按一次标点，手机上就会同时打出**英文标点 + 中文标点**（例如 `,，`、`.。`、`?？`）！
- **根因**：
  - `handleKeyDown` 仅通过 `e.code` 做物理键位映射，没有检查 `e.key` 是否为非 ASCII 字符（如中文标点 `，。`）就直接下发了物理 `KEY_EVENT`，随后又在 `onInput` 补发 `TEXT_IME_COMMIT`，造成双发。
  - `compositionend` 与尾随 `keydown`/`keyup`（确认键）之间没有时间/事件去重窗口。
- **修复方案**：
  1. 在 `handleKeyDown`（Hybrid 模式、无 Ctrl/Meta/Alt 修饰键）中，若 `e.key.length === 1 && /[^\x20-\x7E]/.test(e.key)`（例如中文标点 `，。！？`、德文/法文变音符等非 ASCII 可打印字符），不要发送 `KEY_EVENT`，交由 `onInput`/`handleProxyTextInput` 统一走 `CMD_TEXT_IME_COMMIT`，并记录该 `e.code` 在 `keyup` 时一并忽略。
  2. 记录 `lastCompositionEndTime = performance.now()`（或在 `compositionend` 后的当前宏任务内忽略紧随其后的确认键 `Enter`/`Space` 的孤立 `keyup`，以及针对 Chromium macOS `keydown` keyCode 229 / `isComposing` 竞态做去重）。
  3. 对 `onInput` 使用 `(e.nativeEvent as InputEvent).data` 与 `inputType` 区分 `insertCompositionText`（忽略，已由 `compositionend` 提交）和 `insertText` / `insertFromComposition`（仅提交未由 `keydown` 处理的文本），避免与 `compositionend` 双发。

---

### R1DR-006：`MirrorWindow` 主 `useEffect` 依赖列表包含变化引用并缺失关键同步，导致多处隐性重连断流与陈旧配置

- **位置**：`desktop/src/renderer/pages/MirrorWindow.tsx:138-150`, `desktop/src/renderer/pages/MirrorWindow.tsx:153-267`, `desktop/src/renderer/pages/MirrorWindow.tsx:226-231`
- **触发场景**：
  1. **每次 `bootstrap` 或配置变化风险 & `config.general.muteUnfocusedAudio` 漏在依赖里**：`MirrorWindow.tsx:173` 读取了 `config.general.muteUnfocusedAudio`，但依赖数组 `[bootstrap, wsUrl, sendBinary, handleScreenshot, focusIMEProxy]` 未包含它（所幸第 106-112 行有单独 effect 补同步，但首次创建 `OpusAudioPlayer` 时 `audioRef.current` 在 `106-112` 的首次 effect 执行时尚为 `null`！）。
  2. **更严重的实际 Bug — 音频初始状态被旧 `bootstrap` 覆盖**：当 Go Core 重启或 H.265 回退触发 `wsUrl` 变更时，主 `useEffect`（153-267）重新执行，新建 `OpusAudioPlayer` 并用**最初加载时的 `bootstrap.devicePref.muted` / `bootstrap.devicePref.volume`**（171-172 行）初始化它，而不是用户当前已经调整过的 `muted` / `volume` state！因为 `muted` 和 `volume` 没变，第 106-112 行的 effect 不会重新触发，导致重连/回退后用户的静音状态和音量滑块与实际输出音量**完全脱节**（UI 显示静音，扬声器却突然恢复出声）。
  3. **WebSocket 重连时未通知 `OpusAudioPlayer.resetBuffer()` 和 `VideoPipeline` 等待关键帧，且未处理 `ws.onerror` / 指数退避 / 清理 Audio 缓冲残留**：断线重连后（`ws.onclose` 1 秒重试），`audio.resetBuffer()` 从未被调用（`audio-player.ts:151` 是死代码），导致重连前残留在 worklet 环形缓冲里的旧音频片段在新流到来时拼接播放产生爆音。
  4. **`session:state-changed` 与 `session:warning` IPC 订阅完全未使用**：`preload/index.ts:51-52` 暴露了 `onSessionStateChanged` 和 `onSessionWarning`，但 `MirrorWindow.tsx` 从未订阅它们！当数据面 WebSocket 自身断开或尚未连通（如 `STARTING` / `RECONNECTING` / `DISCONNECTED_WAIT_MANUAL` 期间 WS 断开），渲染端完全收不到来自控制面的状态切换（尤其是 `ERROR` / `DISCONNECTED_WAIT_MANUAL`），重连覆盖层无法准确反映真实会话状态，且 `ERROR` 状态甚至不在第 469-471 行的覆盖层条件内，会话启动失败会永远卡在黑屏上没有任何错误提示。
- **根因**：
  - 状态与副作用边界划分不清：重建媒体管线时读取了静态 `bootstrap.devicePref`，而非最新的 `ref`。
  - 重连和告警过度依赖数据面 WebSocket，忽略了控制面 IPC 事件通道。
- **修复方案**：
  1. 用 `audioStateRef` 始终保存最新的 `{ muted, volume, muteUnfocusedAudio, focused }`，在创建 `OpusAudioPlayer` 时直接从 `audioStateRef.current` 初始化。
  2. 在 `ws.onclose` / 新建 `WebSocket` 时调用 `audio.resetBuffer()`，并通知 `video` 重置等待关键帧状态。
  3. 在 `MirrorWindow` 中订阅 `window.phoneMirror.onSessionStateChanged` 和 `window.phoneMirror.onSessionWarning`（按当前 `activeSessionId` 过滤），并在覆盖层中增加对 `ERROR` / `CLOSED` 状态的清晰错误展示与重试按钮。

---

### R1DR-007：Opus `AudioDecoder` 缺少错误恢复与采样率/声道重配，异常包后永久无声

- **位置**：`desktop/src/renderer/media/audio-player.ts:33-85`, `desktop/src/renderer/media/audio-player.ts:67-80`, `desktop/src/renderer/media/audio-player.ts:117-134`
- **触发场景**：
  1. 无线网络抖动或设备端音频编码器短暂异常产生一个损坏的 Opus 包，WebCodecs `AudioDecoder` 触发 `error` 回调（第 71-73 行）。
  2. 规范规定触发 `error` 后 `AudioDecoder.state` 会永久变成 `'closed'`。但第 71-73 行只写了注释 `// Recover cleanly on corrupted opus packet` 而**什么都没做**！此后所有 `decodePacket()` 调用都在第 118 行 `this.decoder.state !== 'configured'` 被直接丢弃，音频永久静音直到关窗重开。
  3. `configure(sampleRate, channels)` 首次执行后缓存了 `this.initPromise`，如果会话重连后收到新的 `FRAME_AUDIO_CONFIG`（或需要重启解码器），`configure()` 直接早退什么也不做。
  4. 此外，如果设备发送的 `FRAME_AUDIO_DATA` 早于 `audio.configure()` 的异步 `addModule` 完成（`MirrorWindow.tsx:221` 是 fire-and-forget 的 `void audio.configure(...)`），期间音频包会被丢弃（可接受），但若 `AudioContext` 因自动播放策略处于 `suspended` 且在无用户手势时 `ctx.resume()` 持续失败，界面没有任何感知，只有在用户点击画布后才能恢复声音（应在首次 `pointerdown`/`keydown` 时也尝试 `audio.resume()`）。
- **根因**：
  - `AudioDecoder` 的 `error` 回调为空实现，没有按保存的 `{ sampleRate, channels }` 重新创建并配置 `AudioDecoder`。
- **修复方案**：
  1. 将 `AudioDecoder` 创建抽离为独立的 `createDecoder(sampleRate, channels)` 方法；在 `error` 回调及 `decode()` 抛错且 `!this.closed` 时，清理旧解码器并带退避/频率上限地重建 `AudioDecoder`。
  2. 暴露 `resume()` 方法，在 `MirrorWindow` 的 `onPointerDown` / `onKeyDown` 时调用，确保 `AudioContext` 及时从 `suspended` 唤醒。

---

### R1DR-008：`MirrorInputController.handleKeyDown` 存在 `async` 粘贴前置阻塞竞态，会导致 `Cmd/Ctrl+V` 顺序错乱（`UP` 先于 `DOWN` 到达）

- **位置**：`desktop/src/renderer/input/controller.ts:171-221`
- **触发场景**：
  1. 用户快速按下并松开 `Cmd+V`（macOS）或 `Ctrl+V`（Windows），典型按键持续时间仅 30ms~60ms。
  2. `handleKeyDown` 是 `async` 函数，在粘贴路径上执行了 `await this.opts.onPreflightPaste()`（第 202 行，跨 IPC 调用 Main 进程的 `ClipboardBridge.flushBeforePaste`，最长可能等待 80ms）。
  3. 在 `await` 尚未返回前，用户手指已经松开 `V` 键，同步的 `handleKeyUp`（第 209 行）立刻发送了 `KEY_EVENT(ACTION_UP, KeyV)`！
  4. 随后 `await` 返回，`handleKeyDown` 才发送 `ACTION_CMD_PASTE_PREFLIGHT` 和 `KEY_EVENT(ACTION_DOWN, KeyV)`！
  5. 结果：Android 收到的是 **`UP` → `DOWN`**，不仅粘贴可能失败或延迟触发，还会导致 **`V` 键永久卡在按下状态**，疯狂重复粘贴！
- **根因**：
  - `keydown` 路径因异步 IPC 挂起，而 `keyup` 路径是完全同步且无序直发的，破坏了同一按键 `DOWN -> UP` 的严格时序。
- **修复方案**：
  - 对于粘贴快捷键，在 `keydown` 触发后标记 `pendingPasteKeyUp`（或将 `handleKeyUp` 排队在当前 `pastePreflightPromise` 之后执行）：
    - 在 `await this.opts.onPreflightPaste()` 完成后发送 `ACTION_CMD_PASTE_PREFLIGHT` → `KEY_EVENT(ACTION_DOWN)`；
    - 若等待期间已收到对应 `KeyV` 的 `keyup`，紧接着补发 `KEY_EVENT(ACTION_UP)`，彻底消除 `UP` 抢跑与卡键问题。
  - 同时为 `onPreflightPaste()` 包裹 `try/catch`，避免 IPC 异常导致 `KEY_EVENT(ACTION_DOWN)` 永远不发送。

---

### R1DR-009：多文件拖放进度被互相覆盖，且 `handleDragOver` 误判 `.apk` 与普通文件；拖放失败无错误反馈

- **位置**：`desktop/src/renderer/pages/MirrorWindow.tsx:284-326`, `desktop/src/renderer/pages/MirrorWindow.tsx:122-130`
- **触发场景**：
  1. **拖拽悬停阶段（`dragover`）始终误判为普通文件**：在 Chromium / Electron 中，出于安全限制，`dragover` 事件中的 `e.dataTransfer.files` **始终为空数组（length === 0）**（`e.dataTransfer.items` 才有条目，但 `items[i].getAsFile()` 在 `dragover` 同样为 `null`）。因此 `MirrorWindow.tsx:289-291` 中 `files.length > 0` 在拖拽悬停期间恒为 `false`，拖入 `.apk` 时 `allApk` 恒为 `false`，蒙层**永远只显示“松开以推送文件至手机”**，永远不会显示设计要求的“松开以安装 APK”！
  2. **拖入文件夹或多个 APK 时进度与报错丢失**：
     - `MirrorWindow.tsx:310-325` 顺序调用多个 `installAPK` 与 `pushFiles`，仅用单个 `activeTask` state 保存最后一次返回的任务，且 `catch` 块完全吞掉了同步 IPC 异常（如 Core 离线、路径为空或权限错误时，没有任何 `transfer_progress` 事件产生，用户拖放后毫无反馈）。
     - 同样，当 `onTransferProgress` 收到 `task.state === 'failed'` 时没有在 IPC 异常路径构造失败提示。
- **根因**：
  - 误用了浏览器 `dragover` 中不可读的 `dataTransfer.files` 来判断 `.apk` 扩展名。
  - 单任务 state 与静默 `catch` 导致多任务覆盖和错误吞噬。
- **修复方案**：
  1. 在 `handleDragOver` 中优先检查 `e.dataTransfer.items` 的 `type`（如 `application/vnd.android.package-archive`），当无法在 `dragover` 读取文件名时展示通用提示（“松开以安装 APK 或推送文件至手机”），或当 `items` 全部匹配 APK MIME 时展示 APK 专用提示，不要写出永远不可达的 `files.every(...)` 分支。
  2. 将 `activeTask` 改为任务列表（或 Map 队列）以支持并发/批量拖入多个 APK + 普通文件；在 `installAPK`/`pushFiles` 的 `catch` 中创建本地 `state: 'failed'` 的错误 Toast 反馈给用户。

---

## Medium

### R1DR-010：`SettingsDrawer` 输入框本地 state 与 `props.general` 不同步，外部配置更新或重新打开抽屉后展示陈旧值

- **位置**：`desktop/src/renderer/components/SettingsDrawer.tsx:27-31`
- **触发场景**：
  1. `SettingsDrawer` 在 `Dashboard.tsx:316` 始终挂载（通过 `if (!open) return null` 隐藏而非卸载）。
  2. `customAdb`、`fileDir`、`shotDir` 仅在首次挂载时由 `useState(general.*)` 初始化一次，没有 `useEffect` 同步外部 `general` 变化。
  3. 当外部配置变化（如 `config:updated` 推送、另一处更新设置、或用户把输入框改了一半未失焦就点击关闭抽屉再重新打开）时，输入框显示的是过期的本地 state，与实际持久化配置不一致。
  4. 此外，如果用户在输入框编辑完直接点击抽屉右上角关闭按钮或直接关闭应用，未触发 `onBlur` 时不会保存；且自定义 ADB 路径修改后，**Dashboard 顶部的 `adbStatus` 徽章没有自动刷新**（`ipc-handlers.ts:42` 更新了 Core ADB，但只广播了 `config:updated`，`Dashboard` 未监听 `config.general.customAdbPath` 变化去 `refresh()`）。
- **根因**：
  - 受控/非受控状态混用且缺少 `useEffect([open, general.*])` 同步。
  - `Dashboard` 修改 `customAdbPath` 后未重新拉取 `getAdbStatus()`。
- **修复方案**：
  1. 在 `SettingsDrawer` 中添加 `useEffect`，当 `open` 变为 `true` 或 `general.customAdbPath` / `filePushTargetDir` / `screenshotDir` 变化时同步回本地 state。
  2. 为 `customAdb` / `fileDir` / `shotDir` 补充按 Enter 立即保存或在抽屉关闭时提交脏值，并在 `Dashboard` 的 `onUpdateGeneral` 修改 `customAdbPath` 后触发一次 `refresh()`。

---

### R1DR-011：`PinchGestureController` 存在 `Alt+拖动` 锚点固定在屏幕中心而非按下点、且滚轮捏合与双指交互存在边界缺陷

- **位置**：`desktop/src/renderer/input/pinch.ts:63-93`, `desktop/src/renderer/input/pinch.ts:95-124`, `desktop/src/renderer/input/controller.ts:86-93`
- **触发场景**：
  1. 在 `startAltDrag` 中，锚点被硬编码为屏幕中心 `sw/2, sh/2`（第 68-69 行）。如果用户把鼠标刚好放在屏幕中心附近按下 `Alt + 左键`，`dx = dy = 0`，`p1` 和 `p2` 初始完全重合在同一个坐标点，部分 Android 视图（如地图、图片查看器）会因为两点初始间距为 0 而拒绝识别为双指缩放手势，甚至产生 `NaN` 缩放比。
  2. 如果用户在已开启 `wheelPinch` 后继续移动鼠标（无按左键），`controller.ts:96` 的 `if (!this.leftDown && !this.pinch.isActive())` 会因为 `pinch.isActive()` 返回 `true`（`wheelPinchActive === true`）而把普通鼠标移动路由进 `pinch.moveAltDrag(...)`（虽然 `moveAltDrag` 内部守卫了 `if (!this.altDragging) return`，逻辑侥幸未误发，但 `handlePointerUp`（第 117 行）在 `wheelPinchActive` 期间点鼠标抬起会直接 `return`，跳过 `leftDown` 释放判断！如果用户边左键拖拽边触发滚轮捏合，抬起左键时 `leftDown` 永远卡在 `true`）。
- **根因**：
  - `PinchGestureController.isActive()` 把 `altDragging` 和 `wheelPinchActive` 混为一个布尔值，被 `controller.ts` 用来拦截 pointer 事件。
  - `startAltDrag` 未对初始半径做最小距离保护（如初始间距至少 20px）。
- **修复方案**：
  1. 拆分 `isAltDragging()` 与 `isActive()`，`handlePointerMove` 和 `handlePointerUp` 仅检查 `this.pinch.isAltDragging()`。
  2. 在 `startAltDrag` 中当 `Math.hypot(dx, dy) < 16` 时给予最小初始偏移（例如 `(16, 0)`），避免双指重合于同一点。

---

### R1DR-012：工具栏与标题栏多个交互/视觉状态存在缺陷（音量滑块边界、`screenOff` 双向回写冲突、原生 `<select>` 深色模式不可读、关闭未清理定时器）

- **位置**：`desktop/src/renderer/pages/MirrorWindow.tsx:524-540`, `desktop/src/renderer/pages/MirrorWindow.tsx:226-231, 328-334`, `desktop/src/renderer/pages/MirrorWindow.tsx:270-281`, `desktop/src/renderer/components/FloatingToolbar.tsx:88-93`, `desktop/src/renderer/components/SettingsDrawer.tsx:56-112`
- **触发场景**：
  1. **音量滑块拖到 0 时 UI 状态与持久化配置不一致**：`MirrorWindow.tsx:531-539` 中，当用户把音量滑块拖到 `0` 时，代码只调用了 `setVolume(0)`（**未调用 `setMuted(true)`**），但写进配置的是 `{ volume: 0, muted: true }`。紧接着如果用户点击静音按钮 `onToggleMute`（第 524 行），本地 `muted` 仍是 `false`，点击后会把 `muted` 设为 `true`（看起来点了静音按钮却还是静音，需要点两次才能取消静音，且取消静音后 `volume` 仍是 `0` 依然听不到声音！）。
  2. **息屏切换指令重复下发**：`MirrorWindow.tsx:332-333` 在 `toggleScreenOff` 中**既通过 WebSocket 发了 `ACTION_CMD_SCREEN_OFF`**，紧接着又调用了 `patchMirror(..., { screenOff: next })`（Go Core 的 `Session.Patch` 收到 `ScreenOff` 会**再次调用 `s.SetScreenOff`** 下发一次 `SET_DISPLAY_POWER`），造成同一操作向手机连发两次电源控制指令；且若 `patchMirror` 失败，本地 optimistic `setScreenOff(next)` 未回滚。
  3. **多处定时器在组件卸载时未清理**：`MirrorWindow.tsx:126`（传输完成 Toast 3.5s 定时器）、`MirrorWindow.tsx:146`（截屏 Toast 3.2s 定时器，快速连续截屏两次时第一次的定时器会提前把第二次 Toast 关掉）、`MirrorWindow.tsx:279`（工具栏隐藏 600ms 定时器，在组件卸载后未 `clearTimeout`）。
  4. **Windows 11 深色模式下 `SettingsDrawer` 原生 `<select>` 选项白底白字不可读**：`SettingsDrawer.tsx:59, 71, 107` 给 `<select>` 设置了 `bg-transparent` 且未给 `<option>` 或 `<select>` 指定深色背景（对比 `DeviceCard.tsx:152` 正确写了 `bg-slate-50 dark:bg-slate-800`）。在 Windows Chromium 深色模式下，`bg-transparent` 的 `<select>` 下拉弹窗会继承浅色字体与白色背景导致文字几乎不可见。
- **根因**：
  - 本地状态与持久化 payload 逻辑不一致；WS 与 REST 控制双写；缺少 ref 化 timer 管理；Tailwind 深色主题样式遗漏。
- **修复方案**：
  1. `onVolumeChange(v)` 时：若 `v === 0` 同步 `setMuted(true)`；点击 `onToggleMute` 取消静音时，若 `volume === 0` 则恢复到一个默认非零音量（如 `0.5` 或记住静音前音量 `lastNonZeroVolume`）。
  2. `toggleScreenOff` 统一只走 `patchMirror`（或仅走 WS 并由 Core 持久化），失败时回滚 UI 状态。
  3. 用 `useRef` 统一管理截屏 Toast、传输 Toast 和工具栏隐藏定时器，在重复触发和组件 unmount 时 `clearTimeout`。
  4. 给 `SettingsDrawer.tsx` 的 `<select>` 补上 `bg-white text-slate-800 dark:bg-slate-800 dark:text-slate-100`。

---

### R1DR-013：非法 Tailwind v3 工具类（`backdrop-blur-xs`、`py-0.2`）在生产 CSS 中未生成，导致遮罩毛玻璃与 FPS 徽章样式失效

- **位置**：`desktop/src/renderer/components/SettingsDrawer.tsx:39`, `desktop/src/renderer/pages/MirrorWindow.tsx:386, 472, 500`
- **触发场景**：
  - 项目使用的是 **Tailwind CSS v3.4.17**（见 `package.json:33`），v3 默认内置的 `backdrop-blur` 档位是 `none / sm / DEFAULT / md / lg / xl / 2xl / 3xl`，**不存在 `backdrop-blur-xs`**（这是 Tailwind v4 的类名），也不存在 `py-0.2`。
  - 经核查已编译产物 `desktop/out/renderer/assets/index-BATISdJm.css`，产物中仅包含 `.backdrop-blur` 和 `.backdrop-blur-sm`，`.backdrop-blur-xs` 和 `.py-0\.2` 均**完全未生成**，属于无效死类名。
- **根因**：
  - 混用了 Tailwind v4 类名与不存在的间距刻度，而 `tailwind.config.ts` 未做自定义扩展。
- **修复方案**：
  - 将 `backdrop-blur-xs` 替换为 `backdrop-blur-sm`，将 `py-0.2` 替换为 `py-0.5` 或 `py-[1px]`。

---

### R1DR-014：`Dashboard` 全局共享单一 `busy` 布尔锁且未清理卸载状态，并存在重复点击与错误 banner 不可关闭问题

- **位置**：`desktop/src/renderer/pages/Dashboard.tsx:35-58, 95-134, 206-210`
- **触发场景**：
  1. `Dashboard` 所有设备卡片和 mDNS 卡片共用同一个 `busy` 状态（`Dashboard.tsx:35, 235, 266`），且 `handlePresetChange` 和 mDNS `fillPair` 不受保护；同时如果同时点击一个慢设备（如 Wi-Fi 连接超时 5 秒），会锁死其他已就绪 USB 设备的“打开镜像”按钮。
  2. `errorBanner`（第 206-210 行）没有关闭按钮，一旦出错（比如 Wi-Fi 连接失败）会一直挂在顶部直到下次手动点刷新。
  3. 顶部刷新按钮（第 179 行）`title="Refresh"` 为硬编码英文，未接入 i18n；`MirrorWindow.tsx:401-407` 标题栏关闭按钮缺少 `title`/`aria-label`。
  4. `Dashboard.tsx:61` 在组件挂载时调用 `detectHevcHardwareSupport()`，如果用户在异步检测返回前就快速点了 Wi-Fi 设备的“打开镜像”，`hevcSupported` 此时仍为初始值 `false`，导致本应启用 HEVC 的 Wi-Fi 会话错失 HEVC。
- **根因**：
  - 粒度过粗的 `busy` 状态管理与缺失的 UI 收口细节。
- **修复方案**：
  1. 将 `busy` 改为 `busySerials: Set<string>` 按设备粒度禁用按钮。
  2. 为 `errorBanner` 增加关闭按钮；将 `Refresh` 与镜像窗关闭按钮接入 i18n 词典（同步补齐 `zh-CN.json` 与 `en-US.json`）。
  3. 在 `handleMirror` 中若 `hevcSupported` 尚未检测完成，直接 `await hevcSupportPromise` 后再调用 `openMirror`。

---

## Low

### R1DR-015：`decodeDownlinkFrame` 未保护 `JSON.parse`，恶意或损坏的 `STATS`/`ALERT` 帧会抛未捕获异常中断 WS 消息回调

- **位置**：`desktop/src/shared/protocol.ts:141-151`
- **触发场景**：
  - `decodeDownlinkFrame` 对 `FRAME_SESSION_STATS`（0x05）和 `FRAME_SESSION_ALERT`（0x06）直接调用 `JSON.parse(jsonStr)` 而无 `try/catch`。一旦收到截断或非法 UTF-8/JSON 负载，会抛出 `SyntaxError` 导致 `ws.onmessage` 抛出未捕获异常。
- **修复方案**：
  - 在 `FRAME_SESSION_STATS` 与 `FRAME_SESSION_ALERT` 分支中用 `try { ... } catch { return null }` 保护 `JSON.parse`。

---

### R1DR-016：`VideoPipeline` 仅使用 `codedWidth`/`codedHeight` 且未在异常/空帧路径做长度防护，同时 `PCMRingBuffer` 逻辑在 `pcm-worklet.ts` 中完全复制了一份存在漂移风险

- **位置**：`desktop/src/renderer/media/video-decoder.ts:129-149`, `desktop/src/renderer/media/pcm-worklet.ts:6-114`, `desktop/src/renderer/media/pcm-ring-buffer.ts:1-118`
- **触发场景**：
  1. `video-decoder.ts:129` 未检查 `annexBPayload.byteLength === 0`，空 payload 传入 `EncodedVideoChunk` 会触发解码器异常。
  2. `pcm-ring-buffer.ts` 仅被单元测试导入，而生产运行时的 `pcm-worklet.ts` 手写了一份完全重复的 JS 字符串实现。两份代码后续极易出现行为漂移（例如单元测试全绿但 worklet 存在 bug），且单元测试覆盖不到 `pcm-worklet.ts` 的真实代码。
- **修复方案**：
  1. 在 `decodeFrame` 入口增加 `if (annexBPayload.byteLength === 0) return`。
  2. 将 `pcm-ring-buffer` 的核心实现单源化（例如通过测试用 `new Function` 或独立构建脚本校验/注入，或在 `renderer-core.test.ts` 中直接对 `PCM_WORKLET_SOURCE` 注入模拟 `AudioWorkletProcessor` 进行行为测试）。

---

### R1DR-017：`main.tsx` 启动加载态缺少错误处理与深色背景适配，IPC 初始化失败时永久停留在 `"Loading..."`

- **位置**：`desktop/src/renderer/main.tsx:20-27, 61-63`, `desktop/src/renderer/index.html:2`
- **触发场景**：
  - `main.tsx:20` 的 `Promise.all([getEnv(), getConfig()])` 没有 `.catch()`，若预加载脚本异常或主进程 IPC 返回错误，Promise 成为 unhandledRejection 且页面永远停在英文硬编码的 `Loading...`。
  - 另外 `index.html` 的 `<html lang="en">` 从未随 `locale` 更新（`document.documentElement.lang = locale`），影响中文环境下的系统字体回退与无障碍读屏行为。
- **修复方案**：
  - 为初始化 `Promise.all` 增加 `.catch()` 展示可重试的错误界面；在 `main.tsx` 的 `useEffect` 中同步设置 `document.documentElement.lang = locale`。

---

### R1DR-018：`FloatingToolbar` 固定模式与悬浮模式在窄小镜像窗口下可能纵向溢出裁剪按钮

- **位置**：`desktop/src/renderer/components/FloatingToolbar.tsx:88-93, 95-211`
- **触发场景**：
  - `FloatingToolbar` 共有 14 个 `h-8`（32px）按钮 + 3 条分隔线 + 间距 + padding，总高度约 `14*32 + 13*4 + 24 ≈ 524px`。
  - 但 `window-geometry.ts` 允许横屏或缩小后的镜像窗口内容高度低至 `200px`~`400px`（`MIRROR_MIN_CANVAS_WIDTH = 260`，横屏 16:9 时画布高度仅 ~146px~260px）。
  - 当前 `containerClass` 没有设置 `max-h-full overflow-y-auto`（悬浮态 `top-1/2 -translate-y-1/2` 且父容器 `overflow-hidden`），当窗口高度小于 ~530px 时，顶部图钉按钮与底部置顶/输入模式按钮会被父容器直接裁掉，无法点击！
- **修复方案**：
  - 为 `FloatingToolbar` 容器增加 `max-h-[calc(100%-16px)] overflow-y-auto`（或紧凑布局/隐藏滚动条），同时注意音量 popover 改为基于按钮坐标的 fixed/portal 定位，避免被 `overflow-y-auto` 裁切。

---

## 已确认实现正确的关键项（无需改动）

- **Preload 文件路径解析**：`desktop/src/preload/index.ts:100` 正确使用 Electron 32+ 的 `webUtils.getPathForFile(file)`，未依赖已移除的 `File.path`。
- **VideoFrame / AudioData 内存释放**：`video-decoder.ts` 在 `closed` 分支、覆盖 `pendingFrame` 时、渲染 `finally` 块及 `dispose()` 中均正确调用了 `frame.close()`；`audio-player.ts` 在 `handleDecodedAudio` 的 `finally` 块中正确调用了 `audioData.close()`。
- **PCM 解包**：`audio-player.ts:95-109` 对 `f32-planar` 和交错 `f32` 均按平面/通道正确解包并支持单声道复制为立体声，且使用 Transferable `ArrayBuffer` 零拷贝传给 AudioWorklet。
- **二进制协议帧格式**：`desktop/src/shared/protocol.ts` 与 `core/internal/scrcpy/session.go` 的所有下行/上行帧字节布局与大端序完全对齐。
- **i18n 键值一致性**：`zh-CN.json` 与 `en-US.json` 键集合完全一致并通过单测校验。
