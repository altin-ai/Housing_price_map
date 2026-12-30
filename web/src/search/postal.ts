import { norm, tokens, tokensMatch } from './normalize'
import type { Candidate, SearchContext, Suggestion } from './types'

export interface PostalDescriptor {
  url: string
  n: number
  bytes: number
  /** Gzip size: what the browser actually downloads. */
  gz?: number
  /** Longest real-world code length (letters + digits, no separators), e.g. 7 for the UK. */
  x: number
  /** Shapes of the stored keys (digit -> 9, letter -> A). */
  s: string[]
  /** Shapes of every full code the country can have (from the GeoNames format plus the stored shapes). */
  f?: string[]
  /** Set when the shard keeps only the first `trunc` characters of each code (very large countries). */
  trunc?: number
}

type Row = [code: string, place: string, region: number, lat: number, lon: number]

export interface PostalShard {
  regions: string[]
  rows: Row[]
  /** Canonical keys (upper case, no spaces or hyphens), sorted. */
  keys: string[]
  byKey: Map<string, number>
  maxKey: number
}

export interface PostalHit {
  cc: string
  code: string
  place: string
  region: string
  lat: number
  lon: number
  /** The typed code is exactly a stored key (not just an area containing it). */
  exact: boolean
  /** The user typed only the start of a code. */
  partial: boolean
}

export type Fetcher = (input: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

export const canonCode = (s: string): string => s.toUpperCase().replace(/[\s-]+/g, '')
export const shapeOf = (s: string): string => s.replace(/\p{Nd}/gu, '9').replace(/\p{L}/gu, 'A')

const CODE_RE = /^[\p{L}\p{N}]{2,12}$/u

const validCode = (code: string): boolean => CODE_RE.test(code) && /\d/.test(code)

/** Ways to read a query as "<code> [place text]": the whole query, or a leading / trailing one- or two-word code. */
export function postalReadings(query: string): Array<{ code: string; rest: string }> {
  const q = query.trim().replace(/\s+/g, ' ')
  const out: Array<{ code: string; rest: string }> = []
  const push = (code: string, rest: string) => {
    const c = canonCode(code)
    if (validCode(c) && !out.some((o) => o.code === c && o.rest === rest)) out.push({ code: c, rest })
  }
  push(q, '')
  const w = q.split(' ')
  if (w.length >= 2) {
    push(w[0]!, w.slice(1).join(' '))
    push(w.slice(0, 2).join(' '), w.slice(2).join(' '))
    push(w[w.length - 1]!, w.slice(0, -1).join(' '))
    if (w.length >= 3) push(w.slice(-2).join(' '), w.slice(0, -2).join(' '))
  }
  return out
}

export interface PostalCandidate {
  cc: string
  /** 0 the typed shape is a stored shape, 1 it extends one (SW1A 1AA over SW1A), 2 it could be the start of one. */
  mode: 0 | 1 | 2
  /** The typed code may be a longer form of a stored (outward / area) key: fall back to its longest stored prefix. */
  prefix: boolean
}

/**
 * Countries whose stored code shapes could produce `code`, context country first, then by how
 * directly the shape fits, then the most populous. A code that is only the start of a longer one
 * ("750" for 5-digit codes) is considered for the context country alone.
 */
export function candidateCountries(
  code: string,
  postal: Record<string, PostalDescriptor>,
  ctxCountry: string | undefined,
  popOf: (cc: string) => number,
): PostalCandidate[] {
  const q = shapeOf(code)
  const out: PostalCandidate[] = []
  for (const [cc, d] of Object.entries(postal)) {
    const longest = d.s.reduce((m, k) => Math.max(m, k.length), 0)
    // typed codes that are longer than a stored key must still be the start (or all) of a real full code
    const plausible = d.f ? d.f.some((full) => full.startsWith(q)) : q.length <= d.x
    if (d.s.includes(q)) out.push({ cc, mode: 0, prefix: q.length >= longest && q.length > 3 })
    else if (plausible && d.s.some((k) => q.length > k.length && q.startsWith(k))) out.push({ cc, mode: 1, prefix: true })
    else if (cc === ctxCountry && q.length >= 3 && d.s.some((k) => k.length > q.length && k.startsWith(q))) out.push({ cc, mode: 2, prefix: false })
  }
  const rank = (c: PostalCandidate) => (c.cc === ctxCountry ? 0 : 1)
  return out.sort((a, b) => rank(a) - rank(b) || a.mode - b.mode || popOf(b.cc) - popOf(a.cc))
}

export function parseShard(data: unknown): PostalShard {
  const d = data as { r: string[]; p: Row[] }
  const keys = d.p.map((r) => canonCode(r[0]))
  const byKey = new Map<string, number>()
  keys.forEach((k, i) => byKey.set(k, i))
  return { regions: d.r, rows: d.p, keys, byKey, maxKey: keys.reduce((m, k) => Math.max(m, k.length), 0) }
}

export interface LookupMode {
  /** Fall back to the longest stored key that starts the typed code (ZIP+4, SW1A 1AA, 1011 AB). */
  prefix: boolean
  /** Fall back to stored keys that start with the typed code (the user is still typing). */
  partial: boolean
}

export function lookupPostal(shard: PostalShard, cc: string, code: string, mode: LookupMode, maxPartial = 3): PostalHit[] {
  const hit = (i: number, exact: boolean, partial: boolean): PostalHit => {
    const r = shard.rows[i]!
    return { cc, code: r[0], place: r[1], region: shard.regions[r[2]] ?? '', lat: r[3], lon: r[4], exact, partial }
  }
  const direct = shard.byKey.get(code)
  if (direct !== undefined) return [hit(direct, true, false)]
  if (mode.prefix) {
    for (let len = Math.min(code.length - 1, shard.maxKey); len >= 2; len--) {
      const i = shard.byKey.get(code.slice(0, len))
      if (i !== undefined) return [hit(i, false, false)]
    }
  }
  if (!mode.partial) return []
  let lo = 0
  let hi = shard.keys.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (shard.keys[mid]! < code) lo = mid + 1
    else hi = mid
  }
  const out: PostalHit[] = []
  const seen = new Set<string>()
  for (let i = lo; i < shard.keys.length && shard.keys[i]!.startsWith(code) && out.length < maxPartial; i++) {
    const place = shard.rows[i]![1]
    if (seen.has(place)) continue
    seen.add(place)
    out.push(hit(i, false, true))
  }
  return out
}

export class PostalStore {
  private readonly cache = new Map<string, Promise<PostalShard | null>>()

  constructor(
    private readonly base: string,
    private readonly fetcher: Fetcher,
    readonly index: Record<string, PostalDescriptor>,
  ) {}

  isCached(cc: string): boolean {
    return this.cache.has(cc)
  }

  shard(cc: string, signal?: AbortSignal): Promise<PostalShard | null> {
    const d = this.index[cc]
    if (!d) return Promise.resolve(null)
    let p = this.cache.get(cc)
    if (!p) {
      p = this.fetcher(this.base + d.url, { signal })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then(parseShard)
        .catch(() => {
          this.cache.delete(cc)
          return null
        })
      this.cache.set(cc, p)
    }
    return p
  }
}

export interface PostalSearch {
  candidates: Candidate[]
  /** A bare code was matched by a stored full-length key: asking Photon too adds nothing. */
  answered: boolean
}

export interface PostalEnv {
  store: PostalStore
  countryName: (cc: string) => string
  countryPop: (cc: string) => number
  /** Awaited once before the first shard download; resolve false to abandon (the query was superseded). */
  beforeLoad?: () => Promise<boolean>
}

const MAX_HITS = 3
const MAX_LOADS = 3
/** Gzip bytes of not-yet-downloaded shards one search may pull in for countries other than the context one. */
const BUDGET_GZ = 700_000

export async function searchPostal(env: PostalEnv, query: string, ctx: SearchContext, signal?: AbortSignal): Promise<PostalSearch> {
  const none: PostalSearch = { candidates: [], answered: false }
  let announced = false
  for (const { code, rest } of postalReadings(query)) {
    let countries = candidateCountries(code, env.store.index, ctx.country, env.countryPop)
    // "75008 Paris": far too many countries share a 5-digit shape to try them blindly; the context country decides
    if (rest) countries = countries.filter((c) => c.cc === ctx.country)
    if (!countries.length) continue
    const restTokens = tokens(rest)
    const out: Candidate[] = []
    let answered = false
    let loads = 0
    let budget = BUDGET_GZ
    for (const { cc, mode, prefix } of countries) {
      if (out.length >= MAX_HITS) break
      if (!env.store.isCached(cc)) {
        const cost = env.store.index[cc]?.gz ?? env.store.index[cc]?.bytes ?? 0
        if (loads >= MAX_LOADS || (cc !== ctx.country && cost > budget)) continue
        budget -= cost
        loads++
        if (!announced) {
          announced = true
          if (env.beforeLoad && !(await env.beforeLoad())) return none
        }
      }
      const shard = await env.store.shard(cc, signal)
      if (signal?.aborted) return none
      if (!shard) continue
      const country = env.countryName(cc)
      for (const h of lookupPostal(shard, cc, code, { prefix, partial: mode === 2 })) {
        if (restTokens.length && !tokensMatch(restTokens, norm(`${h.place} ${h.region} ${country}`))) continue
        const s = toSuggestion(h, country, code, query)
        out.push({
          s,
          cls: h.exact ? 3 : 2,
          norm: norm(s.label),
          score: 12 + (cc === ctx.country ? 1.5 : 0) + Math.log10(Math.max(env.countryPop(cc), 1e5)) / 10 + (h.exact ? 0.5 : 0),
        })
        if (!rest && h.exact && code.length >= shard.maxKey) answered = true
      }
      if (cc === ctx.country && out.length) break
    }
    if (out.length) return { candidates: out.slice(0, MAX_HITS), answered }
  }
  return none
}

function toSuggestion(h: PostalHit, country: string, code: string, query: string): Suggestion {
  const area = !h.exact && !h.partial
  const place = [h.place, h.region && h.region !== h.place ? h.region : '', country].filter(Boolean).join(', ')
  return {
    id: `z:${h.cc}:${area ? code : h.code}`,
    label: area ? query.trim().toUpperCase().replace(/\s+/g, ' ') : h.code,
    detail: area ? `${place} · ${h.code}` : place,
    kind: 'postcode',
    lat: h.lat,
    lon: h.lon,
    zoom: canonCode(h.code).length <= 4 ? 12 : 13,
    country: h.cc,
    ...(area ? { approximate: true } : {}),
    source: 'local',
  }
}
