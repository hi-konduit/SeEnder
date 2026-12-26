import { useEffect, useRef, useState } from 'react'
import type { Clip } from '../../core/types'
import { TITLE_FONTS } from '../logic'
import { NumberField } from '../NumberField'
import { Row, Seg, type SetClip } from './shared'

export function TextPane({ clip, set }: { clip: Clip; set: SetClip }) {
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
