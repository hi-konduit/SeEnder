/** A field that can change over time: its value at the playhead, and Final Cut's keyframe diamond beside it. */
import { valueAt } from '../../core/animate'
import { removeKey, setKey, setValue } from '../../core/craft'
import { useEditor } from '../../core/store'
import type { Ease, KeyProp, PlacedClip } from '../../core/types'
import { eachSelected } from '../clipActions'
import { keyFrames, localAt } from '../controls'
import { NumberField } from '../NumberField'
import { Row } from './shared'

const EASES: [Ease, string][] = [['smooth', 'Smooth'], ['linear', 'Straight'], ['hold', 'Hold']]

interface Props {
  placed: PlacedClip
  prop: KeyProp
  label: string
  /** The accessible name, when the row's label is too short for one. */
  name?: string
  /** Field units per stored unit: 100 for a percentage. */
  unitScale?: number
  unit: string
  min?: number
  max?: number
  step: number
  decimals?: number
}

export function Keyed({ placed: { clip, at }, prop, label, name = label, unitScale = 1, unit, min, max, step, decimals }: Props) {
  // Where the playhead is in the clip, -1 outside it. An unanimated clip does not follow it frame by frame.
  const frame = useEditor(s => {
    const f = s.playhead - at
    return f < 0 || f >= clip.duration ? -1 : clip.keys ? f : 0
  })
  const inside = frame >= 0
  const local = () => localAt(useEditor.getState().playhead, at, clip.duration)
  const shownAt = clip.keys ? local() : 0
  const keys = clip.keys?.[prop]
  const here = inside ? keys?.find(k => k.at === clip.start + frame) : undefined
  const frames = keyFrames(clip, [prop])
  const now = useEditor.getState().playhead - at
  const prev = frames.findLast(f => f < now), next = frames.find(f => f > now)
  const seek = (f: number) => useEditor.getState().seek(at + f)

  return (
    <>
      <Row label={label}>
        <NumberField label={name} value={valueAt(clip, prop, shownAt) * unitScale} unit={unit} min={min} max={max} step={step} decimals={decimals}
          onChange={(v, m) => {
            const playhead = useEditor.getState().playhead
            eachSelected((p, c) => setValue(p, c.clip.id, prop, localAt(playhead, c.at, c.clip.duration), v / unitScale), m)
          }} />
        <span className="keys">
          <button className="key-step" aria-label={`Previous ${name} keyframe`} title="Previous keyframe" disabled={prev === undefined} onClick={() => seek(prev!)}>‹</button>
          <button className={`diamond${here ? ' on' : ''}${keys ? ' animated' : ''}`} aria-pressed={!!here} disabled={!inside}
            aria-label={`${here ? 'Remove' : 'Add'} ${name} keyframe`}
            title={!inside ? 'Put the playhead over the clip to add a keyframe' : `${here ? 'Remove' : 'Add a'} keyframe at the playhead`}
            onClick={() => {
              const playhead = useEditor.getState().playhead
              eachSelected((p, c) => {
                const f = playhead - c.at
                if (f < 0 || f >= c.clip.duration) return p
                return here ? removeKey(p, c.clip.id, prop, f) : setKey(p, c.clip.id, prop, f)
              })
            }}><i /></button>
          <button className="key-step" aria-label={`Next ${name} keyframe`} title="Next keyframe" disabled={next === undefined} onClick={() => seek(next!)}>›</button>
        </span>
      </Row>
      {here && (
        <Row label="↳ to next">
          <select className="field" aria-label={`${name}: way to the next keyframe`} value={here.ease}
            onChange={e => useEditor.getState().edit(p => setKey(p, clip.id, prop, frame, undefined, e.target.value as Ease))}>
            {EASES.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
          </select>
        </Row>
      )}
    </>
  )
}
