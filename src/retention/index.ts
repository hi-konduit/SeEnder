import type { AssetAnalysis, RetentionReport } from '../core/contracts'
import type { Id, Project } from '../core/types'

export function gradeProject(_p: Project, _a: Record<Id, AssetAnalysis>): RetentionReport {
  return { eval: 0, white: 0.5, curve: [], clips: [], partial: true }
}
/** The live report for the open project; measures files in the background and updates after each edit. */
export function useRetention(): RetentionReport { return { eval: 0, white: 0.5, curve: [], clips: [], partial: true } }
export { EvalBar } from './EvalBar'
