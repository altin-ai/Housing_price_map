export type Quality = 'observed' | 'survey' | 'index' | 'modeled'

/** `"all"` | `"types"` | `"base"` | explicit facet codes (`""` = the all-homes value). */
export type FacetSpec = 'all' | 'types' | 'base' | string[]

export interface Detail {
  facets: FacetSpec
  metrics: string[]
  /** Metrics that carry bedroom splits; absent = every metric the facets allow. */
  bedMetrics?: string[]
  /** Metrics that carry any type or bedroom split; absent = every transaction statistic the facets allow. */
  facetMetrics?: string[]
  minN?: number
  minNFacet?: number
}

export interface LayerDef {
  id: string
  kind: 'hex' | 'area'
  file: string
  res?: number
  level?: string
  minzoom: number
  maxzoom: number
  extend?: number
  core: Detail
  ext?: Detail | null
  idProp?: string
}

export interface DatasetFile {
  id: string
  url: string
  minzoom: number
  maxzoom: number
  bytes?: number
}

export interface DatasetFacets {
  types: string[]
  beds: number[]
  cross: boolean
}

export interface DatasetSource {
  name: string
  url: string
  license: string
  attribution: string
}

export interface Dataset {
  id: string
  name: string
  country: string
  kind: 'hex' | 'area'
  quality: Quality
  files: DatasetFile[]
  bounds: [number, number, number, number]
  /** Coarse mask of where the data is: boxes that together cover it; absent when `bounds` is itself that one box. */
  parts?: [number, number, number, number][]
  period: string
  measure: string
  layers: LayerDef[]
  metrics: string[]
  facets: DatasetFacets
  rows?: number
  source: DatasetSource
  notes?: string
  updated?: string
}

export interface FxSnapshot {
  base: string
  date: string
  rates: Record<string, number>
}

export interface Manifest {
  schema: number
  generated: string
  fx: FxSnapshot
  datasets: Dataset[]
}

/** Where `data/` lives: next to the page, or on the main site for a mirror (see scripts/make-mirror.mjs). */
const dataHome = (): string =>
  document.querySelector<HTMLMetaElement>('meta[name="hm-data-home"]')?.content || document.baseURI

export const absUrl = (rel: string): string => new URL(rel, dataHome()).href

export async function loadManifest(): Promise<Manifest> {
  const res = await fetch(absUrl('data/manifest.json'), { cache: 'no-cache' })
  if (!res.ok) throw new Error(`manifest.json: HTTP ${res.status}`)
  const m = (await res.json()) as Manifest
  if (m.schema !== 1) throw new Error(`Unsupported manifest schema ${m.schema}`)
  return m
}

export function datasetFile(ds: Dataset, fileId: string): DatasetFile {
  const f = ds.files.find((x) => x.id === fileId)
  if (!f) throw new Error(`dataset ${ds.id}: no file "${fileId}"`)
  return f
}

type Box = [number, number, number, number]
type Extent = Pick<Dataset, 'bounds' | 'parts'>

/** The boxes a dataset's data lies in: its coverage mask when it has one, else its one bounding box. */
const boxesOf = (d: Extent): Box[] => (d.parts?.length ? d.parts : [d.bounds])

export const inBounds = (d: Extent, lng: number, lat: number): boolean =>
  boxesOf(d).some((b) => lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3])

export const boundsIntersect = (d: Extent, v: Box): boolean =>
  boxesOf(d).some((b) => b[0] <= v[2] && b[2] >= v[0] && b[1] <= v[3] && b[3] >= v[1])
