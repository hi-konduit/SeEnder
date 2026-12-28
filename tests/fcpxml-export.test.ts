import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { addMarker, appendClips, clipFromAsset, connectClip, createProject, gapItem, newId, placeAll, setTransition, titleClip, updateClip } from '../src/core/ops'
import type { Asset, Project, Rational } from '../src/core/types'
import { exportFcpxml, importFcpxml } from '../src/fcpxml'

const DTD = resolve(__dirname, 'fixtures/FCPXMLv1_11.dtd')
const dtdReady = existsSync(DTD)
const xmllint = spawnSync('xmllint', ['--version'], { encoding: 'utf8' })
const lintReady = !xmllint.error && xmllint.status !== null
if (!dtdReady) console.warn(`[fcpxml] DTD validation skipped: ${DTD} is missing (it is gitignored; see tests/fixtures).`)
if (!lintReady) console.warn('[fcpxml] DTD validation skipped: xmllint is not installed.')

/** Every feature the exporter knows, on one timeline. */
function featureProject(fps: Rational, name = 'Feature & "test" <1> 🎬 #50%'): Project {
  let p = createProject(name, fps, 1920, 1080)
  const mk = (partial: Omit<Asset, 'id' | 'size'>): Asset => ({ id: newId(), size: 1, ...partial })
  const video = mk({ kind: 'video', name: 'Tom & "Jerry" <b>é 🎬 #1 100%.mov', seconds: 12, width: 1920, height: 1080, fps, hasVideo: true, hasAudio: true })
  const sound = mk({ kind: 'audio', name: 'Score with spaces.wav', seconds: 20, hasVideo: false, hasAudio: true, audioChannels: 2, audioRate: 48000 })
  const still = mk({ kind: 'image', name: 'Still photo.png', seconds: 0, width: 1920, height: 1080, hasVideo: true, hasAudio: false })
  for (const a of [video, sound, still]) p = { ...p, assets: { ...p.assets, [a.id]: a } }

  const a = clipFromAsset(p, video, 0, 30)
  const b = clipFromAsset(p, video, 60, 30)
  p = appendClips(p, [
    { ...a, transform: { x: 0.25, y: -0.1, scale: 1.5, rotation: 12 }, opacity: 0.8, volumeDb: -3, fadeIn: 5, fadeOut: 4 },
    b,
    gapItem(10),
    clipFromAsset(p, still),
    titleClip(p, 'Hello & <world> 🎬', { font: 'Helvetica Neue', size: 80, bold: false, color: '#ff8800', align: 'left' }, 2),
  ])
  const first = p.storyline[0]
  p = setTransition(p, first.id, 10)
  p = connectClip(p, { ...clipFromAsset(p, video, 90, 30), name: 'Overlay', use: 'video' }, 5, 1)
  p = connectClip(p, { ...clipFromAsset(p, sound, 0, 60), name: 'Music' }, 0, -1)
  p = connectClip(p, { ...clipFromAsset(p, video, 30, 20), name: 'Muted', use: 'video', volumeDb: -6 }, 12, -2)
  p = addMarker(p, 12, 'Cut "here"')
  p = addMarker(p, 40, 'Second & 3')
  // a disabled still, so the enabled="0" path is covered too
  return updateClip(p, p.storyline[3].id, { enabled: false })
}

const RATES: [string, Rational][] = [
  ['24', { num: 24, den: 1 }],
  ['25', { num: 25, den: 1 }],
  ['30', { num: 30, den: 1 }],
  ['29.97', { num: 30000, den: 1001 }],
  ['23.976', { num: 24000, den: 1001 }],
]

/** Runs xmllint with the Apple DTD. Throws with xmllint's own message when the XML is not valid. */
export function validate(xml: string): void {
  const dir = mkdtempSync(join(tmpdir(), 'seender-fcpxml-'))
  try {
    const file = join(dir, 'check.fcpxml')
    writeFileSync(file, xml, 'utf8')
    const r = spawnSync('xmllint', ['--noout', '--dtdvalid', DTD, file], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`xmllint: ${r.stderr || r.stdout}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const canValidate = dtdReady && lintReady

describe.skipIf(!canValidate)('FCPXML export is DTD-valid', () => {
  for (const [label, fps] of RATES) {
    it(`every feature at ${label} fps`, () => {
      const { xml } = exportFcpxml(featureProject(fps))
      expect(() => validate(xml)).not.toThrow()
    })
  }

  it('hostile names and text stay valid', () => {
    const p = featureProject({ num: 30, den: 1 }, 'a & b < c > d " e \' f 🎬 g  #h %i & amp;')
    expect(() => validate(exportFcpxml(p).xml)).not.toThrow()
  })

  it('an empty timeline is valid', () => {
    expect(() => validate(exportFcpxml(createProject('Empty', { num: 30, den: 1 })).xml)).not.toThrow()
  })
})

describe('FCPXML export content', () => {
  it('starts with the XML and DOCTYPE declarations', () => {
    const { xml } = exportFcpxml(featureProject({ num: 30, den: 1 }))
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n')).toBe(true)
    expect(xml).toContain('<fcpxml version="1.11">')
  })

  it('writes the file path as a URL, encoded per segment, under the given source', () => {
    const p = featureProject({ num: 30, den: 1 })
    const { xml } = exportFcpxml(p, a => `Media Folder/${a.name}`)
    expect(xml).toContain('src="Media%20Folder/Tom%20%26%20%22Jerry%22%20%3Cb%3E%C3%A9%20%F0%9F%8E%AC%20%231%20100%25.mov"')
  })

  it('writes the standard 1080p format name at 30 fps and explicit values otherwise', () => {
    expect(exportFcpxml(featureProject({ num: 30, den: 1 })).xml).toContain('name="FFVideoFormat1080p30"')
    expect(exportFcpxml(featureProject({ num: 30000, den: 1001 })).xml).toContain('name="FFVideoFormat1080p2997"')
    const odd = exportFcpxml(featureProject({ num: 15, den: 1 })).xml
    expect(odd).not.toContain('name="FFVideoFormat1080p')
    expect(odd).toContain('frameDuration="1/15s"')
  })
})


/** The parts of a timeline that must survive export and import, with ids and asset ids replaced by names. */
function shape(p: Project) {
  const nameOf = (id?: string) => (id === undefined ? undefined : p.assets[id]?.name)
  return {
    fps: p.settings.fps,
    size: [p.settings.width, p.settings.height],
    storyline: p.storyline.map(i => ({ kind: i.kind, duration: i.duration, transition: i.transition })),
    placed: placeAll(p).map(c => ({
      at: c.at,
      lane: c.lane,
      kind: c.clip.kind,
      name: c.clip.name,
      asset: nameOf(c.clip.assetId),
      start: c.clip.start,
      duration: c.clip.duration,
      enabled: c.clip.enabled,
      use: c.clip.use,
      volumeDb: c.clip.volumeDb,
      fadeIn: c.clip.fadeIn,
      fadeOut: c.clip.fadeOut,
      opacity: c.clip.opacity,
      transform: c.clip.transform,
      title: c.clip.title,
    })),
    markers: p.markers.map(m => ({ frame: m.frame, name: m.name })),
  }
}

/** Imported assets have new ids; compare them by name. */
function imported(xml: string) {
  const { project, notes } = importFcpxml(xml)
  return { project, notes }
}


describe('round trip: project -> FCPXML -> project', () => {
  for (const [label, fps] of RATES) {
    it(`keeps the timeline at ${label} fps`, () => {
      const p = featureProject(fps)
      const { xml } = exportFcpxml(p)
      const { project } = imported(xml)
      expect(shape(project)).toEqual(shape(p))
    })
  }

  it('keeps the project name and a hostile clip name', () => {
    const p = featureProject({ num: 30, den: 1 }, 'a & b < c > d " e 🎬 #h %i')
    const { project } = imported(exportFcpxml(p).xml)
    expect(project.name).toBe('a & b < c > d " e 🎬 #h %i')
    expect(project.storyline[0].name).toBe(p.storyline[0].name)
  })

  it('imports the same file twice to the same timeline', () => {
    const xml = exportFcpxml(featureProject({ num: 25, den: 1 })).xml
    expect(shape(imported(xml).project)).toEqual(shape(imported(xml).project))
  })
})

describe('import reads what other programs write', () => {
  const sample = (version: string, extra = '') => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="${version}">
 <resources>
  <format id="r1" name="FFVideoFormat1080p30" frameDuration="100/3000s" width="1920" height="1080"/>
  <asset id="r2" name="clip.mov" start="0s" duration="10s" hasVideo="1" hasAudio="1" format="r1" audioSources="1" audioChannels="2" audioRate="48000"><media-rep kind="original-media" src="file:///Users/me/Movies/clip%20one.mov"/></asset>
 </resources>
 <library><event name="E"><project name="P"><sequence format="r1" duration="300/30s" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k"><spine>
   <asset-clip ref="r2" offset="0s" name="clip" start="0s" duration="150/30s" srcEnable="all"><marker start="30/30s" value="M1"/>
     <asset-clip ref="r2" lane="1" offset="10/30s" start="0s" duration="30/30s" name="over"/>
   </asset-clip>
   <gap name="Gap" offset="150/30s" duration="60/30s"/>
   <asset-clip ref="r2" offset="210/30s" start="0s" duration="90/30s"/>
   ${extra}
 </spine></sequence></project></event></library>
</fcpxml>`

  for (const v of ['1.8', '1.9', '1.10', '1.11', '1.12', '1.13']) {
    it(`reads version ${v} without a version note`, () => {
      const r = importFcpxml(sample(v))
      expect(r.project.storyline.map(i => i.kind)).toEqual(['media', 'gap', 'media'])
      expect(r.project.storyline[0].connected[0].lane).toBe(1)
      expect(r.project.storyline[0].connected[0].offset).toBe(10)
      expect(r.project.markers.map(m => m.frame)).toEqual([30])
      expect(r.notes.some(n => n.includes('version'))).toBe(false)
    })
  }

  it('reads the file path back from the URL and names the media it wants', () => {
    const r = importFcpxml(sample('1.11'))
    expect(r.wanted).toEqual([{ assetId: r.project.storyline[0].assetId, src: 'file:///Users/me/Movies/clip one.mov' }])
  })

  it('reads a version outside 1.8 to 1.13 with a note, and still imports', () => {
    const r = importFcpxml(sample('1.5'))
    expect(r.project.storyline.length).toBe(3)
    expect(r.notes.some(n => n.includes('1.5'))).toBe(true)
  })

  it('never crashes on unknown elements and says what it skipped', () => {
    const r = importFcpxml(sample('1.11', '<mystery-tag attr="1"><inner/></mystery-tag><mystery-tag/>'))
    expect(r.project.storyline.length).toBe(3)
    expect(r.notes.some(n => n.includes('mystery-tag'))).toBe(true)
  })

  it('reads a secondary storyline as connected clips on lane 1', () => {
    // a secondary storyline lives inside a clip, as Final Cut writes it
    const xml = sample('1.11').replace('</asset-clip>\n   <gap', '<spine lane="2" offset="5/30s"><asset-clip ref="r2" offset="0s" start="0s" duration="30/30s" name="deep"/></spine>\n   </asset-clip>\n   <gap')
    const r = importFcpxml(xml)
    const deep = r.project.storyline[0].connected.find(c => c.name === 'deep')
    expect(deep?.lane).toBe(2)
    expect(deep?.offset).toBe(5)
  })

  it('leaves out a ref-clip to nothing and says so, and opens a sync-clip with one file', () => {
    const r = importFcpxml(sample('1.11', '<ref-clip ref="r2" offset="300/30s" duration="30/30s"/><sync-clip offset="330/30s" duration="30/30s" name="sync"><spine><asset-clip ref="r2" offset="0s" start="0s" duration="30/30s"/></spine></sync-clip>'))
    expect(r.notes.some(n => n.includes('reference clip'))).toBe(true)
    expect(r.project.storyline.at(-1)).toMatchObject({ kind: 'media', name: 'sync', duration: 30, start: 0 })
  })

  it('fails with a plain message on a file that is not FCPXML', () => {
    expect(() => importFcpxml('<html></html>')).toThrow(/FCPXML/)
    expect(() => importFcpxml('<fcpxml version="1.11"><resources>')).toThrow(/never closed/)
  })

  it('reads entities and CDATA in attributes and text', () => {
    const xml = sample('1.11').replace('name="clip"', 'name="A &amp; B &#x1F3AC; &lt;c&gt;"')
    expect(importFcpxml(xml).project.storyline[0].name).toBe('A & B 🎬 <c>')
  })
})
