import type { Dataset, Detail, FacetSpec, LayerDef } from '../data/manifest'

/** Test fixtures shaped like the real manifest entries (see docs/DATA_CONTRACT.md). */

export const detail = (metrics: string[], o: Partial<Detail> = {}): Detail => ({
  facets: 'types',
  metrics,
  bedMetrics: ['p', 'n'],
  ...o,
})

interface HexSpec {
  res: number
  minzoom: number
  maxzoom: number
  extend?: number
  metrics: string[]
  file?: string
  facets?: FacetSpec
}

/** A hexagon layer; the extension band repeats the core metrics, as the pipeline writes it. */
export function hexLayer(s: HexSpec): LayerDef {
  const extend = s.extend ?? 0
  const d = () => detail(s.metrics, s.facets === undefined ? {} : { facets: s.facets })
  return {
    id: `h${s.res}`,
    kind: 'hex',
    file: s.file ?? 'main',
    res: s.res,
    minzoom: s.minzoom,
    maxzoom: s.maxzoom,
    extend,
    core: d(),
    ext: extend > 0 ? d() : null,
  }
}

export function areaLayer(id: string, minzoom: number, maxzoom: number, metrics: string[]): LayerDef {
  return {
    id, kind: 'area', level: id, file: 'main', minzoom, maxzoom, extend: 0,
    core: detail(metrics, { facets: 'base', bedMetrics: [] }), ext: null,
  }
}

export function dataset(o: Partial<Dataset> & { id: string }): Dataset {
  return {
    name: o.id,
    country: 'XX',
    kind: 'hex',
    quality: 'observed',
    files: [{ id: 'main', url: `data/${o.id}.pmtiles`, minzoom: 4, maxzoom: 13 }],
    bounds: [-10, 40, 10, 60],
    period: '2024',
    measure: 'median sale price',
    layers: [],
    metrics: [],
    facets: { types: [], beds: [], cross: false },
    source: { name: 'test', url: 'https://example.test', license: 'CC0', attribution: 'test data' },
    ...o,
  }
}

/** England & Wales: types but no bedrooms, g1 only on the coarse hexagons, a separate file for the finest layer. */
export const uk = (): Dataset =>
  dataset({
    id: 'uk-ppd',
    country: 'GB',
    files: [
      { id: 'main', url: 'data/uk-ppd.pmtiles', minzoom: 4, maxzoom: 13 },
      { id: 'fine', url: 'data/uk-ppd-fine.pmtiles', minzoom: 14, maxzoom: 14 },
    ],
    bounds: [-6.97, 49.2, 2.5, 56.3],
    metrics: ['p', 'n', 'g1'],
    facets: { types: ['A', 'D', 'H', 'S', 'T'], beds: [], cross: false },
    layers: [
      hexLayer({ res: 4, minzoom: 4, maxzoom: 5, extend: 1, metrics: ['p', 'n', 'g1'] }),
      hexLayer({ res: 5, minzoom: 6, maxzoom: 7, extend: 1, metrics: ['p', 'n', 'g1'] }),
      hexLayer({ res: 6, minzoom: 8, maxzoom: 9, extend: 4, metrics: ['p', 'n', 'g1'] }),
      hexLayer({ res: 7, minzoom: 10, maxzoom: 11, extend: 1, metrics: ['p', 'n'] }),
      hexLayer({ res: 8, minzoom: 12, maxzoom: 13, metrics: ['p', 'n'] }),
      hexLayer({ res: 9, minzoom: 14, maxzoom: 14, metrics: ['p', 'n'], file: 'fine' }),
    ],
  })

/** France: apartments and houses, bedrooms 0-5 and their combinations, floor area only on the coarser layers. */
export const fr = (): Dataset => {
  const all = ['p', 'n', 'm', 'ar']
  return dataset({
    id: 'fr-dvf',
    country: 'FR',
    bounds: [-5.2, 41.3, 9.7, 51.2],
    metrics: all,
    facets: { types: ['A', 'H'], beds: [0, 1, 2, 3, 4, 5], cross: true },
    layers: [
      hexLayer({ res: 4, minzoom: 4, maxzoom: 5, extend: 1, metrics: all, facets: 'all' }),
      hexLayer({ res: 6, minzoom: 6, maxzoom: 9, metrics: all, facets: 'all' }),
      hexLayer({ res: 7, minzoom: 10, maxzoom: 11, metrics: all, facets: 'all' }),
      hexLayer({ res: 8, minzoom: 12, maxzoom: 13, metrics: ['p', 'n', 'm'], facets: 'all' }),
    ],
  })
}

/** The estimated country layer: one polygon layer, metrics only for all homes, drawn under national datasets. */
export const world = (): Dataset =>
  dataset({
    id: 'world',
    country: 'ZZ',
    kind: 'area',
    quality: 'modeled',
    files: [{ id: 'main', url: 'data/world.pmtiles', minzoom: 0, maxzoom: 8 }],
    bounds: [-180, -60, 180, 84],
    metrics: ['p', 'inc'],
    layers: [areaLayer('co', 0, 8, ['p', 'inc'])],
  })

/** A national polygon dataset whose layer starts at `minzoom`. */
export const areaCountry = (id: string, country: string, minzoom = 8): Dataset =>
  dataset({
    id,
    country,
    kind: 'area',
    files: [{ id: 'main', url: `data/${id}.pmtiles`, minzoom, maxzoom: 12 }],
    metrics: ['p'],
    layers: [areaLayer('zc', minzoom, 12, ['p'])],
  })
