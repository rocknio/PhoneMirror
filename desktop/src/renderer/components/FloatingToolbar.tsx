import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Camera,
  ClipboardCheck,
  ClipboardX,
  FolderDown,
  Ghost,
  Grid2X2,
  Home,
  Images,
  Keyboard,
  Layers,
  Minus,
  Moon,
  Plus,
  RotateCw,
  Sun,
  Volume2,
  VolumeX
} from 'lucide-react'
import type { InputMode } from '../../shared/types'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'

interface FloatingToolbarProps {
  locale: LocaleCode
  audioSupported: boolean
  muted: boolean
  volume: number
  screenOff: boolean
  clipboardSync: boolean
  inputMode: InputMode
  ghostMode: boolean
  ghostOpacity: number
  onBack: () => void
  onHome: () => void
  onRecents: () => void
  onVolUp: () => void
  onVolDown: () => void
  onToggleMute: () => void
  onVolumeChange: (v: number) => void
  onToggleScreenOff: () => void
  onScreenshot: () => void
  onRotate: () => void
  onToggleClipboardSync: () => void
  onToggleInputMode: () => void
  onOpenFiles: () => void
  onOpenMedia: () => void
  onOpenApps: () => void
  onToggleGhostMode: () => void
  onGhostOpacityChange: (v: number) => void
}

/**
 * Always-visible docked right-side control rail sitting OUTSIDE the phone screen canvas
 * so it never overlaps the mirrored display or interferes with mouse/touch operations.
 */
export const FloatingToolbar: React.FC<FloatingToolbarProps> = ({
  locale,
  audioSupported,
  muted,
  volume,
  screenOff,
  clipboardSync,
  inputMode,
  ghostMode,
  ghostOpacity,
  onBack,
  onHome,
  onRecents,
  onVolUp,
  onVolDown,
  onToggleMute,
  onVolumeChange,
  onToggleScreenOff,
  onScreenshot,
  onRotate,
  onToggleClipboardSync,
  onToggleInputMode,
  onOpenFiles,
  onOpenMedia,
  onOpenApps,
  onToggleGhostMode,
  onGhostOpacityChange
}) => {
  const [volumePopoverPos, setVolumePopoverPos] = useState<{ top: number; right: number } | null>(null)
  const [ghostPopoverPos, setGhostPopoverPos] = useState<{ top: number; right: number } | null>(null)
  const muteBtnRef = useRef<HTMLButtonElement | null>(null)
  const ghostBtnRef = useRef<HTMLButtonElement | null>(null)
  const closePopoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const closeGhostTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const t = (key: I18nKey) => translate(locale, key)

  const clearCloseTimer = useCallback(() => {
    if (closePopoverTimer.current) {
      clearTimeout(closePopoverTimer.current)
      closePopoverTimer.current = null
    }
  }, [])

  const clearGhostTimer = useCallback(() => {
    if (closeGhostTimer.current) {
      clearTimeout(closeGhostTimer.current)
      closeGhostTimer.current = null
    }
  }, [])

  const closePopoverNow = useCallback(() => {
    clearCloseTimer()
    clearGhostTimer()
    setVolumePopoverPos(null)
    setGhostPopoverPos(null)
  }, [clearCloseTimer, clearGhostTimer])

  const openGhostPopover = useCallback(() => {
    if (!ghostBtnRef.current) return
    clearGhostTimer()
    setVolumePopoverPos(null)
    const rect = ghostBtnRef.current.getBoundingClientRect()
    setGhostPopoverPos({
      top: Math.round(rect.top + rect.height / 2),
      right: Math.round(window.innerWidth - rect.left)
    })
  }, [clearGhostTimer])

  const scheduleCloseGhostPopover = useCallback(() => {
    clearGhostTimer()
    closeGhostTimer.current = setTimeout(() => {
      closeGhostTimer.current = null
      setGhostPopoverPos(null)
    }, 180)
  }, [clearGhostTimer])

  const openVolumePopover = useCallback(() => {
    if (!audioSupported || !muteBtnRef.current) return
    clearCloseTimer()
    const rect = muteBtnRef.current.getBoundingClientRect()
    setVolumePopoverPos({
      top: Math.round(rect.top + rect.height / 2),
      right: Math.round(window.innerWidth - rect.left)
    })
  }, [audioSupported, clearCloseTimer])

  const scheduleClosePopover = useCallback(() => {
    clearCloseTimer()
    closePopoverTimer.current = setTimeout(() => {
      closePopoverTimer.current = null
      setVolumePopoverPos(null)
    }, 180)
  }, [clearCloseTimer])

  useEffect(() => {
    if (!audioSupported) {
      closePopoverNow()
    }
  }, [audioSupported, closePopoverNow])

  useEffect(() => {
    return () => {
      clearCloseTimer()
      clearGhostTimer()
    }
  }, [clearCloseTimer, clearGhostTimer])

  // Restrained neutral monochrome chrome; highlight only non-default/warning/active modes.
  const btnClass = (tone: 'neutral' | 'accent' | 'warning' = 'neutral', disabled = false) =>
    `pm-focus-ring flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors active:scale-95 ${
      disabled
        ? 'cursor-not-allowed text-slate-600'
        : tone === 'warning'
          ? 'bg-amber-500/20 text-amber-300 hover:bg-amber-500/30'
          : tone === 'accent'
            ? 'bg-blue-500/20 text-blue-300 hover:bg-blue-500/30'
            : 'text-slate-300 hover:bg-white/10 hover:text-white'
    }`

  const inputModeTitle =
    inputMode === 'uhid' ? t('mirror.toolbar.inputModeUhid') : t('mirror.toolbar.inputModeHybrid')

  return (
    <>
      <div
        role="toolbar"
        aria-orientation="vertical"
        aria-label={t('app.name')}
        className="relative flex h-full max-h-full w-[44px] shrink-0 flex-col items-center gap-1 overflow-y-auto border-l border-white/10 bg-[#0d111a] py-2"
        onScroll={closePopoverNow}
      >
        {/* Navigation group */}
        <div className="flex flex-col items-center gap-1">
          <button
            type="button"
            aria-label={t('mirror.toolbar.back')}
            title={t('mirror.toolbar.back')}
            onClick={onBack}
            className={btnClass()}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={t('mirror.toolbar.home')}
            title={t('mirror.toolbar.home')}
            onClick={onHome}
            className={btnClass()}
          >
            <Home className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={t('mirror.toolbar.recents')}
            title={t('mirror.toolbar.recents')}
            onClick={onRecents}
            className={btnClass()}
          >
            <Layers className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="my-0.5 h-px w-5 shrink-0 bg-white/10" />

        {/* Audio group */}
        <div className="flex flex-col items-center gap-1">
          <button
            type="button"
            aria-label={t('mirror.toolbar.volUp')}
            title={t('mirror.toolbar.volUp')}
            onClick={onVolUp}
            className={btnClass()}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={t('mirror.toolbar.volDown')}
            title={t('mirror.toolbar.volDown')}
            onClick={onVolDown}
            className={btnClass()}
          >
            <Minus className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            ref={muteBtnRef}
            type="button"
            disabled={!audioSupported}
            aria-label={audioSupported ? t('mirror.toolbar.mute') : t('mirror.toolbar.audioUnsupported')}
            aria-pressed={audioSupported ? muted : undefined}
            title={audioSupported ? t('mirror.toolbar.mute') : t('mirror.toolbar.audioUnsupported')}
            onMouseEnter={openVolumePopover}
            onMouseLeave={scheduleClosePopover}
            onFocus={openVolumePopover}
            onBlur={scheduleClosePopover}
            onClick={onToggleMute}
            className={btnClass(audioSupported && (muted || volume === 0) ? 'warning' : 'neutral', !audioSupported)}
          >
            {!audioSupported || muted || volume === 0 ? (
              <VolumeX className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Volume2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="my-0.5 h-px w-5 shrink-0 bg-white/10" />

        {/* Capture & display group */}
        <div className="flex flex-col items-center gap-1">
          <button
            type="button"
            aria-label={t('mirror.toolbar.screenshot')}
            title={t('mirror.toolbar.screenshot')}
            onClick={onScreenshot}
            className={btnClass()}
          >
            <Camera className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={t('mirror.toolbar.media')}
            title={t('mirror.toolbar.media')}
            onClick={onOpenMedia}
            className={btnClass()}
          >
            <Images className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={t('mirror.toolbar.files')}
            title={t('mirror.toolbar.files')}
            onClick={onOpenFiles}
            className={btnClass()}
          >
            <FolderDown className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={t('mirror.toolbar.apps')}
            title={t('mirror.toolbar.apps')}
            onClick={onOpenApps}
            className={btnClass()}
          >
            <Grid2X2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            ref={ghostBtnRef}
            type="button"
            aria-label={t('mirror.toolbar.ghostMode')}
            aria-pressed={ghostMode}
            title={t('mirror.toolbar.ghostMode')}
            onMouseEnter={openGhostPopover}
            onMouseLeave={scheduleCloseGhostPopover}
            onFocus={openGhostPopover}
            onBlur={scheduleCloseGhostPopover}
            onClick={onToggleGhostMode}
            className={btnClass(ghostMode ? 'accent' : 'neutral')}
          >
            <Ghost className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={t('mirror.toolbar.screenOff')}
            aria-pressed={screenOff}
            title={t('mirror.toolbar.screenOff')}
            onClick={onToggleScreenOff}
            className={btnClass(screenOff ? 'accent' : 'neutral')}
          >
            {screenOff ? <Moon className="h-4 w-4" aria-hidden="true" /> : <Sun className="h-4 w-4" aria-hidden="true" />}
          </button>
          <button
            type="button"
            aria-label={t('mirror.toolbar.rotate')}
            title={t('mirror.toolbar.rotate')}
            onClick={onRotate}
            className={btnClass()}
          >
            <RotateCw className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="my-0.5 h-px w-5 shrink-0 bg-white/10" />

        {/* Input & clipboard group */}
        <div className="flex flex-col items-center gap-1">
          <button
            type="button"
            aria-label={t('mirror.toolbar.clipboardSync')}
            aria-pressed={clipboardSync}
            title={t('mirror.toolbar.clipboardSync')}
            onClick={onToggleClipboardSync}
            className={btnClass(!clipboardSync ? 'warning' : 'neutral')}
          >
            {clipboardSync ? (
              <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ClipboardX className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            aria-label={inputModeTitle}
            aria-pressed={inputMode === 'uhid'}
            title={inputModeTitle}
            onClick={onToggleInputMode}
            className={btnClass(inputMode === 'uhid' ? 'accent' : 'neutral')}
          >
            <Keyboard className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Seamless pr-2 hover/focus bridge volume popover */}
      {volumePopoverPos && audioSupported && (
        <div
          style={{ top: volumePopoverPos.top, right: volumePopoverPos.right }}
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleClosePopover}
          className="fixed z-50 -translate-y-1/2 pr-2"
        >
          <div className="flex items-center gap-2 rounded-xl border border-white/15 bg-[#101622]/95 px-3 py-2 shadow-2xl backdrop-blur-md">
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              aria-label={t('mirror.toolbar.volumeSlider')}
              aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)}%`}
              onFocus={clearCloseTimer}
              onBlur={scheduleClosePopover}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              className="h-1.5 w-20 cursor-pointer accent-blue-500"
            />
            <span className="w-7 text-right tabular-nums text-[11px] text-slate-300">
              {Math.round((muted ? 0 : volume) * 100)}%
            </span>
          </div>
        </div>
      )}

      {/* Ghost mode opacity popover */}
      {ghostPopoverPos && (
        <div
          style={{ top: ghostPopoverPos.top, right: ghostPopoverPos.right }}
          onMouseEnter={clearGhostTimer}
          onMouseLeave={scheduleCloseGhostPopover}
          className="fixed z-50 -translate-y-1/2 pr-2"
        >
          <div className="flex items-center gap-2 rounded-xl border border-white/15 bg-[#101622]/95 px-3 py-2 shadow-2xl backdrop-blur-md">
            <input
              type="range"
              min={0.25}
              max={0.95}
              step={0.05}
              value={ghostOpacity}
              aria-label={t('mirror.toolbar.ghostOpacity')}
              aria-valuetext={`${Math.round(ghostOpacity * 100)}%`}
              onFocus={clearGhostTimer}
              onBlur={scheduleCloseGhostPopover}
              onChange={(e) => onGhostOpacityChange(Number(e.target.value))}
              className="h-1.5 w-20 cursor-pointer accent-blue-500"
            />
            <span className="w-7 text-right tabular-nums text-[11px] text-slate-300">
              {Math.round(ghostOpacity * 100)}%
            </span>
          </div>
        </div>
      )}
    </>
  )
}
