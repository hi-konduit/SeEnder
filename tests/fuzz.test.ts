/** Random edits, many of them, and the rules every project keeps after each one. A failure names its seed and its steps. */
import { describe, expect, it } from 'vitest'
import * as ops from '../src/core/ops'
import type { Project } from '../src/core/types'
import { exportFcpxml, importFcpxml } from '../src/fcpxml'
import { play } from './play'
// @ts-expect-error plain JavaScript, shared with the testers that run in a browser
import { broken as check } from './qa/rules.mjs'
const broken = check as (p: Project) => string[]

/** Where everything is. Final Cut XML wants storyline under every clip, so a gap at the very end may be new. */
const shape = (p: Project) => ops.placeAll(p).filter(c => c.clip.kind !== 'gap' || c.clip.id !== p.storyline.at(-1)?.id).map(c => `${c.lane} ${c.at}+${c.clip.duration} ${c.clip.kind}`).sort()

describe('random edits', () => {
  const SEEDS = Number(process.env.SEENDER_FUZZ ?? 150)
  it('never break the rules of a project', () => {
    const found = new Map<string, string>()
    for (let seed = 1; seed <= SEEDS; seed++) {
      const steps: string[] = []
      try {
        let before = 3
        play(seed, 40, (p, step) => {
          steps.push(step)
          const wrong = broken(p), now = ops.placeAll(p).filter(c => c.clip.kind !== 'gap').length
          // Moving clips about neither loses one nor makes one.
          if (['drag', 'story', 'lane', 'slip', 'roll'].includes(step) && before && now !== before) wrong.push(`${before} clips became ${now}`)
          before = now
          if (wrong.length) throw new Error(wrong[0])
        })
      } catch (e) {
        const text = (e as Error).message, kind = `${steps.at(-1)}: ${text.replace(/"[^"]*"|-?[\d.]+/g, '#')}`
        if (!found.has(kind)) found.set(kind, `seed ${seed} step ${steps.length}: ${text}`)
      }
    }
    expect([...found].map(([k, v]) => `${k}  [${v}]`)).toEqual([])
  })
  it('come back from Final Cut XML at the same places', () => {
    const found: string[] = []
    for (let seed = 1; seed <= SEEDS / 2; seed++) {
      let last!: Project
      const steps: string[] = []
      play(seed, 14, (p, s) => { last = p; steps.push(s) })
      if (broken(last).length || !last.storyline.length) continue
      try {
        const back = importFcpxml(exportFcpxml(last).xml).project
        const a = shape(last), b = shape(back)
        if (JSON.stringify(a) !== JSON.stringify(b)) found.push(`seed ${seed}: lost ${a.filter(x => !b.includes(x)).slice(0, 3)} / new ${b.filter(x => !a.includes(x)).slice(0, 3)}`)
        else if (broken(back).length) found.push(`seed ${seed}: ${broken(back)[0]}`)
      } catch (e) { found.push(`seed ${seed}: ${(e as Error).message}`) }
    }
    expect(found).toEqual([])
  })
})
