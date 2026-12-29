/** The Linux app: files stay where they are on disk and are read in pieces. The Rust side is in src-tauri/src/files.rs. */
import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core'
import type { ExportOptions, ExportResult, Platform, Progress } from '../core/contracts'
import { everyClip } from '../core/craft'
import type { Asset, Id, Project, Rational } from '../core/types'
import { drawLayer } from '../media/compositor'
import { missingMessage, renderPlan, type PlanTitle, type RenderPlan } from './render-plan'
import { watchGate } from '../media/gate'
import { TooBig, underLimit } from '../media/limit'
import { needsLight } from './needs-light'
import { unusedMedia } from './unused-media'

interface Stream {
  codec_type: string; codec_name: string; width?: number; height?: number; avg_frame_rate?: string; duration?: string
  channels?: number; sample_rate?: string; side_data_list?: { rotation?: number }[]; disposition?: { attached_pic?: number }
}
export interface MediaFile { path: string; name: string; size: number; probe: { streams: Stream[]; format: { duration?: string; format_name: string } } }

const STILLS = ['image2', 'png_pipe', 'jpeg_pipe', 'jpeg_mpf', 'webp_pipe', 'bmp_pipe', 'gif']

function rational(text = ''): Rational | undefined {
  const [num, den] = text.split('/').map(Number)
  return num > 0 && den > 0 ? { num, den } : undefined
}

export function assetFrom(f: MediaFile, id: Id = crypto.randomUUID()): Asset {
  const video = f.probe.streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audio = f.probe.streams.find(s => s.codec_type === 'audio')
  if (!video && !audio) throw new Error(`${f.name} has no picture and no sound`)
  const still = !!video && !audio && STILLS.some(n => f.probe.format.format_name.includes(n))
  const turned = Math.abs(video?.side_data_list?.find(d => d.rotation !== undefined)?.rotation ?? 0) % 180 === 90
  return {
    id, name: f.name, path: f.path, size: f.size,
    kind: still ? 'image' : video ? 'video' : 'audio',
    seconds: still ? 0 : Number(video?.duration ?? audio?.duration ?? f.probe.format.duration ?? 0),
    width: turned ? video?.height : video?.width, height: turned ? video?.width : video?.height,
    fps: still ? undefined : rational(video?.avg_frame_rate),
    hasVideo: !!video, hasAudio: !!audio,
    audioChannels: audio?.channels, audioRate: audio?.sample_rate ? Number(audio.sample_rate) : undefined,
  }
}

/** A file on disk that looks like a Blob but is only read where it is needed, so a 20 GB file costs no memory. */
class DiskBlob extends Blob {
  constructor(private src: string, private from: number, private to: number) { super() }
  override get size() { return this.to - this.from }
  override slice(start = 0, end = this.size) {
    const at = (n: number) => Math.max(0, Math.min(this.size, n < 0 ? this.size + n : n))
    return new DiskBlob(this.src, this.from + at(start), this.from + Math.max(at(start), at(end)))
  }
  private async read(from: number, to: number): Promise<Uint8Array<ArrayBuffer>> {
    if (from >= to) return new Uint8Array()
    const r = await fetch(this.src, { headers: { Range: `bytes=${from}-${to - 1}` } })
    if (!r.ok) throw new Error(`could not read the file (${r.status})`)
    return new Uint8Array(await r.arrayBuffer())
  }
  override async arrayBuffer() {
    const out = new Uint8Array(this.size)
    // The asset protocol may answer with less than was asked for.
    for (let n = 0; n < out.length;) {
      const part = await this.read(this.from + n, this.to)
      if (!part.length) throw new Error('the file ended early')
      out.set(part, n)
      n += part.length
    }
    return out.buffer
  }
  override async bytes() { return new Uint8Array(await this.arrayBuffer()) }
  override async text() { return new TextDecoder().decode(await this.arrayBuffer()) }
  override stream() {
    let at = this.from
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull: async c => {
        if (at >= this.to) return c.close()
        const part = await this.read(at, Math.min(this.to, at + 2 ** 20))
        at += part.length
        if (part.length) c.enqueue(part); else c.error(new Error('the file ended early'))
      },
    })
  }
}

const CHUNK = 8 * 2 ** 20
async function write(path: string, data: Blob) {
  for (let at = 0; at < data.size; at += CHUNK)
    await invoke('write_chunk', new Uint8Array(await data.slice(at, at + CHUNK).arrayBuffer()), { headers: { path: encodeURIComponent(path) } })
}

// By id and path: the same asset is read from another file when a light copy stands in for it.
const opened = new Map<string, Promise<MediaFile | null>>()
const keyOf = (asset: Asset) => `${asset.id}\n${asset.path}`
function find(asset: Asset) {
  const key = keyOf(asset)
  let f = opened.get(key)
  if (!f) {
    f = asset.path ? invoke<MediaFile | null>('open_media', { path: asset.path }) : Promise.resolve(null)
    opened.set(key, f)
    f.then(r => { if (!r) opened.delete(key) }, () => opened.delete(key))
  }
  return f
}

/** Look on the disk again: the file may have gone since it was opened. */
export async function stillThere(asset: Asset): Promise<boolean> {
  opened.delete(keyOf(asset))
  return !!(await find(asset))
}

export const lightFile = (id: Id) => invoke<{ path: string; size: number } | null>('proxy_open', { id })

/** A title as the viewer draws it, on a see-through picture of the film's frame. */
async function titlePicture(p: Project, plan: RenderPlan, { clip: id, transform, zoom }: PlanTitle): Promise<Blob> {
  const canvas = new OffscreenCanvas(Math.round(plan.box.width * zoom), Math.round(plan.box.height * zoom))
  const ctx = canvas.getContext('2d')!
  const fit = Math.min(plan.width / p.settings.width, plan.height / p.settings.height) * zoom
  ctx.setTransform(fit, 0, 0, fit, 0, 0)
  const clip = everyClip(p).find(c => c.id === id)!
  // Its strength changes from frame to frame and is in the plan.
  const layer = { clip, kind: 'title' as const, sourceFrame: 0, opacity: 1, weight: 1, transform: transform ?? { x: 0, y: 0, scale: 1, rotation: 0 } }
  drawLayer(ctx, { project: p, layers: [{ layer, picture: null }] }, 0)
  return canvas.convertToBlob({ type: 'image/png' })
}

const cancelled = () => new DOMException('Export cancelled', 'AbortError')

/** One go at the whole film. Throws TooBig when the file passes its limit; what was at `output` before is then still there. */
async function exportTo(output: string, p: Project, o: ExportOptions, progress: Progress, signal: AbortSignal): Promise<ExportResult> {
  signal.throwIfAborted()
  const plan = renderPlan(p, o)
  const job = await invoke<number>('export_begin')
  const cancel = () => void invoke('export_cancel', { job })
  signal.addEventListener('abort', cancel)
  try {
    for (const [title, wanted] of plan.titles.entries()) {
      const png = await titlePicture(p, plan, wanted)
      await invoke('export_title', new Uint8Array(await png.arrayBuffer()), { headers: { job: String(job), title: String(title) } })
    }
    signal.throwIfAborted()
    const steps = new Channel<{ fraction: number; note: string }>()
    steps.onmessage = s => progress(s.fraction, s.note)
    const done = await invoke<{ bytes: number; encoder: string } | { tooBig: number }>('export_run', { job, plan, output, progress: steps })
    if ('tooBig' in done) throw new TooBig(done.tooBig)
    return { ...done, path: output }
  } catch (e) {
    cancel()
    throw signal.aborted ? cancelled() : e instanceof Error ? e : new Error(String(e))
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export const desktop: Platform = {
  kind: 'desktop',
  async openProxy(asset) {
    const f = await lightFile(asset.id)
    return f && new DiskBlob(convertFileSrc(f.path), 0, f.size)
  },
  async storeProxy(asset, data) {
    await write(await invoke<string>('proxy_begin', { id: asset.id }), data)
    await invoke('proxy_stored', { id: asset.id })
  },
  async makeProxy(asset, progress, signal) {
    const f = await find(asset)
    if (!f || !(await needsLight(asset, new DiskBlob(convertFileSrc(f.path), 0, f.size)))) return false
    signal.throwIfAborted()
    const id = asset.id
    const steps = new Channel<number>()
    steps.onmessage = fraction => progress(fraction)
    const cancel = () => void invoke('proxy_cancel', { id })
    signal.addEventListener('abort', cancel)
    const unwatch = watchGate(paused => void invoke('proxy_pause', { paused }))
    try {
      return await invoke<boolean>('proxy_make', { id, source: f.path, progress: steps })
    } catch (e) {
      signal.throwIfAborted()
      throw e instanceof Error ? e : new Error(String(e))
    } finally {
      signal.removeEventListener('abort', cancel)
      unwatch()
    }
  },
  pickMedia: async () => (await invoke<MediaFile[]>('pick_media')).map(f => assetFrom(f)),
  async addFiles(files) {
    const out: Asset[] = []
    for (const file of files) {
      const id = crypto.randomUUID()
      const path = await invoke<string>('begin_media_copy', { id, name: file.name })
      await write(path, file)
      const f = await invoke<MediaFile | null>('open_media', { path })
      if (f) out.push(assetFrom(f, id))
    }
    return out
  },
  async open(asset) {
    const f = await find(asset)
    if (!f) return null
    const disk = new DiskBlob(convertFileSrc(f.path), 0, f.size)
    // createImageBitmap reads the browser's own bytes, not ours, so a picture is read into memory whole.
    return asset.kind === 'image' ? new Blob([await disk.arrayBuffer()]) : disk
  },
  url: async asset => ((await find(asset)) ? convertFileSrc(asset.path!) : null),
  async save(name, data) {
    const path = await invoke<string | null>('save_dialog', { name })
    if (path) await write(path, data)
    return path
  },
  async exportNative(p, o, progress, signal) {
    signal.throwIfAborted()
    const gone: string[] = []
    // Opening them again also lets the render read them after a restart.
    for (const f of renderPlan(p, o).files) {
      if (!(await stillThere(p.assets[f.assetId]))) gone.push(f.name)
    }
    if (gone.length) throw new Error(missingMessage(gone))

    const name = `${p.name.replace(/[/\\]/g, '-') || 'Film'}.${o.format}`
    const output = await invoke<string | null>('export_dialog', { name, format: o.format })
    if (!output) throw cancelled()
    return await underLimit(o, progress, now => exportTo(output, p, now, progress, signal))
  },
  storeProject: p => invoke('store_project', { id: p.id, json: JSON.stringify(p) }),
  listProjects: () => invoke('list_projects'),
  async loadProject(id) {
    const json = await invoke<string | null>('load_project', { id })
    return json ? (JSON.parse(json) as Project) : null
  },
  async deleteProject(id, removed = []) {
    let gone: Asset[] = removed
    let kept: Project[] | null = []
    for (const saved of await desktop.listProjects()) {
      const p = await desktop.loadProject(saved.id).catch(() => null)
      if (saved.id === id) gone = [...Object.values(p?.assets ?? {}), ...removed]
      // A project that cannot be read might use anything, so then every media copy stays.
      else if (p) kept?.push(p)
      else kept = null
    }
    await invoke('delete_project', { id, media: kept ? unusedMedia(gone, kept) : [] })
  },
}
