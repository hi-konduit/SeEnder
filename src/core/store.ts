import { create } from 'zustand'
import { changeName } from './changes'
import { createProject, placeAll, projectDuration } from './ops'
import type { Asset, Id, Project, ProjectSettings } from './types'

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
  /**
   * Add imported media to the project and to every state in its history, so importing is never an undo step.
   * `settings`: the frame size and rate the first video gives a project that has none chosen yet.
   */
  addAssets(assets: Asset[], settings?: ProjectSettings): void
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

/** A shared project (collab/session.ts): edits go into the shared document, and undo takes back only your own. */
export interface Room {
  edit(prev: Project, next: Project, merge: boolean): void
  add(prev: Project, next: Project): void
  undo(): void
  redo(): void
  /** What the next undo or redo is about. */
  name(redo: boolean): string | null
}
let room: Room | null = null
export const setRoom = (r: Room | null) => { room = r }

/** Whether the drag in progress has made its undo step yet. Without one, a merged edit would hide in the step before it. */
let stepOpen = false

/** What the next undo or redo takes back or repeats, in a few words. In a room: your own last action. */
export function stepName(redo: boolean): string | null {
  if (room) return room.name(redo)
  const { project, past, future } = useEditor.getState()
  if (redo) return future.length ? changeName(project, future[0]) : null
  return past.length ? changeName(past.at(-1)!, project) : null
}

export const settle = (p: Project, s: Pick<EditorState, 'selection' | 'playhead'>) => {
  const there = new Set(placeAll(p).map(c => c.clip.id))
  return {
    project: p,
    selection: s.selection.filter(id => there.has(id)),
    playhead: Math.min(s.playhead, projectDuration(p)),
  }
}

export const useEditor = create<EditorState>((set, get) => ({
  project: createProject(),
  past: [], future: [], selection: [], playhead: 0, rate: 0, tool: 'select', snapping: true, pxPerFrame: 4,

  edit(fn, merge = false) {
    const s = get()
    const next = fn(s.project)
    if (!merge) stepOpen = false
    if (next === s.project) return
    merge = merge && stepOpen
    stepOpen = true
    if (room) return room.edit(s.project, next, merge)
    set({ ...settle(next, s), past: merge ? s.past : [...s.past, s.project].slice(-UNDO_LIMIT), future: [] })
  },
  addAssets(assets, settings) {
    const s = get()
    const before = JSON.stringify(s.project.settings)
    const added = Object.fromEntries(assets.map(a => [a.id, a]))
    // A state with clips keeps its own rate: its frame numbers are counted in it.
    const add = (p: Project): Project => ({
      ...p,
      settings: settings && !p.storyline.length && JSON.stringify(p.settings) === before ? settings : p.settings,
      assets: { ...p.assets, ...added },
    })
    if (room) return room.add(s.project, add(s.project))
    set({ project: add(s.project), past: s.past.map(add), future: s.future.map(add) })
  },
  undo() {
    stepOpen = false
    if (room) return room.undo()
    const s = get()
    const prev = s.past.at(-1)
    if (prev) set({ ...settle(prev, s), past: s.past.slice(0, -1), future: [s.project, ...s.future] })
  },
  redo() {
    stepOpen = false
    if (room) return room.redo()
    const s = get()
    const [next, ...future] = s.future
    if (next) set({ ...settle(next, s), past: [...s.past, s.project], future })
  },
  load(project) {
    stepOpen = false
    set({ project, past: [], future: [], selection: [], playhead: 0, rate: 0 })
  },
  select: selection => set({ selection }),
  seek: frame => set(s => ({ playhead: Math.max(0, Math.min(Math.round(frame), projectDuration(s.project))) })),
  setRate: rate => set({ rate }),
  setTool: tool => set({ tool }),
  toggleSnapping: () => set(s => ({ snapping: !s.snapping })),
  setZoom: z => set({ pxPerFrame: Math.max(0.02, Math.min(40, z)) }),
}))
