export const DIRECTIONS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const
export type Direction = (typeof DIRECTIONS)[number]

const KM_PER_DEG = 111.2

/** Distance and compass direction from `from` to the point (lat, lng), e.g. "3.2 km SW". */
export function offsetFrom(from: { lat: number; lon: number }, lat: number, lng: number): { km: number; dir: Direction } {
  let dLon = lng - from.lon
  if (dLon > 180) dLon -= 360
  else if (dLon < -180) dLon += 360
  const east = dLon * Math.cos((((lat + from.lat) / 2) * Math.PI) / 180) * KM_PER_DEG
  const north = (lat - from.lat) * KM_PER_DEG
  const bearing = (Math.atan2(east, north) * 180) / Math.PI
  return { km: Math.hypot(east, north), dir: DIRECTIONS[Math.round(((bearing + 360) % 360) / 45) % 8] as Direction }
}
