/** Heavy background work waits while the film plays or exports, so neither stutters. */
const reasons = new Set<string>()
const listeners = new Set<(held: boolean) => void>()

export function hold(reason: 'play' | 'preview' | 'export', on: boolean) {
  const before = reasons.size > 0
  if (on) reasons.add(reason)
  else reasons.delete(reason)
  const held = reasons.size > 0
  if (held !== before) for (const l of [...listeners]) l(held)
}

/** Calls `listener` now and at every change. Returns how to stop. */
export function watchGate(listener: (held: boolean) => void): () => void {
  listeners.add(listener)
  listener(reasons.size > 0)
  return () => void listeners.delete(listener)
}

/** Resolves when nothing holds the work back. */
export function gateOpen(signal?: AbortSignal): Promise<void> {
  return new Promise((ok, fail) => {
    let off = () => {}
    const stop = () => { off(); fail(signal!.reason) }
    if (signal?.aborted) return stop()
    signal?.addEventListener('abort', stop, { once: true })
    off = watchGate(held => {
      if (held) return
      signal?.removeEventListener('abort', stop)
      queueMicrotask(() => off())
      ok()
    })
  })
}
