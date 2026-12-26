/**
 * Three people editing one document at random, with slow, reordered and missing connections. In the end all three see the
 * same project and it is valid. One person alone gets exactly what the plain edits give.
 */
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import * as craft from '../../src/core/craft'
import * as ops from '../../src/core/ops'
import { localFrames } from '../../src/core/retime'
import type { Asset, Clip, KeyProp, Project, StoryItem } from '../../src/core/types'
import { LOCAL, build, reuse, undoScope, write } from '../../src/collab/doc'

let seed = 1
const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1))
const pick = <T>(all: T[]): T => all[Math.floor(rand() * all.length)]

const asset = (id: string, kind: Asset['kind'], seconds: number): Asset =>
  ({ id, kind, name: `${id}.${kind}`, seconds, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', size: 1 })
const MEDIA = [asset('long', 'video', 20), asset('short', 'video', 3), asset('song', 'audio', 30), asset('still', 'image', 0)]

function start(): Project {
  let p = ops.createProject('Random')
  for (const a of MEDIA) p = ops.addAsset(p, a)
  return ops.appendClips(p, [ops.clipFromAsset(p, MEDIA[0], 30, 90), ops.clipFromAsset(p, MEDIA[1], 10, 60)])
}

/** One random edit made only of what the app can do. */
function edit(p: Project): Project {
  const placed = ops.placeAll(p)
  const any = placed.length ? pick(placed) : undefined
  const id = any?.clip.id ?? 'none'
  const story = p.storyline.length ? pick(p.storyline).id : 'none'
  const end = ops.projectDuration(p)
  const frame = int(0, end + 30)
  const fresh = () => rand() < 0.25 ? ops.titleClip(p, 'T') : ops.clipFromAsset(p, pick(Object.values(p.assets).length ? Object.values(p.assets) : MEDIA), int(0, 30), int(10, 60))
  const clipFrame = any ? int(0, any.clip.duration - 1) : 0
  const prop = pick<KeyProp>(['x', 'scale', 'opacity', 'volumeDb'])
  switch (int(0, 27)) {
    case 0: return ops.appendClips(p, [fresh()])
    case 1: return ops.insertClips(p, [fresh()], frame)
    case 2: return ops.connectClip(p, fresh(), frame, rand() < 0.5 ? pick([-2, -1, 1, 2]) : undefined)
    case 3: return ops.blade(p, any ? any.at + int(1, Math.max(1, any.clip.duration - 1)) : frame, id)
    case 4: return ops.blade(p, frame)
    case 5: return ops.deleteClips(p, [id], rand() < 0.4)
    case 6: return ops.replaceWithGap(p, [id])
    case 7: case 8: return ops.trimClip(p, id, pick(['start', 'end'] as const), int(-40, 40))
    case 9: return ops.moveToStoryline(p, id, int(0, p.storyline.length))
    case 10: return ops.moveToLane(p, id, frame, pick([-2, -1, 1, 2, 3]))
    case 11: return ops.updateClip(p, id, pick<Parameters<typeof ops.updateClip>[2]>([
      { volumeDb: int(-10, 5) }, { opacity: rand() }, { enabled: rand() < 0.5 }, { transform: { x: rand(), y: 0, scale: 1, rotation: 0 } },
      { fadeIn: int(0, 5) }, { name: `n${int(0, 9)}` }, { eq: 'voice' }, { color: { exposure: rand(), contrast: 0, saturation: 0, temperature: 0, tint: 0, lookAmount: 1 } },
    ]))
    case 12: return ops.setTransition(p, story, pick([0, 10, 20]))
    case 13: return ops.addDissolve(p, story, int(6, 20)).project
    case 14: return ops.addMarker(p, frame, `m${int(0, 9)}`)
    case 15: return craft.setKey(p, id, prop, clipFrame, rand() * 2)
    case 16: return craft.removeKey(p, id, prop, any?.clip.keys?.[prop]?.[0] ? any.clip.keys[prop]![0].at - any.clip.start : clipFrame, rand() < 0.3)
    case 17: return craft.setValue(p, id, prop, clipFrame, rand() * 2)
    case 18: return craft.setSpeed(p, id, pick([0.5, 1, 2, -1]))
    case 19: return craft.speedRamp(p, id, 0.5, 2, 4)
    case 20: return craft.holdFrame(p, id, clipFrame, int(1, 20))
    case 21: return craft.rollEdit(p, story, int(-30, 30))
    case 22: return craft.slipClip(p, id, int(-30, 30))
    case 23: return craft.groupClips(p, [id, ...(rand() < 0.6 && any ? [pick(placed).clip.id] : [])]).project
    case 24: return craft.ungroupClip(p, id)
    case 25: {
      const gone = pick(Object.keys(p.assets))
      if (!gone || craft.usedAssets(p).has(gone)) return p
      const { [gone]: _, ...assets } = p.assets
      return { ...p, assets }
    }
    case 26: return { ...p, name: `name ${int(0, 99)}` }
    default: return craft.setKeys(p, id, prop, [{ frame: 0, value: 0 }, { frame: clipFrame, value: 1 }])
  }
}

/** Everything the app relies on. */
function check(p: Project) {
  const ids = new Set<string>()
  const see = (c: Clip) => {
    expect(ids.has(c.id), 'one clip in two places').toBe(false)
    ids.add(c.id)
    expect(c.duration).toBeGreaterThanOrEqual(1)
    expect(c.start).toBeGreaterThanOrEqual(0)
    expect(c.start + c.duration, `${c.kind} past the end of its file`).toBeLessThanOrEqual(localFrames(p, c))
    if (c.assetId) expect(c.kind).toBe('media')
  }
  const lists: StoryItem[][] = [p.storyline, ...Object.values(p.compounds ?? {}).map(c => c.storyline)]
  for (const items of lists) {
    items.forEach((item, i) => {
      see(item)
      for (const c of item.connected) { see(c); expect(c.lane).not.toBe(0); expect(c.offset).toBeGreaterThanOrEqual(0) }
      if (item.transition) {
        const next = items[i + 1]
        expect(next, 'dissolve at the end').toBeDefined()
        expect(item.transition.duration).toBeLessThanOrEqual(Math.min(item.duration, next.duration))
        expect([item.kind, next.kind]).not.toContain('gap')
      }
    })
  }
  const inside = (id: string, path: string[]) => {
    expect(path, 'a compound containing itself').not.toContain(id)
    for (const c of (p.compounds?.[id]?.storyline ?? []).flatMap(i => [i as Clip, ...i.connected]))
      if (c.compoundId) inside(c.compoundId, [...path, id])
  }
  for (const id of Object.keys(p.compounds ?? {})) inside(id, [])
}

interface Peer { doc: Y.Doc; project: Project; inbox: Uint8Array[]; online: boolean; undo: Y.UndoManager }

function session(n: number) {
  const first = new Y.Doc()
  write(first, null, start(), false)
  const peers: Peer[] = Array.from({ length: n }, () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(first))
    return { doc, project: build(doc), inbox: [], online: true, undo: new Y.UndoManager(undoScope(doc), { trackedOrigins: new Set([LOCAL]), captureTimeout: 0 }) }
  })
  for (const p of peers) p.doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') for (const other of peers) if (other !== p) other.inbox.push(u)
  })
  return peers
}

const refresh = (p: Peer) => { p.project = reuse(p.project, build(p.doc)) }

/** Deliver some of what is waiting, in any order. */
function receive(p: Peer, all: boolean) {
  if (!p.online && !all) return
  while (p.inbox.length && (all || rand() < 0.6)) Y.applyUpdate(p.doc, p.inbox.splice(all ? 0 : int(0, p.inbox.length - 1), 1)[0], 'remote')
  refresh(p)
}

describe('the shared document', () => {
  it('gives one person exactly what the plain edits give', () => {
    for (let run = 1; run <= 60; run++) {
      seed = run * 7919
      const [me] = session(1)
      for (let step = 0; step < 120; step++) {
        const next = edit(me.project)
        if (next === me.project) continue
        write(me.doc, me.project, next)
        me.project = reuse(next, build(me.doc))
        expect(me.project, `run ${run} step ${step}`).toEqual(next)
        check(me.project)
      }
    }
  }, 120_000)

  it('keeps unchanged clips as the same objects', () => {
    const [a, b] = session(2)
    const [first, second] = a.project.storyline
    const next = ops.updateClip(b.project, b.project.storyline[1].id, { volumeDb: -3 })
    write(b.doc, b.project, next)
    receive(a, true)
    expect(a.project.storyline[0]).toBe(first)
    expect(a.project.storyline[1]).not.toBe(second)
    expect(a.project.assets).toBe(a.project.assets)
  })

  it('ends equal and valid for three people, whatever the order', () => {
    for (let run = 1; run <= 150; run++) {
      seed = run * 104729
      const peers = session(3)
      for (let step = 0; step < 150; step++) {
        const p = pick(peers)
        const dice = rand()
        if (dice < 0.05) p.online = !p.online
        else if (dice < 0.3) receive(p, false)
        else if (dice < 0.36) { if (rand() < 0.7) p.undo.undo(); else p.undo.redo(); refresh(p) }
        else {
          const next = edit(p.project)
          if (next !== p.project) { write(p.doc, p.project, next); p.project = reuse(next, build(p.doc)) }
        }
        check(p.project)
      }
      for (const p of peers) receive(p, true)
      expect(peers[1].project, `run ${run}`).toEqual(peers[0].project)
      expect(peers[2].project, `run ${run}`).toEqual(peers[0].project)
      for (const p of peers) check(p.project)
    }
  }, 300_000)

  it('never loses a clip somebody just added', () => {
    for (let run = 1; run <= 300; run++) {
      seed = run * 31
      const peers = session(2)
      const [a, b] = peers
      const added = ops.titleClip(b.project, 'mine')
      const how = run % 3
      const q = how === 0 ? ops.connectClip(b.project, added, int(0, 140))
        : how === 1 ? ops.insertClips(b.project, [added], int(0, 140)) : ops.appendClips(b.project, [added])
      for (let i = 0; i < 4; i++) {
        const next = ops.placeAll(a.project).length
          ? (rand() < 0.5 ? ops.deleteClips(a.project, [pick(ops.placeAll(a.project)).clip.id]) : ops.blade(a.project, int(0, 140))) : a.project
        if (next !== a.project) { write(a.doc, a.project, next); a.project = build(a.doc) }
      }
      write(b.doc, b.project, q)
      for (const p of peers) receive(p, true)
      expect(ops.findPlaced(a.project, added.id), `run ${run}`).toBeDefined()
      expect(a.project).toEqual(b.project)
    }
  })

  it('undoes only your own edits', () => {
    const [a, b] = session(2)
    const [one, two] = a.project.storyline
    let next = ops.trimClip(a.project, one.id, 'end', -10)
    write(a.doc, a.project, next)
    receive(a, true)
    write(b.doc, b.project, ops.updateClip(b.project, two.id, { volumeDb: -6 }))
    for (const p of [a, b]) receive(p, true)
    a.undo.undo()
    for (const p of [a, b]) receive(p, true)
    expect(a.project.storyline[0].duration).toBe(one.duration)
    expect(a.project.storyline[1].volumeDb).toBe(-6)
    a.undo.redo()
    refresh(a)
    expect(a.project.storyline[0].duration).toBe(one.duration - 10)
    next = a.project
    expect(next.storyline[1].volumeDb).toBe(-6)
  })
})

it('keeps media that one person takes out while another uses it inside a compound', () => {
  const a = new Y.Doc(), b = new Y.Doc()
  const base = start()
  write(a, null, base, false)
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  const pa = build(a), pb = build(b)
  // Ada takes the song out; Ben, at the same moment, puts it in a compound.
  const { song: _, ...assets } = pa.assets
  write(a, pa, { ...pa, assets })
  const song = ops.clipFromAsset(pb, pb.assets.song, 0, 40)
  const withSong = ops.connectClip(pb, song, 0)
  const grouped = craft.groupClips(withSong, [withSong.storyline[0].id, song.id], 'Group').project
  expect(grouped).not.toBe(withSong)
  write(b, pb, grouped)
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b)); Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  for (const doc of [a, b]) {
    const p = build(doc)
    expect(craft.usedAssets(p).has('song')).toBe(true)
    expect(p.assets.song).toBeDefined()
  }
  // Off the timeline nothing uses it any more, and it is gone.
  const p = build(a)
  write(a, p, ops.deleteClips(p, [p.storyline.find(c => c.kind === 'compound')!.id], false))
  expect(build(a).assets.song).toBeUndefined()
})
