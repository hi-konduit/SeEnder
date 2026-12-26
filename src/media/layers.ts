/** What is on screen at a frame. Pure, so that the viewer and the export cannot disagree. */
import type { Clip, Id, Project, Transform } from '../core/types'

export interface Layer {
  clip: Clip
  kind: 'video' | 'image' | 'title'
  assetId?: Id
  /** Frame of the source, counted in project frames. */
  sourceFrame: number
  /** The clip's opacity with its fades. */
  opacity: number
  /** Share of a cross dissolve, 1 outside one. */
  weight: number
  /** Layers with the same group are added together before they go over what is below: the two sides of a dissolve. */
  group?: Id
  transform: Transform
}

/** A dissolve of this many frames starts `before` frames ahead of the cut and ends `after` frames behind it. */
export const dissolveSides = (duration: number) => ({ before: Math.floor(duration / 2), after: Math.ceil(duration / 2) })

const fade = (frame: number, length: number) => (length > 0 ? Math.max(0, Math.min(1, frame / length)) : 1)

function layer(p: Project, clip: Clip, at: number, frame: number, fades: { in: boolean; out: boolean }): Layer | null {
  if (!clip.enabled || clip.kind === 'gap' || clip.use === 'audio') return null
  let kind: Layer['kind'] = 'title'
  if (clip.kind === 'media') {
    const asset = clip.assetId ? p.assets[clip.assetId] : undefined
    // An asset the project does not know is drawn as offline media.
    if (asset && !asset.hasVideo) return null
    kind = asset?.kind === 'image' ? 'image' : 'video'
  }
  const local = frame - at
  const opacity = clip.opacity
    * (fades.in ? fade(local, clip.fadeIn) : 1)
    * (fades.out ? fade(clip.duration - 1 - local, clip.fadeOut) : 1)
  return { clip, kind, assetId: clip.assetId, sourceFrame: kind === 'video' ? clip.start + local : 0, opacity, weight: 1, transform: clip.transform }
}

/** Bottom first: the lanes below the storyline, the storyline, the lanes above. */
export function layersAt(p: Project, frame: number): Layer[] {
  const found: { lane: number; layer: Layer }[] = []
  let at = 0
  for (let i = 0; i < p.storyline.length; i++) {
    const item = p.storyline[i]
    const end = at + item.duration
    const incoming = p.storyline[i - 1]?.transition
    const outgoing = item.transition
    const head = incoming ? dissolveSides(incoming.duration) : null
    const tail = outgoing ? dissolveSides(outgoing.duration) : null
    const from = at - (head?.before ?? 0)
    const to = end + (tail?.after ?? 0)
    if (frame >= from && frame < to) {
      // A dissolve replaces the fade on its side of the clip.
      const l = layer(p, item, at, frame, { in: !head, out: !tail })
      if (l) {
        if (head && frame < at + head.after) {
          l.weight = (frame - from + 0.5) / incoming!.duration
          l.group = p.storyline[i - 1].id
        } else if (tail && frame >= end - tail.before) {
          l.weight = 1 - (frame - (end - tail.before) + 0.5) / outgoing!.duration
          l.group = item.id
        }
        found.push({ lane: 0, layer: l })
      }
    }
    for (const c of item.connected) {
      const start = at + c.offset
      if (frame < start || frame >= start + c.duration) continue
      const l = layer(p, c, start, frame, { in: true, out: true })
      if (l) found.push({ lane: c.lane, layer: l })
    }
    at = end
  }
  return found.sort((a, b) => a.lane - b.lane).map(f => f.layer)
}
