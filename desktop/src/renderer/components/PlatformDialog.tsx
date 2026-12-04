import React from 'react'
import { X } from 'lucide-react'
import { APP_TITLEBAR_HEIGHT } from '../../shared/window-chrome'
import type { LocaleCode } from '../i18n'
import { translate } from '../i18n'

type DialogDivProps = React.ComponentProps<'div'>

/**
 * Platform-convention container for in-page dialogs.
 * - macOS: a sheet hanging from the host window's title bar — centered, square top / rounded bottom, slides
 *   down, no dimming scrim. It is closed by its own buttons, Esc, or clicking the parent window; never by an "X".
 * - Windows/Linux: WinUI-style modal over a dimmed scrim — a centered ContentDialog-like box (`dialog`) or a
 *   right-hand flyout (`panel`), both with the classic top-right close button (see DialogCloseButton).
 */
interface PlatformDialogProps {
  platform: NodeJS.Platform
  variant: 'dialog' | 'panel'
  /** Width cap of the box, e.g. 'max-w-md'. */
  sizeClassName: string
  /** Extra classes for the box itself (padding, layout). */
  boxClassName?: string
  dialogRef: React.RefObject<HTMLDivElement | null>
  titleId: string
  onClose: () => void
  /** Height of the host window's in-content title bar; macOS sheets hang directly beneath it. */
  hostTitleBarHeight?: number
  children: React.ReactNode
}

export const PlatformDialog: React.FC<PlatformDialogProps> = ({
  platform,
  variant,
  sizeClassName,
  boxClassName = '',
  dialogRef,
  titleId,
  onClose,
  hostTitleBarHeight = APP_TITLEBAR_HEIGHT,
  children
}) => {
  const dialogProps: DialogDivProps = {
    ref: dialogRef,
    role: 'dialog',
    'aria-modal': true,
    'aria-labelledby': titleId,
    tabIndex: -1
  }
  const onBackdropClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (e.target === e.currentTarget) onClose()
  }

  if (platform === 'darwin') {
    return (
      <div
        className={`fixed inset-0 z-50 flex flex-col items-center px-4 ${
          variant === 'panel' ? 'pb-6' : ''
        }`}
        style={{ paddingTop: hostTitleBarHeight }}
        onClick={onBackdropClick}
      >
        <div
          {...dialogProps}
          className={`pm-sheet-enter flex w-full flex-col rounded-b-xl border-x border-b border-pm-border bg-pm-surface text-pm-text shadow-2xl ${sizeClassName} ${
            variant === 'panel' ? 'h-full' : 'max-h-full'
          } ${boxClassName}`}
        >
          {children}
        </div>
      </div>
    )
  }

  if (variant === 'panel') {
    return (
      <div className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-sm" onClick={onBackdropClick}>
        <div
          {...dialogProps}
          className={`flex h-full w-full flex-col border-l border-pm-border bg-pm-surface text-pm-text shadow-2xl ${sizeClassName}`}
        >
          {children}
        </div>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
      onClick={onBackdropClick}
    >
      <div
        {...dialogProps}
        className={`w-full rounded-lg border border-pm-border bg-pm-surface text-pm-text shadow-2xl ${sizeClassName} ${boxClassName}`}
      >
        {children}
      </div>
    </div>
  )
}

interface DialogCloseButtonProps {
  platform: NodeJS.Platform
  locale: LocaleCode
  onClose: () => void
}

/** Top-right close glyph for WinUI-style dialogs. macOS sheets deliberately have none. */
export const DialogCloseButton: React.FC<DialogCloseButtonProps> = ({ platform, locale, onClose }) => {
  if (platform === 'darwin') return null
  const label = translate(locale, 'nav.dismiss')
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClose}
      className="pm-focus-ring rounded-lg p-1.5 text-pm-text-muted hover:bg-pm-muted hover:text-pm-text"
    >
      <X className="h-4 w-4" aria-hidden="true" />
    </button>
  )
}
