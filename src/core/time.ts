import type { Rational } from './types'

export const fpsOf = (r: Rational) => r.num / r.den
export const toSeconds = (frames: number, r: Rational) => (frames * r.den) / r.num
export const toFrames = (seconds: number, r: Rational) => Math.round((seconds * r.num) / r.den)

/** 00:00:04:12 (non-drop) */
export function timecode(frames: number, r: Rational): string {
  const base = Math.round(fpsOf(r))
  const f = Math.max(0, Math.round(frames))
  const s = Math.floor(f / base)
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60, f % base].map(n => String(n).padStart(2, '0')).join(':')
}
