/**
 * Keeps the viewer's canvas on the store's playhead, and moves the playhead while playing.
 * At normal speed the sound card is the clock; the picture follows it and skips frames it cannot keep up with.
 */
import { projectDuration } from '../core/ops'
import { useEditor } from '../core/store'
import { onlySolo, soloIn, useSolo } from '../core/solo'
import { fpsOf } from '../core/time'
import type { Project } from '../core/types'
import { soundReaders } from './audioReader'
import { Compositor } from './compositor'
import { mix, soundsOf } from './sound'

const CHUNK = 0.25
const AHEAD = 0.8

/** What the last run of playback did, for the checks and for anyone curious. */
export interface PlaybackStats { drawn: number; dropped: number; clock: 'audio' | 'timer' }

function meteredOutput(context: AudioContext) {
  const input = context.createGain()
  const split = context.createChannelSplitter(2)
  input.channelCount = 2
  input.channelCountMode = 'explicit'
  input.connect(context.destination)
  input.connect(split)
  const meters = [0, 1].map(channel => {
    const m = context.createAnalyser()
    m.fftSize = 2048
    split.connect(m, channel)
    return m
  })
  return { input, meters }
}

interface Run {
  rate: number
  from: number
  /** Seconds since the run started, or less than 0 while it is getting ready. */
  elapsed: () => number
  clock: 'audio' | 'timer'
  stop: () => void
}

export class Player {
  private compositor = new Compositor()
  private ctx: CanvasRenderingContext2D
  private audio?: AudioContext
  /** What all sound goes through, and the left and right meters behind it. */
  private out?: { input: GainNode; meters: AnalyserNode[] }
  private run: Run | null = null
  /** The playhead this player set last; anything else is a seek by someone else. */
  private own = -1
  private shown: { project: Project; frame: number } | null = null
  private rendering = false
  private warming = false
  /** The viewer makes a new player when the files have to be opened again: a frame still being made must not keep a decoder. */
  private disposed = false
  private tickId = 0
  private off: () => void
  private stats = { drawn: 0, first: 0, last: -1 }

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d', { alpha: false })!
    const offEditor = useEditor.subscribe((s, before) => {
      if (s.rate !== before.rate) this.start()
      else if (s.rate && (s.project !== before.project || (s.playhead !== before.playhead && s.playhead !== this.own))) this.start()
    })
    const offSolo = useSolo.subscribe(() => { if (useEditor.getState().rate) this.start() })
    this.off = () => { offEditor(); offSolo() }
    this.tickId = requestAnimationFrame(this.tick)
    if (useEditor.getState().rate) this.start()
  }

  private stop() {
    this.run?.stop()
    this.run = null
  }

  /** (Re)start playing at the store's playhead and rate. Called inside the click or key press that asked for it. */
  private start() {
    this.stop()
    const s = useEditor.getState()
    const duration = projectDuration(s.project)
    if (!s.rate) return this.report()
    if (!duration) return s.setRate(0)
    let from = s.playhead
    if (s.rate > 0 && from >= duration) from = 0
    if (s.rate < 0 && from <= 0) return s.setRate(0)
    if (from !== s.playhead) { this.own = from; s.seek(from) }
    this.stats = { drawn: 0, first: from, last: -1 }
    this.run = s.rate === 1 ? this.withSound(s.project, from) : this.withTimer(s.rate, from)
  }

  private withTimer(rate: number, from: number): Run {
    const began = performance.now()
    return { rate, from, clock: 'timer', elapsed: () => (performance.now() - began) / 1000, stop() {} }
  }

  private withSound(project: Project, from: number): Run {
    const context = (this.audio ??= new AudioContext({ latencyHint: 'interactive' }))
    const out = (this.out ??= meteredOutput(context))
    const resumed = context.resume().catch(() => {})
    const rate = context.sampleRate
    const fps = fpsOf(project.settings.fps)
    const readers = soundReaders(project)
    const sounds = onlySolo(soundsOf(project), soloIn(project, useSolo.getState().ids))
    const playing = new Set<AudioBufferSourceNode>()
    let stopped = false
    /** AudioContext time of the first sample, once known. */
    let zero: number | null = null
    let timer: Run | null = null
    let next = Math.round((from / fps) * rate)
    const firstSample = next

    const block = async () => {
      const [left, right] = await mix(sounds, readers.get, next, Math.round(CHUNK * rate), rate)
      const buffer = context.createBuffer(2, left.length, rate)
      buffer.copyToChannel(left, 0)
      buffer.copyToChannel(right, 1)
      const at = next
      next += left.length
      return { buffer, at }
    }
    const schedule = ({ buffer, at }: { buffer: AudioBuffer; at: number }) => {
      const when = zero! + (at - firstSample) / rate
      // Late blocks start part of the way in, so sound never slides against the picture.
      const skip = Math.max(0, context.currentTime - when)
      if (skip >= buffer.duration) return
      const node = context.createBufferSource()
      node.buffer = buffer
      node.connect(out.input)
      node.onended = () => playing.delete(node)
      node.start(when + skip, skip)
      playing.add(node)
    }

    void (async () => {
      // Without a click the browser keeps sound off: play silently on the timer instead.
      await Promise.race([resumed, new Promise(r => setTimeout(r, 250))])
      if (stopped) return
      if (context.state !== 'running') { timer = this.withTimer(1, from); return }
      const first = await block()
      if (stopped) return
      zero = context.currentTime + 0.05
      schedule(first)
      while (!stopped) {
        if (zero + (next - firstSample) / rate < context.currentTime + AHEAD) {
          const b = await block()
          if (!stopped) schedule(b)
        } else await new Promise(r => setTimeout(r, 40))
      }
    })().catch(e => { console.warn('Sound stopped', e); timer ??= this.withTimer(1, from) })

    return {
      rate: 1, from,
      get clock() { return timer ? 'timer' as const : 'audio' as const },
      elapsed: () => timer ? timer.elapsed() : zero === null ? -1 : context.currentTime - (context.outputLatency || 0) - zero,
      stop() {
        stopped = true
        for (const node of playing) node.stop()
        playing.clear()
        readers.dispose()
      },
    }
  }

  private tick = () => {
    this.tickId = requestAnimationFrame(this.tick)
    const s = useEditor.getState()
    const duration = projectDuration(s.project)
    if (this.run) {
      const elapsed = this.run.elapsed()
      if (elapsed >= 0) {
        const moved = Math.floor(elapsed * fpsOf(s.project.settings.fps) * Math.abs(this.run.rate) + 1e-6)
        const frame = this.run.from + Math.sign(this.run.rate) * moved
        if (this.run.rate > 0 ? frame >= duration : frame <= 0) {
          this.own = frame <= 0 ? 0 : duration
          s.seek(this.own)
          s.setRate(0)
        } else if (frame !== s.playhead) {
          this.own = frame
          s.seek(frame)
        }
      }
    }
    void this.render()
  }

  private async render() {
    if (this.rendering) return
    const { project, playhead } = useEditor.getState()
    // At the very end the last frame stays up, as in Final Cut.
    const frame = Math.max(0, Math.min(playhead, projectDuration(project) - 1))
    const { width, height } = project.settings
    if (this.shown?.project === project && this.shown.frame === frame && this.canvas.width === width && this.canvas.height === height) return
    this.rendering = true
    try {
      const scene = await this.compositor.prepare(project, frame)
      // Closed meanwhile: its frames are closed too, and another player has the canvas.
      if (this.disposed) return
      if (this.canvas.width !== width || this.canvas.height !== height) Object.assign(this.canvas, { width, height })
      this.compositor.draw(this.ctx, scene)
      this.shown = { project, frame }
      this.canvas.dataset.frame = String(frame)
      if (this.run && frame !== this.stats.last) {
        this.stats.drawn++
        this.stats.last = frame
        this.report()
      }
    } catch (e) {
      console.warn('Could not draw frame', frame, e)
      this.shown = { project, frame }
    } finally {
      this.rendering = false
      if (this.disposed) this.compositor.dispose()
    }
    if (this.run && this.run.rate > 0) void this.warm(project, frame)
  }

  private async warm(project: Project, frame: number) {
    if (this.warming) return
    this.warming = true
    try {
      await this.compositor.warm(project, frame, Math.round(fpsOf(project.settings.fps)))
    } finally {
      this.warming = false
      if (this.disposed) this.compositor.dispose()
    }
  }

  private report() {
    const { drawn, first, last } = this.stats
    if (last < 0) return
    this.canvas.dataset.drawn = String(drawn)
    this.canvas.dataset.dropped = String(Math.max(0, Math.abs(last - first) + 1 - drawn))
    if (this.run) this.canvas.dataset.clock = this.run.clock
  }

  /** Loudest sample just now, left and right, 0..1. */
  levels(): number[] {
    return (this.out?.meters ?? []).map(m => {
      const data = new Float32Array(m.fftSize)
      m.getFloatTimeDomainData(data)
      return data.reduce((most, x) => Math.max(most, Math.abs(x)), 0)
    })
  }

  dispose() {
    this.disposed = true
    cancelAnimationFrame(this.tickId)
    this.off()
    this.stop()
    this.compositor.dispose()
    void this.audio?.close()
  }
}
