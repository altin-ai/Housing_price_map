import type { FxSnapshot } from '../data/manifest'

export interface Rates {
  date: string
  /** Units of each currency per 1 USD. */
  rates: Record<string, number>
  live: boolean
}

const CACHE_KEY = 'hm.fx.v1'
const TTL_MS = 12 * 3600 * 1000

const timeout = (ms: number): AbortSignal | undefined =>
  typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(ms) : undefined

async function fromJsDelivr(): Promise<Rates> {
  const res = await fetch('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json', {
    signal: timeout(5000),
  })
  if (!res.ok) throw new Error(`jsdelivr fx: ${res.status}`)
  const j = (await res.json()) as { date: string; usd: Record<string, number> }
  const rates: Record<string, number> = {}
  for (const [k, v] of Object.entries(j.usd)) if (k.length === 3 && v > 0) rates[k.toUpperCase()] = v
  return { date: j.date, rates, live: true }
}

async function fromErApi(): Promise<Rates> {
  const res = await fetch('https://open.er-api.com/v6/latest/USD', { signal: timeout(5000) })
  if (!res.ok) throw new Error(`er-api fx: ${res.status}`)
  const j = (await res.json()) as { result: string; time_last_update_utc: string; rates: Record<string, number> }
  if (j.result !== 'success') throw new Error('er-api fx: not successful')
  return { date: new Date(j.time_last_update_utc).toISOString().slice(0, 10), rates: j.rates, live: true }
}

function readCache(): Rates | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const c = JSON.parse(raw) as { t: number; date: string; rates: Record<string, number> }
    return Date.now() - c.t < TTL_MS ? { date: c.date, rates: c.rates, live: true } : null
  } catch {
    return null
  }
}

/** Live rates (cached 12 h), falling back to the snapshot bundled in the manifest. */
export async function loadRates(snapshot: FxSnapshot): Promise<Rates> {
  const base: Rates = { date: snapshot.date, rates: { ...snapshot.rates, USD: 1 }, live: false }
  const cached = readCache()
  if (cached) return { ...cached, rates: { ...base.rates, ...cached.rates, USD: 1 } }
  for (const src of [fromJsDelivr, fromErApi]) {
    try {
      const live = await src()
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), date: live.date, rates: live.rates }))
      } catch {
        /* storage unavailable */
      }
      return { ...live, rates: { ...base.rates, ...live.rates, USD: 1 } }
    } catch {
      /* try the next source */
    }
  }
  return base
}

/** Currencies we can convert to, sorted by code. */
export function currencyCodes(rates: Record<string, number>): string[] {
  let supported: Set<string> | null = null
  try {
    supported = new Set((Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('currency'))
  } catch {
    supported = null
  }
  return Object.keys(rates)
    .filter((c) => /^[A-Z]{3}$/.test(c) && (!supported || supported.has(c)))
    .sort()
}
