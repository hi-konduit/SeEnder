import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { assetFrames } from '../core/ops'
import { useEditor } from '../core/store'
import { timecode, toFrames } from '../core/time'
import type { Asset, Rational } from '../core/types'
import { getThumbnail } from '../media'
import { addTitle, importFiles, markAtSkim, placeAsset } from './actions'
import { ASSET_DRAG_TYPE, filterAssets, isTypingTarget, skimFraction, TITLE_PRESETS, type KindFilter } from './logic'
import { Icon } from './icons'
import { messageOf } from './autosave'
import { useUi } from './uiState'
import './Browser.css'

const THUMB_HEIGHT = 180

/** The left panel: media and titles. E, W, Q, I and O act on the selected media, the way Final Cut does. */
export function Browser() {
  useBrowserKeys()
  const tab = useUi(s => s.browserTab)
  const drawer = useUi(s => s.drawer)
  return (
    <section className={`browser ${drawer === 'browser' ? 'drawer-open' : ''}`} aria-label="Browser">
      <div className="browser-head">
        <div className="seg" aria-label="Browser tabs">
          <button aria-pressed={tab === 'media'} onClick={() => useUi.setState({ browserTab: 'media' })}>Media</button>
          <button aria-pressed={tab === 'titles'} onClick={() => useUi.setState({ browserTab: 'titles' })}>Titles</button>
        </div>
        <span className="grow" />
        <button className="icon-btn" aria-label="Import media" title="Import media" onClick={() => void importFiles()}>
          <Icon name="import" label="Import media" />
        </button>
        <button className="icon-btn drawer-close" aria-label="Close browser" title="Close" onClick={() => useUi.setState({ drawer: null })}>
          <Icon name="close" label="Close browser" />
        </button>
      </div>
      {tab === 'media' ? <MediaPane /> : <TitlesPane />}
    </section>
  )
}

function useBrowserKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target) || useUi.getState().dialog) return
      const selected = useUi.getState().selectedAsset
      switch (e.key.toLowerCase()) {
        case 'e': return placeAsset('append', selected)
        case 'w': return placeAsset('insert', selected)
        case 'q': return placeAsset('connect', selected)
        case 'i': return markAtSkim('in')
        case 'o': return markAtSkim('out')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

function MediaPane() {
  const project = useEditor(s => s.project)
  const query = useUi(s => s.query)
  const kind = useUi(s => s.kind)
  const selected = useUi(s => s.selectedAsset)
  const all = Object.values(project.assets)
  const shown = filterAssets(all, query, kind)
  const sel = selected && project.assets[selected] ? selected : null
  const fps = project.settings.fps

  return (
    <>
      <div className="browser-tools">
        <input className="field grow" type="search" placeholder="Search" aria-label="Filter by name" value={query}
          onChange={e => useUi.setState({ query: e.target.value })} />
        <select className="field" aria-label="Kind" value={kind} onChange={e => useUi.setState({ kind: e.target.value as KindFilter })}>
          <option value="all">All</option>
          <option value="video">Video</option>
          <option value="audio">Audio</option>
          <option value="image">Stills</option>
        </select>
      </div>

      {all.length === 0 ? (
        <div className="media-empty">
          <p>No media yet. Drop video, sound or pictures anywhere in this window, or</p>
          <button className="btn" onClick={() => void importFiles()}><Icon name="import" />Import media</button>
        </div>
      ) : shown.length === 0 ? (
        <div className="media-empty dim">No media matches “{query}”.</div>
      ) : (
        <div className="media-grid" aria-label="Media">
          {shown.map(a => <MediaTile key={a.id} asset={a} fps={fps} selected={a.id === sel} />)}
        </div>
      )}

      <div className="browser-actions">
        <button className="btn" disabled={!sel} title="Append to the end of the film (E)" onClick={() => placeAsset('append', sel)}>
          Append<kbd>E</kbd>
        </button>
        <button className="btn" disabled={!sel} title="Insert at the playhead (W)" onClick={() => placeAsset('insert', sel)}>
          Insert<kbd>W</kbd>
        </button>
        <button className="btn" disabled={!sel} title="Connect at the playhead (Q)" onClick={() => placeAsset('connect', sel)}>
          Connect<kbd>Q</kbd>
        </button>
      </div>
    </>
  )
}

/** One thumbnail. Move the pointer across it to skim; press I or O to mark the range you skim to. */
function MediaTile({ asset, fps, selected }: { asset: Asset; fps: Rational; selected: boolean }) {
  const [hover, setHover] = useState<number | null>(null)
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const marks = useUi(s => s.marks[asset.id])
  // Quantised so that a moving pointer asks for a new picture only every tenth of a second.
  const at = hover === null ? 0 : Math.round(hover * asset.seconds * 10) / 10
  const total = assetFrames(asset, fps)
  const isAudio = asset.kind === 'audio'

  useEffect(() => {
    if (isAudio) return
    let alive = true
    Promise.resolve()
      .then(() => getThumbnail(asset, at, THUMB_HEIGHT))
      .then(
        bmp => { if (alive) { setBitmap(bmp); setError(bmp ? null : 'No picture for this frame') } },
        e => { if (alive) setError(messageOf(e)) },
      )
    return () => { alive = false }
    // The asset id and the time are what the picture depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id, at, isAudio])

  useEffect(() => {
    const c = canvas.current
    const ctx = c?.getContext('2d')
    if (!c || !ctx || !bitmap) return
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, c.width, c.height)
    const k = Math.min(c.width / bitmap.width, c.height / bitmap.height)
    const w = bitmap.width * k, h = bitmap.height * k
    ctx.drawImage(bitmap, (c.width - w) / 2, (c.height - h) / 2, w, h)
  }, [bitmap])

  const onMove = (e: MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const f = skimFraction(e.clientX - r.left, r.width)
    setHover(f)
    useUi.setState({ skim: { assetId: asset.id, seconds: f * asset.seconds } })
  }
  const onLeave = () => {
    setHover(null)
    if (useUi.getState().skim?.assetId === asset.id) useUi.setState({ skim: null })
  }

  const inFrac = marks?.in !== undefined && total !== Infinity ? marks.in / total : 0
  const outFrac = marks?.out !== undefined && total !== Infinity ? marks.out / total : 1
  const label = asset.kind === 'image' ? 'Still' : timecode(toFrames(asset.seconds, fps), fps)
  const KindIcon = asset.kind === 'audio' ? 'audio' : asset.kind === 'image' ? 'image' : 'video'

  return (
    <div className={`tile ${selected ? 'sel' : ''}`} draggable
      onDragStart={e => { e.dataTransfer.setData(ASSET_DRAG_TYPE, asset.id); e.dataTransfer.effectAllowed = 'copy' }}
      onClick={() => useUi.setState({ selectedAsset: asset.id })}
      aria-label={asset.name} aria-selected={selected} role="option">
      <div className="thumb" onMouseMove={onMove} onMouseLeave={onLeave}>
        {isAudio ? <Icon name="audio" className="thumb-icon" /> : (
          <canvas ref={canvas} width={320} height={180} aria-label={`Picture of ${asset.name}`} hidden={!bitmap} />
        )}
        {!bitmap && !isAudio && <span className="thumb-note" title={error ?? ''}>No picture</span>}
        {hover !== null && <i className="skim-line" style={{ left: `${hover * 100}%` }} />}
        {(marks?.in !== undefined || marks?.out !== undefined) && (
          <span className="range" style={{ left: `${inFrac * 100}%`, right: `${(1 - outFrac) * 100}%` }} />
        )}
        <span className="kind-badge"><Icon name={KindIcon} label={asset.kind} /></span>
      </div>
      <div className="tile-name" title={asset.name}>{asset.name}</div>
      <div className="tile-time dim">{label}</div>
    </div>
  )
}

/** Ready title styles. Each one is added connected at the playhead. The preview draws the words larger so they can be read. */
function TitlesPane() {
  return (
    <div className="titles" aria-label="Titles">
      {TITLE_PRESETS.map(preset => {
        const s = preset.style(100)
        return (
          <div className="title-row" key={preset.id}>
            <div className="title-preview">
              <span style={{
                fontFamily: `'${s.font}', sans-serif`, fontSize: `${s.size! * 2.5}cqh`, fontWeight: s.bold ? 700 : 400,
                color: s.color, textAlign: s.align,
                transform: `translateY(${(preset.y ?? 0) * 80}cqh)`,
              }}>{preset.text}</span>
            </div>
            <div className="title-meta">
              <span>{preset.label}</span>
              <button className="btn" onClick={() => addTitle(preset)} title={`Add “${preset.label}” at the playhead`}>Add</button>
            </div>
          </div>
        )
      })}
      <p className="dim hint">Added connected above the storyline, at the playhead.</p>
    </div>
  )
}
