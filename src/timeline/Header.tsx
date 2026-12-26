import { useMemo } from 'react'
import * as ops from '../core/ops'
import { useEditor, type Tool } from '../core/store'
import { timecode } from '../core/time'
import { sliderToZoom, zoomToSlider } from './math'
import { isMac, toggleDissolve } from './shortcuts'

const TOOLS: { tool: Tool; key: string; name: string; icon: string }[] = [
  { tool: 'select', key: 'A', name: 'Select', icon: 'M4 2l8 8H8.5l2 4-2 1-2-4L4 13.5z' },
  { tool: 'trim', key: 'T', name: 'Trim', icon: 'M3 2h4v1.5H4.5v9H7V14H3zM9 2h4v12H9v-1.5h2.5v-9H9z' },
  { tool: 'blade', key: 'B', name: 'Blade', icon: 'M3 13L11 2l2.500 1.500L8 10.500 6.500 9.700 5 14z' },
]

const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 16 16" width="14" height="14"><path d={d} fill="currentColor" /></svg>

/** Only this part follows the playhead, so playing does not redraw the timeline. */
function Times() {
  const project = useEditor(s => s.project)
  const playhead = useEditor(s => s.playhead)
  const total = useMemo(() => ops.projectDuration(project), [project])
  const { fps } = project.settings
  return <div className="tl-times"><b data-testid="timecode">{timecode(playhead, fps)}</b><span> / {timecode(total, fps)}</span></div>
}

export function Header({ onZoom, onFit, notice }: { onZoom: (ppf: number) => void; onFit: () => void; notice: (text: string) => void }) {
  const tool = useEditor(s => s.tool)
  const snapping = useEditor(s => s.snapping)
  const ppf = useEditor(s => s.pxPerFrame)
  const rate = useEditor(s => s.rate)
  return (
    <div className="tl-header">
      <div className="tl-tools">
        {TOOLS.map(t => (
          <button key={t.tool} className={tool === t.tool ? 'on' : ''} title={`${t.name} (${t.key})`} aria-label={t.name}
            onClick={e => { useEditor.getState().setTool(t.tool); e.currentTarget.blur() }}><Icon d={t.icon} /></button>
        ))}
      </div>
      <button className={snapping ? 'on' : ''} title="Snapping (N)" aria-label="Snapping" aria-pressed={snapping}
        onClick={e => { useEditor.getState().toggleSnapping(); e.currentTarget.blur() }}>
        <Icon d="M7.25 1h1.500v14h-1.500zM1 4l4.500 4L1 12zM15 4v8l-4.500-4z" />
      </button>
      <button title={`Cross dissolve (${isMac ? 'Option' : 'Alt'}+T)`} aria-label="Cross dissolve"
        onClick={e => { toggleDissolve(notice); e.currentTarget.blur() }}>
        <Icon d="M1 3l7 5-7 5zM15 3v10L8 8z" />
      </button>
      <span className="tl-rate">{rate && rate !== 1 ? `${rate}×` : ''}</span>
      <Times />
      <button title="Zoom to fit (Shift+Z)" onClick={e => { onFit(); e.currentTarget.blur() }}>Fit</button>
      <input type="range" aria-label="Zoom" min={0} max={1} step={0.001} value={zoomToSlider(ppf)}
        onChange={e => onZoom(sliderToZoom(+e.target.value))} onPointerUp={e => e.currentTarget.blur()} />
    </div>
  )
}
