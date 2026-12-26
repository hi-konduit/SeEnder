import { useUi } from './uiState'
import { ExportDialog } from './Export'
import { XmlExportDialog, XmlImportDialog } from './Fcpxml'

/** The one dialog that is open, if any. */
export function Dialogs() {
  const dialog = useUi(s => s.dialog)
  if (dialog === 'movie') return <ExportDialog />
  if (dialog === 'xml-export') return <XmlExportDialog />
  if (dialog === 'xml-import') return <XmlImportDialog />
  return null
}
