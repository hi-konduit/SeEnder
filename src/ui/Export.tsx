import { useCallback, useEffect, useRef, useState } from 'react'
import { LightCopyNote } from '../collab/Collab'
import { cutAfter, pictureEnd, projectDuration } from '../core/ops'
import { useEditor } from '../core/store'
import type { ExportResult } from '../core/contracts'
import { exportMovie } from '../media'
import { platform } from '../platform'
import { onlyLight, withLight } from '../platform/copies'
import { fpsOf, timecode } from '../core/time'
import { messageOf } from './autosave'
import { Modal } from './Modal'
import {
  expectedBytes, exportPresets, exportSizes, FIT_BYTES, fitSeconds, leftText, lengthText, QUALITY_LABEL, ratesFor, TimeLeft, type Preset, type Quality,
} from './exportPlan'
import { fpsLabel, safeFileName, sizeText } from './logic'
import { useUi } from './uiState'

type Status = { kind: 'idle' } | { kind: 'running' } | { kind: 'done'; text: string; unsaved?: boolean } | { kind: 'cancelled' } | { kind: 'error'; text: string }

/** Share > Export Movie. Renders the whole project with the platform's encoder; shows progress and the real error. */
export function ExportDialog() {
  const project = useEditor(s => s.project)
  const sizes = exportSizes(project)
  const [format, setFormat] = useState<'mp4' | 'webm'>('mp4')
  const [sizeIndex, setSizeIndex] = useState(0)
  const [quality, setQuality] = useState<Quality>('medium')
  const [progress, setProgress] = useState(0)
  const [note, setNote] = useState('')
  const [left, setLeft] = useState<number | null>(null)
  /** The window was asked to close while the export runs. */
  const [leaving, setLeaving] = useState(false)
  /** The movie last made in the browser, until this window closes: it can be saved again. */
  const made = useRef<{ name: string; blob: Blob; about: string } | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const run = useRef<AbortController | null>(null)
  /** Names of videos whose original is missing while a light copy is here: the export asks first. */
  const [onlyCopies, setOnlyCopies] = useState<string[] | null>(null)
  const running = status.kind === 'running'
  const frames = projectDuration(project)
  const empty = frames === 0
  const { fps } = project.settings
  const seen = pictureEnd(project)
  const black = frames - seen
  // The list changes with the project, which someone in the same room may change now.
  const size = sizes[sizeIndex] ?? sizes[0]
  const rates = empty ? null : ratesFor(quality, size, fps, frames)
  const presets = exportPresets(project)
  const at = (p: Preset) => sizes.findIndex(s => s.width === p.size.width && s.height === p.size.height)
  const chosen = presets.find(p => p.quality === quality && sizes[at(p)] === size && format === 'mp4')

  // One wrong key or click must not throw away minutes of work: a running export asks first.
  const close = useCallback(() => {
    if (run.current) setLeaving(true)
    else useUi.setState({ dialog: null })
  }, [])
  const stopAndClose = () => {
    run.current?.abort()
    useUi.setState({ dialog: null })
  }

  // The tab shows how far it is, and asks before it closes.
  const percent = Math.round(progress * 100)
  useEffect(() => {
    if (!running) return
    const title = document.title
    const ask = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => { document.title = title; window.removeEventListener('beforeunload', ask) }
  }, [running])
  useEffect(() => { if (running) document.title = `${percent}% exported – SeEnder` }, [running, percent])

  const keep = async () => {
    const { name, blob, about } = made.current!
    const where = await platform.save(name, blob)
    setStatus(where
      ? { kind: 'done', text: `Saved as ${where} (${about})` }
      : { kind: 'done', text: 'Not saved yet: the save was cancelled. The movie is ready, so you can still save it.', unsaved: true })
  }

  const start = async (useCopies = false) => {
    const p = useEditor.getState().project
    const q = ratesFor(quality, size, p.settings.fps, projectDuration(p))
    if (!q) return
    const ac = new AbortController()
    run.current = ac
    setStatus({ kind: 'running' })
    setProgress(0)
    setNote('')
    setLeft(null)
    setLeaving(false)
    setOnlyCopies(null)
    made.current = null
    const began = performance.now()
    let timer = new TimeLeft(), shown = 0, last = 0
    try {
      const gone = await onlyLight(p)
      if (gone.length && !useCopies) {
        setStatus({ kind: 'idle' })
        return setOnlyCopies(gone.map(a => a.name))
      }
      const film = gone.length ? await withLight(p, gone) : p
      const res: ExportResult = await exportMovie(film, {
        format, width: size.width, height: size.height, fps: p.settings.fps,
        videoBitrate: q.videoBitrate, audioBitrate: q.audioBitrate, maxBytes: quality === 'fit' ? FIT_BYTES : undefined,
      }, (f, n) => {
        const now = performance.now()
        // It began again, smaller.
        if (f < last) { timer = new TimeLeft(); shown = 0 }
        last = f
        const left = timer.add(now, f)
        // The window need not be drawn again for every frame of the film.
        if (f < 0.98 && now - shown < 200) return
        shown = now
        setProgress(f)
        setLeft(left)
        if (n) setNote(n)
      }, ac.signal)
      if (ac.signal.aborted) return setStatus({ kind: 'cancelled' })
      const over = quality === 'fit' && res.bytes > FIT_BYTES ? '. It is over 10 MB: this film is hard to make small. Try a smaller size' : ''
      const small = res.shrunk ? `, picture made smaller to fit: ${res.shrunk.width} × ${res.shrunk.height}` : ''
      const about = `${sizeText(res.bytes)}${small}, ${res.encoder}, made in ${lengthText((performance.now() - began) / 1000)}${over}`
      if (res.path) return setStatus({ kind: 'done', text: `Saved to ${res.path} (${about})` })
      if (!res.blob) return setStatus({ kind: 'error', text: 'The encoder gave back no file.' })
      made.current = { name: `${safeFileName(p.name)}.${format}`, blob: res.blob, about }
      // From here on closing is safe: nothing is being made any more.
      run.current = null
      setLeaving(false)
      await keep()
    } catch (e) {
      setStatus(ac.signal.aborted ? { kind: 'cancelled' } : { kind: 'error', text: messageOf(e) })
    } finally {
      if (run.current === ac) run.current = null
      setLeaving(false)
    }
  }

  return (
    <Modal title="Export movie" onClose={close} width={480}
      footer={<>
        <span className="grow" />
        {running
          ? <button className="btn" onClick={() => run.current?.abort()}>Cancel export</button>
          : <button className="btn" onClick={close}>Close</button>}
        <button className="btn primary" disabled={running || !rates} onClick={() => void start()}>Export</button>
      </>}>
      {empty && <p className="error-text">The timeline is empty. Add a clip first, then export.</p>}
      <LightCopyNote />
      {seen > 0 && black > 0 && !running && (
        <div className="export-black" role="alert">
          <span>The picture ends at {timecode(seen, fps)}, but the sound goes on. The last {(black / fpsOf(fps)).toFixed(2)} s will be black.</span>
          <button className="btn" onClick={() => useEditor.getState().edit(p => cutAfter(p, pictureEnd(p)))}>End with the picture</button>
        </div>
      )}
      {onlyCopies && (
        <div className="export-black" role="alert">
          <span>The original is missing for {onlyCopies.join(', ')}. Export with the light copy? The picture there will only be 720p.</span>
          <button className="btn" onClick={() => void start(true)}>Export with the light copy</button>
          <button className="btn" onClick={() => setOnlyCopies(null)}>Don’t export</button>
        </div>
      )}
      <div className="export-presets" role="group" aria-label="Presets">
        {presets.map(p => (
          <button key={p.id} type="button" aria-pressed={chosen?.id === p.id} disabled={running}
            onClick={() => { setFormat('mp4'); setSizeIndex(at(p)); setQuality(p.quality) }}>
            <b>{p.label}</b><span>{p.about}</span>
          </button>
        ))}
      </div>
      <div className="form-row"><label htmlFor="ex-format">Format</label>
        <select id="ex-format" className="field" value={format} disabled={running} onChange={e => setFormat(e.target.value as 'mp4' | 'webm')}>
          <option value="mp4">MP4</option>
          <option value="webm">WebM</option>
        </select>
      </div>
      <div className="form-row"><label htmlFor="ex-size">Size</label>
        <select id="ex-size" className="field" value={sizes.indexOf(size)} disabled={running} onChange={e => setSizeIndex(Number(e.target.value))}>
          {sizes.map((s, i) => <option key={s.label} value={i}>{s.label}</option>)}
        </select>
      </div>
      <div className="form-row"><label htmlFor="ex-quality">Quality</label>
        <select id="ex-quality" className="field" value={quality} disabled={running} onChange={e => setQuality(e.target.value as Quality)}>
          {(Object.keys(QUALITY_LABEL) as Quality[]).map(k => <option key={k} value={k}>{QUALITY_LABEL[k]}</option>)}
        </select>
      </div>
      <div className="form-row"><span className="dim">Frame rate</span><span>{fpsLabel(project.settings.fps)} fps, from the project</span></div>
      {!empty && <div className="form-row"><span className="dim">File size</span>
        {rates ? <span data-testid="export-size">Up to about {sizeText(expectedBytes(rates, fps, frames))} for {lengthText(frames / fpsOf(fps))}</span>
          : <span className="error-text">This film is too long for 10 MB. {lengthText(fitSeconds())} is the most.</span>}
      </div>}
      {(running || status.kind === 'done' || status.kind === 'error' || status.kind === 'cancelled') && (
        <div className="export-status" role="status">
          {running && <>
            <div className="progress" aria-label="Export progress"><i style={{ width: `${percent}%` }} /></div>
            <div className="dim">{percent}%{note ? `, ${note}` : ''}{left !== null ? `, ${leftText(left)}` : ''}</div>
            {leaving && <div className="export-leave" role="alert">
              <span>The export is still running.</span>
              <button className="btn" autoFocus onClick={() => setLeaving(false)}>Keep going</button>
              <button className="btn danger" onClick={stopAndClose}>Stop and close</button>
            </div>}
          </>}
          {status.kind === 'done' && <div>{status.text}</div>}
          {status.kind === 'done' && status.unsaved && <div><button className="btn" onClick={() => void keep().catch(e => setStatus({ kind: 'error', text: messageOf(e) }))}>Save the movie</button></div>}
          {status.kind === 'cancelled' && <div className="dim">Export cancelled. Nothing was saved.</div>}
          {status.kind === 'error' && <div className="error-text">Export failed: {status.text}</div>}
        </div>
      )}
    </Modal>
  )
}
