/** One frame of the film as a picture file, in the project's full size. */
import type { Project } from '../core/types'
import { Compositor } from './compositor'
import { fromOriginals } from './source'

export async function stillImage(p: Project, frame: number): Promise<Blob> {
  const { width, height } = p.settings
  const canvas = new OffscreenCanvas(width, height)
  const compositor = new Compositor()
  try {
    const film = fromOriginals(p)
    compositor.draw(canvas.getContext('2d', { alpha: false })!, await compositor.prepare(film, frame))
    return await canvas.convertToBlob({ type: 'image/png' })
  } finally {
    compositor.dispose()
  }
}
