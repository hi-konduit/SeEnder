import { describe, expect, it } from 'vitest'
import { addMarker, appendClips, clipFromAsset, connectClip, createProject, newId, updateClip } from '../src/core/ops'
import type { Asset, Project, Rational } from '../src/core/types'
import { NEUTRAL } from '../src/core/color'
import { groupClips, holdFrame, setKey, setSpeed, speedRamp } from '../src/core/craft'
import { valueAt } from '../src/core/animate'
import { exportFcpxml, importFcpxml } from '../src/fcpxml'
import { canValidate, RATES, shape, validate } from './fcpxml-support'

/** A project with one 40-second video and one 90-frame clip on the storyline. */
function plain(fps: Rational): Project {
  const video: Asset = { id: newId(), size: 1, kind: 'video', name: 'Beach & "Dunes".mov', seconds: 40, width: 1920, height: 1080, fps, hasVideo: true, hasAudio: true }
  const p0 = { ...createProject('Features', fps, 1920, 1080), assets: { [video.id]: video } }
  return appendClips(p0, [clipFromAsset(p0, video, 0, 90)])
}

/** Writes, checks against the DTD, reads back. */
function trip(p: Project) {
  const { xml, notes } = exportFcpxml(p)
  if (canValidate) expect(() => validate(xml)).not.toThrow()
  const r = importFcpxml(xml)
  return { xml, exportNotes: notes, back: r.project, readNotes: r.notes }
}

function expectSame(p: Project) {
  expect(shape(trip(p).back)).toEqual(shape(p))
}

const first = (p: Project) => p.storyline[0].id

describe.each(RATES)('features round trip at %s fps', (_label, fps) => {
  it('keyframes: opacity, volume, scale and rotation, with smooth, linear and hold', () => {
    let p = plain(fps)
    const id = first(p)
    p = setKey(p, id, 'opacity', 0, 1, 'hold')
    p = setKey(p, id, 'opacity', 30, 0.25, 'linear')
    p = setKey(p, id, 'opacity', 60, 0.5, 'smooth')
    p = setKey(p, id, 'volumeDb', 0, -6, 'linear')
    p = setKey(p, id, 'volumeDb', 45, 3, 'smooth')
    p = setKey(p, id, 'scale', 0, 1, 'linear')
    p = setKey(p, id, 'scale', 45, 1.5, 'smooth')
    p = setKey(p, id, 'rotation', 0, 0, 'smooth')
    p = setKey(p, id, 'rotation', 45, 90, 'smooth')
    expectSame(p)
  })

  it('keyframes: position x and y, with the same key times, round trip exactly', () => {
    let p = plain(fps)
    const id = first(p)
    p = setKey(p, id, 'x', 0, -0.5, 'linear')
    p = setKey(p, id, 'y', 0, 0.2, 'linear')
    p = setKey(p, id, 'x', 45, 0.5, 'smooth')
    p = setKey(p, id, 'y', 45, -0.3, 'smooth')
    expectSame(p)
  })

  it('position with x and y keys at different times, same curves: the values match at every frame', () => {
    // Final Cut has one "position" key list, so the file adds keys on the other axis; the values stay the same
    let p = plain(fps)
    const id = first(p)
    p = setKey(p, id, 'x', 0, -0.5, 'linear')
    p = setKey(p, id, 'x', 45, 0.5, 'linear')
    p = setKey(p, id, 'y', 0, 0.2, 'linear')
    p = setKey(p, id, 'y', 30, -0.3, 'linear')
    const back = trip(p).back.storyline[0]
    for (const f of [0, 10, 15, 30, 40, 45]) {
      expect(valueAt(back, 'x', f)).toBeCloseTo(valueAt(p.storyline[0], 'x', f), 6)
      expect(valueAt(back, 'y', f)).toBeCloseTo(valueAt(p.storyline[0], 'y', f), 6)
    }
  })

  it('KNOWN LIMIT: position with different curves at different times keeps each axis at its own keys', () => {
    // One curve per keyframe time is shared by x and y. Where they disagree, the stretch between keys can change shape.
    let p = plain(fps)
    const id = first(p)
    p = setKey(p, id, 'x', 0, -0.5, 'linear')
    p = setKey(p, id, 'x', 45, 0.5, 'smooth')
    p = setKey(p, id, 'y', 0, 0.2, 'linear')
    p = setKey(p, id, 'y', 30, -0.3, 'smooth')
    const back = trip(p).back.storyline[0]
    for (const f of [0, 30, 45]) {
      expect(valueAt(back, 'x', f)).toBeCloseTo(valueAt(p.storyline[0], 'x', f), 6)
      expect(valueAt(back, 'y', f)).toBeCloseTo(valueAt(p.storyline[0], 'y', f), 6)
    }
  })

  it('speed: constant, reverse, ramp and a held frame', () => {
    const constant = setSpeed(plain(fps), first(plain(fps)), 2)
    expectSame(constant)
    const reverse = setSpeed(plain(fps), first(plain(fps)), -1)
    expectSame(reverse)
    const ramp = speedRamp(plain(fps), first(plain(fps)), 0.5, 2)
    expectSame(ramp)
    const hold = holdFrame(plain(fps), first(plain(fps)), 30, 15)
    expectSame(hold)
  })

  it('compound clips: a group reads back as the same storyline, and nested groups too', () => {
    let p = plain(fps)
    const video = Object.values(p.assets)[0]
    p = appendClips(p, [clipFromAsset(p, video, 90, 60), clipFromAsset(p, video, 150, 30)])
    const a = p.storyline[0].id
    const g1 = groupClips(p, [p.storyline[1].id, p.storyline[2].id], 'Inner')
    expectSame(g1.project)
    const g2 = groupClips(g1.project, [a, g1.id!], 'Outer')
    expectSame(g2.project)
  })

  it('connected clips hang on a compound and stay hanging on it', () => {
    let p = plain(fps)
    const video = Object.values(p.assets)[0]
    p = appendClips(p, [clipFromAsset(p, video, 90, 60)])
    const g = groupClips(p, [p.storyline[1].id], 'Group')
    p = connectClip(g.project, { ...clipFromAsset(g.project, video, 0, 30), name: 'Hangs', use: 'video' }, 100, 1)
    expectSame(p)
    const back = trip(p).back
    expect(back.storyline[1].kind).toBe('compound')
    expect(back.storyline[1].connected.map(c => c.name)).toEqual(['Hangs'])
  })

  it('colour, a LUT and EQ are carried and read back exactly, with a plain warning', () => {
    let p = plain(fps)
    const lutId = newId()
    p = { ...p, luts: { [lutId]: { id: lutId, name: 'Warm.cube', size: 2, data: Buffer.alloc(48, 7).toString('base64') } } }
    p = updateClip(p, first(p), {
      color: { ...NEUTRAL, exposure: 0.5, contrast: -0.2, saturation: 0.3, temperature: 0.1, tint: -0.1, lookAmount: 0.6, lut: lutId },
      eq: 'voice',
    })
    expectSame(p)
    const { readNotes, exportNotes } = trip(p)
    expect(exportNotes.join(' ')).toMatch(/Final Cut will not show the colour/)
    expect(readNotes).toEqual(expect.any(Array))
  })

  it('everything together on one timeline', () => {
    let p = plain(fps)
    const video = Object.values(p.assets)[0]
    const id = first(p)
    p = setKey(p, id, 'opacity', 0, 1, 'hold')
    p = setKey(p, id, 'opacity', 30, 0.25, 'linear')
    p = setKey(p, id, 'x', 0, 0.1, 'linear')
    p = setKey(p, id, 'y', 0, -0.1, 'linear')
    p = setKey(p, id, 'x', 60, 0.4, 'smooth')
    p = setKey(p, id, 'y', 60, 0.2, 'smooth')
    p = setKey(p, id, 'volumeDb', 0, -3, 'smooth')
    p = setSpeed(p, id, 0.5)
    p = appendClips(p, [clipFromAsset(p, video, 0, 60), clipFromAsset(p, video, 60, 30)])
    const g = groupClips(p, [p.storyline[1].id, p.storyline[2].id], 'Scene')
    p = connectClip(g.project, { ...clipFromAsset(g.project, video, 0, 30), name: 'Overlay', use: 'video' }, 5, 1)
    const lutId = newId()
    p = { ...p, luts: { [lutId]: { id: lutId, name: 'Look.cube', size: 2, data: Buffer.alloc(48, 3).toString('base64') } } }
    p = updateClip(p, p.storyline[1].id, { color: { ...NEUTRAL, exposure: -0.4, lut: lutId, lookAmount: 0.8 }, eq: 'bass' })
    p = addMarker(p, 20, 'Beat & "drop"')
    expectSame(p)
  })
})

describe('keyframe times stay in the clip\'s own time', () => {
  it('a key at frame 30 of a clip that starts at frame 90 still reads back at 30', () => {
    let p = plain(RATES[0][1])
    const video = Object.values(p.assets)[0]
    p = appendClips(p, [clipFromAsset(p, video, 0, 90)])
    const id = p.storyline[1].id
    p = setKey(p, id, 'opacity', 30, 0.5, 'smooth')
    const back = trip(p).back.storyline[1]
    expect(back.keys?.opacity?.map((k: { at: number }) => k.at)).toEqual([30])
    expect(back.start).toBe(p.storyline[1].start)
  })
})
