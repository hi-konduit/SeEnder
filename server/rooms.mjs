/**
 * Rooms on disk: <data>/<room>/meta.json (a hash of the secret), log.bin (the document as appended updates, each with its
 * length in front; squeezed into one now and then) and media/<asset id>.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Awareness, removeAwarenessStates } from 'y-protocols/awareness'
import * as Y from 'yjs'

export const ROOM_ID = /^[A-Za-z0-9_-]{16,64}$/
export const ASSET_ID = /^[A-Za-z0-9_-]{1,64}$/
export const SECRET = /^[A-Za-z0-9_-]{20,128}$/
const SQUEEZE_BYTES = 1 << 20

const hash = secret => createHash('sha256').update(secret).digest()

export class Rooms {
  constructor(data, { maxRooms, maxBytes, maxDocBytes }) {
    Object.assign(this, { data, maxRooms, maxBytes, maxDocBytes, open: new Map(), bytes: 0 })
    fs.mkdirSync(data, { recursive: true })
    for (const entry of fs.readdirSync(data, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const file = path.join(entry.parentPath, entry.name)
      // Uploads cut off by a stop are thrown away.
      if (entry.name.endsWith('.part')) fs.rmSync(file)
      else this.bytes += fs.statSync(file).size
    }
    this.count = fs.readdirSync(data).length
  }

  dir(id) { return path.join(this.data, id) }

  /** Null when there is no such room or the secret is wrong. `create` makes a missing one. */
  check(id, secret, create = false) {
    if (!ROOM_ID.test(id) || !SECRET.test(secret)) return null
    const meta = path.join(this.dir(id), 'meta.json')
    if (!fs.existsSync(meta)) {
      if (!create || this.count >= this.maxRooms || this.bytes >= this.maxBytes) return null
      fs.mkdirSync(path.join(this.dir(id), 'media'), { recursive: true })
      fs.writeFileSync(meta, JSON.stringify({ secret: hash(secret).toString('hex'), made: new Date().toISOString() }))
      this.count++
    }
    const known = Buffer.from(JSON.parse(fs.readFileSync(meta, 'utf8')).secret, 'hex')
    return timingSafeEqual(known, hash(secret)) ? this.dir(id) : null
  }

  /** The room in memory. */
  get(id) {
    let room = this.open.get(id)
    if (!room) this.open.set(id, (room = new Room(this, id)))
    clearTimeout(room.idle)
    return room
  }

  /** Forget a room nobody is in, after a while. */
  leave(room, after = 30_000) {
    if (room.clients.size) return
    clearTimeout(room.idle)
    room.idle = setTimeout(() => this.close(room), after)
  }

  close(room) {
    clearTimeout(room.idle)
    if (!this.open.delete(room.id)) return
    room.squeeze()
    room.awareness.destroy()
    room.doc.destroy()
  }

  stop() { for (const room of [...this.open.values()]) this.close(room) }
}

class Room {
  constructor(rooms, id) {
    Object.assign(this, { rooms, id, log: path.join(rooms.dir(id), 'log.bin'), clients: new Set(), doc: new Y.Doc(), size: 0, squeezed: 0, idle: null })
    this.load()
    this.awareness = new Awareness(this.doc)
    this.awareness.setLocalState(null)
    this.doc.on('update', update => this.append(update))
  }

  load() {
    if (!fs.existsSync(this.log)) return
    const file = fs.readFileSync(this.log)
    let at = 0
    while (at + 4 <= file.length) {
      const length = file.readUInt32LE(at)
      if (at + 4 + length > file.length) break
      Y.applyUpdate(this.doc, file.subarray(at + 4, at + 4 + length))
      at += 4 + length
    }
    // A record cut off by a crash: drop it, so that later ones can be read.
    if (at < file.length) { fs.truncateSync(this.log, at); this.rooms.bytes -= file.length - at }
    this.size = at
  }

  get full() { return this.size > this.rooms.maxDocBytes || this.rooms.bytes >= this.rooms.maxBytes }

  record(update) {
    const head = Buffer.alloc(4)
    head.writeUInt32LE(update.length)
    return Buffer.concat([head, update])
  }

  append(update) {
    const data = this.record(update)
    fs.appendFileSync(this.log, data)
    this.size += data.length
    this.rooms.bytes += data.length
    if (this.size > Math.max(SQUEEZE_BYTES, this.squeezed * 2)) this.squeeze()
  }

  squeeze() {
    if (!this.size) return
    const data = this.record(Y.encodeStateAsUpdate(this.doc))
    fs.writeFileSync(`${this.log}.new`, data)
    fs.renameSync(`${this.log}.new`, this.log)
    this.rooms.bytes += data.length - this.size
    this.size = this.squeezed = data.length
  }

  drop(ids) { removeAwarenessStates(this.awareness, ids, null) }
}
