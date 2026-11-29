# 第 3 轮全量代码 Review（Sign-off Review）— 分卷 B2（Electron Renderer）

- **审查日期**：2026-11-28
- **审查范围**：
  - 全部 `desktop/src/renderer/**/*`（共 21 个文件：入口/HTML/样式、i18n、音视频 WebCodecs 管线、输入/IME/手势/UHID、页面与组件、单测）
  - 交叉核对：`desktop/src/shared/{protocol,keymap,types}.ts`、`desktop/src/preload/index.ts`、`desktop/src/main/{index,ipc-handlers,window-manager,security}.ts`、`desktop/electron.vite.config.ts`、`desktop/out/renderer/index.html`、`core/internal/scrcpy/session.go`
  - 基线对照：`docs/reviews/review-round-2-desktop-renderer.md`、`docs/reviews/fix-plan-round-2.md`
- **构建与测试验证**：`cd /Users/rocknio/GolandProjects/PhoneMirror/desktop && pnpm run typecheck && pnpm run test && pnpm run build` 全部通过（`tsc --noEmit` 0 errors；4 个测试文件 **24/24** Vitest 全部通过；`electron-vite build` 顺利产出 `out/main`、`out/preload`、`out/renderer`）。
- **最终结论**：**`PASS`（0 findings）**

---

## 缺陷统计

| 严重级别 | 数量 | 编号 |
| --- | --- | --- |
| **Critical** | 0 | — |
| **High** | 0 | — |
| **Medium** | 0 | — |
| **Low** | 0 | — |
| **合计** | **0** | |

---

## 一、第 2 轮修复项逐项核验（R2DR-001 ~ R2DR-005）

| 编号 | 核验结论 | 精确源码核验记录 |
| --- | --- | --- |
| `R2DR-001` | **已彻底修复** | `desktop/src/renderer/components/FloatingToolbar.tsx:78-127, 175-190, 248-270` & `desktop/src/renderer/pages/MirrorWindow.tsx:75, 470-485, 703-705, 836-842`：<br>1. 定位已改为 `right: Math.round(window.innerWidth - rect.left)` 紧贴静音按钮左缘，浮层外层包裹 `pr-2` 透明悬停桥接区，彻底消除 8px 悬停断层。<br>2. 引入 `closePopoverTimer`（160ms 关闭延迟），按钮与弹窗 `onMouseEnter` 均执行 `clearCloseTimer()` + `onPopoverInteract?.(true)`，移出时通过 `scheduleClosePopover()` 延迟关闭并释放 `onPopoverInteract?.(false)`，旧的死代码 `if (!volumePopoverPos)` 已移除。<br>3. `useEffect([visible, audioSupported, closePopoverNow])` 在工具栏隐藏或音频不可用时立即清理定时器并关闭弹窗；卸载 `useEffect` 清理 `closePopoverTimer`，`onScroll={closePopoverNow}` 同步关闭，无定时器或孤立浮层泄漏。<br>4. `MirrorWindow` 通过 `popoverActiveRef` 在音量弹窗活跃期间取消 `hideToolbarTimer` 并阻止舞台 `onMouseLeave` 隐藏非固定工具栏，交互闭环完整。 |
| `R2DR-002` | **已彻底修复** | `desktop/src/renderer/pages/MirrorWindow.tsx:48, 68, 214-224, 292-315, 327-353, 389-447, 761-799` & `desktop/src/main/ipc-handlers.ts:102-159, 259-276`：<br>1. H.265 降级触发时（`MirrorWindow.tsx:327-353`）立即置 `wsAutoRetryPausedRef.current = true` 并关闭当前 `wsRef.current`，`connectWS` 与 `ws.onclose` 均检查 `wsAutoRetryPausedRef.current`，彻底杜绝降级期间旧 WS 404 刷屏重试；`fallbackH264` 失败 `.catch()` 正确复位 `hevcFallbackTriggered.current = false` 与 `wsAutoRetryPausedRef.current = false`，并设置 `ERROR` 状态与错误提示，支持清洁重试。<br>2. `handleManualReconnect`（`MirrorWindow.tsx:293-315`）带 `reconnectingManual` 防重入与 `try/catch`：先调 `reconnectMirror(activeSessionIdRef.current)`，Main 侧 `ipc-handlers.ts:259-276` 在 Go Core 返回 404/`ERR_NOT_FOUND` 时自动调用 `rebuildMirrorSession` 重建并 `rebindMirrorSession`；若 `reconnectMirror` 因非 404 失败，渲染端再回退调用 `fallbackH264` 兜底重建并更新 `activeSessionId`/`wsUrl`，双层失败时恢复 `ERROR` 与 `sessionError` 反馈，无未处理 Rejection、无死锁。<br>3. `onCoreRestarted`（`MirrorWindow.tsx:214-224`）正确更新 `activeSessionId`、`activeSessionIdRef`、`wsUrl` 并复位 `hevcFallbackTriggered` 与 `wsAutoRetryPausedRef`；`handleManualReconnect` 与 `onCoreRestarted` 均写入相同 `sessionId`/`wsUrl`，React 状态合并安全且无重复重建。 |
| `R2DR-003` | **已彻底修复** | `desktop/src/renderer/input/controller.ts:49-51, 250-283, 312-316, 356-376` & `desktop/src/renderer/renderer-core.test.ts:245-288`：<br>1. 引入 `pasteGeneration` 与 `activePasteCount`：当 `activePasteCount > 0` 时直接丢弃并发/自动重复（`e.repeat`）的 `Cmd/Ctrl+V`，杜绝覆盖 `pendingPasteKeyUp` 或 `UP` 抢跑。<br>2. `onPreflightPaste()` 位于 `try / catch / finally` 内：无论 resolve 还是 reject，`finally` 在 `gen === this.pasteGeneration && this.activePasteCount > 0` 时必然递减归零；若中途触发 `releaseAll()`/`dispose()`，`pasteGeneration++` 且 `activePasteCount = 0`，过期回调在 `if (gen !== this.pasteGeneration) return` 处静默退出，不触碰新一轮计数且绝不发出孤立 `ACTION_DOWN` 或污染 `pressedHybridKeys`。<br>3. 实测验证：连续快速粘贴、异常 reject、异步飞行中失焦三类路径下 `activePasteCount` 均严格归零且不会卡死；`renderer-core.test.ts:245-288` 单测覆盖并通过。 |
| `R2DR-004` | **已彻底修复** | `desktop/src/renderer/pages/MirrorWindow.tsx:89-95, 262-290, 318-468`：<br>1. `liveDevicePref` 实时从响应式 `config.devices[bootstrap.device.deviceKey] ?? bootstrap.devicePref` 读取，`deviceTitle` 同步驱动标题栏渲染（第 669 行）及 `deviceTitleRef`（供 `handleScreenshot` 命名使用，第 265 行），运行中修改别名即时生效。<br>2. `handleScreenshot` 已封装至 `handleScreenshotRef`（第 287-290 行），`MirrorInputController` 的 `onScreenshotShortcut` 通过 `handleScreenshotRef.current()` 调用（第 377 行），主媒体管线 `useEffect` 依赖数组精简为 `[bootstrap, wsUrl, sendBinary, focusIMEProxy]`（第 468 行），配置/别名变化绝不触发音视频管线和 WebSocket 重建。 |
| `R2DR-005` | **已彻底修复** | `desktop/src/renderer/components/TransferToast.tsx:26-41, 46, 54-97`、`desktop/src/renderer/pages/MirrorWindow.tsx:507-521`、`desktop/src/renderer/i18n/{zh-CN,en-US}.json`：<br>1. `TransferToast` 完整覆盖 `TransferTask['state']` 全部 5 种状态（`pending` / `running` / `completed` / `canceled` / `failed`）：`canceled` 显示灰色 `Slash` 图标、灰色进度条与 `transfer.canceled` 文案，`pending` 显示 `transfer.pending` 文案且 `canCancel = running || pending` 允许取消排队任务。<br>2. `MirrorWindow.handleDrop` 在 `files.length > 0 && paths.length === 0` 时弹出失败 Toast 展示 `mirror.dropUnsupported`，不再静默吞掉虚拟/非本地文件拖放。<br>3. `zh-CN.json` 与 `en-US.json` 键集合完全一致（113 个 key），已由 `renderer-core.test.ts:328-335` 自动化校验通过。 |

---

## 二、全量 Renderer 模块复查记录

1. **WebCodecs 视频管线（`media/video-decoder.ts`）**：
   - 使用标准 W3C WebCodecs Annex-B 配置（省略 `description`），无非标准键；`configure()` 缓存 `configAnnexB`，关键帧缺失参数集前缀（H.264 NAL 7 / H.265 NAL 32/33）时自动补拼。
   - H.264 解码错误或 `decode()` 异常后按指数退避自动重建解码器；H.265 失败准确回调 `onHevcFallbackNeeded()`。
   - `VideoFrame.close()` 在 `closed` 分支、覆写 `pendingFrame`、`renderPendingFrame()` 的 `finally`、`resetForReconnect()`、`dispose()` 全部路径均无泄漏；`recoverTimer` 与 `rafId` 在 `dispose()` 清理完整。
2. **WebCodecs 音频管线（`media/audio-player.ts`, `pcm-worklet.ts`, `pcm-ring-buffer.ts`）**：
   - `loadWorkletModule` 优先 `data:application/javascript;base64,...` 并回退 `blob:` URL，配合 `desktop/out/renderer/index.html:4` 实测产物 CSP（`script-src 'self' blob: data:; worker-src 'self' blob: data:; connect-src 'self' ws://127.0.0.1:*`）完全兼容生产 `file://` 与开发态。
   - `initPromise` 失败自动清空并回滚 `cleanupContextOnly()`；`await` 后检测 `this.closed` 防销毁竞态；`AudioData.close()` 在 `finally` 保证释放；`AudioDecoder` 异常自动退避重建；15ms 线性 gain ramp 与 `muteUnfocusedAudio` 策略无爆音。
   - `PCM_WORKLET_SOURCE` 经 `renderer-core.test.ts:290-325` 直接执行验证，40ms priming / 80ms 高水位裁剪 / underrun 淡出与 `PCMRingBuffer` 一致。
3. **输入、手势、IME 与 UHID（`input/controller.ts`, `input/pinch.ts`, `shared/keymap.ts`, `shared/protocol.ts`）**：
   - `PinchGestureController` 拆分 `isAltDragging()` 与 `isActive()`，保证最小 `16px` 初始间距，`cancelAltDrag()` 与 `endWheelPinch()` 在 `pointercancel` / `blur` / `dispose()` 均释放双指触点与定时器。
   - 中文 IME 组合输入（`compositionstart`/`compositionend`）、非组合中文标点（`NON_ASCII_RE` 抑制物理 `KEY_EVENT` + `handleProxyTextInput` 过滤 `insertCompositionText`/`insertFromComposition` 防双发）及 UHID 8 字节 HID 报告编码均准确，与 `shared/protocol.ts`、`shared/keymap.ts` 字节布局严格一致。
4. **页面、组件、生命周期与样式（`main.tsx`, `pages/Dashboard.tsx`, `components/{DeviceCard,SettingsDrawer,WirelessPairModal,RomPermissionGuide}.tsx`, `theme/styles.css`）**：
   - `main.tsx` 初始化失败具备可重试错误页，并实时同步 `.dark` 类与 `document.documentElement.lang`。
   - `Dashboard` 使用按设备/mDNS 粒度的 `busyKeys`、`mountedRef` 防卸载后 `setState`、清理全部 IPC 监听、`customAdbPath` 更新后自动刷新。
   - `SettingsDrawer`、`WirelessPairModal`、`DeviceCard`、`RomPermissionGuide` 状态同步、暗色模式 `<select>` 对比度与无障碍属性齐全；核验编译产物 `out/renderer/assets/index-CVDq2fYk.css`，无残留非法 Tailwind 类名（`backdrop-blur-sm`、`pr-2`、`z-50` 均已有效生成）。
   - `preload/index.ts` 与 `main/ipc-handlers.ts` 所有 Renderer 调用通道签名、参数与返回类型 100% 匹配，`webUtils.getPathForFile` 正确桥接。

---

## 三、验证命令与输出摘要

```text
$ cd /Users/rocknio/GolandProjects/PhoneMirror/desktop && pnpm run typecheck && pnpm run test && pnpm run build

> tsc --noEmit          -> PASS (0 errors)
> vitest run            -> PASS (4 test files, 24/24 tests passed)
  - src/shared/protocol.test.ts (4 tests)
  - src/shared/geometry-and-keymap.test.ts (6 tests)
  - src/renderer/renderer-core.test.ts (8 tests)
  - src/main/main-core.test.ts (6 tests)
> electron-vite build   -> PASS
  - out/main/index.js (70.40 kB)
  - out/preload/index.js (3.74 kB)
  - out/renderer/index.html (0.67 kB, 顶部含生产 CSP <meta>)
  - out/renderer/assets/index-CVDq2fYk.css (34.38 kB)
  - out/renderer/assets/index-C9o-oxrf.js (778.20 kB)
```

---

## 签收结论

第 2 轮全部 5 项缺陷（`R2DR-001` ~ `R2DR-005`）均已彻底修复并通过回归核验；对 `desktop/src/renderer/**/*` 及相关跨层契约的全量复查未发现任何新的真实缺陷。

**Sign-off Verdict：`PASS`（0 findings）**
