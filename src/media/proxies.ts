/** Light copies: which video has one, and making the missing ones in the background, one at a time. */
import { create } from 'zustand'
import { usedAssets } from '../core/craft'
import { useEditor } from '../core/store'
import type { Asset, Id } from '../core/types'
import { platform } from '../platform'
import { gateOpen, hold } from './gate'
import { forget, useLight } from './source'

const AUTO = 'seender.lightCopies.make'
const VIEW = 'seender.lightCopies.view'
const SETTLE_MS = 4000

/** 'none': the file needs no copy. 'off': it has none and making them is switched off. */
export interface LightCopy { state: 'waiting' | 'making' | 'ready' | 'none' | 'off' | 'failed'; progress: number; error?: string }

interface State {
  /** Make light copies by themselves. */
  auto: boolean
  /** The viewer and the thumbnails show the light copy where there is one. */
  light: boolean
  items: Record<Id, LightCopy>
  /** Goes up when the viewer has to open its files again. */
  version: number
  /** Goes up with every new copy. The backup watches it. */
  made: number
}

const kept = (key: string) => globalThis.localStorage?.getItem(key)

export const useProxies = create<State>(() => ({ auto: kept(AUTO) !== 'no', light: kept(VIEW) !== 'original', items: {}, version: 0, made: 0 }))

export function setLight(light: boolean) {
  localStorage.setItem(VIEW, light ? 'light' : 'original')
  useLight(light)
  useProxies.setState(s => ({ light, version: s.version + 1 }))
}

export function setAuto(auto: boolean) {
  localStorage.setItem(AUTO, auto ? 'yes' : 'no')
  useProxies.setState(s => ({
    auto,
    items: Object.fromEntries(Object.entries(s.items).map(([id, item]) =>
      [id, auto && (item.state === 'off' || item.state === 'failed') ? { state: 'waiting', progress: 0 } : item])),
  }))
  if (!auto && running && !wanted.has(running.id)) running.abort.abort()
  void work()
}

/** Asked for by a shared room: made even when copies are not made by themselves. */
const wanted = new Set<Id>()

/** Resolves when there is a light copy of this video, or when there will be none. */
export function settled(id: Id, signal: AbortSignal): Promise<void> {
  wanted.add(id)
  const item = useProxies.getState().items[id]
  if (item?.state === 'off' || item?.state === 'failed') set(id, { state: 'waiting' })
  void work()
  return new Promise((ok, fail) => {
    let off = () => {}
    const stop = () => { off(); wanted.delete(id); fail(signal.reason) }
    const look = () => {
      const state = useProxies.getState().items[id]?.state
      if (state === 'waiting' || state === 'making') return
      off(); signal.removeEventListener('abort', stop); wanted.delete(id); ok()
    }
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    off = useProxies.subscribe(look)
    look()
  })
}

let running: { id: Id; abort: AbortController } | null = null
let working = false

function set(id: Id, item: Omit<LightCopy, 'progress'> & { progress?: number }) {
  useProxies.setState(s => (s.items[id] ? { items: { ...s.items, [id]: { progress: 0, ...item } } } : s))
}

/** Follow the media of the open project. */
function sync() {
  const videos = Object.values(useEditor.getState().project.assets).filter(a => a.kind === 'video')
  const before = useProxies.getState().items
  const items = Object.fromEntries(videos.map(a => [a.id, before[a.id] ?? { state: 'waiting' as const, progress: 0 }]))
  if (running && !items[running.id]) running.abort.abort()
  useProxies.setState({ items })
  void work()
}

/** A copy is there: readers are opened again, so it is used at once. */
export function ready(id: Id) {
  forget(id)
  const used = usedAssets(useEditor.getState().project).has(id)
  useProxies.setState(s => ({ version: used && s.light ? s.version + 1 : s.version }))
  set(id, { state: 'ready' })
}

/** Open an asset's files again, for example after its original has arrived. */
export function reopen(id: Id) {
  forget(id)
  useProxies.setState(s => ({ version: s.version + 1 }))
}

async function one(asset: Asset) {
  const abort = new AbortController()
  running = { id: asset.id, abort }
  try {
    if (await platform.openProxy(asset)) return ready(asset.id)
    if (!useProxies.getState().auto && !wanted.has(asset.id)) return set(asset.id, { state: 'off' })
    set(asset.id, { state: 'waiting' })
    // Let the tiles and the timeline draw their pictures first: making a copy takes most of the computer.
    await new Promise(r => setTimeout(r, SETTLE_MS))
    await gateOpen(abort.signal)
    set(asset.id, { state: 'making' })
    const made = await platform.makeProxy(asset, progress => set(asset.id, { state: 'making', progress }), abort.signal)
    if (abort.signal.aborted) return set(asset.id, { state: 'off' })
    if (!made) return set(asset.id, { state: 'none' })
    ready(asset.id)
    useProxies.setState(s => ({ made: s.made + 1 }))
  } catch (e) {
    if (abort.signal.aborted) set(asset.id, { state: 'off' })
    else set(asset.id, { state: 'failed', error: e instanceof Error ? e.message : String(e) })
  } finally {
    running = null
  }
}

async function work() {
  if (working) return
  working = true
  try {
    for (;;) {
      await gateOpen()
      const { items } = useProxies.getState()
      const asset = Object.values(useEditor.getState().project.assets).find(a => items[a.id]?.state === 'waiting')
      if (!asset) break
      await one(asset)
    }
  } finally {
    working = false
  }
}

let started = false
export function startProxies() {
  if (started) return
  started = true
  useLight(useProxies.getState().light)
  useEditor.subscribe((s, prev) => {
    if (s.rate !== prev.rate) hold('play', s.rate !== 0)
    if (s.project.assets !== prev.project.assets) sync()
  })
  sync()
}
