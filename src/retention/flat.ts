/**
 * The timeline as the viewer gets it: a compound clip is replaced by the part of its clips that shows, each at its place
 * on the timeline. Without compounds this is placeAll().
 */
import { placeAll } from '../core/ops'
import type { Clip, Id, PlacedClip, Project } from '../core/types'

export interface Part extends PlacedClip {
  /** Which clip of placeAll() this came out of. */
  owner: number
  /** The compound clips around it, outermost first, with their places. Their keyframes act on it too. */
  over: { clip: Clip; at: number }[]
}

export function flatten(p: Project, placed: PlacedClip[] = placeAll(p)): Part[] {
  const out: Part[] = []
  placed.forEach((c, owner) => open(p, c, owner, [], new Set(), out))
  return out
}

function open(p: Project, placed: PlacedClip, owner: number, over: Part['over'], seen: Set<Id>, out: Part[]) {
  const { clip, at, lane } = placed
  const inside = clip.kind === 'compound' && clip.compoundId && !seen.has(clip.compoundId) ? p.compounds?.[clip.compoundId] : undefined
  if (!inside) { out.push({ ...placed, owner, over }); return }
  const deeper = new Set(seen).add(clip.compoundId!)
  for (const c of placeAll({ ...p, storyline: inside.storyline })) {
    const from = Math.max(c.at, clip.start), to = Math.min(c.at + c.clip.duration, clip.start + clip.duration)
    if (to <= from) continue
    const inner = c.clip
    // Keyframes and speed points count like `start`, so moving `start` is all a cut-off head needs.
    const shown: Clip = {
      ...inner, start: inner.start + from - c.at, duration: to - from,
      enabled: inner.enabled && clip.enabled && !(clip.use !== 'all' && inner.use !== 'all' && inner.use !== clip.use),
      use: clip.use === 'all' ? inner.use : clip.use,
      volumeDb: inner.volumeDb + clip.volumeDb,
      opacity: inner.opacity * clip.opacity,
    }
    open(p, { clip: shown, at: at + from - clip.start, lane: lane ? lane + c.lane / 1000 : c.lane, hostId: placed.hostId }, owner, [...over, { clip, at }], deeper, out)
  }
}
