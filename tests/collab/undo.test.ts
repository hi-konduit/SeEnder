/** Undo in a room: every step has the name of your own action, whatever others do in between. */
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { build, reuse, write } from '../../src/collab/doc'
import { OwnUndo } from '../../src/collab/undo'
import * as ops from '../../src/core/ops'
import type { Project } from '../../src/core/types'

/** Two people whose changes reach each other at once. */
function room() {
  let p = ops.createProject('Room')
  p = ops.appendClips(p, [ops.titleClip(p, 'One'), ops.titleClip(p, 'Two'), ops.titleClip(p, 'Three')])
  const first = new Y.Doc()
  write(first, null, p, false)
  const person = (doc: Y.Doc) => {
    const undo = new OwnUndo(doc)
    let project = build(doc)
    const show = () => { project = reuse(project, build(doc)) }
    doc.on('update', (_, origin) => { if (origin === 'remote') show() })
    return {
      doc, undo,
      get project() { return project },
      edit(fn: (p: Project) => Project, merge = false) {
        const from = project, next = fn(from), before = undo.begin(merge)
        write(doc, from, next)
        project = reuse(next, build(doc))
        undo.end(before, merge, from, project)
      },
      go(redo = false) { const name = undo.name(redo); undo.go(redo); show(); return name },
    }
  }
  const second = new Y.Doc()
  Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
  const a = person(first), b = person(second)
  first.on('update', (u, origin) => { if (origin !== 'remote') Y.applyUpdate(second, u, 'remote') })
  second.on('update', (u, origin) => { if (origin !== 'remote') Y.applyUpdate(first, u, 'remote') })
  return { a, b, ids: p.storyline.map(c => c.id) }
}

describe('undo names in a room', () => {
  it('names your own steps back and forth while someone else edits', () => {
    const { a, b, ids } = room(), start = a.project
    a.edit(p => ops.blade(p, 20))
    b.edit(p => ops.updateClip(p, ids[2], { volumeDb: -3 }))
    a.edit(p => ops.trimClip(p, ids[1], 'end', -10))
    b.edit(p => ops.addMarker(p, 5))
    a.edit(p => ops.deleteClips(p, [ids[2]]))
    b.edit(p => ops.updateClip(p, ids[1], { enabled: false }))
    expect([a.go(), a.go(), a.go(), a.go()]).toEqual(['delete title', 'trim', 'split', null])
    expect(a.project.storyline).toHaveLength(3)
    expect(a.project.storyline.map(c => c.duration)).toEqual(start.storyline.map(c => c.duration))
    expect(a.project).toMatchObject({ markers: [{ frame: 5 }], storyline: [{}, { enabled: false }, { volumeDb: -3 }] })
    expect([a.go(true), a.go(true), a.go(true), a.go(true)]).toEqual(['split', 'trim', 'delete title', null])
    expect([b.go(), b.go(), b.go()]).toEqual(['on or off', 'add marker', 'volume'])
    expect(b.project).toEqual(a.project)
  })
  it('a drag in many parts keeps its name when someone else edits in the middle of it', () => {
    const { a, b, ids } = room()
    a.edit(p => ops.updateClip(p, ids[0], { volumeDb: -1 }))
    b.edit(p => ops.deleteClips(p, [ids[2]]))
    a.edit(p => ops.updateClip(p, ids[0], { volumeDb: -5 }), true)
    expect(a.undo.undos).toBe(1)
    expect(a.go()).toBe('volume')
    expect(a.project.storyline.map(c => c.volumeDb)).toEqual([0, 0])
    expect(a.undo.name(true)).toBe('volume')
  })
  it('takes back only the step it names when someone else has overwritten that one', () => {
    const { a, b, ids } = room()
    a.edit(p => ops.blade(p, 20))
    a.edit(p => ops.updateClip(p, ids[2], { volumeDb: -6 }))
    b.edit(p => ops.updateClip(p, ids[2], { volumeDb: -9 }))
    const before = a.project
    expect(a.go()).toBe('volume')
    expect(a.project).toBe(before)
    expect(a.go()).toBe('split')
    expect(a.project.storyline).toHaveLength(3)
    expect(a.project.storyline[2].volumeDb).toBe(-9)
  })
  it('goes through several changes of the same thing one by one', () => {
    const { a, ids } = room(), set = (volumeDb: number) => a.edit(p => ops.updateClip(p, ids[0], { volumeDb })), now = () => a.project.storyline[0].volumeDb
    for (const v of [-1, -2, -3]) set(v)
    const seen: number[] = []
    for (const redo of [false, false, true, false, false, true, true, true]) { a.go(redo); seen.push(now()) }
    expect(seen).toEqual([-2, -1, -2, -1, 0, -1, -2, -3])
  })
  it('an edit that writes nothing leaves the name before it alone', () => {
    const { a } = room()
    a.edit(p => ops.blade(p, 20))
    a.edit(p => ({ ...p }))
    expect(a.undo.undos).toBe(1)
    expect(a.undo.name(false)).toBe('split')
  })
})
