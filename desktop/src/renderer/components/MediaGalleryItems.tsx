import React, { useState } from 'react'
import { Check, Film, Image as ImageIcon, Play } from 'lucide-react'
import type { MediaItem } from '../../shared/types'
import { formatDate, formatDuration, formatSize } from '../utils/media-format'

interface ItemProps {
  item: MediaItem
  index: number
  selecting: boolean
  checked: boolean
  /**
   * A click that is not a mouse or pen press (those are resolved on pointer-down, so that a drag can
   * pick): it opens the lightbox, or toggles the pick while selecting.
   */
  onActivate: (index: number, path: string, event: React.MouseEvent<HTMLButtonElement>) => void
}

/** Column widths shared by the list header and its rows, so the columns line up. */
export const MEDIA_ROW_COLUMNS = {
  time: 'w-[7.25rem]',
  type: 'w-20',
  size: 'w-20'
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

/** Checked-or-not marker drawn over a tile or row thumbnail while picking. */
const PickMark: React.FC<{ checked: boolean; compact?: boolean }> = ({ checked, compact }) => (
  <span
    aria-hidden="true"
    className={`absolute flex items-center justify-center rounded-full border-2 shadow-md transition ${
      compact ? 'right-1 top-1 h-4 w-4' : 'right-1.5 top-1.5 h-5 w-5'
    } ${checked ? 'border-pm-accent bg-pm-accent text-white' : 'border-white/90 bg-black/35 text-transparent'}`}
  >
    <Check className={compact ? 'h-2.5 w-2.5 stroke-[3]' : 'h-3 w-3 stroke-[3]'} />
  </span>
)

/** Small square thumbnail for a list row; falls back to a kind icon without a cached thumb. */
const RowThumb: React.FC<{ item: MediaItem }> = ({ item }) => {
  const [imgFailed, setImgFailed] = useState(false)
  return (
    <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-pm-muted">
      {item.thumbUrl && !imgFailed ? (
        <img
          src={item.thumbUrl}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : item.kind === 'video' ? (
        <Film className="h-4 w-4 text-pm-text-muted" aria-hidden="true" />
      ) : (
        <ImageIcon className="h-4 w-4 text-pm-text-muted" aria-hidden="true" />
      )}
    </span>
  )
}

/** One square tile of the grid view. Memoized: a rubber band re-renders the list on every pointer move. */
export const GalleryTile: React.FC<ItemProps & { videoBadge: string }> = React.memo(
  ({ item, index, selecting, checked, onActivate, videoBadge }) => (
    <button
      type="button"
      data-media-path={item.path}
      role={selecting ? 'checkbox' : undefined}
      aria-checked={selecting ? checked : undefined}
      onClick={(event) => onActivate(index, item.path, event)}
      className={`pm-focus-ring group relative aspect-square overflow-hidden rounded-xl border bg-pm-bg text-left transition ${
        checked ? 'border-pm-accent ring-2 ring-pm-accent' : 'border-pm-border hover:border-pm-accent'
      }`}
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
        <VideoThumbTile item={item} videoBadge={videoBadge} />
      )}

      {/* Pick indicator: top-right, clear of the video duration badge. */}
      {selecting && <PickMark checked={checked} />}

      {/* Bottom hover metadata strip */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-2 pb-1.5 pt-5 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100">
        <div className="truncate font-medium">{item.name}</div>
        <div className="tabular-nums text-white/75">{formatSize(item.size)}</div>
      </div>
    </button>
  )
)

/** One row of the list view: small thumbnail, name, time, type and size. */
export const MediaRow: React.FC<ItemProps & { imageLabel: string; videoLabel: string }> = React.memo(
  ({ item, index, selecting, checked, onActivate, imageLabel, videoLabel }) => {
    const dot = item.name.lastIndexOf('.')
    const ext = dot >= 0 ? item.name.slice(dot + 1).toUpperCase() : ''
    return (
      <button
        type="button"
        data-media-path={item.path}
        role={selecting ? 'checkbox' : undefined}
        aria-checked={selecting ? checked : undefined}
        onClick={(event) => onActivate(index, item.path, event)}
        // No border here: it would shift the row's cells 1px against the column titles.
        className={`pm-focus-ring flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left text-xs transition ${
          checked ? 'bg-pm-accent/10 ring-1 ring-inset ring-pm-accent' : 'hover:bg-pm-muted/80'
        }`}
      >
        <span className="relative shrink-0">
          <RowThumb item={item} />
          {selecting && <PickMark checked={checked} compact />}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-pm-text">{item.name}</span>
        <span className={`${MEDIA_ROW_COLUMNS.time} shrink-0 tabular-nums text-pm-text-secondary`}>
          {formatDate(item.mtimeUnix)}
        </span>
        <span className={`${MEDIA_ROW_COLUMNS.type} shrink-0 text-pm-text-secondary`}>
          {item.kind === 'video' ? videoLabel : imageLabel}
          {ext && <span className="ml-1.5 text-[10px] text-pm-text-muted">{ext}</span>}
        </span>
        <span className={`${MEDIA_ROW_COLUMNS.size} shrink-0 tabular-nums text-pm-text-secondary`}>
          {formatSize(item.size)}
        </span>
      </button>
    )
  }
)
