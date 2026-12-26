import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { clampTo, dragValue, formatNumber, parseNumber } from './numbers'

interface Props {
  label: string
  value: number
  /** Called with each new value. `merge` is true for every move after the first in one drag: one undo step. */
  onChange: (v: number, merge: boolean) => void
  unit?: string
  prefix?: string
  min?: number
  max?: number
  /** Value change per pixel of drag, and per arrow key. */
  step: number
  decimals?: number
}

/**
 * Drag the field sideways to change the value, or click it and type. Enter or leaving the field applies a typed value;
 * Escape puts the old one back. Up and down arrows step it.
 */
export function NumberField({ label, value, onChange, unit, prefix, min, max, step, decimals = 0 }: Props) {
  const [text, setText] = useState(() => formatNumber(value, decimals))
  const [editing, setEditing] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const cancel = useRef(false)
  const stopDrag = useRef<(() => void) | null>(null)

  useEffect(() => { if (!editing) setText(formatNumber(value, decimals)) }, [value, decimals, editing])
  useEffect(() => () => stopDrag.current?.(), [])

  const commit = (raw: string) => {
    setEditing(false)
    const n = parseNumber(raw)
    if (n === null) return
    const v = clampTo(Number(n.toFixed(decimals)), min, max)
    if (v !== value) onChange(v, false)
  }

  const onMouseDown = (e: MouseEvent<HTMLInputElement>) => {
    if (e.button !== 0 || document.activeElement === input.current) return
    e.preventDefault()
    const start = value
    const x0 = e.clientX
    let moved = false
    const move = (ev: globalThis.MouseEvent) => {
      const dx = ev.clientX - x0
      if (!moved && Math.abs(dx) < 3) return
      const first = !moved
      moved = true
      onChange(dragValue(start, dx, step, min, max, decimals), !first)
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      stopDrag.current = null
      if (!moved) { setEditing(true); input.current?.focus(); input.current?.select() }
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    stopDrag.current = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  }

  return (
    <label className="num-wrap" title={`${label}: drag sideways, or type`}>
      {prefix && <span className="num-prefix">{prefix}</span>}
      <input ref={input} className="field num" aria-label={label} inputMode="decimal" value={text}
        onMouseDown={onMouseDown}
        onFocus={() => setEditing(true)}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') { cancel.current = true; e.currentTarget.blur() }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const dir = e.key === 'ArrowUp' ? 1 : -1
            onChange(dragValue(value, dir, step, min, max, decimals), false)
          }
        }}
        onBlur={e => {
          if (cancel.current) { cancel.current = false; setEditing(false); return }
          commit(e.currentTarget.value)
        }} />
      {unit && <span className="num-unit dim">{unit}</span>}
    </label>
  )
}
