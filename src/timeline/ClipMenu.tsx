/** The right-click menu of the timeline and the speed menu. One at a time; a click elsewhere or Escape closes it. */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { canRetime, removeKey, setKey } from '../core/craft'
import { findPlaced, placeAll } from '../core/ops'
import { soloIn, useSolo } from '../core/solo'
import { useEditor } from '../core/store'
import type { Ease, KeyProp } from '../core/types'
import {
  breakApart, chooseSpeed, copySelection, cutSelection, deletePickedKey, deleteSelection, duplicateSelection, hasClipboard, holdAtPlayhead,
  newCompound, pasteClipboard, rampSelection, renameCompound, resetSpeed, reverseSelection, selected, setKeepPitch, toggleEnabled, toggleSolo,
} from '../ui/clipActions'
import { clipRate, isReversed, VIDEO_PROPS } from '../ui/controls'
import { useControls } from '../ui/controlState'
import { SPEEDS } from '../ui/inspector/Speed'
import { isMac, toggleDissolve } from './shortcuts'

const MOD = isMac ? '⌘' : 'Ctrl+'
const ALT = isMac ? '⌥' : 'Alt+'
const close = () => useControls.setState({ menu: null })

function Item({ label, keys, run, disabled, checked, stay }: {
  label: string; keys?: string; run: () => void; disabled?: boolean; checked?: boolean; stay?: boolean
}) {
  return (
    <button role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={checked} disabled={disabled}
      onClick={() => { if (!stay) close(); run() }}>
      {label}{keys && <kbd aria-hidden>{keys}</kbd>}
    </button>
  )
}

export function ClipMenu({ notice }: { notice: (text: string) => void }) {
  const menu = useControls(s => s.menu)
  const box = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ x: 0, y: 0 })

  // Kept inside the window, however close to an edge it was asked for.
  useLayoutEffect(() => {
    const el = box.current
    if (!menu || !el) return
    setAt({ x: Math.max(4, Math.min(menu.x, innerWidth - el.offsetWidth - 4)), y: Math.max(4, Math.min(menu.y, innerHeight - el.offsetHeight - 4)) })
    el.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const down = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close() }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); return }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const all = [...box.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')]
        const i = all.indexOf(document.activeElement as HTMLElement)
        all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
        e.preventDefault()
      }
      // The menu has the keyboard: nothing reaches the timeline behind it.
      e.stopImmediatePropagation()
    }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  if (!menu) return null
  return (
    <div ref={box} className="clip-menu" role="menu" aria-label={menu.kind === 'speed' ? 'Speed' : menu.kind === 'key' ? 'Keyframe' : 'Clip'}
      style={{ left: at.x, top: at.y }} onContextMenu={e => e.preventDefault()}>
      {menu.kind === 'speed' ? <SpeedItems /> : menu.kind === 'key' ? <KeyItems /> : <ClipItems notice={notice} />}
    </div>
  )
}

function ClipItems({ notice }: { notice: (text: string) => void }) {
  const project = useEditor(s => s.project)
  useEditor(s => s.selection)
  const chosen = selected()
  const none = !chosen.length
  const solo = soloIn(project, useSolo(s => s.ids))
  const first = chosen[0]?.clip
  const [renaming, setRenaming] = useState(false)
  if (renaming && first) {
    return (
      <form onSubmit={e => { e.preventDefault(); close(); renameCompound(first.id, new FormData(e.currentTarget).get('name') as string) }}>
        <label>Name<input className="field" name="name" aria-label="Compound clip name" defaultValue={first.name} autoFocus onFocus={e => e.currentTarget.select()} /></label>
      </form>
    )
  }
  const open = (): ReactNode => (
    <>
      <Item label="Cut" keys={`${MOD}X`} disabled={none} run={cutSelection} />
      <Item label="Copy" keys={`${MOD}C`} disabled={none} run={copySelection} />
      <Item label="Paste" keys={`${MOD}V`} disabled={!hasClipboard()} run={() => pasteClipboard(false)} />
      <Item label="Paste as Connected" keys={`${ALT}V`} disabled={!hasClipboard()} run={() => pasteClipboard(true)} />
      <Item label="Duplicate" keys={`${MOD}D`} disabled={none} run={duplicateSelection} />
    </>
  )
  if (none) return open()
  return (
    <>
      {open()}
      <hr />
      <Item label="Delete" keys="⌫" run={() => deleteSelection(false)} />
      <Item label="Replace with Gap" keys="⇧⌫" run={() => deleteSelection(true)} />
      <Item label={project.storyline.some(i => i.id === first.id && i.transition) ? 'Remove Cross Dissolve' : 'Cross Dissolve'} keys={`${ALT}T`} run={() => toggleDissolve(notice)} />
      <hr />
      <Item label="Speed…" keys={`${MOD}R`} stay disabled={!chosen.some(c => canRetime(project, c.clip))}
        run={() => useControls.setState(s => ({ menu: s.menu && { ...s.menu, kind: 'speed' } }))} />
      <Item label="Hold Frame" keys="⇧H" disabled={!chosen.some(c => canRetime(project, c.clip))} run={holdAtPlayhead} />
      <hr />
      <Item label="New Compound Clip" keys={`${ALT}G`} run={newCompound} />
      <Item label="Break Apart" keys={`⇧${MOD}G`} disabled={!chosen.some(c => c.clip.kind === 'compound')} run={breakApart} />
      {chosen.length === 1 && first.kind === 'compound' && <Item label="Rename…" stay run={() => setRenaming(true)} />}
      <hr />
      <Item label={chosen.every(c => !c.clip.enabled) ? 'Enable' : 'Disable'} keys="V" run={toggleEnabled} />
      <Item label="Solo" keys={`${ALT}S`} checked={solo.length === chosen.length && chosen.every(c => solo.includes(c.clip.id))} run={() => toggleSolo(notice)} />
    </>
  )
}

function SpeedItems() {
  const project = useEditor(s => s.project)
  const chosen = selected().filter(c => canRetime(project, c.clip))
  const clip = chosen[0]?.clip
  if (!clip) return <Item label="Only video and sound files can change speed" disabled run={() => {}} />
  const percent = Math.abs(clipRate(clip)) * 100
  return (
    <>
      {SPEEDS.map(([v, text]) => <Item key={v} label={text} checked={v === 100 ? !clip.retime : Math.abs(percent - v) < 0.5} run={() => chooseSpeed(v)} />)}
      <form onSubmit={e => { e.preventDefault(); const v = Number(new FormData(e.currentTarget).get('speed')); close(); if (v > 0) chooseSpeed(v) }}>
        <label>Other<input className="field" type="number" name="speed" aria-label="Other speed in percent" min={5} max={2000} step="any" defaultValue={Math.round(percent)} />%</label>
      </form>
      <hr />
      <Item label="Reverse" checked={isReversed(clip)} run={reverseSelection} />
      <Item label="Ramp to Slow" run={() => rampSelection(true)} />
      <Item label="Ramp from Slow" run={() => rampSelection(false)} />
      <Item label="Hold Frame" keys="⇧H" run={holdAtPlayhead} />
      <hr />
      <Item label="Keep Pitch" checked={clip.retime?.keepPitch ?? true} disabled={!clip.retime} run={() => setKeepPitch(!(clip.retime?.keepPitch ?? true))} />
      <Item label="Reset Speed" disabled={!clip.retime} run={resetSpeed} />
    </>
  )
}

function KeyItems() {
  const project = useEditor(s => s.project)
  const key = useControls(s => s.key)
  const c = key ? findPlaced(project, key.id)?.clip : undefined
  if (!key || !c || !placeAll(project).length) return null
  const props: KeyProp[] = key.volume ? ['volumeDb'] : VIDEO_PROPS
  const there = props.filter(p => c.keys?.[p]?.some(k => k.at === key.at))
  const ease = there.length ? c.keys![there[0]]!.find(k => k.at === key.at)!.ease : undefined
  const setEase = (e: Ease) => useEditor.getState().edit(p => there.reduce((q, prop) => setKey(q, c.id, prop, key.at - c.start, undefined, e), p))
  return (
    <>
      <Item label="Smooth to Next" checked={ease === 'smooth'} run={() => setEase('smooth')} />
      <Item label="Straight to Next" checked={ease === 'linear'} run={() => setEase('linear')} />
      <Item label="Hold to Next" checked={ease === 'hold'} run={() => setEase('hold')} />
      <hr />
      <Item label="Delete Keyframe" keys="⌫" run={() => { if (!deletePickedKey()) useEditor.getState().edit(p => there.reduce((q, prop) => removeKey(q, c.id, prop, key.at - c.start), p)) }} />
    </>
  )
}
