import { useRef } from 'react'
import { isNeutral, LOOKS, NEUTRAL } from '../../core/color'
import type { Clip, Project } from '../../core/types'
import { copyGrade, hasGrade, loadCube, pasteGrade, saveCube, setGrade } from '../clipActions'
import type { GradeSlider } from '../controls'
import { Section, Slider } from './shared'

const SLIDERS: [GradeSlider, string, number, number][] = [
  ['exposure', 'Exposure', -3, 3],
  ['contrast', 'Contrast', -1, 1],
  ['saturation', 'Saturation', -1, 1],
  ['temperature', 'Temperature', -1, 1],
  ['tint', 'Tint', -1, 1],
]

const signed = (v: number, text: string) => (v > 0 ? `+${text}` : text)

export function ColorPane({ clip, project }: { clip: Clip; project: Project }) {
  const g = { ...NEUTRAL, ...clip.color }
  const file = useRef<HTMLInputElement>(null)
  const luts = Object.values(project.luts ?? {})
  const looks: { key: string; name: string; on: boolean; patch: { look?: string; lut?: string } }[] = [
    { key: 'none', name: 'None', on: !g.look && !g.lut, patch: { look: undefined, lut: undefined } },
    ...LOOKS.map(l => ({ key: l.id, name: l.name, on: g.look === l.id && !g.lut, patch: { look: l.id, lut: undefined } })),
    ...luts.map(l => ({ key: l.id, name: l.name, on: g.lut === l.id, patch: { look: undefined, lut: l.id } })),
  ]
  return (
    <>
      {SLIDERS.map(([key, label, min, max]) => (
        <Slider key={key} label={label} min={min} max={max} step={0.01} rest={0} value={g[key]}
          shown={signed(g[key], key === 'exposure' ? g[key].toFixed(2) : String(Math.round(g[key] * 100)))}
          onChange={(v, m) => setGrade({ [key]: v }, m)} />
      ))}
      <Section title="Looks">
        <div className="looks" role="group" aria-label="Looks">
          {looks.map(l => <button key={l.key} className="look" title={l.name} aria-pressed={l.on} onClick={() => setGrade(l.patch)}>{l.name}</button>)}
        </div>
        <Slider label="Strength" min={0} max={1} step={0.01} rest={1} value={g.lookAmount} disabled={!g.look && !g.lut}
          shown={`${Math.round(g.lookAmount * 100)}%`} onChange={(v, m) => setGrade({ lookAmount: v }, m)} />
        <div className="chips">
          <button className="btn" title="Use a look from a .cube file" onClick={() => file.current?.click()}>Load .cube file</button>
          <input ref={file} type="file" accept=".cube" hidden aria-label="Cube file"
            onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void loadCube(f) }} />
          <button className="btn" disabled={isNeutral(clip.color)} title="Save this clip's colour as a .cube file, for Final Cut's Custom LUT effect" onClick={() => void saveCube(clip)}>Save as .cube</button>
        </div>
      </Section>
      <div className="chips pane-actions">
        <button className="btn" onClick={copyGrade}>Copy grade</button>
        <button className="btn" disabled={!hasGrade()} onClick={pasteGrade}>Paste grade</button>
        <button className="btn" disabled={!clip.color} onClick={() => setGrade({ ...NEUTRAL, look: undefined, lut: undefined })}>Reset colour</button>
      </div>
    </>
  )
}
