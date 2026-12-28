/** Paints filmstrips and waveforms: into a clip's own canvas at rest, and straight onto the moving timeline. */
import { sourceFrame, sourceTime } from '../core/retime'
import { fpsOf } from '../core/time'
import type { Asset, Clip, Project } from '../core/types'
import { layersAt, mainPicture } from '../media/layers'
import { peaksFor, thumbnailFor } from './media'

/** One strip. `left` and `top`: where the clip's left edge and the strip's top stand on the canvas. All in pixels of the page. */
export interface Strip {
  clip: Clip
  ppf: number
  /** The painted part: pixels from the clip's left edge, and how wide. */
  from: number
  span: number
  left: number
  top: number
  height: number
  dpr: number
  /** Called when a picture or waveform that was missing has come. Null: ask for nothing new, a neighbour stands in. */
  ready: (() => void) | null
}

type G = CanvasRenderingContext2D

const secondsIn = (asset: Asset, frame: number, rate: number) =>
  asset.kind === 'image' ? 0 : Math.max(0, Math.min(frame / rate, asset.seconds - 1 / rate))

export function paintFilm(g: G, s: Strip, asset: Asset, fps: Project['settings']['fps']) {
  const { clip, ppf, dpr } = s, rate = fpsOf(fps)
  const tile = s.height * (asset.width && asset.height ? asset.width / asset.height : 16 / 9)
  const y = Math.round(s.top * dpr), h = Math.round(s.height * dpr)
  for (let k = Math.floor(s.from / tile); k * tile < s.from + s.span; k++) {
    const bitmap = thumbnailFor(asset, secondsIn(asset, sourceFrame(clip, (k * tile) / ppf), rate), h, s.ready)
    if (bitmap) g.drawImage(bitmap, Math.round((s.left + k * tile) * dpr), y, Math.ceil(tile * dpr), h)
  }
}

/** The filmstrip of a compound clip: what is on top inside it, in tiles of the film's own shape. */
export function paintCompound(g: G, s: Strip, project: Project) {
  const { clip, ppf, dpr } = s, rate = fpsOf(project.settings.fps)
  const tile = s.height * (project.settings.width / project.settings.height)
  const y = Math.round(s.top * dpr), h = Math.round(s.height * dpr)
  const inside = { ...project, storyline: project.compounds?.[clip.compoundId!]?.storyline ?? [] }
  for (let k = Math.floor(s.from / tile); k * tile < s.from + s.span; k++) {
    const found = mainPicture(layersAt(inside, Math.floor(sourceFrame(clip, (k * tile) / ppf)), new Set([clip.compoundId!])))
    const asset = found && project.assets[found.assetId]
    const bitmap = asset && thumbnailFor(asset, secondsIn(asset, found.sourceFrame, rate), h, s.ready)
    if (!bitmap) continue
    const w = Math.ceil(tile * dpr), is = bitmap.width / bitmap.height
    // Fills the tile; what sticks out is cut off, evenly on both sides.
    const part = Math.min(1, w / h / is), tall = Math.min(1, is / (w / h))
    g.drawImage(bitmap, (bitmap.width * (1 - part)) / 2, (bitmap.height * (1 - tall)) / 2, bitmap.width * part, bitmap.height * tall, Math.round((s.left + k * tile) * dpr), y, w, h)
  }
}

export function paintWave(g: G, s: Strip, asset: Asset, fps: Project['settings']['fps']) {
  const data = peaksFor(asset, s.ready)
  // No data yet: the clip stays plain.
  if (!data) return
  const { clip, dpr, ppf } = s, rate = fpsOf(fps)
  const x0 = Math.round((s.left + s.from) * dpr), width = Math.round(s.span * dpr), y = Math.round(s.top * dpr), h = Math.round(s.height * dpr)
  g.fillStyle = 'rgba(0, 0, 0, 0.2)'
  g.fillRect(x0, y, width, h)
  const gain = 10 ** (clip.volumeDb / 20)
  const bucketsAt = (x: number) => (sourceTime(clip.retime, clip.start + (s.from + x / dpr) / ppf) / rate) * data.perSecond
  g.fillStyle = asset.kind === 'audio' ? 'rgba(141, 224, 180, 0.85)' : 'rgba(168, 199, 250, 0.8)'
  // One shape for the whole wave: thousands of single bars take many times longer.
  g.beginPath()
  let here = bucketsAt(0)
  for (let x = 0; x < width; x++) {
    const there = bucketsAt(x + 1), a0 = here
    here = there
    // A held frame has no sound to draw.
    if (clip.retime && Math.abs(there - a0) < 1e-9) continue
    // Backwards, the file runs the other way under the pixel.
    const a = Math.floor(Math.min(a0, there)), b = Math.max(a + 1, Math.floor(Math.max(a0, there)))
    let peak = 0
    for (let i = Math.max(0, a); i < b && i < data.data.length; i++) if (data.data[i] > peak) peak = data.data[i]
    const tall = Math.min(1, peak * gain) * h
    if (tall > 0) g.rect(x0 + x, y + h - tall, 1, tall)
  }
  g.fill()
}
