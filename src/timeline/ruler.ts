import { fpsOf, timecode } from '../core/time'
import type { Marker, Rational } from '../core/types'
import { PAD, tickStep } from './math'

export function drawRuler(canvas: HTMLCanvasElement, width: number, height: number, scroll: number, ppf: number, fps: Rational, markers: Marker[]) {
  const dpr = window.devicePixelRatio || 1
  const W = Math.round(width * dpr), H = Math.round(height * dpr)
  const g = canvas.getContext('2d')!
  // A new size makes a whole new canvas, which is far slower than wiping this one.
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H }
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.clearRect(0, 0, W, H)
  g.textBaseline = 'top'
  const { major, minor } = tickStep(ppf, Math.round(fpsOf(fps)))
  const first = Math.max(0, Math.floor((scroll - PAD) / ppf / major) * major)
  // Ticks and letters stand on whole pixels of the screen, whatever its scale, or they turn grey and soft.
  const line = Math.max(1, Math.round(dpr))
  g.font = `${11 * dpr}px 'Google Sans Flex', system-ui, sans-serif`
  for (let f = first; PAD + f * ppf - scroll < width; f += minor) {
    const x = Math.round((PAD + f * ppf - scroll) * dpr)
    const big = f % major === 0
    const top = Math.round((big ? 6 : height - 5) * dpr)
    g.fillStyle = big ? '#5f6368' : '#3c4043'
    g.fillRect(x, top, line, H - top)
    if (big) { g.fillStyle = '#c4c7c5'; g.fillText(timecode(f, fps), x + Math.round(4.5 * dpr), Math.round(4 * dpr)) }
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.fillStyle = '#a8c7fa'
  for (const m of markers) {
    const x = PAD + m.frame * ppf - scroll
    if (x < -6 || x > width + 6) continue
    g.beginPath()
    g.moveTo(x - 5, height - 11); g.lineTo(x + 5, height - 11); g.lineTo(x + 5, height - 5); g.lineTo(x, height); g.lineTo(x - 5, height - 5)
    g.fill()
  }
}
