/**
 * Pacing rules of one editor's style. They come from one measured, finished edit, so they are hints and never facts,
 * and they are only for calm, real-life videos. Only what is written down as seen is here; open questions are left out.
 */
import { placeAll, projectDuration } from '../core/ops'
import { fpsOf } from '../core/time'
import type { Project } from '../core/types'

export interface PacingStyle {
  version: 1
  name: string
  /** Seconds a picture shown over talking stays: shortest and longest. */
  pictureSeconds?: [number, number]
  /** Seconds the shot of the person talking stays. */
  talkingShotSeconds?: number
  /** Soft cross dissolves; everything else is a hard cut. */
  mostDissolves?: number
  /** One song under the whole film. */
  oneSong?: boolean
  /** Seconds the one title at the end stays; no other captions. */
  endTitleSeconds?: number
}

// Source of every number: edit-style/evidence/README.md, the one finished edit marked as made by hand.
export const CALM_STYLE: PacingStyle = {
  version: 1,
  name: 'Calm real-life videos',
  pictureSeconds: [1.7, 2.7], // evidence/README.md, "Shots"
  talkingShotSeconds: 4.6, // evidence/README.md, "Shots"
  mostDissolves: 1, // evidence/README.md, "Transitions"
  oneSong: true, // evidence/README.md, "Sound"
  endTitleSeconds: 5, // evidence/README.md, "Captions"
}

/** A style from a JSON file. Throws with a plain sentence when the file is not one. */
export function parseStyle(text: string): PacingStyle {
  let data: unknown
  try { data = JSON.parse(text) } catch { throw new Error('This is not a JSON file.') }
  const d = data as Record<string, unknown>
  if (!d || d.version !== 1 || typeof d.name !== 'string') throw new Error('This is not a SeEnder style: it needs "version": 1 and a "name".')
  const seconds = (v: unknown) => typeof v === 'number' && v > 0 && v < 3600
  const out: PacingStyle = { version: 1, name: d.name.slice(0, 60) }
  const range = d.pictureSeconds
  if (Array.isArray(range) && range.length === 2 && range.every(seconds) && range[0] <= range[1]) out.pictureSeconds = [range[0], range[1]]
  if (seconds(d.talkingShotSeconds)) out.talkingShotSeconds = d.talkingShotSeconds as number
  if (Number.isInteger(d.mostDissolves) && (d.mostDissolves as number) >= 0) out.mostDissolves = d.mostDissolves as number
  if (typeof d.oneSong === 'boolean') out.oneSong = d.oneSong
  if (seconds(d.endTitleSeconds)) out.endTitleSeconds = d.endTitleSeconds as number
  return out
}

/** Where this film differs from the style. Empty when the style is not for this kind of film. */
export function pacingTips(p: Project, style: PacingStyle = CALM_STYLE): string[] {
  const { width, height } = p.settings
  const fps = fpsOf(p.settings.fps)
  const total = projectDuration(p)
  if (!total || width <= height) return []
  const placed = placeAll(p)
  const tips: string[] = []
  const over = placed.filter(c => c.lane > 0 && c.clip.kind === 'media')
  if (style.pictureSeconds) {
    const [lo, hi] = style.pictureSeconds
    const long = over.filter(c => c.clip.duration / fps > hi + 0.05).length
    const short = over.filter(c => c.clip.duration / fps < lo - 0.05).length
    if (long) tips.push(`${long} pictures over the talking stay longer than ${hi} s. Try ${lo} to ${hi} s.`)
    if (short) tips.push(`${short} pictures over the talking are shorter than ${lo} s. Try ${lo} to ${hi} s.`)
  }
  if (style.talkingShotSeconds) {
    const long = p.storyline.filter(c => c.kind === 'media' && c.duration / fps > style.talkingShotSeconds! * 1.5).length
    if (long) tips.push(`${long} shots run far past ${style.talkingShotSeconds} s. Show a picture of what is being talked about.`)
  }
  const dissolves = p.storyline.filter(c => c.transition).length
  if (style.mostDissolves !== undefined && dissolves > style.mostDissolves) tips.push(`${dissolves} cross dissolves: keep to ${style.mostDissolves} and use hard cuts.`)
  if (style.oneSong) {
    const songs = new Set(placed.filter(c => c.lane < 0 && c.clip.assetId && /music|song|bpm|soundtrack/i.test(p.assets[c.clip.assetId]?.name ?? '')).map(c => c.clip.assetId))
    if (songs.size > 1) tips.push(`${songs.size} songs: one song under the whole film holds it together.`)
  }
  if (style.endTitleSeconds && !placed.some(c => c.clip.kind === 'title' && c.at + c.clip.duration >= total - fps))
    tips.push(`No title at the end. One short white title for about ${style.endTitleSeconds} s, then a fade, closes the film.`)
  return tips
}
