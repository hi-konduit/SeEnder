/** One open reader per asset, shared by the viewer, the export, the waveforms and the measurements. */
import { ALL_FORMATS, BlobSource, Input, type InputAudioTrack, type InputVideoTrack } from 'mediabunny'
import type { Asset, Id, Project } from '../core/types'
import { platform } from '../platform'

export interface Source {
  video: InputVideoTrack | null
  audio: InputAudioTrack | null
  /** The file's own timestamp of source second 0. */
  origin: number
}

/** `take` asks for one kind of file whatever the switch says: an export names it. */
export type Taken = Asset & { take?: 'original' | 'light' }

/** The same project read from its originals, whatever the viewer is showing; assets that name their own file keep it. */
export const fromOriginals = (p: Project): Project =>
  ({ ...p, assets: Object.fromEntries(Object.values(p.assets).map((a: Taken) => [a.id, { ...a, take: a.take ?? 'original' }])) })

const sources = new Map<string, Promise<Source | null>>()
let light = true

/** The switch between light copies and original quality. Readers made before it keep their file. */
export function useLight(on: boolean) {
  if (on === light) return
  light = on
  for (const key of sources.keys()) if (!key.includes(':')) sources.delete(key)
}

/** Look at the files again, for example when a light copy has just been made. */
export function forget(id: Id) {
  sources.delete(id)
}

async function read(blob: Blob | null): Promise<Source | null> {
  if (!blob) return null
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS })
  const video = await input.getPrimaryVideoTrack()
  const audio = await input.getPrimaryAudioTrack()
  return {
    video: video && (await video.canDecode()) ? video : null,
    audio: audio && (await audio.canDecode()) ? audio : null,
    origin: Math.max(0, await input.getFirstTimestamp()),
  }
}

async function load(asset: Taken): Promise<Source | null> {
  const copy = () => platform.openProxy(asset).then(read).catch(() => null)
  const video = asset.kind === 'video'
  if (video && asset.take !== 'original' && (light || asset.take === 'light')) {
    const found = await copy()
    if (found) return found
  }
  const original = await platform.open(asset).then(read).catch(() => null)
  if (!video || asset.take === 'original' || (original && (original.video || !asset.hasVideo))) return original
  // The original is missing, or this app cannot decode it: the light copy is what there is to see.
  return (await copy()) ?? original
}

/** Null when the file is missing (offline media). A missing file is looked for again next time. */
export function source(asset: Taken): Promise<Source | null> {
  const key = asset.take ? `${asset.id}:${asset.take}` : asset.id
  let found = sources.get(key)
  if (!found) {
    found = load(asset).catch(() => null)
    sources.set(key, found)
    void found.then(s => { if (!s) sources.delete(key) })
  }
  return found
}

const images = new Map<Id, Promise<ImageBitmap | null>>()

export function image(asset: Asset): Promise<ImageBitmap | null> {
  let found = images.get(asset.id)
  if (!found) {
    found = platform.open(asset).then(blob => (blob ? createImageBitmap(blob) : null)).catch(() => null)
    images.set(asset.id, found)
    void found.then(b => { if (!b) images.delete(asset.id) })
  }
  return found
}
