/** “Ask Ender”. A few requests work offline; with the user's own key a model can answer and propose named edits. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { placeAll } from '../core/ops'
import { useEditor } from '../core/store'
import { askCritique, describeFilm, PROVIDERS, type Provider } from '../retention/critique'
import { loadSaved, storeSaved, type Saved } from '../retention/keys'
import { measured, useLive } from '../retention/live'
import { signed } from '../retention/EvalBar'
import { check, duckMusic, explain, faster, MODEL_INSTRUCTIONS, readAnswer, understand, UNDERSTOOD, type Proposal } from './commands'
import { cutSpans, findDeadAir } from './deadair'
import type { Context } from './guard'
import { applyTo, type Done } from './EnderPanel'

export function AskBox({ context, busy, onDone, onFixBlunders }: { context: Context; busy: boolean; onDone: (d: Done) => void; onFixBlunders: () => void }) {
  const project = useEditor(s => s.project)
  const { report } = useLive()
  const [text, setText] = useState('')
  const [said, setSaid] = useState('')
  const [proposals, setProposals] = useState<Proposal[]>([])
  const [waiting, setWaiting] = useState(false)
  const [saved, setSaved] = useState(loadSaved)
  const running = useRef<AbortController>(null)
  useEffect(() => () => running.current?.abort(), [])
  useEffect(() => { setSaid(''); setProposals([]) }, [project.id])

  const { provider } = saved
  const base = provider === 'openai' ? saved.base : ''
  const slot = `${provider} ${base}`
  const key = saved.keys[slot] ?? ''
  const model = saved.models[provider] ?? ''
  const change = (patch: Partial<Saved>) => setSaved(s => {
    const next = { ...s, ...patch }
    storeSaved(next)
    return next
  })

  const checked = useMemo(() => (busy ? [] : proposals.flatMap(p => { const c = check(project, p, context); return c ? [{ ...c, model: p.model }] : [] })), [proposals, project, context, busy])

  /** A request answered here, with nothing sent anywhere. */
  function ask() {
    const request = understand(text)
    setProposals([])
    if (!request) return setSaid(`Without a model I only understand ${UNDERSTOOD}.`)
    if (request.kind === 'at') return setSaid(explain(project, report, { seconds: request.seconds }))
    if (request.kind === 'why') return setSaid(explain(project, report, { clipId: useEditor.getState().selection[0] }))
    if (busy) return setSaid('Still listening to your files. Ask again in a moment.')
    if (request.kind === 'blunders') { setSaid('Trying fixes. See above.'); return onFixBlunders() }
    const [does, apply, nothing] = request.kind === 'silences'
      ? ['Cut all dead air', (q: typeof project) => cutSpans(q, findDeadAir(q, context.ears, undefined, context.choices), context.ears, context.choices), 'I found no pauses to cut in the talking.']
      : request.kind === 'faster'
        ? ['Shorter pauses, and silent shots a quarter faster', (q: typeof project) => faster(q, context), 'There is nothing I can make faster without hurting the talking.']
        : ['Turn the music down while someone talks', (q: typeof project) => duckMusic(q, context), 'I found no music playing under a voice.']
    const result = apply(project)
    if (result === project) return setSaid(nothing)
    setSaid('')
    setProposals([{ does, apply, marks: [] }])
  }

  async function send() {
    const stop = new AbortController()
    running.current = stop
    setWaiting(true)
    setSaid('')
    setProposals([])
    const at = useEditor.getState().project
    const ids = placeAll(at).sort((a, b) => a.at - b.at || a.lane - b.lane).map(c => c.clip.id)
    try {
      const film = `${describeFilm(at, report, measured(), true)}\n\nThe person asks: ${text.trim() || 'What should I change?'}`
      const answer = await askCritique({ provider, model, key, base }, film, stop.signal, MODEL_INSTRUCTIONS)
      const read = readAnswer(answer, at, ids, context)
      setSaid([read.say, read.refused ? `(${read.refused} suggestion${read.refused === 1 ? '' : 's'} did not pass Ender's checks and ${read.refused === 1 ? 'was' : 'were'} left out.)` : ''].filter(Boolean).join('\n'))
      setProposals(read.proposals)
    } catch (e) {
      setSaid(e instanceof Error ? e.message : String(e))
    } finally {
      setWaiting(false)
    }
  }

  return (
    <section aria-label="Ask Ender">
      <h3>Ask Ender</h3>
      <form onSubmit={e => { e.preventDefault(); if (text.trim()) ask() }}>
        <input aria-label="Ask Ender" value={text} placeholder="cut the silences" maxLength={500} onChange={e => setText(e.target.value)} />
        <button type="submit">Ask</button>
      </form>
      {said && <p className="ender-said" aria-live="polite">{said}</p>}
      <ol className="ender-cards">
        {checked.map((c, i) => (
          <li key={i}>
            <p>{c.does}. <b className="ender-numbers">Score {signed(c.before)} → {signed(c.after)}</b></p>
            {c.warning && <p className="ender-warning">{c.warning}</p>}
            <div className="ender-row">
              {/* A model's idea that breaks a rule is shown, not offered. What the user typed themselves is theirs to decide. */}
              {(!c.warning || !c.model) && <button type="button" className="ender-primary"
                onClick={() => { if (applyTo(project, c.result)) { setProposals([]); onDone({ text: c.does, result: useEditor.getState().project }) } }}>Fix</button>}
            </div>
          </li>
        ))}
      </ol>
      <details>
        <summary>Use your own AI model (optional)</summary>
        <label>Provider
          <select value={provider} disabled={waiting} onChange={e => change({ provider: e.target.value as Provider })}>
            {Object.entries(PROVIDERS).map(([id, p]) => <option key={id} value={id}>{p.name}</option>)}
          </select>
        </label>
        {provider === 'openai' && <label>Base URL<input value={saved.base} disabled={waiting} spellCheck={false} onChange={e => change({ base: e.target.value })} /></label>}
        <label>Model name<input value={model} disabled={waiting} spellCheck={false} placeholder={`for example ${PROVIDERS[provider].example}`} onChange={e => change({ models: { ...saved.models, [provider]: e.target.value } })} /></label>
        <label>API key<input type="password" value={key} disabled={waiting} autoComplete="off" spellCheck={false} onChange={e => change({ keys: { ...saved.keys, [slot]: e.target.value } })} /></label>
        <p className="ender-note">Your key is saved only in this browser.</p>
      </details>
      {key && <>
        <p className="ender-note">Sending posts your question, clip names, title text, times, measurements and grades (never video or sound) to {PROVIDERS[provider].name}{provider === 'openai' ? ` at ${saved.base}` : ''}, which may charge you.</p>
        <div className="ender-row">
          <button type="button" disabled={waiting || busy || !project.storyline.length} onClick={() => void send()}>{waiting ? 'Waiting…' : `Ask ${PROVIDERS[provider].name}`}</button>
          {waiting && <button type="button" onClick={() => running.current?.abort()}>Cancel</button>}
        </div>
      </>}
    </section>
  )
}
