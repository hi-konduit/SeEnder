/** Ender: the score, what is weak with a fix for each, the dead air tool, pacing hints and the ask box. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useEditor } from '../core/store'
import { timecode, toFrames } from '../core/time'
import type { Id, Project } from '../core/types'
import { signed } from '../retention/EvalBar'
import { measured, useLive } from '../retention/live'
import { Icon } from '../ui/icons'
import { AskBox } from './AskBox'
import { cutSpans, DEAD_AIR, findDeadAir, type DeadAirSettings, type Span } from './deadair'
import { roleOf, type Choices } from './ears'
import type { Context } from './guard'
import { useEars } from './hearing'
import { findCards, fixAll, type Card } from './moves'
import { pacingTips } from './style'

/** Do the search a little at a time, so that typing, dragging and playback stay smooth. */
export function inSlices<T, P>(search: Generator<P, T>, progress: (p: P) => void, done: (t: T) => void): () => void {
  let timer = setTimeout(step, 0)
  function step() {
    const until = performance.now() + 12
    for (;;) {
      const next = search.next()
      if (next.done) return done(next.value)
      if (next.value !== undefined) progress(next.value)
      if (performance.now() > until) break
    }
    timer = setTimeout(step, 0)
  }
  return () => clearTimeout(timer)
}

export interface Done { text: string; result: Project }

/** One edit, one undo step, and only on the project it was worked out for. */
export function applyTo(base: Project, result: Project): boolean {
  if (useEditor.getState().project !== base) return false
  useEditor.getState().edit(() => result)
  return true
}

export const show = (clipId: Id | null, frame: number) => {
  const s = useEditor.getState()
  if (clipId) s.select([clipId])
  s.seek(frame)
}

export default function EnderPanel({ onClose }: { onClose: () => void }) {
  const project = useEditor(s => s.project)
  const { report, measuring, failed } = useLive()
  const { ears, waiting } = useEars(project, measuring)
  const [choices, setChoices] = useState<Choices>({})
  const context = useMemo<Context>(() => ({ analyses: { ...measured() }, ears, choices }), [ears, choices, measuring, report])
  const busy = measuring > 0 || waiting > 0

  const [found, setFound] = useState<{ base: Project; cards: Card[]; finished: boolean } | null>(null)
  const [done, setDone] = useState<Done | null>(null)
  const [fixing, setFixing] = useState(false)
  const [note, setNote] = useState('')
  const stopFix = useRef<() => void>(null)
  const panel = useRef<HTMLElement>(null)

  useEffect(() => {
    if (busy || !project.storyline.length) return
    let stop = () => {}
    const timer = setTimeout(() => {
      stop = inSlices(findCards(project, context),
        cards => { if (cards) setFound({ base: project, cards, finished: false }) },
        cards => setFound({ base: project, cards, finished: true }))
    }, 150)
    return () => { clearTimeout(timer); stop() }
  }, [project, context.ears, context.choices, busy])
  useEffect(() => () => stopFix.current?.(), [])
  useEffect(() => { panel.current?.focus() }, [])

  const fresh = found?.base === project
  // Cards for a clip that is gone leave at once; the others wait, switched off, until they are worked out again.
  const cards = found && project.storyline.length ? found.cards.filter(c => fresh || report.clips.some(g => g.clipId === c.clipId)) : []
  const blunders = cards.filter(c => c.mark === 'blunder' && c.edit)

  const fix = (card: Card) => {
    if (card.result && found && applyTo(found.base, card.result)) setDone({ text: card.edit!.does, result: useEditor.getState().project })
  }
  const fixBlunders = () => {
    const base = useEditor.getState().project
    setFixing(true)
    setNote('')
    stopFix.current = inSlices(fixAll(base, context), () => {}, fixed => {
      setFixing(false)
      if (!fixed.done.length) return setNote('No edit helps the blunders that are left. Read the cards for what to film or write.')
      if (!applyTo(base, fixed.project)) return setNote('The project changed while Ender was working, so nothing was changed. Try again.')
      const left = fixed.left ? ` ${fixed.left} ${fixed.left === 1 ? 'blunder needs' : 'blunders need'} new footage or words.` : ''
      setDone({ text: `${fixed.done.length} ${fixed.done.length === 1 ? 'fix' : 'fixes'}, score ${signed(fixed.before)} to ${signed(fixed.after)}.${left}`, result: useEditor.getState().project })
    })
  }

  return (
    <aside className="ender-panel" role="dialog" aria-label="Ender" tabIndex={-1} ref={panel}
      // Typing here must not play, cut or delete on the timeline. Undo and save still work.
      onKeyDown={e => { if (e.key === 'Escape') onClose(); else if (!e.ctrlKey && !e.metaKey) e.stopPropagation() }}>
      <header>
        <Icon name="ender" /><strong>Ender</strong>
        <span className="ender-score" data-testid="ender-score">{project.storyline.length ? `Score ${signed(report.eval)}` : ''}</span>
        <button type="button" className="ender-close" aria-label="Close Ender" onClick={onClose}>×</button>
      </header>
      <div className="ender-body">
        {!project.storyline.length ? <p>Put clips on the timeline, and Ender will look at them.</p> : <>
          <p className="ender-note">An estimate from pacing, motion and sound, not real viewers. Plus means people likely stay.</p>
          {busy && <p role="status">Watching and listening to your files…</p>}
          {failed > 0 && <p>{failed} {failed === 1 ? 'file' : 'files'} could not be measured, so Ender does not judge {failed === 1 ? 'it' : 'them'} fully.</p>}
          {done && (
            <div className="ender-done" role="status">
              <span>Fixed: {done.text}</span>
              <button type="button" disabled={done.result !== project} title={done.result !== project ? 'Edited since: use Undo in the toolbar' : undefined}
                onClick={() => { useEditor.getState().undo(); setDone(null) }}>Undo</button>
            </div>
          )}

          <section aria-label="What is weak">
            <h3>What is weak</h3>
            {blunders.length > 0 && <button type="button" className="ender-primary" disabled={!fresh || fixing} onClick={fixBlunders}>{fixing ? 'Fixing…' : 'Fix all blunders'}</button>}
            {note && <p role="status">{note}</p>}
            {!busy && !found?.finished && <p role="status">Trying edits…</p>}
            {!busy && fresh && found.finished && !cards.length && <p>No blunders or weak moments found.</p>}
            <ol className="ender-cards">
              {cards.map(card => (
                <li key={card.id} className={card.mark}>
                  <p className="ender-wrong">{card.wrong}</p>
                  {card.edit
                    ? <p>{card.edit.does}. <b className="ender-numbers">Score {signed(card.before)} → {signed(card.after)}</b></p>
                    : <p>No edit helps here. {card.advice}</p>}
                  <div className="ender-row">
                    <button type="button" onClick={() => show(card.clipId, card.at)}>Show me</button>
                    {card.edit && <button type="button" className="ender-primary" disabled={!fresh || fixing} onClick={() => fix(card)}>Fix</button>}
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <DeadAir context={context} busy={busy} onDone={setDone} choose={(id, talks) => setChoices(c => ({ ...c, [id]: talks }))} />
          <Tips project={project} />
        </>}
        <AskBox context={context} busy={busy} onDone={setDone} onFixBlunders={fixBlunders} />
      </div>
    </aside>
  )
}

function DeadAir({ context, busy, onDone, choose }: { context: Context; busy: boolean; onDone: (d: Done) => void; choose: (id: Id, talks: boolean) => void }) {
  const project = useEditor(s => s.project)
  const [settings, setSettings] = useState<DeadAirSettings>(DEAD_AIR)
  const spans = useMemo(() => (busy ? [] : findDeadAir(project, context.ears, settings, context.choices)), [project, context.ears, context.choices, settings, busy])
  const fps = project.settings.fps
  const sounds = Object.values(project.assets).filter(a => a.hasAudio && context.ears[a.id])
  const total = spans.reduce((n, s) => n + s.to - s.from, 0) / toFrames(1, fps)

  const cut = (which: Span[]) => {
    if (applyTo(project, cutSpans(project, which, context.ears, context.choices)))
      onDone({ text: `${which.length} ${which.length === 1 ? 'pause' : 'pauses'} cut.`, result: useEditor.getState().project })
  }
  const field = (label: string, key: keyof DeadAirSettings, min: number, max: number) => (
    <label>{label}
      <input type="number" min={min} max={max} step={0.05} value={settings[key]}
        onChange={e => { const v = e.target.valueAsNumber; if (v >= min && v <= max) setSettings(s => ({ ...s, [key]: v })) }} />
    </label>
  )

  return (
    <section aria-label="Dead air">
      <h3>Dead air</h3>
      {field('Shortest pause to cut (seconds)', 'shortestPause', 0.2, 10)}
      {field('Breath to keep at each side (seconds)', 'breath', 0.05, 2)}
      {!busy && !spans.length && <p>{sounds.length ? 'No pauses that long in the talking.' : 'There is no sound to listen to.'}</p>}
      {spans.length > 0 && <>
        <button type="button" className="ender-primary" onClick={() => cut(spans)}>Cut all dead air ({spans.length}, {total.toFixed(1)} s)</button>
        <ol className="ender-spans">
          {spans.map(s => (
            <li key={s.from} onMouseEnter={() => show(null, s.from)}>
              <button type="button" className="ender-time" onClick={() => show(null, s.from)}>{timecode(s.from, fps).slice(3)} · {((s.to - s.from) / toFrames(1, fps)).toFixed(1)} s</button>
              <button type="button" aria-label={`Cut the pause at ${timecode(s.from, fps).slice(3)}`} onClick={() => cut([s])}>Cut</button>
            </li>
          ))}
        </ol>
      </>}
      {sounds.length > 0 && (
        <details>
          <summary>Which sounds are talking?</summary>
          {sounds.map(a => {
            const role = roleOf(a, context.ears[a.id], context.choices?.[a.id])
            return (
              <label key={a.id} className="ender-check">
                <input type="checkbox" checked={role === 'voice'} onChange={e => choose(a.id, e.target.checked)} />
                {a.name}
              </label>
            )
          })}
        </details>
      )}
    </section>
  )
}

function Tips({ project }: { project: Project }) {
  const tips = useMemo(() => pacingTips(project), [project])
  if (!tips.length) return null
  return (
    <section aria-label="Pacing tips">
      <h3>Pacing tips</h3>
      <p className="ender-note">For calm, real-life videos. From one edit, so take them as hints.</p>
      <ul>{tips.map(t => <li key={t}>{t}</li>)}</ul>
    </section>
  )
}
