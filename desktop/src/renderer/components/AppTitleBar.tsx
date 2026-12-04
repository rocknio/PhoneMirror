import React from 'react'

interface AppTitleBarProps {
  platform: NodeJS.Platform
  /** Left-aligned identity of the window (app name, device name, ...). */
  leading: React.ReactNode
  /** Right-aligned interactive controls. */
  actions?: React.ReactNode
}

/**
 * In-content title bar for macOS app windows created with `titleBarStyle: 'hiddenInset'` (dashboard, tool
 * windows): a draggable strip that leaves room for the native traffic lights. Windows gets the system
 * title bar instead, so callers skip this component there.
 */
export const AppTitleBar: React.FC<AppTitleBarProps> = ({ platform, leading, actions }) => (
  <header
    className={`pm-drag-region flex h-12 shrink-0 items-center justify-between border-b border-pm-border bg-pm-surface/90 px-4 backdrop-blur ${
      platform === 'darwin' ? 'pl-20' : ''
    }`}
  >
    <div className="flex min-w-0 items-center gap-2.5">{leading}</div>
    {actions ? <div className="pm-no-drag flex items-center gap-1.5">{actions}</div> : null}
  </header>
)
