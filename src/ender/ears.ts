/** Who is talking when. Worked out from measured loudness; the line between pause and speech comes from the recording itself. */
import type { AssetAnalysis, Peaks } from '../core/contracts'
import { valueAt } from '../core/animate'
import { projectDuration } from '../core/ops'
import { sourceFrame } from '../core/retime'
import { fpsOf } from '../core/time'
import type { Asset, Clip, Id, Project } from '../core/types'
import { flatten, type Part } from '../retention/flat'

/** Loudness in dB, `perSecond` values a second of the file. */
export interface Track { perSecond: number; db: Float32Array }

export interface Ear extends Track {
  /** Below this it is a pause. Null when this recording has no clear difference between quiet and loud. */
  threshold: number | null
  /** Share of the file that is under the threshold. */
  quiet: number
  /** Silent, or a hum that hardly changes: nothing anybody says is in it. */
  steady: boolean
}
export type Ears = Record<Id, Ear>
/** What the user said about a sound, over what Ender would guess. */
export type Choices = Record<Id, boolean>

/** From the fine peaks (100 a second) when there are some: they put word edges within a frame. */
export const trackOfPeaks = (p: Peaks): Track => ({ perSecond: p.perSecond, db: Float32Array.from(p.data, v => (v > 0 ? Math.max(-90, 20 * Math.log10(v)) : -90)) })
export const trackOfAnalysis = (a: AssetAnalysis): Track => ({ perSecond: a.perSecond, db: a.loudness })

export function ear(track: Track): Ear {
  const sorted = Float32Array.from(track.db).sort()
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? -90
  const floor = at(0.05), speech = at(0.92)
  // Under 12 dB between the room and the voice, a quiet word cannot be told from a pause: nothing is cut then.
  // Never closer than 14 dB under the voice: a recording with hardly any pause must not have its quiet words cut.
  const threshold = speech > -55 && speech - floor >= 12 ? Math.min(speech - 14, Math.max(speech - 36, floor + Math.max(4, 0.3 * (speech - floor)))) : null
  let under = 0
  if (threshold !== null) for (const v of track.db) if (v < threshold) under++
  return { ...track, threshold, quiet: under / Math.max(1, track.db.length), steady: speech <= -55 || speech - floor < 6 }
}

const MUSIC = /music|song|beat|bpm|soundtrack|score|instrumental/i
const EFFECT = /sfx|effect|ambien|background|foley|whoosh/i
const VOICE = /voice|narrat|speech|interview|dialog|talk|vo[_ -]/i

export type Role = 'voice' | 'music' | 'effect' | 'quiet'

/** What a sound is, from its name first and then from how it is shaped. */
export function roleOf(asset: Asset, hearing: Ear | undefined, choice?: boolean): Role {
  if (choice !== undefined) return choice ? 'voice' : 'music'
  if (VOICE.test(asset.name)) return 'voice'
  if (MUSIC.test(asset.name)) return 'music'
  if (EFFECT.test(asset.name)) return 'effect'
  // Not measured yet: treated as talking, so that nothing in it is ever cut.
  if (!hearing) return 'voice'
  // Sound that changes but has no clear pauses may be talking: it counts as talking all the way, so none of it is cut.
  if (hearing.threshold === null) return hearing.steady ? 'quiet' : 'voice'
  // Talking stops for breath all the time; music hardly ever does.
  return asset.kind === 'audio' && hearing.quiet < 0.04 ? 'music' : 'voice'
}

export const audible = (p: Project, c: Clip): Asset | undefined => {
  const asset = c.kind === 'media' && c.assetId ? p.assets[c.assetId] : undefined
  return asset?.hasAudio && c.enabled && c.use !== 'video' ? asset : undefined
}

export interface Talk {
  /** One entry a timeline frame. */
  talking: Uint8Array
  /** A spoken recording plays here, talking or not. */
  covered: Uint8Array
  /** A sound effect can be heard here. */
  effect: Uint8Array
}

/** Loudest value between two places in the file, in seconds. */
function loudest(t: Track, from: number, to: number): number {
  const a = Math.max(0, Math.floor(Math.min(from, to) * t.perSecond))
  const b = Math.min(t.db.length, Math.max(a + 1, Math.ceil(Math.max(from, to) * t.perSecond - 1e-6)))
  let top = -90
  for (let i = a; i < b; i++) if (t.db[i] > top) top = t.db[i]
  return top
}

/** The stretch of the file, in project frames, that a timeline frame of a clip plays. */
const played = (c: Clip, f: number): [number, number] => {
  const here = sourceFrame(c, f)
  if (!c.retime) return [here, here + 1]
  const next = sourceFrame(c, f + 1)
  return next >= here ? [here, Math.max(next, here + 0.01)] : [here, here + Math.max(1, here - next)]
}

export function listen(p: Project, ears: Ears, choices: Choices = {}, parts: Part[] = flatten(p)): Talk {
  const fps = fpsOf(p.settings.fps)
  const n = projectDuration(p)
  const talk: Talk = { talking: new Uint8Array(n), covered: new Uint8Array(n), effect: new Uint8Array(n) }
  for (const { clip, at } of parts) {
    const asset = audible(p, clip)
    if (!asset) continue
    const hearing = ears[asset.id]
    const role = roleOf(asset, hearing, choices[asset.id])
    if (role !== 'voice' && role !== 'effect') continue
    const end = Math.min(n, at + clip.duration)
    for (let f = at; f < end; f++) {
      if (!clip.keys?.volumeDb ? clip.volumeDb <= -60 : valueAt(clip, 'volumeDb', f - at) <= -60) continue
      const [a, b] = played(clip, f - at)
      const loud = !hearing || hearing.threshold === null || loudest(hearing, a / fps, b / fps) >= hearing.threshold
      if (role === 'effect') { if (loud) talk.effect[f] = 1; continue }
      talk.covered[f] = 1
      if (loud) talk.talking[f] = 1
    }
  }
  return talk
}

/** Which moments of which file can be heard being said: whole frames of the file, by asset. */
export function wordsPlayed(p: Project, ears: Ears, choices: Choices = {}): Map<Id, Set<number>> {
  const fps = fpsOf(p.settings.fps)
  const out = new Map<Id, Set<number>>()
  for (const { clip } of flatten(p)) {
    const asset = audible(p, clip)
    const hearing = asset && ears[asset.id]
    if (!asset || !hearing || roleOf(asset, hearing, choices[asset.id]) !== 'voice') continue
    const threshold = hearing.threshold ?? -90
    let set = out.get(asset.id)
    if (!set) out.set(asset.id, set = new Set())
    for (let f = 0; f < clip.duration; f++) {
      if (clip.volumeDb <= -60 && !clip.keys?.volumeDb) break
      const [a, b] = played(clip, f)
      for (let s = Math.floor(a + 1e-6); s < b - 1e-6; s++) if (loudest(hearing, s / fps, (s + 1) / fps) >= threshold) set.add(s)
    }
  }
  return out
}
