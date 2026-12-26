/** Draws a frame of the film. The viewer and the export both use this. */
import type { VideoSample } from 'mediabunny'
import { bake, isNeutral, type Cube } from '../core/color'
import { toSeconds } from '../core/time'
import type { ColorGrade, Lut, Project, TitleStyle } from '../core/types'
import { colorize } from './colorFilter'
import { layersAt, type Layer } from './layers'
import { VideoReader } from './reader'
import { image, source } from './source'

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
/** A compound's picture is the layers inside it. */
type Picture = VideoSample | ImageBitmap | { inner: Drawn[] } | 'offline' | null
interface Drawn { layer: Layer; picture: Picture }
export interface Scene { project: Project; layers: Drawn[] }

/** Open decoders kept beyond the ones on screen. */
const SPARE_READERS = 4

export class Compositor {
  private readers = new Map<string, VideoReader>()

  /** Decode everything the frame needs. Drawing afterwards is in one step, so a half-made frame is never seen. */
  async prepare(project: Project, frame: number): Promise<Scene> {
    const used = new Set<string>()
    const layers = await this.pictures(project, layersAt(project, frame), '', used)
    this.trim(used)
    return { project, layers }
  }

  /** `path` names the compounds the layers are in: two uses of one compound each need their own decoder. */
  private pictures(project: Project, layers: Layer[], path: string, used: Set<string>): Promise<Drawn[]> {
    return Promise.all(layers.map(async layer => ({ layer, picture: await this.picture(project, layer, path, used) })))
  }

  private async picture(project: Project, l: Layer, path: string, used: Set<string>): Promise<Picture> {
    if (l.kind === 'title') return null
    if (l.kind === 'compound') return l.inner ? { inner: await this.pictures(project, l.inner, `${path}${l.clip.id}/`, used) } : 'offline'
    const asset = l.assetId ? project.assets[l.assetId] : undefined
    if (!asset) return 'offline'
    if (l.kind === 'image') return (await image(asset)) ?? 'offline'
    const found = await source(asset)
    if (!found?.video) return 'offline'
    const key = `${path}${l.clip.id}/${asset.id}`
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
    const videos = (layers: Layer[], path = ''): { key: string; layer: Layer; path: string }[] => layers.flatMap(l =>
      l.kind === 'video' ? [{ key: `${path}${l.clip.id}/${l.assetId}`, layer: l, path }] : videos(l.inner ?? [], `${path}${l.clip.id}/`))
    const seen = new Set(videos(layersAt(project, frame)).map(v => v.key))
    const soon: ReturnType<typeof videos> = []
    for (let f = frame + 1; f <= frame + span; f++)
      for (const v of videos(layersAt(project, f))) {
        if (seen.has(v.key)) continue
        seen.add(v.key)
        // A reader that exists is in use or already waiting where it should be.
        if (!this.readers.has(v.key)) soon.push(v)
      }
    await Promise.all(soon.map(v => this.picture(project, v.layer, v.path, new Set())))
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
    drawAll(ctx, scene, place)
    ctx.restore()
  }

  dispose() {
    for (const r of this.readers.values()) r.dispose()
    this.readers.clear()
  }
}

/** Canvases for in-between pictures. Compounds hold compounds, so there can be several in use at once. */
const spare: OffscreenCanvas[] = []
function borrow<T>(width: number, height: number, use: (canvas: OffscreenCanvas, ctx: OffscreenCanvasRenderingContext2D) => T): T {
  const canvas = spare.pop() ?? new OffscreenCanvas(width, height)
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height })
  const ctx = canvas.getContext('2d')!
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.clearRect(0, 0, width, height)
  try {
    return use(canvas, ctx)
  } finally {
    spare.push(canvas)
  }
}

/** Every layer over the ones before it, `place` being the step from the project's pixels to the canvas's. */
function drawAll(ctx: Ctx, scene: Scene, place: readonly [number, number, number, number, number, number]) {
  const { width, height } = ctx.canvas
  for (let i = 0; i < scene.layers.length; i++) {
    const { group } = scene.layers[i].layer
    if (!group) {
      ctx.setTransform(...place)
      drawLayer(ctx, scene, i)
      continue
    }
    // Cross dissolve: A*(1-t) + B*t, added on their own canvas and then laid over what is below.
    borrow(width, height, (canvas, mix) => {
      mix.globalCompositeOperation = 'lighter'
      while (scene.layers[i]?.layer.group === group) {
        mix.setTransform(...place)
        drawLayer(mix, scene, i++)
      }
      i--
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalAlpha = 1
      ctx.drawImage(canvas, 0, 0)
    })
  }
}

/** One layer, in the project's own pixels. The native export draws its title pictures with this too. */
export function drawLayer(ctx: Ctx, { project, layers }: Scene, index: number) {
  const { layer: l, picture } = layers[index]
  const { width: W, height: H } = project.settings
  const t = l.transform
  ctx.save()
  ctx.globalAlpha = Math.max(0, Math.min(1, l.opacity * l.weight))
  if (picture === 'offline') {
    ctx.fillStyle = '#a3131f'
    ctx.fillRect(0, 0, W, H)
    drawTitle(ctx, { text: 'Offline media', font: 'Helvetica Neue', size: Math.min(W, H) / 12, bold: true, color: '#ffffff', align: 'center' }, W, H)
  } else {
    // How many canvas pixels one project pixel is, before the clip's own size.
    const { a, b } = ctx.getTransform()
    const film = Math.hypot(a, b)
    const color = l.kind === 'title' || isNeutral(l.clip.color) ? undefined : cubeFor(l.clip.color!, project.luts)
    ctx.translate(W / 2 + t.x * H, H / 2 + t.y * H)
    ctx.rotate((t.rotation * Math.PI) / 180)
    ctx.imageSmoothingQuality = 'high'
    if (l.kind === 'title') {
      ctx.scale(t.scale, t.scale)
      ctx.translate(-W / 2, -H / 2)
      if (l.clip.title) drawTitle(ctx, l.clip.title, W, H)
    } else if (picture && 'inner' in picture) {
      const w = W * t.scale, h = H * t.scale
      borrow(Math.max(1, Math.round(W * film)), Math.max(1, Math.round(H * film)), (canvas, inside) => {
        drawAll(inside, { project, layers: picture.inner }, [canvas.width / W, 0, 0, canvas.height / H, 0, 0])
        ctx.drawImage(color ? colorize(canvas, color) : canvas, -w / 2, -h / 2, w, h)
      })
    } else if (picture) {
      const video = 'displayWidth' in picture
      const sw = video ? picture.displayWidth : picture.width
      const sh = video ? picture.displayHeight : picture.height
      const fit = Math.min(W / sw, H / sh) * t.scale
      const w = sw * fit, h = sh * fit
      // No more pixels than will be seen.
      const k = Math.min(1, (w * film) / sw)
      const fw = Math.max(1, Math.round(sw * k)), fh = Math.max(1, Math.round(sh * k))
      const put = (on: OffscreenCanvasRenderingContext2D) => {
        on.imageSmoothingQuality = 'high'
        if (video) picture.draw(on, 0, 0, fw, fh)
        else on.drawImage(picture, 0, 0, fw, fh)
      }
      if (color) borrow(fw, fh, (canvas, on) => { put(on); ctx.drawImage(colorize(canvas, color), -w / 2, -h / 2, w, h) })
      // WebKit on Linux puts a video frame down solid, whatever the strength or mixing asked for. A canvas in between mixes right everywhere.
      else if (video && (ctx.globalAlpha !== 1 || ctx.globalCompositeOperation !== 'source-over'))
        borrow(fw, fh, (canvas, on) => { put(on); ctx.drawImage(canvas, -w / 2, -h / 2, w, h) })
      else if (video) picture.draw(ctx, -w / 2, -h / 2, w, h)
      else ctx.drawImage(picture, -w / 2, -h / 2, w, h)
    }
  }
  ctx.restore()
}

/** Cubes already worked out: baking one takes a few milliseconds, too long for every frame. */
const cubes = new Map<string, Cube>()
function cubeFor(color: ColorGrade, luts: Record<string, Lut> | undefined): Cube {
  const key = JSON.stringify(color)
  let cube = cubes.get(key)
  if (!cube) {
    cubes.set(key, (cube = bake(color, luts)))
    if (cubes.size > 8) cubes.delete(cubes.keys().next().value!)
  }
  return cube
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
