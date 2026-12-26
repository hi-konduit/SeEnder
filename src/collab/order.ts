/** Order keys: strings that sort, with room between any two, so a move changes one clip and nothing else. */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const BASE = DIGITS.length

/** A key after `a` and before `b`; either may be missing. The random tail keeps two people's keys apart. Keys never end in "0". */
export function between(a = '', b?: string): string {
  let out = ''
  let upper = b
  for (let i = 0; ; i++) {
    const low = i < a.length ? DIGITS.indexOf(a[i]) : 0
    const high = upper !== undefined && i < upper.length ? DIGITS.indexOf(upper[i]) : BASE
    if (high - low > 1) return out + DIGITS[(low + high) >> 1] + DIGITS[1 + Math.floor(Math.random() * (BASE - 1))]
    out += DIGITS[low]
    // Below b already: from here on only a sets the floor.
    if (high > low) upper = undefined
  }
}

/** Keys for a list in its new order: as many old ones as still rise are kept, the others are made in between. */
export function reorder(old: (string | undefined)[]): string[] {
  // Longest strictly rising run of the old keys.
  const tails: number[] = []
  const before: number[] = []
  old.forEach((key, i) => {
    if (key === undefined) return
    let lo = 0, hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (old[tails[mid]]! < key) lo = mid + 1; else hi = mid
    }
    before[i] = lo ? tails[lo - 1] : -1
    tails[lo] = i
  })
  const keep = new Set<number>()
  for (let i = tails.at(-1) ?? -1; i >= 0; i = before[i]) keep.add(i)
  const out: string[] = []
  let next = 0
  for (let i = 0; i < old.length; i++) {
    if (keep.has(i)) { out.push(old[i]!); continue }
    while (next <= i || (next < old.length && !keep.has(next))) next++
    out.push(between(out[i - 1], old[next]))
  }
  return out
}
