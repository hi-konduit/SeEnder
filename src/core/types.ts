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

export interface Clip {
  id: Id
  kind: 'media' | 'title' | 'gap'
  name: string
  /** Only for kind 'media'. */
  assetId?: Id
  /** First used frame of the source, counted in project frames. 0 for images, titles and gaps. */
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

export interface Project {
  version: 1
  id: Id
  name: string
  settings: ProjectSettings
  assets: Record<Id, Asset>
  storyline: StoryItem[]
  markers: Marker[]
}

/** A clip with its place on the timeline worked out. lane 0 is the storyline. */
export interface PlacedClip { clip: Clip; at: number; lane: number; hostId?: Id }
