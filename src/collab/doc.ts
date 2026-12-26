/**
 * The shared document: a Project kept in a Y.Doc so that several people can change it at once.
 *
 * `write` compares the project before and after an edit and stores only what changed. `build` turns the document back
 * into a Project, repairing what two people's edits can break together. The repair only reads the document, so everyone
 * with the same document sees the same project.
 *
 *   clips     id -> Y.Map of fields. One flat map for every clip, so a clip can never be in two places. `place` says
 *             where it is: container ('' is the storyline, else a compound), host, lane, offset and order key.
 *             A deleted clip stays with `gone`, so that what hung on it can still find its way.
 *   assets, compounds, luts   id -> value, never removed; `gone` marks those taken out.
 *   markers   id -> {frame, name}
 *   meta      name and settings
 */
import * as Y from 'yjs'
import { freeLane } from '../core/ops'
import { localFrames } from '../core/retime'
import type { Clip, ConnectedClip, Id, Marker, Project, StoryItem } from '../core/types'
import { reorder } from './order'

export const LOCAL = 'local'

type Fields = Record<string, unknown>
interface Where { in: Id; host?: Id; lane?: number; offset?: number }
interface Place extends Where { ord: string }
interface Flat { where: Where; fields: Fields }

/** Fields kept as one value per key, so two people can change different parts. */
const NESTED = ['transform', 'title', 'keys', 'color'] as const

const maps = (doc: Y.Doc) => ({
  meta: doc.getMap('meta'),
  clips: doc.getMap<Y.Map<unknown>>('clips'),
  assets: doc.getMap('assets'),
  compounds: doc.getMap<{ name: string }>('compounds'),
  luts: doc.getMap('luts'),
  markers: doc.getMap<{ frame: number; name: string }>('markers'),
  gone: doc.getMap<boolean>('gone'),
})

/** What an undo may take back. Imported media is not in it: importing is never an undo step. */
export const undoScope = (doc: Y.Doc) => {
  const m = maps(doc)
  return [m.meta, m.clips, m.markers, m.gone]
}

export const sharedMedia = (doc: Y.Doc) => doc.getMap<{ light: boolean; size: number } | { tooBig: true }>('media')

// ---------------------------------------------------------------- project -> fields

const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  const x = a as Fields, y = b as Fields
  const keys = new Set([...Object.keys(x), ...Object.keys(y)])
  for (const k of keys) if (!same(x[k], y[k])) return false
  return true
}

const spare = (p: Project, c: Clip) => ({ before: c.start, after: localFrames(p, c) - c.start - c.duration })

/** The things a dissolve was made against. While they are unchanged, one person made it and it is left as it is. */
const dissolveSig = (p: Project, a: StoryItem, b: StoryItem | undefined) =>
  b ? [b.id, a.duration, b.duration, String(spare(p, a).after), spare(p, b).before].join(' ') : ''

function clipFields(clip: Clip): Fields {
  const { id: _i, connected: _c, transition: _t, lane: _l, offset: _o, start, duration, retime, ...rest } = clip as StoryItem & ConnectedClip
  const out: Fields = { span: retime ? { start, duration, retime } : { start, duration } }
  for (const [key, value] of Object.entries(rest)) {
    if (value === undefined) continue
    if ((NESTED as readonly string[]).includes(key)) {
      for (const [k, v] of Object.entries(value as Fields)) if (v !== undefined) out[`${key}.${k}`] = v
    } else out[key] = value
  }
  return out
}

interface Flattened {
  clips: Map<Id, Flat>
  /** Every list of siblings in order: a storyline, or what hangs on one item. */
  lists: Map<string, Id[]>
}

function flatten(p: Project): Flattened {
  const clips = new Map<Id, Flat>()
  const lists = new Map<string, Id[]>()
  const walk = (container: Id, items: StoryItem[]) => {
    lists.set(container, items.map(i => i.id))
    // Clips on one lane of this storyline that lie over each other, as the person editing left them.
    const hung: { id: Id; lane: number; at: number; end: number }[] = []
    let at = 0
    items.forEach((item, i) => {
      const fields = clipFields(item)
      if (item.transition) fields.tr = { duration: item.transition.duration, sig: dissolveSig(p, item, items[i + 1]) }
      clips.set(item.id, { where: { in: container }, fields })
      lists.set(`${container} ${item.id}`, item.connected.map(c => c.id))
      for (const c of item.connected) {
        hung.push({ id: c.id, lane: c.lane, at: at + c.offset, end: at + c.offset + c.duration })
        clips.set(c.id, { where: { in: container, host: item.id, lane: c.lane, offset: c.offset }, fields: clipFields(c) })
      }
      at += item.duration
    })
    for (const a of hung) {
      const over = hung.filter(b => b !== a && b.lane === a.lane && b.at < a.end && a.at < b.end).map(b => b.id)
      if (over.length) clips.get(a.id)!.fields.ok = over.sort()
    }
  }
  walk('', p.storyline)
  for (const c of Object.values(p.compounds ?? {})) walk(c.id, c.storyline)
  return { clips, lists }
}

// ---------------------------------------------------------------- writing

const setIfNew = <T>(map: Y.Map<T>, key: string, value: T) => { if (!same(map.get(key), value)) map.set(key, value) }

/**
 * Write what changed between `prev` (what `build` last gave) and `next` into the document.
 * `tracked` false: nothing of it can be undone.
 */
export function write(doc: Y.Doc, prev: Project | null, next: Project, tracked = true) {
  const m = maps(doc)
  const origin = tracked ? LOCAL : null
  const a: Flattened = prev ? flatten(prev) : { clips: new Map(), lists: new Map() }
  const b = flatten(next)

  // Order keys for the lists whose order changed.
  const ords = new Map<Id, string>()
  const place = (id: Id) => m.clips.get(id)?.get('place') as Place | undefined
  for (const [name, ids] of b.lists) {
    if (same(a.lists.get(name), ids)) continue
    const keys = reorder(ids.map(id => place(id)?.ord))
    ids.forEach((id, i) => { if (place(id)?.ord !== keys[i]) ords.set(id, keys[i]) })
  }

  // New clips are first written out of sight, so that undoing their arrival only hides them: what others have since
  // hung on them can still find its way, and redo brings them back with the others' changes.
  const fresh = [...b.clips.keys()].filter(id => !a.clips.has(id) && !m.clips.has(id))
  // A clip that only a repair made up (a gap to hang on) becomes real when something is changed about it.
  for (const id of b.clips.keys()) if (a.clips.has(id) && !m.clips.has(id) && (!same(a.clips.get(id), b.clips.get(id)) || ords.has(id))) fresh.push(id)
  for (const { where } of b.clips.values()) if (where.host && !m.clips.has(where.host) && !fresh.includes(where.host) && b.clips.has(where.host)) fresh.push(where.host)

  const putValues = () => {
    for (const [id, asset] of Object.entries(next.assets)) {
      const { path: _, ...shared } = asset
      if (prev?.assets[id] !== asset) setIfNew(m.assets, id, shared)
    }
    for (const [id, c] of Object.entries(next.compounds ?? {})) setIfNew(m.compounds, id, { name: c.name })
    for (const [id, lut] of Object.entries(next.luts ?? {})) setIfNew(m.luts, id, lut)
  }

  doc.transact(() => {
    putValues()
    for (const id of fresh) {
      const { where, fields } = b.clips.get(id)!
      const map = new Y.Map<unknown>(Object.entries(fields))
      map.set('place', { ...where, ord: ords.get(id) ?? 'V' })
      map.set('gone', true)
      m.clips.set(id, map)
    }
  })

  doc.transact(() => {
    for (const [id, now] of b.clips) {
      const map = m.clips.get(id)
      if (!map) continue
      if (fresh.includes(id)) { map.set('gone', false); continue }
      const was = a.clips.get(id)
      if (!was && map.get('gone')) map.set('gone', false)
      for (const key of new Set([...Object.keys(was?.fields ?? {}), ...Object.keys(now.fields)])) {
        if (same(was?.fields[key], now.fields[key])) continue
        if (now.fields[key] === undefined) map.delete(key)
        else setIfNew(map, key, now.fields[key])
      }
      const ord = ords.get(id)
      if (ord !== undefined || !same(was?.where, now.where)) setIfNew<unknown>(map, 'place', { ...now.where, ord: ord ?? place(id)?.ord ?? 'V' })
    }
    for (const id of a.clips.keys()) if (!b.clips.has(id)) m.clips.get(id)?.set('gone', true)

    for (const [kind, was, now] of [['a', prev?.assets, next.assets], ['c', prev?.compounds, next.compounds], ['l', prev?.luts, next.luts]] as const) {
      for (const id in was) if (!now?.[id]) m.gone.set(`${kind}:${id}`, true)
      for (const id in now) if (!was?.[id] && m.gone.has(`${kind}:${id}`)) m.gone.delete(`${kind}:${id}`)
    }

    if (prev?.name !== next.name) setIfNew<unknown>(m.meta, 'name', next.name)
    for (const [key, value] of Object.entries(next.settings)) if (!same(prev?.settings[key as keyof Project['settings']], value)) setIfNew<unknown>(m.meta, key, value)
    if (!prev) m.meta.set('id', next.id)

    const marks = new Map(next.markers.map(x => [x.id, x]))
    for (const x of prev?.markers ?? []) if (!marks.has(x.id)) m.markers.delete(x.id)
    const before = new Map(prev?.markers.map(x => [x.id, x]))
    for (const { id, frame, name } of next.markers) if (!same(before.get(id), marks.get(id))) m.markers.set(id, { frame, name })
  }, origin)
}

// ---------------------------------------------------------------- reading and repair

interface Rec { id: Id; place: Place; map: Fields; gone: boolean }

const byOrder = (a: Rec, b: Rec) => a.place.ord < b.place.ord ? -1 : a.place.ord > b.place.ord ? 1 : a.id < b.id ? -1 : 1
const byId = (a: { id: Id }, b: { id: Id }) => (a.id < b.id ? -1 : 1)

function clipOf({ id, map }: Rec): Clip {
  const out: Fields = { id }
  for (const [key, value] of Object.entries(map)) {
    if (key === 'place' || key === 'gone' || key === 'ok' || key === 'tr') continue
    if (key === 'span') { Object.assign(out, value); continue }
    const dot = key.indexOf('.')
    if (dot < 0) out[key] = value
    else {
      const group = key.slice(0, dot)
      out[group] = { ...(out[group] as Fields), [key.slice(dot + 1)]: value }
    }
  }
  return out as unknown as Clip
}

const gap = (id: Id, duration: number): Clip => ({
  id, kind: 'gap', name: 'Gap', start: 0, duration, enabled: true, use: 'all', volumeDb: 0, fadeIn: 0, fadeOut: 0, opacity: 1,
  transform: { x: 0, y: 0, scale: 1, rotation: 0 },
})

/** The project the document describes. */
export function build(doc: Y.Doc): Project {
  const m = maps(doc)
  const all = new Map<Id, Rec>()
  for (const [id, map] of m.clips) {
    const json = Object.fromEntries(map) as Fields
    if (json.place && json.kind && json.span) all.set(id, { id, place: json.place as Place, map: json, gone: json.gone === true })
  }
  const alive = [...all.values()].filter(r => !r.gone).sort(byId)
  const compoundOf = (r: Rec) => (r.map.kind === 'compound' ? r.map.compoundId as Id | undefined : undefined)

  // Which storyline each clip is in.
  const container = new Map(alive.map(r => [r.id, m.compounds.has(r.place.in) ? r.place.in : '']))
  // A compound must not contain itself: the clip that closes the circle comes out to the storyline.
  const state = new Map<Id, 'open' | 'done'>()
  const visit = (id: Id) => {
    state.set(id, 'open')
    for (const r of alive) {
      if (container.get(r.id) !== id) continue
      const inner = compoundOf(r)
      if (!inner || !m.compounds.has(inner)) continue
      if (state.get(inner) === 'open' || inner === id) container.set(r.id, '')
      else if (!state.has(inner)) visit(inner)
    }
    state.set(id, 'done')
  }
  for (const id of [...m.compounds.keys()].sort()) if (!state.has(id)) visit(id)

  // A compound clip with nothing left inside shows nothing and is left out.
  const out = new Set<Id>()
  for (let more = true; more;) {
    more = false
    for (const r of alive) {
      const inner = compoundOf(r)
      if (out.has(r.id) || !inner) continue
      if (!alive.some(x => !out.has(x.id) && container.get(x.id) === inner)) { out.add(r.id); more = true }
    }
  }
  const here = alive.filter(r => !out.has(r.id))

  // Media someone took out stays while a clip on the timeline uses it, also from inside a compound (as everyClip counts).
  const shown = new Set<Id>([''])
  for (const id of shown) for (const r of here) { const inner = compoundOf(r); if (inner && container.get(r.id) === id) shown.add(inner) }
  const assets: Project['assets'] = {}
  for (const [id, a] of m.assets) if (!m.gone.has(`a:${id}`) || here.some(r => r.map.assetId === id && shown.has(container.get(r.id)!))) assets[id] = a as Project['assets'][Id]
  const settings = {
    width: m.meta.get('width'), height: m.meta.get('height'), fps: m.meta.get('fps'), sampleRate: m.meta.get('sampleRate'),
  } as Project['settings']
  const project: Project = { version: 1, id: m.meta.get('id') as Id, name: m.meta.get('name') as string, settings, assets, storyline: [], markers: [] }

  const luts = [...m.luts].filter(([id]) => !m.gone.has(`l:${id}`) || here.some(r => (r.map['color.lut']) === id))
  if (luts.length) project.luts = Object.fromEntries(luts) as Project['luts']
  const compounds = [...m.compounds].filter(([id]) => !m.gone.has(`c:${id}`) || here.some(r => compoundOf(r) === id))
  if (compounds.length) project.compounds = Object.fromEntries(compounds.map(([id, c]) => [id, { id, name: c.name, storyline: [] }]))

  // Compounds inside compounds first, so that lengths are known where they are used.
  const order: Id[] = []
  const seen = new Set<Id>()
  const deep = (id: Id) => {
    if (seen.has(id)) return
    seen.add(id)
    for (const r of here) if (container.get(r.id) === id) { const inner = compoundOf(r); if (inner && project.compounds?.[inner]) deep(inner) }
    order.push(id)
  }
  for (const id of [...Object.keys(project.compounds ?? {}).sort(), '']) deep(id)

  for (const id of order) {
    const items = assemble(project, here.filter(r => container.get(r.id) === id), all, id)
    if (id) project.compounds![id].storyline = items
    else project.storyline = items
  }

  const frames = new Set<number>()
  project.markers = [...m.markers].map(([id, x]): Marker => ({ id, ...x })).sort((a, b) => a.frame - b.frame || byId(a, b))
    .filter(x => !frames.has(x.frame) && !!frames.add(x.frame))
  return project
}

/** One storyline from its clips. `all` also holds the deleted ones. */
function assemble(p: Project, recs: Rec[], all: Map<Id, Rec>, container: Id): StoryItem[] {
  /** Not past the end of the file. */
  const fit = (c: Clip): Clip => {
    const total = localFrames(p, c)
    let start = Math.max(0, c.start), duration = Math.max(1, c.duration)
    if (total !== Infinity) { start = Math.min(start, total - 1); duration = Math.min(duration, total - start) }
    return start === c.start && duration === c.duration ? c
      : { ...c, start, duration, fadeIn: Math.min(c.fadeIn, duration), fadeOut: Math.min(c.fadeOut, duration) }
  }
  const story = recs.filter(r => !r.place.host).sort(byOrder)
  const items: StoryItem[] = story.map(r => ({ ...fit(clipOf(r)), connected: [] }))
  const index = new Map(items.map((x, i) => [x.id, i]))
  const loose = recs.filter(r => r.place.host)
  const here = new Map(recs.map(r => [r.id, r]))

  /** The storyline item a connected clip hangs on now, and how far into it. */
  const find = (r: Rec): { i: number; offset: number } | null => {
    let { host, offset = 0 } = r.place
    const walked = new Set([r.id])
    while (host && !walked.has(host)) {
      walked.add(host)
      const direct = index.get(host)
      if (direct !== undefined) return { i: direct, offset }
      const rec = here.get(host)
      // The host was lifted off the storyline: go along to where it hangs.
      if (rec?.place.host) { offset += rec.place.offset ?? 0; host = rec.place.host; continue }
      const old = all.get(host)
      if (!old) break
      // Grouped into a compound: hang on that compound.
      const k = story.findIndex(x => x.map.kind === 'compound' && x.map.compoundId === old.place.in)
      if (k >= 0) return { i: k, offset }
      // Deleted: whatever moved into its place.
      const next = story.findIndex(x => byOrder(old, x) < 0)
      if (next >= 0) return { i: next, offset }
      break
    }
    const last = items.length - 1
    return last < 0 ? null : { i: last, offset: (items[last].duration) + offset }
  }

  const found: { r: Rec; i: number; offset: number }[] = []
  const homeless: Rec[] = []
  for (const r of loose) {
    const to = find(r)
    if (to) found.push({ r, ...to }); else homeless.push(r)
  }
  if (homeless.length) {
    // Nothing left to hang on: a gap holds them.
    const duration = Math.max(...homeless.map(r => (r.place.offset ?? 0) + Math.max(1, (r.map.span as { duration: number }).duration)))
    items.push({ ...gap(`gap-${container || homeless[0].place.host}`, duration), connected: [] })
    for (const r of homeless) found.push({ r, i: items.length - 1, offset: r.place.offset ?? 0 })
  }
  found.sort((a, b) => byOrder(a.r, b.r))

  const starts: number[] = []
  items.reduce((at, x, i) => { starts[i] = at; return at + x.duration }, 0)

  // Two clips on one lane at once, unless the person who put them there saw it: the later one finds a free lane.
  const hung = found.map(f => ({ ...f, clip: fit(clipOf(f.r)), lane: f.r.place.lane || 1, at: starts[f.i] + f.offset }))
  const placed: typeof hung = []
  const moved: typeof hung = []
  const ok = (a: (typeof hung)[number], b: (typeof hung)[number]) =>
    (a.r.map.ok as Id[] | undefined)?.includes(b.r.id) || (b.r.map.ok as Id[] | undefined)?.includes(a.r.id)
  for (const h of [...hung].sort((a, b) => a.at - b.at || byId(a.r, b.r)))
    (placed.some(o => o.lane === h.lane && o.at < h.at + h.clip.duration && h.at < o.at + o.clip.duration && !ok(o, h)) ? moved : placed).push(h)
  if (moved.length) {
    const sketch = (): Project => ({
      ...p, storyline: items.map((x, i) => ({ ...x, connected: placed.filter(h => h.i === i).map(h => ({ ...h.clip, lane: h.lane, offset: h.offset })) })),
    })
    for (const h of moved) {
      h.lane = freeLane(sketch(), h.at, h.clip.duration, h.lane < 0)
      placed.push(h)
    }
  }
  for (const h of hung) items[h.i].connected.push({ ...h.clip, lane: h.lane, offset: h.offset })

  // Dissolves: one made against these very clips stays; otherwise it has to fit, or it is shortened or dropped.
  story.forEach((r, i) => {
    const tr = r.map.tr as { duration: number; sig: string } | undefined
    if (!tr) return
    const a = items[i], b = items[i + 1]
    if (!b || a.kind === 'gap' || b.kind === 'gap') return
    let duration = tr.duration
    if (tr.sig !== dissolveSig(p, a, b)) {
      const half = Math.floor(Math.min(duration / 2, spare(p, a).after, spare(p, b).before, a.duration / 2, b.duration / 2))
      duration = half < 1 ? 0 : half * 2
    }
    if (duration > 0 && duration <= Math.min(a.duration, b.duration)) a.transition = { kind: 'cross-dissolve', duration }
  })
  return items
}

/** `next`, but everything that did not change is the very object it was in `prev`, so the screen only redraws what did. */
export function reuse<T>(prev: T, next: T): T {
  if (prev === next || typeof prev !== 'object' || typeof next !== 'object' || !prev || !next) return next
  if (Array.isArray(next)) {
    const old = prev as unknown as { id?: Id }[]
    const byKey = new Map(old.map((x, i) => [x?.id ?? i, x]))
    const out = next.map((x, i) => reuse(byKey.get(x?.id ?? i), x))
    return (out.length === old.length && out.every((x, i) => x === old[i]) ? prev : out) as T
  }
  const a = prev as Fields, b = next as Fields
  const out: Fields = {}
  let changed = Object.keys(a).length !== Object.keys(b).length
  for (const key in b) {
    out[key] = reuse(a[key], b[key])
    if (out[key] !== a[key] || !(key in a)) changed = true
  }
  return (changed ? out : prev) as T
}
