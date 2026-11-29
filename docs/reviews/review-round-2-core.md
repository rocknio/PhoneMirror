# PhoneMirror 第 2 轮全量代码审查报告 — 分卷 A（Go Core + 构建脚本 + 协议对齐）

- **审查日期**：2026-11-28
- **审查结论**：**`NEEDS_FIX`**（发现 **3** 项真实缺陷：0 Critical / 1 High / 2 Medium / 0 Low；第 1 轮全部 20 项修复均已复核通过，无回归）
- **审查范围**：
  - Go Core 全部源码与测试：`core/go.mod`、`core/cmd/phonemirror-core/...`、`core/internal/{adb,clipboard,errs,mdns,scrcpy,server,transfer}/...`
  - 构建与依赖脚本：`scripts/deps.lock.json`、`scripts/{fetch-deps,build-core,dev,package}.mjs`
  - 跨端契约核对：`desktop/src/shared/{protocol,types}.ts`、`desktop/src/main/{core-client,core-manager,clipboard-bridge,ipc-handlers,index}.ts`、`desktop/{electron-builder.yml,package.json}`、`docs/detailed-design.md`
- **基线验证命令实测结果**：
  - `cd /Users/rocknio/GolandProjects/PhoneMirror/core && go vet ./... && go test -race -count=1 ./... && CGO_ENABLED=0 go build ./...` — **PASS**（26 passed in 8 packages，无竞态告警）
  - `node --check /Users/rocknio/GolandProjects/PhoneMirror/scripts/*.mjs` — **PASS**

---

## 一、第 1 轮修复逐项复核（R1C-001 ~ R1C-020）

经逐行核对当前源码与回归单测，第 1 轮分卷 A 的全部 **20 项** 缺陷均已真实、完整修复，无敷衍绕过：

| 编号 | 复核结论 | 当前实现核验摘要 |
|---|---|---|
| `R1C-001` | **通过** | `core/internal/scrcpy/server.go:111` 已启用 `clipboard_autosync=true`；`ClipboardCoordinator` 保留 `imeSuppressCache` + `sessionSync` + `lastHostHash` 三重防污染与防回环；`docs/detailed-design.md:185,195` 已同步。 |
| `R1C-002` | **通过** | `scripts/deps.lock.json:6,14,21,27-28` 已修正 `platform-tools_r35.0.2-win.zip` URL 及全部 4 处官方 SHA-256 校验和；`fetch-deps.mjs` 具备格式与摘要校验。 |
| `R1C-003` | **通过** | `core/internal/scrcpy/server.go:22-24,132-142` 使用 `/data/local/tmp/phonemirror-scrcpy-<scid>.jar` 隔离路径并在失败路径带 3s 超时 `rm -f` 兜底，消除 `CleanUp.unlinkSelf()` 并发删文件竞态。 |
| `R1C-004` | **通过** | `core/internal/server/http.go:375-420` 新增按 `serial` 的 `startingSerials` in-flight 合并等待机制，单测 `TestConcurrentCreateSessionDedupAndNilTrackerControlWS` 验证 4 并发仅拉起 1 次。 |
| `R1C-005` | **通过** | `core/internal/scrcpy/session.go:545-616,764-845,870-893` 实现有界 GOP 缓存（60 帧 / 8MB）冷启动即时重放 + `EncodeResetVideo` (`17`) 1s 防抖请求 IDR。注：在 `Subscribe()` 并发路径发现 1 处与 `broadcastVideo` 的数据竞态（见 `R2C-001`）。 |
| `R1C-006` | **通过** | `core/internal/scrcpy/protocol.go:12-15,139-163,216-228` 与 `session.go:1129`、`http.go:612-617` 强制按 UTF-8 字符边界截断至 `262130` / `300` 字节，并在截断时重算哈希。 |
| `R1C-007` | **通过** | `core/internal/adb/client.go:208-233` 与 `wireless.go:137,154,181` 统一走 `HostQuery` 长度前缀协议，已彻底移除破坏缓冲区的 `Peek(4)+Discard(4)` 启发式逻辑。 |
| `R1C-008` | **通过** | `core/internal/adb/sync.go:35-83,108-114` 已为 `StatFile` 补齐 `ctx.Done()` 关闭连接、1024B 路径上限与 4GB 单文件校验；`actions.go:69-73` 的 `defer rm -f` 已加 5s 超时。 |
| `R1C-009` | **通过** | `core/internal/adb/wireless.go:19,28-81` 优先查 `wlan0` 规避 VPN/蜂窝路由，并对 `pairCode` 与 `host:port` 做字符/端口范围校验。注：按 mDNS 无线串口（`adb-..._adb-tls-connect._tcp`）调用 `DisconnectWireless` 时校验过严（见 `R2C-002`）。 |
| `R1C-010` | **通过** | `core/internal/scrcpy/session.go:1078-1086` 仅对 `pointerID == -1`（鼠标）在 DOWN/UP 设 `actionBtn = 1`，非鼠标触摸手指强制 `actionBtn = 0` 且 `buttons = 0`。 |
| `R1C-011` | **通过** | `core/internal/scrcpy/h26x.go:462-485` 正确组装 6 字节 `general_constraint_indicator_flags` 并去尾零按 `.XX` 拼接输出完整 `hvc1.*`。 |
| `R1C-012` | **通过** | `core/internal/scrcpy/session.go:108,281-284,437` 与 `desktop/src/shared/types.ts:119` 完整对齐 `pendingRestartFields`，修改 `stayAwake` 后明确返回 `["stayAwake"]`。 |
| `R1C-013` | **通过** | `core/internal/server/ws_control.go:78-96` 对 `s.tracker != nil` 判空，并调整为先非阻塞入队初始快照再注册进 `controlHub`。 |
| `R1C-014` | **通过** | `core/internal/scrcpy/session.go:921-949` 区分 `critical` 控制帧与周期性 stats，满队时逐出旧条目确保关键 `VIDEO_CONFIG`/`AUDIO_CONFIG`/`SESSION_ALERT` 不被丢弃。 |
| `R1C-015` | **通过** | `core/internal/adb/tracker.go:182-250` 引入 `probing` 去重集合并在 `trackOnce` 中异步执行 `probeDeviceMeta`，不再阻塞 `track-devices-l` 主循环。 |
| `R1C-016` | **通过** | `core/internal/mdns/discovery.go:182-209,226-312` 仅更新本包涉及记录、使用 `srv.seenAt.Unix()`、处理 `TTL==0` goodbye 包并同步回收过期 `srvMap` 与孤立 `hostIPMap`。 |
| `R1C-017` | **通过** | `scripts/fetch-deps.mjs:140-159,252-263` 写入 `.deps-version.json` 校验清单；`scripts/dev.mjs:18-32` 自动拉取缺失 `scrcpy-server.jar`；`desktop/resources/icons/*` 已齐备，`SCRCPY_SERVER_VERSION` 统一为 `'3.1'`。 |
| `R1C-018` | **通过** | `core/internal/server/http.go:246-254` 在 `writeOK` 后 `http.NewResponseController(w).Flush()` 再异步触发 `onShutdown`；`core-client.ts:166` 超时调整为 2500ms。 |
| `R1C-019` | **通过** | `core/internal/scrcpy/session.go:524-537` 检测 `CodecIDNone`/`CodecIDErr` 及未知 codecID 立即报错并触发 H.265→H.264 降级；`uhid.go:47` 按 UTF-8 安全截断名称至 `<=127B`。 |
| `R1C-020` | **通过** | `core/internal/transfer/manager.go:253,272-293` 改用 `errors.Is(err, context.Canceled)` 并淘汰超过 100 条的终态历史任务。 |

---

## 二、本轮新发现缺陷总览

| 严重度 | 数量 | 编号 |
|---|---:|---|
| **Critical** | 0 | — |
| **High** | 1 | `R2C-001` |
| **Medium** | 2 | `R2C-002`, `R2C-003` |
| **Low** | 0 | — |
| **合计** | **3** | |

---

## 三、缺陷详情

### R2C-001：`Session.Subscribe()` 在释放 `s.mu` 后才向 `sub.VideoCh` 重放缓存 GOP，与 `broadcastVideo()` 并发写入导致帧乱序/首帧花屏或解码崩溃（第 1 轮 `R1C-005` 引入的并发竞态）
- **严重度**：`High`
- **位置**：`core/internal/scrcpy/session.go:787-844, 854-894`
- **触发场景**：视频流正在高频推帧（60/120fps）时，新的 Mirror Renderer WebSocket 连接并调用 `sess.Subscribe()`。
- **根因**：
  1. `Subscribe()` 在 `788` 行持有 `s.mu.Lock()` 时**已经把 `sub` 加入 `s.subscribers`**，并复制了 `gopSnapshot` 后在 `797` 行**释放锁**。
  2. 紧接着在无锁状态下执行 `799-838` 行：先向 `sub.ControlCh` 写入 `vCfg`，再循环将 `gopSnapshot`（例如 `[IDR_1, P_2, P_3]`）写入 `sub.VideoCh`，最后在 `835` 行把 `sub.needKeyframe.Store(false)`。
  3. 如果在 `797` 行解锁后、`825-835` 行完成前，`videoReadLoop` 恰好收到新帧并调用 `broadcastVideo()`：
     - **乱序场景 A（新 IDR 到达）**：`broadcastVideo` 看到 `sub.needKeyframe == true` 且新帧是 `IDR_2`，于是将 `sub.needKeyframe` 置为 `false` 并把 `IDR_2`（以及后续 `P_2_1`）直接塞入 `sub.VideoCh` 头部；随后 `Subscribe()` 继续把旧的 `gopSnapshot`（`[IDR_1, P_2, P_3]`）追加到 `sub.VideoCh` 尾部！结果 WebCodecs `VideoDecoder` 收到的是 `IDR_2 -> P_2_1 -> IDR_1 -> P_2 -> P_3 -> P_2_2`，时间戳倒退且参考帧链彻底错乱，触发画面撕裂/花屏或 `EncodingError` 解码失败。
     - **断帧场景 B（P 帧先到达被跳过）**：`videoReadLoop` 在 `gopSnapshot` 拍摄到 `sub.needKeyframe.Store(false)` 之间发出了 `P_4`，由于此时 `sub.needKeyframe` 仍为 `true`，`broadcastVideo` 丢弃了 `P_4`；随后 `Subscribe()` 重放完 `[IDR_1, P_2, P_3]` 并把 `needKeyframe` 置为 `false`，下一帧 `P_5` 被直接送入解码器——中间缺失了 `P_4`，导致 H.264/H.265 参考帧缺失花屏直到下一个 10 秒 IDR 周期！
     - **配置乱序场景 C**：`788` 行已注册 `sub`，若解锁后立刻发生屏幕旋转触发 `broadcastControl(newVCfg)`，新的 `VIDEO_CONFIG` 可能早于 `Subscribe()` 写入的旧 `vCfg` 进入 `sub.ControlCh`，导致新配置被旧配置覆盖。
- **修复方案**：
  - 在将 `sub` 注册进 `s.subscribers[sub] = struct{}{}` **之前**（仍在持有 `s.mu.Lock()` 期间，且因为 `sub` 尚未暴露给任何其他 goroutine，对其带缓冲通道的非阻塞写入零阻塞风险），一次性完成 `vCfg` / `aCfg` / 初始 `stats` 写入 `sub.ControlCh`、`gopSnapshot` 写入 `sub.VideoCh` 并确定 `sub.needKeyframe` 初始值，**最后再**将 `sub` 加入 `s.subscribers`。
  - 由于 `videoReadLoop` 更新 `s.lastConfigFrame`、`s.gopCache` 与调用 `broadcastVideo`/`broadcastControl` 时均须经过 `s.mu`（进一步可在 `videoReadLoop` 持有 `s.mu` 更新 `gopCache` 并取 `subs` 快照，或把 `sub` 注册放在 `s.mu.Lock()` 内完成初始化写入后），即可严格保证「初始化重放」与「后续实时广播」之间零空窗、零乱序、零漏 P 帧。

---

### R2C-002：`adb.Client.DisconnectWireless` 对 Android 11+ mDNS 无线调试串口（如 `adb-XXXX._adb-tls-connect._tcp`）调用 `validateHostPort` 必然报错拒绝，导致无法断开 mDNS 无线设备
- **严重度**：`Medium`
- **位置**：`core/internal/adb/wireless.go:149-159`、`core/internal/adb/tracker.go:435-445`、`desktop/src/renderer/pages/Dashboard.tsx:147`
- **触发场景**：用户通过 Android 11+ 无线调试（mDNS 自动发现或配对连接）连上手机后，`adb devices -l` 中设备串口为 `adb-R58M123456-AbCdEf._adb-tls-connect._tcp`（或含 `._adb._tcp`），`tracker.go:436` 正确识别为 `ConnectionType = "wifi"`，Dashboard 展示「断开无线」按钮；用户点击断开时，前端传入 `device.serial`（`Dashboard.tsx:147`）。
- **根因**：
  - `DisconnectWireless`（`wireless.go:150`）调用 `validateHostPort(address, true)`。
  - 对于 mDNS 无线串口 `adb-R58M123456-AbCdEf._adb-tls-connect._tcp`，字符串不含 `:`，`validateHostPort(..., true)` 会强行拼接 `:5555` 变成 `adb-R58M123456-AbCdEf._adb-tls-connect._tcp:5555`，随后发送 `host:disconnect:adb-R58M123456-AbCdEf._adb-tls-connect._tcp:5555`。
  - 而真实 `adb` daemon 对 mDNS 无线设备执行 `host:disconnect:<serial>` 时要么接受原样 mDNS 串口、要么接受对应的 `<ip>:<port>`；拼接 `:5555` 会导致 ADB 返回 `error: no such device '...:5555'` 断开失败（并且 `DisconnectWireless` 本身也没检查 `resp` 中是否含 `error:` / `no such device`，会误返回 HTTP 200 `{disconnected: true}` 欺骗前端！）。
- **修复方案**：
  1. 在 `DisconnectWireless` 中识别 mDNS 服务串口（含 `._adb-tls-connect._tcp` / `._adb._tcp` 且无空白/控制字符），保持原样发送 `host:disconnect:<serial>` 而不拼 `:5555`；仅对非 mDNS 地址走 `validateHostPort(address, true)`。
  2. 检查 `HostQuery` 返回文本：若包含 `error:` 或 `no such device`（不区分大小写），返回 `errs.CodeWirelessConnectFailed` 错误，而不是静默返回成功。

---

### R2C-003：`adb.Client.PushReader` 在写入循环中未返回 `ctx.Err()`，导致取消「推送普通文件」任务时状态被错判为 `failed` 而非 `canceled`（`R1C-008` / `R1C-020` 遗漏路径）
- **严重度**：`Medium`
- **位置**：`core/internal/adb/sync.go:152-184`、`core/internal/transfer/manager.go:250-263`
- **触发场景**：用户向手机拖放一个较大普通文件或大 APK，在文件上传进行中（`DATA` 分片发送期间或等待 `DONE` 响应期间）点击进度条上的「取消」按钮（`DELETE /api/v1/transfers/{taskId}`）。
- **根因**：
  1. `manager.Cancel(taskID)` 取消 `ctx` 后，`PushReader` 的监控 goroutine（`sync.go:122-128`）会立即执行 `conn.Close()` 来打断正在阻塞的 `conn.Write` 或 `readSyncHeader(conn)`。
  2. 此时阻塞中的 `writeSyncHeader(conn, "DATA", ...)`（`153` 行）、`conn.Write(buf[:n])`（`156` 行）、`writeSyncHeader(conn, "DONE", ts)`（`177` 行）或 `readSyncHeader(conn)`（`181` 行）会立刻返回 `net.ErrClosed`（`"use of closed network connection"`），**而不是 `context.Canceled`**！
  3. 对比 `sync.go:131-142`（`SEND` 阶段正确检查了 `if ctx.Err() != nil { return ctx.Err() }`），`153`、`156`、`177`、`181` 行均**遗漏了 `if ctx.Err() != nil { return ctx.Err() }`**，直接用 `errs.Wrap(..., err)` 包装了 `net.ErrClosed` 返回。
  4. 结果传递到 `transfer/manager.go:253` 时，`errors.Is(err, context.Canceled)` 返回 **`false`**（因为底层 cause 是 `net.ErrClosed` 而非 `context.Canceled`）！任务最终被错误标记为 `StateFailed`（`ERR_FILE_PUSH_FAILED` 或 `ERR_APK_INSTALL_FAILED`），前端弹出红色的「传输/安装失败: use of closed network connection」报错 Toast，而不是正常的「已取消」。
- **修复方案**：
  - 在 `core/internal/adb/sync.go` 的 `PushReader` 中，凡是由 `conn` 读写返回错误处（`153`、`156`、`177`、`181` 行），均与 `132`/`138` 行保持一致：优先判断 `if ctx.Err() != nil { return ctx.Err() }` 再包装 `errs.Wrap`。
  - 补充一个真实并发取消测试：在 mock sync server 慢速读取 `DATA` 时调用 `mgr.Cancel(taskID)`，断言任务最终进入 `StateCanceled` 而非 `StateFailed`。

---

## 四、协议、并发与构建脚本深度核对确认（无异常项）

除上述 3 项真实缺陷外，其余全部模块经逐行审查确认可靠：
1. **scrcpy v3.1 线协议**：`tunnel_forward=true` 建连顺序、1B dummy byte、64B device meta、12B video meta / 4B audio meta、12B frame header、18 类控制消息与 3 类设备消息的字节布局与大端序完全准确；`EncodeResetVideo (17)`、`EncodeSetClipboard`（262130B UTF-8 安全截断）、`EncodeInjectText`（300B）、`EncodeUHIDCreate`（127B UTF-8 安全截断）全部合规。
2. **H.264 / H.265 SPS 解析**：防竞争字节 `0x03` 剔除、H.264 scaling list & crop 计算、HEVC `profile_tier_level` 位反转兼容标志与 6 字节 `general_constraint_indicator_flags` 尾零裁剪均符合 ISO/IEC 14496-15。
3. **Go Core ↔ Desktop 契约对齐**：
   - 全部 19 条 HTTP REST 路由（含 `POST /api/v1/clipboard/host-update` 新增的 `force` / `truncated` 字段、`SessionSummary.pendingRestartFields`、`displayId` / `newDisplaySpec`）在 `core/internal/server/`、`desktop/src/shared/types.ts`、`desktop/src/main/core-client.ts` 与 `clipboard-bridge.ts` 之间字段名和类型完全匹配；
   - `/ws/control` 5 类 JSON 事件与 `/ws/session/{id}/stream` 下行 `0x01..0x07`、上行 `0x10..0x16` 二进制帧逐字节一致。
4. **安全与生命周期**：强制回环地址校验、`subtle.ConstantTimeCompare` Token 鉴权、WS `Origin` 白名单、Android Shell 路径全量 `POSIXQuote` 单引号转义、`stdin EOF` 守护自动恢复息屏后退出、`CoreManager` 握手超时清理与 `scrcpy-server.jar` 前置校验均工作正常。
5. **跨平台构建与打包脚本**：`scripts/deps.lock.json`、`fetch-deps.mjs`（含 proxy-aware `curl` 回退与 `.deps-version.json` 版本校验）、`build-core.mjs`（`CGO_ENABLED=0`）、`dev.mjs`、`package.mjs`（打包前资源完备性断言）与 `desktop/electron-builder.yml` 在 macOS (`darwin-arm64`/`darwin-x64`) 和 Windows (`win32-x64` + `AdbWinApi.dll`/`AdbWinUsbApi.dll`) 路径对齐正确。
