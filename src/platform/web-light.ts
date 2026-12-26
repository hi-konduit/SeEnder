/** Light copies in the browser: WebCodecs through mediabunny, kept in the private file system beside the originals. */
import {
  ALL_FORMATS, BlobSource, Conversion, Input, Mp4OutputFormat, Output, QUALITY_HIGH, StreamTarget, canEncodeAudio,
  type StreamTargetChunk,
} from 'mediabunny'
import type { Progress } from '../core/contracts'
import type { Asset, Id } from '../core/types'
import { gateOpen, watchGate } from '../media/gate'
import { createFile, directory, removeFile, type FileWriter } from '../media/opfs'
import { LIGHT_SIDE } from './needs-light'

export const PROXIES = 'proxies'
export const lightName = (id: Id) => `${id}.mp4`

type Movable = FileSystemFileHandle & { move?: (name: string) => Promise<void> }

/** Written as `<id>.part` and given its real name only when it is whole. */
export async function storeLight(id: Id, fill: (write: FileWriter['write']) => Promise<void>) {
  const part = `${id}.part`
  const writer = await createFile(PROXIES, part)
  let file: File
  try {
    await fill(writer.write)
    file = await writer.close()
  } catch (e) {
    await writer.abort()
    throw e
  }
  const handle = (await (await directory(PROXIES)).getFileHandle(part)) as Movable
  if (handle.move) return handle.move(lightName(id))
  const copy = await createFile(PROXIES, lightName(id))
  try {
    await copy.write(0, file)
    await copy.close()
  } catch (e) {
    await copy.abort()
    throw e
  } finally {
    await removeFile(PROXIES, part)
  }
}

export async function makeLight(asset: Asset, file: Blob, progress: Progress, signal: AbortSignal) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  const track = await input.getPrimaryVideoTrack()
  if (!track) throw new Error(`${asset.name} has no picture this browser can read.`)
  const w = await track.getDisplayWidth(), h = await track.getDisplayHeight()
  const scale = Math.min(1, LIGHT_SIDE / Math.min(w, h))
  const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2)
  const fps = asset.fps ? asset.fps.num / asset.fps.den : 30
  // Linux browsers and older Safari have no AAC encoder.
  if (!(await canEncodeAudio('aac'))) (await import('@mediabunny/aac-encoder')).registerAacEncoder()

  await storeLight(asset.id, async write => {
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(new WritableStream<StreamTargetChunk>({ write: c => write(c.position, c.data) }), { chunked: true }),
    })
    const conversion = await Conversion.init({
      input, output, tracks: 'primary',
      video: {
        width: even(w), height: even(h), fit: 'fill', codec: 'avc', bitrate: QUALITY_HIGH, forceTranscode: true,
        // Turned phone videos are turned in the picture itself.
        allowTransformationMetadata: false,
        // A key frame at least every 15 frames, so scrubbing is quick.
        keyFrameInterval: 14.5 / fps,
      },
      audio: { codec: 'aac' },
    })
    if (!conversion.isValid || !conversion.utilizedTracks.some(t => t.isVideoTrack()))
      throw new Error(`This browser cannot decode ${asset.name}, so it cannot make a light copy of it.`)
    conversion.onProgress = fraction => progress(fraction)
    const cancel = () => void conversion.cancel()
    signal.addEventListener('abort', cancel)
    try {
      while (conversion.state !== 'done') {
        await gateOpen(signal)
        const pause = new AbortController()
        const unwatch = watchGate(held => { if (held) pause.abort() })
        try { await conversion.execute({ pauseSignal: pause.signal }) }
        finally { unwatch() }
        signal.throwIfAborted()
      }
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  })
}
