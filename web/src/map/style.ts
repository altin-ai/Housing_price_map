import type {
  ExpressionSpecification, FilterSpecification, LayerSpecification, Map as MlMap, VectorSourceSpecification,
} from 'maplibre-gl'
import type { MetricDef } from '../lib/metrics'
import { colorExpression, type Palette, type Scale } from './colors'
import type { Band, Plan, PlanSource } from './plan'

export interface PaintConfig {
  metric: MetricDef
  palette: Palette
  /** 0.2 - 1 */
  opacity: number
  /** Override of the fixed global scale (local "relative to this view" mode). */
  scale: Scale | null
}

/** Opacity factor of a band that has a finer band drawn on top of it. */
const UNDERLAY = 0.5

export const HL_HOVER = '#101828'
export const HL_SELECTED = '#1d4ed8'

export const sourceSpec = (s: PlanSource): VectorSourceSpecification => ({
  type: 'vector',
  tiles: [`pmtiles://${s.url}/{z}/{x}/{y}`],
  minzoom: s.minzoom,
  maxzoom: s.maxzoom,
  bounds: s.bounds,
  attribution: s.attribution,
  ...(s.promoteId ? { promoteId: s.promoteId } : {}),
})

export function bandFilter(b: Band): FilterSpecification {
  const f: unknown[] = ['all', ['has', b.valueKey]]
  for (const r of b.filters) {
    f.push(['has', r.key])
    if (r.lo !== null) f.push(['>=', ['get', r.key], r.lo])
    if (r.hi !== null) f.push(['<=', ['get', r.key], r.hi])
  }
  if (b.exclude.length) f.push(['!', ['in', ['get', b.idProp], ['literal', b.exclude]]])
  return f as unknown as FilterSpecification
}

export function fillOpacity(b: Band, cfg: PaintConfig): ExpressionSpecification {
  const base = cfg.opacity * (b.exact ? 0.88 : 0.5)
  const make = (mult: number): ExpressionSpecification => {
    if (b.kind === 'hex' && b.nKey) {
      // Few observations -> more transparent: the colour is real but less certain.
      return [
        '*', base * mult,
        ['interpolate', ['linear'], ['to-number', ['coalesce', ['get', b.nKey], 3]], 1, 0.45, 3, 0.65, 10, 0.85, 30, 1],
      ] as unknown as ExpressionSpecification
    }
    // Modeled estimates (q = 2) are drawn fainter.
    return ['case', ['==', ['get', 'q'], 2], base * mult * 0.55, base * mult] as unknown as ExpressionSpecification
  }
  if (b.underlayFrom === null) return make(1)
  if (b.underlayFrom <= b.minzoom) return make(UNDERLAY)
  return ['step', ['zoom'], make(1), b.underlayFrom, make(UNDERLAY)] as unknown as ExpressionSpecification
}

export function fillPaint(b: Band, cfg: PaintConfig) {
  return {
    'fill-color': colorExpression(cfg.metric, b.valueKey, cfg.palette, cfg.scale ?? cfg.metric),
    'fill-opacity': fillOpacity(b, cfg),
    'fill-antialias': b.kind === 'area',
  }
}

export type Anchor = 'heat' | 'labels'

/** All MapLibre layers that make up one band: the fill, plus outline and hover layers for areas. */
export function bandLayers(b: Band, cfg: PaintConfig): { spec: LayerSpecification; anchor: Anchor }[] {
  const base = { source: b.sourceId, 'source-layer': b.layerId, minzoom: b.minzoom, maxzoom: b.maxzoom }
  const filter = bandFilter(b)
  const out: { spec: LayerSpecification; anchor: Anchor }[] = [
    { spec: { id: b.id, type: 'fill', ...base, filter, paint: fillPaint(b, cfg) } as LayerSpecification, anchor: 'heat' },
  ]
  if (b.kind === 'area') {
    out.push(
      {
        spec: {
          id: `${b.id}:ln`, type: 'line', ...base, filter,
          paint: {
            'line-color': 'rgba(255,255,255,0.85)',
            'line-width': ['interpolate', ['linear'], ['zoom'], 2, 0.2, 8, 0.5, 14, 1.1],
            'line-opacity': 0.9,
          },
        } as LayerSpecification,
        anchor: 'heat',
      },
      {
        spec: {
          id: `${b.id}:hl`, type: 'line', ...base, filter,
          layout: { 'line-join': 'round' },
          paint: {
            'line-color': ['case', ['boolean', ['feature-state', 'sel'], false], HL_SELECTED, HL_HOVER],
            'line-width': 2.6,
            'line-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], 1, ['boolean', ['feature-state', 'sel'], false], 1, 0],
          },
        } as LayerSpecification,
        anchor: 'labels',
      },
    )
  }
  return out
}

interface Applied {
  color: string
  opacity: string
  filter: string
}

const snapshot = (b: Band, cfg: PaintConfig): Applied => {
  const p = fillPaint(b, cfg)
  return {
    color: JSON.stringify(p['fill-color']),
    opacity: JSON.stringify(p['fill-opacity']),
    filter: JSON.stringify(bandFilter(b)),
  }
}

/** Keeps the map's heat layers in sync with a plan, touching MapLibre only when something changed. */
export class HeatLayers {
  private signature = ''
  private sourceIds = new Set<string>()
  private layerIds: string[] = []
  private applied = new Map<string, Applied>()

  constructor(
    private map: MlMap,
    private anchors: () => Record<Anchor, string | undefined>,
  ) {}

  /** Forget everything (the style was replaced). */
  reset(): void {
    this.signature = ''
    this.sourceIds.clear()
    this.layerIds = []
    this.applied.clear()
  }

  /** Fill layers currently on the map, in drawing order (coarse to fine). */
  get fillIds(): string[] {
    return this.layerIds.filter((id) => !id.endsWith(':ln') && !id.endsWith(':hl'))
  }

  apply(plan: Plan, cfg: PaintConfig): void {
    const map = this.map
    if (plan.signature !== this.signature) {
      for (const id of this.layerIds) if (map.getLayer(id)) map.removeLayer(id)
      this.layerIds = []
      this.applied.clear()
      const want = new Set(plan.sources.map((s) => s.id))
      for (const id of this.sourceIds) if (!want.has(id) && map.getSource(id)) map.removeSource(id)
      this.sourceIds = new Set()
      for (const s of plan.sources) {
        if (!map.getSource(s.id)) map.addSource(s.id, sourceSpec(s))
        this.sourceIds.add(s.id)
      }
      const before = this.anchors()
      for (const b of plan.bands) {
        for (const { spec, anchor } of bandLayers(b, cfg)) {
          map.addLayer(spec, before[anchor])
          this.layerIds.push(spec.id)
        }
        this.applied.set(b.id, snapshot(b, cfg))
      }
      this.signature = plan.signature
      return
    }
    for (const b of plan.bands) {
      const paint = fillPaint(b, cfg)
      const next = snapshot(b, cfg)
      const prev = this.applied.get(b.id)
      if (!prev || prev.color !== next.color) map.setPaintProperty(b.id, 'fill-color', paint['fill-color'])
      if (!prev || prev.opacity !== next.opacity) map.setPaintProperty(b.id, 'fill-opacity', paint['fill-opacity'])
      if (!prev || prev.filter !== next.filter) {
        const f = bandFilter(b)
        map.setFilter(b.id, f)
        if (b.kind === 'area') {
          map.setFilter(`${b.id}:ln`, f)
          map.setFilter(`${b.id}:hl`, f)
        }
      }
      this.applied.set(b.id, next)
    }
  }
}
