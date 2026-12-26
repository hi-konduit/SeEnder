import { describe, expect, it } from 'vitest'
import type { ExportOptions } from '../src/core/contracts'
import * as ops from '../src/core/ops'
import type { Asset, Project } from '../src/core/types'
import { layersAt } from '../src/media/layers'
import { soundsOf } from '../src/media/sound'
import { assetFrom } from '../src/platform/desktop'
import { renderPlan } from '../src/platform/render-plan'

const asset = (id: string, kind: Asset['kind'] = 'video'): Asset =>
  ({ id, kind, name: `${id}.mp4`, path: `/m/${id}.mp4`, seconds: kind === 'image' ? 0 : 10, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', size: 1 })

const options: ExportOptions = { format: 'mp4', width: 1920, height: 1080, fps: { num: 30, den: 1 }, videoBitrate: 8e6, audioBitrate: 192e3 }

/** a(60) b(60) from source frame 30, a dissolve of 10 between them, a title and a fading still over b. */
function film(): Project {
  let p = ops.createProject('t')
  for (const a of [asset('a'), asset('b'), asset('s', 'image')]) p = ops.addAsset(p, a)
  p = ops.appendClips(p, [ops.clipFromAsset(p, p.assets.a, 30, 60), ops.clipFromAsset(p, p.assets.b, 30, 60)])
  p = ops.setTransition(p, p.storyline[0].id, 10)
  p = ops.connectClip(p, ops.titleClip(p, 'Hello', {}, 1), 70)
  return ops.connectClip(p, { ...ops.clipFromAsset(p, p.assets.s, 0, 30), fadeIn: 10, transform: { x: 0.25, y: -0.25, scale: 0.5, rotation: 30 } }, 80)
}

describe('render plan', () => {
  it('covers every frame once, with exactly what layersAt shows', () => {
    const p = film()
    const plan = renderPlan(p, options)
    expect(plan.frames).toBe(ops.projectDuration(p))
    expect(plan.segments.reduce((n, s) => n + s.frames, 0)).toBe(plan.frames)
    let frame = 0
    for (const segment of plan.segments)
      for (let i = 0; i < segment.frames; i++, frame++) {
        const shown = layersAt(p, frame).filter(l => l.opacity * l.weight > 0)
        const planned = segment.layers.filter(l => (l.alpha[i] ?? l.alpha[0]) > 0)
        expect(planned.length).toBe(shown.length)
        shown.forEach((l, k) => {
          expect(planned[k].kind).toBe(l.kind)
          expect(planned[k].alpha[i] ?? planned[k].alpha[0]).toBeCloseTo(l.opacity * l.weight, 5)
          if (l.kind === 'video') expect(planned[k].seconds + i / 30).toBeCloseTo(l.sourceFrame / 30, 9)
        })
      }
  })

  it('puts the two sides of a dissolve in one group, A*(1-t) + B*t', () => {
    const mixed = renderPlan(film(), options).segments[1]
    expect(mixed.frames).toBe(10)
    expect(mixed.layers.map(l => l.group)).toEqual([mixed.layers[0].group, mixed.layers[0].group])
    mixed.layers[0].alpha.forEach((a, i) => expect(a + mixed.layers[1].alpha[i]).toBeCloseTo(1, 5))
    expect(mixed.layers[1].alpha[0]).toBeCloseTo(0.05)
    // The incoming side starts before its first used frame.
    expect(mixed.layers[1].seconds).toBeCloseTo((30 - 5) / 30)
  })

  it('places a clip as the compositor does, in the pixels of the output', () => {
    const still = renderPlan(film(), { ...options, width: 1280, height: 720 }).segments.flatMap(s => s.layers).find(l => l.kind === 'image')!
    expect(still.kind).toBe('image')
    expect([still.x, still.y, still.scale, still.rotation]).toEqual([(960 + 270) * (2 / 3), (540 - 270) * (2 / 3), 0.5, 30])
  })

  it('fits the project inside an output of another shape, with even sides', () => {
    const plan = renderPlan(film(), { ...options, width: 1081, height: 1921 })
    expect([plan.width, plan.height]).toEqual([1080, 1920])
    expect(plan.box).toEqual({ width: 1080, height: 608, x: 0, y: 656 })
  })

  it('takes the sound from soundsOf', () => {
    const p = film()
    const plan = renderPlan(p, options)
    expect(plan.sounds.map(({ file, ...s }) => [plan.files[file].assetId, s])).toEqual(soundsOf(p).map(({ key: _, assetId, ...s }) => [assetId, s]))
  })

  it('leaves out disabled clips and clips that are only heard', () => {
    let p = film()
    p = ops.updateClip(p, p.storyline[0].id, { enabled: false })
    p = ops.updateClip(p, p.storyline[1].id, { use: 'audio' })
    const plan = renderPlan(p, options)
    expect(plan.files.map(f => f.assetId)).not.toContain('a')
    expect(plan.segments.flatMap(s => s.layers).filter(l => l.kind === 'video')).toEqual([])
    expect(plan.sounds.map(s => plan.files[s.file].assetId)).toEqual(['b'])
  })

  it('names the files it cannot find', () => {
    const p = film()
    const lost = { ...p, assets: { ...p.assets, a: { ...p.assets.a, path: undefined } } }
    expect(() => renderPlan(lost, options)).toThrow('this file is missing: a.mp4')
  })

  it('refuses an empty timeline and another frame rate', () => {
    expect(() => renderPlan(ops.createProject('e'), options)).toThrow('nothing on the timeline')
    expect(() => renderPlan(film(), { ...options, fps: { num: 24, den: 1 } })).toThrow('frame rate')
  })
})

describe('desktop import', () => {
  it('takes a camera photo (two pictures in one JPEG) as a still', () => {
    const stream = { codec_type: 'video', codec_name: 'mjpeg', width: 6000, height: 4000, avg_frame_rate: '25/1' }
    const a = assetFrom({ path: '/m/IMG.jpg', name: 'IMG.jpg', size: 1, probe: { streams: [stream, stream], format: { format_name: 'jpeg_mpf' } } })
    expect([a.kind, a.seconds, a.fps]).toEqual(['image', 0, undefined])
  })
})
