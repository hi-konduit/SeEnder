import { create } from 'zustand'
import { createProject, findPlaced, projectDuration } from './ops'
import type { Id, Project } from './types'

export type Tool = 'select' | 'trim' | 'blade'
const UNDO_LIMIT = 200

interface EditorState {
  project: Project
  past: Project[]
  future: Project[]
  selection: Id[]
  /** Playhead, in project frames. The player moves it while playing. */
  playhead: number
  /** 0 is paused; 1, 2, 4, 8 forward; negative is backwards (J K L). */
  rate: number
  tool: Tool
  snapping: boolean
  /** Timeline zoom. */
  pxPerFrame: number

  /** Run one edit from ops.ts. One undo step, unless `merge` joins it to the last one (a drag in progress). */
  edit(fn: (p: Project) => Project, merge?: boolean): void
  undo(): void
  redo(): void
  /** Open another project; clears undo. */
  load(p: Project): void
  select(ids: Id[]): void
  seek(frame: number): void
  setRate(rate: number): void
  setTool(tool: Tool): void
  toggleSnapping(): void
  setZoom(pxPerFrame: number): void
}

const settle = (p: Project, s: EditorState) => ({
  project: p,
  selection: s.selection.filter(id => findPlaced(p, id)),
  playhead: Math.min(s.playhead, projectDuration(p)),
})

export const useEditor = create<EditorState>((set, get) => ({
  project: createProject(),
  past: [], future: [], selection: [], playhead: 0, rate: 0, tool: 'select', snapping: true, pxPerFrame: 4,

  edit(fn, merge = false) {
    const s = get()
    const next = fn(s.project)
    if (next === s.project) return
    set({ ...settle(next, s), past: merge && s.past.length ? s.past : [...s.past, s.project].slice(-UNDO_LIMIT), future: [] })
  },
  undo() {
    const s = get()
    const prev = s.past.at(-1)
    if (prev) set({ ...settle(prev, s), past: s.past.slice(0, -1), future: [s.project, ...s.future] })
  },
  redo() {
    const s = get()
    const [next, ...future] = s.future
    if (next) set({ ...settle(next, s), past: [...s.past, s.project], future })
  },
  load: project => set({ project, past: [], future: [], selection: [], playhead: 0, rate: 0 }),
  select: selection => set({ selection }),
  seek: frame => set(s => ({ playhead: Math.max(0, Math.min(Math.round(frame), projectDuration(s.project))) })),
  setRate: rate => set({ rate }),
  setTool: tool => set({ tool }),
  toggleSnapping: () => set(s => ({ snapping: !s.snapping })),
  setZoom: z => set({ pxPerFrame: Math.max(0.02, Math.min(40, z)) }),
}))
