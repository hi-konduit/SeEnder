/** What the clip controls remember that is not part of the project. */
import { create } from 'zustand'
import { DUCK_DB } from '../core/duck'
import type { Id } from '../core/types'

/** `speed`: the speed menu. `key`: a keyframe's menu. */
export interface Menu { kind: 'clip' | 'speed' | 'key'; x: number; y: number }
/** The keyframe last clicked on the timeline: Delete takes it. `at` is Key.at. */
export interface KeyPick { id: Id; at: number; volume: boolean }

export const useControls = create<{ menu: Menu | null; key: KeyPick | null; duckDb: number }>(() => ({ menu: null, key: null, duckDb: DUCK_DB }))
