/**
 * The browser's private file system (OPFS): imported media and the export being written live here.
 * Chrome and new Safari write with createWritable. Older Safari only has sync access handles, which work in a worker.
 */
export interface FileWriter {
  write(position: number, data: Uint8Array<ArrayBuffer> | Blob): Promise<void>
  close(): Promise<File>
  abort(): Promise<void>
}

export async function directory(name: string): Promise<FileSystemDirectoryHandle> {
  if (!navigator.storage?.getDirectory)
    throw new Error('This browser does not give SeEnder private storage. Leave private browsing, or update the browser.')
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(name, { create: true })
}

export async function readFile(dir: string, name: string): Promise<File | null> {
  try {
    return await (await (await directory(dir)).getFileHandle(name)).getFile()
  } catch (e) {
    if ((e as DOMException).name === 'NotFoundError') return null
    throw e
  }
}

export async function removeFile(dir: string, name: string) {
  await (await directory(dir)).removeEntry(name).catch(() => {})
}

export async function createFile(dir: string, name: string): Promise<FileWriter> {
  const folder = await directory(dir)
  const handle = await folder.getFileHandle(name, { create: true })
  const finished = () => handle.getFile()
  const remove = () => folder.removeEntry(name).catch(() => {})

  if (typeof handle.createWritable === 'function') {
    const stream = await handle.createWritable()
    return {
      write: (position, data) => stream.write({ type: 'write', position, data }),
      async close() { await stream.close(); return finished() },
      async abort() { await stream.abort().catch(() => {}); await remove() },
    }
  }

  const worker = new Worker(new URL('./opfs.worker.ts', import.meta.url), { type: 'module' })
  const waiting = new Map<number, { ok: () => void; fail: (e: Error) => void }>()
  let next = 0
  worker.onmessage = ({ data }: MessageEvent<{ id: number; error?: string; name?: string }>) => {
    const w = waiting.get(data.id)
    waiting.delete(data.id)
    if (data.error === undefined) w?.ok()
    else w?.fail(Object.assign(new Error(data.error), { name: data.name }))
  }
  worker.onerror = () => { for (const w of waiting.values()) w.fail(new Error('The file writer stopped.')); waiting.clear() }
  const call = (message: object) => new Promise<void>((ok, fail) => {
    const id = next++
    waiting.set(id, { ok, fail })
    worker.postMessage({ id, ...message })
  })
  await call({ type: 'open', dir, name })
  return {
    write: (position, data) => call({ type: 'write', position, data }),
    async close() { await call({ type: 'close' }); worker.terminate(); return finished() },
    async abort() { await call({ type: 'close' }).catch(() => {}); worker.terminate(); await remove() },
  }
}
