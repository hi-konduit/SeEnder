/** Backup (Linux app only): when it runs, what it says, conflicts and restore. The work is in src-tauri/src/backup.rs. */
import { Channel, invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { newId } from '../core/ops'
import { useEditor } from '../core/store'
import type { Id, Project } from '../core/types'
import { exportFcpxml } from '../fcpxml'
import { reopen, useProxies } from '../media/proxies'
import { platform } from '../platform'
import { stillThere } from '../platform/desktop'
import { notify, refreshProjects } from '../ui/actions'
import { adoptProject, flushSave, messageOf } from '../ui/autosave'
import { uniqueName } from '../ui/logic'
import { useUi } from '../ui/uiState'
import { isEmpty, originalBytes, originalsOf, type Conflict, type Settings, type Status, type Step } from './logic'

const AFTER_SAVE_MS = 5000
const RETRY_MS = 30_000

export interface Listed { id: Id; name: string; modified: string }
export interface Stored { assetId: Id; name: string; bytes: number }

interface State {
  settings: Settings | null
  status: Status
  conflicts: Conflict[]
  /** What the first upload would send, shown before it happens. */
  plan: { files: number; bytes: number } | null
  list: Listed[] | null
  /** Originals the backup has for files that are not on this computer. */
  fetchable: Stored[]
  originalBytes: number
  /** Something asked for here is under way, or why it failed. */
  busy: string
  error: string
}

export const useBackup = create<State>(() => ({
  settings: null, status: { kind: 'idle' }, conflicts: [], plan: null, list: null, fetchable: [], originalBytes: 0, busy: '', error: '',
}))

const set = useBackup.setState
export const available = () => platform.kind === 'desktop'

let timer: ReturnType<typeof setTimeout> | undefined
let running = false
let again = false
/** "Keep mine": the other computer's version that the next run may replace. */
const replace: Record<Id, string> = {}

async function savedProjects(): Promise<Project[]> {
  const out: Project[] = []
  for (const saved of await platform.listProjects()) {
    const p = await platform.loadProject(saved.id).catch(() => null)
    if (p && !isEmpty(p)) out.push(p)
  }
  return out
}

async function handOver() {
  await flushSave()
  const originals = !!useBackup.getState().settings?.originals
  return (await savedProjects()).map(p => {
    // A project the XML cannot describe is still backed up.
    let xml = ''
    try { xml = exportFcpxml(p).xml } catch (e) { console.warn(`No FCPXML for ${p.name}`, e) }
    return { id: p.id, name: p.name, json: JSON.stringify(p), xml, assets: Object.keys(p.assets), originals: originals ? originalsOf(p) : [], replace: replace[p.id] }
  })
}

const allowed = () => {
  const s = useBackup.getState().settings
  return !!s?.enabled && s.confirmed
}

export function schedule(ms = AFTER_SAVE_MS) {
  if (!allowed()) return
  clearTimeout(timer)
  timer = setTimeout(() => void run(), ms)
}

export async function run(): Promise<void> {
  clearTimeout(timer)
  if (!allowed()) return
  if (running) { again = true; return }
  running = true
  again = false
  set({ status: { kind: 'checking' } })
  let retry = false
  try {
    const progress = new Channel<Step>()
    progress.onmessage = step => { if (running && step.total) set({ status: { kind: 'uploading', step } }) }
    const out = await invoke<{ done: Id[]; conflicts: Conflict[] }>('backup_run', { projects: await handOver(), progress })
    for (const id of out.done) delete replace[id]
    const before = useBackup.getState().conflicts
    set({ conflicts: out.conflicts, status: { kind: out.conflicts.length ? 'conflict' : 'current' } })
    if (out.conflicts.some(c => !before.some(b => b.id === c.id)))
      notify('Backup conflict: another computer changed a project. Open Backup to choose.')
  } catch (e) {
    const reason = messageOf(e)
    retry = reason.startsWith('offline: ')
    set({ status: reason === 'stopped' ? { kind: 'stopped' } : retry ? { kind: 'waiting', reason: reason.slice(9) } : { kind: 'failed', reason } })
    if (reason === 'stopped') again = false
  } finally {
    running = false
  }
  if (again) schedule()
  else if (retry) schedule(RETRY_MS)
}

export async function stop() {
  clearTimeout(timer)
  again = false
  await invoke('backup_stop')
  set({ status: { kind: 'stopped' } })
}

/** Run a click's work and say what went wrong. */
async function asked(what: string, work: () => Promise<void>) {
  // One at a time: two of these would write over each other's projects.
  if (useBackup.getState().busy) return
  set({ busy: what, error: '' })
  try { await work() }
  catch (e) { set({ error: messageOf(e).replace(/^offline: /, 'No connection: ') }) }
  finally { set({ busy: '' }) }
}

export const dryRun = () => asked('Looking at what would be uploaded…', async () => {
  set({ plan: null })
  const plan = await invoke<{ files: number; bytes: number; conflicts: Conflict[] }>('backup_plan', { projects: await handOver() })
  set({ plan, conflicts: plan.conflicts })
})

/** Only reads, so it does not count as work under way. */
export async function load() {
  try { set({ settings: await invoke<Settings>('backup_settings'), originalBytes: originalBytes(await savedProjects()) }) }
  catch (e) { set({ error: messageOf(e) }) }
}

/** Changing where or what is backed up asks again before anything goes up. */
export async function change(patch: Partial<Settings>) {
  const before = useBackup.getState().settings
  if (!before) return
  const { effectiveRemote: _, ...settings } = { ...before, ...patch }
  if ((patch.remote !== undefined && patch.remote !== before.remote) || (patch.originals !== undefined && patch.originals !== before.originals) || patch.enabled === false)
    settings.confirmed = false
  await asked('Saving…', async () => {
    if (!settings.enabled || !settings.confirmed) await stop()
    await invoke('backup_save_settings', { settings })
    set({ settings: await invoke<Settings>('backup_settings'), plan: null })
  })
  const now = useBackup.getState().settings
  if (now?.enabled && !now.confirmed) await dryRun()
  else schedule(0)
}

export const confirm = () => change({ confirmed: true })

/** Put `p` in place of the saved project with its id, on screen too when it is the open one. */
async function put(p: Project) {
  if (useEditor.getState().project.id === p.id) {
    adoptProject(p, false)
    if (!(await flushSave())) throw new Error('The project could not be saved.')
  } else await platform.storeProject(p)
}

const copyOf = async (p: Project, note: string): Promise<Project> =>
  ({ ...p, id: newId(), name: uniqueName(`${p.name} (${note})`, (await platform.listProjects()).map(s => s.name)) })

const fetch = (id: Id, mine: string | null, adopt: boolean) =>
  invoke<{ json: string; originals: Stored[] }>('backup_fetch', { id, mine, adopt })

export const resolve = (conflict: Conflict, how: 'mine' | 'theirs' | 'both') => asked('Solving the conflict…', async () => {
  const { id } = conflict
  if (how === 'mine') replace[id] = conflict.hash
  else {
    clearTimeout(timer)
    await flushSave()
    const mine = await platform.loadProject(id)
    if (!mine) throw new Error('That project is gone from this computer.')
    if (how === 'theirs') await put(JSON.parse((await fetch(id, JSON.stringify(mine), true)).json) as Project)
    else {
      const theirs = JSON.parse((await fetch(id, null, true)).json) as Project
      const copy = await copyOf(mine, 'this computer')
      const open = useEditor.getState().project.id === id
      await platform.storeProject(copy)
      // Work in progress stays on screen, under its new name.
      if (open) adoptProject(copy, true)
      await platform.storeProject(theirs)
    }
    await refreshProjects()
  }
  set(s => ({ conflicts: s.conflicts.filter(c => c.id !== id), status: { kind: 'checking' } }))
  void run()
})

export const browse = () => asked('Reading the backup…', async () => {
  set({ list: await invoke<Listed[]>('backup_list') })
})

/** Open a project from the backup. A different one of the same name on this computer is left alone. */
export const restore = (item: Listed) => asked(`Getting “${item.name}”…`, async () => {
  set({ fetchable: [] })
  if (!(await flushSave())) throw new Error('The open project is not saved.')
  const mine = await platform.loadProject(item.id)
  const fetched = await fetch(item.id, null, false)
  let p = JSON.parse(fetched.json) as Project
  if (mine && JSON.stringify(mine) !== fetched.json) p = await copyOf(p, 'from backup')
  // Remember which version this computer has, so that the next save is not taken for a conflict.
  else await fetch(item.id, null, true)
  adoptProject(p, false)
  await flushSave()
  await refreshProjects()
  const fetchable: Stored[] = []
  for (const stored of fetched.originals) {
    const asset = p.assets[stored.assetId]
    if (asset && !(await stillThere(asset))) fetchable.push(stored)
  }
  set({ fetchable })
  notify(`Opened “${p.name}” from the backup.`)
})

export const getOriginals = () => asked('Getting the originals…', async () => {
  const got = await invoke<[Id, string][]>('backup_originals', { wanted: useBackup.getState().fetchable })
  const ed = useEditor.getState()
  const moved = got.flatMap(([id, path]) => (ed.project.assets[id] ? [{ ...ed.project.assets[id], path }] : []))
  ed.addAssets(moved)
  for (const asset of moved) reopen(asset.id)
  set({ fetchable: [] })
  notify(`${moved.length} original ${moved.length === 1 ? 'file is' : 'files are'} on this computer now.`)
})

let started = false
export function startBackup() {
  if (started || !available()) return
  started = true
  useUi.subscribe((s, prev) => { if (s.saved && s.saved !== prev.saved) schedule() })
  useProxies.subscribe((s, prev) => { if (s.made !== prev.made) schedule() })
  void load().then(() => schedule())
}
