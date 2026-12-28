/**
 * Every edit is a pure function: (project, ...) => new project. An edit that cannot be done returns the same object,
 * so the store can skip it in the undo list.
 */
import { shiftKeys } from './animate'
import { assetFrames, localFrames } from './retime'
import { toFrames } from './time'
import type { Asset, Clip, ConnectedClip, Id, PlacedClip, Project, Rational, StoryItem, TitleStyle } from './types'

export const newId = (): Id => crypto.randomUUID()
export const DEFAULT_STILL_SECONDS = 4
export { assetFrames } from './retime'

export function createProject(name = 'Untitled', fps: Rational = { num: 30, den: 1 }, width = 1920, height = 1080): Project {
  return { version: 1, id: newId(), name, settings: { width, height, fps, sampleRate: 48000 }, assets: {}, storyline: [], markers: [] }
}

const base = (): Omit<Clip, 'kind' | 'name' | 'duration'> => ({
  id: newId(), start: 0, enabled: true, use: 'all', volumeDb: 0, fadeIn: 0, fadeOut: 0, opacity: 1,
  transform: { x: 0, y: 0, scale: 1, rotation: 0 },
})

export function clipFromAsset(p: Project, asset: Asset, start = 0, duration?: number): Clip {
  const { fps } = p.settings
  const total = assetFrames(asset, fps)
  const length = duration ?? (total === Infinity ? toFrames(DEFAULT_STILL_SECONDS, fps) : total - start)
  return { ...base(), kind: 'media', name: asset.name.replace(/\.[^.]+$/, ''), assetId: asset.id, start, duration: Math.max(1, Math.min(length, total - start)) }
}

export function titleClip(p: Project, text = 'Title', style: Partial<TitleStyle> = {}, seconds = 3): Clip {
  return {
    ...base(), kind: 'title', name: text.slice(0, 40), duration: toFrames(seconds, p.settings.fps),
    title: { text, font: 'Helvetica Neue', size: Math.round(p.settings.height / 12), bold: true, color: '#ffffff', align: 'center', shadow: true, ...style },
  }
}

export function gapItem(duration: number): StoryItem {
  return { ...base(), kind: 'gap', name: 'Gap', duration, connected: [] }
}

export const asStory = (c: Clip): StoryItem => {
  const { lane: _l, offset: _o, ...clip } = c as ConnectedClip
  return { ...clip, connected: (c as StoryItem).connected ?? [] }
}

export const asConnected = (c: Clip, lane: number, offset: number): ConnectedClip => {
  const { connected: _c, transition: _t, ...clip } = c as StoryItem
  return { ...clip, lane, offset }
}

// ---------------------------------------------------------------- reading

export const storyDuration = (p: Project) => p.storyline.reduce((n, i) => n + i.duration, 0)

export function startOf(p: Project, index: number): number {
  let at = 0
  for (let i = 0; i < index; i++) at += p.storyline[i].duration
  return at
}

export function placeAll(p: Project): PlacedClip[] {
  const out: PlacedClip[] = []
  let at = 0
  for (const item of p.storyline) {
    out.push({ clip: item, at, lane: 0 })
    for (const c of item.connected) out.push({ clip: c, at: at + c.offset, lane: c.lane, hostId: item.id })
    at += item.duration
  }
  return out
}

/** Length of the whole film, connected clips that hang over the end included. */
export const projectDuration = (p: Project) => placeAll(p).reduce((n, c) => Math.max(n, c.at + c.clip.duration), 0)

/** Where the picture ends. Sound, and gaps left to hang it on, can go on after it: that part of the film is black. */
export const pictureEnd = (p: Project) => placeAll(p).reduce((n, { at, clip: c }) =>
  c.enabled && c.use !== 'audio' && (c.kind === 'title' || c.kind === 'compound' || (c.kind === 'media' && (!c.assetId || p.assets[c.assetId]?.hasVideo !== false)))
    ? Math.max(n, at + c.duration) : n, 0)

/** Cut off everything after a frame. */
export function cutAfter(p: Project, frame: number): Project {
  if (projectDuration(p) <= frame) return p
  const short = <T extends Clip>(c: T, at: number): T => {
    const duration = Math.min(c.duration, frame - at)
    return duration === c.duration ? c : { ...c, duration, fadeIn: Math.min(c.fadeIn, duration), fadeOut: Math.min(c.fadeOut, duration) }
  }
  let at = 0
  const items: StoryItem[] = []
  for (const item of p.storyline) {
    if (at < frame) items.push({ ...short(item, at), connected: item.connected.filter(c => at + c.offset < frame).map(c => short(c, at + c.offset)) })
    at += item.duration
  }
  return withStory(p, items)
}

/** The storyline item under a frame; past the end it is the last one. -1 when the storyline is empty. */
export function indexAt(p: Project, frame: number): number {
  let end = 0
  for (let i = 0; i < p.storyline.length; i++) {
    end += p.storyline[i].duration
    if (frame < end) return i
  }
  return p.storyline.length - 1
}

export const findPlaced = (p: Project, id: Id) => placeAll(p).find(c => c.clip.id === id)

/** Every frame an edit can snap to. */
export function snapPoints(p: Project, except: Id[] = []): number[] {
  const s = new Set<number>([0])
  for (const c of placeAll(p)) if (!except.includes(c.clip.id)) s.add(c.at).add(c.at + c.clip.duration)
  for (const m of p.markers) s.add(m.frame)
  return [...s].sort((a, b) => a - b)
}

/** First lane on the clip's side (sound below, the rest above) that is free for [at, at + duration). */
export function freeLane(p: Project, at: number, duration: number, below: boolean, except: Id[] = []): number {
  const step = below ? -1 : 1
  const placed = placeAll(p).filter(c => c.lane !== 0 && !except.includes(c.clip.id))
  for (let lane = step; ; lane += step)
    if (!placed.some(c => c.lane === lane && c.at < at + duration && at < c.at + c.clip.duration)) return lane
}

// ---------------------------------------------------------------- writing

/** Every edit ends here, so what must be true of any project is put right here. */
export const withStory = (p: Project, storyline: StoryItem[]): Project => ({ ...p, storyline: spreadLanes(dropBadTransitions(storyline).map(fitFades)) })

/** A clip that got shorter keeps the part of its fades that fits. */
function fitFades<T extends Clip>(c: T): T {
  const hung = (c as Clip as StoryItem).connected
  const fitted = hung?.map(fitFades)
  const same = c.fadeIn <= c.duration && c.fadeOut <= c.duration && !fitted?.some((k, i) => k !== hung[i])
  return same ? c : { ...c, fadeIn: Math.min(c.fadeIn, c.duration), fadeOut: Math.min(c.fadeOut, c.duration), ...(fitted && { connected: fitted }) }
}

/** When the storyline closes up, connected clips can slide over each other: the later one moves outwards, and what lay above it stays above. */
export function spreadLanes(items: StoryItem[]): StoryItem[] {
  let at = 0
  const all = items.flatMap(i => { const from = at; at += i.duration; return i.connected.map(clip => ({ clip, from: from + clip.offset, to: from + clip.offset + clip.duration })) })
  if (all.length < 2) return items
  all.sort((a, b) => Math.abs(a.clip.lane) - Math.abs(b.clip.lane) || a.from - b.from || (a.clip.id < b.clip.id ? -1 : 1))
  const taken = new Map<number, { from: number; to: number }[]>(), moved = new Map<Id, number>()
  for (const { clip, from, to } of all) {
    let { lane } = clip
    while (taken.get(lane)?.some(t => from < t.to && t.from < to)) lane += Math.sign(lane)
    taken.set(lane, [...(taken.get(lane) ?? []), { from, to }])
    if (lane !== clip.lane) moved.set(clip.id, lane)
  }
  if (!moved.size) return items
  return items.map(i => i.connected.some(c => moved.has(c.id)) ? { ...i, connected: i.connected.map(c => moved.has(c.id) ? { ...c, lane: moved.get(c.id)! } : c) } : i)
}

/** A dissolve cannot sit next to a gap, at the end, or be longer than either clip. */
function dropBadTransitions(items: StoryItem[]): StoryItem[] {
  return items.map((item, i) => {
    if (!item.transition) return item
    const next = items[i + 1]
    if (next && item.kind !== 'gap' && next.kind !== 'gap' && item.transition.duration <= Math.min(item.duration, next.duration)) return item
    const { transition: _t, ...rest } = item
    return rest
  })
}

export function addAsset(p: Project, asset: Asset): Project {
  return { ...p, assets: { ...p.assets, [asset.id]: asset } }
}

/** Where an insert at this frame lands: the nearest cut, or the frame itself inside a clip (split = true). */
export function insertClips(p: Project, clips: Clip[], frame: number, split = true): Project {
  if (!clips.length) return p
  const q = split ? blade(p, frame) : p
  let index = q.storyline.length
  let at = 0
  for (let i = 0; i < q.storyline.length; i++) {
    const d = q.storyline[i].duration
    if (split ? frame <= at : frame < at + d / 2) { index = i; break }
    at += d
  }
  const items = [...q.storyline]
  items.splice(index, 0, ...clips.map(asStory))
  return withStory(q, items)
}

export const appendClips = (p: Project, clips: Clip[]): Project =>
  clips.length ? withStory(p, [...p.storyline, ...clips.map(asStory)]) : p

/** Hang a clip on the storyline item under `at`. A gap is added when the storyline does not reach that far. */
export function connectClip(p: Project, clip: Clip, at: number, lane?: number): Project {
  at = Math.max(0, Math.round(at))
  const items = [...p.storyline]
  const end = storyDuration(p)
  if (at >= end) {
    const last = items[items.length - 1]
    if (last?.kind === 'gap') items[items.length - 1] = { ...last, duration: last.duration + at - end + clip.duration }
    else items.push(gapItem(at - end + clip.duration))
  }
  const q = { ...p, storyline: items }
  const below = lane !== undefined ? lane < 0 : isSound(p, clip)
  const i = indexAt(q, at)
  const target = lane && !collides(q, at, clip.duration, lane, clip.id) ? lane : freeLane(q, at, clip.duration, below, [clip.id])
  items[i] = { ...items[i], connected: [...items[i].connected, asConnected(clip, target, at - startOf(q, i))] }
  return withStory(p, items)
}

const collides = (p: Project, at: number, duration: number, lane: number, except: Id) =>
  placeAll(p).some(c => c.lane === lane && c.clip.id !== except && c.at < at + duration && at < c.at + c.clip.duration)

export const isSound = (p: Project, clip: Clip) =>
  clip.use === 'audio' || (clip.assetId !== undefined && p.assets[clip.assetId]?.kind === 'audio')

/** Cut the storyline at a frame. With an id, cut only that clip (storyline or connected). */
export function blade(p: Project, frame: number, id?: Id): Project {
  frame = Math.round(frame)
  if (id) {
    const placed = findPlaced(p, id)
    if (!placed) return p
    if (placed.lane !== 0) {
      const cut = frame - placed.at
      if (cut <= 0 || cut >= placed.clip.duration) return p
      return withStory(p, p.storyline.map(item => item.id !== placed.hostId ? item : {
        ...item,
        connected: item.connected.flatMap(c => {
          if (c.id !== id) return [c]
          const [a, b] = halves(c, cut)
          return [a, { ...b, offset: c.offset + cut }]
        }),
      }))
    }
  }
  let at = 0
  for (let i = 0; i < p.storyline.length; i++) {
    const item = p.storyline[i]
    const cut = frame - at
    if (cut > 0 && cut < item.duration && (!id || item.id === id)) {
      const { transition, ...plain } = item
      const [a, b] = halves(plain as StoryItem, cut)
      a.connected = item.connected.filter(c => c.offset < cut)
      b.connected = item.connected.filter(c => c.offset >= cut).map(c => ({ ...c, offset: c.offset - cut }))
      if (transition) b.transition = transition
      const items = [...p.storyline]
      items.splice(i, 1, a, b)
      return withStory(p, items)
    }
    at += item.duration
  }
  return p
}

function halves<T extends Clip>(c: T, cut: number): [T, T] {
  return [{ ...c, duration: cut, fadeOut: 0 }, { ...laterStart(c, cut), id: newId(), duration: c.duration - cut, fadeIn: 0 }]
}

/** The clip starting `by` frames later in its own time. A title has no source to move along, so its keyframes move back. */
const laterStart = <T extends Clip>(c: T, by: number): T =>
  c.kind === 'media' || c.kind === 'compound' ? { ...c, start: c.start + by } : shiftKeys(c, -by)

/** Ripple delete: the storyline closes up. Clips hanging on a deleted item go with it unless `keepConnected`. */
export function deleteClips(p: Project, ids: Id[], keepConnected = false): Project {
  const gone = new Set(ids)
  if (!placeAll(p).some(c => gone.has(c.clip.id))) return p
  const loose: { clip: ConnectedClip; at: number }[] = []
  let at = 0
  const items: StoryItem[] = []
  for (const item of p.storyline) {
    const connected = item.connected.filter(c => !gone.has(c.id))
    if (gone.has(item.id)) {
      if (keepConnected) for (const c of connected) loose.push({ clip: c, at: at + c.offset })
    } else items.push({ ...item, connected })
    at += item.duration
  }
  let q = withStory(p, items)
  // They keep their time even past the new end: connectClip adds the gap to hang on.
  for (const l of loose) q = connectClip(q, l.clip, l.at, l.clip.lane)
  return q
}

/** Lift: a storyline clip becomes a gap of the same length; nothing else moves. */
export function replaceWithGap(p: Project, ids: Id[]): Project {
  const story = new Set(p.storyline.filter(i => ids.includes(i.id) && i.kind !== 'gap').map(i => i.id))
  const q = deleteClips(p, ids.filter(id => !p.storyline.some(i => i.id === id)))
  if (!story.size) return q
  return withStory(q, q.storyline.map(i => story.has(i.id) ? { ...gapItem(i.duration), connected: i.connected } : i))
}

/**
 * Move one edge by `delta` frames (positive = later), as far as the source allows. In the storyline everything after it
 * ripples. Connected clips keep the same picture above them when the start of their host is trimmed.
 */
export function trimClip(p: Project, id: Id, edge: 'start' | 'end', delta: number): Project {
  delta = Math.round(delta)
  const placed = findPlaced(p, id)
  if (!placed || !delta) return p
  const c = placed.clip
  const total = localFrames(p, c)
  if (edge === 'end') delta = Math.max(1 - c.duration, Math.min(delta, total - c.start - c.duration))
  else {
    delta = Math.min(delta, c.duration - 1)
    if (total !== Infinity) delta = Math.max(delta, -c.start)
    if (placed.lane !== 0) delta = Math.max(delta, -placed.at)
  }
  if (!delta) return p
  const limited = total !== Infinity
  const cut = <T extends Clip>(x: T): T => edge === 'end'
    ? { ...x, duration: x.duration + delta }
    : { ...(limited ? { ...x, start: x.start + delta } : shiftKeys(x, -delta)), duration: x.duration - delta }

  if (placed.lane === 0) {
    const q = withStory(p, p.storyline.map(i => i.id !== id ? i : {
      ...cut(i),
      connected: edge === 'start' ? i.connected.map(k => ({ ...k, offset: Math.max(0, k.offset - delta) })) : i.connected,
    }))
    // A longer clip leaves less spare source for the dissolves beside it.
    const k = q.storyline.findIndex(i => i.id === id)
    return [q.storyline[k - 1], q.storyline[k]].reduce((r, i) => (i?.transition ? refit(r, i.id, i.transition.duration) : r), q)
  }
  const at = edge === 'start' ? placed.at + delta : placed.at
  return connectClip(deleteClips(p, [id]), cut(c), at, placed.lane)
}

/** Move a clip into the storyline so that it starts at cut number `index` (counted before the move). */
export function moveToStoryline(p: Project, id: Id, index: number): Project {
  const placed = findPlaced(p, id)
  if (!placed) return p
  const from = p.storyline.findIndex(i => i.id === id)
  if (from !== -1) {
    if (index === from || index === from + 1) return p
    const items = [...p.storyline]
    const [item] = items.splice(from, 1)
    items.splice(index > from ? index - 1 : index, 0, item)
    return withStory(p, items)
  }
  const q = deleteClips(p, [id])
  const items = [...q.storyline]
  items.splice(index, 0, asStory(placed.clip))
  return withStory(q, items)
}

/** Move a clip off the storyline, or move a connected clip, to a frame and lane. */
export function moveToLane(p: Project, id: Id, at: number, lane: number): Project {
  const placed = findPlaced(p, id)
  if (!placed || lane === 0 || placed.clip.kind === 'gap') return p
  if (placed.lane === lane && placed.at === at) return p
  // Lifting a storyline clip leaves its own connected clips where they are, on the storyline that closed up.
  return connectClip(deleteClips(p, [id], true), placed.clip, at, lane)
}

export function updateClip(p: Project, id: Id, patch: Partial<Omit<Clip, 'id' | 'kind' | 'start' | 'duration'>>): Project {
  if (!findPlaced(p, id)) return p
  return withStory(p, p.storyline.map(i => i.id === id ? { ...i, ...patch }
    : i.connected.some(c => c.id === id) ? { ...i, connected: i.connected.map(c => c.id === id ? { ...c, ...patch } : c) } : i))
}

/** Add, change or (0) remove the dissolve after a storyline item. The handles limit its length. */
export function setTransition(p: Project, id: Id, duration: number): Project {
  const i = p.storyline.findIndex(x => x.id === id)
  const a = p.storyline[i], b = p.storyline[i + 1]
  if (!a) return p
  if (duration <= 0) {
    if (!a.transition) return p
    const { transition: _t, ...rest } = a
    return withStory(p, p.storyline.map(x => x.id === id ? rest : x))
  }
  if (!b || a.kind === 'gap' || b.kind === 'gap') return p
  const spare = (c: Clip, side: 'before' | 'after') => {
    const total = localFrames(p, c)
    if (total === Infinity) return Infinity
    return side === 'before' ? c.start : total - c.start - c.duration
  }
  const half = Math.floor(Math.min(duration / 2, spare(a, 'after'), spare(b, 'before'), a.duration / 2, b.duration / 2))
  if (half < 1) return p
  return withStory(p, p.storyline.map(x => x.id === id ? { ...x, transition: { kind: 'cross-dissolve', duration: half * 2 } } : x))
}

/** A dissolve as long as asked. Clips without spare source are shortened at the cut to make room, as Final Cut offers to do. */
export function addDissolve(p: Project, id: Id, duration: number): { project: Project; trimmed: boolean } {
  const i = p.storyline.findIndex(x => x.id === id)
  const a = p.storyline[i], b = p.storyline[i + 1]
  if (!a || !b || a.kind === 'gap' || b.kind === 'gap') return { project: p, trimmed: false }
  // A third of the shorter clip on each side at most, so a dissolve never eats a short clip.
  const half = Math.floor(Math.min(duration / 2, a.duration / 3, b.duration / 3))
  if (half < 1) return { project: p, trimmed: false }
  const total = (c: Clip) => localFrames(p, c)
  const after = half - (total(a) - a.start - a.duration)
  const before = total(b) === Infinity ? 0 : half - b.start
  let q = p
  if (after > 0) q = trimClip(q, a.id, 'end', -after)
  if (before > 0) q = trimClip(q, b.id, 'start', before)
  return { project: setTransition(q, id, half * 2), trimmed: q !== p }
}

/** After an edit left less spare source: the longest dissolve that still fits, or none. */
export const refit = (p: Project, id: Id, duration: number): Project => {
  const q = setTransition(p, id, duration)
  // Unchanged means there is no room at all.
  return q === p ? setTransition(p, id, 0) : q
}

export function addMarker(p: Project, frame: number, name = 'Marker'): Project {
  return { ...p, markers: [...p.markers.filter(m => m.frame !== frame), { id: newId(), frame, name }].sort((a, b) => a.frame - b.frame) }
}
