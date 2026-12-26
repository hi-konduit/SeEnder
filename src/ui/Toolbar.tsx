import { useEffect, useRef, useState } from 'react'
import { useEditor } from '../core/store'
import { importFiles, newProject, openProject, refreshProjects, renameProject } from './actions'
import { Icon } from './icons'
import { useUi } from './uiState'
import type { Dialog } from './uiState'
import './Toolbar.css'

/** The top bar: undo and redo, import, the project, save state, Final Cut XML and Share. */
export function Toolbar() {
  const project = useEditor(s => s.project)
  const canUndo = useEditor(s => s.past.length > 0)
  const canRedo = useEditor(s => s.future.length > 0)
  const saved = useUi(s => s.saved) === project
  const saveError = useUi(s => s.saveError)
  const openDialog = (dialog: Dialog) => useUi.setState({ dialog })
  const drawer = useUi(s => s.drawer)
  const toggleDrawer = (which: 'browser' | 'inspector') => useUi.setState({ drawer: drawer === which ? null : which })

  return (
    <header className="toolbar" aria-label="Toolbar">
      <div className="tb-group">
        <button className="icon-btn" aria-label="Undo" title="Undo" disabled={!canUndo} onClick={() => useEditor.getState().undo()}><Icon name="undo" label="Undo" /></button>
        <button className="icon-btn" aria-label="Redo" title="Redo" disabled={!canRedo} onClick={() => useEditor.getState().redo()}><Icon name="redo" label="Redo" /></button>
      </div>
      <button className="icon-btn narrow-only" aria-label="Media browser" title="Media browser" aria-pressed={drawer === 'browser'} onClick={() => toggleDrawer('browser')}>
        <Icon name="panel-left" label="Media browser" />
      </button>
      <button className="btn" aria-label="Import media" title="Import media" onClick={() => void importFiles()}>
        <Icon name="import" /><span className="lbl">Import</span>
      </button>
      <ProjectMenu />
      <ProjectName name={project.name} />
      <span className={`save-state ${!saved && saveError ? 'error-text' : ''}`} role="status" title={!saved && saveError ? saveError : undefined}>
        {saved ? 'Saved' : saveError ? `Not saved: ${saveError}` : 'Saving…'}
      </span>
      <div className="tb-group tb-right">
        <button className="btn" aria-label="Import Final Cut XML" onClick={() => openDialog('xml-import')} title="Open a Final Cut Pro .fcpxml file">
          <Icon name="import" /><span className="lbl">Import XML</span><span className="short">XML</span>
        </button>
        <button className="btn" aria-label="Export Final Cut XML" onClick={() => openDialog('xml-export')} title="Save the project as a Final Cut Pro .fcpxml file">
          <Icon name="share" /><span className="lbl">Export XML</span><span className="short">XML</span>
        </button>
        <button className="btn primary" aria-label="Share: export movie" onClick={() => openDialog('movie')} title="Export a movie file">
          <Icon name="share" /><span className="lbl">Share</span>
        </button>
        <button className="icon-btn narrow-only" aria-label="Inspector" title="Inspector" aria-pressed={drawer === 'inspector'} onClick={() => toggleDrawer('inspector')}>
          <Icon name="panel-right" label="Inspector" />
        </button>
      </div>
    </header>
  )
}

/** The name of the project. Click it, type, then Enter or click away. Escape puts the old name back. */
function ProjectName({ name }: { name: string }) {
  const [draft, setDraft] = useState(name)
  const cancel = useRef(false)
  useEffect(() => setDraft(name), [name])
  return (
    <input className="project-name" aria-label="Project name" value={draft} spellCheck={false}
      onChange={e => setDraft(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') { cancel.current = true; e.currentTarget.blur() }
      }}
      onBlur={e => {
        if (cancel.current) { cancel.current = false; setDraft(name); return }
        renameProject(e.currentTarget.value)
        setDraft(e.currentTarget.value.trim() || name)
      }} />
  )
}

/** Saved projects, and New project. The list is read from the platform each time it opens. */
function ProjectMenu() {
  const [open, setOpen] = useState(false)
  const [newName, setNewName] = useState('Untitled')
  const ref = useRef<HTMLDivElement>(null)
  const projects = useUi(s => s.projects)
  const currentId = useEditor(s => s.project.id)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const toggle = () => {
    if (!open) void refreshProjects()
    setOpen(!open)
  }

  return (
    <div className="projects" ref={ref}>
      <button className="btn" aria-label="Projects" title="Projects" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        <Icon name="folder" /><span className="lbl">Projects</span><Icon name="chevron" />
      </button>
      {open && (
        <div className="menu" role="menu" aria-label="Projects">
          <div className="menu-title">Saved on this computer</div>
          {projects.length === 0 && <div className="menu-empty dim">None yet</div>}
          {projects.map(p => (
            <button key={p.id} role="menuitem" className="menu-row" aria-current={p.id === currentId}
              onClick={() => { setOpen(false); void openProject(p.id) }}>
              <span>{p.name}</span>
              <span className="dim">{p.id === currentId ? 'Open' : new Date(p.saved).toLocaleString()}</span>
            </button>
          ))}
          <form className="menu-new" onSubmit={e => {
            e.preventDefault()
            setOpen(false)
            void newProject(newName.trim() || 'Untitled')
          }}>
            <input className="field" aria-label="New project name" value={newName} onChange={e => setNewName(e.target.value)} />
            <button className="btn" type="submit">New project</button>
          </form>
        </div>
      )}
    </div>
  )
}
