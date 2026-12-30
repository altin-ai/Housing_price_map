import { parsePhoton, photonLang } from '../search/photon'
import type { Suggestion } from '../search/types'

const cache = new Map<string, Suggestion | null>()
const REVERSE_URL = 'https://photon.komoot.io/reverse'

async function lookup(
  lat: number, lng: number, lang: string, layers: string[], radiusKm: number | null, signal?: AbortSignal,
): Promise<Suggestion | null> {
  const p = new URLSearchParams({ lat: lat.toFixed(5), lon: lng.toFixed(5), limit: '1' })
  for (const layer of layers) p.append('layer', layer)
  if (radiusKm !== null) p.set('radius', String(radiusKm))
  const l = photonLang(lang)
  if (l !== 'default') p.set('lang', l)
  const res = await fetch(`${REVERSE_URL}?${p}`, { signal })
  if (!res.ok) throw new Error(`reverse geocode: HTTP ${res.status}`)
  return parsePhoton(await res.json())[0] ?? null
}

/**
 * Names a coordinate ("Rue de Rivoli, Paris") through Photon (OpenStreetMap). Cached per ~100 m cell.
 * Streets, localities and towns only: the nearest café or toilet block is a poor name for a place on a price map.
 */
export async function reverseGeocode(lat: number, lng: number, lang: string, signal?: AbortSignal): Promise<Suggestion | null> {
  const key = `${lat.toFixed(3)},${lng.toFixed(3)}|${lang}`
  if (cache.has(key)) return cache.get(key) ?? null
  const hit =
    (await lookup(lat, lng, lang, ['street', 'locality', 'district', 'city'], null, signal)) ??
    // Open countryside: widen the search to the nearest hamlet or village.
    (await lookup(lat, lng, lang, ['locality', 'district', 'city'], 15, signal))
  cache.set(key, hit)
  return hit
}
