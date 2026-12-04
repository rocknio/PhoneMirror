// Pure geometry helpers for aspect-ratio locked, black-bar-free mirror windows.

export const MIRROR_TITLEBAR_HEIGHT = 28
export const MIRROR_PINNED_TOOLBAR_WIDTH = 44
export const MIRROR_MIN_CANVAS_WIDTH = 260

export type ResizeEdge =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface MirrorChrome {
  titleBarHeight: number
  pinnedToolbarWidth: number
}

export const DEFAULT_MIRROR_CHROME: MirrorChrome = {
  titleBarHeight: MIRROR_TITLEBAR_HEIGHT,
  pinnedToolbarWidth: MIRROR_PINNED_TOOLBAR_WIDTH
}

// Share of the display workArea a normal mirror window may take up; zoomed windows fill it entirely.
export const DEFAULT_WORK_AREA_FILL = 0.92

/**
 * Computes exact content window size from target canvas height and video aspect ratio with zero black bars.
 */
export function computeWindowSizeForVideo(
  videoWidth: number,
  videoHeight: number,
  preferredCanvasHeight: number,
  toolbarPinned: boolean,
  workArea: Rect,
  chrome: MirrorChrome = DEFAULT_MIRROR_CHROME,
  workAreaFill: number = DEFAULT_WORK_AREA_FILL
): { width: number; height: number; canvasWidth: number; canvasHeight: number } {
  const safeVW = Math.max(1, videoWidth)
  const safeVH = Math.max(1, videoHeight)
  const ratio = safeVW / safeVH

  const extraW = toolbarPinned ? chrome.pinnedToolbarWidth : 0
  const extraH = chrome.titleBarHeight

  const maxOuterW = Math.max(MIRROR_MIN_CANVAS_WIDTH + extraW, Math.floor(workArea.width * workAreaFill))
  const maxOuterH = Math.max(260 + extraH, Math.floor(workArea.height * workAreaFill))
  const maxCanvasW = maxOuterW - extraW
  const maxCanvasH = maxOuterH - extraH

  const minCanvasH = ratio > 1 ? 180 : 200
  let canvasH = Math.max(minCanvasH, Math.round(preferredCanvasHeight))
  let canvasW = Math.round(canvasH * ratio)

  if (canvasW < MIRROR_MIN_CANVAS_WIDTH) {
    canvasW = MIRROR_MIN_CANVAS_WIDTH
    canvasH = Math.round(canvasW / ratio)
  }
  if (canvasH > maxCanvasH) {
    canvasH = maxCanvasH
    canvasW = Math.round(canvasH * ratio)
  }
  if (canvasW > maxCanvasW) {
    canvasW = maxCanvasW
    canvasH = Math.round(canvasW / ratio)
  }

  return {
    width: canvasW + extraW,
    height: canvasH + extraH,
    canvasWidth: canvasW,
    canvasHeight: canvasH
  }
}

/**
 * Adjusts a proposed resize rectangle (from Electron will-resize) so the inner canvas preserves exact aspect ratio
 * and anchors the opposite edge cleanly when resizing from left or top edges.
 */
export function constrainResizeBounds(
  currentBounds: Rect,
  proposedBounds: Rect,
  videoWidth: number,
  videoHeight: number,
  toolbarPinned: boolean,
  workArea: Rect,
  edge?: ResizeEdge,
  chrome: MirrorChrome = DEFAULT_MIRROR_CHROME
): Rect {
  const safeVW = Math.max(1, videoWidth)
  const safeVH = Math.max(1, videoHeight)
  const ratio = safeVW / safeVH
  const extraW = toolbarPinned ? chrome.pinnedToolbarWidth : 0
  const extraH = chrome.titleBarHeight

  const dW = Math.abs(proposedBounds.width - currentBounds.width)
  const dH = Math.abs(proposedBounds.height - currentBounds.height)

  let driveByWidth: boolean
  if (edge === 'left' || edge === 'right') {
    driveByWidth = true
  } else if (edge === 'top' || edge === 'bottom') {
    driveByWidth = false
  } else {
    driveByWidth = dW >= dH
  }

  let targetCanvasH: number
  if (driveByWidth) {
    const proposedCanvasW = Math.max(MIRROR_MIN_CANVAS_WIDTH, proposedBounds.width - extraW)
    targetCanvasH = Math.round(proposedCanvasW / ratio)
  } else {
    targetCanvasH = Math.max(200, proposedBounds.height - extraH)
  }

  const fitted = computeWindowSizeForVideo(
    safeVW,
    safeVH,
    targetCanvasH,
    toolbarPinned,
    workArea,
    chrome
  )

  const anchorRight = edge === 'left' || edge === 'top-left' || edge === 'bottom-left'
  const anchorBottom = edge === 'top' || edge === 'top-left' || edge === 'top-right'

  let x = anchorRight ? currentBounds.x + currentBounds.width - fitted.width : proposedBounds.x
  let y = anchorBottom ? currentBounds.y + currentBounds.height - fitted.height : proposedBounds.y

  // Never let a resize push the window top bar below the visible workArea or above the menu bar.
  const minY = workArea.y
  const maxY = workArea.y + workArea.height - Math.min(fitted.height, Math.max(80, chrome.titleBarHeight + 48))
  y = Math.max(minY, Math.min(y, maxY))
  x = Math.max(workArea.x, Math.min(x, workArea.x + workArea.width - fitted.width))

  return {
    x: Math.round(x),
    y: Math.round(y),
    width: fitted.width,
    height: fitted.height
  }
}

/**
 * Computes new bounds when toggling the pinned toolbar so the window never overflows the right edge of workArea.
 */
export function computeToolbarPinBounds(
  currentBounds: Rect,
  pinned: boolean,
  workArea: Rect,
  chrome: MirrorChrome = DEFAULT_MIRROR_CHROME
): Rect {
  const delta = pinned ? chrome.pinnedToolbarWidth : -chrome.pinnedToolbarWidth
  const nextWidth = Math.max(MIRROR_MIN_CANVAS_WIDTH, currentBounds.width + delta)
  const maxX = workArea.x + workArea.width - nextWidth
  const nextX = Math.max(workArea.x, Math.min(currentBounds.x, maxX))
  return {
    x: Math.round(nextX),
    y: currentBounds.y,
    width: nextWidth,
    height: currentBounds.height
  }
}

/**
 * Computes smoothly centered bounds when the phone rotates (portrait <-> landscape),
 * keeping the window center and display scale consistent while staying inside workArea.
 */
export function computeRotatedBounds(
  currentBounds: Rect,
  prevVideoW: number,
  prevVideoH: number,
  nextVideoW: number,
  nextVideoH: number,
  toolbarPinned: boolean,
  workArea: Rect,
  chrome: MirrorChrome = DEFAULT_MIRROR_CHROME
): Rect {
  const extraW = toolbarPinned ? chrome.pinnedToolbarWidth : 0
  const extraH = chrome.titleBarHeight

  const curCanvasW = Math.max(1, currentBounds.width - extraW)
  const curCanvasH = Math.max(1, currentBounds.height - extraH)
  const prevScale = Math.min(curCanvasW / Math.max(1, prevVideoW), curCanvasH / Math.max(1, prevVideoH))
  const desiredCanvasH = Math.max(220, Math.round(nextVideoH * prevScale))

  const fitted = computeWindowSizeForVideo(
    nextVideoW,
    nextVideoH,
    desiredCanvasH,
    toolbarPinned,
    workArea,
    chrome
  )

  const centerX = currentBounds.x + currentBounds.width / 2
  const centerY = currentBounds.y + currentBounds.height / 2

  let x = Math.round(centerX - fitted.width / 2)
  let y = Math.round(centerY - fitted.height / 2)

  x = Math.max(workArea.x, Math.min(x, workArea.x + workArea.width - fitted.width))
  y = Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - fitted.height))

  return { x, y, width: fitted.width, height: fitted.height }
}

/**
 * Computes the largest aspect-locked window bounds that fill workArea, centered — the target for the
 * caption "zoom" button on platforms without native zoom (Windows), so the canvas scales up without
 * black bars or distortion.
 */
export function computeZoomBounds(
  videoWidth: number,
  videoHeight: number,
  toolbarPinned: boolean,
  workArea: Rect,
  chrome: MirrorChrome = DEFAULT_MIRROR_CHROME
): Rect {
  const extraH = chrome.titleBarHeight

  const fitted = computeWindowSizeForVideo(
    videoWidth,
    videoHeight,
    workArea.height - extraH,
    toolbarPinned,
    workArea,
    chrome,
    1
  )

  const x = Math.round(workArea.x + (workArea.width - fitted.width) / 2)
  const y = Math.round(workArea.y + (workArea.height - fitted.height) / 2)

  return { x, y, width: fitted.width, height: fitted.height }
}
