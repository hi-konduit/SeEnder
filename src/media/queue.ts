/** Runs at most `limit` jobs at once. With `newestFirst`, what was asked for last (what is on screen now) goes first. */
export function queue(limit: number, newestFirst = false) {
  const waiting: (() => void)[] = []
  let running = 0
  const next = () => {
    if (running >= limit) return
    const job = newestFirst ? waiting.pop() : waiting.shift()
    job?.()
  }
  return <T>(work: () => Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    waiting.push(() => {
      running++
      work().then(resolve, reject).finally(() => { running--; next() })
    })
    next()
  })
}
