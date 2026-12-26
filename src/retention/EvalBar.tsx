/** The chess-style eval bar beside the viewer. A click opens the game review. */
import { useRef, useState } from 'react'
import { useEditor } from '../core/store'
import { toSeconds } from '../core/time'
import { whiteOf } from './grade'
import { useRetention } from './live'
import { Panel } from './Panel'
import './retention.css'

export const signed = (pawns: number) => (pawns >= 0.05 ? '+' : pawns <= -0.05 ? '-' : '') + Math.abs(pawns).toFixed(1)

export function EvalBar() {
  const report = useRetention()
  // -1 means paused at the start: show the whole film. Selecting the second keeps playback from re-rendering each frame.
  const second = useEditor(s => (s.playhead === 0 && s.rate === 0 ? -1 : Math.floor(toSeconds(s.playhead, s.project.settings.fps))))
  const [open, setOpen] = useState(false)
  const bar = useRef<HTMLDivElement>(null)
  const value = second < 0 || !report.curve.length ? report.eval : report.curve[Math.min(second, report.curve.length - 1)]
  const text = signed(value)
  const what = second < 0 ? 'whole film' : 'at the playhead'

  return (
    <div className="evalbar" ref={bar}>
      <div className="evalbar-meter" role="meter" aria-label="Retention estimate" aria-valuemin={-9.9} aria-valuemax={9.9}
        aria-valuenow={value} aria-valuetext={`${text}, ${what}. Plus means people likely stay, minus means they likely leave.`}>
        <div className="evalbar-white" style={{ height: `${whiteOf(value) * 100}%` }} />
        <div className="evalbar-middle" />
        <span className={value >= 0 ? 'evalbar-number low' : 'evalbar-number high'}>{text}</span>
      </div>
      <button type="button" className="evalbar-open" aria-label="Open the retention report" aria-expanded={open}
        title={`${text} (${what}). Click for the report.`} onClick={() => setOpen(o => !o)} />
      {open && <Panel anchor={bar} onClose={() => { setOpen(false); bar.current?.querySelector('button')?.focus() }} />}
    </div>
  )
}
