import React, { useCallback, useEffect, useId, useMemo, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  Image as ImageIcon,
  Images,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Trash2,
  X
} from 'lucide-react'
import type { MediaItem, TransferTask } from '../../shared/types'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { formatFriendlyError } from '../utils/error-copy'
import { useAccessibleDialog } from './useDialog'

interface MediaGalleryModalProps {
  locale: LocaleCode
  open: boolean
  serial: string
  deviceTitle: string
  onClose: () => void
  onTaskStarted?: (task: TransferTask) => void
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function formatDate(unixSec: number): string {
  if (!unixSec) return ''
  const d = new Date(unixSec * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return ''
  const totalSec = Math.max(1, Math.round(ms / 1000))
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

/**
 * Video tile preview:
 * 1) Fast path: renders Android's pre-cached MediaStore JPEG thumbnail (`item.thumbUrl`) immediately (<50KB).
 * 2) Fallback: if no MediaStore thumbnail exists (or fails to load) and video size <= 45MB,
 *    renders a muted `<video preload="metadata">` sought to 0.1s so the real first video frame is shown.
 */
const VideoThumbTile: React.FC<{ item: MediaItem; videoBadge: string }> = ({ item, videoBadge }) => {
  const [imgFailed, setImgFailed] = useState(false)
  const hasCachedThumb = Boolean(item.thumbUrl) && !imgFailed
  const allowVideoPosterFallback = !hasCachedThumb && item.size > 0 && item.size <= 45 * 1024 * 1024
  const durText = formatDuration(item.durationMs)

  return (
    <div className="relative h-full w-full bg-slate-900">
      {hasCachedThumb ? (
        <img
          src={item.thumbUrl}
          alt={item.name}
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]"
        />
      ) : allowVideoPosterFallback ? (
        <video
          src={`${item.contentUrl}#t=0.1`}
          muted
          playsInline
          preload="metadata"
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center p-2 text-slate-300">
          <span className="line-clamp-2 break-all text-center text-[10px] text-slate-400">
            {item.name}
          </span>
        </div>
      )}

      {/* Subtle centered play overlay */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20 transition group-hover:bg-black/35">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white shadow-lg ring-1 ring-white/25 backdrop-blur-sm transition group-hover:scale-110 group-hover:bg-pm-accent">
          <Play className="ml-0.5 h-4 w-4 fill-current" aria-hidden="true" />
        </div>
      </div>

      {/* Top-left video + duration badge */}
      <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded bg-black/70 px-1.5 py-0.5 tabular-nums text-[10px] font-medium text-white backdrop-blur-sm">
        <Film className="h-2.5 w-2.5" aria-hidden="true" />
        {durText || videoBadge}
      </span>
    </div>
  )
}

const ALBUMS = ['all', 'camera', 'screenshots', 'pictures', 'movies', 'download'] as const
const PAGE_SIZE = 48

export const MediaGalleryModal: React.FC<MediaGalleryModalProps> = ({
  locale,
  open,
  serial,
  deviceTitle,
  onClose,
  onTaskStarted
}) => {
  const [items, setItems] = useState<MediaItem[]>([])
  const [loading, setLoading] = useState(false)
  const [busyAction, setBusyAction] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [kindFilter, setKindFilter] = useState<'all' | 'image' | 'video'>('all')
  const [albumFilter, setAlbumFilter] = useState<(typeof ALBUMS)[number]>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const idPrefix = useId()
  // Escape closes lightbox first; if not in lightbox, closes the whole gallery modal.
  const handleEscapeOrClose = useCallback(() => {
    if (activeIndex !== null) {
      setActiveIndex(null)
      setConfirmDelete(false)
      return
    }
    onClose()
  }, [activeIndex, onClose])

  const dialogRef = useAccessibleDialog(open, handleEscapeOrClose)
  const t = (key: I18nKey) => translate(locale, key)

  const loadMedia = useCallback(async () => {
    if (!serial) return
    setLoading(true)
    setError(null)
    try {
      const list = await window.phoneMirror.listDeviceMedia(serial)
      setItems(list)
      setVisibleCount(PAGE_SIZE)
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
    } finally {
      setLoading(false)
    }
  }, [serial, locale])

  useEffect(() => {
    if (open && serial) {
      setKindFilter('all')
      setAlbumFilter('all')
      setSearchQuery('')
      setActiveIndex(null)
      setConfirmDelete(false)
      void loadMedia()
    }
  }, [open, serial, loadMedia])

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return items.filter((it) => {
      if (kindFilter !== 'all' && it.kind !== kindFilter) return false
      if (albumFilter !== 'all' && it.album !== albumFilter) return false
      if (q && !it.name.toLowerCase().includes(q)) return false
      return true
    })
  }, [items, kindFilter, albumFilter, searchQuery])

  const renderedItems = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount])
  const activeItem = activeIndex !== null && activeIndex >= 0 && activeIndex < filtered.length ? filtered[activeIndex] : null

  // ArrowLeft / ArrowRight navigation inside lightbox
  useEffect(() => {
    if (!open || activeIndex === null) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setConfirmDelete(false)
        setActiveIndex((idx) => (idx !== null && idx > 0 ? idx - 1 : idx))
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        setConfirmDelete(false)
        setActiveIndex((idx) => (idx !== null && idx < filtered.length - 1 ? idx + 1 : idx))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, activeIndex, filtered.length])

  if (!open) return null

  const handleSaveItem = async (item: MediaItem) => {
    setBusyAction(true)
    setError(null)
    try {
      const res = await window.phoneMirror.pullFiles(serial, [item.path])
      if (!res.canceled) {
        onTaskStarted?.(res.task)
      }
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
    } finally {
      setBusyAction(false)
    }
  }

  const handleDeleteItem = async (item: MediaItem) => {
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    setBusyAction(true)
    setError(null)
    try {
      await window.phoneMirror.deleteDeviceFiles(serial, [item.path])
      setConfirmDelete(false)
      setItems((prev) => prev.filter((x) => x.path !== item.path))
      setActiveIndex((idx) => {
        if (idx === null) return null
        if (filtered.length <= 1) return null
        return Math.min(idx, filtered.length - 2)
      })
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
    } finally {
      setBusyAction(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleEscapeOrClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${idPrefix}-title`}
        tabIndex={-1}
        className="relative flex h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-pm-border bg-pm-surface text-pm-text shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-pm-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <Images className="h-4 w-4 shrink-0 text-pm-accent" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 id={`${idPrefix}-title`} className="truncate text-sm font-semibold">
                  {t('media.title')}
                </h3>
                <span className="rounded-full bg-pm-muted px-2 py-0.5 tabular-nums text-[11px] font-medium text-pm-text-muted">
                  {t('media.count')} {filtered.length}
                </span>
              </div>
              <p className="truncate text-[11px] text-pm-text-muted">{deviceTitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              aria-label={t('nav.refresh')}
              title={t('nav.refresh')}
              onClick={() => void loadMedia()}
              className="pm-focus-ring rounded-lg border border-pm-border p-1.5 text-pm-text-secondary hover:bg-pm-muted disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={t('nav.dismiss')}
              onClick={onClose}
              className="pm-focus-ring rounded-lg p-1.5 text-pm-text-muted hover:bg-pm-muted hover:text-pm-text"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Filter bar: All / Photos / Videos + Albums + Search */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-pm-border px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div role="tablist" aria-label={t('media.title')} className="inline-flex rounded-lg bg-pm-muted p-0.5 text-xs">
              {(
                [
                  ['all', 'media.tab.all'],
                  ['image', 'media.tab.image'],
                  ['video', 'media.tab.video']
                ] as const
              ).map(([k, labelKey]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={kindFilter === k}
                  onClick={() => {
                    setKindFilter(k)
                    setVisibleCount(PAGE_SIZE)
                    setActiveIndex(null)
                  }}
                  className={`pm-focus-ring rounded-md px-2.5 py-1 font-medium transition ${
                    kindFilter === k ? 'bg-pm-surface text-pm-text shadow-sm' : 'text-pm-text-secondary hover:text-pm-text'
                  }`}
                >
                  {t(labelKey)}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {ALBUMS.map((alb) => (
                <button
                  key={alb}
                  type="button"
                  aria-pressed={albumFilter === alb}
                  onClick={() => {
                    setAlbumFilter(alb)
                    setVisibleCount(PAGE_SIZE)
                    setActiveIndex(null)
                  }}
                  className={`pm-focus-ring rounded-md px-2 py-1 text-[11px] font-medium transition ${
                    albumFilter === alb
                      ? 'bg-pm-accent text-white'
                      : 'bg-pm-muted text-pm-text-secondary hover:bg-pm-border hover:text-pm-text'
                  }`}
                >
                  {t(`media.album.${alb}` as I18nKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="relative w-52">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-pm-text-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                setVisibleCount(PAGE_SIZE)
                setActiveIndex(null)
              }}
              placeholder={t('media.searchPlaceholder')}
              aria-label={t('media.searchPlaceholder')}
              className="pm-focus-ring w-full rounded-lg border border-pm-border bg-pm-bg py-1 pl-8 pr-2.5 text-xs text-pm-text placeholder:text-pm-text-muted/75"
            />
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

        {/* Main Gallery Grid */}
        <div className="flex-1 overflow-y-auto p-4">
          {loading ? (
            <div role="status" className="flex h-60 items-center justify-center gap-2 text-xs text-pm-text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-pm-accent" aria-hidden="true" />
              <span>{t('media.loading')}</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex h-60 flex-col items-center justify-center gap-2 text-xs text-pm-text-muted">
              <ImageIcon className="h-8 w-8 opacity-40" aria-hidden="true" />
              <span>{t('media.empty')}</span>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5">
                {renderedItems.map((item, idx) => (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => {
                      setConfirmDelete(false)
                      setActiveIndex(idx)
                    }}
                    className="pm-focus-ring group relative aspect-square overflow-hidden rounded-xl border border-pm-border bg-pm-bg text-left transition hover:border-pm-accent"
                  >
                    {item.kind === 'image' ? (
                      <img
                        src={item.thumbUrl}
                        alt={item.name}
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <VideoThumbTile item={item} videoBadge={t('media.videoBadge')} />
                    )}

                    {/* Bottom hover metadata strip */}
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-2 pb-1.5 pt-5 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100">
                      <div className="truncate font-medium">{item.name}</div>
                      <div className="tabular-nums text-white/75">{formatSize(item.size)}</div>
                    </div>
                  </button>
                ))}
              </div>

              {visibleCount < filtered.length && (
                <div className="mt-4 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}
                    className="pm-focus-ring rounded-lg border border-pm-border px-4 py-1.5 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text"
                  >
                    {t('media.loadMore')} ({visibleCount} / {filtered.length})
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Full-bleed Lightbox overlay for high-res photo preview & native HTML5 video playback */}
        {activeItem && activeIndex !== null && (
          <div className="absolute inset-0 z-20 flex flex-col bg-black/95 text-white">
            {/* Lightbox top bar */}
            <div className="flex items-center justify-between gap-3 border-b border-white/10 bg-black/70 px-4 py-2.5">
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-white">{activeItem.name}</div>
                <div className="flex items-center gap-2 tabular-nums text-[11px] text-slate-400">
                  <span>
                    {activeIndex + 1} / {filtered.length}
                  </span>
                  <span>·</span>
                  <span>{formatSize(activeItem.size)}</span>
                  {activeItem.mtimeUnix > 0 && (
                    <>
                      <span>·</span>
                      <span>{formatDate(activeItem.mtimeUnix)}</span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleSaveItem(activeItem)}
                  className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-pm-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-pm-accent-hover disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('media.download')}
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleDeleteItem(activeItem)}
                  onBlur={() => setConfirmDelete(false)}
                  className={`pm-focus-ring inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
                    confirmDelete
                      ? 'border-rose-500 bg-rose-600 text-white hover:bg-rose-700'
                      : 'border-white/20 text-rose-300 hover:bg-rose-500/20'
                  }`}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {confirmDelete ? t('media.deleteConfirm') : t('media.delete')}
                </button>
                <button
                  type="button"
                  aria-label={t('nav.dismiss')}
                  onClick={() => {
                    setActiveIndex(null)
                    setConfirmDelete(false)
                  }}
                  className="pm-focus-ring rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Lightbox media stage */}
            <div className="relative flex flex-1 items-center justify-center overflow-hidden p-6">
              {activeIndex > 0 && (
                <button
                  type="button"
                  aria-label={t('media.prev')}
                  title={t('media.prev')}
                  onClick={() => {
                    setConfirmDelete(false)
                    setActiveIndex(activeIndex - 1)
                  }}
                  className="pm-focus-ring absolute left-3 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur hover:bg-white/20"
                >
                  <ChevronLeft className="h-5 w-5" aria-hidden="true" />
                </button>
              )}

              {activeItem.kind === 'image' ? (
                <img
                  key={activeItem.contentUrl}
                  src={activeItem.contentUrl}
                  alt={activeItem.name}
                  className="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
                />
              ) : (
                <video
                  key={activeItem.contentUrl}
                  src={activeItem.contentUrl}
                  controls
                  autoPlay
                  playsInline
                  className="max-h-full max-w-full rounded-lg bg-black shadow-2xl"
                />
              )}

              {activeIndex < filtered.length - 1 && (
                <button
                  type="button"
                  aria-label={t('media.next')}
                  title={t('media.next')}
                  onClick={() => {
                    setConfirmDelete(false)
                    setActiveIndex(activeIndex + 1)
                  }}
                  className="pm-focus-ring absolute right-3 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur hover:bg-white/20"
                >
                  <ChevronRight className="h-5 w-5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
