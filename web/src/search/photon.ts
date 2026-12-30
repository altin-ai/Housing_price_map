import { usableBbox, zoomForKind } from './geo'
import { norm } from './normalize'
import type { Fetcher } from './postal'
import type { PlaceKind, SearchContext, Suggestion } from './types'

export const PHOTON_URL = 'https://photon.komoot.io/api/'

export interface PhotonProperties {
  osm_type?: string
  osm_id?: number
  osm_key?: string
  osm_value?: string
  type?: string
  name?: string
  housenumber?: string
  street?: string
  locality?: string
  district?: string
  city?: string
  county?: string
  state?: string
  country?: string
  countrycode?: string
  postcode?: string
  /** [west, north, east, south] */
  extent?: number[]
}

export interface PhotonFeature {
  type?: string
  geometry?: { type?: string; coordinates?: number[] }
  properties?: PhotonProperties
}

export type PhotonLang = 'default' | 'en' | 'de' | 'fr' | 'it'

/** Photon only localises names for these languages; anything else gets the local names. */
export function photonLang(lang: string | undefined): PhotonLang {
  const base = (lang ?? '').toLowerCase().split(/[-_]/)[0]
  return base === 'en' || base === 'de' || base === 'fr' || base === 'it' ? base : 'default'
}

export interface PhotonOptions {
  url?: string
  limit?: number
}

export function photonUrl(query: string, ctx: SearchContext, opts: PhotonOptions = {}): string {
  const p = new URLSearchParams({ q: query.trim(), limit: String(opts.limit ?? 10) })
  const lang = photonLang(ctx.lang)
  if (lang !== 'default') p.set('lang', lang)
  // a world-scale view has no meaningful centre to bias towards
  if (ctx.zoom >= 4 && Number.isFinite(ctx.center[0]) && Number.isFinite(ctx.center[1])) {
    p.set('lat', ctx.center[1].toFixed(4))
    p.set('lon', ctx.center[0].toFixed(4))
    p.set('zoom', String(Math.round(Math.min(Math.max(ctx.zoom, 4), 16))))
    p.set('location_bias_scale', '0.3')
  }
  return `${opts.url ?? PHOTON_URL}?${p}`
}

// countries that write "<number> <street>"
const NUMBER_FIRST = new Set(['US', 'CA', 'GB', 'IE', 'AU', 'NZ', 'FR', 'LU', 'SG', 'MY', 'HK', 'IN', 'PH', 'ZA', 'IL', 'KR', 'JP', 'TW', 'TH', 'ID', 'MX'])
// countries that write "<city> <postcode>"
const CODE_AFTER_CITY = new Set(['US', 'CA', 'GB', 'IE', 'AU', 'NZ', 'IN', 'BR', 'MY', 'SG', 'PH', 'ZA'])

const clean = (s: string | undefined): string => (s ?? '').trim()

export function photonKind(p: PhotonProperties): PlaceKind {
  if (p.osm_value === 'postcode') return 'postcode'
  switch (p.type) {
    case 'country': return 'country'
    case 'state':
    case 'county': return 'region'
    case 'city': return 'city'
    case 'district':
    case 'locality': return 'neighbourhood'
    case 'street': return 'street'
    case 'house':
      if (!p.housenumber) return 'poi'
      return isPlainAddress(p) || p.osm_key === 'building' || p.osm_key === 'place' ? 'address' : 'poi'
    default: return p.osm_key === 'place' ? 'neighbourhood' : 'poi'
  }
}

/** A house with no name of its own, or whose name just repeats "<number> <street>". */
function isPlainAddress(p: PhotonProperties): boolean {
  const name = norm(clean(p.name))
  if (!name) return true
  const street = clean(p.street)
  return name === norm(`${p.housenumber} ${street}`) || name === norm(`${street} ${p.housenumber}`)
}

function streetLine(p: PhotonProperties): string {
  const street = clean(p.street)
  const no = clean(p.housenumber)
  if (!street) return no
  if (!no) return street
  return NUMBER_FIRST.has((p.countrycode ?? '').toUpperCase()) ? `${no} ${street}` : `${street} ${no}`
}

function uniqueParts(parts: Array<string | undefined>, exclude: string[]): string[] {
  const seen = new Set(exclude.map((e) => norm(e)))
  const out: string[] = []
  for (const part of parts) {
    const v = clean(part)
    const k = norm(v)
    if (v && !seen.has(k)) {
      seen.add(k)
      out.push(v)
    }
  }
  return out
}

/** Photon's extent is [west, north, east, south]; a bbox is only useful when it frames more than a building. */
function bboxOf(p: PhotonProperties): Suggestion['bbox'] | undefined {
  const e = p.extent
  if (!e || e.length !== 4) return undefined
  return usableBbox(e[0]!, e[3]!, e[2]!, e[1]!)
}

export function featureToSuggestion(f: PhotonFeature): Suggestion | null {
  const p = f.properties
  const c = f.geometry?.coordinates
  if (!p || !c || c.length < 2) return null
  const lon = Number(c[0])
  const lat = Number(c[1])
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null

  const kind = photonKind(p)
  const name = clean(p.name)
  const cc = clean(p.countrycode).toUpperCase() || undefined
  let label: string
  let parts: Array<string | undefined>
  switch (kind) {
    case 'country':
      label = name
      parts = []
      break
    case 'region':
      label = name
      parts = [p.state, p.country]
      break
    case 'city':
      label = name
      parts = [p.county, p.state, p.country]
      break
    case 'postcode':
      label = name || clean(p.postcode)
      parts = [p.district, p.city, p.state, p.country]
      break
    case 'neighbourhood':
      label = name
      parts = [p.locality && norm(p.locality) !== norm(name) ? p.locality : undefined, p.district, p.city, p.state, p.country]
      break
    case 'street':
      label = name
      parts = [p.locality, district(p), withPostcode(p), p.state, p.country]
      break
    case 'address':
      label = isPlainAddress(p) ? streetLine(p) || name : name
      parts = [p.locality, district(p), withPostcode(p), p.state, p.country]
      break
    default:
      label = name || streetLine(p)
      parts = [name && p.street ? streetLine(p) : undefined, p.locality, district(p), withPostcode(p), p.state, p.country]
  }
  if (!label) return null
  const detail = uniqueParts(parts, [label]).join(', ')
  const bbox = bboxOf(p)
  return {
    id: `p:${p.osm_type ?? '?'}${p.osm_id ?? `${lat.toFixed(5)},${lon.toFixed(5)}`}`,
    label,
    detail: detail || undefined,
    kind,
    lat,
    lon,
    bbox,
    zoom: bbox ? undefined : zoomForKind(kind),
    country: cc,
    source: 'photon',
  }
}

const district = (p: PhotonProperties): string | undefined => (norm(clean(p.district)) === norm(clean(p.city)) ? undefined : p.district)

function withPostcode(p: PhotonProperties): string | undefined {
  const city = clean(p.city)
  const code = clean(p.postcode)
  if (!code) return city || undefined
  if (!city) return code
  return CODE_AFTER_CITY.has((p.countrycode ?? '').toUpperCase()) ? `${city} ${code}` : `${code} ${city}`
}

export function parsePhoton(json: unknown): Suggestion[] {
  const features = (json as { features?: PhotonFeature[] } | null)?.features
  if (!Array.isArray(features)) return []
  const out: Suggestion[] = []
  const seen = new Set<string>()
  for (const f of features) {
    const s = featureToSuggestion(f)
    if (s && !seen.has(s.id)) {
      seen.add(s.id)
      out.push(s)
    }
  }
  return out
}

export async function fetchPhoton(
  fetcher: Fetcher,
  query: string,
  ctx: SearchContext,
  signal: AbortSignal,
  opts: PhotonOptions = {},
): Promise<Suggestion[]> {
  const res = await fetcher(photonUrl(query, ctx, opts), { signal })
  if (!res.ok) throw new Error(`Photon HTTP ${res.status}`)
  return parsePhoton(await res.json())
}
