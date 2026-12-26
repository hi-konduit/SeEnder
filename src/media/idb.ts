/** One IndexedDB database with one object store. */
export function database(name: string, store: string, keyPath: string) {
  let opening: Promise<IDBDatabase> | undefined
  const open = () => opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(store, { keyPath })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => { opening = undefined; reject(request.error) }
  })
  async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest): Promise<T> {
    const db = await open()
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode)
      const request = work(tx.objectStore(store))
      tx.oncomplete = () => resolve(request.result as T)
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Saving failed'))
    })
  }
  return {
    get: <T>(key: string) => run<T | undefined>('readonly', s => s.get(key)),
    all: <T>() => run<T[]>('readonly', s => s.getAll()),
    put: (value: unknown) => run<void>('readwrite', s => s.put(value)),
    remove: (key: string) => run<void>('readwrite', s => s.delete(key)),
  }
}
