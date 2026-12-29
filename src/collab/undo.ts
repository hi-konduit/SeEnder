/** Your own undo steps in a room, each with a name. Nobody else's change is ever in a step or in its name. */
import * as Y from 'yjs'
import { changeName } from '../core/changes'
import type { Project } from '../core/types'
import { LOCAL, undoScope } from './doc'

/** The project just before and just after one of your own edits. */
interface Part { from: Project; to: Project }

export class OwnUndo {
  private steps: Y.UndoManager

  constructor(private doc: Y.Doc) {
    this.steps = new Y.UndoManager(undoScope(doc), { trackedOrigins: new Set([LOCAL]), captureTimeout: Number.MAX_SAFE_INTEGER })
  }

  get undos() { return this.steps.undoStack.length }
  get redos() { return this.steps.redoStack.length }

  /** Before an edit is written: it gets a step of its own unless it goes on with the last one. */
  begin(merge: boolean) {
    if (!merge) this.steps.stopCapturing()
    return this.steps.undoStack.at(-1)
  }

  /** After it is written. `before` is what `begin` gave. */
  end(before: ReturnType<OwnUndo['begin']>, merge: boolean, from: Project, to: Project) {
    const step = this.steps.undoStack.at(-1)
    // Nothing of it was new to the document.
    if (!step || (step === before && !merge)) return
    const parts: Part[] = step.meta.get('parts') ?? []
    const last = parts.at(-1)
    // A drag goes on from where it was, unless someone else changed the film in between: that must not get into the name.
    if (last?.to === from) last.to = to
    else parts.push({ from, to })
    step.meta.set('parts', parts)
  }

  /** What the next undo or redo is about. */
  name(redo: boolean): string | null {
    const parts: Part[] = (redo ? this.steps.redoStack : this.steps.undoStack).at(-1)?.meta.get('parts') ?? []
    for (const { from, to } of parts) { const name = changeName(from, to); if (name) return name }
    return null
  }

  /**
   * Take back or repeat exactly the step that `name` tells. Yjs by itself goes on to older steps when others have
   * overwritten this one, and would take back something you were not told about.
   */
  go(redo: boolean) {
    const { steps } = this, from = redo ? 'redoStack' : 'undoStack', to = redo ? 'undoStack' : 'redoStack'
    const step = steps[from].at(-1)
    if (!step) return
    const older = steps[from].slice(0, -1), there = steps[to].at(-1)
    steps[from] = [step]
    // Yjs looks through both stacks to tell your own changes from others', so the older steps must be back by then.
    this.doc.once('beforeTransaction', () => { steps[from] = older })
    if (redo) steps.redo()
    else steps.undo()
    const back = steps[to].at(-1)
    if (back && back !== there) back.meta.set('parts', step.meta.get('parts'))
  }
}
