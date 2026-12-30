import type { PlaceKind, SearchContext } from './types'

const RAD = Math.PI / 180

export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * RAD
  const dLon = (lon2 - lon1) * RAD
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2
  return 12742 * Math.asin(Math.min(1, Math.sqrt(a)))
}

/** Map zoom at which a result of this kind is usefully framed when no bbox is known. */
export function zoomForKind(kind: PlaceKind): number {
  switch (kind) {
    case 'country': return 4
    case 'region': return 6
    case 'city': return 11
    case 'neighbourhood': return 13
    case 'postcode': return 13
    case 'street': return 16
    case 'address': return 17
    case 'poi': return 17
    default: return 14
  }
}

export function zoomForCity(pop: number): number {
  if (pop >= 5_000_000) return 9.5
  if (pop >= 1_000_000) return 10
  if (pop >= 300_000) return 10.5
  if (pop >= 100_000) return 11
  return 11.5
}

/** Closeness bonus (in log10-population units): up to ~1.5 right on the map centre, fading over a few hundred km. */
export function proximityBonus(ctx: SearchContext, lat: number, lon: number): number {
  if (ctx.zoom < 3.5) return 0
  const d = distanceKm(ctx.center[1], ctx.center[0], lat, lon)
  const zoomFactor = Math.min(1, (ctx.zoom - 3) / 5)
  return 1.5 * Math.exp(-d / 500) * zoomFactor
}

/** [west, south, east, north] when it frames more than a building (> ~150 m); otherwise undefined. */
export function usableBbox(w: number, s: number, e: number, n: number): [number, number, number, number] | undefined {
  if (![w, s, e, n].every(Number.isFinite) || e < w || n < s) return undefined
  if (e - w < 0.0015 && n - s < 0.0015) return undefined
  return [w, s, e, n]
}
