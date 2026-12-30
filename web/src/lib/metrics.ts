export type MetricId =
  | 'p' | 'm' | 'n' | 'ar' | 'lot' | 'g1' | 'g5' | 'rent' | 'yld' | 'inc' | 'p2i'
  | 'own' | 'vac' | 'yb' | 'den' | 'pop' | 'walk' | 'bike' | 'trn' | 'saf' | 'crm'

/** How a canonical value is converted and printed (see lib/units.ts). */
export type UnitKind =
  | 'money' | 'moneyPerArea' | 'moneyPerMonth' | 'moneyPerYear'
  | 'area' | 'lot' | 'percent' | 'change' | 'count' | 'ratio' | 'index' | 'year' | 'density' | 'perThousand'

export type RampId = 'heat' | 'good' | 'change'
export type MetricGroup = 'price' | 'home' | 'market' | 'people' | 'live'
export type TopKind = 'price' | 'generic' | 'walk' | 'bike' | 'transit' | 'safety'

export interface MetricDef {
  id: MetricId
  group: MetricGroup
  unit: UnitKind
  /** May carry a housing-type / bedroom facet (`p_A2`). */
  facetable: boolean
  /** Fixed global colour scale in canonical units (money in USD, areas in m2). */
  min: number
  max: number
  log: boolean
  ramp: RampId
  top: TopKind
}

const def = (
  id: MetricId, group: MetricGroup, unit: UnitKind, min: number, max: number,
  o: { log?: boolean; ramp?: RampId; facetable?: boolean; top?: TopKind } = {},
): MetricDef => ({
  id, group, unit, min, max,
  log: o.log ?? false, ramp: o.ramp ?? 'heat', facetable: o.facetable ?? false, top: o.top ?? 'generic',
})

export const METRICS: readonly MetricDef[] = [
  def('p', 'price', 'money', 25_000, 4_000_000, { log: true, facetable: true, top: 'price' }),
  def('m', 'price', 'moneyPerArea', 400, 20_000, { log: true, facetable: true, top: 'price' }),
  def('rent', 'price', 'moneyPerMonth', 150, 6_000, { log: true, facetable: true, top: 'price' }),
  def('yld', 'price', 'percent', 1, 10),
  def('p2i', 'price', 'ratio', 2, 20, { log: true }),
  def('g1', 'price', 'change', -20, 20, { ramp: 'change', facetable: true }),
  def('g5', 'price', 'change', -50, 50, { ramp: 'change', facetable: true }),
  def('ar', 'home', 'area', 25, 250, { log: true, facetable: true }),
  def('lot', 'home', 'lot', 100, 20_000, { log: true, facetable: true }),
  def('yb', 'home', 'year', 1900, 2025),
  def('own', 'home', 'percent', 0, 100),
  def('vac', 'home', 'percent', 0, 25),
  def('n', 'market', 'count', 1, 1000, { log: true, facetable: true }),
  def('inc', 'people', 'moneyPerYear', 3_000, 150_000, { log: true }),
  def('pop', 'people', 'count', 100, 10_000_000, { log: true }),
  def('den', 'people', 'density', 10, 30_000, { log: true }),
  def('walk', 'live', 'index', 0, 100, { ramp: 'good', top: 'walk' }),
  def('bike', 'live', 'index', 0, 100, { ramp: 'good', top: 'bike' }),
  def('trn', 'live', 'index', 0, 100, { ramp: 'good', top: 'transit' }),
  def('saf', 'live', 'index', 0, 100, { ramp: 'good', top: 'safety' }),
  def('crm', 'live', 'perThousand', 1, 200, { log: true }),
]

export const METRIC_BY_ID: ReadonlyMap<string, MetricDef> = new Map(METRICS.map((m) => [m.id, m]))

export const GROUP_ORDER: readonly MetricGroup[] = ['price', 'home', 'market', 'people', 'live']

export const getMetric = (id: string): MetricDef => {
  const m = METRIC_BY_ID.get(id)
  if (!m) throw new Error(`Unknown metric "${id}"`)
  return m
}

export const FACETABLE: ReadonlySet<string> = new Set(METRICS.filter((m) => m.facetable).map((m) => m.id))

/** Metrics that make sense as range filters (everything except the sales count). */
export const FILTERABLE: readonly MetricId[] = METRICS.filter((m) => m.id !== 'n').map((m) => m.id)

export const DEFAULT_METRIC: MetricId = 'p'
