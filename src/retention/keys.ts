/** The user's own key and model, kept in this browser only. One place for every panel that can send. */
import { PROVIDERS, type Provider } from './critique'

const STORE = 'seender.critique'
/** `keys` is by provider and address: a key belongs to one address and is never sent to another. */
export interface Saved { provider: Provider; base: string; models: Partial<Record<Provider, string>>; keys: Record<string, string> }

export function loadSaved(): Saved {
  const empty: Saved = { provider: 'anthropic', base: PROVIDERS.openai.base, models: {}, keys: {} }
  try { return { ...empty, ...JSON.parse(localStorage.getItem(STORE) ?? '{}') } } catch { return empty }
}
export const storeSaved = (s: Saved) => { try { localStorage.setItem(STORE, JSON.stringify(s)) } catch { /* private window: keep it in memory */ } }
