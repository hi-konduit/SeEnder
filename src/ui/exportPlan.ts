/** What the export window offers: sizes, quality, how big the file will be and how long it still takes. No React, no store. */
import { projectDuration } from '../core/ops'
import { fpsOf } from '../core/time'
import type { Project, Rational } from '../core/types'

export type Quality = 'high' | 'medium' | 'low' | 'fit'
export const QUALITY_LABEL: Record<Quality, string> = { high: 'High', medium: 'Medium', low: 'Low', fit: 'Under 10 MB' }
/** For a 1080p film with 30 frames a second. */
const RATES = {
  high: { videoBitrate: 12_000_000, audioBitrate: 256_000 },
  medium: { videoBitrate: 6_000_000, audioBitrate: 160_000 },
  low: { videoBitrate: 3_000_000, audioBitrate: 128_000 },
}
export const FIT_BYTES = 10_000_000
/** Encoders miss their target a little, and the file itself needs some room. */
const FIT_USED = 0.92
/** Below this the picture falls apart, whatever its size. */
const FIT_LEAST = 200_000

export interface Size { width: number; height: number; label: string }
export interface Rates { videoBitrate: number; audioBitrate: number }

const even = (n: number) => Math.max(2, 2 * Math.round(n / 2))

/** The project's own size first, then its own shape in the usual sizes, then the usual shapes, which get black bars. */
export function exportSizes(p: Project): Size[] {
  const { width: w, height: h } = p.settings
  const short = Math.min(w, h)
  const same = [2160, 1080, 720, 480].map(side => {
    const width = even((w * side) / short), height = even((h * side) / short)
    return { width, height, label: `${width} × ${height}${side > short ? ' (enlarged)' : ''}` }
  })
  const bars = [[1920, 1080], [1080, 1920]].filter(([x, y]) => Math.abs(x / y - w / h) > 0.01)
    .map(([width, height]) => ({ width, height, label: `${width} × ${height} (black bars)` }))
  const all = [{ width: w, height: h, label: `${w} × ${h} (project)` }, ...same, ...bars]
  return all.filter((s, i) => all.findIndex(o => o.width === s.width && o.height === s.height) === i)
}

/** Bits a second. More pixels and more frames need more, but not in proportion: neighbours look alike. Null when `fit` cannot be done. */
export function ratesFor(quality: Quality, size: { width: number; height: number }, fps: Rational, frames: number): Rates | null {
  const scale = ((size.width * size.height) / (1920 * 1080)) ** 0.75 * Math.max(1, fpsOf(fps) / 30) ** 0.5
  const at = (q: Exclude<Quality, 'fit'>): Rates => ({ videoBitrate: Math.round(RATES[q].videoBitrate * scale), audioBitrate: RATES[q].audioBitrate })
  if (quality !== 'fit') return at(quality)
  const total = (FIT_BYTES * 8 * FIT_USED) / (frames / fpsOf(fps))
  const audioBitrate = total > 1_500_000 ? 128_000 : 96_000
  if (total - audioBitrate < FIT_LEAST) return null
  return { audioBitrate, videoBitrate: Math.round(Math.min(total - audioBitrate, at('high').videoBitrate)) }
}

/** The longest film that `fit` can take, in seconds. */
export const fitSeconds = () => Math.floor((FIT_BYTES * 8 * FIT_USED) / (FIT_LEAST + 96_000))

/** The most bytes the film should take. A quiet picture needs less. */
export const expectedBytes = (r: Rates, fps: Rational, frames: number) => ((r.videoBitrate + r.audioBitrate) * (frames / fpsOf(fps))) / 8

export type PresetId = 'best' | 'everyday' | 'small' | 'fit'
export interface Preset { id: PresetId; label: string; about: string; size: Size; quality: Quality }

/** One press sets size and quality. Each is a size from exportSizes(). */
export function exportPresets(p: Project): Preset[] {
  const sizes = exportSizes(p)
  const own = sizes[0]
  /** The largest of the project's shape that is no larger than this, and never larger than the project. */
  const upTo = (side: number) => (Math.min(own.width, own.height) <= side ? own
    : sizes.find(s => Math.min(s.width, s.height) === side && !s.label.endsWith('bars)')) ?? own)
  const frames = projectDuration(p), { fps } = p.settings
  // A picture with too few bits for its size turns to blocks: take the largest size the bits are enough for.
  const room = frames ? ratesFor('fit', own, fps, frames)?.videoBitrate ?? 0 : Infinity
  const fit = [1080, 720].map(upTo).find(s => room >= ratesFor('low', s, fps, frames)!.videoBitrate * 0.65) ?? upTo(480)
  return [
    { id: 'best', label: 'Best', about: 'For YouTube, Shorts and TikTok', size: own, quality: 'high' },
    { id: 'everyday', label: 'Everyday', about: 'Looks good, half the size', size: own, quality: 'medium' },
    { id: 'small', label: 'Small', about: 'Quick to send, up to 720p', size: upTo(720), quality: 'low' },
    { id: 'fit', label: 'Under 10 MB', about: 'For chats and email with a limit', size: fit, quality: 'fit' },
  ]
}

/** 45 s, 2 min 5 s, 1 h 4 min. */
export function lengthText(seconds: number): string {
  const s = Math.max(1, Math.round(seconds))
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`
  const minutes = Math.round(s / 60)
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/** How long an export still takes, from how fast it went lately: a film is quick in one place and slow in another. */
export class TimeLeft {
  private marks: { at: number; done: number }[] = []
  /** `at` in milliseconds, `done` from 0 to 1. Null until there is enough to go by. */
  add(at: number, done: number): number | null {
    this.marks.push({ at, done })
    // Half of the time so far, at least 5 seconds.
    const span = Math.max(5000, (at - this.marks[0].at) / 2)
    const from = this.marks.findLast(m => at - m.at >= span) ?? this.marks[0]
    const took = at - from.at, did = done - from.done
    // Long exports report often: the first mark is kept, and those in between are thinned out.
    if (this.marks.length > 2000) this.marks = this.marks.filter((_, i) => i % 2 === 0)
    if (took < 1500 || did <= 0) return null
    return ((1 - done) * took) / did / 1000
  }
}

/** Seconds left as people say them: not every second a new number. */
export function leftText(seconds: number): string {
  if (seconds < 5) return 'almost done'
  if (seconds < 60) return `about ${Math.ceil(seconds / 5) * 5} s left`
  if (seconds < 3600) return `about ${Math.ceil(seconds / 60)} min left`
  return `about ${lengthText(Math.ceil(seconds / 600) * 600)} left`
}
