/** Edits judged by what the film shows and sounds like: cutting, grouping and the like must not change a frame they do not mean to. */
import { describe, expect, it } from 'vitest'
import * as craft from '../src/core/craft'
import * as ops from '../src/core/ops'
import type { Clip, Project, StoryItem } from '../src/core/types'
import { exportFcpxml, importFcpxml } from '../src/fcpxml'
import { filmOf, firstDifference } from './film'
import { play } from './play'

const SEEDS = Number(process.env.SEENDER_FUZZ ?? 60), FIRST = Number(process.env.SEENDER_FIRST ?? 1)

/** Run `check` on many random films; every kind of failure once, with its seed. */
function everyFilm(steps: number, check: (p: Project, r: () => number) => string | null) {
  const found = new Map<string, string>()
  for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
    let last!: Project
    play(seed, steps, p => { last = p })
    if (!last.storyline.length || ops.projectDuration(last) > 3000) continue
    let k = seed * 7919
    const r = () => { k = (k * 1664525 + 1013904223) >>> 0; return k / 2 ** 32 }
    const wrong = check(last, r)
    if (wrong) { const kind = wrong.replace(/-?[\d.]+/g, '#').slice(0, 40); if (!found.has(kind)) found.set(kind, `seed ${seed}: ${wrong}`) }
  }
  return [...found.values()]
}
/** Without dissolves, and without fades when asked, inside compounds too: cutting through those is a change of its own. */
function plainly(p: Project, fades = false): Project {
  const bare = <T extends Clip>(c: T): T => (fades ? c : { ...c, fadeIn: 0, fadeOut: 0 })
  const line = (items: StoryItem[]) => items.map(({ transition: _, ...i }) => ({ ...bare(i as StoryItem), connected: i.connected.map(bare) }))
  return { ...p, storyline: line(p.storyline), compounds: Object.fromEntries(Object.entries(p.compounds ?? {}).map(([id, c]) => [id, { ...c, storyline: line(c.storyline) }])) }
}
const pick = <T>(a: T[], r: () => number) => a[Math.floor(r() * a.length)]

describe('edits that must not change the film', () => {
  it('a cut', () => {
    expect(everyFilm(14, (p, r) => {
      const at = Math.floor(r() * ops.projectDuration(p))
      const c = r() < 0.5 ? pick(ops.placeAll(p), r) : undefined
      // A cut inside a dissolve ends it, and a cut inside a fade ends the ramp: those are changes of their own.
      const plain = plainly(p)
      return firstDifference(filmOf(plain), filmOf(ops.blade(plain, at, c?.clip.id)))
    })).toEqual([])
  })
  it('a compound clip, made and broken apart', () => {
    expect(everyFilm(14, (p, r) => {
      // Dissolves into a compound are cut to fit, so they are left out here.
      const plain = plainly(p, true)
      const ids = [pick(ops.placeAll(plain), r).clip.id, pick(ops.placeAll(plain), r).clip.id]
      const g = craft.groupClips(plain, ids)
      if (!g.id) return null
      // Connected clips with another one between them cannot all keep their place in the pile.
      const made = ops.findPlaced(g.project, g.id)!
      const mine = ops.placeAll(plain).filter(c => ids.includes(c.clip.id) && c.lane), rest = ops.placeAll(plain).filter(c => !ids.includes(c.clip.id) && c.lane && c.at < made.at + made.clip.duration && made.at < c.at + c.clip.duration)
      if (made.lane && (new Set(mine.map(c => Math.sign(c.lane))).size > 1 || rest.some(c => mine.some(m => Math.abs(m.lane) >= Math.abs(c.lane)) && mine.some(m => Math.abs(m.lane) <= Math.abs(c.lane))))) return null
      const before = filmOf(plain)
      const wrong = firstDifference(before, filmOf(g.project))
      if (wrong) return `made: ${wrong}`
      const back = firstDifference(before, filmOf(craft.ungroupClip(g.project, g.id)))
      return back && `broken apart: ${back}`
    })).toEqual([])
  })
  it('a compound clip, trimmed and broken apart', () => {
    expect(everyFilm(14, (p, r) => {
      const plain = plainly(p)
      const g = craft.groupClips(plain, [pick(ops.placeAll(plain), r).clip.id, pick(ops.placeAll(plain), r).clip.id])
      if (!g.id) return null
      const d = ops.findPlaced(g.project, g.id)!.clip.duration
      const q = ops.trimClip(ops.trimClip(g.project, g.id, 'start', Math.floor(r() * d * 0.6)), g.id, 'end', -Math.floor(r() * d * 0.3))
      return firstDifference(filmOf(q), filmOf(craft.ungroupClip(q, g.id)))
    })).toEqual([])
  })
  it('a trip through Final Cut XML', () => {
    expect(everyFilm(14, p => firstDifference(filmOf(p), filmOf(importFcpxml(exportFcpxml(p).xml).project)))).toEqual([])
  })
  it('a second trip, after more edits on what came in', () => {
    expect(everyFilm(10, (p, r) => {
      let q = importFcpxml(exportFcpxml(p).xml).project
      play(Math.floor(r() * 1e6), 8, x => { q = x }, q)
      return ops.projectDuration(q) > 3000 ? null : firstDifference(filmOf(q), filmOf(importFcpxml(exportFcpxml(q).xml).project))
    })).toEqual([])
  })
})

describe('edits that change one place only', () => {
  it('a roll leaves everything outside the two clips alone', () => {
    expect(everyFilm(14, (p, r) => {
      const plain = plainly(p)
      const i = Math.floor(r() * plain.storyline.length)
      const at = ops.startOf(plain, i), q = craft.rollEdit(plain, plain.storyline[i].id, Math.floor(r() * 80) - 40)
      if (q === plain) return null
      const cut = at + plain.storyline[i].duration, now = at + q.storyline[i].duration
      const a = filmOf(plain), b = filmOf(q)
      return firstDifference(a, b, 0, Math.min(cut, now)) ?? firstDifference(a, b, Math.max(cut, now))
    })).toEqual([])
  })
  it('a slip leaves everything outside the clip alone', () => {
    expect(everyFilm(14, (p, r) => {
      const plain = plainly(p)
      const c = pick(ops.placeAll(plain), r)
      const a = filmOf(plain), b = filmOf(craft.slipClip(plain, c.clip.id, Math.floor(r() * 80) - 40))
      return firstDifference(a, b, 0, c.at) ?? firstDifference(a, b, c.at + c.clip.duration)
    })).toEqual([])
  })
  it('a trimmed end leaves what is before it alone, and moves what is after it', () => {
    expect(everyFilm(14, (p, r) => {
      const plain = plainly(p)
      const i = Math.floor(r() * plain.storyline.length), c = plain.storyline[i]
      const q = ops.trimClip(plain, c.id, 'end', Math.floor(r() * 80) - 40)
      return firstDifference(filmOf({ ...plain, storyline: plain.storyline.map(x => ({ ...x, connected: [] })) }), filmOf({ ...q, storyline: q.storyline.map(x => ({ ...x, connected: [] })) }),
        0, ops.startOf(plain, i) + Math.min(c.duration, q.storyline[i].duration))
    })).toEqual([])
  })
})

describe('dissolves', () => {
  it('always have the spare source they need', () => {
    const found = new Map<string, string>()
    for (let seed = FIRST; seed < FIRST + SEEDS * 2; seed++) play(seed, 40, (p, step) => {
      p.storyline.forEach((a, i) => {
        if (!a.transition) return
        const b = p.storyline[i + 1], half = a.transition.duration / 2
        const after = ops.spareAfter(p, a), before = ops.spareBefore(p, b)
        if (after < half || before < half) if (!found.has(step)) found.set(step, `seed ${seed}, ${step}: a dissolve of ${half * 2} has ${after} after and ${before} before`)
      })
    })
    expect([...found.values()]).toEqual([])
  })
})
