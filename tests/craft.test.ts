import { describe, expect, it } from 'vitest'
import { valueAt } from '../src/core/animate'
import { everyClip, groupClips, holdFrame, removeKey, rollEdit, setKey, setSpeed, setSpeeds, setValue, slipClip, speedRamp, ungroupClip, usedAssets, withoutLeftovers } from '../src/core/craft'
import { addAsset, appendClips, blade, clipFromAsset, connectClip, createProject, findPlaced, placeAll, projectDuration, setTransition, titleClip, trimClip } from '../src/core/ops'
import { localFrames, sourceFrame, speedParts } from '../src/core/retime'
import type { Asset, Project, StoryItem } from '../src/core/types'

const asset = (id: string, seconds = 10, kind: Asset['kind'] = 'video'): Asset => ({ id, kind, name: `${id}.mp4`, seconds: kind === 'image' ? 0 : seconds, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', size: 1 })
/** a, b, c: 100 frames each, from frame 50 of a 300 frame file. */
function film(): Project {
  let p = createProject()
  for (const id of ['a', 'b', 'c']) p = addAsset(p, asset(id))
  return appendClips(p, ['a', 'b', 'c'].map(id => clipFromAsset(p, p.assets[id], 50, 100)))
}
const clip = (p: Project, i: number) => p.storyline[i]
/** What each timeline frame shows, for checking that an edit moved nothing it should not. */
const picture = (p: Project) => placeAll(p).filter(c => c.clip.kind === 'media').flatMap(c => Array.from({ length: c.clip.duration }, (_, i) => `${c.at + i}:${c.clip.assetId}@${sourceFrame(c.clip, i)}`)).sort()

describe('speed at the edges', () => {
  it('a ramp leaves a clip that only shows one held frame as it is', () => {
    const p = film(), held = holdFrame(p, clip(p, 0).id, 40, 30), still = blade(blade(held, 45), 60)
    expect(speedRamp(still, clip(still, 1).id, 0.5, 3)).toBe(still)
  })
  it('a ramp on the last frame of a file stays inside the file', () => {
    for (const [from, to] of [[1, 3], [0.5, 3], [1, 0.5], [3, 0.5], [2, 3]]) {
      let p = addAsset(createProject(), asset('a', 4))
      p = appendClips(p, [clipFromAsset(p, p.assets.a, 119, 1)])
      const c = clip(speedRamp(p, clip(p, 0).id, from, to), 0)
      expect(c.start + c.duration).toBeLessThanOrEqual(Math.floor(c.retime!.points.at(-1)!.at + 1e-6))
    }
  })
})

describe('keyframes', () => {
  it('reads between keyframes and holds the ends', () => {
    let p = film()
    const { id } = clip(p, 0)
    p = setKey(setKey(p, id, 'scale', 10, 1, 'linear'), id, 'scale', 20, 2)
    const at = (f: number) => valueAt(clip(p, 0), 'scale', f)
    expect([at(0), at(10), at(15), at(20), at(99)]).toEqual([1, 1, 1.5, 2, 2])
  })
  it('stays on the picture through trims and cuts, for video and for titles', () => {
    for (const make of [(p: Project) => clip(p, 0).id, null]) {
      let p = film()
      if (!make) p = appendClips({ ...p, storyline: [] }, [titleClip(p, 'x', {}, 4)])
      const id = clip(p, 0).id
      p = setKey(setKey(p, id, 'x', 10, 0, 'linear'), id, 'x', 90, 80)
      expect(valueAt(clip(trimClip(p, id, 'start', 20), 0), 'x', 10)).toBe(20)
      const cut = blade(p, 40)
      expect(valueAt(clip(cut, 1), 'x', 10)).toBe(40)
      expect(valueAt(clip(cut, 0), 'x', 39)).toBe(29)
    }
  })
  it('sets the plain value without keyframes and a keyframe with them; removing the last one keeps what was seen', () => {
    let p = film()
    const { id } = clip(p, 0)
    p = setValue(p, id, 'opacity', 5, 0.5)
    expect(clip(p, 0).opacity).toBe(0.5)
    p = setValue(setKey(p, id, 'opacity', 0), id, 'opacity', 30, 0.9)
    expect(clip(p, 0).keys!.opacity).toHaveLength(2)
    p = removeKey(p, id, 'opacity', 30, true)
    expect(clip(p, 0).opacity).toBe(0.9)
    expect(clip(p, 0).keys).toBeUndefined()
  })
})

describe('speed', () => {
  it('keeps the part of the file and changes the length', () => {
    let p = film()
    const { id } = clip(p, 1)
    p = setSpeed(p, id, 2)
    expect(clip(p, 1).duration).toBe(50)
    expect([sourceFrame(clip(p, 1), 0), sourceFrame(clip(p, 1), 49)]).toEqual([50, 148])
    p = setSpeed(p, id, 0.5)
    expect(clip(p, 1).duration).toBe(200)
    expect(sourceFrame(clip(p, 1), 1)).toBe(50.5)
    p = setSpeed(p, id, 1)
    expect(clip(p, 1)).toEqual(clip(film(), 1) && { ...clip(film(), 1), id })
  })
  it('plays the same frames backwards', () => {
    let p = film()
    p = setSpeed(p, clip(p, 0).id, -1)
    const c = clip(p, 0)
    expect(c.duration).toBe(100)
    expect([sourceFrame(c, 0), sourceFrame(c, 99)]).toEqual([149, 50])
    expect(sourceFrame(clip(trimClip(p, c.id, 'start', 10), 0), 0)).toBe(139)
    expect(speedParts(c)).toEqual([{ from: 0, to: 100, source: 150, rate: -1 }])
  })
  it('can be trimmed out to the end of the slower file and no further', () => {
    let p = film()
    p = setSpeed(p, clip(p, 0).id, 0.5)
    expect(localFrames(p, clip(p, 0))).toBe(600)
    p = trimClip(p, clip(p, 0).id, 'end', 9999)
    expect(clip(p, 0).start + clip(p, 0).duration).toBe(600)
  })
  it('ramps, and covers the clip without holes', () => {
    let p = film()
    p = setSpeeds(p, clip(p, 0).id, [{ share: 0.5, rate: 1 }, { share: 0.5, rate: 0.25 }])
    expect(clip(p, 0).duration).toBe(250)
    expect(sourceFrame(clip(p, 0), 50)).toBeCloseTo(100)
    p = speedRamp(film(), clip(p, 0).id, 1, 4)
    expect(p.storyline).toHaveLength(3)
    const q = speedRamp(p, clip(p, 0).id, 1, 4)
    const parts = speedParts(clip(q, 0))
    expect(parts).toHaveLength(8)
    expect([parts[0].from, parts.at(-1)!.to]).toEqual([0, clip(q, 0).duration])
  })
  it('holds a frame and plays on', () => {
    let p = film()
    p = holdFrame(p, clip(p, 0).id, 40, 30)
    const c = clip(p, 0)
    expect(c.duration).toBe(130)
    expect([39, 40, 60, 70, 71].map(f => sourceFrame(c, f))).toEqual([89, 90, 90, 90, 91])
  })
  it('keeps keyframes and connected clips on the same picture, and dissolves inside the spare source', () => {
    let p = film()
    const { id } = clip(p, 0)
    p = setKey(connectClip(setTransition(p, id, 20), titleClip(p, 't', {}, 1), 40), id, 'scale', 40, 2)
    p = setSpeed(p, id, 2)
    expect(clip(p, 0).connected[0].offset).toBe(20)
    expect(clip(p, 0).keys!.scale![0].at - clip(p, 0).start).toBe(20)
    expect(clip(p, 0).transition!.duration).toBeLessThanOrEqual(50)
  })
  it('never lets two connected clips share a place after a speed change', () => {
    let p = film()
    const make = () => clipFromAsset(p, p.assets.b, 0, 30)
    p = connectClip(connectClip(p, make(), 0, 1), make(), 40, 1)
    p = setSpeed(p, clip(p, 0).connected[0].id, 0.25)
    expect(new Set(clip(p, 0).connected.map(c => c.lane)).size).toBe(2)
  })
})

describe('roll and slip', () => {
  it('rolls the cut only', () => {
    let p = film()
    p = connectClip(p, titleClip(p, 't', {}, 1), 105)
    const title = p.storyline[1].connected[0].id
    const q = rollEdit(p, clip(p, 0).id, 20)
    expect(q.storyline.map(c => [c.start, c.duration])).toEqual([[50, 120], [70, 80], [50, 100]])
    expect(findPlaced(q, title)!.at).toBe(105)
    expect(picture(q).filter(x => +x.split(':')[0] >= 120)).toEqual(picture(p).filter(x => +x.split(':')[0] >= 120))
    expect(rollEdit(p, clip(p, 0).id, 9999).storyline[1].duration).toBe(1)
    expect(rollEdit(p, clip(p, 0).id, -9999).storyline[0].duration).toBe(50)
  })
  it('slips inside the file', () => {
    const p = film(), { id } = clip(p, 1)
    expect(clip(slipClip(p, id, 30), 1)).toMatchObject({ start: 80, duration: 100 })
    expect(clip(slipClip(p, id, -999), 1).start).toBe(0)
    expect(clip(slipClip(p, id, 999), 1).start).toBe(200)
  })
})

describe('compound clips', () => {
  it('groups and ungroups a stretch of the storyline without moving a frame', () => {
    let p = film()
    p = connectClip(p, clipFromAsset(p, p.assets.c, 0, 30), 120, 2)
    const g = groupClips(p, [clip(p, 0).id, clip(p, 1).id])
    expect(g.project.storyline.map(c => [c.kind, c.duration])).toEqual([['compound', 200], ['media', 100]])
    expect(usedAssets(g.project)).toEqual(new Set(['a', 'b', 'c']))
    expect(picture(ungroupClip(g.project, g.id!))).toEqual(picture(p))
  })
  it('ungroups only the part a trimmed compound still shows', () => {
    const p = film()
    const g = groupClips(p, p.storyline.map(c => c.id))
    const q = ungroupClip(trimClip(trimClip(g.project, g.id!, 'start', 120), g.id!, 'end', -50), g.id!)
    expect(q.storyline.map(c => [c.assetId, c.start, c.duration])).toEqual([['b', 70, 80], ['c', 50, 50]])
    expect(trimClip(g.project, g.id!, 'end', 50)).toBe(g.project)
  })
  it('groups connected clips and puts them back', () => {
    let p = film()
    p = connectClip(connectClip(p, clipFromAsset(p, p.assets.a, 0, 30), 20, 1), clipFromAsset(p, p.assets.b, 0, 30), 40, 2)
    const ids = placeAll(p).filter(c => c.lane).map(c => c.clip.id)
    const g = groupClips(p, ids)
    expect(findPlaced(g.project, g.id!)).toMatchObject({ at: 20, lane: 1, clip: { duration: 50 } })
    expect(picture(ungroupClip(g.project, g.id!))).toEqual(picture(p))
    expect(projectDuration(g.project)).toBe(300)
  })
  it('nests, and forgets compounds nobody uses when saving', () => {
    const p = film()
    const a = groupClips(p, [clip(p, 0).id])
    const b = groupClips(a.project, a.project.storyline.slice(0, 2).map((c: StoryItem) => c.id))
    expect(Object.keys(withoutLeftovers(b.project).compounds!)).toHaveLength(2)
    expect(everyClip(b.project).filter(c => c.kind === 'media')).toHaveLength(3)
    expect(withoutLeftovers({ ...b.project, storyline: [] }).compounds).toBeUndefined()
  })
})
