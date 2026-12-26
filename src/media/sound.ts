/** What is heard: which parts of which files, how loud, and the mix itself. Used by the player and the export. */
import { toSeconds } from '../core/time'
import type { Clip, Id, Project } from '../core/types'
import { dissolveSides } from './layers'

export interface Sound {
  /** One per use of a file, so each keeps its own decoder. */
  key: string
  assetId: Id
  /** Seconds on the timeline. */
  from: number
  to: number
  /** Seconds into the file at `from`. */
  source: number
  level: number
  /** Ramps as [start, length] in timeline seconds; length 0 for none. */
  fadeIn: [number, number]
  fadeOut: [number, number]
  /** Cross dissolves, as [start, length]; these follow an equal power curve. */
  crossIn: [number, number]
  crossOut: [number, number]
}

const NONE: [number, number] = [0, 0]

export function soundsOf(p: Project): Sound[] {
  const out: Sound[] = []
  const secs = (frames: number) => toSeconds(frames, p.settings.fps)
  const add = (clip: Clip, at: number, head = 0, tail = 0, incoming = 0, outgoing = 0) => {
    const asset = clip.assetId ? p.assets[clip.assetId] : undefined
    if (!clip.enabled || clip.use === 'video' || !asset?.hasAudio || clip.volumeDb <= -96) return
    // A dissolve cannot reach before the start of the file.
    const early = Math.min(head, clip.start)
    out.push({
      key: clip.id, assetId: asset.id,
      from: secs(at - early), to: secs(at + clip.duration + tail), source: secs(clip.start - early),
      level: 10 ** (clip.volumeDb / 20),
      fadeIn: incoming ? NONE : [secs(at), secs(clip.fadeIn)],
      fadeOut: outgoing ? NONE : [secs(at + clip.duration - clip.fadeOut), secs(clip.fadeOut)],
      crossIn: incoming ? [secs(at - head), secs(incoming)] : NONE,
      crossOut: outgoing ? [secs(at + clip.duration + tail - outgoing), secs(outgoing)] : NONE,
    })
  }
  let at = 0
  p.storyline.forEach((item, i) => {
    const incoming = p.storyline[i - 1]?.transition?.duration ?? 0
    const outgoing = item.transition?.duration ?? 0
    add(item, at, dissolveSides(incoming).before, dissolveSides(outgoing).after, incoming, outgoing)
    for (const c of item.connected) add(c, at + c.offset)
    at += item.duration
  })
  return out
}

const ramp = (t: number, [start, length]: [number, number]) => Math.max(0, Math.min(1, (t - start) / length))

export function gainAt(s: Sound, t: number): number {
  let g = s.level
  if (s.fadeIn[1]) g *= ramp(t, s.fadeIn)
  if (s.fadeOut[1]) g *= 1 - ramp(t, s.fadeOut)
  if (s.crossIn[1]) g *= Math.sin((ramp(t, s.crossIn) * Math.PI) / 2)
  if (s.crossOut[1]) g *= Math.cos((ramp(t, s.crossOut) * Math.PI) / 2)
  return g
}

export type Stereo = [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]
/** Fill `into` with the file's sound from `seconds` on, at `rate` samples a second. */
export interface SoundReader { read(seconds: number, rate: number, into: Stereo): Promise<void>; dispose(): void }

/** Leaves sound alone up to -3 dB and bends what is louder, so a mix that is too loud never clips. */
export function limit(x: number): number {
  const a = Math.abs(x)
  if (a <= 0.7) return x
  return Math.sign(x) * (0.7 + 0.19 * Math.tanh((a - 0.7) / 0.19))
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
    await file.read(s.source + (first / rate - s.from), rate, part)
    for (let i = 0; i < part[0].length; i++) {
      const g = gainAt(s, (first + i) / rate)
      out[0][first - start + i] += part[0][i] * g
      out[1][first - start + i] += part[1][i] * g
    }
  }))
  for (const channel of out) for (let i = 0; i < channel.length; i++) channel[i] = limit(channel[i])
  return out
}
