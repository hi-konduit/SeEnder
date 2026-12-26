/** What the clip controls work out: keyframe moves, zooms, speeds and grades. Pure, so the tests cover them. */
import { valueAt } from '../core/animate'
import { NEUTRAL } from '../core/color'
import { setKey, setKeys, setSpeed } from '../core/craft'
import { findPlaced, updateClip } from '../core/ops'
import { speedParts } from '../core/retime'
import { fpsOf } from '../core/time'
import type { Clip, ColorGrade, Id, KeyProp, Project } from '../core/types'

export const VIDEO_PROPS: KeyProp[] = ['x', 'y', 'scale', 'rotation', 'opacity']

/** The frame inside a clip that is under the playhead, kept inside the clip. */
export const localAt = (playhead: number, at: number, duration: number) => Math.max(0, Math.min(duration - 1, playhead - at))

/** Where a property has keyframes, in frames from the clip's first one. Those trimmed away are left out. */
export function keyFrames(c: Clip, props: KeyProp[]): number[] {
  const all = props.flatMap(p => c.keys?.[p]?.map(k => k.at - c.start) ?? [])
  return [...new Set(all)].filter(f => f >= 0 && f < c.duration).sort((a, b) => a - b)
}

/** Move the keyframes of these properties from one frame to another. A keyframe already there gives way. */
export function moveKeys(p: Project, id: Id, props: KeyProp[], from: number, to: number): Project {
  const c = findPlaced(p, id)?.clip
  if (!c?.keys) return p
  const a = c.start + from, b = c.start + Math.max(0, Math.min(c.duration - 1, Math.round(to)))
  if (a === b) return p
  const keys = { ...c.keys }
  let moved = false
  for (const prop of props) {
    const list = keys[prop], key = list?.find(k => k.at === a)
    if (!list || !key) continue
    keys[prop] = [...list.filter(k => k.at !== a && k.at !== b), { ...key, at: b }].sort((x, y) => x.at - y.at)
    moved = true
  }
  return moved ? updateClip(p, id, { keys }) : p
}

/** A quick zoom to 115 % that starts at `frame` and stays. */
export function punchIn(p: Project, id: Id, frame: number): Project {
  const c = findPlaced(p, id)?.clip
  if (!c || frame < 0 || frame >= c.duration || c.duration < 2) return p
  const quick = Math.max(1, Math.min(c.duration - 1, Math.round(fpsOf(p.settings.fps) * 0.2)))
  const from = Math.min(frame, c.duration - 1 - quick)
  const size = valueAt(c, 'scale', from)
  return setKey(setKey(p, id, 'scale', from, size, 'smooth'), id, 'scale', from + quick, size * 1.15, 'smooth')
}

/** 100 to 110 % over the whole clip. */
export function slowZoom(p: Project, id: Id): Project {
  const c = findPlaced(p, id)?.clip
  if (!c || c.duration < 2) return p
  const size = c.keys?.scale ? valueAt(c, 'scale', 0) : c.transform.scale
  return setKeys(p, id, 'scale', [{ frame: 0, value: size }, { frame: c.duration - 1, value: size * 1.1 }])
}

// ---------------------------------------------------------------- speed

export type SpeedKind = 'normal' | 'slow' | 'fast' | 'hold'
export const speedKind = (rate: number): SpeedKind =>
  Math.abs(rate) < 1e-6 ? 'hold' : Math.abs(rate) < 0.995 ? 'slow' : Math.abs(rate) > 1.005 ? 'fast' : 'normal'
export const speedLabel = (rate: number) => (speedKind(rate) === 'hold' ? 'Hold' : `${Math.round(rate * 100)}%`)

/** One number for a clip's speed: the file it plays over its length, negative when backwards. Held frames count as time. */
export function clipRate(c: Clip): number {
  const parts = speedParts(c)
  if (parts.length === 1) return parts[0].rate
  const played = parts.reduce((n, s) => n + Math.abs(s.rate) * (s.to - s.from), 0)
  return (parts.some(s => s.rate < -1e-9) ? -1 : 1) * played / c.duration
}

export const isReversed = (c: Clip) => speedParts(c).some(s => s.rate < -1e-9)

/** A speed from the menu, in percent. A clip that runs backwards stays backwards; 100 % is plain forwards. */
export function speedTo(p: Project, id: Id, percent: number): Project {
  const c = findPlaced(p, id)?.clip
  if (!c || !(percent > 0)) return p
  return setSpeed(p, id, percent === 100 ? 1 : (isReversed(c) ? -percent : percent) / 100)
}

export function reverse(p: Project, id: Id): Project {
  const c = findPlaced(p, id)?.clip
  if (!c) return p
  return setSpeed(p, id, isReversed(c) ? Math.abs(clipRate(c)) : -Math.abs(clipRate(c)))
}

export function keepPitch(p: Project, id: Id, keep: boolean): Project {
  const c = findPlaced(p, id)?.clip
  return !c?.retime || c.retime.keepPitch === keep ? p : updateClip(p, id, { retime: { ...c.retime, keepPitch: keep } })
}

// ---------------------------------------------------------------- colour

export type GradeSlider = 'exposure' | 'contrast' | 'saturation' | 'temperature' | 'tint' | 'lookAmount'

/** A change to a grade. A grade that changes nothing is taken off the clip. */
export function gradeWith(c: Clip, patch: Partial<ColorGrade>): ColorGrade | undefined {
  const g: ColorGrade = { ...NEUTRAL, ...c.color, ...patch }
  if (!g.look) delete g.look
  if (!g.lut) delete g.lut
  const plain = !g.look && !g.lut && (['exposure', 'contrast', 'saturation', 'temperature', 'tint'] as const).every(k => !g[k])
  return plain && g.lookAmount === 1 ? undefined : g
}

// ---------------------------------------------------------------- the volume line

export const MIN_DB = -60, MAX_DB = 12
/** Height of a level on the line, 0 at the bottom and 1 at the top. 0 dB sits three quarters up. */
export const dbHeight = (db: number) => db >= 0 ? 0.75 + 0.25 * Math.min(db, MAX_DB) / MAX_DB : 0.75 * (1 - Math.min(-db, -MIN_DB) / -MIN_DB)
