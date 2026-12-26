/** Whether an edit is one Ender may offer: never a lower score, never lost words, nothing a human editor would not do. */
import type { AssetAnalysis, RetentionReport } from '../core/contracts'
import { placeAll } from '../core/ops'
import { speedParts } from '../core/retime'
import { fpsOf } from '../core/time'
import type { Clip, Id, Project } from '../core/types'
import { flatten } from '../retention/flat'
import { gradeProject } from '../retention/grade'
import { audible, roleOf, wordsPlayed, type Choices, type Ears } from './ears'

export interface Context { analyses: Readonly<Record<Id, AssetAnalysis>>; ears: Ears; choices?: Choices }

export const FASTEST_SPEECH = 1.25
/** A punch-in: the picture made this much bigger, or more. */
const PUNCH = 1.08
const SHORTEST_NEW = 0.8

export interface State { project: Project; report: RetentionReport; words: Map<Id, Set<number>> }

export const stateOf = (p: Project, c: Context): State => ({ project: p, report: gradeProject(p, c.analyses), words: wordsPlayed(p, c.ears, c.choices) })

export const count = (r: RetentionReport, grade: 'blunder' | 'slow') => r.clips.filter(c => c.grade === grade).length

export function isPunched(c: Clip): boolean {
  const scale = c.keys?.scale
  return scale ? scale.some(k => k.value >= PUNCH) : c.transform.scale >= PUNCH
}

const punchedPairs = (p: Project) => {
  const punched = p.storyline.map(isPunched)
  return punched.filter((yes, i) => yes && punched[i + 1]).length
}

const fastSpeech = (p: Project, c: Context) => flatten(p).filter(({ clip }) => {
  const asset = audible(p, clip)
  return asset && roleOf(asset, c.ears[asset.id], c.choices?.[asset.id]) === 'voice' &&
    speedParts(clip).some(s => Math.abs(s.rate) > FASTEST_SPEECH + 1e-6)
}).length

/** Why an edit may not be offered, or null when it may. */
export function objection(before: State, after: State, context: Context): string | null {
  const p = before.project, q = after.project
  if (after.report.eval < before.report.eval) return 'It would lower the score.'
  const was = new Map(before.report.clips.map(c => [c.clipId, c.grade]))
  if (count(after.report, 'blunder') > count(before.report, 'blunder') || after.report.clips.some(c => c.grade === 'blunder' && was.has(c.clipId) && was.get(c.clipId) !== 'blunder'))
    return 'It would make a new blunder.'
  for (const [asset, frames] of before.words) {
    const still = after.words.get(asset)
    for (const f of frames) if (!still?.has(f)) return 'It would cut out words.'
  }
  const fps = fpsOf(p.settings.fps)
  const old = new Map(placeAll(p).map(c => [c.clip.id, c.clip.duration]))
  if (placeAll(q).some(({ clip, lane }) => lane === 0 && old.get(clip.id) !== clip.duration && clip.duration < SHORTEST_NEW * fps))
    return 'It would leave a flash of a clip.'
  if (punchedPairs(q) > punchedPairs(p)) return 'It would punch in twice in a row.'
  if (fastSpeech(q, context) > fastSpeech(p, context)) return 'It would make people talk too fast.'
  return null
}

/** How much better an edit makes the film. Above 0.05 it is worth offering. */
export const gain = (before: RetentionReport, after: RetentionReport) =>
  after.eval - before.eval + 0.6 * (count(before, 'blunder') - count(after, 'blunder')) + 0.3 * Math.max(-1, Math.min(2, count(before, 'slow') - count(after, 'slow')))

