import { describe, expect, it } from 'vitest'
import { isEmpty, originalBytes, originalsOf, statusText, type Settings } from '../src/backup/logic'
import { createProject } from '../src/core/ops'
import type { Asset, Project } from '../src/core/types'
import { hold, gateOpen, watchGate } from '../src/media/gate'
import { keptIds } from '../src/platform/unused-media'

const asset = (id: string, patch: Partial<Asset> = {}): Asset =>
  ({ id, name: `${id}.mp4`, kind: 'video', size: 100, seconds: 1, hasVideo: true, hasAudio: false, path: `/home/me/${id}.mp4`, ...patch })
const project = (...assets: Asset[]): Project => ({ ...createProject('p'), assets: Object.fromEntries(assets.map(a => [a.id, a])) })
const on: Settings = { enabled: true, confirmed: true, remote: 'gdrive:SeEnder', originals: false, gameUrl: '' }

describe('backup words', () => {
  it('says off, and that nothing goes up before the click', () => {
    expect(statusText({ kind: 'current' }, { ...on, enabled: false })).toBe('Backup is off.')
    expect(statusText({ kind: 'current' }, { ...on, confirmed: false })).toBe('Nothing is uploaded until you say so.')
  })
  it('counts the files, gives the speed and says why it is slow', () => {
    const step = { done: 2, total: 14, bytesPerSecond: 1_400_000, slow: 'game' as const }
    expect(statusText({ kind: 'uploading', step }, on)).toBe('Uploading 3 of 14 at 1.4 MB/s. Slow upload: a game is running.')
    expect(statusText({ kind: 'uploading', step: { ...step, slow: 'unknown' } }, on)).toContain('could not check for a game')
    expect(statusText({ kind: 'uploading', step: { ...step, bytesPerSecond: 0, slow: '' } }, on)).toBe('Uploading 3 of 14.')
  })
  it('gives the reason of a failure', () => {
    expect(statusText({ kind: 'failed', reason: 'the folder is full' }, on)).toBe('Backup failed: the folder is full')
  })
})

describe('what is backed up', () => {
  it('skips an untouched new project', () => {
    expect(isEmpty(createProject('p'))).toBe(true)
    expect(isEmpty(project(asset('a')))).toBe(false)
  })
  it('sends originals by their file name, and counts a shared file once', () => {
    expect(originalsOf(project(asset('a'), asset('b', { path: undefined })))).toEqual([{ assetId: 'a', name: 'a.mp4', path: '/home/me/a.mp4' }])
    expect(originalBytes([project(asset('a')), project(asset('a'), asset('b'))])).toBe(200)
  })
})

describe('which copies must stay', () => {
  it('keeps every asset, and the copy another one reads by its path', () => {
    const kept = keptIds([project(asset('a', { path: '/data/seender/media/old/clip.mp4' }))])
    expect([...kept].sort()).toEqual(['a', 'old'])
  })
})

describe('the gate for background work', () => {
  it('holds while anything plays or exports', async () => {
    const seen: boolean[] = []
    const off = watchGate(held => seen.push(held))
    hold('play', true)
    hold('export', true)
    let open = false
    const waiting = gateOpen().then(() => { open = true })
    hold('play', false)
    await Promise.resolve()
    expect(open).toBe(false)
    hold('export', false)
    await waiting
    off()
    expect(seen).toEqual([false, true, false])
  })
  it('stops waiting when the work is cancelled', async () => {
    hold('play', true)
    const stop = new AbortController()
    const waiting = gateOpen(stop.signal)
    stop.abort(new Error('gone'))
    await expect(waiting).rejects.toThrow('gone')
    hold('play', false)
  })
})
