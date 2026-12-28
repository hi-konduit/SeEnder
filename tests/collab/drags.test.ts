/**
 * A drag shows the film as it was when the drag began, and writes on release. In a room someone else may have changed the
 * same clip in between: their change must stay. The real drags in two browsers are in tests/multiplayer/run.mjs.
 */
import { describe, expect, it } from 'vitest'
import * as craft from '../../src/core/craft'
import * as ops from '../../src/core/ops'
import type { Asset, Project } from '../../src/core/types'
import { keyDrag, volumeDrag } from '../../src/timeline/math'
import { VIDEO_PROPS } from '../../src/ui/controls'

const FILE: Asset = { id: 'a', kind: 'video', name: 'a.mp4', seconds: 20, hasVideo: true, hasAudio: true, size: 1 }

/** One clip of 100 frames that begins 50 frames into its file, with keyframes for size at 20 and volume at 30 and 60. */
function film(keys = true) {
  let p = ops.addAsset(ops.createProject('Room'), FILE)
  p = ops.appendClips(p, [ops.clipFromAsset(p, FILE, 50, 100)])
  const { id } = p.storyline[0]
  if (keys) {
    p = craft.setKey(p, id, 'scale', 20, 1.5)
    p = craft.setKey(p, id, 'volumeDb', 30, -6)
    p = craft.setKey(p, id, 'volumeDb', 60, -12)
  }
  return { p, id, clip: p.storyline[0] }
}
const volume = (p: Project) => p.storyline[0].keys?.volumeDb?.map(k => [k.at, k.value])
const size = (p: Project) => p.storyline[0].keys?.scale?.map(k => [k.at, k.value])

describe('volume line drag while someone else edits the same clip', () => {
  it('keeps the volume keyframe they added, and moves it along', () => {
    const { p, id, clip } = film()
    expect(volume(volumeDrag(clip, 3)(craft.setKey(p, id, 'volumeDb', 80, -20)))).toEqual([[80, -3], [110, -9], [130, -17]])
  })
  it('does not bring back the keyframe they removed', () => {
    const { p, id, clip } = film()
    expect(volume(volumeDrag(clip, 3)(craft.removeKey(p, id, 'volumeDb', 60)))).toEqual([[80, -3]])
  })
  it('keeps the keyframes they put on a plain line', () => {
    const { p, id, clip } = film(false)
    expect(volume(volumeDrag(clip, 3)(craft.setKey(p, id, 'volumeDb', 10, -10)))).toEqual([[60, -7]])
  })
  it('keeps their trim, their name and their size keyframe', () => {
    const { p, id, clip } = film()
    let theirs = ops.updateClip(craft.setKey(ops.trimClip(p, id, 'end', -25), id, 'scale', 40, 2), id, { name: 'Theirs' })
    theirs = volumeDrag(clip, 3)(theirs)
    expect(theirs.storyline[0]).toMatchObject({ duration: 75, name: 'Theirs' })
    expect(size(theirs)).toEqual([[70, 1.5], [90, 2]])
    expect(volume(theirs)).toEqual([[80, -3], [110, -9]])
  })
  it('leaves a clip they deleted deleted', () => {
    const { p, id, clip } = film()
    const gone = ops.deleteClips(p, [id])
    expect(volumeDrag(clip, 3)(gone).storyline).toEqual(gone.storyline)
  })
})

describe('keyframe drag while someone else edits the same clip', () => {
  it('keeps the other keyframes as they set them', () => {
    const { p, id, clip } = film()
    const theirs = craft.setKey(craft.setKey(p, id, 'volumeDb', 60, -1), id, 'scale', 70, 3)
    const both = keyDrag(clip, ['volumeDb'], 30, 40, -8)(theirs)
    expect(volume(both)).toEqual([[90, -8], [110, -1]])
    expect(size(both)).toEqual([[70, 1.5], [120, 3]])
    expect(size(keyDrag(clip, VIDEO_PROPS, 20, 25)(theirs))).toEqual([[75, 1.5], [120, 3]])
  })
  it('moves the same keyframe when they trimmed the start of the clip', () => {
    const { p, id, clip } = film()
    const theirs = ops.trimClip(p, id, 'start', 10)
    expect(theirs.storyline[0].start).toBe(60)
    expect(volume(keyDrag(clip, ['volumeDb'], 30, 40, -8)(theirs))).toEqual([[90, -8], [110, -12]])
    expect(size(keyDrag(clip, VIDEO_PROPS, 20, 25)(theirs))).toEqual([[75, 1.5]])
  })
  it('leaves a clip they deleted deleted', () => {
    const { p, id, clip } = film()
    const gone = ops.deleteClips(p, [id])
    expect(keyDrag(clip, ['volumeDb'], 30, 40, -8)(gone).storyline).toEqual(gone.storyline)
  })
})
