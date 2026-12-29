/** Renders the film to a file in the browser, frame by frame, with the same compositor and mix as the viewer. */
import {
  AudioSample, AudioSampleSource, CanvasSource, Mp4OutputFormat, Output, StreamTarget, WebMOutputFormat,
  canEncodeAudio, canEncodeVideo, type AudioCodec, type StreamTargetChunk, type VideoCodec,
} from 'mediabunny'
import type { ExportOptions, ExportResult, Progress } from '../core/contracts'
import { projectDuration } from '../core/ops'
import { fpsOf } from '../core/time'
import type { Project } from '../core/types'
import { platform } from '../platform'
import { soundReaders } from './audioReader'
import { Compositor } from './compositor'
import { hold } from './gate'
import { createFile, directory, removeFile } from './opfs'
import { mix, soundsOf } from './sound'
import type { Taken } from './source'

const EXPORTS = 'exports'
const NAMES: Record<string, string> = { avc: 'H.264', vp9: 'VP9', vp8: 'VP8', aac: 'AAC', opus: 'Opus' }

export interface Plan { container: 'mp4' | 'webm'; video: VideoCodec; audio: AudioCodec; encoder: string }

/** Pick what this browser can really encode. MP4 with H.264 and AAC when asked and possible. */
export function plan(wanted: 'mp4' | 'webm', can: { avc: boolean; vp9: boolean; vp8: boolean; aac: boolean; opus: boolean }): Plan {
  const open: VideoCodec | null = can.vp9 ? 'vp9' : can.vp8 ? 'vp8' : null
  const mp4 = wanted === 'mp4' && can.avc
  const video = mp4 ? 'avc' : open
  if (!video) throw new Error('This browser cannot make video files. Use a current Chrome or Safari.')
  const audio: AudioCodec | null = mp4 && can.aac ? 'aac' : can.opus ? 'opus' : null
  if (!audio) throw new Error('This browser cannot encode sound. Use a current Chrome or Safari.')
  const container = mp4 ? 'mp4' : 'webm'
  const why = wanted !== 'mp4' ? '' : !mp4 ? ', because this browser cannot encode H.264' : audio !== 'aac' ? ', because this browser cannot encode AAC' : ''
  return { container, video, audio, encoder: `WebCodecs ${container.toUpperCase()}: ${NAMES[video]} + ${NAMES[audio]}${why}` }
}

/** All but the newest; names start with the time they were made. */
async function dropOldExports() {
  const names: string[] = []
  for await (const name of (await directory(EXPORTS) as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name)
  for (const name of names.sort().slice(0, -1)) await removeFile(EXPORTS, name)
}

/** How often a film that passes its limit is made again before it is kept as it is. */
const TRIES = 3

/** The file passed its limit; `heading` is the size the whole film was on its way to. */
class TooBig extends Error {
  constructor(readonly heading: number) { super('The file is over its limit.') }
}

/**
 * What to try after a film came out too big. A small miss needs only fewer bits. After a big one the encoder was
 * already at its worst quality, as with heavy grain, and only fewer pixels help.
 */
export function smaller(o: ExportOptions, heading: number): ExportOptions {
  const share = (o.maxBytes! / heading) * 0.9
  const side = share > 0.7 ? 1 : Math.max(Math.sqrt(share), Math.min(1, 144 / Math.min(o.width, o.height)))
  const even = (n: number) => 2 * Math.round((n * side) / 2)
  return { ...o, width: even(o.width), height: even(o.height), videoBitrate: Math.max(100_000, Math.round(o.videoBitrate * Math.max(share, 0.5))) }
}

export async function exportMovie(p: Project, o: ExportOptions, progress: Progress, signal: AbortSignal): Promise<ExportResult> {
  // Light copies are not made while this runs.
  hold('export', true)
  try {
    if (platform.exportNative) return await platform.exportNative(p, o, progress, signal)
    let now = o
    for (let again = 0; ; again++) {
      try {
        const made = await render(p, again < TRIES ? now : { ...now, maxBytes: undefined }, progress, signal)
        return now.width === o.width && now.height === o.height ? made : { ...made, shrunk: { width: now.width, height: now.height } }
      } catch (e) {
        if (!(e instanceof TooBig)) throw e
        now = smaller(now, e.heading)
        progress(0, 'Too big for the limit, trying again smaller')
      }
    }
  } finally {
    hold('export', false)
  }
}

async function render(p: Project, o: ExportOptions, progress: Progress, signal: AbortSignal): Promise<ExportResult> {
  signal.throwIfAborted()
  const frames = projectDuration(p)
  if (!frames) throw new Error('There is nothing on the timeline to export.')
  if (typeof VideoEncoder === 'undefined') throw new Error('This browser cannot make video files. Use a current Chrome or Safari.')

  // H.264 needs even sides.
  const width = o.width - (o.width % 2), height = o.height - (o.height % 2)
  const fps = fpsOf(o.fps)
  if (Math.abs(fps - fpsOf(p.settings.fps)) > 1e-6) throw new Error('The web export uses the project frame rate.')
  const rate = 48000
  const video = { width, height, bitrate: o.videoBitrate }
  const sound = { numberOfChannels: 2, sampleRate: rate, bitrate: o.audioBitrate }
  // Linux browsers and older Safari have no AAC encoder; this one is WebAssembly, loaded only when it is needed.
  if (!(await canEncodeAudio('aac', sound))) (await import('@mediabunny/aac-encoder')).registerAacEncoder()
  const chosen = plan(o.format, {
    avc: await canEncodeVideo('avc', video), vp9: await canEncodeVideo('vp9', video), vp8: await canEncodeVideo('vp8', video),
    aac: await canEncodeAudio('aac', sound), opus: await canEncodeAudio('opus', sound),
  })

  // The blob handed back is read from private storage, maybe while the next export runs: keep the last one.
  await dropOldExports()
  const file = await createFile(EXPORTS, `${Date.now()}.${chosen.container}`)
  let size = 0
  const output = new Output({
    format: chosen.container === 'mp4' ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat(),
    target: new StreamTarget(new WritableStream<StreamTargetChunk>({ write: c => { size = Math.max(size, c.position + c.data.byteLength); return file.write(c.position, c.data) } }), { chunked: true }),
  })
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { alpha: false })!
  const compositor = new Compositor()
  // An export reads the originals, whatever the viewer is showing, unless it was asked for the light copy.
  const film: Project = { ...p, assets: Object.fromEntries(Object.values(p.assets).map((a: Taken) => [a.id, { ...a, take: a.take ?? 'original' }])) }
  const sounds = soundsOf(film)
  const readers = soundReaders(film)
  try {
    const pictureOut = new CanvasSource(canvas, { codec: chosen.video, bitrate: o.videoBitrate, keyFrameInterval: 2 })
    const soundOut = new AudioSampleSource({ codec: chosen.audio, bitrate: o.audioBitrate })
    output.addVideoTrack(pictureOut, { frameRate: fps })
    output.addAudioTrack(soundOut)
    await output.start()

    const totalSamples = Math.round((frames * rate) / fps)
    let mixed = 0
    const soundUpTo = async (sample: number) => {
      while (mixed < Math.min(sample, totalSamples)) {
        const length = Math.min(rate / 2, totalSamples - mixed)
        const [left, right] = await mix(sounds, readers.get, mixed, length, rate)
        const data = new Float32Array(length * 2)
        data.set(left)
        data.set(right, length)
        const block = new AudioSample({ data, format: 'f32-planar', numberOfChannels: 2, sampleRate: rate, timestamp: mixed / rate })
        await soundOut.add(block)
        block.close()
        mixed += length
      }
    }

    for (let frame = 0; frame < frames; frame++) {
      signal.throwIfAborted()
      // Sound stays about a second ahead of the picture, so the file is interleaved.
      await soundUpTo(Math.round((frame * rate) / fps) + rate)
      compositor.draw(ctx, await compositor.prepare(film, frame))
      await pictureOut.add(frame / fps, 1 / fps)
      if (o.maxBytes && size > o.maxBytes) throw new TooBig((size * frames) / (frame + 1))
      progress(((frame + 1) / frames) * 0.98, `Frame ${frame + 1} of ${frames}`)
    }
    await soundUpTo(totalSamples)
    signal.throwIfAborted()
    progress(0.99, 'Finishing the file')
    await output.finalize()
    if (o.maxBytes && size > o.maxBytes) throw new TooBig(size)
    const written = await file.close()
    progress(1, chosen.encoder)
    const blob = new Blob([written], { type: chosen.container === 'mp4' ? 'video/mp4' : 'video/webm' })
    return { blob, bytes: written.size, encoder: chosen.encoder }
  } catch (e) {
    await output.cancel().catch(() => {})
    await file.abort()
    throw e
  } finally {
    compositor.dispose()
    readers.dispose()
  }
}
