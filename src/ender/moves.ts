/**
 * Best move: for every clip the grade marks, try real edits, grade each result and keep the best one.
 * The search is a generator that gives the thread back after every try, so the interface never freezes.
 */
import { duck, voiceSpans } from '../core/duck'
import { setKeys, setSpeed, canRetime } from '../core/craft'
import { GRADE_MARK, type ClipGrade } from '../core/contracts'
import { blade, connectClip, deleteClips, moveToStoryline, placeAll, projectDuration, titleClip, trimClip, updateClip } from '../core/ops'
import { sourceFrame } from '../core/retime'
import { fpsOf, timecode } from '../core/time'
import type { Id, PlacedClip, Project } from '../core/types'
import { filmKind } from '../retention/grade'
import { PROFILES, T } from '../retention/tuning'
import { cutSpans, findDeadAir, type Span } from './deadair'
import { audible, listen, roleOf, type Talk } from './ears'
import { FASTEST_SPEECH, gain, objection, stateOf, type Context, type State } from './guard'

export interface Edit {
  /** What the edit does, in plain words. */
  does: string
  apply(p: Project): Project
}

export interface Card {
  id: string
  clipId: Id
  at: number
  mark: ClipGrade['grade']
  /** What is wrong. */
  wrong: string
  /** Null when no edit helps; then `advice` says what to film or write. */
  edit: Edit | null
  advice?: string
  before: number
  after: number
  /** The clip's mark after the edit, for the card. */
  markAfter?: ClipGrade['grade']
  result?: Project
  value: number
}

const s = (frames: number, fps: number) => `${(frames / fps).toFixed(1)} s`

/** Words that are already in the project and could stand on screen over this clip. */
function words(p: Project, c: PlacedClip): string[] {
  const used = new Set(placeAll(p).flatMap(x => (x.clip.title ? [x.clip.title.text.trim().toLowerCase()] : [])))
  const markers = p.markers.filter(m => m.frame >= c.at && m.frame < c.at + c.clip.duration).map(m => m.name)
  const name = c.at === 0 ? [p.name] : []
  return [...markers, ...name].map(w => w.trim()).filter(w => w && !/^(untitled|marker)( \d+)?$/i.test(w) && !used.has(w.toLowerCase())).slice(0, 2)
}

/** A frame near `near` where nobody is in the middle of a word; `near` itself when there is none close by. */
function beat(talk: Talk, near: number, reach: number, lo: number, hi: number): number {
  for (let d = 0; d <= reach; d++) for (const f of [near - d, near + d])
    if (f > lo && f < hi && !talk.talking[f] && !talk.talking[f - 1]) return f
  return Math.round(near)
}

/**
 * No title is left standing on black: one that was over the picture ends with it. Null when it could no longer be read.
 */
function titlesOnPicture(before: Project, after: Project): Project | null {
  const end = (p: Project) => placeAll(p).reduce((n, c) => (c.clip.enabled && c.clip.kind !== 'title' && c.clip.kind !== 'gap' && c.clip.use !== 'audio' && (c.clip.kind === 'compound' || p.assets[c.clip.assetId!]?.hasVideo !== false) ? Math.max(n, c.at + c.clip.duration) : n), 0)
  const was = end(before), now = end(after)
  const covered = new Set(placeAll(before).filter(c => c.at + c.clip.duration <= was).map(c => c.clip.id))
  let q = after
  for (const { clip, at, lane } of placeAll(after)) {
    const over = at + clip.duration - now
    if (clip.kind !== 'title' || !lane || over <= 0 || !covered.has(clip.id)) continue
    if (clip.duration - over < Math.min(clip.duration, fpsOf(after.settings.fps))) return null
    q = trimClip(q, clip.id, 'end', -over)
  }
  return q
}

const zoomIn = (p: Project, id: Id): Project => {
  const c = placeAll(p).find(x => x.clip.id === id)!.clip
  const from = c.transform.scale
  return setKeys(p, id, 'scale', [{ frame: 0, value: from, ease: 'smooth' }, { frame: c.duration - 1, value: from * 1.18 }])
}

const pictureClip = (p: Project, c: PlacedClip) => c.clip.enabled && c.clip.use !== 'audio' && c.clip.kind === 'media' && !!c.clip.assetId && p.assets[c.clip.assetId]?.hasVideo === true

/** Stretches of a clip, in timeline frames, where nothing moves, nothing can be heard and nobody talks. */
function nothingHappens(p: Project, { clip, at }: PlacedClip, context: Context, talk: Talk): Span[] {
  const an = clip.assetId ? context.analyses[clip.assetId] : undefined
  if (clip.kind !== 'media' || !an?.motion.length) return []
  const fps = fpsOf(p.settings.fps)
  const still = (f: number) => {
    if (talk.talking[at + f] || talk.effect[at + f]) return false
    const k = Math.max(0, Math.min(an.motion.length - 1, Math.floor((sourceFrame(clip, f) / fps) * an.perSecond)))
    const held = !!clip.retime && sourceFrame(clip, f + 1) === sourceFrame(clip, f)
    if (!held && an.motion[k] >= T.motionStill) return false
    return held || !audible(p, clip) || !an.loudness.length || an.loudness[k] + clip.volumeDb < T.silenceDb
  }
  const out: Span[] = []
  // No scrap shorter than this is left between two cuts, unless something is said in it.
  const least = Math.round(fps)
  const silentBetween = (from: number, to: number) => {
    for (let f = from; f < to; f++) if (talk.talking[f] || talk.effect[f]) return false
    return true
  }
  for (let a = 0; a < clip.duration;) {
    if (!still(a)) { a++; continue }
    let b = a
    while (b < clip.duration && still(b)) b++
    // Half a second of it stays, as a moment to look.
    let from = at + a + Math.round(fps / 2), to = at + b
    if (to - from >= fps / 2) {
      const before = out.at(-1)?.to ?? at
      if (from - before < least && silentBetween(before, from)) from = before
      if (at + clip.duration - to < least && silentBetween(to, at + clip.duration)) to = at + clip.duration
      const last = out.at(-1)
      if (last && last.to >= from) last.to = to
      else out.push({ from, to })
    }
    a = b
  }
  // Something of the clip must be left to see.
  if (out.length === 1 && out[0].from === at && out[0].to === at + clip.duration) out[0].from += least
  return out
}

/** Every edit worth trying on one marked clip. */
function tries(p: Project, target: PlacedClip, grade: ClipGrade, context: Context, talk: Talk): Edit[] {
  const { clip, at, lane } = target
  const fps = fpsOf(p.settings.fps)
  const id = clip.id, d = clip.duration, end = at + d
  const profile = PROFILES[filmKind(p, projectDuration(p) / fps)]
  const out: Edit[] = []
  const add = (does: string, apply: (p: Project) => Project) => out.push({ does, apply: q => titlesOnPicture(q, apply(q)) ?? q })
  const spoken = talk.talking.subarray(at, end).includes(1)
  const picture = pictureClip(p, target)

  // Pauses in the talking.
  for (const settings of [{ shortestPause: 0.5, breath: 0.15 }, { shortestPause: 0.3, breath: 0.1 }]) {
    const spans = findDeadAir(p, context.ears, settings, context.choices)
      .map(x => ({ from: Math.max(x.from, at), to: Math.min(x.to, end) })).filter(x => x.to - x.from >= 4)
    const total = spans.reduce((n, x) => n + x.to - x.from, 0)
    if (total) add(`Cut ${s(total, fps)} of dead air out of it`, q => cutSpans(q, spans, context.ears, context.choices))
  }

  // Pictures that stand still in silence.
  const empty = nothingHappens(p, target, context, talk)
  const total = (spans: Span[]) => spans.reduce((n, x) => n + x.to - x.from, 0)
  if (empty.length) add(`Cut ${s(total(empty), fps)} where nothing moves and nothing is said`, q => cutSpans(q, empty, context.ears, context.choices))
  // Dead air often runs over several clips; cutting one of them alone would only hand the blame to the next.
  if (lane === 0 && /dead air|silence/.test(grade.reasons.join(' '))) {
    const everywhere = placeAll(p).filter(x => x.lane === 0).flatMap(x => nothingHappens(p, x, context, talk))
    if (total(everywhere) > total(empty)) add(`Cut ${s(total(everywhere), fps)} where nothing moves and nothing is said, in every clip`, q => cutSpans(q, everywhere, context.ears, context.choices))
  }

  // Shorter: from the end or the start.
  if (lane === 0) for (const seconds of [profile.patience * 0.6, profile.patience, profile.patience * 1.5, d / fps / 2]) {
    const keep = Math.round(Math.max(1, seconds) * fps)
    if (keep >= d - 3) continue
    add(`Trim its end: keep the first ${s(keep, fps)}`, q => trimClip(q, id, 'end', keep - d))
    add(`Trim its start: keep the last ${s(keep, fps)}`, q => trimClip(q, id, 'start', d - keep))
  }

  // Gone altogether, when nothing is said in it and it is not the only clip.
  if (!spoken && p.storyline.length > 1 && clip.kind !== 'title') {
    const repeat = clip.assetId && placeAll(p).some(o => o.clip.id !== id && o.clip.assetId === clip.assetId &&
      sourceFrame(o.clip, 0) < sourceFrame(clip, d - 1) && sourceFrame(clip, 0) < sourceFrame(o.clip, o.clip.duration - 1))
    add(repeat ? 'Delete it: this moment is in the film twice' : clip.kind === 'gap' ? 'Close the empty gap' : 'Delete it: nothing is said here', q => deleteClips(q, [id]))
  }

  // Punch-ins: the picture gets closer.
  if (picture) {
    add('Slowly zoom in over the clip', q => zoomIn(q, id))
    const step = Math.round(profile.patience * fps)
    if (lane === 0 && d >= 2 * fps) {
      const mid = beat(talk, at + d / 2, Math.round(fps), at + fps, end - fps)
      add('Cut it at a beat and zoom into the second half', q => {
        const r = blade(q, mid, id)
        const half = placeAll(r).find(x => x.lane === 0 && x.at === mid)
        return half ? zoomIn(r, half.clip.id) : q
      })
      // A long take: close and wide in turn, never two close ones in a row.
      const pieces = Math.min(12, Math.floor(d / Math.max(fps, step)))
      if (pieces >= 3) add(`Cut it into ${pieces} pieces, every other one closer`, q => {
        const cuts: number[] = []
        for (let i = 1; i < pieces; i++) cuts.push(beat(talk, at + (d * i) / pieces, Math.round(fps / 2), (cuts.at(-1) ?? at) + fps, end - fps))
        let r = q
        for (const f of cuts) r = blade(r, f)
        for (const x of placeAll(r)) if (x.lane === 0 && x.at >= cuts[0] && x.at < end && cuts.indexOf(x.at) % 2 === 0)
          r = updateClip(r, x.clip.id, { transform: { ...x.clip.transform, scale: x.clip.transform.scale * 1.15 } })
        return r
      })
    }
  }

  // Faster: up to twice for a silent shot, a quarter for talking.
  if (lane === 0 && canRetime(p, clip) && !(clip as { connected?: unknown[] }).connected?.length) {
    const asset = audible(p, clip)
    const talks = spoken && asset && roleOf(asset, context.ears[asset.id], context.choices?.[asset.id]) === 'voice'
    const now = clip.retime ? Math.abs(sourceFrame(clip, 1) - sourceFrame(clip, 0)) : 1
    if (talks && now * 1.15 <= FASTEST_SPEECH) add('Speed the talking up a little (1.15×)', q => setSpeed(q, id, now * 1.15, true))
    if (!spoken && now <= 1) for (const rate of [1.5, 2]) add(`Speed up this slow stretch to ${rate}×`, q => setSpeed(q, id, rate))
  }

  // Words on screen, taken from the project.
  for (const text of words(p, target))
    add(`Put the title “${text}” over it`, q => connectClip(q, titleClip(q, text, {}, Math.min(2.5, d / fps)), at, 1))

  // Sound that jumps.
  if (audible(p, clip) && grade.reasons.some(r => /louder|jumps/.test(r))) for (const db of [-6, -12, 6])
    add(`Turn its sound ${db < 0 ? 'down' : 'up'} by ${Math.abs(db)} dB`, q => updateClip(q, id, { volumeDb: clip.volumeDb + db }))

  // Music under the talking.
  for (const m of placeAll(p)) {
    const asset = audible(p, m.clip)
    if (m.lane < 0 && asset && m.at < end && m.at + m.clip.duration > at && roleOf(asset, context.ears[asset.id], context.choices?.[asset.id]) === 'music')
      add('Turn the music down while someone talks', q => duck(q, m.clip.id, voiceSpans(q, m.clip.id, a => context.analyses[a])))
  }

  // A stronger first shot, only for silent pictures: talking stays in its order.
  if (at === 0 && lane === 0 && !spoken) {
    const lively = placeAll(p).flatMap(c => {
      const an = c.clip.assetId ? context.analyses[c.clip.assetId] : undefined
      if (c.lane !== 0 || c.clip.id === id || !pictureClip(p, c) || (c.clip as { connected?: unknown[] }).connected?.length) return []
      if (!an?.motion.length || talk.talking.subarray(c.at, c.at + c.clip.duration).includes(1)) return []
      let sum = 0
      for (let f = 0; f < c.clip.duration; f += 6) sum += an.motion[Math.min(an.motion.length - 1, Math.floor((sourceFrame(c.clip, f) / fps) * an.perSecond))]
      return [{ c, motion: sum / Math.ceil(c.clip.duration / 6) }]
    }).filter(x => x.motion > T.motionLively / 2).sort((a, b) => b.motion - a.motion)
    for (const x of lively.slice(0, 2)) add(`Open with “${x.c.clip.name}”, a shot with more movement`, q => moveToStoryline(q, x.c.clip.id, 0))
  }
  return out
}

/** What to film or write when no edit can help. */
export function advice(reasons: string[]): string {
  const all = reasons.join(' ')
  if (/Slow start/.test(all)) return 'Open on your most surprising moment. Write a first sentence that makes people ask what happens next, and film it close up.'
  if (/dead air|silence/.test(all)) return 'Record a sentence that says what we are looking at, or add a sound that fits the picture.'
  if (/black screen/.test(all)) return 'Put a picture here: film the thing you are talking about.'
  if (/Nothing new|stands still/.test(all)) return 'Film a second angle of this moment, a close-up of the hands or the face, about 2 to 3 seconds. Or write a short line to put on screen.'
  if (/ends on/.test(all)) return 'End on an action or a last line, then stop.'
  if (/louder|jumps/.test(all)) return 'Record both takes at the same distance from the microphone.'
  if (/metronome/.test(all)) return 'Film one shot you can hold longer, to break the even beat.'
  return 'Film something where more happens, or leave this part out of the script.'
}

export const marked = (g: ClipGrade) => g.grade === 'blunder' || g.grade === 'slow'

/** The best card for one marked clip. Yields after every try. */
function* cardFor(state: State, grade: ClipGrade, context: Context, talk: Talk): Generator<undefined, Card | null> {
  const p = state.project
  const target = placeAll(p).find(c => c.clip.id === grade.clipId)
  if (!target) return null
  const fps = p.settings.fps
  const card: Card = {
    id: grade.clipId, clipId: grade.clipId, at: target.at, mark: grade.grade, value: 0,
    wrong: `${GRADE_MARK[grade.grade]} “${target.clip.name}” at ${timecode(target.at, fps).slice(3)}: ${grade.reasons[0] ?? 'it drags'}`,
    edit: null, before: state.report.eval, after: state.report.eval,
  }
  for (const edit of tries(p, target, grade, context, talk)) {
    const next = edit.apply(p)
    if (next !== p) {
      const after = stateOf(next, context)
      const value = gain(state.report, after.report)
      if (value > Math.max(0.05, card.value) && !objection(state, after, context))
        Object.assign(card, { edit, value, result: next, after: after.report.eval, markAfter: after.report.clips.find(c => c.clipId === grade.clipId)?.grade })
    }
    yield
  }
  if (!card.edit) card.advice = advice(grade.reasons)
  return card
}

const worstFirst = (a: ClipGrade, b: ClipGrade) => Number(b.grade === 'blunder') - Number(a.grade === 'blunder') || a.delta - b.delta

/** A card for every marked clip, worst first. Yields the cards found so far after each try. */
export function* findCards(p: Project, context: Context): Generator<Card[] | undefined, Card[]> {
  const state = stateOf(p, context)
  const talk = listen(p, context.ears, context.choices)
  const cards: Card[] = []
  const placed = new Map(placeAll(p).map(c => [c.clip.id, c]))
  const bad = state.report.clips.filter(marked).sort(worstFirst)
  // A title over a marked picture says the same thing a second time.
  const repeats = (g: ClipGrade) => {
    const t = placed.get(g.clipId)
    return t?.clip.kind === 'title' && bad.some(o => {
      const c = placed.get(o.clipId)
      return c && c.clip.kind !== 'title' && c.at < t.at + t.clip.duration && c.at + c.clip.duration > t.at && o.reasons[0] === g.reasons[0]
    })
  }
  for (const grade of bad) {
    const card = yield* cardFor(state, grade, context, talk)
    if (card && (card.edit || !repeats(grade))) { cards.push(card); yield [...cards] }
  }
  return cards
}

export interface Fixed { project: Project; done: string[]; before: number; after: number; left: number }

/** Apply the best move again and again until none helps the blunders. The caller makes it one undo step. */
export function* fixAll(p: Project, context: Context): Generator<undefined, Fixed> {
  let state = stateOf(p, context)
  const before = state.report.eval
  const done: string[] = []
  for (let round = 0; round < 40; round++) {
    const talk = listen(state.project, context.ears, context.choices)
    let best: Card | null = null
    for (const grade of state.report.clips.filter(c => c.grade === 'blunder').sort(worstFirst)) {
      const card = yield* cardFor(state, grade, context, talk)
      if (card?.edit) { best = card; break }
    }
    if (!best?.result) break
    done.push(best.edit!.does)
    state = stateOf(best.result, context)
  }
  return { project: state.project, done, before, after: state.report.eval, left: state.report.clips.filter(c => c.grade === 'blunder').length }
}

/** Run a search to its end in one go: for tests and small films. */
export function run<T>(search: Generator<unknown, T>): T {
  for (;;) {
    const step = search.next()
    if (step.done) return step.value
  }
}
