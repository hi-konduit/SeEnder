/** The clip controls' user actions: each one is one undo step. Used by the keys, the menus and the inspector. */
import { cubeText, isNeutral, parseCube } from '../core/color'
import { canRetime, groupClips, holdFrame, removeKey, setSpeed, speedRamp, ungroupClip } from '../core/craft'
import { duck, voiceSpans } from '../core/duck'
import { findPlaced, placeAll, replaceWithGap, deleteClips, updateClip, withStory } from '../core/ops'
import { soloIn, useSolo } from '../core/solo'
import { useEditor } from '../core/store'
import { fpsOf } from '../core/time'
import type { Clip, ColorGrade, Id, KeyProp, Lut, PlacedClip, Project } from '../core/types'
import { measured } from '../retention/live'
import { copyClips, paste, type Copied } from '../timeline/math'
import { platform } from '../platform'
import { notify } from './actions'
import { gradeWith, keepPitch, localAt, reverse, speedTo, VIDEO_PROPS } from './controls'
import { useControls } from './controlState'
import { safeFileName } from './logic'

export const selected = (): PlacedClip[] => {
  const s = useEditor.getState()
  return placeAll(s.project).filter(c => s.selection.includes(c.clip.id))
}

/** Run an edit on every selected clip, as one undo step. */
export function eachSelected(fn: (p: Project, c: PlacedClip) => Project, merge = false) {
  const s = useEditor.getState()
  s.edit(p => s.selection.reduce((q, id) => {
    const c = findPlaced(q, id)
    return c ? fn(q, c) : q
  }, p), merge)
}

// ---------------------------------------------------------------- clipboard

let clipboard: Copied[] = []
export const hasClipboard = () => clipboard.length > 0

export function copySelection(): boolean {
  const s = useEditor.getState()
  if (!s.selection.length) return false
  clipboard = copyClips(s.project, s.selection)
  return true
}

export function cutSelection(): boolean {
  if (!copySelection()) return false
  const s = useEditor.getState()
  s.edit(p => deleteClips(p, s.selection))
  return true
}

function place(copied: Copied[], frame: number, connected: boolean) {
  const s = useEditor.getState()
  const done = paste(s.project, copied, frame, connected)
  if (done.project === s.project) return null
  s.edit(() => done.project)
  useEditor.getState().select(done.ids)
  return done
}

export function pasteClipboard(connected: boolean) {
  const done = place(clipboard, useEditor.getState().playhead, connected)
  if (done) useEditor.getState().seek(done.end)
}

/** A second copy right after the chosen clips. The clipboard stays as it was. */
export function duplicateSelection() {
  const s = useEditor.getState()
  const chosen = selected()
  if (!chosen.length) return
  const end = Math.max(...chosen.map(c => c.at + c.clip.duration))
  place(copyClips(s.project, s.selection), end, chosen.every(c => c.lane !== 0))
}

export function deleteSelection(leaveGap: boolean) {
  const s = useEditor.getState()
  if (s.selection.length) s.edit(p => (leaveGap ? replaceWithGap : deleteClips)(p, s.selection))
}

/** V: switch the chosen clips off, or all on again when they are all off. */
export function toggleEnabled() {
  const on = selected().every(c => !c.clip.enabled)
  eachSelected((p, c) => updateClip(p, c.clip.id, { enabled: on }))
}

/** Hear only the selected clips; again, or with nothing selected, hear everything. */
export function toggleSolo(notice: (text: string) => void) {
  const { project, selection } = useEditor.getState()
  const on = soloIn(project, useSolo.getState().ids)
  const same = on.length === selection.length && on.every(id => selection.includes(id))
  if (!selection.length && !on.length) return notice('Select a clip to hear it alone')
  useSolo.setState({ ids: selection.length && !same ? selection : [] })
}

// ---------------------------------------------------------------- keyframes

/** Delete the keyframe picked on the timeline. False when there is none, so Delete goes to the clips. */
export function deletePickedKey(): boolean {
  const key = useControls.getState().key
  const s = useEditor.getState()
  const c = key && s.selection.includes(key.id) ? findPlaced(s.project, key.id)?.clip : undefined
  if (!key || !c) return false
  const props: KeyProp[] = key.volume ? ['volumeDb'] : VIDEO_PROPS
  const frame = key.at - c.start
  if (!props.some(p => c.keys?.[p]?.some(k => k.at === key.at))) return false
  s.edit(p => props.reduce((q, prop) => removeKey(q, key.id, prop, frame), p))
  useControls.setState({ key: null })
  return true
}

// ---------------------------------------------------------------- speed

const retimable = () => {
  const p = useEditor.getState().project
  const some = selected().some(c => canRetime(p, c.clip))
  if (!some) notify('Only video and sound files can change speed.')
  return some
}

export function chooseSpeed(percent: number) {
  if (retimable()) eachSelected((p, c) => speedTo(p, c.clip.id, percent))
}
export function reverseSelection() {
  if (retimable()) eachSelected((p, c) => reverse(p, c.clip.id))
}
export function rampSelection(toSlow: boolean) {
  if (retimable()) eachSelected((p, c) => speedRamp(p, c.clip.id, toSlow ? 1 : 0.25, toSlow ? 0.25 : 1))
}
export function resetSpeed() {
  if (retimable()) eachSelected((p, c) => setSpeed(p, c.clip.id, 1))
}
export function setKeepPitch(keep: boolean) {
  eachSelected((p, c) => keepPitch(p, c.clip.id, keep))
}

/** Shift+H: the picture under the playhead stands still for two seconds. */
export function holdAtPlayhead() {
  const s = useEditor.getState()
  const under = (c: PlacedClip) => c.at <= s.playhead && s.playhead < c.at + c.clip.duration && canRetime(s.project, c.clip)
  const chosen = selected().find(under) ?? placeAll(s.project).find(c => !c.lane && under(c))
  if (!chosen) return notify('Put the playhead over a video or sound clip to hold a frame.')
  const length = Math.round(2 * fpsOf(s.project.settings.fps))
  s.edit(p => holdFrame(p, chosen.clip.id, s.playhead - chosen.at, length))
  useEditor.getState().select([chosen.clip.id])
}

// ---------------------------------------------------------------- compound clips

export function newCompound() {
  const s = useEditor.getState()
  const taken = Object.keys(s.project.compounds ?? {}).length
  const made = groupClips(s.project, s.selection, taken ? `Compound Clip ${taken + 1}` : 'Compound Clip')
  if (!made.id) return notify('Select one or more clips to make a compound clip.')
  s.edit(() => made.project)
  useEditor.getState().select([made.id])
}

export function breakApart() {
  const chosen = selected().filter(c => c.clip.kind === 'compound')
  if (!chosen.length) return notify('Select a compound clip to break it apart.')
  const s = useEditor.getState()
  const before = new Set(placeAll(s.project).map(c => c.clip.id))
  s.edit(p => chosen.reduce((q, c) => ungroupClip(q, c.clip.id), p))
  const after = useEditor.getState()
  after.select(placeAll(after.project).filter(c => !before.has(c.clip.id) && c.clip.kind !== 'gap').map(c => c.clip.id))
}

export function renameCompound(id: Id, name: string) {
  const t = name.trim()
  if (!t) return
  useEditor.getState().edit(p => {
    const c = findPlaced(p, id)?.clip
    if (c?.kind !== 'compound' || !c.compoundId || c.name === t) return p
    const q = updateClip(p, id, { name: t })
    const inside = q.compounds?.[c.compoundId]
    return inside ? withStory({ ...q, compounds: { ...q.compounds, [inside.id]: { ...inside, name: t } } }, q.storyline) : q
  })
}

// ---------------------------------------------------------------- colour

export const canGrade = (p: Project, c: Clip) => c.kind === 'compound' || (c.kind === 'media' && !!c.assetId && p.assets[c.assetId]?.kind !== 'audio')

export function setGrade(patch: Partial<ColorGrade>, merge = false) {
  eachSelected((p, c) => canGrade(p, c.clip) ? updateClip(p, c.clip.id, { color: gradeWith(c.clip, patch) }) : p, merge)
}

let grade: { color?: ColorGrade; lut?: Lut } | null = null
export const hasGrade = () => !!grade

export function copyGrade() {
  const c = selected()[0]?.clip
  if (!c) return
  grade = { color: c.color, lut: c.color?.lut ? useEditor.getState().project.luts?.[c.color.lut] : undefined }
  notify(c.color ? 'Grade copied. Select other clips and press Paste grade.' : 'Copied an untouched grade: pasting it resets a clip.')
}

export function pasteGrade() {
  const g = grade
  if (!g) return
  eachSelected((p, c) => {
    if (!canGrade(p, c.clip)) return p
    const q = g.lut && !p.luts?.[g.lut.id] ? { ...p, luts: { ...p.luts, [g.lut.id]: g.lut } } : p
    return updateClip(q, c.clip.id, { color: g.color && { ...g.color } })
  })
}

export async function loadCube(file: File) {
  try {
    const lut = parseCube(await file.text(), file.name)
    eachSelected((p, c) => canGrade(p, c.clip)
      ? updateClip({ ...p, luts: { ...p.luts, [lut.id]: lut } }, c.clip.id, { color: gradeWith(c.clip, { lut: lut.id, look: undefined }) })
      : p)
  } catch (e) {
    notify(e instanceof Error ? e.message : String(e))
  }
}

/** The clip's whole colour as a .cube file, for Final Cut's Custom LUT effect and other editors. */
export async function saveCube(clip: Clip) {
  if (isNeutral(clip.color)) return
  const text = cubeText(clip.color!, useEditor.getState().project.luts, clip.name)
  try {
    const where = await platform.save(`${safeFileName(clip.name)}.cube`, new Blob([text], { type: 'text/plain' }))
    if (where) notify(`Look saved: ${where}`)
  } catch (e) {
    notify(`The look could not be saved: ${e instanceof Error ? e.message : String(e)}`)
  }
}

// ---------------------------------------------------------------- ducking

/** Turn a clip down where the others talk. Says what stopped it when nothing happens. */
export function duckSelection() {
  const s = useEditor.getState()
  const chosen = selected().filter(c => c.clip.assetId && s.project.assets[c.clip.assetId]?.hasAudio)
  if (!chosen.length) return notify('Select a clip with sound, usually the music.')
  const db = useControls.getState().duckDb
  const heard = measured()
  let found = 0
  let waiting = false
  const next = chosen.reduce((q, c) => {
    const others = placeAll(q).filter(o => o.clip.id !== c.clip.id && o.clip.enabled && o.clip.assetId && q.assets[o.clip.assetId]?.hasAudio)
    waiting ||= others.some(o => !heard[o.clip.assetId!])
    const spans = voiceSpans(q, c.clip.id, id => heard[id])
    found += spans.length
    return spans.length ? duck(q, c.clip.id, spans, db) : q
  }, s.project)
  if (next !== s.project) return s.edit(() => next)
  notify(waiting ? 'The sound of the other clips has not been measured yet. Try again in a moment.'
    : found ? 'This clip is already turned down under the voices.' : 'No voice was found in the other clips, so nothing was turned down.')
}

/** Take the volume keyframes away again. The level goes back to the loudest of them, the one it had between voices. */
export function removeDucking() {
  eachSelected((p, c) => {
    const keys = c.clip.keys?.volumeDb
    if (!keys) return p
    const q = removeKey(p, c.clip.id, 'volumeDb', localAt(useEditor.getState().playhead, c.at, c.clip.duration), true)
    return updateClip(q, c.clip.id, { volumeDb: Math.max(...keys.map(k => k.value)) })
  })
}
