import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { useEditor } from './core/store'
import { App } from './ui/App'
import './ui/theme.css'

// The end-to-end checks read and drive the real store in development builds.
if (import.meta.env.DEV) Object.assign(window, { editor: useEditor })

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
