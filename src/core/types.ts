/**
 * The project model. Every module shares it.
 *
 * All timeline times are whole frames of the project's frame rate, so cuts are always frame-exact.
 * The timeline is magnetic by construction: a storyline clip has no position of its own, it starts where the one
 * before it ends. A connected clip hangs on a storyline item and moves with it.
 */
export type Id = string
export interface Rational { num: number; den: number }

export interface ProjectSettings { width: number; height: number; fps: Rational; sampleRate: number }

export type AssetKind = 'video' | 'audio' | 'image'
export interface Asset {
  id: Id
  kind: AssetKind
  /** File name with extension. */
  name: string
  /** Real length of the file in seconds; 0 for an image. */
  seconds: number
  width?: number
  height?: number
  fps?: Rational
  hasVideo: boolean
  hasAudio: boolean
  audioChannels?: number
  audioRate?: number
  size: number
  /** Absolute path: desktop app only. The web app keeps the bytes in the browser's private file system by asset id. */
  path?: string
}

export interface TitleStyle {
  text: string
  font: string
  /** Pixels in the project's frame. */
  size: number
  bold: boolean
  /** #rrggbb */
  color: string
  align: 'left' | 'center' | 'right'
  /** A soft shadow, so that light words can be read on a light picture. */
  shadow?: boolean
}

/** x and y are fractions of the frame's height away from the centre, y down. Rotation is in degrees, clockwise. */
export interface Transform { x: number; y: number; scale: number; rotation: number }

/** What can change over time inside a clip. */
export type KeyProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'volumeDb'
export type Ease = 'linear' | 'smooth' | 'hold'
/** `at` is counted like Clip.start (see there), so trimming and cutting a clip never moves its keyframes. `ease` is the way to the next one. */
export interface Key { at: number; value: number; ease: Ease }

/**
 * Speed. Straight lines from the clip's own time (frames, counted like Clip.start) to frames of the file, first point at 0.
 * `at` always grows; `source` may fall (reverse) or stand still (hold). The same idea as Final Cut's timeMap.
 */
export interface Retime { points: { at: number; source: number }[]; keepPitch: boolean }

/** Neutral is 0 everywhere, lookAmount 1. The maths is in color.ts. */
export interface ColorGrade {
  /** Stops, -3..3. */
  exposure: number
  /** -1..1 each. Temperature: + is warmer. Tint: + is more magenta. */
  contrast: number
  saturation: number
  temperature: number
  tint: number
  /** Name of a built-in look in color.ts. */
  look?: string
  /** A .cube file in Project.luts. Used instead of `look`. */
  lut?: Id
  /** How much of the look or LUT, 0..1. */
  lookAmount: number
}
/** A 3D LUT from a .cube file: size³ colours, red fastest, r g b as 16-bit little-endian numbers in base64. */
export interface Lut { id: Id; name: string; size: number; data: string }

export type EqPreset = 'voice' | 'bass' | 'bright' | 'warm' | 'phone' | 'less-rumble'

export interface Clip {
  id: Id
  kind: 'media' | 'title' | 'gap' | 'compound'
  name: string
  /** Only for kind 'media'. */
  assetId?: Id
  /** Only for kind 'compound': the clips inside are in Project.compounds. */
  compoundId?: Id
  /**
   * First used frame of the source, counted in project frames. 0 for images, titles and gaps.
   * With `retime` it counts frames of the retimed source; retime.ts turns those into frames of the file.
   */
  start: number
  /** Length on the timeline in project frames, at least 1. */
  duration: number
  enabled: boolean
  /** 'all' uses picture and sound, 'video' mutes the sound, 'audio' hides the picture. */
  use: 'all' | 'video' | 'audio'
  volumeDb: number
  fadeIn: number
  fadeOut: number
  opacity: number
  transform: Transform
  title?: TitleStyle
  /** A property with keyframes ignores its plain value. Sorted by `at`, never an empty list. Read with valueAt(). */
  keys?: Partial<Record<KeyProp, Key[]>>
  /** Only for kind 'media' with a video or sound file. */
  retime?: Retime
  color?: ColorGrade
  eq?: EqPreset
}

export interface ConnectedClip extends Clip {
  /** Above the storyline: 1, 2, ... Below it (sound): -1, -2, ... Never 0. */
  lane: number
  /** Frames from the first frame of the storyline item it hangs on. */
  offset: number
}

export interface StoryItem extends Clip {
  connected: ConnectedClip[]
  /** A cross dissolve centred on the cut to the next item. Needs unused source on both sides. */
  transition?: { kind: 'cross-dissolve'; duration: number }
}

export interface Marker { id: Id; frame: number; name: string }

/** Clips grouped into one. Its clips work exactly like the main storyline, in the project's size and rate. */
export interface Compound { id: Id; name: string; storyline: StoryItem[] }

export interface Project {
  version: 1
  id: Id
  name: string
  settings: ProjectSettings
  assets: Record<Id, Asset>
  storyline: StoryItem[]
  markers: Marker[]
  compounds?: Record<Id, Compound>
  luts?: Record<Id, Lut>
}

/** A clip with its place on the timeline worked out. lane 0 is the storyline. */
export interface PlacedClip { clip: Clip; at: number; lane: number; hostId?: Id }
