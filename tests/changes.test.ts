import { describe, expect, it } from 'vitest'
import { changeName } from '../src/core/changes'
import * as ops from '../src/core/ops'
import { onlySolo, soloIn } from '../src/core/solo'
import type { Project } from '../src/core/types'

const film = (): Project => {
  const p = ops.createProject()
  return ops.appendClips(p, [ops.titleClip(p, 'One'), ops.titleClip(p, 'Two'), ops.titleClip(p, 'Three')])
}

describe('changeName', () => {
  const p: Project = { ...film(), assets: { a: { id: 'a', kind: 'image', name: 'a.png', seconds: 0, hasVideo: true, hasAudio: false, size: 1 } } }, [a, b] = p.storyline
  it.each<[string | null, Project]>([
    [null, p],
    ['split', ops.blade(p, 20)],
    ['delete title', ops.deleteClips(p, [a.id])],
    ['delete 2 titles', ops.deleteClips(p, [a.id, b.id])],
    ['delete title', ops.replaceWithGap(p, [b.id])],
    ['add title', ops.connectClip(p, ops.titleClip(p, 'Up'), 10, 1)],
    ['add marker', ops.addMarker(p, 5)],
    ['volume', ops.updateClip(p, a.id, { volumeDb: -6 })],
    ['on or off', ops.updateClip(p, a.id, { enabled: false })],
    ['position', ops.updateClip(p, a.id, { transform: { ...a.transform, x: 0.2 } })],
    ['move', { ...p, storyline: [b, a, p.storyline[2]] }],
    ['remove media', { ...p, assets: {} }],
    ['project name', { ...p, name: 'Other' }],
  ])('%s', (name, next) => expect(changeName(p, next)).toBe(name))
  it('reads an undo the right way round', () => {
    expect(changeName(ops.deleteClips(p, [a.id]), p)).toBe('add title')
  })
})

describe('solo', () => {
  const sounds = ['a', 'a:1', 'a/b', 'ab', 'c'].map(key => ({ key }))
  it('keeps every part of the chosen clips and nothing that only starts alike', () => {
    expect(onlySolo(sounds, ['a']).map(s => s.key)).toEqual(['a', 'a:1', 'a/b'])
    expect(onlySolo(sounds, [])).toBe(sounds)
  })
  it('is over when its clips are gone', () => {
    const p = film(), id = p.storyline[0].id
    expect(soloIn(p, [id])).toEqual([id])
    expect(soloIn(ops.deleteClips(p, [id]), [id])).toEqual([])
  })
})
