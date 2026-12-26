/**
 * Hand-written files in the shape Final Cut writes (from the DTD, not captured from Final Cut itself):
 * position keys in percent of frame height, a timeMap on a conformed 25 fps clip whose first point is not 0,
 * a ref-clip with a start, and an element this app does not support.
 */
import { describe, expect, it } from 'vitest'
import { exportFcpxml, importFcpxml } from '../src/fcpxml'
import { canValidate, shape, validate } from './fcpxml-support'

const FINAL_CUT_SHAPED = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.11">
 <resources>
  <format id="r1" name="FFVideoFormat1080p30" frameDuration="100/3000s" width="1920" height="1080"/>
  <format id="r2" name="FFVideoFormat1080p25" frameDuration="100/2500s" width="1920" height="1080"/>
  <asset id="r3" name="Beach" uid="A1B2C3" start="0s" duration="60s" hasVideo="1" format="r2" hasAudio="1" videoSources="1" audioSources="1" audioChannels="2" audioRate="48000">
   <media-rep kind="original-media" src="file:///Users/me/Movies/Beach%20one.mov"/>
  </asset>
  <media id="r4" name="Dunes" uid="D4E5F6">
   <sequence format="r1" duration="6s" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
    <spine>
     <asset-clip ref="r3" offset="0s" name="Dune shot" start="0s" duration="3s" format="r1"/>
    </spine>
   </sequence>
  </media>
 </resources>
 <library>
  <event name="Shoot">
   <project name="Real edit">
    <sequence format="r1" duration="10s" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
     <spine>
      <asset-clip ref="r3" offset="0s" name="Beach" start="1s" duration="4s" format="r1" srcEnable="all">
       <conform-rate srcFrameRate="25" scaleEnabled="1"/>
       <timeMap>
        <timept time="0s" value="1s" interp="linear"/>
        <timept time="4s" value="3s" interp="linear"/>
       </timeMap>
       <adjust-transform position="0 0" scale="1 1" rotation="0">
        <param name="position">
         <keyframeAnimation>
          <keyframe time="0s" value="0 0" interp="linear" curve="linear"/>
          <keyframe time="2s" value="-10 5" interp="linear" curve="smooth"/>
         </keyframeAnimation>
        </param>
       </adjust-transform>
       <adjust-blend amount="1.0">
        <param name="amount">
         <keyframeAnimation>
          <keyframe time="0s" value="0" curve="linear"/>
          <keyframe time="2s" value="1" curve="smooth"/>
         </keyframeAnimation>
        </param>
       </adjust-blend>
       <adjust-rollingShutter amount="medium"/>
       <marker start="1s" duration="1/30s" value="Cue"/>
      </asset-clip>
      <ref-clip ref="r4" offset="4s" name="Dunes" start="1s" duration="3s" srcEnable="all"/>
      <gap name="Gap" offset="7s" duration="3s"/>
     </spine>
    </sequence>
   </project>
  </event>
 </library>
</fcpxml>
`

describe('a Final Cut-shaped file', () => {
  it('the hand-written fixture is itself DTD-valid', () => {
    if (!canValidate) return
    expect(() => validate(FINAL_CUT_SHAPED)).not.toThrow()
  })

  const r = importFcpxml(FINAL_CUT_SHAPED)
  const [beach, dunes, gap] = r.project.storyline

  it('reads the storyline in order, with the ref-clip and the gap', () => {
    expect(r.project.storyline.map(i => i.kind)).toEqual(['media', 'compound', 'gap'])
    expect(beach.name).toBe('Beach')
    expect(dunes.kind).toBe('compound')
    expect(gap.kind).toBe('gap')
  })

  it('reads a timeMap whose first point is not 0 (source starts at 1 s)', () => {
    expect(beach.retime).toBeDefined()
    expect(beach.retime!.points[0].source).toBeGreaterThan(0)
    expect(beach.retime!.points.length).toBe(2)
  })

  it('reads position keys in percent of frame height, as x and y', () => {
    // -10 % across and 5 % up, at 2 s of clip time (frames: 2 s at 30 fps = 60)
    const x = beach.keys?.x ?? []
    const y = beach.keys?.y ?? []
    expect(x.find(k => k.at === 60)?.value).toBeCloseTo(-0.1, 6)
    expect(y.find(k => k.at === 60)?.value).toBeCloseTo(-0.05, 6)
  })

  it('reads the opacity keys from adjust-blend', () => {
    expect(beach.keys?.opacity?.map(k => [k.at, k.value])).toEqual([[0, 0], [60, 1]])
  })

  it('reads the ref-clip with its start', () => {
    expect(dunes.start).toBe(30)
    expect(r.project.compounds && Object.keys(r.project.compounds).length).toBe(1)
  })

  it('warns about what it cannot carry and does not crash', () => {
    expect(r.notes.join(' ')).toMatch(/rollingShutter setting .* was not imported/)
  })

  it('a second round trip through SeEnder gives the same project', () => {
    const again = importFcpxml(exportFcpxml(r.project).xml)
    expect(shape(again.project)).toEqual(shape(r.project))
  })
})

describe('import never crashes on what it does not know', () => {
  it('an unknown element inside a clip is skipped with a note', () => {
    const xml = FINAL_CUT_SHAPED.replace('<gap name="Gap"', '<made-up-thing foo="1"/>\n      <gap name="Gap"')
    const r = importFcpxml(xml)
    expect(r.notes.join(' ')).toMatch(/made-up-thing/)
    expect(r.project.storyline.length).toBe(3)
  })

  it('a bad keyframe value is skipped, and the rest of the clip still comes in', () => {
    const xml = FINAL_CUT_SHAPED.replace('value="-10 5"', 'value="not a number"')
    const r = importFcpxml(xml)
    expect(r.project.storyline[0].name).toBe('Beach')
    expect(r.notes.length).toBeGreaterThan(0)
  })
})
