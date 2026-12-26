import type { Asset, Project } from '../core/types'
import { exportProject } from './export'
import { importProject } from './import'

export interface FcpxmlExport { xml: string; notes: string[] }
export interface FcpxmlImport {
  project: Project
  /** Media the file asks for, by asset id, so the app can ask for the real files. */
  wanted: { assetId: string; src: string }[]
  /** Plain sentences about what could not be carried over. */
  notes: string[]
}
/** src: where Final Cut finds each file. Default: "Original Media/<name>", as in a .fcpxmld bundle. */
export function exportFcpxml(p: Project, src?: (a: Asset) => string): FcpxmlExport {
  return exportProject(p, src)
}
export function importFcpxml(xml: string): FcpxmlImport {
  return importProject(xml)
}
