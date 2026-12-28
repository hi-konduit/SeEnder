/** How a clip is divided up, for the page and for the painter of moving timelines. */
import type { Asset, Clip } from '../core/types'

export const NAME_H = 14
export const BAR_H = 12
/** Narrower than this a clip shows no picture: there is nothing to see, only work. */
export const NARROW = 14

export function shapeOf(clip: Clip, asset: Asset | undefined, h: number) {
  const compound = clip.kind === 'compound' && clip.use !== 'audio'
  const picture = (!!asset?.hasVideo && clip.use !== 'audio') || compound
  const sound = !!asset?.hasAudio && clip.use !== 'video'
  const kind = clip.kind === 'gap' || clip.kind === 'title' || clip.kind === 'compound' ? clip.kind : picture || (!sound && asset?.hasVideo) ? 'video' : 'audio'
  // A retimed clip carries its speed bar on top. A low lane has no room for both: the bar stands in for the name.
  const bar = clip.retime ? BAR_H : 0
  const named = !bar || h >= 50
  const top = bar + (named ? NAME_H : 0)
  const inner = h - top - 2
  const waveH = !sound ? 0 : picture ? Math.round(inner * 0.34) : inner
  return { compound, kind, bar, named, top, inner, waveH, filmH: picture ? inner - waveH : 0 } as const
}
