/** The files the app itself made (dropped media, light copies), on whichever host this is. */
import { invoke } from '@tauri-apps/api/core'
import { usedAssets } from '../core/craft'
import type { Asset, Id, Project } from '../core/types'
import { directory, removeFile } from '../media/opfs'
import type { Taken } from '../media/source'
import { lightFile, stillThere } from './desktop'
import { platform } from './index'
import { keptIds } from './unused-media'

const desktop = () => platform.kind === 'desktop'

/** Media the film uses whose original is missing while a light copy is here. */
export async function onlyLight(p: Project): Promise<Asset[]> {
  const out: Asset[] = []
  for (const id of usedAssets(p)) {
    const asset = p.assets[id]
    if (!asset || asset.kind !== 'video') continue
    const there = desktop() ? await stillThere(asset) : !!(await platform.open(asset))
    if (!there && (await platform.openProxy(asset))) out.push(asset)
  }
  return out
}

/** The project with those assets read from their light copies. Only for an export the user asked for this way. */
export async function withLight(p: Project, assets: Asset[]): Promise<Project> {
  const swapped: Record<Id, Taken> = {}
  for (const asset of assets)
    swapped[asset.id] = desktop() ? { ...asset, path: (await lightFile(asset.id))?.path ?? asset.path } : { ...asset, take: 'light' }
  return { ...p, assets: { ...p.assets, ...swapped } }
}

/** Whether removing this asset could delete a file the app made. */
export async function hasCopy(asset: Asset): Promise<boolean> {
  if (!desktop()) return true
  return !!asset.path?.replaceAll('\\', '/').includes(`/media/${asset.id}/`) || !!(await lightFile(asset.id))
}

type Folder = FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]> }

/**
 * Delete the copies no saved project uses. `removed`: just taken out, so deleted however new.
 * Returns the bytes freed. Files the user picked from disk are not in these folders.
 */
export async function sweepCopies(open: Project, removed: Id[]): Promise<number> {
  const all: Project[] = [open]
  for (const saved of await platform.listProjects()) {
    const p = await platform.loadProject(saved.id)
    // A project that cannot be read might use anything, so nothing is deleted.
    if (!p) throw new Error(`“${saved.name}” could not be read, so no files were deleted.`)
    all.push(p)
  }
  const keep = keptIds(all)
  if (desktop()) return invoke<number>('sweep_copies', { keep: [...keep], removed })
  let freed = 0
  for (const name of ['media', 'proxies']) {
    const folder = (await directory(name)) as Folder
    for await (const [file, handle] of folder.entries()) {
      const id = file.replace(/\..*$/, '')
      if (handle.kind !== 'file' || keep.has(id)) continue
      const found = await (handle as FileSystemFileHandle).getFile()
      // A file that has just appeared may belong to an import that is not saved yet.
      if (!removed.includes(id) && Date.now() - found.lastModified < 60_000) continue
      await removeFile(name, file)
      freed += found.size
    }
  }
  return freed
}
