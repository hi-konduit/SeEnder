import { fpsOf, timecode } from '../core/time'
import type { Marker, Rational } from '../core/types'
import { PAD, tickStep } from './math'

export function drawRuler(canvas: HTMLCanvasElement, width: number, height: number, scroll: number, ppf: number, fps: Rational, markers: Marker[]) {
  const dpr = window.devicePixelRatio || 1
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  const g = canvas.getContext('2d')!
  g.scale(dpr, dpr)
  g.font = '10px system-ui, sans-serif'
  g.textBaseline = 'top'
  const { major, minor } = tickStep(ppf, Math.round(fpsOf(fps)))
  const first = Math.max(0, Math.floor((scroll - PAD) / ppf / major) * major)
  for (let f = first; PAD + f * ppf - scroll < width; f += minor) {
    const x = Math.round(PAD + f * ppf - scroll) + 0.5
    const big = f % major === 0
    g.fillStyle = big ? '#6a6a6a' : '#454545'
    g.fillRect(x - 0.5, big ? 4 : height - 6, 1, height)
    if (big) { g.fillStyle = '#a8a8a8'; g.fillText(timecode(f, fps), x + 4, 4) }
  }
  g.fillStyle = '#4a8df6'
  for (const m of markers) {
    const x = PAD + m.frame * ppf - scroll
    if (x < -6 || x > width + 6) continue
    g.beginPath()
    g.moveTo(x - 5, height - 11); g.lineTo(x + 5, height - 11); g.lineTo(x + 5, height - 5); g.lineTo(x, height); g.lineTo(x - 5, height - 5)
    g.fill()
  }
}
