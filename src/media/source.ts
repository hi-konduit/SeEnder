/** One open reader per asset, shared by the viewer, the export, the waveforms and the measurements. */
import { ALL_FORMATS, BlobSource, Input, type InputAudioTrack, type InputVideoTrack } from 'mediabunny'
import type { Asset, Id } from '../core/types'
import { platform } from '../platform'

export interface Source {
  video: InputVideoTrack | null
  audio: InputAudioTrack | null
  /** The file's own timestamp of source second 0. */
  origin: number
}

const sources = new Map<Id, Promise<Source | null>>()

async function load(asset: Asset): Promise<Source | null> {
  const blob = await platform.open(asset)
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

/** Null when the file is missing (offline media). A missing file is looked for again next time. */
export function source(asset: Asset): Promise<Source | null> {
  let found = sources.get(asset.id)
  if (!found) {
    found = load(asset).catch(() => null)
    sources.set(asset.id, found)
    void found.then(s => { if (!s) sources.delete(asset.id) })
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
