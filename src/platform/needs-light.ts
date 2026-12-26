import { ALL_FORMATS, BlobSource, Input } from 'mediabunny'
import type { Asset } from '../core/types'

/** The short side of a light copy. Videos no larger than this have no need of one. */
export const LIGHT_SIDE = 720

/** Big videos, and videos this app cannot decode (HEVC in Linux WebKit, say). */
export async function needsLight(asset: Asset, file: Blob): Promise<boolean> {
  if (asset.kind !== 'video') return false
  if (Math.min(asset.width ?? 0, asset.height ?? 0) > LIGHT_SIDE) return true
  const track = await new Input({ source: new BlobSource(file), formats: ALL_FORMATS }).getPrimaryVideoTrack().catch(() => null)
  return !track || !(await track.canDecode())
}
