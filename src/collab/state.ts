/** What the screen shows about sharing. No Yjs here: outside a room none of it is loaded. */
import { create } from 'zustand'
import { database } from '../media/idb'
import type { Id } from '../core/types'

export interface Who { name: string; color: string }
export interface Cursor { frame: number; lane: number; down: number }
export interface Presence { user: Who; playhead: number; selection: Id[]; cursor: Cursor | null }
export interface Peer extends Presence { id: number }

/** A copy of a file on its way: not here yet, being sent from here, or too big to send. */
export type Transfer = 'waiting' | 'sending' | 'tooBig'

interface CollabState {
  /** Null outside a room. */
  status: 'connecting' | 'online' | 'offline' | 'refused' | null
  link: string
  me: Who
  peers: Peer[]
  transfers: Record<Id, Transfer>
  /** Media this computer only has a light copy of. */
  light: Id[]
  /** The sharing window, and a link that is waiting to be joined. */
  dialog: { link: string } | null
}

const COLORS = ['#ff7a59', '#35c2b0', '#e86bd0', '#8ec63f', '#f5b731', '#7c8cff', '#ff5d73', '#4fb6ff']
const ADJECTIVES = ['Quick', 'Sunny', 'Brave', 'Lucky', 'Clever', 'Calm', 'Jolly', 'Swift']
const ANIMALS = ['Otter', 'Panda', 'Fox', 'Gecko', 'Heron', 'Koala', 'Lynx', 'Turtle']
const any = <T>(all: T[]) => all[Math.floor(Math.random() * all.length)]

const WHO = 'seender.who'
const SERVER = 'seender.server'

/** The name given before, or a friendly one. */
export function who(): Who {
  try {
    const saved = JSON.parse(localStorage.getItem(WHO) ?? '') as Who
    if (saved.name && saved.color) return saved
  } catch { /* none yet */ }
  return { name: `${any(ADJECTIVES)} ${any(ANIMALS)}`, color: any(COLORS) }
}
export const knownName = () => localStorage.getItem(WHO) !== null
export function saveWho(user: Who) {
  localStorage.setItem(WHO, JSON.stringify(user))
  useCollab.setState({ me: user })
}

/** The page's own address, when a server delivered the page. The desktop app has none, and GitHub Pages has no rooms: empty. */
const pageAddress = () => {
  if (!location.protocol.startsWith('http') || '__TAURI_INTERNALS__' in window) return 'http://127.0.0.1:8787'
  return location.hostname.endsWith('.github.io') ? '' : location.origin
}
export const serverAddress = () => localStorage.getItem(SERVER) || pageAddress()
export function saveServer(address: string) {
  const clean = address.trim().replace(/\/+$/, '')
  if (!clean || clean === pageAddress()) localStorage.removeItem(SERVER)
  else localStorage.setItem(SERVER, clean)
}

export interface Invite { server: string; room: string; secret: string }

/** The secret is after the #, so the browser never sends it when it asks for the page. */
export const makeLink = (i: Invite) => `${i.server}/#room=${i.room}.${i.secret}`
export function parseLink(text: string): Invite | null {
  const m = /^(https?:\/\/[^#\s]+?)\/?#room=([A-Za-z0-9_-]{16,64})\.([A-Za-z0-9_-]{20,128})$/.exec(text.trim())
  return m && { server: m[1].replace(/\/index\.html$/, '').replace(/\/+$/, ''), room: m[2], secret: m[3] }
}

/** A project of this computer that belongs to a room: opening it goes back in, also with what was changed offline. */
export interface Membership extends Invite {
  id: Id
  /** The shared document as this computer last had it. */
  state?: Uint8Array
  /** Where this computer's own files are (desktop). Never shared. */
  paths: Record<Id, string>
  light: Id[]
}
export const memberships = database('seender-collab', 'rooms', 'id')

export const useCollab = create<CollabState>(() => ({
  status: null, link: '', me: who(), peers: [], transfers: {}, light: [], dialog: null,
}))

/** Where the screen reports the pointer to; the room fills it in. */
export const live = { cursor: (_: Cursor | null) => {} }
