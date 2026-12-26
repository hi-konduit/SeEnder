/** Plays one browser tile's source, from the in point or the skimmer to the out point. Never with the project. */
import { useEditor } from '../core/store'
import { fpsOf } from '../core/time'
import type { Id } from '../core/types'
import { soundReaders } from '../media/audioReader'
import { VideoReader } from '../media/reader'
import { mix, type Sound } from '../media/sound'
import { source } from '../media/source'
import { messageOf } from './autosave'
import { useUi } from './uiState'

const CHUNK = 0.25
const AHEAD = 0.8

let audio: AudioContext | undefined
let halt: (() => void) | null = null

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
const fail = (text: string) => { useUi.setState({ notice: text }); stopPreview() }

export function stopPreview() {
  halt?.()
  halt = null
  if (useUi.getState().preview) useUi.setState({ preview: null })
}

export function startPreview(assetId: Id) {
  stopPreview()
  const { project, setRate } = useEditor.getState()
  const asset = project.assets[assetId]
  if (!asset || asset.kind === 'image') return
  setRate(0)

  const fps = fpsOf(project.settings.fps)
  const { marks, skim } = useUi.getState()
  const end = Math.min(asset.seconds, (marks[assetId]?.out ?? Infinity) / fps)
  const skimmed = skim?.assetId === assetId && skim.seconds < end - 0.05 ? skim.seconds : undefined
  const from = skimmed ?? (marks[assetId]?.in ?? 0) / fps
  const length = end - from
  const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 180 })
  const show = (t: number) => useUi.setState({ preview: { assetId, canvas, at: (from + t) / asset.seconds } })
  show(0)

  // Made and resumed here, inside the key press, or the browser keeps sound off.
  const context = asset.hasAudio ? (audio ??= new AudioContext()) : undefined
  const resumed = context?.resume().catch(() => {})
  const readers = soundReaders(project)
  const playing = new Set<AudioBufferSourceNode>()
  let picture: VideoReader | undefined
  let stopped = false
  let frame = 0
  halt = () => {
    stopped = true
    cancelAnimationFrame(frame)
    for (const node of playing) node.stop()
    readers.dispose()
    picture?.dispose()
  }

  /** Schedules the file's sound a block at a time, and returns the sound card's clock. */
  const play = async (context: AudioContext) => {
    const rate = context.sampleRate
    const sound: Sound = {
      key: 'preview', assetId, from: 0, to: length, source: from, level: 1,
      fadeIn: [0, 0], fadeOut: [0, 0], crossIn: [0, 0], crossOut: [0, 0],
    }
    let next = 0
    const block = async () => {
      const [left, right] = await mix([sound], readers.get, next, Math.round(CHUNK * rate), rate)
      const buffer = context.createBuffer(2, left.length, rate)
      buffer.copyToChannel(left, 0)
      buffer.copyToChannel(right, 1)
      const at = next / rate
      next += left.length
      return { buffer, at }
    }
    let zero = 0
    const schedule = ({ buffer, at }: { buffer: AudioBuffer; at: number }) => {
      const late = Math.max(0, context.currentTime - (zero + at))
      if (stopped || late >= buffer.duration) return
      const node = context.createBufferSource()
      node.buffer = buffer
      node.connect(context.destination)
      node.onended = () => playing.delete(node)
      node.start(zero + at + late, late)
      playing.add(node)
    }
    const first = await block()
    zero = context.currentTime + 0.05
    schedule(first)
    void (async () => {
      while (!stopped && next / rate < length) {
        if (zero + next / rate < context.currentTime + AHEAD) schedule(await block())
        else await wait(40)
      }
    })().catch(e => console.warn('Sound stopped', e))
    return () => context.currentTime - (context.outputLatency || 0) - zero
  }

  void (async () => {
    const file = await source(asset)
    if (stopped) return
    if (!file || (!file.video && !file.audio)) return fail(`${asset.name} cannot be played.`)
    if (file.video) picture = new VideoReader(file.video)
    if (context && file.audio) await Promise.race([resumed, wait(250)])
    if (stopped) return
    const began = performance.now()
    const clock = context?.state === 'running' && file.audio
      ? await play(context)
      : () => (performance.now() - began) / 1000
    let drawing = false
    const tick = () => {
      if (stopped) return
      const t = Math.max(0, clock())
      if (t >= length) return stopPreview()
      show(t)
      if (picture && !drawing) {
        drawing = true
        picture.frameAt(file.origin + from + t).then(sample => {
          if (!sample || stopped) return
          const g = canvas.getContext('2d')!
          const k = Math.min(canvas.width / sample.displayWidth, canvas.height / sample.displayHeight)
          const w = sample.displayWidth * k, h = sample.displayHeight * k
          g.fillStyle = '#000'
          g.fillRect(0, 0, canvas.width, canvas.height)
          sample.draw(g, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h)
        }).catch(e => console.warn('Preview picture', e)).finally(() => { drawing = false })
      }
      frame = requestAnimationFrame(tick)
    }
    tick()
  })().catch(e => { if (!stopped) fail(`${asset.name} cannot be played: ${messageOf(e)}`) })
}

useEditor.subscribe((s, before) => {
  const preview = useUi.getState().preview
  if (preview && (s.rate || s.project.id !== before.project.id || !s.project.assets[preview.assetId])) stopPreview()
})
useUi.subscribe((s, before) => {
  if (!s.preview) return
  if (s.selectedAsset !== s.preview.assetId || s.query !== before.query || s.kind !== before.kind ||
    s.browserTab !== before.browserTab || s.drawer !== before.drawer || s.dialog) stopPreview()
})
