/** Saves the open project through the platform about one second after an edit. "Saved" means the platform said so. */
import { useEditor } from '../core/store'
import type { Project } from '../core/types'
import { platform } from '../platform'
import { useUi } from './uiState'

const DELAY_MS = 1000
export const LAST_PROJECT_KEY = 'seender.lastProject'

let timer: ReturnType<typeof setTimeout> | undefined
let queue: Promise<boolean> = Promise.resolve(true)
let started = false

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Watch the store once. Every project change that is not the stored one schedules a save. */
export function startAutosave() {
  if (started) return
  started = true
  useEditor.subscribe((s, prev) => {
    if (s.project !== prev.project && s.project !== useUi.getState().saved) scheduleSave()
  })
}

export function scheduleSave() {
  clearTimeout(timer)
  timer = setTimeout(() => void flushSave(), DELAY_MS)
}

/** Make `p` the open project. `stored` says the platform already has it; otherwise it is saved soon. */
export function adoptProject(p: Project, stored: boolean) {
  clearTimeout(timer)
  useUi.setState({ saved: stored ? p : null, saveError: null })
  useEditor.getState().load(p)
  localStorage.setItem(LAST_PROJECT_KEY, p.id)
}

/**
 * Write the open project now if it has changed. Writes happen one after another.
 * Resolves true when the open project is the stored one.
 */
export function flushSave(): Promise<boolean> {
  clearTimeout(timer)
  queue = queue.then(async () => {
    const p = useEditor.getState().project
    if (useUi.getState().saved !== p) {
      try {
        await platform.storeProject(p)
        localStorage.setItem(LAST_PROJECT_KEY, p.id)
        useUi.setState({ saved: p, saveError: null })
      } catch (e) {
        useUi.setState({ saveError: messageOf(e) })
      }
    }
    return useUi.getState().saved === useEditor.getState().project
  })
  return queue
}
