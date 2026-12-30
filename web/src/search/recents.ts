import type { PlaceKind, Suggestion } from './types'

const KEY = 'hm.search.recent.v1'
export const MAX_RECENTS = 5

const KINDS: ReadonlySet<string> = new Set<PlaceKind>([
  'country', 'region', 'city', 'postcode', 'neighbourhood', 'street', 'address', 'poi', 'here',
])

const storage = (): Storage | null => {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

const valid = (s: unknown): s is Suggestion => {
  const x = s as Partial<Suggestion> | null
  return (
    !!x && typeof x.id === 'string' && typeof x.label === 'string' && typeof x.kind === 'string' && KINDS.has(x.kind) &&
    Number.isFinite(x.lat) && Number.isFinite(x.lon)
  )
}

export function loadRecents(): Suggestion[] {
  try {
    const raw = storage()?.getItem(KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(list) ? list.filter(valid).slice(0, MAX_RECENTS).map((s) => ({ ...s, source: 'recent' as const })) : []
  } catch {
    return []
  }
}

/** Remember a chosen place (most recent first, one entry per id). Returns the new list. */
export function addRecent(s: Suggestion): Suggestion[] {
  if (s.kind === 'here') return loadRecents()
  const stored: Suggestion = { ...s, source: 'recent' }
  const next = [stored, ...loadRecents().filter((r) => r.id !== s.id)].slice(0, MAX_RECENTS)
  try {
    storage()?.setItem(KEY, JSON.stringify(next))
  } catch {
    // private mode or a full quota: recents are a convenience only
  }
  return next
}

export function clearRecents(): void {
  try {
    storage()?.removeItem(KEY)
  } catch {
    // ignore
  }
}
