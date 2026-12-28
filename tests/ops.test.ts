import { describe, expect, it } from 'vitest'
import * as ops from '../src/core/ops'
import type { Asset, Project } from '../src/core/types'

const asset = (id: string, seconds: number, kind: Asset['kind'] = 'video'): Asset =>
  ({ id, kind, name: `${id}.mp4`, seconds, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', size: 1 })

/** a(100) b(60) c(90) at 30 fps, sources of 10 s, starting at source frame 30. */
function film(): { p: Project; ids: string[] } {
  let p = ops.createProject('t')
  for (const n of ['a', 'b', 'c', 'x']) p = ops.addAsset(p, asset(n, 10))
  p = ops.addAsset(p, asset('m', 10, 'audio'))
  const clips = [['a', 100], ['b', 60], ['c', 90]].map(([n, d]) => ops.clipFromAsset(p, p.assets[n], 30, d as number))
  p = ops.appendClips(p, clips)
  return { p, ids: clips.map(c => c.id) }
}
const row = (p: Project) => p.storyline.map(i => [i.kind === 'gap' ? 'gap' : i.assetId, i.start, i.duration])

describe('magnetic storyline', () => {
  it('inserts, and everything after it moves', () => {
    const { p } = film()
    const q = ops.insertClips(p, [ops.clipFromAsset(p, p.assets.x, 0, 20)], 100)
    expect(row(q)).toEqual([['a', 30, 100], ['x', 0, 20], ['b', 30, 60], ['c', 30, 90]])
  })
  it('splits a clip when inserting inside it', () => {
    const { p } = film()
    expect(row(ops.insertClips(p, [ops.clipFromAsset(p, p.assets.x, 0, 20)], 40)).slice(0, 3)).toEqual([['a', 30, 40], ['x', 0, 20], ['a', 70, 60]])
  })
  it('blades without losing a frame', () => {
    const { p } = film()
    const q = ops.blade(p, 130)
    expect(row(q)).toEqual([['a', 30, 100], ['b', 30, 30], ['b', 60, 30], ['c', 30, 90]])
    expect(ops.blade(p, 100)).toBe(p)
  })
  it('ripple deletes and lifts', () => {
    const { p, ids } = film()
    expect(row(ops.deleteClips(p, [ids[1]]))).toEqual([['a', 30, 100], ['c', 30, 90]])
    expect(row(ops.replaceWithGap(p, [ids[1]]))).toEqual([['a', 30, 100], ['gap', 0, 60], ['c', 30, 90]])
  })
  it('trims only as far as the source goes', () => {
    const { p, ids } = film()
    expect(row(ops.trimClip(p, ids[0], 'start', -999))[0]).toEqual(['a', 0, 130])
    expect(row(ops.trimClip(p, ids[0], 'end', 999))[0]).toEqual(['a', 30, 270])
    expect(row(ops.trimClip(p, ids[0], 'end', -999))[0]).toEqual(['a', 30, 1])
  })
  it('reorders', () => {
    const { p, ids } = film()
    expect(row(ops.moveToStoryline(p, ids[0], 3)).map(r => r[0])).toEqual(['b', 'c', 'a'])
    expect(row(ops.moveToStoryline(p, ids[2], 0)).map(r => r[0])).toEqual(['c', 'a', 'b'])
  })
})

describe('connected clips', () => {
  const music = (p: Project, d = 50) => ops.clipFromAsset(p, p.assets.m, 0, d)
  it('hang on the clip under them and travel with it', () => {
    const { p, ids } = film()
    const m = music(p)
    const q = ops.connectClip(p, m, 110)
    expect(ops.findPlaced(q, m.id)).toMatchObject({ at: 110, lane: -1, hostId: ids[1] })
    expect(ops.findPlaced(ops.moveToStoryline(q, ids[1], 0), m.id)!.at).toBe(10)
    expect(ops.findPlaced(ops.trimClip(q, ids[1], 'start', 5), m.id)!.at).toBe(105)
  })
  it('take the next lane when one is taken', () => {
    const { p } = film()
    const a = music(p), b = music(p)
    expect(ops.findPlaced(ops.connectClip(ops.connectClip(p, a, 10), b, 20), b.id)!.lane).toBe(-2)
  })
  it('go to the right half of a bladed clip', () => {
    const { p } = film()
    const m = music(p)
    const q = ops.blade(ops.connectClip(p, m, 50), 30)
    expect(q.storyline[1].connected[0]).toMatchObject({ id: m.id, offset: 20 })
    expect(ops.findPlaced(q, m.id)!.at).toBe(50)
  })
  it('blade and move on their own', () => {
    const { p, ids } = film()
    const m = music(p)
    const q = ops.blade(ops.connectClip(p, m, 10), 30, m.id)
    expect(ops.placeAll(q).filter(c => c.lane === -1).map(c => [c.at, c.clip.start, c.clip.duration])).toEqual([[10, 0, 20], [30, 20, 30]])
    const lifted = ops.moveToLane(p, ids[1], 20, 1)
    expect(row(lifted).map(r => r[0])).toEqual(['a', 'c'])
    expect(ops.findPlaced(lifted, ids[1])).toMatchObject({ at: 20, lane: 1 })
  })
  it('stay at their time when the last storyline clip is lifted', () => {
    const { p, ids } = film()
    const m = music(p)
    const q = ops.moveToLane(ops.connectClip(p, m, 200), ids[2], 160, 1)
    expect(ops.findPlaced(q, m.id)!.at).toBe(200)
  })
  it('get a gap to hang on past the end', () => {
    const { p } = film()
    const q = ops.connectClip(p, music(p), 300)
    expect(row(q).at(-1)).toEqual(['gap', 0, 100])
    expect(ops.projectDuration(q)).toBe(350)
  })
})

describe('dissolves', () => {
  it('shrink or go when a trim uses up the spare source', () => {
    const { p, ids } = film()
    const q = ops.setTransition(p, ids[0], 60)
    expect(ops.trimClip(q, ids[1], 'start', -20).storyline[0].transition!.duration).toBe(20)
    expect(ops.trimClip(q, ids[1], 'start', -30).storyline[0].transition).toBeUndefined()
    expect(ops.trimClip(q, ids[1], 'end', 5).storyline[0].transition!.duration).toBe(60)
  })
  it('make room by shortening clips that have no spare source', () => {
    const p0 = ops.addAsset(ops.createProject(), { id: 'v', kind: 'video', name: 'v.mp4', seconds: 5, hasVideo: true, hasAudio: false, size: 1 })
    const p = ops.appendClips(p0, [ops.clipFromAsset(p0, p0.assets.v), ops.clipFromAsset(p0, p0.assets.v)])
    const made = ops.addDissolve(p, p.storyline[0].id, 30)
    expect(made.trimmed).toBe(true)
    expect(made.project.storyline.map(c => [c.start, c.duration])).toEqual([[0, 135], [15, 135]])
    expect(made.project.storyline[0].transition!.duration).toBe(30)
    expect(ops.addDissolve(p, p.storyline[1].id, 30)).toEqual({ project: p, trimmed: false })
  })
  it('need spare source, and go away when a neighbour does', () => {
    const { p, ids } = film()
    const q = ops.setTransition(p, ids[0], 200)
    expect(q.storyline[0].transition!.duration).toBe(60)
    expect(ops.deleteClips(q, [ids[1], ids[2]]).storyline[0].transition).toBeUndefined()
  })
})

describe('the end of the film', () => {
  const music = (p: Project) => ops.clipFromAsset(p, p.assets.m, 0, 50)
  it('knows where the picture stops and cuts the sound there', () => {
    const { p, ids } = film()
    const total = ops.storyDuration(p)
    const q = ops.connectClip(p, music(p), total - 20)
    expect([ops.pictureEnd(q), ops.projectDuration(q) > total]).toEqual([total, true])
    const cut = ops.cutAfter(q, ops.pictureEnd(q))
    expect(ops.projectDuration(cut)).toBe(total)
    expect(cut.storyline.map(i => i.id)).toEqual(ids)
    expect(ops.cutAfter(cut, total)).toBe(cut)
    // Sound that only starts after the picture hangs on a gap; both go.
    expect(ops.cutAfter(ops.connectClip(p, music(p), total + 40), total).storyline.map(i => i.id)).toEqual(ids)
  })
})

describe('tidying up after an edit', () => {
  it('a clip that gets shorter keeps only the part of its fades that fits', () => {
    const { p, ids } = film()
    const faded = ops.updateClip(p, ids[0], { fadeIn: 50, fadeOut: 60 })
    const cut = ops.blade(faded, 20)
    expect(cut.storyline.slice(0, 2).map(i => [i.duration, i.fadeIn, i.fadeOut])).toEqual([[20, 20, 0], [80, 0, 60]])
    expect(ops.trimClip(faded, ids[0], 'end', -90).storyline[0]).toMatchObject({ duration: 10, fadeIn: 10, fadeOut: 10 })
  })
  it('connected clips that slide over each other get lanes of their own, in the same stacking order', () => {
    const { p, ids } = film()
    const title = (text: string) => ops.titleClip(p, text, {}, 1)
    let q = p
    for (const [t, at, lane] of [['low', 60, 1], ['later', 110, 1], ['high', 112, 2]] as const) q = ops.connectClip(q, title(t), at, lane)
    const lanes = (x: Project) => Object.fromEntries(ops.placeAll(x).filter(c => c.lane).map(c => [c.clip.title!.text, [c.at, c.lane]]))
    expect(lanes(q)).toEqual({ low: [60, 1], later: [110, 1], high: [112, 2] })
    // The storyline closes up by 30 frames: "later" is now under "low"'s end.
    expect(lanes(ops.trimClip(q, ids[0], 'end', -30))).toEqual({ low: [60, 1], later: [80, 2], high: [82, 3] })
  })
  it('sounds move down and pictures up', () => {
    const { p, ids } = film()
    let q = p
    for (const at of [60, 110]) q = ops.connectClip(q, ops.clipFromAsset(p, p.assets.m, 0, 30), at, -1)
    expect(ops.placeAll(ops.trimClip(q, ids[0], 'end', -30)).filter(c => c.lane).map(c => [c.at, c.lane])).toEqual([[60, -1], [80, -2]])
  })
  it('an edit that needs no tidying leaves the clips as they were', () => {
    const { p, ids } = film()
    expect(ops.updateClip(p, ids[0], { opacity: 0.5 }).storyline[1]).toBe(p.storyline[1])
  })
})
