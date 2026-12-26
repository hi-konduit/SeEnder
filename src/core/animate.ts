/** Keyframes: reading a value at a moment. Setting them is in craft.ts. */
import type { Clip, Key, KeyProp, Transform } from './types'

/** Before the first keyframe its value holds, after the last one too. */
export function keyValue(keys: Key[], at: number): number {
  let i = keys.length - 1
  while (i >= 0 && keys[i].at > at) i--
  if (i < 0) return keys[0].value
  const a = keys[i], b = keys[i + 1]
  if (!b || a.ease === 'hold') return a.value
  const t = (at - a.at) / (b.at - a.at)
  return a.value + (b.value - a.value) * (a.ease === 'smooth' ? t * t * (3 - 2 * t) : t)
}

const plain = (c: Clip, prop: KeyProp) => (prop === 'opacity' || prop === 'volumeDb' ? c[prop] : c.transform[prop])

/** `frame` counts from the clip's first frame on the timeline. Fractions are fine (sound needs them). */
export function valueAt(c: Clip, prop: KeyProp, frame: number): number {
  const keys = c.keys?.[prop]
  return keys?.length ? keyValue(keys, c.start + frame) : plain(c, prop)
}

export function transformAt(c: Clip, frame: number): Transform {
  if (!c.keys) return c.transform
  return { x: valueAt(c, 'x', frame), y: valueAt(c, 'y', frame), scale: valueAt(c, 'scale', frame), rotation: valueAt(c, 'rotation', frame) }
}

export function mapKeys<T extends Clip>(c: T, move: (at: number) => number): T {
  if (!c.keys) return c
  const keys = Object.fromEntries(Object.entries(c.keys).map(([prop, list]) => [prop, list.map(k => ({ ...k, at: move(k.at) }))]))
  return { ...c, keys }
}
export const shiftKeys = <T extends Clip>(c: T, by: number): T => (by ? mapKeys(c, at => at + by) : c)
