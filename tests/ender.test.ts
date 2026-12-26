import { describe, expect, it } from 'vitest'
import type { AssetAnalysis } from '../src/core/contracts'
import * as ops from '../src/core/ops'
import { groupClips, setKeys, setSpeed } from '../src/core/craft'
import { useEditor } from '../src/core/store'
import type { Asset, Project } from '../src/core/types'
import { check, duckMusic, explain, readAnswer, understand } from '../src/ender/commands'
import { cutSpans, findDeadAir } from '../src/ender/deadair'
import { ear, listen, trackOfAnalysis, wordsPlayed, type Ears } from '../src/ender/ears'
import { count, objection, stateOf, type Context } from '../src/ender/guard'
import { findCards, fixAll, run } from '../src/ender/moves'
import { parseStyle, pacingTips } from '../src/ender/style'
import { gradeProject } from '../src/retention/grade'

type Sound = (s: number) => number
/** Words between 0 and 2 s and from 4 s on; the room is at `room` dB. */
const twoLines = (room = -90): Sound => s => (s < 2 || s >= 4 ? -18 + 3 * Math.sin(s * 9) : room + 2 * Math.sin(s * 31))

function file(id: string, seconds: number, { kind = 'video', db, motion = 0.06, light = 0.5, name }: { kind?: 'video' | 'audio'; db?: Sound; motion?: number | Sound; light?: number; name?: string } = {}) {
  const n = Math.round(seconds * 5)
  const row = (f: Sound) => Float32Array.from({ length: n }, (_, i) => f(i / 5 + 0.01))
  const video = kind === 'video'
  const asset: Asset = { id, kind, name: name ?? `${id}.${video ? 'mp4' : 'wav'}`, seconds, hasVideo: video, hasAudio: !!db, size: 1 }
  const analysis: AssetAnalysis = {
    assetId: id, perSecond: 5, loudness: db ? row(db) : new Float32Array(0),
    motion: video ? row(typeof motion === 'number' ? () => motion : motion) : new Float32Array(0),
    brightness: video ? row(() => light) : new Float32Array(0),
  }
  return { asset, analysis }
}

function make(files: ReturnType<typeof file>[], width = 1080, height = 1920) {
  let p: Project = ops.createProject('Untitled', { num: 30, den: 1 }, width, height)
  const analyses: Record<string, AssetAnalysis> = {}
  for (const f of files) { p = ops.addAsset(p, f.asset); analyses[f.asset.id] = f.analysis }
  const ears: Ears = Object.fromEntries(files.filter(f => f.asset.hasAudio).map(f => [f.asset.id, ear(trackOfAnalysis(f.analysis))]))
  const clip = (i: number, start = 0, duration?: number) => ops.clipFromAsset(p, files[i].asset, start, duration)
  return { p, analyses, ears, clip, context: { analyses, ears } as Context }
}

const places = (p: Project) => ops.placeAll(p).map(c => [c.clip.assetId ?? c.clip.kind, c.lane, c.at, c.clip.duration, c.clip.start])

describe('the grade knows the new edits', () => {
  const still = () => make([file('a', 20, { motion: 0.001, db: () => -18 }), file('b', 20, { db: () => -18 })])

  it('counts a keyframed zoom as movement', () => {
    const m = still()
    const p = ops.appendClips(m.p, [m.clip(0, 0, 150)])
    const zoomed = setKeys(p, p.storyline[0].id, 'scale', [{ frame: 0, value: 1 }, { frame: 149, value: 1.6 }])
    expect(gradeProject(zoomed, m.analyses).eval).toBeGreaterThan(gradeProject(p, m.analyses).eval)
  })

  it('grades a compound like the clips on the timeline', () => {
    const m = still()
    const p = ops.appendClips(m.p, [m.clip(0, 0, 90), m.clip(1, 0, 90), m.clip(0, 90, 90), m.clip(1, 90, 90)])
    const grouped = groupClips(p, [p.storyline[1].id, p.storyline[2].id]).project
    const a = gradeProject(p, m.analyses), b = gradeProject(grouped, m.analyses)
    expect(b.eval).toBe(a.eval)
    expect(b.curve).toEqual(a.curve)
    expect(b.clips).toHaveLength(3)
    expect(gradeProject(grouped, {}).partial).toBe(true)
  })

  it('measures a fast or reversed clip on the part of the file it plays', () => {
    // Loud and lively only in the second half of the file.
    const m = make([file('c', 10, { motion: s => (s < 5 ? 0.001 : 0.08), db: s => (s < 5 ? -90 : -18) })])
    const p = ops.appendClips(m.p, [m.clip(0)])
    const id = p.storyline[0].id
    const reversed = setSpeed(p, id, -1)
    // Backwards, the lively half comes first: a strong start.
    expect(gradeProject(reversed, m.analyses).eval).toBeGreaterThan(gradeProject(p, m.analyses).eval)
    const fast = setSpeed(p, id, 2)
    expect(gradeProject(fast, m.analyses).clips[0].reasons.join(' ')).toContain('2.')
  })
})

describe('dead air', () => {
  it('finds the pause in a storyline voice, at exact frames', () => {
    const m = make([file('talk', 6, { db: twoLines() })])
    const p = ops.appendClips(m.p, [m.clip(0)])
    expect(findDeadAir(p, m.ears)).toEqual([{ from: 65, to: 115 }])
    const cut = cutSpans(p, findDeadAir(p, m.ears), m.ears)
    expect(places(cut)).toEqual([['talk', 0, 0, 65, 0], ['talk', 0, 65, 65, 115]])
    expect(findDeadAir(cut, m.ears)).toEqual([])
    expect(wordsPlayed(cut, m.ears)).toEqual(wordsPlayed(p, m.ears))
  })

  it('cuts a connected voice and the picture together, and leaves the music whole', () => {
    const m = make([
      file('broll', 20), file('voice_1', 6, { kind: 'audio', db: twoLines() }),
      file('song', 30, { kind: 'audio', db: () => -30, name: 'music.wav' }),
    ])
    let p = ops.appendClips(m.p, [m.clip(0, 0, 90), m.clip(0, 200, 90)])
    p = ops.connectClip(p, m.clip(1), 0, -1)
    p = ops.connectClip(p, m.clip(2, 0, 180), 0, -2)
    const song = ops.placeAll(p).find(c => c.clip.assetId === 'song')!.clip.id
    p = setKeys(p, song, 'volumeDb', [{ frame: 0, value: -12 }, { frame: 130, value: -3 }])
    expect(findDeadAir(p, m.ears)).toEqual([{ from: 65, to: 115 }])
    const cut = cutSpans(p, findDeadAir(p, m.ears), m.ears)
    expect(ops.projectDuration(cut)).toBe(130)
    const all = ops.placeAll(cut)
    expect(all.filter(c => c.clip.assetId === 'voice_1').map(c => [c.at, c.clip.duration, c.clip.start])).toEqual([[0, 65, 0], [65, 65, 115]])
    expect(all.filter(c => c.lane === 0).map(c => [c.at, c.clip.duration, c.clip.start])).toEqual([[0, 65, 0], [65, 65, 225]])
    const music = all.filter(c => c.clip.assetId === 'song')
    expect(music.map(c => [c.at, c.clip.duration, c.clip.start])).toEqual([[0, 130, 0]])
    // The keyframe after the pause stays on the same word.
    expect(music[0].clip.keys!.volumeDb!.map(k => k.at)).toEqual([0, 80])
  })

  it('does not take music for talking', () => {
    const m = make([file('song', 8, { kind: 'audio', db: s => (s % 4 < 2 ? -12 : -60), name: 'calm music.wav' }), file('broll', 8)])
    const p = ops.connectClip(ops.appendClips(m.p, [m.clip(1)]), m.clip(0), 0, -1)
    expect(findDeadAir(p, m.ears)).toEqual([])
    expect(listen(p, m.ears).covered.includes(1)).toBe(false)
  })

  it('finds the pause in a noisy recording, and gives up when noise is as loud as the words', () => {
    const noisy = make([file('talk', 6, { db: twoLines(-38) })])
    const p = ops.appendClips(noisy.p, [noisy.clip(0)])
    expect(findDeadAir(p, noisy.ears)).toEqual([{ from: 65, to: 115 }])
    const hopeless = make([file('talk', 6, { db: twoLines(-24) })])
    expect(findDeadAir(ops.appendClips(hopeless.p, [hopeless.clip(0)]), hopeless.ears)).toEqual([])
  })

  it('keeps a title that only shows during the pause', () => {
    const m = make([file('talk', 6, { db: twoLines() })])
    let p = ops.appendClips(m.p, [m.clip(0)])
    p = ops.connectClip(p, ops.titleClip(p, 'Wait', {}, 1.5), 68, 1)
    const cut = cutSpans(p, findDeadAir(p, m.ears), m.ears)
    expect(ops.placeAll(cut).find(c => c.clip.kind === 'title')!.clip.duration).toBeGreaterThanOrEqual(30)
  })
})

/** A film with one bad stretch in it. */
const cards = (m: ReturnType<typeof make>, p: Project) => run(findCards(p, m.context))
const lively = (id: string) => file(id, 8, { db: s => -18 + 6 * Math.sin(s * 5) })

describe('best move', () => {
  const check = (m: ReturnType<typeof make>, p: Project, does: RegExp) => {
    const card = cards(m, p).find(c => c.edit && does.test(c.edit.does))
    expect(card, `a card that says ${does}: ${cards(m, p).map(c => c.edit?.does ?? c.advice).join(' / ')}`).toBeTruthy()
    expect(card!.after).toBeGreaterThanOrEqual(card!.before)
    expect(card!.result).toBeTruthy()
    return card!
  }

  it('removes a silent, still stretch', () => {
    const m = make([lively('a'), file('dead', 9, { motion: 0.001, db: () => -90 }), lively('b')])
    const p = ops.appendClips(m.p, [m.clip(0, 0, 60), m.clip(1), m.clip(2, 0, 75)])
    const card = cards(m, p).find(c => c.clipId === p.storyline[1].id)!
    expect(card.mark).toBe('blunder')
    expect(card.edit).toBeTruthy()
    expect(card.markAfter).not.toBe('blunder')
    expect(card.after).toBeGreaterThan(card.before)
  })

  it('takes the title along when it shortens the last picture, and says a thing once', () => {
    const m = make([lively('a'), file('dead', 9, { motion: 0.001, db: () => -90 })])
    let p = ops.appendClips(m.p, [m.clip(0, 0, 60), m.clip(1)])
    p = ops.connectClip(p, ops.titleClip(p, 'The end', {}, 6), 120, 1)
    const all = cards(m, p)
    expect(all.some(c => c.edit)).toBe(true)
    for (const c of all) if (c.result) {
      const picture = c.result.storyline.reduce((n, i) => n + i.duration, 0)
      for (const t of ops.placeAll(c.result)) if (t.clip.title?.text === 'The end') expect(t.at + t.clip.duration, c.edit!.does).toBeLessThanOrEqual(picture)
    }
    expect(all.filter(c => !c.edit && p.storyline.every(i => i.id !== c.clipId))).toEqual([])
  })

  it('cuts the dead air in talking', () => {
    const m = make([file('talk', 12, { motion: 0.02, db: s => (s % 6 < 2 ? -16 + 6 * Math.sin(s * 9) : -90) })])
    const p = ops.appendClips(m.p, [m.clip(0)])
    const card = check(m, p, /dead air/)
    expect(wordsPlayed(card.result!, m.ears)).toEqual(wordsPlayed(p, m.ears))
  })

  it('punches in on a long still shot of someone talking, without losing a word', () => {
    const m = make([lively('a'), file('talk', 14, { motion: 0.002, db: s => -18 + 5 * Math.sin(s * 23) })])
    const p = ops.appendClips(m.p, [m.clip(0, 0, 60), m.clip(1)])
    const card = check(m, p, /zoom|closer/i)
    expect(ops.projectDuration(card.result!)).toBe(ops.projectDuration(p))
    expect(wordsPlayed(card.result!, m.ears)).toEqual(wordsPlayed(p, m.ears))
  })

  it('says what to film when nothing can be cut', () => {
    const m = make([file('dark', 3, { motion: 0, db: () => -90, light: 0 })])
    const p = ops.appendClips(m.p, [m.clip(0)])
    const [card] = cards(m, p)
    expect(card.edit).toBeNull()
    expect(card.advice).toMatch(/film|Film|Record|Open/)
  })

  it('one fix is one undo step, and so is fixing all blunders', () => {
    const m = make([lively('a'), file('dead', 9, { motion: 0.001, db: () => -90 }), lively('b')])
    const p = ops.appendClips(m.p, [m.clip(0, 0, 60), m.clip(1), m.clip(2, 0, 75)])
    useEditor.getState().load(p)
    const card = cards(m, p).find(c => c.edit)!
    useEditor.getState().edit(card.edit!.apply)
    expect(useEditor.getState().past).toHaveLength(1)
    useEditor.getState().undo()
    expect(useEditor.getState().project).toBe(p)
    const fixed = run(fixAll(p, m.context))
    expect(fixed.left).toBe(0)
    expect(fixed.after).toBeGreaterThan(fixed.before)
    useEditor.getState().edit(() => fixed.project)
    expect(useEditor.getState().past).toHaveLength(1)
    useEditor.getState().undo()
    expect(useEditor.getState().project).toBe(p)
  })

  it('never applies to a clip that is gone', () => {
    const m = make([lively('a'), file('dead', 9, { motion: 0.001, db: () => -90 }), lively('b')])
    const p = ops.appendClips(m.p, [m.clip(0, 0, 60), m.clip(1), m.clip(2, 0, 75)])
    const card = cards(m, p).find(c => c.clipId === p.storyline[1].id)!
    const without = ops.deleteClips(p, [card.clipId])
    expect(cards(m, without).some(c => c.clipId === card.clipId)).toBe(false)
  })

  it('refuses edits that lose words or talk too fast', () => {
    const m = make([file('talk', 6, { db: twoLines() })])
    const p = ops.appendClips(m.p, [m.clip(0)])
    const id = p.storyline[0].id
    const before = stateOf(p, m.context)
    expect(objection(before, stateOf(ops.trimClip(p, id, 'end', -60), m.context), m.context)).toMatch(/words|score|blunder/)
    expect(objection(before, stateOf(setSpeed(p, id, 1.6), m.context), m.context)).toBeTruthy()
  })

  /** A small fixed random source, so that a failure can be looked at again. */
  const random = (seed: number) => () => ((seed = (seed * 48271) % 2147483647) / 2147483647)

  it('never lowers the score, makes no new blunder and loses no word, on random films', () => {
    let offered = 0
    for (let seed = 1; seed <= 25; seed++) {
      const r = random(seed)
      const files = Array.from({ length: 4 }, (_, i) => {
        const talk = r() < 0.5, moving = r() < 0.5 ? 0.06 : 0.001, rhythm = 1 + r() * 4, share = r()
        return file(`f${i}`, 4 + Math.round(r() * 12), { motion: moving, db: talk ? s => ((s / rhythm) % 1 < share ? -18 + 5 * Math.sin(s * 7) : -80) : r() < 0.5 ? () => -90 : () => -30 })
      })
      files.push(file('voice', 10, { kind: 'audio', db: s => (s % 3 < 1.6 ? -15 : -70) }))
      const m = make(files, r() < 0.5 ? 1080 : 1920, r() < 0.5 ? 1920 : 1080)
      let p = ops.appendClips(m.p, Array.from({ length: 2 + Math.floor(r() * 6) }, () => m.clip(Math.floor(r() * 4), 0, 30 + Math.floor(r() * 90))))
      if (r() < 0.5) p = ops.connectClip(p, m.clip(4), Math.floor(r() * 60), -1)
      const fixed = run(fixAll(p, m.context))
      const before = gradeProject(p, m.analyses), after = gradeProject(fixed.project, m.analyses)
      expect(after.eval, `seed ${seed}`).toBeGreaterThanOrEqual(before.eval)
      expect(count(after, 'blunder'), `seed ${seed}`).toBeLessThanOrEqual(count(before, 'blunder'))
      const kept = wordsPlayed(fixed.project, m.ears)
      for (const [asset, frames] of wordsPlayed(p, m.ears)) for (const f of frames) expect(kept.get(asset)?.has(f), `seed ${seed} ${asset} ${f}`).toBe(true)
      for (const card of cards(m, p)) if (card.result) {
        offered++
        expect(gradeProject(card.result, m.analyses).eval, `seed ${seed} ${card.edit!.does}`).toBeGreaterThanOrEqual(before.eval)
      }
    }
    expect(offered).toBeGreaterThan(10)
  })

  it('looks at 40 clips quickly, and never holds the thread for long', () => {
    const m = make(Array.from({ length: 40 }, (_, i) => file(`f${i}`, 9, { motion: i % 3 ? 0.001 : 0.06, db: s => (s < 3 ? -18 : i % 2 ? -90 : -20) })))
    const p = ops.appendClips(m.p, Array.from({ length: 40 }, (_, i) => m.clip(i, 0, 150)))
    const search = findCards(p, m.context)
    let worst = 0
    for (let t = performance.now(); !search.next().done; t = performance.now()) worst = Math.max(worst, performance.now() - t)
    expect(worst).toBeLessThan(80)
  })
})

describe('style', () => {
  it('reads a style file and gives tips for calm wide films only', () => {
    const style = parseStyle('{"version":1,"name":"mine","pictureSeconds":[1,2],"endTitleSeconds":4,"extra":"x"}')
    expect(style).toEqual({ version: 1, name: 'mine', pictureSeconds: [1, 2], endTitleSeconds: 4 })
    expect(() => parseStyle('{"name":1}')).toThrow('not a SeEnder style')
    const m = make([lively('a')], 1920, 1080)
    const wide = ops.appendClips(m.p, [m.clip(0)])
    expect(pacingTips(wide).join(' ')).toContain('No title at the end')
    const tall = make([lively('a')])
    expect(pacingTips(ops.appendClips(tall.p, [tall.clip(0)]))).toEqual([])
  })
})

describe('asking', () => {
  it('understands the few requests it says it does, and nothing else', () => {
    expect(understand('Cut the silences')).toEqual({ kind: 'silences' })
    expect(understand('fix the blunders.')).toEqual({ kind: 'blunders' })
    expect(understand('please make it faster')).toEqual({ kind: 'faster' })
    expect(understand('duck the music')).toEqual({ kind: 'duck' })
    expect(understand('what is wrong at 0:12')).toEqual({ kind: 'at', seconds: 12 })
    expect(understand('why ??')).toEqual({ kind: 'why' })
    expect(understand('make me a sandwich')).toBeNull()
    expect(understand('delete everything')).toBeNull()
  })

  it('keeps only named commands with checked arguments from a model, and applies nothing', () => {
    const m = make([lively('a'), file('talk', 6, { db: twoLines() })])
    const p = ops.appendClips(m.p, [m.clip(0, 0, 90), m.clip(1)])
    const ids = p.storyline.map(c => c.id)
    const answer = readAnswer(`Sure: {"say":"Tighter.","commands":[
      {"name":"delete","clip":2},
      {"name":"trim","clip":1,"edge":"end","seconds":1},
      {"name":"trim","clip":7,"edge":"end","seconds":1},
      {"name":"speed","clip":1,"rate":9},
      {"name":"add_title","clip":1,"words":"Buy my course"},
      {"name":"run_shell","clip":1}]}`, p, ids, m.context)
    expect(answer.say).toBe('Tighter.')
    expect(answer.proposals.map(x => x.does)).toEqual(['Delete clip 2, “talk”', 'Take 1 s off the end of clip 1, “a”'])
    expect(answer.refused).toBe(4)
    const [lose, trim] = answer.proposals
    expect(check(p, lose, m.context)!.warning).toBeTruthy()
    expect(check(p, trim, m.context)!.result.storyline[0].duration).toBe(60)
    // The clip changed since: the proposal is gone, not applied to what is there now.
    expect(check(ops.trimClip(p, ids[0], 'end', -10), trim, m.context)).toBeNull()
    expect(readAnswer('not json', p, ids, m.context)).toEqual({ say: 'not json', proposals: [], refused: 0 })
  })

  it('ducks the music under the talking, and only there', () => {
    const steady: Sound = s => -20 + 0.4 * Math.sin(s * 2)
    const m = make([file('talk', 12, { db: twoLines() }), file('song', 12, { kind: 'audio', db: steady })])
    let p = ops.appendClips(m.p, [m.clip(0)])
    p = ops.connectClip(p, m.clip(1) as never, 0, -1)
    const context = { ...m.context, choices: { talk: true, song: false } }
    const ducked = duckMusic(p, context)
    const keys = ops.placeAll(ducked).find(c => c.clip.assetId === 'song')!.clip.keys!.volumeDb!
    expect(Math.min(...keys.map(k => k.value))).toBeCloseTo(-11)
    expect(Math.max(...keys.map(k => k.value))).toBeCloseTo(0)
    expect(ops.placeAll(ducked).find(c => c.clip.assetId === 'talk')!.clip.keys).toBeUndefined()
  })

  it('explains a moment in plain words', () => {
    const m = make([lively('a'), file('dead', 9, { motion: 0.001, db: () => -90 })])
    const p = ops.appendClips(m.p, [m.clip(0, 0, 60), m.clip(1)])
    expect(explain(p, gradeProject(p, m.analyses), { seconds: 5 })).toMatch(/“dead” at 00:02.*marked \?\?.*dead air/)
  })
})
