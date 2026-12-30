import MiniSearch from 'minisearch'
import { proximityBonus, zoomForCity } from './geo'
import { aliasTerms, norm, osa, prefixOsa, tokens, tokensMatch } from './normalize'
import type { Candidate, MatchClass, PlaceKind, SearchContext, Suggestion } from './types'

// core.json layout (see docs/datasets/gazetteer.md). pop is in thousands of inhabitants.
export type CountryRow = [iso2: string, name: string, alts: string, lat: number, lon: number, popK: number, zoom: number]
export type RegionRow = [name: string, alts: string, iso2: string, lat: number, lon: number, popK: number, zoom: number]
export type CityRow = [
  name: string, alts: string, iso2: string, region: number, lat: number, lon: number, popK: number, flag: number,
]
export interface CoreData {
  v: number
  countries: CountryRow[]
  regions: RegionRow[]
  cities: CityRow[]
}

type LocalKind = 'country' | 'region' | 'city' | 'neighbourhood'

interface Place {
  kind: LocalKind
  name: string
  alts: string[]
  cc: string
  /** Index into `regions` (a region's own index for kind 'region'), -1 when unknown. */
  region: number
  lat: number
  lon: number
  pop: number
  zoom: number
  capital: boolean
}

export interface LocalResult {
  candidates: Candidate[]
  /** Set when nothing matched exactly or by prefix: the best fuzzy match, already included in `candidates`. */
  didYouMean?: { text: string; candidate: Candidate }
}

const CLASS_BONUS = [0, 0.9, 1.6, 3] as const
const MAX_MATCHES = 120
const split = (s: string): string[] => (s ? s.split('|') : [])

const idle = (fn: () => void): void => {
  const w = globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }
  if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(fn, { timeout: 200 })
  else setTimeout(fn, 0)
}

export class Gazetteer {
  readonly places: Place[] = []
  private readonly regionNames: string[] = []
  private readonly countryNames = new Map<string, string>()
  private readonly countryPops = new Map<string, number>()
  private readonly countryByName = new Map<string, string[]>()
  private readonly regionByName = new Map<string, number[]>()
  private readonly importance: Float32Array
  private ms: MiniSearch<{ id: number; n: string }> | null = null
  private building: Promise<void> | null = null
  /** Wall-clock time of the last index build in ms (diagnostics). */
  buildMs = 0

  constructor(core: CoreData) {
    const places = this.places
    for (const [cc, name, alts, lat, lon, popK, zoom] of core.countries) {
      places.push({ kind: 'country', name, alts: split(alts), cc, region: -1, lat, lon, pop: popK * 1000, zoom, capital: false })
      this.countryNames.set(cc, name)
      this.countryPops.set(cc, popK * 1000)
    }
    core.regions.forEach(([name, alts, cc, lat, lon, popK, zoom], ri) => {
      this.regionNames.push(name)
      places.push({ kind: 'region', name, alts: split(alts), cc, region: ri, lat, lon, pop: popK * 1000, zoom, capital: false })
    })
    for (const [name, alts, cc, region, lat, lon, popK, flag] of core.cities) {
      const pop = popK * 1000
      places.push({
        kind: flag === 1 ? 'neighbourhood' : 'city', name, alts: split(alts), cc, region, lat, lon, pop,
        zoom: flag === 1 ? 13 : zoomForCity(pop), capital: flag === 2,
      })
    }
    this.importance = new Float32Array(places.length)
    places.forEach((p, i) => (this.importance[i] = importanceOf(p)))
    const addTo = <T>(map: Map<string, T[]>, key: string, value: T) => {
      if (!key) return
      const list = map.get(key)
      if (!list) map.set(key, [value])
      else if (!list.includes(value)) list.push(value)
    }
    for (const p of places) {
      if (p.kind === 'country') {
        for (const f of [p.name, ...p.alts, p.cc]) addTo(this.countryByName, norm(f), p.cc)
      } else if (p.kind === 'region') {
        for (const f of [p.name, ...p.alts]) addTo(this.regionByName, norm(f), p.region)
      }
    }
  }

  get ready(): boolean {
    return this.ms !== null
  }

  countryName(cc: string): string {
    return this.countryNames.get(cc) ?? cc
  }

  countryPop(cc: string): number {
    return this.countryPops.get(cc) ?? 0
  }

  /** Country of the place nearest to `center` ([lon, lat]) when it is within ~300 km, else undefined. Used as a postal-code hint. */
  countryAt(center: [number, number]): string | undefined {
    const [lon, lat] = center
    const kx = Math.cos((lat * Math.PI) / 180)
    let best = 300 * 300
    let cc: string | undefined
    for (const p of this.places) {
      if (p.kind !== 'city') continue
      let dx = Math.abs(p.lon - lon)
      if (dx > 180) dx = 360 - dx
      const d2 = (dx * kx * 111.2) ** 2 + ((p.lat - lat) * 111.2) ** 2
      if (d2 < best) {
        best = d2
        cc = p.cc
      }
    }
    return cc
  }

  /** Closest city or neighbourhood to a point within `maxKm`; gives unnamed map cells a readable name. */
  nearest(lon: number, lat: number, maxKm: number): { name: string; cc: string; lat: number; lon: number } | null {
    const kx = Math.cos((lat * Math.PI) / 180)
    let best = maxKm * maxKm
    let hit: Place | null = null
    for (const p of this.places) {
      if (p.kind !== 'city' && p.kind !== 'neighbourhood') continue
      let dx = Math.abs(p.lon - lon)
      if (dx > 180) dx = 360 - dx
      const d2 = (dx * kx * 111.2) ** 2 + ((p.lat - lat) * 111.2) ** 2
      if (d2 < best) {
        best = d2
        hit = p
      }
    }
    return hit ? { name: hit.name, cc: hit.cc, lat: hit.lat, lon: hit.lon } : null
  }

  /** Build the MiniSearch index in idle-time slices so the UI never freezes; safe to call repeatedly. */
  build(chunk = 2500): Promise<void> {
    if (this.building) return this.building
    this.building = new Promise<void>((resolve) => {
      const t0 = Date.now()
      const ms = new MiniSearch<{ id: number; n: string }>({
        fields: ['n'],
        idField: 'id',
        storeFields: [],
        tokenize: (text) => tokens(text),
        processTerm: (term) => aliasTerms(term),
        searchOptions: { tokenize: (text) => tokens(text), processTerm: (term) => term },
      })
      let next = 0
      const step = () => {
        const end = Math.min(next + chunk, this.places.length)
        const docs = []
        for (let i = next; i < end; i++) {
          const p = this.places[i]!
          docs.push({ id: i, n: p.alts.length ? `${p.name} ${p.alts.join(' ')}` : p.name })
        }
        ms.addAll(docs)
        next = end
        if (next < this.places.length) idle(step)
        else {
          this.ms = ms
          this.buildMs = Date.now() - t0
          resolve()
        }
      }
      idle(step)
    })
    return this.building
  }

  /** Synchronous build for tests and scripts. */
  buildNow(): void {
    const t0 = Date.now()
    const ms = new MiniSearch<{ id: number; n: string }>({
      fields: ['n'],
      idField: 'id',
      storeFields: [],
      tokenize: (text) => tokens(text),
      processTerm: (term) => aliasTerms(term),
      searchOptions: { tokenize: (text) => tokens(text), processTerm: (term) => term },
    })
    ms.addAll(this.places.map((p, i) => ({ id: i, n: p.alts.length ? `${p.name} ${p.alts.join(' ')}` : p.name })))
    this.ms = ms
    this.buildMs = Date.now() - t0
    this.building = Promise.resolve()
  }

  search(query: string, ctx: SearchContext, limit = 12): LocalResult {
    const ms = this.ms
    const qts = tokens(query)
    if (!ms || !qts.length) return { candidates: [] }
    const raw = query.trim().toLowerCase()
    const found = new Map<number, Candidate>()
    const add = (ids: number[], parts: string[], bonus: number) => {
      const qn = parts.join(' ')
      for (const id of ids) {
        const c = this.candidate(id, qn, parts, raw, ctx, bonus)
        const old = found.get(id)
        if (!old || c.score > old.score) found.set(id, c)
      }
    }
    add(this.find(qts, 'strict', ctx), qts, 0)
    // "springfield il", "paris texas", "london uk": the trailing words may name a region or country
    for (let k = 1; k <= Math.min(3, qts.length - 1); k++) {
      const accept = this.qualifier(qts.slice(-k))
      if (!accept) continue
      const name = qts.slice(0, -k)
      add(this.find(name, 'strict', ctx, accept), name, 0.6)
    }
    let list = [...found.values()].sort((a, b) => b.score - a.score)
    let didYouMean: LocalResult['didYouMean']
    if (!list.length || list[0]!.cls === 0) {
      // nothing matched exactly or by prefix: the best spelling correction leads, the strict fuzzy hits follow
      if (!list.length) list = this.loose(qts, raw, ctx)
      const best = list.filter((c) => c.cls === 0).sort((a, b) => (a.dist ?? 99) - (b.dist ?? 99) || b.score - a.score)[0]
      if (best) {
        // the raised score keeps it first after the merge with other sources re-sorts by score
        const lead: Candidate = { ...best, score: Math.max(best.score, list[0]!.score) + 0.5 }
        didYouMean = { text: best.s.label, candidate: lead }
        list = [lead, ...list.filter((c) => c !== best)]
      }
    }
    return { candidates: list.slice(0, limit), didYouMean }
  }

  private find(qts: string[], mode: 'strict' | 'loose', ctx: SearchContext, accept?: (p: Place) => boolean): number[] {
    const last = qts.length - 1
    const res = this.ms!.search(qts.join(' '), {
      combineWith: 'AND',
      prefix: (_t, i) => i === last,
      fuzzy: mode === 'strict' ? (t) => (t.length >= 4 ? 0.2 : false) : (t) => (t.length >= 3 ? 2 : false),
      maxFuzzy: 2,
      boostDocument: (id: number) => {
        const p = this.places[id]!
        return Math.max(0.5, 1 + (this.importance[id]! - 3) * 0.25 + proximityBonus(ctx, p.lat, p.lon) * 0.5)
      },
      filter: accept ? (r) => accept(this.places[r.id as number]!) : undefined,
    })
    const ids: number[] = []
    for (let i = 0; i < res.length && ids.length < MAX_MATCHES; i++) ids.push(res[i]!.id as number)
    return ids
  }

  /** Larger edit distance (transpositions count once) for queries nothing matched: "nwe york", "londn". */
  private loose(qts: string[], raw: string, ctx: SearchContext): Candidate[] {
    const qn = qts.join(' ')
    if (qts.length > 4 || qn.length < 3 || /\d/.test(qn)) return []
    const allowed = qn.length <= 8 ? 2 : 3
    const out: Candidate[] = []
    for (const id of this.find(qts, 'loose', ctx)) {
      const c = this.candidate(id, qn, qts, raw, ctx, 0)
      const dist = c.dist ?? 99
      if (dist <= allowed) out.push({ ...c, score: c.score - dist * 0.4 })
    }
    return out.sort((a, b) => b.score - a.score)
  }

  private qualifier(qts: string[]): ((p: Place) => boolean) | null {
    const key = qts.join(' ')
    const ccs = this.countryByName.get(key)
    const ris = this.regionByName.get(key)
    if (!ccs && !ris) return null
    return (p) => (ccs !== undefined && ccs.includes(p.cc)) || (ris !== undefined && ris.includes(p.region))
  }

  private bestForm(p: Place, qn: string, qts: string[], raw: string) {
    let best = { cls: 0 as MatchClass, label: p.name, dist: 99, full: 99, alt: false }
    let bestRank = -Infinity
    let full = 99
    const forms = [p.name, ...p.alts]
    for (let i = 0; i < forms.length; i++) {
      const f = forms[i]!
      const nf = norm(f)
      let cls: MatchClass = 0
      let dist = 0
      if (nf === qn) cls = 3
      else if (nf.startsWith(qn)) cls = 2
      else if (tokensMatch(qts, nf)) cls = 1
      else {
        dist = prefixOsa(qn, nf, 4)
        full = Math.min(full, osa(qn, nf, 4))
      }
      // class first, then edit distance, then a diacritic-exact spelling, then the primary name
      const rank = cls * 100 - dist * 10 + (f.toLowerCase().startsWith(raw) ? 3 : 0) - i * 0.01
      if (rank > bestRank) {
        bestRank = rank
        // short all-caps alternates (NYC, TX, UK) are only a way in: show the real name
        const abbr = i > 0 && f.length <= 4 && /^[\p{Lu}.]+$/u.test(f)
        best = { cls, label: abbr ? p.name : f, dist, full, alt: i > 0 && !abbr }
      }
    }
    best.full = full
    return best
  }

  private candidate(id: number, qn: string, qts: string[], raw: string, ctx: SearchContext, bonus: number): Candidate {
    const p = this.places[id]!
    const b = this.bestForm(p, qn, qts, raw)
    const kind: PlaceKind = p.kind
    const s: Suggestion = {
      id: `l:${id}`,
      label: b.label,
      detail: this.detail(p, b.label),
      kind,
      lat: p.lat,
      lon: p.lon,
      zoom: p.zoom,
      country: p.cc,
      source: 'local',
    }
    const score =
      CLASS_BONUS[b.cls] +
      this.importance[id]! +
      proximityBonus(ctx, p.lat, p.lon) +
      (ctx.country && p.cc === ctx.country ? 0.4 : 0) +
      bonus -
      (b.cls === 0 ? Math.min(b.dist, 4) * 0.5 : 0) -
      (b.alt && b.cls < 3 ? 0.4 : 0)
    return { s, score, cls: b.cls, norm: norm(b.label), dist: b.cls === 0 ? b.full : undefined }
  }

  private detail(p: Place, label: string): string | undefined {
    const parts: string[] = []
    const country = this.countryName(p.cc)
    if (p.kind === 'country') return label !== p.name ? p.name : undefined
    const region = p.kind !== 'region' && p.region >= 0 ? this.regionNames[p.region] : undefined
    if (region && region !== p.name && region !== label) parts.push(region)
    if (country !== p.name) parts.push(country)
    const chain = parts.join(', ')
    return label !== p.name ? (chain ? `${p.name} · ${chain}` : p.name) : chain || undefined
  }
}

function importanceOf(p: Place): number {
  const base = Math.log10(Math.max(p.pop, 1000))
  switch (p.kind) {
    case 'country': return base - 0.5
    case 'region': return base - 1.0
    case 'neighbourhood': return base - 0.7
    default: return base + (p.capital ? 0.3 : 0)
  }
}
