/** What is heard: which parts of which files, how loud, and the mix itself. Used by the player and the export. */
import { keyValue } from '../core/animate'
import { coefficients, filterBank } from '../core/eq'
import { speedParts } from '../core/retime'
import { toSeconds } from '../core/time'
import type { Clip, EqPreset, Id, Key, Project, StoryItem } from '../core/types'
import { dissolveSides } from './layers'
import { Along, Stretch } from './stretch'

/** How loud, over time. Times are seconds on the timeline. */
export interface Envelope {
  level: number
  /** Volume keyframes in dB, `at` in timeline seconds. With them `level` is not used. */
  keys?: Key[]
  /** Ramps as [start, length] in timeline seconds; length 0 for none. */
  fadeIn: [number, number]
  fadeOut: [number, number]
  /** Cross dissolves, as [start, length]; these follow an equal power curve. */
  crossIn: [number, number]
  crossOut: [number, number]
}
export interface Sound extends Envelope {
  /** One per use of a file, so each keeps its own decoder. */
  key: string
  assetId: Id
  /** Seconds on the timeline. */
  from: number
  to: number
  /** Seconds into the file at `from`. */
  source: number
  /** Seconds of file per second of timeline, below 0 backwards. Left out: 1. */
  rate?: number
  /** At another rate: stretched so that the pitch stays, or like a tape. */
  keepPitch?: boolean
  eq?: EqPreset[]
  /** Envelopes on top of its own: the compound clips it is in, and the joins between two speeds. */
  outer?: Envelope[]
}

const NONE: [number, number] = [0, 0]
/** Seconds two stretches of different speed overlap, so that the join does not click. */
const JOIN = 0.005

/** Volume in dB as a factor; -96 and less is silence. */
export const amplitude = (db: number) => (db <= -96 ? 0 : 10 ** (db / 20))

export const soundsOf = (p: Project): Sound[] => soundsIn(p, p.storyline, new Set())

const movedBy = (e: Envelope, by: number): Envelope => {
  const move = ([start, length]: [number, number]): [number, number] => (length ? [start + by, length] : NONE)
  return {
    level: e.level, fadeIn: move(e.fadeIn), fadeOut: move(e.fadeOut), crossIn: move(e.crossIn), crossOut: move(e.crossOut),
    ...(e.keys && { keys: e.keys.map(k => ({ ...k, at: k.at + by })) }),
  }
}

/** The sounds of a storyline, on its own time. `seen` keeps a compound from holding itself. */
function soundsIn(p: Project, storyline: StoryItem[], seen: Set<Id>): Sound[] {
  const out: Sound[] = []
  const secs = (frames: number) => toSeconds(frames, p.settings.fps)
  const add = (clip: Clip, at: number, head = 0, tail = 0, incoming = 0, outgoing = 0) => {
    const keys = clip.keys?.volumeDb
    if (!clip.enabled || clip.use === 'video' || (keys ? keys.every(k => k.value <= -96) : clip.volumeDb <= -96)) return
    // A dissolve cannot reach before the start of the file.
    const early = Math.min(head, clip.start)
    const volume: Envelope = {
      level: keys ? 1 : amplitude(clip.volumeDb),
      ...(keys && { keys: keys.map(k => ({ ...k, at: secs(at + k.at - clip.start) })) }),
      fadeIn: incoming || !clip.fadeIn ? NONE : [secs(at), secs(clip.fadeIn)],
      fadeOut: outgoing || !clip.fadeOut ? NONE : [secs(at + clip.duration - clip.fadeOut), secs(clip.fadeOut)],
      crossIn: incoming ? [secs(at - head), secs(incoming)] : NONE,
      crossOut: outgoing ? [secs(at + clip.duration + tail - outgoing), secs(outgoing)] : NONE,
    }
    const eq = clip.eq ? [clip.eq] : []

    if (clip.kind === 'compound') {
      const inside = clip.compoundId ? p.compounds?.[clip.compoundId] : undefined
      if (!inside || seen.has(inside.id)) return
      // What the compound shows of its own time, and how far that is from this timeline's.
      const first = secs(clip.start - early), last = secs(clip.start + clip.duration + tail), by = secs(at - clip.start)
      for (const s of soundsIn(p, inside.storyline, new Set([...seen, inside.id]))) {
        const from = Math.max(s.from, first), to = Math.min(s.to, last)
        if (to <= from) continue
        const chain = [...(s.eq ?? []), ...eq]
        out.push({
          ...s, ...movedBy(s, by), key: `${clip.id}/${s.key}`, from: from + by, to: to + by,
          source: s.source + (s.rate ?? 1) * (from - s.from),
          ...(chain.length && { eq: chain }),
          outer: [...(s.outer ?? []).map(e => movedBy(e, by)), volume],
        })
      }
      return
    }

    const asset = clip.assetId ? p.assets[clip.assetId] : undefined
    if (!asset?.hasAudio) return
    const parts = speedParts(clip, early, tail).map(s => ({ from: secs(at + s.from), to: secs(at + s.to), source: secs(s.source), rate: s.rate }))
    const joins = parts.slice(1).map((s, i) => Math.min(JOIN, s.to - s.from, parts[i].to - parts[i].from))
    parts.forEach((s, i) => {
      // A held frame is silent.
      if (Math.abs(s.rate) < 1e-9) return
      const before = joins[i - 1] ?? 0, after = joins[i] ?? 0
      const from = s.from - before / 2
      out.push({
        key: parts.length > 1 ? `${clip.id}:${i}` : clip.id, assetId: asset.id,
        from, to: s.to + after / 2, source: s.source - (s.rate * before) / 2,
        ...(Math.abs(s.rate - 1) > 1e-9 && { rate: s.rate, keepPitch: clip.retime!.keepPitch }),
        ...volume,
        ...(eq.length && { eq }),
        ...((before || after) && { outer: [{
          level: 1, fadeIn: before ? [from, before] : NONE, fadeOut: after ? [s.to - after / 2, after] : NONE, crossIn: NONE, crossOut: NONE,
        } as Envelope] }),
      })
    })
  }
  let at = 0
  storyline.forEach((item, i) => {
    const incoming = storyline[i - 1]?.transition?.duration ?? 0
    const outgoing = item.transition?.duration ?? 0
    add(item, at, dissolveSides(incoming).before, dissolveSides(outgoing).after, incoming, outgoing)
    for (const c of item.connected) add(c, at + c.offset)
    at += item.duration
  })
  return out
}

const ramp = (t: number, [start, length]: [number, number]) => Math.max(0, Math.min(1, (t - start) / length))

function envelopeAt(e: Envelope, t: number): number {
  let g = e.keys ? amplitude(keyValue(e.keys, t)) : e.level
  if (e.fadeIn[1]) g *= ramp(t, e.fadeIn)
  if (e.fadeOut[1]) g *= 1 - ramp(t, e.fadeOut)
  if (e.crossIn[1]) g *= Math.sin((ramp(t, e.crossIn) * Math.PI) / 2)
  if (e.crossOut[1]) g *= Math.cos((ramp(t, e.crossOut) * Math.PI) / 2)
  return g
}

export function gainAt(s: Sound, t: number): number {
  let g = envelopeAt(s, t)
  for (const e of s.outer ?? []) g *= envelopeAt(e, t)
  return g
}

/** Only the keyframes that matter between two moments, so that reading one is quick however many there are. */
function between<T extends Envelope>(e: T, from: number, to: number): T {
  if (!e.keys) return e
  let a = 0, b = e.keys.length - 1
  while (a < b && e.keys[a + 1].at <= from) a++
  while (b > a && e.keys[b - 1].at > to) b--
  return { ...e, keys: e.keys.slice(a, b + 1) }
}

/** Cubic through four neighbours; exact when the position is a whole sample. */
export function hermite(a: number, b: number, c: number, d: number, t: number) {
  const c1 = (c - a) / 2, c2 = a - (5 * b) / 2 + 2 * c - d / 2, c3 = (d - a) / 2 + (3 * (b - c)) / 2
  return ((c3 * t + c2) * t + c1) * t + b
}

export type Stereo = [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]
/** Fill `into` with the file's sound from `seconds` on, at `rate` samples a second. */
export interface SoundReader { read(seconds: number, rate: number, into: Stereo): Promise<void>; dispose(): void }

/** Leaves sound alone up to -3 dB and bends what is louder, so a mix that is too loud never clips. It stops at -2.3 dB: AAC adds a good 2 dB to a flattened peak. */
export function limit(x: number): number {
  const a = Math.abs(x)
  if (a <= 0.7) return x
  return Math.sign(x) * (0.7 + 0.07 * Math.tanh((a - 0.7) / 0.07))
}

/** What one sound remembers from block to block: its place in a stretched file, and what its filters still ring with. */
interface Playing { next: number; along?: Along; stretch?: Stretch; filter?: (block: Stereo) => void }
const playing = new WeakMap<Sound, WeakMap<SoundReader, Playing>>()

/** The sound at its speed and through its EQ, from timeline sample `first` on; its volume is not applied here. */
async function signal(s: Sound, file: SoundReader, first: number, rate: number, into: Stereo) {
  let readers = playing.get(s)
  if (!readers) playing.set(s, (readers = new WeakMap()))
  let now = readers.get(file)
  if (now?.next !== first) readers.set(file, (now = { next: first }))
  now.next = first + into[0].length
  const speed = s.rate ?? 1
  /** Seconds into this sound. */
  const t = first / rate - s.from
  if (speed === 1) await file.read(s.source + t, rate, into)
  else {
    const along = (now.along ??= new Along(file, s.source, Math.sign(speed), rate))
    const k = Math.abs(speed)
    if (s.keepPitch) await (now.stretch ??= new Stretch(along, k, rate)).read(first - Math.round(s.from * rate), into)
    else {
      const start = t * rate * k
      const low = Math.floor(start) - 1
      const data = await along.get(low, Math.floor(start + (into[0].length - 1) * k) + 3)
      for (const [c, x] of data.entries()) for (let n = 0; n < into[c].length; n++) {
        const at = start + n * k - low
        const i = Math.floor(at)
        into[c][n] = hermite(x[i - 1] ?? 0, x[i], x[i + 1], x[i + 2], at - i)
      }
    }
  }
  if (s.eq) (now.filter ??= filterBank(s.eq.flatMap(e => coefficients(e, rate))))(into)
}

/** Mix `length` samples of the timeline starting at sample number `start`. */
export async function mix(sounds: Sound[], reader: (s: Sound) => Promise<SoundReader | null>, start: number, length: number, rate: number): Promise<Stereo> {
  const out: Stereo = [new Float32Array(length), new Float32Array(length)]
  await Promise.all(sounds.map(async s => {
    const first = Math.max(start, Math.round(s.from * rate))
    const last = Math.min(start + length, Math.round(s.to * rate))
    if (last <= first) return
    const file = await reader(s)
    if (!file) return
    const part: Stereo = [new Float32Array(last - first), new Float32Array(last - first)]
    await signal(s, file, first, rate, part)
    const [a, b] = [first / rate, last / rate]
    const near = { ...between(s, a, b), outer: s.outer?.map(e => between(e, a, b)) }
    for (let i = 0; i < part[0].length; i++) {
      const g = gainAt(near, (first + i) / rate)
      out[0][first - start + i] += part[0][i] * g
      out[1][first - start + i] += part[1][i] * g
    }
  }))
  for (const channel of out) for (let i = 0; i < channel.length; i++) channel[i] = limit(channel[i])
  return out
}
