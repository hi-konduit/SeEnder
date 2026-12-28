/** Waveforms, thumbnails and the measurements for the retention grader. Real values only; files are streamed. */
import { AudioSampleSink, VideoSampleSink, type AudioSample } from 'mediabunny'
import type { AssetAnalysis, Peaks } from '../core/contracts'
import type { Asset, Id } from '../core/types'
import { exactFrame } from './exactFrame'
import { database } from './idb'
import { queue } from './queue'
import { image, source, type Source } from './source'

const PEAKS_PER_SECOND = 100
const VALUES_PER_SECOND = 5
const W = 64, H = 36

const cache = database('seender-cache', 'measured', 'key')
const memory = new Map<string, Promise<unknown>>()

/** Once per asset: from memory, from disk, or measured and then kept in both. */
function once<T>(key: string, work: () => Promise<T>): Promise<T> {
  let found = memory.get(key) as Promise<T> | undefined
  if (!found) {
    found = (async () => {
      const saved = await cache.get<{ value: T }>(key).catch(() => undefined)
      if (saved) return saved.value
      const value = await work()
      if (value !== null) await cache.put({ key, value }).catch(() => {})
      return value
    })()
    memory.set(key, found)
    // Failures and offline files are tried again next time.
    void found.then(v => { if (v === null) memory.delete(key) }, () => memory.delete(key))
  }
  return found
}

/** Calls `each` with every channel of the sound, a decoded block at a time. */
async function scanSound(s: Source, each: (channels: Float32Array[], at: number, rate: number) => void) {
  for await (const sample of new AudioSampleSink(s.audio!).samples() as AsyncGenerator<AudioSample>) {
    const channels = Array.from({ length: sample.numberOfChannels }, (_, c) => {
      const data = new Float32Array(sample.numberOfFrames)
      sample.copyTo(data, { planeIndex: c, format: 'f32-planar' })
      return data
    })
    each(channels, Math.round((sample.timestamp - s.origin) * sample.sampleRate), sample.sampleRate)
    sample.close()
  }
}

const peakQueue = queue(2)

export function getPeaks(a: Asset): Promise<Peaks | null> {
  if (!a.hasAudio) return Promise.resolve(null)
  return once(`peaks:${a.id}`, () => peakQueue(async () => {
    const s = await source(a)
    if (!s?.audio) return null
    const data = new Float32Array(Math.max(1, Math.ceil(a.seconds * PEAKS_PER_SECOND)))
    await scanSound(s, (channels, at, rate) => {
      for (const channel of channels) for (let i = 0; i < channel.length; i++) {
        const bucket = Math.floor(((at + i) * PEAKS_PER_SECOND) / rate)
        const v = Math.abs(channel[i])
        if (bucket >= 0 && bucket < data.length && v > data[bucket]) data[bucket] = Math.min(1, v)
      }
    })
    return { perSecond: PEAKS_PER_SECOND, data }
  }))
}

/** Sum of squares to dBFS; silence and near silence is -90. */
export const dbfs = (squares: number, count: number) => (count && squares > 0 ? Math.max(-90, 10 * Math.log10(squares / count)) : -90)

/** Luma of RGBA pixels, 0..1 each. */
export function lumaOf(rgba: Uint8ClampedArray): Float32Array {
  const luma = new Float32Array(rgba.length / 4)
  for (let i = 0; i < luma.length; i++) luma[i] = (0.2126 * rgba[i * 4] + 0.7152 * rgba[i * 4 + 1] + 0.0722 * rgba[i * 4 + 2]) / 255
  return luma
}

export const mean = (a: Float32Array) => a.reduce((n, v) => n + v, 0) / (a.length || 1)

/** Mean absolute difference of two frames' luma, 0 (same) to 1. */
export function difference(a: Float32Array, b: Float32Array): number {
  let n = 0
  for (let i = 0; i < a.length; i++) n += Math.abs(a[i] - b[i])
  return n / (a.length || 1)
}

async function loudnessOf(s: Source, count: number): Promise<Float32Array> {
  const squares = new Float64Array(count), counts = new Float64Array(count)
  await scanSound(s, (channels, at, rate) => {
    for (const channel of channels) for (let i = 0; i < channel.length; i++) {
      const k = Math.floor(((at + i) * VALUES_PER_SECOND) / rate)
      if (k >= 0 && k < count) { squares[k] += channel[i] * channel[i]; counts[k]++ }
    }
  })
  return Float32Array.from(squares, (v, i) => dbfs(v, counts[i]))
}

async function pictureOf(a: Asset, s: Source | null, count: number) {
  const motion = new Float32Array(count), brightness = new Float32Array(count)
  const ctx = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!
  const look = () => lumaOf(ctx.getImageData(0, 0, W, H).data)
  if (a.kind === 'image') {
    const bitmap = await image(a)
    if (!bitmap) return null
    ctx.drawImage(bitmap, 0, 0, W, H)
    brightness.fill(mean(look()))
    return { motion, brightness }
  }
  const times = Array.from({ length: count }, (_, k) => s!.origin + Math.min(k / VALUES_PER_SECOND, Math.max(0, a.seconds - 0.001)))
  let previous: Float32Array | null = null
  let k = 0
  for await (const sample of new VideoSampleSink(s!.video!).samplesAtTimestamps(times)) {
    if (sample) {
      sample.draw(ctx, 0, 0, W, H)
      sample.close()
      const luma = look()
      brightness[k] = mean(luma)
      motion[k] = previous ? difference(previous, luma) : 0
      previous = luma
    }
    k++
  }
  return { motion, brightness }
}

const analysisQueue = queue(1)

export function analyzeAsset(a: Asset): Promise<AssetAnalysis> {
  return once(`analysis:${a.id}`, () => analysisQueue(async () => {
    const s = a.kind === 'image' ? null : await source(a)
    const missing = new Error(`${a.name} is offline, so it cannot be measured.`)
    if (a.kind !== 'image' && !s) throw missing
    const count = a.kind === 'image' ? 1 : Math.max(1, Math.ceil(a.seconds * VALUES_PER_SECOND - 1e-6))
    const picture = a.hasVideo ? await pictureOf(a, s, count) : { motion: new Float32Array(0), brightness: new Float32Array(0) }
    if (!picture) throw missing
    const loudness = a.hasAudio && s?.audio ? await loudnessOf(s, count) : new Float32Array(0)
    return { assetId: a.id, perSecond: VALUES_PER_SECOND, loudness, ...picture }
  }))
}

// ---------------------------------------------------------------- thumbnails

/** Pictures of one file that wait for a decoder, by the moment they show. */
interface Wanted { asset: Asset; height: number; at: Map<number, ((b: ImageBitmap | null) => void)> }
const wanted = new Map<string, Wanted>()
const thumbQueue = queue(2, true)
/** Pictures made in one go. Few, so that what is asked for next does not wait long. */
const RUN = 12
const thumbs = new Map<string, Promise<ImageBitmap | null>>()
const KEPT = 600

export function getThumbnail(a: Asset, seconds: number, height: number): Promise<ImageBitmap | null> {
  if (!a.hasVideo) return Promise.resolve(null)
  const h = Math.max(1, Math.round(height))
  const time = a.kind === 'image' ? 0 : Math.round(Math.max(0, Math.min(seconds, a.seconds - 0.001)) * 10) / 10
  const key: Id = `${a.id}@${time}x${h}`
  let found = thumbs.get(key)
  if (found) {
    // Keep what is used; drop what has not been asked for in the longest time.
    thumbs.delete(key)
  } else {
    found = ask(a, time, h)
    void found.then(b => { if (!b) thumbs.delete(key) })
  }
  thumbs.set(key, found)
  if (thumbs.size > KEPT) thumbs.delete(thumbs.keys().next().value!)
  return found
}

function ask(asset: Asset, time: number, height: number): Promise<ImageBitmap | null> {
  const key = `${asset.id}x${height}`
  return new Promise(done => {
    let w = wanted.get(key)
    if (!w) wanted.set(key, (w = { asset, height, at: new Map() }))
    w.at.set(time, done)
    // One job for each picture, but a job makes all it can: those after it mostly find nothing left to do.
    void thumbQueue(() => makeSome(key))
  })
}

/**
 * A run of pictures of one file, in the order of the film: the decoder then goes through each part once. Starting it again
 * at the key frame for every single picture took the Linux app many seconds.
 */
async function makeSome(key: string) {
  const w = wanted.get(key)
  if (!w) return
  const { asset, height } = w
  const times = [...w.at.keys()].sort((a, b) => a - b).slice(0, RUN)
  const waiting = new Map(times.map(t => [t, w.at.get(t)!]))
  for (const t of times) w.at.delete(t)
  if (!w.at.size) wanted.delete(key)
  const give = (t: number, b: ImageBitmap | null) => { waiting.get(t)?.(b); waiting.delete(t) }
  const canvas = new OffscreenCanvas(Math.max(1, Math.round((height * (asset.width ?? 16)) / (asset.height ?? 9))), height)
  const ctx = canvas.getContext('2d')!
  try {
    if (asset.kind === 'image') {
      const bitmap = await image(asset)
      if (bitmap) ctx.drawImage(bitmap, 0, 0, canvas.width, height)
      for (const t of times) give(t, bitmap && canvas.transferToImageBitmap())
      return
    }
    const s = await source(asset)
    if (!s?.video) return
    const sink = new VideoSampleSink(s.video)
    let k = 0
    for await (const found of sink.samplesAtTimestamps(times.map(t => s.origin + t))) {
      const t = times[k++]
      const sample = found ?? (await sink.getSample(await s.video.getFirstTimestamp()))
      if (!sample) { give(t, null); continue }
      // One picture that fails must not take the others with it.
      try {
        const exact = await exactFrame(sample)
        ctx.clearRect(0, 0, canvas.width, height)
        ;(exact ?? sample).draw(ctx, 0, 0, canvas.width, height)
        exact?.close()
        give(t, canvas.transferToImageBitmap())
      } catch { give(t, null) } finally { sample.close() }
    }
  } catch { /* A file that cannot be read gives no pictures; the timeline asks again later. */ } finally { for (const t of [...waiting.keys()]) give(t, null) }
}
