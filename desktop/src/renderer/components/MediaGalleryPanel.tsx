import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Download,
  Image as ImageIcon,
  Images,
  LayoutGrid,
  List,
  ListChecks,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  X
} from 'lucide-react'
import type { MediaItem, TransferTask } from '../../shared/types'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { formatDate, formatSize } from '../utils/media-format'
import { DEFAULT_MEDIA_SORT, MEDIA_SORT_BY_KEY, sortMediaItems, type MediaSort } from '../utils/media-sort'
import { formatFriendlyError } from '../utils/error-copy'
import { GalleryTile, MEDIA_ROW_COLUMNS, MediaRow } from './MediaGalleryItems'

interface MediaGalleryPanelProps {
  locale: LocaleCode
  serial: string
  deviceTitle: string
  onTaskStarted?: (task: TransferTask) => void
}

/** A list column title: clicking sorts by it, or flips the direction when it already does. */
const SortHeader: React.FC<{
  label: string
  initial: MediaSort
  sort: MediaSort
  onSort: (next: MediaSort) => void
  className?: string
}> = ({ label, initial, sort, onSort, className }) => {
  const active = sort.key === initial.key
  return (
    <button
      type="button"
      onClick={() => onSort(active ? { key: initial.key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : initial)}
      className={`pm-focus-ring inline-flex shrink-0 items-center gap-1 rounded font-medium hover:text-pm-text ${
        active ? 'text-pm-text' : 'text-pm-text-secondary'
      } ${className ?? ''}`}
    >
      {label}
      {active &&
        (sort.dir === 'desc' ? (
          <ArrowDown className="h-3 w-3" aria-hidden="true" />
        ) : (
          <ArrowUp className="h-3 w-3" aria-hidden="true" />
        ))}
    </button>
  )
}

/** The grid's sort menu. The list offers the same orders on its column titles. */
const SORT_OPTIONS: ReadonlyArray<{ sort: MediaSort; labelKey: I18nKey }> = [
  { sort: { key: 'time', dir: 'desc' }, labelKey: 'media.sort.newest' },
  { sort: { key: 'time', dir: 'asc' }, labelKey: 'media.sort.oldest' },
  { sort: { key: 'size', dir: 'desc' }, labelKey: 'media.sort.largest' },
  { sort: { key: 'size', dir: 'asc' }, labelKey: 'media.sort.smallest' },
  { sort: { key: 'type', dir: 'asc' }, labelKey: 'media.sort.photosFirst' },
  { sort: { key: 'type', dir: 'desc' }, labelKey: 'media.sort.videosFirst' }
]
const sortValue = (sort: MediaSort): string => `${sort.key}:${sort.dir}`

const ALBUMS = ['all', 'camera', 'screenshots', 'pictures', 'movies', 'download'] as const
const PAGE_SIZE = 48
// The next page is revealed while the end of the list is still this far below the visible grid.
const LOAD_MORE_ROOT_MARGIN = '0px 0px 600px 0px'

/**
 * A pointer drag that picks items while selecting. Pressing on an item and dragging paints every item
 * crossed with the opposite of that first item's state; pressing on empty space draws a rubber band
 * that adds whatever it covers to the picks as they were when the drag began.
 */
type PickDrag =
  | { kind: 'paint'; value: boolean; lastPath: string }
  | { kind: 'marquee'; anchorX: number; anchorY: number; base: Set<string> }

// A rubber band keeps scrolling while the pointer waits this close to the scroller's edge, at this speed.
const AUTOSCROLL_EDGE_PX = 32
const AUTOSCROLL_SPEED_PX_PER_S = 720
// A fast drag is sampled this densely, so that no item between two pointer positions is skipped.
const PAINT_SAMPLE_PX = 24

const viewButtonClass = (active: boolean): string =>
  `pm-focus-ring flex items-center rounded-md px-1.5 transition ${
    active ? 'bg-pm-surface text-pm-text shadow-sm' : 'text-pm-text-secondary hover:text-pm-text'
  }`

// Fills its own tool window (`/tool/media/:serial`); the native window provides the close affordance.
export const MediaGalleryPanel: React.FC<MediaGalleryPanelProps> = ({ locale, serial, deviceTitle, onTaskStarted }) => {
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
  const [view, setView] = useState<'grid' | 'list'>('grid')
  const [sort, setSort] = useState<MediaSort>(DEFAULT_MEDIA_SORT)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number } | null>(
    null
  )

  const scrollerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  // Live pointer-drag bookkeeping, kept in refs because it changes on every pointer move.
  const dragRef = useRef<PickDrag | null>(null)
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const autoScrollRef = useRef<number | null>(null)
  const autoScrollTimeRef = useRef<number | null>(null)
  const idPrefix = useId()
  const t = (key: I18nKey) => translate(locale, key)

  const loadMedia = useCallback(async () => {
    if (!serial) return
    setLoading(true)
    setError(null)
    try {
      const list = await window.phoneMirror.listDeviceMedia(serial)
      setItems(list)
      setSelected(new Set())
      setVisibleCount(PAGE_SIZE)
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
    } finally {
      setLoading(false)
    }
  }, [serial, locale])

  useEffect(() => {
    if (serial) {
      setKindFilter('all')
      setAlbumFilter('all')
      setSearchQuery('')
      setActiveIndex(null)
      setConfirmDelete(false)
      setSelecting(false)
      setSelected(new Set())
      void loadMedia()
    }
  }, [serial, loadMedia])

  // Filtered, then ordered by the selected sort (a fresh array, so sorting it is safe).
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return sortMediaItems(
      items.filter((it) => {
        if (kindFilter !== 'all' && it.kind !== kindFilter) return false
        if (albumFilter !== 'all' && it.album !== albumFilter) return false
        if (q && !it.name.toLowerCase().includes(q)) return false
        return true
      }),
      sort
    )
  }, [items, kindFilter, albumFilter, searchQuery, sort])

  const renderedItems = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount])
  const activeItem = activeIndex !== null && activeIndex >= 0 && activeIndex < filtered.length ? filtered[activeIndex] : null

  // Infinite scroll: reveal the next page once the sentinel nears the visible bottom of the grid.
  // IO only reports changes, so the observer is rebuilt whenever the grid changes to get a fresh
  // reading: after a reveal (`visibleCount`, needed when a viewport is taller than a page and the
  // sentinel stays in view) and after a reload (`loading`, which remounts the grid while `hasMore`
  // may stay true).
  const hasMore = visibleCount < filtered.length
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisibleCount((n) => n + PAGE_SIZE)
      },
      { root: scrollerRef.current, rootMargin: LOAD_MORE_ROOT_MARGIN }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, loading, visibleCount])

  // Filters, sort and view re-list from the top; a stale scroll offset would leave the sentinel in
  // view and load on.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (scroller) scroller.scrollTop = 0
  }, [kindFilter, albumFilter, searchQuery, sort, view])

  // Escape / ArrowLeft / ArrowRight navigation inside lightbox
  useEffect(() => {
    if (activeIndex === null) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Escape closes the lightbox only; closing the window itself stays a native action.
        e.preventDefault()
        setConfirmDelete(false)
        setActiveIndex(null)
      } else if (e.key === 'ArrowLeft') {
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
  }, [activeIndex, filtered.length])

  // Picks are kept by path, so they survive re-sorting and re-filtering; the count still includes
  // whatever the current filter hides.
  const toggleSelect = useCallback((itemPath: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (!next.delete(itemPath)) next.add(itemPath)
      return next
    })
  }, [])

  const setPathSelected = useCallback((itemPath: string, value: boolean) => {
    setSelected((prev) => {
      if (prev.has(itemPath) === value) return prev
      const next = new Set(prev)
      if (value) next.add(itemPath)
      else next.delete(itemPath)
      return next
    })
  }, [])

  // Mouse and pen presses on an item are resolved on pointer-down, so that a drag can pick; the click
  // that follows must not toggle again. Keyboard and touch taps arrive here alone.
  const activateItem = useCallback(
    (index: number, itemPath: string, event: React.MouseEvent<HTMLButtonElement>) => {
      if (!selecting) {
        setConfirmDelete(false)
        setActiveIndex(index)
        return
      }
      const pointerType = (event.nativeEvent as PointerEvent).pointerType
      if (event.detail !== 0 && pointerType !== 'touch') return
      toggleSelect(itemPath)
    },
    [selecting, toggleSelect]
  )

  const itemAt = (x: number, y: number): string | null =>
    document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-media-path]')?.dataset.mediaPath ?? null

  // Moves the rubber band to the pointer and adds whatever it now covers on top of the base picks.
  const updateMarquee = (clientX: number, clientY: number) => {
    const drag = dragRef.current
    const content = contentRef.current
    if (!drag || drag.kind !== 'marquee' || !content) return
    const origin = content.getBoundingClientRect()
    const x = clientX - origin.left
    const y = clientY - origin.top
    const box = {
      left: Math.min(drag.anchorX, x),
      top: Math.min(drag.anchorY, y),
      width: Math.abs(x - drag.anchorX),
      height: Math.abs(y - drag.anchorY)
    }
    setMarquee(box)
    const left = origin.left + box.left
    const top = origin.top + box.top
    const right = left + box.width
    const bottom = top + box.height
    const covered = new Set<string>()
    for (const el of content.querySelectorAll<HTMLElement>('[data-media-path]')) {
      const r = el.getBoundingClientRect()
      if (r.left < right && r.right > left && r.top < bottom && r.bottom > top) {
        covered.add(el.dataset.mediaPath ?? '')
      }
    }
    setSelected((prev) => {
      const next = new Set(drag.base)
      for (const itemPath of covered) next.add(itemPath)
      return next.size === prev.size && [...next].every((itemPath) => prev.has(itemPath)) ? prev : next
    })
    scheduleAutoScroll()
  }

  // At most one auto-scroll step is pending at a time, however many callers ask for one.
  const scheduleAutoScroll = () => {
    if (autoScrollRef.current === null) autoScrollRef.current = requestAnimationFrame(stepAutoScroll)
  }

  // While the pointer rests near an edge, the band follows the list as it scrolls. The distance comes
  // from the elapsed time, so the speed does not depend on the display's refresh rate.
  const stepAutoScroll = (now: number) => {
    autoScrollRef.current = null
    const drag = dragRef.current
    const scroller = scrollerRef.current
    const pointer = pointerRef.current
    if (!drag || drag.kind !== 'marquee' || !scroller || !pointer) return
    const rect = scroller.getBoundingClientRect()
    const direction =
      pointer.y < rect.top + AUTOSCROLL_EDGE_PX ? -1 : pointer.y > rect.bottom - AUTOSCROLL_EDGE_PX ? 1 : 0
    if (direction === 0) {
      autoScrollTimeRef.current = null
      return
    }
    // Nothing to add when the pointer first reaches the edge, and no jump after a stalled frame.
    const elapsed = autoScrollTimeRef.current === null ? 0 : Math.min(now - autoScrollTimeRef.current, 100) / 1000
    autoScrollTimeRef.current = now
    scroller.scrollTop += direction * AUTOSCROLL_SPEED_PX_PER_S * elapsed
    updateMarquee(pointer.x, pointer.y)
    scheduleAutoScroll()
  }

  const onContentPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // Touch keeps scrolling; taps still pick through the click.
    if (!selecting || event.button !== 0 || event.pointerType === 'touch') return
    const content = contentRef.current
    if (!content) return
    const target = event.target as Element
    const itemPath = target.closest<HTMLElement>('[data-media-path]')?.dataset.mediaPath
    // Controls inside the content (the list's column titles) keep their own clicks.
    if (!itemPath && target.closest('button, input, select, textarea, a')) return
    // No text selection or image dragging while a drag picks.
    event.preventDefault()
    if (itemPath) {
      dragRef.current = { kind: 'paint', value: !selected.has(itemPath), lastPath: itemPath }
      setPathSelected(itemPath, !selected.has(itemPath))
    } else {
      const origin = content.getBoundingClientRect()
      dragRef.current = {
        kind: 'marquee',
        anchorX: event.clientX - origin.left,
        anchorY: event.clientY - origin.top,
        base: new Set(selected)
      }
    }
    pointerRef.current = { x: event.clientX, y: event.clientY }
    try {
      content.setPointerCapture(event.pointerId)
    } catch {
      // The pointer is already gone, or the event is synthetic; the drag still works inside the content.
    }
  }

  const onContentPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    const from = pointerRef.current
    if (!drag || !from) return
    pointerRef.current = { x: event.clientX, y: event.clientY }
    if (drag.kind !== 'paint') {
      updateMarquee(event.clientX, event.clientY)
      return
    }
    const steps = Math.max(1, Math.ceil(Math.hypot(event.clientX - from.x, event.clientY - from.y) / PAINT_SAMPLE_PX))
    for (let i = 1; i <= steps; i++) {
      const itemPath = itemAt(from.x + ((event.clientX - from.x) * i) / steps, from.y + ((event.clientY - from.y) * i) / steps)
      if (itemPath && itemPath !== drag.lastPath) {
        drag.lastPath = itemPath
        setPathSelected(itemPath, drag.value)
      }
    }
  }

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    dragRef.current = null
    pointerRef.current = null
    if (autoScrollRef.current !== null) {
      cancelAnimationFrame(autoScrollRef.current)
      autoScrollRef.current = null
    }
    autoScrollTimeRef.current = null
    setMarquee(null)
    const content = contentRef.current
    if (content?.hasPointerCapture(event.pointerId)) content.releasePointerCapture(event.pointerId)
  }

  useEffect(
    () => () => {
      if (autoScrollRef.current !== null) cancelAnimationFrame(autoScrollRef.current)
    },
    []
  )

  const allSelected = filtered.length > 0 && filtered.every((it) => selected.has(it.path))

  // "Select all" / "Clear" act on what the current filter shows; picks hidden by it are kept.
  const toggleSelectAll = () => {
    const paths = filtered.map((it) => it.path)
    setSelected((prev) => {
      const next = new Set(prev)
      for (const p of paths) {
        if (allSelected) next.delete(p)
        else next.add(p)
      }
      return next
    })
  }

  const exitSelecting = () => {
    setSelecting(false)
    setSelected(new Set())
    setMarquee(null)
  }

  // Cmd/Ctrl+A selects everything in the current view while picking, as in the file browser.
  useEffect(() => {
    if (!selecting) return
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA'
      if (!inInput && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        setSelected((prev) => new Set([...prev, ...filtered.map((it) => it.path)]))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selecting, filtered])

  // Resolves true once the transfer started; a dismissed folder dialog or an error resolves false.
  const pullPaths = async (paths: string[]): Promise<boolean> => {
    setBusyAction(true)
    setError(null)
    try {
      const res = await window.phoneMirror.pullFiles(serial, paths)
      if (res.canceled) return false
      onTaskStarted?.(res.task)
      return true
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
      return false
    } finally {
      setBusyAction(false)
    }
  }

  const handleSaveItem = (item: MediaItem) => pullPaths([item.path])

  const handlePullSelected = async () => {
    if (await pullPaths(Array.from(selected))) exitSelecting()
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
      role="region"
      aria-labelledby={`${idPrefix}-title`}
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-pm-surface text-pm-text"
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
            aria-pressed={selecting}
            disabled={loading || filtered.length === 0}
            onClick={() => (selecting ? exitSelecting() : setSelecting(true))}
            className={`pm-focus-ring inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-40 ${
              selecting
                ? 'border-pm-accent bg-pm-accent/10 text-pm-accent'
                : 'border-pm-border text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text'
            }`}
          >
            <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
            {t('media.select')}
          </button>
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
        </div>
      </div>

      {/* Filter bar: All / Photos / Videos + Albums + View + Sort + Search */}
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

        <div className="flex items-center gap-2">
          <div role="group" aria-label={t('media.view.label')} className="inline-flex h-[26px] items-stretch rounded-lg bg-pm-muted p-0.5">
            <button
              type="button"
              aria-pressed={view === 'grid'}
              aria-label={t('media.view.grid')}
              title={t('media.view.grid')}
              onClick={() => setView('grid')}
              className={viewButtonClass(view === 'grid')}
            >
              <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-pressed={view === 'list'}
              aria-label={t('media.view.list')}
              title={t('media.view.list')}
              onClick={() => setView('list')}
              className={viewButtonClass(view === 'list')}
            >
              <List className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {view === 'grid' && (
            <select
              value={sortValue(sort)}
              onChange={(e) => {
                const option = SORT_OPTIONS.find((o) => sortValue(o.sort) === e.target.value)
                if (option) setSort(option.sort)
              }}
              aria-label={t('media.sort.label')}
              className="pm-focus-ring cursor-pointer rounded-lg border border-pm-border bg-pm-bg px-2 py-1 text-xs text-pm-text"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={sortValue(option.sort)} value={sortValue(option.sort)}>
                  {t(option.labelKey)}
                </option>
              ))}
            </select>
          )}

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
      </div>

      {error && (
        <div
          role="alert"
          className="select-text mx-4 mt-2 rounded-lg border border-rose-300/70 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
        >
          {error}
        </div>
      )}

      {/* Items. Pointer drags and the rubber band are measured against the padded inner wrapper. */}
      <div ref={scrollerRef} className="flex-1 overflow-y-auto">
        <div
          ref={contentRef}
          className={`relative px-4 pb-4 pt-4${selecting ? ' select-none' : ''}`}
          onPointerDown={onContentPointerDown}
          onPointerMove={onContentPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDragStart={selecting ? (event) => event.preventDefault() : undefined}
        >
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
              {view === 'grid' ? (
                <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5">
                  {renderedItems.map((item, idx) => (
                    <GalleryTile
                      key={item.path}
                      item={item}
                      index={idx}
                      selecting={selecting}
                      checked={selecting && selected.has(item.path)}
                      onActivate={activateItem}
                      videoBadge={t('media.videoBadge')}
                    />
                  ))}
                </div>
              ) : (
                <>
                  {/* Column titles stay in view while the rows scroll. */}
                  <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-pm-border bg-pm-surface px-2 pb-2 text-[11px]">
                    <span className="w-10 shrink-0" />
                    <span className="min-w-0 flex-1 truncate font-medium text-pm-text-secondary">
                      {t('media.col.name')}
                    </span>
                    <SortHeader
                      className={MEDIA_ROW_COLUMNS.time}
                      label={t('media.col.time')}
                      initial={MEDIA_SORT_BY_KEY.time}
                      sort={sort}
                      onSort={setSort}
                    />
                    <SortHeader
                      className={MEDIA_ROW_COLUMNS.type}
                      label={t('media.col.type')}
                      initial={MEDIA_SORT_BY_KEY.type}
                      sort={sort}
                      onSort={setSort}
                    />
                    <SortHeader
                      className={MEDIA_ROW_COLUMNS.size}
                      label={t('media.col.size')}
                      initial={MEDIA_SORT_BY_KEY.size}
                      sort={sort}
                      onSort={setSort}
                    />
                  </div>
                  <div>
                    {renderedItems.map((item, idx) => (
                      <MediaRow
                        key={item.path}
                        item={item}
                        index={idx}
                        selecting={selecting}
                        checked={selecting && selected.has(item.path)}
                        onActivate={activateItem}
                        imageLabel={t('media.tab.image')}
                        videoLabel={t('media.tab.video')}
                      />
                    ))}
                  </div>
                </>
              )}

              {/* Infinite-scroll sentinel */}
              {hasMore && <div ref={sentinelRef} aria-hidden="true" className="mt-4 h-1" />}
            </>
          )}

          {/* Rubber band for marquee picking */}
          {marquee && (
            <div
              data-marquee
              aria-hidden="true"
              className="pointer-events-none absolute z-20 rounded-sm border border-pm-accent bg-pm-accent/20"
              style={marquee}
            />
          )}
        </div>
      </div>

      {/* Selection action bar */}
      {selecting && (
        <div className="flex items-center justify-between gap-2 border-t border-pm-border px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={filtered.length === 0}
              onClick={toggleSelectAll}
              className="pm-focus-ring rounded-lg border border-pm-border px-2.5 py-1 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted disabled:opacity-40"
            >
              {allSelected ? t('files.clearSelection') : t('files.selectAll')}
            </button>
            {selected.size > 0 && (
              <span className="tabular-nums text-xs text-pm-text-muted">
                {t('files.selectedCount')}: {selected.size}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busyAction}
              onClick={exitSelecting}
              className="pm-focus-ring rounded-lg border border-pm-border px-3 py-1.5 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text disabled:opacity-45"
            >
              {t('media.selectDone')}
            </button>
            <button
              type="button"
              disabled={selected.size === 0 || busyAction}
              onClick={() => void handlePullSelected()}
              className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-pm-accent px-3.5 py-1.5 text-xs font-medium text-white hover:bg-pm-accent-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {t('files.downloadSelected')}
              {selected.size > 0 ? <span className="tabular-nums">({selected.size})</span> : null}
            </button>
          </div>
        </div>
      )}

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
  )
}
