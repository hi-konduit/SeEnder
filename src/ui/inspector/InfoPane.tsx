import { assetFrames } from '../../core/ops'
import { fpsOf, timecode, toFrames } from '../../core/time'
import type { Clip, Project } from '../../core/types'
import { renameCompound } from '../clipActions'
import { fpsLabel, sizeText } from '../logic'

export function InfoPane({ clip, project }: { clip: Clip; project: Project }) {
  const fps = project.settings.fps
  const asset = clip.assetId ? project.assets[clip.assetId] : undefined
  const kind = clip.kind === 'compound' ? 'Compound clip' : clip.kind === 'title' ? 'Title' : clip.kind === 'gap' ? 'Gap' : asset ? { video: 'Video', audio: 'Sound', image: 'Still' }[asset.kind] : 'Media'
  const rows: [string, string][] = [
    ...(clip.kind === 'compound' ? [] : [['Name', clip.name] as [string, string]]),
    ['Kind', kind],
    ['Length', `${timecode(clip.duration, fps)}  (${(clip.duration / fpsOf(fps)).toFixed(2)} s, ${clip.duration} frames)`],
  ]
  if (asset) {
    rows.push(
      ['Source', asset.name],
      ['Where', asset.path ?? 'Copied into SeEnder storage'],
      ['Start in source', kind === 'Still' ? '—' : timecode(clip.start, fps)],
      ['Source length', asset.kind === 'image' ? 'Still' : `${timecode(toFrames(asset.seconds, fps), fps)}  (${assetFrames(asset, fps)} frames)`],
    )
    if (asset.hasVideo && asset.width && asset.height) rows.push(['Picture', `${asset.width} × ${asset.height}${asset.fps ? `, ${fpsLabel(asset.fps)} fps` : ''}`])
    if (asset.hasAudio) rows.push(['Sound', `${asset.audioChannels ?? '?'} channels, ${asset.audioRate ?? '?'} Hz`])
    rows.push(['File size', sizeText(asset.size)], ['Codec', 'Not recorded by this version'])
  }
  return (
    <dl className="info">
      {clip.kind === 'compound' && (
        <div className="info-row">
          <dt>Name</dt>
          <dd>
            <input key={`${clip.id}:${clip.name}`} className="field" aria-label="Compound clip name" defaultValue={clip.name}
              onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
              onBlur={e => renameCompound(clip.id, e.currentTarget.value)} />
          </dd>
        </div>
      )}
      {rows.map(([k, v]) => <div className="info-row" key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
    </dl>
  )
}

