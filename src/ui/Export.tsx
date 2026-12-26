import { useRef, useState } from 'react'
import { LightCopyNote } from '../collab/Collab'
import { cutAfter, pictureEnd, projectDuration } from '../core/ops'
import { useEditor } from '../core/store'
import type { ExportResult } from '../core/contracts'
import { exportMovie } from '../media'
import { platform } from '../platform'
import { fpsOf, timecode } from '../core/time'
import { messageOf } from './autosave'
import { Modal } from './Modal'
import { EXPORT_QUALITY, exportSizes, fpsLabel, safeFileName, sizeText } from './logic'
import { useUi } from './uiState'

type Status = { kind: 'idle' } | { kind: 'running' } | { kind: 'done'; text: string } | { kind: 'cancelled' } | { kind: 'error'; text: string }

/** Share > Export Movie. Renders the whole project with the platform's encoder; shows progress and the real error. */
export function ExportDialog() {
  const project = useEditor(s => s.project)
  const sizes = exportSizes(project)
  const [format, setFormat] = useState<'mp4' | 'webm'>('mp4')
  const [sizeIndex, setSizeIndex] = useState(0)
  const [quality, setQuality] = useState<keyof typeof EXPORT_QUALITY>('medium')
  const [progress, setProgress] = useState(0)
  const [note, setNote] = useState('')
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const run = useRef<AbortController | null>(null)
  const running = status.kind === 'running'
  const empty = projectDuration(project) === 0
  const { fps } = project.settings
  const seen = pictureEnd(project)
  const black = projectDuration(project) - seen

  const close = () => {
    run.current?.abort()
    useUi.setState({ dialog: null })
  }

  const start = async () => {
    const p = useEditor.getState().project
    const size = sizes[sizeIndex]
    const q = EXPORT_QUALITY[quality]
    const ac = new AbortController()
    run.current = ac
    setStatus({ kind: 'running' })
    setProgress(0)
    setNote('')
    try {
      const res: ExportResult = await exportMovie(p, {
        format, width: size.width, height: size.height, fps: p.settings.fps,
        videoBitrate: q.videoBitrate, audioBitrate: q.audioBitrate,
      }, (f, n) => { setProgress(f); if (n) setNote(n) }, ac.signal)
      if (ac.signal.aborted) return setStatus({ kind: 'cancelled' })
      if (res.path) return setStatus({ kind: 'done', text: `Saved to ${res.path} (${sizeText(res.bytes)}, ${res.encoder})` })
      if (!res.blob) return setStatus({ kind: 'error', text: 'The encoder gave back no file.' })
      const where = await platform.save(`${safeFileName(p.name)}.${format}`, res.blob)
      setStatus(where
        ? { kind: 'done', text: `Saved as ${where} (${sizeText(res.bytes)}, ${res.encoder})` }
        : { kind: 'done', text: 'Not saved: the save was cancelled. The movie was made but not kept.' })
    } catch (e) {
      setStatus(ac.signal.aborted ? { kind: 'cancelled' } : { kind: 'error', text: messageOf(e) })
    } finally {
      run.current = null
    }
  }

  return (
    <Modal title="Export movie" onClose={close} width={440}
      footer={<>
        <span className="grow" />
        {running
          ? <button className="btn" onClick={() => run.current?.abort()}>Cancel export</button>
          : <button className="btn" onClick={close}>Close</button>}
        <button className="btn primary" disabled={running || empty} onClick={() => void start()}>Export</button>
      </>}>
      {empty && <p className="error-text">The timeline is empty. Add a clip first, then export.</p>}
      <LightCopyNote />
      {seen > 0 && black > 0 && !running && (
        <div className="export-black" role="alert">
          <span>The picture ends at {timecode(seen, fps)}, but the sound goes on. The last {(black / fpsOf(fps)).toFixed(2)} s will be black.</span>
          <button className="btn" onClick={() => useEditor.getState().edit(p => cutAfter(p, pictureEnd(p)))}>End with the picture</button>
        </div>
      )}
      <div className="form-row"><label htmlFor="ex-format">Format</label>
        <select id="ex-format" className="field" value={format} disabled={running} onChange={e => setFormat(e.target.value as 'mp4' | 'webm')}>
          <option value="mp4">MP4</option>
          <option value="webm">WebM</option>
        </select>
      </div>
      <div className="form-row"><label htmlFor="ex-size">Size</label>
        <select id="ex-size" className="field" value={sizeIndex} disabled={running} onChange={e => setSizeIndex(Number(e.target.value))}>
          {sizes.map((s, i) => <option key={s.label} value={i}>{s.label}</option>)}
        </select>
      </div>
      <div className="form-row"><label htmlFor="ex-quality">Quality</label>
        <select id="ex-quality" className="field" value={quality} disabled={running} onChange={e => setQuality(e.target.value as keyof typeof EXPORT_QUALITY)}>
          {(Object.keys(EXPORT_QUALITY) as (keyof typeof EXPORT_QUALITY)[]).map(k => <option key={k} value={k}>{EXPORT_QUALITY[k].label}</option>)}
        </select>
      </div>
      <div className="form-row"><span className="dim">Frame rate</span><span>{fpsLabel(project.settings.fps)} fps, from the project</span></div>
      {(running || status.kind === 'done' || status.kind === 'error' || status.kind === 'cancelled') && (
        <div className="export-status" role="status">
          {running && <>
            <div className="progress" aria-label="Export progress"><i style={{ width: `${Math.round(progress * 100)}%` }} /></div>
            <div className="dim">{Math.round(progress * 100)}%{note ? `, ${note}` : ''}</div>
          </>}
          {status.kind === 'done' && <div>{status.text}</div>}
          {status.kind === 'cancelled' && <div className="dim">Export cancelled. Nothing was saved.</div>}
          {status.kind === 'error' && <div className="error-text">Export failed: {status.text}</div>}
        </div>
      )}
    </Modal>
  )
}
