import { useEffect, useRef, useState, type ReactNode } from 'react'
import { findPlaced, assetFrames } from '../core/ops'
import { useEditor } from '../core/store'
import { fpsOf, timecode, toFrames } from '../core/time'
import type { Clip, Project, Transform } from '../core/types'
import { editSelected, notify, setSettings, type ClipPatch } from './actions'
import { FRAME_RATES, fpsLabel, sameRate, SIZE_PRESETS, sizeText, TITLE_FONTS } from './logic'
import { Icon } from './icons'
import { NumberField } from './NumberField'
import { useUi } from './uiState'
import './Inspector.css'

type Tab = 'video' | 'audio' | 'text' | 'info'
type SetClip = (change: (c: Clip) => ClipPatch, merge?: boolean) => void

/** The right panel. With clips selected: their Video, Audio, Text and Info. With nothing selected: the project settings. */
export function Inspector() {
  const project = useEditor(s => s.project)
  const selection = useEditor(s => s.selection)
  const drawer = useUi(s => s.drawer)
  const clips = selection.map(id => findPlaced(project, id)?.clip).filter((c): c is Clip => !!c)
  return (
    <section className={`inspector ${drawer === 'inspector' ? 'drawer-open' : ''}`} aria-label="Inspector">
      <div className="panel-head">
        <span>{clips.length ? (clips.length === 1 ? clips[0].name : `${clips.length} clips`) : 'Project'}</span>
        <button className="icon-btn drawer-close" aria-label="Close inspector" title="Close" onClick={() => useUi.setState({ drawer: null })}>
          <Icon name="close" label="Close inspector" />
        </button>
      </div>
      {clips.length ? <ClipInspector clips={clips} project={project} /> : <ProjectSettings project={project} />}
    </section>
  )
}

function ClipInspector({ clips, project }: { clips: Clip[]; project: Project }) {
  const first = clips[0]
  const fps = project.settings.fps
  const sound = !!first.assetId && project.assets[first.assetId]?.kind === 'audio'
  const tabs: [Tab, string][] = first.kind === 'gap' ? [['info', 'Info']]
    : first.kind === 'title' ? [['text', 'Text'], ['video', 'Video'], ['info', 'Info']]
    : sound ? [['audio', 'Audio'], ['info', 'Info']]
    : [['video', 'Video'], ['audio', 'Audio'], ['info', 'Info']]
  const [picked, setPicked] = useState<Tab | null>(null)
  const tab = tabs.find(t => t[0] === picked)?.[0] ?? tabs[0][0]
  const set: SetClip = (change, merge) => editSelected(change, merge)

  return (
    <>
      {clips.length > 1 && <div className="inspector-note dim">Changes apply to all {clips.length} selected clips. Values show the first one.</div>}
      <div className="seg tabs" aria-label="Inspector tabs">
        {tabs.map(([id, label]) => <button key={id} aria-pressed={tab === id} onClick={() => setPicked(id)}>{label}</button>)}
      </div>
      <div className="pane">
        {tab === 'video' && <VideoPane clip={first} height={project.settings.height} fps={fps} set={set} />}
        {tab === 'audio' && <AudioPane clip={first} fps={fps} sound={sound} set={set} />}
        {tab === 'text' && first.title && <TextPane clip={first} set={set} />}
        {tab === 'info' && <InfoPane clip={first} project={project} />}
      </div>
    </>
  )
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="row"><span className="row-label">{label}</span><div className="row-value">{children}</div></div>
)

function Seg<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: [T, string][]; onChange: (v: T) => void
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, text]) => <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{text}</button>)}
    </div>
  )
}

/** One fade serves the picture and the sound of a clip. */
function Fades({ clip, fps, set }: { clip: Clip; fps: Project['settings']['fps']; set: SetClip }) {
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

function VideoPane({ clip, height, fps, set }: { clip: Clip; height: number; fps: Project['settings']['fps']; set: SetClip }) {
  const t = clip.transform
  const setT = (patch: Partial<Transform>, merge?: boolean) => set(c => ({ transform: { ...c.transform, ...patch } }), merge)
  return (
    <>
      <Row label="Opacity">
        <NumberField label="Opacity" value={clip.opacity * 100} unit="%" min={0} max={100} step={1}
          onChange={(v, m) => set(() => ({ opacity: v / 100 }), m)} />
      </Row>
      <Row label="Position">
        <NumberField label="Position X" prefix="X" value={t.x * height} unit="px" step={1}
          onChange={(v, m) => setT({ x: v / height }, m)} />
        <NumberField label="Position Y" prefix="Y" value={t.y * height} unit="px" step={1}
          onChange={(v, m) => setT({ y: v / height }, m)} />
      </Row>
      <Row label="Scale">
        <NumberField label="Scale" value={t.scale * 100} unit="%" min={1} max={1000} step={1}
          onChange={(v, m) => setT({ scale: v / 100 }, m)} />
      </Row>
      <Row label="Rotation">
        <NumberField label="Rotation" value={t.rotation} unit="°" step={1}
          onChange={(v, m) => setT({ rotation: v }, m)} />
      </Row>
      <Fades clip={clip} fps={fps} set={set} />
      <div className="pane-actions">
        <button className="btn" onClick={() => set(() => ({ opacity: 1, transform: { x: 0, y: 0, scale: 1, rotation: 0 } }))}>
          <Icon name="reset" />Reset
        </button>
      </div>
    </>
  )
}

function AudioPane({ clip, fps, sound, set }: { clip: Clip; fps: Project['settings']['fps']; sound: boolean; set: SetClip }) {
  return (
    <>
      <Row label="Volume">
        <NumberField label="Volume" value={clip.volumeDb} unit="dB" min={-60} max={12} step={0.1} decimals={1}
          onChange={(v, m) => set(() => ({ volumeDb: v }), m)} />
      </Row>
      <Fades clip={clip} fps={fps} set={set} />
      {!sound && <Row label="Use">
        <Seg label="Use picture, sound or both" value={clip.use} onChange={use => set(() => ({ use }))}
          options={[['all', 'Both'], ['video', 'Picture'], ['audio', 'Sound']]} />
      </Row>}
    </>
  )
}

function TextPane({ clip, set }: { clip: Clip; set: SetClip }) {
  const title = clip.title!
  const setTitle = (patch: Partial<typeof title>, merge?: boolean) =>
    set(c => (c.title ? { title: { ...c.title, ...patch } } : {}), merge)
  return (
    <>
      <Row label="Text"><TitleText key={clip.id} value={title.text} onChange={(text, m) =>
        set(c => (c.title ? { name: text.trim().split('\n')[0].slice(0, 40) || 'Title', title: { ...c.title, text } } : {}), m)} /></Row>
      <Row label="Font">
        <select className="field" aria-label="Font" value={title.font} onChange={e => setTitle({ font: e.target.value })}>
          {[...new Set([title.font, ...TITLE_FONTS])].map(f => <option key={f} value={f}>{f}</option>)}
        </select>
      </Row>
      <Row label="Size">
        <NumberField label="Font size" value={title.size} unit="px" min={4} max={2000} step={1} onChange={(v, m) => setTitle({ size: v }, m)} />
      </Row>
      <Row label="Style">
        <label className="check"><input type="checkbox" checked={title.bold} onChange={e => setTitle({ bold: e.target.checked })} />Bold</label>
        <label className="check"><input type="checkbox" checked={!!title.shadow} onChange={e => setTitle({ shadow: e.target.checked })} />Shadow</label>
      </Row>
      <Row label="Colour"><ColorField value={title.color} label="Text colour" onChange={(color, m) => setTitle({ color }, m)} /></Row>
      <Row label="Align">
        <Seg label="Align text" value={title.align} onChange={align => setTitle({ align })}
          options={[['left', 'Left'], ['center', 'Centre'], ['right', 'Right']]} />
      </Row>
    </>
  )
}

function InfoPane({ clip, project }: { clip: Clip; project: Project }) {
  const fps = project.settings.fps
  const asset = clip.assetId ? project.assets[clip.assetId] : undefined
  const kind = clip.kind === 'title' ? 'Title' : clip.kind === 'gap' ? 'Gap' : asset ? { video: 'Video', audio: 'Sound', image: 'Still' }[asset.kind] : 'Media'
  const rows: [string, string][] = [
    ['Name', clip.name],
    ['Kind', kind],
    ['Length', `${timecode(clip.duration, fps)}  (${(clip.duration / fpsOf(fps)).toFixed(2)} s, ${clip.duration} frames)`],
  ]
  if (asset) {
    rows.push(
      ['Source', asset.name],
      ['Where', asset.path ?? 'Copied into SeEnder storage'],
      ['Start in source', kind === 'Still' ? '—' : timecode(clip.start, fps)],
      ['Source length', asset.kind === 'image' ? 'Still' : `${timecode(toFrames(asset.seconds, fps), fps)}  (${assetFrames(asset, fps)} frames)`],
    )
    if (asset.hasVideo && asset.width && asset.height) rows.push(['Picture', `${asset.width} × ${asset.height}${asset.fps ? `, ${fpsLabel(asset.fps)} fps` : ''}`])
    if (asset.hasAudio) rows.push(['Sound', `${asset.audioChannels ?? '?'} channels, ${asset.audioRate ?? '?'} Hz`])
    rows.push(['File size', sizeText(asset.size)], ['Codec', 'Not recorded by this version'])
  }
  return (
    <dl className="info">
      {rows.map(([k, v]) => <div className="info-row" key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
    </dl>
  )
}

/** Project settings, shown when nothing is selected. The frame rate is locked once the timeline has clips. */
function ProjectSettings({ project }: { project: Project }) {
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

/** The words of a title. They change on the picture while you type; one visit to the field is one undo step. */
function TitleText({ value, onChange }: { value: string; onChange: (text: string, merge: boolean) => void }) {
  const merging = useRef(false)
  return (
    <textarea className="field grow title-text" aria-label="Title text" rows={3} value={value} spellCheck={false}
      onChange={e => { onChange(e.target.value, merging.current); merging.current = true }}
      onKeyDown={e => { if (e.key === 'Escape') e.currentTarget.blur() }}
      onBlur={() => { merging.current = false }} />
  )
}

/** A colour picker. Dragging in the picker is one undo step, until the picker closes. */
function ColorField({ value, label, onChange }: { value: string; label: string; onChange: (c: string, merge: boolean) => void }) {
  const [draft, setDraft] = useState(value)
  const merging = useRef(false)
  useEffect(() => setDraft(value), [value])
  const hex = (c: string) => /^#[0-9a-f]{6}$/i.test(c)
  return (
    <div className="color-field">
      <input type="color" aria-label={label} value={hex(value) ? value : '#ffffff'}
        onChange={e => { onChange(e.target.value, merging.current); merging.current = true }}
        onBlur={() => { merging.current = false }} />
      <input className="field" aria-label={`${label} hex`} value={draft} size={8}
        onChange={e => setDraft(e.target.value)}
        onBlur={e => {
          const t = e.currentTarget.value.trim()
          if (hex(t) && t !== value) onChange(t.toLowerCase(), false)
          else setDraft(value)
        }} />
    </div>
  )
}
