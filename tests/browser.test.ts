import { describe, expect, it } from 'vitest'
import * as ops from '../src/core/ops'
import { useEditor } from '../src/core/store'
import type { Asset } from '../src/core/types'
import { unusedMedia } from '../src/platform/unused-media'
import { uniqueName } from '../src/ui/logic'

const asset = (id: string, path?: string): Asset =>
  ({ id, kind: 'video', name: `${id}.mp4`, seconds: 5, hasVideo: true, hasAudio: false, size: 1, path })

describe('import is not an undo step', () => {
  it('stays in every state of the history, with no new step', () => {
    useEditor.getState().load(ops.createProject('t'))
    useEditor.getState().edit(p => ({ ...p, name: 'one' }))
    useEditor.getState().edit(p => ({ ...p, name: 'two' }))
    useEditor.getState().undo()
    const size = { ...useEditor.getState().project.settings, width: 540, height: 960 }
    useEditor.getState().addAssets([asset('a')], size)
    const { past, project, future } = useEditor.getState()
    expect([past.length, future.length]).toEqual([1, 1])
    for (const p of [...past, project, ...future]) {
      expect(Object.keys(p.assets)).toEqual(['a'])
      expect(p.settings).toEqual(size)
    }
  })

  it('leaves the rate of a state that has clips', () => {
    useEditor.getState().load(ops.createProject('t'))
    useEditor.getState().edit(p => ops.appendClips(p, [ops.gapItem(30)]))
    useEditor.getState().undo()
    useEditor.getState().addAssets([asset('a')], { ...useEditor.getState().project.settings, fps: { num: 24, den: 1 } })
    expect(useEditor.getState().future[0].settings.fps).toEqual({ num: 30, den: 1 })
    expect(Object.keys(useEditor.getState().future[0].assets)).toEqual(['a'])
  })
})

describe('project names', () => {
  it('takes the first free number', () => {
    expect(uniqueName('Untitled', [])).toBe('Untitled')
    expect(uniqueName('Untitled', ['Untitled'])).toBe('Untitled 2')
    expect(uniqueName('Untitled 2', ['Untitled', 'Untitled 2'])).toBe('Untitled 3')
    expect(uniqueName('Trip 2024', ['Trip 2024'])).toBe('Trip 2024 2')
  })
})

describe('deleting a project', () => {
  it('erases only media no other project uses', () => {
    const other = ops.addAsset(ops.addAsset(ops.createProject('o'), asset('shared')), asset('new', '/data/media/copied/a.mp4'))
    expect(unusedMedia([asset('mine'), asset('mine'), asset('shared'), asset('copied')], [other])).toEqual(['mine'])
  })
})
