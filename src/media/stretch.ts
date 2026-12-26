/** Sound at another speed or backwards: reading a file along its new direction, and stretching it without changing pitch. */
import type { SoundReader, Stereo } from './sound'

/**
 * The file from `source` seconds on, forwards (1) or backwards (-1): sample m is `source + direction * m / rate`.
 * Read a second at a time and kept a little, so that a decoder is not sent back and forth.
 */
export class Along {
  private start = 0
  private data: Stereo = [new Float32Array(0), new Float32Array(0)]

  constructor(private file: SoundReader, private source: number, private direction: number, private rate: number) {}

  /** Samples [from, to). Good until the next call. */
  async get(from: number, to: number): Promise<Stereo> {
    if (from < this.start || from > this.start + this.data[0].length) {
      this.start = from
      this.data = [new Float32Array(0), new Float32Array(0)]
    }
    const old = from - this.start - Math.round(this.rate / 5)
    while (this.start + this.data[0].length < to) {
      const at = this.start + this.data[0].length
      const piece: Stereo = [new Float32Array(this.rate), new Float32Array(this.rate)]
      const first = this.direction > 0 ? at : -(at + this.rate - 1)
      await this.file.read(this.source + first / this.rate, this.rate, piece)
      if (this.direction < 0) for (const channel of piece) channel.reverse()
      this.data = this.data.map((kept, c) => {
        const joined = new Float32Array(kept.length + this.rate)
        joined.set(kept)
        joined.set(piece[c], kept.length)
        return joined
      }) as Stereo
    }
    if (old > 0) {
      this.data = [this.data[0].subarray(old), this.data[1].subarray(old)] as Stereo
      this.start += old
    }
    return [this.data[0].subarray(from - this.start, to - this.start), this.data[1].subarray(from - this.start, to - this.start)] as Stereo
  }
}

/**
 * WSOLA: the output is made of 40 ms grains of the input, half overlapping, taken `speed` times as far apart. Each
 * grain is moved by up to 10 ms to where it best continues the one before, so that waves line up. Where a grain should
 * be is worked out from the output time alone, so a long stretch cannot drift.
 */
export class Stretch {
  private readonly hop: number
  private readonly reach: number
  /** The hop held in `out`, and where its grain was taken from. */
  private j = NaN
  private taken = 0
  private out: Stereo
  private rise: Float32Array

  constructor(private input: Along, private speed: number, rate: number) {
    this.hop = Math.round(rate * 0.02)
    this.reach = Math.round(rate * 0.01)
    this.out = [new Float32Array(this.hop), new Float32Array(this.hop)]
    this.rise = Float32Array.from({ length: this.hop }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / (2 * this.hop)) ** 2)
  }

  /** Output samples from number `first` on. */
  async read(first: number, into: Stereo) {
    for (let done = 0; done < into[0].length;) {
      const j = Math.floor((first + done) / this.hop)
      if (j !== this.j) await this.make(j)
      const skip = first + done - j * this.hop
      const count = Math.min(this.hop - skip, into[0].length - done)
      for (const c of [0, 1]) into[c].set(this.out[c].subarray(skip, skip + count), done)
      done += count
    }
  }

  private async make(j: number) {
    const { hop, reach, speed, rise } = this
    // After a jump the grain before is taken to have been where it should.
    const carry = (j === this.j + 1 ? this.taken : Math.round(j * hop * speed) - hop) + hop
    // The middle of a grain is where its output time says.
    const nominal = Math.round((j + 1) * hop * speed) - hop
    const low = Math.min(carry, nominal - reach)
    const [left, right] = await this.input.get(low, Math.max(carry, nominal + reach) + hop)
    const likeness = (at: number) => {
      let same = 0, power = 1e-9
      for (let i = 0; i < hop; i += 2) {
        const a = left[at - low + i] + right[at - low + i]
        same += a * (left[carry - low + i] + right[carry - low + i])
        power += a * a
      }
      return same / Math.sqrt(power)
    }
    let best = nominal, most = likeness(nominal)
    const tryAt = (at: number) => {
      const found = likeness(at)
      if (found > most) { most = found; best = at }
    }
    for (let d = -reach; d <= reach; d += 4) tryAt(nominal + d)
    const rough = best
    for (let d = -3; d <= 3; d++) if (Math.abs(rough + d - nominal) <= reach) tryAt(rough + d)
    for (const [c, data] of [left, right].entries())
      for (let i = 0; i < hop; i++) this.out[c][i] = data[carry - low + i] * (1 - rise[i]) + data[best - low + i] * rise[i]
    this.taken = best
    this.j = j
  }
}
