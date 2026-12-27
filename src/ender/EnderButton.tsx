import { lazy, Suspense, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../ui/icons'
import './ender.css'

const EnderPanel = lazy(() => import('./EnderPanel'))

/** The toolbar button that opens Ender. */
export function EnderButton() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="btn quiet tool ender-open" aria-label="Ender, the assistant" title="Ender: what is weak, and how to fix it" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Icon name="ender" /><span className="lbl">Ender</span><span className="short">Ender</span>
      </button>
      {open && createPortal(<Suspense fallback={null}><EnderPanel onClose={() => setOpen(false)} /></Suspense>, document.body)}
    </>
  )
}
