/** Screen state that is not part of the project: saving, dialogs, browser filters and marks. */
import { useSyncExternalStore } from 'react'
import { create } from 'zustand'
import type { Id, Project } from '../core/types'
import type { KindFilter, Marks } from './logic'

export type Dialog = 'movie' | 'xml-export' | 'xml-import' | 'backup' | 'unused' | 'shortcuts' | null

interface UiState {
  /** The project exactly as the platform last stored it. Equal to the open project when everything is saved. */
  saved: Project | null
  /** Why the last save failed. Null after a save that worked. */
  saveError: string | null
  /** A message for the user, shown until they close it. */
  notice: string | null
  /** A short word at the bottom of the timeline that goes away by itself. */
  hint: string
  projects: { id: Id; name: string; saved: number }[]
  dialog: Dialog
  /** Files are being dragged over the window. */
  dropping: boolean
  browserTab: 'media' | 'titles'
  query: string
  kind: KindFilter
  selectedAsset: Id | null
  /** A browser tile was the last thing clicked: Space and Delete act on it, not on the timeline. */
  browserFocus: boolean
  /** The source playing in its tile. `canvas` shows its picture, `at` is how far through the file it is, 0 to 1. */
  preview: { assetId: Id; canvas: HTMLCanvasElement; at: number } | null
  /** The thumbnail under the pointer: which asset, and the time in its source. */
  skim: { assetId: Id; seconds: number } | null
  marks: Record<Id, Marks>
  /** Narrow screens only: which panel is open over the window. */
  drawer: 'browser' | 'inspector' | null
  /** Wide screens only: the inspector is put away. Remembered on this computer. */
  inspectorHidden: boolean
}

const HIDDEN_KEY = 'seender.inspectorHidden'
/** Storage can be switched off in a browser; the panel then opens again next time. */
const wasHidden = () => { try { return localStorage.getItem(HIDDEN_KEY) === '1' } catch { return false } }

export const useUi = create<UiState>(() => ({
  saved: null, saveError: null, notice: null, hint: '', projects: [], dialog: null, dropping: false,
  browserTab: 'media', query: '', kind: 'all', selectedAsset: null, browserFocus: false, preview: null, skim: null, marks: {}, drawer: null, inspectorHidden: wasHidden(),
}))

export function hideInspector(inspectorHidden: boolean) {
  useUi.setState({ inspectorHidden })
  try { localStorage.setItem(HIDDEN_KEY, inspectorHidden ? '1' : '0') } catch { /* Only this visit, then. */ }
}

const narrow = matchMedia('(max-width: 999px)')
/** Whether the side panels are drawers over the window. The same width as in the css. */
export const isNarrow = () => narrow.matches
export const useNarrow = () => useSyncExternalStore(on => {
  narrow.addEventListener('change', on)
  return () => narrow.removeEventListener('change', on)
}, isNarrow)
