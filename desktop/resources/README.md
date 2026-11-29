# Bundled Runtime Resources

Runtime binaries are intentionally excluded from Git and populated by scripts before packaging:

- `resources/bin/<platform>/phonemirror-core[.exe]` — built by `node scripts/build-core.mjs --platform=<platform>`
- `resources/bin/<platform>/adb[.exe]` (plus `AdbWinApi.dll` and `AdbWinUsbApi.dll` on `win32-x64`) — fetched & SHA-256 verified by `node scripts/fetch-deps.mjs`
- `resources/scrcpy/scrcpy-server.jar` — fetched & SHA-256 verified by `node scripts/fetch-deps.mjs`
- `resources/icons/` — optional custom `.icns`/`.ico`/`.png` application icons for `electron-builder`
