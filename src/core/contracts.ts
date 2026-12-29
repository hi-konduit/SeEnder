/** What the modules promise each other. Change a signature here first, never only in one module. */
import type { Asset, Id, Project, Rational } from './types'

/** Loudest sample per bucket, 0..1, `perSecond` buckets a second. */
export interface Peaks { perSecond: number; data: Float32Array }

/** What the retention grader knows about a file, `perSecond` values a second for each row. Only real measurements. */
export interface AssetAnalysis {
  assetId: Id
  perSecond: number
  /** Loudness in dBFS, -90 for silence. Empty when the file has no sound. */
  loudness: Float32Array
  /** Mean change between frames, 0 (still) to 1. Empty when the file has no picture. */
  motion: Float32Array
  /** Mean brightness 0..1. Empty when the file has no picture. */
  brightness: Float32Array
}

export interface ExportOptions {
  format: 'mp4' | 'webm'
  width: number
  height: number
  fps: Rational
  videoBitrate: number
  audioBitrate: number
  /** The file must stay under this. The web export tries again with a smaller picture when it does not. */
  maxBytes?: number
}
export interface ExportResult { blob?: Blob; path?: string; bytes: number; encoder: string; /** The picture's size, when it is not the one asked for. */ shrunk?: { width: number; height: number } }
export type Progress = (fraction: number, note?: string) => void

/** The host the app runs on. The web one is in platform/web.ts, the Linux one in platform/desktop.ts. */
export interface Platform {
  kind: 'web' | 'desktop'
  /** Ask for media files and add them to the project's private storage. Returns [] when cancelled. */
  pickMedia(): Promise<Asset[]>
  /** Same, for files dropped on the window. */
  addFiles(files: File[]): Promise<Asset[]>
  /** The bytes of an asset, for decoding. Null when the file is missing (offline media). */
  open(asset: Asset): Promise<Blob | null>
  /** A url for <video>, <audio> and <img>. */
  url(asset: Asset): Promise<string | null>
  /** Let the user keep a file. Returns a path or file name, or null when cancelled. */
  save(name: string, data: Blob): Promise<string | null>
  /** Projects are saved by themselves, on this computer. */
  storeProject(p: Project): Promise<void>
  listProjects(): Promise<{ id: Id; name: string; saved: number }[]>
  loadProject(id: Id): Promise<Project | null>
  /** Remove a project and the media copies no other project uses. `removed`: media taken out of it earlier. */
  deleteProject(id: Id, removed?: Asset[]): Promise<void>
  /** A light 720p copy of a video, on this computer. Null when there is none yet. */
  openProxy(asset: Asset): Promise<Blob | null>
  /** Keep a finished light copy, for example one that came from a room. */
  storeProxy(asset: Asset, data: Blob): Promise<void>
  /** Make the light copy. Resolves false when the file needs none (already small, no picture) or is missing. */
  makeProxy(asset: Asset, progress: Progress, signal: AbortSignal): Promise<boolean>
  /** Desktop only: render with FFmpeg and the graphics card. */
  exportNative?(p: Project, o: ExportOptions, progress: Progress, signal: AbortSignal): Promise<ExportResult>
}

export type Grade = 'brilliant' | 'good' | 'ok' | 'slow' | 'blunder'
export const GRADE_MARK: Record<Grade, string> = { brilliant: '!!', good: '!', ok: '', slow: '?!', blunder: '??' }

export interface ClipGrade {
  clipId: Id
  grade: Grade
  /** Expected change in the eval, in pawns: + keeps viewers, - loses them. */
  delta: number
  /** Plain words a 14-year-old understands, with the measured number in them. */
  reasons: string[]
}
export interface RetentionReport {
  /** Whole film, in pawns like Stockfish: + white is winning (people stay), - black (people leave). -10..10. */
  eval: number
  /** Part of the bar that is white, 0..1. */
  white: number
  /** Eval at each second of the film. */
  curve: number[]
  clips: ClipGrade[]
  /** True while files are still being measured; the numbers then cover only the measured ones. */
  partial: boolean
}
