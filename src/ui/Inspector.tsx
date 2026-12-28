import { useState } from 'react'
import { placeAll } from '../core/ops'
import { useEditor } from '../core/store'
import type { PlacedClip, Project } from '../core/types'
import { editSelected } from './actions'
import { canGrade } from './clipActions'
import { Icon } from './icons'
import { AudioPane } from './inspector/AudioPane'
import { ColorPane } from './inspector/ColorPane'
import { InfoPane } from './inspector/InfoPane'
import { ProjectSettings } from './inspector/ProjectSettings'
import type { SetClip } from './inspector/shared'
import { TextPane } from './inspector/TextPane'
import { VideoPane } from './inspector/VideoPane'
import { hideInspector, isNarrow, useUi } from './uiState'
import './Inspector.css'

type Tab = 'video' | 'color' | 'audio' | 'text' | 'info'

/** The right panel. With clips selected: their Video, Colour, Audio, Text and Info. With nothing selected: the project settings. */
export function Inspector() {
  const project = useEditor(s => s.project)
  const selection = useEditor(s => s.selection)
  const drawer = useUi(s => s.drawer)
  const hidden = useUi(s => s.inspectorHidden)
  const all = new Map(placeAll(project).map(c => [c.clip.id, c]))
  const clips = selection.map(id => all.get(id)).filter((c): c is PlacedClip => !!c)
  return (
    <section className={`inspector ${drawer === 'inspector' ? 'drawer-open' : ''} ${hidden ? 'closed' : ''}`} aria-label="Inspector">
      <div className="panel-head">
        <span>{clips.length ? (clips.length === 1 ? clips[0].clip.name : `${clips.length} clips`) : 'Project'}</span>
        <button className="icon-btn drawer-close" aria-label="Hide inspector" title="Hide this panel. The toolbar brings it back." onClick={() => (isNarrow() ? useUi.setState({ drawer: null }) : hideInspector(true))}>
          <Icon name="hide-panel" label="Hide inspector" />
        </button>
      </div>
      {clips.length ? <ClipInspector clips={clips} project={project} /> : <ProjectSettings project={project} />}
    </section>
  )
}

function ClipInspector({ clips, project }: { clips: PlacedClip[]; project: Project }) {
  const placed = clips[0]
  const first = placed.clip
  const sound = !!first.assetId && project.assets[first.assetId]?.kind === 'audio'
  const tabs: [Tab, string][] = first.kind === 'gap' ? [['info', 'Info']]
    : first.kind === 'title' ? [['text', 'Text'], ['video', 'Video'], ['info', 'Info']]
    : sound ? [['audio', 'Audio'], ['info', 'Info']]
    : [['video', 'Video'], ['color', 'Colour'], ['audio', 'Audio'], ['info', 'Info']]
  const [picked, setPicked] = useState<Tab | null>(null)
  const tab = tabs.find(t => t[0] === picked)?.[0] ?? tabs[0][0]
  const set: SetClip = (change, merge) => editSelected(change, merge)

  return (
    <>
      {clips.length > 1 && <div className="inspector-note dim">Changes apply to all {clips.length} selected clips. Values show the first one.</div>}
      <div className="seg tabs" aria-label="Inspector tabs">
        {tabs.map(([id, label]) => <button key={id} aria-pressed={tab === id} onClick={() => setPicked(id)}>{label}</button>)}
      </div>
      <div className="pane" key={`${first.id} ${tab}`}>
        {tab === 'video' && <VideoPane placed={placed} project={project} set={set} />}
        {tab === 'color' && canGrade(project, first) && <ColorPane clip={first} project={project} />}
        {tab === 'audio' && <AudioPane placed={placed} project={project} sound={sound} set={set} />}
        {tab === 'text' && first.title && <TextPane clip={first} set={set} />}
        {tab === 'info' && <InfoPane clip={first} project={project} />}
      </div>
    </>
  )
}
