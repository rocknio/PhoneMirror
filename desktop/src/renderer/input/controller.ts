import {
  DOM_CODE_TO_HID_USAGE,
  HID_MODIFIER_BIT_MAP,
  mapDOMKeyToAndroid
} from '../../shared/keymap'
import {
  ACTION_CMD_BACK,
  ACTION_CMD_HOME,
  ACTION_CMD_PASTE_PREFLIGHT,
  ACTION_DOWN,
  ACTION_MOVE,
  ACTION_UP,
  encodeActionCmd,
  encodeKeyEvent,
  encodeScrollEvent,
  encodeTextIMECommit,
  encodeTouchEvent,
  encodeUHIDReport
} from '../../shared/protocol'
import type { InputMode } from '../../shared/types'
import { PinchGestureController } from './pinch'

const MOUSE_POINTER_ID = -1n
const NON_ASCII_RE = /[^\x20-\x7E]/

export interface InputControllerOptions {
  isMac: boolean
  getVideoDimensions: () => { width: number; height: number }
  getInputMode: () => InputMode
  sendFrame: (buf: ArrayBuffer) => void
  onPreflightPaste: () => Promise<void>
  onScreenshotShortcut?: () => void
  onUserInteraction?: () => void
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

export class MirrorInputController {
  private readonly opts: InputControllerOptions
  private readonly pinch: PinchGestureController
  private leftDown = false
  private lastPointerPt: { x: number; y: number; sw: number; sh: number } | null = null
  private lastTouchMoveTs = 0
  private lastTouchMoveX = -1
  private lastTouchMoveY = -1
  private isComposing = false
  private lastCompositionEndTs = 0
  private suppressedNonAsciiCodes = new Set<string>()
  private pressedHybridKeys = new Map<string, { keycode: number; metaState: number }>()
  private pasteGeneration = 0
  private activePasteCount = 0
  private pendingPasteKeyUp: { keycode: number; metaState: number } | null = null
  private uhidModifierMask = 0
  private uhidPressedKeys: number[] = []

  constructor(opts: InputControllerOptions) {
    this.opts = opts
    this.pinch = new PinchGestureController(opts.sendFrame)
  }

  mapCanvasPoint(
    clientX: number,
    clientY: number,
    rect: DOMRect
  ): { x: number; y: number; sw: number; sh: number } | null {
    const { width: sw, height: sh } = this.opts.getVideoDimensions()
    if (sw <= 0 || sh <= 0 || rect.width <= 0 || rect.height <= 0) return null
    const rx = (clientX - rect.left) / rect.width
    const ry = (clientY - rect.top) / rect.height
    return {
      x: clamp(Math.round(rx * sw), 0, sw - 1),
      y: clamp(Math.round(ry * sh), 0, sh - 1),
      sw,
      sh
    }
  }

  handlePointerDown(e: PointerEvent, canvas: HTMLCanvasElement): void {
    this.opts.onUserInteraction?.()
    const pt = this.mapCanvasPoint(e.clientX, e.clientY, canvas.getBoundingClientRect())
    if (!pt) return
    this.lastPointerPt = pt

    if (e.button === 2) {
      e.preventDefault()
      this.opts.sendFrame(encodeActionCmd(ACTION_CMD_BACK))
      return
    }
    if (e.button === 1) {
      e.preventDefault()
      this.opts.sendFrame(encodeActionCmd(ACTION_CMD_HOME))
      return
    }
    if (e.button !== 0) return

    canvas.setPointerCapture(e.pointerId)
    if (e.altKey) {
      this.pinch.startAltDrag(pt.x, pt.y, pt.sw, pt.sh)
      return
    }
    this.leftDown = true
    this.lastTouchMoveTs = performance.now()
    this.lastTouchMoveX = pt.x
    this.lastTouchMoveY = pt.y
    this.opts.sendFrame(encodeTouchEvent(ACTION_DOWN, MOUSE_POINTER_ID, pt.x, pt.y, pt.sw, pt.sh, 65535, 1))
  }

  handlePointerMove(e: PointerEvent, canvas: HTMLCanvasElement): void {
    if (!this.leftDown && !this.pinch.isAltDragging()) return
    const pt = this.mapCanvasPoint(e.clientX, e.clientY, canvas.getBoundingClientRect())
    if (!pt) return
    this.lastPointerPt = pt

    if (this.pinch.isAltDragging()) {
      this.pinch.moveAltDrag(pt.x, pt.y, pt.sw, pt.sh)
      return
    }
    // Coalesce high-polling-rate mouse moves (~125–1000Hz) to <=120Hz and drop duplicate pixels so Wi-Fi ADB uplink isn't flooded.
    const now = performance.now()
    if (pt.x === this.lastTouchMoveX && pt.y === this.lastTouchMoveY) return
    if (now - this.lastTouchMoveTs < 8) return
    this.lastTouchMoveTs = now
    this.lastTouchMoveX = pt.x
    this.lastTouchMoveY = pt.y
    this.opts.sendFrame(encodeTouchEvent(ACTION_MOVE, MOUSE_POINTER_ID, pt.x, pt.y, pt.sw, pt.sh, 65535, 1))
  }

  handlePointerUp(e: PointerEvent, canvas: HTMLCanvasElement): void {
    const pt = this.mapCanvasPoint(e.clientX, e.clientY, canvas.getBoundingClientRect())
    if (canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId)
    }
    if (!pt) {
      this.releasePointerOnly()
      return
    }
    this.lastPointerPt = pt

    if (this.pinch.isAltDragging()) {
      this.pinch.endAltDrag(pt.x, pt.y, pt.sw, pt.sh)
      return
    }
    if (this.leftDown && e.button === 0) {
      this.leftDown = false
      this.opts.sendFrame(encodeTouchEvent(ACTION_UP, MOUSE_POINTER_ID, pt.x, pt.y, pt.sw, pt.sh, 0, 0))
    }
  }

  handlePointerCancel(e: PointerEvent, canvas: HTMLCanvasElement): void {
    if (canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId)
    }
    this.releasePointerOnly()
  }

  private releasePointerOnly(): void {
    this.pinch.cancelAltDrag()
    this.pinch.endWheelPinch()
    if (this.leftDown && this.lastPointerPt) {
      const pt = this.lastPointerPt
      this.leftDown = false
      this.opts.sendFrame(encodeTouchEvent(ACTION_UP, MOUSE_POINTER_ID, pt.x, pt.y, pt.sw, pt.sh, 0, 0))
    } else {
      this.leftDown = false
    }
  }

  handleWheel(e: WheelEvent, canvas: HTMLCanvasElement): void {
    e.preventDefault()
    const pt = this.mapCanvasPoint(e.clientX, e.clientY, canvas.getBoundingClientRect())
    if (!pt) return

    // Ctrl/Cmd + wheel OR macOS trackpad native two-finger pinch (Chromium sets ctrlKey=true on trackpad pinch)
    if (e.ctrlKey || (this.opts.isMac && e.metaKey)) {
      this.pinch.handleWheelPinch(pt.x, pt.y, e.deltaY, pt.sw, pt.sh)
      return
    }

    const scale = e.deltaMode === 1 ? 0.25 : 1 / 120
    const hScroll = clamp(-e.deltaX * scale, -1, 1)
    const vScroll = clamp(-e.deltaY * scale, -1, 1)
    if (hScroll === 0 && vScroll === 0) return
    this.opts.sendFrame(encodeScrollEvent(pt.x, pt.y, pt.sw, pt.sh, hScroll, vScroll, 0))
  }

  handleCompositionStart(): void {
    this.isComposing = true
  }

  handleCompositionEnd(committedText: string): void {
    this.isComposing = false
    this.lastCompositionEndTs = Date.now()
    if (this.opts.getInputMode() === 'uhid') return
    if (committedText) {
      this.opts.sendFrame(encodeTextIMECommit(committedText))
    }
  }

  /**
   * Handles non-composition text insertion (e.g., Chinese full-width punctuation, macOS emoji picker, dictation).
   * Ignores insertCompositionText (already handled by compositionend) to prevent duplicate commits (R1DR-005).
   */
  handleProxyTextInput(insertedText: string, inputType?: string): void {
    if (this.isComposing || this.opts.getInputMode() === 'uhid') return
    if (!insertedText) return
    if (inputType === 'insertCompositionText' || inputType === 'insertFromComposition') {
      return
    }
    const isNonAscii = NON_ASCII_RE.test(insertedText)
    if (isNonAscii || insertedText.length > 1) {
      this.opts.sendFrame(encodeTextIMECommit(insertedText))
    }
  }

  async handleKeyDown(e: KeyboardEvent): Promise<void> {
    this.opts.onUserInteraction?.()

    // Built-in desktop screenshot shortcut: Cmd+Shift+S (macOS) / Ctrl+Shift+S (Windows)
    const primaryMod = this.opts.isMac ? e.metaKey : e.ctrlKey
    if (primaryMod && e.shiftKey && e.code === 'KeyS') {
      e.preventDefault()
      this.opts.onScreenshotShortcut?.()
      return
    }

    if (this.opts.getInputMode() === 'uhid') {
      e.preventDefault()
      this.handleUHIDKey(e.code, true)
      return
    }

    // Ignore key events while IME composition is active (e.g., typing pinyin candidates)
    if (this.isComposing || e.isComposing || e.key === 'Process' || e.keyCode === 229) {
      return
    }

    // Ignore stray confirmation Enter/Space keydown within 30ms right after compositionend on Chromium/macOS (R1DR-005).
    if (
      (e.code === 'Enter' || e.code === 'Space') &&
      Date.now() - this.lastCompositionEndTs < 30
    ) {
      e.preventDefault()
      return
    }

    const hasShortcutMod = e.ctrlKey || e.metaKey || e.altKey
    // For non-ASCII printable characters (e.g. Chinese punctuation `，。？！` directly emitted by IME without composition),
    // skip physical KEY_EVENT so onInput submits the exact character via TEXT_IME_COMMIT without double-typing (R1DR-005).
    if (!hasShortcutMod && typeof e.key === 'string' && e.key.length === 1 && NON_ASCII_RE.test(e.key)) {
      this.suppressedNonAsciiCodes.add(e.code)
      return
    }

    const mapped = mapDOMKeyToAndroid(e, this.opts.isMac)
    if (!mapped) return

    if (hasShortcutMod || e.key.length > 1 || e.code === 'Space') {
      e.preventDefault()
    }

    if (mapped.isPasteShortcut) {
      // Drop concurrent/repeat Cmd/Ctrl+V keydowns while an async preflight paste is already in flight
      // and guard with pasteGeneration so blur/dispose cancels stale completions (R2DR-003).
      if (this.activePasteCount > 0) {
        return
      }
      const gen = this.pasteGeneration
      this.activePasteCount++
      this.pendingPasteKeyUp = null
      try {
        await this.opts.onPreflightPaste()
      } catch {
        // Proceed with paste even if preflight IPC failed
      } finally {
        if (gen === this.pasteGeneration && this.activePasteCount > 0) {
          this.activePasteCount--
        }
      }
      // If window blurred or controller disposed while preflight was awaiting, abort without emitting orphan DOWN.
      if (gen !== this.pasteGeneration) {
        return
      }
      this.opts.sendFrame(encodeActionCmd(ACTION_CMD_PASTE_PREFLIGHT))
      this.opts.sendFrame(encodeKeyEvent(ACTION_DOWN, mapped.keycode, e.repeat ? 1 : 0, mapped.metaState))
      this.pressedHybridKeys.set(e.code, { keycode: mapped.keycode, metaState: mapped.metaState })

      if (this.pendingPasteKeyUp !== null) {
        const up: { keycode: number; metaState: number } = this.pendingPasteKeyUp
        this.pendingPasteKeyUp = null
        this.pressedHybridKeys.delete(e.code)
        this.opts.sendFrame(encodeKeyEvent(ACTION_UP, up.keycode, 0, up.metaState))
      }
      return
    }

    this.pressedHybridKeys.set(e.code, { keycode: mapped.keycode, metaState: mapped.metaState })
    this.opts.sendFrame(encodeKeyEvent(ACTION_DOWN, mapped.keycode, e.repeat ? 1 : 0, mapped.metaState))
  }

  handleKeyUp(e: KeyboardEvent): void {
    if (this.opts.getInputMode() === 'uhid') {
      e.preventDefault()
      this.handleUHIDKey(e.code, false)
      return
    }
    if (this.isComposing || e.isComposing || e.key === 'Process' || e.keyCode === 229) {
      return
    }
    if (this.suppressedNonAsciiCodes.delete(e.code)) {
      return
    }
    if (
      (e.code === 'Enter' || e.code === 'Space') &&
      Date.now() - this.lastCompositionEndTs < 40 &&
      !this.pressedHybridKeys.has(e.code)
    ) {
      return
    }

    const mapped = mapDOMKeyToAndroid(e, this.opts.isMac)
    if (!mapped) return

    if (this.activePasteCount > 0 && e.code === 'KeyV') {
      // Queue UP until async paste preflight + DOWN finishes (R1DR-008 / R2DR-003).
      this.pendingPasteKeyUp = { keycode: mapped.keycode, metaState: mapped.metaState }
      return
    }

    this.pressedHybridKeys.delete(e.code)
    this.opts.sendFrame(encodeKeyEvent(ACTION_UP, mapped.keycode, 0, mapped.metaState))
  }

  private handleUHIDKey(code: string, pressed: boolean): void {
    const modBit = HID_MODIFIER_BIT_MAP[code]
    if (modBit !== undefined) {
      if (pressed) {
        this.uhidModifierMask |= modBit
      } else {
        this.uhidModifierMask &= ~modBit
      }
      this.opts.sendFrame(encodeUHIDReport(this.uhidModifierMask, this.uhidPressedKeys))
      return
    }
    const usage = DOM_CODE_TO_HID_USAGE[code]
    if (usage === undefined) return
    if (pressed) {
      if (!this.uhidPressedKeys.includes(usage) && this.uhidPressedKeys.length < 6) {
        this.uhidPressedKeys.push(usage)
      }
    } else {
      this.uhidPressedKeys = this.uhidPressedKeys.filter((k) => k !== usage)
    }
    this.opts.sendFrame(encodeUHIDReport(this.uhidModifierMask, this.uhidPressedKeys))
  }

  resetUHID(): void {
    if (this.uhidModifierMask !== 0 || this.uhidPressedKeys.length > 0) {
      this.uhidModifierMask = 0
      this.uhidPressedKeys = []
      this.opts.sendFrame(encodeUHIDReport(0, []))
    }
  }

  /**
   * Releases all pressed pointers, pinch gestures, hybrid keys, and UHID keys on window blur/close (R1DR-004 / R2DR-003).
   */
  releaseAll(): void {
    this.pasteGeneration++
    this.activePasteCount = 0
    this.releasePointerOnly()
    this.isComposing = false
    this.suppressedNonAsciiCodes.clear()
    this.pendingPasteKeyUp = null

    if (this.pressedHybridKeys.size > 0) {
      for (const [, k] of this.pressedHybridKeys) {
        this.opts.sendFrame(encodeKeyEvent(ACTION_UP, k.keycode, 0, k.metaState))
      }
      this.pressedHybridKeys.clear()
    }
    this.resetUHID()
  }

  dispose(): void {
    this.releaseAll()
    this.pinch.dispose()
  }
}
