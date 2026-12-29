/**
 * Being in a room. While one is open, the store's edits go into the shared document, the screen shows what the document
 * says, and undo takes back only your own.
 */
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { setRoom, settle, useEditor } from '../core/store'
import { newId } from '../core/ops'
import type { Asset, Project } from '../core/types'
import { platform } from '../platform'
import { notify } from '../ui/actions'
import { adoptProject, flushSave } from '../ui/autosave'
import { copies } from './copies'
import { build, reuse, write } from './doc'
import { REMOTE, connect } from './net'
import { live, makeLink, memberships, useCollab, who, type Invite, type Membership, type Peer, type Presence, type Who } from './state'
import { OwnUndo } from './undo'

/** Cursors and playheads are told at most this often. */
const TELL_MS = 50
const ANSWER_MS = 8000

class Session {
  private project!: Project
  private undo: OwnUndo
  private awareness: Awareness
  private net!: ReturnType<typeof connect>
  private media!: ReturnType<typeof copies>
  private off: (() => void)[] = []
  private telling: ReturnType<typeof setTimeout> | undefined
  private saving: ReturnType<typeof setTimeout> | undefined
  private presence: Presence = { user: who(), playhead: 0, selection: [], cursor: null }
  private attached = false

  constructor(public member: Membership, public doc: Y.Doc) {
    this.undo = new OwnUndo(doc)
    this.awareness = new Awareness(doc)
    this.awareness.setLocalState(null)
  }

  /** Connect. Resolves when the server's copy has arrived, rejects when it cannot be had now. */
  open(create: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const late = setTimeout(() => reject(new Error(`The server at ${this.member.server} did not answer. Check the address and your connection.`)), ANSWER_MS)
      this.net = connect(this.member, create, this.doc, this.awareness, {
        online: () => { clearTimeout(late); useCollab.setState({ status: 'online' }); this.media?.check(); resolve() },
        offline: () => { if (this.attached) useCollab.setState({ status: 'offline' }) },
        refused: why => {
          clearTimeout(late)
          if (this.attached) { useCollab.setState({ status: 'refused' }); notify(`Not shared any more: ${why} Your changes are kept on this computer.`) }
          reject(new Error(why))
        },
      })
    })
  }

  /** The screen and the store work on this room from now on. */
  attach() {
    this.attached = true
    const editor = useEditor.getState()
    this.project = editor.project
    setRoom({
      edit: (prev, next, merge) => {
        const before = this.undo.begin(merge)
        write(this.doc, prev, next)
        this.show(next)
        this.undo.end(before, merge, prev, this.project)
      },
      add: (prev, next) => {
        for (const a of Object.values(next.assets)) if (a.path) this.member.paths[a.id] = a.path
        write(this.doc, prev, next, false)
        this.show(next)
      },
      undo: () => { this.undo.go(false); this.show() },
      redo: () => { this.undo.go(true); this.show() },
      name: redo => this.undo.name(redo),
    })

    const changed = (_: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) this.show()
      this.saveSoon()
    }
    this.doc.on('update', changed)
    const people = () => useCollab.setState({
      peers: [...this.awareness.getStates()].filter(([id, s]) => id !== this.awareness.clientID && s.user).map(([id, s]) => ({ ...s, id }) as Peer),
    })
    this.awareness.on('change', people)
    this.off.push(
      () => this.doc.off('update', changed),
      useEditor.subscribe((s, old) => {
        // Another project was opened: this one waits in its room until it is opened again.
        if (s.project.id !== this.member.id) return void end()
        // Reopened from disk: the document has the last word.
        if (s.project !== old.project && s.project !== this.project) return this.show()
        if (s.playhead !== old.playhead || s.selection !== old.selection) this.tell({ playhead: s.playhead, selection: s.selection })
      }),
    )
    const bye = () => { this.save(); this.net.close() }
    window.addEventListener('pagehide', bye)
    this.off.push(() => window.removeEventListener('pagehide', bye))

    this.media = copies({
      invite: this.member,
      doc: this.doc,
      paths: this.member.paths,
      light: this.member.light,
      assets: () => Object.values(this.project.assets),
      arrived: (asset, light) => this.arrived(asset, light),
    }, notify)

    useCollab.setState({ link: makeLink(this.member), light: [...this.member.light], status: useCollab.getState().status ?? 'connecting' })
    this.tell({ user: useCollab.getState().me, playhead: editor.playhead, selection: editor.selection })
    this.show()
    this.saveSoon()
  }

  /** Put what the document says on the screen. `base`: what to keep the unchanged objects of. */
  private show(base: Project = this.project) {
    const built = build(this.doc)
    for (const [id, path] of Object.entries(this.member.paths)) if (built.assets[id]) built.assets[id] = { ...built.assets[id], path }
    this.put(reuse(base, built))
    this.media?.check()
  }

  private put(project: Project) {
    this.project = project
    const s = useEditor.getState()
    // The store only asks how many steps there are; their names come from the room.
    useEditor.setState({ ...settle(project, s), past: Array<Project>(this.undo.undos).fill(project), future: Array<Project>(this.undo.redos).fill(project) })
  }

  private arrived(asset: Asset, light: boolean) {
    if (light && !this.member.light.includes(asset.id)) this.member.light.push(asset.id)
    useCollab.setState({ light: [...this.member.light] })
    this.saveSoon()
    // A new object makes the pictures and waveforms of this file be asked for again. Once more later: a failed
    // thumbnail is not retried for two seconds.
    const again = () => { const a = this.project.assets[asset.id]; if (a && this.attached) this.put({ ...this.project, assets: { ...this.project.assets, [asset.id]: { ...a, ...asset } } }) }
    again()
    setTimeout(again, 2200)
  }

  tell(part: Partial<Presence>) {
    Object.assign(this.presence, part)
    this.telling ??= setTimeout(() => {
      this.telling = undefined
      if (this.attached) this.awareness.setLocalState({ ...this.presence })
    }, TELL_MS)
  }

  private saveSoon() {
    this.saving ??= setTimeout(() => this.save(), 250)
  }

  save() {
    clearTimeout(this.saving)
    this.saving = undefined
    void memberships.put({ ...this.member, state: Y.encodeStateAsUpdate(this.doc) }).catch(() => notify('This computer could not keep your offline changes: its storage is full.'))
  }

  close(keep = true) {
    if (this.attached) {
      this.attached = false
      setRoom(null)
      this.media.stop()
      for (const off of this.off) off()
      if (keep) this.save()
    }
    clearTimeout(this.telling)
    this.net?.close()
    this.awareness.destroy()
    this.doc.destroy()
  }
}

let current: Session | null = null

function end(keep = true) {
  const s = current
  if (!s) return
  current = null
  s.close(keep)
  useEditor.setState({ past: [], future: [] })
  useCollab.setState({ status: null, link: '', peers: [], transfers: {}, light: [] })
}

live.cursor = cursor => current?.tell({ cursor })
export const rename = (user: Who) => current?.tell({ user })

const random = (bytes: number) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** Make a room out of the open project. Returns the invite link. */
export async function share(server: string): Promise<string> {
  end()
  if (!(await flushSave())) throw new Error('The project is not saved yet, so it was not shared.')
  const project = useEditor.getState().project
  const doc = new Y.Doc()
  write(doc, null, project, false)
  const paths = Object.fromEntries(Object.values(project.assets).flatMap(a => (a.path ? [[a.id, a.path]] : [])))
  const session = new Session({ id: project.id, server, room: random(18), secret: random(24), paths, light: [] }, doc)
  try { await session.open(true) }
  catch (e) { session.close(); useCollab.setState({ status: null }); throw e }
  current = session
  session.attach()
  return useCollab.getState().link
}

/** Go into the room of an invite link. The open project is saved first and stays as it is. */
export async function join(invite: Invite): Promise<void> {
  if (current?.member.room === invite.room) return
  end()
  if (!(await flushSave())) throw new Error('The open project is not saved yet, so the room was not opened.')
  // Been here before: start from what was kept, offline changes included.
  const known = (await memberships.all<Membership>()).find(m => m.room === invite.room)
  const doc = new Y.Doc()
  if (known?.state) Y.applyUpdate(doc, known.state)
  const session = new Session({ paths: {}, light: [], ...known, ...invite, id: known?.id ?? '' }, doc)
  try {
    await session.open(false)
  } catch (e) {
    if (!known?.state) { session.close(); useCollab.setState({ status: null }); throw e }
    useCollab.setState({ status: 'offline' })
  }
  const project = build(doc)
  if (!project.id) { session.close(); useCollab.setState({ status: null }); throw new Error('This room is empty. Ask for a new link.') }
  session.member.id = project.id
  for (const [id, path] of Object.entries(session.member.paths)) if (project.assets[id]) project.assets[id] = { ...project.assets[id], path }
  adoptProject(project, false)
  current = session
  session.attach()
}

/** The open project belongs to a room: go back in, or carry on offline until the server answers. */
export function resume(member: Membership) {
  if (current?.member.id === member.id || useEditor.getState().project.id !== member.id) return
  end()
  const doc = new Y.Doc()
  if (member.state) Y.applyUpdate(doc, member.state)
  if (!build(doc).id) return
  const session = current = new Session(member, doc)
  useCollab.setState({ status: 'connecting' })
  session.attach()
  void session.open(false).catch(() => { if (current === session && useCollab.getState().status === 'connecting') useCollab.setState({ status: 'offline' }) })
}

/** Stop sharing on this computer. The project stays here as your own. */
export async function leave(): Promise<void> {
  if (!current) return
  const old = current.member.id
  end(false)
  await memberships.remove(old)
  // Its own id, so that joining the room again never writes over it.
  const mine = { ...useEditor.getState().project, id: newId() }
  await platform.storeProject(mine)
  adoptProject(mine, true)
  await platform.deleteProject(old)
}
