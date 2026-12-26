/** Colour: one pure function decides every colour, baked into a 3D LUT that the viewer and both exports share. */
import type { ColorGrade, Id, Lut } from './types'

export const NEUTRAL: ColorGrade = { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, lookAmount: 1 }

/** Red, green and blue, 0..1. */
export type Rgb = [number, number, number]
/** size³ colours, red fastest, three numbers each. */
export interface Cube { size: number; data: Float32Array }
type Luts = Record<Id, Lut> | undefined

const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
const luma = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b
const saturate = (c: Rgb, by: number): Rgb => {
  const l = luma(c)
  return [l + (c[0] - l) * by, l + (c[1] - l) * by, l + (c[2] - l) * by]
}
const contrasted = (c: Rgb, by: number): Rgb => [0.5 + (c[0] - 0.5) * by, 0.5 + (c[1] - 0.5) * by, 0.5 + (c[2] - 0.5) * by]
const each = (c: Rgb, fn: (v: number, i: number) => number): Rgb => [fn(c[0], 0), fn(c[1], 1), fn(c[2], 2)]
/** An S curve that leaves black, white and the middle where they are. */
const punch = (c: Rgb, amount: number) => each(c, v => v + (v * v * (3 - 2 * v) - v) * amount)

const LOOK: Record<string, { name: string; make: (c: Rgb) => Rgb }> = {
  'teal-orange': {
    name: 'Teal and orange',
    // Warm things go orange, cool things and shadows go teal; black stays black.
    make: c => {
      const l = luma(c), warm = Math.max(-1, Math.min(1, (c[0] - c[2]) * 2.5))
      const dark = (1 - l) ** 2 * Math.min(1, l * 5)
      return punch([c[0] + 0.11 * warm - 0.1 * dark, c[1] + (warm < 0 ? -0.07 * warm : 0.01 * warm) + 0.04 * dark, c[2] - 0.11 * warm * (warm > 0 ? 1 : 0.2) + 0.1 * dark], 0.3)
    },
  },
  'warm-film': {
    name: 'Warm film',
    make: c => each(saturate(punch(c, 0.25), 0.9), (v, i) => [0.06 + v * 0.93, 0.045 + v * 0.9, 0.035 + v * 0.83][i]),
  },
  'cold-night': {
    name: 'Cold night',
    make: c => each(saturate(c, 0.6), (v, i) => (clamp(v) ** 1.25) * [0.72, 0.86, 1.08][i] + [0, 0.005, 0.03][i]),
  },
  'black-white': { name: 'Black and white', make: c => punch(saturate(c, 0), 0.35) },
  faded: { name: 'Faded', make: c => each(saturate(c, 0.7), v => 0.12 + v * 0.77) },
  vivid: { name: 'Vivid', make: c => punch(saturate(c, 1.35), 0.35) },
  'golden-hour': {
    name: 'Golden hour',
    make: c => {
      const l = luma(c)
      return each(saturate(c, 1.1), (v, i) => clamp(v) ** [0.85, 0.95, 1.12][i] + [0.06, 0.02, -0.05][i] * l * (2 - l))
    },
  },
  'horror-green': {
    name: 'Horror green',
    make: c => each(punch(saturate(c, 0.45), 0.6), (v, i) => clamp(v) ** [1.25, 1, 1.3][i] * [0.82, 1, 0.75][i] + [0, 0.025, 0.005][i]),
  },
}

/** Built-in looks, in the order the inspector shows them. */
export const LOOKS: { id: string; name: string }[] = Object.entries(LOOK).map(([id, { name }]) => ({ id, name }))

export const isNeutral = (c: ColorGrade | undefined): boolean =>
  !c || (!c.exposure && !c.contrast && !c.saturation && !c.temperature && !c.tint && (!(c.look || c.lut) || !(c.lookAmount > 0)))

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const toScreen = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)

/** The bytes of a loaded LUT as numbers 0..1. */
export function lutCube(lut: Lut): Cube {
  const bytes = atob(lut.data)
  const data = new Float32Array(lut.size ** 3 * 3)
  for (let i = 0; i < data.length; i++) data[i] = (bytes.charCodeAt(i * 2) | (bytes.charCodeAt(i * 2 + 1) << 8)) / 65535
  return { size: lut.size, data }
}

/** The colour of the cube at a point, mixed from the eight colours around it. */
export function sample({ size, data }: Cube, r: number, g: number, b: number): Rgb {
  const n = size - 1
  const x = clamp(r) * n, y = clamp(g) * n, z = clamp(b) * n
  const x0 = Math.min(n - 1, Math.floor(x)), y0 = Math.min(n - 1, Math.floor(y)), z0 = Math.min(n - 1, Math.floor(z))
  const fx = x - x0, fy = y - y0, fz = z - z0
  const at = (x0 + size * (y0 + size * z0)) * 3, dx = 3, dy = size * 3, dz = size * size * 3
  const out: Rgb = [0, 0, 0]
  for (let c = 0; c < 3; c++) {
    const i = at + c
    const low = (data[i] * (1 - fx) + data[i + dx] * fx) * (1 - fy) + (data[i + dy] * (1 - fx) + data[i + dy + dx] * fx) * fy
    const high = (data[i + dz] * (1 - fx) + data[i + dz + dx] * fx) * (1 - fy) + (data[i + dz + dy] * (1 - fx) + data[i + dz + dy + dx] * fx) * fy
    out[c] = low * (1 - fz) + high * fz
  }
  return out
}

function grader(color: ColorGrade, luts: Luts): (rgb: Rgb) => Rgb {
  if (isNeutral(color)) return rgb => rgb
  const { exposure, contrast, saturation, temperature, tint } = color
  // Light is added and warmed as light, not as screen numbers.
  const gain: Rgb = [2 ** (exposure + 0.35 * temperature), 2 ** (exposure - 0.3 * tint), 2 ** (exposure - 0.35 * temperature)]
  const light = !!(exposure || temperature || tint)
  const file = color.lut ? luts?.[color.lut] : undefined
  const table = file && lutCube(file)
  const look = table ? (c: Rgb) => sample(table, ...c) : !color.lut && color.look ? LOOK[color.look]?.make : undefined
  const amount = clamp(color.lookAmount)
  return rgb => {
    let c = light ? each(rgb, (v, i) => toScreen(toLinear(v) * gain[i])) : rgb
    if (contrast) c = contrasted(c, 2 ** contrast)
    if (saturation) c = saturate(c, 1 + saturation)
    c = each(c, clamp)
    if (look && amount) {
      const to = look(c)
      c = each(c, (v, i) => clamp(v + (to[i] - v) * amount))
    }
    return c
  }
}

/** Exposure, contrast, saturation, temperature, tint, then the look or LUT. Neutral gives back exactly what came in. */
export const grade = (color: ColorGrade, rgb: Rgb, luts?: Record<Id, Lut>): Rgb => grader(color, luts)(rgb)

export const BAKED = 33

export function bake(color: ColorGrade, luts?: Record<Id, Lut>): Cube {
  const fn = grader(color, luts)
  const size = BAKED, n = size - 1
  const data = new Float32Array(size ** 3 * 3)
  let i = 0
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    data.set(fn([r / n, g / n, b / n]), i)
    i += 3
  }
  return { size, data }
}

export function cubeText(color: ColorGrade, luts: Record<Id, Lut> | undefined, title: string): string {
  const { size, data } = bake(color, luts)
  const lines = [`TITLE "${title.replace(/["\r\n]/g, ' ')}"`, `LUT_3D_SIZE ${size}`]
  for (let i = 0; i < data.length; i += 3) lines.push(`${data[i].toFixed(6)} ${data[i + 1].toFixed(6)} ${data[i + 2].toFixed(6)}`)
  return lines.join('\n') + '\n'
}

/** Cameras and editors write these; FFmpeg and the viewer both read what comes out. */
export function parseCube(text: string, name: string): Lut {
  const bad = (why: string): never => { throw new Error(`Cannot use ${name}: ${why}`) }
  let size = 0
  let low: Rgb = [0, 0, 0], high: Rgb = [1, 1, 1]
  const values: number[] = []
  for (const [at, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.replace(/#.*/, '').trim()
    if (!line || /^TITLE\b/i.test(line)) continue
    const [word, ...rest] = line.split(/\s+/)
    const key = word.toUpperCase()
    const numbers = (/^[A-Z_]/i.test(word) ? rest : [word, ...rest]).map(Number)
    if (key === 'LUT_1D_SIZE') bad('it is a 1D LUT. SeEnder needs a 3D LUT.')
    else if (key === 'LUT_3D_SIZE') {
      size = numbers[0]
      if (!Number.isInteger(size) || size < 2 || size > 129) bad('its size must be a whole number from 2 to 129.')
    } else if (key === 'DOMAIN_MIN' || key === 'DOMAIN_MAX' || key === 'LUT_3D_INPUT_RANGE') {
      const range = key === 'LUT_3D_INPUT_RANGE'
      if (numbers.length !== (range ? 2 : 3) || !numbers.every(Number.isFinite)) bad(`line ${at + 1} (${key}) is not readable.`)
      if (range) { low = [numbers[0], numbers[0], numbers[0]]; high = [numbers[1], numbers[1], numbers[1]] }
      else if (key === 'DOMAIN_MIN') low = numbers as Rgb
      else high = numbers as Rgb
    } else if (!/^[A-Z_]/i.test(word) || /^(nan|inf)/i.test(word)) {
      if (numbers.length !== 3 || !numbers.every(Number.isFinite)) bad(`line ${at + 1} is not three numbers.`)
      values.push(...numbers)
    }
  }
  if (!size) bad('it has no LUT_3D_SIZE line, so it is not a 3D .cube file.')
  if (values.length !== size ** 3 * 3) bad(`it has ${Math.floor(values.length / 3)} colours, but size ${size} needs ${size ** 3}.`)
  if (high.some((v, i) => !(v > low[i]))) bad('DOMAIN_MAX must be above DOMAIN_MIN.')

  // The file's own input range is folded into the table, so that everything after works on 0..1.
  const table: Cube = { size, data: Float32Array.from(values) }
  const moved = low.some(v => v !== 0) || high.some(v => v !== 1)
  const n = size - 1
  const bytes = new Uint8Array(size ** 3 * 6)
  let i = 0
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    const c: Rgb = moved ? sample(table, ...each([r / n, g / n, b / n], (v, k) => (v - low[k]) / (high[k] - low[k])))
      : [values[i / 2], values[i / 2 + 1], values[i / 2 + 2]]
    for (const v of c) {
      const x = Math.round(clamp(v) * 65535)
      bytes[i++] = x & 255
      bytes[i++] = x >> 8
    }
  }
  let chars = ''
  for (let at = 0; at < bytes.length; at += 0x8000) chars += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return { id: crypto.randomUUID(), name: name.replace(/\.cube$/i, ''), size, data: btoa(chars) }
}

/** Grade RGBA pixels in place: what WebGL does, for where there is none. */
export function applyCube(pixels: Uint8ClampedArray, cube: Cube) {
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i + 3]) continue
    const [r, g, b] = sample(cube, pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255)
    pixels[i] = r * 255
    pixels[i + 1] = g * 255
    pixels[i + 2] = b * 255
  }
}
