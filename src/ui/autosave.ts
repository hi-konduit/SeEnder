/** Saves the open project through the platform about one second after an edit. "Saved" means the platform said so. */
import { useEditor } from '../core/store'
import type { Project } from '../core/types'
import { platform } from '../platform'
import { useUi } from './uiState'

const DELAY_MS = 1000
export const LAST_PROJECT_KEY = 'seender.lastProject'
/** The unsaved project of a page that was closed or reloaded. A closing page cannot wait for the database, but this is written at once. */
const RESCUE_KEY = 'seender.rescue'

let timer: ReturnType<typeof setTimeout> | undefined
let queue: Promise<boolean> = Promise.resolve(true)
let started = false
/** False until the start has opened a project: before that, the empty one in the store is nobody's work. */
let opened = false

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Watch the store once. Every project change that is not the stored one schedules a save. */
export function startAutosave() {
  if (started) return
  started = true
  useEditor.subscribe((s, prev) => {
    if (s.project !== prev.project && s.project !== useUi.getState().saved) scheduleSave()
  })
  window.addEventListener('pagehide', leave)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') leave() })
}

/** One second after the first unsaved edit, also while more edits keep coming. */
export function scheduleSave() {
  opened = true
  timer ??= setTimeout(() => void flushSave(), DELAY_MS)
}

function cancelTimer() {
  clearTimeout(timer)
  timer = undefined
}

function leave() {
  const p = useEditor.getState().project
  if (!opened || useUi.getState().saved === p) return
  // Too big for this storage: the ordinary save below is what there is.
  // A new project may never have been saved, so the next start is told which one to open.
  try { localStorage.setItem(RESCUE_KEY, JSON.stringify(p)); localStorage.setItem(LAST_PROJECT_KEY, p.id) } catch { localStorage.removeItem(RESCUE_KEY) }
  void flushSave()
}

/** What `leave` kept of this project, if anything. It goes away once a save has worked. */
export function rescued(id: string): Project | null {
  try {
    const p = JSON.parse(localStorage.getItem(RESCUE_KEY) ?? 'null') as Project | null
    return p?.id === id ? p : null
  } catch { return null }
}

/** Make `p` the open project. `stored` says the platform already has it; otherwise it is saved soon. */
export function adoptProject(p: Project, stored: boolean) {
  opened = true
  cancelTimer()
  useUi.setState({ saved: stored ? p : null, saveError: null })
  useEditor.getState().load(p)
  localStorage.setItem(LAST_PROJECT_KEY, p.id)
}

/**
 * Write the open project now if it has changed. Writes happen one after another.
 * Resolves true when the open project is the stored one.
 */
export function flushSave(): Promise<boolean> {
  cancelTimer()
  queue = queue.then(async () => {
    const p = useEditor.getState().project
    if (useUi.getState().saved !== p) {
      try {
        await platform.storeProject(p)
        localStorage.setItem(LAST_PROJECT_KEY, p.id)
        localStorage.removeItem(RESCUE_KEY)
        useUi.setState({ saved: p, saveError: null })
      } catch (e) {
        useUi.setState({ saveError: messageOf(e) })
      }
    }
    return useUi.getState().saved === useEditor.getState().project
  })
  return queue
}
