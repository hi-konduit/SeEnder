import { describe, expect, it } from 'vitest'
import { valueAt } from '../src/core/animate'
import { groupClips, holdFrame, setKey, setSpeed, speedRamp, stretchClip } from '../src/core/craft'
import { addAsset, appendClips, clipFromAsset, createProject } from '../src/core/ops'
import { sourceFrame, speedParts } from '../src/core/retime'
import type { Asset, Project } from '../src/core/types'
import { canSlip, copyClips, cutAt, nudgeEdge, paste, toolDrag, trimDrag } from '../src/timeline/math'
import { clipRate, dbHeight, gradeWith, isReversed, keyFrames, moveKeys, punchIn, reverse, slowZoom, speedLabel, speedTo } from '../src/ui/controls'

const asset = (id: string): Asset => ({ id, kind: 'video', name: `${id}.mp4`, seconds: 10, hasVideo: true, hasAudio: true, size: 1 })
/** a, b: 100 frames each, from frame 50 of a 300 frame file. */
function film(): Project {
  let p = createProject()
  for (const id of ['a', 'b']) p = addAsset(p, asset(id))
  return appendClips(p, ['a', 'b'].map(id => clipFromAsset(p, p.assets[id], 50, 100)))
}
const first = (p: Project) => p.storyline[0]
const id = (p: Project) => p.storyline[0].id

describe('keyframe moves and zooms', () => {
  it('moves a keyframe, the one in its way giving way', () => {
    let p = film()
    p = setKey(setKey(setKey(p, id(p), 'scale', 10, 1), id(p), 'scale', 20, 2), id(p), 'x', 10, 0.5)
    const q = moveKeys(p, id(p), ['scale', 'x'], 10, 20)
    expect(keyFrames(first(q), ['scale'])).toEqual([20])
    expect(keyFrames(first(q), ['x'])).toEqual([20])
    expect(valueAt(first(q), 'scale', 20)).toBe(1)
    expect(moveKeys(p, id(p), ['scale'], 11, 30)).toBe(p)
    expect(keyFrames(first(moveKeys(p, id(p), ['scale'], 10, 500)), ['scale'])).toEqual([20, 99])
  })
  it('punches in quickly and stays; near the end it starts early enough', () => {
    const p = film()
    const q = punchIn(p, id(p), 30)
    expect([0, 30, 36, 90].map(f => valueAt(first(q), 'scale', f))).toEqual([1, 1, 1.15, 1.15])
    expect(keyFrames(first(punchIn(p, id(p), 98)), ['scale'])).toEqual([93, 99])
    expect(punchIn(p, id(p), 100)).toBe(p)
  })
  it('zooms slowly over the whole clip', () => {
    const p = film()
    const q = slowZoom(p, id(p))
    expect(valueAt(first(q), 'scale', 0)).toBe(1)
    expect(valueAt(first(q), 'scale', 99)).toBeCloseTo(1.1)
  })
})

describe('speed', () => {
  it('labels and sums up a speed', () => {
    const p = film()
    expect([speedLabel(1), speedLabel(0), speedLabel(0.25), speedLabel(-2)]).toEqual(['100%', 'Hold', '25%', '-200%'])
    expect(clipRate(first(speedTo(p, id(p), 50)))).toBeCloseTo(0.5)
    expect(clipRate(first(holdFrame(p, id(p), 10, 100)))).toBeCloseTo(0.5)
  })
  it('keeps backwards when another speed is chosen, and reverse turns it round again', () => {
    const p = film()
    const back = reverse(p, id(p))
    expect(isReversed(first(back))).toBe(true)
    const fast = speedTo(back, id(p), 200)
    expect(clipRate(first(fast))).toBeCloseTo(-2)
    expect(clipRate(first(reverse(fast, id(p))))).toBeCloseTo(2)
    expect(first(speedTo(back, id(p), 100)).retime).toBeUndefined()
  })
  it('stretches a ramp and a hold: the same part of the file in more time', () => {
    for (const make of [(p: Project) => speedRamp(p, id(p), 1, 0.25), (p: Project) => holdFrame(p, id(p), 50, 40), (p: Project) => p]) {
      const p = make(film())
      const d = first(p).duration
      const q = stretchClip(p, id(p), d * 2)
      expect(first(q).duration).toBeGreaterThanOrEqual(d * 2 - 1)
      expect(sourceFrame(first(q), 0)).toBeCloseTo(sourceFrame(first(p), 0), 0)
      expect(sourceFrame(first(q), first(q).duration)).toBeCloseTo(sourceFrame(first(p), d), 0)
      expect(speedParts(first(q)).length).toBe(speedParts(first(p)).length)
    }
  })
  it('a stretch back to full speed leaves an ordinary clip', () => {
    const p = film()
    const q = stretchClip(setSpeed(p, id(p), 0.5), id(p), 100)
    expect(first(q).retime).toBeUndefined()
    expect([first(q).start, first(q).duration]).toEqual([50, 100])
  })
})

describe('trim tool', () => {
  it('finds the cuts and what can slip', () => {
    const p = film()
    const [a, b] = p.storyline
    expect([cutAt(p, a.id, 'start'), cutAt(p, a.id, 'end'), cutAt(p, b.id, 'start'), cutAt(p, b.id, 'end')]).toEqual([null, a.id, a.id, null])
    expect(canSlip(p, a)).toBe(true)
  })
  it('rolls and slips as far as the source goes, and says when it stopped', () => {
    const p = film()
    const roll = toolDrag(p, id(p), 'roll', 500)
    expect([roll.delta, roll.limit]).toEqual([99, true])
    // Dragging to the right shows an earlier part of the file.
    const slip = toolDrag(p, id(p), 'slip', 30)
    expect([first(slip.project).start, slip.limit]).toEqual([20, false])
    expect(toolDrag(p, id(p), 'slip', 80).limit).toBe(true)
    expect(first(nudgeEdge(p, { id: id(p), edge: 'end', mode: 'roll' }, 10)).duration).toBe(110)
    expect(first(nudgeEdge(p, { id: id(p), edge: 'end', mode: 'slip' }, -10)).start).toBe(60)
  })
  it('knows the end of a retimed file', () => {
    const p = setSpeed(film(), id(film()), 1)
    const slow = setSpeed(p, id(p), 0.5)
    expect(trimDrag(slow, id(slow), 'end', 2000).limit).toBe(true)
  })
})

describe('copy and paste', () => {
  it('gives every pasted clip new ids and leaves out compounds of another project', () => {
    const p = film()
    const done = paste(p, copyClips(p, [id(p)]), 200, false)
    expect(new Set(done.project.storyline.map(c => c.id)).size).toBe(3)
    const made = groupClips(p, [id(p)])
    const copied = copyClips(made.project, [made.id!])
    expect(paste(made.project, copied, 0, false).ids).toHaveLength(1)
    const other = createProject()
    expect(paste(other, copied, 0, false).project).toBe(other)
  })
})

describe('colour and level', () => {
  it('takes an untouched grade off the clip', () => {
    const c = film().storyline[0]
    expect(gradeWith(c, { exposure: 0 })).toBeUndefined()
    expect(gradeWith(c, { exposure: 1 })?.exposure).toBe(1)
    expect(gradeWith({ ...c, color: gradeWith(c, { look: 'x' }) }, { look: undefined })).toBeUndefined()
  })
  it('draws 0 dB three quarters up', () => expect([dbHeight(-60), dbHeight(0), dbHeight(12)]).toEqual([0, 0.75, 1]))
})
