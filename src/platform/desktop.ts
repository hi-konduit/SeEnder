/** The Linux app: files stay where they are on disk and are read in pieces. The Rust side is in src-tauri/src/files.rs. */
import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import type { Platform } from '../core/contracts'
import type { Asset, Id, Project, Rational } from '../core/types'

interface Stream {
  codec_type: string; codec_name: string; width?: number; height?: number; avg_frame_rate?: string; duration?: string
  channels?: number; sample_rate?: string; side_data_list?: { rotation?: number }[]; disposition?: { attached_pic?: number }
}
export interface MediaFile { path: string; name: string; size: number; probe: { streams: Stream[]; format: { duration?: string; format_name: string } } }

const STILLS = ['image2', 'png_pipe', 'jpeg_pipe', 'webp_pipe', 'bmp_pipe', 'gif']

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

const opened = new Map<Id, Promise<MediaFile | null>>()
function find(asset: Asset) {
  let f = opened.get(asset.id)
  if (!f) {
    f = asset.path ? invoke<MediaFile | null>('open_media', { path: asset.path }) : Promise.resolve(null)
    opened.set(asset.id, f)
    f.then(r => { if (!r) opened.delete(asset.id) }, () => opened.delete(asset.id))
  }
  return f
}

export const desktop: Platform = {
  kind: 'desktop',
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
    return f && new DiskBlob(convertFileSrc(f.path), 0, f.size)
  },
  url: async asset => ((await find(asset)) ? convertFileSrc(asset.path!) : null),
  async save(name, data) {
    const path = await invoke<string | null>('save_dialog', { name })
    if (path) await write(path, data)
    return path
  },
  storeProject: p => invoke('store_project', { id: p.id, json: JSON.stringify(p) }),
  listProjects: () => invoke('list_projects'),
  async loadProject(id) {
    const json = await invoke<string | null>('load_project', { id })
    return json ? (JSON.parse(json) as Project) : null
  },
}
