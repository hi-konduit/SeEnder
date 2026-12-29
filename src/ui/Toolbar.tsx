import { useEffect, useRef, useState } from 'react'
import { statusText } from '../backup/logic'
import { useBackup } from '../backup/state'
import { Collab } from '../collab/Collab'
import { changeName } from '../core/changes'
import { useEditor } from '../core/store'
import { EnderButton } from '../ender/EnderButton'
import { deleteProject, importFiles, newProject, openProject, refreshProjects, renameProject, renameSaved } from './actions'
import { Icon } from './icons'
import { hideInspector, useNarrow, useUi } from './uiState'
import type { Dialog } from './uiState'
import './Toolbar.css'

/** Says what it would take back. Worked out when the pointer comes to it, not at every move of a drag. */
function History({ name, label, can }: { name: 'undo' | 'redo'; label: string; can: boolean }) {
  const [what, setWhat] = useState<string | null>(null)
  const look = () => {
    const { project, past, future } = useEditor.getState()
    const other = name === 'undo' ? past.at(-1) : future[0]
    setWhat(other ? (name === 'undo' ? changeName(other, project) : changeName(project, other)) : null)
  }
  return (
    <button className="icon-btn" aria-label={label} title={can && what ? `${label}: ${what}` : label} disabled={!can}
      onPointerEnter={look} onFocus={look} onClick={() => { useEditor.getState()[name](); look() }}><Icon name={name} label={label} /></button>
  )
}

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
  const narrow = useNarrow()
  const hidden = useUi(s => s.inspectorHidden)

  return (
    <header className="toolbar" aria-label="Toolbar">
      <span className="brand"><i><Icon name="film" /></i><b>SeEnder</b></span>
      <div className="tb-group tb-history">
        <History name="undo" label="Undo" can={canUndo} />
        <History name="redo" label="Redo" can={canRedo} />
      </div>
      <button className="icon-btn narrow-only tool" aria-label="Media browser" title="Media browser" aria-pressed={drawer === 'browser'} onClick={() => toggleDrawer('browser')}>
        <Icon name="library" label="Media browser" /><span className="short">Media</span>
      </button>
      <button className="btn tool" aria-label="Import media" title="Import media" onClick={() => void importFiles()}>
        <Icon name="import" /><span className="lbl">Import</span><span className="short">Import</span>
      </button>
      <ProjectMenu />
      <ProjectName name={project.name} />
      <span className={`save-state ${!saved && saveError ? 'error-text' : ''}`} role="status" title={!saved && saveError ? saveError : undefined}>
        {saved ? 'Saved' : saveError ? `Not saved: ${saveError}` : 'Saving…'}
      </span>
      <div className="tb-group tb-right">
        <button className="icon-btn tb-keys" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" onClick={() => openDialog('shortcuts')}><Icon name="keyboard" label="Keyboard shortcuts" /></button>
        <BackupButton />
        <EnderButton />
        <button className="btn quiet tool" aria-label="Import Final Cut XML" onClick={() => openDialog('xml-import')} title="Open a Final Cut Pro .fcpxml file">
          <Icon name="xml-in" /><span className="lbl">Import XML</span><span className="short">XML in</span>
        </button>
        <button className="btn quiet tool" aria-label="Export Final Cut XML" onClick={() => openDialog('xml-export')} title="Save the project as a Final Cut Pro .fcpxml file">
          <Icon name="xml-out" /><span className="lbl">Export XML</span><span className="short">XML out</span>
        </button>
        <Collab />
        <button className="btn primary" aria-label="Share: export movie" onClick={() => openDialog('movie')} title="Export a movie file">
          <Icon name="export" /><span className="lbl">Export</span>
        </button>
        <button className="icon-btn tool" aria-label="Inspector" title="Inspector" aria-pressed={narrow ? drawer === 'inspector' : !hidden}
          onClick={() => (narrow ? toggleDrawer('inspector') : hideInspector(!hidden))}>
          <Icon name="tune" label="Inspector" /><span className="short">Adjust</span>
        </button>
      </div>
    </header>
  )
}

/** Opens backup and light copies. A warning sign when the backup needs the user. */
function BackupButton() {
  const trouble = useBackup(s => (s.settings?.enabled && (s.status.kind === 'failed' || s.status.kind === 'conflict') ? statusText(s.status, s.settings) : ''))
  return (
    <button className={`btn quiet tool ${trouble ? 'trouble' : ''}`} aria-label="Backup" title={trouble || 'Backup and light copies'} onClick={() => useUi.setState({ dialog: 'backup' })}>
      <Icon name={trouble ? 'warning' : 'backup'} /><span className="lbl">Backup</span><span className="short">Backup</span>
    </button>
  )
}

/** The name of the project. Click it, type, then Enter or click away. Escape puts the old name back. */
function ProjectName({ name }: { name: string }) {
  const [draft, setDraft] = useState(name)
  const cancel = useRef(false)
  useEffect(() => setDraft(name), [name])
  return (
    <input className="project-name" aria-label="Project name" value={draft} spellCheck={false}
      title={`${name} (click to rename)`} onFocus={e => e.currentTarget.select()}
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
  const [newName, setNewName] = useState('')
  /** The row being renamed, or asked about before it is deleted. */
  const [row, setRow] = useState<{ id: string; act: 'rename' | 'delete' } | null>(null)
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
    setRow(null)
    setOpen(!open)
  }

  return (
    <div className="projects tool" ref={ref}>
      <button className="btn" aria-label="Projects" title="Projects" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        <Icon name="folder" /><span className="lbl">Projects</span><span className="short">Projects</span><Icon name="chevron" className="arrow" />
      </button>
      {open && (
        <div className="menu" role="menu" aria-label="Projects">
          <div className="menu-title">Saved on this computer</div>
          {projects.length === 0 && <div className="menu-empty dim">None yet</div>}
          {projects.map(p => {
            if (row?.id === p.id && row.act === 'rename') return (
              <form key={p.id} className="menu-line" onSubmit={e => {
                e.preventDefault()
                setRow(null)
                void renameSaved(p.id, new FormData(e.currentTarget).get('name') as string)
              }}>
                <input className="field grow" name="name" aria-label={`New name for ${p.name}`} defaultValue={p.name} autoFocus
                  onFocus={e => e.currentTarget.select()}
                  onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setRow(null) } }} />
                <button className="btn" type="submit">Rename</button>
              </form>
            )
            if (row?.id === p.id) return (
              <div key={p.id} className="menu-line menu-ask" role="group" aria-label={`Delete ${p.name}`}>
                <span className="grow">Delete “{p.name}” and its media copies? This cannot be undone.</span>
                <button className="btn danger" onClick={() => { setRow(null); void deleteProject(p.id) }}>Delete</button>
                <button className="btn" onClick={() => setRow(null)}>Cancel</button>
              </div>
            )
            return (
              <div key={p.id} className="menu-line">
                <button role="menuitem" className="menu-row" title={p.name} aria-current={p.id === currentId}
                  onClick={() => { setOpen(false); void openProject(p.id) }}>
                  <span className="menu-name">{p.name}</span>
                  <span className="dim">{p.id === currentId ? 'Open' : new Date(p.saved).toLocaleDateString()}</span>
                </button>
                <button className="icon-btn" aria-label={`Rename ${p.name}`} title="Rename" onClick={() => setRow({ id: p.id, act: 'rename' })}>
                  <Icon name="edit" />
                </button>
                <button className="icon-btn" aria-label={`Delete ${p.name}`} title="Delete" onClick={() => setRow({ id: p.id, act: 'delete' })}>
                  <Icon name="trash" />
                </button>
              </div>
            )
          })}
          <form className="menu-new" onSubmit={e => {
            e.preventDefault()
            setOpen(false)
            setNewName('')
            void newProject(newName.trim() || 'Untitled')
          }}>
            <input className="field" aria-label="New project name" placeholder="Untitled" value={newName} onChange={e => setNewName(e.target.value)} />
            <button className="btn" type="submit">New project</button>
          </form>
        </div>
      )}
    </div>
  )
}
