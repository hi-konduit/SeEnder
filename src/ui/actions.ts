/** Everything the screen does to the project: each function is one user action, one undo step. */
import { everyClip } from '../core/craft'
import { projectDuration, appendClips, clipFromAsset, connectClip, createProject, findPlaced, insertClips, titleClip, updateClip } from '../core/ops'
import { useEditor } from '../core/store'
import { timecode } from '../core/time'
import { stillImage } from '../media'
import type { Asset, Clip, Id, Project, ProjectSettings } from '../core/types'
import { platform } from '../platform'
import { adoptProject, flushSave, LAST_PROJECT_KEY, messageOf, rescued, scheduleSave } from './autosave'
import { markIn, markOut, markedSpan, matchFirstVideo, safeFileName, skimFrame, uniqueName, type TitlePreset } from './logic'
import { useUi } from './uiState'

export type ClipPatch = Partial<Omit<Clip, 'id' | 'kind' | 'start' | 'duration'>>
export type Placement = 'append' | 'insert' | 'connect'

export const notify = (text: string) => useUi.setState({ notice: text })

/** Save the frame under the playhead as a picture, from the originals and in the project's full size. */
export async function saveFrame(): Promise<void> {
  const s = useEditor.getState(), length = projectDuration(s.project)
  if (!length) return notify('There is no frame to save: the timeline is empty.')
  s.setRate(0)
  const frame = Math.min(s.playhead, length - 1)
  try {
    const picture = await stillImage(s.project, frame)
    const where = await platform.save(`${safeFileName(s.project.name)} ${timecode(frame, s.project.settings.fps).replace(/\D/g, '-')}.png`, picture)
    if (where) notify(`Saved the frame as ${where}`)
  } catch (e) {
    notify(`The frame could not be saved: ${messageOf(e)}`)
  }
}

/** Import files picked in a dialog (no `files`) or dropped on the window. */
export async function importFiles(files?: File[]): Promise<void> {
  try {
    const assets = files ? await platform.addFiles(files) : await platform.pickMedia()
    if (assets.length === 0) return
    const ed = useEditor.getState()
    const matched = matchFirstVideo(ed.project, assets)
    ed.addAssets(assets, matched === ed.project ? undefined : matched.settings)
  } catch (e) {
    notify(`Import failed: ${messageOf(e)}`)
  }
}

/** Put an asset on the timeline the Final Cut way, using its marked range if there is one. */
export function placeAsset(mode: Placement, assetId: Id | null) {
  if (!assetId) return notify('Select media in the browser first.')
  const ed = useEditor.getState()
  const p = ed.project
  const asset = p.assets[assetId]
  if (!asset) return notify('That media is no longer in the project.')
  const span = markedSpan(asset, p.settings.fps, useUi.getState().marks[assetId])
  const clip = clipFromAsset(p, asset, span.start, span.duration)
  const at = ed.playhead
  ed.edit(q => mode === 'append' ? appendClips(q, [clip]) : mode === 'insert' ? insertClips(q, [clip], at) : connectClip(q, clip, at))
  if (findPlaced(useEditor.getState().project, clip.id)) ed.select([clip.id])
}

/** Take media out of the browser. Not while clips use it; Undo brings it back. */
export function deleteMedia(assetId: Id) {
  const ed = useEditor.getState()
  const asset = ed.project.assets[assetId]
  if (!asset) return
  const uses = everyClip(ed.project).filter(c => c.assetId === assetId).length
  if (uses) return notify(`“${asset.name}” was not deleted: ${uses === 1 ? '1 clip uses' : `${uses} clips use`} it on the timeline.`)
  // Its stored bytes stay: Undo must be able to bring it back. Deleting the project erases them.
  ed.edit(p => {
    const { [assetId]: _gone, ...assets } = p.assets
    return { ...p, assets }
  })
  useUi.setState({ selectedAsset: null, skim: null })
}

/** I or O: set the in or out point at the thumbnail the pointer is over. */
export function markAtSkim(which: 'in' | 'out') {
  const ui = useUi.getState()
  if (!ui.skim) return notify('Move the pointer over a clip first, then press I or O.')
  const p = useEditor.getState().project
  const asset = p.assets[ui.skim.assetId]
  if (!asset) return
  if (asset.kind === 'image') return notify('A still has no in and out points.')
  const frame = skimFrame(ui.skim.seconds, p.settings.fps, asset)
  const current = ui.marks[asset.id]
  useUi.setState({
    selectedAsset: asset.id,
    marks: { ...ui.marks, [asset.id]: which === 'in' ? markIn(current, frame) : markOut(current, frame) },
  })
}

export function clearMarks(assetId: Id) {
  const { [assetId]: _gone, ...rest } = useUi.getState().marks
  useUi.setState({ marks: rest })
}

/** A title added connected at the playhead, selected so the Inspector shows its text. */
export function addTitle(preset: TitlePreset) {
  const ed = useEditor.getState()
  const clip = titleClip(ed.project, preset.text, preset.style(ed.project.settings.height))
  const at = ed.playhead
  const y = preset.y
  ed.edit(q => {
    const next = connectClip(q, clip, at)
    return y === undefined ? next : updateClip(next, clip.id, { transform: { ...clip.transform, y } })
  })
  if (findPlaced(useEditor.getState().project, clip.id)) ed.select([clip.id])
}

/** Change every selected clip. `merge` joins this change to the last one, for a drag in progress. */
export function editSelected(change: (clip: Clip) => ClipPatch, merge = false) {
  const ed = useEditor.getState()
  ed.edit(p => ed.selection.reduce((q, id) => {
    const clip = findPlaced(q, id)?.clip
    return clip ? updateClip(q, id, change(clip)) : q
  }, p), merge)
}

export function setSettings(patch: Partial<ProjectSettings>) {
  const ed = useEditor.getState()
  if (patch.fps && ed.project.storyline.length) return notify('The frame rate is locked while the timeline has clips.')
  ed.edit(p => ({ ...p, settings: { ...p.settings, ...patch } }))
}

export function renameProject(name: string) {
  const t = name.trim()
  if (!t || t === useEditor.getState().project.name) return
  useEditor.getState().edit(p => ({ ...p, name: t }))
}

export async function refreshProjects(): Promise<void> {
  try {
    useUi.setState({ projects: await platform.listProjects() })
  } catch (e) {
    notify(`Could not list projects: ${messageOf(e)}`)
  }
}

/** Switch projects. The open one is saved first; if that fails, nothing switches. */
export async function openProject(id: Id): Promise<void> {
  if (!(await flushSave())) return notify(`Not opened: the open project is not saved. ${useUi.getState().saveError ?? ''}`.trim())
  try {
    const p = await platform.loadProject(id)
    if (!p) return notify('That project is gone from this computer.')
    adoptProject(p, true)
  } catch (e) {
    notify(`Could not open the project: ${messageOf(e)}`)
  }
}

/** Every project name in use. */
async function takenNames(): Promise<string[]> {
  const { id, name } = useEditor.getState().project
  // The open one may have a new name that is not saved yet.
  return [name, ...(await platform.listProjects().catch(() => [])).filter(p => p.id !== id).map(p => p.name)]
}

export async function newProject(name: string): Promise<void> {
  // Asked for before saving: nothing may wait between the save and the switch, or an edit made meanwhile is lost.
  const free = uniqueName(name, await takenNames())
  if (!(await flushSave())) return notify(`Not created: the open project is not saved. ${useUi.getState().saveError ?? ''}`.trim())
  adoptProject(createProject(free), false)
}

/** Open a project made by something else (an imported file). The open one is saved first. */
export async function openImported(p: Project): Promise<boolean> {
  const name = uniqueName(p.name, await takenNames())
  if (!(await flushSave())) { notify(`Not opened: the open project is not saved. ${useUi.getState().saveError ?? ''}`.trim()); return false }
  adoptProject({ ...p, name }, false)
  return true
}

/** Rename any saved project. For the open one this is an ordinary edit. */
export async function renameSaved(id: Id, name: string): Promise<void> {
  const t = name.trim()
  if (!t) return
  try {
    if (id === useEditor.getState().project.id) {
      renameProject(t)
      await flushSave()
    } else {
      const p = await platform.loadProject(id)
      if (!p) return notify('That project is gone from this computer.')
      if (p.name !== t) await platform.storeProject({ ...p, name: t })
    }
  } catch (e) {
    notify(`Could not rename the project: ${messageOf(e)}`)
  }
  await refreshProjects()
}

/** Delete a saved project. When it is the open one, the newest other project opens, or a new one. */
export async function deleteProject(id: Id): Promise<void> {
  const stored = await flushSave()
  const ed = useEditor.getState()
  const open = id === ed.project.id
  if (!stored && !open) return notify(`Not deleted: the open project is not saved. ${useUi.getState().saveError ?? ''}`.trim())
  try {
    let removed: Asset[] = []
    if (open) {
      removed = [ed.project, ...ed.past, ...ed.future].flatMap(p => Object.values(p.assets))
      const others = (await platform.listProjects()).filter(p => p.id !== id)
      let next: Project | null = null
      for (const other of others) if ((next = await platform.loadProject(other.id).catch(() => null))) break
      // Switch first, so that nothing saves the old one again.
      adoptProject(next ?? createProject(uniqueName('Untitled', others.map(p => p.name))), !!next)
      if (!next) await flushSave()
    }
    await platform.deleteProject(id, removed)
  } catch (e) {
    notify(`Could not delete the project: ${messageOf(e)}`)
  }
  await refreshProjects()
}

let booted = false
/** At start: reopen the last project, or save a new one. Runs once, even when React mounts twice in development. */
export async function startApp(): Promise<void> {
  if (booted) return
  booted = true
  let opened = false
  const last = localStorage.getItem(LAST_PROJECT_KEY)
  if (last) {
    try {
      const p = await platform.loadProject(last)
      const kept = rescued(last)
      if (kept) { adoptProject(kept, false); scheduleSave(); opened = true }
      else if (p) { adoptProject(p, true); opened = true }
    } catch (e) {
      notify(`Could not reopen the last project: ${messageOf(e)}`)
    }
  }
  if (!opened) {
    const p = useEditor.getState().project
    const name = uniqueName(p.name, (await platform.listProjects().catch(() => [])).map(x => x.name))
    if (name !== p.name) adoptProject({ ...p, name }, false)
    useUi.setState({ saved: null })
    scheduleSave()
  }
  await refreshProjects()
}
