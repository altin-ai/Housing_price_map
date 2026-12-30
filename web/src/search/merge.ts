import { distanceKm, proximityBonus } from './geo'
import { norm, osa, tokens, tokensMatch } from './normalize'
import type { Candidate, MatchClass, PlaceKind, SearchContext, Suggestion } from './types'

export const MAX_ROWS = 8

/** Rows of one kind allowed before the remaining slots are filled in plain rank order. */
const QUOTA: Record<PlaceKind, number> = {
  country: 2, region: 2, city: 4, postcode: 2, neighbourhood: 3, street: 3, address: 3, poi: 3, here: 0,
}

/** What a remote result of each kind is worth next to a local one (local scores use log10(population)). */
const KIND_BASE: Record<PlaceKind, number> = {
  country: 6.2, region: 5.6, city: 5.4, postcode: 4.6, neighbourhood: 4.4, street: 4.0, address: 4.0, poi: 3.6, here: 0,
}
const CLASS_BONUS = [0, 0.9, 1.6, 3] as const

export function classify(query: string, s: Suggestion): { cls: MatchClass; dist?: number } {
  const qn = norm(query)
  const ln = norm(s.label)
  if (!qn) return { cls: 0 }
  if (ln === qn) return { cls: 3 }
  if (ln.startsWith(qn)) return { cls: 2 }
  const qts = tokens(query)
  if (tokensMatch(qts, ln)) return { cls: 1 }
  if (s.detail && tokensMatch(qts, `${ln} ${norm(s.detail)}`)) return { cls: 1 }
  return { cls: 0, dist: osa(qn, ln, 4) }
}

/** Score remote (Photon / Nominatim) suggestions, given in the provider's own rank order. */
export function scoreExternal(query: string, ctx: SearchContext, items: Suggestion[]): Candidate[] {
  return items.map((s, rank) => {
    const { cls, dist } = classify(query, s)
    const score =
      CLASS_BONUS[cls] +
      KIND_BASE[s.kind] -
      rank * 0.12 -
      (cls === 0 ? Math.min(dist ?? 4, 4) * 0.4 : 0) +
      proximityBonus(ctx, s.lat, s.lon) +
      (ctx.country && s.country === ctx.country ? 0.4 : 0)
    return { s, score, cls, norm: norm(s.label), dist }
  })
}

const AREA = new Set<PlaceKind>(['country', 'region', 'city', 'neighbourhood'])

/** Same place seen twice: same normalised name and close together (areas are given a looser radius). */
export function isDuplicate(a: Suggestion, b: Suggestion): boolean {
  if (norm(a.label) !== norm(b.label)) return false
  if (a.kind === 'country' || b.kind === 'country') {
    if (a.kind === b.kind) return !a.country || !b.country || a.country === b.country
    // a country row stands for the city of the same name inside it (Singapore, Monaco, Luxembourg)
    const other = a.kind === 'country' ? b : a
    return (!a.country || !b.country || a.country === b.country) && (other.kind === 'city' || other.kind === 'region')
  }
  const d = distanceKm(a.lat, a.lon, b.lat, b.lon)
  if (a.kind === 'postcode' || b.kind === 'postcode') return a.kind === b.kind && d < 15
  if (AREA.has(a.kind) && AREA.has(b.kind)) {
    if (a.kind === 'region' && b.kind === 'region') return d < 150
    if (a.kind === 'region' || b.kind === 'region') return d < 60
    return d < 12
  }
  return d < 5
}

/** Keep the first (highest-ranked) of each duplicate group; the survivor inherits a bbox it lacks. */
export function dedupe(sorted: Candidate[]): Candidate[] {
  const out: Candidate[] = []
  for (const c of sorted) {
    const twin = out.find((o) => isDuplicate(o.s, c.s))
    if (!twin) {
      out.push(c)
      continue
    }
    if (!twin.s.bbox && c.s.bbox && twin.s.kind === c.s.kind) twin.s = { ...twin.s, bbox: c.s.bbox, zoom: undefined }
    if (!twin.s.country && c.s.country) twin.s = { ...twin.s, country: c.s.country }
  }
  return out
}

/** Pick `limit` rows in rank order while letting no single kind crowd the others out. */
export function diversify(ranked: Candidate[], limit = MAX_ROWS): Candidate[] {
  const used = new Map<PlaceKind, number>()
  const picked: Candidate[] = []
  const rest: Candidate[] = []
  for (const c of ranked) {
    const n = used.get(c.s.kind) ?? 0
    if (picked.length < limit && n < QUOTA[c.s.kind]) {
      picked.push(c)
      used.set(c.s.kind, n + 1)
    } else rest.push(c)
  }
  for (const c of rest) {
    if (picked.length >= limit) break
    picked.push(c)
  }
  return picked.sort((a, b) => b.score - a.score)
}

export function mergeCandidates(groups: Candidate[][], limit = MAX_ROWS): Candidate[] {
  const all = groups.flat().sort((a, b) => b.score - a.score)
  return diversify(dedupe(all), limit)
}

/**
 * The spelling to offer when nothing in the list matches what was typed: the local fuzzy match if
 * there is one, else the top remote area / street whose name is within two edits of the query.
 */
export function suggestSpelling(query: string, merged: Candidate[], local?: { text: string }): string | undefined {
  if (merged.some((c) => c.cls >= 2)) return undefined
  if (local) return local.text
  const qn = norm(query)
  if (qn.length < 4 || /\d/.test(qn)) return undefined
  const top = merged.find((c) => c.s.source !== 'recent' && c.s.kind !== 'poi' && c.s.kind !== 'address')
  if (!top) return undefined
  const d = osa(qn, top.norm, 3)
  return d > 0 && d <= (qn.length <= 6 ? 1 : 2) ? top.s.label : undefined
}
