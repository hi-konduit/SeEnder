/** Writes one OPFS file through a sync access handle, for browsers without createWritable (older Safari). */
interface SyncHandle { write(data: Uint8Array, options: { at: number }): number; truncate(size: number): void; flush(): void; close(): void }
type Message = { id: number } & (
  | { type: 'open'; dir: string; name: string }
  | { type: 'write'; position: number; data: Uint8Array | Blob }
  | { type: 'close' }
)

const CHUNK = 4 * 1024 * 1024
let handle: SyncHandle | undefined

function put(data: Uint8Array, position: number) {
  const written = handle!.write(data, { at: position })
  if (written !== data.byteLength) throw new DOMException('Not all bytes were written', 'QuotaExceededError')
}

async function run(m: Message) {
  if (m.type === 'open') {
    const root = await navigator.storage.getDirectory()
    const dir = await root.getDirectoryHandle(m.dir, { create: true })
    const file = await dir.getFileHandle(m.name, { create: true })
    handle = await (file as unknown as { createSyncAccessHandle(): Promise<SyncHandle> }).createSyncAccessHandle()
    handle.truncate(0)
  } else if (m.type === 'write') {
    if (m.data instanceof Blob) {
      // In pieces, so that a long camera file never has to fit in memory.
      for (let at = 0; at < m.data.size; at += CHUNK) put(new Uint8Array(await m.data.slice(at, at + CHUNK).arrayBuffer()), m.position + at)
    } else put(m.data, m.position)
  } else {
    handle?.flush()
    handle?.close()
    handle = undefined
  }
}

let queue = Promise.resolve()
self.onmessage = ({ data }: MessageEvent<Message>) => {
  queue = queue.then(() => run(data)).then(
    () => self.postMessage({ id: data.id }),
    (e: Error) => self.postMessage({ id: data.id, error: e.message, name: e.name }),
  )
}
