import { Viewer } from '../media'
import { EvalBar } from '../retention'
import { Timeline } from '../timeline'
import { Browser } from './Browser'
import { Inspector } from './Inspector'
import { Toolbar } from './Toolbar'

/** Final Cut's layout: browser, viewer and inspector on top, the timeline below. The eval bar stands beside the viewer. */
export function App() {
  return (
    <div className="app">
      <Toolbar />
      <main className="top">
        <Browser />
        <EvalBar />
        <Viewer />
        <Inspector />
      </main>
      <Timeline />
    </div>
  )
}
