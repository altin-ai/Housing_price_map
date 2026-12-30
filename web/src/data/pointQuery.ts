import { VectorTile } from '@mapbox/vector-tile'
import type Point from '@mapbox/point-geometry'
import { PbfReader } from 'pbf'
import { absUrl, datasetFile, inBounds, type Dataset, type LayerDef, type Manifest, type Quality } from './manifest'
import { archive } from './archives'
import { ANY_FACET, facetCode, metricFacets, resolveFacet, tileKey, type Facet } from '../lib/keys'
import { METRICS } from '../lib/metrics'
import { isFallbackDataset } from '../map/plan'

export interface MetricHit {
  value: number
  datasetId: string
  layerId: string
  quality: Quality
  /** Quality of this particular feature (area datasets mix qualities); 0 observed, 1 survey/index, 2 modeled. */
  q: number | null
}

export interface PointResult {
  /** Metric id -> value (canonical units) from the finest layer that has it. */
  metrics: Record<string, MetricHit>
  /** Name of the finest area feature at the point (areas only). */
  name: string | null
  /** The facet was reduced for at least one dataset. */
  facetFallback: boolean
  datasets: string[]
}

const tileCache = new Map<string, VectorTile | null>()
const CACHE_MAX = 48

async function tileAt(url: string, z: number, x: number, y: number, signal?: AbortSignal): Promise<VectorTile | null> {
  const key = `${url}|${z}/${x}/${y}`
  if (tileCache.has(key)) {
    const hit = tileCache.get(key)!
    tileCache.delete(key)
    tileCache.set(key, hit)
    return hit
  }
  const res = await archive(url).getZxy(z, x, y, signal)
  const tile = res?.data ? new VectorTile(new PbfReader(res.data)) : null
  tileCache.set(key, tile)
  if (tileCache.size > CACHE_MAX) tileCache.delete(tileCache.keys().next().value!)
  return tile
}

function inRing(ring: Point[], x: number, y: number): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!
    const b = ring[j]!
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

/** Even-odd test over all rings (holes cancel the outer ring). */
export const polygonContains = (rings: Point[][], x: number, y: number): boolean =>
  rings.reduce((inside, ring) => (inRing(ring, x, y) ? !inside : inside), false)

export function lngLatToTile(lng: number, lat: number, z: number): { x: number; y: number; fx: number; fy: number } {
  const n = 2 ** z
  const fx = ((lng + 180) / 360) * n
  const rad = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180
  const fy = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n
  return { x: Math.floor(fx), y: Math.floor(fy), fx, fy }
}

/** The tile zoom that carries a layer's core detail. */
export const coreTileZoom = (l: LayerDef): number => l.maxzoom + (l.ext ? 0 : l.extend ?? 0)

/** All metrics we try to read at a location. */
const POINT_METRICS = METRICS.map((m) => m.id)

/** A metric's value from a feature's properties for the wanted facet, or the same type with any bedroom count. */
export function pickValue(props: Record<string, unknown>, metric: string, facet: string): { value: number; exact: boolean } | null {
  const chain = metricFacets(metric, facet)
  for (const f of chain) {
    const v = props[tileKey(metric, f)]
    if (typeof v === 'number') return { value: v, exact: f === chain[0] }
  }
  return null
}

/**
 * Read the values of every metric at a location straight from the tiles (independent of the map view),
 * preferring the most detailed layer of the most specific dataset.
 */
export async function queryPoint(
  manifest: Manifest, lng: number, lat: number, want: Facet = ANY_FACET, signal?: AbortSignal,
): Promise<PointResult> {
  const lngWrapped = ((((lng + 180) % 360) + 360) % 360) - 180
  const candidates = manifest.datasets
    .filter((d) => inBounds(d, lngWrapped, lat))
    .sort((a, b) => Number(isFallbackDataset(a)) - Number(isFallbackDataset(b)))

  const result: PointResult = { metrics: {}, name: null, facetFallback: false, datasets: [] }
  for (const ds of candidates) {
    const got = await queryDataset(ds, lngWrapped, lat, want, result, signal)
    if (got) result.datasets.push(ds.id)
  }
  return result
}

async function queryDataset(
  ds: Dataset, lng: number, lat: number, want: Facet, out: PointResult, signal?: AbortSignal,
): Promise<boolean> {
  const rf = resolveFacet(ds, want)
  if (!rf.exact) out.facetFallback = true
  const fcode = facetCode(rf.facet)
  let any = false

  for (const layer of [...ds.layers].reverse()) {
    const file = datasetFile(ds, layer.file)
    const z = Math.min(file.maxzoom, Math.max(file.minzoom, coreTileZoom(layer)))
    const t = lngLatToTile(lng, lat, z)
    const tile = await tileAt(absUrl(file.url), z, t.x, t.y, signal)
    const vl = tile?.layers[layer.id]
    if (!vl) continue
    const px = (t.fx - t.x) * vl.extent
    const py = (t.fy - t.y) * vl.extent
    for (let i = 0; i < vl.length; i++) {
      const f = vl.feature(i)
      if (f.type !== 3 || !polygonContains(f.loadGeometry(), px, py)) continue
      const props = f.properties
      const q = typeof props.q === 'number' ? props.q : null
      for (const m of POINT_METRICS) {
        if (out.metrics[m]) continue
        const hit = pickValue(props, m, fcode)
        if (hit) {
          out.metrics[m] = { value: hit.value, datasetId: ds.id, layerId: layer.id, quality: ds.quality, q }
          if (!hit.exact) out.facetFallback = true
          any = true
        }
      }
      if (layer.kind === 'area' && out.name === null && typeof props.nm === 'string') out.name = props.nm
      break
    }
  }
  return any
}
