**English** | [简体中文](README.md)

# PhoneMirror

**PhoneMirror** is a cross-platform desktop app for **macOS (Intel / Apple Silicon)** and **Windows 11** that mirrors one or more root-free Android 10+ phones into their own desktop windows over USB or wireless LAN ADB, with ultra-low latency and no black bars, and lets you control them as smoothly as a native desktop app.

---

## Key Features

- **Ultra-low-latency audio and video mirroring**
  - Built on the proven `scrcpy-server` (v3.3.4, Apache-2.0) protocol. The Go core passes the compressed streams straight through (zero CGO, zero FFmpeg), while the desktop side decodes video in hardware with Chromium's **WebCodecs `VideoDecoder`** and plays Opus audio through **`AudioDecoder` + `AudioWorklet`** with a low-latency ring jitter buffer (enabled automatically on Android 11+; Android 10 falls back to video only).
  - Three quality presets, remembered per physical device: **Low latency** (1280p / 60fps / 4Mbps), **Balanced** (default; 1920p / 60fps / 8Mbps) and **Native high refresh** (native resolution / 120fps / 16Mbps). Over wireless, H.265/HEVC is tried first when the hardware supports it, with automatic fallback to H.264.
  - Screen-off mirroring with wake lock, automatic reconnect with backoff after unexpected disconnects, and automatic restore of the phone's screen and system state when a session is closed normally or the process exits abnormally.

- **Seamless desktop control**
  - **Strict aspect ratio, no black bars**: macOS keeps the ratio with the native `setAspectRatio`, and the desktop window rotates smoothly to follow the phone between portrait and landscape. Always-on-top and a compact floating toolbar that can be pinned are supported. Window chrome follows the platform: native traffic lights on macOS, caption buttons on Windows 11 (minimize / proportional zoom / close); the file manager, app launcher and media gallery are separate native windows, and dialogs such as Settings follow the macOS sheet / WinUI conventions.
  - **Full keyboard, mouse and gesture support**: left click / drag, right click for Back, middle click for Home, smooth scrolling, `Alt + drag` / `Ctrl(Cmd) + scroll` / native two-finger pinch on macOS trackpads; on macOS, `Cmd + C/V/X/A/Z` map to the Android `Ctrl` shortcuts automatically.
  - **Chinese IME + pollution-free bidirectional clipboard**: the default mixed mode needs nothing on the phone and lets you type into it with your computer's Chinese / Japanese / Emoji IME; a dedicated sequence counter and an echo-suppression cache make sure **text committed in Chinese never overwrites the computer's clipboard**. A built-in **UHID physical keyboard mode** backs up special password fields. Plain text copies and pastes both ways in real time, and the toolbar can pause automatic sync with one click.
  - **Two-way file transfer and lossless screenshots**: drop an `.apk` onto the mirror window to install it over the existing version (`pm install -r -t`); drop any file or folder to push it to the phone's `/sdcard/Download` (configurable) and refresh the Android media library. The built-in **phone file manager window** supports quick-access folders, breadcrumb navigation, filename search, a hidden-file toggle, and single / multiple / whole-folder downloads to the computer. One click grabs a lossless PNG screenshot (copied to the clipboard and saved to `Pictures/PhoneMirror` by default).

- **Zero-intrusion ADB management and multi-device support**
  - Reuses an ADB daemon that is already running on this machine (`127.0.0.1:5037`) first, without disturbing Android Studio or existing debug connections; when none is running, one is started in the order "custom path → system ADB → bundled minimal ADB".
  - Supports USB ADB, one-click USB-to-wireless, Android 11+ wireless debugging with a 6-digit pairing code, and automatic discovery over LAN mDNS. Multiple channels to the same phone (USB + Wi-Fi / several wireless links) are recognized and merged into a single card that shows the device's **brand, market name and hardware model**.
  - Lives in the system tray / menu bar, with an optional auto-open of the mirror window when a single device connects, independent volume / mute per device and "play audio only from the focused window", Simplified Chinese / English, and a light / dark theme that follows the system.

---

## Architecture

```text
+-----------------------------------------------------------------------------+
|                 Desktop (Electron + React + TS + Tailwind)                  |
|                                                                             |
|  [Electron Main]                           [Renderer windows (sandboxed)]   |
|  - CoreManager (Go subprocess + token)     - Dashboard, pairing, settings   |
|  - WindowManager (aspect ratio, rotation)  - MirrorWindow #1..N             |
|  - TrayManager / ConfigStore / Screenshot  * WebCodecs VideoDecoder         |
|  - ClipboardBridge (clipboard anti-loop)   * AudioWorklet jitter buffer     |
|            | HTTP REST + /ws/control       * Keyboard/mouse/pinch/IME/UHID  |
+------------|----------------------------------------------|-----------------+
             | 127.0.0.1:<random port> (Bearer token auth)  | binary WebSocket, direct
+------------v----------------------------------------------v-----------------+
|                        Core (pure Go, CGO_ENABLED=0)                        |
|  - ADB Smart-Socket client (5037 reuse / Sync v1 / pairing / screenshots)   |
|  - mDNS discovery of wireless debugging (_adb-tls-connect/_adb-tls-pairing) |
|  - Scrcpy engine (v3.3.4 / H.264 & H.265 SPS parsing / GOP cache / UHID)    |
|  - ClipboardCoordinator (IME sequence isolation) / TransferManager          |
+-------------------------------------+---------------------------------------+
                                      | ADB localabstract:scrcpy_<scid>
                                      v
                 Android 10+ device (no root, scrcpy-server.jar)
```

- **Separate control and data planes**: device management, configuration, file transfer and clipboard coordination go from Electron Main over HTTP REST + `/ws/control`; high-frequency video frames, Opus audio packets and keyboard / mouse / touch events go from each mirror window's Renderer straight to the local Go Core over a compact big-endian binary WebSocket, bypassing Main-process IPC copies.

---

## Controls & Shortcuts

| Action / shortcut | On the phone |
|---|---|
| Left click / drag | Tap / long press / swipe |
| Right click | Back |
| Middle click | Home |
| Scroll wheel / trackpad scroll | Smooth scrolling |
| `Alt + left drag` / `Ctrl(Cmd) + scroll` / two-finger pinch on a macOS trackpad | Pinch-to-zoom |
| `Cmd + C / V / X / A / Z` (macOS) / `Ctrl + ...` (Windows 11) | Copy / paste / cut / select all / undo |
| `Cmd + Shift + S` (macOS) / `Ctrl + Shift + S` (Windows 11) | Lossless screenshot (copy and save as PNG) |
| Drop an `.apk` onto the mirror window | Update the app in place, keeping its data |
| Drop files or folders onto the mirror window | Push to `/sdcard/Download` and refresh the gallery / media library |

---

## Getting Started (Development)

### Requirements

- **Go** `1.25+`
- **Node.js** `22+` and **pnpm** `10+`
- A physical **Android 10+** device with "Developer options → USB debugging" enabled (audio forwarding requires Android 11+)

### 1. Install the frontend dependencies

```bash
cd desktop
pnpm install
```

> If the `electron` binary downloads slowly on a mainland China network, install through a mirror:
> ```bash
> ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" pnpm --dir desktop install
> ```

### 2. Fetch and verify the runtime dependencies (`scrcpy-server` & `adb`)

Large third-party binaries are not committed to Git; a script pulls them from their official sources and verifies the SHA-256 checksums:

```bash
# Current platform only (macOS or Windows)
node scripts/fetch-deps.mjs --platform=current

# Or every platform (darwin-arm64 / darwin-x64 / win32-x64)
node scripts/fetch-deps.mjs --platform=all
```

### 3. Launch

```bash
# Build the Go core for the current platform and start dev mode (hot reload)
node scripts/dev.mjs
```

Or run a production build:

```bash
node scripts/build-core.mjs --platform=current
cd desktop && pnpm run build && ./node_modules/.bin/electron .
```

---

## Build, Test & Package

### Run the full checks and unit tests

```bash
# 1. Go core: static analysis, race-detected unit tests and a zero-CGO build
cd core
go vet ./...
go test -race -count=1 ./...
CGO_ENABLED=0 go build ./...

# 2. Desktop: TypeScript typecheck, Vitest unit tests and a production build
cd ../desktop
pnpm run typecheck
pnpm run test
pnpm run build

# 3. Syntax-check every build script
cd ..
node --check scripts/*.mjs
```

### Cross-compile and package the distribution artifacts

```bash
# Cross-compile the Go core for all three platforms (darwin-arm64 / darwin-x64 / win32-x64)
node scripts/build-core.mjs --platform=all

# Package macOS (.dmg / .zip, Apple Silicon and Intel)
node scripts/package.mjs --target=mac

# Package Windows 11 (NSIS installer + Portable)
node scripts/package.mjs --target=win
```

The artifacts are written to `desktop/dist/`.

---

## Usage Notes

### 1. The picture shows, but taps do nothing (Chinese OEM ROMs restrict `INJECT_EVENTS`)

Some vendor ROMs forbid injecting touch and key events through ADB by default. PhoneMirror never changes your system settings on its own, so turn on the matching switch on the phone:

- **Xiaomi / Redmi / POCO**: Settings → Additional settings → Developer options → enable **"USB debugging (Security settings)"**
- **OPPO / OnePlus / realme**: Settings → System settings → Developer options → enable **"Disable permission monitoring"**
- **vivo / iQOO**: Settings → System management → Developer options → enable **"USB simulated click"**
- **Huawei / Honor**: Settings → System & updates → Developer options → enable **"Allow ADB debugging in charge only mode"**

### 2. Wireless ADB on macOS fails with `No route to host`

If another IDE started an older `adb` daemon in the background earlier, macOS's "Local Network" privacy permission may be blocking it. Restart the ADB server once in a terminal to recover:

```bash
adb kill-server && adb start-server
```

---

## Project Structure

```text
PhoneMirror/
├── core/                    # Pure-Go core service (CGO_ENABLED=0, zero FFmpeg)
│   ├── cmd/phonemirror-core # Process entry: random port / token auth, stdin keep-alive, graceful exit
│   └── internal/
│       ├── adb/             # ADB Smart-Socket protocol, 5037 reuse, Sync v1, wireless pairing, device dedup
│       ├── mdns/            # Pure-Go mDNS discovery of wireless ADB on the LAN
│       ├── scrcpy/          # scrcpy v3.3.4 protocol, H.264/H.265 parsing, GOP cache, UHID, session state machine
│       ├── clipboard/       # Bidirectional clipboard anti-loop + IME sequence isolation coordinator
│       ├── transfer/        # Async file-push and APK-install task queue
│       ├── server/          # HTTP REST control plane, /ws/control, binary /ws/session/{id}/stream
│       └── errs/            # Structured error codes and OEM ROM normalization
├── desktop/                 # Electron + React + TypeScript + Tailwind CSS desktop app
│   ├── src/shared/          # Shared types, big-endian binary protocol, key map, window geometry, platform chrome rules
│   ├── src/main/            # Go core lifecycle, multi-window management (dashboard / mirror / tool windows), tray, clipboard bridge, config
│   ├── src/preload/         # contextIsolation + sandbox preload bridge
│   └── src/renderer/        # Dashboard, mirror windows, tool windows (files / apps / media), WebCodecs/AudioWorklet pipeline, input controller, platform dialogs, i18n
├── scripts/                 # Dependency fetch and verify, Go cross-compile, local dev and packaging scripts
└── docs/                    # Architecture, detailed design, implementation plan and three review rounds
```

---

## Design & Engineering Documents

The documents below are written in Chinese.

- [Architecture](docs/architecture.md)
- [Detailed design](docs/detailed-design.md)
- [Implementation plan](docs/implementation-plan.md)
