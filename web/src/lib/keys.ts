import type { Dataset, Detail } from '../data/manifest'
import { FACETABLE } from './metrics'

/** A housing sub-population: type letter ('' = any) and bedroom count (null = any, 5 = five or more). */
export interface Facet {
  type: string
  beds: number | null
}

export const ANY_FACET: Facet = { type: '', beds: null }

export const TYPE_CODES = ['A', 'H', 'D', 'S', 'T', 'O'] as const

/** What a type falls back to when a dataset cannot split it further (detached/semi/terraced -> all houses). */
const TYPE_FALLBACK: Record<string, string[]> = { D: ['D', 'H'], S: ['S', 'H'], T: ['T', 'H'] }

export const facetCode = (f: Facet): string => `${f.type}${f.beds ?? ''}`

/** How well a set of supported type codes can serve `type`: exactly, through a broader type, or not at all. */
export function typeSupport(types: ReadonlySet<string>, type: string): 'exact' | 'approx' | 'none' {
  if (types.has(type)) return 'exact'
  return (TYPE_FALLBACK[type] ?? []).some((t) => types.has(t)) ? 'approx' : 'none'
}

export const splitFacet = (code: string): { type: string; beds: string } => {
  const m = /^([A-Z]?)(\d?)$/.exec(code)
  return m ? { type: m[1] ?? '', beds: m[2] ?? '' } : { type: '', beds: '' }
}

export const tileKey = (metric: string, facet: string): string => (facet ? `${metric}_${facet}` : metric)

/**
 * Facets to read a metric by, most specific first: the wanted split, then the same type with any bedroom count
 * (only price and count carry bedroom splits; price per m² or floor area exist per type only).
 * Metrics that are not transaction statistics are never split.
 */
export function metricFacets(metric: string, facet: string): string[] {
  if (facet === '' || !FACETABLE.has(metric)) return ['']
  return [...new Set([facet, splitFacet(facet).type])]
}

export function datasetSupportsFacet(ds: Dataset, type: string, beds: string): boolean {
  const f = ds.facets
  if (type !== '' && !f.types.includes(type)) return false
  if (beds !== '' && !f.beds.includes(Number(beds))) return false
  if (type !== '' && beds !== '' && !f.cross) return false
  return true
}

/** True when the tiles of a layer detail publish `metric` (for `facet`, '' = all homes). */
export function detailHasKey(ds: Dataset, d: Detail, metric: string, facet: string): boolean {
  if (!d.metrics.includes(metric)) return false
  if (facet === '') return true
  if (!FACETABLE.has(metric)) return false
  if (d.facetMetrics && !d.facetMetrics.includes(metric)) return false
  const { type, beds } = splitFacet(facet)
  if (beds !== '' && d.bedMetrics && !d.bedMetrics.includes(metric)) return false
  const spec = d.facets
  if (spec === 'base') return false
  if (Array.isArray(spec)) return spec.includes(facet)
  if (spec === 'types' && beds !== '') return false
  return datasetSupportsFacet(ds, type, beds)
}

export interface ResolvedFacet {
  facet: Facet
  /** Wanted type was reduced to all houses (e.g. detached -> houses). */
  broaderType: boolean
  droppedType: boolean
  droppedBeds: boolean
  exact: boolean
}

/** Map the user's facet to what a dataset can provide (dataset level, not per band). */
export function resolveFacet(ds: Dataset, want: Facet): ResolvedFacet {
  let type = want.type
  let beds = want.beds
  let broaderType = false
  let droppedType = false
  let droppedBeds = false

  if (type !== '') {
    const chain = TYPE_FALLBACK[type] ?? [type]
    const hit = chain.find((t) => ds.facets.types.includes(t))
    if (hit === undefined) {
      droppedType = true
      type = ''
    } else if (hit !== type) {
      broaderType = true
      type = hit
    }
  }
  if (beds !== null && !ds.facets.beds.includes(beds)) {
    droppedBeds = true
    beds = null
  }
  if (type !== '' && beds !== null && !ds.facets.cross) {
    droppedBeds = true
    beds = null
  }
  return {
    facet: { type, beds },
    broaderType,
    droppedType,
    droppedBeds,
    exact: !broaderType && !droppedType && !droppedBeds,
  }
}

/** Facet options a set of datasets can offer at all (to grey out unsupported chips). */
export function supportedFacets(datasets: Dataset[]): { types: Set<string>; beds: Set<number> } {
  const types = new Set<string>()
  const beds = new Set<number>()
  for (const ds of datasets) {
    ds.facets.types.forEach((t) => types.add(t))
    ds.facets.beds.forEach((b) => beds.add(b))
  }
  return { types, beds }
}
