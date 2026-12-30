import { absUrl, datasetFile, type Dataset, type Detail, type LayerDef } from '../data/manifest'
import { ANY_FACET, detailHasKey, facetCode, metricFacets, resolveFacet, splitFacet, tileKey, type Facet } from '../lib/keys'
import { FACETABLE } from '../lib/metrics'

export const MAX_ZOOM = 24

/** Country-level estimates stay visible everywhere below this zoom; above it they yield to national datasets. */
export const FALLBACK_YIELD_ZOOM = 6

export interface RangeFilter {
  metric: string
  lo: number | null
  hi: number | null
}

export interface PlanInput {
  datasets: Dataset[]
  metric: string
  want: Facet
  filters: RangeFilter[]
}

export interface BandFilter {
  key: string
  lo: number | null
  hi: number | null
}

export interface Band {
  /** MapLibre layer id. */
  id: string
  datasetId: string
  /** Layer name inside the tiles. */
  layerId: string
  kind: 'hex' | 'area'
  res?: number
  sourceId: string
  minzoom: number
  /** Exclusive. */
  maxzoom: number
  valueKey: string
  /** Observation count key (hex opacity); null when the value is not transaction based. */
  nKey: string | null
  filters: BandFilter[]
  detail: 'core' | 'ext'
  /** The facet was resolved without falling back to a broader population. */
  exact: boolean
  /** From this zoom a finer band of the same dataset is drawn on top, so this one is drawn fainter. */
  underlayFrom: number | null
  /** Feature property holding the area code (areas) - used for hover state and exclusions. */
  idProp: string
  /** Area ids hidden in this band (the world layer yields to national datasets). */
  exclude: string[]
}

export interface PlanSource {
  id: string
  url: string
  minzoom: number
  maxzoom: number
  bounds: [number, number, number, number]
  attribution: string
  promoteId?: Record<string, string>
}

export type PlanNote =
  | { kind: 'metric-missing'; datasetId: string }
  | { kind: 'filter-missing'; datasetId: string; metric: string }
  /** The shown or filtered metric is only available for a broader population (e.g. any bedroom count). */
  | { kind: 'approx'; datasetId: string; metric: string }
  | {
      kind: 'facet'
      datasetId: string
      resolved: Facet
      broaderType: boolean
      droppedType: boolean
      droppedBeds: boolean
    }
  | { kind: 'coarse'; datasetId: string; layerId: string }

export interface Plan {
  bands: Band[]
  sources: PlanSource[]
  notes: PlanNote[]
  /** Changes only when layers/sources must be rebuilt (not for range values or paint). */
  signature: string
}

/** Id of the national fallback dataset; it yields to more detailed datasets of the same country. */
export const FALLBACK_DATASET_ID = 'world'
export const isFallbackDataset = (ds: Dataset): boolean => ds.id === FALLBACK_DATASET_ID

interface RawBand {
  layer: LayerDef
  layerIndex: number
  which: 'core' | 'ext'
  detail: Detail
  start: number
  end: number
  /** Last tile zoom that carries this band's detail. */
  lastTile: number
}

function rawBands(ds: Dataset): RawBand[] {
  const out: RawBand[] = []
  ds.layers.forEach((layer, layerIndex) => {
    const ext = layer.ext ?? null
    const extend = layer.extend ?? 0
    const coreLast = layer.maxzoom + (ext ? 0 : extend)
    out.push({ layer, layerIndex, which: 'core', detail: layer.core, start: layer.minzoom, end: coreLast + 1, lastTile: coreLast })
    if (ext && extend > 0) {
      out.push({
        layer, layerIndex, which: 'ext', detail: ext,
        start: layer.maxzoom + 1, end: layer.maxzoom + extend + 1, lastTile: layer.maxzoom + extend,
      })
    }
  })
  return out
}

interface BandKeys {
  valueKey: string
  nKey: string | null
  filters: BandFilter[]
  /** Metrics (shown or filtered) that had to use a broader population than asked for. */
  approx: string[]
  /** The displayed value is for exactly the wanted population. */
  shownExact: boolean
}

/** The tile keys a band needs for the display metric and the range filters, or null if it cannot provide them. */
function keysFor(ds: Dataset, detail: Detail, metric: string, filters: RangeFilter[], fcode: string): BandKeys | null {
  const facetOf = (m: string) => (FACETABLE.has(m) ? fcode : '')
  const chain = metricFacets(metric, fcode)
  // A layer that says it does not split this metric at all (e.g. rent) can only offer its all-homes value: serve it,
  // flagged as approximate. A layer that merely lacks the wanted split must still yield to one that has it.
  if (!chain.includes('') && detail.facetMetrics && !detail.facetMetrics.includes(metric)) chain.push('')
  const shown = chain.find((c) => detailHasKey(ds, detail, metric, c))
  if (shown === undefined) return null

  const approx: string[] = shown === chain[0] ? [] : [metric]
  const bandFilters: BandFilter[] = []
  for (const f of filters) {
    const wanted = facetOf(f.metric)
    // A filter may use a broader population than the wanted facet (e.g. area of all apartments when the
    // tiles do not split area by bedrooms); the UI flags this.
    const candidates = wanted === '' ? [''] : [...new Set([wanted, splitFacet(wanted).type, ''])]
    const hit = candidates.find((c) => detailHasKey(ds, detail, f.metric, c))
    if (hit === undefined) return null
    if (hit !== wanted) approx.push(f.metric)
    bandFilters.push({ key: tileKey(f.metric, hit), lo: f.lo, hi: f.hi })
  }

  // Observation counts must describe the population of the value shown.
  const nKey = FACETABLE.has(metric) && detailHasKey(ds, detail, 'n', shown) ? tileKey('n', shown) : null
  return { valueKey: tileKey(metric, shown), nKey, filters: bandFilters, approx, shownExact: shown === chain[0] }
}

export function buildPlan(input: PlanInput): Plan {
  const { datasets, metric, filters } = input
  const notes: PlanNote[] = []
  const sources = new Map<string, PlanSource>()
  const perDataset: { ds: Dataset; order: number; bands: Band[] }[] = []

  // Type and bedroom choices only matter when something shown or filtered is a transaction statistic.
  const want = [metric, ...filters.map((f) => f.metric)].some((m) => FACETABLE.has(m)) ? input.want : ANY_FACET

  datasets.forEach((ds, order) => {
    if (!ds.metrics.includes(metric)) {
      notes.push({ kind: 'metric-missing', datasetId: ds.id })
      return
    }
    const missing = filters.find((f) => !ds.metrics.includes(f.metric))
    if (missing) {
      notes.push({ kind: 'filter-missing', datasetId: ds.id, metric: missing.metric })
      return
    }

    const rf = resolveFacet(ds, want)
    const fcode = facetCode(rf.facet)

    const keyed: { raw: RawBand; keys: BandKeys }[] = []
    for (const raw of rawBands(ds)) {
      const keys = keysFor(ds, raw.detail, metric, filters, fcode)
      if (keys) keyed.push({ raw, keys })
    }
    if (keyed.length === 0) {
      notes.push({ kind: 'metric-missing', datasetId: ds.id })
      return
    }
    if (!rf.exact) {
      notes.push({
        kind: 'facet', datasetId: ds.id, resolved: rf.facet,
        broaderType: rf.broaderType, droppedType: rf.droppedType, droppedBeds: rf.droppedBeds,
      })
    }
    for (const m of new Set(keyed.flatMap((k) => k.keys.approx))) notes.push({ kind: 'approx', datasetId: ds.id, metric: m })

    keyed.sort((a, b) => a.raw.start - b.raw.start || a.raw.layerIndex - b.raw.layerIndex || (a.raw.which === 'core' ? -1 : 1))

    // Bands that lack a key leave gaps: let the previous band overzoom through them, and the last band to the
    // maximum zoom.
    let coverEnd = -Infinity
    let last: RawBand | null = null
    for (const { raw } of keyed) {
      if (last && raw.start > coverEnd) {
        last.end = raw.start
        coverEnd = raw.start
      }
      if (raw.end > coverEnd) {
        coverEnd = raw.end
        last = raw
      }
    }
    if (last) last.end = MAX_ZOOM

    const finestLayer = ds.layers.length - 1
    if (!keyed.some((k) => k.raw.layerIndex === finestLayer)) {
      const coarsest = keyed.reduce((a, b) => (b.raw.layerIndex > a.raw.layerIndex ? b : a)).raw
      notes.push({ kind: 'coarse', datasetId: ds.id, layerId: coarsest.layer.id })
    }

    const bands: Band[] = keyed.map(({ raw, keys }) => {
      const file = datasetFile(ds, raw.layer.file)
      const natural = `ds:${ds.id}:${file.id}`
      const needsVariant = raw.end > raw.lastTile + 1 && raw.lastTile < file.maxzoom
      const sourceId = needsVariant ? `${natural}:z${raw.lastTile}` : natural
      if (!sources.has(sourceId)) {
        const promoteId: Record<string, string> = {}
        for (const l of ds.layers) if (l.kind === 'area' && l.file === file.id) promoteId[l.id] = l.idProp ?? 'id'
        sources.set(sourceId, {
          id: sourceId,
          url: absUrl(file.url),
          minzoom: file.minzoom,
          maxzoom: needsVariant ? raw.lastTile : file.maxzoom,
          bounds: ds.bounds,
          attribution: ds.source.attribution,
          ...(Object.keys(promoteId).length ? { promoteId } : {}),
        })
      }

      // Zoom from which a finer band of this dataset overlaps this one (it is drawn on top).
      const finer = keyed.filter((o) => o.raw.layerIndex > raw.layerIndex && o.raw.start < raw.end && o.raw.end > raw.start)
      const underlayFrom = finer.length ? Math.max(raw.start, Math.min(...finer.map((o) => o.raw.start))) : null

      return {
        id: `heat:${ds.id}:${raw.layer.id}:${raw.which}`,
        datasetId: ds.id,
        layerId: raw.layer.id,
        kind: raw.layer.kind,
        ...(raw.layer.res !== undefined ? { res: raw.layer.res } : {}),
        sourceId,
        minzoom: raw.start,
        maxzoom: raw.end,
        valueKey: keys.valueKey,
        nKey: keys.nKey,
        filters: keys.filters,
        detail: raw.which,
        exact: rf.exact && keys.shownExact,
        underlayFrom,
        idProp: raw.layer.idProp ?? 'id',
        exclude: [],
      }
    })
    perDataset.push({ ds, order, bands })
  })

  applyFallbackExclusions(perDataset)

  // Draw order: fallback first, then coarse to fine.
  const all = perDataset
    .flatMap((p) => p.bands.map((band) => ({ band, p })))
    .sort((a, b) => {
      const fa = isFallbackDataset(a.p.ds) ? 0 : 1
      const fb = isFallbackDataset(b.p.ds) ? 0 : 1
      return fa - fb || a.band.minzoom - b.band.minzoom || a.p.order - b.p.order
    })
    .map((x) => x.band)

  const signature = JSON.stringify(all.map((b) => [b.id, b.sourceId, b.minzoom, b.maxzoom, b.kind, b.exclude]))
  // Where the fallback paints the measure, a detailed dataset without it does not leave the map blank.
  const estimated = perDataset.some((p) => isFallbackDataset(p.ds))
  return {
    bands: all,
    sources: [...sources.values()],
    notes: estimated ? notes.filter((n) => n.kind !== 'metric-missing') : notes,
    signature,
  }
}

/**
 * The fallback (world) layer is hidden for countries that a more detailed active dataset covers, from the zoom
 * where that dataset starts (but never below FALLBACK_YIELD_ZOOM). A world band is split at each such zoom.
 */
function applyFallbackExclusions(perDataset: { ds: Dataset; order: number; bands: Band[] }[]): void {
  const starts = new Map<string, number>()
  for (const p of perDataset) {
    if (isFallbackDataset(p.ds) || p.bands.length === 0) continue
    const s = Math.max(FALLBACK_YIELD_ZOOM, Math.min(...p.bands.map((b) => b.minzoom)))
    starts.set(p.ds.country, Math.min(starts.get(p.ds.country) ?? Infinity, s))
  }
  if (starts.size === 0) return
  for (const p of perDataset) {
    if (!isFallbackDataset(p.ds)) continue
    const out: Band[] = []
    for (const b of p.bands) {
      const cuts = [...new Set([...starts.values()].filter((z) => z > b.minzoom && z < b.maxzoom))].sort((x, y) => x - y)
      const edges = [b.minzoom, ...cuts, b.maxzoom]
      for (let i = 0; i < edges.length - 1; i++) {
        const lo = edges[i]!
        const exclude = [...starts].filter(([, z]) => z <= lo).map(([cc]) => cc).sort()
        out.push({ ...b, id: cuts.length ? `${b.id}:s${i}` : b.id, minzoom: lo, maxzoom: edges[i + 1]!, exclude })
      }
    }
    p.bands = out
  }
}
