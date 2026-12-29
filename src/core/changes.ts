/** What an edit did, in a few words, read from the project before and after it. For Undo and Redo. */
import { placeAll } from './ops'
import type { Clip, ConnectedClip, Id, PlacedClip, Project, StoryItem } from './types'

const many = (n: number, one: string) => (n === 1 ? one : `${n} ${one}s`)
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
const sum = (cs: PlacedClip[]) => cs.reduce((n, c) => n + c.clip.duration, 0)
const kindOf = (cs: PlacedClip[]) => many(cs.length, cs.every(c => c.clip.kind === 'title') ? 'title' : cs.every(c => c.clip.kind === 'gap') ? 'gap' : 'clip')

/** What is different about a clip that is in both, most telling first. */
const FIELDS: [string, (c: Clip) => unknown][] = [
  ['speed', c => c.retime],
  ['cross dissolve', c => (c as StoryItem).transition],
  ['title', c => c.title],
  ['name', c => c.name],
  ['on or off', c => c.enabled],
  ['colour', c => c.color],
  ['sound effect', c => c.eq],
  ['volume', c => [c.volumeDb, c.keys?.volumeDb]],
  ['fade', c => [c.fadeIn, c.fadeOut]],
  ['opacity', c => [c.opacity, c.keys?.opacity]],
  ['position', c => [c.transform, c.keys?.x, c.keys?.y, c.keys?.scale, c.keys?.rotation]],
  ['picture or sound only', c => c.use],
]

/** "split", "delete 2 clips", "volume". Null when nothing it knows is different. */
export function changeName(from: Project, to: Project): string | null {
  if (from === to) return null
  const before = placeAll(from), after = placeAll(to)
  const old = new Map<Id, PlacedClip>(before.map(c => [c.clip.id, c])), now = new Set(after.map(c => c.clip.id))
  const added = after.filter(c => !old.has(c.clip.id)), gone = before.filter(c => !now.has(c.clip.id))
  const real = (cs: PlacedClip[]) => { const some = cs.filter(c => c.clip.kind !== 'gap'); return some.length ? some : cs }
  const kept = after.filter(c => old.has(c.clip.id)).map(c => [old.get(c.clip.id)!, c] as const)

  if (added.length && gone.length) {
    if (added.some(c => c.clip.kind === 'compound') && !gone.some(c => c.clip.kind === 'compound')) return 'new compound clip'
    if (gone.some(c => c.clip.kind === 'compound') && !added.some(c => c.clip.kind === 'compound')) return 'break compound clip apart'
    if (added.every(c => c.clip.kind === 'gap')) return `delete ${kindOf(real(gone))}`
    if (gone.every(c => c.clip.kind === 'gap')) return `add ${kindOf(real(added))}`
    return `replace ${kindOf(real(gone))}`
  }
  if (added.length) {
    // The pieces of a cut are exactly as long together as the clip was.
    const shorter = kept.reduce((n, [a, b]) => n + a.clip.duration - b.clip.duration, 0)
    return shorter > 0 && shorter === sum(added) ? 'split' : `add ${kindOf(real(added))}`
  }
  if (gone.length) return `delete ${kindOf(real(gone))}`

  for (const [name, read] of FIELDS) if (kept.some(([a, b]) => a.clip !== b.clip && !same(read(a.clip), read(b.clip)))) return name
  if (kept.some(([a, b]) => a.clip.duration !== b.clip.duration)) return 'trim'
  if (kept.some(([a, b]) => a.clip.start !== b.clip.start)) return 'slip'
  const place = (c: PlacedClip) => [c.lane, c.hostId, (c.clip as ConnectedClip).offset]
  if (kept.some(([a, b]) => !same(place(a), place(b))) || !same(from.storyline.map(i => i.id), to.storyline.map(i => i.id))) return 'move'

  if (to.markers.length !== from.markers.length) return to.markers.length > from.markers.length ? 'add marker' : 'delete marker'
  if (!same(from.markers, to.markers)) return 'marker'
  if (Object.keys(from.assets).some(id => !to.assets[id])) return 'remove media'
  if (from.name !== to.name) return 'project name'
  if (!same(from.settings, to.settings)) return 'project settings'
  return null
}
