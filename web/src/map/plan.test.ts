import { describe, expect, it } from 'vitest'
import { ANY_FACET, type Facet } from '../lib/keys'
import { areaCountry, areaLayer, dataset, detail, fr, hexLayer, uk, world } from '../test/datasets'
import type { Dataset } from '../data/manifest'
import { buildPlan, MAX_ZOOM, type Plan, type RangeFilter } from './plan'

const plan = (datasets: Dataset[], metric = 'p', want: Facet = ANY_FACET, filters: RangeFilter[] = []): Plan =>
  buildPlan({ datasets, metric, want, filters })

/** [layer:detail, minzoom, maxzoom] of each band of one dataset, in draw order. */
const spans = (p: Plan, datasetId: string): [string, number, number][] =>
  p.bands.filter((b) => b.datasetId === datasetId).map((b) => [`${b.layerId}:${b.detail}`, b.minzoom, b.maxzoom])

describe('zoom bands of one dataset', () => {
  it('chains the layers, extension bands included, and lets the finest band run on to the maximum zoom', () => {
    const p = plan([uk()])
    expect(spans(p, 'uk-ppd')).toEqual([
      ['h4:core', 4, 6], ['h4:ext', 6, 7], ['h5:core', 6, 8], ['h5:ext', 8, 9], ['h6:core', 8, 10],
      ['h6:ext', 10, 14], ['h7:core', 10, 12], ['h7:ext', 12, 13], ['h8:core', 12, 14], ['h9:core', 14, MAX_ZOOM],
    ])
    expect(p.notes).toEqual([])
  })

  it('reads the finest layer from its own file and everything else from the main one', () => {
    const p = plan([uk()])
    expect(p.sources.map((s) => s.id)).toEqual(['ds:uk-ppd:main', 'ds:uk-ppd:fine'])
    const fine = p.sources[1]!
    expect(fine.url).toMatch(/\/data\/uk-ppd-fine\.pmtiles$/)
    expect([fine.minzoom, fine.maxzoom]).toEqual([14, 14])
    expect(p.bands.at(-1)!.sourceId).toBe('ds:uk-ppd:fine')
  })

  it('draws a coarser band fainter from the zoom where a finer one covers it', () => {
    expect(plan([uk()]).bands.map((b) => b.underlayFrom)).toEqual([null, 6, null, 8, null, 10, null, 12, null, null])
  })

  it('overzooms the finest layer that has the metric and says that nothing finer exists', () => {
    const p = plan([uk()], 'g1')
    expect(spans(p, 'uk-ppd')).toEqual([
      ['h4:core', 4, 6], ['h4:ext', 6, 7], ['h5:core', 6, 8], ['h5:ext', 8, 9], ['h6:core', 8, 10], ['h6:ext', 10, MAX_ZOOM],
    ])
    expect(p.notes).toEqual([{ kind: 'coarse', datasetId: 'uk-ppd', layerId: 'h6' }])
    expect(p.sources.map((s) => s.id)).toEqual(['ds:uk-ppd:main'])
  })

  it('stops reading tiles at the last zoom of an overzoomed layer instead of the file maximum', () => {
    const gap = dataset({
      id: 'gap',
      metrics: ['p', 'ar'],
      layers: [
        hexLayer({ res: 7, minzoom: 10, maxzoom: 11, metrics: ['p', 'ar'] }),
        hexLayer({ res: 8, minzoom: 12, maxzoom: 13, metrics: ['p'] }),
      ],
    })
    const p = plan([gap], 'ar')
    expect(spans(p, 'gap')).toEqual([['h7:core', 10, MAX_ZOOM]])
    expect(p.sources).toMatchObject([{ id: 'ds:gap:main:z11', minzoom: 4, maxzoom: 11 }])
    expect(p.notes).toEqual([{ kind: 'coarse', datasetId: 'gap', layerId: 'h7' }])
  })

  it('skips datasets that do not have the metric', () => {
    const p = plan([uk()], 'walk')
    expect(p.bands).toEqual([])
    expect(p.sources).toEqual([])
    expect(p.notes).toEqual([{ kind: 'metric-missing', datasetId: 'uk-ppd' }])
  })

  it('has nothing to draw without datasets', () => {
    expect(plan([])).toEqual({ bands: [], sources: [], notes: [], signature: '[]' })
  })
})

describe('home type and bedrooms', () => {
  it('uses the exact split when the dataset has it', () => {
    const p = plan([uk()], 'p', { type: 'D', beds: null })
    expect(p.notes).toEqual([])
    expect(p.bands.every((b) => b.valueKey === 'p_D' && b.nKey === 'n_D' && b.exact)).toBe(true)
  })

  it('drops bedrooms where the dataset has none and says so', () => {
    const p = plan([uk()], 'p', { type: 'A', beds: 2 })
    expect(p.bands[0]!.valueKey).toBe('p_A')
    expect(p.notes).toEqual([
      { kind: 'facet', datasetId: 'uk-ppd', resolved: { type: 'A', beds: null }, broaderType: false, droppedType: false, droppedBeds: true },
    ])
    expect(p.bands.every((b) => !b.exact)).toBe(true)
  })

  it('reads detached houses as houses where only houses are published', () => {
    const p = plan([fr()], 'p', { type: 'D', beds: null })
    expect(p.bands[0]!.valueKey).toBe('p_H')
    expect(p.notes).toMatchObject([{ kind: 'facet', broaderType: true, droppedType: false, resolved: { type: 'H', beds: null } }])
  })

  it('combines type and bedrooms where the tiles carry the cross product', () => {
    const p = plan([fr()], 'p', { type: 'A', beds: 2 })
    expect(p.notes).toEqual([])
    expect(p.bands.every((b) => b.valueKey === 'p_A2' && b.nKey === 'n_A2' && b.exact)).toBe(true)
  })

  it('ignores the choice for metrics that are not transaction statistics', () => {
    const p = plan([world()], 'inc', { type: 'A', beds: 2 })
    expect(p.notes).toEqual([])
    expect(p.bands.map((b) => [b.valueKey, b.nKey, b.exact])).toEqual([['inc', null, true]])
  })

  it('shows the same type with any bedroom count when the metric has no bedroom split, flagged as approximate', () => {
    const p = plan([fr()], 'm', { type: 'A', beds: 2 })
    expect(p.bands.length).toBeGreaterThan(0)
    expect(p.bands.every((b) => b.valueKey === 'm_A' && b.nKey === 'n_A' && !b.exact)).toBe(true)
    expect(p.notes).toEqual([{ kind: 'approx', datasetId: 'fr-dvf', metric: 'm' }])
  })

  it('falls back to all homes for a bedroom-only choice the metric cannot split', () => {
    const p = plan([fr()], 'ar', { type: '', beds: 3 })
    expect(p.bands.every((b) => b.valueKey === 'ar' && !b.exact)).toBe(true)
    expect(p.notes).toContainEqual({ kind: 'approx', datasetId: 'fr-dvf', metric: 'ar' })
  })

  it('never widens the home type of the displayed metric', () => {
    const noTypes = dataset({
      id: 'plain',
      metrics: ['p'],
      facets: { types: ['A'], beds: [], cross: false },
      layers: [hexLayer({ res: 6, minzoom: 6, maxzoom: 9, metrics: ['p'], facets: 'base' })],
    })
    const p = plan([noTypes], 'p', { type: 'A', beds: null })
    expect(p.bands).toEqual([])
    expect(p.notes).toEqual([{ kind: 'metric-missing', datasetId: 'plain' }])
  })
})

describe('metrics a layer declares it does not split', () => {
  // Shaped like the US layers: price carries the type split, rent only exists for all homes, tracts have no split.
  const us = (): Dataset =>
    dataset({
      id: 'us-homes',
      country: 'US',
      kind: 'area',
      quality: 'index',
      files: [{ id: 'main', url: 'data/us-homes.pmtiles', minzoom: 8, maxzoom: 12 }],
      metrics: ['p', 'rent'],
      facets: { types: ['A', 'H'], beds: [1, 2, 3], cross: false },
      layers: [
        { ...areaLayer('zc', 8, 10, []), core: detail(['p', 'rent'], { facets: ['A', 'H', '1', '2', '3'], bedMetrics: ['p'], facetMetrics: ['p'] }) },
        { ...areaLayer('tr', 11, 11, []), core: detail(['p', 'rent'], { facets: 'base', bedMetrics: [], facetMetrics: ['p'] }) },
      ],
    })

  it('serves the all-homes value, flagged as approximate, on every layer', () => {
    const p = plan([us()], 'rent', { type: 'A', beds: null })
    expect(spans(p, 'us-homes')).toEqual([['zc:core', 8, 11], ['tr:core', 11, MAX_ZOOM]])
    expect(p.bands.every((b) => b.valueKey === 'rent' && !b.exact)).toBe(true)
    expect(p.notes).toEqual([{ kind: 'approx', datasetId: 'us-homes', metric: 'rent' }])
  })

  it('still lets a layer without the wanted split of a split metric yield to a coarser one that has it', () => {
    const p = plan([us()], 'p', { type: 'A', beds: null })
    expect(spans(p, 'us-homes')).toEqual([['zc:core', 8, MAX_ZOOM]])
    expect(p.bands.every((b) => b.valueKey === 'p_A' && b.exact)).toBe(true)
    expect(p.notes).toEqual([{ kind: 'coarse', datasetId: 'us-homes', layerId: 'zc' }])
  })
})

describe('range filters', () => {
  const area: RangeFilter = { metric: 'ar', lo: 50, hi: 80 }

  it('hides a dataset that cannot filter by the metric', () => {
    const p = plan([uk()], 'p', ANY_FACET, [area])
    expect(p.bands).toEqual([])
    expect(p.notes).toEqual([{ kind: 'filter-missing', datasetId: 'uk-ppd', metric: 'ar' }])
  })

  it('filters on the key of the displayed population', () => {
    const p = plan([fr()], 'p', { type: 'A', beds: null }, [area])
    expect(p.bands[0]!.filters).toEqual([{ key: 'ar_A', lo: 50, hi: 80 }])
    expect(p.notes.filter((n) => n.kind === 'approx')).toEqual([])
  })

  it('filters on a broader population when the tiles lack the bedroom split, and says so', () => {
    const p = plan([fr()], 'p', { type: 'A', beds: 2 }, [area])
    expect(p.bands[0]!.valueKey).toBe('p_A2')
    expect(p.bands[0]!.filters).toEqual([{ key: 'ar_A', lo: 50, hi: 80 }])
    expect(p.notes).toContainEqual({ kind: 'approx', datasetId: 'fr-dvf', metric: 'ar' })
  })

  it('drops the bands whose layer lacks the filtered metric and overzooms the previous one', () => {
    const p = plan([fr()], 'p', ANY_FACET, [area])
    expect(spans(p, 'fr-dvf').at(-1)).toEqual(['h7:core', 10, MAX_ZOOM])
    expect(p.notes).toContainEqual({ kind: 'coarse', datasetId: 'fr-dvf', layerId: 'h7' })
  })

  it('keeps the home type for filters on transaction statistics even when the shown metric is not split', () => {
    const mixed = dataset({
      id: 'mixed',
      metrics: ['p', 'inc'],
      facets: { types: ['A', 'H'], beds: [], cross: false },
      layers: [hexLayer({ res: 6, minzoom: 6, maxzoom: 9, metrics: ['p', 'inc'] })],
    })
    const filter: RangeFilter = { metric: 'p', lo: 100_000, hi: null }
    const split = plan([mixed], 'inc', { type: 'A', beds: null }, [filter])
    expect(split.bands[0]).toMatchObject({ valueKey: 'inc', filters: [{ key: 'p_A', lo: 100_000, hi: null }] })

    const plain = plan([mixed], 'inc', { type: 'A', beds: 2 })
    expect(plain.notes).toEqual([])
    expect(plain.bands[0]!.filters).toEqual([])
  })
})

describe('signature', () => {
  it('stays the same when only the metric, facet or range values change, so layers are not rebuilt', () => {
    const base = plan([fr()], 'p').signature
    expect(plan([fr()], 'm').signature).toBe(base)
    expect(plan([fr()], 'p', { type: 'A', beds: 2 }).signature).toBe(base)
    const f = (lo: number, hi: number): string => plan([fr()], 'p', ANY_FACET, [{ metric: 'm', lo, hi }]).signature
    expect(f(1000, 3000)).toBe(f(2000, 9000))
  })

  it('changes when the set of bands does', () => {
    expect(plan([fr()], 'ar').signature).not.toBe(plan([fr()], 'p').signature)
  })
})

describe('national estimates under detailed datasets', () => {
  const datasets = (): Dataset[] => [world(), fr(), uk(), areaCountry('us-zip', 'US', 8)]
  const worldBands = (p: Plan) => p.bands.filter((b) => b.datasetId === 'world').map((b) => [b.minzoom, b.maxzoom, b.exclude])

  it('hides each country from the estimates from the zoom its own data starts, never below the yield zoom', () => {
    const p = plan(datasets())
    expect(worldBands(p)).toEqual([
      [0, 6, []],
      [6, 8, ['FR', 'GB']],
      [8, MAX_ZOOM, ['FR', 'GB', 'US']],
    ])
    expect(p.bands.filter((b) => b.datasetId === 'world').map((b) => b.id)).toEqual([
      'heat:world:co:core:s0', 'heat:world:co:core:s1', 'heat:world:co:core:s2',
    ])
  })

  it('draws the estimates first, then the detailed datasets from coarse to fine', () => {
    const p = plan(datasets())
    const order = p.bands.map((b) => b.datasetId)
    const firstDetailed = order.findIndex((d) => d !== 'world')
    expect(order.slice(0, firstDetailed).every((d) => d === 'world')).toBe(true)
    const zooms = p.bands.slice(firstDetailed).map((b) => b.minzoom)
    expect(zooms).toEqual([...zooms].sort((a, b) => a - b))
  })

  it('keeps one whole estimate band while no detailed dataset has the metric', () => {
    const p = plan([world(), uk()], 'inc')
    expect(p.bands.map((b) => [b.id, b.minzoom, b.maxzoom, b.exclude])).toEqual([['heat:world:co:core', 0, MAX_ZOOM, []]])
  })

  it('does not call a country blank when the estimates paint it, but does when nothing does', () => {
    expect(plan([world(), uk()], 'inc').notes).toEqual([])
    expect(plan([world(), uk()], 'n').notes).toEqual([{ kind: 'metric-missing', datasetId: 'world' }])
    expect(plan([world(), uk()], 'rent').notes).toEqual([
      { kind: 'metric-missing', datasetId: 'world' },
      { kind: 'metric-missing', datasetId: 'uk-ppd' },
    ])
  })

  it('reads polygon layers by their id property and the source bounds of their dataset', () => {
    const p = plan([world()])
    expect(p.sources).toMatchObject([{ id: 'ds:world:main', promoteId: { co: 'id' }, bounds: [-180, -60, 180, 84] }])
  })
})
