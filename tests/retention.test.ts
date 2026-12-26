import { describe, expect, it } from 'vitest'
import type { AssetAnalysis } from '../src/core/contracts'
import * as ops from '../src/core/ops'
import type { Asset, Project } from '../src/core/types'
import { gradeProject, whiteOf } from '../src/retention/grade'

type Look = { motion?: number; db?: number | ((s: number) => number); light?: number }

/** A file measured 5 times a second. Defaults: lively picture and speech-like sound. */
function file(id: string, seconds: number, look: Look = {}): [Asset, AssetAnalysis] {
  const n = Math.round(seconds * 5)
  const db = look.db ?? ((s: number) => -18 + 6 * Math.sin(s * 5))
  const row = (f: (s: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i / 5))
  return [
    { id, kind: 'video', name: `${id}.mp4`, seconds, hasVideo: true, hasAudio: true, size: 1 },
    { assetId: id, perSecond: 5, motion: row(() => look.motion ?? 0.06), brightness: row(() => look.light ?? 0.5), loudness: row(typeof db === 'function' ? db : () => db) },
  ]
}

/** A storyline of one file per part: [seconds, look]. */
function film(parts: [number, Look?][], width = 1080, height = 1920) {
  let p: Project = ops.createProject('t', { num: 30, den: 1 }, width, height)
  const analyses: Record<string, AssetAnalysis> = {}
  const clips = parts.map(([seconds, look], i) => {
    const [asset, analysis] = file(`f${i}`, seconds, look)
    p = ops.addAsset(p, asset)
    analyses[asset.id] = analysis
    return ops.clipFromAsset(p, asset)
  })
  p = ops.appendClips(p, clips)
  return { p, analyses, ids: clips.map(c => c.id), grade: () => gradeProject(p, analyses) }
}

const STILL: Look = { motion: 0, db: -90 }
const cuts = (count: number, seconds = 2): [number, Look?][] => Array.from({ length: count }, (_, i) => [seconds + (i % 3) * 0.4, {}])
const reasons = (r: ReturnType<typeof gradeProject>) => r.clips.flatMap(c => c.reasons)

describe('known edits', () => {
  it('never reads past 9.9, one decimal', () => {
    for (const f of [film([[60, STILL]]), film(cuts(20))]) {
      const r = f.grade()
      for (const v of [r.eval, ...r.curve]) {
        expect(Math.abs(v)).toBeLessThanOrEqual(9.9)
        expect(Math.round(v * 10) / 10).toBe(v)
      }
    }
  })
  it('the hook is the first 3 s', () => {
    expect(reasons(film([[9, { motion: 0.001, db: -90 }], [3]]).grade()).join(' ')).toContain('in the first 3.0 s')
  })
  it('an empty project is even', () => {
    expect(gradeProject(ops.createProject(), {})).toEqual({ eval: 0, white: 0.5, curve: [], clips: [], partial: false })
  })
  it('one 20 s still shot in silence loses clearly', () => {
    const r = film([[20, STILL]]).grade()
    expect(r.eval).toBeLessThan(-4)
    expect(r.white).toBeLessThan(0.2)
    expect(r.clips[0].grade).toBe('blunder')
    expect(r.clips[0].reasons.join(' ')).toContain('20.0 s of dead air')
  })
  it('long dead air in the middle loses, and removing it raises the eval', () => {
    const f = film([...cuts(4), [12, STILL], ...cuts(3)])
    const r = f.grade()
    expect(r.eval).toBeLessThan(-1.5)
    expect(r.clips[4].grade).toBe('blunder')
    expect(r.clips[4].delta).toBeLessThan(-2)
    const without = gradeProject(ops.deleteClips(f.p, [f.ids[4]]), f.analyses)
    expect(without.eval).toBeGreaterThan(r.eval + 3)
  })
  it('a slow start loses', () => {
    const r = film([[9, { motion: 0.001, db: -90 }], ...cuts(4)]).grade()
    expect(r.eval).toBeLessThan(-1.5)
    expect(r.clips[0].reasons.join(' ')).toContain('Slow start')
  })
  it('a well cut short wins clearly', () => {
    const r = film(cuts(10)).grade()
    expect(r.eval).toBeGreaterThan(2.5)
    expect(r.white).toBeGreaterThan(0.7)
    expect(r.partial).toBe(false)
    expect(r.clips.filter(c => c.grade === 'brilliant').length).toBeLessThanOrEqual(1)
    expect(r.clips.every(c => c.grade === 'good' || c.grade === 'brilliant')).toBe(true)
  })
  it('judges a calm 5 minute film more gently than a short', () => {
    const shots: [number, Look][] = Array.from({ length: 30 }, (_, i) => [9 + (i % 4), { motion: 0.015 }])
    const long = film(shots, 1920, 1080).grade()
    const short = film(shots.slice(0, 2)).grade()
    expect(long.eval).toBeGreaterThan(1)
    expect(long.eval).toBeGreaterThan(short.eval + 1)
  })
})

describe('reasons and numbers', () => {
  it('says how long nothing new happens', () => {
    expect(reasons(film([[2], [6.2, { motion: 0.001 }], [2]]).grade())).toContain('Nothing new on screen for 6.2 s (no cut or new text) from 0:02. Cut to something else or add words')
  })
  it('does not count a blade through continuous footage as a cut', () => {
    const f = film([[12, { motion: 0.001 }]])
    const cut = ops.blade(f.p, 180)
    expect(gradeProject(cut, f.analyses).eval).toBe(f.grade().eval)
  })
  it('counts a title as something new and as text', () => {
    const f = film([[12, { motion: 0.001 }]])
    const titled = ops.connectClip(f.p, ops.titleClip(f.p, 'Look'), 150)
    expect(gradeProject(titled, f.analyses).eval).toBeGreaterThan(f.grade().eval)
  })
  it('names a jump in the sound level and black frames', () => {
    const r = film([[3, { db: -36 }], [3, { db: -12 }], [2, { light: 0.01 }]]).grade()
    expect(reasons(r)).toContain('The sound jumps 24 dB louder at this cut: bring the volumes closer')
    expect(reasons(r)).toContain('2.0 s of black screen from 0:06. Cover it or cut it')
  })
  it('does not punish a voice that comes in over quiet music, only sound far louder than the rest', () => {
    const f = film([[4, { db: -34 }], [4, { db: -34 }], [4, { db: -34 }]])
    const [voice, analysis] = file('voice', 2)
    voice.kind = 'audio'
    voice.hasVideo = false
    const withVoice = (db: number) => {
      const row = Float32Array.from({ length: 10 }, () => db)
      const p = ops.addAsset(f.p, voice)
      const clip = ops.clipFromAsset(p, voice)
      const more = ops.connectClip(ops.connectClip(p, clip, 60), { ...clip, id: 'second' }, 200)
      const r = gradeProject(more, { ...f.analyses, voice: { ...analysis, loudness: row } })
      return r.clips.find(c => c.clipId === clip.id)!
    }
    expect(withVoice(-18)).toMatchObject({ grade: 'ok', reasons: [] })
    const one = ops.connectClip(ops.addAsset(f.p, voice), { ...ops.clipFromAsset(ops.addAsset(f.p, voice), voice), id: 'loud' }, 60)
    const r = gradeProject(one, { ...f.analyses, voice: { ...analysis, loudness: Float32Array.from({ length: 10 }, () => -6) } })
    expect(r.clips.find(c => c.clipId === 'loud')!.reasons[0]).toContain('louder than the rest of the film: turn it down')
  })
  it('gives no grade it cannot measure', () => {
    const f = film(cuts(6))
    const r = gradeProject(f.p, {})
    expect(r.partial).toBe(true)
    expect(r.clips.every(c => c.grade === 'ok')).toBe(true)
    expect(reasons(r).join(' ')).not.toMatch(/dead air|silence|black|still/)
  })
  it('rewards looping back to the first shot', () => {
    const f = film(cuts(4))
    const again = ops.appendClips(f.p, [ops.clipFromAsset(f.p, f.p.assets.f0, 0, 45)])
    expect(gradeProject(again, f.analyses).clips.at(-1)!.reasons).toContain('The end loops back to the first shot')
  })
  it('is deterministic, one curve value a second', () => {
    const f = film(cuts(8))
    expect(f.grade()).toEqual(f.grade())
    expect(f.grade().curve.length).toBe(Math.ceil(ops.projectDuration(f.p) / 30))
    expect(whiteOf(0)).toBe(0.5)
  })
  it('grades 300 clips fast', () => {
    const f = film(cuts(300), 1920, 1080)
    f.grade()
    const times = Array.from({ length: 15 }, () => { const t = performance.now(); f.grade(); return performance.now() - t }).sort((a, b) => a - b)
    console.log(`300 clips: median ${times[7].toFixed(2)} ms`)
    expect(times[7]).toBeLessThan(15) // the target is 5 ms; the slack is for a busy machine
  })
})
