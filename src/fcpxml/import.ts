/**
 * FCPXML -> project. Reads 1.8 to 1.13 from our own files and from Final Cut's: the storyline, connected clips at any
 * depth, secondary storylines (nested <spine lane=...>), compound clips (ref-clip to a <media> with a sequence, nested too),
 * titles, volume, transform, opacity, fades, keyframes, speed (timeMap), markers, cross dissolves and SeEnder's own colour,
 * LUT and EQ metadata. What is not carried over becomes a sentence in notes. An unknown element is skipped, never an error.
 *
 * The XML reader is ours (no DOMParser), so the same code runs in Node tests and in the browser.
 */
import type { Asset, AssetKind, Clip, ColorGrade, Compound, EqPreset, Id, Key, KeyProp, Lut, Marker, Project, Rational, Retime, StoryItem, TitleStyle, Transform } from '../core/types'
import { shiftKeys } from '../core/animate'
import { DEFAULT_STILL_SECONDS, assetFrames, gapItem, newId, withStory } from '../core/ops'
import { NEUTRAL } from '../core/color'
import { EQ_PRESETS } from '../core/eq'
import type { FcpxmlImport } from './index'
import { AUDIO_RATES, SEENDER_COLOR, SEENDER_EQ, SEENDER_LUTS } from './export'
import { animatedOnly, keysFromWire, type RawKey } from './keyframes'
import { Notes, framesOf, framesOfTime, parseTime, rateOfFrameDuration, time, toSeconds, type Time } from './rational'

// ------------------------------------------------------------------ a small XML reader

export interface XNode { tag: string; attrs: Record<string, string>; kids: XNode[]; text: string }

const TAG = /<([A-Za-z_][\w.:-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y
const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const ENTITY = /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decode(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(ENTITY, (all, e: string) => {
    if (e[0] !== '#') return NAMED[e] ?? all
    const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return code <= 0x10ffff ? String.fromCodePoint(code) : all
  })
}

function skipTo(src: string, end: string, from: number): number {
  const e = src.indexOf(end, from)
  if (e < 0) throw new Error(`FCPXML: the file ends inside a "${end}" section`)
  return e + end.length
}

/** <!DOCTYPE ...> with an optional [internal subset]. */
function skipDeclaration(src: string, lt: number): number {
  let depth = 0
  for (let j = lt + 2; j < src.length; j++) {
    const ch = src[j]
    if (ch === '[') depth++
    else if (ch === ']') depth--
    else if (ch === '>' && depth <= 0) return j + 1
  }
  throw new Error('FCPXML: the file ends inside a <! declaration')
}

/** Elements, attributes, text and CDATA. Comments, processing instructions and DOCTYPE are skipped. */
export function parseXml(src: string): XNode {
  const doc: XNode = { tag: '#document', attrs: {}, kids: [], text: '' }
  const stack: XNode[] = [doc]
  const top = (): XNode => stack[stack.length - 1]
  let i = 0
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    const stop = lt < 0 ? src.length : lt
    if (stop > i && stack.length > 1) top().text += decode(src.slice(i, stop))
    if (lt < 0) break
    if (src.startsWith('<!--', lt)) { i = skipTo(src, '-->', lt + 4); continue }
    if (src.startsWith('<![CDATA[', lt)) {
      const e = src.indexOf(']]>', lt)
      const end = e < 0 ? src.length : e
      if (stack.length > 1) top().text += src.slice(lt + 9, end)
      i = end + 3
      continue
    }
    if (src.startsWith('<?', lt)) { i = skipTo(src, '?>', lt + 2); continue }
    if (src.startsWith('<!', lt)) { i = skipDeclaration(src, lt); continue }
    if (src.startsWith('</', lt)) {
      const e = src.indexOf('>', lt)
      if (e < 0) throw new Error('FCPXML: the file ends inside a closing tag')
      const name = src.slice(lt + 2, e).trim()
      if (stack.length < 2 || top().tag !== name) throw new Error(`FCPXML: </${name}> has no matching open element`)
      stack.pop()
      i = e + 1
      continue
    }
    TAG.lastIndex = lt
    const m = TAG.exec(src)
    if (!m) throw new Error(`FCPXML: malformed tag near "${src.slice(lt, lt + 40)}"`)
    const attrs: Record<string, string> = {}
    for (const a of m[2].matchAll(ATTR)) attrs[a[1]] = decode((a[2] ?? a[3] ?? '').replace(/[\t\n\r]/g, ' '))
    const node: XNode = { tag: m[1], attrs, kids: [], text: '' }
    top().kids.push(node)
    if (m[3] !== '/') stack.push(node)
    i = lt + m[0].length
  }
  if (stack.length > 1) throw new Error(`FCPXML: <${top().tag}> is never closed`)
  return doc
}

const textOf = (n: XNode): string => n.text + n.kids.map(textOf).join('')

// ------------------------------------------------------------------ helpers

/** Elements that are clips on a spine or hang off one. */
const CLIP_TAGS = new Set(['asset-clip', 'video', 'audio', 'title', 'clip', 'sync-clip', 'ref-clip', 'mc-clip', 'audition', 'live-drawing', 'caption'])

/** Children that carry settings, text or structure we read in place, or that carry nothing we keep. */
/** Picture and sound settings this app does not read. Warned about only when switched on: Final Cut writes some others on every clip. */
const UNREAD_SETTINGS = new Set(['adjust-crop', 'adjust-corners', 'adjust-stabilization', 'adjust-rollingShutter', 'adjust-360-transform',
  'adjust-cinematic', 'adjust-colorConform', 'adjust-noiseReduction', 'adjust-humReduction', 'adjust-EQ', 'adjust-matchEQ', 'adjust-panner'])
const QUIET = new Set([
  'param', 'text', 'text-style-def', 'text-style', 'note', 'metadata', 'media-rep', 'mc-source', 'sync-source', 'conform-rate',
  'audio-channel-source', 'audio-role-source', 'object-tracker', 'crop-rect', 'trim-rect', 'pan-rect', 'bookmark', 'reserved',
  'data', 'mute', 'fadeIn', 'fadeOut', 'keyframeAnimation', 'keyframe', 'timept', 'timeMap', 'adjust-transform', 'adjust-blend',
  'adjust-volume', 'adjust-panner', 'adjust-conform', 'adjust-crop', 'adjust-corners', 'adjust-stabilization',
  'adjust-rollingShutter', 'adjust-360-transform', 'adjust-reorient', 'adjust-orientation', 'adjust-cinematic',
  'adjust-colorConform', 'adjust-loudness', 'adjust-noiseReduction', 'adjust-humReduction', 'adjust-EQ', 'adjust-matchEQ',
  'adjust-voiceIsolation',
])

const ALIGN: Record<string, TitleStyle['align']> = { left: 'left', center: 'center', right: 'right', justified: 'left' }

const num = (s: string | undefined, dflt: number): number => {
  if (s === undefined || s.trim() === '') return dflt
  const v = Number(s)
  return Number.isFinite(v) ? v : dflt
}

/** A number from an attribute or a keyframe value, "-6dB" included; undefined when it is not one. */
const numOf = (s: string | undefined): number | undefined => {
  const t = (s ?? '').trim().replace(/dB$/i, '')
  if (t === '') return undefined
  const v = Number(t)
  return Number.isFinite(v) ? v : undefined
}

const laneOf = (n: XNode): number => {
  const v = Math.trunc(Number(n.attrs.lane ?? 0))
  return Number.isFinite(v) ? v : 0
}

const pair = (s: string | undefined, dflt: [number, number]): [number, number] => {
  const parts = (s ?? '').trim().split(/\s+/).map(Number)
  return parts.length === 2 && parts.every(Number.isFinite) ? [parts[0], parts[1]] : dflt
}

const dbOf = (s: string | undefined): number => num((s ?? '').replace(/dB$/i, ''), 0)

const hexOf = (rgba: string | undefined): string => {
  const parts = (rgba ?? '').trim().split(/\s+/).map(Number)
  if (parts.length < 3 || !parts.slice(0, 3).every(Number.isFinite)) return '#ffffff'
  return `#${parts.slice(0, 3).map(v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`
}

/** A file path written as a URL in FCPXML, back to the plain path. */
const decodePath = (s: string): string => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** SeEnder's own metadata on one element: md entries and params named com.seender.*. */
const seenderOf = (el: XNode): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const k of el.kids) {
    if (k.tag === 'metadata') {
      for (const md of k.kids) if (md.tag === 'md' && md.attrs.key?.startsWith('com.seender.') && md.attrs.value !== undefined) out[md.attrs.key] = md.attrs.value
    }
    if (k.tag === 'param' && k.attrs.name?.startsWith('com.seender.') && k.attrs.value !== undefined) out[k.attrs.name] = k.attrs.value
  }
  return out
}

const ZERO: Time = { n: 0n, d: 1n }
const minus = (a: Time, b: Time): Time => time(a.n * b.d - b.n * a.d, a.d * b.d)
const isBefore = (a: Time, b: Time): boolean => a.n * b.d < b.n * a.d
/** Where a clip's own time begins. Cameras and timelines often count from their timecode (an hour, say), not from 0. */
const originFor = (first: Time | undefined, timecode: Time): Time => (!first || isBefore(first, timecode) ? ZERO : timecode)

const hasKeyframes = (n: XNode): boolean => n.kids.some(k => k.tag === 'keyframe' || hasKeyframes(k))

// ------------------------------------------------------------------ import

export function importProject(xml: string): FcpxmlImport {
  const notes = new Notes()
  const doc = parseXml(xml)
  const root = doc.kids.find(k => k.tag === 'fcpxml')
  if (!root) throw new Error('This is not an FCPXML file: there is no <fcpxml> element.')

  const version = root.attrs.version ?? ''
  const v = /^1\.(\d+)$/.exec(version)
  if (!v || Number(v[1]) < 8 || Number(v[1]) > 13) {
    notes.add('version', () => `FCPXML version ${version || '(none)'} is outside 1.8 to 1.13; it was read as far as possible.`)
  }

  // resources
  const formats = new Map<string, XNode>()
  const effects = new Map<string, XNode>()
  const assetNodes: XNode[] = []
  const mediaNodes = new Map<string, XNode>()
  for (const r of root.kids.filter(k => k.tag === 'resources').flatMap(k => k.kids)) {
    if (r.tag === 'format') formats.set(r.attrs.id ?? '', r)
    else if (r.tag === 'effect') effects.set(r.attrs.id ?? '', r)
    else if (r.tag === 'asset') assetNodes.push(r)
    else if (r.tag === 'media' && r.attrs.id) mediaNodes.set(r.attrs.id, r)
  }

  // the first project (timeline) in the file
  const projects: XNode[] = []
  const findProjects = (n: XNode) => {
    for (const k of n.kids) {
      if (k.tag === 'project') projects.push(k)
      else if (k.tag === 'library' || k.tag === 'event') findProjects(k)
    }
  }
  findProjects(root)
  const timeline = projects[0]
  if (!timeline) throw new Error('This FCPXML file has no timeline (project) to import.')
  if (projects.length > 1) notes.add('projects', () => 'This file has more than one timeline; only the first was imported.')
  const sequence = timeline.kids.find(k => k.tag === 'sequence')
  if (!sequence) throw new Error('The timeline in this FCPXML file has no sequence.')

  // settings
  const seqFormat = formats.get(sequence.attrs.format ?? '')
  const seqRate = rateOfFrameDuration(parseTime(seqFormat?.attrs.frameDuration) ?? { n: 0n, d: 1n })
  if (!seqRate) notes.add('fps', () => 'The timeline has no frame rate; 30 fps was used.')
  const fps: Rational = seqRate ?? { num: 30, den: 1 }
  const width = num(seqFormat?.attrs.width, 1920)
  const height = num(seqFormat?.attrs.height, 1080)
  const sampleRate = Number(Object.keys(AUDIO_RATES).find(k => AUDIO_RATES[Number(k)] === sequence.attrs.audioRate)) || 48000

  /** Frames from `origin` to a time in the file. */
  const tf = (text: string | undefined, fallback = 0, origin = ZERO): number => {
    if (text === undefined) return fallback
    const t = parseTime(text)
    if (!t) {
      notes.add('badtime', n => `${n} time value${n === 1 ? ' was' : 's were'} unreadable and ${n === 1 ? 'was' : 'were'} set to the default.`)
      return fallback
    }
    const { frames, exact } = framesOf(minus(t, origin), fps)
    if (!exact) notes.add('round', () => 'Times between frames were rounded to the nearest frame of the timeline.')
    return frames
  }

  // SeEnder's LUTs, kept on the sequence
  const luts: Record<Id, Lut> = {}
  const lutText = seenderOf(sequence)[SEENDER_LUTS]
  if (lutText !== undefined) {
    try {
      const list = JSON.parse(lutText) as unknown
      if (!Array.isArray(list)) throw new Error('not a list')
      for (const l of list as Lut[]) {
        if (typeof l?.id === 'string' && typeof l.name === 'string' && typeof l.size === 'number' && typeof l.data === 'string') luts[l.id] = l
      }
    } catch {
      notes.add('seender-luts', () => 'The colour LUTs saved by SeEnder could not be read; the colour that used them was left out.')
    }
  }

  // assets
  const assets: Record<string, Asset> = {}
  const assetByRef = new Map<string, { asset: Asset; frames: number; timecode: Time }>()
  const wanted: { assetId: string; src: string }[] = []
  for (const node of assetNodes) {
    const a = node.attrs
    const hasVideo = a.hasVideo !== undefined ? a.hasVideo === '1' : a.format !== undefined
    const hasAudio = a.hasAudio !== undefined ? a.hasAudio === '1' : a.audioSources !== undefined
    const seconds = toSeconds(parseTime(a.duration) ?? { n: 0n, d: 1n })
    const fmt = formats.get(a.format ?? '')
    const fmtRate = hasVideo ? rateOfFrameDuration(parseTime(fmt?.attrs.frameDuration) ?? { n: 0n, d: 1n }) : undefined
    const kind: AssetKind = !hasVideo ? 'audio' : !hasAudio && seconds === 0 ? 'image' : 'video'
    const id = newId()
    const asset: Asset = {
      id,
      kind,
      name: a.name ?? 'Untitled',
      seconds: kind === 'image' ? 0 : seconds,
      hasVideo: kind !== 'audio',
      hasAudio,
      size: 0,
      ...(hasVideo && fmt ? { width: num(fmt.attrs.width, 0) || undefined, height: num(fmt.attrs.height, 0) || undefined } : {}),
      ...(fmtRate ? { fps: fmtRate } : {}),
      ...(a.audioChannels ? { audioChannels: num(a.audioChannels, 0) } : {}),
      ...(a.audioRate ? { audioRate: num(a.audioRate, 0) } : {}),
    }
    assets[id] = asset
    assetByRef.set(a.id ?? '', { asset, frames: kind === 'image' ? Infinity : assetFrames(asset, fps), timecode: kind === 'image' ? ZERO : parseTime(a.start) ?? ZERO })
    const rep = node.kids.find(k => k.tag === 'media-rep' && k.attrs.src !== undefined)
    if (rep) wanted.push({ assetId: id, src: decodePath(rep.attrs.src) })
  }

  // ---------------------------------------------------------------- clips

  type Looks = { transform: Transform; opacity: number; volumeDb: number; fadeIn: number; fadeOut: number; keys: Partial<Record<KeyProp, Key[]>> }

  const fadesOf = (adj: XNode): { fadeIn?: number; fadeOut?: number } => {
    let fadeIn: number | undefined
    let fadeOut: number | undefined
    for (const p of adj.kids.filter(k => k.tag === 'param')) {
      for (const f of p.kids) {
        if (f.tag === 'fadeIn') fadeIn = tf(f.attrs.duration)
        if (f.tag === 'fadeOut') fadeOut = tf(f.attrs.duration)
      }
    }
    return { fadeIn, fadeOut }
  }

  const badKey = () => notes.add('badkey', n => `${n} keyframe${n === 1 ? ' has' : 's have'} a time or value that could not be read; ${n === 1 ? 'it was' : 'they were'} left out.`)

  /** The keyframes of a param: values made by `pick`. Those with a bad time or value are left out, with a note. */
  const rawKeysOf = (param: XNode, pick: (v: string) => number | undefined, bad: () => void): RawKey[] => {
    const list = param.kids.find(k => k.tag === 'keyframeAnimation')?.kids.filter(k => k.tag === 'keyframe') ?? []
    return list.flatMap(k => {
      const v = pick(k.attrs.value ?? '')
      if (!parseTime(k.attrs.time) || v === undefined) { bad(); return [] }
      return [{ at: tf(k.attrs.time), value: v, curve: k.attrs.curve === 'linear' ? 'linear' : 'smooth' }]
    })
  }

  /** A parameter's keys, one list for one value. Drops the keys that only repeat the plain value when `plain` is given. */
  const keysOf = (raw: RawKey[], plain?: number): Key[] | undefined => {
    const list = keysFromWire(raw)
    if (!list.length) return undefined
    return plain === undefined ? list : animatedOnly(list, plain)
  }

  /** x and y: one "position" in Final Cut. Each axis keeps its keys; a constant run keeps only its ends. */
  const positionKeys = (param: XNode, scale: number, base: Transform, keys: Partial<Record<KeyProp, Key[]>>) => {
    const pick = (v: string): [number, number] | undefined => {
      const parts = v.trim().split(/\s+/).map(Number)
      return parts.length === 2 && parts.every(Number.isFinite) ? [parts[0], parts[1]] : undefined
    }
    const pts = rawKeysOf(param, v => pick(v)?.[0], badKey)
    const ys = rawKeysOf(param, v => pick(v)?.[1], () => undefined)
    const xs = pts.map(k => ({ ...k, value: k.value / scale }))
    const yv = ys.map(k => ({ ...k, value: (0 - k.value) / scale }))
    const x = keysOf(xs.length ? xs : [], base.x)
    const y = keysOf(yv, base.y)
    if (x) keys.x = dropRedundant(x)
    if (y) keys.y = dropRedundant(y)
  }

  /** Keys with the same value on both sides of them change nothing; keep the ends of such a run. */
  const dropRedundant = (list: Key[]): Key[] => list.filter((k, i) => {
    const before = list[i - 1], after = list[i + 1]
    return !(before && after && before.value === k.value && after.value === k.value)
  })

  /** Picture and sound settings of one clip. A title's position may come from its Position parameter. */
  const readLooks = (el: XNode, titlePosition: boolean): Looks => {
    const out: Looks = { transform: { x: 0, y: 0, scale: 1, rotation: 0 }, opacity: 1, volumeDb: 0, fadeIn: 0, fadeOut: 0, keys: {} }
    let blendFade: { fadeIn?: number; fadeOut?: number } = {}
    let volumeFade: { fadeIn?: number; fadeOut?: number } = {}
    let hasTransform = false
    for (const k of el.kids) {
      if (k.tag === 'adjust-transform') {
        hasTransform = true
        const [px, py] = pair(k.attrs.position, [0, 0])
        const [sx, sy] = pair(k.attrs.scale, [1, 1])
        out.transform = { x: px / 100, y: (0 - py) / 100, scale: sx, rotation: 0 - num(k.attrs.rotation, 0) }
        if (sx !== sy) notes.add('nonuniform', n => `${n} clip${n === 1 ? ' has' : 's have'} a non-uniform scale; the horizontal scale was used.`)
        const [ax, ay] = pair(k.attrs.anchor, [0, 0])
        if (ax !== 0 || ay !== 0) notes.add('anchor', n => `${n} clip${n === 1 ? ' has' : 's have'} a moved anchor point, which is not imported; the clip is positioned by its centre.`)
        const pos = k.kids.find(p => p.tag === 'param' && p.attrs.name?.toLowerCase() === 'position')
        if (pos) positionKeys(pos, 100, out.transform, out.keys)
        const sc = k.kids.find(p => p.tag === 'param' && p.attrs.name?.toLowerCase() === 'scale')
        if (sc) {
          const list = keysOf(rawKeysOf(sc, v => numOf(v.trim().split(/\s+/)[0]), badKey))
          if (list) out.keys.scale = list
        }
        const rot = k.kids.find(p => p.tag === 'param' && p.attrs.name?.toLowerCase() === 'rotation')
        if (rot) {
          const list = keysOf(rawKeysOf(rot, v => { const n = numOf(v); return n === undefined ? undefined : 0 - n }, badKey))
          if (list) out.keys.rotation = list
        }
      }
      if (k.tag === 'adjust-blend') {
        out.opacity = num(k.attrs.amount, 1)
        blendFade = fadesOf(k)
        const amount = k.kids.find(p => p.tag === 'param' && p.attrs.name === 'amount')
        if (amount) {
          const list = keysOf(rawKeysOf(amount, numOf, badKey))
          if (list) out.keys.opacity = list
        }
      }
      if (k.tag === 'adjust-volume') {
        out.volumeDb = dbOf(k.attrs.amount)
        volumeFade = fadesOf(k)
        const amount = k.kids.find(p => p.tag === 'param' && p.attrs.name === 'amount')
        if (amount) {
          const list = keysOf(rawKeysOf(amount, numOf, badKey))
          if (list) out.keys.volumeDb = list
        }
      }
      if (k.tag.startsWith('adjust-') && !['adjust-transform', 'adjust-blend', 'adjust-volume'].includes(k.tag) && hasKeyframes(k)) {
        notes.add('other-animation', n => `${n} setting${n === 1 ? ' is' : 's are'} animated in Final Cut, but that animation is not imported.`)
      }
    }
    if (titlePosition && !hasTransform) {
      const pos = el.kids.find(k => k.tag === 'param' && k.attrs.name === 'Position')
      if (pos) {
        const [px, py] = pair(pos.attrs.value, [0, 0])
        out.transform = { x: px / height, y: (0 - py) / height, scale: 1, rotation: 0 }
        positionKeys(pos, height, out.transform, out.keys)
      }
    }
    out.fadeIn = blendFade.fadeIn ?? volumeFade.fadeIn ?? 0
    out.fadeOut = blendFade.fadeOut ?? volumeFade.fadeOut ?? 0
    return out
  }

  const base = (kind: Clip['kind'], name: string, duration: number, looks: Looks, enabled: boolean): Clip => ({
    id: newId(), kind, name, start: 0, duration: Math.max(1, duration), enabled, use: 'all',
    volumeDb: looks.volumeDb, fadeIn: looks.fadeIn, fadeOut: looks.fadeOut, opacity: looks.opacity, transform: looks.transform,
    ...(Object.keys(looks.keys).length ? { keys: looks.keys } : {}),
  })

  /** SeEnder's colour, LUT and EQ on a clip. A colour that cannot be read is left out, with a note. */
  const withSeender = (clip: Clip, el: XNode): Clip => {
    const sd = seenderOf(el)
    let out = clip
    const colour = sd[SEENDER_COLOR]
    if (colour !== undefined) {
      const g = readColor(colour)
      if (!g) notes.add('colour-bad', () => 'Colour settings saved by SeEnder could not be read and were left out.')
      else if (g.lut && !luts[g.lut]) {
        notes.add('lut-missing', () => 'A colour uses a LUT that is not in this file; the LUT was left out and the colour kept without it.')
        const { lut: _lost, ...rest } = g
        out = { ...out, color: rest }
      } else out = { ...out, color: g }
    }
    const eq = sd[SEENDER_EQ]
    if (eq !== undefined) {
      if (EQ_PRESETS.some(e => e.id === eq)) out = { ...out, eq: eq as EqPreset }
      else notes.add('eq-unknown', () => 'A sound EQ preset saved by SeEnder is not one this version knows; it was left out.')
    }
    return out
  }

  const titleClip = (el: XNode): Clip => {
    const eff = effects.get(el.attrs.ref ?? '')
    if (eff?.attrs.name !== 'Basic Title') {
      notes.add('template', n => `${n} title${n === 1 ? ' uses a template' : 's use templates'} other than Basic Title; ${n === 1 ? 'it was' : 'they were'} imported as plain text titles.`)
    }
    const texts = el.kids.filter(k => k.tag === 'text').map(textOf).join('\n')
    const defs = el.kids.filter(k => k.tag === 'text-style-def')
    if (defs.length > 1) notes.add('multistyle', n => `${n} title${n === 1 ? ' has' : 's have'} several text styles; only the first is used.`)
    const style = defs[0]?.kids.find(k => k.tag === 'text-style')?.attrs ?? {}
    if (style.strokeColor) notes.add('titlefx', n => `${n} title${n === 1 ? ' has' : 's have'} an outline, which is not imported.`)
    const title: TitleStyle = {
      text: texts,
      font: style.font ?? 'Helvetica Neue',
      size: num(style.fontSize, Math.round(height / 12)),
      bold: /bold/i.test(style.fontFace ?? '') || style.bold === '1',
      color: hexOf(style.fontColor),
      align: ALIGN[style.alignment ?? ''] ?? 'center',
      ...(style.shadowColor && { shadow: true }),
    }
    const clip = base('title', el.attrs.name ?? (texts.slice(0, 40) || 'Title'), tf(el.attrs.duration), readLooks(el, true), el.attrs.enabled !== '0')
    // Final Cut counts a title from an hour; here a title counts from 0.
    return withSeender(shiftKeys({ ...clip, title }, 0 - tf(el.attrs.start)), el)
  }

  const srcUse = (s: string | undefined): Clip['use'] => (s === 'video' || s === 'audio' ? s : 'all')

  /** The speed of a file clip, from its timeMap. Points keep the order they are read in; the model's lines join them. */
  const retimeOf = (el: XNode, timecode = ZERO): Retime | undefined => {
    const tm = el.kids.find(k => k.tag === 'timeMap')
    if (!tm) return undefined
    const raw = tm.kids.filter(k => k.tag === 'timept').flatMap(k => {
      const t = parseTime(k.attrs.time)
      const s = parseTime(k.attrs.value)
      if (!t || !s) { badKey(); return [] }
      if (k.attrs.interp !== 'linear') notes.add('timemap-smooth', n => `${n} speed change${n === 1 ? ' is' : 's are'} smooth in Final Cut; ${n === 1 ? 'it is' : 'they are'} read as straight lines between the points.`)
      return [{ t, s }]
    })
    const first = (list: Time[]) => list.reduce<Time | undefined>((a, b) => (a && !isBefore(b, a) ? a : b), undefined)
    const from = originFor(first(raw.map(k => k.t)), timecode), sourceFrom = originFor(first(raw.map(k => k.s)), timecode)
    const pts = raw.map(k => ({ at: framesOfTime(minus(k.t, from), fps), source: framesOfTime(minus(k.s, sourceFrom), fps) })).sort((a, b) => a.at - b.at)
    const points = pts.filter((p, i) => pts[i + 1]?.at !== p.at)
    if (points.length < 2) {
      notes.add('timemap-short', () => 'A speed change with fewer than two points was read as normal speed.')
      return undefined
    }
    return { points, keepPitch: tm.attrs.preservesPitch !== '0' }
  }

  /** A media clip, or undefined (noted) when the resource is not a file we have. */
  const mediaClip = (el: XNode): Clip | undefined => {
    const ref = el.attrs.ref ?? ''
    const hit = assetByRef.get(ref)
    if (!hit) {
      if (effects.has(ref)) notes.add('generator', n => `${n} generator${n === 1 ? '' : 's'} (not a file) ${n === 1 ? 'was' : 'were'} not imported.`)
      else notes.add('noref', n => `${n} clip${n === 1 ? ' points' : 's point'} to a resource this file does not define; ${n === 1 ? 'it was' : 'they were'} left out.`)
      return undefined
    }
    const { asset, frames, timecode } = hit
    const origin = originFor(parseTime(el.attrs.start), timecode)
    const start = tf(el.attrs.start, 0, origin)
    const duration = el.attrs.duration !== undefined
      ? tf(el.attrs.duration)
      : asset.kind === 'image' ? Math.round(DEFAULT_STILL_SECONDS * fps.num / fps.den) : frames - start
    const use: Clip['use'] = el.tag === 'asset-clip'
      ? srcUse(el.attrs.srcEnable)
      : asset.kind === 'video' && (el.tag === 'video' || el.tag === 'audio') ? el.tag : 'all'
    const looks = readLooks(el, false)
    const retime = asset.kind === 'image' ? undefined : retimeOf(el, timecode)
    const clip: Clip = {
      ...shiftKeys(base('media', el.attrs.name ?? asset.name.replace(/\.[^.]+$/, ''), duration, looks, el.attrs.enabled !== '0'), 0 - framesOf(origin, fps).frames),
      assetId: asset.id,
      start,
      use,
      ...(retime && { retime }),
    }
    return withSeender(clip, el)
  }

  /** A compound clip: a ref-clip to a <media> that holds a sequence. Its own clips are read as a storyline of their own, once for all its uses. */
  const opening = new Set<string>()
  const opened = new Map<string, Id>()
  const compoundClip = (el: XNode): Clip | undefined => {
    const ref = el.attrs.ref ?? ''
    const media = mediaNodes.get(ref)
    const inside = media?.kids.find(k => k.tag === 'sequence')
    const spine = inside?.kids.find(k => k.tag === 'spine')
    if (!media || !inside || !spine) return undefined
    let cid = opened.get(ref)
    if (!cid) {
      if (opening.has(ref)) {
        notes.add('compound-loop', () => 'A compound clip that holds itself was left out.')
        return undefined
      }
      opening.add(ref)
      const storyline = readStory(inside, spine, null)
      opening.delete(ref)
      if (!storyline.length) return undefined
      cid = keepCompound(media.attrs.name ?? 'Compound Clip', storyline)
      opened.set(ref, cid)
    }
    return useCompound(el, cid, originFor(parseTime(el.attrs.start), parseTime(inside.attrs.tcStart) ?? ZERO))
  }

  const keepCompound = (name: string, storyline: StoryItem[]): Id => {
    const id = newId()
    compounds[id] = { id, name, storyline }
    return id
  }

  /** One use of a compound. `origin` is where its own time begins. */
  const useCompound = (el: XNode, compoundId: Id, origin: Time): Clip => {
    if (el.kids.some(k => k.tag === 'timeMap')) notes.add('compound-speed', n => `${n} compound clip${n === 1 ? ' has' : 's have'} a speed change, which is not imported.`)
    const { name } = compounds[compoundId]
    const looks = base('compound', el.attrs.name ?? name, tf(el.attrs.duration), readLooks(el, false), el.attrs.enabled !== '0')
    return withSeender({
      ...shiftKeys(looks, 0 - framesOf(origin, fps).frames),
      compoundId,
      start: tf(el.attrs.start, 0, origin),
      use: srcUse(el.attrs.srcEnable),
    }, el)
  }

  const isPlain = (c: Clip) => !c.keys && !c.retime && !c.color && !c.eq && !c.fadeIn && !c.fadeOut && !c.volumeDb && c.opacity === 1 && c.enabled
    && !c.transform.x && !c.transform.y && c.transform.scale === 1 && !c.transform.rotation

  /** What a <clip> or <sync-clip> holds itself; its children with a lane hang on it. */
  const contentsOf = (el: XNode) => el.kids.filter(k => (CLIP_TAGS.has(k.tag) || k.tag === 'gap' || k.tag === 'spine') && k.tag !== 'caption' && laneOf(k) === 0)

  /** A <clip> or <sync-clip>: the file it wraps when it holds just one, a compound clip otherwise. */
  const wrappedClip = (el: XNode): Clip | undefined => {
    const contents = contentsOf(el)
    const times = contents.flatMap(k => parseTime(k.attrs.offset) ?? [])
    const first = times.reduce<Time | undefined>((a, b) => (a && !isBefore(b, a) ? a : b), undefined) ?? ZERO
    const s: Story = { roots: [], conn: [], transitions: [], markers: null }
    for (const k of contents) {
      const pos = tf(k.attrs.offset, 0, first)
      if (k.tag === 'spine') walkSpine(k, s, pos, 0, true, ZERO)
      else processItem(k, s, pos, 0, true)
    }
    const storyline = assemble(s)
    if (!storyline.some(i => i.kind !== 'gap')) return undefined
    const origin = originFor(parseTime(el.attrs.start), first)
    const [only] = storyline
    // Final Cut writes the picture of a file and, hanging on it, the sound of the same file.
    const { connected, transition: _t, ...file } = only
    const sound = connected.every(c => c.assetId === file.assetId && c.use === 'audio' && isPlain(c) && c.start - c.offset === file.start)
    if (storyline.length === 1 && file.kind === 'media' && isPlain(file) && sound) {
      const outer = base('media', el.attrs.name ?? file.name, tf(el.attrs.duration), readLooks(el, false), el.attrs.enabled !== '0')
      const start = tf(el.attrs.start, 0, origin)
      const retime = retimeOf(el, origin)
      return withSeender({
        ...shiftKeys(outer, (retime ? 0 : file.start) - framesOf(origin, fps).frames),
        assetId: file.assetId,
        start: retime ? start : start + file.start,
        use: connected.length ? 'all' : file.use,
        ...(retime && { retime: { ...retime, points: retime.points.map(k => ({ ...k, source: k.source + file.start })) } }),
      }, el)
    }
    const what = el.tag === 'clip' ? 'clip that holds others' : 'synchronised clip'
    notes.add(`wrapped:${el.tag}`, n => `${n} ${n === 1 ? what : what.replace('clip', 'clips').replace('holds', 'hold')} came in as ${n === 1 ? 'a compound clip' : 'compound clips'}.`)
    return useCompound(el, keepCompound(el.attrs.name ?? 'Compound Clip', storyline), origin)
  }

  /** The colour saved by SeEnder: a grade with its look or LUT; anything it cannot read gives undefined. */
  const readColor = (text: string): ColorGrade | undefined => {
    try {
      const j = JSON.parse(text) as Partial<ColorGrade> | null
      if (!j || typeof j !== 'object') return undefined
      const n = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d)
      return {
        exposure: n(j.exposure, NEUTRAL.exposure),
        contrast: n(j.contrast, NEUTRAL.contrast),
        saturation: n(j.saturation, NEUTRAL.saturation),
        temperature: n(j.temperature, NEUTRAL.temperature),
        tint: n(j.tint, NEUTRAL.tint),
        lookAmount: n(j.lookAmount, NEUTRAL.lookAmount),
        ...(typeof j.look === 'string' && { look: j.look }),
        ...(typeof j.lut === 'string' && { lut: j.lut }),
      }
    } catch {
      return undefined
    }
  }

  // ---------------------------------------------------------------- walking the file

  type Root = { pos: number; item: StoryItem }
  /** `order` is the lane, with a fraction for what hangs on a connected clip: 1.01 lies just above lane 1, 0.99 just under it. */
  type Conn = { pos: number; order: number; clip: Clip }
  /** One storyline being read: the timeline, a compound's sequence, or a secondary storyline inside a clip. */
  interface Story {
    roots: Root[]
    conn: Conn[]
    transitions: { offset: number; duration: number }[]
    /** Markers go to the timeline only; a compound has none in the model. */
    markers: { frame: number; name: string }[] | null
  }
  const timelineMarkers: { frame: number; name: string }[] = []

  const placeholder = (el: XNode, s: Story, pos: number, lane: number, root: boolean, dur: number, what: string) => {
    notes.add(`placeholder:${el.tag}`, n => `${n} ${what}${n === 1 ? ' was' : 's were'} not imported${root ? `; ${n === 1 ? 'a gap keeps its place' : 'gaps keep their places'}` : ''}.`)
    if (root && lane === 0) s.roots.push({ pos, item: { ...gapItem(Math.max(1, dur)), name: el.attrs.name ?? 'Gap' } })
  }

  const unlaned = (n: number) => `${n} clip${n === 1 ? ' hangs' : 's hang'} on a clip without a lane number and ${n === 1 ? 'was' : 'were'} left out.`

  /** Children of a clip: markers, nested connected clips and secondary storylines. `skip` leaves out what the clip holds itself. */
  const processKids = (el: XNode, s: Story, pos: number, lane: number, skip: XNode[] = []) => {
    const start = parseTime(el.attrs.start) ?? ZERO
    // Hung on a connected clip, a lane counts from that clip's own.
    const on = (k: XNode) => (lane === 0 ? laneOf(k) : lane + laneOf(k) * (Number.isInteger(lane) ? 0.01 : 0.0001))
    for (const k of el.kids) {
      if (skip.includes(k)) continue
      if (k.tag === 'marker' || k.tag === 'chapter-marker') {
        if (k.tag === 'chapter-marker') notes.add('chapter', () => 'Chapter markers came in as plain markers.')
        if (s.markers) s.markers.push({ frame: pos + tf(k.attrs.start, 0, start), name: k.attrs.value ?? 'Marker' })
        else notes.add('compound-marker', () => 'Markers inside a compound clip were not imported.')
      } else if (k.tag === 'spine') {
        if (laneOf(k) !== 0) walkSpine(k, s, pos + tf(k.attrs.offset, 0, start), on(k), false, ZERO)
        else notes.add('unlaned', unlaned)
      } else if (k.tag === 'filter-video' || k.tag === 'filter-audio' || k.tag === 'filter-video-mask') {
        notes.add('filters', n => `${n} video or audio effect${n === 1 ? '' : 's'} (colour, blur and the like) ${n === 1 ? 'was' : 'were'} not imported.`)
      } else if (k.tag === 'keyword' || k.tag === 'rating' || k.tag === 'analysis-marker' || k.tag === 'keyword-collection') {
        notes.add('keywords', n => `${n} keyword, rating or analysis item${n === 1 ? '' : 's'} ${n === 1 ? 'was' : 'were'} not imported.`)
      } else if (CLIP_TAGS.has(k.tag) || k.tag === 'gap') {
        if (laneOf(k) === 0) notes.add('unlaned', unlaned)
        else processItem(k, s, pos + tf(k.attrs.offset, 0, start), on(k), false)
      } else if (UNREAD_SETTINGS.has(k.tag)) {
        if (k.attrs.enabled !== '0') notes.add(`unread:${k.tag}`, () => `A ${k.tag.replace('adjust-', '')} setting (crop, stabilisation, EQ or the like) is switched on in the file but was not imported.`)
      } else if (!QUIET.has(k.tag)) {
        notes.add(`unknown:${k.tag}`, n => `Element <${k.tag}> is not supported and was skipped${n > 1 ? ` (${n} times)` : ''}.`)
      }
    }
  }

  /** One storyline item or connected clip. Returns its length on the timeline, in frames. */
  const processItem = (el: XNode, s: Story, pos: number, lane: number, root: boolean): number => {
    const put = (clip: Clip) => {
      if (root && lane === 0) s.roots.push({ pos, item: { ...clip, connected: [] } as StoryItem })
      else if (lane !== 0) s.conn.push({ pos, order: lane, clip })
    }
    switch (el.tag) {
      case 'asset-clip':
      case 'video':
      case 'audio':
      case 'title': {
        const clip = el.tag === 'title' ? titleClip(el) : mediaClip(el)
        if (!clip) {
          placeholder(el, s, pos, lane, root, tf(el.attrs.duration), 'clip')
          return Math.max(1, tf(el.attrs.duration))
        }
        put(clip)
        processKids(el, s, pos, lane)
        return clip.duration
      }
      case 'gap': {
        const dur = Math.max(1, tf(el.attrs.duration))
        if (root && lane === 0) s.roots.push({ pos, item: { ...gapItem(dur), name: el.attrs.name ?? 'Gap', enabled: el.attrs.enabled !== '0' } })
        processKids(el, s, pos, lane)
        return dur
      }
      case 'clip':
      case 'sync-clip': {
        const dur = Math.max(1, tf(el.attrs.duration))
        const clip = wrappedClip(el)
        if (clip) put(clip)
        else placeholder(el, s, pos, lane, root, dur, el.tag === 'clip' ? 'clip' : 'synchronised clip')
        processKids(el, s, pos, lane, contentsOf(el))
        return dur
      }
      case 'ref-clip': {
        const dur = Math.max(1, tf(el.attrs.duration))
        const clip = compoundClip(el)
        if (!clip) {
          placeholder(el, s, pos, lane, root, dur, 'reference clip (a compound clip from the library)')
          return dur
        }
        put(clip)
        processKids(el, s, pos, lane)
        return clip.duration
      }
      case 'mc-clip':
        placeholder(el, s, pos, lane, root, tf(el.attrs.duration), 'multicam clip')
        return Math.max(1, tf(el.attrs.duration))
      case 'audition':
        // The first clip of an audition is the chosen one.
        if (!el.kids.length) return 0
        notes.add('audition', n => `${n} audition${n === 1 ? '' : 's'}: only the chosen clip was imported.`)
        return processItem({ ...el.kids[0], attrs: { ...el.kids[0].attrs, offset: el.attrs.offset, lane: el.attrs.lane } }, s, pos, lane, root)
      case 'live-drawing':
      case 'caption':
        placeholder(el, s, pos, lane, root, tf(el.attrs.duration), el.tag === 'caption' ? 'caption' : 'drawing')
        return Math.max(1, tf(el.attrs.duration))
      default:
        return 0
    }
  }

  const filterName = (t: XNode): string | undefined => {
    const f = t.kids.find(k => k.tag === 'filter-video')
    return f?.attrs.name ?? (f?.attrs.ref !== undefined ? effects.get(f.attrs.ref)?.attrs.name : undefined)
  }

  /** A spine: the timeline's (base 0), a compound clip's, or a secondary storyline's (lane = its lane). Its offsets count from `origin`. */
  const walkSpine = (spine: XNode, s: Story, at: number, lane: number, root: boolean, origin: Time) => {
    let cursor = 0
    for (const k of spine.kids) {
      if (k.tag === 'transition') {
        if (!root) { notes.add('secondary-transition', () => 'Transitions inside a secondary storyline were not imported.'); continue }
        if (k.attrs.offset === undefined) { notes.add('tr-offset', () => 'A transition without an offset was left out.'); continue }
        const name = k.attrs.name ?? filterName(k) ?? ''
        if (!/cross dissolve/i.test(name)) {
          notes.add('transition', n => `${n} transition${n === 1 ? ' other than Cross Dissolve was' : 's other than Cross Dissolve were'} not imported.`)
          continue
        }
        s.transitions.push({ offset: at + tf(k.attrs.offset, 0, origin), duration: Math.max(0, tf(k.attrs.duration)) })
        continue
      }
      if (!CLIP_TAGS.has(k.tag) && k.tag !== 'gap') {
        if (!QUIET.has(k.tag)) notes.add(`unknown:${k.tag}`, n => `Element <${k.tag}> is not supported and was skipped${n > 1 ? ` (${n} times)` : ''}.`)
        continue
      }
      const pos = at + (k.attrs.offset !== undefined ? tf(k.attrs.offset, 0, origin) : cursor)
      const dur = processItem(k, s, pos, lane, root)
      cursor = pos - at + dur
    }
  }

  /** Items of one storyline in order: gaps where the storyline is empty, connected clips hung, cross dissolves set. */
  const assemble = (s: Story): StoryItem[] => {
    const items: StoryItem[] = []
    let end = 0
    for (const r of s.roots) {
      if (r.item.duration <= 0) continue
      if (r.pos > end) {
        items.push(gapItem(r.pos - end))
        end = r.pos
      } else if (r.pos < end) {
        notes.add('overlap', () => 'Some storyline clips overlapped; they were placed one after another.')
      }
      items.push(r.item)
      end += r.item.duration
    }

    // lanes: whole numbers, each clip further out than what it covers
    const lanes = new Map<Conn, number>()
    const size = (c: Conn) => Math.abs(c.order)
    for (const c of [...s.conn].sort((a, b) => size(a) - size(b) || a.pos - b.pos)) {
      let lane = Math.ceil(size(c) - 1e-9)
      for (const [o, taken] of lanes)
        if (o.order * c.order > 0 && size(o) < size(c) && o.pos < c.pos + c.clip.duration && c.pos < o.pos + o.clip.duration) lane = Math.max(lane, Math.abs(taken) + 1)
      lanes.set(c, lane * Math.sign(c.order))
    }

    // connected clips hang on the storyline item under their start
    for (const c of s.conn) {
      if (c.pos < 0) { notes.add('before-start', () => 'Clips that start before the timeline were left out.'); continue }
      let total = items.reduce((n, i) => n + i.duration, 0)
      if (c.pos >= total) {
        const need = c.pos + c.clip.duration - total
        const last = items.at(-1)
        if (last?.kind === 'gap') last.duration += need
        else items.push(gapItem(need))
        total += need
        notes.add('past-end', () => 'Connected clips past the end of the storyline were placed on a new gap.')
      }
      let at = 0
      for (const item of items) {
        if (c.pos < at + item.duration) {
          item.connected.push({ ...c.clip, lane: lanes.get(c)!, offset: c.pos - at })
          break
        }
        at += item.duration
      }
    }

    // cross dissolves: centred on an edit point between two clips
    for (const t of s.transitions) {
      const half = Math.round(t.duration / 2)
      if (2 * half !== t.duration) notes.add('round-transition', () => 'Transition lengths were rounded to whole frames.')
      const cut = t.offset + half
      let at = 0
      let k = -1
      for (let i = 0; i < items.length - 1; i++) {
        at += items[i].duration
        if (at === cut) { k = i; break }
      }
      if (k < 0) { notes.add('tr-nocut', () => 'A cross dissolve that is not on an edit point was left out.'); continue }
      const a = items[k]
      const b = items[k + 1]
      if (a.kind === 'gap' || b.kind === 'gap') { notes.add('tr-gap', () => 'A cross dissolve next to a gap was left out.'); continue }
      if (half < 1 || 2 * half > Math.min(a.duration, b.duration)) { notes.add('tr-long', () => 'A cross dissolve longer than its clips was left out.'); continue }
      items[k] = { ...a, transition: { kind: 'cross-dissolve', duration: 2 * half } }
    }
    return items
  }

  /** One storyline from a sequence's spine: read, then assembled. */
  function readStory(seq: XNode, spine: XNode, markers: Story['markers']): StoryItem[] {
    const s: Story = { roots: [], conn: [], transitions: [], markers }
    walkSpine(spine, s, 0, 0, true, originFor(parseTime(spine.kids.find(k => k.attrs.offset !== undefined)?.attrs.offset), parseTime(seq.attrs.tcStart) ?? ZERO))
    return assemble(s)
  }

  const compounds: Record<Id, Compound> = {}
  const spine = sequence.kids.find(k => k.tag === 'spine')
  const items = spine ? readStory(sequence, spine, timelineMarkers) : []

  const markerList: Marker[] = []
  const seen = new Set<number>()
  for (const m of [...timelineMarkers].sort((x, y) => x.frame - y.frame)) {
    if (seen.has(m.frame)) continue
    seen.add(m.frame)
    markerList.push({ id: newId(), frame: m.frame, name: m.name })
  }

  const project: Project = {
    version: 1,
    id: newId(),
    name: timeline.attrs.name ?? root.kids.find(k => k.tag === 'event')?.attrs.name ?? 'Untitled',
    settings: { width, height, fps, sampleRate },
    assets,
    storyline: items,
    markers: markerList,
    ...(Object.keys(compounds).length && { compounds }),
    ...(Object.keys(luts).length && { luts }),
  }
  // What must be true of any project is put right as after an edit: overlapping lanes, fades and dissolves that do not fit.
  const dissolves = (list: StoryItem[]) => list.reduce((n, i) => n + (i.transition?.duration ?? 0), 0)
  const right = (list: StoryItem[]): StoryItem[] => {
    const { storyline } = withStory(project, list)
    if (dissolves(storyline) < dissolves(list)) notes.add('tr-spare', () => 'A cross dissolve needs more of its files than there is; it was made shorter or left out.')
    return storyline
  }
  for (const c of Object.values(compounds)) c.storyline = right(c.storyline)
  project.storyline = right(items)
  return { project, wanted, notes: notes.list() }
}
