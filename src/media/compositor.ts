/** Draws a frame of the film. The viewer and the export both use this. */
import type { VideoSample } from 'mediabunny'
import { toSeconds } from '../core/time'
import type { Project, TitleStyle } from '../core/types'
import { layersAt, type Layer } from './layers'
import { VideoReader } from './reader'
import { image, source } from './source'

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
type Picture = VideoSample | ImageBitmap | 'offline' | null
export interface Scene { project: Project; layers: { layer: Layer; picture: Picture }[] }

/** Open decoders kept beyond the ones on screen. */
const SPARE_READERS = 4

export class Compositor {
  private readers = new Map<string, VideoReader>()
  private scratch?: OffscreenCanvas

  /** Decode everything the frame needs. Drawing afterwards is in one step, so a half-made frame is never seen. */
  async prepare(project: Project, frame: number): Promise<Scene> {
    const layers = layersAt(project, frame)
    const used = new Set<string>()
    const pictures = await Promise.all(layers.map(l => this.picture(project, l, used)))
    this.trim(used)
    return { project, layers: layers.map((layer, i) => ({ layer, picture: pictures[i] })) }
  }

  private async picture(project: Project, l: Layer, used: Set<string>): Promise<Picture> {
    if (l.kind === 'title') return null
    const asset = l.assetId ? project.assets[l.assetId] : undefined
    if (!asset) return 'offline'
    if (l.kind === 'image') return (await image(asset)) ?? 'offline'
    const found = await source(asset)
    if (!found?.video) return 'offline'
    const key = `${l.clip.id}/${asset.id}`
    used.add(key)
    const reader = this.readers.get(key) ?? new VideoReader(found.video)
    // Kept in order of last use.
    this.readers.delete(key)
    this.readers.set(key, reader)
    // A dissolve can ask for more than the file has; the first or last frame is held.
    const seconds = Math.max(0, Math.min(toSeconds(l.sourceFrame, project.settings.fps), asset.seconds - 0.001))
    try {
      return await reader.frameAt(found.origin + seconds)
    } catch (e) {
      console.warn(`Could not decode ${asset.name}`, e)
      this.readers.delete(key)
      reader.dispose()
      return 'offline'
    }
  }

  /** Open the decoders of clips that come on within `span` frames, at their first frame, so a cut does not stall. */
  async warm(project: Project, frame: number, span: number) {
    const seen = new Set(layersAt(project, frame).map(l => l.clip.id))
    const soon: Layer[] = []
    for (let f = frame + 1; f <= frame + span; f++)
      for (const l of layersAt(project, f)) {
        if (l.kind !== 'video' || seen.has(l.clip.id)) continue
        seen.add(l.clip.id)
        // A reader that exists is in use or already waiting where it should be.
        if (!this.readers.has(`${l.clip.id}/${l.assetId}`)) soon.push(l)
      }
    await Promise.all(soon.map(l => this.picture(project, l, new Set())))
  }

  private trim(used: Set<string>) {
    let spare = 0
    // Newest first, so the ones used longest ago are closed.
    for (const [key, reader] of [...this.readers].reverse()) {
      if (used.has(key) || spare++ < SPARE_READERS) continue
      this.readers.delete(key)
      reader.dispose()
    }
  }

  /** Draw into a canvas of any size: the project's frame fitted inside it, black around. */
  draw(ctx: Ctx, scene: Scene) {
    const { width, height } = ctx.canvas
    const { settings } = scene.project
    const scale = Math.min(width / settings.width, height / settings.height)
    const place = [scale, 0, 0, scale, (width - settings.width * scale) / 2, (height - settings.height * scale) / 2] as const
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, width, height)
    ctx.save()
    ctx.beginPath()
    ctx.rect(place[4], place[5], settings.width * scale, settings.height * scale)
    ctx.clip()

    for (let i = 0; i < scene.layers.length; i++) {
      const { group } = scene.layers[i].layer
      if (!group) {
        ctx.setTransform(...place)
        drawLayer(ctx, scene, i)
        continue
      }
      // Cross dissolve: A*(1-t) + B*t, added on their own canvas and then laid over what is below.
      if (!this.scratch || this.scratch.width !== width || this.scratch.height !== height) this.scratch = new OffscreenCanvas(width, height)
      const mix = this.scratch.getContext('2d')!
      mix.setTransform(1, 0, 0, 1, 0, 0)
      mix.globalCompositeOperation = 'source-over'
      mix.clearRect(0, 0, width, height)
      mix.globalCompositeOperation = 'lighter'
      while (scene.layers[i]?.layer.group === group) {
        mix.setTransform(...place)
        drawLayer(mix, scene, i++)
      }
      i--
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalAlpha = 1
      ctx.drawImage(this.scratch, 0, 0)
    }
    ctx.restore()
  }

  dispose() {
    for (const r of this.readers.values()) r.dispose()
    this.readers.clear()
  }
}

/** One layer, in the project's own pixels. The native export draws its title pictures with this too. */
export function drawLayer(ctx: Ctx, { project, layers }: Scene, index: number) {
  const { layer: l, picture } = layers[index]
  const { width: W, height: H } = project.settings
  const t = l.transform
  ctx.save()
  ctx.globalAlpha = l.opacity * l.weight
  if (picture === 'offline') {
    ctx.fillStyle = '#a3131f'
    ctx.fillRect(0, 0, W, H)
    drawTitle(ctx, { text: 'Offline media', font: 'Helvetica Neue', size: Math.min(W, H) / 12, bold: true, color: '#ffffff', align: 'center' }, W, H)
  } else {
    ctx.translate(W / 2 + t.x * H, H / 2 + t.y * H)
    ctx.rotate((t.rotation * Math.PI) / 180)
    if (l.kind === 'title') {
      ctx.scale(t.scale, t.scale)
      ctx.translate(-W / 2, -H / 2)
      if (l.clip.title) drawTitle(ctx, l.clip.title, W, H)
    } else if (picture) {
      const video = 'displayWidth' in picture
      const sw = video ? picture.displayWidth : picture.width
      const sh = video ? picture.displayHeight : picture.height
      const fit = Math.min(W / sw, H / sh) * t.scale
      const w = sw * fit, h = sh * fit
      ctx.imageSmoothingQuality = 'high'
      if (video) drawVideo(ctx, picture, w, h)
      else ctx.drawImage(picture, -w / 2, -h / 2, w, h)
    }
  }
  ctx.restore()
}

let flat: OffscreenCanvas | undefined

/** WebKit on Linux puts a video frame down solid, whatever the strength or mixing asked for. A canvas in between mixes right everywhere. */
function drawVideo(ctx: Ctx, picture: VideoSample, w: number, h: number) {
  if (ctx.globalAlpha === 1 && ctx.globalCompositeOperation === 'source-over') return picture.draw(ctx, -w / 2, -h / 2, w, h)
  const { a, b } = ctx.getTransform()
  // No more pixels than will be seen.
  const k = Math.min(1, (w * Math.hypot(a, b)) / picture.displayWidth)
  const fw = Math.max(1, Math.round(picture.displayWidth * k)), fh = Math.max(1, Math.round(picture.displayHeight * k))
  if (!flat || flat.width !== fw || flat.height !== fh) flat = new OffscreenCanvas(fw, fh)
  const between = flat.getContext('2d')!
  between.imageSmoothingQuality = 'high'
  between.clearRect(0, 0, fw, fh)
  picture.draw(between, 0, 0, fw, fh)
  ctx.drawImage(flat, -w / 2, -h / 2, w, h)
}

/** Words wrap inside 90% of the frame's width; the block is centred on the middle of the frame. */
export function wrap(text: string, width: number, measure: (s: string) => number): string[] {
  return text.split('\n').flatMap(paragraph => {
    const lines: string[] = []
    let line = ''
    for (const word of paragraph.split(' ')) {
      const longer = line ? `${line} ${word}` : word
      if (line && measure(longer) > width) { lines.push(line); line = word }
      else line = longer
    }
    return [...lines, line]
  })
}

const fontOf = (style: TitleStyle) =>
  `${style.bold ? 'bold ' : ''}${style.size}px "${style.font.replaceAll('"', '')}", "Helvetica Neue", Helvetica, Arial, sans-serif`

/** Width and height of the words, and how far their middle is from the middle of the frame, before the clip's own move. */
export function titleBox(style: TitleStyle, W: number): { width: number; height: number; x: number } {
  const ctx = new OffscreenCanvas(1, 1).getContext('2d')!
  ctx.font = fontOf(style)
  const measure = (s: string) => ctx.measureText(s).width
  const lines = wrap(style.text, W * 0.9, measure)
  const width = Math.max(style.size, ...lines.map(measure))
  const x = style.align === 'left' ? W * 0.05 + width / 2 - W / 2 : style.align === 'right' ? W * 0.95 - width / 2 - W / 2 : 0
  return { width, height: lines.length * style.size * 1.2, x }
}

function drawTitle(ctx: Ctx, style: TitleStyle, W: number, H: number) {
  ctx.font = fontOf(style)
  ctx.textAlign = style.align
  ctx.textBaseline = 'middle'
  ctx.fillStyle = style.color
  if (style.shadow) {
    // Shadows ignore the canvas's own scale.
    const { a, b } = ctx.getTransform()
    const k = Math.hypot(a, b) * style.size
    ctx.shadowColor = 'rgba(0, 0, 0, 0.7)'
    ctx.shadowBlur = k * 0.16
    ctx.shadowOffsetY = k * 0.04
  }
  const lines = wrap(style.text, W * 0.9, s => ctx.measureText(s).width)
  const x = style.align === 'left' ? W * 0.05 : style.align === 'right' ? W * 0.95 : W / 2
  const step = style.size * 1.2
  lines.forEach((line, i) => ctx.fillText(line, x, H / 2 + (i - (lines.length - 1) / 2) * step))
}
