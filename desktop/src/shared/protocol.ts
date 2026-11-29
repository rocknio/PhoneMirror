import type { SessionAlertPayload, SessionStatsPayload } from './types'

// Downlink frame types (Server -> Mirror Renderer), matching core/internal/scrcpy/session.go
export const FRAME_VIDEO_CONFIG = 0x01
export const FRAME_VIDEO_DATA = 0x02
export const FRAME_AUDIO_CONFIG = 0x03
export const FRAME_AUDIO_DATA = 0x04
export const FRAME_SESSION_STATS = 0x05
export const FRAME_SESSION_ALERT = 0x06
export const FRAME_PONG = 0x07

// Uplink command types (Mirror Renderer -> Server), matching core/internal/scrcpy/session.go
export const CMD_TOUCH_EVENT = 0x10
export const CMD_SCROLL_EVENT = 0x11
export const CMD_KEY_EVENT = 0x12
export const CMD_TEXT_IME_COMMIT = 0x13
export const CMD_ACTION = 0x14
export const CMD_UHID_REPORT = 0x15
export const CMD_PING = 0x16

// Touch & Key actions
export const ACTION_DOWN = 0
export const ACTION_UP = 1
export const ACTION_MOVE = 2

// Action command sub-codes for CMD_ACTION (0x14)
export const ACTION_CMD_BACK = 1
export const ACTION_CMD_HOME = 2
export const ACTION_CMD_APP_SWITCH = 3
export const ACTION_CMD_VOL_UP = 4
export const ACTION_CMD_VOL_DOWN = 5
export const ACTION_CMD_POWER = 6
export const ACTION_CMD_ROTATE = 7
export const ACTION_CMD_SCREEN_OFF = 8
export const ACTION_CMD_EXPAND_NOTIF = 9
export const ACTION_CMD_PASTE_PREFLIGHT = 10
export const ACTION_CMD_RESET_VIDEO = 11

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export type DownlinkFrame =
  | {
      type: typeof FRAME_VIDEO_CONFIG
      codec: 'h264' | 'h265'
      width: number
      height: number
      codecString: string
      configAnnexB: Uint8Array
    }
  | {
      type: typeof FRAME_VIDEO_DATA
      isKey: boolean
      ptsUs: number
      payload: Uint8Array
    }
  | {
      type: typeof FRAME_AUDIO_CONFIG
      sampleRate: number
      channels: number
      codec: 'opus'
    }
  | {
      type: typeof FRAME_AUDIO_DATA
      ptsUs: number
      payload: Uint8Array
    }
  | {
      type: typeof FRAME_SESSION_STATS
      stats: SessionStatsPayload
    }
  | {
      type: typeof FRAME_SESSION_ALERT
      alert: SessionAlertPayload
    }
  | {
      type: typeof FRAME_PONG
      clientTsMs: number
    }

export function decodeDownlinkFrame(buffer: ArrayBuffer): DownlinkFrame | null {
  if (buffer.byteLength < 2) return null
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  const frameType = view.getUint8(0)
  const flags = view.getUint8(1)

  switch (frameType) {
    case FRAME_VIDEO_CONFIG: {
      if (buffer.byteLength < 12) return null
      const width = view.getUint32(2, false)
      const height = view.getUint32(6, false)
      const codecStrLen = view.getUint16(10, false)
      if (buffer.byteLength < 12 + codecStrLen) return null
      const codecString = textDecoder.decode(bytes.subarray(12, 12 + codecStrLen))
      const configAnnexB = bytes.slice(12 + codecStrLen)
      return {
        type: FRAME_VIDEO_CONFIG,
        codec: (flags & 1) === 1 ? 'h265' : 'h264',
        width,
        height,
        codecString,
        configAnnexB
      }
    }

    case FRAME_VIDEO_DATA: {
      if (buffer.byteLength < 10) return null
      const ptsUs = Number(view.getBigUint64(2, false))
      const payload = bytes.subarray(10)
      return {
        type: FRAME_VIDEO_DATA,
        isKey: (flags & 1) === 1,
        ptsUs,
        payload
      }
    }

    case FRAME_AUDIO_CONFIG: {
      if (buffer.byteLength < 8) return null
      const sampleRate = view.getUint32(2, false)
      const channels = view.getUint8(6)
      return {
        type: FRAME_AUDIO_CONFIG,
        sampleRate,
        channels,
        codec: 'opus'
      }
    }

    case FRAME_AUDIO_DATA: {
      if (buffer.byteLength < 10) return null
      const ptsUs = Number(view.getBigUint64(2, false))
      const payload = bytes.subarray(10)
      return {
        type: FRAME_AUDIO_DATA,
        ptsUs,
        payload
      }
    }

    case FRAME_SESSION_STATS: {
      if (buffer.byteLength <= 2) return null
      try {
        const jsonStr = textDecoder.decode(bytes.subarray(2))
        const stats = JSON.parse(jsonStr) as SessionStatsPayload
        if (!stats || typeof stats !== 'object') return null
        return { type: FRAME_SESSION_STATS, stats }
      } catch {
        return null
      }
    }

    case FRAME_SESSION_ALERT: {
      if (buffer.byteLength <= 2) return null
      try {
        const jsonStr = textDecoder.decode(bytes.subarray(2))
        const alert = JSON.parse(jsonStr) as SessionAlertPayload
        if (!alert || typeof alert !== 'object') return null
        return { type: FRAME_SESSION_ALERT, alert }
      } catch {
        return null
      }
    }

    case FRAME_PONG: {
      if (buffer.byteLength < 10) return null
      const clientTsMs = Number(view.getBigUint64(2, false))
      return { type: FRAME_PONG, clientTsMs }
    }

    default:
      return null
  }
}

export function encodeTouchEvent(
  action: number,
  pointerId: bigint,
  x: number,
  y: number,
  screenW: number,
  screenH: number,
  pressure: number,
  buttons: number
): ArrayBuffer {
  const buf = new ArrayBuffer(28)
  const view = new DataView(buf)
  view.setUint8(0, CMD_TOUCH_EVENT)
  view.setUint8(1, action & 0xff)
  view.setBigInt64(2, pointerId, false)
  view.setInt32(10, Math.round(x), false)
  view.setInt32(14, Math.round(y), false)
  view.setUint16(18, screenW & 0xffff, false)
  view.setUint16(20, screenH & 0xffff, false)
  view.setUint16(22, Math.max(0, Math.min(65535, Math.round(pressure))), false)
  view.setUint32(24, buttons >>> 0, false)
  return buf
}

export function encodeScrollEvent(
  x: number,
  y: number,
  screenW: number,
  screenH: number,
  hScroll: number,
  vScroll: number,
  buttons: number
): ArrayBuffer {
  const buf = new ArrayBuffer(26)
  const view = new DataView(buf)
  view.setUint8(0, CMD_SCROLL_EVENT)
  view.setUint8(1, 0)
  view.setInt32(2, Math.round(x), false)
  view.setInt32(6, Math.round(y), false)
  view.setUint16(10, screenW & 0xffff, false)
  view.setUint16(12, screenH & 0xffff, false)
  view.setFloat32(14, hScroll, false)
  view.setFloat32(18, vScroll, false)
  view.setUint32(22, buttons >>> 0, false)
  return buf
}

export function encodeKeyEvent(
  action: number,
  keycode: number,
  repeat: number,
  metaState: number
): ArrayBuffer {
  const buf = new ArrayBuffer(14)
  const view = new DataView(buf)
  view.setUint8(0, CMD_KEY_EVENT)
  view.setUint8(1, action & 0xff)
  view.setUint32(2, keycode >>> 0, false)
  view.setUint32(6, repeat >>> 0, false)
  view.setUint32(10, metaState >>> 0, false)
  return buf
}

export function encodeTextIMECommit(text: string): ArrayBuffer {
  const encoded = textEncoder.encode(text)
  const buf = new ArrayBuffer(6 + encoded.byteLength)
  const view = new DataView(buf)
  view.setUint8(0, CMD_TEXT_IME_COMMIT)
  view.setUint8(1, 0)
  view.setUint32(2, encoded.byteLength, false)
  new Uint8Array(buf, 6).set(encoded)
  return buf
}

export function encodeActionCmd(cmd: number, param?: number): ArrayBuffer {
  const hasParam = param !== undefined
  const buf = new ArrayBuffer(hasParam ? 3 : 2)
  const view = new DataView(buf)
  view.setUint8(0, CMD_ACTION)
  view.setUint8(1, cmd & 0xff)
  if (hasParam) {
    view.setUint8(2, param! & 0xff)
  }
  return buf
}

export function encodeUHIDReport(modifier: number, keys: number[]): ArrayBuffer {
  const buf = new ArrayBuffer(10)
  const bytes = new Uint8Array(buf)
  bytes[0] = CMD_UHID_REPORT
  bytes[1] = 0
  bytes[2] = modifier & 0xff
  bytes[3] = 0 // reserved
  for (let i = 0; i < 6; i++) {
    bytes[4 + i] = (keys[i] ?? 0) & 0xff
  }
  return buf
}

export function encodePing(clientTsMs: number): ArrayBuffer {
  const buf = new ArrayBuffer(10)
  const view = new DataView(buf)
  view.setUint8(0, CMD_PING)
  view.setUint8(1, 0)
  view.setBigUint64(2, BigInt(Math.max(0, Math.floor(clientTsMs))), false)
  return buf
}
