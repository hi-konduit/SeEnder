/** The plain parts of backup: what is handed to the Linux side, and how its state is put in words. */
import type { Project } from '../core/types'

export interface Settings { enabled: boolean; confirmed: boolean; remote: string; originals: boolean; gameUrl: string; effectiveRemote?: string }
export interface Conflict { id: string; name: string; hash: string; modified: string }
export interface Step { done: number; total: number; bytesPerSecond: number; slow: '' | 'game' | 'unknown' }

export type Status =
  | { kind: 'idle' | 'checking' | 'current' | 'stopped' }
  | { kind: 'uploading'; step: Step }
  | { kind: 'waiting' | 'failed'; reason: string }
  | { kind: 'conflict' }

export function statusText(status: Status, settings: Settings | null): string {
  if (!settings?.enabled) return 'Backup is off.'
  if (!settings.confirmed) return 'Nothing is uploaded until you say so.'
  switch (status.kind) {
    case 'checking': return 'Looking for changes…'
    case 'current': return 'Up to date.'
    case 'stopped': return 'Stopped. It starts again after the next save.'
    case 'waiting': return `Waiting for internet. (${status.reason})`
    case 'failed': return `Backup failed: ${status.reason}`
    case 'conflict': return 'Conflict: another computer changed a project. Choose below.'
    case 'uploading': {
      const { done, total, bytesPerSecond, slow } = status.step
      const speed = bytesPerSecond ? ` at ${(bytesPerSecond / 1e6).toFixed(1)} MB/s` : ''
      const why = slow === 'game' ? ' Slow upload: a game is running.'
        : slow === 'unknown' ? ' Slow upload: could not check for a game, so it stays at 1.5 MB/s.' : ''
      return `Uploading ${Math.min(done + 1, total)} of ${total}${speed}.${why}`
    }
    default: return 'Not backed up yet.'
  }
}

/** Nothing in it: an untouched new project is not worth a folder in the backup. */
export const isEmpty = (p: Project) => !Object.keys(p.assets).length && !p.storyline.length

export interface Original { assetId: string; name: string; path: string }

export const originalsOf = (p: Project): Original[] => Object.values(p.assets).flatMap(a =>
  a.path ? [{ assetId: a.id, name: a.path.split('/').pop()!, path: a.path }] : [])

/** Bytes of all originals, each file once. */
export const originalBytes = (projects: Project[]) =>
  [...new Map(projects.flatMap(p => Object.values(p.assets)).map(a => [a.id, a.path ? a.size : 0])).values()].reduce((a, b) => a + b, 0)
