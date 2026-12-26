/**
 * FCPXML -> project. Reads 1.8 to 1.13 from our own files and from Final Cut's: the storyline, connected clips at any
 * depth, secondary storylines (nested <spine lane=...>), titles, volume, transform, opacity, fades, markers and cross dissolves.
 * What is not carried over becomes a sentence in notes. An unknown element is skipped, never an error.
 *
 * The XML reader is ours (no DOMParser), so the same code runs in Node tests and in the browser.
 */
import type { Asset, AssetKind, Clip, Marker, Project, Rational, StoryItem, TitleStyle, Transform } from '../core/types'
import { DEFAULT_STILL_SECONDS, assetFrames, gapItem, newId } from '../core/ops'
import type { FcpxmlImport } from './index'
import { AUDIO_RATES } from './export'
import { Notes, framesOf, parseTime, rateOfFrameDuration, toSeconds } from './rational'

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

const laneOf = (n: XNode): number => {
  const v = Math.trunc(Number(n.attrs.lane ?? 0))
  return Number.isFinite(v) ? v : 0
}

const pair = (s: string | undefined, dflt: [number, number]): [number, number] => {
  const parts = (s ?? '').trim().split(/\s+/).map(Number)
  return parts.length === 2 && parts.every(Number.isFinite) ? [parts[0], parts[1]] : dflt
}

const dbOf = (s: string | undefined): number => num((s ?? '').replace(/dB$/i, ''), 0)

const countKeyframes = (n: XNode): number => n.kids.reduce((s, k) => s + (k.tag === 'keyframe' ? 1 : 0) + countKeyframes(k), 0)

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
  for (const r of root.kids.filter(k => k.tag === 'resources').flatMap(k => k.kids)) {
    if (r.tag === 'format') formats.set(r.attrs.id ?? '', r)
    else if (r.tag === 'effect') effects.set(r.attrs.id ?? '', r)
    else if (r.tag === 'asset') assetNodes.push(r)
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

  const tf = (text: string | undefined, fallback = 0): number => {
    if (text === undefined) return fallback
    const t = parseTime(text)
    if (!t) {
      notes.add('badtime', n => `${n} time value${n === 1 ? ' was' : 's were'} unreadable and ${n === 1 ? 'was' : 'were'} set to the default.`)
      return fallback
    }
    const { frames, exact } = framesOf(t, fps)
    if (!exact) notes.add('round', () => 'Times between frames were rounded to the nearest frame of the timeline.')
    return frames
  }

  // assets
  const assets: Record<string, Asset> = {}
  const assetByRef = new Map<string, { asset: Asset; frames: number }>()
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
    assetByRef.set(a.id ?? '', { asset, frames: kind === 'image' ? Infinity : assetFrames(asset, fps) })
    const rep = node.kids.find(k => k.tag === 'media-rep' && k.attrs.src !== undefined)
    if (rep) wanted.push({ assetId: id, src: decodePath(rep.attrs.src) })
  }

  // ---------------------------------------------------------------- clips

  type Looks = { transform: Transform; opacity: number; volumeDb: number; fadeIn: number; fadeOut: number }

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

  const keyframeNote = () => notes.add('keyframes', n => `${n} setting${n === 1 ? ' was' : 's were'} animated in Final Cut; keyframes are not imported, so each uses its starting value.`)

  /** Picture and sound settings of one clip. A title's position may come from its Position parameter. */
  const readLooks = (el: XNode, titlePosition: boolean): Looks => {
    const out: Looks = { transform: { x: 0, y: 0, scale: 1, rotation: 0 }, opacity: 1, volumeDb: 0, fadeIn: 0, fadeOut: 0 }
    let blendFade: { fadeIn?: number; fadeOut?: number } = {}
    let volumeFade: { fadeIn?: number; fadeOut?: number } = {}
    let hasTransform = false
    for (const k of el.kids) {
      if (k.tag === 'adjust-transform') {
        hasTransform = true
        const [px, py] = pair(k.attrs.position, [0, 0])
        const [sx, sy] = pair(k.attrs.scale, [1, 1])
        out.transform = { x: px / 100, y: -py / 100, scale: sx, rotation: -num(k.attrs.rotation, 0) }
        if (sx !== sy) notes.add('nonuniform', n => `${n} clip${n === 1 ? ' has' : 's have'} a non-uniform scale; the horizontal scale was used.`)
        const [ax, ay] = pair(k.attrs.anchor, [0, 0])
        if (ax !== 0 || ay !== 0) notes.add('anchor', n => `${n} clip${n === 1 ? ' has' : 's have'} a moved anchor point, which is not imported; the clip is positioned by its centre.`)
        if (countKeyframes(k)) keyframeNote()
      }
      if (k.tag === 'adjust-blend') {
        out.opacity = num(k.attrs.amount, 1)
        blendFade = fadesOf(k)
        if (countKeyframes(k)) keyframeNote()
      }
      if (k.tag === 'adjust-volume') {
        out.volumeDb = dbOf(k.attrs.amount)
        volumeFade = fadesOf(k)
        if (countKeyframes(k)) keyframeNote()
      }
    }
    if (titlePosition && !hasTransform) {
      const pos = el.kids.find(k => k.tag === 'param' && k.attrs.name === 'Position')
      if (pos) {
        const [px, py] = pair(pos.attrs.value, [0, 0])
        out.transform = { x: px / height, y: -py / height, scale: 1, rotation: 0 }
      }
    }
    out.fadeIn = blendFade.fadeIn ?? volumeFade.fadeIn ?? 0
    out.fadeOut = blendFade.fadeOut ?? volumeFade.fadeOut ?? 0
    return out
  }

  const base = (kind: Clip['kind'], name: string, duration: number, looks: Looks, enabled: boolean): Clip => ({
    id: newId(), kind, name, start: 0, duration: Math.max(1, duration), enabled, use: 'all',
    volumeDb: looks.volumeDb, fadeIn: looks.fadeIn, fadeOut: looks.fadeOut, opacity: looks.opacity, transform: looks.transform,
  })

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
    return { ...clip, title }
  }

  const srcUse = (s: string | undefined): Clip['use'] => (s === 'video' || s === 'audio' ? s : 'all')

  /** A media clip, or undefined (noted) when the resource is not a file we have. */
  const mediaClip = (el: XNode): Clip | undefined => {
    const ref = el.attrs.ref ?? ''
    const hit = assetByRef.get(ref)
    if (!hit) {
      if (effects.has(ref)) notes.add('generator', n => `${n} generator${n === 1 ? '' : 's'} (not a file) ${n === 1 ? 'was' : 'were'} not imported.`)
      else notes.add('noref', n => `${n} clip${n === 1 ? ' points' : 's point'} to a resource this file does not define; ${n === 1 ? 'it was' : 'they were'} left out.`)
      return undefined
    }
    const { asset, frames } = hit
    if (el.kids.some(k => k.tag === 'timeMap')) {
      notes.add('timemap', n => `${n} clip${n === 1 ? ' had a' : 's had'} speed change (timeMap); ${n === 1 ? 'it plays' : 'they play'} at normal speed here.`)
    }
    const start = tf(el.attrs.start)
    const duration = el.attrs.duration !== undefined
      ? tf(el.attrs.duration)
      : asset.kind === 'image' ? Math.round(DEFAULT_STILL_SECONDS * fps.num / fps.den) : frames - start
    const use: Clip['use'] = el.tag === 'asset-clip'
      ? srcUse(el.attrs.srcEnable)
      : el.tag === 'video' && asset.kind === 'video' ? 'video' : 'all'
    const looks = readLooks(el, false)
    return {
      ...base('media', el.attrs.name ?? asset.name.replace(/\.[^.]+$/, ''), duration, looks, el.attrs.enabled !== '0'),
      assetId: asset.id,
      start,
      use,
    }
  }

  // ---------------------------------------------------------------- walking the file

  type Root = { pos: number; item: StoryItem }
  type Conn = { pos: number; lane: number; clip: Clip }
  const roots: Root[] = []
  const conn: Conn[] = []
  const markers: { frame: number; name: string }[] = []
  const transitions: { offset: number; duration: number }[] = []

  const placeholder = (el: XNode, pos: number, lane: number, root: boolean, dur: number, what: string) => {
    notes.add(`placeholder:${el.tag}`, n => `${n} ${what}${n === 1 ? ' was' : 's were'} not imported${root ? `; ${n === 1 ? 'a gap keeps its place' : 'gaps keep their places'}` : ''}.`)
    if (root && lane === 0) roots.push({ pos, item: { ...gapItem(Math.max(1, dur)), name: el.attrs.name ?? 'Gap' } })
  }

  /** Children of a clip: markers, nested connected clips and secondary storylines. */
  const processKids = (el: XNode, pos: number, start: number, skipSpine: boolean) => {
    for (const k of el.kids) {
      if (k.tag === 'marker' || k.tag === 'chapter-marker') {
        if (k.tag === 'chapter-marker') notes.add('chapter', () => 'Chapter markers came in as plain markers.')
        markers.push({ frame: pos + tf(k.attrs.start) - start, name: k.attrs.value ?? 'Marker' })
      } else if (k.tag === 'spine') {
        if (!skipSpine) walkSpine(k, pos + tf(k.attrs.offset) - start, laneOf(k), false)
      } else if (k.tag === 'filter-video' || k.tag === 'filter-audio' || k.tag === 'filter-video-mask') {
        notes.add('filters', n => `${n} video or audio effect${n === 1 ? '' : 's'} (colour, blur and the like) ${n === 1 ? 'was' : 'were'} not imported.`)
      } else if (k.tag === 'keyword' || k.tag === 'rating' || k.tag === 'analysis-marker' || k.tag === 'keyword-collection') {
        notes.add('keywords', n => `${n} keyword, rating or analysis item${n === 1 ? '' : 's'} ${n === 1 ? 'was' : 'were'} not imported.`)
      } else if (CLIP_TAGS.has(k.tag) || k.tag === 'gap') {
        const lane = laneOf(k)
        if (lane === 0) notes.add('unlaned', n => `${n} clip${n === 1 ? ' hangs' : 's hang'} on a clip without a lane number and ${n === 1 ? 'was' : 'were'} left out.`)
        else processItem(k, pos + tf(k.attrs.offset) - start, lane, false)
      } else if (!QUIET.has(k.tag)) {
        notes.add(`unknown:${k.tag}`, n => `Element <${k.tag}> is not supported and was skipped${n > 1 ? ` (${n} times)` : ''}.`)
      }
    }
  }

  /** One storyline item or connected clip. Returns its length on the timeline, in frames. */
  const processItem = (el: XNode, pos: number, lane: number, root: boolean): number => {
    const start = tf(el.attrs.start)
    switch (el.tag) {
      case 'asset-clip':
      case 'video':
      case 'audio':
      case 'title': {
        const clip = el.tag === 'title' ? titleClip(el) : mediaClip(el)
        if (!clip) {
          placeholder(el, pos, lane, root, tf(el.attrs.duration), 'clip')
          return Math.max(1, tf(el.attrs.duration))
        }
        if (root && lane === 0) roots.push({ pos, item: { ...clip, connected: [] } })
        else if (lane !== 0) conn.push({ pos, lane, clip })
        processKids(el, pos, start, false)
        return clip.duration
      }
      case 'gap': {
        const dur = Math.max(1, tf(el.attrs.duration))
        if (root && lane === 0) roots.push({ pos, item: { ...gapItem(dur), name: el.attrs.name ?? 'Gap', enabled: el.attrs.enabled !== '0' } })
        processKids(el, pos, start, false)
        return dur
      }
      case 'clip':
      case 'sync-clip': {
        const spines = el.kids.filter(k => k.tag === 'spine')
        const dur = Math.max(1, tf(el.attrs.duration))
        if (!spines.length) {
          placeholder(el, pos, lane, root, dur, el.tag === 'clip' ? 'compound clip' : 'synchronised clip')
          return dur
        }
        notes.add(el.tag === 'clip' ? 'compound' : 'sync', n => `${n} ${el.tag === 'clip' ? 'compound clip' : 'synchronised clip'}${n === 1 ? '' : 's'} ${n === 1 ? 'was' : 'were'} opened: the clips inside came in; the separate sound of synchronised clips did not.`)
        for (const sp of spines) walkSpine(sp, pos - start, lane, root)
        processKids(el, pos, start, true)
        return dur
      }
      case 'ref-clip':
        placeholder(el, pos, lane, root, tf(el.attrs.duration), 'reference clip (a compound clip from the library)')
        return Math.max(1, tf(el.attrs.duration))
      case 'mc-clip':
        placeholder(el, pos, lane, root, tf(el.attrs.duration), 'multicam clip')
        return Math.max(1, tf(el.attrs.duration))
      case 'audition':
        placeholder(el, pos, lane, root, tf(el.attrs.duration), 'audition')
        return Math.max(1, tf(el.attrs.duration))
      case 'live-drawing':
      case 'caption':
        placeholder(el, pos, lane, root, tf(el.attrs.duration), el.tag === 'caption' ? 'caption' : 'drawing')
        return Math.max(1, tf(el.attrs.duration))
      default:
        return 0
    }
  }

  const filterName = (t: XNode): string | undefined => {
    const f = t.kids.find(k => k.tag === 'filter-video')
    return f?.attrs.name ?? (f?.attrs.ref !== undefined ? effects.get(f.attrs.ref)?.attrs.name : undefined)
  }

  /** A spine: the timeline's (base 0), a compound clip's, or a secondary storyline's (lane = its lane). */
  const walkSpine = (spine: XNode, base: number, lane: number, root: boolean) => {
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
        transitions.push({ offset: base + tf(k.attrs.offset), duration: Math.max(0, tf(k.attrs.duration)) })
        continue
      }
      if (!CLIP_TAGS.has(k.tag) && k.tag !== 'gap') {
        if (!QUIET.has(k.tag)) notes.add(`unknown:${k.tag}`, n => `Element <${k.tag}> is not supported and was skipped${n > 1 ? ` (${n} times)` : ''}.`)
        continue
      }
      const pos = base + (k.attrs.offset !== undefined ? tf(k.attrs.offset) : cursor)
      const dur = processItem(k, pos, lane, root)
      cursor = pos - base + dur
    }
  }

  const spine = sequence.kids.find(k => k.tag === 'spine')
  if (spine) walkSpine(spine, 0, 0, true)

  // ---------------------------------------------------------------- the storyline

  const items: StoryItem[] = []
  let end = 0
  for (const r of roots) {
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

  // connected clips hang on the storyline item under their start
  for (const c of conn) {
    if (c.pos < 0) { notes.add('before-start', () => 'Clips that start before the timeline were left out.'); continue }
    let total = items.reduce((s, i) => s + i.duration, 0)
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
        item.connected.push({ ...c.clip, lane: c.lane, offset: c.pos - at })
        break
      }
      at += item.duration
    }
  }

  // cross dissolves: centred on an edit point between two clips
  for (const t of transitions) {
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

  const markerList: Marker[] = []
  const seen = new Set<number>()
  for (const m of [...markers].sort((x, y) => x.frame - y.frame)) {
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
  }
  return { project, wanted, notes: notes.list() }
}
