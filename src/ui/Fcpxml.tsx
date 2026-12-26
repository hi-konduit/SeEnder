import { useRef, useState } from 'react'
import { exportFcpxml, importFcpxml, type FcpxmlImport } from '../fcpxml'
import { useEditor } from '../core/store'
import type { Project } from '../core/types'
import { platform } from '../platform'
import { adoptMedia, matchByName, safeFileName } from './logic'
import { messageOf } from './autosave'
import { openImported, notify } from './actions'
import { Modal } from './Modal'
import { useUi } from './uiState'

const close = () => useUi.setState({ dialog: null })
const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path
const RELINK = 'Final Cut Pro finds media by path. The paths must be relinked in Final Cut unless the files lie in an “Original Media” folder beside the .fcpxml file.'

/** File > Export XML. Writes the open project as a Final Cut Pro .fcpxml and lists what could not be carried over. */
export function XmlExportDialog() {
  const project = useEditor(s => s.project)
  const [made] = useState(() => {
    try { return { result: exportFcpxml(project) } } catch (e) { return { error: messageOf(e) } }
  })
  const [result, setResult] = useState<string | null>(null)

  const save = async () => {
    if (!made.result) return
    try {
      const where = await platform.save(`${safeFileName(project.name)}.fcpxml`, new Blob([made.result.xml], { type: 'application/xml' }))
      setResult(where ? `Saved as ${where}` : 'Not saved: the save was cancelled.')
    } catch (e) {
      setResult(`Not saved: ${messageOf(e)}`)
    }
  }

  return (
    <Modal title="Export Final Cut XML" onClose={close} width={500}
      footer={<>
        <span className="grow dim" role="status">{result ?? ''}</span>
        <button className="btn" onClick={close}>Close</button>
        <button className="btn primary" disabled={!made.result} onClick={() => void save()}>Save .fcpxml</button>
      </>}>
      {made.error && <p className="error-text">Could not make the XML: {made.error}</p>}
      {made.result && <>
        <p>{RELINK}</p>
        <p>Final Cut does not show colour, LUT or EQ settings. SeEnder saves them in the file so they come back when you import it here.</p>
        <div className="dim">Left out or changed:</div>
        {made.result.notes.length
          ? <ul className="note-list">{made.result.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
          : <p className="dim">Nothing was left out.</p>}
      </>}
    </Modal>
  )
}

/** File > Import XML. Reads a .fcpxml, asks for the media it names, matches files by name and opens the project. */
export function XmlImportDialog() {
  const [plan, setPlan] = useState<(FcpxmlImport & { fileName: string }) | null>(null)
  const [match, setMatch] = useState<ReturnType<typeof matchByName<File>> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const xmlInput = useRef<HTMLInputElement>(null)
  const mediaInput = useRef<HTMLInputElement>(null)

  const readXml = async (file: File) => {
    setError(null)
    setMatch(null)
    try {
      const result = importFcpxml(await file.text())
      setPlan({ ...result, fileName: file.name })
    } catch (e) {
      setPlan(null)
      setError(`Could not read ${file.name}: ${messageOf(e)}`)
    }
  }

  const open = async () => {
    if (!plan) return
    setBusy(true)
    setError(null)
    try {
      let project: Project = plan.project
      if (match?.found.length) {
        const assets = await platform.addFiles(match.found.map(f => f.file))
        const byName = new Map(assets.map(a => [a.name, a]))
        const pairs = match.found.flatMap(f => {
          const asset = byName.get(f.file.name)
          return asset ? [{ assetId: f.assetId, asset }] : []
        })
        project = adoptMedia(project, pairs)
      }
      if (await openImported(project)) {
        notify(`Opened ${plan.fileName}. Your previous project is saved.`)
        close()
      }
    } catch (e) {
      setError(`Could not open: ${messageOf(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const found = match?.found.length ?? 0
  const wantedCount = plan?.wanted.length ?? 0

  return (
    <Modal title="Import Final Cut XML" onClose={close} width={500}
      footer={<>
        <span className="grow error-text" role="alert">{error ?? ''}</span>
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn primary" disabled={!plan || busy} onClick={() => void open()}>
          {plan ? (match && found ? `Open with ${found} of ${wantedCount} media` : 'Open project') : 'Open project'}
        </button>
      </>}>
      <div className="form-row">
        <span className="dim">File</span>
        <div className="row-value">
          <button className="btn" onClick={() => xmlInput.current?.click()}>Choose .fcpxml file</button>
          <span className="dim">{plan?.fileName ?? 'None chosen'}</span>
        </div>
      </div>
      <input ref={xmlInput} type="file" accept=".fcpxml,.xml,application/xml" hidden
        onChange={e => { const f = e.target.files?.[0]; if (f) void readXml(f); e.target.value = '' }} />

      {plan && <>
        <p className="dim">Opening replaces the project on screen. The one you have open is saved first and stays in the project list.</p>
        {plan.notes.length > 0 && <>
          <div className="dim">Could not be carried over:</div>
          <ul className="note-list">{plan.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
        </>}
        <div className="form-row">
          <span className="dim">Media</span>
          <div className="row-value">
            <button className="btn" onClick={() => mediaInput.current?.click()} disabled={wantedCount === 0}>Choose media files</button>
            <span className="dim">{wantedCount === 0 ? 'The file names no media' : match ? `${found} of ${wantedCount} found by name` : `${wantedCount} wanted, none chosen`}</span>
          </div>
        </div>
        <input ref={mediaInput} type="file" multiple accept="video/*,audio/*,image/*" hidden
          onChange={e => {
            const files = Array.from(e.target.files ?? [])
            if (files.length) setMatch(matchByName(plan.wanted, files))
            e.target.value = ''
          }} />
        {match && match.missing.length > 0 && <>
          <div className="dim">Not found, these clips stay offline:</div>
          <ul className="note-list">{match.missing.map(w => <li key={w.assetId}>{baseName(w.src)}</li>)}</ul>
        </>}
      </>}
    </Modal>
  )
}
