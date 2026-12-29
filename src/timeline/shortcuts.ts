/** Final Cut's keys. Command on a Mac, Control everywhere else. */
import { useEffect, type RefObject } from 'react'
import * as ops from '../core/ops'
import { stepName, useEditor } from '../core/store'
import { fpsOf } from '../core/time'
import type { Id } from '../core/types'
import { saveFrame } from '../ui/actions'
import {
  breakApart, copySelection, cutSelection, deletePickedKey, deleteSelection, duplicateSelection, holdAtPlayhead, newCompound, pasteClipboard,
  toggleEnabled, toggleSolo,
} from '../ui/clipActions'
import { useControls } from '../ui/controlState'
import { useUi } from '../ui/uiState'
import { bladeAt, nextCut, nudgeEdge, shuttle } from './math'

/** The chosen edit: an edge to trim, the cut after a clip to roll (edge 'end'), or a clip to slip. */
export interface Edge { id: Id; edge: 'start' | 'end'; mode?: 'roll' | 'slip' }

export interface Commands {
  dragging(): boolean
  zoomBy(factor: number): void
  fit(): void
  edge: RefObject<Edge | null>
  setEdge(edge: Edge | null): void
  notice(text: string): void
  speedMenu(): void
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' ||
    (t instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button'].includes(t.type)))

/** Adds a one-second dissolve after each selected storyline clip, or takes them away when all have one. */
export function toggleDissolve(notice: (text: string) => void) {
  const s = useEditor.getState()
  const chosen = s.project.storyline.filter(i => s.selection.includes(i.id))
  if (!chosen.length) return notice('Select a storyline clip to add a cross dissolve after it')
  if (chosen.every(i => i.transition)) return s.edit(p => chosen.reduce((q, i) => ops.setTransition(q, i.id, 0), p))
  const length = Math.round(fpsOf(s.project.settings.fps))
  let trimmed = false
  s.edit(p => chosen.reduce((q, i) => {
    const made = ops.addDissolve(q, i.id, length)
    trimmed ||= made.trimmed
    return made.project
  }, p))
  if (useEditor.getState().project === s.project) {
    const next = chosen.some(i => { const n = s.project.storyline[s.project.storyline.indexOf(i) + 1]; return i.kind !== 'gap' && n && n.kind !== 'gap' })
    notice(next ? 'These clips are too short for a cross dissolve' : 'A cross dissolve needs a clip right after this one')
  }
  else if (trimmed) notice('The clips were shortened a little to make room for the dissolve')
}

/** Undo or redo, and say what it was: the change may be out of sight. */
export function goBack(forward: boolean, notice: (text: string) => void) {
  const s = useEditor.getState(), what = forward ? 'Redo' : 'Undo'
  if (!(forward ? s.future : s.past).length) return notice(`Nothing to ${what.toLowerCase()}`)
  const name = stepName(forward)
  if (forward) s.redo()
  else s.undo()
  const said = name ? `${what}: ${name}` : what
  // In a room the clip may be gone, or the same thing set anew by someone else.
  if (useEditor.getState().project === s.project) notice(`${said}. Nothing changed: someone has edited this since`)
  else if (name) notice(said)
}

/** Returns false for a key that is not ours, so the browser keeps it. */
export function handleKey(e: KeyboardEvent, cmd: Commands): boolean {
  const s = useEditor.getState()
  const mod = isMac ? e.metaKey : e.ctrlKey
  const other = isMac ? e.ctrlKey : e.metaKey
  if (other) return false
  // Option changes what a letter types on a Mac, so read the physical key then.
  const key = e.altKey && e.code.startsWith('Key') ? e.code.slice(3).toLowerCase() : e.key.length === 1 ? e.key.toLowerCase() : e.key
  const step = (to: number) => { s.setRate(0); s.seek(to) }
  if (e.altKey) {
    if (key === 'v' && !mod) { pasteClipboard(true); return true }
    if (key === 'g' && !mod) { newCompound(); return true }
    if (key === 's' && !mod) { toggleSolo(cmd.notice); return true }
    // Browsers keep Cmd+T for a new tab.
    if (key === 't' && !mod) { toggleDissolve(cmd.notice); return true }
    return false
  }

  if (mod) {
    switch (key) {
      case 'z': goBack(e.shiftKey, cmd.notice); return true
      case '=': case '+': cmd.zoomBy(1.4); return true
      case '-': case '_': cmd.zoomBy(1 / 1.4); return true
      // The clips are what the next Delete is for, not a tile that was clicked before.
      case 'a': useUi.setState({ browserFocus: false }); s.select(e.shiftKey ? [] : ops.placeAll(s.project).map(c => c.clip.id)); cmd.setEdge(null); return true
      case 'b': s.edit(p => bladeAt(p, s.playhead, s.selection)); return true
      case 'c': return copySelection()
      case 'x': return cutSelection()
      case 'v': pasteClipboard(false); return true
      case 'd': if (!s.selection.length) return false; duplicateSelection(); return true
      case 'r': if (!s.selection.length) return false; cmd.speedMenu(); return true
      case 'g': if (!e.shiftKey) return false; breakApart(); return true
      case 't': toggleDissolve(cmd.notice); return true
      default: return false
    }
  }

  switch (key) {
    case ' ': if (!e.repeat) s.setRate(s.rate ? 0 : 1); return true
    case 'j': case 'k': case 'l': if (!e.repeat) s.setRate(shuttle(s.rate, key)); return true
    case 'ArrowLeft': step(s.playhead - (e.shiftKey ? 10 : 1)); return true
    case 'ArrowRight': step(s.playhead + (e.shiftKey ? 10 : 1)); return true
    case 'ArrowUp': step(nextCut(s.project, s.playhead, -1)); return true
    case 'ArrowDown': step(nextCut(s.project, s.playhead, 1)); return true
    case 'Home': step(0); return true
    case 'End': step(ops.projectDuration(s.project)); return true
    case 'a': s.setTool('select'); return true
    case 't': s.setTool('trim'); return true
    case 'b': s.setTool('blade'); return true
    case 'n': s.toggleSnapping(); return true
    case 'm': s.edit(p => ops.addMarker(p, s.playhead)); return true
    case 'v': if (!s.selection.length) return false; toggleEnabled(); return true
    case 'h': if (!e.shiftKey) return false; holdAtPlayhead(); return true
    case 'f': if (!e.shiftKey) return false; if (!e.repeat) void saveFrame(); return true
    case 'z': if (!e.shiftKey) return false; cmd.fit(); return true
    case 'Backspace': case 'Delete':
      if (deletePickedKey()) return true
      deleteSelection(e.shiftKey)
      cmd.setEdge(null)
      return true
    case '?': useUi.setState({ dialog: 'shortcuts' }); return true
    case 'Escape': s.select([]); cmd.setEdge(null); useControls.setState({ key: null }); return true
    case ',': case '<': case '.': case '>': {
      const by = (key === ',' || key === '<' ? -1 : 1) * (e.shiftKey ? 10 : 1)
      const edge = cmd.edge.current
      if (edge) { s.edit(p => nudgeEdge(p, edge, by)); return true }
      // Storyline clips have no position of their own, so only connected ones can be nudged.
      s.edit(p => ops.placeAll(p).filter(c => c.lane !== 0 && s.selection.includes(c.clip.id))
        .sort((a, b) => (by > 0 ? b.at - a.at : a.at - b.at))
        .reduce((q, c) => ops.moveToLane(q, c.clip.id, Math.max(0, c.at + by), c.lane), p))
      return true
    }
    default: return false
  }
}

export function useShortcuts(cmd: Commands) {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.defaultPrevented || typing(e.target)) return
      // The keys belong to the window that is open, or Escape and Delete would reach the clips behind it.
      const { dialog } = useUi.getState()
      if (dialog === 'shortcuts' && e.key === '?') { useUi.setState({ dialog: null }); e.preventDefault() }
      if (dialog) return
      // A drag owns the keyboard: only snapping may change under it (Escape is taken by the drag itself).
      if (cmd.dragging()) {
        if (e.key.toLowerCase() === 'n') useEditor.getState().toggleSnapping()
        e.preventDefault()
        return
      }
      if (handleKey(e, cmd)) e.preventDefault()
    }
    // A focused button would otherwise be pressed again when Space comes up.
    const up = (e: KeyboardEvent) => { if (e.key === ' ' && !typing(e.target) && !useUi.getState().dialog) e.preventDefault() }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  }, [cmd])
}
