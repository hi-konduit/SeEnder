/** Number fields: typing, dragging and display maths. Plain functions, so the tests cover them. */

export function clampTo(v: number, min?: number, max?: number): number {
  return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v))
}

/** Round to `decimals` places. Adding 0 turns -0 into 0. */
export function roundTo(v: number, decimals = 0): number {
  const k = 10 ** decimals
  return Math.round(v * k) / k + 0
}

export function formatNumber(v: number, decimals = 0): string {
  return roundTo(v, decimals).toFixed(decimals)
}

/** "12", "-3.5", "1,5", "50%", "12 px" give a number. Anything else gives null. */
export function parseNumber(text: string): number | null {
  const m = /^\s*([+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+))\s*(?:[a-zA-Z%°]+)?\s*$/.exec(text)
  if (!m) return null
  const n = Number(m[1].replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

/** The value after dragging `dx` pixels from `start`. One pixel moves `step`. Kept inside min and max. */
export function dragValue(start: number, dx: number, step: number, min?: number, max?: number, decimals = 0): number {
  return clampTo(roundTo(start + dx * step, decimals), min, max)
}
