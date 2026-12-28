/** Files as Final Cut itself writes them: timecodes that start at an hour, wrapped clips, secondary storylines, auditions. */
import { describe, expect, it } from 'vitest'
import { valueAt } from '../src/core/animate'
import { placeAll, projectDuration } from '../src/core/ops'
import type { Project } from '../src/core/types'
import { exportFcpxml, importFcpxml } from '../src/fcpxml'
import { filmOf, firstDifference, pictureAt } from './film'
import { canValidate, validate } from './fcpxml-support'

/** 30 fps. `cam` counts from 1000 s, as a camera with a running clock does. */
const file = (spine: string, { tcStart = '0s', media = '' } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.11">
 <resources>
  <format id="r1" frameDuration="1/30s" width="1920" height="1080"/>
  <asset id="r2" name="plain.mov" start="0s" duration="20s" hasVideo="1" hasAudio="1" format="r1" audioSources="1" audioChannels="2" audioRate="48000"><media-rep kind="original-media" src="file:///plain.mov"/></asset>
  <asset id="r3" name="cam.mov" start="1000s" duration="20s" hasVideo="1" hasAudio="1" format="r1" audioSources="1" audioChannels="2" audioRate="48000"><media-rep kind="original-media" src="file:///cam.mov"/></asset>
  <effect id="r4" name="Basic Title" uid=".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti"/>
  <effect id="r5" name="Cross Dissolve" uid="FxPlug:4731E73A-8DAC-4113-9A30-AE85B1761265"/>
  ${media}
 </resources>
 <library><event name="E"><project name="P"><sequence format="r1" duration="60s" tcStart="${tcStart}" tcFormat="NDF"><spine>
  ${spine}
 </spine></sequence></project></event></library>
</fcpxml>`
const read = (spine: string, more = {}) => {
  const xml = file(spine, more)
  if (canValidate) validate(xml)
  const r = importFcpxml(xml), p = r.project
  // What came in must also go out and come back the same.
  expect(firstDifference(filmOf(p), filmOf(importFcpxml(exportFcpxml(p).xml).project))).toBeNull()
  return { ...r, project: p }
}
const list = (p: Project) => placeAll(p).filter(c => c.clip.kind !== 'gap').map(c => `${c.clip.name} ${c.lane}:${c.at}+${c.clip.duration}@${c.clip.start}`)

describe('files from Final Cut', () => {
  it('a timeline that starts at one hour has no hour of black in front', () => {
    const { project: p } = read(`<asset-clip ref="r2" name="A" offset="3600s" duration="4s"><asset-clip ref="r2" name="C" lane="1" offset="1s" start="5s" duration="1s"/></asset-clip>
      <transition name="Cross Dissolve" offset="3603s" duration="2s"/>
      <asset-clip ref="r2" name="B" offset="3604s" start="2s" duration="3s"/>`, { tcStart: '3600s' })
    expect(list(p)).toEqual(['A 0:0+120@0', 'C 1:30+30@150', 'B 0:120+90@60'])
    expect(p.storyline[0].transition?.duration).toBe(60)
  })
  it('a camera file that counts from its own clock plays from the right place, with its keyframes and speed', () => {
    const { project: p } = read(`<asset-clip ref="r3" name="A" offset="0s" start="1002s" duration="4s">
        <adjust-blend amount="1"><param name="amount"><keyframeAnimation><keyframe time="1002s" value="0" curve="linear"/><keyframe time="1004s" value="1" curve="linear"/></keyframeAnimation></param></adjust-blend>
        <title ref="r4" name="T" lane="1" offset="1003s" start="3600s" duration="1s"/>
        <marker start="1003s" duration="1/30s" value="M"/>
      </asset-clip>
      <asset-clip ref="r3" name="B" offset="4s" start="1000s" duration="8s"><timeMap><timept time="1000s" value="1000s" interp="linear"/><timept time="1040s" value="1020s" interp="linear"/></timeMap></asset-clip>`)
    expect(list(p)).toEqual(['A 0:0+120@60', 'T 1:30+30@0', 'B 0:120+240@0'])
    expect(valueAt(p.storyline[0], 'opacity', 30)).toBeCloseTo(0.5)
    expect(p.markers.map(m => m.frame)).toEqual([30])
    expect(p.storyline[1].retime?.points).toEqual([{ at: 0, source: 0 }, { at: 1200, source: 600 }])
  })
  it('keyframes of a title, which Final Cut counts from an hour, stay on the title', () => {
    const { project: p } = read(`<gap name="Gap" offset="0s" start="3600s" duration="4s"><title ref="r4" name="T" lane="1" offset="3601s" start="3600s" duration="2s"><adjust-transform><param name="scale"><keyframeAnimation><keyframe time="3600s" value="1 1" curve="linear"/><keyframe time="3602s" value="2 2" curve="linear"/></keyframeAnimation></param></adjust-transform></title></gap>`)
    const t = p.storyline[0].connected[0]
    expect(t.offset).toBe(30)
    expect([0, 30, 59].map(f => Number(valueAt(t, 'scale', f).toFixed(2)))).toEqual([1, 1.5, 1.98])
  })
  it('a wrapped file is that file, picture and sound, from where the wrapper starts', () => {
    const { project: p, notes } = read(`<clip name="W" offset="0s" start="1003s" duration="2s"><adjust-volume amount="-6dB"/><video ref="r3" offset="1000s" start="1000s" duration="20s"><audio ref="r3" lane="-1" offset="1000s" start="1000s" duration="20s"/></video><title ref="r4" name="T" lane="1" offset="1004s" start="3600s" duration="1s"/></clip>
      <asset-clip ref="r2" name="Z" offset="2s" duration="1s"/>`)
    expect(list(p)).toEqual(['W 0:0+60@90', 'T 1:30+30@0', 'Z 0:60+30@0'])
    expect(p.storyline[0]).toMatchObject({ kind: 'media', use: 'all', volumeDb: -6 })
    expect(notes).toEqual([])
  })
  it('a trimmed synchronised clip shows its own part and moves nothing after it', () => {
    const { project: p } = read(`<asset-clip ref="r2" name="A" offset="0s" duration="2s"/>
      <sync-clip name="S" offset="2s" start="3s" duration="2s"><spine><asset-clip ref="r2" name="S1" offset="0s" duration="4s"/><asset-clip ref="r3" name="S2" offset="4s" start="1000s" duration="6s"/></spine></sync-clip>
      <asset-clip ref="r2" name="B" offset="4s" start="1s" duration="2s"/>`)
    expect(list(p)).toEqual(['A 0:0+60@0', 'S 0:60+60@90', 'B 0:120+60@30'])
    expect([pictureAt(p, 60), pictureAt(p, 90)]).toEqual(['plain.mov@90.000 1.000', 'cam.mov@0.000 1.000'])
  })
  it('a secondary storyline on a compound clip comes in, and a compound used twice stays one', () => {
    const media = `<media id="r6" name="Comp"><sequence format="r1" duration="4s" tcStart="3600s"><spine><asset-clip ref="r2" name="I" offset="3600s" duration="4s"/></spine></sequence></media>`
    const { project: p } = read(`<ref-clip ref="r6" name="C1" offset="0s" start="3601s" duration="2s"><spine lane="1" offset="3602s"><asset-clip ref="r2" name="S1" offset="0s" duration="1s"/><asset-clip ref="r2" name="S2" offset="1s" start="8s" duration="1s"/></spine></ref-clip>
      <ref-clip ref="r6" name="C2" offset="2s" start="3600s" duration="4s"/>`, { media })
    expect(list(p)).toEqual(['C1 0:0+60@30', 'S1 1:30+30@0', 'S2 1:60+30@240', 'C2 0:60+120@0'].sort((a, b) => list(p).indexOf(a) - list(p).indexOf(b)))
    expect(Object.keys(p.compounds!)).toHaveLength(1)
    expect(projectDuration(p)).toBe(180)
  })
  it('what hangs on a connected clip lies just over or under it', () => {
    const { project: p } = read(`<asset-clip ref="r2" name="A" offset="0s" duration="6s">
      <asset-clip ref="r2" name="B" lane="1" offset="1s" start="0s" duration="4s"><title ref="r4" name="over" lane="1" offset="1s" start="3600s" duration="1s"/><title ref="r4" name="under" lane="-1" offset="1s" start="3600s" duration="1s"/></asset-clip>
      <title ref="r4" name="top" lane="2" offset="1s" start="3600s" duration="4s"/></asset-clip>`)
    const order = placeAll(p).filter(c => c.lane > 0).sort((a, b) => a.lane - b.lane).map(c => c.clip.name)
    expect(order).toEqual(['under', 'B', 'over', 'top'])
  })
  it('an audition is its chosen clip', () => {
    const { project: p } = read(`<audition offset="0s"><asset-clip ref="r2" name="yes" start="1s" duration="2s"/><asset-clip ref="r2" name="no" duration="5s"/></audition><asset-clip ref="r2" name="B" offset="2s" duration="1s"/>`)
    expect(list(p)).toEqual(['yes 0:0+60@30', 'B 0:60+30@0'])
  })
  it('a dissolve with no spare source is made to fit, and the notes say so', () => {
    const { project: p, notes } = read(`<asset-clip ref="r2" name="A" offset="0s" duration="20s"/><transition name="Cross Dissolve" offset="19s" duration="2s"/><asset-clip ref="r2" name="B" offset="20s" start="2s" duration="3s"/>`)
    expect(p.storyline[0].transition).toBeUndefined()
    expect(notes.some(n => n.includes('made shorter or left out'))).toBe(true)
  })
})
