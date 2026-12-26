import { removeKey } from '../../core/craft'
import { updateClip } from '../../core/ops'
import { useEditor } from '../../core/store'
import type { PlacedClip, Project } from '../../core/types'
import { eachSelected } from '../clipActions'
import { punchIn, slowZoom, VIDEO_PROPS } from '../controls'
import { Icon } from '../icons'
import { Keyed } from './Keyed'
import { Fades, Section, type SetClip } from './shared'
import { SpeedSection } from './Speed'

export function VideoPane({ placed, project, set }: { placed: PlacedClip; project: Project; set: SetClip }) {
  const { clip, at } = placed
  const { height, fps } = project.settings
  const under = useEditor(s => s.playhead >= at && s.playhead < at + clip.duration)
  const reset = () => eachSelected((p, c) => {
    const q = VIDEO_PROPS.reduce((r, prop) => removeKey(r, c.clip.id, prop, 0, true), p)
    return updateClip(q, c.clip.id, { opacity: 1, transform: { x: 0, y: 0, scale: 1, rotation: 0 } })
  })
  return (
    <>
      <Keyed placed={placed} prop="opacity" label="Opacity" unitScale={100} unit="%" min={0} max={100} step={1} />
      <Keyed placed={placed} prop="x" label="Position X" unitScale={height} unit="px" step={1} />
      <Keyed placed={placed} prop="y" label="Position Y" unitScale={height} unit="px" step={1} />
      <Keyed placed={placed} prop="scale" label="Scale" unitScale={100} unit="%" min={1} max={1000} step={1} />
      <Keyed placed={placed} prop="rotation" label="Rotation" unit="°" step={1} />
      <Fades clip={clip} fps={fps} set={set} />
      <div className="pane-actions">
        <button className="btn" onClick={reset}><Icon name="reset" />Reset</button>
      </div>
      <Section title="Moves">
        <div className="chips">
          <button className="btn" disabled={!under} title={under ? 'A quick zoom to 115% at the playhead' : 'Put the playhead over the clip first'}
            onClick={() => {
              const playhead = useEditor.getState().playhead
              eachSelected((p, c) => punchIn(p, c.clip.id, playhead - c.at))
            }}>Punch in</button>
          <button className="btn" title="Zoom from 100 to 110% over the whole clip" onClick={() => eachSelected((p, c) => slowZoom(p, c.clip.id))}>Slow zoom</button>
        </div>
      </Section>
      <SpeedSection clip={clip} project={project} />
    </>
  )
}
