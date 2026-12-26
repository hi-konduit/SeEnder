/**
 * Project -> FCPXML 1.11. Element order follows Apple's DTD (tests/fixtures/FCPXMLv1_11.dtd), not the reference script:
 * a title's text and text-style-def come before its adjust-* elements.
 *
 * Mapping: storyline = spine; connected clips = lane children (offset = parent.start + offset, in the parent's local time);
 * stills = <video>; sound-only = asset-clip; use = srcEnable; volume = adjust-volume; opacity and fades = adjust-blend;
 * transform = adjust-transform (position in percent of frame height, y up; rotation counter-clockwise);
 * cross dissolves = <transition> centred on the cut; markers go inside the clip that holds them, in its local time.
 */
import type { Asset, Clip, Marker, Project, Rational, StoryItem } from '../core/types'
import { assetFrames, projectDuration } from '../core/ops'
import type { FcpxmlExport } from './index'
import { Notes, fmt, formatTime, frameDuration, time, timeOfFrames } from './rational'

/** Where Final Cut finds each file, relative to the .fcpxmld bundle. */
export const defaultSrc = (a: Asset): string => `Original Media/${a.name}`

const BASIC_TITLE = {
  name: 'Basic Title',
  uid: '.../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti',
}
const CROSS_DISSOLVE = { name: 'Cross Dissolve', uid: 'FxPlug:4731E73A-8DAC-4113-9A30-AE85B1761265' }
const STILL_BIN_SECONDS = 4

/** audioRate values the DTD allows, by sample rate. */
export const AUDIO_RATES: Record<number, string> = {
  32000: '32k', 44100: '44.1k', 48000: '48k', 88200: '88.2k', 96000: '96k', 176400: '176.4k', 192000: '192k',
}

/** Standard format names, by "width x height" and frame duration. Named only where the table says so. */
const FORMAT_NAMES: Record<string, string> = {
  '1920x1080 1/24s': 'FFVideoFormat1080p24',
  '1920x1080 1/25s': 'FFVideoFormat1080p25',
  '1920x1080 1/30s': 'FFVideoFormat1080p30',
  '1920x1080 1/50s': 'FFVideoFormat1080p50',
  '1920x1080 1/60s': 'FFVideoFormat1080p60',
  '1920x1080 1001/24000s': 'FFVideoFormat1080p2398',
  '1920x1080 1001/30000s': 'FFVideoFormat1080p2997',
  '1920x1080 1001/60000s': 'FFVideoFormat1080p5994',
}

// ------------------------------------------------------------------ text helpers

const BAD_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g
const ENTITY: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;', '\n': '&#10;', '\r': '&#13;', '\t': '&#9;',
}

/** Drops what XML 1.0 cannot hold. */
export const clean = (s: string): string => s.replace(BAD_CHARS, '').replace(LONE_SURROGATE, '\uFFFD')

/** Escapes text and attribute values. Newlines are written as entities so they survive the round trip. */
export const esc = (s: string): string => clean(s).replace(/[&<>"'\n\r\t]/g, c => ENTITY[c])

/** "Original Media/a b#%.mp4" -> "Original Media/a%20b%23%25.mp4" */
const encodePath = (s: string): string => s.split('/').map(seg => encodeURIComponent(clean(seg))).join('/')

type Attr = string | number | undefined
const attrs = (o: Record<string, Attr>): string =>
  Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => ` ${k}="${esc(String(v))}"`).join('')

const indent = (s: string): string => s.split('\n').map(line => `  ${line}`).join('\n')

/** One element. Children go one level deeper; empty children make it self-closing. */
function el(tag: string, at: string, kids: string[] = []): string {
  const inner = kids.filter(Boolean)
  return inner.length ? `<${tag}${at}>\n${inner.map(indent).join('\n')}\n</${tag}>` : `<${tag}${at}/>`
}

const colorOf = (hex: string): string => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  const v = m ? m[1] : 'ffffff'
  return `${[0, 2, 4].map(i => fmt(parseInt(v.slice(i, i + 2), 16) / 255)).join(' ')} 1`
}

// ------------------------------------------------------------------ resources

/** Hands out r1, r2 ... and keeps one copy of each format and effect. */
class Resources {
  private n = 0
  private readonly formats = new Map<string, string>()
  private readonly effects = new Map<string, string>()
  readonly lines: string[] = []

  next(): string {
    this.n++
    return `r${this.n}`
  }

  /** `fps` is null for a still: Final Cut writes those with a format that has no rate. */
  format(width: number, height: number, fps: Rational | null): string {
    const frame = fps ? formatTime(frameDuration(fps)) : undefined
    const key = `${width}x${height} ${frame}`
    const hit = this.formats.get(key)
    if (hit) return hit
    const id = this.next()
    this.formats.set(key, id)
    this.lines.push(`<format${attrs({ id, name: fps ? FORMAT_NAMES[key] : 'FFVideoFormatRateUndefined', frameDuration: frame, width, height })}/>`)
    return id
  }

  effect(e: { name: string; uid: string }): string {
    const hit = this.effects.get(e.name)
    if (hit) return hit
    const id = this.next()
    this.effects.set(e.name, id)
    this.lines.push(`<effect${attrs({ id, name: e.name, uid: e.uid })}/>`)
    return id
  }
}

// ------------------------------------------------------------------ export

export function exportProject(p: Project, src: (a: Asset) => string = defaultSrc): FcpxmlExport {
  const notes = new Notes()
  const fps = p.settings.fps
  const res = new Resources()
  const T = (frames: number): string => formatTime(timeOfFrames(frames, fps))
  let styles = 0

  const seqFormat = res.format(p.settings.width, p.settings.height, fps)

  // every asset of the project goes into resources, used or not
  const assetRes = new Map<string, string>()
  for (const a of Object.values(p.assets)) {
    const rid = res.next()
    assetRes.set(a.id, rid)
    const still = a.kind === 'image'
    const video = still || a.hasVideo
    const format = video ? res.format(a.width ?? p.settings.width, a.height ?? p.settings.height, still ? null : a.fps ?? fps) : undefined
    res.lines.push(el('asset', attrs({
      id: rid,
      name: a.name,
      start: '0s',
      duration: still ? '0s' : T(assetFrames(a, fps)),
      hasVideo: video ? '1' : '0',
      format,
      hasAudio: a.hasAudio ? '1' : '0',
      audioSources: a.hasAudio ? '1' : undefined,
      audioChannels: a.audioChannels,
      audioRate: a.audioRate,
    }), [`<media-rep${attrs({ kind: 'original-media', src: encodePath(src(a)) })}/>`]))
  }

  const assetOf = (c: Clip): Asset | undefined => (c.assetId ? p.assets[c.assetId] : undefined)
  type Kind = 'title' | 'gap' | 'image' | 'video' | 'audio' | 'missing'
  const kindOf = (c: Clip): Kind => {
    if (c.kind === 'title') return 'title'
    if (c.kind === 'gap') return 'gap'
    const a = assetOf(c)
    return a ? a.kind : 'missing'
  }
  /** A clip whose file is gone keeps its place as a gap, so the timing stays right. */
  const startAttr = (c: Clip): number => (kindOf(c) === 'missing' ? 0 : c.start)
  const enabledAttr = (c: Clip): string | undefined => (c.enabled ? undefined : '0')

  // markers: each goes into the clip that holds its frame (storyline first), in that clip's local time
  const markersOf = new Map<string, { start: number; name: string }[]>()
  const storyHosts: { id: string; at: number; dur: number; start: number }[] = []
  const connHosts: { id: string; at: number; dur: number; start: number }[] = []
  let cut = 0
  for (const item of p.storyline) {
    storyHosts.push({ id: item.id, at: cut, dur: item.duration, start: startAttr(item) })
    for (const c of item.connected) {
      if (kindOf(c) === 'title' || kindOf(c) === 'image' || kindOf(c) === 'video' || kindOf(c) === 'audio') {
        connHosts.push({ id: c.id, at: cut + c.offset, dur: c.duration, start: startAttr(c) })
      }
    }
    cut += item.duration
  }
  let stray = 0
  for (const m of p.markers as Marker[]) {
    const h = storyHosts.find(x => x.at <= m.frame && m.frame < x.at + x.dur)
      ?? connHosts.find(x => x.at <= m.frame && m.frame < x.at + x.dur)
    if (!h) { stray++; continue }
    const list = markersOf.get(h.id) ?? []
    list.push({ start: h.start + (m.frame - h.at), name: m.name })
    markersOf.set(h.id, list)
  }
  if (stray) notes.add('marker-stray', n => `${n} marker${n === 1 ? ' was' : 's were'} after the last clip and not exported.`)
  const markersXml = (id: string): string[] =>
    (markersOf.get(id) ?? []).map(m => `<marker${attrs({ start: T(m.start), value: m.name })}/>`)

  /** Picture settings go on clips with a picture; volume and sound fades on clips with sound. */
  const looks = (c: Clip): string[] => {
    const k = kindOf(c)
    const t = c.transform
    const plainPicture = t.x === 0 && t.y === 0 && t.scale === 1 && t.rotation === 0 && c.opacity === 1
    const fades = c.fadeIn > 0 || c.fadeOut > 0
    if (k === 'gap' || k === 'missing') {
      if (!plainPicture || fades || c.volumeDb !== 0) notes.add('gap-looks', n => `${n} gap${n === 1 ? '' : 's'} had picture or sound settings, which were not exported.`)
      return []
    }
    const picture = k === 'title' || k === 'image' || k === 'video'
    const sound = k === 'audio' || k === 'video'
    if (!picture && !plainPicture) notes.add('no-picture', n => `${n} sound-only clip${n === 1 ? ' has' : 's have'} picture settings, which were not exported.`)
    if (!sound && c.volumeDb !== 0) notes.add('no-sound', n => `${n} clip${n === 1 ? '' : 's'} without sound ha${n === 1 ? 's' : 've'} a volume setting, which was not exported.`)
    const out: string[] = []
    if (picture) {
      if (t.x !== 0 || t.y !== 0 || t.scale !== 1 || t.rotation !== 0) {
        out.push(`<adjust-transform${attrs({
          position: `${fmt(t.x * 100)} ${fmt(-t.y * 100)}`,
          scale: `${fmt(t.scale)} ${fmt(t.scale)}`,
          rotation: fmt(-t.rotation),
        })}/>`)
      }
      if (c.opacity !== 1 || fades) out.push(el('adjust-blend', attrs({ amount: fmt(c.opacity) }), [fadeParam(c.fadeIn, c.fadeOut)]))
    }
    if (sound && (c.volumeDb !== 0 || fades)) {
      out.push(el('adjust-volume', attrs({ amount: `${fmt(c.volumeDb)}dB` }), [fadeParam(c.fadeIn, c.fadeOut)]))
    }
    return out
  }

  const fadeParam = (fadeIn: number, fadeOut: number): string => {
    const inner = [
      fadeIn > 0 ? `<fadeIn type="linear" duration="${T(fadeIn)}"/>` : '',
      fadeOut > 0 ? `<fadeOut type="linear" duration="${T(fadeOut)}"/>` : '',
    ].filter(Boolean)
    return inner.length ? el('param', attrs({ name: 'amount' }), inner) : ''
  }

  const titleKids = (c: Clip): string[] => {
    const s = c.title ?? { text: '', font: 'Helvetica Neue', size: 63, bold: true, color: '#ffffff', align: 'center' as const }
    styles++
    const sid = `ts${styles}`
    return [
      `<text><text-style ref="${sid}">${esc(s.text)}</text-style></text>`,
      el('text-style-def', attrs({ id: sid }), [`<text-style${attrs({
        font: s.font,
        fontSize: fmt(s.size),
        fontFace: s.bold ? 'Bold' : 'Regular',
        fontColor: colorOf(s.color),
        alignment: s.align,
        ...(s.shadow && { shadowColor: '0 0 0 0.7', shadowOffset: `${fmt(s.size * 0.04)} 270`, shadowBlurRadius: fmt(s.size * 0.16) }),
      })}/>`]),
    ]
  }

  /** One element for a storyline item or a connected clip. `kids` are its own children (looks, connected, markers). */
  const leaf = (c: Clip, offset: number, lane: number | undefined, start: number, kids: string[]): string => {
    const timing = {
      lane: lane ? String(lane) : undefined,
      offset: T(offset),
      name: c.name,
      start: T(start),
      duration: T(c.duration),
      enabled: enabledAttr(c),
    }
    const k = kindOf(c)
    if (k === 'title') return el('title', attrs({ ref: res.effect(BASIC_TITLE), ...timing }), [...titleKids(c), ...kids])
    const ref = assetRes.get(c.assetId ?? '') ?? ''
    if (k === 'image') {
      if (c.use === 'audio') notes.add('still-hidden', n => `${n} still image${n === 1 ? '' : 's'} set to sound only: Final Cut shows stills, so the picture was kept.`)
      return el('video', attrs({ ref, ...timing }), kids)
    }
    const srcEnable = c.use === 'video' ? 'video' : c.use === 'audio' ? 'audio' : undefined
    return el('asset-clip', attrs({ ref, ...timing, srcEnable }), kids)
  }

  const connectedXml = (item: StoryItem): string[] => {
    const base = startAttr(item)
    const out: string[] = []
    for (const c of item.connected) {
      const k = kindOf(c)
      if (k === 'gap') { notes.add('gap-connected', n => `${n} gap${n === 1 ? '' : 's'} hung on a clip: Final Cut does not allow that, so ${n === 1 ? 'it was' : 'they were'} left out.`); continue }
      if (k === 'missing') { notes.add(`missing-connected`, n => `${n} connected clip${n === 1 ? '' : 's'} point${n === 1 ? 's' : ''} to a file that is not in the project, and ${n === 1 ? 'was' : 'were'} not exported.`); continue }
      out.push(leaf(c, base + c.offset, c.lane, startAttr(c), [...looks(c), ...markersXml(c.id)]))
    }
    return out
  }

  const storyXml = (item: StoryItem, at: number): string => {
    if (kindOf(item) === 'gap' || kindOf(item) === 'missing') {
      if (kindOf(item) === 'missing') notes.add(`missing:${item.assetId}`, () => `"${item.name}" points to a file that is not in the project; a gap keeps its place.`)
      looks(item) // only for the note about settings a gap cannot carry
      const s = startAttr(item)
      return el('gap', attrs({
        name: item.name,
        offset: T(at),
        start: s ? T(s) : undefined,
        duration: T(item.duration),
        enabled: enabledAttr(item),
      }), [...connectedXml(item), ...markersXml(item.id)])
    }
    return leaf(item, at, undefined, startAttr(item), [...looks(item), ...connectedXml(item), ...markersXml(item.id)])
  }

  // spine, with each cross dissolve centred on its cut
  const spine: string[] = []
  let at = 0
  p.storyline.forEach((item, i) => {
    spine.push(storyXml(item, at))
    const next = p.storyline[i + 1]
    if (item.transition && next) {
      const half = Math.round(item.transition.duration / 2)
      const boundary = at + item.duration
      const fx = res.effect(CROSS_DISSOLVE)
      spine.push(el('transition', attrs({ name: CROSS_DISSOLVE.name, offset: T(boundary - half), duration: T(2 * half) }),
        [`<filter-video${attrs({ ref: fx, name: CROSS_DISSOLVE.name })}/>`]))
    }
    at += item.duration
  })

  // what the event shows in the browser: every file, as in the reference export
  const bin = Object.values(p.assets).map(a => el('asset-clip', attrs({
    ref: assetRes.get(a.id),
    name: a.name,
    offset: '0s',
    start: '0s',
    duration: a.kind === 'image' ? formatTime(time(STILL_BIN_SECONDS)) : T(assetFrames(a, fps)),
  })))

  const sampleRate = AUDIO_RATES[p.settings.sampleRate]
  if (!sampleRate) notes.add('rate', () => `Sample rate ${p.settings.sampleRate} Hz is not one Final Cut reads, so the sequence has no audio rate.`)

  const body = el('fcpxml', attrs({ version: '1.11' }), [
    el('resources', '', res.lines),
    el('library', '', [
      el('event', attrs({ name: p.name }), [
        ...bin,
        el('project', attrs({ name: p.name }), [
          el('sequence', attrs({
            format: seqFormat,
            duration: T(projectDuration(p)),
            tcStart: '0s',
            tcFormat: 'NDF',
            audioLayout: 'stereo',
            audioRate: sampleRate,
          }), [el('spine', '', spine)]),
        ]),
      ]),
    ]),
  ])

  return {
    xml: `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n${body}\n`,
    notes: notes.list(),
  }
}

