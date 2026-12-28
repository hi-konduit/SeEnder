/** The finer edits: keyframes, speed, roll, slip and compound clips. Pure, like ops.ts. */
import { mapKeys, shiftKeys, valueAt } from './animate'
import { asConnected, connectClip, cutAfter, findPlaced, freeLane, gapItem, isSound, laterStart, newId, placeAll, startOf, updateClip, withStory } from './ops'
import { assetFrames, localFrames, sourceTime, speedParts } from './retime'
import type { Clip, ConnectedClip, Ease, Id, Key, KeyProp, PlacedClip, Project, Retime, StoryItem } from './types'

/** Replace one clip wherever it is. */
function change(p: Project, id: Id, fn: <T extends Clip>(c: T) => T): Project {
  return withStory(p, p.storyline.map(i => i.id === id ? fn(i)
    : i.connected.some(c => c.id === id) ? { ...i, connected: i.connected.map(c => c.id === id ? fn(c) : c) } : i))
}

// ---------------------------------------------------------------- keyframes

/** Set a keyframe `frame` frames into the clip. The first one of a property starts its animation. */
export function setKey(p: Project, id: Id, prop: KeyProp, frame: number, value?: number, ease?: Ease): Project {
  const c = findPlaced(p, id)?.clip
  if (!c || c.kind === 'gap') return p
  const at = c.start + Math.round(frame)
  const list = c.keys?.[prop] ?? []
  const old = list.find(k => k.at === at)
  const key: Key = { at, value: value ?? valueAt(c, prop, frame), ease: ease ?? old?.ease ?? 'smooth' }
  if (old && old.value === key.value && old.ease === key.ease) return p
  return updateClip(p, id, { keys: { ...c.keys, [prop]: [...list.filter(k => k.at !== at), key].sort((a, b) => a.at - b.at) } })
}

/** Remove one keyframe, or all of a property. What was last seen at `frame` becomes the plain value when none is left. */
export function removeKey(p: Project, id: Id, prop: KeyProp, frame: number, all = false): Project {
  const c = findPlaced(p, id)?.clip
  const list = c?.keys?.[prop]
  if (!c || !list) return p
  const left = all ? [] : list.filter(k => k.at !== c.start + Math.round(frame))
  if (left.length === list.length) return p
  if (left.length) return updateClip(p, id, { keys: { ...c.keys, [prop]: left } })
  const { [prop]: _, ...others } = c.keys!
  const value = valueAt(c, prop, frame)
  return updateClip(p, id, {
    keys: Object.keys(others).length ? others : undefined,
    ...(prop === 'opacity' || prop === 'volumeDb' ? { [prop]: value } : { transform: { ...c.transform, [prop]: value } }),
  })
}

/** What a slider does: a keyframe at `frame` when the property is animated, its plain value otherwise. */
export function setValue(p: Project, id: Id, prop: KeyProp, frame: number, value: number): Project {
  const c = findPlaced(p, id)?.clip
  if (!c || valueAt(c, prop, frame) === value) return p
  if (c.keys?.[prop]) return setKey(p, id, prop, frame, value)
  return updateClip(p, id, prop === 'opacity' || prop === 'volumeDb' ? { [prop]: value } : { transform: { ...c.transform, [prop]: value } })
}

/** Set many keyframes of a property at once, in place of those it had. Frames count from the clip's first one. */
export function setKeys(p: Project, id: Id, prop: KeyProp, keys: { frame: number; value: number; ease?: Ease }[]): Project {
  const c = findPlaced(p, id)?.clip
  if (!c || c.kind === 'gap' || !keys.length) return p
  const list = new Map(keys.map(k => [c.start + Math.round(k.frame), k]))
  return updateClip(p, id, {
    keys: { ...c.keys, [prop]: [...list].sort(([a], [b]) => a - b).map(([at, k]) => ({ at, value: k.value, ease: k.ease ?? 'linear' })) },
  })
}

// ---------------------------------------------------------------- speed

export const MIN_RATE = 0.05, MAX_RATE = 20
const clampRate = (r: number) => Math.sign(r) * Math.max(MIN_RATE, Math.min(MAX_RATE, Math.abs(r)))

/** Whether the speed of this clip can change: a file that plays. */
export const canRetime = (p: Project, c: Clip) =>
  c.kind === 'media' && !!c.assetId && !!p.assets[c.assetId] && p.assets[c.assetId].kind !== 'image'

/** The part of the file a clip uses, in frames, lowest first. */
function usedSource(c: Clip): [number, number] {
  const ends = speedParts(c).flatMap(s => [s.source, s.source + s.rate * (s.to - s.from)])
  return [Math.min(...ends), Math.max(...ends)]
}

/** Give a clip another speed map. Its keyframes and what hangs on it keep their place in the picture. */
function retimed(p: Project, id: Id, retime: Retime | undefined, start: number, duration: number): Project {
  start = Math.max(0, start)
  const q = change(p, id, c => {
    const k = duration / c.duration
    const n = { ...mapKeys(c, at => start + Math.round((at - c.start) * k)), start, duration, fadeIn: Math.min(c.fadeIn, duration), fadeOut: Math.min(c.fadeOut, duration) }
    if (retime) n.retime = retime; else delete n.retime
    // Two keyframes can land on the same frame of a much faster clip; the later one stays.
    if (n.keys) n.keys = Object.fromEntries(Object.entries(n.keys).map(([prop, list]) => [prop, list.filter((x, i) => x.at !== list[i + 1]?.at)]))
    const hung = (n as unknown as StoryItem).connected
    if (hung) (n as unknown as StoryItem).connected = hung.map(h => ({ ...h, offset: Math.round(h.offset * k) }))
    return n
  })
  return relane(q, id)
}

/** A connected clip that grew may now cover its neighbour: it moves to a free lane. So do those on a storyline clip whose places changed. */
function relane(p: Project, id: Id): Project {
  const placed = findPlaced(p, id)
  if (!placed) return p
  const moved = placed.lane ? [id] : (placed.clip as StoryItem).connected.map(c => c.id)
  return moved.reduce((q, m) => {
    const { at, lane, clip } = findPlaced(q, m)!
    const hit = placeAll(q).some(c => c.lane === lane && c.clip.id !== m && c.at < at + clip.duration && at < c.at + c.clip.duration)
    return hit ? change(q, m, c => ({ ...c, lane: freeLane(q, at, clip.duration, lane < 0, [m], lane) })) : q
  }, p)
}

/** One speed for the whole clip: 0.5 is slow motion, 2 is double, below 0 plays backwards. The clip keeps its part of the file. */
export function setSpeed(p: Project, id: Id, rate: number, keepPitch?: boolean): Project {
  const c = findPlaced(p, id)?.clip
  if (!c || !canRetime(p, c) || !rate || !Number.isFinite(rate)) return p
  rate = clampRate(rate)
  const pitch = keepPitch ?? c.retime?.keepPitch ?? true
  const total = assetFrames(p.assets[c.assetId!], p.settings.fps)
  const [lo, hi] = usedSource(c)
  const r = Math.abs(rate)
  if (rate === 1) {
    const start = Math.min(Math.round(lo), total - 1)
    return c.retime ? retimed(p, id, undefined, start, Math.max(1, Math.min(Math.round(hi - lo), total - start))) : p
  }
  const end = total / r
  const points = rate > 0 ? [{ at: 0, source: 0 }, { at: end, source: total }] : [{ at: 0, source: total }, { at: end, source: 0 }]
  const local = Math.max(1, Math.floor(end + 1e-6))
  const start = Math.min(Math.round((rate > 0 ? lo : total - hi) / r), local - 1)
  const duration = Math.max(1, Math.min(Math.round((hi - lo) / r), local - start))
  const now = c.retime
  if (now?.keepPitch === pitch && c.start === start && c.duration === duration && JSON.stringify(now.points) === JSON.stringify(points)) return p
  return retimed(p, id, { points, keepPitch: pitch }, start, duration)
}

/** Different speeds one after another. `share` is how much of the clip's part of the file each one plays; together 1. */
export function setSpeeds(p: Project, id: Id, parts: { share: number; rate: number }[], keepPitch?: boolean): Project {
  const c = findPlaced(p, id)?.clip
  if (!c || !canRetime(p, c) || !parts.length || parts.some(s => !(s.share > 0) || !(s.rate > 0))) return p
  const [lo, hi] = usedSource(c)
  // All of it is one held frame: there is nothing to play faster or slower.
  if (hi - lo < 1e-6) return p
  const total = assetFrames(p.assets[c.assetId!], p.settings.fps)
  const all = parts.reduce((n, s) => n + s.share, 0)
  const rates = parts.map(s => clampRate(s.rate))
  // The unused source before and after plays at the speed beside it, so the clip can still be trimmed longer.
  const points = [{ at: 0, source: 0 }]
  if (lo > 0) points.push({ at: lo / rates[0], source: lo })
  const start = points.at(-1)!.at
  parts.forEach((s, i) => {
    const { at, source } = points.at(-1)!
    const length = (s.share / all) * (hi - lo)
    points.push({ at: at + length / rates[i], source: source + length })
  })
  const end = points.at(-1)!.at
  if (total - hi > 1e-6) points.push({ at: end + (total - hi) / rates.at(-1)!, source: total })
  const last = Math.floor(points.at(-1)!.at + 1e-6)
  const first = Math.max(0, Math.min(Math.round(start), last - 1))
  const duration = Math.max(1, Math.min(Math.round(end - start), last - first))
  return retimed(p, id, { points, keepPitch: keepPitch ?? c.retime?.keepPitch ?? true }, first, duration)
}

/** Final Cut's speed ramp: from one speed to another in even steps. */
export const speedRamp = (p: Project, id: Id, from: number, to: number, steps = 8): Project =>
  setSpeeds(p, id, Array.from({ length: steps }, (_, i) => ({ share: 1 / steps, rate: from * (to / from) ** (i / (steps - 1)) })))

/** Make a clip another length by playing all of it slower or faster: ramps, holds and reverse keep their shape. */
export function stretchClip(p: Project, id: Id, duration: number): Project {
  const c = findPlaced(p, id)?.clip
  if (!c || !canRetime(p, c)) return p
  const total = assetFrames(p.assets[c.assetId!], p.settings.fps)
  const rates = speedParts(c).map(s => Math.abs(s.rate)).filter(r => r > 1e-9)
  let k = Math.max(1, Math.round(duration)) / c.duration
  if (rates.length) k = Math.max(Math.max(...rates) / MAX_RATE, Math.min(k, Math.min(...rates) / MIN_RATE))
  let length = Math.max(1, Math.round(c.duration * k))
  k = length / c.duration
  if (length === c.duration) return p
  const points = (c.retime?.points ?? [{ at: 0, source: 0 }, { at: total, source: total }]).map(x => ({ at: x.at * k, source: x.source }))
  const start = Math.round(c.start * k)
  length = Math.max(1, Math.min(length, Math.floor(points.at(-1)!.at + 1e-6) - start))
  // Back at 100 % all the way through: an ordinary clip again.
  if (points.every((x, i) => !i || Math.abs((x.source - points[i - 1].source) / (x.at - points[i - 1].at) - 1) < 1e-6))
    return retimed(p, id, undefined, Math.round(points[0].source + start - points[0].at), length)
  return retimed(p, id, { points, keepPitch: c.retime?.keepPitch ?? true }, start, length)
}

/** Hold the picture at `frame` (from the clip's first) for a number of frames; the rest of the clip plays on after it. */
export function holdFrame(p: Project, id: Id, frame: number, length: number): Project {
  const c = findPlaced(p, id)?.clip
  frame = Math.round(frame); length = Math.round(length)
  if (!c || !canRetime(p, c) || frame < 0 || frame >= c.duration || length < 1) return p
  const total = assetFrames(p.assets[c.assetId!], p.settings.fps)
  const old = c.retime?.points ?? [{ at: 0, source: 0 }, { at: total, source: total }]
  const at = c.start + frame
  const source = sourceTime(c.retime, at)
  const points = [
    ...old.filter(k => k.at < at), { at, source }, { at: at + length, source },
    ...old.filter(k => k.at > at).map(k => ({ ...k, at: k.at + length })),
  ]
  const q = change(p, id, x => {
    const n = { ...mapKeys(x, k => (k > at ? k + length : k)), retime: { points, keepPitch: x.retime?.keepPitch ?? true }, duration: x.duration + length }
    const hung = (n as unknown as StoryItem).connected
    if (hung) (n as unknown as StoryItem).connected = hung.map(h => ({ ...h, offset: h.offset > frame ? h.offset + length : h.offset }))
    return n
  })
  return relane(q, id)
}

// ---------------------------------------------------------------- roll and slip

/** Move the cut after a storyline clip. The clips on both sides change, the film keeps its length. */
export function rollEdit(p: Project, id: Id, delta: number): Project {
  const i = p.storyline.findIndex(x => x.id === id)
  const a = p.storyline[i], b = p.storyline[i + 1]
  if (!a || !b) return p
  delta = Math.round(delta)
  delta = Math.max(1 - a.duration, Math.min(delta, b.duration - 1))
  delta = Math.min(delta, localFrames(p, a) - a.start - a.duration)
  if (localFrames(p, b) !== Infinity) delta = Math.max(delta, -b.start)
  if (!delta) return p
  const later: StoryItem = localFrames(p, b) !== Infinity || b.kind === 'compound' ? { ...b, start: b.start + delta } : shiftKeys(b, -delta)
  const items = [...p.storyline]
  const cut = a.duration + delta
  // What hangs on the two clips keeps its time, on whichever clip is now under it.
  const hung = [...a.connected, ...b.connected.map(c => ({ ...c, offset: c.offset + a.duration }))]
  items[i] = { ...a, duration: cut, fadeOut: Math.min(a.fadeOut, cut), connected: hung.filter(c => c.offset < cut) }
  items[i + 1] = {
    ...later, duration: b.duration - delta, fadeIn: Math.min(b.fadeIn, b.duration - delta),
    connected: hung.filter(c => c.offset >= cut).map(c => ({ ...c, offset: c.offset - cut })),
  }
  return withStory(p, items)
}

/** Show another part of the source in the same place: positive is later. */
export function slipClip(p: Project, id: Id, delta: number): Project {
  const c = findPlaced(p, id)?.clip
  if (!c) return p
  const total = localFrames(p, c)
  if (total === Infinity) return p
  delta = Math.max(-c.start, Math.min(Math.round(delta), total - c.start - c.duration))
  if (!delta) return p
  // The animation stays where it is on the timeline.
  return change(p, id, x => ({ ...shiftKeys(x, delta), start: x.start + delta }))
}

// ---------------------------------------------------------------- compound clips

const overlap = (a: PlacedClip, b: PlacedClip) => a.at < b.at + b.clip.duration && b.at < a.at + a.clip.duration

/**
 * What hangs on these storyline clips but cannot go into a compound with them: a clip that runs on past the end would be cut
 * off there, and a picture above one that stays outside would end up under it.
 */
function staysOut(p: Project, hosts: Set<Id>, end: number): Set<Id> {
  const hung = placeAll(p).filter(c => c.lane).sort((a, b) => Math.abs(a.lane) - Math.abs(b.lane))
  const picture = (c: PlacedClip) => !isSound(p, c.clip)
  const out: PlacedClip[] = []
  for (const c of hung)
    if (!hosts.has(c.hostId!) || c.at + c.clip.duration > end || (picture(c) && out.some(o => picture(o) && o.lane * c.lane > 0 && overlap(o, c)))) out.push(c)
  return new Set(out.filter(c => hosts.has(c.hostId!)).map(c => c.clip.id))
}

/** Make one clip of several. What hangs over the end stays connected outside, so that the film stays the same. Storyline clips take everything between them and all that hangs on them along. */
export function groupClips(p: Project, ids: Id[], name = 'Compound Clip'): { project: Project; id: Id | null } {
  const none = { project: p, id: null }
  const picked = placeAll(p).filter(c => ids.includes(c.clip.id) && c.clip.kind !== 'gap')
  if (!picked.length) return none
  const compoundId = newId()
  const make = (duration: number): Clip => ({
    ...gapItem(duration), id: newId(), kind: 'compound', name, compoundId,
  })
  const clean = (c: Clip): Clip => { const { connected: _, ...rest } = c as StoryItem; return rest }
  const story = p.storyline.map((x, i) => (picked.some(c => c.clip.id === x.id) ? i : -1)).filter(i => i >= 0)

  if (story.length) {
    const from = story[0], to = story.at(-1)!
    let inside = p.storyline.slice(from, to + 1)
    const { transition, ...last } = inside.at(-1)!
    inside = [...inside.slice(0, -1), last]
    const duration = inside.reduce((n, x) => n + x.duration, 0)
    const start = startOf(p, from)
    const stay = staysOut(p, new Set(inside.map(x => x.id)), start + duration)
    const out = placeAll({ ...p, storyline: inside }).filter(c => stay.has(c.clip.id))
    inside = inside.map(x => ({ ...x, connected: x.connected.filter(c => !stay.has(c.id)) }))
    const clip = clean(make(duration))
    const item: StoryItem = { ...clip, connected: out.map(c => asConnected(c.clip, c.lane, c.at)), ...(transition && { transition }) }
    const items = [...p.storyline.slice(0, from), item, ...p.storyline.slice(to + 1)]
    // Connected clips picked elsewhere stay where they are. A compound has no spare source, so dissolves into it are cut to fit.
    return { project: withStory({ ...p, compounds: { ...p.compounds, [compoundId]: { id: compoundId, name, storyline: inside } } }, items), id: item.id }
  }

  const at = Math.min(...picked.map(c => c.at))
  const end = Math.max(...picked.map(c => c.at + c.clip.duration))
  // Pictures sit above the inner gap and sound below, as they did.
  let inner: Project = { ...p, storyline: [gapItem(end - at)] }
  for (const c of picked) inner = connectClip(inner, c.clip, c.at - at, c.lane)
  const clip = clean(make(end - at))
  const lanes = picked.map(c => c.lane)
  const lane = lanes.some(l => l > 0) ? Math.min(...lanes.filter(l => l > 0)) : Math.max(...lanes)
  const gone = new Set(picked.map(c => c.clip.id))
  const rest = withStory({ ...p, compounds: { ...p.compounds, [compoundId]: { id: compoundId, name, storyline: inner.storyline } } },
    p.storyline.map(i => ({ ...i, connected: i.connected.filter(c => !gone.has(c.id)) })))
  return { project: connectClip(rest, clip, at, lane), id: clip.id }
}

/** The clips a compound shows: its storyline cut to the part in use, with new ids so that two copies never share one. */
function insideOf(p: Project, c: Clip): StoryItem[] {
  const storyline = c.compoundId ? p.compounds?.[c.compoundId]?.storyline : undefined
  if (!storyline) return []
  const cut = cutAfter({ ...p, storyline, markers: [] }, c.start + c.duration).storyline
  const items: StoryItem[] = []
  // What hangs on a clip before the part in use can still reach into it.
  let reaching: ConnectedClip[] = []
  let at = 0
  for (const x of cut) {
    const skip = Math.max(0, c.start - at)
    at += x.duration
    reaching.push(...x.connected.filter(k => k.offset + k.duration > skip).map((k): ConnectedClip => {
      const late = Math.max(0, skip - k.offset)
      return { ...(late ? { ...laterStart(k, late), duration: k.duration - late, fadeIn: 0 } : k), id: newId(), offset: Math.max(0, k.offset - skip) }
    }))
    if (skip >= x.duration) continue
    items.push({ ...(skip ? { ...laterStart(x, skip), duration: x.duration - skip, fadeIn: 0 } : x), id: newId(), connected: reaching })
    reaching = []
  }
  return items
}

/** Clips on lanes past `lane` that share time with the clips `inner` move out by `by` lanes, and so does what is above them: what was on top stays on top. */
function makeRoom(p: Project, inner: PlacedClip[], lane: number, side: 1 | -1, by: number): Project {
  if (by < 1) return p
  const moved = new Set<Id>(), taken = [...inner]
  for (const c of placeAll(p).filter(c => c.lane * side > Math.abs(lane)).sort((a, b) => (a.lane - b.lane) * side))
    if (taken.some(t => overlap(t, c))) { taken.push(c); moved.add(c.clip.id) }
  return { ...p, storyline: p.storyline.map(i => ({ ...i, connected: i.connected.map(c => moved.has(c.id) ? { ...c, lane: c.lane + side * by } : c) })) }
}

/** Put the clips of a compound back on the timeline. What was done to the compound itself (size, fades, colour) is lost, as in Final Cut. */
export function ungroupClip(p: Project, id: Id): Project {
  const placed = findPlaced(p, id)
  if (placed?.clip.kind !== 'compound') return p
  const inside = insideOf(p, placed.clip)
  if (!inside.length) return p
  const inner = placeAll({ ...p, storyline: inside }).map(c => ({ ...c, at: c.at + placed.at }))
  const without = { ...p, storyline: p.storyline.map(i => ({ ...i, connected: i.connected.filter(c => c.id !== id) })) }
  if (!placed.lane) {
    const i = p.storyline.findIndex(x => x.id === id)
    const { transition } = p.storyline[i]
    const { transition: _t, ...end } = inside.at(-1)!
    const hung = [...inside.slice(0, -1), { ...end, ...(transition && { transition }) }]
    let q = without
    for (const side of [1, -1] as const) {
      const on = inner.filter(c => c.lane * side > 0)
      q = makeRoom(q, on, 0, side, Math.max(0, ...on.map(c => c.lane * side)))
    }
    // What hung on the compound hangs on the clip that is now under it.
    let at = 0
    const ends = hung.map(x => (at += x.duration))
    const outer = q.storyline[i].connected
    for (const c of outer) {
      const under = ends.findIndex(e => c.offset < e), k = under < 0 ? ends.length - 1 : under
      hung[k] = { ...hung[k], connected: [...hung[k].connected, { ...c, offset: c.offset - (ends[k] - hung[k].duration) }] }
    }
    return withStory(p, [...q.storyline.slice(0, i), ...hung, ...q.storyline.slice(i + 1)])
  }
  const side = placed.lane > 0 ? 1 : -1
  const clips = inner.filter(c => c.clip.kind !== 'gap')
  // Its pictures take the compound's lane and the ones past it, in their order.
  const pictures = clips.filter(c => !isSound(p, c.clip))
  const lanes = [...new Set(pictures.map(c => c.lane))].sort((a, b) => (a - b) * side)
  let q = withStory(p, makeRoom(without, pictures, placed.lane, side, lanes.length - 1).storyline)
  for (const c of [...pictures.sort((a, b) => (a.lane - b.lane) * side), ...clips.filter(c => isSound(p, c.clip)).sort((a, b) => b.lane - a.lane)])
    q = connectClip(q, asConnected(c.clip, 1, 0), c.at, isSound(p, c.clip) ? Math.min(-1, c.lane) : placed.lane + side * lanes.indexOf(c.lane))
  return q
}

// ---------------------------------------------------------------- what is still in use

/** Every clip, those inside compounds that are on the timeline included. */
export function everyClip(p: Project): Clip[] {
  const seen = new Set<Id>()
  const walk = (items: StoryItem[]): Clip[] => items.flatMap(i => [i as Clip, ...i.connected]).flatMap(c => {
    if (c.kind !== 'compound' || !c.compoundId || seen.has(c.compoundId)) return [c]
    seen.add(c.compoundId)
    return [c, ...walk(p.compounds?.[c.compoundId]?.storyline ?? [])]
  })
  return walk(p.storyline)
}

/** Media some clip uses. */
export const usedAssets = (p: Project): Set<Id> => new Set(everyClip(p).flatMap(c => (c.assetId ? [c.assetId] : [])))

/** Without compounds and LUTs that no clip uses any more. For saving and sharing; undo still needs them. */
export function withoutLeftovers(p: Project): Project {
  const clips = everyClip(p)
  const keep = <T>(all: Record<Id, T> | undefined, used: (Id | undefined)[]) => {
    const left = Object.entries(all ?? {}).filter(([id]) => used.includes(id))
    return left.length ? Object.fromEntries(left) : undefined
  }
  const { compounds, luts, ...rest } = p
  const c = keep(compounds, clips.map(x => x.compoundId)), l = keep(luts, clips.map(x => x.color?.lut))
  return { ...rest, ...(c && { compounds: c }), ...(l && { luts: l }) }
}
