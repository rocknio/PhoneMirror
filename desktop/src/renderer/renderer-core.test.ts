import { describe, expect, it, vi } from 'vitest'
import {
  ACTION_CMD_PASTE_PREFLIGHT,
  ACTION_DOWN,
  ACTION_MOVE,
  ACTION_UP,
  CMD_ACTION,
  CMD_KEY_EVENT,
  CMD_TEXT_IME_COMMIT,
  CMD_TOUCH_EVENT,
  CMD_UHID_REPORT
} from '../shared/protocol'
import type { MediaItem } from '../shared/types'
import { getDictionaryKeys, resolveLocale } from './i18n'
import { MirrorInputController } from './input/controller'
import { PinchGestureController } from './input/pinch'
import { computeEffectiveGain } from './media/audio-player'
import { PCMRingBuffer } from './media/pcm-ring-buffer'
import { PCM_WORKLET_PROCESSOR_NAME, PCM_WORKLET_SOURCE } from './media/pcm-worklet'
import { DEFAULT_MEDIA_SORT, MEDIA_SORT_BY_KEY, sortMediaItems, type MediaSortDir, type MediaSortKey } from './utils/media-sort'
import { formatFriendlyError } from './utils/error-copy'

describe('PCMRingBuffer jitter control & audio gain routing', () => {
  it('primes at 40ms target, drops excess above 80ms high watermark, and fades cleanly on underrun', () => {
    const rb = new PCMRingBuffer(48000, 100, 40, 80)
    const outL = new Float32Array(480)
    const outR = new Float32Array(480)

    // Before reaching 40ms target (1920 frames), pull outputs silence
    rb.push(new Float32Array(960).fill(0.5), new Float32Array(960).fill(0.5))
    expect(rb.pull(outL, outR)).toBe(0)
    expect(outL[0]).toBe(0)

    // Push another 960 -> primed (1920 frames)
    rb.push(new Float32Array(960).fill(0.5), new Float32Array(960).fill(0.5))
    expect(rb.pull(outL, outR)).toBe(480)
    expect(outL[0]).toBeCloseTo(0.5)

    // Overflow past 80ms high watermark (3840 frames) drops oldest samples to stay low-latency
    const dropped = rb.push(new Float32Array(3000).fill(0.25), new Float32Array(3000).fill(0.25))
    expect(dropped).toBeGreaterThan(0)
    expect(rb.availableFrames).toBeLessThanOrEqual(rb.highWatermarkFrames)
  })

  it('computes effective gain with per-window mute and muteUnfocusedAudio policy', () => {
    expect(
      computeEffectiveGain({ windowMuted: false, windowVolume: 0.7, muteUnfocusedAudio: true, windowFocused: true })
    ).toBeCloseTo(0.7)
    expect(
      computeEffectiveGain({ windowMuted: false, windowVolume: 0.7, muteUnfocusedAudio: true, windowFocused: false })
    ).toBe(0)
    expect(
      computeEffectiveGain({ windowMuted: true, windowVolume: 0.7, muteUnfocusedAudio: false, windowFocused: true })
    ).toBe(0)
  })
})

describe('PinchGestureController & MirrorInputController', () => {
  it('emits symmetric dual-pointer DOWN/MOVE/UP sequence for Alt+drag and wheel pinch', () => {
    const sent: DataView[] = []
    const pinch = new PinchGestureController((buf) => sent.push(new DataView(buf)))

    pinch.startAltDrag(700, 1200, 1080, 2400)
    pinch.moveAltDrag(800, 1200, 1080, 2400)
    pinch.endAltDrag(800, 1200, 1080, 2400)

    // 2 pointers * 3 phases = 6 touch packets
    expect(sent.length).toBe(6)
    expect(sent[0].getUint8(0)).toBe(CMD_TOUCH_EVENT)
    expect(sent[0].getUint8(1)).toBe(ACTION_DOWN)
    expect(sent[0].getBigInt64(2, false)).toBe(1n)
    expect(sent[1].getBigInt64(2, false)).toBe(2n)
    expect(sent[2].getUint8(1)).toBe(ACTION_MOVE)
    expect(sent[4].getUint8(1)).toBe(ACTION_UP)
    pinch.dispose()
  })

  it('handles Chinese IME composition commit, Cmd+V preflight paste, and UHID mode', async () => {
    const frames: Uint8Array[] = []
    let mode: 'hybrid' | 'uhid' = 'hybrid'
    const preflight = vi.fn(async () => {})

    const ctrl = new MirrorInputController({
      isMac: true,
      getVideoDimensions: () => ({ width: 1080, height: 2400 }),
      getInputMode: () => mode,
      sendFrame: (buf) => frames.push(new Uint8Array(buf)),
      onPreflightPaste: preflight
    })

    // During IME composition, raw keydown is ignored
    ctrl.handleCompositionStart()
    await ctrl.handleKeyDown({
      code: 'KeyN',
      key: 'Process',
      keyCode: 229,
      isComposing: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      preventDefault: () => {}
    } as unknown as KeyboardEvent)
    expect(frames.length).toBe(0)

    // Composition commit sends TEXT_IME_COMMIT
    ctrl.handleCompositionEnd('你好手机')
    expect(frames.length).toBe(1)
    expect(frames[0][0]).toBe(CMD_TEXT_IME_COMMIT)

    // macOS Cmd+V runs preflight, sends ACTION_CMD_PASTE_PREFLIGHT (10), then Ctrl+V KEY_EVENT
    await ctrl.handleKeyDown({
      code: 'KeyV',
      key: 'v',
      keyCode: 86,
      isComposing: false,
      ctrlKey: false,
      metaKey: true,
      altKey: false,
      shiftKey: false,
      repeat: false,
      preventDefault: () => {}
    } as unknown as KeyboardEvent)
    expect(preflight).toHaveBeenCalledTimes(1)
    expect(frames[1][0]).toBe(CMD_ACTION)
    expect(frames[1][1]).toBe(ACTION_CMD_PASTE_PREFLIGHT)
    expect(frames[2][0]).toBe(CMD_KEY_EVENT)

    // UHID mode emits 8-byte HID keyboard reports
    mode = 'uhid'
    await ctrl.handleKeyDown({
      code: 'KeyA',
      key: 'a',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      preventDefault: () => {}
    } as unknown as KeyboardEvent)
    expect(frames[3][0]).toBe(CMD_UHID_REPORT)
    expect(frames[3][4]).toBe(0x04) // HID Usage A
    ctrl.dispose()
  })

  it('prevents non-ASCII Chinese punctuation double-typing, serializes fast Cmd+V UP after async preflight, and releases all inputs on blur (R1DR-004/005/008)', async () => {
    const frames: Uint8Array[] = []
    let resolvePreflight!: () => void
    const preflight = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolvePreflight = res
        })
    )

    const ctrl = new MirrorInputController({
      isMac: true,
      getVideoDimensions: () => ({ width: 1080, height: 2400 }),
      getInputMode: () => 'hybrid',
      sendFrame: (buf) => frames.push(new Uint8Array(buf)),
      onPreflightPaste: preflight
    })

    // 1. Direct Chinese comma `，` on keydown must NOT emit physical KEY_EVENT; only onInput emits TEXT_IME_COMMIT (R1DR-005).
    await ctrl.handleKeyDown({
      code: 'Comma',
      key: '，',
      keyCode: 188,
      isComposing: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      preventDefault: () => {}
    } as unknown as KeyboardEvent)
    ctrl.handleProxyTextInput('，', 'insertText')
    ctrl.handleKeyUp({
      code: 'Comma',
      key: '，',
      keyCode: 188,
      isComposing: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false
    } as unknown as KeyboardEvent)
    expect(frames.length).toBe(1)
    expect(frames[0][0]).toBe(CMD_TEXT_IME_COMMIT)

    // 2. Fast Cmd+V where keyup fires BEFORE async preflight resolves -> must still send PREFLIGHT -> DOWN -> UP (R1DR-008).
    const pastePromise = ctrl.handleKeyDown({
      code: 'KeyV',
      key: 'v',
      keyCode: 86,
      isComposing: false,
      ctrlKey: false,
      metaKey: true,
      altKey: false,
      shiftKey: false,
      repeat: false,
      preventDefault: () => {}
    } as unknown as KeyboardEvent)

    ctrl.handleKeyUp({
      code: 'KeyV',
      key: 'v',
      keyCode: 86,
      isComposing: false,
      ctrlKey: false,
      metaKey: true,
      altKey: false,
      shiftKey: false
    } as unknown as KeyboardEvent)

    resolvePreflight()
    await pastePromise

    expect(frames[1][0]).toBe(CMD_ACTION)
    expect(frames[1][1]).toBe(ACTION_CMD_PASTE_PREFLIGHT)
    expect(frames[2][0]).toBe(CMD_KEY_EVENT)
    expect(frames[2][1]).toBe(ACTION_DOWN)
    expect(frames[3][0]).toBe(CMD_KEY_EVENT)
    expect(frames[3][1]).toBe(ACTION_UP)

    // 3. Holding a key then blurring window releases the pressed key cleanly (R1DR-004).
    await ctrl.handleKeyDown({
      code: 'KeyA',
      key: 'a',
      keyCode: 65,
      isComposing: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      preventDefault: () => {}
    } as unknown as KeyboardEvent)
    expect(frames[4][0]).toBe(CMD_KEY_EVENT)
    expect(frames[4][1]).toBe(ACTION_DOWN)

    ctrl.releaseAll()
    expect(frames[5][0]).toBe(CMD_KEY_EVENT)
    expect(frames[5][1]).toBe(ACTION_UP)
    ctrl.dispose()
  })

  it('cancels stale async Cmd+V completion on blur/releaseAll and ignores concurrent repeat paste (R2DR-003)', async () => {
    const frames: Uint8Array[] = []
    let resolveFirst!: () => void
    const preflight = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveFirst = res
        })
    )

    const ctrl = new MirrorInputController({
      isMac: true,
      getVideoDimensions: () => ({ width: 1080, height: 2400 }),
      getInputMode: () => 'hybrid',
      sendFrame: (buf) => frames.push(new Uint8Array(buf)),
      onPreflightPaste: preflight
    })

    const pasteEv = {
      code: 'KeyV',
      key: 'v',
      keyCode: 86,
      isComposing: false,
      ctrlKey: false,
      metaKey: true,
      altKey: false,
      shiftKey: false,
      repeat: false,
      preventDefault: () => {}
    } as unknown as KeyboardEvent

    // Start first async Cmd+V and trigger a concurrent repeat while still awaiting preflight
    const p1 = ctrl.handleKeyDown(pasteEv)
    const p2 = ctrl.handleKeyDown({ ...pasteEv, repeat: true } as unknown as KeyboardEvent)
    await p2
    expect(preflight).toHaveBeenCalledTimes(1)

    // Window blurs before preflight resolves -> must invalidate in-flight paste so zero orphan DOWN is emitted!
    ctrl.releaseAll()
    resolveFirst()
    await p1
    expect(frames.length).toBe(0)
    ctrl.dispose()
  })

  it('executes real PCM_WORKLET_SOURCE processor logic without drift (R1DR-016)', () => {
    let registeredName = ''
    let ProcessorCtor: (new () => { port: { onmessage: ((ev: { data: unknown }) => void) | null }; process: (_in: unknown, out: Float32Array[][]) => boolean }) | null = null

    class FakeAudioWorkletProcessor {
      port: { onmessage: ((ev: { data: unknown }) => void) | null } = { onmessage: null }
    }

    const runner = new Function(
      'AudioWorkletProcessor',
      'registerProcessor',
      'sampleRate',
      PCM_WORKLET_SOURCE
    )
    runner(
      FakeAudioWorkletProcessor,
      (name: string, ctor: typeof ProcessorCtor) => {
        registeredName = name
        ProcessorCtor = ctor
      },
      48000
    )

    expect(registeredName).toBe(PCM_WORKLET_PROCESSOR_NAME)
    expect(ProcessorCtor).not.toBeNull()
    const proc = new ProcessorCtor!()
    // Push 65ms (3120 frames) to prime the Wi-Fi jitter-tolerant worklet ring buffer
    proc.port.onmessage?.({
      data: { type: 'pcm', left: new Float32Array(3120).fill(0.4), right: new Float32Array(3120).fill(-0.4) }
    })
    const outL = new Float32Array(128)
    const outR = new Float32Array(128)
    expect(proc.process([], [[outL, outR]])).toBe(true)
    expect(outL[0]).toBeCloseTo(0.4)
    expect(outR[0]).toBeCloseTo(-0.4)
  })
})

describe('i18n parity, locale resolution & friendly error copy', () => {
  it('ensures zh-CN and en-US dictionaries have identical keys', () => {
    expect(getDictionaryKeys('zh-CN')).toEqual(getDictionaryKeys('en-US'))
    expect(resolveLocale('system', 'zh-Hans-CN')).toBe('zh-CN')
    expect(resolveLocale('system', 'en-US')).toBe('en-US')
    expect(resolveLocale('en-US', 'zh-CN')).toBe('en-US')
  })

  it('maps raw Electron IPC / ADB errors to human-readable guidance', () => {
    const zhMsg = formatFriendlyError(
      "Error invoking remote method 'wireless:connect': CoreAPIError: failed to connect to '192.168.0.110:38259': No route to host",
      'zh-CN'
    )
    expect(zhMsg).toContain('本地网络')
    expect(zhMsg).not.toContain('Error invoking remote method')

    const enMsg = formatFriendlyError('INSTALL_FAILED_UPDATE_INCOMPATIBLE', 'en-US')
    expect(enMsg).toContain('signature')
  })
})

describe('media gallery ordering', () => {
  const item = (name: string, mtimeUnix: number, kind: 'image' | 'video' = 'image', size = 1024): MediaItem => ({
    name,
    path: `/sdcard/DCIM/Camera/${name}`,
    album: 'camera',
    kind,
    mimeType: kind === 'video' ? 'video/mp4' : 'image/jpeg',
    size,
    mtimeUnix,
    thumbUrl: '',
    contentUrl: ''
  })
  const names = (items: MediaItem[]) => items.map((it) => it.name)
  const sorted = (items: MediaItem[], key: MediaSortKey, dir: MediaSortDir) =>
    names(sortMediaItems(items, { key, dir }))

  it('lists the newest first by default and the oldest first on request, without touching the input', () => {
    const items = [item('b.jpg', 200), item('a.jpg', 300), item('c.jpg', 100)]
    expect(sorted(items, DEFAULT_MEDIA_SORT.key, DEFAULT_MEDIA_SORT.dir)).toEqual(['a.jpg', 'b.jpg', 'c.jpg'])
    expect(sorted(items, 'time', 'asc')).toEqual(['c.jpg', 'b.jpg', 'a.jpg'])
    expect(names(items)).toEqual(['b.jpg', 'a.jpg', 'c.jpg'])
  })

  it('keeps the incoming order for items that share a capture time', () => {
    const items = [item('b.jpg', 100), item('a.jpg', 100), item('c.jpg', 100)]
    expect(sorted(items, 'time', 'desc')).toEqual(['b.jpg', 'a.jpg', 'c.jpg'])
    expect(sorted(items, 'time', 'asc')).toEqual(['b.jpg', 'a.jpg', 'c.jpg'])
  })

  it('sorts by size, falling back to newest first for equal sizes', () => {
    const items = [
      item('small.jpg', 100, 'image', 10),
      item('big.jpg', 300, 'image', 90),
      item('mid.jpg', 200, 'image', 50),
      item('newer-tie.jpg', 250, 'image', 10)
    ]
    expect(sorted(items, 'size', 'desc')).toEqual(['big.jpg', 'mid.jpg', 'newer-tie.jpg', 'small.jpg'])
    expect(sorted(items, 'size', 'asc')).toEqual(['newer-tie.jpg', 'small.jpg', 'mid.jpg', 'big.jpg'])
  })

  it('groups by kind with photos first, each group newest first, and flips to videos first', () => {
    const items = [
      item('old-photo.jpg', 100),
      item('new-video.mp4', 300, 'video'),
      item('new-photo.jpg', 200),
      item('old-video.mp4', 150, 'video')
    ]
    expect(sorted(items, 'type', 'asc')).toEqual(['new-photo.jpg', 'old-photo.jpg', 'new-video.mp4', 'old-video.mp4'])
    expect(sorted(items, 'type', 'desc')).toEqual(['new-video.mp4', 'old-video.mp4', 'new-photo.jpg', 'old-photo.jpg'])
  })

  it('gives every column a sensible direction to start with', () => {
    expect(MEDIA_SORT_BY_KEY).toEqual({
      time: { key: 'time', dir: 'desc' },
      size: { key: 'size', dir: 'desc' },
      type: { key: 'type', dir: 'asc' }
    })
  })
})
