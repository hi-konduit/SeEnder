import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Asset } from '../src/core/types'

const getThumbnail = vi.fn()
vi.mock('../src/media', () => ({ getThumbnail, getPeaks: vi.fn() }))
const { thumbnailFor } = await import('../src/timeline/media')

const asset = (id: string) => ({ id } as Asset)
beforeEach(() => { vi.useFakeTimers(); getThumbnail.mockReset() })
afterEach(() => { vi.useRealTimers() })

test('a filmstrip picture that fails to load is tried again and then painted', async () => {
  const picture = {} as ImageBitmap, ready = vi.fn()
  getThumbnail.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('file is being replaced')).mockResolvedValue(picture)
  // Painted once only: nothing else on the screen asks again.
  expect(thumbnailFor(asset('a'), 1, 40, ready)).toBeNull()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(getThumbnail).toHaveBeenCalledTimes(3)
  expect(ready).toHaveBeenCalledTimes(1)
  expect(thumbnailFor(asset('a'), 1, 40, ready)).toBe(picture)
})

test('a file that cannot be read is not asked for without end', async () => {
  const ready = vi.fn()
  getThumbnail.mockResolvedValue(null)
  for (let i = 0; i < 20; i++) thumbnailFor(asset('b'), 1, 40, ready)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(getThumbnail).toHaveBeenCalledTimes(6)
  expect(ready).not.toHaveBeenCalled()
})
