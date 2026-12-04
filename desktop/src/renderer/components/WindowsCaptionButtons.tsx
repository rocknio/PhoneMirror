import React from 'react'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'

/**
 * Windows 11 caption buttons (minimize / zoom / close) drawn by the renderer for frameless mirror windows.
 * Metrics follow the WinUI caption button spec: 46x32 hit targets (trimmed to our 28px title bar), 10x10
 * glyphs, subtle hover fill, red close hover. macOS uses native traffic lights and never renders this.
 */
interface WindowsCaptionButtonsProps {
  locale: LocaleCode
  zoomed: boolean
  onMinimize: () => void
  onToggleZoom: () => void
  onClose: () => void
}

const BASE_BUTTON =
  'pm-focus-ring flex h-[28px] w-[46px] items-center justify-center text-white transition-colors hover:bg-white/[0.062] active:bg-white/[0.042]'
const CLOSE_BUTTON =
  'pm-focus-ring flex h-[28px] w-[46px] items-center justify-center text-white transition-colors hover:bg-[#c42b1c] hover:text-white active:bg-[#b3271b]'

// 10x10 glyph geometry mirroring Segoe Fluent Icons' ChromeMinimize / ChromeMaximize / ChromeRestore / ChromeClose.
// Coordinates sit on pixel edges / half-pixels so the 1px strokes render crisp at 100% scaling.
function CaptionGlyph({ name }: { name: 'minimize' | 'maximize' | 'restore' | 'close' }) {
  switch (name) {
    case 'minimize':
      return <rect x="0" y="5" width="10" height="1" fill="currentColor" />
    case 'maximize':
      return <rect x="0.5" y="0.5" width="9" height="9" rx="1.5" fill="none" stroke="currentColor" />
    case 'restore':
      return (
        <>
          <path d="M3 0.5h5.5a1 1 0 0 1 1 1V7" fill="none" stroke="currentColor" />
          <rect x="0.5" y="2.5" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" />
        </>
      )
    default:
      return <path d="M0.4 0.4l9.2 9.2M9.6 0.4L0.4 9.6" fill="none" stroke="currentColor" />
  }
}

export const WindowsCaptionButtons: React.FC<WindowsCaptionButtonsProps> = ({
  locale,
  zoomed,
  onMinimize,
  onToggleZoom,
  onClose
}) => {
  const t = (key: I18nKey) => translate(locale, key)
  const button = (label: string, name: 'minimize' | 'maximize' | 'restore' | 'close', onClick: () => void) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={name === 'close' ? CLOSE_BUTTON : BASE_BUTTON}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <CaptionGlyph name={name} />
      </svg>
    </button>
  )

  return (
    <div className="pm-no-drag flex h-[28px] shrink-0 items-stretch">
      {button(t('window.minimize'), 'minimize', onMinimize)}
      {button(zoomed ? t('window.restore') : t('window.zoom'), zoomed ? 'restore' : 'maximize', onToggleZoom)}
      {button(t('nav.close'), 'close', onClose)}
    </div>
  )
}
