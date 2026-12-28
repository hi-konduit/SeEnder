import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GRADE_MARK, type Grade } from '../core/contracts'
import type { Asset, Clip, Project, Rational } from '../core/types'
import { KeyLayer, SpeedBar } from './overlays'
import { NARROW, shapeOf } from './shape'
import { paintCompound, paintFilm, paintWave } from './strips'

/** Where a thing stands. A transform can slide, but the browser sorts every one of them again at each move: hundreds of them are slow. */
export const at = (x: number, y: number, fixed: boolean) => (fixed ? { left: x, top: y } : { transform: `translate(${x}px, ${y}px)` })

export interface ClipViewProps {
  /** Very many clips are in view. */
  crowded: boolean
  clip: Clip
  asset?: Asset
  /** For a compound clip: the project its picture is found in. */
  project?: Project
  fps: Rational
  lane: number
  x: number
  y: number
  w: number
  h: number
  ppf: number
  /** The painted part of the clip: pixels from its left edge, and how wide. */
  from: number
  span: number
  selected: boolean
  dragged: boolean
  edge: 'start' | 'end' | null
  limit: 'start' | 'end' | 'both' | null
  grade?: Grade
  reasons?: string
  /** Trim tool: which edges sit on a cut and roll it, and whether the middle slips. */
  rollStart: boolean
  rollEnd: boolean
  slips: boolean
  /** Key.at of the keyframe picked on this clip, and whether it is on the volume line. */
  pickedAt: number | null
  pickedVolume: boolean
}

export const ClipView = memo(function ClipView(p: ClipViewProps) {
  const { clip, asset, w, h } = p
  const { kind, bar, named, top, inner, waveH, filmH, ...shape } = shapeOf(clip, asset, h)
  const compound = shape.compound ? p.project : undefined
  const narrow = w < NARROW
  // A sliver among hundreds: only its colour. Its edges can still be dragged, they are found by where the pointer is.
  const bare = narrow && p.crowded
  const cls = ['tl-clip', `tl-${kind}`, p.selected && 'sel', p.dragged && 'dragged', !clip.enabled && 'off',
    p.rollStart && 'roll-start', p.rollEnd && 'roll-end', p.slips && 'slips', p.edge && `edge-${p.edge}`, p.limit && `limit-${p.limit}`, narrow && 'narrow', bare && !bar && 'bare'].filter(Boolean).join(' ')
  return (
    <div className={cls} data-id={clip.id} style={{ ...at(p.x, p.y, narrow || p.crowded), width: w, height: h }}>
      {bar > 0 && <SpeedBar clip={clip} w={w} ppf={p.ppf} />}
      {named && !bare && (
        <div className="tl-name" title={clip.name}>
          {clip.kind === 'compound' && <svg viewBox="0 0 12 12" width="10" height="10" aria-label="Compound clip"><path d="M1 3.500h7.500V11H1zM3.500 3.500V1H11v7.500H8.500" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>}
          {clip.name}
        </div>
      )}
      {asset && !narrow && p.span >= 1 && (filmH > 0 || waveH > 0) && (
        <Strips asset={asset} clip={clip} top={top} fps={p.fps} ppf={p.ppf} from={p.from} span={p.span} filmH={filmH} waveH={waveH} />
      )}
      {compound && !narrow && p.span >= 1 && filmH > 0 && (
        <CompoundFilm clip={clip} compounds={compound.compounds} assets={compound.assets} project={compound} top={top} ppf={p.ppf} from={p.from} span={p.span} filmH={filmH} />
      )}
      {clip.kind !== 'gap' && w >= 30 && (
        <>
          {(clip.fadeIn > 0 || clip.fadeOut > 0) && (
            <svg className="tl-fades" style={{ top }} width={w} height={inner + 2} aria-hidden>
              {clip.fadeIn > 0 && <path d={`M0 0H${clip.fadeIn * p.ppf}L0 ${inner + 2}z`} />}
              {clip.fadeOut > 0 && <path d={`M${w} 0H${w - clip.fadeOut * p.ppf}L${w} ${inner + 2}z`} />}
            </svg>
          )}
          <i className="tl-fade" data-fade="fadeIn" title="Drag to fade in" style={{ top: top + 1, left: Math.min(w / 2 - 9, Math.max(9, clip.fadeIn * p.ppf)) }} />
          <i className="tl-fade" data-fade="fadeOut" title="Drag to fade out" style={{ top: top + 1, left: Math.max(w / 2 + 9, Math.min(w - 9, w - clip.fadeOut * p.ppf)) }} />
        </>
      )}
      {p.grade && p.grade !== 'ok' && w >= 18 && <span className={`tl-badge ${p.grade}`} title={p.reasons}>{GRADE_MARK[p.grade]}</span>}
      {p.selected && clip.kind !== 'gap' && !bare && (
        <KeyLayer clip={clip} ppf={p.ppf} from={p.from} span={p.span} filmBottom={filmH > 0 ? top + filmH : 0}
          waveTop={top + filmH} waveH={waveH} pickedAt={p.pickedAt} pickedVolume={p.pickedVolume} />
      )}
      {!bare && <><i className="tl-grip start" /><i className="tl-grip end" /></>}
    </div>
  )
})

/** Paints again when a picture or waveform that was asked for has come. */
function useRedraw() {
  const [version, setVersion] = useState(0)
  const alive = useRef(true)
  const queued = useRef(0)
  const redraw = useCallback(() => {
    queued.current ||= requestAnimationFrame(() => { queued.current = 0; if (alive.current) setVersion(v => v + 1) })
  }, [])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; cancelAnimationFrame(queued.current); queued.current = 0 }
  }, [])
  return { version, redraw }
}

/** A clean canvas. Setting a canvas's size makes a new picture in memory, so that only happens when the size changes. */
function clean(canvas: HTMLCanvasElement, width: number, height: number) {
  const g = canvas.getContext('2d', { willReadFrequently: true })!
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height }
  else g.clearRect(0, 0, width, height)
  return g
}

interface StripProps { asset: Asset; clip: Clip; top: number; fps: Rational; ppf: number; from: number; span: number; filmH: number; waveH: number }

interface FilmProps { clip: Clip; compounds: Project['compounds']; assets: Project['assets']; project: Project; top: number; ppf: number; from: number; span: number; filmH: number }

const CompoundFilm = memo(function CompoundFilm({ clip, project, top, ppf, from, span, filmH }: FilmProps) {
  const film = useRef<HTMLCanvasElement>(null)
  const { version, redraw } = useRedraw()
  useLayoutEffect(() => {
    const dpr = window.devicePixelRatio || 1
    paintCompound(clean(film.current!, Math.round(span * dpr), Math.round(filmH * dpr)), { clip, ppf, from, span, left: -from, top: 0, height: filmH, dpr, ready: redraw }, project)
  }, [clip, project.compounds, project.assets, project.settings, ppf, from, span, filmH, version, redraw])
  return <canvas ref={film} className="tl-film" style={{ left: from, top, width: span, height: filmH }} />
}, (a, b) => (Object.keys(a) as (keyof FilmProps)[]).every(k => k === 'project' ? a.project.settings === b.project.settings : a[k] === b[k]))

/**
 * Filmstrip and waveform, painted at the screen's own resolution, only where the clip can be seen. Both on one canvas:
 * every canvas is a layer that the browser puts together again for each frame.
 */
const Strips = memo(function Strips({ asset, clip, top, fps, ppf, from, span, filmH, waveH }: StripProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { version, redraw } = useRedraw()
  useLayoutEffect(() => {
    const dpr = window.devicePixelRatio || 1
    const g = clean(canvas.current!, Math.round(span * dpr), Math.round(filmH * dpr) + Math.round(waveH * dpr))
    const strip = { clip, ppf, from, span, left: -from, dpr, ready: redraw }
    if (filmH > 0) paintFilm(g, { ...strip, top: 0, height: filmH }, asset, fps)
    if (waveH > 0) paintWave(g, { ...strip, top: filmH, height: waveH }, asset, fps)
    // What of the clip shows here. Its name or its fades do not.
  }, [asset, clip.start, clip.retime, clip.volumeDb, fps, ppf, from, span, filmH, waveH, version, redraw])
  return <canvas ref={canvas} className={filmH > 0 ? 'tl-film' : 'tl-wave'} style={{ left: from, top, width: span, height: filmH + waveH }} />
}, (a, b) => (Object.keys(a) as (keyof StripProps)[]).every(k => k === 'clip'
  ? a.clip.start === b.clip.start && a.clip.retime === b.clip.retime && a.clip.volumeDb === b.clip.volumeDb : a[k] === b[k]))
