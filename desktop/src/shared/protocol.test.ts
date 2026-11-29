import { describe, expect, it } from 'vitest'
import {
  ACTION_CMD_PASTE_PREFLIGHT,
  ACTION_CMD_SCREEN_OFF,
  ACTION_DOWN,
  CMD_ACTION,
  CMD_KEY_EVENT,
  CMD_PING,
  CMD_SCROLL_EVENT,
  CMD_TEXT_IME_COMMIT,
  CMD_TOUCH_EVENT,
  CMD_UHID_REPORT,
  decodeDownlinkFrame,
  encodeActionCmd,
  encodeKeyEvent,
  encodePing,
  encodeScrollEvent,
  encodeTextIMECommit,
  encodeTouchEvent,
  encodeUHIDReport,
  FRAME_AUDIO_CONFIG,
  FRAME_AUDIO_DATA,
  FRAME_PONG,
  FRAME_SESSION_ALERT,
  FRAME_SESSION_STATS,
  FRAME_VIDEO_CONFIG,
  FRAME_VIDEO_DATA
} from './protocol'

describe('binary data-plane protocol', () => {
  it('decodes VIDEO_CONFIG and VIDEO_DATA frames matching Go Core big-endian wire layout', () => {
    const codecStr = new TextEncoder().encode('avc1.640028')
    const annexB = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28])
    const buf = new ArrayBuffer(12 + codecStr.length + annexB.length)
    const view = new DataView(buf)
    view.setUint8(0, FRAME_VIDEO_CONFIG)
    view.setUint8(1, 0) // h264
    view.setUint32(2, 1080, false)
    view.setUint32(6, 2400, false)
    view.setUint16(10, codecStr.length, false)
    new Uint8Array(buf, 12, codecStr.length).set(codecStr)
    new Uint8Array(buf, 12 + codecStr.length).set(annexB)

    const decoded = decodeDownlinkFrame(buf)
    expect(decoded).not.toBeNull()
    if (!decoded) throw new Error('decoded is null')
    expect(decoded.type).toBe(FRAME_VIDEO_CONFIG)
    if (decoded.type === FRAME_VIDEO_CONFIG) {
      expect(decoded.codec).toBe('h264')
      expect(decoded.width).toBe(1080)
      expect(decoded.height).toBe(2400)
      expect(decoded.codecString).toBe('avc1.640028')
      expect(Array.from(decoded.configAnnexB)).toEqual(Array.from(annexB))
    }

    const vBuf = new ArrayBuffer(14)
    const vView = new DataView(vBuf)
    vView.setUint8(0, FRAME_VIDEO_DATA)
    vView.setUint8(1, 1) // keyframe
    vView.setBigUint64(2, 987654n, false)
    new Uint8Array(vBuf, 10).set([0x65, 0x01, 0x02, 0x03])
    const vFrame = decodeDownlinkFrame(vBuf)
    expect(vFrame?.type).toBe(FRAME_VIDEO_DATA)
    if (vFrame?.type === FRAME_VIDEO_DATA) {
      expect(vFrame.isKey).toBe(true)
      expect(vFrame.ptsUs).toBe(987654)
      expect(Array.from(vFrame.payload)).toEqual([0x65, 0x01, 0x02, 0x03])
    }
  })

  it('decodes AUDIO_CONFIG, AUDIO_DATA, STATS, ALERT, and PONG frames', () => {
    const aCfg = new ArrayBuffer(8)
    const av = new DataView(aCfg)
    av.setUint8(0, FRAME_AUDIO_CONFIG)
    av.setUint32(2, 48000, false)
    av.setUint8(6, 2)
    av.setUint8(7, 1)
    const dACfg = decodeDownlinkFrame(aCfg)
    expect(dACfg).toEqual({ type: FRAME_AUDIO_CONFIG, sampleRate: 48000, channels: 2, codec: 'opus' })

    const aData = new ArrayBuffer(13)
    const adv = new DataView(aData)
    adv.setUint8(0, FRAME_AUDIO_DATA)
    adv.setBigUint64(2, 42000n, false)
    new Uint8Array(aData, 10).set([0xaa, 0xbb, 0xcc])
    const dAData = decodeDownlinkFrame(aData)
    expect(dAData?.type).toBe(FRAME_AUDIO_DATA)

    const statsJson = new TextEncoder().encode(
      JSON.stringify({ fps: 60, bitrateKbps: 8000, audioActive: true, state: 'STREAMING', reconnectAttempt: 0, screenOff: false })
    )
    const sBuf = new Uint8Array(2 + statsJson.length)
    sBuf[0] = FRAME_SESSION_STATS
    sBuf.set(statsJson, 2)
    const dStats = decodeDownlinkFrame(sBuf.buffer)
    expect(dStats?.type).toBe(FRAME_SESSION_STATS)

    const alertJson = new TextEncoder().encode(
      JSON.stringify({ code: 'WARN_INPUT_PERMISSION_DENIED', vendor: 'xiaomi', message: 'denied' })
    )
    const alBuf = new Uint8Array(2 + alertJson.length)
    alBuf[0] = FRAME_SESSION_ALERT
    alBuf.set(alertJson, 2)
    const dAlert = decodeDownlinkFrame(alBuf.buffer)
    expect(dAlert?.type).toBe(FRAME_SESSION_ALERT)

    const pong = new ArrayBuffer(10)
    const pv = new DataView(pong)
    pv.setUint8(0, FRAME_PONG)
    pv.setBigUint64(2, 123456789n, false)
    expect(decodeDownlinkFrame(pong)).toEqual({ type: FRAME_PONG, clientTsMs: 123456789 })
  })

  it('encodes all uplink command frames with exact Go Core byte sizes and offsets', () => {
    const touch = new DataView(encodeTouchEvent(ACTION_DOWN, -1n, 500, 1200, 1080, 2400, 65535, 1))
    expect(touch.byteLength).toBe(28)
    expect(touch.getUint8(0)).toBe(CMD_TOUCH_EVENT)
    expect(touch.getUint8(1)).toBe(ACTION_DOWN)
    expect(touch.getBigInt64(2, false)).toBe(-1n)
    expect(touch.getInt32(10, false)).toBe(500)
    expect(touch.getInt32(14, false)).toBe(1200)
    expect(touch.getUint16(18, false)).toBe(1080)
    expect(touch.getUint16(20, false)).toBe(2400)
    expect(touch.getUint16(22, false)).toBe(65535)
    expect(touch.getUint32(24, false)).toBe(1)

    const scroll = new DataView(encodeScrollEvent(100, 200, 1080, 2400, 0.25, -0.5, 0))
    expect(scroll.byteLength).toBe(26)
    expect(scroll.getUint8(0)).toBe(CMD_SCROLL_EVENT)
    expect(scroll.getFloat32(14, false)).toBeCloseTo(0.25)
    expect(scroll.getFloat32(18, false)).toBeCloseTo(-0.5)

    const key = new DataView(encodeKeyEvent(ACTION_DOWN, 50, 0, 0x1000))
    expect(key.byteLength).toBe(14)
    expect(key.getUint8(0)).toBe(CMD_KEY_EVENT)
    expect(key.getUint32(2, false)).toBe(50)

    const ime = encodeTextIMECommit('你好')
    const imeView = new DataView(ime)
    expect(imeView.getUint8(0)).toBe(CMD_TEXT_IME_COMMIT)
    expect(imeView.getUint32(2, false)).toBe(6) // UTF-8 byte length of 你好

    const act1 = new Uint8Array(encodeActionCmd(ACTION_CMD_PASTE_PREFLIGHT))
    expect(Array.from(act1)).toEqual([CMD_ACTION, 10])
    const act2 = new Uint8Array(encodeActionCmd(ACTION_CMD_SCREEN_OFF, 1))
    expect(Array.from(act2)).toEqual([CMD_ACTION, 8, 1])

    const uhid = new Uint8Array(encodeUHIDReport(0x02, [0x04]))
    expect(Array.from(uhid)).toEqual([CMD_UHID_REPORT, 0, 0x02, 0, 0x04, 0, 0, 0, 0, 0])

    const ping = new DataView(encodePing(777888))
    expect(ping.byteLength).toBe(10)
    expect(ping.getUint8(0)).toBe(CMD_PING)
    expect(ping.getBigUint64(2, false)).toBe(777888n)
  })

  it('safely returns null on truncated or malformed JSON STATS/ALERT frames (R1DM-011 / R1DR-015)', () => {
    const emptyStats = new Uint8Array([FRAME_SESSION_STATS, 0]).buffer
    expect(decodeDownlinkFrame(emptyStats)).toBeNull()

    const corruptStats = new Uint8Array([FRAME_SESSION_STATS, 0, 0x7b, 0x22, 0x62, 0x61, 0x64]).buffer
    expect(decodeDownlinkFrame(corruptStats)).toBeNull()

    const corruptAlert = new Uint8Array([FRAME_SESSION_ALERT, 0, 0x6e, 0x6f, 0x74, 0x6a, 0x73, 0x6f, 0x6e]).buffer
    expect(decodeDownlinkFrame(corruptAlert)).toBeNull()
  })
})
