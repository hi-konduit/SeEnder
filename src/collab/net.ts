/** One connection to the relay: keeps the document and who is here in step, and comes back by itself. */
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates, type Awareness } from 'y-protocols/awareness'
import * as sync from 'y-protocols/sync'
import type * as Y from 'yjs'
import type { Invite } from './state'

/** The same numbers as in server/index.mjs. */
const MESSAGE = { sync: 0, awareness: 1, hello: 2, welcome: 3, refused: 4, ping: 5 }
export const REMOTE = 'remote'
const PING_MS = 3000, SILENT_MS = 10_000

export interface Events {
  online(): void
  offline(): void
  /** The server will not let us in: asking again would not help. */
  refused(why: string): void
}

export function connect(invite: Invite, create: boolean, doc: Y.Doc, awareness: Awareness, on: Events) {
  let socket: WebSocket | null = null
  let welcomed = false, over = false, heard = 0, wait = 500
  let again: ReturnType<typeof setTimeout> | undefined

  const send = (type: number, write?: (e: encoding.Encoder) => void) => {
    if (socket?.readyState !== WebSocket.OPEN) return
    const e = encoding.createEncoder()
    encoding.writeVarUint(e, type)
    write?.(e)
    socket.send(encoding.toUint8Array(e))
  }
  const tell = (ids: number[]) => send(MESSAGE.awareness, e => encoding.writeVarUint8Array(e, encodeAwarenessUpdate(awareness, ids)))

  const onUpdate = (update: Uint8Array, origin: unknown) => { if (origin !== REMOTE && welcomed) send(MESSAGE.sync, e => sync.writeUpdate(e, update)) }
  const onAwareness = (_: unknown, origin: unknown) => { if (origin === 'local' && welcomed) tell([awareness.clientID]) }
  doc.on('update', onUpdate)
  awareness.on('update', onAwareness)

  function lost() {
    if (!socket) return
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null
    socket.close()
    socket = null
    welcomed = false
    // Without the server nobody's cursor is true any more.
    removeAwarenessStates(awareness, [...awareness.getStates().keys()].filter(id => id !== awareness.clientID), REMOTE)
    if (over) return
    on.offline()
    again = setTimeout(open, wait)
    wait = Math.min(5000, wait * 1.6)
  }

  function open() {
    clearTimeout(again)
    if (over || socket) return
    try { socket = new WebSocket(`${invite.server.replace(/^http/, 'ws')}/ws/${invite.room}`) }
    catch { over = true; return on.refused('That server address does not work.') }
    socket.binaryType = 'arraybuffer'
    heard = Date.now()
    socket.onopen = () => send(MESSAGE.hello, e => { encoding.writeVarString(e, invite.secret); encoding.writeVarUint(e, create ? 1 : 0) })
    socket.onclose = socket.onerror = lost
    socket.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      heard = Date.now()
      const d = decoding.createDecoder(new Uint8Array(data))
      const type = decoding.readVarUint(d)
      if (type === MESSAGE.welcome) {
        welcomed = true
        send(MESSAGE.sync, e => sync.writeSyncStep1(e, doc))
        if (awareness.getLocalState()) tell([awareness.clientID])
      } else if (type === MESSAGE.sync) {
        const answer = encoding.createEncoder()
        encoding.writeVarUint(answer, MESSAGE.sync)
        const kind = sync.readSyncMessage(d, answer, doc, REMOTE)
        if (encoding.length(answer) > 1) socket?.send(encoding.toUint8Array(answer))
        // The server's answer to our question: now we have everything it has.
        if (kind === sync.messageYjsSyncStep2) { wait = 500; on.online() }
      } else if (type === MESSAGE.awareness) applyAwarenessUpdate(awareness, decoding.readVarUint8Array(d), REMOTE)
      else if (type === MESSAGE.refused) {
        const why = decoding.readVarString(d)
        // Before we were in, the link or the room is wrong. Later it is a limit, and waiting helps.
        if (!welcomed) { over = true; lost(); on.refused(why) }
      }
    }
  }

  const beat = setInterval(() => {
    if (!socket) return
    if (Date.now() - heard > SILENT_MS) return lost()
    send(MESSAGE.ping)
  }, PING_MS)
  const back = () => { wait = 500; open() }
  window.addEventListener('online', back)
  window.addEventListener('offline', lost)
  open()

  return {
    close() {
      // Say goodbye, so that our cursor goes at once.
      removeAwarenessStates(awareness, [awareness.clientID], 'local')
      over = true
      clearInterval(beat)
      clearTimeout(again)
      window.removeEventListener('online', back)
      window.removeEventListener('offline', lost)
      doc.off('update', onUpdate)
      awareness.off('update', onAwareness)
      lost()
    },
  }
}
