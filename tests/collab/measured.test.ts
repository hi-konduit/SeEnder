import { expect, it } from 'vitest'
import * as Y from 'yjs'
import { readAnalyses, shareAnalysis, sharedAnalyses } from '../../src/collab/measured'

const row = (n: number, f: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i))

it('measurements reach the others exactly, and the first ones stay', () => {
  const a = new Y.Doc(), b = new Y.Doc()
  const one = { assetId: 'film', perSecond: 5, loudness: row(7, i => -90 + i / 3), motion: row(7, i => i / 11), brightness: row(7, i => 1 / (i + 1)) }
  // Part of a longer buffer, and no sound.
  const two = { assetId: 'mute', perSecond: 5, loudness: new Float32Array(0), motion: row(9, i => i / 7).subarray(2, 6), brightness: row(4, () => 0.3) }
  shareAnalysis(a, one)
  shareAnalysis(a, two)
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  expect(readAnalyses(b)).toEqual([one, two])
  shareAnalysis(b, { ...one, motion: row(7, () => 0) })
  expect(readAnalyses(b, ['film', 'unknown'])).toEqual([one])
})

it('leaves out measurements that cannot be read', () => {
  const doc = new Y.Doc()
  const good = new Uint8Array(4)
  sharedAnalyses(doc).set('cut', { perSecond: 5, loudness: good, motion: new Uint8Array(3), brightness: good })
  sharedAnalyses(doc).set('empty', {} as never)
  expect(readAnalyses(doc)).toEqual([])
})
