import { describe, expect, it } from 'vitest'
import { applyCube, bake, cubeText, grade, isNeutral, LOOKS, NEUTRAL, parseCube, sample, type Rgb } from '../src/core/color'
import type { ExportOptions } from '../src/core/contracts'
import { groupClips, holdFrame, setKeys, setSpeed, speedRamp } from '../src/core/craft'
import * as ops from '../src/core/ops'
import type { Asset, ColorGrade, Project } from '../src/core/types'
import { toRgb } from '../src/media/exactFrame'
import { layersAt } from '../src/media/layers'
import { renderPlan } from '../src/platform/render-plan'

const asset = (id: string, kind: Asset['kind'] = 'video'): Asset =>
  ({ id, kind, name: `${id}.mp4`, path: `/m/${id}.mp4`, seconds: kind === 'image' ? 0 : 10, width: 3840, height: 2160, hasVideo: true, hasAudio: false, size: 1 })
const options: ExportOptions = { format: 'mp4', width: 1920, height: 1080, fps: { num: 30, den: 1 }, videoBitrate: 8e6, audioBitrate: 192e3 }

/** a(90) from source frame 30. */
function film(): { p: Project; id: string } {
  let p = ops.createProject('t')
  for (const x of [asset('a'), asset('s', 'image')]) p = ops.addAsset(p, x)
  p = ops.appendClips(p, [ops.clipFromAsset(p, p.assets.a, 30, 90)])
  return { p, id: p.storyline[0].id }
}
const grading = (patch: Partial<ColorGrade>): ColorGrade => ({ ...NEUTRAL, ...patch })

describe('layersAt', () => {
  it('reads animated place, size, turn and strength, with fades on top', () => {
    let { p, id } = film()
    p = setKeys(p, id, 'scale', [{ frame: 0, value: 1 }, { frame: 10, value: 2 }])
    p = setKeys(p, id, 'x', [{ frame: 0, value: 0 }, { frame: 10, value: 0.5 }])
    p = setKeys(p, id, 'opacity', [{ frame: 0, value: 0.8 }])
    p = ops.updateClip(p, id, { fadeIn: 10 })
    const [l] = layersAt(p, 5)
    expect([l.transform.scale, l.transform.x, l.opacity]).toEqual([1.5, 0.25, 0.4])
  })

  it('shows the frame of the file the speed asks for', () => {
    const { p, id } = film()
    const at = (q: Project, f: number) => layersAt(q, f)[0].sourceFrame
    expect(at(setSpeed(p, id, 2), 10)).toBe(30 + 20)
    const back = setSpeed(p, id, -1)
    expect(at(back, 0)).toBe(119)
    expect(at(back, 89)).toBe(30)
    const held = holdFrame(p, id, 10, 20)
    expect([at(held, 10), at(held, 29), at(held, 31)]).toEqual([40, 40, 41])
  })

  it('draws a compound as one layer with its own picture inside, and nested ones too', () => {
    let { p, id } = film()
    p = ops.connectClip(p, ops.titleClip(p, 'Hi', {}, 1), 40)
    const inner = groupClips(p, [id])
    const outer = groupClips(inner.project, [inner.id!])
    const q = ops.updateClip(outer.project, outer.id!, { opacity: 0.5, fadeIn: 10 })
    const [l] = layersAt(q, 45)
    expect([l.kind, l.opacity]).toEqual(['compound', 0.5])
    expect(l.inner!.map(x => x.kind)).toEqual(['compound'])
    expect(l.inner![0].inner!.map(x => [x.kind, x.sourceFrame])).toEqual([['video', 75], ['title', 0]])
  })

  it('shows offline media for a compound that is gone, and does not go round in one that holds itself', () => {
    const { p, id } = film()
    const grouped = groupClips(p, [id])
    expect(layersAt({ ...grouped.project, compounds: {} }, 0)[0].inner).toBeUndefined()
    const [key, compound] = Object.entries(grouped.project.compounds!)[0]
    const self = { ...grouped.project, compounds: { [key]: { ...compound, storyline: grouped.project.storyline } } }
    expect(layersAt(self, 0)[0].inner![0].inner).toBeUndefined()
  })
})

describe('render plan', () => {
  /** Where the plan says each frame of the film reads its file, in frames. */
  const read = (p: Project) => renderPlan(p, options).segments.flatMap(s =>
    Array.from({ length: s.frames }, (_, i) => s.layers[0].seconds * 30 + s.layers[0].rate * i))
  const seen = (p: Project) => Array.from({ length: ops.projectDuration(p) }, (_, f) => layersAt(p, f)[0].sourceFrame)

  it('breaks where the speed changes and reads the frames the viewer shows', () => {
    const { p, id } = film()
    const films = { ramp: speedRamp(p, id, 0.25, 4), hold: holdFrame(p, id, 30, 15), back: setSpeed(p, id, -2), slow: setSpeed(p, id, 0.3) }
    for (const [name, q] of Object.entries(films)) {
      const want = seen(q)
      read(q).forEach((got, f) => expect(got, `${name} ${f}`).toBeCloseTo(want[f], 4))
    }
    expect(renderPlan(films.hold, options).segments.map(s => [s.frames, s.layers[0].rate])).toEqual([[31, 1], [15, 0], [59, 1]])
  })

  it('takes a long reverse in short runs', () => {
    const { p, id } = film()
    const segments = renderPlan(setSpeed(p, id, -1), options).segments
    // 4K source: 200 MB hold 8 frames.
    expect(segments.every(s => s.frames <= 8 && (s.frames === 1 || s.layers[0].rate === -1))).toBe(true)
    expect(segments.length).toBeLessThan(14)
  })

  it('sends the place of every frame of an animated clip, and draws an animated title without it', () => {
    let { p, id } = film()
    p = setKeys(p, id, 'scale', [{ frame: 0, value: 1 }, { frame: 89, value: 2 }])
    p = ops.connectClip(p, ops.titleClip(p, 'Hi', {}, 1), 0)
    const title = p.storyline[0].connected[0].id
    p = setKeys(p, title, 'y', [{ frame: 0, value: -0.2 }, { frame: 29, value: 0.2 }])
    p = setKeys(p, title, 'scale', [{ frame: 0, value: 3 }])
    const plan = renderPlan(p, options)
    const [video, words] = plan.segments[0].layers
    expect([video.zoom, video.moves!.length, video.moves![0]]).toEqual([2, 30, [960, 540, 1, 0]])
    expect([words.zoom, words.moves![0][1]]).toEqual([3, 540 - 216])
    expect(plan.titles).toEqual([{ clip: title, transform: null, zoom: 3 }])
    const still = renderPlan(ops.updateClip(film().p, film().p.storyline[0].id, {}), options).segments[0].layers[0]
    expect(still.moves).toBeUndefined()
  })

  it('writes one cube for each colour setting and leaves neutral clips alone', () => {
    let { p, id } = film()
    expect(renderPlan(ops.updateClip(p, id, { color: NEUTRAL }), options).luts).toEqual([])
    p = ops.updateClip(p, id, { color: grading({ exposure: 1 }) })
    p = ops.connectClip(p, { ...ops.clipFromAsset(p, p.assets.a, 0, 30), color: grading({ exposure: 1 }) }, 0)
    const plan = renderPlan(p, options)
    expect(plan.luts.length).toBe(1)
    expect(plan.segments[0].layers.map(l => l.lut)).toEqual([0, 0])
    expect(plan.luts[0]).toContain('LUT_3D_SIZE 33')
  })

  it('nests the layers of a compound, speeds and all', () => {
    let { p, id } = film()
    p = setSpeed(p, id, 2)
    const g = groupClips(p, [id])
    const [outer] = renderPlan(g.project, options).segments[0].layers
    expect([outer.kind, outer.inner!.length, outer.inner![0].rate, outer.inner![0].seconds]).toEqual(['compound', 1, 2, 1])
    expect(() => renderPlan({ ...g.project, compounds: {} }, options)).toThrow('missing: Compound Clip')
  })
})

describe('colour', () => {
  const some: Rgb[] = [[0, 0, 0], [1, 1, 1], [0.5, 0.5, 0.5], [0.8, 0.4, 0.2], [0.123, 0.456, 0.789]]

  it('leaves a neutral picture exactly as it was', () => {
    expect(isNeutral(NEUTRAL)).toBe(true)
    expect(isNeutral(grading({ look: 'vivid', lookAmount: 0 }))).toBe(true)
    for (const c of some) {
      expect(grade(NEUTRAL, c)).toEqual(c)
      expect(grade(grading({ lookAmount: 0.3 }), c)).toEqual(c)
    }
  })

  it('does what its names say', () => {
    const mid: Rgb = [0.5, 0.4, 0.3]
    const sum = (c: Rgb) => c[0] + c[1] + c[2]
    expect(sum(grade(grading({ exposure: 1 }), mid))).toBeGreaterThan(sum(mid))
    const grey = grade(grading({ saturation: -1 }), mid)
    expect(grey[0]).toBeCloseTo(grey[2], 9)
    const warm = grade(grading({ temperature: 1 }), mid)
    expect(warm[0]).toBeGreaterThan(mid[0])
    expect(warm[2]).toBeLessThan(mid[2])
    expect(grade(grading({ tint: 1 }), mid)[1]).toBeLessThan(mid[1])
    expect(grade(grading({ contrast: 1 }), [0.25, 0.5, 0.75])).toEqual([0, 0.5, 1])
  })

  it('has eight looks that all change the picture and can be mixed in', () => {
    expect(LOOKS.length).toBe(8)
    const c: Rgb = [0.7, 0.5, 0.35]
    for (const { id } of LOOKS) {
      const full = grade(grading({ look: id }), c)
      expect(full.reduce((n, v, i) => n + Math.abs(v - c[i]), 0), id).toBeGreaterThan(0.03)
      grade(grading({ look: id, lookAmount: 0.5 }), c).forEach((v, i) => expect(v).toBeCloseTo((c[i] + full[i]) / 2, 9))
    }
  })

  it('bakes a cube that agrees with the function, and writes it for FFmpeg', () => {
    const color = grading({ exposure: 0.5, look: 'teal-orange' })
    const cube = bake(color)
    expect([cube.size, cube.data.length]).toEqual([33, 33 ** 3 * 3])
    for (const c of some) sample(cube, ...c).forEach((v, i) => expect(v).toBeCloseTo(grade(color, c)[i], 2))
    const lines = cubeText(color, undefined, 'x "y"').trim().split('\n')
    expect(lines.slice(0, 2)).toEqual(['TITLE "x  y "', 'LUT_3D_SIZE 33'])
    expect(lines.length).toBe(2 + 33 ** 3)
    const pixels = new Uint8ClampedArray([204, 128, 90, 255, 204, 128, 90, 0])
    applyCube(pixels, cube)
    grade(color, [204 / 255, 128 / 255, 90 / 255]).forEach((v, i) => expect(pixels[i] / 255).toBeCloseTo(v, 2))
    expect([...pixels.slice(4)]).toEqual([204, 128, 90, 0])
  })

  const negative = 'LUT_3D_SIZE 2\n' + Array.from({ length: 8 }, (_, i) => `${1 - (i % 2)} ${1 - ((i >> 1) % 2)} ${1 - (i >> 2)}`).join('\n')

  it('reads a .cube file and uses it instead of a look', () => {
    const lut = parseCube(`# made by hand\nTITLE "neg"\n${negative}\n`, 'Negative.cube')
    expect([lut.name, lut.size]).toEqual(['Negative', 2])
    const out = grade(grading({ lut: lut.id, look: 'vivid' }), [0.2, 0.5, 1], { [lut.id]: lut })
    out.forEach((v, i) => expect(v).toBeCloseTo([0.8, 0.5, 0][i], 4))
  })

  it('folds the input range of a .cube file into the table', () => {
    const lut = parseCube(`DOMAIN_MIN 0 0 0\nDOMAIN_MAX 2 2 2\n${negative}\n`, 'wide.cube')
    grade(grading({ lut: lut.id }), [1, 0.5, 0], { [lut.id]: lut }).forEach((v, i) => expect(v).toBeCloseTo([0.5, 0.75, 1][i], 4))
  })

  it('says in plain words what is wrong with a file', () => {
    expect(() => parseCube('LUT_1D_SIZE 2\n0 0 0\n1 1 1', 'a.cube')).toThrow('1D LUT')
    expect(() => parseCube('0 0 0', 'a.cube')).toThrow('no LUT_3D_SIZE')
    expect(() => parseCube('LUT_3D_SIZE 2\n0 0 0', 'a.cube')).toThrow('has 1 colours, but size 2 needs 8')
    expect(() => parseCube('LUT_3D_SIZE 2\n0 0', 'a.cube')).toThrow('line 2 is not three numbers')
    expect(() => parseCube('<html>', 'a.cube')).toThrow('a.cube')
  })
})

describe('video colours to RGB', () => {
  /** What a file stores for a colour, by the standard's own sums, and back through the matrix. */
  const round = (matrix: string, r: number, b: number, full: boolean, rgb: number[]) => {
    const m = toRgb(matrix, full)!, y = r * rgb[0] + (1 - r - b) * rgb[1] + b * rgb[2]
    const u = (rgb[2] - y) / (2 * (1 - b)), v = (rgb[0] - y) / (2 * (1 - r))
    const stored = full ? [y, u + 128 / 255, v + 128 / 255] : [(16 + 219 * y) / 255, (128 + 224 * u) / 255, (128 + 224 * v) / 255]
    return [0, 1, 2].map(c => m[c] * stored[0] + m[4 + c] * stored[1] + m[8 + c] * stored[2] + m[12 + c])
  }
  it('gives every colour back, in both ranges', () => {
    for (const [matrix, r, b] of [['bt709', 0.2126, 0.0722], ['smpte170m', 0.299, 0.114], ['bt470bg', 0.299, 0.114]] as const)
      for (const full of [false, true])
        for (const rgb of [[0, 0, 0], [1, 1, 1], [0.5, 0.5, 0.5], [0, 1, 0], [0.2, 0.8, 0.3], [1, 0, 0], [0, 0, 1]])
          round(matrix, r, b, full, rgb).forEach((x, i) => expect(x).toBeCloseTo(rgb[i], 5))
  })
  it('leaves HDR to the browser', () => {
    expect(toRgb('bt2020-ncl', false)).toBeNull()
    expect(toRgb(null, false)).toBeNull()
  })
})
