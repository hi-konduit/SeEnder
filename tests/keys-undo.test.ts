/** Keyframes at the edges of a clip, and undo through long runs of random edits. */
import { beforeEach, describe, expect, it } from 'vitest'
import { valueAt } from '../src/core/animate'
import * as craft from '../src/core/craft'
import * as ops from '../src/core/ops'
import { useEditor } from '../src/core/store'
import type { Asset, Clip, KeyProp, Project } from '../src/core/types'
import { moveKeys } from '../src/ui/controls'
import { play } from './play'

const video: Asset = { id: 'a', kind: 'video', name: 'a.mp4', seconds: 10, hasVideo: true, hasAudio: true, size: 1, fps: { num: 30, den: 1 } }
const PROPS: KeyProp[] = ['x', 'y', 'scale', 'rotation', 'opacity', 'volumeDb']
const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 6)

function film(make: (p: Project) => Clip) {
  let p = ops.addAsset(ops.createProject(), video)
  const c = make(p)
  p = ops.appendClips(p, [c])
  for (const [frame, value, ease] of [[0, 1, 'smooth'], [30, 2, 'linear'], [60, 0.5, 'hold'], [89, 3, 'smooth']] as const) p = craft.setKey(p, c.id, 'scale', frame, value, ease)
  return { p, id: c.id, at: (q: Project, f: number, id = c.id) => valueAt(ops.findPlaced(q, id)!.clip, 'scale', f) }
}
const KINDS: [string, (p: Project) => Clip][] = [
  ['a video', p => ops.clipFromAsset(p, video, 60, 90)],
  ['a title', p => ops.titleClip(p, 'T', {}, 3)],
]

describe.each(KINDS)('keyframes of %s', (_name, make) => {
  it('hold their value at the first and last frame and beyond a trim', () => {
    const { p, id, at } = film(make)
    for (const [f, v] of [[0, 1], [30, 2], [59, 0.55], [60, 0.5], [88, 0.5], [89, 3]]) close(at(p, f), v)
    // Shorter at both ends and back again: the same animation on the same frames.
    const short = ops.trimClip(ops.trimClip(p, id, 'start', 20), id, 'end', -25)
    for (let f = 0; f < 45; f++) close(at(short, f), at(p, f + 20))
    const back = ops.trimClip(ops.trimClip(short, id, 'end', 25), id, 'start', -20)
    for (let f = 0; f < 90; f++) close(at(back, f), at(p, f))
  })
  it('run on through a cut at, just before and just after a keyframe', () => {
    const { p, id, at } = film(make)
    for (const cut of [1, 29, 30, 31, 60, 88, 89]) {
      const q = ops.blade(p, cut), second = q.storyline[1].id
      for (let f = 0; f < 90; f++) close(f < cut ? at(q, f) : at(q, f - cut, second), at(p, f))
      expect(q.storyline[0].id).toBe(id)
    }
  })
  it('stay inside the clip when moved, and one that lands on another takes its place', () => {
    const { p, id } = film(make)
    const c = p.storyline[0], times = (q: Project) => q.storyline[0].keys!.scale!.map(k => k.at - c.start)
    expect(times(moveKeys(p, id, ['scale'], 89, 500))).toEqual([0, 30, 60, 89])
    expect(times(moveKeys(p, id, ['scale'], 30, -5))).toEqual([0, 60, 89])
    expect(times(moveKeys(p, id, ['scale'], 30, 60))).toEqual([0, 60, 89])
  })
  it('the last one taken away leaves its value', () => {
    const { p, id } = film(make)
    const q = [0, 30, 60, 89].reduce((r, f) => craft.removeKey(r, id, 'scale', f), p)
    expect(q.storyline[0].keys).toBeUndefined()
    expect(q.storyline[0].transform.scale).toBe(3)
  })
})

it('keyframes stay on their moment of the picture at another speed, and come back', () => {
  const { p, id, at } = film(KINDS[0][1])
  const slow = craft.setSpeed(p, id, 0.5)
  expect(ops.findPlaced(slow, id)!.clip.duration).toBe(180)
  for (const [f, v] of [[0, 1], [60, 2], [120, 0.5], [178, 3]]) close(at(slow, f), v)
  const back = craft.setSpeed(slow, id, 1)
  expect(back.storyline[0].keys).toEqual(p.storyline[0].keys)
})

describe('undo', () => {
  beforeEach(() => useEditor.getState().load(ops.createProject()))
  const s = () => useEditor.getState()

  it('goes back and forth through every random edit, state by state', () => {
    for (let seed = 1; seed <= 25; seed++) {
      let first: Project | undefined
      const states: string[] = []
      play(seed, 40, p => {
        if (!first) { first = p; s().load(p); states.push(JSON.stringify(p)); return }
        s().select(ops.placeAll(s().project).slice(0, 3).map(c => c.clip.id)); s().seek(1e6)
        s().edit(() => p)
        if (JSON.stringify(p) !== states.at(-1)) states.push(JSON.stringify(p))
      })
      const fine = () => s().selection.every(id => ops.findPlaced(s().project, id)) && s().playhead <= ops.projectDuration(s().project)
      while (s().past.length) { s().undo(); expect(fine()).toBe(true) }
      expect(JSON.stringify(s().project)).toBe(states[0])
      while (s().future.length) { s().redo(); expect(fine()).toBe(true) }
      expect(JSON.stringify(s().project)).toBe(states.at(-1))
    }
  })
  it('a drag whose first move changes nothing keeps the edit before it as its own step', () => {
    const { p, id } = film(KINDS[0][1])
    s().load(p)
    const level = (v: number) => (q: Project) => craft.setValue(q, id, 'volumeDb', 0, v)
    s().edit(level(12))
    // At the top already: the first move of the drag is no edit, the ones after it are.
    s().edit(level(12), false); s().edit(level(6), true); s().edit(level(3), true)
    s().undo()
    expect(s().project.storyline[0].volumeDb).toBe(12)
  })
  it('a drag that goes on after an undo makes a step of its own', () => {
    const { p, id } = film(KINDS[0][1])
    s().load(p)
    for (const [v, merge] of [[1, false], [2, false], [3, false]] as const) s().edit(q => ops.updateClip(q, id, { volumeDb: v }), merge)
    s().undo()
    s().edit(q => ops.updateClip(q, id, { volumeDb: 9 }), true)
    s().undo()
    expect(s().project.storyline[0].volumeDb).toBe(2)
  })
})

it('every random edit leaves keyframes in order, one per frame, all of them numbers', () => {
  const wrong = new Set<string>()
  for (let seed = 1; seed <= 60; seed++) play(seed, 40, (p, step) => {
    for (const c of craft.everyClip(p)) for (const prop of PROPS) c.keys?.[prop]?.forEach((k, i, list) => {
      if (!Number.isInteger(k.at) || !Number.isFinite(k.value) || (i && list[i - 1].at >= k.at)) wrong.add(`${step}: ${prop} ${list.map(x => x.at)}`)
    })
  })
  expect([...wrong]).toEqual([])
})
