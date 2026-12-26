import type { Project } from '../../core/types'
import { notify, setSettings } from '../actions'
import { FRAME_RATES, fpsLabel, sameRate, SIZE_PRESETS } from '../logic'
import { Row } from './shared'

/** Project settings, shown when nothing is selected. The frame rate is locked once the timeline has clips. */
export function ProjectSettings({ project }: { project: Project }) {
  const { settings } = project
  const size = SIZE_PRESETS.find(s => s.width === settings.width && s.height === settings.height)
  const sizeValue = size ? `${size.width}x${size.height}` : 'custom'
  const rate = FRAME_RATES.find(r => sameRate(r.fps, settings.fps))
  const locked = project.storyline.length > 0
  return (
    <div className="pane">
      <Row label="Frame size">
        <select className="field" aria-label="Frame size" value={sizeValue}
          onChange={e => {
            const p = SIZE_PRESETS.find(s => `${s.width}x${s.height}` === e.target.value)
            if (p) setSettings({ width: p.width, height: p.height })
          }}>
          {!size && <option value="custom">{settings.width} × {settings.height}</option>}
          {SIZE_PRESETS.map(s => <option key={s.label} value={`${s.width}x${s.height}`}>{s.label}</option>)}
        </select>
      </Row>
      <Row label="Frame rate">
        {locked ? (
          <span className="dim">{fpsLabel(settings.fps)} fps, locked while the timeline has clips</span>
        ) : (
          <select className="field" aria-label="Frame rate" value={rate?.label ?? 'custom'}
            onChange={e => {
              const r = FRAME_RATES.find(x => x.label === e.target.value)
              if (r) setSettings({ fps: r.fps })
              else notify('Pick one of the listed frame rates.')
            }}>
            {!rate && <option value="custom">{fpsLabel(settings.fps)}</option>}
            {FRAME_RATES.map(r => <option key={r.label} value={r.label}>{r.label} fps</option>)}
          </select>
        )}
      </Row>
      <Row label="Sound"><span className="dim">{settings.sampleRate} Hz</span></Row>
      {locked && <p className="dim hint">Every time in this project is a frame count, so the frame rate cannot change under the clips.</p>}
    </div>
  )
}

