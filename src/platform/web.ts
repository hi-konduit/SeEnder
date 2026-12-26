/** The browser host: media bytes in the private file system (OPFS), projects in IndexedDB. */
import type { Platform } from '../core/contracts'
import { newId } from '../core/ops'
import type { Asset, Id, Project } from '../core/types'
import { database } from '../media/idb'
import { createFile, readFile, removeFile } from '../media/opfs'
import { probe } from '../media/probe'
import { unusedMedia } from './unused-media'
import { makeLight, lightName, PROXIES, storeLight } from './web-light'
import { needsLight } from './needs-light'

const MEDIA = 'media'
const ACCEPT = 'video/*,audio/*,image/*,.mkv,.mov,.mp4,.m4v,.webm,.wav,.mp3,.m4a,.aac,.ogg,.flac'
/** The viewer shows these; a partly failed import still returns the files that worked. */
export const IMPORT_ERROR = 'seender-import-error'

interface Saved { id: Id; name: string; saved: number; project: Project }
const projects = database('seender', 'projects', 'id')

async function addOne(file: File): Promise<Asset> {
  const asset = await probe(file, newId())
  const writer = await createFile(MEDIA, asset.id)
  try {
    await writer.write(0, file)
    await writer.close()
  } catch (e) {
    await writer.abort()
    if ((e as Error).name === 'QuotaExceededError') throw new Error(`There is not enough free storage to import ${file.name}.`)
    throw new Error(`${file.name} could not be copied: ${(e as Error).message}`)
  }
  return asset
}

async function addFiles(files: File[]): Promise<Asset[]> {
  if (!files.length) return []
  // Ask the browser not to throw the imported media away when the disk runs low.
  void navigator.storage?.persist?.().catch(() => false)
  const added: Asset[] = []
  const errors: string[] = []
  for (const file of files) {
    try { added.push(await addOne(file)) }
    catch (e) { errors.push((e as Error).message) }
  }
  if (errors.length) {
    const message = errors.join('\n')
    window.dispatchEvent(new CustomEvent(IMPORT_ERROR, { detail: message }))
    if (!added.length) throw new Error(message)
  }
  return added
}

function chooseFiles(): Promise<File[]> {
  return new Promise(resolve => {
    const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true, accept: ACCEPT })
    input.style.display = 'none'
    const done = () => { input.remove(); resolve([...(input.files ?? [])]) }
    input.addEventListener('change', done, { once: true })
    input.addEventListener('cancel', done, { once: true })
    document.body.append(input)
    input.click()
  })
}

const urls = new Map<Id, string>()
const open = (asset: Asset): Promise<Blob | null> => readFile(MEDIA, asset.id)

type SavePicker = (o: { suggestedName: string }) => Promise<FileSystemFileHandle>

function download(name: string, data: Blob) {
  const url = URL.createObjectURL(data)
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export const web: Platform = {
  kind: 'web',
  openProxy: asset => readFile(PROXIES, lightName(asset.id)),
  storeProxy: (asset, data) => storeLight(asset.id, async write => write(0, data)),
  async makeProxy(asset, progress, signal) {
    const file = await open(asset)
    if (!file || !(await needsLight(asset, file))) return false
    await makeLight(asset, file, progress, signal)
    return true
  },
  pickMedia: async () => addFiles(await chooseFiles()),
  addFiles,
  open,
  async url(asset) {
    const known = urls.get(asset.id)
    if (known) return known
    const blob = await open(asset)
    if (!blob) return null
    const url = urls.get(asset.id) ?? URL.createObjectURL(blob)
    urls.set(asset.id, url)
    return url
  },
  async save(name, data) {
    const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker
    if (picker) {
      try {
        const handle = await picker.call(window, { suggestedName: name })
        await data.stream().pipeTo(await handle.createWritable())
        return handle.name
      } catch (e) {
        if ((e as Error).name === 'AbortError') return null
        // The picker needs a fresh click, which is gone after a long export: download instead.
        if ((e as Error).name !== 'SecurityError' && (e as Error).name !== 'NotAllowedError') throw new Error(`${name} could not be saved: ${(e as Error).message}`)
      }
    }
    download(name, data)
    return name
  },
  async storeProject(p) {
    await projects.put({ id: p.id, name: p.name, saved: Date.now(), project: p } satisfies Saved)
  },
  async listProjects() {
    const all = await projects.all<Saved>()
    return all.map(({ id, name, saved }) => ({ id, name, saved })).sort((a, b) => b.saved - a.saved)
  },
  loadProject: async id => (await projects.get<Saved>(id))?.project ?? null,
  async deleteProject(id, removed = []) {
    const all = await projects.all<Saved>()
    const gone = [...Object.values(all.find(s => s.id === id)?.project.assets ?? {}), ...removed]
    await projects.remove(id)
    for (const asset of unusedMedia(gone, all.filter(s => s.id !== id).map(s => s.project))) {
      await removeFile(MEDIA, asset)
      await removeFile(PROXIES, lightName(asset))
      const url = urls.get(asset)
      if (url) { URL.revokeObjectURL(url); urls.delete(asset) }
    }
  },
}
