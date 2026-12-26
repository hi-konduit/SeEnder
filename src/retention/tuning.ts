/**
 * Every number the grader uses, in one place.
 *
 * THESE ARE PACING RULES OF THUMB, NOT MEASURED AUDIENCE DATA. Nobody's viewers were counted to get them. Unless a
 * comment names a source, the value is an editor's rule of thumb, adjusted by trying it on a few finished films.
 */
export type Kind = 'vertical short' | 'short video' | 'video' | 'long film'

export interface Profile {
  /** Seconds a still picture can stay with nothing new before it starts to drag. Movement stretches it. */
  patience: number
  /** Silence this long is dead air; anything shorter is a breath. */
  deadAir: number
  /** How much a weak or strong start moves the whole film. */
  hookWeight: number
}

// Modern Hollywood films average only a few seconds a shot (Cutting, DeLong & Nothelfer, "Attention and the evolution
// of Hollywood film", Psychological Science, 2010). That is about films, not viewers leaving; the patience values
// below are our own rules of thumb, looser the longer the viewer has sat down to watch.
export const PROFILES: Record<Kind, Profile> = {
  'vertical short': { patience: 3, deadAir: 0.8, hookWeight: 1 },
  'short video': { patience: 4.5, deadAir: 1.2, hookWeight: 0.8 },
  'video': { patience: 7, deadAir: 2, hookWeight: 0.6 },
  'long film': { patience: 11, deadAir: 3.5, hookWeight: 0.35 },
}

export const T = {
  // What kind of film. YouTube counts a tall video of up to 3 minutes as a Short (its upload rules since Oct 2024).
  tallAspect: 0.9, tallShortSeconds: 180, wideShortSeconds: 90, longFilmSeconds: 1200,

  step: 0.2, // seconds between samples: the analyses have 5 a second
  evalLimit: 9.9, // the eval never reads higher or lower than this
  hookSeconds: 3, // the start that counts as the hook

  // Cuts and new things on screen: score at 0 s since the last one, at `patience`, and the loss per extra patience.
  freshScore: 1.5, patienceScore: 0.3, staleSlope: 2.5, staleFloor: -4,

  // Motion (0..1 mean change between frames). `lively` is clearly moving footage, `still` a frozen picture.
  motionLively: 0.03, motionStill: 0.004, motionGain: 1.2, motionStillLoss: -0.8,
  // A sudden change: this big, `cutRise` times the sample before and `cutFall` times the one after, is a cut.
  motionCut: 0.04, cutRise: 3, cutFall: 1.5,

  // A keyframed zoom or pan, as motion: growing by a sixth over 3 s reads about 0.02, over 1 s it counts as lively.
  keyMotion: 1.8,

  // Sound, dBFS.
  silenceDb: -48, soundScore: 0.7, deadAirScore: -3.5,
  dynamicsDb: 7, dynamicsSeconds: 3, dynamicsScore: 0.4, // the loudness rising and falling keeps ears awake
  jumpDb: 12, jumpFloorDb: -42, jumpScore: -1.5, // a sudden level change at a cut
  tooLoudDb: -14, // a voice or effect below this mean level is never called too loud

  textScore: 0.5,
  // Black means black: a white quote on a black card measures about 0.02, a dark app window about 0.03.
  blackLevel: 0.012, blackSeconds: 0.4, blackScore: -3.5,
  sameLengthShots: 6, sameLengthSlack: 0.2, sameLengthScore: -0.6, // cuts like a metronome

  // The start counts for more: people who leave early never see the rest. weight = 1 + boost * e^(-t / tau).
  earlyBoost: 1.5, earlyShare: 0.15, earlyMinSeconds: 3,
  /** Start of the film by how many of movement, sound, text and a cut it has (0..4). */
  hookByCount: [-4, -1.6, 0.2, 1, 1.5],
  // One long stretch of silence with a still picture loses people for good: a penalty on the whole film.
  deadSlope: 1.6, deadAllow: 0.6, deadFloor: -5,

  // The ending.
  endSeconds: 3, deadTailSeconds: 1, deadTailPerSecond: -0.5, deadTailFloor: -2.5, liveEndScore: 0.3, loopScore: 0.7,
  loopSeconds: 2, // the last shot starts this close to the first one in the source

  // Grades, in pawns.
  blunderAt: -3, slowAt: -0.2, slowDelta: -0.4, goodAt: 2.2, brilliantAt: 3.2,
  brilliantStrengths: 3, brilliantSeconds: 1, brilliantShare: 0.1,

  // The bar: lichess's win-chance curve, 1 / (1 + e^(-0.368208 * pawns)) (lichess.org/page/accuracy).
  barSlope: 0.368208,
} as const
