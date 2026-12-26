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
