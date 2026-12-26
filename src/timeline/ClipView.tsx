import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GRADE_MARK, type Grade } from '../core/contracts'
import { fpsOf } from '../core/time'
import type { Asset, Clip, Rational } from '../core/types'
import { peaksFor, thumbnailFor } from './media'

const NAME_H = 14

export interface ClipViewProps {
  clip: Clip
  asset?: Asset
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
  limit: 'start' | 'end' | null
  grade?: Grade
  reasons?: string
}

export const ClipView = memo(function ClipView(p: ClipViewProps) {
  const { clip, asset, w, h } = p
  const picture = !!asset?.hasVideo && clip.use !== 'audio'
  const sound = !!asset?.hasAudio && clip.use !== 'video'
  const kind = clip.kind === 'gap' ? 'gap' : clip.kind === 'title' ? 'title' : picture || (!sound && asset?.hasVideo) ? 'video' : 'audio'
  const inner = h - NAME_H - 2
  const waveH = !sound ? 0 : picture ? Math.round(inner * 0.34) : inner
  const filmH = picture ? inner - waveH : 0
  const cls = ['tl-clip', `tl-${kind}`, p.selected && 'sel', p.dragged && 'dragged', !clip.enabled && 'off',
    p.edge && `edge-${p.edge}`, p.limit && `limit-${p.limit}`, w < 14 && 'narrow'].filter(Boolean).join(' ')
  return (
    <div className={cls} data-id={clip.id} style={{ transform: `translate(${p.x}px, ${p.y}px)`, width: w, height: h }}>
      <div className="tl-name" title={clip.name}>{clip.name}</div>
      {asset && p.span >= 1 && (filmH > 0 || waveH > 0) && (
        <Strips asset={asset} start={clip.start} volumeDb={clip.volumeDb} fps={p.fps} ppf={p.ppf} from={p.from} span={p.span} filmH={filmH} waveH={waveH} />
      )}
      {clip.kind !== 'gap' && w >= 30 && (
        <>
          {(clip.fadeIn > 0 || clip.fadeOut > 0) && (
            <svg className="tl-fades" style={{ top: NAME_H }} width={w} height={inner + 2} aria-hidden>
              {clip.fadeIn > 0 && <path d={`M0 0H${clip.fadeIn * p.ppf}L0 ${inner + 2}z`} />}
              {clip.fadeOut > 0 && <path d={`M${w} 0H${w - clip.fadeOut * p.ppf}L${w} ${inner + 2}z`} />}
            </svg>
          )}
          <i className="tl-fade" data-fade="fadeIn" title="Drag to fade in" style={{ left: Math.min(w / 2 - 9, Math.max(9, clip.fadeIn * p.ppf)) }} />
          <i className="tl-fade" data-fade="fadeOut" title="Drag to fade out" style={{ left: Math.max(w / 2 + 9, Math.min(w - 9, w - clip.fadeOut * p.ppf)) }} />
        </>
      )}
      {p.grade && p.grade !== 'ok' && w >= 18 && <span className={`tl-badge ${p.grade}`} title={p.reasons}>{GRADE_MARK[p.grade]}</span>}
      <i className="tl-grip start" />
      <i className="tl-grip end" />
    </div>
  )
})

interface StripProps { asset: Asset; start: number; volumeDb: number; fps: Rational; ppf: number; from: number; span: number; filmH: number; waveH: number }

/** Filmstrip and waveform, painted on canvas at the screen's own resolution, only where the clip can be seen. */
const Strips = memo(function Strips({ asset, start, volumeDb, fps, ppf, from, span, filmH, waveH }: StripProps) {
  const film = useRef<HTMLCanvasElement>(null)
  const wave = useRef<HTMLCanvasElement>(null)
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
  // Data that is not there yet is asked for again a few times; after that the next edit, zoom or scroll asks.
  useEffect(() => {
    if (version > 5) return
    const t = setTimeout(() => setVersion(v => v + 1), 2500)
    return () => clearTimeout(t)
  }, [version])

  useLayoutEffect(() => {
    const rate = fpsOf(fps)
    const dpr = window.devicePixelRatio || 1
    const prepare = (canvas: HTMLCanvasElement, height: number) => {
      canvas.width = Math.round(span * dpr)
      canvas.height = Math.round(height * dpr)
      return canvas.getContext('2d')!
    }
    if (film.current && filmH > 0) {
      const g = prepare(film.current, filmH)
      const tile = filmH * (asset.width && asset.height ? asset.width / asset.height : 16 / 9)
      for (let k = Math.floor(from / tile); k * tile < from + span; k++) {
        const seconds = asset.kind === 'image' ? 0 : Math.min((start + (k * tile) / ppf) / rate, Math.max(0, asset.seconds - 1 / rate))
        const bitmap = thumbnailFor(asset, seconds, Math.round(filmH * dpr), redraw)
        if (bitmap) g.drawImage(bitmap, Math.round((k * tile - from) * dpr), 0, Math.ceil(tile * dpr), film.current.height)
      }
    }
    if (wave.current && waveH > 0) {
      const g = prepare(wave.current, waveH)
      const data = peaksFor(asset, redraw)
      // No data yet: the clip stays plain.
      if (!data) return
      const { width, height } = wave.current
      g.fillStyle = 'rgba(0, 0, 0, 0.18)'
      g.fillRect(0, 0, width, height)
      const gain = 10 ** (volumeDb / 20)
      const bucketsAt = (x: number) => ((start + (from + x / dpr) / ppf) / rate) * data.perSecond
      g.fillStyle = 'rgba(222, 240, 255, 0.78)'
      for (let x = 0; x < width; x++) {
        const a = Math.floor(bucketsAt(x))
        const b = Math.max(a + 1, Math.floor(bucketsAt(x + 1)))
        let peak = 0
        for (let i = Math.max(0, a); i < b && i < data.data.length; i++) if (data.data[i] > peak) peak = data.data[i]
        const tall = Math.min(1, peak * gain) * height
        if (tall > 0) g.fillRect(x, height - tall, 1, tall)
      }
    }
  }, [asset, start, volumeDb, fps, ppf, from, span, filmH, waveH, version, redraw])

  return (
    <>
      {filmH > 0 && <canvas ref={film} className="tl-film" style={{ left: from, top: NAME_H, width: span, height: filmH }} />}
      {waveH > 0 && <canvas ref={wave} className="tl-wave" style={{ left: from, top: NAME_H + filmH, width: span, height: waveH }} />}
    </>
  )
})
