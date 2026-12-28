/**
 * The clips while the view zooms or scrolls: painted on one canvas, only those in view. Moving hundreds of page elements makes
 * the browser sort and paint all of them again; one picture costs the same however long the film is, and its letters keep
 * their shape. It must look exactly like ClipView with timeline.css: a change there belongs here too.
 */
import { valueAt } from '../core/animate'
import { GRADE_MARK, type ClipGrade } from '../core/contracts'
import { speedParts } from '../core/retime'
import type { Clip, Id, PlacedClip, Project } from '../core/types'
import { dbHeight, keyFrames, speedKind, speedLabel, VIDEO_PROPS } from '../ui/controls'
import type { KeyPick } from '../ui/controlState'
import { STORY_H, laneHeight, laneTop, xOf, type Layout } from './math'
import { BAR_H, NAME_H, NARROW, shapeOf } from './shape'
import { paintCompound, paintFilm, paintWave } from './strips'

export interface Scene {
  project: Project
  placed: PlacedClip[]
  layout: Layout
  selection: Id[]
  /** Which clips light up at an edge. */
  edges: Map<Id, 'start' | 'end'>
  grades: Map<Id, ClipGrade>
  picked: KeyPick | null
  ppf: number
  left: number
  top: number
  width: number
  height: number
  /** Called when a picture that is missing has come; null while the zoom changes, when every picture asked for is old a moment later. */
  ready: (() => void) | null
}

type G = CanvasRenderingContext2D
const FONT = "'Google Sans Flex', 'Google Sans', 'Noto Sans', system-ui, sans-serif"
const SPEED = { normal: '#5fbf6a', slow: '#f29b38', fast: '#5aa7f5', hold: '#e8574a' }

let colours: Record<string, string> | null = null
function theme() {
  if (colours) return colours
  const css = getComputedStyle(document.documentElement)
  return (colours = Object.fromEntries(['bg', 'clip-video', 'clip-audio', 'clip-title', 'clip-gap', 'on-video', 'on-audio', 'on-title', 'dim', 'select', 'accent', 'brilliant', 'good', 'slow', 'blunder']
    .map(n => [n, css.getPropertyValue(`--${n}`).trim()])))
}

/** How wide the first 1, 2, 3… letters of a text are. Measuring is slow, and a zoom asks for the same names all the time. */
const widths = new Map<string, number[]>()
/** The letters have arrived: measure again. */
export const forgetText = () => { widths.clear(); bases.clear(); colours = null }

function fitted(g: G, text: string, room: number): string {
  let w = widths.get(text)
  if (!w) {
    if (widths.size > 2000) widths.clear()
    const signs = [...text]
    widths.set(text, (w = signs.map((_, i) => g.measureText(signs.slice(0, i + 1).join('')).width)))
    w.push(g.measureText('…').width)
  }
  const dots = w.at(-1)!, all = w.length - 1
  if (!all || w[all - 1] <= room) return text
  let n = 0
  while (n < all && w[n] + dots <= room) n++
  // Not even one letter: like the page, show what of it fits.
  return n ? `${[...text].slice(0, n).join('')}…` : [...text][0]
}

const rounded = (g: G, x: number, y: number, w: number, h: number, r: number) => { g.beginPath(); g.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2)) }

/** Text whose line box is `tall` high and begins at `y`, as the page sets it. */
function line(g: G, text: string, x: number, y: number, tall: number) {
  let base = bases.get(font)
  if (!base) { const m = g.measureText('x'); bases.set(font, base = [m.fontBoundingBoxAscent, m.fontBoundingBoxDescent]) }
  g.fillText(text, x, y + Math.round((tall - base[0] - base[1]) / 2 + base[0]))
}
const bases = new Map<string, [number, number]>()
/** Asking a canvas for its letters, or giving it the same ones again, is slow. */
let font = ''
const letters = (g: G, want: string) => { if (font !== want) g.font = font = want }

/** Paints over what sticks out of a clip's round corners. Cutting every clip out with a round mask looks the same and takes many times longer. */
function corners(g: G, x: number, w: number, h: number, under: string) {
  const r = 8
  g.fillStyle = under
  g.beginPath()
  for (const [cx, cy, a] of [[x, 0, 2], [x + w, 0, 3], [x + w, h, 0], [x, h, 1]] as const) {
    g.moveTo(cx, cy)
    g.arc(cx + (a === 0 || a === 3 ? -r : r), cy + (a < 2 ? -r : r), r, (a * Math.PI) / 2, ((a + 1) * Math.PI) / 2)
    g.closePath()
  }
  g.fill()
}

export interface Box { x: number; y: number; w: number; h: number }

/** The box someone drags over the clips, and an edge around each clip it touches, as a chosen clip has. */
export function paintBox(canvas: HTMLCanvasElement, s: Pick<Scene, 'layout' | 'ppf' | 'left' | 'top' | 'width' | 'height'>, box: Box, hit: PlacedClip[]) {
  const dpr = window.devicePixelRatio || 1
  const W = Math.round(s.width * dpr), H = Math.round(s.height * dpr)
  const g = canvas.getContext('2d')!, c = theme()
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H }
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.clearRect(0, 0, W, H)
  g.setTransform(dpr, 0, 0, dpr, -s.left * dpr, -s.top * dpr)
  g.strokeStyle = c.select
  g.lineWidth = 2
  for (const p of hit) {
    const x = Math.round(xOf(p.at, s.ppf)), w = Math.max(1, Math.round(xOf(p.at + p.clip.duration, s.ppf)) - x)
    if (x > s.left + s.width || x + w < s.left) continue
    rounded(g, x + 1, laneTop(s.layout, p.lane) + 1, Math.max(0, w - 2), laneHeight(p.lane) - 2, w < NARROW ? 0 : 7)
    g.stroke()
  }
  rounded(g, box.x + 0.5, box.y + 0.5, Math.max(0, box.w - 1), Math.max(0, box.h - 1), 4)
  g.fillStyle = 'rgb(168 199 250 / 0.12)'
  g.fill()
  g.strokeStyle = c.accent
  g.lineWidth = 1
  g.stroke()
}

export function paintScene(canvas: HTMLCanvasElement, s: Scene) {
  const dpr = window.devicePixelRatio || 1
  const W = Math.round(s.width * dpr), H = Math.round(s.height * dpr)
  // Without see-through parts, letters are drawn as sharply as on the page.
  const g = canvas.getContext('2d', { alpha: false })!
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H }
  const c = theme(), { ppf, layout } = s
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.globalAlpha = 1
  font = ''
  g.fillStyle = c.bg
  g.fillRect(0, 0, s.width, s.height)
  g.translate(0, -s.top)
  g.fillStyle = '#1a1b1c'
  g.fillRect(0, layout.storyTop, s.width, STORY_H)

  const seen = s.placed.filter(p => xOf(p.at + p.clip.duration, ppf) > s.left && xOf(p.at, ppf) < s.left + s.width)
  for (const p of seen) if (p.lane !== 0) {
    const from = p.lane > 0 ? laneTop(layout, p.lane) + laneHeight(p.lane) : layout.storyTop + STORY_H
    const to = p.lane > 0 ? layout.storyTop : laneTop(layout, p.lane)
    g.fillStyle = p.clip.use === 'audio' || p.lane < 0 ? '#4f9f78' : '#5b8fc4'
    g.fillRect(Math.round(xOf(p.at, ppf)) + 1 - s.left, from, 2, Math.max(0, to - from))
  }
  for (const p of seen) {
    const x = Math.round(xOf(p.at, ppf))
    const w = Math.max(1, Math.round(xOf(p.at + p.clip.duration, ppf)) - x)
    const top = laneTop(layout, p.lane)
    g.setTransform(dpr, 0, 0, dpr, 0, (top - s.top) * dpr)
    paintClip(g, s, p.clip, x - s.left, w, laneHeight(p.lane), dpr, c, p.lane === 0 ? '#1a1b1c' : c.bg)
    // Switched off: what is behind the clip shows through all of it. Its parts must not show through each other.
    if (!p.clip.enabled) { g.globalAlpha = 0.6; g.fillStyle = p.lane === 0 ? '#1a1b1c' : c.bg; g.fillRect(x - s.left, 0, w, laneHeight(p.lane)); g.globalAlpha = 1 }
  }
  g.setTransform(dpr, 0, 0, dpr, 0, -s.top * dpr)
  let cut = 0
  for (const item of s.project.storyline) {
    cut += item.duration
    if (!item.transition) continue
    const w = Math.max(16, item.transition.duration * ppf), x = xOf(cut, ppf) - w / 2 - s.left, y = layout.storyTop + 20
    if (x > s.width || x + w < 0) continue
    rounded(g, x + 0.5, y + 0.5, w - 1, 35, 7.5)
    g.fillStyle = 'rgb(150 150 150 / 0.55)'
    g.fill()
    g.strokeStyle = 'rgb(255 255 255 / 0.45)'
    g.lineWidth = 1
    g.stroke()
    g.fillStyle = '#f2f2f2'
    g.save()
    g.translate(x + w / 2 - 7, y + 11)
    g.scale(14 / 16, 14 / 16)
    g.fill(new Path2D(DISSOLVE))
    g.restore()
  }
}
const DISSOLVE = 'M1 2l7 6-7 6zM15 2L8 8l7 6z'
const COMPOUND = 'M1 3.500h7.500V11H1zM3.500 3.500V1H11v7.500H8.500'

/** One clip, with its left edge at `x` and its top at 0. */
function paintClip(g: G, s: Scene, clip: Clip, x: number, w: number, h: number, dpr: number, c: Record<string, string>, under: string) {
  const { project, ppf } = s
  const asset = clip.assetId ? project.assets[clip.assetId] : undefined
  const { kind, bar, named, top, inner, waveH, filmH, compound } = shapeOf(clip, asset, h)
  const narrow = w < NARROW
  const chosen = s.selection.includes(clip.id)
  const mark = () => {
    const edge = s.edges.get(clip.id)
    if (!chosen && !edge) return
    g.strokeStyle = g.fillStyle = c.select
    g.lineWidth = edge ? 1 : 2
    const in_ = g.lineWidth / 2
    rounded(g, x + in_, in_, Math.max(0, w - 2 * in_), h - 2 * in_, narrow ? 0 : 8 - in_)
    g.stroke()
    if (edge) g.fillRect(edge === 'start' ? x : x + w - 5, 0, 5, h)
  }
  const body = kind === 'compound' ? '#434a5c' : c[`clip-${kind}`]
  if (narrow) {
    if (under !== c.bg) { g.fillStyle = c.bg; g.fillRect(x, 0, w, h) }
    if (w > 2) { g.fillStyle = body; g.fillRect(x + 1, 1, w - 2, h - 2) }
    if (bar) speed(g, clip, x, w, ppf)
    return mark()
  }

  g.fillStyle = c.bg
  g.fillRect(x, 0, w, h)
  rounded(g, x + 1, 1, w - 2, h - 2, 7)
  g.fillStyle = body
  g.fill()
  if (bar) speed(g, clip, x, w, ppf)
  const badge = s.grades.get(clip.id)?.grade
  const badged = badge && badge !== 'ok' && w >= 18
  if (named) {
    if (kind === 'compound') { g.fillStyle = 'rgb(255 255 255 / 0.1)'; g.fillRect(x, bar, w, NAME_H) }
    g.fillStyle = kind === 'gap' ? c.dim : kind === 'title' ? c['on-title'] : kind === 'audio' ? c['on-audio'] : c['on-video']
    let at = 8
    if (clip.kind === 'compound') {
      g.save()
      g.translate(x + 8, bar + 2)
      g.scale(10 / 12, 10 / 12)
      g.strokeStyle = g.fillStyle
      g.lineWidth = 1.2
      g.stroke(new Path2D(COMPOUND))
      g.restore()
      at += 14
    }
    const room = w - at - (badged && !bar ? 19 : 8)
    if (room > 0) {
      letters(g, `500 11px ${FONT}`)
      const text = fitted(g, clip.name, room), tight = room < 24
      if (tight) { g.save(); g.beginPath(); g.rect(x, bar, w - (badged && !bar ? 19 : 8), NAME_H); g.clip() }
      line(g, text, x + at, bar, NAME_H)
      if (tight) g.restore()
    }
  }
  // Only what is in view, a tile's width of it more on each side at most.
  const from = Math.max(0, -x), span = Math.min(w, s.width - x) - from
  if (span > 0 && (filmH > 0 || waveH > 0)) {
    // Painted in whole pixels of the screen, as a clip's own canvas is.
    g.save()
    g.beginPath()
    g.rect(x + from, top, span, filmH + waveH)
    g.clip()
    const t = g.getTransform(), y = t.f / dpr
    g.setTransform(1, 0, 0, 1, 0, 0)
    const strip = { clip, ppf, from, span, left: x, dpr, ready: s.ready }
    if (compound) paintCompound(g, { ...strip, top: y + top, height: filmH }, project)
    else if (asset) {
      if (filmH > 0) paintFilm(g, { ...strip, top: y + top, height: filmH }, asset, project.settings.fps)
      if (waveH > 0) paintWave(g, { ...strip, top: y + top + filmH, height: waveH }, asset, project.settings.fps)
    }
    g.restore()
  }
  if (clip.kind !== 'gap' && w >= 30) {
    const deep = inner + 2, fades = clip.fadeIn > 0 || clip.fadeOut > 0
    // Nothing of their outline sticks out above or beside them.
    if (fades) { g.save(); g.beginPath(); g.rect(x, top, w, deep); g.clip() }
    for (const [length, corner, far] of [[clip.fadeIn, x, x + clip.fadeIn * ppf], [clip.fadeOut, x + w, x + w - clip.fadeOut * ppf]] as const) if (length > 0) {
      g.beginPath()
      g.moveTo(corner, top); g.lineTo(far, top); g.lineTo(corner, top + deep)
      g.closePath()
      g.fillStyle = 'rgb(0 0 0 / 0.5)'
      g.fill()
      g.strokeStyle = 'rgb(255 255 255 / 0.65)'
      g.lineWidth = 1
      g.stroke()
    }
    if (fades) g.restore()
  }
  corners(g, x, w, h, under)
  mark()
  // These lie on top of the selection's edge.
  if (chosen && clip.kind !== 'gap' && w >= 30) for (const at of [Math.min(w / 2 - 9, Math.max(9, clip.fadeIn * ppf)), Math.max(w / 2 + 9, Math.min(w - 9, w - clip.fadeOut * ppf))]) {
    g.beginPath()
    g.arc(x + at, top + 5.5, 4.5, 0, 7)
    g.fillStyle = '#0009'
    g.fill()
    g.beginPath()
    g.arc(x + at, top + 5.5, 3.5, 0, 7)
    g.fillStyle = '#e8e8e8'
    g.fill()
  }
  if (badged) {
    const text = GRADE_MARK[badge]
    letters(g, `700 9px ${FONT}`)
    const wide = Math.max(14, g.measureText(text).width + 4), y = bar ? 13 : 1
    rounded(g, x + w - 2 - wide, y, wide, 14, 7)
    g.fillStyle = c[badge]
    g.fill()
    g.fillStyle = '#10100f'
    g.textAlign = 'center'
    line(g, text, x + w - 2 - wide / 2, y, 14)
    g.textAlign = 'left'
  }
  if (chosen && clip.kind !== 'gap') keys(g, s, clip, x, from, span, filmH > 0 ? top + filmH : 0, top + filmH, waveH, c)
}

function speed(g: G, clip: Clip, x: number, w: number, ppf: number) {
  letters(g, `700 9px ${FONT}`)
  g.textAlign = 'center'
  for (const p of speedParts(clip)) {
    const width = (p.to - p.from) * ppf, left = x + p.from * ppf, text = speedLabel(p.rate)
    g.fillStyle = SPEED[speedKind(p.rate)]
    g.fillRect(left, 0, width, BAR_H)
    g.fillStyle = 'rgb(0 0 0 / 0.55)'
    g.fillRect(left + width - 1, 0, 1, BAR_H)
    g.fillStyle = '#10100f'
    if (width > text.length * 6 + 4) line(g, text, left + width / 2, 0, BAR_H)
  }
  g.textAlign = 'left'
  if (w < 16) return
  g.fillStyle = 'rgb(255 255 255 / 0.75)'
  g.fillRect(x + w - 9, 0, 9, BAR_H)
  g.fillStyle = '#0008'
  g.fillRect(x + w - 9, 0, 1, BAR_H)
}

/** The keyframes and the volume line of a chosen clip, as KeyLayer shows them. */
function keys(g: G, s: Scene, clip: Clip, x: number, from: number, span: number, filmBottom: number, waveTop: number, waveH: number, c: Record<string, string>) {
  const { ppf } = s
  const y = (frame: number) => waveTop + 1 + (1 - dbHeight(valueAt(clip, 'volumeDb', frame))) * (waveH - 2)
  const sound = waveH > 0 && clip.keys?.volumeDb ? keyFrames(clip, ['volumeDb']) : []
  if (waveH > 0) {
    const xs = [from + span]
    for (let i = from; i < from + span; i += 4) xs.push(i)
    for (const f of sound) for (const i of [f * ppf - 0.1, f * ppf]) if (i >= from && i <= from + span) xs.push(i)
    g.beginPath()
    for (const i of xs.sort((a, b) => a - b)) g.lineTo(x + i, y(i / ppf))
    g.strokeStyle = '#ffd966'
    g.lineWidth = 1
    g.stroke()
  }
  const diamond = (frame: number, at: number, volume: boolean) => {
    const picked = s.picked?.id === clip.id && s.picked.at === clip.start + frame && s.picked.volume === volume
    g.save()
    // Nine pixels with its border, set four up and four left; the first one is not half outside the clip.
    g.translate(x + frame * ppf + (frame === 0 ? 4.5 : 0.5), at + 0.5)
    g.rotate(Math.PI / 4)
    if (picked) { g.fillStyle = c.select; g.fillRect(-5.5, -5.5, 11, 11) }
    g.fillStyle = '#111'
    g.fillRect(-4.5, -4.5, 9, 9)
    g.fillStyle = picked ? c.select : '#f4f4f4'
    g.fillRect(-3.5, -3.5, 7, 7)
    g.restore()
  }
  if (filmBottom > 0) for (const f of keyFrames(clip, VIDEO_PROPS)) diamond(f, filmBottom - 6, false)
  for (const f of sound) diamond(f, y(f), true)
}
