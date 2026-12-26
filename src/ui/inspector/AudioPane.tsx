import { EQ_PRESETS } from '../../core/eq'
import type { EqPreset, PlacedClip, Project } from '../../core/types'
import { duckSelection, removeDucking } from '../clipActions'
import { useControls } from '../controlState'
import { NumberField } from '../NumberField'
import { Keyed } from './Keyed'
import { Fades, Row, Section, Seg, type SetClip } from './shared'
import { SpeedSection } from './Speed'

export function AudioPane({ placed, project, sound, set }: { placed: PlacedClip; project: Project; sound: boolean; set: SetClip }) {
  const { clip } = placed
  const duckDb = useControls(s => s.duckDb)
  const preset = EQ_PRESETS.find(p => p.id === clip.eq)
  const hasSound = !!clip.assetId && !!project.assets[clip.assetId]?.hasAudio
  return (
    <>
      <Keyed placed={placed} prop="volumeDb" label="Volume" unit="dB" min={-60} max={12} step={0.1} decimals={1} />
      <Fades clip={clip} fps={project.settings.fps} set={set} />
      {!sound && <Row label="Use">
        <Seg label="Use picture, sound or both" value={clip.use} onChange={use => set(() => ({ use }))}
          options={[['all', 'Both'], ['video', 'Picture'], ['audio', 'Sound']]} />
      </Row>}
      <Section title="Equaliser">
        <Row label="Preset">
          <select className="field" aria-label="EQ preset" value={clip.eq ?? ''} onChange={e => set(() => ({ eq: (e.target.value || undefined) as EqPreset | undefined }))}>
            <option value="">None</option>
            {EQ_PRESETS.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Row>
        {preset && <p className="dim hint">{preset.hint}</p>}
      </Section>
      {hasSound && (
        <Section title="Ducking">
          <Row label="Amount">
            <NumberField label="Ducking amount" value={duckDb} unit="dB" min={-40} max={-1} step={1} onChange={v => useControls.setState({ duckDb: v })} />
          </Row>
          <div className="chips">
            <button className="btn" title="Turn this clip down while someone speaks on another" onClick={duckSelection}>Duck under voices</button>
            <button className="btn" disabled={!clip.keys?.volumeDb} title="Takes away this clip's volume keyframes" onClick={removeDucking}>Remove ducking</button>
          </div>
        </Section>
      )}
      {sound && <SpeedSection clip={clip} project={project} />}
    </>
  )
}
