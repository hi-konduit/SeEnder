/** The real relay, spoken to with the app's own connection code and with plain HTTP. */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { connect } from '../../src/collab/net'
import { parseLink } from '../../src/collab/state'
// @ts-ignore plain JavaScript without types
import { startServer } from '../../server/index.mjs'
// @ts-ignore
import { isHome } from '../../server/limit.mjs'

Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {} } })

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'seender-relay-'))
const ROOM = 'roomroomroomroom1234', SECRET = 'secretsecretsecretsecret'
let answer: string | null = '0'
const check = http.createServer((_, res) => { if (answer !== null) res.end(answer) })
let server: { port: number; stop(): Promise<void> }
const options = () => ({ port: 0, data, public: false, gameCheck: `http://127.0.0.1:${(check.address() as { port: number }).port}/mc`, maxFile: 8 * 1024 * 1024, dist: path.join(data, 'no-dist') })
const base = () => `http://127.0.0.1:${server.port}`
const media = (asset: string, room = ROOM) => `${base()}/rooms/${room}/media/${asset}`
const auth = { authorization: `Bearer ${SECRET}` }

function client(secret = SECRET, create = false, room = ROOM) {
  const doc = new Y.Doc()
  const awareness = new Awareness(doc)
  let net!: ReturnType<typeof connect>
  const ready = new Promise<string>(done => {
    net = connect({ server: base(), room, secret }, create, doc, awareness, { online: () => done('online'), offline: () => done('offline'), refused: why => done(why) })
  })
  return { doc, awareness, ready, close: () => { net.close(); awareness.destroy() } }
}
const until = async (test: () => boolean) => { for (let i = 0; i < 200 && !test(); i++) await new Promise(r => setTimeout(r, 25)); expect(test()).toBe(true) }

beforeAll(async () => {
  await new Promise<void>(done => check.listen(0, '127.0.0.1', done))
  server = await startServer(options())
})
afterAll(async () => {
  await server.stop()
  check.closeAllConnections()
  check.close()
  fs.rmSync(data, { recursive: true, force: true })
})

describe('the relay', () => {
  it('makes a room, keeps two people in step and shows who is there', async () => {
    const a = client(SECRET, true)
    expect(await a.ready).toBe('online')
    a.doc.getMap('m').set('x', 1)
    const b = client()
    expect(await b.ready).toBe('online')
    await until(() => b.doc.getMap('m').get('x') === 1)
    a.awareness.setLocalState({ user: 'a' })
    await until(() => b.awareness.getStates().has(a.doc.clientID))
    a.close()
    await until(() => !b.awareness.getStates().has(a.doc.clientID))
    b.close()
  })

  it('lets nobody in without the secret, and makes no room by guessing', async () => {
    for (const c of [client('wrongwrongwrongwrongwrong'), client(SECRET, false, 'nosuchroomnosuchroom'), client('wrongwrongwrongwrongwrong', true)]) {
      expect(await c.ready).toContain('not work')
      expect(c.doc.getMap('m').size).toBe(0)
      c.close()
    }
    expect((await fetch(media('x'))).status).toBe(403)
    expect((await fetch(media('x'), { headers: { authorization: 'Bearer wrongwrongwrongwrongwrong' } })).status).toBe(403)
    expect((await fetch(media('x'), { method: 'PUT', body: 'no' })).status).toBe(403)
    expect(fs.readdirSync(data)).toEqual([ROOM])
  })

  it('refuses ids that could leave the folder', async () => {
    const get = (p: string) => new Promise<number>(done => http.get({ port: server.port, path: p, headers: auth }, r => { r.resume(); done(r.statusCode!) }))
    for (const p of [`/rooms/${ROOM}/media/..`, `/rooms/${ROOM}/media/%2e%2e%2fmeta.json`, `/rooms/..%2f..%2f/media/x`, `/rooms/${ROOM}/media/a.b`])
      expect([403, 404], p).toContain(await get(p))
    for (const p of ['/../../etc/passwd', '/%2e%2e/%2e%2e/etc/passwd', `/../${ROOM}/meta.json`]) expect(await get(p), p).toBe(404)
  })

  it('takes a file whole or in pieces, gives ranges, and has a size limit', async () => {
    const body = Buffer.from(Array.from({ length: 100_000 }, (_, i) => i % 251))
    const put = (asset: string, piece: Buffer, range?: string) => fetch(media(asset), { method: 'PUT', body: new Uint8Array(piece), headers: { ...auth, 'x-upload': 'u1', ...(range && { 'content-range': range }) } })
    expect((await put('whole', body)).status).toBe(201)
    expect((await put('pieces', body.subarray(0, 60_000), 'bytes 0-59999/100000')).status).toBe(202)
    expect((await fetch(media('pieces'), { headers: auth })).status).toBe(404)
    expect((await put('pieces', body.subarray(60_000), 'bytes 60000-99999/100000')).status).toBe(201)
    for (const asset of ['whole', 'pieces']) expect(Buffer.from(await (await fetch(media(asset), { headers: auth })).arrayBuffer()).equals(body)).toBe(true)
    const part = await fetch(media('whole'), { headers: { ...auth, range: 'bytes=10-19' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 10-19/100000')
    expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([...body.subarray(10, 20)])
    const tail = await fetch(media('whole'), { headers: { ...auth, range: 'bytes=-5' } })
    expect([...new Uint8Array(await tail.arrayBuffer())]).toEqual([...body.subarray(-5)])
    expect((await fetch(media('whole'), { headers: { ...auth, range: 'bytes=200000-' } })).status).toBe(416)
    expect((await put('huge', Buffer.alloc(9 * 1024 * 1024))).status).toBe(413)
    expect(fs.readdirSync(path.join(data, ROOM, 'media')).sort()).toEqual(['pieces', 'whole'])
  })

  it('keeps rooms over a restart, also after a cut-off write', async () => {
    const a = client()
    await a.ready
    a.doc.getMap('m').set('y', 'kept')
    await until(() => fs.statSync(path.join(data, ROOM, 'log.bin')).size > 20)
    await new Promise(r => setTimeout(r, 100))
    a.close()
    await server.stop()
    fs.appendFileSync(path.join(data, ROOM, 'log.bin'), Buffer.from([200, 0, 0, 0, 1, 2]))
    server = await startServer(options())
    const b = client()
    expect(await b.ready).toBe('online')
    await until(() => b.doc.getMap('m').get('y') === 'kept' && b.doc.getMap('m').get('x') === 1)
    expect((await fetch(media('whole'), { headers: auth })).status).toBe(200)
    b.close()
  })

  it('sends at most 1500 KB/s out of the home while Angelo plays, all downloads together', async () => {
    await server.stop()
    server = await startServer({ ...options(), public: true })
    const size = 2 * 1024 * 1024
    expect((await fetch(media('big'), { method: 'PUT', body: new Uint8Array(size), headers: auth })).status).toBe(201)
    /** KB a second (1 KB = 1000 bytes) for this many downloads at once. */
    const speed = async (times = 2) => {
      const started = performance.now()
      await Promise.all(Array.from({ length: times }, async () => expect((await (await fetch(media('big'), { headers: auth })).arrayBuffer()).byteLength).toBe(size)))
      return (size * times) / (performance.now() - started)
    }
    for (const [says, slow] of [['1', true], [null, true], ['0', false]] as const) {
      answer = says
      const measured = await speed()
      console.log(`game check ${says ?? 'no answer'}: ${Math.round(measured)} KB/s`)
      if (slow) { expect(measured).toBeLessThanOrEqual(1500); expect(measured).toBeGreaterThan(900) }
      else expect(measured).toBeGreaterThan(10_000)
    }
  }, 30_000)

  it('knows which addresses are at home', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '192.168.12.130', '172.16.0.1', '172.31.255.1', '::1', 'fd12::1', '::ffff:192.168.0.2']) expect(isHome(a), a).toBe(true)
    for (const a of ['8.8.8.8', '172.32.0.1', '100.100.1.1', '2001:db8::1', '::ffff:1.2.3.4', 'nonsense']) expect(isHome(a), a).toBe(false)
  })

  it('reads an invite link, and nothing else', () => {
    expect(parseLink(` http://10.0.0.5:8787/#room=${ROOM}.${SECRET} `)).toEqual({ server: 'http://10.0.0.5:8787', room: ROOM, secret: SECRET })
    for (const bad of ['', 'hello', `#room=${ROOM}.${SECRET}`, `http://x/#room=../..${SECRET}.${SECRET}`, `javascript://x/#room=${ROOM}.${SECRET}`]) expect(parseLink(bad)).toBeNull()
  })
})
