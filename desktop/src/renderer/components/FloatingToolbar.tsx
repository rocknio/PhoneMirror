import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Camera,
  Clipboard,
  ClipboardX,
  Home,
  Keyboard,
  Layers,
  Moon,
  Pin,
  PinOff,
  RotateCw,
  Sun,
  Volume1,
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
  alwaysOnTop: boolean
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
  onToggleAlwaysOnTop: () => void
  onRotate: () => void
  onToggleClipboardSync: () => void
  onToggleInputMode: () => void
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
  alwaysOnTop,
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
  onToggleAlwaysOnTop,
  onRotate,
  onToggleClipboardSync,
  onToggleInputMode,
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
    // Align right edge flush with button's left edge (transparent pr-2 bridge eliminates hover gap, R2DR-001).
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
    }, 160)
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

  const btnClass = (active = false, disabled = false) =>
    `flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
      disabled
        ? 'cursor-not-allowed text-slate-600'
        : active
          ? 'bg-blue-600 text-white hover:bg-blue-500'
          : 'text-slate-300 hover:bg-slate-700/80 hover:text-white'
    }`

  const containerClass = pinned
    ? 'relative flex h-full max-h-full w-[44px] shrink-0 flex-col items-center gap-1 overflow-y-auto border-l border-slate-800 bg-slate-950/95 py-2'
    : `absolute right-2 top-1/2 z-30 flex max-h-[calc(100%-16px)] w-[42px] -translate-y-1/2 flex-col items-center gap-1 overflow-y-auto rounded-xl border border-slate-700/80 bg-slate-900/90 py-2 shadow-2xl backdrop-blur transition-all duration-150 ${
        visible ? 'translate-x-0 opacity-100' : 'pointer-events-none translate-x-3 opacity-0'
      }`

  return (
    <>
      <div className={containerClass} onScroll={closePopoverNow}>
        <button type="button" title={t('mirror.toolbar.pin')} onClick={onTogglePin} className={btnClass(pinned)}>
          {pinned ? <Pin className="h-4 w-4" /> : <PinOff className="h-4 w-4" />}
        </button>

        <div className="my-0.5 h-px w-5 shrink-0 bg-slate-800" />

        <div className="flex flex-col items-center gap-1">
          <button type="button" title={t('mirror.toolbar.back')} onClick={onBack} className={btnClass()}>
            <ArrowLeft className="h-4 w-4" />
          </button>
          <button type="button" title={t('mirror.toolbar.home')} onClick={onHome} className={btnClass()}>
            <Home className="h-4 w-4" />
          </button>
          <button type="button" title={t('mirror.toolbar.recents')} onClick={onRecents} className={btnClass()}>
            <Layers className="h-4 w-4" />
          </button>
        </div>

        <div className="my-0.5 h-px w-5 shrink-0 bg-slate-800" />

        <div className="flex flex-col items-center gap-1">
          <button type="button" title={t('mirror.toolbar.volUp')} onClick={onVolUp} className={btnClass()}>
            <Volume2 className="h-4 w-4" />
          </button>
          <button type="button" title={t('mirror.toolbar.volDown')} onClick={onVolDown} className={btnClass()}>
            <Volume1 className="h-4 w-4" />
          </button>

          <button
            ref={muteBtnRef}
            type="button"
            disabled={!audioSupported}
            title={audioSupported ? t('mirror.toolbar.mute') : t('mirror.toolbar.audioUnsupported')}
            onMouseEnter={openVolumePopover}
            onMouseLeave={scheduleClosePopover}
            onClick={onToggleMute}
            className={btnClass(!muted && audioSupported, !audioSupported)}
          >
            {!audioSupported || muted || volume === 0 ? (
              <VolumeX className="h-4 w-4" />
            ) : (
              <Volume2 className="h-4 w-4" />
            )}
          </button>
        </div>

        <div className="my-0.5 h-px w-5 shrink-0 bg-slate-800" />

        <div className="flex flex-col items-center gap-1">
          <button
            type="button"
            title={t('mirror.toolbar.screenOff')}
            onClick={onToggleScreenOff}
            className={btnClass(screenOff)}
          >
            {screenOff ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
          </button>
          <button
            type="button"
            title={t('mirror.toolbar.screenshot')}
            onClick={onScreenshot}
            className={btnClass()}
          >
            <Camera className="h-4 w-4" />
          </button>
          <button
            type="button"
            title={t('mirror.toolbar.rotate')}
            onClick={onRotate}
            className={btnClass()}
          >
            <RotateCw className="h-4 w-4" />
          </button>
          <button
            type="button"
            title={t('mirror.toolbar.clipboardSync')}
            onClick={onToggleClipboardSync}
            className={btnClass(clipboardSync)}
          >
            {clipboardSync ? <Clipboard className="h-4 w-4" /> : <ClipboardX className="h-4 w-4" />}
          </button>
          <button
            type="button"
            title={`${t('mirror.toolbar.inputMode')} (${inputMode.toUpperCase()})`}
            onClick={onToggleInputMode}
            className={btnClass(inputMode === 'uhid')}
          >
            <Keyboard className="h-4 w-4" />
          </button>
          <button
            type="button"
            title={t('mirror.toolbar.alwaysOnTop')}
            onClick={onToggleAlwaysOnTop}
            className={btnClass(alwaysOnTop)}
          >
            <span className="text-[10px] font-bold">TOP</span>
          </button>
        </div>
      </div>

      {/* Transparent pr-2 hover bridge touches muteBtn's left edge directly + 160ms close delay prevents disappearing (R2DR-001) */}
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
          <div className="flex items-center rounded-lg border border-slate-700 bg-slate-900/95 px-2.5 py-2 shadow-xl">
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              className="h-1.5 w-20 accent-blue-500"
            />
          </div>
        </div>
      )}
    </>
  )
}
