import { useEffect } from 'react'
import { startBackup } from '../backup/state'
import { Viewer } from '../media'
import { hold } from '../media/gate'
import { EvalBar } from '../retention'
import { Timeline } from '../timeline'
import { importFiles, startApp } from './actions'
import { startAutosave } from './autosave'
import { Browser } from './Browser'
import { Dialogs } from './Dialogs'
import { Icon } from './icons'
import { Inspector } from './Inspector'
import { Toolbar } from './Toolbar'
import { useUi } from './uiState'
import './controls.css'
import './App.css'
import './touch.css'

/** Final Cut's layout: browser, viewer and inspector on top, the timeline below. The eval bar stands beside the viewer. */
export function App() {
  useEffect(() => {
    startAutosave()
    startBackup()
    // A preview playing in the browser holds back the background work too.
    useUi.subscribe(s => hold('preview', !!s.preview))
    void startApp()
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      if (!useUi.getState().dropping) useUi.setState({ dropping: true })
    }
    const leave = (e: DragEvent) => { if (!e.relatedTarget) useUi.setState({ dropping: false }) }
    const drop = (e: DragEvent) => {
      useUi.setState({ dropping: false })
      if (!hasFiles(e)) return
      e.preventDefault()
      void importFiles(Array.from(e.dataTransfer?.files ?? []))
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !useUi.getState().dialog) useUi.setState({ drawer: null })
    }
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
      window.removeEventListener('keydown', key)
    }
  }, [])

  return (
    <div className="app">
      <Toolbar />
      <main className="top">
        <Browser />
        <EvalBar />
        <Viewer />
        <Inspector />
      </main>
      <Timeline />
      <Notice />
      <Dialogs />
      <DropOverlay />
    </div>
  )
}

function Notice() {
  const text = useUi(s => s.notice)
  if (!text) return null
  return (
    <div className="notice" role="alert">
      <span>{text}</span>
      <button className="icon-btn" aria-label="Dismiss message" title="Dismiss" onClick={() => useUi.setState({ notice: null })}>
        <Icon name="close" label="Dismiss message" />
      </button>
    </div>
  )
}

function DropOverlay() {
  const dropping = useUi(s => s.dropping)
  if (!dropping) return null
  return <div className="drop-overlay" aria-hidden><span>Drop media to import</span></div>
}
