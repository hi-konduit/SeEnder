/** Pure helpers for the browser, the titles and the file matching. No React, no store. */
import { assetFrames, createProject } from '../core/ops'
import { fpsOf, toFrames } from '../core/time'
import type { Asset, AssetKind, Id, Project, Rational, StoryItem, TitleStyle } from '../core/types'
import { clampTo } from './numbers'

/** What a dragged asset carries in dataTransfer. The value is the asset id. */
export const ASSET_DRAG_TYPE = 'application/x-seender-asset'

export type KindFilter = 'all' | AssetKind

export function filterAssets(assets: Asset[], query: string, kind: KindFilter): Asset[] {
  const q = query.trim().toLowerCase()
  return assets.filter(a => (kind === 'all' || a.kind === kind) && (!q || a.name.toLowerCase().includes(q)))
}

/** In and out points of one asset, in project frames of its source. Undefined means the end or the start. */
export interface Marks { in?: number; out?: number }

/** Setting an in point after the out point drops the out point, and the other way round. */
export function markIn(m: Marks | undefined, frame: number): Marks {
  const out = m?.out
  return { in: frame, out: out !== undefined && out > frame ? out : undefined }
}
export function markOut(m: Marks | undefined, frame: number): Marks {
  const inPoint = m?.in
  return { in: inPoint !== undefined && inPoint < frame ? inPoint : undefined, out: frame }
}

/** The part of the source to use: where it starts and how long it is. No duration means the whole source. */
export function markedSpan(asset: Asset, fps: Rational, m?: Marks): { start: number; duration?: number } {
  const total = assetFrames(asset, fps)
  if (total === Infinity || !m || (m.in === undefined && m.out === undefined)) return { start: 0 }
  const inFrame = clampTo(m.in ?? 0, 0, total - 1)
  const outFrame = clampTo(m.out ?? total, inFrame + 1, total)
  if (inFrame === 0 && outFrame === total) return { start: 0 }
  return { start: inFrame, duration: outFrame - inFrame }
}

/** Where the pointer is across a thumbnail, 0 at the left edge and 1 at the right. */
export const skimFraction = (x: number, width: number) => (width > 0 ? clampTo(x / width, 0, 1) : 0)

/** A time in seconds of the source, as a frame of the project, kept inside the source. */
export function skimFrame(seconds: number, fps: Rational, asset: Asset): number {
  return clampTo(toFrames(seconds, fps), 0, assetFrames(asset, fps))
}

// ---------------------------------------------------------------- matching files to a Final Cut file

export interface Wanted { assetId: Id; src: string }

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path
const stem = (name: string) => name.replace(/\.[^.]+$/, '').toLowerCase()

/**
 * Match each wanted file to a picked file by name. Exact name first (ignoring case), then the same name without
 * the extension. Each picked file is used once.
 */
export function matchByName<F extends { name: string }>(wanted: Wanted[], files: F[]): { found: { assetId: Id; file: F }[]; missing: Wanted[] } {
  const used = new Set<F>()
  const found: { assetId: Id; file: F }[] = []
  const missing: Wanted[] = []
  for (const w of wanted) {
    const want = fileName(w.src).toLowerCase()
    const free = files.filter(f => !used.has(f))
    const file = free.find(f => f.name.toLowerCase() === want) ?? free.find(f => stem(f.name) === stem(want))
    if (file) { used.add(file); found.push({ assetId: w.assetId, file }) } else missing.push(w)
  }
  return { found, missing }
}

/** Point the project at the picked files. Each `asset` replaces the project asset with the same `assetId`, and clips follow it. */
export function adoptMedia(p: Project, found: { assetId: Id; asset: Asset }[]): Project {
  const map = new Map(found.map(f => [f.assetId, f.asset]))
  const assets: Record<Id, Asset> = {}
  for (const a of Object.values(p.assets)) {
    const repl = map.get(a.id)
    if (repl) assets[repl.id] = repl
    else assets[a.id] = a
  }
  const remap = <T extends { assetId?: Id }>(c: T): T => {
    const repl = c.assetId ? map.get(c.assetId) : undefined
    return repl ? { ...c, assetId: repl.id } : c
  }
  for (const f of found) assets[f.asset.id] = f.asset
  const follow = (items: StoryItem[]) => items.map(i => ({ ...remap(i), connected: i.connected.map(remap) }))
  const compounds = p.compounds && Object.fromEntries(Object.entries(p.compounds).map(([id, c]) => [id, { ...c, storyline: follow(c.storyline) }]))
  return { ...p, assets, storyline: follow(p.storyline), ...(compounds && { compounds }) }
}

// ---------------------------------------------------------------- titles and project choices

export interface TitlePreset {
  id: string
  label: string
  text: string
  /** Vertical offset of the title, as a fraction of the frame height, y down. */
  y?: number
  /** The style for a frame `height` pixels tall. */
  style: (height: number) => Partial<TitleStyle>
}

const px = Math.round
export const TITLE_PRESETS: TitlePreset[] = [
  { id: 'centre', label: 'Centred title', text: 'Title', style: h => ({ font: 'Helvetica Neue', size: px(h / 12), bold: true, color: '#ffffff', align: 'center' }) },
  { id: 'lower', label: 'Lower third', text: 'Name', y: 0.36, style: h => ({ font: 'Helvetica Neue', size: px(h / 20), bold: true, color: '#ffffff', align: 'left' }) },
  { id: 'subtitle', label: 'Subtitle', text: 'Subtitle', y: 0.4, style: h => ({ font: 'Georgia', size: px(h / 24), bold: false, color: '#f5f5f5', align: 'center' }) },
  { id: 'yellow', label: 'Yellow caption', text: 'Caption', y: 0.3, style: h => ({ font: 'Helvetica Neue', size: px(h / 16), bold: true, color: '#ffd426', align: 'center' }) },
]

export const TITLE_FONTS = ['Helvetica Neue', 'Arial', 'Georgia', 'Times New Roman', 'Menlo', 'Impact']

export const SIZE_PRESETS = [
  { width: 1920, height: 1080, label: '1920 × 1080 (HD)' },
  { width: 1080, height: 1920, label: '1080 × 1920 (Vertical)' },
  { width: 3840, height: 2160, label: '3840 × 2160 (4K)' },
]

export const FRAME_RATES: { label: string; fps: Rational }[] = [
  { label: '23.976', fps: { num: 24000, den: 1001 } },
  { label: '24', fps: { num: 24, den: 1 } },
  { label: '25', fps: { num: 25, den: 1 } },
  { label: '29.97', fps: { num: 30000, den: 1001 } },
  { label: '30', fps: { num: 30, den: 1 } },
  { label: '50', fps: { num: 50, den: 1 } },
  { label: '59.94', fps: { num: 60000, den: 1001 } },
  { label: '60', fps: { num: 60, den: 1 } },
]

/** 29.97, 30, 23.976: at most three decimals, no trailing zeros. */
export const fpsLabel = (r: Rational) => String(Math.round(fpsOf(r) * 1000) / 1000)

export const sameRate = (a: Rational, b: Rational) => a.num * b.den === b.num * a.den

/** Like Final Cut, an untouched project takes its frame size and rate from the first video put in it. */
export function matchFirstVideo(p: Project, added: Asset[]): Project {
  const { width, height, fps } = p.settings
  const fresh = createProject().settings
  if (p.storyline.length || Object.values(p.assets).some(a => a.hasVideo) ||
    width !== fresh.width || height !== fresh.height || !sameRate(fps, fresh.fps)) return p
  const video = added.find(a => a.kind === 'video' && a.width && a.height)
  if (!video) return p
  const even = (n: number) => Math.max(2, 2 * Math.round(n / 2))
  const rate = video.fps && [...FRAME_RATES]
    .sort((a, b) => Math.abs(fpsOf(a.fps) - fpsOf(video.fps!)) - Math.abs(fpsOf(b.fps) - fpsOf(video.fps!)))
    .find(r => Math.abs(fpsOf(r.fps) / fpsOf(video.fps!) - 1) < 0.02)
  return { ...p, settings: { ...p.settings, width: even(video.width!), height: even(video.height!), fps: rate ? rate.fps : fps } }
}

export const EXPORT_QUALITY = {
  high: { label: 'High', videoBitrate: 12_000_000, audioBitrate: 256_000 },
  medium: { label: 'Medium', videoBitrate: 6_000_000, audioBitrate: 160_000 },
  low: { label: 'Low', videoBitrate: 3_000_000, audioBitrate: 128_000 },
} as const

/** The project's own size first, then the usual ones, without repeats. */
export function exportSizes(p: Project): { width: number; height: number; label: string }[] {
  const all = [
    { width: p.settings.width, height: p.settings.height, label: `${p.settings.width} × ${p.settings.height} (project)` },
    { width: 1920, height: 1080, label: '1920 × 1080' },
    { width: 1280, height: 720, label: '1280 × 720' },
    { width: 1080, height: 1920, label: '1080 × 1920' },
    { width: 3840, height: 2160, label: '3840 × 2160' },
  ]
  return all.filter((s, i) => all.findIndex(o => o.width === s.width && o.height === s.height) === i)
}

/** `name`, or with the first free number after it: "Untitled", "Untitled 2", ... */
export function uniqueName(name: string, taken: string[]): string {
  if (!taken.includes(name)) return name
  const base = name.replace(/^(Untitled) \d+$/, '$1')
  let n = 2
  while (taken.includes(`${base} ${n}`)) n++
  return `${base} ${n}`
}

/** A file name the user can keep: no slashes or characters that Windows and macOS refuse. */
export const safeFileName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Untitled'

/** Human size, e.g. 512 KB, 3.4 MB. */
export function sizeText(bytes: number): string {
  if (bytes < 1e6) return `${Math.max(1, Math.round(bytes / 1e3))} KB`
  if (bytes < 1e9) return `${(bytes / 1e6).toFixed(1)} MB`
  return `${(bytes / 1e9).toFixed(2)} GB`
}

/** True while the user types in a field, so single-letter keys must leave the event alone. */
const TEXT_INPUTS = new Set(['', 'text', 'search', 'number', 'email', 'url', 'password', 'tel'])
export function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false
  if (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return true
  return t.tagName === 'INPUT' && TEXT_INPUTS.has((t as HTMLInputElement).type)
}
