import React, { useCallback, useEffect, useId, useMemo, useState } from 'react'
import {
  ArrowUp,
  Check,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  File as FileIcon,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import type { RemoteFileEntry, TransferTask } from '../../shared/types'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { formatFriendlyError } from '../utils/error-copy'
import { useAccessibleDialog } from './useDialog'

interface FileBrowserDrawerProps {
  locale: LocaleCode
  open: boolean
  serial: string
  deviceTitle: string
  onClose: () => void
  onTaskStarted?: (task: TransferTask) => void
}

const SHORTCUTS: Array<{ labelKey: I18nKey; path: string }> = [
  { labelKey: 'files.shortcut.download', path: '/sdcard/Download' },
  { labelKey: 'files.shortcut.camera', path: '/sdcard/DCIM/Camera' },
  { labelKey: 'files.shortcut.screenshots', path: '/sdcard/Pictures/Screenshots' },
  { labelKey: 'files.shortcut.pictures', path: '/sdcard/Pictures' },
  { labelKey: 'files.shortcut.root', path: '/sdcard' }
]

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function parentPath(p: string): string {
  const cleaned = p.replace(/\/+$/, '')
  if (!cleaned || cleaned === '/') return '/'
  const idx = cleaned.lastIndexOf('/')
  return idx <= 0 ? '/' : cleaned.slice(0, idx)
}

function buildBreadcrumbs(dirPath: string): Array<{ label: string; path: string }> {
  const cleaned = dirPath.replace(/\/+$/, '') || '/'
  if (cleaned === '/') return [{ label: '/', path: '/' }]
  const parts = cleaned.split('/').filter(Boolean)
  const crumbs: Array<{ label: string; path: string }> = []
  let acc = ''
  for (const part of parts) {
    acc += '/' + part
    crumbs.push({ label: part, path: acc })
  }
  return crumbs
}

export const FileBrowserDrawer: React.FC<FileBrowserDrawerProps> = ({
  locale,
  open,
  serial,
  deviceTitle,
  onClose,
  onTaskStarted
}) => {
  const [currentPath, setCurrentPath] = useState('/sdcard/Download')
  const [entries, setEntries] = useState<RemoteFileEntry[]>([])
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [searchQuery, setSearchQuery] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busyAction, setBusyAction] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pendingUploadTaskId, setPendingUploadTaskId] = useState<string | null>(null)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)

  const idPrefix = useId()
  const dialogRef = useAccessibleDialog(open, onClose)
  const t = (key: I18nKey) => translate(locale, key)

  const loadDir = useCallback(
    async (targetPath: string) => {
      if (!serial) return
      setLoading(true)
      setError(null)
      try {
        const res = await window.phoneMirror.listDeviceFiles(serial, targetPath)
        setCurrentPath(res.path)
        setEntries(res.entries)
        setSelected(new Set())
        setConfirmDelete(false)
      } catch (err) {
        setError(formatFriendlyError((err as Error).message, locale))
      } finally {
        setLoading(false)
      }
    },
    [serial, locale]
  )

  // Reset to /sdcard/Download when switching device serials or opening fresh
  useEffect(() => {
    if (open && serial) {
      setSearchQuery('')
      setCreatingFolder(false)
      setNewFolderName('')
      setConfirmDelete(false)
      void loadDir('/sdcard/Download')
    }
  }, [open, serial, loadDir])

  // Event-driven directory refresh once our upload task finishes (no blind 1200ms timer!)
  useEffect(() => {
    if (!open || !pendingUploadTaskId) return
    const unsub = window.phoneMirror.onTransferProgress((task) => {
      if (task.taskId === pendingUploadTaskId && task.state === 'completed') {
        setPendingUploadTaskId(null)
        void loadDir(currentPath)
      } else if (task.taskId === pendingUploadTaskId && (task.state === 'failed' || task.state === 'canceled')) {
        setPendingUploadTaskId(null)
      }
    })
    return unsub
  }, [open, pendingUploadTaskId, currentPath, loadDir])

  const visibleEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return entries.filter((e) => {
      if (!showHidden && e.name.startsWith('.')) return false
      if (q && !e.name.toLowerCase().includes(q)) return false
      return true
    })
  }, [entries, searchQuery, showHidden])

  // Keyboard shortcuts inside drawer: Backspace = parent dir, Cmd/Ctrl+A = select all visible
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA'
      if (!inInput && e.key === 'Backspace' && currentPath !== '/' && !loading) {
        e.preventDefault()
        void loadDir(parentPath(currentPath))
      } else if (!inInput && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        setSelected(new Set(visibleEntries.map((item) => item.path)))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, currentPath, loading, loadDir, visibleEntries])

  if (!open) return null

  const toggleSelect = (itemPath: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(itemPath)) next.delete(itemPath)
      else next.add(itemPath)
      return next
    })
  }

  const allVisibleSelected =
    visibleEntries.length > 0 && visibleEntries.every((e) => selected.has(e.path))

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelected(new Set())
    } else {
      setSelected(new Set(visibleEntries.map((e) => e.path)))
    }
  }

  const handlePullPaths = async (paths: string[]) => {
    if (paths.length === 0) return
    setBusyAction(true)
    setError(null)
    try {
      const res = await window.phoneMirror.pullFiles(serial, paths)
      if (!res.canceled) {
        onTaskStarted?.(res.task)
        setSelected(new Set())
      }
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
    } finally {
      setBusyAction(false)
    }
  }

  const handleCreateFolder = async () => {
    const cleanName = newFolderName.trim().replace(/[\\/]/g, '')
    if (!cleanName) return
    setBusyAction(true)
    setError(null)
    try {
      const target = currentPath === '/' ? `/${cleanName}` : `${currentPath.replace(/\/+$/, '')}/${cleanName}`
      await window.phoneMirror.makeDeviceDir(serial, target)
      setNewFolderName('')
      setCreatingFolder(false)
      await loadDir(currentPath)
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
    } finally {
      setBusyAction(false)
    }
  }

  const handleDeleteSelected = async () => {
    const targets = Array.from(selected)
    if (targets.length === 0) return
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    setBusyAction(true)
    setError(null)
    try {
      await window.phoneMirror.deleteDeviceFiles(serial, targets)
      setConfirmDelete(false)
      await loadDir(currentPath)
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
    } finally {
      setBusyAction(false)
    }
  }

  const handleUploadHere = async () => {
    setBusyAction(true)
    setError(null)
    try {
      const picked = await window.phoneMirror.pickFilesMulti(t('files.upload'))
      if (picked.length > 0) {
        const res = await window.phoneMirror.pushFiles(serial, picked, currentPath)
        setPendingUploadTaskId(res.taskId)
        onTaskStarted?.(res.task)
      }
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
    } finally {
      setBusyAction(false)
    }
  }

  const breadcrumbs = buildBreadcrumbs(currentPath)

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
        className="flex h-full w-full max-w-lg flex-col border-l border-pm-border bg-pm-surface text-pm-text shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-pm-border px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FolderOpen className="h-4 w-4 shrink-0 text-pm-accent" aria-hidden="true" />
              <h3 id={`${idPrefix}-title`} className="truncate text-sm font-semibold">
                {t('files.title')}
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

        {/* Quick directory shortcuts */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-pm-border px-4 py-2">
          {SHORTCUTS.map((sc) => {
            const active = currentPath === sc.path
            return (
              <button
                key={sc.path}
                type="button"
                aria-pressed={active}
                onClick={() => void loadDir(sc.path)}
                className={`pm-focus-ring rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  active
                    ? 'bg-pm-accent text-white'
                    : 'bg-pm-muted text-pm-text-secondary hover:bg-pm-border hover:text-pm-text'
                }`}
              >
                {t(sc.labelKey)}
              </button>
            )
          })}
        </div>

        {/* Clickable breadcrumb path bar + actions */}
        <div className="flex items-center gap-1.5 border-b border-pm-border px-4 py-2 text-xs">
          <button
            type="button"
            disabled={currentPath === '/' || loading}
            aria-label={t('files.up')}
            title={t('files.up')}
            onClick={() => void loadDir(parentPath(currentPath))}
            className="pm-focus-ring rounded-lg border border-pm-border p-1.5 text-pm-text-secondary hover:bg-pm-muted disabled:opacity-40"
          >
            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <nav
            aria-label="Breadcrumb"
            className="select-text flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto rounded-lg bg-pm-bg px-2 py-1 font-mono text-[11px] text-pm-text-secondary"
          >
            {breadcrumbs.map((crumb, idx) => (
              <React.Fragment key={crumb.path}>
                {idx > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-pm-text-muted" aria-hidden="true" />}
                <button
                  type="button"
                  onClick={() => void loadDir(crumb.path)}
                  className={`pm-focus-ring shrink-0 rounded px-1 py-0.5 hover:bg-pm-muted hover:text-pm-text ${
                    idx === breadcrumbs.length - 1 ? 'font-semibold text-pm-text' : ''
                  }`}
                >
                  {crumb.label}
                </button>
              </React.Fragment>
            ))}
          </nav>

          <button
            type="button"
            disabled={loading}
            aria-label={t('files.refresh')}
            title={t('files.refresh')}
            onClick={() => void loadDir(currentPath)}
            className="pm-focus-ring rounded-lg border border-pm-border p-1.5 text-pm-text-secondary hover:bg-pm-muted disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={busyAction}
            aria-label={t('files.newFolder')}
            title={t('files.newFolder')}
            onClick={() => {
              setCreatingFolder((v) => !v)
              setNewFolderName('')
            }}
            className={`pm-focus-ring rounded-lg border p-1.5 disabled:opacity-40 ${
              creatingFolder
                ? 'border-pm-accent bg-pm-accent/15 text-pm-accent'
                : 'border-pm-border text-pm-text-secondary hover:bg-pm-muted'
            }`}
          >
            <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={busyAction}
            aria-label={t('files.upload')}
            title={t('files.upload')}
            onClick={() => void handleUploadHere()}
            className="pm-focus-ring rounded-lg border border-pm-border p-1.5 text-pm-text-secondary hover:bg-pm-muted disabled:opacity-40"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {/* Inline new folder creator */}
        {creatingFolder && (
          <div className="flex items-center gap-2 border-b border-pm-border bg-pm-bg/60 px-4 py-2">
            <input
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCreateFolder()
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setCreatingFolder(false)
                }
              }}
              placeholder={t('files.newFolderPlaceholder')}
              aria-label={t('files.newFolder')}
              className="pm-focus-ring flex-1 rounded-lg border border-pm-border bg-pm-surface px-2.5 py-1 text-xs text-pm-text placeholder:text-pm-text-muted/75"
            />
            <button
              type="button"
              disabled={!newFolderName.trim() || busyAction}
              onClick={() => void handleCreateFolder()}
              className="pm-focus-ring rounded-lg bg-pm-accent px-2.5 py-1 text-xs font-medium text-white hover:bg-pm-accent-hover disabled:opacity-45"
            >
              {t('files.create')}
            </button>
            <button
              type="button"
              aria-label={t('wireless.cancel')}
              onClick={() => setCreatingFolder(false)}
              className="pm-focus-ring rounded-lg p-1 text-pm-text-muted hover:bg-pm-muted"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Search filter + hidden files toggle */}
        <div className="flex items-center gap-2 border-b border-pm-border px-4 py-2">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-pm-text-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('files.searchPlaceholder')}
              aria-label={t('files.searchPlaceholder')}
              className="pm-focus-ring w-full rounded-lg border border-pm-border bg-pm-bg py-1.5 pl-8 pr-2.5 text-xs text-pm-text placeholder:text-pm-text-muted/75"
            />
          </div>
          <button
            type="button"
            aria-pressed={showHidden}
            onClick={() => setShowHidden((v) => !v)}
            title={t('files.showHidden')}
            className={`pm-focus-ring inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
              showHidden
                ? 'border-pm-accent/60 bg-pm-accent/15 text-pm-accent'
                : 'border-pm-border text-pm-text-muted hover:bg-pm-muted hover:text-pm-text'
            }`}
          >
            {showHidden ? (
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{t('files.showHidden')}</span>
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="select-text mx-4 mt-2 rounded-lg border border-rose-300/70 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
          >
            {error}
          </div>
        )}

        {/* File list */}
        <div className="flex-1 overflow-y-auto px-2.5 py-2">
          {loading ? (
            <div role="status" className="flex h-40 items-center justify-center gap-2 text-xs text-pm-text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-pm-accent" aria-hidden="true" />
              <span>{t('files.loading')}</span>
            </div>
          ) : visibleEntries.length === 0 ? (
            <div className="flex h-40 items-center justify-center text-xs text-pm-text-muted">
              {entries.length > 0 ? t('files.noMatch') : t('files.empty')}
            </div>
          ) : (
            <div className="space-y-0.5">
              {visibleEntries.map((entry) => {
                const isChecked = selected.has(entry.path)
                return (
                  <div
                    key={entry.path}
                    className={`group flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition ${
                      isChecked
                        ? 'bg-pm-accent/15'
                        : 'hover:bg-pm-muted/80'
                    }`}
                  >
                    {/* Custom theme-consistent checkbox (eliminates glaring white native checkbox in dark mode) */}
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isChecked}
                      aria-label={entry.name}
                      onClick={() => toggleSelect(entry.path)}
                      className={`pm-focus-ring flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                        isChecked
                          ? 'border-pm-accent bg-pm-accent text-white'
                          : 'border-pm-border-strong bg-pm-bg hover:border-pm-accent'
                      }`}
                    >
                      {isChecked && <Check className="h-3 w-3 stroke-[3]" aria-hidden="true" />}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (entry.isDir) {
                          void loadDir(entry.path)
                        } else {
                          toggleSelect(entry.path)
                        }
                      }}
                      className="pm-focus-ring flex min-w-0 flex-1 items-center gap-2 rounded py-0.5 text-left"
                    >
                      {entry.isDir ? (
                        <Folder className="h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
                      ) : (
                        <FileIcon className="h-4 w-4 shrink-0 text-pm-text-muted" aria-hidden="true" />
                      )}
                      <span className="truncate font-medium text-pm-text">{entry.name}</span>
                    </button>

                    <span className="shrink-0 tabular-nums text-[11px] text-pm-text-muted">
                      {entry.isDir ? t('files.folder') : formatFileSize(entry.size)}
                    </span>

                    <button
                      type="button"
                      disabled={busyAction}
                      aria-label={`${t('files.downloadSelected')}: ${entry.name}`}
                      title={t('files.downloadSelected')}
                      onClick={() => void handlePullPaths([entry.path])}
                      className="pm-focus-ring shrink-0 rounded-md p-1.5 text-pm-text-muted hover:bg-pm-accent hover:text-white active:scale-95"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Footer action bar */}
        <div className="flex items-center justify-between gap-2 border-t border-pm-border px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={visibleEntries.length === 0}
              onClick={() => {
                setConfirmDelete(false)
                toggleSelectAll()
              }}
              className="pm-focus-ring rounded-lg border border-pm-border px-2.5 py-1 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted disabled:opacity-40"
            >
              {allVisibleSelected ? t('files.clearSelection') : t('files.selectAll')}
            </button>
            {selected.size > 0 && (
              <span className="tabular-nums text-xs text-pm-text-muted">
                {t('files.selectedCount')}: {selected.size}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {selected.size > 0 && (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleDeleteSelected()}
                onBlur={() => setConfirmDelete(false)}
                className={`pm-focus-ring inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition active:scale-[0.98] disabled:opacity-45 ${
                  confirmDelete
                    ? 'border-rose-500 bg-rose-600 text-white hover:bg-rose-700'
                    : 'border-pm-border text-rose-600 hover:bg-rose-500/10 dark:text-rose-400'
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                {confirmDelete ? t('files.deleteConfirm') : t('files.deleteSelected')}
              </button>
            )}

            <button
              type="button"
              disabled={selected.size === 0 || busyAction}
              onClick={() => void handlePullPaths(Array.from(selected))}
              className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-pm-accent px-3.5 py-1.5 text-xs font-medium text-white hover:bg-pm-accent-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {t('files.downloadSelected')}
              {selected.size > 0 ? <span className="tabular-nums">({selected.size})</span> : null}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
