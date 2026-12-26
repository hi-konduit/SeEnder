/** Sharing in the toolbar: who is here, the Share button and its window. The room itself is loaded only when needed. */
import { useEffect, useState } from 'react'
import { useEditor } from '../core/store'
import { everyClip } from '../core/craft'
import { notify } from '../ui/actions'
import { messageOf } from '../ui/autosave'
import { Modal } from '../ui/Modal'
import { knownName, memberships, parseLink, saveServer, saveWho, serverAddress, useCollab, type Membership, type Transfer } from './state'
import './collab.css'

const room = () => import('./session')

/** Join from a link like <server>/#room=…, then take it out of the address bar. */
function openLink() {
  const invite = parseLink(location.href)
  if (!invite) return
  history.replaceState(null, '', location.pathname + location.search)
  // Asked for a name once, before the first room.
  if (!knownName()) return useCollab.setState({ dialog: { link: `${invite.server}/#room=${invite.room}.${invite.secret}` } })
  void room().then(r => r.join(invite)).catch(e => notify(`Could not join: ${messageOf(e)}`))
}

/** A project that was in a room goes back in when it is opened. */
async function goBack(id: string) {
  const member = await memberships.get<Membership>(id).catch(() => undefined)
  if (member) (await room()).resume(member)
}

let started = false
function start() {
  if (started) return
  started = true
  useEditor.subscribe((s, old) => { if (s.project.id !== old.project.id) void goBack(s.project.id) })
  window.addEventListener('hashchange', openLink)
  // After the last project has been reopened, so that a link wins over it.
  const off = useEditor.subscribe((s, old) => { if (s.project.id !== old.project.id) { off(); setTimeout(openLink) } })
  setTimeout(() => { off(); openLink() }, 1500)
}

const initials = (name: string) => name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase()

export function Collab() {
  const { status, peers, me, dialog, transfers } = useCollab()
  useEffect(start, [])
  const coming = Object.values(transfers).filter((t: Transfer) => t !== 'tooBig').length

  return (
    <>
      {status === 'offline' && <span className="co-offline" role="status">Offline, will catch up</span>}
      {status === 'connecting' && <span className="co-note" role="status">Connecting…</span>}
      {status === 'online' && coming > 0 && <span className="co-note" role="status">{coming === 1 ? '1 file' : `${coming} files`} on the way</span>}
      {status && (
        <div className="co-people" aria-label="People here">
          <span className="co-avatar" style={{ background: me.color }} title={`${me.name} (you)`}>{initials(me.name)}</span>
          {peers.map(p => (
            <button key={p.id} className="co-avatar" style={{ background: p.user.color }} aria-label={`Go to ${p.user.name}`} title={`${p.user.name}: go to their playhead`}
              onClick={() => useEditor.getState().seek(p.playhead)}>{initials(p.user.name)}</button>
          ))}
        </div>
      )}
      <button className="btn" aria-label="Share: work together" title="Work on this project together" onClick={() => useCollab.setState({ dialog: { link: '' } })}>
        <People /><span className="lbl">Share</span>
      </button>
      {dialog && <ShareDialog joining={dialog.link} />}
    </>
  )
}

/** Two heads: on narrow screens the label is hidden, so it must not look like Export. */
const People = () => (
  <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" aria-hidden>
    <circle cx="6" cy="5" r="2.3" /><path d="M2 13c0-2.4 1.8-4 4-4s4 1.6 4 4" /><path d="M10.5 3.2a2.2 2.2 0 0 1 0 4M11.8 9.4c1.4.5 2.2 1.8 2.2 3.6" />
  </svg>
)

function ShareDialog({ joining }: { joining: string }) {
  const { status, link, peers, me } = useCollab()
  const [name, setName] = useState(me.name)
  const [server, setServer] = useState(serverAddress)
  const [paste, setPaste] = useState(joining)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const close = () => useCollab.setState({ dialog: null })

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      saveWho({ ...me, name: name.trim() || me.name })
      await work()
    } catch (e) {
      setError(messageOf(e))
    }
    setBusy(false)
  }
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false))
  const share = () => run(async () => {
    saveServer(server)
    await copy(await (await room()).share(serverAddress()))
  })
  const join = () => run(async () => {
    const invite = parseLink(paste)
    if (!invite) throw new Error('That is not a SeEnder invite link. Copy the whole link, with the part after #.')
    await (await room()).join(invite)
    close()
  })

  return (
    <Modal title={status ? 'Working together' : 'Share'} onClose={close} width={480}>
      {status ? (
        <>
          <label className="co-field">Invite link. Anyone who has it can watch and change this project.
            <span className="co-row">
              <input className="field grow" aria-label="Invite link" readOnly value={link} onFocus={e => e.currentTarget.select()} />
              <button className="btn" onClick={() => void copy(link)}>{copied ? 'Copied' : 'Copy link'}</button>
            </span>
          </label>
          <p className="dim">{peers.length ? `Here with you: ${peers.map(p => p.user.name).join(', ')}.` : 'Nobody else is here yet.'}</p>
          <div className="co-row">
            <button className="btn" disabled={busy} onClick={() => void run(async () => { await (await room()).leave(); close() })}>Leave and keep a copy</button>
          </div>
        </>
      ) : (
        <>
          <label className="co-field">Your name
            <input className="field" value={name} maxLength={30} onChange={e => setName(e.target.value)} />
          </label>
          {!joining && (
            <>
              <label className="co-field">Server address
                <input className="field" value={server} spellCheck={false} onChange={e => setServer(e.target.value)} />
              </label>
              <div className="co-row"><button className="btn primary" disabled={busy} onClick={() => void share()}>Share this project</button></div>
              <hr className="co-rule" />
            </>
          )}
          <label className="co-field">{joining ? 'You have been invited' : 'Join a room'}
            <span className="co-row">
              <input className="field grow" aria-label="Invite link to join" placeholder="Paste the invite link" value={paste} spellCheck={false}
                onChange={e => setPaste(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void join() }} />
              <button className={`btn ${joining ? 'primary' : ''}`} disabled={busy || !paste.trim()} onClick={() => void join()}>Join</button>
            </span>
          </label>
        </>
      )}
      {busy && <p className="dim" role="status">Connecting…</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
    </Modal>
  )
}

/** For the export window: what will look worse, or be missing, because only copies are here. */
export function LightCopyNote() {
  const project = useEditor(s => s.project)
  const light = useCollab(s => s.light)
  const transfers = useCollab(s => s.transfers)
  const used = [...new Set(everyClip(project).map(c => c.assetId))].flatMap(id => (id && project.assets[id] ? [project.assets[id]] : []))
  const names = (list: typeof used) => list.map(a => a.name).join(', ')
  const soft = used.filter(a => light.includes(a.id))
  const missing = used.filter(a => transfers[a.id] === 'waiting' || transfers[a.id] === 'tooBig')
  return (
    <>
      {soft.length > 0 && <p className="co-warn" role="note">This computer only has light copies of {names(soft)}. The export will look softer than the original. For full quality, export on the computer that added the files.</p>}
      {missing.length > 0 && <p className="co-warn" role="note">Not on this computer yet: {names(missing)}. They will be missing from the export.</p>}
    </>
  )
}
