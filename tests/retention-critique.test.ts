/** Against a fake server on this computer only. No real provider is ever called and no real key is used. */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as ops from '../src/core/ops'
import { askCritique, describeFilm, type Provider } from '../src/retention/critique'
import { gradeProject } from '../src/retention/grade'

let server: Server, base: string
let seen: { url: string; headers: IncomingHttpHeaders; body: any }
let reply: { status: number; body: string; headers?: Record<string, string>; hang?: boolean }

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', d => (raw += d))
    req.on('end', () => {
      seen = { url: req.url!, headers: req.headers, body: JSON.parse(raw) }
      if (reply.hang) return
      res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers })
      res.end(reply.body)
    })
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.closeAllConnections(); server.close() })

const KEY = 'fake-key-for-tests'
const ask = (provider: Provider, signal = new AbortController().signal) => askCritique({ provider, model: 'fake-model', key: KEY, base }, 'the film', signal)
const ok = (body: unknown) => { reply = { status: 200, body: JSON.stringify(body) } }

describe('the three providers', () => {
  it('Anthropic: browser header, key in Authorization, text blocks joined', async () => {
    ok({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Good hook.' }], stop_reason: 'end_turn' })
    expect(await ask('anthropic')).toBe('Good hook.')
    expect(seen.url).toBe('/v1/messages')
    expect(seen.headers['anthropic-dangerous-direct-browser-access']).toBe('true')
    expect(seen.headers['anthropic-version']).toBe('2026-10-21')
    expect(seen.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(seen.body).toMatchObject({ model: 'fake-model', messages: [{ role: 'user', content: 'the film' }] })
    expect(seen.body.system).toContain('Hook')
  })
  it('OpenAI-compatible', async () => {
    ok({ choices: [{ message: { content: 'Cut faster.' }, finish_reason: 'stop' }] })
    expect(await ask('openai')).toBe('Cut faster.')
    expect(seen.url).toBe('/chat/completions')
    expect(seen.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(seen.body.messages.map((m: any) => m.role)).toEqual(['system', 'user'])
  })
  it('Gemini: key in its header and not in the address, nothing stored', async () => {
    ok({ status: 'completed', steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text: 'Nice ending.' }] }] })
    expect(await ask('gemini')).toBe('Nice ending.')
    expect(seen.url).toBe('/v1beta/interactions')
    expect(seen.headers['x-goog-api-key']).toBe(KEY)
    expect(seen.body).toMatchObject({ input: 'the film', store: false })
  })
})

describe('clear errors', () => {
  it('a wrong key, without repeating the key', async () => {
    reply = { status: 401, body: JSON.stringify({ error: { message: `bad key ${KEY}` } }) }
    const error = await ask('anthropic').catch((e: Error) => e.message)
    expect(error).toContain('did not accept the key')
    expect(error).not.toContain(KEY)
  })
  it('rate limit and server trouble, sent once', async () => {
    reply = { status: 429, body: '{}' }
    await expect(ask('openai')).rejects.toThrow('Too many requests')
    reply = { status: 529, body: 'not json' }
    await expect(ask('anthropic')).rejects.toThrow('having trouble')
  })
  it('a cut off or refused answer says so', async () => {
    ok({ choices: [{ message: { content: 'Half' }, finish_reason: 'length' }] })
    expect(await ask('openai')).toContain('cut off')
    ok({ content: [], stop_reason: 'refusal' })
    await expect(ask('anthropic')).rejects.toThrow('declined')
  })
  it('does not follow a redirect with the key', async () => {
    reply = { status: 307, body: '', headers: { location: 'http://127.0.0.1:1/x' } }
    await expect(ask('gemini')).rejects.toThrow('Could not reach')
  })
  it('can be cancelled', async () => {
    reply = { status: 200, body: '', hang: true }
    const stop = new AbortController()
    const asked = ask('openai', stop.signal)
    setTimeout(() => stop.abort(), 50)
    await expect(asked).rejects.toThrow('Cancelled')
  })
  it('refuses a plain http address elsewhere, before anything is sent', async () => {
    await expect(askCritique({ provider: 'openai', model: 'm', key: KEY, base: 'http://example.com/v1' }, 'x', new AbortController().signal)).rejects.toThrow('https')
  })
})

it('describes the film in text: kind, times, names, title text, numbers and reasons', () => {
  let p = ops.createProject('t', { num: 30, den: 1 }, 1080, 1920)
  p = ops.addAsset(p, { id: 'a', kind: 'video', name: 'beach.mp4', seconds: 10, hasVideo: true, hasAudio: true, size: 1, path: '/home/someone/beach.mp4' })
  p = ops.appendClips(p, [ops.clipFromAsset(p, p.assets.a)])
  p = ops.connectClip(p, ops.titleClip(p, 'Wait for it'), 30)
  const row = (v: number) => new Float32Array(50).fill(v)
  const analyses = { a: { assetId: 'a', perSecond: 5, motion: row(0.05), loudness: row(-20), brightness: row(0.5) } }
  const text = describeFilm(p, gradeProject(p, analyses), analyses)
  for (const part of ['vertical short', '10.0 s', '"beach"', 'Wait for it', 'motion 0.050', 'loudness -20 dBFS', 'reasons:', '0:01.0-0:04.0'])
    expect(text).toContain(part)
  expect(text).not.toContain('/home/')
})
