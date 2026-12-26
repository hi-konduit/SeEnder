import { useState } from 'react'
import { useCollab } from '../collab/state'
import { usedAssets } from '../core/craft'
import { useEditor } from '../core/store'
import { hasCopy, sweepCopies } from '../platform/copies'
import { messageOf, flushSave } from './autosave'
import { notify } from './actions'
import { sizeText } from './logic'
import { Modal } from './Modal'
import { useUi } from './uiState'

const items = (n: number) => `${n} unused ${n === 1 ? 'item' : 'items'}`

/** Take media no clip uses out of the project and delete the copies SeEnder made that no project uses. */
export function UnusedDialog() {
  const project = useEditor(s => s.project)
  const [busy, setBusy] = useState(false)
  const used = usedAssets(project)
  const unused = Object.values(project.assets).filter(a => !used.has(a.id))
  // Someone else can still undo and bring the media back, so a shared project keeps its files.
  const shared = useCollab(s => !!s.link)
  const close = () => useUi.setState({ dialog: null })

  const remove = async () => {
    setBusy(true)
    try {
      const copies = (await Promise.all(unused.map(hasCopy))).some(Boolean)
      const ids = unused.map(a => a.id)
      const ed = useEditor.getState()
      if (ids.length) ed.edit(p => ({ ...p, assets: Object.fromEntries(Object.entries(p.assets).filter(([id]) => !ids.includes(id))) }))
      if (shared) {
        useUi.setState({ selectedAsset: null, skim: null })
        notify(`Removed ${items(ids.length)}. The files stay on this computer while the project is shared.`)
        return close()
      }
      if (!(await flushSave())) throw new Error('The project could not be saved, so no files were deleted.')
      // Undo could bring back media whose copy is about to go.
      useEditor.setState({ past: [], future: [] })
      useUi.setState({ selectedAsset: null, skim: null })
      const freed = await sweepCopies(useEditor.getState().project, ids)
      const space = freed ? `${sizeText(freed)} came free.` : copies ? 'No space came free: other projects use those files.' : 'No space came free.'
      notify(ids.length ? `Removed ${items(ids.length)}. ${space}` : space)
    } catch (e) {
      notify(`Not finished: ${messageOf(e)}`)
    }
    close()
  }

  return (
    <Modal title="Remove unused media" onClose={close} width={440}
      footer={<><span className="grow" /><button className="btn" onClick={close}>Cancel</button>
        <button className="btn danger" disabled={busy} onClick={() => void remove()}>{busy ? 'Removing…' : 'Remove'}</button></>}>
      <p>{unused.length ? `${items(unused.length)} will be taken out of this project.` : 'Every item in this project is used.'}</p>
      {shared
        ? <p>It is taken out for everyone in the shared project. No files are deleted while you share it.</p>
        : <>
          <p>Copies SeEnder made that no project uses are deleted (dropped files and light copies). Files you picked from your disk are never deleted.</p>
          <p className="dim">This cannot be undone, and it empties the undo history.</p>
        </>}
    </Modal>
  )
}
