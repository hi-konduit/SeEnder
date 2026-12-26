import { canRetime, MAX_RATE, MIN_RATE } from '../../core/craft'
import type { Clip, Project } from '../../core/types'
import { chooseSpeed, holdAtPlayhead, rampSelection, resetSpeed, reverseSelection, setKeepPitch } from '../clipActions'
import { clipRate, isReversed } from '../controls'
import { NumberField } from '../NumberField'
import { Row, Section } from './shared'

export const SPEEDS: [number, string][] = [[10, '10%'], [25, '25%'], [50, '50%'], [100, 'Normal'], [200, '2×'], [400, '4×'], [800, '8×']]

export function SpeedSection({ clip, project }: { clip: Clip; project: Project }) {
  if (!canRetime(project, clip)) return null
  const rate = clipRate(clip)
  const percent = Math.abs(rate) * 100
  return (
    <Section title="Speed">
      <Row label="Speed">
        <NumberField label="Speed" value={percent} unit="%" min={MIN_RATE * 100} max={MAX_RATE * 100} step={1} onChange={v => chooseSpeed(v)} />
      </Row>
      <div className="chips" role="group" aria-label="Speed presets">
        {SPEEDS.map(([v, text]) => (
          <button key={v} className="btn" aria-pressed={Math.abs(percent - v) < 0.5 && (v !== 100 || !clip.retime)} onClick={() => chooseSpeed(v)}>{text}</button>
        ))}
      </div>
      <div className="chips">
        <button className="btn" aria-pressed={isReversed(clip)} onClick={reverseSelection}>Reverse</button>
        <button className="btn" onClick={() => rampSelection(true)}>Ramp to slow</button>
        <button className="btn" onClick={() => rampSelection(false)}>Ramp from slow</button>
        <button className="btn" title="Hold the frame under the playhead for 2 seconds (Shift+H)" onClick={holdAtPlayhead}>Hold frame</button>
        <button className="btn" disabled={!clip.retime} onClick={resetSpeed}>Reset speed</button>
      </div>
      <Row label="Sound">
        <label className="check" title={clip.retime ? undefined : 'Only matters when the speed is changed'}>
          <input type="checkbox" checked={clip.retime?.keepPitch ?? true} disabled={!clip.retime} onChange={e => setKeepPitch(e.target.checked)} />Keep pitch
        </label>
      </Row>
    </Section>
  )
}
