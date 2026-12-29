import { describe, expect, it } from 'vitest'
import { smaller, TooBig, underLimit } from '../src/media/limit'
import * as ops from '../src/core/ops'
import type { Project } from '../src/core/types'
import { exportPresets, exportSizes, expectedBytes, FIT_BYTES, fitSeconds, leftText, lengthText, ratesFor, TimeLeft } from '../src/ui/exportPlan'

const FPS = { num: 30, den: 1 }
const film = (width: number, height: number, seconds = 60, fps = FPS): Project => {
  const p = ops.createProject('t', fps, width, height)
  return ops.appendClips(p, [{ ...ops.titleClip(p, 'x'), duration: Math.round(seconds * fps.num / fps.den) }])
}
const preset = (p: Project, id: string) => exportPresets(p).find(x => x.id === id)!

describe('export sizes', () => {
  it('offers the project size first and does not repeat sizes', () => {
    const sizes = exportSizes(film(1920, 1080))
    expect(sizes[0]).toMatchObject({ width: 1920, height: 1080 })
    expect(new Set(sizes.map(s => `${s.width}x${s.height}`)).size).toBe(sizes.length)
    expect(exportSizes(film(1080, 1920))[0]).toMatchObject({ width: 1080, height: 1920 })
  })
  it('keeps the shape of the film, with even sides, and says which sizes get black bars', () => {
    for (const [w, h] of [[1920, 1080], [1080, 1920], [1080, 1080], [540, 960], [1920, 804], [3840, 2160]]) {
      for (const s of exportSizes(film(w, h))) {
        expect(s.width % 2 + s.height % 2).toBe(0)
        expect(s.label.includes('bars')).toBe(Math.abs(s.width / s.height - w / h) > 0.01)
        expect(s.label.includes('enlarged')).toBe(!s.label.includes('bars') && s.width > w)
      }
    }
  })
})

describe('export quality', () => {
  it('keeps the known rates for 1080p, and asks more for 4K and less for 720p', () => {
    const rate = (w: number, h: number, fps = FPS) => ratesFor('high', { width: w, height: h }, fps, 100)!.videoBitrate
    expect(rate(1920, 1080)).toBe(12_000_000)
    expect(rate(3840, 2160)).toBeGreaterThan(30_000_000)
    expect(rate(1280, 720)).toBeLessThan(7_000_000)
    expect(rate(1920, 1080, { num: 60, den: 1 })).toBeGreaterThan(rate(1920, 1080))
    expect(rate(1920, 1080, { num: 24, den: 1 })).toBe(rate(1920, 1080))
  })
  it('stays under 10 MB for every length it accepts, and says no to the rest', () => {
    for (let seconds = 1; seconds <= fitSeconds(); seconds += 7) {
      const p = film(1920, 1080, seconds)
      const rates = ratesFor('fit', preset(p, 'fit').size, FPS, seconds * 30)!
      expect(expectedBytes(rates, FPS, seconds * 30)).toBeLessThan(FIT_BYTES * 0.93)
    }
    expect(ratesFor('fit', { width: 854, height: 480 }, FPS, (fitSeconds() + 2) * 30)).toBeNull()
  })
  it('takes a smaller picture when the film is longer, and never enlarges', () => {
    const height = (seconds: number) => preset(film(1920, 1080, seconds), 'fit').size.height
    expect([height(15), height(60), height(200)]).toEqual([1080, 720, 480])
    for (const { size } of exportPresets(film(640, 360, 200))) expect(size).toMatchObject({ width: 640, height: 360 })
    expect(preset(film(1080, 1920), 'small').size).toMatchObject({ width: 720, height: 1280 })
  })
  it('every preset is one of the sizes in the list, also for an empty film', () => {
    for (const p of [ops.createProject(), film(1080, 1080), film(1920, 804), film(1920, 1080, 4000)])
      for (const x of exportPresets(p)) expect(exportSizes(p).some(s => s.width === x.size.width && s.height === x.size.height)).toBe(true)
  })
})

describe('time left', () => {
  it('waits until it knows, then follows the speed of the last while', () => {
    const t = new TimeLeft()
    expect(t.add(0, 0)).toBeNull()
    expect(t.add(1000, 0.01)).toBeNull()
    let left: number | null = null
    for (let s = 2; s <= 10; s++) left = t.add(s * 1000, s / 100)
    expect(left).toBeCloseTo(90, 0)
    // Four times slower from here: soon it says so.
    for (let s = 1; s <= 40; s++) left = t.add((10 + s) * 1000, 0.1 + s / 400)
    expect(left).toBeCloseTo(320, -1)
  })
  it('still knows after many thousand reports', () => {
    const t = new TimeLeft()
    let left: number | null = null
    for (let i = 0; i <= 9000; i++) left = t.add(i * 20, i / 10000)
    expect(left).toBeCloseTo(20, 0)
  })
  it('says it in words', () => {
    expect([leftText(2), leftText(41), leftText(61), leftText(3700)]).toEqual(['almost done', 'about 45 s left', 'about 2 min left', 'about 1 h 10 min left'])
    expect([lengthText(0.2), lengthText(59.4), lengthText(125), lengthText(120), lengthText(3840), lengthText(7199)]).toEqual(['1 s', '59 s', '2 min 5 s', '2 min', '1 h 4 min', '2 h 0 min'])
  })
})

describe('a film over its limit', () => {
  const o = { format: 'mp4' as const, width: 1280, height: 720, fps: { num: 30, den: 1 }, videoBitrate: 3_000_000, audioBitrate: 128_000, maxBytes: 10_000_000 }
  it('gets fewer bits after a small miss, and keeps its size', () => {
    const next = smaller(o, 11_000_000)
    expect([next.width, next.height]).toEqual([1280, 720])
    expect(next.videoBitrate).toBeLessThan(o.videoBitrate * 0.9)
  })
  it('gets fewer pixels after a big one, in the same shape and with even sides', () => {
    const next = smaller(o, 40_000_000)
    expect(next.width / next.height).toBeCloseTo(16 / 9, 1)
    expect(next.width * next.height).toBeLessThan((1280 * 720) / 4)
    expect([next.width % 2, next.height % 2]).toEqual([0, 0])
    expect(smaller(o, 1e12).height).toBe(144)
  })
  it('is made again smaller until it fits, and says so', async () => {
    const asked: number[] = [], notes: string[] = []
    const done = await underLimit(o, (_, note) => { notes.push(note!) }, async now => {
      asked.push(now.height)
      if (asked.length < 3) throw new TooBig(40_000_000)
      return { bytes: 9_000_000, encoder: 'x', path: '/film.mp4' }
    })
    expect(asked[1]).toBeLessThan(720)
    expect(asked[2]).toBeLessThan(asked[1])
    expect(done.shrunk?.height).toBe(asked[2])
    expect(notes).toHaveLength(2)
  })
  it('gives a file in the end, and passes on every other error', async () => {
    const limits: (number | undefined)[] = []
    await underLimit(o, () => {}, async now => { limits.push(now.maxBytes); if (now.maxBytes) throw new TooBig(1e9); return { bytes: 2e7, encoder: 'x' } })
    expect(limits).toEqual([o.maxBytes, o.maxBytes, o.maxBytes, undefined])
    await expect(underLimit(o, () => {}, async () => { throw new Error('no room') })).rejects.toThrow('no room')
  })
})
