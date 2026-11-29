# PhoneMirror 第 1 轮全量代码审查报告 — 分卷 A（Go Core + 构建脚本 + 协议对齐）

- **审查日期**：2026-11-28
- **审查范围**：`core/` 全部 Go 源码与单元测试、`scripts/*.mjs`、`scripts/deps.lock.json`、以及 `desktop/src/shared/{protocol,types}.ts`、`desktop/src/main/{core-client,core-manager,ipc-handlers,clipboard-bridge,index}.ts`、`desktop/electron-builder.yml` 协议与资源路径交叉核对
- **验证基线**：`cd core && go vet ./... && go test -race -count=1 ./...` 全部通过（17 tests / 8 packages，无竞态告警）
- **上游协议对照基线**：`Genymobile/scrcpy` tag `v3.1`（`Options.java`、`DesktopConnection.java`、`Server.java`、`Streamer.java`、`ControlMessageReader.java`、`DeviceMessageWriter.java`、`Controller.java`、`CleanUp.java`）及 Google Android SDK `dl.google.com/android/repository/` 实测响应

---

## 缺陷总览

| 严重度 | 数量 | 编号 |
|---|---:|---|
| **Critical** | 3 | `R1C-001`, `R1C-002`, `R1C-003` |
| **High** | 7 | `R1C-004`, `R1C-005`, `R1C-006`, `R1C-007`, `R1C-008`, `R1C-009`, `R1C-010` |
| **Medium** | 7 | `R1C-011`, `R1C-012`, `R1C-013`, `R1C-014`, `R1C-015`, `R1C-016`, `R1C-017` |
| **Low** | 3 | `R1C-018`, `R1C-019`, `R1C-020` |
| **合计** | **20** | |

---

## Critical 级缺陷

### R1C-001：`clipboard_autosync=false` 导致「手机 → 电脑」双向剪贴板同步完全失效
- **严重度**：`Critical`
- **位置**：`core/internal/scrcpy/server.go:119`（及 `docs/detailed-design.md:185, 195`）
- **触发场景**：开启双向剪贴板同步（默认 `clipboardSync=true`），用户在手机上复制任意文字。
- **根因**：
  - `BuildServerCommand` 固定传参 `clipboard_autosync=false`。
  - 对照 `scrcpy v3.1` 上游 `Controller.java:117-138`，当 `clipboard_autosync=false` 时，服务端**完全不会**向 Android `ClipboardManager` 注册 `IOnPrimaryClipChangedListener`，因此用户在手机上复制文本时，`scrcpy-server` **永远不会**向控制通道发送 `DeviceMsgClipboard (0)`。
  - `Controller.java:560` 仅在客户端主动发送 `ControlMsgGetClipboard (8)` 时才会读取一次剪贴板，而 Go Core 从未发送过 `ControlMsgGetClipboard`。
  - 相反，开启 `clipboard_autosync=true` 时，`Controller.java:124` 与 `570-572` 自带 `isSettingClipboard` 标志抑制同步回声，且即便厂商 ROM 异步回调触发了回声，PhoneMirror 自己的 `ClipboardCoordinator`（`imeSuppressCache` + `lastHostHash`）本就是为消费 `DeviceMsgClipboard` 并精准过滤回声而设计的。
- **修复方案**：
  - 将 `core/internal/scrcpy/server.go:119` 改为 `"clipboard_autosync=true"`（保留 `ClipboardCoordinator` 的 `imeSuppressCache`、`sessionSync` 开关和 `lastHostHash` 防回环三重隔离，从而既能让「手机 → 电脑」真正工作，又保证中文 IME 注入不污染宿主机剪贴板和暂停同步生效）。

---

### R1C-002：`scripts/deps.lock.json` 中全部 SHA-256 校验和与上游真实文件不匹配，且 Windows platform-tools URL 返回 404
- **严重度**：`Critical`
- **位置**：`scripts/deps.lock.json:5-6, 13-14, 20-21, 27-28`
- **触发场景**：任意开发者或 CI 运行 `node scripts/fetch-deps.mjs --platform=current|all` 或 `node scripts/package.mjs`。
- **根因**：实测对照上游官方源，存在两类阻断性错误：
  1. **Windows URL 错误（HTTP 404）**：Google 官方 Windows 压缩包文件名后缀是 `-win.zip` 而非 `-windows.zip`：
     - 锁文件值：`https://dl.google.com/android/repository/platform-tools_r35.0.2-windows.zip` → 实测 `HTTP 404`。
     - 正确 URL：`https://dl.google.com/android/repository/platform-tools_r35.0.2-win.zip` → 实测 `HTTP 200`（6,700,829 字节）。
  2. **所有 SHA-256 均为错误/占位值，必触发校验失败退出**：
     - `scrcpy-server-v3.1`（上游 `SHA256SUMS.txt`）：
       - 锁文件：`95177f18b6202fb2fb26c0c8f2b222382b6f6a3b5514e046489a39988296215c`
       - 真实值：`958f0944a62f23b1f33a16e9eb14844c1a04b882ca175a738c16d23cb22b86c0`
     - `platform-tools_r35.0.2-darwin.zip`：
       - 锁文件：`542516e07f1e780c42a225537c268b382829064a162a3a7b4f7999a370671574`
       - 真实值：`1820078db90bf21628d257ff052528af1c61bb48f754b3555648f5652fa35d78`
     - `platform-tools_r35.0.2-win.zip`：
       - 锁文件：`52014c992c3e9053159160a388005471c74423f445a1e93f601d8f3437645e4c`
       - 真实值：`2975a3eac0b19182748d64195375ad056986561d994fffbdc64332a516300bb9`
- **修复方案**：
  - 将 `win32-x64.url` 修正为 `https://dl.google.com/android/repository/platform-tools_r35.0.2-win.zip`。
  - 将 4 处 `sha256` 更新为上述实测官方 SHA-256 值，并在 CI/本地跑通 `node scripts/fetch-deps.mjs --platform=all` 验证。

---

### R1C-003：`Session.LaunchServer` 未等待首条视频元数据且 `CleanUp.unlinkSelf()` 会立刻删除共享路径 `phonemirror-scrcpy-server.jar`，导致多设备并发启动或快速重连失败
- **严重度**：`Critical`
- **位置**：`core/internal/scrcpy/server.go:22, 69-93, 140-146`
- **触发场景**：
  1. 同一台手机并发/快速重连（或前一个 `scrcpy-server` 正在初始化）时，或查看热启动逻辑预期。
  2. 更关键的是 `EnsureServerJar` 校验完跳过推送后，`scrcpy-server` 启动瞬间 `CleanUp.main` 会调用 `CleanUp.unlinkSelf()`（`scrcpy v3.1 CleanUp.java:162-168`：`new File(Server.SERVER_PATH).delete()`），将 `/data/local/tmp/phonemirror-scrcpy-server.jar` 从设备文件系统直接删除。
  3. 当两台并发请求（或重试期间）同时操作同一固定路径 `/data/local/tmp/phonemirror-scrcpy-server.jar`：进程 A 的 `CleanUp.unlinkSelf()` 会在进程 B 刚执行 `EnsureServerJar` 推送完成、尚未加载 `CLASSPATH` 类之前把 jar 删掉，导致 `app_process` 直接报 `ClassNotFoundException: com.genymobile.scrcpy.Server` 启动失败；且单会话重连时由于文件已被删，`EnsureServerJar` 的热启动复用逻辑也实际失效。
- **根因**：`scrcpy-server` 在 `cleanup=true` 时会在子进程启动后立即 `unlink(SERVER_PATH)`（依赖已打开的 fd 继续运行）。使用全局固定路径 `RemoteServerJarPath` 与该语义冲突。
- **修复方案**：
  - 若保持 `cleanup=true`（必须保持以保证异常断开恢复屏幕），则每次启动使用带 `scid` 的唯一远程路径 `/data/local/tmp/phonemirror-scrcpy-<scid>.jar` 推送（约 70KB，USB 推送耗时 <15ms），由 `scrcpy-server` 自己的 `CleanUp.unlinkSelf()` 自动安全清理，彻底杜绝并发删文件竞争；或在会话失败退出路径中顺手 `rm -f` 该路径兜底。

---

## High 级缺陷

### R1C-004：`POST /api/v1/sessions` 存在 TOCTOU 并发竞态，同设备并发请求会泄漏孤儿 `scrcpy.Session` 与重复启动 `scrcpy-server`
- **严重度**：`High`
- **位置**：`core/internal/server/http.go:365-438`
- **触发场景**：用户快速双击「开始投屏」，或「单机自动弹窗」与手动点击/托盘点击几乎同时触发同一 `serial` 的 `POST /api/v1/sessions`。
- **根因**：
  - `365-382` 行持有 `RLock` 检查 `serialToSession[req.Serial]` 后释放锁，在无锁状态下执行 `sess.Start(r.Context())`（耗时数百毫秒至数秒），随后 `434-437` 行直接覆盖 `s.serialToSession[req.Serial] = sessionID` 并写入 `s.sessions[sessionID]`。
  - 若两个并发请求同时通过 `366` 行检查：两者都会在手机上启动各自的 `scrcpy-server` 进程与全部 socket；后完成的请求覆盖 `serialToSession[serial]`，先完成的会话从 `serialToSession` 失联但仍留在 `s.sessions` 中持续运行、占用手机编码器（多数 Android 手机硬件编码器/VirtualDisplay 并发数受限，会直接导致画面卡死或异常断开）。
- **修复方案**：
  - 为每个 `serial` 增加 in-flight 启动锁（或占位 `starting` 状态），确保同一 `serial` 同一时刻只执行一次启动流程；第二路请求等待首路完成并复用其会话，或在 `434` 行加锁二次检查：若已有活跃会话则立刻关闭新创建的 `sess` 并返回已有会话。

---

### R1C-005：新订阅者在 `Subscribe()` 与首帧关键帧到达之间缺少主动触发关键帧机制，且 `broadcastVideo` 在满队列时驱逐关键帧/设置 `needKeyframe` 存在解码断档与长达 10 秒黑屏
- **严重度**：`High`
- **位置**：`core/internal/scrcpy/session.go:319, 709-753, 762-797`
- **触发场景**：
  1. **常规冷启动必现概率极高**：`POST /api/v1/sessions` 在 `session.go:319` 调用 `go s.lifecycleLoop(srv)` **立即**开始读取 `srv.VideoConn`（第 1 帧 IDR 关键帧通常在几十毫秒内由手机发出）；而 Electron Main 收到 HTTP 响应后还要创建 `BrowserWindow`、加载 React 页面、再建立 `/ws/session/{id}/stream` WebSocket 连接（通常耗时 200ms–800ms）。此时首帧 IDR 已经广播并丢弃！
  2. 新连接的 Mirror Renderer 通过 `Subscribe()`（`715` 行）设置了 `sub.needKeyframe.Store(true)`，会丢弃所有后续 P 帧，**必须苦等手机端下一个自然周期 IDR 帧**。而 `scrcpy v3.1` `SurfaceEncoder.java:32` 的 `DEFAULT_I_FRAME_INTERVAL = 10` 秒，并且静止画面不会主动产出 I 帧，导致镜像窗口打开后**长达数秒至十余秒黑屏**，直到用户点击屏幕触发刷新且到达下一个 10 秒 I 帧周期！
  3. 同样地，背压触发 `sub.needKeyframe.Store(true)` 后（`790, 793` 行），也没有向 `scrcpy-server` 发送 `ControlMsgResetVideo (17)` 请求立即生成新关键帧，画面会冻结数秒。
- **根因**：
  - 未缓存最近一个完整 GOP（至少缓存最近一次 `KEY_FRAME` 字节，或仅在无订阅者/有新订阅者时主动发送 `ControlMsgResetVideo` 请求服务端刷新 IDR）。
  - `scrcpy v3.1` 已专门提供 `ControlMsgResetVideo = 17`（`protocol.go:46` 已定义常量但从未编码/调用）。
- **修复方案**：
  - 方案 A（推荐，延迟最低且零重启编码器开销）：在 `Session` 缓存最新一个 IDR 关键帧 `lastKeyFrame`（以及其后的配置帧关系，或最简单：缓存当前 GOP / 最新 IDR），`Subscribe()` 时立即重放 `VIDEO_CONFIG` + `lastKeyFrame`（同时保持若已过时则继续等待下一帧），**并**在 `Subscribe()` 或 `needKeyframe` 被置位且距离上次 reset 超过防抖间隔（如 1s）时，发送 `ControlMsgResetVideo (17)` 或等待缓存的 GOP 无缝起播。
  - 注意：`lastKeyFrame` + 后续 P 帧若中间断档不能直接接后续 P 帧；最稳妥做法是缓存 `lastKeyFrame` 仅用于在 `Subscribe()` 时让画面立即出首帧（若无后续连续 P 帧则仍等新 IDR），**或者**缓存当前整个 GOP（从最新 IDR 到当前帧，带上限保护如 60 帧 / 8MB），并在 `Subscribe()` 时同步重放或触发 `ControlMsgResetVideo`。

---

### R1C-006：`ControlMsgSetClipboard` 与 `ControlMsgInjectText` 未校验 scrcpy-server 的最大报文长度，超长剪贴板文本会直接踢断整个控制通道
- **严重度**：`High`
- **位置**：`core/internal/scrcpy/protocol.go:132-139, 192-203`、`core/internal/scrcpy/session.go:940-942, 1010-1017`
- **触发场景**：宿主机剪贴板中复制了一段超过 256KB 的长文本（如大段日志、Base64、代码文件），`ClipboardBridge` 自动同步到 Go Core 并下发 `SET_CLIPBOARD`。
- **根因**：
  - `scrcpy v3.1` `ControlMessageReader.java:15-17` 严格规定：
    - `CLIPBOARD_TEXT_MAX_LENGTH = (1 << 18) - 14 = 262130` 字节；
    - `INJECT_TEXT_MAX_LENGTH = 300` 字节。
  - 而 `http.go:628` 允许最大 2MB JSON 请求体，`EncodeSetClipboard` 直接将任意长度字节写入控制 socket，一旦超过 `262130` 字节，或遇到 UTF-8 截断边界异常，`scrcpy-server` 端可能抛出异常或 OOM/断开控制连接，进而触发 `controlReadLoop` 退出并强制重建整条投屏会话。
- **修复方案**：
  - 在 `EncodeSetClipboard`（或 `SendHostClipboard` / `PrepareHostSync` / `PrepareIMEInject`）处按 UTF-8 字符边界安全截断至 `<= 262130` 字节（或直接拒绝超过上限的宿主机同步请求并返回明确错误/告警）；`EncodeInjectText` 保持 `<= 300` 字节校验（当前 `session.go:1010` 限制 `<= 32` 已安全，但协议函数本身应做防御性边界保护）。

---

### R1C-007：`adb/client.go` 中 `HostCommand` 用 `Peek(4)` 猜测长度前缀会导致以 4 个十六进制字符开头的纯文本响应被误解析并截断/挂起
- **严重度**：`High`
- **位置**：`core/internal/adb/client.go:227-262`
- **触发场景**：`host:pair`、`host:connect`、`host:disconnect` 返回特定文本，或未来其他 `HostCommand` 调用收到纯文本响应（例如 `"dead..."`、`"cafe..."`、`"0001..."`、`"-1.."`，甚至 `"fail..."` 中若出现 4 个 hex 字符如 `"beef"`、`"fade"`、`"1234"`）。
- **根因**：
  - `244-259` 行先 `Peek(4)`，只要前 4 字节能被 `strconv.ParseInt(..., 16, 32)` 解析为非负整数（如 `"fade"` = 64222、`"192."` 虽不是 hex 但 `"cafe"` / `"dead"` / `"beef"` / `"0123"` 都是），就会丢弃前 4 字节并试图 `io.ReadFull` 读取长达几万字节的数据。
  - 更严重的是：当 `io.ReadFull(br, buf)` 因字节数不足返回 `io.ErrUnexpectedEOF` 时，代码忽略了错误（`256` 行仅 `if err == nil`），并且此时前 4 字节**已被 `br.Discard(4)` 丢弃**，随后 `260` 行 `io.ReadAll(br)` 读到的是空串（已被 `ReadFull` 消费光！），导致原本的真实响应文本彻底丢失返回 `""`！
  - 在 ADB Smart-Socket 协议规范中，`host:connect:`、`host:disconnect:`、`host:pair:` **全部明确是长度前缀响应**（`OKAY` + 4 hex len + payload），本来就应该直接使用 `HostQuery`（即 `ReadLengthPrefixed`），而不是启发式猜测。
- **修复方案**：
  - `ConnectWireless`、`DisconnectWireless`、`PairWireless` 明确使用 `HostQuery`（若需兼容极少数只回 `OKAY` 无长度前缀的旧 daemon，应在 `ReadLengthPrefixed` 遇到 `io.EOF` 时返回 `"", nil`）；彻底移除 `HostCommand` 中破坏缓冲区的 `Discard(4)` + 吞掉 `ReadFull` 数据的危险逻辑。

---

### R1C-008：`adb/sync.go` 的 `PushReader` 在 `ctx` 取消时仍对文件读取和 socket 写入存在无界阻塞，且 `StatFile` 缺少 `ctx` 取消中断与 `>4GB` 文件大小溢出隐患
- **严重度**：`High`
- **位置**：`core/internal/adb/sync.go:31-57, 78-162`
- **触发场景**：
  1. 用户推送一个大文件（如电影/备份包 > 4GB），或设备在 `StatFile` / `PushReader` 阶段突然拔线但 TCP 未立即发 RST。
  2. `StatFile`（`31-57` 行）调用 `OpenService` 后清除了 deadline（`client.go:322`），并且**没有**注册 `ctx.Done()` 关闭连接的 goroutine；若设备卡死或 ADB daemon 挂起，`StatFile` 会永久阻塞，导致 `EnsureServerJar` / 会话启动挂死（即使传入的 `ctx` 已超时）。
  3. `PushReader` 中 `writeSyncHeader(conn, "SEND", uint32(len(sendSpec)))` 与 `RemoteStat.Size`（sync v1 协议限制 32 位 size）对 `>4GB` 单文件无前置校验：虽然 `DATA` 块每次 `<=64KB` 可以流式发出，但在 `PushPaths` 中若用户拖入超过 4GB 文件，Android 老版本 adbd `sync v1` 会发生截断或报错；且 `sync.go:108` 的 `progress` 回调在 `totalSize == 0`（空文件）时 `sent == totalSize` 不会进入循环内部，只在最后一次 `OKAY` 回调。
  4. `adb/actions.go:69-70`：`cleanCtx := context.WithoutCancel(ctx)` 没有设置超时（`context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)`），若用户取消 APK 安装是因为手机拔线/卡死，`defer` 中的 `rm -f` 会永久阻塞在 `Shell` 调用中，导致 `transfer.Manager` 的后台 goroutine 永久泄漏，任务永远停留在 `running` 状态无法进入 `canceled`！
- **根因**：
  - `StatFile` 遗漏 `ctx.Done()` 监听；
  - `InstallAPK` 的 `defer` 清理使用无超时的 `context.WithoutCancel(ctx)`。
- **修复方案**：
  - 在 `StatFile` 中增加与 `Shell`/`PushReader` 相同的 `ctx.Done() -> conn.Close()` 监控（或统一由辅助函数管理）。
  - 在 `actions.go:69` 改为 `cleanCtx, cleanCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second); defer cleanCancel()`。
  - 在 `PushReader` 中对 `sendSpec` 长度做 `<= 1024`（ADB sync v1 `SYNC_MAX_PATH` 限制）校验，避免超长路径触发 adbd 拒绝或越界。

---

### R1C-009：无线 ADB 配对/连接存在「非法输入字符注入」风险，且 `EnableWireless` 获取的 IP 在开 VPN / 移动数据时会取错地址
- **严重度**：`High`
- **位置**：`core/internal/adb/wireless.go:29-36, 73-131`、`core/internal/adb/tracker.go:284`
- **触发场景**：
  1. 手机同时开启蜂窝数据或 VPN（`tun0`）时，执行 `ip -f inet route get 1.1.1.1` 返回的是 `dev tun0 src 10.x.x.x` 或 `dev rmnet_data0 src 100.x.x.x`（移动网络内网 IP），而非局域网 Wi-Fi `wlan0` 的 IP。由于前面命令退出码为 0，`|| ip -f inet addr show wlan0` 根本不会执行！结果「USB 一键切无线」拿着 VPN/蜂窝 IP 去 `host:connect:<ip>:5555`，必定连接失败。
  2. `ConnectWireless` / `DisconnectWireless` / `PairWireless` 未校验 `address` 和 `code` 是否包含控制字符/空白或多余冒号（例如 `pairCode` 含 `:` 会破坏 `host:pair:<code>:<host>:<port>` 协议帧分隔；`address` 仅校验 `strings.Contains(addr, ":")` 而不使用 `net.SplitHostPort` 校验合法端口）。
- **修复方案**：
  - 优先直接查询 `wlan0` 接口地址（`ip -f inet addr show wlan0 2>/dev/null`），仅当 `wlan0` 无地址时再回退 `ip -f inet route get 1.1.1.1`（或优先过滤 `dev wlan` 的路由），避免 VPN `tun0` 和蜂窝 `rmnet` 干扰。
  - 在 `PairWireless` 严格校验 `pairCode` 为纯数字/字母数字且不含 `:` 与空白，`pairAddress` 和 `connectAddress` 通过 `net.SplitHostPort` + 合法端口号（1..65535）校验。

---

### R1C-010：`Session.handleActionCommand` 中 `ActionBack` 与 `desktop` 右键返回的行为，以及 `CmdTouchEvent` 的 `actionButton` 逻辑不符 scrcpy v3.x 规范，导致多指捏合缩放和鼠标拖拽行为异常
- **严重度**：`High`
- **位置**：`core/internal/scrcpy/session.go:967-971`
- **触发场景**：
  1. 用户在镜像窗口按 `Alt + 拖动` 或 `Ctrl/Cmd + 滚轮` 或 macOS 触控板双指捏合缩放（发送 `pointerId = 1` 和 `pointerId = 2` 的触控事件，详见 `desktop/src/renderer/input/pinch.ts`）。
  2. 或者鼠标移动/抬起事件。
- **根因**：
  - 查看 `session.go:967-970`：
    ```go
    actionBtn := uint32(0)
    if flags == 0 || flags == 1 {
        actionBtn = 1 // primary button
    }
    ```
  - 无论 `pointerID` 是鼠标（`-1`）还是虚拟手指（`1`, `2`），只要 `action == DOWN (0)` 或 `UP (1)`，都强行硬编码 `actionButton = 1 (AMOTION_EVENT_BUTTON_PRIMARY)`。
  - 对照 `scrcpy v3.1` `Controller.java:405-417` 与 `scrcpy` 客户端实现：
    - 对于非鼠标的触摸手指（`pointerId >= 0`，如捏合手势的 `pointerId = 1, 2`），`actionButton` 和 `buttons` **必须为 0**；如果传了 `actionButton = 1`，虽然 `pointerId != -1` 不会走 `SOURCE_MOUSE` 分支，但 `ACTION_BUTTON_PRESS`/`ACTION_BUTTON_RELEASE` 逻辑或下游应用对 `MotionEvent.getActionButton()` 的检测会出现不一致。
    - 另一方面，对于 `ACTION_MOVE (2)` 且 `pointerId == -1`，`buttons` 在前端传 `1`、`actionButton = 0`，这是正确的；但当 `pointerId == -1` 且 `ACTION_UP (1)` 时，前端传 `buttons = 0`（`controller.ts:123`），`session.go` 设 `actionButton = 1`，正好符合 scrcpy 客户端规范。因此应该仅在 `pointerID == -1`（`POINTER_ID_MOUSE`）时于 DOWN/UP 设置 `actionButton = 1`，对于 `pointerID >= 0`（触摸/捏合手指）应保持 `actionButton = 0` 且 `buttons = 0`。
- **修复方案**：
  - 修改 `core/internal/scrcpy/session.go:967-970`：
    ```go
    actionBtn := uint32(0)
    if pointerID == -1 && (flags == 0 || flags == 1) {
        actionBtn = 1 // AMOTION_EVENT_BUTTON_PRIMARY for mouse pointer only
    }
    ```

---

## Medium 级缺陷

### R1C-011：`h26x.go` 的 H.265 SPS 解析器在提取 `general_constraint_indicator_flags` 时仅输出首字节（1B），丢弃其余 5 字节，且忽略 `separate_colour_plane_flag` 对裁剪单位的影响
- **严重度**：`Medium`
- **位置**：`core/internal/scrcpy/h26x.go:460-467, 476-507`
- **触发场景**：无线模式开启 H.265（`preferHevcOnWifi=true`），设备编码器在 `general_constraint_indicator_flags` 的第 2–6 字节含非零标志（如 `general_progressive_source_flag` 以外的扩展约束位），或使用 `chroma_format_idc == 3 && separate_colour_plane_flag == 1`。
- **根因**：
  - `462-466` 行：`_ = constraintLo`，且只取了 `constraintHi >> 24`（仅第 1 字节），丢弃了中间 3 字节与低 2 字节。按照 ISO/IEC 14496-15 E.3（WebCodecs HEVC codec string 规范），6 字节 `constraint_indicator_flags` 应去除尾部全零字节后以 `.XX` 逐字节拼接（如 `hvc1.1.6.L120.90` 或 `hvc1.1.6.L120.B0.00.00.00.00` 的最短非零前缀），若后 5 字节有非零约束位，仅发 1 字节会导致部分解码器/Chromium `VideoDecoder` 误判 profile 约束或配置失败触发无谓的 H.264 降级。
  - 另外，在 `461` 行 `fmt.Sprintf("...%X...", revCompat)` 当 `compatFlags == 0` 时输出 `0` 正确；但 `476` 行跳过 `separate_colour_plane_flag` 未保存其值（虽手机端几乎全是 4:2:0，但 `chromaFormatIDC == 3` 时 `subWidthC/subHeightC` 恰巧本来就是 `1,1`，影响较小）。
- **修复方案**：
  - 将 48 位 `constraintHi`/`constraintLo` 组装为 6 字节数组 `[6]byte`，从末尾去掉连续 `0x00`（至少保留 1 字节），按 `%02X` 以 `.` 连接写入 `CodecString`。

---

### R1C-012：`Session.Patch` 修改 `StayAwake` 时仅更新内存字段，既未生效于运行中的 `scrcpy-server`，也不会通知前端或持久化说明
- **严重度**：`Medium`
- **位置**：`core/internal/scrcpy/session.go:913-917`
- **触发场景**：镜像运行过程中，调用 `PATCH /api/v1/sessions/{id}` 传入 `{"stayAwake": false}`（或 `true`）。
- **根因**：
  - `stay_awake` 是 `scrcpy-server` 启动参数，由 `CleanUp` 线程在启动时修改 `settings put global stay_on_while_plugged_in` 并在退出时恢复。`scrcpy` 控制协议中没有动态修改 `stay_awake` 的控制消息。
  - `session.go:913-917` 仅修改了 `s.cfg.StayAwake` 并返回 `200 OK`，对当前已运行的会话没有任何实际作用（只有断线重连重新启动 `scrcpy-server` 后才会生效），调用方会误以为已即时生效。
- **修复方案**：
  - 若需要运行时立即生效，记录或通过文档/返回字段明确标记 `stayAwake` 需重连生效，或通过 `SessionSummary`/响应提示；更佳方案是在确认是否要热切换时由 Go Core 明确告知或文档对齐，避免静默不生效。

---

### R1C-013：`AppServer.handleControlWS` 在 `s.tracker == nil` 时会空指针 panic，且 `devices_updated` 初次发送使用阻塞发送有死锁隐患
- **严重度**：`Medium`
- **位置**：`core/internal/server/ws_control.go:87-94`
- **触发场景**：
  1. 单元测试或降级配置以 `Tracker: nil` 构造 `AppServer`（`http.go:110, 122, 267, 281, 620` 全部对 `s.tracker != nil` 做了防御判断，唯独 `ws_control.go:89` 遗漏了判空！）。
  2. 在 `75-77` 行将 `client` 注册进 `s.controlHub.clients` 后、尚未进入下方 `select` 消费循环前，若瞬间有 >64 条广播事件填满 `client.send`，`93` 行的无 `select` 阻塞写 `client.send <- b` 会永久死锁整个 WebSocket handler goroutine。
- **修复方案**：
  - 对 `s.tracker` 判空后再调用 `s.tracker.Devices()`。
  - 在写入初始 `initEvt` 之前再将 `client` 加入 `s.controlHub.clients`（或对 `93` 行使用非阻塞 `select` / 先入队初始快照再注册到 hub）。

---

### R1C-014：`Session.broadcastControl` 在 `ControlCh` 满时静默丢弃关键帧控制消息（如 `VIDEO_CONFIG` / `SESSION_ALERT` / 状态变更）
- **严重度**：`Medium`
- **位置**：`core/internal/scrcpy/session.go:824-838`
- **触发场景**：客户端短暂阻塞期间（例如屏幕旋转触发高频状态或统计包），`ControlCh`（容量 32）满时，此时手机旋转下发新的 `VIDEO_CONFIG` 帧或 ROM 权限告警 `SESSION_ALERT`。
- **根因**：
  - `statsLoop` 每秒发送 `FrameSessionStats` 与 `VIDEO_CONFIG`、`AUDIO_CONFIG`、`SESSION_ALERT` 共用同一个容量 32 的 `sub.ControlCh`。
  - `833-836` 行遇到通道满时直接 `default:` 静默丢弃**最新**消息！如果丢掉的是旋转后的新 `VIDEO_CONFIG` 帧，前端 `VideoDecoder` 将永远使用旧宽高/旧 codec 配置，导致画面比例错乱或解码器报错停止渲染。
- **修复方案**：
  - `broadcastControl` 满时改为「丢弃队列中最旧消息（尤其是周期性 `SESSION_STATS`），保留并写入最新控制/配置消息」，或将周期性 `SESSION_STATS` 与关键配置/告警分离优先策略，保证 `VIDEO_CONFIG` / `AUDIO_CONFIG` / `SESSION_ALERT` 绝不因统计帧积压而被丢弃。

---

### R1C-015：`adb/tracker.go` 的 `applySnapshot` 在 `trackOnce` 读循环中同步 `wg.Wait()` 阻塞最多 4 秒探测设备，且与 `RefreshNow` 并发调用会互相覆盖 `t.devices`
- **严重度**：`Medium`
- **位置**：`core/internal/adb/tracker.go:159-166, 170-178, 180-230`
- **触发场景**：
  1. 同时插拔多台手机，其中一台处于刚授权但 shell 响应缓慢/卡顿状态：`applySnapshot` 在 `trackOnce` 读循环内同步等待 `wg.Wait()`（最长 4 秒），期间后续 `host:track-devices-l` 推送无法被及时消费，UI 设备列表延迟更新。
  2. 如果在 `trackOnce` 正进行 `probeDeviceMeta` 期间，并发触发了 `RefreshNow`，两者交替覆盖 `t.devices` 且都发现 `metaCache` 未命中而重复发起两轮相同的 shell 探测。
- **修复方案**：
  - 将 `probeDeviceMeta` 改为异步去重探测（维护 `probing map[string]struct{}` 防止同一 `serial` 并发重复探测），探测完成后检查 `s` 仍存在于 `t.devices` 且状态仍为 `device` 时再回填并 `notify()`，不阻塞 `track-devices-l` 读循环。

---

### R1C-016：`mdns/discovery.go` 中 `srvMap` 和 `hostIPMap` 从不清理过期记录，且任何无关 mDNS 包都会把已过期的 `srvMap` 设备重新复活并重置 `LastSeenUnix`
- **严重度**：`Medium`
- **位置**：`core/internal/mdns/discovery.go:182-193, 234-257`
- **触发场景**：手机关闭「无线调试」后，45 秒 TTL 到期被 `pruneExpired` 从 `d.devices` 删除；随后局域网中**任何其他设备**（如打印机、Apple TV、Mac）发送了任意 mDNS 包触发 `HandlePacket`。
- **根因**：
  - `pruneExpired`（`182-193` 行）只删除了 `d.devices[k]`，从未清理 `d.srvMap` 和 `d.hostIPMap`！
  - `HandlePacket`（`235-256` 行）每次收到任意有效 DNS 包时，都会遍历**整个** `d.srvMap`，并用当前的 `now.Unix()` 无条件刷新 `nextDev.LastSeenUnix` 并重新写入 `d.devices[inst]`！
  - 结果：一台早就关闭无线调试的手机会在主控台「局域网可连接设备」列表中**永久复活、永远不会真正过期**，且 `srvMap`/`hostIPMap` 在长期运行的托盘进程中持续增长泄漏内存。
  - 同时，mDNS 标准规定 TTL=0 表示「goodbye 包」（设备主动下线），当前 `HandlePacket` 完全忽略 `rec.ttl == 0`，未立即移除下线设备。
- **修复方案**：
  - 在 `HandlePacket` 中使用 `srv.seenAt.Unix()`（而非 `now.Unix()`）作为 `LastSeenUnix`，且只为本次数据包中实际更新过的 SRV/A 记录刷新 `seenAt`。
  - 处理 `rec.ttl == 0` 的 goodbye 记录，立即删除对应 `srvMap` 与 `devices` 条目并返回 `changed = true`。
  - 在 `pruneExpired` 中同步清理过期的 `d.srvMap`（以及不再被引用的 `d.hostIPMap` 条目）。

---

### R1C-017：`desktop/src/main/core-manager.ts` 在 `scripts/fetch-deps.mjs` 与 `electron-builder.yml` 路径对齐上存在两处隐患：macOS 开发态 `dev.mjs` 未检查/拉取 `scrcpy-server.jar` 且 `electron-builder.yml` 引用不存在的 `resources/icons` 目录
- **严重度**：`Medium`
- **位置**：`scripts/dev.mjs:13-22`、`scripts/fetch-deps.mjs:149-153`、`desktop/electron-builder.yml:7`、`desktop/src/main/core-manager.ts:75, 83-85`
- **触发场景**：
  1. 首次克隆仓库后运行 `node scripts/dev.mjs`：脚本只跑了 `build-core.mjs` 而未检查/拉取 `scrcpy-server.jar`（也未给出明确提示），导致 `CoreManager` 跳过 `--scrcpy-jar`，直到用户点击「开始投屏」才报 `ERR_SCRCPY_PUSH_FAILED: scrcpy-server.jar path is not configured`。
  2. `scripts/fetch-deps.mjs:149-153` 只要目标目录下 `adb` 文件存在就跳过（`allPresent`），**未对已提取的 adb 二进制或版本变更做校验**；当 `deps.lock.json` 升级 ADB 版本时，本地缓存的旧版 `adb` 不会被覆盖更新。
  3. `desktop/electron-builder.yml:7` 配置了 `buildResources: resources/icons`，但仓库内目前不存在 `desktop/resources/icons` 目录（打包 macOS/Windows 时 `electron-builder` 会退回默认 Electron 图标或发出警告；且 `CoreManager` 在 `core-manager.ts:75` 硬编码了 `--scrcpy-version=3.1`，与 `deps.lock.json` 中的 `scrcpy.version` 未联动，升级版本时容易忘改导致 `scrcpy-server` 启动直接报版本不匹配 `IllegalArgumentException`）。
- **修复方案**：
  - `scripts/fetch-deps.mjs` 将版本标记写入提取目录（或基于 `lock.adb.version` 比对校验和），版本升级时强制重新解压覆盖。
  - `scripts/dev.mjs` 启动前检测 `desktop/resources/scrcpy/scrcpy-server.jar` 是否存在，缺失时自动提示或执行 `fetch-deps.mjs --platform=current`。
  - 提供默认的 `desktop/resources/icons/` 应用图标资源（或确保构建前生成），并在构建期/打包期校验 `core-manager.ts` 的 `--scrcpy-version` 与 `scripts/deps.lock.json` 的 `scrcpy.version` 一致。

---

## Low 级缺陷

### R1C-018：`AppServer.handleShutdown` 与 `main.go` 关闭流程存在双次 `CloseAllSessions` 且 HTTP 响应可能被过早切断
- **严重度**：`Low`
- **位置**：`core/internal/server/http.go:238-244`、`core/cmd/phonemirror-core/main.go:161-166`
- **触发场景**：Electron Main 退出时调用 `POST /api/v1/shutdown`。
- **根因**：
  - `handleShutdown` 在发送 HTTP 响应之前同步执行 `s.CloseAllSessions()`（可耗时最高 `1200ms`，而 `core-client.ts:152` 的超时为 `2000ms`），然后写 `200 OK` 并 `go s.onShutdown()`；紧接着 `main.go` 收到 `rootCtx.Done()` 后立即执行 `httpSrv.Shutdown`，虽然第二次 `CloseAllSessions` 此时列表为空无副作用，但如果多个会话并行关闭耗时接近 2s，`core-client.ts` 的 `shutdown()` 会因 AbortController 超时提前返回，随后 `core-manager.ts:192` 关闭 stdin 再次触发关闭。
- **修复方案**：可适当调高 `core-client.ts` 的 `shutdown` 超时（如 2500ms）或保持 `CloseAllSessions` 幂等即可；另外 `handleShutdown` 在 `writeOK` 之后 flush 再调用 `go s.onShutdown()`（可短暂让出或直接使用 `http.NewResponseController(w).Flush()`）确保客户端稳定收到 `200 OK`。

---

### R1C-019：`scrcpy/protocol.go` 中 `ReadVideoCodecMeta` 忽略 `CodecIDAV1` 且未处理视频通道 `CodecIDNone`/`CodecIDErr`；`EncodeUHIDCreate` 截断多字节 UTF-8 名称可能产生非法 UTF-8
- **严重度**：`Low`
- **位置**：`core/internal/scrcpy/session.go:502-507`、`core/internal/scrcpy/uhid.go:47-50`
- **触发场景**：
  - `uhid.go:48-50` 按字节直接切片 `nameBytes[:127]`，若传入包含中文/多字节 UTF-8 的超长键盘名会在字符中间截断产生非法 UTF-8。
  - `session.go:498-507` 读取 `codecID` 后未校验是否为有效已知编解码器，若服务端写入 `CodecIDErr (1)`（配置错误）会默默按 `h264` 继续读流直至 EOF 才退出，而非立即明确报错并触发 H.265 → H.264 降级。
- **修复方案**：
  - 在 `videoReadLoop` 识别 `codecID == CodecIDNone || codecID == CodecIDErr` 时立即返回明确错误（并在 `H.265` 场景触发自动回退 H.264）。
  - 在 `EncodeUHIDCreate` 按 rune/UTF-8 完整边界截断至 `<= 127` 字节。

---

### R1C-020：`transfer/manager.go` 的 `tasks` map 永不淘汰已完成任务，长期运行会缓慢增长内存；`failOrCancel` 使用 `err == context.Canceled` 而非 `errors.Is`
- **严重度**：`Low`
- **位置**：`core/internal/transfer/manager.go:246-259, 60`
- **触发场景**：
  1. 用户取消正在运行的 APK 安装或文件推送：`adb/sync.go` 或 `adb/actions.go` 会用 `errs.Wrap(..., err)` 包装底层 `context.Canceled`（例如 `actions.go:65` 包装了 `PushFile` 返回的 `ctx.Err()`）。
  2. `manager.go:249` 使用了 `if err == context.Canceled`（浅相等），而不是 `errors.Is(err, context.Canceled)`！因此取消 APK 安装时，任务会被错误地标记为 `StateFailed`（并弹出失败报错 Toast），而不是 `StateCanceled`！
  3. `m.tasks` map 从未清理历史已完成/失败任务。
- **修复方案**：
  - 将 `manager.go:249` 改为 `if errors.Is(err, context.Canceled)`。
  - 在 `Manager` 中保留最近 N 条（如 100 条）终态任务或定期清理超过一定时间的已完成记录。

---

## 协议与安全逐项核对确认（已验证通过项）

以下核心契约经逐字节比对，确认当前实现准确无误：
1. **scrcpy v3.1 控制消息二进制布局**（对照上游 `ControlMessageReader.java`）：
   - `INJECT_KEYCODE (0)`：14B（`type:1 + action:1 + keycode:4 + repeat:4 + metaState:4`）—— **匹配**
   - `INJECT_TEXT (1)`：`1 + 4 + N` —— **匹配**（需补长度上限保护，见 `R1C-006`）
   - `INJECT_TOUCH_EVENT (2)`：32B（`1 + 1 + 8 + 4 + 4 + 2 + 2 + 2 + 4 + 4`）—— **匹配**（需修正多指 `actionButton`，见 `R1C-010`）
   - `INJECT_SCROLL_EVENT (3)`：21B（`1 + 4 + 4 + 2 + 2 + 2(i16fp) + 2(i16fp) + 4`），`floatToI16Fixed` 与 `Binary.i16FixedPointToFloat` 互逆 —— **匹配**
   - `BACK_OR_SCREEN_ON (4)`：2B —— **匹配**
   - `SET_CLIPBOARD (9)`：`1 + 8(seq) + 1(paste) + 4(len) + N` —— **匹配**
   - `SET_DISPLAY_POWER (10)`：2B —— **匹配**
   - `ROTATE_DEVICE (11)` / `EXPAND_NOTIF_PANEL (5)`：1B —— **匹配**
   - `UHID_CREATE (12)`：`1 + 2(id) + 2(vid) + 2(pid) + 1(nameLen) + name + 2(descLen) + desc` —— **匹配**
   - `UHID_INPUT (13)`：`1 + 2(id) + 2(len) + data` —— **匹配**
   - `UHID_DESTROY (14)`：`1 + 2(id)` —— **匹配**
   - `DeviceMessage`（`0` 剪贴板 `1+4+N`、`1` ACK `1+8`、`2` UHID 输出 `1+2+2+N`）—— **匹配**
2. **scrcpy v3.1 建连顺序与帧头**（对照 `DesktopConnection.java` & `Streamer.java`）：
   - `tunnel_forward=true` 顺序：`video -> audio (if enabled) -> control`，首个连接读 1B dummy byte，全连接就绪后在首连接读 64B device meta —— **匹配**
   - Video Codec Meta 12B（`codec_id + w + h`）、Audio Codec Meta 4B（`codec_id`）、Frame Meta 12B（bit63=`CONFIG`、bit62=`KEY`、bits 0..61=`PTS`、`uint32 size`）—— **匹配**
3. **Go Core ↔ Electron 数据面二进制协议**（`core/internal/scrcpy/session.go` ↔ `desktop/src/shared/protocol.ts`）：
   - 下行 `0x01–0x07` 与上行 `0x10–0x16` 全部 opcode、flags、字段字节偏移与大端序完全逐字节对齐。
4. **Go Core ↔ Electron HTTP REST 与 `/ws/control` 契约**（`core/internal/server/` ↔ `desktop/src/main/core-client.ts`）：
   - 全部 19 条 HTTP 路由、HTTP Method、路径参数、JSON 字段名与错误信封格式一致。
5. **本地安全与生命周期**：
   - `validateLoopbackAddr` 强制回环绑定；
   - `PHONEMIRROR_AUTH_TOKEN` 经环境变量传入并采用 `subtle.ConstantTimeCompare` 校验；
   - `/ws/*` 校验 `Origin`（拒绝外部站点）和 Token；
   - `stdin EOF` 监控与 `restoreDisplayPowerIfNeeded` 在关闭前恢复息屏状态；
   - Android Shell 路径参数（`mkdir -p`、`pm install`、`rm -f`、`am broadcast`）统一采用 `POSIXQuote` 单引号转义，无命令注入漏洞。
