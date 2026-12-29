import { useMemo } from 'react'
import * as ops from '../core/ops'
import { soloIn, useSolo } from '../core/solo'
import { useEditor, type Tool } from '../core/store'
import { timecode } from '../core/time'
import { useControls } from '../ui/controlState'
import { Icon, type IconName } from '../ui/icons'
import { sliderToZoom, zoomToSlider } from './math'
import { isMac, toggleDissolve } from './shortcuts'

const TOOLS: { tool: Tool; key: string; name: string; icon: IconName }[] = [
  { tool: 'select', key: 'A', name: 'Select', icon: 'select' },
  { tool: 'trim', key: 'T', name: 'Trim', icon: 'trim' },
  { tool: 'blade', key: 'B', name: 'Blade', icon: 'blade' },
]

/** The name and length, as over Final Cut's timeline. The playhead's time stands under the viewer. */
function Title() {
  const project = useEditor(s => s.project)
  const total = useMemo(() => ops.projectDuration(project), [project])
  return <div className="tl-heading"><b>{project.name}</b><span>{timecode(total, project.settings.fps)}</span></div>
}

/** Only there while some clips are heard alone, so that nobody wonders where the other sounds are. */
function Solo() {
  const ids = useSolo(s => s.ids)
  const count = useEditor(s => soloIn(s.project, ids).length)
  if (!count) return null
  return (
    <button className="tl-solo on" title={`Only ${count === 1 ? 'one clip is' : `${count} clips are`} heard. Click to hear everything.`} aria-label="Solo is on: hear everything"
      onClick={e => { e.currentTarget.blur(); useSolo.setState({ ids: [] }) }}>Solo<Icon name="close" width={16} height={16} /></button>
  )
}

interface Props {
  onZoom: (ppf: number) => void
  onFit: () => void
  notice: (text: string) => void
  /** The zoom that shows the whole film: the slider's left end. */
  least: number | null
}

export function Header({ onZoom, onFit, notice, least }: Props) {
  const tool = useEditor(s => s.tool)
  const snapping = useEditor(s => s.snapping)
  const ppf = useEditor(s => s.pxPerFrame)
  const rate = useEditor(s => s.rate)
  return (
    <div className="tl-header">
      <div className="tl-tools">
        {TOOLS.map(t => (
          <button key={t.tool} className={tool === t.tool ? 'on' : ''} title={`${t.name} (${t.key})`} aria-label={t.name}
            onClick={e => { useEditor.getState().setTool(t.tool); e.currentTarget.blur() }}><Icon name={t.icon} /></button>
        ))}
      </div>
      <button className={snapping ? 'on' : ''} title="Snapping (N)" aria-label="Snapping" aria-pressed={snapping}
        onClick={e => { useEditor.getState().toggleSnapping(); e.currentTarget.blur() }}>
        <Icon name="magnet" />
      </button>
      <button title={`Cross dissolve (${isMac ? 'Option' : 'Alt'}+T)`} aria-label="Cross dissolve"
        onClick={e => { toggleDissolve(notice); e.currentTarget.blur() }}>
        <Icon name="dissolve" />
      </button>
      <button title={`Speed (${isMac ? 'Command' : 'Ctrl'}+R)`} aria-label="Speed menu" aria-haspopup="menu"
        onClick={e => {
          const r = e.currentTarget.getBoundingClientRect()
          e.currentTarget.blur()
          if (!useEditor.getState().selection.length) return notice('Select a clip to change its speed')
          useControls.setState({ menu: { kind: 'speed', x: r.left, y: r.bottom + 2 } })
        }}>
        <Icon name="speed" />
      </button>
      <span className="tl-rate">{rate && rate !== 1 ? `${rate}×` : ''}</span>
      <Solo />
      <Title />
      <button className="tl-fit" title="Zoom to fit (Shift+Z)" onClick={e => { onFit(); e.currentTarget.blur() }}>Fit</button>
      <input type="range" aria-label="Zoom" min={least ? Math.max(0, Math.min(0.9, zoomToSlider(least))) : 0} max={1} step={0.001} value={zoomToSlider(ppf)}
        onChange={e => onZoom(sliderToZoom(+e.target.value))} onPointerUp={e => e.currentTarget.blur()} />
    </div>
  )
}
