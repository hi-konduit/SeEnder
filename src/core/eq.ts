/** Sound presets. */
import type { EqPreset } from './types'

export const EQ_PRESETS: { id: EqPreset; name: string; hint: string }[] = [
  { id: 'voice', name: 'Clear voice', hint: 'Less rumble, more of what makes words clear' },
  { id: 'less-rumble', name: 'Less rumble', hint: 'Takes out wind and traffic hum' },
  { id: 'bass', name: 'More bass', hint: 'Deeper music and hits' },
  { id: 'bright', name: 'Brighter', hint: 'More air and sparkle' },
  { id: 'warm', name: 'Warmer', hint: 'Softer highs, fuller lows' },
  { id: 'phone', name: 'Phone', hint: 'Like a voice through a telephone' },
]

interface Band { type: 'highpass' | 'lowpass' | 'lowshelf' | 'highshelf' | 'peaking'; hz: number; q?: number; db?: number }

/** What each preset is made of. The browser and FFmpeg both get their numbers from here. */
export const EQ_BANDS: Record<EqPreset, Band[]> = {
  voice: [{ type: 'highpass', hz: 80 }, { type: 'peaking', hz: 250, q: 1, db: -3 }, { type: 'peaking', hz: 3000, q: 0.9, db: 4 }, { type: 'highshelf', hz: 8000, db: 2 }],
  'less-rumble': [{ type: 'highpass', hz: 100, q: 0.541 }, { type: 'highpass', hz: 100, q: 1.307 }],
  bass: [{ type: 'lowshelf', hz: 120, db: 6 }],
  bright: [{ type: 'highshelf', hz: 6000, db: 5 }],
  warm: [{ type: 'lowshelf', hz: 200, db: 3 }, { type: 'highshelf', hz: 4000, db: -4 }],
  phone: [{ type: 'highpass', hz: 300, q: 0.541 }, { type: 'highpass', hz: 300, q: 1.307 }, { type: 'lowpass', hz: 3400, q: 0.541 }, { type: 'lowpass', hz: 3400, q: 1.307 }],
}

/** b0 b1 b2 a1 a2, with a0 = 1. */
export type Biquad = [number, number, number, number, number]

/** Robert Bristow-Johnson's Audio EQ Cookbook. */
function biquad({ type, hz, q = Math.SQRT1_2, db = 0 }: Band, rate: number): Biquad {
  const w = (2 * Math.PI * hz) / rate, cos = Math.cos(w), alpha = Math.sin(w) / (2 * q)
  const A = 10 ** (db / 40), root = 2 * Math.sqrt(A) * alpha
  const [b0, b1, b2, a0, a1, a2] = {
    lowpass: () => [(1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha],
    highpass: () => [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha],
    peaking: () => [1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A],
    lowshelf: () => [
      A * (A + 1 - (A - 1) * cos + root), 2 * A * (A - 1 - (A + 1) * cos), A * (A + 1 - (A - 1) * cos - root),
      A + 1 + (A - 1) * cos + root, -2 * (A - 1 + (A + 1) * cos), A + 1 + (A - 1) * cos - root,
    ],
    highshelf: () => [
      A * (A + 1 + (A - 1) * cos + root), -2 * A * (A - 1 + (A + 1) * cos), A * (A + 1 + (A - 1) * cos - root),
      A + 1 - (A - 1) * cos + root, 2 * (A - 1 - (A + 1) * cos), A + 1 - (A - 1) * cos - root,
    ],
  }[type]()
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0]
}

export const coefficients = (preset: EqPreset, rate: number): Biquad[] => EQ_BANDS[preset].map(b => biquad(b, rate))

/** Filters channels in place, a block at a time: what is left ringing carries over to the next block. */
export function filterBank(sections: Biquad[], channels = 2): (block: Float32Array[]) => void {
  const memory = Array.from({ length: channels }, () => new Float64Array(sections.length * 2))
  return block => block.forEach((data, c) => sections.forEach(([b0, b1, b2, a1, a2], s) => {
    let z1 = memory[c][s * 2], z2 = memory[c][s * 2 + 1]
    for (let i = 0; i < data.length; i++) {
      const x = data[i], y = b0 * x + z1
      z1 = b1 * x - a1 * y + z2
      z2 = b2 * x - a2 * y
      data[i] = y
    }
    memory[c][s * 2] = z1
    memory[c][s * 2 + 1] = z2
  }))
}
