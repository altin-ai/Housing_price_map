import { usableBbox, zoomForKind } from './geo'
import { norm } from './normalize'
import type { Fetcher } from './postal'
import type { PlaceKind, SearchContext, Suggestion } from './types'

export const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search'

// Usage policy: no autocomplete, at most one request per second. This client is only used when
// the user explicitly asks to "search online" (Enter with nothing else matching).
const MIN_INTERVAL_MS = 1100
let lastCall = 0

export interface NominatimResult {
  place_id?: number
  osm_type?: string
  osm_id?: number
  lat?: string
  lon?: string
  category?: string
  type?: string
  addresstype?: string
  name?: string
  display_name?: string
  /** [south, north, west, east] as strings */
  boundingbox?: string[]
  address?: Record<string, string>
}

export function nominatimUrl(query: string, ctx: SearchContext, url = NOMINATIM_URL, limit = 6): string {
  const p = new URLSearchParams({ q: query.trim(), format: 'jsonv2', addressdetails: '1', limit: String(limit) })
  if (ctx.lang) p.set('accept-language', ctx.lang)
  return `${url}?${p}`
}

const REGION = new Set(['state', 'region', 'province', 'county', 'state_district', 'department'])
const CITY = new Set(['city', 'town', 'village', 'municipality', 'locality'])
const HOOD = new Set(['suburb', 'neighbourhood', 'neighborhood', 'quarter', 'city_district', 'borough', 'district', 'hamlet', 'subdivision'])

export function nominatimKind(r: NominatimResult): PlaceKind {
  const at = r.addresstype ?? ''
  if (r.type === 'postcode' || at === 'postcode') return 'postcode'
  if (at === 'country') return 'country'
  if (REGION.has(at)) return 'region'
  if (CITY.has(at)) return 'city'
  if (HOOD.has(at)) return 'neighbourhood'
  if (r.category === 'highway' || at === 'road') return 'street'
  if (r.category === 'building' || r.category === 'place' || at === 'house_number' || at === 'house' || at === 'building') return 'address'
  return 'poi'
}

const NUMBER_FIRST = new Set(['us', 'ca', 'gb', 'ie', 'au', 'nz', 'fr', 'lu', 'sg', 'my', 'hk', 'in', 'ph', 'za'])

export function parseNominatim(json: unknown): Suggestion[] {
  if (!Array.isArray(json)) return []
  const out: Suggestion[] = []
  const seen = new Set<string>()
  for (const r of json as NominatimResult[]) {
    const lat = Number(r.lat)
    const lon = Number(r.lon)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
    const kind = nominatimKind(r)
    const a = r.address ?? {}
    const cc = a.country_code?.toUpperCase()
    const number = a.house_number
    const road = a.road
    const roadLine = road && number ? (NUMBER_FIRST.has((a.country_code ?? '').toLowerCase()) ? `${number} ${road}` : `${road} ${number}`) : road
    const first = (r.display_name ?? '').split(',')[0]?.trim() ?? ''
    const label = (kind === 'address' && !r.name ? roadLine : r.name) || roadLine || first
    if (!label) continue
    const place = a.city || a.town || a.village || a.municipality || a.hamlet
    const seenParts = new Set([norm(label)])
    const detail = [kind === 'poi' ? roadLine : undefined, a.suburb || a.neighbourhood || a.city_district, place, a.state, a.country]
      .filter((x): x is string => {
        const k = norm(x ?? '')
        if (!k || seenParts.has(k)) return false
        seenParts.add(k)
        return true
      })
      .join(', ')
    const b = r.boundingbox?.map(Number)
    const bbox = b && b.length === 4 ? usableBbox(b[2]!, b[0]!, b[3]!, b[1]!) : undefined
    const id = `n:${(r.osm_type ?? '?')[0]?.toUpperCase()}${r.osm_id ?? r.place_id ?? `${lat.toFixed(5)},${lon.toFixed(5)}`}`
    if (seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      label,
      detail: detail || (r.display_name && r.display_name !== label ? r.display_name : undefined),
      kind,
      lat,
      lon,
      bbox,
      zoom: bbox ? undefined : zoomForKind(kind),
      country: cc,
      source: 'nominatim',
    })
  }
  return out
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'))
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(t)
      reject(new DOMException('Aborted', 'AbortError'))
    }, { once: true })
  })

export async function fetchNominatim(fetcher: Fetcher, query: string, ctx: SearchContext, signal: AbortSignal, url?: string): Promise<Suggestion[]> {
  const delay = lastCall + MIN_INTERVAL_MS - Date.now()
  if (delay > 0) await wait(delay, signal)
  lastCall = Date.now()
  const res = await fetcher(nominatimUrl(query, ctx, url), { signal })
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`)
  return parseNominatim(await res.json())
}

/** Test hook: forget the last request time. */
export function resetNominatimThrottle(): void {
  lastCall = 0
}
