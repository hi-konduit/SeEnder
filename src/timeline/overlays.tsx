/** What lies on top of a clip: its speed bar, its keyframes and its volume line. */
import { memo } from 'react'
import { valueAt } from '../core/animate'
import { speedParts } from '../core/retime'
import type { Clip } from '../core/types'
import { clipRate, dbHeight, keyFrames, speedKind, speedLabel, VIDEO_PROPS } from '../ui/controls'

/** Final Cut's colours: green normal, orange slow, blue fast, red hold. Its right end is dragged to change the speed. */
export function SpeedBar({ clip, w, ppf }: { clip: Clip; w: number; ppf: number }) {
  return (
    <div className="tl-speed">
      {speedParts(clip).map(s => {
        const width = (s.to - s.from) * ppf
        const text = speedLabel(s.rate)
        return (
          <span key={s.from} className={speedKind(s.rate)} style={{ left: s.from * ppf, width }} title={`${text}${s.rate < 0 ? ', backwards' : ''}`}>
            {width > text.length * 6 + 4 ? text : ''}
          </span>
        )
      })}
      {w >= 16 && <i className="tl-stretch" data-stretch title={`Drag to change the speed (${speedLabel(clipRate(clip))})`} />}
    </div>
  )
}

interface KeyLayerProps {
  clip: Clip
  ppf: number
  from: number
  span: number
  /** Where the picture ends, 0 when the clip shows none. */
  filmBottom: number
  waveTop: number
  waveH: number
  pickedAt: number | null
  pickedVolume: boolean
}

/** Diamonds for the picture's keyframes, and the volume line with its own. Only on selected clips. */
export const KeyLayer = memo(function KeyLayer({ clip, ppf, from, span, filmBottom, waveTop, waveH, pickedAt, pickedVolume }: KeyLayerProps) {
  const y = (frame: number) => waveTop + 1 + (1 - dbHeight(valueAt(clip, 'volumeDb', frame))) * (waveH - 2)
  const sound = clip.keys?.volumeDb ? keyFrames(clip, ['volumeDb']) : []
  let line = ''
  if (waveH > 0 && span >= 1) {
    const xs = new Set<number>()
    for (let x = from; x < from + span; x += 4) xs.add(x)
    xs.add(from + span)
    // A held value jumps: a point just before each keyframe keeps the step square.
    for (const f of sound) for (const x of [f * ppf - 0.1, f * ppf]) if (x >= from && x <= from + span) xs.add(x)
    line = [...xs].sort((a, b) => a - b).map(x => `${x},${y(x / ppf).toFixed(2)}`).join(' ')
  }
  const picked = (frame: number, volume: boolean) => pickedAt === clip.start + frame && pickedVolume === volume ? ' picked' : ''
  return (
    <>
      {line && (
        <svg className="tl-volume" data-testid="volume-line">
          <polyline className="hit" data-vol points={line}><title>{`Volume ${valueAt(clip, 'volumeDb', 0).toFixed(1)} dB. Drag to change, Alt-click to add a keyframe.`}</title></polyline>
          <polyline className="seen" points={line} />
        </svg>
      )}
      {filmBottom > 0 && keyFrames(clip, VIDEO_PROPS).map(f => (
        <i key={f} className={`tl-key${picked(f, false)}`} data-key={f} title="Keyframe: drag to move, Delete to remove" style={{ left: f * ppf, top: filmBottom - 6 }} />
      ))}
      {waveH > 0 && sound.map(f => (
        <i key={`v${f}`} className={`tl-key${picked(f, true)}`} data-key={f} data-volume title={`${valueAt(clip, 'volumeDb', f).toFixed(1)} dB`} style={{ left: f * ppf, top: y(f) }} />
      ))}
    </>
  )
})
