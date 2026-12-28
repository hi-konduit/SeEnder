/** Speed, keyframes, EQ, compound clips and ducking, heard: the browser's mix with made-up files whose numbers are known. */
import { describe, expect, it } from 'vitest'
import type { AssetAnalysis } from '../src/core/contracts'
import { groupClips, setKeys, setSpeed, setSpeeds } from '../src/core/craft'
import { duck, voiceSpans } from '../src/core/duck'
import { coefficients, EQ_BANDS, EQ_PRESETS } from '../src/core/eq'
import * as ops from '../src/core/ops'
import type { Asset, Id, Project } from '../src/core/types'
import { renderPlan } from '../src/platform/render-plan'
import { gainAt, mix, soundsOf, type Sound, type SoundReader } from '../src/media/sound'

const RATE = 48000
const asset = (id: string, kind: Asset['kind'] = 'audio', seconds = 120): Asset =>
  ({ id, kind, name: `${id}.wav`, seconds, hasVideo: kind === 'video', hasAudio: true, size: 1 })

/** A file that is a formula of its time, silent before its start. */
const file = (f: (t: number) => number): SoundReader => ({
  async read(seconds, rate, [l, r]) { for (let i = 0; i < l.length; i++) l[i] = r[i] = seconds + i / rate < 0 ? 0 : f(seconds + i / rate) },
  dispose() {},
})
const tone = (hz: number, level = 0.5) => file(t => level * Math.sin(2 * Math.PI * hz * t))

/** One clip of `seconds` seconds of the file on the storyline. */
function one(seconds: number, from = 0): { p: Project; id: Id } {
  let p = ops.addAsset(ops.createProject(), asset('a'))
  p = ops.appendClips(p, [ops.clipFromAsset(p, p.assets.a, from * 30, seconds * 30)])
  return { p, id: p.storyline[0].id }
}

/** The left channel of a project, mixed in blocks of `block` samples. */
async function heard(p: Project, reader: SoundReader, seconds: number, block = seconds * RATE): Promise<Float32Array> {
  const sounds = soundsOf(p)
  const readers = new Map<string, SoundReader>()
  const get = async (s: Sound) => readers.get(s.key) ?? readers.set(s.key, { ...reader }).get(s.key)!
  const out = new Float32Array(seconds * RATE)
  for (let at = 0; at < out.length; at += block) out.set((await mix(sounds, get, at, Math.min(block, out.length - at), RATE))[0], at)
  return out
}

/** Cycles a second between two moments, by the upward zero crossings. */
function pitch(x: Float32Array, from: number, to: number) {
  let n = 0
  for (let i = from * RATE + 1; i < to * RATE; i++) if (x[i - 1] < 0 && x[i] >= 0) n++
  return n / (to - from)
}
const rms = (x: Float32Array, from: number, to: number) => {
  const part = x.subarray(Math.round(from * RATE), Math.round(to * RATE))
  return Math.sqrt(part.reduce((n, v) => n + v * v, 0) / part.length)
}
/** The largest step between two samples: a click stands out. */
const jump = (x: Float32Array) => x.reduce((most, v, i) => (i ? Math.max(most, Math.abs(v - x[i - 1])) : 0), 0)

describe('volume keyframes', () => {
  it('are heard at the sample, on top of a fade', async () => {
    let { p, id } = one(4)
    p = ops.updateClip(p, id, { fadeOut: 30 })
    p = setKeys(p, id, 'volumeDb', [{ frame: 30, value: 0 }, { frame: 60, value: -20 }, { frame: 75, value: -96 }])
    const x = await heard(p, file(() => 0.5), 4)
    const at = (t: number) => x[Math.round(t * RATE)]
    expect(at(0.5)).toBeCloseTo(0.5, 6)
    expect(at(1.5)).toBeCloseTo(0.5 * 10 ** (-10 / 20), 6)
    expect(at(2)).toBeCloseTo(0.05, 6)
    expect(at(2.5)).toBe(0)
    expect(at(3.5)).toBe(0)
  })
  it('are heard on a clip whose plain volume is silence', async () => {
    let { p, id } = one(1)
    p = ops.updateClip(p, id, { volumeDb: -96 })
    expect(soundsOf(p)).toEqual([])
    p = setKeys(p, id, 'volumeDb', [{ frame: 0, value: 0 }])
    expect((await heard(p, file(() => 0.5), 1))[100]).toBeCloseTo(0.5)
  })
})

describe('speed', () => {
  it('keeps the pitch, or changes it like a tape', async () => {
    for (const [rate, keep, hz] of [[2, true, 440], [2, false, 880], [0.5, true, 440], [0.5, false, 220], [-1, true, 440], [-2, false, 880]] as const) {
      let { p, id } = one(8)
      p = setSpeed(p, id, rate, keep)
      const x = await heard(p, tone(440), 3)
      expect(Math.abs(pitch(x, 0.5, 2.5) - hz), `${rate} ${keep}: ${pitch(x, 0.5, 2.5)} Hz`).toBeLessThan(2)
      expect(rms(x, 0.5, 2.5)).toBeCloseTo(0.5 / Math.SQRT2, 1)
    }
  })

  it('plays backwards from the far end', async () => {
    let { p, id } = one(2, 1)
    p = setSpeed(p, id, -1, false)
    const x = await heard(p, file(t => t / 10), 2)
    for (const t of [0, 0.5, 1.999]) expect(x[Math.round(t * RATE)]).toBeCloseTo((3 - t) / 10, 4)
  })

  it('is silent while a frame is held, and joins stretches without clicks', async () => {
    let { p, id } = one(4)
    p = setSpeeds(p, id, [{ share: 1, rate: 1 }, { share: 1, rate: 2 }, { share: 1, rate: 0.5 }, { share: 1, rate: 4 }], true)
    const x = await heard(p, tone(200), 3)
    // A 200 Hz tone at 0.5 never steps more than 0.0131 between samples.
    expect(jump(x.subarray(100, -100))).toBeLessThan(0.02)
    expect(rms(x, 0.1, 2.9)).toBeGreaterThan(0.3)
  })

  it('is the same block by block as all at once, with stretching, EQ and keyframes', async () => {
    for (const [rate, keep] of [[1.7, true], [0.4, true], [1.7, false], [-1.3, false], [-0.8, true]] as const) {
      let { p, id } = one(6)
      p = ops.updateClip(setSpeed(p, id, rate, keep), id, { eq: 'voice' })
      p = setKeys(p, id, 'volumeDb', [{ frame: 0, value: -12 }, { frame: 60, value: 0 }])
      const reader = file(t => 0.3 * Math.sin(2 * Math.PI * 310 * t) + 0.2 * Math.sin(2 * Math.PI * 97 * t * (1 + t / 20)))
      const all = await heard(p, reader, 3)
      const blocks = await heard(p, reader, 3, 4999)
      const off = all.reduce((most, v, i) => Math.max(most, Math.abs(v - blocks[i])), 0)
      expect(off, `${rate} ${keep}`).toBeLessThan(1e-4)
    }
  })

  it('stays with the picture over a minute', async () => {
    // A burst of tone at every second of the file: at speed r, the one at second s is heard at s / r.
    const bursts = file(t => (t % 1 < 0.05 ? 0.5 * Math.sin(2 * Math.PI * 1000 * t) : 0))
    for (const rate of [1.5, 0.8]) {
      let p = ops.addAsset(ops.createProject(), asset('a', 'audio', 100))
      p = ops.appendClips(p, [ops.clipFromAsset(p, p.assets.a, 0, Math.round(60 * rate) * 30)])
      p = setSpeed(p, p.storyline[0].id, rate, true)
      const x = await heard(p, bursts, 60, RATE / 4)
      for (const second of [1, 30, Math.floor(60 * rate) - 2]) {
        const want = second / rate
        let first = Math.round((want - 0.2) * RATE)
        while (Math.abs(x[first]) < 0.1) first++
        expect(Math.abs(first / RATE - want), `rate ${rate}, second ${second}`).toBeLessThan(1 / 30)
      }
    }
  }, 30_000) // a minute of sound, on a computer that may be busy
})

describe('EQ', () => {
  /** How loud a tone comes out of a preset, in dB. */
  const measured = async (preset: (typeof EQ_PRESETS)[number]['id'], hz: number) => {
    const { p, id } = one(1)
    const x = await heard(ops.updateClip(p, id, { eq: preset }), tone(hz, 0.1), 1, 1024)
    return 20 * Math.log10((rms(x, 0.5, 1) * Math.SQRT2) / 0.1)
  }
  /** |H(e^jw)| of the sections, from the textbook formula. */
  const formula = (preset: (typeof EQ_PRESETS)[number]['id'], hz: number) => coefficients(preset, RATE).reduce((db, [b0, b1, b2, a1, a2]) => {
    const w = (2 * Math.PI * hz) / RATE
    const at = (x0: number, x1: number, x2: number) => Math.hypot(x0 + x1 * Math.cos(w) + x2 * Math.cos(2 * w), x1 * Math.sin(w) + x2 * Math.sin(2 * w))
    return db + 20 * Math.log10(at(b0, b1, b2) / at(1, a1, a2))
  }, 0)

  it('has the gain the formula says, at three frequencies', async () => {
    expect(EQ_PRESETS.map(e => e.id).sort()).toEqual(Object.keys(EQ_BANDS).sort())
    for (const { id } of EQ_PRESETS) for (const hz of [100, 1000, 8000]) {
      const want = formula(id, hz)
      if (want > -50) expect(await measured(id, hz), `${id} at ${hz}`).toBeCloseTo(want, 1)
    }
  })
  it('does what each preset says', () => {
    expect(formula('bass', 40)).toBeCloseTo(6, 0)
    expect(formula('bright', 16000)).toBeCloseTo(5, 0)
    expect(formula('less-rumble', 100)).toBeCloseTo(-3, 0)
    expect(formula('less-rumble', 40)).toBeLessThan(-30)
    expect(formula('phone', 1000)).toBeCloseTo(0, 0)
    expect(formula('phone', 100)).toBeLessThan(-35)
    expect(formula('voice', 3000)).toBeGreaterThan(3)
  })
})

describe('compound clips', () => {
  it('play their part at their place, with their own volume on top, nested too', async () => {
    let p = ops.addAsset(ops.createProject(), asset('a'))
    p = ops.appendClips(p, [ops.clipFromAsset(p, p.assets.a, 0, 30), ops.clipFromAsset(p, p.assets.a, 300, 90)])
    const group = groupClips(p, [p.storyline[1].id])
    p = ops.updateClip(group.project, group.id!, { volumeDb: -6 })
    // The first second of the compound is cut away, and it sits in a second compound.
    p = ops.trimClip(p, group.id!, 'start', 30)
    const outer = groupClips(p, [group.id!])
    p = setKeys(outer.project, outer.id!, 'volumeDb', [{ frame: 0, value: -6 }])
    const x = await heard(p, file(t => t / 100), 3)
    const at = (t: number) => x[Math.round(t * RATE)]
    expect(at(0.5)).toBeCloseTo(0.005, 6)
    // At timeline second 1 the file is at second 11.
    expect(at(1)).toBeCloseTo(0.11 * 10 ** (-12 / 20), 6)
    expect(at(2.5)).toBeCloseTo(0.125 * 10 ** (-12 / 20), 6)
    expect(soundsOf(ops.updateClip(p, outer.id!, { use: 'video' }))).toHaveLength(1)
    expect(gainAt(soundsOf(p)[1], 1.5)).toBeCloseTo(10 ** (-12 / 20))
  })
})

describe('ducking', () => {
  /** Loudness, 5 values a second, -20 dB while `talking` says so and silence otherwise. */
  const analysis = (seconds: number, talking: (t: number) => boolean) => (assetId: Id): AssetAnalysis => ({
    assetId, perSecond: 5, motion: new Float32Array(0), brightness: new Float32Array(0),
    loudness: Float32Array.from({ length: seconds * 5 }, (_, k) => (assetId === 'music' || talking(k / 5 + 0.1) ? -20 : -90)),
  })
  /** 30 s of music under a voice that starts 2 s in: words at file seconds 1-2, 2.4-3 and 8-9. */
  function film() {
    let p = ops.addAsset(ops.addAsset(ops.createProject(), asset('music')), asset('voice'))
    p = ops.appendClips(p, [ops.gapItem(900)])
    p = ops.connectClip(p, ops.clipFromAsset(p, p.assets.music, 0, 900), 0, -1)
    p = ops.connectClip(p, ops.clipFromAsset(p, p.assets.voice, 0, 300), 60, -2)
    const [music, voice] = p.storyline[0].connected
    const words = analysis(120, t => (t > 1 && t < 2) || (t > 2.4 && t < 3) || (t > 8 && t < 9))
    return { p, music: music.id, voice: voice.id, words }
  }

  it('finds where others speak, joining short pauses, following speed', () => {
    const { p, music, voice, words } = film()
    expect(voiceSpans(p, music, words)).toEqual([{ from: 90, to: 150 }, { from: 300, to: 330 }])
    expect(voiceSpans(setSpeed(p, voice, 2), music, words)).toEqual([{ from: 75, to: 105 }, { from: 180, to: 195 }])
    expect(voiceSpans(ops.updateClip(p, voice, { enabled: false }), music, words)).toEqual([])
    const grouped = groupClips(p, [voice])
    expect(voiceSpans(grouped.project, music, words)).toEqual([{ from: 90, to: 150 }, { from: 300, to: 330 }])
    // Long music is not a voice, seen from the voice.
    expect(voiceSpans(p, voice, words)).toEqual([])
  })

  it('takes the music down 11 dB under them, the same however often', async () => {
    const { p, music, words } = film()
    const spans = voiceSpans(p, music, words)
    const q = duck(p, music, spans)
    const keys = ops.findPlaced(q, music)!.clip.keys!.volumeDb!
    expect(keys.map(k => [k.at, k.value])).toEqual([[85, 0], [90, -11], [150, -11], [165, 0], [295, 0], [300, -11], [330, -11], [345, 0]])
    expect(duck(q, music, spans)).toBe(q)
    const only = { ...q, storyline: q.storyline.map(i => ({ ...i, connected: i.connected.filter(c => c.id === music) })) }
    const x = await heard(only, file(() => 0.5), 12)
    const db = (t: number) => 20 * Math.log10(x[Math.round(t * RATE)] / 0.5)
    expect([db(2), db(3), db(4), db(5), db(7), db(10.5), db(11.6)].map(v => Math.round(v * 100) / 100)).toEqual([0, -11, -11, -11, 0, -11, 0])
    // Spans too close to come back up in between are one dip.
    const two = duck(p, music, [{ from: 100, to: 110 }, { from: 125, to: 140 }])
    expect(ops.findPlaced(two, music)!.clip.keys!.volumeDb).toHaveLength(4)
  })

  /** The level of a clip's sound at a moment, in dB. */
  const level = (sounds: { from: number; to: number }[], t: number) => {
    const on = sounds.filter(s => s.from <= t && t < s.to)
    return Math.round(20 * Math.log10(on.reduce((g, s) => g + gainAt(s as Sound, t), 0)) * 100) / 100
  }

  it('one dip under voices that overlap, on any lane; EQ and the voice\'s own level do not break it; the native export plays the same', () => {
    const { p, voice, words } = film()
    // A second person talks over the first one from 9 s to 9.8 s, and between 3 and 3.6 s.
    let q = ops.addAsset(p, asset('guest'))
    q = ops.connectClip(q, ops.clipFromAsset(q, q.assets.guest, 0, 60), 250, -3)
    q = ops.updateClip(q, voice, { eq: 'voice', volumeDb: -6 })
    q = ops.updateClip(q, q.storyline[0].connected[0].id, { eq: 'bass' })
    const both = (id: Id) => id === 'guest' ? analysis(120, t => t < 2)(id) : words(id)
    const music = q.storyline[0].connected[0].id
    expect(voiceSpans(q, music, both)).toEqual([{ from: 90, to: 150 }, { from: 250, to: 330 }])
    const done = duck(q, music, voiceSpans(q, music, both))
    const assets = Object.fromEntries(Object.values(done.assets).map(a => [a.id, { ...a, path: `/${a.name}` }]))
    const plan = renderPlan({ ...done, assets }, { format: 'mp4', width: 1920, height: 1080, fps: done.settings.fps, videoBitrate: 1, audioBitrate: 1 })
    const web = soundsOf(done).filter(s => s.assetId === 'music')
    const native = plan.sounds.filter(s => plan.files[s.file].assetId === 'music').map(({ eq: _, ...s }) => s)
    for (const [t, db] of [[1, 0], [4, -11], [7, 0], [8.5, -11], [9.5, -11], [10.9, -11], [12, 0]]) {
      expect(level(web, t)).toBe(db)
      expect(level(native, t)).toBe(db)
    }
  })

  it('a voice turned down to nothing for a part, also by the compound it is in, does not hold the music down there', () => {
    const { p, music, voice, words } = film()
    // The voice's second part (10 s to 11 s of the film) is turned off with keyframes.
    const off = (id: Id, q: Project) => {
      const at = ops.findPlaced(q, id)!.at
      return setKeys(q, id, 'volumeDb', [{ frame: 240 - at, value: 0 }, { frame: 241 - at, value: -96 }])
    }
    expect(voiceSpans(off(voice, p), music, words)).toEqual([{ from: 90, to: 150 }])
    const g = groupClips(p, [voice])
    expect(voiceSpans(off(g.id!, g.project), music, words)).toEqual([{ from: 90, to: 150 }])
  })

  it('talking from the first frame: no keyframe before the start of the music file', () => {
    const { p, music } = film()
    for (const from of [-4, 0, 2]) {
      const q = duck(p, music, [{ from, to: 60 }]), c = ops.findPlaced(q, music)!.clip
      expect(Math.min(...c.keys!.volumeDb!.map(k => k.at))).toBeGreaterThanOrEqual(0)
      // As if the ramp had begun before the start: 5 frames down, 2 of them still to go.
      if (from === 2) expect(level(soundsOf(q).filter(s => s.assetId === 'music'), 0)).toBe(-6.6)
      expect(level(soundsOf(q).filter(s => s.assetId === 'music'), 1)).toBe(-11)
      expect(duck(q, music, [{ from, to: 60 }])).toBe(q)
    }
  })
})
