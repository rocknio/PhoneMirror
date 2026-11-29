# PhoneMirror

Cross-platform desktop application (macOS & Windows 11) that mirrors and seamlessly controls ADB-connected Android 10+ devices with ultra-low latency.

## Architecture Overview
- `core/`: Pure Go (`CGO_ENABLED=0`, zero FFmpeg dependency) daemon handling ADB smart-socket reuse (`127.0.0.1:5037`), wireless ADB pairing & mDNS discovery, `scrcpy-server` lifecycle & binary framing, clipboard/IME anti-pollution coordination, file sync / APK install / lossless screenshot, HTTP control API, and binary WebSocket data streams.
- `desktop/`: Electron (`electron-vite` + React + TypeScript + Tailwind CSS + `electron-builder`) desktop host using WebCodecs (`VideoDecoder` + `AudioDecoder` + `AudioWorklet`) for hardware-accelerated low-latency playback and native desktop ergonomics.
- `scripts/`: Dependency verification/fetching (`fetch-deps.mjs`), cross-platform Go Core compilation (`build-core.mjs`), and development launcher (`dev.mjs`).
- `docs/`: Architecture design (`architecture.md`), detailed design (`detailed-design.md`), and implementation plan (`implementation-plan.md`).

## Quick Commands

```bash
# Fetch and verify official scrcpy-server & adb binaries
node scripts/fetch-deps.mjs --platform=current

# Build pure Go core binary
node scripts/build-core.mjs --platform=current

# Run Go core checks and race-enabled tests
cd core && go vet ./... && go test -race -count=1 ./... && CGO_ENABLED=0 go build ./...
```
