/** The game review: the eval over time, how many moves of each kind, and the worst moments first. */
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { GRADE_MARK, type Grade } from '../core/contracts'
import { placeAll, projectDuration } from '../core/ops'
import { useEditor } from '../core/store'
import { timecode, toFrames, toSeconds } from '../core/time'
import { Critique } from './Critique'
import { filmKind, whiteOf } from './grade'
import { useLive } from './live'

const MARKED: Grade[] = ['brilliant', 'good', 'slow', 'blunder']
const NAMES: Record<Grade, string> = { brilliant: 'Brilliant', good: 'Good', ok: 'Fine', slow: 'Weak', blunder: 'Blunder' }
const WORST = 8

export function Panel({ anchor, onClose }: { anchor: RefObject<HTMLDivElement | null>; onClose: () => void }) {
  const { report, measuring, failed } = useLive()
  const project = useEditor(s => s.project)
  const [box, setBox] = useState({ left: 0, top: 0 })

  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect()
      if (r) setBox({ left: r.right + 8, top: r.top + 8 })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])

  const fps = project.settings.fps
  const placed = new Map(placeAll(project).map(c => [c.clip.id, c]))
  const seconds = toSeconds(projectDuration(project), fps)
  // The report lags an edit by a moment, so a graded clip can already be gone.
  const graded = report.clips.flatMap(g => { const c = placed.get(g.clipId); return c ? [{ ...g, ...c }] : [] })
  const worst = graded.filter(g => g.grade === 'blunder' || g.grade === 'slow').sort((a, b) => a.delta - b.delta || a.at - b.at)
  const show = (id: string, at: number) => {
    const s = useEditor.getState()
    s.select([id])
    s.seek(at)
  }

  return createPortal(
    <div className="retention-panel" role="dialog" aria-label="Retention report" style={{ ...box, maxHeight: `calc(100vh - ${box.top + 8}px)` }}
      // Typing a key or a model name must not play, cut or delete on the timeline.
      onKeyDown={e => { if (e.key !== 'Escape') e.stopPropagation() }}>
      <header>
        <strong>Retention review</strong>
        {seconds > 0 && <span>{filmKind(project, seconds)}, {timecode(toFrames(seconds, fps), fps).slice(3, 8)}</span>}
        <button type="button" className="retention-close" aria-label="Close" onClick={onClose}>×</button>
      </header>
      <p className="retention-note">An estimate from pacing, motion and sound, not real viewers.</p>
      {measuring > 0 && <p className="retention-status">Still measuring {measuring} {measuring === 1 ? 'file' : 'files'}…</p>}
      {failed > 0 && <p className="retention-status">{failed} {failed === 1 ? 'file' : 'files'} could not be measured, so this covers cuts and text only for {failed === 1 ? 'it' : 'them'}.</p>}
      {!seconds ? <p className="retention-empty">Add clips to the timeline to get a grade.</p> : <>
        <Graph curve={report.curve} seconds={seconds} />
        <ul className="retention-counts">
          {MARKED.map(g => (
            <li key={g} className={g}>
              <b>{GRADE_MARK[g]}</b>
              <span>{graded.filter(x => x.grade === g).length}</span>
              <small>{NAMES[g]}</small>
            </li>
          ))}
        </ul>
        <h3>Worst moments</h3>
        {!worst.length && <p className="retention-empty">No weak moments or blunders found.</p>}
        <ol className="retention-worst">
          {worst.slice(0, WORST).map(g => (
            <li key={g.clipId}>
              <button type="button" onClick={() => show(g.clipId, g.at)}>
                <b className={g.grade} aria-label={NAMES[g.grade]}>{GRADE_MARK[g.grade]}</b>
                <span className="retention-name">{g.clip.name}</span>
                <span className="retention-time">{timecode(g.at, fps).slice(3)}</span>
                {g.reasons.map(r => <span key={r} className="retention-reason">{r}</span>)}
              </button>
            </li>
          ))}
        </ol>
        {worst.length > WORST && <p className="retention-empty">and {worst.length - WORST} more on the timeline.</p>}
        <Critique />
      </>}
    </div>,
    document.body,
  )
}

function Graph({ curve, seconds }: { curve: number[]; seconds: number }) {
  const fps = useEditor(s => s.project.settings.fps)
  const now = useEditor(s => toSeconds(s.playhead, s.project.settings.fps))
  const seek = (s: number) => useEditor.getState().seek(toFrames(Math.max(0, Math.min(seconds, s)), fps))
  const y = (v: number) => ((1 - whiteOf(v)) * 100).toFixed(2)
  // One point in the middle of each second, held flat to both edges.
  const points = curve.map((v, i) => `${Math.min(seconds, i + 0.5)},${y(v)}`)
  const area = curve.length ? `M0,100 L0,${y(curve[0])} L${points.join(' L')} L${seconds},${y(curve[curve.length - 1])} L${seconds},100 Z` : ''

  return (
    <div className="retention-graph" role="slider" tabIndex={0} aria-label="Retention over the film, click to jump"
      aria-valuemin={0} aria-valuemax={Math.round(seconds)} aria-valuenow={Math.round(now)}
      onClick={e => {
        const r = e.currentTarget.getBoundingClientRect()
        seek(((e.clientX - r.left) / r.width) * seconds)
      }}
      onKeyDown={e => {
        const to = { ArrowLeft: now - 1, ArrowRight: now + 1, Home: 0, End: seconds }[e.key]
        if (to === undefined) return
        e.preventDefault()
        e.stopPropagation()
        seek(to)
      }}>
      <svg viewBox={`0 0 ${seconds} 100`} preserveAspectRatio="none" aria-hidden="true">
        <path d={area} fill="#fff" />
        <line className="retention-zero" x1="0" x2={seconds} y1="50" y2="50" vectorEffect="non-scaling-stroke" />
        <line className="retention-head" x1={now} x2={now} y1="0" y2="100" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  )
}
