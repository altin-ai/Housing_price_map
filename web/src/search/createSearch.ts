import { absUrl } from '../data/manifest'
import { Gazetteer, type CoreData } from './gazetteer'
import { MAX_ROWS, mergeCandidates, scoreExternal, suggestSpelling } from './merge'
import { fetchNominatim } from './nominatim'
import { fetchPhoton, photonLang } from './photon'
import { PostalStore, postalReadings, searchPostal, type Fetcher, type PostalDescriptor } from './postal'
import type { Candidate, SearchContext, Suggestion } from './types'

export interface SearchOptions {
  /** Where `index.json`, `core.json` and `postal/` live. Default `data/gazetteer/` of the site's data. */
  base?: string
  /** Defaults to the global `fetch`. */
  fetch?: Fetcher
  /** Online address search through Photon (default true). `false` keeps everything local and offline. */
  photon?: boolean | { url?: string; limit?: number }
  /** "Search anyway" through Nominatim on Enter (default true). */
  nominatim?: boolean | { url?: string }
  /** Quiet time before Photon is asked (default 280 ms). */
  debounceMs?: number
  /** Photon is not asked for queries shorter than this (default 3). */
  minPhotonChars?: number
  /** Photon gives up after this long (default 8000 ms). */
  photonTimeoutMs?: number
  /** Rows returned (default 8). */
  limit?: number
}

export type PhotonStatus = 'idle' | 'pending' | 'ok' | 'error' | 'skipped'

export interface SearchState {
  query: string
  results: Suggestion[]
  /** A spelling worth offering when nothing matched what was typed ("Paris" for "Pariss"). */
  didYouMean?: string
  /** An online lookup is still on its way (or waiting for the typing to pause). */
  pending: boolean
  photon: PhotonStatus
  local: 'idle' | 'loading' | 'ready' | 'error'
  /** Nothing more will arrive for this query. */
  done: boolean
}

export interface SearchHandle {
  /** No `onUpdate` call is made after this, and in-flight requests are aborted. */
  cancel(): void
  done: Promise<SearchState>
}

export interface Search {
  search(query: string, ctx: SearchContext, onUpdate: (state: SearchState) => void): SearchHandle
  /** Nominatim lookup for an explicit "search anyway" (never used for autocomplete). */
  fallback(query: string, ctx: SearchContext, signal?: AbortSignal): Promise<Suggestion[]>
  /** Start loading `core.json` and building the index (idle time); resolves when ready, never rejects. */
  warmup(): Promise<void>
  readonly ready: boolean
}

interface IndexFile {
  core?: { url?: string }
  postal?: Record<string, PostalDescriptor>
}

interface Loaded {
  gaz: Gazetteer
  store: PostalStore | null
}

interface Backend {
  ready: Promise<Loaded | null>
  loaded: Loaded | null
  failedAt: number
}

const RETRY_AFTER_MS = 30_000
const POSTAL_LOAD_DELAY_MS = 150

export const DEFAULT_BASE = absUrl('data/gazetteer/')

const defaultFetch: Fetcher = (input, init) => globalThis.fetch(input, init)

// One gazetteer per (fetch, base) for the whole page, so several search boxes share it.
const backends = new WeakMap<object, Map<string, Backend>>()

async function getJson(fetcher: Fetcher, url: string): Promise<unknown> {
  const res = await fetcher(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return res.json()
}

function getBackend(base: string, fetcher: Fetcher): Backend {
  let byBase = backends.get(fetcher)
  if (!byBase) backends.set(fetcher, (byBase = new Map()))
  const old = byBase.get(base)
  if (old && (!old.failedAt || Date.now() - old.failedAt < RETRY_AFTER_MS)) return old
  const backend: Backend = { ready: Promise.resolve(null), loaded: null, failedAt: 0 }
  backend.ready = (async () => {
    try {
      const [index, core] = await Promise.all([
        getJson(fetcher, `${base}index.json`).catch(() => null) as Promise<IndexFile | null>,
        getJson(fetcher, `${base}core.json`) as Promise<CoreData>,
      ])
      const gaz = new Gazetteer(core)
      await gaz.build()
      const store = index?.postal ? new PostalStore(base, fetcher, index.postal) : null
      return (backend.loaded = { gaz, store })
    } catch {
      backend.failedAt = Date.now()
      return null
    }
  })()
  byBase.set(base, backend)
  return backend
}

/** The page-wide gazetteer the search box uses; null when it cannot be loaded. */
export function whenGazetteer(base: string = DEFAULT_BASE): Promise<Gazetteer | null> {
  return getBackend(base, defaultFetch).ready.then((loaded) => loaded?.gaz ?? null)
}

/** The same gazetteer if it has finished loading, without starting a load. */
export function loadedGazetteer(base: string = DEFAULT_BASE): Gazetteer | null {
  return backends.get(defaultFetch)?.get(base)?.loaded?.gaz ?? null
}

const sleep = (ms: number, signal: AbortSignal): Promise<boolean> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve(false)
    const t = setTimeout(() => resolve(true), ms)
    signal.addEventListener('abort', () => {
      clearTimeout(t)
      resolve(false)
    }, { once: true })
  })

/** Digits and separators only and too short to be a useful place query ("100", "1011"). */
const tooNumeric = (q: string): boolean => /^[\d\s.\-/]+$/.test(q) && q.replace(/\D/g, '').length < 5

export function createSearch(options: SearchOptions = {}): Search {
  const base = options.base ?? DEFAULT_BASE
  const fetcher = options.fetch ?? defaultFetch
  const photonOpt = options.photon ?? true
  const photonOn = photonOpt !== false
  const photonCfg = typeof photonOpt === 'object' ? photonOpt : {}
  const nominatimOpt = options.nominatim ?? true
  const debounceMs = options.debounceMs ?? 280
  const minChars = options.minPhotonChars ?? 3
  const timeoutMs = options.photonTimeoutMs ?? 8000
  const limit = options.limit ?? MAX_ROWS
  const backend = () => getBackend(base, fetcher)

  const cache = new Map<string, Suggestion[]>()
  const remember = (key: string, list: Suggestion[]) => {
    cache.delete(key)
    cache.set(key, list)
    if (cache.size > 40) cache.delete(cache.keys().next().value as string)
  }

  return {
    get ready() {
      return !!getBackend(base, fetcher).loaded
    },

    warmup: () => backend().ready.then(() => undefined),

    search(query, ctx, onUpdate) {
      const q = query.trim().replace(/\s+/g, ' ')
      const ac = new AbortController()
      let dead = false
      const state: SearchState = { query: q, results: [], pending: false, photon: 'idle', local: 'idle', done: false }
      const emit = () => {
        if (!dead) onUpdate({ ...state, results: [...state.results] })
      }

      const run = async (): Promise<SearchState> => {
        if (!q) {
          state.done = true
          emit()
          return state
        }
        const be = backend()
        const askPhoton = photonOn && q.length >= minChars && !tooNumeric(q)
        const codeOnly = postalReadings(q).some((r) => !r.rest)
        state.local = be.loaded ? 'ready' : 'loading'
        state.photon = askPhoton ? 'pending' : 'skipped'
        state.pending = askPhoton

        let local: Candidate[] = []
        let postal: Candidate[] = []
        let remote: Candidate[] = []
        let spelling: { text: string } | undefined
        let answered = false
        const publish = () => {
          const merged = mergeCandidates([local, postal, remote], limit)
          state.results = merged.map((c) => c.s)
          state.didYouMean = suggestSpelling(q, merged, spelling)
          emit()
        }

        const searchLocal = (loaded: Loaded) => {
          state.local = 'ready'
          const r = loaded.gaz.search(q, ctx, 12)
          local = r.candidates
          spelling = r.didYouMean
          publish()
        }

        // With the index already built the first update already carries the local results (no empty flash).
        const localTask = be.loaded
          ? Promise.resolve(searchLocal(be.loaded))
          : (async () => {
              emit()
              const loaded = await be.ready
              if (dead) return
              if (!loaded) {
                state.local = 'error'
                return publish()
              }
              searchLocal(loaded)
            })()

        const postalTask = (async () => {
          const loaded = await be.ready
          if (dead || !loaded?.store) return
          const country = ctx.country || (ctx.zoom >= 3 ? loaded.gaz.countryAt(ctx.center) : undefined)
          if (!codeOnly && !country) return
          const env = {
            store: loaded.store,
            countryName: (cc: string) => loaded.gaz.countryName(cc),
            countryPop: (cc: string) => loaded.gaz.countryPop(cc),
            // typing "10001" quickly must not download shards for every keystroke on the way
            beforeLoad: () => sleep(POSTAL_LOAD_DELAY_MS, ac.signal),
          }
          const found = await searchPostal(env, q, country === ctx.country ? ctx : { ...ctx, country }, ac.signal)
          if (dead) return
          postal = found.candidates
          answered = found.answered
          if (postal.length) publish()
        })()

        const photonTask = (async () => {
          if (!askPhoton) return
          const key = `${photonLang(ctx.lang)}|${ctx.zoom >= 4 ? ctx.center.map((v) => v.toFixed(1)).join(',') : ''}|${q.toLowerCase()}`
          let list = cache.get(key)
          if (!list) {
            if (!(await sleep(debounceMs, ac.signal))) return
            // a bare postal code the local shard answers does not need the network
            if (codeOnly) await Promise.race([postalTask, sleep(1500, ac.signal)])
            if (dead) return
            if (answered) {
              state.photon = 'skipped'
              state.pending = false
              return publish()
            }
            const pc = new AbortController()
            const abort = () => pc.abort()
            ac.signal.addEventListener('abort', abort, { once: true })
            const timer = setTimeout(abort, timeoutMs)
            try {
              list = await fetchPhoton(fetcher, q, ctx, pc.signal, photonCfg)
              remember(key, list)
            } catch {
              list = undefined
            } finally {
              clearTimeout(timer)
              ac.signal.removeEventListener('abort', abort)
            }
          }
          if (dead) return
          state.photon = list ? 'ok' : 'error'
          state.pending = false
          remote = list ? scoreExternal(q, ctx, list) : []
          publish()
        })()

        await Promise.all([localTask, postalTask, photonTask]).catch(() => undefined)
        if (!dead) {
          state.pending = false
          if (state.photon === 'pending') state.photon = 'idle'
          state.done = true
          emit()
        }
        return state
      }

      return {
        cancel() {
          dead = true
          ac.abort()
        },
        done: run(),
      }
    },

    async fallback(query, ctx, signal) {
      if (nominatimOpt === false) return []
      const ac = new AbortController()
      signal?.addEventListener('abort', () => ac.abort(), { once: true })
      const url = typeof nominatimOpt === 'object' ? nominatimOpt.url : undefined
      return fetchNominatim(fetcher, query, ctx, ac.signal, url)
    },
  }
}
