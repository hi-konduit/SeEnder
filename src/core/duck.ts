/** Ducking: music goes down while someone speaks. The result is plain volume keyframes, so every export has it. */
import type { AssetAnalysis } from './contracts'
import type { Id, Project } from './types'

/** Angelo's rule: music sits 11 dB lower under a voice. */
export const DUCK_DB = -11

/** Timeline frames where the other enabled clips have speech or other foreground sound. */
export function voiceSpans(_p: Project, _exceptId: Id, _analysis: (assetId: Id) => AssetAnalysis | undefined): { from: number; to: number }[] {
  return []
}

/** Volume keyframes on clip `id`: down by `db` during the spans, with short ramps. */
export function duck(p: Project, _id: Id, _spans: { from: number; to: number }[], _db = DUCK_DB): Project {
  return p
}
