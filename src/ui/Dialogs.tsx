import { BackupDialog } from '../backup/Panel'
import { useUi } from './uiState'
import { ExportDialog } from './Export'
import { XmlExportDialog, XmlImportDialog } from './Fcpxml'
import { ShortcutsDialog } from './Shortcuts'
import { UnusedDialog } from './Unused'

/** The one dialog that is open, if any. */
export function Dialogs() {
  const dialog = useUi(s => s.dialog)
  if (dialog === 'movie') return <ExportDialog />
  if (dialog === 'xml-export') return <XmlExportDialog />
  if (dialog === 'xml-import') return <XmlImportDialog />
  if (dialog === 'backup') return <BackupDialog />
  if (dialog === 'unused') return <UnusedDialog />
  if (dialog === 'shortcuts') return <ShortcutsDialog />
  return null
}
