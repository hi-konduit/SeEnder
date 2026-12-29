/**
 * The film as plain JSON for the native render (src-tauri/src/export.rs). Pure. What is seen comes from layersAt()
 * and what is heard from soundsOf(), so the file cannot disagree with the viewer about who is on screen, how
 * strongly, or how loud.
 */
import { cubeText, isNeutral } from '../core/color'
import type { ExportOptions } from '../core/contracts'
import { coefficients, type Biquad } from '../core/eq'
import { projectDuration } from '../core/ops'
import { fpsOf, toSeconds } from '../core/time'
import type { Clip, Id, Project, Transform } from '../core/types'
import { layersAt, type Layer } from '../media/layers'
import { soundsOf, type Sound } from '../media/sound'

export const RATE = 48000

export interface PlanLayer {
  kind: 'video' | 'image' | 'title' | 'compound'
  /** Index into `files`, or into `titles` for a title. */
  input: number
  /** Seconds of the source at the segment's first frame. Below 0 and past `limit` the end frame is held. */
  seconds: number
  /** Seconds of the source per second of the film: 1 as filmed, below 0 backwards, 0 a held frame. */
  rate: number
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
  /** For a clip with animated place, size or turn: x, y, scale and rotation for every frame of the segment. */
  moves?: [number, number, number, number][]
  /** The largest size the clip ever has, so that its picture is made sharp enough once. */
  zoom: number
  /** Index into `luts`. */
  lut?: number
  /** What is inside a compound, bottom first. */
  inner?: PlanLayer[]
}
/** A title to draw: with its place in the picture, or (null) without, because the plan moves it. `zoom` times the box. */
export interface PlanTitle { clip: Id; transform: Transform | null; zoom: number }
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
  /** The export stops once the file is larger than this. */
  maxBytes?: number
  files: { assetId: Id; path: string; name: string }[]
  titles: PlanTitle[]
  /** .cube files, one for each different colour setting. */
  luts: string[]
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

  const titles: PlanTitle[] = []
  const luts: string[] = []
  const graded = new Map<string, number>()
  const lutOf = (clip: Clip) => {
    if (clip.kind === 'title' || isNeutral(clip.color)) return undefined
    const key = JSON.stringify(clip.color)
    if (!graded.has(key)) graded.set(key, luts.push(cubeText(clip.color!, p.luts, clip.name)) - 1)
    return graded.get(key)
  }
  const animated = (c: Clip) => !!(c.keys?.x || c.keys?.y || c.keys?.scale || c.keys?.rotation)
  const zoomOf = (c: Clip) => Math.min(4, 8192 / Math.max(boxW, boxH), Math.max(...(c.keys?.scale?.map(k => k.value) ?? [c.transform.scale])))
  const moveOf = (t: Transform): [number, number, number, number] =>
    [round((W / 2 + t.x * H) * fit), round((H / 2 + t.y * H) * fit), round(t.scale), round(t.rotation)]

  const planLayer = (l: Layer): PlanLayer => {
    let input = 0
    const moving = animated(l.clip)
    // A title that holds still is drawn with its place, size and turn already in it.
    const baked = l.kind === 'title' && !moving
    if (l.kind === 'title') {
      input = titles.findIndex(t => t.clip === l.clip.id)
      if (input < 0) input = titles.push({ clip: l.clip.id, transform: baked ? l.clip.transform : null, zoom: baked ? 1 : Math.max(1, zoomOf(l.clip)) }) - 1
    } else if (l.kind === 'compound') {
      if (!l.inner) missing.add(l.clip.name)
    } else input = fileOf(l.assetId, l.clip.name)
    const asset = l.assetId ? p.assets[l.assetId] : undefined
    const [x, y, scale, rotation] = baked ? [boxW / 2, boxH / 2, 1, 0] : moveOf(l.transform)
    return {
      kind: l.kind, input,
      seconds: l.kind === 'video' ? toSeconds(l.sourceFrame, fps) : 0,
      rate: 1,
      limit: l.kind === 'video' ? Math.max(0, (asset?.seconds ?? 0) - 0.001) : 0,
      alpha: [],
      group: l.group,
      x, y, scale, rotation,
      ...(moving && { moves: [] }),
      zoom: baked ? 1 : zoomOf(l.clip),
      lut: lutOf(l.clip),
      ...(l.kind === 'compound' && { inner: (l.inner ?? []).map(planLayer) }),
    }
  }

  // Backwards, FFmpeg holds a whole run of frames to turn it round, so the runs are kept short: about 200 MB of them.
  const longestBackwards = (assetId: Id | undefined) => {
    const a = assetId ? p.assets[assetId] : undefined
    return Math.max(4, Math.min(30, Math.floor(200e6 / ((a?.width ?? 1920) * (a?.height ?? 1080) * 3))))
  }
  const shape = (layers: Layer[]): unknown[] => layers.map(l => [l.clip.id, l.group, l.inner && shape(l.inner)])
  /** Whether every clip can go on in this segment: its speed is as it was, and a run backwards is not too long. */
  const goesOn = (planned: PlanLayer[], layers: Layer[], before: Layer[], done: number): boolean => layers.every((l, i) => {
    if (l.inner) return goesOn(planned[i].inner!, l.inner, before[i].inner!, done)
    if (l.kind !== 'video') return true
    const step = l.sourceFrame - before[i].sourceFrame
    if (done > 1) return Math.abs(step - planned[i].rate) < 1e-6 && !(step < 0 && done >= longestBackwards(l.assetId))
    planned[i].rate = round(step)
    return true
  })
  const add = (planned: PlanLayer[], layers: Layer[]) => layers.forEach((l, i) => {
    planned[i].alpha.push(round(l.opacity * l.weight))
    planned[i].moves?.push(moveOf(l.transform))
    if (l.inner) add(planned[i].inner!, l.inner)
  })

  // A segment is a run of frames with the same things on screen at the same speeds.
  const segments: PlanSegment[] = []
  let same = ''
  let before: Layer[] = []
  for (let frame = 0; frame < frames; frame++) {
    const layers = layersAt(p, frame)
    const now = JSON.stringify(shape(layers))
    let segment = segments[segments.length - 1]
    if (!segment || now !== same || !goesOn(segment.layers, layers, before, segment.frames))
      segments.push((segment = { frames: 0, layers: layers.map(planLayer) }))
    same = now
    before = layers
    segment.frames++
    add(segment.layers, layers)
  }
  // What cannot be seen is not decoded.
  const tidy = (layers: PlanLayer[]): PlanLayer[] => layers
    .filter(l => (l.moves ? l.moves.some(m => m[2] > 0) : l.scale > 0) && l.alpha.some(a => a > 0))
    .map(l => {
      if (l.alpha.every(a => a === l.alpha[0])) l.alpha.length = 1
      return l.inner ? { ...l, inner: tidy(l.inner) } : l
    })
  for (const segment of segments) segment.layers = tidy(segment.layers)

  const sounds = soundsOf(p).filter(s => s.to > s.from)
    .map(({ key: _, assetId, eq, ...s }) => ({ ...s, file: fileOf(assetId, assetId), ...(eq && { eq: eq.flatMap(e => coefficients(e, RATE)) }) }))

  if (missing.size) throw new Error(missingMessage([...missing]))
  return {
    format: o.format, width, height,
    box: { width: boxW, height: boxH, x: Math.floor((width - boxW) / 2), y: Math.floor((height - boxH) / 2) },
    fps, frames,
    videoBitrate: o.videoBitrate, audioBitrate: o.audioBitrate, maxBytes: o.maxBytes,
    files, titles, luts, segments, sounds,
  }
}

export const missingMessage = (names: string[]) =>
  `Cannot export: ${names.length === 1 ? 'this file is' : 'these files are'} missing: ${names.join(', ')}. Put ${names.length === 1 ? 'it' : 'them'} back, or delete the clips that use ${names.length === 1 ? 'it' : 'them'}.`
