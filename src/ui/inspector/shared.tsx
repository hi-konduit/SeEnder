/** Rows and switches every inspector pane uses. */
import { useRef, type ReactNode } from 'react'
import { useEditor } from '../../core/store'
import { fpsOf, toFrames } from '../../core/time'
import type { Clip, Project } from '../../core/types'
import { NumberField } from '../NumberField'
import type { ClipPatch } from '../actions'

export type SetClip = (change: (c: Clip) => ClipPatch, merge?: boolean) => void

export const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="row"><span className="row-label" title={label}>{label}</span><div className="row-value">{children}</div></div>
)

export const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="pane-section" aria-label={title}><h3>{title}</h3>{children}</section>
)

export function Seg<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: [T, string][]; onChange: (v: T) => void
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, text]) => <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{text}</button>)}
    </div>
  )
}

/**
 * A slider that changes the picture while it moves; one drag is one undo step. Double-click puts `rest` back.
 */
export function Slider({ label, value, min, max, step, rest, shown, disabled, onChange }: {
  label: string; value: number; min: number; max: number; step: number; rest: number; shown: string; disabled?: boolean
  onChange: (v: number, merge: boolean) => void
}) {
  const dragging = useRef(false)
  const merging = useRef(false)
  // The first press of a double-click moves the slider; the reset joins that step, so one Undo takes both back.
  const last = useRef<{ project: unknown; at: number } | null>(null)
  const change = (v: number, merge: boolean) => {
    onChange(v, merge)
    last.current = { project: useEditor.getState().project, at: Date.now() }
  }
  return (
    <Row label={label}>
      <input className="grow slider" type="range" aria-label={label} min={min} max={max} step={step} value={value} disabled={disabled}
        title={`${label}: double-click to reset`}
        onPointerDown={() => { dragging.current = true; merging.current = false }}
        onPointerUp={e => { dragging.current = false; e.currentTarget.blur() }}
        onPointerCancel={() => { dragging.current = false }}
        onChange={e => { change(+e.target.value, dragging.current && merging.current); merging.current = true }}
        onDoubleClick={() => change(rest, last.current?.project === useEditor.getState().project && Date.now() - last.current.at < 700)} />
      <span className="slider-value">{shown}</span>
    </Row>
  )
}

/** One fade serves the picture and the sound of a clip. */
export function Fades({ clip, fps, set }: { clip: Clip; fps: Project['settings']['fps']; set: SetClip }) {
  const secs = (frames: number) => frames / fpsOf(fps)
  const fadeSet = (key: 'fadeIn' | 'fadeOut') => (v: number, m: boolean) =>
    set(c => ({ [key]: Math.min(c.duration, Math.max(0, toFrames(v, fps))) }), m)
  return (
    <>
      <Row label="Fade in">
        <NumberField label="Fade in" value={secs(clip.fadeIn)} unit="s" min={0} step={0.05} decimals={2} onChange={fadeSet('fadeIn')} />
      </Row>
      <Row label="Fade out">
        <NumberField label="Fade out" value={secs(clip.fadeOut)} unit="s" min={0} step={0.05} decimals={2} onChange={fadeSet('fadeOut')} />
      </Row>
    </>
  )
}
