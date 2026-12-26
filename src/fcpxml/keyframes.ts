/**
 * Keyframes as Final Cut stores them, and back. Pure data: the exporter and the importer write and read the XML.
 *
 * Final Cut has one "position" for x and y, and no hold: its keyframe has only linear or smooth curves. So a hold
 * is written as the value kept up to the frame before the next key, then a one-frame linear step to that key.
 * Reading does the reverse: a one-frame step is a hold, and the frame that kept the value is dropped.
 */
import { valueAt } from '../core/animate'
import type { Clip, Key, KeyProp } from '../core/types'

export type Curve = 'linear' | 'smooth'
/** A keyframe as written: `at` in frames of the clip's own time, `values` one per property asked for. */
export interface WireKey { at: number; curve: Curve; values: number[] }

interface Stop { curve: Curve; real: boolean }

/** Where a property's keys are written: each key, and for a hold also the frame before the next key. */
function stopsOf(keys: Key[] | undefined): Map<number, Stop> {
  const out = new Map<number, Stop>()
  const list = keys ?? []
  list.forEach((k, i) => {
    out.set(k.at, { curve: k.ease === 'smooth' ? 'smooth' : 'linear', real: true })
    const next = list[i + 1]
    if (k.ease === 'hold' && next && next.at - 1 > k.at) out.set(next.at - 1, { curve: 'linear', real: false })
  })
  return out
}

/**
 * The keyframes of one or more properties on one time line (x and y share one "position" in Final Cut).
 * Every time either property changes is written, with each property's value there.
 */
export function wireKeys(c: Clip, props: KeyProp[]): WireKey[] {
  const curves = new Map<number, Stop>()
  for (const p of props) {
    for (const [at, s] of stopsOf(c.keys?.[p])) {
      const hit = curves.get(at)
      if (!hit || (s.real && !hit.real)) curves.set(at, s)
    }
  }
  return [...curves].sort(([a], [b]) => a - b).map(([at, s]) => ({
    at,
    curve: s.curve,
    values: props.map(p => valueAt(c, p, at - c.start)),
  }))
}

/** One keyframe as read from a file: `at` in frames of the clip's own time. */
export interface RawKey { at: number; value: number; curve: Curve }

/**
 * Keys of one value from the keyframes of a file. Sorted, one per time. A one-frame step to a new value is a hold:
 * the key before it keeps the value, and the step frame is dropped. Every other key takes its curve as its ease.
 */
export function keysFromWire(raw: RawKey[]): Key[] {
  const sorted: RawKey[] = []
  for (const r of [...raw].sort((a, b) => a.at - b.at)) {
    if (sorted.at(-1)?.at === r.at) sorted[sorted.length - 1] = r
    else sorted.push(r)
  }
  const out: Key[] = []
  sorted.forEach((r, i) => {
    const next = sorted[i + 1]
    const step = !!next && next.at - r.at === 1 && next.value !== r.value && r.curve === 'linear'
    if (step) {
      const prev = out.at(-1)
      if (prev && prev.value === r.value) prev.ease = 'hold'
      else out.push({ at: r.at, value: r.value, ease: 'hold' })
      return
    }
    out.push({ at: r.at, value: r.value, ease: r.curve === 'smooth' ? 'smooth' : 'linear' })
  })
  return out
}

/** Keys that only repeat the plain value are no animation, so they are dropped. */
export const animatedOnly = (keys: Key[], plain: number): Key[] | undefined => (keys.every(k => k.value === plain) ? undefined : keys)
