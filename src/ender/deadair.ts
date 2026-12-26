/** Dead air: finding the pauses in the talking and cutting them out, with everything else staying on its moment. */
import { connectClip, placeAll, blade, newId, projectDuration, refit, withStory } from '../core/ops'
import { shiftKeys } from '../core/animate'
import { fpsOf } from '../core/time'
import type { Clip, ConnectedClip, Id, Project, StoryItem } from '../core/types'
import { audible, listen, roleOf, type Choices, type Ears } from './ears'

export interface DeadAirSettings {
  /** Seconds. Shorter pauses stay. */
  shortestPause: number
  /** Seconds of quiet left before and after the words. */
  breath: number
}
export const DEAD_AIR: DeadAirSettings = { shortestPause: 0.5, breath: 0.15 }

export interface Span { from: number; to: number }

/** A longer stretch with no voice at all is a part of the film without talking, not a pause. */
const LONGEST_BETWEEN = 4
/** A cut this close to an existing one moves onto it, so that no flash of a few frames is left. */
const SNAP = 8

export function findDeadAir(p: Project, ears: Ears, settings: DeadAirSettings = DEAD_AIR, choices: Choices = {}): Span[] {
  const fps = fpsOf(p.settings.fps)
  const { talking, covered, effect } = listen(p, ears, choices)
  const n = talking.length
  const first = talking.indexOf(1), last = talking.lastIndexOf(1)
  if (first < 0) return []
  const quiet = new Uint8Array(n)
  for (let f = 0; f < n; f++) quiet[f] = !talking[f] && !effect[f] && (covered[f] || (f > first && f < last)) ? 1 : 0
  for (let a = 0; a < n;) {
    if (covered[a]) { a++; continue }
    let b = a
    while (b < n && !covered[b]) b++
    if (b - a > LONGEST_BETWEEN * fps) quiet.fill(0, a, b)
    a = b
  }

  const breath = Math.max(2, Math.round(settings.breath * fps))
  const shortest = Math.max(1, Math.round(settings.shortestPause * fps))
  const cuts = new Set<number>()
  let at = 0
  for (const i of p.storyline) { cuts.add(at); at += i.duration }
  cuts.add(at)
  const titles = placeAll(p).filter(c => c.clip.kind === 'title' && c.clip.enabled)

  const out: Span[] = []
  for (let a = 0; a < n;) {
    if (!quiet[a]) { a++; continue }
    let b = a
    while (b < n && quiet[b]) b++
    if (b - a >= shortest) {
      let from = a === 0 ? 0 : a + breath, to = b === n ? n : b - breath
      for (const q of cuts) {
        if (Math.abs(q - from) < SNAP && q >= a + 2 && q < to) from = q
        if (Math.abs(q - to) < SNAP && q <= b - 2 && q > from) to = q
      }
      // A title shown only during the pause stays readable.
      for (const t of titles) {
        const start = t.at, end = t.at + t.clip.duration
        const keep = Math.min(t.clip.duration, Math.round(fps))
        const left = t.clip.duration - Math.max(0, Math.min(to, end) - Math.max(from, start))
        if (left >= keep) continue
        if (start - from >= to - end) to = Math.max(from, Math.min(to, start))
        else from = Math.min(to, Math.max(from, end))
      }
      if (to - from >= 4) out.push({ from, to })
    }
    a = b
  }
  return out
}

/**
 * Take a stretch of time out of the whole film. The storyline closes up. Talking and pictures lose that stretch together,
 * so words stay in sync. Music and titles are not chopped: they only get shorter, and their keyframes stay on their moment.
 */
export function removeRange(p: Project, from: number, to: number, isBed: (c: Clip) => boolean): Project {
  from = Math.max(0, Math.round(from))
  to = Math.min(projectDuration(p), Math.round(to))
  const length = to - from
  if (length <= 0) return p
  const hung = placeAll(p).filter(c => c.lane !== 0)

  let q = withStory(p, p.storyline.map(i => ({ ...i, connected: [] })))
  q = blade(blade(q, from), to)
  const items: StoryItem[] = []
  let at = 0
  for (const i of q.storyline) {
    if (!(at >= from && at + i.duration <= to)) items.push(i)
    at += i.duration
  }
  q = withStory(q, items)

  const moved: { clip: Clip; at: number; lane: number }[] = []
  for (const { clip, at: a, lane } of hung) {
    const b = a + clip.duration
    const keep = (c: Clip, when: number) => moved.push({ clip: c, at: when, lane })
    if (b <= from) keep(clip, a)
    else if (a >= to) keep(clip, a - length)
    else if (clip.kind === 'title' || isBed(clip)) {
      const duration = clip.duration - (Math.min(b, to) - Math.max(a, from))
      if (duration < 1) continue
      const start = a < from ? a : from
      // Keyframes after the cut come earlier by what was cut, to stay on the same moment of the talking.
      const keys = clip.keys && Object.fromEntries(Object.entries(clip.keys).map(([prop, list]) => {
        const moved = list.map(k => {
          const when = a + k.at - clip.start
          const now = when >= to ? when - length : Math.min(when, from)
          return { ...k, at: clip.start + now - start }
        })
        return [prop, moved.filter((k, i) => k.at !== moved[i + 1]?.at)]
      }))
      keep({ ...clip, duration, fadeIn: Math.min(clip.fadeIn, duration), fadeOut: Math.min(clip.fadeOut, duration), ...(keys && { keys }) }, start)
    } else {
      if (a < from) keep({ ...clip, duration: from - a, fadeOut: 0 }, a)
      if (b > to) {
        const skip = to - a
        const later = clip.kind === 'media' || clip.kind === 'compound' ? { ...clip, start: clip.start + skip } : shiftKeys(clip, -skip)
        keep({ ...later, id: a < from ? newId() : clip.id, duration: b - to, fadeIn: 0 }, from)
      }
    }
  }
  moved.sort((x, y) => Math.abs(x.lane) - Math.abs(y.lane) || x.at - y.at)
  for (const m of moved) q = connectClip(q, m.clip as ConnectedClip, m.at, m.lane)
  for (const i of q.storyline) if (i.transition) q = refit(q, i.id, i.transition.duration)
  const markers = p.markers.map(m => ({ ...m, frame: m.frame >= to ? m.frame - length : Math.min(m.frame, from) }))
  return { ...q, markers: markers.filter((m, i) => m.frame !== markers[i + 1]?.frame) }
}

/** Sound that runs on under a cut: music and effects. */
export const beds = (p: Project, ears: Ears, choices: Choices = {}) => (c: Clip): boolean => {
  const asset = audible(p, c)
  if (!asset) return false
  const soundAlone = c.use === 'audio' || asset.kind === 'audio'
  const role = roleOf(asset, ears[asset.id as Id], choices[asset.id])
  return soundAlone && (role === 'music' || role === 'quiet')
}

/** Cut the given stretches, last first so that the earlier ones do not move. */
export function cutSpans(p: Project, spans: Span[], ears: Ears, choices: Choices = {}): Project {
  const bed = beds(p, ears, choices)
  return [...spans].sort((a, b) => b.from - a.from).reduce((q, s) => removeRange(q, s.from, s.to, bed), p)
}
