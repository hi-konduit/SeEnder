import { describe, expect, it } from 'vitest'
import * as ops from '../src/core/ops'
import type { Asset, Project } from '../src/core/types'
import { wrap } from '../src/media/compositor'
import { layersAt } from '../src/media/layers'

const asset = (id: string, kind: Asset['kind'] = 'video'): Asset =>
  ({ id, kind, name: `${id}.mp4`, seconds: 10, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', size: 1 })

/** a(60) b(60), both from source frame 30. */
function film(): Project {
  let p = ops.createProject('t')
  for (const x of [asset('a'), asset('b'), asset('i', 'image'), asset('m', 'audio')]) p = ops.addAsset(p, x)
  return ops.appendClips(p, [ops.clipFromAsset(p, p.assets.a, 30, 60), ops.clipFromAsset(p, p.assets.b, 30, 60)])
}
const see = (p: Project, f: number) => layersAt(p, f).map(l => [l.assetId ?? l.kind, l.sourceFrame, +l.opacity.toFixed(3), +l.weight.toFixed(3)])

describe('layersAt', () => {
  it('cuts on the exact frame', () => {
    expect(see(film(), 59)).toEqual([['a', 89, 1, 1]])
    expect(see(film(), 60)).toEqual([['b', 30, 1, 1]])
    expect(see(film(), 120)).toEqual([])
  })

  it('centres a cross dissolve on the cut and uses the handles of both sides', () => {
    const p = ops.setTransition(film(), film().storyline[0].id, 0)
    const q = ops.setTransition(p, p.storyline[0].id, 10)
    expect(see(q, 54)).toEqual([['a', 84, 1, 1]])
    // Frames 55..64: b starts early, a runs on.
    expect(see(q, 55)).toEqual([['a', 85, 1, 0.95], ['b', 25, 1, 0.05]])
    expect(see(q, 60)).toEqual([['a', 90, 1, 0.45], ['b', 30, 1, 0.55]])
    expect(see(q, 64)).toEqual([['a', 94, 1, 0.05], ['b', 34, 1, 0.95]])
    expect(see(q, 65)).toEqual([['b', 35, 1, 1]])
    const [a, b] = layersAt(q, 60)
    expect(a.group).toBe(q.storyline[0].id)
    expect(b.group).toBe(a.group)
  })

  it('fades in from nothing and out to nothing', () => {
    const p = film()
    const q = ops.updateClip(p, p.storyline[0].id, { fadeIn: 10, fadeOut: 10, opacity: 0.5 })
    expect(see(q, 0)).toEqual([['a', 30, 0, 1]])
    expect(see(q, 5)).toEqual([['a', 35, 0.25, 1]])
    expect(see(q, 30)).toEqual([['a', 60, 0.5, 1]])
    expect(see(q, 59)).toEqual([['a', 89, 0, 1]])
  })

  it('stacks lanes bottom first and leaves out sound, disabled and audio-only clips', () => {
    let p = film()
    p = ops.connectClip(p, ops.titleClip(p, 'Hi', {}, 1), 10)
    p = ops.connectClip(p, ops.clipFromAsset(p, p.assets.i, 0, 30), 10)
    p = ops.connectClip(p, ops.clipFromAsset(p, p.assets.m, 0, 30), 10)
    expect(see(p, 12)).toEqual([['a', 42, 1, 1], ['title', 0, 1, 1], ['i', 0, 1, 1]])
    const [main] = p.storyline
    expect(see(ops.updateClip(p, main.id, { enabled: false }), 12).map(x => x[0])).toEqual(['title', 'i'])
    expect(see(ops.updateClip(p, main.id, { use: 'audio' }), 12).map(x => x[0])).toEqual(['title', 'i'])
  })
})

it('wraps titles by words and keeps their line breaks', () => {
  expect(wrap('one two three\nfour', 7, s => s.length)).toEqual(['one two', 'three', 'four'])
  expect(wrap('unbreakable', 4, s => s.length)).toEqual(['unbreakable'])
})
