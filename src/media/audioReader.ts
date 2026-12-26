/** Decodes a file's sound as it is needed, turns it into stereo and resamples it to the project's rate. */
import { AudioSampleSink, type AudioSample, type InputAudioTrack } from 'mediabunny'
import type { Asset, Project } from '../core/types'
import { source } from './source'
import type { Sound, SoundReader, Stereo } from './sound'

/** Decoded ahead of a seek, so that the decoder has settled by the time it matters. */
const PREROLL = 0.1

/** Cubic through four neighbours; exact when the position is a whole sample. */
export function hermite(a: number, b: number, c: number, d: number, t: number) {
  const c1 = (c - a) / 2, c2 = a - (5 * b) / 2 + 2 * c - d / 2, c3 = (d - a) / 2 + (3 * (b - c)) / 2
  return ((c3 * t + c2) * t + c1) * t + b
}

export class FileSound implements SoundReader {
  private sink: AudioSampleSink
  private samples?: AsyncGenerator<AudioSample, void, unknown>
  private chunks: { at: number; left: Float32Array; right: Float32Array }[] = []
  private rate = 0
  private done = false
  private busy: Promise<unknown> = Promise.resolve()

  constructor(track: InputAudioTrack, private origin: number) {
    this.sink = new AudioSampleSink(track)
  }

  read(seconds: number, rate: number, into: Stereo) {
    const result = this.busy.then(() => this.fill(seconds, rate, into))
    this.busy = result.catch(() => {})
    return result
  }

  private get end() {
    const last = this.chunks.at(-1)
    return last ? last.at + last.left.length : 0
  }

  private async pull() {
    const step = await this.samples!.next()
    if (step.done) { this.done = true; return }
    const sample = step.value
    this.rate = sample.sampleRate
    const frames = sample.numberOfFrames
    const channels: Float32Array[] = []
    for (let c = 0; c < sample.numberOfChannels; c++) {
      const data = new Float32Array(frames)
      sample.copyTo(data, { planeIndex: c, format: 'f32-planar' })
      channels.push(data)
    }
    let [left, right = left] = channels
    // Surround: the centre channel carries the voices.
    if (channels.length > 4) {
      const centre = channels[2]
      left = left.map((v, i) => v + 0.707 * centre[i])
      right = right.map((v, i) => v + 0.707 * centre[i])
    }
    let at = Math.round((sample.timestamp - this.origin) * this.rate)
    // Timestamps are rounded; joining chunks that nearly touch avoids clicks.
    if (this.chunks.length && Math.abs(at - this.end) <= 2) at = this.end
    this.chunks.push({ at, left, right })
    sample.close()
  }

  private async restart(seconds: number) {
    await this.samples?.return()
    this.chunks = []
    this.done = false
    this.samples = this.sink.samples(this.origin + Math.max(0, seconds - PREROLL))
    await this.pull()
  }

  private async fill(seconds: number, rate: number, [outL, outR]: Stereo) {
    const first = this.chunks[0]
    if (!this.samples || !this.rate || seconds < (first ? first.at / this.rate : Infinity) - 1 / rate || seconds > this.end / this.rate + 1)
      await this.restart(seconds)
    if (!this.rate) return
    const step = this.rate / rate
    let position = seconds * this.rate
    if (Math.abs(position - Math.round(position)) < 1e-4) position = Math.round(position)
    const lastNeeded = Math.floor(position + (outL.length - 1) * step) + 2
    while (!this.done && this.end <= lastNeeded) await this.pull()
    // Keep a little behind for the next call and drop the rest.
    while (this.chunks.length > 1 && this.chunks[1].at <= Math.floor(position) - 2) this.chunks.shift()

    let k = 0
    const at = (i: number, side: 'left' | 'right') => {
      while (k > 0 && i < this.chunks[k].at) k--
      while (k < this.chunks.length - 1 && i >= this.chunks[k + 1].at) k++
      const chunk = this.chunks[k]
      return chunk?.[side][i - chunk.at] ?? 0
    }
    for (let n = 0; n < outL.length; n++) {
      const p = position + n * step
      const i = Math.floor(p), t = p - i
      if (t === 0) { outL[n] = at(i, 'left'); outR[n] = at(i, 'right'); continue }
      outL[n] = hermite(at(i - 1, 'left'), at(i, 'left'), at(i + 1, 'left'), at(i + 2, 'left'), t)
      outR[n] = hermite(at(i - 1, 'right'), at(i, 'right'), at(i + 1, 'right'), at(i + 2, 'right'), t)
    }
  }

  dispose() {
    this.busy = this.busy.then(async () => { await this.samples?.return(); this.chunks = [] }).catch(() => {})
  }
}

/** The readers of one mix (one playback or one export). */
export function soundReaders(project: Project) {
  const open = new Map<string, Promise<FileSound | null>>()
  return {
    get(s: Sound) {
      let found = open.get(s.key)
      if (!found) {
        const asset: Asset | undefined = project.assets[s.assetId]
        found = asset ? source(asset).then(f => (f?.audio ? new FileSound(f.audio, f.origin) : null)) : Promise.resolve(null)
        open.set(s.key, found)
      }
      return found
    },
    dispose() {
      for (const reader of open.values()) void reader.then(r => r?.dispose())
      open.clear()
    },
  }
}
