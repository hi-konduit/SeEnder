import { useEffect, useRef, useState, type RefObject } from 'react'
import { setValue } from '../core/craft'
import { findPlaced, projectDuration } from '../core/ops'
import { useEditor } from '../core/store'
import type { Clip, Project, Transform } from '../core/types'
import { timecode } from '../core/time'
import { IMPORT_ERROR } from '../platform/web'
import { titleBox } from './compositor'
import { layersAt } from './layers'
import { Player } from './player'
import { setLight, startProxies, useProxies } from './proxies'
import { saveFrame } from '../ui/actions'
import { Icon } from '../ui/icons'
import './viewer.css'

function Button({ icon, label, onClick }: { icon: 'start' | 'back' | 'play' | 'pause' | 'forward' | 'full' | 'photo'; label: string; onClick: () => void }) {
  // Keep keyboard focus where it was, so that space stays "play" and does not press the button again.
  return (
    <button type="button" className={icon === 'play' || icon === 'pause' ? 'play' : undefined} title={label} aria-label={label} onMouseDown={e => e.preventDefault()} onClick={onClick}>
      <Icon name={icon} width={24} height={24} />
    </button>
  )
}

/** Titles on screen now, the top one last. */
const titlesAt = (project: Project, frame: number) =>
  layersAt(project, Math.min(frame, projectDuration(project) - 1)).filter(l => l.kind === 'title' && l.clip.title && l.opacity > 0)

/** Drag a title on the picture to place it. It catches on the middle lines, which show while it does. */
function Titles() {
  const project = useEditor(s => s.project)
  const selection = useEditor(s => s.selection)
  const playhead = useEditor(s => s.playhead)
  const rate = useEditor(s => s.rate)
  const stage = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [guides, setGuides] = useState<{ x: boolean; y: boolean } | null>(null)
  useEffect(() => {
    const el = stage.current!
    const watch = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  const { width: W, height: H } = project.settings
  const k = Math.min(size.w / W, size.h / H)
  if (rate) return <div className="viewer-titles" ref={stage} />

  const grab = (e: React.PointerEvent, clip: Clip, from: Transform) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    useEditor.getState().select([clip.id])
    // An animated title gets a keyframe here; any other just moves.
    const local = playhead - findPlaced(project, clip.id)!.at
    const catchAt = 8 / (H * k)
    let merge = false
    const move = (m: PointerEvent) => {
      const dx = m.clientX - e.clientX, dy = m.clientY - e.clientY
      if (!merge && Math.hypot(dx, dy) < 3) return
      let x = from.x + dx / (H * k), y = from.y + dy / (H * k)
      const middle = { x: Math.abs(x) < catchAt, y: Math.abs(y) < catchAt }
      if (middle.x) x = 0
      if (middle.y) y = 0
      setGuides(middle)
      useEditor.getState().edit(p => setValue(setValue(p, clip.id, 'x', local, x), clip.id, 'y', local, y), merge)
      merge = true
    }
    const up = () => {
      setGuides(null)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  return (
    <div className="viewer-titles" ref={stage}>
      {k > 0 && titlesAt(project, playhead).map(({ clip, transform: t }) => {
        const b = titleBox(clip.title!, W)
        const w = b.width * k * t.scale, h = b.height * k * t.scale
        const turn = (t.rotation * Math.PI) / 180
        const x = size.w / 2 + (t.x * H + b.x * t.scale * Math.cos(turn)) * k, y = size.h / 2 + (t.y * H + b.x * t.scale * Math.sin(turn)) * k
        return <div key={clip.id} className={selection.includes(clip.id) ? 'viewer-title sel' : 'viewer-title'} data-testid="viewer-title"
          title="Drag to place the title" onPointerDown={e => grab(e, clip, t)}
          style={{ width: w, height: h, transform: `translate(${x - w / 2}px, ${y - h / 2}px) rotate(${t.rotation}deg)` }} />
      })}
      {guides?.x && <i className="viewer-guide" style={{ left: size.w / 2, top: (size.h - H * k) / 2, width: 1, height: H * k }} />}
      {guides?.y && <i className="viewer-guide" style={{ left: (size.w - W * k) / 2, top: size.h / 2, width: W * k, height: 1 }} />}
    </div>
  )
}

const METER_FLOOR = -48

/** Left and right, -48 to 0 dB. Red means the sound is so loud that it is being held back. */
function Meter({ player }: { player: RefObject<Player | null> }) {
  const bars = useRef<HTMLDivElement>(null)
  const rate = useEditor(s => s.rate)
  useEffect(() => {
    const held = [0, 0]
    let raf = 0
    const draw = () => {
      const now = player.current?.levels() ?? []
      let quiet = true
      ;[...bars.current!.children].forEach((bar, i) => {
        // Up at once, down slowly, so a peak can be read.
        held[i] = Math.max(rate ? now[i] ?? 0 : 0, held[i] * 0.92)
        const db = held[i] > 0 ? 20 * Math.log10(held[i]) : METER_FLOOR
        const part = Math.max(0, Math.min(1, 1 - db / METER_FLOOR))
        // Only painted, not cut: another cut, 60 times a second, has the browser work out the layers of the whole page each time.
        ;(bar.firstElementChild as HTMLElement).style.backgroundSize = `${(1 - part) * 100}% 100%, 100% 100%`
        if (part > 0) quiet = false
      })
      if (rate || !quiet) raf = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [rate, player])
  return <div className="viewer-meter" ref={bars} title="Sound level, left and right" data-testid="meter"><span><i /></span><span><i /></span></div>
}

export function Viewer() {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const player = useRef<Player | null>(null)
  const rate = useEditor(s => s.rate)
  const playhead = useEditor(s => s.playhead)
  const fps = useEditor(s => s.project.settings.fps)
  const length = useEditor(s => projectDuration(s.project))
  const [problem, setProblem] = useState('')
  const light = useProxies(s => s.light)
  // A new player opens the files again: after the light copy switch, and when a copy is made.
  const version = useProxies(s => s.version)

  useEffect(startProxies, [])

  useEffect(() => {
    const p = player.current = new Player(canvas.current!)
    return () => { player.current = null; p.dispose() }
  }, [version])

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
        <Titles />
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
        <div className="viewer-end">
          <Meter player={player} />
          <button type="button" className="viewer-light" aria-pressed={light} aria-label="Light copies" onMouseDown={e => e.preventDefault()}
            title={light ? 'Showing light copies. Click for original quality.' : 'Showing original quality. Click for light copies.'}
            onClick={() => setLight(!light)}>
            {light ? 'Light' : 'Original'}
          </button>
          <Button icon="photo" label="Save this frame as a picture (Shift+F)" onClick={() => void saveFrame()} />
          <Button icon="full" label="Full screen" onClick={fullScreen} />
        </div>
      </div>
    </div>
  )
}
