/** Safe, cached access to waveforms and filmstrip pictures. Any failure just means "no data yet". */
import type { Peaks } from '../core/contracts'
import type { Asset } from '../core/types'
import { getPeaks, getThumbnail } from '../media'

const RETRY_MS = 2000
/** Loads in a row before it gives up; the next edit, zoom or scroll starts again. */
const TRIES = 6
const MAX_THUMBS = 600

interface Entry<T> { value: T | null; pending: Promise<void> | null; failedAt: number }

function cached<T>(map: Map<string, Entry<T>>, key: string, load: () => Promise<T | null>, ready: () => void): T | null {
  let e = map.get(key)
  if (!e) map.set(key, (e = { value: null, pending: null, failedAt: 0 }))
  if (e.value) return e.value
  const entry = e
  // The retry lives here, not in the painter: a failed load must never leave a hole that nobody asks about again.
  entry.pending ??= (async () => {
    for (let n = 0; n < TRIES && !entry.value; n++) {
      const wait = entry.failedAt + RETRY_MS - Date.now()
      if (wait > 0) await new Promise(r => setTimeout(r, wait))
      try { entry.value = await load() } catch { entry.value = null }
      if (!entry.value) entry.failedAt = Date.now()
    }
    entry.pending = null
  })()
  void entry.pending.then(() => { if (entry.value) ready() })
  return null
}

const peaks = new Map<string, Entry<Peaks>>()
const thumbs = new Map<string, Entry<ImageBitmap>>()

export const peaksFor = (a: Asset, ready: () => void) => cached(peaks, a.id, () => getPeaks(a), ready)

export function thumbnailFor(a: Asset, seconds: number, height: number, ready: () => void): ImageBitmap | null {
  // Pictures are made ten a second (getThumbnail): asked for any finer, the same one would be kept many times over.
  const key = `${a.id}:${seconds.toFixed(1)}:${height}`
  const known = thumbs.get(key)
  // Used again: it goes to the back of the row, and what nobody looks at any more is dropped first.
  if (known) { thumbs.delete(key); thumbs.set(key, known) }
  else if (thumbs.size >= MAX_THUMBS) thumbs.delete(thumbs.keys().next().value!)
  return cached(thumbs, key, () => getThumbnail(a, seconds, height), ready)
}
