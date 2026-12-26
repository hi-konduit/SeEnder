import type { Asset, Project } from '../core/types'

export interface FcpxmlExport { xml: string; notes: string[] }
export interface FcpxmlImport {
  project: Project
  /** Media the file asks for, by asset id, so the app can ask for the real files. */
  wanted: { assetId: string; src: string }[]
  /** Plain sentences about what could not be carried over. */
  notes: string[]
}
/** src: where Final Cut finds each file. Default: "Original Media/<name>", as in a .fcpxmld bundle. */
export function exportFcpxml(_p: Project, _src?: (a: Asset) => string): FcpxmlExport { throw new Error('not built yet') }
export function importFcpxml(_xml: string): FcpxmlImport { throw new Error('not built yet') }
