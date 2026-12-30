import { describe, expect, it } from 'vitest'
import { offsetFrom } from './offset'

const paris = { lat: 48.85, lon: 2.35 }

describe('offsetFrom', () => {
  it('names the eight compass directions', () => {
    const d = 0.1
    const cases: [number, number, string][] = [
      [d, 0, 'n'], [d, d, 'ne'], [0, d, 'e'], [-d, d, 'se'], [-d, 0, 's'], [-d, -d, 'sw'], [0, -d, 'w'], [d, -d, 'nw'],
    ]
    for (const [dLat, dLon, dir] of cases) {
      expect(offsetFrom(paris, paris.lat + dLat, paris.lon + dLon).dir, `${dLat},${dLon}`).toBe(dir)
    }
  })

  it('measures kilometres, with east-west distances shrinking towards the poles', () => {
    expect(offsetFrom(paris, paris.lat + 0.1, paris.lon).km).toBeCloseTo(11.12, 1)
    expect(offsetFrom(paris, paris.lat, paris.lon + 0.1).km).toBeCloseTo(7.32, 1)
  })

  it('goes the short way round the antimeridian', () => {
    const r = offsetFrom({ lat: -17, lon: 179.9 }, -17, -179.9)
    expect(r.dir).toBe('e')
    expect(r.km).toBeCloseTo(0.2 * Math.cos((17 * Math.PI) / 180) * 111.2, 1)
  })
})
