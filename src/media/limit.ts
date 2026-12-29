/** Films that must stay under a size, in the browser and in the Linux app. */
import type { ExportOptions, ExportResult, Progress } from '../core/contracts'

/** How often a film that passes its limit is made again before it is kept as it is. */
const TRIES = 3

/** The file passed its limit; `heading` is the size the whole film was on its way to. */
export class TooBig extends Error {
  constructor(readonly heading: number) { super('The file is over its limit.') }
}

/**
 * What to try after a film came out too big. A small miss needs only fewer bits. After a big one the encoder was
 * already at its worst quality, as with heavy grain, and only fewer pixels help.
 */
export function smaller(o: ExportOptions, heading: number): ExportOptions {
  const share = (o.maxBytes! / heading) * 0.9
  const side = share > 0.7 ? 1 : Math.max(Math.sqrt(share), Math.min(1, 144 / Math.min(o.width, o.height)))
  const even = (n: number) => 2 * Math.round((n * side) / 2)
  return { ...o, width: even(o.width), height: even(o.height), videoBitrate: Math.max(100_000, Math.round(o.videoBitrate * Math.max(share, 0.5))) }
}

/** Makes the film with `make`, and again smaller each time it throws TooBig. The last try has no limit, so there is always a file. */
export async function underLimit(o: ExportOptions, progress: Progress, make: (o: ExportOptions) => Promise<ExportResult>): Promise<ExportResult> {
  let now = o
  for (let again = 0; ; again++) {
    try {
      const made = await make(again < TRIES ? now : { ...now, maxBytes: undefined })
      return now.width === o.width && now.height === o.height ? made : { ...made, shrunk: { width: now.width, height: now.height } }
    } catch (e) {
      if (!(e instanceof TooBig)) throw e
      now = smaller(now, e.heading)
      progress(0, 'Too big for the limit, trying again smaller')
    }
  }
}
