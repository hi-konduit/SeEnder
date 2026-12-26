/** Shared by the FCPXML tests: the Apple DTD check and "same project" with ids left out. */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Clip, Project, Rational, StoryItem } from '../src/core/types'

export const DTD = resolve(__dirname, 'fixtures/FCPXMLv1_11.dtd')
const dtdReady = existsSync(DTD)
const xmllint = spawnSync('xmllint', ['--version'], { encoding: 'utf8' })
const lintReady = !xmllint.error && xmllint.status !== null
export const canValidate = dtdReady && lintReady
if (!dtdReady) console.warn(`[fcpxml] DTD validation skipped: ${DTD} is missing (it is gitignored; see tests/fixtures).`)
if (!lintReady) console.warn('[fcpxml] DTD validation skipped: xmllint is not installed.')

export const RATES: [string, Rational][] = [
  ['30', { num: 30, den: 1 }],
  ['29.97', { num: 30000, den: 1001 }],
]

/** Runs xmllint with the Apple DTD. Throws with xmllint's own message when the XML is not valid. */
export function validate(xml: string): void {
  const dir = mkdtempSync(join(tmpdir(), 'seender-fcpxml-'))
  try {
    const file = join(dir, 'check.fcpxml')
    writeFileSync(file, xml, 'utf8')
    const r = spawnSync('xmllint', ['--noout', '--dtdvalid', DTD, file], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`xmllint: ${r.stderr || r.stdout}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Numbers as the file keeps them: six decimals. */
const r6 = (x: number): number => Math.round(x * 1e6) / 1e6
const round = (v: unknown): unknown => {
  if (typeof v === 'number') return r6(v)
  if (Array.isArray(v)) return v.map(round)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, round(x)]))
  return v
}

/**
 * What a project means, with ids left out and asset ids replaced by names. Two projects with the same shape are the
 * same timeline: clips, their order, what hangs on them, keyframes, speed, colour, EQ, compounds and LUTs.
 */
export function shape(p: Project): unknown {
  const nameOf = (id?: string) => (id === undefined ? undefined : p.assets[id]?.name)
  const clip = (c: Clip, seen: Set<string>): unknown => {
    const compound = c.compoundId && p.compounds?.[c.compoundId]
    return round({
      kind: c.kind,
      name: c.name,
      asset: nameOf(c.assetId),
      start: c.start,
      duration: c.duration,
      enabled: c.enabled,
      use: c.use,
      volumeDb: c.volumeDb,
      fadeIn: c.fadeIn,
      fadeOut: c.fadeOut,
      opacity: c.opacity,
      transform: c.transform,
      title: c.title,
      keys: c.keys,
      retime: c.retime,
      color: c.color,
      eq: c.eq,
      compound: compound && !seen.has(c.compoundId!) ? items(compound.storyline, new Set([...seen, c.compoundId!])) : undefined,
    })
  }
  const items = (list: StoryItem[], seen: Set<string>): unknown[] => list.map(i => ({
    ...(clip(i, seen) as object),
    transition: i.transition,
    connected: i.connected.map(c => ({ ...(clip(c, seen) as object), lane: c.lane, offset: c.offset })),
  }))
  return {
    fps: p.settings.fps,
    size: [p.settings.width, p.settings.height],
    storyline: items(p.storyline, new Set()),
    markers: p.markers.map(m => ({ frame: m.frame, name: m.name })),
    luts: Object.values(p.luts ?? {}).map(l => ({ name: l.name, size: l.size, data: l.data })),
  }
}
