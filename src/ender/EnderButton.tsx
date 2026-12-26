import { lazy, Suspense, useState } from 'react'
import { createPortal } from 'react-dom'
import './ender.css'

const EnderPanel = lazy(() => import('./EnderPanel'))

/** The toolbar button that opens Ender. */
export function EnderButton() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="btn ender-open" aria-label="Ender, the assistant" title="Ender: what is weak, and how to fix it" aria-expanded={open} onClick={() => setOpen(o => !o)}>Ender</button>
      {open && createPortal(<Suspense fallback={null}><EnderPanel onClose={() => setOpen(false)} /></Suspense>, document.body)}
    </>
  )
}
