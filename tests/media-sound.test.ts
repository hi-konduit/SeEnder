import { describe, expect, it } from 'vitest'
import * as ops from '../src/core/ops'
import type { Asset, Project } from '../src/core/types'
import { hermite } from '../src/media/audioReader'
import { plan } from '../src/media/export'
import { dbfs, difference, lumaOf } from '../src/media/measure'
import { cannotDecode, rationalFps } from '../src/media/probe'
import { limit, gainAt, mix, soundsOf, type Sound, type SoundReader } from '../src/media/sound'

const asset = (id: string, kind: Asset['kind'] = 'video'): Asset =>
  ({ id, kind, name: `${id}.mp4`, seconds: 10, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', size: 1 })

/** a(60) b(60) at 30 fps, from source frame 30. */
function film(): Project {
  let p = ops.createProject('t')
  p = ops.addAsset(ops.addAsset(p, asset('a')), asset('b'))
  return ops.appendClips(p, [ops.clipFromAsset(p, p.assets.a, 30, 60), ops.clipFromAsset(p, p.assets.b, 30, 60)])
}
/** A "file" whose sample value is its own time in seconds, divided by 100. */
const ruler: SoundReader = {
  async read(seconds, rate, [l, r]) { for (let i = 0; i < l.length; i++) l[i] = r[i] = (seconds + i / rate) / 100 },
  dispose() {},
}

describe('sound', () => {
  it('places each clip to the sample and reads the right part of its file', async () => {
    const sounds = soundsOf(film())
    expect(sounds.map(s => [s.from, s.to, s.source])).toEqual([[0, 2, 1], [2, 4, 1]])
    const [left] = await mix(sounds, async () => ruler, 95999, 2, 48000)
    expect(left[0]).toBeCloseTo((1 + 95999 / 48000) / 100, 6)
    expect(left[1]).toBeCloseTo(1 / 100, 6)
  })

  it('crossfades a dissolve with equal power, using the handles', () => {
    const p = film()
    const [a, b] = soundsOf(ops.setTransition(p, p.storyline[0].id, 30))
    expect([a.to, b.from, b.source]).toEqual([2.5, 1.5, 0.5])
    for (const t of [1.6, 2, 2.4]) expect(gainAt(a, t) ** 2 + gainAt(b, t) ** 2).toBeCloseTo(1)
    expect(gainAt(a, 1.5)).toBeCloseTo(1)
    expect(gainAt(b, 1.5)).toBeCloseTo(0)
  })

  it('applies volume and fades, and leaves out muted clips', () => {
    let p = film()
    p = ops.updateClip(p, p.storyline[0].id, { volumeDb: -6, fadeIn: 30, fadeOut: 15 })
    p = ops.updateClip(p, p.storyline[1].id, { use: 'video' })
    const sounds = soundsOf(p)
    expect(sounds).toHaveLength(1)
    const [s] = sounds as [Sound]
    expect(gainAt(s, 0)).toBe(0)
    expect(gainAt(s, 0.5)).toBeCloseTo(10 ** (-6 / 20) / 2)
    expect(gainAt(s, 1.2)).toBeCloseTo(10 ** (-6 / 20))
    expect(gainAt(s, 2)).toBeCloseTo(0)
  })

  it('resamples exactly on whole samples', () => {
    expect(hermite(9, 1, 2, 9, 0)).toBe(1)
    expect(hermite(0, 1, 2, 3, 0.5)).toBeCloseTo(1.5)
  })
})

describe('measurements and facts', () => {
  it('reports loudness in dBFS', () => {
    expect(dbfs(0, 100)).toBe(-90)
    expect(dbfs(100, 100)).toBe(0)
    expect(dbfs(1, 100)).toBeCloseTo(-20)
  })
  it('reports motion as mean luma difference', () => {
    const black = lumaOf(new Uint8ClampedArray([0, 0, 0, 255]))
    const white = lumaOf(new Uint8ClampedArray([255, 255, 255, 255]))
    expect(difference(black, white)).toBeCloseTo(1)
    expect(difference(white, white)).toBe(0)
  })
  it('names frame rates', () => {
    expect(rationalFps(29.97002997)).toEqual({ num: 30000, den: 1001 })
    expect(rationalFps(30.0001)).toEqual({ num: 30, den: 1 })
    expect(rationalFps(24.4407)).toEqual({ num: 24441, den: 1000 })
  })
  it('names the codec it cannot decode', () => {
    expect(cannotDecode('clip.mp4', 'hevc', 'video')).toContain('clip.mp4 uses HEVC (H.265) video, which this browser cannot decode')
  })
})

describe('export plan', () => {
  const all = { avc: true, vp9: true, vp8: true, aac: true, opus: true }
  it('takes H.264 and AAC when it can', () => expect(plan('mp4', all).encoder).toBe('WebCodecs MP4: H.264 + AAC'))
  it('says when it had to use Opus', () => expect(plan('mp4', { ...all, aac: false }).encoder).toBe('WebCodecs MP4: H.264 + Opus, because this browser cannot encode AAC'))
  it('falls back to WebM without H.264', () =>
    expect(plan('mp4', { ...all, avc: false })).toMatchObject({ container: 'webm', video: 'vp9', audio: 'opus', encoder: 'WebCodecs WEBM: VP9 + Opus, because this browser cannot encode H.264' }))
})

describe('too loud', () => {
  it('leaves normal sound alone and never reaches full scale', () => {
    for (const x of [0, 0.5, -0.7]) expect(limit(x)).toBe(x)
    for (const x of [0.9, 1, 2, 8]) { expect(limit(x)).toBeLessThan(0.8901); expect(limit(-x)).toBe(-limit(x)) }
    expect(limit(1)).toBeGreaterThan(limit(0.9))
  })
})
