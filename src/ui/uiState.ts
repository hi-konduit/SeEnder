/** Screen state that is not part of the project: saving, dialogs, browser filters and marks. */
import { create } from 'zustand'
import type { Id, Project } from '../core/types'
import type { KindFilter, Marks } from './logic'

export type Dialog = 'movie' | 'xml-export' | 'xml-import' | 'backup' | 'unused' | null

interface UiState {
  /** The project exactly as the platform last stored it. Equal to the open project when everything is saved. */
  saved: Project | null
  /** Why the last save failed. Null after a save that worked. */
  saveError: string | null
  /** A message for the user, shown until they close it. */
  notice: string | null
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
}

export const useUi = create<UiState>(() => ({
  saved: null, saveError: null, notice: null, projects: [], dialog: null, dropping: false,
  browserTab: 'media', query: '', kind: 'all', selectedAsset: null, browserFocus: false, preview: null, skim: null, marks: {}, drawer: null,
}))
