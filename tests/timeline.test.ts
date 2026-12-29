import { describe, expect, it } from 'vitest'
import * as ops from '../src/core/ops'
import type { Asset, Project } from '../src/core/types'
import * as m from '../src/timeline/math'

const asset = (id: string, seconds: number, kind: Asset['kind'] = 'video'): Asset =>
  ({ id, kind, name: `${id}.mp4`, seconds, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', size: 1 })

/** a(100) b(60) c(90), sources of 10 s from frame 30; music of 50 frames under b at 110. */
function film() {
  let p = ops.createProject('t')
  for (const n of ['a', 'b', 'c']) p = ops.addAsset(p, asset(n, 10))
  p = ops.addAsset(p, asset('s', 10, 'audio'))
  const clips = [['a', 100], ['b', 60], ['c', 90]].map(([n, d]) => ops.clipFromAsset(p, p.assets[n], 30, d as number))
  p = ops.appendClips(p, clips)
  const music = ops.clipFromAsset(p, p.assets.s, 0, 50)
  p = ops.connectClip(p, music, 110)
  const [a, b, c] = clips.map(x => x.id)
  return { p, a, b, c, s: music.id }
}
const order = (p: Project) => p.storyline.map(i => (i.kind === 'gap' ? 'gap' : i.assetId)).join('')
const where = (p: Project, id: string) => { const x = ops.findPlaced(p, id)!; return [x.lane, x.at, x.clip.duration] }

describe('layout', () => {
  it('finds the lane under the pointer', () => {
    const { p } = film()
    const l = m.layoutFor(p, 260)
    for (const lane of [2, 1, 0, -1, -2]) expect(m.laneAt(l, m.laneTop(l, lane) + m.laneHeight(lane) / 2)).toBe(lane)
    expect(m.laneTop(l, 1) + m.laneHeight(1)).toBeLessThan(l.storyTop)
  })
})

describe('snapping', () => {
  it('takes the closest point in reach', () => {
    expect(m.nearestSnap([0, 100, 104], 103, 8)).toBe(104)
    expect(m.nearestSnap([0, 100], 50, 8)).toBeNull()
  })
  it('snaps a moving clip by either edge', () => {
    expect(m.snapSpan([100], 103, 40, 8)).toEqual({ start: 100, line: 100 })
    expect(m.snapSpan([100], 57, 40, 8)).toEqual({ start: 60, line: 100 })
    expect(m.snapSpan([100], 20, 40, 8)).toEqual({ start: 20, line: null })
  })
})

describe('dragging', () => {
  it('lands before or after the clip under the pointer', () => {
    const { p, a, b, c } = film()
    for (const [id, at] of [[a, 0], [b, 100], [c, 160]] as const) expect(m.moveDrag(p, [id], id, 0, at)).toBe(p)
    expect(order(m.moveDrag(p, [b], b, 0, 49))).toBe('bac')
    expect(m.moveDrag(p, [b], b, 0, 146)).toBe(p)
    expect(order(m.moveDrag(p, [b], b, 0, 120, 206))).toBe('acb')
    // Over the right half of the very next clip is one place on, however long the dragged clip is.
    expect(order(m.moveDrag(p, [a], a, 0, 95, 145))).toBe('bac')
    expect(order(m.moveDrag(p, [a], a, 0, 120, 240))).toBe('bca')
  })
  it('moves a selection as one block', () => {
    const { p, a, b, c } = film()
    expect(order(m.moveDrag(p, [a, b], a, 0, 160, 210))).toBe('cab')
    expect(order(m.moveDrag(p, [a, c], c, 0, 0))).toBe('acb')
  })
  it('lifts to a lane and puts a connected clip back', () => {
    const { p, b, s } = film()
    const lifted = m.moveDrag(p, [b], b, 1, 20)
    expect(order(lifted)).toBe('ac')
    expect(where(lifted, b)).toEqual([1, 20, 60])
    expect(order(m.moveDrag(lifted, [b], b, 0, 100))).toBe('abc')
    expect(where(m.moveDrag(p, [s], s, -2, 12), s)).toEqual([-2, 12, 50])
  })
  it('goes one lane past the ones in use and no further', () => {
    const { p, b, s } = film()
    expect([m.clampLane(p, 22, [b]), m.clampLane(p, -9, [b]), m.clampLane(p, -9, [s]), m.clampLane(p, 0, [b])]).toEqual([1, -2, -1, 0])
  })
  it('keeps sound below', () => {
    const { p, s } = film()
    expect(where(m.moveDrag(p, [s], s, 2, 30), s)).toEqual([-1, 30, 50])
  })
  it('shifts several connected clips together', () => {
    const { p, s } = film()
    const two = ops.clipFromAsset(p, p.assets.s, 0, 20)
    const q = ops.connectClip(p, two, 10)
    const r = m.moveDrag(q, [s, two.id], s, -1, 130)
    expect([where(r, s)[1], where(r, two.id)[1]]).toEqual([130, 30])
  })
})

describe('trimming', () => {
  it('stops at the ends of the source and says so', () => {
    const { p, a } = film()
    expect(m.trimDrag(p, a, 'start', -999)).toMatchObject({ delta: -30, change: 30, limit: true })
    expect(m.trimDrag(p, a, 'end', 999)).toMatchObject({ delta: 170, change: 170, limit: true })
    expect(m.trimDrag(p, a, 'end', -999)).toMatchObject({ change: -99, limit: false })
    expect(m.trimDrag(p, a, 'start', 10)).toMatchObject({ delta: 10, change: -10, limit: false })
  })
  it('does not snap to what moves with the edge', () => {
    const { p, a } = film()
    expect(m.trimSnapPoints(p, a, 'end')).toEqual([0])
  })
})

describe('keys', () => {
  it('finds cuts', () => {
    const { p } = film()
    expect([m.nextCut(p, 100, 1), m.nextCut(p, 100, -1), m.nextCut(p, 250, 1)]).toEqual([160, 0, 250])
  })
  it('doubles the shuttle speed', () => {
    expect([m.shuttle(0, 'l'), m.shuttle(1, 'l'), m.shuttle(8, 'l'), m.shuttle(4, 'j'), m.shuttle(-2, 'j'), m.shuttle(8, 'k')]).toEqual([1, 2, 8, -1, -4, 0])
  })
  it('blades the selection, else the storyline', () => {
    const { p, s } = film()
    expect(order(m.bladeAt(p, 130, []))).toBe('abbc')
    const q = m.bladeAt(p, 130, [s])
    expect(order(q)).toBe('abc')
    expect(ops.placeAll(q).filter(c => c.lane === -1).length).toBe(2)
  })
})

describe('room for the lanes', () => {
  it('moves the storyline up when the sounds below need the space, and never over the lane above', () => {
    const { p, a } = film()
    let q = p
    for (const lane of [-1, -2, -3]) q = ops.connectClip(q, ops.clipFromAsset(p, p.assets[ops.findPlaced(p, a)!.clip.assetId!], 0, 20), 200, lane)
    const l = m.layoutFor(q, 300)
    expect(l.storyTop).toBeLessThan(m.layoutFor(p, 300).storyTop)
    expect(l.storyTop).toBeGreaterThanOrEqual(m.UP_H + 4)
    expect(l.height).toBe(300)
    expect(m.laneTop(l, -3) + m.laneHeight(-3)).toBeLessThanOrEqual(300)
  })
})

describe('clipboard', () => {
  it('inserts at the playhead, sound staying connected', () => {
    const { p, a, s } = film()
    const done = m.paste(p, m.copyClips(p, [a, s]), 100, false)
    expect(order(done.project)).toBe('aabc')
    expect(done.ids).not.toContain(a)
    expect(ops.placeAll(done.project).filter(c => c.lane < 0).length).toBe(2)
  })
  it('connects everything with Option+V', () => {
    const { p, a } = film()
    const done = m.paste(p, m.copyClips(p, [a]), 40, true)
    expect(order(done.project)).toBe('abc')
    expect(where(done.project, done.ids[0])).toEqual([1, 40, 100])
    expect(done.end).toBe(140)
  })
  it('connects what hung on a copied clip too, and never an empty gap', () => {
    const { p, a, s } = film()
    const sound = ops.placeAll(p).find(c => c.clip.id === s)!, host = sound.hostId!
    const done = m.paste(p, m.copyClips(p, [host]), 200, true)
    expect(done.ids.length).toBe(1 + p.storyline.find(i => i.id === host)!.connected.length)
    expect(ops.placeAll(done.project).filter(c => c.clip.name === sound.clip.name).length).toBe(2)
    const gapped = ops.replaceWithGap(p, [a]), gap = gapped.storyline.find(i => i.kind === 'gap')!
    expect(ops.placeAll(m.paste(gapped, m.copyClips(gapped, [gap.id]), 0, true).project).some(c => c.lane && c.clip.kind === 'gap')).toBe(false)
  })
})

describe('ruler', () => {
  it('never crowds the labels', () => {
    for (const ppf of [0.02, 0.3, 1, 4, 12, 40]) {
      const { major, minor } = m.tickStep(ppf, 30)
      expect(major * ppf).toBeGreaterThanOrEqual(90)
      expect(major % minor).toBe(0)
    }
  })
  it('has a tick on every second it has room for, at every frame rate and zoom', () => {
    for (const base of [24, 25, 30, 48, 50, 60]) for (let v = 0; v <= 1; v += 0.01) {
      const ppf = m.sliderToZoom(v), { major, minor } = m.tickStep(ppf, base)
      expect(major % minor).toBe(0)
      expect(minor * ppf >= 7 || minor === major).toBe(true)
      // Parts of a second fill it; longer steps are whole seconds.
      for (const s of [major, minor]) expect(s < base ? base % s : s % base).toBe(0)
    }
  })
  it('turns the slider into a zoom and back', () => {
    expect(m.sliderToZoom(m.zoomToSlider(4))).toBeCloseTo(4)
  })
})
