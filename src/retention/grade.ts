/**
 * The grader: the finished timeline sampled 5 times a second, from the cuts in the project and what was measured in
 * the files. Pure and deterministic. Nothing is guessed: what was not measured adds nothing and marks the report
 * partial. All numbers are in tuning.ts.
 */
import type { AssetAnalysis, ClipGrade, RetentionReport } from '../core/contracts'
import { transformAt, valueAt } from '../core/animate'
import { placeAll } from '../core/ops'
import { sourceFrame, sourceTime } from '../core/retime'
import { fpsOf } from '../core/time'
import type { Clip, Id, PlacedClip, Project, StoryItem } from '../core/types'
import { flatten, type Part } from './flat'
import { PROFILES, T, type Kind } from './tuning'

export const whiteOf = (pawns: number) => 1 / (1 + Math.exp(-T.barSlope * pawns))

export function filmKind(p: Project, seconds: number): Kind {
  const tall = p.settings.width / p.settings.height < T.tallAspect
  if (tall && seconds <= T.tallShortSeconds) return 'vertical short'
  if (seconds <= T.wideShortSeconds) return 'short video'
  return seconds > T.longFilmSeconds ? 'long film' : 'video'
}

const clamp = (x: number) => Math.max(-T.evalLimit, Math.min(T.evalLimit, x))
const round = (x: number, places = 2) => Math.round(x * 10 ** places) / 10 ** places || 0
const secs = (s: number) => `${s.toFixed(1)} s`
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

/** For every sample where `on` is true, the length of the unbroken run it is part of. */
function runs(on: Uint8Array): Int32Array {
  const out = new Int32Array(on.length)
  for (let a = 0; a < on.length;) {
    if (!on[a]) { a++; continue }
    let b = a
    while (b < on.length && on[b]) b++
    out.fill(b - a, a, b)
    a = b
  }
  return out
}

const continues = (a: StoryItem, b: StoryItem) =>
  a.kind === 'media' && b.kind === 'media' && a.assetId === b.assetId && a.enabled === b.enabled && a.use === b.use &&
  Math.abs(a.start + a.duration - b.start) <= 1 && sameSpeed(a, b) && sameFrame(a, b)

const sameSpeed = (a: Clip, b: Clip) => a.retime === b.retime || JSON.stringify(a.retime?.points) === JSON.stringify(b.retime?.points)

/** The picture sits the same on both sides of the cut. */
function sameFrame(a: Clip, b: Clip) {
  const x = a.keys ? transformAt(a, a.duration) : a.transform, y = b.keys ? transformAt(b, 0) : b.transform
  const near = (m: number, n: number) => Math.abs(m - n) < 0.005
  return near(x.x, y.x) && near(x.y, y.y) && near(x.scale, y.scale) && near(x.rotation, y.rotation)
}

const MOVES = ['x', 'y', 'scale', 'rotation'] as const

/** What keyframes move the picture by between two frames of the clip, in the units of measured motion. */
function keyMotion(c: Clip, from: number, to: number): number {
  if (!c.keys || !MOVES.some(m => c.keys![m])) return 0
  const a = transformAt(c, from), b = transformAt(c, to)
  return T.keyMotion * (Math.abs(b.scale - a.scale) / Math.max(0.05, Math.abs(a.scale)) + Math.abs(b.x - a.x) + Math.abs(b.y - a.y) + Math.abs(b.rotation - a.rotation) / 90)
}

interface Span { placed: Part; a: number; b: number }

export function gradeProject(p: Project, analyses: Record<Id, AssetAnalysis>): RetentionReport {
  const fps = fpsOf(p.settings.fps)
  const placed = placeAll(p)
  const seconds = placed.reduce((m, c) => Math.max(m, c.at + c.clip.duration), 0) / fps
  if (!seconds) return { eval: 0, white: 0.5, curve: [], clips: [], partial: false }

  const profile = PROFILES[filmKind(p, seconds)]
  const dt = T.step
  const n = Math.max(1, Math.ceil(seconds / dt - 1e-6))
  const ticks = (s: number) => Math.max(1, Math.round(s / dt))
  const span = <C extends PlacedClip>(c: C) => {
    const a = Math.min(n - 1, Math.round(c.at / fps / dt))
    return { placed: c, a, b: Math.min(n, Math.max(a + 1, Math.round((c.at + c.clip.duration) / fps / dt))) }
  }
  // What is seen and heard is sampled clip by clip with compounds opened up; grades go to the clips on the timeline.
  const spans: Span[] = flatten(p, placed).map(span)
  const own: Span[][] = placed.map(() => [])
  for (const s of spans) own[s.placed.owner].push(s)

  // ---------------------------------------------------------------- what is on screen and in the ears

  const motion = new Float32Array(n).fill(0) // NaN = not measured
  const bright = new Float32Array(n).fill(0) // the timeline is black where nothing is drawn
  const power = new Float64Array(n)
  const deaf = new Uint8Array(n) // some sound here is not measured yet
  const text = new Uint8Array(n)
  const shot = new Int32Array(n).fill(-1)
  const change = new Uint8Array(n)
  let partial = false

  const analysisOf = (c: Clip) => (c.assetId ? analyses[c.assetId] : undefined)
  const frameIn = (c: Clip, at: number, k: number) => Math.max(0, Math.min(c.duration - 1, (k + 0.5) * dt * fps - at))
  const source = (c: Clip, at: number, k: number) => c.retime
    ? sourceFrame(c, frameIn(c, at, k)) / fps
    : c.start / fps + Math.max(0, (k + 0.5) * dt - at / fps)
  const held = (c: Clip, at: number, k: number) => {
    if (!c.retime) return false
    const t = c.start + frameIn(c, at, k)
    return Math.abs(sourceTime(c.retime, t + 1) - sourceTime(c.retime, t)) < 1e-6
  }
  const sample = (row: Float32Array, an: AssetAnalysis, s: number) =>
    row.length ? row[Math.min(row.length - 1, Math.floor(s * an.perSecond))] : NaN

  function picture({ placed: { clip, at, over }, a, b }: Span, id: number) {
    const moving = clip.keys || over.some(o => o.clip.keys) ? [{ clip, at }, ...over] : undefined
    const asset = clip.assetId ? p.assets[clip.assetId] : undefined
    const an = analysisOf(clip)
    const shown = clip.enabled && clip.use !== 'audio' && clip.opacity > 0
    for (let k = a; k < b; k++) {
      shot[k] = id
      motion[k] = 0
      bright[k] = 0
      if (!shown) continue
      if (clip.kind === 'title') { text[k] = 1; continue }
      if (clip.kind !== 'media') continue
      if (!an) { motion[k] = asset?.kind === 'image' ? 0 : NaN; bright[k] = NaN; continue }
      const s = source(clip, at, k)
      motion[k] = asset?.kind === 'image' || held(clip, at, k) ? 0 : sample(an.motion, an, s)
      bright[k] = sample(an.brightness, an, asset?.kind === 'image' ? 0 : s)
      // A zoom or pan made with keyframes is movement the viewer sees, on top of what is in the file.
      if (moving) for (const m of moving) {
        const f = frameIn(m.clip, m.at, k)
        motion[k] += keyMotion(m.clip, Math.max(0, f - dt * fps), f)
      }
    }
  }

  let host: StoryItem | undefined, hostShot = 0
  spans.forEach((s, i) => {
    if (s.placed.lane !== 0) return
    const item = s.placed.clip as StoryItem
    hostShot = host && continues(host, item) ? hostShot : i
    host = item
    picture(s, hostShot)
  })
  const above = spans.map((s, i) => ({ s, i })).filter(x => x.s.placed.lane > 0).sort((x, y) => x.s.placed.lane - y.s.placed.lane)
  for (const { s, i } of above) {
    const c = s.placed.clip
    if (!c.enabled || c.use === 'audio' || c.opacity <= 0) continue
    if (c.kind === 'title') { text.fill(1, s.a, s.b); change[s.a] = 1 }
    else if (c.kind === 'media') picture(s, i)
  }

  for (const { placed: { clip, at, over }, a, b } of spans) {
    if (clip.kind !== 'media' || !clip.enabled) continue
    const turned = clip.keys?.volumeDb || over.some(o => o.clip.keys?.volumeDb)
    const asset = clip.assetId ? p.assets[clip.assetId] : undefined
    if (!asset) continue
    const an = analysisOf(clip)
    if (!an) partial = true
    if (clip.use === 'video' || !asset.hasAudio) continue
    for (let k = a; k < b; k++) {
      if (!an) { deaf[k] = 1; continue }
      if (held(clip, at, k)) continue
      const db = sample(an.loudness, an, source(clip, at, k))
      if (db <= -90) continue
      let gain = clip.volumeDb
      if (turned) {
        gain = valueAt(clip, 'volumeDb', frameIn(clip, at, k))
        // Compounds: their fixed volume is already in clip.volumeDb, only what their keyframes add is missing.
        for (const o of over) gain += valueAt(o.clip, 'volumeDb', frameIn(o.clip, o.at, k)) - (o.clip.keys?.volumeDb ? 0 : o.clip.volumeDb)
      }
      power[k] += 10 ** ((db + gain) / 10)
    }
  }

  // One sharp spike is a cut, also one that is already inside the footage (a finished film used as one clip). It is a
  // new thing on screen, not movement.
  for (let k = 1; k < n; k++) {
    const m = motion[k]
    if (m > T.motionCut && m > T.cutRise * motion[k - 1] && !(m <= T.cutFall * motion[k + 1])) {
      change[k] = 1
      motion[k] = motion[k - 1]
    }
  }

  const loud = new Float32Array(n)
  const silent = new Uint8Array(n), black = new Uint8Array(n), stillMute = new Uint8Array(n)
  for (let k = 0; k < n; k++) {
    loud[k] = power[k] > 0 ? Math.max(-90, 10 * Math.log10(power[k])) : -90
    if (deaf[k] && loud[k] < T.silenceDb) loud[k] = NaN
    if (k && shot[k] !== shot[k - 1]) change[k] = 1
    silent[k] = loud[k] < T.silenceDb ? 1 : 0
    black[k] = bright[k] < T.blackLevel && !text[k] ? 1 : 0
    stillMute[k] = silent[k] && motion[k] < T.motionStill * 2 ? 1 : 0
  }
  change[0] = 1
  const silentRun = runs(silent), blackRun = runs(black), deadRun = runs(stillMute)

  // Stretches between one new thing and the next.
  const starts: number[] = []
  for (let k = 0; k < n; k++) if (change[k]) starts.push(k)
  const stretch = new Int32Array(n), since = new Int32Array(n), metronome = new Uint8Array(n)
  const stretchMotion = new Float32Array(n)
  starts.forEach((a, i) => {
    const b = starts[i + 1] ?? n
    let sum = 0, count = 0
    for (let k = a; k < b; k++) if (!Number.isNaN(motion[k])) { sum += motion[k]; count++ }
    for (let k = a; k < b; k++) { stretch[k] = b - a; since[k] = k - a; stretchMotion[k] = count ? sum / count : 0 }
  })
  for (let i = 0; i + T.sameLengthShots < starts.length; i++) {
    const len = starts[i + 1] - starts[i]
    let same = len * dt >= 1
    for (let j = 1; same && j < T.sameLengthShots; j++)
      same = Math.abs(starts[i + j + 1] - starts[i + j] - len) * dt <= T.sameLengthSlack + 1e-9
    if (same) metronome.fill(1, starts[i], starts[i + T.sameLengthShots])
  }

  // Sudden level changes where a new sound starts.
  const jump = new Float32Array(n)
  const mean = (a: number, b: number) => {
    let sum = 0, count = 0
    for (let k = Math.max(0, a); k < Math.min(n, b); k++) if (loud[k] > T.jumpFloorDb) { sum += loud[k]; count++ }
    return count >= (b - a) / 2 ? sum / count : NaN
  }
  const soundAlone = ({ clip, lane }: PlacedClip) =>
    lane < 0 || clip.use === 'audio' || (clip.assetId !== undefined && p.assets[clip.assetId]?.kind === 'audio')
  // Sorted once for the whole film: sorting it again for every sound made long films slow to grade.
  const audible = loud.filter(v => v > T.jumpFloorDb).sort()
  /** The level that nine tenths of the film outside samples a to b stay under. */
  const restLevel = (a: number, b: number) => {
    const own = loud.slice(a, b).filter(v => v > T.jumpFloorDb).sort()
    const count = audible.length - own.length
    let above = count - 1 - Math.floor(count * 0.9)
    for (let i = audible.length - 1, j = own.length - 1; i >= 0; i--) {
      if (j >= 0 && own[j] === audible[i]) j--
      else if (above-- === 0) return audible[i]
    }
    return NaN
  }
  for (const { placed, a, b } of spans) {
    const { clip } = placed
    if (clip.kind !== 'media' || !clip.enabled || clip.use === 'video') continue
    if (soundAlone(placed)) {
      // A voice or an effect is meant to come in over what is there. It only hurts when it is far louder than the rest.
      const level = mean(a, b)
      if (!(level >= T.tooLoudDb)) continue
      const d = level - restLevel(a, b)
      if (d >= T.jumpDb) jump.fill(d, a, Math.min(n, a + ticks(1)))
      continue
    }
    if (!a) continue
    const d = mean(a, a + ticks(1)) - mean(a - ticks(1), a)
    if (Math.abs(d) >= T.jumpDb) jump.fill(d, a, Math.min(n, a + ticks(1)))
  }

  // ---------------------------------------------------------------- the score at every sample

  const score = new Float32Array(n)
  const lively = new Uint8Array(n), dynamic = new Uint8Array(n)
  const patienceAt = (k: number) => profile.patience * (1 + Math.min(1, stretchMotion[k] / T.motionLively))
  const window = ticks(T.dynamicsSeconds)
  for (let k = 0; k < n; k++) {
    const age = (since[k] * dt) / patienceAt(k)
    let s = age <= 1 ? T.freshScore - (T.freshScore - T.patienceScore) * age
      : Math.max(T.staleFloor, T.patienceScore - T.staleSlope * (age - 1))
    const m = motion[k]
    if (!Number.isNaN(m)) {
      if (m < T.motionStill) s += T.motionStillLoss
      else s += T.motionGain * Math.min(1, m / T.motionLively)
      lively[k] = m >= T.motionLively ? 1 : 0
    }
    if (silent[k]) { if (silentRun[k] * dt >= profile.deadAir) s += T.deadAirScore }
    else if (!Number.isNaN(loud[k])) {
      s += T.soundScore
      let lo = loud[k], hi = loud[k]
      for (let j = Math.max(0, k - window); j < k; j++) if (loud[j] >= T.silenceDb) { lo = Math.min(lo, loud[j]); hi = Math.max(hi, loud[j]) }
      if (hi - lo >= T.dynamicsDb) { s += T.dynamicsScore; dynamic[k] = 1 }
    }
    if (text[k]) s += T.textScore
    if (blackRun[k] * dt >= T.blackSeconds) s += T.blackScore
    if (metronome[k]) s += T.sameLengthScore
    if (jump[k]) s += T.jumpScore
    score[k] = clamp(s)
  }

  // ---------------------------------------------------------------- the start, the ending, the worst hole

  const hookEnd = Math.min(n, ticks(T.hookSeconds))
  const share = (f: (k: number) => boolean) => { let c = 0; for (let k = 0; k < hookEnd; k++) if (f(k)) c++; return c / hookEnd }
  const hookHas = [
    share(k => lively[k] === 1) >= 0.5 ? 'movement' : '',
    share(k => loud[k] >= T.silenceDb) >= 0.6 ? 'sound' : '',
    share(k => text[k] === 1) >= 0.4 ? 'a title' : '',
    starts.some(k => k > 0 && k <= hookEnd) ? 'a cut or something new' : '',
  ].filter(Boolean)
  // With the start not measured yet, a weak hook would be a guess.
  let hookUnknown = false
  for (let k = 0; k < hookEnd; k++) if (deaf[k] || Number.isNaN(motion[k])) hookUnknown = true
  let hookTerm: number = T.hookByCount[hookHas.length] * profile.hookWeight
  if (hookUnknown) hookTerm = Math.max(0, hookTerm)

  let deadLength = 0, deadAt = 0
  for (let k = 0; k < n; k++) if (deadRun[k] > deadLength) { deadLength = deadRun[k]; deadAt = k }
  const deadSeconds = deadLength * dt
  const deadTerm = deadSeconds >= profile.deadAir
    ? Math.max(T.deadFloor, -T.deadSlope * Math.max(0, deadSeconds / profile.patience - T.deadAllow)) : 0

  let tail = 0
  while (tail < n && (stillMute[n - 1 - tail] || black[n - 1 - tail])) tail++
  const tailSeconds = tail * dt
  const endStart = Math.max(0, n - Math.min(ticks(T.endSeconds), Math.ceil(n / 4)))
  let endTerm = 0, loops = false, liveEnd = false
  if (tailSeconds >= T.deadTailSeconds) endTerm = Math.max(T.deadTailFloor, T.deadTailPerSecond * tailSeconds)
  else {
    let moving = 0
    for (let k = endStart; k < n; k++) if (lively[k] || dynamic[k]) moving++
    if (moving >= (n - endStart) / 2) { liveEnd = true; endTerm += T.liveEndScore }
    const shots = spans.filter(s => s.placed.lane === 0)
    const first = shots[0]?.placed.clip as StoryItem, last = shots[shots.length - 1]?.placed.clip as StoryItem
    if (filmKind(p, seconds) !== 'long film' && shots.length > 1 && first.kind === 'media' && last.kind === 'media' &&
        first.assetId === last.assetId && !continues(last, first) && Math.abs(last.start - first.start) / fps <= T.loopSeconds) {
      loops = true
      endTerm += T.loopScore
    }
  }

  // ---------------------------------------------------------------- the whole film and the curve

  const tau = Math.max(T.earlyMinSeconds, seconds * T.earlyShare)
  const sumW = new Float64Array(n + 1), sumS = new Float64Array(n + 1)
  for (let k = 0; k < n; k++) {
    const w = 1 + T.earlyBoost * Math.exp(-(k * dt) / tau)
    sumW[k + 1] = sumW[k] + w
    sumS[k + 1] = sumS[k] + w * score[k]
  }
  const W = sumW[n], S = sumS[n]
  const total = round(clamp(S / W + hookTerm + deadTerm + endTerm), 1)

  const perSecond = ticks(1)
  const curve: number[] = []
  for (let t = 0; t < Math.ceil(seconds - 1e-6); t++) {
    const a = Math.max(0, (t - 1) * perSecond), b = Math.min(n, (t + 2) * perSecond)
    let sum = 0
    for (let k = a; k < b; k++) sum += score[k]
    let v = sum / Math.max(1, b - a)
    if (t < T.hookSeconds) v += hookTerm
    const k = t * perSecond
    if (deadTerm && deadRun[Math.min(n - 1, k)] === deadLength) v += deadTerm
    if (k >= endStart) v += endTerm
    curve.push(round(clamp(v), 1))
  }

  // ---------------------------------------------------------------- clip by clip

  const outer = placed.map(span)
  const story = outer.filter(s => s.placed.lane === 0)
  const firstId = story[0]?.placed.clip.id, lastId = story[story.length - 1]?.placed.clip.id
  const deadId = deadTerm ? story.find(s => deadAt < s.b && deadAt + deadLength > s.a &&
    Math.min(s.b, deadAt + deadLength) - Math.max(s.a, deadAt) >= Math.min(s.b - s.a, deadLength) / 2)?.placed.clip.id : undefined

  const stars: { grade: ClipGrade; level: number }[] = []
  const clips: ClipGrade[] = outer.map(({ placed: here, a, b }, i) => {
    const { clip, lane } = here
    const bad: [number, string][] = [], good: string[] = []
    const parts = own[i]
    const heard = parts.filter(s => s.placed.clip.kind !== 'gap')
    const soundOnly = heard.length > 0 && heard.every(s => soundAlone(s.placed))
    const measured = parts.every(s => s.placed.clip.kind !== 'media' || !!analysisOf(s.placed.clip))
    const wc = sumW[b] - sumW[a], sc = sumS[b] - sumS[a]
    let level = sc / wc
    // How the film's eval changes because of this clip: without it, for a storyline clip that is not most of the film.
    let delta = lane !== 0 ? (sc - (S / W) * wc) / W : wc <= W / 2 ? S / W - (S - sc) / (W - wc) : sc / W
    let strengths = 0, moves = false

    const longest = (run: Int32Array) => {
      let len = 0, at = a
      for (let k = a; k < b; k++) if (run[k] > len) { len = run[k]; at = k }
      while (at > 0 && len && run[at - 1]) at--
      return { seconds: len * dt, from: at * dt, inside: len > 0 }
    }

    if (soundOnly) {
      level = 0
      delta = 0
      if (jump[a]) {
        level = T.jumpScore
        delta = (T.jumpScore * (sumW[Math.min(n, a + perSecond)] - sumW[a])) / W
        bad.push([2, `This is ${jump[a].toFixed(0)} dB louder than the rest of the film: turn it down`])
      }
    } else {
      if (clip.id === firstId) {
        level += hookTerm
        delta += hookTerm
        const window = `in the first ${secs(hookEnd * dt)}`
        if (hookHas.length >= 3) { good.push(`Strong start: ${hookHas.join(', ')} ${window}`); strengths++ }
        else if (hookTerm < 0) bad.push([-hookTerm + 1, hookHas.length ? `Slow start: only ${hookHas[0]} ${window}` : `Slow start: no movement, sound, title or cut ${window}`])
      }
      if (clip.id === deadId) {
        level += deadTerm
        delta += deadTerm
      }
      if (clip.id === lastId) {
        level += endTerm
        delta += endTerm
        if (tailSeconds >= T.deadTailSeconds) bad.push([-endTerm + 1, `The film ends on ${secs(tailSeconds)} where nothing happens`])
        if (loops) { good.push('The end loops back to the first shot'); strengths++ }
        else if (liveEnd) good.push('Ends with energy')
      }

      const dead = longest(deadRun)
      if (dead.inside && dead.seconds >= profile.deadAir)
        bad.push([4 + dead.seconds, `${secs(dead.seconds)} of dead air: silent and still, from ${clock(dead.from)}. Cut it out or add sound`])
      const quiet = longest(silentRun)
      if (quiet.inside && quiet.seconds >= profile.deadAir && !(dead.seconds >= quiet.seconds - dt / 2))
        bad.push([3 + quiet.seconds / 10, `${secs(quiet.seconds)} of silence from ${clock(quiet.from)}. Add sound or cut it shorter`])
      const dark = longest(blackRun)
      if (dark.inside && dark.seconds >= T.blackSeconds) bad.push([4, `${secs(dark.seconds)} of black screen from ${clock(dark.from)}. Cover it or cut it`])

      let stale = 0, from = 0, frozen = 0, frozenRun = 0, staleTicks = 0, moving = 0, known = 0, words = 0, ruled = 0, varied = 0, sum = 0
      let lo = 0, hi = -90
      for (let k = a; k < b; k++) {
        const past = (since[k] * dt) > patienceAt(k)
        if (past) { staleTicks++; if (stretch[k] > stale) { stale = stretch[k]; from = k - since[k] } }
        if (!Number.isNaN(motion[k])) { known++; sum += motion[k]; if (lively[k]) moving++; frozenRun = motion[k] < T.motionStill ? frozenRun + 1 : 0; frozen = Math.max(frozen, frozenRun) }
        if (text[k]) words++
        if (metronome[k]) ruled++
        if (dynamic[k]) varied++
        if (loud[k] >= T.silenceDb) { lo = Math.min(lo, loud[k]); hi = Math.max(hi, loud[k]) }
      }
      const len = b - a
      if (stale) bad.push([2 + (staleTicks / len) * 2, `Nothing new on screen for ${secs(stale * dt)} (no cut or new text) from ${clock(from * dt)}. Cut to something else or add words`])
      else if (known && frozen * dt >= 2 && (clip.kind === 'media' || clip.kind === 'compound')) bad.push([1, `The picture stands still for ${secs(frozen * dt)}`])
      if (jump[a]) bad.push([2.5, `The sound jumps ${Math.abs(jump[a]).toFixed(0)} dB ${jump[a] > 0 ? 'louder' : 'quieter'} at this cut: bring the volumes closer`])
      if (ruled > len / 2) bad.push([1.5, `${T.sameLengthShots} or more shots in a row last the same time: it feels like a metronome`])

      if (known && moving > known / 2) { good.push(`Lots of movement: ${(sum / known / T.motionLively).toFixed(1)} times what counts as lively`); strengths++; moves = true }
      if (words >= len * 0.4) { good.push(`Words on screen for ${secs(words * dt)}`); strengths++ }
      if (varied > len / 2 && hi - lo >= T.dynamicsDb) { good.push(`The sound rises and falls by ${(hi - lo).toFixed(0)} dB`); strengths++ }
      if (!stale && len * dt <= profile.patience && !bad.some(x => x[0] > 0)) { good.push(`Quick: on screen for ${secs(clip.duration / fps)}`); strengths++ }
    }
    if (!measured) bad.push([0, 'Sound and movement are not measured yet'])

    level = clamp(level)
    delta = round(clamp(delta))
    const faults = bad.filter(x => x[0] > 0).length
    const g: ClipGrade['grade'] =
      faults && level <= T.blunderAt ? 'blunder'
      : faults && (level < T.slowAt || (delta <= T.slowDelta && level < T.goodAt / 2)) ? 'slow'
      : !soundOnly && measured && level >= T.goodAt && bad.every(x => x[0] < 2) ? 'good'
      : 'ok'
    const reasons = [...bad.sort((x, y) => y[0] - x[0]).map(x => x[1]), ...good].slice(0, 3)
    const grade: ClipGrade = { clipId: clip.id, grade: g, delta, reasons }
    if (g === 'good' && !faults && level >= T.brilliantAt && strengths >= T.brilliantStrengths &&
        (moves || text.subarray(a, b).includes(1)) && (b - a) * dt >= T.brilliantSeconds) stars.push({ grade, level: level + strengths })
    return grade
  })

  // !! is rare: the best few only.
  const allowed = Math.floor(clips.length * T.brilliantShare + 0.4)
  for (const s of stars.sort((x, y) => y.level - x.level).slice(0, allowed)) s.grade.grade = 'brilliant'

  return { eval: total, white: whiteOf(total), curve, clips, partial }
}
