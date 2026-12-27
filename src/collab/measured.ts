/**
 * What the person with the original file measured, for people who only have the light copy. A light copy is encoded again, so
 * measuring it gives slightly other numbers and another score for the same film.
 */
import type * as Y from 'yjs'
import type { AssetAnalysis } from '../core/contracts'
import type { Id } from '../core/types'

const ROWS = ['loudness', 'motion', 'brightness'] as const
type Packed = { perSecond: number } & Record<(typeof ROWS)[number], Uint8Array>

export const sharedAnalyses = (doc: Y.Doc) => doc.getMap<Packed>('measured')

const bytes = (row: Float32Array) => new Uint8Array(row.buffer, row.byteOffset, row.byteLength).slice()

export function shareAnalysis(doc: Y.Doc, a: AssetAnalysis) {
  const map = sharedAnalyses(doc)
  if (!map.has(a.assetId)) map.set(a.assetId, { perSecond: a.perSecond, loudness: bytes(a.loudness), motion: bytes(a.motion), brightness: bytes(a.brightness) })
}

/** The shared measurements of these files, or of all. What cannot be read is left out: that file is measured here. */
export function readAnalyses(doc: Y.Doc, ids: Iterable<Id> = sharedAnalyses(doc).keys()): AssetAnalysis[] {
  return [...ids].flatMap(assetId => {
    const p = sharedAnalyses(doc).get(assetId)
    if (!p || !(p.perSecond > 0) || ROWS.some(k => !(p[k] instanceof Uint8Array) || p[k].length % 4)) return []
    // Copied, because the bytes that arrived may start anywhere in their buffer.
    const row = (k: (typeof ROWS)[number]) => new Float32Array(p[k].slice().buffer)
    return [{ assetId, perSecond: p.perSecond, loudness: row('loudness'), motion: row('motion'), brightness: row('brightness') }]
  })
}
