import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Camera,
  ClipboardCheck,
  ClipboardX,
  FolderDown,
  Home,
  Keyboard,
  Layers,
  Minus,
  Moon,
  Pin,
  PinOff,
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
  pinned: boolean
  visible: boolean
  audioSupported: boolean
  muted: boolean
  volume: number
  screenOff: boolean
  clipboardSync: boolean
  inputMode: InputMode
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
  onTogglePin: () => void
  onPopoverInteract?: (active: boolean) => void
}

export const FloatingToolbar: React.FC<FloatingToolbarProps> = ({
  locale,
  pinned,
  visible,
  audioSupported,
  muted,
  volume,
  screenOff,
  clipboardSync,
  inputMode,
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
  onTogglePin,
  onPopoverInteract
}) => {
  const [volumePopoverPos, setVolumePopoverPos] = useState<{ top: number; right: number } | null>(null)
  const muteBtnRef = useRef<HTMLButtonElement | null>(null)
  const closePopoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const t = (key: I18nKey) => translate(locale, key)

  const clearCloseTimer = useCallback(() => {
    if (closePopoverTimer.current) {
      clearTimeout(closePopoverTimer.current)
      closePopoverTimer.current = null
    }
  }, [])

  const closePopoverNow = useCallback(() => {
    clearCloseTimer()
    setVolumePopoverPos(null)
    onPopoverInteract?.(false)
  }, [clearCloseTimer, onPopoverInteract])

  const openVolumePopover = useCallback(() => {
    if (!audioSupported || !muteBtnRef.current) return
    clearCloseTimer()
    const rect = muteBtnRef.current.getBoundingClientRect()
    setVolumePopoverPos({
      top: Math.round(rect.top + rect.height / 2),
      right: Math.round(window.innerWidth - rect.left)
    })
    onPopoverInteract?.(true)
  }, [audioSupported, clearCloseTimer, onPopoverInteract])

  const scheduleClosePopover = useCallback(() => {
    clearCloseTimer()
    closePopoverTimer.current = setTimeout(() => {
      closePopoverTimer.current = null
      setVolumePopoverPos(null)
      onPopoverInteract?.(false)
    }, 180)
  }, [clearCloseTimer, onPopoverInteract])

  useEffect(() => {
    if (!visible || !audioSupported) {
      closePopoverNow()
    }
  }, [visible, audioSupported, closePopoverNow])

  useEffect(() => {
    return () => {
      clearCloseTimer()
    }
  }, [clearCloseTimer])

  // Restrained neutral monochrome chrome by default; only highlight non-default / warning / locked modes
  // so the phone screen keeps the full color stage (2B design choice + Operate restraint).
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

  const containerClass = pinned
    ? 'relative flex h-full max-h-full w-[44px] shrink-0 flex-col items-center gap-1 overflow-y-auto border-l border-white/10 bg-[#0d111a] py-2'
    : `absolute right-2 top-1/2 z-30 flex max-h-[calc(100%-16px)] w-[42px] -translate-y-1/2 flex-col items-center gap-1 overflow-y-auto rounded-xl border border-white/15 bg-[#101622]/92 py-2 shadow-2xl backdrop-blur-md transition-all duration-150 ${
        visible ? 'translate-x-0 opacity-100' : 'pointer-events-none translate-x-3 opacity-0'
      }`

  const inputModeTitle =
    inputMode === 'uhid' ? t('mirror.toolbar.inputModeUhid') : t('mirror.toolbar.inputModeHybrid')

  return (
    <>
      {/* Subtle right-edge discovery handle when floating toolbar is auto-hidden */}
      {!pinned && !visible && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-1 top-1/2 z-20 h-10 w-1 -translate-y-1/2 rounded-full bg-white/30 shadow-sm transition-opacity"
        />
      )}

      <div
        role="toolbar"
        aria-orientation="vertical"
        aria-label={t('app.name')}
        className={containerClass}
        onScroll={closePopoverNow}
      >
        <button
          type="button"
          aria-label={t('mirror.toolbar.pin')}
          aria-pressed={pinned}
          title={t('mirror.toolbar.pin')}
          onClick={onTogglePin}
          className={btnClass(pinned ? 'accent' : 'neutral')}
        >
          {pinned ? <Pin className="h-4 w-4" aria-hidden="true" /> : <PinOff className="h-4 w-4" aria-hidden="true" />}
        </button>

        <div className="my-0.5 h-px w-5 shrink-0 bg-white/10" />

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

        {/* Audio group: distinct Plus / Minus icons for phone volume vs Volume2/VolumeX for desktop mute */}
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
            aria-label={t('mirror.toolbar.files')}
            title={t('mirror.toolbar.files')}
            onClick={onOpenFiles}
            className={btnClass()}
          >
            <FolderDown className="h-4 w-4" aria-hidden="true" />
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
          onMouseEnter={() => {
            clearCloseTimer()
            onPopoverInteract?.(true)
          }}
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
              onFocus={() => {
                clearCloseTimer()
                onPopoverInteract?.(true)
              }}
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
    </>
  )
}
