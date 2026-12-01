import React, { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { ExternalLink, Grid2X2, Loader2, RefreshCw, Search, X } from 'lucide-react'
import type { InstalledApp } from '../../shared/types'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { formatFriendlyError } from '../utils/error-copy'
import { useAccessibleDialog } from './useDialog'

interface AppLauncherDrawerProps {
  locale: LocaleCode
  open: boolean
  serial: string
  deviceTitle: string
  onClose: () => void
  onLaunchApp: (app: InstalledApp) => Promise<void>
}

export const AppLauncherDrawer: React.FC<AppLauncherDrawerProps> = ({
  locale,
  open,
  serial,
  deviceTitle,
  onClose,
  onLaunchApp
}) => {
  const [apps, setApps] = useState<InstalledApp[]>([])
  const [loading, setLoading] = useState(false)
  const [launchingPkg, setLaunchingPkg] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [showSystem, setShowSystem] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const idPrefix = useId()
  const dialogRef = useAccessibleDialog(open, onClose)
  const t = (key: I18nKey) => translate(locale, key)

  const loadApps = useCallback(async () => {
    if (!serial) return
    setLoading(true)
    setError(null)
    try {
      const list = await window.phoneMirror.listDeviceApps(serial)
      setApps(list)
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
    } finally {
      setLoading(false)
    }
  }, [serial, locale])

  useEffect(() => {
    if (open && serial) {
      setQuery('')
      void loadApps()
    }
  }, [open, serial, loadApps])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return apps.filter((a) => {
      if (!showSystem && a.system) return false
      if (q && !a.name.toLowerCase().includes(q) && !a.package.toLowerCase().includes(q)) {
        return false
      }
      return true
    })
  }, [apps, query, showSystem])

  if (!open) return null

  const handleOpen = async (app: InstalledApp) => {
    setLaunchingPkg(app.package)
    setError(null)
    try {
      await onLaunchApp(app)
      onClose()
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
    } finally {
      setLaunchingPkg(null)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${idPrefix}-title`}
        tabIndex={-1}
        className="flex h-full w-full max-w-md flex-col border-l border-pm-border bg-pm-surface text-pm-text shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-pm-border px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Grid2X2 className="h-4 w-4 shrink-0 text-pm-accent" aria-hidden="true" />
              <h3 id={`${idPrefix}-title`} className="truncate text-sm font-semibold">
                {t('apps.title')}
              </h3>
            </div>
            <p className="truncate text-[11px] text-pm-text-muted">{deviceTitle}</p>
          </div>
          <button
            type="button"
            aria-label={t('nav.dismiss')}
            onClick={onClose}
            className="pm-focus-ring rounded-lg p-1.5 text-pm-text-muted hover:bg-pm-muted hover:text-pm-text"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="border-b border-pm-border px-4 py-2.5">
          <p className="mb-2 text-[11px] leading-relaxed text-pm-text-muted">{t('apps.subtitle')}</p>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-pm-text-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('apps.searchPlaceholder')}
                aria-label={t('apps.searchPlaceholder')}
                className="pm-focus-ring w-full rounded-lg border border-pm-border bg-pm-bg py-1.5 pl-8 pr-2.5 text-xs text-pm-text placeholder:text-pm-text-muted/75"
              />
            </div>
            <button
              type="button"
              aria-pressed={showSystem}
              onClick={() => setShowSystem((v) => !v)}
              className={`pm-focus-ring shrink-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                showSystem
                  ? 'border-pm-accent/60 bg-pm-accent/15 text-pm-accent'
                  : 'border-pm-border text-pm-text-muted hover:bg-pm-muted hover:text-pm-text'
              }`}
            >
              {t('apps.showSystem')}
            </button>
            <button
              type="button"
              disabled={loading}
              aria-label={t('nav.refresh')}
              onClick={() => void loadApps()}
              className="pm-focus-ring rounded-lg border border-pm-border p-1.5 text-pm-text-secondary hover:bg-pm-muted disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="select-text mx-4 mt-2 rounded-lg border border-rose-300/70 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
          >
            {error}
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-3 py-2.5">
          {loading ? (
            <div role="status" className="flex h-40 items-center justify-center gap-2 text-xs text-pm-text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-pm-accent" aria-hidden="true" />
              <span>{t('apps.loading')}</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex h-40 items-center justify-center text-xs text-pm-text-muted">
              {t('apps.empty')}
            </div>
          ) : (
            <div className="space-y-1">
              {filtered.map((app) => {
                const isLaunching = launchingPkg === app.package
                return (
                  <button
                    key={app.package}
                    type="button"
                    disabled={Boolean(launchingPkg)}
                    onClick={() => void handleOpen(app)}
                    className="pm-focus-ring group flex w-full items-center justify-between gap-3 rounded-xl border border-transparent px-3 py-2 text-left transition hover:border-pm-border hover:bg-pm-muted/60 disabled:opacity-50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-pm-text">{app.name}</span>
                        {app.system && (
                          <span className="shrink-0 rounded bg-pm-muted px-1.5 py-0.5 text-[10px] text-pm-text-muted">
                            {t('apps.systemTag')}
                          </span>
                        )}
                      </div>
                      <div className="truncate font-mono text-[11px] text-pm-text-muted">{app.package}</div>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-pm-border px-2 py-1 text-[11px] font-medium text-pm-text-secondary group-hover:border-pm-accent/50 group-hover:text-pm-accent">
                      {isLaunching ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      )}
                      {t('apps.openWindow')}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
