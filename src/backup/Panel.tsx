import { useEffect, useState } from 'react'
import { setAuto, setLight, useProxies } from '../media/proxies'
import { sizeText } from '../ui/logic'
import { Modal } from '../ui/Modal'
import { useUi } from '../ui/uiState'
import { statusText } from './logic'
import { available, browse, change, confirm, dryRun, getOriginals, load, resolve, restore, run, stop, useBackup } from './state'
import './backup.css'

export function BackupDialog() {
  const close = () => useUi.setState({ dialog: null })
  return (
    <Modal title="Backup and light copies" onClose={close} width={480} footer={<><span className="grow" /><button className="btn" onClick={close}>Close</button></>}>
      <LightCopies />
      {available() ? <Backup /> : <><h3 className="backup-head">Backup</h3><p>Backup needs the SeEnder app for Linux. In the browser, projects stay on this computer.</p></>}
    </Modal>
  )
}

function LightCopies() {
  const light = useProxies(s => s.light)
  const auto = useProxies(s => s.auto)
  return (
    <>
      <h3 className="backup-head">Light copies</h3>
      <p className="dim">Small 720p copies of big videos make playing and scrubbing quick. An export always uses the originals.</p>
      <div className="form-row"><label htmlFor="light-view">The viewer shows</label>
        <select id="light-view" className="field" value={light ? 'light' : 'original'} onChange={e => setLight(e.target.value === 'light')}>
          <option value="light">Light copies</option>
          <option value="original">Original quality</option>
        </select>
      </div>
      <label className="backup-check"><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} />Make light copies by themselves</label>
    </>
  )
}

function Backup() {
  const { settings, status, conflicts, plan, list, fetchable, originalBytes, busy, error } = useBackup()
  useEffect(() => {
    void load().then(() => {
      const s = useBackup.getState().settings
      if (s?.enabled && !s.confirmed) void dryRun()
    })
  }, [])
  if (!settings) return <p className="dim">{error || 'Reading the backup settings…'}</p>
  const on = settings.enabled && settings.confirmed
  const uploading = status.kind === 'uploading' || status.kind === 'checking'
  return (
    <>
      <h3 className="backup-head">Backup</h3>
      <label className="backup-check">
        <input type="checkbox" checked={settings.enabled} onChange={e => void change({ enabled: e.target.checked })} />Back up my projects with rclone
      </label>
      <Field label="Folder" value={settings.remote} hint="An rclone remote and folder, like gdrive:SeEnder" save={remote => change({ remote })} />
      {settings.effectiveRemote !== settings.remote && <p className="dim">SEENDER_BACKUP_REMOTE is set, so {settings.effectiveRemote} is used.</p>}
      <label className="backup-check">
        <input type="checkbox" checked={settings.originals} onChange={e => void change({ originals: e.target.checked })} />
        Also back up the original files ({sizeText(originalBytes)})
      </label>
      <p className="dim">Sound, pictures and small videos have no light copy. They are only in the backup with the originals.</p>
      <Field label="Game check" value={settings.gameUrl} hint="An address that answers 1 while a game is running. Empty: never slow down." save={gameUrl => change({ gameUrl })} />

      <p className={status.kind === 'failed' || status.kind === 'conflict' ? 'error-text' : ''} role="status" data-testid="backup-status">{statusText(status, settings)}</p>
      {busy && <p className="dim">{busy}</p>}
      {error && <p className="error-text" role="alert">{error}</p>}

      {settings.enabled && !settings.confirmed && plan && (
        <div className="backup-box">
          <span>This would upload {plan.files} {plan.files === 1 ? 'file' : 'files'}, {sizeText(plan.bytes)}.</span>
          <button className="btn primary" disabled={!!busy} onClick={() => void confirm()}>Upload</button>
        </div>
      )}

      {conflicts.map(c => (
        <div className="backup-box" key={c.id} role="group" aria-label={`Conflict in ${c.name}`}>
          <span>“{c.name}” was also changed on another computer{c.modified && `, ${new Date(c.modified).toLocaleString()}`}.</span>
          {on && <>
            <button className="btn" disabled={!!busy} onClick={() => void resolve(c, 'mine')}>Keep mine</button>
            <button className="btn" disabled={!!busy} onClick={() => void resolve(c, 'theirs')}>Take theirs</button>
            <button className="btn" disabled={!!busy} onClick={() => void resolve(c, 'both')}>Keep both</button>
          </>}
        </div>
      ))}

      <div className="backup-actions">
        {on && !uploading && <button className="btn" onClick={() => void run()}>Back up now</button>}
        {on && uploading && <button className="btn" onClick={() => void stop()}>Stop backup</button>}
        <button className="btn" disabled={!!busy} onClick={() => void browse()}>Show projects in the backup</button>
      </div>
      {list && (list.length === 0 ? <p className="dim">The backup folder has no projects.</p> : (
        <ul className="backup-list" aria-label="Projects in the backup">
          {list.map(item => (
            <li key={item.id}>
              <span>{item.name}</span>
              <span className="dim">{item.modified && new Date(item.modified).toLocaleDateString()}</span>
              <button className="btn" disabled={!!busy} aria-label={`Open ${item.name} from the backup`} onClick={() => void restore(item)}>Open</button>
            </li>
          ))}
        </ul>
      ))}
      {fetchable.length > 0 && (
        <div className="backup-box">
          <span>The backup has {fetchable.length} original {fetchable.length === 1 ? 'file' : 'files'} that this computer does not.</span>
          <button className="btn" disabled={!!busy} onClick={() => void getOriginals()}>Get originals ({sizeText(fetchable.reduce((n, f) => n + f.bytes, 0))})</button>
        </div>
      )}
    </>
  )
}

/** A text setting, saved with Enter or by leaving the box. */
function Field({ label, value, hint, save }: { label: string; value: string; hint: string; save: (v: string) => void }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <div className="form-row"><label htmlFor={`backup-${label}`}>{label}</label>
      <input id={`backup-${label}`} className="field" value={draft} title={hint} spellCheck={false}
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
        onBlur={() => { if (draft.trim() !== value) save(draft.trim()) }} />
    </div>
  )
}
