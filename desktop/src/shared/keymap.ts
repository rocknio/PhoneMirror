// Android KeyEvent keycodes and metaState flags + USB HID Usage IDs (for UHID fallback mode).

export const AMETA_SHIFT_ON = 0x01
export const AMETA_ALT_ON = 0x02
export const AMETA_ALT_LEFT_ON = 0x10
export const AMETA_SHIFT_LEFT_ON = 0x40
export const AMETA_CTRL_ON = 0x1000
export const AMETA_CTRL_LEFT_ON = 0x2000
export const AMETA_META_ON = 0x10000
export const AMETA_META_LEFT_ON = 0x20000

export const ANDROID_KEY_CODE_MAP: Record<string, number> = {
  Digit0: 7,
  Digit1: 8,
  Digit2: 9,
  Digit3: 10,
  Digit4: 11,
  Digit5: 12,
  Digit6: 13,
  Digit7: 14,
  Digit8: 15,
  Digit9: 16,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  KeyA: 29,
  KeyB: 30,
  KeyC: 31,
  KeyD: 32,
  KeyE: 33,
  KeyF: 34,
  KeyG: 35,
  KeyH: 36,
  KeyI: 37,
  KeyJ: 38,
  KeyK: 39,
  KeyL: 40,
  KeyM: 41,
  KeyN: 42,
  KeyO: 43,
  KeyP: 44,
  KeyQ: 45,
  KeyR: 46,
  KeyS: 47,
  KeyT: 48,
  KeyU: 49,
  KeyV: 50,
  KeyW: 51,
  KeyX: 52,
  KeyY: 53,
  KeyZ: 54,
  Comma: 55,
  Period: 56,
  AltLeft: 57,
  AltRight: 58,
  ShiftLeft: 59,
  ShiftRight: 60,
  Tab: 61,
  Space: 62,
  Enter: 66,
  NumpadEnter: 66,
  Backspace: 67,
  Backquote: 68,
  Minus: 69,
  Equal: 70,
  BracketLeft: 71,
  BracketRight: 72,
  Backslash: 73,
  Semicolon: 74,
  Quote: 75,
  Slash: 76,
  Escape: 111,
  Delete: 112,
  ControlLeft: 113,
  ControlRight: 114,
  CapsLock: 115,
  MetaLeft: 117,
  MetaRight: 118,
  Home: 122,
  End: 123,
  Insert: 124,
  PageUp: 92,
  PageDown: 93,
  F1: 131,
  F2: 132,
  F3: 133,
  F4: 134,
  F5: 135,
  F6: 136,
  F7: 137,
  F8: 138,
  F9: 139,
  F10: 140,
  F11: 141,
  F12: 142,
  NumLock: 143,
  Numpad0: 144,
  Numpad1: 145,
  Numpad2: 146,
  Numpad3: 147,
  Numpad4: 148,
  Numpad5: 149,
  Numpad6: 150,
  Numpad7: 151,
  Numpad8: 152,
  Numpad9: 153,
  NumpadDivide: 154,
  NumpadMultiply: 155,
  NumpadSubtract: 156,
  NumpadAdd: 157,
  NumpadDecimal: 158,
  NumpadComma: 159,
  NumpadEqual: 161
}

// Keys where macOS Cmd+<key> should transparently map to Android Ctrl+<key>
const MAC_CMD_TO_ANDROID_CTRL_CODES = new Set([
  'KeyC',
  'KeyV',
  'KeyX',
  'KeyA',
  'KeyZ',
  'KeyY',
  'ArrowLeft',
  'ArrowRight',
  'Backspace'
])

export interface KeyLikeEvent {
  code: string
  shiftKey: boolean
  ctrlKey: boolean
  altKey: boolean
  metaKey: boolean
  repeat?: boolean
}

export interface MappedAndroidKey {
  keycode: number
  metaState: number
  isPasteShortcut: boolean
  isMacCmdRemapped: boolean
}

export function mapDOMKeyToAndroid(ev: KeyLikeEvent, isMac: boolean): MappedAndroidKey | null {
  const keycode = ANDROID_KEY_CODE_MAP[ev.code]
  if (keycode === undefined) return null

  let metaState = 0
  let effectiveCtrl = ev.ctrlKey
  let effectiveMeta = ev.metaKey
  let isMacCmdRemapped = false

  if (isMac && ev.metaKey && !ev.ctrlKey && MAC_CMD_TO_ANDROID_CTRL_CODES.has(ev.code)) {
    effectiveCtrl = true
    effectiveMeta = false
    isMacCmdRemapped = true
  }

  if (ev.shiftKey) metaState |= AMETA_SHIFT_ON | AMETA_SHIFT_LEFT_ON
  if (ev.altKey) metaState |= AMETA_ALT_ON | AMETA_ALT_LEFT_ON
  if (effectiveCtrl) metaState |= AMETA_CTRL_ON | AMETA_CTRL_LEFT_ON
  if (effectiveMeta) metaState |= AMETA_META_ON | AMETA_META_LEFT_ON

  const isPasteShortcut = ev.code === 'KeyV' && effectiveCtrl && !ev.altKey

  return {
    keycode,
    metaState,
    isPasteShortcut,
    isMacCmdRemapped
  }
}

// USB HID Keyboard/Keypad Usage Page (0x07) mapping for UHID fallback mode
export const DOM_CODE_TO_HID_USAGE: Record<string, number> = {
  KeyA: 0x04,
  KeyB: 0x05,
  KeyC: 0x06,
  KeyD: 0x07,
  KeyE: 0x08,
  KeyF: 0x09,
  KeyG: 0x0a,
  KeyH: 0x0b,
  KeyI: 0x0c,
  KeyJ: 0x0d,
  KeyK: 0x0e,
  KeyL: 0x0f,
  KeyM: 0x10,
  KeyN: 0x11,
  KeyO: 0x12,
  KeyP: 0x13,
  KeyQ: 0x14,
  KeyR: 0x15,
  KeyS: 0x16,
  KeyT: 0x17,
  KeyU: 0x18,
  KeyV: 0x19,
  KeyW: 0x1a,
  KeyX: 0x1b,
  KeyY: 0x1c,
  KeyZ: 0x1d,
  Digit1: 0x1e,
  Digit2: 0x1f,
  Digit3: 0x20,
  Digit4: 0x21,
  Digit5: 0x22,
  Digit6: 0x23,
  Digit7: 0x24,
  Digit8: 0x25,
  Digit9: 0x26,
  Digit0: 0x27,
  Enter: 0x28,
  NumpadEnter: 0x28,
  Escape: 0x29,
  Backspace: 0x2a,
  Tab: 0x2b,
  Space: 0x2c,
  Minus: 0x2d,
  Equal: 0x2e,
  BracketLeft: 0x2f,
  BracketRight: 0x30,
  Backslash: 0x31,
  Semicolon: 0x33,
  Quote: 0x34,
  Backquote: 0x35,
  Comma: 0x36,
  Period: 0x37,
  Slash: 0x38,
  CapsLock: 0x39,
  F1: 0x3a,
  F2: 0x3b,
  F3: 0x3c,
  F4: 0x3d,
  F5: 0x3e,
  F6: 0x3f,
  F7: 0x40,
  F8: 0x41,
  F9: 0x42,
  F10: 0x43,
  F11: 0x44,
  F12: 0x45,
  Insert: 0x49,
  Home: 0x4a,
  PageUp: 0x4b,
  Delete: 0x4c,
  End: 0x4d,
  PageDown: 0x4e,
  ArrowRight: 0x4f,
  ArrowLeft: 0x50,
  ArrowDown: 0x51,
  ArrowUp: 0x52,
  NumLock: 0x53,
  NumpadDivide: 0x54,
  NumpadMultiply: 0x55,
  NumpadSubtract: 0x56,
  NumpadAdd: 0x57,
  Numpad1: 0x59,
  Numpad2: 0x5a,
  Numpad3: 0x5b,
  Numpad4: 0x5c,
  Numpad5: 0x5d,
  Numpad6: 0x5e,
  Numpad7: 0x5f,
  Numpad8: 0x60,
  Numpad9: 0x61,
  Numpad0: 0x62,
  NumpadDecimal: 0x63
}

export const HID_MODIFIER_BIT_MAP: Record<string, number> = {
  ControlLeft: 0x01,
  ShiftLeft: 0x02,
  AltLeft: 0x04,
  MetaLeft: 0x08,
  ControlRight: 0x10,
  ShiftRight: 0x20,
  AltRight: 0x40,
  MetaRight: 0x80
}
