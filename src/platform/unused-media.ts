import type { Asset, Id, Project } from '../core/types'

/** Of the media a deleted project had, what no other project uses: by id, or by a path into the copy made for it. */
export function unusedMedia(gone: Asset[], kept: Project[]): Id[] {
  const others = kept.flatMap(p => Object.values(p.assets))
  return [...new Set(gone.map(a => a.id))].filter(id =>
    !others.some(o => o.id === id || o.path?.replaceAll('\\', '/').includes(`/media/${id}/`)))
}

/** Every media id any of these projects needs a file of: its own, and ids in paths into copies. */
export function keptIds(projects: Project[]): Set<Id> {
  const assets = projects.flatMap(p => Object.values(p.assets))
  const inPaths = assets.flatMap(a => a.path?.replaceAll('\\', '/').match(/(?<=\/media\/)[^/]+(?=\/)/g) ?? [])
  return new Set([...assets.map(a => a.id), ...inPaths])
}
