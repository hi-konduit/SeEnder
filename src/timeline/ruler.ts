import { fpsOf, timecode } from '../core/time'
import type { Marker, Rational } from '../core/types'
import { PAD, tickStep } from './math'

export function drawRuler(canvas: HTMLCanvasElement, width: number, height: number, scroll: number, ppf: number, fps: Rational, markers: Marker[]) {
  const dpr = window.devicePixelRatio || 1
  const W = Math.round(width * dpr), H = Math.round(height * dpr)
  const g = canvas.getContext('2d')!
  // A new size makes a whole new canvas, which is far slower than wiping this one.
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H }
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.clearRect(0, 0, width, height)
  g.font = "11px 'Google Sans Flex', system-ui, sans-serif"
  g.textBaseline = 'top'
  const { major, minor } = tickStep(ppf, Math.round(fpsOf(fps)))
  const first = Math.max(0, Math.floor((scroll - PAD) / ppf / major) * major)
  for (let f = first; PAD + f * ppf - scroll < width; f += minor) {
    const x = Math.round(PAD + f * ppf - scroll) + 0.5
    const big = f % major === 0
    g.fillStyle = big ? '#5f6368' : '#3c4043'
    g.fillRect(x - 0.5, big ? 6 : height - 5, 1, height)
    if (big) { g.fillStyle = '#c4c7c5'; g.fillText(timecode(f, fps), x + 4, 4) }
  }
  g.fillStyle = '#a8c7fa'
  for (const m of markers) {
    const x = PAD + m.frame * ppf - scroll
    if (x < -6 || x > width + 6) continue
    g.beginPath()
    g.moveTo(x - 5, height - 11); g.lineTo(x + 5, height - 11); g.lineTo(x + 5, height - 5); g.lineTo(x, height); g.lineTo(x - 5, height - 5)
    g.fill()
  }
}
