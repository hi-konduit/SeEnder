/** Listening to some clips alone. Never part of the project: the export always has every sound. */
import { create } from 'zustand'
import { placeAll } from './ops'
import type { Id, Project } from './types'

export const useSolo = create<{ ids: Id[] }>(() => ({ ids: [] }))

/** The chosen clips that are still in the film. With none left everything is heard again, so another project starts without it. */
export function soloIn(p: Project, ids: Id[]): Id[] {
  if (!ids.length) return ids
  const there = new Set(placeAll(p).map(c => c.clip.id))
  return ids.filter(id => there.has(id))
}

/** `sounds` as the mix has them: a key is the clip's id, with ":" or "/" and more after it. */
export const onlySolo = <T extends { key: string }>(sounds: T[], ids: Id[]): T[] =>
  (ids.length ? sounds.filter(s => ids.some(id => s.key === id || s.key.startsWith(`${id}:`) || s.key.startsWith(`${id}/`))) : sounds)
