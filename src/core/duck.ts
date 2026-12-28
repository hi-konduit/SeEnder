/** Ducking: music goes down while someone speaks. The result is plain volume keyframes, so every export has it. */
import { valueAt } from './animate'
import type { AssetAnalysis } from './contracts'
import { setKeys } from './craft'
import { findPlaced } from './ops'
import { speedParts } from './retime'
import { fpsOf } from './time'
import type { Clip, Id, Project, StoryItem } from './types'

/** Music sits 11 dB lower under a voice. */
export const DUCK_DB = -11

/** Seconds: pauses shorter than this are part of the talking, and sounds shorter than that are not talking. */
const PAUSE = 0.6, BLIP = 0.15
/** Seconds the music takes down before a word, and back up after it. */
const DOWN = 0.15, UP = 0.5
/** Quieter than this is never talking, dBFS. */
const FLOOR = -50

type Span = { from: number; to: number }

const joined = (spans: Span[], gap: number) => spans.sort((a, b) => a.from - b.from).reduce<Span[]>((out, s) => {
  const last = out.at(-1)
  if (last && s.from - last.to <= gap) last.to = Math.max(last.to, s.to)
  else out.push({ ...s })
  return out
}, [])

/**
 * Seconds of a storyline's own time where one of its clips is heard. A part of a file counts when it is within 25 dB of
 * that file's loud parts (and above FLOOR). `gain` is the volume of what holds this storyline, in dB at a frame of it. Long music does not count; the rule for that: a sound file on a lane below
 * the storyline, longer than 20 s, quiet for less than 5% of it.
 */
function heard(p: Project, storyline: StoryItem[], skip: (c: Clip) => boolean, analysis: (assetId: Id) => AssetAnalysis | undefined, gain: (frame: number) => number, seen: Set<Id>): Span[] {
  const fps = fpsOf(p.settings.fps)
  const out: Span[] = []
  const look = (c: Clip, at: number, lane: number) => {
    if (!c.enabled || c.use === 'video' || skip(c)) return
    const volume = (frame: number) => valueAt(c, 'volumeDb', frame) + gain(at + frame)
    if (c.kind === 'compound') {
      const inside = c.compoundId ? p.compounds?.[c.compoundId] : undefined
      if (!inside || seen.has(inside.id)) return
      const spans = heard(p, inside.storyline, skip, analysis, frame => volume(frame - c.start), new Set([...seen, inside.id]))
      for (const s of spans) {
        const from = Math.max(s.from, c.start / fps), to = Math.min(s.to, (c.start + c.duration) / fps)
        if (to > from) out.push({ from: from + (at - c.start) / fps, to: to + (at - c.start) / fps })
      }
      return
    }
    const asset = c.assetId ? p.assets[c.assetId] : undefined
    const a = asset?.hasAudio ? analysis(asset.id) : undefined
    if (!asset || !a?.loudness.length) return
    const loud = Float32Array.from(a.loudness).sort()[Math.floor(a.loudness.length * 0.95)]
    const threshold = Math.max(FLOOR, loud - 25)
    const found: Span[] = []
    let all = 0, quiet = 0
    for (const part of speedParts(c)) {
      if (!part.rate) continue
      const start = part.source / fps, end = start + (part.rate * (part.to - part.from)) / fps
      const low = Math.min(start, end), high = Math.max(start, end)
      for (let k = Math.max(0, Math.floor(low * a.perSecond + 1e-6)); k < Math.min(a.loudness.length, high * a.perSecond - 1e-6); k++) {
        all++
        if (a.loudness[k] <= threshold) { quiet++; continue }
        // Where this piece of the file is on the timeline; backwards its ends swap.
        const [x, y] = [Math.max(low, k / a.perSecond), Math.min(high, (k + 1) / a.perSecond)]
          .map(s => (at + part.from) / fps + (s - start) / part.rate).sort((m, n) => m - n)
        if (a.loudness[k] + volume(((x + y) / 2) * fps - at) > FLOOR) found.push({ from: x, to: y })
      }
    }
    if (asset.kind === 'audio' && lane < 0 && c.duration / fps > 20 && quiet < all * 0.05) return
    out.push(...found)
  }
  let at = 0
  for (const item of storyline) {
    look(item, at, 0)
    for (const c of item.connected) look(c, at + c.offset, c.lane)
    at += item.duration
  }
  return out
}

/** Timeline frames where the other enabled clips have speech or other foreground sound. */
export function voiceSpans(p: Project, exceptId: Id, analysis: (assetId: Id) => AssetAnalysis | undefined): { from: number; to: number }[] {
  const fps = fpsOf(p.settings.fps)
  // Another piece of the same file is more of the same music, not a voice over it.
  const own = findPlaced(p, exceptId)?.clip.assetId
  const skip = (c: Clip) => c.id === exceptId || (own !== undefined && c.assetId === own)
  return joined(heard(p, p.storyline, skip, analysis, () => 0, new Set()), PAUSE - 1e-6)
    .filter(s => s.to - s.from >= BLIP)
    .map(s => ({ from: Math.floor(s.from * fps + 1e-6), to: Math.ceil(s.to * fps - 1e-6) }))
}

/**
 * Volume keyframes on clip `id`: down by `db` during the spans, with short ramps. "Down" is counted from the clip's
 * plain volume and replaces the volume keyframes it had, so doing it again changes nothing.
 */
export function duck(p: Project, id: Id, spans: { from: number; to: number }[], db = DUCK_DB): Project {
  const placed = findPlaced(p, id)
  const c = placed?.clip
  if (!placed || !c || c.volumeDb <= -96) return p
  const fps = fpsOf(p.settings.fps)
  const down = Math.max(1, Math.round(DOWN * fps)), up = Math.max(1, Math.round(UP * fps))
  const near = spans.map(s => ({ from: s.from - placed.at, to: s.to - placed.at }))
    .filter(s => s.to > s.from && s.to + up > 0 && s.from - down < c.duration)
  // Too close to come up in between: stay down.
  const low = joined(near, down + up)
  if (!low.length) return p
  // A file has nothing before its start: a ramp that would begin there begins at the start, part of the way down.
  const rampDown = (from: number) => {
    const frame = Math.max(from - down, -c.start)
    return frame < from ? [{ frame, value: c.volumeDb + (db * (frame - from + down)) / down }] : []
  }
  const q = setKeys(p, id, 'volumeDb', low.flatMap(s => [
    ...rampDown(s.from), { frame: Math.max(s.from, -c.start), value: c.volumeDb + db },
    { frame: s.to, value: c.volumeDb + db }, { frame: s.to + up, value: c.volumeDb },
  ]))
  return JSON.stringify(findPlaced(q, id)!.clip.keys?.volumeDb) === JSON.stringify(c.keys?.volumeDb) ? p : q
}
