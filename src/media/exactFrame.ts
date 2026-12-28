/**
 * WebKit on Linux turns video into RGB with a quick, rough sum: white comes out as 253 and green up to 5 too dark. Its raw
 * frames are right, so there the graphics card does the sum here instead. Browsers that do it well keep their own way.
 */
import { VideoSample } from 'mediabunny'

const VERTEX = `#version 300 es
out vec2 at;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  at = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`
// Colour is stored at half size. Each colour sample sits on the left one of its two light samples, not between them.
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D light;
uniform sampler2D first;
uniform sampler2D second;
uniform bool pairs;
uniform vec2 size;
uniform mat4 sum;
in vec2 at;
out vec4 colour;
void main() {
  vec2 half_ = vec2(at.x * size.x + 0.5, at.y * size.y) / (2.0 * vec2(textureSize(first, 0)));
  vec2 uv = pairs ? texture(first, half_).rg : vec2(texture(first, half_).r, texture(second, half_).r);
  colour = vec4((sum * vec4(texture(light, at).r, uv, 1.0)).rgb, 1.0);
}`

/** How much of the light is red and blue, by the file's own label. Others (HDR) are left to the browser. */
const WEIGHTS: Record<string, [number, number]> = { bt709: [0.2126, 0.0722], smpte170m: [0.299, 0.114], bt470bg: [0.299, 0.114] }

/** Light and two colour values, 0..1 each, to RGB: a 4x4 matrix, column after column. Null for a label it does not know. */
export function toRgb(matrix: string | null, fullRange: boolean): number[] | null {
  const weights = WEIGHTS[matrix ?? '']
  if (!weights) return null
  const [r, b] = weights, g = 1 - r - b
  const y = fullRange ? 1 : 255 / 219, c = fullRange ? 1 : 255 / 224
  const black = fullRange ? 0 : 16 / 255, middle = 128 / 255
  const u = [0, (-2 * b * (1 - b)) / g * c, 2 * (1 - b) * c], v = [2 * (1 - r) * c, (-2 * r * (1 - r)) / g * c, 0]
  return [y, y, y, 0, ...u, 0, ...v, 0, ...[0, 1, 2].map(i => -black * y - middle * (u[i] + v[i])), 1]
}

/** Draws a white frame the browser's way. */
let rough: boolean | undefined
export function isRough(): boolean {
  if (rough !== undefined) return rough
  try {
    const n = 64, data = new Uint8Array(n * n * 1.5).fill(235, 0, n * n).fill(128, n * n)
    const frame = new VideoFrame(data, { format: 'I420', codedWidth: n, codedHeight: n, timestamp: 0, colorSpace: { matrix: 'bt709', primaries: 'bt709', transfer: 'bt709', fullRange: false } })
    const ctx = new OffscreenCanvas(n, n).getContext('2d')!
    ctx.drawImage(frame, 0, 0)
    frame.close()
    rough = ctx.getImageData(n / 2, n / 2, 1, 1).data.some(v => v < 254)
  } catch {
    rough = false
  }
  return rough
}

function setUp() {
  const canvas = new OffscreenCanvas(1, 1)
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false })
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
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  const planes = ['light', 'first', 'second'].map((name, i) => {
    gl.uniform1i(gl.getUniformLocation(program, name), i)
    const texture = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + i)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    for (const side of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, side, gl.LINEAR)
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE)
    return texture
  })
  const [pairs, size, sum] = ['pairs', 'size', 'sum'].map(name => gl.getUniformLocation(program, name))
  return { canvas, gl, planes, pairs, size, sum }
}

let card: ReturnType<typeof setUp> | undefined
let bytes = new Uint8Array(0)
/** One frame at a time: they share the card and the bytes. */
let turn: Promise<unknown> = Promise.resolve()

/** The same frame in exact RGB, for the caller to close; null when the browser's own way has to do. */
export function exactFrame(sample: VideoSample): Promise<VideoSample | null> {
  if (!isRough()) return Promise.resolve(null)
  const result = turn.then(() => convert(sample)).catch(() => null)
  turn = result
  return result
}

async function convert(sample: VideoSample): Promise<VideoSample | null> {
  const sum = toRgb(sample.colorSpace.matrix, sample.colorSpace.fullRange ?? false)
  const pairs = sample.format === 'NV12'
  if (!sum || (!pairs && sample.format !== 'I420')) return null
  if (card?.gl.isContextLost()) card = undefined
  card ??= setUp()
  if (!card) return null
  const { canvas, gl } = card
  const { width, height } = sample.visibleRect
  const w = sample.squarePixelWidth, h = sample.squarePixelHeight
  if (Math.max(width, height, w, h) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return null

  const need = sample.allocationSize()
  if (bytes.length < need) bytes = new Uint8Array(need)
  const layout = await sample.copyTo(bytes)
  const [cw, ch] = [Math.ceil(width / 2), Math.ceil(height / 2)]
  layout.forEach(({ offset, stride }, i) => {
    const two = i > 0 && pairs
    gl.activeTexture(gl.TEXTURE0 + i)
    gl.bindTexture(gl.TEXTURE_2D, card!.planes[i])
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, two ? stride / 2 : stride)
    gl.texImage2D(gl.TEXTURE_2D, 0, two ? gl.RG8 : gl.R8, i ? cw : width, i ? ch : height, 0, two ? gl.RG : gl.RED, gl.UNSIGNED_BYTE, bytes, offset)
  })
  gl.uniform1i(card.pairs, pairs ? 1 : 0)
  gl.uniform2f(card.size, width, height)
  gl.uniformMatrix4fv(card.sum, false, sum)
  if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h })
  gl.viewport(0, 0, w, h)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  if (gl.getError()) return null
  return new VideoSample(canvas, { timestamp: sample.timestamp, duration: sample.duration, rotation: sample.rotation, flip: sample.flip })
}
