import { describe, expect, it } from 'vitest'
import * as ops from '../src/core/ops'
import type { Asset, Project } from '../src/core/types'
import {
  adoptMedia, filterAssets, markIn, markOut, markedSpan, matchByName, safeFileName, skimFraction, skimFrame,
  sizeText, exportSizes, matchFirstVideo, TITLE_PRESETS,
} from '../src/ui/logic'

const asset = (id: string, seconds: number, kind: Asset['kind'] = 'video', name = `${id}.mp4`): Asset =>
  ({ id, kind, name, seconds, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', size: 1 })
const FPS = { num: 30, den: 1 }

describe('browser filter', () => {
  const list = [asset('a', 5, 'video', 'Beach.mov'), asset('b', 5, 'audio', 'beach-sound.wav'), asset('c', 0, 'image', 'Logo.png')]
  it('matches names without case and keeps the order', () => {
    expect(filterAssets(list, 'BEACH', 'all').map(a => a.id)).toEqual(['a', 'b'])
  })
  it('filters by kind and by name together', () => {
    expect(filterAssets(list, 'beach', 'audio').map(a => a.id)).toEqual(['b'])
    expect(filterAssets(list, '  ', 'image').map(a => a.id)).toEqual(['c'])
  })
})

describe('in and out marks', () => {
  it('moves the out point out of the way when the in point passes it', () => {
    expect(markIn({ in: 10, out: 50 }, 60)).toEqual({ in: 60, out: undefined })
    expect(markIn({ in: 10, out: 50 }, 20)).toEqual({ in: 20, out: 50 })
  })
  it('moves the in point out of the way when the out point comes before it', () => {
    expect(markOut({ in: 30, out: 90 }, 20)).toEqual({ in: undefined, out: 20 })
    expect(markOut({ in: 30 }, 90)).toEqual({ in: 30, out: 90 })
  })
  it('turns marks into the part of the source to use', () => {
    const v = asset('v', 10)
    expect(markedSpan(v, FPS)).toEqual({ start: 0 })
    expect(markedSpan(v, FPS, { in: 30, out: 90 })).toEqual({ start: 30, duration: 60 })
    expect(markedSpan(v, FPS, { in: 30 })).toEqual({ start: 30, duration: 270 })
    expect(markedSpan(v, FPS, { out: 60 })).toEqual({ start: 0, duration: 60 })
  })
  it('keeps a still whole, whatever the marks say', () => {
    expect(markedSpan(asset('i', 0, 'image'), FPS, { in: 5, out: 9 })).toEqual({ start: 0 })
  })
  it('clamps marks that point past the source', () => {
    const v = asset('v', 10)
    expect(markedSpan(v, FPS, { in: 400, out: 500 })).toEqual({ start: 299, duration: 1 })
  })
  it('clips the range through the ops clip builder', () => {
    const v = asset('v', 10)
    const p = ops.addAsset(ops.createProject('t'), v)
    const span = markedSpan(v, FPS, { in: 30, out: 90 })
    expect(ops.clipFromAsset(p, v, span.start, span.duration)).toMatchObject({ start: 30, duration: 60 })
  })
})

describe('skimming', () => {
  it('maps the pointer across a thumbnail and stops at the edges', () => {
    expect(skimFraction(0, 200)).toBe(0)
    expect(skimFraction(50, 200)).toBe(0.25)
    expect(skimFraction(-10, 200)).toBe(0)
    expect(skimFraction(400, 200)).toBe(1)
    expect(skimFraction(10, 0)).toBe(0)
  })
  it('turns a skim time into a frame inside the source', () => {
    const v = asset('v', 10)
    expect(skimFrame(2.5, FPS, v)).toBe(75)
    expect(skimFrame(99, FPS, v)).toBe(300)
  })
})

describe('matching files by name', () => {
  const wanted = [{ assetId: 'x1', src: 'Original Media/Beach.mov' }, { assetId: 'x2', src: 'C:\\clips\\Interview.mp4' }, { assetId: 'x3', src: 'gone.wav' }]
  it('matches exact names, then names without the extension, each file once', () => {
    const files = [{ name: 'beach.MOV' }, { name: 'Interview.wav' }]
    const r = matchByName(wanted, files)
    expect(r.found.map(f => [f.assetId, f.file.name])).toEqual([['x1', 'beach.MOV'], ['x2', 'Interview.wav']])
    expect(r.missing.map(m => m.assetId)).toEqual(['x3'])
  })
  it('does not use one file for two clips', () => {
    const r = matchByName([{ assetId: 'a', src: 'one.mov' }, { assetId: 'b', src: 'one.mov' }], [{ name: 'one.mov' }])
    expect(r.found.map(f => f.assetId)).toEqual(['a'])
    expect(r.missing.map(m => m.assetId)).toEqual(['b'])
  })
})

describe('adopting picked media', () => {
  it('replaces the asset and points every clip at the new id', () => {
    let p: Project = ops.createProject('t')
    const old = asset('old', 10, 'video', 'clip.mov')
    p = ops.addAsset(p, old)
    p = ops.appendClips(p, [ops.clipFromAsset(p, old, 0, 60)])
    const picked = asset('new', 10, 'video', 'clip.mov')
    const q = adoptMedia(p, [{ assetId: 'old', asset: picked }])
    expect(Object.keys(q.assets)).toEqual(['new'])
    expect(q.storyline[0].assetId).toBe('new')
    expect(q.storyline[0].duration).toBe(60)
  })
  it('also inside compound clips', () => {
    let p: Project = ops.createProject('t')
    const old = asset('old', 10, 'video', 'clip.mov')
    p = ops.appendClips(ops.addAsset(p, old), [ops.clipFromAsset(p, old, 0, 60)])
    const { transition: _t, ...inner } = p.storyline[0]
    p = { ...p, compounds: { c: { id: 'c', name: 'Group', storyline: [{ ...inner, connected: [{ ...ops.clipFromAsset(p, old, 0, 20), offset: 5, lane: 1 }] }] } } }
    const q = adoptMedia(p, [{ assetId: 'old', asset: asset('new', 10, 'video', 'clip.mov') }])
    const [first] = q.compounds!.c.storyline
    expect([first.assetId, first.connected[0].assetId]).toEqual(['new', 'new'])
  })
  it('keeps unmatched media as it was, offline', () => {
    let p: Project = ops.createProject('t')
    const old = asset('old', 10)
    p = ops.appendClips(ops.addAsset(p, old), [ops.clipFromAsset(p, old, 0, 60)])
    const q = adoptMedia(p, [])
    expect(q.storyline[0].assetId).toBe('old')
    expect(q.assets.old).toBe(old)
  })
})

describe('titles and export choices', () => {
  it('gives every title style a size and a colour', () => {
    for (const t of TITLE_PRESETS) {
      const s = t.style(1080)
      expect(s.size).toBeGreaterThan(20)
      expect(s.color).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })
  it('offers the project size first and does not repeat sizes', () => {
    const p = ops.createProject('t', FPS, 1920, 1080)
    const sizes = exportSizes(p)
    expect(sizes[0]).toMatchObject({ width: 1920, height: 1080 })
    expect(sizes.filter(s => s.width === 1920 && s.height === 1080)).toHaveLength(1)
    expect(exportSizes(ops.createProject('t', FPS, 1080, 1920))[0]).toMatchObject({ width: 1080, height: 1920 })
  })
  it('keeps file names that the systems accept', () => {
    expect(safeFileName('Trip: day 1/2?')).toBe('Trip- day 1-2-')
    expect(safeFileName('  ')).toBe('Untitled')
  })
  it('writes sizes in plain words', () => {
    expect(sizeText(512_000)).toBe('512 KB')
    expect(sizeText(3_400_000)).toBe('3.4 MB')
  })
})

describe('matching the project to the first video', () => {
  const phone: Asset = { ...asset('p', 5), width: 1080, height: 1920, fps: { num: 29900, den: 1000 } }
  it('takes size and the nearest standard rate, once', () => {
    const p = matchFirstVideo(ops.createProject(), [asset('s', 3, 'audio'), phone])
    expect(p.settings).toMatchObject({ width: 1080, height: 1920, fps: { num: 30000, den: 1001 } })
    const next = ops.addAsset(p, phone)
    expect(matchFirstVideo(next, [{ ...phone, width: 640, height: 480 }])).toBe(next)
  })
  it('leaves a project alone when its settings were chosen or it only gets sound', () => {
    const chosen = ops.createProject('t', FPS, 1080, 1080)
    expect(matchFirstVideo(chosen, [phone])).toBe(chosen)
    const fresh = ops.createProject()
    expect(matchFirstVideo(fresh, [asset('s', 3, 'audio')])).toBe(fresh)
  })
})
