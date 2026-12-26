/** Colour: one pure function decides every colour, baked into a 3D LUT that the viewer and both exports share. */
import type { ColorGrade } from './types'

export const NEUTRAL: ColorGrade = { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, lookAmount: 1 }

/** Built-in looks, in the order the inspector shows them. */
export const LOOKS: { id: string; name: string }[] = []
