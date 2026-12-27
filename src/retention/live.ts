/** One report for the whole app: files are measured once, in the background, and it is worked out again after edits. */
import { useSyncExternalStore } from 'react'
import type { AssetAnalysis, RetentionReport } from '../core/contracts'
import { everyClip } from '../core/craft'
import { useEditor } from '../core/store'
import type { Asset, Id } from '../core/types'
import { analyzeAsset } from '../media'
import { gradeProject } from './grade'

const WAIT_MS = 150

export interface LiveState {
  report: RetentionReport
  /** Files still being measured, and files that could not be. */
  measuring: number
  failed: number
}

const analyses: Record<Id, AssetAnalysis> = {}
const asked = new Set<Id>()
/** What could not be measured, as it was then: it is tried again when its file has arrived or was found again. */
const failed = new Map<Id, Asset>()
const listeners = new Set<() => void>()
let state: LiveState | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let queue: Promise<unknown> = Promise.resolve()
let stop: (() => void) | undefined

function usedAssets(): Asset[] {
  const { project } = useEditor.getState()
  const ids = new Set(everyClip(project).flatMap(c => (c.enabled && c.assetId ? [c.assetId] : [])))
  return [...ids].flatMap(id => project.assets[id] ?? [])
}

/** One file at a time, so measuring never fights playback for more than one decoder. */
function measure(assets: Asset[]) {
  for (const asset of assets) {
    if (failed.has(asset.id) && failed.get(asset.id) !== asset) { failed.delete(asset.id); asked.delete(asset.id) }
    if (asked.has(asset.id) || analyses[asset.id]) continue
    asked.add(asset.id)
    queue = queue.then(async () => {
      try {
        if (analyses[asset.id]) return
        const got = await analyzeAsset(asset)
        // Handed in while this was measured: that one counts.
        analyses[asset.id] ??= got
      } catch (e) {
        failed.set(asset.id, asset)
        console.warn(`Could not measure ${asset.name}`, e)
      }
      later()
    })
  }
}

function compute(): LiveState {
  const used = usedAssets()
  measure(used)
  return {
    report: gradeProject(useEditor.getState().project, analyses),
    measuring: used.filter(a => !analyses[a.id] && !failed.has(a.id)).length,
    failed: used.filter(a => failed.has(a.id)).length,
  }
}

function refresh() {
  timer = undefined
  state = compute()
  listeners.forEach(f => f())
}

// Not reset by further edits, so a long drag still updates a few times a second.
const later = () => { timer ??= setTimeout(refresh, WAIT_MS) }

function subscribe(listener: () => void) {
  if (!listeners.size) {
    stop = useEditor.subscribe((s, old) => { if (s.project !== old.project) later() })
    later()
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    stop?.()
    clearTimeout(timer)
    timer = undefined
  }
}

/** What has been measured so far, for the written review. */
export const measured = (): Readonly<Record<Id, AssetAnalysis>> => analyses

const snapshot = () => (state ??= compute())

export const useLive = (): LiveState => useSyncExternalStore(subscribe, snapshot)
export const useRetention = (): RetentionReport => useLive().report

/** Hand in measurements instead of decoding files: those of a room, and the browser checks in development. */
export function provideAnalyses(list: AssetAnalysis[]) {
  for (const a of list) { analyses[a.assetId] = a; failed.delete(a.assetId) }
  later()
}
if (import.meta.env.DEV && typeof window !== 'undefined') Object.assign(window, { provideAnalyses })
