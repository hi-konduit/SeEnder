/**
 * The film as plain JSON for the native render (src-tauri/src/export.rs). Pure. What is seen comes from layersAt()
 * and what is heard from soundsOf(), so the file cannot disagree with the viewer about who is on screen, how
 * strongly, or how loud.
 */
import type { ExportOptions } from '../core/contracts'
import { coefficients, type Biquad } from '../core/eq'
import { projectDuration } from '../core/ops'
import { fpsOf, toSeconds } from '../core/time'
import type { Id, Project } from '../core/types'
import { layersAt, type Layer } from '../media/layers'
import { soundsOf, type Sound } from '../media/sound'

export const RATE = 48000

export interface PlanLayer {
  kind: 'video' | 'image' | 'title'
  /** Index into `files`, or into `titles` for a title. */
  input: number
  /** Seconds of the source at the segment's first frame. Below 0 and past `limit` the end frame is held. */
  seconds: number
  limit: number
  /** Opacity with fades and dissolve share: one number, or one per frame of the segment. */
  alpha: number[]
  /** Two or more layers with the same group are added together before they go over what is below. */
  group?: string
  /** Centre in pixels of the box, then the clip's own scale and turn (degrees, clockwise). */
  x: number
  y: number
  scale: number
  rotation: number
}
export interface PlanSegment { frames: number; layers: PlanLayer[] }
export interface PlanSound {
  file: number
  from: number
  to: number
  source: number
  level: number
  fadeIn: [number, number]
  fadeOut: [number, number]
  crossIn: [number, number]
  crossOut: [number, number]
  /** Volume keyframes, speed, and envelopes on top: as in Sound (src/media/sound.ts). */
  keys?: Sound['keys']
  rate?: number
  keepPitch?: boolean
  outer?: Sound['outer']
  /** EQ sections for RATE, run one after another. */
  eq?: Biquad[]
}
export interface RenderPlan {
  format: 'mp4' | 'webm'
  width: number
  height: number
  /** The project's frame fitted inside the output. Black around it. */
  box: { width: number; height: number; x: number; y: number }
  fps: { num: number; den: number }
  frames: number
  videoBitrate: number
  audioBitrate: number
  files: { assetId: Id; path: string; name: string }[]
  /** Title clips, to be drawn as pictures of the box's size. */
  titles: Id[]
  segments: PlanSegment[]
  sounds: PlanSound[]
}

const round = (n: number) => Math.round(n * 1e6) / 1e6

export function renderPlan(p: Project, o: ExportOptions): RenderPlan {
  const frames = projectDuration(p)
  if (!frames) throw new Error('There is nothing on the timeline to export.')
  if (Math.abs(fpsOf(o.fps) - fpsOf(p.settings.fps)) > 1e-6) throw new Error('The export uses the project frame rate.')
  // H.264 needs even sides.
  const width = o.width - (o.width % 2), height = o.height - (o.height % 2)
  const { width: W, height: H, fps } = p.settings
  const fit = Math.min(width / W, height / H)
  const boxW = Math.min(width, Math.round(W * fit)), boxH = Math.min(height, Math.round(H * fit))

  const files: RenderPlan['files'] = []
  const missing = new Set<string>()
  const fileOf = (assetId: Id | undefined, clipName: string) => {
    const asset = assetId ? p.assets[assetId] : undefined
    if (!asset?.path) {
      missing.add(asset?.name ?? clipName)
      return -1
    }
    let i = files.findIndex(f => f.assetId === asset.id)
    if (i < 0) i = files.push({ assetId: asset.id, path: asset.path, name: asset.name }) - 1
    return i
  }

  const titles: Id[] = []
  const planLayer = (l: Layer): PlanLayer => {
    let input: number
    if (l.kind === 'title') {
      input = titles.indexOf(l.clip.id)
      if (input < 0) input = titles.push(l.clip.id) - 1
    } else input = fileOf(l.assetId, l.clip.name)
    const asset = l.assetId ? p.assets[l.assetId] : undefined
    const t = l.transform
    // A title's picture already has its place, size and turn in it.
    const title = l.kind === 'title'
    return {
      kind: l.kind, input,
      seconds: l.kind === 'video' ? toSeconds(l.sourceFrame, fps) : 0,
      limit: l.kind === 'video' ? Math.max(0, (asset?.seconds ?? 0) - 0.001) : 0,
      alpha: [],
      group: l.group,
      x: title ? boxW / 2 : (W / 2 + t.x * H) * fit,
      y: title ? boxH / 2 : (H / 2 + t.y * H) * fit,
      scale: title ? 1 : t.scale,
      rotation: title ? 0 : t.rotation,
    }
  }

  // A segment is a run of frames with the same things on screen.
  const segments: PlanSegment[] = []
  let same = ''
  for (let frame = 0; frame < frames; frame++) {
    const layers = layersAt(p, frame)
    const now = JSON.stringify(layers.map(l => [l.clip.id, l.group]))
    if (!segments.length || now !== same) segments.push({ frames: 0, layers: layers.map(planLayer) })
    same = now
    const segment = segments[segments.length - 1]
    segment.frames++
    layers.forEach((l, i) => segment.layers[i].alpha.push(round(l.opacity * l.weight)))
  }
  for (const segment of segments) {
    // What cannot be seen is not decoded.
    segment.layers = segment.layers.filter(l => l.scale > 0 && l.alpha.some(a => a > 0))
    for (const l of segment.layers) if (l.alpha.every(a => a === l.alpha[0])) l.alpha.length = 1
  }

  const sounds = soundsOf(p).filter(s => s.to > s.from)
    .map(({ key: _, assetId, eq, ...s }) => ({ ...s, file: fileOf(assetId, assetId), ...(eq && { eq: eq.flatMap(e => coefficients(e, RATE)) }) }))

  if (missing.size) throw new Error(missingMessage([...missing]))
  return {
    format: o.format, width, height,
    box: { width: boxW, height: boxH, x: Math.floor((width - boxW) / 2), y: Math.floor((height - boxH) / 2) },
    fps, frames,
    videoBitrate: o.videoBitrate, audioBitrate: o.audioBitrate,
    files, titles, segments, sounds,
  }
}

export const missingMessage = (names: string[]) =>
  `Cannot export: ${names.length === 1 ? 'this file is' : 'these files are'} missing: ${names.join(', ')}. Put ${names.length === 1 ? 'it' : 'them'} back, or delete the clips that use ${names.length === 1 ? 'it' : 'them'}.`
