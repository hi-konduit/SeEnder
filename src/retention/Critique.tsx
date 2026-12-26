/** "Deep AI critique": opened and sent only by the user, with their own key. */
import { useEffect, useRef, useState } from 'react'
import { useEditor } from '../core/store'
import { askCritique, describeFilm, PROVIDERS, type Provider } from './critique'
import { measured, useLive } from './live'

const STORE = 'seender.critique'
interface Saved { provider: Provider; base: string; models: Partial<Record<Provider, string>>; keys: Record<string, string> }

function load(): Saved {
  const empty: Saved = { provider: 'anthropic', base: PROVIDERS.openai.base, models: {}, keys: {} }
  try { return { ...empty, ...JSON.parse(localStorage.getItem(STORE) ?? '{}') } } catch { return empty }
}
const store = (s: Saved) => { try { localStorage.setItem(STORE, JSON.stringify(s)) } catch { /* private window: keep it in memory */ } }

// Survives closing the panel, so a paid answer is not lost.
let lastAnswer = { project: '', text: '' }

export function Critique() {
  const { report, measuring } = useLive()
  const projectId = useEditor(s => s.project.id)
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useState(load)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [answer, setAnswer] = useState(lastAnswer.project === projectId ? lastAnswer.text : '')
  const running = useRef<AbortController>(null)
  useEffect(() => () => running.current?.abort(), [])

  const { provider } = saved
  const base = provider === 'openai' ? saved.base : ''
  // A key belongs to one address: changing the base URL never sends the old key to the new server.
  const slot = `${provider} ${base}`
  const key = saved.keys[slot] ?? ''
  const model = saved.models[provider] ?? ''
  const change = (patch: Partial<Saved>) => setSaved(s => {
    const next = { ...s, ...patch }
    store(next)
    return next
  })
  const forget = () => {
    const { [slot]: _gone, ...keys } = saved.keys
    change({ keys })
  }

  async function send() {
    const stop = new AbortController()
    running.current = stop
    setBusy(true)
    setError('')
    setAnswer('')
    try {
      const film = describeFilm(useEditor.getState().project, report, measured())
      const text = await askCritique({ provider, model, key, base }, film, stop.signal)
      lastAnswer = { project: projectId, text }
      setAnswer(text)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  if (!open) return (
    <div className="critique">
      <button type="button" onClick={() => setOpen(true)}>Deep AI critique…</button>
      {answer && <pre className="critique-answer">{answer}</pre>}
    </div>
  )
  return (
    <form className="critique" onSubmit={e => { e.preventDefault(); if (!busy) void send() }}>
      <strong>Deep AI critique (your own key)</strong>
      <label>Provider
        <select className="field" value={provider} disabled={busy} onChange={e => { setError(''); change({ provider: e.target.value as Provider }) }}>
          {Object.entries(PROVIDERS).map(([id, p]) => <option key={id} value={id}>{p.name}</option>)}
        </select>
      </label>
      {provider === 'openai' && <label>Base URL
        <input value={saved.base} disabled={busy} spellCheck={false} onChange={e => change({ base: e.target.value })} />
      </label>}
      <label>Model name
        <input value={model} disabled={busy} spellCheck={false} placeholder={`for example ${PROVIDERS[provider].example}`}
          onChange={e => change({ models: { ...saved.models, [provider]: e.target.value } })} />
      </label>
      <label>API key
        <input type="password" value={key} disabled={busy} autoComplete="off" spellCheck={false}
          onChange={e => change({ keys: { ...saved.keys, [slot]: e.target.value } })} />
      </label>
      <p className="retention-note">
        Your key is saved only in this browser. {key && <button type="button" disabled={busy} onClick={forget}>Forget key</button>}
      </p>
      <p>Send posts clip names, title text, times, measurements and grades (no video or sound) to {PROVIDERS[provider].name}, which may charge you.</p>
      <div className="critique-row">
        <button type="submit" className="primary" disabled={busy || measuring > 0}>{busy ? 'Waiting for the answer…' : 'Send'}</button>
        {busy && <button type="button" onClick={() => running.current?.abort()}>Cancel</button>}
      </div>
      {measuring > 0 && <p className="retention-status">Send works once measuring is done.</p>}
      {error && <p className="critique-error" role="alert">{error}</p>}
      {answer && <pre className="critique-answer" aria-live="polite">{answer}</pre>}
    </form>
  )
}
