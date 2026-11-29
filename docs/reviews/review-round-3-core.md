# PhoneMirror 第 3 轮全量代码审查报告（Sign-off Review）— 分卷 A（Go Core + 构建脚本 + 协议对齐）

- **审查日期**：2026-11-28
- **审查结论**：**`PASS`（0 findings：0 Critical / 0 High / 0 Medium / 0 Low）**
- **审查范围**：
  - Go Core 全部源码与测试：`core/go.mod`、`core/cmd/phonemirror-core/{main,main_test}.go`、`core/internal/{adb,clipboard,errs,mdns,scrcpy,server,transfer}/*.go`
  - 构建与依赖脚本：`scripts/deps.lock.json`、`scripts/{fetch-deps,build-core,dev,package}.mjs`
  - 跨端契约核对：`desktop/src/shared/{protocol,types}.ts`、`desktop/src/main/{core-client,core-manager}.ts`
  - 第 2 轮基线对照：`docs/reviews/review-round-2-core.md`、`docs/reviews/fix-plan-round-2.md`

---

## 一、验证命令实测结果

| 验证项 | 执行命令 | 实测结果 |
|---|---|---|
| Go 静态检查 + 竞态单测 + 纯静态构建 | `cd /Users/rocknio/GolandProjects/PhoneMirror/core && go vet ./... && go test -race -count=1 ./... && CGO_ENABLED=0 go build ./...` | **PASS**（29/29 passed in 8 packages，无 `-race` 竞态告警，零 warning） |
| Node 构建/依赖脚本语法检查 | `node --check /Users/rocknio/GolandProjects/PhoneMirror/scripts/*.mjs` | **PASS**（全部 4 个 `.mjs` 脚本通过语法检查） |
| 依赖锁清单格式与 SHA-256 校验 | `node /Users/rocknio/GolandProjects/PhoneMirror/scripts/fetch-deps.mjs --platform=all --dry-run` | **PASS**（`scrcpy v3.1` + `adb r35.0.2` 3 平台校验格式通过） |

---

## 二、第 2 轮修复专项深度核验（R2C-001 ~ R2C-003）

### 1. `R2C-001`：`Session.Subscribe()` 原子回放 + `videoReadLoop` 同锁同步扇出 — **通过（无死锁、无慢消费者阻塞、无帧乱序）**
- **核查位置**：`core/internal/scrcpy/session.go:567-624, 768-888`、`core/internal/server/ws_stream.go:30-109`
- **线性一致性核验**：
  - `Subscribe()`（`783-847`）在持有 `s.mu.Lock()` 且**尚未把 `sub` 加入 `s.subscribers`** 之前，先向新建的 `sub.ControlCh`（容量 32）写入最新 `lastConfigFrame`、`lastAudioConfig` 与初始 `stats`，再将 `s.gopCache`（最大 60 帧 ≤ `cap(sub.VideoCh)=64`）完整写入 `sub.VideoCh` 并设置 `sub.needKeyframe.Store(false)`，最后才在 `839` 行执行 `s.subscribers[sub] = struct{}{}` 后解锁。
  - `videoReadLoop` 处理配置帧（`568-577`）与媒体帧（`602-617`）时，均在同一把 `s.mu.Lock()` 内完成 `lastConfigFrame`/`gopCache` 更新与 `broadcastControlLocked`/`broadcastVideoLocked` 扇出；`requestVideoResetDebounced()` 在 `s.mu.Unlock()` 之后调用（`621-623`、`842-844`），避免重入锁。
  - 结果：任何新订阅者看到的必然是「历史配置 + 严格连续的 GOP 前缀（首帧必为 IDR） + 紧随其后的实时帧」，不存在 `R2C-001` 的 IDR 乱序、漏 P 帧或新旧 `VIDEO_CONFIG` 倒挂窗口。
- **死锁与慢消费者阻塞专项核验**：
  - **无锁顺序环**：`s.mu` 临界区内仅执行纯内存操作与**带 `default` 的非阻塞 channel 读写**，不调用 `sendControl()`（不碰 `s.ctrlWriteMu`）、不触发外部回调 `OnStateChanged`/`OnWarning`、不进行任何网络 I/O。`requestVideoResetDebounced()` 通过异步 goroutine 写控制 socket，彻底隔离 `s.mu` 与 `s.ctrlWriteMu`。
  - **无持锁阻塞慢消费者**：`broadcastVideoLocked()`（`857-888`）与 `broadcastControlLocked()`（`916-937`）中每个 `sub.VideoCh` / `sub.ControlCh` 写入与淘汰读取均带有 `default:` 分支，绝对不会阻塞在慢消费者 channel 上，从而不会拖慢整个 `videoReadLoop` 或饿死其他订阅者。
  - **满队退化安全**：当某慢消费者 `sub.VideoCh` 满时，非关键帧直接置 `sub.needKeyframe.Store(true)` 并返回 `needReset=true`（1s 防抖请求新 IDR），关键帧先非阻塞丢弃 1 条旧帧再重试写入；`broadcastControlLocked` 对关键帧先非阻塞逐出最旧条目再重试写入，确保配置与告警帧优先保留。
  - **注**：在 `Subscribe()` 持锁期间执行 1 次小型 `json.Marshal`（6 字段）与最多 60 次非阻塞 channel send，开销为微秒级，仅发生在镜像窗口建连瞬间，无实际吞吐影响。
- **回归单测**：`TestSubscribeConcurrentWithVideoBroadcastStrictOrdering`（`scrcpy_test.go:512-589`）在 `-race` 下通过。

### 2. `R2C-002`：`adb.Client.DisconnectWireless` mDNS 串口、IPv6/主机名与错误响应解析 — **通过**
- **核查位置**：`core/internal/adb/wireless.go:28-53, 148-187`、`core/internal/adb/tracker.go:435-445`
- **边界核验**：
  - **Android 11+ mDNS 无线串口**：`isMDNSWirelessSerial()`（`148-159`）对不含空白与控制字符、包含 `._adb-tls-connect._tcp` 或 `._adb._tcp` 的串口放行，原样发送 `host:disconnect:<serial>`，不再错误追加 `:5555`；与 `tracker.go:436` 的 `inferConnectionType()` 判定保持完全一致。
  - **IPv4 / 主机名 / IPv6 / 带端口地址**：非 mDNS 路径走 `validateHostPort(trimmed, true)`（`28-53`）：
    - 裸 IPv4 或域名（无 `:`）自动 `net.JoinHostPort(addr, "5555")`；
    - `host:port` 与 `[ipv6]:port` 经 `net.SplitHostPort` 解析并校验端口 `[1, 65535]` 后由 `net.JoinHostPort` 规范化输出；
    - 拒绝空白/控制字符（防命令注入）、空 host、非法端口及未带方括号的歧义裸 IPv6（ADB 要求 IPv6 采用 `[addr]:port` 形式）。
  - **ADB 文本响应校验**：`DisconnectWireless`（`182-186`）同时检查 `HostQuery` 协议层 `FAIL` 与文本响应中的 `error:`、`no such device`、`cannot disconnect`（大小写不敏感），失败时统一返回 `errs.CodeWirelessConnectFailed`（HTTP 502），杜绝静默返回 200 `{disconnected: true}`。
- **回归单测**：`TestDisconnectWirelessSupportsMDNSSerialAndChecksErrors`（`client_test.go:410-437`）在 `-race` 下通过。

### 3. `R2C-003`：`adb.Client.PushReader` 全错误路径 `ctx.Err()` 判定与无死锁核验 — **通过**
- **核查位置**：`core/internal/adb/sync.go:104-215`、`core/internal/transfer/manager.go:112-263`、`core/internal/adb/actions.go:65-81`
- **全路径核验**：
  - `PushReader` 在 `121-129` 行启动 cancel 监听 goroutine（`select { case <-ctx.Done(): _ = conn.Close(); case <-done: }`）并 `defer close(done)`，所有返回路径均会关闭 `done`（不会 goroutine 泄漏），且 `conn.Close()` 幂等无死锁。
  - 逐分支核查全部 7 处可能受 `conn.Close()` 或 `ctx` 取消影响的错误返回点：
    1. `SEND` header 写入（`131-136`）→ 检查 `ctx.Err() != nil` 返回 `ctx.Err()`；
    2. `SEND` path 写入（`137-142`）→ 检查 `ctx.Err() != nil` 返回 `ctx.Err()`；
    3. 循环头部（`148-150`）→ 检查 `ctx.Err() != nil` 返回 `ctx.Err()`；
    4. `DATA` header 写入（`153-158`）→ 检查 `ctx.Err() != nil` 返回 `ctx.Err()`；
    5. `DATA` chunk 写入（`159-164`）→ 检查 `ctx.Err() != nil` 返回 `ctx.Err()`；
    6. `src.Read` 报错（`174-179`）→ 检查 `ctx.Err() != nil` 返回 `ctx.Err()`；
    7. `DONE` header 写入（`186-191`）与 `readSyncHeader` 读状态（`193-199`）→ 检查 `ctx.Err() != nil` 返回 `ctx.Err()`；
  - 补充核查 `OpenService` / `Shell`（`PushPaths` 的 `mkdir -p` 与 `InstallAPK` 的 `pm install`）：`OpenService` 的 `dial` 与 `Shell` 的 `io.ReadAll` 均在取消时返回（或包装）`context.Canceled`，经 `errs.AppError.Unwrap()` 与 `transfer.Manager.failOrCancel` 的 `errors.Is(err, context.Canceled)`（`manager.go:253`）正确转入 `StateCanceled`。
  - 补充核查 `InstallAPK` 取消清理：`actions.go:69-73` 使用 `context.WithoutCancel(ctx)` + 5s 超时执行 `rm -f` 清理远端临时 APK，不会因父 `ctx` 已取消而残留 `/data/local/tmp/phonemirror_*.apk`。
- **回归单测**：`TestCancelInFlightFilePushTransitionsToCanceled`（`manager_test.go:144-230`）在 `-race` 下通过。

---

## 三、全量模块复查核验摘要

经逐文件通读全部 Go Core 源码、构建脚本与 Electron 侧协议文件，未发现任何真实缺陷或回归：

1. **进程入口与安全边界（`core/cmd/phonemirror-core/main.go`、`core/internal/server/http.go`、`ws_control.go`）**：
   - 仅允许回环监听地址（`127.0.0.1` / `localhost` / `::1`）；`PHONEMIRROR_AUTH_TOKEN` 长度 ≥ 16 且使用 `subtle.ConstantTimeCompare` 鉴权；WS 校验 `Origin` 白名单。
   - `stdin EOF` 监控与 `SIGINT`/`SIGTERM` 共用 `sync.Once` 触发优雅退出，并在退出前调用 `appSrv.CloseAllSessions()` 显式发送 `SET_DISPLAY_POWER(on=1)` 恢复手机屏幕；`POST /api/v1/shutdown` 先 `Flush()` 响应再异步关闭。
   - `handleCreateSession` 使用 `startingSerials` 合并同设备并发建连请求，无 TOCTOU 竞态。
2. **ADB 协议、守护与设备追踪（`core/internal/adb/*`）**：
   - 严格遵循 `EnsureDaemon` 零侵入复用已有守护进程原则；`HostQuery` 全量使用标准 4 字节十六进制长度前缀协议。
   - `Tracker.applySnapshot` 使用 `probing` 去重异步探测 `deviceMeta`，不阻塞 `host:track-devices-l` 主事件流；断开设备及时清理 `metaCache`。
   - Android Shell 路径全部经 `POSIXQuote` 单引号转义；`StatFile`、`Shell`、`ExecBinary` 均完整支持 `ctx` 取消打断。
3. **scrcpy v3.1 协议与编解码（`core/internal/scrcpy/*`）**：
   - 隔离远端 jar 路径 `/data/local/tmp/phonemirror-scrcpy-<scid>.jar` 并在启动失败时清理；`clipboard_autosync=true` 正常开启。
   - 视频/音频元信息、帧标志位（`PacketFlagConfig` / `PacketFlagKey`）、18 类控制消息与 3 类设备消息的字节布局与大端序准确；H.264/H.265 SPS 解析（防竞争 `0x03` 剥离、HEVC 位反转兼容标志与 6 字节 constraint 尾零裁剪）符合标准。
   - 所有长度上限（`MaxClipboardTextBytes=262130`、`MaxInjectTextBytes=300`、UHID 名称 `127B`）均采用 UTF-8 字符边界安全截断。
4. **剪贴板协调、mDNS 与传输管理（`core/internal/{clipboard,mdns,transfer}/*`）**：
   - `ClipboardCoordinator` 三重不变量（IME 抑制缓存不写 `lastHostHash`、会话开关隔离、主机哈希去重）与 `Force`/`Preflight` 同步路径完整严密。
   - `mdns.Discovery` 正确处理 DNS 压缩指针环保护、TTL=0 goodbye 包、按本包触发记录增量更新以及过期 `srvMap`/`hostIPMap` 回收。
   - `transfer.Manager` 并发取消与终态任务上限裁剪（100 条）无泄漏。
5. **跨端协议与构建脚本对齐（`desktop/src/shared/{protocol,types}.ts`、`desktop/src/main/{core-client,core-manager}.ts`、`scripts/*`）**：
   - 19 条 HTTP REST 路由、请求/响应 JSON 字段、错误码/告警码枚举、`/ws/control` 5 类事件、`/ws/session/{id}/stream` 上下行全部二进制帧 opcode 与字段偏移（含大端序与 `ACTION_CMD_*` 1..10）在 Go Core 与 Electron TypeScript 之间逐一完全匹配。
   - `scripts/deps.lock.json`、`fetch-deps.mjs`、`build-core.mjs`、`dev.mjs`、`package.mjs` 与 `CoreManager` 路径约定（`desktop/resources/{scrcpy,bin/<platform>,icons}`）及 `SCRCPY_SERVER_VERSION = '3.1'` 完全一致。

---

## 四、最终签核结论

**`PASS`（0 findings）** — 第 2 轮全部 3 项修复（`R2C-001`、`R2C-002`、`R2C-003`）均彻底正确且无回归或新引入缺陷，Go Core、构建脚本与跨端协议契约满足发布质量标准。
