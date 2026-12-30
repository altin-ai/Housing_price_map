import { describe, expect, it } from 'vitest'
import { dedupe, diversify, isDuplicate, mergeCandidates, scoreExternal, suggestSpelling } from './merge'
import { distanceKm, usableBbox, zoomForKind } from './geo'
import { norm } from './normalize'
import type { Candidate, PlaceKind, SearchContext, Suggestion } from './types'

const ctx: SearchContext = { center: [2.35, 48.85], zoom: 10, lang: 'en' }

const sug = (label: string, kind: PlaceKind, lat: number, lon: number, extra: Partial<Suggestion> = {}): Suggestion => ({
  id: `${kind}:${label}:${lat}`,
  label,
  kind,
  lat,
  lon,
  source: 'photon',
  ...extra,
})

const cand = (s: Suggestion, score: number, cls: Candidate['cls'] = 3): Candidate => ({ s, score, cls, norm: norm(s.label) })

describe('duplicates', () => {
  it('same name close together is one place; far apart is two', () => {
    expect(isDuplicate(sug('Paris', 'city', 48.85, 2.35), sug('Paris', 'neighbourhood', 48.86, 2.34))).toBe(true)
    expect(isDuplicate(sug('Paris', 'city', 48.85, 2.35), sug('Paris', 'city', 33.66, -95.55))).toBe(false)
    expect(isDuplicate(sug('Rue de Rivoli', 'street', 48.86, 2.34), sug('Rue de Rivoli', 'street', 48.95, 2.3))).toBe(false)
    expect(isDuplicate(sug('Rue de Rivoli', 'street', 48.86, 2.34), sug('Rue de Rivoli', 'street', 48.862, 2.345))).toBe(true)
  })

  it('a country row absorbs the city of the same name in that country', () => {
    const c = sug('Singapore', 'country', 1.35, 103.8, { country: 'SG' })
    expect(isDuplicate(c, sug('Singapore', 'city', 1.29, 103.85, { country: 'SG' }))).toBe(true)
    expect(isDuplicate(c, sug('Singapore', 'city', 39, -75, { country: 'US' }))).toBe(false)
  })

  it('keeps the best-ranked twin and lends it a missing bbox', () => {
    const local = cand(sug('Berlin', 'city', 52.52, 13.4, { source: 'local' }), 9)
    const remote = cand(sug('Berlin', 'city', 52.51, 13.39, { bbox: [13.1, 52.3, 13.7, 52.7] }), 8)
    const out = dedupe([local, remote])
    expect(out).toHaveLength(1)
    expect(out[0]!.s).toMatchObject({ source: 'local', bbox: [13.1, 52.3, 13.7, 52.7] })
  })
})

describe('ranking', () => {
  it('ranks exact above prefix above fuzzy for remote results', () => {
    const items = [sug('Parisian Cafe', 'poi', 48.85, 2.35), sug('Paris', 'city', 48.85, 2.35, { id: 'x' }), sug('Pariz', 'city', 48.0, 2.0, { id: 'y' })]
    const scored = scoreExternal('paris', ctx, items)
    expect(scored.map((c) => c.cls)).toEqual([2, 3, 0])
    const labels = mergeCandidates([scored]).map((c) => c.s.label)
    expect(labels[0]).toBe('Paris')
    expect(labels.indexOf('Parisian Cafe')).toBeLessThan(labels.indexOf('Pariz'))
  })

  it('prefers results near the map centre', () => {
    const near = sug('Springfield', 'city', 48.8, 2.3, { id: 'near' })
    const far = sug('Springfield', 'city', 39.8, -89.6, { id: 'far' })
    const merged = mergeCandidates([scoreExternal('springfield', ctx, [far, near])])
    expect(merged[0]!.s.id).toBe('near')
  })

  it('does not let one kind crowd out a street address', () => {
    const cities = Array.from({ length: 8 }, (_, i) => cand(sug(`Paris ${i}`, 'city', 10 + i * 5, 20 + i * 5, { id: `c${i}` }), 10 - i * 0.1))
    const street = cand(sug('Rue de Paris', 'street', 48.8, 2.3), 4, 2)
    const out = diversify([...cities, street], 8)
    expect(out).toHaveLength(8)
    expect(out.some((c) => c.s.kind === 'street')).toBe(true)
    expect(out.filter((c) => c.s.kind === 'city').length).toBeLessThanOrEqual(7)
  })

  it('caps the list at the row limit', () => {
    const many = Array.from({ length: 30 }, (_, i) => cand(sug(`Place ${i}`, 'poi', i, i), 5 - i * 0.01))
    expect(mergeCandidates([many])).toHaveLength(8)
    expect(mergeCandidates([many], 3)).toHaveLength(3)
  })
})

describe('did you mean', () => {
  it('keeps the local suggestion when nothing matches by prefix', () => {
    const merged = [cand(sug('Paris', 'city', 48.85, 2.35, { source: 'local' }), 5, 0)]
    expect(suggestSpelling('Pariss', merged, { text: 'Paris' })).toBe('Paris')
  })

  it('stays quiet when something already matches', () => {
    expect(suggestSpelling('Paris', [cand(sug('Paris', 'city', 1, 1), 5, 3)], { text: 'Pariz' })).toBeUndefined()
  })

  it('takes the top remote area within two edits when the local list has none', () => {
    const merged = [cand(sug('Zürich', 'city', 47.37, 8.54), 5, 0)]
    expect(suggestSpelling('Zurch', merged)).toBe('Zürich')
    expect(suggestSpelling('qwertyuiop', merged)).toBeUndefined()
  })
})

describe('geo helpers', () => {
  it('measures distance and picks zoom by kind', () => {
    expect(distanceKm(48.8566, 2.3522, 51.5072, -0.1276)).toBeGreaterThan(330)
    expect(distanceKm(48.8566, 2.3522, 51.5072, -0.1276)).toBeLessThan(350)
    expect(zoomForKind('country')).toBeLessThan(zoomForKind('city'))
    expect(zoomForKind('city')).toBeLessThan(zoomForKind('address'))
  })

  it('drops boxes too small to frame', () => {
    expect(usableBbox(2.3, 48.8, 2.4, 48.9)).toEqual([2.3, 48.8, 2.4, 48.9])
    expect(usableBbox(2.3, 48.8, 2.3001, 48.8001)).toBeUndefined()
  })
})
