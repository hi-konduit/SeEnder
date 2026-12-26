/**
 * Angelo's rule for the home connection: while he plays, media sent out of the home network stays at 1500 KB/s or less,
 * all of it together. The game check answers "0" when he is not playing; anything else, or nothing, means slow down.
 */
import net from 'node:net'

export const SLOW = 1500 * 1000

const home = new net.BlockList()
home.addSubnet('127.0.0.0', 8)
home.addSubnet('10.0.0.0', 8)
home.addSubnet('192.168.0.0', 16)
home.addSubnet('172.16.0.0', 12)
home.addAddress('::1', 'ipv6')
home.addSubnet('fc00::', 7, 'ipv6')

export function isHome(address = '') {
  const plain = address.replace(/^::ffff:(?=\d+\.)/, '').replace(/%.*$/, '')
  const family = net.isIP(plain)
  return family !== 0 && home.check(plain, family === 6 ? 'ipv6' : 'ipv4')
}

export class UploadLimit {
  /** `url` empty: no check and no limit. */
  constructor(url, rate = SLOW, every = 5000) {
    Object.assign(this, { url, rate, every, sending: 0, slow: true, next: 0, asked: null, timer: null })
  }

  async ask() {
    if (!this.url) return (this.slow = false)
    try {
      const r = await fetch(this.url, { signal: AbortSignal.timeout(500) })
      this.slow = !r.ok || (await r.text()).trim() !== '0'
    } catch {
      this.slow = true
    }
  }

  /** Call before the first byte of a transfer out, and end() after its last. */
  async begin() {
    if (this.sending++ === 0) {
      this.asked = this.ask()
      this.timer = setInterval(() => (this.asked = this.ask()), this.every)
    }
    await this.asked
  }

  end() {
    if (--this.sending === 0) clearInterval(this.timer)
  }

  /** Wait for this many bytes' turn. */
  async take(bytes) {
    if (!this.slow) return
    const now = performance.now()
    const turn = Math.max(this.next, now)
    this.next = turn + (bytes / this.rate) * 1000
    // Paid for before it goes, so the average never ends up above the limit.
    await new Promise(done => setTimeout(done, this.next - now))
  }
}

/** A token bucket: `allow` says whether this much more may pass now. */
export function bucket(perSecond, burst) {
  let left = burst, last = performance.now()
  return (amount = 1) => {
    const now = performance.now()
    left = Math.min(burst, left + ((now - last) / 1000) * perSecond)
    last = now
    if (left < amount) return false
    left -= amount
    return true
  }
}
