import { useEffect, useRef, useState } from 'react'
import { projectDuration } from '../core/ops'
import { useEditor } from '../core/store'
import { timecode } from '../core/time'
import { IMPORT_ERROR } from '../platform/web'
import { Player } from './player'
import './viewer.css'

const ICONS = {
  start: 'M5 5h2v14H5zM19 5v14L8 12z',
  back: 'M13 6v12L4 12zM15 6h3v12h-3z',
  play: 'M7 4v16l13-8z',
  pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
  forward: 'M11 6v12l9-6zM6 6h3v12H6z',
  full: 'M4 4h6v2H6v4H4zM14 4h6v6h-2V6h-4zM4 14h2v4h4v2H4zM18 14h2v6h-6v-2h4z',
}

function Button({ icon, label, onClick }: { icon: keyof typeof ICONS; label: string; onClick: () => void }) {
  // Keep keyboard focus where it was, so that space stays "play" and does not press the button again.
  return (
    <button type="button" title={label} aria-label={label} onMouseDown={e => e.preventDefault()} onClick={onClick}>
      <svg viewBox="0 0 24 24" width="16" height="16"><path d={ICONS[icon]} fill="currentColor" /></svg>
    </button>
  )
}

export function Viewer() {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const rate = useEditor(s => s.rate)
  const playhead = useEditor(s => s.playhead)
  const fps = useEditor(s => s.project.settings.fps)
  const length = useEditor(s => projectDuration(s.project))
  const [problem, setProblem] = useState('')

  useEffect(() => {
    const player = new Player(canvas.current!)
    return () => player.dispose()
  }, [])

  useEffect(() => {
    const show = (e: Event) => setProblem((e as CustomEvent<string>).detail)
    window.addEventListener(IMPORT_ERROR, show)
    return () => window.removeEventListener(IMPORT_ERROR, show)
  }, [])

  const step = (by: number) => {
    const s = useEditor.getState()
    s.setRate(0)
    s.seek(s.playhead + by)
  }
  const toStart = () => step(-useEditor.getState().playhead)
  const toggle = () => useEditor.getState().setRate(useEditor.getState().rate ? 0 : 1)
  const fullScreen = () => {
    const el = box.current as HTMLDivElement & { webkitRequestFullscreen?: () => void }
    const doc = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void }
    if (doc.fullscreenElement ?? doc.webkitFullscreenElement) return void (doc.exitFullscreen ?? doc.webkitExitFullscreen)?.call(doc)
    void (el.requestFullscreen ?? el.webkitRequestFullscreen)?.call(el)
  }

  return (
    <div className="viewer" ref={box}>
      <div className="viewer-stage">
        <canvas ref={canvas} data-testid="viewer-canvas" />
        {problem && (
          <div className="viewer-problem" role="alert">
            <p>{problem}</p>
            <button type="button" onClick={() => setProblem('')}>OK</button>
          </div>
        )}
      </div>
      <div className="viewer-bar">
        <span className="viewer-length" title="Length of the project">{timecode(length, fps)}</span>
        <div className="viewer-transport">
          <Button icon="start" label="Go to start" onClick={toStart} />
          <Button icon="back" label="Back one frame" onClick={() => step(-1)} />
          <Button icon={rate ? 'pause' : 'play'} label={rate ? 'Pause' : 'Play'} onClick={toggle} />
          <Button icon="forward" label="Forward one frame" onClick={() => step(1)} />
          <output className="viewer-timecode" data-testid="timecode">{timecode(playhead, fps)}</output>
        </div>
        <Button icon="full" label="Full screen" onClick={fullScreen} />
      </div>
    </div>
  )
}
