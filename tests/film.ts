/** What a project shows and sounds like, frame by frame, with compounds opened up. Two projects that play the same give the same text. */
import { projectDuration } from '../src/core/ops'
import { fpsOf } from '../src/core/time'
import type { Project, Transform } from '../src/core/types'
import { layersAt, type Layer } from '../src/media/layers'
import { gainAt, soundsOf } from '../src/media/sound'

const n = (x: number, d = 3) => { const s = (x + 1e-7).toFixed(d); return Number(s) === 0 ? (0).toFixed(d) : s }
const still = (t: Transform) => t.x === 0 && t.y === 0 && t.scale === 1 && t.rotation === 0
const place = (t: Transform) => (still(t) ? '' : ` [${n(t.x)} ${n(t.y)} ${n(t.scale)} ${n(t.rotation)}]`)

function flat(p: Project, layers: Layer[], outer: string, strength: number): string[] {
  return layers.flatMap(l => {
    const s = l.opacity * l.weight * strength
    if (s <= 1e-9) return []
    const where = outer + place(l.transform)
    if (l.kind === 'compound') return flat(p, l.inner ?? [], where, s)
    return [`${l.kind === 'title' ? l.clip.title?.text : p.assets[l.assetId!]?.name}@${n(l.sourceFrame)} ${n(s)}${where}`]
  })
}

/** Bottom first. */
export const pictureAt = (p: Project, frame: number) => flat(p, layersAt(p, frame), '', 1).join(' | ')

/** What is heard in the middle of each frame: file, place in it, speed and loudness. */
export function soundFrames(p: Project, frames = projectDuration(p)): string[] {
  const fps = fpsOf(p.settings.fps), sounds = soundsOf(p)
  return Array.from({ length: frames }, (_, f) => {
    const t = (f + 0.5) / fps
    // The same moment of a file twice, as in the short joins between two speeds, is one sound.
    const loud = new Map<string, number>()
    for (const s of sounds) if (s.from <= t && t < s.to) {
      const what = `${p.assets[s.assetId].name}@${n((s.source + (s.rate ?? 1) * (t - s.from)) * fps)}${s.eq ? ` ${s.eq}` : ''}`
      loud.set(what, (loud.get(what) ?? 0) + gainAt(s, t))
    }
    return [...loud].filter(([, g]) => g >= 1e-6).map(([what, g]) => `${what} ${n(g)}`).sort().join(' + ')
  })
}

export interface Film { picture: string[]; sound: string[] }
export function filmOf(p: Project): Film {
  const frames = projectDuration(p)
  return { picture: Array.from({ length: frames }, (_, f) => pictureAt(p, f)), sound: soundFrames(p, frames) }
}

/** The first frame from `from` up to `to` where two films differ, in words; null when they are the same. */
export function firstDifference(a: Film, b: Film, from = 0, to = Math.max(a.picture.length, b.picture.length), shift = 0): string | null {
  for (const what of ['picture', 'sound'] as const) for (let f = from; f < to; f++) {
    const x = a[what][f] ?? '', y = b[what][f + shift] ?? ''
    if (x !== y) return `${what} at frame ${f}: "${x}" became "${y}"`
  }
  return null
}
