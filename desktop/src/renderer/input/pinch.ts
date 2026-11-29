import {
  ACTION_DOWN,
  ACTION_MOVE,
  ACTION_UP,
  encodeTouchEvent
} from '../../shared/protocol'

export interface PinchPoint {
  x: number
  y: number
}

const PINCH_PTR_1 = 1n
const PINCH_PTR_2 = 2n
const MIN_ALT_PINCH_OFFSET = 16

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

/**
 * Generates symmetric dual-pointer Android touch events for:
 * 1) Alt + left-drag pinch zoom
 * 2) Ctrl/Cmd + wheel & macOS trackpad native two-finger pinch (wheel with ctrlKey=true)
 */
export class PinchGestureController {
  private readonly sendFrame: (buf: ArrayBuffer) => void
  private altDragging = false
  private wheelPinchActive = false
  private wheelReleaseTimer: ReturnType<typeof setTimeout> | null = null
  private anchorX = 0
  private anchorY = 0
  private currentRadius = 0
  private lastAltPair: [PinchPoint, PinchPoint] | null = null
  private lastScreenW = 1080
  private lastScreenH = 2400

  constructor(sendFrame: (buf: ArrayBuffer) => void) {
    this.sendFrame = sendFrame
  }

  isAltDragging(): boolean {
    return this.altDragging
  }

  isActive(): boolean {
    return this.altDragging || this.wheelPinchActive
  }

  private computeSymmetricPoints(cx: number, cy: number, dx: number, dy: number, sw: number, sh: number): [PinchPoint, PinchPoint] {
    let effDx = dx
    let effDy = dy
    // Guarantee non-zero initial finger separation so Android GestureDetectors never divide by zero (R1DR-011).
    if (Math.hypot(effDx, effDy) < MIN_ALT_PINCH_OFFSET) {
      effDx = MIN_ALT_PINCH_OFFSET
      effDy = 0
    }
    const p1: PinchPoint = {
      x: clamp(Math.round(cx + effDx), 0, Math.max(0, sw - 1)),
      y: clamp(Math.round(cy + effDy), 0, Math.max(0, sh - 1))
    }
    const p2: PinchPoint = {
      x: clamp(Math.round(cx - effDx), 0, Math.max(0, sw - 1)),
      y: clamp(Math.round(cy - effDy), 0, Math.max(0, sh - 1))
    }
    return [p1, p2]
  }

  private emitPair(action: number, p1: PinchPoint, p2: PinchPoint, sw: number, sh: number): void {
    const pressure = action === ACTION_UP ? 0 : 65535
    // Non-mouse touch fingers always send buttons=0 per scrcpy v3.x spec.
    this.sendFrame(encodeTouchEvent(action, PINCH_PTR_1, p1.x, p1.y, sw, sh, pressure, 0))
    this.sendFrame(encodeTouchEvent(action, PINCH_PTR_2, p2.x, p2.y, sw, sh, pressure, 0))
  }

  startAltDrag(x: number, y: number, sw: number, sh: number): void {
    this.endWheelPinch()
    this.altDragging = true
    this.lastScreenW = sw
    this.lastScreenH = sh
    this.anchorX = Math.round(sw / 2)
    this.anchorY = Math.round(sh / 2)
    const dx = x - this.anchorX
    const dy = y - this.anchorY
    const pair = this.computeSymmetricPoints(this.anchorX, this.anchorY, dx, dy, sw, sh)
    this.lastAltPair = pair
    this.emitPair(ACTION_DOWN, pair[0], pair[1], sw, sh)
  }

  moveAltDrag(x: number, y: number, sw: number, sh: number): void {
    if (!this.altDragging) return
    this.lastScreenW = sw
    this.lastScreenH = sh
    const dx = x - this.anchorX
    const dy = y - this.anchorY
    const pair = this.computeSymmetricPoints(this.anchorX, this.anchorY, dx, dy, sw, sh)
    this.lastAltPair = pair
    this.emitPair(ACTION_MOVE, pair[0], pair[1], sw, sh)
  }

  endAltDrag(x: number, y: number, sw: number, sh: number): void {
    if (!this.altDragging) return
    this.altDragging = false
    const dx = x - this.anchorX
    const dy = y - this.anchorY
    const pair = this.computeSymmetricPoints(this.anchorX, this.anchorY, dx, dy, sw, sh)
    this.lastAltPair = null
    this.emitPair(ACTION_UP, pair[0], pair[1], sw, sh)
  }

  cancelAltDrag(): void {
    if (!this.altDragging) return
    this.altDragging = false
    const pair = this.lastAltPair
    this.lastAltPair = null
    if (pair) {
      this.emitPair(ACTION_UP, pair[0], pair[1], this.lastScreenW, this.lastScreenH)
    }
  }

  handleWheelPinch(x: number, y: number, deltaY: number, sw: number, sh: number): void {
    this.lastScreenW = sw
    this.lastScreenH = sh
    const minDim = Math.max(100, Math.min(sw, sh))
    const baseRadius = Math.round(minDim * 0.18)
    const maxRadius = Math.round(minDim * 0.45)
    const minRadius = 24

    if (!this.wheelPinchActive) {
      this.wheelPinchActive = true
      this.anchorX = x
      this.anchorY = y
      this.currentRadius = baseRadius
      const [p1, p2] = this.computeSymmetricPoints(this.anchorX, this.anchorY, this.currentRadius, 0, sw, sh)
      this.emitPair(ACTION_DOWN, p1, p2, sw, sh)
    }

    const step = clamp(-deltaY * 1.4, -minDim * 0.12, minDim * 0.12)
    this.currentRadius = clamp(Math.round(this.currentRadius + step), minRadius, maxRadius)
    const [p1, p2] = this.computeSymmetricPoints(this.anchorX, this.anchorY, this.currentRadius, 0, sw, sh)
    this.emitPair(ACTION_MOVE, p1, p2, sw, sh)

    if (this.wheelReleaseTimer) {
      clearTimeout(this.wheelReleaseTimer)
    }
    this.wheelReleaseTimer = setTimeout(() => {
      this.endWheelPinch()
    }, 120)
  }

  endWheelPinch(): void {
    if (this.wheelReleaseTimer) {
      clearTimeout(this.wheelReleaseTimer)
      this.wheelReleaseTimer = null
    }
    if (!this.wheelPinchActive) return
    this.wheelPinchActive = false
    const [p1, p2] = this.computeSymmetricPoints(
      this.anchorX,
      this.anchorY,
      this.currentRadius,
      0,
      this.lastScreenW,
      this.lastScreenH
    )
    this.emitPair(ACTION_UP, p1, p2, this.lastScreenW, this.lastScreenH)
  }

  dispose(): void {
    this.endWheelPinch()
    this.cancelAltDrag()
  }
}
