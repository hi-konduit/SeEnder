/**
 * Exact times for FCPXML. A time is a reduced fraction of seconds with BigInt parts, so a frame is never off by float error.
 * Frames of the project are converted at the edge only: frame * frameDuration. Also the list of plain notes both directions share.
 */
import type { Rational } from '../core/types'

export interface Time { readonly n: bigint; readonly d: bigint }

const gcd = (a: bigint, b: bigint): bigint => {
  a = a < 0n ? -a : a
  b = b < 0n ? -b : b
  while (b) [a, b] = [b, a % b]
  return a
}

/** n/d seconds, reduced. */
export function time(n: bigint | number, d: bigint | number = 1): Time {
  let N = BigInt(n)
  let D = BigInt(d)
  if (D === 0n) throw new RangeError('FCPXML time with a zero denominator')
  if (D < 0n) { N = -N; D = -D }
  const g = gcd(N, D) || 1n
  return { n: N / g, d: D / g }
}

const FRACTION = /^(-?\d+)\/(\d+)s$/
const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?s$/

/** "5s", "1001/30000s" or "1.5s". Undefined for anything else (the caller decides the default). */
export function parseTime(text: string | null | undefined): Time | undefined {
  if (text == null) return undefined
  const s = text.trim()
  let m = FRACTION.exec(s)
  if (m) return BigInt(m[2]) === 0n ? undefined : time(BigInt(m[1]), BigInt(m[2]))
  m = DECIMAL.exec(s)
  if (m) {
    const digits = m[3] ?? ''
    const sign = m[1] ? -1n : 1n
    return time(sign * BigInt(m[2] + digits), 10n ** BigInt(digits.length))
  }
  return undefined
}

/** The FCPXML spelling: "5s" or "1001/30000s". */
export const formatTime = (t: Time): string => (t.d === 1n ? `${t.n}s` : `${t.n}/${t.d}s`)

export const toSeconds = (t: Time): number => Number(t.n) / Number(t.d)

/** Integer division rounded half away from zero; b must be positive. */
function roundDiv(a: bigint, b: bigint): bigint {
  const q = a / b
  const r = a % b
  const twice = (r < 0n ? -r : r) * 2n
  return twice >= b ? q + (a < 0n ? -1n : 1n) : q
}

/** Whole frames at this rate, rounded to the nearest frame; `exact` is false when rounding happened. */
export function framesOf(t: Time, fps: Rational): { frames: number; exact: boolean } {
  const num = t.n * BigInt(fps.num)
  const den = t.d * BigInt(fps.den)
  return { frames: Number(roundDiv(num, den)), exact: num % den === 0n }
}

/** frames * frameDuration, exactly. */
export const timeOfFrames = (frames: number, fps: Rational): Time =>
  time(BigInt(Math.round(frames)) * BigInt(fps.den), BigInt(fps.num))

/**
 * A frame count that may be fractional (speed maps do this) as an exact time. The count becomes the simplest fraction
 * within 1e-9 frames, so 3000/7 frames comes out as 3000/7 frames, not a long decimal.
 */
export function framesToTime(frames: number, fps: Rational): Time {
  const x = frames
  const tol = 1e-9 * Math.max(1, Math.abs(x))
  let p0 = 0, q0 = 1, p1 = 1, q1 = 0
  let r = x
  for (let i = 0; i < 40; i++) {
    const a = Math.floor(r)
    ;[p0, q0, p1, q1] = [p1, q1, a * p1 + p0, a * q1 + q0]
    if (Math.abs(x - p1 / q1) < tol || r === a) break
    r = 1 / (r - a)
  }
  if (q1 === 0) return timeOfFrames(Math.round(x), fps)
  return time(BigInt(p1) * BigInt(fps.den), BigInt(q1) * BigInt(fps.num))
}

/** An exact time as a count of frames, possibly fractional. */
export const framesOfTime = (t: Time, fps: Rational): number => Number(t.n * BigInt(fps.num)) / Number(t.d * BigInt(fps.den))

/** One frame: 1001/30000s at 29.97. */
export const frameDuration = (fps: Rational): Time => time(fps.den, fps.num)

/** The rate a frameDuration in FCPXML means: "1001/30000s" is 30000/1001. */
export function rateOfFrameDuration(t: Time): Rational | undefined {
  if (t.n <= 0n) return undefined
  return { num: Number(t.d), den: Number(t.n) }
}

/** A float number that must be written and read back without drift: six decimals, no "-0". */
export function fmt(value: number, digits = 6): string {
  const s = Number(value.toFixed(digits)).toString()
  return s === '-0' ? '0' : s
}

/** Plain sentences for what was not carried over. Same sentence twice becomes one line with a count. */
export class Notes {
  private readonly items = new Map<string, { count: number; make: (n: number) => string }>()

  /** `make` gets the count, so "3 clips" and "1 clip" both read right. */
  add(key: string, make: (count: number) => string): void {
    const hit = this.items.get(key)
    if (hit) hit.count++
    else this.items.set(key, { count: 1, make })
  }

  list(): string[] {
    return [...this.items.values()].map(v => v.make(v.count))
  }
}
