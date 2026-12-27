/**
 * The files behind the clips. Who has a file sends a light copy (or the file itself) to the room; who lacks it gets
 * that copy and keeps it on their computer. One file at a time.
 */
import { invoke } from '@tauri-apps/api/core'
import type * as Y from 'yjs'
import type { Asset, Id } from '../core/types'
import { createFile } from '../media/opfs'
import { ready, reopen, settled } from '../media/proxies'
import { analyzeAsset } from '../media/measure'
import { platform } from '../platform'
import { provideAnalyses } from '../retention/live'
import { sharedMedia } from './doc'
import { readAnalyses, shareAnalysis, sharedAnalyses } from './measured'
import { useCollab, type Invite, type Transfer } from './state'

const MB = 1024 * 1024
/** Without a light copy, a video is only sent when it is smaller than this. */
const ORIGINAL_LIMIT = 200 * MB
const PIECE = 4 * MB, SLOW_PIECE = 256 * 1024

export interface CopyHost {
  invite: Invite
  doc: Y.Doc
  assets(): Asset[]
  paths: Record<Id, string>
  light: Id[]
  /** A file has arrived on this computer. */
  arrived(asset: Asset, light: boolean): void
}

const address = (i: Invite, id: Id) => `${i.server}/rooms/${i.room}/media/${id}`
const auth = (i: Invite) => ({ authorization: `Bearer ${i.secret}` })

/** Bytes a second this computer may send there; 0 is no limit. Only the desktop app is asked to hold back. */
const uploadLimit = async (server: string) => (platform.kind === 'desktop' ? invoke<number>('upload_limit', { server }).catch(() => 1_500_000) : 0)

async function upload(invite: Invite, id: Id, data: Blob, signal: AbortSignal) {
  const tag = crypto.randomUUID()
  let limit = 0, asked = 0
  for (let at = 0; ;) {
    if (Date.now() - asked >= 5000) { limit = await uploadLimit(invite.server); asked = Date.now() }
    const piece = data.slice(at, at + (limit ? SLOW_PIECE : PIECE))
    const started = Date.now()
    const r = await fetch(address(invite, id), {
      // The bytes, not the Blob: the desktop app's Blob reads from disk, and fetch would send it as empty.
      method: 'PUT', body: await piece.arrayBuffer(), signal,
      headers: { ...auth(invite), 'x-upload': tag, ...(data.size && { 'content-range': `bytes ${at}-${at + piece.size - 1}/${data.size}` }) },
    })
    if (!r.ok) throw new Error(await r.text() || `the server said ${r.status}`)
    at += piece.size
    // Waited after the last piece too, so the next file does not start early.
    if (limit) await new Promise(done => setTimeout(done, (piece.size / limit) * 1000 - (Date.now() - started)))
    if (at >= data.size) return
  }
}

/** What to send for a file this computer has: the light copy, the file itself, or nothing when that is too much. */
async function copyFor(asset: Asset, original: Blob, signal: AbortSignal): Promise<{ data: Blob; light: boolean } | null> {
  if (asset.kind === 'video') {
    await settled(asset.id, signal)
    const proxy = await platform.openProxy(asset)
    if (proxy) return { data: proxy, light: true }
    if (original.size > ORIGINAL_LIMIT) return null
  }
  return { data: original, light: false }
}

/** Keep a file that came from the room where this computer keeps its media. Returns its path on the desktop. */
async function keep(asset: Asset, data: Blob): Promise<string | undefined> {
  if (platform.kind === 'web') {
    const writer = await createFile('media', asset.id)
    try { await writer.write(0, data); await writer.close() }
    catch (e) { await writer.abort(); throw e }
    return
  }
  const path = await invoke<string>('begin_media_copy', { id: asset.id, name: asset.name })
  for (let at = 0; at < data.size; at += 8 * MB)
    await invoke('write_chunk', new Uint8Array(await data.slice(at, at + 8 * MB).arrayBuffer()), { headers: { path: encodeURIComponent(path) } })
  return path
}

export function copies(host: CopyHost, problem: (text: string) => void) {
  const stop = new AbortController()
  const shared = sharedMedia(host.doc)
  const analyses = sharedAnalyses(host.doc)
  /** Files known to be here, so they are not looked for again. */
  const here = new Set<Id>()
  const failed = new Map<Id, number>()
  let running = false, again = false
  let later: ReturnType<typeof setTimeout> | undefined

  const mark = (id: Id, state: Transfer | null) => useCollab.setState(s => {
    if ((s.transfers[id] ?? null) === state) return s
    const { [id]: _, ...others } = s.transfers
    return { transfers: state ? { ...others, [id]: state } : others }
  })

  /** The others do not get this original, so they are told what was measured in it. Not waited for: it can take a while. */
  function tellMeasured(asset: Asset) {
    if (analyses.has(asset.id)) return
    void analyzeAsset(asset).then(a => { if (!stop.signal.aborted) shareAnalysis(host.doc, a) }, () => {}) // they measure their copy
  }

  async function one(asset: Asset) {
    const id = asset.id
    const there = shared.get(id)
    const original = here.has(id) && there ? null : await platform.open(asset).catch(() => null)
    if (original || here.has(id)) {
      here.add(id)
      if (original && there && !host.light.includes(id) && ('tooBig' in there || there.light)) tellMeasured(asset)
      // Only who has the real file sends it on.
      if (there || host.light.includes(id) || !original) return mark(id, null)
      mark(id, 'sending')
      const copy = await copyFor(asset, original, stop.signal)
      if (!copy || copy.light) tellMeasured(asset)
      if (!copy) { shared.set(id, { tooBig: true }); return mark(id, 'tooBig') }
      await upload(host.invite, id, copy.data, stop.signal)
      shared.set(id, { light: copy.light, size: copy.data.size })
      return mark(id, null)
    }
    if (await platform.openProxy(asset)) { here.add(id); host.arrived(asset, true); return mark(id, null) }
    if (!there) return mark(id, 'waiting')
    if ('tooBig' in there) return mark(id, 'tooBig')
    mark(id, 'waiting')
    const r = await fetch(address(host.invite, id), { headers: auth(host.invite), signal: stop.signal })
    if (!r.ok) throw new Error(`the server said ${r.status}`)
    const data = await r.blob()
    if (data.size !== there.size) throw new Error('the copy arrived cut off')
    let path: string | undefined
    if (there.light) await platform.storeProxy(asset, data)
    else path = await keep(asset, data)
    if (path) host.paths[id] = path
    here.add(id)
    // The viewer, thumbnails and sound look for the file again.
    if (there.light) ready(id); else reopen(id)
    host.arrived({ ...asset, ...(path && { path }) }, there.light)
    mark(id, null)
  }

  async function run() {
    if (running) { again = true; return }
    running = true
    do {
      again = false
      for (const asset of host.assets()) {
        if (stop.signal.aborted) return
        if (Date.now() - (failed.get(asset.id) ?? 0) < 8000) continue
        try { await one(asset) }
        catch (e) {
          if (stop.signal.aborted) return
          if (!failed.has(asset.id)) problem(`${asset.name} has not been shared yet: ${(e as Error).message}. SeEnder will keep trying.`)
          failed.set(asset.id, Date.now())
          clearTimeout(later)
          later = setTimeout(() => void run(), 8500)
        }
      }
    } while (again)
    running = false
  }

  const changed = () => void run()
  shared.observe(changed)
  const heard = (e: { keysChanged: Set<Id> }) => provideAnalyses(readAnalyses(host.doc, e.keysChanged))
  analyses.observe(heard)
  provideAnalyses(readAnalyses(host.doc))
  return {
    check: changed,
    stop() { stop.abort(); clearTimeout(later); shared.unobserve(changed); analyses.unobserve(heard); useCollab.setState({ transfers: {} }) },
  }
}
