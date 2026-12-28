/**
 * Decoded frames of one video, as the compositor asks for them. Going forward it keeps one decoder running;
 * anything else (a seek, backwards) starts again at the key frame before.
 */
import { VideoSampleSink, type InputVideoTrack, type VideoSample } from 'mediabunny'
import { exactFrame } from './exactFrame'

/** Further ahead than this it is quicker to seek than to decode up to it. */
const RUN_ON = 1
/** Frames kept while going backwards, as a decoder only runs forwards. Few, so that 4K fits and the decoder never runs out. */
const KEPT_BYTES = 160e6, KEPT_MOST = 10

export class VideoReader {
  private sink: VideoSampleSink
  private frames?: AsyncGenerator<VideoSample, void, unknown>
  private current: VideoSample | null = null
  private next: VideoSample | null = null
  /** A short run of frames behind where it was, oldest first. */
  private behind: VideoSample[] = []
  private busy: Promise<unknown> = Promise.resolve()
  /** The last frame handed out, in better colours, where the browser's own are off. */
  private exact: { of: VideoSample; frame: VideoSample | null } | null = null

  constructor(track: InputVideoTrack) {
    this.sink = new VideoSampleSink(track)
  }

  /** The frame shown at this time of the file. It belongs to the reader and stays good until the next call. */
  frameAt(time: number): Promise<VideoSample | null> {
    const result = this.busy.then(() => this.read(time)).then(sample => this.better(sample))
    this.busy = result.catch(() => {})
    return result
  }

  private async better(sample: VideoSample | null) {
    if (!sample) return null
    if (this.exact?.of !== sample) {
      const frame = await exactFrame(sample)
      this.exact?.frame?.close()
      this.exact = { of: sample, frame }
    }
    return this.exact.frame ?? sample
  }

  private async pull() {
    const step = await this.frames!.next()
    return step.done ? null : step.value
  }

  private async read(time: number) {
    // Half a millisecond of give, so that rounding never picks the frame before.
    const t = time + 0.0005
    const oldest = this.behind[0] ?? this.current
    const newest = this.behind.at(-1)
    if (newest && t >= oldest!.timestamp && t < newest.timestamp + newest.duration)
      return this.behind.findLast(s => s.timestamp <= t)!
    // A small step back: decode the short run that leads up to it once, instead of seeking for every frame.
    if (oldest && t < oldest.timestamp && oldest.timestamp - t < RUN_ON) return this.back(t, oldest)
    if (newest) await this.stop()
    if (!this.current || t < this.current.timestamp || t > this.current.timestamp + RUN_ON) {
      await this.stop()
      this.frames = this.sink.samples(t)
      this.current = await this.pull()
      if (!this.current) {
        // Past the last frame: hold it.
        await this.stop()
        return (this.current = await this.sink.getSample(t))
      }
      this.next = await this.pull()
    }
    while (this.next && this.next.timestamp <= t) {
      this.current.close()
      this.current = this.next
      this.next = await this.pull()
    }
    return this.current
  }

  private async back(t: number, was: VideoSample) {
    const keep = Math.max(3, Math.min(KEPT_MOST, Math.floor(KEPT_BYTES / (was.codedWidth * was.codedHeight * 1.5))))
    const step = was.duration || 1 / 30
    await this.stop()
    for await (const sample of this.sink.samples(Math.max(0, t - step * (keep - 1)), t + 1e-6)) {
      this.behind.push(sample)
      if (this.behind.length > keep) this.behind.shift()!.close()
    }
    return this.behind.findLast(s => s.timestamp <= t) ?? this.behind[0] ?? (this.current = await this.sink.getSample(t))
  }

  private async stop() {
    this.current?.close()
    this.next?.close()
    for (const s of this.behind) s.close()
    this.behind = []
    this.current = this.next = null
    await this.frames?.return()
    this.frames = undefined
  }

  dispose() {
    this.busy = this.busy.then(() => this.stop()).catch(() => {}).then(() => { this.exact?.frame?.close(); this.exact = null })
  }
}
