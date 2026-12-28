import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GRADE_MARK, type Grade } from '../core/contracts'
import { sourceFrame, sourceTime } from '../core/retime'
import { fpsOf } from '../core/time'
import type { Asset, Clip, Project, Rational, Retime } from '../core/types'
import { layersAt, mainPicture } from '../media/layers'
import { KeyLayer, SpeedBar } from './overlays'
import { peaksFor, thumbnailFor } from './media'

const NAME_H = 14
export const BAR_H = 12
/** Narrower than this a clip shows no picture: there is nothing to see, only work. */
const NARROW = 14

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
  /** The same for its picture and waveform, at the zoom those are painted at. */
  paintPpf: number
  paintFrom: number
  paintSpan: number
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
  const compound = clip.kind === 'compound' && clip.use !== 'audio' ? p.project : undefined
  const picture = (!!asset?.hasVideo && clip.use !== 'audio') || !!compound
  const sound = !!asset?.hasAudio && clip.use !== 'video'
  const kind = clip.kind === 'gap' ? 'gap' : clip.kind === 'title' ? 'title' : clip.kind === 'compound' ? 'compound' : picture || (!sound && asset?.hasVideo) ? 'video' : 'audio'
  // A retimed clip carries its speed bar on top. A low lane has no room for both: the bar stands in for the name.
  const bar = clip.retime ? BAR_H : 0
  const named = !bar || h >= 50
  const top = bar + (named ? NAME_H : 0)
  const inner = h - top - 2
  const waveH = !sound ? 0 : picture ? Math.round(inner * 0.34) : inner
  const filmH = picture ? inner - waveH : 0
  const stretch = p.ppf / p.paintPpf
  // While the zoom moves, a strip that was painted wide enough stays as it is.
  const strip = useRef({ ppf: 0, from: 0, span: 0 })
  const s = strip.current
  if (stretch === 1 || s.ppf !== p.paintPpf || p.paintFrom < s.from || p.paintFrom + p.paintSpan > s.from + s.span) strip.current = { ppf: p.paintPpf, from: p.paintFrom, span: p.paintSpan }
  const { from, span } = strip.current
  const narrow = w < NARROW
  // A sliver among hundreds: only its colour. Its edges can still be dragged, they are found by where the pointer is.
  const bare = narrow && p.crowded
  const cls = ['tl-clip', `tl-${kind}`, p.selected && 'sel', p.dragged && 'dragged', !clip.enabled && 'off',
    p.rollStart && 'roll-start', p.rollEnd && 'roll-end', p.slips && 'slips', p.edge && `edge-${p.edge}`, p.limit && `limit-${p.limit}`, narrow && 'narrow'].filter(Boolean).join(' ')
  return (
    <div className={cls} data-id={clip.id} style={{ ...at(p.x, p.y, narrow || p.crowded), width: w, height: h }}>
      {bar > 0 && <SpeedBar clip={clip} w={w} ppf={p.ppf} />}
      {named && !bare && (
        <div className="tl-name" title={clip.name}>
          {clip.kind === 'compound' && <svg viewBox="0 0 12 12" width="10" height="10" aria-label="Compound clip"><path d="M1 3.500h7.500V11H1zM3.500 3.500V1H11v7.500H8.500" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>}
          {clip.name}
        </div>
      )}
      {asset && !narrow && p.paintSpan >= 1 && (filmH > 0 || waveH > 0) && (
        <Strips asset={asset} start={clip.start} retime={clip.retime} top={top} volumeDb={clip.volumeDb} fps={p.fps} ppf={p.paintPpf} from={from} span={span} stretch={stretch} filmH={filmH} waveH={waveH} />
      )}
      {compound && !narrow && p.paintSpan >= 1 && filmH > 0 && (
        <CompoundFilm clip={clip} compounds={compound.compounds} assets={compound.assets} project={compound} top={top} ppf={p.paintPpf} from={from} span={span} stretch={stretch} filmH={filmH} />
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
      {p.selected && clip.kind !== 'gap' && (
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
  const g = canvas.getContext('2d')!
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height }
  else g.clearRect(0, 0, width, height)
  return g
}

interface StripProps { asset: Asset; start: number; retime?: Retime; top: number; volumeDb: number; fps: Rational; ppf: number; from: number; span: number; stretch: number; filmH: number; waveH: number }

interface FilmProps { clip: Clip; compounds: Project['compounds']; assets: Project['assets']; project: Project; top: number; ppf: number; from: number; span: number; stretch: number; filmH: number }

/** The filmstrip of a compound clip: what is on top inside it, in tiles of the film's own shape. */
const CompoundFilm = memo(function CompoundFilm({ clip, project, top, ppf, from, span, stretch, filmH }: FilmProps) {
  const film = useRef<HTMLCanvasElement>(null)
  const { version, redraw } = useRedraw()
  useLayoutEffect(() => {
    const canvas = film.current!
    const dpr = window.devicePixelRatio || 1
    const g = clean(canvas, Math.round(span * dpr), Math.round(filmH * dpr))
    const rate = fpsOf(project.settings.fps)
    const tile = filmH * (project.settings.width / project.settings.height)
    const inside = { ...project, storyline: project.compounds?.[clip.compoundId!]?.storyline ?? [] }
    for (let k = Math.floor(from / tile); k * tile < from + span; k++) {
      const found = mainPicture(layersAt(inside, Math.floor(sourceFrame(clip, (k * tile) / ppf)), new Set([clip.compoundId!])))
      const asset = found && project.assets[found.assetId]
      if (!asset) continue
      const seconds = asset.kind === 'image' ? 0 : Math.max(0, Math.min(found.sourceFrame / rate, asset.seconds - 1 / rate))
      const bitmap = thumbnailFor(asset, seconds, canvas.height, redraw)
      if (!bitmap) continue
      const x = Math.round((k * tile - from) * dpr), w = Math.ceil(tile * dpr)
      // Fills the tile; what sticks out is cut off, evenly on both sides.
      const part = Math.min(1, w / canvas.height / (bitmap.width / bitmap.height))
      const tall = Math.min(1, bitmap.width / bitmap.height / (w / canvas.height))
      g.drawImage(bitmap, (bitmap.width * (1 - part)) / 2, (bitmap.height * (1 - tall)) / 2, bitmap.width * part, bitmap.height * tall, x, 0, w, canvas.height)
    }
  }, [clip, project.compounds, project.assets, project.settings, ppf, from, span, filmH, version, redraw])
  return <canvas ref={film} className="tl-film" style={{ left: from * stretch, top, width: span * stretch, height: filmH }} />
}, (a, b) => (Object.keys(a) as (keyof FilmProps)[]).every(k => k === 'project' ? a.project.settings === b.project.settings : a[k] === b[k]))

/**
 * Filmstrip and waveform, painted at the screen's own resolution, only where the clip can be seen. Both on one canvas:
 * every canvas is a layer that the browser puts together again for each frame.
 */
const Strips = memo(function Strips({ asset, start, retime, top, volumeDb, fps, ppf, from, span, stretch, filmH, waveH }: StripProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { version, redraw } = useRedraw()

  useLayoutEffect(() => {
    const rate = fpsOf(fps)
    const dpr = window.devicePixelRatio || 1
    const width = Math.round(span * dpr), split = Math.round(filmH * dpr), height = Math.round(waveH * dpr)
    const g = clean(canvas.current!, width, split + height)
    if (split > 0) {
      const tile = filmH * (asset.width && asset.height ? asset.width / asset.height : 16 / 9)
      for (let k = Math.floor(from / tile); k * tile < from + span; k++) {
        const source = sourceFrame({ start, retime } as Clip, (k * tile) / ppf)
        const seconds = asset.kind === 'image' ? 0 : Math.max(0, Math.min(source / rate, asset.seconds - 1 / rate))
        const bitmap = thumbnailFor(asset, seconds, split, redraw)
        if (bitmap) g.drawImage(bitmap, Math.round((k * tile - from) * dpr), 0, Math.ceil(tile * dpr), split)
      }
    }
    if (height > 0) {
      const data = peaksFor(asset, redraw)
      // No data yet: the clip stays plain.
      if (!data) return
      g.fillStyle = 'rgba(0, 0, 0, 0.2)'
      g.fillRect(0, split, width, height)
      const gain = 10 ** (volumeDb / 20)
      const bucketsAt = (x: number) => (sourceTime(retime, start + (from + x / dpr) / ppf) / rate) * data.perSecond
      g.fillStyle = asset.kind === 'audio' ? 'rgba(141, 224, 180, 0.85)' : 'rgba(168, 199, 250, 0.8)'
      for (let x = 0; x < width; x++) {
        const here = bucketsAt(x), there = bucketsAt(x + 1)
        // A held frame has no sound to draw.
        if (retime && Math.abs(there - here) < 1e-9) continue
        // Backwards, the file runs the other way under the pixel.
        const a = Math.floor(Math.min(here, there))
        const b = Math.max(a + 1, Math.floor(Math.max(here, there)))
        let peak = 0
        for (let i = Math.max(0, a); i < b && i < data.data.length; i++) if (data.data[i] > peak) peak = data.data[i]
        const tall = Math.min(1, peak * gain) * height
        if (tall > 0) g.fillRect(x, split + height - tall, 1, tall)
      }
    }
  }, [asset, start, retime, volumeDb, fps, ppf, from, span, filmH, waveH, version, redraw])

  return <canvas ref={canvas} className={filmH > 0 ? 'tl-film' : 'tl-wave'} style={{ left: from * stretch, top, width: span * stretch, height: filmH + waveH }} />
})
