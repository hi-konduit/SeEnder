/** Speed: from a clip's own time to frames of its file. Changing the speed is in craft.ts. */
import { fpsOf } from './time'
import type { Asset, Clip, Project, Rational, Retime } from './types'

/** Frames of source an asset has; Infinity for images. */
export function assetFrames(asset: Asset, fps: Rational): number {
  return asset.kind === 'image' ? Infinity : Math.max(1, Math.floor(asset.seconds * fpsOf(fps) + 1e-6))
}

/** Frames of its own time a clip can use: start + duration never goes past this. Infinity for stills, titles and lost files. */
export function localFrames(p: Project, c: Clip): number {
  if (c.kind === 'compound') {
    const inside = c.compoundId ? p.compounds?.[c.compoundId] : undefined
    return inside ? Math.max(1, inside.storyline.reduce((n, i) => n + i.duration, 0)) : Infinity
  }
  const asset = c.kind === 'media' && c.assetId ? p.assets[c.assetId] : undefined
  if (!asset || asset.kind === 'image') return Infinity
  return c.retime ? Math.max(1, Math.floor(c.retime.points.at(-1)!.at + 1e-6)) : assetFrames(asset, p.settings.fps)
}

/** Exact place in the file, in frames, at a moment of the clip's own time. Outside the points the ends hold. */
export function sourceTime(retime: Retime | undefined, at: number): number {
  if (!retime) return at
  const { points } = retime
  if (at <= points[0].at) return points[0].source
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    if (at <= b.at) return a.source + ((b.source - a.source) * (at - a.at)) / (b.at - a.at)
  }
  return points.at(-1)!.source
}

/** Frame of the file to show `frame` frames into the clip. May be a fraction. */
export function sourceFrame(c: Clip, frame: number): number {
  const at = c.start + frame
  if (!c.retime) return at
  const from = sourceTime(c.retime, at), to = sourceTime(c.retime, at + 1)
  // Backwards, a timeline frame covers the source just before its start, so the picture is the far end of that stretch.
  return Math.max(0, to < from ? to : from)
}

/** One stretch of steady speed. Frames count from the clip's first frame on the timeline; `source` is where it starts in the file. */
export interface SpeedPart { from: number; to: number; source: number; rate: number }

/** The clip's stretches in order, together covering [-before, duration + after). rate 1 is normal, below 0 backwards, 0 a held frame. */
export function speedParts(c: Clip, before = 0, after = 0): SpeedPart[] {
  const first = c.start - before, last = c.start + c.duration + after
  const cuts = [first, ...(c.retime?.points ?? []).map(k => k.at).filter(at => at > first && at < last), last]
  const parts: SpeedPart[] = []
  for (let i = 1; i < cuts.length; i++) {
    const from = cuts[i - 1], to = cuts[i]
    const source = sourceTime(c.retime, from)
    const rate = (sourceTime(c.retime, to) - source) / (to - from)
    const same = parts.at(-1)
    if (same && Math.abs(same.rate - rate) < 1e-9) same.to = to - c.start
    else parts.push({ from: from - c.start, to: to - c.start, source, rate })
  }
  return parts
}
