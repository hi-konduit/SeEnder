import type { Platform } from '../core/contracts'

const todo = () => { throw new Error('not built yet') }
export const web: Platform = {
  kind: 'web', pickMedia: todo, addFiles: todo, open: todo, url: todo, save: todo, storeProject: todo, listProjects: todo, loadProject: todo,
}
