/** Everything that decodes or encodes: waveforms, thumbnails, measurements, the player and the web export. */
import type { AssetAnalysis, ExportOptions, ExportResult, Peaks, Progress } from '../core/contracts'
import type { Asset, Project } from '../core/types'

const todo = () => { throw new Error('not built yet') }
export const getPeaks = (_a: Asset): Promise<Peaks | null> => todo()
/** A small picture of the source at a time, cached. */
export const getThumbnail = (_a: Asset, _seconds: number, _height: number): Promise<ImageBitmap | null> => todo()
export const analyzeAsset = (_a: Asset): Promise<AssetAnalysis> => todo()
/** Uses platform.exportNative when there is one, otherwise WebCodecs. */
export const exportMovie = (_p: Project, _o: ExportOptions, _progress: Progress, _signal: AbortSignal): Promise<ExportResult> => todo()
export { Viewer } from './Viewer'
