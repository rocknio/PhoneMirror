import type { MediaItem } from '../../shared/types'

export type MediaSortKey = 'time' | 'size' | 'type'
export type MediaSortDir = 'asc' | 'desc'

export interface MediaSort {
  key: MediaSortKey
  dir: MediaSortDir
}

/** Newest first: the order Go Core already returns. */
export const DEFAULT_MEDIA_SORT: MediaSort = { key: 'time', dir: 'desc' }

/** Where a column starts when it is sorted by for the first time. */
export const MEDIA_SORT_BY_KEY: Record<MediaSortKey, MediaSort> = {
  time: { key: 'time', dir: 'desc' },
  size: { key: 'size', dir: 'desc' },
  type: { key: 'type', dir: 'asc' }
}

const typeRank = (it: MediaItem): number => (it.kind === 'video' ? 1 : 0)

/**
 * Orders media by capture time, file size or kind and returns a new array.
 * - `time`: ties keep the incoming order, so the default reproduces what Go Core returns
 *   (mtime descending, then name descending).
 * - `size` and `type`: whatever is equal falls back to newest first, so flipping the direction
 *   flips only the thing that was sorted.
 */
export function sortMediaItems(items: MediaItem[], sort: MediaSort): MediaItem[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  return [...items].sort((a, b) => {
    switch (sort.key) {
      case 'time':
        return sign * (a.mtimeUnix - b.mtimeUnix)
      case 'size':
        return a.size === b.size ? b.mtimeUnix - a.mtimeUnix : sign * (a.size - b.size)
      case 'type':
        return typeRank(a) === typeRank(b) ? b.mtimeUnix - a.mtimeUnix : sign * (typeRank(a) - typeRank(b))
    }
  })
}
