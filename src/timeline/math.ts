/** The timeline's arithmetic: where things are, where a drag lands, what snaps. No DOM, so it is all tested. */
import { rollEdit, setKey, slipClip } from '../core/craft'
import * as ops from '../core/ops'
import { localFrames } from '../core/retime'
import type { Clip, Id, KeyProp, Project, StoryItem } from '../core/types'
import { MAX_DB, MIN_DB, moveKeys } from '../ui/controls'

/** Empty pixels before frame 0. */
export const PAD = 12
export const SNAP_PX = 8
export const STORY_H = 76
export const UP_H = 46
export const DOWN_H = 38

export const xOf = (frame: number, ppf: number) => PAD + frame * ppf
export const frameAt = (x: number, ppf: number) => (x - PAD) / ppf

// ---------------------------------------------------------------- vertical layout

export interface Layout { storyTop: number; height: number }

/** The storyline sits in the middle, with room for one more lane on each side than is in use. It moves up when the lanes below it need the space. */
export function layoutFor(p: Project, viewHeight: number): Layout {
  let up = 0, down = 0
  for (const i of p.storyline) for (const c of i.connected) { up = Math.max(up, c.lane); down = Math.max(down, -c.lane) }
  const above = (up + 1) * UP_H + 4, below = (down + 1) * DOWN_H + 4
  const storyTop = Math.max(above, Math.min(Math.floor((viewHeight - STORY_H) / 2), viewHeight - STORY_H - below))
  return { storyTop, height: Math.max(viewHeight, storyTop + STORY_H + below) }
}

export const laneTop = (l: Layout, lane: number) =>
  lane === 0 ? l.storyTop : lane > 0 ? l.storyTop - lane * UP_H : l.storyTop + STORY_H + (-lane - 1) * DOWN_H + 6
export const laneHeight = (lane: number) => (lane === 0 ? STORY_H : lane > 0 ? UP_H - 6 : DOWN_H - 6)

export function laneAt(l: Layout, y: number): number {
  if (y < l.storyTop) return Math.ceil((l.storyTop - y) / UP_H)
  if (y <= l.storyTop + STORY_H) return 0
  return -Math.ceil((y - l.storyTop - STORY_H) / DOWN_H)
}

/** A clip can go one lane past the ones in use, no further: a drag must not leave empty lanes that push the storyline away. */
export function clampLane(p: Project, lane: number, moving: Id[]): number {
  let up = 1, down = -1
  for (const c of ops.placeAll(p)) if (!moving.includes(c.clip.id)) { up = Math.max(up, c.lane + 1); down = Math.min(down, c.lane - 1) }
  return Math.max(down, Math.min(up, lane))
}

// ---------------------------------------------------------------- snapping

export function nearestSnap(points: number[], frame: number, tolerance: number): number | null {
  let best: number | null = null
  for (const p of points) if (Math.abs(p - frame) <= tolerance && (best === null || Math.abs(p - frame) < Math.abs(best - frame))) best = p
  return best
}

/** Snap a moving clip by whichever of its two edges is closer to a point. `line` is where to draw the yellow line. */
export function snapSpan(points: number[], start: number, duration: number, tolerance: number): { start: number; line: number | null } {
  const a = nearestSnap(points, start, tolerance)
  const b = nearestSnap(points, start + duration, tolerance)
  if (a !== null && (b === null || Math.abs(a - start) <= Math.abs(b - start - duration))) return { start: a, line: a }
  return b !== null ? { start: b - duration, line: b } : { start, line: null }
}

// ---------------------------------------------------------------- moving

/**
 * The cut a dragged clip lands on, as an index in the storyline before the move: before the clip the pointer is over when
 * it is in its left half, after it in the right half. Judged where the clips stood before the drag, so nothing flickers.
 */
export function storyIndexFor(p: Project, moving: Id[], pointer: number): number {
  let at = 0
  for (let i = 0; i < p.storyline.length; i++) {
    const item = p.storyline[i]
    if (pointer < at + item.duration * (moving.includes(item.id) ? 1 : 0.5)) return i
    at += item.duration
  }
  return p.storyline.length
}

function moveBlock(p: Project, ids: Id[], index: number): Project {
  const block = p.storyline.filter(i => ids.includes(i.id)).map(i => i.id)
  const anchor = p.storyline.slice(index).find(i => !block.includes(i.id))?.id
  let q = p
  for (const id of block) {
    const to = anchor ? q.storyline.findIndex(i => i.id === anchor) : q.storyline.length
    q = ops.moveToStoryline(q, id, to)
  }
  return q.storyline.every((item, i) => item.id === p.storyline[i].id) ? p : q
}

/**
 * Where a drag of the clips `ids` puts them, when the grabbed one's left edge is at frame `left` over lane `lane`, and
 * the pointer at frame `pointer`.
 * Always worked out from the project as it was when the drag began.
 */
export function moveDrag(base: Project, ids: Id[], grabbed: Id, lane: number, left: number, pointer = left): Project {
  const placed = ops.placeAll(base)
  const g = placed.find(c => c.clip.id === grabbed)
  if (!g) return base
  left = Math.max(0, Math.round(left))
  const sound = ops.isSound(base, g.clip)
  if (sound && g.lane !== 0 && lane >= 0) lane = -1
  const group = placed.filter(c => c.clip.id === grabbed || ids.includes(c.clip.id))

  if (lane === 0) {
    if (g.lane !== 0) return ops.moveToStoryline(base, grabbed, storyIndexFor(base, [], pointer))
    const block = group.filter(c => c.lane === 0).map(c => c.clip.id)
    return moveBlock(base, block, storyIndexFor(base, block, pointer))
  }

  if (g.lane === 0 && g.clip.kind === 'gap') return base
  const same = group.filter(c => (c.lane === 0) === (g.lane === 0) && c.clip.kind !== 'gap')
  if (same.length === 1) return ops.moveToLane(base, grabbed, left, lane)

  const dt = left - g.at
  const dl = g.lane === 0 ? 0 : lane - g.lane
  if (g.lane !== 0 && !dt && !dl) return base
  let q = ops.deleteClips(base, same.map(c => c.clip.id), g.lane === 0)
  for (const c of same) {
    let to = g.lane === 0 ? lane : c.lane + dl
    if (to === 0 || (ops.isSound(base, c.clip) && to > 0)) to = c.lane || lane
    q = ops.connectClip(q, c.clip, Math.max(0, c.at + dt), to)
  }
  return q
}

// ---------------------------------------------------------------- trimming

export interface Trim {
  project: Project
  /** How far the edge really moved, in frames. */
  delta: number
  /** How much longer (+) or shorter (-) the clip got. */
  change: number
  /** True when the file has no more picture or sound in that direction. */
  limit: boolean
}

export function trimDrag(base: Project, id: Id, edge: 'start' | 'end', delta: number): Trim {
  const project = ops.trimClip(base, id, edge, delta)
  const before = ops.findPlaced(base, id)!.clip
  const change = (ops.findPlaced(project, id)?.clip.duration ?? before.duration) - before.duration
  const moved = edge === 'end' ? change : -change
  const total = localFrames(base, before)
  let limit = false
  if (total !== Infinity && moved !== delta) {
    limit = edge === 'end' ? delta > 0 && before.start + before.duration + moved >= total : delta < 0 && before.start + moved <= 0
  }
  return { project, delta: moved, change, limit }
}

/**
 * A drag with the trim tool: roll the cut after clip `id`, or slip `id`. `delta` is how far the pointer moved, in frames.
 * Slipping drags the film itself, so a drag to the right shows an earlier part.
 */
export function toolDrag(base: Project, id: Id, mode: 'roll' | 'slip', delta: number): Trim {
  const project = mode === 'roll' ? rollEdit(base, id, delta) : slipClip(base, id, -delta)
  const was = ops.findPlaced(base, id)!.clip, is = ops.findPlaced(project, id)?.clip ?? was
  const moved = mode === 'roll' ? is.duration - was.duration : was.start - is.start
  return { project, delta: moved, change: moved, limit: moved !== delta }
}

/** Comma and period on the chosen edit. */
export const nudgeEdge = (p: Project, e: { id: Id; edge: 'start' | 'end'; mode?: 'roll' | 'slip' }, by: number) =>
  e.mode ? toolDrag(p, e.id, e.mode, by).project : ops.trimClip(p, e.id, e.edge, by)

/** The storyline clip whose end is the cut on this side of `id`: what the trim tool rolls there. Null when there is no cut. */
export function cutAt(p: Project, id: Id, side: 'start' | 'end'): Id | null {
  const i = p.storyline.findIndex(x => x.id === id)
  if (i < 0 || !p.storyline[side === 'start' ? i - 1 : i + 1]) return null
  return p.storyline[side === 'start' ? i - 1 : i].id
}

/** Whether there is another part of the source to slip to. */
export function canSlip(p: Project, c: Clip): boolean {
  const total = localFrames(p, c)
  return total !== Infinity && total > c.duration
}

/** Frames a trimmed edge may snap to: nothing that moves along with the trim. */
export function trimSnapPoints(p: Project, id: Id, edge: 'start' | 'end'): number[] {
  const i = p.storyline.findIndex(x => x.id === id)
  const moving = [id]
  if (i !== -1 && edge === 'end') {
    moving.push(...p.storyline[i].connected.map(c => c.id))
    for (const item of p.storyline.slice(i + 1)) moving.push(item.id, ...item.connected.map(c => c.id))
  }
  return ops.snapPoints(p, moving)
}

// ---------------------------------------------------------------- keyframes and volume
// These give an edit, not a project: it is done on the film as it is when the drag ends, because in a room someone else may
// have changed the same clip meanwhile. `was` is the clip as it was when the drag began.

export const louder = (db: number, by: number) => Math.max(MIN_DB, Math.min(MAX_DB, Math.round((db + by) * 10) / 10))

/** Drag a keyframe from frame `from` of the clip to `to`; on the volume line also to a `level`. */
export const keyDrag = (was: Clip, props: KeyProp[], from: number, to: number, level?: number) => (p: Project): Project => {
  const clip = ops.findPlaced(p, was.id)?.clip
  if (!clip) return p
  // Frames are counted from the clip's first one, which a trim moves.
  const by = was.start - clip.start
  const there = Math.max(0, Math.min(clip.duration - 1, to + by))
  const moved = moveKeys(p, was.id, props, from + by, there)
  return level === undefined ? moved : setKey(moved, was.id, 'volumeDb', there, level)
}

/** Drag the volume line by so many dB. With keyframes the whole line moves, so its shape stays. */
export const volumeDrag = (was: Clip, by: number) => (p: Project): Project => {
  const clip = ops.findPlaced(p, was.id)?.clip
  if (!clip) return p
  const keys = clip.keys?.volumeDb
  return ops.updateClip(p, was.id, keys
    ? { keys: { ...clip.keys, volumeDb: keys.map(k => ({ ...k, value: louder(k.value, by) })) } }
    : { volumeDb: louder(was.keys?.volumeDb ? clip.volumeDb : was.volumeDb, by) })
}

// ---------------------------------------------------------------- playhead keys

/** Up and Down: the previous or next cut of the storyline. */
export function nextCut(p: Project, frame: number, dir: 1 | -1): number {
  const cuts = new Set([0, ops.projectDuration(p)])
  let at = 0
  for (const i of p.storyline) { at += i.duration; cuts.add(at) }
  const sorted = [...cuts].sort((a, b) => a - b)
  return (dir > 0 ? sorted.find(c => c > frame) : sorted.findLast(c => c < frame)) ?? frame
}

/** J, K and L. Each press of J or L in the same direction doubles the speed, up to 8x. */
export function shuttle(rate: number, key: 'j' | 'k' | 'l'): number {
  if (key === 'k') return 0
  const dir = key === 'l' ? 1 : -1
  return Math.sign(rate) === dir ? dir * Math.min(8, Math.abs(rate) * 2) : dir
}

/** Cmd+B: cut the selected clips under the playhead; with none there, the storyline. */
export function bladeAt(p: Project, frame: number, selection: Id[]): Project {
  const under = ops.placeAll(p).filter(c => selection.includes(c.clip.id) && c.at < frame && frame < c.at + c.clip.duration)
  if (!under.length) return ops.blade(p, frame)
  return under.reduce((q, c) => ops.blade(q, frame, c.clip.id), p)
}

// ---------------------------------------------------------------- clipboard

export interface Copied { clip: Clip | StoryItem; at: number; lane: number }

export function copyClips(p: Project, ids: Id[]): Copied[] {
  const chosen = ops.placeAll(p).filter(c => ids.includes(c.clip.id) && !(c.hostId && ids.includes(c.hostId)))
  if (!chosen.length) return []
  const first = Math.min(...chosen.map(c => c.at))
  return chosen.sort((a, b) => a.at - b.at).map(c => ({ clip: c.clip, at: c.at - first, lane: c.lane }))
}

export interface Pasted { project: Project; ids: Id[]; end: number }

const fresh = <T extends Clip>(c: T): T => {
  const { transition: _t, ...rest } = c as Clip as StoryItem
  return { ...rest, id: ops.newId(), ...(rest.connected && { connected: rest.connected.map(k => ({ ...k, id: ops.newId() })) }) } as unknown as T
}

/** Cmd+V inserts into the storyline at the playhead (sound stays connected); Option+V connects everything there. */
export function paste(p: Project, copied: Copied[], frame: number, connected: boolean): Pasted {
  // Media and compound clips belong to their project: what another one does not have cannot be pasted into it.
  const usable = copied.filter(c => (!c.clip.assetId || p.assets[c.clip.assetId]) && (!c.clip.compoundId || p.compounds?.[c.clip.compoundId]))
  // A connected clip cannot carry others, so what hung on it is connected by itself. An empty gap has nothing to connect.
  const flat = connected ? usable.flatMap(c => [c, ...((c.clip as StoryItem).connected ?? []).map(k => ({ clip: k as Clip, at: c.at + k.offset, lane: k.lane }))]).filter(c => c.clip.kind !== 'gap') : usable
  const all = flat.map(c => ({ ...c, clip: fresh(c.clip) }))
  if (!all.length) return { project: p, ids: [], end: frame }
  const story = connected ? [] : all.filter(c => !(c.lane !== 0 && ops.isSound(p, c.clip)))
  let q = story.length ? ops.insertClips(p, story.map(c => c.clip), frame) : p
  for (const c of all) {
    if (story.includes(c)) continue
    const below = ops.isSound(p, c.clip)
    q = ops.connectClip(q, c.clip, frame + c.at, c.lane || (below ? -1 : 1))
  }
  const ids = all.map(c => c.clip.id)
  const end = Math.max(...ops.placeAll(q).filter(c => ids.includes(c.clip.id)).map(c => c.at + c.clip.duration))
  return { project: q, ids, end }
}

// ---------------------------------------------------------------- ruler and zoom

const SECONDS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600]

/** Frames between labelled ticks, so that labels never crowd, and between the small ticks. Every whole second has a tick once there is room. */
export function tickStep(ppf: number, base: number, minPx = 90): { major: number; minor: number } {
  // Only parts that fill a second: at 24 frames, ticks every 5 would miss the seconds.
  const steps = [...[1, 2, 5, 10, 15, 4, 12, 25, 30].filter(s => s < base && base % s === 0), ...SECONDS.map(s => s * base)].sort((a, b) => a - b)
  const major = steps.find(s => s * ppf >= minPx) ?? steps[steps.length - 1]
  const minor = steps.find(s => major % s === 0 && s * ppf >= 7) ?? major
  return { major, minor }
}

export const MIN_ZOOM = 0.02
export const MAX_ZOOM = 40
export const zoomToSlider = (ppf: number) => Math.log(ppf / MIN_ZOOM) / Math.log(MAX_ZOOM / MIN_ZOOM)
export const sliderToZoom = (v: number) => MIN_ZOOM * (MAX_ZOOM / MIN_ZOOM) ** v
