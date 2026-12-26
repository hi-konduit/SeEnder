/** The SeEnder relay: `npm start`. Settings are environment variables; see README.md. */
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { randomBytes } from 'node:crypto'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { WebSocketServer } from 'ws'
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import * as sync from 'y-protocols/sync'
import { bucket, isHome, UploadLimit } from './limit.mjs'
import { ASSET_ID, ROOM_ID, Rooms } from './rooms.mjs'

/** First number of every message. The app has the same list in src/collab/net.ts. */
export const MESSAGE = { sync: 0, awareness: 1, hello: 2, welcome: 3, refused: 4, ping: 5 }

const MB = 1024 * 1024
const CHUNK = 64 * 1024
const MAX_MESSAGE = 16 * MB
const MAX_PEOPLE = 24
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
}

export function settings(env = process.env) {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return {
    host: env.SEENDER_HOST || '127.0.0.1',
    port: Number(env.SEENDER_PORT ?? 8787),
    data: path.resolve(env.SEENDER_DATA || path.join(here, 'data')),
    dist: path.resolve(env.SEENDER_DIST || path.join(here, '..', 'dist')),
    gameCheck: env.SEENDER_GAME_CHECK ?? 'http://192.168.12.130:19199/mc',
    public: env.SEENDER_PUBLIC === '1',
    cert: env.SEENDER_TLS_CERT, key: env.SEENDER_TLS_KEY,
    maxRooms: Number(env.SEENDER_MAX_ROOMS || 100),
    maxFile: Number(env.SEENDER_MAX_FILE_MB || 2048) * MB,
    maxBytes: Number(env.SEENDER_MAX_DISK_MB || 20_000) * MB,
    maxDocBytes: 64 * MB,
  }
}

const message = (type, write) => {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, type)
  write?.(e)
  return encoding.toUint8Array(e)
}

export async function startServer(options = {}) {
  const config = { ...settings(), ...options }
  const rooms = new Rooms(config.data, config)
  const limit = new UploadLimit(config.gameCheck)
  const outside = request => config.public || !isHome(request.socket.remoteAddress)
  /** Requests, per address. */
  const callers = new Map()
  const allowed = address => {
    let take = callers.get(address)
    if (!take) callers.set(address, (take = bucket(50, 600)))
    return take()
  }
  const forget = setInterval(() => callers.clear(), 10 * 60_000)

  const reply = (res, status, body = '', headers = {}) => {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers })
    res.end(body)
  }

  // ---------------------------------------------------------------- media

  async function sendFile(req, res, file, size) {
    let from = 0, to = size - 1, status = 200
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
    if (range && (range[1] || range[2])) {
      if (range[1]) { from = Number(range[1]); if (range[2]) to = Math.min(to, Number(range[2])) }
      else from = Math.max(0, size - Number(range[2]))
      if (from > to || from >= size) return reply(res, 416, '', { 'content-range': `bytes */${size}` })
      status = 206
    }
    res.writeHead(status, {
      'content-type': 'application/octet-stream', 'content-length': to - from + 1, 'accept-ranges': 'bytes', 'cache-control': 'no-store',
      ...(status === 206 && { 'content-range': `bytes ${from}-${to}/${size}` }),
    })
    if (req.method === 'HEAD' || size === 0) return res.end()
    const slowed = outside(req)
    if (slowed) await limit.begin()
    try {
      for await (const chunk of fs.createReadStream(file, { start: from, end: to, highWaterMark: CHUNK })) {
        if (slowed) await limit.take(chunk.length)
        if (res.destroyed) return
        if (!res.write(chunk)) await new Promise(done => { const go = () => { res.off('drain', go); res.off('close', go); done() }; res.on('drain', go); res.on('close', go) })
      }
      res.end()
    } finally {
      if (slowed) limit.end()
    }
  }

  /** Uploads under way, so that the same one is not written twice at once. */
  const writing = new Set()

  /** The whole file, or the next piece of it with `content-range: bytes a-b/total`. */
  async function receive(req, res, file) {
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(req.headers['content-range'] ?? '')
    const length = Number(req.headers['content-length'])
    if (!Number.isInteger(length) || length < 0) return reply(res, 411, 'the size must be said first')
    const from = range ? Number(range[1]) : 0, total = range ? Number(range[3]) : length
    if (range && (Number(range[2]) - from + 1 !== length || from + length > total)) return reply(res, 400, 'bad range')
    if (total > config.maxFile) return reply(res, 413, 'that file is too big for this server')
    const upload = String(req.headers['x-upload'] ?? '')
    if (upload && !ASSET_ID.test(upload)) return reply(res, 400, 'bad upload id')
    const part = `${file}.${upload || randomBytes(8).toString('hex')}.part`
    if (writing.has(part)) return reply(res, 409, 'already being sent')
    const had = fs.existsSync(part) ? fs.statSync(part).size : 0
    if (from && had !== from) return reply(res, 409, String(had))
    if (rooms.bytes + length > config.maxBytes) return reply(res, 507, 'the server is full')
    writing.add(part)
    // Reserved before it arrives, so that many at once cannot go over the limit.
    rooms.bytes += length - (from ? 0 : had)
    let got = 0
    const out = fs.createWriteStream(part, { flags: from ? 'a' : 'w' })
    try {
      for await (const chunk of req) {
        got += chunk.length
        if (got > length) throw new Error('too much')
        if (!out.write(chunk)) await once(out, 'drain')
      }
      if (got !== length) throw new Error('cut off')
      await new Promise((done, fail) => out.end(e => (e ? fail(e) : done())))
      if (from + length < total) return reply(res, 202)
      const old = fs.existsSync(file) ? fs.statSync(file).size : 0
      fs.renameSync(part, file)
      rooms.bytes -= old
      reply(res, 201)
    } catch {
      out.destroy()
      fs.rmSync(part, { force: true })
      rooms.bytes -= from + length
      if (!res.headersSent && !res.destroyed) reply(res, 400, 'the upload did not finish')
    } finally {
      writing.delete(part)
    }
  }

  async function media(req, res, id, asset) {
    const secret = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''
    const dir = ROOM_ID.test(id) && ASSET_ID.test(asset) ? rooms.check(id, secret) : null
    if (!dir) return reply(res, 403, 'no')
    const file = path.join(dir, 'media', asset)
    if (req.method === 'PUT') return receive(req, res, file)
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405)
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    return stat ? sendFile(req, res, file, stat.size) : reply(res, 404)
  }

  // ---------------------------------------------------------------- the web app

  function app(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405)
    let file = path.join(config.dist, path.normalize(`/${pathname}`))
    if (pathname.endsWith('/')) file = path.join(file, 'index.html')
    const stat = file.startsWith(config.dist + path.sep) ? fs.statSync(file, { throwIfNoEntry: false }) : null
    if (!stat?.isFile()) return reply(res, 404, pathname === '/' ? 'The relay runs. The app is not built here: run "npm run build" in the SeEnder folder.' : 'not found')
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'content-length': stat.size, 'referrer-policy': 'no-referrer' })
    if (req.method === 'HEAD') return res.end()
    fs.createReadStream(file).pipe(res)
  }

  function handle(req, res) {
    // The desktop app's page is not from this address. The secret, not the origin, is what lets someone in.
    res.setHeader('access-control-allow-origin', '*')
    res.setHeader('x-content-type-options', 'nosniff')
    if (req.method === 'OPTIONS') {
      return reply(res, 204, '', { 'access-control-allow-methods': 'GET, HEAD, PUT', 'access-control-allow-headers': 'authorization, content-range, x-upload, range', 'access-control-max-age': '600' })
    }
    if (!allowed(req.socket.remoteAddress)) return reply(res, 429, 'too many requests')
    let pathname
    try { pathname = decodeURIComponent((req.url ?? '/').split('?')[0]) } catch { return reply(res, 400) }
    if (pathname.startsWith('/rooms/')) {
      const m = /^\/rooms\/([^/]+)\/media\/([^/]+)$/.exec(pathname)
      if (!m) return reply(res, 404)
      return media(req, res, m[1], m[2]).catch(e => { console.error(e.message); res.destroy() })
    }
    app(req, res, pathname)
  }

  // ---------------------------------------------------------------- the document and who is here

  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE })
  function join(socket, id) {
    let room = null
    const mine = new Set()
    const messages = bucket(300, 1500), bytes = bucket(4 * MB, 3 * MAX_MESSAGE)
    const send = data => { if (socket.readyState === socket.OPEN) socket.send(data) }
    const shut = why => { send(message(MESSAGE.refused, e => encoding.writeVarString(e, why))); socket.close(1008) }
    const onUpdate = (update, origin) => { if (origin !== socket) send(message(MESSAGE.sync, e => sync.writeUpdate(e, update))) }
    const onAwareness = ({ added, updated, removed }, origin) => {
      if (origin === socket) { for (const c of added) mine.add(c); for (const c of removed) mine.delete(c) }
      send(message(MESSAGE.awareness, e => encoding.writeVarUint8Array(e, encodeAwarenessUpdate(room.awareness, [...added, ...updated, ...removed]))))
    }
    const late = setTimeout(() => socket.close(1008), 5000)
    socket.alive = true
    socket.on('pong', () => (socket.alive = true))
    socket.on('error', () => {})

    socket.on('message', (data, binary) => {
      if (!binary || !messages() || !bytes(data.length)) return shut('Too much at once.')
      try {
        const d = decoding.createDecoder(data)
        const type = decoding.readVarUint(d)
        if (!room) {
          if (type !== MESSAGE.hello) return shut('Who are you?')
          const secret = decoding.readVarString(d), create = decoding.readVarUint(d) === 1
          if (!rooms.check(id, secret, create)) return shut(create && !fs.existsSync(rooms.dir(id)) ? 'This server cannot take another room.' : 'This link does not work. Ask for a new one.')
          const found = rooms.get(id)
          if (found.clients.size >= MAX_PEOPLE) return shut('This room is full.')
          room = found
          clearTimeout(late)
          room.clients.add(socket)
          room.doc.on('update', onUpdate)
          room.awareness.on('update', onAwareness)
          send(message(MESSAGE.welcome))
          send(message(MESSAGE.sync, e => sync.writeSyncStep1(e, room.doc)))
          const here = [...room.awareness.getStates().keys()]
          if (here.length) send(message(MESSAGE.awareness, e => encoding.writeVarUint8Array(e, encodeAwarenessUpdate(room.awareness, here))))
        } else if (type === MESSAGE.sync) {
          const answer = encoding.createEncoder()
          encoding.writeVarUint(answer, MESSAGE.sync)
          // Writing is refused when the room is full; reading still works.
          if (room.full && decoding.peekVarUint(d) !== sync.messageYjsSyncStep1) return shut('This room is full.')
          sync.readSyncMessage(d, answer, room.doc, socket, e => { throw e })
          if (encoding.length(answer) > 1) send(encoding.toUint8Array(answer))
        } else if (type === MESSAGE.awareness) {
          const update = decoding.readVarUint8Array(d)
          if (update.length > 16 * 1024) return shut('Too much at once.')
          applyAwarenessUpdate(room.awareness, update, socket)
        } else if (type === MESSAGE.ping) send(message(MESSAGE.ping))
      } catch {
        shut('That message could not be read.')
      }
    })

    socket.on('close', () => {
      clearTimeout(late)
      if (!room) return
      room.clients.delete(socket)
      room.doc.off('update', onUpdate)
      room.awareness.off('update', onAwareness)
      room.drop([...mine])
      rooms.leave(room)
    })
  }

  // A connection that stopped answering is dropped within a few seconds, so that its cursor goes away.
  const heartbeat = setInterval(() => {
    for (const socket of sockets.clients) {
      if (!socket.alive) { socket.terminate(); continue }
      socket.alive = false
      socket.ping()
    }
  }, 3000)

  const server = config.cert && config.key
    ? https.createServer({ cert: fs.readFileSync(config.cert), key: fs.readFileSync(config.key) }, handle)
    : http.createServer(handle)
  server.on('upgrade', (req, socket, head) => {
    const id = /^\/ws\/([^/?]+)$/.exec(req.url ?? '')?.[1]
    if (!id || !ROOM_ID.test(id) || sockets.clients.size >= 200 || !allowed(req.socket.remoteAddress)) return socket.destroy()
    sockets.handleUpgrade(req, socket, head, ws => join(ws, id))
  })
  await new Promise((done, fail) => server.once('error', fail).listen(config.port, config.host, done))

  return {
    config,
    port: server.address().port,
    async stop() {
      clearInterval(heartbeat)
      clearInterval(forget)
      for (const socket of sockets.clients) socket.terminate()
      server.closeAllConnections()
      await new Promise(done => server.close(done))
      rooms.stop()
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const running = await startServer()
  const { host, data } = running.config
  console.log(`SeEnder relay on ${running.config.cert ? 'https' : 'http'}://${host}:${running.port}  (rooms in ${data})`)
  if (host === '127.0.0.1') console.log('Only this computer can reach it. Set SEENDER_HOST=0.0.0.0 to let the home network in.')
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void running.stop().then(() => process.exit(0)))
}
