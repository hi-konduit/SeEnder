/** Puts a baked colour cube over a picture: on the graphics card with WebGL2, else pixel by pixel. */
import { applyCube, type Cube } from '../core/color'

const VERTEX = `#version 300 es
out vec2 at;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  at = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`
// The first and last colour of the cube sit in the middle of the first and last texel.
const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D picture;
uniform sampler3D cube;
uniform float size;
in vec2 at;
out vec4 colour;
void main() {
  vec4 c = texture(picture, at);
  vec3 to = texture(cube, c.rgb * ((size - 1.0) / size) + 0.5 / size).rgb;
  colour = vec4(to * c.a, c.a);
}`

const CUBES_KEPT = 8

function setUp() {
  const canvas = new OffscreenCanvas(1, 1)
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false })
  if (!gl) return null
  const program = gl.createProgram()
  for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, code)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null
  gl.useProgram(program)
  gl.uniform1i(gl.getUniformLocation(program, 'picture'), 0)
  gl.uniform1i(gl.getUniformLocation(program, 'cube'), 1)
  const picture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, picture)
  for (const side of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, side, gl.NEAREST)
  return { canvas, gl, picture, size: gl.getUniformLocation(program, 'size'), most: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, cubes: new Map<Cube, WebGLTexture>() }
}

let card: ReturnType<typeof setUp> | undefined

function onCard(source: OffscreenCanvas, cube: Cube): OffscreenCanvas | null {
  card ??= setUp()
  if (!card) return null
  const { canvas, gl, picture, cubes } = card
  const { width, height } = source
  if (gl.isContextLost()) { card = undefined; return null }
  if (Math.max(width, height) > card.most) return null

  gl.activeTexture(gl.TEXTURE1)
  const known = cubes.get(cube), table = known ?? gl.createTexture()
  if (known) cubes.delete(cube)
  gl.bindTexture(gl.TEXTURE_3D, table)
  // Kept in order of last use.
  cubes.set(cube, table)
  if (cubes.size > CUBES_KEPT) {
    const [old, texture] = cubes.entries().next().value!
    gl.deleteTexture(texture)
    cubes.delete(old)
  }
  // Never ask the card anything here: each answer waits until all its work is done, and this runs for every frame.
  if (!known) {
    const n = cube.size
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RGB16F, n, n, n)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, n, n, n, gl.RGB, gl.FLOAT, cube.data)
    for (const side of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, side, gl.LINEAR)
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, side, gl.CLAMP_TO_EDGE)
  }
  gl.uniform1f(card.size, cube.size)

  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height })
  gl.viewport(0, 0, width, height)
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, picture)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  return canvas
}

/** The graded picture, good until the next call. `source` may be changed. */
export function colorize(source: OffscreenCanvas, cube: Cube): OffscreenCanvas {
  const done = onCard(source, cube)
  if (done) return done
  const ctx = source.getContext('2d')!
  const pixels = ctx.getImageData(0, 0, source.width, source.height)
  applyCube(pixels.data, cube)
  ctx.putImageData(pixels, 0, 0)
  return source
}
